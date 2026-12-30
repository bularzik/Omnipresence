# Changelog

All notable changes to Omnipresence are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> Git tags (`v*`) are the source of truth for released versions — the committed
> `module.json` `version` intentionally lags and is patched at release time by
> the CI workflow.

## [Unreleased]

### Changed
- **Entering 0 on a level row now means the same under both level rules.**
  Applying a level row with 0 when it suggested levels keeps them for later (the
  row is offered again at the next crossing), where the default "Match the
  converted level" rule used to count them as taken; **Dismiss** discards them
  under both rules. A row that suggested 0 (it exists only because the other
  character gained a level) still counts the levels when applied.
- **The linked-character id guard now also applies on Foundry 13 and unsupported
  systems.** A sync id that a linked-character record references can no longer
  be auto-bound by a document in a world where linked characters are
  unavailable, as long as the shared links pack is present. Nothing else about
  the feature changes there (no menus, screens or settings).

### Fixed
- **Per level gained: a leftover carry is cleared when the other character is at
  its maximum level.** It could otherwise sit on the record unoffered for good.
- **A failed "Create linked character" now remembers your picks.** When creating
  the character failed before the link was saved, the class, subclass, ancestry
  and community you chose are kept on the pending character, so the create
  screen starts on them again (including the subclass) when you retry.
- **The pending-characters button no longer flickers away** while the linked
  characters list refreshes.
- **The crossing screen no longer keeps an old suggested value as if you had
  typed it.** After Dismiss re-draws the rows, a row you had not edited shows its
  new suggestion; only values, ticks and "create as" choices you changed stay.
- **A failed link-index read no longer leaves every shared id to a manual
  "Keep this one".** When a world upgraded from before 0.10.0 could not read the
  linked-characters pack at its first login, nothing was bound. The read is now
  retried a few times, and if it still fails the first build stays strict (no
  id is bound, the binding rules are in force) while the characters it would
  have bound are remembered; they are bound once the index loads, but only if
  each is still the only document carrying its id.
- **Creating a linked character no longer deletes it when the link's state is
  unknown.** If saving the link failed and the record could not be read back
  either, the new character is kept (the write may have landed) and the GM is
  told to reopen the pending list, instead of the character being deleted.
- **Sync bindings no longer pile up for documents that are gone.** Deleting a
  synced actor, journal or folder now removes its binding (the record that says
  which document may write a sync id's shared copy), and the active GM's login
  clears the bindings of documents deleted earlier, in one write. Unenrolling
  keeps its binding, and so do ids a linked-character record references and ids
  another document still carries.

## [0.11.0] - 2026-12-29

### Added
- **Linked characters across systems (dnd5e and Daggerheart, Foundry 14+).** A GM
  can link a character to an analogue in another game system in a different
  world, then bring changes across at deliberate, reviewed crossings: levels
  (as owed level-ups), new spells, cards and features (as notes), and items and
  currency, in either direction. Only ticked rows are applied; momentary state
  (hit points, spell slots, hit dice, stress, hope, armor slots, conditions)
  never crosses and nothing is ever removed from progression. Adds a hidden
  "Omnipresence — Linked Characters" pack (restart the server once after
  updating), a "Swap for a real item" action on stand-in items, an unlink
  action and a sheet badge. Currency crossing into a dnd5e character keeps the
  purse's coins: a gain is added to gp, and a loss is taken from gp first.
- **Setting: how many levels a crossing suggests (linked characters).** A GM
  setting, "Linked characters: level suggestion", chooses between *Match the
  converted level* (the default, as before) and *Per level gained* (each
  Daggerheart level is worth 2 dnd5e levels, 2 dnd5e levels are worth 1
  Daggerheart level, rounded down, and a leftover dnd5e level carries over to
  the next crossing). The number on each row can still be changed.

### Fixed
- **Overlapping pushes of a new character could create two shared copies.**
  Pushes of one character now run one after another, as journal pushes already
  did (reproduced on Foundry 14: three simultaneous pushes of a never-pushed
  actor created three copies).
- **Importing a Campaign Companion campaign no longer adds an extra Notes
  journal.** A synced folder is now created without other modules' flags, its
  journals are imported, and only then are those flags applied, so a module
  that reacts to a flagged folder appearing (such as Campaign Companion
  creating its own Notes journal) finds the journal already there. Existing
  duplicates are not merged; see the README for how to clean them up.
- **Cancel in the document picker no longer counts as accepting.** Clicking
  Cancel (or closing the window) at first sync used to mark you as set up with
  nothing chosen, so you were never asked again; in Manage synced documents it
  was treated as Save. Both now change nothing.

## [0.10.2] - 2026-11-29

### Fixed
- **"Install Script Macros?" with many macros.** The list of macros now
  scrolls inside the dialog, so the OK button stays on screen and clickable
  however many macros are waiting.

### Changed
- Each macro's code in the "Install Script Macros?" dialog is now collapsed
  behind a **Show code** toggle, so the list stays short; open it to read the
  code before you install.

## [0.10.1] - 2026-11-27

### Added
- **Never install a script macro in this world.** The "Install Script Macros?"
  dialog now has a choice per macro: **Install**, **Skip for now** (asked again
  at your next login, as before), or **Never install in this world**. A macro
  you never install is not offered again in that world, and its hotbar slot
  stays empty there. It is offered again if its code changes. Nothing changes in
  the world it came from.
- **Reset Macro Decisions** (GM-only, in Omnipresence's module settings): forgets
  your script-macro approvals and this world's "never install" choices, so every
  synced script macro is offered again at your next login. Installed macros
  stay installed.

### Changed
- The "Install Script Macros?" dialog has a fixed width (520px). Long code wraps
  inside its own box instead of stretching the window. A single **OK** applies
  every choice, and closing the dialog skips them all for now.

## [0.10.0] - 2026-11-05

### Added
- **"Link to synced character…"** in the Actors Directory right-click menu.
  Connects an actor to a character already in the shared compendium, such as a
  character re-imported from D&D Beyond after it failed to sync. Pick the
  character (a same-name match is pre-selected), then choose which version
  wins: **Keep this** overwrites the shared copy, **Use this** takes the shared
  copy but keeps other modules' data, such as the D&D Beyond Importer link.
  Linking an actor that was already synced under its own id merges the two:
  the extra shared copy is retired and other worlds switch over at login.
  A GM can link any player's character, for example a player's D&D Beyond
  re-import; the actor then belongs to that player in this world.
- **No duplicate imports.** A character isn't imported into a world that
  already has an unsynced character with the same name and owner; you're
  pointed to "Link to synced character…" instead.

### Security
- **Synced content is hidden from players.** The Omnipresence packs no longer
  show in players' Compendium sidebar, and a GM login hides them again if a
  world opened them. Reads through the browser console are out of scope; see
  "What Omnipresence protects" in the README.
- **A player can no longer overwrite or delete another document's shared
  copy** by copying its sync id onto something they own. Each world records
  which document owns each shared copy; pushes, folder deletes and folder
  move-outs from any other document are refused and logged, and links
  resolve only to the owning document.
- **A player can no longer publish a GM-only macro** by putting it on their
  hotbar: only macros the hotbar's user owns sync.
- **GMs approve script macros** that are new to a world or were changed in
  another world before they install.
- Same-named users in two worlds no longer delete each other's shared macros:
  a world only removes macro copies it pushed itself.
- **Sync pulls only into the bound document.** Once a world has recorded its
  bindings, a document that is not bound to its sync id never pulls from (or,
  at login, pushes over) an existing shared copy, even if no other document
  here is bound to that id. This applies to every pull: login sync, the
  dashboard's Force Pull for actors, journals and folders, and the login
  map-pin refresh. It closes a cross-world race where a copy created by a
  forged id overwrote the real owner's document. Refused pulls and pushes are
  logged and, by the active GM, listed under "Duplicate sync ids" with the
  shared copy. Removing documents from sync never binds such a row; a GM
  settles it with "Keep this one", and it goes away once none of its
  documents is in sync.
- A "Duplicate sync ids" row whose id already has a shared copy keeps its
  "shared copy" mark: a push refused for that reason records it, and a later
  refusal of the same id no longer drops it. Without the mark, removing all
  but one carrier from sync could bind the survivor to another world's copy.
- Legacy bare-string `pendingRemove` flags on journals are dropped: they carry
  no author, so they cannot be told from a forgery.
- Release note: GM-only macro copies that leaked into the shared macros pack
  before this upgrade stay there until a GM removes them (the pack is hidden
  from players; the fix prevents new leaks only).
- A script macro approved by a GM is now approved by the command that was
  shown in the dialog, not whatever the shared copy holds when Install is clicked.
- Characters and journals a player imports or links from their own client
  are recorded as theirs by the connected GM (or at the GM's next login) so
  they sync, but only when the shared copy belongs to that player, the
  player owns the document and picked it for this world, and nothing else
  here holds its sync id.

### Changed
- On upgrade, documents that already share a sync id (for example a synced
  character duplicated earlier) are listed in the dashboard under "Duplicate
  sync ids". Sets whose id has a shared copy are never bound automatically,
  even with one enrolled document: every signal that could tell the original
  apart (the owner recorded on the shared copy, ownership, Foundry's
  "duplicated from" record) can be forged. A set with no shared copy binds
  its single enrolled document, as any new id would. When rows remain, the GM
  gets one notification: "N sync ids are shared by more than one document —
  open the Omnipresence dashboard to keep one of each." Known limitation: a
  document stamped before the upgrade with another world's id, and the only
  carrier of it in its world, is bound like any unique id; it cannot be told
  apart from an honest cross-world document.
- "Duplicate sync ids" rows have a GM-only **Keep this one** action per
  document: it binds that document and takes the others carrying the id out
  of sync. Each document shows hints to help the choice (owner, enrolled,
  last synced, "duplicated from"); they never act on their own. A row with
  the existing shared copy asks for confirmation first,
  showing the document's owner here and the owner recorded on the copy: the
  kept document will sync with a copy written elsewhere, and may overwrite it
  or be overwritten by it. Removing the extra documents from sync still
  settles a row with no shared copy (at once for the GM dashboard's Remove
  from Sync, otherwise at the next GM login).
- Duplicating a synced Actor or Journal (Foundry's Duplicate, or a hand
  import) no longer creates a second document with the same sync id: the
  active GM clears the id and enrollment from the new copy while connected;
  copies made otherwise are cleared at the next GM login, and the GM is told
  which. Enroll it to share it as its own document. A binding whose document
  no longer carries its id, while others do, is listed for "Keep this one".
- A document's `_stats` (creation time, "duplicated from") is now
  world-local: it is no longer copied into the shared copy on push or into
  another world's document on pull.
- Only the active GM pushes edits automatically when several GMs are
  connected; Force Push and enrolling still work for any GM.
- A macro the GM shares with everyone, without giving a player ownership, no
  longer syncs from that player's hotbar.

### Fixed
- **Characters picked in the first-sync dialog now arrive right away.** On a
  player's first login to a world, the characters and journals they picked
  were only imported the next time a GM reloaded the world, even with a GM
  connected. Now a player with the "Create New Actors" permission imports
  them from their own client, and otherwise the connected GM does within a
  few seconds (shared journal folders always go through the GM). The same
  applies to documents added later in **Manage synced documents**.
- **Shared journal folders no longer import twice.** If a folder sync started
  while another was still running (for example, clicking **Sync here** just
  after logging in), both could import the same folder, leaving duplicate
  folders and journals. Folder syncs now run one at a time. Marking a folder
  for sync while the login sync was still running could likewise put two
  copies of a journal in the shared compendium; pushes of the same journal now
  run one at a time.
- A player who duplicated their own journal inside their synced folder with
  no GM online, then deleted the copy, no longer deletes the original and its
  shared copy at the next GM login: a queued folder-member delete is refused
  while the id's bound journal still exists.
- Failed background pushes and change markers are logged instead of surfacing
  as unhandled promise rejections.

## [0.9.0] - 2026-10-02

### Changed
- **Every shared folder is now opted into each world explicitly.** A journal
  folder you share syncs into another world only once you choose it there.
  0.8.0's "Every folder" / "Only folders I choose" setting and its login
  prompt are gone.
- Folders already synced into a world keep syncing: the first login after
  upgrading adds them to each user's list (the GM does this for every user).
- The first-sync dialog no longer ticks any folder.

### Added
- **"Shared from other worlds" in the Journal sidebar.** When a folder you
  shared elsewhere isn't in this world yet, it is listed at the top of the
  Journal sidebar with a **Sync here** button. For a GM it imports straight
  away; a player's choice shows "Waiting for a GM" until the next GM login.
  The list appears only while there is something to sync. Folders can also
  still be ticked under Manage synced documents.

## [0.8.0] - 2026-09-27

### Added
- **Folders from other worlds is now a choice each user makes.** "Every
  folder" brings in every journal folder you share from another world,
  including ones shared later; "Only folders I choose" syncs just the folders
  you tick under Manage synced documents. New users choose in the first-sync
  dialog. Users set up before this release are asked once at their next
  login (closing the dialog asks again next time, and nothing changes until
  they answer). The choice can be changed any time under "Folders from other
  worlds" in User Configuration; switching to "Every folder" syncs the newly
  admitted folders straight away. In "Every folder" mode, Manage synced
  documents shows the folders checked and locked.

### Fixed
- **A folder shared again after a delete syncs again.** Marking, unsyncing or
  deleting a synced folder (and first-sync setup) quietly replaced "every
  folder" with a fixed list of that world's folders at the time, so folders
  shared later — including a folder shared again after a delete, which gets a
  new id — were never imported. A world in that state is fixed by choosing
  "Every folder" at the login prompt.
- **"Remove Folder" on a synced folder clears it from the pack.** The member
  journals dropped their own pack copies while the folder's pack tree was
  being deleted, which failed the whole delete and left the folder behind in
  the pack for other worlds.
- **The document picker fits the screen.** Its sections stacked with no
  overall height limit, so on a world with many documents the folder list and
  the Save button could sit below the bottom of the window. The dialog body
  now scrolls.

## [0.7.1] - 2026-09-26

### Fixed
- **Synced folders keep other modules' folder flags across worlds.** Folder
  sync carried only a folder's name, colour and sort order, so anything a
  module stored on the folder itself was lost in every other world — a
  MEJ Campaign Companion campaign arrived as a plain folder (its pages came
  across, but it was no longer a campaign). Folder flags from every module now
  sync with the folder, including flag-only edits. A campaign's default
  timeline is translated to the other world's copy; its contributor list names
  world-local users, so it stays in its own world.
- Folders synced before this release are upgraded without losing anything:
  until the first sync writes them fresh, flags from each world are merged
  (never removed), so whichever world syncs first cannot erase another's. On
  such a folder, removing a module's flags does not propagate to other worlds.

## [0.7.0] - 2026-09-13

### Added
- **Foundry VTT v14 support.** Verified against Foundry 14.367 (dnd5e 5.3.3) with
  the full end-to-end suite; v13 remains the minimum. Directory context-menu
  entries now carry both the v13 and v14 field names, so they render without
  deprecation warnings on either version.
- **GM-owned documents auto-import for the GM.** An enrolled actor or journal
  with no player owner now appears in other worlds for the GM once the GM
  checks it in *Manage synced documents*, the same way player documents do
  for their owner. Previously such documents never crossed worlds.
- The synced-documents picker has a Cancel button.
- **Journal folder sync.** Right-click a folder in the Journal directory and
  choose "Sync Folder with Omnipresence" to sync everything inside it across
  worlds, subfolders included. The folder tree mirrors exactly; journals added
  to or created in the folder join the sync, journals moved out leave it (other
  worlds keep a detached copy), and journals deleted in one world are deleted
  in the others. Players can mark folders whose journals they own; a GM
  completes the mark at their next login (or immediately, if connected).
  The consent picker and Manage Synced Documents gain a "Journal Folders"
  section, and the sync dashboard a folders table.

### Changed
- **Consent follows the owner, not Foundry's `isOwner`.** A document's owner
  (its `ownerName`, or the GM when there is none) is the user whose sync
  preference and per-world selection gate it at login, in the picker, and on
  enrollment. A GM enrolling a player's document now writes the *player's*
  selection, and a GM's *Manage synced documents* dialog lists only the GM's
  own documents instead of every player's character. The GM's selection no
  longer accumulates an entry for every auto-imported document.
- Unmarking a synced folder returns journals that were individually enrolled
  before the folder took them over to individual enrollment, instead of
  dropping them from sync.
- With two GMs connected, one client (Foundry's active GM) drains queued
  player folder actions and imports pack folders; pending player actions are
  drained even when that GM's own journal sync is off.
- Folder tree pushes and deletes are batched (one create/update/delete call per
  step) and a folder root's owner name is pushed whenever it differs from the
  pack, not only alongside another root change.
- *Manage synced documents* confirms a removals-only save.

### Fixed
- Deleting an individually enrolled actor or journal keeps the documented
  re-import contract on purpose: the delete hooks no longer attempt an
  unenroll that only ever failed silently.
- A hotbar slot whose macro was deleted locally no longer deletes the shared
  pack copy at the next GM login; the login pull restores the macro and
  re-points the slot. Only an explicitly cleared slot removes a pack copy.
- Folder sync: a queued player delete of a co-owned member is honoured when
  the player owns the folder; a queued mark whose root id collides with an
  existing root is rejected; queued unmarks and failed marks release only the
  queuing player's own journals; deleted members are dropped from the legacy
  world registry; a `viaFolder` journal whose folder was deleted locally
  before the source's delete arrived is detached instead of left dangling;
  subfolders that lost their stamp are re-stamped before every push; a failed
  root reconcile now raises the sync-failed notification.
- Macro pull clears empty hotbar slots instead of carrying them. Foundry (v14
  verified) accepts a `null` slot on write but then fails to load that User
  document, which removes the user from the join screen.

## [0.6.0] - 2026-07-21

### Added
- **Manage synced documents.** User Configuration now has a "Manage synced
  documents…" button that reopens the sync picker, so you can add or remove
  individual characters and journals from this world's sync list at any time —
  not just at first login. Documents you add start syncing right away for
  GMs; a player's newly added document is imported at the next GM login.

### Changed
- The sync picker now has a name filter, All/None buttons, and a scrolling
  list, so it stays usable with hundreds of characters or journals.

### Fixed
- Unenrolling an actor or journal now also removes it from your per-world sync
  list. Previously the document was re-imported as a duplicate copy at the next
  GM login.

## [0.5.2] - 2026-07-20

### Fixed
- Syncing an actor or journal no longer fails with `The _id [...] already exists
  within the parent collection` when syncing items, active effects, effects
  nested on items, or journal pages. A failed sync left the document marked
  dirty and never stamped its sync time, so the error repeated on every later
  edit.

### Changed
- Module managers now show a released-versions-only changelog: the shipped
  `CHANGELOG.md` (bundled and as a release asset) has its `[Unreleased]`
  section stripped at release time, and the `changelog` manifest URL points at
  the release asset, so tools like Big Bad Module Manager's Changelog Report no
  longer display an empty `Unreleased` heading.

## [0.5.1] - 2026-07-17

### Fixed
- The release package now includes `CHANGELOG.md`, so module managers that read
  a module's bundled changelog (e.g. Big Bad Module Manager's Changelog Report)
  can display Omnipresence's changelog. Added a `changelog` URL to the manifest
  for tools that read it from `module.json`.

## [0.5.0] - 2026-07-17

### Added
- First-sync consent prompt: the first time you log into a world that hasn't
  synced before, Omnipresence asks which of your characters and journals (by
  name) and whether your macros should sync into that world, instead of
  importing silently. Choices are per-world and durable; existing worlds are
  detected and continue syncing unchanged.

## [0.4.1] - 2026-07-16

### Fixed
- Journal pulls no longer carry spurious page updates caused by server-managed
  `_stats` differences between worlds.
- One bad compendium copy can no longer abort login sync: auto-import isolates
  per-document failures (actors and journals), and a malformed map-pin payload
  is tolerated instead of throwing.
- Quoted UUID strings in macro commands (e.g. `fromUuid('JournalEntry.…')`)
  now participate in cross-world link rewriting.

## [0.4.0] - 2026-07-16

### Added
- **Map-pin sync.** An enrolled journal's map pins (scene notes) now travel
  with it: captured on push, and mirrored — created, moved, deleted — onto
  same-named scenes in other worlds at GM login. Scenes themselves stay
  world-local; worlds without a matching scene skip the pins and heal at a
  later login once the scene exists.

### Fixed
- Hotbar macros now participate in cross-world link rewriting: document links
  inside a macro's command are canonicalized on push and localized on pull,
  like actors and journals.
- Deletions now propagate across worlds: push/pull write complete snapshots
  with subtree replacement instead of recursive merge, so a flag entry or
  module-data key removed in one world (e.g. a deleted Monk's Enhanced
  Journal relationship) no longer resurrects in others.
- Pending debounced pushes are cancelled when the page unloads (world switch,
  tab close), so no partial compendium write can fire into the shutdown
  window. The unsent edit is dirty-marked and syncs at the next login.

## [0.3.0] - 2026-07-15

### Added
- **Journal synchronization (Increment 1).** Enrolled `JournalEntry` documents
  now sync across worlds, mirroring actor sync: owner-aware enrollment and
  auto-import to the matching player, a single system-agnostic compendium pack
  (`omnipresence-journals`), and reconciliation of embedded `JournalEntryPage`
  documents by stable `_id`.
- Journal enroll/unenroll entries in the Journal directory context menu.
- A **Sync Journals** toggle in the User Configuration dialog (per-user opt-in,
  alongside the existing PC and Hotbar toggles).
- A **Journals** table in the GM dashboard with Force Push / Force Pull / Remove,
  and journal conflicts surfaced in the login conflicts-only view.
- Lossless "subclass" fidelity: custom page subtypes (e.g. Campaign Record's
  `campaign-record.npc`) and module flags (e.g. Monk's Enhanced Journal) travel
  verbatim, and a single per-login notification lists any modules a world is
  missing for full fidelity (plus world-local media paths).
- Pure, unit-tested helpers `resolveOwningJournal`, `requiredModulesForJournal`,
  and `worldLocalMediaPaths` in `sync-logic.js`.
- **Cross-world link rewriting (Journal sync Increment 2).** Links to enrolled
  actors and journals — `@UUID[…]` enrichers, legacy `@Actor[…]`-style
  enrichers, `data-uuid` attributes, and UUID-valued data fields (e.g.
  Campaign Record relations) — now resolve in every world. The shared
  compendium stores canonical omnipresence ids (valid document ids, so
  schema-validated fields like Campaign Record's relations accept them); each
  world localizes them on pull/import, and a login heal pass resolves links
  whose targets arrived later. Includes a Monk's Enhanced Journal adapter for
  its bare-id relationship storage. Links to non-enrolled documents are left
  untouched.

### Changed
- Actor and journal conflicts detected at login are now surfaced in a **single**
  consolidated conflicts-only dashboard instead of one window per document type.
  `SyncEngine.onLogin()` and `JournalSync.onLogin()` return their conflict ids;
  the `ready` hook opens one dashboard carrying both.

### Fixed
- Change hooks now ignore compendium documents. Our own pack writes fire the
  same `update*`/`delete*`/page hooks as world docs, so a GM push previously
  fed back on itself: the pack copy was marked dirty and re-pushed onto itself
  every 2s, resurrecting stale cached state, wiping `ownerName` (pack copies
  carry no ownership), and — via the delete hooks — unenrolling a world doc
  when its pack copy was deleted. All handlers now bail on `doc.pack`.

- Non-GM users who own a document can now enroll it in sync. Enrollment is
  tracked by an owner-writable `flags.omnipresence.enrolled` flag instead of a
  GM-only world setting, which previously threw a permission error for players.
  The legacy world registry is still honored for already-enrolled documents, so
  no migration is required. (Fixes actor enrollment for non-GMs too.)

- `ownerName` is now re-stamped from current ownership on every push (actors and
  journals), so the shared compendium copy no longer goes stale when ownership is
  granted after enrollment. A missing/stale `ownerName` had caused GM auto-import
  into other worlds to silently skip the document.

- Macro pull no longer fails for non-GM users. The GM-only `author` and
  `ownership` fields are now stripped before a synced macro is written locally
  (via a new pure `stripMacroLocalFields` helper), so a player's login-time macro
  pull no longer throws `The "ownership"/"author" field may only be modified by a
  GM` and silently skips the macro.

### Notes
- The cross-world UUID link-rewriting engine (making journal→journal and
  journal→actor links resolve across worlds) is planned as Increment 2 and is
  not part of this release.

## [0.2.4] - 2026-06-30

### Added
- GM login batch-pushes every user's hotbar to catch up macro changes made while
  the GM was offline.

### Fixed
- Per-user push errors are isolated in the GM `onLogin` batch push so one user's
  failure no longer aborts the rest.

## [0.2.3] - 2026-06-30

### Fixed
- Per-user sync preferences are stored in User flags instead of a world-scoped
  setting (lets each user write their own prefs without GM permission).
- Re-read preferences in `setTimeout(0)` to survive `renderUserConfig`
  re-render races.

## [0.2.2] - 2026-06-29

### Fixed
- Non-GM preference writes are proxied through a GM socket to resolve a
  permission error.

## [0.2.1] - 2026-06-29

### Fixed
- User Config Omnipresence toggles: shorter labels with hint text, native
  form-group markup, and injection into the inner content div rather than the
  outer form.

## [0.2.0] - 2026-06-29

### Added
- **Hotbar macro synchronization** across worlds via a shared `omnipresence-macros`
  pack: push on change, pull on world login, with world-local ownership stripped.
- Omnipresence sync toggles (PCs, Hotbar) injected into the User Configuration
  dialog, respected across hooks, `onLogin`, and the context menu.

### Fixed
- Non-GM enroll shows a "queued for sync" message.

### CI
- Publish each release to the Foundry package registry; version-pin the download
  URL; harden the publish step against malformed `module.json`.

## [0.1.0] - 2026-06-15

### Added
- **Batch login conflict resolution:** a single conflicts-only dashboard opens at
  login (replacing per-actor modals) and auto-closes when all conflicts resolve.
- Authoritative conflict badge with enriched timestamps; force-push/force-pull
  exposed on player rows (players can only force-pull — the compendium is
  GM-write).
- Pure `deriveConflictState` helper for the dashboard badge.

### Fixed
- Dashboard actions bound to handler functions (ApplicationV2 requirement).
- Force Sync All hidden in the conflicts-only view.

## [0.0.3] - 2026-06-14

### Added
- **Embedded-data sync:** reconcile items, effects, and effects nested on items
  on push/pull (`keepId` on creates, `_id`-keyed diffing).
- Sync triggered by embedded item/effect changes via the owning actor.
- Pure helpers `diffEmbedded` and `resolveOwningActor`.

### Fixed
- Bind the actor context menu to the v13 `getActorContextOptions` hook.
- Drop the `beforeunload` compendium flush that raced world shutdown.

## [0.0.2] - 2026-06-14

### Added
- Per-system `Actor` compendium packs declared in `module.json`.
- Pure `decideSyncAction` and `stripWorldLocalFields` helpers.
- Unsupported-system notification.

### Fixed
- GM-only compendium writes with a dynamic, per-system pack id.
- v13 `data-entry-id` resolution and native `HTMLElement` tolerance in the
  context menu.

## [0.0.1] - 2026-06-13

### Added
- Initial cross-world actor synchronization: context-menu enroll/unenroll,
  debounced GM compendium push on actor update, login pull/push/auto-import,
  and an ApplicationV2 GM/player dashboard.
- `/publish` slash command and a GitHub Actions release workflow (manifest,
  download, and url fields for Foundry installation).

[Unreleased]: https://github.com/bularzik/Omnipresence/compare/v0.11.0...HEAD
[0.11.0]: https://github.com/bularzik/Omnipresence/compare/v0.10.2...v0.11.0
[0.10.2]: https://github.com/bularzik/Omnipresence/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/bularzik/Omnipresence/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/bularzik/Omnipresence/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/bularzik/Omnipresence/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/bularzik/Omnipresence/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/bularzik/Omnipresence/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/bularzik/Omnipresence/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/bularzik/Omnipresence/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/bularzik/Omnipresence/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/bularzik/Omnipresence/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/bularzik/Omnipresence/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/bularzik/Omnipresence/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/bularzik/Omnipresence/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/bularzik/Omnipresence/compare/v0.2.4...v0.3.0
[0.2.4]: https://github.com/bularzik/Omnipresence/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/bularzik/Omnipresence/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/bularzik/Omnipresence/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/bularzik/Omnipresence/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/bularzik/Omnipresence/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/bularzik/Omnipresence/compare/v0.0.3...v0.1.0
[0.0.3]: https://github.com/bularzik/Omnipresence/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/bularzik/Omnipresence/compare/v0.0.1...v0.0.2
[0.0.1]: https://github.com/bularzik/Omnipresence/releases/tag/v0.0.1
