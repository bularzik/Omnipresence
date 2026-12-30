/**
 * dnd5e (6.1.2) applier. Foundry-coupled.
 *
 * dnd5e has no pending-level field, so owed levels are recorded in
 * flags.omnipresence.cross.creditedLevel and announced in a whispered chat
 * message (the badge shows the same). The character is created at class
 * level 1 and the player takes the owed levels with the normal level-up. The
 * module never runs or emulates dnd5e's advancement flow, and adds no
 * subclass: dnd5e hands that out through the class's own level-up.
 */
import { fromGp, adjustPurse } from './dnd5e.js';
import { safeText } from '../cross-logic.js';

const STAND_IN_TYPES = { weapon: 'weapon', armor: 'equipment', consumable: 'consumable', loot: 'loot' };

function systemItemPacks() {
  return game.packs.filter(p => p.documentName === 'Item'
    && (p.metadata.system === 'dnd5e' || p.metadata.packageType === 'system'));
}

async function indexByType(type, extraFields = []) {
  const seen = new Map();
  for (const pack of systemItemPacks()) {
    const idx = await pack.getIndex({ fields: ['type', ...extraFields] });
    for (const i of idx) {
      if (i.type !== type || seen.has(i.name.toLowerCase())) continue;
      seen.set(i.name.toLowerCase(), i);
    }
  }
  return [...seen.values()];
}

async function docData(uuid) {
  const doc = await fromUuid(uuid);
  if (!doc) throw new Error(`dnd5e item not found: ${uuid}`);
  return game.items.fromCompendium(doc);
}

function classLevels(actor) {
  return actor.items.filter(i => i.type === 'class').reduce((n, c) => n + (Number(c.system?.levels) || 0), 0);
}

/**
 * Item context menu on dnd5e sheets: the system calls `dnd5e.getItemContextOptions`
 * with (item, options). `entry` is the engine's { name, icon, condition, callback }.
 */
export function registerItemMenu(entry) {
  Hooks.on('dnd5e.getItemContextOptions', (item, options) => {
    if (!entry.condition(item)) return;
    options.push({
      name: entry.name, label: entry.name, icon: entry.icon,
      condition: () => true, visible: () => true,
      callback: () => entry.callback(item), onClick: () => entry.callback(item)
    });
  });
}

export default {
  system: 'dnd5e',
  usesSubclass: false,

  async listPickOptions() {
    const classes = await indexByType('class', ['system.identifier']);
    const subclasses = await indexByType('subclass', ['system.classIdentifier']);
    const byIdentifier = new Map(classes.map(c => [c.system?.identifier ?? c.name.toLowerCase(), c.name]));
    const plain = list => list.map(i => ({ uuid: i.uuid, name: i.name }));
    return {
      classes: plain(classes),
      subclasses: subclasses.map(s => ({ uuid: s.uuid, name: s.name, className: byIdentifier.get(s.system?.classIdentifier) ?? null })),
      origins: plain(await indexByType('race')),
      backgrounds: plain(await indexByType('background'))
    };
  },

  /** Real destination items of a kind, for "Create as". */
  async listRealItems(kind) {
    const type = STAND_IN_TYPES[kind];
    if (!type) return [];
    const armor = new Set(['light', 'medium', 'heavy', 'shield']);
    const items = await indexByType(type, ['system.type.value']);
    return items
      .filter(i => type !== 'equipment' || armor.has(i.system?.type?.value))
      .map(i => ({ uuid: i.uuid, name: i.name }));
  },

  async createCharacter({ record, picks, owner }) {
    const home = record.sides.home.snapshot;
    const excluded = new Set(record.plan.excludedItemIds ?? []);
    const data = {
      name: home.name, img: home.img, type: 'character',
      system: {
        abilities: Object.fromEntries(Object.entries(record.plan.scores).map(([k, value]) => [k, { value }])),
        currency: { pp: 0, gp: 0, ep: 0, sp: 0, cp: 0, ...fromGp(home.currencyGp) },
        details: { biography: { value: home.biography ?? '' } }
      }
    };
    if (owner) data.ownership = { default: 0, [owner.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER };
    const actor = await Actor.create(data);
    // A failure part-way leaves no half-built actor behind.
    try {

      for (const key of ['origin', 'background', 'class']) {
        const uuid = picks.uuids?.[key];
        if (!uuid) throw new Error(`Missing pick: ${key}`);
        const item = await docData(uuid);
        if (key === 'class') item.system.levels = 1;
        await actor.createEmbeddedDocuments('Item', [item]);
      }

      for (const item of home.items ?? []) {
        if (excluded.has(item.id)) continue;
        await this.createStandIn(actor, item, { pairId: record.pairId, counterpartId: item.id });
      }
      await this.grantLevels(actor, record.sides.away.creditedLevel);
      return actor;
    } catch (err) {
      await actor.delete().catch(() => {});
      throw err;
    }
  },

  async grantLevels(actor, creditedLevel) {
    const owed = Math.max(0, creditedLevel - classLevels(actor));
    await actor.update({ 'flags.omnipresence.cross.creditedLevel': creditedLevel });
    if (!owed) return;
    const whisper = game.users.filter(u => actor.testUserPermission(u, 'OWNER')).map(u => u.id);
    await ChatMessage.create({
      content: game.i18n.format('OMNIPRESENCE.cross.owedChat', { name: safeText(actor.name), count: owed }),
      whisper
    });
  },

  async addNote(actor, text) {
    const current = actor.system.details?.biography?.value ?? '';
    await actor.update({ 'system.details.biography.value': `${current}<p>${text}</p>` });
  },

  async createStandIn(actor, snapshotItem, { pairId, counterpartId, asUuid }) {
    const flags = { omnipresence: { cross: { pairId, counterpartId } } };
    let data;
    if (asUuid) {
      data = await docData(asUuid);
      data.flags = foundry.utils.mergeObject(data.flags ?? {}, flags);
    } else {
      const type = STAND_IN_TYPES[snapshotItem.kind] ?? 'loot';
      data = { name: snapshotItem.name, img: snapshotItem.img ?? undefined, type, system: { description: { value: snapshotItem.description ?? '' } }, flags };
      // The extractor tells armor from other equipment by this value.
      if (snapshotItem.kind === 'armor') data.system.type = { value: 'medium' };
    }
    data.system ??= {};
    data.system.quantity = snapshotItem.quantity ?? 1;
    const [item] = await actor.createEmbeddedDocuments('Item', [data]);
    return item;
  },

  async setQuantity(actor, itemId, quantity) {
    const item = actor.items.get(itemId);
    if (!item) return false;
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
    // Keep the player's coins: a gain goes to gp, a loss is taken from gp first.
    await actor.update({ 'system.currency': adjustPurse(actor.system.currency, deltaGp) });
  }
};
