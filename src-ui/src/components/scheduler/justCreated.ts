import { useEffect, useSyncExternalStore } from 'react';

/**
 * Which automation was just created, for as long as the person stays on the
 * Automations page. The dialog that created it closes on success, so the list
 * it leaves behind has no other way to know; this is the one fact they share.
 *
 * A row is one provider's job of one name, so the mark is both: another
 * provider's job with the same name is not the row that was made. There is no
 * timer. The mark ends when the person leaves the page, and a create made while
 * no Automations page is open is not remembered for a later visit.
 */
export interface CreatedAutomation {
  provider: string;
  name: string;
}

let current: CreatedAutomation | null = null;
let pages = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Marks an automation as just created, if an Automations page is open. */
export function noteJustCreated(created: CreatedAutomation): void {
  if (pages === 0) return;
  current = { provider: created.provider, name: created.name };
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The automation created since the person arrived on this page, if any. */
export function useJustCreated(): CreatedAutomation | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

/**
 * The Automations page says it is open. Leaving it ends the mark, so coming
 * back does not show a row as new that was made on an earlier visit.
 */
export function useJustCreatedPage(): void {
  useEffect(() => {
    pages += 1;
    return () => {
      pages -= 1;
      if (pages === 0 && current) {
        current = null;
        emit();
      }
    };
  }, []);
}
