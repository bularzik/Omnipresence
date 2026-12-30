import { SyncRegistry } from './sync-registry.js';
import { JournalSync } from './journal-sync.js';
import { LinkRewriter } from './link-rewriter.js';
import { Bindings } from './bindings.js';
import { validateFolderRemoval, judgePendingRemoveClaim, pendingDeleteAllowed } from './security-logic.js';
import {
  collectFolderTree,
  diffFolderTree,
  findSyncedRootId,
  classifyMembership,
  resolveTombstoneAction,
  portableFolderFlags,
  mergeFolderFlags,
  splitFolderFlagsForImport,
  deferredFoldersInTree,
  withLocalStats,
  canonicalizeLinks,
  localizeLinks,
  forgetFolderSelection,
  upgradeFolderSelection,
  sharedFolderRows
} from './sync-logic.js';

const DEBOUNCE_MS = 2000;
const FOLDER_TYPE = 'JournalEntry';

/**
 * Folder-level journal sync. A marked JournalEntry folder (a "root") syncs
 * its whole subtree through the journals pack: the hierarchy lives there as
 * real compendium Folder documents (pack folder _id === the folder's
 * omnipresence id), and member journals are ordinary enrolled journals whose
 * `viaFolder` flag names their root. Pure decisions live in sync-logic.js;
 * this class is the Foundry glue.
 */
export class FolderSync {
  static _timers = new Map(); // root local id → timeout handle
  static _reconcileRun = null; // the running reconcileFolders pass, if any
  static _reconcileAgain = false; // a call arrived mid-pass: run once more

  static get PACK_ID() {
    return JournalSync.PACK_ID;
  }

  static _getPack() {
    return game.packs.get(this.PACK_ID);
  }

  /**
   * Shared validation for every path that drops a member's pack copy on the
   * strength of journal or User flags, which players can write (#2):
   * `journal` (when given) must be the document bound to the omni id; a copy
   * that is already gone is a silent no-op success (the caller's
   * `_removeFromPack` still writes the idempotent tombstone and registry
   * drop); otherwise the copy must sit in root `rootId`'s pack tree and a
   * non-GM actor must own the copy or the root. `docs` are the pack's
   * documents. See validateFolderRemoval.
   */
  static _mayRemove({ rootId, omniId, docs, journal = null, actingUser = null }) {
    const comp = docs.find(d => d.getFlag('omnipresence', 'id') === omniId) ?? null;
    const treeIds = new Set(this._packTreeNodes(rootId).map(n => n.id));
    return validateFolderRemoval({
      copyExists: !!comp,
      copyInTree: !!comp && treeIds.has(comp._source.folder),
      bound: journal ? Bindings.isBoundTo(journal) : true,
      copyOwnerName: comp?.getFlag('omnipresence', 'ownerName') ?? null,
      rootOwnerName: this._getPack()?.folders.get(rootId)?.getFlag('omnipresence', 'ownerName') ?? null,
      actingUserName: actingUser?.name ?? null,
      actingIsGM: !!actingUser?.isGM
    });
  }

  static get _FolderClass() {
    return CONFIG.Folder.documentClass;
  }

  // --- local tree queries ---------------------------------------------------

  /** Every JournalEntry folder in this world as a plain record (Folder#toObject). */
  static _folderRecords() {
    return game.folders.filter(f => f.type === FOLDER_TYPE).map(f => f.toObject());
  }

  static _folderRecordsById() {
    return new Map(this._folderRecords().map(r => [r._id, r]));
  }

  static _journalRecords() {
    return game.journal.map(j => ({ _id: j.id, folder: j.folder?.id ?? null }));
  }

  static _isStampedRoot(folder) {
    return folder.getFlag('omnipresence', 'root') === true && SyncRegistry.isEnrolled(folder);
  }

  /** A marked root (flag), or a folder a player has queued for marking. */
  static isRoot(folder) {
    if (!folder) return false;
    if (this._isStampedRoot(folder)) return true;
    return this._pendingRootIdFor(folder) !== null;
  }

  /** The root id of a pending player mark for this folder, or null. */
  static _pendingRootIdFor(folder) {
    for (const user of game.users) {
      for (const [rootId, entry] of Object.entries(SyncRegistry.getPendingRoots(user.id))) {
        if (entry?.action === 'mark' && entry.folderId === folder.id) return rootId;
      }
    }
    return null;
  }

  /** The user whose pending-roots entry names this rootId, or null (used when a root has no ownerName flag, e.g. it only exists as a queued player mark). */
  static _pendingOwnerFor(rootId) {
    for (const user of game.users) {
      if (rootId in SyncRegistry.getPendingRoots(user.id)) return user;
    }
    return null;
  }

  /** The stamped root Folder a folder belongs to (itself included), or null. */
  static rootFor(folder) {
    let node = folder;
    while (node) {
      if (this._isStampedRoot(node)) return node;
      node = node.folder ?? null;
    }
    return null;
  }

  /** Root omni id for a journal's current folder chain, or null. */
  static rootIdForJournal(journal) {
    return findSyncedRootId(journal.folder?.id ?? null, this._folderRecordsById());
  }

  static findRootById(rootId) {
    return game.folders.find(f =>
      f.type === FOLDER_TYPE &&
      f.getFlag('omnipresence', 'id') === rootId &&
      f.getFlag('omnipresence', 'root') === true
    ) ?? null;
  }

  /** A root above or below `folder` (never `folder` itself), or null. */
  static nestedRoot(folder) {
    for (const a of folder.ancestors) if (this.isRoot(a)) return a;
    for (const d of folder.getSubfolders(true)) if (this.isRoot(d)) return d;
    return null;
  }

  /** Member journals of a folder's subtree (documents). */
  static members(folder) {
    const { journalIds } = collectFolderTree(folder.id, this._folderRecords(), this._journalRecords());
    return journalIds.map(id => game.journal.get(id)).filter(Boolean);
  }

  /** Subfolders of a folder's subtree, parents before children, root excluded. */
  static subfolders(folder) {
    const { folders } = collectFolderTree(folder.id, this._folderRecords(), this._journalRecords());
    return folders.slice(1).map(r => game.folders.get(r._id)).filter(Boolean);
  }

  /** May the current user mark this folder? GM: always. Player: owns every member, and there is at least one. */
  static canManage(folder) {
    if (game.user.isGM) return true;
    const members = this.members(folder);
    return members.length > 0 && members.every(j => j.isOwner);
  }

  /** May the current user unmark this root? GM: always. Player: their own root or their own pending mark. */
  static canUnmark(folder) {
    if (game.user.isGM) return true;
    if (folder.getFlag('omnipresence', 'ownerName') === game.user.name && this._isStampedRoot(folder)) return true;
    const pendingId = this._pendingRootIdFor(folder);
    return pendingId !== null && pendingId in SyncRegistry.getPendingRoots(game.user.id);
  }

  // --- allow-list seeding ---------------------------------------------------

  /** Roots this user is eligible for locally: GM → every root; player → roots whose ownerName is theirs. */
  static _eligibleLocalRootIds(userId) {
    const user = game.users.get(userId);
    if (!user) return [];
    const ids = [];
    for (const f of game.folders) {
      if (f.type !== FOLDER_TYPE || !this._isStampedRoot(f)) continue;
      const owner = f.getFlag('omnipresence', 'ownerName') ?? null;
      if (user.isGM || owner === user.name) ids.push(f.getFlag('omnipresence', 'id'));
    }
    return ids.filter(Boolean);
  }

  /**
   * The folder allow-list is the only folder gate: a shared folder syncs into
   * a world only once it is listed there (marked here, "Sync here" in the
   * Journal sidebar, or ticked in Manage). No list means no folders.
   */
  static async _admitRoot(userId, rootId) {
    await SyncRegistry.addToSelection(userId, 'folder', rootId);
  }

  /**
   * One-time upgrade to explicit opt-in (0.9.0): a user with no saved list, or
   * with 0.8.0's folder mode, gets a list of the roots already in this world,
   * so nothing that syncs today stops. The GM upgrades every user (it can
   * write any User; players' roots are gated by their own lists), a player
   * only themselves.
   */
  static async upgradeFolderSelections() {
    const users = game.user.isGM ? game.users.contents : [game.user];
    for (const user of users) {
      const legacyMode = user.getFlag('omnipresence', 'prefs')?.folders ?? null;
      const next = upgradeFolderSelection(
        SyncRegistry.getSelection(user.id).folderIds, legacyMode, this._eligibleLocalRootIds(user.id)
      );
      if (!next) continue;
      await SyncRegistry.setSelection(user.id, { folderIds: next });
      if (legacyMode) await user.update({ 'flags.omnipresence.prefs.-=folders': null });
    }
  }

  /** "Shared from other worlds" rows for the current user (see sharedFolderRows). */
  static sharedRows() {
    const pack = this._getPack();
    if (!pack) return [];
    const packRoots = pack.folders.filter(f => !f._source.folder).map(f => ({
      id: f.id,
      name: f._source.name,
      ownerName: f.getFlag('omnipresence', 'ownerName') ?? null,
      deleted: f.getFlag('omnipresence', 'deleted') === true
    }));
    const localRootIds = game.folders
      .filter(f => f.type === FOLDER_TYPE && this._isStampedRoot(f))
      .map(f => f.getFlag('omnipresence', 'id'));
    return sharedFolderRows(
      packRoots,
      { isGM: game.user.isGM, userName: game.user.name },
      SyncRegistry.getSelection(game.user.id).folderIds,
      localRootIds
    );
  }

  static async _dropRoot(userId, rootId) {
    const { folderIds } = SyncRegistry.getSelection(userId);
    if (folderIds === null || !folderIds.includes(rootId)) return;
    await SyncRegistry.setSelection(userId, { folderIds: forgetFolderSelection(folderIds, rootId) });
  }

  static async _setRegistry(rootId, on) {
    return this._setRegistryMany([rootId], on);
  }

  /** Add or remove several ids from the world registry in one settings write. */
  static async _setRegistryMany(ids, on) {
    if (!game.user.isGM) return;
    const registry = SyncRegistry._getAll();
    for (const id of ids) {
      if (on) registry[id] = true;
      else delete registry[id];
    }
    await game.settings.set('omnipresence', SyncRegistry.SETTING, registry);
  }

  /** Forget rootId from the acting user's and (if different) the owning user's folder allow-lists. */
  static async _forgetRootSelection(rootId, ownerName) {
    await this._dropRoot(game.user.id, rootId);
    const owner = ownerName ? game.users.find(u => u.name === ownerName) : this._pendingOwnerFor(rootId);
    if (owner && owner.id !== game.user.id) await this._dropRoot(owner.id, rootId);
  }

  // --- mark / unmark --------------------------------------------------------

  /**
   * Mark a folder as a sync root. GM: stamp + push now. Player: enroll the
   * members (they own them) and queue the folder stamp for a GM, because
   * non-GM users cannot write Folder documents at all.
   * @returns {Promise<string|null>} the root id, or null when refused.
   */
  static async markFolder(folder) {
    if (this.isRoot(folder)) return null;
    const nested = this.nestedRoot(folder);
    if (nested) {
      ui.notifications.warn(game.i18n.format('OMNIPRESENCE.notifications.folderNested', { name: nested.name }));
      return null;
    }
    if (!this.canManage(folder)) return null;

    const rootId = foundry.utils.randomID(16);
    const ownerName = game.user.isGM ? null : game.user.name;

    if (game.user.isGM) {
      await this._stamp(folder, rootId, ownerName);
      await this._admitRoot(game.user.id, rootId);
      await this.pushFolder(folder);
      ui.notifications.info(game.i18n.format('OMNIPRESENCE.notifications.enrolled', { name: folder.name }));
    } else {
      for (const journal of this.members(folder)) {
        await SyncRegistry.enroll(journal, { viaFolder: rootId });
      }
      await this._admitRoot(game.user.id, rootId);
      await SyncRegistry.setPendingRoot(game.user.id, rootId, { folderId: folder.id, ownerName, action: 'mark' });
      ui.notifications.info(game.i18n.format('OMNIPRESENCE.notifications.enrolledQueued', { name: folder.name }));
    }
    return rootId;
  }

  /** GM only: write root/subfolder flags, enroll members with viaFolder, register the root. */
  static async _stamp(folder, rootId, ownerName) {
    await folder.update({
      'flags.omnipresence.id': rootId,
      'flags.omnipresence.enrolled': true,
      'flags.omnipresence.root': true,
      'flags.omnipresence.ownerName': ownerName,
      'flags.omnipresence.-=rootId': null
    }, { omnipresenceInternal: true });
    for (const sub of this.subfolders(folder)) {
      const updates = { 'flags.omnipresence.rootId': rootId };
      if (!sub.getFlag('omnipresence', 'id')) updates['flags.omnipresence.id'] = foundry.utils.randomID(16);
      await sub.update(updates, { omnipresenceInternal: true });
    }
    for (const journal of this.members(folder)) {
      await SyncRegistry.enroll(journal, { viaFolder: rootId });
    }
    await this._setRegistry(rootId, true);
  }

  /**
   * Stop syncing a root. GM: clear flags, unenroll members, drop the pack
   * tree. Player: unenroll their members, withdraw consent, and queue the
   * unmark for a GM (a pending mark of theirs simply cancels). Local folders
   * and journals stay where they are in every case.
   */
  static async unmarkFolder(folder) {
    const rootId = folder.getFlag('omnipresence', 'id') ?? this._pendingRootIdFor(folder);
    if (!rootId) return;
    const ownerName = folder.getFlag('omnipresence', 'ownerName') ?? null;

    if (game.user.isGM) {
      this._cancelTimer(folder.id);
      await this._unstamp(folder, rootId);
      await this._deletePackTree(rootId);
      await this._forgetRootSelection(rootId, ownerName);
      // The marking player's consent entry is stale too (mirror of unenroll's owner cleanup).
      // A folder with no ownerName flag may still be a queued player mark (players can't
      // write Folder documents), so fall back to whoever's pendingRoots names this rootId.
      const owner = ownerName ? game.users.find(u => u.name === ownerName) : this._pendingOwnerFor(rootId);
      if (owner && owner.id !== game.user.id) {
        await SyncRegistry.clearPendingRoot(owner.id, rootId);
      }
    } else {
      if (!this.canUnmark(folder)) return;
      const pending = SyncRegistry.getPendingRoots(game.user.id)[rootId];
      for (const journal of this.members(folder)) {
        if (journal.isOwner) await SyncRegistry.unenrollMember(journal);
      }
      await this._dropRoot(game.user.id, rootId);
      if (pending?.action === 'mark') {
        await SyncRegistry.clearPendingRoot(game.user.id, rootId);
      } else {
        await SyncRegistry.setPendingRoot(game.user.id, rootId, { folderId: folder.id, ownerName, action: 'unmark' });
      }
    }
    ui.notifications.info(game.i18n.format('OMNIPRESENCE.notifications.unenrolled', { name: folder.name }));
  }

  /** GM only: clear flags on root and subfolders, unenroll members, deregister. */
  static async _unstamp(folder, rootId) {
    for (const journal of this.members(folder)) {
      JournalSync.cancelFor(journal.id);
      await SyncRegistry.unenrollMember(journal);
    }
    for (const sub of this.subfolders(folder)) {
      await sub.update(
        { 'flags.omnipresence.-=id': null, 'flags.omnipresence.-=rootId': null },
        { omnipresenceInternal: true }
      );
    }
    await folder.update({
      'flags.omnipresence.-=id': null,
      'flags.omnipresence.-=enrolled': null,
      'flags.omnipresence.-=root': null,
      'flags.omnipresence.-=ownerName': null,
      'flags.omnipresence.-=syncedAt': null
    }, { omnipresenceInternal: true });
    await this._setRegistry(rootId, false);
  }

  /**
   * Unenroll every local journal enrolled through `rootId` (used when a
   * pending mark cannot be honoured). `user` limits it to journals that user
   * owns; `within` to journals inside that folder's subtree — both guard the
   * untrusted pending path from touching another root's members.
   */
  static async _unenrollMembersOf(rootId, { user = null, within = null } = {}) {
    for (const journal of game.journal.filter(j => j.getFlag('omnipresence', 'viaFolder') === rootId)) {
      if (user && !journal.testUserPermission(user, 'OWNER')) continue;
      if (within && journal.folder !== within && !journal.folder?.ancestors?.includes(within)) continue;
      JournalSync.cancelFor(journal.id);
      await SyncRegistry.unenrollMember(journal);
    }
  }

  /** The one GM client that drains pending records and imports pack roots (op-nbs). */
  static _isResponsibleGM() {
    return SyncRegistry.isPusher();
  }

  // --- pending records (player marks/unmarks; GM drains them) -------------

  static _materializing = null;

  /**
   * GM only. Honour every user's pending folder marks and unmarks. A folder
   * that vanished or became nested since the player queued it cannot be
   * marked: its members are unenrolled instead. Non-reentrant: a login run
   * and an updateUser-triggered run join the same promise.
   *
   * Pending records are untrusted input: a player can write their own User
   * flags from the console, and those flags drive GM-privileged pack writes.
   * Every entry is re-validated here against the queuing user before it is
   * honoured.
   */
  static async materializePending() {
    if (!this._isResponsibleGM()) return;
    const pack = this._getPack();
    if (!pack) return;
    if (this._materializing) return this._materializing;
    this._materializing = (async () => {
      for (const user of game.users) {
        const roots = SyncRegistry.getPendingRoots(user.id);
        for (const [rootId, entry] of Object.entries(roots)) {
          try {
            if (entry?.action === 'unmark') {
              const root = this.findRootById(rootId);
              if (root) {
                // A player may only unmark their own root.
                if (root.getFlag('omnipresence', 'ownerName') === user.name) {
                  await this.unmarkFolder(root);
                } else {
                  console.warn('Omnipresence | refusing pending folder unmark from', user.name, '— not the owner of', rootId);
                }
              } else {
                await this._unenrollMembersOf(rootId, { user });
              }
            } else {
              const folder = game.folders.get(entry?.folderId);
              // The rootId is the untrusted key of the player's pendingRoots map. A
              // key that collides with a live root (local or pack) would let the
              // stamp/push below reshape that root's pack tree — reject it and
              // release only the journals inside the queued folder.
              const collides = !!this.findRootById(rootId) || !!pack.folders.get(rootId);
              if (collides) {
                console.warn('Omnipresence | refusing pending folder mark from', user.name, '— root id already in use', rootId);
                if (folder) await this._unenrollMembersOf(rootId, { user, within: folder });
              } else if (folder && folder.type === FOLDER_TYPE && !this._isStampedRoot(folder) && !this.nestedRoot(folder)) {
                const members = this.members(folder);
                const ownsEveryMember = members.length > 0 && members.every(j => j.testUserPermission(user, 'OWNER'));
                if (ownsEveryMember) {
                  // Re-apply the mark rule against the queuing user (not the acting
                  // GM), and use their name — entry.ownerName is untrusted too.
                  await this._stamp(folder, rootId, user.name);
                  await this.pushFolder(folder);
                } else {
                  console.warn('Omnipresence | refusing pending folder mark from', user.name, '— not owner of every member');
                  await this._unenrollMembersOf(rootId, { user });
                }
              } else if (!folder || !this._isStampedRoot(folder)) {
                await this._unenrollMembersOf(rootId, { user });
              }
            }
            await SyncRegistry.clearPendingRoot(user.id, rootId);
          } catch (err) {
            console.error('Omnipresence | pending folder mark failed for', rootId, err);
          }
        }
        await this._materializeDeletes(user);
      }
      await this._materializeRemoves();
      await this._drainPackRemovals();
    })();
    try {
      await this._materializing;
    } finally {
      this._materializing = null;
    }
  }

  /**
   * Deletes a player made with no GM connected. Untrusted input: honour an
   * entry only if its pack copy exists, sits under the named root's pack
   * tree, its ownerName matches the queuing user, and the id's bound local
   * journal (if any) no longer exists — otherwise it is
   * invalid (not merely failed) and is dropped, never retried. Entries that
   * fail to materialize (e.g. a transient pack error) are kept for the next run.
   */
  static async _materializeDeletes(user) {
    const deletes = SyncRegistry.getPendingDeletes(user.id);
    if (!deletes.length) return;
    const docs = await this._getPack().getDocuments();
    const kept = [];
    for (const entry of deletes) {
      const { omniId, rootId } = entry;
      // The id's bound journal still exists here, so the deleted one was an
      // unbound carrier (e.g. a Duplicate made with no GM online), not the
      // origin: acting would delete the origin's copy and then the origin.
      const binding = Bindings.get(omniId);
      if (!pendingDeleteAllowed({ binding, boundDocExists: !!(binding && Bindings._lookup(binding.type, binding.id)) })) {
        console.warn('Omnipresence | refusing pending folder delete from', user.name, '— its sync id is bound to a document that still exists:', omniId);
        continue;
      }
      // A pending entry has no journal to bind-check, so unlike the hook
      // paths it still needs a live copy to act on (as before this change).
      const hasCopy = docs.some(d => d.getFlag('omnipresence', 'id') === omniId);
      if (!hasCopy || !this._mayRemove({ rootId, omniId, docs, actingUser: user })) {
        console.warn('Omnipresence | refusing pending folder delete from', user.name, '— invalid entry for', omniId);
        continue;
      }
      try {
        await this._removeFromPack(rootId, omniId, 'deleted', docs);
      } catch (err) {
        console.error('Omnipresence | pending folder delete failed for', omniId, err);
        kept.push(entry);
      }
    }
    if (kept.length) await SyncRegistry.setPendingDeletes(user.id, kept);
    else await SyncRegistry.clearPendingDeletes(user.id);
  }

  /** Move-outs a player made with no GM connected. */
  static async _materializeRemoves() {
    // Current shape: { rootId, userId } (the user who moved the journal out).
    // Legacy shape: a bare rootId string with no author; it cannot be attributed, so it is refused.
    const hasPending = j => {
      const v = j.getFlag('omnipresence', 'pendingRemove');
      return typeof v === 'string' || (!!v && typeof v === 'object' && typeof v.rootId === 'string');
    };
    const pending = game.journal.filter(hasPending);
    if (!pending.length) return;
    const docs = await this._getPack().getDocuments();
    for (const journal of pending) {
      try {
        const flag = journal.getFlag('omnipresence', 'pendingRemove');
        const rootId = typeof flag === 'string' ? flag : flag.rootId;
        const omniId = journal.getFlag('omnipresence', 'id');
        // The flag is player-writable, so its claimed user is checked, never trusted.
        const claimed = typeof flag === 'string' ? null : game.users.get(flag.userId) ?? null;
        const accepted = judgePendingRemoveClaim({
          flag, user: claimed, isOwner: !!claimed && journal.testUserPermission(claimed, 'OWNER')
        }) === 'accept';
        if (accepted && this._mayRemove({ rootId, omniId, docs, journal, actingUser: claimed })) {
          await this._removeFromPack(rootId, omniId, 'removed', docs);
        } else {
          console.warn('Omnipresence | refusing pending folder remove for', journal.name, '— invalid for', omniId);
        }
        await journal.update({ 'flags.omnipresence.-=pendingRemove': null }, { omnipresenceInternal: true });
      } catch (err) {
        console.error('Omnipresence | pending folder remove failed for', journal.name, err);
      }
    }
  }

  /**
   * GM retries of pack removals that failed in _leave. The queue is a GM-only
   * world setting, so (unlike a journal flag) it cannot be forged; entries are
   * still validated with the GM as the acting user, and kept on failure.
   */
  static async _drainPackRemovals() {
    const queue = game.settings.get('omnipresence', Bindings.PACK_REMOVALS) ?? [];
    if (!queue.length) return;
    const docs = await this._getPack().getDocuments();
    const kept = [];
    for (const entry of queue) {
      const { omniId, rootId } = entry ?? {};
      if (!omniId || !rootId) continue;
      try {
        if (this._mayRemove({ rootId, omniId, docs, actingUser: game.user })) {
          await this._removeFromPack(rootId, omniId, 'removed', docs);
        } else {
          console.warn('Omnipresence | dropping invalid queued pack removal for', omniId);
        }
      } catch (err) {
        console.error('Omnipresence | queued pack removal failed for', omniId, err);
        kept.push(entry);
      }
    }
    await game.settings.set('omnipresence', Bindings.PACK_REMOVALS, kept);
  }

  // --- login reconcile (target-world side) ----------------------------------

  /**
   * Called from runLoginReconcile before JournalSync.onLogin so folders exist
   * and members are imported before the per-journal loop syncs content.
   *
   * Serialized: a call while a pass is running does not start a second,
   * overlapping pass (both would import the same missing roots and members,
   * leaving duplicates); it asks for one more pass after the current one and
   * resolves when that pass is done, so every caller still sees its request
   * reconciled. Overlaps are routine: the login reconcile vs. a "Sync here"
   * click or a player's folder-list change.
   */
  static reconcileFolders() {
    if (this._reconcileRun) {
      this._reconcileAgain = true;
      return this._reconcileRun;
    }
    this._reconcileRun = (async () => {
      try {
        do {
          this._reconcileAgain = false;
          await this._reconcileFoldersOnce();
        } while (this._reconcileAgain);
      } finally {
        this._reconcileRun = null;
      }
    })();
    return this._reconcileRun;
  }

  static async _reconcileFoldersOnce() {
    const pack = this._getPack();
    if (!pack) return;

    // Other users' pending marks/unmarks/deletes are theirs, not this GM's:
    // drain them before this client's own journal-sync preference is consulted.
    await this.materializePending();

    if (!SyncRegistry.isJournalSyncEnabled(game.user.id)) return;
    // Imports and tree edits have one writer per world: the responsible GM.
    // A second connected GM would otherwise import the same roots twice.
    const writer = this._isResponsibleGM();

    const compDocs = await pack.getDocuments();
    const seenRootIds = new Set();

    for (const packRoot of pack.folders.filter(f => !f._source.folder)) {
      const rootId = packRoot.id;
      seenRootIds.add(rootId);
      try {
        // 1. Gate on the owning user's preference and folder allow-list.
        const ownerName = packRoot.getFlag('omnipresence', 'ownerName') ?? null;
        const gateUser = SyncRegistry.folderGateUser(ownerName);
        if (!gateUser) continue;
        if (!SyncRegistry.isJournalSyncEnabled(gateUser.id)) continue;
        if (!SyncRegistry.isDocSelected(gateUser.id, 'folder', rootId)) continue;

        let root = this.findRootById(rootId);

        // 4. The source deleted the root with its contents: mirror the delete.
        if (packRoot.getFlag('omnipresence', 'deleted') === true) {
          if (!writer) continue;
          if (root) await this._deleteLocalRoot(root, rootId);
          // Local root already gone but journals still claim membership (the
          // folder was removed locally before the delete arrived): detach them
          // so they stop being dangling members.
          else for (const j of game.journal.filter(j => j.getFlag('omnipresence', 'viaFolder') === rootId)) await this._detach(j);
          continue;
        }

        if (!writer) continue; // players cannot create or edit folders; one GM writes

        // 2. / 3. Import the tree, or make the local tree match the pack.
        // Other modules' flags on folders created here are held back until
        // the members are in (op-ckb), and applied even if that fails.
        const deferred = [];
        let existing = false;
        try {
          if (!root) root = await this._importTree(packRoot, rootId, ownerName, deferred);
          else {
            await this._applyTree(root, rootId, deferred);
            existing = true;
          }

          // 6. Members.
          await this._reconcileMembers(root, rootId, packRoot, compDocs);
        } finally {
          await this._applyDeferredFlags(deferred);
        }
        // Only now: until the deferred flags are on the local folders, a
        // local->pack write would rewrite those pack folders flagless. If
        // members failed this is skipped and the next reconcile does it.
        if (existing) await this._pushFlagsToUnmarkedPack(root, rootId);
      } catch (err) {
        console.error('Omnipresence | folder reconcile failed for', packRoot.name, err);
        ui.notifications.warn(game.i18n.format('OMNIPRESENCE.notifications.syncFailed', { name: packRoot.name }));
      }
    }

    // 5. Local roots with no pack folder: the source unsynced them → unmark
    // the mirror, keep the copies. A root that never synced (push failed, or
    // marked while the pack was unavailable) is pushed instead.
    if (!writer) return;
    for (const root of game.folders.filter(f => f.type === FOLDER_TYPE && this._isStampedRoot(f))) {
      const rootId = root.getFlag('omnipresence', 'id');
      if (seenRootIds.has(rootId)) continue;
      try {
        if (!root.getFlag('omnipresence', 'syncedAt')) {
          await this.pushFolder(root);
        } else {
          const ownerName = root.getFlag('omnipresence', 'ownerName') ?? null;
          await this._unstamp(root, rootId);
          await this._forgetRootSelection(rootId, ownerName);
        }
      } catch (err) {
        console.error('Omnipresence | folder reconcile failed for local root', root.name, err);
      }
    }
  }

  /** Create the root at the top level plus its subfolders, stamped, and register it. */
  static async _importTree(packRoot, rootId, ownerName, deferred = []) {
    const nodes = this._packTreeNodes(rootId); // parents first
    const omniToLocal = LinkRewriter.buildOmniToLocal();
    const localByOmni = new Map();
    for (const node of nodes) {
      const isRoot = node.id === rootId;
      const { initial: flags, deferred: otherFlags } = splitFolderFlagsForImport(
        this._localizeFolderFlags(node.flags, omniToLocal),
        isRoot
          ? { id: rootId, enrolled: true, root: true, ownerName, syncedAt: new Date().toISOString() }
          : { id: node.id, rootId }
      );
      const created = await this._FolderClass.create({
        name: node.name,
        type: FOLDER_TYPE,
        color: node.color,
        sorting: node.sorting,
        sort: node.sort,
        folder: isRoot ? null : (localByOmni.get(node.parentId) ?? localByOmni.get(rootId)),
        flags
      }, { omnipresenceInternal: true });
      localByOmni.set(node.id, created.id);
      if (otherFlags) this._deferFlags(deferred, node.id, created, otherFlags);
      await Bindings.bind(created);
    }
    await this._setRegistry(rootId, true);
    return game.folders.get(localByOmni.get(rootId));
  }

  /**
   * Apply the other modules' flags held back at folder creation, one update
   * per folder. A failure on one folder is logged and does not stop the rest.
   */
  static async _applyDeferredFlags(deferred) {
    let failed = false;
    for (const { id, folder, flags } of deferred) {
      try {
        if (game.folders.get(folder.id)) await folder.update({ flags }, { omnipresenceInternal: true });
        this._pendingFlagIds.delete(id);
      } catch (err) {
        // Stays pending: pushing this tree now would write the folder to the
        // pack without its flags. The next reconcile's pack->local update
        // (_applyTree) restores them and clears the mark.
        failed = true;
        console.error('Omnipresence | could not apply module flags to', folder.name, err);
      }
    }
    if (failed && !this._deferWarned) {
      this._deferWarned = true;
      ui.notifications.warn(game.i18n.localize('OMNIPRESENCE.notifications.flagsDeferred'));
    }
    this._runPostponedPushes();
  }

  // Omnipresence ids of folders created here whose other-module flags are not
  // applied yet. While one is in a root's tree, nothing pushes that tree to the
  // pack (see pushFolder). Set when deferred; cleared when the flags are applied,
  // or on a later reconcile when the pack's flags reach the folder (_applyTree)
  // or the folder is gone.
  static _pendingFlagIds = new Set();
  static _postponedPushes = new Set(); // local root ids whose push waits for the above
  static _deferWarned = false;

  static _deferFlags(deferred, id, folder, flags) {
    this._pendingFlagIds.add(id);
    deferred.push({ id, folder, flags });
  }

  /** Pending-deferred folder ids inside this root's tree (empty: safe to push). */
  static _blockingDeferred(root, rootId) {
    return deferredFoldersInTree(this._packTreeNodes(rootId), this._localTreeNodes(root), this._pendingFlagIds);
  }

  /** Re-run pushes that were held back, those whose tree is clear now re-push (the rest re-postpone). */
  static _runPostponedPushes() {
    for (const localId of [...this._postponedPushes]) {
      this._postponedPushes.delete(localId);
      const root = game.folders.get(localId);
      if (root) this.debouncedPushFolder(root);
    }
  }

  static _localFoldersByOmni() {
    const map = new Map();
    for (const f of game.folders) {
      if (f.type !== FOLDER_TYPE) continue;
      const id = f.getFlag('omnipresence', 'id');
      if (id) map.set(id, f);
    }
    return map;
  }

  /**
   * Pack → local tree apply. Pack wins for name/colour/sorting/sort and for
   * subfolder placement; the root's own placement is world-local. Local
   * subfolders gone from the pack are deleted; anything still inside them
   * is moved to the root first (members are reconciled right after, where
   * tombstones decide their fate), never deleted here.
   */
  static async _applyTree(root, rootId, deferred = []) {
    const { toCreate, toUpdate, toDelete } =
      diffFolderTree(this._packTreeNodes(rootId), this._localTreeNodes(root));
    // Folders left pending by an earlier failed apply: once this pass has put
    // the pack's flags on them (or they are gone) they are no longer pending.
    const priorPending = deferredFoldersInTree([], [...this._localTreeNodes(root), ...this._packTreeNodes(rootId)], this._pendingFlagIds);
    // One map, kept current as folders are created (parents come first).
    const local = this._localFoldersByOmni();
    const omniToLocal = LinkRewriter.buildOmniToLocal();
    for (const node of toCreate) {
      if (node.id === rootId) continue;
      const { initial, deferred: otherFlags } = splitFolderFlagsForImport(
        this._localizeFolderFlags(node.flags, omniToLocal), { id: node.id, rootId });
      const created = await this._FolderClass.create({
        name: node.name,
        type: FOLDER_TYPE,
        color: node.color,
        sorting: node.sorting,
        sort: node.sort,
        folder: (local.get(node.parentId) ?? root).id,
        flags: initial
      }, { omnipresenceInternal: true });
      if (created) {
        if (otherFlags) this._deferFlags(deferred, node.id, created, otherFlags);
        local.set(node.id, created);
        await Bindings.bind(created);
      }
    }
    for (const node of toUpdate) {
      const target = local.get(node.id);
      if (!target) continue;
      const data = { name: node.name, color: node.color, sorting: node.sorting, sort: node.sort };
      if (node.id !== rootId) data.folder = (local.get(node.parentId) ?? root).id;
      // node.flags is the resolved result (diffFolderTree): complete, so the
      // update is non-recursive and a scope removed at the source goes here too.
      data.flags = mergeFolderFlags(this._localizeFolderFlags(node.flags, omniToLocal), target._source.flags);
      // Keep this world's _stats: a non-recursive update would replace it.
      await target.update(withLocalStats(data, target.toObject()), { omnipresenceInternal: true, recursive: false });
    }
    for (const id of toDelete) {
      const target = local.get(id);
      if (!target || target.id === root.id) continue;
      for (const j of target.contents) await j.update({ folder: root.id }, { omnipresenceInternal: true });
      await target.delete({ omnipresenceInternal: true });
    }
    // Reached only if every write above succeeded. Folders created in this
    // pass were added to the pending set after priorPending was taken.
    for (const id of priorPending) this._pendingFlagIds.delete(id);
  }

  /**
   * Members of one root. Pack members: re-attach or place a local copy
   * (matched by omnipresence id), or import it. Local viaFolder journals
   * with no pack copy: tombstone decides — delete, detach, or push.
   */
  static async _reconcileMembers(root, rootId, packRoot, compDocs) {
    const packFolderIds = new Set(this._packTreeNodes(rootId).map(n => n.id));
    const localFolders = this._localFoldersByOmni();
    const localByOmni = new Map();
    for (const j of game.journal) {
      const id = j.getFlag('omnipresence', 'id');
      if (id) localByOmni.set(id, j);
    }

    const packMemberIds = new Set();
    for (const comp of compDocs) {
      if (!packFolderIds.has(comp._source.folder)) continue;
      const omniId = comp.getFlag('omnipresence', 'id');
      if (!omniId) continue;
      packMemberIds.add(omniId);
      const targetFolder = localFolders.get(comp._source.folder) ?? root;
      try {
        const local = localByOmni.get(omniId);
        if (local) {
          if (local.getFlag('omnipresence', 'viaFolder') !== rootId || local.getFlag('omnipresence', 'enrolled') !== true) {
            await SyncRegistry.enroll(local, { viaFolder: rootId });
          }
          if (local.folder?.id !== targetFolder.id) {
            await local.update({ folder: targetFolder.id }, { omnipresenceInternal: true });
          }
        } else {
          await this._importMember(comp, targetFolder, rootId);
        }
      } catch (err) {
        console.error('Omnipresence | folder member reconcile failed for', comp.name, err);
      }
    }

    const tombstones = packRoot.getFlag('omnipresence', 'tombstones');
    for (const journal of game.journal.filter(j => j.getFlag('omnipresence', 'viaFolder') === rootId)) {
      const omniId = journal.getFlag('omnipresence', 'id');
      if (!omniId || packMemberIds.has(omniId)) continue;
      try {
        // A re-entry recorded with no GM connected must be pushed even when a
        // stale `removed` tombstone still names this journal — the push path
        // below prunes the tombstone once it lands.
        const action = journal.getFlag('omnipresence', 'pendingEnter') === rootId
          ? 'push'
          : resolveTombstoneAction(tombstones, omniId);
        if (action === 'delete') await journal.delete({ omnipresenceInternal: true });
        else if (action === 'detach') await this._detach(journal);
        else await JournalSync.push(journal);
      } catch (err) {
        console.error('Omnipresence | folder member tombstone handling failed for', journal.name, err);
      }
    }
  }

  /**
   * Import one pack member. Ownership follows the spec's table: a member with
   * a player ownerName imports only where that player exists (skipped and
   * retried next login otherwise); a member with no player owner imports
   * GM-owned — the GM marking the folder is the consent.
   */
  static async _importMember(comp, targetFolder, rootId) {
    const memberOwnerName = comp.getFlag('omnipresence', 'ownerName') ?? null;
    let ownership = { default: 0 };
    if (memberOwnerName) {
      const owner = game.users.find(u => u.name === memberOwnerName);
      if (!owner) {
        console.warn('Omnipresence | no user named', memberOwnerName, '— skipping folder member', comp.name);
        return null;
      }
      ownership = { default: 0, [owner.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER };
    }
    const { journalData, pins } = JournalSync.prepareImportData(comp);
    journalData.folder = targetFolder.id;
    journalData.ownership = ownership;
    const created = await JournalEntry.create(journalData, { keepId: true, omnipresenceInternal: true });
    await SyncRegistry.enroll(created, { viaFolder: rootId });
    await Bindings.bind(created);
    if (pins !== undefined) await JournalSync._applyPins(created, pins);
    return created;
  }

  /** The source moved a member out: unenroll here and move it to the directory root, keeping the copy. */
  static async _detach(journal) {
    JournalSync.cancelFor(journal.id);
    await SyncRegistry.unenrollMember(journal);
    if (journal.folder) await journal.update({ folder: null }, { omnipresenceInternal: true });
  }

  /** The source deleted the root with its contents: delete the mirror. */
  static async _deleteLocalRoot(root, rootId) {
    this._cancelTimer(root.id);
    const ownerName = root.getFlag('omnipresence', 'ownerName') ?? null;
    const members = this.members(root);
    const memberIds = members.map(j => j.getFlag('omnipresence', 'id')).filter(Boolean);
    for (const j of members) {
      JournalSync.cancelFor(j.id);
      await j.delete({ omnipresenceInternal: true });
    }
    for (const sub of this.subfolders(root).reverse()) await sub.delete({ omnipresenceInternal: true });
    await root.delete({ omnipresenceInternal: true });
    await this._setRegistryMany([rootId, ...memberIds], false);
    await this._forgetRootSelection(rootId, ownerName);
  }

  /** Dashboard "force pull": pack wins for tree and every member's content. */
  static async pullFolder(root) {
    if (!game.user.isGM) return;
    const pack = this._getPack();
    if (!pack) return;
    const rootId = root.getFlag('omnipresence', 'id');
    const packRoot = pack.folders.get(rootId);
    if (!packRoot) return;
    const compDocs = await pack.getDocuments();
    const deferred = [];
    try {
      await this._applyTree(root, rootId, deferred);
      await this._reconcileMembers(root, rootId, packRoot, compDocs);
    } finally {
      await this._applyDeferredFlags(deferred);
    }
    for (const journal of this.members(root)) {
      const omniId = journal.getFlag('omnipresence', 'id');
      const comp = compDocs.find(d => d.getFlag('omnipresence', 'id') === omniId);
      // JournalSync.pull applies the pull rule per member (Bindings.mayPull):
      // an unbound member is skipped and listed, the rest are still pulled.
      if (comp) await JournalSync.pull(journal, comp);
    }
  }

  // --- membership hooks (source-world side) --------------------------------

  /**
   * Every client sees every hook. Membership writes are done by ONE client:
   * the connected GM when there is one (it can write any document and the
   * pack), otherwise the acting user's own client (its own journals and its
   * own User document only — a GM finishes the pack side later).
   */
  static _isResponsible(userId) {
    const gm = game.users.activeGM;
    return gm ? game.user.id === gm.id : game.user.id === userId;
  }

  static async handleMemberCreate(journal, options, userId) {
    if (options?.omnipresenceInternal || journal.pack) return;
    if (!this._isResponsible(userId) || !journal.isOwner) return;
    const rootId = this.rootIdForJournal(journal);
    if (!rootId) return;
    await this._enter(journal, rootId);
  }

  /** updateJournalEntry with a `folder` change: classify against viaFolder. */
  static async handleMemberMove(journal, changes, options, userId) {
    if (options?.omnipresenceInternal || journal.pack) return;
    if (!('folder' in changes)) return;
    if (!this._isResponsible(userId) || !journal.isOwner) return;
    const viaFolder = journal.getFlag('omnipresence', 'viaFolder') ?? null;
    const rootId = this.rootIdForJournal(journal);
    switch (classifyMembership({ viaFolder, rootId })) {
      case 'enter':
        await this._enter(journal, rootId);
        break;
      case 'leave':
        await this._leave(journal, viaFolder, userId);
        break;
      case 'switch':
        await this._leave(journal, viaFolder, userId);
        await this._enter(journal, rootId);
        break;
      // 'stay': moved between subfolders of the same root. The generic
      // updateJournalEntry hook already scheduled a push (the journal is
      // enrolled), which re-writes the pack `folder`.
      default:
        break;
    }
  }

  static async handleMemberDelete(journal, options, userId) {
    if (options?.omnipresenceInternal || journal.pack) return;
    const rootId = journal.getFlag('omnipresence', 'viaFolder');
    if (!rootId) return;
    if (!this._isResponsible(userId)) return;
    JournalSync.cancelFor(journal.id);
    const omniId = journal.getFlag('omnipresence', 'id');
    if (game.user.isGM) {
      // viaFolder and id are flags the deleting player could have forged (#2).
      const pack = this._getPack();
      if (!pack) return;
      const docs = await pack.getDocuments();
      const actingUser = game.users.get(userId) ?? null;
      if (!this._mayRemove({ rootId, omniId, docs, journal, actingUser })) {
        console.warn('Omnipresence | refusing folder member delete by', actingUser?.name, '— invalid for', omniId);
        return;
      }
      await this._removeFromPack(rootId, omniId, 'deleted', docs);
    } else {
      await SyncRegistry.addPendingDelete(game.user.id, { omniId, rootId });
    }
  }

  static async _enter(journal, rootId) {
    await SyncRegistry.enroll(journal, { viaFolder: rootId });
    if (SyncRegistry.isPusher()) {
      JournalSync.debouncedPush(journal);
    } else {
      // Not the active GM (none connected, or this is a second GM): record the re-entry so the GM's next login pushes
      // this journal even if a stale `removed` tombstone still names it
      // (it may have left and come back before the GM ever saw the leave).
      await journal.update({ 'flags.omnipresence.pendingEnter': rootId }, { omnipresenceInternal: true });
    }
  }

  /**
   * Leave: unenroll locally; the GM also drops the pack copy and tombstones
   * it as `removed` — only after the same validation as a delete (#2), since
   * viaFolder is a flag the mover could have forged. A player (no GM
   * connected) records `pendingRemove` so the GM's login can tell this from
   * a detached mirror copy elsewhere.
   */
  static async _leave(journal, rootId, userId = game.user.id) {
    JournalSync.cancelFor(journal.id);
    await SyncRegistry.unenrollMember(journal);
    if (game.user.isGM) {
      const omniId = journal.getFlag('omnipresence', 'id');
      let validated = false;
      try {
        const docs = await this._getPack().getDocuments();
        const actingUser = game.users.get(userId) ?? game.user;
        if (!this._mayRemove({ rootId, omniId, docs, journal, actingUser })) {
          console.warn('Omnipresence | refusing folder member remove for', journal.name, '— invalid for', omniId);
          return;
        }
        validated = true;
        await this._removeFromPack(rootId, omniId, 'removed', docs);
      } catch (err) {
        // A pack failure after validation must never leave a member unenrolled
        // locally with a live pack copy and no tombstone — other worlds would
        // push it back — so a validated removal is queued in a GM-only setting
        // for _drainPackRemovals to retry at the next GM login. A failure before
        // validation (e.g. the pack read threw) proves nothing about the
        // forged-flag attack, so it is logged and not queued.
        console.error('Omnipresence | folder member leave failed for', journal.name, err);
        if (!validated) {
          console.warn('Omnipresence | folder member leave not queued (failed before validation) for', omniId);
          return;
        }
        const queue = game.settings.get('omnipresence', Bindings.PACK_REMOVALS) ?? [];
        await game.settings.set('omnipresence', Bindings.PACK_REMOVALS, [...queue, { omniId, rootId }]);
      }
    } else {
      await journal.update({ 'flags.omnipresence.pendingRemove': { rootId, userId: game.user.id } }, { omnipresenceInternal: true });
    }
  }

  /** GM: delete a member's pack copy and record why on the root pack folder. Idempotent. */
  static async _removeFromPack(rootId, omniId, reason, docs = null) {
    const pack = this._getPack();
    if (!pack || !omniId) return;
    const all = docs ?? await pack.getDocuments();
    const comp = all.find(d => d.getFlag('omnipresence', 'id') === omniId);
    if (comp) {
      // "Delete All" fires this both from the member's own delete hook and
      // from the root's delete handler; the second delete finds a stale doc.
      try {
        await comp.delete({ omnipresenceInternal: true });
      } catch (err) {
        console.warn('Omnipresence | pack copy already removed for', omniId, err);
      }
    }
    // A deleted member's document is gone, so SyncRegistry.unenroll never ran
    // for it: drop its legacy world-registry entry here.
    if (reason === 'deleted') await this._setRegistry(omniId, false);
    const packRoot = pack.folders.get(rootId);
    if (!packRoot) return;
    await packRoot.update(
      { [`flags.omnipresence.tombstones.${omniId}`]: { reason, at: new Date().toISOString() } },
      { omnipresenceInternal: true }
    );
  }

  // --- pack tree ------------------------------------------------------------

  /**
   * A pack folder's `flags` node field is its portable module flags (canonical
   * ids). `flagsPartial` marks a folder written before module flags synced (no
   * `moduleFlags` marker): its flags are a merged, incomplete view - see
   * resolveFolderFlags.
   */
  static _nodeFromPackFolder(f) {
    const src = f._source;
    return {
      id: f.id,
      parentId: src.folder ?? null,
      name: src.name,
      color: src.color ?? null,
      sorting: src.sorting,
      sort: src.sort ?? 0,
      flags: portableFolderFlags(src.flags),
      flagsPartial: src.flags?.omnipresence?.moduleFlags !== true
    };
  }

  /** Portable folder flags in this world's ids. Links to docs not yet imported stay canonical until LinkRewriter.localizeAll. */
  static _localizeFolderFlags(flags, omniToLocal) {
    return localizeLinks({ flags: flags ?? {} }, omniToLocal).flags;
  }

  /** Pack folders under (and including) a pack root as TreeNodes, parents first. */
  static _packTreeNodes(rootId) {
    const pack = this._getPack();
    if (!pack) return [];
    const byParent = new Map();
    for (const f of pack.folders) {
      const parent = f._source.folder ?? null;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(f);
    }
    const nodes = [];
    const queue = [pack.folders.get(rootId)].filter(Boolean);
    while (queue.length) {
      const f = queue.shift();
      nodes.push(this._nodeFromPackFolder(f));
      for (const child of byParent.get(f.id) ?? []) queue.push(child);
    }
    return nodes;
  }

  /**
   * The local subtree as TreeNodes keyed by omnipresence id. Subfolders not
   * yet stamped are skipped (stamping happens in _stamp / handleFolderCreate).
   * The root's parentId is always null: where the root sits is world-local.
   */
  static _localTreeNodes(root) {
    const rootId = root.getFlag('omnipresence', 'id');
    const { folders } = collectFolderTree(root.id, this._folderRecords(), this._journalRecords());
    const omniByLocal = new Map();
    for (const r of folders) {
      const omni = r.flags?.omnipresence?.id;
      if (omni) omniByLocal.set(r._id, omni);
    }
    const localToOmni = LinkRewriter.buildLocalToOmni();
    return folders
      .filter(r => omniByLocal.has(r._id))
      .map(r => ({
        id: omniByLocal.get(r._id),
        parentId: r._id === root.id ? null : (omniByLocal.get(r.folder) ?? rootId),
        name: r.name,
        color: r.color ?? null,
        sorting: r.sorting,
        sort: r.sort ?? 0,
        flags: canonicalizeLinks({ flags: portableFolderFlags(r.flags) }, localToOmni).flags
      }));
  }

  /**
   * Pack folder data for a local node. `flags` is complete - the node's module
   * flags plus the pack folder's own omnipresence scope - so it is written with
   * a non-recursive update. New pack folders get the `moduleFlags` marker; an
   * existing one keeps whatever it had (a pre-marker folder stays partial).
   */
  static _packDataFromNode(node, packFlags) {
    const flags = mergeFolderFlags(node.flags ?? {}, packFlags ?? {});
    const marked = packFlags === undefined || packFlags.omnipresence?.moduleFlags === true;
    if (marked) flags.omnipresence = { ...flags.omnipresence, moduleFlags: true };
    return {
      _id: node.id,
      name: node.name,
      type: FOLDER_TYPE,
      folder: node.parentId,
      color: node.color,
      sorting: node.sorting,
      sort: node.sort,
      flags
    };
  }

  /** GM only: make the pack tree match the local subtree. */
  /** Stamp any subfolder that lost (or never got) its id/rootId so the tree diff sees it. */
  static async _restampSubfolders(root, rootId) {
    for (const sub of this.subfolders(root)) {
      const updates = {};
      if (!sub.getFlag('omnipresence', 'id')) updates['flags.omnipresence.id'] = foundry.utils.randomID(16);
      if (sub.getFlag('omnipresence', 'rootId') !== rootId) updates['flags.omnipresence.rootId'] = rootId;
      if (Object.keys(updates).length) await sub.update(updates, { omnipresenceInternal: true });
    }
  }

  static async _syncPackTree(root, rootId) {
    const pack = this._getPack();
    const ownerName = root.getFlag('omnipresence', 'ownerName') ?? null;
    await this._restampSubfolders(root, rootId);
    const { toCreate, toUpdate, toDelete } =
      diffFolderTree(this._localTreeNodes(root), this._packTreeNodes(rootId));
    const packOpts = { pack: this.PACK_ID, omnipresenceInternal: true };
    if (toCreate.length) {
      const datas = toCreate.map(node => {
        const data = this._packDataFromNode(node);
        if (node.id === rootId) data.flags.omnipresence = { ...data.flags.omnipresence, id: rootId, ownerName, tombstones: {} };
        return data;
      });
      await this._FolderClass.createDocuments(datas, { ...packOpts, keepId: true });
    }
    // Every update carries complete flags (see _packDataFromNode), so the
    // batch is non-recursive: a module scope removed locally is removed here.
    const updates = toUpdate.map(node => this._packDataFromNode(node, pack.folders.get(node.id)?._source.flags ?? {}));
    // ownerName is pushed whenever it differs from the pack root, not only
    // when another root field changed (op-4r8).
    const packRoot = pack.folders.get(rootId);
    if (packRoot && (packRoot.getFlag('omnipresence', 'ownerName') ?? null) !== ownerName) {
      let rootUpdate = updates.find(u => u._id === rootId);
      if (!rootUpdate) updates.push(rootUpdate = { _id: rootId, flags: structuredClone(packRoot._source.flags ?? {}) });
      rootUpdate.flags.omnipresence = { ...rootUpdate.flags.omnipresence, ownerName };
    }
    if (updates.length) await this._FolderClass.updateDocuments(updates, { ...packOpts, recursive: false });
    if (toDelete.length) await this._FolderClass.deleteDocuments(toDelete, packOpts);
  }

  /**
   * GM only. Pack folders written before module-flag sync (partial) only gain
   * this world's flags when it pushes, and a pre-upgrade root may never be
   * edited again - so offer them at reconcile. A no-op once the union holds.
   */
  static async _pushFlagsToUnmarkedPack(root, rootId) {
    if (this._blockingDeferred(root, rootId).length) return;
    if (!this._packTreeNodes(rootId).some(n => n.flagsPartial)) return;
    await this._syncPackTree(root, rootId);
  }

  /** GM only: delete a root's pack folders and every pack journal inside them. */
  static async _deletePackTree(rootId) {
    const pack = this._getPack();
    if (!pack) return;
    const nodes = this._packTreeNodes(rootId);
    if (!nodes.length) return;
    const ids = new Set(nodes.map(n => n.id));
    const packOpts = { pack: this.PACK_ID, omnipresenceInternal: true };
    const docIds = (await pack.getDocuments()).filter(d => ids.has(d._source.folder)).map(d => d.id);
    await this._deleteFromPack(JournalEntry, docIds, pack.index, packOpts);
    await this._deleteFromPack(this._FolderClass, [...nodes].reverse().map(n => n.id), pack.folders, packOpts);
  }

  /**
   * Delete pack documents that may already be going: on "Remove Folder" each
   * member's leave hook drops its own pack copy while this runs, and one
   * vanished id fails the whole batch. Fall back to one at a time, skipping
   * whatever is already gone.
   */
  static async _deleteFromPack(cls, ids, present, packOpts) {
    if (!ids.length) return;
    try {
      await cls.deleteDocuments(ids, packOpts);
    } catch {
      for (const id of ids) {
        if (!present.has(id)) continue;
        try {
          await cls.deleteDocuments([id], packOpts);
        } catch (e) {
          if (present.has(id)) throw e;
        }
      }
    }
  }

  /**
   * Push a root: pack folder tree first, then every member through the
   * ordinary journal push (which sets the pack `folder` for viaFolder
   * journals). Stamps `syncedAt` on the root after the first success so a
   * root whose push never landed is pushed again at login instead of being
   * mistaken for an unsynced mirror.
   */
  static async pushFolder(root) {
    if (!game.user.isGM) return;
    if (!this._getPack()) {
      console.warn('Omnipresence | journals pack not found:', this.PACK_ID);
      return;
    }
    // A stale debounce timer must become a no-op, never a push: if the root was deleted
    // since the timer was set, its local subtree is now empty and would diff as "delete everything".
    if (!game.folders.get(root.id)) return;
    const rootId = root.getFlag('omnipresence', 'id');
    if (!rootId || !this._isStampedRoot(root)) return;
    // A folder here is still missing flags held back at import: pushing would
    // rewrite its pack copy without them. Wait; _applyDeferredFlags re-runs this.
    const blocking = this._blockingDeferred(root, rootId);
    if (blocking.length) {
      this._postponedPushes.add(root.id);
      console.info('Omnipresence | push of', root.name, 'postponed: module flags still deferred on', blocking);
      return;
    }
    try {
      await this._syncPackTree(root, rootId);
      for (const journal of this.members(root)) await JournalSync.push(journal);
      await root.update({ 'flags.omnipresence.syncedAt': new Date().toISOString() }, { omnipresenceInternal: true });
    } catch (err) {
      console.error('Omnipresence | folder push failed for', root.name, err);
      ui.notifications.warn(game.i18n.format('OMNIPRESENCE.notifications.syncFailed', { name: root.name }));
    }
  }

  static debouncedPushFolder(root) {
    this._cancelTimer(root.id);
    const timer = setTimeout(() => {
      this._timers.delete(root.id);
      this.pushFolder(root);
    }, DEBOUNCE_MS);
    this._timers.set(root.id, timer);
  }

  static _cancelTimer(localId) {
    if (!this._timers.has(localId)) return;
    clearTimeout(this._timers.get(localId));
    this._timers.delete(localId);
  }

  /** Cancel (never flush) pending folder pushes — page unload, same rationale as JournalSync.cancelPending. */
  static cancelPending() {
    for (const timer of this._timers.values()) clearTimeout(timer);
    this._timers.clear();
  }

  // --- folder hooks (source-world side; folder writes are done by the responsible client: the connected GM, else the acting user) -

  static _preDelete = new Map(); // folder local id → capture from preDeleteFolder

  static async handleFolderCreate(folder, options, userId) {
    if (options?.omnipresenceInternal || folder.pack || folder.type !== FOLDER_TYPE) return;
    if (!this._isResponsible(userId)) return;
    const root = folder.folder ? this.rootFor(folder.folder) : null;
    if (!root) return;
    await folder.update({
      'flags.omnipresence.id': foundry.utils.randomID(16),
      'flags.omnipresence.rootId': root.getFlag('omnipresence', 'id')
    }, { omnipresenceInternal: true });
    this.debouncedPushFolder(root);
  }

  /**
   * Rename / recolour / reorder: push the owning root. Reparent: if the
   * subtree left its root, its members leave and its stamps are cleared;
   * if it entered a root (from outside, or straight from another root),
   * it is stamped and its members enter.
   */
  static async handleFolderUpdate(folder, changes, options, userId) {
    if (options?.omnipresenceInternal || folder.pack || folder.type !== FOLDER_TYPE) return;
    if (!this._isResponsible(userId)) return;

    if (this._isStampedRoot(folder)) {
      // Nested roots are refused at mark time; a drag can create the same
      // state, so the push is skipped (and nothing unmarked) until the user
      // drags this root back out.
      if ('folder' in changes) {
        const nested = this.nestedRoot(folder);
        if (nested) {
          ui.notifications.warn(game.i18n.format('OMNIPRESENCE.notifications.folderNested', { name: nested.name }));
          console.warn('Omnipresence | refusing to push nested root', folder.name, 'inside', nested.name);
          return;
        }
      }
      // A root's own placement is world-local; name/colour/sort still sync.
      this.debouncedPushFolder(folder);
      return;
    }

    const stampedRootId = folder.getFlag('omnipresence', 'rootId') ?? null;
    const currentRoot = folder.folder ? this.rootFor(folder.folder) : null;
    const currentRootId = currentRoot?.getFlag('omnipresence', 'id') ?? null;

    if ('folder' in changes && stampedRootId !== currentRootId) {
      if (stampedRootId) {
        await this._subtreeLeft(folder, stampedRootId, userId);
        const oldRoot = this.findRootById(stampedRootId);
        if (oldRoot) this.debouncedPushFolder(oldRoot);
      }
      if (currentRoot) await this._subtreeEntered(folder, currentRoot);
      return;
    }
    if (currentRoot) this.debouncedPushFolder(currentRoot);
  }

  /** A subtree was dragged out of its root: members leave, subfolder stamps clear. */
  static async _subtreeLeft(folder, rootId, userId = game.user.id) {
    const { folders, journalIds } = collectFolderTree(folder.id, this._folderRecords(), this._journalRecords());
    for (const id of journalIds) {
      const j = game.journal.get(id);
      if (j?.getFlag('omnipresence', 'viaFolder') === rootId) await this._leave(j, rootId, userId);
    }
    for (const r of folders) {
      await game.folders.get(r._id)?.update(
        { 'flags.omnipresence.-=id': null, 'flags.omnipresence.-=rootId': null },
        { omnipresenceInternal: true }
      );
    }
  }

  /** A subtree was dragged into a root: stamp every folder, members enter, push. */
  static async _subtreeEntered(folder, root) {
    const rootId = root.getFlag('omnipresence', 'id');
    const { folders, journalIds } = collectFolderTree(folder.id, this._folderRecords(), this._journalRecords());
    for (const r of folders) {
      const f = game.folders.get(r._id);
      if (!f) continue;
      const updates = { 'flags.omnipresence.rootId': rootId };
      if (!f.getFlag('omnipresence', 'id')) updates['flags.omnipresence.id'] = foundry.utils.randomID(16);
      await f.update(updates, { omnipresenceInternal: true });
    }
    for (const id of journalIds) {
      const j = game.journal.get(id);
      if (j && j.getFlag('omnipresence', 'viaFolder') !== rootId) await this._enter(j, rootId);
    }
    this.debouncedPushFolder(root);
  }

  /**
   * preDeleteFolder: remember what is about to vanish. By the time
   * deleteFolder fires, contents are already deleted or moved and the
   * subtree cannot be walked, so capture root, members, and the delete
   * options here.
   */
  static capturePreDelete(folder, options, _userId) {
    if (folder.pack || folder.type !== FOLDER_TYPE) return;
    const isRoot = this._isStampedRoot(folder);
    const root = isRoot ? folder : (folder.folder ? this.rootFor(folder.folder) : null);
    if (!root) return;
    const { journalIds } = collectFolderTree(folder.id, this._folderRecords(), this._journalRecords());
    this._preDelete.set(folder.id, {
      isRoot,
      rootId: root.getFlag('omnipresence', 'id'),
      rootLocalId: root.id,
      ownerName: root.getFlag('omnipresence', 'ownerName') ?? null,
      deleteContents: options?.deleteContents === true,
      members: journalIds
        .map(id => game.journal.get(id))
        .filter(Boolean)
        .map(j => {
          const omniId = j.getFlag('omnipresence', 'id');
          // Captured now, while the binding is live: each member's own delete
          // handler may drop it before this folder's handler runs.
          const binding = omniId ? Bindings.get(omniId) : null;
          return { id: j.id, omniId, bound: binding?.type === 'JournalEntry' && binding.id === j.id };
        })
    });
  }

  static async handleFolderDelete(folder, options, userId) {
    const captured = this._preDelete.get(folder.id);
    this._preDelete.delete(folder.id);
    if (options?.omnipresenceInternal || folder.pack) return;
    if (!captured || !this._isResponsible(userId)) return;
    const { isRoot, rootId, rootLocalId, ownerName, deleteContents, members } = captured;
    const pack = this._getPack();
    if (!pack) return;

    if (!isRoot) {
      // Subfolder gone. Its members fired their own delete/move hooks; the
      // tree push drops the pack folder.
      const root = game.folders.get(rootLocalId);
      if (root) this.debouncedPushFolder(root);
      return;
    }

    this._cancelTimer(rootLocalId);
    try {
      if (deleteContents) {
        // "Delete All": members' delete hooks already tombstoned them, but the
        // capture makes this independent of hook order (idempotent). Keep the
        // root pack folder, emptied and flagged, so mirrors delete themselves.
        const packOpts = { pack: this.PACK_ID, omnipresenceInternal: true };
        // Captured member flags are player-writable too (#2): only copies
        // bound to the member that carried the id, inside this root's tree, go.
        const omniIds = members
          .filter(m => m.omniId && m.bound)
          .map(m => m.omniId);
        const treeIds = new Set(this._packTreeNodes(rootId).map(n => n.id));
        const docs = await pack.getDocuments();
        const copyIds = docs
          .filter(d => omniIds.includes(d.getFlag('omnipresence', 'id')) && treeIds.has(d._source.folder))
          .map(d => d.id);
        try {
          if (copyIds.length) await JournalEntry.deleteDocuments(copyIds, packOpts);
        } catch (err) {
          // A member's own delete hook may have removed a copy first; fall
          // back to the idempotent per-document path.
          console.warn('Omnipresence | batched member delete fell back to per-document', err);
          for (const omniId of omniIds) await this._removeFromPack(rootId, omniId, 'deleted', docs);
        }
        const subIds = this._packTreeNodes(rootId).filter(n => n.id !== rootId).map(n => n.id).reverse();
        if (subIds.length) await this._FolderClass.deleteDocuments(subIds, packOpts);
        const at = new Date().toISOString();
        const rootUpdate = { 'flags.omnipresence.deleted': true };
        for (const omniId of omniIds) rootUpdate[`flags.omnipresence.tombstones.${omniId}`] = { reason: 'deleted', at };
        await pack.folders.get(rootId)?.update(rootUpdate, { omnipresenceInternal: true });
        await this._setRegistryMany(omniIds, false);
      } else {
        // "Remove Folder": contents moved up = unmark. Members that already
        // fired `leave` are unenrolled; make sure the rest are too, then drop
        // the pack tree so mirrors detach (keep copies) at their next login.
        for (const { id } of members) {
          const j = game.journal.get(id);
          if (j && SyncRegistry.isEnrolled(j)) {
            JournalSync.cancelFor(j.id);
            await SyncRegistry.unenrollMember(j);
          }
        }
        await this._deletePackTree(rootId);
      }
    } catch (err) {
      console.error('Omnipresence | folder delete mirroring failed for', rootId, err);
    } finally {
      await this._setRegistry(rootId, false);
      await this._forgetRootSelection(rootId, ownerName);
    }
  }
}
