/* View composition only. Session owns media and persistence; app owns SDK calls. */
(function(root){'use strict';
function createEditorMessage(node,win){
 let pending=null;
 const write=text=>{if(node.textContent!==text)node.textContent=text;};
 function clear(){if(pending)win.clearTimeout(pending.timer);pending=null;write('');delete node.dataset.saving;}
 function update(key,status,text){
  if(!key||status!=='saving'){if(pending)win.clearTimeout(pending.timer);pending=null;delete node.dataset.saving;write(key?text||'':'');return;}
  if(pending?.key!==key){clear();const entry=pending={key,text,timer:null,visible:false};entry.timer=win.setTimeout(()=>{if(pending!==entry)return;entry.visible=true;node.dataset.saving='true';write(entry.text);},300);}
  pending.text=text||'';if(pending.visible)write(pending.text);
 }
 return{update,clear};
}
// Finish the native input context while it is still visible and writable.
// Readonly/visibility changes must follow blur, not interrupt an active IME.
function createNoteInput(initial,doc,onText,onSave,now=()=>Date.now()){
 let node=initial,key=null,composing=false,ended=-Infinity,committed='',accepting=false,retiring=false,unbind=()=>{};
 function suspend(){if(!accepting&&doc.activeElement!==node)return;accepting=false;retiring=true;unbind();composing=false;ended=-Infinity;node.blur?.();if(node.value!==committed)node.value=committed;}
 // Called before the shell hides/reparents an editor or applies saving locks.
 function prepare(next,readOnly){if(key!==next||readOnly)suspend();}
 function bind(){const owner=node,editable=()=>accepting&&owner===node&&key&&!owner.readOnly;
 const sync=()=>{if(owner.value!==committed){committed=owner.value;onText(committed);}};
 const handlers={
  compositionstart:()=>{if(editable())composing=true;},
  beforeinput:e=>{if(editable()&&(e.isComposing||e.inputType==='insertCompositionText'))composing=true;},
  compositionend:()=>{if(!editable()||!composing)return;composing=false;ended=now();sync();},
  input:e=>{if(!editable())return;if(e.isComposing){composing=true;return;}if(!composing)sync();},
  keydown:e=>{if(e.key!=='Enter')return;if(composing||e.isComposing||e.keyCode===229||now()-ended<80){e.stopPropagation();return;}if(!e.shiftKey){e.preventDefault();e.stopPropagation();if(editable()&&!e.repeat){committed=owner.value;onText(committed);onSave();}}}
 };for(const [type,fn]of Object.entries(handlers))owner.addEventListener(type,fn);unbind=()=>{for(const [type,fn]of Object.entries(handlers))owner.removeEventListener(type,fn);};}
 function update(next,value,readOnly){prepare(next,readOnly);const changed=key!==next;if(changed||retiring){const old=node;old.value='';node=doc.createElement('textarea');node.maxLength=4096;node.rows=3;node.placeholder='记录这一帧的观察';node.setAttribute('aria-label','标注文字');old.parentNode.insertBefore(node,old);old.remove();key=next;retiring=false;}
  if(node.readOnly!==!!readOnly)node.readOnly=!!readOnly;
  if(!composing){committed=value||'';if(node.value!==committed)node.value=committed;}
  if(key&&!readOnly&&!accepting){accepting=true;bind();}if(changed&&key&&!readOnly)node.focus();
 }
 function finishComposition(){if(!composing)return;suspend();update(key,committed,node.readOnly);}
 return{prepare,update,finishComposition,blocked:()=>composing||now()-ended<80,destroy(){suspend();key=null;node.value='';}};
}
function createEditorExit(doc,win,workspace){
 let ghost=null;
 function cancel(){if(!ghost)return;const old=ghost;ghost=null;win.clearTimeout(old.timer);old.animation?.cancel();old.node.remove();}
 function start(editor){cancel();if(editor.hidden||!editor.isConnected||win.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
  const rect=editor.getBoundingClientRect();if(!rect.width||!rect.height)return;
  const node=editor.cloneNode(true);node.removeAttribute('id');node.setAttribute('aria-hidden','true');node.setAttribute('inert','');node.classList.add('shell-editor-exit');
  for(const n of node.querySelectorAll('[id]'))n.removeAttribute('id');for(const n of node.querySelectorAll('input,textarea,select,button')){n.disabled=true;n.tabIndex=-1;}
  const from=editor.querySelector('textarea'),to=node.querySelector('textarea');if(from&&to)to.value=from.value;
  Object.assign(node.style,{position:'fixed',left:rect.left+'px',top:rect.top+'px',bottom:'auto',right:'auto',width:rect.width+'px',height:rect.height+'px',margin:'0',transform:'none',animation:'none',pointerEvents:'none'});
  workspace.append(node);const value=ghost={node,animation:null,timer:null};
  value.animation=node.animate?.([{opacity:1,transform:'translateY(0)'},{opacity:0,transform:'translateY(6px)'}],{duration:140,easing:'ease-in',fill:'forwards'});
  if(value.animation)value.animation.onfinish=()=>{if(ghost===value)cancel();};value.timer=win.setTimeout(()=>{if(ghost===value)cancel();},180);
 }
 return{start,cancel};
}
function createEditorEnter(win){
 let animation=null;
 const cancel=()=>{animation?.cancel();animation=null;};
 return{cancel,start(editor){cancel();if(editor.hidden||!editor.isConnected||win.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
  const value=animation=editor.animate?.([{opacity:0},{opacity:1}],{duration:140,easing:'ease-out'});
  if(value)value.onfinish=()=>{if(animation===value)animation=null;};
 }};
}
function createButtonHints(doc,win,workspace,controlMount){
 const hint=doc.createElement('div');hint.className='shell-button-tooltip';hint.id='motionote-button-hint';hint.setAttribute('role','tooltip');hint.hidden=true;(controlMount||workspace).append(hint);
 const listeners=[],converted=[],on=(n,t,f)=>{n.addEventListener(t,f);listeners.push(()=>n.removeEventListener(t,f));};let owner=null,timer=null,previous=null;
 function convert(n,remember=false){const title=n.getAttribute('title');if(title){if(remember)converted.push([n,title]);n.dataset.tooltip=title;n.removeAttribute('title');}return n.dataset.tooltip;}
 for(const n of workspace.querySelectorAll('button[title]'))convert(n,true);
 function hide(){win.clearTimeout(timer);timer=null;hint.hidden=true;if(owner){if(previous===null)owner.removeAttribute('aria-describedby');else owner.setAttribute('aria-describedby',previous);}owner=null;previous=null;}
 function show(n){if(!n||n.disabled)return;if(controlMount&&!workspace.contains(n)&&!controlMount.contains(n)&&!n.closest('.fm-list-head'))return;if(n===owner)return;hide();const text=convert(n);if(!text)return;owner=n;previous=n.getAttribute('aria-describedby');
  timer=win.setTimeout(()=>{timer=null;if(owner!==n||!n.isConnected||n.disabled)return hide();const r=n.getBoundingClientRect();if(!r.width||!r.height)return hide();hint.textContent=n.dataset.tooltip;hint.hidden=false;
   const width=hint.offsetWidth,height=hint.offsetHeight,side=r.right+8+width<=win.innerWidth-8,left=side?r.right+8:r.left-width-8;
   const marker=n.classList?.contains?.('comment-marker'),offset=parseFloat(n.style.getPropertyValue?.('--marker-x')),anchor=r.left+(Number.isFinite(offset)?offset:r.width/2);
   hint.style.left=Math.max(8,Math.min(win.innerWidth-width-8,marker?anchor-width/2:left))+'px';hint.style.top=Math.max(8,Math.min(win.innerHeight-height-8,marker?r.top-height-12:r.top+(r.height-height)/2))+'px';n.setAttribute('aria-describedby',[previous,hint.id].filter(Boolean).join(' '));
  },400);
 }
 for(const area of [controlMount ? doc : workspace]){
  on(area,'pointerover',e=>show(e.target.closest?.('button')));on(area,'pointerout',e=>{if(owner&&!owner.contains(e.relatedTarget))hide();});
  on(area,'focusin',e=>{const n=e.target.closest?.('button');if(n?.matches(':focus-visible'))show(n);});on(area,'focusout',hide);on(area,'pointerdown',hide);
 }
 on(win,'resize',hide);on(win,'blur',hide);on(win,'keydown',e=>{if(e.key==='Escape')hide();});
 return{destroy(){hide();listeners.forEach(f=>f());hint.remove();for(const[n,title]of converted)if(n.isConnected&&!n.hasAttribute('title'))n.setAttribute('title',title);}};
}
function createRecordOverlay(doc,objects,width,height,maskPrefix){
  const scale=Math.min(width,height);
  const node=(name,attrs={})=>{const n=doc.createElementNS('http://www.w3.org/2000/svg',name);for(const [k,v]of Object.entries(attrs))n.setAttribute(k,v);return n;};
  const svg=node('svg',{viewBox:'0 0 '+width+' '+height,'aria-hidden':'true'});svg.classList.add('shell-thumb-drawing');
  for(const o of objects){const key=o.id;
        const g = node('g', { 'data-object-id': o.id, fill: 'none', stroke: o.color, 'stroke-width': o.width * scale, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'none' });
        const x = o.a?.x * width, y = o.a?.y * height, x2 = o.b?.x * width, y2 = o.b?.y * height;
        if (o.kind === 'pen') {
          if (o.points.length === 1) g.appendChild(node('circle', { cx: o.points[0].x * width, cy: o.points[0].y * height, r: o.width * scale / 2, fill: o.color }));
          else g.appendChild(node('polyline', { points: o.points.map(p => p.x * width + ',' + p.y * height).join(' ') }));
        }
        if (o.kind === 'rect') g.appendChild(node('rect', { x: Math.min(x, x2), y: Math.min(y, y2), width: Math.max(1, Math.abs(x2 - x)), height: Math.max(1, Math.abs(y2 - y)) }));
        if (o.kind === 'ellipse') g.appendChild(node('ellipse', { cx: (x + x2) / 2, cy: (y + y2) / 2, rx: Math.max(1, Math.abs(x2 - x) / 2), ry: Math.max(1, Math.abs(y2 - y) / 2) }));
        if (o.kind === 'arrow') {
          const angle = Math.atan2(y2 - y, x2 - x), size = Math.max(12, o.width * scale * 5);
          g.appendChild(node('line', { x1: x, y1: y, x2, y2 }));
          g.appendChild(node('polyline', { points: [[x2 - Math.cos(angle - .45) * size, y2 - Math.sin(angle - .45) * size], [x2, y2], [x2 - Math.cos(angle + .45) * size, y2 - Math.sin(angle + .45) * size]].map(p => p.join(',')).join(' ') }));
        }
        if (o.kind === 'text') {
          const text = node('text', { x, y, fill: o.color, stroke: 'none', 'font-size': o.size * scale, 'font-family': 'Segoe UI, Microsoft YaHei UI, sans-serif', 'dominant-baseline': 'hanging' });
          o.text.split('\n').forEach((line, i) => { const span = node('tspan', { x, dy: i ? o.size * scale * 1.25 : 0 }); span.textContent = line || ' '; text.appendChild(span); }); g.appendChild(text);
        }
        if (o.erasures?.length) {
          const maskId = maskPrefix + key, defs = node('defs'), mask = node('mask', { id: maskId, maskUnits: 'userSpaceOnUse', maskContentUnits: 'userSpaceOnUse', x: 0, y: 0, width, height, 'mask-type': 'luminance' });
          mask.appendChild(node('rect', { x: 0, y: 0, width, height, fill: 'white', stroke: 'none' }));
          for (const cut of o.erasures) {
            const attrs = { fill: 'none', stroke: 'black', 'stroke-width': cut.width * scale, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
            mask.appendChild(cut.points.length === 1 ? node('circle', { cx: cut.points[0].x * width, cy: cut.points[0].y * height, r: cut.width * scale / 2, fill: 'black', stroke: 'none' })
              : node('polyline', { ...attrs, points: cut.points.map(p => p.x * width + ',' + p.y * height).join(' ') }));
          }
          defs.appendChild(mask); g.appendChild(defs); g.setAttribute('mask', 'url(#' + maskId + ')');
        }

    svg.append(g);
  }
  return svg;
}
// Both players use the same geometry and hit targets. Each host supplies its own frame image and actions.
function createRecordCard(make,preview){
 const card=make('div','fm-record-item'),picture=make('div','fm-record-picture');
 const label=make('span','fm-record-label'),button=make('button','fm-record fm-record-hit');
 const actions=make('div','shell-record-actions fm-record-actions'),deleteMount=make('div','fm-record-delete');
 button.type='button';
 picture.append(preview,deleteMount);
 card.append(picture,label,button,actions);
 return{card,picture,label,button,actions,deleteMount};
}
function mountStandaloneRail({dock,mount,category,selection,switcher}){
  dock.classList.add('fm-shared-dock');
  dock.insertBefore(category,selection);
  dock.append(switcher);
  mount.append(dock);
}
function createLoadDecision(doc, workspace, getState, getSession) {
 const panel=doc.createElement('aside'), title=doc.createElement('strong');
 const body=doc.createElement('p'), actions=doc.createElement('div');
 panel.className='shell-load-decision'; actions.className='shell-decision-actions';
 panel.setAttribute('aria-live','polite'); panel.hidden=true; panel.append(title,body,actions); workspace.append(panel);
 let currentId=null;
 function update(state) {
  const decision=state.decision;
  workspace.dataset.decision=String(!!decision); panel.hidden=!decision;
  if(!decision){currentId=null;return;}
  if(currentId===decision.id)return;
  currentId=decision.id;
  const compact=decision.kind==='large-proxy'&&!!decision.estimate;
  panel.dataset.compact=String(compact);
  title.textContent=compact?decision.estimate:decision.title;
  body.hidden=compact; body.textContent=compact?'':decision.body;
  actions.replaceChildren();
  for(const choice of decision.choices){
   const button=doc.createElement('button');
   button.className='shell-settings-action'; button.type='button';
   button.textContent=compact?(choice.value==='generate'?'继续生成':'播放原片'):choice.label;
   button.onclick=()=>{
    if(getState().decision?.id!==decision.id)return;
    const switchBackend=decision.kind==='jpeg-long'&&choice.value==='proxy'||decision.kind==='decoder-routing'&&choice.value==='jpeg';
    if(!switchBackend){getSession().answerDecision(decision.id,choice.value);return;}
    for(const row of actions.children)row.disabled=true;
    getSession().setPlaybackSettings({ramMiB:getState().memorySettings.ramMiB,playbackBackend:choice.value}).catch(error=>{
     if(getState().decision?.id!==decision.id)return;
     body.textContent='切换未完成：'+String(error?.message||error);
     for(const row of actions.children)row.disabled=false;
    });
   };
   actions.append(button);
  }
 }
 return {panel,update};
}
function createShell({document:doc,window:win,getState,getSession,getRange,annotate,clip,exitDrawing,confirmClear,cancelClear,confirmComment,finishExit,hostAction=()=>{},externalRecords,standalone}){
 const workspace=doc.querySelector?.('.workspace');if(!workspace||!root.EVAIcons)return{update(){},destroy(){},records(){}};
 const $=id=>doc.getElementById(id),listeners=[],on=(el,type,fn,opts)=>{el.addEventListener(type,fn,opts);listeners.push(()=>el.removeEventListener(type,fn,opts));};
 const make=(tag,cls,text)=>{const n=doc.createElement(tag);n.className=cls;if(text)n.textContent=text;return n;};
 const button=(name,label,fn)=>{const b=make('button','shell-icon');b.type='button';b.innerHTML=root.EVAIcons.svg(name);b.setAttribute('aria-label',label);b.dataset.tooltip=label;b.onclick=fn;return b;};
 const {panel:decision, update:updateDecision}=createLoadDecision(doc,workspace,getState,getSession);
 const unsupported=make('section','shell-unsupported'),unsupportedTitle=make('h1','','暂时无法打开这个视频'),unsupportedFormats=make('p','','当前插件仅支持 MP4、M4V、MOV、MKV、WebM 格式。'),unsupportedAction=make('p','','请在 Eagle 中选择这些格式的视频，再点击下方按钮。'),unsupportedRetry=make('button','shell-settings-action','读取选中视频');
 unsupported.hidden=true;unsupported.setAttribute('role','status');unsupported.append(unsupportedTitle,unsupportedFormats,unsupportedAction,unsupportedRetry);workspace.append(unsupported);on(unsupportedRetry,'click',()=>$('retry').click());
 const gesture=$('screenGestureRing');if(gesture){for(const [i,d]of ['up','right','down','left'].entries()){const n=gesture.querySelector('.gesture-'+d);if(n){const points=[],angle=i*Math.PI/2-Math.PI/2;for(const [r,reverse]of [[56,false],[18,true]])for(let step=0;step<=16;step++){const a=angle-Math.PI/4+.025+(Math.PI/2-.05)*(reverse?16-step:step)/16;points.push((56+r*Math.cos(a))+'px '+(56+r*Math.sin(a))+'px');}n.style.clipPath='polygon('+points.join(',')+')';n.innerHTML=root.EVAIcons.svg('arrow')+'<small>'+['加速','前进','减速','后退'][i]+'</small>';}}}
 workspace.dataset.graphite='true';const header=make('header','shell-header'),title=make('span','shell-title');
 header.append(title);const windows=make('div','shell-windows');
 for(const [id,label]of[['minimize','最小化'],['fullscreen','全屏 / 退出全屏（F11）'],['close','关闭']])windows.append(button(id,label,()=>hostAction(id)));header.append(windows);
 const headerEdge=make('div','shell-header-edge');let headerTimer=null;
 if(standalone){header.classList.add('fm-shared-header','fm-standalone-header');standalone.mount.append(header);}
 else{workspace.prepend(header);workspace.append(headerEdge);}
 const headerState=standalone?.mount||workspace;
 const full=()=>doc.documentElement.dataset.evaFullscreen==='true'||!!doc.fullscreenElement;
 const revealHeader=()=>{clearTimeout(headerTimer);headerState.dataset.headerOpen='true';};
 const hideHeader=()=>{clearTimeout(headerTimer);if(full()&&!headerDrag?.active)headerTimer=setTimeout(()=>{if(!(header.contains(doc.activeElement)&&doc.activeElement?.matches?.(':focus-visible')))headerState.dataset.headerOpen='false';},650);};
 const fullscreenChanged=()=>{workspace.dataset.fullscreen=headerState.dataset.fullscreen=String(full());headerState.dataset.headerOpen=String(!!standalone||!full());};
 on(win,'eva-fullscreen-change',fullscreenChanged);on(doc,'fullscreenchange',fullscreenChanged);
 if(!standalone){on(headerEdge,'pointerenter',revealHeader);on(header,'pointerenter',revealHeader);on(header,'pointerleave',hideHeader);on(header,'focusin',revealHeader);on(header,'focusout',hideHeader);}
 fullscreenChanged();
 let headerDrag=null;
 const dragPoint=e=>({x:e.screenX,y:e.screenY});
 on(header,'pointerdown',e=>{const fullscreen=full();if(e.button!==0||e.target.closest('button')||standalone&&!fullscreen)return;headerDrag={id:e.pointerId,x:e.clientX,y:e.clientY,ratio:e.clientX/win.innerWidth,fullscreen,active:false,restoring:false,moveFrame:null};try{header.setPointerCapture?.(e.pointerId);}catch(_){}e.preventDefault();});
 on(win,'pointermove',e=>{const d=headerDrag;if(!d||d.id!==e.pointerId)return;
  if(e.buttons===0){endHeaderDrag();return;}
  if(!d.active&&Math.hypot(e.clientX-d.x,e.clientY-d.y)>6){d.active=true;d.restoring=true;headerState.dataset.windowDragging='true';revealHeader();
   Promise.resolve(hostAction('window-drag-start',{...dragPoint(e),ratio:d.ratio,offsetY:d.y,fullscreen:d.fullscreen})).finally(()=>{
    d.restoring=false;if(headerDrag!==d)return;
    if(!standalone&&doc.hasFocus?.()===false){endHeaderDrag();return;}
    try{header.setPointerCapture?.(d.id);}catch(_){endHeaderDrag();}
   }).catch(()=>{endHeaderDrag();});
  }else if(d.active){
   if(!standalone){hostAction('window-drag-move',dragPoint(e));return;}
   d.latest=dragPoint(e);
   if(d.moveFrame===null)d.moveFrame=win.requestAnimationFrame(()=>{d.moveFrame=null;if(headerDrag===d)hostAction('window-drag-move',d.latest);});
  }});
 const endHeaderDrag=e=>{const d=headerDrag;if(!d||e?.pointerId!==undefined&&e.pointerId!==d.id)return;headerDrag=null;if(d.moveFrame!==null)win.cancelAnimationFrame(d.moveFrame);if(d.active)hostAction('window-drag-end',e?.type==='pointerup'?dragPoint(e):null);delete headerState.dataset.windowDragging;try{if(header.hasPointerCapture?.(d.id))header.releasePointerCapture(d.id);}catch(_){} };
 const interruptedDrag=e=>{if(!headerDrag?.restoring)endHeaderDrag(e);};
 on(win,'pointerup',endHeaderDrag);on(win,'pointercancel',endHeaderDrag);on(header,'lostpointercapture',interruptedDrag);on(win,'blur',interruptedDrag);
 on(header,'dblclick',e=>{if(!e.target.closest('button'))hostAction(full()?'windowed':'maximize');});
 const toastState=new Map();
 let activeAnnotation=null;
 function fadeOthers(id){
  for(const [other,v] of toastState)if(other!==id&&!v.persistent){
   clearTimeout(v.timer);$(other).setAttribute('data-faded','true');
  }
  if(id!=='annotation'&&activeAnnotation!==null){expiredAnnotation=activeAnnotation;updateAnnotationNotice(getState());}
  const proxy=$('proxyState');
  if(id!=='proxyState'&&proxy?.getAttribute('data-persistent')==='false')proxy.setAttribute('data-faded','true');
 }
 const data=(node,key,value)=>{const next=String(value);if(node.dataset[key]!==next)node.dataset[key]=next;};
 function updateToasts(){
  for(const id of ['memoryStatus','cacheClearStatus']){
   const node=$(id);if(!node)continue;
   const text=node.textContent||'',persistent=node.getAttribute('data-persistent')==='true';
   const key=[text,node.getAttribute('data-notice-revision'),persistent].join(':');
   const previous=toastState.get(id);if(previous?.key===key)continue;
   clearTimeout(previous?.timer);node.removeAttribute('data-faded');
   const notice={key,persistent,timer:null};toastState.set(id,notice);
   if(text&&!persistent){fadeOthers(id);notice.timer=setTimeout(()=>node.setAttribute('data-faded','true'),2200);}
  }
 }
 const strip=root.EVATimelineStrip?.create({document:doc,window:win,getSession,getState,getRange});
 const pane=doc.querySelector('.player-pane'),edge=make('div','shell-edge'),dock=make('nav','shell-dock');dock.setAttribute('aria-label','观察工具');
 const records=make('aside','shell-records'),heading=make('div','shell-panel-heading'),emptyRecords=make('p','shell-record-empty'),list=make('div','shell-record-list');
 records.hidden=true;
 records.setAttribute('aria-label','视频记录');heading.append(button('close','关闭记录',()=>toggleRecords(true)));records.append(heading,emptyRecords,list);workspace.append(edge,dock,records);
 const restore=[];const remember=n=>{if(n&&!restore.some(v=>v.n===n))restore.push({n,parent:n.parentNode,next:n.nextSibling});return n;};
 const settingsSource=doc.querySelector('.memory-settings'),settings=make('section','memory-settings shell-settings');while(settingsSource.firstChild)settings.append(settingsSource.firstChild);settings.hidden=true;
 settings.setAttribute('aria-label','设置');(standalone?.mount||workspace).append(settings);
 const settingsView=root.EVASettingsView.create({document:doc,window:win,workspace,settings,extension:standalone});
 const toolPanel=remember($('drawingPanel'));workspace.append(toolPanel);
 const alerts=make('div','shell-alerts');for(const id of ['error','retry','commentStatus','drawingStatus','memoryStatus','cacheClearStatus'])alerts.append(remember($(id)));workspace.append(alerts);
 for(const id of ['proxyState','loopHelp']){
  const status=$(id);if(status?.parentNode)alerts.append(remember(status));
 }
 const annotationNotice=make('p','shell-annotation-notice');annotationNotice.setAttribute('role','status');annotationNotice.hidden=true;
 alerts.append(annotationNotice);data(workspace,'annotationFeedback',true);
 let annotationKey=null,annotationTimer=null,expiredAnnotation=null;
 function updateAnnotationNotice(s){
  const draft=s.drawings?.draft||s.comments?.draft;
  const commentResult=s.comments?.completion,result=commentResult||s.drawings?.completion;
  const resultKey=result?s.epoch+':'+(commentResult?'comment:':'drawing:')+result.id:null;
  const showResult=result&&resultKey!==expiredAnnotation;
  const error=s.comments?.syncMessage||s.drawings?.message&&s.drawings.message!=='圈画与文字已保存。'&&s.drawings.message;
  const progress=draft?.status==='pausing'&&draft.kind!=='delete';
  const text=progress?draft.message:draft?'':showResult?result.text:error||'';
  const key=[s.epoch,progress?'pause:'+draft.id:showResult&&!draft?resultKey:'',text].join(':');
  const completed=!!(showResult&&!draft&&!result.persistent);
  data(annotationNotice,'deletionResult',completed);
  if(key===annotationKey)return;
  annotationKey=key;activeAnnotation=completed?resultKey:null;clearTimeout(annotationTimer);delete annotationNotice.dataset.faded;annotationNotice.hidden=true;annotationNotice.textContent='';
  if(!text)return;
  if(progress){annotationTimer=setTimeout(()=>{annotationNotice.textContent=text;annotationNotice.hidden=false;},300);return;}
  annotationNotice.textContent=text;annotationNotice.hidden=false;
  if(completed){fadeOthers('annotation');annotationTimer=setTimeout(()=>{
   annotationNotice.dataset.faded='true';
   annotationTimer=setTimeout(()=>{expiredAnnotation=resultKey;updateAnnotationNotice(getState());},200);
  },2000);}
 }
 let recordsOpen=false,settingsOpen=false,hover=false,hideTimer=null,epoch=null,settingsSourceKey=null,listRef=null,loopKey=null,draftId=null,groups=[],selected=null,thumbBusy=false,version=0,disposed=false,recordRenderKey='';
 let allRecordTimes=[],recordPrioritySession=null,recordPriorityEpoch=null,recordPriorityKey=null,recordPriorityReady=false,listSourceKey=null;
 let recordSeek=null,recordIntent=0;
 const sourceKey=s=>[s.source?.libraryId,s.source?.id,s.source?.sha256,s.source?.name].join(':');
 const recordsReady=s=>!!s.playback&&['paused','playing','seeking'].includes(s.state);
 const live=new Map(),parked=new Map();const set=(n,k,v)=>{if(n[k]!==v)n[k]=v;};const buttons={};
 const reveal=()=>{clearTimeout(hideTimer);hideTimer=null;data(dock,'open',true);};
 const keepDockOpen=()=>hover||recordsOpen||settingsOpen||getState().drawings?.draft||getState().comments?.draft||
  (standalone?(!standalone.isPlayerActive()||externalRecords?.visible()||dock.contains(doc.activeElement)&&doc.activeElement.matches(':focus-visible')):dock.contains(doc.activeElement));
 const hide=()=>{if(hideTimer!==null||dock.dataset.open==='false'||keepDockOpen())return;hideTimer=setTimeout(()=>{hideTimer=null;if(!keepDockOpen())data(dock,'open',false);},650);};
 for(const [id,label,fn]of[['note','标注（N）',()=>{if(settingsOpen)toggleSettings(false);return getState().drawings?.draft?exitDrawing():annotate();}],['selection','片段（R）',()=>{if(settingsOpen)toggleSettings(false);clip();}],['records','记录（B）',()=>toggleRecords()],['settings','设置（O）',()=>toggleSettings(!settingsOpen)]]){buttons[id]=button(id,label,fn);dock.append(buttons[id]);}
 if(standalone){
   const category=button('category','分类',standalone.category);
   mountStandaloneRail({dock,mount:standalone.mount,category,
     selection:buttons.selection,switcher:button('gallery','切换主界面与播放器',standalone.switchView)});
   on(dock,'dragover',standalone.categoryDrop);
   on(win,'framilo-view-change',()=>{reveal();hide();});
   on(win,'framilo-records-change',event=>{
     if(standalone.isPlayerActive())startRecordMotion();
     data(workspace,'records',event.detail);
     if(event.detail)reveal();else hide();
   });
   on(edge,'pointerleave',hide);
 }
 on(win,'pointerdown',e=>{if(!settingsOpen||e.target.closest?.('dialog[open]')||settingsView.contains(e.target)||decision.contains(e.target)||dock.contains(e.target)||header.contains(e.target))return;toggleSettings(false);if(e.target.closest?.('.timeline-area'))return;e.preventDefault();e.stopImmediatePropagation();},true);
 on(edge,'pointerenter',reveal);on(dock,'pointerenter',()=>{hover=true;reveal();});on(dock,'pointerleave',()=>{hover=false;hide();});on(dock,'focusin',reveal);on(dock,'focusout',hide);
 function layout(){workspace.dataset.records=String(externalRecords ? externalRecords.visible() : recordsOpen);records.hidden=!!externalRecords||!recordsOpen;settings.hidden=!settingsOpen;buttons.records.setAttribute('aria-expanded',String(externalRecords ? externalRecords.visible() : recordsOpen));buttons.settings.setAttribute('aria-expanded',String(settingsOpen));settingsView.update();updateAnnotationNotice(getState());win.dispatchEvent(new Event('resize'));}
 function release(keep=false){recordIntent++;recordSeek=null;clearTimeout(thumbTimer);thumbTimer=null;version++;recordRenderKey='';recordMetrics=null;rowNodes.clear();for(const [key,entry]of live){if(keep&&entry.lease&&entry.canvas.width>1){parked.delete(key);parked.set(key,entry);}else{entry.lease?.release();entry.canvas.width=entry.canvas.height=1;}}live.clear();if(!keep){for(const e of parked.values())e.lease?.release();parked.clear();}while(parked.size>20){const key=parked.keys().next().value;parked.get(key).lease?.release();parked.delete(key);}list.replaceChildren();}
 let recordMotionTimer=null;function stopRecordMotion(){clearTimeout(recordMotionTimer);recordMotionTimer=null;delete workspace.dataset.recordMotion;}
 function startRecordMotion(){clearTimeout(recordMotionTimer);workspace.dataset.recordMotion='true';recordMotionTimer=setTimeout(stopRecordMotion,240);}
 function toggleRecords(fromCloseButton=false){
  const state=getState(),hasDraft=!!state.drawings?.draft||!!state.comments?.draft;
  if(externalRecords){if(!hasDraft)externalRecords.toggle();return;}
  if(hasDraft&&(!fromCloseButton||!recordsOpen||deletionDraft(state)))return;
  if(settingsOpen)toggleSettings(false);startRecordMotion();recordsOpen=!recordsOpen;
  if(recordsOpen){reveal();selectedInfo();}else{release(true);prioritizeRecords([]);}
  layout();hide();
 }
 function toggleSettings(open){if(open&&(getState().drawings?.draft||getState().comments?.draft||standalone?.onSettingsOpen?.()===false))return;settingsOpen=open;if(!open)settingsView.close();if(open){if(['paused','playing'].includes(getState().state))Promise.resolve(getSession()?.pause?.()).catch(()=>{});reveal();}layout();hide();}
 function groupItems(state){
  const map=new Map(),loop=state.playback?.transport?.loop;
  for(const row of state.comments?.items||[]){
   const frame=row.drawingFrameOrdinal??getSession()?.annotationFrame?.(row.time);
   if(loop?.enabled&&loop.valid&&(!Number.isSafeInteger(frame)||frame<loop.startOrdinal||frame>loop.endOrdinal))continue;
   const key=Number.isSafeInteger(frame)?'frame:'+frame:'time:'+row.time;
   if(!map.has(key))map.set(key,{key,time:row.time,frame,rows:[]});
   map.get(key).rows.push(row);
  }
  return [...map.values()];
 }
 function selectedInfo(){
  set(emptyRecords,'hidden',groups.length>0);
  set(emptyRecords,'textContent',getState().playback?.transport?.loop?.enabled?'当前片段暂无标注':'暂无标注');
 }
 function createCard(){
  const canvas=doc.createElement('canvas'),view=createRecordCard(make,canvas),hint=make('span','shell-thumb-hint','预览准备中');
  canvas.width=canvas.height=1;view.picture.append(hint);
  const entry={...view,canvas,hint,group:null,lease:null};
  entry.button.onclick=()=>{
   selected=entry.group.key;recordIntent++;
   for(const [key,item]of live)item.button.setAttribute('aria-pressed',String(key===selected));
   const seek=Promise.resolve(getSession()?.seekComment?.(entry.group.rows[0].id));
   recordSeek=seek;const done=()=>{if(recordSeek===seek)recordSeek=null;};seek.then(done,done);
  };
  return entry;
 }
 function updateCard(view,group){
  if(view.group===group)return;
  view.group=group;
  const frameLabel=Number.isSafeInteger(group.frame)?`第${group.frame+1}帧`:group.time.toFixed(3)+' 秒';
  const labels=group.rows.filter(row=>!row.localDrawing).map(row=>row.text?.trim()).filter(Boolean);
  const caption=labels.join('\n')||group.rows.find(row=>row.drawingText)?.drawingText||frameLabel;
  set(view.label,'textContent',caption);view.button.setAttribute('aria-label',caption);
  if(view.lease)drawOverlay(view);
  const actionKey=JSON.stringify(group.rows.map(row=>[row.id,row.text,row.drawingText,row.localDrawing]));
  if(view.actionKey===actionKey)return;
  view.actionKey=actionKey;view.actions.replaceChildren();
  for(const row of group.rows){
   const context=group.rows.length>1?'：'+(row.text||row.drawingText||frameLabel):'';
   const edit=button('note','编辑这条标注'+context,()=>recordAction('edit',row.id));
   const del=button('close',(row.localDrawing?'清除圈画':'删除这条文字')+context,()=>recordAction('delete',row.id,group.key,del));
   view.actions.append(edit,del);
  }
 }
 function prioritizeRecords(visible){const session=getSession(),state=getState();if(listRef!==state.comments?.items||listSourceKey!==sourceKey(state))return;
  // Comments/SHA can arrive before Session can consume priorities. Do not
  // memo that ignored delivery; replay once the accurate player is ready.
  if(!recordsReady(state)){recordPrioritySession=session;recordPriorityEpoch=state.epoch;recordPriorityReady=false;recordPriorityKey=null;return;}
  const key=sourceKey(state)+'|'+allRecordTimes.join(',')+'|'+[...new Set(visible)].sort((a,b)=>a-b).join(',');if(recordPriorityReady&&session===recordPrioritySession&&state.epoch===recordPriorityEpoch&&key===recordPriorityKey)return;recordPrioritySession=session;recordPriorityEpoch=state.epoch;recordPriorityKey=key;recordPriorityReady=true;try{Promise.resolve(session?.prioritizeRecords?.({all:allRecordTimes.slice(),visible:[...new Set(visible)].sort((a,b)=>a-b)})).catch(()=>{});}catch(_){/* Preparation failure must not block viewing. */}}
 // Unseen rows start at one line. Measure wrapped captions as nearby frames enter the viewport.
 let recordMetrics=null;
 const rowNodes=new Map();
 function rowAt(offsets,y){
  let low=0,high=offsets.length-1;
  while(low<high){const mid=Math.floor((low+high+1)/2);if(offsets[mid]<=y)low=mid;else high=mid-1;}
  return Math.min(low,Math.max(0,offsets.length-2));
 }
 function recordViewport(requestedScroll=list.scrollTop||0){
  const columns=records.clientWidth>=420?2:1;
  const width=Math.max(1,((list.clientWidth||records.clientWidth||280)-(columns===2?34:32))/columns);
  const aspect=$('picture').width/$('picture').height||16/9,rows=Math.ceil(groups.length/columns);
  let scroll=requestedScroll;
  if(!recordMetrics||recordMetrics.width!==width||recordMetrics.columns!==columns||recordMetrics.aspect!==aspect){
   const previous=recordMetrics,estimate=width/aspect+28+12;
   const offsets=Array.from({length:rows+1},(_,i)=>i*estimate);
   recordMetrics={width,columns,aspect,offsets,heights:Array(rows).fill(estimate)};
   if(previous&&rows){
    const oldRow=rowAt(previous.offsets,scroll),fraction=(scroll-previous.offsets[oldRow])/(previous.heights[oldRow]||1);
    const row=Math.min(rows-1,Math.floor(oldRow*previous.columns/columns));
    scroll=offsets[row]+Math.min(1,Math.max(0,fraction))*estimate;
   }
  }
  const {offsets}=recordMetrics,viewport=list.clientHeight||300;
  scroll=Math.max(0,Math.min(scroll,offsets[rows]-viewport));
  const firstVisible=rowAt(offsets,scroll),lastVisible=rowAt(offsets,scroll+viewport-.01);
  return {columns,rows,scroll,firstVisible,first:Math.max(0,firstVisible-1),end:Math.min(rows,lastVisible+2),
   visible:groups.slice(firstVisible*columns,(lastVisible+1)*columns).map(group=>group.time)};
 }
 function renderRecords(requestedScroll){
  if(externalRecords)return;
  if(!recordsOpen){prioritizeRecords([]);return;}
  const {columns,rows,scroll,firstVisible,first,end,visible}=recordViewport(requestedScroll);
  data(list,'columns',columns);prioritizeRecords(visible);
  const ordered=Array.from({length:end-first},(_,i)=>first+i);
  if(recordDelete?.key){
   const index=groups.findIndex(group=>group.key===recordDelete.key);
   if(index>=0){const row=Math.floor(index/columns);if(row<first)ordered.unshift(row);else if(row>=end)ordered.push(row);}
  }
  const metrics=recordMetrics,rk=[version,metrics.width,metrics.aspect,columns,...ordered].join(':');
  if(rk===recordRenderKey)return;
  recordRenderKey=rk;
  const wanted=new Set(),keepRows=new Set(ordered),nodes=[],gaps=[];
  const state=getState(),blocked=!!state.drawings?.draft||!!state.comments?.draft;
  let previousEnd=0;
  function gap(start,end){
   if(start>=end)return;
   const node=make('div','shell-record-spacer');
   nodes.push(node);gaps.push({node,start,end});
  }
  for(const row of ordered){
   gap(previousEnd,row);previousEnd=row+1;
   const element=rowNodes.get(row)||make('div','shell-record-row');
   rowNodes.set(row,element);nodes.push(element);
   const cards=groups.slice(row*columns,(row+1)*columns).map(group=>{
    const entry=live.get(group.key)||parked.get(group.key)||createCard();
    parked.delete(group.key);live.set(group.key,entry);wanted.add(group.key);
    updateCard(entry,group);
    entry.picture.style.aspectRatio=String(metrics.aspect);
    entry.button.setAttribute('aria-pressed',String(selected===group.key));
    for(const control of [entry.button,...entry.actions.children])set(control,'disabled',blocked);
    return entry.card;
   });
   if(cards.length!==element.children.length||cards.some((card,i)=>card!==element.children[i]))element.replaceChildren(...cards);
  }
  gap(previousEnd,rows);
  for(const [key,e] of live)if(!wanted.has(key)){e.lease?.release();e.canvas.width=e.canvas.height=1;live.delete(key);}
  while(parked.size&&parked.size+live.size>10){const key=parked.keys().next().value;parked.get(key).lease?.release();parked.delete(key);}
  for(const row of rowNodes.keys())if(!keepRows.has(row))rowNodes.delete(row);
  // Keep focused controls attached when a neighbouring row is recycled.
  const keptNodes=new Set(nodes);
  for(const child of [...list.children])if(!keptNodes.has(child))child.remove();
  nodes.forEach((node,i)=>{if(list.children[i]!==node)list.insertBefore(node,list.children[i]||null);});
  const {heights,offsets}=metrics,withinRow=scroll-offsets[firstVisible];
  let changed=rows;
  for(const row of ordered){
   const height=rowNodes.get(row).getBoundingClientRect().height;
   if(height>0&&Math.abs(height-heights[row])>.01){heights[row]=height;changed=Math.min(changed,row);}
  }
  for(let i=changed;i<rows;i++)offsets[i+1]=offsets[i]+heights[i];
  for(const {node,start,end} of gaps)node.style.height=(offsets[end]-offsets[start])+'px';
  list.scrollTop=offsets[firstVisible]+Math.min(withinRow,heights[firstVisible]||0);
  if(recordDelete?.key&&deletionDraft(state))updateDeletion(state);
  if(changed<rows)renderRecords(list.scrollTop);
  scheduleThumbnails();
 }
 let scrollTimer;on(list,'scroll',()=>{if(recordsOpen)prioritizeRecords(recordViewport().visible);clearTimeout(scrollTimer);scrollTimer=setTimeout(renderRecords,80);});
 async function thumbnails(){if(disposed||!recordsOpen||thumbBusy)return;const task=[...live.values()].find(n=>!n.lease&&(!n.nextTry||Date.now()>=n.nextTry));if(!task){scheduleThumbnails();return;}const token=version;thumbBusy=true;
  try{const lease=await getSession()?.renderThumbnail?.(task.group.time,task.canvas);if(disposed||token!==version||live.get(task.group.key)!==task){lease?.release();return;}if(lease){task.lease=lease;task.hint.hidden=true;drawOverlay(task);}else task.nextTry=Date.now()+1000;}
  catch(_){task.nextTry=Date.now()+1000;/* Retry without a per-frame failure loop. */}
  finally{thumbBusy=false;scheduleThumbnails();}
 }
 function drawOverlay(entry){
  const ids=new Set(entry.group.rows.map(row=>row.drawingId));
  const records=getState().drawings?.records||[];
  const objects=records.filter(note=>ids.has(note.id)||Number.isSafeInteger(entry.group.frame)&&note.frameOrdinal===entry.group.frame).flatMap(note=>note.objects);
  if(entry.overlayObjects?.length===objects.length&&objects.every((object,i)=>object===entry.overlayObjects[i]))return;
  entry.overlayObjects=objects;entry.overlay?.remove();entry.overlay=null;
  if(!objects.length)return;
  const width=$('picture').width,height=$('picture').height,maskPrefix='thumbnail-'+version+'-'+entry.group.key+'-';
  entry.overlay=createRecordOverlay(doc,objects,width,height,maskPrefix);entry.picture.append(entry.overlay);
 }
 const grip=make('div','shell-record-grip');grip.setAttribute('role','separator');grip.setAttribute('aria-label','调整记录栏宽度');grip.setAttribute('aria-orientation','vertical');grip.tabIndex=0;records.append(grip);
 let resizing=null,resizeFrame=null,pendingWidth=null,windowWidth=win.innerWidth,windowHeight=win.innerHeight;
 const recordMax=()=>Math.max(160,Math.min(560,win.innerWidth-160));
 const resizeTo=value=>{const width=Math.round(Math.max(160,Math.min(recordMax(),value)));if(workspace.style.getPropertyValue?.('--record-width')===width+'px')return;workspace.style.setProperty('--record-width',width+'px');grip.setAttribute('aria-valuenow',String(width));};
 const flushResize=()=>{resizeFrame=null;if(pendingWidth!==null){resizeTo(pendingWidth);pendingWidth=null;}renderRecords();win.dispatchEvent(new Event('resize'));};
 const queueResize=value=>{pendingWidth=value;if(resizeFrame===null)resizeFrame=win.requestAnimationFrame(flushResize);};
 on(grip,'pointerdown',e=>{if(e.button!==0)return;e.preventDefault();resizing=e.pointerId;workspace.dataset.recordResizing='true';grip.setPointerCapture?.(e.pointerId);});on(grip,'pointermove',e=>{if(resizing===e.pointerId)queueResize(win.innerWidth-e.clientX);});const endResize=()=>{if(resizeFrame!==null){win.cancelAnimationFrame(resizeFrame);flushResize();}resizing=null;delete workspace.dataset.recordResizing;};on(grip,'pointerup',endResize);on(win,'resize',()=>{if(windowWidth!==win.innerWidth||windowHeight!==win.innerHeight){stopRecordMotion();windowWidth=win.innerWidth;windowHeight=win.innerHeight;}if(records.clientWidth>recordMax())resizeTo(recordMax());renderRecords();});on(grip,'pointercancel',endResize);on(grip,'lostpointercapture',endResize);on(grip,'keydown',e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();queueResize(records.clientWidth+(e.key==='ArrowLeft'?16:-16));}});
 let thumbTimer=null;
 function scheduleThumbnails(){if(thumbTimer!==null||disposed||!recordsOpen||doc.hidden||thumbBusy||![...live.values()].some(n=>!n.lease))return;const waiting=[...live.values()].filter(n=>!n.lease);const delay=Math.max(0,Math.min(...waiting.map(n=>(n.nextTry||0)-Date.now())));thumbTimer=setTimeout(()=>{thumbTimer=null;win.requestAnimationFrame(()=>thumbnails());},delay);}
 on(doc,'visibilitychange',()=>{if(doc.hidden){clearTimeout(thumbTimer);thumbTimer=null;}else scheduleThumbnails();});
 const editor=make('section','shell-editor'),editorHead=make('div','shell-editor-heading'),input=doc.createElement('textarea'),choice=doc.createElement('select'),message=make('p','shell-editor-message'),save=make('button','shell-check','核对保存结果');editor.hidden=true;input.maxLength=4096;input.rows=3;input.placeholder='记录这一帧的观察';input.setAttribute('aria-label','标注文字');choice.setAttribute('aria-label','选择同帧文字');editorHead.append(make('span','','标注'),button('close','退出标注',exitDrawing));editor.append(editorHead,choice,input,make('p','shell-editor-help','Enter / 画面右键保存 · Shift+Enter换行'),message,save);pane.append(editor);
 const inlineExit=remember($('drawingExit'));
 if(inlineExit){inlineExit.setAttribute('aria-label','未保存标注');editor.append(inlineExit);}
 const editorExit=createEditorExit(doc,win,workspace),editorEnter=createEditorEnter(win),buttonHints=createButtonHints(doc,win,workspace,standalone?.mount);
 let choicesKey='';const editorMessage=createEditorMessage(message,win),noteInput=createNoteInput(input,doc,value=>getSession()?.setDrawingNote?.(value),()=>$('drawingSave').click());on(choice,'change',()=>getSession()?.setDrawingNote?.('',choice.value));on(save,'click',()=>$('drawingSave').click());
 // Retire preedit before a save/exit button or the drawing context gesture
 // takes focus. Pending candidates are not committed note text.
 on(workspace,'pointerdown',e=>{if(e.defaultPrevented||!getState().drawings?.draft)return;const b=e.target?.closest?.('button'),editingExit=e.button===0&&(b===$('drawingSave')||b===$('drawingCancel')||b===buttons.note||b?.getAttribute('aria-label')==='退出标注'),drawingContext=e.button===2&&$('screen')?.contains(e.target)&&!e.target?.closest?.('input,textarea,select,[contenteditable]');if(editingExit||drawingContext)noteInput.finishComposition();},true);
 on(win,'keydown',e=>{if(e.code==='F11'){e.preventDefault();hostAction('fullscreen');}else if(e.key==='Escape'&&!e.defaultPrevented&&!getState().drawings?.draft&&!getState().comments?.draft){if(settingsOpen){toggleSettings(false);e.preventDefault();}else if(recordsOpen||externalRecords?.visible()&&(!standalone||standalone.isPlayerActive())){toggleRecords();e.preventDefault();}}});
 const deleteBox=make('section','shell-delete-confirm'),deleteText=make('p',''),deleteSave=make('button','','确认删除'),deleteCancel=make('button','','取消');
 const deleteButtons=make('div','shell-delete-buttons');deleteButtons.append(deleteSave,deleteCancel);
 deleteText.id='record-delete-message';deleteBox.tabIndex=-1;deleteBox.setAttribute('role','alertdialog');deleteBox.setAttribute('aria-modal','true');deleteBox.setAttribute('aria-label','确认标注操作');deleteBox.setAttribute('aria-describedby',deleteText.id);
 deleteBox.append(deleteText,deleteButtons);deleteBox.hidden=true;pane.append(deleteBox);
 let recordDelete;
 const drawingDeletion=s=>s.drawings?.draft?.kind==='delete'||s.drawings?.draft?.clearPending?s.drawings.draft:null;
 const deletionDraft=s=>drawingDeletion(s)||(s.comments?.draft?.kind==='delete'?s.comments.draft:null);
 const cancelDelete=()=>{
  const s=getState(),d=deletionDraft(s),session=getSession();
  if(!d||!['editing','failed','pausing','obsolete','choosing'].includes(d.status))return;
  if(d.clearPending){if(cancelClear)cancelClear();else session?.cancelDrawingClear?.();}
  else if(drawingDeletion(s))session?.cancelDrawing?.();
  else {
   session?.cancelComment?.();
   if(d.fromDrawing){finishExit?.(false);editor.querySelector('textarea')?.focus();}
  }
 };
 deleteCancel.onclick=cancelDelete;
 deleteSave.onclick=()=>{
  const drawing=drawingDeletion(getState());
  if(!drawing)confirmComment?.();
  else confirmClear?.(drawing.id);
 };
 const deletionPrompt=()=>!deleteBox.hidden&&deletionDraft(getState())?deleteBox:null;
 function updateDeletion(s){
  const draft=deletionDraft(s), wasHidden=deleteBox.hidden;data(workspace,'deleting',!!draft);set(deleteBox,'hidden',!draft);
  if(!draft){
   delete deleteBox.dataset.keyboardChoice;
   if(recordDelete?.shown){
    pane.append(deleteBox);
    const trigger=recordDelete.trigger;
    const hit=live.get(recordDelete.key)?.button||trigger?.closest?.('.fm-record-item')?.querySelector('.fm-record-hit');
    // Revealing the card's keyboard actions must precede focusing one of them.
    if(hit?.isConnected)hit.focus({preventScroll:true});
    if(trigger?.isConnected)trigger.focus({preventScroll:true});
    recordDelete=null;
   }
   return;
  }
  const target=recordDelete?.key?live.get(recordDelete.key)?.deleteMount:recordDelete?.target;
  const mount=target||editor,moved=deleteBox.parentNode!==mount;
  if(moved)mount.append(deleteBox);
  if(mount===editor)editor.hidden=false;
  if(recordDelete)recordDelete.shown=true;
  deleteText.textContent=draft.message||'确认删除这条标注？';
  deleteSave.textContent=draft.status==='unknown'?'核对删除结果':drawingDeletion(s)&&getSession()?.confirmDrawingClear?'确认清除':'确认删除';
  deleteSave.disabled=!['editing','failed','unknown'].includes(draft.status);
  deleteCancel.disabled=!['editing','failed','pausing','obsolete','choosing'].includes(draft.status);
  const focusLost=doc.activeElement===doc.body||doc.activeElement===doc.documentElement;
  if(wasHidden||moved||focusLost) (deleteCancel.disabled?(deleteSave.disabled?deleteBox:deleteSave):deleteCancel).focus({preventScroll:true});
 }
 async function recordAction(kind,id,target,trigger,drawing){
  // A click on the thumbnail can still be seeking when its action is activated.
  const ticket=++recordIntent;
  if(recordSeek){
   const session=getSession(),origin=getState();
   const result=await recordSeek.catch(()=>({status:'failed'}));
   if(ticket!==recordIntent||disposed||!recordsOpen||getSession()!==session||getState().epoch!==origin.epoch||
      sourceKey(getState())!==sourceKey(origin)||['failed','ignored','superseded','closed'].includes(result?.status))return;
  }
  const items=getState().comments?.items||[];
  const row=items.find(item=>item.id===id||item.drawingId===id)||drawing&&items.find(item=>item.localDrawing&&
   (drawing.id?item.drawingId===drawing.id:Number.isSafeInteger(drawing.ordinal)?item.drawingFrameOrdinal===drawing.ordinal:item.time===drawing.time));
  if(!row)return;
  if(kind==='edit')return annotate(row.id);
  const request=target?{key:typeof target==='string'?target:null,target,trigger,shown:false}:null;
  recordDelete=request;
  try{
   if(row.localDrawing)return await annotate(row.id,'delete');
   return await getSession()?.deleteComment?.(row.id);
  }finally{
   if(recordDelete===request&&!request?.shown)recordDelete=null;
  }
 }
 function draftBlocked(text){
  const s=getState(),draft=s.drawings?.draft;
  if(editor.hidden||!draft||!['editing','failed'].includes(draft.status)||draft.message)return false;
  editorMessage.update(s.epoch+':'+draft.id,draft.status,text);
  return true;
 }
 let toolGeometry='';
 function positionTools(){const active=!toolPanel.hidden,key=[active,win.innerHeight,win.innerWidth].join(':');if(key===toolGeometry)return;toolGeometry=key;data(workspace,'toolrail',active);dock.style.removeProperty('top');dock.style.removeProperty('transform');if(!active)return;const top=dock.getBoundingClientRect().top;toolPanel.style.top='auto';toolPanel.style.bottom=(win.innerHeight-top+8)+'px';toolPanel.style.setProperty('--toolrail-height',Math.max(40,top-60)+'px');}
 on(win,'resize',positionTools);
 function update(s){const inputDraft=s.drawings?.draft,inputKey=inputDraft&&inputDraft.kind!=='delete'&&inputDraft.status!=='pausing'?s.epoch+':'+inputDraft.id:null;noteInput.prepare(inputKey,s.preview?.active===true||!['editing','failed'].includes(inputDraft?.status));if(epoch!==s.epoch||!s.drawings?.draft||s.drawings.draft.kind==='delete'||s.drawings.draft.status==='pausing')editorEnter.cancel();const unavailable=['SELECTION_NOT_MP4','MEDIA_CONTAINER_MODE','MEDIA_CONTAINER'].includes(s.error?.code);set(unsupported,'hidden',!unavailable);data(workspace,'unsupported',unavailable);const nextDraft=s.drawings?.draft,nextEditor=!!nextDraft&&nextDraft.kind!=='delete'&&nextDraft.status!=='pausing';if(epoch!==s.epoch||nextEditor)editorExit.cancel();else if(!editor.hidden&&(!inlineExit||inlineExit.hidden)&&deleteBox.hidden){editorMessage.clear();editorExit.start(editor);}updateDecision(s);settingsView.update();positionTools();updateToasts(s);updateAnnotationNotice(s);strip?.update();set(title,'textContent',s.source?.name||'Framilo');if(epoch!==s.epoch){epoch=s.epoch;selected=null;listRef=null;release();if(settingsSourceKey!==sourceKey(s)){settingsSourceKey=sourceKey(s);settingsOpen=false;}layout();}
  const loop=s.playback?.transport?.loop,nextLoop=loop?.enabled&&loop.valid?[loop.startOrdinal,loop.endOrdinal].join(':'):'';
  if(!externalRecords&&(listRef!==s.comments?.items||loopKey!==nextLoop||listSourceKey!==sourceKey(s)||!recordPriorityReady&&recordsReady(s))){
   const changed=loopKey!==null&&loopKey!==nextLoop,nextSource=sourceKey(s),nextGroups=groupItems(s);
   if(listSourceKey!==nextSource)release();
   else if(nextGroups.length!==groups.length||groups.some((group,i)=>group.key!==nextGroups[i].key))recordMetrics=null;
   recordRenderKey='';loopKey=nextLoop;listRef=s.comments?.items;listSourceKey=nextSource;groups=nextGroups;
   allRecordTimes=[...new Set((listRef||[]).map(row=>row.time).filter(time=>Number.isFinite(time)&&time>=0))].sort((a,b)=>a-b);
   if(changed)list.scrollTop=0;if(!groups.some(g=>g.key===selected))selected=null;
   selectedInfo();renderRecords();
   if(changed&&recordsOpen&&!win.matchMedia('(prefers-reduced-motion: reduce)').matches)list.animate?.([{opacity:.15,transform:'translateY(8px)'},{opacity:1,transform:'none'}],{duration:180,easing:'ease-out'});
  }
  if(!externalRecords&&(recordPrioritySession!==getSession()||recordPriorityEpoch!==s.epoch||recordPriorityReady!==recordsReady(s)))prioritizeRecords(recordsOpen?recordViewport().visible:[]);
  const d=s.drawings?.draft,preview=s.preview?.active===true,active=!!d&&d.kind!=='delete'&&d.status!=='pausing';
  set(editor,'hidden',!active);data(workspace,'annotating',active);
  set(buttons.note,'disabled',preview||!!s.comments?.draft||!['paused','playing'].includes(s.state));
  for(const b of [buttons.selection,buttons.records,buttons.settings])set(b,'disabled',!!d||!!s.comments?.draft);
  for(const entry of live.values())for(const control of [entry.button,...entry.actions.children])set(control,'disabled',!!d||!!s.comments?.draft);
  if(active){
   reveal();const key=s.epoch+':'+d.id;
   noteInput.update(key,d.noteText,preview||!!s.comments?.draft?.fromDrawing||!!d.clearPending||!['editing','failed'].includes(d.status));
   if(key!==draftId){draftId=key;editorEnter.start(editor);}
   const ck=key+JSON.stringify(d.noteChoices||[]);
   if(choicesKey!==ck){choicesKey=ck;choice.replaceChildren(new Option('选择要修改的文字',''),...(d.noteChoices||[]).map(n=>new Option(n.text,n.id)));}
   choice.value=d.noteOriginal?.id||'';choice.hidden=(d.noteChoices?.length||0)<2;choice.disabled=preview||!!d.noteDirty&&!!d.noteOriginal;
   editorMessage.update(key,d.status,d.clearPending?'':d.message);save.hidden=d.status!=='unknown'||!!d.clearPending;save.disabled=preview;
  }else{noteInput.update(null,'',true);editorMessage.clear();draftId=null;hide();}
  if(s.comments?.draft&&settingsOpen)toggleSettings(false);updateDeletion(s);
 }
 // Restore borrowed alerts before settings dismantles its temporary storage.
 // Reversing this order strands required controls in a detached container.
 return{update,deletionPrompt,closeSettings:()=>toggleSettings(false),recordAction,draftBlocked,transient:fadeOthers,records:toggleRecords,settings:()=>toggleSettings(!settingsOpen),blocked:()=>settingsOpen||noteInput.blocked(),destroy(){noteInput.destroy();editorMessage.clear();deleteBox.remove();stopRecordMotion();if(resizeFrame!==null)win.cancelAnimationFrame(resizeFrame);unsupported.remove();delete workspace.dataset.unsupported;editorExit.cancel();editorEnter.cancel();buttonHints.destroy();decision.remove();endHeaderDrag();delete workspace.dataset.toolrail;clearTimeout(headerTimer);clearTimeout(annotationTimer);delete workspace.dataset.annotationFeedback;if(inlineExit)inlineExit.setAttribute('aria-modal','true');for(const v of toastState.values())clearTimeout(v.timer);headerEdge.remove();delete workspace.dataset.fullscreen;delete workspace.dataset.headerOpen;strip?.destroy();disposed=true;clearTimeout(thumbTimer);clearTimeout(hideTimer);clearTimeout(scrollTimer);release();listeners.forEach(fn=>fn());for(const {n,parent,next}of restore.reverse())parent.insertBefore(n,next?.parentNode===parent?next:null);settingsView.destroy();while(settings.firstChild)settingsSource.append(settings.firstChild);settings.remove();delete workspace.dataset.graphite;delete workspace.dataset.records;delete workspace.dataset.annotating;[header,edge,dock,records,editor,alerts].forEach(n=>n.remove());}};
}
root.EVAGraphite={createShell,createLoadDecision,mountStandaloneRail,createRecordCard,createRecordOverlay,createEditorExit,createEditorEnter,createButtonHints,createEditorMessage,createNoteInput};
})(typeof window==='object'?window:globalThis);
