'use strict';
const path = require('path').win32;
function defaultCacheRoot({ profile, appRoot, drives }) {
  const nonC = root => /^[D-Z]:\\$/i.test(root) && drives.some(d => d.toLowerCase() === root.toLowerCase());
  if (nonC(path.parse(profile).root)) return path.join(profile, 'media-cache');
  const drive = [path.parse(appRoot).root, ...drives].find(nonC);
  return drive ? path.join(drive, 'Framilo', 'cache') : null;
}
module.exports = { defaultCacheRoot };
