// Pure crossing logic for linked characters. No Foundry globals, no node: imports.

const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/**
 * The rule-computed proposal for the away character. `to` is the destination
 * system; the pair rules already encode both directions, so it is not needed
 * to compute the plan.
 */
export function buildLinkPlan({ snapshot, to, rules, overrides }) {
  void to;
  return {
    level: rules.convertLevel(snapshot.level, snapshot.system),
    scores: rules.convertScores(snapshot.scores, snapshot.system),
    suggestions: rules.suggestPicks(snapshot.primary, snapshot.system, overrides ?? {}),
    items: (snapshot.items ?? []).map(i => ({ id: i.id, name: i.name, kind: i.kind, quantity: i.quantity }))
  };
}

export function createPairRecord({ pairId, now, home, awaySystem, plan, excludedItemIds }) {
  return {
    pairId,
    status: 'pending',
    createdAt: now,
    storyAt: 'home',
    sides: {
      home: {
        system: home.system, omniId: home.omniId, worldId: home.worldId, worldTitle: home.worldTitle,
        ownerName: home.ownerName ?? null,
        snapshot: clone(home.snapshot), publishedAt: now, creditedLevel: home.snapshot.level
      },
      away: {
        system: awaySystem, omniId: null, worldId: null, worldTitle: null, ownerName: null,
        snapshot: null, publishedAt: null, creditedLevel: plan.level
      }
    },
    plan: { ...clone(plan), excludedItemIds: [...(excludedItemIds ?? [])] },
    itemMap: [],
    baseline: null,
    baselineAt: null
  };
}

export function completeLink(record, { awayOmniId, worldId, worldTitle, awaySnapshot, itemMap, picks, now }) {
  const r = clone(record);
  r.status = 'linked';
  r.storyAt = 'away';
  r.sides.away = {
    ...r.sides.away,
    omniId: awayOmniId, worldId, worldTitle,
    snapshot: clone(awaySnapshot), publishedAt: now
  };
  r.plan.picks = clone(picks);
  r.baseline = { home: clone(r.sides.home.snapshot), away: clone(awaySnapshot) };
  r.baselineAt = now;
  r.itemMap = [
    ...clone(itemMap ?? []),
    ...(r.plan.excludedItemIds ?? []).map(id => ({ home: id, away: null }))
  ];
  return r;
}

export function sideOf(record, omniId) {
  if (!omniId) return null;
  if (record?.sides?.home?.omniId === omniId) return 'home';
  if (record?.sides?.away?.omniId === omniId) return 'away';
  return null;
}

export function owedLevels(record, side, currentLevel) {
  return Math.max(0, (record?.sides?.[side]?.creditedLevel ?? 0) - (Number(currentLevel) || 0));
}
