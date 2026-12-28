import { useCallback, useSyncExternalStore } from 'react';

/**
 * What a person typed into a Browser panel's address field and has not opened
 * yet. A panel is built anew when it moves, or comes back from behind another
 * tab, so the text lives here until the panel is closed. In memory only: an
 * address nobody opened is written nowhere.
 */
export interface KeptAddress {
  readonly text: string;
}

const panes = new Map<string, Map<string, KeptAddress>>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function changed() {
  for (const listener of [...listeners]) listener();
}

/** `owner` says whose text it is: the Station, the person and the page. */
export function useKeptAddress(
  paneKey: string,
  owner: readonly (string | undefined)[],
) {
  const field = JSON.stringify(owner);
  const kept = useSyncExternalStore(subscribe, () =>
    panes.get(paneKey)?.get(field),
  );
  const keep = useCallback(
    (text: string) => {
      const fields = panes.get(paneKey) ?? new Map<string, KeptAddress>();
      panes.set(paneKey, fields.set(field, { text }));
      changed();
    },
    [field, paneKey],
  );
  /** Given what was opened, text typed since then stays. */
  const drop = useCallback(
    (opened?: KeptAddress) => {
      const fields = panes.get(paneKey);
      if (!fields?.has(field) || (opened && fields.get(field) !== opened))
        return;
      fields.delete(field);
      changed();
    },
    [field, paneKey],
  );
  return { kept, keep, drop };
}

/** The panel is closed: nothing typed in it is left. */
export function forgetKeptAddresses(paneKey: string): void {
  if (panes.delete(paneKey)) changed();
}
