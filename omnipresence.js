import { SyncRegistry } from './scripts/sync-registry.js';
import { SyncEngine } from './scripts/sync-engine.js';
import { MacroSync } from './scripts/macro-sync.js';
import { JournalSync } from './scripts/journal-sync.js';
import { registerContextMenu, registerJournalContextMenu, registerFolderContextMenu } from './scripts/context-menu.js';
import { FolderSync } from './scripts/folder-sync.js';
import { OmnipresenceDashboard } from './scripts/gm-dashboard.js';
import { registerUserConfigInjection } from './scripts/user-config.js';
import { LinkRewriter } from './scripts/link-rewriter.js';
import { Onboarding } from './scripts/onboarding.js';
import { runLoginReconcile } from './scripts/reconcile.js';
import { FolderDirectory } from './scripts/folder-directory.js';
import { drainPendingMerges } from './scripts/link-actor.js';
import { unlockPacks, hidePacksFromPlayers } from './scripts/pack-ownership.js';
import { Bindings } from './scripts/bindings.js';
import { CrossEngine } from './scripts/cross/cross-engine.js';
import { registerCrossBadge } from './scripts/cross/badge.js';
import { resolveOwningActor } from './scripts/sync-logic.js';

Hooks.once('init', () => {
  SyncRegistry.register();
  Bindings.register();
  CrossEngine.registerSettings();
  registerCrossBadge();
  MacroSync.registerSettings();

  game.settings.registerMenu('omnipresence', 'dashboard', {
    name: 'OMNIPRESENCE.settings.dashboard.name',
    label: 'OMNIPRESENCE.settings.dashboard.label',
    hint: 'OMNIPRESENCE.settings.dashboard.hint',
    icon: 'fas fa-link',
    type: OmnipresenceDashboard,
    restricted: false
  });

  registerUserConfigInjection();
  FolderDirectory.register();
});

Hooks.once('ready', async () => {
  if (game.user.isGM) {
    try {
      await unlockPacks();
    } catch (err) {
      console.error('Omnipresence | pack unlock failed', err);
    }
    // A per-world override would put every world's synced content back in
    // players' Compendium sidebar: hide the packs again.
    try {
      await hidePacksFromPlayers();
    } catch (err) {
      console.error('Omnipresence | pack ownership check failed', err);
    }
    // The cross-system index must be loaded first: the bind guard refuses every
    // auto-bind until it can say which ids a pair record references.
    try {
      await CrossEngine.loadIndex();
    } catch (err) {
      console.error('Omnipresence | link index failed to load; auto-binding stays refused', err);
    }
    try {
      // Active GM: bind each shared copy to its local document (built from
      // this world's documents on the first login after the upgrade) before
      // anything below pushes.
      await Bindings.init();
    } catch (err) {
      console.error('Omnipresence | binding setup failed', err);
    }
  }
  // Folder sync is explicit per world since 0.9.0: users whose folders were
  // admitted by the old "every folder" rule keep the ones already here.
  try {
    await FolderSync.upgradeFolderSelections();
  } catch (err) {
    console.error('Omnipresence | folder selection upgrade failed', err);
  }

  // First-sync consent gate: on a user's first contact with this world, hold
  // all sync/import until they choose what to sync (opt-in). Existing worlds
  // are detected and back-filled silently, returning true. A dismissed prompt
  // returns false — skip sync this session and re-ask next login.
  // Merge stubs players queued while no GM was online: write them before the
  // reconcile, so this login already follows the redirects.
  try {
    await drainPendingMerges();
  } catch (err) {
    console.error('Omnipresence | pending merge drain failed', err);
  }

  // Cross-system links: a no-op unless this is Foundry 14+ on a supported system.
  try {
    await CrossEngine.init();
  } catch (err) {
    console.error('Omnipresence | cross-system setup failed', err);
  }

  const proceed = await Onboarding.ensureOnboarded();
  if (proceed) {
    try {
      await runLoginReconcile();
    } catch (err) {
      console.error('Omnipresence | login reconcile failed', err);
    }
  }

  // Stale bindings go only now: the pending folder deletes a player queued are
  // materialized by the reconcile above, and they read the bindings.
  if (game.user.isGM) {
    try {
      await Bindings.sweepDeletedBindings();
    } catch (err) {
      console.error('Omnipresence | removing stale bindings failed', err);
    }
  }

  // Publish linked sides only now: the reconcile above may have pulled newer
  // same-system state, and its failure must not stop this.
  try {
    await CrossEngine.publishStale();
  } catch (err) {
    console.error('Omnipresence | refreshing published state failed', err);
  }

  // A linked character waiting to be created in this world (not awaited: it is a prompt).
  CrossEngine.offerPending().catch(err => console.error('Omnipresence | pending link offer failed', err));

  // Phase 2 of login link rewriting: every enrolled doc now exists locally
  // (imports above are done), so canonical omnipresence ids that could not
  // resolve at pull time — targets imported after the linking doc, or in an
  // earlier session — heal now.
  await LinkRewriter.localizeAll();

  // Phase 2b: mirror map pins once every journal/scene that will exist this
  // session does — heals pins whose targets arrived after the journal's pull.
  await JournalSync.applyAllPins();

  // "Shared from other worlds" reflects this login's imports.
  FolderDirectory.refresh();

  // Cancel (never flush) pending debounced pushes when the page goes away —
  // a timer firing into the world-teardown window produces partial pack
  // writes. Cancellation is synchronous and lossless: the edits are already
  // dirty-marked and push at the next login. (The inverse — flushing on
  // unload — was removed in v0.0.3 for racing shutdown.)
  window.addEventListener('beforeunload', () => {
    SyncEngine.cancelPending();
    JournalSync.cancelPending();
    MacroSync.cancelPending();
    FolderSync.cancelPending();
    CrossEngine.cancelPending();
  });
});

// Compendium copies fire the same document hooks as world docs (our own pack
// writes included). Every handler below must ignore pack docs (`doc.pack`), or
// a GM push feeds back on itself: the pack copy gets marked dirty and
// re-pushed onto itself — stale-cache resurrection, ownerName wiped (its
// ownership is stripped), and endless debounced churn.
Hooks.on('updateActor', (actor, changes, options, userId) => {
  if (options?.omnipresenceInternal) return;
  if (actor.pack) return;
  if (!SyncRegistry.isEnrolled(actor)) return;
  if (!SyncRegistry.isActorSyncEnabled(userId)) return;
  if (userId === game.user.id) SyncEngine.trackLocalModification(actor);
  // One automatic pusher per world (#7): every GM client sees this hook.
  if (SyncRegistry.isPusher()) SyncEngine.debouncedPush(actor);
});

// Deleting an enrolled actor is deliberately NOT an unenroll (README, Notes):
// the pack copy stays and the actor is re-imported at the next login, so an
// accidental delete recovers. Unenrolling here would also strip the owner's
// allow-list entry and block that re-import for good. (An earlier version
// called unenroll from this hook; it silently rejected because the document
// was already gone, which is the only reason the contract held — op-74f.)
// Folder members are the exception and are handled in deleteJournalEntry.
Hooks.on('deleteActor', (actor, _options, _userId) => {
  // Only the binding goes (active GM, internal deletes included): the shared copy
  // stays. No other handler reads an actor's binding after its delete.
  Bindings.dropBindingOf(actor)
    .catch(err => console.error('Omnipresence | removing the binding of a deleted actor failed', err));
});

// Foundry's Duplicate (and a hand import) copies every flag, so the new actor
// would carry a sync id bound to the original: the active GM clears it.
Hooks.on('createActor', (actor, options, _userId) => {
  Bindings.clearInheritedId(actor, options)
    .catch(err => console.error('Omnipresence | createActor handling failed', err));
});

// v13 renamed directory context-menu hooks to get{DocumentName}ContextOptions;
// the v12 name (getActorDirectoryEntryContext) no longer fires. The callback
// receives (application, entryOptions) — the entry element passed to each
// option's condition/callback is a native HTMLElement, which getDocumentId
// already handles.
Hooks.on('getActorContextOptions', (directory, entryOptions) => {
  registerContextMenu(entryOptions);
});

// Embedded-document changes (inventory, spells, features, effects, and effects
// nested on items) do not fire updateActor — route them to the owning actor.
// create/delete hooks fire (doc, options, userId); update fires
// (doc, changes, options, userId), so userId arrives in different positions.
const onEmbeddedCreateDelete = (doc, options, userId) =>
  SyncEngine.handleEmbeddedChange(doc, options, userId);
const onEmbeddedUpdate = (doc, changes, options, userId) =>
  // changes unused — the whole actor is pushed, not a delta.
  SyncEngine.handleEmbeddedChange(doc, options, userId);

for (const hook of ['createItem', 'deleteItem', 'createActiveEffect', 'deleteActiveEffect']) {
  Hooks.on(hook, onEmbeddedCreateDelete);
}
for (const hook of ['updateItem', 'updateActiveEffect']) {
  Hooks.on(hook, onEmbeddedUpdate);
}

// Cross-system links publish a side's state from the active GM's client.
// Independent of same-system enrollment; module-internal writes are skipped.
Hooks.on('updateActor', (actor, _changes, options, _userId) => {
  CrossEngine.onActorChange(actor, options);
});
const onCrossEmbeddedCreateDelete = (doc, options, _userId) =>
  CrossEngine.onActorChange(resolveOwningActor(doc), options);
const onCrossEmbeddedUpdate = (doc, _changes, options, _userId) =>
  CrossEngine.onActorChange(resolveOwningActor(doc), options);
for (const hook of ['createItem', 'deleteItem', 'createActiveEffect', 'deleteActiveEffect']) {
  Hooks.on(hook, onCrossEmbeddedCreateDelete);
}
for (const hook of ['updateItem', 'updateActiveEffect']) {
  Hooks.on(hook, onCrossEmbeddedUpdate);
}

Hooks.on('updateMacro', (macro, _changes, options, _userId) => {
  if (options?.omnipresenceInternal) return;
  if (macro.pack) return;
  MacroSync.handleMacroChange(macro);
});

Hooks.on('updateUser', (user, changes, options, _userId) => {
  if (options?.omnipresenceInternal) return;
  if (!changes.hotbar) return;
  MacroSync.handleHotbarChange(user);
});

// A player queued a folder mark/unmark or a member delete while this GM is
// connected: honour it now instead of at the next login. Pending writes are
// deliberately NOT omnipresenceInternal so this fires; the GM's own clears
// use `-=` keys (null values) and an empty array, which do not match here.
Hooks.on('updateUser', (_user, changes, _options, _userId) => {
  if (!game.user.isGM) return;
  const omni = changes.flags?.omnipresence;
  if (!omni) return;
  const hasPendingRoot = Object.values(omni.pendingRoots ?? {}).some(v => v && typeof v === 'object');
  const hasPendingDelete = Array.isArray(omni.pendingDeletes) && omni.pendingDeletes.length > 0;
  if (hasPendingRoot || hasPendingDelete) FolderSync.materializePending().catch(err => console.error('Omnipresence | pending folder materialize failed', err));
});

// A user's synced-document selection changed (onboarding picker, Manage
// dialog): import their newly picked documents now, not at the next GM login.
// The owner's own client imports what it may create (shouldImportFor); the
// designated GM imports the rest, plus folder picks (players can't create
// folders). Import only — unchecking never deletes or unenrolls here.
//
// Every selection write carries the whole selection (folderIds included), so
// the folder reconcile — a full tree pass — runs only when another user's
// folder list ACTUALLY changed (a GM's own picks reconcile via the Manage
// save path). lastFolderIds is seeded at ready.
const lastFolderIds = new Map(); // userId → JSON of folderIds
const folderKey = ids => JSON.stringify(Array.isArray(ids) ? [...ids].sort() : ids ?? null);
Hooks.once('ready', () => {
  for (const u of game.users) lastFolderIds.set(u.id, folderKey(SyncRegistry.getSelection(u.id).folderIds));
});
Hooks.on('updateUser', (user, changes, _options, _userId) => {
  const selection = changes.flags?.omnipresence?.selection;
  if (!selection) return;
  const isSelf = user.id === game.user.id;
  const isDesignatedGM = FolderSync._isResponsibleGM();
  const key = folderKey(SyncRegistry.getSelection(user.id).folderIds);
  const foldersChanged = lastFolderIds.has(user.id) && lastFolderIds.get(user.id) !== key;
  lastFolderIds.set(user.id, key);
  if (!isSelf && !isDesignatedGM) return;
  const log = what => err => console.error(`Omnipresence | live ${what} import failed`, err);
  (async () => {
    await SyncEngine.importMissing({ forUserId: user.id }).catch(log('actor'));
    await JournalSync.importMissing({ forUserId: user.id }).catch(log('journal'));
    if (isDesignatedGM && !isSelf && foldersChanged) await FolderSync.reconcileFolders().catch(log('folder'));
    FolderDirectory.refresh();
  })();
});

// A player queued a merge stub (they linked an already-synced duplicate to
// its original): the connected GM writes it now. The GM's own clear is an
// empty array, which does not match; a non-empty remainder (queued mid-drain)
// does, and the drain coalesces it into one more pass.
Hooks.on('updateUser', (_user, changes, _options, _userId) => {
  const pending = changes.flags?.omnipresence?.pendingMerges;
  if (!Array.isArray(pending) || pending.length === 0) return;
  drainPendingMerges().catch(err => console.error('Omnipresence | pending merge drain failed', err));
});

Hooks.on('updateJournalEntry', (journal, changes, options, userId) => {
  if (options?.omnipresenceInternal) return;
  if (journal.pack) return;
  // Folder membership first: a move into/out of a synced folder enrolls or
  // unenrolls, and the ordinary dirty-mark/push below must see that state.
  if ('folder' in changes) {
    FolderSync.handleMemberMove(journal, changes, options, userId)
      .catch(err => console.error('Omnipresence | updateJournalEntry (folder) handling failed', err));
  }
  if (!SyncRegistry.isEnrolled(journal)) return;
  if (!SyncRegistry.isJournalSyncEnabled(userId)) return;
  if (userId === game.user.id) JournalSync.trackLocalModification(journal);
  if (SyncRegistry.isPusher()) JournalSync.debouncedPush(journal);
});

Hooks.on('deleteJournalEntry', (journal, options, userId) => {
  if (journal.pack) return; // deleting a pack copy must not unenroll the world doc
  // Folder members: tombstone + pack delete (or a pending record for a GM).
  // The binding is dropped only once that handler has finished (it authorizes
  // the pack removal with the binding), whether it succeeded or failed.
  const handled = journal.getFlag('omnipresence', 'viaFolder')
    ? FolderSync.handleMemberDelete(journal, options, userId)
      .catch(err => console.error('Omnipresence | deleteJournalEntry handling failed', err))
    : Promise.resolve();
  handled
    .finally(() => Bindings.dropBindingOf(journal))
    .catch(err => console.error('Omnipresence | removing the binding of a deleted journal failed', err));
  // Individually enrolled journals keep the re-import contract (see deleteActor).
});

// Page changes don't fire updateJournalEntry — route them to the owning journal.
// create/delete fire (doc, options, userId); update fires (doc, changes, options, userId).
const onPageCreateDelete = (doc, options, userId) =>
  JournalSync.handlePageChange(doc, options, userId);
const onPageUpdate = (doc, _changes, options, userId) =>
  JournalSync.handlePageChange(doc, options, userId);

for (const hook of ['createJournalEntryPage', 'deleteJournalEntryPage']) {
  Hooks.on(hook, onPageCreateDelete);
}
Hooks.on('updateJournalEntryPage', onPageUpdate);

// Map-pin changes (scene Note docs) don't fire journal hooks — route them to
// the journal the pin points at. create/delete fire (doc, options, userId);
// update fires (doc, changes, options, userId).
const onNoteCreateDelete = (doc, options, userId) =>
  JournalSync.handleNoteChange(doc, options, userId);
const onNoteUpdate = (doc, _changes, options, userId) =>
  JournalSync.handleNoteChange(doc, options, userId);
for (const hook of ['createNote', 'deleteNote']) {
  Hooks.on(hook, onNoteCreateDelete);
}
Hooks.on('updateNote', onNoteUpdate);

Hooks.on('getJournalEntryContextOptions', (_directory, entryOptions) => {
  registerJournalContextMenu(entryOptions);
});

// --- Journal folder sync -----------------------------------------------------
// Folder hooks: create/delete fire (doc, options, userId); update fires
// (doc, changes, options, userId). preDeleteFolder captures the subtree before
// Foundry removes or moves it, because deleteFolder fires too late to see it.
Hooks.on('getFolderContextOptions', (_directory, entryOptions) => {
  registerFolderContextMenu(entryOptions);
});
Hooks.on('createFolder', (folder, options, userId) =>
  FolderSync.handleFolderCreate(folder, options, userId)
    .catch(err => console.error('Omnipresence | createFolder handling failed', err)));
Hooks.on('updateFolder', (folder, changes, options, userId) =>
  FolderSync.handleFolderUpdate(folder, changes, options, userId)
    .catch(err => console.error('Omnipresence | updateFolder handling failed', err)));
Hooks.on('preDeleteFolder', (folder, options, userId) =>
  FolderSync.capturePreDelete(folder, options, userId));
Hooks.on('deleteFolder', (folder, options, userId) =>
  FolderSync.handleFolderDelete(folder, options, userId)
    .catch(err => console.error('Omnipresence | deleteFolder handling failed', err))
    // After the bulk handler: "Delete All" reads the members' captured binding state.
    .finally(() => Bindings.dropBindingOf(folder))
    .catch(err => console.error('Omnipresence | removing the binding of a deleted folder failed', err)));
// A journal created inside a synced folder joins the sync (the single-journal
// path never enrolled on create; this fires only for folder members). First,
// a Duplicate's inherited sync id is cleared (see createActor), so a copy made
// inside a synced folder enrolls under a fresh id instead of the original's.
Hooks.on('createJournalEntry', (journal, options, userId) =>
  Bindings.clearInheritedId(journal, options)
    .then(() => FolderSync.handleMemberCreate(journal, options, userId))
    .catch(err => console.error('Omnipresence | createJournalEntry handling failed', err)));

// A player's client imports, links and follows merges, but only a GM can
// write bindings: the active GM binds the player's own shared characters and
// journals once the id, enrollment and synced list have settled (Bindings.adopt).
// Internal writes count too — a player's import and re-key are internal.
const adoptIfUnbound = (doc, userId) => {
  if (doc.pack || userId === game.user.id || !SyncRegistry.isPusher()) return;
  if (!doc.getFlag('omnipresence', 'id') || Bindings.isBoundTo(doc)) return;
  Bindings.scheduleAdopt();
};
for (const hook of ['createActor', 'updateActor', 'createJournalEntry', 'updateJournalEntry']) {
  Hooks.on(hook, (doc, ...rest) => adoptIfUnbound(doc, rest[rest.length - 1]));
}
Hooks.on('updateUser', (_user, changes, _options, userId) => {
  if (!changes.flags?.omnipresence?.selection || userId === game.user.id) return;
  Bindings.scheduleAdopt();
});
