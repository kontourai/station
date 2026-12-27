/**
 * Whether this browser's access to a Station is in doubt: the Station stopped
 * accepting it, or closed something it was allowed to read, without yet saying
 * why. `AccessDoubtGate` covers the workspace until the next answer.
 *
 * Each saved Station has its own doubt, so news about one never uncovers
 * another.
 *
 * A lost network, a restart or a waking laptop is not doubt. Those are outages,
 * and the connection banner owns them.
 */
export type AccessDoubt =
  | 'unknown'
  /** The account session ended; this browser's own approval still stands. */
  | 'account';

/** By connection. Doubt raised without one is about the Station on screen. */
const doubted = new Map<string, AccessDoubt>();
const ON_SCREEN = '';
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

export function raiseAccessDoubt(
  connectionId = ON_SCREEN,
  doubt: AccessDoubt = 'unknown',
): void {
  // A known reason outlasts later answers that give none.
  if (doubted.get(connectionId) === 'account') return;
  doubted.set(connectionId, doubt);
  notify();
}

/** Ends the doubt about the Station on screen, which this connection is. */
export function settleAccessDoubt(connectionId: string): void {
  doubted.delete(connectionId);
  doubted.delete(ON_SCREEN);
  notify();
}

export function subscribeAccessDoubt(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The doubt about the Station on screen, which this connection is. */
export function accessDoubt(connectionId: string): AccessDoubt | undefined {
  return doubted.get(connectionId) ?? doubted.get(ON_SCREEN);
}

/** The connection whose Station is on screen, as `AccessDoubtGate` knows it. */
let onScreen = ON_SCREEN;
/** News that somebody signed in or out elsewhere, still being looked into. */
const asking = new Set<object>();

export function showStation(connectionId: string): void {
  onScreen = connectionId;
  notify();
}

/** Until the returned function is called, it is open who is here. */
export function askWhoIsHere(): () => void {
  const question = {};
  asking.add(question);
  notify();
  return () => {
    if (asking.delete(question)) notify();
  };
}

/** Whom each connection's Station confirmed to be here, for as long as it holds. */
const confirmed = new Map<string, string>();

/** Until the returned function is called, every write names this person. */
export function confirmPerson(connectionId: string, id: string): () => void {
  confirmed.set(connectionId, id);
  return () => {
    confirmed.delete(connectionId);
  };
}

export const confirmedPerson = (connectionId: string) =>
  confirmed.get(connectionId);

/** Whom the Station on screen confirmed to be here, if anybody. */
export const whoIsHere = () => confirmed.get(onScreen);

/**
 * Whether nothing may go out by itself: it would go under the name of whoever
 * is signed in now, who may not be the person who wrote it. True from the first
 * news on, before the page is covered. Read it directly before each send.
 */
export function sendingHeld(): boolean {
  return asking.size > 0 || accessDoubt(onScreen) !== undefined;
}

/** Settles when it is the same person after all. For anyone else, never: the page starts over. */
export function whenSendingAllowed(): Promise<void> {
  if (!sendingHeld()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = subscribeAccessDoubt(() => {
      if (sendingHeld()) return;
      stop();
      resolve();
    });
  });
}
