import { SyncRegistry } from './sync-registry.js';
// Used only inside methods (pack ids), so the import cycle with these is safe.
import { SyncEngine } from './sync-engine.js';
import { JournalSync } from './journal-sync.js';
import {
  decidePushBinding, buildBindings, resolveDuplicateBindings, pullAllowed, mergeDuplicateRecord, pushRefusalRecord,
  markUpgradeDuplicates, duplicateHints, staleBindingRecord, adoptAllowed, staleBindingIds, bindingDroppedOnDelete, snapshotForUnknownBuild, recoverSnapshotPlan, needsGmRecord
} from './security-logic.js';

// The sync flags a detached document loses: without its omni id it is an
// ordinary local document again, and enrolling it later stamps a fresh id
// (SyncRegistry.enroll only creates one when the flag is missing).
const DETACH_FLAGS = ['id', 'enrolled', 'viaFolder', 'wasIndividual', 'pendingEnter', 'pendingRemove'];

/**
 * Shared-copy bindings (#1, #2, #6): which local document in THIS world may
 * write each shared copy, by omni id. Flags on a document are writable by
 * its owner, so `flags.omnipresence.id` alone proves nothing; the binding
 * lives in a world setting only a GM can write.
 */
export class Bindings {
  static SETTING = 'bindings';
  static BUILT = 'bindingsBuilt';
  static DUPLICATES = 'bindingDuplicates';
  // GM-only: the carriers a first build could not bind because the link index was unavailable.
  static SNAPSHOT = 'bindingSnapshot';
  static PACK_REMOVALS = 'pendingPackRemovals';

  // Pending writes, visible to get() before the setting round-trips, and the
  // queue that serializes read-modify-write so parallel pushes (Force Sync
  // All) never drop each other's binding.
  static _pending = {};

  // Guards other layers register (the cross-system links do): fn(omniId) -> true
  // forbids binding that id automatically. bindings.js knows nothing about who
  // registers; a guard that throws forbids (fail closed).
  static _guards = [];

  static registerBindGuard(fn) {
    this._guards.push(fn);
  }

  // Each guard may also say whether it can answer at all: fn() -> 'unknown'
  // while it cannot (it then forbids every id), anything else otherwise.
  static _guardStates = [];

  static registerGuardState(fn) {
    this._guardStates.push(fn);
  }

  /** Whether any registered guard cannot answer yet (a throwing one counts as unable). */
  static _guardUnknown() {
    return this._guardStates.some(fn => {
      try { return fn() === 'unknown'; } catch { return true; }
    });
  }

  /** Whether a registered guard forbids auto-binding `omniId`. Link flows and GM imports bind directly and never ask. */
  static _forbidsAutoBind(omniId) {
    return this._guards.some(guard => {
      try { return !!guard(omniId); } catch (err) { console.error('Omnipresence | bind guard failed, refusing', err); return true; }
    });
  }
  static _writes = Promise.resolve();

  static register() {
    game.settings.register('omnipresence', this.SETTING, {
      name: 'Shared copy bindings', scope: 'world', config: false, type: Object, default: {}
    });
    game.settings.register('omnipresence', this.BUILT, {
      name: 'Shared copy bindings built', scope: 'world', config: false, type: Boolean, default: false
    });
    game.settings.register('omnipresence', this.SNAPSHOT, {
      name: 'First-build carrier snapshot', scope: 'world', config: false, type: Array, default: []
    });
    game.settings.register('omnipresence', this.DUPLICATES, {
      name: 'Duplicate sync ids', scope: 'world', config: false, type: Object, default: {}
    });
    // GM-only retry queue for folder-member pack removals that failed: a world
    // setting players cannot write, unlike a flag on a journal they own.
    game.settings.register('omnipresence', this.PACK_REMOVALS, {
      name: 'Pending pack removals', scope: 'world', config: false, type: Array, default: []
    });
  }

  static getAll() {
    return { ...(game.settings.get('omnipresence', this.SETTING) ?? {}), ...this._pending };
  }

  static get(omniId) {
    return omniId ? this.getAll()[omniId] ?? null : null;
  }

  /** Whether `doc` is the document its omni id is bound to here. */
  static isBoundTo(doc) {
    const b = this.get(doc.getFlag('omnipresence', 'id'));
    return !!b && b.type === doc.documentName && b.id === doc.id;
  }

  /**
   * The pull rule for `doc` whose shared copy exists, used by every path that
   * writes a shared copy into a local document (login reconcile, the pulls
   * in SyncEngine/JournalSync, the pin heal). When refused, warn and — the
   * active GM only: players cannot write world settings, and a second GM
   * would race it — list the id in the dashboard's duplicates section.
   */
  static async mayPull(doc) {
    const omniId = doc.getFlag('omnipresence', 'id');
    const ok = pullAllowed({
      bindingsBuilt: !!game.settings.get('omnipresence', this.BUILT),
      binding: this.get(omniId), docId: doc.id, docType: doc.documentName
    });
    if (ok) return true;
    if (await this.adopt(doc)) return true;
    console.warn(
      `Omnipresence | refusing to sync ${doc.documentName} "${doc.name}" (${doc.id}) from its shared copy: ` +
      `its sync id ${omniId} is not bound to it here.`
    );
    if (SyncRegistry.isPusher() && !this.get(omniId)) {
      await this._recordDuplicate(omniId, [{ type: doc.documentName, id: doc.id }, { type: 'SharedCopy', id: omniId }]);
    }
    return false;
  }

  /** GM only. Apply `entries` ({omniId: {type, id}}) to the setting, one write at a time. */
  static _write(entries) {
    if (!game.user.isGM || !Object.keys(entries).length) return Promise.resolve();
    Object.assign(this._pending, entries);
    const run = this._writes.then(async () => {
      const next = { ...(game.settings.get('omnipresence', this.SETTING) ?? {}), ...entries };
      try {
        await game.settings.set('omnipresence', this.SETTING, next);
      } catch (err) {
        // Never proceed on a binding that was not saved.
        for (const key of Object.keys(entries)) {
          if (this._pending[key] === entries[key]) delete this._pending[key];
        }
        throw err;
      }
      for (const key of Object.keys(entries)) {
        if (this._pending[key] === entries[key]) delete this._pending[key];
      }
    });
    this._writes = run.catch(err => console.error('Omnipresence | binding write failed', err));
    return run;
  }

  /**
   * GM only: drop the binding of an id the caller generated itself (a failed
   * or claimed cross-system creation). Runs in the same serialized queue as
   * every other binding write, so a bind queued around it is never lost.
   * A no-op when the id is not bound.
   */
  static unbind(omniId) {
    if (!game.user.isGM || !omniId) return Promise.resolve();
    const run = this._writes.then(async () => {
      delete this._pending[omniId];
      const all = { ...(game.settings.get('omnipresence', this.SETTING) ?? {}) };
      if (!(omniId in all)) return;
      delete all[omniId];
      await game.settings.set('omnipresence', this.SETTING, all);
    });
    this._writes = run.catch(err => console.error('Omnipresence | binding removal failed', err));
    return run;
  }

  /**
   * GM only: drop several bindings in ONE write, through the same serialized
   * queue. Ids that are not bound are ignored.
   * @returns {Promise<number>} how many bindings were removed
   */
  static unbindMany(omniIds) {
    if (!game.user.isGM || !omniIds?.length) return Promise.resolve(0);
    let removed = 0;
    const run = this._writes.then(async () => {
      for (const id of omniIds) delete this._pending[id];
      const all = { ...(game.settings.get('omnipresence', this.SETTING) ?? {}) };
      for (const id of omniIds) {
        if (id in all) { delete all[id]; removed += 1; }
      }
      if (removed) await game.settings.set('omnipresence', this.SETTING, all);
      return removed;
    });
    this._writes = run.catch(err => console.error('Omnipresence | binding removal failed', err));
    return run;
  }

  /** Whether a debounced or running push still holds `doc` (it would read the binding after the delete). */
  static _pushPending(doc) {
    const engine = doc.documentName === 'Actor' ? SyncEngine : doc.documentName === 'JournalEntry' ? JournalSync : null;
    if (!engine) return false;
    const omniId = doc.getFlag?.('omnipresence', 'id');
    return !!engine._timers?.has(doc.id) || (!!omniId && !!engine._pushChains?.has(omniId));
  }

  /** Whether another local Actor, JournalEntry or Folder (not `except`) carries `omniId`. */
  static _carriedElsewhere(omniId, except = null) {
    return this._carriers().some(c => c.omniId === omniId && !(except && c.type === except.type && c.id === except.id));
  }

  /**
   * Active GM, delete hooks (also for the module's own internal deletes): drop
   * the binding that names exactly this deleted Actor, JournalEntry or Folder.
   * Found by the binding's own type and id, never by the document's flag,
   * which its owner could have rewritten.
   *
   * Call it only AFTER every handler of that delete has finished its
   * authorization and pack work (success or failure): they read the binding.
   * The binding stays (the login sweep removes it) when another document still
   * carries the id, when a pair record references the id, and when a push of
   * the deleted document is still pending or running. Unenrolling never comes
   * through here: the document still exists and still owns its id.
   */
  static async dropBindingOf(doc) {
    if (!doc || doc.pack || !SyncRegistry.isPusher()) return;
    if (this._pushPending(doc)) return;
    const self = { type: doc.documentName, id: doc.id };
    const ids = Object.entries(this.getAll())
      .filter(([omniId, binding]) => bindingDroppedOnDelete({
        binding, docType: doc.documentName, docId: doc.id,
        keep: this._forbidsAutoBind(omniId), otherCarrier: this._carriedElsewhere(omniId, self)
      }))
      .map(([omniId]) => omniId);
    await this.unbindMany(ids);
  }

  /**
   * Active GM, at login (after the pending folder deletes are materialized):
   * drop every binding whose document no longer exists in this world, in one
   * write. Kept: a pair-referenced id, an id another document still carries
   * (_recordStaleBindings lists it for "Keep this one"), a binding of a type
   * that cannot be checked, and a binding whose document exists (even without
   * the id: that case is listed too).
   */
  static async sweepDeletedBindings() {
    if (!SyncRegistry.isPusher()) return 0;
    const carried = new Set(this._carriers().map(c => c.omniId));
    const ids = staleBindingIds(
      this.getAll(), (type, id) => !!this._lookup(type, id),
      omniId => this._forbidsAutoBind(omniId), omniId => carried.has(omniId)
    );
    const removed = await this.unbindMany(ids);
    if (removed) console.info(`Omnipresence | removed ${removed} binding(s) of documents that no longer exist.`);
    return removed;
  }

  /** Bind `doc` as the owner of its omni id here (a GM import, or a new enrollment's first push). */
  static bind(doc) {
    const omniId = doc.getFlag('omnipresence', 'id');
    if (!omniId) return Promise.resolve();
    return this._write({ [omniId]: { type: doc.documentName, id: doc.id } });
  }

  /**
   * Active GM: bind `doc` on its player's behalf when it is that player's own
   * shared character (adoptAllowed). A player's client imports, links and
   * follows merges but cannot write bindings; without this those documents
   * would never sync. Drops the id's duplicates record once bound.
   * @returns {Promise<boolean>} whether `doc` is now bound to its id
   */
  static async adopt(doc) {
    if (!SyncRegistry.isPusher()) return false;
    if (doc.documentName !== 'Actor' && doc.documentName !== 'JournalEntry') return false;
    const omniId = doc.getFlag('omnipresence', 'id');
    if (!omniId) return false;
    if (this.isBoundTo(doc)) return true;
    const binding = this.get(omniId);
    const boundDoc = binding ? this._lookup(binding.type, binding.id) : null;
    const isActor = doc.documentName === 'Actor';
    const comp = isActor
      ? await SyncEngine._getCompendiumActor(omniId)
      : await JournalSync._getCompendiumJournal(omniId);
    const ownerName = comp?.getFlag('omnipresence', 'ownerName') ?? null;
    const user = ownerName ? SyncRegistry.gateUser(ownerName) : null;
    const owns = !!user && doc.ownership?.[user.id] === CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER;
    const ok = adoptAllowed({
      binding,
      boundDocCarriesId: boundDoc?.getFlag('omnipresence', 'id') === omniId,
      copy: { exists: !!comp, ownerName, mergedInto: comp?.getFlag('omnipresence', 'mergedInto') ?? null },
      docOwner: owns ? { name: user.name, isGM: user.isGM } : null,
      selected: !!user && SyncRegistry.isDocSelected(user.id, isActor ? 'actor' : 'journal', omniId),
      enrolled: SyncRegistry.isEnrolled(doc),
      otherCarrier: this._carriers().some(c => c.omniId === omniId && !(c.type === doc.documentName && c.id === doc.id)),
      forbidden: this._forbidsAutoBind(omniId)
    });
    if (!ok) return false;
    await this.bind(doc);
    const recorded = game.settings.get('omnipresence', this.DUPLICATES) ?? {};
    if (omniId in recorded) {
      const { [omniId]: _, ...rest } = recorded;
      await game.settings.set('omnipresence', this.DUPLICATES, rest);
    }
    console.info(`Omnipresence | bound ${doc.documentName} "${doc.name}" (${doc.id}) to ${omniId} for ${user.name}.`);
    return true;
  }

  /** Active GM: adopt every unbound Actor/JournalEntry carrying an omni id. */
  static async adoptAll() {
    if (!SyncRegistry.isPusher() || !game.settings.get('omnipresence', this.BUILT)) return;
    for (const doc of [...game.actors, ...game.journal]) {
      if (!doc.getFlag('omnipresence', 'id') || this.isBoundTo(doc)) continue;
      try {
        await this.adopt(doc);
      } catch (err) {
        console.error('Omnipresence | binding a player\'s document failed for', doc.name, err);
      }
    }
  }

  static _adoptTimer = null;
  /**
   * Active GM: run adoptAll shortly. Called from the create/update hooks and
   * when a player's synced list changes — the order in which a player's
   * client writes the id, the enrollment and the list varies by path, so one
   * pass after they settle sees all three.
   */
  static scheduleAdopt() {
    if (!SyncRegistry.isPusher()) return;
    clearTimeout(this._adoptTimer);
    this._adoptTimer = setTimeout(() => {
      this._adoptTimer = null;
      this.adoptAll().catch(err => console.error('Omnipresence | adopting player documents failed', err));
    }, 500);
  }

  /** The push check: may `doc` write (or delete) the shared copy of its omni id? */
  static async authorizePush(doc, copyExists) {
    const omniId = doc.getFlag('omnipresence', 'id');
    const others = this._carriers().filter(c => c.omniId === omniId && !(c.type === doc.documentName && c.id === doc.id));
    const decision = decidePushBinding({
      binding: this.get(omniId), docType: doc.documentName, docId: doc.id, copyExists,
      otherCarrier: others.length > 0,
      forbidden: this._forbidsAutoBind(omniId)
    });
    if (decision === 'proceed') return true;
    if (decision === 'bind') {
      await this.bind(doc);
      return true;
    }
    if (await this.adopt(doc)) return true;
    const record = pushRefusalRecord({
      omniId, bound: !!this.get(omniId), copyExists,
      doc: { type: doc.documentName, id: doc.id }, others,
      forbidden: this._forbidsAutoBind(omniId)
    });
    if (record) await this._recordDuplicate(omniId, record);
    console.warn(
      `Omnipresence | refusing to sync ${doc.documentName} "${doc.name}" (${doc.id}): ` +
      `its sync id ${omniId} belongs to another document. If both are legitimate copies, ` +
      'remove one from sync in the Omnipresence dashboard.'
    );
    return false;
  }

  /**
   * GM only: list an unbound id for the dashboard and resolveDuplicates.
   * Merges into an existing record, so a SharedCopy marker is never dropped.
   * @param {string} omniId
   * @param {Array<{type: string, id: string}>} docs
   */
  static async _recordDuplicate(omniId, docs) {
    if (!game.user.isGM) return;
    const recorded = { ...(game.settings.get('omnipresence', this.DUPLICATES) ?? {}) };
    const merged = mergeDuplicateRecord(recorded[omniId], docs);
    if (JSON.stringify(merged) === JSON.stringify(recorded[omniId])) return;
    recorded[omniId] = merged;
    await game.settings.set('omnipresence', this.DUPLICATES, recorded);
  }

  /** Every local document carrying an omni id, as binding carriers. */
  static _carriers() {
    const out = [];
    const add = (doc, type, enrolled) => {
      const omniId = doc.getFlag('omnipresence', 'id');
      if (omniId) out.push({ omniId, type, id: doc.id, enrolled });
    };
    for (const a of game.actors) add(a, 'Actor', SyncRegistry.isEnrolled(a));
    for (const j of game.journal) add(j, 'JournalEntry', SyncRegistry.isEnrolled(j));
    // Synced folders are structural: they count as enrolled while they exist.
    for (const f of game.folders) if (f.type === 'JournalEntry') add(f, 'Folder', true);
    return out;
  }

  /**
   * Active GM, at ready: build the bindings from this world's documents on
   * the first login after the upgrade, then settle recorded duplicates.
   */
  static async init() {
    if (!SyncRegistry.isPusher()) return;
    const built = !game.settings.get('omnipresence', this.BUILT) && await this.build();
    await this.recoverSnapshot();
    await this.resolveDuplicates();
    // Counted after resolveDuplicates, so the number matches the rows the
    // dashboard shows (a no-copy set with one enrolled carrier is bound).
    if (built) {
      const n = Object.keys(game.settings.get('omnipresence', this.DUPLICATES) ?? {}).length;
      if (n) {
        ui.notifications.warn(game.i18n.format('OMNIPRESENCE.notifications.upgradeDuplicates', { count: n }));
        console.warn(`Omnipresence | ${n} sync id(s) are carried by more than one document; see the Omnipresence dashboard.`);
      }
    }
    await this.sweepInheritedIds();
    await this.adoptAll();
  }

  /**
   * Bind every omni id carried by exactly one document. Nothing whose id has
   * a shared copy and is carried by several documents is bound
   * automatically: the copy's ownerName, document ownership and
   * `_stats.duplicateSource` can all be forged before the upgrade. Every
   * shared id is listed for the GM's "Keep this one"; an Actor/JournalEntry
   * set whose shared copy exists is SharedCopy-marked, so resolveDuplicates
   * never binds it — not even with one enrolled carrier. A set with no
   * shared copy follows the normal rule. Runs once per world: never after
   * `bindingsBuilt`. When the link index could not load it still runs and
   * binds nothing, remembering the unique carriers in the SNAPSHOT setting.
   * @returns {Promise<boolean>} true when it ran
   */
  static async build() {
    if (game.settings.get('omnipresence', this.BUILT)) return false;
    const carriers = this._carriers();
    // A guard that cannot answer forbids every id, so nothing is bound at this
    // build (it still runs and finishes: the binding rules are in force for the
    // session). What it would have bound is kept for recoverSnapshot.
    const guardUnknown = this._guardUnknown();
    if (guardUnknown) {
      console.warn('Omnipresence | the linked-characters index is unavailable: the first bindings build binds nothing now; the unique carriers are remembered and bound once the index loads.');
    }
    const { bindings, duplicates } = buildBindings(carriers, guardUnknown ? () => true : id => this._forbidsAutoBind(id));
    const existing = game.settings.get('omnipresence', this.SETTING) ?? {};
    const fresh = Object.fromEntries(Object.entries(bindings).filter(([k]) => !(k in existing)));
    await this._write(fresh);
    let withCopy = new Set();
    if (Object.keys(duplicates).length) {
      try {
        withCopy = await this._sharedCopyIds();
      } catch (err) {
        // Fail closed: with the scan unknown, treat every set as having a
        // copy, so nothing sharing an id is bound and the build still finishes.
        console.error('Omnipresence | shared-copy scan failed during the bindings build; no shared id is bound', err);
        withCopy = null;
      }
    }
    await game.settings.set('omnipresence', this.DUPLICATES, markUpgradeDuplicates(duplicates, withCopy));
    // Before BUILT: a failure here leaves the build to run again, never a built world without its snapshot.
    if (guardUnknown) await game.settings.set('omnipresence', this.SNAPSHOT, snapshotForUnknownBuild(carriers));
    await game.settings.set('omnipresence', this.BUILT, true);
    return true;
  }

  static _recovering = null;
  // Set when this login recovered a first-build snapshot: resolveDuplicates then re-checks shared copies for every id it would bind.
  static _recoveredThisLogin = false;

  /**
   * Active GM, once the bind guard can answer (at login, and again whenever the
   * link index loads later): bind the carriers a first build had to skip. Only
   * snapshot entries are ever considered, and each only while it is still the
   * unique carrier of an unreferenced, unbound id (recoverSnapshotPlan); every
   * other entry is dropped and left to the duplicates listing. Written to
   * SNAPSHOT: emptied here.
   */
  static recoverSnapshot() {
    if (!SyncRegistry.isPusher() || this._recovering) return this._recovering ?? Promise.resolve();
    const snapshot = game.settings.get('omnipresence', this.SNAPSHOT) ?? [];
    if (!snapshot.length || !game.settings.get('omnipresence', this.BUILT) || this._guardUnknown()) return Promise.resolve();
    this._recovering = (async () => {
      const carriers = this._carriers();
      const { bind, mark, release } = recoverSnapshotPlan({
        snapshot, carriers, bindings: this.getAll(),
        exists: (type, id) => !!this._lookup(type, id),
        carriesId: (type, id, omniId) => this._lookup(type, id)?.getFlag('omnipresence', 'id') === omniId,
        isReferenced: omniId => this._forbidsAutoBind(omniId)
      });
      this._recoveredThisLogin = true;
      await this._write(bind);
      // An id whose entry was refused while it is still unbound needs a GM
      // decision: its row carries a NeedsGM marker that resolveDuplicates never
      // auto-binds. Written BEFORE the snapshot is cleared, in the same write as
      // the settled rows, so a crash in between cannot lose it.
      const recorded = { ...(game.settings.get('omnipresence', this.DUPLICATES) ?? {}) };
      let changed = false;
      for (const id of Object.keys(bind)) {
        if (id in recorded) { delete recorded[id]; changed = true; }
      }
      for (const id of mark) {
        const rows = needsGmRecord(id, carriers);
        if (!rows) continue;
        recorded[id] = mergeDuplicateRecord(recorded[id], rows);
        changed = true;
      }
      if (changed) await game.settings.set('omnipresence', this.DUPLICATES, recorded);
      await game.settings.set('omnipresence', this.SNAPSHOT, []);
      console.info(`Omnipresence | bound ${Object.keys(bind).length} carrier(s) skipped by the first build; ${mark.length} need a GM decision, ${release.length} were settled meanwhile.`);
    })().catch(err => console.error('Omnipresence | recovering the first-build snapshot failed', err))
      .finally(() => { this._recovering = null; });
    return this._recovering;
  }

  /** Omni ids that have a shared copy in the actor or journal pack. */
  static async _sharedCopyIds() {
    const ids = new Set();
    for (const packId of [SyncEngine.PACK_ID, JournalSync.PACK_ID]) {
      const pack = game.packs.get(packId);
      if (!pack) continue;
      for (const d of await pack.getDocuments()) {
        const id = d.getFlag('omnipresence', 'id');
        if (id) ids.add(id);
      }
    }
    return ids;
  }

  /** The local Actor, JournalEntry or Folder a carrier/binding names, or null. */
  static _lookup(type, id) {
    if (type === 'Actor') return game.actors.get(id) ?? null;
    if (type === 'JournalEntry') return game.journal.get(id) ?? null;
    if (type === 'Folder') return game.folders.get(id) ?? null;
    return null;
  }

  /** Take `doc` out of sync for good: drop its omni id and enrollment flags. */
  static _detach(doc) {
    const update = Object.fromEntries(DETACH_FLAGS.map(k => [`flags.omnipresence.-=${k}`, null]));
    return doc.update(update, { omnipresenceInternal: true });
  }

  /**
   * GM: make `target` ({type, id}) the document bound to `omniId`, take
   * every other local Actor/JournalEntry carrier of the id out of sync, drop
   * the id's duplicates record and put the kept document back on its gate
   * user's allow-list (re-stamping its ownerName from real ownership, see
   * _readmit). Called by the dashboard's "Keep this one", the only way a
   * set whose id has a shared copy is ever settled.
   * @returns {Promise<Array>} the detached documents
   */
  static async keep(omniId, target) {
    if (!game.user.isGM) return [];
    const doc = this._lookup(target.type, target.id);
    if (!doc || doc.getFlag('omnipresence', 'id') !== omniId) return [];
    const others = this._carriers().filter(c =>
      c.omniId === omniId && (c.type === 'Actor' || c.type === 'JournalEntry') &&
      !(c.type === target.type && c.id === target.id));
    const detached = [];
    for (const c of others) {
      const other = this._lookup(c.type, c.id);
      if (!other) continue;
      await this._detach(other);
      detached.push(other);
    }
    await this._write({ [omniId]: { type: target.type, id: target.id } });
    const recorded = { ...(game.settings.get('omnipresence', this.DUPLICATES) ?? {}) };
    if (omniId in recorded) {
      delete recorded[omniId];
      await game.settings.set('omnipresence', this.DUPLICATES, recorded);
    }
    await this._readmit(omniId, target);
    return detached;
  }

  /**
   * Put a newly bound document back on its gate user's allow-list.
   * Unenrolling (or detaching) the other carriers removed the shared omni id
   * from that list (unenroll is keyed by omni id) — without this its pushes
   * work but login reconcile would skip it.
   */
  static async _readmit(omniId, { type, id }) {
    const doc = type === 'Actor' || type === 'JournalEntry' ? this._lookup(type, id) : null;
    // Folders and folder members are gated by their root's folderIds entry, not one by one.
    if (!doc || doc.getFlag('omnipresence', 'viaFolder')) return;
    // Real ownership, not the owner-writable ownerName flag. Login reconcile
    // gates on that flag, so re-stamp it first: the list the document lands
    // on and the list reconcile reads must be the same user's.
    const ownerName = SyncRegistry.resolveOwnerName(doc);
    if ((doc.getFlag('omnipresence', 'ownerName') ?? null) !== ownerName) {
      await doc.update({ 'flags.omnipresence.ownerName': ownerName }, { omnipresenceInternal: true });
    }
    const gate = SyncRegistry.gateUser(ownerName);
    if (gate) await SyncRegistry.addToSelection(gate.id, type === 'Actor' ? 'actor' : 'journal', omniId);
  }

  /**
   * Active GM, createActor/createJournalEntry: a new document must never
   * inherit an omni id bound to another document that still exists here —
   * Foundry's Duplicate copies every flag, and so does a hand import. Clear
   * the id and enrollment flags so the copy is an ordinary document (enroll
   * it to share it as its own). Internal creates (GM imports, which bind
   * the new document) pass `omnipresenceInternal` and are left alone.
   */
  static async clearInheritedId(doc, options) {
    if (options?.omnipresenceInternal || doc.pack) return;
    if (!SyncRegistry.isPusher()) return;
    if (!game.settings.get('omnipresence', this.BUILT)) return;
    await this._detachIfInherited(doc);
  }

  /**
   * Active GM, at ready (after the build): the same clearing for every
   * existing Actor/JournalEntry carrying an id bound to a different document
   * that still exists — copies made while no GM was connected, which the
   * create hook never saw.
   */
  static async sweepInheritedIds() {
    if (!SyncRegistry.isPusher()) return;
    if (!game.settings.get('omnipresence', this.BUILT)) return;
    const detached = [];
    for (const doc of [...game.actors, ...game.journal]) {
      try {
        if (await this._detachIfInherited(doc)) detached.push(doc.name);
      } catch (err) {
        console.error('Omnipresence | clearing an inherited sync id failed for', doc.name, err);
      }
    }
    if (detached.length) {
      ui.notifications.info(game.i18n.format('OMNIPRESENCE.notifications.inheritedCleared', { names: detached.join(', ') }));
    }
    try {
      await this._recordStaleBindings();
    } catch (err) {
      console.error('Omnipresence | recording stale bindings failed', err);
    }
  }

  /**
   * A binding whose bound document is gone, or still exists but no longer
   * carries the id, while other documents do: nobody can push the id, and the sweep
   * above must not pick a new owner. List it so "Keep this one" settles it.
   * Nothing is detached.
   */
  static async _recordStaleBindings() {
    const carriers = this._carriers();
    let withCopy = null;
    for (const [omniId, bound] of Object.entries(this.getAll())) {
      const doc = this._lookup(bound.type, bound.id);
      const others = carriers.filter(c => c.omniId === omniId && !(c.type === bound.type && c.id === bound.id));
      const boundCarriesId = doc?.getFlag('omnipresence', 'id') === omniId;
      if (boundCarriesId || !others.length) continue;
      withCopy ??= await this._sharedCopyIds();
      const record = staleBindingRecord({ omniId, boundExists: !!doc, boundCarriesId, others, copyExists: withCopy.has(omniId) });
      if (record) await this._recordDuplicate(omniId, record);
    }
  }

  /**
   * Detach `doc` when its omni id is bound to a different document that
   * still exists here AND still carries that id (a bound document whose id
   * was changed or cleared no longer owns it, so nothing is taken from `doc`).
   */
  static async _detachIfInherited(doc) {
    const omniId = doc.getFlag('omnipresence', 'id');
    if (!omniId) return false;
    const bound = this.get(omniId);
    if (!bound || (bound.type === doc.documentName && bound.id === doc.id)) return false;
    if (this._lookup(bound.type, bound.id)?.getFlag('omnipresence', 'id') !== omniId) return false;
    await this._detach(doc);
    console.info(`Omnipresence | cleared the sync id carried by ${doc.documentName} "${doc.name}" (${doc.id}): ${omniId} belongs to another document.`);
    return true;
  }

  /**
   * GM: bind a duplicate once exactly one enrolled carrier is left; drop ones
   * with none, and put the survivor back on its gate user's allow-list.
   */
  static async resolveDuplicates() {
    if (!game.user.isGM) return;
    const recorded = game.settings.get('omnipresence', this.DUPLICATES) ?? {};
    if (!Object.keys(recorded).length) return;
    // A referenced id is never bound here; the scan only decides the SharedCopy marker on its row.
    // On the login that recovered a first-build snapshot the scan covers every
    // candidate: an id with a shared copy is never bound by uniqueness, and a
    // failed scan fails closed (nothing is auto-bound at that login).
    const recovering = this._recoveredThisLogin;
    let withCopy = null;
    let scanFailed = false;
    if (recovering || Object.keys(recorded).some(id => this._forbidsAutoBind(id))) {
      try { withCopy = await this._sharedCopyIds(); } catch (err) {
        scanFailed = true;
        console.error('Omnipresence | shared-copy scan failed; referenced rows show no shared-copy marker', err);
      }
    }
    const hasCopy = id => (recovering && scanFailed) || !!withCopy?.has(id);
    const { bind, remaining } = resolveDuplicateBindings(
      recorded, this._carriers(), id => this._forbidsAutoBind(id), hasCopy, { guardCopy: recovering }
    );
    await this._write(bind);
    await game.settings.set('omnipresence', this.DUPLICATES, remaining);
    for (const [omniId, target] of Object.entries(bind)) await this._readmit(omniId, target);
  }

  /**
   * Dashboard rows for the recorded duplicates, with document names. Each
   * local Actor/JournalEntry that still carries the id can be kept. Every
   * local document also gets advisory hints (owner by real ownership,
   * enrolled, last synced, "duplicated from"); they help the GM choose and
   * never act on their own — every one of them can be forged. No creation
   * date: a pull resets the server-managed createdTime, so it would mislead.
   */
  static duplicateRows() {
    const recorded = game.settings.get('omnipresence', this.DUPLICATES) ?? {};
    const i18n = k => game.i18n.localize(`OMNIPRESENCE.dashboard.${k}`);
    const when = v => (v ? new Date(v).toLocaleString() : i18n('never'));
    return Object.entries(recorded).map(([omniId, docs]) => {
      const local = docs.filter(d => d.type !== 'SharedCopy' && d.type !== 'NeedsGM').map(d => ({ ...d, doc: this._lookup(d.type, d.id) }));
      const hints = duplicateHints(local.map(({ doc }) => ({
        uuid: doc?.uuid ?? null, name: doc?.name ?? null, duplicateSource: doc?._stats?.duplicateSource ?? null
      })));
      return {
        omniId,
        sharedCopy: docs.some(d => d.type === 'SharedCopy'),
        needsGm: docs.some(d => d.type === 'NeedsGM'),
        // The id belongs to a linked cross-system pair: handing it to the wrong document breaks the link.
        linkedPair: this._forbidsAutoBind(omniId),
        docs: docs.filter(d => d.type !== 'NeedsGM').map(({ type, id }) => {
          if (type === 'SharedCopy') return { type: i18n('sharedCopy'), name: i18n('sharedCopyName') };
          const i = local.findIndex(l => l.type === type && l.id === id);
          const doc = local[i].doc;
          const keepable = (type === 'Actor' || type === 'JournalEntry') && doc?.getFlag('omnipresence', 'id') === omniId;
          const isDoc = !!doc && (type === 'Actor' || type === 'JournalEntry');
          return {
            type, id, omniId, name: doc?.name ?? id, keepable,
            hints: isDoc ? {
              owner: SyncRegistry.resolveOwnerName(doc) ?? i18n('hintGm'),
              enrolled: i18n(SyncRegistry.isEnrolled(doc) ? 'hintYes' : 'hintNo'),
              synced: when(doc.getFlag('omnipresence', 'syncedAt')),
              duplicatedFrom: hints[i].duplicatedFrom
            } : null
          };
        })
      };
    });
  }
}
