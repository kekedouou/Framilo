'use strict';
const fs = require('fs');
const crypto = require('crypto');

// Electron's renderer allocates a new backing store for each read-stream chunk.
// A single reusable buffer bounds allocation even on multi-gigabyte originals.
async function fileDigest(file, check, progress) {
  const input = await fs.promises.open(file, 'r');
  try {
    const hash = crypto.createHash('sha256'), buffer = Buffer.alloc(1024 * 1024);
    let position = 0;
    for (;;) {
      check?.();
      const { bytesRead } = await input.read(buffer, 0, buffer.length, position);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
      progress?.(position);
    }
    return hash.digest('hex');
  } finally { await input.close(); }
}
module.exports = { fileDigest };
