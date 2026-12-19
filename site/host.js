'use strict';
// Implements the renderer-facing subset of the standalone preload. No native
// handles, persistent settings, filesystem, IPC, or connection to Eagle.
(()=>{
  const config=window.frameElement?.sessionConfig;
  if(!config)return;
  config.connected=true;
  const {feature,live,memory}=config;
  // The player can focus the note field or a wheel item programmatically. Keep
  // keyboard scrolling on the site until the visitor takes control.
  if(!live)document.body.inert=true;
  const {clips,clamp,fps,advance}=FramiloPlayer;
  const notes=live?memory.notes:new Map();
  const names={charge:'电弧与烟雾',impact:'飞船撞击',helmet:'头盔弹跳',spring:'雾中光影'};
  const sizes={charge:2563884,impact:2358919,helmet:2867599,spring:8828196};
  const frames={};
  for(const [id,c] of Object.entries(clips)){
    frames[id]=Array.from({length:c.count},(_,n)=>({id:n,frameId:n,ordinal:n,time:n/fps,end:(n+1)/fps,ptsTicks:String(n),timeBase:[1,fps]}));
  }
  const rows=Object.keys(clips).map(id=>({
    id,name:names[id]+'.webm',filePath:names[id]+'.webm',sha256:id,
    duration:clips[id].count/fps,bytes:sizes[id],favorite:['spring','impact'].includes(id),
    managedByEagle:false,proxy:{phase:'none',token:'none',enabled:false,bytes:0,progress:0}
  }));
  let id=feature.clip,clip=clips[id],pos=config.ordinal??clip.cover,epoch=1,revision=1;
  let running=false,origin=pos,time=0,rate=1,loop={valid:false,enabled:false};
  let draft=null,deletion=null,completion=null,serial=0,recordList=[],comments=[],styles,shown=true;
  let update,changed,drop,windowState,wide=false;
  const video=document.createElement('video'),canvas=document.getElementById('picture');
  const ctx=canvas.getContext('2d',{alpha:false});
  video.muted=true;video.playsInline=true;video.preload='auto';
  const frameAt=(seconds,{ordinal,minOrdinal=0,maxOrdinal=clip.count-1}={})=>
    frames[id][clamp(ordinal??Math.round(seconds*fps),minOrdinal,maxOrdinal)];
  const recordKey=()=>id+'-'+pos;
  const records=key=>[...notes.values()].filter(n=>n.clip===key).sort((a,b)=>a.time-b.time);
  const library=()=>({media:rows.map(r=>({...r,records:records(r.id)})),lastOpened:id,revision});
  const prefs={wheelFrames:1,showCacheStrip:false,rateStep:.1,drawingFadeSeconds:.25,drawingToolbar:true,showProxyStrip:false};
  // The real renderer reads these capabilities to mount the corner controls,
  // proxy menu and settings. Demo preferences never reach a desktop profile.
  let memorySettings={ramMiB:4096,ramBytes:4*1024**3},quality='1080p';
  const options={volume:1,muted:false,automatic:true,quota:10};
  function setVolume(volume,muted){
    if(!Number.isFinite(volume)||volume<0||volume>1||typeof muted!=='boolean')throw Error('音量设置无效。');
    video.volume=volume;video.muted=muted;
  }
  function configurePlayback(patch){
    const next={...options,...patch};
    if(![1,2,5,10,20,50,100].includes(next.quota)||typeof next.automatic!=='boolean')throw Error('代理设置无效。');
    setVolume(next.volume,next.muted);
    Object.assign(options,next);return {...options};
  }
  function fit(){
    const width=quality==='720p'?1280:1440;
    canvas.width=width;canvas.height=Math.floor(clip.height*width/1440);
  }
  fit();
  async function setPlaybackSettings(patch){
    if(patch.gpuAcceleration===false)return unsupported();
    if(patch.previewQuality!==undefined&&!['720p','1080p','1440p','2160p'].includes(patch.previewQuality))return unsupported();
    if(patch.ramMiB)memorySettings={ramMiB:patch.ramMiB,ramBytes:patch.ramMiB*1024**2};
    for(const key of Object.keys(prefs))if(key in patch)prefs[key]=patch[key];
    if(patch.previewQuality&&patch.previewQuality!==quality){
      quality=patch.previewQuality;fit();paint();
    }
    publish();return {status:'applied'};
  }
  function snapshot(){
    return {epoch,source:rows.find(r=>r.id===id),state:running?'playing':'paused',duration:clip.count/fps,
      playback:{frameId:pos,frameOrdinal:pos,time:pos/fps,frameCount:clip.count,transport:{rate,loop}},
      preview:{width:canvas.width||1440,height:canvas.height||clip.height,sourceWidth:1440,sourceHeight:clip.height,quality,originalResolution:quality!=='720p'},
      memorySettings,previewQuality:quality,playbackBackend:'proxy',interactionSettings:prefs,forwardPredecode:true,
      comments:{status:'ready',items:comments,draft:deletion,completion},drawings:{status:'ready',draft,visible:shown,styles,records:recordList}};
  }
  function publish(){update?.(snapshot())}
  function refresh(){
    recordList=records(id);
    comments=recordList.map(r=>({id:r.id,drawingId:r.objects.length?r.id:null,time:r.time,text:r.text,drawingFrameOrdinal:r.frameOrdinal}));
    revision++;changed?.();publish();
  }
  function thumbnail(source,media=clip){
    const c=document.createElement('canvas');c.width=350;c.height=Math.round(350*media.height/1440);
    c.getContext('2d').drawImage(source,0,0,c.width,c.height);
    return c.toDataURL('image/jpeg',.88);
  }
  function put(n,text,objects,thumb,media=id){
    const key=media+'-'+n;
    const row={clip:media,id:key,frame:frames[media][n],frameId:n,frameOrdinal:n,time:n/fps,text,objects,thumb,revision:++revision};
    notes.set(key,live?memory.copy(row):row);
  }
  function seedRecords(){
    if(live&&memory.seeded)return;
    for(const [media,entries] of Object.entries(window.showcaseRecords)){
      if(!live&&feature.id!=='records'&&!(feature.id==='overview'&&media===id))continue;
      for(const [n,text,objects=[]] of entries){
        if(!live&&feature.id==='overview'&&n===24)continue;
        if(!notes.has(media+'-'+n))put(n,text,objects,undefined,media);
      }
    }
    if(live)memory.seeded=true;
  }
  // Decode requested thumbnails off the playback timeline. A late seek may
  // fill its own row's cache, but must never reinsert a deleted/replaced note.
  let decoder,queue=Promise.resolve();
  function preview(media,record){
    if(!record)return '../media/'+media+'.webp';
    const row=notes.get(record);
    if(!row||row.clip!==media)return null;
    if(row.thumb)return row.thumb;
    const task=queue.then(()=>new Promise((resolve,reject)=>{
      if(row.thumb)return resolve(row.thumb);
      if(!decoder){
        decoder=document.createElement('video');
        decoder.muted=true;decoder.playsInline=true;decoder.preload='auto';
      }
      const sample=decoder,target=(row.frameOrdinal+.4)/fps;
      const finish=error=>{
        clearTimeout(timeout);
        sample.onloadedmetadata=sample.onseeked=sample.onerror=null;
        if(error){decoder=null;reject(error)}
        else resolve(row.thumb);
      };
      const fail=()=>finish(Error('缩略图暂不可用'));
      const timeout=setTimeout(fail,5000);
      sample.onerror=fail;
      sample.onseeked=()=>{
        try{row.thumb=thumbnail(sample,clips[media]);finish()}catch(e){finish(e)}
      };
      if(sample.dataset.clip!==media){
        sample.dataset.clip=media;
        sample.onloadedmetadata=()=>{sample.currentTime=target};
        sample.src='../media/'+media+'.webm';
      }else sample.currentTime=target;
    }));
    queue=task.catch(()=>{});
    return task;
  }
  let displayed=-1,ready=false;
  function painted(){
    if(ready)return;
    ready=true;
    // Start practice with the native records pane available, then let the
    // visitor control it. Returning to the mounted player keeps their choice.
    if(live&&!draft){
      const tool=document.querySelector('.fm-shared-dock [aria-label^="记录"]');
      if(tool&&tool.getAttribute('aria-expanded')!=='true')tool.click();
    }
    config.ready();
  }
  video.onerror=()=>config.failed();
  function paint(){
    if(video.readyState<2||video.seeking)return;
    // Allow a completed intermediate seek to appear during fast drags. A
    // thumbnail, however, can only be saved from the exact requested frame.
    ctx.drawImage(video,0,0,canvas.width,canvas.height);
    displayed=Math.floor(video.currentTime*fps);
    if(displayed!==pos)request();else painted();
  }
  function request(){
    if(!video.readyState||video.seeking)return;
    const target=(pos+.4)/fps;
    if(Math.abs(video.currentTime-target)>.002)video.currentTime=target;
    else paint();
  }
  video.onseeked=paint;
  video.onloadedmetadata=request;
  video.onloadeddata=paint;
  function load(){
    displayed=-1;
    fit();
    video.src='../media/'+id+'.webm';
    const poster=new Image(),source=id;
    poster.onload=()=>{if(id===source&&video.readyState<2)ctx.drawImage(poster,0,0)};
    poster.src='../media/'+id+'.webp';
  }
  function move(n){
    pos=clamp(Math.round(n),0,clip.count-1);request();publish();
  }
  function reset(){origin=pos;time=0}
  function pause(){running=false;publish();return {status:'paused'}}
  function play(){
    if(draft||deletion)return;
    if(pos>=end()||pos<start())move(start());
    reset();running=true;publish();
  }
  function seek(t,options={}){
    if(draft||deletion)return {status:'ignored'};
    running=false;move(frameAt(t,{ordinal:options.index}).ordinal);
    return {status:'drawn',frameOrdinal:pos,time:pos/fps};
  }
  const start=()=>loop.enabled?loop.startOrdinal:0;
  const end=()=>loop.enabled?loop.endOrdinal:clip.count-1;
  function range(a,b,enabled=true){
    loop={valid:b>a,enabled:enabled&&b>a,startId:a,endId:b,startOrdinal:a,endOrdinal:b,startTime:a/fps,endTime:b/fps,endBoundary:(b+1)/fps};
    if(loop.enabled&&(pos<a||pos>b))move(a);
    reset();publish();
  }
  const clearWarning='将清除当前帧已保存的圈画，包括绘图工具添加的画面文字。文字标注会保留。清除后无法撤销。';
  function beginDrawing(key,kind='edit'){
    if(draft||deletion)return {status:'ignored'};
    const previous=key?notes.get(key):notes.get(recordKey());
    if(key&&previous?.clip!==id)return {status:'ignored'};
    running=false;completion=null;
    if(previous)move(previous.frame.ordinal);
    const objects=structuredClone(previous?.objects||[]);
    const original=previous?.text?{id:previous.id,time:previous.time,text:previous.text}:null;
    draft={id:'draft-'+(++serial),kind,status:'editing',frameId:pos,frameOrdinal:pos,time:pos/fps,
      objects,original:JSON.stringify(objects),noteOriginal:original,noteChoices:original?[original]:[],
      noteText:original?.text||'',noteDirty:false,dirty:false,message:kind==='delete'?clearWarning:''};
    publish();return {status:'editing'};
  }
  function edit(patch){
    if(!draft||deletion||draft.clearPending||draft.kind==='delete')return false;
    const {objects=draft.objects,noteText=draft.noteText}=patch;
    const before=draft.noteOriginal?.text||'';
    const noteCleared=!!before.trim()&&!noteText.trim();
    const noteDirty=noteCleared||!!noteText.trim()&&noteText!==before;
    const dirty=noteDirty||JSON.stringify(objects)!==draft.original;
    draft={...draft,objects,noteText,noteCleared,noteDirty,dirty,message:''};
    if(live){
      if(dirty)memory.drafts.set(feature.id,memory.copy({id,pos,draft}));
      else memory.drafts.delete(feature.id);
    }
    publish();
    return true;
  }
  function cancel(){
    if(deletion)return false;
    draft=deletion=null;if(live)memory.drafts.delete(feature.id);
    publish();return {status:'cancelled'};
  }
  function requestDelete(key){
    const row=notes.get(key);
    if(!row||row.clip!==id||deletion||draft&&(!draft.noteCleared||key!==recordKey()))return {status:'ignored'};
    running=false;completion=null;
    const warning=row.objects.length?'该帧圈画也会删除，无法撤销。':'删除后无法撤销。';
    deletion={id:++serial,fromDrawing:draft?.id,kind:'delete',status:'editing',original:row,
      time:row.time,text:row.text,message:'是否删除该标注？\n'+warning+
        (draft&&JSON.stringify(draft.objects)!==draft.original?'\n本次未保存的圈画修改将放弃。':'')};
    publish();return {status:'confirmation-required'};
  }
  async function save(confirmed=false){
    if(!draft||deletion)return {status:'ignored'};
    if(draft.kind!=='delete'&&!draft.noteDirty&&JSON.stringify(draft.objects)===draft.original){
      cancel();return {status:'saved'};
    }
    if(draft.noteCleared)return requestDelete(recordKey());
    const clearing=draft.kind==='delete'||!draft.objects.length&&draft.original!=='[]';
    if(!confirmed&&clearing){
      if(draft.kind!=='delete'){
        draft={...draft,clearPending:true,message:clearWarning};
        publish();
      }
      return {status:'confirmation-required'};
    }
    if(displayed!==pos||video.readyState<2||video.seeking){draft={...draft,message:'正在定位画面，请稍后保存。'};publish();return {status:'failed'}}
    const text=draft.noteText.trim()||draft.objects.find(o=>o.kind==='text'&&o.text.trim())?.text.trim()||'第'+(pos+1)+'帧';
    put(pos,text,clearing?[]:structuredClone(draft.objects),thumbnail(canvas));
    if(clearing)completion={id:++serial,text:'圈画已清除，文字保留。'};
    cancel();refresh();return {status:'saved'};
  }
  const noop=()=>{};
  const player={
    snapshot,timelineFrames:()=>frames[id],timelineTimes:()=>Float64Array.from(frames[id],f=>f.time),
    annotationFrame:t=>frameAt(t).ordinal,loopFrameAt:frameAt,hasDrawingDraft:()=>!!draft,
    memorySnapshot:()=>null,cacheCoverageSnapshot:()=>null,
    play,pause,toggle:()=>running?pause():play(),seek,step:n=>seek(0,{index:clamp(pos+n,start(),end())}),
    setPlaybackRate(n){rate=clamp(n,.1,4);reset();publish();return {status:'applied'}},
    applyLoopRange({startOrdinal:a,endOrdinal:b}){
      if(b<=a)return {status:'ignored'};
      range(a,b);move(a);play();return {status:'applied'};
    },
    setLoopEnabled(on){if(loop.valid)range(loop.startOrdinal,loop.endOrdinal,on)},
    clearLoop(){loop={valid:false,enabled:false};reset();publish()},
    setCommentsVisible:noop,refreshComments:noop,prioritizeRecords:noop,
    seekComment(k){const n=notes.get(k);if(n)return seek(n.time)},
    beginDrawing:async(...args)=>beginDrawing(...args),setDrawingObjects:objects=>edit({objects:structuredClone(objects)}),
    setDrawingNote:noteText=>edit({noteText}),
    touchDrawing(){if(draft&&!draft.dirty&&!deletion){draft={...draft,dirty:true};publish()}},
    cancelDrawing:cancel,saveDrawing:()=>save(),
    async confirmDrawingClear(key){
      if(draft?.id!==key||!(draft.clearPending||draft.kind==='delete'))return {status:'superseded'};
      return save(true);
    },
    cancelDrawingClear(){
      if(!draft?.clearPending)return false;
      draft={...draft,clearPending:false,message:''};publish();return true;
    },
    deleteComment:async key=>requestDelete(key),
    cancelComment(){deletion=null;publish();return {status:'cancelled'}},
    async confirmCommentDelete(key){
      if(!deletion||deletion.id!==key||deletion.fromDrawing!==draft?.id)return {status:'superseded'};
      const row=deletion.original;
      notes.delete(row.id);deletion=null;
      completion={id:++serial,text:row.objects.length?'文字与圈画已删除。':'标注已删除。'};
      cancel();refresh();return {status:'saved'};
    },
    setDrawingsVisible(value){shown=value;publish()},
    setDrawingStyles(value){styles=value;publish();return Promise.resolve(value)},
    setDrawingToolbar:async value=>{prefs.drawingToolbar=value;publish()},
    setPlaybackSettings,clearOtherCaches:unsupported
  };
  async function unsupported(){throw Error('请在 Windows 独立版中使用此功能。')}
  async function openMedia(key,t=0,n){
    if(!clips[key]||draft||deletion)return {status:'ignored'};
    if(id!==key){id=key;clip=clips[key];load()}
    running=false;rate=1;completion=null;loop={valid:false,enabled:false};epoch++;
    pos=frameAt(t,{ordinal:n}).ordinal;refresh();request();return {status:'ready'};
  }
  const host=window.framilo={
    player,initialAppearance:'dark',initialize:async()=>snapshot(),subscribe:fn=>{update=fn},
    playbackPreferences:()=>({...options}),configurePlayback,previewVolume:setVolume,
    proxyUsage:()=>0,proxyAction:unsupported,chooseImport:unsupported,exportAnnotations:unsupported,cancelImport:noop,
    onDrop:fn=>{drop=fn},onLibraryChanged:fn=>{changed=fn},
    onWindow:fn=>{windowState=fn;fn({fullscreen:false,minimized:false})},
    onOpenProgress:noop,onSameName:noop,onClose:noop,setAppearance:async()=>{},
    windowAction:async action=>{
      if(action==='fullscreen'){wide=!wide;config.expand(wide);windowState({fullscreen:wide,minimized:false})}
      if(action==='minimize')config.close();
    },
    close:async()=>config.close(),isReady:()=>true,
    library:async()=>library(),refreshLibrary:async()=>library(),
    preview:async(key,record)=>preview(key,record),
    parkPlayer:async()=>pause(),resumePlayer:async()=>({status:'ready'}),openMedia,
    chooseVideo:unsupported,paths:()=>({dataRoot:'仅当前网页',cacheRoot:'仅当前网页'}),changeDirectory:unsupported,clearVideoCaches:unsupported,
    organize:async(key,patch)=>{const row=rows.find(r=>r.id===key);if(row)row.favorite=!!patch.favorite},
    removeVideo:unsupported,uiFailed:async()=>config.failed(),
    async uiReady(){
      seedRecords();
      refresh();
      drop({status:'ready'});
      load();
      if(live){
        const saved=memory.drafts.get(feature.id);
        if(saved?.id===id){move(saved.pos);draft=saved.draft;publish()}
      }
      function clearExample(n){
        if(live)return;
        if(draft)cancel();
        notes.delete(id+'-'+n);refresh();
      }
      const demo=live?null:window.createShowcaseDemo({feature,id,move,player,clearExample,config});
      let last=0;
      function tick(now){
        requestAnimationFrame(tick);
        if(!config.active()){last=0;return}
        const dt=last?Math.min(now-last,150):0;
        last=now;
        if(demo)demo(dt);
        if(running){
          time+=dt;
          const next=advance(origin,time,rate,[start(),end()],loop.enabled);
          if(next!==pos)move(next);
          if(!loop.enabled&&next===end())pause();
        }
      }
      if(demo)demo(0);
      requestAnimationFrame(tick);
      if(live){
        config.suspend=()=>{
          if(wide)host.windowAction('fullscreen');
          if(running)pause();
        };
        const screen=document.getElementById('screen');
        screen.tabIndex=-1;
        window.addEventListener('keydown',e=>{
          if(e.key!=='Escape'||e.defaultPrevented||draft)return;
          if(wide)host.windowAction('fullscreen');else config.close();
        });
      }
    }
  };
})();
