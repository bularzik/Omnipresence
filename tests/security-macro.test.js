import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  macroPushDecision, decideScriptMacroInstall, macroCopiesToDelete, sha256Hex,
  macroSkipKey, applyMacroChoices
} from '../scripts/security-logic.js';

// --- Macro rules ------------------------------------------------------------

test('macroPushDecision: missing macro → dangling; not owned by the hotbar user → skip; owned → push', () => {
  assert.equal(macroPushDecision({ exists: false, ownedByUser: false }), 'dangling');
  assert.equal(macroPushDecision({ exists: true, ownedByUser: false }), 'skip');
  assert.equal(macroPushDecision({ exists: true, ownedByUser: true }), 'push');
});

test('decideScriptMacroInstall: players and chat macros always install', () => {
  assert.equal(decideScriptMacroInstall({ isGM: false, type: 'script', localCommand: null, packCommand: 'x', packHash: 'h', approvedHashes: [] }), 'install');
  assert.equal(decideScriptMacroInstall({ isGM: true, type: 'chat', localCommand: null, packCommand: 'x', packHash: 'h', approvedHashes: [] }), 'install');
});

test('decideScriptMacroInstall: GM script macro new locally or changed → confirm', () => {
  assert.equal(decideScriptMacroInstall({ isGM: true, type: 'script', localCommand: null, packCommand: 'x', packHash: 'h', approvedHashes: [] }), 'confirm');
  assert.equal(decideScriptMacroInstall({ isGM: true, type: 'script', localCommand: 'old', packCommand: 'x', packHash: 'h', approvedHashes: [] }), 'confirm');
});

test('decideScriptMacroInstall: unchanged command or previously approved hash → install', () => {
  assert.equal(decideScriptMacroInstall({ isGM: true, type: 'script', localType: 'script', localCommand: 'x', packCommand: 'x', packHash: 'h', approvedHashes: [] }), 'install');
  assert.equal(decideScriptMacroInstall({ isGM: true, type: 'script', localCommand: null, packCommand: 'x', packHash: 'h', approvedHashes: ['h'] }), 'install');
});

test('decideScriptMacroInstall: a local chat macro with the same command still confirms (no silent chat→script)', () => {
  assert.equal(decideScriptMacroInstall({ isGM: true, type: 'script', localType: 'chat', localCommand: 'x', packCommand: 'x', packHash: 'h', approvedHashes: [] }), 'confirm');
  assert.equal(decideScriptMacroInstall({ isGM: true, type: 'script', localType: 'chat', localCommand: 'x', packCommand: 'x', packHash: 'h', approvedHashes: ['h'] }), 'install');
});

test('decideScriptMacroInstall: never-install for this exact command → skip; a changed command is asked again', () => {
  const base = { isGM: true, type: 'script', localCommand: null, packCommand: 'x', packHash: 'h', approvedHashes: [] };
  assert.equal(decideScriptMacroInstall({ ...base, skipKey: macroSkipKey('m1', 'h'), skippedKeys: [macroSkipKey('m1', 'h')] }), 'skip');
  assert.equal(decideScriptMacroInstall({ ...base, skipKey: macroSkipKey('m1', 'h'), skippedKeys: [macroSkipKey('m1', 'old')] }), 'confirm');
  // Another macro with identical code is not skipped with it.
  assert.equal(decideScriptMacroInstall({ ...base, skipKey: macroSkipKey('m2', 'h'), skippedKeys: [macroSkipKey('m1', 'h')] }), 'confirm');
  // Approval wins over a stale skip; no skip list behaves as before.
  assert.equal(decideScriptMacroInstall({ ...base, approvedHashes: ['h'], skipKey: macroSkipKey('m1', 'h'), skippedKeys: [macroSkipKey('m1', 'h')] }), 'install');
  assert.equal(decideScriptMacroInstall(base), 'confirm');
});

test('applyMacroChoices: install approves the hash, never records the skip key, later records nothing', () => {
  const out = applyMacroChoices({
    approvedHashes: ['a'],
    skippedKeys: [],
    choices: [
      { ompId: 'm1', hash: 'h1', choice: 'install' },
      { ompId: 'm2', hash: 'h2', choice: 'never' },
      { ompId: 'm3', hash: 'h3', choice: 'later' }
    ]
  });
  assert.deepEqual(out.approvedHashes, ['a', 'h1']);
  assert.deepEqual(out.skippedKeys, [macroSkipKey('m2', 'h2')]);
});

test("applyMacroChoices: a macro's new decision replaces its older skips; unknown choices count as later", () => {
  const out = applyMacroChoices({
    approvedHashes: [],
    skippedKeys: [macroSkipKey('m1', 'old'), macroSkipKey('m2', 'keep')],
    choices: [
      { ompId: 'm1', hash: 'new', choice: 'never' },
      { ompId: 'm2', hash: 'x', choice: 'bogus' }
    ]
  });
  assert.deepEqual(out.skippedKeys, [macroSkipKey('m2', 'keep'), macroSkipKey('m1', 'new')]);
  assert.deepEqual(out.approvedHashes, []);
  // Installing drops the macro's skips too, and nothing is duplicated.
  const again = applyMacroChoices({
    approvedHashes: ['h'], skippedKeys: [macroSkipKey('m1', 'h')],
    choices: [{ ompId: 'm1', hash: 'h', choice: 'install' }]
  });
  assert.deepEqual(again, { approvedHashes: ['h'], skippedKeys: [] });
});

test("macroCopiesToDelete: only this user's copies from this world, not pushed, not held by a dangling slot", () => {
  const copies = [
    { omniId: 'keep-pushed', ownerName: 'U', originWorld: 'w', slots: [1] },
    { omniId: 'delete-me', ownerName: 'U', originWorld: 'w', slots: [2] },
    { omniId: 'other-world', ownerName: 'U', originWorld: 'x', slots: [3] },
    { omniId: 'untagged', ownerName: 'U', originWorld: undefined, slots: [4] },
    { omniId: 'dangling', ownerName: 'U', originWorld: 'w', slots: [5] },
    { omniId: 'same-name-elsewhere', ownerName: 'V', originWorld: 'w', slots: [6] }
  ];
  assert.deepEqual(
    macroCopiesToDelete(copies, { userName: 'U', worldId: 'w', pushedIds: ['keep-pushed'], danglingSlots: [5] }),
    ['delete-me']
  );
});

test('sha256Hex: FIPS 180-4 test vectors', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
  );
});

test('sha256Hex: multi-block and non-ASCII input are hashed as UTF-8', () => {
  assert.equal(sha256Hex('a'.repeat(1000)), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
  // NFC é (U+00E9) and NFD e + combining acute (U+0065 U+0301) are different UTF-8 bytes.
  // Written as escape sequences so no editor or formatter can normalize them.
  assert.equal(sha256Hex('\u00e9'), '4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c');
  assert.equal(sha256Hex('e\u0301'), 'bf12767b0f2a56b2190075bae8169f656e3ce8d6357d4aff184bc6c7ea48f9f6');
});
