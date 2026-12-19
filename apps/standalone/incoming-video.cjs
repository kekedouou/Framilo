'use strict';
const path = require('node:path');
const canonical = file => path.resolve(file).toLowerCase();

async function openIncoming(current, sync, input, { confirm, isCurrent = () => true }) {
  const dropped = typeof input === 'string';
  const identity = dropped ? await sync.resolveFile(input) : input;
  if (!isCurrent()) return { status: 'superseded' };
  const file = dropped ? identity?.filePath || input : null;
  let separate = false;
  if (file) {
    const filename = path.basename(file).toLowerCase();
    const paths = current.library.snapshot().media
      .filter(row => !row.cleared && !row.hiddenFromGallery && row.filePath && path.basename(row.filePath).toLowerCase() === filename)
      .map(row => row.filePath);
    if (paths.length && !paths.some(existing => canonical(existing) === canonical(file))) {
      separate = await confirm({ incoming: file, existing: [...new Set(paths)] });
      if (!isCurrent()) return { status: 'superseded' };
      if (!separate) return { status: 'cancelled' };
    }
  }
  const row = identity && await sync.open(identity, file || undefined);
  if (!isCurrent()) return { status: 'superseded' };
  if (!dropped && !row) return { status: 'no-eagle-selection' };
  const result = await current.open(row?.filePath || file, row || undefined, { separate });
  if (isCurrent() && result?.status === 'ready' && !row) sync.deactivate();
  return result;
}
module.exports = { openIncoming };
