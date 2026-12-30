import { LinkStore } from './link-store.js';
import { extractSnapshot, isCrossSupported } from './systems/index.js';
import { getPairRules } from './pair-rules.js';
import { pendingEntries, buildLinkPlan, createPairRecord, completeLink, awayCreationOutcome, forbidsAutoBind, bindGuardState, buildCrossingRows, applyCrossingToRecord, planLevelGrant, safeText, snapshotChanged, mayPublishSide, pendingDeclineOutcome, sideOf, sideInSystem, decideLinkStart, rememberPicks } from './cross-logic.js';
import { getApplier, registerItemMenu } from './systems/apply-index.js';
import { Bindings } from '../bindings.js';
import { SyncRegistry } from '../sync-registry.js';
import { SyncEngine } from '../sync-engine.js';
import { deriveConflictState, decideSyncAction } from '../sync-logic.js';

const PUBLISH_DEBOUNCE_MS = 2000;

/**
 * Orchestration for cross-system linked characters. Foundry-coupled; every
 * decision that can live in cross-logic.js does.
 */
export class CrossEngine {
  static OVERRIDES_SETTING = 'crossPickOverrides';
  static LEVEL_RULE_SETTING = 'crossLevelRule';

  /** omniId -> { pairId, side, status } for this world's actors, kept for synchronous menu conditions. */
  static linkIndex = new Map();
  /** pairId -> pair record, read once per index refresh so sheet renders never read the pack. */
  static recordCache = new Map();
  /** Every sync id any pair record references, either side, ANY system (the links pack is shared). */
  static referencedIds = new Set();
  static indexLoaded = false;
  /** How many pending characters wait in this world (for the directory button). */
  static pendingHere = 0;
  static _timers = new Map();
  static _queue = Promise.resolve();

  static registerSettings() {
    // An id a pair record references is bound only by the link flow or a GM import, never automatically.
    // The guard follows the links pack, not the feature: it applies on Foundry 13 and on
    // unsupported systems too, wherever the (shared) pack is present.
    Bindings.registerBindGuard(omniId => forbidsAutoBind({
      packPresent: !!LinkStore.pack, indexLoaded: this.indexLoaded, referenced: this.referencedIds.has(omniId)
    }));
    Bindings.registerGuardState(() => bindGuardState({ packPresent: !!LinkStore.pack, indexLoaded: this.indexLoaded }));
    game.settings.register('omnipresence', this.OVERRIDES_SETTING, {
      name: 'Cross-system pick overrides', scope: 'world', config: false, type: Object, default: {}
    });
    // How many levels a crossing suggests. World scope, so only a GM can change it;
    // shown only where the feature can run (the links pack is checked later, in available()).
    if ((game.release?.generation ?? 0) >= 14 && isCrossSupported(game.system.id)) {
      game.settings.register('omnipresence', this.LEVEL_RULE_SETTING, {
        name: 'OMNIPRESENCE.settings.crossLevelRule.name',
        hint: 'OMNIPRESENCE.settings.crossLevelRule.hint',
        scope: 'world', config: true, type: String, default: 'target',
        choices: {
          target: 'OMNIPRESENCE.settings.crossLevelRule.target',
          perLevel: 'OMNIPRESENCE.settings.crossLevelRule.perLevel'
        }
      });
    }
  }

  /** The level suggestion rule this world's crossings use: 'target' (default) or 'perLevel'. */
  static levelRule() {
    try {
      return game.settings.get('omnipresence', this.LEVEL_RULE_SETTING) === 'perLevel' ? 'perLevel' : 'target';
    } catch {
      return 'target';
    }
  }

  /** The feature is a silent no-op unless the system is supported, the links pack exists and this is Foundry 14+. */
  static available() {
    return (game.release?.generation ?? 0) >= 14
      && isCrossSupported(game.system.id)
      && !!LinkStore.pack;
  }

  static overrides() {
    try {
      return game.settings.get('omnipresence', this.OVERRIDES_SETTING) ?? {};
    } catch {
      return {};
    }
  }

  /**
   * Rebuild linkIndex from the links pack. Where the feature is unavailable
   * (Foundry 13, an unsupported system) but the pack exists, only the set of
   * referenced ids is loaded, for the bind guard; nothing else is touched.
   */
  static async refreshIndex() {
    const previousPending = this.pendingHere;
    const nextIndex = new Map();
    const nextCache = new Map();
    if (!LinkStore.pack) {
      this.linkIndex = nextIndex; this.recordCache = nextCache; this.referencedIds = new Set(); this.pendingHere = 0;
      return;
    }
    const records = await LinkStore.all();
    const referenced = new Set(records.flatMap(r => ['home', 'away'].map(side => r.sides?.[side]?.omniId).filter(Boolean)));
    if (!this.available()) {
      this.linkIndex = nextIndex; this.recordCache = nextCache; this.pendingHere = 0;
      this.referencedIds = referenced;
      this.indexLoaded = true;
      return;
    }
    // Assigned only after the await: a directory re-render while the pack is read
    // must show the old count, never a transient zero that hides the button.
    const nextPending = game.user.isGM ? pendingEntries(records, game.system.id).length : 0;
    for (const record of records) {
      for (const side of ['home', 'away']) {
        const omniId = record.sides?.[side]?.omniId;
        // Only this world's system's side: the pack is shared by every system.
        if (omniId && record.sides[side].system === game.system.id) {
          nextIndex.set(omniId, { pairId: record.pairId, side, status: record.status });
          nextCache.set(record.pairId, record);
        }
      }
    }
    this.linkIndex = nextIndex;
    this.recordCache = nextCache;
    this.referencedIds = referenced;
    this.indexLoaded = true;
    this.pendingHere = nextPending;
    // The directory's pending-characters button follows the count.
    if (previousPending !== this.pendingHere) ui.actors?.render();
    Hooks.callAll('omnipresence.crossIndexRefreshed');
  }

  static _indexTimer = null;

  /** A links-pack document changed (here or on another client): refresh the index shortly. */
  static scheduleIndexRefresh() {
    clearTimeout(this._indexTimer);
    this._indexTimer = setTimeout(() => {
      this.refreshIndex().catch(err => console.error('Omnipresence | refreshing the link index failed', err));
    }, 300);
  }

  /** Load the index before the bindings are built, so the bind guard can answer. */
  static async loadIndex({ attempts = 3, delayMs = 1000, background = true } = {}) {
    if (!LinkStore.pack) return;   // no links pack: the guard is inert, nothing to load
    // A failed read is retried a few times within this login (bounded: about
    // two seconds at most) before the bindings build has to run without it.
    if (await this._tryLoad(attempts, delayMs)) return;
    if (background) this._scheduleBackgroundRetry(5, 30000);
  }

  static _loading = null;
  static _retryTimer = null;

  /** Load the index up to `attempts` times; never overlaps another load in flight. Never throws. */
  static _tryLoad(attempts, delayMs) {
    if (this._loading) return this._loading;
    this._loading = (async () => {
      for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
          await this.refreshIndex();
          return true;
        } catch (err) {
          console.error(`Omnipresence | link index load failed (attempt ${attempt} of ${attempts})`, err);
          if (attempt < attempts && delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
        }
      }
      return false;
    })().finally(() => { this._loading = null; });
    return this._loading;
  }

  /**
   * After the login attempts failed: a few more tries in the background, a
   * long pause apart, stopping at the first success. Independent of init (it
   * applies wherever the links pack is present) and cancelled on unload.
   */
  static _scheduleBackgroundRetry(left, delayMs) {
    if (left <= 0 || this._retryTimer) return;
    this._retryTimer = setTimeout(async () => {
      this._retryTimer = null;
      try {
        if (this.indexLoaded || !LinkStore.pack) return;
        if (!(await this._tryLoad(1, 0))) this._scheduleBackgroundRetry(left - 1, delayMs);
      } catch (err) {
        console.error('Omnipresence | background link index retry failed', err);
      }
    }, delayMs);
  }

  static _watching = false;

  /** The guard's index follows links-pack changes (here or on another client), also where the feature is unavailable. */
  static _watchLinksPack() {
    if (this._watching) return;
    this._watching = true;
    for (const hook of ['createJournalEntry', 'updateJournalEntry', 'deleteJournalEntry']) {
      Hooks.on(hook, doc => { if (doc.pack === LinkStore.PACK_ID) this.scheduleIndexRefresh(); });
    }
  }

  static async init() {
    if (game.user.isGM && LinkStore.pack) this._watchLinksPack();
    if (!this.available()) return;
    await this.refreshIndex();
    if (this.pendingHere) ui.actors?.render();
    // publishStale runs from the ready hook AFTER the login reconcile, never here:
    // a same-system pull may still be owed, and publishing first would put the
    // older state over the newer snapshot.
    // A same-system pull into a linked side is published as soon as it lands.
    Hooks.on('omnipresence.actorPulled', actor => {
      this.onActorPulled(actor).catch(err => console.error('Omnipresence | publishing a pulled actor failed', err));
    });
    // Other clients' links, publishes and unlinks keep this client's index (and
    // so its badges and menu entries) current without a reload.
    this._watchLinksPack();
    registerItemMenu(game.system.id, {
      name: game.i18n.localize('OMNIPRESENCE.cross.swap.menu'),
      icon: '<i class="fas fa-right-left"></i>',
      condition: item => this.canSwap(item),
      callback: item => this.promptSwap(item)
    });
  }

  /**
   * The one rule for "this actor still holds this sync id": the live flag is
   * the id we vetted AND the id is bound to this very document. Every check
   * that follows an await goes through here so the rule cannot drift.
   */
  static _isOurs(actor, omniId) {
    return !!omniId && actor?.getFlag('omnipresence', 'id') === omniId && Bindings.isBoundTo(actor);
  }

  /**
   * At ready on the active GM's client: publish every linked or pending local
   * side whose current state differs from what is stored. Covers edits made
   * while no GM was connected, edits inside the debounce window before a world
   * switch, and same-system pulls.
   */
  static async publishStale() {
    if (!SyncRegistry.isPusher()) return 0;
    let n = 0;
    for (const record of await LinkStore.all()) {
      for (const side of ['home', 'away']) {
        const actor = this.localActorFor(record, side);
        if (!actor) continue;
        const current = extractSnapshot(game.system.id, actor.toObject());
        if (!snapshotChanged(current, record.sides[side].snapshot)) continue;
        if (!mayPublishSide({ syncAction: await this._syncActionFor(actor) })) continue;
        await this.publish(actor);
        n += 1;
      }
    }
    return n;
  }

  /**
   * The same-system sync decision for `actor`: null when it is not enrolled,
   * 'none' when there is no shared copy to compare with, 'unknown' when the
   * shared copy could not be read (fail closed: no publish).
   */
  static async _syncActionFor(actor) {
    if (!SyncRegistry.isEnrolled(actor)) return null;
    try {
      if (!SyncEngine._getPack()) return 'none';
      const comp = await SyncEngine._getCompendiumActor(actor.getFlag('omnipresence', 'id'));
      if (!comp) return 'none';
      return decideSyncAction({
        localSyncedAt: actor.getFlag('omnipresence', 'syncedAt'),
        compSyncedAt: comp.getFlag('omnipresence', 'syncedAt'),
        localModifiedAt: actor.getFlag('omnipresence', 'localModifiedAt')
      });
    } catch (err) {
      console.error('Omnipresence | could not read the shared copy of', actor.name, err);
      return 'unknown';
    }
  }

  /** A same-system pull just rewrote `actor` (internal write, so no update hook fired): publish it if it is a linked side. */
  static async onActorPulled(actor) {
    if (!actor || actor.pack || !game.users.activeGM?.isSelf || !this.available()) return;
    const found = this.cachedRecordFor(actor);
    if (!found) return;
    if (!snapshotChanged(extractSnapshot(game.system.id, actor.toObject()), found.record.sides[found.side].snapshot)) return;
    await this.publish(actor);
  }

  /**
   * The record and side for a local actor from the cached index, with no pack
   * read. Same authorization as recordFor: the id must be this system's side
   * of the pair and still bound to this very actor.
   */
  static cachedRecordFor(actor) {
    if (!this.available()) return null;
    const omniId = actor?.getFlag('omnipresence', 'id');
    const entry = omniId ? this.linkIndex.get(omniId) : null;
    if (!entry) return null;
    const record = this.recordCache.get(entry.pairId);
    const side = record ? sideInSystem(record, omniId, game.system.id) : null;
    if (!side || !this._isOurs(actor, omniId)) return null;
    return { record, side };
  }

  /** The record and side for a local actor, trusting the record plus the binding. */
  static async recordFor(actor) {
    if (!this.available()) return null;
    const omniId = actor?.getFlag('omnipresence', 'id');
    if (!omniId) return null;
    const record = await LinkStore.findByOmniId(omniId);
    if (!record) return null;
    const side = sideInSystem(record, omniId, game.system.id);
    if (!side) return null;
    if (!this._isOurs(actor, omniId)) return null;
    return { record, side };
  }

  /** The local actor that is `side` of `record`, if it lives in this world. */
  static localActorFor(record, side) {
    const omniId = record?.sides?.[side]?.omniId;
    if (!omniId || record.sides[side].system !== game.system.id) return null;
    return game.actors.find(a => this._isOurs(a, omniId)) ?? null;
  }

  /** Serialize pack read-modify-writes so parallel publishes never drop each other. */
  static _enqueue(fn) {
    const run = this._queue.then(fn);
    this._queue = run.catch(err => console.error('Omnipresence | cross-system write failed', err));
    return run;
  }

  static async publish(actor) {
    if (!game.user.isGM || !this.available()) return;
    return this._enqueue(async () => {
      const found = await this.recordFor(actor);
      if (!found) return;
      const { record, side } = found;
      record.sides[side] = {
        ...record.sides[side],
        snapshot: extractSnapshot(game.system.id, actor.toObject()),
        publishedAt: new Date().toISOString(),
        worldId: game.world.id,
        worldTitle: game.world.title,
        ownerName: SyncRegistry.resolveOwnerName(actor)
      };
      await LinkStore.save(record);
    });
  }

  static debouncedPublish(actor) {
    const id = actor.id;
    clearTimeout(this._timers.get(id));
    this._timers.set(id, setTimeout(() => {
      this._timers.delete(id);
      this.publish(actor).catch(err => console.error('Omnipresence | publish failed for', actor.name, err));
    }, PUBLISH_DEBOUNCE_MS));
  }

  static cancelPending() {
    clearTimeout(this._retryTimer);
    this._retryTimer = null;
    for (const t of this._timers.values()) clearTimeout(t);
    this._timers.clear();
  }

  /**
   * Hook entry for actor and embedded changes: only the active GM publishes,
   * only actors that carry a link id, never for the module's own writes.
   */
  static onActorChange(actor, options) {
    if (options?.omnipresenceInternal || !actor || actor.pack) return;
    if (!game.users.activeGM?.isSelf) return;
    if (!this.available()) return;
    const omniId = actor.getFlag('omnipresence', 'id');
    if (!omniId || !this.linkIndex.has(omniId)) return;
    this.debouncedPublish(actor);
  }

  /** Whether `actor` can start a link: a GM, a character, supported, no record yet. */
  static canStartLink(actor) {
    if (!game.user.isGM || !this.available()) return false;
    if (actor?.type !== 'character') return false;
    const omniId = actor.getFlag('omnipresence', 'id');
    return !(omniId && this.linkIndex.has(omniId));
  }

  /** The actor must still carry `omniId` and have it bound to it, or the link is refused. */
  static _assertStillOurs(actor, omniId) {
    if (!this._isOurs(actor, omniId)) {
      throw new Error(game.i18n.format('OMNIPRESENCE.cross.link.refused', { name: actor.name }));
    }
  }

  /**
   * Link `actor` (the home side) to a new analogue in `awaySystem`. Writes a
   * pending pair record; the away character is created later, in a world
   * running that system. Does not enroll the actor in same-system sync.
   */
  static async startLink(actor, { awaySystem, excludedItemIds = [], scores } = {}) {
    if (!game.user.isGM) throw new Error('Only a GM can link characters.');
    if (!this.available()) throw new Error('Cross-system links are not available here.');
    // Only a player character can be linked (the link screen already filters; this keeps the engine honest).
    if (actor?.type !== 'character') throw new Error(game.i18n.format('OMNIPRESENCE.cross.link.notCharacter', { name: actor?.name }));
    const rules = getPairRules(game.system.id, awaySystem);
    if (!rules) throw new Error(`No rules for ${game.system.id} and ${awaySystem}.`);

    // A player can stamp any sync id on an actor they own, so an id the actor
    // already carried is never bound directly (spec: no player-written flag may
    // make a GM client write to another character).
    let omniId = actor.getFlag('omnipresence', 'id') ?? null;
    const decision = decideLinkStart({
      carriedId: omniId,
      boundToActor: !!omniId && Bindings.isBoundTo(actor),
      existingRecord: !!omniId && !!(await LinkStore.findByOmniId(omniId))
    });
    const refuse = () => {
      throw new Error(game.i18n.format('OMNIPRESENCE.cross.link.refused', { name: actor.name }));
    };
    if (decision === 'refuse') refuse();
    if (decision === 'authorize') {
      const copy = await SyncEngine._getCompendiumActor(omniId);
      if (!(await Bindings.authorizePush(actor, !!copy))) refuse();
    }
    if (decision === 'mint') {
      omniId = foundry.utils.randomID(16);
      await actor.update({ 'flags.omnipresence.id': omniId }, { omnipresenceInternal: true });
      await Bindings.bind(actor);   // an id generated just now: safe to bind directly
    }

    // The authorization above awaited: re-check, from the live document, that
    // the id is still the one we vetted and is bound to this actor.
    this._assertStillOurs(actor, omniId);

    const snapshot = extractSnapshot(game.system.id, actor.toObject());
    const plan = buildLinkPlan({ snapshot, to: awaySystem, rules, overrides: this.overrides() });
    if (scores) plan.scores = scores;
    const record = createPairRecord({
      pairId: foundry.utils.randomID(16),
      now: new Date().toISOString(),
      home: {
        system: game.system.id, omniId, worldId: game.world.id, worldTitle: game.world.title,
        ownerName: SyncRegistry.resolveOwnerName(actor), snapshot
      },
      awaySystem, plan, excludedItemIds
    });
    await this._enqueue(async () => {
      // Inside the serialized section: two near-simultaneous links cannot both pass.
      if (await LinkStore.findByOmniId(omniId)) {
        throw new Error(game.i18n.format('OMNIPRESENCE.cross.link.refused', { name: actor.name }));
      }
      this._assertStillOurs(actor, omniId);
      await LinkStore.save(record);
    });
    await this.refreshIndex();
    return record;
  }

  // ---------------------------------------------------------------- away creation

  /** Pending records whose away side is this world's system (GM only). */
  static async pendingForThisSystem() {
    if (!game.user.isGM || !this.available()) return [];
    return (await LinkStore.all()).filter(r => r.status === 'pending' && r.sides?.away?.system === game.system.id);
  }

  /** At login: one list of every character waiting here. Not awaited by the caller. */
  static async offerPending() {
    if (!SyncRegistry.isPusher() || !this.pendingHere) return;
    const { PendingScreen } = await import('./pending-screen.js');
    new PendingScreen().render(true);
  }

  /**
   * GM-confirmed by the caller: drop a pending record. The home character stays as it is.
   * The status is re-read inside the write queue, behind any createAway save
   * already queued for the same record. Returns 'removed', 'created' (it was
   * linked meanwhile, so nothing was deleted) or 'gone'.
   */
  static async declinePending(pairId) {
    if (!game.user.isGM) throw new Error('Only a GM can decline a linked character.');
    let outcome = 'gone';
    await this._enqueue(async () => {
      outcome = pendingDeclineOutcome(await LinkStore.get(pairId));
      if (outcome !== 'remove') return;
      await LinkStore.remove(pairId);
      outcome = 'removed';
    });
    await this.refreshIndex();
    return outcome;
  }

  /** The user whose name matches the home character's owner, if this world has one. */
  static _ownerFor(record) {
    const name = record.sides.home.ownerName;
    return name ? (game.users.find(u => !u.isGM && u.name === name) ?? null) : null;
  }

  /**
   * Create the away character here from the confirmed picks and complete the
   * link. `picks` = { className, subclassName, origin, background, uuids }.
   * Returns null (with a notice) when another world claimed the record first.
   */
  static async createAway(record, picks) {
    if (!game.user.isGM) throw new Error('Only a GM can create the linked character.');
    const fresh = await LinkStore.get(record.pairId);
    if (!fresh || fresh.status !== 'pending') {
      ui.notifications.warn(game.i18n.localize('OMNIPRESENCE.cross.create.claimed'));
      return null;
    }
    // The away side must be a character for THIS world's system: the links pack is shared by every system.
    if (fresh.sides?.away?.system !== game.system.id) {
      ui.notifications.warn(game.i18n.localize('OMNIPRESENCE.cross.create.wrongSystem'));
      return null;
    }
    const applier = getApplier(game.system.id);
    // Only ever clean up what THIS call created: hold the actor and the id it was bound under.
    let actor = null;
    let boundId = null;
    try {
      // The appliers delete a character they could not finish building and rethrow.
      actor = await applier.createCharacter({ record: fresh, picks, owner: this._ownerFor(fresh) });

      const awayOmniId = foundry.utils.randomID(16);
      await actor.update({ 'flags.omnipresence.id': awayOmniId }, { omnipresenceInternal: true });
      boundId = awayOmniId;
      await Bindings.bind(actor);

      const itemMap = actor.items
        .filter(i => i.getFlag('omnipresence', 'cross')?.pairId === fresh.pairId)
        .map(i => ({ home: i.getFlag('omnipresence', 'cross').counterpartId, away: i.id }));
      const awaySnapshot = extractSnapshot(game.system.id, actor.toObject());
      const done = completeLink(fresh, {
        awayOmniId, worldId: game.world.id, worldTitle: game.world.title,
        awaySnapshot, itemMap, picks, now: new Date().toISOString()
      });
      done.sides.away.ownerName = SyncRegistry.resolveOwnerName(actor);
      let saveResolved = false;
      let saveError = null;
      try {
        saveResolved = await this._enqueue(async () => {
          // Serialized: re-read the record and the actor's id before writing.
          const latest = await LinkStore.get(fresh.pairId);
          if (!latest || latest.status !== 'pending' || !this._isOurs(actor, awayOmniId)) return false;
          await LinkStore.save(done);
          return true;
        });
      } catch (err) {
        saveError = err;
      }
      // Never discard a character a saved record points at: if the save threw,
      // re-read to see whether the write landed.
      let rereadFailed = false;
      const latest = saveResolved ? null : await LinkStore.get(fresh.pairId).catch(() => { rereadFailed = true; return null; });
      const outcome = awayCreationOutcome({
        saveResolved, saveThrew: !!saveError, rereadFailed, record: latest, omniId: boundId
      });
      if (outcome === 'unknown') {
        // The save threw and the record cannot be read back: the write may have
        // landed, and deleting a character a saved record points at is the worse
        // error. Keep the actor and its binding; the next GM login's pending/linked
        // logic settles it (linked to this actor: fine; still pending: an unlinked
        // leftover the GM can delete).
        console.warn('Omnipresence | the link save failed and its state could not be read back; keeping the new character', saveError);
        throw Object.assign(
          new Error(game.i18n.format('OMNIPRESENCE.cross.create.unconfirmed', { name: actor.name })),
          { omniUnconfirmed: true }
        );
      }
      if (outcome === 'discard') {
        if (saveError) throw saveError;
        // Claimed elsewhere while we were creating: remove the character this call just made.
        await this._discardAway(actor, boundId);
        ui.notifications.warn(game.i18n.localize('OMNIPRESENCE.cross.create.claimed'));
        return null;
      }
    } catch (err) {
      if (err?.omniUnconfirmed) throw err;   // kept on purpose; the screen shows the message and stays open
      await this._discardAway(actor, boundId);
      console.error('Omnipresence | creating the linked character failed', err);
      await this._rememberPicks(fresh.pairId, picks);
      // The record was never changed, so it is still pending and the screen can retry.
      throw new Error(game.i18n.format('OMNIPRESENCE.cross.create.failed', { reason: err.message }), { cause: err });
    }

    // The link is saved: from here on the character is never discarded.
    try {
      await this._rememberOverrides(fresh, picks);
      await this.refreshIndex();
    } catch (err) {
      console.error('Omnipresence | follow-up after creating a linked character failed', err);
      ui.notifications.warn(game.i18n.localize('OMNIPRESENCE.cross.create.followUpFailed'));
    }
    return actor;
  }

  /** Delete the character a failed createAway made and drop the binding it took. Never looks anything up by name or flag. */
  static async _discardAway(actor, omniId) {
    if (actor) {
      try { await actor.delete(); } catch (err) { console.error('Omnipresence | could not remove the partly created character', err); }
    }
    if (omniId) {
      try {
        await Bindings.unbind(omniId);   // only ever the id this createAway call generated
      } catch (err) {
        console.error('Omnipresence | could not drop the binding of the removed character', err);
      }
    }
  }

  /**
   * The link was not saved and the partly built character is gone: keep the
   * GM's picks on the still-pending record so the create screen preselects them
   * on retry. Inside the serialized write, re-reading the record first; never
   * written onto a record that is no longer pending, and never allowed to mask
   * the failure being reported.
   */
  static async _rememberPicks(pairId, picks) {
    try {
      await this._enqueue(async () => {
        const next = rememberPicks(await LinkStore.get(pairId), picks);
        if (next) await LinkStore.save(next);
      });
    } catch (err) {
      console.error('Omnipresence | could not remember the picks on the pending record', err);
    }
  }

  /** Any pick that differs from the table's suggestion is saved for this world. */
  static async _rememberOverrides(record, picks) {
    const home = record.sides.home;
    const rules = getPairRules(home.system, record.sides.away.system);
    const overrides = foundry.utils.deepClone(this.overrides());
    const suggested = rules.suggestPicks(home.snapshot.primary, home.system, overrides);
    const norm = v => String(v ?? '').trim().toLowerCase();
    let changed = false;
    for (const field of ['className', 'origin', 'background']) {
      const source = home.snapshot.primary?.[field];
      if (!source || !picks[field] || norm(picks[field]) === norm(suggested[field])) continue;
      overrides[field] ??= {};
      overrides[field][norm(source)] = picks[field];
      changed = true;
    }
    if (changed) await game.settings.set('omnipresence', this.OVERRIDES_SETTING, overrides);
  }

  // ---------------------------------------------------------------- crossings

  static _other(side) {
    return side === 'home' ? 'away' : 'home';
  }

  /** True when the actor is enrolled in same-system sync and in a sync conflict. */
  static async _inSyncConflict(actor) {
    if (!SyncRegistry.isEnrolled(actor)) return false;
    const syncedAt = actor.getFlag('omnipresence', 'syncedAt');
    const comp = await SyncEngine._getCompendiumActor(actor.getFlag('omnipresence', 'id'));
    return deriveConflictState({
      localSyncedAt: syncedAt,
      compSyncedAt: comp?.getFlag('omnipresence', 'syncedAt') ?? null,
      localModifiedAt: actor.getFlag('omnipresence', 'localModifiedAt') ?? syncedAt,
      compAvailable: !!SyncEngine._getPack()
    });
  }

  /**
   * Everything the crossing screen needs for `actor`, the destination. `from`
   * is the side that is not this actor.
   */
  static async prepareCrossing(actor) {
    const found = await this.recordFor(actor);
    if (!found || found.record.status !== 'linked') return { record: found?.record ?? null, from: null, rows: [], stale: true, blocked: false };
    const { record, side } = found;
    const from = this._other(side);
    if (await this._inSyncConflict(actor)) return { record, from, rows: [], stale: false, blocked: true };
    const rules = getPairRules(record.sides.home.system, record.sides.away.system);
    const destSnapshot = extractSnapshot(game.system.id, actor.toObject());
    const { rows, stale } = buildCrossingRows({ record, from, destSnapshot, rules, rule: this.levelRule() });
    return { record, from, rows, stale, blocked: false };
  }

  /**
   * Apply the ticked rows and dismiss the dismissed ones, then advance the
   * baseline for exactly those rows. A failure part-way still saves the
   * record for the rows already written, so nothing is applied twice.
   * ticked/dismissed: row ids. values: { rowId: number }. createAs: { rowId: item uuid }.
   */
  static _applying = new Set();

  /**
   * One crossing per actor at a time: a second call while the first runs
   * (a double-click on Apply or Dismiss) returns without writing anything,
   * since both would build from the same baseline and apply twice.
   */
  static async applyCrossing(actor, options = {}) {
    if (this._applying.has(actor.id)) return { appliedCount: 0, skipped: [], busy: true };
    this._applying.add(actor.id);
    try {
      return await this._applyCrossing(actor, options);
    } finally {
      this._applying.delete(actor.id);
    }
  }

  static async _applyCrossing(actor, { ticked = [], values = {}, createAs = {}, dismissed = [], complete = false } = {}) {
    if (!game.user.isGM) throw new Error('Only a GM can bring changes across.');
    const found = await this.recordFor(actor);
    if (!found || found.record.status !== 'linked') throw new Error('This character is not linked.');
    const { record, side: to } = found;
    const from = this._other(to);
    if (await this._inSyncConflict(actor)) throw new Error('Resolve the sync conflict first.');
    const rules = getPairRules(record.sides.home.system, record.sides.away.system);
    const rule = this.levelRule();
    const { rows } = buildCrossingRows({ record, from, destSnapshot: extractSnapshot(game.system.id, actor.toObject()), rules, rule });
    const byId = new Map(rows.map(r => [r.id, r]));
    const applier = getApplier(game.system.id);
    const source = record.sides[from].snapshot;
    const fromSystem = record.sides[from].system;
    const date = new Date().toLocaleDateString();
    const esc = safeText;
    const num = (id, fallback) => (Number.isFinite(Number(values[id])) && values[id] !== '' && values[id] != null ? Number(values[id]) : fallback);

    const destSnapshotBefore = extractSnapshot(game.system.id, actor.toObject());
    const applied = [];
    const skipped = [];
    const skippedIds = [];
    let failure = null;

    for (const id of ticked) {
      const row = byId.get(id);
      if (!row) continue;
      try {
        switch (row.kind) {
          case 'level': {
            const levels = Math.max(0, Math.round(num(id, row.suggested)));
            // The pure plan decides the grant target (never credited + levels here).
            const plan = planLevelGrant({ record, from, row, value: levels, destLevel: destSnapshotBefore.level, rule });
            if (plan.granted > 0) await applier.grantLevels(actor, plan.toCredited);
            applied.push({ rowId: id, value: levels });
            break;
          }
          case 'note':
            await applier.addNote(actor, `<strong>[${esc(date)}] From ${esc(fromSystem)}:</strong> ${esc(row.label)} (${esc(row.detail)})`);
            applied.push({ rowId: id, value: 1 });
            break;
          case 'itemGained': {
            const item = (source.items ?? []).find(i => i.id === row.sourceItemId);
            if (!item) { skipped.push(row.label); skippedIds.push(id); break; }
            const quantity = Math.max(0, Math.round(num(id, row.suggested)));
            const created = await applier.createStandIn(actor, { ...item, quantity }, {
              pairId: record.pairId, counterpartId: item.id, asUuid: createAs[id] || undefined
            });
            applied.push({ rowId: id, value: quantity, destItemId: created.id });
            break;
          }
          case 'itemQuantity': {
            const quantity = Math.max(0, Math.round(num(id, row.suggested)));
            if (await applier.setQuantity(actor, row.destItemId, quantity)) applied.push({ rowId: id, value: quantity });
            else { skipped.push(row.label); skippedIds.push(id); }
            break;
          }
          case 'itemLost':
            if (await applier.removeItem(actor, row.destItemId)) applied.push({ rowId: id, value: 0 });
            else { skipped.push(row.label); skippedIds.push(id); }
            break;
          case 'currency': {
            const gp = num(id, row.suggested);
            await applier.adjustCurrency(actor, gp);
            applied.push({ rowId: id, value: gp });
            break;
          }
          default:
            break;
        }
      } catch (err) {
        failure = err;
        break;
      }
    }

    const destSnapshotAfter = extractSnapshot(game.system.id, actor.toObject());
    const dismissIds = [...new Set([...(dismissed ?? []), ...skippedIds])].filter(id => byId.has(id) && !applied.some(a => a.rowId === id));
    await this._enqueue(async () => {
      // Re-read inside the serialized section: a publish may have landed meanwhile.
      const latest = (await LinkStore.get(record.pairId)) ?? record;
      const next = applyCrossingToRecord({
        record: latest, from, rows, applied, dismissed: dismissIds, destSnapshotBefore, destSnapshotAfter,
        complete: complete && !failure, now: new Date().toISOString(), rule, rules
      });
      await LinkStore.save(next);
    });
    await this.publish(actor);
    if (skipped.length) {
      ui.notifications.warn(game.i18n.format('OMNIPRESENCE.cross.crossing.skipped', { items: skipped.map(safeText).join(', ') }));
    }
    if (failure) throw failure;
    return { appliedCount: applied.length, skipped };
  }

  /** Real destination items of a kind for the "Create as" select. */
  static async realItemOptions(kind) {
    const applier = getApplier(game.system.id);
    return applier.listRealItems ? applier.listRealItems(kind) : [];
  }

  static canCross(actor) {
    if (!game.user.isGM || !this.available()) return false;
    const entry = this.linkIndex.get(actor?.getFlag('omnipresence', 'id'));
    return entry?.status === 'linked';
  }

  // ---------------------------------------------------------------- swap and unlink

  static _kindOf(actor, itemId) {
    return extractSnapshot(game.system.id, actor.toObject()).items.find(i => i.id === itemId)?.kind ?? null;
  }

  /** Item menu condition: a GM, a stand-in that belongs to a linked pair of its actor. */
  static canSwap(item) {
    if (!game.user.isGM || !this.available() || !item?.actor) return false;
    const cross = item.getFlag('omnipresence', 'cross');
    const entry = this.linkIndex.get(item.actor.getFlag('omnipresence', 'id'));
    return !!cross && entry?.status === 'linked' && entry.pairId === cross.pairId;
  }

  /** Ask which real item should replace a stand-in, then swap. */
  static async promptSwap(standIn) {
    const actor = standIn.actor;
    const kind = this._kindOf(actor, standIn.id);
    const options = kind ? await this.realItemOptions(kind) : [];
    if (!options.length) {
      ui.notifications.warn(game.i18n.localize('OMNIPRESENCE.cross.swap.none'));
      return null;
    }
    const select = `<select name="uuid">${options.map(o => `<option value="${safeText(o.uuid)}">${safeText(o.name)}</option>`).join('')}</select>`;
    const uuid = await foundry.applications.api.DialogV2.prompt({
      window: { title: game.i18n.localize('OMNIPRESENCE.cross.swap.title') },
      content: `<p>${game.i18n.format('OMNIPRESENCE.cross.swap.intro', { name: safeText(standIn.name) })}</p>${select}`,
      ok: { label: game.i18n.localize('OMNIPRESENCE.cross.swap.confirm'), callback: (_ev, button) => button.form.elements.uuid.value },
      rejectClose: false
    });
    if (!uuid) return null;
    try {
      return await this.swapStandIn(actor, standIn, uuid);
    } catch (err) {
      console.error('Omnipresence | swap failed', err);
      ui.notifications.error(safeText(err.message));
      return null;
    }
  }

  /**
   * Replace `standIn` with a real item of this system. The new item carries
   * the stand-in's tag and quantity; the pair record's item map and this
   * side's baseline follow the new id, so "used" and "lost" stay exact.
   */
  static async swapStandIn(actor, standIn, replacementUuid) {
    if (!game.user.isGM) throw new Error('Only a GM can swap items.');
    const found = await this.recordFor(actor);
    const cross = standIn.getFlag('omnipresence', 'cross');
    if (!found || found.record.status !== 'linked' || cross?.pairId !== found.record.pairId) throw new Error('This item is not a stand-in of a linked pair.');
    const { record, side } = found;
    const oldId = standIn.id;
    const kind = this._kindOf(actor, oldId) ?? 'loot';
    const quantity = standIn.system?.quantity ?? 1;
    const applier = getApplier(game.system.id);
    const created = await applier.createStandIn(actor, { kind, quantity, name: standIn.name }, {
      pairId: cross.pairId, counterpartId: cross.counterpartId, asUuid: replacementUuid
    });
    await standIn.delete();

    const after = extractSnapshot(game.system.id, actor.toObject());
    const newItem = after.items.find(i => i.id === created.id);
    await this._enqueue(async () => {
      const latest = (await LinkStore.get(record.pairId)) ?? record;
      for (const e of latest.itemMap) if (e[side] === oldId) e[side] = created.id;
      const items = latest.baseline?.[side]?.items;
      if (items && newItem) {
        const i = items.findIndex(x => x.id === oldId);
        if (i !== -1) items[i] = { ...newItem, quantity: items[i].quantity };
      }
      await LinkStore.save(latest);
    });
    await this.publish(actor);
    return created;
  }

  /** Actors directory condition for unlinking (GM, pending or linked). */
  static canUnlink(actor) {
    return game.user.isGM && this.available() && this.linkIndex.has(actor?.getFlag('omnipresence', 'id'));
  }

  /**
   * Remove the pair record. Both actors and every stand-in tag stay as they are.
   * Strict on purpose: only the actor that is the bound side of its pair can
   * unlink it, never one that merely carries a matching id (a forged id must
   * not remove someone else's pair). Returns { unlinked, reason }, where reason
   * is 'unlinked' or 'notBound'.
   */
  static async unlink(actor) {
    if (!game.user.isGM) throw new Error('Only a GM can unlink.');
    const found = await this.recordFor(actor);
    if (!found) return { unlinked: false, reason: 'notBound' };
    await this._enqueue(() => LinkStore.remove(found.record.pairId));
    await this.refreshIndex();
    return { unlinked: true, reason: 'unlinked' };
  }
}
