'use strict';
const { openStore } = require('./proxy-files.cjs');
const { dimensions } = require('./runtime/preview-profile.cjs');
const { proxyEstimate } = require('./runtime/media-policy.cjs');
const GB = 1000000000;
function policy({quota,automatic},used,high) {
  if(used>=quota*GB || high>quota*GB-used)return 'skip';
  return high>=GB?'ask':automatic?'auto':'skip';
}
// Manual, automatic and restored previews can all request the same reader.
// Hold one request per session and asset. A seek can invalidate a probe frame
// without invalidating the user's choice, so recheck the current target.
function createTakeover({now=Date.now,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}) {
  let pending;
  function start(session,row,token,allowed) {
    const initial=session.snapshot(), epoch=initial.epoch;
    const matches=state=>state.epoch===epoch&&state.source?.id===row.id&&state.source.sha256===row.sha256;
    if(!matches(initial)||!allowed())return Promise.resolve({status:'superseded'});
    if(pending?.session===session&&pending.epoch===epoch&&pending.id===row.id&&pending.token===token)return pending.task;
    const op=pending={session,epoch,id:row.id,token};
    const current=()=>pending===op&&allowed()&&matches(session.snapshot());
    const stale={status:'superseded'};
    const run=async()=>{
      const deadline=now()+30000;
      while(current()){
        const state=session.snapshot(), p=state.playback;
        if(p?.proxyActive)return {status:'ready'};
        if(['error','empty','closed'].includes(state.state))return stale;
        if(['paused','playing'].includes(state.state)&&!p?.pendingTargets&&!p?.frameHeld&&
           !state.drawings?.draft&&!state.comments?.draft&&state.exportState?.status!=='busy'){
          try { await session.adoptProxy(row,current); }
          catch(error){if(!current())return stale;throw error;}
          if(!current())return stale;
          if(session.snapshot().playback?.proxyActive)return {status:'ready'};
        }
        if(now()>=deadline)throw Error('代理暂时无法接管，仍在使用原片。请稍后重试。');
        await wait(120);
      }
      return stale;
    };
    op.task=run().finally(()=>{if(pending===op)pending=null;});
    return op.task;
  }
  return {start,cancel(){pending=null;}};
}
async function produce(task, {tools,cacheRoot,limit,update,hardware}) {
  const temp=require('./runtime/temporary-media.cjs').createTemporaryMedia({pluginRoot:cacheRoot});
  const signal=task.abort.signal;
  let producer;
  try {
    await temp.ready;
    if(signal.aborted)return;
    const info=await require('./runtime/native-backend.cjs').inspect(task.row,tools,'1080p',signal,()=>{},temp.spawn,undefined,true);
    if(signal.aborted)return;
    if(info.source.sha256!==task.row.sha256)throw Error('原片已变化，未生成代理。');
    producer=require('./runtime/whole-proxy.cjs').createWholeProxy({
      tools,cacheRoot:temp.directory,temporary:true,spawn:temp.spawn,reserveSpace:temp.reserve,
      standaloneReservation:limit,limitBytes:100*1024**3,onChange:update
    });
    const job=producer.start({source:info.source,frames:info.frames,width:info.width,height:info.height,
      duration:info.frames.at(-1).end,video:info.sourceVideo,encoder:hardware?'nvidia':'cpu',validationHardware:hardware});
    task.job=job;
    const result=await job.ready;
    await job.release();
    if(!result && !signal.aborted)throw Error(job.snapshot().message);
    if(result && !signal.aborted && result.bytes<=limit()) task.publish(result);
  } finally {
    try { await producer?.close(); } finally { await temp.close(); }
  }
}
function createManager({options,cacheRoot,tools,notify=()=>{},takeover=()=>{},generate=produce,store=openStore(cacheRoot,options)}) {
  const tasks=new Map(), errors=new Map(), queue=[];
  let running=null, visible=true, watching=null, openingTask=null, question, frozen=false, serial=0;
  function adopt(row) {
    Promise.resolve().then(()=>takeover(row)).catch(error=>{errors.set(row.id,error.message);notify(row.id,false);});
  }
  const allowance=()=>options.preferences().quota*GB-store.usage();
  const allowed=high=>policy(options.preferences(),store.usage(),high);
  function view(row,live=false) {
    const item=live?store.items.get(row.id):store.get(row), task=tasks.get(row.id);
    return {phase:item?'ready':task?.phase||'none',token:item?.name||task?.token||'none',
      enabled:!!item&&!options.has('disabled',row),error:errors.get(row.id)||null,
      progress:task?.progress||0,bytes:item?.bytes||0};
  }
  function stop(task) {
    task.abort.abort();
    task.job?.cancel();
    if(task===running)return task.done;
    const index=queue.indexOf(task);if(index>=0)queue.splice(index,1);
    tasks.delete(task.row.id);notify(task.row.id,true);
  }
  function next() {
    if(running||frozen||!queue.length)return;
    const index=queue.findIndex(t=>t.manual);
    const [t]=queue.splice(Math.max(index,0),1), row=t.row;
    running=t;t.phase='running';
    const limit=()=>t.manual?Infinity:Math.min(GB-1,allowance());
    let last=0;
    function update(s) {
      if(running!==t||t.abort.signal.aborted||Date.now()-last<150)return;
      last=Date.now();t.progress=Math.max(0,Math.min(.99,s.progress||0));notify(row.id,false);
    }
    t.publish=result=>{
      if(t.abort.signal.aborted||result.bytes>limit())return;
      store.publish(row,result);
      options.mark(row,{disabled:!!t.keepOriginal});
      t.completed=true;
      if(openingTask?.token===t.token)openingTask.completed=true;
    };
    t.done=Promise.resolve().then(async()=>{
      if(t.abort.signal.aborted || !t.manual && (!visible || watching!==row.id || allowed(t.high)!=='auto'))return;
      await generate(t,{cacheRoot,tools,limit,update,hardware:t.hardware});
    }).catch(error=>{
      if(!t.abort.signal.aborted) {
        const full=error.code==='ENOSPC'||/空间不足|ENOSPC|No space left on device/i.test(error.message);
        errors.set(row.id,full?'磁盘空间不足，已停止生成代理。可在视频封面删除不需要的代理后重试，原片仍可播放。':error.message);
      }
    }).finally(()=>{
      tasks.delete(row.id);running=null;
      notify(row.id,true);
      if(t.completed&&!t.keepOriginal&&visible&&watching===row.id&&!frozen){
        if(openingTask?.token===t.token)openingTask=null;
        adopt(row);
      }
      next();
    });
    notify(row.id,true);
  }
  function enqueue(row,manual,high,hardware) {
    if (frozen||row.missing||!row.filePath||tasks.has(row.id)||store.items.has(row.id)||store.blocked.has(row.id))
      throw Error('视频或代理状态已变化，请重新查看封面。');
    if(manual)options.mark(row,{pinned:true,denied:false});
    const task={row,high,hardware,manual,token:++serial,phase:'waiting',abort:new AbortController()};
    errors.delete(row.id);queue.push(task);tasks.set(row.id,task);next();notify(row.id,true);
  }
  function leave(nextId) {
    question?.abort();question=null;watching=nextId;
    for(const t of tasks.values())if(!t.manual&&t.row.id!==nextId)stop(t);
  }
  async function watch(row,info,ask,hardware,explicit) {
    leave(row.id);
    // A job may publish after resolve() chose the original, before open committed.
    const late=openingTask;openingTask=null;
    if(late?.id===row.id&&late.completed&&!tasks.has(row.id)&&visible&&!frozen&&view(row).enabled)adopt(row);
    if(!explicit||!info||!visible||frozen||tasks.has(row.id)||store.items.has(row.id)||store.blocked.has(row.id)||options.has('denied',row))return;
    errors.delete(row.id);
    const size=dimensions(info.sourceVideo,'1080p');
    const {low,high}=proxyEstimate(Math.ceil(size.width/2)*2,Math.ceil(size.height/2)*2,info.frames.length);
    const rule=allowed(high);
    if(rule==='skip')return;
    if(rule==='ask'){
      const control=question=new AbortController();
      try {
        const estimate='预计占用 '+(low/GB).toFixed(2)+'–'+(high/GB).toFixed(2)+' GB';
        const result=await ask({kind:'large-proxy',title:'生成视频代理？',estimate,
          body:estimate+'。确认后会保留此视频和代理。',choices:[{value:'generate',label:'确认生成'},{value:'source',label:'继续播放原片'}]},control.signal);
        if(control.signal.aborted||result!=='generate'||allowed(high)!=='ask')return;
      }catch(error){if(control.signal.aborted)return;throw error;}
      finally {if(question===control)question=null;}
    }
    if (visible&&!frozen&&watching===row.id&&!tasks.has(row.id))enqueue(row,rule==='ask',high,hardware);
  }
  function enabled(row,value) {
    if(!store.get(row))throw Error('代理状态已变化。');
    options.mark(row,{disabled:!value});notify(row.id,true);
  }
  async function action(row,action,token,hardware) {
    if(frozen)throw Error('请等待缓存操作完成。');
    const before=view(row);
    if(before.token!==token)throw Error('代理状态已变化，请重新查看封面。');
    if(action==='generate'&&before.phase==='none'){
      if(watching===row.id)question?.abort();
      enqueue(row,true,null,hardware);
    }else if(action==='toggle'&&before.phase==='ready'&&!row.missing)enabled(row,!before.enabled);
    else if(action==='delete'&&before.phase==='ready'){
      await store.remove(store.get(row));
      options.mark(row,{denied:true,disabled:false});notify(row.id,true);
    }else if(action==='cancel'&&before.phase==='waiting'||action==='stop'&&before.phase==='running'){
      await stop(tasks.get(row.id));
    }else throw Error('代理操作已变化，请再次确认。');
  }
  async function resolve(row) {
    const job=tasks.get(row.id);
    openingTask=job&&!store.items.has(row.id)?{id:row.id,token:job.token}:null;
    if(options.has('disabled',row))return null;
    try {
      const asset=await store.asset(row);
      if(asset)errors.delete(row.id);
      return asset;
    }
    catch(error){ errors.set(row.id,error.message);return null; }
  }
  async function freeze(exit=false) {
    frozen=true;const previous=watching;leave(null);
    if(!exit)watching=previous;
    if(exit)for(const t of tasks.values())stop(t);
    const current=running;
    await current?.done;
    if(!exit&&current?.manual&&!current.completed)throw Error('当前代理未完成，缓存位置未切换。');
  }
  async function forget(row) {
    if(watching===row.id)leave(null);
    const t=tasks.get(row.id);if(t)await stop(t);
    await store.remove(store.get(row));
    options.mark(row,{disabled:false,pinned:false});
    errors.delete(row.id);
  }
  return {view,watch,action,enabled,resolve,forget,freeze,leave,
    pinned:row=>options.has('pinned',row),usage:()=>store.usage(),store:()=>store,
    override(row,value=true){const t=tasks.get(row.id);if(t)t.keepOriginal=value;},
    configure(){if(allowance()<=0)question?.abort();for(const t of tasks.values())if(!t.manual&&allowed(t.high)!=='auto')stop(t);},
    visible(value){
      visible=value;
      if(!visible){
        // Stop implicit work, but keep the viewed row for a confirmed job
        // that can still finish after a warm restore.
        const prior=watching;leave(null);watching=prior;
      }
    },
    pending:()=>Array.from(tasks.values()).filter(t=>t.manual).length,
    activate(target){
      if(!frozen)throw Error('切换缓存前须先暂停代理队列。');
      cacheRoot=target.root;store=target.store;
    },
    resume(){frozen=false;next();},
    async clear(except){for(const item of [...store.items.values()])if(item.id!==except)await store.remove(item);},
    async migrate(root){const target=openStore(root,options);const moved=await store.copyTo(target);return {root,store:target,moved,old:store};}
  };
}
module.exports={createManager,createTakeover,policy};
