'use strict';
const path = require('path');
const { createLibraryStore } = require('./library-store.cjs');
const { createLocalAdapter } = require('./local-adapter.cjs');
const { createOpenQueue } = require('./host-policy.cjs');
const core = name => require(path.join(__dirname, 'runtime', name));
async function registerForOpen(library, session, file, options) {
  const guard = () => { if (session.snapshot().comments?.draft || session.hasDrawingDraft()) throw Error('请先保存或取消当前标注，再打开视频。'); };
  guard();
  const row = options.expected?.id ? await library.openRegistered(options.expected.id, options) : await library.register(file, options);
  guard(); return row;
}
function createHostService(options) {
  const { dataRoot } = options;
  const storage = require('./library-store.cjs');
  if (options.binding) storage.verifyDirectory(require('fs'), dataRoot, options.binding);
  else storage.ensureRoot(require('fs'), dataRoot);
  const dataLease = options.dataLease || require('./write-lease.cjs').acquire({ root: dataRoot, name: 'session' });
  try { return buildService({ ...options, dataLease }); } catch (error) { dataLease(); throw error; }
}
function buildService({ proxies, playbackOptions, binding, dataRoot, cacheRoot, thumbnailRoot, tools, canvas, onChange, dataLease, opened, onMetadata, onOpenProgress = () => {} }) {
  const library = createLibraryStore({ root: dataRoot, opened, proxies, binding });
  const previews = require('./media-previews.cjs').createMediaPreviews({
    library, thumbnailRoot, ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe, onMetadata,
    currentFrames(row) {
      const source = session.snapshot().source;
      if (source?.id === row.id && source.sha256 === row.sha256 && source.filePath === row.filePath) return session.timelineFrames();
    },
    async readDuration(file, signal) {
      const result = await core('media-policy.cjs').probeDuration(tools.ffprobe, file, signal);
      return Number(result.format?.duration);
    },
    async readPresented(row, record) {
      const current = session?.snapshot();
      if (current?.source?.id !== row.id || current.source.sha256 !== row.sha256 || !['paused', 'playing'].includes(current.state)) return null;
      const frame = session.timelineFrames()?.[record.frame.ordinal];
      if (!frame || frame.id !== record.frame.id || frame.time !== record.frame.time) return null;
      const scratch = canvas.ownerDocument.createElement('canvas');
      const lease = await session.renderThumbnail(frame.time, scratch, { cacheOnly:true });
      try {
        const after = session.snapshot();
        if (!lease || lease.frameId !== frame.id || current.epoch !== after.epoch || after.source?.id !== row.id) return null;
        return Buffer.from(scratch.toDataURL('image/jpeg', .9).split(',')[1], 'base64');
      } finally { lease?.release(); }
    }
  });
  const preferences = core('preferences.cjs').createMemoryPreferences({ pluginRoot: dataRoot, defaultRamMiB: 4096 });
  const annotationStore = require('./local-drawings.cjs').createLocalDrawings({ library });
  let session, frames = null, closing = false, closeTask = null, cleaning = null, opening = 0;
  const adapter = createLocalAdapter({ library, getFrames: () => frames });
  const runtime = require('./runtime-service.cjs').createRuntime({ managedProxy: !!proxies, preferences, cacheRoot, tools, pluginRoot: path.resolve(__dirname, 'runtime'),
    createNativeBackend: core('native-backend.cjs').createNativeBackend, createTemporaryMedia: core('temporary-media.cjs').createTemporaryMedia,
    onBackground: () => { if (session && !closing) onChange(session.snapshot()); } });
  let loaded;
  if (proxies) runtime.cache.backgroundStatus = info => {
    const item=proxies.view(info.source,true);
    return { ...item, stage:item.error?'error':item.phase==='ready'?'idle':item.phase==='none'?'idle':'preparing',
      message:item.error||'', ready:0,total:info.frames.length,readyRanges:[] };
  };
  const media = { async prepare(source, options) {
    const info = await runtime.media.prepare(source, { ...options, fastIndex:true, sourceWindow: core('source-window.cjs'), verifiedHash: library.verifiedHash }); frames = info.frames;
    loaded={info,ask:options.requestDecision};return info;
  } };
  core('playback-common.js'); core('native-renderer.js');
  const { Player } = core('native-player.js');
  session = core('session.cjs').createSession({ resolveProxy:proxies?.resolve, eagleAdapter: adapter, media, cache: runtime.cache, annotationStore, memoryPreferences: preferences,
    createPreviewServices: () => ({}),
    createPlayer: options => { const memory = preferences.snapshot(); return new Player({ ...options, nativeRuntime: options.mediaInfo.nativeRuntime, canvas, frameIndex: core('frame-index.cjs'),
      continuousVideo: core('continuous-video.cjs'), output: playbackOptions?.preferences(), standaloneScrub: true, streamPlayback: preferences.gpuAcceleration() !== false, playingWindowBytes: 64 * 1024 ** 2, ramBytes: memory.ramBytes, compressedRamBytes: memory.compressedRamBytes, forwardPredecode: preferences.forwardPredecode(), gpuDrawing: preferences.gpuDrawing() }); },
    onChange(state) {
      previews.setPlaybackState(state.state);
      onChange(state);
    }
  });
  function watch(row, explicit) {
    if(!proxies || !loaded || loaded.info.source.id!==row.id)return;
    proxies.watch(row,loaded.info,loaded.ask,preferences.gpuAcceleration()!==false,explicit)
      .catch(error=>onChange({...session.snapshot(),proxyIssue:error.message}));
  }
  const queue = createOpenQueue(async ({ file, expected, separate, explicit }, signal) => {
    if (session.snapshot().comments?.draft || session.hasDrawingDraft()) throw Error('请先保存或取消当前标注，再打开视频。');
    let lastProgress = 0;
    onOpenProgress({ message: '正在校验视频身份…', stage: 'identity' });
    const row = await registerForOpen(library, session, file, { signal, expected, separate, onVerified: previews.rememberVerified, onProgress: value => {
      if (!signal.aborted && (Date.now() - lastProgress >= 80 || value.loaded === value.total)) { lastProgress = Date.now(); onOpenProgress({ ...value, message: '正在校验视频身份', stage: 'identity' }); }
    } });
    if (closing || signal.aborted) return { status: 'cancelled' };
    if (!row) return { status:'missing' };
    const current = session.snapshot();
    if (current.source?.id === row.id && current.source.sha256 === row.sha256 &&
        current.source.filePath === row.filePath && ['paused', 'playing'].includes(current.state)) {
      if (current.state === 'playing') await session.pause();
      watch(row, explicit);
      return { status: 'ready' };
    }
    adapter.select(row);
    onOpenProgress({ message: '正在准备视频画面与声音…', stage: 'prepare' });
    const cancel = () => { if (!closing) session.libraryChanged().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const result = await session.loadSelected({ trigger: 'local-file' });
      if (result.status === 'ready' && session.snapshot().source?.id === row.id) {
        library.rememberDuration(row.id, session.snapshot().duration);
        watch(row,explicit);
        previews.get(row.id, null, true).catch(() => {});
      }
      return result;
    }
    finally { signal.removeEventListener('abort', cancel); }
  });
  async function open(file, expected, { separate = false, explicit = true } = {}) {
    if (cleaning) throw Error('请等待视频缓存清理完成。');
    if ((!expected?.id || file !== null) && !core('media-policy.cjs').accepts(file, path.extname(file).slice(1))) throw Error('暂不支持此视频格式。');
    opening++;
    try { return await queue.open({ file, expected, separate, explicit }); }
    finally { if (--opening === 0) onOpenProgress(null); }
  }
  async function releasePlayback() {
    if (closing || opening || cleaning || session.snapshot().comments?.draft || session.hasDrawingDraft()) return;
    const result = await session.libraryChanged();
    if (result.status !== 'empty') return false;
    loaded = null; frames = null; return true;
  }
  function clearHomeCaches(park) {
    if (closing || opening || cleaning) throw Error('请等待当前视频操作完成。');
    cleaning = (async () => {
      await park();
      if (session.snapshot().comments?.draft || session.hasDrawingDraft()) throw Error('请先保存或取消当前标注。');
      const released = await session.libraryChanged();
      if (released.status !== 'empty') throw Error(released.error?.message || '视频仍在使用，缓存未清理。');
      loaded = null; frames = null;
      return runtime.clearAll();
    })().finally(() => { cleaning = null; });
    return cleaning;
  }
  function close() {
    if (closeTask) return closeTask;
    if (session.snapshot().comments?.draft || session.hasDrawingDraft()) return { status: 'cancelled' };
    const retry = closing; closing = true;
    closeTask = (async () => {
      if (cleaning) await cleaning.catch(() => {});
      // Invalidate preparation before waiting for the queue that owns it.
      const sessionClose = retry ? session.retryClose() : session.close(); runtime.beginClose();
      const [result] = await Promise.all([sessionClose, queue.close(), previews.close()]);
      if (result.status !== 'closed') throw Error(result.error?.message || '会话尚未关闭。');
      await runtime.close(); library.releaseWrites(); dataLease(); return { status: 'closed' };
    })();
    closeTask.catch(() => { closeTask = null; }); return closeTask;
  }
  return { library, session, open, close, retireStills:previews.retire, releasePlayback, clearHomeCaches, dataRoot, cacheRoot, preview: previews.get, thumbnailRoot };
}
module.exports = { createHostService, registerForOpen };
