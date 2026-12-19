'use strict';
const $=selector=>document.querySelector(selector);
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const pin=$('.pin'), stage=$('#stage'), hero=$('.hero'), enter=$('#enter'), caption=$('.caption');
const pointer=$('#pointer'),steps=$('.steps');
const statusPanel=$('.player-status'),statusText=$('.player-status span'),retry=$('.player-status button');
const scenes=[
  {id:'overview',clip:'charge',label:'拖动与圈画'},
  {id:'observe',clip:'impact',label:'逐帧观察',steps:['逐帧观察','变速预览','选取片段','循环慢放']},
  {id:'pen',clip:'spring',label:'帧上标注',steps:['快捷轮盘','圈画','笔记','保存标注']},
  {id:'records',clip:'charge',label:'视频与记录',steps:['视频库','圈画预览','定位原帧','侧栏回看']},
  {id:'try',clip:'helmet',label:'自由体验'}
];
const copies=[...document.querySelectorAll('.copy')];
const memory={notes:new Map(),drafts:new Map(),copy:value=>structuredClone(value)};
const ease='cubic-bezier(.2,.74,.19,1)';
let current=-1,practice=false,visible=false,frame,loading,playground,review,deadline;


function size(){
  const width=stage.clientWidth,height=stage.clientHeight;
  // The desktop reference shows a 640-unit note editor at about 800 of
  // 1520 screen pixels. Scale the whole renderer, including its hit areas.
  const factor=Math.min(.92,width/1200,height/620);
  if(!factor)return;
  for(const el of stage.querySelectorAll('iframe')){
    el.style.width=width/factor+'px';el.style.height=height/factor+'px';
    el.style.transform='scale('+factor+')';
  }
}
new ResizeObserver(size).observe(stage);
new IntersectionObserver(([entry])=>{visible=entry.isIntersecting}).observe(stage);
function expand(value){stage.classList.toggle('expanded',value);size()}
function sync(){
  const free=scenes[current].id==='try'&&frame===playground&&!!frame&&!loading&&statusPanel.hidden;
  enter.hidden=!free||practice;
  stage.classList.toggle('live',practice);
  if(playground)playground.inert=!practice;
  caption.hidden=!free;
  caption.textContent=practice?'样片无声，点画面外暂停体验':'点击画面，体验无声样片';
}
function highlight(index){
  [...steps.children].forEach((el,i)=>el.classList.toggle('lit',i===index));
}
function present({x,y,pressed}){
  if(reduced.matches){pointer.hidden=true;return}
  pointer.hidden=false;
  pointer.style.transform='translate3d('+x*100+'cqw,'+y*100+'cqh,0)';
  pointer.classList.toggle('pressed',pressed);
}
function retire(el){
  if(el===playground)el.hidden=true;
  else el.remove();
}
// Keep the practice document mounted, so returning to it restores the
// selected video, position, unsaved drawing, layout and playback controls.
function mount(){
  const feature=scenes[current],live=feature.id==='try';
  stage.setAttribute('aria-label','Framilo 独立版 · '+feature.label);
  pointer.hidden=true;
  steps.hidden=!feature.steps;
  steps.replaceChildren(...(feature.steps||[]).map(label=>{
    const item=document.createElement('span');item.textContent=label;return item;
  }));
  if(loading)retire(loading);
  if(frame)frame.inert=true;
  const el=live&&playground?playground:document.createElement('iframe');
  if(live)playground=el;
  loading=el;
  clearTimeout(deadline);
  retry.hidden=true;
  statusPanel.hidden=!!frame;
  statusPanel.style.setProperty('--cover','url(media/'+feature.clip+'.webp)');
  statusText.textContent='正在载入播放器…';
  sync();
  function failed(){
    if(loading!==el&&!(frame===el&&!loading))return;
    clearTimeout(deadline);
    leave();
    statusPanel.hidden=retry.hidden=false;
    statusText.textContent='播放器未能载入';
    sync();
  }
  deadline=setTimeout(failed,8000);
  retry.onclick=()=>{
    if(el===frame)frame=null;
    if(el===playground)playground=null;
    loading=null;
    el.remove();
    mount();
  };
  el.title=stage.getAttribute('aria-label');
  el.inert=true;el.hidden=false;
  if(!live){el.setAttribute('aria-hidden','true');el.tabIndex=-1}
  el.style.opacity='0';
  function reveal(){
    el.dataset.ready='true';
    if(el!==loading)return;
    clearTimeout(deadline);
    statusPanel.hidden=true;
    const previous=frame;
    frame=el;loading=null;el.style.opacity='';
    sync();
    el.style.zIndex='1';
    if(previous&&previous!==el){
      previous.style.zIndex='0';
      if(reduced.matches)retire(previous);
      else{
        const fade=el.animate([{opacity:0},{opacity:1}],{duration:400,easing:ease});
        fade.onfinish=()=>{if(previous!==frame&&previous!==loading)retire(previous)};
      }
    }
    if(practice)el.contentWindow.focus();
  }
  if(el.isConnected){
    el.sessionConfig.ready=reveal;el.sessionConfig.failed=failed;
    size();
    if(el.dataset.ready)reveal();
    return;
  }
  el.sessionConfig={
    feature,live,memory,
    active:()=>el===frame&&!loading&&visible&&!document.hidden&&!review?.paused()&&(live?practice:!reduced.matches),
    present,highlight,ready:reveal,failed,close:leave,expand
  };
  el.addEventListener('load',()=>{if(!el.sessionConfig.connected)failed()});
  el.src='renderer/index.html';
  stage.append(el);size();
}
enter.onclick=()=>{
  if(enter.hidden||scenes[current].id!=='try'||practice)return;
  practice=true;sync();
  playground?.contentWindow.focus();
};
function leave(){
  if(!practice)return;
  playground?.sessionConfig?.suspend?.();
  practice=false;expand(false);sync();
}
document.addEventListener('click',event=>{
  if(event.target.closest('.review'))return;
  if(!stage.contains(event.target))leave();
  if(!event.target.closest('.actions'))$('#availability').hidden=true;
},true);
if(!$('.primary').href)$('.primary').onclick=()=>{$('#availability').hidden=!$('#availability').hidden};
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  $('#availability').hidden=true;
  leave();
});
for(const a of document.querySelectorAll('.credits a')){a.target='_blank';a.rel='noopener noreferrer'}

function change(next){
  const direction=next>current?1:-1;
  current=next;
  leave();
  $('#availability').hidden=true;
  pin.dataset.scene=scenes[next].id;
  hero.inert=next!==0;
  for(const copy of copies){
    const active=copy.dataset.scene===pin.dataset.scene;
    copy.classList.toggle('current',active);
    if(active&&!reduced.matches){
      [...copy.children].forEach((el,i)=>el.animate([
        {opacity:0,transform:'translateY('+direction*(18+i*5)+'px)',filter:'blur(5px)'},
        {opacity:1,transform:'none',filter:'none'}
      ],{duration:560,delay:i*75,fill:'backwards',easing:ease}));
    }
  }
  mount();
  review?.render();
}

let stops=[],pending=false;
const clamp=n=>Math.max(0,Math.min(1,n));
function updateScroll(){
  pending=false;
  const y=window.scrollY;
  let next=0;
  for(let i=1;i<stops.length;i++){
    if(y>=(stops[i-1]+stops[i])/2)next=i;
  }
  if(next!==current)change(next);
  const raw=clamp(y/stops[1]);
  const progress=reduced.matches?Number(next>0):raw*raw*(3-2*raw);
  // A wheel can stop at any point. Keep the text readable until its
  // replacement takes over, even halfway between two anchor positions.
  pin.style.setProperty('--intro',1-.3*clamp(progress*2));
  pin.style.setProperty('--rise',reduced.matches?'0px':Math.min(progress,.5)*7+'svh');
  pin.style.setProperty('--lift',(1-progress)*15+'svh');
  pin.style.setProperty('--scale',.94+.06*progress);
  // The side rulers continue to travel while the window stays anchored.
  const travel=reduced.matches?0:clamp(y/stops.at(-1));
  pin.style.setProperty('--drift',-travel*288+'px');
  pin.style.setProperty('--needle',travel*42+'px');
  const delta=y-stops[next],edge=stops[next+Math.sign(delta)];
  const offset=reduced.matches||!delta||edge===undefined?0:delta/Math.abs(edge-stops[next]);
  pin.style.setProperty('--shift',-offset*2.6+'svh');
  pin.style.setProperty('--strength',1-.25*clamp((Math.abs(offset)-.26)/.24));
}
function schedule(){
  if(!pending){pending=true;requestAnimationFrame(updateScroll)}
}
function measure(){
  stops=scenes.map(s=>window.scrollY+document.getElementById(s.id).getBoundingClientRect().top);
  updateScroll();
}
// Preserve the preview's older shared links without bringing back the directory.
function legacyLink(){
  const id=location.hash.slice(1);
  const alias={features:'observe',step:'observe',drag:'observe',loop:'observe',speed:'observe',wheel:'pen',gallery:'records',text:'pen',jump:'records',link:'records'}[id];
  if(typeof alias==='string'){
    history.replaceState(null,'','#'+alias);
    document.getElementById(alias).scrollIntoView();
  }
}
window.addEventListener('hashchange',legacyLink);
legacyLink();

// Let the browser attach page comments to the top document before creating
// the player iframe. Resize and scroll must not mount it ahead of this point.
function startShowcase(){
  measure();
  window.addEventListener('scroll',schedule,{passive:true});
  window.addEventListener('resize',measure);
  reduced.addEventListener('change',()=>{pointer.hidden=reduced.matches;schedule()});
  new ResizeObserver(measure).observe($('.track'));
}
window.addEventListener('load',async()=>{
  requestAnimationFrame(startShowcase);
},{once:true});

