(function (root, factory) {
  const api = factory(); if (typeof module === 'object') module.exports = api; if (typeof window === 'object') window.FramiloGalleryLayout = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  function layout(ratios, width, targetHeight = 170) {
    if (!Array.isArray(ratios) || ratios.some(r => !Number.isFinite(r) || r <= 0) || !Number.isFinite(width) || width <= 0) throw Error('无效的缩略图几何尺寸。');
    const gap = 8, groups = [];
    let row = [], sum = 0;
    const finish = () => { groups.push({ row, sum }); row = []; sum = 0; };
    for (let index = 0; index < ratios.length; index++) {
      const ratio = ratios[index];
      const availableWithNext = width - row.length * gap;
      const heightWithNext = availableWithNext / (sum + ratio);
      if (row.length && heightWithNext <= targetHeight) {
        const currentHeight = (width - (row.length - 1) * gap) / sum;
        if (availableWithNext <= 0 || currentHeight - targetHeight < targetHeight - heightWithNext) finish();
      }
      row.push(index); sum += ratio;
      if (index < ratios.length - 1 && (width - (row.length - 1) * gap) / sum <= targetHeight) finish();
    }
    if (row.length) finish();
    let top = 0;
    return groups.map(({ row: indices, sum }, index) => {
      const fitHeight = (width - (indices.length - 1) * gap) / sum;
      const height = index < groups.length - 1 ? fitHeight : Math.min(fitHeight, 220, 360 / Math.max(...indices.map(i => ratios[i])));
      const value = { top, height, items: indices.map(index => ({ index, width: ratios[index] * height })) };
      top += height + 12; return value;
    });
  }
  return { layout };
});
