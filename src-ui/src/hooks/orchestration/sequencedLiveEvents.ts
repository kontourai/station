import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';

type SequencedLiveEvent = { sequence: number; event: CanonicalRuntimeEvent };
type Partition = {
  events: readonly SequencedLiveEvent[];
  truncatedThrough: number;
  /** Cursor of the newest stream snapshot: nothing at or below it came live. */
  liveFloor: number;
  listeners: Set<() => void>;
};

const EMPTY: readonly SequencedLiveEvent[] = [];
const MAX_EVENTS_PER_STATION = 2_048;
const partitions = new Map<string, Partition>();

function partitionFor(apiBase: string): Partition {
  let partition = partitions.get(apiBase);
  if (!partition) {
    partition = {
      events: EMPTY,
      truncatedThrough: 0,
      liveFloor: 0,
      listeners: new Set(),
    };
    partitions.set(apiBase, partition);
  }
  return partition;
}

export function clearSequencedLiveEvents(apiBase: string): void {
  const partition = partitions.get(apiBase);
  if (!partition) return;
  partition.events = EMPTY;
  partition.truncatedThrough = 0;
  partition.liveFloor = 0;
  notifyTranscriptReaders(apiBase);
}

export function readSequencedLiveTruncation(apiBase: string): number {
  return partitions.get(apiBase)?.truncatedThrough ?? 0;
}

export function readSequencedLiveFloor(apiBase: string): number {
  return partitions.get(apiBase)?.liveFloor ?? 0;
}

/**
 * A stream snapshot delivers no events: only what follows its cursor arrives
 * live, and everything at or below it is left to a window read. Record that
 * cursor so a reader can tell a window served before it (see
 * `useActiveChatTranscript`).
 *
 * This is the Station's head, not a conversation's, so it is deliberately not
 * folded into `truncatedThrough`: a window's watermark is its own
 * conversation's newest event, which for a conversation at rest stays below
 * this value for good.
 */
export function raiseSequencedLiveFloor(
  apiBase: string,
  sequence: number | undefined,
): void {
  if (sequence === undefined) return;
  const partition = partitionFor(apiBase);
  if (sequence <= partition.liveFloor) return;
  partition.liveFloor = sequence;
  notifyTranscriptReaders(apiBase);
}

export function notifyTranscriptReaders(
  apiBase: string,
  discarded?: ReadonlySet<string>,
): void {
  const partition = partitions.get(apiBase);
  if (!partition) return;
  // A parked stream can retain frames after losing authority. Dropping a
  // batch must not reveal it through the transcript when the buffer empties.
  if (discarded?.size)
    partition.events = partition.events.filter(
      ({ event }) => !discarded.has(event.eventId),
    );
  for (const listener of partition.listeners) listener();
}

/** Test isolation for separate document lifetimes in one module process. */
export function resetSequencedLiveEventsForTests(): void {
  partitions.clear();
}

export function readSequencedLiveEvents(
  apiBase: string,
): readonly SequencedLiveEvent[] {
  return partitions.get(apiBase)?.events ?? EMPTY;
}

export function subscribeSequencedLiveEvents(
  apiBase: string,
  listener: () => void,
): () => void {
  const partition = partitionFor(apiBase);
  partition.listeners.add(listener);
  return () => partition.listeners.delete(listener);
}

/** Retain canonical frames until a window read can stitch them by sequence. */
export function recordSequencedLiveEvent(
  apiBase: string,
  event: CanonicalRuntimeEvent,
  sequence: number | undefined,
): void {
  if (sequence === undefined || !event.eventId) return;
  const partition = partitionFor(apiBase);
  if (sequence <= partition.truncatedThrough) return;
  const last = partition.events.at(-1);
  if (last?.sequence === sequence) return;
  const ordered =
    last && sequence < last.sequence
      ? partition.events.some((item) => item.sequence === sequence)
        ? undefined
        : [...partition.events, { sequence, event }].sort(
            (left, right) => left.sequence - right.sequence,
          )
      : [...partition.events, { sequence, event }];
  if (!ordered) return;
  const overflow = ordered.length - MAX_EVENTS_PER_STATION;
  if (overflow > 0) {
    partition.truncatedThrough = Math.max(
      partition.truncatedThrough,
      ordered[overflow - 1]!.sequence,
    );
    partition.events = ordered.slice(overflow);
  } else {
    partition.events = ordered;
  }
  notifyTranscriptReaders(apiBase);
}
