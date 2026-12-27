'use strict';
// Runs only in the isolated, verified MSI worker. Do not start the application or Eagle.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { safePath } = require('./library-store.cjs');
const { createPathPreferences, directoryIdentity } = require('./storage-paths.cjs');
const { acquire } = require('./write-lease.cjs');
const contract = require('./runtime/standalone-contract.cjs');
const present = file => !!fs.lstatSync(file,{throwIfNoEntry:false});
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const read = (file, max = contract.MAX_BYTES) => {
  if (safePath(fs,file).size > max) throw Error('资料超出安全检查范围，保留原件。');
  return fs.readFileSync(file);
};
function inspect(profile) {
  safePath(fs,profile,true);
  if (present(path.join(profile,'storage-init.json'))) throw Error('标注目录尚未完成初始化，保留全部资料。');
  const pathsFile = path.join(profile,'paths.json');
  const config = read(pathsFile,65536);
  const {dataRoot,cacheRoot,thumbnailRoot} = createPathPreferences({profile}).snapshot();
  const identity = directoryIdentity(fs,dataRoot);
  const file = path.join(dataRoot,'library.json');
  // A fresh profile may have preferences but no first library write yet.
  const bytes = present(file) ? read(file) : null;
  if (!bytes && fs.readdirSync(dataRoot).some(name=>!['memory-settings.json','library.lock','session.lock'].includes(name)))
    throw Error('原标注索引缺失，保留资料。');
  const state = bytes ? contract.document(JSON.parse(bytes)) : {media:[]};
  const locator = path.join(profile,'retained-library.json');
  const record = {owner:'framilo-retained-v1',dataRoot,libraryId:state.id,...identity};
  // A library may have been substituted since first use. Uninstall must never adopt it.
  if (bytes ? !present(locator) || !isDeepStrictEqual(record,JSON.parse(read(locator,65536))) : present(locator))
    throw Error('原标注位置已变化，保留全部资料。');
  // A different disk or a new empty folder at the same path is not proof of
  // proxy removal. Bind the actual volume and directory to the prepare ticket.
  let cacheIdentity=null;
  try { cacheIdentity=directoryIdentity(fs,cacheRoot); } catch { /* Keep offline cache evidence. */ }
  const token = hash(JSON.stringify([record,hash(config),bytes && hash(bytes),cacheIdentity]));
  return {pathsFile,config,dataRoot,cacheRoot,cacheIdentity,thumbnailRoot,file,bytes,state,locator,record,token};
}
function prepare(profile) {
  const current = inspect(profile);
  for (const name of ['session.lock','library.lock']) {
    if (fs.existsSync(path.join(current.dataRoot,name))) throw Error('资料仍被占用。');
  }
  return current.token;
}
function project(state) {
  const next = contract.clone(state);
  next.categories = [];
  next.lastOpened = null;
  next.revision++;
  // Preserve deletion revisions, source identity, aliases and offline Eagle reconciliation.
  next.media = next.media.filter(row=>row.records.length || row.eagleSource);
  for (const row of next.media) {
    row.favorite = false;
    row.categoryId = null;
    delete row.lastViewedAt;
    // Local drawings/imports on Eagle sources need this bit to remain discoverable.
    // Never infer it from synced notes, a favorite, or a category.
    // cleared can remain true after an explicit reimport into the same row.
    if (!row.kept || row.hiddenFromGallery || !row.records.some(note=>!note.deleted)) delete row.kept;
  }
  return contract.document(next);
}
function durableCopy(file,bytes) {
  const fd=fs.openSync(file,'wx');
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  if (!read(file).equals(bytes)) throw Error('卸载保护读回失败。');
}
const PROXY_BUDGET_MS=5000;
async function retireProxies(profile,cacheRoot,identity,sources,now) {
  const deadline=now()+PROXY_BUDGET_MS;
  function checkpoint() {
    if(now()>=deadline) throw Error('代理清理超时，保留未核验的文件。');
  }
  if(!identity || !isDeepStrictEqual(identity,directoryIdentity(fs,cacheRoot)))
    throw Error('缓存盘离线或目录已变化，保留代理信息。');
  fs.accessSync(cacheRoot,fs.constants.R_OK);
  const options=path.join(profile,'playback-options.json');
  if(!present(options)){
    const proxies=path.join(cacheRoot,'framilo-proxies-v1');
    if(present(proxies)){
      safePath(fs,proxies,true);
      if(fs.readdirSync(proxies).length)throw Error('代理验证信息缺失，保留缓存位置。');
    }
    return;
  }
  const before=read(options);
  if(Object.keys(JSON.parse(before)).sort().join(',')!=='automatic,denied,disabled,muted,owner,pinned,quota,salt,volume')
    throw Error('播放偏好包含未知设置，保留代理。');
  const playback=require('./playback-options.cjs').createOptions(profile);
  if(!read(options).equals(before))throw Error('播放偏好已变化。');
  const store=require('./proxy-files.cjs').openStore(cacheRoot,playback,{checkpoint});
  for (const item of store.items.values()) {
    if(!sources.has(path.resolve(item.filePath).toLowerCase()))await store.remove(item);
  }
  // The namespace may be absent on a new cache, but an offline drive, unknown
  // contents or an inaccessible namespace cannot prove that cleanup completed.
  checkpoint();
  if (present(store.dir)) {
    safePath(fs,store.dir,true);
    if(fs.readdirSync(store.dir).length) throw Error('存在无法清理的代理文件。');
  }
  if (store.blocked.size || store.items.size || !isDeepStrictEqual(identity,directoryIdentity(fs,cacheRoot)) ||
      !read(options).equals(before))
    throw Error('无法确认代理已清理，保留路径和验证信息。');
  return before;
}
function retireDrawingPreferences(dataRoot,key,sources) {
  const root=path.join(dataRoot,'annotation-data'),dir=path.join(root,key);
  if(!present(dir))return;
  safePath(fs,dir,true);
  const {OWNER,MAX_BYTES}=require('./runtime/drawing-store.cjs');
  const model=require('./runtime/drawing-model.js');
  function checkOwner() {
    if(!isDeepStrictEqual(JSON.parse(read(path.join(root,'owner.json'),1024)),{owner:OWNER}) ||
        present(path.join(root,'maintenance-'+key+'.lock'))) throw Error('圈画设置目录归属不明或仍在使用。');
  }
  checkOwner();
  // Validate all revisions first. A newer revision must not be discarded if
  // this would uncover an unknown or damaged revision as the new current one.
  const revisions=fs.readdirSync(dir).sort().map(name=>{
    if(!/^r-\d{12}\.json$/.test(name))throw Error('圈画设置目录包含未知或未提交的文件。');
    const file=path.join(dir,name),bytes=read(file,MAX_BYTES),value=JSON.parse(bytes);
    const revision=Number(name.slice(2,14));
    const body=key==='visibility'?{visible:value.visible}:{styles:model.validateStyles(value.styles)};
    if(!revision || (key==='visibility' && typeof body.visible!=='boolean') ||
        !isDeepStrictEqual(value,{owner:OWNER,key,scope:null,revision,...body}) ||
        sources.has(path.resolve(file).toLowerCase()))throw Error('圈画设置格式无法确认。');
    return {file,digest:hash(bytes)};
  });
  for(const {file,digest} of revisions){
    checkOwner();
    if(hash(read(file,MAX_BYTES))!==digest)throw Error('圈画设置已变化。');
    fs.unlinkSync(file);
  }
}
async function commit(profile,token,{now=()=>performance.now()}={}) {
  const current=inspect(profile);
  if (current.token!==token) {
    // Loss of the cache drive after prepare is a partial failure. Make no
    // changes, including to the library, until a fresh ticket can be issued.
    if(!current.cacheIdentity)return {retained:1};
    throw Error('标注或缓存位置已变化，跳过清理。');
  }
  const {dataRoot,cacheRoot,thumbnailRoot,file,bytes,state,locator,record,pathsFile,config}=current;
  const releaseSession = acquire({root:dataRoot,name:'session'});
  let committed=bytes;
  function confirmBinding() {
    if (!read(pathsFile,65536).equals(config) || present(path.join(profile,'storage-init.json')) ||
        !isDeepStrictEqual({volume:record.volume,directoryId:record.directoryId},directoryIdentity(fs,dataRoot)) ||
        (committed ? !read(file).equals(committed) || !isDeepStrictEqual(record,JSON.parse(read(locator,65536))) :
          present(locator) || present(file))) throw Error('定位信息未确认。');
  }
  let releaseLibrary;
  try {
    releaseLibrary = acquire({root:dataRoot});
    if (inspect(profile).token!==token) throw Error('原标注位置已变化。');
    if (bytes) {
      const backup=path.join(dataRoot,'uninstall-original.json');
      const staged=path.join(dataRoot,'uninstall-'+crypto.randomUUID()+'.next');
      const target=Buffer.from(JSON.stringify(project(state)));
      // If the process stops here the old index or its independently verified backup survives.
      durableCopy(backup,bytes);
      durableCopy(staged,target);
      if (inspect(profile).token!==token) throw Error('原标注已变化。');
      fs.renameSync(staged,file);
      if (!read(file).equals(target) || !read(backup).equals(bytes)) throw Error('资料提交未确认，原件已保留。');
      committed=target;
      confirmBinding();
      fs.unlinkSync(backup);
    }
    const sources = new Set(state.media.filter(m=>m.filePath).map(m=>path.resolve(m.filePath).toLowerCase()));
    let retained = 0;
    function discard(folder,name,valid,max) {
      const item=path.join(folder,name);
      try {
        if(!present(item))return;
        const content=read(item,max);
        if (sources.has(path.resolve(item).toLowerCase()) || !valid(JSON.parse(content),content) || !read(item,max).equals(content))
          throw Error('无法确认文件归属。');
        fs.unlinkSync(item);
      } catch { retained++; }
    }
    let before;
    try { before=await retireProxies(profile,cacheRoot,current.cacheIdentity,sources,now); }
    catch { retained++; }
    confirmBinding();
    if(!retained && thumbnailRoot) {
      try { retained+=require('./thumbnail-store.cjs').retireStills(thumbnailRoot,state.media); }
      catch { retained++; }
    }
    if(!retained && before)discard(profile,'playback-options.json',(_,content)=>content.equals(before));
    const keepPaths=retained>0;
    discard(profile,'appearance.json',v=>['light','dark'].includes(v));
    discard(profile,'playback-position.json',value=>{
      contract.fields(value,['version','id','sha256','frame']);
      contract.fields(value.frame,['frameId','frameOrdinal','time']);
      contract.id(value.id);
      return typeof value.sha256==='string' && require('./playback-checkpoint.cjs').valid(value);
    },4096);
    discard(dataRoot,'memory-settings.json',value=>{
      const preferences=require('./runtime/preferences.cjs');
      if(value.proxyDiskGiB!==undefined)preferences.diskValue(value.proxyDiskGiB);
      return preferences.createMemoryPreferences({pluginRoot:dataRoot}).snapshot().persisted;
    },4096);
    for(const key of ['visibility','styles']) {
      try { retireDrawingPreferences(dataRoot,key,sources); } catch { retained++; }
    }
    // Preserve both the cache location and its authentication material for a later retry.
    if(!bytes || keepPaths)return {retained};
    confirmBinding();
    fs.unlinkSync(pathsFile);
    return {retained};
  } finally { try { releaseLibrary?.(); } finally { releaseSession(); } }
}
module.exports={prepare,commit,project};
if (require.main===module) {
  const [profile,token]=process.argv.slice(2);
  Promise.resolve().then(async()=>{
    if (!token) process.stdout.write(prepare(profile));
    else if ((await commit(profile,token)).retained) process.exitCode=2;
  }).catch(error=>{console.error(error.message);process.exitCode=1;});
}
