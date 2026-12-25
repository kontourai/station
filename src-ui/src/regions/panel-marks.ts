import { type ReactNode, useSyncExternalStore } from 'react';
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

let notice: ReactNode = null;

/** What the panels' buttons have to say just now, drawn beside them. */
export function setPanelNotice(next: ReactNode): void {
  notice = next;
  changed();
}

export function usePanelNotice(): ReactNode {
  return useSyncExternalStore(subscribe, () => notice);
}
