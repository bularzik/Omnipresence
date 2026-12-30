// op-5cc: two overlapping pushes of a never-pushed actor must leave exactly
// one shared copy (the journal push had this check-then-create race; actor
// pushes are now queued per sync id the same way).
import { test, expect, chromium } from '@playwright/test';
import { loginToFoundry, sweepProbes } from './helpers.js';

const NAME = 'Omni Push Race Probe';
let browser, gmContext, gmPage;

// Unenroll before deleting, as the other specs do: sweepProbes deletes the
// actor but would leave its registry entry behind. unenroll does not touch the
// binding record, so drop that explicitly (GM-only, in the bindings write queue).
async function cleanProbe(page) {
  await page.evaluate(async (NAME) => {
    const { SyncRegistry } = await import('/modules/omnipresence/scripts/sync-registry.js');
    const { Bindings } = await import('/modules/omnipresence/scripts/bindings.js');
    for (const a of game.actors.filter(a => a.name.startsWith(NAME))) {
      const omniId = a.getFlag('omnipresence', 'id');
      await SyncRegistry.unenroll(a);
      await Bindings.unbind(omniId);
    }
  }, NAME);
  await sweepProbes(page, NAME);
}

test.beforeAll(async () => {
  browser = await chromium.launch();
  gmContext = await browser.newContext();
  gmPage = await gmContext.newPage();
  await loginToFoundry(gmPage, 'Gamemaster');
  await cleanProbe(gmPage);
});
test.afterAll(async () => {
  await cleanProbe(gmPage);
  await gmContext?.close();
  await browser?.close();
});

test('overlapping pushes of a never-pushed actor leave exactly one shared copy', async () => {
  const out = await gmPage.evaluate(async (NAME) => {
    const { SyncEngine } = await import('/modules/omnipresence/scripts/sync-engine.js');
    const { SyncRegistry } = await import('/modules/omnipresence/scripts/sync-registry.js');
    const actor = await Actor.create({ name: NAME, type: 'character' });
    await SyncRegistry.enroll(actor);
    const omniId = actor.getFlag('omnipresence', 'id');
    const pack = game.packs.get(SyncEngine.PACK_ID);
    const before = (await pack.getDocuments()).filter(d => d.getFlag('omnipresence', 'id') === omniId).length;
    // Three at once: a debounced push, the login push and a manual one.
    await Promise.all([SyncEngine.push(actor), SyncEngine.push(actor), SyncEngine.push(actor)]);
    const copies = (await pack.getDocuments()).filter(d => d.getFlag('omnipresence', 'id') === omniId).length;
    return { before, copies };
  }, NAME);
  expect(out.before).toBe(0);
  expect(out.copies).toBe(1);
});
