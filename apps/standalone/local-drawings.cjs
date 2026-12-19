'use strict';
const { createAnnotationStore } = require('./runtime/drawing-store.cjs');
function createLocalDrawings({ library }) {
  const preferences = createAnnotationStore({ pluginRoot: library.root });
  return Object.freeze({
    nativeDeletionIsAtomic: true,
    read: scope => library.drawingDocument(scope.itemId, scope.sourceSha256, undefined, scope.frames),
    save: (scope, records, token) => library.saveDrawings(scope.itemId, scope.sourceSha256, records, token, scope.frames, scope.duration),
    readVisibility: preferences.readVisibility, saveVisibility: preferences.saveVisibility,
    readStyles: preferences.readStyles, saveStyles: preferences.saveStyles
  });
}
module.exports = { createLocalDrawings };
