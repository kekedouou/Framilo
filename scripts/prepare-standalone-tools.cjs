'use strict';
// Explicit local assembly from an existing FFmpeg distribution, no download or installation.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const root = path.resolve(__dirname, '..'), output = path.join(root, 'apps/standalone/bin');
const pins = require('./installer/media.json').files;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function prepare(sourceDirectory) {
  if (!path.isAbsolute(sourceDirectory || '')) throw Error('Specify the absolute existing FFmpeg distribution directory.');
  const mapping = { 'ffmpeg.exe': 'bin/ffmpeg.exe', 'ffprobe.exe': 'bin/ffprobe.exe', 'FFmpeg-LICENSE': 'LICENSE', 'FFmpeg-README.txt': 'README.txt' };
  if (Object.keys(pins).length !== Object.keys(mapping).length) throw Error('Unexpected media tool inventory.');
  const files = Object.entries(mapping).map(([name, source]) => {
    const file = path.join(sourceDirectory, source), stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 200 * 1024 ** 2) throw Error('Unsafe or oversize tool input: ' + source);
    const bytes = fs.readFileSync(file), sha256 = sha(bytes);
    if (sha256 !== pins[name]) throw Error('Unexpected media tool digest: ' + name);
    return { name, bytes, sha256 };
  });
  if (files.reduce((n, f) => n + f.bytes.length, 0) > 256 * 1024 ** 2) throw Error('Tool inputs exceed the 256MiB sub-budget.');
  fs.mkdirSync(output, { recursive: true });
  if (fs.realpathSync(output).toLowerCase() !== path.resolve(output).toLowerCase()) throw Error('Linked output directory refused.');
  const receiptFile = path.join(output, 'tools.json');
  if (fs.existsSync(receiptFile)) {
    const stat = fs.lstatSync(receiptFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw Error('Unsafe media tool receipt.');
  }
  const previous = fs.existsSync(receiptFile) ? JSON.parse(fs.readFileSync(receiptFile, 'utf8')) : null;
  if (previous && previous.owner !== 'framilo-local-media-tools-v1') throw Error('Unknown tool receipt; output retained.');
  for (const row of files) {
    const target = path.join(output, row.name);
    if (!fs.existsSync(target)) continue;
    const stat = fs.lstatSync(target), prior = previous?.files.find(f => f.name === row.name);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !prior || sha(fs.readFileSync(target)) !== prior.sha256) throw Error('Unknown or modified existing tool output; retained.');
  }
  for (const row of files) {
    const target = path.join(output, row.name); fs.writeFileSync(target, row.bytes);
    if (sha(fs.readFileSync(target)) !== row.sha256) throw Error('Tool copy readback failed.');
  }
  const receipt = { owner: 'framilo-local-media-tools-v1', source: sourceDirectory, files: files.map(({ name, bytes, sha256 }) => ({ name, bytes: bytes.length, sha256 })) };
  fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2)); return receipt;
}
if (require.main === module) console.log(JSON.stringify(prepare(process.argv[2])));
module.exports = { prepare };
