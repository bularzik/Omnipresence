// op-abq: Cancel (or closing) the document picker must not count as accepting.
// DialogV2 turns a null/undefined button callback into the action name
// ('cancel'), which the callers used to take for a confirmed selection.
import { test, expect, chromium } from '@playwright/test';
import { loginToFoundry } from './helpers.js';

let browser, ctx, page;

test.beforeAll(async () => {
  browser = await chromium.launch();
  ctx = await browser.newContext();
  page = await ctx.newPage();
  await loginToFoundry(page, 'Gamemaster');
  // game.ready fires before the module's own ready hook has reached its
  // Onboarding.ensureOnboarded() call (it first loads the cross-system index).
  // That call must see the real, onboarded state: if it lands inside a test's
  // patch window below, it opens a second, stray picker, and the test then
  // waits forever for a dialog nobody dismisses. Let the ready hooks settle,
  // as the other specs that touch login-time behaviour do.
  await page.waitForTimeout(2500);
});
test.afterAll(async () => { await ctx?.close(); await browser?.close(); });

// Run Onboarding.ensureOnboarded as if the user had never been asked, then
// dismiss the picker with `how`; report what it returned and whether anything
// was persisted. Patched statics are restored in `finally`.
async function dismissOnboarding(how) {
  return page.evaluate(async (how) => {
    const { Onboarding } = await import('/modules/omnipresence/scripts/onboarding.js');
    const { SyncRegistry } = await import('/modules/omnipresence/scripts/sync-registry.js');
    const orig = {
      isOnboarded: SyncRegistry.isOnboarded, prefs: Onboarding._hasStoredPrefs,
      owns: Onboarding._ownsSyncedDoc, apply: Onboarding._applyResult
    };
    let applied = 0;
    SyncRegistry.isOnboarded = () => false;
    Onboarding._hasStoredPrefs = () => false;
    Onboarding._ownsSyncedDoc = () => false;
    Onboarding._applyResult = async () => { applied++; };
    try {
      // A dialog closed by the previous test can linger while it animates out.
      while (document.querySelector('.omnipresence-picker')) await new Promise(r => setTimeout(r, 100));
      const pending = Onboarding.ensureOnboarded();
      const dlg = await new Promise((resolve, reject) => {
        const t0 = Date.now();
        const tick = () => {
          const el = document.querySelector('.omnipresence-picker');
          if (el) return resolve(el);
          if (Date.now() - t0 > 15000) return reject(new Error('picker did not open'));
          setTimeout(tick, 100);
        };
        tick();
      });
      if (how === 'cancel') dlg.querySelector('button[data-action="cancel"]').click();
      else dlg.querySelector('[data-action="close"]').click();
      const result = await pending;
      return { result, applied };
    } finally {
      SyncRegistry.isOnboarded = orig.isOnboarded;
      Onboarding._hasStoredPrefs = orig.prefs;
      Onboarding._ownsSyncedDoc = orig.owns;
      Onboarding._applyResult = orig.apply;
    }
  }, how);
}

test('Cancel in the onboarding picker leaves the user unonboarded', async () => {
  const { result, applied } = await dismissOnboarding('cancel');
  expect(result).toBe(false);
  expect(applied).toBe(0);
});

test('closing the onboarding picker with the window X leaves the user unonboarded', async () => {
  const { result, applied } = await dismissOnboarding('close');
  expect(result).toBe(false);
  expect(applied).toBe(0);
});

test('Cancel in Manage synced documents changes nothing', async () => {
  const out = await page.evaluate(async () => {
    const { DocPicker } = await import('/modules/omnipresence/scripts/doc-picker.js');
    const pending = DocPicker.open({ mode: 'manage', preselected: { actorIds: [], journalIds: [], folderIds: [] } });
    await new Promise(r => setTimeout(r, 1500));
    document.querySelector('.omnipresence-picker button[data-action="cancel"]').click();
    return { result: await pending };
  });
  expect(out.result).toBeNull();
});

test('Confirm still resolves a real selection', async () => {
  const out = await page.evaluate(async () => {
    const { DocPicker } = await import('/modules/omnipresence/scripts/doc-picker.js');
    const pending = DocPicker.open({ mode: 'manage', preselected: { actorIds: [], journalIds: [], folderIds: [] } });
    await new Promise(r => setTimeout(r, 1500));
    document.querySelector('.omnipresence-picker button[data-action="confirm"]').click();
    const r = await pending;
    return { ok: Array.isArray(r?.actorIds) && Array.isArray(r?.journalIds) && Array.isArray(r?.folderIds) };
  });
  expect(out.ok).toBe(true);
});
