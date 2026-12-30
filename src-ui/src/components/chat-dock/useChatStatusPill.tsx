import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { applyReturnFocus } from '@kontourai/station-shared/return-focus';
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { stationPartitionKey } from '../../connections/station-state';
import { navigationStore } from '../../contexts/NavigationContext';
import {
  isSettledRequest,
  useHeldDuringCatchUp,
} from '../../hooks/orchestration/heldDuringCatchUp';
import type { ChatStreamStatus } from '../../hooks/orchestration/useChatStreamStatus';
import { useStationOutlivesApp } from '../../hooks/useStationOutlivesApp';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import type { ChatSession } from '../../types';
import type { ModelHold } from '../../utils/model-hold';
import { requestsWaitingOnUser } from '../../utils/waiting-approvals';
import {
  namedBackgroundWork,
  useChatBackgroundWork,
} from '../chat/BackgroundTaskActivity';
import { StandaloneChatPane } from '../chat/ChatInteractionContexts';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { LazyBoundary } from '../LazyBoundary';
import { openRequestInInbox } from '../notifications/request-link';
import {
  type RevealApprovalDetail,
  revealApprovalCard,
} from '../status/approvalReveal';
import type { ChatStatusInput } from '../status/chatStatus';

// The pill's derivation and rendering load on demand, outside the entry
// chunk, and are warmed as soon as a chat pane mounts.
const loadChatStatusPillView = () =>
  import('../status/ChatStatusPillView').then((module) => ({
    default: module.ChatStatusPillView,
  }));

/** Reports a chunk that could not load, once, from inside the boundary. */
function ReportUnavailable({ onUnavailable }: { onUnavailable: () => void }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: reports the failure once.
  useEffect(onUnavailable, []);
  return null;
}

/**
 * The chat pane's composer status pill, derived from the chat's own record
 * (`deriveChatStatus`).
 *
 * `statusInPill` says whether the host may leave the chat's status to the
 * pill: true while it loads and once it shows, false if its chunk could not
 * load — then the host keeps its inline status surfaces, so the approval stays
 * reachable from the transcript.
 */
export function useChatStatusPill({
  activeSession,
  agentsRefreshing,
  sessionSummary,
  stopControl,
  streamStatus,
  turnLive,
  stopping,
  enabled,
  windowRequests,
  observationUnavailable = false,
  resyncPending = false,
  onResync,
  onRecoveryFocus,
  catchingUp = false,
  apiBase,
  modelHold,
  onShowWaiting,
  onOpenAgents,
}: {
  activeSession: ChatSession;
  agentsRefreshing?: boolean;
  sessionSummary?: OrchestrationSessionSummary | null;
  stopControl?: ReactNode;
  /** The Station whose live tool record counts this chat's running tools. */
  apiBase?: string;
  /** The stream is replaying missed events (`useStreamCatchingUp`). */
  catchingUp?: boolean;
  streamStatus: ChatStreamStatus | undefined;
  turnLive: boolean;
  stopping?: ChatStatusInput['stopping'];
  enabled: boolean;
  windowRequests?: readonly (RevealApprovalDetail & {
    requestKind?: 'input' | 'approval';
  })[];
  observationUnavailable?: boolean;
  resyncPending?: boolean;
  /** Re-reads this conversation when its status could not be observed. */
  onResync?: () => void;
  /** Focus the recovered composer without changing its write permission. */
  onRecoveryFocus?: () => boolean;
  /** Messages wait or weren't sent, and what opens their list. */
  modelHold?: ModelHold;
  onShowWaiting?: () => void;
  /** Opens this chat's Agents list (pane or phone sheet). */
  onOpenAgents?: () => void;
}): {
  pill: ReactNode;
  statusInPill: boolean;
  stopInPill: boolean;
  resyncInPill: boolean;
} {
  const [view, setView] = useState<'loading' | 'mounted' | 'unavailable'>(
    'loading',
  );
  const onMounted = useCallback(() => setView('mounted'), []);
  const onUnavailable = useCallback(() => setView('unavailable'), []);
  // Requests still waiting on the user: open on the server and not yet
  // answered here (an answered one stays open until `request.resolved`).
  const pendingRequestKinds = useMemo(() => {
    const kinds = new Map(
      Object.entries(activeSession.pendingRequestKinds ?? {}),
    );
    // Known input outranks a conservative approval hint from a partial read.
    for (const request of windowRequests ?? []) {
      if (
        request.requestKind &&
        (request.requestKind === 'input' || !kinds.has(request.requestId))
      )
        kinds.set(request.requestId, request.requestKind);
    }
    return Object.fromEntries(kinds);
  }, [windowRequests, activeSession.pendingRequestKinds]);
  const livePendingApprovals = useMemo(
    () =>
      requestsWaitingOnUser({
        pendingApprovals: [
          ...new Set([
            ...(activeSession.pendingApprovals ?? []),
            ...(windowRequests ?? []).map((request) => request.requestId),
          ]),
          // Station already said these are settled; a stale window or
          // record must not keep the chat at "Needs approval".
        ].filter((requestId) => !isSettledRequest(requestId)),
        answeredApprovals: activeSession.answeredApprovals,
      }).sort(
        (left, right) =>
          Number(pendingRequestKinds[left] === 'input') -
          Number(pendingRequestKinds[right] === 'input'),
      ),
    [
      activeSession.pendingApprovals,
      pendingRequestKinds,
      activeSession.answeredApprovals,
      windowRequests,
    ],
  );
  // A reconnect's replay must not run the count up and back down.
  const pendingApprovals = useHeldDuringCatchUp(
    livePendingApprovals,
    catchingUp,
  );
  const inputCount = pendingApprovals.filter(
    (id) => pendingRequestKinds[id] === 'input',
  ).length;
  const approvalCount = pendingApprovals.length - inputCount;
  const stationOutlivesApp = useStationOutlivesApp();
  const backgroundWork = namedBackgroundWork(
    useChatBackgroundWork(
      activeSession.id,
      apiBase,
      activeSession.backgroundTasks,
    ),
  );
  const input: ChatStatusInput = {
    observationUnavailable,
    resyncPending,
    approvalCount,
    inputCount,
    stream: streamStatus,
    turnLive,
    stopping,
    // Not while a request is merely answered and unresolved: that waits on
    // the engine, not on the user.
    waitingOnUser:
      activeSession.orchestrationStatus === 'awaiting-approval' &&
      (activeSession.pendingApprovals?.length ?? 0) === 0,
    activity: activeSession.conversationActivity,
    activityHint: activeSession.activityHint,
    turnStartedAt: activeSession.openTurnStartedAt,
    sendAwaitingTurnStart: activeSession.sendAwaitingTurnStart,
    agentsRefreshing,
    stationHasSend: activeSession.pendingSendStationHasIt,
    stationOutlivesApp,
    // The same work the chat's background strip counts.
    ...(backgroundWork ? { backgroundWork } : {}),
    ...(modelHold ? { modelHold } : {}),
  };
  useEffect(() => {
    if (enabled) void loadChatStatusPillView().catch(() => undefined);
  }, [enabled]);

  const showingConversationStatus =
    enabled &&
    view === 'mounted' &&
    streamStatus?.kind !== 'blocked' &&
    streamStatus?.kind !== 'reconnecting' &&
    streamStatus?.kind !== 'catching-up';
  // Each tap goes to the next of this chat's requests, so every one of them
  // is reachable from the pill; one that cannot be brought on screen opens
  // the Inbox at its row.
  const next = useRef(0);
  const requestKey = pendingApprovals.join('\u0000');
  const latestRequests = useRef(pendingApprovals);
  latestRequests.current = pendingApprovals;
  const latestWindowRequests = useRef(windowRequests);
  latestWindowRequests.current = windowRequests;
  const latestThreadId = useRef(
    activeSession.currentSessionId ?? activeSession.id,
  );
  latestThreadId.current = activeSession.currentSessionId ?? activeSession.id;
  const pane = useContext(StandaloneChatPane);
  const connection = useOptionalConversationConnection();
  const focusOnBack =
    enabled &&
    pane &&
    connection?.requestScope?.isCurrent() &&
    (pane.id === activeSession.conversationId || pane.id === activeSession.id)
      ? JSON.stringify([
          'chat-request',
          stationPartitionKey(connection.station ?? connection.apiBase),
          connection.requestScope.authorityKey,
          pane.id,
        ])
      : undefined;
  // Review is gone after an answer. Start Tab at this chat's named
  // section without opening the soft keyboard or scrolling the transcript.
  useEffect(() => {
    const root = pane?.root.current;
    if (!root || !focusOnBack || !navigationStore.takeBackFocus(focusOnBack))
      return;
    if (
      document.querySelector(
        '[aria-modal="true"], [role="alertdialog"], dialog[open]',
      ) ||
      root.closest('[inert], [hidden], [aria-hidden="true"]') ||
      root.checkVisibility?.() === false
    )
      return;
    const active = document.activeElement;
    if (active === document.body) root.focus({ preventScroll: true });
    // When the unanswered Inbox row disappears, its fallback may still
    // hold focus. Only the shared helper can recognize its own substitute.
    else if (
      active &&
      active !== document.documentElement &&
      active.contains(root)
    )
      applyReturnFocus([root]);
  }, [focusOnBack, pane]);

  const revealing = useRef<AbortController>(undefined);
  const threadId = latestThreadId.current;
  useLayoutEffect(() => {
    void activeSession.id;
    void threadId;
    return () => {
      revealing.current?.abort();
      revealing.current = undefined;
    };
  }, [activeSession.id, threadId]);
  const onRevealApproval = useCallback(async () => {
    const requests = latestRequests.current;
    if (requests.length === 0 || revealing.current) return;
    const requestId = requests[next.current % requests.length]!;
    next.current += 1;
    const reference = latestWindowRequests.current?.find(
      (request) => request.requestId === requestId,
    );
    const request = reference ?? {
      requestId,
      threadId: latestThreadId.current,
    };
    const controller = new AbortController();
    revealing.current = controller;
    let shown: boolean | undefined;
    try {
      shown = await revealApprovalCard(request, document, controller.signal);
    } catch {
      shown = false;
    } finally {
      if (revealing.current === controller) revealing.current = undefined;
    }
    if (shown === false && !controller.signal.aborted)
      openRequestInInbox(focusOnBack ? { ...request, focusOnBack } : request);
  }, [focusOnBack]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new request set restarts the cycle.
  useEffect(() => {
    next.current = 0;
  }, [requestKey]);

  if (!enabled)
    return {
      pill: null,
      statusInPill: false,
      stopInPill: false,
      resyncInPill: false,
    };
  return {
    statusInPill: view !== 'unavailable',
    resyncInPill:
      showingConversationStatus && observationUnavailable && !!onResync,
    // A question can hide its own status. Keep Stop in the composer.
    stopInPill: !!stopControl && inputCount === 0 && view === 'mounted',
    pill: (
      <LazyBoundary
        key={activeSession.id}
        load={loadChatStatusPillView}
        shareAcrossMounts
        pending={null}
        unavailable={() => <ReportUnavailable onUnavailable={onUnavailable} />}
        componentProps={{
          input,
          sessionSummary,
          stopControl: inputCount === 0 ? stopControl : undefined,
          onRevealApproval,
          onShowWaiting,
          onRepair: () => openConnectionsModal({ mode: 'request-access' }),
          onResync,
          onRecoveryFocus,
          onMounted,
          onOpenAgents,
        }}
      />
    ),
  };
}
