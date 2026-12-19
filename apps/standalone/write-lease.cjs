'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const defaultIdentity = require('./runtime/process-identity.cjs').createIdentity();
function failure(reason, message) {
  return Object.assign(Error(message), { leaseFailure: reason });
}
function recover(action, file, fields) {
  const result = require('child_process').spawnSync(path.join(__dirname, 'runtime/native/lease-recovery.exe'), [action], {
    windowsHide: true, shell: false, timeout: 10000, maxBuffer: 65536,
    env: { ...process.env, FRAMILO_LEASE_PATH: file, ...fields }
  });
  if (!result.error && result.status === 2) throw failure('changed', '写锁仍活动或身份变化，未回收。');
  if (result.error || result.status !== 0) throw failure('tool', '无法运行数据恢复工具，请修复安装后重试。');
}
function retire(file, expected, stat) {
  if (process.platform !== 'win32') throw Error('无法独占核对残留写锁，原件保留。');
  recover('retire', file, {
    FRAMILO_LEASE_BYTES: Buffer.from(expected).toString('base64'), FRAMILO_LEASE_INODE: stat.ino.toString(),
    FRAMILO_LEASE_VOLUME: stat.dev.toString(), FRAMILO_LEASE_LINKS: stat.nlink.toString()
  });
}
function acquire({ root, io = fs, identity = defaultIdentity, retireLease = retire, name = 'library' }) {
  if (!['library', 'session'].includes(name)) throw Error('未知锁类型。');
  const { safePath } = require('./library-store.cjs');
  const lock = path.join(root, name + '.lock'), token = crypto.randomUUID(), stage = path.join(root, name + '-lock-' + token + '.next');
  const own = { owner: 'framilo-' + name + '-writer-v1', token, processIdentity: identity.self(), children: [] };
  function read() {
    try {
      safePath(io, root, true);
      const value = io.lstatSync(lock);
      if (!value.isFile() || value.isSymbolicLink() || value.size > 8192 || ![1, 2].includes(value.nlink) || io.realpathSync(lock).toLowerCase() !== path.resolve(lock).toLowerCase()) throw Error('identity');
    }
    catch (_) { throw Error('写锁包含未知文件或归属无法确认。'); }
    const stat = io.lstatSync(lock, { bigint: true }), bytes = io.readFileSync(lock, 'utf8'), value = JSON.parse(bytes);
    if (value.owner !== own.owner || !/^[a-f0-9-]{36}$/.test(value.token || '') || !Array.isArray(value.children) || value.children.length) throw Error('写锁归属未知。');
    let interruptedStage = null;
    if (stat.nlink === 2n) {
      interruptedStage = path.join(root, name + '-lock-' + value.token + '.next');
      const other = io.lstatSync(interruptedStage, { bigint: true });
      if (!other.isFile() || other.isSymbolicLink() || other.ino !== stat.ino || other.dev !== stat.dev || other.nlink !== 2n || io.readFileSync(interruptedStage, 'utf8') !== bytes) throw Error('写锁硬链接归属未知。');
    }
    return { value, bytes, stat, interruptedStage };
  }
  let recovered = false;
  if (io.existsSync(lock)) {
    let old;
    try { old = read(); }
    catch (_) { throw failure('unknown', '写锁归属未知，已保留原文件。'); }
    const inspection = identity.inspect(old.value);
    if (!inspection.safe) {
      const busy = ['original-process-still-alive','original-process-is-this-running-process'].includes(inspection.reason);
      throw failure(busy ? 'busy' : 'unknown', '数据正在写入或活动进程尚未确认结束。');
    }
    // Kernel-exclusive handle checks inode, volume, bytes and final path before deleting that exact file.
    // A competing new writer keeps its handle open, so recovery cannot move or delete its lease.
    retireLease(lock, old.bytes, old.stat);
    if (old.interruptedStage) {
      // This is the other name of the same fully written owner record, not annotation data.
      // A changed or still-open object is retained as diagnostic evidence.
      try { const s = io.lstatSync(old.interruptedStage, { bigint: true }); if (s.ino === old.stat.ino && s.dev === old.stat.dev && s.nlink === 1n) retireLease(old.interruptedStage, old.bytes, s); } catch (_) {}
    }
    recovered = true;
  }
  const bytes = JSON.stringify(own); let fd;
  try {
    fd = io.openSync(stage, 'wx'); io.writeFileSync(fd, bytes); io.fsyncSync(fd);
    try { io.linkSync(stage, lock); }
    catch (error) {
      if (process.platform !== 'win32' || !['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      if (!recovered) throw failure('changed', '无法取得写入权限，文件已保留。');
      // A retired NTFS name can stay delete-pending. The helper retries exclusive link
      // creation without overwriting a new owner or blocking on browser shared memory.
      recover('publish', lock, { FRAMILO_LEASE_STAGE: stage });
    }
    io.unlinkSync(stage);
  } catch (error) {
    if (fd !== undefined) io.closeSync(fd);
    if (io.existsSync(stage)) { safePath(io, stage); io.unlinkSync(stage); }
    throw error;
  }
  let released = false, descriptorClosed = false;
  return () => {
    if (released) return;
    try { if (read().bytes !== bytes) throw Error('写锁归属变化，已保留。'); }
    finally { if (!descriptorClosed) { io.closeSync(fd); descriptorClosed = true; } }
    io.unlinkSync(lock); released = true;
  };
}
module.exports = { acquire, retire };
