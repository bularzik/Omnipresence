// op-ckb: importing a synced Campaign Companion campaign folder must leave
// exactly one Notes journal. The companion creates its own Notes journal when
// a campaign folder appears without one, so Omnipresence creates the folder
// without other modules' flags, imports the members, and only then applies
// those flags.
import { test, expect, chromium } from '@playwright/test';
import { loginToFoundry } from './helpers.js';
import { cleanup, ROOT_NAME, SUB_NAME } from './folder-helpers.js';

const CC = 'mej-campaign-companion';
const NOTES_NAME = `Notes — ${ROOT_NAME}`;
let browser, gmContext, gmPage, companionActive;

test.beforeAll(async () => {
  browser = await chromium.launch();
  gmContext = await browser.newContext();
  gmPage = await gmContext.newPage();
  await loginToFoundry(gmPage, 'Gamemaster');
  companionActive = await gmPage.evaluate(cc => !!game.modules.get(cc)?.active, CC);
});
test.afterAll(async () => { await gmContext?.close(); await browser?.close(); });

// Notes journals the companion tracks inside the probe tree.
const notesInTree = page => page.evaluate(({ CC, ROOT_NAME }) =>
  game.journal.filter(j => j.flags?.[CC]?.notesEntry === true && j.folder?.name?.startsWith(ROOT_NAME)).map(j => j.name),
{ CC, ROOT_NAME });

test('importing a campaign folder leaves exactly one Notes journal', async () => {
  test.skip(!companionActive, 'mej-campaign-companion is not active in this world');
  // A killed earlier run must not leave a second probe root behind.
  await cleanup(gmPage);
  try {
    // A synced campaign: root with a subfolder, one Notes journal, then the
    // campaign flag (set last so the companion finds its Notes journal).
    await gmPage.evaluate(async ({ CC, ROOT_NAME, SUB_NAME, NOTES_NAME }) => {
      const { FolderSync } = await import('/modules/omnipresence/scripts/folder-sync.js');
      const Folder = CONFIG.Folder.documentClass;
      const root = await Folder.create({ name: ROOT_NAME, type: 'JournalEntry' });
      await Folder.create({ name: SUB_NAME, type: 'JournalEntry', folder: root.id });
      await JournalEntry.create({ name: NOTES_NAME, folder: root.id, flags: { [CC]: { notesEntry: true, notes: {} } },
        pages: [{ name: 'p', type: 'text', text: { content: '<p>n</p>' } }] });
      await root.update({ flags: { [CC]: { campaign: { ownershipDefault: 2 } } } }, { omnipresenceInternal: true });
      await FolderSync.markFolder(root);
    }, { CC, ROOT_NAME, SUB_NAME, NOTES_NAME });
    await expect.poll(() => notesInTree(gmPage), { message: 'source world has one Notes journal' }).toHaveLength(1);

    // Simulate another world: nothing local, the pack tree exists.
    await gmPage.evaluate(async ({ ROOT_NAME }) => {
      const { FolderSync } = await import('/modules/omnipresence/scripts/folder-sync.js');
      for (const j of game.journal.filter(j => j.folder?.name?.startsWith(ROOT_NAME))) await j.delete({ omnipresenceInternal: true });
      for (const f of game.folders.filter(f => f.name.startsWith(ROOT_NAME) && f.folder)) await f.delete({ omnipresenceInternal: true });
      await game.folders.getName(ROOT_NAME).delete({ omnipresenceInternal: true });
      await FolderSync.reconcileFolders();
    }, { ROOT_NAME });

    // Let anything the companion creates reactively land before counting.
    await gmPage.waitForTimeout(4_000);
    const notes = await notesInTree(gmPage);
    expect(notes, 'imported campaign has exactly one Notes journal').toEqual([NOTES_NAME]);

    const flagged = await gmPage.evaluate(({ CC, ROOT_NAME }) =>
      !!game.folders.getName(ROOT_NAME)?.flags?.[CC]?.campaign, { CC, ROOT_NAME });
    expect(flagged, 'campaign flag applied after the members').toBe(true);
  } finally {
    await cleanup(gmPage);
  }
});
