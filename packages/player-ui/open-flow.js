(function (root, factory) { const api = factory(); if (typeof module === 'object') module.exports = api; if (typeof window === 'object') window.FramiloOpenFlow = api; })(this, function () {
  'use strict';
  // A drop owns its wait from file resolution through the last open event.
  // Earlier service requests can finish while the next prompt is on screen.
  function createIncomingProgress(progress) {
    let pending=false;
    return {
      event(status) {
        if (status==='invalid') return; // unrelated validation / Eagle notice
        pending=status==='starting';
        progress(pending ? {message:'正在打开视频…'} : null);
      },
      update(value) { if (value || !pending) progress(value); }
    };
  }
  function canLeavePlayer(state) { return !state?.comments?.draft && !state?.drawings?.draft; }
  function create({ showPlayer, restoreHome, report, progress, canLeave = () => true,
    draftBlocked = () => report(Error('请先保存或取消当前标注。')) }) {
    let serial = 0, active = false;
    return { update(value) { if (active && value) progress(value); }, async open(request, { picker = false } = {}) {
      if (!canLeave()) { draftBlocked(); return { status: 'cancelled' }; }
      const version = ++serial; active = true; report(null);
      // A native picker can be cancelled without ever starting video I/O.
      if (!picker) { showPlayer(); progress({ message: '正在打开视频…' }); }
      try {
        const result = await request(); if (version !== serial) return result;
        if (picker && result?.status === 'ready') showPlayer();
        if (picker && result?.status === 'cancelled') return result;
        if (result?.status !== 'ready') { if (canLeave()) await restoreHome(); if (!['cancelled', 'superseded', 'missing'].includes(result?.status)) report(Error(result?.error?.message || result?.message || '视频未能打开。')); }
        return result;
      } catch (error) { if (version === serial) { if (canLeave()) await restoreHome(); report(error); } }
      finally { if (version === serial) { active = false; progress(null); } }
    } };
  }
  // Keep the original play intent while the settings menu has paused the video.
  // Only the latest choice on this source owns an error or a resume.
  function createPreviewSelection({host, isPlayerActive, report, clear, switching}) {
    let pending, failure;
    return function choose(value,resume=false) {
      const state=host.player.snapshot(), id=state.source?.id;
      const same=pending&&pending.id===id&&pending.epoch===state.epoch;
      if(same&&pending.value===value)return pending.task;
      const play=resume||state.state==='playing'||(same&&pending.play);
      const op=pending={value,id,epoch:state.epoch,play};
      // Only an explicit selection owns this feedback. Automatic handover
      // uses the same verified reader without interrupting the picture.
      switching?.(value==='proxy-on'?{id,epoch:op.epoch}:null);
      const current=()=>pending===op&&isPlayerActive()&&host.isReady()&&host.player.snapshot().source?.id===id;
      const run=async()=>{
        try {
          const result=host.choosePreview ? await host.choosePreview(value) :
            await host.player.setPlaybackSettings({ramMiB:state.memorySettings.ramMiB,previewQuality:value});
          if(result.status==='superseded'||!current())return;
          if(!['ready','applied'].includes(result.status))throw Error(result.error?.message||'切换画质失败。');
          if(failure){clear(failure);failure=null;}
          if(play&&host.player.snapshot().state==='paused')await host.player.play();
        } catch(error) {
          if(current()){failure=error;report(error);}
        } finally { if(pending===op){pending=null;switching?.(null);} }
      };
      op.task=run();
      return op.task;
    };
  }
  function proxyDeadline({ answer, now = Date.now, schedule = setTimeout, cancel = clearTimeout }) {
    let epoch, started, armed, timer, lastPrompt;
    return state => {
      const id = state.decision?.kind === 'large-proxy' ? state.decision.id : null;
      if (epoch !== state.epoch || armed !== id) {
        if (timer != null) cancel(timer);
        timer = null;
        armed = null;
      }
      if (epoch !== state.epoch) { epoch = state.epoch; started = null; lastPrompt = null; }
      if (started == null && state.state === 'playing') started = now();
      if (id == null || started == null || armed === id) return;
      if (lastPrompt != null && lastPrompt !== id) started = now();
      lastPrompt = armed = id;
      const owner = epoch;
      timer = schedule(() => {
        if (epoch === owner && armed === id) answer(id);
      }, Math.max(0, 10000 - (now() - started)));
    };
  }
  return { create, canLeavePlayer, proxyDeadline, createPreviewSelection, createIncomingProgress };
});
