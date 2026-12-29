import { LinkStore } from './link-store.js';
import { extractSnapshot, isCrossSupported } from './systems/index.js';
import { getPairRules } from './pair-rules.js';
import { buildLinkPlan, createPairRecord, completeLink, safeText, sideOf, sideInSystem, decideLinkStart } from './cross-logic.js';
import { getApplier } from './systems/apply-index.js';
import { Bindings } from '../bindings.js';
import { SyncRegistry } from '../sync-registry.js';
import { SyncEngine } from '../sync-engine.js';

const PUBLISH_DEBOUNCE_MS = 2000;

/**
 * Orchestration for cross-system linked characters. Foundry-coupled; every
 * decision that can live in cross-logic.js does.
 */
export class CrossEngine {
  static OVERRIDES_SETTING = 'crossPickOverrides';

  /** omniId -> { pairId, side, status } for this world's actors, kept for synchronous menu conditions. */
  static linkIndex = new Map();
  static _timers = new Map();
  static _queue = Promise.resolve();

  static registerSettings() {
    game.settings.register('omnipresence', this.OVERRIDES_SETTING, {
      name: 'Cross-system pick overrides', scope: 'world', config: false, type: Object, default: {}
    });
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

  /** Rebuild linkIndex from the links pack. */
  static async refreshIndex() {
    this.linkIndex = new Map();
    if (!this.available()) return;
    for (const record of await LinkStore.all()) {
      for (const side of ['home', 'away']) {
        const omniId = record.sides?.[side]?.omniId;
        // Only this world's system's side: the pack is shared by every system.
        if (omniId && record.sides[side].system === game.system.id) this.linkIndex.set(omniId, { pairId: record.pairId, side, status: record.status });
      }
    }
  }

  static async init() {
    if (!this.available()) return;
    await this.refreshIndex();
  }

  /**
   * The one rule for "this actor still holds this sync id": the live flag is
   * the id we vetted AND the id is bound to this very document. Every check
   * that follows an await goes through here so the rule cannot drift.
   */
  static _isOurs(actor, omniId) {
    return !!omniId && actor?.getFlag('omnipresence', 'id') === omniId && Bindings.isBoundTo(actor);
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

  /** At login: offer the first waiting character. Not awaited by the caller. */
  static async offerPending() {
    if (!SyncRegistry.isPusher()) return;
    const [record] = await this.pendingForThisSystem();
    if (!record) return;
    const { CreateScreen } = await import('./create-screen.js');
    const name = record.sides.home.snapshot?.name ?? '';
    const yes = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize('OMNIPRESENCE.cross.create.offerTitle') },
      content: `<p>${game.i18n.format('OMNIPRESENCE.cross.create.offer', { name: safeText(name), system: safeText(record.sides.home.system) })}</p>`,
      yes: { label: game.i18n.localize('OMNIPRESENCE.cross.create.offerYes') },
      no: { label: game.i18n.localize('OMNIPRESENCE.cross.create.offerNo') }
    });
    if (yes) new CreateScreen({ record }).render(true);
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
    const applier = getApplier(game.system.id);
    const actor = await applier.createCharacter({ record: fresh, picks, owner: this._ownerFor(fresh) });

    const awayOmniId = foundry.utils.randomID(16);
    await actor.update({ 'flags.omnipresence.id': awayOmniId }, { omnipresenceInternal: true });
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
    const saved = await this._enqueue(async () => {
      // Serialized: re-read the record and the actor's id before writing.
      const latest = await LinkStore.get(fresh.pairId);
      if (!latest || latest.status !== 'pending' || !this._isOurs(actor, awayOmniId)) return false;
      await LinkStore.save(done);
      return true;
    });
    if (!saved) {
      // Claimed elsewhere while we were creating: remove the character this call just made.
      await actor.delete();
      ui.notifications.warn(game.i18n.localize('OMNIPRESENCE.cross.create.claimed'));
      return null;
    }
    await this._rememberOverrides(fresh, picks);
    await this.refreshIndex();
    return actor;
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
}
