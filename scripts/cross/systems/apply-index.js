// Foundry-coupled appliers, one per supported system. Adding a system = one file here.
import dnd5e, { registerItemMenu as dnd5eMenu } from './dnd5e-apply.js';
import daggerheart, { registerItemMenu as daggerheartMenu } from './daggerheart-apply.js';

const APPLIERS = { dnd5e, daggerheart };

export function getApplier(systemId) {
  const a = APPLIERS[systemId];
  if (!a) throw new Error(`Omnipresence | no cross-system applier for "${systemId}"`);
  return a;
}

const MENUS = { dnd5e: dnd5eMenu, daggerheart: daggerheartMenu };

/** Register the "swap for a real item" entry for the active system's item menus. */
export function registerItemMenu(systemId, entry) {
  MENUS[systemId]?.(entry);
}
