import { expect } from '@playwright/test';
// Shared helpers for the journal-folder-sync e2e specs (Increment 1 and
// beyond): build a probe tree, and clean up every probe artefact local and
// pack, regardless of state.

export const PACK = 'omnipresence.omnipresence-journals';
export const ROOT_NAME = 'Omni Folder Probe';
export const SUB_NAME = 'Omni Folder Probe Sub';

// Build root/sub with one journal each; returns local ids.
export async function buildTree(page) {
  return page.evaluate(async ({ ROOT_NAME, SUB_NAME }) => {
    const Folder = CONFIG.Folder.documentClass;
    const root = await Folder.create({ name: ROOT_NAME, type: 'JournalEntry' });
    const sub = await Folder.create({ name: SUB_NAME, type: 'JournalEntry', folder: root.id, color: '#336699' });
    const j1 = await JournalEntry.create({ name: `${ROOT_NAME} J1`, folder: root.id, pages: [{ name: 'p', type: 'text', text: { content: '<p>one</p>' } }] });
    const j2 = await JournalEntry.create({ name: `${ROOT_NAME} J2`, folder: sub.id, pages: [{ name: 'p', type: 'text', text: { content: '<p>two</p>' } }] });
    return { rootId: root.id, subId: sub.id, j1: j1.id, j2: j2.id };
  }, { ROOT_NAME, SUB_NAME });
}

// Build root/sub with one journal each, then mark the root so the tree and
// members are pushed to the pack. Returns the root's omnipresence id and the
// sub folder's omnipresence id.
export async function buildAndMark(page) {
  return page.evaluate(async ({ ROOT_NAME, SUB_NAME }) => {
    const { FolderSync } = await import('/modules/omnipresence/scripts/folder-sync.js');
    const Folder = CONFIG.Folder.documentClass;
    const root = await Folder.create({ name: ROOT_NAME, type: 'JournalEntry' });
    const sub = await Folder.create({ name: SUB_NAME, type: 'JournalEntry', folder: root.id });
    await JournalEntry.create({ name: `${ROOT_NAME} J1`, folder: root.id, pages: [{ name: 'p', type: 'text', text: { content: '<p>one</p>' } }] });
    await JournalEntry.create({ name: `${ROOT_NAME} J2`, folder: sub.id, pages: [{ name: 'p', type: 'text', text: { content: '<p>two</p>' } }] });
    const rootId = await FolderSync.markFolder(root);
    return { rootId, subOmni: sub.getFlag('omnipresence', 'id') };
  }, { ROOT_NAME, SUB_NAME });
}

// Remove every probe artefact, local and pack, regardless of state.
export async function cleanup(page) {
  await page.evaluate(async ({ PACK, ROOT_NAME }) => {
    const { FolderSync } = await import('/modules/omnipresence/scripts/folder-sync.js');
    for (const f of game.folders.filter(f => f.name === ROOT_NAME)) {
      if (FolderSync.isRoot(f)) await FolderSync.unmarkFolder(f);
    }
    // By name prefix and by location: another module may add journals inside a
    // probe folder under its own name (Campaign Companion's "Notes — <campaign>").
    const inProbeFolder = d => d.folder?.name?.startsWith(ROOT_NAME);
    for (const j of game.journal.filter(j => j.name.startsWith(ROOT_NAME) || inProbeFolder(j))) await j.delete({ omnipresenceInternal: true });
    // Any depth: "Remove Folder" on a root moves its subfolders to the top level.
    const subs = game.folders.filter(f => f.name.startsWith(ROOT_NAME) && f.name !== ROOT_NAME)
      .sort((a, b) => b.depth - a.depth);
    for (const f of subs) await f.delete({ omnipresenceInternal: true });
    for (const f of game.folders.filter(f => f.name === ROOT_NAME)) await f.delete({ omnipresenceInternal: true });
    const pack = game.packs.get(PACK);
    const packProbeFolders = new Set(pack.folders.filter(f => f.name.startsWith(ROOT_NAME)).map(f => f.id));
    for (const d of await pack.getDocuments()) {
      if (d.name.startsWith(ROOT_NAME) || packProbeFolders.has(d._source.folder)) await d.delete({ omnipresenceInternal: true });
    }
    for (const f of [...pack.folders].reverse()) if (f.name.startsWith(ROOT_NAME)) await f.delete({ omnipresenceInternal: true });
  }, { PACK, ROOT_NAME });
}

// Snapshot the pack's probe-related documents, folders, and root tombstone
// state for a given root omnipresence id.
export const packState = (page, rootId) => page.evaluate(async ({ PACK, ROOT_NAME, rootId }) => {
  const pack = game.packs.get(PACK);
  const docs = await pack.getDocuments();
  const packRoot = pack.folders.get(rootId);
  return {
    names: docs.filter(d => d.name.startsWith(ROOT_NAME)).map(d => d.name).sort(),
    foldersByName: Object.fromEntries(docs.filter(d => d.name.startsWith(ROOT_NAME)).map(d => [d.name, d._source.folder])),
    tombstones: packRoot?.getFlag('omnipresence', 'tombstones') ?? null,
    deleted: packRoot?.getFlag('omnipresence', 'deleted') ?? false,
    packFolderNames: pack.folders.filter(f => f.name.startsWith(ROOT_NAME)).map(f => f.name).sort()
  };
}, { PACK, ROOT_NAME, rootId });

// Poll packState until `predicate` holds (or `timeout` elapses, failing the
// test with `message`). Replaces fixed waits after a debounced push or a hook
// chain: the push debounce is ~2s but a loaded server (v14 full runs) can
// stretch it past any fixed budget, so wait for the state itself.
export async function waitForPackState(page, rootId, predicate, message, timeout = 20_000) {
  let last = null;
  await expect.poll(async () => { last = await packState(page, rootId); return predicate(last); }, { timeout, message }).toBe(true);
  return last;
}
