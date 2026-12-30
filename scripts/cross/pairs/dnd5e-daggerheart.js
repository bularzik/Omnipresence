// Pure rules for the dnd5e <-> Daggerheart pair. No Foundry globals.
// Default tables are data: names are matched case-insensitively, trimmed.

const DND_TO_DH_CLASS = [
  ['Barbarian', 'Guardian'], ['Bard', 'Bard'], ['Cleric', 'Seraph'], ['Druid', 'Druid'],
  ['Fighter', 'Warrior'], ['Monk', 'Brawler'], ['Paladin', 'Seraph'], ['Ranger', 'Ranger'],
  ['Rogue', 'Rogue'], ['Sorcerer', 'Sorcerer'], ['Warlock', 'Warlock'], ['Wizard', 'Wizard']
];
const DH_TO_DND_CLASS = [
  ['Guardian', 'Barbarian'], ['Bard', 'Bard'], ['Seraph', 'Cleric'], ['Druid', 'Druid'],
  ['Warrior', 'Fighter'], ['Brawler', 'Monk'], ['Ranger', 'Ranger'], ['Rogue', 'Rogue'],
  ['Sorcerer', 'Sorcerer'], ['Warlock', 'Warlock'], ['Wizard', 'Wizard'],
  ['Assassin', 'Rogue'], ['Witch', 'Warlock']
];
const DND_TO_DH_ORIGIN = [
  ['Human', 'Human'], ['Elf', 'Elf'], ['Half-Elf', 'Elf'], ['Dwarf', 'Dwarf'], ['Halfling', 'Halfling'],
  ['Gnome', 'Gnome'], ['Orc', 'Orc'], ['Half-Orc', 'Orc'], ['Dragonborn', 'Drakona'],
  ['Tiefling', 'Infernis'], ['Aasimar', 'Aetheris'], ['Goliath', 'Giant'], ['Tabaxi', 'Katari'],
  ['Firbolg', 'Firbolg'], ['Goblin', 'Goblin'], ['Tortle', 'Galapa'], ['Warforged', 'Clank'],
  ['Satyr', 'Faun'], ['Fairy', 'Faerie'],
  // dnd5e's bundled SRD 5.1 content ships these as subraces. Listed last so
  // the inverse table (Daggerheart -> dnd5e) keeps the plain names.
  ['High Elf', 'Elf'], ['Hill Dwarf', 'Dwarf'], ['Rock Gnome', 'Gnome'], ['Lightfoot Halfling', 'Halfling']
];
const DND_TO_DH_BACKGROUND = [
  ['Acolyte', 'Orderborne'], ['Criminal', 'Slyborne'], ['Charlatan', 'Slyborne'], ['Sage', 'Loreborne'],
  ['Soldier', 'Warborne'], ['Noble', 'Highborne'], ['Sailor', 'Seaborne'], ['Outlander', 'Wildborne'],
  ['Hermit', 'Wildborne'], ['Entertainer', 'Wanderborne'], ['Urchin', 'Underborne'], ['Folk Hero', 'Ridgeborne']
];

const norm = s => String(s ?? '').trim().toLowerCase();

/** Entries (source, dest) -> lookup keyed by normalised source name. First entry wins. */
function table(entries) {
  const m = new Map();
  for (const [from, to] of entries) if (!m.has(norm(from))) m.set(norm(from), to);
  return m;
}
const inverse = entries => table(entries.map(([a, b]) => [b, a]));

const TABLES = {
  dnd5e: {
    className: table(DND_TO_DH_CLASS),
    origin: table(DND_TO_DH_ORIGIN),
    background: table(DND_TO_DH_BACKGROUND)
  },
  daggerheart: {
    className: table(DH_TO_DND_CLASS),
    origin: inverse(DND_TO_DH_ORIGIN),
    background: inverse(DND_TO_DH_BACKGROUND)
  }
};

// dnd5e ability -> Daggerheart trait(s), in rank-tie order. Con has no counterpart.
const DND_RANK = [['str', 'strength'], ['dex', 'agility'], ['dex', 'finesse'],
  ['int', 'knowledge'], ['wis', 'instinct'], ['cha', 'presence']];
const DH_ARRAY = [2, 1, 1, 0, 0, -1];
const DND_ARRAY = [15, 14, 13, 12, 10];

const MAX_LEVEL = { dnd5e: 20, daggerheart: 10 };
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export default {
  systems: ['dnd5e', 'daggerheart'],

  convertLevel(level, from) {
    const l = Number(level) || 0;
    return from === 'dnd5e'
      ? clamp(Math.ceil(l / 2), 1, MAX_LEVEL.daggerheart)
      : clamp(2 * l - 1, 1, MAX_LEVEL.dnd5e);
  },

  /**
   * Source levels worth one destination level, per direction. Two dnd5e
   * levels are one Daggerheart level; one Daggerheart level is two dnd5e
   * levels. Used by the "per level gained" suggestion rule.
   */
  levelRatio(from) {
    return from === 'dnd5e' ? 2 : 0.5;
  },

  /** Highest level of `system`. */
  maxLevel(system) {
    return MAX_LEVEL[system] ?? Infinity;
  },

  convertScores(scores, from) {
    const s = scores ?? {};
    if (from === 'dnd5e') {
      const ranked = DND_RANK
        .map(([ab, trait], i) => ({ trait, v: Number(s[ab]) || 0, i }))
        .sort((a, b) => b.v - a.v || a.i - b.i);
      return Object.fromEntries(ranked.map((r, i) => [r.trait, DH_ARRAY[i]]));
    }
    const dex = Math.max(Number(s.agility) || 0, Number(s.finesse) || 0);
    const ranked = [['str', s.strength], ['dex', dex], ['int', s.knowledge], ['wis', s.instinct], ['cha', s.presence]]
      .map(([ab, v], i) => ({ ab, v: Number(v) || 0, i }))
      .sort((a, b) => b.v - a.v || a.i - b.i);
    const out = Object.fromEntries(ranked.map((r, i) => [r.ab, DND_ARRAY[i]]));
    out.con = 8;
    return out;
  },

  suggestPicks(primary, from, overrides = {}) {
    const pick = field => {
      const name = primary?.[field];
      if (name == null || norm(name) === '') return null;
      const key = norm(name);
      return overrides?.[field]?.[key] ?? TABLES[from][field].get(key) ?? null;
    };
    return { className: pick('className'), origin: pick('origin'), background: pick('background') };
  }
};
