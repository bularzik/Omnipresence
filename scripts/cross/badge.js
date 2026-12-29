import { CrossEngine } from './cross-engine.js';
import { badgeParts } from './cross-logic.js';
import { extractSnapshot } from './systems/index.js';

/**
 * A small header badge on a linked character's sheet: which system and world
 * its pair lives in, where the story is, and owed level-ups. Built with
 * textContent only. Never disables or locks anything.
 */
export function registerCrossBadge() {
  // GM-only header button on the Actors directory while characters wait here.
  Hooks.on('renderActorDirectory', (_app, element) => {
    if (!game.user.isGM || !CrossEngine.available() || !CrossEngine.pendingHere) return;
    const bar = element.querySelector('.header-actions') ?? element.querySelector('.directory-header');
    if (!bar || bar.querySelector('.omnipresence-pending-button')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'omnipresence-pending-button';
    const icon = document.createElement('i');
    icon.className = 'fas fa-user-clock';
    button.append(icon, ` ${game.i18n.localize('OMNIPRESENCE.cross.pending.button')} (${CrossEngine.pendingHere})`);
    button.addEventListener('click', async () => {
      const { PendingScreen } = await import('./pending-screen.js');
      new PendingScreen().render(true);
    });
    bar.append(button);
  });

  Hooks.on('renderApplicationV2', (app, element) => {
    const actor = app.document ?? app.actor;
    if (actor?.documentName !== 'Actor') return;
    updateBadge(actor, element);
  });
  // Another client linked, published or unlinked: bring the open sheets' badges up to date.
  Hooks.on('omnipresence.crossIndexRefreshed', () => {
    for (const app of foundry.applications.instances.values()) {
      const actor = app.document ?? app.actor;
      if (actor?.documentName === 'Actor' && app.element) updateBadge(actor, app.element);
    }
  });
}

/** Synchronous: served from the engine's cached index, never from the pack. */
function updateBadge(actor, element) {
  element.querySelector('.omnipresence-badge')?.remove();
  const found = CrossEngine.cachedRecordFor(actor);
  if (!found) return;
  const { record, side } = found;
  const level = extractSnapshot(game.system.id, actor.toObject()).level;
  const text = badgeParts({ record, side, currentLevel: level })
    .map(p => game.i18n.format(`OMNIPRESENCE.cross.badge.${p.key}`, p.data))
    .join(' · ');

  const badge = document.createElement('span');
  badge.className = 'omnipresence-badge';
  badge.textContent = text;
  const header = element.querySelector('.window-header');
  const title = header?.querySelector('.window-title');
  if (title) title.after(badge); else header?.append(badge);
}
