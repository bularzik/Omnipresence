// Pure registry of per-system extractors. Adding a system = one file here.
import * as dnd5e from './dnd5e.js';
import * as daggerheart from './daggerheart.js';

const SYSTEMS = { dnd5e, daggerheart };

export function isCrossSupported(systemId) {
  return Object.hasOwn(SYSTEMS, systemId);
}

export function getSystem(systemId) {
  if (!isCrossSupported(systemId)) throw new Error(`Omnipresence | no cross-system support for "${systemId}"`);
  return SYSTEMS[systemId];
}

export function extractSnapshot(systemId, actorSource) {
  return getSystem(systemId).extractSnapshot(actorSource);
}
