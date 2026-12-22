/* Shared playback controls and bounded RAM accounting; no decoder or filesystem. */
(function(root,factory){'use strict';const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(typeof window==='object'&&window)window.EVAPlaybackCommon=api;else if(root&&root.document)root.EVAPlaybackCommon=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){'use strict';
  const RAM_LIMIT = 1024 * 1024 * 1024;
  const RATE_STEPS = Object.freeze([.1, .2, .25, .5]);
  const RATE_PRESETS = Object.freeze([.1, .25, .5, 1, 1.5, 2, 3, 4]);
  const validRate = rate => Number.isFinite(rate) && rate >= .1 && rate <= 4;
  function steppedRate(rate, direction, step = .1) {
    if (!validRate(rate) || ![-1, 0, 1].includes(direction) || !RATE_STEPS.includes(step)) throw new Error('播放速度或调整步长无效。');
    return Math.max(100, Math.min(4000, Math.round(rate * 1000) + direction * Math.round(step * 1000))) / 1000;
  }
  function preparationWindow(frames, center, capacity, first = 0, last = frames.length - 1) {
    const count = Math.max(1, Math.min(last - first + 1, capacity)), order = [center], time = frames[center].time;
    let left = center - 1, right = center + 1;
    while (order.length < count) {
      if (right > last || left >= first && time - frames[left].time < frames[right].time - time) order.push(left--);
      else order.push(right++);
    }
    return { center, capacity: count, start: left + 1, end: right - 1, order };
  }
  function directionalWindow(frames, center, capacity, direction = 1, first = 0, last = frames.length - 1, looping = false, symmetricCore = false, outerDirection = direction) {
    const total = last - first + 1, count = Math.max(1, Math.min(total, capacity)), order = [center], seen = new Set(order);
    const span = frames[last].end - frames[first].time;
    let ahead = 1, behind = 1;
    const candidate = (step, sign) => {
      if (step >= total) return null;
      const raw = center + sign * step;
      if (!looping && (raw < first || raw > last)) return null;
      return first + ((raw - first) % total + total) % total;
    };
    const distance = (ordinal, sign) => {
      let delta = (frames[ordinal].time - frames[center].time) * sign;
      if (looping && delta < 0) delta += span;
      return delta;
    };
    while (order.length < count) {
      let a = candidate(ahead, direction), b = candidate(behind, -direction);
      while (a !== null && seen.has(a)) a = candidate(++ahead, direction);
      while (b !== null && seen.has(b)) b = candidate(++behind, -direction);
      if (a === null && b === null) break;
      // Source-time distance matters for VFR; favour the current direction 3:1.
      const weight = symmetricCore && order.length < 3 ? (ahead === 1 ? Infinity : 0) : outerDirection === direction ? 3 : 1/3;
      const next = b === null || a !== null && distance(a, direction) / weight <= distance(b, -direction) ? (ahead++, a) : (behind++, b);
      seen.add(next); order.push(next);
    }
    return { center, capacity: order.length, direction, start: Math.min(...order), end: Math.max(...order), order };
  }
  function decodedRanges(frames, ordinals, duration = 0) {
    const ranges = [];
    for (const ordinal of [...ordinals].sort((a, b) => a - b)) {
      const frame = frames[ordinal];
      if (!frame) continue;
      const end = ordinal === frames.length - 1 ? Math.max(frame.end, duration) : frame.end;
      if (!(end > frame.time)) continue;
      const last = ranges[ranges.length - 1];
      if (last && frame.time <= last.end) last.end = Math.max(last.end, end);
      else ranges.push({ start: frame.time, end });
    }
    return Object.freeze(ranges.map(range => Object.freeze(range)));
  }
  class Budget {
    constructor(limit) {
      if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error('RAM预算必须是有效的正整数字节数。');
      this.limit = limit; this.used = 0; this.peak = 0; this.tokens = new Set();this.kindTotals=new Map();
    }
    reserve(bytes, kind, evict) {
      if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.limit) throw new Error('单次缓存预留超过RAM预算或字节无效。');
      while (this.used + bytes > this.limit && evict && evict()) { /* finite cache */ }
      if (this.used + bytes > this.limit) throw new Error('RAM预算不足，固定资源或在途任务不能提前释放。');
      const token = { bytes, kind }; this.tokens.add(token); this.used += bytes; this.peak = Math.max(this.peak, this.used);this._kind(token.kind,bytes,1); return token;
    }
    shrink(token, bytes, kind) {
      if (!this.tokens.has(token) || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > token.bytes) throw new Error('无效的预算转移。');
      this._kind(token.kind,-token.bytes,-1);this._kind(kind,bytes,1);this.used -= token.bytes - bytes; token.bytes = bytes; token.kind = kind;
    }
    release(token) { if (token && this.tokens.delete(token)) { this._kind(token.kind,-token.bytes,-1);this.used -= token.bytes; token.bytes = 0; } }
    _kind(kind,bytes,count){const key=typeof kind==='symbol'?kind:String(kind),old=this.kindTotals.get(key)||{bytes:0,count:0};const next={bytes:old.bytes+bytes,count:old.count+count};if(next.count)this.kindTotals.set(key,next);else this.kindTotals.delete(key);}
    snapshot() {
      // Totals change only with reservations. Reading UI snapshots must not
      // rescan tens of thousands of resident compressed-image tokens.
      const kinds=Object.fromEntries([...this.kindTotals].map(([kind,row])=>[kind,row.bytes]));
      return { used: this.used, peak: this.peak, limit: this.limit, kinds };
    }
  }

return {Budget,ManagedBudget:Budget,decodedRanges,preparationWindow,directionalWindow,validRate,steppedRate,RATE_STEPS,RATE_PRESETS};
});

;
/* Ephemeral input state only. Source-frame mapping/playback belong to Session/Player. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window === 'object' && window) window.EVALoopSelection = api;
  else if (root && root.document) root.EVALoopSelection = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function createSelection(options) {
    const { getSession, getState, changed } = options;
    const later = options.setTimeout || setTimeout, stop = options.clearTimeout || clearTimeout;
    let draft = null, press = null, message = '', messageFading = false, fadeTimer = null, messageTimer = null, messageToken = 0, busy = false, action = 0, seenEpoch = getState().epoch;
    const ready = () => !!getSession() && !getState().comments?.draft && ['paused', 'playing', 'seeking'].includes(getState().state);
    const loop = () => getState().playback?.transport?.loop;
    const live = value => draft === value && value.session === getSession() && value.epoch === getState().epoch && ready();
    function clearMessage() {
      ++messageToken;if(fadeTimer!==null)stop(fadeTimer);if(messageTimer!==null)stop(messageTimer);
      fadeTimer=messageTimer=null;message='';messageFading=false;
    }
    function announce(text, transient = false) {
      clearMessage();message=text||'';
      if(transient&&message){const token=messageToken,epoch=getState().epoch;
        fadeTimer=later(()=>{if(token!==messageToken||epoch!==getState().epoch)return;fadeTimer=null;messageFading=true;changed();},1840);
        messageTimer=later(()=>{if(token!==messageToken||epoch!==getState().epoch)return;messageTimer=null;clearMessage();changed();},2000);
      }changed();
    }
    const forgetPress = () => { if (press) stop(press.timer); press = null; };
    function snapshot() { return { editing: !!draft, mode: draft?.mode, start: draft?.start || null, end: draft?.end || null,
      active: draft?.active || null, controlled: !!draft?.controlled, busy: busy || !!draft?.initializing || !!draft?.finishing, message, messageFading }; }
    function cancel(pause = true) {
      const old = draft; draft = null; ++action; busy = false; forgetPress(); clearMessage();
      if (pause && old && old.session === getSession() && old.epoch === getState().epoch && ready()) {
        // A seek to the displayed frame cancels an unfinished preview/commit;
        // pause alone does not cancel an outstanding source-frame request.
        const shown = getState().playback;
        if (shown && Number.isSafeInteger(shown.frameOrdinal))
          Promise.resolve(old.session.seek(shown.time, { index: shown.frameOrdinal, final: true, kind: 'loop-cancel' })).catch(() => {});
        else Promise.resolve(old.session.pause()).catch(() => {});
      }
      changed();
    }
    async function begin(mode) {
      if (!ready() || busy) return;
      if (draft) { draft.mode = mode; changed(); return; }
      const saved = loop();
      const value = draft = { session: getSession(), epoch: getState().epoch, mode, initializing: true, active: null, modified: false,
        originalStart: saved?.startOrdinal ?? null, originalEnd: saved?.endOrdinal ?? null,
        start: saved?.startOrdinal != null ? { ordinal: saved.startOrdinal, time: saved.startTime } : null,
        end: saved?.endOrdinal != null ? { ordinal: saved.endOrdinal, time: saved.endTime } : null, pending: Promise.resolve({ status: 'drawn' }) };
      clearMessage(); changed();
      try { await value.session.pause(); if (live(value)) { value.initializing = false; changed(); } }
      catch (_) { if (live(value)) cancel(false); }
    }
    function move(point, time, final, inputAt, ordinal) {
      const value = draft;
      if (!value || !live(value) || value.initializing || value.finishing || !['start', 'end'].includes(point)) return false;
      const count = getState().playback?.frameCount;
      const bounds = point === 'start' ? { maxOrdinal: value.end ? value.end.ordinal : count - 1 } :
        { minOrdinal: value.start ? value.start.ordinal : 0 };
      if (ordinal !== undefined) bounds.ordinal = ordinal;
      const frame = value.session.loopFrameAt(time, bounds);
      if (!frame) { announce('该视频暂时无法选择两个不同的帧。'); return false; }
      value[point] = frame; value.active = point;
      value.modified = (value.start?.ordinal ?? null) !== value.originalStart || (value.end?.ordinal ?? null) !== value.originalEnd;
      clearMessage(); changed();
      value.pending = Promise.resolve(value.session.seek(frame.time, { index: frame.ordinal, final: !!final, inputAt, kind: 'loop-select' }))
        .catch(() => ({ status: 'error' }));
      return true;
    }
    function step(delta) {
      if (!draft || !draft.active) return false;
      const point = draft[draft.active] || { time: getState().playback.time, ordinal: getState().playback.frameOrdinal };
      return move(draft.active, point.time, true, undefined, point.ordinal + delta);
    }
    function selectEndpoint(point) {
      const value = draft;
      if (!value || !live(value) || value.initializing || value.finishing || !['start', 'end'].includes(point)) return;
      value.active = point; value.controlled = true; clearMessage(); changed();
      const frame = value[point];
      if (frame) value.pending = Promise.resolve(value.session.seek(frame.time, { index: frame.ordinal, final: true, kind: 'loop-endpoint' })).catch(() => ({ status: 'error' }));
      return value.pending;
    }
    async function finish() {
      const value = draft;
      if (!value || !live(value) || value.finishing) return;
      if (value.initializing || !value.start || !value.end) { cancel(); return; }
      value.finishing = true; changed();
      const result = await value.pending;
      if (!live(value)) return;
      if (!result || !['drawn', 'reused'].includes(result.status)) { cancel(); return; }
      try {
        if (value.start.ordinal >= value.end.ordinal) {
          await value.session.clearLoop();
          if (live(value)) { draft = null; clearMessage(); changed(); }
          return;
        }
        const applied = await value.session.applyLoopRange({ startOrdinal: value.start.ordinal, endOrdinal: value.end.ordinal });
        if (!live(value)) return;
        if (applied?.status === 'ignored') { await value.session.clearLoop(); if (!live(value)) return; }
        draft = null; clearMessage(); if(applied?.status === 'superseded')announce('选择已取消。',true);else changed();
      } catch (_) { if (live(value)) cancel(false); }
    }
    async function clearOrChoose() {
      if (!ready() || busy) return;
      if (draft) return finish();
      if (loop()?.startOrdinal == null && loop()?.endOrdinal == null) return begin('toggle');
      const active = getSession(), epoch = getState().epoch, token = ++action; busy = true; changed();
      try {
        if (getState().state === 'seeking') {
          const shown = getState().playback;
          await active.seek(shown.time, { index: shown.frameOrdinal, final: true, kind: 'loop-clear' });
        }
        if (token === action && active === getSession() && epoch === getState().epoch) await active.clearLoop();
      }
      catch (_) { /* Session publishes failures. */ }
      finally { if (token === action) { busy = false; changed(); } }
    }
    async function toggleLoop() {
      if (!ready() || draft || busy || !['paused', 'playing'].includes(getState().state)) return;
      if (!loop()?.valid) { announce('请先选择循环片段。', true); return; }
      const enabled = !loop().enabled, active = getSession(), epoch = getState().epoch, token = ++action;
      busy = true; clearMessage(); changed();
      try {
        const result = await active.setLoopEnabled(enabled);
        if (enabled && token === action && active === getSession() && epoch === getState().epoch &&
            result?.status !== 'superseded' && getState().state === 'paused') await active.play();
      } catch (_) { /* Session publishes failures. */ }
      finally { if (token === action) { busy = false; changed(); } }
    }
    function keyDown() {
      if (press || !ready() || busy) return;
      const value = press = { epoch: getState().epoch, held: false, timer: null };
      value.timer = later(() => {
        if (press !== value || value.epoch !== getState().epoch) return;
        value.held = true; begin('hold');
      }, 250);
    }
    function keyUp() {
      const value = press; if (!value) return;
      forgetPress();
      if (value.epoch !== getState().epoch) return;
      if (value.held) finish(); else clearOrChoose();
    }
    function update() {
      if (seenEpoch !== getState().epoch) { seenEpoch = getState().epoch; cancel(false); }
      if (press && (press.epoch !== getState().epoch || !ready())) forgetPress();
      if (draft && !live(draft)) cancel(false);
    }
    return { snapshot, begin, move, step, selectEndpoint, finish, cancel, clearOrChoose, toggleLoop, keyDown, keyUp, update,
      active(point) { if (draft && draft[point]) { draft.active = point; draft.controlled = true; changed(); } },
      nextPoint() { return !draft || draft.initializing || draft.finishing ? null : !draft.start ? 'start' : !draft.end ? 'end' : null; },
      blur() { cancel(); }, destroy() { cancel(false); } };
  }
  return { createSelection };
});

;
/* Display coordinates only. No media, files, SDK calls or persistent state. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window === 'object' && window) window.EVATimelineView = api;
  else if (root && root.document) root.EVATimelineView = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const clamp = value => Math.max(0, Math.min(1, value));
  function visibleRange(duration, loop, editing = false) {
    const end = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const full = { start: 0, end, focused: false };
    if (editing || !end || !loop || !loop.enabled || !loop.valid ||
        !Number.isFinite(loop.startTime) || !Number.isFinite(loop.endTime)) return full;
    const start = Math.max(0, loop.startTime);
    // endTime is the selected frame's PTS; endBoundary includes its duration.
    // Older in-memory callers may omit the boundary. Never invent an FPS.
    const finish = Math.min(end, Number.isFinite(loop.endBoundary) && loop.endBoundary > loop.endTime ? loop.endBoundary : loop.endTime);
    if (!(finish > start)) return full;
    const padding = (finish - start) * .05;
    return { start: Math.max(0, start - padding), end: Math.min(end, finish + padding), focused: true };
  }
  function ratio(time, range) {
    return range && range.end > range.start && Number.isFinite(time) ? clamp((time - range.start) / (range.end - range.start)) : 0;
  }
  function timeAt(x, rect, range) {
    if (typeof range === 'number') range = { start: 0, end: range };
    if (!Number.isFinite(x) || !rect || !(rect.width > 0) || !range || !(range.end > range.start)) return null;
    return range.start + clamp((x - rect.left) / rect.width) * (range.end - range.start);
  }
  function contains(time, range) {
    return !!range && Number.isFinite(time) && range.end > range.start && time >= range.start && time <= range.end;
  }
  function clip(start, end, range) {
    if (!range || !Number.isFinite(start) || !Number.isFinite(end)) return null;
    const first = Math.max(start, range.start), last = Math.min(end, range.end);
    return last > first ? { start: ratio(first, range), end: ratio(last, range) } : null;
  }
  function niceStep(value) {
    const unit = 10 ** Math.floor(Math.log10(value));
    const fraction = value / unit;
    return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * unit;
  }
  function tickLabel(time, step) {
    const digits = Math.max(0, Math.min(3, -Math.floor(Math.log10(step) + 1e-9)));
    if (time < 60) return time.toFixed(digits) + 's';
    return Math.floor(time / 60) + ':' + (time % 60).toFixed(digits).padStart(digits ? digits + 3 : 2, '0');
  }
  function ticks(range, width) {
    if (!range || !(range.end > range.start) || !Number.isFinite(width) || width < 32) return [];
    const span = range.end - range.start, minimum = range.focused || span < 1 ? .001 : 1;
    let step = niceStep(Math.max(minimum, span * 64 / width));
    const labelSpace = Math.max(64, tickLabel(range.end, step).length * 9 + 18);
    step = niceStep(Math.max(step, span * labelSpace / width));
    const result = [];
    let labelEnd = -10;
    const first = Math.ceil(range.start / step - 1e-9), last = Math.floor(range.end / step + 1e-9);
    for (let index = first; index <= last && result.length < 256; index++) {
      const time = Number((index * step).toFixed(9));
      if (time < range.start - 1e-9 || time > range.end + 1e-9) continue;
      const position = ratio(time, range), label = tickLabel(time, step), labelWidth = label.length * 7 + 4;
      const left = Math.max(0, Math.min(width - labelWidth, position * width - labelWidth / 2));
      const showLabel = left >= labelEnd + 10 && labelWidth <= width;
      if (showLabel) labelEnd = left + labelWidth;
      result.push({ time, position, label: showLabel ? label : '', labelOffset: left - position * width });
    }
    return result;
  }
  // Non-overlapping hit cells. Dense neighbours retain their original times;
  // the UI asks which record instead of relying on DOM stacking order.
  function markerCells(times, range, width) {
    if (!(width > 0)) return [];
    const points = times.map((time,index)=>({time,index,x:ratio(time,range)*width})).filter(p=>contains(p.time,range)).sort((a,b)=>a.time-b.time||a.index-b.index);
    let group=[];
    for(let i=0;i<points.length;i++) {
      const p=points[i],prev=points[i-1],next=points[i+1];
      if(!prev||p.x-prev.x>=12)group=[];
      p.group=group;group.push(p.index);
      p.left=Math.max(0,p.x-10,prev?(p.x+prev.x)/2:0);
      p.right=Math.min(width,p.x+10,next?(p.x+next.x)/2:width);
    }
    return points;
  }
  return { visibleRange, ratio, timeAt, contains, clip, ticks, markerCells };
});

;
/* Pure, conservative eraser geometry. Existing {points,width} masks stay readable. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window === 'object') window.EVADrawingErase = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  const EPS = 1e-10, exhausted = {};
  const same = (a, b) => a.width === b.width && a.points.length === b.points.length && a.points.every((p, i) => p.x === b.points[i].x && p.y === b.points[i].y);
  const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  function distance(p, a, b) {
    const x = b.x - a.x, y = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1)));
    return Math.hypot(p.x - a.x - x * t, p.y - a.y - y * t);
  }
  function geometry(value = {}) {
    const width = Number.isFinite(value.width) && value.width > 0 ? value.width : 1000, height = Number.isFinite(value.height) && value.height > 0 ? value.height : 1000, scale = Math.min(width, height);
    const source = Number.isFinite(value.sourceWidth) && value.sourceWidth > 0 ? value.sourceWidth : width;
    return { x: width / scale, y: height / scale, pixel: 1 / scale, sourcePixel: width / source / scale, textBounds: value.textBounds || {} };
  }
  function simplify(stroke, g) {
    const rounded = stroke.points.map(p => ({ x: Math.round(p.x * 1e7) / 1e7, y: Math.round(p.y * 1e7) / 1e7 }));
    const points = rounded.filter((p, i) => !i || p.x !== rounded[i - 1].x || p.y !== rounded[i - 1].y);
    const xy = points.map(p => ({ x: p.x * g.x, y: p.y * g.y })), keep = new Set([0, points.length - 1]), stack = [[0, points.length - 1]];
    const tolerance = Math.min(g.pixel * .1, stroke.width / 50);
    while (stack.length) {
      const [a, b] = stack.pop(); let far = tolerance, index = -1;
      for (let i = a + 1; i < b; i++) { const d = distance(xy[i], xy[a], xy[b]); if (d > far) { far = d; index = i; } }
      if (index >= 0) { keep.add(index); stack.push([a, index], [index, b]); }
    }
    return { width: stroke.width, points: points.filter((p, i) => keep.has(i)) };
  }
  function segments(points) { return points.length === 1 ? [{ a: points[0], b: points[0] }] : points.slice(1).map((b, i) => ({ a: points[i], b })); }
  function partBox(parts, radius) {
    return { left: Math.min(...parts.map(s => Math.min(s.a.x, s.b.x))) - radius, right: Math.max(...parts.map(s => Math.max(s.a.x, s.b.x))) + radius,
      top: Math.min(...parts.map(s => Math.min(s.a.y, s.b.y))) - radius, bottom: Math.max(...parts.map(s => Math.max(s.a.y, s.b.y))) + radius };
  }
  const overlaps = (a, b) => a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
  function mask(stroke, g) {
    const result = { radius: stroke.width / 2, parts: segments(stroke.points.map(p => ({ x: p.x * g.x, y: p.y * g.y }))) };
    result.box = partBox(result.parts, result.radius); return result;
  }
  function band(v, d, low, high) {
    if (Math.abs(d) < EPS) return v >= low && v <= high ? [0, 1] : null;
    const a = (low - v) / d, b = (high - v) / d, start = Math.max(0, Math.min(a, b)), end = Math.min(1, Math.max(a, b));
    return start <= end ? [start, end] : null;
  }
  function circle(a, b, c, radius) {
    const x = b.x - a.x, y = b.y - a.y, px = a.x - c.x, py = a.y - c.y, aa = x * x + y * y;
    if (aa < EPS * EPS) return Math.hypot(px, py) <= radius ? [0, 1] : null;
    const bb = px * x + py * y, dd = bb * bb - aa * (px * px + py * py - radius * radius);
    if (dd < 0) return null;
    const root = Math.sqrt(dd), start = Math.max(0, (-bb - root) / aa), end = Math.min(1, (-bb + root) / aa);
    return start <= end ? [start, end] : null;
  }
  // Intersect a line segment with a round-capped eraser segment (a capsule).
  function ranges(a, b, masks, margin, budget) {
    const found = [];
    for (const m of masks) {
      const r = m.radius - margin; if (r < 0) continue;
      const extra = Math.max(0, -margin);
      if (Math.max(a.x, b.x) < m.box.left - extra || Math.min(a.x, b.x) > m.box.right + extra ||
          Math.max(a.y, b.y) < m.box.top - extra || Math.min(a.y, b.y) > m.box.bottom + extra) continue;
      for (const s of m.parts) {
        if (--budget.left < 0) throw exhausted;
        const c = s.a, d = s.b;
        if (Math.max(a.x, b.x) < Math.min(c.x, d.x) - r || Math.min(a.x, b.x) > Math.max(c.x, d.x) + r ||
            Math.max(a.y, b.y) < Math.min(c.y, d.y) - r || Math.min(a.y, b.y) > Math.max(c.y, d.y) + r) continue;
        for (const p of [c, d]) { const v = circle(a, b, p, r); if (v) found.push(v); }
        const len = Math.hypot(d.x - c.x, d.y - c.y);
        if (len > EPS) {
          const ux = (d.x - c.x) / len, uy = (d.y - c.y) / len, x = a.x - c.x, y = a.y - c.y, dx = b.x - a.x, dy = b.y - a.y;
          const along = band(x * ux + y * uy, dx * ux + dy * uy, 0, len), across = band(x * -uy + y * ux, dx * -uy + dy * ux, -r, r);
          if (along && across) { const lo = Math.max(along[0], across[0]), hi = Math.min(along[1], across[1]); if (lo <= hi) found.push([lo, hi]); }
        }
      }
    }
    found.sort((x, y) => x[0] - y[0]); const merged = [];
    for (const v of found) { const end = merged[merged.length - 1]; if (end && v[0] <= end[1] + EPS) end[1] = Math.max(end[1], v[1]); else merged.push(v); }
    return merged;
  }
  const complete = intervals => intervals.length === 1 && intervals[0][0] <= EPS && intervals[0][1] >= 1 - EPS;
  const covered = (a, b, masks, margin, budget) => complete(ranges(a, b, masks, margin, budget));
  function contains(outer, inner, budget) { return inner.parts.every(s => covered(s.a, s.b, outer, inner.radius, budget)); }
  function outline(o, g) {
    const xy = p => ({ x: p.x * g.x, y: p.y * g.y });
    if (o.kind === 'pen') return { parts: segments(o.points.map(xy)), radius: o.width * (o.points.length === 1 ? 1 : .5) + EPS };
    const a = xy(o.a), b = xy(o.b), left = Math.min(a.x, b.x), top = Math.min(a.y, b.y), right = Math.max(a.x, b.x), bottom = Math.max(a.y, b.y);
    let points, radius = o.width / 2 + EPS;
    if (o.kind === 'arrow') {
      const angle = Math.atan2(b.y - a.y, b.x - a.x), length = Math.max(12 * g.sourcePixel, o.width * 5);
      const wings = [angle - .45, angle + .45].map(t => ({ x: b.x - Math.cos(t) * length, y: b.y - Math.sin(t) * length }));
      return { radius, parts: [{ a, b }, ...wings.map(a => ({ a, b }))] };
    }
    if (o.kind === 'rect') {
      const r = Math.max(left + g.sourcePixel, right), d = Math.max(top + g.sourcePixel, bottom);
      points = [{ x: left, y: top }, { x: r, y: top }, { x: r, y: d }, { x: left, y: d }, { x: left, y: top }];
    }
    if (o.kind === 'ellipse') {
      const rx = Math.max(g.sourcePixel, (right - left) / 2), ry = Math.max(g.sourcePixel, (bottom - top) / 2), largest = Math.max(rx, ry);
      const n = Math.min(512, Math.max(32, Math.ceil(Math.PI * Math.sqrt(largest / (2 * g.pixel * .1)))));
      // This sag bound encloses the true curve: uncertainty never deletes visible ink.
      radius += largest * Math.PI ** 2 / (2 * n ** 2);
      points = Array.from({ length: n + 1 }, (_, i) => ({ x: (left + right) / 2 + rx * Math.cos(i * 2 * Math.PI / n), y: (top + bottom) / 2 + ry * Math.sin(i * 2 * Math.PI / n) }));
    }
    if (o.kind === 'text') {
      const candidate = g.textBounds[o.id], actual = candidate && ['x', 'y', 'right', 'bottom'].every(k => Number.isFinite(candidate[k])) && candidate.right >= candidate.x && candidate.bottom >= candidate.y ? candidate : null;
      const box = actual ? { left: actual.x * g.x, top: actual.y * g.y, right: actual.right * g.x, bottom: actual.bottom * g.y } :
        { left: left - o.size, top: top - o.size, right: right + o.size, bottom: bottom + o.size };
      return { box, actual: !!actual };
    }
    return { parts: segments(points), radius };
  }
  function boxContact(box, m) {
    return m.parts.some(s => {
      const x = band(s.a.x, s.b.x - s.a.x, box.left - m.radius, box.right + m.radius), y = band(s.a.y, s.b.y - s.a.y, box.top - m.radius, box.bottom + m.radius);
      return x && y && Math.max(x[0], y[0]) <= Math.min(x[1], y[1]);
    });
  }
  function boxCovered(box, masks, budget) {
    // Each cell's entire circumcircle must fit inside an existing capsule.
    // Conservative certificate for actual SVG text bounds, including whitespace.
    const dx = (box.right - box.left) / 16, dy = (box.bottom - box.top) / 16, radius = Math.hypot(dx, dy) / 2 + EPS;
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) {
      const p = { x: box.left + (x + .5) * dx, y: box.top + (y + .5) * dy };
      if (!covered(p, p, masks, radius, budget)) return false;
    }
    return true;
  }
  function optimize(objects, stroke, display) {
    const g = geometry(display), compact = simplify(stroke, g), cut = mask(compact, g), output = [];
    const budget = { left: 250000 };
    for (const o of objects) {
      if ((o.erasures || []).some(s => same(s, compact) || same(s, stroke))) { output.push(o); continue; }
      const shape = outline(o, g), box = shape.box || partBox(shape.parts, shape.radius);
      if (!overlaps(box, cut.box)) { output.push(o); continue; }
      const old = (o.erasures || []).map(s => mask(s, g));
      try {
        const touches = shape.box ? boxContact(shape.box, cut) : shape.parts.some(s => ranges(s.a, s.b, [cut], -shape.radius, budget).length);
        if (!touches) { output.push(o); continue; }
        if (contains(old, cut, budget)) { output.push(o); continue; }
        const all = [...old, cut];
        const gone = shape.box ? shape.actual && boxCovered(shape.box, all, budget) : shape.parts.every(s => covered(s.a, s.b, all, shape.radius, budget));
        if (gone) continue;
        if (shape.parts && !shape.parts.some(s => ranges(s.a, s.b, [cut], -shape.radius, budget).some(v =>
          !covered(lerp(s.a, s.b, v[0]), lerp(s.a, s.b, v[1]), old, shape.radius, budget)))) { output.push(o); continue; }
        const retained = (o.erasures || []).filter((s, i) => !contains([cut], old[i], budget));
        output.push({ ...o, erasures: [...retained, compact] });
      } catch (error) {
        if (error !== exhausted) throw error;
        // Never replace an uncertain calculation with more hidden masks.
        throw Error('圈画较复杂，请分成更短的擦除笔画，或先删除对象。');
      }
    }
    return output;
  }
  return { optimize };
});

;
/* Frame-relative drawing data and bounded edit history. No DOM, files or SDK. */
(function (root, factory) {
  const api = factory(typeof window === 'object' ? window.EVADrawingErase : require('./drawing-erase.js'));
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window === 'object') window.EVADrawingModel = api;
})(typeof globalThis === 'object' ? globalThis : this, function (eraser) {
  'use strict';
  const KINDS = Object.freeze(['pen', 'arrow', 'rect', 'ellipse', 'text']);
  const MAX_BYTES = 256 * 1024;
  const copy = value => JSON.parse(JSON.stringify(value));
  const defaultStyles = () => ({ color: '#ffd54f', widths: { pen: .004, arrow: .004, rect: .004, ellipse: .004 }, size: .04 });
  function validateStyles(value) {
    if (!value || Object.keys(value).sort().join(',') !== 'color,size,widths' || !/^#[0-9a-f]{6}$/i.test(value.color) ||
        !Number.isFinite(value.size) || value.size < .01 || value.size > .2 || !value.widths ||
        Object.keys(value.widths).sort().join(',') !== 'arrow,ellipse,pen,rect' ||
        Object.values(value.widths).some(n => !Number.isFinite(n) || n < .001 || n > .05)) throw Error('圈画工具设置无效，旧设置保留。');
    return copy(value);
  }
  const point = p => p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
  function validate(objects) {
    if (!Array.isArray(objects) || objects.length > 128 || JSON.stringify(objects).length * 2 > MAX_BYTES) throw Error('圈画内容达到本帧容量上限，可撤销或删除对象后继续。');
    const ids = new Set();
    for (const o of objects) {
      const keys = o && Object.keys(o).filter(k => k !== 'erasures').sort().join(',');
      if (o && Object.prototype.hasOwnProperty.call(o, 'erasures')) validateErasures(o.erasures);
      const expected = o && (o.kind === 'pen' ? 'color,id,kind,points,width' : o.kind === 'text' ? 'a,b,color,id,kind,size,text,width' : 'a,b,color,id,kind,width');
      if (keys !== expected) throw Error('圈画包含未知字段，未覆盖原件。');
      if (!o || !KINDS.includes(o.kind) || typeof o.id !== 'string' || !/^[\w-]{1,80}$/.test(o.id) || ids.has(o.id) ||
          !/^#[0-9a-f]{6}$/i.test(o.color) || !Number.isFinite(o.width) || o.width < .001 || o.width > .05)
        throw Error('圈画对象格式无法识别，未覆盖原件。');
      ids.add(o.id);
      if (o.kind === 'pen') {
        if (!Array.isArray(o.points) || !o.points.length || o.points.length > 2048 || !o.points.every(point)) throw Error('一笔过长或坐标无效，请分几笔绘制。');
      } else if (!point(o.a) || !point(o.b)) throw Error('圈画坐标无效。');
      if (o.kind === 'text' && (typeof o.text !== 'string' || !o.text.trim() || o.text.length > 4096 || !Number.isFinite(o.size) || o.size < .01 || o.size > .2))
        throw Error('画面文字为空、过长或字号无效。');
    }
    return copy(objects);
  }
  function bounds(o) {
    const points = o.kind === 'pen' ? o.points : [o.a, o.b];
    return { x: Math.min(...points.map(p => p.x)), y: Math.min(...points.map(p => p.y)),
      right: Math.max(...points.map(p => p.x)), bottom: Math.max(...points.map(p => p.y)) };
  }
  function transform(o, from, to, resize = false) {
    if (typeof resize === 'string') return resizeHandle(o, to, resize);
    const result = copy(o), box = bounds(o);
    const dx = Math.max(-box.x, Math.min(1 - box.right, to.x - from.x));
    const dy = Math.max(-box.y, Math.min(1 - box.bottom, to.y - from.y));
    const sx = resize ? Math.max(.02, Math.min(1, to.x) - box.x) / Math.max(.0001, box.right - box.x) : 1;
    const sy = resize ? Math.max(.02, Math.min(1, to.y) - box.y) / Math.max(.0001, box.bottom - box.y) : 1;
    const map = p => ({ x: Math.max(0, Math.min(1, resize ? box.x + (p.x - box.x) * sx : p.x + dx)),
      y: Math.max(0, Math.min(1, resize ? box.y + (p.y - box.y) * sy : p.y + dy)) });
    if (result.kind === 'pen') result.points = result.points.map(map);
    else { result.a = map(result.a); result.b = map(result.b); }
    if (resize && result.kind === 'text') result.size = Math.max(.01, Math.min(.2, result.size * Math.min(sx, sy)));
    return mapErasures(result, o, map, resize ? Math.sqrt(sx * sy) : 1);
  }
  function resizeHandle(o, to, handle) {
    const result = copy(o), clamp = n => Math.max(0, Math.min(1, n));
    if (o.kind === 'arrow' && ['a', 'b'].includes(handle)) {
      result[handle] = { x: clamp(to.x), y: clamp(to.y) };
      const old = bounds(o), next = bounds(result), sx = (next.right - next.x) / Math.max(.0001, old.right - old.x), sy = (next.bottom - next.y) / Math.max(.0001, old.bottom - old.y);
      return mapErasures(result, o, p => ({ x: clamp(next.x + (p.x - old.x) * sx), y: clamp(next.y + (p.y - old.y) * sy) }));
    }
    if (!['nw', 'ne', 'sw', 'se'].includes(handle)) return result;
    const box = bounds(o), west = handle.includes('w'), north = handle.includes('n');
    const anchor = { x: west ? box.right : box.x, y: north ? box.bottom : box.y };
    let x = west ? Math.min(anchor.x - .001, clamp(to.x)) : Math.max(anchor.x + .001, clamp(to.x));
    let y = north ? Math.min(anchor.y - .001, clamp(to.y)) : Math.max(anchor.y + .001, clamp(to.y));
    let sx = Math.abs(x - anchor.x) / Math.max(.0001, box.right - box.x), sy = Math.abs(y - anchor.y) / Math.max(.0001, box.bottom - box.y);
    if (o.kind === 'text') {
      const factor = Math.max(.01 / o.size, Math.min(.2 / o.size, sx, sy,
        (west ? anchor.x : 1 - anchor.x) / Math.max(.0001, box.right - box.x),
        (north ? anchor.y : 1 - anchor.y) / Math.max(.0001, box.bottom - box.y)));
      sx = sy = factor; result.size = o.size * factor;
    }
    const map = p => ({ x: clamp(anchor.x + (p.x - anchor.x) * sx), y: clamp(anchor.y + (p.y - anchor.y) * sy) });
    if (o.kind === 'pen') result.points = o.points.map(map); else { result.a = map(o.a); result.b = map(o.b); }
    return mapErasures(result, o, map, Math.sqrt(sx * sy));
  }
  // Hit only visible strokes (plus a few CSS pixels), never a hollow interior.
  function hitTest(objects, kind, p, geometry) {
    const w = geometry.width, h = geometry.height, q = { x: p.x * w, y: p.y * h };
    const xy = a => ({ x: a.x * w, y: a.y * h });
    const distance = (a, b) => {
      a = xy(a); b = xy(b); const dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(q.x - a.x - t * dx, q.y - a.y - t * dy);
    };
    for (let i = objects.length - 1; i >= 0; i--) {
      const o = objects[i]; if (o.kind !== kind || erasedAt(o, p, geometry)) continue;
      const b = bounds(o), tolerance = Math.max(5, o.width * Math.min(w, h) / 2 + 3);
      let hit = false;
      if (kind === 'text') hit = q.x >= b.x * w - 3 && q.x <= b.right * w + 3 && q.y >= b.y * h - 3 && q.y <= b.bottom * h + 3;
      else if (kind === 'pen') hit = o.points.some((v, index) => distance(index ? o.points[index - 1] : v, v) <= tolerance);
      else if (kind === 'arrow') {
        const angle = Math.atan2((o.b.y - o.a.y) * h, (o.b.x - o.a.x) * w);
        const size = Math.max(12 * w / (geometry.sourceWidth || w), o.width * Math.min(w, h) * 5);
        const ends = [angle - .45, angle + .45].map(a => ({ x: o.b.x - Math.cos(a) * size / w, y: o.b.y - Math.sin(a) * size / h }));
        hit = distance(o.a, o.b) <= tolerance || ends.some(p => distance(o.b, p) <= tolerance);
      }
      else if (kind === 'rect') {
        const corners = [{ x: b.x, y: b.y }, { x: b.right, y: b.y }, { x: b.right, y: b.bottom }, { x: b.x, y: b.bottom }];
        hit = corners.some((v, index) => distance(v, corners[(index + 1) % 4]) <= tolerance);
      } else if (kind === 'ellipse') {
        const rx = (b.right - b.x) * w / 2, ry = (b.bottom - b.y) * h / 2, cx = (b.x + b.right) * w / 2, cy = (b.y + b.bottom) * h / 2;
        const angle = Math.atan2((q.y - cy) / (ry || 1), (q.x - cx) / (rx || 1));
        hit = Math.hypot(q.x - cx - rx * Math.cos(angle), q.y - cy - ry * Math.sin(angle)) <= tolerance;
      }
      if (hit) return o;
    }
    return null;
  }

  const FADE_SECONDS = .25, MAX_ERASURES = 64;
  function validateErasures(value) {
    if (!Array.isArray(value) || value.length > MAX_ERASURES || value.reduce((n, s) => n + (s?.points?.length || 0), 0) > 4096)
      throw Error('擦除轨迹达到本对象上限，可撤销或删除对象后继续。');
    for (const s of value) if (!s || Object.keys(s).sort().join(',') !== 'points,width' || !Number.isFinite(s.width) || s.width < .001 || s.width > .3 ||
        !Array.isArray(s.points) || !s.points.length || s.points.length > 2048 || !s.points.every(point)) throw Error('擦除轨迹格式无效。');
    return copy(value);
  }
  function mapErasures(result, original, map, factor = 1) {
    if (original.erasures) result.erasures = original.erasures.map(s => ({ points: s.points.map(map), width: Math.max(.001, Math.min(.3, s.width * factor)) }));
    return result;
  }
  function segmentDistance(p, a, b, w = 1, h = 1) {
    const dx = (b.x - a.x) * w, dy = (b.y - a.y) * h;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * w * dx + (p.y - a.y) * h * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot((p.x - a.x) * w - t * dx, (p.y - a.y) * h - t * dy);
  }
  function erasedAt(o, p, geometry) {
    return (o.erasures || []).some(s => s.points.some((v, i) => segmentDistance(p, i ? s.points[i - 1] : v, v, geometry.width, geometry.height) <= s.width * Math.min(geometry.width, geometry.height) / 2));
  }
  function erase(objects, stroke, geometry) {
    validateErasures([stroke]);
    return validate(eraser.optimize(validate(objects), stroke, geometry));
  }
  function frameIndex(frames, time, duration = Infinity) {
    if (!Array.isArray(frames) || !frames.length || !Number.isFinite(time) || time < frames[0].time || time > duration) return -1;
    let a = 0, b = frames.length;
    while (a + 1 < b) { const m = (a + b) >> 1; if (frames[m].time <= time) a = m; else b = m; }
    return a;
  }
  function nativeAtFrame(items, frames, ordinal, duration) { return items.filter(n => frameIndex(frames, n.time, duration) === ordinal); }
  function visibleGroups(records, time, seconds = FADE_SECONDS, ordinal = null) {
    if (!Number.isFinite(time)) return [];
    if (seconds === 0) return records.filter(record => Number.isSafeInteger(ordinal) ? record.frameOrdinal === ordinal : Math.abs(time - record.time) < 1e-8).map(record => ({ record, opacity: 1 }));
    return records.map(record => ({ record, opacity: Math.max(0, 1 - Math.abs(time - record.time) / seconds) }))
      .filter(n => n.opacity > .00001).sort((a, b) => a.record.time - b.record.time || a.record.id.localeCompare(b.record.id));
  }

  function createEditor(initial = []) {
    let value = validate(initial), past = [];
    function trim() { while (past.length > 32 || past.reduce((n, v) => n + JSON.stringify(v).length * 2, 0) > 4 * 1024 ** 2) past.shift(); }
    return {
      snapshot: () => copy(value),
      replace(next) { next = validate(next); if (JSON.stringify(next) === JSON.stringify(value)) return false; past.push(value); value = next; trim(); return true; },
      undo() { if (!past.length) return false; value = past.pop(); return true; },
      canUndo: () => !!past.length
    };
  }
  function imageRect(rect, width, height) {
    if (!(rect.width > 0 && rect.height > 0 && width > 0 && height > 0)) return null;
    const scale = Math.min(rect.width / width, rect.height / height), w = width * scale, h = height * scale;
    return { left: rect.left + (rect.width - w) / 2, top: rect.top + (rect.height - h) / 2, width: w, height: h };
  }
  return { KINDS, MAX_BYTES, validate, bounds, transform, hitTest, defaultStyles, validateStyles, createEditor, imageRect, erase, erasedAt, validateErasures, frameIndex, nativeAtFrame, visibleGroups, FADE_SECONDS };
});

;
/* Independent transparent editor. Operations go through Session only. */
(function (root, factory) {
  const view = typeof window === 'object' ? window : null;
  const api = factory(view ? view.EVADrawingModel : require('./drawing-model.js'));
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (view) view.EVADrawingUI = api;
})(typeof globalThis === 'object' ? globalThis : this, function (model) {
  'use strict';
  function createDrawingUI({ document: doc, window: win, getSession, getState, canBegin, isKey, inlineFeedback = false, menuActive = () => false }) {
    const ids = ['screen', 'picture', 'drawingLayer', 'drawingPanel', 'drawingTool', 'drawingColor', 'drawingWidth', 'drawingSize',
      'drawingToolPen', 'drawingToolArrow', 'drawingToolRect', 'drawingToolEllipse', 'drawingToolText', 'drawingToolEraser',
      'drawingColorButton', 'drawingOptions', 'drawingProperties', 'drawingPalette', 'drawingWidthLabel', 'drawingWidthName', 'drawingSizeLabel',
      'drawingText', 'drawingTextDelete', 'drawingDelete', 'drawingSave', 'drawingCancel', 'drawingMessage', 'drawingNew',
      'showDrawings', 'drawingStatus', 'drawingExit', 'drawingExitMessage', 'drawingExitSave', 'drawingExitDiscard', 'drawingExitReturn'];
    const el = Object.fromEntries(ids.map(id => [id, doc.getElementById(id)]));
    if (ids.some(id => !el[id])) throw Error('圈画界面缺少必要元素。');
    const listeners = [], on = (n, t, f, options) => { n.addEventListener(t, f, options); listeners.push([n, t, f, options]); };
    const buttons = Object.fromEntries([...model.KINDS, 'eraser'].map(k => [k, el['drawingTool' + k[0].toUpperCase() + k.slice(1)]]));
    let editor = null, committed = [], editorKey = null, selected = null, drag = null, work = null, textDraft = null, temporaryVisible = true;
    let snapshot = null, geometry = null, width = 1280, height = 720, normalKey = null, tool = 'pen', styles = model.defaultStyles(), stylesRef = null;
    let eraserPoint = null, eraserWidth = .045, normalGroups = [], normalRecords = null, normalOrder = [], groupNodes = new Map(), lastRender = null;
    const maskPrefix = 'erase-' + Math.random().toString(36).slice(2) + '-';
    let composing = false, compositionEnd = -Infinity, exitResolve = null, exitPromise = null, exitFocus = null, destroyed = false;
    const session = () => getSession(), draft = () => snapshot?.drawings?.draft;
    const deletionPending = value => value?.comments?.draft?.kind === 'delete' ||
      value?.drawings?.draft?.kind === 'delete' || !!value?.drawings?.draft?.clearPending;
    const inputLocked = () => !!exitPromise || deletionPending(getState());
    const set = (n, k, v) => { if (n[k] !== v) n[k] = v; };
    const now = () => win.performance && typeof win.performance.now === 'function' ? win.performance.now() : Date.now();
    const objects = () => work || committed;
    const current = () => textDraft?.object || objects().find(o => o.id === selected);
    function hideLayer(hidden) {
      set(el.drawingLayer,'hidden',hidden);
      const marked=el.drawingLayer.hasAttribute?.('hidden');
      if(hidden){if(marked!==true)el.drawingLayer.setAttribute('hidden','');}else if(marked!==false)el.drawingLayer.removeAttribute?.('hidden');
    }
    function node(tag, attrs = {}) {
      const n = doc.createElementNS ? doc.createElementNS('http://www.w3.org/2000/svg', tag) : doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); return n;
    }
    function message(text) { set(el.drawingMessage, 'textContent', text); }
    function layout() {
      const canvas = el.picture.getBoundingClientRect(), screen = el.screen.getBoundingClientRect();
      width = Number(el.picture.width) || 1280; height = Number(el.picture.height) || 720;
      geometry = model.imageRect(canvas, width, height); if (!geometry) return;
      Object.assign(el.drawingLayer.style, { left: geometry.left - screen.left + 'px', top: geometry.top - screen.top + 'px', width: geometry.width + 'px', height: geometry.height + 'px' });
      el.drawingLayer.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      // CSS layout quantizes fractional image-fit dimensions. Pointer positions
      // must use the actually displayed SVG rectangle, not the unrounded plan.
      const displayed = el.drawingLayer.getBoundingClientRect();
      if (displayed.width > 0 && displayed.height > 0) geometry = { left: displayed.left, top: displayed.top, width: displayed.width, height: displayed.height };
      geometry.sourceWidth = width;
      layoutText();
    }
    function point(e) { return geometry ? { x: Math.max(0, Math.min(1, (e.clientX - geometry.left) / geometry.width)), y: Math.max(0, Math.min(1, (e.clientY - geometry.top) / geometry.height)) } : null; }
    const measure = el.picture.getContext?.('2d');
    function textWidth(value, font) {
      if (measure?.measureText) { measure.font = font + 'px "Segoe UI", "Microsoft YaHei UI", sans-serif'; return measure.measureText(value).width; }
      return [...value].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : .6), 0) * font;
    }
    function layoutText() {
      el.drawingTextDelete.hidden = !textDraft || el.drawingText.hidden;
      if (!textDraft || !geometry) return;
      const o = textDraft.object, font = o.size * Math.min(width, height) * geometry.width / width;
      const lines = el.drawingText.value.split('\n'), natural = Math.max(36, ...lines.map(s => textWidth(s, font))) + 14;
      const left = parseFloat(el.drawingLayer.style.left) + o.a.x * geometry.width - 4;
      const top = parseFloat(el.drawingLayer.style.top) + o.a.y * geometry.height - 4;
      const available = Math.max(36, (1 - o.a.x) * geometry.width + 4), boxWidth = Math.min(natural, available);
      const boxHeight = Math.max(font * 1.25 + 10, lines.length * font * 1.25 + 10);
      Object.assign(el.drawingText.style, { left: left + 'px', top: top + 'px', width: boxWidth + 'px',
        height: boxHeight + (natural > available ? 16 : 0) + 'px', fontSize: font + 'px', color: o.color,
        overflowX: natural > available ? 'auto' : 'hidden' });
      Object.assign(el.drawingTextDelete.style, { left: left + boxWidth - 9 + 'px', top: Math.max(2, top - 8) + 'px' });
      el.drawingTextDelete.disabled = el.drawingText.disabled;
    }
    function positionPopovers() {
      if (el.drawingPanel.hidden || !el.drawingPanel.closest?.('[data-graphite]')) return;
      const base = el.drawingPanel.getBoundingClientRect();
      for (const [panel, trigger] of [[el.drawingProperties, el.drawingOptions], [el.drawingPalette, el.drawingColorButton]]) {
        if (panel.hidden) continue;
        const r = trigger.getBoundingClientRect();
        panel.style.maxHeight = Math.max(40, win.innerHeight - 88) + 'px';
        const top = Math.max(44, Math.min(win.innerHeight - 44 - panel.offsetHeight, r.top + r.height / 2 - panel.offsetHeight / 2));
        panel.style.top = (top - base.top - el.drawingPanel.clientTop) + 'px';
        panel.style.bottom = 'auto';
      }
    }
    on(el.drawingPanel, 'scroll', positionPopovers, true);
    on(win, 'resize', () => win.requestAnimationFrame?.(positionPopovers));
    function properties() {
      const o = current();
      for (const [k, button] of Object.entries(buttons)) button.setAttribute('aria-pressed', String(k === tool));
      el.drawingTool.setAttribute('data-tool', tool);
      el.drawingColor.value = o?.color || styles.color; el.drawingColorButton.style.color = el.drawingColor.value;
      el.drawingWidthName.textContent = tool === 'eraser' ? '擦除直径' : '线宽';
      el.drawingWidth.min = tool === 'eraser' ? '.005' : '.001'; el.drawingWidth.max = tool === 'eraser' ? '.15' : '.05';
      el.drawingWidth.value = tool === 'eraser' ? eraserWidth : o && o.kind !== 'text' ? o.width : styles.widths[tool] || .004;
      el.drawingColorButton.hidden = tool === 'eraser';
      el.drawingSize.value = o?.kind === 'text' ? o.size : styles.size;
      el.drawingWidthLabel.hidden = tool === 'text'; el.drawingSizeLabel.hidden = tool !== 'text';
      el.drawingDelete.hidden = !o || !!textDraft && !el.drawingText.value.trim(); el.drawingDelete.disabled = !editor || !o;
      el.drawingOptions.setAttribute('aria-expanded', String(!el.drawingProperties.hidden));
      el.drawingColorButton.setAttribute('aria-expanded', String(!el.drawingPalette.hidden));
      positionPopovers();
      if (!el.drawingProperties.hidden || !el.drawingPalette.hidden) win.requestAnimationFrame?.(positionPopovers);
    }
    function closeProperties() { el.drawingProperties.hidden = el.drawingPalette.hidden = true; properties(); }
    function handles(o) {
      if (o.kind === 'arrow') return [['a', o.a], ['b', o.b]];
      const b = model.bounds(o); return [['nw', { x: b.x, y: b.y }], ['ne', { x: b.right, y: b.y }], ['sw', { x: b.x, y: b.bottom }], ['se', { x: b.right, y: b.bottom }]];
    }
    function render(value) {
      const nodes = [], scale = Math.min(width, height); groupNodes = new Map();
      const entries = editor ? value.map(o => ({ o, key: o.id, parent: nodes })) : normalGroups.flatMap(({ record, opacity }) => {
        const group = node('g', { 'data-drawing-group': record.id, opacity }); nodes.push(group); groupNodes.set(record.id, group);
        return record.objects.map(o => ({ o, key: record.id + '-' + o.id, parent: group }));
      });
      for (const { o, key, parent } of entries) {
        if (textDraft?.object.id === o.id) continue;
        const g = node('g', { 'data-object-id': o.id, fill: 'none', stroke: o.color, 'stroke-width': o.width * scale, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'none' });
        const x = o.a?.x * width, y = o.a?.y * height, x2 = o.b?.x * width, y2 = o.b?.y * height;
        if (o.kind === 'pen') {
          if (o.points.length === 1) g.appendChild(node('circle', { cx: o.points[0].x * width, cy: o.points[0].y * height, r: o.width * scale / 2, fill: o.color }));
          else g.appendChild(node('polyline', { points: o.points.map(p => p.x * width + ',' + p.y * height).join(' ') }));
        }
        if (o.kind === 'rect') g.appendChild(node('rect', { x: Math.min(x, x2), y: Math.min(y, y2), width: Math.max(1, Math.abs(x2 - x)), height: Math.max(1, Math.abs(y2 - y)) }));
        if (o.kind === 'ellipse') g.appendChild(node('ellipse', { cx: (x + x2) / 2, cy: (y + y2) / 2, rx: Math.max(1, Math.abs(x2 - x) / 2), ry: Math.max(1, Math.abs(y2 - y) / 2) }));
        if (o.kind === 'arrow') {
          const angle = Math.atan2(y2 - y, x2 - x), size = Math.max(12, o.width * scale * 5);
          g.appendChild(node('line', { x1: x, y1: y, x2, y2 }));
          g.appendChild(node('polyline', { points: [[x2 - Math.cos(angle - .45) * size, y2 - Math.sin(angle - .45) * size], [x2, y2], [x2 - Math.cos(angle + .45) * size, y2 - Math.sin(angle + .45) * size]].map(p => p.join(',')).join(' ') }));
        }
        if (o.kind === 'text') {
          const text = node('text', { x, y, fill: o.color, stroke: 'none', 'font-size': o.size * scale, 'font-family': 'Segoe UI, Microsoft YaHei UI, sans-serif', 'dominant-baseline': 'hanging' });
          o.text.split('\n').forEach((line, i) => { const span = node('tspan', { x, dy: i ? o.size * scale * 1.25 : 0 }); span.textContent = line || ' '; text.appendChild(span); }); g.appendChild(text);
        }
        if (o.erasures?.length) {
          const maskId = maskPrefix + key, defs = node('defs'), mask = node('mask', { id: maskId, maskUnits: 'userSpaceOnUse', maskContentUnits: 'userSpaceOnUse', x: 0, y: 0, width, height, 'mask-type': 'luminance' });
          mask.appendChild(node('rect', { x: 0, y: 0, width, height, fill: 'white', stroke: 'none' }));
          for (const cut of o.erasures) {
            const attrs = { fill: 'none', stroke: 'black', 'stroke-width': cut.width * scale, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
            mask.appendChild(cut.points.length === 1 ? node('circle', { cx: cut.points[0].x * width, cy: cut.points[0].y * height, r: cut.width * scale / 2, fill: 'black', stroke: 'none' })
              : node('polyline', { ...attrs, points: cut.points.map(p => p.x * width + ',' + p.y * height).join(' ') }));
          }
          defs.appendChild(mask); g.appendChild(defs); g.setAttribute('mask', 'url(#' + maskId + ')');
        }
        if (Array.isArray(parent)) parent.push(g); else parent.appendChild(g);
      }
      const o = value.find(v => v.id === selected);
      if (editor && o && !textDraft && temporaryVisible && draft()?.kind !== 'delete') for (const [handle, p] of handles(o)) {
        // Constant screen-size handles. No visible or invisible bounding rectangle.
        const rx = 2.6 * width / Math.max(1, geometry?.width || width), ry = 2.6 * height / Math.max(1, geometry?.height || height);
        nodes.push(node('ellipse', { cx: p.x * width, cy: p.y * height, rx: rx * 3, ry: ry * 3, fill: 'transparent', stroke: 'none', 'data-object-id': o.id, 'data-handle': handle, 'pointer-events': 'all' }));
        nodes.push(node('ellipse', { cx: p.x * width, cy: p.y * height, rx, ry, fill: '#c5c9cf', 'fill-opacity': '.78', stroke: '#262626', 'stroke-width': width / Math.max(1, geometry?.width || width),
          'pointer-events': 'none', cursor: ['a', 'b'].includes(handle) ? 'crosshair' : ['nw', 'se'].includes(handle) ? 'nwse-resize' : 'nesw-resize' }));
      }
      if (editor && tool === 'eraser' && eraserPoint) nodes.push(node('ellipse', { 'data-eraser-cursor': 'true', cx: eraserPoint.x * width, cy: eraserPoint.y * height, rx: eraserWidth * scale / 2, ry: eraserWidth * scale / 2, fill: '#ffffff08', stroke: '#ddd', 'stroke-opacity': '.65', 'stroke-width': width / Math.max(1, geometry?.width || width), 'pointer-events': 'none' }));
      el.drawingLayer.replaceChildren(...nodes); properties(); layoutText();
      lastRender = { value, editor, geometry, selected, tool, textDraft, visible: temporaryVisible, kind: draft()?.kind };
    }
    function publish(next) {
      if (inputLocked()) return false;
      try {
        if (editor.replace(next)) {
          const updated = editor.snapshot();
          const result = session()?.setDrawingObjects(updated);
          if (result?.status === 'ignored' || result?.status === 'failed') {
            if (!editor.undo()) editor = model.createEditor(committed);
            work = null; render(committed); return false;
          }
          committed = updated;
        }
        render(committed); return true;
      } catch (error) { work = null; message(error.message); render(committed); return false; }
    }
    function textObject(object, value) {
      if (value.length > 4096) throw Error('画面文字超过4096字，请缩短后保存。');
      const lines = value.split('\n'), size = object.size * Math.min(width, height);
      const length = Math.max(...lines.map(s => textWidth(s, size)));
      return { ...object, text: value, b: { x: Math.min(1, object.a.x + length / width), y: Math.min(1, object.a.y + lines.length * size * 1.25 / height) } };
    }
    function eraserGeometry() {
      const textBounds = Object.create(null);
      for (const element of el.drawingLayer.querySelectorAll('[data-object-id] > text')) {
        try {
          const b = element.getBBox();
          textBounds[element.parentNode.getAttribute('data-object-id')] = { x: b.x / width, y: b.y / height, right: (b.x + b.width) / width, bottom: (b.y + b.height) / height };
        } catch (_) { /* Hidden/unavailable glyph geometry: the model retains uncertain text. */ }
      }
      return { ...geometry, textBounds };
    }
    function commitText() {
      if (!textDraft) return;
      if (composing) throw Error('请先完成中文选字，再保存或切换工具。');
      const before = textDraft, value = el.drawingText.value;
      const next = committed.filter(o => o.id !== before.object.id);
      if (value.trim()) next.push(textObject(before.object, value));
      // Preserve original stacking order when editing an existing text.
      if (!before.fresh && value.trim()) { const index = committed.findIndex(o => o.id === before.object.id); const o = next.pop(); next.splice(index, 0, o); }
      textDraft = null; el.drawingText.hidden = true;
      if (!publish(next)) { textDraft = before; el.drawingText.hidden = false; throw Error(el.drawingMessage.textContent); }
      if (!value.trim()) selected = null;
    }
    function finish(event = null) {
      if (!drag || event && event.pointerId !== drag.pointerId) return;
      const before = drag, next = work; drag = null; work = null;
      try { if (el.drawingLayer.hasPointerCapture?.(before.pointerId)) el.drawingLayer.releasePointerCapture(before.pointerId); } catch (_) { /* Cancelled host pointer. */ }
      if (inputLocked()) { selected = null; render(committed); return; }
      if (before.erasing) { if (next) publish(next); else render(committed); return; }
      const o = next?.find(n => n.id === before.object.id);
      const valid = !before.creating || before.moved && o && (['pen', 'arrow'].includes(o.kind) || Math.abs(o.a.x - o.b.x) * geometry.width >= 1 && Math.abs(o.a.y - o.b.y) * geometry.height >= 1);
      if (next && valid) publish(next); else { session()?.setDrawingObjects(committed); render(committed); }
    }
    function flush() { finish(); commitText(); }
    function editText(object, fresh = false) {
      selected = object.id; textDraft = { object: { ...object }, fresh }; el.drawingText.value = fresh ? '' : object.text;
      el.drawingText.hidden = false; render(committed); layoutText(); el.drawingText.focus();
      if (!fresh) el.drawingText.select?.();
    }
    function chooseTool(kind) {
      if (!editor || composing || inputLocked()) return;
      try { flush(); } catch (error) { message(error.message); return; }
      if (tool !== kind) selected = null; eraserPoint = null; tool = kind;
      el.drawingProperties.hidden = el.drawingPalette.hidden = true; render(committed); el.drawingLayer.focus?.({ preventScroll: true });
    }
    for (const [kind, button] of Object.entries(buttons)) on(button, 'click', () => chooseTool(kind));
    on(el.drawingOptions, 'click', () => { el.drawingProperties.hidden = !el.drawingProperties.hidden; el.drawingPalette.hidden = true; properties(); });
    on(el.drawingColorButton, 'click', () => { el.drawingPalette.hidden = !el.drawingPalette.hidden; el.drawingProperties.hidden = true; properties(); });
    function changeStyle(field, value) {
      if (!editor || inputLocked() || ['saving', 'unknown'].includes(draft()?.status)) return;
      if (tool === 'eraser') { eraserWidth = Math.max(.005, Math.min(.15, Number(value))); properties(); return; }
      const next = model.validateStyles(styles);
      if (field === 'color') next.color = value; else if (field === 'size') next.size = Number(value); else next.widths[tool] = Number(value);
      try { model.validateStyles(next); } catch (error) { message(error.message); return; }
      const o = current();
      if (o) {
        let changed = { ...o, [field]: field === 'color' ? value : Number(value) };
        if (changed.kind === 'text' && field === 'size' && !textDraft) changed = textObject(changed, changed.text);
        if (textDraft) { textDraft.object = changed; if (el.drawingText.value.trim()) session()?.touchDrawing(); layoutText(); }
        else if (!publish(committed.map(n => n.id === o.id ? changed : n))) return;
      }
      styles = next;
      const result = session()?.setDrawingStyles?.(next);
      if (result?.status === 'failed') message(result.message);
      render(objects());
    }
    on(el.drawingColor, 'change', () => changeStyle('color', el.drawingColor.value));
    on(el.drawingWidth, 'change', () => changeStyle('width', el.drawingWidth.value));
    on(el.drawingSize, 'change', () => changeStyle('size', el.drawingSize.value));
    on(el.drawingPalette, 'click', event => {
      const swatch = event.target.closest?.('[data-drawing-color]'); if (!swatch) return;
      changeStyle('color', swatch.getAttribute('data-drawing-color')); el.drawingPalette.hidden = true; properties();
      if (!textDraft) el.drawingLayer.focus?.({ preventScroll: true });
    });
    on(el.drawingLayer, 'pointerdown', event => {
      if (!editor || !['editing', 'failed'].includes(draft()?.status) || inputLocked() || !temporaryVisible || event.button !== 0 || composing) return;
      layout(); const p = point(event); if (!p) return;
      const handle = event.target.getAttribute?.('data-handle'), handleId = event.target.getAttribute?.('data-object-id');
      try { flush(); } catch (error) { message(error.message); return; }
      event.preventDefault(); el.drawingLayer.focus?.({ preventScroll: true }); closeProperties();
      if (tool === 'eraser') {
        selected = null; drag = { pointerId: event.pointerId, erasing: true, original: committed, geometry: eraserGeometry(), stroke: { points: [p], width: eraserWidth } };
        try { work = model.erase(committed, drag.stroke, drag.geometry); render(work); } catch (e) { message(e.message); drag = null; work = null; }
        try { el.drawingLayer.setPointerCapture?.(event.pointerId); } catch (_) {}
        return;
      }
      const hit = handle && selected === handleId ? committed.find(o => o.id === handleId && o.kind === tool) : model.hitTest(committed, tool, p, geometry);
      if (hit) {
        selected = hit.id; drag = { pointerId: event.pointerId, start: p, original: committed, object: hit, handle: handle && hit.id === handleId ? handle : false, moved: false };
        el.drawingProperties.hidden = false; render(committed);
      } else {
        const id = 'o-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
        const object = { id, kind: tool, color: styles.color, width: styles.widths[tool] || .004,
          ...(tool === 'pen' ? { points: [p] } : { a: p, b: p }), ...(tool === 'text' ? { text: '', size: styles.size } : {}) };
        selected = null;
        if (tool === 'text') { editText(object, true); return; }
        drag = { pointerId: event.pointerId, start: p, original: committed, object, creating: true, moved: false }; render(committed);
      }
      try { el.drawingLayer.setPointerCapture?.(event.pointerId); } catch (_) { /* Window still owns pointerup. */ }
    });
    on(el.drawingLayer, 'dblclick', event => {
      if (!editor || tool !== 'text' || composing || !temporaryVisible || inputLocked()) return;
      layout(); const hit = model.hitTest(committed, 'text', point(event), geometry);
      if (hit) { finish(); editText(hit); event.preventDefault(); }
    });
    on(win, 'pointermove', event => {
      if (!editor || !temporaryVisible || inputLocked()) return;
      const p = point(event); if (!p) return;
      if (!drag) {
        if (tool === 'eraser' && event.target === el.drawingLayer) { eraserPoint = p; render(committed); }
        if (event.target === el.drawingLayer) el.drawingLayer.style.cursor = model.hitTest(committed, tool, p, geometry) ? 'move' : tool === 'text' ? 'text' : 'crosshair';
        return;
      }
      if (event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      if (drag.erasing) {
        eraserPoint = p;
        const last = drag.stroke.points[drag.stroke.points.length - 1];
        if (Math.hypot((p.x - last.x) * geometry.width, (p.y - last.y) * geometry.height) < 1) return;
        if (drag.stroke.points.length >= 512) { finish(); message('这一段擦除已完成，请松手后继续。'); return; }
        drag.stroke.points.push(p);
        try { work = model.erase(drag.original, drag.stroke, drag.geometry); render(work); } catch (e) { finish(); message(e.message); }
        return;
      }
      const moved = Math.hypot((p.x - drag.start.x) * geometry.width, (p.y - drag.start.y) * geometry.height) >= 3;
      if (!drag.moved && !moved) return;
      const firstMove = !drag.moved; drag.moved = true;
      let o = drag.object;
      if (!drag.creating) o = model.transform(o, drag.start, p, drag.handle);
      else if (o.kind === 'pen') {
        const points = work?.find(n => n.id === o.id)?.points || o.points, last = points[points.length - 1];
        if (Math.hypot((p.x - last.x) * geometry.width, (p.y - last.y) * geometry.height) < .5) return;
        if (points.length >= 2048) { finish(); message('这一笔达到长度上限，请分几笔继续。'); return; }
        o = { ...o, points: [...points, p] };
      } else o = { ...o, b: p };
      selected = o.id; work = drag.creating ? [...drag.original, o] : drag.original.map(n => n.id === o.id ? o : n);
      if (firstMove) session()?.touchDrawing(); render(work);
    });
    on(win, 'pointerup', finish); on(win, 'pointercancel', finish); on(win, 'blur', () => finish());
    // Element resizing (including sidebar transitions) does not emit window resize.
    // Relayout only: keep SVG objects, drafts and pointer state intact.
    const layoutObserver = win.ResizeObserver ? new win.ResizeObserver(() => {
      if (!destroyed && snapshot?.drawings && !el.drawingLayer.hidden) layout();
    }) : null;
    layoutObserver?.observe(el.screen); layoutObserver?.observe(el.picture);
    on(el.drawingLayer, 'selectstart', event => event.preventDefault());
    on(el.screen, 'pointerdown', event => {
      if (event.target?.closest?.('input,textarea,[contenteditable]')) return;
      const selection = win.getSelection?.();
      if (selection && (el.drawingLayer.contains?.(selection.anchorNode) || el.drawingLayer.contains?.(selection.focusNode))) selection.removeAllRanges();
    }, true);
    // SVG uses source dimensions in its viewBox: resizing needs geometry only,
    // not rebuilding every shape/text node. The observer follows sidebar motion.
    on(win, 'resize', () => { if (snapshot?.drawings && (editor || !el.drawingLayer.hidden)) { finish(); if(!layoutObserver)layout(); } });
    on(el.screen, 'wheel', event => {
      if (!editor || !temporaryVisible || !['editing', 'failed'].includes(draft()?.status) || event.altKey || event.metaKey || !Number.isFinite(event.deltaY) || !event.deltaY) return;
      if (event.target?.closest?.('.drawing-palette,input[type=color]')) return;
      event.preventDefault();
      const direction = event.deltaY < 0 ? 1 : -1;
      if (tool === 'eraser') changeStyle('width', eraserWidth + direction * .005);
      else if (tool === 'text') changeStyle('size', Math.max(.01, Math.min(.2, (current()?.size || styles.size) + direction * .002)));
      else changeStyle('width', Math.max(.001, Math.min(.05, (current()?.width || styles.widths[tool]) + direction * .001)));
    }, { passive: false });
    function undo() {
      if (!editor || inputLocked()) return;
      try { flush(); } catch (error) { message(error.message); return; }
      if (!editor.undo()) return;
      committed = editor.snapshot(); selected = null; session()?.setDrawingObjects(committed); render(committed);
    }
    function removeSelected() {
      if (!editor || !selected || inputLocked()) return;
      textDraft = null; el.drawingText.hidden = true;
      if (publish(committed.filter(o => o.id !== selected))) selected = null; render(committed);
    }
    on(el.drawingDelete, 'click', removeSelected);
    on(el.drawingTextDelete, 'pointerdown', e => e.preventDefault());
    on(el.drawingTextDelete, 'click', () => { if (!el.drawingTextDelete.disabled) { removeSelected(); el.drawingLayer.focus?.({ preventScroll: true }); } });
    on(el.drawingText, 'input', () => { if (!textDraft) return; if (el.drawingText.value.trim() || !textDraft.fresh) session()?.touchDrawing(); layoutText(); });
    on(el.drawingText, 'compositionstart', () => { composing = true; });
    on(el.drawingText, 'compositionend', () => { composing = false; compositionEnd = now(); if (textDraft && el.drawingText.value.trim()) session()?.touchDrawing(); layoutText(); });
    function begin(id = null, kind = 'edit') { if (!canBegin() || !session()?.beginDrawing) return; return session().beginDrawing(id, kind).catch(error => message(error.message)); }
    on(el.drawingNew, 'click', () => begin());
    async function save() {
      if (composing) return false;
      const hideExit = inlineFeedback && !!exitResolve;
      try {
        flush();
        if (hideExit) el.drawingExit.hidden = true;
        const r = await session()?.saveDrawing();
        if (r?.status === 'confirmation-required' && exitResolve && !inlineFeedback) finishExit(false);
        if (hideExit && exitResolve && !['saved', 'cancelled', 'confirmation-required'].includes(r?.status)) el.drawingExit.hidden = false;
        return r?.status === 'saved' || r?.status === 'cancelled';
      }
      catch (error) { if (hideExit && exitResolve) el.drawingExit.hidden = false; message(error.message); return false; }
    }
    on(el.drawingSave, 'click', () => { if (!exitPromise) return save(); });
    function finishExit(result) {
      const done = exitResolve, previous = exitFocus;
      exitResolve = null; exitPromise = null; exitFocus = null; el.drawingExit.hidden = true;
      delete el.drawingExit.dataset.keyboardChoice;
      if (done && !result && editor && !destroyed) update(getState());
      if (!result && previous?.isConnected) previous.focus();
      if (done) done(result);
    }
    async function confirmClear(id) {
      const result = await session()?.confirmDrawingClear?.(id);
      if (exitResolve && result?.status === 'saved') finishExit(true);
      return result;
    }
    function cancelClear() {
      if (!session()?.cancelDrawingClear?.()) return false;
      if (exitResolve) finishExit(false);
      return true;
    }
    async function confirmExit(reason = '关闭或载入其他视频') {
      if (exitPromise) return exitPromise;
      if (deletionPending(getState())) return false;
      try { flush(); } catch (error) { message(error.message); }
      const value = getState().drawings?.draft;
      if (!value) return true;
      const editorExit = inlineFeedback && (reason === '退出标注' || reason === '退出绘图');
      if (editorExit && value.noteCleared) { await save(); return false; }
      // Reopening a frame with surviving shared graphics can change its native
      // links. The user can leave an untouched editor without a discard prompt.
      const onlyLinksChanged = (value.linkChanged || value.mergeNeeded) && !value.noteDirty && !value.nativeAttempt &&
        JSON.stringify(value.objects) === value.original;
      if ((!value.dirty || onlyLinksChanged) && !textDraft) return session()?.cancelDrawing() !== false;
      if (inlineFeedback) exitFocus = editorExit ? el.drawingExit.closest?.('.shell-editor')?.querySelector('textarea') || doc.activeElement : doc.activeElement;
      el.drawingExitReturn.hidden = editorExit;
      el.drawingExitSave.textContent = editorExit ? '保存并退出' : '保存后继续';
      el.drawingExit.hidden = false;
      el.drawingExitMessage.textContent = editorExit ? '标注未保存' : '标注尚未保存。';
      exitPromise = new Promise(resolve => { exitResolve = resolve; });
      el.drawingLayer.style.pointerEvents = 'none';
      (editorExit ? el.drawingExit : el.drawingExitReturn).focus(); return exitPromise;
    }
    on(el.drawingExitSave, 'click', async () => {
      if (await save()) finishExit(true);
      else if (exitResolve && !el.drawingExit.hidden) el.drawingExitMessage.textContent = '保存未完成，圈画仍保留。' + (getState().drawings?.draft?.message || el.drawingMessage.textContent || '请返回编辑检查，或明确放弃修改。');
    });
    on(el.drawingExitDiscard, 'click', () => { if (session()?.cancelDrawing() !== false) finishExit(true); });
    on(el.drawingExitReturn, 'click', () => finishExit(false));
    on(el.drawingCancel, 'click', () => { confirmExit('退出绘图').catch(error => message(error.message)); });
    function toggle() {
      if (editor) { finish(); temporaryVisible = !temporaryVisible; update(snapshot); }
      else session()?.setDrawingsVisible?.(!snapshot?.drawings?.visible);
    }
    on(el.showDrawings, 'change', () => { if (!editor) session()?.setDrawingsVisible?.(el.showDrawings.checked); });
    on(win, 'keydown', event => {
      if (event.key === 'Escape' && menuActive()) return;
      if (destroyed || event.defaultPrevented || event.isComposing || event.keyCode === 229 || composing || now() - compositionEnd < 50) return;
      if (exitPromise) return;
      if (getState().comments?.draft?.kind === 'delete' || session()?.confirmDrawingClear && (draft()?.kind === 'delete' || draft()?.clearPending)) return;
      if (isKey(event, 'H')) { if (session()) { event.preventDefault(); toggle(); } return; }
      if (isKey(event, 'D')) { if (!event.repeat && (editor || canBegin())) { event.preventDefault(); if (editor) save(); else begin(); } return; }
      if (!editor || event.repeat || event.altKey || event.metaKey) return;
      const input = event.target?.isContentEditable || event.target?.closest?.('input,textarea,select,[contenteditable]');
      if (event.key === 'Escape') { event.preventDefault(); confirmExit('退出绘图'); return; }
      if ((event.key === 'Enter' || event.code === 'NumpadEnter') && !event.shiftKey && !event.ctrlKey) {
        if (event.target?.closest?.('button,select,input')) return;
        event.preventDefault(); save(); return;
      }
      if (input) return;
      if (event.ctrlKey && !event.shiftKey && String(event.key).toLowerCase() === 'z') { event.preventDefault(); undo(); }
      else if (event.ctrlKey && !event.shiftKey && String(event.key).toLowerCase() === 'y') event.preventDefault();
      else if (!event.ctrlKey && !event.shiftKey && event.key === 'Delete') { event.preventDefault(); removeSelected(); }
    });

    function normalObjects() {
      const found = model.visibleGroups(snapshot?.drawings?.records || [], snapshot?.playback?.time, snapshot?.interactionSettings?.drawingFadeSeconds ?? model.FADE_SECONDS, snapshot?.playback?.frameOrdinal);
      const ids = new Set(found.map(n => n.record.id));
      normalOrder = normalOrder.filter(id => ids.has(id));
      for (const n of found) if (!normalOrder.includes(n.record.id)) normalOrder.push(n.record.id);
      normalGroups = normalOrder.map(id => found.find(n => n.record.id === id));
      return normalGroups.flatMap(n => n.record.objects);
    }
    function update(value) {
      snapshot = value; const state = value.drawings, d = state?.draft;
      if (drag && inputLocked()) finish();
      if (normalRecords !== state?.records) { normalRecords = state?.records; normalKey = null; }
      if (state?.styles && state.styles !== stylesRef) { stylesRef = state.styles; styles = model.validateStyles(state.styles); }
      const key = d ? value.epoch + ':' + d.id : null;
      if (key !== editorKey) {
        editorKey = key; drag = null; work = null; textDraft = null; selected = null; temporaryVisible = true; editor = null; committed = []; composing = false; normalKey = null;
        if (d && d.status !== 'pausing') { editor = model.createEditor(d.objects); committed = editor.snapshot(); }
        el.drawingText.hidden = true; el.drawingLayer.replaceChildren(); closeProperties();
      } else if (d && !editor && d.status !== 'pausing') { editor = model.createEditor(d.objects); committed = editor.snapshot(); }
      const active = !!d;
      set(el.drawingPanel,'hidden',!active || !value.interactionSettings?.drawingToolbar && d.kind !== 'delete');
      set(el.drawingMessage,'hidden',!active || inlineFeedback && (d.status === 'pausing' || d.kind === 'delete' || d.clearPending || !!d.message || !!exitPromise));
      set(el.showDrawings,'checked',state?.visible !== false);
      set(el.showDrawings,'disabled',active || !session());set(el.drawingNew,'disabled',!canBegin() || state?.status !== 'ready');
      const notice = state?.message && state.message !== '圈画与文字已保存。' ? state.message : '';
      const completion = notice ? null : state?.completion;
      if (completion) el.drawingStatus.setAttribute('data-drawing-completion', String(completion.id));
      else el.drawingStatus.removeAttribute?.('data-drawing-completion');
      set(el.drawingStatus,'textContent',notice || completion?.text || '');
      const shown = active ? temporaryVisible : state?.visible !== false;
      if (active && (!shown || d.kind === 'delete')) closeProperties();
      set(el.drawingText,'hidden',!textDraft || !shown);set(el.drawingTextDelete,'hidden',el.drawingText.hidden);
      set(el.drawingLayer.style,'pointerEvents',active && shown && !inputLocked() ? 'auto' : 'none');
      const valueObjects = active ? objects() : normalObjects();
      hideLayer(!shown || !active && !valueObjects.length || !['paused', 'playing', 'seeking'].includes(value.state));
      if (active) {
        if (geometry === null || normalKey !== key) { layout(); normalKey = key; }
        message(d.message || (shown ? d.kind === 'delete' ? '确认删除这条圈画标注？' : '' : '圈画已临时隐藏，按H恢复后继续绘图。'));
        set(el.drawingSave, 'textContent', '✓');
        set(el.drawingSave.dataset, 'tooltip', d.status === 'unknown' ? '核对并保存' : d.kind === 'delete' ? '确认清除' : '保存（D）');
        set(el.drawingSave, 'ariaLabel', el.drawingSave.dataset.tooltip);
        set(el.drawingSave, 'disabled', !['editing', 'failed', 'unknown'].includes(d.status));
        for (const control of [...Object.values(buttons), el.drawingColorButton, el.drawingOptions, el.drawingColor, el.drawingWidth, el.drawingSize, el.drawingText, el.drawingDelete]) control.disabled = !shown || d.kind === 'delete' || !['editing', 'failed'].includes(d.status);
        // Playback/status notifications do not change the editor's picture.
        // Direct pointer/tool edits still render immediately through render().
        if (!lastRender || lastRender.value !== valueObjects || lastRender.editor !== editor || lastRender.geometry !== geometry ||
            lastRender.selected !== selected || lastRender.tool !== tool || lastRender.textDraft !== textDraft ||
            lastRender.visible !== temporaryVisible || lastRender.kind !== d.kind) render(valueObjects);
        else { properties(); layoutText(); }
      } else {
        const nextKey = value.epoch + ':' + normalGroups.map(n => n.record.id).join('|') + ':' + (state?.visible !== false);
        if (nextKey !== normalKey) { normalKey = nextKey; if (valueObjects.length) layout(); render(valueObjects); }
        else for (const n of normalGroups) groupNodes.get(n.record.id)?.setAttribute('opacity', String(n.opacity));
      }
    }
    function menuState() {
      const d = draft(), ready = !!editor && !inputLocked() && !composing;
      const editable = ready && temporaryVisible && ['editing', 'failed'].includes(d?.status);
      return { enabled: ready && now() - compositionEnd >= 50 && ['editing', 'failed', 'unknown'].includes(d?.status),
        tap: 'save', color: current()?.color || styles.color,
        items: [{ id: 'types', label: '类型', symbol: '✎', disabled: !editable,
          children: [['pen','手写','✎'],['arrow','箭头','↗'],['rect','矩形','▭'],['ellipse','椭圆','○'],['text','画面文字','T']].map(([id,label,symbol]) => ({ id, label, symbol, selected: tool === id, disabled: !editable })) },
          { id: 'eraser', label: '橡皮', symbol: '◇', selected: tool === 'eraser', disabled: !editable },
          { id: 'color', label: '颜色', symbol: '●', disabled: !editable || tool === 'eraser' },
          { id: 'undo', label: '撤销', symbol: '↶', disabled: !editable || !editor.canUndo() && !textDraft && !work }] };
    }
    function menuCommand(id, value) {
      const m = menuState(); if (!m.enabled) return;
      if (id === 'save') return save();
      const item = m.items.flatMap(n => [n, ...(n.children || [])]).find(n => n.id === id); if (!item || item.disabled) return;
      if (model.KINDS.includes(id) || id === 'eraser') chooseTool(id);
      else if (id === 'color' && typeof value === 'string') changeStyle('color', value);
      else if (id === 'undo') undo();
    }
    return { update, begin, confirmExit, confirmClear, cancelClear, finishExit, flush, menuState, menuCommand,
      exitPrompt: () => exitPromise ? el.drawingExit : null,
      destroy() { destroyed = true; layoutObserver?.disconnect(); listeners.forEach(([n, t, f, o]) => n.removeEventListener(t, f, o)); if (exitResolve) finishExit(false); },
      reset() { editorKey = null; editor = null; committed = []; drag = null; work = null; textDraft = null; normalKey = null; normalOrder = []; normalGroups = []; groupNodes.clear(); if (exitResolve) finishExit(false); } };
  }
  return { createDrawingUI };
});

;
/* Pure mouse gesture recognition. No DOM, timers, player or filesystem. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(typeof window==='object')window.EVAScreenGestures=api;})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const multiplier = e => e.shiftKey === e.ctrlKey ? 1 : e.shiftKey ? 2 : .5;
  // Horizontal Ctrl is one quarter of the chosen frame speed. Vertical rate
  // adjustment retains its existing half-step precision.
  const frameMultiplier=e=>e.shiftKey===e.ctrlKey?1:e.shiftKey?2:.25;
  const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
  const pixelsPerFrame=seconds=>clamp(240/seconds,2,8);
  function createGesture(){
    let value=null;
    function down(e,context){
      if(value||e.button!==0||!Number.isFinite(e.x)||!Number.isFinite(e.y)||!(context.width>0)||!(context.range.end>context.range.start))return false;
      // Frame mapping belongs to the owning player. Keep source ordinals rather
      // than inferring frame count from duration/FPS, including for VFR media.
      const bounds={minOrdinal:context.minOrdinal,maxOrdinal:context.maxOrdinal},frameAt=context.frameAt;
      const first=typeof frameAt==='function'?frameAt(context.range.start,bounds):null,last=typeof frameAt==='function'?frameAt(context.range.end,bounds):null;
      const frame=typeof frameAt==='function'?frameAt(context.time,bounds):null;
      const mapped=first&&last&&frame&&[first.ordinal,last.ordinal,frame.ordinal].every(Number.isSafeInteger);
      const spacing=pixelsPerFrame(context.range.end-context.range.start);
      const loopSpacing=mapped&&context.range.focused?context.width/Math.max(1,last.ordinal-first.ordinal):0;
      value={id:e.id,epoch:context.epoch,x:e.x,y:e.y,lastX:e.x,lastY:e.y,lastAt:e.at,at:e.at,axis:null,held:false,moved:false,sustained:false,
        range:{...context.range},pixelsPerFrame:Math.max(spacing,loopSpacing),width:context.width,time:mapped?frame.time:context.time,ordinal:mapped?frame.ordinal:null,
        minOrdinal:mapped?first.ordinal:null,maxOrdinal:mapped?last.ordinal:null,frameAt,frameOrigin:mapped?frame.ordinal:null,pixelOffset:0,
        rate:context.rate,step:context.step,carry:0,axisAt:null,travel:0,horizontalOnly:!!context.horizontalOnly};
      return true;
    }
    function hold(){if(!value||value.axis||value.moved)return false;value.held=true;return true;}
    function move(e){
      if(!value||value.id!==e.id||!Number.isFinite(e.x)||!Number.isFinite(e.y))return null;
      const v=value,dx=e.x-v.x,dy=e.y-v.y,first=!v.axis;
      v.travel=Math.hypot(dx,dy); v.moved ||= v.travel >= 6;
      if(!v.axis){
        if(v.horizontalOnly){if(Math.abs(dx)<6)return null;v.axis='x';}
        else {
        if(Math.max(Math.abs(dx),Math.abs(dy))<6)return null;
        if(Math.abs(dx)>Math.abs(dy)*1.15)v.axis='x';else if(Math.abs(dy)>Math.abs(dx)*1.15)v.axis='y';else return null;
        }
        v.axisAt=e.at;
      }
      const mx=e.x-v.lastX,my=v.lastY-e.y,dt=Math.max(1,e.at-v.lastAt),factor=multiplier(e);
      v.lastX=e.x;v.lastY=e.y;v.lastAt=e.at;
      if(v.axis==='x'){
        const direction=mx<0?'left':'right';
        if(v.ordinal===null)return {kind:'direction',direction};
        // Integrate weighted pixels first: dividing each event separately can
        // make a return drag disagree by one frame at fractional scales.
        v.pixelOffset=clamp(v.pixelOffset+mx*frameMultiplier(e),(v.minOrdinal-v.frameOrigin)*v.pixelsPerFrame,(v.maxOrdinal-v.frameOrigin)*v.pixelsPerFrame);
        const delta=v.pixelOffset/v.pixelsPerFrame;
        const next=clamp(v.frameOrigin+Math.trunc(delta+Math.sign(delta)*1e-9),v.minOrdinal,v.maxOrdinal);
        const frame=v.frameAt(v.time,{ordinal:next,minOrdinal:v.minOrdinal,maxOrdinal:v.maxOrdinal});
        if(!frame||frame.ordinal!==next||!Number.isFinite(frame.time))return {kind:'direction',direction};
        v.ordinal=next;v.time=frame.time;
        return {kind:'seek',time:v.time,ordinal:v.ordinal,direction};
      }
      if(!mx&&!my)return null;
      if(first){
        v.rate=clamp(Math.round((v.rate+Math.sign(my)*v.step*factor)*1000)/1000,.1,4);
        return {kind:'rate',rate:v.rate,direction:my<0?'down':'up'};
      }
      // A brief fast flick changes one step. Slow or sustained movement repeats
      // by travelled distance; holding still never runs a repeating timer.
      if(e.at-v.axisAt<140&&Math.abs(my)/dt>.6)return {kind:'direction',direction:my<0?'down':'up'};
      if(v.carry&&Math.sign(v.carry)!==Math.sign(my))v.carry=0;
      v.carry+=my;
      const steps=Math.trunc(v.carry/28);
      if(!steps)return {kind:'direction',direction:my<0?'down':'up'};
      v.carry-=steps*28;v.sustained=true;
      v.rate=clamp(Math.round((v.rate+steps*v.step*factor)*1000)/1000,.1,4);
      return {kind:'rate',rate:v.rate,direction:my<0?'down':'up'};
    }
    function end(id){if(!value||id!==undefined&&id!==value.id)return null;const old=value;value=null;return old.axis==='x'?(old.ordinal===null?null:{kind:'seek',time:old.time,ordinal:old.ordinal,final:true}):!old.moved&&!old.held?{kind:'toggle'}:null;}
    return {down,hold,move,end,cancel:()=>{value=null;},snapshot:()=>value?{...value,range:{...value.range}}:null};
  }
  return {createGesture,multiplier,frameMultiplier,pixelsPerFrame};
});

;
/* Screen input and quiet direction feedback; calls existing transport only. */
(function(root,factory){const api=factory(typeof window==='object'?window.EVAScreenGestures:require('./screen-gestures.js'));if(typeof module==='object'&&module.exports)module.exports=api;if(typeof window==='object')window.EVAScreenGestureUI=api;})(typeof globalThis==='object'?globalThis:this,function(model){
  'use strict';
  function createScreenGestureUI({document:doc,window:win,getContext,seek,rate,toggle=()=>{},start=()=>{},release:released=()=>{},now=()=>win.performance.now()}){
    const screen=doc.getElementById('screen'),ring=doc.getElementById('screenGestureRing'),toast=doc.getElementById('screenRateHint'),machine=model.createGesture();
    if(!screen||!ring||!toast)throw Error('画面手势提示元素缺失。');
    const listeners=[],on=(n,t,f,o)=>{n.addEventListener(t,f,o);listeners.push([n,t,f,o]);};
    const later=(fn,ms)=>(win.setTimeout||setTimeout).call(win,fn,ms),clear=id=>(win.clearTimeout||clearTimeout).call(win,id);
    let holdTimer=null,hideTimer=null,frame=null,queued=null,epoch=null,destroyed=false,origin=null,hintEpoch=null,geometry=null,lastDirection='',hintPlacement='keyboard';
    const attributes=new WeakMap(),set=(n,k,v)=>{if(n[k]!==v)n[k]=v;},attr=(n,k,v)=>{let values=attributes.get(n);if(!values){values=new Map();attributes.set(n,values);}if(values.get(k)!==v){values.set(k,v);n.setAttribute(k,v);}};
    const rect=()=>geometry||(geometry=screen.getBoundingClientRect());
    const event=e=>({id:e.pointerId,x:e.clientX,y:e.clientY,at:now(),button:e.button,shiftKey:!!e.shiftKey,ctrlKey:!!e.ctrlKey});
    function cancelTimer(){if(holdTimer!==null)clear(holdTimer);holdTimer=null;}
    function flush(final=false){
      if(frame!==null){(win.cancelAnimationFrame||clearTimeout).call(win,frame);frame=null;}
      const item=queued;queued=null;if(item)seek(item.time,final,item.ordinal);
    }
    function release(old=machine.snapshot()){machine.cancel();cancelTimer();queued=null;
      if(frame!==null){(win.cancelAnimationFrame||clearTimeout).call(win,frame);frame=null;}
      attr(ring,'data-open','false');attr(ring,'aria-hidden','true');
      if(old)try{if(screen.hasPointerCapture?.(old.id))screen.releasePointerCapture(old.id);}catch(_){}
      origin=null;geometry=null;lastDirection='';
      released();
    }
    function show(direction){
      const value=machine.snapshot();if(!value||!origin)return;
      const r=rect();lastDirection=direction||'';
      set(ring.style,'left',Math.max(58,Math.min(Math.max(58,r.width-58),origin.x-r.left))+'px');
      set(ring.style,'top',Math.max(58,Math.min(Math.max(58,r.height-58),origin.y-r.top))+'px');
      attr(ring,'data-open','true');attr(ring,'aria-hidden','false');
      attr(ring,'data-direction',lastDirection);attr(ring,'data-held',String(value.held));
      attr(ring,'data-selection',String(value.horizontalOnly));
    }
    function hideHint(){
      if(hideTimer!==null)clear(hideTimer);
      hideTimer=null;hintEpoch=null;attr(toast,'data-open','false');
    }
    function positionHint(placement){
      if(placement==='keyboard'){set(toast.style,'left','18px');set(toast.style,'top','16px');}
      else if(origin){const r=rect(),offset=placement==='up'?-82:placement==='down'?82:0;
        set(toast.style,'left',Math.max(45,Math.min(r.width-45,(parseFloat(ring.style.left)||origin.x-r.left)))+'px');
        set(toast.style,'top',Math.max(24,Math.min(r.height-24,(parseFloat(ring.style.top)||origin.y-r.top)+offset))+'px');}
    }
    function hint(value,placement='keyboard') {
      hintEpoch=getContext().epoch;hintPlacement=placement;set(toast,'textContent',Number(value.toFixed(3))+'×');attr(toast,'data-placement',placement);positionHint(placement);
      attr(toast,'data-open','true');if(hideTimer!==null)clear(hideTimer);
      hideTimer=later(hideHint,800);
    }
    function apply(action){
      if(!action)return;
      show(action.direction);
      if(action.kind==='seek'){
        queued=action;
        if(frame===null)frame=(win.requestAnimationFrame||((fn)=>later(fn,16))).call(win,()=>{frame=null;const pending=queued;queued=null;if(pending)seek(pending.time,false,pending.ordinal);});
      }else if(action.kind==='rate'){
        if(getContext().canRate===false)return;
        const v=machine.snapshot();rate(action.rate);
        if(v&&getContext().enabled&&epoch===getContext().epoch)hint(action.rate,v.held||v.sustained?'center':action.direction);
      }
    }
    on(screen,'pointerdown',e=>{
      const context=getContext();
      if(destroyed||!context.enabled||!context.canStart||e.button!==0||e.altKey||e.metaKey||e.target?.closest?.('button,input,textarea,select,a,[contenteditable],.drawing-panel'))return;
      // A new down proves the old same mouse press has ended even if its up
      // was swallowed by the OS without a blur/cancel notification.
      if(machine.snapshot()?.id===e.pointerId)release();
      if(!machine.down(event(e),context))return;
      start();
      hideHint();
      e.preventDefault();screen.tabIndex=-1;screen.focus?.({preventScroll:true});epoch=context.epoch;origin={x:e.clientX,y:e.clientY};geometry=null;
      try{screen.setPointerCapture?.(e.pointerId);}catch(_){}
      holdTimer=later(()=>{holdTimer=null;if(machine.hold())show();},420);
    });
    on(win,'pointermove',e=>{
      const current=machine.snapshot();if(!current||current.id!==e.pointerId)return;
      if(!getContext().enabled||epoch!==getContext().epoch)return release();
      if(e.buttons!==undefined&&!(e.buttons&1)){const action=machine.end(e.pointerId);if(action?.kind==='seek'){queued=action;flush(true);}release(current);return;}
      e.preventDefault();const action=machine.move(event(e));if(action){cancelTimer();apply(action);}
    });
    function end(e){
      const current=machine.snapshot();if(!current||e&&e.pointerId!==current.id)return;
      const context=getContext();
      if(e?.type==='pointerup'&&context.enabled&&context.epoch===epoch)apply(machine.move(event(e)));
      const action=machine.end(current.id);
      if(action&&context.enabled&&context.epoch===epoch){
        if(action.kind==='seek'){queued=action;flush(true);}
        else if(action.kind==='toggle'&&e?.type==='pointerup'&&e.button===0&&context.canStart)toggle();
      }
      release(current);
    }
    on(win,'pointerup',end);
    on(win,'pointercancel',e=>{if(machine.snapshot()?.id===e.pointerId)end();});
    on(win,'blur',()=>end());
    on(win,'keydown',e=>{if(machine.snapshot()&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation?.();end();}},true);
    on(screen,'wheel',e=>{if(machine.snapshot())e.preventDefault();},{capture:true,passive:false});
    function geometryChanged(){geometry=null;if(origin&&machine.snapshot()){show(lastDirection);if(hintEpoch!==null)positionHint(hintPlacement);}}
    on(win,'resize',geometryChanged);on(win,'scroll',geometryChanged,true);
    const observer=win.ResizeObserver?new win.ResizeObserver(geometryChanged):null;observer?.observe(screen);
    function reset(){release();hideHint();}
    return {hint,finish:()=>end(),active:()=>!!machine.snapshot(),update(){if(machine.snapshot()&&(!getContext().enabled||getContext().epoch!==epoch||machine.snapshot().horizontalOnly!==!!getContext().horizontalOnly)||hintEpoch!==null&&getContext().epoch!==hintEpoch)reset();},
      reset,destroy(){destroyed=true;release();hideHint();observer?.disconnect();listeners.forEach(([n,t,f,o])=>n.removeEventListener(t,f,o));}};
  }
  return {createScreenGestureUI};
});

;
/* Small shared outline vocabulary. Static paths only; no runtime asset requests. */
(function(root){'use strict';
 const paths={
   proxy:'M4 15H2V3h15v2',
   proxyOff:'M4 15H2V6 M7 3h10v2 M12 8h10v9 M7 8v13h11 M2 1l21 22',
   proxyToggle:'M2 12Q12 -2 22 12Q12 26 2 12Z M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0',browse:'M3 5h18v14H3Z M11 5v14 M11 12h10',category:'M3 6h7l2 3h9v11H3Z',gallery:'M3 4h8v7H3Z M13 4h8v7h-8Z M3 13h8v7H3Z M13 13h8v7h-8Z',open:'M8 4l13 8-13 8Z',favorite:'M12 3l2.7 5.8 6.3.9-4.5 4.4 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.7l6.3-.9Z',note:'M5 17 4 21l4-1L20 8l-3-3Z M15 7l3 3',drawing:'M5 17 4 21l4-1L20 8l-3-3Z',pen:'M5 17 4 21l4-1L20 8l-3-3Z',selection:'M8 4H4v16h4 M16 4h4v16h-4 M9 12h6',records:'M5 4h15v14H5Z M2 8v14h14 M8 14l4-4 3 3 3-6',settings:'M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6',loop:'M4 9a8 8 0 0 1 14-3l2 3 M20 4v5h-5 M20 15a8 8 0 0 1-14 3l-2-3 M4 20v-5h5',undo:'M8 5 3 10l5 5 M4 10h9a6 6 0 0 1 0 12',arrow:'M5 19 19 5 M8 5h11v11',rect:'M4 5h16v14H4Z',ellipse:'M20 12a8 7 0 1 1-16 0 8 7 0 1 1 16 0',text:'M5 6V4h14v2 M12 4v16 M8 20h8',types:'M2 11 7 3l5 8Z M14 3h7v7h-7Z M18 17a4 4 0 1 1-8 0 4 4 0 1 1 8 0',color:'M20 12c0-5-4-8-8-8s-8 3-8 8 4 8 8 8c3 0 0-5 3-5h2c2 0 3-1 3-3Z M8 10h.1 M12 7h.1 M16 10h.1',eraser:'M3 14 12 4l9 8-7 8H9Z M9 9l9 8 M13 20h8','delete-video':'M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 9v8 M14 9v8',close:'M6 6l12 12 M18 6 6 18',minimize:'M5 12h14',maximize:'M5 5h14v14H5Z',fullscreen:'M9 4H4v5 M15 4h5v5 M4 15v5h5 M20 15v5h-5','endpoint-start':'M6 4v16 M18 6l-7 6 7 6','endpoint-end':'M18 4v16 M6 6l7 6-7 6'};
 Object.assign(paths, {
   'all-videos': 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
   'folder-1': paths.category,
   'folder-2': 'M3 7h7l2 3h9l-2 10H3Z M3 10h9',
   'folder-3': 'M3 7h7l2 3h9v10H3Z M8 14h8 M8 17h5'
 });
 root.EVAIcons={svg(name){
   const play=name==='proxy'?'<path d="M6 7h17v15H6z M12 10.5l6.5 4-6.5 4z" fill="currentColor" fill-rule="evenodd" stroke="none"/>':'';
   return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+(paths[name]||paths.note)+'"/>'+play+'</svg>';
 }};
})(typeof window==='object'?window:globalThis);

;
/* Source-frame ruler only; transport positions and hit targets remain in UI. */
(function(root){'use strict';
 function buildTicks(frames,range,width){
  if((!Array.isArray(frames) && !ArrayBuffer.isView(frames))||!frames.length||!range||!(range.end>range.start)||!Number.isFinite(width)||width<=0)return{step:1,ticks:[]};
  const timeAt=i=>typeof frames[i] === "number" ? frames[i] : frames[i].time;
  const lower=t=>{let lo=0,hi=frames.length;while(lo<hi){const mid=(lo+hi)>>>1;if(timeAt(mid)<t)lo=mid+1;else hi=mid;}return lo;};
  const first=lower(range.start),last=lower(range.end),count=last-first;
  const step=Math.max(1,Math.ceil(count/Math.max(1,Math.floor(width/10)))),ticks=[];
  for(let ordinal=Math.ceil(first/step)*step;ordinal<frames.length&&timeAt(ordinal)<=range.end;ordinal+=step){const time=timeAt(ordinal);ticks.push({ordinal,time,x:(time-range.start)/(range.end-range.start)*width});}
  return{step,ticks};
 }
 function create({document:doc,window:win,getState,getSession,getRange}){
  const timeline=doc.getElementById('timeline'),canvas=doc.createElement('canvas');canvas.className='timeline-ticks';canvas.setAttribute('aria-hidden','true');timeline.prepend(canvas);
  let key='',previousFrames=null,frameKey=null,dead=false,cachedWidth=null,geometryKey='';
  function update(){if(dead)return;const state=getState(),range=getRange?.()||{start:0,end:state.duration},rangeKey=[range.start,range.end,state.epoch].join(':');
   const identity=[state.epoch,state.source?.id,state.duration,state.playback?.frameCount].join(':');
   if(identity!==frameKey || (!previousFrames && state.duration>0)){
    const session=getSession();
    previousFrames=(session?.timelineTimes ? session.timelineTimes() : session?.timelineFrames?.()) || null;
    frameKey=identity;
    key='';
   }
   const frames=previousFrames;
   // Frame notifications do not resize the ruler. Read layout only when its
   // geometry changed; zero widths are retried so a hidden ruler can recover.
   if(cachedWidth===null||cachedWidth<=0||geometryKey!==rangeKey){cachedWidth=Math.round(timeline.getBoundingClientRect().width);geometryKey=rangeKey;}
   const width=cachedWidth,dpr=Math.min(2,win.devicePixelRatio||1),next=[width,dpr,range.start,range.end,state.epoch].join(':');if(next===key)return;key=next;
   canvas.width=Math.max(1,Math.round(width*dpr));canvas.height=48*dpr;const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);
   const result=buildTicks(frames,range,width);ctx.fillStyle='#50575f';for(const tick of result.ticks)ctx.fillRect(Math.min(Math.max(0,width-2),Math.round(tick.x)),34,2,10);
   canvas.dataset.ticks=String(result.ticks.length);canvas.dataset.frameStep=String(result.step);
  }
  function resized(){cachedWidth=null;update();}
  const observer=win.ResizeObserver?new win.ResizeObserver(resized):null;observer?.observe(timeline);win.addEventListener('resize',resized);
  return{update,destroy(){dead=true;observer?.disconnect();win.removeEventListener('resize',resized);canvas.remove();}};
 }
 const api={create,buildTicks};if(typeof module==='object'&&module.exports)module.exports=api;root.EVATimelineStrip=api;
})(typeof window==='object'?window:globalThis);

;
/* Cascading presentation. Original controls/listeners remain the sole settings writers. */
(function(root){'use strict';
 // Pointer scrubbing changes the existing input; Apply remains the only writer.
 function bindSecondsScrub(node,win,on,active){
  let drag=null;
  const emit=type=>node.dispatchEvent(new (win.Event||Event)(type,{bubbles:true}));
  function finish(cancel=false){if(!drag)return;const old=drag;drag=null;if(cancel){node.value=old.text;emit('input');}else if(node.value!==old.text)emit('change');try{node.releasePointerCapture(old.id);}catch(_){}node.dataset.scrubbing='false';active(false);}
  on(node,'pointerdown',e=>{if(e.button!==0||node.disabled||drag)return;e.preventDefault();e.stopPropagation();node.focus();drag={id:e.pointerId,x:e.clientX,text:node.value,value:Number(node.value)||0};active(true);node.dataset.scrubbing='true';try{node.setPointerCapture(e.pointerId);}catch(_){}});
  on(win,'pointermove',e=>{if(!drag||e.pointerId!==drag.id)return;if(!(e.buttons&1)){finish();return;}e.preventDefault();const steps=Math.trunc((e.clientX-drag.x)/8),value=Math.max(Number(node.min)||0,Math.min(Number(node.max)||1,Math.round((drag.value+steps*.05)*100)/100));if(Number(node.value)!==value){node.value=value.toFixed(2);emit('input');}});
  on(win,'pointerup',e=>{if(drag&&e.pointerId===drag.id)finish();});
  on(win,'pointercancel',e=>{if(drag&&e.pointerId===drag.id)finish(true);});
  on(node,'lostpointercapture',()=>finish(true));on(win,'blur',()=>finish(true));
  on(node,'keydown',e=>{if(e.key==='Escape'&&drag){e.preventDefault();e.stopPropagation();finish(true);}});
  return()=>finish(true);
 }
 function create({document:doc,window:win,workspace,settings,extension}){
  const original=[...settings.childNodes],placements=[],listeners=[],make=(t,c,text)=>{const n=doc.createElement(t);n.className=c;if(text)n.textContent=text;return n;},find=id=>doc.getElementById(id),on=(n,t,f)=>{n.addEventListener(t,f);listeners.push(()=>n.removeEventListener(t,f));};
  const storage=make('div','settings-original');storage.hidden=true;for(const n of original)if(!n.classList?.contains('shell-panel-heading'))storage.append(n);settings.append(storage);
  const move=(p,n)=>{if(!n)return;if(!placements.some(x=>x.n===n))placements.push({n,parent:n.parentNode,next:n.nextSibling});p.append(n);};
  const body=make('div','shell-settings-body'),footer=make('div','shell-settings-footer'),tooltip=make('div','shell-setting-tooltip');tooltip.hidden=true;settings.append(body,footer);const mount=extension?.mount||workspace;mount.append(tooltip);
  const panels=[1,2].map(()=>{const p=make('section','shell-advanced shell-settings-level'),content=make('div','shell-settings-body');p.append(content);p.hidden=true;mount.append(p);return{node:p,content};});
  let path=[],hintTimer=null,signature='',rendering=false,alignFrame=null,scrubbing=false;
  const fade=find('drawingFadeSeconds'),cancelScrub=fade?bindSecondsScrub(fade,win,on,value=>{scrubbing=value;if(!value)signature='';}):()=>{};
  const names={qualitySelect:'画质',display:'显示',drawingFadeSeconds:'标注淡入淡出',wheelFrames:'滚轮逐帧',advanced:'高级',storage:'存储',memoryMiB:'内存额度',proxyQuota:'代理额度',rateStep:'倍速步长',proxyEncoder:'代理生成',decoderPreference:'播放解码'};
  const helps={qualitySelect:'画面清晰度。选择后点“应用”。',drawingFadeSeconds:'标注在前后几帧逐渐显隐；0为关闭。',wheelFrames:'滚轮每格前进或后退几帧。',memoryMiB:'用于缓存画面的内存上限。',rateStep:'每次加速或减速的幅度。',showDrawings:'显示或隐藏标注，H也可切换。',drawingToolbar:'显示圈画按钮，也可用右键轮盘。',showCacheStrip:'绿色表示已放进内存的画面。'};
  if(extension?.chooseQuality)helps.qualitySelect='播放时选择画质立即切换。';
  helps.proxyQuota='额度用完后停止自动生成和提醒，仍可手动生成。';
  helps.gpuAcceleration='使用显卡加快播放和准备画面。不支持时自动使用CPU。';
  function hideHint(){clearTimeout(hintTimer);hintTimer=null;tooltip.hidden=true;}
  function help(n,id){if(!helps[id])return;n.onpointerenter=n.onfocus=()=>{hideHint();hintTimer=setTimeout(()=>{if(settings.hidden||!n.isConnected)return;tooltip.textContent=helps[id];tooltip.hidden=false;const r=n.getBoundingClientRect();tooltip.style.left=Math.max(8,Math.min(win.innerWidth-tooltip.offsetWidth-8,r.left))+'px';tooltip.style.top=Math.max(8,Math.min(win.innerHeight-tooltip.offsetHeight-8,r.bottom+6))+'px';},450);};n.onpointerleave=n.onblur=hideHint;}
  function button(label,fn){const b=make('button','shell-setting-choice',label);b.type='button';b.onclick=fn;return b;}
  const triggers=new Map();
  for(const id of ['qualitySelect','display','drawingFadeSeconds','advanced']){const b=button(names[id],()=>openPath(path[0]===id?[]:[id]));b.setAttribute('aria-expanded','false');b.dataset.setting=id;if(id==='advanced')b.classList.add('shell-settings-advanced');help(b,id);body.append(b);triggers.set(id,b);}
  const apply=find('memoryApply');move(footer,apply);
  function openPath(next){cancelScrub();path=next;signature='';hideHint();render();position();}
  function restoreControls(){for(const {n,parent,next} of placements)if(panels.some(p=>p.node.contains(n)))parent.insertBefore(n,next?.parentNode===parent?next:null);}
  function toggle(parent,id,label){const row=make('label','shell-setting-row is-toggle'),text=make('span','',label);row.append(text);move(row,find(id));help(row,id);parent.append(row);}
  function branch(parent,key){
    const b=button(names[key],()=>openPath(path[1]===key?['advanced']:['advanced',key]));
    help(b,key);b.dataset.setting=key;b.setAttribute('aria-expanded',String(path[1]===key));
    b.disabled=!!find(key)?.disabled;parent.append(b);
  }
  function render(){if(rendering)return;rendering=true;
   const focused=doc.activeElement?.dataset?.choice;
   restoreControls();for(const p of panels)p.content.replaceChildren();
   for(const [id,b]of triggers){b.setAttribute('aria-expanded',String(path[0]===id));const control=find(id);b.disabled=!!control?.disabled;}
   panels.forEach((p,i)=>{const id=path[i];p.node.hidden=settings.hidden||!id;if(!id)return;p.node.setAttribute('aria-label',names[id]);
    if(id==='display'){
      if(extension?.appearance){
        const row=make('div','shell-appearance'),choices=[];
        row.setAttribute('role','group');row.setAttribute('aria-label','外观');row.append(make('span','','外观'));
        for(const [value,label] of [['dark','暗色'],['light','亮色']]){
          const option=make('button','',label);option.type='button';option.dataset.themeChoice=value;
          option.setAttribute('aria-pressed',String(extension.appearance.get()===value));
          option.onclick=()=>{extension.appearance.set(value);for(const item of choices)item.setAttribute('aria-pressed',String(item.dataset.themeChoice===extension.appearance.get()));};
          choices.push(option);row.append(option);
        }
        p.content.append(row);
      }
      toggle(p.content,'showDrawings','画面标注');toggle(p.content,'drawingToolbar','圈画工具条');toggle(p.content,'showCacheStrip','缓存绿条');}
    else if(id==='advanced'){for(const key of ['memoryMiB','rateStep','wheelFrames'])if(find(key))branch(p.content,key);if(find('gpuAcceleration'))toggle(p.content,'gpuAcceleration','GPU加速');if(!extension)move(p.content,find('cacheClearOther'));
      if(extension?.proxyOptions){
        const prefs=extension.proxyOptions(),auto=make('input','');
        auto.type='checkbox';auto.checked=prefs.automatic;
        const row=make('label','shell-setting-row is-toggle','自动生成低占用代理');
        auto.onchange=()=>{auto.checked=extension.setProxyOptions({automatic:auto.checked}).automatic;};
        row.append(auto);p.content.append(row);
        branch(p.content,'proxyQuota');
      }
      if(extension){const storage=button('存储',()=>openPath(path[1]==='storage'?['advanced']:['advanced','storage']));storage.dataset.setting='storage';storage.setAttribute('aria-expanded',String(path[1]==='storage'));p.content.append(storage);
        p.content.append(button('标注导入与导出',extension.exchange));}}
    else if(id==='proxyQuota'&&extension?.proxyOptions){
      const current=extension.proxyOptions().quota;
      const choices=[];
      for(const n of [1,2,5,10,20,50,100]){
        const b=button(n+' GB',()=>{
          const saved=extension.setProxyOptions({quota:n});
          for(const item of choices)item.setAttribute('aria-pressed',String(item.dataset.choice===String(saved.quota)));
        });
        b.dataset.choice=String(n);b.setAttribute('aria-pressed',String(n===current));
        choices.push(b);p.content.append(b);
      }
      p.content.append(make('div','fm-quota','已用 '+(extension.proxyUsage()/1e9).toFixed(2)+' GB'));
    }
    else if(id==='storage'&&extension){
      for(const [key,label] of [['dataRoot','标注数据'],['cacheRoot','缓存']]){
        const control=button(label,()=>extension.choose(key));
        control.title=extension.paths()[key]||'';
        p.content.append(control);
      }
      const clearCache=find('cacheClearOther');
      if(clearCache){clearCache.textContent='清除视频缓存';move(p.content,clearCache);}
    }
    else{const control=find(id);if(!control)return;
     if(id==='qualitySelect'&&extension){
       const live=!!extension.previewDetails?.();
       const proxy=live?extension.proxyState():{ready:false,active:false};
       const visible=[...control.options].filter(o=>!o.hidden);
       const proxyChoice=visible.find(o=>o.value==='1080p')||visible[visible.length-1];
       for(const option of visible){
         const isProxy=proxy.ready&&option===proxyChoice;
         const name=live?option.textContent:({'720p':'720P','1080p':'1080P','1440p':'2K','2160p':'4K'}[option.value]||option.textContent);
         const b=button(name,()=>{
           if(live)return extension.chooseQuality(isProxy?(proxy.active?'proxy-off':'proxy-on'):option.value);
           control.value=option.value;control.dispatchEvent(new Event('change',{bubbles:true}));
           signature='';render();position();
         });
         b.classList.add('fm-quality');b.dataset.choice=option.value;
         b.title=option.title||'';
         if(isProxy){
           const mark=make('span','fm-proxy-mark');
           mark.dataset.enabled=String(proxy.active);mark.setAttribute('aria-hidden','true');
           mark.innerHTML=win.EVAIcons.svg(proxy.active?'proxy':'proxyOff');b.append(mark);
           const action=proxy.active?'关闭代理':'开启代理';
           b.setAttribute('aria-label',name+(proxy.active?'，代理已开启，':'，代理已关闭，')+action);
           b.title=action;
         }
         b.disabled=control.disabled||option.disabled;
         b.setAttribute('aria-pressed',String(proxy.active?isProxy:control.value===option.value));p.content.append(b);
       }
       return;
     }
     if(control.tagName==='SELECT'){for(const option of control.options){if(option.hidden)continue;const b=button(option.textContent,()=>{control.value=option.value;control.dispatchEvent(new Event('change',{bubbles:true}));signature='';render();position();});b.disabled=control.disabled||option.disabled;b.setAttribute('aria-pressed',String(control.value===option.value));p.content.append(b);}}
     else{const row=make('label','shell-setting-row',id==='drawingFadeSeconds'?'时长（秒）':names[id]);move(row,control);p.content.append(row);}}
   });rendering=false;
   if(focused)for(const p of panels){
     if(!p.node.hidden)p.content.querySelector('[data-choice="'+focused+'"]')?.focus({preventScroll:true});
   }
  }
  function position(){if(settings.hidden)return;
   const occupied=extension?.occupied?.()??(workspace.dataset.records==='true'?(workspace.querySelector('.shell-records')?.clientWidth||0):0),available=Math.max(220,win.innerWidth-occupied-80),width=Math.min(200,(available-path.length*4)/(path.length+1));
   settings.style.setProperty('--settings-width',width+'px');
   panels.forEach((p,i)=>{if(p.node.hidden)return;const parent=i?panels[i-1].content.querySelector('[data-setting="'+path[i]+'"]'):triggers.get(path[0]);if(!parent)return;
    const rect=parent.getBoundingClientRect(),origin=workspace.getBoundingClientRect();
    const compact=extension&&['qualitySelect','proxyQuota'].includes(path[i]);
    p.node.style.width=(compact?Math.min(width,136):width)+'px';p.node.style.maxHeight=Math.max(44,workspace.clientHeight-88)+'px';
    const height=p.node.offsetHeight,top=Math.max(44,Math.min(rect.top-origin.top+rect.height/2-height/2,workspace.clientHeight-44-height));
    p.node.style.left=(64+(i+1)*(width+4))+'px';p.node.style.top=top+'px';
   });
  }
  function followReveal(){if(alignFrame!==null)return;const frame=()=>{alignFrame=null;position();if(!settings.hidden&&settings.getAnimations().some(a=>a.playState==='running'))alignFrame=win.requestAnimationFrame(frame);};alignFrame=win.requestAnimationFrame(frame);}
  function update(){if(settings.hidden){if(path.length)openPath([]);hideHint();return;}if(scrubbing)return;const ids=['qualitySelect','drawingFadeSeconds','wheelFrames','memoryMiB','rateStep'],key=JSON.stringify(ids.map(id=>{const n=find(id);if(!n)return null;return[n.disabled,n.value,n.tagName==='SELECT'?[...n.options].map(o=>[o.textContent,o.hidden,o.disabled,o.title]):null];}))+path.join('/')+JSON.stringify([!!extension?.previewDetails?.(),extension?.proxyState?.()]);if(key!==signature){signature=key;render();}position();}
  on(settings,'animationstart',followReveal);on(settings,'animationend',position);on(body,'scroll',position);for(const p of panels)on(p.content,'scroll',position);
  on(win,'resize',()=>{hideHint();position();});on(win,'keydown',e=>{if(!settings.hidden&&e.key==='Escape'&&path.length){openPath(path.slice(0,-1));e.preventDefault();}});
  return{advanced:panels[0].node,contains:n=>settings.contains(n)||panels.some(p=>p.node.contains(n))||tooltip.contains(n),close:()=>openPath([]),update,destroy(){cancelScrub();if(alignFrame!==null)win.cancelAnimationFrame(alignFrame);hideHint();listeners.forEach(f=>f());for(const {n,parent,next}of placements.reverse())parent.insertBefore(n,next?.parentNode===parent?next:null);for(const n of original)settings.append(n);body.remove();footer.remove();storage.remove();tooltip.remove();panels.forEach(p=>p.node.remove());settings.style.removeProperty('--settings-width');}};
 }
 root.EVASettingsView={create,bindSecondsScrub};
})(typeof window==='object'?window:globalThis);

;
/* View composition only. Session owns media and persistence; app owns SDK calls. */
(function(root){'use strict';
function createEditorMessage(node,win){
 let pending=null;
 const write=text=>{if(node.textContent!==text)node.textContent=text;};
 function clear(){if(pending)win.clearTimeout(pending.timer);pending=null;write('');delete node.dataset.saving;}
 function update(key,status,text){
  if(!key||status!=='saving'){if(pending)win.clearTimeout(pending.timer);pending=null;delete node.dataset.saving;write(key?text||'':'');return;}
  if(pending?.key!==key){clear();const entry=pending={key,text,timer:null,visible:false};entry.timer=win.setTimeout(()=>{if(pending!==entry)return;entry.visible=true;node.dataset.saving='true';write(entry.text);},300);}
  pending.text=text||'';if(pending.visible)write(pending.text);
 }
 return{update,clear};
}
// Finish the native input context while it is still visible and writable.
// Readonly/visibility changes must follow blur, not interrupt an active IME.
function createNoteInput(initial,doc,onText,onSave,now=()=>Date.now()){
 let node=initial,key=null,composing=false,ended=-Infinity,committed='',accepting=false,retiring=false,unbind=()=>{};
 function suspend(){if(!accepting&&doc.activeElement!==node)return;accepting=false;retiring=true;unbind();composing=false;ended=-Infinity;node.blur?.();if(node.value!==committed)node.value=committed;}
 // Called before the shell hides/reparents an editor or applies saving locks.
 function prepare(next,readOnly){if(key!==next||readOnly)suspend();}
 function bind(){const owner=node,editable=()=>accepting&&owner===node&&key&&!owner.readOnly;
 const sync=()=>{if(owner.value!==committed){committed=owner.value;onText(committed);}};
 const handlers={
  compositionstart:()=>{if(editable())composing=true;},
  beforeinput:e=>{if(editable()&&(e.isComposing||e.inputType==='insertCompositionText'))composing=true;},
  compositionend:()=>{if(!editable()||!composing)return;composing=false;ended=now();sync();},
  input:e=>{if(!editable())return;if(e.isComposing){composing=true;return;}if(!composing)sync();},
  keydown:e=>{if(e.key!=='Enter')return;if(composing||e.isComposing||e.keyCode===229||now()-ended<80){e.stopPropagation();return;}if(!e.shiftKey){e.preventDefault();e.stopPropagation();if(editable()&&!e.repeat){committed=owner.value;onText(committed);onSave();}}}
 };for(const [type,fn]of Object.entries(handlers))owner.addEventListener(type,fn);unbind=()=>{for(const [type,fn]of Object.entries(handlers))owner.removeEventListener(type,fn);};}
 function update(next,value,readOnly){prepare(next,readOnly);const changed=key!==next;if(changed||retiring){const old=node;old.value='';node=doc.createElement('textarea');node.maxLength=4096;node.rows=3;node.placeholder='记录这一帧的观察';node.setAttribute('aria-label','标注文字');old.parentNode.insertBefore(node,old);old.remove();key=next;retiring=false;}
  if(node.readOnly!==!!readOnly)node.readOnly=!!readOnly;
  if(!composing){committed=value||'';if(node.value!==committed)node.value=committed;}
  if(key&&!readOnly&&!accepting){accepting=true;bind();}if(changed&&key&&!readOnly)node.focus();
 }
 function finishComposition(){if(!composing)return;suspend();update(key,committed,node.readOnly);}
 return{prepare,update,finishComposition,blocked:()=>composing||now()-ended<80,destroy(){suspend();key=null;node.value='';}};
}
function createEditorExit(doc,win,workspace){
 let ghost=null;
 function cancel(){if(!ghost)return;const old=ghost;ghost=null;win.clearTimeout(old.timer);old.animation?.cancel();old.node.remove();}
 function start(editor){cancel();if(editor.hidden||!editor.isConnected||win.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
  const rect=editor.getBoundingClientRect();if(!rect.width||!rect.height)return;
  const node=editor.cloneNode(true);node.removeAttribute('id');node.setAttribute('aria-hidden','true');node.setAttribute('inert','');node.classList.add('shell-editor-exit');
  for(const n of node.querySelectorAll('[id]'))n.removeAttribute('id');for(const n of node.querySelectorAll('input,textarea,select,button')){n.disabled=true;n.tabIndex=-1;}
  const from=editor.querySelector('textarea'),to=node.querySelector('textarea');if(from&&to)to.value=from.value;
  Object.assign(node.style,{position:'fixed',left:rect.left+'px',top:rect.top+'px',bottom:'auto',right:'auto',width:rect.width+'px',height:rect.height+'px',margin:'0',transform:'none',animation:'none',pointerEvents:'none'});
  workspace.append(node);const value=ghost={node,animation:null,timer:null};
  value.animation=node.animate?.([{opacity:1,transform:'translateY(0)'},{opacity:0,transform:'translateY(6px)'}],{duration:140,easing:'ease-in',fill:'forwards'});
  if(value.animation)value.animation.onfinish=()=>{if(ghost===value)cancel();};value.timer=win.setTimeout(()=>{if(ghost===value)cancel();},180);
 }
 return{start,cancel};
}
function createEditorEnter(win){
 let animation=null;
 const cancel=()=>{animation?.cancel();animation=null;};
 return{cancel,start(editor){cancel();if(editor.hidden||!editor.isConnected||win.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
  const value=animation=editor.animate?.([{opacity:0},{opacity:1}],{duration:140,easing:'ease-out'});
  if(value)value.onfinish=()=>{if(animation===value)animation=null;};
 }};
}
function createButtonHints(doc,win,workspace,controlMount){
 const hint=doc.createElement('div');hint.className='shell-button-tooltip';hint.id='motionote-button-hint';hint.setAttribute('role','tooltip');hint.hidden=true;(controlMount||workspace).append(hint);
 const listeners=[],converted=[],on=(n,t,f)=>{n.addEventListener(t,f);listeners.push(()=>n.removeEventListener(t,f));};let owner=null,timer=null,previous=null;
 function convert(n,remember=false){const title=n.getAttribute('title');if(title){if(remember)converted.push([n,title]);n.dataset.tooltip=title;n.removeAttribute('title');}return n.dataset.tooltip;}
 for(const n of workspace.querySelectorAll('button[title]'))convert(n,true);
 function hide(){win.clearTimeout(timer);timer=null;hint.hidden=true;if(owner){if(previous===null)owner.removeAttribute('aria-describedby');else owner.setAttribute('aria-describedby',previous);}owner=null;previous=null;}
 function show(n){if(!n||n.disabled)return;if(controlMount&&!workspace.contains(n)&&!controlMount.contains(n)&&!n.closest('.fm-list-head'))return;if(n===owner)return;hide();const text=convert(n);if(!text)return;owner=n;previous=n.getAttribute('aria-describedby');
  timer=win.setTimeout(()=>{timer=null;if(owner!==n||!n.isConnected||n.disabled)return hide();const r=n.getBoundingClientRect();if(!r.width||!r.height)return hide();hint.textContent=n.dataset.tooltip;hint.hidden=false;
   const width=hint.offsetWidth,height=hint.offsetHeight,side=r.right+8+width<=win.innerWidth-8,left=side?r.right+8:r.left-width-8;
   const marker=n.classList?.contains?.('comment-marker'),offset=parseFloat(n.style.getPropertyValue?.('--marker-x')),anchor=r.left+(Number.isFinite(offset)?offset:r.width/2);
   hint.style.left=Math.max(8,Math.min(win.innerWidth-width-8,marker?anchor-width/2:left))+'px';hint.style.top=Math.max(8,Math.min(win.innerHeight-height-8,marker?r.top-height-12:r.top+(r.height-height)/2))+'px';n.setAttribute('aria-describedby',[previous,hint.id].filter(Boolean).join(' '));
  },400);
 }
 for(const area of [controlMount ? doc : workspace]){
  on(area,'pointerover',e=>show(e.target.closest?.('button')));on(area,'pointerout',e=>{if(owner&&!owner.contains(e.relatedTarget))hide();});
  on(area,'focusin',e=>{const n=e.target.closest?.('button');if(n?.matches(':focus-visible'))show(n);});on(area,'focusout',hide);on(area,'pointerdown',hide);
 }
 on(win,'resize',hide);on(win,'blur',hide);on(win,'keydown',e=>{if(e.key==='Escape')hide();});
 return{destroy(){hide();listeners.forEach(f=>f());hint.remove();for(const[n,title]of converted)if(n.isConnected&&!n.hasAttribute('title'))n.setAttribute('title',title);}};
}
function createRecordOverlay(doc,objects,width,height,maskPrefix){
  const scale=Math.min(width,height);
  const node=(name,attrs={})=>{const n=doc.createElementNS('http://www.w3.org/2000/svg',name);for(const [k,v]of Object.entries(attrs))n.setAttribute(k,v);return n;};
  const svg=node('svg',{viewBox:'0 0 '+width+' '+height,'aria-hidden':'true'});svg.classList.add('shell-thumb-drawing');
  for(const o of objects){const key=o.id;
        const g = node('g', { 'data-object-id': o.id, fill: 'none', stroke: o.color, 'stroke-width': o.width * scale, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'none' });
        const x = o.a?.x * width, y = o.a?.y * height, x2 = o.b?.x * width, y2 = o.b?.y * height;
        if (o.kind === 'pen') {
          if (o.points.length === 1) g.appendChild(node('circle', { cx: o.points[0].x * width, cy: o.points[0].y * height, r: o.width * scale / 2, fill: o.color }));
          else g.appendChild(node('polyline', { points: o.points.map(p => p.x * width + ',' + p.y * height).join(' ') }));
        }
        if (o.kind === 'rect') g.appendChild(node('rect', { x: Math.min(x, x2), y: Math.min(y, y2), width: Math.max(1, Math.abs(x2 - x)), height: Math.max(1, Math.abs(y2 - y)) }));
        if (o.kind === 'ellipse') g.appendChild(node('ellipse', { cx: (x + x2) / 2, cy: (y + y2) / 2, rx: Math.max(1, Math.abs(x2 - x) / 2), ry: Math.max(1, Math.abs(y2 - y) / 2) }));
        if (o.kind === 'arrow') {
          const angle = Math.atan2(y2 - y, x2 - x), size = Math.max(12, o.width * scale * 5);
          g.appendChild(node('line', { x1: x, y1: y, x2, y2 }));
          g.appendChild(node('polyline', { points: [[x2 - Math.cos(angle - .45) * size, y2 - Math.sin(angle - .45) * size], [x2, y2], [x2 - Math.cos(angle + .45) * size, y2 - Math.sin(angle + .45) * size]].map(p => p.join(',')).join(' ') }));
        }
        if (o.kind === 'text') {
          const text = node('text', { x, y, fill: o.color, stroke: 'none', 'font-size': o.size * scale, 'font-family': 'Segoe UI, Microsoft YaHei UI, sans-serif', 'dominant-baseline': 'hanging' });
          o.text.split('\n').forEach((line, i) => { const span = node('tspan', { x, dy: i ? o.size * scale * 1.25 : 0 }); span.textContent = line || ' '; text.appendChild(span); }); g.appendChild(text);
        }
        if (o.erasures?.length) {
          const maskId = maskPrefix + key, defs = node('defs'), mask = node('mask', { id: maskId, maskUnits: 'userSpaceOnUse', maskContentUnits: 'userSpaceOnUse', x: 0, y: 0, width, height, 'mask-type': 'luminance' });
          mask.appendChild(node('rect', { x: 0, y: 0, width, height, fill: 'white', stroke: 'none' }));
          for (const cut of o.erasures) {
            const attrs = { fill: 'none', stroke: 'black', 'stroke-width': cut.width * scale, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
            mask.appendChild(cut.points.length === 1 ? node('circle', { cx: cut.points[0].x * width, cy: cut.points[0].y * height, r: cut.width * scale / 2, fill: 'black', stroke: 'none' })
              : node('polyline', { ...attrs, points: cut.points.map(p => p.x * width + ',' + p.y * height).join(' ') }));
          }
          defs.appendChild(mask); g.appendChild(defs); g.setAttribute('mask', 'url(#' + maskId + ')');
        }

    svg.append(g);
  }
  return svg;
}
// Both players use the same geometry and hit targets. Each host supplies its own frame image and actions.
function createRecordCard(make,preview){
 const card=make('div','fm-record-item'),picture=make('div','fm-record-picture');
 const label=make('span','fm-record-label'),button=make('button','fm-record fm-record-hit');
 const actions=make('div','shell-record-actions fm-record-actions'),deleteMount=make('div','fm-record-delete');
 button.type='button';
 picture.append(preview,deleteMount);
 card.append(picture,label,button,actions);
 return{card,picture,label,button,actions,deleteMount};
}
function mountStandaloneRail({dock,mount,category,selection,switcher}){
  dock.classList.add('fm-shared-dock');
  dock.insertBefore(category,selection);
  dock.append(switcher);
  mount.append(dock);
}
function createLoadDecision(doc, workspace, getState, getSession) {
 const panel=doc.createElement('aside'), title=doc.createElement('strong');
 const body=doc.createElement('p'), actions=doc.createElement('div');
 panel.className='shell-load-decision'; actions.className='shell-decision-actions';
 panel.setAttribute('aria-live','polite'); panel.hidden=true; panel.append(title,body,actions); workspace.append(panel);
 let currentId=null;
 function update(state) {
  const decision=state.decision;
  workspace.dataset.decision=String(!!decision); panel.hidden=!decision;
  if(!decision){currentId=null;return;}
  if(currentId===decision.id)return;
  currentId=decision.id;
  const compact=decision.kind==='large-proxy'&&!!decision.estimate;
  panel.dataset.compact=String(compact);
  title.textContent=compact?decision.estimate:decision.title;
  body.hidden=compact; body.textContent=compact?'':decision.body;
  actions.replaceChildren();
  for(const choice of decision.choices){
   const button=doc.createElement('button');
   button.className='shell-settings-action'; button.type='button';
   button.textContent=compact?(choice.value==='generate'?'继续生成':'播放原片'):choice.label;
   button.onclick=()=>{
    if(getState().decision?.id!==decision.id)return;
    const switchBackend=decision.kind==='jpeg-long'&&choice.value==='proxy'||decision.kind==='decoder-routing'&&choice.value==='jpeg';
    if(!switchBackend){getSession().answerDecision(decision.id,choice.value);return;}
    for(const row of actions.children)row.disabled=true;
    getSession().setPlaybackSettings({ramMiB:getState().memorySettings.ramMiB,playbackBackend:choice.value}).catch(error=>{
     if(getState().decision?.id!==decision.id)return;
     body.textContent='切换未完成：'+String(error?.message||error);
     for(const row of actions.children)row.disabled=false;
    });
   };
   actions.append(button);
  }
 }
 return {panel,update};
}
function createShell({document:doc,window:win,getState,getSession,getRange,annotate,clip,exitDrawing,confirmClear,cancelClear,confirmComment,finishExit,hostAction=()=>{},externalRecords,standalone}){
 const workspace=doc.querySelector?.('.workspace');if(!workspace||!root.EVAIcons)return{update(){},destroy(){},records(){}};
 const $=id=>doc.getElementById(id),listeners=[],on=(el,type,fn,opts)=>{el.addEventListener(type,fn,opts);listeners.push(()=>el.removeEventListener(type,fn,opts));};
 const make=(tag,cls,text)=>{const n=doc.createElement(tag);n.className=cls;if(text)n.textContent=text;return n;};
 const button=(name,label,fn)=>{const b=make('button','shell-icon');b.type='button';b.innerHTML=root.EVAIcons.svg(name);b.setAttribute('aria-label',label);b.dataset.tooltip=label;b.onclick=fn;return b;};
 const {panel:decision, update:updateDecision}=createLoadDecision(doc,workspace,getState,getSession);
 const unsupported=make('section','shell-unsupported'),unsupportedTitle=make('h1','','暂时无法打开这个视频'),unsupportedFormats=make('p','','当前插件仅支持 MP4、M4V、MOV、MKV、WebM 格式。'),unsupportedAction=make('p','','请在 Eagle 中选择这些格式的视频，再点击下方按钮。'),unsupportedRetry=make('button','shell-settings-action','读取选中视频');
 unsupported.hidden=true;unsupported.setAttribute('role','status');unsupported.append(unsupportedTitle,unsupportedFormats,unsupportedAction,unsupportedRetry);workspace.append(unsupported);on(unsupportedRetry,'click',()=>$('retry').click());
 const gesture=$('screenGestureRing');if(gesture){for(const [i,d]of ['up','right','down','left'].entries()){const n=gesture.querySelector('.gesture-'+d);if(n){const points=[],angle=i*Math.PI/2-Math.PI/2;for(const [r,reverse]of [[56,false],[18,true]])for(let step=0;step<=16;step++){const a=angle-Math.PI/4+.025+(Math.PI/2-.05)*(reverse?16-step:step)/16;points.push((56+r*Math.cos(a))+'px '+(56+r*Math.sin(a))+'px');}n.style.clipPath='polygon('+points.join(',')+')';n.innerHTML=root.EVAIcons.svg('arrow')+'<small>'+['加速','前进','减速','后退'][i]+'</small>';}}}
 workspace.dataset.graphite='true';const header=make('header','shell-header'),title=make('span','shell-title');
 header.append(title);const windows=make('div','shell-windows');
 for(const [id,label]of[['minimize','最小化'],['fullscreen','全屏 / 退出全屏（F11）'],['close','关闭']])windows.append(button(id,label,()=>hostAction(id)));header.append(windows);
 const headerEdge=make('div','shell-header-edge');let headerTimer=null;
 if(standalone){header.classList.add('fm-shared-header','fm-standalone-header');standalone.mount.append(header);}
 else{workspace.prepend(header);workspace.append(headerEdge);}
 const headerState=standalone?.mount||workspace;
 const full=()=>doc.documentElement.dataset.evaFullscreen==='true'||!!doc.fullscreenElement;
 const revealHeader=()=>{clearTimeout(headerTimer);headerState.dataset.headerOpen='true';};
 const hideHeader=()=>{clearTimeout(headerTimer);if(full()&&!headerDrag?.active)headerTimer=setTimeout(()=>{if(!(header.contains(doc.activeElement)&&doc.activeElement?.matches?.(':focus-visible')))headerState.dataset.headerOpen='false';},650);};
 const fullscreenChanged=()=>{workspace.dataset.fullscreen=headerState.dataset.fullscreen=String(full());headerState.dataset.headerOpen=String(!!standalone||!full());};
 on(win,'eva-fullscreen-change',fullscreenChanged);on(doc,'fullscreenchange',fullscreenChanged);
 if(!standalone){on(headerEdge,'pointerenter',revealHeader);on(header,'pointerenter',revealHeader);on(header,'pointerleave',hideHeader);on(header,'focusin',revealHeader);on(header,'focusout',hideHeader);}
 fullscreenChanged();
 let headerDrag=null;
 const dragPoint=e=>({x:e.screenX,y:e.screenY});
 on(header,'pointerdown',e=>{const fullscreen=full();if(e.button!==0||e.target.closest('button')||standalone&&!fullscreen)return;headerDrag={id:e.pointerId,x:e.clientX,y:e.clientY,ratio:e.clientX/win.innerWidth,fullscreen,active:false,restoring:false,moveFrame:null};try{header.setPointerCapture?.(e.pointerId);}catch(_){}e.preventDefault();});
 on(win,'pointermove',e=>{const d=headerDrag;if(!d||d.id!==e.pointerId)return;
  if(e.buttons===0){endHeaderDrag();return;}
  if(!d.active&&Math.hypot(e.clientX-d.x,e.clientY-d.y)>6){d.active=true;d.restoring=true;headerState.dataset.windowDragging='true';revealHeader();
   Promise.resolve(hostAction('window-drag-start',{...dragPoint(e),ratio:d.ratio,offsetY:d.y,fullscreen:d.fullscreen})).finally(()=>{
    d.restoring=false;if(headerDrag!==d)return;
    if(!standalone&&doc.hasFocus?.()===false){endHeaderDrag();return;}
    try{header.setPointerCapture?.(d.id);}catch(_){endHeaderDrag();}
   }).catch(()=>{endHeaderDrag();});
  }else if(d.active){
   if(!standalone){hostAction('window-drag-move',dragPoint(e));return;}
   d.latest=dragPoint(e);
   if(d.moveFrame===null)d.moveFrame=win.requestAnimationFrame(()=>{d.moveFrame=null;if(headerDrag===d)hostAction('window-drag-move',d.latest);});
  }});
 const endHeaderDrag=e=>{const d=headerDrag;if(!d||e?.pointerId!==undefined&&e.pointerId!==d.id)return;headerDrag=null;if(d.moveFrame!==null)win.cancelAnimationFrame(d.moveFrame);if(d.active)hostAction('window-drag-end',e?.type==='pointerup'?dragPoint(e):null);delete headerState.dataset.windowDragging;try{if(header.hasPointerCapture?.(d.id))header.releasePointerCapture(d.id);}catch(_){} };
 const interruptedDrag=e=>{if(!headerDrag?.restoring)endHeaderDrag(e);};
 on(win,'pointerup',endHeaderDrag);on(win,'pointercancel',endHeaderDrag);on(header,'lostpointercapture',interruptedDrag);on(win,'blur',interruptedDrag);
 on(header,'dblclick',e=>{if(!e.target.closest('button'))hostAction(full()?'windowed':'maximize');});
 const toastState=new Map();
 let activeAnnotation=null;
 function fadeOthers(id){
  for(const [other,v] of toastState)if(other!==id&&!v.persistent){
   clearTimeout(v.timer);$(other).setAttribute('data-faded','true');
  }
  if(id!=='annotation'&&activeAnnotation!==null){expiredAnnotation=activeAnnotation;updateAnnotationNotice(getState());}
  const proxy=$('proxyState');
  if(id!=='proxyState'&&proxy?.getAttribute('data-persistent')==='false')proxy.setAttribute('data-faded','true');
 }
 const data=(node,key,value)=>{const next=String(value);if(node.dataset[key]!==next)node.dataset[key]=next;};
 function updateToasts(){
  for(const id of ['memoryStatus','cacheClearStatus']){
   const node=$(id);if(!node)continue;
   const text=node.textContent||'',persistent=node.getAttribute('data-persistent')==='true';
   const key=[text,node.getAttribute('data-notice-revision'),persistent].join(':');
   const previous=toastState.get(id);if(previous?.key===key)continue;
   clearTimeout(previous?.timer);node.removeAttribute('data-faded');
   const notice={key,persistent,timer:null};toastState.set(id,notice);
   if(text&&!persistent){fadeOthers(id);notice.timer=setTimeout(()=>node.setAttribute('data-faded','true'),2200);}
  }
 }
 const strip=root.EVATimelineStrip?.create({document:doc,window:win,getSession,getState,getRange});
 const pane=doc.querySelector('.player-pane'),edge=make('div','shell-edge'),dock=make('nav','shell-dock');dock.setAttribute('aria-label','观察工具');
 const records=make('aside','shell-records'),heading=make('div','shell-panel-heading'),emptyRecords=make('p','shell-record-empty'),list=make('div','shell-record-list');
 records.hidden=true;
 records.setAttribute('aria-label','视频记录');heading.append(button('close','关闭记录',()=>toggleRecords(true)));records.append(heading,emptyRecords,list);workspace.append(edge,dock,records);
 const restore=[];const remember=n=>{if(n&&!restore.some(v=>v.n===n))restore.push({n,parent:n.parentNode,next:n.nextSibling});return n;};
 const settingsSource=doc.querySelector('.memory-settings'),settings=make('section','memory-settings shell-settings');while(settingsSource.firstChild)settings.append(settingsSource.firstChild);settings.hidden=true;
 settings.setAttribute('aria-label','设置');(standalone?.mount||workspace).append(settings);
 const settingsView=root.EVASettingsView.create({document:doc,window:win,workspace,settings,extension:standalone});
 const toolPanel=remember($('drawingPanel'));workspace.append(toolPanel);
 const alerts=make('div','shell-alerts');for(const id of ['error','retry','commentStatus','drawingStatus','memoryStatus','cacheClearStatus'])alerts.append(remember($(id)));workspace.append(alerts);
 for(const id of ['proxyState','loopHelp']){
  const status=$(id);if(status?.parentNode)alerts.append(remember(status));
 }
 const annotationNotice=make('p','shell-annotation-notice');annotationNotice.setAttribute('role','status');annotationNotice.hidden=true;
 alerts.append(annotationNotice);data(workspace,'annotationFeedback',true);
 let annotationKey=null,annotationTimer=null,expiredAnnotation=null;
 function updateAnnotationNotice(s){
  const draft=s.drawings?.draft||s.comments?.draft;
  const commentResult=s.comments?.completion,result=commentResult||s.drawings?.completion;
  const resultKey=result?s.epoch+':'+(commentResult?'comment:':'drawing:')+result.id:null;
  const showResult=result&&resultKey!==expiredAnnotation;
  const error=s.comments?.syncMessage||s.drawings?.message&&s.drawings.message!=='圈画与文字已保存。'&&s.drawings.message;
  const progress=draft?.status==='pausing'&&draft.kind!=='delete';
  const text=progress?draft.message:draft?'':showResult?result.text:error||'';
  const key=[s.epoch,progress?'pause:'+draft.id:showResult&&!draft?resultKey:'',text].join(':');
  const completed=!!(showResult&&!draft&&!result.persistent);
  data(annotationNotice,'deletionResult',completed);
  if(key===annotationKey)return;
  annotationKey=key;activeAnnotation=completed?resultKey:null;clearTimeout(annotationTimer);delete annotationNotice.dataset.faded;annotationNotice.hidden=true;annotationNotice.textContent='';
  if(!text)return;
  if(progress){annotationTimer=setTimeout(()=>{annotationNotice.textContent=text;annotationNotice.hidden=false;},300);return;}
  annotationNotice.textContent=text;annotationNotice.hidden=false;
  if(completed){fadeOthers('annotation');annotationTimer=setTimeout(()=>{
   annotationNotice.dataset.faded='true';
   annotationTimer=setTimeout(()=>{expiredAnnotation=resultKey;updateAnnotationNotice(getState());},200);
  },2000);}
 }
 let recordsOpen=false,settingsOpen=false,hover=false,hideTimer=null,epoch=null,settingsSourceKey=null,listRef=null,loopKey=null,draftId=null,groups=[],selected=null,thumbBusy=false,version=0,disposed=false,recordRenderKey='';
 let allRecordTimes=[],recordPrioritySession=null,recordPriorityEpoch=null,recordPriorityKey=null,recordPriorityReady=false,listSourceKey=null;
 let recordSeek=null,recordIntent=0;
 const sourceKey=s=>[s.source?.libraryId,s.source?.id,s.source?.sha256,s.source?.name].join(':');
 const recordsReady=s=>!!s.playback&&['paused','playing','seeking'].includes(s.state);
 const live=new Map(),parked=new Map();const set=(n,k,v)=>{if(n[k]!==v)n[k]=v;};const buttons={};
 const reveal=()=>{clearTimeout(hideTimer);hideTimer=null;data(dock,'open',true);};
 const keepDockOpen=()=>hover||recordsOpen||settingsOpen||getState().drawings?.draft||getState().comments?.draft||
  (standalone?(!standalone.isPlayerActive()||externalRecords?.visible()||dock.contains(doc.activeElement)&&doc.activeElement.matches(':focus-visible')):dock.contains(doc.activeElement));
 const hide=()=>{if(hideTimer!==null||dock.dataset.open==='false'||keepDockOpen())return;hideTimer=setTimeout(()=>{hideTimer=null;if(!keepDockOpen())data(dock,'open',false);},650);};
 for(const [id,label,fn]of[['note','标注（N）',()=>{if(settingsOpen)toggleSettings(false);return getState().drawings?.draft?exitDrawing():annotate();}],['selection','片段（R）',()=>{if(settingsOpen)toggleSettings(false);clip();}],['records','记录（B）',()=>toggleRecords()],['settings','设置（O）',()=>toggleSettings(!settingsOpen)]]){buttons[id]=button(id,label,fn);dock.append(buttons[id]);}
 if(standalone){
   const category=button('category','分类',standalone.category);
   mountStandaloneRail({dock,mount:standalone.mount,category,
     selection:buttons.selection,switcher:button('gallery','切换主界面与播放器',standalone.switchView)});
   on(dock,'dragover',standalone.categoryDrop);
   on(win,'framilo-view-change',()=>{reveal();hide();});
   on(win,'framilo-records-change',event=>{
     if(standalone.isPlayerActive())startRecordMotion();
     data(workspace,'records',event.detail);
     if(event.detail)reveal();else hide();
   });
   on(edge,'pointerleave',hide);
 }
 on(win,'pointerdown',e=>{if(!settingsOpen||e.target.closest?.('dialog[open]')||settingsView.contains(e.target)||decision.contains(e.target)||dock.contains(e.target)||header.contains(e.target))return;toggleSettings(false);if(e.target.closest?.('.timeline-area'))return;e.preventDefault();e.stopImmediatePropagation();},true);
 on(edge,'pointerenter',reveal);on(dock,'pointerenter',()=>{hover=true;reveal();});on(dock,'pointerleave',()=>{hover=false;hide();});on(dock,'focusin',reveal);on(dock,'focusout',hide);
 function layout(){workspace.dataset.records=String(externalRecords ? externalRecords.visible() : recordsOpen);records.hidden=!!externalRecords||!recordsOpen;settings.hidden=!settingsOpen;buttons.records.setAttribute('aria-expanded',String(externalRecords ? externalRecords.visible() : recordsOpen));buttons.settings.setAttribute('aria-expanded',String(settingsOpen));settingsView.update();updateAnnotationNotice(getState());win.dispatchEvent(new Event('resize'));}
 function release(keep=false){recordIntent++;recordSeek=null;clearTimeout(thumbTimer);thumbTimer=null;version++;recordRenderKey='';recordMetrics=null;rowNodes.clear();for(const [key,entry]of live){if(keep&&entry.lease&&entry.canvas.width>1){parked.delete(key);parked.set(key,entry);}else{entry.lease?.release();entry.canvas.width=entry.canvas.height=1;}}live.clear();if(!keep){for(const e of parked.values())e.lease?.release();parked.clear();}while(parked.size>20){const key=parked.keys().next().value;parked.get(key).lease?.release();parked.delete(key);}list.replaceChildren();}
 let recordMotionTimer=null;function stopRecordMotion(){clearTimeout(recordMotionTimer);recordMotionTimer=null;delete workspace.dataset.recordMotion;}
 function startRecordMotion(){clearTimeout(recordMotionTimer);workspace.dataset.recordMotion='true';recordMotionTimer=setTimeout(stopRecordMotion,240);}
 function toggleRecords(fromCloseButton=false){
  const state=getState(),hasDraft=!!state.drawings?.draft||!!state.comments?.draft;
  if(externalRecords){if(!hasDraft)externalRecords.toggle();return;}
  if(hasDraft&&(!fromCloseButton||!recordsOpen||deletionDraft(state)))return;
  if(settingsOpen)toggleSettings(false);startRecordMotion();recordsOpen=!recordsOpen;
  if(recordsOpen){reveal();selectedInfo();}else{release(true);prioritizeRecords([]);}
  layout();hide();
 }
 function toggleSettings(open){if(open&&(getState().drawings?.draft||getState().comments?.draft||standalone?.onSettingsOpen?.()===false))return;settingsOpen=open;if(!open)settingsView.close();if(open){if(['paused','playing'].includes(getState().state))Promise.resolve(getSession()?.pause?.()).catch(()=>{});reveal();}layout();hide();}
 function groupItems(state){
  const map=new Map(),loop=state.playback?.transport?.loop;
  for(const row of state.comments?.items||[]){
   const frame=row.drawingFrameOrdinal??getSession()?.annotationFrame?.(row.time);
   if(loop?.enabled&&loop.valid&&(!Number.isSafeInteger(frame)||frame<loop.startOrdinal||frame>loop.endOrdinal))continue;
   const key=Number.isSafeInteger(frame)?'frame:'+frame:'time:'+row.time;
   if(!map.has(key))map.set(key,{key,time:row.time,frame,rows:[]});
   map.get(key).rows.push(row);
  }
  return [...map.values()];
 }
 function selectedInfo(){
  set(emptyRecords,'hidden',groups.length>0);
  set(emptyRecords,'textContent',getState().playback?.transport?.loop?.enabled?'当前片段暂无标注':'暂无标注');
 }
 function createCard(){
  const canvas=doc.createElement('canvas'),view=createRecordCard(make,canvas),hint=make('span','shell-thumb-hint','预览准备中');
  canvas.width=canvas.height=1;view.picture.append(hint);
  const entry={...view,canvas,hint,group:null,lease:null};
  entry.button.onclick=()=>{
   selected=entry.group.key;recordIntent++;
   for(const [key,item]of live)item.button.setAttribute('aria-pressed',String(key===selected));
   const seek=Promise.resolve(getSession()?.seekComment?.(entry.group.rows[0].id));
   recordSeek=seek;const done=()=>{if(recordSeek===seek)recordSeek=null;};seek.then(done,done);
  };
  return entry;
 }
 function updateCard(view,group){
  if(view.group===group)return;
  view.group=group;
  const frameLabel=Number.isSafeInteger(group.frame)?`第${group.frame+1}帧`:group.time.toFixed(3)+' 秒';
  const labels=group.rows.filter(row=>!row.localDrawing).map(row=>row.text?.trim()).filter(Boolean);
  const caption=labels.join('\n')||group.rows.find(row=>row.drawingText)?.drawingText||frameLabel;
  set(view.label,'textContent',caption);view.button.setAttribute('aria-label',caption);
  if(view.lease)drawOverlay(view);
  const actionKey=JSON.stringify(group.rows.map(row=>[row.id,row.text,row.drawingText,row.localDrawing]));
  if(view.actionKey===actionKey)return;
  view.actionKey=actionKey;view.actions.replaceChildren();
  for(const row of group.rows){
   const context=group.rows.length>1?'：'+(row.text||row.drawingText||frameLabel):'';
   const edit=button('note','编辑这条标注'+context,()=>recordAction('edit',row.id));
   const del=button('close',(row.localDrawing?'清除圈画':'删除这条文字')+context,()=>recordAction('delete',row.id,group.key,del));
   view.actions.append(edit,del);
  }
 }
 function prioritizeRecords(visible){const session=getSession(),state=getState();if(listRef!==state.comments?.items||listSourceKey!==sourceKey(state))return;
  // Comments/SHA can arrive before Session can consume priorities. Do not
  // memo that ignored delivery; replay once the accurate player is ready.
  if(!recordsReady(state)){recordPrioritySession=session;recordPriorityEpoch=state.epoch;recordPriorityReady=false;recordPriorityKey=null;return;}
  const key=sourceKey(state)+'|'+allRecordTimes.join(',')+'|'+[...new Set(visible)].sort((a,b)=>a-b).join(',');if(recordPriorityReady&&session===recordPrioritySession&&state.epoch===recordPriorityEpoch&&key===recordPriorityKey)return;recordPrioritySession=session;recordPriorityEpoch=state.epoch;recordPriorityKey=key;recordPriorityReady=true;try{Promise.resolve(session?.prioritizeRecords?.({all:allRecordTimes.slice(),visible:[...new Set(visible)].sort((a,b)=>a-b)})).catch(()=>{});}catch(_){/* Preparation failure must not block viewing. */}}
 // Unseen rows start at one line. Measure wrapped captions as nearby frames enter the viewport.
 let recordMetrics=null;
 const rowNodes=new Map();
 function rowAt(offsets,y){
  let low=0,high=offsets.length-1;
  while(low<high){const mid=Math.floor((low+high+1)/2);if(offsets[mid]<=y)low=mid;else high=mid-1;}
  return Math.min(low,Math.max(0,offsets.length-2));
 }
 function recordViewport(requestedScroll=list.scrollTop||0){
  const columns=records.clientWidth>=420?2:1;
  const width=Math.max(1,((list.clientWidth||records.clientWidth||280)-(columns===2?34:32))/columns);
  const aspect=$('picture').width/$('picture').height||16/9,rows=Math.ceil(groups.length/columns);
  let scroll=requestedScroll;
  if(!recordMetrics||recordMetrics.width!==width||recordMetrics.columns!==columns||recordMetrics.aspect!==aspect){
   const previous=recordMetrics,estimate=width/aspect+28+12;
   const offsets=Array.from({length:rows+1},(_,i)=>i*estimate);
   recordMetrics={width,columns,aspect,offsets,heights:Array(rows).fill(estimate)};
   if(previous&&rows){
    const oldRow=rowAt(previous.offsets,scroll),fraction=(scroll-previous.offsets[oldRow])/(previous.heights[oldRow]||1);
    const row=Math.min(rows-1,Math.floor(oldRow*previous.columns/columns));
    scroll=offsets[row]+Math.min(1,Math.max(0,fraction))*estimate;
   }
  }
  const {offsets}=recordMetrics,viewport=list.clientHeight||300;
  scroll=Math.max(0,Math.min(scroll,offsets[rows]-viewport));
  const firstVisible=rowAt(offsets,scroll),lastVisible=rowAt(offsets,scroll+viewport-.01);
  return {columns,rows,scroll,firstVisible,first:Math.max(0,firstVisible-1),end:Math.min(rows,lastVisible+2),
   visible:groups.slice(firstVisible*columns,(lastVisible+1)*columns).map(group=>group.time)};
 }
 function renderRecords(requestedScroll){
  if(externalRecords)return;
  if(!recordsOpen){prioritizeRecords([]);return;}
  const {columns,rows,scroll,firstVisible,first,end,visible}=recordViewport(requestedScroll);
  data(list,'columns',columns);prioritizeRecords(visible);
  const ordered=Array.from({length:end-first},(_,i)=>first+i);
  if(recordDelete?.key){
   const index=groups.findIndex(group=>group.key===recordDelete.key);
   if(index>=0){const row=Math.floor(index/columns);if(row<first)ordered.unshift(row);else if(row>=end)ordered.push(row);}
  }
  const metrics=recordMetrics,rk=[version,metrics.width,metrics.aspect,columns,...ordered].join(':');
  if(rk===recordRenderKey)return;
  recordRenderKey=rk;
  const wanted=new Set(),keepRows=new Set(ordered),nodes=[],gaps=[];
  const state=getState(),blocked=!!state.drawings?.draft||!!state.comments?.draft;
  let previousEnd=0;
  function gap(start,end){
   if(start>=end)return;
   const node=make('div','shell-record-spacer');
   nodes.push(node);gaps.push({node,start,end});
  }
  for(const row of ordered){
   gap(previousEnd,row);previousEnd=row+1;
   const element=rowNodes.get(row)||make('div','shell-record-row');
   rowNodes.set(row,element);nodes.push(element);
   const cards=groups.slice(row*columns,(row+1)*columns).map(group=>{
    const entry=live.get(group.key)||parked.get(group.key)||createCard();
    parked.delete(group.key);live.set(group.key,entry);wanted.add(group.key);
    updateCard(entry,group);
    entry.picture.style.aspectRatio=String(metrics.aspect);
    entry.button.setAttribute('aria-pressed',String(selected===group.key));
    for(const control of [entry.button,...entry.actions.children])set(control,'disabled',blocked);
    return entry.card;
   });
   if(cards.length!==element.children.length||cards.some((card,i)=>card!==element.children[i]))element.replaceChildren(...cards);
  }
  gap(previousEnd,rows);
  for(const [key,e] of live)if(!wanted.has(key)){e.lease?.release();e.canvas.width=e.canvas.height=1;live.delete(key);}
  while(parked.size&&parked.size+live.size>10){const key=parked.keys().next().value;parked.get(key).lease?.release();parked.delete(key);}
  for(const row of rowNodes.keys())if(!keepRows.has(row))rowNodes.delete(row);
  // Keep focused controls attached when a neighbouring row is recycled.
  const keptNodes=new Set(nodes);
  for(const child of [...list.children])if(!keptNodes.has(child))child.remove();
  nodes.forEach((node,i)=>{if(list.children[i]!==node)list.insertBefore(node,list.children[i]||null);});
  const {heights,offsets}=metrics,withinRow=scroll-offsets[firstVisible];
  let changed=rows;
  for(const row of ordered){
   const height=rowNodes.get(row).getBoundingClientRect().height;
   if(height>0&&Math.abs(height-heights[row])>.01){heights[row]=height;changed=Math.min(changed,row);}
  }
  for(let i=changed;i<rows;i++)offsets[i+1]=offsets[i]+heights[i];
  for(const {node,start,end} of gaps)node.style.height=(offsets[end]-offsets[start])+'px';
  list.scrollTop=offsets[firstVisible]+Math.min(withinRow,heights[firstVisible]||0);
  if(recordDelete?.key&&deletionDraft(state))updateDeletion(state);
  if(changed<rows)renderRecords(list.scrollTop);
  scheduleThumbnails();
 }
 let scrollTimer;on(list,'scroll',()=>{if(recordsOpen)prioritizeRecords(recordViewport().visible);clearTimeout(scrollTimer);scrollTimer=setTimeout(renderRecords,80);});
 async function thumbnails(){if(disposed||!recordsOpen||thumbBusy)return;const task=[...live.values()].find(n=>!n.lease&&(!n.nextTry||Date.now()>=n.nextTry));if(!task){scheduleThumbnails();return;}const token=version;thumbBusy=true;
  try{const lease=await getSession()?.renderThumbnail?.(task.group.time,task.canvas);if(disposed||token!==version||live.get(task.group.key)!==task){lease?.release();return;}if(lease){task.lease=lease;task.hint.hidden=true;drawOverlay(task);}else task.nextTry=Date.now()+1000;}
  catch(_){task.nextTry=Date.now()+1000;/* Retry without a per-frame failure loop. */}
  finally{thumbBusy=false;scheduleThumbnails();}
 }
 function drawOverlay(entry){
  const ids=new Set(entry.group.rows.map(row=>row.drawingId));
  const records=getState().drawings?.records||[];
  const objects=records.filter(note=>ids.has(note.id)||Number.isSafeInteger(entry.group.frame)&&note.frameOrdinal===entry.group.frame).flatMap(note=>note.objects);
  if(entry.overlayObjects?.length===objects.length&&objects.every((object,i)=>object===entry.overlayObjects[i]))return;
  entry.overlayObjects=objects;entry.overlay?.remove();entry.overlay=null;
  if(!objects.length)return;
  const width=$('picture').width,height=$('picture').height,maskPrefix='thumbnail-'+version+'-'+entry.group.key+'-';
  entry.overlay=createRecordOverlay(doc,objects,width,height,maskPrefix);entry.picture.append(entry.overlay);
 }
 const grip=make('div','shell-record-grip');grip.setAttribute('role','separator');grip.setAttribute('aria-label','调整记录栏宽度');grip.setAttribute('aria-orientation','vertical');grip.tabIndex=0;records.append(grip);
 let resizing=null,resizeFrame=null,pendingWidth=null,windowWidth=win.innerWidth,windowHeight=win.innerHeight;
 const recordMax=()=>Math.max(160,Math.min(560,win.innerWidth-160));
 const resizeTo=value=>{const width=Math.round(Math.max(160,Math.min(recordMax(),value)));if(workspace.style.getPropertyValue?.('--record-width')===width+'px')return;workspace.style.setProperty('--record-width',width+'px');grip.setAttribute('aria-valuenow',String(width));};
 const flushResize=()=>{resizeFrame=null;if(pendingWidth!==null){resizeTo(pendingWidth);pendingWidth=null;}renderRecords();win.dispatchEvent(new Event('resize'));};
 const queueResize=value=>{pendingWidth=value;if(resizeFrame===null)resizeFrame=win.requestAnimationFrame(flushResize);};
 on(grip,'pointerdown',e=>{if(e.button!==0)return;e.preventDefault();resizing=e.pointerId;workspace.dataset.recordResizing='true';grip.setPointerCapture?.(e.pointerId);});on(grip,'pointermove',e=>{if(resizing===e.pointerId)queueResize(win.innerWidth-e.clientX);});const endResize=()=>{if(resizeFrame!==null){win.cancelAnimationFrame(resizeFrame);flushResize();}resizing=null;delete workspace.dataset.recordResizing;};on(grip,'pointerup',endResize);on(win,'resize',()=>{if(windowWidth!==win.innerWidth||windowHeight!==win.innerHeight){stopRecordMotion();windowWidth=win.innerWidth;windowHeight=win.innerHeight;}if(records.clientWidth>recordMax())resizeTo(recordMax());renderRecords();});on(grip,'pointercancel',endResize);on(grip,'lostpointercapture',endResize);on(grip,'keydown',e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();queueResize(records.clientWidth+(e.key==='ArrowLeft'?16:-16));}});
 let thumbTimer=null;
 function scheduleThumbnails(){if(thumbTimer!==null||disposed||!recordsOpen||doc.hidden||thumbBusy||![...live.values()].some(n=>!n.lease))return;const waiting=[...live.values()].filter(n=>!n.lease);const delay=Math.max(0,Math.min(...waiting.map(n=>(n.nextTry||0)-Date.now())));thumbTimer=setTimeout(()=>{thumbTimer=null;win.requestAnimationFrame(()=>thumbnails());},delay);}
 on(doc,'visibilitychange',()=>{if(doc.hidden){clearTimeout(thumbTimer);thumbTimer=null;}else scheduleThumbnails();});
 const editor=make('section','shell-editor'),editorHead=make('div','shell-editor-heading'),input=doc.createElement('textarea'),choice=doc.createElement('select'),message=make('p','shell-editor-message'),save=make('button','shell-check','核对保存结果');editor.hidden=true;input.maxLength=4096;input.rows=3;input.placeholder='记录这一帧的观察';input.setAttribute('aria-label','标注文字');choice.setAttribute('aria-label','选择同帧文字');editorHead.append(make('span','','标注'),button('close','退出标注',exitDrawing));editor.append(editorHead,choice,input,make('p','shell-editor-help','Enter / 画面右键保存 · Shift+Enter换行'),message,save);pane.append(editor);
 const inlineExit=remember($('drawingExit'));
 if(inlineExit){inlineExit.setAttribute('aria-label','未保存标注');editor.append(inlineExit);}
 const editorExit=createEditorExit(doc,win,workspace),editorEnter=createEditorEnter(win),buttonHints=createButtonHints(doc,win,workspace,standalone?.mount);
 let choicesKey='';const editorMessage=createEditorMessage(message,win),noteInput=createNoteInput(input,doc,value=>getSession()?.setDrawingNote?.(value),()=>$('drawingSave').click());on(choice,'change',()=>getSession()?.setDrawingNote?.('',choice.value));on(save,'click',()=>$('drawingSave').click());
 // Retire preedit before a save/exit button or the drawing context gesture
 // takes focus. Pending candidates are not committed note text.
 on(workspace,'pointerdown',e=>{if(e.defaultPrevented||!getState().drawings?.draft)return;const b=e.target?.closest?.('button'),editingExit=e.button===0&&(b===$('drawingSave')||b===$('drawingCancel')||b===buttons.note||b?.getAttribute('aria-label')==='退出标注'),drawingContext=e.button===2&&$('screen')?.contains(e.target)&&!e.target?.closest?.('input,textarea,select,[contenteditable]');if(editingExit||drawingContext)noteInput.finishComposition();},true);
 on(win,'keydown',e=>{if(e.code==='F11'){e.preventDefault();hostAction('fullscreen');}else if(e.key==='Escape'&&!e.defaultPrevented&&!getState().drawings?.draft&&!getState().comments?.draft){if(settingsOpen){toggleSettings(false);e.preventDefault();}else if(recordsOpen||externalRecords?.visible()&&(!standalone||standalone.isPlayerActive())){toggleRecords();e.preventDefault();}}});
 const deleteBox=make('section','shell-delete-confirm'),deleteText=make('p',''),deleteSave=make('button','','确认删除'),deleteCancel=make('button','','取消');
 const deleteButtons=make('div','shell-delete-buttons');deleteButtons.append(deleteSave,deleteCancel);
 deleteText.id='record-delete-message';deleteBox.tabIndex=-1;deleteBox.setAttribute('role','alertdialog');deleteBox.setAttribute('aria-modal','true');deleteBox.setAttribute('aria-label','确认标注操作');deleteBox.setAttribute('aria-describedby',deleteText.id);
 deleteBox.append(deleteText,deleteButtons);deleteBox.hidden=true;pane.append(deleteBox);
 let recordDelete;
 const drawingDeletion=s=>s.drawings?.draft?.kind==='delete'||s.drawings?.draft?.clearPending?s.drawings.draft:null;
 const deletionDraft=s=>drawingDeletion(s)||(s.comments?.draft?.kind==='delete'?s.comments.draft:null);
 const cancelDelete=()=>{
  const s=getState(),d=deletionDraft(s),session=getSession();
  if(!d||!['editing','failed','pausing','obsolete','choosing'].includes(d.status))return;
  if(d.clearPending){if(cancelClear)cancelClear();else session?.cancelDrawingClear?.();}
  else if(drawingDeletion(s))session?.cancelDrawing?.();
  else {
   session?.cancelComment?.();
   if(d.fromDrawing){finishExit?.(false);editor.querySelector('textarea')?.focus();}
  }
 };
 deleteCancel.onclick=cancelDelete;
 deleteSave.onclick=()=>{
  const drawing=drawingDeletion(getState());
  if(!drawing)confirmComment?.();
  else confirmClear?.(drawing.id);
 };
 const deletionPrompt=()=>!deleteBox.hidden&&deletionDraft(getState())?deleteBox:null;
 function updateDeletion(s){
  const draft=deletionDraft(s), wasHidden=deleteBox.hidden;data(workspace,'deleting',!!draft);set(deleteBox,'hidden',!draft);
  if(!draft){
   delete deleteBox.dataset.keyboardChoice;
   if(recordDelete?.shown){
    pane.append(deleteBox);
    const trigger=recordDelete.trigger;
    const hit=live.get(recordDelete.key)?.button||trigger?.closest?.('.fm-record-item')?.querySelector('.fm-record-hit');
    // Revealing the card's keyboard actions must precede focusing one of them.
    if(hit?.isConnected)hit.focus({preventScroll:true});
    if(trigger?.isConnected)trigger.focus({preventScroll:true});
    recordDelete=null;
   }
   return;
  }
  const target=recordDelete?.key?live.get(recordDelete.key)?.deleteMount:recordDelete?.target;
  const mount=target||editor,moved=deleteBox.parentNode!==mount;
  if(moved)mount.append(deleteBox);
  if(mount===editor)editor.hidden=false;
  if(recordDelete)recordDelete.shown=true;
  deleteText.textContent=draft.message||'确认删除这条标注？';
  deleteSave.textContent=draft.status==='unknown'?'核对删除结果':drawingDeletion(s)&&getSession()?.confirmDrawingClear?'确认清除':'确认删除';
  deleteSave.disabled=!['editing','failed','unknown'].includes(draft.status);
  deleteCancel.disabled=!['editing','failed','pausing','obsolete','choosing'].includes(draft.status);
  const focusLost=doc.activeElement===doc.body||doc.activeElement===doc.documentElement;
  if(wasHidden||moved||focusLost) (deleteCancel.disabled?(deleteSave.disabled?deleteBox:deleteSave):deleteCancel).focus({preventScroll:true});
 }
 async function recordAction(kind,id,target,trigger,drawing){
  // A click on the thumbnail can still be seeking when its action is activated.
  const ticket=++recordIntent;
  if(recordSeek){
   const session=getSession(),origin=getState();
   const result=await recordSeek.catch(()=>({status:'failed'}));
   if(ticket!==recordIntent||disposed||!recordsOpen||getSession()!==session||getState().epoch!==origin.epoch||
      sourceKey(getState())!==sourceKey(origin)||['failed','ignored','superseded','closed'].includes(result?.status))return;
  }
  const items=getState().comments?.items||[];
  const row=items.find(item=>item.id===id||item.drawingId===id)||drawing&&items.find(item=>item.localDrawing&&
   (drawing.id?item.drawingId===drawing.id:Number.isSafeInteger(drawing.ordinal)?item.drawingFrameOrdinal===drawing.ordinal:item.time===drawing.time));
  if(!row)return;
  if(kind==='edit')return annotate(row.id);
  const request=target?{key:typeof target==='string'?target:null,target,trigger,shown:false}:null;
  recordDelete=request;
  try{
   if(row.localDrawing)return await annotate(row.id,'delete');
   return await getSession()?.deleteComment?.(row.id);
  }finally{
   if(recordDelete===request&&!request?.shown)recordDelete=null;
  }
 }
 function draftBlocked(text){
  const s=getState(),draft=s.drawings?.draft;
  if(editor.hidden||!draft||!['editing','failed'].includes(draft.status)||draft.message)return false;
  editorMessage.update(s.epoch+':'+draft.id,draft.status,text);
  return true;
 }
 let toolGeometry='';
 function positionTools(){const active=!toolPanel.hidden,key=[active,win.innerHeight,win.innerWidth].join(':');if(key===toolGeometry)return;toolGeometry=key;data(workspace,'toolrail',active);dock.style.removeProperty('top');dock.style.removeProperty('transform');if(!active)return;const top=dock.getBoundingClientRect().top;toolPanel.style.top='auto';toolPanel.style.bottom=(win.innerHeight-top+8)+'px';toolPanel.style.setProperty('--toolrail-height',Math.max(40,top-60)+'px');}
 on(win,'resize',positionTools);
 function update(s){const inputDraft=s.drawings?.draft,inputKey=inputDraft&&inputDraft.kind!=='delete'&&inputDraft.status!=='pausing'?s.epoch+':'+inputDraft.id:null;noteInput.prepare(inputKey,s.preview?.active===true||!['editing','failed'].includes(inputDraft?.status));if(epoch!==s.epoch||!s.drawings?.draft||s.drawings.draft.kind==='delete'||s.drawings.draft.status==='pausing')editorEnter.cancel();const unavailable=['SELECTION_NOT_MP4','MEDIA_CONTAINER_MODE','MEDIA_CONTAINER'].includes(s.error?.code);set(unsupported,'hidden',!unavailable);data(workspace,'unsupported',unavailable);const nextDraft=s.drawings?.draft,nextEditor=!!nextDraft&&nextDraft.kind!=='delete'&&nextDraft.status!=='pausing';if(epoch!==s.epoch||nextEditor)editorExit.cancel();else if(!editor.hidden&&(!inlineExit||inlineExit.hidden)&&deleteBox.hidden){editorMessage.clear();editorExit.start(editor);}updateDecision(s);settingsView.update();positionTools();updateToasts(s);updateAnnotationNotice(s);strip?.update();set(title,'textContent',s.source?.name||'Framilo');if(epoch!==s.epoch){epoch=s.epoch;selected=null;listRef=null;release();if(settingsSourceKey!==sourceKey(s)){settingsSourceKey=sourceKey(s);settingsOpen=false;}layout();}
  const loop=s.playback?.transport?.loop,nextLoop=loop?.enabled&&loop.valid?[loop.startOrdinal,loop.endOrdinal].join(':'):'';
  if(!externalRecords&&(listRef!==s.comments?.items||loopKey!==nextLoop||listSourceKey!==sourceKey(s)||!recordPriorityReady&&recordsReady(s))){
   const changed=loopKey!==null&&loopKey!==nextLoop,nextSource=sourceKey(s),nextGroups=groupItems(s);
   if(listSourceKey!==nextSource)release();
   else if(nextGroups.length!==groups.length||groups.some((group,i)=>group.key!==nextGroups[i].key))recordMetrics=null;
   recordRenderKey='';loopKey=nextLoop;listRef=s.comments?.items;listSourceKey=nextSource;groups=nextGroups;
   allRecordTimes=[...new Set((listRef||[]).map(row=>row.time).filter(time=>Number.isFinite(time)&&time>=0))].sort((a,b)=>a-b);
   if(changed)list.scrollTop=0;if(!groups.some(g=>g.key===selected))selected=null;
   selectedInfo();renderRecords();
   if(changed&&recordsOpen&&!win.matchMedia('(prefers-reduced-motion: reduce)').matches)list.animate?.([{opacity:.15,transform:'translateY(8px)'},{opacity:1,transform:'none'}],{duration:180,easing:'ease-out'});
  }
  if(!externalRecords&&(recordPrioritySession!==getSession()||recordPriorityEpoch!==s.epoch||recordPriorityReady!==recordsReady(s)))prioritizeRecords(recordsOpen?recordViewport().visible:[]);
  const d=s.drawings?.draft,preview=s.preview?.active===true,active=!!d&&d.kind!=='delete'&&d.status!=='pausing';
  set(editor,'hidden',!active);data(workspace,'annotating',active);
  set(buttons.note,'disabled',preview||!!s.comments?.draft||!['paused','playing'].includes(s.state));
  for(const b of [buttons.selection,buttons.records,buttons.settings])set(b,'disabled',!!d||!!s.comments?.draft);
  for(const entry of live.values())for(const control of [entry.button,...entry.actions.children])set(control,'disabled',!!d||!!s.comments?.draft);
  if(active){
   reveal();const key=s.epoch+':'+d.id;
   noteInput.update(key,d.noteText,preview||!!s.comments?.draft?.fromDrawing||!!d.clearPending||!['editing','failed'].includes(d.status));
   if(key!==draftId){draftId=key;editorEnter.start(editor);}
   const ck=key+JSON.stringify(d.noteChoices||[]);
   if(choicesKey!==ck){choicesKey=ck;choice.replaceChildren(new Option('选择要修改的文字',''),...(d.noteChoices||[]).map(n=>new Option(n.text,n.id)));}
   choice.value=d.noteOriginal?.id||'';choice.hidden=(d.noteChoices?.length||0)<2;choice.disabled=preview||!!d.noteDirty&&!!d.noteOriginal;
   editorMessage.update(key,d.status,d.clearPending?'':d.message);save.hidden=d.status!=='unknown'||!!d.clearPending;save.disabled=preview;
  }else{noteInput.update(null,'',true);editorMessage.clear();draftId=null;hide();}
  if(s.comments?.draft&&settingsOpen)toggleSettings(false);updateDeletion(s);
 }
 // Restore borrowed alerts before settings dismantles its temporary storage.
 // Reversing this order strands required controls in a detached container.
 return{update,deletionPrompt,closeSettings:()=>toggleSettings(false),recordAction,draftBlocked,transient:fadeOthers,records:toggleRecords,settings:()=>toggleSettings(!settingsOpen),blocked:()=>settingsOpen||noteInput.blocked(),destroy(){noteInput.destroy();editorMessage.clear();deleteBox.remove();stopRecordMotion();if(resizeFrame!==null)win.cancelAnimationFrame(resizeFrame);unsupported.remove();delete workspace.dataset.unsupported;editorExit.cancel();editorEnter.cancel();buttonHints.destroy();decision.remove();endHeaderDrag();delete workspace.dataset.toolrail;clearTimeout(headerTimer);clearTimeout(annotationTimer);delete workspace.dataset.annotationFeedback;if(inlineExit)inlineExit.setAttribute('aria-modal','true');for(const v of toastState.values())clearTimeout(v.timer);headerEdge.remove();delete workspace.dataset.fullscreen;delete workspace.dataset.headerOpen;strip?.destroy();disposed=true;clearTimeout(thumbTimer);clearTimeout(hideTimer);clearTimeout(scrollTimer);release();listeners.forEach(fn=>fn());for(const {n,parent,next}of restore.reverse())parent.insertBefore(n,next?.parentNode===parent?next:null);settingsView.destroy();while(settings.firstChild)settingsSource.append(settings.firstChild);settings.remove();delete workspace.dataset.graphite;delete workspace.dataset.records;delete workspace.dataset.annotating;[header,edge,dock,records,editor,alerts].forEach(n=>n.remove());}};
}
root.EVAGraphite={createShell,createLoadDecision,mountStandaloneRail,createRecordCard,createRecordOverlay,createEditorExit,createEditorEnter,createButtonHints,createEditorMessage,createNoteInput};
})(typeof window==='object'?window:globalThis);

;
/* Right-button commands and transient menu hierarchy. No SDK, files or transport. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(typeof window==='object')window.EVAContextWheel=api;})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  function wheelIndex(dx,dy,count){if(!count||Math.hypot(dx,dy)<24)return null;return(Math.round((Math.atan2(dy,dx)+Math.PI/2)/(Math.PI*2/count))+count)%count;}
  function createContextWheel({document:doc,window:win,screen,getContext,command,opening=()=>{},allowButtons=false,menuId='contextWheel',now=()=>win.performance.now()}){
    const inert={update(){},reset(){},destroy(){},active:()=>false};if(!doc.createElement||!screen.appendChild)return inert;
    const standalone = doc.body?.classList?.contains("framilo-standalone");
    let closingTimer = null;
    const listeners=[],ringListeners=[],panelListeners=[];
    const on=(n,t,f,o)=>{n.addEventListener(t,f,o);listeners.push([n,t,f,o]);};
    const dynamic=(list,n,t,f)=>{n.addEventListener(t,f);list.push([n,t,f]);};
    const remove=list=>{for(const[n,t,f]of list)n.removeEventListener(t,f);list.length=0;};
    const make=(tag,cls,text)=>{const n=doc.createElement(tag);n.className=cls;if(text)n.textContent=text;return n;};
    const menu=make('div','context-wheel'),ring=make('div','context-wheel-ring'),center=make('button','context-wheel-center','·'),panel=make('div','context-wheel-panel');
    menu.id=menuId;menu.hidden=true;menu.inert=true;menu.setAttribute('data-open','false');menu.setAttribute('aria-hidden','true');menu.setAttribute('role','group');menu.setAttribute('aria-label','右键菜单');center.type='button';center.setAttribute('aria-label','取消菜单');
    menu.appendChild(ring);menu.appendChild(center);menu.appendChild(panel);screen.appendChild(menu);
    let press=null,timer=null,opened=null,items=[],buttons=[],childStart=null,destroyed=false,ignoreContextUntil=0,rootItems=[],children=[],wedges=[],hoverTimer=null,hoverItem=null,branch=null,branches=new Map(),keyboardTrigger=null;
    const later=(fn,ms)=>(win.setTimeout||setTimeout).call(win,fn,ms),clear=id=>(win.clearTimeout||clearTimeout).call(win,id);
    const input=e=>e.target?.closest?.('input,textarea,select,a,[contenteditable]');
    function stopTimer(){if(timer!==null)clear(timer);timer=null;}
    function stopHover(){if(hoverTimer!==null)clear(hoverTimer);hoverTimer=null;hoverItem=null;}
    function hideChildren(){for(const entry of branches.values())entry.layer.hidden=true;childStart=null;branch=null;children=[];items=rootItems;menu.setAttribute('data-level','root');panel.hidden=true;}
    function hover(item){if(item===hoverItem||item===branch)return;stopHover();if(branch)hideChildren();if(!item||item.disabled)return;if(item.children||item.id==='color'){hoverItem=item;hoverTimer=later(()=>{hoverTimer=null;if(!menu.hidden&&hoverItem===item)showChildren(item);},100);}}
    function finishClosing(){clear(closingTimer);closingTimer=null;if(!menu.hidden)return;menu.setAttribute('data-closing','false');panel.hidden=true;}
    function reset(){const old=press,visible=!menu.hidden,restoreFocus=keyboardTrigger;keyboardTrigger=null;if(!standalone&&visible&&menu.getBoundingClientRect){const r=menu.getBoundingClientRect();menu.style.position='fixed';menu.style.left=(r.left+r.width/2)+'px';menu.style.top=(r.top+r.height/2)+'px';}press=null;stopTimer();stopHover();branch=null;menu.hidden=true;menu.inert=true;menu.setAttribute('aria-hidden','true');menu.setAttribute('data-open','false');if(visible){
      menu.setAttribute('data-closing','true');
      if(standalone){
        clear(closingTimer);
        if(win.matchMedia('(prefers-reduced-motion: reduce)').matches)finishClosing();
        else closingTimer=later(finishClosing,140);
      }
    }opened=null;childStart=null;if(!visible)panel.hidden=true;remove(ringListeners);remove(panelListeners);if(old)try{if(screen.hasPointerCapture?.(old.id))screen.releasePointerCapture(old.id);}catch(_){}if(restoreFocus?.isConnected)restoreFocus.focus({preventScroll:true}); }
    if(standalone)on(menu,'transitionend',e=>{
      if(e.target===menu&&e.propertyName==='transform'&&menu.hidden)finishClosing();
    });
    on(menu,'animationend',e=>{if(e.target===menu&&['wheel-out','wheel-video-out'].includes(e.animationName))finishClosing();});
    function position(x,y,size){menu.style.position='absolute';const r=screen.getBoundingClientRect(),w=r.width||400,h=r.height||400,edge=size/2+6;menu.style.width=menu.style.height=size+'px';menu.style.left=Math.max(Math.min(edge,w/2),Math.min(w-edge,x-r.left))+'px';menu.style.top=Math.max(Math.min(edge,h/2),Math.min(h-edge,y-(r.top||0)))+'px';center.style.left=center.style.top=size/2+'px';}
    function menuCenter(){const r=screen.getBoundingClientRect();return{x:r.left+parseFloat(menu.style.left),y:(r.top||0)+parseFloat(menu.style.top)};}
    function choose(index){for(let i=0;i<buttons.length;i++){const active=items[index]?.id===buttons[i].getAttribute('data-wheel-command');if(buttons[i].getAttribute('data-active')!==String(active)){buttons[i].setAttribute('data-active',String(active));wedges[i]?.setAttribute('data-active',String(active));}}}
    function direction(e,p=press){if(!p||!items.length)return null;const at=p.held||childStart?menuCenter():p,dx=e.clientX-at.x,dy=e.clientY-at.y,dist=Math.hypot(dx,dy);
      if(childStart&&dist>83.2){items=children;const angle=Math.atan2(dy,dx);const lower=branch?.id==='color';if(lower?angle<0:angle>=0)return null;return Math.min(children.length-1,Math.floor((angle+(lower?0:Math.PI))/Math.PI*children.length));}
      if(childStart)items=rootItems;return wheelIndex(dx,dy,items.length);}
    function show(values,at){const ctx=getContext();if(!ctx.enabled)return reset();if(!values.length)return;
      remove(ringListeners);remove(panelListeners);opened={epoch:ctx.epoch,mode:ctx.mode};items=values;ring.replaceChildren();buttons=[];wedges=[];panel.hidden=true;
      rootItems=values;children=[];branches.clear();
      clear(closingTimer);closingTimer=null;
      const sectorPaths=new Map();
      const size=256;position(at.x,at.y,size);menu.setAttribute('data-mode',ctx.mode);menu.setAttribute('data-level','root');menu.setAttribute('aria-label',ctx.mode==='drawing'?'圈画菜单':'右键菜单');center.textContent='取消';
      function add(item,angle,span,inner,outer,layer=ring){if(!item.label)return;const radius=(inner+outer)/2,b=make('button','context-wheel-item');b.type='button';b.disabled=!!item.disabled;b.setAttribute('data-wheel-command',item.id);b.setAttribute('aria-label',item.label);b.setAttribute('data-secondary',String(inner>80));if(inner>80)b.title=item.label;b.setAttribute('aria-pressed',String(!!item.selected));b.style.left=128+Math.cos(angle)*radius+'px';b.style.top=128+Math.sin(angle)*radius+'px';
        const points=[];
        function addArc(radius,reversed){
          const inset=standalone?Math.asin(2.5/radius):.018;
          for(let i=0;i<=20;i++){
            const theta=angle-span/2+inset+(span-2*inset)*(reversed?20-i:i)/20;
            points.push([128+radius*Math.cos(theta),128+radius*Math.sin(theta)]);
          }
        }
        addArc(outer,false);addArc(inner,true);
        const polygon=points.map(([x,y])=>x+'px '+y+'px');
        const wedge=make('div','context-wheel-wedge');wedge.style.width=wedge.style.height=size+'px';wedge.style.clipPath='polygon('+polygon.join(',')+')';wedge.setAttribute('data-disabled',String(!!item.disabled));dynamic(ringListeners,wedge,'click',e=>execute(item,e));dynamic(ringListeners,wedge,'pointerenter',()=>{if(!press&&inner<80)hover(item);});
        if(standalone){
          const coordinates=points.map(point=>point.join(' '));
          const ns='http://www.w3.org/2000/svg',outline=doc.createElementNS(ns,'svg'),shape=doc.createElementNS(ns,'polygon');
          outline.setAttribute('class','wheel-outline');outline.setAttribute('aria-hidden','true');outline.setAttribute('viewBox','0 0 256 256');
          shape.setAttribute('points',coordinates.join(' '));outline.append(shape);wedge.append(outline);
          if(!sectorPaths.has(layer))sectorPaths.set(layer,[]);
          sectorPaths.get(layer).push('M'+coordinates.join(' L')+' Z');
        }
        layer.appendChild(wedge);wedges.push(wedge);
        const symbol=make('span','context-wheel-symbol',(item.symbol||'')+'\ufe0e');if(item.color){symbol.style.backgroundColor=item.color;symbol.className+=' is-color';symbol.textContent='';}else if(win.EVAIcons)symbol.innerHTML=win.EVAIcons.svg(item.id==='custom-color'?'color':item.id);
        b.appendChild(symbol);b.appendChild(make('span','context-wheel-label',item.label));dynamic(ringListeners,b,'click',e=>execute(item,e));dynamic(ringListeners,b,'pointerenter',e=>{if(!press&&inner<80)hover(item);});layer.appendChild(b);buttons.push(b);
      }
      rootItems.forEach((item,i)=>add(item,i*Math.PI*2/rootItems.length-Math.PI/2,Math.PI*2/rootItems.length,33.6,80.8));
      // Build each outer branch once per opening; switching never rebuilds the root or SVG icons.
      for(const parent of rootItems){const values=childValues(parent);if(!values?.length||parent.disabled)continue;const layer=make('div','context-wheel-branch');layer.hidden=true;layer.setAttribute('data-branch',parent.id);ring.appendChild(layer);branches.set(parent.id,{layer,values});values.forEach((item,i)=>add(item,(parent.id==='color'?0:-Math.PI)+(i+.5)*Math.PI/values.length,Math.PI/values.length,84.8,124,layer));}
      for(const [layer,paths] of sectorPaths)layer.style.setProperty('--wheel-sectors','path("'+paths.join(' ')+'")');
      menu.setAttribute('data-closing','false');menu.setAttribute('data-open','true');menu.setAttribute('aria-hidden','false');menu.inert=false;menu.hidden=false;choose(null);
    }
    function childValues(item){return item.children||(item.id==='color'?['#ffd54f','#ff5252','#69d785','#65b6ff','#ffffff','#222222'].map((color,i)=>({id:'color-'+i,label:color,color})).concat({id:'custom-color',label:'自定义颜色'}):null);}
    function showChildren(item){const entry=branches.get(item.id);if(item.disabled||!entry)return;stopHover();hideChildren();branch=item;children=entry.values;childStart=menuCenter();entry.layer.hidden=false;menu.setAttribute('data-level',item.id);choose(null);}
    function showPanel(){const ctx=getContext();remove(panelListeners);panel.replaceChildren();panel.hidden=false;panel.setAttribute('data-panel','color');
      const label=make('label','context-wheel-custom','自定义'),picker=make('input','');picker.type='color';picker.value=ctx.color||'#ffd54f';picker.setAttribute('aria-label','自定义圈画颜色');dynamic(panelListeners,picker,'input',()=>command('color',picker.value));label.appendChild(picker);panel.appendChild(label);
    }
    function execute(item,e){if(!item||item.disabled)return reset();if(item.children||item.id==='color'){showChildren(item,e||{clientX:menuCenter().x,clientY:menuCenter().y});return;}if(item.id==='custom-color'){showPanel();return;}if(item.color){reset();command('color',item.color);return;}reset();command(item.id,item.value);}
    on(center,'click',reset);on(menu,'pointerleave',stopHover);on(menu,'pointermove',e=>{if(press)return;const i=direction(e,{held:true});if(items===rootItems)hover(i===null?null:items[i]);});
    on(screen,'contextmenu',e=>{if(!input(e)&&(press||getContext().enabled||now()<ignoreContextUntil))e.preventDefault();});
    if(allowButtons||standalone)on(screen,'keydown',e=>{
      if(e.defaultPrevented||e.repeat||input(e)||e.key!=='ContextMenu'&&!(e.shiftKey&&e.key==='F10'))return;
      const ctx=getContext(e),bounds=e.target?.getBoundingClientRect?.();if(!ctx.enabled||!bounds||!ctx.items?.length)return;
      e.preventDefault();reset();opening();keyboardTrigger=e.target;show(ctx.items,{x:bounds.left+bounds.width/2,y:bounds.top+bounds.height/2});
      buttons.find(button=>!button.disabled)?.focus?.({preventScroll:true});
    });
    on(screen,'pointerdown',e=>{if(destroyed||e.defaultPrevented||e.button!==2||input(e)||(e.target?.closest?.('.context-wheel')||!allowButtons&&e.target?.closest?.('button')))return;const ctx=getContext(e);if(!ctx.enabled)return;
      const cancelOnly=!menu.hidden;e.preventDefault();reset();opening();ignoreContextUntil=now()+1200;screen.tabIndex=-1;screen.focus?.({preventScroll:true});
      press={id:e.pointerId,x:e.clientX,y:e.clientY,epoch:ctx.epoch,mode:ctx.mode,moved:false,cancelOnly};items=ctx.items||[];rootItems=items;position(e.clientX,e.clientY,320);try{screen.setPointerCapture?.(e.pointerId);}catch(_){}
      timer=later(()=>{timer=null;if(press){press.held=true;if(!press.cancelOnly)show(items,press);}},420);
    });
    on(win,'pointermove',e=>{if(!press||e.pointerId!==press.id)return;const ctx=getContext();if(!ctx.enabled||ctx.epoch!==press.epoch||ctx.mode!==press.mode)return reset();if(e.buttons!==undefined&&!(e.buttons&2))return reset();
      press.moved ||= Math.hypot(e.clientX-press.x,e.clientY-press.y)>=8;e.preventDefault();if(press.cancelOnly)return;const index=direction(e);if(index!==null){stopTimer();if(menu.hidden)show(items,press);}choose(index);if(items===rootItems)hover(index===null?null:items[index]);
    });
    on(win,'pointerup',e=>{if(!press||e.pointerId!==press.id||e.button!==2)return;ignoreContextUntil=now()+800;e.preventDefault();
      const old=press,ctx=getContext(),index=direction(e,old),tap=!old.held&&!old.moved&&Math.hypot(e.clientX-old.x,e.clientY-old.y)<8;press=null;stopTimer();try{if(screen.hasPointerCapture?.(old.id))screen.releasePointerCapture(old.id);}catch(_){}
      if(!ctx.enabled||ctx.epoch!==old.epoch||ctx.mode!==old.mode||old.cancelOnly)return reset();if(tap){reset();if(ctx.tap)command(ctx.tap);return;}if(index===null)return reset();const item=items[index];if(childStart&&item?.children)return reset();if(menu.hidden)show(items,old);execute(item,e);
    });
    on(win,'pointercancel',e=>{if(press?.id===e.pointerId)reset();});on(win,'lostpointercapture',e=>{if(press?.id===e.pointerId)reset();});on(win,'blur',reset);
    on(win,'keydown',e=>{if((press||!menu.hidden)&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation?.();reset();}},true);
    on(win,'pointerdown',e=>{if(!menu.hidden&&e.button===0&&!e.target?.closest?.('.context-wheel')){e.preventDefault();e.stopImmediatePropagation?.();reset();}},true);
    return{active:()=>!!press||!menu.hidden,reset,update(){const ctx=getContext();if((press||opened)&&(!ctx.enabled||ctx.epoch!==(press||opened).epoch||ctx.mode!==(press||opened).mode))reset();},destroy(){destroyed=true;reset();clear(closingTimer);listeners.forEach(([n,t,f,o])=>n.removeEventListener(t,f,o));menu.remove?.();}};
  }
  return{createContextWheel,wheelIndex};
});

;
/* UI sends operations only to the session; it never reads Eagle or files. */
(function (root, factory) {
  'use strict';
  // Eagle exposes CommonJS in a Window, but its require is rooted in the host.
  // Page scripts must use the helper already loaded by index.html instead.
  const view = typeof window === 'object' && window ? window : root && root.document ? root : null;
  const api = factory(view ? view.EVALoopSelection : require('./loop-selection.js'),
    view ? view.EVATimelineView : require('./timeline-view.js'), view ? (view.EVAPlaybackCommon || view.EVAPlayer) : require('./playback-common.js'),
    view ? view.EVADrawingUI : require('./drawing-ui.js'), view ? view.EVAScreenGestureUI : require('./screen-gesture-ui.js'),
    view ? view.EVAContextWheel : require('./context-wheel.js'));
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (view) view.EVAUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (selectionAPI, timelineAPI, playerAPI, drawingAPI, screenGestureAPI, contextAPI) {
  'use strict';
  function formatTime(seconds) {
    const milliseconds = Math.max(0, Math.floor((Number(seconds) || 0) * 1000 + .00001));
    return Math.floor(milliseconds / 60000) + ':' + String(Math.floor(milliseconds / 1000) % 60).padStart(2, '0') + '.' + String(milliseconds % 1000).padStart(3, '0');
  }
  const pointerTime = (x, rect, range) => timelineAPI.timeAt(x, rect, range);
  const qualityNames = { '720p':'720P', '1080p':'1080P', '1440p':'2K', '2160p':'4K' };
  function previewChoices(preview, compact = false) {
    const all = ['720p', '1080p', '1440p', '2160p'];
    if (!preview || !(preview.sourceWidth > 0) || !(preview.sourceHeight > 0)) return all.map(value => compact ? {value,label:qualityNames[value]} : {value,original:false});
    const sar = String(preview.sampleAspectRatio || '1:1').split(':').map(Number), ratio = sar.length === 2 && sar.every(n => n > 0 && Number.isFinite(n)) ? sar[0] / sar[1] : 1;
    let w = preview.sourceWidth * ratio, h = preview.sourceHeight;
    if (Math.abs(preview.rotation % 180) === 90) [w, h] = [h, w];
    const result = []; let previous = '';
    for (const value of all) {
      const [long, short] = value === '2160p' ? [3840,2160] : value === '1440p' ? [2560, 1440] : value === '1080p' ? [1920, 1080] : [1280, 720];
      const scale = Math.min(1, (w < h ? short : long) / w, (w < h ? long : short) / h);
      const key = Math.floor(w * scale + 1e-8) + ':' + Math.floor(h * scale + 1e-8);
      if (key !== previous) result.push({ value, original: ratio === 1 && scale === 1, size:key.replace(':',' × ') });
      previous = key;
    }
    if (!compact) return result;
    for (const row of result) row.label = qualityNames[row.value];
    const top = result[result.length - 1];
    // Compare the fitted display box, including portrait and non-square pixel sources.
    const extent = Math.min(2160, Math.ceil(Math.max(Math.min(w,h), Math.max(w,h) * 9 / 16)));
    if (Math.abs(extent - 1440) <= 144) {
      // Keep the profile that actually reaches the source (e.g. 2688 x 1512).
      top.label = '2K';
      return result.filter(row => row === top || row.value !== '1440p');
    }
    if (![720,1080,2160].includes(extent)) {
      const short = Math.floor(Math.min(w,h));
      // For an unusual aspect ratio the fitted bound may not be a pixel count.
      top.label = short === extent ? short + 'P' : top.size.replace(/ /g,'');
    }
    return result;
  }
  function spaceAllowed(event, timeline) {
    if (!(event.code === 'Space' || event.key === ' ') || event.repeat || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
    const target = event.target;
    if (!target) return true;
    if (target.isContentEditable) return false;
    const control = typeof target.closest === 'function' && target.closest('button,input,textarea,select,a,[contenteditable],[role="textbox"],[role="slider"]');
    // This custom timeline has no native Space action; other controls retain theirs.
    return !control || control === timeline;
  }
  function frameStepKey(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return 0;
    const target = event.target;
    if (target && (target.isContentEditable || typeof target.closest === 'function' && target.closest('input,textarea,select,[contenteditable],[role="textbox"]'))) return 0;
    if (event.code === 'BracketLeft' || event.key === '[' || event.key === '【') return -1;
    if (event.code === 'BracketRight' || event.key === ']' || event.key === '】') return 1;
    return 0;
  }
  function letterKey(event, code) {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
    const target = event.target;
    if (target && (target.isContentEditable || typeof target.closest === 'function' && target.closest('textarea,select,[contenteditable],[role="textbox"]'))) return false;
    const input = target && typeof target.closest === 'function' && target.closest('input');
    if (input && !['checkbox', 'radio', 'button'].includes(input.type)) return false;
    return event.code === 'Key' + code || String(event.key || '').toLowerCase() === code.toLowerCase();
  }
  function bindConfirmationInput(win, doc, on, getDialog) {
    const stop = event => { event.preventDefault(); event.stopImmediatePropagation(); };
    let activationKey = null;
    function capture(event) {
      // The choice may close synchronously. Its held key must not reach the
      // resumed player, or activate the next confirmation in a chain.
      const key = event.key;
      if (activationKey && activationKey === key && (event.type === 'keyup' || event.repeat)) {
        if (event.type === 'keyup') activationKey = null;
        stop(event); return;
      }
      const dialog = getDialog();
      if (!dialog) return;
      const button = event.target?.closest?.('button');
      const choice = !dialog.hidden && button && dialog.contains(button) && !button.disabled && !button.hidden;
      if (event.type === 'focusin') {
        if (!dialog.hidden && !dialog.contains(event.target)) {
          event.stopImmediatePropagation();
          (dialog.querySelector('button:not([disabled]):not([hidden]):last-child') ||
            dialog.querySelector('button:not([disabled]):not([hidden])') || dialog).focus({preventScroll:true});
        }
        return;
      }
      if (event.type === 'keydown') {
        stop(event);
        if (dialog.hidden || event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey || event.ctrlKey) return;
        if (key === 'Tab') {
          const buttons = Array.from(dialog.querySelectorAll('button')).filter(node => !node.hidden && !node.disabled);
          if (!buttons.length) return;
          const index = buttons.indexOf(doc.activeElement);
          const next = index < 0 ? (event.shiftKey ? buttons.length - 1 : 0) : (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
          dialog.dataset.keyboardChoice = 'true';
          buttons[next].focus({preventScroll:true});
        } else if ((key === 'Enter' || key === ' ') && !event.repeat && !event.shiftKey && choice && doc.activeElement === button) {
          activationKey = key;
          button.click();
        }
        return;
      }
      if (choice && ['pointerdown','pointerup','mousedown','mouseup','touchstart','touchend','click'].includes(event.type) &&
          (event.button === undefined || event.button === 0)) {
        if (event.type === 'pointerdown') delete dialog.dataset.keyboardChoice;
        return;
      }
      stop(event);
    }
    for (const type of ['keydown','keyup','keypress','focusin','pointerdown','pointermove','pointerup','pointercancel','mousedown','mouseup',
      'click','dblclick','auxclick','contextmenu','wheel','touchstart','touchmove','touchend','beforeinput','input','change',
      'compositionstart','compositionupdate','compositionend','dragstart','dragover','drop']) {
      on(win, type, capture, {capture:true, passive:false});
    }
    on(win, 'blur', () => { activationKey = null; });
  }
  function createUI(options = {}) {
    const { standalone } = options;
    const doc = options.document || document, win = options.window || window, now = options.now || (() => performance.now());
    const previousClosingSurface = doc.querySelector?.('[data-eva-closing]');
    let closingSurface = null, closingText = null, closingReopening = false;
    const ids = ['screen', 'picture', 'notice', 'timeline', 'progress', 'thumb', 'timeHint', 'play', 'previous', 'next', 'currentTime', 'duration', 'frameReadout', 'sourceName', 'memoryUsage', 'status', 'error', 'retry',
      'commentMarkers', 'commentList', 'commentStatus', 'commentAdd', 'commentShade', 'commentEditor', 'commentTime', 'commentChoice', 'commentText', 'commentSave', 'commentCancel', 'commentKeyboardHint', 'commentDraftPreview', 'commentEditorStatus',
      'memoryMiB', 'memoryApply', 'memoryAllowance', 'memoryStatus', 'cacheClearOther', 'cacheClearStatus', 'qualitySelect', 'previewQuality',
      'forwardPredecode', 'decodedCache', 'cacheStatus', 'playbackRate', 'loopSelect', 'loopCancel', 'loopEnabled', 'loopRange',
      'loopBand', 'loopHandleStart', 'loopHandleEnd', 'loopHelp', 'timeRuler', 'wheelFrames', 'showCacheStrip', 'rateStep', 'customPlaybackRate', 'drawingFadeSeconds', 'drawingToolbar',];
    const el = Object.fromEntries(ids.map(id => [id, doc.getElementById(id)]));
    if (ids.some(id => !el[id])) throw new Error('播放器界面缺少必要元素。');
    // New controls are optional for older embedded pages and DOM fixtures.
    el.playbackBackend = doc.getElementById('playbackBackend');
    const codecControls=['proxyDiskGiB'].map(id=>({id,el:doc.getElementById(id),shown:null})).filter(c=>c.el?.tagName==='SELECT');
    el.showProxyStrip = doc.getElementById('showProxyStrip');
    for (const id of ['autoProxy', 'gpuDrawing', 'gpuAcceleration', 'proxyGenerate', 'proxyCancel', 'proxyState']) el[id] = doc.getElementById(id);
    const backendControl = !!el.playbackBackend && String(el.playbackBackend.tagName).toUpperCase() === 'SELECT';
    let session = null, state = { state: 'empty', duration: 0 }, gesture = null, hintEpoch = null, hintGeometry = null, lastRequestedTime = 0;
    let seekIntent = null, screenSelectionPoint = null, entryPaint = null;
    let viewRange = { start: 0, end: 0, focused: false }, timelineWidth = null, rulerKey = null;
    let rateRequest = null, noteRequest = null;
    let drawingUI = null, screenUI = null, contextUI = null, shellUI = null;
    const markerButtons = [], markerTimes = new WeakMap(), markerGroups = new WeakMap();
    let markerChooser=null,markerChooserOwner=null;
    const attributes = new Map();
    const loopAttributes = new WeakMap();
    function loopAttribute(node, name, value) {
      if (!loopAttributes.has(node)) loopAttributes.set(node, new Map());
      const saved = loopAttributes.get(node);
      if (saved.get(name) !== value) { node.setAttribute(name, value); saved.set(name, value); }
    }
    const set = (node, key, value) => { if (node[key] !== value) node[key] = value; };
    let memoryTimer = null;
    let coverageTimer = null, coverageKey = null, coverageEpoch = null, coverageSize = null;
    let coverageText = '';
    const coverageContext = typeof el.decodedCache.getContext === 'function' ? el.decodedCache.getContext('2d') : null;
    function proxyLabel(value) {
      if(value?.phase==='waiting')return '等待生成代理';
      if(value?.error&&value?.phase)return value.error;
      if (!value) return '';
      if (value.stage === 'complete') return '整片代理已就绪';
      if (value.status === 'cleaning') return value.message || '正在回收未完成的代理';
      if (value.stage === 'budget') return value.message || '代理磁盘额度不足，继续播放原片';
      if (value.stage === 'error') return '后台准备失败' + (value.error ? '：' + String(value.error.message || value.error).slice(0, 160) : '');
      if (value.stage === 'cancelled') return '代理生成已取消';
      if (value.stage !== 'preparing') return '';
      const message = typeof value.message === 'string' ? value.message.trim().slice(0, 80) : '';
      if (value.status === 'queued') return message || '整片代理等待启动';
      if (value.status === 'checking') return message || '正在检查整片代理';
      if (value.status === 'validating') {
        const phases = { frames: '正在逐帧核验', 'source-hash': '正在校验源视频', 'proxy-hash': '正在校验代理文件', publish: '正在发布整片代理' };
        const label = message || phases[value.validationPhase] || '正在校验完整代理';
        const done = value.validationDone, total = value.validationTotal;
        const counted = Number.isSafeInteger(done) && done >= 0 && Number.isSafeInteger(total) && total > 0 && done <= total;
        if (value.validationPhase === 'frames' && counted) return label + ' · ' + done + '/' + total + ' 帧';
        const fraction = Number.isFinite(value.validationProgress) ? value.validationProgress : counted ? done / total : null;
        const hashing = value.validationPhase === 'source-hash' || value.validationPhase === 'proxy-hash';
        return label + (hashing && fraction !== null ? ' · ' + Math.floor(Math.max(0, Math.min(1, fraction)) * 100) + '%' : '');
      }
      // Old embedded providers do not expose a status. Keep their compatible
      // label while current native encoding is explicitly a phase percentage.
      return (value.status === 'encoding' ? '代理编码 ' : '整片代理生成 ') + Math.floor(Math.max(0, Math.min(1, Number(value.progress) || 0)) * 100) + '%' +
        (Number.isFinite(value.speed) && value.speed > 0 ? ' · ' + value.speed.toFixed(1) + '倍速' : '') +
        (Number.isFinite(value.remainingSeconds) && value.remainingSeconds > 0 ? ' · 约' + Math.ceil(value.remainingSeconds) + '秒' : '');
    }
    function updateCoverageStatus() {
      const value = session && state.playbackBackend !== 'jpeg' && !['empty', 'closing', 'closed'].includes(state.state) ? state.proxyPreparation : null;
      set(el.cacheStatus, 'textContent', [coverageText, proxyLabel(value)].filter(Boolean).join(' · '));
    }
    let proxyToastKey = null, proxyToastTimer = null;
    function updateProxyMessage() {
      const node = el.proxyState; if (!node) return;
      if(state.playbackBackend==='jpeg'&&state.state==='preparing'){
        if(proxyToastTimer!==null)win.clearTimeout(proxyToastTimer);proxyToastTimer=null;
        node.setAttribute('data-persistent','true');proxyToastKey=state.epoch+':jpeg';node.removeAttribute?.('data-faded');node.hidden=!!state.decision;
        const p=state.progress||{},labels={hash:'校验视频',analyze:'读取视频信息',cache:'检查已有缓存',decode:'生成JPEG序列',verify:'核验JPEG序列','player-initialize':'准备画面与声音'};
        const label=p.message||labels[p.stage]||'准备JPEG序列';
        set(node,'textContent',label+(Number.isSafeInteger(p.frames)?' · 已准备'+p.frames+'帧':''));return;
      }
      const value = state.playbackBackend !== 'jpeg' ? state.proxyPreparation : null;
      const stage = value?.stage, active = ['paused', 'playing', 'seeking'].includes(state.state);
      if (!active || !['preparing', 'complete', 'cancelled', 'error', 'budget'].includes(stage)) {
        if (proxyToastTimer !== null) win.clearTimeout(proxyToastTimer); proxyToastTimer = null; proxyToastKey = null; node.hidden = true; return;
      }
      const transient = ['complete', 'cancelled', 'budget'].includes(stage) || stage === 'error' && value.cleanupComplete === true;
      node.setAttribute('data-persistent',String(!transient));
      const key = state.epoch + ':' + stage + ':' + !!value.cleanupComplete + ':' + (stage === 'preparing' ? '' : value.message || '');
      if (key !== proxyToastKey) {
        if (proxyToastTimer !== null) win.clearTimeout(proxyToastTimer); proxyToastTimer = null;
        proxyToastKey = key; node.removeAttribute?.('data-faded');
        shellUI?.transient?.('proxyState');
        if (transient) { proxyToastTimer = win.setTimeout(() => { node.setAttribute('data-faded', 'true'); proxyToastTimer = null; }, 2200); }
      }
      node.hidden = !!state.decision;
      set(node, 'textContent', proxyLabel(value));
    }
    function clearCoverage() {
      if (coverageKey !== 'empty' && coverageContext) coverageContext.clearRect(0, 0, el.decodedCache.width || 1, el.decodedCache.height || 3);
      coverageKey = 'empty'; coverageText = ''; updateCoverageStatus();
    }
    function refreshCoverage() {
      // Hidden diagnostics must not enumerate/sort the RAM cache every 50ms.
      if(state.interactionSettings?.showCacheStrip===false){clearCoverage();return;}
      const value = session && typeof session.cacheCoverageSnapshot === 'function' ? session.cacheCoverageSnapshot() : null;
      if (!value || value.sessionEpoch !== state.epoch || !(value.duration > 0) || !['paused', 'playing', 'seeking'].includes(state.state)) { clearCoverage(); return; }
      const text = value.issue ? '后台准备暂停，请重开视频重试' : value.decodedFrames === value.totalFrames ? '整段已解压' :
        (value.enabled ? value.phase === 'budget' ? '已保留操作余量' : '后台准备附近画面' : '按需缓存') + ' · ' + value.decodedFrames + ' / ' + value.totalFrames + ' 帧';
      coverageText = text; updateCoverageStatus();
      if (el.decodedCache.hidden) { coverageKey = null; return; }
      const key = [value.sessionEpoch, value.epoch, value.revision, value.duration, viewRange.start, viewRange.end].join(':');
      if (key === coverageKey) return;
      coverageKey = key;
      if (!coverageContext) return;
      if (!coverageSize) {
        const scale = Number(win.devicePixelRatio) || 1;
        if (timelineWidth === null) timelineWidth = el.timeline.getBoundingClientRect().width;
        coverageSize = { width: Math.max(1, Math.round(timelineWidth * scale)), height: Math.max(1, Math.round(3 * scale)) };
      }
      const { width, height } = coverageSize;
      set(el.decodedCache, 'width', width); set(el.decodedCache, 'height', height);
      coverageContext.clearRect(0, 0, width, height); coverageContext.fillStyle = '#68ab79';
      for (const range of value.ranges) {
        const clipped = timelineAPI.clip(range.start, range.end, viewRange);
        if (clipped) coverageContext.fillRect(clipped.start * width, 0, (clipped.end - clipped.start) * width, height);
      }
    }
    function refreshMemory() {
      const budget = session && typeof session.memorySnapshot === 'function' ? session.memorySnapshot() : null;
      const available = budget && Number.isFinite(budget.used) && budget.used >= 0 && Number.isFinite(budget.limit) && budget.limit > 0;
      set(el.memoryUsage, 'textContent', available ? '视频缓存 RAM：' + (budget.used / 1048576).toFixed(1) + ' / ' +
        (budget.limit / 1048576).toFixed(0) + ' MiB' : '视频缓存 RAM：—');
    }
    function attribute(name, value) {
      if (attributes.get(name) !== value) { el.timeline.setAttribute(name, value); attributes.set(name, value); }
    }
    const listeners = [];
    const on = (target, type, handler, settings) => { target.addEventListener(type, handler, settings); listeners.push([target, type, handler, settings]); };
    const activeConfirmation = () => shellUI?.deletionPrompt?.() || drawingUI?.exitPrompt?.();
    bindConfirmationInput(win, doc, on, activeConfirmation);
    const previewDisabled = new Map();
    function blockPreviewSave(event) {
      if (!previewActive()) return;
      const target = event.target?.closest?.('button') || event.target;
      const saveClick = event.type === 'click' && ['drawingSave', 'drawingExitSave', 'commentSave'].some(id => target === doc.getElementById(id));
      const saveKey = event.type === 'keydown' && !event.isComposing && event.keyCode !== 229 &&
        (letterKey(event, 'D') || letterKey(event, 'N') || ['Enter', 'NumpadEnter'].includes(event.code || event.key) && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey);
      if (saveClick || saveKey) { event.preventDefault(); event.stopImmediatePropagation?.(); event.stopPropagation?.(); }
    }
    on(win, 'click', blockPreviewSave, true); on(win, 'keydown', blockPreviewSave, true);
    function commentsVisibility() {
      const visible = !doc.hidden && doc.visibilityState !== 'hidden' && state.state !== 'closed' && state.state !== 'closing';
      if (session && typeof session.setCommentsVisible === 'function') session.setCommentsVisible(visible);
      return visible;
    }
    function refreshCommentsOnReturn() {
      if (commentsVisibility() && session && typeof session.refreshComments === 'function')
        Promise.resolve(session.refreshComments()).catch(() => {});
    }
    on(win, 'focus', refreshCommentsOnReturn);
    if (typeof doc.addEventListener === 'function') on(doc, 'visibilitychange', refreshCommentsOnReturn);
    let memoryApplySerial = 0, memoryBusy = false, toolbarBusy = false, cleaning = false, shownMemory = null, shownTier = '', shownQuality = null, shownPredecode = null, shownWheel = null, shownStrip = null, shownProxyStrip = null, shownRateStep = null, shownFade = null, shownBackend = null, shownAutoProxy = null, shownGpuDrawing = null;
    let messageRevision=0;
    function settingsMessage(node,text,persistent=false){node.setAttribute('data-notice-revision',String(++messageRevision));set(node,'textContent',text);node.setAttribute('data-persistent',String(persistent));node.removeAttribute?.('data-faded');shellUI?.update(state);}
    function updateMemorySettings() {
      const memory = state.memorySettings;
      const disabled = !session || !memory || (memoryBusy && state.state !== 'preparing') || cleaning || transportBusy || !!noteRequest || ['closing', 'closed'].includes(state.state) || !!state.comments?.draft || !!state.drawings?.draft || selection.snapshot().editing;
      set(el.memoryApply, 'disabled', disabled); set(el.memoryMiB, 'disabled', disabled); set(el.qualitySelect, 'disabled', disabled);
      set(el.forwardPredecode, 'disabled', disabled);
      if (backendControl) {
        set(el.playbackBackend, 'disabled', disabled);
        const backend = state.playbackBackend === 'jpeg' ? 'jpeg' : 'proxy';
        if (shownBackend !== backend) { shownBackend = backend; set(el.playbackBackend, 'value', backend); }
      }
      for(const c of codecControls){set(c.el,'disabled',disabled);const value=state[c.id]||(c.id==='proxyDiskGiB'?5:c.id==='proxyEncoder'?'cpu':'prefer-hardware');if(c.shown!==value){c.shown=value;set(c.el,'value',value);}}
      const native = state.playbackBackend === 'proxy', proxyStage = state.proxyPreparation?.stage;
      if (el.autoProxy) { set(el.autoProxy, 'disabled', disabled || !native); if (shownAutoProxy !== (state.autoProxy !== false)) { shownAutoProxy = state.autoProxy !== false; set(el.autoProxy, 'checked', shownAutoProxy); } }
      if(el.gpuAcceleration?.type==='checkbox'){set(el.gpuAcceleration,'disabled',disabled);const value=state.gpuAcceleration!==false;if(el.gpuAcceleration._shown!==value){el.gpuAcceleration._shown=value;set(el.gpuAcceleration,'checked',value);}}
      if (el.gpuDrawing) { set(el.gpuDrawing, 'disabled', disabled || !native); if (shownGpuDrawing !== (state.gpuDrawing !== false)) { shownGpuDrawing = state.gpuDrawing !== false; set(el.gpuDrawing, 'checked', shownGpuDrawing); } }
      if (el.proxyGenerate) set(el.proxyGenerate, 'disabled', disabled || !native || !['paused', 'playing', 'seeking'].includes(state.state) || ['preparing', 'complete'].includes(proxyStage));
      if (el.proxyCancel) set(el.proxyCancel, 'disabled', disabled || !native || proxyStage !== 'preparing');
      set(el.wheelFrames, 'disabled', disabled); set(el.showCacheStrip, 'disabled', disabled); if (el.showProxyStrip) set(el.showProxyStrip, 'disabled', disabled);
      set(el.rateStep, 'disabled', disabled); set(el.drawingFadeSeconds, 'disabled', disabled);
      set(el.cacheClearOther, 'disabled', disabled || ((!standalone || standalone.isPlayerActive()) && !['paused', 'playing', 'seeking'].includes(state.state)));
      if (memory && memory !== shownMemory) {
        shownMemory = memory; shownTier = String(memory.ramMiB);
        set(el.memoryMiB, 'value', shownTier);
        set(el.memoryAllowance, 'textContent', '缓存上限 ' + (memory.ramBytes / 1048576).toFixed(0) + ' MB（不含程序额外占用）' +
          (memory.legacyConverted ? '；旧百分比已换算，应用后保存。' : ''));
      }
      const preview = state.preview?.width > 0 && state.preview?.height > 0 ? state.preview : null;
      const choices = standalone ? previewChoices(standalone.isPlayerActive() ? preview : null, true) : previewChoices(preview);
      const desiredQuality = state.previewQuality || '720p';
      const effectiveQuality = choices.some(n => n.value === desiredQuality) ? desiredQuality : choices[choices.length - 1].value;
      const qualityKey = desiredQuality + ':' + choices.map(n => n.value).join(',');
      if (shownQuality !== qualityKey) { shownQuality = qualityKey; set(el.qualitySelect, 'value', effectiveQuality); }
      if (shownPredecode !== !!state.forwardPredecode) {
        shownPredecode = !!state.forwardPredecode; set(el.forwardPredecode, 'checked', true);
      }
      const interaction = state.interactionSettings || { wheelFrames: 1, showCacheStrip: true };
      set(el.drawingToolbar, 'checked', interaction.drawingToolbar === true);
      set(el.drawingToolbar, 'disabled', !session || !session.setDrawingToolbar || toolbarBusy || state.state === 'closed');
      if (shownWheel !== interaction.wheelFrames) { shownWheel = interaction.wheelFrames; set(el.wheelFrames, 'value', String(shownWheel)); }
      if (el.showProxyStrip && shownProxyStrip !== !!interaction.showProxyStrip) { shownProxyStrip = !!interaction.showProxyStrip; set(el.showProxyStrip, 'checked', shownProxyStrip); }
      if (shownStrip !== interaction.showCacheStrip) { shownStrip = interaction.showCacheStrip; set(el.showCacheStrip, 'checked', shownStrip); }
      if (shownRateStep !== (interaction.rateStep ?? .1)) { shownRateStep = interaction.rateStep ?? .1; set(el.rateStep, 'value', String(shownRateStep)); }
      if (shownFade !== (interaction.drawingFadeSeconds ?? .25)) { shownFade = interaction.drawingFadeSeconds ?? .25; set(el.drawingFadeSeconds, 'value', String(shownFade)); }
      for (const option of Array.from(el.qualitySelect.options || [])) {
        const choice = choices.find(n => n.value === option.value);
        set(option, 'hidden', !choice); set(option, 'disabled', !choice);
        if (standalone) set(option, 'title', choice?.size || '');
        set(option, 'textContent', standalone ? choice?.label || '' : (option.value === '2160p' ? '4K UHD（2160p）' : option.value === '1440p' ? '2K（1440p）' : option.value) + (choice?.original ? '（原始分辨率）' : ''));
      }
      const displayedQuality = preview && choices.some(n => n.value === preview.quality) ? preview.quality : effectiveQuality;
      set(el.previewQuality, 'textContent', standalone && preview ? '原片 '+preview.sourceWidth+' × '+preview.sourceHeight+' · 预览 '+preview.width+' × '+preview.height : preview ? (displayedQuality === '2160p' ? '4K UHD（2160p）' : displayedQuality === '1440p' ? '2K（1440p）' : displayedQuality) + ' 预览 · ' + preview.width + ' × ' + preview.height +
        (preview.originalResolution ? '（原始分辨率）' : '') : (state.previewQuality || '720p') + ' 预览');
    }
    on(el.drawingToolbar, 'change', async () => {
      if (el.drawingToolbar.disabled || !session?.setDrawingToolbar) return;
      const active = session, visible = el.drawingToolbar.checked; toolbarBusy = true;
      try { await active.setDrawingToolbar(visible); if (session === active) settingsMessage(el.memoryStatus, '工具条设置已保存。'); }
      catch (failure) { if (session === active) settingsMessage(el.memoryStatus, failure.message || String(failure),true); }
      finally { toolbarBusy = false; updateMemorySettings(); }
    });
    on(el.memoryApply, 'click', async () => {
      if (el.memoryApply.disabled || !session || typeof session.setPlaybackSettings !== 'function' && typeof session.setMemoryMiB !== 'function') return;
      const active = session, applySerial = ++memoryApplySerial, ramMiB = Number(el.memoryMiB.value);
      memoryBusy = true;
      updateMemorySettings();
      settingsMessage(el.memoryStatus, '');
      let message, failed = false;
      try { const result = typeof active.setPlaybackSettings === 'function'
          ? await active.setPlaybackSettings({ ramMiB, previewQuality: el.qualitySelect.value, forwardPredecode: true,
            proxyDiskGiB: Number(doc.getElementById('proxyDiskGiB')?.value||state.proxyDiskGiB||5),wheelFrames: Number(el.wheelFrames.value), showCacheStrip: !!el.showCacheStrip.checked, showProxyStrip: el.showProxyStrip ? !!el.showProxyStrip.checked : !!state.interactionSettings?.showProxyStrip, rateStep: Number(el.rateStep.value), drawingFadeSeconds: Number(el.drawingFadeSeconds.value),
            ...Object.fromEntries(codecControls.map(c=>[c.id,c.id==='proxyDiskGiB'?Number(c.el.value):c.el.value])), ...(backendControl ? { playbackBackend: el.playbackBackend.value } : {}), ...(el.autoProxy ? { autoProxy: !!el.autoProxy.checked } : {}), ...(el.gpuAcceleration?.type==='checkbox'?{gpuAcceleration:!!el.gpuAcceleration.checked}:{}) }) : await active.setMemoryMiB(ramMiB);
        message = result.status === 'error' ? '设置已保存，视频准备失败；可调整画质或内存后重试。' :
          result.status === 'superseded' ? '操作已被素材切换或关闭替代。' : '设置已保存。';
      } catch (failure) {
        message = String(failure.message || failure);
        failed = true;
      }
      if (applySerial !== memoryApplySerial) return;
      memoryBusy = false;
      if (session !== active) return;
      shownMemory = shownQuality = shownPredecode = shownWheel = shownStrip = shownProxyStrip = shownRateStep = shownFade = shownBackend = null;
      codecControls.forEach(control => { control.shown = null; });
      updateMemorySettings();
      settingsMessage(el.memoryStatus, message, failed);
    });
    if (el.proxyGenerate) on(el.proxyGenerate, 'click', () => { if (!el.proxyGenerate.disabled && session?.startProxy) invoke(() => session.startProxy()); });
    if (el.proxyCancel) on(el.proxyCancel, 'click', () => { if (!el.proxyCancel.disabled && session?.cancelProxy) invoke(() => session.cancelProxy()); });
    on(el.cacheClearOther, 'click', async () => {
      if (el.cacheClearOther.disabled || !session || typeof session.clearOtherCaches !== 'function') return;
      const active = session; cleaning = true;
      if(!standalone)settingsMessage(el.cacheClearStatus, '正在清理，保留当前及正在使用的缓存…',true);
      updateMemorySettings();
      if(standalone){
        try{
          const result=await standalone.clearCaches();
          standalone.notify(result.status==='superseded'?'缓存清理已被视频切换或关闭中断。':result.message||'视频缓存已清理。');
        }
        catch(failure){standalone.report(failure);}
        finally{cleaning=false;if(session===active)updateMemorySettings();}
        return;
      }
      try { if(typeof win.requestAnimationFrame==='function')await new Promise(resolve=>win.requestAnimationFrame(resolve));const result = await active.clearOtherCaches(); if (session !== active) return;
        settingsMessage(el.cacheClearStatus, result.status === 'superseded' ? '操作已被素材切换或关闭替代。' : result.message ? result.message :
          '已清除' + result.cleared + '个缓存，释放' + (result.freedBytes / 1048576).toFixed(1) + ' MB；当前及正在使用的缓存保留。');
      } catch (failure) { if (session === active) settingsMessage(el.cacheClearStatus, String(failure.message || failure),true); }
      finally { cleaning = false; if (session === active) updateMemorySettings(); }
    });
    function layoutComment() {
      if (el.commentEditor.hidden) return;
      const r = el.screen.getBoundingClientRect(), w = Number(el.picture.width), h = Number(el.picture.height);
      if (!(r.width > 0 && r.height > 0 && w > 0 && h > 0)) return;
      const scale = Math.min(r.width / w, r.height / h), imageWidth = w * scale, imageHeight = h * scale;
      const inset = Math.min(56, Math.max(12, imageHeight * .08));
      set(el.commentEditor.style, 'bottom', (r.height - imageHeight) / 2 + inset + 'px');
      set(el.commentEditor.style, 'maxWidth', Math.max(1, imageWidth - 24) + 'px');
      set(el.commentEditor.style, 'maxHeight', Math.max(1, imageHeight - inset - 12) + 'px');
    }
    on(win, 'resize', () => { coverageKey = null; coverageSize = null; timelineWidth = null; rulerKey = null; updateComments(); updateTransport(); refreshCoverage(); layoutComment(); });
    const interactive = () => !!session && !shellUI?.blocked?.() && !noteRequest && !state.comments?.draft && !state.drawings?.draft && state.exportState?.status !== 'busy' && ['paused', 'playing', 'seeking'].includes(state.state);
    const invoke = fn => {
      try { Promise.resolve(fn()).catch(() => {}); } catch (_) { /* session publishes operation errors */ }
    };
    const previewActive = () => state.preview?.active === true;
    const cursorTime = () => seekIntent && seekIntent.epoch === state.epoch ? seekIntent.time
      : state.playback?.pendingTargets && Number.isFinite(state.playback.targetTime) ? state.playback.targetTime : state.playback?.time || 0;
    function settleIntent() {
      if (!seekIntent || gesture || screenUI?.active() || previewActive() || state.state === 'seeking' || state.playback?.pendingTargets > 0) return;
      // Playback may join/supersede the original seek Promise. Once it owns the
      // clock, a never-completed UI promise must not pin the cursor forever.
      const exact = state.playback?.frameHeld !== true && (Number.isSafeInteger(seekIntent.ordinal)
        ? state.playback?.frameOrdinal === seekIntent.ordinal : Math.abs((state.playback?.time ?? NaN) - seekIntent.time) < 1e-9);
      if (seekIntent.completed || state.state === 'playing' || exact) seekIntent = null;
    }
    function requestSeek(time, settings) {
      if (!session || !Number.isFinite(time)) return;
      const job = seekIntent = { time, ordinal:settings?.index, epoch: state.epoch, session, completed: false };
      // The cursor is a UI intent, never a replacement for the submitted frame.
      // Do not await image preparation in a pointer handler or serialize moves.
      thumb(time);
      try {
        Promise.resolve(job.session.seek(time, settings)).then(result => {
          if (seekIntent !== job || session !== job.session || state.epoch !== job.epoch ||
              ['superseded', 'failed', 'error', 'ignored'].includes(result?.status)) return;
          job.completed = true; settleIntent(); thumb(cursorTime()); updateTransport();
        }, () => {});
      } catch (_) { /* Session publishes failures; retain the latest intent. */ }
    }
    const selection = selectionAPI.createSelection({ getSession: () => session, getState: () => state,
      setTimeout: (fn, ms) => (win.setTimeout || setTimeout).call(win, fn, ms), clearTimeout: id => (win.clearTimeout || clearTimeout).call(win, id),
      changed() { updateTransport(); updateMemorySettings(); updateComments(); } });
    let transportBusy = false;
    function positionMarkers() {
      closeMarkerChooser();
      for (const marker of markerButtons) {
        const time = markerTimes.get(marker);
        set(marker, 'hidden', !timelineAPI.contains(time, viewRange));
        set(marker.style, 'left', timelineAPI.ratio(time, viewRange) * 100 + '%');
      }
      const groups=new Map();
      for (const cell of timelineAPI.markerCells(markerButtons.map(m=>markerTimes.get(m)),viewRange,timelineWidth)) {
        const marker=markerButtons[cell.index];
        set(marker.style,'marginLeft',(cell.left-cell.x)+'px');set(marker.style,'width',Math.max(0,cell.right-cell.left)+'px');
        // Draw the tick at its exact time, independently of its hit cell.
        marker.style.setProperty?.('--marker-x',(cell.x-cell.left)+'px');
        if(!groups.has(cell.group))groups.set(cell.group,cell.group.map(i=>markerButtons[i]));
        markerGroups.set(marker,groups.get(cell.group));
        marker.setAttribute('aria-haspopup',cell.group.length>1?'dialog':'false');
        marker.title=cell.group.length>1?cell.group.length+' 条相邻标注，点击选择':marker.getAttribute?.('aria-label')||marker.title;
      }
    }
    function updateView() {
      if (timelineWidth === null) timelineWidth = el.timeline.getBoundingClientRect().width;
      const next = gesture ? gesture.range : timelineAPI.visibleRange(state.duration, state.playback?.transport?.loop, selection.snapshot().editing);
      const changed = next.start !== viewRange.start || next.end !== viewRange.end || next.focused !== viewRange.focused;
      viewRange = next;
      attribute('aria-valuemin', String(viewRange.start)); attribute('aria-valuemax', String(viewRange.end));
      if (changed) {
        rulerKey = null; hintGeometry = null; coverageKey = null;
        attribute('data-view', viewRange.focused ? 'loop' : 'full');
        attribute('aria-label', viewRange.focused ? '循环片段进度（L关闭恢复整段，长按R临时整段调整）' : '视频进度');
        positionMarkers();
        if (!gesture) thumb(cursorTime());
        if (hintEpoch !== null) hint(state.playback?.time || 0);
        refreshCoverage();
      }
      const key = [viewRange.start, viewRange.end, viewRange.focused, timelineWidth].join(':');
      if (rulerKey === key) return;
      rulerKey = key;
      positionMarkers();
      if (shellUI) return;
      // Non-DOM unit harnesses may omit createElement; browser/loader tests
      // exercise the actual bounded tick nodes and their geometry.
      if (typeof doc.createElement !== 'function') return;
      const nodes = timelineAPI.ticks(viewRange, timelineWidth).map(value => {
        const tick = doc.createElement('span'); tick.className = 'time-tick'; tick.style.left = value.position * 100 + '%';
        if (value.label) {
          const label = doc.createElement('span'); label.className = 'tick-label'; label.textContent = value.label;
          label.style.left = value.labelOffset + 'px'; tick.appendChild(label);
        }
        return tick;
      });
      el.timeRuler.replaceChildren(...nodes);
    }
    function shortcutReady() {
      return interactive() && !previewActive() && !seekIntent && ['paused', 'playing'].includes(state.state) && !gesture && !memoryBusy && !cleaning &&
        !selection.snapshot().editing && !selection.snapshot().busy;
    }
    function pendingNativePlay(){return state.state==='seeking'&&state.playback?.native&&state.playback?.pendingTargets>0;}
    async function requestRate(value, direction, feedback = false) {
      if ((!shortcutReady() && !rateRequest) || transportBusy && !rateRequest) return;
      const base = rateRequest ? rateRequest.target : state.playback?.transport?.rate || 1;
      const target = direction === undefined ? value : playerAPI.steppedRate(base, direction, state.interactionSettings?.rateStep ?? .1);
      if (!playerAPI.validRate(target)) return;
      if (feedback) screenUI?.hint(target, 'keyboard');
      if (rateRequest) { rateRequest.target = target; return; }
      if (target === base) return;
      const job = rateRequest = { session, epoch: state.epoch, target };
      transportBusy = true; updateTransport(); updateMemorySettings(); updateComments();
      try {
        while (rateRequest === job && session === job.session && state.epoch === job.epoch && shortcutReady()) {
          const selected = job.target, result = await job.session.setPlaybackRate(selected);
          if (result?.status === 'superseded' || result?.status === 'error' || job.target === selected) break;
        }
      } catch (_) { /* Session publishes controlled failures. */ }
      finally { if (rateRequest === job) { rateRequest = null; transportBusy = false; update(state); } }
    }
    function updateTransport() {
      updateView();
      const ready = interactive();
      set(el.previous, 'disabled', !ready); set(el.next, 'disabled', !ready);
      attribute('aria-disabled', String(!ready));
      const transport = state.playback && state.playback.transport, loop = transport && transport.loop;
      const editing = selection.snapshot(), disabled = transportBusy || editing.busy || !interactive() || !['paused', 'playing'].includes(state.state) || !!gesture;
      set(el.playbackRate, 'disabled', disabled || editing.editing);
      set(el.loopSelect, 'disabled', transportBusy || editing.busy || !interactive() || !!gesture);
      set(el.loopEnabled, 'disabled', disabled || editing.editing || !loop || !loop.valid);
      set(el.loopCancel, 'hidden', !editing.editing);
      set(el.loopSelect, 'textContent', editing.editing ? '确认片段（R）' : loop && (loop.startOrdinal != null || loop.endOrdinal != null) ? '清除片段（R）' : '选择片段（R）');
      set(el.play, 'disabled', !interactive() || editing.editing || editing.busy || !(['paused', 'playing'].includes(state.state) || state.playback?.buffering || pendingNativePlay()));
      set(el.commentAdd, 'disabled', !interactive() || previewActive() || !!seekIntent || editing.editing || editing.busy || !!gesture || state.comments?.status !== 'ready' || state.playback?.frameHeld === true);
      if (!transportBusy) {
        set(el.loopEnabled, 'checked', !!(loop && loop.enabled));
      }
      const rate = transport ? transport.rate : 1, custom = !playerAPI.RATE_PRESETS.includes(rate);
      set(el.customPlaybackRate, 'hidden', !custom);
      set(el.customPlaybackRate, 'value', custom ? String(rate) : 'custom');
      set(el.customPlaybackRate, 'textContent', custom ? rate + '×' : '当前速度');
      set(el.playbackRate, 'value', String(rate));
      const point = (time, ordinal) => Number.isFinite(time) && Number.isSafeInteger(ordinal) ? formatTime(time) + '（第' + (ordinal + 1) + '帧）' : '未设';
      const start = editing.editing ? editing.start : loop?.startOrdinal != null ? { time: loop.startTime, ordinal: loop.startOrdinal } : null,
        endPoint = editing.editing ? editing.end : loop?.endOrdinal != null ? { time: loop.endTime, ordinal: loop.endOrdinal } : null;
      loopAttribute(el.timeline, 'data-has-range', String(!!(start || endPoint)));
      set(el.loopRange, 'textContent', !start && !endPoint ? '未设置范围' : point(start?.time, start?.ordinal) + ' → ' + point(endPoint?.time, endPoint?.ordinal) + (start && endPoint ? ' · 含结束帧' : ''));
      set(el.loopRange, 'title', el.loopRange.textContent);
      loopAttribute(el.timeline, 'data-selecting', String(editing.editing)); loopAttribute(el.timeline, 'data-loop-on', String(!!loop?.enabled && !editing.editing));
      for (const [node, value, name] of [[el.loopHandleStart, start, 'start'], [el.loopHandleEnd, endPoint, 'end']]) {
        set(node, 'hidden', !value); set(node, 'disabled', !editing.editing || editing.busy);
        loopAttribute(node, 'data-active', String(editing.editing && editing.active === name));
        if (value) { set(node.style, 'left', timelineAPI.ratio(value.time, viewRange) * 100 + '%'); loopAttribute(node, 'aria-label', (name === 'start' ? '循环起点 ' : '循环终点 ') + point(value.time, value.ordinal)); }
      }
      set(el.loopBand, 'hidden', !start || !endPoint);
      if (start && endPoint && state.duration > 0) { set(el.loopBand.style, 'left', timelineAPI.ratio(start.time, viewRange) * 100 + '%'); set(el.loopBand.style, 'width', Math.max(0, timelineAPI.ratio(endPoint.time, viewRange) - timelineAPI.ratio(start.time, viewRange)) * 100 + '%'); }
      const nextPoint = gesture?.point || screenSelectionPoint || (!start ? 'start' : !endPoint ? 'end' : null);
      const help = editing.message || (editing.editing ?
        nextPoint === 'start' ? '请拖动起点' : nextPoint === 'end' ? '请拖动终点' : '' : '');
      set(el.loopHelp, 'textContent', help); set(el.loopHelp, 'hidden', !help); loopAttribute(el.loopHelp, 'data-fading', String(!!editing.messageFading));
    }
    on(el.playbackRate, 'change', () => { if (!el.playbackRate.disabled) requestRate(Number(el.playbackRate.value)); });
    on(el.loopSelect, 'click', () => { if (!el.loopSelect.disabled) selection.clearOrChoose(); });
    on(el.loopCancel, 'click', () => { clearGesture(); selection.cancel(); });
    on(el.loopEnabled, 'change', () => { if (!el.loopEnabled.disabled) selection.toggleLoop(); });
    function thumb(time) {
      const ratio = timelineAPI.ratio(time, viewRange);
      set(el.thumb.style, 'left', ratio * 100 + '%'); set(el.progress.style, 'width', ratio * 100 + '%');
    }
    function measureHint(rect) {
      // The <=30s time string uses tabular digits of constant width. Measure
      // on gesture start/resize, not after every DOM write in the seek loop.
      hintGeometry = { width: (rect || el.timeline.getBoundingClientRect()).width,
        half: Math.max(35, (el.timeHint.offsetWidth || 80) / 2) };
    }
    function hint(time) {
      set(el.timeHint, 'textContent', formatTime(time));
      if (!hintGeometry) measureHint();
      const { width, half } = hintGeometry;
      const x = timelineAPI.ratio(time, viewRange) * width;
      set(el.timeHint.style, 'left', Math.max(Math.min(half, width / 2), Math.min(width - half, x)) + 'px');
    }
    function clearHint() { hintEpoch = null; hintGeometry = null; set(el.timeHint, 'hidden', true); }
    function clearGesture(hideHint = true) {
      const old = gesture; gesture = null; if (hideHint) clearHint();
      if (old?.paint != null) win.cancelAnimationFrame(old.paint);
      if (old) { try { if (el.timeline.hasPointerCapture(old.id)) el.timeline.releasePointerCapture(old.id); } catch (_) {} }
      updateTransport();
      if (old) updateComments();
    }
    function requestAt(event, final, inputAt = now()) {
      const raw = event && gesture ? pointerTime(event.clientX, gesture.rect, gesture.range) : lastRequestedTime;
      if (raw === null || raw === undefined) return;
      const point = gesture?.point, editing = selection.snapshot();
      const loop = state.playback?.transport?.loop;
      const bounds = point === 'start' ? { maxOrdinal: editing.end?.ordinal } : point === 'end' ? { minOrdinal: editing.start?.ordinal } :
        viewRange.focused && loop?.valid && loop.enabled ? { minOrdinal: loop.startOrdinal, maxOrdinal: loop.endOrdinal } : {};
      const frame = session?.loopFrameAt?.(raw, bounds), time = frame?.time ?? raw;
      if (time === null) return;
      lastRequestedTime = time; thumb(time);
      if (gesture && gesture.point) selection.move(gesture.point, time, final, inputAt);
      else requestSeek(time, { kind: final ? 'release' : 'rapid', final: !!final, inputAt, ...(frame ? { index: frame.ordinal } : {}) });
    }
    function end(event) {
      const inputAt = now();
      if (!gesture || (event && event.pointerId !== gesture.id)) return;
      if (interactive()) requestAt(event || gesture.latest, true, inputAt);
      clearGesture(false);
    }
    on(el.timeline, 'pointerdown', event => {
      const inputAt = now();
      if (!interactive() || gesture || (event.button !== undefined && event.button !== 0)) return;
      const editing = selection.snapshot(); if (editing.busy) return;
      const handle = event.target === el.loopHandleStart ? 'start' : event.target === el.loopHandleEnd ? 'end' : null;
      if (handle && !editing.editing) return;
      event.preventDefault(); gesture = { id: event.pointerId, rect: el.timeline.getBoundingClientRect(), epoch: state.epoch, range: { ...viewRange },
        point: editing.editing ? handle || (editing.controlled ? editing.active : selection.nextPoint() || editing.active) : null };
      el.timeline.focus(); try { el.timeline.setPointerCapture(event.pointerId); } catch (_) {}
      hintEpoch = state.epoch; set(el.timeHint, 'hidden', false);
      set(el.timeHint, 'textContent', formatTime(state.playback ? state.playback.time : 0));
      measureHint(gesture.rect); hint(state.playback ? state.playback.time : 0); requestAt(event, false, inputAt);
    });
    // Capture loss while pressed still belongs to the window drag handlers.
    on(el.timeline, 'lostpointercapture', event => { if (event.buttons === 0) end(event); });
    on(win, 'pointermove', event => {
      const inputAt = now();
      if (!gesture || event.pointerId !== gesture.id) return;
      if (event.buttons !== undefined && !(event.buttons & 1)) return end(event);
      if (!interactive()) return;
      if (!standalone || gesture.point || !win.requestAnimationFrame) return requestAt(event, false, inputAt);
      const drag = gesture;
      drag.latest = event; drag.inputAt = inputAt;
      if (drag.paint == null) drag.paint = win.requestAnimationFrame(() => {
        drag.paint = null;
        if (gesture === drag && interactive()) requestAt(drag.latest, false, drag.inputAt);
      });
    });
    on(win, 'pointerup', end);
    on(win, 'pointercancel', event => { if (selection.snapshot().editing) { clearGesture(); selection.cancel(); } else end(event); });
    on(win, 'blur', () => { if (selection.snapshot().editing) { clearGesture(); selection.blur(); } else { end(null); selection.blur(); } });
    on(win, 'resize', () => {
      if (gesture) gesture.rect = el.timeline.getBoundingClientRect();
      if (hintEpoch !== null) { measureHint(gesture && gesture.rect); hint(state.playback ? state.playback.time : 0); }
    });
    on(el.play, 'click', () => { if (session && !gesture && !selection.snapshot().editing && !selection.snapshot().busy) { clearHint(); invoke(() => session.toggle()); } });
    function step(delta) { if (interactive() && !gesture && !selection.snapshot().busy) { seekIntent = null; clearHint(); if (!selection.snapshot().editing || !selection.step(delta)) invoke(() => session.step(delta)); } }
    function wheel(event) {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.isComposing ||
          !Number.isFinite(event.deltaY) || !event.deltaY || Math.abs(event.deltaX || 0) > Math.abs(event.deltaY) ||
          !interactive() || gesture || selection.snapshot().busy || memoryBusy || cleaning) return;
      const target = doc.activeElement;
      if (target && (target.isContentEditable || typeof target.closest === 'function' && target.closest('input,textarea,select,[contenteditable],[role="textbox"]'))) return;
      const sensitivity = state.interactionSettings?.wheelFrames || 1;
      event.preventDefault(); step(Math.sign(event.deltaY) * sensitivity);
    }
    on(el.screen, 'wheel', wheel, { passive: false }); on(el.timeline, 'wheel', wheel, { passive: false });
    on(el.previous, 'click', () => step(-1)); on(el.next, 'click', () => step(1));
    on(el.retry, 'click', () => { if (session) invoke(() => session.retry()); });
    on(win, 'keydown', event => {
      if (options.isPlayerActive && !options.isPlayerActive()) return;
      if (event.defaultPrevented) return;
      for (const [key, action] of [['B','records'],['O','settings']]) if (letterKey(event,key)) {
        if (shellUI?.[action] && !gesture && !screenUI?.active() && !contextUI?.active() && !state.drawings?.draft && !state.comments?.draft && !selection.snapshot().editing && !selection.snapshot().busy) {
          event.preventDefault(); shellUI[action]();
        }
        return;
      }
      if (event.key === 'Escape' && contextUI?.active()) return;
      if (event.key === 'Escape' && state.comments?.draft) {
        if (!commentComposing && !event.isComposing && event.keyCode !== 229 && now() - commentCompositionEnd >= 50) { event.preventDefault(); invoke(() => session.cancelComment()); }
        return;
      }
      if (event.key === 'Escape' && selection.snapshot().editing) { event.preventDefault(); clearGesture(); selection.cancel(); return; }
      if (letterKey(event, 'R')) { if (interactive() && !gesture) { event.preventDefault(); selection.keyDown(); } return; }
      if (letterKey(event, 'L')) { if (interactive() && !gesture) { event.preventDefault(); selection.toggleLoop(); } return; }
      for (const key of ['Z', 'X', 'C']) if (letterKey(event, key)) {
        if (shortcutReady()) { event.preventDefault(); requestRate(key === 'Z' ? 1 : undefined, key === 'Z' ? undefined : key === 'X' ? -1 : 1, true); }
        return;
      }
      if (letterKey(event, 'N')) { if (shortcutReady() && !transportBusy && !el.commentAdd.disabled) { event.preventDefault(); beginNote(); } return; }
      const delta = frameStepKey(event);
      if (delta) {
        if (interactive() && !gesture) { event.preventDefault(); step(delta); }
        return;
      }
      if (!spaceAllowed(event, el.timeline)) return;
      event.preventDefault(); if (interactive() && !gesture && !screenUI?.active() && !selection.snapshot().editing && !selection.snapshot().busy && (['paused', 'playing'].includes(state.state) || state.playback?.buffering || pendingNativePlay())) { clearHint(); invoke(() => session.toggle()); }
    });
    on(win, 'keyup', event => {
      if (event.code === 'KeyR' || String(event.key || '').toLowerCase() === 'r') { if (selection.snapshot().editing && gesture) end(null); if (selection.snapshot().editing && screenUI?.active()) screenUI.finish(); selection.keyUp(); }
    });
    on(el.timeline, 'keydown', event => {
      if (!interactive() || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); step(event.key === 'ArrowLeft' ? -1 : 1); }
    });
    let renderedItems = null, renderedDuration = null, renderedComments = null, renderedInteractive = null, editorId = null, editorEpoch = null;
    let selectedComment = null;
    const commentRows = [];
    function showCommentActions(id) {
      selectedComment = id;
      for (const entry of commentRows) {
        entry.actions.hidden = entry.id !== id;
        entry.row.dataset.selected = String(entry.id === id);
        entry.button.setAttribute('aria-expanded', String(entry.id === id));
      }
    }
    let commentComposing = false, commentCompositionEnd = -Infinity, commentCommitted = '';
    function currentCommentInput() {
      const d = state.comments?.draft;
      return session && d && d.id === editorId && state.epoch === editorEpoch && d.kind !== 'delete' && ['editing', 'failed', 'obsolete'].includes(d.status);
    }
    function syncCommentInput() {
      if (!currentCommentInput() || commentComposing || el.commentText.value === commentCommitted) return;
      // Update before Session notifies synchronously; trailing input must not publish twice.
      commentCommitted = el.commentText.value;
      invoke(() => session.setCommentText(commentCommitted));
    }
    const commentButtons = [];
    function seekComment(event) {
      const button = event.target && event.target.closest && event.target.closest('button[data-comment-id]');
      if (button && !button.disabled && interactive() && !selection.snapshot().editing) {
        seekIntent = null;
        clearHint();
        showCommentActions(button.dataset.commentId);
        const action = button.dataset.commentAction;
        const item = state.comments?.items.find(n => n.id === button.dataset.commentId);
        if (action === 'drawing') { drawingUI.begin(button.dataset.commentId); return; }
        if (action === 'edit' && item?.localDrawing) { invoke(async () => { await session.seekComment(item.id); return session.beginComment(); }); return; }
        if (action === 'delete' && item?.localDrawing) { drawingUI.begin(item.id, 'delete'); return; }
        if (!action && item?.time > state.duration) return; // Still expose management of an out-of-range note.
        invoke(() => action === 'edit' ? session.editComment(button.dataset.commentId)
          : action === 'delete' ? session.deleteComment(button.dataset.commentId) : session.seekComment(button.dataset.commentId));
      }
    }
    function closeMarkerChooser(restore=false){if(!markerChooser)return;markerChooser.remove?.();markerChooser=null;const owner=markerChooserOwner;markerChooserOwner=null;owner?.setAttribute('aria-expanded','false');if(restore)owner?.focus();}
    function chooseMarker(event){
      const button=event.target?.closest?.('button[data-comment-id]'),group=markerGroups.get(button);
      if(!button||button.disabled||!interactive()||selection.snapshot().editing)return;
      if(!group||group.length<2){closeMarkerChooser();seekComment(event);el.timeline.focus();return;}
      if(markerChooserOwner===button){closeMarkerChooser(true);return;}
      closeMarkerChooser();markerChooserOwner=button;button.setAttribute('aria-expanded','true');
      const panel=markerChooser=doc.createElement('div');panel.className='timeline-marker-chooser';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','选择相邻标注');
      for(const marker of group){const choice=doc.createElement('button');choice.type='button';choice.dataset.commentId=marker.dataset.commentId;choice.textContent=marker.getAttribute?.('aria-label')||marker.title;panel.appendChild(choice);}
      const rect=el.commentMarkers.getBoundingClientRect(),x=timelineAPI.ratio(markerTimes.get(button),viewRange)*rect.width;
      panel.style.left=Math.max(0,Math.min(rect.width-260,x-130))+'px';
      panel.addEventListener('click',e=>{e.stopPropagation();if(!e.target?.closest?.('button[data-comment-id]'))return;closeMarkerChooser();seekComment(e);el.timeline.focus();});
      panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeMarkerChooser(true);}else if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){e.preventDefault();const rows=Array.from(panel.children),index=rows.indexOf(doc.activeElement),next=e.key==='Home'?0:e.key==='End'?rows.length-1:(index+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length;rows[next].focus();}});
      el.commentMarkers.appendChild(panel);panel.children[0]?.focus();
    }
    on(el.commentMarkers, 'click', event=>{if(!markerChooser?.contains?.(event.target))chooseMarker(event);});on(el.commentList, 'click', seekComment);
    on(win,'pointerdown',event=>{if(markerChooser&&!markerChooser.contains(event.target)&&event.target!==markerChooserOwner)closeMarkerChooser();});
    on(win,'blur',()=>closeMarkerChooser());
    on(win, 'pointerdown', event => {
      if (selectedComment && !state.comments?.draft && !state.drawings?.draft && !event.target?.closest?.('.comment-row')) showCommentActions(null);
    });
    async function beginNote() {
      if (shellUI) { drawingUI.begin(); return; }
      if (!shortcutReady() || transportBusy || el.commentAdd.disabled) return;
      const job = noteRequest = { session, epoch: state.epoch }; update(state);
      try { const pending = job.session.beginComment(selectedComment); if (pending && typeof pending.then === 'function') await pending; }
      catch (_) { /* Session publishes proposal failures. */ }
      finally { if (noteRequest === job) { noteRequest = null; update(state); } }
    }
    on(el.commentAdd, 'click', beginNote);
    on(el.commentChoice, 'change', () => { if (session && el.commentChoice.value) invoke(() => session.chooseComment(el.commentChoice.value)); });
    const beginCommentComposition = () => { if (currentCommentInput()) commentComposing = true; };
    on(el.commentText, 'compositionstart', beginCommentComposition);
    on(el.commentText, 'compositionupdate', beginCommentComposition);
    on(el.commentText, 'beforeinput', event => { if (event.isComposing || event.inputType === 'insertCompositionText') beginCommentComposition(); });
    on(el.commentText, 'input', event => {
      if (event.isComposing) beginCommentComposition();
      if (!commentComposing) syncCommentInput();
    });
    on(el.commentText, 'compositionend', () => {
      commentComposing = false; commentCompositionEnd = now();
      syncCommentInput();
    });
    on(el.commentShade, 'pointerdown', event => { if (event.button === 0) { event.preventDefault(); event.stopPropagation?.(); } });
    on(el.commentShade, 'wheel', event => event.preventDefault(), {passive:false});
    function saveNote() {
      const draft = state.comments?.draft;
      if (!session || previewActive() || seekIntent || !draft || commentComposing || now() - commentCompositionEnd < 50 || draft.kind === 'delete') return;
      if (draft.status === 'unknown') return invoke(() => session.checkComment());
      if (['editing', 'failed'].includes(draft.status)) return invoke(() => { session.setCommentText(el.commentText.value); return session.saveComment(); });
    }
    on(el.commentText, 'keydown', event => {
      if (event.key !== 'Enter' && event.code !== 'Enter' && event.code !== 'NumpadEnter') return;
      const draft = state.comments?.draft;
      if (commentComposing || event.isComposing || event.keyCode === 229 || now() - commentCompositionEnd < 50) return;
      if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || !session || !draft || draft.kind === 'delete' ||
          !['editing', 'failed'].includes(draft.status)) return;
      event.preventDefault();
      if (event.repeat) return;
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      saveNote();
    });
    function submitCommentAction() {
      if (!session || previewActive() || seekIntent) return;
      const draft = state.comments?.draft;
      invoke(async () => {
        const result = await (draft?.status === 'unknown' ? session.checkComment() :
          draft?.kind === 'delete' ? session.confirmCommentDelete?.(draft.id) : session.saveComment());
        if (draft?.fromDrawing && result?.status === 'saved') drawingUI.finishExit(true);
        return result;
      });
    }
    on(el.commentSave, 'click', submitCommentAction);
    on(el.commentCancel, 'click', () => { if (session) invoke(() => session.cancelComment()); });
    function updateComments() {
      const value = state.comments, draft = value && value.draft, ready = interactive() && !transportBusy && !selection.snapshot().editing && !selection.snapshot().busy && !gesture;
      const items = value && value.items;
      let rebuilt = false;
      // The immutable list changes only on loading/read-back, never per frame.
      const identity = value?.itemsRevision === undefined ? items : state.epoch + "-" + value.itemsRevision;
      if (items && (identity !== renderedItems || renderedDuration !== state.duration)) {
        closeMarkerChooser();
        renderedItems = identity; renderedDuration = state.duration;
        rebuilt = true;
        el.commentList.replaceChildren(); el.commentMarkers.replaceChildren(); commentButtons.length = 0; markerButtons.length = 0; commentRows.length = 0;
        if (!items.some(item => item.id === selectedComment)) selectedComment = null;
        for (const item of items) {
          const inRange = item.time <= state.duration;
          const button = doc.createElement('button'); button.type = 'button'; button.dataset.commentId = item.id;
          button.className = 'comment-item'; button.textContent = formatTime(item.time) + '  ' + item.text;
          if (item.drawingId) {
            const badge = doc.createElementNS ? doc.createElementNS('http://www.w3.org/2000/svg', 'svg') : doc.createElement('span');
            badge.setAttribute('class', 'drawing-badge'); badge.setAttribute('viewBox', '0 0 24 24'); badge.setAttribute('aria-label', '含圈画');
            if (doc.createElementNS) { const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', 'm5 17-1 4 4-1L20 8l-3-3L5 17Zm10-10 3 3'); badge.appendChild(path); }
            button.appendChild(badge);
          }
          button.title = inRange ? '定位到此标注并展开操作' : '此标注超出当前时长，点击展开管理，不定位视频';
          const row = doc.createElement('div'); row.className = 'comment-row'; row.appendChild(button);
          const actions = doc.createElement('div'); actions.className = 'comment-row-actions';
          const rowActions = item.localDrawing ? [['edit', '添加文字说明'], ['delete', '清除圈画']] : [['edit', '修改文字'], ['delete', '删除文字']];
          if (typeof session?.beginDrawing === 'function') rowActions.push(['drawing', item.drawingId ? '编辑圈画' : '添加圈画']);
          for (const [action, label] of rowActions) {
            const control = doc.createElement('button'); control.type = 'button'; control.dataset.commentId = item.id;
            control.dataset.commentAction = action; control.textContent = label; control.title = label + '此标注';
            actions.appendChild(control); commentButtons.push({ button: control, inRange: true });
          }
          row.appendChild(actions); el.commentList.appendChild(row); commentButtons.push({ button, inRange: true });
          commentRows.push({ row, button, actions, id: item.id });
          if (inRange && state.duration > 0) {
            const marker = doc.createElement('button'); marker.type = 'button'; marker.dataset.commentId = item.id;
            marker.className = 'comment-marker'; markerTimes.set(marker, item.time);
            marker.title = formatTime(item.time) + '  ' + item.text; marker.setAttribute('aria-label', marker.title);
            el.commentMarkers.appendChild(marker); markerButtons.push(marker);
          }
        }
        positionMarkers();
        showCommentActions(selectedComment);
      }
      if (rebuilt || renderedInteractive !== ready) {
        if(!ready)closeMarkerChooser();
        for (const entry of commentButtons) set(entry.button, 'disabled', !ready || !entry.inRange);
        for (const button of markerButtons) set(button, 'disabled', !ready);
        renderedInteractive = ready;
      }
      set(el.commentAdd, 'disabled', !ready || !value || value.status !== 'ready' || state.state === 'seeking' || state.playback?.frameHeld === true);
      set(el.commentDraftPreview, 'hidden', !draft || draft.kind === 'delete' || !draft.text?.trim());
      set(el.commentDraftPreview, 'textContent', draft && draft.kind !== 'delete' ? formatTime(draft.time) + ' · 草稿\n' + (draft.text || '') : '');
      set(el.commentEditorStatus, 'textContent', draft?.message || '');
      if (value === renderedComments && (!draft || editorEpoch === state.epoch)) return;
      const previous = renderedComments; renderedComments = value;
      if (!draft || editorId !== draft.id || editorEpoch !== state.epoch) {
        commentComposing = false; commentCompositionEnd = -Infinity; commentCommitted = draft?.text || '';
      }
      set(el.commentStatus, 'textContent', draft?.message || value?.syncMessage || value?.message || '');
      // Hiding a focused editor can synchronously move activeElement to body.
      const editorHadFocus = [el.commentText, el.commentSave, el.commentCancel].includes(doc.activeElement);
      set(el.commentEditor, 'hidden', !draft);
      set(el.commentShade, 'hidden', !draft);
      if (draft && (editorId !== draft.id || editorEpoch !== state.epoch)) layoutComment();
      if (!draft) {
        const saved = previous?.draft && ['saving', 'checking'].includes(previous.draft.status) && editorEpoch === state.epoch &&
          ['paused', 'playing'].includes(state.state) && value?.status === 'ready';
        if (saved && editorHadFocus &&
            (typeof doc.hasFocus !== 'function' || doc.hasFocus())) el.timeline.focus();
        el.commentChoice.hidden = true; editorId = null; editorEpoch = null; commentComposing = false; set(el.commentText, 'value', ''); return;
      }
      const choosing = draft.status === 'choosing';
      set(el.commentChoice, 'hidden', !choosing);
      if (choosing && editorId !== draft.id) {
        el.commentChoice.replaceChildren(); const empty = doc.createElement('option'); empty.value = ''; empty.textContent = '选择要修改的文字'; el.commentChoice.appendChild(empty);
        for (const item of draft.choices) { const option = doc.createElement('option'); option.value = item.id; option.textContent = item.text; el.commentChoice.appendChild(option); }
        el.commentChoice.value = ''; el.commentChoice.focus();
      }
      const editable = ['editing', 'failed'].includes(draft.status), deleting = draft.kind === 'delete';
      set(el.commentSave, 'hidden', !deleting && draft.status !== 'unknown');
      set(el.commentCancel, 'hidden', !deleting && !['unknown', 'obsolete', 'choosing'].includes(draft.status));
      set(el.commentTime, 'textContent', Number.isFinite(draft.time) ? (editable ? '固定时间 ' : '原保存时间 ') + formatTime(draft.time) : '正在固定画面…');
      set(el.commentText, 'disabled', draft.status === 'pausing'); set(el.commentText, 'readOnly', !editable && !commentComposing || deleting);
      if (!commentComposing) { commentCommitted = draft.text || ''; set(el.commentText, 'value', commentCommitted); }
      set(el.commentKeyboardHint, 'hidden', !editable || deleting);
      set(el.commentSave, 'textContent', draft.status === 'unknown' ? '核对保存结果' : deleting ? '确认删除' : '保存');
      set(el.commentSave, 'disabled', !editable && draft.status !== 'unknown');
      set(el.commentCancel, 'disabled', !['editing', 'failed', 'pausing', 'obsolete', 'choosing'].includes(draft.status));
      if (editable && (editorId !== draft.id || editorEpoch !== state.epoch)) { editorId = draft.id; editorEpoch = state.epoch; if (!deleting) el.commentText.focus(); }
    }
    let previewChoice=null;
    function previewSwitch(choice) { previewChoice=choice;updateNotice(); }
    function updateNotice() {
      if(previewChoice&&(previewChoice.epoch!==state.epoch||previewChoice.id!==state.source?.id||
          state.playback?.proxyActive||!['paused','playing','seeking'].includes(state.state)))previewChoice=null;
      const preparing=previewChoice||state.state==='preparing';
      const handover=state.state==='preparing'&&state.progress?.stage==='handover'&&state.progress.message;
      const empty=state.state==='empty'&&state.progress?.message;
      set(el.notice,'hidden',!previewChoice&&(interactive()||!!(state.playback&&Number.isSafeInteger(state.playback.frameId))));
      set(el.notice,'textContent',empty||handover||(state.state==='closing'?'正在关闭…':preparing?'正在准备视频…':state.state==='error'?'视频未就绪':'在 Eagle 中单选 MP4 后打开插件'));
    }
    function update(snapshot) {
      if (closingSurface) {
        if(typeof snapshot.reopening==='boolean')closingReopening=snapshot.reopening;
        closingText.textContent = snapshot.error?.message || (closingReopening ? '正在结束上一个视频，完成后自动打开…' : '正在结束视频并释放临时文件…');
        closingText.style.color = snapshot.error ? '#d7a49e' : '#dfe4e8'; return;
      }
      if (state.epoch !== snapshot.epoch) showCommentActions(null);
      state = snapshot;
      if (!previewActive() && previewDisabled.size) { for (const [node, disabled] of previewDisabled) node.disabled = disabled; previewDisabled.clear(); }
      if (seekIntent && (seekIntent.epoch !== state.epoch || ['empty', 'preparing', 'closing', 'closed', 'error'].includes(state.state))) seekIntent = null;
      settleIntent();
      if ([rateRequest, noteRequest].some(job => job && (job.epoch !== state.epoch || ['closed', 'closing'].includes(state.state)))) {
        rateRequest = noteRequest = null; transportBusy = false;
      }
      if (coverageEpoch !== state.epoch || !['paused', 'playing', 'seeking'].includes(state.state)) clearCoverage();
      coverageEpoch = state.epoch;
      selection.update();
      if (gesture && (gesture.epoch !== state.epoch || !interactive())) clearGesture();
      if (hintEpoch !== null && (hintEpoch !== state.epoch || !interactive() || state.state === 'playing')) clearHint();
      updateView();
      const ready = interactive(), time = state.playback && Number.isFinite(state.playback.time) ? state.playback.time : 0;
      set(el.play, 'disabled', !ready || !(['paused', 'playing'].includes(state.state) || state.playback?.buffering));
      set(el.play, 'textContent', state.state === 'playing' || state.playback?.buffering ? '暂停' : '播放');
      attribute('aria-valuenow', String(time)); attribute('aria-valuetext', formatTime(time));
      set(el.currentTime, 'textContent', formatTime(time)); set(el.duration, 'textContent', formatTime(state.duration));
      const ordinal = state.playback && state.playback.frameOrdinal, count = state.playback && state.playback.frameCount;
      set(el.frameReadout, 'textContent', Number.isSafeInteger(ordinal) && ordinal >= 0 && Number.isSafeInteger(count) && ordinal < count
        ? '第 ' + (ordinal + 1) + ' / ' + count + ' 帧' : '帧：—');
      set(el.sourceName, 'textContent', state.source ? state.source.name : '未载入视频');
      const messages = { empty: '等待素材', preparing: '正在准备视频', paused: '已暂停', playing: '播放中', seeking: '正在定位', error: '无法继续', closed: '已关闭' };
      const progress = state.progress && Number.isSafeInteger(state.progress.frames) ? '（' + state.progress.frames + ' 帧）' : '';
      const emptyMessage = state.state === 'empty' && state.progress && state.progress.message;
      const handover = state.state === 'preparing' && state.progress && state.progress.stage === 'handover' && state.progress.message;
      set(el.status, 'textContent', emptyMessage || handover || (state.playback?.buffering ? '正在缓冲画面，稍后自动继续…' : state.state === 'closing' ? '正在关闭…' : messages[state.state] || '等待素材') + (state.state === 'preparing' ? progress : ''));
      set(el.error, 'hidden', !state.error); set(el.error, 'textContent', state.error ? state.error.message : '');
      set(el.retry, 'hidden', !session || !['error','empty'].includes(state.state));
      set(el.retry, 'textContent', state.state==='empty'?'读取选中视频':'重试');
      updateNotice();
      thumb(cursorTime());
      if (hintEpoch !== null) hint(time); // Includes final release settlement; only actual submitted frame time.
      updateComments();
      updateMemorySettings();
      updateCoverageStatus();
      updateProxyMessage();
      updateTransport();
      if (drawingUI) drawingUI.update(state);
      if (previewActive()) {
        const layer = doc.getElementById('drawingLayer');
        if (layer) { layer.hidden = true; layer.setAttribute('hidden', ''); }
        for (const id of ['drawingSave', 'drawingExitSave', 'commentSave']) { const node = doc.getElementById(id); if (node) { if (!previewDisabled.has(node)) previewDisabled.set(node, node.disabled); node.disabled = true; } }
        for (const id of ['drawingText', 'drawingTextDelete', 'commentDraftPreview']) { const node = doc.getElementById(id); if (node) node.hidden = true; }
      }
      if (screenUI) screenUI.update();
      if (contextUI) contextUI.update();
      if (shellUI) shellUI.update(state);
      const hideStrip = state.interactionSettings?.showCacheStrip === false;
      if (el.decodedCache.hidden !== hideStrip) { set(el.decodedCache, 'hidden', hideStrip); coverageKey = null; }
    }
    function cancelEntryPaint(){if(!entryPaint)return;const task=entryPaint;entryPaint=null;win.cancelAnimationFrame?.(task.id);clearTimeout(task.timer);task.resolve();}
    function prepareEntry(){cancelEntryPaint();update({state:'preparing',duration:0,source:null,playback:null,error:null,progress:{stage:'opening'}});
      if(typeof win.requestAnimationFrame!=='function')return Promise.resolve();
      // A paint opportunity is a courtesy, not an unbounded initialization gate.
      // Hidden/occluded windows or a stalled compositor may not deliver rAF.
      return new Promise(resolve=>{const task=entryPaint={resolve,id:null,timer:null};
        const finish=reason=>{if(entryPaint!==task)return;win.EVAStartup?.mark('paint-gate',{reason});cancelEntryPaint();};
        task.timer=setTimeout(()=>finish('deadline'),250);
        task.id=win.requestAnimationFrame(()=>{if(entryPaint!==task)return;task.id=win.requestAnimationFrame(()=>finish('paint'));});});
    }
    drawingUI = drawingAPI.createDrawingUI({ document: doc, window: win, getSession: () => session, getState: () => state, menuActive: () => !!contextUI?.active(),
      inlineFeedback: !!win.EVAGraphite && !!doc.querySelector?.('.workspace'),
      canBegin: () => shortcutReady() && !transportBusy && state.exportState?.status !== 'unknown' && state.playback?.frameHeld !== true, isKey: letterKey });
    screenUI = screenGestureAPI.createScreenGestureUI({ document: doc, window: win, now,
      getContext: () => ({ epoch: state.epoch, enabled: interactive() && !gesture && !memoryBusy && !cleaning &&
          !selection.snapshot().busy,
        canStart: interactive() && !selection.snapshot().busy && !transportBusy, canRate: shortcutReady() || !!rateRequest, horizontalOnly: selection.snapshot().editing,
        // State checks on every move do not need a fresh layout measurement.
        get width() { return el.screen.getBoundingClientRect().width; },
        range: viewRange, time: cursorTime(), rate: state.playback?.transport?.rate || 1,
        minOrdinal:viewRange.focused?state.playback?.transport?.loop?.startOrdinal:0,
        maxOrdinal:viewRange.focused?state.playback?.transport?.loop?.endOrdinal:state.playback?.frameCount-1,
        frameAt:(time,bounds)=>session?.loopFrameAt?.(time,bounds),step: state.interactionSettings?.rateStep || .1 }),
      start: () => { const s = selection.snapshot(); screenSelectionPoint = s.editing ? (s.controlled ? s.active : selection.nextPoint() || s.active || (Math.abs((state.playback?.time || 0) - s.start.time) <= Math.abs((state.playback?.time || 0) - s.end.time) ? 'start' : 'end')) : null; },
      release: () => { screenSelectionPoint = null; updateTransport(); },
      seek: (time, final, ordinal) => { clearHint(); if (screenSelectionPoint && selection.snapshot().editing) selection.move(screenSelectionPoint, time, final, now(),ordinal); else requestSeek(time, { index:ordinal,final, kind: final ? 'release' : 'rapid', inputAt: now() }); },
      rate: value => requestRate(value),
      toggle: () => { if ((shortcutReady() || interactive() && (state.playback?.buffering || pendingNativePlay())) && !transportBusy) invoke(() => state.state === 'playing' || state.playback?.buffering || state.playback?.playRequested ? session.pause() : session.play()); } });
    contextUI = contextAPI.createContextWheel({ document: doc, window: win, screen: el.screen, now,
      getContext: () => {
        const deletion = state.drawings?.draft?.kind === 'delete' || state.drawings?.draft?.clearPending ? state.drawings.draft : state.comments?.draft?.kind === 'delete' ? state.comments.draft : null;
        if (deletion) return { epoch: state.epoch, mode: 'note', enabled: false, items: [] };
        if (state.drawings?.draft) return { epoch: state.epoch, mode: 'drawing', ...drawingUI.menuState(), ...(previewActive() ? { enabled: false } : {}) };
        if (state.comments?.draft) return { epoch: state.epoch, mode: 'note', enabled: !previewActive() && !commentComposing && now() - commentCompositionEnd >= 50 && state.comments.draft.kind !== 'delete' && ['editing', 'failed', 'unknown'].includes(state.comments.draft.status), tap: 'save-note', items: [] };
        if (selection.snapshot().editing) return { epoch: state.epoch, mode: 'selection', enabled: interactive() && !gesture && !selection.snapshot().busy,
          tap: 'finish-selection', items: [{ id: 'unused-up', label: '', disabled: true }, { id: 'endpoint-end', label: '控制尾', symbol: '→' },
            { id: 'unused-down', label: '', disabled: true }, { id: 'endpoint-start', label: '控制头', symbol: '←' }] };
        const loop = state.playback?.transport?.loop;
        return { epoch: state.epoch, mode: 'watch', enabled: interactive() && !gesture && !memoryBusy && !cleaning && !transportBusy && !selection.snapshot().busy,
          items: [{ id: 'note', label: '添加标注', symbol: 'N', disabled: !shortcutReady() || state.comments?.status !== 'ready' || state.playback?.frameHeld === true },
            { id: 'loop', label: loop?.enabled ? '关闭循环' : '开启循环', symbol: '↻', selected: !!loop?.enabled, disabled: selection.snapshot().editing },
            { id: shellUI ? 'records' : 'drawing', label: shellUI ? '记录' : '添加圈画', symbol: '✎', disabled: !shortcutReady() || state.drawings?.status !== 'ready' || !shellUI && state.playback?.frameHeld === true },
            { id: 'selection', label: '选择片段', symbol: '↔' }] };
      },
      opening: () => { screenUI.reset(); },
      command: (id, value) => {
        if (previewActive() && (id === 'save-note' || state.drawings?.draft && id === 'save')) return;
        if (id === 'save-note') { saveNote(); return; }
        if (id === 'finish-selection') { invoke(() => selection.finish()); return; }
        if (id === 'endpoint-start' || id === 'endpoint-end') { invoke(() => selection.selectEndpoint(id === 'endpoint-start' ? 'start' : 'end')); return; }
        if (state.drawings?.draft) { invoke(() => drawingUI.menuCommand(id, value)); return; }
        if (id === 'selection') invoke(() => selection.begin('toggle'));
        else if (id === 'loop') invoke(() => selection.toggleLoop());
        else if (id === 'note') invoke(beginNote);
        else if (id === 'drawing') drawingUI.begin();
        else if (id === 'records') shellUI?.records();
      } });
    if (win.EVAGraphite) shellUI = win.EVAGraphite.createShell({document:doc,window:win,getState:()=>state,getSession:()=>session,getRange:()=>viewRange,
      annotate:(id,kind)=>drawingUI.begin(id,kind),clip:()=>{if(interactive())selection.clearOrChoose();},
      exitDrawing:()=>drawingUI.confirmExit('退出标注'),confirmClear:id=>{if(!previewActive())invoke(()=>drawingUI.confirmClear(id));},cancelClear:()=>drawingUI.cancelClear(),
      confirmComment:submitCommentAction,finishExit:drawingUI.finishExit,hostAction:options.hostAction,externalRecords:options.externalRecords,standalone:options.standalone});
    const commentResize = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(layoutComment) : null;
    commentResize?.observe(el.screen);
    // Keep the old close/error surface until the replacement UI exists.
    previousClosingSurface?.remove();
    return { hasAnnotationPrompt: () => !!activeConfirmation(), toggleSettings: () => shellUI?.settings(), closeSettings: () => shellUI?.closeSettings(), recordAction: (...args) => shellUI?.recordAction(...args), draftBlocked: message => shellUI?.draftBlocked(message), canvas: el.picture, prepareEntry, previewSwitch, confirmDrawingExit: () => drawingUI.confirmExit(), bindSession(value) {
      if (session !== value) {
        seekIntent = null;
        showCommentActions(null);
        drawingUI.reset(); screenUI.reset(); contextUI.reset();
        rateRequest = noteRequest = null; transportBusy = false;
        selection.destroy();
        if (session && typeof session.setCommentsVisible === 'function') session.setCommentsVisible(false);
      }
      session = value; timelineWidth = null; rulerKey = null; coverageKey = null; coverageSize = null;
      update(state); commentsVisibility(); refreshMemory(); refreshCoverage();
      if (memoryTimer === null && typeof win.setInterval === 'function') memoryTimer = win.setInterval(refreshMemory, 500);
      if (coverageTimer === null && typeof win.setInterval === 'function') coverageTimer = win.setInterval(refreshCoverage, 50);
    }, update,
      destroy({ closing = false } = {}) {
        cancelEntryPaint();
        closeMarkerChooser();
        if (proxyToastTimer !== null) win.clearTimeout(proxyToastTimer); proxyToastTimer = null;
        if (el.proxyState) el.proxyState.hidden = true;
        if (closing && doc.createElement && doc.body) {
          closingSurface = doc.createElement('div'); closingSurface.setAttribute('data-eva-closing', '');
          closingSurface.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#1c1f22;color:#dfe4e8;display:flex;flex-direction:column;gap:20px;align-items:center;justify-content:center;padding:32px;font:14px Segoe UI';
          closingText = doc.createElement('div'); closingText.setAttribute('role','status');closingText.setAttribute('aria-live','polite');
          closingText.textContent = '正在结束视频并释放临时文件…';closingSurface.appendChild(closingText);
          const closeButton=doc.createElement('button');closeButton.type='button';closeButton.textContent='关闭窗口';
          closeButton.style.cssText='padding:8px 18px;border:1px solid #53595f;border-radius:6px;background:#292e33;color:#dfe4e8;cursor:pointer';
          closeButton.addEventListener('click',()=>options.hostAction?.('close'));closingSurface.appendChild(closeButton);
          doc.body.appendChild(closingSurface);
        }
        seekIntent = null;
        for (const [node, disabled] of previewDisabled) node.disabled = disabled; previewDisabled.clear();
        shellUI?.destroy();
        commentResize?.disconnect();
        drawingUI.destroy(); screenUI.destroy(); contextUI.destroy();
        rateRequest = noteRequest = null; transportBusy = false;
        if (session && typeof session.setCommentsVisible === 'function') session.setCommentsVisible(false);
        if (memoryTimer !== null) { win.clearInterval(memoryTimer); memoryTimer = null; }
        if (coverageTimer !== null) { win.clearInterval(coverageTimer); coverageTimer = null; }
        selection.destroy(); clearGesture(); listeners.forEach(([target, type, fn, settings]) => target.removeEventListener(type, fn, settings)); session = null; refreshMemory(); clearCoverage();
      } };
  }
  return { createUI, formatTime, pointerTime, spaceAllowed, previewChoices };
});

;
(function (root, factory) {
  const api = factory(); if (typeof module === 'object') module.exports = api; if (typeof window === 'object') window.FramiloGalleryLayout = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  function layout(ratios, width, targetHeight = 170) {
    if (!Array.isArray(ratios) || ratios.some(r => !Number.isFinite(r) || r <= 0) || !Number.isFinite(width) || width <= 0) throw Error('无效的缩略图几何尺寸。');
    const gap = 8, groups = [];
    let row = [], sum = 0;
    const finish = () => { groups.push({ row, sum }); row = []; sum = 0; };
    for (let index = 0; index < ratios.length; index++) {
      const ratio = ratios[index];
      const availableWithNext = width - row.length * gap;
      const heightWithNext = availableWithNext / (sum + ratio);
      if (row.length && heightWithNext <= targetHeight) {
        const currentHeight = (width - (row.length - 1) * gap) / sum;
        if (availableWithNext <= 0 || currentHeight - targetHeight < targetHeight - heightWithNext) finish();
      }
      row.push(index); sum += ratio;
      if (index < ratios.length - 1 && (width - (row.length - 1) * gap) / sum <= targetHeight) finish();
    }
    if (row.length) finish();
    let top = 0;
    return groups.map(({ row: indices, sum }, index) => {
      const fitHeight = (width - (indices.length - 1) * gap) / sum;
      const height = index < groups.length - 1 ? fitHeight : Math.min(fitHeight, 220, 360 / Math.max(...indices.map(i => ratios[i])));
      const value = { top, height, items: indices.map(index => ({ index, width: ratios[index] * height })) };
      top += height + 12; return value;
    });
  }
  return { layout };
});

;
(function () {
  'use strict';
  function createNotice() {
    const node = document.createElement('p');
    node.className = 'fm-notice';
    node.setAttribute('role', 'status');
    node.hidden = true;
    document.body.append(node);
    let timer, fade;
    return (message, error = false) => {
      clearTimeout(timer);
      fade?.cancel();
      node.dataset.error = String(error);
      node.textContent = message;
      node.hidden = false;
      if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        fade = node.animate?.([{ opacity: 1 }, { opacity: 1, offset: 0.86 }, { opacity: 0 }], 2200);
      }
      timer = setTimeout(() => { node.hidden = true; node.textContent = ''; }, 2200);
    };
  }
  function create({ host, open, choose, report, notify = createNotice(), settings, closeSettings = () => {}, close,
    onRecords = () => {}, onImported, seek, recordActions, annotationFrame, persistent = false, sharedDock = false }) {
    const make = (tag, className, text) => { const node = document.createElement(tag); node.className = className || ''; if (text !== undefined) node.textContent = text; return node; };
    const icon = (name, label, action) => { const b = make('button', 'fm-icon'); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label; b.innerHTML = window.EVAIcons.svg(name); b.onclick = action; return b; };
    const root = make('section', 'framilo-management'); root.id = 'management'; root.setAttribute('aria-label', '视频管理');
    const isHome = () => !root.hidden && root.dataset.player !== 'true';
    const sidebar = make('nav', 'fm-sidebar'); sidebar.setAttribute('aria-label', '视频分类');
    sidebar.hidden = true;
    const dock = make('nav', 'shell-dock fm-dock');
    dock.setAttribute('aria-label', '管理工具');
    dock.dataset.open = 'true';
    const edge = make('div', 'fm-category-edge');
    const categoryTool = icon('category', '分类', toggleCategories);
    const recordsTool = icon('records', '记录（B）', () => toggleRecords());
    dock.append(categoryTool, recordsTool, icon('settings', '设置', settings));
    let dragDrawer = false, held, pointed, suppressCategoryClick = false, categoryExit;
    const categoryOpen = () => !sidebar.hidden && !sidebar.inert;
    const categoryAnchor = () => sharedDock ? document.querySelector('.fm-shared-dock [aria-label="分类"]') : categoryTool;
    function positionCategories() {
      const anchor = categoryAnchor(), rect = anchor?.getBoundingClientRect?.(), surface = root.getBoundingClientRect?.();
      if (!rect || !surface) return;
      sidebar.style.left = rect.left + rect.width / 2 - surface.left + 'px';
      sidebar.style.bottom = surface.bottom - rect.top + 8 + 'px';
      sidebar.style.maxHeight = Math.max(38, rect.top - surface.top - 52) + 'px';
    }
    function showCategories(show) {
      if (show) {
        if (categoryOpen()) return true;
        closeSettings();
        positionCategories();
        categoryExit?.cancel();
        categoryExit = null;
        sidebar.hidden = false;
        sidebar.inert = false;
      } else {
        stopCategoryGesture();
        dragDrawer = false;
        if (categoryOpen()) {
          sidebar.inert = true;
          if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches && sidebar.animate) {
            const animation = sidebar.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 5px' }],
              { duration: 140, easing: 'ease-in', fill: 'forwards' });
            categoryExit = animation;
            animation.finished.then(() => {
              if (categoryExit !== animation) return;
              sidebar.hidden = true;
              categoryExit = null;
              animation.cancel();
            }, () => {});
          } else sidebar.hidden = true;
        }
      }
      categoryAnchor()?.setAttribute('aria-expanded', String(show));
      return true;
    }
    function toggleCategories(event) {
      closeSettings();
      if (suppressCategoryClick && event?.detail) {
        suppressCategoryClick = false;
        return;
      }
      return showCategories(!categoryOpen());
    }
    function markPointed(target) {
      if (pointed) delete pointed.dataset.pointed;
      pointed = target;
      if (pointed) pointed.dataset.pointed = 'true';
    }
    function stopCategoryGesture() {
      const gesture = held;
      held = null;
      markPointed(null);
      if (gesture?.anchor.hasPointerCapture?.(gesture.id)) gesture.anchor.releasePointerCapture(gesture.id);
    }
    function bindCategoryGesture(anchor) {
      const hit = event => document.elementFromPoint(event.clientX, event.clientY);
      const targetAt = event => {
        const node = hit(event);
        return node && [...dropTargets].find(button => button.contains(node));
      };
      anchor.onpointerdown = event => {
        suppressCategoryClick = false;
        if (held || event.button !== 0 || event.pointerType !== 'mouse') return;
        const wasOpen = categoryOpen();
        if (!showCategories(true)) return;
        held = { anchor, id: event.pointerId, wasOpen };
        anchor.setPointerCapture?.(event.pointerId);
      };
      anchor.onpointermove = event => {
        if (held?.id === event.pointerId) markPointed(targetAt(event));
      };
      anchor.onpointerup = event => {
        if (held?.id !== event.pointerId) return;
        const target = targetAt(event), { wasOpen } = held;
        const overAnchor = anchor.contains(hit(event) || null);
        stopCategoryGesture();
        suppressCategoryClick = true;
        if (target) target.click();
        else if (!overAnchor || wasOpen) showCategories(false);
      };
      anchor.onpointercancel = anchor.onlostpointercapture = event => {
        if (held?.id === event.pointerId) showCategories(false);
      };
      anchor.onkeydown = event => {
        if (event.key === 'Escape' && categoryOpen()) {
          showCategories(false);
          event.preventDefault();
        }
      };
    }
    if (!sharedDock) bindCategoryGesture(categoryTool);
    window.addEventListener?.('blur', () => { if (held) showCategories(false); });
    function revealDragDrawer() {
      if (!categoryOpen()) dragDrawer = showCategories(true);
    }
    function revealDrop(event) {
      if (!dragging || !event.dataTransfer.types.includes('application/x-framilo-media')) return;
      event.preventDefault();
      revealDragDrawer();
    }
    edge.ondragover = revealDrop;
    dock.ondragover = revealDrop;
    root.addEventListener('pointerdown', event => {
      if (categoryOpen() && !event.target.closest('.fm-sidebar,.fm-dock,.fm-shared-dock,.fm-scope,.context-wheel')) showCategories(false);
    });
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape' && categoryOpen()) {
        showCategories(false);
        categoryAnchor()?.focus();
        event.preventDefault();
      } else if (event.key === 'Escape' && pane === 'exchange' && showPane(null)) {
        event.preventDefault();
      }
    });
    window.addEventListener?.('resize', () => { if (!sidebar.hidden) positionCategories(); });
    window.addEventListener?.('keydown', event => {
      if (!isHome() || event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey ||
          document.querySelector('dialog[open]') || event.target?.closest?.('input,textarea,select,[contenteditable]')) return;
      if (event.code === 'KeyB') { event.preventDefault(); toggleRecords(); }
      if (event.code === 'KeyO') { event.preventDefault(); settings(); }
    });
    const content = make('div', 'fm-content'), body = make('div', 'fm-body'), gallery = make('div', 'fm-gallery'), records = make('aside', 'fm-records');
    records.hidden = true; records.setAttribute('aria-label', '视频记录');
    let state, view = 'all', mode = 'list', selected = null, dragging = null;
    const dropTargets = new Set();
    let playingId = null, activeRecord = null;
    let clickIntent = null, lastDouble = null, selectTimer, openingRow = null;
    function cancelClick() {
      clearTimeout(selectTimer);
      clickIntent = null;
    }
    const doubleClickMs = () => host.doubleClickDelay?.() || host.doubleClickMs || 500;
    function doubleOpen(row, event) {
      const at = event?.timeStamp ?? Date.now();
      if (lastDouble?.id === row.id && at >= lastDouble.at && at - lastDouble.at <= doubleClickMs()) return;
      lastDouble = { id: row.id, at }; cancelClick(); return activate(row);
    }
    // Opening the sidebar can move a cover beneath the pointer. Resolve the
    // second physical click by its stable position, before the new target acts.
    root.addEventListener('click', event => {
      const previous = clickIntent; cancelClick();
      if (!previous || !event.detail || event.timeStamp <= previous.at || event.timeStamp - previous.at > doubleClickMs() || Math.abs(event.clientX - previous.x) > 4 || Math.abs(event.clientY - previous.y) > 4) return;
      event.preventDefault(); event.stopImmediatePropagation(); doubleOpen(previous.row, event);
    }, true);
    let sortKey = 'name', ascending = true;
    const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
    const browse = () => { cancelClick(); mode = mode === 'list' ? 'covers' : 'list'; render(); };
    const scope = make('div', 'fm-scope');
    const scopeButton = make('button', 'fm-nav', '全部视频');
    scopeButton.type = 'button';
    scopeButton.onclick = () => showCategories(sidebar.hidden);
    const viewButton = icon('records', '切换浏览模式', browse);
    scope.append(scopeButton, viewButton);
    const sharedHeader = sharedDock && document.querySelector('.fm-shared-header');
    const header = sharedHeader || make('header', 'fm-top shell-header');
    if (sharedHeader) {
      content.classList.add('fm-below-caption');
    } else {
      const windows = make('div', 'shell-windows');
      windows.append(icon('minimize', '最小化', () => host.windowAction('minimize')),
        icon('fullscreen', '全屏 / 退出全屏（F11）', () => host.windowAction('fullscreen')), icon('close', '关闭', close));
      for (const button of windows.children) button.className = 'shell-icon';
      header.append(windows);
      content.append(header);
    }
    header.classList.add('fm-standalone-header');
    const logoSlot = make('div', 'fm-title-logo');
    logoSlot.setAttribute('aria-label', 'Framilo');
    logoSlot.innerHTML = '<svg viewBox="0 0 128 128" aria-hidden="true"><path fill="#f5f7f8" d="M24 112V49C24 27 40 14 63 14H108V34H65C51 34 44 41 44 53V58H93V78H44V112Z"/><path fill="#9ebfd8" d="M65 14H108V34H65Z"/></svg>';
    header.prepend(logoSlot, scope);
    body.append(gallery, records);
    content.append(body);
    root.append(content, edge, sidebar);
    if (!sharedDock) root.append(dock);
    document.body.append(root);
    function nav(symbol, label, target) {
      const button = icon(symbol, label, () => {
        cancelClick();
        if (target === 'delete') {
          const row = state.media.find(row => row.id === selected);
          if (row) confirmRemoval(row);
          else notify('请先选择视频，或将视频拖到此处');
          return;
        }
        showCategories(false);
        view = target;
        selectRow(null);
        gallery.scrollTop = 0;
        render();
      });
      button.dataset.active = String(view === target);
      button.setAttribute('aria-pressed', button.dataset.active);
      dropTargets.add(button);
      button.ondragover = event => { if (event.dataTransfer.types.includes('application/x-framilo-media')) { event.preventDefault(); button.dataset.drop = 'true'; } };
      button.ondragleave = () => { delete button.dataset.drop; };
      button.ondrop = async event => {
        const id = event.dataTransfer.getData('application/x-framilo-media');
        if (!id || dragging?.mediaId !== id || dragging.applied) return;
        event.preventDefault();
        delete button.dataset.drop;
        dragging.applied = true;
        const patch = target === 'favorites' ? { favorite: true } : target === 'all' ? { favorite: false, categoryId: null } : { categoryId: target };
        const previous = state.media.find(row => row.id === id);
        if (dragDrawer) showCategories(false);
        if (target === 'delete') { if (previous) confirmRemoval(previous); return; }
        try {
          await host.organize(id, patch);
          notify(target === 'favorites' ? '已收藏' : target !== 'all' ? `已移入${label}` : previous?.favorite ? '已取消收藏' : '已移出分类');
          await refresh();
        } catch (e) { report(e); }
      };
      return button;
    }
    function confirmRemoval(row) {
      const revision = state.revision;
      const dialog = make('dialog', 'fm-dialog fm-remove-video');
      const message = host.proxyAction ? (row.managedByEagle||row.eagleSource?
        '移除本机记录、圈画及独占缓存和代理？保留 Eagle 原片和文字标注。':
        '移除本机视频记录、标注及独占缓存和代理？原片会保留。') : row.managedByEagle || row.eagleSource ? '该视频由 Eagle 管理，是否仅删除视频圈画记录？确认后将从 Framilo 列表移除，Eagle 原片和文字标注会保留。' : '是否删除该视频记录，原文件不会被删除。';
      dialog.setAttribute('aria-label', message);
      const cancel = make('button', '', '取消'), confirm = make('button', '', '确认删除');
      cancel.onclick = () => dialog.close();
      confirm.onclick = async () => {
        if (confirm.disabled) return;
        confirm.disabled = true;
        try {
          if (await host.removeVideo(row.id, revision, row.removalToken) && selected === row.id) selectRow(null);
          report(null); dialog.close();
          await refresh();
        } catch (error) { dialog.close(); report(error); await refresh(); }
      };
      const actions = make('div', 'fm-dialog-actions');
      actions.append(cancel, confirm);
      dialog.append(make('strong', '', row.name), make('p', '', message), actions);
      document.body.append(dialog);
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
      dialog.showModal();
      cancel.focus();
    }
    function draggable(node, mediaId) {
      node.draggable = true;
      node.ondragstart = event => {
        dragging = { mediaId, applied: false };
        event.dataTransfer.clearData();
        event.dataTransfer.setData('application/x-framilo-media', mediaId);
        event.dataTransfer.effectAllowed = 'move';
        node.dataset.dragging = 'true';
        revealDragDrawer();
      };
      node.ondragend = () => {
        dragging = null;
        delete node.dataset.dragging;
        for (const target of dropTargets) delete target.dataset.drop;
        if (dragDrawer) showCategories(false);
        if (state && isHome()) renderGallery(visibleRows());
      };
    }
    const cards = new Map(), recordCards = new Map();
    const recordList = make('div', 'fm-record-list');
    const exchangeBody = make('section', 'fm-exchange');
    const exchange = window.FramiloExchange?.create({ host, mount: exchangeBody, onImported });
    const exchangeTitle = make('span', '', '标注导入与导出');
    exchangeTitle.hidden = true;
    const recordHeader = make('div', 'fm-records-head');
    const closePanel = icon('close', '关闭记录', () => showPane(null));
    recordHeader.append(exchangeTitle, closePanel);
    recordList.hidden = exchangeBody.hidden = true;
    records.append(recordHeader, recordList, exchangeBody);
    if (persistent) {
      const grip = make('div', 'shell-record-grip fm-record-grip');
      grip.tabIndex = 0;
      grip.setAttribute('role', 'separator');
      grip.setAttribute('aria-label', '调整记录栏宽度');
      grip.setAttribute('aria-orientation', 'vertical');
      const resize = value => {
        const width = Math.round(Math.max(180, Math.min(560, window.innerWidth - 240, value)));
        document.documentElement.style.setProperty('--record-width', width + 'px');
        grip.setAttribute('aria-valuenow', String(width));
      };
      let pointer;
      grip.onpointerdown = event => {
        if (event.button !== 0) return;
        pointer = event.pointerId;
        grip.setPointerCapture(pointer);
        root.dataset.resizingRecords = 'true';
        event.preventDefault();
      };
      grip.onpointermove = event => { if (event.pointerId === pointer) resize(window.innerWidth - event.clientX); };
      grip.onlostpointercapture = () => { pointer = undefined; delete root.dataset.resizingRecords; };
      grip.onkeydown = event => {
        const change = event.key === 'ArrowLeft' ? 16 : event.key === 'ArrowRight' ? -16 : 0;
        if (!change) return;
        resize(records.clientWidth + change);
        event.preventDefault();
        event.stopPropagation();
      };
      records.append(grip);
    }
    let recordSource = null, recordsKey = null, overlaySequence = 0, pane = null, paneAnimation;
    function currentVideo() {
      const id = (isHome() ? selected : openingRow?.id || playingId || selected) || state?.lastOpened;
      return state?.media.find(row => row.id === id);
    }
    function showPane(next) {
      if (pane === next) return true;
      if (pane === 'records' && recordList.querySelector?.('.fm-record-delete .shell-delete-confirm:not([hidden])')) return false;
      if (pane === 'exchange' && !exchange.close()) return false;
      const wasOpen = pane !== null;
      pane = next;
      recordList.hidden = pane !== 'records';
      exchangeBody.hidden = pane !== 'exchange';
      const isExchange = pane === 'exchange';
      records.setAttribute('aria-label', isExchange ? '标注导入与导出' : '视频记录');
      const closeLabel = isExchange ? '关闭标注导入与导出' : '关闭记录';
      closePanel.setAttribute('aria-label', closeLabel);
      closePanel.title = closeLabel;
      exchangeTitle.hidden = !isExchange;
      if (isExchange) {
        exchange.setCurrent(currentVideo());
      }
      setRecordVisibility(pane !== null);
      paneAnimation?.cancel();
      if (pane && (wasOpen || isExchange) && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        paneAnimation = (isExchange ? exchangeBody : recordList).animate?.(
          [{ opacity: 0, transform: 'translateX(6px)' }, { opacity: 1, transform: 'translateX(0)' }],
          { duration: 160, easing: 'ease-out' });
      }
      return true;
    }
    function selectRow(row, reveal = true) {
      selected = row?.id || null;
      for (const [id, card] of cards) card.setAttribute('aria-pressed', String(id === selected));
      if (pane === 'exchange') { exchange.setCurrent(currentVideo()); return; }
      if (row) {
        closeSettings();
      }
      // Gallery covers survive text-only revisions. Resolve their selection
      // against the latest library snapshot before rendering the record cards.
      if (reveal) showRecords(state?.media.find(item => item.id === selected));
    }
    function toggleRecords() {
      closeSettings();
      const media = currentVideo();
      if (pane === 'records' || !media) showPane(null);
      else if (showPane('records')) selectRow(media);
    }
    function markRecord(id) {
      activeRecord = id;
      for (const entry of recordCards.values()) entry.button.setAttribute('aria-pressed', String(entry.notes.some(note => note.id === id)));
    }
    function setRecordVisibility(visible) {
      const changed = records.hidden === visible;
      const before = changed && isHome() && mode === 'covers' ? captureCards() : null;
      records.hidden = !visible;
      root.dataset.records = body.dataset.records = String(visible);
      const tool = sharedDock ? document.querySelector('.fm-shared-dock [aria-label^="记录"]') : recordsTool;
      tool?.setAttribute('aria-expanded', String(visible));
      onRecords(visible);
      if (before && state) {
        renderGallery(visibleRows());
        animateCards(before);
      }
    }
    function showRecords(row) {
      if (!row) {
        showPane(null);
        return;
      }
      showPane('records');
      if (recordSource !== row.id) {
        recordSource = row.id;
        activeRecord = null;
        recordsKey = null;
        for (const entry of recordCards.values()) unobserve(entry.preview);
        recordCards.clear();
        recordList.scrollTop = 0;
      }
      const notes = row.records.filter(note => !note.deleted && (!note.drawingId || note.text.trim() || note.objects?.length))
        .sort((a, b) => a.frame.time - b.frame.time || a.frame.ordinal - b.frame.ordinal);
      const knownFrames = new Map(notes.filter(note => Number.isSafeInteger(note.frame.ordinal)).map(note => [note.frame.time, note.frame.ordinal]));
      const groups = new Map();
      for (const note of notes) {
        const ordinal = note.frame.ordinal ?? knownFrames.get(note.frame.time) ?? annotationFrame?.(row.id, note.frame.time);
        const frameKey = Number.isSafeInteger(ordinal) ? 'frame:' + ordinal : 'time:' + note.frame.time;
        if (!groups.has(frameKey)) groups.set(frameKey, { ordinal, notes: [] });
        groups.get(frameKey).notes.push(note);
      }
      const key = JSON.stringify([row.sha256, row.filePath, row.missing, [...groups].map(([frame, group]) => [frame, group.notes.map(note => [note.id, note.revision])])]);
      if (key === recordsKey) return;
      recordsKey = key;
      const scroll = recordList.scrollTop;
      if (row.missing) {
        for (const entry of recordCards.values()) unobserve(entry.preview);
        recordCards.clear();
        recordList.replaceChildren();
        const explanation = make('p','fm-source-notice','找不到原视频，标注仍在。');
        const relink = make('button', 'fm-record', '定位原片');
        const results = make('div', 'fm-source-results');
        const chooseFile = (label, index) => {
          const button = make('button', 'fm-record', label);
          button.onclick = async () => {
            button.disabled = true;
            try { if (await host.relink(row.id, index)) await refresh(); }
            catch (e) { report(e); }
            finally { button.disabled = false; }
          };
          return button;
        };
        relink.onclick = async () => {
          if (relink.disabled) return;
          relink.disabled = true;
          results.replaceChildren(make('p', 'fm-source-notice', '正在查找原片…'));
          try {
            const result = await host.locateMedia(row.id);
            results.replaceChildren();
            if (result.status === 'linked') await refresh();
            else if (result.status === 'choose') results.append(
              make('p', 'fm-source-notice', '找到多个相同的视频，请选择一个位置。'),
              ...result.files.map((file, index) => chooseFile(file, index)));
            else if (result.status !== 'cancelled') {
              results.append(make('p', 'fm-source-notice', result.status === 'limited'
                ? '目录较大，请缩小范围或直接选择文件。' : '在此目录找不到原片。'), chooseFile('选择视频文件'));
            }
          }
          catch (e) { results.replaceChildren(); report(e); }
          finally { relink.disabled = false; }
        };
        recordList.append(explanation, relink, results);
        const clear = make('button', 'fm-record', '清除本机标注');
        clear.onclick = () => {
          const confirmation = make('dialog', 'fm-dialog'), message = make('p', '', '清除“' + row.name + '”的文字和圈画记录？源视频不受影响。');
          const actions = make('div', 'fm-dialog-actions'), no = make('button', '', '取消'), yes = make('button', '', '确认清除');
          no.onclick = () => confirmation.close();
          yes.onclick = async () => { yes.disabled = true; try { await host.clearMissingRecords(row.id, state.revision); confirmation.close(); selected = null; await refresh(); } catch (e) { report(e); } finally { yes.disabled = false; } };
          actions.append(no, yes); confirmation.append(message, actions); document.body.append(confirmation); confirmation.addEventListener('close', () => confirmation.remove(), { once: true }); confirmation.showModal();
        }; recordList.append(clear);
        recordList.scrollTop = scroll;
        return;
      }
      const live = new Set();
      const nodes = [...groups].map(([frameKey, { ordinal, notes: frameNotes }], index) => {
        const note = frameNotes[0];
        const targetNote = Number.isSafeInteger(ordinal) && note.frame.ordinal !== ordinal
          ? { ...note, frame: { ...note.frame, ordinal } } : note;
        live.add(frameKey);
        const imageKey = previewKey(row, note);
        let entry = recordCards.get(frameKey);
        if (!entry || entry.imageKey !== imageKey) {
          if (entry) unobserve(entry.preview);
          const preview = make('img', 'fm-record-preview');
          preview.alt = '';
          entry = { ...window.EVAGraphite.createRecordCard(make, preview), preview, imageKey };
          recordCards.set(frameKey, entry);
          const status = make('div', 'fm-preview-status'), message = make('span');
          const retry = make('button', 'fm-preview-retry', '重新加载缩略图');
          retry.type = 'button';
          status.append(message, retry);
          entry.picture.append(status);
          image(preview, row, note, false, () => paintOverlay(entry), index < 4, { status, message, retry });
        }
        entry.notes = frameNotes;
        entry.card.dataset.media = row.id;
        entry.card.dataset.record = note.id;
        const frameLabel = Number.isSafeInteger(ordinal) ? `第${ordinal + 1}帧` : note.frame.time.toFixed(3) + ' 秒';
        const objects = frameNotes.flatMap(value => value.objects || []);
        const drawingText = objects.find(object => object.kind === 'text')?.text.split('\n')[0].trim();
        entry.label.textContent = frameNotes.map(value => value.text.trim()).filter(Boolean).join('\n') || drawingText || frameLabel;
        const itemKey = JSON.stringify(frameNotes.map(value => [value.id, value.revision]));
        if (entry.itemKey !== itemKey) {
          entry.itemKey = itemKey;
          if (recordActions) entry.actions.replaceChildren(...frameNotes.flatMap(value => {
            const label = frameNotes.length > 1 ? '：' + (value.text.trim() || frameLabel) : '';
            const action = (kind, event) => recordActions(kind, row.id, value.id, entry.deleteMount, event?.currentTarget,
              !value.text && value.objects?.length ? { id: value.drawingId, ordinal, time: value.frame.time } : null);
            return [icon('note', '编辑这条标注' + label, () => action('edit')),
              icon('close', '删除这条标注' + label, event => action('delete', event))];
          }));
          entry.objects = objects;
          paintOverlay(entry);
        }
        entry.button.setAttribute('aria-label', entry.label.textContent);
        entry.button.setAttribute('aria-pressed', String(frameNotes.some(value => value.id === activeRecord)));
        entry.button.onclick = () => {
          markRecord(note.id);
          if (!isHome() && playingId === row.id) seek?.(row.id, targetNote);
        };
        entry.button.ondblclick = () => {
          markRecord(note.id);
          if (isHome() || playingId !== row.id) activate(row, targetNote);
        };
        entry.button.onkeydown = event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            markRecord(note.id);
            if (!isHome() && playingId === row.id) seek?.(row.id, targetNote);
            else activate(row, targetNote);
          }
        };
        return entry.card;
      });
      for (const [id, entry] of recordCards) {
        if (live.has(id)) continue;
        unobserve(entry.preview);
        recordCards.delete(id);
      }
      if (!nodes.length) nodes.push(make('p', 'fm-record-empty', '暂无标注'));
      recordList.replaceChildren(...nodes);
      recordList.scrollTop = scroll;
    }
    function paintOverlay(entry) {
      entry.overlay?.remove();
      const { naturalWidth: width, naturalHeight: height } = entry.preview;
      if (!entry.objects?.length || !width || !height || !window.EVAGraphite) return;
      entry.overlay = window.EVAGraphite.createRecordOverlay(document, entry.objects, width, height, 'local-still-' + (++overlaySequence) + '-');
      entry.picture.append(entry.overlay);
    }
    async function activate(row, note = null) {
      cancelClick();
      const intent = { id: row.id };
      openingRow = intent;
      selectRow(row, !!note || pane === 'records');
      if (note) markRecord(note.id);
      try {
        const result = await open(row.id, note?.frame.time ?? 0, note?.frame.ordinal);
        if (openingRow === intent && result?.status === 'ready') playingId = row.id;
        if (openingRow === intent && result?.status === 'missing') {
          await refresh();
          if (openingRow === intent) selectRow(state.media.find(item => item.id === row.id));
        }
        return result;
      } finally {
        if (openingRow === intent) openingRow = null;
      }
    }
    const previewKey = (row, note) => JSON.stringify([row.id, row.sha256, row.filePath, !!row.missing, note?.frame.ordinal ?? note?.frame.time ?? 0]);
    const awaiting = new WeakMap();
    const visibleImages = [new Map(), new Map()];
    let ongoingImages = 0;
    function loadVisibleImages() {
      // A fast scroll can expose hundreds of cards before an earlier still finishes.
      // Keep only intersecting work and give the open records panel priority.
      while (ongoingImages < 6) {
        const target = visibleImages[1].entries().next().value || (isHome() && visibleImages[0].entries().next().value);
        if (!target) return;
        const [node, task] = target;
        visibleImages[0].delete(node);
        visibleImages[1].delete(node);
        if (!node.isConnected || !awaiting.has(node)) continue;
        ongoingImages++;
        task().finally(() => { ongoingImages--; loadVisibleImages(); });
      }
    }
    const observers = [gallery, recordList].map((viewport, index) =>
      typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
        for (const entry of entries) {
          const task = awaiting.get(entry.target);
          if (entry.isIntersecting && task) visibleImages[index].set(entry.target, task);
          else visibleImages[index].delete(entry.target);
        }
        loadVisibleImages();
      }, { root: viewport, rootMargin: '100px 0px' }) : null);
    function unobserve(node) {
      if (!node) return;
      for (const observer of observers) observer?.unobserve(node);
      for (const images of visibleImages) images.delete(node);
      awaiting.delete(node);
    }
    function image(node, row, record, measure = false, loaded, eager = false, feedback) {
      if (!host.preview) return;
      const observer = observers[measure ? 0 : 1];
      let busy = false;
      function setState(state, reason = '') {
        node.dataset.previewState = state;
        const failed = state === 'failed', ready = state === 'ready';
        if (feedback) {
          feedback.status.hidden = ready;
          feedback.message.textContent = failed ? '缩略图暂不可用' : '正在加载缩略图…';
          feedback.status.title = failed ? reason : '';
          feedback.retry.hidden = !failed;
        } else {
          node.alt = ready ? '' : failed ? '缩略图加载失败 · 点击重试' : '缩略图加载中';
          node.tabIndex = failed ? 0 : -1;
        }
      }
      async function load(regenerate = false) {
        if (busy) return;
        busy = true;
        observer?.unobserve(node);
        awaiting.delete(node);
        setState('loading');
        let failure;
        try {
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const value = await host.preview(row.id, record?.id || null, regenerate);
              if (!value) throw Error('没有返回图片。');
              if (window.Image) {
                const probe = new window.Image();
                probe.src = value;
                try { await probe.decode(); } catch (error) { regenerate = true; throw error; }
              }
              node.onload = () => {
                loaded?.();
              };
              node.src = value;
              setState('ready');
              return;
            } catch (error) {
              failure = error;
              if (attempt === 0 && node.isConnected) await new Promise(resolve => setTimeout(resolve, 250));
              else break;
            }
          }
          setState('failed', failure?.message);
        } finally { busy = false; }
      }
      function retry(event) {
        if (node.dataset.previewState !== 'failed' || event.type === 'keydown' && event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        load(true);
      }
      if (feedback) {
        setState('queued');
        feedback.retry.onclick = retry;
      } else {
        node.addEventListener('click', retry);
        node.addEventListener('keydown', retry);
      }
      if (!observer) { load(); return; }
      awaiting.set(node, load);
      observer.observe(node);
      if (eager) {
        visibleImages[measure ? 0 : 1].set(node, load);
        setTimeout(loadVisibleImages, 0);
      }
    }
    const cardAnimations = new Map();
    function captureCards() {
      const result = new Map();
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return result;
      for (const card of gallery.querySelectorAll?.('.fm-card,.fm-note') || []) {
        const rect = card.getBoundingClientRect();
        if (rect.bottom >= 0 && rect.top <= window.innerHeight + 100) result.set(card, rect);
      }
      return result;
    }
    function animateCards(before) {
      for (const animation of cardAnimations.values()) animation.cancel();
      cardAnimations.clear();
      const changes = [];
      for (const [card, previous] of before) {
        if (!card.isConnected) continue;
        const actual = card.getBoundingClientRect();
        if (!actual.width || !actual.height) continue;
        const x = previous.left - actual.left, y = previous.top - actual.top;
        const sx = previous.width / actual.width, sy = previous.height / actual.height;
        if (Math.abs(x) + Math.abs(y) > .5 || Math.abs(sx - 1) + Math.abs(sy - 1) > .005) changes.push({ card, x, y, sx, sy });
      }
      for (const { card, x, y, sx, sy } of changes) {
        const animation = card.animate([{ transformOrigin: 'top left', transform: `translate(${x}px,${y}px) scale(${sx},${sy})` },
          { transformOrigin: 'top left', transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.7,.2,1)' });
        cardAnimations.set(card, animation);
        animation.finished.catch(() => {}).finally(() => { if (cardAnimations.get(card) === animation) cardAnimations.delete(card); });
      }
    }
    function visibleRows() {
      return state.media.filter(row => view === 'all' || (view === 'favorites' ? row.favorite : !row.favorite && row.categoryId === view));
    }
    let galleryKey = null;
    function renderGallery(rows) {
      if (dragging) return;
      const key = JSON.stringify([view, mode, sortKey, ascending, rows.map(row =>
        [row.id, row.name, row.sha256, row.filePath, row.missing, row.duration, row.bytes, row.lastViewedAt, liveCount(row),row.proxy?.phase,row.proxy?.enabled,row.proxy?.token])]);
      if (key === galleryKey) return;
      galleryKey = key;
      const scroll = gallery.scrollTop;
      const fragment = make('div', 'fm-gallery-content');
      populateGallery(fragment, rows);
      gallery.replaceChildren(fragment);
      gallery.scrollTop = scroll;
      pruneCards(cards);
    }
    function pruneCards(entries) {
      if (entries.size <= 160) return;
      for (const [key, card] of entries) {
        if (card.isConnected) continue;
        unobserve(card.querySelector('img'));
        entries.delete(key);
        if (entries.size <= 160) break;
      }
    }
    function render() {
      if (!state) return;
      wheel?.update();
      if (!sidebar.children.length) sidebar.append(nav('all-videos', '全部视频', 'all'),
        nav('favorite', '收藏', 'favorites'), nav('delete-video', '删除视频记录', 'delete'));
      ['all', 'favorites'].forEach((target, index) => {
        const button = sidebar.children[index];
        button.dataset.active = String(view === target);
        button.setAttribute('aria-pressed', button.dataset.active);
      });
      scopeButton.textContent = view === 'all' ? '全部视频' : '收藏';
      viewButton.title = mode === 'list' ? '封面浏览' : '列表浏览';
      viewButton.setAttribute('aria-label', viewButton.title);
      if (pane === 'records') showRecords(state.media.find(row => row.id === selected));
      else if (pane === 'exchange') exchange.setCurrent(currentVideo());
      if (isHome()) renderGallery(visibleRows());
    }
    const columns = [['name','名称'], ['count','标注数量'], ['duration','时长'], ['lastViewedAt','上次浏览时间'], ['bytes','大小']];
    const liveCount = row => row.records.filter(note => !note.deleted).length;
    const valueOf = (row, key) => key === 'count' ? liveCount(row) : row[key];
    function compareRows(a, b) {
      const x = valueOf(a, sortKey), y = valueOf(b, sortKey);
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      return (ascending ? 1 : -1) * (sortKey === 'name' ? collator.compare(x, y) : x - y);
    }
    function cells(row) {
      const seconds = Math.floor(row.duration || 0);
      const duration = (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : '') +
        String(Math.floor(seconds / 60) % 60).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
      const unit = row.bytes >= 2 ** 30 ? 3 : row.bytes >= 2 ** 20 ? 2 : row.bytes >= 1024 ? 1 : 0;
      return [row.name, liveCount(row), row.duration == null ? '—' : duration,
        row.lastViewedAt == null ? '—' : new Date(row.lastViewedAt).toLocaleString('zh-CN', {hour12:false}),
        row.bytes == null ? '—' : (row.bytes / 1024 ** unit).toFixed(unit ? 1 : 0) + ' ' + ['B','KiB','MiB','GiB'][unit]];
    }
    function coverGrid(gallery, rows) {
      if (!rows.length) return;
      const list = mode === 'list';
      const grid = make('div', list ? 'fm-video-list' : 'fm-covers'); gallery.append(grid);
      if (list) {
        const head = make('div', 'fm-list-head');
        head.append(make('span', '', '封面'));
        for (const [key, label] of columns) {
          const button = make('button', '', label);
          const nextAscending = key === sortKey ? !ascending : key === 'name';
          button.dataset.tooltip = '按' + label + (nextAscending ? '升序排列' : '降序排列');
          button.dataset.direction = key === sortKey ? (ascending ? 'ascending' : 'descending') : '';
          button.setAttribute('aria-label', label + (key === sortKey ? (ascending ? '，当前升序' : '，当前降序') : '，排序'));
          button.onclick = () => {
            ascending = key === sortKey ? !ascending : key === 'name';
            sortKey = key;
            render();
            gallery.parentElement?.querySelectorAll('.fm-list-head button')[columns.findIndex(item => item[0] === key)]?.focus();
          };
          head.append(button);
        }
        grid.append(head);
        rows = rows.slice().sort(compareRows);
      }
      for (const [index, row] of rows.entries()) {
        const key = previewKey(row,null);
        let card = cards.get(row.id);
        if (!card || card.dataset.previewKey !== key) {
          if (card) unobserve(card.querySelector('img'));
          card = make('button','fm-card');
          const preview = row.missing
            ? make('div','fm-cover-image fm-source-unavailable','找不到原视频')
            : make('img','fm-cover-image');
          if (!row.missing) preview.alt = '';
          card.dataset.media = row.id;
          card.dataset.previewKey = key;
          card.append(preview);
          draggable(card,row.id);
          cards.set(row.id,card);
          if (!row.missing) image(preview,row,null,true,null,index < 6);
        }
        card.className = list ? 'fm-card fm-list-row' : 'fm-card';
        const labels = list ? cells(row) : [row.name];
        card.replaceChildren(card.children[0], ...labels.map(value => make('span', '', String(value))));
        if(row.proxy?.phase==='ready'){
          const badge=make('i','fm-proxy-badge');
          badge.dataset.enabled=String(!!row.proxy.enabled);
          badge.innerHTML=window.EVAIcons.svg(row.proxy.enabled?'proxy':'proxyOff');
          badge.setAttribute('aria-hidden','true');card.append(badge);
        }
        card.setAttribute('aria-label',row.name+(row.proxy?.phase==='ready'?(row.proxy.enabled?'，已有代理，已开启':'，已有代理，已关闭'):''));
        card.setAttribute('aria-pressed',String(selected === row.id));
        card.onclick = event => {
          if (event.detail > 1) return;
          cancelClick();
          if (event.detail && Number.isFinite(event.clientX) && Number.isFinite(event.timeStamp)) clickIntent = { row, x:event.clientX, y:event.clientY, at:event.timeStamp };
          if (!pane && event.detail) {
            selectRow(row, false);
            selectTimer = setTimeout(() => {
              const current = state?.media.find(item => item.id === row.id);
              if (isHome() && !pane && selected === row.id && current) selectRow(current);
            }, doubleClickMs());
          } else selectRow(row);
        };
        card.ondblclick = event => doubleOpen(row,event);
        card.onkeydown = event => {
          if(host.proxyAction&&event.altKey&&['ArrowUp','ArrowRight'].includes(event.key)){
            event.preventDefault();if(event.repeat)return;
            if(event.key==='ArrowUp')confirmProxy(row,card);else togglePreview(row);return;
          }
          if (event.key === 'Enter') { event.preventDefault(); activate(row); } };
        grid.append(card);
      }
    }
    function populateGallery(gallery, rows) {
      if (!rows.length) {
        const empty = make('div', 'fm-empty'); const button = make('button', '', view === 'all' ? '打开视频' : '暂无视频'); button.disabled = view !== 'all'; button.onclick = choose; empty.append(button); gallery.append(empty); return;
      }
      coverGrid(gallery, rows);
    }
    let refreshVersion = 0;
    async function refresh(checkAvailability = false) {
      const version = ++refreshVersion;
      const next = await (checkAvailability || !host.library ? host.refreshLibrary() : host.library());
      if (version !== refreshVersion) return;
      state = next;
      render();
    }

    let wheelTile, wheelInGallery;
    const targetForWheel = () => {
      const row = wheelTile?.isConnected && state?.media.find(media => media.id === wheelTile.dataset.media);
      return row ? { row, note: row.records.find(note => note.id === wheelTile.dataset.record) } : null;
    };
    const proxyCommands={none:['generate','生成代理'],waiting:['cancel','取消排队'],running:['stop','停止生成'],ready:['delete','删除代理']};
    async function runProxy(row,command){
      try{await host.proxyAction(row.id,command,row.proxy.token);report(null);}
      catch(error){report(error);}
      await refresh();
    }
    function togglePreview(row){
      if(row.proxy?.phase==='ready'&&!row.missing)runProxy(row,'toggle').catch(report);
    }
    function confirmProxy(row,card){
      if(!row.proxy || row.missing&&row.proxy.phase==='none'||!card?.isConnected)return;
      const [command,label]=proxyCommands[row.proxy.phase];
      const dialog=make('dialog','fm-proxy-ask'),box=(card.querySelector('.fm-cover-image')||card).getBoundingClientRect();
      const width=Math.max(158,box.width),height=Math.max(84,box.height);
      Object.assign(dialog.style,{left:Math.max(0,Math.min(window.innerWidth-width,box.left))+'px',top:Math.max(0,Math.min(window.innerHeight-height,box.top))+'px',width:width+'px',height:height+'px'});
      const prompt=label+'？';dialog.setAttribute('aria-label',row.name+' · '+prompt);
      const actions=make('div',''),no=make('button','','取消'),yes=make('button','','确认');
      actions.append(no,yes);dialog.append(make('strong','',prompt),actions);
      no.onclick=()=>dialog.close();yes.onclick=()=>{yes.disabled=true;dialog.close();runProxy(row,command).catch(report);};
      const close=()=>dialog.close();window.addEventListener('resize',close);
      dialog.onclose=()=>{window.removeEventListener('resize',close);dialog.remove();};
      document.body.append(dialog);dialog.showModal();no.focus();
    }
    const wheel = window.EVAContextWheel?.createContextWheel({
      document, window, screen: root, allowButtons: true, menuId: 'managementWheel',
      getContext: event => {
        if (event) {
          wheelTile = event.target.closest('.fm-card,.fm-note');
          wheelInGallery = gallery.contains(event.target);
        }
        const row = targetForWheel()?.row;
        const recordsHere = pane === 'records' && row?.id === recordSource;
        return { enabled: isHome() && (!!row || wheelInGallery && !wheelTile), epoch: view + ':' + mode, mode: 'library',
          items: [...(host.proxyAction&&!wheelTile?.dataset.record?[
            {id:'proxy',label:proxyCommands[row?.proxy?.phase||'none'][1],disabled:!row||row.missing&&row.proxy?.phase==='none'},
            {id:'proxyToggle',label:row?.proxy?.enabled?'关闭代理':'开启代理',selected:!!row?.proxy?.enabled,disabled:!row||row.missing||row.proxy?.phase!=='ready'}
          ]:[{ id: 'open', label: '打开', disabled: !row }, { id: 'favorite', label: row?.favorite ? '取消收藏' : '收藏', selected: !!row?.favorite, disabled: !row }]),
            { id: 'records', label: recordsHere ? '关闭记录' : '查看记录', selected: recordsHere, disabled: !row },
            { id: 'browse', label: mode === 'list' ? '封面浏览' : '列表浏览' }] };
      },
      command(id) {
        const target = targetForWheel();
        if (id === 'browse') { browse(); return; }
        if (!target) return;
        if(id==='proxy')confirmProxy(target.row,wheelTile);
        if(id==='proxyToggle')togglePreview(target.row);
        if (id === 'open') activate(target.row, target.note);
        if (id === 'records') {
          if (pane === 'records' && recordSource === target.row.id) showPane(null);
          else if (showPane('records')) { selectRow(target.row); if (target.note) markRecord(target.note.id); }
        }
        if (id === 'favorite') Promise.resolve(host.organize(target.row.id, { favorite: !target.row.favorite })).then(() => refresh()).catch(report);
      }
    });
    return {
      root, refresh, toggleRecords, revealDrop, toggleCategories, bindCategoryGesture,
      prepareSettings() {
        return true;
      },
      showExchange() {
        if (!exchange) return;
        closeSettings();
        showCategories(false);
        if (showPane('exchange')) exchangeBody.querySelector?.('button')?.focus();
      },
      showImported() { view = 'all'; mode = 'covers'; selected = null; return refresh(); },
      async show() {
        root.hidden = false;
        delete root.dataset.player;
        if (!state) {
          await refresh(true);
        }
        else {
          const current = state.media.find(row => row.id === playingId);
          if (current?.transient) view = 'all';
          render();
        }
        loadVisibleImages();
      },
      hide() {
        cancelClick();
        showCategories(false);
        wheel?.reset();
        if (persistent) root.dataset.player = 'true';
        else root.hidden = true;
        if (!openingRow && pane === 'records' && playingId && selected !== playingId)
          selectRow(state?.media.find(row => row.id === playingId));
      },
      syncPlayer(id) {
        if (!id || openingRow && openingRow.id !== id) return;
        playingId = id;
        if (pane === 'exchange') exchange.setCurrent(currentVideo());
        else if (pane === 'records' && !isHome() && selected !== id) selectRow(state?.media.find(row => row.id === id));
      }
    };
  }
  window.FramiloManagement = { create, createNotice };
})();

;
(function () {
  'use strict';
  function create({ host, report, onApplied = () => {}, exchange = () => {} }) {
    const make = (tag, className, text) => { const n = document.createElement(tag); n.className = className || ''; if (text !== undefined) n.textContent = text; return n; };
    const dialog = make('dialog', 'fm-dialog fm-settings'), tabs = make('nav', 'fm-settings-tabs'), body = make('div', 'fm-settings-body'), actions = make('div', 'fm-dialog-actions');
    dialog.setAttribute('aria-label', '设置');
    const exit = make('button', 'fm-icon fm-close-settings'); exit.setAttribute('aria-label', '关闭设置'); exit.innerHTML = window.EVAIcons.svg('close');
    const apply = make('button', '', '应用'), discard = make('button', '', '放弃修改'); discard.hidden = true; actions.append(discard, apply); dialog.append(exit, tabs, body, actions); document.body.append(dialog);
    let selected = 'storage', draft, baseline, paths, baselinePaths, busy = false;
    function dirty() { return JSON.stringify(draft) !== JSON.stringify(baseline) || JSON.stringify(paths) !== JSON.stringify(baselinePaths); }
    function leave() { if (busy) return; if (dirty()) { discard.hidden = false; report('设置尚未应用，可点击应用或放弃修改。'); } else dialog.close(); }
    exit.onclick = leave; dialog.addEventListener('cancel', event => { event.preventDefault(); leave(); });
    discard.onclick = () => { report(null); dialog.close(); };
    function select(label, key, options) {
      const row = make('div', 'fm-settings-options'), title = make('div', 'fm-settings-label', label), choices = make('div', 'fm-setting-choices');
      choices.setAttribute('role', 'group'); choices.setAttribute('aria-label', label);
      const buttons = [];
      for (const [value, text] of options) { const option = make('button', 'shell-setting-choice', text); option.type = 'button';
        option.setAttribute('aria-pressed', String(String(draft[key]) === String(value)));
        option.onclick = () => { draft[key] = typeof baseline[key] === 'number' ? Number(value) : value; for (const [button, item] of buttons) button.setAttribute('aria-pressed', String(String(item) === String(value))); };
        buttons.push([option, value]); choices.append(option);
      }
      row.append(title, choices); body.append(row);
    }
    function checkbox(label, key, fixed = false) { const row = make('label', 'fm-settings-row', label), input = make('input'); input.type = 'checkbox'; input.checked = draft[key]; input.disabled = fixed; input.dataset.fixed = String(fixed); input.onchange = () => { draft[key] = input.checked; }; row.append(input); body.append(row); }
    const tabButtons = new Map();
    for (const [id, label] of [['playback', '播放与显示'], ['annotations', '标注'], ['storage', '存储'], ['advanced', '高级']]) {
      const button = make('button', '', label); button.type = 'button'; button.onclick = () => { selected = id; render(); }; tabs.append(button); tabButtons.set(id, button);
    }
    function render() {
      body.replaceChildren();
      for (const [id, button] of tabButtons) button.setAttribute('aria-selected', String(selected === id));
      if (selected === 'storage') for (const [key, label] of [['dataRoot', '标注数据'], ['cacheRoot', '媒体缓存']]) {
        body.append(make('div', '', label)); const button = make('button', 'fm-path', paths[key]); button.setAttribute('aria-label', label + '保存路径');
        button.onclick = async () => { try { const value = await host.chooseDirectory(); if (value) { paths[key] = value; render(); } } catch (e) { report(e); } }; body.append(button);
      }
      if (selected === 'playback') {
        select('画质', 'previewQuality', ['720p', '1080p', '1440p', '2160p'].map(x => [x, x])); checkbox('提前解压', 'forwardPredecode', true);
      }
      if (selected === 'annotations') {
        checkbox('显示圈画', 'drawingsVisible'); checkbox('显示圈画工具条', 'drawingToolbar');
        select('标注淡入淡出', 'drawingFadeSeconds', [0, .05, .1, .15, .2, .25, .3, .5, .75, 1].map(x => [x, x + ' 秒']));
        const packages = make('button', 'fm-exchange-entry', '标注导入与导出'); packages.onclick = () => { if (dirty()) { report('请先应用设置或放弃修改。'); return; } exchange(); }; body.append(packages);
      }
      if (selected === 'advanced') {
        select('滚轮灵敏度', 'wheelFrames', [1, 2, 5, 10].map(x => [x, x + ' 帧']));
        select('倍速步长', 'rateStep', [.1, .2, .25, .5].map(x => [x, x + '×'])); checkbox('GPU 加速', 'gpuAcceleration');
        select('视频缓存内存上限', 'ramMiB', [512, 1024, 2048, 3072, 4096, 5120, 6144, 7168, 8192, 9216, 10240].filter(n => n * 1024 ** 2 <= host.player.snapshot().memorySettings.totalRamBytes).map(x => [x, x === 512 ? '512 MB' : x / 1024 + ' GB']));
        const clear = make('button', 'fm-exchange-entry', '清除其他视频缓存'); clear.onclick = async () => { try { const result = await host.player.clearOtherCaches(); if (result.status !== 'cleared') throw Error('缓存清理未完成，请在视频就绪后重试。'); report(null); clear.textContent = '其他视频缓存已清理'; } catch (e) { report(e); } }; body.append(clear);
      }
    }
    apply.onclick = async () => {
      if (busy) return; busy = true;
      const submitted = { ...draft }, submittedPaths = { ...paths };
      const controls = [...dialog.querySelectorAll('button,input,select')]; controls.forEach(control => { control.disabled = true; });
      try { const result = await host.applySettings(submitted, submittedPaths); if (result.status !== 'applied' && result.status !== 'ready') throw Error('设置未完成，请检查当前视频状态。'); baseline = submitted; baselinePaths = submittedPaths; discard.hidden = true; report(null); await onApplied(); }
      catch (e) { report(e); } finally { busy = false; controls.forEach(control => { control.disabled = control.dataset.fixed === 'true'; }); }
    };
    return { show() {
      const state = host.player.snapshot();
      baseline = { ramMiB: state.memorySettings.ramMiB, previewQuality: state.previewQuality, forwardPredecode: state.forwardPredecode,
        gpuAcceleration: state.gpuAcceleration, wheelFrames: state.interactionSettings.wheelFrames, rateStep: state.interactionSettings.rateStep, drawingFadeSeconds: state.interactionSettings.drawingFadeSeconds,
        drawingToolbar: state.interactionSettings.drawingToolbar, drawingsVisible: state.drawings?.visible !== false };
      draft = { ...baseline }; baselinePaths = host.paths(); paths = { ...baselinePaths }; discard.hidden = true; render(); dialog.showModal();
    } };
  }
  window.FramiloSettings = { create };
})();

// Standalone transport controls. Keep the timeline hit area independent of the popovers.
window.FramiloTransport = function createTransport(host, report) {
  const pane = document.querySelector('.player-pane');
  const make = (tag, name, text) => {
    const node = document.createElement(tag);
    node.className = name;
    if (text) node.textContent = text;
    return node;
  };
  const icon = path => '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>';
  const speaker = 'M3 9h4l5-4v14l-5-4H3z ';
  const audible = icon(speaker+'M16 8q4 4 0 8M19 5q7 7 0 14');
  const silent = icon(speaker+'M16 9l6 6m0-6-6 6');
  let active, options={...host.playbackPreferences()}, pending;
  function dismiss(restore) {
    if (!active) return;
    const {panel, button} = active;
    panel.hidden = true; button.setAttribute('aria-expanded','false');
    active = null; delete pane.dataset.adjusting;
    if (restore) button.focus({preventScroll:true});
  }
  function corner(side, title, glyph) {
    const area = make('div','fm-corner fm-'+side), button = make('button','fm-corner-trigger'), panel = make('div','fm-adjust');
    panel.id = 'fm-adjust-'+side; panel.hidden = true;
    panel.setAttribute('role','group');panel.setAttribute('aria-label',title);
    button.setAttribute('aria-controls',panel.id);button.setAttribute('aria-expanded','false');
    button.setAttribute('aria-label',title);button.innerHTML = glyph;
    button.onclick = () => {
      const closing = active?.area === area;
      dismiss(false); if (closing) return;
      active = {area,button,panel}; panel.hidden = false;
      pane.dataset.adjusting = side; button.setAttribute('aria-expanded','true');
    };
    area.addEventListener('keydown', e => {
      if (e.key === 'Escape') { dismiss(true); e.preventDefault(); }
      if (['Escape',' ','Enter','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) e.stopPropagation();
    });
    area.addEventListener('focusout', e => { if (active?.area === area && e.relatedTarget && !area.contains(e.relatedTarget)) dismiss(false); });
    area.append(button,panel);pane.append(area);
    return {area,button,panel};
  }
  const volume = corner('volume','音量',audible);
  const speed = corner('speed','倍速',icon('M3 18a10 10 0 1 1 18 0H3z M12 14l5-6M6 12h1m5-7v1'));
  const slider = make('input',''), mute = make('button','fm-mute');
  slider.type='range'; slider.min='0';slider.max='100';slider.step='1';
  slider.setAttribute('aria-label','播放音量');slider.setAttribute('aria-orientation','vertical');
  volume.panel.append(mute,slider);
  function reflect() {
    const {volume:value,muted} = options;
    slider.value=String(Math.round(value*100)); slider.style.setProperty('--volume',slider.value+'%');
    mute.type='button';mute.textContent=muted?'已静音':slider.value+'%';
    mute.title=muted?'取消静音，恢复至 '+slider.value+'%':'静音';
    mute.setAttribute('aria-label',muted?'取消静音':'静音'); mute.setAttribute('aria-pressed',String(muted));
    volume.button.innerHTML=muted||!value?silent:audible;
  }
  function commit() {
    clearTimeout(pending);
    try { options={...host.configurePlayback({volume:options.volume, muted:options.muted})}; }
    catch (error) { options={...host.playbackPreferences()};report(error); }
    reflect();
  }
  slider.oninput=()=>{
    options.volume=Number(slider.value)/100;
    if (options.volume>0) options.muted=false;
    host.previewVolume(options.volume,options.muted); reflect();
    clearTimeout(pending); pending=setTimeout(commit,160);
  };
  slider.onchange=commit;
  mute.onclick=()=>{ options.muted=!options.muted;commit(); };
  reflect();
  const rates=[2,1.5,1.25,1,.75,.5,.25].map(rate=>{
    const item=make('button','',rate+'×');
    item.onclick=async()=>{try { await host.player.setPlaybackRate(rate);dismiss(true); } catch(error){ report(error); }};
    speed.panel.append(item);return {item,rate};
  });
  document.addEventListener('pointerdown',e=>{ if (active && !active.area.contains(e.target)) dismiss(false); },true);
  window.addEventListener('blur',()=>dismiss(false));
  let lastRate,visible;
  return { dismiss, update(state) {
    const next=['paused','playing','seeking'].includes(state.state)&&!state.drawings?.draft&&!state.comments?.draft;
    if (visible!==next) { visible=next;volume.area.hidden=speed.area.hidden=!visible;if(!visible)dismiss(false); }
    const rate=state.playback?.transport?.rate||1;
    if (lastRate!==rate) {
      lastRate=rate; speed.button.setAttribute('aria-label','倍速 '+rate+'×');
      for(const row of rates)row.item.setAttribute('aria-pressed',String(row.rate===rate));
    }
  }};
};
window.FramiloConfirm = (title,message,accept,checkLabel) => new Promise(resolve=>{
  const dialog=document.createElement('dialog');
  dialog.className='fm-dialog';dialog.setAttribute('aria-label',title);
  function add(parent,tag,text){const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;}
  add(dialog,'strong',title);add(dialog,'p',message);
  let check;
  if(checkLabel){
    const label=add(dialog,'label',checkLabel);
    check=document.createElement('input');check.type='checkbox';check.style.width='auto';label.prepend(check);
  }
  const actions=add(dialog,'div','');actions.className='fm-dialog-actions';
  const no=add(actions,'button','取消'),yes=add(actions,'button',accept);
  no.onclick=()=>dialog.close();yes.onclick=()=>dialog.close('yes');
  dialog.onclose=()=>{resolve(dialog.returnValue==='yes'?{checked:!!check?.checked}:null);dialog.remove();};
  document.body.append(dialog);dialog.showModal();no.focus();
});

;
(function (root) {
  'use strict';
  function createFlow({ host, onChange = () => {}, onImported = () => {} }) {
    let state = { phase: 'home' }, version = 0;
    const set = value => { state = value; onChange({ ...state }); };
    const busy = () => ['checking', 'importing', 'exporting'].includes(state.phase);
    return {
      state: () => ({ ...state }),
      cancel() { if (['importing', 'exporting'].includes(state.phase)) return false; version++; host.cancelImport(); set({ phase: 'home' }); return true; },
      async choose() {
        if (busy()) return; const attempt = ++version; set({ phase: 'checking' });
        try {
          const result = await host.chooseImport();
          if (attempt !== version) { host.cancelImport(); return; }
          set(result ? { phase: 'confirm', result } : { phase: 'home' });
        } catch (e) { if (attempt === version) set({ phase: 'error', message: e.message }); }
      },
      async confirm() {
        if (state.phase !== 'confirm') return; const token = state.result.token; set({ phase: 'importing' });
        try { const result = await host.confirmImport(token); set({ phase: 'imported', result }); await onImported(); }
        catch (e) { set({ phase: 'error', message: e.message }); }
      },
      async export(id) {
        if (busy()) return; set({ phase: 'exporting' });
        try { const result = await host.exportAnnotations(id); set(result.status === 'cancelled' ? { phase: 'home' } : { phase: 'exported', result }); }
        catch (e) { set({ phase: 'error', message: e.message }); }
      }
    };
  }
  function create({ host, mount, onImported }) {
    let current;
    const element = (tag, text, cls) => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
    const flow = createFlow({ host, onImported, onChange: render });
    function render(state) {
      const { phase, result: r } = state;
      const actions = element('div', '', 'fm-exchange-actions');
      const button = (label, action) => { const b = element('button', label); b.type = 'button'; b.onclick = action; actions.append(b); return b; };
      if (phase === 'home') {
        button('导入标注包', () => flow.choose());
        const all = button('导出全部标注', () => flow.export());
        const single = button('导出当前视频标注', () => flow.export(current.id));
        single.disabled = !current?.canExport;
        const detail = element('p', current?.name || '先选择要导出的视频', 'fm-exchange-video');
        if (current && !current.canExport) detail.textContent += ' · 暂无标注';
        detail.title = current?.name || '';
        const privacy = element('p', '标注包包含原片路径，可能显示用户名和文件夹名。分享前请检查。', 'fm-exchange-help');
        privacy.id = 'fm-export-privacy';
        for (const b of [all, single]) b.setAttribute('aria-describedby', privacy.id);
        mount.replaceChildren(privacy, actions, detail);
        return;
      }
      const labels = {
        checking: ['检查标注包', '正在核对文件内容…', '读取期间不修改当前标注。'],
        confirm: ['确认导入', r && `${r.media} 个视频 · 新增 ${r.added} 条 · 恢复 ${r.restored ?? 0} 条 · 跳过 ${r.skipped} 条 · 冲突 ${r.conflicts} 条`, '确认后检查原片路径，恢复已删除标注，冲突标注保留为单独记录。'],
        importing: ['导入标注包', '正在核对原片并保存标注…', ''],
        imported: ['导入完成', r && `已关联 ${r.linked ?? 0} 个 · 待定位 ${r.missing ?? 0} 个`, r && `新增 ${r.added} 条 · 恢复 ${r.restored ?? 0} 条 · 跳过 ${r.skipped} 条 · 保留冲突 ${r.conflicts} 条`],
        exporting: ['导出标注包', '正在保存并核对…', '请稍候。'],
        exported: ['导出完成', r && `${r.media} 个视频的标注已保存并核对。`, r?.name],
        error: ['操作未完成', state.message, '请保留现有文件，核对后重试。'] };
      const [title, message, help] = labels[phase];
      const status = element('div', '', 'fm-exchange-status');
      status.setAttribute('role', 'status');
      status.append(element('h3', title), element('p', message, 'fm-exchange-message'));
      if (help) status.append(element('p', help, 'fm-exchange-help'));
      mount.replaceChildren(status, actions);
      if (phase === 'confirm') { button('取消', flow.cancel); button('确认导入', () => flow.confirm()).className = 'fm-exchange-primary'; }
      else if (phase === 'checking') button('取消', flow.cancel);
      else if (!['importing', 'exporting'].includes(phase)) button(phase === 'error' ? '返回' : '完成', flow.cancel);
    }
    render(flow.state());
    return {
      close: flow.cancel,
      setCurrent(row) {
        const next = row && { id: row.id, name: row.name, canExport: row.records.some(note => !note.deleted) };
        if (current?.id === next?.id && current?.name === next?.name && current?.canExport === next?.canExport) return;
        current = next;
        if (flow.state().phase === 'home') render(flow.state());
      }
    };
  }
  if (typeof module !== 'undefined') module.exports = { createFlow };
  if (root) root.FramiloExchange = { create, createFlow };
})(typeof window === 'undefined' ? null : window);

;
(function (root) {
  'use strict';
  function create() {
    const make = (tag, text) => {
      const node = document.createElement(tag);
      node.textContent = text;
      return node;
    };
    const dialog = document.createElement('dialog');
    dialog.className = 'fm-duplicate';
    dialog.setAttribute('aria-label', '已有同名视频');
    const paths = document.createElement('dl');
    const actions = document.createElement('footer');
    const dismiss = make('button', '取消'), accept = make('button', '作为另一视频打开');
    dismiss.type = accept.type = 'button';
    dismiss.autofocus = true;
    actions.append(dismiss, accept);
    dialog.append(make('h2', '已有同名视频'), paths, actions);
    document.body.append(dialog);
    let answer;
    function finish(result) {
      if (!answer) return;
      const reply = answer;
      answer = null;
      dialog.close();
      reply(result);
    }
    dismiss.onclick = () => finish(false);
    accept.onclick = () => finish(true);
    dialog.onkeydown = dialog.onkeyup = event => event.stopPropagation();
    dialog.oncancel = event => { event.preventDefault(); finish(false); };
    dialog.onclick = event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) finish(false);
    };
    function show({ existing, incoming }) {
      finish(false);
      paths.replaceChildren(make('dt', '已有视频'), ...existing.map(file => make('dd', file)),
        make('dt', '本次拖入'), make('dd', incoming));
      return new Promise(resolve => {
        answer = resolve;
        dialog.showModal();
        dismiss.focus();
      });
    }
    return { show, cancel: () => finish(false) };
  }
  root.FramiloSameName = { create };
})(window);

;
(function (root, factory) { const api = factory(); if (typeof module === 'object') module.exports = api; if (typeof window === 'object') window.FramiloOpenFlow = api; })(this, function () {
  'use strict';
  function canLeavePlayer(state) { return !state?.comments?.draft && !state?.drawings?.draft; }
  function create({ showPlayer, restoreHome, report, progress, canLeave = () => true,
    draftBlocked = () => report(Error('请先保存或取消当前标注。')) }) {
    let serial = 0, active = false;
    return { update(value) { if (active && value) progress(value); }, async open(request) {
      if (!canLeave()) { draftBlocked(); return { status: 'cancelled' }; }
      const version = ++serial; active = true; report(null); showPlayer(); progress({ message: '正在打开视频…' });
      try {
        const result = await request(); if (version !== serial) return result;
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
  return { create, canLeavePlayer, proxyDeadline, createPreviewSelection };
});

;
// All-intra, silent 24 fps excerpts. One integer timeline for demonstration and practice.
(function(root) {
  'use strict';
  const clips = {
    charge: {title:'Charge', count:46, cover:24, height:604},
    impact: {title:'Wing It!', count:80, cover:14, height:810},
    helmet: {title:'Wing It!', count:48, cover:25, height:810},
    spring: {title:'Spring', count:76, cover:31, height:604}
  };
  const clamp = (n,lo,hi)=>Math.min(hi,Math.max(lo,n));
  const fps=24;
  function advance(frame, elapsed, speed, range, repeat) {
    const target=frame+Math.floor(elapsed*fps*speed/1000);
    const [lo,hi]=range;
    return target<=hi ? target : repeat ? lo+(target-lo)%(hi-lo+1) : hi;
  }
  const api={clips,clamp,fps,advance};
  if(typeof module==='object')module.exports=api;
  else root.FramiloPlayer=api;
})(globalThis);

;
window.showcaseRecords={"charge":[[5,"人物轮廓从烟雾中显现"],[24,"右侧电弧分成两道",[{"kind":"ellipse","id":"arc","color":"#ffd54f","width":0.008,"a":{"x":0.78,"y":0.27},"b":{"x":0.99,"y":0.68}},{"kind":"arrow","id":"pointer","color":"#ffd54f","width":0.008,"a":{"x":0.7,"y":0.82},"b":{"x":0.795,"y":0.65}}]],[40,"人物冲出烟雾"]],"impact":[[6,"屋顶刚破开，光从左上方照进来"],[10,"机头触地，尘土向两边散开",[{"kind":"ellipse","id":"impact","color":"#ffd54f","width":0.006,"a":{"x":0.34,"y":0.72},"b":{"x":0.68,"y":0.94}}]],[65,"尘土落下，机身重新露出来"]],"helmet":[[5,"弯腰蓄力，双脚分开"],[16,"身体伸直，头盔还没弹起"],[32,"头盔弹起，向门口翻滚",[{"kind":"ellipse","id":"helmet","color":"#ffd54f","width":0.006,"a":{"x":0.65,"y":0.36},"b":{"x":0.86,"y":0.76}}]]],"spring":[[8,"雾气遮住了人物"],[31,"亮光沿着雾气向外扩散",[{"kind":"ellipse","id":"light","color":"#ffd54f","width":0.007,"a":{"x":0.51,"y":0.31},"b":{"x":0.64,"y":0.59}}]],[62,"人物走出雾气，轮廓变清晰"]]};
window.showcaseThumbs={"charge-5":"data:image/webp;base64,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","charge-24":"data:image/webp;base64,UklGRogZAABXRUJQVlA4IHwZAACQiQCdASpeAZMAPlEijkUjoiEUGSXsOAUEsoN8DZbwFPPLg4784Q33gRCW4t0MDqyN6jtPPl3kGcqXLfeATVkH3a2J+oB0DPF+0mahfSo9JX9sTLJdOcnYCH80Va5hN107y1Mc3DDPQ6cwx/hS/LrgjYLXLo9SmfNLTwewN7h2iUO1P/ZG1WTyOxWGUV4J6kNjcOqAYAyzavwul/7JuIgaQ+LGdrpj3V5deWb5VsplyvBfqHzI2yWJcIJYv/RvOMwDHNERnX4qGFqCGo22eh16SGicdWW6oSdBP88G7vs0H/cvTFUbDGWFwivpIMUQe0Yj+doUDUloArK3LmON/pmyF6DlCE9sfn9pXTgbzETVOcfDmZHH0+k57romeGc6tayhjvWwPBqSCAuQw5O40JW3qAiGyc6OxDiRcaxqBemftSPPVF4+/driNgndPrUfJ+S+WEELHFxR+LnXT3NvfeRx6ngiy5up2UQ++Ev+uIq3a6LVeeTBMOjOxTK+/LRt4A71qV8xsivCVdstexk5vR5zTq7C7q6Kr24THSxDr2SYdRVyoeFEJj8vXvaLxpX9OyPNS9fA+JLMbqh3mMIrBdc7KWrqD5UXBf3MWTyJ7upGwtVgtGfbEelR0I2YMnBTRwdcIbJFbIp+eQIphsmGrCbpHoa1e6gw7XcLElX40ud/8uIsAA5D/mq4cOGcjokckuXFXefe1QcBBk3g+brwZr3eOFFHbGMMN871mWdH4scfdZQttBC2abJYavblfJUWB8XdzytwZI+s//2bS/6zXa1fbrXVXMAlnteR2hOnRTpg7S3GN03Edx7EHNQxAk2rXvd9QAVvfOEIMOOyMNbtaLHYEfjBW+tigK9YcAlW3BPTIX3wEjLZe2MB3a/huN6Swu+DUt+LV9hI2FkPZ2Oe7XzvC/fMe9bwaSLKIE1jRXbYi6BCS7u2CoycxKMm3rOCPspQPKHJLTM2z48HWd1bAaUpZqsnVMgP7svoQgdZ4+sw4QJ2G7BsORTPP3KYapvl8FwDiuH1LKXsH+ZdzPTQQSclr0obke0qiOp4T2pj/5BlsJIZ+6oZBAFaXg3fICwf09YaZqeQZpEu5KHMp8DD3+iSl+VymRaOQsxW85E4H/rVje2XsnUHeKoWuAREt+Y86m43XBm2bsyTwemeLtXpWPI3NuJBVJgO+1vNtCWafGWq6EO8ESmuo7r9lN9yFeqWFmZKOh0eAcEThGq10gFKvfxUtYOTQ2g4uwbIsdirZzZpbmsjkW7lzQDctyz109hyCvrtUIAi+OwlCgfdz1azmzUwk/Wf+rYBRF2cbLfVL7qXXe3kn4ZINSiZvtQQOfILoH6jK/w+vhY2I56kEFgP2f8d9r+T21JGcCkSn5ZuktmONs//S3Tr1k5rLgkrqVnBmAEdbBrKHCKKn/VQlOkXL90lQNvOOQ8WFoYD+ss7bFapmf8rG+NJDe3DLigy9wb/+Y53tVbcoAD+/HJh6+XliAGm6ciR0pcaZsDh+zmtTHYdbanTcqNka/lCxlu4VYaw/uYDKYjVYMQgWDpNbYHHCR9J3ZookAvMikHXdxqhdKsZnnNyVZZm+E3QVM53Yd5/kdIN9aCArtc+AyHgcMTMuzUhXfonx0MRVosdQlAj/T6wlyKjoMUj6/ptQOU8asjqPUUw8cue2AWzOuryyO3XLPP3b1Vp3VSQ4PhJv17YwSLCUzGC/i5Negg+JmUhfpkeSnFrGFZYTsb7pKNBB150BBlLa5/zYZ2fBzi5p6QApfdPucIymjeFrvvOckXjP9pONXBNBIzPVIPYQxR95UwY9yk4NF1F2jNwiR5GtFjgEcSApHMYLF0yS2zK3MJDbCfwOUsfq+SbUPe76vyaT6uIIfK0kZe07OTxVvNhBrZ1wI87WKNsuMlK/wzJfxu0YgQrNSwfcsR9YQDdWldw8u3xku33SGi6OEKrq4wdoyT74wMRzaGBpMYL2wXdBZ99SQISFeQj4bUBJT5541/e9Mt5wNwgTDjTNZ8R2A6ATQUFajEqW/1aZ8A38+U3z7MS94FNGziiaIB4665YViyhg38fht1WwfWV7IF2+OPkojk/Z2MgS6jzrylb/51/9a9g9kxKJzcFY76+MjYG8scCUbYYKBO68C1JtoW7Fet181zQi6VzAIzIidOAj8HIsfh0LELhYlpSWWqw+9qVvKXoDhoYAQBzdHJPAk4q8gU00UlaKiFPhYu3FlOf36f0igQuAvbc6IlPyOaftzdbPradtfu+96EIpjd8kR/deLOWGBIK7fMPIddcQArtbo2GEE36qVzUbVRYsVxjvIHLUHryBPhzmWRCCmGTCf1U6vhY05TbcGyGuSJdEz1B+RKgYtOeQKoo7cy1aJcAF0cYZyu9EJa45Jt+AvOq440bMdC9CeCAD6X5I+gI86obhIyFBI2J3uH6VELURuPxKx4uj77JwW0FDiMa8Q76gzTAxmCWJ2cIeFFys/wEKpJGLSG+j+2TJJ7Z5e+UxSCV0+4gNH0mYzWf7PEsBt8yR6YHCIJ5+qfXK8HqykFUuv8jilwXpogViPvUG5B7WoO6axi9a2JufiMQPgpUv+XZc7Oybt5FN08QM1kWBl3Cfy7SnIhZE2k7oM4tmNcZnla4KQgri2yP9LjtCdPw9pXf+XXnrS7d45Ul21qoUdtHoOPgEtERHAqDY/TEItuuzsnmqnIOuW6rZl/Vfw7y5sdOkg+F+uxpMA5fp1zTk7QfiMRpAIOl18xbGmiBWGfVbVMBuLuKyHI2Zv03OJN0AE4i2RFqWew0LRuuHJGp6fjZUjsU5knfVztS9kyTOJbW+htlVvmtM4yM24dSvo5kVwRlEgQaDQp8HiNAggwILiGO2pZH0xW13HQdOPNi4kf0h3lSpcgjBOJOMB3+EYeAV1BPcTNwdKMgNdG1MnHwG0z5goi3nMRRol4eu8TlXDc7vCfu/7+HAD872vm8ud6oTjbC5Hcim1UlEl+CJlie+orIBiOW+vkD5Q1O8P9V2IJtjnvITX+HGx/E++io5fyZE3j0RleS042/hFOsJwMB2oRtYEQ1Rf5W9m7hh44STbvzoM53CJEuLq1jFICqBTKDnAVMuMRW32v09uW6XQzUZlcXeIKAemgWtSAYkAAEFNQUtuiYB2F3EdqbQlctIiauahQWkCsTm2A4mb/NqWoY5mRWt+21dROl76xN0aaaGo8dzLiW30M3qY/qsJYRQTp6zxOR+tOQ+803b0N3UPCvExfWQv5astKiNrriyu13um/t347RdV74llP4i9t2Ikw4jr3Gbv1sut3yfIB4UFfqvhP+Iotwmq/tzDWgFGbhEDA+Wpga9SU2SvdcHUvpq05H5ISiMTaBv6hRAXrteHOxYciPzGWCSfqXmSOFJOYhWxqSwsFFMhjpn3QjokHkKm9KCnC1dKgTyQ2U1LmEHU60wx+YnWATKiVKCyhH+szsXyoXp/CEdfPjzVkoXAQeWLTcKk2DFP0imSiJb0VMNkF7XjbrgIlQ6f47n4jYD/E3Ldb6CrJxV4PeIuyqG26Dtvv3x6BmyvfzeACTe+hDqygpY2YMhcPj2dfZ7SuALe+63CM7j1nXr7c/zL8lzoRxKB839sF+/Pbe6RPyRVvr+K/bIkdYBLmaCxDQ3ts5LyyecYJasM3iIKaGzzTmoxcjjUQeFKXmAIwZK7p6lMzwLADbsGwW9IvwnDCx+nemcUxDtU+g9gqbSAy7v/bFLsgO1AxFP+YIzV0QP4jQ1K+wpZsTST9wLmt5yGSx2Ea3sr/2lwbjZKDYfSw/nNEKyqnvMJhN8FccvLARAQy/pHtJe+A9snQToCbAUwI9fIHyZ5FuEqBhoUz1JKwApq5tWvUaMZya2jw+ZguPjxmESvMQzelhyA/Uje2GCSUQzAVOeQm90bcf4nKw7d8aqjd5QHmCsm+mXFfWCYPPouNk3GNSppcXrxqYsoxdfyT/ZHPUrMuzphRbw/CK4oWNG7RiH5KRS0CiMlUkzaxCy9rVUEgw7uts2KZJNAZzYmrddk99TUURP+gj0Jg9aOzjAL6R+x+Xpqeevg3IpAB2Yjo2JNEVuI1yzqDbZ+eEUTQjfaZefBbaTiaSQlgLugwwy9qtuQJMUFCcz4ItZZlNjIApaiZiqpCgzRNp4SLEIQzjkkfIxOT9sXTP4XgMzTSlkwNsTA1lrjAtH1T5B2dMzG6UUyai4xXdCJTwnzsFS79HYi09FAugr2o4veFmcbLmUtKAEq8QVbAGHdanoG5aiEYEzvWm2mGjqP1MqyN6eAto1lG38bA7U3Lkzk/2I58bEGzGxJthWGqtini3S5kglbawD71v1Q/BQ2tYYM4qi349ByyzxwDsB/m91uso4AX0rG0NBUcXsWOZIZimSIGq5ZVKVdyXdeWgXgKXf8uaxtokQHmf6KV2UjZWJ9xtAews/08PbX02HGyU19A6BntBEFCTLgwwWSoq6pnPBYTyj0nHQCz/LH/B3Q+8fC5TI2LyyiWyTrieFaxYu7+XdM/BHNryVsFSXYCgo8Tcd6QcbT1to1Bjdcb/6X41dSVsOldW+3j/tibJj0ifE8i82Lq8QXlewv9C1GnI0PnQujfb7wN5njobYE3pXq/XjqcEXNeurWBe6sFtY2mZTFc5u2Rrnn8bGa7EDj6wrTlW+mYuZ7wioSae1OE8GnOe6NmT8Em5ZG+n/2RdeTaSdNu6GubVGEM97ubAyB3czOrcaN0huYdzlbgt+ShD+XyVf+7q7VtXvmHT9auGVltSshUwCp/kR60fmpdpZUV3sqVJOyip4vEMJ+rjBTVOUOTTfoVifwEloIfLlizw0UxBZ+2THq3HFBccJksuRlbAh9+oIbRHMBi6UqY1L6jkWZgt8kW0+aTBs1FDXcYIxrSyyKJJz6n31JT7cuLwBPmNyam/vMPTr+KjwGc/dncYBy2k251fmAUFCNLG8pBoy1SnNYZ2sXjLowdXy1HJ5lr812Hn/CA9V1P2PZXf6FGcS7iRvYg0p1i4DVwPu5ZTG+hccC7+QDtgwIf6f45tDEQoHf8zxPSgZIYRJFpk4gfRjHwEwab76034DFPY9y6pbxvNsn5niZbEy7qIN8XGRYz0FBk1/m0c5M8zICxBPAvsRurcT5dCU4Kf1ENDHcr0nLHOtsKniQxIucooKA5OoEtudySwpA5RVlo4RwgtXSJt/7r7A64V2h0B3vaXosQYx5JFhMUR7GsACHOeeAg/HKr5nIRHlHEi2RzDQhdqPg2mKT6Q0qvfM51LGMuYbmEX0F8Zj+z8kvf8/hH33LKPj/8U7juf5HfMGvBV1OzW54jAYxQS2V1PHHd5CGB6+DukSMrt9vF/DHXb8X54agsFshI4jNWMtucSXq3OfNzJd4DxN1krzbpRrnkVDfqENosk5erJpJ//gvlPAj1kCuOXVzf7QBZD7Qd/+VaWEi6MYCBqu/PfSsuwReZJYJpd4IXR9DabHAb4o3+QwbUKEA8uFVoy26n2siXUGQ9skGVhvCNX3wdtMohu2uLB8pYptlMaUssJELBqLUj6i9+DB005jZOG5rzzM069c6n2FpWvdsbe+IN7eH/07Rge6yxapMmECWgotQ4b4pQzqzrrcHtYorQgYxJln8vpJa9GH0MLUmxx02yXFBZM6Q1DA6JTcwsgJ5aRgNXkuDB2l7z0EaFG2lfgqN7n6IckAiAf365Kv8HikwI6snPDN+76NnBIPOafS96vtrG0MOr5meXuROiL8w6S6tMYDKitvGgQRaoPtj38DXd5Jx+HKh7QqFy+udERHU/M8pV3HGhS/JoLVqJUg1l5eZeffo6UQvfcWM03capcWGwIt/PRICVOD80pk2Y9oequWyvboersD3234z/s6h3SHFntrCylwJsjWsNeyUwNxJFb8ub/zdHPwpZ9aaiRhQWSn/jG4JZcI399nOSVT9VLw1TPo2RVLlsiqyNrxdMQt42E880HUVHTq6ltlpqgrhLouGoxd6AfFpvSwzDhgMh0dpVLkwqG3ZN1XwGIPCXwmx4t/lPL5T0cq6k5dpxtBzouqjnLmW3/Gh4RrxWQHEwZtRYvteXHmaOqBQp5oa9m5jk/77nXuozw8Zb5Z9vlgW/Rt4pgUHLgoHB41HXERvHF7fg/M2uCTW1NWfXJMzXDWfKn+41wDzqA243RL0nP4+7U97I+gA8Q3O9xmuA0tRZoE4IIfzhBdLa+CFBpymaePJTcjJQIHHlwkr51/S/Sppovw2QbEu+4UjUXD6ILgZ6mKueZe/8yrd7Oci2EcmhoZQNv67/ANAGE6Gjo5jKfYRLuC4DseY2DWmtB7G4YtF2eJhMW0hU8cf5MLIlPBsMNb2ZsqVx2lNot5aCobhzM+HlKKffcwTBBNvt+lBiRaKhM6DszALPW86mNXIwXIe7tSCG3ojjrBmQVGlTwUNRW0Vw6I1cumddKjQ/gv9UoXYsZK7XQyuMcvtHK5ryHy1Quj8SScr3nXME1l9vMjEOC4P00Cmg/Hc+JwTbG5JXqzOwNiqF9C6/6hH952Kggk28KeDGs/RNT0hfKMmSFYHGDsvADIvSMyVnenQ0W/WoSB1WfNiNbnyuCNPsf9GBcSpsOanwBHwwO+YyarH39Gw+yVZDTEr5aZcmnhJa9OeR0jzvQ1yuqjEv45j8pHBv6qd49GtKJnowjokhSX5M/lONC9lPBFZSXhutsFVk92JH3anIIKHpVouNiCQXqDbViPv70isjRTYEChQGdQdZecxCnAI+ITUS7mG1IkSu9H900mOYdgQZM/ozS4yq1nD3piWWd7KOq86Fz57+1YPyP5GHCEAvwftmGriywxuJvrQ03KO//juc2NC/zBbwVQ/r3xskB4Gpp0rGcLgKQ9wWYGXK/tDW4Wa4OHx7QKNcX54c2z9aqT/tixW7+5fekS3d+AfYY4JO6PI4CrfhdqSB+7ppCE9YoGO8sD5KygKDmSiCzMqFFWzqNHjqapb8kjp/8NgY8dMIbSyH7aOznJdBAl4anCgmm08I4m5/x3XfqaHZgYIJDOo4nCd0LX63IgAGj2PMTIQp2AjXt3Pm0ParEpp5Xnw6PBf9IkfkyG+L3pFVwZPrR4yue5vn8tj71fbDNvwT+psOrFyT8jP7G9ORfjjBqDPQSQsbowwaFrhQqTBGIujk4TpmG0VYu764xnrvcJC9QfRbe0mdJQQr1xLxBOQH/ZkfIZgCr74jHCHMVHQ8u62ZHkT4od/ev4r3pt+Ai6PfiV0Q/qbOzpUy3J15ltp1oZpP7UAeNdPK6NFzgnNHQvTgQhbHoaDII+y1WObGRMEGS7yewL0V7VTiBJUfZNzHpIPibnanfxA/lFlS9HUhgzijGB4zrW/2Q25qFjpgYJU3tFn3vqvPrjoNIgYFBYM2aOUn6uKi5TAyRIbMJJja/geazCmiBPXOnYasYxji5b4B/Qs2e23K/SWgeu40tCsQOwALLOpfOoKu6CcJEfFjHnsAYgQqSd3OikKT3SG1ufgGO+kx7l12uhUMuIwfeZHM5HC8zl7w5FJaHLgrtogP4nqXy7yFDCO5Rxc2k+vINCRV5R7/qvmznmSTmKC369H/PJYHsZEJqj4/vPHkPliEIGjEq6FcxhpKhwLvpGdUsZwJrE4dLQ3uMccLOqw4trqcQ4IpAGctMtfubKsHJRmAB/uBFcIRgQ8oH1AqHjxilMdIi/EE0piisr4W4LBg64pXWjotP/vfnMZ+gLgu+MMAxoL5Abkcy4XAvlSS5DwR5Dlqt2I2k05XQFiiHC3qC/hZMobLYk5hekMRlmortxIcN5GC12+3TUNH1He9fTvb4KKP+14rmAEitw5Sjmx0wQ1UnuH1FvTwAVtIblAkGhgpkAawgOb8fv7CMsxSapAfme02P6TOCwQdpC2/jKN/XKWgL8Y9D/qZELexwxy1B7QPerIU2qKL0/n62DLvqxcDV/TKL8uM9ohXLaivJ3CjZa3zsmB73UcuDpH7BQn5M/0uEcT0AM5jFW7wU4yK1Z95ycHQmz4/nxIdCI1UKXW3atPoLtGqxh49jrs/ekk+n1Ky4eHthp1jGdW9k705x+bDd6tfhEQCPtoQXfpzkp+YNZDxfBijia7cvGQUrz4tmrWgRrI4QaW8bRwt7l4JmaC2/xsHnA72rtb2yVu4JX4jvJzwcH70D+l23LTdjFfJKMO/Pq8Vm/Xv5s2335oJ749sRQzFslQ+d/dGHV82fQxVd1YD/4JybAA+j70x9vwFziWU1ERM7Ip9W/fOyfOSN9TI6gstq1BvJ2m/0ELNzFbU2hPOooWSdMx9PO7bXFGZPM5OxcfA4W/MPLom+ij1r9yNIBoJNltmWtLTshLJOwrpWj/HPgcopN3liy2tFlxnO1Iq6lKrDCJVwHxglUCoEAOvRjRwNfaMxC2yFY6BQqO7S1hZrZtho+fcNEzExg8JWhbZBXPwnzgnhIhfNEkmu/EyjC5Wz49rrDpzsryAjXQ9EauTku5eSKVBqdWUrA5rhTZX1qKjFQWDlDLiHrLJZRm19vOv91sADxjO9YNq8A88w6q1cV5efniN7Nh4c8f6qL8CD9hV6/J9nosBJVpvyM+gBJofpQZqXJ1AFalmduoapi1vxdalZLtInOsw1iW1QVvHBBBKTXJrZtXjpOMFcS35I1ncmFNqAADTWZbq1Qhf3a7zckko26ScGN3Kw4VHMvpVzoJ+tL9qZmR4E9kylOAAAAA==","charge-40":"data:image/webp;base64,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","impact-6":"data:image/webp;base64,UklGRrYMAABXRUJQVlA4IKoMAACQVQCdASpeAcUAPlEokEYjoqGqpFV5aVAKCWdtlygafMGYwRGBqQOtrGqZEs1+eVcTeN162NZvzHhXzr3vNa3f/8r/b2DI6XyCRQYoEod9I3pfFJpsBBToI5hUwlLPnqQcKEQ2f447Huf4KuAQE51YNSx5zjaHwp+Z1BkIwwXgHzNBpvENR7HpbGdvcMysevXV7C/06wOtF6k+GTz7yUuY4Zo+APEx2sVfQ4B5ZagrP3hR+L+nKtfz+GnLvm9nnBqHdt14Uc9nHbVfOcxqqwk0nn8lJZElUkXoom36yR8db2L8n7upj/stav2UwW1nlbaucqTeS39OqxEhSKGUZXjU5ql05CjdlrKNxrOwR0TwVx+ZXrFzu9e2lVQiz2tEhk8Ivy5zLzx7G3kd+IglqjFjxB/jX9YFns4/t0zPRvX8xv/xa8onnpxaS0EvUUQkQ5oIKfs+R/GykBBx0ekEebA833udiFd1fm5o7JvAiDb5t8TWC2PHgAfzXQXi6nhHPIpRB9DsYnrvbxcVy6YFQuM6q/OMDhQV/ipVeUTaqWQs/B16Nm+r4n0SDZIoS5p346u2IrNNzL9m9FRorHHP3J+zBbYlc5gn9qx82vatV40R+NRm6EMLzZAVTU4BSFs0WfG336x6UxQj6yx6gnqQ4J4ffUTMqkBdQtuaM1Uu3Q/4yyjY0CrqPs8chi238uLn/eQLVCczHLGBkuBUJDT+m+KoPCbWmstLNmC/k2w84crIbLeo0M98PZvC2njnT9/oXjfHJmY9royztppWWF4Xp56+IuFGCrxEJ2PYzZHVsC7yB3tVzvgBbaXNu6xFnkvyyAl4q1XIK/DtujZcGKejTmeyXCJY+Y6sqIz39qNf5B4/G56gy+r6H+qXP9n+PRCKkarZViARs7LNVvoVPRTZAtLH5pEmDOQA/vqtq24wML+D8jq1u3qMwCoIuJwZKe4q+W84De21OnjIpS3pJydAbnd88MmkGzVWQkbXB5oNgtZLRfvEW3x03udEo7Ctas3sHroW6MOJpiD2FIuhdNGGYWbqW4U+vKEU8ly4HFN/XGOfRRGREZ65kS80gWqDnQWriIJNJGzdvC/VTCxDkUQ1potftcvs/j4TTIAd7LHK0/aKZAnPDrVezmxPWtbKx3Qi6NWOGU2B1GmPmhT5htouW5LekmB64Z75ZhsbE7Wx3rPOzxfOQqgQJRqyDMVn8e4iAwfaeuC7qcPObUfWc0ORmp6HDpMzjo9UHK6fEiNi8xCd1e+8jjBTXGEc4m83UkVRWQQf6C4inYrFKFUDVevTOfZEgNDgYRKbf/HLbd/IRHn5CWxIek0LXBwlUwyOVEx0GCx6FSqZvruN17OEKDlGsTkCeV4YPfnGg5ZHLA6Fer/KutMqneY/wYiTquPyeP/e8EoxqxUP4OWTNq2l/EB88yX4rQks8btjBjxHZVMo9jRZvetJayf09VWFWL7Sc06GBngnQeR2BChiboHzp7ELGWHE3u+9KieTYfUjtr3Nzl7IBaCrmVhb3JW0WSniOKarXJ7m9hayOQ7DUWGtsgcOHFQ3ZmKlsdoEACxvq4Tq0A1e7oqhf7Yq/QepffoxyiyzoW83vv+npr2Yn721WEDSZGgiZcZj3gkB0NFy2TTpbkvpSV7ocRUgsCD2McqL4giZFALCI57LzxZkz++lIUXrIj/j3IsWmu/03iK6yo/DRfOlGL2Vfe8iZQyhX0wmXmltOpfk/VtKkOp+BljGd8b4ymFgT4Ejq7cWny24wnfw+2YPOroGvUsdsrJJNbR1pMzXenTr0T4A6dmktEe29TKm5yYAtLaVFHBv+29Udc5fLWc3fJXXmcviov3wmWcSyaG6uprTk3JM4qwIh829lK5IhiKK+SRgYrp7jKodCwtCz2VUR5R5jOxVrh5bLgehgVBvrtsgIUbm98kLVNDaaSM76CHQ8t2fk+ZCOJUbVoZt4C0OlqrAmIEGqu+GuV/M9k1SquaYsUK96KaNGAfX1tBvVbGs2jFAJHV97lzjNkpju88VbnTGbmKt6u5kRh87HzTneVd0MlkwyaLxaZTHKdV+mMFRwNrX9jp6hIBU1qoL1Plpd6NziiIL1ZQdpcwOShZ1qwKn8rhblaAYPT5bWX+gNTSg3nYPpRx5MEPoIIgTuJCTSlk9ssnyP7jTqran0KLgL9r5tyUT8WltWvsnYumLq8QDP2Oe4tOCb0YZ+HO7b+0gHpNcdQFf4zBwaICnFcZhcKwrXZSaIWuuZAyHz9kBCemHHRQRui61pnz1IMxPH9fokh1u0K0ck0O6QDt2A2noJvvbOWkGIRi08uHK4rTtRQ8wgp64yuP2AByjr7NRFx30QvwvLDqi8BzLyapu/Jxz3vCT5tQvOmGLy6glz4TCvPUoi2jllSXswvdTea5wiwkbZDZ1Q2zqDYGTwsfZBomx/+aPeO47hKjgKiP3R60328NsNoRZwAeZQXIpg9beTt2repxlnYVVNLqqRSMJ5gp1HNQEHbofM4yoo3RmxdQpWt2h23YvpwmLHBIU7cLZ7Kt1ZWFA4v+2GnhpUJLIyh320cAC830Hv96q0/zSiSokiGQF1KQCCkflR4onDHoFn4qt9uVEC5czhKyVWnoKrmOi6YYZtHNef8FzOauYlhMvcaa3NRsz+y6p01PfOaAK003PLZLvE3OUb2m/vFZTgX5ZRn+RBIgmj1ZIfGc+ceLivXTevMsjhYakXvhNiGQDco2cCPmN3N3UStbV/rxSRHo5koU0n1AVmiOJ6mM+sovxD77rnJwVm3rXMBdL9uIb3Zg/wkoKzNHCYXwjllmVGPtlo13jWqqpVpwQ47XYTd8xOQDitzNsod5omMeh6HEe4opgLFCXO85CDNmMmQ5OQnjFNff39QLYESXDfJso0IuRITuIOwMZMClYPLJ7o60HHIVIO+GlQc4Dj31aEhKyor77rs587lO3moWICCMaoyIghCZ82MbawDP1S1U2c0U2Q7pal4s+yxudP2x65JBT9dxDL9JDGcf/fyNIYdFNB8WL+VY2WRErrbPpozhBeoHQ16e1+V4pKX0AiDU+REp3aScA/Z5as7LDqYHAzearwjwgf6uASMQo1UyqJfuxoILdN+rcVhs7E1xb80sl8MDtPpCbEy7GUaVsFJe0nRyd0u5aWpmEzu8OkSolQTDJWqfC7jaf8Z9VfNJjgXfk3SW6ekf1s8ETiuLk9FhYKGfmnc5ggP2toP0/7i2qVS4wB+nqWgnZ+cJYlSoUpI2bw85tiM8yWQH4l1V+LnxW5swylUjvCtS9E+PS+TZ8z7MW5f5awLdhKLo4YAb9KHaX6E7Ku9462YMEPbbY2Lid1lSZPlva4NumA+BMCttKTEyLckR7UfcTJBtN54aoouO2vhDXxugAdI7xS18nz/S2IynicQSmqAM8QFQ631oWcYqlyapvLVVcgZTeUV8wYv0TB4gKfonHISUp54luXN+fMXkKDEVzr2iVx9xw/isp0adK8yADToKw7F7sJBvgfEAphkluwekcD1TuNZiw3VGWbM2QNJ7m6kT3YGgk1MP4zHIT/yCORBUzf35HGg4N6lv6ATDkwS8vwS8yYGN7QOK7PcxlEdsdRdhPcNMmRLHyjo394gULmLl8bWtVAGRf0uumhWAZjxCVUPIg5e2c5c6AILqPdjbdXtiHLmwtLAae2Mw3RyEuom09nDeAk5I18cdr/K+EXkpQG9+Onre4MKy7mKeMLJJyiJUfzESJmkGxmUBcttwCfUu6uzrraY+OrrIiShWk4WUprVs16zDXb19N9aH8+AvIXzOaOhRuc+/1PTsxCKyfPTGdiXnIudDpdYT1SjJrYxKVoyp02fvNuJUX/EIUJEY7pl4CT8LgcvX7X0oB5DbdEG1DVlgS8tlzwLcXX6N7VGT1vjpPIGh+sdGaToy7X9aAbK03tygrhPwDQgePIMdIIomMjRphvxql5L/qh5IvFhJCqkdMB/jjQ8ws+uaKIkNq8DMFCsd9ZKNQzfDBTUo904/A8odz4dkaeBwloKWLB6S6HtbVCZQJYgFMnZgKniT1w/uBlbEdAP1CQm1vFEoOogZ+/5cUZ8c8B/+zmgV7fWKIx3CbYVr/XpoHDiGBr1LU18ph9XCGf6ZUDXMjIS0puD2MFJbLB+tu9d4nNbKYXpfPL58whH58tir/mwJ2AHxcvIlgb6W9F6t+D/xv/O888fztXhKhWkgAHvQzJHlwCUJnD0PTttQSBHAW135qxHyuEhFbN4AZu/xzcw2tpw9ab0Td3z0YskeLveeHumyHO28NbY/lr1w/UD0gIalxLlG4+FxlvsSmpKQpeAAAAA==","impact-10":"data:image/webp;base64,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","impact-65":"data:image/webp;base64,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","helmet-5":"data:image/webp;base64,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","helmet-16":"data:image/webp;base64,UklGRjwXAABXRUJQVlA4IDAXAABwgwCdASpeAcUAPlEkj0WjoiET630EOAUEsrbVKw1uD735ulKicgp995+l0/zflP8p/kfJi6C/NH5AfMj/f+t/9Q/7X3CP2A88b1++Zf9sv2q92H0pegt+zPW4eiR5dXtM/uxAl/qNAI9v/ldGgGdyrfs1oqPKD4d1mVmKNUD3s7eOqGGQNKMVxmX2JYUTFGU+EvOGygy8oM2vvtb5K/Bp4+ke42bAuDonHhDxAc3cc8R0aJi6jmNcUw18n9OkHFuS6NX97mBmH0Kwtv2HmIC1zipSUVRzR5JnB1HJ8WDN1rERo8+PyrvCECjQuRZoTSFnQ7TBT83Z6pap/0cFRp6r3Eg+dmTTHtnqE/kFzHJe7RdT/fCCPu8xoyTOwrOIJ0qvRJMr5/lEQuTZDb1azQvbWThPYY5aqfTGwaZ2vMiNo6coFJVg8n3flS04Ltn6IzGqgf8wfeWZUP3Leon2yvV0r8zYATE2gMuySpqEDqlGI4Lii2oeGpvyH+mI0qXpb00I3ZwkuJyv1/3QqaCpfERaeQlAzUBNEOzME/tbdxYqtxF5J9IGjSaYQ6gjKljn0JSd37fQtFiBJ6OG9twJK7TZrwY5t8idVwRURzYv8HLJHKuz/pw3Ee/mFx6Phu+Nxh8kFyifIE3zLigIpBRqps/YsgrutudHy1z4vxkJXKxwSmnKXRD8a/NSNzBfh6MnEnl1yvfv739Z6iI4tLPHmkYbAmIbGT9iK1yePVTMQYkTA5D1La80ZwnYLGUzfgRIkROVZLqURQFD7g6G8cnw2rAg3cze9Al91EKc4ZuXvq5op29DJrslNqal26AASsi+5LVZm5sRzuBvdo6qI1cupRn/QEkdw1MecOyqYZ5eP49AvR1hB8q/454hq2Hvzc61nU0QpsqtBUI3XuL04Cv8Z3//9P7S1by14p/dM+T46Le/mkr4Q69mBSn410sdLO3DK3i1OsDzug5Gg7dBkdiRmF5TytoKkR0JcOoTSu869jEHzljLkFUYf1Xje+XUrhW8XfNEddIGBr1ewFvLD5xVXLY5J7/wkCDo1SUQCt9Pt7KXRYCn0F+p2iYk0bPrfmNiLVLjBkGrln1tCIQExucOq7fAyrTvVaOD3r2O33LMk5nfX2oqEIPHQhLI4KDHOS+caop3nUSlewn+tIyMouxcN5iDS+91ahwlWXjxHHTM/oyv9NCRV9Ayqn/z8nqL3bih6P7mRtNHpf++NucrUkdyu9h8l/r11SJ1Uyea5nXHK+Hb82VJ35raDT/L54oK1Zth6gU9XThPIESWfBwAs/3ZpVzaZ3YYuPClYdfy4bAy1O79Cd4HxzW4nh0UQGe/IBj1SOn+1L2rJlGNTBY4j+S08edhTRt7sbhXZfo6ZA24LdY4KWeYN9ssukhgTUoStxDzg2MeH1gAAP7/H6qLJITBDNJAbVQcP//OyD/SdQH9gFGOrSOgdegwOltDw3bdefatw2R2Z/8g96La12/t9lbINVB4WTXlUt+4DVgJ/mELP42+F610NQa6hXzTw7AhH0E50zBI4iXoJD8YN8Pm1s57ywYrfRo9lbfQZvfLgG4eNmVWA9edC61zzYK9eFB0GcAkpSIo30phcd3lGhltJmWg1jML60Xp22iS9STkSozcWSb1XQjQsPwKh33oKDDpGMrzivDjN9UI41s68Y0LukwfKWI+zdOd0lUf4c6wv4XMpRHINZ1uC4kf0VDDBT14E6yUSYTZ7qBwvTK3AXFzk+T/L9bFGj2W05voEZsxFoDwQ55NO96AgGkYz+mR4sk98i49fMyjaRZBe9dkRxKB1PwmuyHxV2n3dvveM24GuRpg0y6W5nn1AM+Tg6OyETogTESWabulByBfR0nbO1/Y44l67r1zvhwidbt781MArKMpQl1Y1Abyt2RdDI51lQUyeanku9+YkNUQg/LfztPDT9mjFLm9kGvygBkKFgSwe+j7NW9DF/wpc2qDFjY2qdN0esB3hZkpAPrpJNFv1bQnoUYynu2tDEIUbdRGw4GJyQYanA2VM8xEvn+3Ls1b6K7Gqhh+QZ7pkb3faPt/3fMnerDvfG/f+K2KHtPRL6cay+FRZaCz6GewBZQpNrZq7WcyF6W0yih7TOqAnG0+QaZSt2u6tncWKi947xzs5s3IZ2l+9Oge84AuyeqNlC46wibKWccbqzcWMrdG2x5eFpxBgmQfEpIDxFyIL8jBNF2HyVz19gcnt9QaSsV1MdIef2VIDmh9fm/2wMCF50PmSj9h0KbHVxkIIRP5gMnOgyl1p3InPmeRajh9zV5NUEFJxSJsMpNqD5BcVXIPPb4BeSO/ig0n2oawsawtqoL44K6ZHTVhPhV0zImJQtrxXJXP2j0LsKr0ekMWKuyf2IPIF4CnQx0e1YsO8MnrCnydkJw8qT4PLg9UwFwdYPWPWYu1yJXOZO+ZiY1tdD4ORm4RlXC3FpIk0EG2zfVrTZWO1COK+gRzhEHT00Z4+b8moc0WwjmrR/u6R/wOfVVqPDwanvzcBcLbf0GTUbi1BVE9KGTuNHtkDLHMdD9nCR/6EnuS+a6LQxkPKYv0X+zYDVXx7MNJdi8DV3niWQaZx4AYa8gkf7o1g6koImJbMTqme6NdqoL/Sz+LhE87vkw5v5QyBnkzJwcPMG/vGZZTLMTvvDBOEiSoI2TWs0tYofS3i0zRN0yME2my30rpVroWa25HiRGXmyW9I+W444gTsPdmJEE/XGeZkQu+mT3djf9dS+qQZ259255wFCv/iK9DQDyim/O3b9j5BXvleRk28YXqFsmdZhnc8LelslBwxlAM4pr2+XvpOJfHEJx1iX7rI9T63JYRPqaqiQk3iIuIawN23fx0/P5l88z8IUycVdkbB/BzGPXHb+LRFxzMpQ+ysgPdCYBYZ6m/8PFJk40CrEjU4MtGLxcfSBVV8ilo4c17tBPsBsRDlINbGN4J/boxJzQFJc234n6Yv8cI2RrnM33TxMjJliL8H8huW1GwuDJQp9/mScYsB0uLQDTYUKq4q18rfHhOATmZAcbQ09G+8aj+ml3WzFy0Zq0XxytZf1ouwC9y+glWObOj+rJ9G50INmHUKxUb+gQR7FYLVy0qia/IbI4WKYVyv4/u6LSzSZoUmgC5x1/TW+X5ne7VsloZzREO8rfocWh7Tn5BiDOr9/drMGfS6tzGPA2cfCzEFSJ9DQihb8om61/iG9XQGz70WHBbf/LX2zNbvS+G+CJp42bly2g38e6JnSCO3a9OrhL4wgd2c7fyxwqJhyuC8G96BkpNwd1vCz82Vw1GnJdSdoqkeOZRdknORr2Xdawfz7uXXDUji4BHj+VuDEAF2SbskXFZbjAf9Cjfk6A05+xVvCz056o9MynciW817pNOukHU68flI9p5kswcH5vZifyX30nRJ5tlezfbIAlV0twFnkl00k5WNrR7/tL2XWtIYx6S0deRiONcQT+oThPAV39fei7zqDIOcjA8AZQ9Sts9A2XMswTDCvYRAKjTy2gcc3CgDrvEmavQzmAzXUWGfoZSbTxu7a1j3RKCtW4yre4Ytn0UUVApiNuixaX/MExDbgl9ZerXhubkGDSPn8erf4UjyMvJtkHqHgte2pm11njxgCCJBsMxOnOamnw86ETkxILldy3/AYMAQoNnmXvz6b8/XYf/S53v1ltBC1efO39FkrkQk4AakNkSoGenVGV1vbfAFi24hR59T5ufFltC+ginWYII0w+NyCs2Bx7g8RmEIKVZWuQesetLt9ZhdFwB+0raPJdb+0V4P7MwkhiICShCTpH9PU+LkTyAcDd49tQ5W4wGOlT+zGoxTGnWQPmRAAHbmajQADmy44wmPXfbVvC9lw/WOsT5ZK5NdOKEq2dpYV0RM2K5Vznn/bh6htq24ZEfsIT8axAtR/D2SYnCVF+kDs4XHlBAWkORxc7ZHtQ6uCSXGf7IQq+l3Y7CKvhGbuXLOKbcLrjHK/kUgeXO6ZF7VItJJ1B5/OS25LGrw3eJ18pPy1H3YhqfhKYUuGx02TCZkmBEG+XNWFTkWbnUklHh1/oM57aHiF5+O+ZBbEHmEfiHDP9eOqJmJOGF3bMTlNTGyAuHUOqSpW0qwHWGszX+CysOLrKyOzUYER1UhIy06MF1f/ePvHVZ7TEkuBiPRNwTuXmhi8X0zO1JHmxb7xf8+AheDpSV3Wf6/9eTnGNYDlgYjKezTUTXxIBwaRSOZSStJkpBG6SKdhv5IUwnYpT9EHf2bVcr5IzoXVGBMadVrNJ7/Ix5luqr7IlAbQ2gAWOujjTlu7Wkppb+5nLU4WHwrgyLVjXyqRjiSTfiR/XSzMDYtfmbbGFPHAtWeyi437zdXZX03fGW4pfdinea97i7mXq386qxi0Q85YYKIV6pR907SXrgKhuPaB5IkM32Ly7Hw7Bstz/wS9/xh5lDSdDGM3KRYNoqC+eyCZrdLC/RDoAw8gR9OzmaWeO63ta0cfi+GjAsrFeeX+VMcbGglg+3XrJ0a5ueW9UgCZWecampyA7Mu132hv7MLfz/leBemWUC2nMj/my6JbBOUcioQv2dUPUTwaXspNFkIMa8eKeRQZAuIoVkSY3q5dTLLu3IyUWP/ydgdwhmIHbbuDv+8XiwjTdnK+4EinldsaOa4Zi7oKNTAcXC+3FaL1YQ+WrNHPubSaIqnbtYUWu4tWovVh7Liv6USewyOkbY4j7IYMJejikeeT8t8942duY5k9Ot/vr+4tRN/aaPWxJTN2ee/pT2fDqbg9Pzy526uxZWbglmZsaIb8F1FzHIAExJf6/ppkUdac3JexteELsxyRE5HbYx3YJ+LnxfyHiNr4ska64ZInmosqSlbNdlcmaI++ivcwzhu4HtuzK5T4AnLfeL+hLkdDRXcJEbOVLy7Wkul2c3G2+GnECLoMYfHy4m1Cr0CKXg0lPjneFnQDkEyun26b5nXD3QLyWaFvaaHwyDuPMiz0tf8+Tqa3bbBRPw8avjhDKXtBlkRStL2OYbwBY4yjwokfAy8g2SRsXuCToz/RQ5wugb5EPOnx3dMryWV0jHQG87gRwSaC3JSbBSqbGeBCuWnwO8q849a9zDpQN/Xa1cqm30j+pRkVLpWjgi1FblTMaRoifAHeD4KDfdw+bHXBZIx76j3AbOGl6WsqHYeg/sJQ30wA9Ci04R7X/HA1mC/WKyrE0GAulTjI/yaywYrz2ajf5EEMZNJM/SNQTKRc9cnlpCRrOCmptoPrgJFnk8zGgVRkwmh9lk8a8MNxkRy90uHNfAmzants6M3B4s8qbZvWnGBSoF2VlPz6+wNt0d4pD6AIPQBySadgzfGPpPWu5/smQ5HMc0C4jMMoEuUBDIi9nEi/fGGnY7pr/aUPi61eOJnthdt8LCeucWdg+bjMxKNmsDTOOcw9FzDCpLtdOpr3usxXFi7lpPp6BGOJHcFB3K1Ged6bPmvIR8J6cBP7iwXrOuouIRIhpW6Dga71F+LKrCT7bs/nlfO0VbEZhiSrcQ3zxIsthmOcP1Sq81332IEsF8wnFzR4cL3/zgxJg8zhv6QIp/4nzXbyTRoN4V5ugutZk4R3E8wQ6QRkqRj8A69KxCETNByKd+5AM+gQ3VPVyPPSJ+KWbjG+XIxfS9uPgd0cpwX53b93FChhCb2vlODOdU0i75r2FqFDSBfLm02xE58x5K6jEb9k/r+vVhcMm142pqdy+Fu6orePvlW11kKe1pz1ni2NBFVZ6mm3wtcaPdnAaHE1FiF3izg3SbXnR143VO3aWMDYSchGhhD1uNAVHZAdGgsZ99fLXPm6h7r1/QtSmG1pMoEotY7ls4GlDvlC0WRKopD1M59/3dkAjfj+SdD8XcoB5qwKt4PggeHC6iyWPwkQxfw+66x6IP4qpLCYS9Zgcesg0IY2O94sXmmi7xrNLrrBZI0ZdVNXrWVqJkcUeZqVfrAIRuZIbbmIaPnKViq1dN9l7qIyvw/erhMJvQcDVeNnjUsgxzuGbjTVzqjuLmpFcDdfyZA7P4tIPLxkpuyKVjNHo+mqHXWHRIKLHuyrXdJiiG0FfEJubWNB2f33bs/8t9kHwDfyc4+6HL1qzeqbqkL3ZH097U4neJxe9QFg36CHe1OEvNvcqhHzLXDAv3vFMq4LnyAcuIXAH9mZXF3Od+JDVy19wVKj/NhA5KSftbtg1I55CngroTx5e+b/K5vgWV2aWkzjM5DN3XacObjC4yHRpKWtISHL7K1sa/GCJFhbgsnrywuQeJ7ZpLeDzZ3yaNxxEBdcFjeBNAbpYyeMYO9KbUS+4hAKoIt11w17o7UDRY8TL1esiSUNMhY9ky0PxD3eydIZIW3gf73aGQO+1HwU5SwQGku6GnMCKz4yjceli6J7V4HqltOfXlzZ90aquQbXK9BrJ1UUwR9u0EAXRyM+zieVokp42xD5ZpaDJYxbLzREgPt41HfkexdsDbujzMCvPYHIdc3Yskpc6duA0wgRWaUFq28M0j9HUfpIVRxjgkYVSOv1AoxUmt3AkOyMVtUEdAnxka760jdESoef3nktnycpzK4goAQjsrGrEJkk2ebZsrE/DL6kDpuBbnER8TOQZcBF+AcjOMC5uzvQuV3XdBVJqcY127ReqRlh2o72QsmAus3fc90IaCk6D+d6bhnQp6l+LFs/0u7y3yFOqwQjWjpPfziugU8NoiOVuOdnyG/f/0GgD+gqrqCCztpLiUqId6D7AezsKNmYsDrNL52d7a00bnZqBsnwgsGB20YNdWam0UVEBFjaZJa5OYrzq/JVHyMz6ObUnkg+XayY3ftBb9uINXkclfWNd57uEVznFeaC91yHOKqIIdnEDBDhv+swIVSc0+fu0tdy6Sg7svCftsGJwLP4wjqYPf2oweEq0EyjGdYph1wS8XEl8e1QD+wPdEzsMZcdsavQRCfMcaKCebn4kvPtGxrTHSfi8j/HyeslCdzjOHDBLHrr+jM5bN05EWtn7SHG8G1ywN65kpfXSkEctuJIISDxyaRL0oUCPArkw9D/li5KZGIBJAYTCQpeF6HP+hrBFxRcRst1OXDQeZxW15VyDdK7LFNvVrCkCUNvSg++2epwxkrI3WZvH7DWlHlf2brg3cPUpemPGilKyHCOI2cLnn6NNyHLwb+mPPxRWRFIlIhIvDeqCWOXH5hU3XaqRe9WL4U0M2OG7wcja4Av+Q4CuUtLbsiWI1wdmfi51xvJhWEnYi3mvYVnTOSVmA61grCEjn7wM6Ks93wjOBFijzW5rvU6+2H+3/1hUoPm4HR9gKPZxcsEBHFu/1jtbDUpDYGwaGWCoddQ78NYOuSF9mnfkIp7vUw60+ghdobUnfs2IuuPyXfvprgPTiX1rGqRC9Q2rWFLEPjqXTfeigeew1euDNbqowVVSi9v+Cr/TKE5T3Zer95REzoUQixYYA2tWhMyqZWqLjIQjPgnwK2CjHJP9AkWqRyN5xvonmaGYXBKYgHHNMzbt//tA0358hbT6slxyW8DqLXsFi+3HvC3wiNNR3xPwUDorfJngcmC/PRWeLq55Rz9CVU6T2iowUgWym1DWawc9jnXcDMa4kRPZNhHQdCfK4K4UBRkpIQG8szuUc5AjYcM9CPZ0lYXdIVIaeIiMaiX0v9l6f5eo+3oTepHOKy6Rrx4SErgokGgdsrvSo9Bl90F3Lp9VoGVqwWy8lyNi9lS0KjWJdM6FcrhbQ1FSJKbaf2HnE0656CJFf+t4a1DhpaD9YqVntp+xKJdUm89Xb3piAWqecHg+STCtrNoPLaycKjVwGyXsVha6L/qtgNrmOr79WleCj9Hq3AJwiGJ5xKKh7miDryoFIv+hDuCNPaJdG9IFbcuEFmatlJ7HF6MAznKCtzYRpCNv/iR3/AHr74KPpy4gQADjYaaLLlLpkAIWyeFJ5Er1lv3NGZmALOxnaMl5083G3oAAAAA==","helmet-32":"data:image/webp;base64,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","spring-8":"data:image/webp;base64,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","spring-31":"data:image/webp;base64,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","spring-62":"data:image/webp;base64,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"};
;
'use strict';
// Implements the renderer-facing subset of the standalone preload. No native
// handles, persistent settings, filesystem, IPC, or connection to Eagle.
(()=>{
  const config=window.frameElement?.sessionConfig;
  if(!config)return;
  config.connected=true;
  const {feature,live,memory}=config;
  // The player can focus the note field or a wheel item programmatically. Keep
  // keyboard scrolling on the site until the visitor takes control.
  if(!live)document.body.inert=true;
  const {clips,clamp,fps,advance}=FramiloPlayer;
  const notes=live?memory.notes:new Map();
  const names={charge:'电弧与烟雾',impact:'飞船撞击',helmet:'头盔弹跳',spring:'雾中光影'};
  const sizes={charge:2563884,impact:2358919,helmet:2867599,spring:8828196};
  const frames={};
  for(const [id,c] of Object.entries(clips)){
    frames[id]=Array.from({length:c.count},(_,n)=>({id:n,frameId:n,ordinal:n,time:n/fps,end:(n+1)/fps,ptsTicks:String(n),timeBase:[1,fps]}));
  }
  const rows=Object.keys(clips).map(id=>({
    id,name:names[id]+'.webm',filePath:names[id]+'.webm',sha256:id,
    duration:clips[id].count/fps,bytes:sizes[id],favorite:['spring','impact'].includes(id),
    managedByEagle:false,proxy:{phase:'none',token:'none',enabled:false,bytes:0,progress:0}
  }));
  let id=feature.clip,clip=clips[id],pos=config.ordinal??clip.cover,epoch=1,revision=1;
  let running=false,origin=pos,time=0,rate=1,loop={valid:false,enabled:false};
  let draft=null,deletion=null,completion=null,serial=0,recordList=[],comments=[],styles,shown=true;
  let update,changed,drop,windowState,wide=false;
  const video=document.createElement('video'),canvas=document.getElementById('picture');
  const ctx=canvas.getContext('2d',{alpha:false});
  video.muted=true;video.playsInline=true;video.preload='auto';
  const frameAt=(seconds,{ordinal,minOrdinal=0,maxOrdinal=clip.count-1}={})=>
    frames[id][clamp(ordinal??Math.round(seconds*fps),minOrdinal,maxOrdinal)];
  const recordKey=()=>id+'-'+pos;
  const records=key=>[...notes.values()].filter(n=>n.clip===key).sort((a,b)=>a.time-b.time);
  const library=()=>({media:rows.map(r=>({...r,records:records(r.id)})),lastOpened:id,revision});
  const prefs={wheelFrames:1,showCacheStrip:false,rateStep:.1,drawingFadeSeconds:.25,drawingToolbar:true,showProxyStrip:false};
  // The real renderer reads these capabilities to mount the corner controls,
  // proxy menu and settings. Demo preferences never reach a desktop profile.
  const memorySettings={ramMiB:4096,ramBytes:4*1024**3};
  let quality='1080p';
  const options={volume:1,muted:false,automatic:true,quota:10};
  function setVolume(volume,muted){
    if(!Number.isFinite(volume)||volume<0||volume>1||typeof muted!=='boolean')throw Error('音量设置无效。');
    video.volume=volume;video.muted=muted;
  }
  function configurePlayback(patch){
    const next={...options,...patch};
    if(next.quota!==options.quota||next.automatic!==options.automatic)throw Error('请在 Windows 独立版中设置代理。');
    setVolume(next.volume,next.muted);
    Object.assign(options,next);return {...options};
  }
  function fit(){
    const width=quality==='720p'?1280:1440;
    canvas.width=width;canvas.height=Math.floor(clip.height*width/1440);
  }
  fit();
  async function setPlaybackSettings(patch){
    if(patch.gpuAcceleration===false)return unsupported();
    if(patch.previewQuality!==undefined&&!['720p','1080p','1440p','2160p'].includes(patch.previewQuality))return unsupported();
    if(patch.ramMiB!=null&&patch.ramMiB!==memorySettings.ramMiB||patch.showProxyStrip||patch.showCacheStrip)return unsupported();
    for(const key of Object.keys(prefs))if(key in patch)prefs[key]=patch[key];
    if(patch.previewQuality&&patch.previewQuality!==quality){
      quality=patch.previewQuality;fit();paint();
    }
    publish();return {status:'applied'};
  }
  function snapshot(){
    return {epoch,source:rows.find(r=>r.id===id),state:running?'playing':'paused',duration:clip.count/fps,
      playback:{frameId:pos,frameOrdinal:pos,time:pos/fps,frameCount:clip.count,transport:{rate,loop}},
      preview:{width:canvas.width||1440,height:canvas.height||clip.height,sourceWidth:1440,sourceHeight:clip.height,quality,originalResolution:quality!=='720p'},
      memorySettings,previewQuality:quality,playbackBackend:'proxy',interactionSettings:prefs,forwardPredecode:true,
      comments:{status:'ready',items:comments,draft:deletion,completion},drawings:{status:'ready',draft,visible:shown,styles,records:recordList}};
  }
  function publish(){update?.(snapshot())}
  function refresh(){
    recordList=records(id);
    comments=recordList.map(r=>({id:r.id,drawingId:r.objects.length?r.id:null,time:r.time,text:r.text,drawingFrameOrdinal:r.frameOrdinal}));
    revision++;changed?.();publish();
  }
  function thumbnail(source,media=clip){
    const c=document.createElement('canvas');c.width=350;c.height=Math.round(350*media.height/1440);
    c.getContext('2d').drawImage(source,0,0,c.width,c.height);
    return c.toDataURL('image/jpeg',.88);
  }
  function put(n,text,objects,thumb,media=id){
    const key=media+'-'+n;
    const row={clip:media,id:key,frame:frames[media][n],frameId:n,frameOrdinal:n,time:n/fps,text,objects,thumb,revision:++revision};
    notes.set(key,live?memory.copy(row):row);
  }
  function seedRecords(){
    if(live&&memory.seeded)return;
    for(const [media,entries] of Object.entries(window.showcaseRecords)){
      if(!live&&feature.id!=='records'&&!(feature.id==='overview'&&media===id))continue;
      for(const [n,text,objects=[]] of entries){
        if(!live&&feature.id==='overview'&&n===24)continue;
        if(!notes.has(media+'-'+n))put(n,text,objects,undefined,media);
      }
    }
    if(live)memory.seeded=true;
  }
  // Bundled records have fixed ordinals. Edits carry their own canvas capture.
  function preview(media,record){
    if(!record)return '../media/'+media+'.webp';
    const row=notes.get(record);
    if(!row||row.clip!==media)return null;
    return row.thumb||window.showcaseThumbs?.[row.id]||'../media/note-'+row.id+'.webp';
  }
  let displayed=-1,ready=false;
  function painted(){
    if(ready)return;
    ready=true;
    // Start practice with the native records pane available, then let the
    // visitor control it. Returning to the mounted player keeps their choice.
    if(live&&!draft){
      const tool=document.querySelector('.fm-shared-dock [aria-label^="记录"]');
      if(tool&&tool.getAttribute('aria-expanded')!=='true')tool.click();
    }
    config.ready();
  }
  let generation=0,queued=false,raf=0;
  const presented=typeof video.requestVideoFrameCallback==='function';
  function cancelSample(){
    if(presented)video.cancelVideoFrameCallback(raf);
    else cancelAnimationFrame(raf);
  }
  function halt(pin=false){
    const wasPlaying=running;
    running=false;
    if(!live)return;
    video.pause();cancelSample();
    // The playback clock can lead the pixels. Settle on exactly the same
    // source frame that a later record click will request.
    if(pin&&wasPlaying&&!queued)request(true);
  }
  video.onerror=()=>{halt();config.failed(id)};
  function scheduleSample(){
    raf=presented?video.requestVideoFrameCallback(sample):requestAnimationFrame(sample);
  }
  function stream(){
    if(queued||!running||!live)return;
    video.playbackRate=rate;
    const version=generation;
    video.play().catch(error=>{
      if(version===generation&&error.name!=='AbortError')pause();
    });
    cancelSample();scheduleSample();
  }
  // The browser advances ordinary playback. Use presentation timestamps
  // for frame labels instead of matching a wall clock to a previous image.
  function sample(now,metadata){
    if(!running||!live||queued)return;
    if(!config.active()){pause();return}
    if(!video.seeking&&video.readyState>=2){
      const ordinal=metadata?Math.round(metadata.mediaTime*fps):Math.floor(video.currentTime*fps+.001);
      const n=clamp(ordinal,0,clip.count-1);
      if(loop.enabled&&n>end()){move(start());return}
      if(n!==displayed){
        ctx.drawImage(video,0,0,canvas.width,canvas.height);
        displayed=pos=n;publish();
      }
    }
    scheduleSample();
  }
  video.onended=()=>{
    if(!running||!live||queued)return;
    if(loop.enabled)move(start());
    else {halt();pos=end();paint();publish()}
  };
  function paint(){
    if(video.readyState<2||video.seeking)return;
    // Allow a completed intermediate seek to appear during fast drags. A
    // thumbnail, however, can only be saved from the exact requested frame.
    ctx.drawImage(video,0,0,canvas.width,canvas.height);
    displayed=clamp(Math.floor(video.currentTime*fps+.001),0,clip.count-1);
    if(displayed!==pos)request();
    else {queued=false;painted();if(live&&running&&video.paused)stream()}
  }
  function request(force=false){
    if(live&&running){video.pause();cancelSample()}
    queued=true;
    if(!video.readyState||video.seeking)return;
    const target=(pos+.4)/fps;
    if(force||Math.abs(video.currentTime-target)>.002)video.currentTime=target;
    else paint();
  }
  video.onseeked=paint;
  video.onloadedmetadata=()=>request();
  video.onloadeddata=paint;
  function load(){
    const version=++generation;
    displayed=-1;queued=false;
    fit();
    if(live){
      video.removeAttribute('src');video.load();
      config.source(id).then(url=>{
        if(version===generation)video.src=url;
      }).catch(()=>{if(version===generation)config.failed(id)});
    }else video.src='../media/'+id+'.webm';
    const poster=new Image(),source=id;
    poster.onload=()=>{if(id===source&&video.readyState<2)ctx.drawImage(poster,0,0)};
    poster.src='../media/'+id+'.webp';
  }
  function move(n){
    pos=clamp(Math.round(n),0,clip.count-1);request();publish();
  }
  function reset(){origin=pos;time=0}
  function pause(){halt(true);publish();return {status:'paused'}}
  function play(){
    if(draft||deletion)return;
    if(pos>=end()||pos<start())move(start());
    reset();running=true;publish();
    stream();
  }
  function seek(t,options={}){
    if(draft||deletion)return {status:'ignored'};
    halt();move(frameAt(t,{ordinal:options.index}).ordinal);
    return {status:'drawn',frameOrdinal:pos,time:pos/fps};
  }
  const start=()=>loop.enabled?loop.startOrdinal:0;
  const end=()=>loop.enabled?loop.endOrdinal:clip.count-1;
  function range(a,b,enabled=true){
    loop={valid:b>a,enabled:enabled&&b>a,startId:a,endId:b,startOrdinal:a,endOrdinal:b,startTime:a/fps,endTime:b/fps,endBoundary:(b+1)/fps};
    if(loop.enabled&&(pos<a||pos>b))move(a);
    reset();publish();
  }
  const clearWarning='将清除当前帧已保存的圈画，包括绘图工具添加的画面文字。文字标注会保留。清除后无法撤销。';
  function beginDrawing(key,kind='edit'){
    if(draft||deletion)return {status:'ignored'};
    const previous=key?notes.get(key):notes.get(recordKey());
    if(key&&previous?.clip!==id)return {status:'ignored'};
    halt(!previous);completion=null;
    if(previous)move(previous.frame.ordinal);
    const objects=structuredClone(previous?.objects||[]);
    const original=previous?.text?{id:previous.id,time:previous.time,text:previous.text}:null;
    draft={id:'draft-'+(++serial),kind,status:'editing',frameId:pos,frameOrdinal:pos,time:pos/fps,
      objects,original:JSON.stringify(objects),noteOriginal:original,noteChoices:original?[original]:[],
      noteText:original?.text||'',noteDirty:false,dirty:false,message:kind==='delete'?clearWarning:''};
    publish();return {status:'editing'};
  }
  function edit(patch){
    if(!draft||deletion||draft.clearPending||draft.kind==='delete')return false;
    const {objects=draft.objects,noteText=draft.noteText}=patch;
    const before=draft.noteOriginal?.text||'';
    const noteCleared=!!before.trim()&&!noteText.trim();
    const noteDirty=noteCleared||!!noteText.trim()&&noteText!==before;
    const dirty=noteDirty||JSON.stringify(objects)!==draft.original;
    draft={...draft,objects,noteText,noteCleared,noteDirty,dirty,message:''};
    if(live){
      if(dirty)memory.drafts.set(feature.id,memory.copy({id,pos,draft}));
      else memory.drafts.delete(feature.id);
    }
    publish();
    return true;
  }
  function cancel(){
    if(deletion)return false;
    draft=deletion=null;if(live)memory.drafts.delete(feature.id);
    publish();return {status:'cancelled'};
  }
  function requestDelete(key){
    const row=notes.get(key);
    if(!row||row.clip!==id||deletion||draft&&(!draft.noteCleared||key!==recordKey()))return {status:'ignored'};
    halt();completion=null;
    const warning=row.objects.length?'该帧圈画也会删除，无法撤销。':'删除后无法撤销。';
    deletion={id:++serial,fromDrawing:draft?.id,kind:'delete',status:'editing',original:row,
      time:row.time,text:row.text,message:'是否删除该标注？\n'+warning+
        (draft&&JSON.stringify(draft.objects)!==draft.original?'\n本次未保存的圈画修改将放弃。':'')};
    publish();return {status:'confirmation-required'};
  }
  async function save(confirmed=false){
    if(!draft||deletion)return {status:'ignored'};
    if(draft.kind!=='delete'&&!draft.noteDirty&&JSON.stringify(draft.objects)===draft.original){
      cancel();return {status:'saved'};
    }
    if(draft.noteCleared)return requestDelete(recordKey());
    const clearing=draft.kind==='delete'||!draft.objects.length&&draft.original!=='[]';
    if(!confirmed&&clearing){
      if(draft.kind!=='delete'){
        draft={...draft,clearPending:true,message:clearWarning};
        publish();
      }
      return {status:'confirmation-required'};
    }
    if(queued||displayed!==pos||video.readyState<2||video.seeking){draft={...draft,message:'正在定位画面，请稍后保存。'};publish();return {status:'failed'}}
    const text=draft.noteText.trim()||draft.objects.find(o=>o.kind==='text'&&o.text.trim())?.text.trim()||'第'+(pos+1)+'帧';
    put(pos,text,clearing?[]:structuredClone(draft.objects),thumbnail(canvas));
    if(clearing)completion={id:++serial,text:'圈画已清除，文字保留。'};
    cancel();refresh();return {status:'saved'};
  }
  const noop=()=>{};
  const player={
    snapshot,timelineFrames:()=>frames[id],timelineTimes:()=>Float64Array.from(frames[id],f=>f.time),
    annotationFrame:t=>frameAt(t).ordinal,loopFrameAt:frameAt,hasDrawingDraft:()=>!!draft,
    memorySnapshot:()=>null,cacheCoverageSnapshot:()=>null,
    play,pause,toggle:()=>running?pause():play(),seek,step:n=>seek(0,{index:clamp(pos+n,start(),end())}),
    setPlaybackRate(n){rate=clamp(n,.1,4);if(live)video.playbackRate=rate;reset();publish();return {status:'applied'}},
    applyLoopRange({startOrdinal:a,endOrdinal:b}){
      if(b<=a)return {status:'ignored'};
      range(a,b);move(a);play();return {status:'applied'};
    },
    setLoopEnabled(on){if(loop.valid)range(loop.startOrdinal,loop.endOrdinal,on)},
    clearLoop(){loop={valid:false,enabled:false};reset();publish()},
    setCommentsVisible:noop,refreshComments:noop,prioritizeRecords:noop,
    seekComment(k){const n=notes.get(k);if(n)return seek(n.time)},
    beginDrawing:async(...args)=>beginDrawing(...args),setDrawingObjects:objects=>edit({objects:structuredClone(objects)}),
    setDrawingNote:noteText=>edit({noteText}),
    touchDrawing(){if(draft&&!draft.dirty&&!deletion){draft={...draft,dirty:true};publish()}},
    cancelDrawing:cancel,saveDrawing:()=>save(),
    async confirmDrawingClear(key){
      if(draft?.id!==key||!(draft.clearPending||draft.kind==='delete'))return {status:'superseded'};
      return save(true);
    },
    cancelDrawingClear(){
      if(!draft?.clearPending)return false;
      draft={...draft,clearPending:false,message:''};publish();return true;
    },
    deleteComment:async key=>requestDelete(key),
    cancelComment(){deletion=null;publish();return {status:'cancelled'}},
    async confirmCommentDelete(key){
      if(!deletion||deletion.id!==key||deletion.fromDrawing!==draft?.id)return {status:'superseded'};
      const row=deletion.original;
      notes.delete(row.id);deletion=null;
      completion={id:++serial,text:row.objects.length?'文字与圈画已删除。':'标注已删除。'};
      cancel();refresh();return {status:'saved'};
    },
    setDrawingsVisible(value){shown=value;publish()},
    setDrawingStyles(value){styles=value;publish();return Promise.resolve(value)},
    setDrawingToolbar:async value=>{prefs.drawingToolbar=value;publish()},
    setPlaybackSettings,clearOtherCaches:unsupported
  };
  async function unsupported(){throw Error('请在 Windows 独立版中使用此功能。')}
  async function openMedia(key,t=0,n){
    if(!clips[key]||draft||deletion)return {status:'ignored'};
    halt();
    if(id!==key){id=key;clip=clips[key];load()}
    rate=1;completion=null;loop={valid:false,enabled:false};epoch++;
    pos=frameAt(t,{ordinal:n}).ordinal;refresh();request();return {status:'ready'};
  }
  const host=window.framilo={
    player,initialAppearance:'dark',initialize:async()=>snapshot(),subscribe:fn=>{update=fn},
    playbackPreferences:()=>({...options}),configurePlayback,previewVolume:setVolume,
    proxyUsage:()=>0,proxyAction:unsupported,chooseImport:unsupported,exportAnnotations:unsupported,cancelImport:noop,
    onDrop:fn=>{drop=fn},onLibraryChanged:fn=>{changed=fn},
    onWindow:fn=>{windowState=fn;fn({fullscreen:false,minimized:false})},
    onOpenProgress:noop,onSameName:noop,onClose:noop,setAppearance:async()=>{},
    windowAction:async action=>{
      if(action==='fullscreen'){wide=!wide;config.expand(wide);windowState({fullscreen:wide,minimized:false})}
      if(action==='minimize')config.close();
    },
    close:async()=>config.close(),isReady:()=>true,
    library:async()=>library(),refreshLibrary:async()=>library(),
    preview:async(key,record)=>preview(key,record),
    parkPlayer:async()=>pause(),resumePlayer:async()=>({status:'ready'}),openMedia,
    chooseVideo:unsupported,paths:()=>({dataRoot:'仅当前网页',cacheRoot:'仅当前网页'}),changeDirectory:unsupported,clearVideoCaches:unsupported,
    organize:async(key,patch)=>{const row=rows.find(r=>r.id===key);if(row)row.favorite=!!patch.favorite},
    removeVideo:unsupported,uiFailed:async()=>config.failed(),
    async uiReady(){
      seedRecords();
      refresh();
      drop({status:'ready'});
      load();
      if(live){
        const saved=memory.drafts.get(feature.id);
        if(saved?.id===id){move(saved.pos);draft=saved.draft;publish()}
      }
      function clearExample(n){
        if(live)return;
        if(draft)cancel();
        notes.delete(id+'-'+n);refresh();
      }
      const demo=live?null:window.createShowcaseDemo({feature,id,move,player,clearExample,config});
      let last=0;
      function tick(now){
        if(!config.record)requestAnimationFrame(tick);
        if(!config.active()){last=0;return}
        const dt=last?Math.min(now-last,150):0;
        last=now;
        if(demo)demo(dt);
        if(running){
          time+=dt;
          const next=advance(origin,time,rate,[start(),end()],loop.enabled);
          if(next!==pos)move(next);
          if(!loop.enabled&&next===end())pause();
        }
      }
      if(demo)demo(0);
      if(!live){
        if(config.record)config.advance=tick;
        else requestAnimationFrame(tick);
      }
      if(live){
        config.suspend=()=>{
          if(wide)host.windowAction('fullscreen');
          if(running)pause();
        };
        const screen=document.getElementById('screen');
        screen.tabIndex=-1;
        window.addEventListener('keydown',e=>{
          if(e.key!=='Escape'||e.defaultPrevented||draft)return;
          if(wide)host.windowAction('fullscreen');else config.close();
        });
      }
    }
  };
})();

;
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
