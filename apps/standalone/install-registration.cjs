'use strict';
const fs = require('node:fs'), path = require('node:path');
const { createPathPreferences } = require('./storage-paths.cjs');

function prepareInstalled(profile, linkage) {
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
}
function registerInstalled(profile, executable, entry, linkage = require('./runtime/eagle-linkage.cjs'), options) {
  prepareInstalled(profile,linkage);
  return linkage.registerStandalone(profile, executable, entry, options);
}
// A manual launch may switch the Eagle handoff away from the plug-in. Do not
// publish that decision until this profile and its original library are usable.
async function openStorage(options, registration, retry) {
  for (;;) {
    try {
      const storage = require('./storage-paths.cjs').resolveStorage(options);
      if (registration) prepareInstalled(options.profile,registration.linkage);
      // The renderer must also finish thumbnail migration, acquire its session
      // lease and successfully open the library before replacing plugin mode.
      return {...storage, commitRegistration() {
        if (!registration) return;
        const {executable, entry, linkage} = registration;
        // Registration is optional once the host is running. A full or locked
        // profile must not prevent tray reactivation or drain of the open queue.
        try {
          storage.annotationDirectory();
          linkage.registerStandalone(options.profile,executable,entry,{manual:true});
        } catch (_) {
          return 'Eagle 联动未能完成登记。请检查原磁盘、可用空间和目录权限，退出后重新打开 Framilo。';
        }
      }};
    } catch (error) {
      if (!retry) throw error;
      if (!await retry(error)) return null;
    }
  }
}
module.exports = { registerInstalled, openStorage };
