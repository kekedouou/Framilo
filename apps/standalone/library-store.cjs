'use strict';
// One bounded, versioned local index. No Eagle access, cache or renderer logic.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { isDeepStrictEqual } = require('node:util');
const contract = require('./runtime/standalone-contract.cjs');
const { findNearbyVideo, locateVideos, isEagleVideo } = require('./media-locator.cjs');
const sameStamp = (a,b) => ['dev','ino','size','mtimeMs','ctimeMs'].every(key => a[key] === b[key]);
const equalPath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const uuid = () => crypto.randomUUID();
function safePath(io, file, directory = false) {
  const absolute = path.resolve(file), stat = io.lstatSync(absolute);
  if (stat.isSymbolicLink() || !equalPath(io.realpathSync(absolute), absolute) || (!directory && stat.nlink !== 1)) throw Error('路径经过链接，未操作数据。');
  if (directory ? !stat.isDirectory() : !stat.isFile()) throw Error('数据路径类型无效。');
  // realpath does not detect an ancestor junction that happens to point to itself.
  for (let parent = path.dirname(absolute); parent !== path.dirname(parent); parent = path.dirname(parent)) {
    if (io.lstatSync(parent).isSymbolicLink()) throw Error('父路径经过链接，未操作数据。');
  }
  return stat;
}
function ensureRoot(io, root) {
  let ancestor = root;
  while (!io.existsSync(ancestor)) {
    const parent=path.dirname(ancestor);
    if(parent===ancestor)throw Error('存储设备不可用，请检查路径。');
    ancestor=parent;
  }
  safePath(io, ancestor, true); io.mkdirSync(root, { recursive: true }); safePath(io, root, true);
}
async function fingerprint(filePath, signal, onProgress, onVerified) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || filePath.includes('\0')) throw Error('请选择有效的本地视频路径。');
  const file = path.resolve(filePath), first = safePath(fs, file);
  const sha256 = await require('./runtime/file-digest.cjs').fileDigest(file, () => signal?.throwIfAborted(),
    loaded => onProgress?.({ loaded, total: first.size }));
  const last = safePath(fs, file);
  if (!sameStamp(first, last)) throw Error('读取期间视频内容发生变化，请重新打开。');
  const source = { filePath: file, name: path.basename(file), sha256, bytes: last.size };
  onVerified?.(source, last);
  return source;
}
const localPath = value => typeof value === 'string' && path.isAbsolute(value) &&
  (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(value)) && !value.includes('\0');
const unavailablePath = error => ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ENODEV', 'EBUSY'].includes(error.code);
const liveNotes = row => row.records.some(note => !note.deleted);
const folderSlots = ['folder-slot-1', 'folder-slot-2', 'folder-slot-3'];
function galleryFolders(categories) {
  const known = new Set(categories.map(category => category.id));
  const legacy = categories.filter(category => !folderSlots.includes(category.id));
  return folderSlots.map(slot => known.has(slot) ? slot : legacy.shift()?.id || slot);
}
function removalToken(row) {
  return crypto.createHash('sha256').update(JSON.stringify([row.id,row.filePath,row.sha256,row.favorite,row.categoryId,
    row.hiddenFromGallery, row.eagleSource, row.records.map(note => [note.id,note.revision])])).digest('hex');
}
function keptInGallery(row) {
  return row.favorite || row.categoryId || row.kept && liveNotes(row) ||
    (row.eagleSource === undefined && isEagleVideo(row.filePath)
      ? row.records.some(note => !note.deleted && note.objects.length && !note.id.startsWith('eagle-drawing-'))
      : !row.eagleSource && liveNotes(row));
}
function verifyDirectory(io, root, binding) {
  const stat = safePath(io, root, true);
  if (binding) {
    const {dev, ino} = io.lstatSync(root,{bigint:true});
    if (!equalPath(path.resolve(root), path.resolve(binding.dataRoot)) ||
        String(dev) !== binding.volume || String(ino) !== binding.directoryId)
      throw Error('标注目录身份已变化，请核对原磁盘后重试。');
  }
  return stat;
}
function createLibraryStore({ root, io = fs, opened = new Set(), proxies, binding } = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw Error('数据根目录必须是绝对路径。');
  root = path.resolve(root);
  if (binding) verifyDirectory(io, root, binding);
  else ensureRoot(io, root);
  let initializing = binding?.initializing === true;
  const file = path.join(root, 'library.json'), lock = path.join(root, 'library.lock');
  const initial = { format: contract.FORMAT, version: contract.VERSION, id: binding?.libraryId || uuid(), revision: 0, media: [], categories: [], lastOpened: null };
  let pendingRelease = null;
  function releaseWrites() { if (pendingRelease) { pendingRelease(); pendingRelease = null; } }
  function snapshot() {
    verifyDirectory(io, root, binding);
    let stat;
    try { stat = safePath(io, file); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (binding && !initializing) throw Error('原标注索引缺失，未创建替代库。');
      return contract.clone(initial);
    }
    if (stat.size > contract.MAX_BYTES) throw Error('索引超过8MiB容量，原件保留。');
    let value;
    try { value = JSON.parse(io.readFileSync(file, 'utf8')); } catch (_) { throw Error('标注索引损坏，原件保留，未覆盖。'); }
    if (binding && value?.id !== binding.libraryId) throw Error('标注库身份已变化，未操作替代库。');
    return contract.clone(contract.document(value));
  }
  function gallery(state = snapshot()) {
    state.folders = galleryFolders(state.categories);
    state.media = state.media.flatMap(row => row.hiddenFromGallery ? [] : (keptInGallery(row) || proxies?.pinned(row)) ? [row] : opened.has(row.id) ? [{ ...row, transient: true }] : []);
    for (const row of state.media) {
      row.managedByEagle = !!row.eagleSource || isEagleVideo(row.filePath);
      row.removalToken = removalToken(row);
      if(proxies)row.proxy=proxies.view(row);
    }
    if (!state.media.some(row => row.id === state.lastOpened)) state.lastOpened = null;
    return state;
  }
  function mutate(change) {
    releaseWrites();
    verifyDirectory(io, root, binding);
    let release = null, temporary = null, fd, published = false, failure = null;
    try {
      release = require('./write-lease.cjs').acquire({ root, io });
      const state = snapshot(), result = change(state);
      state.revision++; contract.document(state);
      const bytes = Buffer.from(JSON.stringify(state)), token = crypto.createHash('sha256').update(bytes).digest('hex');
      temporary = path.join(root, 'library-' + uuid() + '.next');
      fd = io.openSync(temporary, 'wx'); io.writeFileSync(fd, bytes); io.fsyncSync(fd); io.closeSync(fd); fd = undefined;
      safePath(io, temporary);
      if (crypto.createHash('sha256').update(io.readFileSync(temporary)).digest('hex') !== token) throw Error('写入读回不一致，未切换索引。');
      if (binding) {
        verifyDirectory(io, root, binding);
        if (initializing) {
          if (io.existsSync(file)) throw Error('标注索引已变化，未覆盖。');
        } else {
          const latest = snapshot();
          if (latest.revision !== state.revision - 1) throw Error('标注库已更新，请重新打开。');
        }
      } else if (io.existsSync(file)) safePath(io, file);
      io.renameSync(temporary, file); temporary = null; published = true;
      try {
        const readback = snapshot();
        if (JSON.stringify(readback) !== bytes.toString()) throw Error('提交读回不一致。');
      } catch (error) { throw Object.assign(Error('保存结果尚未确认：' + error.message), { code: 'SAVE_UNKNOWN' }); }
      return contract.clone(result === undefined ? state : result);
    } catch (error) { failure = error; throw error; } finally {
      let cleanupFailure = null;
      try {
        if (fd !== undefined) io.closeSync(fd);
        // Only this transaction's exclusive temporary file is eligible for cleanup.
        if (temporary && io.existsSync(temporary)) { safePath(io, temporary); io.unlinkSync(temporary); }
      } catch (error) { cleanupFailure = error; if (failure) failure.message += '；临时文件保留：' + error.message; }
      if (release) try { release(); } catch (error) {
        pendingRelease = release;
        if (!failure) throw Object.assign(Error('保存结果尚未确认，写锁清理待重试：' + error.message), { code: published ? 'SAVE_UNKNOWN' : 'LOCK_CLEANUP_FAILED' });
      }
      if (cleanupFailure && !failure) throw cleanupFailure;
    }
  }
  function media(state, mediaId) { contract.id(mediaId); const value = state.media.find(m => m.id === mediaId); if (!value) throw Error('视频索引不存在。'); return value; }
  function canReadPath(row) {
    try { return !!row.filePath && safePath(io,row.filePath).size === row.bytes; }
    catch (_) { return false; }
  }
  function sameVideo(row, source) { return row.sha256 === source.sha256 && row.bytes === source.bytes; }
  const verifiedFiles = new Map();
  function verifiedHash(filePath, stat) {
    const prior = verifiedFiles.get(filePath);
    if (prior && sameStamp(prior.stamp, stat)) return prior.source.sha256;
  }
  async function inspectFile(filePath, { signal, onProgress, onVerified } = {}) {
    signal?.throwIfAborted();
    const prior = verifiedFiles.get(filePath);
    if (prior && sameStamp(prior.stamp, safePath(io, filePath))) {
      onVerified?.(prior.source, prior.stamp);
      return prior;
    }
    let stamp;
    const source = await fingerprint(filePath, signal, onProgress, (value, observed) => {
      stamp = observed;
      onVerified?.(value, observed);
    });
    const checked = { source, stamp };
    verifiedFiles.set(filePath, checked);
    if (verifiedFiles.size > 48) verifiedFiles.delete(verifiedFiles.keys().next().value);
    return checked;
  }
  function registerVerified({ source, stamp }, { signal, expected, track = true, eagleSource = false, separate = false } = {}) {
    if (expected && !sameVideo(expected, source)) throw Object.assign(Error('原视频内容已变化。'), { code:'VIDEO_CHANGED' });
    if (signal?.aborted) throw Object.assign(Error('打开已取消。'), { name:'AbortError' });
    if (!sameStamp(stamp,safePath(io,source.filePath))) throw Error('视频在关联前发生变化，请重新打开。');
    const row = mutate(state => {
      const atPath = state.media.filter(row => row.filePath && equalPath(row.filePath,source.filePath));
      let found = atPath.find(row => sameVideo(row,source));
      if (expected?.id) {
        const previous = media(state,expected.id);
        if (found && found.id !== previous.id) throw Error('此路径已关联另一个视频，未合并标注。');
        if (!sameVideo(previous,source) || previous.filePath !== expected.filePath) throw Error('视频关联已变化，请重新打开。');
        found = previous;
      } else if (!found && track && !separate && !isEagleVideo(source.filePath)) {
        const matches = state.media.filter(row => row.records.length && sameVideo(row,source) &&
          !isEagleVideo(row.filePath) && !canReadPath(row));
        if (matches.length === 1) found = matches[0];
      }
      for (const row of atPath) if (!sameVideo(row,source)) row.missing = true;
      if (!found) {
        found = { id:uuid(), ...source, missing:false, favorite:false, categoryId:null, records:[], eagleSource };
        state.media.push(found);
      } else Object.assign(found, source, { missing:false });
      if (track) { delete found.hiddenFromGallery; state.lastOpened = found.id; found.lastViewedAt = Date.now(); }
      return found;
    });
    if (track) opened.add(row.id);
    return row;
  }
  async function register(filePath, options = {}) {
    return registerVerified(await inspectFile(filePath, options), options);
  }
  async function openRegistered(id, options = {}) {
    const state = snapshot(), row = media(state,id);
    const constrained = { ...options, expected:row };
    if (row.filePath) {
      let verified;
      try { verified = await inspectFile(row.filePath,options); }
      catch (error) {
        if (error.name === 'AbortError' || !unavailablePath(error)) throw error;
      }
      if (verified && sameVideo(row,verified.source)) return registerVerified(verified,constrained);
      if (localPath(row.filePath) && !isEagleVideo(row.filePath)) {
        const claimed = state.media.filter(other => other.id !== row.id && other.filePath).map(other => other.filePath);
        const found = await findNearbyVideo(row, { claimed, signal:options.signal, inspect: candidate => inspectFile(candidate,options) });
        if (found) return registerVerified(found,constrained);
      }
    }
    if (options.signal?.aborted) throw Object.assign(Error('打开已取消。'), {name:'AbortError'});
    if (!row.missing) mutate(current => {
      const existing = media(current,id);
      if (existing.filePath === row.filePath && existing.sha256 === row.sha256) existing.missing = true;
    });
    return null;
  }
  function relinkVerified(row, { source, stamp }) {
    if (!sameStamp(stamp, safePath(io,source.filePath))) throw Error('视频在关联前发生变化，请重新定位。');
    return mutate(state => {
      const found = media(state, row.id);
      if (found.filePath !== row.filePath || !sameVideo(found, source)) throw Error('视频内容或关联已变化，未更改关联。');
      if (state.media.some(m => m.id !== row.id && !m.missing && equalPath(m.filePath, source.filePath))) throw Error('此路径已关联另一个视频，未合并标注。');
      Object.assign(found, source, { missing: false }); return found;
    });
  }
  async function relink(mediaId, filePath, { signal } = {}) {
    const row = media(snapshot(), mediaId);
    const checked = await inspectFile(filePath, { signal });
    signal?.throwIfAborted();
    return relinkVerified(row, checked);
  }
  async function locate(mediaId, directory, { signal } = {}) {
    const state = snapshot(), row = media(state, mediaId);
    safePath(io, directory, true);
    const claimed = state.media.filter(other => other.id !== row.id && !other.missing).map(other => other.filePath);
    const found = await locateVideos(row, { directory, claimed, signal, inspect: file => inspectFile(file, { signal }) });
    if (signal?.aborted) return { status: 'cancelled' };
    if (!found) return { status: 'limited' };
    if (!found.length) return { status: 'missing' };
    if (found.length > 1) return { status: 'choose', files: found.map(item => item.source.filePath) };
    return { status: 'linked', row: relinkVerified(row, found[0]) };
  }
  async function refreshAvailability() {
    // Availability is a filesystem observation; full content validation occurs on opening/relinking.
    const checked = snapshot();
    const unavailable = new Map();
    for (const row of checked.media) {
      if (row.missing) continue;
      try { if (safePath(io, row.filePath).size === row.bytes) continue; } catch (_) {}
      unavailable.set(row.id, row.filePath);
    }
    if (!unavailable.size) return checked;
    return mutate(state => {
      for (const row of state.media) {
        if (unavailable.has(row.id) && unavailable.get(row.id) === row.filePath) row.missing = true;
      }
    });
  }
  function saveRecord(mediaId, value, expectedRevision) {
    contract.fields(value, ['id', 'frame', 'text', 'objects']);
    return mutate(state => {
      const row = media(state, mediaId), old = row.records.find(n => n.id === value.id);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== (old?.revision || 0)) throw Error('标注修订已变化，草稿保留。');
      if (old?.deleted) throw Error('标注已删除，不能静默恢复。');
      const next = contract.record({ ...contract.clone(value), ...(old?.drawingId ? { drawingId: old.drawingId } : {}), revision: expectedRevision + 1, deleted: false });
      if (old) row.records[row.records.indexOf(old)] = next; else row.records.push(next); return next;
    });
  }
  function deleteRecord(mediaId, recordId, expectedRevision, context) {
    return mutate(state => {
      const row = media(state, mediaId), old = row.records.find(n => n.id === recordId);
      if (!old || old.revision !== expectedRevision) throw Error('标注修订已变化，未删除。');
      if (old.deleted) return old;
      const checkedFrame = context?.validate?.(row);
      if (context?.frames?.length) {
        const frames = context.frames, model = require('./runtime/drawing-model.js');
        const duration = checkedFrame?.duration ?? row.duration ?? Infinity;
        const ordinal = checkedFrame?.ordinal ?? model.frameIndex(frames, old.frame.time, duration);
        const shared = row.records.some(n => n !== old && !n.deleted && n.text.trim() &&
          model.frameIndex(frames, n.frame.time, duration) === ordinal);
        const clearFrame = ordinal >= 0 && !shared && context.impact !== 'text';
        if (old.objects.length && (!clearFrame || !displayFrame(old, frames))) {
          // Retain shared vectors and legacy geometry that the user could
          // not see on this source frame when confirming text deletion.
          row.records.push(contract.record({ id:uuid(), drawingId:groupId(old), frame:contract.clone(old.frame),
            text:'', objects:contract.clone(old.objects), revision:1, deleted:false }));
        }
        if (clearFrame) {
          for (const note of row.records) {
            if (note !== old && !note.deleted && !note.text.trim() && note.objects.length && displayFrame(note, frames)?.ordinal === ordinal) {
              note.deleted = true; note.revision++;
            }
          }
        }
      }
      old.deleted = true; old.revision++; return old;
    });
  }
  function applyEagleRecord(mediaId, recordId, note, expectedRevision) {
    return mutate(state => {
      const row = media(state, mediaId), current = row.records.find(record => record.id === recordId);
      if ((current?.revision ?? null) !== expectedRevision) throw Error('独立版标注已变化，请重新确认。');
      if (current?.objects.length && (!note || note.time !== current.frame.time)) {
        const copyId = 'vector-' + crypto.createHash('sha256').update(current.id + ':' + current.revision).digest('hex').slice(0, 40);
        row.records.push({ ...contract.clone(current), id: copyId, text: '', revision: 1, deleted: false });
      }
      const frame = current && (!note || note.time === current.frame.time) ? current.frame :
        { ordinal: null, id: null, ptsTicks: null, timeBase: null, time: note.time };
      const next = contract.record({ id: recordId, frame, text: note?.text ?? current?.text ?? '',
        objects: note && current && frame === current.frame ? current.objects : [], revision: (current?.revision ?? 0) + 1, deleted: !note,
        ...(note && current?.drawingId && frame === current.frame ? { drawingId: current.drawingId } : {}) });
      if (current) row.records[row.records.indexOf(current)] = next; else row.records.push(next);
      return next;
    });
  }
  function markEagleSource(id) {
    const row = media(snapshot(), id);
    if (row.eagleSource === true) return row;
    return mutate(state => {
      const current = media(state, id);
      // Keep deliberate standalone marks when a previously local video joins Eagle.
      if (keptInGallery({ ...current, favorite: false, categoryId: null })) current.kept = true;
      current.eagleSource = true;
      return current;
    });
  }
  function importEagleDrawings(mediaId, groups, { restore = false } = {}) {
    require('./runtime/drawing-store.cjs').validateRecords(groups);
    const source = media(snapshot(), mediaId);
    const drawingId = group => 'eagle-drawing-' + crypto.createHash('sha256').update(group.id).digest('hex').slice(0, 40);
    const pending = groups.filter(group => !source.records.some(n => n.id === drawingId(group) && !(restore && n.deleted)));
    if (!pending.length) return 0;
    return mutate(state => {
      const row = media(state, mediaId);
      for (const group of pending) {
        if (group.sourceSha256 !== row.sha256) throw Error('视频内容已变化，原圈画保留。');
        const recordId = drawingId(group);
        const old = row.records.find(n => n.id === recordId);
        if (old && !(restore && old.deleted)) continue;
        const note = contract.record({ id: recordId, drawingId: groupId({id:recordId}), frame: { ordinal: group.frameOrdinal, id: group.frameId,
          time: group.time, ptsTicks: null, timeBase: null }, text: '', objects: group.objects, revision: (old?.revision || 0) + 1, deleted: false });
        if (old) row.records[row.records.indexOf(old)] = note;
        else row.records.push(note);
      }
      return pending.length;
    });
  }
  function displayFrame(record, frames) {
    const stored = record.frame;
    if (!frames) return stored;
    const onTime = entry => entry && Math.abs(entry.time - stored.time) < .000001;
    const retained = onTime(frames[stored.ordinal]);
    const ordinal = retained ? stored.ordinal : require('./runtime/frame-index.cjs').nearestFrame(frames, stored.time);
    const frame = frames[ordinal];
    if (!retained && (onTime(frames[ordinal-1]) || onTime(frames[ordinal+1]))) return null;
    return frame && Math.abs(frame.time - stored.time) < .000001 ?
      { ordinal, id: frame.id, time: frame.time, ptsTicks: frame.ptsTicks ?? null, timeBase: frame.timeBase ?? null } : null;
  }
  const groupId = note => note.drawingId || 'drawing-' + crypto.createHash('sha256').update(note.id).digest('hex').slice(0, 40);
  function drawingDocument(mediaId, sourceSha256, state = snapshot(), frames) {
    const row = media(state, mediaId);
    if (row.sha256 !== sourceSha256) throw Error('视频身份不一致。');
    const owned = row.records.filter(n => !n.deleted && n.objects.length);
    const records = owned.flatMap(note => {
      const frame = displayFrame(note, frames);
      if (!frame) return [];
      const nativeLinks = note.text ? [{ id: note.id, time: note.frame.time }] : [];
      return [{ id: groupId(note), sourceSha256, frameId: frame.id, frameOrdinal: frame.ordinal, time: frame.time,
        nativeId: nativeLinks[0]?.id ?? null, nativeTime: nativeLinks[0]?.time ?? null, nativeLinks, objects: contract.clone(note.objects) }];
    });
    // Text and vectors share a row. Saving this editor's text advances the row
    // revision, while the vector transaction only owns geometry and its links.
    // Include undisplayed legacy frames too, so competing vector edits conflict.
    const vectorState = owned.map(note => [note.id, groupId(note), note.frame, !!note.text, note.objects]);
    return { records, token: crypto.createHash('sha256').update(JSON.stringify(vectorState)).digest('hex') };
  }
  function saveDrawings(mediaId, sourceSha256, groups, expectedToken, frames, duration) {
    require('./runtime/drawing-store.cjs').validateRecords(groups);
    return mutate(state => {
      if (drawingDocument(mediaId, sourceSha256, state, frames).token !== expectedToken) throw Error('圈画已变化，草稿保留。');
      const row = media(state, mediaId), updated = new Map();
      const model = require('./runtime/drawing-model.js');
      for (const group of groups) {
        const links = group.nativeLinks || (group.nativeId ? [{ id: group.nativeId, time: group.nativeTime }] : []);
        const match = note => {
          const frame = displayFrame(note, frames);
          return frame && frame.ordinal === group.frameOrdinal && frame.id === group.frameId && frame.time === group.time;
        };
        let note = row.records.find(n => !n.deleted && n.objects.length && groupId(n) === group.id);
        if (note && !match(note)) throw Error('圈画对应的源帧已变化。');
        if (!note) note = row.records.find(n => !n.deleted && !n.objects.length && n.frame.ordinal !== null && match(n) && links.some(l => l.id === n.id && l.time === n.frame.time));
        if (group.sourceSha256 !== sourceSha256 || note && updated.has(note.id)) throw Error('圈画与文字源帧关联不一致。');
        if (!note) {
          const frame = frames?.[group.frameOrdinal];
          if (!frame || frame.id !== group.frameId || frame.time !== group.time || links.some(link => !row.records.some(n =>
            !n.deleted && n.id === link.id && n.frame.time === link.time && model.frameIndex(frames, link.time, duration) === group.frameOrdinal)))
            throw Error('圈画与文字源帧关联不一致。');
          note = contract.record({ id: uuid(), drawingId: group.id, frame: { ordinal:group.frameOrdinal,
            id:frame.id, time:frame.time, ptsTicks:frame.ptsTicks ?? null, timeBase:frame.timeBase ?? null },
            text:'', objects:[], revision:1, deleted:false });
          row.records.push(note);
        }
        updated.set(note.id, group);
      }
      for (const note of row.records) {
        if (note.deleted || note.objects.length && !displayFrame(note, frames)) continue;
        const group = updated.get(note.id), objects = group?.objects || [];
        if (JSON.stringify(objects) !== JSON.stringify(note.objects) || group && note.drawingId !== group.id) {
          note.objects = contract.clone(objects);
          if (group) note.drawingId = group.id;
          if (objects.length) row.kept = true;
          note.revision++;
        }
      }
      return drawingDocument(mediaId, sourceSha256, state, frames);
    });
  }
  function organize(mediaId, patch) {
    if (!patch || Object.keys(patch).some(k => !['favorite', 'categoryId'].includes(k))) throw Error('未知管理操作。');
    return mutate(state => {
      const row = media(state, mediaId);
      if (!patch.favorite && folderSlots.includes(patch.categoryId) && !state.categories.some(category => category.id === patch.categoryId)) {
        if (!galleryFolders(state.categories).includes(patch.categoryId)) throw Error('文件夹已变化，请重新选择。');
        state.categories.push({ id: patch.categoryId, name: '文件夹 ' + (folderSlots.indexOf(patch.categoryId) + 1) });
      }
      Object.assign(row, patch);
      if (patch.favorite) row.categoryId = null;
      else if (patch.categoryId != null) row.favorite = false;
      return row;
    });
  }
  const importedRow = (state, id) => state.media.find(row => row.id === id || row.importIds?.includes(id));
  function rowAtImportedPath(state, imported, file) {
    if (!file) return null;
    return state.media.find(row => row.filePath && equalPath(row.filePath, file) && sameVideo(row, imported));
  }
  async function importWithPaths(incoming, expectedRevision, { signal, protect } = {}) {
    const state = snapshot();
    if (expectedRevision !== undefined && expectedRevision !== state.revision) throw Error('标注库已变化，请重新检查标注包。');
    const verified = new Map(), byPath = new Map();
    for (const imported of incoming) {
      const previous = importedRow(state, imported.id) || rowAtImportedPath(state, imported, imported.filePath);
      for (const candidate of new Set([previous?.filePath, imported.filePath])) {
        if (signal?.aborted) throw Object.assign(Error('导入已取消。'), { name: 'AbortError' });
        if (!localPath(candidate)) continue;
        try {
          if (safePath(io, candidate).size !== imported.bytes) continue;
          if (!byPath.has(candidate)) byPath.set(candidate, await inspectFile(candidate, { signal }));
          const match = byPath.get(candidate);
          if (sameVideo(imported, match.source)) { verified.set(imported.id, match); break; }
        } catch (error) {
          if (error.name === 'AbortError') throw error;
        }
      }
    }
    signal?.throwIfAborted();
    protect?.();
    return importMedia(incoming, { expectedRevision: state.revision, verified });
  }
  function importMedia(incoming, { preview = false, expectedRevision, verified = new Map() } = {}) {
    const merge = state => {
      if (expectedRevision !== undefined && state.revision !== expectedRevision) throw Error('标注库已变化，请重新检查标注包。');
      let added = 0, restored = 0, conflicts = 0, skipped = 0, linked = 0, missing = 0;
      for (const imported of incoming) {
        const notes = imported.records.filter(note => !note.deleted);
        skipped += imported.records.length - notes.length;
        if (!notes.length) continue;
        let row = importedRow(state, imported.id);
        if (row && (row.sha256 !== imported.sha256 || row.bytes !== imported.bytes)) throw Error('视频身份与内容冲突，整包未导入。');
        let match = verified.get(imported.id);
        if (match) {
          try { if (!sameStamp(match.stamp, safePath(io, match.source.filePath))) match = null; }
          catch (_) { match = null; }
        }
        const atPath = rowAtImportedPath(state, imported, match?.source.filePath || imported.filePath);
        if (!row) row = atPath;
        else if (match && atPath && row.id !== atPath.id) match = null;
        if (!row) {
          row = { ...contract.clone(imported), filePath: localPath(imported.filePath) ? imported.filePath : null,
            missing: true, favorite: false, categoryId: null, records: [] };
          state.media.push(row);
        }
        if (row.id !== imported.id && !row.importIds?.includes(imported.id)) (row.importIds ||= []).push(imported.id);
        if (!preview) {
          if (match) Object.assign(row, match.source, { missing: false });
          else if (row.filePath === imported.filePath || !canReadPath(row)) row.missing = true;
        }
        for (const note of notes) {
          const current = row.records.find(n => n.id === note.id);
          if (!current) { row.records.push(contract.clone(note)); added++; }
          else if (current.deleted) {
            row.records[row.records.indexOf(current)] = { ...contract.clone(note), revision: current.revision + 1 };
            restored++;
          }
          else if (current.text === note.text && current.drawingId === note.drawingId &&
            isDeepStrictEqual(current.frame, note.frame) && isDeepStrictEqual(current.objects, note.objects)) skipped++;
          else {
            const conflictId = 'conflict-' + crypto.createHash('sha256').update(JSON.stringify(note)).digest('hex').slice(0, 40);
            if (row.records.some(n => n.id === conflictId)) { skipped++; continue; }
            row.records.push({ ...contract.clone(note), id: conflictId, ...(note.drawingId ? { drawingId: 'drawing-' + conflictId.slice(9) } : {}) }); conflicts++;
          }
        }
        if (liveNotes(row)) {
          row.kept = true;
          if (row.missing) missing++;
          else linked++;
        }
      }
      contract.document(state);
      return { status: preview ? 'preview' : 'imported', added, restored, conflicts, skipped, revision: state.revision, media: incoming.length, linked, missing };
    };
    return preview ? merge(snapshot()) : mutate(merge);
  }
  function createCategory(name) {
    return mutate(state => { const category = { id: uuid(), name: typeof name === 'string' ? name.trim() : name }; state.categories.push(category); return category; });
  }
  function renameCategory(categoryId, name) {
    return mutate(state => { const c = state.categories.find(c => c.id === categoryId); if (!c) throw Error('分类不存在。'); c.name = typeof name === 'string' ? name.trim() : name; return c; });
  }
  function removeCategory(categoryId) {
    return mutate(state => { if (!state.categories.some(c => c.id === categoryId)) throw Error('分类不存在。'); state.categories = state.categories.filter(c => c.id !== categoryId); for (const row of state.media) if (row.categoryId === categoryId) row.categoryId = null; });
  }
  snapshot();
  if (!io.existsSync(file)) mutate(() => {});
  initializing = false;
  function rememberDuration(id, duration) {
    if (!Number.isFinite(duration) || duration <= 0 || media(snapshot(), id).duration === duration) return;
    mutate(state => { media(state, id).duration = duration; });
  }
  function removeVideo(id, revision, token) {
    const removed = mutate(state => {
      const row = media(state, id);
      if (revision !== state.revision && token !== removalToken(row)) throw Error('视频记录已变化，请重新确认。');
      if (row.eagleSource || isEagleVideo(row.filePath)) {
        for (const note of row.records) {
          if (!note.objects.length) continue;
          note.objects = [];
          delete note.drawingId;
          if (!note.text) note.deleted = true;
          note.revision++;
        }
        row.hiddenFromGallery = true;
        row.favorite = false;
        row.categoryId = null;
        row.kept = false;
      } else state.media.splice(state.media.indexOf(row), 1);
      if (state.lastOpened === id) state.lastOpened = null;
      return true;
    });
    if (removed) opened.delete(id);
    return removed;
  }
  function clearMissingRecords(mediaId, expectedRevision) {
    const row = mutate(state => {
      if (state.revision !== expectedRevision) throw Error('视频列表已变化，请重新确认。');
      const row = media(state, mediaId); if (!row.missing) throw Error('仅可从失联视频列表清除记录。');
      for (const record of row.records) {
        if (!record.deleted) { record.deleted = true; record.revision++; }
        record.text = ''; record.objects = [];
      }
      row.cleared = true; row.kept = false; row.favorite = false; row.categoryId = null; if (state.lastOpened === row.id) state.lastOpened = null;
      return row;
    });
    opened.delete(mediaId);
    return row;
  }
  function restoreEagleSync(id) { return mutate(state => { delete media(state, id).cleared; }); }
  function dropTransient(ids) {
    if(!ids.size)return;
    mutate(state=>{
      state.media=state.media.filter(row=>{
        if(!ids.has(row.id)||keptInGallery(row)||proxies?.pinned(row))return true;
        opened.delete(row.id);
        if(state.lastOpened===row.id)state.lastOpened=null;
        // Keep sync tombstones and any notes which may belong to another host.
        return !!(row.records.length || row.eagleSource || row.hiddenFromGallery);
      });
    });
  }
  return Object.freeze({ root, snapshot, gallery, dropTransient, register, inspectSource: async file => (await inspectFile(file)).source, verifiedHash, openRegistered, relink, locate, refreshAvailability, saveRecord, deleteRecord, applyEagleRecord, markEagleSource, importEagleDrawings, restoreEagleSync, drawingDocument, saveDrawings, organize, createCategory, renameCategory, removeCategory, rememberDuration, removeVideo, importMedia, importWithPaths, clearMissingRecords, releaseWrites });
}
module.exports = { createLibraryStore, fingerprint, safePath, ensureRoot, verifyDirectory };
