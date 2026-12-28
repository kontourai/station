import { useEffect, useRef, useState } from 'react';
import type { HomeLifecycleLabel } from '../../utils/lifecycle-priority';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { memoryOf } from '../../views/home/remembered-state';

/**
 * How long a chat must have stopped before the list shows it. The inbox
 * groups and sorts by lifecycle, so a turn that reads idle for a moment while
 * a reconnect catches up, or while a snapshot and a live event disagree, would
 * move its row out of Running and back. Held, that never reaches the screen.
 */
export const LIFECYCLE_HOLD_MS = 1_200;

/** A state that asks the person to act never waits to appear. */
const IMMEDIATE = new Set<HomeLifecycleLabel>(['Needs attention', 'Failed']);

interface Held {
  shown: HomeLifecycleLabel;
  /** Whether Station has said how this row stands, or only this device. */
  known: boolean;
  /** Shown from this device's memory, which Station's word replaces. */
  fromMemory: boolean;
  pending?: HomeLifecycleLabel;
  pendingSince?: number;
}

/**
 * The items with each row held in `Running` through a brief pause (see
 * `LIFECYCLE_HOLD_MS`). Only the way out is held: a chat somebody has just
 * written to says at once that it works, and every other change shows at once
 * too. Rows that are not being held keep their identity, and when nothing is
 * held the input array itself is returned, so memoized grouping downstream is
 * undisturbed.
 */
export function useHeldLifecycles(
  items: HomeWorkItem[],
  holdMs = LIFECYCLE_HOLD_MS,
): HomeWorkItem[] {
  const held = useRef(new Map<string, Held>());
  const [, setWake] = useState(0);
  const now = Date.now();
  let nextDue: number | undefined;
  let changed = false;
  const seen = new Set<string>();
  const result = items.map((item) => {
    seen.add(item.id);
    const actual = item.lifecycleLabel;
    // Station's answer brings its session; until then a chat is this device's
    // saved one, which reads as resting whatever it is doing.
    const fromMemory = memoryOf(item) !== undefined;
    const known = item.orchestrationThreadId !== undefined;
    const entry = held.current.get(item.id);
    if (
      !entry ||
      entry.shown !== 'Running' ||
      actual === 'Running' ||
      IMMEDIATE.has(actual) ||
      // After a reload nothing is on screen yet that could flicker: Station's
      // first word replaces what this device remembered.
      (known && !entry.known && entry.fromMemory)
    ) {
      held.current.set(item.id, { shown: actual, known, fromMemory });
      return item;
    }
    entry.known = known;
    if (entry.pending !== actual) {
      entry.pending = actual;
      entry.pendingSince = now;
    }
    const due = (entry.pendingSince ?? now) + holdMs;
    if (now >= due) {
      held.current.set(item.id, { shown: actual, known, fromMemory });
      return item;
    }
    nextDue = nextDue === undefined ? due : Math.min(nextDue, due);
    changed = true;
    return { ...item, lifecycleLabel: entry.shown };
  });
  for (const id of held.current.keys()) {
    if (!seen.has(id)) held.current.delete(id);
  }

  useEffect(() => {
    if (nextDue === undefined) return;
    const timer = setTimeout(
      () => setWake((tick) => tick + 1),
      Math.max(0, nextDue - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [nextDue]);

  return changed ? result : items;
}
