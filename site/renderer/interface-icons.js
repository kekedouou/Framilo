/* Small shared outline vocabulary. Static paths only; no runtime asset requests. */
(function(root){'use strict';
 const paths={
   proxy:'M4 15H2V3h15v2',
   proxyOff:'M4 15H2V6 M7 3h10v2 M12 8h10v9 M7 8v13h11 M2 1l21 22',
   proxyToggle:'M2 12Q12 -2 22 12Q12 26 2 12Z M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0',browse:'M3 5h18v14H3Z M11 5v14 M11 12h10',category:'M3 6h7l2 3h9v11H3Z',gallery:'M3 4h8v7H3Z M13 4h8v7h-8Z M3 13h8v7H3Z M13 13h8v7h-8Z',open:'M8 4l13 8-13 8Z',favorite:'M12 3l2.7 5.8 6.3.9-4.5 4.4 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.7l6.3-.9Z',note:'M5 17 4 21l4-1L20 8l-3-3Z M15 7l3 3',drawing:'M5 17 4 21l4-1L20 8l-3-3Z',pen:'M5 17 4 21l4-1L20 8l-3-3Z',selection:'M8 4H4v16h4 M16 4h4v16h-4 M9 12h6',records:'M5 4h15v14H5Z M2 8v14h14 M8 14l4-4 3 3 3-6',settings:'M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6',loop:'M4 9a8 8 0 0 1 14-3l2 3 M20 4v5h-5 M20 15a8 8 0 0 1-14 3l-2-3 M4 20v-5h5',undo:'M8 5 3 10l5 5 M4 10h9a6 6 0 0 1 0 12',arrow:'M5 19 19 5 M8 5h11v11',rect:'M4 5h16v14H4Z',ellipse:'M20 12a8 7 0 1 1-16 0 8 7 0 1 1 16 0',text:'M5 6V4h14v2 M12 4v16 M8 20h8',types:'M2 11 7 3l5 8Z M14 3h7v7h-7Z M18 17a4 4 0 1 1-8 0 4 4 0 1 1 8 0',color:'M20 12c0-5-4-8-8-8s-8 3-8 8 4 8 8 8c3 0 0-5 3-5h2c2 0 3-1 3-3Z M8 10h.1 M12 7h.1 M16 10h.1',eraser:'M3 14 12 4l9 8-7 8H9Z M9 9l9 8 M13 20h8','delete-video':'M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 9v8 M14 9v8',close:'M6 6l12 12 M18 6 6 18',minimize:'M5 12h14',maximize:'M5 5h14v14H5Z',fullscreen:'M9 4H4v5 M15 4h5v5 M4 15v5h5 M20 15v5h-5','endpoint-start':'M6 4v16 M18 6l-7 6 7 6','endpoint-end':'M18 4v16 M6 6l7 6-7 6'};
 Object.assign(paths, {
   'all-videos': 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
   'folder-1': paths.category,
   'folder-2': 'M3 7h7l2 3h9l-2 10H3Z M3 10h9',
   'folder-3': 'M3 7h7l2 3h9v10H3Z M8 14h8 M8 17h5'
 });
 root.EVAIcons={svg(name){
   const play=name==='proxy'?'<path d="M6 7h17v15H6z M12 10.5l6.5 4-6.5 4z" fill="currentColor" fill-rule="evenodd" stroke="none"/>':'';
   return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+(paths[name]||paths.note)+'"/>'+play+'</svg>';
 }};
})(typeof window==='object'?window:globalThis);
