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
  | 'codex-import'
  | 'apps-tip'
  /**
   * Not a card: that a first Home was shown in this browser for this Station,
   * so the tip about apps can wait for the next visit.
   */
  | 'home-visited';

const STORAGE_KEY = 'station.home-cards.dismissed.v1';
const storageKey = (namespace?: string | null) =>
  namespace ? JSON.stringify([STORAGE_KEY, namespace]) : STORAGE_KEY;

/**
 * What each closed card was closed for: the usage-sharing card is closed for
 * the notice revision it showed, so changed wording shows it again; the other
 * cards have no revision.
 */
type Dismissals = Partial<Record<HomeCardId, string>>;

let version = 0;
const listeners = new Set<() => void>();
/** The page-lifetime half: covers storage that is missing or refuses writes. */
const remembered = new Map<string, Dismissals>();

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (
    event.key === null ||
    event.key === STORAGE_KEY ||
    event.key.startsWith(`["${STORAGE_KEY}",`)
  )
    changed();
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
  const stored: Dismissals = {};
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(storageKey(namespace)) ?? '{}',
    );
    if (isRecord(parsed))
      for (const id of [
        'usage-sharing',
        'codex-import',
        'apps-tip',
        'home-visited',
      ] as const) {
        const revision = parsed[id];
        if (typeof revision === 'string') stored[id] = revision;
      }
  } catch {
    // No storage: the page-lifetime record below still covers this session.
  }
  return { ...stored, ...remembered.get(storageKey(namespace)) };
}

function dismiss(namespace: string | null, id: HomeCardId, revision: string) {
  const key = storageKey(namespace);
  const next = { ...read(namespace), [id]: revision };
  remembered.set(key, next);
  try {
    window.localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // Best-effort: a card that comes back is a nuisance, not a lost choice.
  }
  changed();
}

/** Tests: module state and storage outlive a case, and each needs its own page. */
export function resetHomeCardDismissals(): void {
  remembered.clear();
  try {
    for (const key of Object.keys(window.localStorage))
      if (key === STORAGE_KEY || key.startsWith(`["${STORAGE_KEY}",`))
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
    dismiss: useCallback(
      (id: HomeCardId, revision = '') => dismiss(namespace, id, revision),
      [namespace],
    ),
  };
}
