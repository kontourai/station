import type { Notification } from '@kontourai/station-contracts/notification';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

/**
 * Up to when this device has shown "For you", for each Station and person. The
 * bell's dot goes once the list was seen; an entry itself stays new until it is
 * opened, on every device.
 */
const PREFIX = 'station.inbox.for-you-seen.v1';
const listeners = new Set<() => void>();
const seen = new Map<string, string>();

const keyOf = (scope: { apiBase: string; authorityKey: string }) =>
  JSON.stringify([PREFIX, scope.apiBase, scope.authorityKey]);

function read(key: string): string {
  const known = seen.get(key) ?? '';
  try {
    // Another window may have shown the list since.
    const stored = localStorage.getItem(key) ?? '';
    return stored > known ? stored : known;
  } catch {
    return known;
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
};

const newest = (items: readonly Notification[]) =>
  items
    .map(({ updatedAt }) => updatedAt)
    .sort()
    .at(-1) ?? '';

function remember(key: string, upTo: string) {
  if (upTo <= read(key)) return;
  seen.set(key, upTo);
  try {
    localStorage.setItem(key, upTo);
  } catch {
    // Without storage it is remembered until the app is closed.
  }
  for (const listener of listeners) listener();
}

/**
 * Remembers that these entries were seen, once their list is really in view:
 * in the bell it can lie below everything that needs the person. Returns the
 * list's `ref`, because it may be drawn only after its entries are known.
 */
export function useForYouSeen(items: readonly Notification[]) {
  const [list, setList] = useState<HTMLElement | null>(null);
  const scope = useHostRequestAuthorityScope();
  const key = scope && keyOf(scope);
  const upTo = newest(items);
  useEffect(() => {
    const first = list?.firstElementChild;
    if (!key || !upTo || !first) return;
    if (typeof IntersectionObserver === 'undefined') {
      remember(key, upTo);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting))
          remember(key, upTo);
      },
      { threshold: 0.5 },
    );
    observer.observe(first);
    return () => observer.disconnect();
  }, [key, upTo, list]);
  return setList;
}

/** Whether something is new here that no list has shown yet. */
export function useForYouUnseen(items: readonly Notification[]): boolean {
  const scope = useHostRequestAuthorityScope();
  const key = scope && keyOf(scope);
  const upTo = useSyncExternalStore(subscribe, () => (key ? read(key) : ''));
  return (
    newest(items.filter((item) => !readNotificationEnvelope(item)?.readAt)) >
    upTo
  );
}
