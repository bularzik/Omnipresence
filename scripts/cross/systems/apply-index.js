// Foundry-coupled appliers, one per supported system. Adding a system = one file here.
import daggerheart from './daggerheart-apply.js';

const APPLIERS = { daggerheart };

export function getApplier(systemId) {
  const a = APPLIERS[systemId];
  if (!a) throw new Error(`Omnipresence | no cross-system applier for "${systemId}"`);
  return a;
}
