import {
  REQUIRED_SLOT_DEFAULTS,
  type RequiredSlot,
} from '@kontourai/station-contracts/required-slots';

export interface RequiredSlotFailure {
  slot: RequiredSlot;
  defaultFiller: string;
  reason: 'unavailable';
}

const listeners = new Set<(failure: RequiredSlotFailure) => void>();

/** Selection diagnostics carry no shell recovery authority. */
export function subscribeRequiredSlotFailures(
  listener: (failure: RequiredSlotFailure) => void,
) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reportRequiredSlotFailure(slot: RequiredSlot) {
  for (const listener of listeners) {
    try {
      listener({
        slot,
        defaultFiller: REQUIRED_SLOT_DEFAULTS[slot],
        reason: 'unavailable',
      });
    } catch {
      // A diagnostic subscriber must not interrupt the pane's recovery UI.
    }
  }
}
