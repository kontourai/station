import { useCallback, useSyncExternalStore } from 'react';
import { isRecord } from './isRecord';

/**
 * Which cards Home's one slot has already shown and the person closed.
 *
 * Home shows one card under the composer at a time (usage sharing, then the
 * offer to import Codex prompts, then the tip about apps), so each card needs
 * to remember that it was seen, or the slot would hand the same card back on
 * every visit. A closed card writes only here, on this device and for this
 * Station. It is not a Station setting and it never reaches the server, so
 * closing the usage-sharing card records no notice and makes no choice: what
 * Station may send is decided only by the choices that card saves.
 */
export type HomeCardId =
  | 'usage-sharing'
  /**
   * The usage-sharing card was closed once while its choice was unconfirmed:
   * it may come back one time. Holds the time of the close and the wording
   * revision it was closed for (`<ms>@<revision>`); the final close writes
   * `usage-sharing` instead.
   */
  | 'usage-sharing-later'
  | 'codex-import'
  | 'apps-tip'
  /**
   * Not a card: that a first Home was shown in this browser for this Station,
   * so the tip about apps can wait for the next visit.
   */
  | 'home-visited';

const STORAGE_KEY = 'station.home-cards.dismissed.v1';
/**
 * Where a namespace is kept. Without a verified authority there is no
 * namespace and no key: nothing is read from or written to the browser, so a
 * record made for one Station is never answered for another.
 */
const storageKey = (namespace: string) =>
  JSON.stringify([STORAGE_KEY, namespace]);
/** The page-lifetime record kept while no authority is verified. */
const UNVERIFIED = '';

/**
 * What each closed card was closed for: the usage-sharing card is closed for
 * the notice revision it showed, so changed wording shows it again; the other
 * cards have no revision.
 */
type Dismissals = Partial<Record<HomeCardId, string>>;

let version = 0;
const listeners = new Set<() => void>();
/**
 * What this page closed that the browser would not keep (no verified
 * authority, or storage that refuses the write). It is a fallback for a
 * failed write only: a newer record from another tab replaces it.
 */
const remembered = new Map<string, Dismissals>();

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key === null) {
    for (const key of [...remembered.keys()])
      if (key !== UNVERIFIED) remembered.delete(key);
    changed();
  } else if (event.key.startsWith(`["${STORAGE_KEY}",`)) {
    // Another tab wrote this record, so the browser keeps writes and its
    // answer is newer than anything this page could not store.
    remembered.delete(event.key);
    changed();
  }
}

function subscribe(listener: () => void) {
  if (!listeners.size) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener('storage', onStorage);
  };
}

function read(namespace: string | null): Dismissals {
  if (!namespace) return { ...remembered.get(UNVERIFIED) };
  const key = storageKey(namespace);
  const stored: Dismissals = {};
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(key) ?? '{}',
    );
    if (isRecord(parsed))
      for (const id of [
        'usage-sharing',
        'usage-sharing-later',
        'codex-import',
        'apps-tip',
        'home-visited',
      ] as const) {
        const revision = parsed[id];
        if (typeof revision === 'string') stored[id] = revision;
      }
  } catch {
    // Storage cannot be read: only what this page closed is known.
  }
  return { ...stored, ...remembered.get(key) };
}

function dismiss(namespace: string | null, id: HomeCardId, revision: string) {
  const next = { ...read(namespace), [id]: revision };
  if (!namespace) remembered.set(UNVERIFIED, next);
  else {
    const key = storageKey(namespace);
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
      remembered.delete(key);
    } catch {
      // Best-effort: a card that comes back is a nuisance, not a lost choice.
      remembered.set(key, next);
    }
  }
  changed();
}

/** Tests: module state and storage outlive a case, and each needs its own page. */
export function resetHomeCardDismissals(): void {
  remembered.clear();
  try {
    for (const key of Object.keys(window.localStorage))
      if (key.startsWith(`["${STORAGE_KEY}",`))
        window.localStorage.removeItem(key);
  } catch {
    // Nothing persisted, nothing to clear.
  }
  changed();
}

/**
 * The closed-card record for one authority namespace, re-read when any card
 * is closed in this tab or another one.
 */
export function useHomeCardDismissals(namespace: string | null) {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  const entries = read(namespace);
  return {
    /** Whether `id` was closed (for `revision`, where it has one). */
    isDismissed: (id: HomeCardId, revision = '') => entries[id] === revision,
    /**
     * When the usage-sharing card was closed for its one return, if it was
     * closed for this wording revision (epoch milliseconds).
     */
    returnScheduledAt: (revision: string): number | undefined => {
      const value = entries['usage-sharing-later'];
      if (value === undefined) return undefined;
      const split = value.indexOf('@');
      const closedAt = Number(value.slice(0, split));
      return split > 0 &&
        Number.isFinite(closedAt) &&
        value.slice(split + 1) === revision
        ? closedAt
        : undefined;
    },
    /** Close the usage-sharing card now and let it return once, later. */
    scheduleReturn: (revision: string, now: number) =>
      dismiss(namespace, 'usage-sharing-later', `${now}@${revision}`),
    dismiss: useCallback(
      (id: HomeCardId, revision = '') => dismiss(namespace, id, revision),
      [namespace],
    ),
  };
}
