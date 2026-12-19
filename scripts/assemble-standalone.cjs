'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const root = path.resolve(__dirname, '..'), plugin = path.join(root, 'apps/eagle-plugin/runtime');
const safe = require('./app-output.cjs').createOutput(root);
function buildLeaseRecovery(output) {
  const name = 'native/lease-recovery.exe';
  const source = safe.check(path.join(root, 'apps/standalone/lease-recovery.cs'));
  const target = safe.check(path.join(output, name));
  const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  const sourceSha256 = hash(fs.readFileSync(source));
  if (fs.existsSync(target)) {
    const previous = JSON.parse(fs.readFileSync(safe.check(path.join(output, 'sources.json')))).find(row => row.name === name);
    if (!previous || previous.sha256 !== hash(fs.readFileSync(target))) throw Error('Unrecognized lease recovery binary');
  }
  const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const dir = fs.mkdtempSync(path.join(output, 'lease-build-'));
  const file = path.join(dir, 'lease-recovery.exe');
  try {
    require('child_process').execFileSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+', '/out:' + file, source],
      { windowsHide:true, timeout:30000, stdio:'inherit' });
    const bytes = fs.readFileSync(safe.check(file));
    if (bytes.length > 65536 || bytes.toString('ascii', 0, 2) !== 'MZ' || hash(fs.readFileSync(source)) !== sourceSha256)
      throw Error('Unexpected recovery build');
    safe.write(target, bytes);
    return { name, sha256:hash(bytes), sourceSha256 };
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(safe.check(file));
    fs.rmdirSync(dir);
  }
}
// The local website uses the same entry and script order without assembling a runtime.
function standaloneHTML(original) {
  return original.replace(' data-framilo-plugin-pending', '').replace('<script src="startup-audit.js"></script>', '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: blob:; media-src \'self\' blob: file:; connect-src \'none\'; object-src \'none\'; base-uri \'none\'">')
    .replace('<body>', '<body class="framilo-standalone">')
    .replace('<link rel="stylesheet" href="graphite.css">', '<link rel="stylesheet" href="graphite.css"><link rel="stylesheet" href="management.css"><link rel="stylesheet" href="appearance.css">')
    .replace('<script src="app.js"></script>', '<script src="gallery-layout.js"></script><script src="management.js"></script><script src="standalone-settings.js"></script><script src="exchange-view.js"></script><script src="same-name-view.js"></script><script src="open-flow.js"></script><script src="renderer.js"></script>');
}
function assemble({ sharedReady = false, standaloneOnly = false } = {}) {
  if (!sharedReady) { const value = require('./assemble-apps.cjs').assemble({ standaloneOnly:true }); return { output: value.standalone }; }
  const output = path.join(root, 'apps/standalone/runtime'); safe.check(output); safe.check(plugin);
  const input = name => standaloneOnly ? path.join(root, require('./app-sources.json')[name]) : path.join(plugin, name);
  const original = fs.readFileSync(input('index.html'), 'utf8');
  const names = [...new Set([...original.matchAll(/(?:src|href)="([^"/]+\.(?:js|css|png))"/g)].map(m => m[1]))].filter(n => !['app.js', 'startup-audit.js'].includes(n));
  const rows = [buildLeaseRecovery(output)];
  function copy(file, name) { safe.check(file); const bytes = fs.readFileSync(file); safe.write(path.join(output, name), bytes); rows.push({ name, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }); }
  for (const name of names) copy(input(name), name);
  for (const name of ['management.js', 'management.css', 'appearance.css', 'gallery-layout.js', 'standalone-settings.js', 'exchange-view.js', 'same-name-view.js', 'open-flow.js']) copy(path.join(root, 'packages/player-ui', name), name);
  for (const file of ['source-window.cjs', 'continuous-video.cjs', 'scrub-window.cjs']) copy(path.join(root, 'packages/player-core', file), file);
  copy(path.join(root, 'apps/standalone/renderer.js'), 'renderer.js');
  const html = standaloneHTML(original);
  safe.write(path.join(output, 'index.html'), html); safe.write(path.join(output, 'sources.json'), JSON.stringify(rows, null, 2));
  return { output, files: rows.length + 2 };
}
module.exports = { assemble, standaloneHTML };
if (require.main === module) console.log(JSON.stringify(assemble()));
