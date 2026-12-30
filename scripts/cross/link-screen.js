import { CrossEngine } from './cross-engine.js';
import { extractSnapshot } from './systems/index.js';
import { getPairRules, destinationsFor } from './pair-rules.js';
import { buildLinkPlan, safeText } from './cross-logic.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const cap = s => String(s).charAt(0).toUpperCase() + String(s).slice(1);

/** Home half of the first crossing: choose the destination, edit scores, exclude items. */
export class LinkScreen extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: 'omnipresence-cross-link-{id}',
    classes: ['omnipresence', 'omnipresence-cross'],
    window: { title: 'OMNIPRESENCE.cross.link.title', resizable: true },
    position: { width: 520, height: 'auto' },
    actions: {
      confirm: this._onConfirm
    }
  };

  static PARTS = {
    main: { template: 'modules/omnipresence/templates/cross-link.hbs' }
  };

  constructor({ actor, ...options } = {}) {
    super({ ...options, id: `omnipresence-cross-link-${actor.id}` });
    this.actor = actor;
    this.awaySystem = destinationsFor(game.system.id)[0] ?? null;
  }

  async _prepareContext() {
    const snapshot = extractSnapshot(game.system.id, this.actor.toObject());
    const rules = getPairRules(game.system.id, this.awaySystem);
    const plan = rules
      ? buildLinkPlan({ snapshot, to: this.awaySystem, rules, overrides: CrossEngine.overrides() })
      : null;
    const none = game.i18n.localize('OMNIPRESENCE.cross.link.pickOne');
    return {
      actorName: this.actor.name,
      destinations: destinationsFor(game.system.id).map(id => ({ id, selected: id === this.awaySystem })),
      awaySystem: this.awaySystem,
      homeLevel: snapshot.level,
      plan,
      scores: plan ? Object.entries(plan.scores).map(([key, value]) => ({ key, label: cap(key), value })) : [],
      suggestions: plan ? [
        { label: game.i18n.localize('OMNIPRESENCE.cross.link.class'), value: plan.suggestions.className ?? none },
        { label: game.i18n.localize('OMNIPRESENCE.cross.link.origin'), value: plan.suggestions.origin ?? none },
        { label: game.i18n.localize('OMNIPRESENCE.cross.link.background'), value: plan.suggestions.background ?? none }
      ] : [],
      items: snapshot.items
    };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    this.element.querySelector('select[name="awaySystem"]')?.addEventListener('change', ev => {
      this.awaySystem = ev.target.value;
      this.render();
    });
  }

  static async _onConfirm() {
    const el = this.element;
    const scores = {};
    for (const input of el.querySelectorAll('input[data-score]')) {
      scores[input.dataset.score] = Number(input.value) || 0;
    }
    const excludedItemIds = [...el.querySelectorAll('input[name="exclude"]:checked')].map(i => i.value);
    try {
      await CrossEngine.startLink(this.actor, { awaySystem: this.awaySystem, excludedItemIds, scores });
    } catch (err) {
      console.error('Omnipresence | link failed', err);
      ui.notifications.error(safeText(err.message));
      return;
    }
    ui.notifications.info(game.i18n.format('OMNIPRESENCE.cross.link.done', {
      name: safeText(this.actor.name), system: safeText(this.awaySystem)
    }));
    this.close();
  }
}
