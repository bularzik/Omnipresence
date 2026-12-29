/**
 * Pair records for cross-system linked characters. One JournalEntry per pair
 * in the system-neutral `omnipresence-links` pack; the record is plain JSON at
 * flags.omnipresence.link. Every writer is GM-only.
 */
export class LinkStore {
  static PACK_ID = 'omnipresence.omnipresence-links';

  static get pack() {
    return game.packs.get(this.PACK_ID) ?? null;
  }

  static async _docs() {
    const pack = this.pack;
    return pack ? pack.getDocuments() : [];
  }

  static async all() {
    return (await this._docs())
      .map(d => d.getFlag('omnipresence', 'link'))
      .filter(Boolean)
      .map(r => foundry.utils.deepClone(r));
  }

  static async _doc(pairId) {
    return (await this._docs()).find(d => d.getFlag('omnipresence', 'link')?.pairId === pairId) ?? null;
  }

  static async get(pairId) {
    const doc = await this._doc(pairId);
    const rec = doc?.getFlag('omnipresence', 'link');
    return rec ? foundry.utils.deepClone(rec) : null;
  }

  static async findByOmniId(omniId) {
    if (!omniId) return null;
    return (await this.all()).find(r =>
      r.sides?.home?.omniId === omniId || r.sides?.away?.omniId === omniId) ?? null;
  }

  static _name(record) {
    const home = record.sides?.home?.snapshot?.name ?? 'Character';
    return `${home} ⇄ ${record.sides?.away?.system ?? '?'}`;
  }

  static async save(record) {
    if (!game.user.isGM) return null;
    const pack = this.pack;
    if (!pack) {
      console.warn('Omnipresence | links pack not found:', this.PACK_ID);
      return null;
    }
    if (pack.locked) await pack.configure({ locked: false });
    const existing = await this._doc(record.pairId);
    const plain = JSON.parse(JSON.stringify(record));
    if (existing) {
      // recursive:false replaces the flags subtree wholesale, so keys deleted
      // from the record do not linger.
      await existing.update(
        { name: this._name(record), flags: { omnipresence: { link: plain } } },
        { omnipresenceInternal: true, recursive: false });
      return existing;
    }
    return JournalEntry.create(
      { name: this._name(record), flags: { omnipresence: { link: plain } } },
      { pack: this.PACK_ID, omnipresenceInternal: true, recursive: false });
  }

  static async remove(pairId) {
    if (!game.user.isGM) return false;
    const doc = await this._doc(pairId);
    if (!doc) return false;
    await doc.delete({ omnipresenceInternal: true });
    return true;
  }
}
