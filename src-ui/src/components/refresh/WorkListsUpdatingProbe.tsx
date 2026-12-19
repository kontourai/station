import {
  useConversationInventoryQuery,
  useOrchestrationSessionsQuery,
  useRemoteSessionsQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import {
  getStreamConnectionState,
  subscribeStreamConnectionState,
} from '../../hooks/orchestration/streamConnectionState';
import { stationViewReadQueryOptions } from '../../lib/queryDefaults';
import type { createUpdatingSource } from './updatingSource';

/**
 * Publishes whether any read behind Home's work list or the chat inbox is in
 * flight: the session read-model, the conversation inventory, Tasks and
 * remote sessions — plus, for the dock, the stream's catch-up. Rendered as a
 * leaf beside the list, so a fetch starting or ending re-renders this probe
 * and the status it feeds, not the list. While any session runs, the session
 * read-model alone is read about once a second.
 *
 * Its observers are disabled: they share the list owner's cache entries and
 * report their fetch state, and never start, refetch or poll a read.
 */
export function WorkListsUpdatingProbe({
  source,
  streamApiBase,
}: {
  source: ReturnType<typeof createUpdatingSource>;
  streamApiBase?: string;
}) {
  const sessions = useOrchestrationSessionsQuery({ enabled: false });
  const inventory = useConversationInventoryQuery({ enabled: false });
  const tasks = useTasksQuery(undefined, { enabled: false });
  const remote = useRemoteSessionsQuery({
    ...stationViewReadQueryOptions,
    enabled: false,
  });
  const streamReceiving = useSyncExternalStore(
    subscribeStreamConnectionState,
    () =>
      streamApiBase !== undefined &&
      getStreamConnectionState(streamApiBase).phase === 'receiving',
    () => false,
  );
  const updating =
    streamReceiving ||
    sessions.isFetching ||
    inventory.isFetching ||
    tasks.isFetching ||
    remote.isFetching;
  useLayoutEffect(() => source.set(updating), [source, updating]);
  return null;
}
