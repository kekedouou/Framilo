'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { safePath } = require('./library-store.cjs'), { validateBundle } = require('./annotation-exchange.cjs');
const MAX = 8 * 1024 ** 2;
function validate(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX) throw Error('标注包超过8MiB容量。');
  validateBundle(JSON.parse(text)); return text;
}
function readPackage(file) {
  if (!path.isAbsolute(file)) throw Error('标注包文件路径无效。');
  const a = safePath(fs, file); if (a.size > MAX) throw Error('标注包超过8MiB容量。');
  const fd = fs.openSync(file, 'r');
  try {
    const b = fs.fstatSync(fd); if (a.dev !== b.dev || a.ino !== b.ino || b.size > MAX) throw Error('标注包文件读取期间变化。');
    const bytes = Buffer.alloc(b.size + 1), length = fs.readSync(fd, bytes, 0, bytes.length, 0), c = fs.fstatSync(fd);
    if (length !== b.size || c.size !== b.size || c.mtimeMs !== b.mtimeMs || c.ctimeMs !== b.ctimeMs) throw Error('标注包文件读取期间变化。');
    return validate(bytes.subarray(0, length).toString('utf8'));
  } finally { fs.closeSync(fd); }
}
function writePackage(file, text) {
  validate(text);
  if (!path.isAbsolute(file) || !file.toLowerCase().endsWith('.framilo.json')) throw Error('文件名须以 .framilo.json 结尾。');
  safePath(fs, path.dirname(file), true);
  if (fs.existsSync(file)) throw Error('文件已存在，请选择新文件名。');
  const temporary = file + '.' + crypto.randomUUID() + '.next', bytes = Buffer.from(text); let published = false;
  const fd = fs.openSync(temporary, 'wx');
  try {
    fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); fs.closeSync(fd);
    if (!fs.readFileSync(temporary).equals(bytes)) throw Error('导出读回不一致。');
    fs.linkSync(temporary, file); published = true; fs.unlinkSync(temporary);
    if (readPackage(file) !== text) throw Error('导出结果尚未确认。');
    return { status: 'exported', name: path.basename(file), bytes: bytes.length };
  } catch (e) {
    try { fs.closeSync(fd); } catch (_) {}
    if (published) throw Error('导出可能已写入，但核对未完成；请保留文件并重新检查。');
    throw e;
  } finally { if (fs.existsSync(temporary)) { safePath(fs, temporary); fs.unlinkSync(temporary); } }
}
module.exports = { readPackage, writePackage };
