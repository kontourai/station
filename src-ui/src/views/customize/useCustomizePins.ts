import {
  CUSTOMIZE_PINS_MAX,
  type CustomizePinOp,
} from '@kontourai/station-contracts/account-preferences';
import { useMemo } from 'react';
import {
  APP_DESTINATION_REGISTRY,
  type CustomizeNavEntry,
  customizeItemForView,
} from '../../app-shell/destination-registry';
import { getPathForView } from '../../app-shell/routing';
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

export type SidebarPin = Pick<CustomizeNavEntry, 'id' | 'route' | 'label'> & {
  orbitId?: string;
};

export const orbitPinId = (id: string) => `orbit-${id}`;

export interface CustomizePins {
  /** The pinned Customize items, in sidebar order, that this Station offers. */
  pinned: readonly SidebarPin[];
  isPinned: (id: string) => boolean;
  /**
   * Whether pins can be changed at all, and if not why: no signed-in person,
   * preferences that did not load, or a Station too old to store them.
   * `null` when they can.
   */
  unavailableReason: string | null;
  /** Why this item cannot be pinned now (the above, or a full list), or `null`. */
  pinBlockedReason: (id: string) => string | null;
  /**
   * Each change answers whether it was sent. One that cannot run (pins are
   * unavailable, the item is already pinned, the list is full, there is no
   * neighbour) answers `false` and does nothing: no write, no optimistic
   * change. `onSaved` runs once the Station confirms the write, never if it
   * fails, so a caller says "unpinned" only when it was.
   */
  pin: (id: string, onSaved?: () => void) => boolean;
  unpin: (id: string, onSaved?: () => void) => boolean;
  /** Place a pinned item immediately before the one above it, or after the one below. */
  move: (id: string, direction: 'up' | 'down', onSaved?: () => void) => boolean;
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
  const pinned = useMemo<readonly SidebarPin[]>(() => {
    const entries = APP_DESTINATION_REGISTRY.resolveCustomizePins(
      stored,
      flags,
    );
    if (!flags.has('standing-agents')) return entries;
    // Preferences store only opaque ids. Resolve names from this person's
    // current Station inventory in the lazy sidebar, never from a saved label.
    const pins = new Map<string, SidebarPin>(
      entries.map((entry) => [entry.id, entry]),
    );
    for (const id of stored) {
      const orbitId =
        /^orbit-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.exec(id)?.[1];
      if (!orbitId) continue;
      const route = getPathForView({ type: 'standing-agents', orbitId });
      if (route)
        pins.set(id, { id, orbitId, route, label: 'Orbit agent unavailable' });
    }
    return [...new Set(stored)].flatMap((id) => pins.get(id) ?? []);
  }, [stored, flags]);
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
  const send = (change: CustomizePinOp, onSaved?: () => void) => {
    save({ customizePinOp: change }, false, (saved) => {
      if (saved) onSaved?.();
    });
    return true;
  };
  return {
    pinned,
    isPinned,
    unavailableReason,
    pinBlockedReason: (id) =>
      unavailableReason ??
      (stored.length >= CUSTOMIZE_PINS_MAX && !stored.includes(id)
        ? REASONS.full
        : null),
    pin: (id, onSaved) => {
      if (unavailableReason || stored.includes(id)) return false;
      if (stored.length >= CUSTOMIZE_PINS_MAX) return false;
      return send({ op: 'pin', id }, onSaved);
    },
    unpin: (id, onSaved) => {
      if (unavailableReason) return false;
      return send({ op: 'unpin', id }, onSaved);
    },
    move: (id, direction, onSaved) => {
      if (unavailableReason) return false;
      const shown = pinned.map((entry) => entry.id);
      const at = shown.indexOf(id);
      // Up means "immediately before the item above", down "immediately after
      // the item below": the order the person meant, so a device that is behind
      // and repeats a move another device made changes nothing.
      const over =
        at < 0 ? undefined : shown[at + (direction === 'up' ? -1 : 1)];
      if (!over) return false;
      return send(
        {
          op: 'move',
          id,
          place: direction === 'up' ? 'before' : 'after',
          over,
        },
        onSaved,
      );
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
