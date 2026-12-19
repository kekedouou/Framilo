'use strict';
function startupLeaseDialog(reason) {
  const messages = {
    busy: '其他进程可能仍在使用标注目录。请等它退出后重试。',
    unknown: '无法确认上次写入是否结束。原文件已保留，请检查标注目录是否可用，再重试。',
    changed: '标注目录仍被占用或写入状态发生了变化。为保护资料，已停止打开。请稍后重试。',
    tool: '无法运行数据恢复工具。请重试，若仍然失败，请退出后用同版安装包修复 Framilo。'
  };
  if (!Object.hasOwn(messages, reason)) throw Error('未知启动状态。');
  return { type: 'warning', title: 'Framilo', message: '暂时无法打开标注目录', detail: messages[reason],
    buttons: ['重试', '退出 Framilo'], defaultId: 0, cancelId: 1 };
}
function assertSender(event, contents, entryUrl) {
  if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame || event.senderFrame.url !== entryUrl) throw Error('拒绝非应用主页面来源。');
}
function windowAction(win, action) {
  if (action === 'minimize') return win.minimize();
  if (action === 'fullscreen') return win.setFullScreen(!win.isFullScreen());
  if (action === 'windowed') return win.setFullScreen(false);
  if (action === 'maximize') return win.isMaximized() ? win.unmaximize() : win.maximize();
  throw Error('未知窗口操作。');
}
function createFullscreenDrag({ win, screen, createWindowDrag, sync, report }) {
  let size;
  const displayFor = screen.getDisplayMatching?.bind(screen);
  const host = {
    setFullScreen: value => win.setFullScreen(value),
    isMaximized: () => win.isMaximized(),
    unmaximize: () => win.unmaximize(),
    getSize() {
      const { width, height } = win.getBounds();
      size = { width, height };
      return [width, height];
    },
    setPosition(x, y) {
      const target = { x, y, ...size };
      const destination = displayFor?.(target);
      const previous = destination && displayFor(win.getBounds());
      win.setBounds(target);
      if (previous && previous.scaleFactor !== destination.scaleFactor) {
        const current = win.getBounds();
        // The first move may still use the previous display's scale. Reapply
        // the same logical bounds once the destination frame metrics are in use.
        if (displayFor(current).id === destination.id &&
          (Math.abs(current.width - size.width) > 1 || Math.abs(current.height - size.height) > 1)) win.setBounds(target);
      }
    }
  };
  // Renderer pointer moves have already been coalesced with requestAnimationFrame.
  const drag = createWindowDrag({ host, screen, sync, report, schedule: setImmediate, cancel: clearImmediate });
  return {
    start(pointer) {
      if (!win.isFullScreen() || !pointer) return;
      const { x, y, ratio, offsetY } = pointer;
      return drag.start({ x, y, ratio, offsetY, fullscreen: true });
    },
    move: drag.move, end: drag.end, cancel: drag.cancel
  };
}
function createOpenQueue(open) {
  let tail = Promise.resolve(), active = null, latest = 0, closed = false;
  return Object.freeze({
    open(value) {
      if (closed) return Promise.resolve('cancelled');
      const version = ++latest; active?.abort();
      const controller = new AbortController();
      // Start the first request synchronously, so even immediately superseded work owns a cancellable task.
      const perform = () => { if (closed || version !== latest) return 'cancelled'; active = controller; return open(value, controller.signal); };
      let result;
      if (!active) { try { result = Promise.resolve(perform()); } catch (e) { result = Promise.reject(e); } }
      else result = tail.then(perform);
      tail = result.catch(() => {}).finally(() => { if (active === controller) active = null; });
      return result;
    },
    async close() { closed = true; latest++; active?.abort(); await tail; }
  });
}
function createWindowInbox(deliver) {
  let ready = false, pending = null;
  return {
    open(value) {
      if (value?.itemId === null) return false;
      if (ready) deliver(value); else pending = value;
      return true;
    },
    ready() {
      ready = true;
      if (pending !== null) { const value = pending; pending = null; deliver(value); }
    }
  };
}
function createWindowResidency(win) {
  let hidden = false, exiting = false;
  return {
    hide() { if (exiting || hidden || win.isDestroyed()) return false; hidden = true; win.hide(); return true; },
    reveal() {
      if (exiting || win.isDestroyed()) return false;
      hidden = false;
      if (win.isMinimized()) win.restore();
      win.show(); win.focus(); return true;
    },
    beginExit() { if (exiting) return false; exiting = true; return true; },
    cancelExit() { exiting = false; },
    exiting: () => exiting
  };
}
module.exports = { createWindowResidency, assertSender, windowAction, createOpenQueue, createWindowInbox, createFullscreenDrag, startupLeaseDialog };
