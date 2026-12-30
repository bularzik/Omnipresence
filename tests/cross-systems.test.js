import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractSnapshot, isCrossSupported, getSystem } from '../scripts/cross/systems/index.js';

const dnd5e = getSystem('dnd5e');
const daggerheart = getSystem('daggerheart');

function item(type, name, system = {}, extra = {}) {
  return { _id: `id-${name}`, type, name, img: `${name}.png`, system, ...extra };
}

function dnd5eActor({ classes = [], subclasses = [], race = null, background = null, currency = {}, items = [], abilities, bio } = {}) {
  const ab = abilities ?? { str: 10, dex: 12, con: 14, int: 16, wis: 8, cha: 13 };
  return {
    name: 'Tess', img: 'tess.png', type: 'character',
    system: {
      abilities: Object.fromEntries(Object.entries(ab).map(([k, v]) => [k, { value: v }])),
      attributes: { hp: { value: 5, max: 20 } },
      details: { biography: { value: bio ?? '<p>bio</p>' } },
      currency: { pp: 0, gp: 0, ep: 0, sp: 0, cp: 0, ...currency }
    },
    items: [
      ...classes.map(([name, levels]) => item('class', name, { levels, identifier: name.toLowerCase() })),
      ...subclasses.map(([name, classIdentifier]) => item('subclass', name, { classIdentifier })),
      ...(race ? [item('race', race)] : []),
      ...(background ? [item('background', background)] : []),
      ...items
    ]
  };
}

function dhActor({ level = 1, gold = {}, items = [], experiences = {}, traits } = {}) {
  const t = traits ?? { agility: 1, strength: 0, finesse: 1, instinct: 0, presence: -1, knowledge: 2 };
  return {
    name: 'Tess', img: 'tess.png', type: 'character',
    system: {
      levelData: { level: { current: level, changed: level } },
      traits: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { value: v }])),
      biography: { background: '<p>bg</p>' },
      gold: { coins: 0, handfuls: 0, bags: 0, chests: 0, ...gold },
      experiences,
      resources: { hope: { value: 2 }, stress: { value: 1 } }
    },
    items
  };
}

test('dnd5e: multiclass level is the sum and primary is the larger class', () => {
  const s = extractSnapshot('dnd5e', dnd5eActor({ classes: [['Wizard', 3], ['Fighter', 2]] }));
  assert.equal(s.level, 5);
  assert.equal(s.primary.className, 'Wizard');
});

test('dnd5e: subclass follows the primary class; origin and background', () => {
  const s = extractSnapshot('dnd5e', dnd5eActor({
    classes: [['Wizard', 3], ['Fighter', 2]],
    subclasses: [['Champion', 'fighter'], ['Evoker', 'wizard']],
    race: 'Elf', background: 'Sage'
  }));
  assert.equal(s.primary.subclassName, 'Evoker');
  assert.equal(s.primary.origin, 'Elf');
  assert.equal(s.primary.background, 'Sage');
  assert.equal(s.scores.int, 16);
  assert.equal(s.biography, '<p>bio</p>');
});

test('dnd5e: item kinds, currency, and no momentary state', () => {
  const s = extractSnapshot('dnd5e', dnd5eActor({ currency: { pp: 1, gp: 20, sp: 5 },
    items: [item('weapon', 'Dagger'), item('equipment', 'Plate', { type: { value: 'heavy' } }),
            item('equipment', 'Cloak', { type: { value: 'clothing' } }), item('consumable', 'Potion', { quantity: 3 })] }));
  assert.deepEqual(s.items.map(i => i.kind), ['weapon', 'armor', 'loot', 'consumable']);
  assert.equal(s.items[3].quantity, 3);
  assert.equal(s.items[0].quantity, 1);
  assert.equal(s.currencyGp, 30.5);
  assert.equal(JSON.stringify(s).includes('"hp"'), false);
});

test('dnd5e: quantity 0 stays 0, spells and feats are progression, not items', () => {
  const s = extractSnapshot('dnd5e', dnd5eActor({
    items: [item('loot', 'Rope', { quantity: 0 }), item('spell', 'Fire Bolt'), item('feat', 'Alert'), item('tool', "Thieves' Tools")] }));
  assert.deepEqual(s.items.map(i => [i.name, i.quantity, i.kind]), [['Rope', 0, 'loot'], ["Thieves' Tools", 1, 'loot']]);
  assert.deepEqual(s.progression.map(p => [p.kind, p.name]), [['spell', 'Fire Bolt'], ['feature', 'Alert']]);
});

test('dnd5e: a bare actor yields neutral defaults, never a throw', () => {
  const s = extractSnapshot('dnd5e', { name: 'x', system: {}, items: [] });
  assert.equal(s.level, 0);
  assert.equal(s.primary.className, null);
  assert.equal(s.currencyGp, 0);
  assert.deepEqual(s.items, []);
});

test('daggerheart: level, traits, gold, unquantifiable weapon is quantity 1', () => {
  const s = extractSnapshot('daggerheart', dhActor({ level: 3, gold: { handfuls: 2, bags: 1 },
    items: [{ _id: 'w1', type: 'weapon', name: 'Shortstaff', system: {} }] }));
  assert.equal(s.level, 3);
  assert.equal(s.currencyGp, 1200);
  assert.equal(s.items[0].quantity, 1);
  assert.equal(s.scores.knowledge, 2);
  assert.equal(JSON.stringify(s).includes('hope'), false);
});

test('daggerheart: class, subclass, ancestry, community; multiclass items are skipped', () => {
  const s = extractSnapshot('daggerheart', dhActor({ items: [
    item('class', 'Wizard', {}), item('class', 'Rogue', { isMulticlass: true }),
    item('subclass', 'School of Knowledge', {}), item('subclass', 'Nightwalker', { isMulticlass: true }),
    item('ancestry', 'Elf'), item('community', 'Loreborne')] }));
  assert.deepEqual(s.primary, { className: 'Wizard', subclassName: 'School of Knowledge', origin: 'Elf', background: 'Loreborne' });
});

test('daggerheart: experiences and domain cards are progression; quantity from system', () => {
  const s = extractSnapshot('daggerheart', dhActor({
    experiences: { e1: { name: 'Sailor', value: 2 } },
    items: [item('domainCard', 'Rune Ward'), item('consumable', 'Elixir', { quantity: 4, description: 'd' })] }));
  assert.deepEqual(s.progression.map(p => [p.id, p.kind, p.name]), [['id-Rune Ward', 'domainCard', 'Rune Ward'], ['e1', 'experience', 'Sailor']]);
  assert.equal(s.items[0].quantity, 4);
  assert.equal(s.items[0].description, 'd');
});

test('currency round-trips', () => {
  assert.deepEqual(daggerheart.fromGp(1250), { handfuls: 3, bags: 1, chests: 0 });
  assert.deepEqual(dnd5e.fromGp(199.6), { gp: 200 });
  assert.equal(daggerheart.toGp({ system: { gold: { handfuls: 3, bags: 1 } } }), 1300);
});

test('unsupported system', () => {
  assert.equal(isCrossSupported('pf2e'), false);
  assert.equal(isCrossSupported('dnd5e'), true);
  assert.throws(() => extractSnapshot('pf2e', {}));
});

// Unidentified items must not leak their true identity into the shared pack or the other world.
test('dnd5e: an unidentified item uses its player-facing name and description', () => {
  const s = extractSnapshot('dnd5e', dnd5eActor({ items: [
    item('weapon', 'Vorpal Sword', { identified: false, description: { value: '<p>Severs heads.</p>' }, unidentified: { name: 'Fine Sword', description: '<p>A fine blade.</p>' } })
  ] }));
  assert.equal(s.items[0].name, 'Fine Sword');
  assert.equal(s.items[0].description, '<p>A fine blade.</p>');
  const text = JSON.stringify(s.items.map(({ name, description }) => ({ name, description })));
  assert.equal(text.includes('Vorpal'), false);
  assert.equal(text.includes('Severs'), false);
});

test('dnd5e: an unidentified item with no player-facing text gets a generic name and empty description', () => {
  const s = extractSnapshot('dnd5e', dnd5eActor({ items: [
    item('consumable', 'Potion of Poison', { identified: false, description: { value: 'Deadly.' }, unidentified: { name: '', description: '' } }),
    item('loot', 'Cursed Ring', { identified: false, description: { value: 'Cursed.' } })
  ] }));
  assert.deepEqual(s.items.map(i => [i.name, i.description]), [['Unidentified item', ''], ['Unidentified item', '']]);
});

test('dnd5e: an identified item (or one with no flag) is unchanged', () => {
  const s = extractSnapshot('dnd5e', dnd5eActor({ items: [
    item('weapon', 'Dagger', { identified: true, description: { value: 'A dagger.' }, unidentified: { name: 'Blade' } }),
    item('weapon', 'Club', { description: { value: 'A club.' } })
  ] }));
  assert.deepEqual(s.items.map(i => [i.name, i.description]), [['Dagger', 'A dagger.'], ['Club', 'A club.']]);
});

// --- dnd5e purse keeps its coins (op-00h) ------------------------------------

const purse = (o = {}) => ({ pp: 0, gp: 0, ep: 0, sp: 0, cp: 0, ...o });

test('dnd5e purse: a gain goes to gp only and leaves the other coins alone', () => {
  assert.deepEqual(dnd5e.adjustPurse(purse({ pp: 3, gp: 12, sp: 40 }), 50), purse({ pp: 3, gp: 62, sp: 40 }));
});

test('dnd5e purse: a loss within gp is taken from gp only', () => {
  assert.deepEqual(dnd5e.adjustPurse(purse({ pp: 3, gp: 12, sp: 40 }), -10), purse({ pp: 3, gp: 2, sp: 40 }));
});

test('dnd5e purse: a loss that spills past gp is taken from platinum first, with change in gp', () => {
  // 2 gp + 3 pp, lose 5: gp empties, 3 more gp are owed, one pp (10 gp) is spent, 7 gp change.
  assert.deepEqual(dnd5e.adjustPurse(purse({ pp: 3, gp: 2 }), -5), purse({ pp: 2, gp: 7 }));
});

test('dnd5e purse: the spill continues through electrum, silver and copper in order of value', () => {
  assert.deepEqual(dnd5e.adjustPurse(purse({ gp: 1, ep: 10, sp: 40, cp: 100 }), -3), purse({ ep: 6, sp: 40, cp: 100 }));
  assert.deepEqual(dnd5e.adjustPurse(purse({ sp: 40, cp: 100 }), -3), purse({ sp: 10, cp: 100 }));
  assert.deepEqual(dnd5e.adjustPurse(purse({ cp: 500 }), -3), purse({ cp: 200 }));
});

test('dnd5e purse: a loss larger than the whole purse leaves it empty, never negative', () => {
  assert.deepEqual(dnd5e.adjustPurse(purse({ pp: 1, gp: 2, ep: 1, sp: 5, cp: 5 }), -1000), purse());
});

test('dnd5e purse: no change, fractions and bad input behave', () => {
  assert.deepEqual(dnd5e.adjustPurse(purse({ pp: 1, gp: 2 }), 0), purse({ pp: 1, gp: 2 }));
  assert.deepEqual(dnd5e.adjustPurse(purse({ gp: 5 }), 2.4), purse({ gp: 7 }));
  assert.deepEqual(dnd5e.adjustPurse(undefined, 5), purse({ gp: 5 }));
  assert.deepEqual(dnd5e.adjustPurse(purse({ gp: 5 }), NaN), purse({ gp: 5 }));
});

test('dnd5e purse: the gp value of the purse falls by exactly the loss when it can be met', () => {
  const before = purse({ pp: 3, gp: 2, ep: 4, sp: 7, cp: 9 });
  const after = dnd5e.adjustPurse(before, -25);
  assert.equal(dnd5e.toGp({ system: { currency: before } }) - dnd5e.toGp({ system: { currency: after } }), 25);
});
