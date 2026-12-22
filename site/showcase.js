'use strict';
const $=selector=>document.querySelector(selector);
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const pin=$('.pin'), stage=$('#stage'), hero=$('.hero'), enter=$('#enter'), caption=$('.caption');
const playDemo=$('#play-demo'),steps=$('.steps');
const mediaVersion='?v=cd71283374e3';
let cover=$('#cover'),movie,settle,buffering;
const statusPanel=$('.player-status'),statusText=$('.player-status span'),retry=$('.player-status button');
const scenes=[
  {id:'overview',clip:'charge',label:'拖动与圈画'},
  {id:'observe',cues:[2.54,4.71,8.98],clip:'impact',label:'逐帧观察',steps:['逐帧观察','变速预览','选取片段','循环慢放']},
  {id:'pen',cues:[1.73,3.06,5.06],clip:'spring',label:'帧上标注',steps:['快捷轮盘','圈画','笔记','保存标注']},
  {id:'records',cues:[1.67,2.88,5.13],clip:'charge',label:'视频与记录',steps:['视频库','圈画预览','定位原帧','侧栏回看']},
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
  if(!playingAllowed())playground?.sessionConfig?.suspend?.();
  if(!el)return;
  if(!playingAllowed()){el.pause();return}
  if(!playDemo.hidden)return;
  el.play().catch(()=>{
    if(movie===el&&playingAllowed()&&el.paused)playDemo.hidden=false;
  });
}
const movies=new Map();
function stopMovie(){
  const el=movie;
  movie=null;
  clearTimeout(buffering);
  playDemo.hidden=true;
  if(!el)return;
  el.pause();
  el.hidden=true;
}
function showMovie(feature){
  const cached=movies.get(feature.id);
  if(cached&&!cached.error){
    movie=cached;cached.hidden=false;cached.ontimeupdate();
    if(cached.readyState<3)cached.onwaiting();
    playback();return;
  }
  cached?.remove();
  const el=movie=document.createElement('video');
  movies.set(feature.id,el);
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

  el.ontimeupdate=()=>{
    if(el!==movie||!feature.cues)return;
    const index=feature.cues.filter(t=>t<=el.currentTime).length;
    highlight(index);
  };
  el.src='media/demo-'+feature.id+'.mp4'+mediaVersion;
  stage.append(el);
  el.onwaiting();
  playback();
}
playDemo.onclick=()=>{
  if(playDemo.hidden)return;
  if(movie&&movie.readyState<3){
    movies.delete(scenes[current].id);
    movie.removeAttribute('src');movie.load();movie.remove();
  }
  stopMovie();
  showMovie(scenes[current]);
};
// Keep each silent practice clip in this page only. Sequential playback,
// stepping and returning to a clip share the same local media URL.
const clipsInPage=new Map();
function release(id){
  const entry=clipsInPage.get(id);
  if(!entry)return;
  clipsInPage.delete(id);
  entry.controller.abort();
  if(entry.url)URL.revokeObjectURL(entry.url);
}
function source(id){
  if(!scenes.some(scene=>scene.clip===id))return Promise.reject(Error('Unknown example'));
  if(clipsInPage.has(id))return clipsInPage.get(id).promise;
  const entry={controller:new AbortController()};
  const {signal}=entry.controller;
  entry.promise=fetch('media/'+id+'.mp4',{signal,priority:'low'}).then(async response=>{
    if(!response.ok)throw Error('Media '+response.status);
    const blob=await response.blob();
    if(signal.aborted||!blob.size)throw Error('Interrupted');
    entry.url=URL.createObjectURL(blob);
    return entry.url;
  }).catch(e=>{
    if(clipsInPage.get(id)===entry)clipsInPage.delete(id);
    throw e;
  });
  clipsInPage.set(id,entry);
  return entry.promise;
}
function warm(){
  if(playground||navigator.connection?.saveData)return;
  source('helmet').catch(()=>{});
  if(current>=2)practicePlayer(scenes.at(-1));
}
// A single practice document owns the visitor's timeline, notes and drafts.
// Its asynchronous callbacks must never cover a different chapter.
function practicePlayer(feature){
  if(playground){size();sync();return}
  const el=playground=document.createElement('iframe');
  el.title='Framilo 独立版 · '+feature.label;
  el.inert=true;el.style.opacity='0';
  let requested=feature.clip;
  function failed(id){
    if(el!==playground)return;
    clearTimeout(deadline);
    if(id)release(id);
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
    clearTimeout(deadline);release(requested);
    playground=null;el.remove();mount();
  };
  el.sessionConfig={
    feature,live:true,memory,
    source(id){requested=id;return source(id)},
    active:()=>practice&&playground===el&&playingAllowed(),
    ready(){
      if(el!==playground)return;
      clearTimeout(deadline);
      el.dataset.ready='true';
      if(scenes[current].id==='try'){statusPanel.hidden=true;sync();size()}
    },
    failed,close:leave,expand
  };
  deadline=setTimeout(()=>{
    if(el!==playground||el.dataset.ready)return;
    el.dataset.slow='true';
    if(scenes[current].id==='try')showSlow();
  },10000);
  el.addEventListener('load',()=>{if(!el.sessionConfig.connected)failed()});
  el.src='renderer/index.html?v=c97339f84e08';
  stage.append(el);size();sync();
}
function showSlow(){
  statusText.textContent='样片仍在加载，可以继续等待或重新加载';
  statusPanel.hidden=retry.hidden=false;sync();
}
let warmTimer;
function mount(){
  const feature=scenes[current],live=feature.id==='try';
  clearTimeout(settle);clearTimeout(warmTimer);
  stopMovie();
  stage.setAttribute('aria-label','Framilo 独立版 · '+feature.label);
  statusPanel.hidden=retry.hidden=true;
  steps.hidden=!feature.steps;
  steps.replaceChildren(...(feature.steps||[]).map(label=>{
    const item=document.createElement('span');item.textContent=label;return item;
  }));
  // Replace the image node too. Changing src alone can keep the previous
  // chapter visible while a slow connection fetches the next poster.
  const src=live?'media/helmet.webp':'media/demo-'+feature.id+'.webp'+mediaVersion;
  if(cover.getAttribute('src')!==src){
    const next=new Image();
    next.id='cover';next.alt='';next.src=src;
    cover.replaceWith(next);cover=next;
  }
  sync();
  if(!live&&current>0)warmTimer=setTimeout(warm,300);
  if(live){
    if(playground?.dataset.ready==='false')playground.sessionConfig.failed();
    else if(playground){
      size();
      if(!playground.dataset.ready&&playground.dataset.slow)showSlow();
    }else practicePlayer(feature);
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
  const y=window.scrollY;
  const anchors=scenes.map(s=>y+document.getElementById(s.id).getBoundingClientRect().top);
  // A resize can keep the old pixel offset while every svh chapter moves.
  // Preserve the user's relative position only when the track itself resized.
  if(stops.length&&Math.abs(anchors.at(-1)-stops.at(-1))>1&&y>0&&y<=stops.at(-1)+1){
    window.scrollTo({top:y*anchors.at(-1)/stops.at(-1),behavior:'instant'});
  }
  stops=anchors;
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
// The first screen never starts the practice renderer or downloads its sample.
function startShowcase(){
  measure();
  for(const feature of scenes.slice(1,-1)){
    const poster=new Image();
    poster.fetchPriority='low';
    poster.src='media/demo-'+feature.id+'.webp'+mediaVersion;
  }
  window.addEventListener('scroll',schedule,{passive:true});
  window.addEventListener('resize',measure);
  reduced.addEventListener('change',()=>{if(scenes[current].id!=='try')mount();schedule()});
  new ResizeObserver(measure).observe($('.track'));
}
window.addEventListener('DOMContentLoaded',async()=>{
  requestAnimationFrame(startShowcase);
},{once:true});

