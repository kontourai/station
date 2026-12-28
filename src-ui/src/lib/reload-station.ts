import { toastStore } from '../contexts/ToastContext';
import type { NeedsReload } from './startup-wait';

let question: ((go: () => void) => void) | undefined;

/** Lets the app ask in a window of its own; returns the function that ends it. */
export function askBeforeReload(ask: (go: () => void) => void): () => void {
  question = ask;
  return () => {
    if (question === ask) question = undefined;
  };
}

/**
 * The one reload that somebody presses. It always asks first: the button is
 * there because Station doesn't reload by itself. The app itself asks, as the
 * web view of a Mac or an iPhone never shows the browser's question.
 */
export function reloadStation() {
  const go = () => window.location.reload();
  if (question) return question(go);
  // Nothing of the app is there to ask, so the browser does where it can.
  window.addEventListener('beforeunload', (event) => event.preventDefault(), {
    once: true,
  });
  go();
}

/** Why only a reload helps; true for a page just opened from an old copy too. */
export const STATION_UPDATED = 'Station was updated. Reload to go on.';

/** The same, also for a file that is here but that the browser keeps refusing. */
export const whyReload = (needs: NeedsReload) =>
  needs === 'stuck' ? 'A reload brings it back.' : STATION_UPDATED;

/**
 * A file of this page is gone, because Station was updated. That is true for
 * the whole page and not only for the part that noticed it, and some parts show
 * nothing while they are missing. One notice, however many parts are gone.
 */
export function offerReload() {
  toastStore.upsert({
    id: 'page-outdated',
    message: STATION_UPDATED,
    duration: 0,
    actions: [
      { label: 'Reload Station', variant: 'primary', onClick: reloadStation },
    ],
  });
}
