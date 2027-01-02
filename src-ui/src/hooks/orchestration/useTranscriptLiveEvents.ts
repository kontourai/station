import type { OrchestrationConversationEventWindow } from '@kontourai/station-contracts/orchestration';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { StationStateScope } from '../../connections/station-state';
import { deviceBuffer } from './semanticDeliveryBuffer';
import {
  readSequencedLiveEvents,
  subscribeSequencedLiveEvents,
} from './sequencedLiveEvents';

type LiveEvents = ReturnType<typeof readSequencedLiveEvents>;

// Keep the cache local to this reader and its thread set. A concurrent render
// for a different conversation must not change the committed subscription.
function transcriptSnapshot(
  apiBase: string,
  threadIds: ReadonlySet<string | undefined>,
) {
  let source: LiveEvents | undefined;
  let selected: LiveEvents = [];
  return () => {
    const events = readSequencedLiveEvents(apiBase);
    if (source === events) return selected;
    source = events;
    // An out-of-order frame can fill a hole below the window watermark.
    const next = events.filter(({ event }) => threadIds.has(event.threadId));
    if (
      next.length !== selected.length ||
      next.some((frame, index) => frame !== selected[index])
    ) {
      selected = next;
    }
    return selected;
  };
}

export function useTranscriptLiveEvents(
  apiBase: string,
  threadId: string,
  currentSessionId: string | undefined,
  sessionLineage: OrchestrationConversationEventWindow['sessionLineage'],
) {
  const threadIds = useMemo(
    () =>
      new Set([
        threadId,
        currentSessionId,
        ...(sessionLineage ?? []).map((entry) => entry.sessionId),
      ]),
    [threadId, currentSessionId, sessionLineage],
  );
  const subscribeLive = useCallback(
    (listener: () => void) => subscribeSequencedLiveEvents(apiBase, listener),
    [apiBase],
  );
  const readLive = useMemo(
    () => transcriptSnapshot(apiBase, threadIds),
    [apiBase, threadIds],
  );
  const liveEvents = useSyncExternalStore(subscribeLive, readLive, readLive);
  return { liveEvents, subscribeLive, threadIds };
}

// Both a live frame and its copy in a refreshed window can reach a reader.
// Keep the canonical sequence intact and withhold only the pending batch
// from display. A mode change can release it without another stream frame.
export function useVisibleTranscriptEvents(
  events: LiveEvents,
  subscribeLive: (listener: () => void) => () => void,
  apiBase: string,
  threadId: string,
  station?: StationStateScope,
) {
  const read = () => deviceBuffer?.heldIds(apiBase, threadId, station);
  const held = useSyncExternalStore(subscribeLive, read, read);
  return useMemo(
    () =>
      held
        ? events.filter(
            ({ event }) =>
              event.threadId !== threadId || !held.has(event.eventId),
          )
        : events,
    [events, held, threadId],
  );
}
