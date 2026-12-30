// Pure extractor for Daggerheart (2.14.2). No Foundry globals.
const TRAITS = ['agility', 'strength', 'finesse', 'instinct', 'presence', 'knowledge'];
const KINDS = new Set(['weapon', 'armor', 'consumable', 'loot']);

/** Highest Daggerheart character level. */
export const MAX_LEVEL = 10;

export function toGp(actor) {
  const g = actor?.system?.gold ?? {};
  const n = k => Number(g[k]) || 0;
  return n('coins') * 10 + n('handfuls') * 100 + n('bags') * 1000 + n('chests') * 10000;
}

/** Round to the nearest handful and normalise (10 handfuls = 1 bag, 10 bags = 1 chest). */
export function fromGp(gp) {
  let handfuls = Math.max(0, Math.round((Number(gp) || 0) / 100));
  const chests = Math.floor(handfuls / 100);
  handfuls -= chests * 100;
  const bags = Math.floor(handfuls / 10);
  handfuls -= bags * 10;
  return { handfuls, bags, chests };
}

export function extractSnapshot(actor) {
  const items = actor?.items ?? [];
  const own = type => items.find(i => i.type === type && !i.system?.isMulticlass);

  const scores = {};
  for (const k of TRAITS) {
    const v = actor?.system?.traits?.[k]?.value;
    if (v !== undefined && v !== null) scores[k] = Number(v);
  }

  const out = [];
  for (const i of items) {
    if (!KINDS.has(i.type)) continue;
    out.push({
      id: i._id, name: i.name, img: i.img ?? null,
      description: typeof i.system?.description === 'string' ? i.system.description : '',
      quantity: i.system?.quantity ?? 1,
      kind: i.type
    });
  }

  const progression = items
    .filter(i => i.type === 'domainCard')
    .map(i => ({ id: i._id, kind: 'domainCard', name: i.name }));
  for (const [id, e] of Object.entries(actor?.system?.experiences ?? {})) {
    progression.push({ id, kind: 'experience', name: e?.name ?? '' });
  }

  return {
    system: 'daggerheart',
    name: actor?.name ?? null,
    img: actor?.img ?? null,
    biography: actor?.system?.biography?.background ?? '',
    level: Number(actor?.system?.levelData?.level?.current) || 0,
    primary: {
      className: own('class')?.name ?? null,
      subclassName: own('subclass')?.name ?? null,
      origin: items.find(i => i.type === 'ancestry')?.name ?? null,
      background: items.find(i => i.type === 'community')?.name ?? null
    },
    scores,
    currencyGp: toGp(actor),
    items: out,
    progression
  };
}
