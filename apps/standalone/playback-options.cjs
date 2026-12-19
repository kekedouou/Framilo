'use strict';
// One per standalone profile. No media paths or annotation data in this document.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { safePath, ensureRoot } = require('./library-store.cjs');
const QUOTAS = [1, 2, 5, 10, 20, 50, 100];
const version = 'framilo-playback-1', maximum = 4 * 1024 ** 2;
function check(value) {
  if (!value || value.owner !== version || !Number.isFinite(value.volume) || value.volume < 0 || value.volume > 1 ||
      typeof value.muted !== 'boolean' || typeof value.automatic !== 'boolean' || !QUOTAS.includes(value.quota) ||
      !/^[a-f0-9]{64}$/.test(value.salt) ||
      !['denied','pinned','disabled'].every(k => Array.isArray(value[k]) && value[k].every(id => typeof id === 'string' && /^[a-f0-9-]{32,64}$/.test(id))))
    throw Error('播放偏好格式无法辨认，原文件保留。');
  return value;
}
function createOptions(profile) {
  ensureRoot(fs, profile);
  const file = path.join(profile, 'playback-options.json');
  function read() {
    if (safePath(fs, file).size > maximum) throw Error('播放偏好过大，原文件保留。');
    return fs.readFileSync(file,'utf8');
  }
  let original = fs.existsSync(file) ? read() : null;
  let state = original !== null ? check(JSON.parse(original)) : {
    owner:version, volume:1, muted:false, automatic:true, quota:10, salt:crypto.randomBytes(32).toString('hex'),
    denied:[], pinned:[], disabled:[]
  };
  function save(patch) {
    const next = check({ ...state, ...patch }), bytes = JSON.stringify(next);
    if (Buffer.byteLength(bytes) > maximum) throw Error('播放偏好超过容量上限。');
    if ((fs.existsSync(file) ? read() : null) !== original) throw Error('播放偏好已变化，请重新打开。');
    if (original === bytes) return;
    const stage = file + '.' + crypto.randomUUID() + '.next';
    const fd = fs.openSync(stage,'wx');
    try {
      try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(stage,file);
      if (read() !== bytes) throw Error('播放偏好保存结果无法确认。');
      state = next; original = bytes;
    } finally { if (fs.existsSync(stage)) { safePath(fs,stage); fs.unlinkSync(stage); } }
  }
  function preferences() {
    const { volume, muted, automatic, quota } = state;
    return { volume, muted, automatic, quota };
  }
  function configure(patch) {
    if (!patch || Object.keys(patch).some(key => !Object.hasOwn(preferences(),key))) throw Error('未知播放设置。');
    save(patch); return preferences();
  }
  function key(kind,row) {
    if (kind === 'pinned') return row.id;
    return crypto.createHmac('sha256',state.salt).update(kind === 'denied' ? row.sha256 : row.id + ':' + row.sha256).digest('hex');
  }
  function mark(row, changes) {
    const patch = {};
    for (const [kind,enabled] of Object.entries(changes)) {
      const id = key(kind,row), values = new Set(state[kind]);
      if (enabled) values.add(id); else values.delete(id);
      patch[kind] = [...values];
    }
    save(patch);
  }
  function sign(data) { return crypto.createHmac('sha256',state.salt).update(data).digest('hex'); }
  return { sign, preferences, configure, mark, has:(kind,row)=>state[kind].includes(key(kind,row)) };
}
module.exports = { createOptions, QUOTAS };
