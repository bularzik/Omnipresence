import { CrossEngine } from './cross-engine.js';
import { safeText, mergeRowState, readRowState } from './cross-logic.js';
import { OmnipresenceDashboard } from '../gm-dashboard.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const TAGS = { itemGained: 'gained', itemQuantity: 'changed', itemLost: 'lost', currency: 'currency', level: 'level', note: 'note' };

/** GM review of what changed on the other side; applies only what is ticked. */
export class CrossingScreen extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ['omnipresence', 'omnipresence-cross'],
    window: { title: 'OMNIPRESENCE.cross.crossing.title', resizable: true },
    position: { width: 600, height: 'auto' },
    actions: {
      apply: this._onApply,
      applyComplete: this._onApplyComplete,
      cancel: this._onCancel,
      dismiss: this._onDismiss,
      openDashboard: this._onOpenDashboard
    }
  };

  static PARTS = {
    main: { template: 'modules/omnipresence/templates/cross-crossing.hbs' }
  };

  constructor({ actor, ...options } = {}) {
    super({ ...options, id: `omnipresence-cross-crossing-${actor.id}` });
    this.actor = actor;
    this.prep = null;
    this.realItems = {};
    this.rowState = null;   // per-row ticks, edited values and Create-as choices, kept across re-renders
  }

  async _preFirstRender(context, options) {
    await super._preFirstRender?.(context, options);
    const load = foundry.applications.handlebars?.loadTemplates ?? globalThis.loadTemplates;
    await load(['modules/omnipresence/templates/partials/cross-rows.hbs']);
  }

  async _prepareContext() {
    this.prep = await CrossEngine.prepareCrossing(this.actor);
    const { record, from, rows, stale, blocked } = this.prep;
    this.rowState = mergeRowState(this.rowState, rows);
    const other = record && from ? record.sides[from] : null;
    const tr = key => game.i18n.localize(`OMNIPRESENCE.cross.crossing.${key}`);
    const decorate = async row => {
      const out = {
        ...row,
        ticked: this.rowState.ticked[row.id],
        value: this.rowState.values[row.id] ?? row.suggested,
        createAs: this.rowState.createAs[row.id] ?? '',
        tag: row.bothSides ? tr('tagBoth') : tr(`tag.${TAGS[row.kind]}`),
        editable: row.kind === 'level' || row.kind === 'currency' || row.kind === 'itemQuantity',
        isGained: row.kind === 'itemGained'
      };
      if (row.kind === 'level') {
        const side = key => game.i18n.localize(`OMNIPRESENCE.cross.crossing.side${key === 'home' ? 'Home' : 'Away'}`);
        const to = from === 'home' ? 'away' : 'home';
        out.levelText = game.i18n.format('OMNIPRESENCE.cross.crossing.levelLine', {
          from: side(from), gain: row.gain ?? Math.max(0, row.sourceLevel - row.creditedLevel),
          was: Math.min(row.creditedLevel, row.sourceLevel), now: row.sourceLevel
        });
        if (row.carry > 0) {
          out.levelText += ' ' + game.i18n.format('OMNIPRESENCE.cross.crossing.levelCarry', { carry: row.carry, from: side(from) });
        }
        if (row.destGain > 0) {
          out.levelAlso = game.i18n.format('OMNIPRESENCE.cross.crossing.levelAlso', { to: side(to), destGain: row.destGain });
        }
      }
      if (out.isGained) {
        const kind = (other.snapshot.items ?? []).find(i => i.id === row.sourceItemId)?.kind;
        this.realItems[kind] ??= await CrossEngine.realItemOptions(kind);
        out.realItems = (this.realItems[kind] ?? []).map(o => ({ ...o, selected: o.uuid === out.createAs }));
      }
      return out;
    };
    const decorated = await Promise.all(rows.map(decorate));
    const group = name => decorated.filter(r => r.group === name);
    return {
      blocked, stale,
      linked: !!record && record.status === 'linked',
      otherWorld: other?.worldTitle ?? '',
      otherSystem: other?.system ?? '',
      progression: group('progression'),
      owed: group('owed'),
      items: group('items'),
      count: decorated.filter(r => r.ticked).length
    };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    // The window element survives re-renders, so attach once (a listener per render piled up).
    if (this._countListenerOn !== this.element) {
      this.element.addEventListener('change', () => this._refreshCount());
      this._countListenerOn = this.element;
    }
  }

  _refreshCount() {
    const n = this.element.querySelectorAll('input[data-tick]:checked').length;
    const label = this.element.querySelector('[data-action="apply"] .count');
    if (label) label.textContent = String(n);
  }

  /**
   * Read every row's tick, value and Create-as choice from the DOM into this.rowState.
   * Only what differs from the displayed rows' suggestions and defaults counts as
   * the GM's edit, so a later re-render with new suggestions does not keep old ones.
   */
  _readState() {
    const el = this.element;
    if (!el || !this.rowState) return;
    const read = { ticked: {}, values: {}, createAs: {} };
    for (const i of el.querySelectorAll('input[data-tick]')) read.ticked[i.dataset.tick] = i.checked;
    for (const i of el.querySelectorAll('input[data-value]')) read.values[i.dataset.value] = i.value;
    for (const s of el.querySelectorAll('select[data-create-as]')) read.createAs[s.dataset.createAs] = s.value;
    this.rowState = readRowState(this.rowState, this.prep?.rows ?? [], read);
  }

  _collect() {
    const el = this.element;
    const ticked = [...el.querySelectorAll('input[data-tick]:checked')].map(i => i.dataset.tick);
    const values = {};
    for (const i of el.querySelectorAll('input[data-value]')) values[i.dataset.value] = i.value;
    const createAs = {};
    for (const s of el.querySelectorAll('select[data-create-as]')) if (s.value) createAs[s.dataset.createAs] = s.value;
    return { ticked, values, createAs };
  }

  /** Disable every button while a crossing is being written. */
  _setBusy(busy) {
    this.busy = busy;
    for (const b of this.element?.querySelectorAll('button, a[data-action="dismiss"]') ?? []) {
      b.disabled = busy;
      b.classList.toggle('disabled', busy);
    }
  }

  async _apply(complete) {
    if (this.busy) return;
    this._setBusy(true);
    try {
      const { appliedCount } = await CrossEngine.applyCrossing(this.actor, { ...this._collect(), complete });
      ui.notifications.info(game.i18n.format('OMNIPRESENCE.cross.crossing.applied', { count: appliedCount }));
    } catch (err) {
      console.error('Omnipresence | crossing failed', err);
      ui.notifications.error(safeText(err.message));
    }
    this.close();
  }

  static _onApply() { return this._apply(false); }
  static _onApplyComplete() { return this._apply(true); }
  static _onCancel() { return this.close(); }

  static async _onDismiss(_event, target) {
    if (this.busy) return;
    this._readState();
    this._setBusy(true);
    try {
      await CrossEngine.applyCrossing(this.actor, { dismissed: [target.dataset.row] });
    } catch (err) {
      console.error('Omnipresence | dismiss failed', err);
      ui.notifications.error(safeText(err.message));
    }
    this.busy = false;
    this.render();
  }

  static _onOpenDashboard() {
    new OmnipresenceDashboard().render(true);
  }
}
