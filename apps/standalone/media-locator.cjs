'use strict';
const fs = require('node:fs'), path = require('node:path');
const isEagleVideo = file => typeof file === 'string' && /\.library[\\/]images[\\/][A-Za-z0-9_-]+\.info[\\/]/i.test(file);
const key = file => process.platform === 'win32' ? file.toLowerCase() : file;
const absent = new Set(['ENOENT','ENOTDIR','EACCES','EPERM','ENODEV']);
const maxDirectories = 24, maxEntries = 512, maxFilesToVerify = 6;

async function locateVideos(row, { claimed, inspect, signal, directory }) {
  const original = row.filePath && path.resolve(row.filePath);
  const lastFolder = directory || path.dirname(original), parent = path.dirname(lastFolder);
  const seen = new Set(claimed.map(key));
  if (!directory) seen.add(key(original));
  const ext = key(path.extname(row.name));
  const folders = [], inspectedFiles = [];
  let entries = 0;
  async function scan(folder, collectFolders) {
    let directory;
    try {
      const before = await fs.promises.lstat(folder);
      if (!before.isDirectory() || before.isSymbolicLink() || key(await fs.promises.realpath(folder)) !== key(folder)) return true;
      directory = await fs.promises.opendir(folder);
    } catch (error) { if (absent.has(error.code)) return true; throw error; }
    for await (const entry of directory) {
      if (signal?.aborted || ++entries > (directory ? 20000 : maxEntries)) return false;
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const file = path.join(folder,entry.name);
      if (seen.has(key(file))) continue;
      seen.add(key(file));
      if (collectFolders && entry.isDirectory() && (directory || !/\.library$/i.test(entry.name))) {
        if (folders.length < (directory ? 256 : maxDirectories)) folders.push(file);
        else if (directory) return false;
        continue;
      }
      if (!entry.isFile() || key(path.extname(file)) !== ext || (!directory && isEagleVideo(file))) continue;
      try {
        const stat = await fs.promises.lstat(file);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size !== row.bytes) continue;
        inspectedFiles.push(file);
        if (inspectedFiles.length > (directory ? 64 : maxFilesToVerify)) return false;
      } catch (error) { if (!absent.has(error.code)) throw error; }
    }
    return true;
  }
  async function verifyFiles() {
    const matches = [];
    for (const candidate of inspectedFiles.splice(0)) {
      if (signal?.aborted) return null;
      let inspected;
      try { inspected = await inspect(candidate); }
      catch (error) { if (absent.has(error.code)) continue; throw error; }
      if (inspected.source.sha256 !== row.sha256 || inspected.source.bytes !== row.bytes) continue;
      matches.push(inspected);
      if (matches.length > 1 && !directory) break;
    }
    return matches;
  }
  if (directory) {
    if (!await scan(directory,true)) return null;
    for (let i = 0; i < folders.length; i++) {
      if (i >= 256 || !await scan(folders[i],true)) return null;
    }
    return verifyFiles();
  }
  seen.add(key(lastFolder));
  if (!await scan(lastFolder,true)) return null;
  const renamed = await verifyFiles();
  if (!renamed || renamed.length) return renamed;
  for (const folder of folders.splice(0)) if (!await scan(folder,false)) return null;
  const inChild = await verifyFiles();
  if (!inChild || inChild.length) return inChild;
  if (parent === path.parse(parent).root || parent === lastFolder || !await scan(parent,true)) return null;
  const above = await verifyFiles();
  if (!above || above.length) return above;
  for (const folder of folders) if (!await scan(folder,false)) return null;
  return verifyFiles();
}
async function findNearbyVideo(row, options) {
  const matches = await locateVideos(row, options);
  return matches?.length === 1 ? matches[0] : null;
}
module.exports = { findNearbyVideo, locateVideos, isEagleVideo };
