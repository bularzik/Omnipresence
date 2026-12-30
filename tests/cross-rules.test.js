import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPairRules, destinationsFor } from '../scripts/cross/pair-rules.js';

const rules = getPairRules('daggerheart', 'dnd5e');

test('levels', () => {
  assert.deepEqual([1, 4, 5, 11, 17, 20].map(l => rules.convertLevel(l, 'dnd5e')), [1, 2, 3, 6, 9, 10]);
  assert.deepEqual([1, 3, 10].map(l => rules.convertLevel(l, 'daggerheart')), [1, 5, 19]);
  assert.equal(rules.convertLevel(0, 'dnd5e'), 1);
  assert.equal(rules.convertLevel(30, 'dnd5e'), 10);
});

test('scores from dnd5e', () => assert.deepEqual(
  rules.convertScores({ str: 8, dex: 14, con: 13, int: 17, wis: 12, cha: 10 }, 'dnd5e'),
  { knowledge: 2, agility: 1, finesse: 1, instinct: 0, presence: 0, strength: -1 }));

test('scores from daggerheart', () => assert.deepEqual(
  rules.convertScores({ knowledge: 2, agility: 1, finesse: 1, instinct: 0, presence: 0, strength: -1 }, 'daggerheart'),
  { int: 15, dex: 14, wis: 13, cha: 12, str: 10, con: 8 }));

test('scores: missing abilities do not throw', () => {
  assert.equal(Object.keys(rules.convertScores({}, 'dnd5e')).length, 6);
  assert.equal(Object.keys(rules.convertScores({}, 'daggerheart')).length, 6);
});

test('suggestions, case-insensitive', () => assert.deepEqual(
  rules.suggestPicks({ className: 'cleric ', origin: 'Tiefling', background: 'Sage' }, 'dnd5e'),
  { className: 'Seraph', origin: 'Infernis', background: 'Loreborne' }));

test('the dnd5e SRD names (subraces, Acolyte) resolve', () => assert.deepEqual(
  rules.suggestPicks({ className: 'Wizard', origin: 'High Elf', background: 'Acolyte' }, 'dnd5e'),
  { className: 'Wizard', origin: 'Elf', background: 'Orderborne' }));

test('daggerheart to dnd5e uses the inverse tables, first entry winning', () => assert.deepEqual(
  rules.suggestPicks({ className: 'Assassin', origin: 'Elf', background: 'Slyborne' }, 'daggerheart'),
  { className: 'Rogue', origin: 'Elf', background: 'Criminal' }));

test('unknown names are null, never guessed', () => assert.deepEqual(
  rules.suggestPicks({ className: 'Blood Hunter', origin: 'Kenku', background: null }, 'dnd5e'),
  { className: null, origin: null, background: null }));

test('world overrides win', () => assert.equal(
  rules.suggestPicks({ className: 'Wizard' }, 'dnd5e', { className: { wizard: 'Sorcerer' } }).className, 'Sorcerer'));

test('registry', () => {
  assert.equal(getPairRules('dnd5e', 'pf2e'), null);
  assert.deepEqual(destinationsFor('dnd5e'), ['daggerheart']);
  assert.deepEqual(destinationsFor('daggerheart'), ['dnd5e']);
  assert.deepEqual(destinationsFor('pf2e'), []);
  assert.equal(getPairRules('dnd5e', 'daggerheart'), rules);
});

test('level ratio: source levels per destination level, in each direction', () => {
  assert.equal(rules.levelRatio('dnd5e'), 2);          // two dnd5e levels are one Daggerheart level
  assert.equal(rules.levelRatio('daggerheart'), 0.5);  // one Daggerheart level is two dnd5e levels
});
