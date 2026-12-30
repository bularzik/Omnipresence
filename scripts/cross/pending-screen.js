import { CrossEngine } from './cross-engine.js';
import { CreateScreen } from './create-screen.js';
import { LinkStore } from './link-store.js';
import { pendingEntries, safeText } from './cross-logic.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Every linked character waiting to be created in this world, each with Create and Decline. */
export class PendingScreen extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: 'omnipresence-cross-pending',
    classes: ['omnipresence', 'omnipresence-cross'],
    window: { title: 'OMNIPRESENCE.cross.pending.title', resizable: true },
    position: { width: 460, height: 'auto' },
    actions: { create: this._onCreate, decline: this._onDecline, later: this._onLater }
  };

  static PARTS = {
    main: { template: 'modules/omnipresence/templates/cross-pending.hbs' }
  };

  async _prepareContext() {
    const records = await CrossEngine.pendingForThisSystem();
    return { entries: pendingEntries(records, game.system.id) };
  }

  static async _onCreate(_event, target) {
    try {
      const record = await LinkStore.get(target.dataset.pair);
      if (!record || record.status !== 'pending') {
        ui.notifications.warn(game.i18n.localize('OMNIPRESENCE.cross.create.claimed'));
        return this.render();
      }
      new CreateScreen({ record, onDone: () => this.render() }).render(true);
    } catch (err) {
      console.error('Omnipresence | could not open a pending character', err);
      ui.notifications.error(safeText(err.message));
    }
  }

  static async _onDecline(_event, target) {
    const pairId = target.dataset.pair;
    const name = target.dataset.name;
    const yes = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize('OMNIPRESENCE.cross.pending.declineTitle') },
      content: `<p>${game.i18n.format('OMNIPRESENCE.cross.pending.declineBody', { name: safeText(name) })}</p>`,
      rejectClose: false
    });
    if (!yes) return;
    try {
      const outcome = await CrossEngine.declinePending(pairId);
      if (outcome === 'created') ui.notifications.warn(game.i18n.localize('OMNIPRESENCE.cross.pending.alreadyCreated'));
    } catch (err) {
      console.error('Omnipresence | could not decline a pending character', err);
      ui.notifications.error(safeText(err.message));
    }
    this.render();
  }

  static _onLater() {
    return this.close();
  }
}
