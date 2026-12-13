/**
 * first-run-store — where the unpaired sample workspace's walkthrough got to on
 * this device.
 *
 * Module-singleton over `deviceSettingsStore`: `getSnapshot` reads the device
 * store live on every call (so an import or a cross-tab change is never stale)
 * and the constructor forwards the device store's own notifications to this
 * store's subscribers.
 *
 * Home no longer has a first-run chapter or a tour: the setup wizard, the
 * launcher and the coachmark tour were replaced by what Station found on the
 * computer. Only the sample workspace a phone can open before it is paired
 * still records its step here, until that screen is reworked.
 */

import type {
  FirstRunChapter,
  FirstRunProgress,
} from '@kontourai/station-contracts/device-settings';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { FIRST_RUN_TOUR_STEPS } from './tour-steps';

type Listener = () => void;

class FirstRunStore {
  private listeners = new Set<Listener>();

  constructor() {
    deviceSettingsStore.subscribe(() => this.notify());
  }

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): FirstRunProgress =>
    deviceSettingsStore.get('firstRunProgress');

  /** Move to a chapter, clearing any tour position that no longer applies. */
  enterChapter = (chapter: FirstRunChapter) => {
    const current = this.getSnapshot();
    if (current.chapter === chapter && chapter !== 'tour') return;
    deviceSettingsStore.set('firstRunProgress', { chapter });
  };

  /** Record the step the person is looking at, so leaving resumes here. */
  recordTourStep = (stepId: string) => {
    const current = this.getSnapshot();
    if (current.chapter === 'tour' && current.tourStepId === stepId) return;
    deviceSettingsStore.set('firstRunProgress', {
      chapter: 'tour',
      tourStepId: stepId,
    });
  };

  /** The walkthrough is over: it finished or its Skip action retired it. */
  finish = () => {
    const current = this.getSnapshot();
    const lastStepId = FIRST_RUN_TOUR_STEPS[FIRST_RUN_TOUR_STEPS.length - 1].id;
    if (current.chapter === 'done') return;
    deviceSettingsStore.set('firstRunProgress', {
      chapter: 'done',
      tourStepId: current.tourStepId ?? lastStepId,
    });
  };

  reset = () => {
    deviceSettingsStore.reset('firstRunProgress');
  };

  private notify() {
    this.listeners.forEach((listener) => listener());
  }
}

export const firstRunStore = new FirstRunStore();
