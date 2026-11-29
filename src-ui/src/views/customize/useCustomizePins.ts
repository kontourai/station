import { useMemo } from 'react';
import {
  APP_DESTINATION_REGISTRY,
  type CustomizeNavEntry,
} from '../../app-shell/destination-registry';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';

const NO_PINS: readonly string[] = [];

export interface CustomizePins {
  /**
   * Whether this person's pins can be read and saved. They are a saved
   * preference of the signed-in person, so a device with no person has none.
   */
  available: boolean;
  /** The pinned Customize items, in sidebar order, that this Station offers. */
  pinned: readonly CustomizeNavEntry[];
  isPinned: (id: string) => boolean;
  pin: (id: string) => void;
  unpin: (id: string) => void;
  /** Swap a pinned item with the pinned item above or below it. */
  move: (id: string, direction: 'up' | 'down') => void;
}

/**
 * The Customize items pinned to the sidebar (`navigation-08` change 5,
 * `navigation-09`). The list is the person's own, saved with their account
 * preferences and replaced whole on every change.
 *
 * It reads the optimistic projection, so two quick presses compose. An id
 * this Station does not offer (a newer client pinned an item this one lacks)
 * is not listed but is kept: every change edits the stored list and moves
 * only among the items shown, so it never drops what it cannot show.
 */
export function useCustomizePins(): CustomizePins {
  const account = useAccountPreferences();
  const flags = useSurfaceVisibilityFlags();
  const available = account.status === 'account';
  const stored =
    (available ? account.data?.values.customizePins : undefined) ?? NO_PINS;
  const pinned = useMemo(
    () => APP_DESTINATION_REGISTRY.resolveCustomizePins(stored, flags),
    [stored, flags],
  );
  const { save } = account;
  const write = (next: readonly string[]) => {
    if (available) save({ customizePins: next.length > 0 ? [...next] : null });
  };
  return {
    available,
    pinned,
    isPinned: (id) => pinned.some((entry) => entry.id === id),
    pin: (id) => {
      if (!stored.includes(id)) write([...stored, id]);
    },
    unpin: (id) => write(stored.filter((candidate) => candidate !== id)),
    move: (id, direction) => {
      const shown = pinned.map((entry) => entry.id);
      const at = shown.indexOf(id);
      const neighbour =
        at < 0 ? undefined : shown[at + (direction === 'up' ? -1 : 1)];
      if (!neighbour) return;
      const next = [...stored];
      const from = next.indexOf(id);
      const to = next.indexOf(neighbour);
      [next[from], next[to]] = [next[to], next[from]];
      write(next);
    },
  };
}
