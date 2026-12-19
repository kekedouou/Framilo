'use strict';
const path = require('node:path'), fs = require('node:fs');
const { createBridge, validPath, validId, canonical, digest, safe } = require('./runtime/eagle-linkage.cjs');
const { createAnnotationStore } = require('./runtime/drawing-store.cjs');
const { createClient, itemPath, verifyOperation, commentDigest } = require('./eagle-client.cjs');
const { reconcile, same } = require('./eagle-reconcile.cjs');
const { fingerprint } = require('./library-store.cjs');
const noteOf = record => ({ id: record.id, time: record.frame.time, text: record.text, deleted: record.deleted, revision: record.revision });
const original = (row, id) => row.records.find(note => note.id === id);

function createSync({ profile, library, client = createClient(), changed = () => {}, protect = () => {},
  drawings = createAnnotationStore, legacyPluginRoots = [], eagleDragRoot } = {}) {
  const bridge = createBridge(profile, { maxBytes: 12 * 1024 * 1024 });
  const localLibrary = library.snapshot().id;
  const legacyName = 'ledger-' + localLibrary;
  const legacyScope = bridge.read(legacyName)?.scope;
  function ledgerName(scope) {
    if (legacyScope && canonical(legacyScope) === canonical(scope)) return legacyName;
    return 'ledger-' + digest(JSON.stringify([localLibrary, canonical(scope)]));
  }
  const readLedger = scope => bridge.read(ledgerName(scope));
  const writeLedger = ledger => bridge.write(ledgerName(ledger.scope), ledger);
  const getRow = id => library.snapshot().media.find(row => row.id === id);
  let busy = null, active = null;
  function serialized(job) {
    const current = Promise.resolve().then(job);
    busy = current;
    return current.finally(() => { if (busy === current) busy = null; });
  }
  async function supportsComments() {
    const app = await client.version().catch(() => null);
    if (!app) return false;
    const major = Number(/^([0-9]+)\./.exec(app.version)?.[1]);
    const build = /^(?:build\s*)?(\d{1,4})$/i.exec(String(app.buildVersion));
    return major > 4 || major === 4 && (build ? Number(build[1]) >= 22 : /^\d{8}$/.test(String(app.buildVersion)));
  }
  function drawingSources() {
    const known = new Map();
    const pluginRoot = bridge.read('plugin')?.root;
    for (const root of [pluginRoot, ...legacyPluginRoots].filter(validPath)) {
      try {
        safe(root, true);
        const manifest = path.join(root, 'manifest.json');
        if (safe(manifest).size > 32768) continue;
        const info = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        if (info.name === 'Framilo' && ['EVAVIDEOANALYSIS20261011','65709e49-3320-4c75-8925-526e55dd0ecb'].includes(info.id))
          known.set(canonical(root), root);
      } catch (_) { /* An unverified directory is not a drawing source. */ }
    }
    return [...known.values()];
  }
  function localNotes(row, links) {
    const linkedIds = new Set(links.map(link => link.local));
    return (row?.records || []).filter(note => (!row.cleared || !note.deleted) &&
      (note.text || linkedIds.has(note.id))).map(noteOf);
  }
  function locallyChanged(entry, row) {
    if (!row || row.cleared || row.hiddenFromGallery) return false;
    const links = new Map(entry.links.map(link => [link.local, link]));
    return localNotes(row, entry.links).some(note => {
      const base = links.get(note.id)?.base;
      return note.deleted ? !!base : !same(note, base);
    });
  }
  async function prepare(ledger, id, { opening = false, requiredFile } = {}) {
    const { scope } = ledger;
    const saved = ledger.items.find(entry => entry.id === id);
    const mapped = saved && getRow(saved.mediaId);
    if (!opening && (!mapped || mapped.cleared || mapped.hiddenFromGallery)) return null;
    const [item] = await client.items(scope, [id]);
    if (!item || item.id !== id) return null;
    const file = itemPath(scope, item);
    // An older library-wide import could bind an unrelated external copy by name and hash.
    // Keep that local card intact. Only a row in this Eagle item's folder has its identity.
    const previous = mapped?.filePath && canonical(path.dirname(mapped.filePath)) === canonical(path.dirname(file)) ? mapped : null;
    const detach = !!saved && !previous;
    if (detach && !opening) return null;
    if (requiredFile && canonical(file) !== canonical(requiredFile)) throw Error('拖入的视频路径与 Eagle 素材不一致。');
    if (!fs.existsSync(file)) return null;
    const stat = safe(file), stamp = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    const source = previous && saved.stamp === stamp && canonical(saved.file) === canonical(file) ?
      { sha256: previous.sha256, bytes: previous.bytes } : await library.inspectSource(file);
    if (previous && (previous.sha256 !== source.sha256 || previous.bytes !== source.bytes))
      throw Error('Eagle 视频内容已变化，原标注保留。');
    const remote = await client.comments(scope, id);
    const state = library.snapshot();
    const row = previous ? state.media.find(row => row.id === previous.id) : state.media.find(row =>
      row.filePath && canonical(row.filePath) === canonical(file) && row.sha256 === source.sha256 && row.bytes === source.bytes);
    const previousLinks = previous ? saved.links : [];
    const links = row?.cleared ? previousLinks.map(link => ({ ...link, base:null })) : previousLinks;
    const drawing = [];
    if (opening) for (const root of drawingSources()) {
      const store = drawings({ pluginRoot:root }), entry = { scope:{ libraryPath:scope, itemId:id } };
      const value = store.read(entry.scope);
      const groups = value.records.filter(group => group.sourceSha256 === source.sha256);
      if (groups.length) drawing.push({ entry, store, value, groups });
    }
    return { id, file, row, stamp, source, detach, links, local:localNotes(row,links), remote, drawing, revision:state.revision };
  }

  function updateLink(entry, local, remote, link) {
    if (link) entry.links = entry.links.filter(pair => pair.local !== link.local && pair.remote !== link.remote);
    if (local && remote) entry.links.push({ local, remote: remote.id, base: remote });
  }
  async function recover(ledger, id) {
    const entry = ledger.items.find(item => item.id === id);
    const legacyPending = ledger.pending?.item === id;
    const issued = legacyPending ? ledger.pending.issued : entry?.pending;
    if (!issued) return;
    const notes = await client.comments(ledger.scope, id);
    const { operation, returnedId } = issued;
    const verified = await verifyOperation(notes, issued);
    if (verified.confirmed) {
      updateLink(entry, operation.local?.id, verified.note, operation.link);
    } else if (returnedId && operation.local) {
      // Eagle acknowledged this exact ID, then its text may have been edited again.
      // Reconcile against what we wrote; keep the newer remote edit or deletion.
      updateLink(entry, operation.local.id, { id:returnedId, time:operation.local.time, text:operation.local.text }, operation.link);
    } else if (operation.kind === 'add') {
      const unchanged = issued.beforeDigest ? issued.beforeDigest === commentDigest(notes) :
        issued.before.length === 0 && notes.length === 0;
      if (!unchanged) throw Error('这条新增标注在 Eagle 的写入结果仍有歧义，已保留本地记录。');
    }
    // The original add was not observed on an unchanged baseline. For a mutation
    // of a known ID, reconcile with its current value. In either case use the
    // latest local edit or deletion instead of replaying the stale POST verbatim.
    if (legacyPending) ledger.pending = null;
    else delete entry.pending;
    writeLedger(ledger);
  }
  async function apply(ledger, plan) {
    await client.ensure(ledger.scope); protect();
    if (library.snapshot().revision !== plan.revision) throw Error('独立版记录已变化，请重新检查。');
    let row = plan.row;
    if (!row) row = await library.register(plan.file, { expected: plan.source, track: false, eagleSource: true });
    if (row.eagleSource !== true) row = library.markEagleSource(row.id);
    if (row.missing || !fs.existsSync(row.filePath)) row = await library.relink(row.id, plan.file);
    let entry = ledger.items.find(item => item.id === plan.id);
    if (!entry) { entry = { id: plan.id, mediaId: row.id, links: [] }; ledger.items.push(entry); }
    if (plan.detach) { entry.mediaId = row.id; entry.links = []; }
    if (entry.mediaId !== row.id) throw Error('视频关联发生变化。');
    entry.file = plan.file; entry.stamp = plan.stamp; entry.automatic = true;
    for (const { entry: sourceEntry, store, value, groups } of plan.drawing || []) {
      if (store.read(sourceEntry.scope).token !== value.token) throw Error('旧圈画在核对后发生变化。');
      const existing = new Set(getRow(row.id).records.filter(record => !(row.cleared && record.deleted)).map(record => record.id));
      const incoming = groups.filter(group => !existing.has('eagle-drawing-' + digest(group.id).slice(0,40)));
      library.importEagleDrawings(row.id, incoming, { restore: row.cleared === true });
      const after = getRow(row.id);
      if (!incoming.every(group => after.records.some(record =>
        record.id === 'eagle-drawing-' + digest(group.id).slice(0,40) &&
        JSON.stringify(record.objects) === JSON.stringify(group.objects)))) throw Error('旧圈画读回失败，原件保留。');
    }
    const { operations } = reconcile(plan.local, plan.remote, plan.links);
    for (const operation of operations) {
      protect();
      const currentRow = getRow(row.id), localId = operation.local?.id || operation.link?.local;
      const expected = original(row, localId)?.revision ?? null;
      const currentLocal = original(currentRow, localId);
      if ((currentLocal?.revision ?? null) !== expected) throw Error('独立版标注在核对后发生变化。');
      let local = localId, remote = operation.remote;
      if (operation.kind === 'pull') {
        if (!local) {
          // A split may have kept the original local ID for a different Eagle comment.
          const parts = [ledger.scope, plan.id, remote.id];
          let suffix = 0;
          do {
            local = 'eagle-note-' + digest(JSON.stringify(suffix ? [...parts,suffix] : parts)).slice(0,40);
            suffix++;
          } while (entry.links.some(link => link.local === local && link.remote !== remote.id));
        }
        const prior = original(currentRow, local);
        if (!prior || prior.deleted || prior.text !== remote.text || prior.frame.time !== remote.time) library.applyEagleRecord(row.id, local, remote, prior?.revision ?? null);
      } else if (operation.kind === 'retire') {
        library.applyEagleRecord(row.id, local, null, expected);
      } else if (operation.kind !== 'bind') {
        remote = await client.mutate(ledger.scope, plan.id, operation, issued => {
          entry.pending = issued; writeLedger(ledger);
        });
        delete entry.pending;
      }
      updateLink(entry, local, remote, operation.link); writeLedger(ledger);
    }
    writeLedger(ledger);
    if (row.cleared) library.restoreEagleSync(row.id);
    await client.ensure(ledger.scope);
    return getRow(row.id);
  }

  async function refresh() {
    if (busy || !library.snapshot().media.some(row => row.eagleSource)) return null;
    return serialized(async () => {
      try {
        protect();
        const scope = await client.library().catch(() => null);
        if (!scope) return null;
        if (!readLedger(scope)) return null;
        const release = bridge.lease(scope);
        try {
          const ledger = readLedger(scope);
          const rows = new Map(library.snapshot().media.map(row => [row.id,row]));
          const work = ledger.items.filter(entry => {
            if (rows.get(entry.mediaId)?.hiddenFromGallery) return false;
            if (rows.get(entry.mediaId)?.cleared && active?.id === entry.id && canonical(active.scope) === canonical(scope))
              active = null;
            const isOpen = active?.id === entry.id && canonical(active.scope) === canonical(scope);
            return entry.automatic && (isOpen || entry.pending || locallyChanged(entry,rows.get(entry.mediaId)));
          });
          if (!work.length) return { status:'linked' };
          if (!await supportsComments()) return null;
          let issue;
          for (const entry of work) {
            try {
              await recover(ledger,entry.id);
              const plan = await prepare(ledger,entry.id);
              if (plan && reconcile(plan.local,plan.remote,plan.links).operations.length) {
                await apply(ledger,plan); changed();
              }
            } catch (error) {
              if (error.code === 'FRAMILO_DRAFT_ACTIVE') throw error;
              issue ||= error;
            }
          }
          return issue ? { status:'blocked', reason:issue.message } : { status:'linked' };
        } finally { release(); }
      } catch (error) {
        if (error.code === 'FRAMILO_DRAFT_ACTIVE') return null;
        return { status:'blocked', reason:error.message };
      }
    });
  }
  async function open(item, requiredFile, expectedRowId) {
    while (busy) await busy.catch(() => {});
    return serialized(async () => {
      const scope = item.library, id = item.itemId;
      if (!validPath(scope) || (id !== null && !validId(id))) throw Error('Eagle 视频身份无效。');
      if (id === null) { active = null; return null; }
      const currentScope = await client.library().catch(() => null);
      if (!currentScope || canonical(currentScope) !== canonical(scope)) {
        const saved = readLedger(scope)?.items.find(entry => entry.id === id);
        if (requiredFile && saved?.file && canonical(requiredFile) === canonical(saved.file)) {
          const row = getRow(saved.mediaId);
          if (!row?.filePath || canonical(row.filePath) !== canonical(requiredFile)) return null;
          if (expectedRowId && row.id !== expectedRowId) throw Error('视频关联已变化，请重新打开。');
          active = { scope,id };
          return row;
        }
        if (requiredFile) return null;
        throw Error('请在 Eagle 中打开此视频所在的资料库。');
      }
      if (!await supportsComments()) {
        if (requiredFile) return null;
        throw Error('视频标注同步需要 Eagle 4.0 Build 22 或更高版本。');
      }
      protect();
      const release = bridge.lease(scope);
      try {
        const ledger = readLedger(scope) || { scope, items:[], pending:null };
        let plan = await prepare(ledger,id,{ opening:true, requiredFile });
        if (expectedRowId && plan && plan.row?.id !== expectedRowId) throw Error('视频关联已变化，请重新打开。');
        if (ledger.pending?.item === id || ledger.items.find(entry => entry.id === id)?.pending) {
          await recover(ledger,id);
          plan = await prepare(ledger,id,{ opening:true, requiredFile });
          if (expectedRowId && plan && plan.row?.id !== expectedRowId) throw Error('视频关联已变化，请重新打开。');
        }
        if (!plan) {
          if (requiredFile) return null;
          throw Error('Eagle 中选中的视频不可用。');
        }
        const row = await apply(ledger,plan);
        active = { scope,id }; changed(); return row;
      } finally { release(); }
    });
  }
  async function resolveFile(file) {
    if (!validPath(file)) return null;
    const parent = path.dirname(file), images = path.dirname(parent), scope = path.dirname(images);
    const id = path.basename(parent).match(/^([A-Za-z0-9_-]{1,80})\.info$/i)?.[1];
    if (id && path.basename(images).toLowerCase() === 'images' && /\.library$/i.test(scope))
      return { library:scope, itemId:id, filePath:file };
    if (!eagleDragRoot || !canonical(file).startsWith(canonical(eagleDragRoot) + path.sep)) return null;
    const current = await client.library().catch(() => null);
    if (!current) return null;
    try {
      const selected = await client.selected(current);
      if (selected.length !== 1) return null;
      const [item] = selected, original = itemPath(current,item);
      if (safe(file).size !== safe(original).size) return null;
      const [copy,source] = await Promise.all([fingerprint(file),library.inspectSource(original)]);
      if (copy.sha256 !== source.sha256 || copy.bytes !== source.bytes) return null;
      return { library:current, itemId:item.id, filePath:original };
    } catch (_) {
      // Selection, library or source may disappear while inspecting a temporary copy.
      return null;
    }
  }
  async function openFile(file, expectedRowId) {
    const item = await resolveFile(file);
    return item ? open(item,item.filePath,expectedRowId) : null;
  }
  return { refresh, resolveFile, open, openFile, deactivate: () => { active = null; }, pending: () => busy };
}
module.exports = { createSync };
