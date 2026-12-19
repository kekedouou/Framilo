'use strict';
const path = require('path'), crypto = require('crypto');
function createLocalAdapter({ library, getFrames }) {
  let selected = null;
  // An identity namespace only: never read or create this virtual filesystem path.
  const namespace = path.join(process.platform === 'win32' ? 'C:\\' : '/', 'Framilo-Identities', library.snapshot().id);
  // A text receipt tracks text/frame identity. Vector-only saves must not stale an open text view.
  const textRevision = n => crypto.createHash('sha256').update(JSON.stringify([n.id, n.frame, n.text, n.deleted])).digest('hex');
  const items = row => row.records.filter(n => !n.deleted && (n.text || !n.objects.length) && !(n.drawingId && !n.text)).map(n => ({ id: n.id, time: n.frame.time, text: n.text, revision: textRevision(n) }));
  function bound(source, expectedNamespace = namespace) {
    if (expectedNamespace !== namespace || !source || !selected || selected.id !== source.id || selected.sha256 !== source.sha256) throw Error('视频已切换，原草稿保留。');
    const row = library.snapshot().media.find(m => m.id === source.id);
    if (!row || row.sha256 !== source.sha256 || row.filePath !== source.filePath) throw Error('视频身份或路径已变化，未继续保存。');
    return row;
  }
  async function readComments(source, context = {}) { return { libraryPath: namespace, items: items(bound(source, context.libraryPath || namespace)) }; }
  async function verifyComment(attempt) {
    try {
      const row = library.snapshot().media.find(m => m.id === attempt.source.id);
      if (!row || row.sha256 !== attempt.source.sha256) throw Error('视频身份变化。');
      const record = row.records.find(n => n.id === attempt.record.id);
      if (!record || !require('util').isDeepStrictEqual(record, attempt.record)) throw Error('记录与保存提案不一致。');
      return { status: 'saved', commentId: record.id, items: items(row), message: '' };
    } catch (error) { return { status: 'unknown', attempt, message: '保存结果尚未确认：' + error.message }; }
  }
  async function saveComment(proposal, settings = {}) {
    let attempt = null;
    try {
      const row = bound(proposal.source, proposal.libraryPath);
      if (settings.isCurrent && !settings.isCurrent()) throw Error('视频操作已取消，未保存。');
      const original = proposal.original;
      let record, expectedRevision;
      if (['edit', 'delete'].includes(proposal.kind)) {
        record = row.records.find(n => !n.deleted && n.id === original?.id);
        if (!record || record.text !== original.text || record.frame.time !== original.time || textRevision(record) !== original.revision) throw Error('标注修订已变化，草稿保留。');
        expectedRevision = record.revision;
      } else {
        const frames = getFrames() || [], ordinal = frames.findIndex(f => f.id === proposal.frameId && Math.abs(f.time - proposal.time) < 1e-8), frame = frames[ordinal];
        if (!frame) throw Error('当前源帧无效，未保存。');
        const same = row.records.find(n => !n.deleted && n.frame.ordinal === ordinal);
        if (same) {
          if (proposal.reuseSameFrame) return { status: 'saved', reused: true, commentId: same.id, items: items(row), message: '' };
          throw Error('当前帧已有标注，请修改现有记录。');
        }
        record = { id: crypto.randomUUID(), frame: { ordinal, id: frame.id, ptsTicks: frame.ptsTicks, timeBase: frame.timeBase, time: frame.time }, objects: [], text: '' };
        expectedRevision = 0;
      }
      const text = proposal.kind === 'delete' ? record.text : proposal.text;
      if (typeof text !== 'string' || proposal.kind !== 'delete' && !text.trim() || text.length > 4096) throw Error('标注文字为空或过长。');
      const next = { id: record.id, frame: record.frame, text, objects: record.objects, revision: expectedRevision + 1, deleted: proposal.kind === 'delete' };
      if (record.drawingId) next.drawingId = record.drawingId;
      attempt = { source: { ...proposal.source }, libraryPath: namespace, record: next };
      settings.onIssued?.(attempt);
      if (settings.isCurrent && !settings.isCurrent()) { attempt = null; throw Error('视频操作已取消，未保存。'); }
      bound(proposal.source, proposal.libraryPath);
      try {
        if (proposal.kind === 'delete') library.deleteRecord(row.id, record.id, expectedRevision, {
          frames:getFrames(), impact:proposal.impact, validate: current => settings.validateDeletion?.(items(current)) });
        else library.saveRecord(row.id, { id: next.id, frame: next.frame, text, objects: next.objects }, expectedRevision);
      } catch (error) { if (error.code !== 'SAVE_UNKNOWN') { attempt = null; throw error; } }
      return verifyComment(attempt);
    } catch (error) { return { status: attempt ? 'unknown' : 'failed', attempt, message: error.message }; }
  }
  return Object.freeze({
    select(value) { selected = value ? { ...value, itemId: value.id, ext: path.extname(value.filePath).slice(1).toLowerCase() } : null; },
    async captureSelected() { if (!selected) throw Object.assign(Error('请打开本地视频。'), { code: 'SELECTION_EMPTY' }); return { ...selected }; },
    drawingLibrary: () => namespace, readComments, saveComment, verifyComment
  });
}
module.exports = { createLocalAdapter };
