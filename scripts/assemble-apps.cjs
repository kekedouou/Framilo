'use strict';
// Assemble local development applications. Never write to the preserved registered plugin tree.
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..'), sources = require('./app-sources.json');
const output = require('./app-output.cjs').createOutput(root);
const { runtimeManifest } = require('./eagle-manifest.cjs');
const sourceFor = name => sources[name] || (/^native\/task-host\.local\.(exe|json)$/.test(name) ? 'packages/player-core/' + name : null);
function copy(source, target, transform = bytes => bytes) {
  const input = path.join(root, source), stat = fs.lstatSync(input);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw Error('Unsafe source: ' + source);
  output.check(input); output.check(target);
  const bytes = transform(fs.readFileSync(input));
  if (fs.existsSync(target) && fs.readFileSync(target).equals(bytes)) return;
  output.write(target, bytes);
}
function assemble({ standaloneOnly = false } = {}) {
  const eagle = path.join(root, 'apps/eagle-plugin/runtime'), standalone = path.join(root, 'apps/standalone/runtime');
  const plugin = path.dirname(eagle);
  const entry = output.check(path.join(plugin, 'manifest.json'));
  if (!standaloneOnly && (fs.existsSync(path.join(plugin, 'BUILD-INFO.json')) || (fs.existsSync(entry) &&
      JSON.parse(fs.readFileSync(entry)).id !== require('./eagle-development-manifest.json').id))) {
    throw Error('apps/eagle-plugin 已整理为手动打包目录。可运行 node scripts/package-private.cjs verify-directory 核对当前文件。');
  }
  output.check(eagle); output.check(standalone);
  if (!standaloneOnly) copy(sourceFor('manifest.json'), entry);
  for (const [name, source] of Object.entries(sources)) {
    if (!standaloneOnly) copy(source, path.join(eagle, name), name === 'manifest.json' ? runtimeManifest : undefined);
    if (source.startsWith('packages/')) copy(source, path.join(standalone, name));
  }
  for (const name of ['native/task-host.local.exe', 'native/task-host.local.json']) {
    if (!fs.existsSync(path.join(root, sourceFor(name)))) throw Error('Build the project guard first: node scripts/build-task-host.cjs');
    if (!standaloneOnly) copy(sourceFor(name), path.join(eagle, name));
    copy(sourceFor(name), path.join(standalone, name));
  }
  const contract = fs.readFileSync(path.join(root, 'packages/contracts/standalone.cjs'), 'utf8').replace("require('../player-core/drawing-model.js')", "require('./drawing-model.js')");
  output.write(path.join(standalone, 'standalone-contract.cjs'), contract);
  require('./assemble-standalone.cjs').assemble({ sharedReady: true, standaloneOnly });
  return { eagle, standalone };
}
if (require.main === module) console.log(JSON.stringify(assemble()));
module.exports = { assemble, sourceFor };
