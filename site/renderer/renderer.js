(async function () {
  'use strict';
  const host = window.framilo;
  const error = document.createElement('p'); error.className = 'fm-error'; error.hidden = true; error.setAttribute('role', 'alert'); document.body.append(error);
  window.framiloErrors = [];
  let reported;
  function report(value) { reported=value; error.hidden = !value; error.textContent = value?.message || value || ''; if (value) window.framiloErrors.push(error.textContent); }
  if (!host) { report('独立应用宿主接口尚未加载。'); return; }
  document.body.dataset.glass = host.initialAppearance;
  let themeTimer;
  const appearance = {
    get: () => document.body.dataset.glass,
    set(value) {
      if (value === this.get()) return;
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        clearTimeout(themeTimer);
        document.body.dataset.themeFade = '';
        themeTimer = setTimeout(() => delete document.body.dataset.themeFade, 200);
      }
      document.body.dataset.glass = value;
      host.setAppearance(value).catch(report);
    }
  };
  const notify = window.FramiloManagement.createNotice();
  let management, ui, opening, switchingView = false, cleaningCaches = false;
  const loading = document.createElement('section'); loading.className = 'fm-opening'; loading.hidden = true; loading.setAttribute('role', 'status');
  const loadingText = document.createElement('p'), loadingBar = document.createElement('progress'); loadingBar.max = 1; loading.append(loadingText, loadingBar); document.body.append(loading);
  function progress(value) {
    loading.hidden = !value; if (!value) return;
    const ratio = value.total > 0 && Number.isFinite(value.loaded) ? Math.min(1, value.loaded / value.total) : null;
    loadingText.textContent = (value.message || '正在准备视频…').replace('正在读取 Eagle 选中的视频', '正在读取视频信息') + (ratio === null ? '' : ' ' + Math.round(ratio * 100) + '%');
    if (ratio === null) loadingBar.removeAttribute('value'); else loadingBar.value = ratio;
  }
  let transport, resumeQuality = false, latest;
  let activeClose = null;
  async function close(quit = false,returningToPlugin=false) {
    if (activeClose) { if (quit === true) activeClose.quit = true; return; }
    transport?.dismiss(false);
    const request = activeClose = { quit:quit === true };
    try {
      if (!host.isReady()) { await host.close(request.quit); return; }
      if (ui?.hasAnnotationPrompt()) { if (request.quit) await host.cancelExit(); return; }
      const state = host.player.snapshot();
      if (state.comments?.draft) { if (request.quit) await host.cancelExit(); report('请先保存或取消当前文字标注。'); return; }
      if (state.drawings?.draft && !await ui.confirmDrawingExit()) { if (request.quit) await host.cancelExit(); return; }
      const pending=returningToPlugin?0:await host.pendingExit?.(request.quit);
      if(pending && !await window.FramiloConfirm('退出并取消生成？','还有 '+pending+' 个已确认的代理任务。退出会取消生成和排队，保留视频记录和已完成的代理。','退出并取消')){
        if(request.quit)await host.cancelExit();return;
      }
      await host.close(request.quit, isPlayerActive());
    } catch (e) { report(e); }
    finally { activeClose = null; }
  }
  function settings() {
    ui.toggleSettings();
  }
  function opened(request) { return opening.open(request); }
  const workspace = document.querySelector('.workspace');
  const isPlayerActive = () => document.body.dataset.framiloView === 'player';
  let windowMotion;
  function animateWindowRestore() {
    windowMotion?.cancel();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const surface = isPlayerActive() ? workspace.querySelector('.player-pane') : management?.root.querySelector('.fm-body');
    if (!surface) return;
    windowMotion = surface.animate([{ translate: '0 -14px' }, { translate: '0 0' }], { duration: 180, easing: 'ease-out' });
  }
  async function windowCommand(action, value) {
    if (action === 'close') return close();
    if (action === 'minimize') windowMotion?.cancel();
    return host.windowAction(action, value).catch(report);
  }
  function syncView(playing) {
    const changed = isPlayerActive() !== playing;
    if (changed) windowMotion?.cancel();
    workspace.inert = !playing;
    document.body.dataset.framiloView = playing ? 'player' : 'home';
    if (changed) window.dispatchEvent(new Event('framilo-view-change'));
  }
  const canLeave = () => window.FramiloOpenFlow.canLeavePlayer(host.player.snapshot());
  function draftBlocked() {
    const message = '请先保存或取消当前标注。';
    if (!ui.draftBlocked(message)) report(message);
  }
  async function showHome() {
    syncView(false);
    await management.show();
  }
  async function returnHome() {
    try {
      if (!canLeave()) { draftBlocked(); return; }
      await host.parkPlayer();
      await showHome();
    } catch (error) { report(error); }
  }
  async function switchView() {
    if (cleaningCaches) return;
    if (switchingView || !canLeave()) {
      if (!canLeave()) draftBlocked();
      return;
    }
    switchingView = true;
    try {
      ui.closeSettings();
      if (document.body.dataset.framiloView === 'player') {
        await returnHome();
      } else if (host.player.snapshot().source && ['paused', 'playing', 'seeking'].includes(host.player.snapshot().state)) {
        const result = await host.resumePlayer();
        if (result.status === 'ready') showPlayer();
      } else {
        await opened(async () => {
          const result = await host.resumePlayer();
          return result.reason === 'no-source' ? host.chooseVideo() : result;
        });
      }
    } catch (error) { report(error); }
    finally { switchingView = false; }
  }
  const controls = document.createElement('div');
  controls.className = 'fm-shell-controls';
  document.body.append(controls);
  const showPlayer = () => { management.hide(); syncView(true); };
  try {
    syncView(false);
    const selectPreview=window.FramiloOpenFlow.createPreviewSelection({
      host,isPlayerActive,report,clear:failure=>{if(reported===failure)report(null);},
      switching:choice=>ui.previewSwitch(choice)
    });
    ui = window.EVAUI.createUI({
      hostAction: windowCommand,
      isPlayerActive,
      standalone: {
        mount: controls, switchView, appearance,
        isPlayerActive,
        notify, report,
        async clearCaches() {
          const confirmed=await window.FramiloConfirm('清除视频缓存？',isPlayerActive()?
            '保留当前视频、标注和持久缩略图。等待已确认的生成完成，停止自动生成。':
            '保留标注和持久缩略图。等待已确认的生成完成，停止自动生成。','清除','同时删除已保留的代理');
          if(!confirmed)return {status:'cancelled',message:'已取消清理。'};
          cleaningCaches = true;
          try { return await host.clearVideoCaches(isPlayerActive(),confirmed.checked); }
          finally { cleaningCaches = false; }
        },
        category: event => management?.toggleCategories(event),
        categoryDrop: event => management?.revealDrop(event),
        onSettingsOpen: () => {
          resumeQuality = host.isReady() && host.player.snapshot().state === 'playing';
          return management?.prepareSettings();
        },
        previewDetails: () => isPlayerActive() ? latest?.preview : null,
        proxyState: () => ({ready:latest?.proxyPreparation?.phase==='ready',active:!!latest?.playback?.proxyActive}),
        proxyOptions: host.playbackPreferences,
        proxyUsage: host.proxyUsage,
        setProxyOptions(patch){try{return host.configurePlayback(patch);}catch(error){report(error);return host.playbackPreferences();}},
        chooseQuality(value) {
          const resume=resumeQuality;resumeQuality=false;
          return selectPreview(value,resume);
        },
        exchange: () => management?.showExchange(),
        occupied: () => document.querySelector('.fm-records:not([hidden])')?.clientWidth || 0,
        paths: () => host.paths(),
        async choose(key) {
          if (cleaningCaches) return;
          try {
            if(key==='cacheRoot'&&!await window.FramiloConfirm('更换缓存位置？',
              '自动任务将停止，当前已确认的代理完成后，与其他代理、缩略图一起迁移。切换并验证后会清理安全的旧副本，排队任务在新位置继续，临时帧按需重建。','选择目录'))return;
            const result = await host.changeDirectory(key, document.body.dataset.framiloView === 'player');
            if (result.status === 'applied') { ui.closeSettings(); await management.refresh(); if(result.message)notify(result.message); }
          } catch (error) { report(error); }
        }
      },
      externalRecords: {
        visible: () => management?.root.dataset.records === 'true',
        toggle: () => management?.toggleRecords()
      }
    });
    const initial = await host.initialize();
    if (host.playbackPreferences) transport = window.FramiloTransport(host,report);
    transport?.update(initial);
    latest=initial;
    ui.bindSession(host.player);
    ui.update(initial);
    let sourceId = null;
    let libraryTimer;
    const refreshRecords = () => {
      clearTimeout(libraryTimer);
      libraryTimer = setTimeout(() => management.refresh().catch(report), 30);
    };
    const proxyDeadline = window.FramiloOpenFlow.proxyDeadline({
      answer: id => host.player.answerDecision(id, 'source')
    });
    host.subscribe(state => {
      latest=state;if(state.proxyIssue)report(state.proxyIssue);
      transport?.update(state);
      proxyDeadline(state);
      ui.update(state);
      if (!loading.hidden && state.state === 'preparing') progress(state.progress || { message: '正在准备视频…' });
      workspace.dataset.recordDraft = String(!window.FramiloOpenFlow.canLeavePlayer(state));
      const readySource = state.source?.id;
      if (readySource && sourceId !== readySource && ['paused', 'playing', 'seeking'].includes(state.state)) {
        sourceId = readySource;
        management.refresh().then(() => {
          if (sourceId === readySource) management.syncPlayer(readySource);
        }).catch(report);
      }
    });
    management = window.FramiloManagement.create({
      host,
      report, notify, settings, closeSettings: () => ui.closeSettings(), close, persistent: true, sharedDock: true,
      async onImported() {
        await management.showImported();
        await showHome();
      },
      onRecords(visible) {
        if (workspace.dataset.records === String(visible)) return;
        window.dispatchEvent(new CustomEvent('framilo-records-change', { detail: visible }));
      },
      choose: () => opened(() => host.chooseVideo()),
      open: (id, time, ordinal) => opened(() => host.openMedia(id, time, ordinal)),
      async seek(id, note) {
        if (!canLeave() || host.player.snapshot().source?.id !== id) return;
        try {
          if (host.player.snapshot().state === 'playing') await host.player.pause();
          await host.player.seek(note.frame.time, { index: note.frame.ordinal ?? undefined, kind: 'annotation', final: true });
        } catch (error) { report(error); }
      },
      annotationFrame(mediaId, time) {
        if (host.player.snapshot().source?.id === mediaId) return host.player.annotationFrame(time);
      },
      recordActions(kind, mediaId, recordId, target, trigger, drawing) {
        const state = host.player.snapshot();
        if (state.source?.id !== mediaId || !['paused', 'playing'].includes(state.state) || !canLeave()) return;
        Promise.resolve(ui.recordAction(kind, recordId, target, trigger, drawing)).then(refreshRecords).catch(report);
      }
    });
    management.bindCategoryGesture(document.querySelector('.fm-shared-dock [aria-label="分类"]'));
    opening = window.FramiloOpenFlow.create({ showPlayer, restoreHome: showHome, report, progress, canLeave, draftBlocked });
    host.onOpenProgress(value => { if (value && !isPlayerActive()) showPlayer(); progress(value); });
    host.onLibraryChanged(refreshRecords);
    const sameName = window.FramiloSameName.create();
    host.onSameName(details => sameName.show(details));
    host.onClose(close);
    let incomingFromPlayer = false;
    host.onDrop(({ status, message }) => {
      if (status === 'starting') { sameName.cancel(); incomingFromPlayer = isPlayerActive(); progress({ message: '正在打开视频…' }); return; }
      if (status === 'invalid') { progress(null); notify(message, true); return; }
      progress(null);
      if (status === 'ready') showPlayer();
      else {
        notify(message, true);
        if (!incomingFromPlayer && canLeave()) showHome().catch(report);
      }
    });
    host.onWindow(state => {
      const data = document.documentElement.dataset;
      if (data.evaFullscreen !== String(state.fullscreen)) {
        if (data.evaFullscreen !== undefined) animateWindowRestore();
        data.evaFullscreen = String(state.fullscreen);
        window.dispatchEvent(new Event('eva-fullscreen-change'));
      }
      if (data.evaMinimized === 'true' && !state.minimized) animateWindowRestore();
      data.evaMinimized = String(state.minimized);
    });
    const unsupported = document.querySelector('.shell-unsupported');
    if (unsupported) { const messages = unsupported.querySelectorAll('p'); messages[0].textContent = '支持 MP4、M4V、MOV、MKV、WebM 格式。'; messages[1].textContent = '请选择本地视频文件。'; const old = unsupported.querySelector('button'), retry = old.cloneNode(true); old.replaceWith(retry); retry.textContent = '打开本地视频'; retry.onclick = () => opened(() => host.chooseVideo()); }
    await showHome();
    performance.mark('framilo-home-ready');
    window.framiloReady = true;
    await host.uiReady();
  } catch (e) { report(e); host.uiFailed().catch(() => {}); }
})();
