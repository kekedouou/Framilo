'use strict';

const fs = require('fs');
const { spawn: spawnDefault } = require('child_process');
const { fingerprint, safePath } = require('./library-store.cjs');
const { createThumbnailStore, isJPEG, MAX_IMAGE_BYTES } = require('./thumbnail-store.cjs');

const stampOf = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
const asImage = bytes => 'data:image/jpeg;base64,' + bytes.toString('base64');

function createMediaPreviews({ library, thumbnailRoot, ffmpeg, ffprobe, readDuration, onMetadata = () => {}, spawn = spawnDefault, verifySource = fingerprint, readPresented, currentFrames }) {
  const disk = createThumbnailStore(thumbnailRoot);
  const removed = new Set();
  const memory = new Map(), verified = new Map(), pending = new Map();
  const queue = [];
  const controller = new AbortController();
  let active, child, packetIndex, closed = false, playback = 'idle';

  function describe(mediaId, recordId) {
    const row = library.snapshot().media.find(media => media.id === mediaId);
    if (!row || row.missing) throw Error('视频已经失联。');
    const stat = safePath(fs, row.filePath);
    if (stat.size !== row.bytes) throw Error('视频内容已变化，旧缩略图未使用。');
    const record = recordId === null ? null : row.records.find(note => note.id === recordId && !note.deleted);
    if (recordId !== null && !record) throw Error('标注已变化。');
    const ordinal = record ? record.frame.ordinal : 0, time = ordinal === null ? record.frame.time : null;
    const stamp = stampOf(stat);
    return { row, record, ordinal, time, stamp, key: [row.sha256, ordinal ?? 't' + time, stamp].join(':') };
  }

  function remember(key, bytes) {
    if (memory.size >= 48) memory.delete(memory.keys().next().value);
    const value = asImage(bytes);
    memory.set(key, value);
    return value;
  }

  function rememberVerified(source, stat) {
    if (verified.size >= 48) verified.delete(verified.keys().next().value);
    verified.set(source.filePath, { stamp: stampOf(stat), source });
  }

  async function frameTiming(row, ordinal, stamp) {
    if (ordinal === null || ordinal === 0) return null;
    const frames = currentFrames?.(row);
    if (frames?.length) {
      const frame = frames[ordinal];
      if (!frame) throw Error('源视频没有这一帧。');
      if (frame.ptsTicks != null && frame.timeBase) return frame;
    }
    if (!ffprobe) return null;
    // Gallery views have no player index. Demux once for the current file, without decoding its pictures.
    if (!packetIndex || packetIndex.path !== row.filePath || packetIndex.stamp !== stamp) {
      const index = { path: row.filePath, stamp, ticks: null };
      const { runJson } = require('./runtime/native-backend.cjs');
      try {
        const raw = await runJson(ffprobe, ['-v','error','-select_streams','v:0','-show_entries','stream=time_base:packet=pts','-of','json',row.filePath],
          controller.signal, 16 * 1024 ** 2);
        const base = String(raw.streams?.[0]?.time_base).split('/').map(Number);
        const ticks = raw.packets?.map(packet => packet.pts);
        if (base.length === 2 && base.every(n => Number.isSafeInteger(n) && n > 0) &&
            ticks?.length && ticks.length <= 120000 && ticks.every(Number.isSafeInteger)) {
          ticks.sort((a, b) => a - b);
          if (ticks.every((n, i) => !i || n !== ticks[i - 1])) {
            index.ticks = ticks;
            index.timeBase = base;
          }
        }
      } catch (error) { if (controller.signal.aborted) throw error; }
      packetIndex = index;
    }
    if (!packetIndex.ticks) return null;
    if (ordinal >= packetIndex.ticks.length) throw Error('源视频没有这一帧。');
    return { ptsTicks: packetIndex.ticks[ordinal], timeBase: packetIndex.timeBase };
  }

  async function generate({ row, record, ordinal, time, stamp, key, regenerate }) {
    const previous = verified.get(row.filePath);
    const source = previous?.stamp === stamp ? previous.source : await verifySource(row.filePath, controller.signal);
    if (source.sha256 !== row.sha256 || source.bytes !== row.bytes || stampOf(safePath(fs, row.filePath)) !== stamp) {
      throw Error('视频内容已变化，旧缩略图未使用。');
    }
    verified.set(row.filePath, { stamp, source });
    if (verified.size > 48) verified.delete(verified.keys().next().value);
    if (closed) throw Error('缩略图服务已关闭。');
    if (record && readPresented) {
      let captured;
      try { captured = await readPresented(row, record); } catch (_) {}
      if (captured && captured.length <= MAX_IMAGE_BYTES && isJPEG(captured) &&
          !closed && stampOf(safePath(fs, row.filePath)) === stamp) {
        if(removed.has(row.id))throw Error('视频已移除。');
        disk.write(key, captured, regenerate);
        return remember(key, captured);
      }
    }
    if (closed) throw Error('缩略图服务已关闭。');
    const timing = await frameTiming(row, ordinal, stamp);
    let bytes;
    if (timing) {
      // Seek near the target and admit only its original timestamp. VFR and non-zero stream origins are preserved.
      const ticks = BigInt(timing.ptsTicks), [num, den] = timing.timeBase;
      const seconds = Number(ticks) * num / den;
      const seek = seconds > .05 ? ['-seek_timestamp', '1', '-ss', (seconds - .05).toFixed(6), '-noaccurate_seek'] : [];
      bytes = await extract(row.filePath, ['-copyts', ...seek], 'settb=' + num + '/' + den + ',trim=start_pts=' + ticks + ':end_pts=' + (ticks + 1n) + ',', { allowSeekFailure:true });
    }
    if (!bytes) {
      // Some older containers cannot target a unique timestamp. Decode by ordinal only for that case.
      bytes = await extract(row.filePath, time === null ? [] : ['-ss', String(time)], ordinal ? 'select=eq(n\\,' + ordinal + '),' : '');
    }
    if (!bytes) throw Error('源视频中没有可核对的缩略帧。');
    if (stampOf(safePath(fs, row.filePath)) !== stamp) throw Error('读取时视频内容发生变化。');
    if(removed.has(row.id))throw Error('视频已移除。');
    disk.write(key, bytes, regenerate);
    return remember(key, bytes);
  }

  function extract(file, seek, selection, { allowSeekFailure = false } = {}) {
    if (closed) throw Error('缩略图服务已关闭。');
    return new Promise((resolve, reject) => {
      const filter = selection + 'setpts=PTS-STARTPTS,scale=640:360:force_original_aspect_ratio=decrease:reset_sar=1';
      const process = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-threads', '1', ...seek, '-i', file, '-map','0:v:0',
        '-filter_threads', '1', '-vf', filter, '-fps_mode','passthrough','-frames:v', '1', '-an', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child = process;
      let total = 0, failure, stderr = '';
      const chunks = [];
      const timer = setTimeout(() => { failure = Error('缩略图读取超时。'); process.kill(); }, 30000);
      process.stdout.on('data', chunk => {
        total += chunk.length;
        if (total > MAX_IMAGE_BYTES) { failure = Error('缩略图超过容量上限。'); process.kill(); }
        else if (!failure) chunks.push(chunk);
      });
      process.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2048); });
      process.on('error', error => { failure = error; });
      process.on('close', code => {
        clearTimeout(timer);
        child = null;
        const image = Buffer.concat(chunks);
        if (closed || failure) return reject(failure || Error('缩略图服务已关闭。'));
        if (code !== 0 || image.length && !isJPEG(image)) {
          if (allowSeekFailure && code > 0) return resolve(null);
          return reject(Error('缩略图未完成：' + stderr));
        }
        resolve(image.length ? image : null);
      });
    });
  }

  function pump() {
    if (closed || active || !queue.length || ['preparing', 'seeking', 'closing'].includes(playback)) return;
    const visible = queue.findIndex(job => !job.background);
    if (playback === 'playing' && visible === -1) return;
    const job = queue.splice(Math.max(0, visible), 1)[0];
    active = generate(job.input).then(job.resolve, job.reject).finally(() => {
      pending.delete(job.input.key);
      active = null;
      pump();
    });
  }

  let metadataWork = Promise.resolve();
  const queuedMetadata = new Set();
  function queueDuration(input) {
    const { row, stamp } = input;
    if (!readDuration || row.duration != null || queuedMetadata.has(row.id)) return;
    queuedMetadata.add(row.id);
    metadataWork = metadataWork.then(async () => {
      if (closed || ['playing', 'seeking', 'preparing'].includes(playback)) return;
      const duration = await readDuration(row.filePath, controller.signal);
      if (!closed && stampOf(safePath(fs, row.filePath)) === stamp && Number.isFinite(duration) && duration > 0) {
        library.rememberDuration(row.id, duration);
        onMetadata();
      }
    }).catch(() => {}).finally(() => queuedMetadata.delete(row.id));
  }
  async function get(mediaId, recordId = null, background = false, regenerate = false) {
    const input = describe(mediaId, recordId);
    if(!input.row.hiddenFromGallery)removed.delete(mediaId);
    const value = await getImage(input, background, regenerate);
    if (recordId == null && !background) queueDuration(input);
    return value;
  }
  async function getImage(input, background, regenerate) {
    if (closed) throw Error('缩略图服务已关闭。');
    if (!regenerate) {
      if (memory.has(input.key)) return memory.get(input.key);
      const stored = disk.read(input.key);
      if (stored) return remember(input.key, stored);
    }
    input.regenerate = regenerate;
    const previous = pending.get(input.key);
    if (previous) {
      if (!background) { previous.background = false; pump(); }
      return previous.promise;
    }
    let job;
    const promise = new Promise((resolve, reject) => { job = { input, background, resolve, reject }; });
    job.promise = promise;
    pending.set(input.key, job);
    queue.push(job);
    pump();
    return promise;
  }

  return {
    get, rememberVerified,
    retire(rows,keep) {
      for(const row of rows)removed.add(row.id);
      for(const key of memory.keys())if(rows.some(row=>key.startsWith(row.sha256+':')))memory.delete(key);
      return require('./thumbnail-store.cjs').retireStills(thumbnailRoot,rows,keep);
    },
    setPlaybackState(value) { playback = value; pump(); },
    async close() {
      closed = true;
      controller.abort();
      for (const job of queue.splice(0)) job.reject(Error('缩略图服务已关闭。'));
      child?.kill();
      await Promise.all([active, metadataWork]);
      pending.clear();
      memory.clear();
      verified.clear();
      packetIndex = null;
    }
  };
}

module.exports = { createMediaPreviews };
