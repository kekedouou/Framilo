'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { safePath } = require('./library-store.cjs');

function valid(value) {
  const frame = value?.frame;
  return value?.version === 1 && typeof value.id === 'string' && /^[a-f0-9]{64}$/.test(value.sha256) &&
    Number.isSafeInteger(frame?.frameId) && frame.frameId >= 0 &&
    Number.isSafeInteger(frame.frameOrdinal) && frame.frameOrdinal >= 0 &&
    Number.isFinite(frame.time) && frame.time >= 0;
}

function createPlaybackCheckpoint(profile) {
  const file = path.join(profile, 'playback-position.json');
  let published;
  function read(source) {
    try {
      if (safePath(fs, file).size > 4096) return null;
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      return valid(value) && source?.id === value.id && source.sha256 === value.sha256 ? value.frame : null;
    } catch (_) { return null; }
  }

  function remember({ source, state, playback }) {
    if (!['paused', 'playing'].includes(state) || !playback || playback.pendingTargets || playback.frameHeld) return;
    const { frameId, frameOrdinal, time } = playback;
    const value = { version: 1, id: source?.id, sha256: source?.sha256, frame: { frameId, frameOrdinal, time } };
    if (!valid(value)) return;
    const bytes = JSON.stringify(value);
    if (bytes === published) return;
    if (fs.existsSync(file)) safePath(fs, file);
    const stage = file + '.' + randomUUID() + '.next';
    const fd = fs.openSync(stage, 'wx');
    try {
      try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(stage, file);
      published = bytes;
    } finally {
      if (fs.existsSync(stage)) { safePath(fs, stage); fs.unlinkSync(stage); }
    }
  }

  function forget(row) {
    if(read(row)){safePath(fs,file);fs.unlinkSync(file);published=undefined;}
  }
  return { read, remember, forget };
}

module.exports = { createPlaybackCheckpoint, valid };
