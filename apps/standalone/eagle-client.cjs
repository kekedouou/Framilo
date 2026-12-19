'use strict';
const http = require('node:http'), path = require('node:path');
const { canonical, validPath, validId, digest } = require('./runtime/eagle-linkage.cjs');
const { same } = require('./eagle-reconcile.cjs');
const routes = new Map([['app/info','GET'], ['library/info','GET'], ['item/get','GET'], ['item/getComments','GET'],
  ['item/addComment','POST'], ['item/updateComment','POST'], ['item/removeComment','POST']]);

function httpRequest(method, route, value) {
  if (routes.get(route) !== method && !(route === 'item/get' && method === 'POST' && value?.isSelected === true))
    throw Error('Eagle 接口不受支持。');
  const requestPath = '/api/v2/' + route + (method === 'GET' && value ? '?' + new URLSearchParams(value) : '');
  const body = method === 'POST' ? JSON.stringify(value) : undefined;
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: 41595, path: requestPath, method,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {} }, response => {
      let size = 0; const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) { request.destroy(Error('Eagle 响应过大。')); return; }
        chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        try {
          const value = JSON.parse(Buffer.concat(chunks));
          if (response.statusCode !== 200 || value.status !== 'success') throw Error('Eagle 接口未确认结果。');
          resolve(value.data);
        } catch (error) { reject(error); }
      });
    });
    const deadline = setTimeout(() => request.destroy(Error('连接 Eagle 超时。')), 5000);
    request.on('error', reject); request.on('close', () => clearTimeout(deadline));
    request.end(body);
  });
}
function normalizeNotes(raw) {
  if (!Array.isArray(raw) || raw.length > 4096) throw Error('Eagle 标记列表无效，原记录保留。');
  const ids = new Set();
  return raw.map(note => {
    if (!validId(note?.id) || ids.has(note.id) || !Number.isFinite(note.duration) || note.duration < 0 ||
        note.annotation != null && (typeof note.annotation !== 'string' || note.annotation.length > 4096 || note.annotation.includes('\0'))) throw Error('Eagle 时间点标记格式无效。');
    ids.add(note.id);
    return { id: note.id, time: note.duration, text: note.annotation ?? '', revision: note.lastModified ?? null };
  }).sort((a,b) => a.id.localeCompare(b.id));
}
function itemPath(library, item) {
  if (!validId(item.id) || typeof item.name !== 'string' || !item.name || /[<>:"/\\|?*\x00-\x1f]/.test(item.name) ||
      !/^(mp4|m4v|mov|mkv|webm)$/i.test(item.ext)) throw Error('Eagle 视频身份或名称无效。');
  const folder = path.join(library, 'images', item.id + '.info');
  const file = validPath(item.filePath) ? item.filePath : path.join(folder, item.name + '.' + item.ext);
  if (!canonical(file).startsWith(canonical(folder) + path.sep)) throw Error('Eagle 视频路径不属于所选素材。');
  return file;
}
function commentDigest(notes) {
  const entries = notes.map(note => [note.id, note.time, note.text, note.revision]);
  entries.sort((a,b) => a[0].localeCompare(b[0]));
  return digest(JSON.stringify(entries));
}
async function verifyOperation(list, issued) {
  const { operation, before, returnedId } = issued;
  if (operation.kind === 'remove') return { confirmed: !list.some(note => note.id === operation.remote.id), note: null };
  const allowed = returnedId || operation.remote?.id;
  const candidates = list.filter(note => (allowed ? note.id === allowed : !before.includes(note.id)) && same(note, operation.local));
  return { confirmed: candidates.length === 1, note: candidates[0] };
}
function createClient({ request = httpRequest } = {}) {
  const library = async () => {
    const value = await request('GET', 'library/info');
    if (!validPath(value?.path)) throw Error('请先在 Eagle 中打开资料库。');
    return value.path;
  };
  async function ensure(expected) {
    if (canonical(await library()) !== canonical(expected)) throw Error('Eagle 已切换资料库，联动已安全暂停。');
  }
  async function comments(scope, id) {
    if (!validId(id)) throw Error('Eagle 素材身份无效。');
    await ensure(scope);
    const value = normalizeNotes(await request('GET', 'item/getComments', { id }));
    await ensure(scope);
    return value;
  }
  async function page(scope, query, method = 'GET') {
    await ensure(scope);
    const data = await request(method, 'item/get', query);
    await ensure(scope);
    if (!Array.isArray(data?.data) || !Number.isSafeInteger(data.total) || data.total < 0 || data.total > 20000) throw Error('Eagle 视频列表无效或超出本次联动容量。');
    return data;
  }
  const active = item => !item.isDeleted && !item.isTrashed;
  async function items(scope, ids, ext) {
    const values = [];
    if (ids) {
      for (const id of new Set(ids)) {
        if (!validId(id)) throw Error('Eagle 素材身份无效。');
        // Some Eagle builds ignore the documented GET ids filter. Use the
        // singular filter and verify identity before consuming any result.
        const { data, total } = await page(scope, { id, limit: 2, offset: 0 });
        if (total !== data.length || data.length > 1 || data.some(item => item.id !== id)) throw Error('Eagle 视频查询未确认所请求的素材。');
        values.push(...data.filter(active));
      }
      return values;
    }
    let offset = 0, total;
    do {
      const data = await page(scope, { limit: 100, offset, ...(ext ? { ext } : {}) });
      if (total !== undefined && data.total !== total || offset + data.data.length > data.total ||
          data.data.length === 0 && offset < data.total) throw Error('Eagle 视频列表变化，请重新检查。');
      total = data.total; offset += data.data.length; values.push(...data.data);
    } while (offset < total);
    return values.filter(item => active(item) && (!ext || item.ext?.toLowerCase() === ext));
  }
  async function mutate(scope, id, operation, onIssued = () => {}) {
    const before = await comments(scope, id);
    if (operation.remote) {
      const still = before.find(note => note.id === operation.remote.id);
      if (!same(still, operation.remote) || still.revision !== operation.remote.revision) throw Error('Eagle 标注已变化，请重新检查。');
    }
    const verbs = { add: 'addComment', remove: 'removeComment', update: 'updateComment' };
    if (!verbs[operation.kind]) throw Error('未知标记操作。');
    const issued = { operation, before: before.map(note => note.id), beforeDigest: commentDigest(before), returnedId: null };
    await ensure(scope);
    onIssued(issued);
    try {
      const result = await request('POST', 'item/' + verbs[operation.kind], {
        id, ...(operation.remote ? { commentId: operation.remote.id } : {}),
        ...(operation.local ? { annotation: operation.local.text, duration: operation.local.time } : {})
      });
      if (validId(result?.id)) { issued.returnedId = result.id; onIssued(issued); }
    } catch (_) { /* A lost reply may follow an applied mutation. Read back before acknowledging. */ }
    const result = await verifyOperation(await comments(scope, id), issued);
    if (!result.confirmed) throw Error('Eagle 标注操作尚无法核对，已暂停，原内容保留。');
    return result.note;
  }
  return { library, ensure, comments, items, mutate, selected: async scope => {
    // Eagle Build 23 ignores GET string booleans. POST here is a read-only query.
    const result = await page(scope, { isSelected:true, limit:2 }, 'POST');
    return result.total === 1 && result.data.length === 1 ? result.data.filter(active) : [];
  }, version: () => request('GET','app/info') };
}
module.exports = { createClient, itemPath, verifyOperation, commentDigest };
