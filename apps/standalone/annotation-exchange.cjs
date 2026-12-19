'use strict';
const contract = require('./runtime/standalone-contract.cjs');
const FORMAT = 'framilo-annotations', VERSION = 2;
function validateBundle(value) {
  if (!value || value.format !== FORMAT || ![1, VERSION].includes(value.version)) throw Error('不支持的标注包格式或版本。');
  contract.fields(value, ['format', 'version', 'media']);
  if (!Array.isArray(value.media)) throw Error('标注包缺少视频记录。');
  if (Buffer.byteLength(JSON.stringify(value)) > contract.MAX_BYTES) throw Error('标注包超过8MiB容量。');
  const media = value.media.map(m => {
    contract.fields(m, ['id', 'name', 'sha256', 'bytes', 'records', ...(value.version === VERSION ? ['filePath'] : [])]);
    if (value.version === VERSION && m.filePath !== null) contract.text(m.filePath, 32768, '视频路径');
    return { ...m, filePath: null, missing: true, favorite: false, categoryId: null };
  });
  contract.document({ format: contract.FORMAT, version: contract.VERSION, id: 'import-validation', revision: 0, media, categories: [], lastOpened: null });
  return contract.clone(value);
}
function exportBundle(library, mediaId) {
  const media = library.snapshot().media
    .filter(row => (mediaId === undefined || row.id === mediaId) && row.records.some(note => !note.deleted))
    .map(({ id, name, sha256, bytes, filePath, records }) => ({ id, name, sha256, bytes, filePath, records: records.filter(note => !note.deleted) }));
  if (mediaId !== undefined && !media.length) throw Error('该视频没有可导出的标注。');
  return validateBundle({ format: FORMAT, version: VERSION, media });
}
async function importBundle(library, value) { return library.importWithPaths(validateBundle(value).media); }
function createExchange(library) {
  let pending = null;
  return {
    inspect(text) {
      pending = null;
      if (typeof text !== 'string' || Buffer.byteLength(text) > contract.MAX_BYTES) throw Error('标注包超过8MiB容量。');
      const bundle = validateBundle(JSON.parse(text)), result = library.importMedia(bundle.media, { preview: true });
      pending = { token: require('crypto').randomUUID(), bundle, revision: result.revision };
      return { ...result, token: pending.token };
    },
    async confirm(token, options) {
      if (!pending || token !== pending.token) throw Error('标注包确认已失效，请重新选择。');
      const value = pending; pending = null;
      return library.importWithPaths(value.bundle.media, value.revision, options);
    },
    cancel() { pending = null; }
  };
}
module.exports = { exportBundle, importBundle, validateBundle, createExchange };
