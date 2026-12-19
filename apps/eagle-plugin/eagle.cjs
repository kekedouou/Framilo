'use strict';

// Only this adapter calls Eagle item/comment APIs. Never write library files.
const path = require('path');
const fs = require('fs');
function responseType(value) { return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value; }
function selectionError(code, message, diagnostics) {
  const error = new Error(message); error.code = code;
  error.diagnostics = { ...diagnostics, failureCode: code };
  return error;
}
function toolError(code, message) { const error = new Error(message); error.code = code; return error; }
const compatibilityHelp = '请使用 Eagle 4.0 Build 22 或更高版本，并重启 Eagle 后再打开 Framilo。';
function missingInterface(label) { return '当前 Eagle 缺少' + label + '接口。' + compatibilityHelp; }
function unsupportedVersion(api) {
  // These are synchronous SDK properties. Unknown metadata is not proof of an
  // old host; operation-specific capability checks remain authoritative.
  let version, build;
  try { const app = api && api.app; version = app && app.version; build = app && app.build; } catch (_) { return null; }
  if (typeof version !== 'string' || !/^\d+\.\d+(?:\.\d+)*$/.test(version)) return null;
  const [major, minor] = version.split('.').map(Number);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) return null;
  const number = typeof build === 'number' ? build : typeof build === 'string' && /^\d+$/.test(build) ? Number(build) : NaN;
  const knownBuild = Number.isSafeInteger(number) && number >= 0;
  if (major < 4 || major === 4 && minor === 0 && knownBuild && number < 22)
    return '当前 Eagle ' + version + (knownBuild ? ' Build ' + number : '') + ' 版本过低。Framilo 需要 Eagle 4.0 Build 22 或更高版本，请升级 Eagle 后重新打开。';
  return null;
}
async function discoverTools(eagleApi, options = {}) {
  const io = options.fs || fs;
  let module, installed, paths;
  try {
    module = eagleApi && eagleApi.extraModule && eagleApi.extraModule.ffmpeg;
    if (!module || typeof module.isInstalled !== 'function' || typeof module.getPaths !== 'function')
      throw toolError('TOOLS_API_UNAVAILABLE', missingInterface(' FFmpeg 工具读取'));
    // Public SDK wraps its internal module in asynchronous IPC calls. Await
    // both forms, preserving the receiver; never install or write to Eagle.
    installed = await module.isInstalled.call(module);
    if (installed === false) throw toolError('TOOLS_MISSING', 'Eagle 尚未安装 FFmpeg 模块，请先在 Eagle 中准备该模块后重试。');
    if (installed !== true) throw toolError('TOOLS_RESPONSE_INVALID', 'Eagle FFmpeg 安装状态返回异常。');
    paths = await module.getPaths.call(module);
  } catch (error) {
    if (error && error.code && String(error.code).startsWith('TOOLS_')) throw error;
    throw toolError('TOOLS_API_FAILED', '读取 Eagle FFmpeg 工具失败：' + String(error && error.message || error).slice(0, 512));
  }
  if (!paths || typeof paths !== 'object' || Array.isArray(paths)) throw toolError('TOOLS_RESPONSE_INVALID', 'Eagle FFmpeg 路径返回异常。');
  const result = {};
  for (const name of ['ffmpeg', 'ffprobe']) {
    let value;
    try { value = paths[name]; }
    catch (error) { throw toolError('TOOLS_PATH_INVALID', '读取 ' + name + ' 工具路径失败：' + String(error && error.message || error).slice(0, 512)); }
    if (typeof value !== 'string' || !value || value.includes('\0') || !path.isAbsolute(value))
      throw toolError('TOOLS_PATH_INVALID', name + ' 缺少有效的本地绝对路径。');
    const absolute = path.resolve(value);
    try {
      const stat = io.lstatSync(absolute);
      const canonical = io.realpathSync(absolute);
      const same = process.platform === 'win32' ? canonical.toLowerCase() === absolute.toLowerCase() : canonical === absolute;
      if (!stat.isFile() || stat.isSymbolicLink() || !same)
        throw new Error('不是普通文件，或路径经过链接');
    } catch (error) { throw toolError('TOOLS_FILE_INVALID', name + ' 工具文件不可用：' + String(error && error.message || error).slice(0, 512)); }
    result[name] = absolute;
  }
  return Object.freeze(result);
}
function createEagleAdapter(eagleApi, options = {}) {
  return Object.freeze({ captureSelected: settings => captureSelected(eagleApi, settings),
    drawingLibrary: () => libraryPath(eagleApi),
    drawingDeletion: scope => drawingDeletion(eagleApi, scope, options),
    discoverTools: () => discoverTools(eagleApi, options),
    readComments: (source, context) => readComments(eagleApi, source, context, options),
    saveComment: (proposal, settings) => saveComment(eagleApi, proposal, settings, options),
    verifyComment: attempt => verifyComment(eagleApi, attempt, options) });
}

// Read-only evidence: getById also hides trash, so an empty API response alone
// is never deletion proof. The item directory must be absent in a healthy,
// currently open library. Unknown layouts and filesystem failures retain data.
async function drawingDeletion(api, scope, options = {}) {
  const io = (options.fs || fs).promises;
  try {
    if (!scope || !/^[A-Za-z0-9_-]{1,256}$/.test(scope.itemId)) return null;
    const context = guardLibrary(api, scope.libraryPath);
    if (!api.item || typeof api.item.getById !== 'function') return null;
    const item = await commentDeadline(api.item.getById(scope.itemId), { ...options, commentTimeoutMs: options.maintenanceTimeoutMs || 1500 });
    guardLibrary(api, context);
    if (item !== null && item !== undefined) return null;
    async function directory(file) {
      const stat = await io.lstat(file), real = await io.realpath(file);
      if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(real, file)) throw Error('Uncertain library directory');
      return stat;
    }
    const images = path.join(context, 'images'), metadata = path.join(context, 'metadata.json');
    const library = await directory(context), container = await directory(images);
    const stat = await io.lstat(metadata);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return null;
    // Opening the root metadata proves readability without enumerating media.
    const handle = await io.open(metadata, 'r'); await handle.close();
    try { await io.lstat(path.join(images, scope.itemId + '.info')); return null; }
    catch (error) { if (error.code !== 'ENOENT') return null; }
    const after = await directory(images), end = await directory(context);
    guardLibrary(api, context);
    if (container.dev !== after.dev || container.ino !== after.ino || library.dev !== end.dev || library.ino !== end.ino) return null;
    return [context.toLowerCase(), library.dev, library.ino, container.dev, container.ino].join(':');
  } catch (_) { return null; }
}

function commentError(code, message) { const error = new Error(message); error.code = code; return error; }
function commentDeadline(work, options) {
  const ms = options.commentTimeoutMs || 15000;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(commentError('COMMENT_TIMEOUT', 'Eagle标注响应超时。')), ms);
    Promise.resolve(work).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}
function libraryPath(api) {
  const value = api && api.library && api.library.path;
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0'))
    throw commentError('COMMENT_LIBRARY_UNAVAILABLE', '无法确认当前素材库，标注操作已停止。');
  return path.resolve(value);
}
function samePath(a, b) { return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b; }
function guardLibrary(api, expected) {
  const current = libraryPath(api);
  if (expected && !samePath(current, expected)) throw commentError('COMMENT_LIBRARY_CHANGED', '素材库已变化，不能向原提案保存标注。');
  return current;
}
function cloneComments(value) {
  if (value === undefined) throw commentError('COMMENTS_API_UNAVAILABLE', missingInterface('标注读取'));
  if (!Array.isArray(value)) throw commentError('COMMENTS_INVALID', 'Eagle标注返回异常，未将它当作空列表。');
  const ids = new Set();
  // A stable time sort retains Eagle's item order for simultaneous comments.
  return Object.freeze(value.map(item => {
    const id = item && item.id, time = item && item.duration, text = item && item.annotation;
    if (typeof id !== 'string' || !id || ids.has(id) || !Number.isFinite(time) || time < 0 || typeof text !== 'string')
      throw commentError('COMMENTS_INVALID', 'Eagle标注缺少可靠的ID、时间或文字，已停止添加。');
    const revision = item.lastModified;
    ids.add(id); return Object.freeze({ id, time, text,
      ...(Number.isFinite(revision) || typeof revision === 'string' && /^\d+$/.test(revision) ? { revision: String(revision) } : {}) });
  }).sort((a, b) => a.time - b.time));
}
async function commentItem(api, source, expectedLibrary, options, waitForCompletion = false) {
  const selected = validateSnapshot(source), context = guardLibrary(api, expectedLibrary);
  if (!api.item || typeof api.item.getById !== 'function') throw commentError('COMMENTS_API_UNAVAILABLE', missingInterface('标注读取'));
  const pending = api.item.getById(selected.id);
  const item = await (waitForCompletion ? pending : commentDeadline(pending, options));
  guardLibrary(api, context);
  const actual = validateSnapshot(item);
  if (actual.id !== selected.id || !samePath(actual.filePath, selected.filePath))
    throw commentError('COMMENT_IDENTITY_CHANGED', '素材身份或路径已变化，标注操作已停止。');
  return { item, libraryPath: context };
}
async function readComments(api, source, context = {}, options = {}) {
  const result = await commentItem(api, source, context.libraryPath, options, context.waitForCompletion === true);
  return Object.freeze({ libraryPath: result.libraryPath, items: cloneComments(result.item.comments) });
}
function matchAttempt(attempt, data) {
  if (attempt.kind === 'edit' || attempt.kind === 'delete') {
    const target = data.items.find(item => item.id === attempt.commentId);
    const verified = attempt.kind === 'delete' ? !target : target && target.text === attempt.text && target.time === attempt.time;
    return verified ? { status: 'saved', commentId: attempt.commentId, items: data.items, attempt,
      message: attempt.kind === 'delete' ? '标注已删除。' : '标注文字已修改，时间保持不变。' }
      : { status: 'unknown', attempt, message: '操作结果尚未确认。请先核对，勿重复修改或删除。' };
  }
  const candidates = data.items.filter(item => !attempt.beforeIds.includes(item.id) &&
    (!attempt.returnedId || item.id === attempt.returnedId) && item.text === attempt.text && Math.abs(item.time - attempt.time) <= .001);
  return candidates.length === 1 ? { status: 'saved', commentId: candidates[0].id, items: data.items, attempt,
    message: '已保存。' } : { status: 'unknown', attempt,
    message: '保存结果尚未确认。文字已保留，请先核对，勿重复添加；关闭会丢失本次输入。' };
}
async function verifyComment(api, attempt, options = {}) {
  try { return matchAttempt(attempt, await readComments(api, attempt.source, { libraryPath: attempt.libraryPath }, options)); }
  catch (error) { return { status: 'unknown', attempt, message: '无法核对保存结果：' + error.message }; }
}
async function saveComment(api, proposal, settings = {}, options = {}) {
  if (proposal && ['edit', 'delete'].includes(proposal.kind)) return mutateComment(api, proposal, settings, options);
  let attempt = null;
  try {
    if (!proposal || typeof proposal.text !== 'string' || !proposal.text.trim() || !Number.isFinite(proposal.time) || proposal.time < 0)
      throw commentError('COMMENT_PROPOSAL_INVALID', '请填写标注文字，并确认固定的画面时间。');
    const result = await commentItem(api, proposal.source, proposal.libraryPath, options), before = cloneComments(result.item.comments);
    if (proposal.frameBounds) {
      const b = proposal.frameBounds;
      if (!Number.isFinite(b.start) || !Number.isFinite(b.end) || b.end <= b.start || proposal.time < b.start || proposal.time > b.end) throw commentError('COMMENT_FRAME_INVALID', '标注帧范围无效。');
      const existing = before.filter(n => n.time >= b.start && (n.time < b.end || b.final && n.time === b.end));
      if (existing.length) return proposal.reuseSameFrame ? { status: 'saved', commentId: existing[0].id, items: before, reused: true, message: '已关联当前帧已有文字。' }
        : { status: 'failed', items: before, message: '当前帧已在Eagle添加文字，请取消后按N修改已有标注；你的输入仍保留。' };
    }
    if (typeof result.item.addComment !== 'function') throw commentError('COMMENT_WRITE_UNAVAILABLE', missingInterface('标注添加'));
    guardLibrary(api, proposal.libraryPath);
    if (settings.isCurrent && !settings.isCurrent()) throw commentError('COMMENT_SUPERSEDED', '原提案已失效，未发送标注。');
    attempt = Object.freeze({ source: Object.freeze({ ...proposal.source }), libraryPath: result.libraryPath,
      time: proposal.time, text: proposal.text, frameId: proposal.frameId, beforeIds: Object.freeze(before.map(item => item.id)), returnedId: null });
    // The callback records dispatch intent before the mutating call. No await
    // may appear between the final guards and that call.
    if (settings.onIssued) settings.onIssued(attempt);
    // Observers can synchronously switch/close during that notification.
    try {
      guardLibrary(api, proposal.libraryPath);
      if (settings.isCurrent && !settings.isCurrent()) throw commentError('COMMENT_SUPERSEDED', '原提案已失效，未发送标注。');
    } catch (error) { attempt = null; throw error; }
    let returned;
    try { returned = await commentDeadline(result.item.addComment({ duration: attempt.time, annotation: attempt.text }), options); }
    catch (_) { /* A rejected IPC response can follow a committed write. Read back. */ }
    if (returned && typeof returned.id === 'string' && returned.id)
      attempt = Object.freeze({ ...attempt, returnedId: returned.id });
    // Fetch a NEW Item, not the instance the SDK just mutated internally.
    return await verifyComment(api, attempt, options);
  } catch (error) {
    return { status: attempt ? 'unknown' : 'failed', attempt, message: error.message || '标注操作失败，文字已保留。' };
  }
}
async function mutateComment(api, proposal, settings, options) {
  let attempt = null, issued = false;
  try {
    const original = proposal.original;
    if (!original || typeof original.id !== 'string' || !original.id || typeof original.text !== 'string' ||
        !Number.isFinite(original.time) || original.time < 0 || proposal.time !== original.time ||
        proposal.kind === 'edit' && (typeof proposal.text !== 'string' || !proposal.text.trim()))
      throw commentError('COMMENT_PROPOSAL_INVALID', '缺少原标注身份、时间或文字，操作未发送。');
    const result = await commentItem(api, proposal.source, proposal.libraryPath, options);
    const before = cloneComments(result.item.comments), target = before.find(item => item.id === original.id);
    if (!target || target.text !== original.text || target.time !== original.time ||
        original.revision !== undefined && target.revision !== original.revision)
      return { status: 'failed', items: before, message: '这条标注已被其他操作修改或删除。列表已刷新，请取消后重新选择。' };
    if (proposal.kind === 'delete') settings.validateDeletion?.(before);
    const method = proposal.kind === 'edit' ? result.item.updateComment : result.item.removeComment;
    if (typeof method !== 'function') throw commentError('COMMENT_WRITE_UNAVAILABLE', missingInterface(proposal.kind === 'edit' ? '标注修改' : '标注删除'));
    const guard = () => {
      guardLibrary(api, proposal.libraryPath);
      if (settings.isCurrent && !settings.isCurrent()) throw commentError('COMMENT_SUPERSEDED', '原标注操作已失效，未发送修改。');
    };
    guard();
    attempt = Object.freeze({ kind: proposal.kind, source: Object.freeze({ ...proposal.source }), libraryPath: result.libraryPath,
      commentId: original.id, time: original.time, text: proposal.text, original: Object.freeze({ ...original }) });
    if (settings.onIssued) settings.onIssued(attempt);
    guard();
    issued = true;
    try {
      await commentDeadline(proposal.kind === 'edit' ? method.call(result.item, original.id, { annotation: proposal.text })
        : method.call(result.item, original.id), options);
    } catch (_) { /* The SDK may commit before its response is lost. Never resend. */ }
    return await verifyComment(api, attempt, options);
  } catch (error) {
    return { status: issued ? 'unknown' : 'failed', attempt: issued ? attempt : null, message: error.message || '标注操作失败。' };
  }
}
function validateSnapshot(value) {
  const diagnostics = { stage: 'snapshot-validation', itemType: responseType(value) };
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw selectionError('SELECTION_ITEM_TYPE', '选中 API 的单个素材不是有效 Item。', diagnostics);
  let id, filePath, name, declaredExt;
  try {
    // Official Item instances expose prototype getters, not necessarily own fields.
    // Read each field once, then retain only plain immutable values.
    id = value.id; filePath = value.filePath; name = value.name; declaredExt = value.ext;
  } catch (error) {
    throw selectionError('SELECTION_ITEM_ACCESS_ERROR', '读取选中 Item 属性失败：' + String(error && error.message || error).slice(0, 512), diagnostics);
  }
  diagnostics.fieldTypes = { id: typeof id, filePath: typeof filePath, name: typeof name, ext: typeof declaredExt };
  if (typeof id !== 'string' || !id.trim()) throw selectionError('SELECTION_ID_INVALID', '选中视频缺少 Eagle 素材 ID。', diagnostics);
  if (typeof filePath !== 'string' || !filePath.trim() || !path.isAbsolute(filePath) || filePath.includes('\0')) throw selectionError('SELECTION_PATH_INVALID', '选中视频缺少有效的本地绝对路径。', diagnostics);
  const policy=require('./media-policy.cjs'),ext=policy.sourceExt(filePath);
  if(!policy.accepts(filePath,declaredExt))throw selectionError('SELECTION_NOT_MP4','当前插件仅支持 MP4、M4V、MOV、MKV、WebM 格式。请在 Eagle 中选择这些格式的视频后重新打开。',diagnostics);
  return Object.freeze({ id, itemId: id, name: typeof name === 'string' && name.trim() ? name : path.basename(filePath), filePath: path.resolve(filePath), ext });
}
function captureSelected(eagleApi, options = {}) {
  const diagnostics = { schema: 'eva-selection-diagnostic-v1', method: 'eagle.item.getSelected',
    contract: 'Promise<Item[]>', attempts: 0, stage: 'api-check', response: null };
  const publish = () => {
    if (typeof options.onDiagnostic !== 'function') return;
    try { options.onDiagnostic(Object.freeze({ ...diagnostics,
      response: diagnostics.response ? Object.freeze({ ...diagnostics.response }) : null })); }
    catch (_) { diagnostics.observerError = true; }
  };
  const rejected = (code, message, detail) => {
    Object.assign(diagnostics, detail || {}, { failureCode: code }); publish();
    return selectionError(code, message, diagnostics);
  };
  let itemApi, method, response;
  const versionIssue = unsupportedVersion(eagleApi);
  if (versionIssue) return Promise.reject(rejected('EAGLE_VERSION_UNSUPPORTED', versionIssue));
  try {
    itemApi = eagleApi && eagleApi.item; method = itemApi && itemApi.getSelected;
  } catch (error) { return Promise.reject(rejected('SELECTION_API_UNAVAILABLE', '读取 Eagle 选中 API 失败：' + String(error && error.message || error).slice(0, 512))); }
  if (typeof method !== 'function') return Promise.reject(rejected('SELECTION_API_UNAVAILABLE', missingInterface('选中素材读取')));
  // Invoke immediately, before the caller's serial load/cancel/dispose queue.
  // Preserve the official receiver and use exactly this one API, without fallback.
  diagnostics.stage = 'api-call'; diagnostics.attempts = 1;
  try { response = method.call(itemApi); }
  catch (error) { return Promise.reject(rejected('SELECTION_API_SYNC_ERROR', 'Eagle 选中 API 调用失败：' + String(error && error.message || error).slice(0, 512))); }
  return Promise.resolve(response).then(items => {
    diagnostics.stage = 'response';
    diagnostics.response = { type: responseType(items), count: Array.isArray(items) ? items.length : null }; publish();
    if (!Array.isArray(items)) throw rejected('SELECTION_RESPONSE_TYPE', 'Eagle 选中 API 返回类型异常（' + diagnostics.response.type + '）；没有将它当作未选择。');
    if (items.length === 0) throw rejected('SELECTION_EMPTY', 'Eagle 选中 API 返回 0 个素材。请在主素材列表中单选视频 后重新读取。');
    if (items.length !== 1) throw rejected('SELECTION_MULTIPLE', '当前选中了多个素材，请只选中一个视频。');
    diagnostics.stage = 'snapshot-validation';
    let snapshot;
    try { snapshot = validateSnapshot(items[0]); }
    catch (error) {
      if (error && error.code) {
        const detail = error.diagnostics || {};
        throw rejected(error.code, error.message, { itemType: detail.itemType, fieldTypes: detail.fieldTypes });
      }
      throw rejected('SELECTION_ITEM_ACCESS_ERROR', '读取选中 Item 失败：' + String(error && error.message || error).slice(0, 512));
    }
    diagnostics.stage = 'captured'; publish(); return snapshot;
  }, error => { throw rejected('SELECTION_API_ASYNC_ERROR', 'Eagle 选中 API 异步失败：' + String(error && error.message || error).slice(0, 512), { stage: 'api-await' }); });
}
module.exports = { createEagleAdapter, captureSelected, validateSnapshot, discoverTools };
