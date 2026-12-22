import {
  type ReadMarkerTarget,
  readMarkerTargetKey,
} from '@kontourai/station-contracts/read-markers';
import { useMarkReadMutation } from '@kontourai/station-sdk';
import { useEffect, useRef, useState } from 'react';

// Each mark refreshes read summaries in every open client for this person.
const ROOM_MARK_INTERVAL_MS = 1_000;

function documentVisible() {
  return (
    typeof document === 'undefined' || document.visibilityState !== 'hidden'
  );
}

/**
 * Marks a room read through `version` while it is on screen (#3075, #4794).
 *
 * `version` is the version of the content actually shown (a Project room's
 * newest displayed message `seq`, from a history read that succeeded; a Task
 * room's `throughSeq`), so the mark can never run ahead of what was displayed. A
 * hidden tab marks nothing until it is visible again. Each version is sent
 * at most once per target on success. The server keeps the maximum, so a late mark
 * is harmless. The mutation invalidates every read-state query, which is
 * what clears the bold in the sidebar.
 */
export function useMarkRoomRead(
  target: ReadMarkerTarget | undefined,
  version: number | undefined,
  enabled = true,
) {
  const { mutate } = useMarkReadMutation();
  const sent = useRef(new Map<string, { version: number; at: number }>());
  const [visible, setVisible] = useState(documentVisible);
  useEffect(() => {
    const update = () => setVisible(documentVisible());
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  const key = target ? readMarkerTargetKey(target) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the target object is identified by its stable key.
  useEffect(() => {
    if (!enabled || !visible || !target || !key) return;
    if (version === undefined || !Number.isSafeInteger(version) || version <= 0)
      return;
    const last = sent.current.get(key);
    if (last && last.version >= version) return;
    const mark = () => {
      if (!documentVisible()) return;
      const entry = { version, at: performance.now() };
      sent.current.set(key, entry);
      mutate(
        { target, version },
        {
          // A failed mark is retried by the next version or visit.
          onError: () => {
            if (sent.current.get(key) === entry) sent.current.delete(key);
          },
        },
      );
    };
    // Mark the first visible version immediately. A burst replaces the pending
    // version without postponing its deadline. Never mark a room after leaving.
    const wait = last ? last.at + ROOM_MARK_INTERVAL_MS - performance.now() : 0;
    if (wait <= 0) return mark();
    const timer = window.setTimeout(mark, wait);
    return () => window.clearTimeout(timer);
  }, [enabled, visible, key, version, mutate]);
}
