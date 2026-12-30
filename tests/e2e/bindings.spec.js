// tests/e2e/bindings.spec.js — shared-copy bindings in the two field shapes
// most likely to break them: parallel pushes of new enrollments (Force Sync
// All) must keep every binding, and a deleted-then-re-imported actor (the
// documented recovery, op-74f) must be re-bound to its new local id and keep
// pushing. Needs only the Gamemaster.
import { test, expect, chromium } from '@playwright/test';
import { loginToFoundry, waitForGameReady } from './helpers.js';

const NAME = 'Omni Binding Probe';
let browser, ctx, gmPage;

test.beforeAll(async () => {
  browser = await chromium.launch();
  ctx = await browser.newContext();
  gmPage = await ctx.newPage();
  await loginToFoundry(gmPage, 'Gamemaster');
});

test.afterAll(async () => {
  await gmPage?.evaluate(async (NAME) => {
    const { SyncRegistry } = await import('/modules/omnipresence/scripts/sync-registry.js');
    const { SyncEngine } = await import('/modules/omnipresence/scripts/sync-engine.js');
    for (const a of game.actors.filter(a => a.name.startsWith(NAME))) { await SyncRegistry.unenroll(a); await a.delete(); }
    const pack = game.packs.get(SyncEngine.PACK_ID);
    for (const d of await pack.getDocuments()) if (d.name.startsWith(NAME)) await d.delete();
  }, NAME).catch(() => {});
  await ctx?.close();
  await browser?.close();
});

test('parallel pushes of new enrollments keep every binding', async () => {
  const bound = await gmPage.evaluate(async (NAME) => {
    const { SyncRegistry } = await import('/modules/omnipresence/scripts/sync-registry.js');
    const { SyncEngine } = await import('/modules/omnipresence/scripts/sync-engine.js');
    const { Bindings } = await import('/modules/omnipresence/scripts/bindings.js');
    const actors = [];
    for (let i = 0; i < 5; i++) {
      const a = await Actor.create({ name: `${NAME} Parallel ${i}`, type: 'npc' });
      await SyncRegistry.enroll(a);
      actors.push(a);
    }
    // The dashboard's Force Sync All shape: every push at once.
    await Promise.all(actors.map(a => SyncEngine.push(a)));
    return actors.map(a => Bindings.isBoundTo(a));
  }, NAME);
  expect(bound).toEqual([true, true, true, true, true]);
});

test('a deleted then re-imported actor is re-bound and keeps pushing', async () => {
  const out = await gmPage.evaluate(async (NAME) => {
    const { SyncRegistry } = await import('/modules/omnipresence/scripts/sync-registry.js');
    const { SyncEngine } = await import('/modules/omnipresence/scripts/sync-engine.js');
    const { Bindings } = await import('/modules/omnipresence/scripts/bindings.js');
    const pack = game.packs.get(SyncEngine.PACK_ID);
    const actor = await Actor.create({ name: `${NAME} Reimport`, type: 'npc' });
    const omniId = await SyncRegistry.enroll(actor);
    await SyncEngine.push(actor);
    const oldId = actor.id;
    await actor.delete();
    await SyncEngine.onLogin(); // re-imports from the pack under a new local id
    const back = game.actors.find(a => a.getFlag('omnipresence', 'id') === omniId);
    await back.update({ name: `${NAME} Reimport Edited` }, { omnipresenceInternal: true });
    await SyncEngine.push(back);
    pack.clear();
    const names = (await pack.getDocuments()).filter(d => d.getFlag('omnipresence', 'id') === omniId).map(d => d.name);
    return { newId: back.id !== oldId, bound: Bindings.isBoundTo(back), names };
  }, NAME);
  expect(out).toEqual({ newId: true, bound: true, names: [`${NAME} Reimport Edited`] });
});

test('a forged carrier of a not-yet-pushed id is refused, not bound (first-push race)', async () => {
  const out = await gmPage.evaluate(async (NAME) => {
    const { SyncRegistry } = await import('/modules/omnipresence/scripts/sync-registry.js');
    const { SyncEngine } = await import('/modules/omnipresence/scripts/sync-engine.js');
    const { Bindings } = await import('/modules/omnipresence/scripts/bindings.js');
    const pack = game.packs.get(SyncEngine.PACK_ID);
    // Victim: enrolled, never pushed — unbound and no copy yet.
    const victim = await Actor.create({ name: `${NAME} Victim`, type: 'npc' });
    const omniId = await SyncRegistry.enroll(victim);
    // Attacker stamps the victim's id and enrolled flag on their own actor.
    const forged = await Actor.create({
      name: `${NAME} Forged`, type: 'npc',
      flags: { omnipresence: { id: omniId, enrolled: true } }
    });
    await SyncEngine.push(forged);
    const binding = Bindings.get(omniId);
    const copies = (await pack.getDocuments()).filter(d => d.getFlag('omnipresence', 'id') === omniId).map(d => d.name);
    const dups = game.settings.get('omnipresence', Bindings.DUPLICATES) ?? {};
    const result = {
      boundToForged: !!binding && binding.id === forged.id,
      copies,
      recorded: omniId in dups,
      victimName: game.actors.get(victim.id).name
    };
    // Settle the recorded duplicate so it does not outlive the probe.
    const next = { ...dups }; delete next[omniId];
    await game.settings.set('omnipresence', Bindings.DUPLICATES, next);
    return result;
  }, NAME);
  expect(out).toEqual({ boundToForged: false, copies: [], recorded: true, victimName: `${NAME} Victim` });
});

// Written by reading, not run (op-5li).
test('deleting a bound actor removes its binding but keeps the shared copy', async () => {
  const out = await gmPage.evaluate(async (NAME) => {
    const { SyncRegistry } = await import('/modules/omnipresence/scripts/sync-registry.js');
    const { SyncEngine } = await import('/modules/omnipresence/scripts/sync-engine.js');
    const { Bindings } = await import('/modules/omnipresence/scripts/bindings.js');
    const pack = game.packs.get(SyncEngine.PACK_ID);
    let omniId = null;
    try {
      const actor = await Actor.create({ name: `${NAME} Gone`, type: 'npc' });
      omniId = await SyncRegistry.enroll(actor);
      await SyncEngine.push(actor);
      const before = Bindings.get(omniId);
      await actor.delete();
      // The delete hook queues the removal; wait for the serialized queue.
      await Bindings._writes;
      const after = Bindings.get(omniId);
      const copies = (await pack.getDocuments()).filter(d => d.getFlag('omnipresence', 'id') === omniId).length;
      return { bound: !!before, after, copies };
    } finally {
      // The deleted actor is gone, so the afterAll sweep cannot unenroll it: leave nothing behind.
      if (omniId) {
        for (const u of game.users) await SyncRegistry.removeFromSelection(u.id, 'actor', omniId).catch(() => {});
        pack.clear();
        for (const d of await pack.getDocuments()) if (d.getFlag('omnipresence', 'id') === omniId) await d.delete().catch(() => {});
        await Bindings.unbind(omniId).catch(() => {});
      }
    }
  }, NAME);
  expect(out).toEqual({ bound: true, after: null, copies: 1 });
});

// The sweep is wired into the login (omnipresence.js, after the reconcile), so this
// reloads the page rather than calling sweepDeletedBindings() directly.
test('a stale binding is swept at GM login; a live one and one whose id another document carries stay', async () => {
  const IDS = ['omni-probe-stale', 'omni-probe-live', 'omni-probe-carried'];
  const cleanup = () => gmPage.evaluate(async ({ NAME, IDS }) => {
    const { SyncRegistry } = await import('/modules/omnipresence/scripts/sync-registry.js');
    const { Bindings } = await import('/modules/omnipresence/scripts/bindings.js');
    for (const a of game.actors.filter(a => a.name.startsWith(`${NAME} Sweep`))) await a.delete().catch(() => {});
    for (const id of IDS) {
      await Bindings.unbind(id).catch(() => {});
      for (const u of game.users) await SyncRegistry.removeFromSelection(u.id, 'actor', id).catch(() => {});
    }
  }, { NAME, IDS });
  let out;
  try {
    await gmPage.evaluate(async ({ NAME }) => {
      const { Bindings } = await import('/modules/omnipresence/scripts/bindings.js');
      const live = await Actor.create({ name: `${NAME} Sweep Live`, type: 'npc' });
      await live.update({ 'flags.omnipresence.id': 'omni-probe-live' }, { omnipresenceInternal: true });
      await Bindings.bind(live);
      // Another probe document carries 'omni-probe-carried', whose binding points at a document that does not exist.
      const carrier = await Actor.create({ name: `${NAME} Sweep Carrier`, type: 'npc' });
      await carrier.update({ 'flags.omnipresence.id': 'omni-probe-carried' }, { omnipresenceInternal: true });
      await Bindings._write({
        'omni-probe-stale': { type: 'Actor', id: 'noSuchActor0001' },
        'omni-probe-carried': { type: 'Actor', id: 'noSuchActor0002' }
      });
    }, { NAME });
    // A fresh login runs the ready chain, which ends in the sweep.
    await gmPage.reload();
    await waitForGameReady(gmPage);
    await gmPage.waitForTimeout(5_000);
    out = await gmPage.evaluate(async ({ NAME }) => {
      const { Bindings } = await import('/modules/omnipresence/scripts/bindings.js');
      const live = game.actors.find(a => a.name === `${NAME} Sweep Live`);
      return {
        stale: Bindings.get('omni-probe-stale'), live: !!live && Bindings.isBoundTo(live),
        carried: !!Bindings.get('omni-probe-carried')
      };
    }, { NAME });
  } finally {
    await cleanup().catch(() => {});
  }
  expect(out).toEqual({ stale: null, live: true, carried: true });
});
