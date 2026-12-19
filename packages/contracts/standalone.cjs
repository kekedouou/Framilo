'use strict';
const path = require('path');
const drawing = require('../player-core/drawing-model.js');
const FORMAT = 'framilo-local-library', VERSION = 1, MAX_BYTES = 8 * 1024 ** 2;
const clone = value => JSON.parse(JSON.stringify(value));
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
function fields(value, names) {
  if (!plain(value) || Object.keys(value).sort().join(',') !== names.slice().sort().join(',')) throw Error('数据包含未知或缺失字段，原件保留。');
}
function id(value) { if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) throw Error('数据身份无效。'); return value; }
function text(value, max, label) { if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw Error(label + '无效或过长。'); }
function integer(value, min = 0) { return Number.isSafeInteger(value) && value >= min; }
function digest(value) { if (!/^[a-f0-9]{64}$/.test(value || '')) throw Error('视频内容身份无效。'); }
function record(value) {
  fields(value, ['id', 'frame', 'text', 'objects', 'revision', 'deleted', ...(value?.drawingId === undefined ? [] : ['drawingId'])]); id(value.id);
  if (value.drawingId !== undefined) id(value.drawingId);
  if (!integer(value.revision, 1) || typeof value.deleted !== 'boolean') throw Error('标注修订无效。');
  text(value.text, 4096, '标注文字');
  fields(value.frame, ['ordinal', 'id', 'ptsTicks', 'timeBase', 'time']);
  const f = value.frame;
  const exact = integer(f.ordinal) && f.ordinal < 120000 && integer(f.id);
  const timestampOnly = f.ordinal === null && f.id === null && Array.isArray(value.objects) && !value.objects.length;
  const rawTiming = typeof f.ptsTicks === 'string' && /^-?\d{1,20}$/.test(f.ptsTicks) &&
    Array.isArray(f.timeBase) && f.timeBase.length === 2 && f.timeBase.every(n => integer(n, 1));
  const noRawTiming = f.ptsTicks === null && f.timeBase === null;
  if (!(exact && (rawTiming || noRawTiming) || timestampOnly && noRawTiming) ||
      !Number.isFinite(f.time) || f.time < 0) throw Error('标注源帧格式无效。');
  drawing.validate(value.objects); return value;
}
function document(value) {
  if (!plain(value) || value.format !== FORMAT || value.version !== VERSION) throw Error('不支持的数据格式或版本，原件保留。');
  fields(value, ['format', 'version', 'id', 'revision', 'media', 'categories', 'lastOpened']); id(value.id);
  if (!integer(value.revision) || !Array.isArray(value.media) || value.media.length > 4096 || !Array.isArray(value.categories) || value.categories.length > 256) throw Error('索引容量或修订无效。');
  const categories = new Set(), mediaIds = new Set();
  for (const c of value.categories) {
    fields(c, ['id', 'name']); id(c.id); text(c.name, 128, '分类名称');
    if (!c.name.trim() || categories.has(c.id)) throw Error('分类身份或名称重复。'); categories.add(c.id);
  }
  for (const m of value.media) {
    const flags = ['eagleSource', 'kept', 'cleared', 'hiddenFromGallery'].filter(key => m && Object.hasOwn(m, key));
    const hasAliases = m && Object.hasOwn(m, 'importIds');
    const metadata = ['lastViewedAt', 'duration'].filter(key => m && Object.hasOwn(m, key));
    if (metadata.some(key => !Number.isFinite(m[key]) || m[key] < 0) ||
        metadata.includes('lastViewedAt') && !Number.isSafeInteger(m.lastViewedAt)) throw Error('视频浏览信息无效。');
    fields(m, ['id', 'name', 'filePath', 'sha256', 'bytes', 'missing', 'favorite', 'categoryId', 'records', ...metadata, ...flags, ...(hasAliases ? ['importIds'] : [])]);
    if (flags.some(key => typeof m[key] !== 'boolean')) throw Error('管理状态无效。');
    if (hasAliases && (!Array.isArray(m.importIds) || m.importIds.length > 4096)) throw Error('视频导入身份无效。');
    id(m.id); text(m.name, 512, '视频名称'); if (m.filePath !== null) text(m.filePath, 32768, '视频路径'); digest(m.sha256);
    if (mediaIds.has(m.id) || (m.filePath === null ? !m.missing : !path.isAbsolute(m.filePath)) || !integer(m.bytes) || typeof m.missing !== 'boolean' || typeof m.favorite !== 'boolean' ||
        m.categoryId !== null && !categories.has(m.categoryId) || !Array.isArray(m.records) || m.records.length > 4096) throw Error('视频索引无效。');
    for (const identity of [m.id, ...(m.importIds || [])]) {
      id(identity);
      if (mediaIds.has(identity)) throw Error('视频导入身份重复。');
      mediaIds.add(identity);
    }
    const records = new Set();
    for (const n of m.records) { record(n); if (records.has(n.id)) throw Error('标注身份重复。'); records.add(n.id); }
  }
  if (value.lastOpened !== null && !value.media.some(row => row.id === value.lastOpened)) throw Error('上次视频身份无效。');
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_BYTES) throw Error('索引超过8MiB容量。');
  return value;
}
module.exports = { FORMAT, VERSION, MAX_BYTES, clone, fields, id, text, record, document };
