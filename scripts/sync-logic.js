// Pure, Foundry-independent sync helpers.
// No access to game/Hooks/CONST/ui — safe to unit-test under plain Node.

// Shared time conversion: ISO string → epoch ms (null/undefined → 0).
function toEpoch(iso) {
  return iso ? new Date(iso).getTime() : 0;
}

// Whether the actor was edited locally since its last sync. localModifiedAt
// missing → treated as the last-sync time (i.e. no local change).
function localChangedSince(localSyncedAt, localModifiedAt) {
  const localSync = toEpoch(localSyncedAt);
  const localMod = localModifiedAt ? toEpoch(localModifiedAt) : localSync;
  return localMod > localSync;
}

/**
 * Decide what sync action an enrolled actor needs, from timestamps alone.
 * Inputs are ISO date strings or null/undefined.
 * @returns {'push'|'pull'|'conflict'|'none'}
 */
export function decideSyncAction({ localSyncedAt, compSyncedAt, localModifiedAt }) {
  const localSync = toEpoch(localSyncedAt);
  const compSync = toEpoch(compSyncedAt);

  const localChanged = localChangedSince(localSyncedAt, localModifiedAt);
  const compNewer = compSync > localSync;

  if (compNewer && localChanged) return 'conflict';
  if (compNewer) return 'pull';
  if (localChanged) return 'push';
  return 'none';
}

/**
 * Decide whether an enrolled actor is in a sync conflict, for dashboard display.
 * When the shared compendium is loaded (`compAvailable`), uses the authoritative
 * three-timestamp decision. When it could not be loaded, falls back to the
 * local-only heuristic (local edited since last sync).
 * @returns {boolean}
 */
export function deriveConflictState({ localSyncedAt, compSyncedAt, localModifiedAt, compAvailable }) {
  if (compAvailable) {
    return decideSyncAction({ localSyncedAt, compSyncedAt, localModifiedAt }) === 'conflict';
  }
  return localChangedSince(localSyncedAt, localModifiedAt);
}

// Foundry-independent deep equality for plain data objects (no node: imports —
// this file also runs in the browser).
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false;
  }
  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) return false;
  if (aIsArray) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqual(a[k], b[k])) return false;
  }
  return true;
}

/**
 * Diff two arrays of embedded-document data by `_id`.
 * @returns {{toCreate: object[], toUpdate: object[], toDelete: string[]}}
 *   toCreate/toUpdate are full snapshot objects; toDelete is a list of _ids.
 *   Docs present on both sides with identical data are omitted.
 */
export function diffEmbedded(localDocs, snapshotDocs) {
  const localById = new Map(localDocs.map(d => [d._id, d]));
  const snapById = new Map(snapshotDocs.map(d => [d._id, d]));

  const toDelete = [];
  for (const id of localById.keys()) {
    if (!snapById.has(id)) toDelete.push(id);
  }

  const toCreate = [];
  const toUpdate = [];
  for (const [id, snap] of snapById) {
    const local = localById.get(id);
    if (!local) toCreate.push(snap);
    else if (!deepEqual(local, snap)) toUpdate.push(snap);
  }

  return { toCreate, toUpdate, toDelete };
}

/**
 * Walk a document's parent chain to the nearest ancestor whose documentName
 * matches. Uses `documentName` (a data property) so it stays Foundry-independent
 * and unit-testable. The passed document itself is never considered (start at
 * parent). Returns the matching ancestor, or null.
 */
export function resolveOwningDocument(doc, documentName) {
  let node = doc?.parent ?? null;
  while (node) {
    if (node.documentName === documentName) return node;
    node = node.parent ?? null;
  }
  return null;
}

/** Walk an embedded document's parent chain to the owning Actor (or null). */
export function resolveOwningActor(doc) {
  return resolveOwningDocument(doc, 'Actor');
}

/** Walk a journal page's parent chain to the owning JournalEntry (or null). */
export function resolveOwningJournal(doc) {
  return resolveOwningDocument(doc, 'JournalEntry');
}

/**
 * Decide whether a document is enrolled, from its stable id, its
 * `flags.omnipresence.enrolled` value, and whether the world registry lists it.
 *
 * The `enrolled` flag is owner-writable (so non-GM owners can enroll without the
 * GM-only world-setting write) and is authoritative when set. When the flag is
 * absent (legacy documents enrolled before flag-based enrollment) the world
 * registry decides, so existing enrollments keep working with no migration.
 * Foundry-independent.
 */
export function isEnrolledFrom({ id, enrolledFlag, inRegistry }) {
  if (!id) return false;
  if (enrolledFlag === true) return true;
  if (enrolledFlag === false) return false;
  return !!inRegistry;
}

// `_stats` is world-local too: its provenance (duplicateSource, createdTime)
// describes this world's document. Carried across by a pull it would let a
// forger in another world make a victim look like a copy of their document.
const WORLD_LOCAL_KEYS = ['_id', 'ownership', 'folder', '_stats'];

/**
 * Return a deep clone of actor data with world-local fields removed
 * (_id, ownership, folder, _stats). These are meaningless in any other
 * world, so they must never cross the shared compendium. Input is not mutated.
 */
export function stripWorldLocalFields(actorData) {
  const clone = structuredClone(actorData);
  for (const key of WORLD_LOCAL_KEYS) delete clone[key];
  return clone;
}

/**
 * Pulled data for a `recursive: false` update of a LOCAL document, carrying
 * that document's own `_stats`. The pulled data has no `_stats` (world-local,
 * stripped), and a non-recursive update would otherwise replace the whole
 * object with the server's partial one, wiping the local duplicateSource,
 * compendiumSource and exportSource. (Foundry ignores client values for its
 * managed fields, so createdTime is still reset by such an update; measured
 * on 14.369.) Neither input is mutated.
 * @param {object} data pulled, already-stripped data
 * @param {object} localSource the local document's source (`doc._source` / `toObject()`)
 */
export function withLocalStats(data, localSource) {
  const out = { ...data };
  delete out._stats;
  if (localSource?._stats) out._stats = structuredClone(localSource._stats);
  return out;
}

// Macros carry an `author` (creating user id) on top of the world-local keys.
// Both `ownership` and `author` are GM-only in Foundry, so a non-GM update that
// includes them is rejected by the server; and both are meaningless in another
// world. Strip all of them before a macro crosses worlds (push or pull), and
// `_stats` (world-local provenance) like every other document.
const MACRO_LOCAL_KEYS = ['_id', 'ownership', 'folder', 'author', '_stats'];

/**
 * Return a deep clone of macro data with world-local / GM-only fields removed
 * (_id, ownership, folder, author, _stats). On create Foundry assigns author and
 * ownership to the acting user, so dropping them lets a non-GM pull succeed.
 * Input is not mutated.
 */
export function stripMacroLocalFields(macroData) {
  const clone = structuredClone(macroData);
  for (const key of MACRO_LOCAL_KEYS) delete clone[key];
  return clone;
}

// Flag scopes that are never a third-party module dependency.
const NON_MODULE_FLAG_SCOPES = new Set(['core', 'omnipresence']);

/**
 * Module ids a journal depends on for full fidelity, derived from
 * (1) page `type` values namespaced as `module.subtype` (prefix before the
 * first dot) and (2) non-core, non-omnipresence `flags` scopes on the entry and
 * every page. Input is a plain object from JournalEntry#toObject(). Returns a
 * sorted, de-duplicated array. Foundry-independent.
 */
export function requiredModulesForJournal(journalData) {
  const ids = new Set();

  const collectFlagScopes = (flags) => {
    for (const scope of Object.keys(flags ?? {})) {
      if (!NON_MODULE_FLAG_SCOPES.has(scope)) ids.add(scope);
    }
  };

  collectFlagScopes(journalData?.flags);
  for (const page of journalData?.pages ?? []) {
    if (typeof page?.type === 'string' && page.type.includes('.')) {
      ids.add(page.type.slice(0, page.type.indexOf('.')));
    }
    collectFlagScopes(page?.flags);
  }

  return [...ids].sort();
}

/**
 * Page media `src` paths that are world-local (begin with `worlds/`) and so may
 * not resolve in another world. Input is a plain object from
 * JournalEntry#toObject(). Foundry-independent.
 */
export function worldLocalMediaPaths(journalData) {
  const paths = [];
  for (const page of journalData?.pages ?? []) {
    if (typeof page?.src === 'string' && page.src.startsWith('worlds/')) {
      paths.push(page.src);
    }
  }
  return paths;
}

// ---------------------------------------------------------------------------
// Cross-world link rewriting (Increment 2).
//
// The shared compendium stores links in a canonical, world-independent form:
// every local document id whose target is enrolled is replaced by the
// target's omnipresence id (`flags.omnipresence.id`, itself a valid
// `randomID(16)` document id — so schema-validated fields like Foundry's
// DocumentUUIDField accept it; an earlier `omni-<id>` prefixed form failed
// that validation and aborted pushes). Localizing reverses that against a
// target world's own ids. Ids absent from the translation map pass through
// untouched, so non-enrolled targets and stable page ids are never rewritten,
// and canonicalize is idempotent (an omniId is never a localToOmni key, and a
// local id is never an omniToLocal key, barring negligible 16-char random
// collisions). Unresolvable canonical ids stay dangling — they look like
// ordinary broken links — until a later login heals them.

const DOC_ID = '[A-Za-z0-9]{16}';
const UUID_BODY = `[A-Za-z]+\\.${DOC_ID}(?:\\.[A-Za-z]+\\.${DOC_ID})*`;

// The leading type segment here is `[A-Za-z]+`, not a document-type
// whitelist, so a whole-string like `Word.<16-alnum>` is rewritten if the id
// half collides with an enrolled local id (accepted: requires a random
// 16-char collision; round-trips cleanly).
/** Whole-string world-local document UUID (Compendium.* is world-independent — excluded). */
export const UUID_PATTERN = new RegExp(`^(?!Compendium\\.)${UUID_BODY}$`);

// In-string link syntaxes. Fresh RegExp per call site is not needed — these are
// only used with String#replace, which resets lastIndex per call.
const AT_UUID_RE = new RegExp(`@UUID\\[((?!Compendium\\.)${UUID_BODY})\\]`, 'g');
const LEGACY_RE = new RegExp(
  `@(Actor|JournalEntry|JournalEntryPage|Scene|Item|Macro|RollTable)\\[(${DOC_ID})\\]`, 'g'
);
const DATA_UUID_RE = new RegExp(`data-uuid="((?!Compendium\\.)${UUID_BODY})"`, 'g');

// Quoted whole-UUID strings inside code text — e.g. fromUuid('JournalEntry.<id>')
// in a macro command. Matching-quote delimited (', ", or `), full dotted UUID
// shape only, Compendium.* excluded. Only ids present in the translation map
// change, so a false positive requires a random 16-char collision with an
// enrolled document's id.
const QUOTED_UUID_RE = new RegExp(`(['"\`])((?!Compendium\\.)${UUID_BODY})\\1`, 'g');

// Translate the id segments of a dotted uuid ("Type.id.Type.id…"). Segment ids
// the translator does not recognize come back unchanged.
function translateUuid(uuid, translateId) {
  const parts = uuid.split('.');
  for (let i = 1; i < parts.length; i += 2) parts[i] = translateId(parts[i]);
  return parts.join('.');
}

// Rewrite every link occurrence inside one string value.
function rewriteString(value, translateId) {
  if (UUID_PATTERN.test(value)) return translateUuid(value, translateId);
  return value
    .replace(AT_UUID_RE, (_m, uuid) => `@UUID[${translateUuid(uuid, translateId)}]`)
    .replace(LEGACY_RE, (_m, type, id) => `@${type}[${translateId(id)}]`)
    .replace(DATA_UUID_RE, (_m, uuid) => `data-uuid="${translateUuid(uuid, translateId)}"`)
    .replace(QUOTED_UUID_RE, (_m, q, uuid) => `${q}${translateUuid(uuid, translateId)}${q}`);
}

// Deep-walk arbitrary plain data, rewriting every string. Pure — returns new
// structures, never mutates the input. `parentKey` lets flag-scope adapters
// hook objects under a `flags` key (see MODULE_ADAPTERS below).
function rewriteDeep(node, translateId, parentKey = null) {
  if (typeof node === 'string') return rewriteString(node, translateId);
  if (Array.isArray(node)) return node.map(n => rewriteDeep(n, translateId, null));
  if (node !== null && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = rewriteDeep(v, translateId, k);
    if (parentKey === 'flags') {
      for (const [scope, adapter] of Object.entries(MODULE_ADAPTERS)) {
        if (out[scope] && typeof out[scope] === 'object') {
          out[scope] = adapter(out[scope], translateId);
        }
      }
    }
    return out;
  }
  return node;
}

// Monk's Enhanced Journal stores relationships keyed by BARE local entry id,
// with a bare `id` property beside a full `uuid` string, and an `actor` flag
// that may be an object with a bare `id`. The generic walk rewrites the uuid
// strings; this adapter keeps the bare ids/keys consistent with them.
function mejAdapter(scope, translateId) {
  const out = { ...scope };
  const rel = out.relationships;
  if (rel && typeof rel === 'object' && !Array.isArray(rel)) {
    const next = {};
    for (const [key, value] of Object.entries(rel)) {
      const newKey = translateId(key);
      // A renamed entry must not clobber an identity-keyed one (and vice versa
      // an identity entry always wins): guards against corrupted pre-fix state
      // where both a stale omni- key and the local key coexist.
      if (newKey !== key && newKey in next) continue;
      const v = (value && typeof value === 'object' && typeof value.id === 'string')
        ? { ...value, id: translateId(value.id) }
        : value;
      next[newKey] = v;
    }
    out.relationships = next;
  }
  if (out.actor && typeof out.actor === 'object' && typeof out.actor.id === 'string') {
    out.actor = { ...out.actor, id: translateId(out.actor.id) };
  }
  return out;
}

// MEJ Campaign Companion marks a campaign with a Folder flag whose
// `defaultTimelineId` is the BARE local id of a timeline journal inside it.
function campaignCompanionAdapter(scope, translateId) {
  const campaign = scope.campaign;
  if (!campaign || typeof campaign !== 'object' || typeof campaign.defaultTimelineId !== 'string') return scope;
  return { ...scope, campaign: { ...campaign, defaultTimelineId: translateId(campaign.defaultTimelineId) } };
}

// Per-module adapters for link storage the generic walk cannot see (bare local
// ids without a Type. prefix). Each adapter receives the (already deep-walked)
// flag-scope object and the bare-id translator, and returns a new scope object.
const MODULE_ADAPTERS = {
  'monks-enhanced-journal': mejAdapter,
  'mej-campaign-companion': campaignCompanionAdapter
};

/**
 * Replace local ids of enrolled documents with the target's canonical
 * omnipresence id throughout `data`. @param localToOmni Map<localId, omniId>
 */
export function canonicalizeLinks(data, localToOmni) {
  const translateId = id => localToOmni.get(id) ?? id;
  return rewriteDeep(data, translateId);
}

/**
 * Replace resolvable canonical omnipresence ids with this world's local ids
 * throughout `data`; unresolvable ids stay dangling (healed at a later login
 * once the target exists). @param omniToLocal Map<omniId, localId>
 */
export function localizeLinks(data, omniToLocal) {
  const translateId = id => omniToLocal.get(id) ?? id;
  return rewriteDeep(data, translateId);
}

// ---------------------------------------------------------------------------
// Map-pin sync (pure helpers). Pins are scene Note documents that travel with
// their enrolled journal: captured into the pack copy's
// flags.omnipresence.pins on push, mirrored onto same-named scenes on apply.

/**
 * Build a journal's cross-world pin payload from per-scene note snapshots.
 * Only notes whose entryId matches journalLocalId are captured; entryId is
 * replaced with the journal's omnipresence id (bare local ids are invisible
 * to the generic link walk, so this substitution is explicit). Scene-name
 * collisions: the first occurrence wins; later same-named scenes that held
 * matching notes are reported for the caller to warn about. Input not mutated.
 * @returns {{ pins: Array<{sceneName: string, note: object}>, duplicateSceneNames: string[] }}
 */
export function capturePinPayload(sceneNotes, journalLocalId, journalOmniId) {
  const seen = new Set();
  const duplicates = new Set();
  const pins = [];
  for (const { sceneName, notes } of sceneNotes ?? []) {
    if (seen.has(sceneName)) {
      if ((notes ?? []).some(n => n.entryId === journalLocalId)) duplicates.add(sceneName);
      continue;
    }
    seen.add(sceneName);
    for (const note of notes ?? []) {
      if (note.entryId !== journalLocalId) continue;
      pins.push({ sceneName, note: { ...structuredClone(note), entryId: journalOmniId } });
    }
  }
  return { pins, duplicateSceneNames: [...duplicates].sort() };
}

/**
 * Localize a pin payload for this world: point every note at the local
 * journal id. (Every pin in a journal's payload targets that journal, so
 * this is a constant substitution.) Input not mutated.
 * Malformed payloads — non-array pins, entries without an object note — are tolerated and dropped.
 */
export function localizePins(pins, journalLocalId) {
  if (!Array.isArray(pins)) return [];
  return pins
    .filter(p => p && typeof p === 'object' && p.note && typeof p.note === 'object')
    .map(p => ({
      ...p,
      note: { ...structuredClone(p.note), entryId: journalLocalId }
    }));
}

// ---------------------------------------------------------------------------
// First-sync consent (pure helpers).

/**
 * Decide whether to show the first-sync consent prompt for a user in this
 * world. A user is prompted only on genuine first contact: no onboarding
 * marker AND no existing Omnipresence footprint (no stored prefs, no owned
 * enrolled actor or journal already carrying a syncedAt). Any footprint means
 * an existing world → skip (the caller back-fills the allow-list).
 * Foundry-independent.
 * @returns {'prompt'|'skip'}
 */
export function decideOnboarding({ hasOnboardedFlag, hasPrefs, ownsSyncedDoc }) {
  if (hasOnboardedFlag) return 'skip';
  if (hasPrefs) return 'skip';
  if (ownsSyncedDoc) return 'skip';
  return 'prompt';
}

/**
 * Whether an omnipresence id is in a per-world allow-list. A falsy id or a
 * missing/non-array list is never selected. Foundry-independent.
 * @returns {boolean}
 */
export function isSelected(id, allowList) {
  if (!id) return false;
  return Array.isArray(allowList) && allowList.includes(id);
}

/**
 * Case- and diacritic-insensitive substring filter over named picker
 * candidates. Lives here (not in the picker) so the matching rule is
 * unit-testable without a browser or Foundry globals.
 *
 * @param {Array<{id: string, name?: string}>} items
 * @param {string} query
 * @returns {Array<{id: string, name?: string}>} a new array; all items when
 *   the query is empty or whitespace-only.
 */
export function filterCandidates(items, query) {
  const normalize = (s) =>
    (s ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  const q = normalize(query).trim();
  if (!q) return [...items];
  return items.filter(item => normalize(item.name).includes(q));
}

// ---------------------------------------------------------------------------
// Journal folder sync (pure helpers). A marked folder (a "root") syncs its
// whole subtree. These helpers work on plain records so they run under Node:
//   FolderRecord \u2014 the shape of Folder#toObject():
//     { _id, folder (parent local id | null), name, color, sorting, sort, flags }
//   TreeNode \u2014 one folder keyed by omnipresence id, for diffing:
//     { id, parentId (omni id | null), name, color, sorting, sort }

/**
 * Walk a folder's parent chain (the folder itself included) to the nearest
 * folder flagged as a synced root. Returns that root's omnipresence id, or
 * null when no folder in the chain is a root. Cycles and unknown ids stop
 * the walk.
 * @param {string|null} folderLocalId
 * @param {Map<string, object>} foldersById  local id \u2192 FolderRecord
 */
export function findSyncedRootId(folderLocalId, foldersById) {
  let id = folderLocalId;
  const seen = new Set();
  while (id && !seen.has(id)) {
    seen.add(id);
    const record = foldersById.get(id);
    if (!record) return null;
    const omni = record.flags?.omnipresence;
    if (omni?.root === true && omni.id) return omni.id;
    id = record.folder ?? null;
  }
  return null;
}

/**
 * Flatten a root's subtree. `folders` comes back in breadth-first order \u2014
 * the root first, then each level \u2014 so callers can create parents before
 * children (and reverse it to delete children first). `journalIds` lists
 * every journal whose folder is in the subtree.
 * @returns {{ folders: object[], journalIds: string[] }}
 */
export function collectFolderTree(rootLocalId, folderRecords, journalRecords) {
  const root = folderRecords.find(f => f._id === rootLocalId);
  if (!root) return { folders: [], journalIds: [] };

  const byParent = new Map();
  for (const f of folderRecords) {
    const parent = f.folder ?? null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(f);
  }

  const folders = [];
  const queue = [root];
  const seen = new Set();
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f._id)) continue;
    seen.add(f._id);
    folders.push(f);
    for (const child of byParent.get(f._id) ?? []) queue.push(child);
  }

  const ids = new Set(folders.map(f => f._id));
  const journalIds = journalRecords
    .filter(j => j.folder && ids.has(j.folder))
    .map(j => j._id);
  return { folders, journalIds };
}

const FOLDER_SYNCED_FIELDS = ['parentId', 'name', 'color', 'sorting', 'sort'];

// Folder flag paths ([scope, ...keys]) that stay in their own world even
// though the rest of the scope syncs: they name world-local users/groups.
const FOLDER_LOCAL_FLAG_PATHS = [
  ['mej-campaign-companion', 'campaign', 'contributors']
];

function getPath(obj, path) {
  let node = obj;
  for (const k of path) {
    if (!node || typeof node !== 'object' || !(k in node)) return undefined;
    node = node[k];
  }
  return node;
}

/**
 * The part of a folder's flags that crosses worlds: every module scope except
 * omnipresence's own bookkeeping, minus FOLDER_LOCAL_FLAG_PATHS. Other modules
 * key their folder-level identity off these flags (a campaign folder is only
 * a campaign because of one), so dropping them loses that identity in every
 * other world. Deep clone; input not mutated.
 */
export function portableFolderFlags(flags) {
  const out = structuredClone(flags ?? {});
  delete out.omnipresence;
  for (const path of FOLDER_LOCAL_FLAG_PATHS) {
    const parent = getPath(out, path.slice(0, -1));
    if (parent && typeof parent === 'object') delete parent[path.at(-1)];
  }
  return out;
}

/**
 * A folder's full flags after applying another world's portable flags:
 * `source` wins for every module scope (a scope gone from source is gone
 * here), while this folder's own omnipresence scope and world-local paths are
 * kept - the latter only while their parent object still exists in source.
 * Meant for a non-recursive update that replaces `flags` wholesale.
 */
export function mergeFolderFlags(source, localFlags) {
  const out = structuredClone(source ?? {});
  if (localFlags?.omnipresence !== undefined) out.omnipresence = structuredClone(localFlags.omnipresence);
  for (const path of FOLDER_LOCAL_FLAG_PATHS) {
    const value = getPath(localFlags, path);
    const parent = getPath(out, path.slice(0, -1));
    if (value !== undefined && parent && typeof parent === 'object') parent[path.at(-1)] = structuredClone(value);
  }
  return out;
}

// Depth of a node within its own list (unknown/cyclic parents stop the count).
function treeDepth(node, byId) {
  let depth = 0;
  let parent = node.parentId ?? null;
  const seen = new Set();
  while (parent && byId.has(parent) && !seen.has(parent)) {
    seen.add(parent);
    depth++;
    parent = byId.get(parent).parentId ?? null;
  }
  return depth;
}

/**
 * The portable flags a folder should end up with after `source` is applied
 * to `target`. Normally source replaces target outright. `partial` means the
 * pack side predates module-flag sync (no `moduleFlags` marker): its flags
 * are an incomplete, merged view, so the result is a scope-level union with
 * source winning per scope and nothing removed - otherwise whichever world
 * synced first after the upgrade would erase every other world's flags.
 * Input not mutated.
 */
export function resolveFolderFlags(source, target, partial) {
  if (!partial) return structuredClone(source ?? {});
  return structuredClone({ ...(target ?? {}), ...(source ?? {}) });
}

/**
 * Diff two folder trees keyed by omnipresence id. `toCreate` and `toUpdate`
 * are source nodes (parents before children); `toDelete` is target ids
 * (children before parents), so callers can apply the result in order.
 * A node is an update when any of parentId/name/color/sorting/sort differ
 * (undefined and null compare equal) or its portable `flags` would change.
 * A toUpdate node's `flags` is the resolved result to write (see
 * resolveFolderFlags; a node's `flagsPartial` marks a pre-marker pack folder).
 */
export function diffFolderTree(sourceNodes, targetNodes) {
  const sourceById = new Map(sourceNodes.map(n => [n.id, n]));
  const targetById = new Map(targetNodes.map(n => [n.id, n]));

  const bySourceDepth = [...sourceNodes].sort(
    (a, b) => treeDepth(a, sourceById) - treeDepth(b, sourceById)
  );
  const toCreate = [];
  const toUpdate = [];
  for (const node of bySourceDepth) {
    const existing = targetById.get(node.id);
    if (!existing) { toCreate.push(node); continue; }
    const flags = resolveFolderFlags(node.flags, existing.flags, !!(node.flagsPartial || existing.flagsPartial));
    const changed = FOLDER_SYNCED_FIELDS.some(k => (existing[k] ?? null) !== (node[k] ?? null)) ||
      !deepEqual(flags, existing.flags ?? {});
    if (changed) toUpdate.push({ ...node, flags });
  }

  const toDelete = [...targetNodes]
    .filter(n => !sourceById.has(n.id))
    .sort((a, b) => treeDepth(b, targetById) - treeDepth(a, targetById))
    .map(n => n.id);

  return { toCreate, toUpdate, toDelete };
}

/**
 * Classify a journal's folder-membership transition from the root it was
 * enrolled through (`viaFolder`) and the root its *current* folder chain
 * resolves to (`rootId`, from findSyncedRootId). Update hooks only see the
 * new folder, so `viaFolder` is what remembers the old membership.
 * @returns {'none'|'enter'|'leave'|'stay'|'switch'}
 */
export function classifyMembership({ viaFolder, rootId }) {
  const via = viaFolder || null;
  const root = rootId || null;
  if (!via && !root) return 'none';
  if (!via) return 'enter';
  if (!root) return 'leave';
  if (via === root) return 'stay';
  return 'switch';
}

/**
 * What a target world does with a local member journal whose pack copy is
 * gone: `delete` (the source deleted it), `detach` (the source moved it out
 * — unenroll, keep the copy), or `push` (no tombstone: the pack copy was
 * never written, e.g. a player enrolled it with no GM connected).
 * @returns {'delete'|'detach'|'push'}
 */
export function resolveTombstoneAction(tombstones, omniId) {
  const entry = tombstones?.[omniId];
  if (entry?.reason === 'deleted') return 'delete';
  if (entry?.reason === 'removed') return 'detach';
  return 'push';
}

/**
 * A root is going away (deleted or unsynced): drop it from a saved folder
 * list. An absent list ("all") stays absent — writing out the roots known
 * right now would silently exclude every root shared later.
 */
export function forgetFolderSelection(allowList, rootId) {
  if (allowList == null) return null;
  return allowList.filter(id => id !== rootId);
}

/**
 * One-time upgrade to explicit folder opt-in. Before 0.9.0 an absent list
 * (and 0.8.0's "every folder" mode) admitted every shared root; now only
 * listed roots sync. Fold in the roots already in this world so nothing that
 * syncs today stops. Returns the new list, or null when nothing needs doing.
 */
export function upgradeFolderSelection(allowList, legacyMode, localRootIds) {
  if (Array.isArray(allowList) && !legacyMode) return null;
  return [...new Set([...(allowList ?? []), ...localRootIds])];
}

/**
 * Rows for the Journal sidebar's "Shared from other worlds" list: pack roots
 * this user gates (GM: no ownerName; player: their name), not deleted and not
 * in this world yet. `waiting`: a player already chose it and the import
 * waits for a GM (a GM imports on click, so a GM row never waits).
 * @param {Array<{id: string, name: string, ownerName: string|null, deleted: boolean}>} packRoots
 * @returns {Array<{id: string, name: string, waiting: boolean}>}
 */
export function sharedFolderRows(packRoots, { isGM, userName }, allowList, localRootIds) {
  const local = new Set(localRootIds);
  const chosen = new Set(allowList ?? []);
  return packRoots
    .filter(r => !r.deleted && !local.has(r.id))
    .filter(r => (isGM ? r.ownerName === null : r.ownerName === userName))
    .map(r => ({ id: r.id, name: r.name, waiting: !isGM && chosen.has(r.id) }))
    .sort((x, y) => x.name.localeCompare(y.name));
}

/**
 * Whether the current user is the one whose preferences and allow-list gate a
 * document. Ownership for sync is decided by the `ownerName` flag, not by
 * Foundry's `isOwner`: a GM has isOwner on every document, so isOwner alone
 * would let the GM's list gate every player's document and fill the picker
 * with everyone's characters. A document with no ownerName is GM-owned.
 */
export function isGateUser({ ownerName, isGM, userName }) {
  return ownerName ? ownerName === userName : !!isGM;
}

/**
 * Should THIS client import a compendium document picked by its gate user?
 * A player imports only their own picks, and only with the create permission.
 * A GM imports GM-owned copies, and a player's picks unless that player is
 * online and can create the document themselves (their own client does it,
 * so the GM stepping in would race it into a duplicate).
 * @returns {boolean}
 */
export function shouldImportFor({ isGM, isSelf, ownerIsGM, ownerActive, ownerCanCreate }) {
  if (!isGM) return isSelf && ownerCanCreate;
  return ownerIsGM || !(ownerActive && ownerCanCreate);
}

const normName = name => String(name ?? '').trim().toLowerCase();

/**
 * Duplicate guard: a local, NOT yet synced actor that looks like the
 * compendium copy about to be imported (same normalized name, owned by the
 * same gate user). Player-owned copies only — a GM owns every local actor, so
 * a same-name NPC would otherwise block a legitimate GM-owned import.
 * @param {{name: string, ownerName: string|null}} comp
 * @param {Array<{id: string, name: string, enrolled: boolean, ownedByGateUser: boolean}>} locals
 * @returns {string|null} the local actor id, or null
 */
export function findUnsyncedLookalike(comp, locals) {
  if (!comp?.ownerName) return null;
  const target = normName(comp.name);
  const hit = locals.find(l => !l.enrolled && l.ownedByGateUser && normName(l.name) === target);
  return hit?.id ?? null;
}

/**
 * Flags for a link that takes the compendium copy ("Use this"): the
 * compendium's flags, with every local scope except `omnipresence` laid over
 * them — so other modules' data (e.g. `ddbimporter`) survives in this world.
 * Scope-level (shallow) merge: a local scope replaces the compendium's whole.
 * @returns {object}
 */
export function mergeForeignFlags(localFlags, compFlags) {
  const out = { ...(compFlags ?? {}) };
  for (const [scope, value] of Object.entries(localFlags ?? {})) {
    if (scope === 'omnipresence') continue;
    out[scope] = value;
  }
  return out;
}

/**
 * `flags.omnipresence` for a link that keeps this world's copy ("Keep this").
 * syncedAt EQUALS the compendium's and localModifiedAt is now, so
 * decideSyncAction returns `push` — an older syncedAt would read as a conflict.
 * @returns {{id: string, ownerName: string|null, syncedAt: string, localModifiedAt: string, enrolled: true}}
 */
export function keepLocalLinkFlags({ omniId, ownerName, compSyncedAt, now }) {
  return { id: omniId, ownerName, syncedAt: compSyncedAt, localModifiedAt: now, enrolled: true };
}

/**
 * Follow merge redirects (`mergedInto`) from `id` to the surviving id.
 * @param {string} id
 * @param {Record<string, string>} mergedIntoById
 * @returns {string|null} the final id, or null on a cycle
 */
export function resolveMerge(id, mergedIntoById) {
  const seen = new Set();
  let current = id;
  while (mergedIntoById[current]) {
    if (seen.has(current)) return null;
    seen.add(current);
    current = mergedIntoById[current];
  }
  return current;
}

/**
 * Authorize a player-queued merge before a GM writes it (the queue lives on
 * the player's own User flags, so its contents are untrusted). A requester
 * may only retire their OWN shared copy (`from`), into another of their own
 * (`to`); neither may already be a stub, and they must differ. GM-owned
 * copies (no ownerName) can never be stubbed through the queue.
 * @param {{from: string, to: string}|null} entry
 * @param {string|null} requesterName the queuing user's name
 * @param {Record<string, {ownerName: string|null, mergedInto: string|null}>} packIndex by omnipresence id
 * @returns {boolean}
 */
export function isValidMergeRequest(entry, requesterName, packIndex) {
  if (!entry || !requesterName) return false;
  const { from, to } = entry;
  if (typeof from !== 'string' || typeof to !== 'string' || from === to) return false;
  const src = packIndex[from];
  const dst = packIndex[to];
  if (!src || !dst) return false;
  if (src.mergedInto || dst.mergedInto) return false;
  return src.ownerName === requesterName && dst.ownerName === requesterName;
}

/**
 * Whether a document-picker result is a real confirmation. DialogV2
 * substitutes the button's action name ('cancel') when a callback returns
 * nothing, so truthiness cannot be trusted: accept only an object whose three
 * id lists are arrays. Anything else (Cancel, closing the window, null) means
 * "dismissed, change nothing".
 * @param {*} result
 * @returns {boolean}
 */
export function isPickerResult(result) {
  return !!result && typeof result === 'object'
    && Array.isArray(result.actorIds)
    && Array.isArray(result.journalIds)
    && Array.isArray(result.folderIds);
}

/**
 * Split a folder's flags for creation from the shared pack. Other modules
 * react to a folder appearing with their flags already set (a campaign folder
 * makes Campaign Companion create its own Notes journal), so a folder is
 * created carrying only omnipresence's own scope; every other module's scope
 * is returned as `deferred` and applied once the member journals are in.
 * `deferred` is null when there is nothing to apply. Input not mutated.
 * @param {object} localizedFlags portable flags, links already localized
 * @param {object} omnipresenceScope the omnipresence flag scope to create with
 * @returns {{initial: object, deferred: object|null}}
 */
export function splitFolderFlagsForImport(localizedFlags, omnipresenceScope) {
  const others = structuredClone(localizedFlags ?? {});
  delete others.omnipresence;
  return {
    initial: { omnipresence: structuredClone(omnipresenceScope) },
    deferred: Object.keys(others).length ? others : null
  };
}

/**
 * Folders of one root's tree whose other-module flags are still deferred
 * (created without them, not yet applied). A local->pack push of the tree
 * while any exists would write those folders to the pack without the flags
 * (local wins on a marked pack folder) and every world would then lose them,
 * so the caller must not push while this is non-empty. Looks at both trees:
 * the id is the omnipresence folder id. Returns the ids in a stable order.
 * @param {Array<{id: string}>} packNodes
 * @param {Array<{id: string}>} localNodes
 * @param {Set<string>|undefined} pendingIds omnipresence ids with deferred flags
 * @returns {string[]}
 */
export function deferredFoldersInTree(packNodes, localNodes, pendingIds) {
  if (!pendingIds?.size) return [];
  const inTree = new Set([...(packNodes ?? []), ...(localNodes ?? [])].map(n => n.id));
  return [...pendingIds].filter(id => inTree.has(id)).sort((a, b) => a.localeCompare(b));
}

/**
 * Run `task` after every earlier task queued under `key`, so work on one
 * document (a push that checks for a shared copy and then creates it) never
 * overlaps itself. `chains` is the caller's key → tail-promise map. A failed
 * task rejects its own caller only; the queue carries on. The key is removed
 * once its chain drains.
 * @template T
 * @param {Map<string, Promise>} chains
 * @param {string} key
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
export function runChained(chains, key, task) {
  const prev = chains.get(key) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(task);
  chains.set(key, run);
  run.finally(() => { if (chains.get(key) === run) chains.delete(key); }).catch(() => {});
  return run;
}
