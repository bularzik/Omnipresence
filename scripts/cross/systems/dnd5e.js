// Pure extractor for dnd5e (6.1.2). No Foundry globals.
const ARMOR_TYPES = new Set(['light', 'medium', 'heavy', 'shield']);
/** Shown when an unidentified item has no player-facing name (plain text; this module is pure, no i18n). */
const UNIDENTIFIED_NAME = 'Unidentified item';
const ABILITIES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

const round2 = n => Math.round(n * 100) / 100;

function kindOf(item) {
  switch (item.type) {
    case 'weapon': return 'weapon';
    case 'consumable': return 'consumable';
    case 'equipment': return ARMOR_TYPES.has(item.system?.type?.value) ? 'armor' : 'loot';
    case 'loot': case 'tool': case 'container': return 'loot';
    default: return null;
  }
}

export function toGp(actor) {
  const c = actor?.system?.currency ?? {};
  const n = k => Number(c[k]) || 0;
  return round2(n('pp') * 10 + n('gp') + n('ep') * 0.5 + n('sp') * 0.1 + n('cp') * 0.01);
}

export function fromGp(gp) {
  return { gp: Math.round(Number(gp) || 0) };
}

// Coin values in copper, highest first (the order a loss spills into).
const COINS_BY_VALUE = [['pp', 1000], ['ep', 50], ['sp', 10], ['cp', 1]];

/**
 * The purse after gaining or losing `deltaGp` whole gold pieces, keeping its
 * coins. A gain is added to gp only. A loss is taken from gp first; what gp
 * cannot cover is taken from the other coins in order of value (pp, ep, sp,
 * cp), spending whole coins and giving any change back in gp. Never below
 * zero: a loss larger than the purse empties it. Input not mutated.
 */
export function adjustPurse(currency, deltaGp) {
  const c = currency ?? {};
  const out = { pp: 0, gp: 0, ep: 0, sp: 0, cp: 0 };
  for (const k of Object.keys(out)) out[k] = Math.max(0, Math.round(Number(c[k]) || 0));
  const delta = Math.round(Number(deltaGp) || 0);
  if (delta >= 0) {
    out.gp += delta;
    return out;
  }
  let needCp = -delta * 100;
  const fromGp = Math.min(out.gp, -delta);
  out.gp -= fromGp;
  needCp -= fromGp * 100;
  for (const [coin, value] of COINS_BY_VALUE) {
    if (needCp <= 0) break;
    const n = Math.min(out[coin], Math.ceil(needCp / value));
    out[coin] -= n;
    needCp -= n * value;
  }
  // A coin spent past the amount owed leaves change: give it back in gp.
  if (needCp < 0) out.gp += Math.round(-needCp / 100);
  return out;
}

export function extractSnapshot(actor) {
  const items = actor?.items ?? [];
  const classes = items.filter(i => i.type === 'class');
  const level = classes.reduce((sum, c) => sum + (Number(c.system?.levels) || 0), 0);
  const primaryClass = classes.reduce(
    (best, c) => (!best || (Number(c.system?.levels) || 0) > (Number(best.system?.levels) || 0) ? c : best), null);
  const identifier = primaryClass?.system?.identifier ?? primaryClass?.name?.toLowerCase();
  const subclass = items.find(i => i.type === 'subclass' && identifier && i.system?.classIdentifier === identifier);

  const scores = {};
  for (const k of ABILITIES) {
    const v = actor?.system?.abilities?.[k]?.value;
    if (v !== undefined && v !== null) scores[k] = Number(v);
  }

  const out = [];
  for (const i of items) {
    const kind = kindOf(i);
    if (!kind) continue;
    // An unidentified item keeps its secret: only the player-facing name and
    // description (dnd5e: system.identified / system.unidentified.*) leave this world.
    const hidden = i.system?.identified === false;
    out.push({
      id: i._id, name: hidden ? (i.system?.unidentified?.name || UNIDENTIFIED_NAME) : i.name, img: i.img ?? null,
      description: hidden ? (i.system?.unidentified?.description ?? '') : (i.system?.description?.value ?? ''),
      quantity: i.system?.quantity ?? 1,
      kind
    });
  }

  const progression = [];
  for (const i of items) {
    if (i.type === 'spell') progression.push({ id: i._id, kind: 'spell', name: i.name });
    else if (i.type === 'feat') progression.push({ id: i._id, kind: 'feature', name: i.name });
  }

  return {
    system: 'dnd5e',
    name: actor?.name ?? null,
    img: actor?.img ?? null,
    biography: actor?.system?.details?.biography?.value ?? '',
    level,
    primary: {
      className: primaryClass?.name ?? null,
      subclassName: subclass?.name ?? null,
      origin: items.find(i => i.type === 'race')?.name ?? null,
      background: items.find(i => i.type === 'background')?.name ?? null
    },
    scores,
    currencyGp: toGp(actor),
    items: out,
    progression
  };
}
