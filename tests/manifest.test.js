import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HIDDEN_PACK_OWNERSHIP } from '../scripts/security-logic.js';

// Pack ownership is read from module.json at server start: the manifest is
// what hides the packs from players in the UI (#3).
const manifest = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8'));

test('module.json: all 9 Omnipresence packs are hidden from players', () => {
  assert.equal(manifest.packs.length, 9);
  for (const p of manifest.packs) assert.deepEqual(p.ownership, { ...HIDDEN_PACK_OWNERSHIP }, p.name);
});

test('module.json: the links pack is system-neutral', () => {
  const p = manifest.packs.find(p => p.name === 'omnipresence-links');
  assert.equal(p.type, 'JournalEntry');
  assert.equal(p.system, undefined);
});
