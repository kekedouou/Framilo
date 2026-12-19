'use strict';
const fs = require('node:fs/promises');

// Only accept a single constant-duration sample run, with no composition offsets
// or trim. Variable-rate, fragmented and unfamiliar timelines use the packet scan.
async function constantTiming(file, video, signal) {
  const count = Number(video.nb_frames);
  if (!Number.isInteger(count) || count < 1 || count > 120000 || video.start_pts !== 0) return null;
  const fd = await fs.open(file, 'r');
  try {
    const length = (await fd.stat()).size;
    async function read(at, size) {
      signal?.throwIfAborted();
      const bytes = Buffer.alloc(size);
      const result = await fd.read(bytes, 0, size, at);
      if (result.bytesRead !== size) throw Error('Short MP4 box');
      return bytes;
    }
    let movie;
    for (let offset = 0, boxes = 0; offset + 8 <= length && boxes < 128; boxes++) {
      const header = await read(offset, 8);
      const type = header.toString('ascii', 4, 8);
      let size = header.readUInt32BE(), prefix = 8;
      if (size === 1) { size = Number((await read(offset + 8, 8)).readBigUInt64BE()); prefix = 16; }
      if (!Number.isSafeInteger(size) || size < prefix || size > length - offset) return null;
      if (type === 'moov') {
        if (size > 8 * 1024 ** 2) return null;
        movie = await read(offset + prefix, size - prefix);
        break;
      }
      offset += size;
    }
    if (!movie) return null;
    function children(data, wanted) {
      const result = [];
      for (let pos = 0; pos < data.length;) {
        if (data.length - pos < 8) throw Error('Invalid MP4 box');
        const size = data.readUInt32BE(pos);
        if (size < 8 || size > data.length - pos) throw Error('Invalid MP4 box');
        if (data.toString('ascii', pos + 4, pos + 8) === wanted) result.push(data.subarray(pos + 8, pos + size));
        pos += size;
      }
      return result;
    }
    function one(data, type) {
      const values = children(data, type);
      if (values.length !== 1) throw Error('Missing or duplicate MP4 box');
      return values[0];
    }
    if (children(movie, 'mvex').length) return null;
    for (const track of children(movie, 'trak')) {
      const header = one(track, 'tkhd');
      if (header[0] !== 0 || header.readUInt32BE(12) !== Number(video.id)) continue;
      const mdia = one(track, 'mdia'), media = one(mdia, 'mdhd');
      if (media[0] !== 0 || video.time_base !== '1/' + media.readUInt32BE(12)) return null;
      if (one(mdia, 'hdlr').toString('ascii', 8, 12) !== 'vide') return null;
      const edits = children(track, 'edts');
      if (edits.length) {
        const list = one(one(track, 'edts'), 'elst');
        if (list.length !== 20 || list.readUInt32BE() !== 0 || list.readUInt32BE(4) !== 1 ||
            list.readInt32BE(12) !== 0 || list.readUInt32BE(16) !== 65536) return null;
      }
      const table = one(one(mdia, 'minf'), 'stbl');
      if (children(table, 'ctts').length || children(table, 'cslg').length) return null;
      const times = one(table, 'stts'), sizes = one(table, 'stsz');
      if (times.length !== 16 || times.readUInt32BE() !== 0 || times.readUInt32BE(4) !== 1 ||
          times.readUInt32BE(8) !== count || sizes.readUInt32BE(8) !== count) return null;
      const delta = times.readUInt32BE(12);
      if (!delta || delta * count !== video.duration_ts || delta * count !== media.readUInt32BE(16)) return null;
      const sync = children(table, 'stss');
      const syncFrames = [];
      if (sync.length) {
        const box = sync[0], entries = box.readUInt32BE(4);
        if (sync.length !== 1 || box.readUInt32BE(0) !== 0 || entries > count || box.length !== 8 + entries * 4) return null;
        for (let i = 0; i < entries; i++) {
          const ordinal = box.readUInt32BE(8 + 4*i) - 1;
          if (ordinal < 0 || ordinal >= count || (i && ordinal <= syncFrames[i-1])) return null;
          syncFrames.push(ordinal);
        }
      }
      return { count, delta, syncFrames };
    }
    return null;
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  } finally { await fd.close(); }
}
module.exports = { constantTiming };
