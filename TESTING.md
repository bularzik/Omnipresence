# Testing

Omnipresence has two test suites: a pure-layer unit suite and an end-to-end
Playwright suite that drives a live Foundry server.

## Unit tests

```bash
npm test                              # run all unit tests (Node's built-in runner)
node --test tests/sync-logic.test.js  # run a single test file
```

304 tests. Only the **pure** layers (`scripts/sync-logic.js`, `scripts/security-logic.js`) and the `module.json` pack declarations are unit-tested —
everything that touches Foundry globals (`game`, `Hooks`, `ui`, `ApplicationV2`)
is not unit-testable and is covered by the Playwright suite below instead,
plus manual verification for the onboarding dialog, which has no automated
coverage. When changing the dashboard or sync engine, plan on manual
verification — bugs there (e.g. ApplicationV2 wiring) won't surface in
`npm test`.

## End-to-end tests

```bash
npm run test:e2e                                    # full Playwright suite
npx playwright test tests/e2e/allow-list.spec.js    # one spec
```

115 tests across 24 spec files (`allow-list`, `bindings`, `cross-followups`,
`cross-system`, `delete-reimport`, `embedded-sync`, `folder-membership`,
`folder-module-flags`, `folder-pending`, `folder-selection`, `folder-sync`,
`hidden-packs`, `journal-sync`, `link-actor`, `link-rewriting`, `live-import`,
`macro-dangling`, `map-pins`, `pack-staleness`, `security`, `sync-followups`,
`sync-followups-2`, `upgrade-duplicates`, `user-config`). Counts are from a
full run on Foundry 14.371 (`world-b` active), where none were skipped.

`FOUNDRY_URL` overrides the server URL the e2e suite targets (default
`http://localhost:30000`) — useful when a v13 test world runs on a
non-default port, e.g. `FOUNDRY_URL=http://localhost:30013 npm run test:e2e`.
Check which port a server is actually listening on with
`curl -s http://localhost:<port>/api/status`.

The suite runs unchanged against **Foundry v13 and v14** (`loginToFoundry`
handles both join forms). The v14 install is `/Users/danbularzik/FoundryVTT-14`
(Foundry 14.371): it serves `http://localhost:30000` (the default), its module
copy is `/Users/danbularzik/FoundryVTT-14/Data/Data/modules/omnipresence`,
and `start-foundry.command` / `stop-foundry.command` in that folder start and
stop it. The v13 install (`/Users/danbularzik/FoundryVTT`) serves
`http://localhost:30013`. Check `/api/status` for which version and world
answer on which port. The v13 run is optional per change (time-boxed runs are
the rule).

**Changing `module.json` needs a server restart**, not just a reload: Foundry reads packs and their ownership at startup. After copying a changed `module.json`, stop and start the server, then poll `/api/status` until `"active":true`.

The Omnipresence packs are hidden from players (`PLAYER: NONE`). A spec must never look packs up by `pack.visible` or through the Compendium sidebar on a player page: use `game.packs.get(<id>)`, which works for players because Foundry does not enforce pack ownership on reads.

Assertions on pack state poll for the expected outcome (`waitForPackState`,
`expect.poll`) rather than sleeping a fixed budget — pushes are debounced and a
loaded server (v14 full runs) blew past 4s. When you add a spec, poll; and pass
`waitForFunction` its timeout as the **third** argument (`fn, null, { timeout })`
— in second position it becomes the predicate's `arg` and the 10s action
timeout applies instead.

The e2e suite drives a **live Foundry server** — there are no fixtures or
mocks. Before every run:

1. Copy the runtime files into the (separate, non-git) Foundry install:
   ```bash
   cp -R scripts omnipresence.js templates styles lang module.json \
     /Users/danbularzik/FoundryVTT/Data/Data/modules/omnipresence/
   ```
   Skipping this is the single most common cause of a spec failing in a way
   that exactly matches the pre-change behavior.
2. Start the server: `/Users/danbularzik/FoundryVTT/start-foundry.command`
   (serves `http://localhost:30000`; `stop-foundry.command` stops it).
3. Make sure **World B** is the active world, with its fixtures present — every
   spec expects it (see the fixture table below).

Specs run with `workers: 1` (see `playwright.config.js`) because they share one
world and mutate it. Each spec's `beforeAll` asserts its fixtures and throws a
message naming exactly what is missing — read that before debugging anything
else.

### World fixtures

The specs assume these documents exist in World B:

| Fixture | Id | Baseline |
|---|---|---|
| Actor "Omnipresence Test Actor" | `xpxoPgW6ThcdsfRW` | 39 items, 0 effects |
| Item on that actor (nested-effect host) | `bQvPrEX9Ey8oVCYw` | 0 effects |
| Journal "Omnipresence Test Campaign Record" | omnipresence id `J18k6yVYeThQSRup` | 2 pages |

`embedded-sync.spec.js` asserts those baselines in `afterAll`, so a run that
corrupts the world fails loudly rather than passing green.

The fixture journal's second page is a `campaign-record.npc` page in the v13
world, so that install needs the `campaign-record` module enabled or Foundry
marks the page invalid and both journal-page specs fail. The v14 clone carries
a plain text page there instead.

Never write `null` into a hotbar slot from a spec (delete the key with
`'hotbar.-=N': null`). Foundry accepts the null on write and then fails to load
that User at the next login, which drops the user from the join screen and
takes every later spec down with it.

`folder-pending.spec.js` logs in as `User 1` and closes/reopens the GM session
mid-test to exercise the no-GM pending path; it needs both accounts and no
other GM client connected.

`security.spec.js` pins the 2026-10-11 security review: each test fails on
`origin/main` @ 90bc79d and passes on the fixed build. It logs in
`Gamemaster` and `User 1`, needs no other GM client, and its browser side uses
only APIs both builds have, so it can be run against either install. To see it
fail, clear any per-world ownership overrides on the Omnipresence packs, copy
main's runtime files into the install (`git archive 90bc79d scripts
omnipresence.js templates styles lang module.json | tar -x -C <module dir>`)
and restart the server. Its first test reopens the GM session. Each negative
assertion first waits until the GM client has observed the attack, then one
8 s push window; the macro test also checks that an owned macro does publish.
Shared scaffolding (`newGmSession`, `sweepProbes`) is in `helpers.js`.

`hidden-packs.spec.js` closes and reopens the GM session (like
`folder-pending`) and runs its first test with no GM connected at all; it
needs `Gamemaster` and `User 1` and no other GM client. Its first test creates
a pack folder so the player-side folder check is not vacuous. Its duplicate-id
test resets `omnipresence.bindingsBuilt` and replays `Bindings.init()`, which
sets it back.

Folders sync into a world only once listed in the gating user's folder
allow-list (`flags.omnipresence.selection.folderIds`); a spec that simulates
"shared from another world" empties the list. `folder-selection.spec.js`
restores the Gamemaster's `selection` and `prefs` in `afterAll`, and expands
the sidebar itself (a fresh browser context starts with it collapsed).

`folder-sync.spec.js` and `folder-membership.spec.js` need no fixtures: each
test builds an `Omni Folder Probe` tree, marks it, and removes both the world
documents and the pack folders/journals in `finally`.

### Run the suite twice

Specs that create their own documents name them `Omni … Probe` and delete
both the world document and its pack copy in a guarded `finally` block — a
spec that leaks state passes alone but fails on a second consecutive run,
which is why it's worth running the suite twice after touching
sync/reconcile logic.

### Troubleshooting: no active world

If every spec times out inside `loginToFoundry` (not a specific assertion
failure), the server most likely has no world launched — check
`http://localhost:30000/api/status` for `"active":true`. Relaunching a world
doesn't need the admin UI; from any page on `http://localhost:30000`, run:

```js
await fetch('/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'launchWorld', world: 'world-b' }) });
```

(Available worlds: `world-a`, `world-b`.) Then poll `/api/status` until it
reports `"active":true`. Note this relaunch call only succeeds when no world
is currently active — Foundry 403s `launchWorld` while a world is already
running, so it's specific to this "no active world" scenario, not a general
world-switch tool.

### Cross-system specs and the Daggerheart world

`cross-followups.spec.js` needs no second world: it runs in the active dnd5e
world against a hand-built linked record whose "away" side is a stored
Daggerheart snapshot, and covers the level-rule setting, the single change
listener on the crossing screen, the dnd5e purse, the owed-gain bookkeeping
on the pair record, the unlink reason and the engine-level refusals. It skips
on Foundry 13.

`cross-system.spec.js` is the one spec that needs two worlds. It needs the v14
install, the Daggerheart system (2.14.2) and the `test-daggerheart` world
(users Gamemaster / User A / User B, no passwords) alongside `world-a`. Only
one world runs at a time, so the spec switches worlds itself with
`switchWorld` in `helpers.js`: it logs in to the active world, calls
`game.shutDown()`, loads `/setup` and POSTs `{ action: 'launchWorld', world }`
(no admin password on the dev server), then waits on `/api/status`. It skips
on Foundry 13 or when the Daggerheart system is missing, and puts the world that was
active when it started back when it finishes. The module must be enabled in
`test-daggerheart` (Game Settings, Manage Modules); the first login there
shows the one-time "Sync in This World?" dialog. 
Changing `module.json` (the links pack was added) needs a server restart on
both installs.

## Local Foundry install (for manual verification)

The module runs from a *separate, non-git copy* at
`/Users/danbularzik/FoundryVTT/Data/Data/modules/omnipresence`. Copy changed
runtime files there before testing. Start the server with
`/Users/danbularzik/FoundryVTT/start-foundry.command` (it runs
`node main.js --dataPath=…`, serving on `http://localhost:30000`);
`stop-foundry.command` stops it. Worlds `World A`/`World B` (both dnd5e) exist
for exercising cross-world sync; the e2e suite itself targets World B only.
