'use strict';
// A producer publishes an entire verified directory. Its name authenticates the
// row and the three small control files. Never follow a stored path.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { safePath, ensureRoot } = require('./library-store.cjs');
const control = ['complete.json','owner.json','last-use.json'];
const files = [...control,'video.mp4'];
const invalid = () => Error('代理文件已变化或归属不明，已保留原文件。');
const stamp = s => [s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join('/');
async function digest(file, checkpoint) {
  const before=stamp(safePath(fs,file)), hash=crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) {
    checkpoint?.();
    hash.update(chunk);
  }
  if (before!==stamp(safePath(fs,file))) throw invalid();
  return hash.digest('hex');
}
function openStore(cacheRoot, options, {checkpoint} = {}) {
  const dir = path.join(cacheRoot,'framilo-proxies-v1',options.sign('namespace').slice(0,16));
  const items = new Map(), blocked = new Set();
  function inspect(folder,id,checkName=true) {
    safePath(fs,folder,true);
    if (!/^[a-f0-9-]{36}$/.test(id) || fs.readdirSync(folder).sort().join()!==files.slice().sort().join()) throw invalid();
    const data = control.map((name,i)=>{
      const file = path.join(folder,name);
      if (safePath(fs,file).size > (i ? 2048 : 64*1024**2)) throw invalid();
      return fs.readFileSync(file,'utf8');
    });
    const name = id+'-'+options.sign(JSON.stringify([id,...data])).slice(0,32);
    if (checkName && path.basename(folder)!==name) throw invalid();
    const meta=JSON.parse(data[0]),owner=JSON.parse(data[1]),filePath=path.join(folder,'video.mp4');
    const stat = safePath(fs,filePath);
    if (owner.sourceHash!==meta.sourceHash || !meta.allKeyFrames || !meta.bytes || stat.size!==meta.bytes ||
        !/^[a-f0-9]{64}$/.test(meta.sha256)) throw invalid();
    return {id,name,folder,filePath,hash:meta.sourceHash,bytes:meta.bytes,stamp:stamp(stat),meta};
  }
  const ticket = ({id,name,folder,filePath,hash,bytes,stamp}) => ({id,name,folder,filePath,hash,bytes,stamp});
  if (fs.existsSync(dir)) {
    safePath(fs,dir,true);
    for (const name of fs.readdirSync(dir)) {
      checkpoint?.();
      const match=/^([a-f0-9-]{36})-[a-f0-9]{32}$/.exec(name);
      if (!match) continue;
      const id=match[1];
      try {
        if (items.has(id)||blocked.has(id)) throw invalid();
        items.set(id,ticket(inspect(path.join(dir,name),id)));
      } catch { blocked.add(id); items.delete(id); }
    }
  }
  function get(row) {
    const item=items.get(row.id);
    if(!item||item.hash!==row.sha256)return null;
    try { return item.stamp===stamp(safePath(fs,item.filePath)) ? item : null; } catch { return null; }
  }
  async function validate(item) {
    checkpoint?.();
    const current=inspect(item.folder,item.id);
    if (item.name!==current.name || item.stamp!==current.stamp || await digest(current.filePath,checkpoint)!==current.meta.sha256) throw invalid();
    const checked=inspect(item.folder,item.id);
    if (checked.stamp!==current.stamp) throw invalid();
    return checked;
  }
  async function asset(row) {
    const item=get(row);
    if (!item) return null;
    const {meta,filePath,folder}=item.verified?inspect(item.folder,item.id):await validate(item);
    item.verified=true;
    return {...meta,directory:folder,filePath};
  }
  function publish(row,result) {
    const item=inspect(result.directory,row.id,false);
    if (blocked.has(row.id)||items.has(row.id)||item.hash!==row.sha256||item.meta.sha256!==result.sha256) throw invalid();
    ensureRoot(fs,dir);
    const dest=path.join(dir,item.name);
    if(fs.existsSync(dest)) throw invalid();
    fs.renameSync(item.folder,dest);
    items.set(row.id,ticket(inspect(dest,row.id)));
  }
  async function remove(item) {
    if (!item) return;
    if (items.get(item.id)!==item) throw invalid();
    await validate(item);
    if (items.get(item.id)!==item) throw invalid();
    const before=inspect(item.folder,item.id);
    if (before.stamp!==item.stamp) throw invalid();
    // A cooperative uninstall budget may interrupt a hash, never a confirmed deletion.
    checkpoint?.();
    for(const name of files.slice().reverse()) fs.unlinkSync(path.join(item.folder,name));
    fs.rmdirSync(item.folder);items.delete(item.id);
  }
  async function copyTo(target) {
    const moved=[];
    for (const item of items.values()) {
      await validate(item);
      const existing=target.items.get(item.id);
      if(existing) {
        if(existing.name!==item.name)throw invalid();
        await target.validate(existing);
      } else {
        if(target.blocked.has(item.id))throw invalid();
        ensureRoot(fs,target.dir);
        const stage=path.join(target.dir,'.copy-'+crypto.randomUUID());
        fs.mkdirSync(stage);
        const created=[];
        try {
          for (const name of files) {
            const file=path.join(stage,name);
            await fs.promises.copyFile(path.join(item.folder,name),file,fs.constants.COPYFILE_EXCL);
            created.push([file,stamp(safePath(fs,file))]);
          }
          const copy=inspect(stage,item.id,false);
          if(copy.name!==item.name||await digest(copy.filePath)!==copy.meta.sha256)throw invalid();
          const dest=path.join(target.dir,item.name);
          if(fs.existsSync(dest))throw invalid();
          fs.renameSync(stage,dest);
          target.items.set(item.id,ticket(inspect(dest,item.id)));
        } finally {
          if(fs.existsSync(stage)){
            for(const [file,original] of created)if(stamp(safePath(fs,file))===original)fs.unlinkSync(file);
            if(!fs.readdirSync(stage).length)fs.rmdirSync(stage);
          }
        }
      }
      moved.push(item);
    }
    return moved;
  }
  return {dir,items,blocked,get,asset,publish,remove,validate,copyTo,
    usage:()=>Array.from(items.values()).reduce((n,item)=>n+item.bytes,0)};
}
module.exports={openStore};
