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

// ---------------------------------------------------------------- crossing rows
import { buildCrossingRows, planLevelGrant } from '../scripts/cross/cross-logic.js';

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-02T00:00:00.000Z';

function it(id, name, quantity, kind = 'consumable') {
  return { id, name, img: null, description: '', quantity, kind };
}
function snap(system, level, over = {}) {
  return { system, name: 'Tess', img: null, biography: '', level, primary: {}, scores: {}, currencyGp: 0, items: [], progression: [], ...over };
}

/** A linked record: home dnd5e, away daggerheart. `cur` is each side's latest published snapshot. */
function linked({ base, cur, credited = {}, itemMap = [], publishedAway = T1, publishedHome = T1, baselineAt = T0, status = 'linked' }) {
  return {
    pairId: 'p', status, createdAt: T0, storyAt: 'away',
    sides: {
      home: { system: 'dnd5e', omniId: 'h', snapshot: cur.home, publishedAt: publishedHome, creditedLevel: credited.home ?? base.home.level },
      away: { system: 'daggerheart', omniId: 'a', snapshot: cur.away, publishedAt: publishedAway, creditedLevel: credited.away ?? base.away.level }
    },
    plan: {}, itemMap, baseline: status === 'linked' ? base : null, baselineAt: status === 'linked' ? baselineAt : null
  };
}
const rowOf = (rows, id) => rows.find(r => r.id === id);

test('level: +1 DH level suggests +2 at home', () => {
  const home5 = snap('dnd5e', 5);
  const r = linked({
    base: { home: home5, away: snap('daggerheart', 3) },
    cur: { home: home5, away: snap('daggerheart', 4) },
    credited: { home: 5, away: 3 }
  });
  const { rows, stale } = buildCrossingRows({ record: r, from: 'away', destSnapshot: home5, rules });
  assert.equal(stale, false);
  const lvl = rowOf(rows, 'level');
  assert.equal(lvl.suggested, 2);
  assert.equal(lvl.ticked, true);
  assert.equal(lvl.group, 'progression');
});

test('owed levels do not echo', () => {
  // The GM granted +2 earlier: home credited 7, the player took them (sheet 7); DH credited 4.
  const r = linked({
    base: { home: snap('dnd5e', 5), away: snap('daggerheart', 4) },
    cur: { home: snap('dnd5e', 7), away: snap('daggerheart', 4) },
    credited: { home: 7, away: 4 }
  });
  const { rows } = buildCrossingRows({ record: r, from: 'home', destSnapshot: snap('daggerheart', 4), rules });
  assert.equal(rows.some(x => x.kind === 'level'), false);
});

test('a real level on top of owed ones crosses', () => {
  const r = linked({
    base: { home: snap('dnd5e', 5), away: snap('daggerheart', 4) },
    cur: { home: snap('dnd5e', 9), away: snap('daggerheart', 4) },
    credited: { home: 7, away: 4 }
  });
  const { rows } = buildCrossingRows({ record: r, from: 'home', destSnapshot: snap('daggerheart', 4), rules });
  assert.equal(rowOf(rows, 'level').suggested, 1);   // ceil(9/2)=5 minus away credited 4
});

test('progression gained while levels were owed is grouped owed and unticked', () => {
  const spell = { id: 's1', kind: 'spell', name: 'Fireball' };
  const r = linked({
    base: { home: snap('dnd5e', 5), away: snap('daggerheart', 4) },
    cur: { home: snap('dnd5e', 7, { progression: [spell] }), away: snap('daggerheart', 4) },
    credited: { home: 7, away: 4 }
  });
  const { rows } = buildCrossingRows({ record: r, from: 'home', destSnapshot: snap('daggerheart', 4), rules });
  const note = rowOf(rows, 'note:s1');
  assert.equal(note.group, 'owed');
  assert.equal(note.ticked, false);
  assert.equal(note.kind, 'note');
});

test('progression gained at full level is a ticked progression note', () => {
  const card = { id: 'c1', kind: 'domainCard', name: 'Rune Ward' };
  const r = linked({
    base: { home: snap('dnd5e', 5), away: snap('daggerheart', 3) },
    cur: { home: snap('dnd5e', 5), away: snap('daggerheart', 3, { progression: [card] }) },
    credited: { home: 5, away: 3 }
  });
  const { rows } = buildCrossingRows({ record: r, from: 'away', destSnapshot: snap('dnd5e', 5), rules });
  const note = rowOf(rows, 'note:c1');
  assert.equal(note.group, 'progression');
  assert.equal(note.ticked, true);
});

test('items: gained, used, lost', () => {
  const baseHome = snap('dnd5e', 5, { items: [it('y', 'Potion', 3), it('z', 'Rope', 1, 'loot')] });
  const baseAway = snap('daggerheart', 3, { items: [it('y2', 'Potion', 3), it('z2', 'Rope', 1, 'loot')] });
  const r = linked({
    base: { home: baseHome, away: baseAway },
    cur: { home: snap('dnd5e', 5, { items: [it('y', 'Potion', 1), it('n', 'Gem', 1, 'loot')] }), away: baseAway },
    itemMap: [{ home: 'y', away: 'y2' }, { home: 'z', away: 'z2' }]
  });
  const { rows } = buildCrossingRows({ record: r, from: 'home', destSnapshot: baseAway, rules });
  assert.equal(rowOf(rows, 'qty:y').kind, 'itemQuantity');
  assert.equal(rowOf(rows, 'qty:y').suggested, 1);
  assert.equal(rowOf(rows, 'qty:y').destItemId, 'y2');
  assert.equal(rowOf(rows, 'gained:n').kind, 'itemGained');
  assert.equal(rowOf(rows, 'lost:z').kind, 'itemLost');
  assert.equal(rowOf(rows, 'lost:z').destItemId, 'z2');
  for (const id of ['qty:y', 'gained:n', 'lost:z']) {
    assert.equal(rowOf(rows, id).ticked, true, id);
    assert.equal(rowOf(rows, id).bothSides, false, id);
    assert.equal(rowOf(rows, id).group, 'items', id);
  }
});

test('changed on both sides starts unticked', () => {
  const baseHome = snap('dnd5e', 5, { items: [it('y', 'Potion', 3)] });
  const baseAway = snap('daggerheart', 3, { items: [it('y2', 'Potion', 3)] });
  const r = linked({
    base: { home: baseHome, away: baseAway },
    cur: { home: snap('dnd5e', 5, { items: [it('y', 'Potion', 1)] }), away: baseAway },
    itemMap: [{ home: 'y', away: 'y2' }]
  });
  const dest = snap('daggerheart', 3, { items: [it('y2', 'Potion', 2)] });
  const row = rowOf(buildCrossingRows({ record: r, from: 'home', destSnapshot: dest, rules }).rows, 'qty:y');
  assert.equal(row.bothSides, true);
  assert.equal(row.ticked, false);
});

test('counterpart deleted by hand is flagged both sides (quantity and lost rows)', () => {
  const baseHome = snap('dnd5e', 5, { items: [it('y', 'Potion', 3), it('z', 'Rope', 1, 'loot')] });
  const baseAway = snap('daggerheart', 3, { items: [it('y2', 'Potion', 3), it('z2', 'Rope', 1, 'loot')] });
  const r = linked({
    base: { home: baseHome, away: baseAway },
    cur: { home: snap('dnd5e', 5, { items: [it('y', 'Potion', 1)] }), away: baseAway },
    itemMap: [{ home: 'y', away: 'y2' }, { home: 'z', away: 'z2' }]
  });
  const { rows } = buildCrossingRows({ record: r, from: 'home', destSnapshot: snap('daggerheart', 3), rules });
  for (const id of ['qty:y', 'lost:z']) {
    assert.equal(rowOf(rows, id).bothSides, true, id);
    assert.equal(rowOf(rows, id).ticked, false, id);
  }
});

test('absent quantity is 1 and makes no row', () => {
  const baseAway = snap('daggerheart', 3, { items: [{ id: 'w', name: 'Staff', kind: 'weapon' }] });
  const curAway = snap('daggerheart', 3, { items: [it('w', 'Staff', 1, 'weapon')] });
  const baseHome = snap('dnd5e', 5, { items: [it('x', 'Staff', 0, 'weapon')] });
  const r = linked({
    base: { home: baseHome, away: baseAway },
    cur: { home: baseHome, away: curAway },
    itemMap: [{ home: 'x', away: 'w' }]
  });
  assert.deepEqual(buildCrossingRows({ record: r, from: 'away', destSnapshot: baseHome, rules }).rows, []);
  assert.deepEqual(buildCrossingRows({ record: r, from: 'home', destSnapshot: curAway, rules }).rows, []);
});

test('dismissed items are never offered', () => {
  const base = { home: snap('dnd5e', 5), away: snap('daggerheart', 3) };
  const r = linked({
    base,
    cur: { home: base.home, away: snap('daggerheart', 3, { items: [it('x', 'Gem', 1, 'loot')] }) },
    itemMap: [{ away: 'x', home: null }]
  });
  const { rows } = buildCrossingRows({ record: r, from: 'away', destSnapshot: base.home, rules });
  assert.equal(rows.some(x => x.id === 'gained:x'), false);
});

test('currency delta', () => {
  const base = { home: snap('dnd5e', 5), away: snap('daggerheart', 3, { currencyGp: 1200 }) };
  const r = linked({ base, cur: { home: base.home, away: snap('daggerheart', 3, { currencyGp: 1400 }) } });
  const row = rowOf(buildCrossingRows({ record: r, from: 'away', destSnapshot: base.home, rules }).rows, 'currency');
  assert.equal(row.suggested, 200);
  assert.equal(row.kind, 'currency');
});

test('stale when the source has not published since the baseline', () => {
  const base = { home: snap('dnd5e', 5), away: snap('daggerheart', 3) };
  const r = linked({ base, cur: { home: base.home, away: base.away }, publishedAway: T0 });
  assert.deepEqual(buildCrossingRows({ record: r, from: 'away', destSnapshot: base.home, rules }), { rows: [], stale: true });
});

test('stale when the source never published a snapshot', () => {
  const base = { home: snap('dnd5e', 5), away: snap('daggerheart', 3) };
  const r = linked({ base, cur: { home: base.home, away: null }, publishedAway: null });
  assert.deepEqual(buildCrossingRows({ record: r, from: 'away', destSnapshot: base.home, rules }), { rows: [], stale: true });
});

test('pending record is stale', () => {
  const r = linked({ base: null, cur: { home: snap('dnd5e', 5), away: null }, credited: { home: 5, away: 3 }, status: 'pending' });
  assert.deepEqual(buildCrossingRows({ record: r, from: 'home', destSnapshot: null, rules }), { rows: [], stale: true });
});

test('rows left unticked last time reappear even if the source has not published again', () => {
  const base = { home: snap('dnd5e', 5), away: snap('daggerheart', 3) };
  const r = linked({
    base,
    cur: { home: base.home, away: snap('daggerheart', 3, { items: [it('x', 'Gem', 1, 'loot')] }) },
    publishedAway: T0   // not later than baselineAt
  });
  const out = buildCrossingRows({ record: r, from: 'away', destSnapshot: base.home, rules });
  assert.equal(out.stale, false);
  assert.equal(out.rows.length, 1);
});

test('buildCrossingRows does not mutate its input', () => {
  const base = { home: snap('dnd5e', 5), away: snap('daggerheart', 3) };
  const r = linked({ base, cur: { home: base.home, away: snap('daggerheart', 4, { currencyGp: 100 }) }, credited: { home: 5, away: 3 } });
  const before = structuredClone(r);
  buildCrossingRows({ record: r, from: 'away', destSnapshot: base.home, rules });
  assert.deepEqual(r, before);
});

// ---------------------------------------------------------------- baseline advance
import { applyCrossingToRecord } from '../scripts/cross/cross-logic.js';

const T2 = '2026-01-03T00:00:00.000Z';

test('applying a level row raises the destination credit and the level does not come back', () => {
  const home5 = snap('dnd5e', 5);
  const r = linked({
    base: { home: home5, away: snap('daggerheart', 3) },
    cur: { home: home5, away: snap('daggerheart', 4) },
    credited: { home: 5, away: 3 }
  });
  const { rows } = buildCrossingRows({ record: r, from: 'away', destSnapshot: home5, rules });
  const next = applyCrossingToRecord({ record: r, from: 'away', rows, applied: [{ rowId: 'level', value: 2 }], dismissed: [], destSnapshotAfter: home5, complete: false, now: T2 });
  assert.equal(next.sides.home.creditedLevel, 7);
  assert.equal(next.sides.away.creditedLevel, 4);
  assert.equal(next.baseline.away.level, 4);
  assert.equal(next.baselineAt, T2);
  assert.equal(buildCrossingRows({ record: next, from: 'away', destSnapshot: home5, rules }).rows.some(x => x.kind === 'level'), false);
});

test('a dismissed level row moves only the source credit', () => {
  const home5 = snap('dnd5e', 5);
  const r = linked({
    base: { home: home5, away: snap('daggerheart', 3) },
    cur: { home: home5, away: snap('daggerheart', 4) },
    credited: { home: 5, away: 3 }
  });
  const { rows } = buildCrossingRows({ record: r, from: 'away', destSnapshot: home5, rules });
  const next = applyCrossingToRecord({ record: r, from: 'away', rows, applied: [], dismissed: ['level'], destSnapshotAfter: home5, complete: false, now: T2 });
  assert.equal(next.sides.home.creditedLevel, 5);
  assert.equal(next.sides.away.creditedLevel, 4);
});

function gemRecord() {
  const base = { home: snap('dnd5e', 5, { items: [it('y', 'Potion', 3)] }), away: snap('daggerheart', 3, { items: [it('y2', 'Potion', 3)] }) };
  const cur = { home: snap('dnd5e', 5, { items: [it('y', 'Potion', 3), it('n', 'Gem', 1, 'loot')] }), away: base.away };
  return { base, cur, record: linked({ base, cur, itemMap: [{ home: 'y', away: 'y2' }] }) };
}

test('an item row left unticked reappears; a dismissed one does not and leaves a null map entry', () => {
  const { base, record } = gemRecord();
  const { rows } = buildCrossingRows({ record, from: 'home', destSnapshot: base.away, rules });
  assert.deepEqual(rows.map(r => r.id), ['gained:n']);

  const left = applyCrossingToRecord({ record, from: 'home', rows, applied: [], dismissed: [], destSnapshotAfter: base.away, complete: false, now: T2 });
  assert.deepEqual(buildCrossingRows({ record: left, from: 'home', destSnapshot: base.away, rules }).rows.map(r => r.id), ['gained:n']);

  const dismissed = applyCrossingToRecord({ record, from: 'home', rows, applied: [], dismissed: ['gained:n'], destSnapshotAfter: base.away, complete: false, now: T2 });
  assert.deepEqual(dismissed.itemMap, [{ home: 'y', away: 'y2' }, { home: 'n', away: null }]);
  assert.deepEqual(buildCrossingRows({ record: dismissed, from: 'home', destSnapshot: base.away, rules }).rows, []);
});

test('an applied gained item maps both ids and later quantity changes are qty rows, not gained', () => {
  const { base, record } = gemRecord();
  const { rows } = buildCrossingRows({ record, from: 'home', destSnapshot: base.away, rules });
  const awayAfter = snap('daggerheart', 3, { items: [it('y2', 'Potion', 3), it('n2', 'Gem', 1, 'loot')] });
  const next = applyCrossingToRecord({ record, from: 'home', rows, applied: [{ rowId: 'gained:n', value: 1, destItemId: 'n2' }], dismissed: [], destSnapshotAfter: awayAfter, complete: false, now: T2 });
  assert.deepEqual(next.itemMap, [{ home: 'y', away: 'y2' }, { home: 'n', away: 'n2' }]);
  assert.ok(next.baseline.home.items.some(i => i.id === 'n'));
  assert.ok(next.baseline.away.items.some(i => i.id === 'n2'));

  // The player now has two gems; the source republishes.
  next.sides.home.snapshot = snap('dnd5e', 5, { items: [it('y', 'Potion', 3), it('n', 'Gem', 2, 'loot')] });
  next.sides.home.publishedAt = '2026-01-04T00:00:00.000Z';
  const again = buildCrossingRows({ record: next, from: 'home', destSnapshot: awayAfter, rules }).rows;
  assert.deepEqual(again.map(r => r.id), ['qty:n']);
  assert.equal(again[0].suggested, 2);
});

test('complete flips the story marker; not completing leaves it', () => {
  const { base, record } = gemRecord();
  const { rows } = buildCrossingRows({ record, from: 'home', destSnapshot: base.away, rules });
  const args = { record, from: 'home', rows, applied: [], dismissed: [], destSnapshotAfter: base.away, now: T2 };
  assert.equal(applyCrossingToRecord({ ...args, complete: true }).storyAt, 'away');
  assert.equal(applyCrossingToRecord({ ...args, complete: false }).storyAt, 'away');   // fixture starts at away
  const atHome = { ...record, storyAt: 'home' };
  assert.equal(applyCrossingToRecord({ ...args, record: atHome, complete: false }).storyAt, 'home');
  assert.equal(applyCrossingToRecord({ ...args, record: atHome, complete: true }).storyAt, 'away');
});

test('a destination change this crossing did not touch still shows in the other direction', () => {
  const { base, record } = gemRecord();
  const { rows } = buildCrossingRows({ record, from: 'home', destSnapshot: base.away, rules });
  // Meanwhile the away side gained a hat on its own.
  const awayNow = snap('daggerheart', 3, { items: [it('y2', 'Potion', 3), it('q', 'Hat', 1, 'loot'), it('n2', 'Gem', 1, 'loot')] });
  const next = applyCrossingToRecord({ record, from: 'home', rows, applied: [{ rowId: 'gained:n', value: 1, destItemId: 'n2' }], dismissed: [], destSnapshotAfter: awayNow, complete: false, now: T2 });
  next.sides.away.snapshot = awayNow;
  next.sides.away.publishedAt = '2026-01-04T00:00:00.000Z';
  const back = buildCrossingRows({ record: next, from: 'away', destSnapshot: next.sides.home.snapshot, rules }).rows;
  assert.deepEqual(back.map(r => r.id), ['gained:q']);
});

test('applied currency moves the destination baseline by the amount applied', () => {
  const base = { home: snap('dnd5e', 5, { currencyGp: 100 }), away: snap('daggerheart', 3, { currencyGp: 1000 }) };
  const r = linked({ base, cur: { home: base.home, away: snap('daggerheart', 3, { currencyGp: 1200 }) } });
  const { rows } = buildCrossingRows({ record: r, from: 'away', destSnapshot: base.home, rules });
  const next = applyCrossingToRecord({ record: r, from: 'away', rows, applied: [{ rowId: 'currency', value: 200 }], dismissed: [], destSnapshotAfter: snap('dnd5e', 5, { currencyGp: 330 }), complete: false, now: T2 });
  assert.equal(next.baseline.away.currencyGp, 1200);
  assert.equal(next.baseline.home.currencyGp, 300);   // 30 gp earned at home since stays visible
});

test('applied lost and quantity rows update both baselines', () => {
  const baseHome = snap('dnd5e', 5, { items: [it('y', 'Potion', 3), it('z', 'Rope', 1, 'loot')] });
  const baseAway = snap('daggerheart', 3, { items: [it('y2', 'Potion', 3), it('z2', 'Rope', 1, 'loot')] });
  const r = linked({
    base: { home: baseHome, away: baseAway },
    cur: { home: snap('dnd5e', 5, { items: [it('y', 'Potion', 1)] }), away: baseAway },
    itemMap: [{ home: 'y', away: 'y2' }, { home: 'z', away: 'z2' }]
  });
  const { rows } = buildCrossingRows({ record: r, from: 'home', destSnapshot: baseAway, rules });
  const after = snap('daggerheart', 3, { items: [it('y2', 'Potion', 1)] });
  const next = applyCrossingToRecord({ record: r, from: 'home', rows, applied: [{ rowId: 'qty:y', value: 1 }, { rowId: 'lost:z', value: 0 }], dismissed: [], destSnapshotAfter: after, complete: false, now: T2 });
  assert.deepEqual(next.baseline.home.items.map(i => [i.id, i.quantity]), [['y', 1]]);
  assert.deepEqual(next.baseline.away.items.map(i => [i.id, i.quantity]), [['y2', 1]]);
  assert.equal(next.itemMap.length, 2);
  assert.deepEqual(buildCrossingRows({ record: next, from: 'home', destSnapshot: after, rules }).rows, []);
});

test('applyCrossingToRecord does not mutate its input', () => {
  const { base, record } = gemRecord();
  const { rows } = buildCrossingRows({ record, from: 'home', destSnapshot: base.away, rules });
  const before = structuredClone(record);
  const args = { applied: [{ rowId: 'gained:n', value: 1, destItemId: 'n2' }], destSnapshotAfter: base.away };
  const argsBefore = structuredClone(args);
  applyCrossingToRecord({ record, from: 'home', rows, ...args, dismissed: [], complete: true, now: T2 });
  assert.deepEqual(record, before);
  assert.deepEqual(args, argsBefore);
});

// ---------------------------------------------------------------- link start decision
import { decideLinkStart } from '../scripts/cross/cross-logic.js';

test('decideLinkStart: a fresh actor gets a minted id, bound directly', () => {
  assert.equal(decideLinkStart({ carriedId: null, boundToActor: false, existingRecord: false }), 'mint');
  assert.equal(decideLinkStart({ carriedId: undefined, boundToActor: false, existingRecord: false }), 'mint');
});

test('decideLinkStart: a carried id that a pair record already references is refused, bound or not', () => {
  assert.equal(decideLinkStart({ carriedId: 'x', boundToActor: true, existingRecord: true }), 'refuse');
  assert.equal(decideLinkStart({ carriedId: 'x', boundToActor: false, existingRecord: true }), 'refuse');
});

test('decideLinkStart: a carried id already bound to this actor proceeds', () => {
  assert.equal(decideLinkStart({ carriedId: 'x', boundToActor: true, existingRecord: false }), 'proceed');
});

test('decideLinkStart: a carried id not bound to this actor must be authorized, never bound directly', () => {
  assert.equal(decideLinkStart({ carriedId: 'x', boundToActor: false, existingRecord: false }), 'authorize');
});

// ---------------------------------------------------------------- system-scoped sides
import { sideInSystem } from '../scripts/cross/cross-logic.js';

test('sideInSystem: an id match counts only in the side\'s own system', () => {
  const r = linked({ base: { home: snap('dnd5e', 5), away: snap('daggerheart', 3) }, cur: { home: snap('dnd5e', 5), away: snap('daggerheart', 3) } });
  assert.equal(sideInSystem(r, 'h', 'dnd5e'), 'home');
  assert.equal(sideInSystem(r, 'a', 'daggerheart'), 'away');
  // A dnd5e actor carrying the Daggerheart side's id (or the reverse) is nothing.
  assert.equal(sideInSystem(r, 'a', 'dnd5e'), null);
  assert.equal(sideInSystem(r, 'h', 'daggerheart'), null);
  assert.equal(sideInSystem(r, 'a', 'pf2e'), null);
  assert.equal(sideInSystem(r, null, 'dnd5e'), null);
});

// ---------------------------------------------------------------- untrusted text
import { safeText } from '../scripts/cross/cross-logic.js';

test('safeText: markup is escaped', () => {
  assert.equal(safeText('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(safeText(`a & "b" 'c'`), 'a &amp; &quot;b&quot; &#39;c&#39;');
});

test('safeText: enricher syntax cannot match even after HTML decoding', () => {
  const WJ = '\u2060';
  for (const raw of ['[[/r 1d20]]', '@UUID[Actor.abc]{x}', '@Embed[Actor.abc]', '@Compendium[a.b.c]{x}']) {
    const out = safeText(raw);
    for (const bad of ['[[', '@UUID[', '@Embed[', '@Compendium[']) {
      assert.equal(out.includes(bad), false, `${raw} -> ${out} still contains ${bad}`);
    }
    // The text survives for the reader, only broken up by invisible joiners.
    assert.equal(out.split(WJ).join(''), raw);
  }
  assert.equal(safeText('[[/r 1d20]]'), `[${WJ}[${WJ}/r 1d20]]`);
  assert.equal(safeText('@UUID[x]'), `@${WJ}UUID[${WJ}x]`);
});

test('safeText: null, undefined and non-strings', () => {
  assert.equal(safeText(null), '');
  assert.equal(safeText(undefined), '');
  assert.equal(safeText(42), '42');
});

// ---------------------------------------------------------------- final-review fixes
import { nextPendingLevel } from '../scripts/cross/cross-logic.js';

test('nextPendingLevel never lowers a pending level-up', () => {
  assert.equal(nextPendingLevel({ current: 3, changed: 5, credited: 4 }), 5);
  assert.equal(nextPendingLevel({ current: 3, changed: 3, credited: 5 }), 5);
  assert.equal(nextPendingLevel({ current: 3, changed: 3, credited: 3 }), null);
  assert.equal(nextPendingLevel({ current: 4, changed: 4, credited: 2 }), null);
});

test('currency: a rounded-away change does not echo back (A)', () => {
  const base = { home: snap('dnd5e', 5, { currencyGp: 100 }), away: snap('daggerheart', 3, { currencyGp: 300 }) };
  const cur = { home: snap('dnd5e', 5, { currencyGp: 130 }), away: base.away };
  const r = linked({ base, cur });
  const { rows } = buildCrossingRows({ record: r, from: 'home', destSnapshot: base.away, rules });
  // The Daggerheart side rounds +30 gp to no change.
  const next = applyCrossingToRecord({ record: r, from: 'home', rows, applied: [{ rowId: 'currency', value: 30 }], dismissed: [], destSnapshotBefore: base.away, destSnapshotAfter: base.away, complete: false, now: T2 });
  assert.equal(next.baseline.away.currencyGp, 300);
  next.sides.away.publishedAt = '2026-01-04T00:00:00.000Z';
  const back = buildCrossingRows({ record: next, from: 'away', destSnapshot: next.sides.home.snapshot, rules });
  assert.equal(back.rows.some(x => x.kind === 'currency'), false);
});

test('currency: a clamped change does not echo back (B)', () => {
  const base = { home: snap('dnd5e', 5, { currencyGp: 1000 }), away: snap('daggerheart', 3, { currencyGp: 200 }) };
  const cur = { home: snap('dnd5e', 5, { currencyGp: 500 }), away: base.away };
  const r = linked({ base, cur });
  const { rows } = buildCrossingRows({ record: r, from: 'home', destSnapshot: base.away, rules });
  assert.equal(rowOf(rows, 'currency').suggested, -500);
  const awayAfter = snap('daggerheart', 3, { currencyGp: 0 });   // clamped at zero
  const next = applyCrossingToRecord({ record: r, from: 'home', rows, applied: [{ rowId: 'currency', value: -500 }], dismissed: [], destSnapshotBefore: base.away, destSnapshotAfter: awayAfter, complete: false, now: T2 });
  assert.equal(next.baseline.away.currencyGp, 0);
  next.sides.away.snapshot = awayAfter;
  next.sides.away.publishedAt = '2026-01-04T00:00:00.000Z';
  const back = buildCrossingRows({ record: next, from: 'away', destSnapshot: next.sides.home.snapshot, rules });
  assert.equal(back.rows.some(x => x.kind === 'currency'), false);
});

test('level row carries the destination gain since the baseline (both sides gained)', () => {
  const r = linked({
    base: { home: snap('dnd5e', 5), away: snap('daggerheart', 3) },
    cur: { home: snap('dnd5e', 7), away: snap('daggerheart', 4) },
    credited: { home: 5, away: 3 }
  });
  const lvl = rowOf(buildCrossingRows({ record: r, from: 'away', destSnapshot: snap('dnd5e', 7), rules }).rows, 'level');
  assert.equal(lvl.destGain, 2);
  assert.equal(lvl.suggested, 2);   // the suggestion is unchanged: the source's gain only
  assert.equal(lvl.sourceLevel, 4);
  assert.equal(lvl.creditedLevel, 3);
});

test('level row destGain is 0 when the destination did not gain or went down', () => {
  const r = linked({
    base: { home: snap('dnd5e', 5), away: snap('daggerheart', 3) },
    cur: { home: snap('dnd5e', 5), away: snap('daggerheart', 4) },
    credited: { home: 5, away: 3 }
  });
  assert.equal(rowOf(buildCrossingRows({ record: r, from: 'away', destSnapshot: snap('dnd5e', 5), rules }).rows, 'level').destGain, 0);
  assert.equal(rowOf(buildCrossingRows({ record: r, from: 'away', destSnapshot: snap('dnd5e', 4), rules }).rows, 'level').destGain, 0);
});

// ---------------------------------------------------------------- screen state across re-renders
import { mergeRowState, readRowState } from '../scripts/cross/cross-logic.js';

test('mergeRowState keeps the GM\'s edited choices for rows still present, defaults new ones, drops vanished ones', () => {
  const rows = [
    { id: 'level', ticked: true, suggested: 2 },
    { id: 'gained:a', ticked: true, suggested: 1 },
    { id: 'qty:b', ticked: false, suggested: 4 },
    { id: 'lost:new', ticked: true, suggested: 0 }
  ];
  const previous = {
    ticked: { level: true, 'gained:a': false, 'qty:b': true, 'currency': true },
    values: { level: '3', 'qty:b': '', currency: '200' },
    createAs: { 'gained:a': 'Compendium.x.y.Item.z', currency: 'ignored' },
    edited: {
      ticked: { 'gained:a': true, 'qty:b': true, currency: true },
      values: { level: true, 'qty:b': true, currency: true },
      createAs: { 'gained:a': true, currency: true }
    }
  };
  const merged = mergeRowState(previous, rows);
  assert.deepEqual(merged.ticked, { level: true, 'gained:a': false, 'qty:b': true, 'lost:new': true });
  assert.equal(merged.values.level, '3');
  assert.equal(merged.values['qty:b'], '');             // the GM cleared it: that is an edit
  assert.equal(merged.values['gained:a'], 1);          // default from the row
  assert.equal(merged.values['lost:new'], 0);
  assert.equal('currency' in merged.values, false);
  assert.equal(merged.createAs['gained:a'], 'Compendium.x.y.Item.z');
  assert.equal('currency' in merged.createAs, false);
  assert.equal('currency' in merged.edited.values, false);
  assert.equal(mergeRowState(null, rows).ticked.level, true);
});

test('mergeRowState: an unedited row takes the NEW suggestion, an edited row keeps the GM\'s value', () => {
  const before = [
    { id: 'level', ticked: true, suggested: 2 },
    { id: 'qty:b', ticked: true, suggested: 4 },
    { id: 'lost:c', ticked: true, suggested: 0 }
  ];
  const first = mergeRowState(null, before);
  // The screen read the DOM: level untouched, qty:b typed by the GM, lost:c unticked by the GM.
  const read = readRowState(first, before, { ticked: { level: true, 'qty:b': true, 'lost:c': false }, values: { level: '2', 'qty:b': '7' }, createAs: {} });
  const after = [
    { id: 'level', ticked: true, suggested: 3 },       // suggestion moved (destination edited meanwhile)
    { id: 'qty:b', ticked: true, suggested: 5 },
    { id: 'lost:c', ticked: false, suggested: 0 }      // default changed too
  ];
  const merged = mergeRowState(read, after);
  assert.equal(merged.values.level, 3);                // stale suggestion is not kept as a GM edit
  assert.equal(merged.values['qty:b'], '7');           // the GM's own value survives
  assert.equal(merged.ticked['lost:c'], false);        // the GM's untick survives
  assert.equal(merged.ticked.level, true);
});

test('readRowState: a value or tick equal to the row\'s default is not an edit; a change is, and stays one', () => {
  const rows = [{ id: 'level', ticked: true, suggested: 2 }, { id: 'gained:a', ticked: true, suggested: 1 }];
  const s = readRowState(null, rows, { ticked: { level: true, 'gained:a': true }, values: { level: '2', 'gained:a': '1' }, createAs: { 'gained:a': '' } });
  assert.deepEqual(s.edited, { ticked: {}, values: {}, createAs: {} });
  const t = readRowState(s, rows, { ticked: { level: false, 'gained:a': true }, values: { level: '0', 'gained:a': '1' }, createAs: { 'gained:a': 'Item.x' } });
  assert.deepEqual(t.edited, { ticked: { level: true }, values: { level: true }, createAs: { 'gained:a': true } });
  // an edit mark is never removed by reading: typing the suggestion back is still the GM's choice
  const u = readRowState(t, rows, { ticked: { level: true, 'gained:a': true }, values: { level: '2', 'gained:a': '1' }, createAs: { 'gained:a': '' } });
  assert.deepEqual(u.edited, { ticked: { level: true }, values: { level: true }, createAs: { 'gained:a': true } });
  // a row the DOM no longer shows keeps its old state untouched
  const v = readRowState(t, rows, { ticked: {}, values: {}, createAs: {} });
  assert.equal(v.edited.values.level, true);
  assert.equal(v.values.level, '0');
});

// ---------------------------------------------------------------- stale published state
import { snapshotChanged } from '../scripts/cross/cross-logic.js';

test('snapshotChanged: equal snapshots are unchanged, key order and publishedAt do not matter', () => {
  const a = snap('dnd5e', 5, { currencyGp: 10, items: [it('x', 'Dagger', 1, 'weapon')] });
  const b = { items: [{ kind: 'weapon', quantity: 1, id: 'x', name: 'Dagger', img: null, description: '' }], currencyGp: 10, ...snap('dnd5e', 5), publishedAt: 'later' };
  b.currencyGp = 10;
  assert.equal(snapshotChanged(a, structuredClone(a)), false);
  assert.equal(snapshotChanged(a, { ...structuredClone(a), publishedAt: 'x' }), false);
  assert.equal(snapshotChanged({ ...a, publishedAt: 'x' }, a), false);
});

test('snapshotChanged: any real difference, or a missing stored snapshot, is a change', () => {
  const a = snap('dnd5e', 5, { items: [it('x', 'Dagger', 1, 'weapon')] });
  assert.equal(snapshotChanged(a, null), true);
  assert.equal(snapshotChanged(null, a), true);
  assert.equal(snapshotChanged(a, { ...a, level: 6 }), true);
  assert.equal(snapshotChanged(a, { ...a, items: [it('x', 'Dagger', 2, 'weapon')] }), true);
  assert.equal(snapshotChanged(a, { ...a, items: [] }), true);
  assert.equal(snapshotChanged(null, null), false);
});

// ---------------------------------------------------------------- pending list
import { pendingEntries } from '../scripts/cross/cross-logic.js';

test('pendingEntries lists usable pending records for this system and skips the rest', () => {
  const good = (id, name, sys = 'daggerheart', status = 'pending') => ({ pairId: id, status, sides: { home: { system: 'dnd5e', snapshot: { name, level: 5 } }, away: { system: sys } }, plan: { level: 3 } });
  const records = [
    good('a', 'Tess'),
    good('b', 'Other system', 'pf2e'),
    good('c', 'Already linked', 'daggerheart', 'linked'),
    { pairId: 'd', status: 'pending', sides: { home: { system: 'dnd5e', snapshot: null }, away: { system: 'daggerheart' } } },
    { pairId: 'e', status: 'pending' },
    null,
    good('f', 'Mara')
  ];
  const out = pendingEntries(records, 'daggerheart');
  assert.deepEqual(out.map(e => e.pairId), ['a', 'f']);
  assert.deepEqual(out[0], { pairId: 'a', name: 'Tess', fromSystem: 'dnd5e', level: 3 });
  assert.deepEqual(pendingEntries([], 'daggerheart'), []);
  assert.deepEqual(pendingEntries(null, 'daggerheart'), []);
});

// ---------------------------------------------------------------- subclass is never guessed
import { initialSubclass } from '../scripts/cross/cross-logic.js';

test('initialSubclass: pick one unless this character has a remembered pick for the chosen class', () => {
  const subclasses = [
    { name: 'School Of Knowledge', className: 'Wizard' },
    { name: 'School Of War', className: 'Wizard' },
    { name: 'Nightwalker', className: 'Rogue' }
  ];
  assert.equal(initialSubclass({ remembered: undefined, subclasses, className: 'Wizard' }), null);
  assert.equal(initialSubclass({ remembered: null, subclasses, className: 'Wizard' }), null);
  assert.equal(initialSubclass({ remembered: 'school of war', subclasses, className: 'Wizard' }), 'School Of War');
  assert.equal(initialSubclass({ remembered: 'Nightwalker', subclasses, className: 'Wizard' }), null);
  assert.equal(initialSubclass({ remembered: 'Nightwalker', subclasses, className: 'Rogue' }), 'Nightwalker');
  assert.equal(initialSubclass({ remembered: 'School Of War', subclasses, className: null }), null);
});

// ---------------------------------------------------------------- badge text
import { badgeParts } from '../scripts/cross/cross-logic.js';

test('badgeParts: pending, linked with the story here or there, and owed levels', () => {
  const rec = (over = {}) => ({
    status: 'linked', storyAt: 'home',
    sides: { home: { system: 'dnd5e', worldTitle: 'World A', creditedLevel: 7 }, away: { system: 'daggerheart', worldTitle: 'Test DH', creditedLevel: 4 } },
    ...over
  });
  assert.deepEqual(badgeParts({ record: rec({ status: 'pending' }), side: 'home', currentLevel: 5 }), [{ key: 'pending', data: { system: 'daggerheart' } }]);
  assert.deepEqual(badgeParts({ record: rec(), side: 'away', currentLevel: 4 }), [
    { key: 'linked', data: { system: 'dnd5e', world: 'World A' } },
    { key: 'storyThere', data: { system: 'dnd5e' } }
  ]);
  const here = badgeParts({ record: rec(), side: 'home', currentLevel: 5 });
  assert.deepEqual(here.map(p => p.key), ['linked', 'storyHere', 'owed']);
  assert.deepEqual(here[2].data, { count: 2 });
  assert.equal(badgeParts({ record: rec({ sides: { home: { system: 'dnd5e', creditedLevel: 3 }, away: { system: 'daggerheart' } } }), side: 'home', currentLevel: 5 })[0].data.world, '?');
});

// ---------------------------------------------------------------- keep or discard a created away character
import { awayCreationOutcome } from '../scripts/cross/cross-logic.js';

test('awayCreationOutcome: only a character whose link was never saved is discarded', () => {
  const linkedTo = id => ({ status: 'linked', sides: { away: { omniId: id } } });
  // the save resolved: the record points at this actor
  assert.equal(awayCreationOutcome({ saveResolved: true, record: null, omniId: 'a1' }), 'keep');
  // the save threw but the write landed
  assert.equal(awayCreationOutcome({ saveResolved: false, record: linkedTo('a1'), omniId: 'a1' }), 'keep');
  // the save threw and the record is still pending
  assert.equal(awayCreationOutcome({ saveResolved: false, record: { status: 'pending', sides: { away: { omniId: null } } }, omniId: 'a1' }), 'discard');
  // linked, but to another world's actor
  assert.equal(awayCreationOutcome({ saveResolved: false, record: linkedTo('other'), omniId: 'a1' }), 'discard');
  // record unreadable or gone, or no id was ever assigned
  assert.equal(awayCreationOutcome({ saveResolved: false, record: null, omniId: 'a1' }), 'discard');
  assert.equal(awayCreationOutcome({ saveResolved: false, record: linkedTo(null), omniId: null }), 'discard');
});

test('awayCreationOutcome: a save that threw whose re-read also failed is unknown, never discarded', () => {
  const linkedTo = id => ({ status: 'linked', sides: { away: { omniId: id } } });
  const failed = { saveResolved: false, saveThrew: true, rereadFailed: true, record: null, omniId: 'a1' };
  assert.equal(awayCreationOutcome(failed), 'unknown');
  // the save did not throw (it saw the record claimed): nothing could have landed, so discard
  assert.equal(awayCreationOutcome({ ...failed, saveThrew: false }), 'discard');
  // the re-read worked: the ordinary branches decide
  assert.equal(awayCreationOutcome({ ...failed, rereadFailed: false }), 'discard');
  assert.equal(awayCreationOutcome({ ...failed, rereadFailed: false, record: linkedTo('a1') }), 'keep');
  assert.equal(awayCreationOutcome({ ...failed, rereadFailed: false, record: linkedTo('other') }), 'discard');
  // a resolved save is kept whatever the re-read did
  assert.equal(awayCreationOutcome({ ...failed, saveResolved: true, saveThrew: false }), 'keep');
  // no id was ever assigned: nothing to be unsure about
  assert.equal(awayCreationOutcome({ ...failed, omniId: null }), 'discard');
});

// ---------------------------------------------------------------- bind guard
import { forbidsAutoBind, bindGuardState, rememberPicks } from '../scripts/cross/cross-logic.js';

test('forbidsAutoBind: referenced ids only, failing closed while the index has not loaded, inert without the links pack', () => {
  assert.equal(forbidsAutoBind({ packPresent: false, indexLoaded: false, referenced: false }), false);  // no links pack: inert, nothing blocked
  assert.equal(forbidsAutoBind({ packPresent: false, indexLoaded: true, referenced: true }), false);
  assert.equal(forbidsAutoBind({ packPresent: true, indexLoaded: false, referenced: false }), true);    // cannot check yet: closed
  assert.equal(forbidsAutoBind({ packPresent: true, indexLoaded: true, referenced: true }), true);
  assert.equal(forbidsAutoBind({ packPresent: true, indexLoaded: true, referenced: false }), false);
  // The feature being unavailable (v13, unsupported system) is not an input: the pack alone decides.
  assert.equal(forbidsAutoBind({ available: false, packPresent: true, indexLoaded: true, referenced: true }), true);
});

// ---------------------------------------------------------------- publish gate
import { mayPublishSide } from '../scripts/cross/cross-logic.js';

test('mayPublishSide: publish unless a same-system pull or conflict is still owed', () => {
  assert.equal(mayPublishSide({ syncAction: null }), true);        // not enrolled in same-system sync
  assert.equal(mayPublishSide({ syncAction: 'none' }), true);
  assert.equal(mayPublishSide({ syncAction: 'push' }), true);
  assert.equal(mayPublishSide({ syncAction: 'pull' }), false);
  assert.equal(mayPublishSide({ syncAction: 'conflict' }), false);
  assert.equal(mayPublishSide({ syncAction: 'unknown' }), false);  // could not be determined: closed
});

import { pendingDeclineOutcome } from '../scripts/cross/cross-logic.js';

test('pendingDeclineOutcome: only a record that is still pending may be removed', () => {
  assert.equal(pendingDeclineOutcome(null), 'gone');
  assert.equal(pendingDeclineOutcome(undefined), 'gone');
  assert.equal(pendingDeclineOutcome({ status: 'linked' }), 'created');
  assert.equal(pendingDeclineOutcome({ status: 'pending' }), 'remove');
});

// ---------------------------------------------------------------- level rule (op-w0m)

test('rule target is the default and matches the converted level', () => {
  // Home dnd5e level 6, DH analogue 3 -> 4: the converted DH 4 is dnd5e 7, so +1.
  const home6 = snap('dnd5e', 6);
  const r = linked({ base: { home: home6, away: snap('daggerheart', 3) }, cur: { home: home6, away: snap('daggerheart', 4) }, credited: { home: 6, away: 3 } });
  const dflt = rowOf(buildCrossingRows({ record: r, from: 'away', destSnapshot: home6, rules }).rows, 'level');
  const target = rowOf(buildCrossingRows({ record: r, from: 'away', destSnapshot: home6, rules, rule: 'target' }).rows, 'level');
  assert.equal(dflt.suggested, 1);
  assert.equal(target.suggested, 1);
});

test('rule perLevel: a Daggerheart level gained is worth two dnd5e levels, whatever the converted level', () => {
  const home6 = snap('dnd5e', 6);
  const r = linked({ base: { home: home6, away: snap('daggerheart', 3) }, cur: { home: home6, away: snap('daggerheart', 4) }, credited: { home: 6, away: 3 } });
  const lvl = rowOf(buildCrossingRows({ record: r, from: 'away', destSnapshot: home6, rules, rule: 'perLevel' }).rows, 'level');
  assert.equal(lvl.suggested, 2);
  assert.equal(lvl.carry, 0);
});

test('rule perLevel: dnd5e levels round down to whole Daggerheart levels and say what carries over', () => {
  const away3 = snap('daggerheart', 3);
  const build = level => {
    const home = snap('dnd5e', level);
    const r = linked({ base: { home: snap('dnd5e', 5), away: away3 }, cur: { home, away: away3 }, credited: { home: 5, away: 3 } });
    return rowOf(buildCrossingRows({ record: r, from: 'home', destSnapshot: away3, rules, rule: 'perLevel' }).rows, 'level');
  };
  assert.deepEqual([6, 7, 8, 9].map(l => build(l).suggested), [0, 1, 1, 2]);
  assert.deepEqual([6, 7, 8, 9].map(l => build(l).carry), [1, 0, 1, 0]);
  assert.match(build(6).detail, /carr/i);
  assert.doesNotMatch(build(7).detail, /carr/i);
});

function perLevelHome(level) {
  const away3 = snap('daggerheart', 3);
  return linked({
    base: { home: snap('dnd5e', 5), away: away3 }, cur: { home: snap('dnd5e', level), away: away3 }, credited: { home: 5, away: 3 }
  });
}
const applyLevel = (r, from, value, rule, dismissed = false) => {
  const dest = snap(from === 'home' ? 'daggerheart' : 'dnd5e', 3);
  const { rows } = buildCrossingRows({ record: r, from, destSnapshot: dest, rules, rule });
  return applyCrossingToRecord({
    record: r, from, rows, rule, applied: dismissed ? [] : [{ rowId: 'level', value }], dismissed: dismissed ? ['level'] : [],
    destSnapshotAfter: dest, complete: false, now: T2
  });
};

test('rule perLevel: the odd level is carried; credited counts levels seen', () => {
  // dnd5e 5 -> 8 is 3 levels; +1 Daggerheart level uses 2 of them.
  const r = perLevelHome(8);
  const next = applyLevel(r, 'home', 1, 'perLevel');
  assert.equal(next.sides.away.creditedLevel, 4);
  assert.equal(next.sides.home.creditedLevel, 8);
  assert.equal(next.sides.home.levelCarry, 1);
  // The carry alone converts to 0: no level row.
  assert.equal(rowOf(buildCrossingRows({ record: next, from: 'home', destSnapshot: snap('daggerheart', 4), rules, rule: 'perLevel' }).rows, 'level'), undefined);
  // The next dnd5e level completes the pair.
  const later = { ...next, sides: { ...next.sides, home: { ...next.sides.home, snapshot: snap('dnd5e', 9) } } };
  const done = rowOf(buildCrossingRows({ record: later, from: 'home', destSnapshot: snap('daggerheart', 4), rules, rule: 'perLevel' }).rows, 'level');
  assert.equal(done.suggested, 1);
  assert.equal(done.carry, 0);
  const finished = applyLevel(later, 'home', 1, 'perLevel');
  assert.equal(finished.sides.home.creditedLevel, 9);
  assert.equal(finished.sides.home.levelCarry, 0);
  assert.equal(finished.sides.away.creditedLevel, 5);
});

test('rule perLevel: a GM-edited number uses ceil(granted x ratio) source levels, the rest carry', () => {
  const r = perLevelHome(8);   // gain 3
  const carryFor = v => applyLevel(r, 'home', v, 'perLevel').sides.home.levelCarry;
  assert.deepEqual([0, 1, 2, 5].map(carryFor), [3, 1, 0, 0]);   // 4 would be used for 2, only 3 available
  for (const v of [0, 1, 2, 5]) assert.equal(applyLevel(r, 'home', v, 'perLevel').sides.home.creditedLevel, 8);
  assert.equal(applyLevel(r, 'home', 'junk', 'perLevel').sides.home.levelCarry, 3);
  assert.equal(applyLevel(r, 'home', -2, 'perLevel').sides.home.levelCarry, 3);
});

test('rule perLevel: dismissing counts every gained level and clears the carry', () => {
  const carried = { ...perLevelHome(8), };
  carried.sides.home.levelCarry = 1;
  const next = applyLevel(carried, 'home', 0, 'perLevel', true);
  assert.equal(next.sides.home.creditedLevel, 8);
  assert.equal(next.sides.home.levelCarry, 0);
  assert.equal(next.sides.away.creditedLevel, 3);
});

test('rule target: applying counts every gained level whatever number the GM typed', () => {
  const r = perLevelHome(8);
  const next = applyLevel(r, 'home', 1, 'target');
  assert.equal(next.sides.home.creditedLevel, 8);
  assert.equal(next.sides.away.creditedLevel, 4);
  assert.equal(applyCrossingToRecord({ record: r, from: 'home', rows: buildCrossingRows({ record: r, from: 'home', destSnapshot: snap('daggerheart', 3), rules }).rows, applied: [{ rowId: 'level', value: 1 }], dismissed: [], destSnapshotAfter: snap('daggerheart', 3), complete: false, now: T2 }).sides.home.creditedLevel, 8);
});

test('an unknown rule is the target rule', () => {
  const r = perLevelHome(8);
  const a = rowOf(buildCrossingRows({ record: r, from: 'home', destSnapshot: snap('daggerheart', 3), rules, rule: 'nonsense' }).rows, 'level');
  const b = rowOf(buildCrossingRows({ record: r, from: 'home', destSnapshot: snap('daggerheart', 3), rules, rule: 'target' }).rows, 'level');
  assert.equal(a.suggested, b.suggested);
});

// ---------------------------------------------------------------- owed tracking (op-q83, op-8sa)

const spellS = id => ({ id, kind: 'spell', name: id });
const noteRows = rows => rows.filter(r => r.kind === 'note');
const crossHome = (r, dest = snap('daggerheart', 4), rule) => buildCrossingRows({ record: r, from: 'home', destSnapshot: dest, rules, rule });
const settle = (r, rows, applied = [], dismissed = []) => applyCrossingToRecord({
  record: r, from: 'home', rows, applied, dismissed, destSnapshotAfter: snap('daggerheart', 4), complete: false, now: T2
});

test('an analogue created at level 1 and credited 3: catch-up gains are owed, later gains are ordinary', () => {
  // Created at level 1 credited 3; the player has since taken the levels (sheet 3) and gained two things.
  const r = linked({
    base: { home: snap('dnd5e', 1), away: snap('daggerheart', 4) },
    cur: { home: snap('dnd5e', 3, { progression: [spellS('c1')] }), away: snap('daggerheart', 4) },
    credited: { home: 3, away: 4 }
  });
  const first = crossHome(r);
  assert.equal(rowOf(first.rows, 'note:c1').group, 'owed');
  assert.equal(rowOf(first.rows, 'note:c1').ticked, false);
  // The GM brings nothing yet: the crossing is still recorded, so the level seen is now 3.
  const after = settle(r, first.rows);
  const withNew = { ...after, sides: { ...after.sides, home: { ...after.sides.home, snapshot: snap('dnd5e', 3, { progression: [spellS('c1'), spellS('c2')] }) } } };
  const second = crossHome(withNew);
  assert.equal(rowOf(second.rows, 'note:c2').group, 'progression');
  assert.equal(rowOf(second.rows, 'note:c2').ticked, true);
  // The gain filed as owed stays owed, collapsed and unticked.
  assert.equal(rowOf(second.rows, 'note:c1').group, 'owed');
  assert.equal(rowOf(second.rows, 'note:c1').ticked, false);
});

test('an unticked owed gain stays owed after its level row is applied', () => {
  // Credited 7, baseline level 5: s1 is owed. The sheet is now 9: a level row appears beside it.
  const r = linked({
    base: { home: snap('dnd5e', 5), away: snap('daggerheart', 4) },
    cur: { home: snap('dnd5e', 9, { progression: [spellS('s1')] }), away: snap('daggerheart', 4) },
    credited: { home: 7, away: 4 }
  });
  const built = crossHome(r);
  assert.equal(rowOf(built.rows, 'note:s1').group, 'owed');
  const after = settle(r, built.rows, [{ rowId: 'level', value: 1 }]);
  const again = rowOf(crossHome(after).rows, 'note:s1');
  assert.equal(again.group, 'owed');
  assert.equal(again.ticked, false);
});

test('an owed gain that is applied or dismissed is gone for good', () => {
  const r = linked({
    base: { home: snap('dnd5e', 5), away: snap('daggerheart', 4) },
    cur: { home: snap('dnd5e', 7, { progression: [spellS('s1'), spellS('s2')] }), away: snap('daggerheart', 4) },
    credited: { home: 7, away: 4 }
  });
  const built = crossHome(r);
  const after = settle(r, built.rows, [{ rowId: 'note:s1', value: null }], ['note:s2']);
  assert.deepEqual(noteRows(crossHome(after).rows), []);
  assert.deepEqual(after.sides.home.owedFiled ?? [], []);
});

test('a record without the new fields behaves as before: owed while the baseline level is below the credit', () => {
  const owedCase = linked({
    base: { home: snap('dnd5e', 5), away: snap('daggerheart', 4) },
    cur: { home: snap('dnd5e', 7, { progression: [spellS('s1')] }), away: snap('daggerheart', 4) },
    credited: { home: 7, away: 4 }
  });
  assert.equal(owedCase.sides.home.levelSeen, undefined);
  assert.equal(rowOf(crossHome(owedCase).rows, 'note:s1').group, 'owed');
  const ordinary = linked({
    base: { home: snap('dnd5e', 7), away: snap('daggerheart', 4) },
    cur: { home: snap('dnd5e', 7, { progression: [spellS('s1')] }), away: snap('daggerheart', 4) },
    credited: { home: 7, away: 4 }
  });
  assert.equal(rowOf(crossHome(ordinary).rows, 'note:s1').group, 'progression');
});

test('applying records the level seen for the side crossed from', () => {
  const r = linked({
    base: { home: snap('dnd5e', 5), away: snap('daggerheart', 4) },
    cur: { home: snap('dnd5e', 7), away: snap('daggerheart', 4) },
    credited: { home: 7, away: 4 }
  });
  assert.equal(settle(r, crossHome(r).rows).sides.home.levelSeen, 7);
});

// ---------------------------------------------------------------- per-level carry (levelCarry)

const T3 = '2026-01-04T00:00:00.000Z';
const PL = 'perLevel';
/** Set a side's published level (the player levelled up there). */
const setLevel = (r, side, level) => ({
  ...r, sides: { ...r.sides, [side]: { ...r.sides[side], snapshot: snap(r.sides[side].system, level), publishedAt: T3 } }
});
/** One real crossing from `from`, the destination actor sitting at `destLevel`. Returns { rec, row, plan }. */
function crossing(r, from, destLevel, value, { rule = PL, dismiss = false } = {}) {
  const to = from === 'home' ? 'away' : 'home';
  const dest = snap(r.sides[to].system, destLevel);
  const { rows } = buildCrossingRows({ record: r, from, destSnapshot: dest, rules, rule });
  const row = rowOf(rows, 'level');
  const plan = row && !dismiss ? planLevelGrant({ record: r, from, row, value, destLevel, rule }) : null;
  const rec = applyCrossingToRecord({
    record: r, from, rows, rule, applied: row && !dismiss ? [{ rowId: 'level', value }] : [], dismissed: row && dismiss ? ['level'] : [],
    destSnapshotAfter: dest, complete: false, now: T2
  });
  return { rec, row, plan };
}
const rowFor = (r, from, destLevel, rule = PL) =>
  rowOf(buildCrossingRows({ record: r, from, destSnapshot: snap(r.sides[from === 'home' ? 'away' : 'home'].system, destLevel), rules, rule }).rows, 'level');
const start = (home, away, credited = { home, away }) =>
  linked({ base: { home: snap('dnd5e', home), away: snap('daggerheart', away) }, cur: { home: snap('dnd5e', home), away: snap('daggerheart', away) }, credited });

test('perLevel round trip: an odd carried level survives a grant to the carrying side', () => {
  let r = setLevel(start(5, 3), 'home', 6);
  // dnd5e 6 -> Daggerheart: suggestion 0, one level carried.
  let c = crossing(r, 'home', 3, 0);
  assert.equal(c.row.suggested, 0);
  assert.equal(c.row.carry, 1);
  r = c.rec;
  assert.equal(r.sides.home.creditedLevel, 6);
  assert.equal(r.sides.home.levelCarry, 1);
  // Daggerheart 3 -> 4, cross back: +2, the grant target is 8 (the actor is at 6), not 7.
  r = setLevel(r, 'away', 4);
  c = crossing(r, 'away', 6, 2);
  assert.equal(c.row.suggested, 2);
  assert.equal(c.plan.toCredited, 8);
  r = c.rec;
  assert.equal(r.sides.home.creditedLevel, 8);
  assert.equal(r.sides.home.levelCarry, 1);
  assert.equal(r.sides.away.creditedLevel, 4);
  assert.equal(r.sides.away.levelCarry, 0);
  // The player takes 7 and 8 and gains one more (9): one level plus the carry is a whole Daggerheart level.
  r = setLevel(r, 'home', 9);
  c = crossing(r, 'home', 4, 1);
  assert.equal(c.row.suggested, 1);
  assert.equal(c.row.carry, 0);
  assert.equal(c.rec.sides.home.levelCarry, 0);
  assert.equal(c.rec.sides.home.creditedLevel, 9);
  assert.equal(c.rec.sides.away.creditedLevel, 5);
});

test('perLevel: a crossing never lowers the source side\'s credited level while owed levels are untaken', () => {
  // dnd5e 5 / Daggerheart 3; both level natively to 7 and 4.
  let r = setLevel(setLevel(start(5, 3), 'home', 7), 'away', 4);
  let c = crossing(r, 'home', 4, 1);
  r = c.rec;
  assert.equal(r.sides.home.creditedLevel, 7);
  assert.equal(r.sides.away.creditedLevel, 5);
  assert.equal(r.sides.away.levelCarry, 1);
  // The Daggerheart player has not taken the owed level (still 4). Cross back: the carry alone converts.
  c = crossing(r, 'away', 7, 2);
  assert.equal(c.row.suggested, 2);
  r = c.rec;
  assert.equal(r.sides.home.creditedLevel, 9);
  assert.equal(r.sides.away.creditedLevel, 5, 'the owed Daggerheart level is still owed');
  assert.equal(owedLevels(r, 'away', 4), 1);
  // The player now takes it (5): nothing new to cross, so no row and no phantom levels.
  r = setLevel(r, 'away', 5);
  assert.equal(rowFor(r, 'away', 7), undefined);
});

test('perLevel: dismissing a carry-only row does not lower the credited level either', () => {
  let r = setLevel(setLevel(start(5, 3), 'home', 7), 'away', 4);
  r = crossing(r, 'home', 4, 1).rec;
  const c = crossing(r, 'away', 7, 0, { dismiss: true });
  assert.equal(c.rec.sides.away.creditedLevel, 5);
  assert.equal(c.rec.sides.away.levelCarry, 0);
});

test('a level row never reports a negative gain', () => {
  let r = setLevel(setLevel(start(5, 3), 'home', 7), 'away', 4);
  r = crossing(r, 'home', 4, 1).rec;
  const row = rowFor(r, 'away', 7);
  assert.equal(row.gain, 0);
  assert.equal(row.detail.startsWith('4'), true);
  assert.equal(row.detail.includes('5 →'), false);
});

test('perLevel: a carry that converts to nothing has no row; one that reaches a whole level does', () => {
  let r = setLevel(start(5, 3), 'home', 6);
  r = crossing(r, 'home', 3, 0).rec;          // carry 1
  assert.equal(rowFor(r, 'home', 3), undefined);
  r = setLevel(r, 'home', 7);                 // gain 1 + carry 1
  assert.equal(rowFor(r, 'home', 3).suggested, 1);
  // Two single levels crossed one at a time: the second offers 1.
  let q = setLevel(start(5, 3), 'home', 6);
  q = crossing(q, 'home', 3, 0).rec;
  q = setLevel(q, 'home', 7);
  const second = crossing(q, 'home', 3, 1);
  assert.equal(second.row.suggested, 1);
  assert.equal(second.rec.sides.home.levelCarry, 0);
});

test('perLevel: the GM typing 0 keeps the levels for later', () => {
  let r = setLevel(start(5, 3), 'home', 8);
  const c = crossing(r, 'home', 3, 0);
  assert.equal(c.rec.sides.home.creditedLevel, 8);
  assert.equal(c.rec.sides.home.levelCarry, 3);
  assert.equal(c.rec.sides.away.creditedLevel, 3);
  // Carry 3 converts to 1 by itself, so a row remains; apply 0 again keeps it all.
  assert.equal(rowFor(c.rec, 'home', 3).suggested, 1);
  // From an even gain: 2 levels typed 0 -> carry 2 -> still offered (converts to 1).
  const e = crossing(setLevel(start(5, 3), 'home', 7), 'home', 3, 0).rec;
  assert.equal(e.sides.home.levelCarry, 2);
  // One carry level with a zero typed: no row, then one more level offers it again.
  const one = crossing(setLevel(start(5, 3), 'home', 6), 'home', 3, 0).rec;
  assert.equal(rowFor(one, 'home', 3), undefined);
  assert.equal(rowFor(setLevel(one, 'home', 7), 'home', 3).suggested, 1);
});

test('perLevel: Daggerheart -> dnd5e, granting fewer than suggested', () => {
  let r = setLevel(start(6, 3), 'away', 5);   // gain 2 -> 4 dnd5e levels
  const c = crossing(r, 'away', 6, 1);
  assert.equal(c.row.suggested, 4);
  assert.equal(c.rec.sides.away.creditedLevel, 5);
  assert.equal(c.rec.sides.away.levelCarry, 1);   // ceil(1 / 2) = 1 DH level used of 2
  // The carried DH level alone is worth 2 dnd5e levels: the next crossing suggests 2 (no new gain, still a row).
  assert.equal(rowFor(c.rec, 'away', 7).suggested, 2);
});

test('perLevel: the destination keeps its own uncounted levels in its carry, across alternating crossings', () => {
  // dnd5e 5/5, Daggerheart 3/3. Both gain natively: dnd5e to 8, Daggerheart to 5.
  let r = setLevel(setLevel(start(5, 3), 'home', 8), 'away', 5);
  // 1) home -> away: gain 3, suggested 1, the player takes it (Daggerheart 3 -> 4 + natively 5 = it is already at 5).
  let c = crossing(r, 'home', 5, 1);
  assert.equal(c.plan.toCredited, 6);                 // max(3, 5) + 1
  r = c.rec;
  assert.deepEqual([r.sides.home.creditedLevel, r.sides.home.levelCarry], [8, 1]);
  assert.deepEqual([r.sides.away.creditedLevel, r.sides.away.levelCarry], [6, 2]);   // 2 native levels moved to carry
  // The player takes the granted level: Daggerheart 6. Cross back: gain 0, carry 2 -> 4 dnd5e levels.
  r = setLevel(r, 'away', 6);
  c = crossing(r, 'away', 8, 4);
  assert.equal(c.row.suggested, 4);
  assert.equal(c.plan.toCredited, 12);                // max(8, 8) + 4
  r = c.rec;
  assert.deepEqual([r.sides.away.creditedLevel, r.sides.away.levelCarry], [6, 0]);
  assert.deepEqual([r.sides.home.creditedLevel, r.sides.home.levelCarry], [12, 1]);
  // dnd5e takes 4 levels (12) and gains one (13): carry 1 + gain 1 = 1 Daggerheart level.
  r = setLevel(r, 'home', 13);
  c = crossing(r, 'home', 6, 1);
  assert.equal(c.row.suggested, 1);
  assert.deepEqual([c.rec.sides.home.creditedLevel, c.rec.sides.home.levelCarry], [13, 0]);
  assert.deepEqual([c.rec.sides.away.creditedLevel, c.rec.sides.away.levelCarry], [7, 0]);
});

test('perLevel: dismiss counts everything and clears the carry, leaving the destination alone', () => {
  let r = crossing(setLevel(start(5, 3), 'home', 6), 'home', 3, 0).rec;   // carry 1
  r = setLevel(r, 'home', 8);
  const c = crossing(r, 'home', 3, 0, { dismiss: true });
  assert.equal(c.rec.sides.home.creditedLevel, 8);
  assert.equal(c.rec.sides.home.levelCarry, 0);
  assert.equal(c.rec.sides.away.creditedLevel, 3);
  assert.equal(c.rec.sides.away.levelCarry ?? 0, 0);
});

test('perLevel cap: suggestions never take the destination past its maximum', () => {
  // dnd5e credited 19 receiving a Daggerheart gain of 1 (worth 2): offered 1, ends at 20.
  let r = setLevel(start(19, 5), 'away', 6);
  const c = crossing(r, 'away', 19, 99);
  assert.equal(c.row.suggested, 1);
  assert.equal(c.plan.toCredited, 20);
  assert.equal(c.rec.sides.home.creditedLevel, 20);
  assert.equal(c.rec.sides.away.levelCarry, 0);   // the level that could not convert is dropped
  // Daggerheart at 10: offered 0, the dnd5e levels are counted, not carried.
  const d = setLevel(start(12, 10), 'home', 14);
  const dc = crossing(d, 'home', 10, 0);
  assert.equal(dc.row.suggested, 0);
  assert.equal(dc.rec.sides.home.creditedLevel, 14);
  assert.equal(dc.rec.sides.home.levelCarry, 0);
  assert.equal(dc.rec.sides.away.creditedLevel, 10);
  assert.equal(rowFor(dc.rec, 'home', 10), undefined);
  // Maxima are exposed by the pair rules.
  assert.deepEqual([rules.maxLevel('dnd5e'), rules.maxLevel('daggerheart')], [20, 10]);
});

test('nextPendingLevel never returns more than the maximum', () => {
  assert.equal(nextPendingLevel({ current: 9, changed: 9, credited: 14, max: 10 }), 10);
  assert.equal(nextPendingLevel({ current: 10, changed: 10, credited: 14, max: 10 }), null);
  assert.equal(nextPendingLevel({ current: 3, changed: 3, credited: 14 }), 14);
});

test('perLevel: a record without levelCarry behaves as carry 0', () => {
  const r = setLevel(start(5, 3), 'home', 7);
  assert.equal(r.sides.home.levelCarry, undefined);
  assert.equal(rowFor(r, 'home', 3).suggested, 1);
  assert.equal(rowFor(r, 'home', 3).carry, 0);
});

test('switching perLevel -> target: the target suggestion is unchanged and applying clears the carry', () => {
  let r = crossing(setLevel(start(5, 3), 'home', 6), 'home', 3, 0).rec;   // carry 1
  r = setLevel(r, 'home', 8);
  r.sides.home.creditedLevel = 5;                                          // as if never counted: target rule baseline
  const withCarry = rowFor(r, 'home', 3, 'target');
  const clean = rowFor({ ...r, sides: { ...r.sides, home: { ...r.sides.home, levelCarry: 0 } } }, 'home', 3, 'target');
  assert.equal(withCarry.suggested, clean.suggested);
  const next = crossing(r, 'home', 3, withCarry.suggested, { rule: 'target' }).rec;
  assert.equal(next.sides.home.levelCarry, 0);
  assert.equal(next.sides.home.creditedLevel, 8);
});

test('a filed owed id missing from the current snapshot stays filed (a stale publish must not un-file it)', () => {
  const r = linked({
    base: { home: snap('dnd5e', 1), away: snap('daggerheart', 4) },
    cur: { home: snap('dnd5e', 3, { progression: [spellS('c1')] }), away: snap('daggerheart', 4) },
    credited: { home: 3, away: 4 }
  });
  r.sides.home.owedFiled = ['c1', 'elsewhere'];
  const after = settle(r, crossHome(r).rows);
  assert.deepEqual([...after.sides.home.owedFiled].sort((a, b) => a.localeCompare(b)), ['c1', 'elsewhere']);
});

test('bindGuardState: inactive without the links pack, unknown until the index loaded, then ready', () => {
  assert.equal(bindGuardState({ packPresent: false, indexLoaded: false }), 'inactive');   // no links pack: never blocks the build
  assert.equal(bindGuardState({ packPresent: false, indexLoaded: true }), 'inactive');
  assert.equal(bindGuardState({ packPresent: true, indexLoaded: false }), 'unknown');     // the index failed to load
  assert.equal(bindGuardState({ packPresent: true, indexLoaded: true }), 'ready');       // also on v13 / unsupported systems
});

// ---------------------------------------------------------------- remembered picks on a pending record (op-u5m)

test('rememberPicks: writes the GM\'s picks onto a pending record and touches nothing else', () => {
  const rec = { pairId: 'p', status: 'pending', plan: { level: 3, scores: { a: 1 }, excludedItemIds: ['x'] }, sides: { home: { omniId: 'h' }, away: { omniId: null } } };
  const before = structuredClone(rec);
  const out = rememberPicks(rec, { className: 'Wizard', subclassName: 'School of Fire', origin: 'Elf', background: 'Sage', uuids: { class: 'Compendium.a' } });
  assert.deepEqual(out.plan.picks, { className: 'Wizard', subclassName: 'School of Fire', origin: 'Elf', background: 'Sage' });
  const { picks, ...planRest } = out.plan;
  assert.deepEqual({ ...out, plan: planRest }, before);
  assert.deepEqual(rec, before);                                         // the input is not mutated
});

test('rememberPicks: never writes onto a record that is no longer pending, or onto nothing', () => {
  const picks = { className: 'Wizard', subclassName: 'X', origin: 'Elf', background: 'Sage' };
  assert.equal(rememberPicks({ status: 'linked', plan: {} }, picks), null);
  assert.equal(rememberPicks(null, picks), null);
  assert.equal(rememberPicks({ status: 'pending', plan: {} }, null), null);
});

test('rememberPicks: keeps only named picks and overwrites older remembered ones', () => {
  const rec = { status: 'pending', plan: { picks: { className: 'Old', subclassName: 'Old', origin: 'Old', background: 'Old' } } };
  const out = rememberPicks(rec, { className: 'Rogue', subclassName: null, origin: '', background: 'Noble' });
  assert.deepEqual(out.plan.picks, { className: 'Rogue', background: 'Noble' });
});

// ---------------------------------------------------------------- level rows: one meaning for 0, and carries at the maximum

test('perLevel: a carry on the source is cleared when the destination has no room, whatever row is applied', () => {
  const base = { home: snap('dnd5e', 5), away: snap('daggerheart', 10) };
  const make = () => {
    const r = linked({ base, cur: { home: snap('dnd5e', 5, { currencyGp: 50 }), away: base.away }, credited: { home: 5, away: 10 } });
    r.sides.home.levelCarry = 1;
    return r;
  };
  const cross = (r, extra = {}) => {
    const { rows } = buildCrossingRows({ record: r, from: 'home', destSnapshot: base.away, rules, rule: PL });
    assert.equal(rowOf(rows, 'level'), undefined);                       // no new gain, the carry converts to nothing: no level row
    return applyCrossingToRecord({
      record: r, from: 'home', rows, rule: PL, rules, applied: [{ rowId: 'currency', value: 50 }], dismissed: [],
      destSnapshotAfter: base.away, complete: false, now: T2, ...extra
    });
  };
  assert.equal(cross(make()).sides.home.levelCarry, 0);                  // destination at its maximum (Daggerheart 10)
  // Dismissing counts as applying a row too.
  const dismissed = cross(make(), { applied: [], dismissed: ['currency'] });
  assert.equal(dismissed.sides.home.levelCarry, 0);
  // With room left the carry is untouched, and so it is when nothing was applied at all.
  const roomy = linked({ base: { home: snap('dnd5e', 5), away: snap('daggerheart', 4) }, cur: { home: snap('dnd5e', 5, { currencyGp: 50 }), away: snap('daggerheart', 4) }, credited: { home: 5, away: 4 } });
  roomy.sides.home.levelCarry = 1;
  const rows2 = buildCrossingRows({ record: roomy, from: 'home', destSnapshot: snap('daggerheart', 4), rules, rule: PL }).rows;
  const kept = applyCrossingToRecord({ record: roomy, from: 'home', rows: rows2, rule: PL, rules, applied: [{ rowId: 'currency', value: 50 }], dismissed: [], destSnapshotAfter: snap('daggerheart', 4), complete: false, now: T2 });
  assert.equal(kept.sides.home.levelCarry, 1);
  const none = applyCrossingToRecord({ record: make(), from: 'home', rows: [], rule: PL, rules, applied: [], dismissed: [], destSnapshotAfter: base.away, complete: false, now: T2 });
  assert.equal(none.sides.home.levelCarry, 1);
  // The target rule is not touched by this.
  const t = applyCrossingToRecord({ record: make(), from: 'home', rows: [], rule: 'target', rules, applied: [], dismissed: [], destSnapshotAfter: base.away, complete: false, now: T2 });
  assert.equal(t.sides.home.levelCarry, 1);
});

test('target: applying a level row with 0 when more was suggested keeps the levels for later', () => {
  const r = setLevel(start(5, 3), 'home', 8);
  const before = rowFor(r, 'home', 3, 'target');
  assert.ok(before.suggested > 0);
  const c = crossing(r, 'home', 3, 0, { rule: 'target' });
  assert.equal(c.rec.sides.home.creditedLevel, 5);                         // not advanced
  assert.equal(c.rec.sides.away.creditedLevel, 3);
  assert.equal(c.rec.sides.home.levelCarry ?? 0, r.sides.home.levelCarry ?? 0);
  assert.equal(c.rec.baseline.home.level, r.baseline.home.level);
  assert.deepEqual(rowFor(c.rec, 'home', 3, 'target'), before);            // offered again, identical
});

test('target: applying 0 when nothing was suggested counts the levels, as before', () => {
  const r = setLevel(start(5, 3), 'home', 6);
  const before = rowFor(r, 'home', 3, 'target');
  assert.equal(before.suggested, 0);                                       // the row exists only because the source gained a level
  const c = crossing(r, 'home', 3, 0, { rule: 'target' });
  assert.equal(c.rec.sides.home.creditedLevel, 6);
  assert.equal(rowFor(c.rec, 'home', 3, 'target'), undefined);
});

test('target: a partial grant behaves as before, and dismiss discards', () => {
  const r = setLevel(start(5, 3), 'home', 11);
  const before = rowFor(r, 'home', 3, 'target');
  assert.ok(before.suggested >= 2);
  const c = crossing(r, 'home', 3, 1, { rule: 'target' });
  assert.equal(c.rec.sides.home.creditedLevel, 11);
  assert.equal(c.rec.sides.away.creditedLevel, 4);                         // 3 + 1
  const d = crossing(r, 'home', 3, 0, { rule: 'target', dismiss: true });
  assert.equal(d.rec.sides.home.creditedLevel, 11);
  assert.equal(d.rec.sides.away.creditedLevel, 3);
  assert.equal(rowFor(d.rec, 'home', 3, 'target'), undefined);
});

test('perLevel: a row whose carry converts to at least one level is offered again after applying 0', () => {
  const r = setLevel(start(5, 3), 'home', 8);                              // 3 levels: worth 1 Daggerheart level, 1 over
  const first = rowFor(r, 'home', 3);
  assert.equal(first.suggested, 1);
  const c = crossing(r, 'home', 3, 0);
  const again = rowFor(c.rec, 'home', 3);
  assert.equal(again.suggested, 1);                                        // the kept levels are offered again
  assert.equal(c.rec.sides.home.levelCarry, 3);
  // Dismiss discards under perLevel too.
  assert.equal(rowFor(crossing(r, 'home', 3, 0, { dismiss: true }).rec, 'home', 3), undefined);
});

test('readRowState: a tick the GM changed stays theirs across two merges, even when the default flips to it and back', () => {
  const row = ticked => [{ id: 'qty:b', ticked, suggested: 4 }];
  let state = mergeRowState(null, row(true));
  state = readRowState(state, row(true), { ticked: { 'qty:b': false }, values: {}, createAs: {} });   // GM unticks
  state = mergeRowState(state, row(false));                                                            // default flips to unticked
  assert.equal(state.ticked['qty:b'], false);
  state = readRowState(state, row(false), { ticked: { 'qty:b': false }, values: {}, createAs: {} });  // equals the default now
  state = mergeRowState(state, row(true));                                                             // default flips back
  assert.equal(state.ticked['qty:b'], false);                                                          // still the GM's untick
  // a vanished row drops its mark
  assert.deepEqual(mergeRowState(state, []).edited, { ticked: {}, values: {}, createAs: {} });
});

test('readRowState: a typed value stays theirs across two merges, even when the suggestion moves onto it and away', () => {
  const row = suggested => [{ id: 'level', ticked: true, suggested }];
  let state = mergeRowState(null, row(2));
  state = readRowState(state, row(2), { ticked: {}, values: { level: '5' }, createAs: {} });
  state = mergeRowState(state, row(5));
  state = readRowState(state, row(5), { ticked: {}, values: { level: '5' }, createAs: {} });           // equals the suggestion now
  state = mergeRowState(state, row(3));
  assert.equal(state.values.level, '5');
});
