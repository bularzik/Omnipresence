import { CrossEngine } from './cross-engine.js';
import { getPairRules } from './pair-rules.js';
import { safeText, initialSubclass } from './cross-logic.js';
import { getApplier } from './systems/apply-index.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const norm = v => String(v ?? '').trim().toLowerCase();
const byName = (list, name) => list.find(o => norm(o.name) === norm(name)) ?? null;

/** Away half of the first crossing: confirm class, subclass, ancestry and community, then create. */
export class CreateScreen extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ['omnipresence', 'omnipresence-cross'],
    window: { title: 'OMNIPRESENCE.cross.create.title', resizable: true },
    position: { width: 480, height: 'auto' },
    actions: { create: this._onCreate }
  };

  static PARTS = {
    main: { template: 'modules/omnipresence/templates/cross-create.hbs' }
  };

  constructor({ record, onDone, ...options } = {}) {
    super({ ...options, id: `omnipresence-cross-create-${record.pairId}` });
    this.onDone = onDone;
    this.record = record;
    this.pickOptions = null;
    this.sel = null;
  }

  async _loadSelection() {
    const applier = getApplier(game.system.id);
    this.usesSubclass = applier.usesSubclass;
    this.pickOptions = await applier.listPickOptions();
    const home = this.record.sides.home;
    const rules = getPairRules(home.system, this.record.sides.away.system);
    const suggested = rules.suggestPicks(home.snapshot.primary, home.system, CrossEngine.overrides());
    const remembered = this.record.plan.picks ?? {};
    const name = field => remembered[field] ?? suggested[field];
    const o = this.pickOptions;
    const cls = byName(o.classes, name('className'));
    const subs = this.usesSubclass ? o.subclasses.filter(s => s.className === cls?.name) : [];
    this.sel = {
      class: cls?.uuid ?? '',
      subclass: byName(subs, initialSubclass({ remembered: remembered.subclassName, subclasses: o.subclasses, className: cls?.name }))?.uuid ?? '',
      origin: byName(o.origins, name('origin'))?.uuid ?? '',
      background: byName(o.backgrounds, name('background'))?.uuid ?? ''
    };
  }

  async _prepareContext() {
    if (!this.sel) await this._loadSelection();
    const o = this.pickOptions;
    const cls = o.classes.find(c => c.uuid === this.sel.class);
    const subs = this.usesSubclass ? o.subclasses.filter(s => s.className === cls?.name) : [];
    if (!subs.some(s => s.uuid === this.sel.subclass)) {
      // The class changed (or none was picked): back to "Pick one", unless this character remembers a subclass of the new class.
      const name = initialSubclass({ remembered: (this.record.plan.picks ?? {}).subclassName, subclasses: o.subclasses, className: cls?.name });
      this.sel.subclass = byName(subs, name)?.uuid ?? '';
    }
    const mark = (list, selected) => list.map(i => ({ uuid: i.uuid, name: i.name, selected: i.uuid === selected }));
    const home = this.record.sides.home.snapshot;
    return {
      name: home.name,
      fromSystem: this.record.sides.home.system,
      level: this.record.plan.level,
      scores: Object.entries(this.record.plan.scores).map(([k, v]) => ({ key: k, value: v })),
      itemCount: (home.items ?? []).filter(i => !(this.record.plan.excludedItemIds ?? []).includes(i.id)).length,
      usesSubclass: this.usesSubclass,
      classes: mark(o.classes, this.sel.class),
      subclasses: mark(subs, this.sel.subclass),
      origins: mark(o.origins, this.sel.origin),
      backgrounds: mark(o.backgrounds, this.sel.background),
      unconfirmed: this.unconfirmed ?? '',
      ready: !this.unconfirmed && !!(this.sel.class && (this.sel.subclass || !this.usesSubclass) && this.sel.origin && this.sel.background)
    };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    for (const select of this.element.querySelectorAll('select[data-pick]')) {
      select.addEventListener('change', ev => {
        this.sel[ev.target.dataset.pick] = ev.target.value;
        this.render();
      });
    }
  }

  static async _onCreate() {
    if (this.unconfirmed) return;   // one character per pending record: reopen the list first
    const o = this.pickOptions;
    const sel = this.sel;
    const pick = (list, uuid) => list.find(i => i.uuid === uuid);
    const picks = {
      className: pick(o.classes, sel.class)?.name ?? null,
      subclassName: pick(o.subclasses, sel.subclass)?.name ?? null,
      origin: pick(o.origins, sel.origin)?.name ?? null,
      background: pick(o.backgrounds, sel.background)?.name ?? null,
      uuids: { class: sel.class, subclass: sel.subclass, origin: sel.origin, background: sel.background }
    };
    const needed = this.usesSubclass ? ['class', 'subclass', 'origin', 'background'] : ['class', 'origin', 'background'];
    if (needed.some(k => !picks.uuids[k])) return;
    try {
      const actor = await CrossEngine.createAway(this.record, picks);
      if (actor) ui.notifications.info(game.i18n.format('OMNIPRESENCE.cross.create.done', { name: safeText(actor.name) }));
      await CrossEngine.refreshIndex();
      this.onDone?.();
    } catch (err) {
      console.error('Omnipresence | creating the linked character failed', err);
      // The message is escaped exactly once, here (the engine passes names through raw).
      ui.notifications.error(safeText(err.message));
      if (err?.omniUnconfirmed) {
        // The link may or may not have been saved: no second Create from this
        // window. It stays open with the message; closing it is always possible.
        this.unconfirmed = err.message;
        this.render();
      }
      return;
    }
    this.close();
  }
}
