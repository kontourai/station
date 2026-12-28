import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  isSettledRequest,
  useHeldDuringCatchUp,
} from '../../hooks/orchestration/heldDuringCatchUp';
import type { ChatStreamStatus } from '../../hooks/orchestration/useChatStreamStatus';
import { useStationOutlivesApp } from '../../hooks/useStationOutlivesApp';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import type { ChatSession } from '../../types';
import { requestsWaitingOnUser } from '../../utils/waiting-approvals';
import {
  namedBackgroundWork,
  useChatBackgroundWork,
} from '../chat/BackgroundTaskActivity';
import { LazyBoundary } from '../LazyBoundary';
import {
  claimApprovalThreads,
  OPEN_APPROVAL_QUEUE_EVENT,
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
 * Whether the user can see this element now: connected, not inside a hidden
 * or inert subtree (a phone's Chats list, a New chat draft or a child chat
 * covers the retained chat that way), and laid out where the browser can say.
 */
function shownToUser(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest('[hidden], [inert]'))
    return false;
  return (
    typeof element.checkVisibility !== 'function' || element.checkVisibility()
  );
}

/**
 * Tracks {@link shownToUser} for `element` while `watch` holds: covers toggle
 * `hidden`/`inert` on an ancestor, and a stylesheet can hide a pane, so both
 * attribute changes and intersection changes re-check it.
 */
function useShownToUser(element: HTMLElement | null, watch: boolean): boolean {
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    if (!element || !watch) {
      setShown(false);
      return;
    }
    const check = () => setShown(shownToUser(element));
    check();
    const attributes = new MutationObserver(check);
    attributes.observe(document.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'inert'],
    });
    const layout =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver(check);
    layout?.observe(element);
    return () => {
      attributes.disconnect();
      layout?.disconnect();
    };
  }, [element, watch]);
  return shown;
}

/**
 * The chat pane's composer status pill, derived from the chat's own record
 * (`deriveChatStatus`). While the pill is actually visible to the user and
 * presenting this chat's approvals, it claims the chat's threads, so the
 * app-wide approval queue does not float a second copy of the same decision
 * over the pane. A pane that stays mounted under a cover (the phone's Chats
 * list) claims nothing, so the app-wide pill still shows the request.
 *
 * `statusInPill` says whether the host may leave the chat's status to the
 * pill: true while it loads and once it shows, false if its chunk could not
 * load — then the host keeps its inline status surfaces and nothing is
 * claimed, so the approval stays reachable from the transcript and the
 * app-wide pill.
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
  const [host, setHost] = useState<HTMLElement | null>(null);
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
  };
  useEffect(() => {
    if (enabled) void loadChatStatusPillView().catch(() => undefined);
  }, [enabled]);

  const threadIds = useMemo(
    () =>
      [
        activeSession.id,
        activeSession.conversationId,
        activeSession.currentSessionId,
        activeSession.conversationActivity?.openTurn?.threadId,
      ].filter((id): id is string => Boolean(id)),
    [
      activeSession.id,
      activeSession.conversationId,
      activeSession.currentSessionId,
      activeSession.conversationActivity?.openTurn?.threadId,
    ],
  );
  const showingConversationStatus =
    enabled &&
    view === 'mounted' &&
    streamStatus?.kind !== 'blocked' &&
    streamStatus?.kind !== 'reconnecting' &&
    streamStatus?.kind !== 'catching-up';
  const hasApprovalToPresent =
    showingConversationStatus &&
    !stopping &&
    pendingApprovals.length > 0 &&
    !observationUnavailable;
  const presentingApproval =
    useShownToUser(host, hasApprovalToPresent) && hasApprovalToPresent;
  useEffect(() => {
    if (!presentingApproval) return;
    return claimApprovalThreads(threadIds);
  }, [presentingApproval, threadIds]);

  // Each tap goes to the next of this chat's requests, so every one of them
  // is reachable from the pill; one that cannot be brought on screen opens
  // the queue, which then lists every request.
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
    const controller = new AbortController();
    revealing.current = controller;
    let shown: boolean | undefined;
    try {
      shown = await revealApprovalCard(
        reference ?? { requestId, threadId: latestThreadId.current },
        document,
        controller.signal,
      );
    } catch {
      shown = false;
    } finally {
      if (revealing.current === controller) revealing.current = undefined;
    }
    if (shown === false && !controller.signal.aborted)
      window.dispatchEvent(new Event(OPEN_APPROVAL_QUEUE_EVENT));
  }, []);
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
          onRepair: () => openConnectionsModal({ mode: 'request-access' }),
          onResync,
          onRecoveryFocus,
          onMounted,
          onOpenAgents,
          onHost: setHost,
        }}
      />
    ),
  };
}
