'use strict';
const $=selector=>document.querySelector(selector);
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const pin=$('.pin'), stage=$('#stage'), hero=$('.hero'), enter=$('#enter'), caption=$('.caption');
const playDemo=$('#play-demo'),steps=$('.steps');
let cover=$('#cover'),movie,settle,buffering;
const statusPanel=$('.player-status'),statusText=$('.player-status span'),retry=$('.player-status button');
const scenes=[
  {id:'overview',clip:'charge',label:'拖动与圈画'},
  {id:'observe',cues:[2.63,4.9,9.47],clip:'impact',label:'逐帧观察',steps:['逐帧观察','变速预览','选取片段','循环慢放']},
  {id:'pen',cues:[1.77,3.17,5.23],clip:'spring',label:'帧上标注',steps:['快捷轮盘','圈画','笔记','保存标注']},
  {id:'records',cues:[1.8,3.07,5.5],clip:'charge',label:'视频与记录',steps:['视频库','圈画预览','定位原帧','侧栏回看']},
  {id:'try',clip:'helmet',label:'自由体验'}
];
const copies=[...document.querySelectorAll('.copy')];
const memory={notes:new Map(),drafts:new Map(),copy:value=>structuredClone(value)};
const ease='cubic-bezier(.2,.74,.19,1)';
let current=-1,practice=false,visible=false,playground,review,deadline;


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
new IntersectionObserver(([entry])=>{
  visible=entry.isIntersecting;
  playback();
}).observe(stage);
document.addEventListener('visibilitychange',playback);
function expand(value){stage.classList.toggle('expanded',value);size()}
function sync(){
  const live=scenes[current]?.id==='try';
  const free=live&&playground?.dataset.ready==='true';
  enter.hidden=!free||practice;
  stage.classList.toggle('live',practice);
  if(playground){
    playground.hidden=!live;
    playground.style.opacity=free?'1':'0';
    playground.inert=!practice;
  }
  caption.hidden=!live||!statusPanel.hidden;
  caption.textContent=!free?'正在准备自由体验…':practice?'样片无声，点画面外暂停体验':'点击画面，体验无声样片';
}
function highlight(index){
  [...steps.children].forEach((el,i)=>el.classList.toggle('lit',i===index));
}
function playingAllowed(){
  return visible&&!document.hidden&&!review?.paused();
}
function playback(){
  const el=movie;
  if(!el)return;
  if(!playingAllowed()){el.pause();return}
  if(!playDemo.hidden)return;
  el.play().catch(()=>{
    if(movie===el&&playingAllowed())playDemo.hidden=false;
  });
}
function stopMovie(){
  const el=movie;
  movie=null;
  clearTimeout(buffering);
  playDemo.hidden=true;
  if(!el)return;
  el.pause();
  el.removeAttribute('src');
  el.load();
  el.remove();
}
function showMovie(feature){
  const el=movie=document.createElement('video');
  el.muted=true;el.playsInline=true;el.loop=true;
  el.setAttribute('aria-hidden','true');
  el.style.opacity='0';
  el.onplaying=()=>{
    if(el!==movie)return;
    clearTimeout(buffering);
    playDemo.hidden=true;
    el.style.opacity='1';
  };
  el.onwaiting=()=>{
    if(el!==movie)return;
    clearTimeout(buffering);
    buffering=setTimeout(()=>{if(el===movie)playDemo.hidden=false},8000);
  };
  el.onerror=()=>{if(el===movie){stopMovie();playDemo.hidden=false}};
  el.onpause=()=>{
    if(el===movie&&el.paused&&playingAllowed())playDemo.hidden=false;
  };
  let step=-1;
  el.ontimeupdate=()=>{
    if(el!==movie||!feature.cues)return;
    const index=feature.cues.filter(t=>t<=el.currentTime).length;
    if(index!==step)highlight(step=index);
  };
  el.src='media/demo-'+feature.id+'.mp4';
  stage.append(el);
  el.onwaiting();
  playback();
}
playDemo.onclick=()=>{
  if(playDemo.hidden)return;
  stopMovie();
  showMovie(scenes[current]);
};
// A single practice document owns the visitor's timeline, notes and drafts.
// Its asynchronous callbacks must never cover a different chapter.
function practicePlayer(feature){
  if(playground){size();sync();return}
  const el=playground=document.createElement('iframe');
  el.title=stage.getAttribute('aria-label');
  el.inert=true;el.style.opacity='0';
  function failed(){
    if(el!==playground)return;
    clearTimeout(deadline);
    leave();
    el.dataset.ready='false';
    if(scenes[current].id==='try'){
      statusPanel.hidden=retry.hidden=false;
      statusText.textContent='播放器未能载入';
      sync();
    }
  }
  retry.onclick=()=>{
    if(el!==playground)return;
    playground=null;el.remove();mount();
  };
  el.sessionConfig={
    feature,live:true,memory,
    active:()=>practice&&playground===el&&playingAllowed(),
    ready(){
      if(el!==playground)return;
      clearTimeout(deadline);
      el.dataset.ready='true';
      if(scenes[current].id==='try'){statusPanel.hidden=true;sync();size()}
    },
    failed,close:leave,expand
  };
  deadline=setTimeout(failed,12000);
  el.addEventListener('load',()=>{if(!el.sessionConfig.connected)failed()});
  el.src='renderer/index.html?v=9f8575f0de29';
  stage.append(el);size();
}
function mount(){
  const feature=scenes[current],live=feature.id==='try';
  clearTimeout(settle);
  stopMovie();
  stage.setAttribute('aria-label','Framilo 独立版 · '+feature.label);
  statusPanel.hidden=retry.hidden=true;
  steps.hidden=!feature.steps;
  steps.replaceChildren(...(feature.steps||[]).map(label=>{
    const item=document.createElement('span');item.textContent=label;return item;
  }));
  // Replace the image node too. Changing src alone can keep the previous
  // chapter visible while a slow connection fetches the next poster.
  const src=live?'media/helmet.webp':'media/demo-'+feature.id+'.webp';
  if(cover.getAttribute('src')!==src){
    const next=new Image();
    next.id='cover';next.alt='';next.src=src;
    cover.replaceWith(next);cover=next;
  }
  sync();
  if(live){
    if(playground?.dataset.ready==='false')playground.sessionConfig.failed();
    else if(playground)size();
    else if(document.readyState==='complete')settle=setTimeout(()=>practicePlayer(feature),140);
    else window.addEventListener('load',()=>{
      if(feature===scenes[current]&&!playground)practicePlayer(feature);
    },{once:true});
  }else if(reduced.matches){
    playDemo.hidden=false;
  }else{
    highlight(0);
    settle=setTimeout(()=>showMovie(feature),current===0?0:110);
  }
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
window.addEventListener('hashchange',()=>{
  legacyLink();
  const id=location.hash.slice(1);
  if(id!=='top'&&!scenes.some(scene=>scene.id===id))return;
  // A focused editor can scroll its iframe back into view during smooth
  // navigation. Release it before settling on the requested anchor.
  if(practice&&id!=='try'){
    leave();
    document.getElementById(id).scrollIntoView({behavior:'instant'});
  }
});
legacyLink();

// Chapters can follow scrolling even while the initial poster is in flight.
// Only practice waits for load so page comments attach to the top document.
function startShowcase(){
  measure();
  for(const feature of scenes.slice(1,-1)){
    const poster=new Image();
    poster.fetchPriority='low';
    poster.src='media/demo-'+feature.id+'.webp';
  }
  window.addEventListener('scroll',schedule,{passive:true});
  window.addEventListener('resize',measure);
  reduced.addEventListener('change',()=>{if(scenes[current].id!=='try')mount();schedule()});
  new ResizeObserver(measure).observe($('.track'));
}
window.addEventListener('DOMContentLoaded',async()=>{
  requestAnimationFrame(startShowcase);
},{once:true});

