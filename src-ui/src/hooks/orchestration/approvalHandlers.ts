import type { InputRequestDecisionOption } from '@kontourai/station-contracts/input-request';
import { requestBoundCallIds } from '@kontourai/station-contracts/runtime-event-content';
import {
  APPROVAL_SESSION_GRANTS_MENU_LABEL,
  approvalDecisionBody,
  approvalDecisionLayout,
  decisionOptionResponse,
  inputRequestFromRequestEvent,
  inputRequestOutcome,
  inputRequestSummary,
  inputRequestUrlFromRequestEvent,
  isCardAnsweredRequestEvent,
  isInputRequestEvent,
} from '@kontourai/station-shared/input-request';
import { requestIdsSettledByTurnAbort } from '@kontourai/station-shared/request-settlement';
import {
  SESSION_ALL_GRANT_LABEL,
  STATION_BROWSER_SERVER_GRANT_LABEL,
  toolRequestAllGrantFromPayload,
  toolRequestDisplayName,
  toolRequestFromPayload,
  toolRequestGrantLabel,
  toolRequestPreviewFromPayload,
  toolRequestRuleGrantFromPayload,
  toolRequestServerGrantFromPayload,
  toolRequestSessionGrantFromPayload,
} from '@kontourai/station-shared/tool-request-preview';
import { toolPurposeView } from '../../components/chat/tool-display-view';
import type { StationStateScope } from '../../connections/station-state';
import {
  activeChatsStore,
  type ChatUIState,
} from '../../contexts/active-chats-store';
import { navigationStore } from '../../contexts/NavigationContext';
import { toastStore } from '../../contexts/ToastContext';
import { describeStationFailure } from '../../utils/stationFailure';
import { isChatInForeground } from './chatForeground';
import { contentRefreshVersion } from './contentRefresh';
import { isReplayThread } from './replay/replay-registry';
import {
  openInputRequestRecordPart,
  settleInputRequestRecordPart,
} from './streamHandlers';
import type { OrchestrationEvent } from './types';

export function handleRequestOpenedEvent(
  apiBase: string,
  event: Extract<OrchestrationEvent, { method: 'request.opened' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat) return;
  // The record is written for an asynchronous question too, as the
  // projection does; only the pending bookkeeping below is for blocking ones.
  openLiveInputRequestRecord(event, station);

  if (event.blocking === false) return;

  const pendingApprovals = [...(chat.pendingApprovals || [])];
  const newlyOpened = !pendingApprovals.includes(event.requestId);
  if (newlyOpened) pendingApprovals.push(event.requestId);
  // #3071: the turn this request names, read by the shared settle rule when
  // a turn ends (`settlePendingApprovalsOnTurnEnd`). A re-opened request is
  // a new ask, so its binding is this event's, or none.
  const { [event.requestId]: _reopened, ...otherTurnIds } =
    chat.pendingApprovalTurnIds ?? {};
  chatStore.updateChat(event.threadId, {
    pendingApprovals,
    pendingRequestKinds: {
      ...chat.pendingRequestKinds,
      [event.requestId]: isInputRequestEvent(event) ? 'input' : 'approval',
    },
    pendingApprovalTurnIds:
      typeof event.turnId === 'string'
        ? { ...otherTurnIds, [event.requestId]: event.turnId }
        : otherTurnIds,
    // A request that opens (again) waits on the user, whatever an earlier
    // answer under the same id left behind. A re-delivered event for a
    // request already pending changes nothing.
    ...(newlyOpened && chat.answeredApprovals?.includes(event.requestId)
      ? {
          answeredApprovals: chat.answeredApprovals.filter(
            (id) => id !== event.requestId,
          ),
        }
      : {}),
    orchestrationStatus: 'awaiting-approval',
  });

  raiseRequestOpenedToast(apiBase, event, station);
}

/**
 * #3390: the open turn's record of this request, mirroring the projection's
 * rule: every form, and an approval no call on the shell carries.
 */
function openLiveInputRequestRecord(
  event: Extract<OrchestrationEvent, { method: 'request.opened' }>,
  station?: StationStateScope,
) {
  // The record names the exact opened event; a frame without one has
  // nothing to name, and the projection writes the row once it is durable.
  if (!event.eventId) return;
  const form = inputRequestFromRequestEvent(event);
  const base = {
    requestId: event.requestId,
    threadId: event.threadId,
    eventId: event.eventId,
    outcome: 'pending' as const,
  };
  if (form) {
    openInputRequestRecordPart(
      event,
      {
        ...base,
        kind: 'form',
        requester: form.requester,
        message: inputRequestSummary(form.message),
      },
      undefined,
      station,
    );
    return;
  }
  const link = inputRequestUrlFromRequestEvent(event);
  if (link) {
    openInputRequestRecordPart(
      event,
      {
        ...base,
        kind: 'url',
        requester: link.requester,
        message: inputRequestSummary(link.message),
      },
      undefined,
      station,
    );
    return;
  }
  if (event.requestType !== 'approval' && event.requestType !== 'permission')
    return;
  const toolCallId = event.payload?.toolCallId;
  openInputRequestRecordPart(
    event,
    {
      ...base,
      kind: 'decision',
      requester:
        toolRequestDisplayName(
          toolRequestFromPayload(event.payload).toolName,
        ) || 'A tool call',
      message: event.title,
    },
    typeof toolCallId === 'string' ? toolCallId : undefined,
    station,
  );
}

/**
 * The toast a `request.opened` raises, without the chat state the live event
 * also writes. A reload rebuilds the toasts of requests a snapshot reports
 * open (`hydrateOpenApprovalToasts`), and must not replay the state: the
 * snapshot already holds it, and setting `awaiting-approval` again would
 * contradict a turn that ended after the request opened.
 */
export function raiseRequestOpenedToast(
  apiBase: string,
  event: Extract<OrchestrationEvent, { method: 'request.opened' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat || event.blocking === false) return;
  // A form or a link has no one-click answer; the pending-requests card
  // collects it (a link's Allow would claim it was opened).
  if (isCardAnsweredRequestEvent(event)) return;

  const agentName = chat.agentName || chat.agentSlug || event.provider;
  // #1545: the tool name alone ("Codex wants to use Bash") is not a decision an
  // operator can make. `toolRequestPreview` derives the one field that says
  // what the call will do — the command, the file, the pattern — bounded,
  // single-line and secret-redacted.
  //
  // Read the payload through the shared helpers, never by indexing one key: the
  // adapters do not agree on a name. Claude's `canUseTool` publishes
  // `toolInput`, ACP publishes `rawInput` (so every ACP engine, Gemini
  // included), the station-agent adapter publishes `toolArgs`, and Codex — which
  // Station cannot intercept at all — publishes its raw request params with no
  // argument bag, handled by `toolRequestPreviewFromPayload`'s fallback.
  const { toolName: payloadToolName } = toolRequestFromPayload(event.payload);
  const displayName = toolRequestDisplayName(payloadToolName);
  // The title fallback is adapter display text (Codex: the literal command),
  // so it is shown in the same sanitised, bounded form as a tool name (#3382).
  const toolName =
    displayName ||
    (typeof event.title === 'string'
      ? toolRequestDisplayName(event.title)
      : undefined) ||
    'Tool request';
  const purpose = toolPurposeView(event) ?? toolPurposeView(event.payload);
  const preview = toolRequestPreviewFromPayload(event.payload);
  const toolPreview = [purpose ? `Why: ${purpose}` : '', preview]
    .filter(Boolean)
    .join(' · ');
  // Only name the tool in the grant label when the payload actually reported
  // one. The `event.title` fallback is adapter display text — for Codex it is
  // the literal shell command — and "Allow <a whole command line> for this
  // session" would both mislead about the grant's scope and swamp the button.
  // The inline card uses the same helper (#2316).
  // #2915/#2916: says what a session answer grants for THIS request, and is
  // undefined where none is offered (a plan exit, an ask rule).
  const grantLabel = toolRequestGrantLabel(
    payloadToolName,
    toolRequestSessionGrantFromPayload(event.payload),
  );
  if (
    isReplayThread(event.threadId) ||
    chat.approvalToasts?.has(event.requestId)
  )
    return;

  showApprovalToast(
    apiBase,
    event,
    {
      toolName,
      toolPreview,
      agentName,
      conversationTitle: chat.title,
      grantLabel,
      ...(toolRequestServerGrantFromPayload(event.payload) === 'server'
        ? { serverGrantLabel: STATION_BROWSER_SERVER_GRANT_LABEL }
        : {}),
      ...ruleGrantLabelView(event.payload),
      ...(toolRequestAllGrantFromPayload(event.payload)
        ? { allGrantLabel: SESSION_ALL_GRANT_LABEL }
        : {}),
    },
    station,
  );
}

type ApprovalToastView = {
  toolName: string;
  toolPreview: string;
  agentName: string;
  conversationTitle?: string;
  grantLabel?: string;
  /** Set only when the request offers the Station browser server grant. */
  serverGrantLabel?: string;
  /** Set only when the request offers the command-prefix grant. */
  ruleGrantLabel?: string;
  /** Set only when the request offers the session-wide grant. */
  allGrantLabel?: string;
};

function ruleGrantLabelView(payload: Record<string, unknown> | undefined): {
  ruleGrantLabel?: string;
} {
  const ruleGrant = toolRequestRuleGrantFromPayload(payload);
  return ruleGrant ? { ruleGrantLabel: ruleGrant.label } : {};
}

function showApprovalToast(
  apiBase: string,
  event: Extract<OrchestrationEvent, { method: 'request.opened' }>,
  view: ApprovalToastView,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  // docs/design/event-content-spill.md: a request whose content (or the
  // content of the call it gates, such as a Codex file change's diff) was
  // stored out of line is allowed only from its card, once loaded.
  const needsContentLoad = requestNeedsContentLoad(event, station);
  const answer = (
    decision: 'accept' | 'acceptForSession' | 'decline',
    sessionGrantScope?: 'server' | 'rule' | 'all',
  ) => {
    const chat = chatStore.getChatForExecutionSession(event.threadId);
    if (
      !isChatInForeground({
        chatKey: chatStore.getChatKeyForExecutionSession(event.threadId),
        threadId: event.threadId,
        conversationId: chat?.conversationId,
      })
    ) {
      navigationStore.navigate('/', {
        chat: chat?.conversationId ?? event.threadId,
        dock: 'open',
      });
    }
    void answerFromToast(
      apiBase,
      event,
      view,
      decision,
      sessionGrantScope,
      station,
    );
  };
  const toastDecision = (
    option: InputRequestDecisionOption,
    variant: 'primary' | 'secondary' | 'danger',
  ) => ({
    label: option.label,
    variant,
    onClick: () =>
      answer(decisionOptionResponse(option), option.sessionGrantScope),
  });
  const layout = approvalDecisionLayout(
    approvalDecisionBody(
      view.grantLabel,
      view.serverGrantLabel,
      view.ruleGrantLabel,
      view.allGrantLabel,
    ),
  );
  const toastId = toastStore.showToolApproval({
    sessionId:
      chatStore.getChatKeyForExecutionSession(event.threadId) ?? event.threadId,
    requestId: event.requestId,
    approvalReference: event.eventId
      ? {
          threadId: event.threadId,
          requestId: event.requestId,
          requestEventId: event.eventId,
        }
      : undefined,
    toolName: view.toolName,
    ...(view.toolPreview ? { toolPreview: view.toolPreview } : {}),
    agentName: view.agentName,
    conversationTitle: view.conversationTitle,
    // #3390: the approval's decision body, the same options the inline card
    // and the sheet render, placed the same way (chat-14,
    // `approvalDecisionLayout`): Deny and Allow once are the two buttons, and
    // every session grant the request offered sits in one menu. Each grant's
    // label says what it covers: "Allow for Session" read as a grant for this
    // one call, and it is a standing grant for every later call to the same
    // tool until the session ends.
    // docs/design/event-content-spill.md: a request whose content was
    // stored out of line is allowed only from its card, after the card has
    // loaded all of it. The toast offers the way there, and Deny.
    actionsMenuLabel: APPROVAL_SESSION_GRANTS_MENU_LABEL,
    actions: needsContentLoad
      ? [
          // Secondary then primary, as on every approval row: Deny, then
          // Review (open the card), which stands in for Allow once.
          ...approvalDecisionBody(undefined)
            .options.filter((option) => option.effect === 'deny')
            .map((option) => toastDecision(option, 'danger')),
          {
            label: 'Review',
            variant: 'primary' as const,
            onClick: () => {
              const chat = chatStore.getChatForExecutionSession(event.threadId);
              navigationStore.navigate('/', {
                chat: chat?.conversationId ?? event.threadId,
                dock: 'open',
              });
            },
          },
        ]
      : [
          // Deny, Allow once, then the menu: the order and tones of the
          // card's and the sheet's ActionRow (secondary, primary, overflow).
          ...(layout.deny ? [toastDecision(layout.deny, 'danger')] : []),
          ...(layout.once ? [toastDecision(layout.once, 'primary')] : []),
          ...layout.sessionGrants.map((option) => ({
            ...toastDecision(option, 'secondary'),
            inMenu: true,
          })),
        ],
  });

  const chat = chatStore.getChatForExecutionSession(event.threadId);
  const approvalToasts = new Map(chat?.approvalToasts || []);
  approvalToasts.set(event.requestId, toastId);
  chatStore.updateChat(event.threadId, { approvalToasts });
}

/**
 * Whether allowing this request needs its content loaded first: the request
 * itself was spilled, the server refused an allow of it for content this
 * surface had not loaded (a 409 marks it), or a tool call it gates (by call
 * id or Codex item id) shows spilled arguments in this chat.
 */
export function requestNeedsContentLoad(
  event: Extract<OrchestrationEvent, { method: 'request.opened' }>,
  station?: StationStateScope,
): boolean {
  const chatStore = activeChatsStore.forStation(station);
  if (event.spilledContent) return true;
  if (event.eventId && contentRefreshVersion(event.threadId, event.eventId) > 0)
    return true;
  const callIds = requestBoundCallIds(event);
  if (callIds.length === 0) return false;
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  const parts = [
    ...(chat?.messages ?? []).flatMap((message) => message.contentParts ?? []),
    ...(chat?.streamingMessage?.contentParts ?? []),
  ];
  return parts.some(
    (part) =>
      typeof part.toolCallId === 'string' &&
      callIds.includes(part.toolCallId) &&
      Boolean(part.contentThreadId),
  );
}

/** Marks or unmarks a request as answered here; see `answeredApprovals`. */
function setAnswered(
  threadId: string,
  requestId: string,
  answered: boolean,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(threadId);
  if (!chat) return;
  const others = (chat.answeredApprovals ?? []).filter(
    (id) => id !== requestId,
  );
  chatStore.updateChat(threadId, {
    answeredApprovals: answered ? [...others, requestId] : others,
  });
}

/**
 * #2344: the toast used to fire the answer and forget it, so a refused or
 * failed decision showed nothing while the inline card named it. The toast
 * card is gone once clicked (the container dismisses it), so this reports
 * the outcome in its own notice, and a decision that did not land offers the
 * request again: it is still open and still waiting on the user, exactly as
 * the inline card re-enables its buttons.
 */
async function answerFromToast(
  apiBase: string,
  event: Extract<OrchestrationEvent, { method: 'request.opened' }>,
  view: ApprovalToastView,
  decision: 'accept' | 'acceptForSession' | 'decline',
  sessionGrantScope?: 'server' | 'rule' | 'all',
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  // The request stops waiting on the user at the click, not at the engine's
  // `request.resolved`: the queue card is already gone, and a status surface
  // that kept saying "Approval needed" until the round trip finished would
  // contradict it.
  setAnswered(event.threadId, event.requestId, true, station);
  try {
    // Loaded on demand: the answer path runs only after a click, so it stays
    // out of the entry chunk (same precedent as queueDrain's dispatcher). A
    // failed load is a decision that did not land, and takes the same
    // report-and-re-offer path below.
    const { answerOrchestrationRequest } = await import('./answerRequest');
    if (station && !station.isCurrent()) return;
    const outcome = await answerOrchestrationRequest(
      station?.targetApiBase ?? apiBase,
      {
        ...(station ? { requestScope: station.requestScope } : {}),
        threadId: event.threadId,
        requestId: event.requestId,
        requestEventId: event.eventId,
        decision,
        ...(sessionGrantScope ? { sessionGrantScope } : {}),
      },
    );
    if (outcome === 'already-settled') {
      toastStore.show(
        `${view.toolName}: this request is no longer open.`,
        event.threadId,
        5000,
      );
    }
  } catch (error) {
    const reason = describeStationFailure(error).body;
    setAnswered(event.threadId, event.requestId, false, station);
    if (isDeliveryUnconfirmed(error)) {
      // The decision may have landed. answerRequest keeps it locked so it is
      // never sent twice, so fresh Allow/Deny buttons here would only replay
      // the same uncertainty, each click re-raising this toast. Offer what the
      // inline card offers instead: check the request, and decide again only
      // once Station says it is still open and answerable.
      showUnconfirmedAnswerToast(apiBase, event, view, reason, station);
      return;
    }
    toastStore.show(
      `Your decision on ${view.toolName} was not delivered: ${reason}`,
      event.threadId,
      9000,
      undefined,
      undefined,
      'error',
    );
    // Only while the request is still waiting: a `request.resolved` that
    // landed meanwhile already removed it, and must not get a dead prompt.
    const chat = chatStore.getChatForExecutionSession(event.threadId);
    if (chat?.pendingApprovals?.includes(event.requestId)) {
      showApprovalToast(apiBase, event, view, station);
    }
  }
}

function isDeliveryUnconfirmed(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'approval_delivery_unconfirmed'
  );
}

/**
 * The uncertain-delivery notice: its one action checks the request. A
 * request with no opened-event id cannot be inspected (inspection is bound to
 * the exact prompt), so its notice offers no action and the decision stays
 * locked until the request resolves.
 */
function showUnconfirmedAnswerToast(
  apiBase: string,
  event: Extract<OrchestrationEvent, { method: 'request.opened' }>,
  view: ApprovalToastView,
  reason: string,
  station?: StationStateScope,
) {
  const requestEventId = event.eventId;
  toastStore.show(
    `Delivery of your decision on ${view.toolName} is not confirmed: ${reason}`,
    event.threadId,
    15000,
    requestEventId
      ? [
          {
            label: 'Check status',
            variant: 'primary',
            onClick: () =>
              void checkUnconfirmedAnswer(
                apiBase,
                event,
                requestEventId,
                view,
                station,
              ),
          },
        ]
      : undefined,
    undefined,
    'error',
  );
}

/**
 * Reads the request's current state (read-only; it sends nothing). Resolved:
 * the decision, or another, landed. Open and answerable: inspection releases
 * the lock on the uncertain decision, so the request is offered again. Still
 * unknown: the same notice, with Check status again.
 */
async function checkUnconfirmedAnswer(
  apiBase: string,
  event: Extract<OrchestrationEvent, { method: 'request.opened' }>,
  requestEventId: string,
  view: ApprovalToastView,
  station?: StationStateScope,
) {
  try {
    const { inspectApprovalAnswer } = await import('./answerRequest');
    if (station && !station.isCurrent()) return;
    const state = await inspectApprovalAnswer(
      station?.targetApiBase ?? apiBase,
      {
        ...(station ? { requestScope: station.requestScope } : {}),
        threadId: event.threadId,
        requestId: event.requestId,
        requestEventId,
      },
    );
    if (state === 'already-settled') {
      toastStore.show(
        `${view.toolName}: this request is no longer open.`,
        event.threadId,
        5000,
      );
      return;
    }
    const chat = activeChatsStore
      .forStation(station)
      .getChatForExecutionSession(event.threadId);
    if (chat?.pendingApprovals?.includes(event.requestId))
      showApprovalToast(apiBase, event, view, station);
  } catch (error) {
    if (station && !station.isCurrent()) return;
    showUnconfirmedAnswerToast(
      apiBase,
      event,
      view,
      describeStationFailure(error).body,
      station,
    );
  }
}

/**
 * #2880: the engine-side fate of a recorded decision. `unacknowledged` puts
 * the request on the chat's list; a later `acknowledged` (late ack) takes it
 * off, which clears the status note. The runtime.warning that accompanies an
 * unacknowledged decision is shown by its own handler.
 */
export function handleRequestDeliveryEvent(
  event: Extract<OrchestrationEvent, { method: 'request.delivery' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat) return;
  // The note speaks for a live engine; a report settled after the session
  // ended (a cancel written during teardown) must not re-add what
  // `session.exited` cleared.
  if (
    event.outcome === 'unacknowledged' &&
    chat.orchestrationStatus === 'exited'
  )
    return;
  const others = (chat.unacknowledgedDecisions || []).filter(
    (decision) => decision.requestId !== event.requestId,
  );
  chatStore.updateChat(event.threadId, {
    unacknowledgedDecisions:
      event.outcome === 'unacknowledged'
        ? [
            ...others,
            {
              requestId: event.requestId,
              reason:
                event.reason === 'invalid-reply'
                  ? 'invalid-reply'
                  : 'no-acknowledgement',
            },
          ]
        : others,
  });
}

export function handleRequestResolvedEvent(
  event: Extract<OrchestrationEvent, { method: 'request.resolved' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  if (!station || station.binding.affinity.kind === 'host')
    void import('./answerRequest')
      .then(({ forgetApprovalAnswer }) =>
        forgetApprovalAnswer(event.threadId, event.requestId),
      )
      .catch(() => undefined);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat) return;
  settleInputRequestRecordPart(
    event,
    (kind) => inputRequestOutcome(kind, event.status),
    station,
  );

  const pendingApprovals = (chat.pendingApprovals || []).filter(
    (id) => id !== event.requestId,
  );
  const { [event.requestId]: _resolved, ...pendingApprovalTurnIds } =
    chat.pendingApprovalTurnIds ?? {};
  const approvalToasts = new Map(chat.approvalToasts || []);
  const toastId = approvalToasts.get(event.requestId);
  if (toastId) {
    toastStore.dismiss(toastId);
  }
  approvalToasts.delete(event.requestId);
  chatStore.updateChat(event.threadId, {
    pendingApprovals,
    pendingRequestKinds: Object.fromEntries(
      Object.entries(chat.pendingRequestKinds ?? {}).filter(
        ([id]) => id !== event.requestId,
      ),
    ),
    pendingApprovalTurnIds,
    answeredApprovals: (chat.answeredApprovals ?? []).filter(
      (id) => id !== event.requestId,
    ),
    approvalToasts,
    ...(event.blocking === false
      ? {}
      : {
          orchestrationStatus:
            pendingApprovals.length > 0 ? 'awaiting-approval' : 'running',
        }),
  });
}

type PendingApprovalState = Pick<
  ChatUIState,
  | 'pendingApprovals'
  | 'pendingRequestKinds'
  | 'answeredApprovals'
  | 'pendingApprovalTurnIds'
  | 'approvalToasts'
>;

/**
 * #3071: the store's side of the shared settle rule. The server's session
 * summary (so every snapshot's `openRequestIds`), its respond path and the
 * CLI fold the log through `requestIdsSettledByTurnAbort`; a client that
 * folded `request.opened` live and then hears the turn end must reach the
 * same list, or a snapshot reconnect and a live stream disagree about what
 * is still pending. The rule reads the facts the chat recorded — each
 * pending request's turn binding — and this terminal: a request naming the
 * ended turn is settled, one naming no turn (or one whose binding a snapshot
 * never carried) is kept, and an ordinary completion settles nothing.
 *
 * The rule's positional arm (a recovery abort settling every request opened
 * in the dead turn's window) needs that turn's `turn.started`, which the
 * store does not keep. Live, that path is already closed: recovery resolves
 * those requests `expired` before it publishes the abort, and the
 * interrupted-turn banner that follows clears the list outright
 * (`handleSessionStateChangedEvent`).
 *
 * Returns the fields to write, or nothing when nothing settled.
 */
export function settlePendingApprovalsOnTurnEnd(
  chat: PendingApprovalState | undefined,
  event: Extract<
    OrchestrationEvent,
    { method: 'turn.aborted' | 'turn.completed' }
  >,
): PendingApprovalState | Record<never, never> {
  const pending = chat?.pendingApprovals ?? [];
  if (pending.length === 0) return {};
  const turnIds = chat?.pendingApprovalTurnIds ?? {};
  const settled = requestIdsSettledByTurnAbort([
    ...pending.map((requestId) => ({
      method: 'request.opened',
      requestId,
      turnId: turnIds[requestId],
    })),
    event,
  ]);
  if (settled.size === 0) return {};
  const approvalToasts = new Map(chat?.approvalToasts ?? []);
  for (const requestId of settled) {
    const toastId = approvalToasts.get(requestId);
    if (toastId) toastStore.dismiss(toastId);
    approvalToasts.delete(requestId);
  }
  return {
    pendingApprovals: pending.filter((requestId) => !settled.has(requestId)),
    pendingRequestKinds: Object.fromEntries(
      Object.entries(chat?.pendingRequestKinds ?? {}).filter(
        ([id]) => !settled.has(id),
      ),
    ),
    // A settled request is gone; its "answered here" mark goes with it.
    answeredApprovals: (chat?.answeredApprovals ?? []).filter(
      (requestId) => !settled.has(requestId),
    ),
    pendingApprovalTurnIds: Object.fromEntries(
      Object.entries(turnIds).filter(([requestId]) => !settled.has(requestId)),
    ),
    approvalToasts,
  };
}
