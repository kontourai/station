import { onlineManager } from '@tanstack/react-query';

/**
 * Whether what this page shows can be fresh. "Offline" needs both: the browser
 * has no network, and the Station in use doesn't answer. A Station on this
 * computer, or behind a VPN the browser doesn't see, goes on answering without
 * the internet; its lists must neither stop asking nor call themselves offline.
 *
 * React Query's manager holds the one answer, so that a paused read and the
 * words beside a list can never disagree. The Station's part comes from the
 * same state as the Station button.
 */
let browserOnline = true;
// Until the button says "Offline" the Station counts as answering: a page that
// starts without a network asks it first.
let stationAnswers = true;
const holds = new Set<symbol>();
const answerListeners = new Set<() => void>();

const publish = () =>
  onlineManager.setOnline(
    holds.size === 0 && (browserOnline || stationAnswers),
  );

/** Called once, before the first read. */
export function followStationOnline() {
  onlineManager.setEventListener(() => {
    const look = () => {
      browserOnline = navigator.onLine !== false;
      publish();
    };
    look();
    window.addEventListener('online', look);
    window.addEventListener('offline', look);
    return () => {
      window.removeEventListener('online', look);
      window.removeEventListener('offline', look);
    };
  });
}

/** What the Station button knows: false once it says "Offline". */
export function publishStationAnswers(answers: boolean) {
  if (answers === stationAnswers) return;
  stationAnswers = answers;
  publish();
  for (const listener of answerListeners) listener();
}

export const subscribeStationAnswers = (listener: () => void) => {
  answerListeners.add(listener);
  return () => void answerListeners.delete(listener);
};
export const doesStationAnswer = () => stationAnswers;

/**
 * Whether a write is worth trying now: not where the browser has no network
 * and the Station doesn't answer either. Unlike the manager's answer it doesn't
 * change while reads are held.
 */
export function mayReachStation(): boolean {
  return navigator.onLine !== false || stationAnswers;
}

/** Pauses background reads until the returned function is called. */
export function holdStationReads(): () => void {
  const hold = Symbol('hold');
  holds.add(hold);
  publish();
  return () => {
    if (holds.delete(hold)) publish();
  };
}
