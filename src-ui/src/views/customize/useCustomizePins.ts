import { CUSTOMIZE_PINS_MAX } from '@kontourai/station-contracts/account-preferences';
import { useMemo } from 'react';
import {
  APP_DESTINATION_REGISTRY,
  type CustomizeNavEntry,
  customizeItemForView,
} from '../../app-shell/destination-registry';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import type { NavigationView } from '../../types';

const NO_PINS: readonly string[] = [];

/** Why pins cannot be changed, for each state that stops it. */
const REASONS = {
  device:
    "Pins are saved to your account, and this device isn't signed in to one.",
  error:
    "Couldn't load your account preferences, so pins can't be changed right now.",
  loading: 'Loading your account preferences.',
  unsupported: "This Station can't save pins yet.",
  full: `You can pin up to ${CUSTOMIZE_PINS_MAX} items. Unpin one to pin this.`,
} as const;

export interface CustomizePins {
  /** The pinned Customize items, in sidebar order, that this Station offers. */
  pinned: readonly CustomizeNavEntry[];
  isPinned: (id: string) => boolean;
  /**
   * Whether pins can be changed at all, and if not why: no signed-in person,
   * preferences that did not load, or a Station too old to store them.
   * `null` when they can.
   */
  unavailableReason: string | null;
  /** Why this item cannot be pinned now (the above, or a full list), or `null`. */
  pinBlockedReason: (id: string) => string | null;
  pin: (id: string) => void;
  unpin: (id: string) => void;
  /** Swap a pinned item with the pinned item above or below it. */
  move: (id: string, direction: 'up' | 'down') => void;
}

/**
 * The Customize items pinned to the sidebar (`navigation-08` change 5,
 * `navigation-09`). The list is the person's own, saved with their account
 * preferences.
 *
 * Every change is one operation (pin, unpin, swap with a neighbour) that the
 * Station applies to the list it holds, never the list this device last read:
 * a second device that has not caught up changes only the item it names and
 * cannot erase what the first did. The shown list is the optimistic
 * projection, so two quick presses compose.
 *
 * An id this Station does not offer (a newer client pinned an item this one
 * lacks) is not listed but is kept: a move swaps only items that are shown,
 * and the Station keeps the rest where they are.
 */
export function useCustomizePins(): CustomizePins {
  const account = useAccountPreferences();
  const flags = useSurfaceVisibilityFlags();
  const list =
    account.status === 'account'
      ? account.data?.values.customizePins
      : undefined;
  const stored = list ?? NO_PINS;
  const pinned = useMemo(
    () => APP_DESTINATION_REGISTRY.resolveCustomizePins(stored, flags),
    [stored, flags],
  );
  // A Station that stores pins always answers with the list; an older one
  // leaves it out, and refuses the write.
  const unavailableReason =
    account.status === 'account'
      ? list === undefined || account.pinsRefused
        ? REASONS.unsupported
        : null
      : REASONS[
          account.status === 'device'
            ? 'device'
            : account.status === 'error'
              ? 'error'
              : 'loading'
        ];
  const { save } = account;
  const isPinned = (id: string) => pinned.some((entry) => entry.id === id);
  return {
    pinned,
    isPinned,
    unavailableReason,
    pinBlockedReason: (id) =>
      unavailableReason ??
      (stored.length >= CUSTOMIZE_PINS_MAX && !stored.includes(id)
        ? REASONS.full
        : null),
    pin: (id) => {
      if (unavailableReason || stored.includes(id)) return;
      if (stored.length >= CUSTOMIZE_PINS_MAX) return;
      save({ customizePinOp: { op: 'pin', id } });
    },
    unpin: (id) => {
      if (!unavailableReason) save({ customizePinOp: { op: 'unpin', id } });
    },
    move: (id, direction) => {
      if (unavailableReason) return;
      const shown = pinned.map((entry) => entry.id);
      const at = shown.indexOf(id);
      // Up means "immediately before the item above", down "immediately after
      // the item below": the order the person meant, so a device that is behind
      // and repeats a move another device made changes nothing.
      const over =
        at < 0 ? undefined : shown[at + (direction === 'up' ? -1 : 1)];
      if (over)
        save({
          customizePinOp: {
            op: 'move',
            id,
            place: direction === 'up' ? 'before' : 'after',
            over,
          },
        });
    },
  };
}

/**
 * Whether the sidebar's Customize button is the current page. It is on the
 * landing and on an item's page, except while that item has a pinned row of
 * its own: that row is then the current one, and exactly one row says so.
 */
export function useCustomizeButtonCurrent(view: NavigationView): boolean {
  const { isPinned } = useCustomizePins();
  const item = customizeItemForView(view);
  return item !== null && !isPinned(item);
}
