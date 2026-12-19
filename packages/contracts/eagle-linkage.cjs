'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const protocol = 1;
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const canonical = file => path.resolve(file).toLowerCase();
const libraryKey = file => digest(canonical(file));
const validPath = value => typeof value === 'string' && value.length < 32768 && !value.includes('\0') && path.isAbsolute(value);
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const validToken = value => typeof value === 'string' && /^[a-f0-9]{48}$/.test(value);
const token = () => crypto.randomBytes(24).toString('hex');

function activation({ library, itemId, token: key }) {
  if (!validPath(library) || itemId !== null && !validId(itemId) || !validToken(key)) throw Error('Eagle 打开请求格式无效。');
  return '--framilo-eagle=' + Buffer.from(JSON.stringify({ library, itemId, key })).toString('base64url');
}
function parseActivation(arg, key) {
  if (typeof arg !== 'string' || !arg.startsWith('--framilo-eagle=') || arg.length > 48000) throw Error('Eagle 打开请求无效。');
  const { library, itemId, key: supplied } = JSON.parse(Buffer.from(arg.slice('--framilo-eagle='.length), 'base64url').toString('utf8'));
  if (!validToken(key) || !validToken(supplied) || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(supplied))) throw Error('Eagle 打开请求未授权。');
  activation({ library, itemId, token: key });
  return { library, itemId };
}
function safe(file, dir = false) {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || canonical(fs.realpathSync(file)) !== canonical(file) ||
      (dir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) throw Error('联动数据路径无效。');
  for (let parent = path.dirname(file); path.dirname(parent) !== parent; parent = path.dirname(parent)) {
    if (fs.lstatSync(parent).isSymbolicLink()) throw Error('联动路径经过链接。');
  }
  return stat;
}
function createBridge(profile, { direct = false, maxBytes = 4 * 1024 * 1024 } = {}) {
  if (!validPath(profile)) throw Error('联动路径无效。');
  const dir = direct ? path.resolve(profile) : path.join(profile, 'eagle-link');
  const file = name => {
    if (!/^[a-z0-9-]{1,120}$/.test(name)) throw Error('联动数据名称无效。');
    return path.join(dir, name + '.json');
  };
  function ensure() {
    let parent = dir;
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    safe(parent, true); fs.mkdirSync(dir, { recursive: true }); safe(dir, true);
  }
  function read(name) {
    const target = file(name);
    try {
      if (safe(target).size > maxBytes) throw Error('联动数据超过容量上限。');
      return JSON.parse(fs.readFileSync(target, 'utf8'));
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  function write(name, value) {
    const target = file(name), data = JSON.stringify(value);
    if (Buffer.byteLength(data) > maxBytes) throw Error('联动数据超过容量上限。');
    ensure();
    if (fs.existsSync(target)) safe(target);
    const next = target + '.' + token() + '.next';
    let fd;
    try {
      fd = fs.openSync(next, 'wx'); fs.writeFileSync(fd, data); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      fs.renameSync(next, target);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      if (fs.existsSync(next)) fs.unlinkSync(next);
    }
  }
  function lease(library) {
    ensure();
    const lock = file('writer-' + libraryKey(library)), owner = process.pid + ':' + token();
    let fd;
    try { fd = fs.openSync(lock, 'wx'); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      safe(lock);
      const previous = fs.readFileSync(lock, 'utf8'), pid = /^([1-9]\d*):[a-f0-9]{48}$/.exec(previous)?.[1];
      if (!pid) throw Error('联动写入正在进行或锁身份未知。');
      try { process.kill(Number(pid), 0); } catch (failure) {
        if (failure.code === 'ESRCH') {
          const reaper = lock + '.recovery';
          const claim = fs.openSync(reaper, 'wx');
          try {
            if (fs.readFileSync(lock, 'utf8') !== previous) throw Error('联动写锁归属已变化。');
            fs.renameSync(lock, lock + '.' + token() + '.retired');
            fd = fs.openSync(lock, 'wx');
          } finally {
            fs.closeSync(claim);
            fs.unlinkSync(reaper);
          }
        }
      }
      if (fd === undefined) throw Error('联动写入正在进行，请完成当前保存后重试。');
    }
    try { fs.writeFileSync(fd, owner); } finally { fs.closeSync(fd); }
    return () => { if (fs.readFileSync(lock, 'utf8') === owner) fs.unlinkSync(lock); };
  }
  const state = library => read('state-' + libraryKey(library));
  return { read, write, lease, state, owns: library => ['transferring', 'linked'].includes(state(library)?.phase),
    setState: (library, phase) => write('state-' + libraryKey(library), { protocol, phase }) };
}
function installedTarget(target) {
  if (target?.protocol !== protocol || !validToken(target.key) || !validPath(target.executable)) return null;
  const name = path.basename(target.executable).toLowerCase();
  if (target.entry === null ? name !== 'framilo.exe' : name !== 'electron.exe' || !validPath(target.entry)) return null;
  try {
    safe(target.executable);
    if (target.entry !== null) {
      const expected = path.join(target.entry, 'node_modules', 'electron', 'dist', 'electron.exe');
      if (canonical(expected) !== canonical(target.executable)) return null;
      const manifest = path.join(target.entry, 'package.json');
      if (safe(manifest).size > 32768) return null;
      const info = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (info.name !== 'framilo-standalone' || info.main !== 'main.cjs') return null;
      safe(path.join(target.entry, info.main));
    }
    return target;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error instanceof SyntaxError) return null;
    throw error;
  }
}

// The local installer (or first portable launch) records only an installation
// location and handoff key. No window, media library or preferences are created.
function registerStandalone(profile, executable, entry, { manual = false } = {}) {
  const bridge = createBridge(profile);
  const previous = bridge.read('standalone');
  if (!manual && previous?.protocol === protocol && previous.mode === 'plugin') return previous;
  const target = { protocol, key: validToken(previous?.key) ? previous.key : token(), executable, entry };
  if (!installedTarget(target)) throw Error('无法确认 Framilo 独立版安装位置。');
  if (previous?.protocol !== protocol || previous.key !== target.key ||
      previous.executable !== executable || previous.entry !== entry) bridge.write('standalone', target);
  return target;
}
module.exports = { protocol, validPath, validId, validToken, token, canonical, libraryKey, digest, activation, parseActivation, safe, createBridge,
  installedTarget, registerStandalone };
