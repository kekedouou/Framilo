// All-intra, silent 24 fps excerpts. One integer timeline for demonstration and practice.
(function(root) {
  'use strict';
  const clips = {
    charge: {title:'Charge', count:46, cover:24, height:604},
    impact: {title:'Wing It!', count:80, cover:14, height:810},
    helmet: {title:'Wing It!', count:48, cover:25, height:810},
    spring: {title:'Spring', count:76, cover:31, height:604}
  };
  const clamp = (n,lo,hi)=>Math.min(hi,Math.max(lo,n));
  const fps=24;
  function advance(frame, elapsed, speed, range, repeat) {
    const target=frame+Math.floor(elapsed*fps*speed/1000);
    const [lo,hi]=range;
    return target<=hi ? target : repeat ? lo+(target-lo)%(hi-lo+1) : hi;
  }
  const api={clips,clamp,fps,advance};
  if(typeof module==='object')module.exports=api;
  else root.FramiloPlayer=api;
})(globalThis);
