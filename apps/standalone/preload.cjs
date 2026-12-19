'use strict';
// Privileged isolated world. Only named application operations cross the bridge.
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const path = require('node:path');
require('./runtime/drawing-erase.js');
const { createHostService } = require('./host-service.cjs');
const { createManager, createTakeover } = require('./proxy-manager.cjs');
const takeover=createTakeover();
let playbackOptions, proxies, previewChoice=0;
async function reloadPreview(row,quality) {
  const current=protectDraft(), state=current.session.snapshot();
  if (state.source?.id!==row.id || !['paused','playing'].includes(state.state))return {status:'superseded'};
  const result=await current.session.setPlaybackSettings({ramMiB:state.memorySettings.ramMiB,previewQuality:quality},'proxy-switch');
  if (result.status==='ready' && state.state==='playing' && current===service &&
      current.session.snapshot().source?.id===row.id && !hidden) await current.session.play();
  return result;
}
function enablePreview(current,row) {
  const token=proxies.view(row).token;
  return takeover.start(current.session,row,token,()=>{
    if(current!==service||hidden||changingPaths||closingLink)return false;
    const view=proxies.view(row);
    return view.enabled&&view.token===token;
  });
}
function createProxies() {
  return createManager({
    options:playbackOptions,tools:configuration.tools,cacheRoot:configuration.cacheRoot,
    notify(id,changed) {
      if(!service || closingLink || changingPaths)return;
      if(changed)libraryListener?.();
      const state=service.session.snapshot();
      if(state.source?.id===id)listener?.(state);
    },
    takeover:row=>service&&enablePreview(service,row)
  });
}
async function choosePreview(value) {
  const current=protectDraft(), state=current.session.snapshot(), row=state.source;
  if(!row||changingPaths||closingLink)return {status:'superseded'};
  const before=proxies.view(row);
  const toggle=value==='proxy-on'||value==='proxy-off';
  if(toggle&&before.phase!=='ready')return {status:'superseded'};
  if(!toggle&&!['720p','1080p','1440p','2160p'].includes(value))throw Error('无效画质。');
  const use=value==='proxy-on'||value==='1080p'&&before.phase==='ready';
  if(!['paused','playing'].includes(state.state)&&!(use&&state.state==='seeking'))return {status:'superseded'};
  const choice=++previewChoice;
  if(!use)takeover.cancel();
  if(before.phase==='ready'&&before.enabled!==use)proxies.enabled(row,use);
  proxies.override(row);
  try {
    const result=use?await enablePreview(current,row):await reloadPreview(row,toggle?undefined:value);
    if(choice!==previewChoice||current!==service||result.status==='superseded')return {status:'superseded'};
    if(result.status!=='ready')throw Error(result.error?.message||result.message||'无法切换画质，请重试。');
    return result;
  } catch(error) {
    if(choice!==previewChoice||current!==service)return {status:'superseded'};
    if(before.phase==='ready'&&proxies.view(row).token===before.token)proxies.enabled(row,before.enabled&&!use);
    proxies.override(row,false);throw error;
  }
}
async function proxyAction(id,action,token) {
  const current=protectDraft();
  if(changingPaths||sourceWork||closingLink)throw Error('请等待当前操作完成。');
  const row=current.library.gallery().media.find(r=>r.id===id);
  if(!row || row.proxy.token!==token)throw Error('视频状态已变化，请重新查看封面。');
  const state=current.session.snapshot();
  const playing=state.source?.id===id;
  if(playing&&['toggle','delete'].includes(action)){
    if(!['playing','paused'].includes(state.state))throw Error('请等待视频准备完成。');
    if(action==='toggle')return choosePreview(row.proxy.enabled?'proxy-off':'proxy-on');
    if(state.playback?.proxyActive)await choosePreview('proxy-off');
  }
  await proxies.action(row,action,token,state.gpuAcceleration!==false);
  return {status:'applied'};
}
let service, configuration, listener = null, closeListener = null, dropListener = null, windowListener = null, openProgressListener = null, libraryListener = null;
const { createPathPreferences, migrateData, overlaps } = require('./storage-paths.cjs');
const approvedDirectories = new Set();
const opened = new Set(), candidates = new Map();
let sourceWork;
let confirmSameName;
let doubleClickMs = 500;
ipcRenderer.on('framilo:double-click-time', (_event, value) => { doubleClickMs = value; });
let exchange, exchangeLibrary, checkpoint;
const playbackCheckpoint = () => checkpoint ||= require('./playback-checkpoint.cjs').createPlaybackCheckpoint(configuration.profile);
async function park(current) {
  const state = current.session.snapshot();
  if (['playing', 'paused', 'seeking'].includes(state.state)) {
    await current.session.pause();
    playbackCheckpoint().remember(current.session.snapshot());
  }
}
async function resumePlayer() {
  keepForeground(); await idled;
  const current = protectDraft();
  const active = current.session.snapshot();
  if (active.source && ['playing', 'paused', 'seeking'].includes(active.state)) {
    await park(current);
    if(!active.playback?.proxyActive&&proxies.view(active.source).enabled)return enablePreview(current,active.source);
    return { status: 'ready' };
  }
  const library = current.library.gallery();
  const row = library.media.find(media => media.id === library.lastOpened);
  if (!row) return { status: 'cancelled', reason: 'no-source' };
  const position = playbackCheckpoint().read(row);
  const result = await openStored(current, row, false);
  if (!position || result.status !== 'ready') return result;
  const state = current.session.snapshot();
  if (current !== service || state.source?.id !== row.id) return { status: 'superseded' };
  const frame = current.session.timelineFrames()?.[position.frameOrdinal];
  if (!frame || frame.id !== position.frameId || frame.time !== position.time) throw Error('无法核对上次停留的帧。');
  const located = await current.session.seek(position.time, { index: position.frameOrdinal, kind: 'resume', final: true });
  if (!['drawn', 'reused'].includes(located?.status)) return located || { status: 'error' };
  const restored = current.session.snapshot();
  if (restored.source?.id !== row.id || restored.playback?.frameId !== position.frameId || restored.state !== 'paused') throw Error('未能恢复到上次停留的帧。');
  return result;
}
function exchangeService() { const library = ready().library; if (exchangeLibrary !== library) { exchange = require('./annotation-exchange.cjs').createExchange(library); exchangeLibrary = library; } return exchange; }
function protectDraft() {
  const current = ready();
  if (current.session.snapshot().comments?.draft || current.session.hasDrawingDraft()) {
    throw Object.assign(Error('请先保存或取消当前标注。'), { code: 'FRAMILO_DRAFT_ACTIVE' });
  }
  return current;
}
async function runSourceWork(action) {
  if (sourceWork || changingPaths || closingLink) throw Error('请等待当前存储操作完成。');
  const current = protectDraft(), controller = new AbortController();
  const task = Promise.resolve().then(() => action(current, controller.signal));
  sourceWork = { controller, task };
  try { return await task; }
  finally { sourceWork = null; }
}
const start = (settings, dataLease) => createHostService({ ...settings, proxies, playbackOptions, dataLease, opened, canvas: document.getElementById('picture'), onChange: state => listener?.(state), onMetadata: () => libraryListener?.(), onOpenProgress: value => openProgressListener?.(value) });
function ready() { if (!service) throw Error('应用尚未准备完成。'); return service; }
let eagleSync, eagleService, linkTimer, syncError, closingLink = false, exitTask;
let hidden = false, hiddenEpoch = 0, idleTimer, idled, restoreAfterIdle = false;
function keepForeground() {
  hidden = false; proxies?.visible(true); hiddenEpoch++; clearTimeout(idleTimer);
}
ipcRenderer.on('framilo:visible', async (_, restore) => {
  keepForeground();
  const epoch=hiddenEpoch;
  await idled;
  if (!restore || closingLink || epoch!==hiddenEpoch || hidden || !service) return;
  if(!restoreAfterIdle){
    const state=service.session.snapshot();
    if(state.source && state.state==='paused' && !state.playback?.proxyActive && proxies.view(state.source).enabled)
      await enablePreview(service,state.source).catch(error=>dropListener?.({status:'invalid',message:error.message}));
    return;
  }
  restoreAfterIdle = false;
  await resumePlayer().catch(error => dropListener?.({status:'failed',message:error.message}));
});
async function hideWindow(restorePlayer) {
  const current = ready(), epoch = ++hiddenEpoch;
  await ipcRenderer.invoke('framilo:hide');
  if (epoch !== hiddenEpoch) return { status:'superseded' };
  hidden = true; takeover.cancel(); proxies?.visible(false);
  const parked = park(current).catch(() => {});
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!hidden || epoch !== hiddenEpoch || current !== service || changingPaths || closingLink) return;
    idled = parked.then(() => {
      if (hidden && epoch === hiddenEpoch && current === service) {
        return current.releasePlayback().then(released => { restoreAfterIdle = released && restorePlayer; });
      }
    }).catch(() => {}).finally(() => { idled = null; });
  }, 30000);
  return { status:'hidden' };
}
function linkage() {
  const current = ready();
  if (eagleService !== current) {
    eagleService = current;
    eagleSync = require('./eagle-sync.cjs').createSync({ profile: configuration.profile,
      version: configuration.version, library: current.library,
      legacyPluginRoots: [path.join(configuration.profile,'legacy-eagle'), path.resolve(__dirname,'../../plugin'), path.resolve(__dirname,'../eagle-plugin/runtime'),
        ...(process.env.APPDATA ? ['EVAVIDEOANALYSIS20261011','65709e49-3320-4c75-8925-526e55dd0ecb'].map(id => path.join(process.env.APPDATA,'Eagle','Plugins',id)) : [])],
      eagleDragRoot: process.env.APPDATA && path.join(process.env.APPDATA,'Eagle','eagle-temp'),
      protect() {
        if (closingLink || protectDraft() !== current) throw Error('数据位置已变化或应用正在关闭，稍后再同步标注。');
      },
      changed() { libraryListener?.(); current.session.refreshDrawings(); current.session.refreshComments().catch(() => {}); }
    });
  }
  return eagleSync;
}
async function pollEagle() {
  if (!service || changingPaths || closingLink || sourceWork) return;
  try {
    const state = await linkage().refresh();
    const message = state?.reason;
    if (message && syncError !== message) dropListener?.({ status: 'invalid', message });
    syncError = message;
  } catch (error) {
    if (syncError !== error.message) dropListener?.({ status: 'invalid', message: error.message });
    syncError = error.message;
  }
}
async function openStored(current, row, explicit=true) {
  let linked;
  if (row.filePath && !row.missing && require('node:fs').existsSync(row.filePath)) {
    linked = await linkage().openFile(row.filePath, row.id);
    if (current !== service) return { status: 'superseded' };
    if (linked && linked.id !== row.id) throw Error('视频身份已变化，请重新打开对应的封面。');
  }
  const result = await current.open(row.filePath, row, {explicit});
  if (current === service && result?.status === 'ready' && !linked) linkage().deactivate();
  return result;
}
window.addEventListener('focus', pollEagle);
const storageKeys = ['dataRoot', 'cacheRoot'];
let changingPaths = false;
async function changePaths(proposed, restorePlayback = false) {
  if (sourceWork) throw Error('请等待当前标注导入或定位操作完成。');
  if (eagleSync?.pending()) throw Error('请等待 Eagle 标注同步完成。');
  const current = protectDraft();
  if(Object.keys(proposed).some(key=>!storageKeys.includes(key)))throw Error('只可指定标注与缓存目录。');
  const value = Object.fromEntries(storageKeys.map(key => [key, proposed[key] ?? current[key]]));
  const changed = storageKeys.filter(key => !pathEquals(value[key],current[key]));
  if (!changed.length) return { status: 'applied' };
  const moving=changed.includes('cacheRoot');
  for (const key of changed) {
    if (!approvedDirectories.has(value[key])) throw Error('请通过目录选择器选择保存路径。');
    if(storageKeys.some(other=>overlaps(current[other],value[key])))throw Error('新目录不能与当前使用的目录相同或嵌套。');
  }
  if (overlaps(value.dataRoot,value.cacheRoot))throw Error('标注与缓存目录必须分离。');
  value.thumbnailRoot=path.join(value.cacheRoot,'thumbnails');
  const {ensureWritableDirectory,migrateThumbnails,retireStills}=require('./thumbnail-store.cjs');
  if(moving)ensureWritableDirectory(value.cacheRoot);
  const prefs=createPathPreferences(configuration),previous=prefs.snapshot();
  let saved=false,closed=false,migration,copied,retained=0;
  const rows=current.library.snapshot().media;
  await park(current);
  try {
    await proxies.freeze();
    if(closingLink)throw Error('退出期间不切换存储位置。');
    if ((await current.close()).status !== 'closed') throw Error('请先保存或取消当前标注。');
    // Keep the closed session readable for UI observers until replacement.
    closed=true;
    if (moving){
      copied=migrateThumbnails(current.thumbnailRoot,value.thumbnailRoot);
      migration=await proxies.migrate(value.cacheRoot);
    }
    const activate = (_receipt, dataLease) => {
      const next={...configuration,...value};
      prefs.save(value);saved=true;
      service=start(next,dataLease);configuration=next;
    };
    if (changed.includes('dataRoot')) migrateData({source:current.dataRoot,target:value.dataRoot,activate});
    else activate();
  } catch(error) {
    if(saved)prefs.save(previous);
    if(closed)service=start(configuration);
    listener?.(service.session.snapshot());
    if(restorePlayback)await resumePlayer().catch(()=>{});
    throw Error('尚未切换存储位置。'+error.message);
  }
  // Let the restored session resolve the new files before the next job starts.
  if(migration)proxies.activate(migration);
  listener?.(service.session.snapshot());
  if(migration){
    retained=retireStills(current.thumbnailRoot,rows,[],copied)+migration.old.blocked.size;
    for(const item of migration.moved){
      try{await migration.store.validate(migration.store.items.get(item.id));await migration.old.remove(item);}
      catch{retained++;}
    }
  }
  if(restorePlayback)await resumePlayer();
  return {status:'applied',message:retained?'缓存已切换，旧位置有 '+retained+' 项无法安全清理，已保留。':'已切换存储位置。'};
}
function pathEquals(a,b){return path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();}
const playerMethods = ['snapshot', 'memorySnapshot', 'cacheCoverageSnapshot', 'timelineFrames', 'annotationFrame', 'loopFrameAt', 'hasDrawingDraft',
  'play', 'pause', 'toggle', 'seek', 'step', 'setPlaybackRate', 'setLoopPoint', 'setLoopEnabled', 'clearLoop', 'applyLoopRange',
  'beginComment', 'chooseComment', 'editComment', 'deleteComment', 'setCommentText', 'saveComment', 'cancelComment', 'checkComment', 'refreshComments', 'setCommentsVisible', 'seekComment',
  'beginDrawing', 'confirmDrawingClear', 'cancelDrawingClear', 'confirmCommentDelete', 'setDrawingObjects', 'touchDrawing', 'setDrawingNote', 'saveDrawing', 'cancelDrawing', 'setDrawingsVisible', 'setDrawingStyles',
  'prioritizeRecords', 'answerDecision', 'setMemoryMiB', 'setPlaybackSettings', 'setDrawingToolbar', 'clearOtherCaches', 'retry'];
const player = Object.fromEntries(playerMethods.map(name => [name, (...args) => ready().session[name](...args)]));
player.timelineTimes = () => {
  const frames = ready().session.timelineFrames();
  return frames ? Float64Array.from(frames, frame => frame.time) : null;
};
for (const name of ['saveComment', 'saveDrawing', 'confirmCommentDelete', 'confirmDrawingClear', 'deleteComment', 'checkComment']) {
  player[name] = async (...args) => {
    const current = ready();
    const before = current.session.snapshot();
    const mediaId = before.source?.id;
    const result = await current.session[name](...args);
    if (service === current && mediaId && result?.status === 'saved') {
      libraryListener?.();
      void pollEagle();
      const row = current.library.snapshot().media.find(item => item.id === mediaId);
      const saved = row?.records.find(item => !item.deleted && (item.id === result.commentId || item.drawingId === before.drawings?.draft?.noteId && !!item.drawingId));
      if (saved) current.preview(mediaId, saved.id, true).catch(() => {});
    }
    return result;
  };
}
contextBridge.exposeInMainWorld('framilo', {
  initialAppearance: process.argv.includes('--framilo-appearance=light') ? 'light' : 'dark',
  setAppearance: value => ipcRenderer.invoke('framilo:set-appearance', value),
  async initialize() {
    if (!service) {
      configuration = await ipcRenderer.invoke('framilo:configuration');
      configuration={...configuration,...createPathPreferences(configuration).consolidate()};
      playbackOptions = require('./playback-options.cjs').createOptions(configuration.profile);
      proxies = createProxies();
      // Retry just the unopened service. Keep the original queued open request,
      // UI listeners and proxy manager, and never retry an annotation write.
      while (!service) {
        try { service = start(configuration); }
        catch (error) {
          if (!error.leaseFailure || !await ipcRenderer.invoke('framilo:startup-lease', error.leaseFailure)) throw error;
        }
      }
      linkTimer ||= setInterval(pollEagle, 4000);
    }
    return ready().session.snapshot();
  },
  previewVolume(volume, muted) {
    if (Number.isFinite(volume) && volume>=0 && volume<=1 && typeof muted==='boolean') ready().session.setOutput({volume,muted});
  },
  playbackPreferences: () => playbackOptions.preferences(),
  proxyAction, choosePreview,
  proxyUsage: () => proxies.usage(),
  async pendingExit(quit) {
    if(!quit&&configuration.stayResident)return 0;
    const count=proxies.pending();
    if(count&&quit)await ipcRenderer.invoke('framilo:exit-prompt');
    return count;
  },
  configurePlayback(patch) {
    const options = playbackOptions.configure(patch);
    proxies.configure();ready().session.setOutput(options);
    return options;
  },
  player,
  resumePlayer,
  parkPlayer: () => park(protectDraft()),
  isReady: () => !!service,
  doubleClickDelay: () => doubleClickMs,
  subscribe(callback) { listener = callback; return () => { listener = null; }; },
  onClose(callback) { closeListener = callback; },
  onDrop(callback) { dropListener = callback; },
  onSameName(callback) { confirmSameName = callback; },
  async clearVideoCaches(retainCurrent,includeProxies=false) {
    if (changingPaths||sourceWork||closingLink) throw Error('请等待存储操作完成。');
    const current = protectDraft();
    const except=retainCurrent?current.session.snapshot().source?.id:null;
    changingPaths=true;
    try{
      await proxies.freeze();
      const result=await (retainCurrent?current.session.clearOtherCaches():current.clearHomeCaches(()=>park(current)));
      if (includeProxies&&['cleared','unchanged'].includes(result.status)){
        const before=proxies.usage();
        await proxies.clear(except);
        if(proxies.usage()<before){libraryListener?.();return {status:'cleared',message:'已清理视频缓存和可安全移除的代理。'};}
      }
      libraryListener?.();
      return result;
    }finally{changingPaths=false;proxies.resume();}
  },
  onWindow(callback) { windowListener = callback; },
  onLibraryChanged(callback) { libraryListener = callback; },
  onOpenProgress(callback) { openProgressListener = callback; },
  uiReady: () => ipcRenderer.invoke('framilo:ui-ready'),
  uiFailed: () => ipcRenderer.invoke('framilo:ui-failed'),
  async chooseVideo() { const file = await ipcRenderer.invoke('framilo:choose-video'); return file ? openVideo(file) : { status: 'cancelled' }; },
  async openMedia(id, time = null, ordinal) {
    const row = ready().library.snapshot().media.find(m => m.id === id);
    if (!row) throw Error('视频记录不存在。');
    const result = await openStored(ready(), row);
    if (time !== null && result.status === 'ready') {
      const session = ready().session;
      if (session.snapshot().source?.id !== id) return { status: 'superseded' };
      const located = await session.seek(time, { index: ordinal ?? undefined, kind: 'annotation', final: true });
      if (located?.status === 'superseded' || located?.status === 'error' || located?.status === 'cancelled') return located;
    }
    return result;
  },
  library: () => ready().library.gallery(),
  preview: (id, recordId, regenerate) => ready().preview(id, recordId, false, regenerate === true),
  async refreshLibrary() { const { library } = ready(); return library.gallery(await library.refreshAvailability()); },
  organize: (id, patch) => ready().library.organize(id, patch),
  removeVideo: (id, revision, token) => runSourceWork(async current => {
    if (eagleSync?.pending()) await eagleSync.pending();
    if (current.session.snapshot().source?.id === id) {
      if (!await current.releasePlayback()) throw Error('视频仍在使用，请稍后重试。');
      eagleSync?.deactivate();
    }
    const row=current.library.snapshot().media.find(r=>r.id===id);
    const removed=current.library.removeVideo(id, revision, token);
    if(removed){
      playbackCheckpoint().forget(row);
      current.retireStills([row],current.library.snapshot().media.filter(other=>other.id!==id));
      await proxies.forget(row);
    }
    return removed;
  }),
  async clearMissingRecords(id, revision) {
    if (sourceWork) throw Error('请等待当前标注导入或定位操作完成。');
    const current = ready();
    if (current.session.snapshot().comments?.draft || current.session.hasDrawingDraft()) throw Error('请先保存或取消当前标注。');
    if (current.session.snapshot().source?.id === id) await current.session.libraryChanged();
    return current.library.clearMissingRecords(id, revision);
  },
  async locateMedia(id) {
    return runSourceWork(async (current, signal) => {
      candidates.clear();
      const directory = await ipcRenderer.invoke('framilo:choose-directory');
      if (!directory || signal.aborted) return { status: 'cancelled' };
      const result = await current.library.locate(id, directory, { signal });
      if (result.status === 'choose') candidates.set(id, result.files);
      return result;
    });
  },
  async relink(id, choice) {
    return runSourceWork(async (current, signal) => {
      const file = choice === undefined ? await ipcRenderer.invoke('framilo:choose-video') : candidates.get(id)?.[choice];
      if (!file || signal.aborted) return null;
      const row = await current.library.relink(id, file, { signal });
      candidates.delete(id);
      return row;
    });
  },
  async thumbnail(time) {
    const canvas = document.createElement('canvas'), lease = await ready().session.renderThumbnail(time, canvas);
    try { return lease ? canvas.toDataURL('image/jpeg', .85) : null; } finally { lease?.release(); }
  },
  paths: () => ({ dataRoot: ready().dataRoot, cacheRoot: ready().cacheRoot }),
  async chooseImport() { protectDraft(); const text = await ipcRenderer.invoke('framilo:choose-import'); return text === null ? null : exchangeService().inspect(text); },
  cancelImport() { exchange?.cancel(); },
  async confirmImport(token) {
    return runSourceWork(async (current, signal) => {
      const pending = exchangeService();
      await current.session.libraryChanged();
      protectDraft();
      return pending.confirm(token, { signal, protect: protectDraft });
    });
  },
  async exportAnnotations(id) {
    const library = protectDraft().library, bundle = require('./annotation-exchange.cjs').exportBundle(library, id);
    const result = await ipcRenderer.invoke('framilo:export-annotations', JSON.stringify(bundle)); return { ...result, media: bundle.media.length };
  },
  async chooseDirectory() { const value = await ipcRenderer.invoke('framilo:choose-directory'); if (value) approvedDirectories.add(value); return value; },
  async changeDirectory(key, restorePlayback = false) {
    if (!storageKeys.includes(key)) throw Error('未知存储位置。');
    if (changingPaths || sourceWork) throw Error('请等待当前存储操作完成。');
    changingPaths = true;
    try {
      protectDraft();
      const target = await ipcRenderer.invoke('framilo:choose-directory', key);
      if (!target) return { status: 'cancelled' };
      approvedDirectories.add(target);
      const result = await changePaths({ [key]: target }, restorePlayback);
      if (result.status === 'applied') libraryListener?.();
      return result;
    } finally { changingPaths = false; proxies.resume(); }
  },
  async applySettings(changes, newPaths) {
    const current = protectDraft();
    const applied = await current.session.setPlaybackSettings(changes);
    if (!['applied', 'ready'].includes(applied.status)) throw Error(applied.error?.message || '当前视频未能应用设置，路径尚未切换。');
    if (changes.drawingsVisible !== undefined && changes.drawingsVisible !== current.session.snapshot().drawings.visible) {
      const visible = current.session.setDrawingsVisible(changes.drawingsVisible);
      if (visible.status !== 'saved') throw Error(visible.message || '圈画显示设置未保存。');
    }
    if(!newPaths)return { status: 'applied' };
    if(changingPaths||closingLink)throw Error('请等待当前存储操作完成。');
    changingPaths=true;
    try { return await changePaths(newPaths); }
    finally { changingPaths=false;proxies.resume(); }
  },
  windowAction: (action, value) => ipcRenderer.invoke('framilo:window', action, value),
  async close(quit = false, restorePlayer = false) {
    if(changingPaths){if(quit)await ipcRenderer.invoke('framilo:exit-cancelled');throw Error('正在处理存储操作，完成后可退出。');}
    if (service && (service.session.hasDrawingDraft() || service.session.snapshot().comments?.draft)) {
      if (quit) await ipcRenderer.invoke('framilo:exit-cancelled');
      return { status:'cancelled' };
    }
    if (!quit && configuration?.stayResident && service) return hideWindow(restorePlayer);
    if (exitTask) return exitTask;
    keepForeground(); closingLink = true;
    exitTask = (async () => {
      await idled;
      if (sourceWork) { sourceWork.controller.abort(); await sourceWork.task.catch(() => {}); }
      await eagleSync?.pending()?.catch(() => {});
      if (service) await park(service).catch(() => {});
      if(service){
        await proxies.freeze(true);
        const transient=service.library.gallery().media.filter(row=>row.transient);
        await service.releasePlayback();
        for(const row of transient){playbackCheckpoint().forget(row);await proxies.forget(row);}
        const ids=new Set(transient.map(row=>row.id));
        service.retireStills(transient,service.library.snapshot().media.filter(row=>!ids.has(row.id)));
        service.library.dropTransient(ids);
      }
      const result = service ? await service.close() : { status:'closed' };
      if (result.status === 'closed') { clearInterval(linkTimer); await ipcRenderer.invoke('framilo:closed'); }
      else if (quit) await ipcRenderer.invoke('framilo:exit-cancelled');
      return result;
    })();
    try { return await exitTask; }
    catch (error) { if (quit) await ipcRenderer.invoke('framilo:exit-cancelled'); throw error; }
    finally { exitTask = null; closingLink = false; proxies?.resume(); }
  },
  cancelExit: () => ipcRenderer.invoke('framilo:exit-cancelled')
});
ipcRenderer.on('framilo:close-request', async (_, quit, returningToPlugin) => {
  if (!service) return ipcRenderer.invoke('framilo:closed');
  if (closeListener) return closeListener(quit,returningToPlugin);
});
let incomingOpen = 0;
async function openVideo(file, isCurrent = () => true) {
  keepForeground(); await idled;
  if (!isCurrent() || closingLink) return { status:'superseded' };
  restoreAfterIdle = false;
  const current = ready();
  return require('./incoming-video.cjs').openIncoming(current, linkage(), file, {
    isCurrent: () => isCurrent() && service === current && !closingLink && !changingPaths,
    confirm: details => confirmSameName?.(details) ?? false
  });
}
async function openRequest(file) {
  const id = ++incomingOpen;
  dropListener?.({ status: 'starting' });
  try {
    const result = await openVideo(file, () => id === incomingOpen);
    if (result?.status === 'no-eagle-selection') {
      if (id === incomingOpen) dropListener?.({ status:'failed', message:'请在 Eagle 中选择一个视频。' });
      return;
    }
    if (id !== incomingOpen || ['cancelled', 'superseded'].includes(result?.status)) return;
    if (result?.status !== 'ready') throw Error(result?.error?.message || '视频未能打开。');
    dropListener?.({ status: 'ready' });
  } catch (error) {
    if (id === incomingOpen) dropListener?.({ status: 'failed', message: error.message });
  }
}
ipcRenderer.on('framilo:open-request', (_event, file) => openRequest(file));
ipcRenderer.on('framilo:window-state', (_event, state) => windowListener?.(state));
ipcRenderer.on('framilo:host-error', (_event, message) => dropListener?.({ status: 'invalid', message }));
window.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); });
window.addEventListener('drop', async event => {
  if (event.defaultPrevented || event.dataTransfer?.types.includes('application/x-framilo-media')) return;
  const files = [...(event.dataTransfer?.files || [])]; if (!files.length) return;
  event.preventDefault();
  try {
    if (files.length !== 1) throw Error('请一次打开一个视频。');
    const file = webUtils.getPathForFile(files[0]); if (!file) throw Error('未取得本地视频路径。');
    await openRequest(file);
  } catch (error) { dropListener?.({ status: 'invalid', message: error.message }); }
});
