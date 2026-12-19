'use strict';

// A packet view of the already indexed local source. Keep decode order separate
// from presentation order (B frames) and never derive a target from nominal FPS.
const fs = require('node:fs/promises');
const MAX_PACKET = 2 * 1024 ** 2;
const descriptions = new WeakMap();

// Only request packet offsets for tracks we can potentially inspect. The
// ordinary media element and FilmCraft remain available without this index.
function needsPackets(video) {
  if (!video || video.pix_fmt !== 'yuv420p' || video.width * video.height > 3840 * 2160) return false;
  const tag = video.codec_tag_string;
  switch (video.codec_name) {
    case 'h264': return tag === 'avc1' || tag === 'avc3';
    case 'hevc': return tag === 'hvc1' || tag === 'hev1';
    case 'av1': return tag === 'av01';
    case 'vp9': return tag === 'vp09';
    default: return false;
  }
}

// ffprobe prints the MP4 configuration record in sixteen-byte hex rows.
function configuration(video) {
  const tag = video.codec_tag_string;
  if (tag === 'vp09') return {codec:'vp09.00.51.08'};
  const lines = video.extradata?.trim().split('\n');
  if (!lines || lines.length > 256) return;
  const hex = lines.map(line => line.slice(10, 49).replace(/ /g, '')).join('');
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return;
  const description = Buffer.from(hex, 'hex');
  if (description.length !== video.extradata_size) return;
  if (tag === 'av01') {
    if (description.length < 4 || description[0] !== 0x81 || description[2] & 0x40) return;
    const profile = description[1] >>> 5, level = description[1] & 31;
    // WebCodecs expects an AV1 sequence header in the elementary stream.
    return {codec: 'av01.' + profile + '.' + String(level).padStart(2,'0') +
      (description[2] & 128 ? 'H' : 'M') + '.08'};
  }
  if (description[0] !== 1) return;
  if (video.codec_name === 'hevc') {
    if (description.length < 23 || (description[21] & 3) !== 3) return;
    const profile = description[1];
    let flags = 0, bits = description.readUInt32BE(2);
    for (let i=0; i<32; i++,bits>>>=1) flags = flags * 2 + (bits & 1);
    const constraints = [...description.subarray(6,12)];
    while (constraints.at(-1) === 0) constraints.pop();
    const codec = [tag, ['', 'A','B','C'][profile>>>6] + (profile&31), flags.toString(16),
      (profile&32?'H':'L') + description[12], ...constraints.map(x=>x.toString(16).padStart(2,'0'))].join('.');
    return {codec, description};
  }
  if (description.length < 7 || (description[4] & 3) !== 3) return;
  return {codec:tag + '.' + description.subarray(1,4).toString('hex'),description};
}

function register(info, video, packets, size) {
  if (!packets || !needsPackets(video) ||
      video.width > 3840 || video.height > 3840 ||
      !['1:1', 'N/A', undefined].includes(video.sample_aspect_ratio) ||
      video.field_order && !['progressive', 'unknown'].includes(video.field_order) ||
      video.side_data_list?.length || Number(video.tags?.rotate) ||
      ![undefined, 'unknown', 'bt709', 'smpte170m'].includes(video.color_transfer) ||
      info.metrics.sourceVideoOrigin !== 0 || !info.syncFrames.length || info.syncFrames[0] !== 0 ||
      packets.length !== info.frames.length || !Number.isSafeInteger(size)) return;
  const config = configuration(video);
  if (!config) return;
  const vp9 = video.codec_name === 'vp9';
  const byPTS = new Map(info.frames.map((f, n) => [f.ptsTicks, n]));
  const samples = [], times = new Map(), prefix = new Uint32Array(packets.length);
  let end = 0, group = -1, largest = 0;
  for (const p of packets) {
    const at = Number(p.pos), bytes = Number(p.size), n = byPTS.get(String(p.pts));
    if (!Number.isSafeInteger(at) || at < end || !Number.isInteger(bytes) ||
        bytes < (config.description ? 5 : 1) || bytes > MAX_PACKET || at > size - bytes ||
        n === undefined || typeof p.flags !== 'string' || /[CD]/.test(p.flags)) return;
    if (vp9 && n !== samples.length) return;
    const key = p.flags.includes('K');
    if (key && (n !== samples.length || n !== info.syncFrames[++group])) return;
    if (group < 0 || n < info.syncFrames[group] || n >= (info.syncFrames[group + 1] ?? packets.length)) return;
    const timestamp = Math.round(info.frames[n].time * 1e6);
    if (!Number.isSafeInteger(timestamp) || times.has(timestamp)) return;
    times.set(timestamp, n);
    prefix[n] = samples.length + 1;
    samples.push({ at, bytes, timestamp, key });
    end = at + bytes;
    largest = Math.max(largest, bytes);
  }
  if (group + 1 !== info.syncFrames.length) return;
  // B frames need reference pictures later in presentation order. The
  // shortest decodable prefix for frame n ends at prefix[n] (exclusive).
  for (let i=1;i<prefix.length;i++) prefix[i]=Math.max(prefix[i],prefix[i-1]);
  descriptions.set(info, { codec:video.codec_name, samples, times, largest, prefix, config: {
    ...config, codedWidth: video.width, codedHeight: video.height
  } });
}

function keyBefore(keys, n) {
  let l = 0, r = keys.length;
  while (l + 1 < r) {
    const m = (l + r) >> 1;
    if (keys[m] <= n) l = m;
    else r = m;
  }
  return keys[l];
}

// Exact 2:1 I420 reduction. Use the same rounded 2x2 sample average as
// FilmCraft's box_plane on Y, U and V, without an intermediate RGBA image.
function halfPlane(src, dst, at, width, height) {
  // In the aligned case sum two independent pairs in the low and high
  // halves of a word. Each sum fits ten bits, including round-to-nearest.
  if (!(width % 4 || at % 8 || src.byteOffset % 4 || dst.byteOffset % 2) &&
      new Uint8Array(new Uint16Array([1]).buffer)[0] === 1) {
    const words = new Uint32Array(src.buffer,src.byteOffset+at,width*height/4);
    const pairs = new Uint16Array(dst.buffer,dst.byteOffset+at/4,width*height/8);
    const stride = width / 4, mask = 0x00ff00ff;
    let o = 0;
    for (let pos = 0; pos < words.length; pos += stride * 2) {
      const end = pos + stride;
      for (let i = pos; i < end; i++) {
        const a = words[i], b = words[i+stride];
        const mean = ((a & mask) + (b & mask) + ((a >>> 8) & mask) + ((b >>> 8) & mask) + 0x20002) >>> 2;
        pairs[o++] = (mean & 255) | ((mean >>> 8) & 0xff00);
      }
    }
    return;
  }
  let out = at / 4;
  for (let y = 0; y < height; y += 2) {
    const end = at + width;
    for (; at < end; at += 2)
      dst[out++] = (src[at] + src[at+1] + src[at+width] + src[at+width+1] + 2) >> 2;
    at += width;
  }
}

function create(info, stamp, env, options) {
  const index = descriptions.get(info);
  if (!index || !env?.VideoDecoder || !env.EncodedVideoChunk || !env.OffscreenCanvas) return null;
  const { budget, evict, playing, onFrame, onError, limit } = options;
  const { width, height, source, frames, syncFrames } = info;
  const { samples, times, config, largest } = index;
  const original = width === config.codedWidth && height === config.codedHeight;
  if (!original && width * height > 1920 * 1080) return null;
  // Retaining a hardware decoder surface stops its pool after only a few
  // pictures. Full-size reverse reading uses independent I420 frames instead.
  // Reduced previews detach the scaled output immediately and return the surface.
  const stride = v => Math.ceil(v / 64) * 64;
  const frameBytes = (original ? stride(width) * stride(height) * 1.5 : width * height * 4) + 256;
  // Only drag uses the shared native pixel cache. During playback send the
  // scaled texture straight to the canvas, without readback.
  const planar = !playing && options.planar && width * 2 === config.codedWidth &&
    height * 2 === config.codedHeight && !(width % 2 || height % 2) ? options.planar : null;
  let revision = 0;
  const area = width * height, copies = new Set(), pool = [];
  const fixed = largest * 10 + (planar ? area * 15 : original ? 0 : area * 4);
  const max = playing ? Math.min(limit, budget.limit - budget.used) : Math.min(640 * 1024 ** 2, budget.limit * .60);
  let capacity = Math.min(playing ? 8 : 60, Math.floor((max - fixed) / frameBytes));
  let token;
  if (planar) capacity = 60;
  while (capacity >= (playing ? 4 : 8)) {
    try {
      token = budget.reserve(fixed + (planar ? 0 : frameBytes * capacity), 'source-window', evict);
      break;
    } catch { if (planar) return null; capacity -= 2; }
  }
  if (!token) return null;
  const cache = new Map();
  let target, direction, closed = false, task, closing, decoder, canvas, ctx, wake, timer, epoch = 0;
  const stats = { capacity, decoded: 0, hits: 0, starts: 0, peak: 0, lost: 0 };
  const alive = version => !closed && version === epoch;
  function signal() { const notify = wake; wake = null; notify?.(); }
  function stop() {
    epoch++;
    clearTimeout(timer);timer = null;
    signal();
    if (decoder && decoder.state !== 'closed') decoder.close();
    decoder = null;
  }
  function fail(error) {
    if (closed) return;
    close();
    onError(error);
  }
  function watch() {
    clearTimeout(timer);
    timer = setTimeout(() => fail(Error('连续解码未返回画面')), 750);
  }
  function remember(n, frame) {
    if (cache.has(n)) return;
    if (cache.size >= capacity) {
      let victim, rank = -Infinity;
      for (const i of cache.keys()) {
        if (i === target) continue;
        const distance = (target - i) * direction;
        const score = distance > 0 ? capacity + distance : -distance;
        if (score > rank) { victim = i; rank = score; }
      }
      if (playing && victim > target) stats.lost++;
      cache.get(victim).close();
      cache.delete(victim); revision++;
    }
    let image;
    if (original) {
      if (frame.format !== 'I420' || frame.allocationSize() > frameBytes) throw Error('原片帧格式不适合驻留');
      image = frame.clone();
    } else {
      if (!ctx) {
        canvas = new env.OffscreenCanvas(width, height);
        ctx = canvas.getContext('2d', { alpha: false });
      }
      ctx.drawImage(frame, 0, 0, width, height);
      if (ctx.isContextLost?.()) throw Error('预览画布已失效');
      image = canvas.transferToImageBitmap();
    }
    cache.set(n, image); revision++;
    stats.peak = Math.max(stats.peak, cache.size);
  }
  const has = n => planar ? planar.has(n) : cache.has(n);
  function delivered(n) {
    if (n === target) { clearTimeout(timer); timer = null; onFrame(n); }
    signal();
  }
  function copyPlanar(frame, n, version) {
    if (has(n) || copies.size >= 2) return;
    if (frame.format !== 'I420' || frame.allocationSize() !== area * 6) throw Error('原片平面格式不匹配');
    const src = pool.pop() || new Uint8Array(area * 6);
    const copy = frame.copyTo(src).then(layout => {
      if (!alive(version) || has(n)) return;
      const y = area * 4;
      if (layout.length !== 3 || layout[0].stride !== width * 2 || layout[0].offset !== 0 ||
          layout[1].stride !== width || layout[1].offset !== y ||
          layout[2].stride !== width || layout[2].offset !== y + area) throw Error('原片平面布局不匹配');
      const out = new Uint8Array(area * 1.5);
      halfPlane(src,out,0,width*2,height*2);
      halfPlane(src,out,y,width,height);
      halfPlane(src,out,y+area,width,height);
      planar.save(n,out);
      stats.copied = (stats.copied || 0) + 1;
      delivered(n);
    }).catch(error => { if (alive(version)) fail(error); }).finally(() => {
      if (!closed) pool.push(src);
      copies.delete(copy);signal();
    });
    copies.add(copy);
  }
  function reverseEnd() {
    let n = target;
    while (n >= 0 && target-n <= capacity && has(n)) n--;
    return n;
  }
  // One bounded packet producer. Reverse runs decode forward from a verified
  // sync point and retain the interval to the left of the cursor. Once there
  // is room, begin the previous interval while this one is being consumed.
  async function produce(version, fd) {
    while (alive(version)) {
      const reverse = direction < 0;
      const batch = Math.floor(capacity / 2);
      const high = reverse ? reverseEnd() : frames.length - 1;
      if (planar && !reverse && has(target) && has(Math.min(high,target+5))) {
        await new Promise(resolve => { wake = resolve; });
        continue;
      }
      if (reverse && (high < 0 || target - high > batch)) {
        clearTimeout(timer);
        await new Promise(resolve => { wake = resolve; });
        continue;
      }
      if (stamp(await fd.stat()) !== source.nativeStamp) throw Error('原片已变化');
      if (!alive(version)) break;
      const start = keyBefore(syncFrames, reverse ? high : target);
      const low = reverse ? Math.max(start, high - batch + 1) : start;
      let last = start - 1;
      const d = decoder = new env.VideoDecoder({
        output(frame) {
          try {
            if (!alive(version) || decoder !== d) return;
            const n = times.get(frame.timestamp);
            if (n !== last + 1 || frame.rotation || frame.flip || frame.displayWidth !== config.codedWidth ||
                frame.displayHeight !== config.codedHeight) throw Error('原片帧身份或尺寸不符');
            last = n;
            stats.decoded++;
            // On a long GOP the cursor can pass the originally scheduled
            // interval before the first useful frame arrives. Retain the moving
            // interval on its approach, never a range already behind the drag.
            const first = reverse ? Math.min(low, target - capacity + 1) : low;
            if (n >= first && n <= high && (reverse ? n <= target : n >= target)) {
              if (planar) copyPlanar(frame,n,version);
              else { remember(n, frame); delivered(n); }
            }
            signal();
          } catch (e) { fail(e); } finally { frame.close(); }
        },
        error(e) { if (alive(version) && decoder === d) fail(e); }
      });
      d.ondequeue = signal;
      d.configure({ ...config, hardwareAcceleration: original || planar ? 'prefer-software' : 'prefer-hardware' });
      stats.starts++;
      let next = start;
      while (alive(version) && last < high && (!reverse || last < target)) {
        // Submitted chunks may still be in the codec even when its input
        // queue is empty. Bound output using the packet cursor as well.
        const lead = playing ? Math.max(1, capacity - 4) : Math.min(10, batch);
        const full = !reverse && next > target + capacity - 1;
        if (d.decodeQueueSize >= 5 || !reverse && last >= target + lead || full && last >= target + 1) {
          await new Promise(resolve => { wake = resolve; });
          continue;
        }
        if (full && next < samples.length) {
          const before = last;
          await new Promise(resolve => setTimeout(resolve, 3));
          if (!alive(version)) break;
          if (last !== before) continue;
        }
        if (next === samples.length) {
          await d.flush();
          if (alive(version) && last < high && (!reverse || last < target)) throw Error('连续解码提前结束');
          break;
        }
        const s = samples[next++];
        const data = Buffer.allocUnsafeSlow(s.bytes);
        const result = await fd.read(data, 0, s.bytes, s.at);
        if (!alive(version)) break;
        if (result.bytesRead !== s.bytes) throw Error('原片视频包不完整');
        d.decode(new env.EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: s.timestamp, data }));
      }
      if (copies.size) await Promise.all(copies);
      if (d.state !== 'closed') d.close();
      if (decoder === d) decoder = null;
      if (!reverse) {
        // The last picture is resident. A new seek or reversal starts a new run.
        while (alive(version)) await new Promise(resolve => { wake = resolve; });
      }
    }
  }
  async function run() {
    const fd = await fs.open(source.filePath, 'r');
    try {
      while (!closed) {
        const version = epoch;
        try { await produce(version, fd); }
        catch (e) { if (alive(version)) throw e; }
      }
    } finally { await fd.close(); }
  }
  function request(n, dir) {
    if (closed) return;
    if (target !== undefined && (dir !== direction || Math.abs(n - target) > Math.max(8, capacity))) stop();
    target = n;
    direction = dir;
    if (has(n)) {
      if (timer) { clearTimeout(timer); timer = null; }
      stats.hits++;
    } else if (!timer) watch();
    if (!task) task = run().catch(fail);
    signal();
  }
  function close() {
    if (!closed) {
      closed = true;
      stop();
      for (const image of cache.values()) image.close();
      cache.clear();
      canvas = ctx = null;
      pool.length = 0;
      closing = Promise.allSettled([task,...copies]).then(() => budget.release(token));
    }
    return closing;
  }
  return { request, close, get: n => cache.get(n), stats,
    get revision(){return revision;}, ordinals:()=>cache.keys() };
}

function canScrub(info) { return descriptions.has(info); }

function createScrub(info, stamp, env, options) {
  if (!canScrub(info)) return null;
  return require('./scrub-window.cjs').create(info, descriptions.get(info), stamp, env, options);
}

module.exports = { register, create, halfPlane, needsPackets, canScrub, createScrub,
  supports: info => descriptions.get(info)?.codec === 'h264' };
