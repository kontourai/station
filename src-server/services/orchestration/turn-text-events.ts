import {
  type ContentTextDeltaEvent,
  withoutDiscardedText,
} from '@kontourai/station-contracts/runtime-events';
import type { EventStore } from './event-store.js';

/** The most the event store returns at once; far past any real retry count. */
const DISCARDS_MAX = 5_000;

/**
 * A turn's first assistant text deltas, at most `limit` stored ones, without
 * the text its engine took back. The markers are read apart from the deltas,
 * so one that comes after the bound still removes what is inside it.
 */
export function readTurnTextDeltas(
  store: Pick<EventStore, 'listTurnEventsByMethods' | 'resolveEventContent'>,
  threadId: string,
  turnId: string,
  limit: number,
): { deltas: ContentTextDeltaEvent[]; more: boolean } {
  const read = (method: string, max: number) =>
    store
      .listTurnEventsByMethods(threadId, turnId, [method], max)
      .filter((row) => row.payload.method === method);
  const rows = read('content.text-delta', limit);
  const discards = read('content.text-discarded', DISCARDS_MAX);
  const ordered = discards.length
    ? [...rows, ...discards].sort((a, b) => a.sequence - b.sequence)
    : rows;
  return {
    deltas: withoutDiscardedText(
      store.resolveEventContent(ordered).map((row) => row.payload),
    ).flatMap((event) =>
      event.method === 'content.text-delta' ? [event] : [],
    ),
    more: rows.length >= limit,
  };
}
