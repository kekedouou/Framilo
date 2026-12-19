'use strict';
// Native resource ownership follows the prepared media object across settings changes.
function createRuntime({ managedProxy, preferences, cacheRoot, pluginRoot, tools, onBackground, createNativeBackend, createTemporaryMedia }) {
  let backend = null, key = null, temporary = null, closed = false, stopping = null;
  const owners = new WeakMap(), cache = {};
  for (const name of ['readAsset', 'readAudioSegment', 'readRecordFrame', 'readFrameBatch', 'backgroundStatus', 'target', 'prefetch', 'cancelReads', 'isFrameReady', 'prioritizeRecords'])
    cache[name] = (info, ...args) => (owners.get(info) || backend?.cache)?.[name]?.(info, ...args);
  cache.release = async (info, ...args) => { await (owners.get(info) || backend?.cache)?.release(info, ...args); owners.delete(info); };
  cache.clearOther = (...args) => backend?.cache.clearOther(...args);
  const cancelled = () => { throw Object.assign(Error('视频准备已取消或正在关闭。'), { name: 'AbortError', code: 'MEDIA_CANCELLED' }); };
  const media = { async prepare(source, options = {}) {
    if (closed || options.signal?.aborted) cancelled();
    const memory = preferences.snapshot(), gpu = preferences.gpuAcceleration() !== false;
    const nextKey = [memory.ramBytes, gpu, preferences.proxyDiskGiB()].join(':');
    if (!backend || nextKey !== key) {
      if (backend) { await backend.close(); backend = null; key = null; }
      if (closed || options.signal?.aborted) cancelled();
      temporary ||= createTemporaryMedia({ pluginRoot: cacheRoot }); await temporary.ready;
      if (closed || options.signal?.aborted) cancelled();
      backend = createNativeBackend({ pluginRoot, tools, temporaryMedia: temporary, cacheRoot: temporary.directory,
        ramBytes: memory.ramBytes, decoderPreference: gpu ? 'prefer-hardware' : 'prefer-software', proxyEncoder: gpu ? 'nvidia' : 'cpu',
        gpuDrawing: gpu, automaticProxy: !managedProxy, limitBytes: preferences.proxyDiskGiB() * 1024 ** 3, onBackground });
      key = nextKey;
    }
    const owner = backend, info = await owner.media.prepare(source, options); owners.set(info, owner.cache); return info;
  } };
  async function clearAll() {
    if (closed) cancelled();
    await backend?.close();
    backend = null;
    key = null;
    temporary ||= createTemporaryMedia({ pluginRoot: cacheRoot });
    await temporary.beginClose();
    try { await temporary.close(); }
    finally { temporary = null; }
    return { status: 'cleared', message: '已清除可清理的视频缓存。' };
  }
  function beginClose() {
    closed = true; backend?.beginClose();
    if (temporary && !stopping) { stopping = temporary.beginClose(); stopping.catch(() => { stopping = null; }); }
  }
  async function close() { if (!closed) beginClose(); await backend?.close(); if (temporary) { await temporary.close(); temporary = null; } }
  return { media, cache, clearAll, beginClose, close };
}
module.exports = { createRuntime };
