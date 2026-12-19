'use strict';
const fs = require('node:fs'), path = require('node:path');
const { protocol, token, validToken, safe } = require('./runtime/eagle-linkage.cjs');

function createPluginReturn(profile, bridge) {
  const waiting = new Set();
  const receipt = id => 'return-' + id;
  function preferPlugin() {
    const previous = bridge.read('standalone');
    if (previous && (previous.protocol !== protocol || !validToken(previous.key))) throw Error('独立版联动登记无法识别，请检查后重试。');
    if (previous?.mode === 'plugin') return;
    // Older plugins already treat a registration without an executable as plugin mode.
    // A fresh key also invalidates any Eagle launch already queued for the old owner.
    bridge.write('standalone', { protocol, mode: 'plugin', key: token() });
  }
  function receive(id) {
    if (!validToken(id) || bridge.read(receipt(id))?.status !== 'requested') return false;
    bridge.write(receipt(id), { status: 'pending', pid: process.pid });
    waiting.add(id);
    return true;
  }
  function finish(status) {
    if (!waiting.size) return;
    let result = { status };
    if (status === 'done') {
      try { preferPlugin(); } catch (error) { result = { status: 'failed', message: error.message }; }
    }
    for (const id of waiting) bridge.write(receipt(id), result);
    waiting.clear();
  }
  async function request(lock, askLegacy) {
    const id = token(), name = receipt(id);
    bridge.write(name, { status: 'requested' });
    try {
      for (;;) {
        if (lock(id)) { preferPlugin(); return 0; }
        const started = Date.now();
        let checkedReleasedLock = false;
        for (;;) {
          const result = bridge.read(name);
          if (result?.status === 'done') return 0;
          if (result?.status === 'cancelled') return 2;
          if (result?.status === 'failed') throw Error(result.message);
          if (result?.status === 'pending' && Number.isSafeInteger(result.pid) && result.pid > 0) {
            try { process.kill(result.pid, 0); } catch (error) {
              if (error.code === 'ESRCH') break;
              throw error;
            }
          } else if (!checkedReleasedLock && Date.now() - started >= 1000 && bridge.read('standalone')?.mode === 'plugin') {
            // A concurrent switch may have written the marker just before releasing its lock.
            checkedReleasedLock = true;
            if (lock(id)) return 0;
          } else if (Date.now() - started >= 10000) {
            if (lock(id)) { preferPlugin(); return 0; }
            const retry = await askLegacy();
            if (bridge.read(name)?.status !== 'requested') continue;
            if (!retry) return 2;
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 120));
        }
      }
    } finally {
      const file = path.join(profile, 'eagle-link', name + '.json');
      safe(file); fs.unlinkSync(file);
    }
  }
  return { receive, finish, request, pending: () => waiting.size > 0 };
}
module.exports = { createPluginReturn };
