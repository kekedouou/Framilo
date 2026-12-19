'use strict';

// Independent of the playback clock. Decode forward from verified random access
// points even for reverse motion. Only a matching timestamp can finish a seek.
const fs = require('node:fs/promises');
const {setTimeout, clearTimeout} = require('node:timers');
const MiB = 1024 ** 2;
const stride = 5;
const align = n => Math.ceil(n / 64) * 64;
function keyIndex(keys, n) {
  let lo = 0, hi = keys.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid] > n) hi = mid;
    else lo = mid;
  }
  return lo;
}

function create(info, index, stamp, env, options) {
  if (!env?.VideoDecoder || !env.EncodedVideoChunk) return null;
  const { samples, times, config, largest, prefix } = index;
  // HEVC may only be available on a hardware decoder. Copy retained frames
  // out of its small surface pool rather than keeping the decoder blocked.
  const device = index.codec === 'hevc';
  if (device && !env.VideoFrame) return null;
  const { syncFrames: keys, source } = info;
  const { budget, evict, onFrame, onError } = options;
  const bytes = align(config.codedWidth + 64) * align(config.codedHeight) * 1.5 + 256;
  // Budget references by padded decoded size. Limit parallel codec instances
  // and leave space for the existing reader, audio, drawing and proxy handover.
  const scratch = Math.ceil(bytes * (device ? 21 : 10) + largest * 6 + 4 * MiB);
  const parallel = budget.limit >= 4096 * MiB ? 4 : budget.limit >= 3072 * MiB ? 3 : budget.limit >= 1536 * MiB ? 2 : 1;
  const slots = Math.min(parallel, device ? 2 : 4);
  const capacity = Math.min(220, samples.length, Math.floor(Math.min(budget.limit * .68,
    budget.limit - budget.used - slots * scratch - 64 * MiB) / bytes));
  if (capacity < 12) return null;
  const radius = Math.floor(capacity * .4 * stride);
  const frames = new Map(), jobs = new Set(), draining = new Set();
  const stats = {capacity, decoded:0, hits:0, starts:0, peak:0, nearby:0};
  let revision = 0, closed = false, goal, direction = 1, region, exactWait, foreground, closing;
  function drop(n) {
    const old = frames.get(n);
    old.frame.close(); budget.release(old.token); frames.delete(n); revision++;
  }
  function evictFrame() {
    let victim, worst = -1;
    for (const n of frames.keys()) {
      if (n === goal) continue;
      const distance = Math.abs(n - goal);
      const outside = region && (n < region.first || n >= region.end);
      const score = distance + (outside ? radius * 5 : n % stride ? radius * 2 : 0);
      if (score > worst) { worst = score; victim = n; }
    }
    if (victim === undefined) return false;
    drop(victim); return true;
  }
  function settle(ok) {
    if (!exactWait) return;
    clearTimeout(exactWait.timer);
    exactWait.resolve(ok); exactWait = null;
  }
  function wanted(n) {
    const distance = (n - goal) * direction;
    return !frames.has(n) && (n % stride === 0 || (distance >= -32 && distance <= 52));
  }
  function remember(n, frame) {
    if (!wanted(n)) return;
    if (frames.size >= capacity && !evictFrame()) return;
    const token = budget.reserve(bytes, 'scrub-picture', () => evictFrame() || evict());
    try { frames.set(n, {frame:frame.clone(), token}); revision++; }
    catch (error) { budget.release(token); throw error; }
    stats.peak = Math.max(stats.peak, frames.size);
    if (n === goal) {
      settle(true);
      onFrame(n);
    }
  }
  function fail(error) {
    if (closed) return;
    close(); onError(error);
  }
  function stop(job) {
    if (!jobs.delete(job)) return;
    clearTimeout(job.timer);
    if (job.decoder && job.decoder.state !== 'closed') job.decoder.close();
    if (foreground === job) foreground = null;
    job.wake?.();
  }
  async function produce(job) {
    const fd = await fs.open(source.filePath, 'r');
    const copies = new Set();
    try {
      const active = () => !closed && jobs.has(job);
      function detach(n,frame) {
        const {timestamp,format,colorSpace} = frame;
        const data = new Uint8Array(frame.allocationSize());
        const task = frame.copyTo(data).then(layout=>{
          if (!active() || !wanted(n)) return;
          const copy = new env.VideoFrame(data, {format, timestamp, layout,
            codedWidth:config.codedWidth,codedHeight:config.codedHeight,colorSpace});
          try { remember(n,copy); } finally { copy.close(); }
        }).catch(error=>{if(active())fail(error);}).finally(()=>{
          copies.delete(task);job.wake?.();
        });
        copies.add(task);
      }
      if (!active()) return;
      if (stamp(await fd.stat()) !== source.nativeStamp) throw Error('原片已变化');
      if (!active()) return;
      const decoder = job.decoder = new env.VideoDecoder({
        output(frame) {
          try {
            if (!active()) return;
            const n = times.get(frame.timestamp);
            if (n === undefined) throw Error('未知源时间戳');
            if (n >= job.end) return; // reference-only output from a reordered packet
            if (n !== job.next || !(frame.format === 'I420' || device && frame.format === 'NV12') ||
                frame.rotation || frame.flip ||
                frame.displayWidth !== config.codedWidth || frame.displayHeight !== config.codedHeight ||
                frame.allocationSize() > bytes) throw Error('连续解码帧身份或尺寸不符');
            job.next++; stats.decoded++;
            if (!device) remember(n,frame);
            // During a release, leave bandwidth for the requested picture.
            // Already queued copies stay bounded and software clones are cheap.
            else if ((!exactWait || n === goal) && wanted(n)) detach(n,frame);
          } catch (error) { fail(error); }
          finally { frame.close(); }
        },
        error(error) { if (active()) fail(error); }
      });
      // AVC with reordered pictures benefits from the decoder's normal
      // pipelining. flush() still resolves a stop inside a reference group.
      decoder.configure({...config, hardwareAcceleration:device?'no-preference':'prefer-software',
        optimizeForLatency:index.codec !== 'h264'});
      decoder.ondequeue = () => job.wake?.();
      let cursor = job.start;
      const end = prefix[job.end-1];
      while (active() && cursor < end) {
        if (decoder.decodeQueueSize >= 5 || copies.size >= 3) {
          await new Promise(resolve => { job.wake = resolve; });
          job.wake = null;
          continue;
        }
        const s = samples[cursor++];
        const data = Buffer.allocUnsafeSlow(s.bytes);
        const result = await fd.read(data, 0, s.bytes, s.at);
        if (!active()) return;
        if (result.bytesRead !== s.bytes) throw Error('原片视频包不完整');
        decoder.decode(new env.EncodedVideoChunk({type:s.key?'key':'delta',timestamp:s.timestamp,data}));
      }
      if (!active()) return;
      await decoder.flush();
      if (active() && job.next !== job.end) throw Error('连续解码提前结束');
    } finally { if (copies.size) await Promise.all(copies); await fd.close(); }
  }
  function launch(start, end, priority) {
    if (start >= end || closed) return;
    if (jobs.size >= slots) {
      if (!priority) return;
      stop([...jobs].sort((a,b) => Math.abs(b.next-goal)-Math.abs(a.next-goal))[0]);
    }
    let token;
    try { token = budget.reserve(scratch, 'scrub-decoder', () => evict() || evictFrame()); }
    catch { return; }
    const job = {start, end, next:start};
    jobs.add(job); stats.starts++;
    job.timer = setTimeout(() => stop(job), 12000);
    const task = produce(job).catch(error => { if (jobs.has(job)) fail(error); })
      .finally(() => {
        stop(job); budget.release(token); draining.delete(task);
      });
    draining.add(task);
    return job;
  }
  function cover(n) {
    if (region && n >= region.first && n < region.end &&
        (region.first === 0 || n >= region.first + radius / 3) &&
        (region.end === samples.length || n < region.end - radius / 3)) return;
    const end = Math.min(samples.length, Math.max(radius * 2, n + radius));
    const first = Math.max(0, end - radius * 2);
    region = {first, end};
    for (const job of jobs) if (job.end <= first || job.start >= end) stop(job);
    // Keep one independent lane for the cursor. Its direction changes must
    // not continually cancel work on other portions of the rolling window.
    const scans = slots - 1;
    if (!scans) return;
    const starts = [keys[keyIndex(keys, first)]];
    for (let i = 1; i < scans; i++) {
      const split = first + Math.floor((end-first)*i/scans);
      const k = keyIndex(keys, split);
      let at = keys[k+1] < end && keys[k+1]-split < split-keys[k] ? keys[k+1] : keys[k];
      if (keys[k+1] < end && keys[k+1] - at < 24) at = keys[k+1];
      if (at > starts.at(-1)) starts.push(at);
    }
    for (let i = 0; i < starts.length; i++) {
      const a = starts[i], b = starts[i+1] ?? end;
      if (first-a > 480 || [...jobs].some(j => j.start === a && j.end >= b)) continue;
      launch(a, b, false);
    }
  }
  function direct(n, final) {
    const k = keyIndex(keys,n), from = keys[k];
    if (n-from > 480) return false;
    // A broad scan may eventually cover this packet, but a closer sync
    // point must win over decoding hundreds of unrelated pictures first.
    const useful = [...jobs].some(j => j.next <= n && n < j.end &&
      (j.next >= from - 12 || n - from > 48 && !final));
    if (useful) return true;
    if (!final && foreground && Math.abs(foreground.next-n) < 24) return true;
    if (foreground) stop(foreground);
    const nextKey = keys[k+1] ?? samples.length;
    foreground = launch(from, Math.min(nextKey, n + (final ? 1 : 96)), true);
    return !!foreground;
  }
  function request(n, dir) {
    if (closed) return false;
    settle(false);
    direction = dir || 1; goal = n;
    cover(n);
    if (!frames.has(n)) return direct(n, false);
    stats.hits++;
    if (!frames.has(n + 3 * direction)) direct(n, false);
    return true;
  }
  function preview(n, previous) {
    if (closed) return;
    if (frames.has(n)) return n;
    if (previous == null || (n - previous) * direction <= 0) return;
    for (let step = 1; step < stride; step++) {
      const candidate = n - direction * step;
      if ((candidate - previous) * direction <= 0) break;
      if (frames.has(candidate)) { stats.nearby++; return candidate; }
    }
  }
  function exact(n) {
    settle(false); goal = n;
    if (closed || frames.has(n)) return Promise.resolve(!closed);
    if (!direct(n,true)) return Promise.resolve(false);
    return new Promise(resolve => {
      exactWait = {resolve, timer:setTimeout(() => settle(false), 1800)};
    });
  }
  function close() {
    if (closed) return closing;
    closed = true; settle(false);
    for (const job of jobs) stop(job);
    // Avoid stalling the first new audio/video frames on a large pile of
    // software surfaces. Their reservations remain charged until destruction.
    const release = new Promise(resolve => {
      function drain() {
        for (let i = 0; i < 8 && frames.size; i++) drop(frames.keys().next().value);
        if (frames.size) setTimeout(drain, 8);
        else resolve();
      }
      drain();
    });
    closing = Promise.allSettled([...draining, release]);
    return closing;
  }
  function warm(n) {
    if (closed || exactWait || frames.has(n) || slots < 2) return;
    // Reuse the rolling window when CPU lanes are available. This happens
    // only after a settled tap. Play cancels the window before starting.
    if (slots >= 3) {
      request(n, direction);
      return;
    }
    if (jobs.size) return;
    goal=n;
    // Avoid flooding the device pool or a smaller memory budget.
    const k=keyIndex(keys,n),first=keys[k];
    if(n-first>240)return;
    launch(first, Math.min(keys[k+1]??samples.length,n+36), false);
  }
  return {request, warm, preview, exact, cancel:() => settle(false), close, stats,
    get revision(){ return revision; },
    ordinals:() => closed ? [] : frames.keys(),
    get:n => closed ? undefined : frames.get(n)?.frame,
    // Transfer both the surface and its existing reservation to a loop.
    take(n) {
      const entry = !closed && frames.get(n);
      if (!entry) return;
      frames.delete(n); revision++;
      return entry;
    }};
}

module.exports = {create};
