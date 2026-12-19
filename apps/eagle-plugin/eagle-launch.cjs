'use strict';
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const { protocol, validPath, safe, createBridge, installedTarget, activation } = require('./eagle-linkage.cjs');

function createRoute({ plugin, root, eagle, adapter, env = process.env, spawnProcess = spawn }) {
  if (!plugin?.manifest || !validPath(env.LOCALAPPDATA)) return null;
  const override = path.join(root, 'framilo-isolated-profile.json');
  let profile = path.join(env.LOCALAPPDATA, 'Framilo');
  if (fs.existsSync(override)) {
    if (safe(override).size > 4096) throw Error('隔离联动配置无效。');
    profile = JSON.parse(fs.readFileSync(override, 'utf8')).profile;
    if (!validPath(profile)) throw Error('隔离联动配置无效。');
  }
  const bridge = createBridge(profile);
  const currentLibrary = () => eagle.library?.path;
  const desktop = () => installedTarget(bridge.read('standalone'));
  function announce(library = currentLibrary()) {
    if (!validPath(library)) return;
    bridge.write('plugin', { protocol, version: plugin.manifest.version, build: eagle.app?.build ?? null,
      eagleVersion: eagle.app?.version ?? null, root, library });
  }
  function save(write) {
    const library = currentLibrary();
    if (!validPath(library)) throw Error('Eagle 未提供资料库位置，标注保留。');
    const release = bridge.lease(library);
    try {
      if (desktop()) throw Error('已安装 Framilo 独立版，请在独立版继续标注。');
      const value = write();
      if (value?.then) return value.finally(release);
      release(); return value;
    } catch (error) { release(); throw error; }
  }
  let opening;
  function forward() {
    if (opening) return opening;
    const target = desktop();
    if (!target) return null;
    const library = currentLibrary();
    opening = (async () => {
      if (!validPath(library)) throw Error('Eagle 未提供当前资料库位置。');
      let itemId = null;
      try { const selection = await adapter.captureSelected(); itemId = selection.id || selection.itemId; }
      catch (error) { if (error.code !== 'SELECTION_EMPTY') throw error; }
      if (currentLibrary() !== library) throw Error('Eagle 已切换资料库，请重新打开。');
      if (desktop()?.key !== target.key) return null;
      const args = [...(target.entry ? [target.entry] : []), '--profile=' + profile,
        activation({ library, itemId, token: target.key })];
      await new Promise((resolve, reject) => {
        const child = spawnProcess(target.executable, args, { detached: true, windowsHide: true, stdio: 'ignore' });
        child.once('error', reject); child.once('spawn', () => { child.unref(); resolve(); });
      });
      return { status: 'forwarded' };
    })().finally(() => { opening = null; });
    return opening;
  }
  return { announce, forward, save, owns: library => validPath(library) && !!desktop() };
}
module.exports = { createRoute };
