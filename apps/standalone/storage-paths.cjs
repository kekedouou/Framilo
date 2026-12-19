'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { safePath, createLibraryStore } = require('./library-store.cjs');
const digest = b => crypto.createHash('sha256').update(b).digest('hex');
const normalized = value => path.resolve(value).toLowerCase();
function overlaps(a, b) { const x = normalized(a), y = normalized(b); return x === y || x.startsWith(y + path.sep) || y.startsWith(x + path.sep); }
function ensure(io, directory) {
  let parent = directory;
  while (!io.existsSync(parent)) {
    const next=path.dirname(parent);
    if(next===parent)throw Error('存储设备不可用，请检查路径。');
    parent=next;
  }
  safePath(io, parent, true); io.mkdirSync(directory, { recursive: true }); safePath(io, directory, true);
}
function read(io, file, max = 8 * 1024 ** 2) { const stat = safePath(io, file); if (stat.size > max) throw Error('数据文件超过迁移容量限制。'); return io.readFileSync(file); }
function inventory(io, root) {
  safePath(io, root, true); const files = []; let bytes = 0;
  function visit(directory) {
    safePath(io, directory, true);
    for (const name of io.readdirSync(directory)) {
      if (directory === root && name === 'session.lock') continue; // Held by this migration, never copied.
      const file = path.join(directory, name), relative = path.relative(root, file).replaceAll('\\', '/');
      const stat = io.lstatSync(file);
      if (stat.isDirectory()) {
        if (!/^(annotation-data|annotation-data\/(?:[a-f0-9]{64}|visibility|styles))$/.test(relative)) throw Error('存在未知或活动目录，未迁移。'); visit(file);
      } else {
        if (!/^(library\.json|memory-settings\.json|migration\.json|annotation-data\/owner\.json|annotation-data\/(?:[a-f0-9]{64}|visibility|styles)\/r-\d{12}\.json)$/.test(relative)) throw Error('存在未知或活动文件，未迁移。');
        if (relative === 'migration.json') continue;
        const value = read(io, file); bytes += value.length; if (bytes > 256 * 1024 ** 2 || files.length >= 16384) throw Error('永久数据超过本次256MiB迁移容量。');
        files.push({ name: relative, bytes: value.length, sha256: digest(value) });
      }
    }
  }
  visit(root); return files.sort((a, b) => a.name.localeCompare(b.name));
}
function migrateData({ source, target, io = fs, activate }) {
  if (![source, target].every(p => typeof p === 'string' && path.isAbsolute(p))) throw Error('迁移目录必须是绝对路径。');
  source = path.resolve(source); target = path.resolve(target);
  if (overlaps(source, target)) throw Error('源目录与目标目录不能相同或嵌套。');
  safePath(io, source, true);
  const releaseSource = require('./write-lease.cjs').acquire({ root: source, name: 'session', io }); let releaseTarget, transferred = false;
  try {
    ensure(io, target); releaseTarget = require('./write-lease.cjs').acquire({ root: target, name: 'session', io });
    const result = copyData({ source, target, io });
    if (activate) { activate(result, releaseTarget); transferred = true; }
    return result;
  } finally { if (!transferred) releaseTarget?.(); releaseSource(); }
}
function copyData({ source, target, io }) {
  if (![source, target].every(p => typeof p === 'string' && path.isAbsolute(p))) throw Error('迁移目录必须是绝对路径。');
  source = path.resolve(source); target = path.resolve(target);
  if (overlaps(source, target)) throw Error('源目录与目标目录不能相同或嵌套。');
  const document = createLibraryStore({ root: source, io }).snapshot(), files = inventory(io, source), identity = digest(JSON.stringify(files));
  ensure(io, target); const journal = path.join(target, 'migration.json');
  const expected = { owner: 'framilo-data-migration-v1', libraryId: document.id, identity, files };
  if (io.existsSync(journal)) {
    let previous; try { previous = JSON.parse(read(io, journal)); } catch (_) { throw Error('目标迁移记录未知或损坏，未覆盖。'); }
    if (JSON.stringify(previous) !== JSON.stringify(expected)) throw Error('目标有不同迁移或未知数据，未覆盖。');
    // Resumed directories may contain only this transaction's expected files.
    const current = inventory(io, target); for (const item of current) if (!files.some(f => f.name === item.name && f.sha256 === item.sha256)) throw Error('目标包含未知或变化的文件。');
  } else {
    if (io.readdirSync(target).some(name => name !== 'session.lock')) throw Error('目标目录包含未知内容，未覆盖。');
    const fd = io.openSync(journal, 'wx'); try { io.writeFileSync(fd, JSON.stringify(expected)); io.fsyncSync(fd); } finally { io.closeSync(fd); }
  }
  for (const item of files) {
    const output = path.join(target, item.name), input = path.join(source, item.name); ensure(io, path.dirname(output));
    if (digest(read(io, input)) !== item.sha256) throw Error('源数据在迁移期间变化。');
    if (!io.existsSync(output)) io.copyFileSync(input, output, fs.constants.COPYFILE_EXCL);
    const outputFd = io.openSync(output, 'r+'); try { io.fsyncSync(outputFd); } finally { io.closeSync(outputFd); }
    if (digest(read(io, output)) !== item.sha256) throw Error('目标读回不一致，原路径保持可用。');
  }
  if (JSON.stringify(inventory(io, source)) !== JSON.stringify(files)) throw Error('源数据在迁移期间变化。');
  if (JSON.stringify(createLibraryStore({ root: target, io }).snapshot()) !== JSON.stringify(document)) throw Error('目标标注索引读回不一致。');
  return { status: 'verified', source, target, identity, bytes: files.reduce((n, f) => n + f.bytes, 0) };
}
function createPathPreferences({ profile, dataRoot, cacheRoot, thumbnailRoot, io = fs }) {
  ensure(io, profile); const file = path.join(profile, 'paths.json');
  const defaults = { owner: 'framilo-paths-v1', dataRoot, cacheRoot };
  if (thumbnailRoot) defaults.thumbnailRoot = thumbnailRoot;
  function validate(value) {
    const keys = ['dataRoot', 'cacheRoot'];
    if (value?.thumbnailRoot !== undefined) keys.push('thumbnailRoot');
    if (!value || Object.keys(value).sort().join(',') !== [...keys, 'owner'].sort().join(',') ||
        value.owner !== defaults.owner || !keys.every(key => typeof value[key] === 'string' && path.isAbsolute(value[key]))) {
      throw Error('路径设置格式无法识别。');
    }
    const next = { ...defaults, ...value };
    if (overlaps(next.dataRoot, next.cacheRoot) || next.thumbnailRoot &&
        (overlaps(next.thumbnailRoot, next.dataRoot) || overlaps(next.thumbnailRoot, next.cacheRoot) && normalized(next.thumbnailRoot)!==normalized(path.join(next.cacheRoot,'thumbnails')))) {
      throw Error('标注、媒体缓存和缩略图目录必须分离。');
    }
    return next;
  }
  function snapshot() { return validate(io.existsSync(file) ? JSON.parse(read(io, file, 65536)) : defaults); }
  function save(value) {
    snapshot(); const next = validate({ owner: defaults.owner, ...value }), bytes = Buffer.from(JSON.stringify(next)), temporary = file + '.' + crypto.randomUUID() + '.next';
    let fd;
    try {
      fd = io.openSync(temporary, 'wx'); io.writeFileSync(fd, bytes); io.fsyncSync(fd); io.closeSync(fd); fd = undefined;
      if (!read(io, temporary).equals(bytes)) throw Error('路径设置读回失败。');
      if (io.existsSync(file)) safePath(io, file); io.renameSync(temporary, file);
      if (JSON.stringify(snapshot()) !== bytes.toString()) throw Error('路径设置提交尚未确认。');
      return next;
    } finally { if (fd !== undefined) io.closeSync(fd); if (io.existsSync(temporary)) { safePath(io, temporary); io.unlinkSync(temporary); } }
  }
  function consolidate() {
    const current=snapshot(), target=path.join(current.cacheRoot,'thumbnails');
    if(current.thumbnailRoot&&normalized(current.thumbnailRoot)===normalized(target))return current;
    const next=validate({...current,thumbnailRoot:target});
    // An upgrade keeps the old files. Never infer a successful move from a new preference alone.
    require('./thumbnail-store.cjs').migrateThumbnails(current.thumbnailRoot,target);
    return save(next);
  }
  return { snapshot, save, consolidate };
}
module.exports = { migrateData, createPathPreferences, overlaps };
