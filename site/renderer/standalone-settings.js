(function () {
  'use strict';
  function create({ host, report, onApplied = () => {}, exchange = () => {} }) {
    const make = (tag, className, text) => { const n = document.createElement(tag); n.className = className || ''; if (text !== undefined) n.textContent = text; return n; };
    const dialog = make('dialog', 'fm-dialog fm-settings'), tabs = make('nav', 'fm-settings-tabs'), body = make('div', 'fm-settings-body'), actions = make('div', 'fm-dialog-actions');
    dialog.setAttribute('aria-label', '设置');
    const exit = make('button', 'fm-icon fm-close-settings'); exit.setAttribute('aria-label', '关闭设置'); exit.innerHTML = window.EVAIcons.svg('close');
    const apply = make('button', '', '应用'), discard = make('button', '', '放弃修改'); discard.hidden = true; actions.append(discard, apply); dialog.append(exit, tabs, body, actions); document.body.append(dialog);
    let selected = 'storage', draft, baseline, paths, baselinePaths, busy = false;
    function dirty() { return JSON.stringify(draft) !== JSON.stringify(baseline) || JSON.stringify(paths) !== JSON.stringify(baselinePaths); }
    function leave() { if (busy) return; if (dirty()) { discard.hidden = false; report('设置尚未应用，可点击应用或放弃修改。'); } else dialog.close(); }
    exit.onclick = leave; dialog.addEventListener('cancel', event => { event.preventDefault(); leave(); });
    discard.onclick = () => { report(null); dialog.close(); };
    function select(label, key, options) {
      const row = make('div', 'fm-settings-options'), title = make('div', 'fm-settings-label', label), choices = make('div', 'fm-setting-choices');
      choices.setAttribute('role', 'group'); choices.setAttribute('aria-label', label);
      const buttons = [];
      for (const [value, text] of options) { const option = make('button', 'shell-setting-choice', text); option.type = 'button';
        option.setAttribute('aria-pressed', String(String(draft[key]) === String(value)));
        option.onclick = () => { draft[key] = typeof baseline[key] === 'number' ? Number(value) : value; for (const [button, item] of buttons) button.setAttribute('aria-pressed', String(String(item) === String(value))); };
        buttons.push([option, value]); choices.append(option);
      }
      row.append(title, choices); body.append(row);
    }
    function checkbox(label, key, fixed = false) { const row = make('label', 'fm-settings-row', label), input = make('input'); input.type = 'checkbox'; input.checked = draft[key]; input.disabled = fixed; input.dataset.fixed = String(fixed); input.onchange = () => { draft[key] = input.checked; }; row.append(input); body.append(row); }
    const tabButtons = new Map();
    for (const [id, label] of [['playback', '播放与显示'], ['annotations', '标注'], ['storage', '存储'], ['advanced', '高级']]) {
      const button = make('button', '', label); button.type = 'button'; button.onclick = () => { selected = id; render(); }; tabs.append(button); tabButtons.set(id, button);
    }
    function render() {
      body.replaceChildren();
      for (const [id, button] of tabButtons) button.setAttribute('aria-selected', String(selected === id));
      if (selected === 'storage') for (const [key, label] of [['dataRoot', '标注数据'], ['cacheRoot', '媒体缓存']]) {
        body.append(make('div', '', label)); const button = make('button', 'fm-path', paths[key]); button.setAttribute('aria-label', label + '保存路径');
        button.onclick = async () => { try { const value = await host.chooseDirectory(); if (value) { paths[key] = value; render(); } } catch (e) { report(e); } }; body.append(button);
      }
      if (selected === 'playback') {
        select('画质', 'previewQuality', ['720p', '1080p', '1440p', '2160p'].map(x => [x, x])); checkbox('提前解压', 'forwardPredecode', true);
      }
      if (selected === 'annotations') {
        checkbox('显示圈画', 'drawingsVisible'); checkbox('显示圈画工具条', 'drawingToolbar');
        select('标注淡入淡出', 'drawingFadeSeconds', [0, .05, .1, .15, .2, .25, .3, .5, .75, 1].map(x => [x, x + ' 秒']));
        const packages = make('button', 'fm-exchange-entry', '标注导入与导出'); packages.onclick = () => { if (dirty()) { report('请先应用设置或放弃修改。'); return; } exchange(); }; body.append(packages);
      }
      if (selected === 'advanced') {
        select('滚轮灵敏度', 'wheelFrames', [1, 2, 5, 10].map(x => [x, x + ' 帧']));
        select('倍速步长', 'rateStep', [.1, .2, .25, .5].map(x => [x, x + '×'])); checkbox('GPU 加速', 'gpuAcceleration');
        select('视频缓存内存上限', 'ramMiB', [512, 1024, 2048, 3072, 4096, 5120, 6144, 7168, 8192, 9216, 10240].filter(n => n * 1024 ** 2 <= host.player.snapshot().memorySettings.totalRamBytes).map(x => [x, x === 512 ? '512 MB' : x / 1024 + ' GB']));
        const clear = make('button', 'fm-exchange-entry', '清除其他视频缓存'); clear.onclick = async () => { try { const result = await host.player.clearOtherCaches(); if (result.status !== 'cleared') throw Error('缓存清理未完成，请在视频就绪后重试。'); report(null); clear.textContent = '其他视频缓存已清理'; } catch (e) { report(e); } }; body.append(clear);
      }
    }
    apply.onclick = async () => {
      if (busy) return; busy = true;
      const submitted = { ...draft }, submittedPaths = { ...paths };
      const controls = [...dialog.querySelectorAll('button,input,select')]; controls.forEach(control => { control.disabled = true; });
      try { const result = await host.applySettings(submitted, submittedPaths); if (result.status !== 'applied' && result.status !== 'ready') throw Error('设置未完成，请检查当前视频状态。'); baseline = submitted; baselinePaths = submittedPaths; discard.hidden = true; report(null); await onApplied(); }
      catch (e) { report(e); } finally { busy = false; controls.forEach(control => { control.disabled = control.dataset.fixed === 'true'; }); }
    };
    return { show() {
      const state = host.player.snapshot();
      baseline = { ramMiB: state.memorySettings.ramMiB, previewQuality: state.previewQuality, forwardPredecode: state.forwardPredecode,
        gpuAcceleration: state.gpuAcceleration, wheelFrames: state.interactionSettings.wheelFrames, rateStep: state.interactionSettings.rateStep, drawingFadeSeconds: state.interactionSettings.drawingFadeSeconds,
        drawingToolbar: state.interactionSettings.drawingToolbar, drawingsVisible: state.drawings?.visible !== false };
      draft = { ...baseline }; baselinePaths = host.paths(); paths = { ...baselinePaths }; discard.hidden = true; render(); dialog.showModal();
    } };
  }
  window.FramiloSettings = { create };
})();

// Standalone transport controls. Keep the timeline hit area independent of the popovers.
window.FramiloTransport = function createTransport(host, report) {
  const pane = document.querySelector('.player-pane');
  const make = (tag, name, text) => {
    const node = document.createElement(tag);
    node.className = name;
    if (text) node.textContent = text;
    return node;
  };
  const icon = path => '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>';
  const speaker = 'M3 9h4l5-4v14l-5-4H3z ';
  const audible = icon(speaker+'M16 8q4 4 0 8M19 5q7 7 0 14');
  const silent = icon(speaker+'M16 9l6 6m0-6-6 6');
  let active, options={...host.playbackPreferences()}, pending;
  function dismiss(restore) {
    if (!active) return;
    const {panel, button} = active;
    panel.hidden = true; button.setAttribute('aria-expanded','false');
    active = null; delete pane.dataset.adjusting;
    if (restore) button.focus({preventScroll:true});
  }
  function corner(side, title, glyph) {
    const area = make('div','fm-corner fm-'+side), button = make('button','fm-corner-trigger'), panel = make('div','fm-adjust');
    panel.id = 'fm-adjust-'+side; panel.hidden = true;
    panel.setAttribute('role','group');panel.setAttribute('aria-label',title);
    button.setAttribute('aria-controls',panel.id);button.setAttribute('aria-expanded','false');
    button.setAttribute('aria-label',title);button.innerHTML = glyph;
    button.onclick = () => {
      const closing = active?.area === area;
      dismiss(false); if (closing) return;
      active = {area,button,panel}; panel.hidden = false;
      pane.dataset.adjusting = side; button.setAttribute('aria-expanded','true');
    };
    area.addEventListener('keydown', e => {
      if (e.key === 'Escape') { dismiss(true); e.preventDefault(); }
      if (['Escape',' ','Enter','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) e.stopPropagation();
    });
    area.addEventListener('focusout', e => { if (active?.area === area && e.relatedTarget && !area.contains(e.relatedTarget)) dismiss(false); });
    area.append(button,panel);pane.append(area);
    return {area,button,panel};
  }
  const volume = corner('volume','音量',audible);
  const speed = corner('speed','倍速',icon('M3 18a10 10 0 1 1 18 0H3z M12 14l5-6M6 12h1m5-7v1'));
  const slider = make('input',''), mute = make('button','fm-mute');
  slider.type='range'; slider.min='0';slider.max='100';slider.step='1';
  slider.setAttribute('aria-label','播放音量');slider.setAttribute('aria-orientation','vertical');
  volume.panel.append(mute,slider);
  function reflect() {
    const {volume:value,muted} = options;
    slider.value=String(Math.round(value*100)); slider.style.setProperty('--volume',slider.value+'%');
    mute.type='button';mute.textContent=muted?'已静音':slider.value+'%';
    mute.title=muted?'取消静音，恢复至 '+slider.value+'%':'静音';
    mute.setAttribute('aria-label',muted?'取消静音':'静音'); mute.setAttribute('aria-pressed',String(muted));
    volume.button.innerHTML=muted||!value?silent:audible;
  }
  function commit() {
    clearTimeout(pending);
    try { options={...host.configurePlayback({volume:options.volume, muted:options.muted})}; }
    catch (error) { options={...host.playbackPreferences()};report(error); }
    reflect();
  }
  slider.oninput=()=>{
    options.volume=Number(slider.value)/100;
    if (options.volume>0) options.muted=false;
    host.previewVolume(options.volume,options.muted); reflect();
    clearTimeout(pending); pending=setTimeout(commit,160);
  };
  slider.onchange=commit;
  mute.onclick=()=>{ options.muted=!options.muted;commit(); };
  reflect();
  const rates=[2,1.5,1.25,1,.75,.5,.25].map(rate=>{
    const item=make('button','',rate+'×');
    item.onclick=async()=>{try { await host.player.setPlaybackRate(rate);dismiss(true); } catch(error){ report(error); }};
    speed.panel.append(item);return {item,rate};
  });
  document.addEventListener('pointerdown',e=>{ if (active && !active.area.contains(e.target)) dismiss(false); },true);
  window.addEventListener('blur',()=>dismiss(false));
  let lastRate,visible;
  return { dismiss, update(state) {
    const next=['paused','playing','seeking'].includes(state.state)&&!state.drawings?.draft&&!state.comments?.draft;
    if (visible!==next) { visible=next;volume.area.hidden=speed.area.hidden=!visible;if(!visible)dismiss(false); }
    const rate=state.playback?.transport?.rate||1;
    if (lastRate!==rate) {
      lastRate=rate; speed.button.setAttribute('aria-label','倍速 '+rate+'×');
      for(const row of rates)row.item.setAttribute('aria-pressed',String(row.rate===rate));
    }
  }};
};
window.FramiloConfirm = (title,message,accept,checkLabel) => new Promise(resolve=>{
  const dialog=document.createElement('dialog');
  dialog.className='fm-dialog';dialog.setAttribute('aria-label',title);
  function add(parent,tag,text){const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;}
  add(dialog,'strong',title);add(dialog,'p',message);
  let check;
  if(checkLabel){
    const label=add(dialog,'label',checkLabel);
    check=document.createElement('input');check.type='checkbox';check.style.width='auto';label.prepend(check);
  }
  const actions=add(dialog,'div','');actions.className='fm-dialog-actions';
  const no=add(actions,'button','取消'),yes=add(actions,'button',accept);
  no.onclick=()=>dialog.close();yes.onclick=()=>dialog.close('yes');
  dialog.onclose=()=>{resolve(dialog.returnValue==='yes'?{checked:!!check?.checked}:null);dialog.remove();};
  document.body.append(dialog);dialog.showModal();no.focus();
});
