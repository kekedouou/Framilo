/* E44 native video, one original-audio clock, bounded displayed-frame RAM. */
(function(root){
 'use strict';
  const playback=root.EVAPlaybackCommon||root.EVAPlayer;
  const SEEK_COMPLETION_MS=120;
  const SCRUB_PREVIEW_DEADLINE_MS=750;
  const IDLE_WINDOW_BYTES=128*1024**2;
  function clipFits(frames,pixelBytes,maxBytes,budget){return frames.length*(pixelBytes+256)<=Math.min(maxBytes,budget/3);}
  function nearestKey(frames,keys,n){
   let lo=0,hi=keys.length;
   while(lo<hi){const mid=(lo+hi)>>>1;if(keys[mid]<n)lo=mid+1;else hi=mid;}
   const a=keys[Math.max(0,lo-1)],b=keys[Math.min(lo,keys.length-1)];
   return frames[n].time-frames[a].time<frames[b].time-frames[n].time?a:b;
  }
 class Player{
  constructor(o){
   this.o=o;this.info=null;this.runtime=o.nativeRuntime;this.index=o.frameIndex;this.canvas=o.canvas;this.ctx=this.canvas.getContext('2d',{alpha:false});
   this.budget=new playback.ManagedBudget(o.ramBytes);this.nativeToken=this.budget.reserve(this.runtime.nativeBytes,'native-gop');
   this.cache=new Map();this.revision=0;this.state='empty';this.currentIndex=null;this.time=0;this.targetTime=0;this.pendingTargets=0;this.frameHeld=true;this.serial=0;this.epoch=1;this.drawCount=0;
   this.playbackRate=1;this.loopStart=null;this.loopEnd=null;this.loopEnabled=false;this.forwardPredecode=!!o.forwardPredecode;this.disposed=false;this.lastIssue=null;this.lastErrorCode=null;
   this.now=o.env?.now||(()=>performance.now());this.raf=o.env?.raf||(fn=>requestAnimationFrame(fn));this.caf=o.env?.caf||(id=>cancelAnimationFrame(id));
   this.audio=null;this.audioResume=null;this.audioStartToken=null;this.reader=null;this.readerBusy=false;this.playToken=0;this.playIntent=0;this.thumbQueue=[];this.thumbCache=new Map();this.thumbBytes=0;this.playReadMs=20;this.playRequest=0;this.switchTask=null;this.leases=new Set();this.canvasLeases=new WeakMap();
   this.fillFailures=new Set();this.fillStatus='idle';this.forwardIssue=null;this.seekDirection=1;this.seekTarget=null;this.foregroundRead=null;this.queuedRead=null;this.idleTurn='near';this.dragging=false;this.speculative=new Set();this.seekReadMs=0;this.playRequested=false;
  }
  _emit(type,extra={}){try{this.o.emit?.({type,at:this.now(),epoch:this.epoch,...extra});}catch(_){} }
  get boundedScrub(){return !this.smallSourceFits&&!this.retainProxyFrames&&(this.o.adaptiveScrub||this.o.standaloneScrub);}
  get playingWindowBytes(){return this.smallSourceFits||this.retainProxyFrames?0:this.o.playingWindowBytes;}
  _change(){if(!this.disposed)try{this.o.onChange?.(this.snapshot());}catch(_){} }
  _beginRead(reader,kind='foreground'){const lease={reader,kind,at:this.now()};this.readOwner=lease;this.readerBusy=true;return lease;}
  _endRead(lease){if(this.readOwner===lease){this.readOwner=null;this.readerBusy=false;}}
  _takeQueued(){const next=this.queuedRead;this.queuedRead=null;if(next)clearTimeout(next.timer);return next;}
  _clearQueued(){this._takeQueued()?.resolve({status:'superseded'});}
  _runQueued(task,preempt=false){const next=this._takeQueued();if(!next)return;
   if(!this.disposed&&this.reader===task.reader&&next.version===this.serial&&this.state==='seeking'){
    if(preempt&&this.readOwner===task.lease){this.reader.cancel();this.readOwner=null;this.readerBusy=false;}
    next.resolve(this._startTargetRead(next.n,next.version,null,false,next.drag));
   }else next.resolve({status:'superseded'});
  }
  _startIdleRead(n,kind,reserved){const reader=this.reader,job={n,reader,info:this.info,lease:this._beginRead(reader,kind),reserved,promoted:false};this.idleRead=job;
   const read=()=>{
    if(this.disposed||this.reader!==reader||this.readOwner!==job.lease||!job.promoted&&(this.dragging||this.state!=='paused'||this.pendingTargets))return {status:'superseded'};
    return reader.request(n,{timeoutMs:job.final?60000:10000});
   };if(kind==='record'){try{job.promise=Promise.resolve(read());}catch(e){job.promise=Promise.reject(e);}}else job.promise=Promise.resolve().then(read);return job;
  }
  _finishIdleRead(job,transferred=false){if(this.idleRead===job)this.idleRead=null;if(!job.promoted){if(!transferred)this.budget.release(job.reserved);this._endRead(job.lease);}}
  _targetRead(n,version,final,drag=false){const active=this.foregroundRead;this._clearQueued();
   if(active&&active.reader===this.reader&&this.readOwner===active.lease){
    if(active.n===n){if(final)active.reader.extendDeadline?.(60000);return active.promise;}
    if(drag&&active.drag){
     // Render a sample before jumping again. Release, clicks and steps still preempt.
     return new Promise(resolve=>{this.queuedRead={n,version,resolve,drag:true};});
    }
    // A slow completed read is not a reason to starve the next one. Preserve only
    // useful progress, with one absolute deadline measured from the original start.
    const current=this.currentIndex,remaining=SEEK_COMPLETION_MS-(this.now()-active.lease.at);
    if(!final&&remaining>0&&current!==null&&(active.n-current)*(n-current)>0&&Math.abs(active.n-current)<=Math.abs(n-current)&&Math.abs(this.info.frames[n].time-this.info.frames[active.n].time)<=.2)
     return new Promise(resolve=>{const next={n,version,resolve};this.queuedRead=next;
      next.timer=setTimeout(()=>{if(this.queuedRead===next&&this.foregroundRead===active)this._runQueued(active,true);},remaining);
     });
   }
   const idle=this.idleRead;if(idle&&idle.n===n&&idle.reader===this.reader&&idle.info===this.info&&this.readOwner===idle.lease){idle.final=final;if(final)idle.reader.extendDeadline?.(60000);return this._startTargetRead(n,version,idle);}
   if(this.readerBusy){this.reader.cancel();this.readOwner=null;this.readerBusy=false;}
   return this._startTargetRead(n,version,null,final,drag);
  }
  _startTargetRead(n,version,idle,final=false,drag=false){const reader=this.reader,info=this.info,lease=idle?idle.lease:this._beginRead(reader),task={n,version,reader,lease,drag};let reserved=idle?.reserved;
   if(idle){idle.promoted=true;idle.reserved=null;lease.kind='foreground';}this.foregroundRead=task;
   task.promise=(async()=>{let r;try{r=await (idle?idle.promise:reader.request(n,{timeoutMs:final?60000:10000,preview:drag}));}catch(e){r={status:'error',error:e?.message||String(e)};}
    // Retained as a diagnostic, never a cancellation-derived estimate.
    if(r.status==='exact'&&!this.disposed&&this.reader===reader&&this.readOwner===lease)this.seekReadMs=this.now()-lease.at;
    // A promoted idle reservation has exactly one new owner. Commit it before
    // resolving consumers, including a result that is now only useful as RAM.
    if(reserved&&r.status==='exact'&&!this.disposed&&this.info===info&&this.reader===reader&&this.readOwner===lease){try{this._entry(n,r,reserved);reserved=null;}catch(e){r={status:'error',error:e?.message||String(e)};}}
    // A completed older target can be useful RAM, but never becomes the picture
    // for a newer intent. Cancelled/handover/closed readers cannot populate it.
    if(r.status==='exact'&&version!==this.serial&&!this.disposed&&this.info===info&&this.reader===reader&&this.readOwner===lease){try{const e=this._entry(n,r),current=this.currentIndex,target=this.seekTarget;
      // During continuous drag, show useful intermediate progress while keeping
      // the cursor on the requested target and annotations protected as held.
      if(this.state==='seeking'&&this.pendingTargets&&current!==null&&n!==current&&n!==target&&
       (n-current)*(target-current)>0&&Math.abs(n-current)<=Math.abs(target-current)&&(drag||Math.abs(info.frames[n].time-info.frames[target].time)<=.2)){
       this._draw(n,e);this.frameHeld=true;this._change();this._emit('draw',{requestId:version,kind:'scrub-progress',frameId:info.frames[n].id,time:info.frames[n].time,inputAt:lease.at,readyAt:this.now(),drawAt:this.now()});
      }
     }catch(_){} }
    return r;
   })().finally(()=>{if(reserved)this.budget.release(reserved);this._endRead(lease);if(this.foregroundRead!==task)return;this.foregroundRead=null;
    this._runQueued(task);
   });return task.promise;
  }
  snapshot(){return {state:this.state,time:this.time,frameId:this.info?.frames[this.currentIndex]?.id??null,frameOrdinal:this.currentIndex,frameCount:this.info?.frames.length||0,targetTime:this.targetTime,pendingTargets:this.pendingTargets,frameHeld:this.frameHeld||this.pendingTargets>0,
   budget:this.budget.snapshot(),cacheBytes:this.budget.used,cachePeakBytes:this.budget.peak,activeImageTasks:this.readerBusy?1:0,drawCount:this.drawCount,epoch:this.epoch,
   sourceWindow:this.dragBuffer?{...this.dragBuffer.stats}:this.sourceWindow?{...this.windowStats}:null,windowIssue:this.windowIssue,streamSeek:this.streamSeek,streamQuality:this.streamVideo?{total:this.streamVideo.getVideoPlaybackQuality().totalVideoFrames,dropped:this.streamVideo.getVideoPlaybackQuality().droppedVideoFrames}:null,audioAvailable:!!this.info?.audio,playRequested:this.playRequested,playbackRate:this.playbackRate,transport:this.transportSnapshot(),lastIssue:this.lastIssue,lastErrorCode:this.lastErrorCode,
   frameDecoder:this.reader?.snapshot(),native:true,proxyActive:!!this.proxyActive,audioSource:this.audioSourceKind||'original',audioSourceIssue:this.audioSourceIssue||null,forwardPredecode:this.forwardPredecode,forwardStatus:this.readerBusy?'preparing':this.fillStatus,forwardIssue:this.forwardIssue,memoryScope:'managed YUV/RGBA frames, thumbnails, compressed audio source, render-surface allowance and native GOP reservation; OS audio and decoder/driver internal buffers excluded'};}
  auxiliaryBudget(){return {budget:this.budget,evict:()=>this._evict()};}
  _cachePriority(n){const target=this.state==='playing'?this.currentIndex:this.seekTarget??this.currentIndex;
   if(n===this.currentIndex||n===target)return Infinity;
   if(this.o.standaloneScrub&&this.state==='playing'&&!this.proxyActive&&n>target&&
      this.info.frames[n].time-this.info.frames[target].time<=.2*this.playbackRate)return 3;
   if(this.loopEnabled&&n===this.loopStart)return 4;
   if(Math.abs(n-target)<=1)return 3;
   if(this.recentTargets?.includes(n)&&Math.abs(this.info.frames[n].time-this.info.frames[target].time)<=.5)return 2;
   if(this.fillPlan?.members?.has(n))return 1;return 0;
  }
  _evict(optional=false, pixelBytes=0){let victim=null,score=Infinity;for(const [n,entry] of this.cache){if(pixelBytes && entry.pixels.byteLength!==pixelBytes)continue;const rank=this._cachePriority(n);if(rank<score){victim=n;score=rank;}}
   if(victim===null||optional&&score>=1)return false;if(this.lastHDPreview===victim)this.lastHDPreview=null;const e=this.cache.get(victim);this.speculative.delete(victim);this.cache.delete(victim);this.budget.release(e.token);this.revision++;return pixelBytes?e.pixels:true;
  }
  _takePlayingPixels(bytes){
   // Transfer a fully evicted frame directly into the next packet. No spare pool is retained.
   if(this.state!=='playing'||!this.playingWindowBytes)return null;
   const capacity=Math.max(3,Math.floor(this.playingWindowBytes/(bytes+256)));
   return this.cache.size>=capacity?this._evict(false,bytes):null;
  }
  _entry(n,r,reserved){if(this.cache.has(n)){if(reserved)this.budget.release(reserved);return this.cache.get(n);}const bytes=r.pixels.byteLength;
   if(this.state==='playing' && this.playingWindowBytes){
    const limit=Math.max(3,Math.floor(this.playingWindowBytes/(bytes+256)));
    if(this.cache.size>=limit)this._evict();
   }
   const token=reserved||this.budget.reserve(bytes+256,'native-frame-pixels',()=>this._evict());if(reserved)this.budget.shrink(token,bytes+256,'native-frame-pixels');
   const image=this.renderer?null:new ImageData(new Uint8ClampedArray(r.pixels.buffer,r.pixels.byteOffset,bytes),r.metrics.width,r.metrics.height),entry={image,token,pixels:r.pixels,header:r.metrics};
   this.cache.set(n,entry);this.revision++;return entry;
  }
  _draw(n,e){if(this.disposed)return;const first=this.drawCount===0,im=e.image||e.header;
   if(this.canvas.width!==im.width||this.canvas.height!==im.height){this.canvas.width=im.width;this.canvas.height=im.height;}
   if(e.surface)this.ctx.drawImage(e.surface,0,0,im.width,im.height);else if(this.renderer)this.ctx.drawImage(this.renderer.render(e.pixels,e.header),0,0);else this.ctx.putImageData(im,0,0);this.canvas.style.visibility='visible';this.currentIndex=n;this.time=this.info.frames[n].time;this.drawCount++;this.frameHeld=false;this.lastIssue=null;this.lastErrorCode=null;
   if(!e.surface){this.speculative.delete(n);this.cache.delete(n);this.cache.set(n,e);}if(first)this._emit('startup',{phase:'first-frame-submitted'});
  }
  async load(info){this._emit('startup',{phase:'player-load'});this.canvas.style.visibility='hidden';this.frameHeld=true;this.info=info;this.index.validateIndex(info);this.state='loading';this._change();
   if(this.o.adaptiveScrub){
    // A small source can keep its visited frames while larger clips use a rolling window.
    const luma=info.width*info.height,chroma=Math.ceil(info.width/2)*Math.ceil(info.height/2);
    const bytes=this.o.gpuDrawing===false?4*luma:luma+2*chroma;
    this.smallSourceFits=clipFits(info.frames,bytes,IDLE_WINDOW_BYTES,this.budget.limit);
   }
   if(root.EVANativeRenderer){this.renderToken=this.budget.reserve(info.width*info.height*20,'video-render-surfaces');this.renderer=root.EVANativeRenderer.create({document:root.document,width:info.width,height:info.height,enabled:this.o.gpuDrawing!==false});}
   this.reader=await this.runtime.createReader();this._emit('startup',{phase:'reader-ready'});if(this.disposed){await this.runtime.closeReader(this.reader);return;}
   // Reduced standalone streams present only through the selected-size canvas.
   const scaledUHD=this.o.standaloneScrub&&info.sourceVideo?.width*info.sourceVideo?.height>2560*1440&&info.width*info.height<=1920*1080;
   if(this.o.streamPlayback&&!this.smallSourceFits&&(!scaledUHD||this.o.continuousVideo)&&!this.runtime.proxyAsset())await this._openStream(info);
   if(this.disposed)return;
   if(info.audio&&!this.audio){this._emit('startup',{phase:'audio-copy'});this.audioTask=this._prepareAudioURL();const src=await this.audioTask;if(this.disposed)return;this._emit('startup',{phase:'audio-element'});const a=this.o.createAudio?.()||document.createElement('audio');a.preload='auto';a.src=src;a.playbackRate=this.playbackRate;this.audio=a;await this._audioReady(a);this._emit('startup',{phase:'audio-ready'});if(this.disposed)return;}
   if(this.o.output)this.setOutput(this.o.output);
   this.unsub=this.runtime.subscribeProxy(()=>{this._takeProxy().catch(e=>{this.lastIssue='代理接管失败，继续原片：'+e.message;this._change();});});
   this.state='paused';await this.seek(0,{final:true,kind:'initial'});if(this.runtime.proxyAsset())await this._takeProxy();return this.snapshot();
  }
  async _openStream(info){
   const source=info.sourceVideo;
   if(!source || !/\.(mp4|m4v|mov)$/i.test(info.source.filePath) || !(['av1','h264','hevc'].includes(source.codec_name)||
      this.o.continuousVideo&&source.codec_name==='vp9'&&(!source.pix_fmt||source.pix_fmt==='yuv420p')) ||
      info.metrics.sourceVideoOrigin!==0 || Math.abs(info.audio?.start||0)>.001 ||
      source.side_data_list?.some(row=>row.rotation) || Number(source.tags?.rotate) ||
      ['smpte2084','arib-std-b67'].includes(source.color_transfer) ||
      !['1:1','N/A',undefined].includes(source.sample_aspect_ratio))return;
   const video=this.canvas.ownerDocument.createElement('video');
   if(!video.requestVideoFrameCallback)return;
   video.className='fm-stream-video';video.setAttribute('aria-hidden','true');video.preload='auto';
   video.src=require('url').pathToFileURL(info.source.filePath).href;
   this.canvas.after(video);
   try{
    await this._audioReady(video);
    if(this.disposed || video.videoWidth!==source.width || video.videoHeight!==source.height)return;
    this.scaledStream=!!this.o.continuousVideo&&(info.width!==source.width||info.height!==source.height);
    this.recentVideo=this.o.continuousVideo?.create({VideoFrame:root.VideoFrame,source,budget:this.budget,
     limit:this.o.playingWindowBytes,evict:()=>this._evict(true)});
    this.streamVideo=video;this.audio=video;this.audioSourceKind='original-video';
   }catch(error){this.audioSourceIssue=error.message;}
   finally{if(this.streamVideo!==video){video.removeAttribute('src');video.load();video.remove();}}
  }
  _openWindow(playing){
   if(!this.o.standaloneScrub||!this.o.streamPlayback||!this.forwardPredecode||this.proxyActive||this.windowBlocked===playing||
      !this.runtime.createSourceWindow||this.switchTask||this.disposed)return;
   const header=this.cache.values().next().value?.header;
   const planar=this.renderer&&header?.pixelFormat==='yuv420p'?{
    has:n=>this.cache.has(n),
    save:(n,pixels)=>this._entry(n,{pixels,metrics:{width:header.width,height:header.height,
     pixelFormat:header.pixelFormat,colorMatrix:header.colorMatrix,fullRange:header.fullRange}})
   }:null;
   const window=this.runtime.createSourceWindow(root,{planar,
    budget:this.budget,limit:this.playingWindowBytes,evict:()=>this._evict(),playing,
    onFrame:n=>{
     if(this.sourceWindow!==window||this.disposed||this.proxyActive)return;
     if(playing){if(this.state==='playing')this._showWindow(this.index.frameAt(this.info.frames,this._clock()),true);}
     else if(this.dragging&&this.seekTarget===n)this._showWindow(n,false);
    },
    onError:error=>{
     if(this.sourceWindow!==window)return;
     this.windowIssue=error.message;this.windowBlocked=playing;this._closeWindow();
     if(!playing&&this.dragging&&this.pendingTargets&&!this.disposed)
      this.seek(this.targetTime,{index:this.seekTarget,kind:'rapid'}).catch(e=>{this.lastIssue=e.message;this._change();});
    }
   });
   if(window){this.windowIssue=null;this.sourceWindow=window;this.windowStats=window.stats;this.windowPlaying=playing;}
   return window;
  }
  _closeWindow(){
   clearTimeout(this.pictureTimer);this.pictureTimer=null;
   const window=this.sourceWindow;if(!window)return;
   this.sourceWindow=null;
   const closing=window.close();
   if(closing){
    this.windowClosures??=new Set();this.windowClosures.add(closing);
    closing.finally(()=>this.windowClosures.delete(closing));
   }
  }
  _showWindow(n,playing){
   if(playing&&n<=this.currentIndex)return;
   if(!playing&&n===this.currentIndex)return;
   const window=this.sourceWindow;
   const surface=window.get(n),cached=this.cache.get(n);
   if(!surface&&!cached)return;
   this._draw(n,cached||{surface,header:this.info});
   if(!playing)this.frameHeld=true;
   this._change();
  }
  _closeDragBuffer(){
   const buffer=this.dragBuffer;if(!buffer)return;
   this.dragBuffer=null;
   const closing=buffer.close();
   if(closing){
    this.windowClosures??=new Set();this.windowClosures.add(closing);
    closing.finally(()=>this.windowClosures.delete(closing));
   }
  }
  _requestDrag(n,time){
   if(!this.forwardPredecode||!this.o.streamPlayback||this.dragBlocked||!this.runtime.createScrubWindow)return false;
   if(!this.dragBuffer){
    const lane=this.runtime.createScrubWindow(root,{
     budget:this.budget,evict:()=>this._evict(true),
     onFrame:i=>{
      if(this.dragBuffer===lane&&this.dragging&&this.frameHeld&&this.seekTarget===i&&
       !this.disposed&&!this.proxyActive)this._showDragFrame(i);
     },
     onError:error=>{
      if(this.dragBuffer!==lane||this.disposed)return;
      this.windowIssue=error.message;this.dragBlocked=true;this._closeDragBuffer();
      if(this.dragging&&this.pendingTargets&&!this.proxyActive)
       this.seek(this.targetTime,{index:this.seekTarget,kind:'rapid'}).catch(e=>{this.lastIssue=e.message;this._change();});
     }
    });
    if(!lane)return false;
    this.dragBuffer=lane;
   }
   if(!this.dragging){
    this.pause(false,false,true);this._clearQueued();
    this.pressOrdinal=n;
    if(this.readerBusy){this.reader.cancel();this.readOwner=null;this.readerBusy=false;}
   }
   const previous=this.seekTarget??this.currentIndex;
   const direction=Math.sign(n-previous)||this.windowDirectionHint||1;
   this.windowDirectionHint=direction;this.serial++;this.seekTarget=n;this.targetTime=time;
   this.frameHeld=true;this.pendingTargets=1;this.state='seeking';this.audioResume=null;
   // A tap should not fan out a full set of competing GOP decodes. Reuse
   // resident frames immediately, otherwise start on motion or sustained hold.
   if(this.pressOrdinal===n){
    if(this.pressTimer==null)this.pressTimer=setTimeout(()=>{
     this.pressTimer=null;this.pressOrdinal=null;
     if(!this.disposed&&this.dragging&&this.dragBuffer&&this.seekTarget===n)
      this._requestDrag(n,this.targetTime);
    },SEEK_COMPLETION_MS);
    if(this.currentIndex!==n&&(this.dragBuffer.get(n)||this.cache.has(n)))this._showDragFrame(n);
    else this._change();
    return true;
   }
   this._clearPress();
   if(!this.dragBuffer.request(n,direction)){
    this.dragBlocked=true;this._closeDragBuffer();return false;
   }
   const show=this.cache.has(n)?n:this.dragBuffer.preview(n,this.currentIndex);
   if(show!==undefined&&show!==this.currentIndex)this._showDragFrame(show);
   else this._change();
   return true;
  }
  _clearPress(){
   clearTimeout(this.pressTimer);this.pressTimer=null;this.pressOrdinal=null;
   clearTimeout(this.warmTimer);this.warmTimer=null;
  }
  _warmAfterTap(n,version){
   const lane=this.dragBuffer;
   if(!lane||!this.forwardPredecode||this.disposed||this.serial!==version)return;
   // Start only after the requested frame is visible. Play, another gesture
   // or a source switch always owns the decoder ahead of speculative work.
   this.warmTimer=setTimeout(()=>{
    this.warmTimer=null;
    if(!this.disposed&&this.serial===version&&this.dragBuffer===lane&&this.state==='paused'&&
       !this.switchTask&&!this.proxyActive&&this.forwardPredecode)lane.warm(n);
   },SEEK_COMPLETION_MS);
  }
  _showDragFrame(n){
   const cached=this.cache.get(n),surface=this.dragBuffer?.get(n);
   if(!cached&&!surface)return;
   this._draw(n,cached||{surface,header:this.info});
   this.frameHeld=true;this._change();
  }
  _dragWindow(n,time){
   if(this._requestDrag(n,time))return true;
   let window=this.sourceWindow;
   if(!window||this.windowPlaying){
    if(this.cache.has(n)||!this.o.streamPlayback||!this.forwardPredecode||!this.runtime.createSourceWindow||this.windowBlocked===false)return false;
    this.pause(false,false,true);
    window=this._openWindow(false);if(!window)return false;
    this._clearQueued();
    if(this.readerBusy){this.reader.cancel();this.readOwner=null;this.readerBusy=false;}
    this.windowDirectionHint=0;
   }
   const previous=this.seekTarget??this.currentIndex;
   const direction=Math.sign(n-previous)||this.windowDirectionHint||1;
   this.windowDirectionHint=direction;this.serial++;this.seekTarget=n;this.targetTime=time;
   this.frameHeld=true;this.pendingTargets=1;this.state='seeking';this.audioResume=null;
   window.request(n,direction);
   if(window.get(n)||this.cache.has(n))this._showWindow(n,false);else this._change();
   return true;
  }
  _playWindow(token,n,t){
   const window=this.sourceWindow;
   window.request(n,1);this._showWindow(n,true);
   if(this.sourceWindow!==window||this.playToken!==token)return;
   // Keep rAF as the refresh fallback. The audio clock can cross a short
   // frame between two refreshes. Check the next source boundary as well.
   clearTimeout(this.pictureTimer);
   const next=this.info.frames[n+1];
   if(next){
    const ms=(next.time-t)*1000/this.playbackRate;
    if(ms<=24)this.pictureTimer=setTimeout(()=>{
     if(this.playToken!==token||this.sourceWindow!==window||this.state!=='playing')return;
     this.caf(this.rafId);this._tick(token);
    },Math.max(2,Math.ceil(ms)));
   }
   this.rafId=this.raf(()=>this._tick(token));
  }
  async _scrubKeyframe(scrub,ordinal){
   const reader=this.reader,existing=this.cache.get(ordinal);
   let lease,entry=existing;
   try{
    if(!entry){
     lease=this._beginRead(reader,'scrub-preview');scrub.lease=lease;
     const read=await reader.request(ordinal,{preview:true});
     if(this.scrub!==scrub||reader!==this.reader)return;
     if(read.status!=='exact')throw Error('Preview unavailable');
     entry=this._entry(ordinal,read);
    }
    this._draw(ordinal,entry);this.frameHeld=true;this._change();
    if(this.scrub===scrub){scrub.recovering=false;scrub.present();}
   }catch(_){
    if(this.scrub===scrub){scrub.preferNative=false;scrub.recovering=false;scrub.native=false;this.streamVideo.style.opacity='0.001';scrub.seek();}
   }finally{
    // Keep at most one newly decoded HD preview so releasing on the visible
    // frame takes the normal exact RAM path. Larger previews stay transient.
    if(!existing&&entry&&scrub.retainPreview&&this.scrub===scrub){
     const previous=this.cache.get(this.lastHDPreview);
     if(previous&&this.lastHDPreview!==ordinal){
      this.cache.delete(this.lastHDPreview);this.budget.release(previous.token);this.revision++;
     }
     this.lastHDPreview=ordinal;
    }else if(!existing&&entry&&this.cache.get(ordinal)===entry){
     this.cache.delete(ordinal);this.budget.release(entry.token);this.revision++;
    }
    if(lease){this._endRead(lease);if(scrub.lease===lease)scrub.lease=null;}
   }
  }
  _scrubOriginal(n,time){
   const video=this.streamVideo;
   if(!this.scrub){
    this.pause(false,false,true);this.serial++;this._clearQueued();
    if(this.readerBusy){this.reader.cancel();this.readOwner=null;this.readerBusy=false;}
    const source=this.info.sourceVideo;
    const indexedHD=source?.codec_name==='h264'&&source.width*source.height<=1920*1080&&!!this.info.syncFrames?.length;
    const native=indexedHD||source?.codec_name==='av1'&&!!this.info.syncFrames?.length;
    const scrub={requested:n,decoding:null,presented:this.currentIndex,nextPaint:null,native,preferNative:native,retainPreview:indexedHD,lease:null};
    // The video element presents provisional pixels. Only the exact release
    // path may publish a frame identity or allow an annotation to be saved.
    scrub.seek=()=>{
     scrub.decoding=scrub.requested;
     // Use the browser again after one recovery picture on inter-frame codecs.
     scrub.native=scrub.preferNative||scrub.recovering;
     if(scrub.native){this._scrubKeyframe(scrub,scrub.decoding);return;}
     const frame=this.info.frames[scrub.decoding];
     video.currentTime=(frame.time+frame.end)/2;
     clearTimeout(scrub.watchdog);
     // An unacknowledged seek must not hold all subsequent pointer positions.
      scrub.watchdog=setTimeout(()=>{
       if(this.scrub!==scrub)return;
       scrub.recovering=true;video.style.opacity='0';
       const keys=this.info.syncFrames;
       scrub.requested=keys?.length?nearestKey(this.info.frames,keys,this.seekTarget):this.seekTarget;
       scrub.seek();
      },SCRUB_PREVIEW_DEADLINE_MS);
    };
    scrub.present=()=>{
     if(this.scrub!==scrub||(!scrub.native&&video.seeking))return;
     clearTimeout(scrub.watchdog);if(!scrub.native)video.style.opacity='1';
     scrub.presented=scrub.decoding;
     // Keep the completed preview through a paint, even if more input already arrived.
     if(scrub.nextPaint!=null)return;
     scrub.nextPaint=this.raf(()=>{
      scrub.nextPaint=null;if(this.scrub!==scrub)return;
      if(scrub.requested!==scrub.decoding)scrub.seek();
      else scrub.decoding=null;
     });
    };
    scrub.streamPresented=()=>{if(!scrub.native)scrub.present();};
    if(video.requestVideoFrameCallback){
     const observe=(_,metadata)=>{
      if(this.scrub!==scrub)return;
      scrub.mediaTime=metadata.mediaTime;
      scrub.videoCallback=video.requestVideoFrameCallback(observe);
     };
     scrub.videoCallback=video.requestVideoFrameCallback(observe);
    }
    video.style.opacity=native?'0':'0.001';this.scrub=scrub;video.addEventListener('seeked',scrub.streamPresented);
   }
   const scrub=this.scrub;
   const keys=this.info.syncFrames;
   let preview=n;
   if(keys?.length&&Math.abs(time-this.targetTime)>.18){
    const key=nearestKey(this.info.frames,keys,n);
    if(scrub.preferNative||key!==scrub.lastKey||scrub.presented!==key)preview=key;
    scrub.lastKey=key;
   }
   scrub.requested=preview;this.seekTarget=n;this.targetTime=time;this.pendingTargets=1;
   this.frameHeld=true;this.state='seeking';this.audioResume=null;
   if(scrub.decoding===null&&scrub.requested!==scrub.presented)scrub.seek();
   this._change();
   return {status:'superseded'};
  }
  _stopScrub(){
   if(!this.scrub)return;
   clearTimeout(this.scrub.watchdog);
   if(this.scrub.videoCallback!=null)this.streamVideo.cancelVideoFrameCallback(this.scrub.videoCallback);
   if(this.scrub.nextPaint!=null)this.caf(this.scrub.nextPaint);
   const lease=this.scrub.lease;
   if(lease&&this.readOwner===lease){this.reader.cancel();this._endRead(lease);}
   this.streamVideo.removeEventListener('seeked',this.scrub.streamPresented);
   this.streamVideo.style.opacity='0';this.scrub=null;
  }
  _commitStreamFrame(frame,n){
   const video=this.streamVideo;
   this.ctx.drawImage(video,0,0,this.canvas.width,this.canvas.height);
   this.canvas.style.visibility='visible';this.time=frame.time;this.currentIndex=n;
   this.drawCount++;this.frameHeld=false;this.pendingTargets=0;this.state='paused';
   this.lastIssue=null;this.lastErrorCode=null;this.audioResume={ordinal:n,time:video.currentTime};
  }
  _seekStream(frame,n,version,keepPreview){
   const video=this.streamVideo;
   return new Promise(resolve=>{
    const started=this.now(),measurement={target:frame.time,observed:null,ms:null};
    this.streamSeek=measurement;
    let callback=null,timer=null,settle=null,finished=false;
    const finish=ok=>{
     if(finished)return;
     finished=true;measurement.ms=this.now()-started;measurement.exact=ok;
     clearTimeout(timer);video.removeEventListener('error',cancel);
     if(settle)video.removeEventListener('seeked',settle);if(callback!==null)video.cancelVideoFrameCallback(callback);
     if(this.cancelStreamSeek===cancel){this.cancelStreamSeek=null;video.style.opacity='0';}
     resolve(ok);
    };
    const cancel=()=>finish(false);
    this.cancelStreamSeek=cancel;
    const observed=(_now,meta)=>{
     if(finished)return;
     callback=null;measurement.observed=meta.mediaTime;
     if(this.disposed||this.serial!==version||video!==this.streamVideo)return finish(false);
     if(Math.abs(meta.mediaTime-frame.time)>.000002){
      callback=video.requestVideoFrameCallback(observed);return;
     }
     settle=()=>{
      if(finished)return;
      if(this.disposed||this.serial!==version||video!==this.streamVideo)return finish(false);
      if(this.o.continuousVideo&&this.runtime.sourceUnchanged&&!this.runtime.sourceUnchanged())return finish(false);
      const surface=this.recentVideo?.retain(video);
      if(surface&&!this.recentVideo.match(frame.time)){this.recentVideo.clear();return finish(false);}
      this._commitStreamFrame(frame,n);
      this.recentVideo?.clear();
      finish(true);
     };
     if(video.seeking)video.addEventListener('seeked',settle,{once:true});else settle();
    };
    // A paused, fully transparent video may never receive a compositor acknowledgement.
    video.style.opacity=keepPreview?'1':'0.001';
    video.addEventListener('error',cancel);
    callback=video.requestVideoFrameCallback(observed);timer=setTimeout(cancel,2000);
    try{video.currentTime=(frame.time+frame.end)/2;}catch(_){cancel();}
   });
  }
  _followStream(token){
   const video=this.streamVideo;
   if(this.videoCallback!=null)return;
   this.videoCallback=video.requestVideoFrameCallback((now,meta)=>{
    this.videoCallback=null;
    if(this.disposed||this.playToken!==token||this.state!=='playing'||this.proxyActive||video!==this.streamVideo)return;
    const frames=this.info.frames;
    let n=this.index.nearestFrame(frames,meta.mediaTime);
    const retained=this.recentVideo?.retain(video);
    // A readback may already be ahead of this compositor callback. Use its
    // actual presentation time when the corresponding older surface is gone.
    const matched=this.scaledStream&&this.recentVideo?.match(frames[n].time);
    if(this.scaledStream&&!matched&&retained)n=this.index.nearestFrame(frames,retained.timestamp/1e6);
    if(this.loopEnabled&&(video.seeking||n<this.loopStart||n>this.loopEnd)){this._followStream(token);return;}
    if(this.scaledStream){
     // drawImage scales directly from the decoder surface into the target texture.
     const picture=matched||retained||video;
     this._draw(n,{surface:picture,header:this.info});video.style.opacity='0';
    }else{
     this.currentIndex=n;this.time=frames[n].time;this.frameHeld=false;video.style.opacity='1';
     this.drawCount+=this.lastSubmitted==null?1:Math.max(0,meta.presentedFrames-this.lastSubmitted);
    }
    this.targetTime=this.time;
    this.lastSubmitted=meta.presentedFrames;
    if(!this.lastStreamUpdate||now-this.lastStreamUpdate>=32){this.lastStreamUpdate=now;this._change();}
    this._followStream(token);
   });
  }
  _hideStream(hold){
   const video=this.streamVideo;if(!video)return;
   if(this.videoCallback!=null)video.cancelVideoFrameCallback(this.videoCallback);
   this.videoCallback=null;this.lastSubmitted=null;
   let confirmed=false;
   try{
    const picture=hold&&!this.disposed&&!this.proxyActive&&this.currentIndex!=null&&
     this.recentVideo?.match(this.info.frames[this.currentIndex].time);
    if(picture&&this.runtime.sourceUnchanged?.()){
     this.ctx.drawImage(picture,0,0,this.canvas.width,this.canvas.height);confirmed=true;
    }else if(video.style.opacity==='1'&&!this.disposed&&video.readyState>=2){
     this.ctx.drawImage(video,0,0,this.canvas.width,this.canvas.height);
    }
   }catch{ /* A lost surface falls back to the exact reader. */ }
   finally{this.recentVideo?.clear();video.style.opacity='0';}
   return confirmed;
  }
  async _audioReady(a){if(typeof a.readyState!=='number'||a.readyState>=2)return;
   return new Promise((resolve,reject)=>{let timer;const clean=()=>{clearTimeout(timer);a.removeEventListener('loadeddata',done);a.removeEventListener('error',bad);if(this.audioLoadCancel===cancel)this.audioLoadCancel=null;},done=()=>{clean();resolve();},bad=()=>{clean();reject(Error('暂不能播放此视频：声音读取失败。'));},cancel=()=>{clean();resolve();};
    this.audioLoadCancel=cancel;a.addEventListener('loadeddata',done,{once:true});a.addEventListener('error',bad,{once:true});timer=setTimeout(bad,10000);a.load();if(a.error)bad();else if(a.readyState>=2)done();
   });
  }
  // Never swap audio clocks mid-play. Once the verified proxy is active, the
  // next pause can retire the otherwise hidden full-resolution video decoder.
  _prepareProxyAudio(){
   if(!this.streamVideo||!this.o.continuousVideo||this.audioTask||this.disposed)return;
   if(!this.info.audio){this._useProxyAudio();return;}
   if(!this.runtime.audioTrack)return;
   this.audioTask=(async()=>{
    let a;
    try{
     const url=await this._prepareAudioURL(true);
     if(!url||url!==this.audioURL||this.disposed)return;
     a=this.o.createAudio?.()||document.createElement('audio');
     a.preload='auto';a.src=url;
     await this._audioReady(a);
     if(this.disposed)return;
     this.proxyAudio=a;a=null;
     this._useProxyAudio();
    }catch(error){if(!this.disposed)this.audioSourceIssue=error.message;}
    finally{if(a){a.removeAttribute('src');a.load();}}
   })();
  }
  _useProxyAudio(){
   if(this.disposed||!this.proxyActive||!this.streamVideo||this.state!=='paused'||
      this.cancelStreamSeek||this.audioSeekCancel||this.info.audio&&!this.proxyAudio)return;
   const previous=this.streamVideo;
   this.audio=this.proxyAudio||null;this.proxyAudio=null;this.streamVideo=null;
   this.audioResume=null;
   if(this.audio){
    this.audio.volume=previous.volume;this.audio.muted=previous.muted;
    this.audio.playbackRate=this.playbackRate;this.audioSourceKind='audio-only-copy';
    this._primeAudio(this.time);
   }else this.audioSourceKind='none';
   previous.pause();previous.removeAttribute('src');previous.load();previous.remove();
  }
  async _prepareAudioURL(detached=false){let token;
   try{if(/\.(?:mkv|webm)$/i.test(this.info.source.filePath)||/^pcm_/.test(this.info.audio?.codec||'')){this.audioSourceKind='original';return require('url').pathToFileURL(this.info.source.filePath).href;}
    if(!this.runtime.audioTrack||!root.Blob||!root.URL?.createObjectURL)return require('url').pathToFileURL(this.info.source.filePath).href;
    if((this.info.metrics.sourceVideoOrigin||0)!==0||this.info.audio.start!==0)throw Error('非零原声起点暂未验证，保留原片音轨。');
    const maximum=Math.min(32*1024**2,Math.floor((this.budget.limit-this.budget.used)/3));if(maximum<64*1024)throw Error('独立原声的RAM余量不足。');
    token=this.budget.reserve(maximum*3,'audio-source-inflight');const track=await this.runtime.audioTrack(maximum);if(this.disposed)return null;
    if(!track?.bytes?.byteLength||track.bytes.byteLength>maximum||track.mime!=='audio/mp4')throw Error('独立原声数据无效。');
    if(track.verification?.stream?.start_pts!=='0')throw Error('独立原声起点暂未验证，保留原片音轨。');
    this.audioURL=root.URL.createObjectURL(new root.Blob([track.bytes],{type:track.mime}));this.budget.shrink(token,track.bytes.byteLength*2,'audio-source');this.audioSourceToken=token;token=null;if(!detached)this.audioSourceKind='audio-only-copy';return this.audioURL;
   }catch(e){if(this.disposed)return null;if(['AUDIO_SOURCE_CHANGED','AUDIO_CANCELLED','MEDIA_CANCELLED'].includes(e.code)||e.name==='AbortError')throw e;
    this.audioSourceIssue=e.message;if(!detached)this.audioSourceKind='original';return require('url').pathToFileURL(this.info.source.filePath).href;
   }finally{if(token)this.budget.release(token);}
  }
  async adoptProxy(asset,eligible){
   if(!eligible()||this.disposed||this.proxyActive||this.switchTask)return false;
   const staged=this.runtime.stageProxy(asset);
   await this._takeProxy(staged,eligible);
   return this.proxyActive===true;
  }
  async _takeProxy(staged,eligible){if(this.disposed||this.frameHeld&&!this.pendingTargets||this.proxyActive||this.switchTask)return this.switchTask;
   this.switchTask=(async()=>{let extra=null,candidate=null,surface=null,picture=null;
    const ahead=[];
    try{
    extra=this.budget.reserve(this.runtime.nativeBytes,'native-handover',()=>this._evict());
    if(staged){
     const area=staged.geometry.width*staged.geometry.height;
     if(this.renderer&&area*20>this.renderToken.bytes)surface=this.budget.reserve(area*20,'video-render-surfaces',()=>this._evict());
     picture=this.budget.reserve(area*4+256,'handover-frame',()=>this._evict());
    }
    candidate=await (staged?staged.open():this.runtime.createReader({proxy:true}));this.candidateReader=candidate;
    if(this.disposed)return;
    const version=this.serial;
    let n=this.currentIndex??0,r=await candidate.request(n);
    if(this.disposed)return;if(r.status!=='exact')throw Error('代理目标帧未校验通过。');
    if(staged){
     // No asynchronous gap between checking the latest user intent and handing
     // off. The current canvas and original audio clock stay alive throughout.
     if(!eligible()||this.dragging||this.pendingTargets||this.frameHeld||version!==this.serial||
        (this.state==='paused'&&n!==this.currentIndex))return;
     if(r.metrics.width!==staged.geometry.width||r.metrics.height!==staged.geometry.height||
        r.pixels.byteLength+256>picture.bytes)throw Error('代理预览尺寸不符，继续播放原片。');
     // Keep presenting the original while the first proxy request catches up.
     // Only publish a contiguous, validated set spanning the live cursor.
     if(this.o.continuousVideo&&this.state==='playing'&&this.streamVideo){
      const size=picture.bytes;
      this.renderer?.render(r.pixels,r.metrics);
      // Cold reader initialization alone can take dozens of source frames.
      // Catch up on that reader without reopening it or retaining stale pixels.
      for(let jump=0;this.currentIndex-n>3&&jump<4;jump++){
       n=this.currentIndex;
       r=await candidate.request(n);
       if(this.disposed||version!==this.serial||this.state!=='playing'||this.frameHeld||
          this.pendingTargets||this.dragging||this.currentIndex<n)return;
       if(r.status!=='exact'||r.metrics.width!==staged.geometry.width||
          r.metrics.height!==staged.geometry.height||r.pixels.byteLength+256>size)
        throw Error('代理追帧未通过校验，继续播放原片。');
      }
      for(let i=n+1;i<this.info.frames.length&&i<=this.currentIndex+4&&ahead.length<16;i++){
       const slot={i,token:this.budget.reserve(size,'handover-frame',()=>this._evict())};
       ahead.push(slot);
       slot.frame=await candidate.request(i);
       if(this.disposed||version!==this.serial||this.state!=='playing'||this.frameHeld||
          this.pendingTargets||this.dragging||this.currentIndex<n)return;
       if(slot.frame.status!=='exact'||slot.frame.metrics.width!==staged.geometry.width||
          slot.frame.metrics.height!==staged.geometry.height||slot.frame.pixels.byteLength+256>size)
        throw Error('代理连续画面未通过校验，继续播放原片。');
      }
      if(this.currentIndex>(ahead.at(-1)?.i??n)||!eligible())return;
     }
     staged.commit();
     if(surface){this.budget.release(this.renderToken);this.renderToken=surface;surface=null;}
     for(const entry of this.cache.values())this.budget.release(entry.token);
     this.cache.clear();this.speculative.clear();this.revision++;this.fillPlan=null;this.lastHDPreview=null;
    }
    // Keep a small verified clip available for scrubbing back over playback. Until
    // playback starts, foreground seeks still have priority over a short idle window.
    this.proxyFitsCache=this.o.adaptiveScrub&&clipFits(this.info.frames,r.pixels.byteLength,3*IDLE_WINDOW_BYTES,this.budget.limit);
    this.retainProxyFrames=this.proxyFitsCache&&this.state==='playing';
    // Verification proves this reader's source mapping, not ownership of the
    // cursor. Adopt it even when the intent moved; never submit its old picture.
    this._releaseLoopHead();this._closeDragBuffer();this._closeWindow();this._stopScrub();const old=this.reader;this.reader=candidate;candidate=null;this._releaseLoopStream();
    // A final source seek can still confirm the requested PTS while the proxy takes over.
    if(!this.cancelStreamSeek)this._hideStream();
    this.proxyActive=true;this.readOwner=null;this.readerBusy=false;old.cancel();
    if(staged){
     if(this.currentIndex===n){
      const entry=this._entry(n,r,picture);picture=null;
      this._draw(n,entry);
     }
     for(const slot of ahead){
      if(slot.i<this.currentIndex)continue;
      const entry=this._entry(slot.i,slot.frame,slot.token);slot.token=null;
      if(slot.i===this.currentIndex)this._draw(slot.i,entry);
     }
     this._change();
     this._prepareProxyAudio();
    }
    await this.runtime.closeReader(old);
    // The cached/displayed frame is still the same source identity. Never restore an old target.
    if(!staged&&!this.disposed&&version===this.serial&&this.currentIndex===n&&!this.pendingTargets&&this.state==='paused')this._draw(n,this._entry(n,r));this._change();
   }finally{for(const slot of ahead)this.budget.release(slot.token);this.budget.release(surface);this.budget.release(picture);if(candidate)await this.runtime.closeReader(candidate);this.candidateReader=null;if(extra)this.budget.release(extra);}})();
   try{await this.switchTask;}finally{this.switchTask=null;this.fillFailures.clear();this._scheduleFill();}
  }
  async seek(time,settings={}){
   if(this.disposed||!this.info)return {status:'superseded'};
   const n=settings.index??this.index.frameAt(this.info.frames,Math.max(0,Math.min(this.info.duration,time)));
   const drag=this.boundedScrub&&settings.kind==='rapid'&&!settings.final;
   if(drag&&this.o.standaloneScrub&&!this.proxyActive&&this.info.frames[n]&&this._dragWindow(n,this.info.frames[n].time))return {status:'superseded'};
   if(drag&&this.streamVideo&&!this.scaledStream&&!this.proxyActive&&(!this.cache.has(n)||this.scrub&&this.lastHDPreview===n)&&this.info.frames[n])
    return this._scrubOriginal(n,Math.max(0,Math.min(this.info.duration,time)));
   const frame=this.info.frames[n];
   if(!frame)throw Error('源帧编号无效。');
   // A matching presentation timestamp from the current decoder and an unchanged
   // source can confirm a displayed drag frame without repeating a long GOP seek.
   const confirmedWindow=settings.final&&this.dragging&&this.sourceWindow&&!this.windowPlaying&&
    n===this.seekTarget&&n===this.currentIndex&&this.sourceWindow.get(n)&&this.runtime.sourceUnchanged?.();
   const keepPreview=!!this.scrub&&this.streamVideo.style.opacity==='1';
   const exactPreview=settings.final&&keepPreview&&!this.streamVideo.seeking&&this.streamVideo.readyState>=2&&
    Math.abs(this.scrub.mediaTime-frame.time)<=.000002&&this.streamVideo.currentTime>=frame.time&&this.streamVideo.currentTime<frame.end;
   const tap=settings.final&&this.pressTimer!=null;
   this.pause(false,!!settings.keepPlayIntent,drag);this.audioResume=null;const version=++this.serial;
   const cached=this.cache.get(n);this.targetTime=Math.max(0,Math.min(this.info.duration,time));this.pendingTargets=1;this.frameHeld=true;this.state='seeking';
   if(this.seekTarget!==null&&n!==this.seekTarget){const direction=Math.sign(n-this.seekTarget);this.directionRun=this.nextDirection===direction?(this.directionRun||0)+1:1;this.nextDirection=direction;this.seekDirection=direction;if(this.directionRun>=3)this.windowDirection=direction;}
   this.seekTarget=n;this.fillPlan=null;this.recentTargets=[n,...(this.recentTargets||[]).filter(i=>i!==n)].slice(0,4);
   // A resident native frame is committed synchronously below. Publishing a
   // transient held/seeking state first needlessly rebuilds overlays and layout.
   // Misses still publish the pending state before any asynchronous work.
   if(!cached&&!exactPreview&&!confirmedWindow)this._change();
   if(this.disposed||version!==this.serial)return {status:'superseded'};
   const began=settings.inputAt??this.now();
   const dragBuffer=tap&&!this.dragBuffer?.get(n)?null:this.dragBuffer;
   if(settings.final&&!cached&&dragBuffer&&!this.proxyActive){
    this._primeAudio(frame.time);
    const ready=await dragBuffer.exact(n);
    if(this.disposed||version!==this.serial)return {status:'superseded'};
    const surface=ready&&dragBuffer===this.dragBuffer&&!this.proxyActive&&dragBuffer.get(n);
    if(surface&&this.runtime.sourceUnchanged?.()){
     this._draw(n,{surface,header:this.info});
     this.pendingTargets=0;this.state='paused';this._change();this._idleWork();
     this._emit('draw',{requestId:version,kind:settings.kind||'seek',frameId:frame.id,time:frame.time,inputAt:began,drawAt:this.now(),source:'indexed-source'});
     return {status:'drawn',frameId:frame.id,actualPtsTicks:frame.ptsTicks};
    }
   }
   const streamSeek=this.streamVideo&&!this.proxyActive&&settings.final&&settings.kind!=='loop-confirm'&&!cached&&this.currentIndex!==null&&Math.abs(this.time-frame.time)>.5;
   if(settings.final&&!streamSeek&&!exactPreview)this._primeAudio(frame.time);this._emit('request',{phase:'input',requestId:version,kind:settings.kind||'seek',frameId:frame.id,frameOrdinal:n,ptsTicks:frame.ptsTicks,timeBase:frame.timeBase,sourceTime:frame.time,targetTime:this.targetTime,inputAt:began,final:!!settings.final,cacheStateAtInput:cached?'decoded':'miss'});
   if(this.disposed||version!==this.serial)return {status:'superseded'};
   if(confirmedWindow){
    this.frameHeld=false;this.pendingTargets=0;this.state='paused';this._change();this._idleWork();
    this._emit('reused',{requestId:version,frameId:frame.id,inputAt:began,repeatedFrame:true,source:'source-window'});
    return {status:'reused',frameId:frame.id,actualPtsTicks:frame.ptsTicks};
   }
   if(exactPreview&&!cached){
    this._clearQueued();this._commitStreamFrame(frame,n);this._change();this._idleWork();
    this._emit('draw',{requestId:version,kind:'release',frameId:frame.id,time:frame.time,inputAt:began,drawAt:this.now(),source:'stream-preview'});
    return {status:'drawn',frameId:frame.id,actualPtsTicks:frame.ptsTicks};
   }
   if(streamSeek){
    const confirmed=await this._seekStream(frame,n,version,keepPreview);
    if(this.disposed||version!==this.serial)return {status:'superseded'};
    if(confirmed){
     const drawAt=this.now();this._clearQueued();this._change();this._idleWork();
     if(tap)this._warmAfterTap(n,version);
     this._emit('draw',{requestId:version,kind:settings.kind||'seek',frameId:frame.id,time:frame.time,inputAt:began,drawAt,source:'stream'});
     return {status:'drawn',frameId:frame.id,actualPtsTicks:frame.ptsTicks};
    }
    this._primeAudio(frame.time);
   }
   if(cached){if(this.lastHDPreview===n)this.lastHDPreview=null;this._clearQueued();if(this.readerBusy&&this.readOwner?.kind!=='forward-fill'){this.reader.cancel();this.readOwner=null;this.readerBusy=false;}const submit=this.now(),repeated=n===this.currentIndex;
    if(!repeated||settings.kind==='pause')this._draw(n,cached);else{this.frameHeld=false;this.lastIssue=null;this.lastErrorCode=null;}
    this.pendingTargets=0;this.state='paused';this._change();this._emit('reused',{requestId:version,inputAt:began,frameId:frame.id,time:frame.time,readyAt:began,submitStartedAt:submit,drawAt:repeated?null:this.now(),repeatedFrame:repeated});this._scheduleFill();if(this.runtime.proxyAsset())this._takeProxy().catch(()=>{});return {status:'reused',frameId:frame.id};}
   // Keep the last confirmed pixels while the new intent is pending. Its source
   // identity stays unchanged and frameHeld prevents treating it as the target.
   if(this.currentIndex===null)this.canvas.style.visibility='hidden';
   const startedAt=this.now();this._emit('stage-begin',{requestId:version,phase:'native',startedAt});
   let readFrom=this.reader,r=await this._targetRead(n,version,!!settings.final,drag);
   // A verified proxy may replace the reader during settings restoration or
   // dragging. Retry only that handover, never arbitrary decoder failures.
   if(!this.disposed&&version===this.serial&&readFrom!==this.reader)r=await this._targetRead(n,version,true);
   this._emit('stage',{requestId:version,phase:'native',startedAt});
   if(this.disposed||version!==this.serial){this._emit('superseded',{requestId:version});return {status:'superseded'};}
   if(drag&&r.status==='timeout')return {status:'superseded'};
   if(r.status!=='exact'){this._emit('error',{requestId:version});this.pendingTargets=0;this.state='paused';this.lastIssue=r.error||(r.status==='timeout'?'目标帧解码超时，请启用GPU或等待代理完成后重试。':'目标画面暂未准备完成，请重试。');this.lastErrorCode=r.status==='timeout'?'NATIVE_FRAME_TIMEOUT':'NATIVE_FRAME_FAILED';this._change();return {status:'error',error:this.lastIssue};}
   const readyAt=this.now(),entry=this._entry(n,r),submit=this.now();this._draw(n,entry);this.pendingTargets=0;this.state='paused';this.lastIssue=null;this._change();
   this._emit('draw',{requestId:version,kind:settings.kind||'seek',frameId:frame.id,time:frame.time,inputAt:began,readyAt,submitStartedAt:submit,drawAt:this.now(),source:'native',nativeMetrics:r.metrics});this._idleWork();if(this.runtime.proxyAsset())this._takeProxy().catch(()=>{});
   return {status:'drawn',frameId:this.info.frames[n].id,actualPtsTicks:this.info.frames[n].ptsTicks};
  }
  step(delta){const start=this.pendingTargets?this.index.frameAt(this.info.frames,this.targetTime):this.currentIndex??0;const n=Math.max(0,Math.min(this.info.frames.length-1,start+delta));return this.seek(this.info.frames[n].time,{index:n,kind:'step',final:true});}
  pause(notify=true,keepIntent=false,dragging=false){this._clearPress();this.dragBuffer?.cancel();this._closeWindow();if(!dragging)this.windowBlocked=null;this.dragging=dragging;this._releaseLoopStream();this._stopScrub();if(!keepIntent){this.playIntent++;this.playRequested=false;}this.playToken++;this.audioStartToken=null;this.cancelStreamSeek?.();this.audioSeekCancel?.();if(this.rafId!==undefined)this.caf(this.rafId);this.rafId=undefined;
   const wasPlaying=this.state==='playing';this.audio?.pause();const held=this._hideStream(wasPlaying&&notify);
   if(wasPlaying){this.seekTarget=this.currentIndex;this.targetTime=this.time;this.fillPlan=null;this.recentTargets=[];}
   if(wasPlaying){this.audioResume=this.audio&&!this.audio.seeking&&!this.audio.ended?{ordinal:this.currentIndex,time:this.audio.currentTime}:null;this.reader?.cancel();this.readOwner=null;this.readerBusy=false;}
   this.anchor=null;if(!this.disposed&&this.info&&wasPlaying)this.state='paused';
   this._useProxyAudio();
   if(!held&&notify&&wasPlaying&&this.streamVideo&&!this.proxyActive&&this.currentIndex!==null){
    const n=this.currentIndex;
    return this.seek(this.info.frames[n].time,{index:n,kind:'pause',final:true}).then(r=>r.status==='drawn'||r.status==='reused'?{status:'paused'}:r);
   }
   if(notify)this._change();this._scheduleFill();return Promise.resolve({status:'paused'});}
  async play(){if(this.disposed||!this.info)return {status:'superseded'};const intent=++this.playIntent;this.playRequested=!!this.pendingTargets;if(this.playRequested)this._change();
   try{return await this._play(intent);}finally{if(intent===this.playIntent&&this.playRequested){this.playRequested=false;this._change();}}
  }
  async _play(intent){await this.pause(false,true);if(this.disposed||intent!==this.playIntent)return {status:'superseded'};if(this.pendingTargets){const r=await this.seek(this.targetTime,{final:true,keepPlayIntent:true});if(!['drawn','reused'].includes(r.status)||this.disposed||intent!==this.playIntent)return {status:'superseded'};}
   this._closeDragBuffer();
   // Foreground playback owns the decoder; a record thumbnail must not delay it.
   this.serial++;if(this.readerBusy)this.reader.cancel();this.readOwner=null;this.readerBusy=false;
   if(this.currentIndex===this.info.frames.length-1&&!this.loopEnabled){const r=await this.seek(0,{final:true,keepPlayIntent:true});if(!['drawn','reused'].includes(r.status)||this.disposed||intent!==this.playIntent)return {status:'superseded'};}
   if(this.proxyFitsCache)this.retainProxyFrames=true;
   const token=++this.playToken,audio=this.audio,resume=this.audioResume;
   // Keep sub-frame audio progress only while it still belongs to the displayed
   // source frame. A stalled picture can be behind the paused audio clock; in
   // that case align to the picture before restarting, rather than jumping ahead.
   const frame=this.info.frames[this.currentIndex],origin=this.info.metrics.sourceVideoOrigin||0,cursor=audio?.currentTime;
   const resumeTime=audio&&resume&&resume.ordinal===this.currentIndex&&!audio.seeking&&!audio.ended&&frame&&cursor>=frame.time+origin&&cursor<frame.end+origin?cursor:null;
   const media=resumeTime===null?this.time:Math.max(0,resumeTime-(this.info.metrics.sourceVideoOrigin||0));
   this.anchor={at:this.now(),time:media};
   // A play intent is immediately pausable. Decoder lookahead belongs to _tick,
   // never to a serial four-frame gate before starting audio/video.
   this.playRequested=false;this.state='playing';
   if(!this.streamVideo&&!this.loopEnabled&&this.info.width*this.info.height<=1920*1080)this._openWindow(true);
   this._change();
   if(audio){try{if(resumeTime===null)await this._audioSeek(Math.max(0,media+(this.info.metrics.sourceVideoOrigin||0)));if(this.disposed||token!==this.playToken||this.audio!==audio)return {status:'superseded'};audio.playbackRate=this.playbackRate;
    this.audioStartToken=token;const starting=audio.play();
    // A media play promise can settle after its clock has already advanced.
    // Keep pictures attached to that clock now, rather than gating the first
    // rAF on promise settlement. A still-paused clock remains stationary.
    this._tick(token);
    await starting;if(this.disposed||token!==this.playToken||this.audio!==audio){
     // A delayed play() promise can resolve after the user paused/closed. Stop
     // only that obsolete playback; never pause a newer play of the same audio.
     if(this.disposed||this.audio!==audio||this.state!=='playing')audio.pause();return {status:'superseded'};
    }}catch(e){if(this.disposed||token!==this.playToken)return {status:'superseded'};this.pause(false,true);this.audioResume=null;this.lastIssue='声音未能启动：'+e.message;this._change();return {status:'error'};}}
   if(this.disposed||token!==this.playToken)return {status:'superseded'};
   this.audioStartToken=null;this.anchor={at:this.now(),time:audio?Math.max(0,audio.currentTime-(this.info.metrics.sourceVideoOrigin||0)):media};this.audioResume=null;if(!audio)this._tick(token);
   this._prepareLoopStream();return {status:'playing'};
  }
  _primeAudio(time){const a=this.audio;if(!a)return;const target=Math.max(0,time+(this.info.metrics.sourceVideoOrigin||0));
   // Exact final seeks prepare the paused audio alongside picture decoding. Do
   // not wait here or restart an already pending seek to the same timestamp.
   if(Math.abs(a.currentTime-target)<.0001)return;try{a.currentTime=target;}catch(_){}
  }
  _audioSeek(time){const a=this.audio;if(!a)return Promise.resolve();return new Promise((resolve,reject)=>{let timer;const clean=()=>{clearTimeout(timer);a.removeEventListener?.('seeked',done);a.removeEventListener?.('error',bad);if(this.audioSeekCancel===cancel)this.audioSeekCancel=null;},done=()=>{if(a.seeking)return;clean();resolve();},bad=()=>{clean();reject(Error('音频定位失败。'));},cancel=()=>{clean();resolve();};
   // A queued seeked event may belong to an earlier seek. It cannot hand the
   // clock to playback while the current picture-alignment seek is unfinished.
   // Test clocks and sources already at the requested point need no asynchronous seek.
   if(typeof a.addEventListener!=='function'){a.currentTime=time;resolve();return;}if(Math.abs(a.currentTime-time)<.0001&&!a.seeking){resolve();return;}
   this.audioSeekCancel=cancel;a.addEventListener('seeked',done);a.addEventListener('error',bad,{once:true});timer=setTimeout(bad,3000);try{if(Math.abs(a.currentTime-time)>=.0001)a.currentTime=time;}catch(e){clean();reject(e);}
  });}
  _clock(){if(this.audio&&!this.audio.ended&&(!this.audio.paused||this.audioStartToken===this.playToken))return Math.max(0,this.audio.currentTime-(this.info.metrics.sourceVideoOrigin||0));return this.anchor?this.anchor.time+(this.now()-this.anchor.at)/1000*this.playbackRate:this.time;}
  _prepareLoopStream(){
   const loop=this._range(),video=this.streamVideo;
   if(!loop||(!this.o.continuousVideo&&loop.end-loop.start>2.5)||!video?.cloneNode||this.proxyActive||this.loopSpare)return;
   // Budget a second decoder's reference pictures at source resolution.
   // Allocation inside Chromium/driver is opaque, so treat this as an allowance.
   const bytes=(video.videoWidth||this.info.width)*(video.videoHeight||this.info.height)*24;
   if(bytes>this.budget.limit-this.budget.used)return;
   try{
    this.loopStreamToken=this.budget.reserve(bytes,'loop-stream-reserve');
    const spare=this.loopSpare=video.cloneNode(false);
    spare.style.opacity='0';spare.preload='auto';video.after(spare);
    spare.currentTime=loop.start+(this.info.metrics.sourceVideoOrigin||0);
   }catch{this._releaseLoopStream();}
  }
  _releaseLoopStream(){
   const spare=this.loopSpare;
   if(spare){this.loopSpare=null;spare.pause();spare.removeAttribute('src');spare.load();spare.remove();}
   if(this.loopStreamToken){this.budget.release(this.loopStreamToken);this.loopStreamToken=null;}
  }
  _swapLoopStream(loop,token){
   const next=this.loopSpare,target=loop.start+(this.info.metrics.sourceVideoOrigin||0);
   if(!next||next.seeking||next.readyState<3||Math.abs(next.currentTime-target)>.0001)return false;
   const previous=this.streamVideo;
   if(this.videoCallback!=null)previous.cancelVideoFrameCallback(this.videoCallback);
   this.videoCallback=null;this.lastSubmitted=null;
   this.recentVideo?.clear();previous.pause();previous.style.opacity='0';
   this.audio=this.streamVideo=next;this.loopSpare=previous;
   next.playbackRate=this.playbackRate;next.muted=previous.muted;next.volume=previous.volume;this.audioStartToken=token;
   next.play().then(()=>{if(this.audio===next&&this.playToken===token)this.audioStartToken=null;},
    error=>{if(!this.disposed&&this.audio===next&&this.playToken===token){this.lastIssue=error.message;this.pause();}});
   previous.currentTime=target;
   this._followStream(token);
   return true;
  }
  _releaseLoopHead(){
   if(!this.loopHead)return;
   this.loopHead.frame.close();this.budget.release(this.loopHead.token);this.loopHead=null;
  }
  _wrapCachedLoop(loop,token){
   const head=this.cache.get(this.loopStart)||(this.loopHead?.n===this.loopStart&&
    !this.proxyActive&&{surface:this.loopHead.frame,header:this.info});
   if(!head)return false;
   // Keep the media element and its decoded buffers alive across the seam.
   // The verified first frame covers its internal seek, including on long GOPs.
   if(this.readerBusy){this.serial++;this.reader.cancel();this.readOwner=null;this.readerBusy=false;}
   if(this.streamVideo)this.streamVideo.style.opacity='0';
   this._draw(this.loopStart,head);
   this.targetTime=loop.start;this.anchor={time:loop.start,at:this.now()};
   if(this.audio&&!this._swapLoopStream(loop,token)){
    const restart=this.audio.ended||this.audio.paused;
    try{this.audio.currentTime=loop.start+(this.info.metrics.sourceVideoOrigin||0);
     if(restart)Promise.resolve(this.audio.play()).catch(error=>{
      if(token===this.playToken&&!this.disposed){this.lastIssue=error.message;this.pause();}
     });
    }catch(error){this.lastIssue=error.message;return false;}
   }
   this._change();this.rafId=this.raf(()=>this._tick(token));return true;
  }
  _tick(token){if(this.disposed||token!==this.playToken||this.state!=='playing')return;
   let t=this._clock();const loop=this._range();
   if(loop&&t>=loop.end){if(this._wrapCachedLoop(loop,token))return;
    const intent=this.playIntent;this.pause(false,true);const located=this.seek(loop.start,{index:this.loopStart,kind:'loop-wrap',final:true,keepPlayIntent:true}),version=this.serial;
    located.then(r=>{if(!this.disposed&&intent===this.playIntent&&version===this.serial&&this.state==='paused'&&this.loopEnabled&&['drawn','reused'].includes(r.status))return this.play();})
     .catch(e=>{if(!this.disposed&&intent===this.playIntent&&version===this.serial){this.lastIssue=e.message;this.pause();}});return;}
   if(t>=this.info.duration){this.pause(false);this.seek(this.info.frames[this.info.frames.length-1].time,{final:true});return;}
   if(this.streamVideo&&!this.proxyActive){
    this._followStream(token);this.rafId=this.raf(()=>this._tick(token));return;
   }
   const n=this.index.frameAt(this.info.frames,t);this.targetTime=t;
   if(this.sourceWindow&&this.windowPlaying){this._playWindow(token,n,t);return;}
   // Display the newest available picture at/before the clock. A result arriving
   // one refresh late is still useful; discarding all late frames freezes 2K playback.
   let display=n;while(display>this.currentIndex&&!this.cache.has(display))display--;
   if(display>this.currentIndex&&this.cache.has(display)){this._draw(display,this.cache.get(display));this._change();}
   const lead=this.forwardPredecode?Math.min(.2,Math.max(.04,this.playReadMs/1000*1.8))*this.playbackRate:0;
   const end=this.index.frameAt(this.info.frames,Math.min(this.info.duration,t+lead));
   let wanted=null;for(let i=n;i<=end;i++)if(!this.cache.has(i)){wanted=i;break;}
   if(wanted!==null&&!this.readerBusy){const serial=this.serial,reader=this.reader,lease=this._beginRead(reader),target=wanted,startedAt=this.now(),requestId='play-'+(++this.playRequest),frame=this.info.frames[target];
    this._emit('request',{phase:'input',requestId,kind:'playback',frameId:frame.id,frameOrdinal:target,sourceTime:frame.time,targetTime:frame.time,inputAt:startedAt,cacheStateAtInput:'miss'});
    this._emit('stage-begin',{requestId,phase:'native',startedAt});
    reader.request(target,{takePixels:bytes=>this._takePlayingPixels(bytes)}).then(r=>{this._emit('stage',{requestId,phase:'native',startedAt});
     if(this.disposed||reader!==this.reader||token!==this.playToken||serial!==this.serial){this._emit('superseded',{requestId});return;}
     if(r.status==='exact'){this.playReadMs=this.playReadMs*.7+(this.now()-startedAt)*.3;const readyAt=this.now(),e=this._entry(target,r),clockFrame=this.index.frameAt(this.info.frames,this._clock());
      if(target>this.currentIndex&&target<=clockFrame){const submit=this.now();this._draw(target,e);this._change();this._emit('draw',{requestId,frameId:frame.id,time:frame.time,readyAt,submitStartedAt:submit,drawAt:this.now()});}
      else this._emit('superseded',{requestId});
     }else{this._emit('error',{requestId});if(r.status==='error'){this.lastIssue=r.error;this._change();}}
    }).catch(e=>{if(!this.disposed&&token===this.playToken){this._emit('error',{requestId});this.lastIssue=e.message;this.pause();}}).finally(()=>{this._endRead(lease);if(!this.disposed&&token===this.playToken&&serial===this.serial&&this.state==='playing'){if(this.rafId!==undefined)this.caf(this.rafId);this._tick(token);}});}
   this.rafId=this.raf(()=>this._tick(token));
  }
  _scheduleFill(){if(this.dragBuffer||this.dragging||this.fillTimer!==undefined||this.fillTask||!this.forwardPredecode||this.disposed||!this.reader||this.state!=='paused'||this.frameHeld||this.pendingTargets||this.readerBusy||this.switchTask||this.thumbRunning)return;
   this.fillTimer=setTimeout(()=>{this.fillTimer=undefined;this._fillAround();},0);
  }
  _fillAround(){if(this.dragging||this.fillTask||!this.forwardPredecode||this.disposed||this.state!=='paused'||this.frameHeld||this.pendingTargets||this.readerBusy||this.switchTask||this.thumbRunning)return;
   // The same reader supplies foreground and idle work. Fill a finite nearby
   // window, leaving space for an immediately requested picture; never evict
   // another member of that window just to decode it again at the next tick.
   const center=this.seekTarget??this.currentIndex,current=this.cache.get(this.currentIndex);if(!current)return;
   const ledger=this.budget.snapshot(),bytes=current.pixels.byteLength+256,maximum=this.info.width*this.info.height*4+256;
   // Explicitly visited frames may use the full RAM preference. Background work
   // owns a smaller rolling neighborhood, so a stationary cursor cannot fill GiBs.
   const windowLimit=this.boundedScrub?Math.max(3,Math.floor(IDLE_WINDOW_BYTES/bytes)):4096;
   const fixed=ledger.used-(ledger.kinds['native-frame-pixels']||0),capacity=Math.max(1,Math.min(windowLimit,Math.floor((ledger.limit-fixed-maximum*2)*.75/bytes)));
   const first=this.loopEnabled?this.loopStart:0,last=this.loopEnabled?this.loopEnd:this.info.frames.length-1;
   if(center<first||center>last)return;
   const key=[center,capacity,first,last,this.seekDirection,this.windowDirection||1].join(':');if(this.fillPlan?.key!==key)this.fillPlan={...playback.directionalWindow(this.info.frames,center,capacity,this.seekDirection,first,last,false,true,this.windowDirection||1),key};
   const plan=this.fillPlan;plan.members ||= new Set(plan.order);const n=plan.order.find(i=>!this.cache.has(i)&&!this.fillFailures.has(i));
   if(n===undefined){this.fillStatus=this.fillFailures.size?'waiting':'ready';this._drainThumbnails();return;}
   if(this.boundedScrub&&this.speculative.size>=windowLimit){
    const stale=Array.from(this.speculative).find(i=>!plan.members.has(i)&&i!==this.currentIndex);
    if(stale===undefined)return;
    this.speculative.delete(stale);this.budget.release(this.cache.get(stale).token);
    this.cache.delete(stale);this.revision++;
   }
   while(this.budget.limit-this.budget.used<maximum*2){
    if(!this._evict(true)){this.fillStatus='budget';this._drainThumbnails();return;}
   }
   const reserved=this.budget.reserve(maximum,'native-fill-pending'),job=this._startIdleRead(n,'forward-fill',reserved),{reader,lease}=job;this.fillStatus='preparing';
   this.fillTask=Promise.resolve().then(async()=>{let transferred=false;try{
     const r=await job.promise;if(job.promoted)return;
     if(this.disposed||this.reader!==reader||this.readOwner!==lease||!this.forwardPredecode||this.dragging||this.state!=='paused'||this.pendingTargets)return;
     if(r.status==='exact'){this._entry(n,r,reserved);if(this.boundedScrub)this.speculative.add(n);transferred=true;}
     else if(!['superseded','closed'].includes(r.status)){this.fillFailures.add(n);this.forwardIssue=r.error||'周围画面暂未准备完成。';}
    }catch(e){if(!job.promoted&&!this.disposed&&this.reader===reader&&this.readOwner===lease){this.fillFailures.add(n);this.forwardIssue=e.message;}}
    finally{this._finishIdleRead(job,transferred);this.fillTask=null;this.idleTurn='record';this._idleWork();}});
  }
  _idleWork(){if(this.dragging)return;if(this.idleTurn==='record'&&this.thumbQueue.length){this._drainThumbnails();return;}this._scheduleFill();if(this.fillTimer===undefined&&!this.fillTask)this._drainThumbnails();}
  setForwardPredecode(on){this.forwardPredecode=!!on;if(!on){this._closeDragBuffer();clearTimeout(this.fillTimer);this.fillTimer=undefined;if(this.readOwner?.kind==='forward-fill'){this.reader.cancel();this.readOwner=null;this.readerBusy=false;}this.fillStatus='disabled';}else this._scheduleFill();this._change();return {status:'applied'};}
  setOutput({volume,muted}){
   this.o.output={volume,muted};
   if(this.audio){this.audio.volume=volume;this.audio.muted=muted;}
  }
  setPlaybackRate(rate){if(!playback.validRate(rate))return Promise.reject(Error('播放速度须为0.1×至4×。'));const resume=this.state==='playing';this.pause(false);this.playbackRate=rate;if(this.audio)this.audio.playbackRate=rate;this._change();return resume?this.play():Promise.resolve({status:'applied'});}
  _range(){return this.loopEnabled&&this.loopStart!==null&&this.loopEnd!==null?{start:this.info.frames[this.loopStart].time,end:this.info.frames[this.loopEnd].end}:null;}
  transportSnapshot(){const f=this.info?.frames,valid=this.loopStart!==null&&this.loopEnd!==null&&this.loopStart<this.loopEnd;return {rate:this.playbackRate,loop:{enabled:this.loopEnabled,valid,startId:f?.[this.loopStart]?.id??null,endId:f?.[this.loopEnd]?.id??null,startOrdinal:this.loopStart,endOrdinal:this.loopEnd,startTime:f?.[this.loopStart]?.time??null,endTime:f?.[this.loopEnd]?.time??null,endBoundary:valid?f?.[this.loopEnd]?.end:null}};}
  setLoopPoint(p){if(this.frameHeld||this.pendingTargets)return Promise.resolve({status:'ignored',reason:'frame-not-ready'});this.pause();this._releaseLoopHead();if(p==='start'){this.loopStart=this.currentIndex;if(this.loopEnd!==null&&this.loopEnd<=this.loopStart)this.loopEnd=null;}else if(p==='end'){this.loopEnd=this.currentIndex;if(this.loopStart!==null&&this.loopStart>=this.loopEnd)this.loopStart=null;}else throw Error('循环端点无效。');this.loopEnabled=false;this._change();return Promise.resolve({status:'applied'});}
  clearLoop(){this._releaseLoopStream();this._releaseLoopHead();this.loopStart=this.loopEnd=null;this.loopEnabled=false;this._change();return Promise.resolve({status:'applied'});}
  loopFrameAt(time,b={}){if(!this.info)return null;const ordinal=Math.max(b.minOrdinal??0,Math.min(b.maxOrdinal??this.info.frames.length-1,b.ordinal??this.index.nearestFrame(this.info.frames,time)));const frame=this.info.frames[ordinal];return {ordinal,frameId:frame.id,time:frame.time};}
  async applyLoopRange(v){const first=v?.startOrdinal,last=v?.endOrdinal,info=this.info;if(!info||this.disposed||!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<0||first>=last||last>=info.frames.length)throw Error('请选择两个不同的源帧。');
   const intent=++this.playIntent,located=this.seek(info.frames[first].time,{index:first,kind:'loop-confirm',final:true,keepPlayIntent:true}),version=this.serial,r=await located;
   if(this.disposed||this.info!==info||intent!==this.playIntent||version!==this.serial)return {status:'superseded'};if(!['drawn','reused'].includes(r.status))return r;
   // Keep the validated head alive when play retires the drag decoders.
   this._releaseLoopHead();
   if(!this.proxyActive&&!this.cache.has(first)&&this.dragBuffer&&this.runtime.sourceUnchanged?.()){
    const entry=this.dragBuffer.take(first);
    if(entry)this.loopHead={...entry,n:first};
   }
   this.loopStart=first;this.loopEnd=last;this.loopEnabled=true;this._change();
   if(this.disposed||intent!==this.playIntent||version!==this.serial)return {status:'superseded'};return this.play();}
  async setLoopEnabled(on){if(typeof on!=='boolean')throw Error('循环状态必须为开或关。');if(!this.info||this.disposed)return {status:'superseded'};
   if(on&&!(this.loopStart!==null&&this.loopEnd!==null&&this.loopStart<this.loopEnd))return {status:'ignored',reason:'incomplete-loop'};
   const resume=this.state==='playing',intent=++this.playIntent,info=this.info;await this.pause(false,true);
   if(this.disposed||this.info!==info||intent!==this.playIntent)return {status:'superseded'};
   const current=this.pendingTargets?this.index.frameAt(info.frames,this.targetTime):this.currentIndex;
   if(on&&(this.pendingTargets||current===null||current<this.loopStart||current>this.loopEnd)){const n=current!==null&&current>=this.loopStart&&current<=this.loopEnd?current:this.loopStart;
    const located=this.seek(info.frames[n].time,{index:n,kind:'loop-enable',final:true,keepPlayIntent:true}),version=this.serial,r=await located;
    if(this.disposed||this.info!==info||intent!==this.playIntent||version!==this.serial)return {status:'superseded'};if(!['drawn','reused'].includes(r.status))return r;}
   this.loopEnabled=on;this._change();if(this.disposed||intent!==this.playIntent)return {status:'superseded'};return resume?this.play():{status:'applied'};}
  restoreTransport(v){if(!v||!playback.validRate(v.rate))throw Error('恢复播放速度无效。');if(v.loop){for(const [n,id] of [[v.loop.startOrdinal,v.loop.startId],[v.loop.endOrdinal,v.loop.endId]])if(n!==null&&(!Number.isSafeInteger(n)||n<0||n>=this.info.frames.length||this.info.frames[n].id!==id))throw Error('恢复片段源帧身份不匹配。');if(this.loopHead?.n!==v.loop.startOrdinal)this._releaseLoopHead();this.loopStart=v.loop.startOrdinal;this.loopEnd=v.loop.endOrdinal;this.loopEnabled=!!v.loop.enabled;}this.playbackRate=v.rate;this._change();return Promise.resolve({status:'applied'});}
  cacheCoverageSnapshot(){
   // A decoder surface is green only if a seek can actually reuse it.
   // The three presentation references used to confirm pause are not a
   // seek cache. Never read back pixels or walk the whole movie here.
   const info=this.info,window=this.dragBuffer||(!this.windowPlaying&&this.sourceWindow)||null;
   const old=this.coverage;
   if(!old||old.info!==info||old.native!==this.revision||old.size!==this.cache.size||
      old.window!==window||old.version!==window?.revision){
    const ordinals=new Set(this.cache.keys());
    if(window?.ordinals)for(const n of window.ordinals())ordinals.add(n);
    this.coverage={info,native:this.revision,size:this.cache.size,window,version:window?.revision,
     revision:(old?.revision??0)+1,count:ordinals.size,
     ranges:playback.decodedRanges(info?.frames||[],ordinals,info?.duration)};
   }
   const {revision,count,ranges}=this.coverage;
   return {epoch:this.epoch,revision,duration:info?.duration||0,decodedFrames:count,
    totalFrames:info?.frames.length||0,ranges,enabled:this.forwardPredecode,phase:this.readerBusy?'preparing':'idle'};
  }
  _lease(canvas,n){this.canvasLeases.get(canvas)?.release();const token=this.budget.reserve(canvas.width*canvas.height*4,'record-output',()=>this._evict());let released=false;const lease={frameId:this.info.frames[n].id,release:()=>{if(released)return;released=true;this.budget.release(token);this.leases.delete(lease);if(this.canvasLeases.get(canvas)===lease){this.canvasLeases.delete(canvas);canvas.width=canvas.height=1;}}};this.leases.add(lease);this.canvasLeases.set(canvas,lease);return lease;}
  async paintThumbnail(time,canvas,{cacheOnly=false}={}){
   if(this.disposed||!this.info)return null;
   this.canvasLeases.get(canvas)?.release();
   const n=this.index.frameAt(this.info.frames,time),small=this.thumbCache.get(n),entry=this.cache.get(n);
   if(small){canvas.width=small.width;canvas.height=small.height;canvas.getContext('2d').putImageData(small.image,0,0);return this._lease(canvas,n);}
   if(!entry){if(!cacheOnly)this.primeRecords([n]);return null;}
   this._thumbnail(n,entry,canvas);return this._lease(canvas,n);
  }
  _thumbnail(n,e,canvas){const im=e.image||e.header,scale=Math.min(1,240/im.width,135/im.height);canvas.width=Math.max(1,Math.round(im.width*scale));canvas.height=Math.max(1,Math.round(im.height*scale));let staging;if(this.renderer)staging=this.renderer.render(e.pixels,e.header);else{staging=document.createElement('canvas');staging.width=im.width;staging.height=im.height;staging.getContext('2d').putImageData(im,0,0);}const ctx=canvas.getContext('2d');ctx.drawImage(staging,0,0,canvas.width,canvas.height);if(!this.renderer)staging.width=staging.height=1;
   if(!this.thumbCache.has(n)){const image=ctx.getImageData(0,0,canvas.width,canvas.height);while(this.thumbCache.size>=96){const k=this.thumbCache.keys().next().value;this.budget.release(this.thumbCache.get(k).token);this.thumbCache.delete(k);}try{const token=this.budget.reserve(image.data.byteLength,'record-thumbnail',()=>this._evict());this.thumbCache.set(n,{image,width:canvas.width,height:canvas.height,token});}catch(_){} }
   return {frameId:this.info.frames[n].id};}
  primeRecords(order){const ordinals=Array.isArray(order)?order:[...(order?.visible||[]),...(order?.all||[])];for(const n of ordinals)if(this.info?.frames[n]&&!this.thumbCache.has(n)&&!this.thumbQueue.includes(n))this.thumbQueue.push(n);this.thumbQueue=this.thumbQueue.slice(0,96);this._idleWork();}
  async _drainThumbnails(){if(this.dragging||!this.thumbQueue.length||this.thumbRunning||this.disposed||this.state!=='paused'||this.pendingTargets||this.readerBusy)return;this.thumbRunning=true;
   try{if(this.thumbQueue.length&&!this.disposed&&this.state==='paused'&&!this.pendingTargets){const n=this.thumbQueue.shift();let e=this.cache.get(n);if(!e){const version=this.serial,job=this._startIdleRead(n,'record');let r;try{r=await job.promise;}catch(error){if(!job.promoted)throw error;return;}finally{this._finishIdleRead(job);}if(job.promoted||this.disposed||job.reader!==this.reader||version!==this.serial||this.state!=='paused'){if(!this.disposed&&!this.thumbCache.has(n))this.thumbQueue.unshift(n);return;}if(r.status!=='exact')return;e=this._entry(n,r);}this._thumbnail(n,e,document.createElement('canvas'));this._change();}}
   catch(e){if(!this.disposed)this.forwardIssue=e.message;}
   finally{this.thumbRunning=false;this.idleTurn='near';this._scheduleFill();if(this.fillTimer===undefined&&!this.fillTask&&!this.readerBusy&&!this.dragging&&this.thumbQueue.length&&!this.disposed&&this.state==='paused'&&!this.pendingTargets){this.fillTimer=setTimeout(()=>{this.fillTimer=undefined;this._drainThumbnails();},0);}}
  }
  dispose(){if(this.disposeTask)return this.disposeTask;this.disposed=true;this._releaseLoopHead();this._closeDragBuffer();this.coverage=null;this.serial++;this._clearQueued();clearTimeout(this.fillTimer);this.fillTimer=undefined;this.pause(false);this.runtime.cancelAudio?.();this.audioLoadCancel?.();this.state='disposed';this.unsub?.();if(this.audio){this.audio.pause();this.audio.removeAttribute('src');this.audio.load();this.streamVideo?.remove();this.streamVideo=null;this.audio=null;}if(this.proxyAudio){this.proxyAudio.removeAttribute('src');this.proxyAudio.load();this.proxyAudio=null;}if(this.audioURL){root.URL.revokeObjectURL(this.audioURL);this.audioURL=null;}
   this.disposeTask=(async()=>{
    try{
     await this.audioTask?.catch(()=>{});await Promise.all(this.windowClosures||[]);
     const closed=await Promise.allSettled([this.runtime.cancelReaders?.(),this.candidateReader?this.runtime.closeReader(this.candidateReader):null,this.reader?this.runtime.closeReader(this.reader):null]);
     await this.switchTask?.catch(()=>{});await this.fillTask;
     const failed=closed.find(r=>r.status==='rejected');if(failed)throw failed.reason;
     this.budget.release(this.nativeToken);
    }finally{
     // GPU/device failures must not keep the unrelated JS frames, textures or
     // audio backing alive. Native ownership stays charged until confirmed closed.
     this.budget.release(this.audioSourceToken);
     for(const lease of [...this.leases])lease.release();
     for(const e of this.cache.values())this.budget.release(e.token);this.cache.clear();
     for(const e of this.thumbCache.values())this.budget.release(e.token);this.thumbCache.clear();
     this.speculative.clear();this.renderer?.dispose();this.budget.release(this.renderToken);this.fillPlan=null;this.fillFailures.clear();this.thumbQueue=[];
    }
   })();this.disposeTask.catch(()=>{this.disposeTask=null;});return this.disposeTask;
  }
 }
 root.EVANativePlayer={Player};if(typeof module==='object')module.exports={Player};
})(typeof window==='object'?window:globalThis);
