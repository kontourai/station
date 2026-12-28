import { useSyncExternalStore } from 'react';
import type { ApprovalMode } from '../utils/approvalMode';
import type { NewChatStartSelection, StartAutopilot } from './newChatIntent';

/** Why a Start that waited for Station did not happen. */
export type WaitEnd = 'cannot' | 'late' | 'closed';

export interface PressedAgent {
  slug: string;
  /** As the box showed it, if it knew. */
  name?: string;
}

/** The Station a start waits for, as far as this page knows it by now. */
export interface WaitingStation {
  /** Empty while no connection is there. */
  address: string;
  /** The verified authority; null until Station has answered. */
  namespace: string | null;
}

/**
 * A Start pressed on Home (or a Project's page) before Station was ready,
 * whose page was left meanwhile. It goes on without that page; coming back
 * takes it up again, and so does one that ended: its message is still there.
 */
export interface WaitingStart {
  station: WaitingStation;
  projectSlug?: string;
  text: string;
  files: File[];
  /** Files do not outlive their window; their names say what is gone. */
  lostFiles?: string[];
  approvalPick?: ApprovalMode;
  autopilot?: StartAutopilot;
  workspaceMode?: NewChatStartSelection['workspaceMode'];
  /** From a closed window, whose choices are not in this page's memory. */
  selection?: NewChatStartSelection;
  /** The Agent the box named when Start was pressed, if it knew one. */
  agent?: PressedAgent;
  /** Where its text is kept for a closed window. */
  textKey?: string;
  /** When Start was pressed; absent once it ended. */
  since?: number;
  ended?: WaitEnd;
}

/** The authority says which Station it is; before that, its address does. */
export function sameStation(a: WaitingStation, b: WaitingStation) {
  return a.namespace && b.namespace
    ? a.namespace === b.namespace
    : !a.address || !b.address || a.address === b.address;
}

let left: readonly WaitingStart[] = [];
/** Being started right now: nobody may take it up and start it again. */
const claimed = new WeakSet<WaitingStart>();
const listeners = new Set<() => void>();
function set(next: readonly WaitingStart[]) {
  left = next;
  for (const listener of listeners) listener();
}

export function claimWaitingStart(start: WaitingStart) {
  claimed.add(start);
}

export function leaveWaitingStart(start: WaitingStart) {
  set([...left, start]);
}

/** The page is back: what waits for it, or ended meanwhile, is its own again. */
export function takeWaitingStart(
  station: WaitingStation,
  projectSlug?: string,
): WaitingStart | undefined {
  const found = left.find(
    (start) =>
      start.projectSlug === projectSlug && sameStation(start.station, station),
  );
  if (!found || claimed.has(found)) return undefined;
  removeWaitingStart(found);
  return found;
}

export function removeWaitingStart(start: WaitingStart) {
  if (left.includes(start)) set(left.filter((entry) => entry !== start));
}

/** It did not start: the message stays for the page it was written on. */
export function endWaitingStart(start: WaitingStart, ended: WaitEnd) {
  if (!left.includes(start)) return;
  const { since: _since, ...rest } = start;
  set(left.map((entry) => (entry === start ? { ...rest, ended } : entry)));
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const snapshot = () => left;

export function useLeftWaitingStarts() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Test seam: a fresh page. */
export function resetWaitingStartsForTests() {
  set([]);
}
