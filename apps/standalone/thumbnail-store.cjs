'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { safePath, ensureRoot } = require('./library-store.cjs');

const MAX_IMAGE_BYTES = 1024 ** 2;
const isJPEG = bytes => bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 &&
  bytes.at(-2) === 255 && bytes.at(-1) === 217;

function createThumbnailStore(root) {
  function fileFor(identity) {
    return path.join(root, crypto.createHash('sha256').update('still-v1:' + identity).digest('hex') + '.jpg');
  }

  function read(identity) {
    if (!root) return null;
    let fd;
    try {
      const file = fileFor(identity);
      const before = safePath(fs, file);
      if (before.size > MAX_IMAGE_BYTES) return null;
      fd = fs.openSync(file, 'r');
      const opened = fs.fstatSync(fd);
      if (before.ino !== opened.ino || before.dev !== opened.dev || before.size !== opened.size) return null;
      const bytes = Buffer.alloc(opened.size);
      const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
      return count === bytes.length && isJPEG(bytes) ? bytes : null;
    } catch (_) {
      return null;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  function write(identity, bytes, replace = false) {
    if (!root || !isJPEG(bytes) || bytes.length > MAX_IMAGE_BYTES) return;
    let stage, fd, ownsStage = false;
    try {
      ensureRoot(fs, root);
      const target = fileFor(identity);
      if (fs.existsSync(target)) {
        safePath(fs, target);
        if (!replace && read(identity)) return;
      }
      stage = path.join(root, crypto.randomUUID() + '.next');
      fd = fs.openSync(stage, 'wx');
      ownsStage = true;
      fs.writeFileSync(fd, bytes);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(stage, target);
      stage = null;
    } catch (_) {
      // A read-only/full installation still supports session-memory previews.
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) {} }
      if (stage && ownsStage) {
        try { safePath(fs, stage); fs.unlinkSync(stage); } catch (_) {}
      }
    }
  }

  return { read, write, fileFor };
}

function ensureWritableDirectory(target) {
  ensureRoot(fs, target);
  const accessProbe = path.join(target, '.write-' + crypto.randomUUID());
  const fd = fs.openSync(accessProbe, 'wx');
  try { fs.closeSync(fd); } finally { fs.unlinkSync(accessProbe); }
}

function migrateThumbnails(source, target) {
  ensureWritableDirectory(target);
  if (!source || !fs.existsSync(source)) return [];
  safePath(fs, source, true);
  let count = 0, total = 0;
  const files = [], copied = [];
  for (const name of fs.readdirSync(source)) {
    if (!/^[a-f0-9]{64}\.jpg$/.test(name)) continue;
    const bytes = safePath(fs, path.join(source, name)).size;
    total += bytes;
    if (++count > 16384 || bytes > MAX_IMAGE_BYTES || total > 512 * MAX_IMAGE_BYTES) throw Error('缩略图迁移超过容量上限。');
    files.push(name);
  }
  for (const name of files) {
    const input = path.join(source, name), output = path.join(target, name);
    const bytes = fs.readFileSync(input);
    if (bytes.length > MAX_IMAGE_BYTES || !isJPEG(bytes)) throw Error('缩略图文件损坏，原目录保留。');
    if (!fs.existsSync(output)) {
      const stage = path.join(target, crypto.randomUUID() + '.next');
      const writer = fs.openSync(stage, 'wx');
      try {
        try { fs.writeFileSync(writer, bytes); fs.fsyncSync(writer); } finally { fs.closeSync(writer); }
        try { fs.linkSync(stage, output); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      } finally { fs.unlinkSync(stage); }
    }
    if (safePath(fs, output).size !== bytes.length || !fs.readFileSync(output).equals(bytes)) throw Error('目标缩略图与原文件不一致，未切换目录。');
    copied.push({input,output,hash:crypto.createHash('sha256').update(bytes).digest('hex')});
  }
  return copied;
}
module.exports = { createThumbnailStore, isJPEG, MAX_IMAGE_BYTES, ensureWritableDirectory, migrateThumbnails };

// Derive only the JPEG names that a known row can own. A shared, moved or
// inaccessible source does not give permission to erase a guessed file.
function ownedStills(root,rows,keep=[]) {
  const disk=createThumbnailStore(root),known=new Set(),shared=new Set(keep.map(row=>row.sha256));
  for(const row of rows){
    if(!root||!row.filePath||row.missing||shared.has(row.sha256))continue;
    let stat;
    try { stat=safePath(fs,row.filePath); }catch{ continue; }
    if(stat.size!==row.bytes)continue;
    const stamp=[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
    for(const frame of [{ordinal:0},...row.records.map(note=>note.frame)]){
      if(!frame)continue;
      const key=[row.sha256,frame.ordinal??'t'+frame.time,stamp].join(':');
      known.add(disk.fileFor(key));
    }
  }
  return known;
}
function imageHash(file){
  if(safePath(fs,file).size>MAX_IMAGE_BYTES)throw Error('缩略图体积超限。');
  const bytes=fs.readFileSync(file);
  if(!isJPEG(bytes))throw Error('缩略图已变化。');
  return crypto.createHash('sha256').update(bytes).digest('hex');
}
function retireStills(root,rows,keep=[],moved=null){
  const names=ownedStills(root,rows,keep);
  let retained=0;
  for(const item of moved||Array.from(names,input=>({input}))){
    try{
      if(!names.has(item.input)){retained++;continue;}
      if(!fs.existsSync(item.input))continue;
      const hash=imageHash(item.input);
      if(moved&&(item.hash!==hash||imageHash(item.output)!==hash)){retained++;continue;}
      fs.unlinkSync(item.input);
    }catch{retained++;}
  }
  return retained;
}
module.exports.retireStills=retireStills;
