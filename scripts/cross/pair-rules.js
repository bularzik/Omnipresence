// Pure registry of pair rules. Nothing here names a game system: adding a
// pair is adding a file under pairs/ and listing it below.
import dndDaggerheart from './pairs/dnd5e-daggerheart.js';

const PAIRS = [dndDaggerheart];

/** Rules for two systems, in either order; null when the pair is not supported. */
export function getPairRules(systemA, systemB) {
  return PAIRS.find(p => p.systems.includes(systemA) && p.systems.includes(systemB) && systemA !== systemB) ?? null;
}

/** Systems a character of `systemId` can be linked to. */
export function destinationsFor(systemId) {
  return PAIRS.filter(p => p.systems.includes(systemId))
    .map(p => p.systems.find(s => s !== systemId));
}
