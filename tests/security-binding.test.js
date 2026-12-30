import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decidePushBinding, buildBindings, resolveDuplicateBindings, boundOmniToLocal, validateFolderRemoval,
  judgePendingRemoveClaim, pullAllowed, mergeDuplicateRecord, pushRefusalRecord, markUpgradeDuplicates,
  duplicateHints, staleBindingRecord, pendingDeleteAllowed, staleBindingIds, bindingDroppedOnDelete, snapshotForUnknownBuild, recoverSnapshotPlan, needsGmRecord
} from '../scripts/security-logic.js';

// --- Login pull rule (cross-world first-push race) --------------------------

test('pullAllowed: once bindings are built, only the bound document may pull', () => {
  const base = { bindingsBuilt: true, docType: 'Actor', docId: 'a1' };
  assert.equal(pullAllowed({ ...base, binding: { type: 'Actor', id: 'a1' } }), true);
  assert.equal(pullAllowed({ ...base, binding: null }), false);
  assert.equal(pullAllowed({ ...base, binding: undefined }), false);
  assert.equal(pullAllowed({ ...base, binding: { type: 'Actor', id: 'a2' } }), false);
  assert.equal(pullAllowed({ ...base, binding: { type: 'JournalEntry', id: 'a1' } }), false);
});

test('pullAllowed: before bindings are built, only a binding to another document refuses', () => {
  const base = { bindingsBuilt: false, docType: 'Actor', docId: 'a1' };
  assert.equal(pullAllowed({ ...base, binding: null }), true);
  assert.equal(pullAllowed({ ...base, binding: { type: 'Actor', id: 'a1' } }), true);
  assert.equal(pullAllowed({ ...base, binding: { type: 'Actor', id: 'a2' } }), false);
});

test('resolveDuplicateBindings: an unbound-but-copy-exists record is never auto-bound and survives while its carrier lives', () => {
  const recorded = { x: [{ type: 'Actor', id: 'a1' }, { type: 'SharedCopy', id: 'x' }] };
  const live = [{ omniId: 'x', type: 'Actor', id: 'a1', enrolled: true }];
  const { bind, remaining } = resolveDuplicateBindings(recorded, live);
  assert.deepEqual(bind, {});
  assert.deepEqual(remaining.x, [{ type: 'Actor', id: 'a1' }, { type: 'SharedCopy', id: 'x' }]);
  assert.deepEqual(resolveDuplicateBindings(recorded, []).remaining, {});
});

test('mergeDuplicateRecord: a later refusal of the same id keeps the SharedCopy marker, so the survivor is never auto-bound', () => {
  const first = mergeDuplicateRecord(undefined, [{ type: 'Actor', id: 'a1' }, { type: 'SharedCopy', id: 'x' }]);
  // A push refusal (authorizePush) for a second carrier of x, without a marker.
  const second = mergeDuplicateRecord(first, [{ type: 'Actor', id: 'a2' }, { type: 'Actor', id: 'a1' }]);
  assert.deepEqual(second, [{ type: 'Actor', id: 'a1' }, { type: 'Actor', id: 'a2' }, { type: 'SharedCopy', id: 'x' }]);
  // The GM removes a2 from sync: a1 is the only enrolled carrier left, still not bound.
  const { bind, remaining } = resolveDuplicateBindings({ x: second }, [
    { omniId: 'x', type: 'Actor', id: 'a1', enrolled: true },
    { omniId: 'x', type: 'Actor', id: 'a2', enrolled: false }
  ]);
  assert.deepEqual(bind, {});
  assert.deepEqual(remaining.x, [{ type: 'Actor', id: 'a1' }, { type: 'SharedCopy', id: 'x' }]);
});

test('pushRefusalRecord: unbound with a shared copy → marked, even with no other carrier; the survivor is never auto-bound', () => {
  const doc = { type: 'Actor', id: 'b1' };
  const others = [{ omniId: 'x', type: 'Actor', id: 'b2', enrolled: true }];
  const record = pushRefusalRecord({ omniId: 'x', bound: false, copyExists: true, doc, others });
  assert.deepEqual(record, [{ type: 'Actor', id: 'b1' }, { type: 'Actor', id: 'b2' }, { type: 'SharedCopy', id: 'x' }]);
  assert.deepEqual(
    pushRefusalRecord({ omniId: 'x', bound: false, copyExists: true, doc, others: [] }),
    [{ type: 'Actor', id: 'b1' }, { type: 'SharedCopy', id: 'x' }]
  );
  // b2 is removed from sync: b1 is the one enrolled carrier left, and stays unbound.
  const { bind, remaining } = resolveDuplicateBindings({ x: record }, [
    { omniId: 'x', type: 'Actor', id: 'b1', enrolled: true },
    { omniId: 'x', type: 'Actor', id: 'b2', enrolled: false }
  ]);
  assert.deepEqual(bind, {});
  assert.deepEqual(remaining.x, [{ type: 'Actor', id: 'b1' }, { type: 'SharedCopy', id: 'x' }]);
});

test('pushRefusalRecord: bound → nothing; unbound, no copy → plain duplicate only with other carriers', () => {
  const doc = { type: 'Actor', id: 'a1' };
  const others = [{ type: 'Actor', id: 'a2' }];
  assert.equal(pushRefusalRecord({ omniId: 'x', bound: true, copyExists: true, doc, others }), null);
  assert.deepEqual(
    pushRefusalRecord({ omniId: 'x', bound: false, copyExists: false, doc, others }),
    [{ type: 'Actor', id: 'a1' }, { type: 'Actor', id: 'a2' }]
  );
  assert.equal(pushRefusalRecord({ omniId: 'x', bound: false, copyExists: false, doc, others: [] }), null);
});

test('resolveDuplicateBindings: a SharedCopy record whose last carrier was removed from sync is dropped, not bound', () => {
  const recorded = { x: [{ type: 'Actor', id: 'a1' }, { type: 'SharedCopy', id: 'x' }] };
  assert.deepEqual(
    resolveDuplicateBindings(recorded, [{ omniId: 'x', type: 'Actor', id: 'a1', enrolled: false }]),
    { bind: {}, remaining: {} }
  );
});

test('resolveDuplicateBindings: a carrier removed from sync is no longer listed while others stay enrolled', () => {
  const out = resolveDuplicateBindings(
    { D: [{ type: 'Actor', id: 'a1' }, { type: 'Actor', id: 'a2' }, { type: 'Actor', id: 'a3' }] },
    [
      { omniId: 'D', type: 'Actor', id: 'a1', enrolled: true },
      { omniId: 'D', type: 'Actor', id: 'a2', enrolled: false },
      { omniId: 'D', type: 'Actor', id: 'a3', enrolled: true }
    ]
  );
  assert.deepEqual(out, { bind: {}, remaining: { D: [{ type: 'Actor', id: 'a1' }, { type: 'Actor', id: 'a3' }] } });
});

// --- Shared-copy bindings ---------------------------------------------------

test('decidePushBinding: bound to this doc → proceed (also after an unenroll/re-enroll)', () => {
  assert.equal(decidePushBinding({ binding: { type: 'Actor', id: 'a1' }, docType: 'Actor', docId: 'a1', copyExists: true }), 'proceed');
});

test('decidePushBinding: unbound and no copy anywhere → bind (new enrollment)', () => {
  assert.equal(decidePushBinding({ binding: undefined, docType: 'Actor', docId: 'a1', copyExists: false }), 'bind');
});

test('decidePushBinding: unbound but a copy exists → refuse (forged or foreign id)', () => {
  assert.equal(decidePushBinding({ binding: null, docType: 'Actor', docId: 'a1', copyExists: true }), 'refuse');
});

test('decidePushBinding: bound to another doc or another type → refuse', () => {
  assert.equal(decidePushBinding({ binding: { type: 'Actor', id: 'a2' }, docType: 'Actor', docId: 'a1', copyExists: true }), 'refuse');
  assert.equal(decidePushBinding({ binding: { type: 'JournalEntry', id: 'a1' }, docType: 'Actor', docId: 'a1', copyExists: true }), 'refuse');
  assert.equal(decidePushBinding({ binding: { type: 'Actor', id: 'a2' }, docType: 'Actor', docId: 'a1', copyExists: false }), 'refuse');
});

test('decidePushBinding: unbound, no copy, but another local carrier → refuse (first-push race)', () => {
  assert.equal(decidePushBinding({ binding: null, docType: 'Actor', docId: 'a1', copyExists: false, otherCarrier: true }), 'refuse');
  assert.equal(decidePushBinding({ binding: null, docType: 'Actor', docId: 'a1', copyExists: false, otherCarrier: false }), 'bind');
});

test('decidePushBinding: a binding wins over otherCarrier', () => {
  assert.equal(decidePushBinding({ binding: { type: 'Actor', id: 'a1' }, docType: 'Actor', docId: 'a1', copyExists: true, otherCarrier: true }), 'proceed');
});

test('judgePendingRemoveClaim: a flag claiming a GM, an unknown user, a non-owner or a legacy string is refused', () => {
  const flag = { rootId: 'r', userId: 'u' };
  assert.equal(judgePendingRemoveClaim({ flag, user: { isGM: true }, isOwner: true }), 'refuse');
  assert.equal(judgePendingRemoveClaim({ flag, user: null, isOwner: true }), 'refuse');
  assert.equal(judgePendingRemoveClaim({ flag, user: { isGM: false }, isOwner: false }), 'refuse');
  assert.equal(judgePendingRemoveClaim({ flag: 'r', user: { isGM: false }, isOwner: true }), 'refuse');
  assert.equal(judgePendingRemoveClaim({ flag, user: { isGM: false }, isOwner: true }), 'accept');
});

test('buildBindings: unique ids bound, duplicates left unbound and reported', () => {
  const { bindings, duplicates } = buildBindings([
    { omniId: 'U', type: 'Actor', id: 'a1' },
    { omniId: 'D', type: 'JournalEntry', id: 'j1' },
    { omniId: 'D', type: 'Actor', id: 'a2' },
    { omniId: 'F', type: 'Folder', id: 'f1' },
    { omniId: null, type: 'Actor', id: 'x' }
  ]);
  assert.deepEqual(bindings, { U: { type: 'Actor', id: 'a1' }, F: { type: 'Folder', id: 'f1' } });
  assert.deepEqual(duplicates, { D: [{ type: 'JournalEntry', id: 'j1' }, { type: 'Actor', id: 'a2' }] });
});

// --- One-time upgrade: nothing shared is bound automatically -----------------

test('markUpgradeDuplicates: an Actor/JournalEntry set with a shared copy is SharedCopy-marked; others unchanged', () => {
  const duplicates = {
    COPY: [{ type: 'Actor', id: 'a1' }, { type: 'Actor', id: 'a2' }],
    NOCOPY: [{ type: 'JournalEntry', id: 'j1' }, { type: 'JournalEntry', id: 'j2' }],
    FOLDER: [{ type: 'Folder', id: 'f1' }, { type: 'JournalEntry', id: 'j3' }]
  };
  const out = markUpgradeDuplicates(duplicates, new Set(['COPY', 'FOLDER']));
  assert.deepEqual(out, {
    COPY: [{ type: 'Actor', id: 'a1' }, { type: 'Actor', id: 'a2' }, { type: 'SharedCopy', id: 'COPY' }],
    NOCOPY: [{ type: 'JournalEntry', id: 'j1' }, { type: 'JournalEntry', id: 'j2' }],
    // Folder carriers keep their existing behaviour.
    FOLDER: [{ type: 'Folder', id: 'f1' }, { type: 'JournalEntry', id: 'j3' }]
  });
});

test('markUpgradeDuplicates: fail closed — an unknown copy set (null) marks every Actor/JournalEntry set', () => {
  const duplicates = {
    A: [{ type: 'Actor', id: 'a1' }, { type: 'Actor', id: 'a2' }],
    F: [{ type: 'Folder', id: 'f1' }, { type: 'JournalEntry', id: 'j1' }]
  };
  assert.deepEqual(markUpgradeDuplicates(duplicates, null), {
    A: [{ type: 'Actor', id: 'a1' }, { type: 'Actor', id: 'a2' }, { type: 'SharedCopy', id: 'A' }],
    F: [{ type: 'Folder', id: 'f1' }, { type: 'JournalEntry', id: 'j1' }]
  });
});

test('markUpgradeDuplicates: a marked set with one enrolled carrier is never bound by resolveDuplicateBindings', () => {
  const marked = markUpgradeDuplicates({ X: [{ type: 'Actor', id: 'orig' }, { type: 'Actor', id: 'copy' }] }, new Set(['X']));
  const out = resolveDuplicateBindings(marked, [
    { omniId: 'X', type: 'Actor', id: 'orig', enrolled: true },
    { omniId: 'X', type: 'Actor', id: 'copy', enrolled: false }
  ]);
  assert.deepEqual(out.bind, {});
  assert.deepEqual(out.remaining.X, [{ type: 'Actor', id: 'orig' }, { type: 'SharedCopy', id: 'X' }]);
});

test('duplicateHints: "duplicated from" names another carrier only; self, outsiders and missing sources give null', () => {
  const carriers = [
    { uuid: 'Actor.orig', name: 'Orig', duplicateSource: null },
    { uuid: 'Actor.copy', name: 'Copy', duplicateSource: 'Actor.orig' },
    { uuid: 'Actor.self', name: 'Self', duplicateSource: 'Actor.self' },
    { uuid: 'Actor.out', name: 'Out', duplicateSource: 'Actor.elsewhere' }
  ];
  assert.deepEqual(duplicateHints(carriers).map(h => h.duplicatedFrom), [null, 'Orig', null, null]);
});

test('staleBindingRecord: bound document lost the id while others carry it → a row (SharedCopy-marked with a copy)', () => {
  const others = [{ type: 'Actor', id: 'b' }];
  assert.deepEqual(staleBindingRecord({ omniId: 'X', boundExists: true, boundCarriesId: false, others, copyExists: true }),
    [{ type: 'Actor', id: 'b' }, { type: 'SharedCopy', id: 'X' }]);
  assert.deepEqual(staleBindingRecord({ omniId: 'X', boundExists: true, boundCarriesId: false, others, copyExists: false }),
    [{ type: 'Actor', id: 'b' }]);
  // Nothing to record: the bound document still carries it, is gone, or nobody else carries it.
  assert.equal(staleBindingRecord({ omniId: 'X', boundExists: true, boundCarriesId: true, others, copyExists: true }), null);
  assert.equal(staleBindingRecord({ omniId: 'X', boundExists: true, boundCarriesId: false, others: [], copyExists: true }), null);
  assert.equal(staleBindingRecord({ omniId: 'X', boundExists: true, boundCarriesId: false, others: [], copyExists: true }), null);
});

test('staleBindingRecord: a binding whose document is gone while others carry the id is listed, always SharedCopy-marked so it is never bound automatically', () => {
  const others = [{ type: 'Actor', id: 'b' }];
  for (const copyExists of [true, false]) {
    assert.deepEqual(staleBindingRecord({ omniId: 'X', boundExists: false, boundCarriesId: false, others, copyExists }),
      [{ type: 'Actor', id: 'b' }, { type: 'SharedCopy', id: 'X' }]);
  }
  assert.equal(staleBindingRecord({ omniId: 'X', boundExists: false, boundCarriesId: false, others: [], copyExists: true }), null);
});

test('pendingDeleteAllowed: refused while the id\'s bound local document still exists', () => {
  // A player deleted an unbound copy (e.g. a Duplicate made with no GM online): the origin lives on.
  assert.equal(pendingDeleteAllowed({ binding: { type: 'JournalEntry', id: 'orig' }, boundDocExists: true }), false);
  // The bound journal itself was deleted: the delete goes ahead.
  assert.equal(pendingDeleteAllowed({ binding: { type: 'JournalEntry', id: 'orig' }, boundDocExists: false }), true);
  // Unbound id: the existing copy/tree/owner checks decide.
  assert.equal(pendingDeleteAllowed({ binding: null, boundDocExists: false }), true);
});

test('resolveDuplicateBindings: one enrolled carrier left → bound; none left → dropped; several → kept', () => {
  const duplicates = {
    ONE: [{ type: 'Actor', id: 'a1' }, { type: 'Actor', id: 'a2' }],
    GONE: [{ type: 'Actor', id: 'g1' }, { type: 'Actor', id: 'g2' }],
    STILL: [{ type: 'Actor', id: 's1' }, { type: 'Actor', id: 's2' }]
  };
  const carriers = [
    { omniId: 'ONE', type: 'Actor', id: 'a1', enrolled: true },
    { omniId: 'ONE', type: 'Actor', id: 'a2', enrolled: false },
    { omniId: 'STILL', type: 'Actor', id: 's1', enrolled: true },
    { omniId: 'STILL', type: 'Actor', id: 's2', enrolled: true },
    { omniId: 'OTHER', type: 'Actor', id: 'o1', enrolled: true }
  ];
  assert.deepEqual(resolveDuplicateBindings(duplicates, carriers), {
    bind: { ONE: { type: 'Actor', id: 'a1' } },
    remaining: { STILL: [{ type: 'Actor', id: 's1' }, { type: 'Actor', id: 's2' }] }
  });
});

test('resolveDuplicateBindings: all carriers unenrolled → kept, not bound', () => {
  const out = resolveDuplicateBindings(
    { D: [{ type: 'Actor', id: 'a1' }, { type: 'Actor', id: 'a2' }] },
    [{ omniId: 'D', type: 'Actor', id: 'a1', enrolled: false }]
  );
  assert.deepEqual(out, { bind: {}, remaining: { D: [{ type: 'Actor', id: 'a1' }] } });
});

test('boundOmniToLocal: only bound documents map; forged carriers never do', () => {
  const map = boundOmniToLocal(
    [
      { omniId: 'V', type: 'Actor', id: 'victim' },
      { omniId: 'V', type: 'Actor', id: 'forger' },
      { omniId: 'N', type: 'JournalEntry', id: 'unbound' }
    ],
    { V: { type: 'Actor', id: 'victim' } }
  );
  assert.deepEqual([...map], [['V', 'victim']]);
});

test('validateFolderRemoval: owner of the copy or the root may remove; strangers may not', () => {
  const base = { copyExists: true, copyInTree: true, bound: true, copyOwnerName: 'User 1', rootOwnerName: 'User 2', actingIsGM: false };
  assert.equal(validateFolderRemoval({ ...base, actingUserName: 'User 1' }), true);
  assert.equal(validateFolderRemoval({ ...base, actingUserName: 'User 2' }), true);
  assert.equal(validateFolderRemoval({ ...base, actingUserName: 'User 3' }), false);
  assert.equal(validateFolderRemoval({ ...base, actingUserName: null }), false);
});

test('validateFolderRemoval: a GM is exempt from the ownerName rule but not from tree and binding', () => {
  const base = { copyExists: true, copyInTree: true, bound: true, copyOwnerName: null, rootOwnerName: null, actingUserName: 'Gamemaster', actingIsGM: true };
  assert.equal(validateFolderRemoval(base), true);
  assert.equal(validateFolderRemoval({ ...base, bound: false }), false);
  assert.equal(validateFolderRemoval({ ...base, copyInTree: false }), false);
});

test('validateFolderRemoval: a missing copy is a silent no-op success, but never for an unbound journal', () => {
  const gone = { copyExists: false, copyInTree: false, copyOwnerName: null, rootOwnerName: 'User 2', actingUserName: 'User 3', actingIsGM: false };
  assert.equal(validateFolderRemoval({ ...gone, bound: true }), true);
  assert.equal(validateFolderRemoval({ ...gone, bound: false }), false);
});

// ---------------------------------------------------------------------------
// Ids referenced by a cross-system pair record are never auto-bound.

import { adoptAllowed as adoptAllowedX } from '../scripts/security-logic.js';

test('decidePushBinding: a forbidden id is refused where a new enrollment would have been bound', () => {
  const base = { binding: null, docType: 'Actor', docId: 'a1', copyExists: false, otherCarrier: false };
  assert.equal(decidePushBinding(base), 'bind');                                   // unreferenced: unchanged
  assert.equal(decidePushBinding({ ...base, forbidden: false }), 'bind');
  assert.equal(decidePushBinding({ ...base, forbidden: true }), 'refuse');         // referenced + auto-bind
  // an existing binding is decided as before, forbidden or not
  assert.equal(decidePushBinding({ ...base, binding: { type: 'Actor', id: 'a1' }, forbidden: true }), 'proceed');
  assert.equal(decidePushBinding({ ...base, binding: { type: 'Actor', id: 'zz' }, forbidden: true }), 'refuse');
});

test('adoptAllowed: a forbidden id is never adopted when no shared copy exists', () => {
  const noCopy = {
    binding: null, boundDocCarriesId: false,
    copy: { exists: false, ownerName: null, mergedInto: null },
    docOwner: { name: 'Alice', isGM: false }, selected: true, enrolled: true, otherCarrier: false
  };
  assert.equal(adoptAllowedX({ ...noCopy, forbidden: false }), false);
  assert.equal(adoptAllowedX({ ...noCopy, forbidden: true }), false);
});

test('adoptAllowed: a pair-referenced id whose shared copy exists is adopted exactly like an unreferenced one', () => {
  const ok = {
    binding: null, boundDocCarriesId: false,
    copy: { exists: true, ownerName: 'Alice', mergedInto: null },
    docOwner: { name: 'Alice', isGM: false }, selected: true, enrolled: true, otherCarrier: false
  };
  assert.equal(adoptAllowedX(ok), true);
  assert.equal(adoptAllowedX({ ...ok, forbidden: true }), true);                     // player-imported linked character
  // every pre-existing rule still applies to it
  assert.equal(adoptAllowedX({ ...ok, forbidden: true, otherCarrier: true }), false);
  assert.equal(adoptAllowedX({ ...ok, forbidden: true, docOwner: { name: 'Mallory', isGM: false } }), false);
  assert.equal(adoptAllowedX({ ...ok, forbidden: true, binding: { type: 'Actor', id: 'x' }, boundDocCarriesId: true }), false);
});

test('decidePushBinding: a referenced id with a shared copy is decided as an unreferenced one', () => {
  const base = { binding: null, docType: 'Actor', docId: 'a1', copyExists: true, otherCarrier: false };
  assert.equal(decidePushBinding({ ...base, forbidden: true }), decidePushBinding(base));
  assert.equal(decidePushBinding({ ...base, forbidden: true }), 'refuse');           // unbound + copy: adopt decides
});

test('buildBindings: a forbidden id carried once is listed, never bound, with or without a shared copy', () => {
  const carriers = [{ omniId: 'ref', type: 'Actor', id: 'a1' }, { omniId: 'ref2', type: 'Actor', id: 'a3' }, { omniId: 'free', type: 'Actor', id: 'a2' }];
  const out = buildBindings(carriers, id => id.startsWith('ref'));
  assert.deepEqual(Object.keys(out.bindings), ['free']);
  assert.deepEqual(out.duplicates, { ref: [{ type: 'Actor', id: 'a1' }], ref2: [{ type: 'Actor', id: 'a3' }] });
  // with a shared copy of 'ref' the upgrade marking adds the SharedCopy marker
  const marked = markUpgradeDuplicates(out.duplicates, new Set(['ref']));
  assert.deepEqual(marked.ref, [{ type: 'Actor', id: 'a1' }, { type: 'SharedCopy', id: 'ref' }]);
  assert.deepEqual(marked.ref2, [{ type: 'Actor', id: 'a3' }]);
});

test('resolveDuplicateBindings: a forbidden id is never bound by uniqueness; a shared copy adds the SharedCopy marker', () => {
  const dups = { ref: [{ type: 'Actor', id: 'a1' }], ref2: [{ type: 'Actor', id: 'a3' }], free: [{ type: 'Actor', id: 'a2' }] };
  const carriers = [
    { omniId: 'ref', type: 'Actor', id: 'a1', enrolled: true }, { omniId: 'ref2', type: 'Actor', id: 'a3', enrolled: true },
    { omniId: 'free', type: 'Actor', id: 'a2', enrolled: true }
  ];
  const out = resolveDuplicateBindings(dups, carriers, id => id.startsWith('ref'), id => id === 'ref');
  assert.deepEqual(Object.keys(out.bind), ['free']);
  assert.deepEqual(out.remaining.ref, [{ type: 'Actor', id: 'a1' }, { type: 'SharedCopy', id: 'ref' }]);
  assert.deepEqual(out.remaining.ref2, [{ type: 'Actor', id: 'a3' }]);
});

test('buildBindings: a forbidden id carried once is not bound, it is listed for the GM; others are unchanged', () => {
  const carriers = [{ omniId: 'ref', type: 'Actor', id: 'a1' }, { omniId: 'free', type: 'Actor', id: 'a2' }];
  const plain = buildBindings(carriers);
  assert.deepEqual(Object.keys(plain.bindings).sort(), ['free', 'ref']);
  const guarded = buildBindings(carriers, id => id === 'ref');
  assert.deepEqual(Object.keys(guarded.bindings), ['free']);
  assert.deepEqual(guarded.duplicates, { ref: [{ type: 'Actor', id: 'a1' }] });
});

test('resolveDuplicateBindings: a forbidden id is never bound automatically, even with one enrolled carrier', () => {
  const dups = { ref: [{ type: 'Actor', id: 'a1' }], free: [{ type: 'Actor', id: 'a2' }] };
  const carriers = [{ omniId: 'ref', type: 'Actor', id: 'a1', enrolled: true }, { omniId: 'free', type: 'Actor', id: 'a2', enrolled: true }];
  assert.deepEqual(Object.keys(resolveDuplicateBindings(dups, carriers).bind).sort(), ['free', 'ref']);
  const out = resolveDuplicateBindings(dups, carriers, id => id === 'ref');
  assert.deepEqual(Object.keys(out.bind), ['free']);
  assert.deepEqual(out.remaining.ref, [{ type: 'Actor', id: 'a1' }]);
});

test('pushRefusalRecord: a referenced id with a shared copy is recorded exactly as an unreferenced one', () => {
  const input = { omniId: 'ref', bound: false, copyExists: true, doc: { type: 'Actor', id: 'a1' }, others: [] };
  assert.deepEqual(pushRefusalRecord({ ...input, forbidden: true }), pushRefusalRecord(input));
});

test('pushRefusalRecord: a forbidden refusal is listed for the GM even with no shared copy and no other carrier', () => {
  const input = { omniId: 'ref', bound: false, copyExists: false, doc: { type: 'Actor', id: 'a1' }, others: [] };
  assert.equal(pushRefusalRecord(input), null);                                     // unchanged
  assert.deepEqual(pushRefusalRecord({ ...input, forbidden: true }), [{ type: 'Actor', id: 'a1' }]);
});

// --- Binding garbage collection (op-5li) -------------------------------------

test('staleBindingIds: a binding whose document is gone is listed, a present one is kept', () => {
  const bindings = { gone: { type: 'Actor', id: 'a1' }, here: { type: 'Actor', id: 'a2' }, jgone: { type: 'JournalEntry', id: 'j1' }, fgone: { type: 'Folder', id: 'f1' } };
  const exists = (type, id) => id === 'a2';
  assert.deepEqual(staleBindingIds(bindings, exists).sort(), ['fgone', 'gone', 'jgone']);
});

test('staleBindingIds: a binding of an unknown type is never listed (it cannot be checked)', () => {
  const bindings = { odd: { type: 'Scene', id: 's1' }, malformed: null, noId: { type: 'Actor' } };
  assert.deepEqual(staleBindingIds(bindings, () => false), []);
});

test('staleBindingIds: empty and undefined input list nothing', () => {
  assert.deepEqual(staleBindingIds({}, () => false), []);
  assert.deepEqual(staleBindingIds(undefined, () => false), []);
  assert.deepEqual(staleBindingIds(null, undefined), []);
});

test('staleBindingIds: ids the keep predicate names (pair-referenced) are never listed', () => {
  const bindings = { ref: { type: 'Actor', id: 'a1' }, plain: { type: 'Actor', id: 'a2' } };
  assert.deepEqual(staleBindingIds(bindings, () => false, id => id === 'ref'), ['plain']);
});

test('staleBindingIds: a throwing predicate keeps the binding', () => {
  const bindings = { x: { type: 'Actor', id: 'a1' } };
  assert.deepEqual(staleBindingIds(bindings, () => { throw new Error('boom'); }), []);
});

test('bindingDroppedOnDelete: only a binding that names exactly the deleted document, and not a kept id', () => {
  const b = { type: 'Actor', id: 'a1' };
  assert.equal(bindingDroppedOnDelete({ binding: b, docType: 'Actor', docId: 'a1' }), true);
  assert.equal(bindingDroppedOnDelete({ binding: b, docType: 'Actor', docId: 'a2' }), false);      // bound to another document
  assert.equal(bindingDroppedOnDelete({ binding: b, docType: 'JournalEntry', docId: 'a1' }), false);
  assert.equal(bindingDroppedOnDelete({ binding: null, docType: 'Actor', docId: 'a1' }), false);
  assert.equal(bindingDroppedOnDelete({ binding: b, docType: 'Actor', docId: 'a1', keep: true }), false); // pair-referenced
  assert.equal(bindingDroppedOnDelete({ binding: { type: 'Scene', id: 'a1' }, docType: 'Scene', docId: 'a1' }), false);
});

// --- First bindings build while the link index is unavailable (op-eh9) ------

test('snapshotForUnknownBuild: exactly the unique carriers that would have been bound', () => {
  const carriers = [
    { omniId: 'a', type: 'Actor', id: 'a1', enrolled: true },
    { omniId: 'dup', type: 'Actor', id: 'd1' }, { omniId: 'dup', type: 'JournalEntry', id: 'd2' },   // duplicates: the existing listing
    { omniId: 'j', type: 'JournalEntry', id: 'j1' },
    { omniId: 'f', type: 'Folder', id: 'f1' },
    { omniId: null, type: 'Actor', id: 'x' }
  ];
  assert.deepEqual(snapshotForUnknownBuild(carriers), [
    { omniId: 'a', type: 'Actor', id: 'a1' }, { omniId: 'j', type: 'JournalEntry', id: 'j1' }, { omniId: 'f', type: 'Folder', id: 'f1' }
  ]);
  assert.deepEqual(snapshotForUnknownBuild([]), []);
  assert.deepEqual(snapshotForUnknownBuild(undefined), []);
});

const recoverCtx = (over = {}) => ({
  snapshot: [{ omniId: 'a', type: 'Actor', id: 'a1' }],
  carriers: [{ omniId: 'a', type: 'Actor', id: 'a1' }],
  bindings: {},
  exists: () => true,
  carriesId: () => true,
  isReferenced: () => false,
  ...over
});

test('recoverSnapshotPlan: an entry whose document still exists, still carries the id and is its only carrier is bound', () => {
  assert.deepEqual(recoverSnapshotPlan(recoverCtx()), { bind: { a: { type: 'Actor', id: 'a1' } }, mark: [], release: [] });
});

test('recoverSnapshotPlan: an entry dropped while its id is still unbound needs a GM decision (marked); one already bound is just released', () => {
  const out = ctx => { const r = recoverSnapshotPlan(recoverCtx(ctx)); return r; };
  const marked = { bind: {}, mark: ['a'], release: [] };
  assert.deepEqual(out({ exists: () => false }), marked);                       // the document is gone
  assert.deepEqual(out({ carriesId: () => false }), marked);                    // it no longer carries the id
  assert.deepEqual(out({ carriers: [{ omniId: 'a', type: 'Actor', id: 'a1' }, { omniId: 'a', type: 'Actor', id: 'late' }] }), marked); // a second document started carrying it
  assert.deepEqual(out({ carriers: [{ omniId: 'a', type: 'Actor', id: 'other' }] }), marked);   // replaced by a different document
  assert.deepEqual(out({ isReferenced: id => id === 'a' }), marked);            // pair-referenced
  // Something is bound to the id meanwhile (the GM used "Keep this one"): nothing to decide, no marker.
  const released = { bind: {}, mark: [], release: ['a'] };
  assert.deepEqual(out({ bindings: { a: { type: 'Actor', id: 'other' } } }), released);
  assert.deepEqual(out({ bindings: { a: { type: 'Actor', id: 'a1' } } }), released);
});

test('needsGmRecord: the carriers plus a NeedsGM marker, or nothing when no document carries the id', () => {
  const carriers = [{ omniId: 'a', type: 'Actor', id: 'x' }, { omniId: 'a', type: 'JournalEntry', id: 'j' }, { omniId: 'b', type: 'Actor', id: 'y' }];
  assert.deepEqual(needsGmRecord('a', carriers), [{ type: 'Actor', id: 'x' }, { type: 'JournalEntry', id: 'j' }, { type: 'NeedsGM', id: 'a' }]);
  assert.equal(needsGmRecord('zz', carriers), null);
  assert.equal(needsGmRecord('a', undefined), null);
});

test('resolveDuplicateBindings: a NeedsGM id is never bound, with one carrier or several', () => {
  const dups = { one: [{ type: 'Actor', id: 'a1' }, { type: 'NeedsGM', id: 'one' }], many: [{ type: 'Actor', id: 'b1' }, { type: 'Actor', id: 'b2' }, { type: 'NeedsGM', id: 'many' }] };
  const carriers = [
    { omniId: 'one', type: 'Actor', id: 'a1', enrolled: true },
    { omniId: 'many', type: 'Actor', id: 'b1', enrolled: true }, { omniId: 'many', type: 'Actor', id: 'b2', enrolled: true }
  ];
  const out = resolveDuplicateBindings(dups, carriers);
  assert.deepEqual(out.bind, {});
  assert.deepEqual(out.remaining.one, [{ type: 'Actor', id: 'a1' }, { type: 'NeedsGM', id: 'one' }]);
  assert.equal(out.remaining.many.at(-1).type, 'NeedsGM');
  // No enrolled carrier left: the row goes away, as for SharedCopy.
  const gone = resolveDuplicateBindings(dups, carriers.map(c => ({ ...c, enrolled: false })));
  assert.deepEqual(gone.remaining, {});
});

test('mergeDuplicateRecord keeps both markers after the documents', () => {
  const out = mergeDuplicateRecord([{ type: 'NeedsGM', id: 'x' }, { type: 'Actor', id: 'a' }], [{ type: 'SharedCopy', id: 'x' }, { type: 'Actor', id: 'b' }]);
  assert.deepEqual(out.map(d => d.type), ['Actor', 'Actor', 'NeedsGM', 'SharedCopy']);
});

test('resolveDuplicateBindings (recovery login): an id with a shared copy, or an unknown scan, is not bound by uniqueness', () => {
  const dups = { u: [{ type: 'Actor', id: 'a1' }] };
  const carriers = [{ omniId: 'u', type: 'Actor', id: 'a1', enrolled: true }];
  const strict = (hasCopy) => resolveDuplicateBindings(dups, carriers, () => false, hasCopy, { guardCopy: true });
  assert.deepEqual(strict(() => false).bind, { u: { type: 'Actor', id: 'a1' } });          // no shared copy: the normal rule
  const withCopy = strict(() => true);
  assert.deepEqual(withCopy.bind, {});
  assert.deepEqual(withCopy.remaining.u, [{ type: 'Actor', id: 'a1' }, { type: 'SharedCopy', id: 'u' }]);
  // An ordinary login is unchanged.
  assert.deepEqual(resolveDuplicateBindings(dups, carriers, () => false, () => true).bind, { u: { type: 'Actor', id: 'a1' } });
});

test('recoverSnapshotPlan: a document that was not in the snapshot is never bound; malformed entries are dropped', () => {
  const ctx = recoverCtx({
    snapshot: [{ omniId: 'a', type: 'Actor', id: 'a1' }, null, { omniId: 'z', type: 'Scene', id: 's' }, { type: 'Actor', id: 'q' }],
    carriers: [{ omniId: 'a', type: 'Actor', id: 'a1' }, { omniId: 'late', type: 'Actor', id: 'l1' }]
  });
  const out = recoverSnapshotPlan(ctx);
  assert.deepEqual(Object.keys(out.bind), ['a']);
  assert.equal('late' in out.bind, false);
  assert.deepEqual(recoverSnapshotPlan({ ...recoverCtx(), snapshot: [] }), { bind: {}, mark: [], release: [] });
  assert.deepEqual(recoverSnapshotPlan({ ...recoverCtx(), snapshot: undefined }), { bind: {}, mark: [], release: [] });
});
