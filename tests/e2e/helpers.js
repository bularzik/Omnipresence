// Shared harness for the Playwright e2e specs. These drive a live Foundry
// server (see CLAUDE.md) rather than a fixture, so every spec needs the same
// login dance — keep it here rather than copied per spec.

export const FOUNDRY_URL = process.env.FOUNDRY_URL ?? 'http://localhost:30000';

/**
 * Log into the active world as `userName` and wait until the game is ready.
 *
 * The join form differs by version. v13 renders a `<select name="userid">`
 * and marks a user's <option> disabled while another client is connected as
 * that user. On this shared dev server that is routine — an unrelated MCP
 * browser session, or a tab that has not timed out yet — and it is benign:
 * Foundry accepts the login and reconnects the socket, only the stale
 * client-side attribute blocks the form. So wait for the option to *exist*
 * (never for it to be enabled, which may never happen) and clear the attribute
 * before submitting. Selecting via `selectOption` would fail on a disabled
 * option, hence the manual value set plus change event.
 *
 * v14.368 replaced the dropdown with an `<input name="username">` text field, so
 * the name is typed instead. v14.369 is back to a dropdown, now
 * `<select name="userId">` — hence the case-insensitive `[name="userid" i]`.
 *
 * `waitForFunction(fn, arg, options)`: the timeout must be the THIRD argument.
 * Passing it second makes it the predicate's `arg` and silently leaves the
 * default 10s action timeout in force, which is too short for a v14 world to
 * reach `game.ready` under load.
 */
export async function loginToFoundry(page, userName) {
  await page.goto(`${FOUNDRY_URL}/join`);
  await page.waitForFunction(
    () => !!document.querySelector('select[name="userid" i], input[name="username"]'),
    null,
    { timeout: 15_000 }
  );
  const hasSelect = await page.evaluate(() => !!document.querySelector('select[name="userid" i]'));
  if (hasSelect) {
    await page.waitForFunction(
      (name) => {
        const sel = document.querySelector('select[name="userid" i]');
        return [...(sel?.options ?? [])].some(o => o.text === name);
      },
      userName,
      { timeout: 15_000 }
    );
    await page.evaluate((name) => {
      const sel = document.querySelector('select[name="userid" i]');
      const opt = [...sel.options].find(o => o.text === name);
      opt.disabled = false;
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }, userName);
  } else {
    await page.fill('input[name="username"]', userName);
  }
  // Both dev accounts have blank passwords — no fill needed.
  await page.click('button[type="submit"]');
  await waitForGameReady(page);
}

/** Wait for `game.ready` with a real 60s budget (see loginToFoundry on arg order). */
export async function waitForGameReady(page) {
  await page.waitForFunction(() => window.game?.ready === true, null, { timeout: 60_000 });
}

/** A fresh browser context logged in as the Gamemaster. */
export async function newGmSession(browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await loginToFoundry(page, 'Gamemaster');
  return { ctx, page };
}

/**
 * Sync ids carried by two or more world documents (Actor, JournalEntry,
 * journal Folder), or recorded under "Duplicate sync ids", other than
 * `ownIds`, with the carriers' names. A spec that replays the one-time
 * bindings build must skip when this is non-empty: the build would settle
 * those sets (detaching real documents) and rewrite the recorded rows.
 */
export async function foreignDuplicateSets(page, ownIds = []) {
  return page.evaluate((ownIds) => {
    const by = {};
    const add = (doc, type) => {
      const id = doc.getFlag('omnipresence', 'id');
      if (id && !ownIds.includes(id)) (by[id] ??= []).push(`${type} "${doc.name}"`);
    };
    for (const a of game.actors) add(a, 'Actor');
    for (const j of game.journal) add(j, 'JournalEntry');
    for (const f of game.folders) if (f.type === 'JournalEntry') add(f, 'Folder');
    const sets = Object.entries(by).filter(([, docs]) => docs.length > 1).map(([id, docs]) => `${id}: ${docs.join(', ')}`);
    const recorded = Object.keys(game.settings.get('omnipresence', 'bindingDuplicates') ?? {})
      .filter(id => !ownIds.includes(id) && !((by[id]?.length ?? 0) > 1))
      .map(id => `${id}: recorded duplicate`);
    return [...sets, ...recorded];
  }, ownIds);
}

/**
 * Remove every world document, folder, pack document and pack folder whose
 * name starts with `prefix` (synced roots are unmarked first), whatever state
 * a failed test left them in. Runs on a GM page; uses only APIs every build has.
 */
export async function sweepProbes(page, prefix) {
  await page.evaluate(async (prefix) => {
    const { FolderSync } = await import('/modules/omnipresence/scripts/folder-sync.js');
    for (const f of game.folders.filter(f => f.name.startsWith(prefix))) if (FolderSync.isRoot(f)) await FolderSync.unmarkFolder(f);
    for (const c of [game.actors, game.journal, game.macros]) {
      for (const d of c.filter(d => d.name.startsWith(prefix))) await d.delete({ omnipresenceInternal: true });
    }
    for (const f of game.folders.filter(f => f.name.startsWith(prefix))) await f.delete({ omnipresenceInternal: true });
    for (const pack of game.packs.filter(p => p.collection.startsWith('omnipresence.'))) {
      for (const d of await pack.getDocuments()) if (d.name.startsWith(prefix)) await d.delete({ omnipresenceInternal: true });
      for (const f of [...pack.folders].reverse()) if (f.name.startsWith(prefix)) await f.delete({ omnipresenceInternal: true });
    }
  }, prefix);
}

/**
 * Make `worldId` the server's active world, from a GM page. Only one world is
 * active at a time, so a cross-system spec must switch: log in to whatever is
 * active (if this page is not already in it), `game.shutDown()` back to the
 * setup screen, launch the other world (no admin password on the dev server;
 * the setup page must have been loaded for the POST to be accepted), and wait
 * for the status endpoint. The caller logs in again afterwards.
 */
export async function switchWorld(page, worldId) {
  const status = async () => (await fetch(`${FOUNDRY_URL}/api/status`)).json();
  const before = await status();
  if (before.active && before.world === worldId) return;
  if (before.active) {
    const inGame = await page.evaluate(() => !!window.game?.ready).catch(() => false);
    if (!inGame || (await page.evaluate(() => game.world.id)) !== before.world) await loginToFoundry(page, 'Gamemaster');
    await page.evaluate(() => game.shutDown()).catch(() => {});
    const deadline = Date.now() + 30_000;
    while ((await status()).active && Date.now() < deadline) await new Promise(r => setTimeout(r, 500));
  }
  await page.goto(`${FOUNDRY_URL}/setup`);
  await page.waitForLoadState('load');
  await page.evaluate(async (world) => {
    await fetch('/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'launchWorld', world }) });
  }, worldId);
  const deadline = Date.now() + 60_000;
  let now = await status();
  while (!(now.active && now.world === worldId) && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500));
    now = await status();
  }
  if (!(now.active && now.world === worldId)) throw new Error(`world ${worldId} did not become active`);
}
