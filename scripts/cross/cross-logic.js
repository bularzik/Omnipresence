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

/**
 * The side of `record` that `omniId` is in a world running `systemId`: the id
 * must match AND that side must belong to that system. The links pack is shared
 * by every system, so an id match alone proves nothing.
 */
export function sideInSystem(record, omniId, systemId) {
  const side = sideOf(record, omniId);
  return side && record.sides[side].system === systemId ? side : null;
}

export function owedLevels(record, side, currentLevel) {
  return Math.max(0, (record?.sides?.[side]?.creditedLevel ?? 0) - (Number(currentLevel) || 0));
}

// ---------------------------------------------------------------- crossing rows

/** The level suggestion rule in effect: 'perLevel', or 'target' for anything else. */
function levelRuleOf(rule) {
  return rule === 'perLevel' ? 'perLevel' : 'target';
}

const otherSide = side => (side === 'home' ? 'away' : 'home');
const qtyOf = item => (item?.quantity ?? 1);
const byId = (list, id) => (list ?? []).find(i => i.id === id) ?? null;


const NO_CAP = 1e9;
const carryOf = side => Math.max(0, Number(side?.levelCarry) || 0);

/** Destination levels still available before its system maximum (counting levels it already holds). */
function roomFor({ record, to, rules, destLevel }) {
  const max = rules.maxLevel?.(record.sides[to].system);
  if (!Number.isFinite(max)) return NO_CAP;
  const held = Math.max(record.sides[to].creditedLevel ?? 0, Number(destLevel) || 0);
  return Math.max(0, max - held);
}

/**
 * What applying a level row with the GM's `value` does to the pair record, so
 * the engine and applyCrossingToRecord agree. `toCredited` is what the
 * destination applier's grantLevels must be given.
 *   perLevel: from side keeps creditedLevel = source level and carries what
 *   was not used; the destination moves its own uncounted levels into its
 *   carry and is credited the granted levels on top of what it really holds.
 *   target: the destination is credited `value` more; nothing is carried.
 */
export function planLevelGrant({ record, from, row, value, destLevel, rule = 'target' }) {
  const to = otherSide(from);
  const t = record.sides[to];
  const tCred = t.creditedLevel ?? 0;
  if (levelRuleOf(rule) !== 'perLevel') {
    const granted = Number(value) || 0;
    return { granted, used: null, fromCarry: 0, toCredited: tCred + granted, toCarry: carryOf(t) };
  }
  const raw = Math.floor(Number(value));
  const room = row.room ?? NO_CAP;
  const granted = Math.min(Number.isFinite(raw) ? Math.max(0, raw) : 0, room);
  const ratio = row.ratio ?? 1;
  const available = row.available ?? Math.max(0, row.sourceLevel - row.creditedLevel) + carryOf(record.sides[from]);
  const convertible = Math.floor(available / ratio + 1e-9);
  // Levels that could not convert because the destination is at its maximum are dropped, not carried.
  const capped = room < convertible && granted >= room;
  const used = capped ? available : Math.min(available, Math.ceil(granted * ratio - 1e-9));
  const actual = Math.max(0, Number(destLevel) || 0);
  return {
    granted, used, fromCarry: available - used,
    toCredited: Math.max(tCred, actual) + granted,
    toCarry: carryOf(t) + Math.max(0, actual - tCred)
  };
}

/** The item map entry that has `id` on the `side` side, or null. */
function entryFor(itemMap, side, id) {
  return (itemMap ?? []).find(e => e[side] === id) ?? null;
}

/**
 * Rows for a crossing from `from` to the other side. The destination is the
 * other side; `destSnapshot` is its current state read live.
 *
 * `stale` means there is nothing to bring: the record is not linked, the source
 * has no snapshot, or the source has not published since the baseline last
 * advanced and no rows are left over. Rows the GM left unticked at an earlier
 * crossing are kept even when the source has not published again.
 */
export function buildCrossingRows({ record, from, destSnapshot, rules, rule = 'target' }) {
  const stale = { rows: [], stale: true };
  const to = otherSide(from);
  const source = record?.sides?.[from]?.snapshot;
  if (record?.status !== 'linked' || !source || !record.baseline) return stale;

  const bFrom = record.baseline[from];
  const bTo = record.baseline[to];
  const unpublished = !(record.sides[from].publishedAt > record.baselineAt);
  const map = record.itemMap ?? [];
  const rows = [];

  // ---- level
  const credited = record.sides[from].creditedLevel ?? 0;
  const gain = Math.max(0, source.level - credited);
  const ratio = rules.levelRatio?.(record.sides[from].system) ?? 1;
  if (levelRuleOf(rule) === 'perLevel') {
    // Whole destination levels only. Source levels not converted are kept in
    // the side's own levelCarry (levels seen but not yet converted), apart from
    // creditedLevel (levels seen). The destination never goes past its maximum.
    const available = gain + carryOf(record.sides[from]);
    const convertible = Math.floor(available / ratio + 1e-9);
    const room = roomFor({ record, to, rules, destLevel: destSnapshot?.level });
    const suggested = Math.min(convertible, room);
    const carry = room < convertible ? 0 : Math.max(0, available - Math.ceil(suggested * ratio - 1e-9));
    if (gain > 0 || suggested > 0) {
      rows.push({
        id: 'level', group: 'progression', kind: 'level',
        label: String(source.level),
        // With no new level (a carry converting on its own) there is no "from → to" to show.
        detail: `${gain > 0 ? `${credited} → ${source.level}` : source.level}${carry > 0 ? ` (${carry} carried over)` : ''}`,
        ticked: true, bothSides: false, suggested, sourceItemId: null, destItemId: null,
        creditedLevel: credited, sourceLevel: source.level, gain, ratio, carry, available, room,
        destGain: Math.max(0, (destSnapshot?.level ?? 0) - (bTo?.level ?? 0))
      });
    }
  } else if (gain > 0) {
    const levels = Math.max(0, rules.convertLevel(source.level, record.sides[from].system) - (record.sides[to].creditedLevel ?? 0));
    rows.push({
      id: 'level', group: 'progression', kind: 'level',
      label: String(source.level),
      detail: `${credited} → ${source.level}`,
      ticked: true, bothSides: false, suggested: levels, sourceItemId: null, destItemId: null,
      creditedLevel: credited, sourceLevel: source.level, ratio, carry: 0,
      // Both sides gained: the destination's own gain since the baseline, shown beside the source's.
      destGain: Math.max(0, (destSnapshot?.level ?? 0) - (bTo?.level ?? 0))
    });
  }

  // ---- progression with no counterpart (notes)
  const known = new Set((bFrom.progression ?? []).map(p => p.id));
  const levelSeen = record.sides[from].levelSeen ?? bFrom.level ?? 0;
  const filed = new Set(record.sides[from].owedFiled ?? []);
  for (const p of source.progression ?? []) {
    if (known.has(p.id)) continue;
    // Owed once filed as owed (until applied or dismissed), or when the side's
    // level at the last crossing was below its credit.
    const owed = filed.has(p.id) || levelSeen < credited;
    rows.push({
      id: `note:${p.id}`, group: owed ? 'owed' : 'progression', kind: 'note',
      label: p.name, detail: p.kind, ticked: !owed, bothSides: false,
      suggested: null, sourceItemId: null, destItemId: null
    });
  }

  // ---- items
  // "Changed on both sides": the counterpart was deleted by hand, or its
  // quantity moved since the baseline.
  const bothSidesFor = destId => {
    const now = byId(destSnapshot?.items, destId);
    if (!now) return true;
    const was = byId(bTo?.items, destId);
    return !!was && qtyOf(now) !== qtyOf(was);
  };

  for (const s of source.items ?? []) {
    const entry = entryFor(map, from, s.id);
    const inBaseline = byId(bFrom.items, s.id);
    if (!inBaseline) {
      if (entry) continue;   // mapped already (a stand-in from the other side) or dismissed
      rows.push({
        id: `gained:${s.id}`, group: 'items', kind: 'itemGained',
        label: s.name, detail: `× ${qtyOf(s)}`, ticked: true, bothSides: false,
        suggested: qtyOf(s), sourceItemId: s.id, destItemId: null
      });
      continue;
    }
    if (qtyOf(s) === qtyOf(inBaseline)) continue;
    if (!entry || entry[to] == null) continue;   // dismissed or never paired
    const destId = entry[to];
    const destWas = byId(bTo?.items, destId) ?? byId(destSnapshot?.items, destId);
    const suggested = Math.max(0, qtyOf(destWas) + (qtyOf(s) - qtyOf(inBaseline)));
    const both = bothSidesFor(destId);
    rows.push({
      id: `qty:${s.id}`, group: 'items', kind: 'itemQuantity',
      label: s.name, detail: `${qtyOf(inBaseline)} → ${qtyOf(s)}`, ticked: !both, bothSides: both,
      suggested, sourceItemId: s.id, destItemId: destId
    });
  }
  for (const b of bFrom.items ?? []) {
    if (byId(source.items, b.id)) continue;
    const entry = entryFor(map, from, b.id);
    if (!entry || entry[to] == null) continue;
    const both = bothSidesFor(entry[to]);
    rows.push({
      id: `lost:${b.id}`, group: 'items', kind: 'itemLost',
      label: b.name, detail: '', ticked: !both, bothSides: both,
      suggested: 0, sourceItemId: b.id, destItemId: entry[to]
    });
  }

  // ---- currency
  const delta = Math.round(((source.currencyGp ?? 0) - (bFrom.currencyGp ?? 0)) * 100) / 100;
  if (delta !== 0) {
    rows.push({
      id: 'currency', group: 'items', kind: 'currency',
      label: 'gp', detail: `${delta > 0 ? '+' : ''}${delta}`, ticked: true, bothSides: false,
      suggested: delta, sourceItemId: null, destItemId: null
    });
  }

  if (unpublished && rows.length === 0) return stale;
  return { rows, stale: false };
}

// ---------------------------------------------------------------- baseline advance

/**
 * Advance the baseline for the rows the GM applied or dismissed and nothing
 * else, so every other row is offered again by buildCrossingRows.
 *
 * applied: [{ rowId, value, destItemId }]   dismissed: [rowId]
 * The source baseline moves to the source's current value for each such row.
 * The destination baseline moves only for the items touched (to what the
 * destination looks like after the write) and, for currency, by the amount the
 * destination really changed (destSnapshotBefore to destSnapshotAfter), so destination changes this crossing did not touch stay visible
 * to a crossing in the other direction.
 */
export function applyCrossingToRecord({ record, from, rows, applied, dismissed, destSnapshotBefore, destSnapshotAfter, complete, now, rule = 'target', rules = null }) {
  const r = clone(record);
  const to = otherSide(from);
  const source = r.sides[from].snapshot;
  const bFrom = r.baseline[from];
  const bTo = r.baseline[to];
  const after = destSnapshotAfter ?? {};

  const appliedBy = new Map((applied ?? []).map(a => [a.rowId, a]));
  const dismissedSet = new Set(dismissed ?? []);
  const setItem = (snapshot, item) => {
    snapshot.items ??= [];
    const i = snapshot.items.findIndex(x => x.id === item.id);
    if (i === -1) snapshot.items.push(clone(item)); else snapshot.items[i] = clone(item);
  };
  const dropItem = (snapshot, id) => { snapshot.items = (snapshot.items ?? []).filter(x => x.id !== id); };

  for (const row of rows ?? []) {
    const a = appliedBy.get(row.id);
    const handled = a || dismissedSet.has(row.id);
    if (!handled) continue;

    switch (row.kind) {
      case 'level': {
        // Entering 0 on a row that suggested more means "keep for later", under
        // both rules: nothing is counted and nothing else changes for the level,
        // so the row is offered again at the next crossing. (perLevel keeps the
        // levels in the carry through planLevelGrant below.) Dismiss discards.
        if (a && levelRuleOf(rule) !== 'perLevel' && (Number(a.value) || 0) === 0 && (row.suggested ?? 0) > 0) break;
        bFrom.level = source.level;
        // creditedLevel means "levels seen or owed", whatever the rule. It never
        // goes down: a side that has not yet taken levels it is owed sits below
        // its credited level, and a carry-only row must not erase that debt.
        r.sides[from].creditedLevel = Math.max(r.sides[from].creditedLevel ?? 0, row.sourceLevel);
        if (levelRuleOf(rule) !== 'perLevel') {
          r.sides[from].levelCarry = 0;
          if (a) r.sides[to].creditedLevel = (r.sides[to].creditedLevel ?? 0) + (Number(a.value) || 0);
        } else if (a) {
          const plan = planLevelGrant({ record: r, from, row, value: a.value, destLevel: after.level, rule });
          r.sides[from].levelCarry = plan.fromCarry;
          r.sides[to].creditedLevel = plan.toCredited;
          r.sides[to].levelCarry = plan.toCarry;
        } else {
          r.sides[from].levelCarry = 0;   // dismissed: everything counted, nothing carried
        }
        break;
      }
      case 'note': {
        const id = row.id.slice('note:'.length);
        const entry = (source.progression ?? []).find(p => p.id === id);
        bFrom.progression ??= [];
        if (entry && !bFrom.progression.some(p => p.id === id)) bFrom.progression.push(clone(entry));
        break;
      }
      case 'itemGained': {
        const s = byId(source.items, row.sourceItemId);
        if (s) setItem(bFrom, s);
        if (a) {
          r.itemMap.push({ [from]: row.sourceItemId, [to]: a.destItemId ?? null });
          const d = byId(after.items, a.destItemId);
          if (d) setItem(bTo, d);
        } else {
          r.itemMap.push({ [from]: row.sourceItemId, [to]: null });
        }
        break;
      }
      case 'itemQuantity': {
        const s = byId(source.items, row.sourceItemId);
        if (s) setItem(bFrom, s);
        if (a) {
          const d = byId(after.items, row.destItemId);
          if (d) setItem(bTo, d);
        }
        break;
      }
      case 'itemLost':
        dropItem(bFrom, row.sourceItemId);
        if (a) dropItem(bTo, row.destItemId);
        break;
      case 'currency':
        bFrom.currencyGp = source.currencyGp;
        if (a) {
          // Advance by what the destination really changed (rounding and clamping
          // at zero can make that differ from the request), so nothing echoes back.
          const real = destSnapshotBefore && after.currencyGp != null
            ? after.currencyGp - (destSnapshotBefore.currencyGp ?? 0)
            : (Number(a.value) || 0);
          bTo.currencyGp = Math.round(((bTo.currencyGp ?? 0) + real) * 100) / 100;
        }
        break;
      default:
        break;
    }
  }

  // Owed-gain tracking for the side crossed from: a gain filed as owed stays
  // owed until it is applied or dismissed, and the level last seen moves to
  // the side's current level whenever a crossing from it is applied.
  const filed = new Set(r.sides[from].owedFiled ?? []);
  for (const row of rows ?? []) {
    if (row.kind !== 'note') continue;
    const id = row.id.slice('note:'.length);
    if (appliedBy.has(row.id) || dismissedSet.has(row.id)) filed.delete(id);
    else if (row.group === 'owed') filed.add(id);
  }
  // Ids are kept even when missing from this snapshot: a stale publish from
  // another world of the same system must not un-file an owed gain.
  r.sides[from].owedFiled = [...filed];
  r.sides[from].levelSeen = source.level;

  // perLevel: a crossing from this side with a destination that has no room
  // left (its system maximum) can never use a carry, so it is cleared whatever
  // rows were applied or dismissed; otherwise a leftover carry would sit there
  // unoffered for good.
  if (levelRuleOf(rule) === 'perLevel' && rules && (appliedBy.size > 0 || dismissedSet.size > 0)) {
    const room = roomFor({ record: r, to, rules, destLevel: after.level });
    if (room <= 0) r.sides[from].levelCarry = 0;
  }

  if (complete) r.storyAt = to;
  r.baselineAt = now;
  return r;
}

// ---------------------------------------------------------------- link start decision

/**
 * What startLink may do with an actor's sync id. A player can stamp any id on
 * an actor they own, so an id the actor already carried is never bound
 * directly:
 *   'mint'      no id yet: generate one and bind it (the only direct bind)
 *   'refuse'    a pair record already references this id (bound or not)
 *   'proceed'   the id is already bound to this very actor
 *   'authorize' the id is carried but not bound to this actor: the engine must
 *               pass the existing push check, and refuse the link if it fails
 */
export function decideLinkStart({ carriedId, boundToActor, existingRecord }) {
  if (!carriedId) return 'mint';
  if (existingRecord) return 'refuse';
  return boundToActor ? 'proceed' : 'authorize';
}

// ---------------------------------------------------------------- untrusted text

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * Text that came from a player-editable name (actors, items, worlds,
 * progression) or from another world, made safe to put into HTML or enriched
 * content. Markup is escaped. Foundry's enrichers ([[/r ...]], @UUID[...],
 * @Embed[...]) run over the DECODED text, so entity-encoding their brackets
 * does nothing: an invisible word joiner (U+2060) after every `[` and `@`
 * breaks the patterns instead, and survives HTML decoding.
 */
export function safeText(value) {
  return String(value ?? '')
    .replace(/[[@]/g, c => `${c}\u2060`)
    .replace(/[&<>"']/g, c => ENTITIES[c]);
}

/**
 * The pending level a Daggerheart-style sheet should hold after owed levels
 * are credited: the larger of what is already pending and the credit, and
 * only when it is above the current level, never past `max`. null = nothing to write.
 */
export function nextPendingLevel({ current, changed, credited, max = Infinity }) {
  const target = Math.min(Math.max(Number(changed) || 0, Number(credited) || 0), max);
  return target > (Number(current) || 0) ? target : null;
}

const sameValue = (a, b) => String(a ?? '') === String(b ?? '');

/**
 * Carry the crossing screen's per-row state (ticks, edited values, "create as"
 * choices) across a re-render. Only what the GM actually changed is kept
 * (`edited`, set by readRowState): an unedited row takes the NEW suggestion and
 * default, so a stale suggestion is never kept as though the GM typed it. Rows
 * that vanished are dropped.
 */
export function mergeRowState(previous, rows) {
  const prev = previous ?? {};
  const was = prev.edited ?? {};
  const out = { ticked: {}, values: {}, createAs: {}, edited: { ticked: {}, values: {}, createAs: {} } };
  for (const row of rows ?? []) {
    const id = row.id;
    if (was.ticked?.[id] && prev.ticked && id in prev.ticked) {
      out.ticked[id] = !!prev.ticked[id];
      out.edited.ticked[id] = true;
    } else {
      out.ticked[id] = !!row.ticked;
    }
    if (was.values?.[id] && prev.values && id in prev.values) {
      out.values[id] = prev.values[id];
      out.edited.values[id] = true;
    } else if (row.suggested !== null && row.suggested !== undefined) {
      out.values[id] = row.suggested;
    }
    if (was.createAs?.[id] && prev.createAs && id in prev.createAs) {
      out.createAs[id] = prev.createAs[id];
      out.edited.createAs[id] = true;
    }
  }
  return out;
}

/**
 * Fold what the screen's inputs show right now into the row state, judged
 * against the rows currently displayed: a value counts as the GM's (edited)
 * once it differs from that row's suggestion, a tick once it differs from the
 * row's default, a "create as" choice once one is picked, and stays so. Rows
 * the inputs do not show are left as they were.
 * @param {object|null} previous the state from mergeRowState/readRowState
 * @param {Array} rows the rows the inputs were rendered from
 * @param {{ticked: Object, values: Object, createAs: Object}} read the inputs' current contents
 */
export function readRowState(previous, rows, read) {
  const out = {
    ticked: { ...(previous?.ticked ?? {}) }, values: { ...(previous?.values ?? {}) }, createAs: { ...(previous?.createAs ?? {}) },
    edited: {
      ticked: { ...(previous?.edited?.ticked ?? {}) },
      values: { ...(previous?.edited?.values ?? {}) },
      createAs: { ...(previous?.edited?.createAs ?? {}) }
    }
  };
  const byId = new Map((rows ?? []).map(r => [r.id, r]));
  // Marks are only ever added here: once the GM changed a tick, value or choice
  // it stays theirs, even if the row's default later moves onto it. They are
  // dropped only when the row itself disappears (mergeRowState).
  const mark = (field, id, differs) => {
    if (differs) out.edited[field][id] = true;
  };
  for (const [id, checked] of Object.entries(read?.ticked ?? {})) {
    const row = byId.get(id);
    if (!row) continue;
    out.ticked[id] = !!checked;
    mark('ticked', id, !!checked !== !!row.ticked);
  }
  for (const [id, value] of Object.entries(read?.values ?? {})) {
    const row = byId.get(id);
    if (!row) continue;
    out.values[id] = value;
    mark('values', id, !sameValue(value, row.suggested));
  }
  for (const [id, value] of Object.entries(read?.createAs ?? {})) {
    if (!byId.has(id)) continue;
    out.createAs[id] = value;
    mark('createAs', id, !!value);
  }
  return out;
}

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).filter(k => k !== 'publishedAt').sort((a, b) => a.localeCompare(b)).map(k => [k, canonical(v[k])]));
  }
  return v;
}

/** Whether `current` differs from the stored snapshot (key order and publishedAt ignored; a missing one counts as changed). */
export function snapshotChanged(current, stored) {
  if (!current && !stored) return false;
  if (!current || !stored) return true;
  return JSON.stringify(canonical(current)) !== JSON.stringify(canonical(stored));
}

/**
 * The pending records a world running `systemId` can offer: pending, aimed at
 * this system, and with enough data to show. One unusable record never hides
 * the others.
 */
export function pendingEntries(records, systemId) {
  const out = [];
  for (const r of records ?? []) {
    if (!r || r.status !== 'pending' || r.sides?.away?.system !== systemId) continue;
    const name = r.sides?.home?.snapshot?.name;
    if (typeof name !== 'string' || !name || typeof r.sides.home.system !== 'string') continue;
    out.push({ pairId: r.pairId, name, fromSystem: r.sides.home.system, level: r.plan?.level ?? null });
  }
  return out;
}

/**
 * The subclass the create screen starts on: only a remembered pick for this
 * character that belongs to the chosen class; otherwise null ("Pick one").
 * A subclass is never guessed.
 */
export function initialSubclass({ remembered, subclasses, className }) {
  if (!remembered || !className) return null;
  const norm = v => String(v ?? '').trim().toLowerCase();
  const hit = (subclasses ?? []).find(s => s.className === className && norm(s.name) === norm(remembered));
  return hit ? hit.name : null;
}

/**
 * What a linked sheet's badge says, as { key, data } parts for the caller to
 * localize: pending, or linked + where the story is + owed level-ups.
 */
export function badgeParts({ record, side, currentLevel }) {
  const other = record.sides[side === 'home' ? 'away' : 'home'];
  if (record.status === 'pending') return [{ key: 'pending', data: { system: other.system } }];
  const parts = [
    { key: 'linked', data: { system: other.system, world: other.worldTitle ?? '?' } },
    record.storyAt === side ? { key: 'storyHere', data: {} } : { key: 'storyThere', data: { system: other.system } }
  ];
  const owed = owedLevels(record, side, currentLevel);
  if (owed > 0) parts.push({ key: 'owed', data: { count: owed } });
  return parts;
}

/**
 * After createAway's record save: 'keep' the character when the save resolved,
 * or when it threw but a re-read shows the record linked to this very
 * character (the write landed). 'unknown' when the save threw AND the re-read
 * itself failed: the write may have landed, and deleting a character a saved
 * record points at is the worse error, so the character is kept and the GM is
 * told. Otherwise 'discard'. Never discard a character a saved record points at.
 */
export function awayCreationOutcome({ saveResolved, saveThrew = false, rereadFailed = false, record, omniId }) {
  if (saveResolved) return 'keep';
  if (omniId && record?.status === 'linked' && record.sides?.away?.omniId === omniId) return 'keep';
  if (omniId && saveThrew && rereadFailed) return 'unknown';
  return 'discard';
}


/**
 * The pending record with the GM's picks remembered on it (plan.picks), so the
 * create screen preselects them when createAway failed before the link was
 * saved. Names only, and only the ones that were actually picked. Returns null
 * when the record is no longer pending (never write picks onto a linked or
 * missing record); everything else on the record is left as it is.
 */
export function rememberPicks(record, picks) {
  if (!record || record.status !== 'pending' || !picks) return null;
  const r = clone(record);
  const kept = {};
  for (const field of ['className', 'subclassName', 'origin', 'background']) {
    if (typeof picks[field] === 'string' && picks[field]) kept[field] = picks[field];
  }
  r.plan = { ...(r.plan ?? {}), picks: kept };
  return r;
}

/**
 * May the module refuse to auto-bind this sync id? True for an id any pair
 * record references (either side, any system), and, failing closed, for every
 * id until the index of records has loaded. It follows the links pack, not the
 * cross-system feature: a world where the feature is unavailable (Foundry 13,
 * an unsupported system) still shares that pack, so the guard applies there
 * too. Inert only where the pack is absent.
 */
export function forbidsAutoBind({ packPresent, indexLoaded, referenced }) {
  if (!packPresent) return false;
  return !indexLoaded || !!referenced;
}

/**
 * Whether the bind guard can answer for any id: 'inactive' without the links
 * pack (it never forbids anything), 'unknown' while its index of pair records
 * has not loaded (it forbids every id, failing closed), 'ready' once it can say
 * which ids are referenced.
 */
export function bindGuardState({ packPresent, indexLoaded }) {
  if (!packPresent) return 'inactive';
  return indexLoaded ? 'ready' : 'unknown';
}

/**
 * May a linked side be published right now? `syncAction` is the same-system
 * sync decision for the actor (decideSyncAction), null when it is not enrolled
 * in same-system sync, and 'unknown' when it could not be determined. A pull
 * or conflict still owed means the local copy is not the newest state of the
 * character, so publishing it would overwrite a newer snapshot.
 */
export function mayPublishSide({ syncAction }) {
  if (syncAction == null) return true;
  return syncAction === 'none' || syncAction === 'push';
}

/**
 * What a confirmed Decline may do, judged from the record as re-read INSIDE
 * the write queue: 'remove' only while it is still pending; 'created' when a
 * queued createAway has linked it meanwhile (never delete a linked record);
 * 'gone' when it no longer exists.
 */
export function pendingDeclineOutcome(record) {
  if (!record) return 'gone';
  return record.status === 'pending' ? 'remove' : 'created';
}
