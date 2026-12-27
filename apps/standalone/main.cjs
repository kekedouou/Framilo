'use strict';
const { app, BrowserWindow, ipcMain, dialog, screen, nativeTheme, Tray, Menu, nativeImage } = require('electron');
const fs = require('fs'), path = require('path'), { pathToFileURL } = require('url');
const { assertSender, windowAction, createFullscreenDrag, createWindowResidency, startupLeaseDialog } = require('./host-policy.cjs');
const { openStorage } = require('./install-registration.cjs');
// Packaged builds never resolve developer overrides. The source-only distribution
// runs without the optional development harness too.
const dev = !app.isPackaged && fs.existsSync(path.join(__dirname, 'development.cjs'))
  ? require('./development.cjs') : null;
if (!app.isPackaged && !dev && fs.lstatSync(path.resolve(__dirname, '../../.git'), {throwIfNoEntry:false})?.isFile())
  throw Error('工作树缺少隔离启动模块，已停止启动。');
const isolated = !!dev?.worktree?.isolated;
const windowTitle = dev?.worktree?.label || 'Framilo';
const profile = dev?.profile || path.join(process.env.LOCALAPPDATA, 'Framilo');
if (!path.isAbsolute(profile)) throw Error('应用数据目录必须为绝对路径。');
app.setPath('userData', path.join(profile, 'electron'));
if (dev?.worktree) {
  app.setPath('sessionData', dev.worktree.electron);
  app.setAppUserModelId('Framilo.Review.' + dev.worktree.id);
  app.setName(windowTitle);
}
let uiReady = false;
let paths;
const entry = pathToFileURL(path.join(__dirname, 'runtime/index.html')).href;
let win, residency, tray, allowClose = false;
const stayResident = dev?.stayResident ?? true;
function reveal(restore = true) {
  if (!uiReady || !residency?.reveal()) return;
  win.webContents.send('framilo:visible', restore);
}
const inbox = require('./host-policy.cjs').createWindowInbox(file => win.webContents.send('framilo:open-request', file));
const sourceArgument = argv => argv.find(value => path.isAbsolute(value) && /\.(mp4|m4v|mov|mkv|webm)$/i.test(value));
const linkage = require('./runtime/eagle-linkage.cjs');
const rendezvous = isolated ? null : linkage.createBridge(profile);
const pluginReturn = isolated ? null : require('./return-to-plugin.cjs').createPluginReturn(profile, rendezvous);
function accept(args) {
  const activation = args.find(value => value.startsWith('--framilo-eagle='));
  if (activation) {
    if (isolated) return false;
    const target = linkage.installedTarget(rendezvous.read('standalone'));
    return inbox.open(linkage.parseActivation(activation, target?.key));
  }
  const source = sourceArgument(args); if (source) inbox.open(source); return !!source;
}
function tools() {
  const result = {};
  for (const name of ['ffmpeg', 'ffprobe']) {
    const value = dev?.mediaTool(name) || path.join(__dirname, 'bin', name + '.exe');
    result[name] = value;
  }
  return result;
}
function handle(name, callback) { ipcMain.handle('framilo:' + name, (event, ...args) => { assertSender(event, win?.webContents, entry); return callback(...args); }); }
if (isolated && process.argv.some(a => a === '--return-to-plugin' || a.startsWith('--framilo-eagle='))) {
  app.exit(1);
} else if (process.argv.includes('--return-to-plugin')) {
  const askLegacy = async () => {
    await app.whenReady();
    const result = await dialog.showMessageBox({ type: 'info', title: '返回插件版',
      message: '正在等待独立版退出。若仍运行着更新前的版本，请在系统托盘的 Framilo 菜单选择「退出 Framilo」，然后点「继续切换」。',
      buttons: ['继续切换', '取消'], defaultId: 0, cancelId: 1 });
    return result.response === 0;
  };
  pluginReturn.request(id => app.requestSingleInstanceLock({ returnToPlugin: id }), askLegacy)
    .then(code => app.exit(code)).catch(error => { dialog.showErrorBox('返回插件版', error.message); app.exit(1); });
} else if (!app.requestSingleInstanceLock()) app.quit();
else {
  function quitForPlugin() {
    if (!uiReady || residency.exiting()) return;
    reveal(false);
    app.quit();
  }
  app.on('second-instance', (_event, argv, _cwd, additional) => {
    if (argv.includes('--return-to-plugin')) {
      if (pluginReturn?.receive(additional?.returnToPlugin)) quitForPlugin();
      return;
    }
    if (residency?.exiting() || pluginReturn?.pending()) return;
    try { reveal(!accept(argv)); } catch (_) { /* Ignore expired Eagle activations. */ }
  });
  app.whenReady().then(async () => {
    try { accept(process.argv); } catch (_) { app.quit(); return; }
    const manual = !isolated && !dev?.enabled && !process.argv.some(value => value.startsWith('--framilo-eagle='));
    paths = await openStorage({ profile, appRoot:app.isPackaged ? path.dirname(process.execPath) : __dirname,
      cacheRoot:dev?.cacheRoot, development:!!dev?.profile, isolated },
      manual ? { executable:process.execPath, entry:app.isPackaged ? null : __dirname, linkage } : null,
      dev?.enabled ? null : async error => {
        const choice = await dialog.showMessageBox({type:'warning',title:'无法打开 Framilo 资料',
          message:'请检查原磁盘、目录位置和读写权限后重试。', detail:error.message,
          buttons:['重试','退出'], defaultId:0, cancelId:1});
        return choice.response === 0;
      });
    if (!paths) { app.quit(); return; }
    const appearanceFile = path.join(profile, 'appearance.json');
    let appearance = 'dark';
    try { if (JSON.parse(fs.readFileSync(appearanceFile, 'utf8')) === 'light') appearance = 'light'; }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    const { surfaceColor, setWindowSurface } = require('./desktop-settings.cjs');
    nativeTheme.themeSource = appearance;
    handle('set-appearance', value => {
      if (value !== 'light' && value !== 'dark') throw Error('外观设置无效。');
      fs.writeFileSync(appearanceFile + '.tmp', JSON.stringify(value));
      fs.renameSync(appearanceFile + '.tmp', appearanceFile);
      nativeTheme.themeSource = value;
      setWindowSurface(win, value);
    });
    win = new BrowserWindow({ width: 1280, height: 800, minWidth: 800, minHeight: 540, show: false, frame: false,
      backgroundColor: surfaceColor(appearance), thickFrame: true, roundedCorners: false, accentColor: surfaceColor(appearance), title: windowTitle, icon: path.join(__dirname, 'runtime', 'logo.png'), webPreferences: { additionalArguments: ['--framilo-appearance=' + appearance], preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false, webSecurity: true, spellcheck: false, backgroundThrottling: !dev?.enabled, offscreen: !!dev?.offscreen } });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('preload-error', () => { allowClose = true; });
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    residency = createWindowResidency(win);
    if (dev?.worktree) win.on('page-title-updated', event => event.preventDefault());
    const showOnLaunch = dev?.showOnLaunch ?? true;
    if (showOnLaunch) win.once('ready-to-show', () => {
      if (!uiReady && !residency.exiting()) win.show();
    });
    if (stayResident) {
      const icon = nativeImage.createFromPath(path.join(__dirname,'runtime','logo.png')).resize({width:16,height:16});
      tray = new Tray(icon);
      tray.setToolTip(windowTitle);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label:'打开 ' + windowTitle, click:() => reveal() }, { label:'退出 ' + windowTitle, click:() => app.quit() }
      ]));
      tray.on('click', () => reveal());
    }
    win.on('close', event => { if (!allowClose) { event.preventDefault(); win.webContents.send('framilo:close-request', false); } });
    handle('configuration', () => ({ profile, isolated, ...paths.snapshot(), binding:paths.binding, tools:tools(), version:app.getVersion(), stayResident }));
    handle('startup-lease', async reason => {
      if (uiReady || allowClose || residency.exiting()) return false;
      win.show();
      const choice = await dialog.showMessageBox(win, startupLeaseDialog(reason));
      if (uiReady || allowClose || win.isDestroyed()) return false;
      if (choice.response === 0) return true;
      allowClose = true;
      app.quit();
      return false;
    });
    const doubleClickTime = require('./desktop-settings.cjs').readDoubleClickMs(undefined, win.getNativeWindowHandle());

    handle('choose-video', async () => { const selected = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: '视频', extensions: ['mp4', 'm4v', 'mov', 'mkv', 'webm'] }] }); return selected.canceled ? null : selected.filePaths[0]; });
    handle('choose-directory', async () => {
      const selected = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
      return selected.canceled ? null : selected.filePaths[0];
    });
    handle('open-annotation-folder', async () => {
      const directory = paths.annotationDirectory();
      if (dev?.enabled) return;
      const failure = await require('electron').shell.openPath(directory);
      if (failure) throw Error(failure);
    });
    handle('choose-import', async () => {
      if (dev?.enabled) return require('./exchange-files.cjs').readPackage(dev.exchange(profile));
      const selected = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Framilo 标注包', extensions: ['json'] }] });
      return selected.canceled ? null : require('./exchange-files.cjs').readPackage(selected.filePaths[0]);
    });
    handle('export-annotations', async text => {
      require('./annotation-exchange.cjs').validateBundle(JSON.parse(text));
      if (dev?.enabled) return require('./exchange-files.cjs').writePackage(dev.exchange(profile), text);
      const selected = await dialog.showSaveDialog(win, { defaultPath: 'Framilo-标注.framilo.json', filters: [{ name: 'Framilo 标注包', extensions: ['framilo.json'] }] });
      return selected.canceled ? { status: 'cancelled' } : require('./exchange-files.cjs').writePackage(selected.filePath, text);
    });
    const windowState = () => {
      if (!win.isDestroyed()) win.webContents.send('framilo:window-state', { fullscreen: win.isFullScreen(), maximized: win.isMaximized(), minimized: win.isMinimized() });
    };
    let pendingWindowState = false;
    const publishWindowState = () => {
      if (pendingWindowState) return;
      pendingWindowState = true;
      // On Windows the fullscreen event can precede Electron's state change.
      setImmediate(() => { pendingWindowState = false; windowState(); });
    };
    const { createWindowDrag } = require('./runtime/window-drag.cjs');
    const drag = createFullscreenDrag({ win, screen, createWindowDrag,
      sync: publishWindowState, report: error => win.webContents.send('framilo:host-error', error.message) });
    for (const event of ['enter-full-screen', 'leave-full-screen', 'maximize', 'unmaximize', 'minimize', 'restore']) win.on(event, publishWindowState);
    win.on('closed', () => drag.cancel());
    handle('ui-ready', () => {
      if (allowClose || residency.exiting()) return;
      const warning = uiReady ? null : paths.commitRegistration();
      uiReady = true;
      if (showOnLaunch) {
        residency.reveal();
        // A hidden Windows launcher can override the first native ShowWindow call.
        // Recheck after the message loop has applied that startup state.
        setImmediate(() => { if (!win.isDestroyed() && !win.isVisible() && !residency.exiting()) residency.reveal(); });
      }
      windowState();
      doubleClickTime.then(value => {
        if (!win.isDestroyed()) win.webContents.send('framilo:double-click-time', value);
      }).catch(() => {});
      inbox.ready();
      if (pluginReturn?.pending()) quitForPlugin();
      return warning;
    });
    handle('ui-failed', () => { if (!dev?.enabled) win.show(); });
    handle('window', (action, value) => {
      if (action === 'window-drag-start') {
        if (!win.isFullScreen()) return;
        return drag.start(value);
      }
      if (action === 'window-drag-move') return drag.move(value);
      if (action === 'window-drag-end') return drag.end(value);
      if (action === 'fullscreen' || action === 'windowed') drag.cancel();
      return windowAction(win, action);
    });
    handle('hide', () => { drag.cancel(); return residency.hide(); });
    handle('exit-prompt', () => {
      if(!residency.exiting()||win.isDestroyed())return;
      if(win.isMinimized())win.restore();
      if(!win.isVisible())win.show();
    });
    handle('exit-cancelled', () => { residency.cancelExit(); pluginReturn?.finish('cancelled'); reveal(true); });
    handle('closed', () => { drag.cancel(); allowClose = true; tray?.destroy(); win.close(); });
    await win.loadURL(entry);
    if (isolated && !dev.enabled) await dev.markReview(win);
    if (dev?.enabled) await dev.run({app, win, screen, profile, reveal, createFullscreenDrag, createWindowDrag});
  }).catch(async error => {
    if (dev?.enabled) await dev.failure(error, app, win);
    else {
      // Startup may have failed before a window exists. Never keep the lock
      // in an invisible process after the error has been acknowledged.
      try { dialog.showErrorBox('Framilo', error.message); }
      finally { allowClose = true; app.exit(1); }
    }
  });
  app.on('before-quit', event => {
    if (!stayResident || !uiReady || allowClose || win?.isDestroyed()) return;
    event.preventDefault();
    if (residency.beginExit()) win.webContents.send('framilo:close-request', true,!!pluginReturn?.pending());
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => pluginReturn?.finish('done'));
}
