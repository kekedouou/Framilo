'use strict';

const visible = note => note && !note.deleted ? note : null;
const same = (a, b) => !a || !b ? !a && !b : a.text === b.text && Math.abs(a.time - b.time) < .000001;

function reconcile(local, remote, links) {
  const availableLocal = new Map(local.map(note => [note.id, note]));
  const availableRemote = new Map(remote.map(note => [note.id, note]));
  const operations = [];
  for (const link of links) {
    const left = visible(availableLocal.get(link.local)), right = availableRemote.get(link.remote) || null;
    availableLocal.delete(link.local); availableRemote.delete(link.remote);
    const localChanged = !same(left, link.base), remoteChanged = !same(right, link.base);
    if (same(left, right)) {
      if (localChanged) operations.push({ kind: 'bind', local: left, remote: right, link });
      continue;
    }
    const operation = { local: left, remote: right, link };
    if (localChanged && remoteChanged) {
      if (left && right) {
        // Local revisions are counters, not wall-clock times comparable to Eagle's.
        // Split this one pair. Both edits retain their timestamp and identity.
        operations.push({ kind:'add', local:left, remote:null, link });
        operations.push({ kind:'pull', local:null, remote:right });
      } else operations.push({ ...operation, kind:left ? 'add' : 'pull' });
      continue;
    }
    const push = localChanged;
    operations.push({ ...operation, kind: push ? (left ? right ? 'update' : 'add' : 'remove') : right ? 'pull' : 'retire' });
  }
  for (const left of availableLocal.values()) {
    if (!visible(left)) continue;
    const matches = [...availableRemote.values()].filter(right => same(left, right));
    const localMatches = [...availableLocal.values()].filter(other => visible(other) && same(other, left));
    if (matches.length === 1 && localMatches.length === 1) {
      const [right] = matches;
      availableRemote.delete(right.id);
      operations.push({ kind: 'bind', local: left, remote: right });
    } else operations.push({ kind: 'add', local: left, remote: null });
  }
  for (const right of availableRemote.values()) operations.push({ kind: 'pull', local: null, remote: right });
  return { operations };
}
module.exports = { reconcile, same };
