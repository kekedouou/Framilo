'use strict';
const path = require('node:path').win32;
const crypto = require('node:crypto');

// The profile stays discoverable across reinstallations, including a change of drive.
// On other volumes do not share one fixed, writable directory between accounts.
function defaultStorageRoot({ profile, appRoot }) {
  const volume = path.parse(appRoot).root;
  if (!/^[A-Z]:\\$/i.test(volume)) throw Error('请使用本机安装盘。');
  if (path.parse(profile).root.toLowerCase() === volume.toLowerCase()) return profile;
  const account = crypto.createHash('sha256').update(path.resolve(profile).toLowerCase()).digest('hex').slice(0, 16);
  return path.join(volume, 'FramiloData', account);
}
module.exports = { defaultStorageRoot };
