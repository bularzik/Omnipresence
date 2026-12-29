import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPairRules } from '../scripts/cross/pair-rules.js';
import { buildLinkPlan, createPairRecord, completeLink, sideOf, owedLevels } from '../scripts/cross/cross-logic.js';

const rules = getPairRules('dnd5e', 'daggerheart');

function homeSnap(over = {}) {
  return {
    system: 'dnd5e', name: 'Tess', img: 't.png', biography: '', level: 5,
    primary: { className: 'Wizard', subclassName: null, origin: 'Elf', background: 'Sage' },
    scores: { str: 8, dex: 14, con: 13, int: 17, wis: 12, cha: 10 },
    currencyGp: 100,
    items: [
      { id: 'x', name: 'Dagger', img: null, description: '', quantity: 1, kind: 'weapon' },
      { id: 'y', name: 'Potion', img: null, description: '', quantity: 3, kind: 'consumable' }
    ],
    progression: [],
    ...over
  };
}

function pending() {
  const snapshot = homeSnap();
  const plan = buildLinkPlan({ snapshot, to: 'daggerheart', rules, overrides: {} });
  return createPairRecord({
    pairId: 'p1', now: '2026-01-01T00:00:00.000Z',
    home: { system: 'dnd5e', omniId: 'h-1', worldId: 'world-a', worldTitle: 'World A', snapshot },
    awaySystem: 'daggerheart', plan, excludedItemIds: ['x']
  });
}

test('plan: level 5 dnd5e is 3, scores converted, suggestions from the table', () => {
  const plan = buildLinkPlan({ snapshot: homeSnap(), to: 'daggerheart', rules, overrides: {} });
  assert.equal(plan.level, 3);
  assert.deepEqual(plan.scores, rules.convertScores(homeSnap().scores, 'dnd5e'));
  assert.deepEqual(plan.suggestions, { className: 'Wizard', origin: 'Elf', background: 'Loreborne' });
  assert.deepEqual(plan.items.map(i => i.id), ['x', 'y']);
  assert.deepEqual(Object.keys(plan.items[0]).sort(), ['id', 'kind', 'name', 'quantity']);
});

test('plan: overrides reach the suggestions', () => {
  const plan = buildLinkPlan({ snapshot: homeSnap(), to: 'daggerheart', rules, overrides: { className: { wizard: 'Sorcerer' } } });
  assert.equal(plan.suggestions.className, 'Sorcerer');
});

test('pending record shape', () => {
  const r = pending();
  assert.equal(r.status, 'pending');
  assert.equal(r.baseline, null);
  assert.equal(r.baselineAt, null);
  assert.equal(r.storyAt, 'home');
  assert.equal(r.sides.home.omniId, 'h-1');
  assert.equal(r.sides.home.creditedLevel, 5);
  assert.equal(r.sides.away.omniId, null);
  assert.equal(r.sides.away.snapshot, null);
  assert.equal(r.sides.away.system, 'daggerheart');
  assert.equal(r.sides.away.creditedLevel, 3);
  assert.deepEqual(r.plan.excludedItemIds, ['x']);
  assert.deepEqual(r.itemMap, []);
});

test('completeLink: linked, baseline, excluded items mapped to null', () => {
  const r = pending();
  const awaySnap = { system: 'daggerheart', level: 1, items: [], progression: [], currencyGp: 100 };
  const done = completeLink(r, {
    awayOmniId: 'a-1', worldId: 'world-dh', worldTitle: 'Test Daggerheart', awaySnapshot: awaySnap,
    itemMap: [{ home: 'y', away: 'y2' }], picks: { className: 'Wizard' }, now: '2026-01-02T00:00:00.000Z'
  });
  assert.equal(done.status, 'linked');
  assert.equal(done.sides.away.omniId, 'a-1');
  assert.equal(done.sides.away.worldTitle, 'Test Daggerheart');
  assert.deepEqual(done.baseline, { home: r.sides.home.snapshot, away: awaySnap });
  assert.deepEqual(done.itemMap, [{ home: 'y', away: 'y2' }, { home: 'x', away: null }]);
  assert.equal(done.storyAt, 'away');
  assert.equal(done.baselineAt, '2026-01-02T00:00:00.000Z');
  assert.deepEqual(done.plan.picks, { className: 'Wizard' });
  assert.equal(done.sides.away.creditedLevel, 3);
});

test('sideOf', () => {
  const r = completeLink(pending(), { awayOmniId: 'a-1', worldId: 'w', worldTitle: 'W', awaySnapshot: {}, itemMap: [], picks: {}, now: 'n' });
  assert.equal(sideOf(r, 'h-1'), 'home');
  assert.equal(sideOf(r, 'a-1'), 'away');
  assert.equal(sideOf(r, 'zzz'), null);
  assert.equal(sideOf(r, null), null);
  assert.equal(sideOf(pending(), null), null);
});

test('owedLevels', () => {
  const r = pending();
  assert.equal(owedLevels(r, 'away', 1), 2);
  assert.equal(owedLevels(r, 'away', 3), 0);
  assert.equal(owedLevels(r, 'away', 9), 0);
  assert.equal(owedLevels(r, 'home', 5), 0);
});

test('no function mutates its input', () => {
  const snapshot = homeSnap();
  const before = structuredClone(snapshot);
  const plan = buildLinkPlan({ snapshot, to: 'daggerheart', rules, overrides: {} });
  assert.deepEqual(snapshot, before);
  const planBefore = structuredClone(plan);
  const rec = createPairRecord({ pairId: 'p', now: 'n', home: { system: 'dnd5e', omniId: 'h', worldId: 'w', worldTitle: 'W', snapshot }, awaySystem: 'daggerheart', plan, excludedItemIds: ['x'] });
  assert.deepEqual(plan, planBefore);
  assert.deepEqual(snapshot, before);
  const recBefore = structuredClone(rec);
  const args = { awayOmniId: 'a', worldId: 'w', worldTitle: 'W', awaySnapshot: { items: [] }, itemMap: [{ home: 'q', away: 'r' }], picks: { a: 1 }, now: 'n' };
  const argsBefore = structuredClone(args);
  completeLink(rec, args);
  assert.deepEqual(rec, recBefore);
  assert.deepEqual(args, argsBefore);
});
