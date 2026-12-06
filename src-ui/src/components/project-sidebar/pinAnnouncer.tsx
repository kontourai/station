import { useSyncExternalStore } from 'react';

let message = '';
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Say what happened to a pinned item ("Tools unpinned", "Engines moved to
 * position 1 of 2") through the sidebar's own live region. That region is
 * always mounted, so the words still reach assistive technology when the
 * change removed the last pinned row, or came from the item's page header,
 * and the list that made them is gone.
 */
export function announcePin(text: string) {
  // The same words twice in a row still change the region, so they are said.
  message = text === message ? `${text} ` : text;
  for (const listener of listeners) listener();
}

/** The sidebar's pin announcements, one polite region for every source. */
export function PinAnnouncer() {
  const text = useSyncExternalStore(
    subscribe,
    () => message,
    () => '',
  );
  return (
    <span
      role="status"
      aria-live="polite"
      className="sidebar__reorder-status"
      data-pin-announcer=""
    >
      {text}
    </span>
  );
}
