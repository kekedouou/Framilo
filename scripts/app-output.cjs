'use strict';
const fs = require('fs'), path = require('path');
function createOutput(workspace) {
  const root = path.resolve(workspace), same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  function check(file) {
    const absolute = path.resolve(file), relative = path.relative(root, absolute);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('生成文件超出工作目录范围。');
    let cursor = absolute;
    while (true) {
      try {
        const stat = fs.lstatSync(cursor);
        if (stat.isSymbolicLink() || !same(fs.realpathSync(cursor), cursor)) throw Error('生成路径包含链接或目录身份不符。');
        if (cursor !== absolute && !stat.isDirectory()) throw Error('生成路径祖先不是目录。');
        if (cursor === absolute && !stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)) throw Error('生成文件身份不安全。');
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const parent = path.dirname(cursor); if (parent === cursor) break; cursor = parent;
    }
    return absolute;
  }
  function write(file, bytes) {
    const target = check(file); fs.mkdirSync(path.dirname(target), { recursive: true }); check(target);
    fs.writeFileSync(target, bytes);
  }
  return { check, write };
}
module.exports = { createOutput };
