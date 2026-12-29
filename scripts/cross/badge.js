import { CrossEngine } from './cross-engine.js';
import { owedLevels } from './cross-logic.js';
import { extractSnapshot } from './systems/index.js';

/**
 * A small header badge on a linked character's sheet: which system and world
 * its pair lives in, where the story is, and owed level-ups. Built with
 * textContent only. Never disables or locks anything.
 */
export function registerCrossBadge() {
  Hooks.on('renderApplicationV2', (app, element) => {
    const actor = app.document ?? app.actor;
    if (actor?.documentName !== 'Actor') return;
    if (!CrossEngine.available() || !actor.getFlag('omnipresence', 'id')) return;
    addBadge(actor, element).catch(err => console.error('Omnipresence | badge failed', err));
  });
}

async function addBadge(actor, element) {
  const found = await CrossEngine.recordFor(actor);
  element.querySelector('.omnipresence-badge')?.remove();
  if (!found) return;
  const { record, side } = found;
  const other = record.sides[side === 'home' ? 'away' : 'home'];
  const tr = (key, data) => game.i18n.format(`OMNIPRESENCE.cross.badge.${key}`, data);

  const parts = [];
  if (record.status === 'pending') {
    parts.push(tr('pending', { system: other.system }));
  } else {
    parts.push(tr('linked', { system: other.system, world: other.worldTitle ?? '?' }));
    parts.push(record.storyAt === side ? tr('storyHere') : tr('storyThere', { system: other.system }));
    const owed = owedLevels(record, side, extractSnapshot(game.system.id, actor.toObject()).level);
    if (owed > 0) parts.push(tr('owed', { count: owed }));
  }

  const badge = document.createElement('span');
  badge.className = 'omnipresence-badge';
  badge.textContent = parts.join(' · ');
  const header = element.querySelector('.window-header');
  const title = header?.querySelector('.window-title');
  if (title) title.after(badge); else header?.append(badge);
}
