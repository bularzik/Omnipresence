// tests/e2e/cross-system.spec.js — cross-system linked characters, one round
// trip on Foundry 14: dnd5e (world-a) -> Daggerheart (test-daggerheart) -> dnd5e.
// Only one world is active at a time, so the spec switches the active world
// through the setup screen (switchWorld) and everything crosses via the links
// pack. Skips when the server is not Foundry 14+ or has no Daggerheart system.
import { test, expect, chromium } from '@playwright/test';
import { FOUNDRY_URL, loginToFoundry, switchWorld } from './helpers.js';

const NAME = 'Omni E2E Cross Probe';
const HOME_WORLD = 'world-a';
const AWAY_WORLD = 'test-daggerheart';
let browser, ctx, page, skipReason = null, pairId = null, startWorld = null;

async function gm(world) {
  await switchWorld(page, world);
  await loginToFoundry(page, 'Gamemaster');
  await page.waitForFunction(() => window.game?.ready === true, null, { timeout: 60_000 });
  // let the ready hooks (cross-engine index, offers) settle
  await page.waitForTimeout(2500);
}

test.beforeAll(async () => {
  const status = await (await fetch(`${FOUNDRY_URL}/api/status`)).json();
  startWorld = status.active ? status.world : null;
  if (parseInt(status.version, 10) < 14) skipReason = 'needs Foundry 14 (Daggerheart requires 14.364+)';
  else if (!(await fetch(`${FOUNDRY_URL}/systems/daggerheart/system.json`)).ok) skipReason = 'the Daggerheart system is not installed';
  browser = await chromium.launch();
  ctx = await browser.newContext();
  page = await ctx.newPage();
});

test.afterAll(async () => {
  if (skipReason) { await ctx?.close(); await browser?.close(); return; }
  const cleanup = async (world) => {
    await gm(world);
    await page.evaluate(async ({ NAME, pairId }) => {
      const { LinkStore } = await import('/modules/omnipresence/scripts/cross/link-store.js');
      for (const a of game.actors.filter(a => a.name === NAME)) await a.delete();
      for (const r of await LinkStore.all()) if (r.pairId === pairId || r.sides.home.snapshot?.name === NAME) await LinkStore.remove(r.pairId);
    }, { NAME, pairId });
  };
  try {
    await cleanup(AWAY_WORLD);
    await cleanup(HOME_WORLD);
    // Other specs expect the world that was active when this one started.
    if (startWorld && startWorld !== HOME_WORLD) await switchWorld(page, startWorld);
  } catch (err) {
    console.error('cross-system cleanup failed', err);
  }
  await ctx?.close();
  await browser?.close();
});

test('dnd5e -> Daggerheart -> dnd5e: link, create, level and loot cross, hit points do not', async () => {
  test.skip(!!skipReason, skipReason ?? '');
  test.setTimeout(300_000);

  // ---- 1. home (dnd5e): a level 5 wizard, start the link
  await gm(HOME_WORLD);
  const started = await page.evaluate(async ({ NAME }) => {
    const { CrossEngine } = await import('/modules/omnipresence/scripts/cross/cross-engine.js');
    const { LinkStore } = await import('/modules/omnipresence/scripts/cross/link-store.js');
    for (const a of game.actors.filter(a => a.name === NAME)) await a.delete();
    for (const r of await LinkStore.all()) if (r.sides.home.snapshot?.name === NAME) await LinkStore.remove(r.pairId);
    const actor = await Actor.create({
      name: NAME, type: 'character',
      system: { currency: { gp: 120 }, abilities: { int: { value: 16 } } },
      items: [
        { name: 'Wizard', type: 'class', system: { levels: 5, identifier: 'wizard' } },
        { name: 'High Elf', type: 'race' },
        { name: 'Acolyte', type: 'background' },
        { name: 'Test Potion', type: 'consumable', system: { quantity: 3 } }
      ]
    });
    await actor.update({ 'system.attributes.hp.value': 7 });
    const record = await CrossEngine.startLink(actor, { awaySystem: 'daggerheart' });
    return { pairId: record.pairId, status: record.status, level: record.plan.level, items: record.plan.items.length };
  }, { NAME });
  pairId = started.pairId;
  expect(started.status).toBe('pending');
  expect(started.level).toBe(3);
  expect(started.items).toBe(1);

  // ---- 2. away (Daggerheart): create the analogue, then progress
  await gm(AWAY_WORLD);
  const created = await page.evaluate(async ({ NAME, pairId }) => {
    const { CrossEngine } = await import('/modules/omnipresence/scripts/cross/cross-engine.js');
    const { LinkStore } = await import('/modules/omnipresence/scripts/cross/link-store.js');
    const { getApplier } = await import('/modules/omnipresence/scripts/cross/systems/apply-index.js');
    const { getPairRules } = await import('/modules/omnipresence/scripts/cross/pair-rules.js');
    for (const a of game.actors.filter(a => a.name === NAME)) await a.delete();
    const record = await LinkStore.get(pairId);
    const options = await getApplier('daggerheart').listPickOptions();
    const suggested = getPairRules('dnd5e', 'daggerheart').suggestPicks(record.sides.home.snapshot.primary, 'dnd5e', CrossEngine.overrides());
    const find = (list, name) => list.find(o => o.name.toLowerCase() === String(name).toLowerCase());
    const cls = find(options.classes, suggested.className);
    const sub = options.subclasses.find(s => s.className === cls.name);
    const origin = find(options.origins, suggested.origin) ?? options.origins[0];
    const background = find(options.backgrounds, suggested.background) ?? options.backgrounds[0];
    const picks = {
      className: cls.name, subclassName: sub.name, origin: origin.name, background: background.name,
      uuids: { class: cls.uuid, subclass: sub.uuid, origin: origin.uuid, background: background.uuid }
    };
    const actor = await CrossEngine.createAway(record, picks);
    const after = await LinkStore.get(pairId);
    const out = {
      status: after.status,
      canLevelUp: actor.system.levelData.canLevelUp,
      pendingLevel: actor.system.levelData.level.changed,
      standIns: actor.items.filter(i => i.getFlag('omnipresence', 'cross')).length,
      hasClass: actor.items.some(i => i.type === 'class'), hasSubclass: actor.items.some(i => i.type === 'subclass')
    };
    // progress at the away table: one level and a piece of loot
    await actor.createEmbeddedDocuments('Item', [{ name: 'E2E Gem', type: 'loot', system: { quantity: 1 } }]);
    await actor.update({ 'system.levelData.level.current': 4, 'system.levelData.level.changed': 4 });
    await CrossEngine.publish(actor);
    return out;
  }, { NAME, pairId });
  expect(created.status).toBe('linked');
  expect(created.canLevelUp).toBe(true);
  expect(created.pendingLevel).toBe(3);
  expect(created.standIns).toBe(1);
  expect(created.hasClass && created.hasSubclass).toBe(true);
  await expect.poll(() => page.evaluate(async (pairId) => {
    const { LinkStore } = await import('/modules/omnipresence/scripts/cross/link-store.js');
    const r = await LinkStore.get(pairId);
    return r.sides.away.snapshot.level;
  }, pairId), { timeout: 15_000 }).toBe(4);

  // ---- 3. back home: the crossing offers the level and the gem, hit points stay
  await gm(HOME_WORLD);
  const crossed = await page.evaluate(async ({ NAME }) => {
    const { CrossEngine } = await import('/modules/omnipresence/scripts/cross/cross-engine.js');
    const actor = game.actors.find(a => a.name === NAME);
    const hp = actor.system.attributes.hp.value;
    const prep = await CrossEngine.prepareCrossing(actor);
    const level = prep.rows.find(r => r.kind === 'level');
    const gained = prep.rows.filter(r => r.kind === 'itemGained');
    const result = await CrossEngine.applyCrossing(actor, { ticked: prep.rows.filter(r => r.ticked).map(r => r.id) });
    const after = game.actors.find(a => a.name === NAME);
    return {
      stale: prep.stale, levelSuggested: level?.suggested, gainedCount: gained.length, gainedName: gained[0]?.label,
      applied: result.appliedCount,
      hasGem: after.items.some(i => i.name === 'E2E Gem'),
      credited: after.getFlag('omnipresence', 'cross')?.creditedLevel,
      hpBefore: hp, hpAfter: after.system.attributes.hp.value
    };
  }, { NAME });
  expect(crossed.stale).toBe(false);
  expect(crossed.levelSuggested).toBe(2);
  expect(crossed.gainedCount).toBe(1);
  expect(crossed.gainedName).toBe('E2E Gem');
  expect(crossed.hasGem).toBe(true);
  expect(crossed.credited).toBe(7);
  expect(crossed.hpAfter).toBe(crossed.hpBefore);
});
