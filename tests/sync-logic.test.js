import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideSyncAction, stripWorldLocalFields, stripMacroLocalFields, withLocalStats, diffEmbedded, resolveOwningActor, resolveOwningJournal, requiredModulesForJournal, worldLocalMediaPaths, deriveConflictState, isEnrolledFrom, UUID_PATTERN, canonicalizeLinks, localizeLinks, capturePinPayload, localizePins, decideOnboarding, isSelected, filterCandidates, findSyncedRootId, collectFolderTree, diffFolderTree, classifyMembership, resolveTombstoneAction, forgetFolderSelection, upgradeFolderSelection, sharedFolderRows, isGateUser, portableFolderFlags, mergeFolderFlags, resolveFolderFlags, shouldImportFor, findUnsyncedLookalike, mergeForeignFlags, keepLocalLinkFlags, resolveMerge, isValidMergeRequest, isPickerResult, splitFolderFlagsForImport, runChained, deferredFoldersInTree } from '../scripts/sync-logic.js';

const T0 = '2026-06-14T10:00:00.000Z';
const T1 = '2026-06-14T11:00:00.000Z';
const T2 = '2026-06-14T12:00:00.000Z';

test('decideSyncAction: nothing changed → none', () => {
  assert.equal(
    decideSyncAction({ localSyncedAt: T0, compSyncedAt: T0, localModifiedAt: T0 }),
    'none'
  );
});

test('decideSyncAction: local edited since last sync → push', () => {
  assert.equal(
    decideSyncAction({ localSyncedAt: T0, compSyncedAt: T0, localModifiedAt: T1 }),
    'push'
  );
});

test('decideSyncAction: compendium newer, no local change → pull', () => {
  assert.equal(
    decideSyncAction({ localSyncedAt: T0, compSyncedAt: T2, localModifiedAt: T0 }),
    'pull'
  );
});

test('decideSyncAction: both sides changed → conflict', () => {
  assert.equal(
    decideSyncAction({ localSyncedAt: T0, compSyncedAt: T2, localModifiedAt: T1 }),
    'conflict'
  );
});

test('decideSyncAction: missing localModifiedAt falls back to localSyncedAt → none', () => {
  assert.equal(
    decideSyncAction({ localSyncedAt: T0, compSyncedAt: T0, localModifiedAt: undefined }),
    'none'
  );
});

test('stripWorldLocalFields removes _id, ownership, folder, and _stats', () => {
  const input = {
    _id: 'abc',
    name: 'Hero',
    ownership: { default: 0, user1: 3 },
    folder: 'folder123',
    // Provenance (duplicateSource, createdTime) is world-local: carried into
    // another world by a pull it could make a victim look like a copy.
    _stats: { createdTime: 1, duplicateSource: 'Actor.other', compendiumSource: null },
    flags: { omnipresence: { id: 'k' } }
  };
  const out = stripWorldLocalFields(input);
  assert.deepEqual(out, { name: 'Hero', flags: { omnipresence: { id: 'k' } } });
});

test('stripWorldLocalFields does not mutate its input', () => {
  const input = { _id: 'abc', ownership: { user1: 3 }, folder: 'f1', name: 'Hero', _stats: { createdTime: 1 } };
  stripWorldLocalFields(input);
  assert.equal(input._id, 'abc');
  assert.deepEqual(input._stats, { createdTime: 1 });
  assert.deepEqual(input.ownership, { user1: 3 });
  assert.equal(input.folder, 'f1');
});

test('stripMacroLocalFields removes _id, ownership, folder, author, and _stats', () => {
  const input = {
    _id: 'abc',
    name: 'Roll',
    author: 'user1',
    _stats: { createdTime: 1, duplicateSource: 'Macro.other' },
    ownership: { default: 0, user1: 3 },
    folder: 'folder123',
    command: '/roll 1d20',
    flags: { omnipresence: { id: 'k' } }
  };
  const out = stripMacroLocalFields(input);
  assert.deepEqual(out, { name: 'Roll', command: '/roll 1d20', flags: { omnipresence: { id: 'k' } } });
});

test('withLocalStats: a pull carries the local document\'s own _stats (recursive:false would otherwise replace it)', () => {
  const pulled = { name: 'Hero', _stats: { createdTime: 9, duplicateSource: 'Actor.forged' } };
  const local = { _id: 'x', name: 'Old', _stats: { createdTime: 1, duplicateSource: null } };
  const out = withLocalStats(pulled, local);
  assert.deepEqual(out, { name: 'Hero', _stats: { createdTime: 1, duplicateSource: null } });
  // A copy, not a reference, and neither input is mutated.
  out._stats.createdTime = 5;
  assert.equal(local._stats.createdTime, 1);
  assert.deepEqual(pulled._stats, { createdTime: 9, duplicateSource: 'Actor.forged' });
  // No local _stats → the key is simply absent.
  assert.deepEqual(withLocalStats({ name: 'Hero' }, { _id: 'x' }), { name: 'Hero' });
});

test('stripMacroLocalFields does not mutate its input', () => {
  const input = { _id: 'abc', ownership: { user1: 3 }, folder: 'f1', author: 'user1', name: 'Roll' };
  stripMacroLocalFields(input);
  assert.equal(input._id, 'abc');
  assert.deepEqual(input.ownership, { user1: 3 });
  assert.equal(input.folder, 'f1');
  assert.equal(input.author, 'user1');
});

test('diffEmbedded: snapshot-only doc → toCreate', () => {
  const out = diffEmbedded([], [{ _id: 'a', name: 'Sword' }]);
  assert.deepEqual(out.toCreate, [{ _id: 'a', name: 'Sword' }]);
  assert.deepEqual(out.toUpdate, []);
  assert.deepEqual(out.toDelete, []);
});

test('diffEmbedded: local-only doc → toDelete', () => {
  const out = diffEmbedded([{ _id: 'a', name: 'Sword' }], []);
  assert.deepEqual(out.toDelete, ['a']);
  assert.deepEqual(out.toCreate, []);
  assert.deepEqual(out.toUpdate, []);
});

test('diffEmbedded: matched id, changed data → toUpdate (full snapshot obj)', () => {
  const out = diffEmbedded(
    [{ _id: 'a', name: 'Sword', system: { quantity: 1 } }],
    [{ _id: 'a', name: 'Sword', system: { quantity: 2 } }]
  );
  assert.deepEqual(out.toUpdate, [{ _id: 'a', name: 'Sword', system: { quantity: 2 } }]);
  assert.deepEqual(out.toCreate, []);
  assert.deepEqual(out.toDelete, []);
});

test('diffEmbedded: matched id, identical data → no-op', () => {
  const doc = { _id: 'a', name: 'Sword', system: { quantity: 1 } };
  const out = diffEmbedded([structuredClone(doc)], [structuredClone(doc)]);
  assert.deepEqual(out, { toCreate: [], toUpdate: [], toDelete: [] });
});

test('diffEmbedded: mixed create + update + delete', () => {
  const local = [
    { _id: 'keep', name: 'A', v: 1 },
    { _id: 'gone', name: 'B', v: 1 }
  ];
  const snap = [
    { _id: 'keep', name: 'A', v: 2 },
    { _id: 'new', name: 'C', v: 1 }
  ];
  const out = diffEmbedded(local, snap);
  assert.deepEqual(out.toDelete, ['gone']);
  assert.deepEqual(out.toCreate, [{ _id: 'new', name: 'C', v: 1 }]);
  assert.deepEqual(out.toUpdate, [{ _id: 'keep', name: 'A', v: 2 }]);
});

test('diffEmbedded: empty inputs → empty result', () => {
  assert.deepEqual(diffEmbedded([], []), { toCreate: [], toUpdate: [], toDelete: [] });
});

test('diffEmbedded: array-valued field equal → no-op', () => {
  const doc = { _id: 'a', system: { tags: ['fire', 'cold'] } };
  const out = diffEmbedded([structuredClone(doc)], [structuredClone(doc)]);
  assert.deepEqual(out, { toCreate: [], toUpdate: [], toDelete: [] });
});

test('diffEmbedded: array-valued field changed → toUpdate', () => {
  const out = diffEmbedded(
    [{ _id: 'a', system: { tags: ['fire'] } }],
    [{ _id: 'a', system: { tags: ['fire', 'cold'] } }]
  );
  assert.deepEqual(out.toUpdate, [{ _id: 'a', system: { tags: ['fire', 'cold'] } }]);
});

test('resolveOwningActor: item directly on actor', () => {
  const actor = { documentName: 'Actor', parent: null };
  const item = { documentName: 'Item', parent: actor };
  assert.equal(resolveOwningActor(item), actor);
});

test('resolveOwningActor: effect on actor', () => {
  const actor = { documentName: 'Actor', parent: null };
  const effect = { documentName: 'ActiveEffect', parent: actor };
  assert.equal(resolveOwningActor(effect), actor);
});

test('resolveOwningActor: effect nested on item nested on actor', () => {
  const actor = { documentName: 'Actor', parent: null };
  const item = { documentName: 'Item', parent: actor };
  const effect = { documentName: 'ActiveEffect', parent: item };
  assert.equal(resolveOwningActor(effect), actor);
});

test('resolveOwningActor: no actor ancestor → null', () => {
  const item = { documentName: 'Item', parent: { documentName: 'Item', parent: null } };
  assert.equal(resolveOwningActor(item), null);
});

test('resolveOwningActor: doc with no parent → null', () => {
  assert.equal(resolveOwningActor({ documentName: 'Item', parent: null }), null);
});

test('deriveConflictState: comp available, both sides changed → true', () => {
  assert.equal(
    deriveConflictState({ localSyncedAt: T0, compSyncedAt: T2, localModifiedAt: T1, compAvailable: true }),
    true
  );
});

test('deriveConflictState: comp available, only local changed → false', () => {
  assert.equal(
    deriveConflictState({ localSyncedAt: T0, compSyncedAt: T0, localModifiedAt: T1, compAvailable: true }),
    false
  );
});

test('deriveConflictState: comp available, only comp newer → false', () => {
  assert.equal(
    deriveConflictState({ localSyncedAt: T0, compSyncedAt: T2, localModifiedAt: T0, compAvailable: true }),
    false
  );
});

test('deriveConflictState: comp available, nothing changed → false', () => {
  assert.equal(
    deriveConflictState({ localSyncedAt: T0, compSyncedAt: T0, localModifiedAt: T0, compAvailable: true }),
    false
  );
});

test('deriveConflictState: comp unavailable, local edited since sync → true (fallback)', () => {
  assert.equal(
    deriveConflictState({ localSyncedAt: T0, compSyncedAt: null, localModifiedAt: T1, compAvailable: false }),
    true
  );
});

test('deriveConflictState: comp unavailable, no local change → false (fallback)', () => {
  assert.equal(
    deriveConflictState({ localSyncedAt: T0, compSyncedAt: null, localModifiedAt: T0, compAvailable: false }),
    false
  );
});

test('deriveConflictState: comp unavailable, missing localModifiedAt falls back to syncedAt → false', () => {
  assert.equal(
    deriveConflictState({ localSyncedAt: T0, compSyncedAt: null, localModifiedAt: undefined, compAvailable: false }),
    false
  );
});

test('deriveConflictState: comp available, never synced locally (null localSyncedAt) + local edit → conflict iff comp also newer', () => {
  // localSyncedAt null → baseline epoch 0; comp has a real syncedAt (newer than 0)
  // and local was modified → both sides newer than baseline → conflict → true.
  assert.equal(
    deriveConflictState({ localSyncedAt: null, compSyncedAt: T1, localModifiedAt: T2, compAvailable: true }),
    true
  );
});

test('deriveConflictState: comp unavailable, never synced (null localSyncedAt), no local edit → false', () => {
  assert.equal(
    deriveConflictState({ localSyncedAt: null, compSyncedAt: null, localModifiedAt: undefined, compAvailable: false }),
    false
  );
});

test('resolveOwningJournal: page directly on a journal entry', () => {
  const journal = { documentName: 'JournalEntry', parent: null };
  const page = { documentName: 'JournalEntryPage', parent: journal };
  assert.equal(resolveOwningJournal(page), journal);
});

test('resolveOwningJournal: no journal ancestor → null', () => {
  const page = { documentName: 'JournalEntryPage', parent: { documentName: 'JournalEntryPage', parent: null } };
  assert.equal(resolveOwningJournal(page), null);
});

test('resolveOwningJournal: doc with no parent → null', () => {
  assert.equal(resolveOwningJournal({ documentName: 'JournalEntryPage', parent: null }), null);
});

test('resolveOwningActor still resolves after generalization', () => {
  const actor = { documentName: 'Actor', parent: null };
  const item = { documentName: 'Item', parent: actor };
  assert.equal(resolveOwningActor(item), actor);
});

test('requiredModulesForJournal: page-type prefixes become module ids', () => {
  const data = { pages: [{ type: 'campaign-record.npc' }, { type: 'text' }, { type: 'image' }] };
  assert.deepEqual(requiredModulesForJournal(data), ['campaign-record']);
});

test('requiredModulesForJournal: flag scopes on entry and pages (excluding core/omnipresence)', () => {
  const data = {
    flags: { core: { x: 1 }, omnipresence: { id: 'k' }, 'monks-enhanced-journal': { a: 1 } },
    pages: [{ type: 'text', flags: { 'campaign-record': { b: 2 } } }]
  };
  assert.deepEqual(requiredModulesForJournal(data), ['campaign-record', 'monks-enhanced-journal']);
});

test('requiredModulesForJournal: dedupes and sorts', () => {
  const data = {
    pages: [
      { type: 'campaign-record.npc' },
      { type: 'campaign-record.place', flags: { 'monks-enhanced-journal': {} } }
    ]
  };
  assert.deepEqual(requiredModulesForJournal(data), ['campaign-record', 'monks-enhanced-journal']);
});

test('requiredModulesForJournal: plain journal → empty', () => {
  const data = { flags: { core: {} }, pages: [{ type: 'text' }] };
  assert.deepEqual(requiredModulesForJournal(data), []);
});

test('worldLocalMediaPaths: collects page src under worlds/', () => {
  const data = { pages: [
    { type: 'image', src: 'worlds/world-a/art/map.jpg' },
    { type: 'image', src: 'modules/shared/x.png' },
    { type: 'image', src: 'https://example.com/y.png' },
    { type: 'text' }
  ] };
  assert.deepEqual(worldLocalMediaPaths(data), ['worlds/world-a/art/map.jpg']);
});

test('worldLocalMediaPaths: no media → empty', () => {
  assert.deepEqual(worldLocalMediaPaths({ pages: [{ type: 'text' }] }), []);
});

test('isEnrolledFrom: no id → false regardless of flag/registry', () => {
  assert.equal(isEnrolledFrom({ id: null, enrolledFlag: true, inRegistry: true }), false);
  assert.equal(isEnrolledFrom({ id: undefined, enrolledFlag: undefined, inRegistry: true }), false);
});

test('isEnrolledFrom: enrolled flag true → true', () => {
  assert.equal(isEnrolledFrom({ id: 'k', enrolledFlag: true, inRegistry: false }), true);
});

test('isEnrolledFrom: enrolled flag false wins over registry → false', () => {
  assert.equal(isEnrolledFrom({ id: 'k', enrolledFlag: false, inRegistry: true }), false);
});

test('isEnrolledFrom: no flag, in registry → true (legacy)', () => {
  assert.equal(isEnrolledFrom({ id: 'k', enrolledFlag: undefined, inRegistry: true }), true);
});

test('isEnrolledFrom: no flag, not in registry → false', () => {
  assert.equal(isEnrolledFrom({ id: 'k', enrolledFlag: undefined, inRegistry: false }), false);
});

// ---------------------------------------------------------------------------
// Link rewriting (Increment 2)

// Fixture maps: two enrolled docs (an actor and a journal entry).
const L2O = new Map([
  ['aaaaaaaaaaaaaaaa', 'AAAAAAAAAAAAAAAA'], // enrolled actor: local id → omni id
  ['jjjjjjjjjjjjjjjj', 'JJJJJJJJJJJJJJJJ']  // enrolled journal entry
]);
const O2L = new Map([...L2O.entries()].map(([l, o]) => [o, l]));

test('UUID_PATTERN matches document uuids and rejects non-uuids', () => {
  assert.ok(UUID_PATTERN.test('Actor.aaaaaaaaaaaaaaaa'));
  assert.ok(UUID_PATTERN.test('JournalEntry.jjjjjjjjjjjjjjjj.JournalEntryPage.pppppppppppppppp'));
  assert.equal(UUID_PATTERN.test('JournalEntry.omni-JJJJJJJJJJJJJJJJ'), false);
  assert.equal(UUID_PATTERN.test('Compendium.dnd5e.spells24.Item.aaaaaaaaaaaaaaaa'), false);
  assert.equal(UUID_PATTERN.test('hello world'), false);
  assert.equal(UUID_PATTERN.test('worlds/world-a/img.png'), false);
  assert.equal(UUID_PATTERN.test('aaaaaaaaaaaaaaaa'), false); // bare id: no type context
});

test('canonicalizeLinks: whole-string UUID value → omni id', () => {
  assert.equal(
    canonicalizeLinks('Actor.aaaaaaaaaaaaaaaa', L2O),
    'Actor.AAAAAAAAAAAAAAAA'
  );
});

test('canonicalizeLinks: page uuid — entry segment only (page id untouched)', () => {
  assert.equal(
    canonicalizeLinks('JournalEntry.jjjjjjjjjjjjjjjj.JournalEntryPage.pppppppppppppppp', L2O),
    'JournalEntry.JJJJJJJJJJJJJJJJ.JournalEntryPage.pppppppppppppppp'
  );
});

test('canonicalizeLinks: @UUID, legacy enricher, and data-uuid inside HTML', () => {
  const html =
    '<p>@UUID[Actor.aaaaaaaaaaaaaaaa]{Hero} and @JournalEntry[jjjjjjjjjjjjjjjj]{Notes}</p>' +
    '<a data-uuid="JournalEntry.jjjjjjjjjjjjjjjj.JournalEntryPage.pppppppppppppppp">x</a>';
  assert.equal(
    canonicalizeLinks(html, L2O),
    '<p>@UUID[Actor.AAAAAAAAAAAAAAAA]{Hero} and @JournalEntry[JJJJJJJJJJJJJJJJ]{Notes}</p>' +
    '<a data-uuid="JournalEntry.JJJJJJJJJJJJJJJJ.JournalEntryPage.pppppppppppppppp">x</a>'
  );
});

test('canonicalizeLinks: non-enrolled targets untouched', () => {
  const html = '@UUID[Scene.ssssssssssssssss]{Map} and Actor.bbbbbbbbbbbbbbbb';
  assert.equal(canonicalizeLinks(html, L2O), html);
});

test('canonicalizeLinks: idempotent on already-canonical input', () => {
  const s = '@UUID[Actor.AAAAAAAAAAAAAAAA]{Hero}';
  assert.equal(canonicalizeLinks(canonicalizeLinks(s, L2O), L2O), canonicalizeLinks(s, L2O));
});

test('canonicalizeLinks: deep walk over nested system/flags incl. arrays (CR shapes)', () => {
  const page = {
    system: {
      actor: 'Actor.aaaaaaaaaaaaaaaa',
      combatants: [{ actor: 'Actor.aaaaaaaaaaaaaaaa' }, { actor: 'Actor.bbbbbbbbbbbbbbbb' }]
    },
    flags: {
      'campaign-record': {
        group: { timepoints: [{ links: [{ uuid: 'JournalEntry.jjjjjjjjjjjjjjjj' }] }] }
      }
    }
  };
  const out = canonicalizeLinks(page, L2O);
  assert.equal(out.system.actor, 'Actor.AAAAAAAAAAAAAAAA');
  assert.equal(out.system.combatants[0].actor, 'Actor.AAAAAAAAAAAAAAAA');
  assert.equal(out.system.combatants[1].actor, 'Actor.bbbbbbbbbbbbbbbb'); // not enrolled
  assert.equal(
    out.flags['campaign-record'].group.timepoints[0].links[0].uuid,
    'JournalEntry.JJJJJJJJJJJJJJJJ'
  );
});

test('canonicalizeLinks does not mutate its input', () => {
  const input = { system: { actor: 'Actor.aaaaaaaaaaaaaaaa' } };
  canonicalizeLinks(input, L2O);
  assert.equal(input.system.actor, 'Actor.aaaaaaaaaaaaaaaa');
});

test('localizeLinks: resolves canonical ids; unknown id left dangling', () => {
  const html = '@UUID[Actor.AAAAAAAAAAAAAAAA]{Hero} @UUID[Actor.ZZZZZZZZZZZZZZZZ]{Gone}';
  assert.equal(
    localizeLinks(html, O2L),
    '@UUID[Actor.aaaaaaaaaaaaaaaa]{Hero} @UUID[Actor.ZZZZZZZZZZZZZZZZ]{Gone}'
  );
});

test('round-trip: localize(canonicalize(x)) === x under inverse maps', () => {
  const doc = {
    name: 'Doc',
    pages: [{
      _id: 'pppppppppppppppp',
      text: { content: '<p>@UUID[JournalEntry.jjjjjjjjjjjjjjjj.JournalEntryPage.pppppppppppppppp]{p}</p>' },
      system: { actor: 'Actor.aaaaaaaaaaaaaaaa' }
    }],
    flags: { omnipresence: { id: 'JJJJJJJJJJJJJJJJ' } }
  };
  assert.deepEqual(localizeLinks(canonicalizeLinks(doc, L2O), O2L), doc);
});

test('canonicalizeLinks: non-string scalars pass through', () => {
  assert.deepEqual(
    canonicalizeLinks({ n: 3, b: true, x: null, a: [1, 'Actor.aaaaaaaaaaaaaaaa'] }, L2O),
    { n: 3, b: true, x: null, a: [1, 'Actor.AAAAAAAAAAAAAAAA'] }
  );
});

test('canonicalizeLinks: actor-shaped data — bio HTML, item description, effect flags', () => {
  const actor = {
    system: { details: { biography: { value: '<p>@UUID[JournalEntry.jjjjjjjjjjjjjjjj]{Notes}</p>' } } },
    items: [{
      _id: 'iiiiiiiiiiiiiiii',
      system: { description: { value: '<a data-uuid="Actor.aaaaaaaaaaaaaaaa">Hero</a>' } },
      effects: [{ _id: 'ffffffffffffffff', flags: { somemod: { source: 'JournalEntry.jjjjjjjjjjjjjjjj' } } }]
    }],
    effects: [{ _id: 'gggggggggggggggg', flags: { somemod: { origin: 'Actor.aaaaaaaaaaaaaaaa' } } }]
  };
  const out = canonicalizeLinks(actor, L2O);
  assert.equal(
    out.system.details.biography.value,
    '<p>@UUID[JournalEntry.JJJJJJJJJJJJJJJJ]{Notes}</p>'
  );
  assert.equal(
    out.items[0].system.description.value,
    '<a data-uuid="Actor.AAAAAAAAAAAAAAAA">Hero</a>'
  );
  assert.equal(
    out.items[0].effects[0].flags.somemod.source,
    'JournalEntry.JJJJJJJJJJJJJJJJ'
  );
  assert.equal(out.effects[0].flags.somemod.origin, 'Actor.AAAAAAAAAAAAAAAA');
  assert.equal(out.items[0]._id, 'iiiiiiiiiiiiiiii'); // embedded _ids never rewritten
});

test('MEJ adapter: relationships keys, id props, and uuid strings all canonicalize', () => {
  const page = {
    flags: {
      'monks-enhanced-journal': {
        type: 'person',
        relationships: {
          jjjjjjjjjjjjjjjj: { id: 'jjjjjjjjjjjjjjjj', uuid: 'JournalEntry.jjjjjjjjjjjjjjjj', hidden: false },
          nnnnnnnnnnnnnnnn: { id: 'nnnnnnnnnnnnnnnn', uuid: 'JournalEntry.nnnnnnnnnnnnnnnn' } // not enrolled
        },
        actor: { id: 'aaaaaaaaaaaaaaaa', name: 'Hero', img: 'x.png' }
      }
    }
  };
  const out = canonicalizeLinks(page, L2O);
  const mej = out.flags['monks-enhanced-journal'];
  assert.deepEqual(Object.keys(mej.relationships).sort(), [
    'JJJJJJJJJJJJJJJJ', 'nnnnnnnnnnnnnnnn'
  ]);
  assert.equal(mej.relationships['JJJJJJJJJJJJJJJJ'].id, 'JJJJJJJJJJJJJJJJ');
  assert.equal(mej.relationships['JJJJJJJJJJJJJJJJ'].uuid, 'JournalEntry.JJJJJJJJJJJJJJJJ');
  assert.equal(mej.relationships['JJJJJJJJJJJJJJJJ'].hidden, false);
  assert.equal(mej.relationships['nnnnnnnnnnnnnnnn'].id, 'nnnnnnnnnnnnnnnn');
  assert.equal(mej.actor.id, 'AAAAAAAAAAAAAAAA');
  assert.equal(mej.actor.name, 'Hero');
  assert.equal(mej.type, 'person');
});

test('MEJ adapter: round-trip restores original keys and ids', () => {
  const page = {
    flags: {
      'monks-enhanced-journal': {
        relationships: {
          jjjjjjjjjjjjjjjj: { id: 'jjjjjjjjjjjjjjjj', uuid: 'JournalEntry.jjjjjjjjjjjjjjjj' }
        },
        actor: { id: 'aaaaaaaaaaaaaaaa' }
      }
    }
  };
  assert.deepEqual(localizeLinks(canonicalizeLinks(page, L2O), O2L), page);
});

test('MEJ adapter: plain-string actor flag handled by generic walk', () => {
  const page = { flags: { 'monks-enhanced-journal': { actor: 'Actor.aaaaaaaaaaaaaaaa' } } };
  assert.equal(
    canonicalizeLinks(page, L2O).flags['monks-enhanced-journal'].actor,
    'Actor.AAAAAAAAAAAAAAAA'
  );
});

test('MEJ adapter: tolerates missing/odd shapes', () => {
  const a = { flags: { 'monks-enhanced-journal': {} } };
  assert.deepEqual(canonicalizeLinks(a, L2O), a);
  const b = { flags: { 'monks-enhanced-journal': { relationships: [] } } };
  assert.deepEqual(canonicalizeLinks(b, L2O), b); // legacy array form: leave alone
});

test('MEJ adapter: stale omni key + identity local key collision — local entry wins deterministically', () => {
  const mk = (rel) => ({ flags: { 'monks-enhanced-journal': { relationships: rel } } });
  const localEntry = { id: 'jjjjjjjjjjjjjjjj', uuid: 'JournalEntry.jjjjjjjjjjjjjjjj', hidden: false };
  const staleEntry = { id: 'JJJJJJJJJJJJJJJJ', uuid: 'JournalEntry.JJJJJJJJJJJJJJJJ', hidden: true };
  // Both orders must produce the same single, local-keyed entry.
  for (const rel of [
    { JJJJJJJJJJJJJJJJ: staleEntry, jjjjjjjjjjjjjjjj: localEntry },
    { jjjjjjjjjjjjjjjj: localEntry, JJJJJJJJJJJJJJJJ: staleEntry }
  ]) {
    const out = localizeLinks(mk(rel), O2L).flags['monks-enhanced-journal'].relationships;
    assert.deepEqual(Object.keys(out), ['jjjjjjjjjjjjjjjj']);
    assert.equal(out.jjjjjjjjjjjjjjjj.hidden, false); // the identity (local) entry won
  }
});

test('macro-shaped data: command links round-trip through canonicalize/localize', () => {
  const macro = {
    name: 'Open Notes',
    type: 'script',
    command: "const notes = '@UUID[JournalEntry.jjjjjjjjjjjjjjjj]{Notes}'; const heroLink = '@UUID[Actor.aaaaaaaaaaaaaaaa]{Hero}';",
    flags: { omnipresence: { id: 'MMMMMMMMMMMMMMMM', ownerName: 'User 1', hotbarSlots: [1] } }
  };
  const canonical = canonicalizeLinks(macro, L2O);
  assert.ok(canonical.command.includes('JournalEntry.JJJJJJJJJJJJJJJJ'));
  assert.ok(canonical.command.includes('@UUID[Actor.AAAAAAAAAAAAAAAA]{Hero}'));
  assert.equal(canonical.flags.omnipresence.id, 'MMMMMMMMMMMMMMMM'); // bare flag id untouched
  assert.deepEqual(localizeLinks(canonical, O2L), macro); // round-trip
});

test('canonicalizeLinks: rewrites quoted uuid strings in macro-style command text', () => {
  const localToOmni = new Map([['aaaaaaaaaaaaaaaa', 'omniidaaaaaaaaaa']]);
  const data = {
    command: "const j = await fromUuid('JournalEntry.aaaaaaaaaaaaaaaa'); ui.notifications.info(j.name);"
  };
  const out = canonicalizeLinks(data, localToOmni);
  assert.ok(out.command.includes("fromUuid('JournalEntry.omniidaaaaaaaaaa')"));
  assert.ok(!out.command.includes('aaaaaaaaaaaaaaaa'));
});

test('canonicalizeLinks: quoted uuids — all quote styles; Compendium, mismatched quotes, non-enrolled untouched', () => {
  const localToOmni = new Map([['aaaaaaaaaaaaaaaa', 'omniidaaaaaaaaaa']]);
  const out = canonicalizeLinks({
    dq: 'fromUuid("Actor.aaaaaaaaaaaaaaaa")',
    bt: 'fromUuid(`Actor.aaaaaaaaaaaaaaaa`)',
    comp: "fromUuid('Compendium.dnd5e.monsters.Actor.aaaaaaaaaaaaaaaa')",
    mismatch: 'fromUuid(\'Actor.aaaaaaaaaaaaaaaa")',
    unenrolled: "fromUuid('Actor.bbbbbbbbbbbbbbbb')"
  }, localToOmni);
  assert.equal(out.dq, 'fromUuid("Actor.omniidaaaaaaaaaa")');
  assert.equal(out.bt, 'fromUuid(`Actor.omniidaaaaaaaaaa`)');
  assert.equal(out.comp, "fromUuid('Compendium.dnd5e.monsters.Actor.aaaaaaaaaaaaaaaa')");
  assert.equal(out.mismatch, 'fromUuid(\'Actor.aaaaaaaaaaaaaaaa")');
  assert.equal(out.unenrolled, "fromUuid('Actor.bbbbbbbbbbbbbbbb')");
});

test('canonicalizeLinks: quoted uuid rewriting round-trips and is idempotent', () => {
  const localToOmni = new Map([['aaaaaaaaaaaaaaaa', 'omniidaaaaaaaaaa']]);
  const omniToLocal = new Map([['omniidaaaaaaaaaa', 'aaaaaaaaaaaaaaaa']]);
  const src = { command: "await fromUuid('JournalEntry.aaaaaaaaaaaaaaaa')" };
  const canonical = canonicalizeLinks(src, localToOmni);
  assert.deepEqual(localizeLinks(canonical, omniToLocal), src);
  assert.deepEqual(canonicalizeLinks(canonical, localToOmni), canonical);
});

// ---------------------------------------------------------------------------
// Map-pin sync (pure helpers)

const PIN_J = 'jrnlocal11111111';   // journal local id
const PIN_OMNI = 'JRNOMNI111111111'; // journal omni id
const mkNote = (id, entryId, x = 100) =>
  ({ _id: id, entryId, pageId: null, x, y: 200, texture: { src: 'icons/svg/book.svg' }, flags: {} });

test('capturePinPayload: filters to the journal and canonicalizes entryId', () => {
  const sceneNotes = [
    { sceneName: 'River Camp', notes: [mkNote('n1aaaaaaaaaaaaaa', PIN_J), mkNote('n2aaaaaaaaaaaaaa', 'otherjournal1111')] },
    { sceneName: 'Cave', notes: [mkNote('n3aaaaaaaaaaaaaa', PIN_J)] }
  ];
  const { pins, duplicateSceneNames } = capturePinPayload(sceneNotes, PIN_J, PIN_OMNI);
  assert.equal(pins.length, 2);
  assert.deepEqual(pins.map(p => p.sceneName), ['River Camp', 'Cave']);
  assert.equal(pins[0].note._id, 'n1aaaaaaaaaaaaaa');
  assert.equal(pins[0].note.entryId, PIN_OMNI);
  assert.equal(pins[1].note.entryId, PIN_OMNI);
  assert.deepEqual(duplicateSceneNames, []);
});

test('capturePinPayload: duplicate scene names — first wins, losers reported', () => {
  const sceneNotes = [
    { sceneName: 'Cave', notes: [mkNote('n1aaaaaaaaaaaaaa', PIN_J)] },
    { sceneName: 'Cave', notes: [mkNote('n2aaaaaaaaaaaaaa', PIN_J)] },
    { sceneName: 'Cave', notes: [mkNote('n3aaaaaaaaaaaaaa', 'otherjournal1111')] } // no matching notes → not reported
  ];
  const { pins, duplicateSceneNames } = capturePinPayload(sceneNotes, PIN_J, PIN_OMNI);
  assert.equal(pins.length, 1);
  assert.equal(pins[0].note._id, 'n1aaaaaaaaaaaaaa');
  assert.deepEqual(duplicateSceneNames, ['Cave']);
});

test('capturePinPayload: no pins → empty payload; does not mutate input', () => {
  const note = mkNote('n1aaaaaaaaaaaaaa', PIN_J);
  const sceneNotes = [{ sceneName: 'Cave', notes: [note] }];
  const out = capturePinPayload(sceneNotes, 'unrelatedjournal', PIN_OMNI);
  assert.deepEqual(out.pins, []);
  capturePinPayload(sceneNotes, PIN_J, PIN_OMNI);
  assert.equal(note.entryId, PIN_J); // input untouched
});

test('localizePins: points every note at the local journal id, without mutating', () => {
  const pins = [
    { sceneName: 'Cave', note: mkNote('n1aaaaaaaaaaaaaa', PIN_OMNI) },
    { sceneName: 'River Camp', note: mkNote('n2aaaaaaaaaaaaaa', PIN_OMNI) }
  ];
  const out = localizePins(pins, PIN_J);
  assert.deepEqual(out.map(p => p.note.entryId), [PIN_J, PIN_J]);
  assert.equal(pins[0].note.entryId, PIN_OMNI); // input untouched
  assert.equal(out[0].note._id, 'n1aaaaaaaaaaaaaa');
  assert.deepEqual(localizePins(undefined, PIN_J), []);
});

test('localizePins: malformed payloads are tolerated, never thrown on', () => {
  assert.deepEqual(localizePins(null, PIN_J), []);
  assert.deepEqual(localizePins('junk', PIN_J), []);
  assert.deepEqual(localizePins({ not: 'an array' }, PIN_J), []);
  const out = localizePins([
    { sceneName: 'Cave', note: mkNote('n1aaaaaaaaaaaaaa', PIN_OMNI) },
    { sceneName: 'Cave' },            // missing note → dropped
    { sceneName: 'Cave', note: 'x' }, // non-object note → dropped
    null                              // null entry → dropped
  ], PIN_J);
  assert.equal(out.length, 1);
  assert.equal(out[0].note.entryId, PIN_J);
});

// ---------------------------------------------------------------------------
// First-sync consent (pure helpers)

test('decideOnboarding: brand-new world (no flags, no footprint) → prompt', () => {
  assert.equal(
    decideOnboarding({ hasOnboardedFlag: false, hasPrefs: false, ownsSyncedDoc: false }),
    'prompt'
  );
});

test('decideOnboarding: already onboarded → skip', () => {
  assert.equal(
    decideOnboarding({ hasOnboardedFlag: true, hasPrefs: false, ownsSyncedDoc: false }),
    'skip'
  );
});

test('decideOnboarding: has stored prefs (existing world) → skip', () => {
  assert.equal(
    decideOnboarding({ hasOnboardedFlag: false, hasPrefs: true, ownsSyncedDoc: false }),
    'skip'
  );
});

test('decideOnboarding: owns a synced doc (existing world) → skip', () => {
  assert.equal(
    decideOnboarding({ hasOnboardedFlag: false, hasPrefs: false, ownsSyncedDoc: true }),
    'skip'
  );
});

test('isSelected: id present in allow-list → true', () => {
  assert.equal(isSelected('abc', ['abc', 'def']), true);
});

test('isSelected: id absent from allow-list → false', () => {
  assert.equal(isSelected('xyz', ['abc', 'def']), false);
});

test('isSelected: empty or non-array allow-list → false', () => {
  assert.equal(isSelected('abc', []), false);
  assert.equal(isSelected('abc', undefined), false);
});

test('isSelected: falsy id → false', () => {
  assert.equal(isSelected(undefined, ['abc']), false);
});

test('filterCandidates: empty query returns every item', () => {
  const items = [{ id: 'a', name: 'Aelar' }, { id: 'b', name: 'Brom' }];
  assert.deepEqual(filterCandidates(items, ''), items);
  assert.deepEqual(filterCandidates(items, '   '), items);
});

test('filterCandidates: matches a case-insensitive substring', () => {
  const items = [{ id: 'a', name: 'Aelar Moonwhisper' }, { id: 'b', name: 'Brom' }];
  assert.deepEqual(filterCandidates(items, 'MOON'), [items[0]]);
  assert.deepEqual(filterCandidates(items, 'whisper'), [items[0]]);
});

test('filterCandidates: ignores diacritics on both sides', () => {
  const items = [{ id: 'a', name: 'Théodore' }, { id: 'b', name: 'Brom' }];
  assert.deepEqual(filterCandidates(items, 'theo'), [items[0]]);
  assert.deepEqual(filterCandidates(items, 'Théo'), [items[0]]);
});

test('filterCandidates: no match returns an empty array', () => {
  const items = [{ id: 'a', name: 'Aelar' }];
  assert.deepEqual(filterCandidates(items, 'zzz'), []);
});

test('filterCandidates: tolerates a missing name', () => {
  const items = [{ id: 'a' }, { id: 'b', name: 'Brom' }];
  assert.deepEqual(filterCandidates(items, 'brom'), [items[1]]);
});

test('filterCandidates: does not mutate or alias the input array', () => {
  const items = [{ id: 'a', name: 'Aelar' }];
  const result = filterCandidates(items, '');
  result.push({ id: 'c', name: 'Ghost' });
  assert.equal(items.length, 1);
});

// --- Journal folder sync: tree helpers -------------------------------------

test('findSyncedRootId: nearest root ancestor, self included', () => {
  const folders = new Map([
    ['r', { _id: 'r', folder: null, flags: { omnipresence: { id: 'ROOT', root: true } } }],
    ['s', { _id: 's', folder: 'r', flags: { omnipresence: { id: 'SUB', rootId: 'ROOT' } } }],
    ['x', { _id: 'x', folder: null, flags: {} }]
  ]);
  assert.equal(findSyncedRootId('s', folders), 'ROOT');
  assert.equal(findSyncedRootId('r', folders), 'ROOT');
  assert.equal(findSyncedRootId('x', folders), null);
  assert.equal(findSyncedRootId(null, folders), null);
  assert.equal(findSyncedRootId('missing', folders), null);
});

test('findSyncedRootId: tolerates a parent cycle', () => {
  const folders = new Map([
    ['a', { _id: 'a', folder: 'b', flags: {} }],
    ['b', { _id: 'b', folder: 'a', flags: {} }]
  ]);
  assert.equal(findSyncedRootId('a', folders), null);
});

test('collectFolderTree: subtree in depth order plus member journal ids', () => {
  const folders = [
    { _id: 'b', folder: 'a', name: 'B' },
    { _id: 'r', folder: null, name: 'Root' },
    { _id: 'a', folder: 'r', name: 'A' },
    { _id: 'other', folder: null, name: 'Other' }
  ];
  const journals = [
    { _id: 'j1', folder: 'r' },
    { _id: 'j2', folder: 'b' },
    { _id: 'j3', folder: 'other' },
    { _id: 'j4', folder: null }
  ];
  const { folders: tree, journalIds } = collectFolderTree('r', folders, journals);
  assert.deepEqual(tree.map(f => f._id), ['r', 'a', 'b']);
  assert.deepEqual(journalIds, ['j1', 'j2']);
});

test('collectFolderTree: unknown root → empty', () => {
  assert.deepEqual(collectFolderTree('nope', [{ _id: 'r', folder: null }], []), { folders: [], journalIds: [] });
});

test('diffFolderTree: creates parents first, updates changed, deletes children first', () => {
  const source = [
    { id: 'B', parentId: 'A', name: 'b', color: null, sorting: 'a', sort: 0 },
    { id: 'A', parentId: null, name: 'a', color: '#ff0000', sorting: 'a', sort: 0 },
    { id: 'C', parentId: null, name: 'c-renamed', color: null, sorting: 'm', sort: 5 }
  ];
  const target = [
    { id: 'C', parentId: null, name: 'c', color: null, sorting: 'm', sort: 5 },
    { id: 'D', parentId: 'C', name: 'd', color: null, sorting: 'a', sort: 0 },
    { id: 'E', parentId: 'D', name: 'e', color: null, sorting: 'a', sort: 0 }
  ];
  const { toCreate, toUpdate, toDelete } = diffFolderTree(source, target);
  assert.deepEqual(toCreate.map(n => n.id), ['A', 'B']);
  assert.deepEqual(toUpdate.map(n => n.id), ['C']);
  assert.deepEqual(toDelete, ['E', 'D']);
});

test('diffFolderTree: identical trees produce no work; undefined and null color are equal', () => {
  const a = [{ id: 'A', parentId: null, name: 'a', color: undefined, sorting: 'a', sort: 0 }];
  const b = [{ id: 'A', parentId: null, name: 'a', color: null, sorting: 'a', sort: 0 }];
  assert.deepEqual(diffFolderTree(a, b), { toCreate: [], toUpdate: [], toDelete: [] });
});

test('diffFolderTree: a reparented node is an update', () => {
  const source = [
    { id: 'A', parentId: null, name: 'a', color: null, sorting: 'a', sort: 0 },
    { id: 'B', parentId: 'A', name: 'b', color: null, sorting: 'a', sort: 0 }
  ];
  const target = [
    { id: 'A', parentId: null, name: 'a', color: null, sorting: 'a', sort: 0 },
    { id: 'B', parentId: null, name: 'b', color: null, sorting: 'a', sort: 0 }
  ];
  assert.deepEqual(diffFolderTree(source, target).toUpdate.map(n => n.id), ['B']);
});

// --- Journal folder sync: membership / tombstones / gating -----------------

test('classifyMembership: the five outcomes', () => {
  assert.equal(classifyMembership({ viaFolder: null, rootId: null }), 'none');
  assert.equal(classifyMembership({ viaFolder: null, rootId: 'R' }), 'enter');
  assert.equal(classifyMembership({ viaFolder: 'R', rootId: null }), 'leave');
  assert.equal(classifyMembership({ viaFolder: 'R', rootId: 'R' }), 'stay');
  assert.equal(classifyMembership({ viaFolder: 'R', rootId: 'Q' }), 'switch');
  assert.equal(classifyMembership({ viaFolder: undefined, rootId: undefined }), 'none');
});

test('resolveTombstoneAction: deleted → delete, removed → detach, absent → push', () => {
  const tombstones = {
    a: { reason: 'deleted', at: '2026-09-12T00:00:00.000Z' },
    b: { reason: 'removed', at: '2026-09-12T00:00:00.000Z' },
    c: { reason: 'bogus' }
  };
  assert.equal(resolveTombstoneAction(tombstones, 'a'), 'delete');
  assert.equal(resolveTombstoneAction(tombstones, 'b'), 'detach');
  assert.equal(resolveTombstoneAction(tombstones, 'c'), 'push');
  assert.equal(resolveTombstoneAction(tombstones, 'zzz'), 'push');
  assert.equal(resolveTombstoneAction(undefined, 'a'), 'push');
});

test('forgetFolderSelection: "all" stays "all" so later roots still sync', () => {
  assert.equal(forgetFolderSelection(null, 'R'), null);
  assert.equal(forgetFolderSelection(undefined, 'R'), null);
});

test('forgetFolderSelection: a saved list just loses the root', () => {
  assert.deepEqual(forgetFolderSelection(['R', 'Q'], 'R'), ['Q']);
  assert.deepEqual(forgetFolderSelection(['Q'], 'R'), ['Q']);
  assert.deepEqual(forgetFolderSelection(['R'], 'R'), []);
});

test('upgradeFolderSelection: no saved list starts one from the folders already here', () => {
  assert.deepEqual(upgradeFolderSelection(null, null, ['A', 'B']), ['A', 'B']);
  assert.deepEqual(upgradeFolderSelection(undefined, null, []), []);
});

test('upgradeFolderSelection: a 0.8.0 folder mode folds the folders already here into the list', () => {
  assert.deepEqual(upgradeFolderSelection(['A'], 'all', ['A', 'B']), ['A', 'B']);
  assert.deepEqual(upgradeFolderSelection(['A'], 'chosen', ['B']), ['A', 'B']);
});

test('upgradeFolderSelection: a saved list with no mode needs nothing', () => {
  assert.equal(upgradeFolderSelection(['A'], null, ['A', 'B']), null);
  assert.equal(upgradeFolderSelection([], undefined, ['B']), null);
});

const packRoots = [
  { id: 'G1', name: 'Zeta', ownerName: null, deleted: false },
  { id: 'G2', name: 'Alpha', ownerName: null, deleted: false },
  { id: 'GD', name: 'Gone', ownerName: null, deleted: true },
  { id: 'P1', name: 'Mine', ownerName: 'User 1', deleted: false },
  { id: 'P2', name: 'Theirs', ownerName: 'User 2', deleted: false }
];

test('sharedFolderRows: a GM sees GM-shared folders not here and not deleted, sorted', () => {
  const rows = sharedFolderRows(packRoots, { isGM: true, userName: 'Gamemaster' }, [], []);
  assert.deepEqual(rows, [
    { id: 'G2', name: 'Alpha', waiting: false },
    { id: 'G1', name: 'Zeta', waiting: false }
  ]);
});

test('sharedFolderRows: folders already in this world are not offered', () => {
  const rows = sharedFolderRows(packRoots, { isGM: true, userName: 'Gamemaster' }, ['G1'], ['G1', 'G2']);
  assert.deepEqual(rows, []);
});

test('sharedFolderRows: a player sees only their own; a chosen one not here yet is waiting', () => {
  const player = { isGM: false, userName: 'User 1' };
  assert.deepEqual(sharedFolderRows(packRoots, player, null, []), [{ id: 'P1', name: 'Mine', waiting: false }]);
  assert.deepEqual(sharedFolderRows(packRoots, player, ['P1'], []), [{ id: 'P1', name: 'Mine', waiting: true }]);
});

test('sharedFolderRows: a GM is never shown as waiting (the GM imports on click)', () => {
  const rows = sharedFolderRows(packRoots, { isGM: true, userName: 'Gamemaster' }, ['G1'], []);
  assert.deepEqual(rows.map(r => r.waiting), [false, false]);
});

test('isGateUser: a named owner gates their own document', () => {
  assert.equal(isGateUser({ ownerName: 'User 1', isGM: false, userName: 'User 1' }), true);
  assert.equal(isGateUser({ ownerName: 'User 1', isGM: false, userName: 'User 2' }), false);
});

test('isGateUser: a GM does not gate a player-owned document', () => {
  assert.equal(isGateUser({ ownerName: 'User 1', isGM: true, userName: 'Gamemaster' }), false);
});

test('isGateUser: a document with no ownerName is GM-owned', () => {
  assert.equal(isGateUser({ ownerName: null, isGM: true, userName: 'Gamemaster' }), true);
  assert.equal(isGateUser({ ownerName: undefined, isGM: true, userName: 'Gamemaster' }), true);
  assert.equal(isGateUser({ ownerName: null, isGM: false, userName: 'User 1' }), false);
});

// --- folder module flags (other modules' folder flags cross worlds) --------

const CC = 'mej-campaign-companion';

test('portableFolderFlags: drops the omnipresence scope, keeps other modules', () => {
  const flags = { omnipresence: { id: 'r', root: true }, core: { x: 1 }, [CC]: { campaign: { ownershipDefault: 2 } } };
  assert.deepEqual(portableFolderFlags(flags), { core: { x: 1 }, [CC]: { campaign: { ownershipDefault: 2 } } });
  assert.deepEqual(flags.omnipresence, { id: 'r', root: true }, 'input not mutated');
});

test('portableFolderFlags: campaign contributors are world-local and never leave the world', () => {
  const flags = { [CC]: { campaign: { ownershipDefault: 2, contributors: { userIds: ['u1'], groupIds: [] } } } };
  assert.deepEqual(portableFolderFlags(flags), { [CC]: { campaign: { ownershipDefault: 2 } } });
  assert.deepEqual(flags[CC].campaign.contributors, { userIds: ['u1'], groupIds: [] }, 'input not mutated');
});

test('portableFolderFlags: missing or empty flags → {}', () => {
  assert.deepEqual(portableFolderFlags(undefined), {});
  assert.deepEqual(portableFolderFlags({ omnipresence: { id: 'r' } }), {});
});

test('mergeFolderFlags: source module flags replace local ones; local omnipresence and world-local keys survive', () => {
  const local = {
    omnipresence: { id: 'r', root: true },
    'stale-module': { a: 1 },
    [CC]: { campaign: { ownershipDefault: 0, contributors: { userIds: ['b1'], groupIds: ['g'] } } }
  };
  const source = { [CC]: { campaign: { ownershipDefault: 2, defaultTimelineId: 'tttttttttttttttt' } } };
  assert.deepEqual(mergeFolderFlags(source, local), {
    omnipresence: { id: 'r', root: true },
    [CC]: { campaign: { ownershipDefault: 2, defaultTimelineId: 'tttttttttttttttt', contributors: { userIds: ['b1'], groupIds: ['g'] } } }
  });
});

test('mergeFolderFlags: a folder that is no longer a campaign loses its local contributors too', () => {
  const local = { omnipresence: { id: 'r' }, [CC]: { campaign: { contributors: { userIds: ['b1'] } } } };
  assert.deepEqual(mergeFolderFlags({}, local), { omnipresence: { id: 'r' } });
});

test('diffFolderTree: a module-flag change alone is an update; key order does not matter', () => {
  const base = { id: 'R', parentId: null, name: 'Camp', color: null, sorting: 'a', sort: 0 };
  const flagged = { ...base, flags: { [CC]: { campaign: { ownershipDefault: 2 } } } };
  assert.deepEqual(diffFolderTree([flagged], [{ ...base, flags: {} }]).toUpdate.map(n => n.id), ['R']);
  assert.deepEqual(diffFolderTree([{ ...base, flags: {} }], [flagged]).toUpdate.map(n => n.id), ['R']);
  const a = { ...base, flags: { x: { p: 1, q: 2 } } };
  const b = { ...base, flags: { x: { q: 2, p: 1 } } };
  assert.deepEqual(diffFolderTree([a], [b]).toUpdate, []);
});

test('canonicalize/localize: campaign defaultTimelineId (a bare journal id) is translated', () => {
  const L2O = new Map([['llllllllllllllll', 'oooooooooooooooo']]);
  const O2L = new Map([['oooooooooooooooo', 'LLLLLLLLLLLLLLLL']]);
  const data = { flags: { [CC]: { campaign: { ownershipDefault: 2, defaultTimelineId: 'llllllllllllllll' } } } };
  const canon = canonicalizeLinks(data, L2O);
  assert.equal(canon.flags[CC].campaign.defaultTimelineId, 'oooooooooooooooo');
  assert.equal(localizeLinks(canon, O2L).flags[CC].campaign.defaultTimelineId, 'LLLLLLLLLLLLLLLL');
  assert.equal(data.flags[CC].campaign.defaultTimelineId, 'llllllllllllllll', 'input not mutated');
});

test('canonicalize: a campaign flag without a default timeline passes through', () => {
  const data = { flags: { [CC]: { campaign: { ownershipDefault: 2 } } } };
  assert.deepEqual(canonicalizeLinks(data, new Map()), data);
});

test('resolveFolderFlags: a marked pack folder is authoritative - source replaces target', () => {
  const camp = { [CC]: { campaign: { ownershipDefault: 2 } } };
  assert.deepEqual(resolveFolderFlags({}, camp, false), {}, 'a removed scope is removed');
  assert.deepEqual(resolveFolderFlags(camp, { other: { a: 1 } }, false), camp);
});

test('resolveFolderFlags: a pre-marker (partial) pack folder merges per scope and never removes', () => {
  const camp = { [CC]: { campaign: { ownershipDefault: 2 } } };
  // World B (only a scene-packer stamp) pushes first after the upgrade:
  // the pack gains B's stamp, loses nothing.
  const pack = resolveFolderFlags({ 'scene-packer': { hash: 'B' } }, {}, true);
  assert.deepEqual(pack, { 'scene-packer': { hash: 'B' } });
  // World A pulls that: keeps its campaign, takes the pack's stamp.
  const a = resolveFolderFlags(pack, { 'scene-packer': { hash: 'A' }, ...camp }, true);
  assert.deepEqual(a, { 'scene-packer': { hash: 'B' }, ...camp });
  // World A pushes: the pack now carries the campaign; B pulls it.
  const pack2 = resolveFolderFlags(a, pack, true);
  assert.deepEqual(pack2, a);
  assert.deepEqual(resolveFolderFlags(pack2, { 'scene-packer': { hash: 'B' } }, true), a);
});

test('diffFolderTree: partial pack flags never strip local scopes on pull, and fill the pack on push', () => {
  const base = { id: 'R', parentId: null, name: 'Camp', color: null, sorting: 'a', sort: 0 };
  const local = { ...base, flags: { [CC]: { campaign: { ownershipDefault: 2 } } } };
  const pack = { ...base, flags: {}, flagsPartial: true };
  assert.deepEqual(diffFolderTree([pack], [local]).toUpdate, [], 'pull leaves local alone');
  const push = diffFolderTree([local], [pack]).toUpdate;
  assert.deepEqual(push.map(n => n.flags), [local.flags]);
  assert.deepEqual(diffFolderTree([{ ...base, flags: {} }], [pack]).toUpdate, [], 'a world with nothing to add writes nothing');
});

// --- live import: who imports, duplicate guard (op-87b) ---------------------

test('shouldImportFor: player with create permission imports own picks', () => {
  assert.equal(shouldImportFor({ isGM: false, isSelf: true, ownerIsGM: false, ownerActive: true, ownerCanCreate: true }), true);
});
test('shouldImportFor: player without permission never imports', () => {
  assert.equal(shouldImportFor({ isGM: false, isSelf: true, ownerIsGM: false, ownerActive: true, ownerCanCreate: false }), false);
});
test('shouldImportFor: player never imports for someone else', () => {
  assert.equal(shouldImportFor({ isGM: false, isSelf: false, ownerIsGM: false, ownerActive: true, ownerCanCreate: true }), false);
});
test('shouldImportFor: GM defers to an active owner who can create', () => {
  assert.equal(shouldImportFor({ isGM: true, isSelf: false, ownerIsGM: false, ownerActive: true, ownerCanCreate: true }), false);
});
test('shouldImportFor: GM imports for an offline or permissionless owner', () => {
  assert.equal(shouldImportFor({ isGM: true, isSelf: false, ownerIsGM: false, ownerActive: false, ownerCanCreate: true }), true);
  assert.equal(shouldImportFor({ isGM: true, isSelf: false, ownerIsGM: false, ownerActive: true, ownerCanCreate: false }), true);
});
test('shouldImportFor: GM imports GM-owned copies', () => {
  assert.equal(shouldImportFor({ isGM: true, isSelf: true, ownerIsGM: true, ownerActive: true, ownerCanCreate: true }), true);
});

test('findUnsyncedLookalike: matches trimmed, case-insensitive, unenrolled, same owner', () => {
  const locals = [{ id: 'a1', name: 'thorin  ', enrolled: false, ownedByGateUser: true }];
  assert.equal(findUnsyncedLookalike({ name: 'Thorin', ownerName: 'Dan' }, locals), 'a1');
});
test('findUnsyncedLookalike: ignores enrolled and other-owner actors', () => {
  const locals = [
    { id: 'a1', name: 'Thorin', enrolled: true, ownedByGateUser: true },
    { id: 'a2', name: 'Thorin', enrolled: false, ownedByGateUser: false }
  ];
  assert.equal(findUnsyncedLookalike({ name: 'Thorin', ownerName: 'Dan' }, locals), null);
});
test('findUnsyncedLookalike: GM-owned copy (no ownerName) never matches', () => {
  const locals = [{ id: 'n1', name: 'Goblin Boss', enrolled: false, ownedByGateUser: true }];
  assert.equal(findUnsyncedLookalike({ name: 'Goblin Boss', ownerName: null }, locals), null);
});

// --- link / merge helpers (op-87b) -------------------------------------------

test('mergeForeignFlags keeps local module flags, compendium omnipresence', () => {
  const out = mergeForeignFlags(
    { ddbimporter: { id: 9 }, omnipresence: { id: 'Y' } },
    { omnipresence: { id: 'X' }, dnd5e: { a: 1 } }
  );
  assert.deepEqual(out, { omnipresence: { id: 'X' }, dnd5e: { a: 1 }, ddbimporter: { id: 9 } });
});
test('mergeForeignFlags tolerates missing inputs', () => {
  assert.deepEqual(mergeForeignFlags(undefined, { omnipresence: { id: 'X' } }), { omnipresence: { id: 'X' } });
});
test('keepLocalLinkFlags → decideSyncAction gives push, not conflict', () => {
  const f = keepLocalLinkFlags({ omniId: 'X', ownerName: 'Dan', compSyncedAt: T1, now: T2 });
  assert.equal(f.syncedAt, T1);
  assert.equal(f.id, 'X');
  assert.equal(f.enrolled, true);
  assert.equal(decideSyncAction({ localSyncedAt: f.syncedAt, compSyncedAt: T1, localModifiedAt: f.localModifiedAt }), 'push');
});
test('resolveMerge follows chains', () => {
  assert.equal(resolveMerge('Y', { Y: 'X', X: 'W' }), 'W');
  assert.equal(resolveMerge('Z', { Y: 'X' }), 'Z');
});
test('resolveMerge returns null on a cycle', () => {
  assert.equal(resolveMerge('Y', { Y: 'X', X: 'Y' }), null);
});

// --- merge-request validation: a player may only merge their OWN copies ----

const PACK = {
  Y: { ownerName: 'Dan', mergedInto: null },
  X: { ownerName: 'Dan', mergedInto: null },
  S: { ownerName: 'Sam', mergedInto: null },
  G: { ownerName: null, mergedInto: null },
  Z: { ownerName: 'Dan', mergedInto: 'X' }
};
test('isValidMergeRequest: own Y into own X is valid', () => {
  assert.equal(isValidMergeRequest({ from: 'Y', to: 'X' }, 'Dan', PACK), true);
});
test('isValidMergeRequest: cannot stub another player\'s or a GM-owned copy', () => {
  assert.equal(isValidMergeRequest({ from: 'S', to: 'X' }, 'Dan', PACK), false);
  assert.equal(isValidMergeRequest({ from: 'G', to: 'X' }, 'Dan', PACK), false);
});
test('isValidMergeRequest: target must be the same owner\'s', () => {
  assert.equal(isValidMergeRequest({ from: 'Y', to: 'S' }, 'Dan', PACK), false);
});
test('isValidMergeRequest: rejects missing, self, stubbed, and malformed entries', () => {
  assert.equal(isValidMergeRequest({ from: 'Q', to: 'X' }, 'Dan', PACK), false);
  assert.equal(isValidMergeRequest({ from: 'Y', to: 'Q' }, 'Dan', PACK), false);
  assert.equal(isValidMergeRequest({ from: 'Y', to: 'Y' }, 'Dan', PACK), false);
  assert.equal(isValidMergeRequest({ from: 'Z', to: 'X' }, 'Dan', PACK), false);
  assert.equal(isValidMergeRequest({ from: 'Y', to: 'Z' }, 'Dan', PACK), false);
  assert.equal(isValidMergeRequest(null, 'Dan', PACK), false);
  assert.equal(isValidMergeRequest({ from: 'Y', to: 'X' }, null, PACK), false);
});

// --- picker result shape (op-abq) -------------------------------------------

test('isPickerResult: accepts a real result', () => {
  assert.equal(isPickerResult({ actorIds: [], journalIds: ['a'], folderIds: [], macros: true }), true);
});
test('isPickerResult: rejects the substituted action name, false, null, undefined', () => {
  assert.equal(isPickerResult('cancel'), false);
  assert.equal(isPickerResult(false), false);
  assert.equal(isPickerResult(null), false);
  assert.equal(isPickerResult(undefined), false);
});
test('isPickerResult: rejects a result missing or mangling its lists', () => {
  assert.equal(isPickerResult({}), false);
  assert.equal(isPickerResult({ actorIds: [], journalIds: [] }), false);
  assert.equal(isPickerResult({ actorIds: [], journalIds: [], folderIds: 'x' }), false);
  assert.equal(isPickerResult({ actorIds: {}, journalIds: [], folderIds: [] }), false);
});

// --- folder flags deferred past member import (op-ckb) ----------------------

test('splitFolderFlagsForImport: creation carries only the omnipresence scope, the rest is deferred', () => {
  const own = { id: 'R', enrolled: true };
  const { initial, deferred } = splitFolderFlagsForImport(
    { 'mej-campaign-companion': { campaign: { id: 'c' } }, core: { sheetClass: 'x' }, omnipresence: { stale: true } }, own);
  assert.deepEqual(initial, { omnipresence: own });
  assert.deepEqual(deferred, { 'mej-campaign-companion': { campaign: { id: 'c' } }, core: { sheetClass: 'x' } });
});
test('splitFolderFlagsForImport: no other modules means nothing deferred', () => {
  assert.equal(splitFolderFlagsForImport({}, { id: 'R' }).deferred, null);
  assert.equal(splitFolderFlagsForImport(undefined, { id: 'R' }).deferred, null);
  assert.equal(splitFolderFlagsForImport({ omnipresence: { x: 1 } }, { id: 'R' }).deferred, null);
});
test('splitFolderFlagsForImport: does not mutate or alias its input', () => {
  const flags = { m: { a: { b: 1 } } };
  const { deferred } = splitFolderFlagsForImport(flags, { id: 'R' });
  deferred.m.a.b = 2;
  assert.equal(flags.m.a.b, 1);
});

// --- never push a folder whose flags are still deferred ---------------------

test('deferred subfolder: a local->pack diff against a marked pack folder would strip the other module flags', () => {
  const base = { id: 'S', parentId: 'R', name: 'Sub', color: null, sorting: 'a', sort: 0 };
  const root = { id: 'R', parentId: null, name: 'Camp', color: null, sorting: 'a', sort: 0, flags: {} };
  // Just created locally with only the omnipresence scope: portable flags are {}.
  const local = [root, { ...base, flags: {} }];
  // The marked pack copy still carries the other module's flags.
  const pack = [root, { ...base, flags: { [CC]: { campaign: { id: 'c' } } } }];
  const push = diffFolderTree(local, pack).toUpdate;
  assert.deepEqual(push.map(n => n.id), ['S']);
  assert.deepEqual(push[0].flags, {}, 'premise: the unguarded push rewrites the pack folder flagless');
  // The guard names the folder, so the caller never reaches the diff.
  assert.deepEqual(deferredFoldersInTree(pack, local, new Set(['S'])), ['S']);
  // Once the deferred flags are applied locally the diff is empty and nothing is blocked.
  const applied = [root, { ...base, flags: mergeFolderFlags(pack[1].flags, {}) }];
  assert.deepEqual(diffFolderTree(applied, pack).toUpdate, []);
  assert.deepEqual(deferredFoldersInTree(pack, applied, new Set()), []);
});
test('deferredFoldersInTree: only pending ids that belong to this tree block it', () => {
  const n = id => ({ id, parentId: null, name: id, flags: {} });
  assert.deepEqual(deferredFoldersInTree([n('R'), n('A')], [n('R')], new Set(['X', 'A'])), ['A']);
  assert.deepEqual(deferredFoldersInTree([n('R')], [n('R'), n('B')], new Set(['B'])), ['B']);
  assert.deepEqual(deferredFoldersInTree([n('R')], [n('R')], new Set(['X'])), []);
  assert.deepEqual(deferredFoldersInTree([n('R')], [n('R')], undefined), []);
});

// --- per-id push chains (op-5cc) --------------------------------------------

test('runChained: tasks for one key run one after another, in call order', async () => {
  const chains = new Map();
  const log = [];
  const task = (name, ms) => async () => { log.push(`start ${name}`); await new Promise(r => setTimeout(r, ms)); log.push(`end ${name}`); return name; };
  const results = await Promise.all([
    runChained(chains, 'k', task('a', 20)), runChained(chains, 'k', task('b', 1)), runChained(chains, 'k', task('c', 1))
  ]);
  assert.deepEqual(results, ['a', 'b', 'c']);
  assert.deepEqual(log, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
});
test('runChained: different keys do not wait for each other', async () => {
  const chains = new Map();
  const log = [];
  const slow = runChained(chains, 'k1', async () => { await new Promise(r => setTimeout(r, 30)); log.push('slow'); });
  await runChained(chains, 'k2', async () => { log.push('fast'); });
  await slow;
  assert.deepEqual(log, ['fast', 'slow']);
});
test('runChained: a failed task rejects its own caller only and the chain continues', async () => {
  const chains = new Map();
  const first = runChained(chains, 'k', async () => { throw new Error('boom'); });
  const second = runChained(chains, 'k', async () => 'ok');
  await assert.rejects(first, /boom/);
  assert.equal(await second, 'ok');
});
test('runChained: the map is emptied when the chain drains', async () => {
  const chains = new Map();
  await Promise.all([runChained(chains, 'k', async () => 1), runChained(chains, 'k', async () => 2)]);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(chains.size, 0);
});
