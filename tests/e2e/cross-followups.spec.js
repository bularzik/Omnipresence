// tests/e2e/cross-followups.spec.js — the cross-system follow-ups, exercised in
// ONE world (the active dnd5e world) with a hand-built linked record whose
// "away" side is a stored Daggerheart snapshot. The full two-world round trip
// stays in cross-system.spec.js. Skips on Foundry 13.
import { test, expect, chromium } from '@playwright/test';
import { FOUNDRY_URL, loginToFoundry } from './helpers.js';

const NAME = 'Omni Followups Probe';
let browser, ctx, page, skipReason = null;

test.beforeAll(async () => {
  const status = await (await fetch(`${FOUNDRY_URL}/api/status`)).json();
  if (parseInt(status.version, 10) < 14) skipReason = 'cross-system links need Foundry 14';
  else if (status.system !== 'dnd5e') skipReason = 'needs the dnd5e world';
  browser = await chromium.launch();
  ctx = await browser.newContext();
  page = await ctx.newPage();
  if (!skipReason) {
    await loginToFoundry(page, 'Gamemaster');
    await sweep();
  }
});

async function sweep() {
  await page.evaluate(async (NAME) => {
    const { LinkStore } = await import('/modules/omnipresence/scripts/cross/link-store.js');
    for (const r of await LinkStore.all()) if (r.sides.home.snapshot?.name?.startsWith(NAME)) await LinkStore.remove(r.pairId);
    for (const a of game.actors.filter(a => a.name.startsWith(NAME))) await a.delete({ omnipresenceInternal: true });
    await game.settings.set('omnipresence', 'crossLevelRule', 'target');
  }, NAME);
}

test.afterAll(async () => {
  if (!skipReason) { try { await sweep(); } catch (err) { console.error('cross-followups cleanup failed', err); } }
  await ctx?.close();
  await browser?.close();
});

test('the level rule is a world setting, default target, and the engine passes it to the crossing', async () => {
  test.skip(!!skipReason, skipReason ?? '');
  const out = await page.evaluate(async (NAME) => {
    const { CrossEngine } = await import('/modules/omnipresence/scripts/cross/cross-engine.js');
    const { LinkStore } = await import('/modules/omnipresence/scripts/cross/link-store.js');
    const { completeLink } = await import('/modules/omnipresence/scripts/cross/cross-logic.js');
    const def = game.settings.settings.get('omnipresence.crossLevelRule');
    const info = { scope: def.scope, config: def.config, dflt: def.default, choices: Object.keys(def.choices) };

    const actor = await Actor.create({
      name: NAME, type: 'character',
      system: { currency: { pp: 3, gp: 12, sp: 40 } },
      items: [{ name: 'Wizard', type: 'class', system: { levels: 6, identifier: 'wizard' } }]
    });
    const record = await CrossEngine.startLink(actor, { awaySystem: 'daggerheart' });
    const away = (level, gp) => ({ system: 'daggerheart', name: 'Away', img: null, biography: '', level, primary: {}, scores: {}, currencyGp: gp, items: [], progression: [] });
    const linked = completeLink(record, { awayOmniId: 'away' + foundry.utils.randomID(8), worldId: 'w', worldTitle: 'Away World', awaySnapshot: away(3, 0), itemMap: [], picks: {}, now: '2026-01-01T00:00:00.000Z' });
    linked.sides.away.snapshot = away(4, 100);
    linked.sides.away.publishedAt = '2026-01-02T00:00:00.000Z';
    await LinkStore.save(linked);
    await CrossEngine.refreshIndex();

    const levelRow = async () => (await CrossEngine.prepareCrossing(actor)).rows.find(r => r.kind === 'level');
    const target = await levelRow();
    await game.settings.set('omnipresence', 'crossLevelRule', 'perLevel');
    const perLevel = await levelRow();
    await game.settings.set('omnipresence', 'crossLevelRule', 'target');
    return { info, pairId: record.pairId, target: target.suggested, perLevel: perLevel.suggested };
  }, NAME);
  expect(out.info).toEqual({ scope: 'world', config: true, dflt: 'target', choices: ['target', 'perLevel'] });
  expect(out.target).toBe(1);     // dnd5e 6; the Daggerheart 4 converts to dnd5e 7
  expect(out.perLevel).toBe(2);   // one Daggerheart level is two dnd5e levels
});

test('the crossing screen attaches its change listener once, however often it renders', async () => {
  test.skip(!!skipReason, skipReason ?? '');
  const out = await page.evaluate(async (NAME) => {
    const { CrossingScreen } = await import('/modules/omnipresence/scripts/cross/crossing-screen.js');
    const actor = game.actors.find(a => a.name === NAME);
    let changeListeners = 0;
    const orig = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, ...rest) {
      if (type === 'change' && this?.id === `omnipresence-cross-crossing-${actor.id}`) changeListeners++;
      return orig.call(this, type, ...rest);
    };
    try {
      const screen = new CrossingScreen({ actor });
      await screen.render(true);
      await screen.render();
      await screen.render();
      const rowCount = screen.element.querySelectorAll('li[data-row]').length;
      await screen.close();
      return { changeListeners, rowCount };
    } finally {
      EventTarget.prototype.addEventListener = orig;
    }
  }, NAME);
  expect(out.rowCount).toBeGreaterThan(0);
  expect(out.changeListeners).toBe(1);
});

test('currency crossings keep the purse: a gain goes to gp, a loss is taken from gp then the other coins', async () => {
  test.skip(!!skipReason, skipReason ?? '');
  const purse = await page.evaluate(async (NAME) => {
    const { CrossEngine } = await import('/modules/omnipresence/scripts/cross/cross-engine.js');
    const { LinkStore } = await import('/modules/omnipresence/scripts/cross/link-store.js');
    const actor = game.actors.find(a => a.name === NAME);
    const cur = () => { const c = actor.system.currency; return { pp: c.pp, gp: c.gp, ep: c.ep, sp: c.sp, cp: c.cp }; };
    const out = { start: cur() };
    const cross = async (gp, stamp) => {
      const found = await CrossEngine.recordFor(actor);
      const r = structuredClone(found.record);
      r.sides.away.snapshot.currencyGp = gp;
      r.sides.away.publishedAt = stamp;
      await LinkStore.save(r);
      const prep = await CrossEngine.prepareCrossing(actor);
      const row = prep.rows.find(x => x.kind === 'currency');
      await CrossEngine.applyCrossing(actor, { ticked: [row.id] });
      return cur();
    };
    out.gain = await cross(100, '2026-01-03T00:00:00.000Z');   // +100 gp
    out.loss = await cross(30, '2026-01-04T00:00:00.000Z');    // -70 gp, met from gp
    // A loss gp cannot cover: 2 gp left, 30 owed. gp empties, one 10 gp coin x3 is spent, 2 gp change.
    await actor.update({ 'system.currency': { pp: 3, gp: 2, ep: 0, sp: 40, cp: 0 } });
    out.spill = await cross(0, '2026-01-05T00:00:00.000Z');    // -30 gp
    return out;
  }, NAME);
  expect(purse.start).toEqual({ pp: 3, gp: 12, ep: 0, sp: 40, cp: 0 });
  expect(purse.gain).toEqual({ pp: 3, gp: 112, ep: 0, sp: 40, cp: 0 });
  expect(purse.loss).toEqual({ pp: 3, gp: 42, ep: 0, sp: 40, cp: 0 });
  expect(purse.spill).toEqual({ pp: 0, gp: 2, ep: 0, sp: 40, cp: 0 });
});

test('an applied crossing records the level seen and the gains filed as owed on the pair record', async () => {
  test.skip(!!skipReason, skipReason ?? '');
  const out = await page.evaluate(async (NAME) => {
    const { CrossEngine } = await import('/modules/omnipresence/scripts/cross/cross-engine.js');
    const { LinkStore } = await import('/modules/omnipresence/scripts/cross/link-store.js');
    const actor = game.actors.find(a => a.name === NAME);
    const found = await CrossEngine.recordFor(actor);
    const r = structuredClone(found.record);
    // Owed at the away side: credited 5 while its baseline level is 3; a new gain arrives.
    r.sides.away.creditedLevel = 5;
    r.sides.away.snapshot.progression = [{ id: 'owed1', kind: 'domainCard', name: 'Owed Card' }];
    r.sides.away.publishedAt = '2026-01-06T00:00:00.000Z';
    await LinkStore.save(r);
    const prep = await CrossEngine.prepareCrossing(actor);
    const note = prep.rows.find(x => x.id === 'note:owed1');
    await CrossEngine.applyCrossing(actor, { ticked: [] });   // leave it unticked
    const after = await LinkStore.get(r.pairId);
    const again = (await CrossEngine.prepareCrossing(actor)).rows.find(x => x.id === 'note:owed1');
    return { group: note?.group, ticked: note?.ticked, levelSeen: after.sides.away.levelSeen, owedFiled: after.sides.away.owedFiled, againGroup: again?.group, againTicked: again?.ticked };
  }, NAME);
  expect(out.group).toBe('owed');
  expect(out.ticked).toBe(false);
  expect(out.levelSeen).toBe(4);
  expect(out.owedFiled).toEqual(['owed1']);
  expect(out.againGroup).toBe('owed');
  expect(out.againTicked).toBe(false);
});

test('unlink says why when the actor is not the bound side, and unlinks the real one', async () => {
  test.skip(!!skipReason, skipReason ?? '');
  const out = await page.evaluate(async (NAME) => {
    const { CrossEngine } = await import('/modules/omnipresence/scripts/cross/cross-engine.js');
    const { LinkStore } = await import('/modules/omnipresence/scripts/cross/link-store.js');
    const actor = game.actors.find(a => a.name === NAME);
    const omniId = actor.getFlag('omnipresence', 'id');
    // A decoy that carries the same id but is not the bound actor.
    const decoy = await Actor.create({ name: `${NAME} Decoy`, type: 'character', flags: { omnipresence: { id: omniId } } }, { omnipresenceInternal: true });
    const before = (await LinkStore.all()).filter(r => r.sides.home.snapshot?.name === NAME).length;
    const refused = await CrossEngine.unlink(decoy);
    const stillThere = (await LinkStore.all()).filter(r => r.sides.home.snapshot?.name === NAME).length;
    const real = await CrossEngine.unlink(actor);
    const gone = (await LinkStore.all()).filter(r => r.sides.home.snapshot?.name === NAME).length;
    return { before, refused, stillThere, real, gone };
  }, NAME);
  expect(out.before).toBe(1);
  expect(out.refused).toEqual({ unlinked: false, reason: 'notBound' });
  expect(out.stillThere).toBe(1);
  expect(out.real).toEqual({ unlinked: true, reason: 'unlinked' });
  expect(out.gone).toBe(0);
});

test('the engine refuses to link a non-character and to create a character for another system, writing nothing', async () => {
  test.skip(!!skipReason, skipReason ?? '');
  const out = await page.evaluate(async (NAME) => {
    const { CrossEngine } = await import('/modules/omnipresence/scripts/cross/cross-engine.js');
    const { LinkStore } = await import('/modules/omnipresence/scripts/cross/link-store.js');
    const warnings = [];
    const origWarn = ui.notifications.warn;
    ui.notifications.warn = (m, ...r) => { warnings.push(String(m)); return origWarn.call(ui.notifications, m, ...r); };
    try {
      const npc = await Actor.create({ name: `${NAME} Npc`, type: 'npc' });
      const recordsBefore = (await LinkStore.all()).length;
      let npcError = null;
      try { await CrossEngine.startLink(npc, { awaySystem: 'daggerheart' }); } catch (err) { npcError = err.message; }
      const afterNpc = (await LinkStore.all()).length;

      // A pending record whose away side is Daggerheart, seen from this dnd5e world.
      const hero = await Actor.create({ name: `${NAME} Hero`, type: 'character', items: [{ name: 'Wizard', type: 'class', system: { levels: 2, identifier: 'wizard' } }] });
      const record = await CrossEngine.startLink(hero, { awaySystem: 'daggerheart' });
      const actorsBefore = game.actors.size;
      const created = await CrossEngine.createAway(record, { className: 'x', subclassName: null, origin: 'x', background: 'x', uuids: {} });
      const after = await LinkStore.get(record.pairId);
      return {
        npcError, npcWrote: afterNpc - recordsBefore, created, actorsDelta: game.actors.size - actorsBefore,
        status: after.status, warnings, recordsAfter: (await LinkStore.all()).length - afterNpc
      };
    } finally {
      ui.notifications.warn = origWarn;
    }
  }, NAME);
  expect(out.npcError).toMatch(/not a player character/);
  expect(out.npcWrote).toBe(0);
  expect(out.created).toBeNull();
  expect(out.actorsDelta).toBe(0);
  expect(out.status).toBe('pending');
  expect(out.warnings.some(w => /different game system/.test(w))).toBe(true);
});
