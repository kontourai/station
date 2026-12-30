import { useCallback, useEffect, useRef, useState } from 'react';
import {
  draftAwaitsPerson,
  draftStorage,
  joinDraftText,
  setAsideKeyPrefix,
  waitingDraftKeys,
} from '../../lib/personalDraft';

const PREFIX = 'station-room-draft:';
const MAX_DRAFT_LENGTH = 64_000;

function readRaw(key: string | undefined) {
  if (!key) return undefined;
  try {
    return draftStorage(key).getItem(PREFIX + key) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeRaw(key: string | undefined, value: string | undefined) {
  if (!key) return false;
  try {
    const kept = value && value.length <= MAX_DRAFT_LENGTH;
    if (kept) draftStorage(key).setItem(PREFIX + key, value);
    else draftStorage(key).removeItem(PREFIX + key);
    return Boolean(kept) || !value;
  } catch {
    // Storage refused: the draft stays in memory for this view.
    return false;
  }
}

/** What was typed after the message still being sent from the same box. */
const sinceKey = (key: string) => `${key.slice(0, -1)},"since"]`;

/** The words `saveWordsSince` kept for this box, if any. */
export function wordsSince(key: string | undefined): string {
  return key && !draftAwaitsPerson(key) ? (readRaw(sinceKey(key)) ?? '') : '';
}

/** Keeps them beside the box's draft, for its writer; '' drops them. */
export function saveWordsSince(key: string | undefined, words: string) {
  if (key && !draftAwaitsPerson(key)) writeRaw(sinceKey(key), words);
}

/** Whether these unsent words are saved in this tab under a confirmed person. */
export function roomDraftIsSaved(key: string | undefined, encoded: string) {
  return !draftAwaitsPerson(key) && readRaw(key) === encoded;
}

/**
 * A room's unsent draft of any shape, kept for this tab so it survives
 * switching rooms and reloading. `key` comes from `personalDraftKey`, which
 * decides whose it is. `decode` validates what storage returns; a value it
 * rejects reads as `empty`. `isEmpty` decides when to drop the entry. `join`
 * keeps both when words typed before the person was confirmed meet the draft
 * that person already had.
 */
export function useRoomDraftValue<T>(
  key: string | undefined,
  empty: T,
  codec: {
    encode(value: T): string;
    decode(raw: string): T | undefined;
    isEmpty(value: T): boolean;
    join(earlier: T, later: T): T;
  },
) {
  const readAt = useCallback(
    (at: string | undefined) => {
      const raw = readRaw(at);
      if (raw === undefined) return empty;
      try {
        return codec.decode(raw) ?? empty;
      } catch {
        return empty;
      }
    },
    [codec, empty],
  );
  const read = useCallback(
    (from: string | undefined) => {
      let draft = readAt(from);
      const prefix = setAsideKeyPrefix(from);
      const aside = prefix && `${prefix}0]`;
      const together = (earlier: T, later: T) =>
        codec.isEmpty(earlier) ? later : codec.join(earlier, later);
      const move = (value: T, source: string, target: string | undefined) => {
        const raw = codec.encode(value);
        // Never try one that is too long: that would drop what is there.
        if (raw.length > MAX_DRAFT_LENGTH) return false;
        if (writeRaw(target, raw)) writeRaw(source, undefined);
        return true;
      };
      // The person is confirmed: what they typed meanwhile becomes theirs.
      // Repeating this finds nothing left to move, so a render may do it.
      for (const waiting of waitingDraftKeys(from)) {
        const typed = readAt(waiting);
        if (codec.isEmpty(typed)) continue;
        const both = together(draft, typed);
        if (move(both, waiting, from)) draft = both;
        // Too long for one draft: the later is saved beside the earlier.
        else move(together(readAt(aside), typed), waiting, aside);
      }
      // Nothing left in the box: what was saved beside it comes next.
      const next = codec.isEmpty(draft) ? readAt(aside) : empty;
      if (aside && !codec.isEmpty(next) && move(next, aside, from)) return next;
      return draft;
    },
    [codec, empty, readAt],
  );
  const [draft, setDraftState] = useState(() => read(key));
  const loaded = useRef(key);
  // A different room reads its own draft instead of carrying this one over.
  useEffect(() => {
    if (loaded.current === key) return;
    loaded.current = key;
    setDraftState(read(key));
  }, [key, read]);
  // Sent or cleared: another of this person's drafts may be waiting its turn.
  useEffect(() => {
    if (loaded.current !== key || !codec.isEmpty(draft)) return;
    const next = read(key);
    if (!codec.isEmpty(next)) setDraftState(next);
  }, [key, draft, codec, read]);
  // A setter belongs to the key it was made for. Called after the view
  // moved to another key (a late acknowledgement from a thread the reader
  // left), it updates that key's own stored draft and leaves the active one
  // alone: the active draft is never written under a retired key (#4855).
  const setDraft = useCallback(
    (value: T | ((current: T) => T)) => {
      const apply = (current: T) =>
        typeof value === 'function'
          ? (value as (current: T) => T)(current)
          : value;
      if (loaded.current !== key) {
        const next = apply(readAt(key));
        writeRaw(key, codec.isEmpty(next) ? undefined : codec.encode(next));
        return;
      }
      setDraftState((current) => {
        const next = apply(current);
        writeRaw(key, codec.isEmpty(next) ? undefined : codec.encode(next));
        return next;
      });
    },
    [key, codec, readAt],
  );
  return [loaded.current === key ? draft : read(key), setDraft] as const;
}

const TEXT_CODEC = {
  encode: (value: string) => value,
  decode: (raw: string) => raw,
  isEmpty: (value: string) => !value,
  join: joinDraftText,
};

/** The unsent text of one room or thread (see `useRoomDraftValue`). */
export function useRoomDraft(key: string | undefined) {
  return useRoomDraftValue(key, '', TEXT_CODEC);
}
