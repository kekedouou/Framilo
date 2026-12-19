'use strict';
const assert = require('node:assert/strict');

function runtimeManifest(bytes) {
  const manifest = JSON.parse(bytes);
  if (manifest.main.url === 'index.html') return bytes;
  assert.equal(manifest.main.url, 'runtime/index.html');
  assert.equal(manifest.logo, '/runtime/logo.png');
  manifest.main.url = 'index.html';
  manifest.logo = '/logo.png';
  return Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
}

module.exports = { runtimeManifest };
