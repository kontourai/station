import type { CustomAppearance } from '@kontourai/station-contracts/custom-appearance';

// The shell can observe a preview without loading the CSS parser and painter
// on every plain Home visit. The controller owns all writes to this snapshot.
export interface CustomAppearanceSnapshot {
  active: CustomAppearance | null;
  previewing: CustomAppearance | null;
  safe: boolean;
  /** Custom CSS is in the cascade now (not suspended, not safe mode). */
  cssApplied: boolean;
  suspendedForDecision: boolean;
  version: number;
}

const listeners = new Set<() => void>();
let current: CustomAppearanceSnapshot = {
  active: null,
  previewing: null,
  safe: false,
  cssApplied: false,
  suspendedForDecision: false,
  version: 0,
};

export function getCustomAppearanceSnapshot() {
  return current;
}

export function publishPresentation(
  next: Omit<CustomAppearanceSnapshot, 'version'>,
) {
  current = { ...next, version: current.version + 1 };
  for (const listener of listeners) listener();
}

export function subscribePresentation(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
