'use strict';
// Example annotations share the same frame ordinals and normalized drawing
// coordinates as edits made during practice. Only the bundled clips are used.
window.showcaseRecords={
  charge:[
    [5,'人物轮廓从烟雾中显现'],
    [24,'右侧电弧分成两道',[
      {kind:'ellipse',id:'arc',color:'#ffd54f',width:.008,a:{x:.78,y:.27},b:{x:.99,y:.68}},
      {kind:'arrow',id:'pointer',color:'#ffd54f',width:.008,a:{x:.7,y:.82},b:{x:.795,y:.65}}
    ]],
    [40,'人物冲出烟雾']
  ],
  impact:[
    [6,'屋顶刚破开，光从左上方照进来'],
    [10,'机头触地，尘土向两边散开',[
      {kind:'ellipse',id:'impact',color:'#ffd54f',width:.006,a:{x:.34,y:.72},b:{x:.68,y:.94}}
    ]],
    [65,'尘土落下，机身重新露出来']
  ],
  helmet:[
    [5,'弯腰蓄力，双脚分开'],
    [16,'身体伸直，头盔还没弹起'],
    [32,'头盔弹起，向门口翻滚',[
      {kind:'ellipse',id:'helmet',color:'#ffd54f',width:.006,a:{x:.65,y:.36},b:{x:.86,y:.76}}
    ]]
  ],
  spring:[
    [8,'雾气遮住了人物'],
    [31,'亮光沿着雾气向外扩散',[
      {kind:'ellipse',id:'light',color:'#ffd54f',width:.007,a:{x:.51,y:.31},b:{x:.64,y:.59}}
    ]],
    [62,'人物走出雾气，轮廓变清晰']
  ]
};
// A film of actions in the isolated, inert renderer. Only this document
// receives the scripted gestures. No OS input or live practice window is used.
window.createShowcaseDemo=function({feature,id,move,player,clearExample,config}){
  const kind=feature.id;
  const get=selector=>document.querySelector(selector);
  const screen='#screen',layer='#drawingLayer',timeline='#timeline';
  const dock=label=>'.fm-shared-dock [aria-label^="'+label+'"]';
  const record=n=>'.fm-records [data-record="'+id+'-'+n+'"] .fm-record-hit';
  const actions=[];
  const cue=(ms,run)=>actions.push({ms,run});
  const once=run=>cue(0,run);
  const hold=ms=>cue(ms,()=>{});
  const chapter=n=>once(()=>config.highlight(n));
  // Accelerate early, then settle into the target. While dragging, keep
  // more of the stroke at a steady speed for predictable frame changes.
  const approach=t=>1-(1-t)**3*(1+3*t);
  const stroke=t=>t*t*(3-2*t);
  const position=(selector,x=.5,y=.5)=>()=>{
    const box=get(selector)?.getBoundingClientRect();
    return box?.width?{x:box.left+box.width*x,y:box.top+box.height*y}:null;
  };
  const offset=(start,x,y)=>()=>({x:start().x+x,y:start().y+y});
  let at=position(screen,.42,.5)(),button='',pressed=null;
  function update(next=at){
    at=next;
    config.present({x:at.x/innerWidth,y:at.y/innerHeight,pressed:!!button});
  }
  // DOM coordinates are measured inside the renderer. Scaling belongs to
  // the outer stage, including the demonstration cursor's normalized tip.
  function send(type){
    pressed?.dispatchEvent(new PointerEvent(type,{
      bubbles:true,cancelable:true,pointerId:41,pointerType:'mouse',isPrimary:true,
      clientX:at.x,clientY:at.y,button:button==='right'?2:0,
      buttons:type==='pointerup'?0:button==='right'?2:1
    }));
  }
  function glide(to,ms){
    let start;
    cue(()=>{
      start=at;
      const end=to();
      if(!end)return 0;
      const distance=Math.hypot(end.x-start.x,end.y-start.y);
      return ms??(distance<3?0:Math.min(475,95+13*Math.sqrt(distance)));
    },t=>{
      const end=to();
      if(!end)return;
      const dx=end.x-start.x,dy=end.y-start.y;
      const k=pressed?stroke(t):approach(t);
      // Bend only free travel. In particular, never turn a horizontal
      // scrub into a speed change or drift off a timeline handle.
      const bend=pressed?0:4*k*(1-k)*Math.min(.095,42/Math.max(1,Math.hypot(dx,dy)));
      update({x:start.x+dx*k-dy*bend,y:start.y+dy*k+dx*bend});
      if(pressed)send('pointermove');
    });
  }
  function down(selector,key='left'){
    once(()=>{pressed=get(selector);button=key;update();send('pointerdown')});
  }
  function up(){
    once(()=>{send('pointerup');pressed=null;button='';update()});
  }
  function click(selector,{twice=false}={}){
    let enabled;
    once(()=>{enabled=!!get(selector)?.getBoundingClientRect().width});
    glide(()=>enabled?position(selector)():at);
    for(let i=0;i<(twice?2:1);i++){
      once(()=>{if(enabled){button='left';update()}});
      hold(80);
      once(()=>{
        button='';update();
        if(!enabled)return;
        const node=get(selector);
        if(i===0)node?.click();
        else node?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}));
      });
      if(twice&&i===0)hold(70);
    }
  }
  function clickTool(label){
    // The player automatically hides the left rail after inactivity. Approach the
    // edge and reveal the controls before moving onto the actual button.
    const rail='.fm-shared-dock';
    const hover=type=>once(()=>get(rail)?.dispatchEvent(new PointerEvent(type,{
      pointerType:'mouse',clientX:at.x,clientY:at.y
    })));
    glide(position(screen,.008,.5));
    hover('pointerenter');hold(160);
    click(dock(label));
    hover('pointerleave');
  }
  function drag(selector,from,to,ms){
    glide(from);down(selector);hold(55);glide(to,ms);up();hold(155);
  }
  function scrub(from,frames,ms){
    // At this clip length the player uses eight renderer pixels per source frame.
    drag(screen,from,offset(from,frames*8,0),ms);
  }
  function openPen(){
    const origin=position(screen,.44,.51);
    // The player opens the wheel after a 420 ms hold.
    glide(origin);down(screen,'right');hold(550);
    glide(offset(origin,0,-58),260);hold(165);up();hold(225);
  }
  function circle(cx,cy,rx,ry){
    const point=t=>{
      const angle=2.05+6.67*t;
      return position(layer,cx+rx*Math.cos(angle)+.009*Math.sin(angle),
        cy+ry*Math.sin(angle)-.022*Math.cos(angle)+.016*t)();
    };
    glide(()=>point(0));down(layer);
    cue(790,t=>{const p=point(.42*t+.58*stroke(t));if(p){update(p);send('pointermove')}});
    up();hold(190);
  }
  function write(text){
    const field='.shell-editor textarea';
    glide(position(field,.18,.38));
    once(()=>{button='left';update()});hold(80);
    once(()=>{button='';update()});
    cue(text.length*102,t=>{
      const node=get(field),value=text.slice(0,Math.ceil(t*text.length));
      if(node&&node.value!==value){
        node.value=value;
        node.dispatchEvent(new Event('input',{bubbles:true}));
      }
    });
  }
  if(kind==='overview'){
    move(5);
    const start=position(screen,.35,.51);
    once(()=>{if(get(dock('记录'))?.getAttribute('aria-expanded')!=='true')get(dock('记录'))?.click()});
    hold(210);scrub(start,19,885);
    openPen();circle(.884,.456,.101,.193);
    click('#drawingSave');hold(840);
    scrub(offset(start,152,0),-19,760);
    once(()=>clearExample(24));hold(270);
  }else if(kind==='observe'){
    move(5);
    chapter(0);
    const start=position(screen,.37,.46);
    scrub(start,22,960);scrub(offset(start,176,0),-19,760);
    chapter(1);
    const low=position(screen,.55,.48),high=offset(low,0,-68);
    drag(screen,low,high,480);
    drag(screen,high,offset(high,0,212),780);
    chapter(2);
    clickTool('片段');hold(210);
    drag(timeline,position(timeline,.04),position(timeline,.1),390);
    drag(timeline,position(timeline,.23),position(timeline,.325),480);
    clickTool('片段');chapter(3);
    glide(position(screen,.72,.64));hold(2350);
    once(()=>player.pause());
    clickTool('片段');hold(175);
    once(()=>{player.setPlaybackRate(1);move(5)});
  }else if(kind==='pen'){
    move(31);
    chapter(0);hold(260);openPen();
    chapter(1);circle(.572,.445,.066,.153);
    chapter(2);write('亮光沿着雾气向外扩散。');hold(380);
    chapter(3);click('#drawingSave');hold(230);
    glide(position(screen,.7,.62));hold(1150);
    once(()=>clearExample(31));
  }else if(kind==='records'){
    move(5);
    chapter(0);hold(260);clickTool('切换主界面');hold(370);
    chapter(1);click('.fm-card[data-media="charge"]');hold(570);
    chapter(2);click(record(24),{twice:true});hold(820);
    click('.fm-records [aria-label="关闭记录"]');hold(160);
    chapter(3);clickTool('记录');hold(350);
    click(record(5));hold(490);click(record(24));hold(800);
    click(record(5));hold(250);
    click('.fm-records [aria-label="关闭记录"]');hold(270);
  }

  update();
  let i=0,elapsed=0,duration;
  return dt=>{
    // End each action at its actual target even if a frame was dropped.
    // A fresh tick between actions lets the renderer settle async changes.
    const action=actions[i];
    if(duration===undefined)duration=typeof action.ms==='function'?action.ms():action.ms;
    elapsed+=dt;
    action.run(duration?Math.min(1,elapsed/duration):1);
    if(elapsed>=duration){
      elapsed=0;duration=undefined;i=(i+1)%actions.length;
      if(!i)config.ended?.();
    }
  };
};
