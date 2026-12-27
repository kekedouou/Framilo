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
function createPathPreferences({ profile, dataRoot, cacheRoot, thumbnailRoot, isolated = false, io = fs }) {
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
    if (isolated && ['dataRoot','cacheRoot','thumbnailRoot'].some(key => next[key] !== defaults[key]))
      throw Error('验收版资料路径超出隔离范围，请检查当前档案。');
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
function present(io, file) {
  try { io.lstatSync(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function directoryIdentity(io, directory) {
  safePath(io,directory,true);
  const {dev, ino} = io.lstatSync(directory,{bigint:true});
  return {volume: String(dev), directoryId: String(ino)};
}

// Receipt updates are read back before publication. Never replace an unknown record.
function publishReceipt(io,file,value,expected=null) {
  const stage=file+'.'+crypto.randomUUID()+'.next', bytes=Buffer.from(JSON.stringify(value));
  const fd=io.openSync(stage,'wx');
  try {
    try { io.writeFileSync(fd,bytes); io.fsyncSync(fd); } finally { io.closeSync(fd); }
    if (!read(io,stage,65536).equals(bytes) ||
        (expected ? !read(io,file,65536).equals(expected) : present(io,file)))
      throw Error('资料位置记录已变化，未覆盖。');
    io.renameSync(stage,file);
    if (!read(io,file,65536).equals(bytes)) throw Error('资料位置记录读回失败。');
    return bytes;
  } finally {
    if (present(io,stage)) { safePath(io,stage); io.unlinkSync(stage); }
  }
}

// Claim a new library before creating the first child directory. A retry may
// reuse only this exact volume and directory, with no unexpected contents.
function claimRoot(io,profile,base,existing,saved) {
  const file=path.join(profile,'storage-init.json');
  const pending=present(io,file) ? read(io,file,65536) : null;
  if (!pending && existing) return;
  if (pending && !present(io,base)) throw Error('请连接原安装盘后重试。');
  ensure(io,base);
  const marker={owner:'framilo-storage-init-v1',base,...directoryIdentity(io,base)};
  if (pending && !require('node:util').isDeepStrictEqual(JSON.parse(pending),marker))
    throw Error('首次使用的资料目录已变化，请检查原盘。');
  if (saved && (normalized(saved.dataRoot)!==normalized(path.join(base,'data')) ||
                normalized(saved.cacheRoot)!==normalized(path.join(base,'cache'))))
    throw Error('首次使用的资料目录与已保存位置冲突。');
  // The shared profile already contains preferences and Chromium files. Only
  // the data directory must be empty here. A cross-drive root is exclusive.
  if (base===profile && present(io,path.join(base,'data'))) {
    const data=path.join(base,'data');
    safePath(io,data,true);
    if (io.readdirSync(data).length) throw Error('首次初始化目录已有其他资料，已停止。');
  }
  if (base!==profile) for (const name of io.readdirSync(base)) {
    if (!pending || !['data','cache'].includes(name)) throw Error('安装盘已有其他 Framilo 资料，未覆盖。');
    const dir=path.join(base,name);
    safePath(io,dir,true);
    if (io.readdirSync(dir).length) throw Error('已有其他资料，未继续初始化。');
  }
  const expected=pending || publishReceipt(io,file,marker);
  return () => {
    if (!read(io,file,65536).equals(expected)) throw Error('初始化记录已变化。');
    io.unlinkSync(file);
  };
}
function previousCache(saved,appRoot) {
  if (!saved) return false;
  const rel=path.relative(normalized(appRoot),normalized(saved.cacheRoot));
  if (!rel || path.isAbsolute(rel) || rel==='..' || rel.startsWith('..'+path.sep)) return false;
  const first=rel.split(path.sep)[0];
  return !/^(resources|locales|swiftshader|license|version)$|\.(exe|dll|pak|dat|bin|json|html|txt)$/i.test(first);
}
function bindLibrary(io,locator,retained,original,data,libraryId,releaseClaim) {
  const record={owner:'framilo-retained-v1',dataRoot:data,libraryId:libraryId || retained?.libraryId || crypto.randomUUID(),
    ...directoryIdentity(io,data)};
  const expected=retained?.initializing===true ? {...record,initializing:true} : record;
  if (retained && !require('node:util').isDeepStrictEqual(retained,expected))
    throw Error('标注库身份与原记录不符，请检查原盘后重试。');
  if (!libraryId) {
    // Reserve the ID before the first index write, so even a failed first
    // launch cannot adopt a replacement library at this path on restart.
    const pending={...record,initializing:true};
    if (!retained) original=publishReceipt(io,locator,pending);
    // Do not retire the root claim until the more specific ID is durable.
    if (releaseClaim) releaseClaim();
    createLibraryStore({root:data,io,binding:pending});
  }
  if (!retained || retained.initializing) publishReceipt(io,locator,record,original);
  return Object.freeze(record);
}

// Do not call ensureRoot or createLibraryStore until the saved location is verified.
// They can legitimately create a directory for a *new* library.
function resolveStorage({profile, appRoot, cacheRoot, development = false, isolated = false, io = fs}) {
  const legacy = path.join(profile, 'data');
  const file = path.join(profile, 'paths.json');
  const locator = path.join(profile, 'retained-library.json');
  const prefs = createPathPreferences({profile, dataRoot:legacy, cacheRoot:cacheRoot || path.join(profile,'cache'),
    thumbnailRoot:isolated ? path.join(cacheRoot || path.join(profile,'cache'),'thumbnails') : path.join(profile,'thumbnails'),
    isolated, io});
  const existing = present(io,file);
  const saved = existing ? prefs.snapshot() : null;
  if (isolated && present(io,locator)) throw Error('验收版不能接管卸载保留的资料。');
  const original = present(io,locator) ? read(io,locator,65536) : null;
  const retained = original ? JSON.parse(original) : null;
  let dataRoot = saved?.dataRoot;
  if (retained !== null) {
    if (retained.owner !== 'framilo-retained-v1' || !path.isAbsolute(retained.dataRoot) ||
        !retained.libraryId || (saved && normalized(dataRoot) !== normalized(retained.dataRoot)))
      throw Error('标注目录记录冲突，请检查原盘后重试。');
    dataRoot = retained.dataRoot;
  } else if (present(io,locator)) throw Error('标注目录记录无效。');
  const claiming = !development && !isolated && present(io,path.join(profile,'storage-init.json'));
  if (!dataRoot && !claiming && present(io,path.join(legacy,'library.json'))) dataRoot = legacy;
  let libraryId;
  if (dataRoot) {
    if (!present(io,dataRoot)) throw Error('无法找到原标注目录，请连接原磁盘后重试。');
    const identity = directoryIdentity(io,dataRoot);
    const library = path.join(dataRoot,'library.json');
    if (present(io,library)) {
      const index=JSON.parse(read(io,library));
      libraryId=require('./runtime/standalone-contract.cjs').document(index).id;
    }
    if (retained && (identity.volume !== retained.volume || identity.directoryId !== retained.directoryId ||
          (libraryId ? libraryId !== retained.libraryId : retained.initializing !== true)))
      throw Error('标注库身份与原记录不符，请检查原盘后重试。');
    if (claiming && libraryId) throw Error('首次初始化目录已有其他索引，未绑定。');
    if (!libraryId && io.readdirSync(dataRoot).some(name=>{
      // Only an uncompleted first index with its reserved ID may retry past
      // abandoned staging files. The lease itself still enforces exclusivity.
      if (retained?.initializing && /^library-(?:lock-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.next$/i.test(name))
        return false;
      return /^(?:library-|uninstall-|migration\.json|annotation-data$)/i.test(name);
    })) throw Error('原标注索引缺失，请核对原磁盘和备份后重试。');
  }
  const base = existing || development || isolated ? profile : require('./cache-default.cjs').defaultStorageRoot({profile,appRoot});
  const cache = saved?.cacheRoot || cacheRoot || path.join(base,'cache');
  const data = dataRoot || path.join(base,'data');
  const newRoot = !saved && !retained && base !== profile;
  if (!development && saved && overlaps(data,appRoot))
    throw Error('请先备份标注，在旧版设置中将标注目录迁到程序目录外，确认作品可读后再升级。请勿直接卸载。');
  if (!development && ((newRoot && overlaps(base,appRoot)) || overlaps(data,appRoot) ||
      (overlaps(cache,appRoot) && !previousCache(saved,appRoot))))
    throw Error('程序、标注和缓存目录不能相互包含，请检查安装位置。');
  if (overlaps(data,cache)) throw Error('标注和缓存目录冲突。');
  if (!dataRoot && !development && present(io,data) && io.readdirSync(data).length)
    throw Error('目标标注目录已有资料，未创建或替换标注库。');
  // A legacy profile with only data/library.json needs a cache, not a new library.
  const claim = !development && !isolated && (claiming || (!existing && !dataRoot)) &&
    claimRoot(io,profile,existing ? path.dirname(data) : base,existing,saved);
  ensure(io,data);
  ensure(io,cache);
  for (const dir of [data,cache]) io.accessSync(dir,fs.constants.R_OK | fs.constants.W_OK);
  if (!existing) prefs.save({dataRoot:data, cacheRoot:cache,
    thumbnailRoot:!isolated && present(io,path.join(profile,'thumbnails')) ? path.join(profile,'thumbnails') : path.join(cache,'thumbnails')});
  const initial = directoryIdentity(io,data);
  const binding = !isolated && !development ? bindLibrary(io,locator,retained,original,data,libraryId,claim) : null;
  if (binding) libraryId=binding.libraryId;
  function annotationDirectory() {
    const current = prefs.snapshot().dataRoot;
    const observed = directoryIdentity(io,current);
    if (normalized(current)!==normalized(data) || observed.directoryId!==initial.directoryId || observed.volume!==initial.volume)
      throw Error('标注目录已变化，请检查磁盘后重新打开 Framilo。');
    if (libraryId && JSON.parse(read(io,path.join(data,'library.json'))).id!==libraryId)
      throw Error('标注索引已变化，请核对原磁盘后重试。');
    return current;
  }
  return {snapshot:prefs.snapshot,annotationDirectory,binding};
}
module.exports = { migrateData, createPathPreferences, overlaps, resolveStorage, directoryIdentity };
