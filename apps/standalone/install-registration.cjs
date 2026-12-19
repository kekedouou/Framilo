'use strict';
const fs = require('node:fs'), path = require('node:path');
const { createPathPreferences } = require('./storage-paths.cjs');

function registerInstalled(profile, executable, entry, linkage = require('./runtime/eagle-linkage.cjs'), options) {
  const previous = linkage.installedTarget(linkage.createBridge(profile).read('standalone'));
  if (previous && fs.existsSync(path.join(profile, 'paths.json'))) {
    const legacy = path.join(previous.entry || path.dirname(previous.executable), 'app-data', 'thumbnails');
    const thumbnailRoot = path.join(profile, 'thumbnails');
    const paths = createPathPreferences({ profile, dataRoot: path.join(profile, 'data'),
      cacheRoot: path.join(profile, 'cache'), thumbnailRoot });
    const saved = paths.snapshot();
    if (linkage.canonical(saved.thumbnailRoot) === linkage.canonical(legacy)) {
      // The thumbnail store rebuilds stills on demand. Leave the old portable folder intact.
      paths.save({ ...saved, thumbnailRoot });
    }
  }
  return linkage.registerStandalone(profile, executable, entry, options);
}
module.exports = { registerInstalled };
