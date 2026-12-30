/**
 * Daggerheart (2.14.2) applier. Foundry-coupled.
 *
 * Findings from the Task 8 spike on 2.14.2 (test-daggerheart world):
 * - Items must be created from `game.items.fromCompendium(doc)` so
 *   `_stats.compendiumSource` survives: a subclass's _preCreate matches the
 *   actor's class `sourceUuid` against its `linkedClass`, and a plain
 *   `toObject()` copy loses it (the subclass is then refused with a warning).
 * - Creating an ancestry, community, class or subclass also adds that item's
 *   features automatically; the class item's _preCreate wires system.class.
 * - A subclass needs the class first; a domain card needs a domain the
 *   character's class has.
 * - `system.levelData.level.changed` above `.current` makes `canLevelUp`
 *   true, which is the system's own pending level-up: the sheet offers it.
 *   So owed levels are recorded there and `current` is left alone.
 */
import { toGp, fromGp, MAX_LEVEL } from './daggerheart.js';
import { nextPendingLevel } from '../cross-logic.js';

const PACKS = {
  classes: ['daggerheart.classes', 'class'],
  subclasses: ['daggerheart.subclasses', 'subclass'],
  origins: ['daggerheart.ancestries', 'ancestry'],
  backgrounds: ['daggerheart.communities', 'community']
};

const STAND_IN_TYPES = { weapon: 'weapon', armor: 'armor', consumable: 'consumable', loot: 'loot' };
const UNQUANTIFIABLE = new Set(['weapon', 'armor']);

async function index(packId, type, extraFields = []) {
  const pack = game.packs.get(packId);
  if (!pack) return [];
  const idx = await pack.getIndex({ fields: ['type', 'system.isMulticlass', ...extraFields] });
  return idx.filter(i => i.type === type && !i.system?.isMulticlass)
    .map(i => ({ uuid: i.uuid ?? `Compendium.${packId}.Item.${i._id}`, name: i.name, raw: i }));
}

async function docData(uuid) {
  const doc = await fromUuid(uuid);
  if (!doc) throw new Error(`Daggerheart item not found: ${uuid}`);
  return game.items.fromCompendium(doc);
}

/**
 * Daggerheart 2.14.2 exposes no item context-menu hook (its sheets build their
 * menus from static handlers), so a "swap" link is added to the rows of
 * stand-in items when a sheet renders. `entry` is the engine's
 * { name, icon, condition, callback }.
 */
export function registerItemMenu(entry) {
  Hooks.on('renderApplicationV2', (app, element) => {
    const actor = app.document ?? app.actor;
    if (actor?.documentName !== 'Actor') return;
    for (const row of element.querySelectorAll('[data-item-id]')) {
      const item = actor.items.get(row.dataset.itemId);
      if (!item || !entry.condition(item) || row.querySelector('.omnipresence-swap')) continue;
      const a = document.createElement('a');
      a.className = 'omnipresence-swap';
      a.title = entry.name;
      a.innerHTML = entry.icon;
      a.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); entry.callback(item); });
      row.appendChild(a);
    }
  });
}

export default {
  system: 'daggerheart',
  usesSubclass: true,

  async listPickOptions() {
    const classes = await index(...PACKS.classes);
    const byUuid = new Map(classes.map(c => [c.uuid, c.name]));
    const subs = await index(...PACKS.subclasses, ['system.linkedClass']);
    return {
      classes: classes.map(({ uuid, name }) => ({ uuid, name })),
      subclasses: subs.map(s => ({ uuid: s.uuid, name: s.name, className: byUuid.get(s.raw.system?.linkedClass) ?? null })),
      origins: (await index(...PACKS.origins)).map(({ uuid, name }) => ({ uuid, name })),
      backgrounds: (await index(...PACKS.backgrounds)).map(({ uuid, name }) => ({ uuid, name }))
    };
  },

  /** Real destination items of a kind, for "Create as". */
  async listRealItems(kind) {
    const packId = { weapon: 'daggerheart.weapons', armor: 'daggerheart.armors', consumable: 'daggerheart.consumables', loot: 'daggerheart.loot' }[kind];
    if (!packId) return [];
    return (await index(packId, STAND_IN_TYPES[kind])).map(({ uuid, name }) => ({ uuid, name }));
  },

  /** `picks.uuids` = { class, subclass, origin, background }. Stand-ins come from the home snapshot minus exclusions. */
  async createCharacter({ record, picks, owner }) {
    const home = record.sides.home.snapshot;
    const excluded = new Set(record.plan.excludedItemIds ?? []);
    const data = {
      name: home.name, img: home.img, type: 'character',
      system: {
        traits: Object.fromEntries(Object.entries(record.plan.scores).map(([k, value]) => [k, { value }])),
        gold: { coins: 0, ...fromGp(home.currencyGp) }
      }
    };
    if (owner) data.ownership = { default: 0, [owner.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER };
    const actor = await Actor.create(data);
    // A failure part-way leaves no half-built actor behind.
    try {

      // One call at a time, in this order: the subclass needs the class.
      for (const key of ['origin', 'background', 'class', 'subclass']) {
        const uuid = picks.uuids?.[key];
        if (!uuid) throw new Error(`Missing pick: ${key}`);
        await actor.createEmbeddedDocuments('Item', [await docData(uuid)]);
      }

      for (const item of home.items ?? []) {
        if (excluded.has(item.id)) continue;
        await this.createStandIn(actor, item, { pairId: record.pairId, counterpartId: item.id });
      }

      // The class item writes its background questions into the biography; keep them under the home biography.
      if (home.biography) {
        const current = actor.system.biography?.background ?? '';
        await actor.update({ 'system.biography.background': `${home.biography}${current}` });
      }
      await this.grantLevels(actor, record.sides.away.creditedLevel);
      return actor;
    } catch (err) {
      await actor.delete().catch(() => {});
      throw err;
    }
  },

  async grantLevels(actor, creditedLevel) {
    const { current, changed } = actor.system.levelData.level;
    const target = nextPendingLevel({ current, changed, credited: creditedLevel, max: MAX_LEVEL });
    if (target !== null && target !== changed) await actor.update({ 'system.levelData.level.changed': target });
  },

  async addNote(actor, text) {
    const current = actor.system.biography?.background ?? '';
    await actor.update({ 'system.biography.background': `${current}<p>${text}</p>` });
  },

  async createStandIn(actor, snapshotItem, { pairId, counterpartId, asUuid }) {
    const type = STAND_IN_TYPES[snapshotItem.kind] ?? 'loot';
    const flags = { omnipresence: { cross: { pairId, counterpartId } } };
    let data;
    if (asUuid) {
      data = await docData(asUuid);
      data.flags = foundry.utils.mergeObject(data.flags ?? {}, flags);
    } else {
      data = { name: snapshotItem.name, img: snapshotItem.img ?? undefined, type, system: { description: snapshotItem.description ?? '' }, flags };
    }
    if (!UNQUANTIFIABLE.has(data.type)) {
      data.system ??= {};
      data.system.quantity = snapshotItem.quantity ?? 1;
    }
    const [item] = await actor.createEmbeddedDocuments('Item', [data]);
    return item;
  },

  async setQuantity(actor, itemId, quantity) {
    const item = actor.items.get(itemId);
    if (!item || UNQUANTIFIABLE.has(item.type)) return false;
    await item.update({ 'system.quantity': Math.max(0, quantity) });
    return true;
  },

  async removeItem(actor, itemId) {
    const item = actor.items.get(itemId);
    if (!item) return false;
    await item.delete();
    return true;
  },

  async adjustCurrency(actor, deltaGp) {
    const next = Math.max(0, toGp(actor.toObject()) + deltaGp);
    await actor.update({ 'system.gold': { coins: 0, ...fromGp(next) } });
  }
};
