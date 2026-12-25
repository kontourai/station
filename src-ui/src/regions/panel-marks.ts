import { useSyncExternalStore } from 'react';
import type { DockRegionId } from './region-model';

/** What a panel says on its toolbar button while it is closed. */
export interface PanelWork {
  /** Something in it waits for the person. */
  needsYou: boolean;
  /** How many chats are working. */
  working: number;
}

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const changed = () => {
  for (const listener of listeners) listener();
};

/** A mounted panel reports for itself and clears on the way out. */
let work: ReadonlyMap<DockRegionId, PanelWork> = new Map();

export function reportPanelWork(
  region: DockRegionId,
  next: PanelWork | null,
): void {
  const before = work.get(region);
  if (
    (before?.needsYou ?? false) === (next?.needsYou ?? false) &&
    (before?.working ?? 0) === (next?.working ?? 0)
  )
    return;
  const all = new Map(work);
  if (next) all.set(region, next);
  else all.delete(region);
  work = all;
  changed();
}

export function usePanelWork(): ReadonlyMap<DockRegionId, PanelWork> {
  return useSyncExternalStore(subscribe, () => work);
}

/** Counts how often the closed bar was hidden from its own menu. */
let barHidden = 0;

/** Its toolbar button then says, once, where the panel opens now. */
export function announcePanelBarHidden(): void {
  barHidden += 1;
  changed();
}

export function usePanelBarHidden(): number {
  return useSyncExternalStore(subscribe, () => barHidden);
}
