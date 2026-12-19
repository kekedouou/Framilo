'use strict';

// The Chromium media pipeline owns decode, A/V sync and the GPU surfaces.
// Keep references, never a second full-resolution CPU pixel queue. An rVFC
// timestamp and the element's currently readable picture can differ by a frame.
function create({ VideoFrame, source, budget, limit, evict }) {
  if (!VideoFrame || !source || !limit) return null;
  const align = n => Math.ceil(n / 64) * 64;
  const bytes = align(source.width + 64) * align(source.height) * 1.5 + 256;
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return null;
  const capacity = Math.min(3, Math.floor(limit / bytes));
  if (!capacity) return null;
  const recent = [];
  let disabled = false;
  function retire() {
    const entry = recent.shift();
    entry.frame.close();
    budget.release(entry.token);
  }
  function clear() {
    while (recent.length) retire();
  }
  function retain(video) {
    if (disabled || video.seeking || video.readyState < 2) return;
    if (recent.length === capacity) retire();
    let token, frame;
    try {
      token = budget.reserve(bytes, 'presented-picture', evict);
      frame = new VideoFrame(video);
      if (!Number.isSafeInteger(frame.timestamp) || frame.displayWidth !== source.width ||
          frame.displayHeight !== source.height || frame.rotation || frame.flip ||
          !['I420', 'NV12'].includes(frame.format) || frame.allocationSize() > bytes) {
        disabled = true;
        return;
      }
      recent.push({ frame, token });
      token = frame = null;
      return recent.at(-1).frame;
    } catch {
      // Lack of surface access or memory must not stop video playback.
      disabled = true;
    } finally {
      frame?.close();
      if (token) budget.release(token);
    }
  }
  function match(time) {
    const pts = Math.round(time * 1e6);
    return recent.find(entry => Math.abs(entry.frame.timestamp - pts) <= 2)?.frame;
  }
  return { clear, retain, match };
}

module.exports = { create };
