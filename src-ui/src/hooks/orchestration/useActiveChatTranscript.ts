import type { OrchestrationSequencedEvent } from '@kontourai/station-contracts/orchestration';
import { isEngineMemoryExhaustedFailure } from '@kontourai/station-contracts/provider';
import {
  type CanonicalRuntimeEvent,
  isDeferredRetriableTurnError,
  type RuntimeErrorEvent,
} from '@kontourai/station-contracts/runtime-events';
import {
  getJson,
  invalidateSessionEventWindowCapabilityCache,
  readEnvelopeOrThrow,
} from '@kontourai/station-sdk';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { withoutRepeatedRestartNotice } from '../../components/chat/message-bubble/visibleContent';
import { useOptionalConversationConnection } from '../../components/conversation/ConversationConnectionContext';
import { chatBelongsToStation } from '../../connections/station-state';
import { useChatStationConnection } from '../../connections/use-chat-station-connection';
import { isTurnInFlight } from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { retainChatTranscript } from '../../lib/retained-chat-transcript';
import type { ChatMessage, ChatSession } from '../../types';
import { projectedRuntimeErrorRaw } from '../../utils/chatErrorTranslation';
import { serverTurnLive } from '../../utils/conversation-activity';
import { isSessionExecutionActive } from '../../utils/execution';
import { CHAT_ERROR_MARKER_PREFIX } from '../../utils/sessionFailure';
import { isStationTransportFailure } from '../../utils/stationTransportFailure';
import {
  conversationMessageToChatMessage,
  stitchWindowWithLiveEvents,
} from './conversationTranscriptParts';
import { requestReplayHistory, useReplayHistory } from './replay/history';
import { isReplayThread } from './replay/replay-registry';
import {
  readSequencedLiveEvents,
  readSequencedLiveFloor,
  readSequencedLiveTruncation,
  subscribeSequencedLiveEvents,
} from './sequencedLiveEvents';
import {
  getStreamConnectionState,
  type StreamConnectionState,
  subscribeStreamConnectionState,
} from './streamConnectionState';
import { parseTurnStartedAt } from './turnHandlers';
import { useSessionEventWindow } from './useSessionEventWindow';

/**
 * How long after each failed read the next one is made when Station could not
 * be reached. A request can fail a few seconds before the event stream notices
 * the same outage; these re-reads cover that interval, and the stream's
 * reconnect re-reads after it.
 */
export const HISTORY_TRANSPORT_RETRY_DELAYS_MS = [1_000, 3_000];

const EMPTY_MESSAGES: ChatMessage[] = [];
const EMPTY_CHANGED_FILES = new Map<
  string,
  NonNullable<ChatMessage['changedFiles']>
>();

function transcriptMessageText(message: ChatMessage): string {
  return [
    message.content ?? '',
    ...(message.contentParts ?? []).map((part) => part.content ?? ''),
  ].join('\n');
}

/**
 * the live `[SYSTEM_EVENT] [CHAT_ERROR…]` marker
 * `handleRuntimeErrorEvent` appends is the dock's visible failure card, and it
 * used to be dropped here — it is an ordinary `role: 'user'` row with no
 * `clientId`, so the bounded projection kept neither it nor the streaming
 * shell it was written beside (that shell is suppressed by the same update's
 * `status: 'error'`). A session killed mid-turn therefore rendered its prompt
 * and nothing else. Retained explicitly, exactly like the flow supplements
 * beside it: the bounded turn projector cannot recreate it, and it is the one
 * row that carries the reason plus its retry affordance.
 */
function isLiveFailureMarker(message: ChatMessage): boolean {
  return transcriptMessageText(message)
    .trimStart()
    .startsWith(CHAT_ERROR_MARKER_PREFIX);
}

interface ProjectedTurnFailure {
  turnId: string;
  startedAt: number;
  /** The turn's newest projected moment. */
  endedAt: number;
  /** The turn's projected `runtime.error`, when it shows one. */
  failure?: { code?: string; message: string };
}

/** Each projected turn's first moment and its last failure, if any. */
function projectedTurnFailures(
  projected: readonly ChatMessage[],
): ProjectedTurnFailure[] {
  const turns = new Map<string, ProjectedTurnFailure>();
  for (const message of projected) {
    if (
      typeof message.turnId !== 'string' ||
      typeof message.timestamp !== 'number'
    )
      continue;
    // The turn's LAST failure, as the server reads it (`deadTurn`).
    const part = [...(message.contentParts ?? [])]
      .reverse()
      .find((candidate) => candidate.runtimeError === true);
    const failure = part
      ? {
          code: part.runtimeErrorCode,
          message: projectedRuntimeErrorRaw(part.content ?? ''),
        }
      : undefined;
    const turn = turns.get(message.turnId);
    if (!turn) {
      turns.set(message.turnId, {
        turnId: message.turnId,
        startedAt: message.timestamp,
        endedAt: message.timestamp,
        failure,
      });
      continue;
    }
    turn.startedAt = Math.min(turn.startedAt, message.timestamp);
    turn.endedAt = Math.max(turn.endedAt, message.timestamp);
    turn.failure = failure ?? turn.failure;
  }
  return [...turns.values()].sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * #2985: a cold open reads a failed turn twice — its `runtime.error` event,
 * and the `[SYSTEM_EVENT] [CHAT_ERROR] …` message the agent's conversation
 * store kept. The stored copy has no turn identity, and its words need not be
 * the event's (a failure with no status persists the transport sentence while
 * the event carries the engine's), so no comparison of text pairs them and
 * both rendered.
 *
 * A stored marker belongs to the newest turn that had started when it was
 * written. When that turn's projection shows a failure, the marker is given
 * the turn's identity and the event's code and message — the marker the live
 * path appends — so the turn-identified arbitration below keeps it as the one
 * card, with its Send again. A turn that already has an identified marker
 * needs no second one. Outside the projected window (an older page not read
 * yet) there is no such turn, and the marker stays as it is.
 */
function adoptStoredFailureMarkers(
  messages: readonly ChatMessage[],
  turns: readonly ProjectedTurnFailure[],
): ChatMessage[] {
  const markedTurnIds = new Set(
    messages
      .filter((message) => isLiveFailureMarker(message))
      .map((message) => message.turnId)
      .filter((turnId): turnId is string => typeof turnId === 'string'),
  );
  return messages.flatMap((message) => {
    if (
      !isLiveFailureMarker(message) ||
      message.turnId !== undefined ||
      typeof message.timestamp !== 'number'
    ) {
      return [message];
    }
    let owner: ProjectedTurnFailure | undefined;
    for (const turn of turns) {
      if (turn.startedAt > message.timestamp) break;
      owner = turn;
    }
    if (!owner?.failure) return [message];
    if (markedTurnIds.has(owner.turnId)) return [];
    markedTurnIds.add(owner.turnId);
    const { code, message: reason } = owner.failure;
    return [
      {
        ...message,
        turnId: owner.turnId,
        content: `${CHAT_ERROR_MARKER_PREFIX}${code ? `:${code}` : ''}] ${reason}`,
        contentParts: undefined,
      },
    ];
  });
}

/** Recreate a stored failure marker only for the server-authorized turn. */
function storedMemoryKillMarkers(
  turns: readonly ProjectedTurnFailure[],
  markedTurnIds: ReadonlySet<string>,
  fact: { eligible: boolean; turnId?: string } | undefined,
): ChatMessage[] {
  const turn = fact?.eligible
    ? turns.find((item) => item.turnId === fact.turnId)
    : undefined;
  if (
    !turn?.failure ||
    markedTurnIds.has(turn.turnId) ||
    !isEngineMemoryExhaustedFailure(turn.failure)
  )
    return [];
  const { code, message } = turn.failure;
  return [
    {
      id: `stored-memory-kill:${turn.turnId}`,
      role: 'user',
      turnId: turn.turnId,
      timestamp: turn.endedAt,
      content: `${CHAT_ERROR_MARKER_PREFIX}${code ? `:${code}` : ''}] ${message}`,
    },
  ];
}

/**
 * The failed-turn card for the newest turn, rebuilt from its stored
 * `runtime.error` when no marker for it survived (a reload, another device,
 * an engine whose conversation store keeps none). It is the marker the live
 * path appends, so the card keeps its Send again and Troubleshoot this.
 * Only the newest turn: a failure the person has moved past is not offered
 * for resending. A memory kill keeps its own server-authorized path above.
 */
function storedNewestFailureMarker(
  turns: readonly ProjectedTurnFailure[],
  markers: readonly ChatMessage[],
): ChatMessage[] {
  const turn = turns.at(-1);
  if (
    !turn?.failure ||
    isEngineMemoryExhaustedFailure(turn.failure) ||
    markers.some(
      (marker) =>
        isLiveFailureMarker(marker) &&
        (marker.turnId === turn.turnId ||
          // A marker no turn adopted still owns this failure when it says
          // the same thing (the text fallback the arbitration below keeps).
          (marker.turnId === undefined &&
            failureMarkerReason(marker) === turn.failure?.message.trim())),
    )
  )
    return [];
  const { code, message } = turn.failure;
  return [
    {
      id: `stored-failure:${turn.turnId}`,
      role: 'user',
      turnId: turn.turnId,
      timestamp: turn.endedAt,
      content: `${CHAT_ERROR_MARKER_PREFIX}${code ? `:${code}` : ''}] ${message}`,
    },
  ];
}

/** The failure a `[CHAT_ERROR…]` marker reports, without its tag. */
function failureMarkerReason(message: ChatMessage): string {
  return transcriptMessageText(message)
    .replace(/^\s*\[SYSTEM_EVENT\]\s*\[CHAT_ERROR(?::[\w-]+)?\]\s*/, '')
    .trim();
}

function isLiveSupplementalMessage(message: ChatMessage): boolean {
  return Boolean(
    message.ephemeral ||
      isLiveFailureMarker(message) ||
      message.contentParts?.some(
        (part) =>
          part.type === 'flow-run-attached' ||
          part.type === 'flow-gate-verdict',
      ),
  );
}

/** Events that end a turn by its id. */
const TURN_TERMINAL_METHODS = [
  'turn.completed',
  'runtime.error',
  'turn.aborted',
];

/**
 * #2304: the turn still open at the end of this window, by its newest
 * non-steer `turn.started`, or undefined when the window cannot say: that
 * `turn.started` is outside the page, or the turn already ended in it (a
 * terminal for that turn, or an interrupted-turn boundary, which the
 * projection also treats as closing whatever turn is open).
 */
function openTurnInWindow(
  events: readonly { event: CanonicalRuntimeEvent }[],
  threadId: string,
): { turnId?: string; createdAt: string } | undefined {
  let open: { turnId?: string; createdAt: string } | undefined;
  for (const { event } of events) {
    if (event.threadId !== threadId) continue;
    if (event.method === 'turn.started' && event.inputKind !== 'steer') {
      open = { turnId: event.turnId, createdAt: event.createdAt };
    } else if (
      (TURN_TERMINAL_METHODS.includes(event.method) &&
        !isDeferredRetriableTurnError(event) &&
        event.turnId === open?.turnId) ||
      (event.method === 'session.state-changed' &&
        (event.interruptedTurnBoundary?.boundaryId ||
          (event.turnObservationLost &&
            event.turnObservationLost.providerTurnId === open?.turnId)))
    ) {
      open = undefined;
    }
  }
  return open;
}

/**
 * Whether these events give the open turn a row, when its `turn.started`
 * was never read. Asked of the turn's own events since the
 * last turn ended, not of the rows: a turn that failed or was cut off by a
 * restart also leaves a row that names no turn and no ending.
 */
function openTurnHasRow(
  events: readonly { event: CanonicalRuntimeEvent }[],
  threadId: string,
  openTurnId: string | undefined,
): boolean {
  let since: CanonicalRuntimeEvent[] = [];
  const ended = new Set<string>();
  for (const { event } of events) {
    if (event.threadId !== threadId) continue;
    const { turnId } = event;
    if (event.method === 'turn.started' && event.inputKind !== 'steer') {
      since = [];
      if (turnId) ended.delete(turnId);
    } else if (
      event.method === 'session.state-changed' &&
      event.interruptedTurnBoundary?.boundaryId
    ) {
      since = [];
    } else if (
      TURN_TERMINAL_METHODS.includes(event.method) &&
      !isDeferredRetriableTurnError(event)
    ) {
      // It closes its own turn and what named none, not a newer turn's work.
      if (turnId) ended.add(turnId);
      since = since.filter(
        (kept) => turnId && kept.turnId && kept.turnId !== turnId,
      );
    } else if (
      // A tool that outlives its turn reports on that turn's own row.
      !(turnId && ended.has(turnId)) &&
      (!openTurnId || !turnId || turnId === openTurnId)
    ) {
      since.push(event);
    }
  }
  return (
    since.length > 0 &&
    projectRuntimeEventsToMessages(since).some(
      (message) => message.role === 'assistant',
    )
  );
}

/**
 * #2304: the server's start time for the turn still open at the end of this
 * window. A client that attached to an already-running turn never saw its
 * `turn.started` live, so the bounded read is the only place that start
 * exists. Undefined when the window cannot say, or its open turn is not
 * `openTurnId` when one is given.
 */
function openTurnStartFromWindow(
  events: readonly { event: CanonicalRuntimeEvent }[],
  threadId: string,
  openTurnId: string | undefined,
): number | undefined {
  const open = openTurnInWindow(events, threadId);
  if (!open) return undefined;
  if (openTurnId && open.turnId !== openTurnId) return undefined;
  return parseTurnStartedAt(open.createdAt);
}

/**
 * station#2530 review 4: whether a local echo/optimistic user row
 * (`chat.messages` — `handleTurnStartedEvent` writes one "event-input" row
 * per turn, forever; nothing ever prunes it) that could NOT be matched
 * against the bounded server window still deserves to render, once its own
 * turn's row has aged out of that window entirely.
 *
 * Unconditionally keeping every unmatched row resurrected a turn's prompt as
 * a phantom duplicate on a long-lived connection that never disconnected —
 * exactly where a freshly reconnected client (whose local echo never existed
 * beyond what the window told it) would correctly show nothing. Only a row
 * that could still legitimately be catching up survives unmatched: the
 * current pending send, one with no turnId at all (the documented
 * reconnect-gap case), or one whose turn the window itself still shows open.
 */
export function isUnmatchedPendingRowStillPending(
  message: ChatMessage,
  currentPending: ChatMessage | undefined,
  windowOpenTurnId: string | undefined,
  sessionOpenTurnId: string | undefined,
): boolean {
  return (
    message === currentPending ||
    !message.turnId ||
    message.turnId === windowOpenTurnId ||
    message.turnId === sessionOpenTurnId
  );
}

function mergeTranscriptMessages(...groups: ChatMessage[][]): ChatMessage[] {
  const seenIds = new Set<string>();
  // A row with no usable time (none, or an unparseable date) keeps its place
  // after the row before it in its own group, instead of sinking to the end
  // or, as NaN, breaking the comparator. A group's leading untimed rows still
  // sort last.
  const timed = groups.flatMap((group) => {
    let previous: number | undefined;
    return group.map((message) => {
      const own = message.timestamp;
      if (typeof own === 'number' && Number.isFinite(own)) previous = own;
      return { message, time: previous };
    });
  });
  return timed
    .filter(({ message }) => {
      if (!message.id) return true;
      if (seenIds.has(message.id)) return false;
      seenIds.add(message.id);
      return true;
    })
    .map((row, inputIndex) => ({ ...row, inputIndex }))
    .sort((left, right) => {
      if (left.time === undefined && right.time === undefined) {
        return left.inputIndex - right.inputIndex;
      }
      if (left.time === undefined) return 1;
      if (right.time === undefined) return -1;
      return left.time - right.time || left.inputIndex - right.inputIndex;
    })
    .map(({ message }) => message);
}

/**
 * The dock's orchestration transcript reader. It deliberately shares the
 * bounded REST window protocol with SessionsView rather than requesting the
 * unbounded conversation endpoint for a Station-owned thread. The app-wide
 * orchestration stream remains the only live authority.
 */
export function useActiveChatTranscript(
  apiBase: string,
  session: ChatSession,
  readerPositionProject?: string | null,
) {
  const contextTarget = useOptionalConversationConnection();
  const { connection, unavailable, resolving } = useChatStationConnection(
    session,
    contextTarget?.station,
  );
  // A Station's own connection names the target. What the view hands down may
  // be a new object at every render, which must not start the read over.
  const viewTarget = connection ? null : contextTarget;
  const target = useMemo(
    () =>
      connection
        ? {
            apiBase: connection.targetApiBase,
            requestScope: {
              ...connection.requestScope,
              isCurrent: connection.isCurrent,
            },
            station: connection,
          }
        : viewTarget,
    [connection, viewTarget],
  );
  apiBase = target?.apiBase ?? apiBase;
  // A replay has no server record. Its canonical fold owns the transcript;
  // querying the synthetic ID would replace settled replay rows with an empty page.
  const replay = isReplayThread(session.id);
  const replayHistory = useReplayHistory(session.id);
  const enabled = Boolean(
    (session.orchestrationSessionStarted ||
      session.conversationOpenState?.status === 'fresh-context-ready') &&
      (!replay || replayHistory) &&
      !unavailable &&
      !resolving,
  );
  const serverWindow = useSessionEventWindow(
    apiBase,
    // The window is intentionally conversation-shaped: it aggregates lineage
    // for reload while each event itself still carries its child session id.
    enabled && !replay ? (session.conversationId ?? session.id) : null,
    session.orchestrationHistoryRevision,
    session.currentSessionId ?? session.id,
    target,
    session.conversationId &&
      !session.replay &&
      !replay &&
      !unavailable &&
      !resolving &&
      readerPositionProject !== undefined
      ? {
          conversationId: session.conversationId,
          project: readerPositionProject,
        }
      : undefined,
  );
  const retryHistory = useCallback(() => {
    invalidateSessionEventWindowCapabilityCache(apiBase);
    return serverWindow.reload();
  }, [apiBase, serverWindow.reload]);
  const window = useMemo(
    () =>
      replayHistory
        ? {
            ...replayHistory,
            error: replayHistory.errorMessage
              ? new Error(replayHistory.errorMessage)
              : undefined,
            loadOlder: () => requestReplayHistory(session.id),
            loadTurn: async () => false,
            reload: () => requestReplayHistory(session.id),
            // A replay's tape is read whole; there is no window to keep.
            setReaderPlace: serverWindow.setReaderPlace,
            readerPositionKey: undefined,
            // A replay's tape is never painted from the reopen cache.
            revalidating: false,
          }
        : { ...serverWindow, reload: retryHistory },
    [replayHistory, serverWindow, session.id, retryHistory],
  );
  /*
   * A failed read is re-read before it is reported. Nothing else asks again:
   * the window re-reads only on a history revision, and a reconnect that
   * replays events instead of sending a snapshot bumps none, so one failed
   * read used to stand over a transcript the stream was keeping current.
   *
   * Two things re-read it: the stream delivering again (Station is reachable
   * again), and a short timed ladder for a request that could not reach
   * Station at all. `recovering` is true until both are spent, and callers
   * report the failure only after that.
   */
  const readStream = useCallback(
    () => getStreamConnectionState(apiBase),
    [apiBase],
  );
  const stream = useSyncExternalStore(
    subscribeStreamConnectionState,
    readStream,
    readStream,
  );
  const failedRead = serverWindow.error;
  const readInFlight = serverWindow.loading;
  // Re-reads made for the failure that stands, and whether one is in flight.
  const [rereads, setRereads] = useState({ made: 0, inFlight: false });
  if (!failedRead && !rereads.inFlight && rereads.made > 0)
    setRereads({ made: 0, inFlight: false });
  const reread = useCallback(() => {
    setRereads((current) => ({ made: current.made + 1, inFlight: true }));
    void retryHistory().finally(() =>
      setRereads((current) => ({ ...current, inFlight: false })),
    );
  }, [retryHistory]);
  // The stream state the standing failure has already been re-read under.
  const rereadStream = useRef<StreamConnectionState>(stream);
  const streamDelivering =
    stream.phase === 'receiving' || stream.phase === 'caught-up';
  const streamRereadOwed = Boolean(
    failedRead && rereadStream.current !== stream && streamDelivering,
  );
  useEffect(() => {
    if (rereadStream.current === stream) return;
    // Wait for a read already in flight: only if it fails too is one owed.
    if (streamRereadOwed && readInFlight) return;
    rereadStream.current = stream;
    if (streamRereadOwed) reread();
  }, [stream, streamRereadOwed, readInFlight, reread]);
  const timedRetryDelay =
    failedRead && isStationTransportFailure(failedRead)
      ? HISTORY_TRANSPORT_RETRY_DELAYS_MS[rereads.made]
      : undefined;
  useEffect(() => {
    if (timedRetryDelay === undefined || readInFlight || streamRereadOwed)
      return;
    const timer = setTimeout(reread, timedRetryDelay);
    return () => clearTimeout(timer);
  }, [timedRetryDelay, readInFlight, streamRereadOwed, reread]);
  const recovering = Boolean(
    failedRead &&
      (stream.phase === 'interrupted' ||
        stream.phase === 'receiving' ||
        streamRereadOwed ||
        rereads.inFlight ||
        timedRetryDelay !== undefined),
  );
  // #4266: turns the window holds only as their start and tail; a replay's
  // tape is whole.
  const partialTurnStartEventIds = replayHistory
    ? undefined
    : serverWindow.partialTurnStartEventIds;
  const subscribeLive = useCallback(
    (listener: () => void) => subscribeSequencedLiveEvents(apiBase, listener),
    [apiBase],
  );
  const readLive = useCallback(
    () => readSequencedLiveEvents(apiBase),
    [apiBase],
  );
  const liveEvents = useSyncExternalStore(subscribeLive, readLive, readLive);
  const windowWatermark = replay
    ? Number.MAX_SAFE_INTEGER
    : serverWindow.watermark;
  // A failed read that holds nothing has no rows for live events to gap
  // against: its failure is the state to show, not a catch-up that never ends
  // (the gap reload waits on the error, so it would never clear).
  const windowFailedEmpty = Boolean(
    serverWindow.error && serverWindow.events.length === 0,
  );
  const truncatedPastWindow =
    !replay && windowWatermark < readSequencedLiveTruncation(apiBase);
  const liveGap = truncatedPastWindow && !windowFailedEmpty;
  // The same failed, empty window must not draw the buffered live tail as
  // its transcript either: past the truncation that tail starts mid-chat.
  // Its rows are withheld (not its events) without counting as a catch-up.
  const failedTailWithheld = windowFailedEmpty && truncatedPastWindow;
  const gapReloadKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      !liveGap ||
      !serverWindow.settled ||
      serverWindow.loading ||
      serverWindow.error
    )
      return;
    const key = `${apiBase}\0${session.id}\0${windowWatermark}`;
    if (gapReloadKey.current === key) return;
    gapReloadKey.current = key;
    void serverWindow.reload();
  }, [
    apiBase,
    session.id,
    windowWatermark,
    liveGap,
    serverWindow.settled,
    serverWindow.loading,
    serverWindow.error,
    serverWindow.reload,
  ]);
  // A stream snapshot delivers no events, so a window served before the
  // snapshot's cursor is the only source for anything up to it. The cursor is
  // the Station's head and the watermark this conversation's newest event in
  // the window, so the two compare only through the conversation's own head:
  // behind the cursor AND behind what the stream reports for this conversation
  // means events may sit between the two reads. Re-read once per watermark,
  // without the `liveGap` hold: nothing on screen is known to be wrong.
  const readLiveFloor = useCallback(
    () => readSequencedLiveFloor(apiBase),
    [apiBase],
  );
  const liveFloor = useSyncExternalStore(
    subscribeLive,
    readLiveFloor,
    readLiveFloor,
  );
  const viewKey = JSON.stringify([
    apiBase,
    target?.station?.runtimeKey ?? target?.requestScope?.authorityKey,
    session.conversationId ?? session.id,
  ]);
  // Frames buffered before this view opened belong to its history even if
  // the live store can still supply them while the server page loads.
  const initialSequence = Math.max(
    liveFloor,
    liveEvents.at(-1)?.sequence ?? 0,
    session.conversationActivity?.asOfSequence ?? 0,
  );
  const [entryView, setEntryView] = useState(() => ({
    key: viewKey,
    sequence: initialSequence,
  }));
  if (entryView.key !== viewKey) {
    setEntryView({ key: viewKey, sequence: initialSequence });
  }
  const previousArrivals = useRef<readonly OrchestrationSequencedEvent[]>([]);
  const arrivals = useMemo(() => {
    const threadIds = new Set([
      session.id,
      session.currentSessionId,
      ...(window.sessionLineage ?? []).map((entry) => entry.sessionId),
    ]);
    const next = replay
      ? []
      : liveEvents.filter(
          ({ sequence, event }) =>
            sequence > entryView.sequence &&
            threadIds.has(event.threadId) &&
            (event.method === 'turn.started' ||
              (TURN_TERMINAL_METHODS.includes(event.method) &&
                !isDeferredRetriableTurnError(event))),
        );
    const prior = previousArrivals.current;
    if (
      next.length === prior.length &&
      next.every((event, index) => event === prior[index])
    )
      return prior;
    previousArrivals.current = next;
    return next;
  }, [
    entryView.sequence,
    liveEvents,
    replay,
    session.id,
    session.currentSessionId,
    window.sessionLineage,
  ]);
  const behindSnapshot =
    !replay &&
    windowWatermark < liveFloor &&
    windowWatermark < (session.conversationActivity?.asOfSequence ?? 0);
  const snapshotReloadKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      !behindSnapshot ||
      !serverWindow.settled ||
      serverWindow.loading ||
      serverWindow.error
    )
      return;
    const key = `${apiBase}\0${session.id}\0${windowWatermark}`;
    if (snapshotReloadKey.current === key) return;
    snapshotReloadKey.current = key;
    void serverWindow.reload();
  }, [
    apiBase,
    session.id,
    windowWatermark,
    behindSnapshot,
    serverWindow.settled,
    serverWindow.loading,
    serverWindow.error,
    serverWindow.reload,
  ]);
  const previousStitchedEvents = useRef<readonly OrchestrationSequencedEvent[]>(
    [],
  );
  const stitchedEvents = useMemo(() => {
    if (replay) return window.events;
    const next = stitchWindowWithLiveEvents({
      previous: previousStitchedEvents.current,
      windowEvents: window.events,
      watermark: windowWatermark,
      liveEvents,
      threadIds: new Set([
        session.id,
        session.currentSessionId,
        ...(window.sessionLineage ?? []).map((entry) => entry.sessionId),
      ]),
    });
    previousStitchedEvents.current = next;
    return next;
  }, [
    replay,
    window.events,
    windowWatermark,
    window.sessionLineage,
    liveEvents,
    session.id,
    session.currentSessionId,
  ]);
  const projectedOpenThread =
    session.conversationActivity?.openTurn?.threadId ??
    session.currentSessionId ??
    session.id;
  const projectedOpenTurn = useMemo(
    () => openTurnInWindow(stitchedEvents, projectedOpenThread),
    [stitchedEvents, projectedOpenThread],
  );
  const openTurnProjected = Boolean(
    enabled &&
      !replay &&
      (session.conversationActivity?.openTurn ||
        session.orchestrationTurnOpen) &&
      projectedOpenTurn,
  );
  const serverOpenTurn = session.conversationActivity?.openTurn;
  // A reconnect can project an open turn before its activity record arrives.
  // Only that record can attest that an individual call is running.
  const liveOpenTurnId = openTurnProjected
    ? (serverOpenTurn?.turnId ??
      session.openTurnId ??
      projectedOpenTurn?.turnId)
    : undefined;
  const runningTools = serverOpenTurn
    ? session.conversationActivity?.runningTools
    : undefined;
  const checkpointRevision = session.orchestrationHistoryRevision ?? 0;

  useEffect(() => {
    const read = serverWindow.executionRead;
    const latest = activeChatsStore.getSnapshot()[session.id];
    // A settled head read may advance the binding it began with. An /open
    // response or live Session start applied since then supersedes it.
    if (
      !serverWindow.revalidating &&
      read &&
      latest &&
      read.priorSessionId === (latest.currentSessionId ?? session.id) &&
      read.sessionId !== read.priorSessionId
    ) {
      activeChatsStore.updateChat(session.id, {
        currentSessionId: read.sessionId,
        ...(session.conversationId
          ? {
              conversationOpenPending: true,
              conversationOpenFailed: false,
              orchestrationTurnOpen: false,
              openTurnId: undefined,
              streamingMessage: undefined,
            }
          : {}),
      });
    }
  }, [
    session.conversationId,
    session.id,
    serverWindow.executionRead,
    serverWindow.revalidating,
  ]);
  // #2304: seed the open turn's server start when this client attached to a
  // turn already running (fresh load, reconnect), so the "Working for" clock
  // reads the turn's duration rather than this view's. A live `turn.started`
  // stamps it directly and wins.
  //
  // When a stamp is CLEARED while this reader is mounted (the fold closed, or
  // a reconnect catch-up discarded it), or a catch-up supersedes the shell
  // when there was no stamp to clear, the page on screen is the one read
  // before that happened — after a gap it can still show the previous turn
  // open. Seed only from a page read after it.
  const executionSessionId = session.currentSessionId ?? session.id;
  const previousTurnStartedAt = useRef(session.openTurnStartedAt);
  const previousShellSuperseded = useRef(session.openTurnShellSuperseded);
  const eventsReadBeforeClear = useRef<unknown>(undefined);
  useEffect(() => {
    if (
      (previousTurnStartedAt.current !== undefined &&
        session.openTurnStartedAt === undefined) ||
      (!previousShellSuperseded.current && session.openTurnShellSuperseded)
    ) {
      eventsReadBeforeClear.current = window.events;
    }
    previousTurnStartedAt.current = session.openTurnStartedAt;
    previousShellSuperseded.current = session.openTurnShellSuperseded;
    if (!enabled || replay || !session.orchestrationTurnOpen) return;
    // #2309: with a server activity record the clock reads the record's
    // open-turn start; this seed is only the older-server fallback.
    if (session.conversationActivity) return;
    if (session.openTurnStartedAt !== undefined) return;
    if (window.events === eventsReadBeforeClear.current) return;
    const startedAt = openTurnStartFromWindow(
      window.events,
      executionSessionId,
      // A superseded shell's `openTurnId` is the last turn THIS connection
      // saw start; after a gap the server may have moved on, and the
      // refetched page is the authority for which turn is open.
      session.openTurnShellSuperseded ? undefined : session.openTurnId,
    );
    if (startedAt === undefined) return;
    const latest = activeChatsStore.getSnapshot()[session.id];
    if (
      !latest?.orchestrationTurnOpen ||
      latest.openTurnStartedAt !== undefined
    )
      return;
    activeChatsStore.updateChat(session.id, { openTurnStartedAt: startedAt });
  }, [
    enabled,
    replay,
    executionSessionId,
    session.id,
    session.openTurnId,
    session.openTurnShellSuperseded,
    session.openTurnStartedAt,
    session.orchestrationTurnOpen,
    session.conversationActivity,
    window.events,
  ]);
  const checkpointKey = `${apiBase}\0${target?.station?.runtimeKey ?? target?.requestScope?.authorityKey ?? 'host'}\0${session.id}\0${checkpointRevision}`;
  const [changedFilesState, setChangedFilesState] = useState<{
    key: string;
    byTurn: Map<string, NonNullable<ChatMessage['changedFiles']>>;
  }>(() => ({ key: checkpointKey, byTurn: EMPTY_CHANGED_FILES }));
  // Key the data at read time. React effects run after render, so clearing in
  // the effect alone lets one render of session B inherit session A's file
  // claims. A mismatched key is synchronously empty.
  const changedFilesByTurn =
    changedFilesState.key === checkpointKey
      ? changedFilesState.byTurn
      : EMPTY_CHANGED_FILES;
  useEffect(() => {
    if (!enabled || replay) {
      setChangedFilesState({ key: checkpointKey, byTurn: EMPTY_CHANGED_FILES });
      return;
    }
    const controller = new AbortController();
    // station#2236: this fetch MUST ride the SDK authenticated transport
    // (`getJson`), never a bare fetch — the legacy `apiRequest` helper sent
    // no Authorization header and no cookie attaches on native shells, so
    // this call 401'd (`credential_missing`) on every native client and the
    // changed-files data silently dropped.
    void getJson(
      `${apiBase}/api/orchestration/sessions/${encodeURIComponent(session.currentSessionId ?? session.id)}/checkpoints?revision=${checkpointRevision}`,
      {
        signal: controller.signal,
        ...(target ? { requestScope: target.requestScope } : {}),
      },
    )
      .then((response) =>
        readEnvelopeOrThrow<
          Array<{
            turnId: string;
            changedFiles: NonNullable<ChatMessage['changedFiles']>;
          }>
        >(response),
      )
      .then((records) => {
        if (!controller.signal.aborted) {
          setChangedFilesState({
            key: checkpointKey,
            byTurn: new Map(
              (records ?? []).map((record) => [
                record.turnId,
                record.changedFiles,
              ]),
            ),
          });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setChangedFilesState({
            key: checkpointKey,
            byTurn: EMPTY_CHANGED_FILES,
          });
        }
      });
    return () => controller.abort();
  }, [
    apiBase,
    checkpointKey,
    checkpointRevision,
    enabled,
    replay,
    session.id,
    session.currentSessionId,
    target,
  ]);
  const messages = useMemo(() => {
    if (!enabled) return session.messages;
    const agentBySessionId = new Map(
      (window.sessionLineage ?? []).flatMap((entry) =>
        entry.agentSlug ? [[entry.sessionId, entry.agentSlug] as const] : [],
      ),
    );
    const agentPresentationBySessionId = new Map(
      (window.sessionLineage ?? []).map((entry) => [entry.sessionId, entry]),
    );
    const newInputs = new Set<string>();
    const newTurns = new Set<string>();
    const newTerminals = new Set<string>();
    for (const { event } of arrivals) {
      const key = JSON.stringify([event.threadId, event.turnId]);
      if (event.method === 'turn.started') {
        if (event.eventId) newInputs.add(event.eventId);
        if (event.turnId && event.inputKind !== 'steer') newTurns.add(key);
      } else if (event.turnId) {
        newTerminals.add(key);
      }
    }
    const projectionEvents: CanonicalRuntimeEvent[] = [];
    const rawErrorsByTurn = new Map<string, RuntimeErrorEvent>();
    for (const { event } of stitchedEvents) {
      if (event.eventId) projectionEvents.push(event);
      // Match lastRuntimeError in stitched order, including retries and
      // errors without an event ID that the projection skips.
      if (
        event.method === 'runtime.error' &&
        typeof event.turnId === 'string'
      ) {
        rawErrorsByTurn.set(event.turnId, event);
      }
    }
    const projectedRows = projectRuntimeEventsToMessages(projectionEvents, {
      stableIds: true,
      markEndedTurns: true,
      includesFirstTurn:
        window.settled && !window.hasMore && !partialTurnStartEventIds?.size,
      ...(partialTurnStartEventIds ? { partialTurnStartEventIds } : {}),
      ...(liveOpenTurnId
        ? {
            liveOpenTurn: {
              threadId: projectedOpenThread,
              turnId: liveOpenTurnId,
              runningCallIds: new Set(runningTools?.map((tool) => tool.callId)),
            },
          }
        : {}),
    })
      // The open turn is rendered by exactly one of two things: the live
      // streaming shell (`ChatMessageList`'s `StreamingMessage`) or this
      // projection. Normally the shell owns it — it has every token from
      // `turn.started` on, and admitting the projected copy alongside would
      // render the turn twice.
      //
      // archive#3352 reverses that after a reconnect the server could not
      // replay: the shell then holds only what arrived before the drop, so
      // the projection is the more complete copy and the shell is dropped
      // (`applyOrchestrationSnapshot`) in favour of it. `turn.started` clears
      // the flag, so a turn the shell owns from its first token suppresses
      // this copy exactly as before.
      .filter(
        (message) =>
          !(
            session.orchestrationTurnOpen &&
            !openTurnProjected &&
            !session.openTurnShellSuperseded &&
            message.role === 'assistant' &&
            message.metadata?.turnId === session.openTurnId
          ),
      )
      .map<ChatMessage>((message) => {
        const row = conversationMessageToChatMessage(message);
        const key = JSON.stringify([row.sessionId, row.turnId]);
        const isArrival =
          row.role === 'user'
            ? row.sourceEventId !== undefined &&
              newInputs.has(row.sourceEventId)
            : newTurns.has(key) ||
              (row.turnEnded !== undefined && newTerminals.has(key)) ||
              (openTurnProjected &&
                row.turnEnded === undefined &&
                row.sessionId === projectedOpenThread &&
                row.turnId === projectedOpenTurn?.turnId);
        const agent = row.sessionId
          ? agentPresentationBySessionId.get(row.sessionId)
          : undefined;
        return {
          ...row,
          // A system row (a restart notice, a turn's failure) is history
          // like any other unless its turn just started or ended here.
          ...(!replay && !isArrival ? { historyEntry: true } : {}),
          agentSlug: row.sessionId
            ? agentBySessionId.get(row.sessionId)
            : undefined,
          agentDisplayName: agent?.agentDisplayName,
          agentIcon: agent?.agentIcon,
        };
      });
    // A turn Station's restart cut off says so once, on its own row.
    const projected = withoutRepeatedRestartNotice(projectedRows);
    // #2309: the server's record when it sent one; the legacy fold otherwise.
    const active =
      serverTurnLive({
        conversationActivity: session.conversationActivity,
        status: session.status,
        sendAwaitingTurnStart: session.sendAwaitingTurnStart,
        stopSettledTurnId: session.stopSettledTurnId,
      }) ??
      (session.orchestrationTurnOpen ||
        isSessionExecutionActive({
          orchestrationStatus: session.orchestrationStatus,
          status: session.status,
        }));
    const currentPendingClientId = active
      ? [...session.messages]
          .reverse()
          .find((message) => message.role === 'user' && message.clientId)
          ?.clientId
      : undefined;
    const claimedProjectedUsers = new Set<number>();
    // The live prompt row, keyed by the index of the canonical row it stands
    // in for (#2304). It takes that row's position, and — when that row is
    // its own turn's prompt — its timestamp, keeping its own identity and
    // content. (Any other content match keeps the row's own time.)
    // The merge sorts by timestamp, then
    // by input order: the projection stamps a turn's prompt and its activity
    // with the one `turn.started` time, and emits the prompt first, so in the
    // canonical row's slot with the canonical time the prompt wins the tie.
    // Appended in a later group it lost that tie; keeping its own time (the
    // composer's send time on this client's clock) it sorted below its own
    // activity whenever this clock ran ahead of the server's.
    const liveProjectedUsers = new Map<number, ChatMessage>();
    // The turn the window shows open. A sender whose `turn.started` fell in
    // a reconnect gap never had its prompt row stamped with a turn id, so it
    // can only match by content; when its text is the open turn's prompt,
    // that row IS its canonical copy. (`openTurnId` is not the key: across a
    // gap it still names the last turn this connection saw start.)
    const windowOpenTurnId = active
      ? openTurnInWindow(stitchedEvents, executionSessionId)?.turnId
      : undefined;
    const unclaimedUser = (candidate: ChatMessage, index: number) =>
      !claimedProjectedUsers.has(index) && candidate.role === 'user';
    // Only the CURRENT pending send can be the open turn's prompt, and it is
    // resolved FIRST: an older unstamped local row with the same text would
    // otherwise claim the open turn's row (hiding its own older prompt and
    // duplicating this one). It can still adopt an identical-text open turn
    // that another client sent; the live `turn.started` handler
    // (`turnHandlers.ts`) is looser still: while a send is pending it adopts
    // the newest composer row for the next turn regardless of its text.
    const currentPending = session.messages.find(
      (message) =>
        message.role === 'user' &&
        message.clientId !== undefined &&
        message.clientId === currentPendingClientId &&
        !message.turnId,
    );
    const openTurnPromptMatch =
      currentPending && windowOpenTurnId
        ? projected.findIndex(
            (candidate, index) =>
              unclaimedUser(candidate, index) &&
              candidate.turnId === windowOpenTurnId &&
              candidate.content === currentPending.content,
          )
        : -1;
    if (openTurnPromptMatch >= 0)
      claimedProjectedUsers.add(openTurnPromptMatch);
    const pendingUsers = session.messages.filter((message) => {
      if (message.role !== 'user' || !message.clientId) return false;
      let match = message.turnId
        ? projected.findIndex(
            (candidate, index) =>
              unclaimedUser(candidate, index) &&
              candidate.turnId === message.turnId,
          )
        : -1;
      let ownTurn = match >= 0;
      if (message === currentPending && openTurnPromptMatch >= 0) {
        match = openTurnPromptMatch;
        ownTurn = true;
      }
      if (!message.turnId && match < 0) {
        match = projected.findIndex(
          (candidate, index) =>
            unclaimedUser(candidate, index) &&
            candidate.content === message.content,
        );
      }
      if (match < 0) {
        return isUnmatchedPendingRowStillPending(
          message,
          currentPending,
          windowOpenTurnId,
          session.openTurnId,
        );
      }
      claimedProjectedUsers.add(match);
      // The local row owns the prompt's stable identity until the turn has
      // settled. If the bounded newest page already contains turn.started,
      // the local row replaces that one canonical duplicate — in the
      // canonical row's position — during the live interval.
      if (active && message.clientId === currentPendingClientId) {
        liveProjectedUsers.set(match, {
          ...message,
          id: message.id ?? message.clientId,
          // Only this prompt's OWN turn's row lends its time: matched by
          // turn id, or by content against the turn the window shows open.
          // Any other content match can be an older turn that sent the same
          // text, and its time is not ours.
          timestamp: ownTurn
            ? (projected[match]?.timestamp ?? message.timestamp)
            : message.timestamp,
        });
      }
      return false;
    });
    let visibleProjected = projected.map(
      (message, index) => liveProjectedUsers.get(index) ?? message,
    );
    // Flow events and provider notices are appended by the single app-wide
    // orchestration stream. They are not turn rows, so the bounded turn
    // projector does not recreate them. Keep those explicit live supplements
    // alongside the REST projection without admitting ordinary full-history
    // rows from the active-chat store.
    // A failure must render exactly once — but #765 A1 flips WHICH copy wins
    // when both exist for the same turn: the local `[CHAT_ERROR]` marker
    // carries the translated copy and the Send again/New chat affordance
    // (`ChatDockBody`'s `renderOverride` — this hook's only consumer), while
    // the projected `runtimeError` part is untranslatable prose with no
    // action. Previously the marker was hidden in favour of the projected
    // part, which is exactly how the audit saw a raw
    // "No conversation found with session ID: <uuid>" with no retry. Now the
    // marker stays and that turn's projected failure PARTS are stripped
    // (real streamed content on the same row survives).
    //
    // Matched on turn identity, not on text: two turns can fail the same
    // way, and a global text match would collapse them. A marker with no
    // turn identity keeps the text-comparison fallback it had before.
    const projectedFailures = projectedTurnFailures(visibleProjected);
    const rawFailures = projectedFailures.map((turn) => ({
      ...turn,
      failure: rawErrorsByTurn.get(turn.turnId),
    }));
    const adoptedMarkers = adoptStoredFailureMarkers(
      session.messages,
      projectedFailures,
    );
    const adoptedMarkerTurnIds = new Set(
      adoptedMarkers
        .filter((message) => isLiveFailureMarker(message))
        .map((message) => message.turnId)
        .filter((turnId): turnId is string => typeof turnId === 'string'),
    );
    const markerMessages = [
      ...adoptedMarkers,
      ...storedMemoryKillMarkers(
        rawFailures,
        adoptedMarkerTurnIds,
        serverWindow.memoryContinuation,
      ),
      ...storedNewestFailureMarker(
        // The stored event's own words, else the projected part's.
        rawFailures.map((turn, index) =>
          turn.failure ? turn : (projectedFailures[index] ?? turn),
        ),
        adoptedMarkers,
      ),
    ];
    const markerFailureTurnIds = new Set(
      markerMessages
        .filter((message) => isLiveFailureMarker(message))
        .map((message) => message.turnId)
        .filter((turnId): turnId is string => typeof turnId === 'string'),
    );
    if (markerFailureTurnIds.size > 0) {
      visibleProjected = visibleProjected.flatMap((message) => {
        if (
          typeof message.turnId !== 'string' ||
          !markerFailureTurnIds.has(message.turnId) ||
          !message.contentParts?.some((part) => part.runtimeError === true)
        ) {
          return [message];
        }
        const remaining = message.contentParts.filter(
          (part) => part.runtimeError !== true,
        );
        if (remaining.length === 0) return [];
        return [
          {
            ...message,
            contentParts: remaining,
            content: remaining
              .filter((part) => part.type === 'text')
              .map((part) => part.content ?? '')
              .join(''),
          },
        ];
      });
    }
    const projectedFailureText = visibleProjected
      .map(transcriptMessageText)
      .join('\n');
    const supplementalMessages = markerMessages.filter((message) => {
      if (!isLiveSupplementalMessage(message)) return false;
      if (!isLiveFailureMarker(message)) return true;
      // A turn-identified marker owns its failure's one visible element —
      // the projected copy for that turn was stripped above.
      if (message.turnId !== undefined) return true;
      const reason = failureMarkerReason(message);
      return reason.length === 0 || !projectedFailureText.includes(reason);
    });
    const handoffBoundaries: ChatMessage[] = window.handoffs.map((handoff) => ({
      id: `conversation-handoff:${handoff.sessionId}`,
      role: 'system',
      content: '',
      timestamp: Date.parse(handoff.createdAt),
      contentParts: [
        { type: 'conversation-handoff', conversationHandoff: handoff },
      ],
    }));
    const contextBoundaryMarkers: ChatMessage[] = window.contextBoundaries.map(
      (boundary) => ({
        id: `conversation-context-boundary:${boundary.boundaryId}`,
        role: 'system',
        content: '',
        timestamp: Date.parse(boundary.consumedAt),
        contentParts: [
          {
            type: 'conversation-context-boundary',
            conversationContextBoundary: boundary,
          },
        ],
      }),
    );
    // A large turn can fill the first event page before its terminal record.
    // Preserve the latest completed live answer until the read includes that
    // turn's unelided completion. Never replace it with an unfinished prefix.
    const latestLiveAnswer = [...session.messages]
      .reverse()
      .find(
        (message) =>
          message.role === 'assistant' &&
          message.turnId &&
          message.answerEligible !== undefined,
      );
    const retainedLiveAnswer =
      latestLiveAnswer &&
      !window.events.some(
        ({ event, elided }) =>
          TURN_TERMINAL_METHODS.includes(event.method) &&
          event.turnId === latestLiveAnswer.turnId &&
          !elided,
      )
        ? latestLiveAnswer
        : undefined;
    if (retainedLiveAnswer) {
      visibleProjected = visibleProjected.filter(
        (message) =>
          message.role !== 'assistant' ||
          message.turnId !== retainedLiveAnswer.turnId,
      );
    }
    // While the first bounded page is in flight, retain only local ephemeral
    // notices; persisted transcript rows never cause a full conversation read.
    return mergeTranscriptMessages(
      visibleProjected,
      handoffBoundaries,
      contextBoundaryMarkers,
      pendingUsers.map((message) => ({
        ...message,
        id: message.id ?? message.clientId,
      })),
      supplementalMessages,
      retainedLiveAnswer ? [retainedLiveAnswer] : [],
    ).map((message) => {
      if (message.changedFiles || !message.turnId) return message;
      const changedFiles = changedFilesByTurn.get(message.turnId);
      return changedFiles ? { ...message, changedFiles } : message;
    });
  }, [
    enabled,
    executionSessionId,
    session.messages,
    session.openTurnId,
    session.openTurnShellSuperseded,
    session.orchestrationStatus,
    session.orchestrationTurnOpen,
    openTurnProjected,
    runningTools,
    liveOpenTurnId,
    session.status,
    session.conversationActivity,
    session.sendAwaitingTurnStart,
    session.stopSettledTurnId,
    changedFilesByTurn,
    arrivals,
    replay,
    projectedOpenThread,
    projectedOpenTurn?.turnId,
    window.events,
    window.hasMore,
    window.settled,
    serverWindow.memoryContinuation,
    stitchedEvents,
    partialTurnStartEventIds,
    window.sessionLineage,
    window.handoffs,
    window.contextBoundaries,
  ]);

  const retainingTurnInFlight = isTurnInFlight(session);
  useEffect(() => {
    if (
      !connection ||
      connection.binding.affinity.kind === 'host' ||
      contextTarget?.record ||
      !enabled ||
      replay ||
      !window.settled ||
      window.loading ||
      window.error ||
      serverWindow.catchingUp ||
      liveGap ||
      retainingTurnInFlight ||
      !session.conversationId ||
      !messages.length
    )
      return;
    const latest = activeChatsStore.getSnapshot()[session.id];
    if (
      !latest ||
      latest.conversationId !== session.conversationId ||
      !chatBelongsToStation(latest, connection)
    )
      return;
    const copy = retainChatTranscript(
      connection.binding,
      session.conversationId,
      messages,
    );
    if (JSON.stringify(copy) !== JSON.stringify(latest.retainedTranscript))
      activeChatsStore.updateChat(session.id, { retainedTranscript: copy });
  }, [
    connection,
    contextTarget?.record,
    enabled,
    replay,
    window.settled,
    window.loading,
    window.error,
    serverWindow.catchingUp,
    liveGap,
    retainingTurnInFlight,
    session.id,
    session.conversationId,
    messages,
  ]);

  const rowsWithheld =
    enabled &&
    !replay &&
    (serverWindow.catchingUp || liveGap || failedTailWithheld);
  // The live row is hidden for a turn these rows already show. After a
  // catch-up that could not find the turn's start, they still hold what
  // streamed since, and so does the live row.
  const mayShowSupersededTurn = Boolean(
    enabled &&
      !replay &&
      !rowsWithheld &&
      !openTurnProjected &&
      session.openTurnShellSuperseded &&
      session.orchestrationTurnOpen,
  );
  // Only the server's word: after the gap this client's own open turn may be
  // one that has since ended.
  const supersededTurnId = serverOpenTurn?.turnId;
  const supersededTurnShown = useMemo(
    () =>
      mayShowSupersededTurn &&
      openTurnHasRow(stitchedEvents, projectedOpenThread, supersededTurnId),
    [
      mayShowSupersededTurn,
      stitchedEvents,
      projectedOpenThread,
      supersededTurnId,
    ],
  );

  return {
    ...window,
    ...(unavailable
      ? { error: new Error('The owning Station connection is unavailable.') }
      : {}),
    loading: resolving || window.loading,
    // Events stay stitched (a live approval in the tail stays answerable),
    // as they do while catching up; only the rows are withheld.
    events: stitchedEvents,
    enabled,
    catchingUp: !replay && (serverWindow.catchingUp || liveGap),
    /** `error` is still being re-read; not yet a failure to report. */
    recovering,
    openTurnProjected: openTurnProjected || supersededTurnShown,
    messages: rowsWithheld
      ? EMPTY_MESSAGES
      : enabled
        ? messages
        : EMPTY_MESSAGES === session.messages
          ? EMPTY_MESSAGES
          : messages,
  };
}
