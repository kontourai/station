import type { OwnedSessionActivity } from '@kontourai/station-contracts/orchestration';
import type { ProviderDurabilityProfile } from '@kontourai/station-contracts/provider';
import { SESSION_RECOVERY_FAILED_CODE } from '@kontourai/station-contracts/provider-failure';
import type { ProviderRuntimeErrorEvent } from '@kontourai/station-contracts/runtime-events';
import { isInputRequestEvent } from '@kontourai/station-shared/input-request';
import { providerFailure } from '../../providers/provider-failure.js';
import { runEngineOutsideStationServerScope } from '../../security/station-server-scope.js';
import { raceWithSignal, throwIfAborted } from '../../utils/bounded-async.js';
import { ReceiverExecutionRefusal } from '../projects/project-contribution-service.js';
import { withEngineStartPreparation } from './engine-start-preparation.js';

export { SESSION_RECOVERY_FAILED_CODE } from '@kontourai/station-contracts/provider-failure';

import { createHash } from 'node:crypto';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  type ChildWorkSessionView,
  projectDelegateChildWork,
} from '@kontourai/station-contracts/child-work';
import {
  type ClientOrigin,
  clientOriginSender,
  isClientOrigin,
} from '@kontourai/station-contracts/client-origin';
import { isLowContentPrompt } from '@kontourai/station-contracts/conversation-title';
import { sessionDeliveryChannels } from '@kontourai/station-contracts/engine-capability-matrix';
import type {
  AgentRunFailureKind,
  AgentRunStatus,
  AgentRunSummary,
  ConversationTurnActivity,
  EngineStartWaitObservation,
  OrchestrationDelegationContext,
  OrchestrationPeerPendingRequest,
  OrchestrationSessionSummary,
  TerminalAttribution,
  TurnProgressObservation,
} from '@kontourai/station-contracts/orchestration';
import type {
  ApprovalMode,
  EngineId,
  ModelLaunchPlan,
  ModelSelectionReceipt,
  ProviderSession,
  ProviderSessionStartInput,
} from '@kontourai/station-contracts/provider';
import {
  ENGINE_SESSION_BINDING_DEAD_CODE,
  ENGINE_TURN_FAILED_CODE,
  isApprovalMode,
  isEngineApprovalReviewer,
  MODEL_LAUNCH_PLAN_METADATA_KEY,
  MODEL_SELECTION_RECEIPT_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import { runtimeEventContentText } from '@kontourai/station-contracts/runtime-event-content';
import {
  type CanonicalRuntimeEvent,
  isDeferredRetriableTurnError,
  isProviderTriggeredTurn,
  PROVIDER_TURN_TRIGGER,
} from '@kontourai/station-contracts/runtime-events';
import type { SessionLifecycleState } from '@kontourai/station-contracts/session-lifecycle';
import { sessionLifecycleOutcome } from '@kontourai/station-contracts/session-lifecycle';
import {
  type TenantExecutionContext,
  tenantExecutionContextFromSession,
} from '@kontourai/station-contracts/tenancy';
import { unframeAgentMessage } from '@kontourai/station-shared/agent-message-frame';
import { requestIdsSettledByTurnAbort } from '@kontourai/station-shared/request-settlement';
import { withoutCompletedTurnRecovery } from '@kontourai/station-shared/runtime-event-projection';
import {
  type ProviderAdapterShape,
  SessionStartRefusedError,
} from '../../providers/adapter-shape.js';
import type { IProviderAdapterRegistry } from '../../providers/provider-interfaces.js';
import { withTenantExecutionContext } from '../../runtime/bootstrap/runtime-tenant-context.js';
import { safeSanitizeUIBlockEventProvenance } from '../../runtime/conversation/ui-block-provenance.js';
import { errorMessage } from '../../utils/error-message.js';
import { receiptBus } from '../infra/receipt-bus.js';
import {
  EngineStartCancelledError,
  type RuntimeEngineStartLease,
} from '../infra/resource-posture.js';
import { deriveAttachedSourceActivity } from './attached-source-activity.js';
import { assertDispatchCwdUnmoved } from './dispatch-cwd-admission.js';
import type { EventStore } from './event-store.js';
import { isStationChatFolder } from './no-project-chat-folder.js';
import {
  projectRequestAnswerability,
  type SessionAnswerabilityObservation,
} from './open-requests.js';
import { sessionAgentStartUnavailableReason } from './session-agent-start-policy.js';
import {
  acceptsTurnTerminalEvent,
  activeTurnIdForEvents,
  isUnattributedRuntimeError,
  nextTurnIdentityAnchor,
  projectReadTurnOutcomes,
  projectSessionLifecycle,
  type TurnIdentityAnchor,
  turnIdentityAnchorForEvents,
} from './session-lifecycle-service.js';
import { SessionStartIndeterminateError } from './session-turn-boundary-binding.js';

const ATTACHED_SESSION_PROJECT_SLUG_MAX_LENGTH = 512;
/** archive#1462: bounds the candidate list replayed out of event metadata. */
const ATTACHED_SESSION_PROJECT_CANDIDATES_MAX = 16;
const DISPLAY_TITLE_MAX_LENGTH = 120;

/**
 * A turn is in-flight (roadmap archive#761) exactly when the most recent of
 * {turn.started, turn.completed, turn.aborted, runtime.error, session.exited}
 * in the thread's event log is a `turn.started` — i.e. a turn.started with no
 * matching completion yet. Deliberately NOT derived from `lifecycleState`:
 * that fold's `running` value is overloaded to also mean "session is
 * live/connected" (session.started/session.configured both project to
 * `running` before any turn has ever begun), so it cannot distinguish an
 * idle-but-connected session from one mid-turn. Approval pauses
 * (request.opened/resolved) intentionally do not touch this — a turn stays
 * open across an in-turn approval, which is exactly the case a deploy must
 * not restart through.
 *
 * `runtime.error` closes the turn (archive#761 review finding): none of the four
 * adapters that can fail a turn (claude-adapter's `consumeMessages` catch,
 * codex-adapter-notifications' `'error'` notification case, acp-adapter's
 * `prompt().catch()`, station-agent-adapter's stream-`failed` and
 * `failTurn()` paths — plus orchestration-service's own dead-adapter-stream
 * handler) ever emits `turn.aborted`/`turn.completed` on failure; without
 * this, the latest tracked event stays `turn.started` forever and
 * `hasActiveTurn` is permanently stuck `true`, rotting the deploy-drain
 * safety property (every future deploy would need `--force`). Audited every
 * `runtime.error` publish site (2026-07-24): all are the final event for
 * that turn along every code path that reaches them — claude-adapter's and
 * station-agent-adapter's turn/session loops always clear their active-turn
 * tracking in the same branch, and acp-adapter's is one arm of a mutually
 * exclusive `.then()`/`.catch()` pair with `turn.completed`. Two sites
 * (codex's `retriable`/`willRetry` error, and orchestration-service's
 * adapter-stream-restart error) are not airtight proof the underlying turn
 * itself is over — codex may retry the same turn without a new
 * `turn.started`, and a restarted adapter-stream consumer may still receive
 * a legitimate later `turn.completed` for a turn that kept running through
 * the hiccup. Both are safe here regardless, because this function folds
 * events in order and always keeps the *latest* tracked event: a genuine
 * later `turn.completed`/`turn.started` still overrides an earlier
 * `runtime.error` exactly as it would override any other stale signal. The
 * only residual gap is a transient window — between a non-terminal
 * `runtime.error` and that eventual real completion event, `hasActiveTurn`
 * under-reports (reads false while the turn is technically still live) —
 * which self-heals the moment the real event arrives and is a strictly
 * smaller, self-correcting risk than the permanent-stuck-`true` bug this
 * closes. The canonical fix (adapters emitting a proper terminal turn event
 * on failure instead of relying on this compensating fold) is deferred to
 * phase 2.
 */
function hasOpenTurn(events: CanonicalRuntimeEvent[]): boolean {
  return activeTurnIdForEvents(events) !== undefined;
}

/**
 * Whether the Session's latest turn ended with a completion at the engine's
 * output limit, with no turn open after it: the Session's last reply is
 * incomplete although its turn completed. Read from the same turn-scoped
 * terminal fact as the turn's end time ({@link latestTurnTerminalEvent}), so
 * the two can never describe different turns: a delayed completion of an
 * earlier turn is neither this turn's end nor its finish reason.
 */
function latestTurnCutOff(
  events: CanonicalRuntimeEvent[],
): 'max-tokens' | undefined {
  if (hasOpenTurn(events)) return undefined;
  const terminal = latestTurnTerminalEvent(events);
  return terminal?.method === 'turn.completed' &&
    terminal.finishReason === 'max-tokens'
    ? 'max-tokens'
    : undefined;
}

/**
 * Event families that mean a conversation has had ACTIVITY and so cannot be a
 * Draft (#2310). Turn facts, because the conversation history's own message
 * count (`EventStore.projectConversationHistoryEvent`) counts exactly
 * `turn.started`/`turn.completed`, and "has messages" must not be decided two
 * ways. Content and tool events too (review L4): the nightly home holds a
 * continuation child that streamed text and started a tool with no
 * `turn.started` of its own, and output is not what a Draft looks like.
 */
export const DRAFT_ENDING_TURN_METHODS = [
  'turn.started',
  'turn.completed',
] as const;
export const DRAFT_ENDING_METHOD_PREFIXES = ['content.', 'tool.'] as const;

function isDraftEndingActivity(method: string): boolean {
  return (
    (DRAFT_ENDING_TURN_METHODS as readonly string[]).includes(method) ||
    DRAFT_ENDING_METHOD_PREFIXES.some((prefix) => method.startsWith(prefix))
  );
}

/**
 * What the store knows about a thread's whole CONVERSATION that its own
 * events cannot say (`EventStore.conversationDraftFactsForThreads`).
 */
export interface ConversationDraftFacts {
  /** Any Session of the lineage recorded turn, content or tool activity. */
  activityObserved: boolean;
  /** Any `sendTurn` receipt in the lineage was accepted. */
  sendAccepted: boolean;
  /**
   * Any `sendTurn` receipt in the lineage was `rejected` by an EXECUTION-
   * phase refusal — the session's authorized caller was refused after the
   * authorization gate (e.g. an adapter pre-send refusal, #2302). A receipt
   * written for an authorization or ownership refusal (tenant mismatch, a
   * caller who cannot read the session, quarantine, a peer-delegation
   * record, a read-only attached session) never counts: a caller who cannot
   * act on the session must not be able to change its owner's view of it
   * (#2310 review F3). Receipts written before that phase was recorded are
   * not counted either, because they cannot be told apart.
   */
  sendRejected: boolean;
  /**
   * Any `sendTurn` receipt in the lineage `failed`. Only the post-
   * authorization dispatch path writes that status. It covers a genuinely
   * indeterminate send (the provider may have accepted it —
   * `SessionTurnStartIndeterminateError`) as well as a pre-#2302 refusal, so
   * it is worded as "no activity recorded since", never "nothing ran".
   */
  sendFailed: boolean;
  /** The conversation is a fork target: it carries copied messages. */
  hasCopiedHistory: boolean;
}

/** How the only sends in a conversation ended, when none took (review F2). */
export type FirstSendOutcome = 'refused' | 'failed';

export interface SessionDraftVerdict {
  /**
   * `true` Draft, `false` not a Draft, `undefined` no claim (the lineage was
   * not read and the thread's own events do not settle it).
   */
  draft: boolean | undefined;
  /**
   * Review M1 (owner decision): a send was attempted, did not take, and no
   * activity has been recorded since. That is not a Draft — it is a failure
   * the user must see. `refused` when Station refused a send before it
   * started; `failed` when a send failed without that certainty.
   */
  firstSendOutcome?: FirstSendOutcome;
}

/**
 * #2310: whether a session is a Draft — see `OrchestrationSessionSummary.draft`.
 *
 * `facts` is the LINEAGE answer. Omitted means the caller did not read it,
 * and the verdict is then "no claim" unless the thread's own events already
 * settle it — a missing lineage read must never become a Draft claim, because
 * a continuation child with no activity of its own is exactly the shape that
 * would be mislabelled.
 */
function deriveSessionDraft(input: {
  events: readonly CanonicalRuntimeEvent[];
  session: Pick<
    ProviderSession,
    'controlMode' | 'attachedSource' | 'continuationSourceThreadId'
  >;
  delegated: boolean;
  facts?: ConversationDraftFacts;
}): SessionDraftVerdict {
  const notDraft = { draft: false } as const;
  // History that did not arrive through a local turn: followed from another
  // app, adopted from one, or dispatched by Station with its prompt in hand.
  if (
    input.session.controlMode === 'read-only-attached' ||
    input.session.attachedSource !== undefined ||
    input.session.continuationSourceThreadId !== undefined ||
    input.delegated
  ) {
    return notDraft;
  }
  if (input.events.some((event) => isDraftEndingActivity(event.method))) {
    return notDraft;
  }
  const facts = input.facts;
  if (!facts) return { draft: undefined };
  if (facts.activityObserved || facts.hasCopiedHistory) return notDraft;
  if (facts.sendAccepted) return notDraft;
  // A certain refusal outranks an uncertain failure for the wording.
  if (facts.sendRejected) return { draft: false, firstSendOutcome: 'refused' };
  if (facts.sendFailed) return { draft: false, firstSendOutcome: 'failed' };
  return { draft: true };
}

/**
 * The attribution each first-send outcome carries into its Failed row
 * (review F2). Two kinds rather than one kind with two details, so a reader
 * can tell a certain refusal from an uncertain failure without parsing prose.
 * Neither detail says "nothing ran": a `failed` send may have reached the
 * provider.
 */
const FIRST_SEND_ATTRIBUTION = {
  refused: {
    kind: 'send_refused',
    detail: 'Station refused the send before it started.',
  },
  failed: {
    kind: 'send_failed',
    detail: 'The send failed and no activity has been recorded since.',
  },
} as const satisfies Record<FirstSendOutcome, TerminalAttribution>;

/**
 * Review M1/F1: a conversation whose only sends did not take reads Failed,
 * with the reason on every surface that reads one — `terminalAttribution` for
 * the row notice, and `blockedReason` for the dock banner, the session detail
 * pane (`sessionFailureText`) and the bell item (`buildSessionFailedItem`).
 * The event fold cannot see it: a send that does not take publishes no event,
 * only a command receipt.
 *
 * `lifecycleState` is deliberately NOT rewritten. It is the event fold, and
 * control paths read it as runtime truth: conversation continuation reserves
 * a NEW child session for a stopped (failed) current session, and manual
 * lifecycle transitions validate from it. Rewriting it made a display fact
 * re-route the user's retry. Instead the shared attention fold
 * (`sessionAttentionDisposition`, `isFirstSendFailure` in
 * `@kontourai/station-contracts/session-attention`) reads the `send_refused`
 * / `send_failed` attribution as Failed, so the row label, the bell and the
 * failure surfaces agree while `lifecycleState`, `previousLifecycleState` and
 * the transition fields keep describing the last event, consistently.
 *
 * An outcome the fold already recorded — failed, completed, canceled — is
 * left exactly as it is.
 */
function foldFirstSendOutcome<
  L extends {
    lifecycleState: SessionLifecycleState;
    blockedReason?: string;
    terminalAttribution?: TerminalAttribution;
  },
>(folded: L, outcome: FirstSendOutcome | undefined): L {
  if (
    !outcome ||
    sessionLifecycleOutcome(folded.lifecycleState) !== undefined
  ) {
    return folded;
  }
  const attribution = FIRST_SEND_ATTRIBUTION[outcome];
  return {
    ...folded,
    blockedReason: attribution.detail,
    terminalAttribution: { kind: attribution.kind, detail: attribution.detail },
  };
}

export function trackOrchestrationSession(options: {
  threadProviders: Map<string, EngineId>;
  sessionReadModel: Map<string, ProviderSession>;
  session: ProviderSession;
}): void {
  options.threadProviders.set(
    options.session.threadId,
    options.session.provider,
  );
  const existing = options.sessionReadModel.get(options.session.threadId);
  const nativeState =
    existing?.provider === options.session.provider ? existing : undefined;
  const retainCursor =
    options.session.resumeCursor === undefined &&
    nativeState?.resumeCursor !== undefined;
  const retainPersistence =
    options.session.persistSession === undefined &&
    nativeState?.persistSession !== undefined;
  options.sessionReadModel.set(
    options.session.threadId,
    retainCursor || retainPersistence
      ? {
          ...options.session,
          ...(retainCursor ? { resumeCursor: nativeState?.resumeCursor } : {}),
          ...(retainPersistence
            ? { persistSession: nativeState?.persistSession }
            : {}),
        }
      : options.session,
  );
}

export class OrchestrationProviderSessionNotFoundError extends Error {}

export async function resolveOrchestrationAdapterForThread(options: {
  threadId: string;
  threadProviders: Map<string, EngineId>;
  requireAdapter: (provider: EngineId) => ProviderAdapterShape;
  adapters: ProviderAdapterShape[];
  /**
   * archive#3476: the lazy-materialisation escape hatch, invoked ONLY when no
   * registered adapter holds a live engine for this thread.
   *
   * Boot recovery no longer starts an engine per persisted session (see
   * {@link recoverOrchestrationSessions}), so a session restored from disk is
   * routable state with no process behind it. Every command that genuinely
   * needs an engine passes this hook so the engine materialises on first use;
   * commands that do NOT need one (stop, interrupt, steer) deliberately omit
   * it rather than spawn a process in order to tear it down.
   *
   * Returning `undefined` keeps the historical throw, so a caller that
   * supplies the hook is never worse off than one that does not.
   */
  materializeSession?: (
    threadId: string,
  ) => Promise<ProviderAdapterShape | undefined>;
  /** What works instead, appended to the not-found answer when known. */
  missingSessionHint?: (threadId: string) => string | undefined;
}): Promise<ProviderAdapterShape> {
  const knownProvider = options.threadProviders.get(options.threadId);
  if (knownProvider) {
    const adapter = options.requireAdapter(knownProvider);
    if (await adapter.hasSession(options.threadId)) return adapter;
    options.threadProviders.delete(options.threadId);
  }

  for (const adapter of options.adapters) {
    if (await adapter.hasSession(options.threadId)) {
      options.threadProviders.set(options.threadId, adapter.provider);
      return adapter;
    }
  }

  const materialized = await options.materializeSession?.(options.threadId);
  if (materialized) {
    options.threadProviders.set(options.threadId, materialized.provider);
    return materialized;
  }

  const hint = options.missingSessionHint?.(options.threadId);
  throw new OrchestrationProviderSessionNotFoundError(
    `No provider session found for thread: ${options.threadId}${hint ? `. ${hint}` : ''}`,
  );
}

export function projectOrchestrationEventToReadModel(options: {
  event: CanonicalRuntimeEvent;
  threadProviders: Map<string, EngineId>;
  sessionReadModel: Map<string, ProviderSession>;
  eventStore?: EventStore;
}): void {
  const { threadProviders, sessionReadModel, eventStore } = options;
  const session = deriveReadModelSession({
    ...options,
    readPersistedSession: (threadId) =>
      eventStore?.readSessionByThread(threadId),
  });
  if (!session) return;
  trackOrchestrationSession({ threadProviders, sessionReadModel, session });
  persistReadModelSession(eventStore, session);
}

/**
 * #3561: the durable half of {@link projectOrchestrationEventToReadModel}. The
 * live publish path runs it as a co-commit participant of the event's own
 * append, so the session row changes only with the event that justifies it.
 */
export function persistReadModelSession(
  eventStore: EventStore | undefined,
  session: ProviderSession,
): void {
  if (session.status === 'closed') {
    eventStore?.markSessionClosed(session.threadId, session.provider);
    return;
  }
  eventStore?.upsertSession(session);
}

/**
 * #3561: the session an event would project, read from the current read
 * model and changing nothing. `null` when the event projects no session.
 */
export function deriveReadModelSession(options: {
  event: CanonicalRuntimeEvent;
  sessionReadModel: ReadonlyMap<string, ProviderSession>;
  /**
   * The durable row for a thread the in-memory model does not hold. Boot
   * restores no closed session, so an event for one (the next boot's
   * interrupted-turn recovery after a graceful stop) would otherwise project
   * a blank session over the row and erase its cwd and resume cursor.
   */
  readPersistedSession?: (threadId: string) => ProviderSession | undefined;
}): ProviderSession | null {
  const { event, sessionReadModel } = options;
  const existing = sessionReadModel.get(event.threadId);
  // Read only by the events below that project a session without one in
  // memory; the rest keep projecting nothing for such a thread.
  let base: ProviderSession | undefined;
  const baseSession = (): ProviderSession =>
    (base ??= existing ??
      options.readPersistedSession?.(event.threadId) ?? {
        provider: event.provider,
        threadId: event.threadId,
        status: 'ready',
        createdAt: event.createdAt,
        updatedAt: event.createdAt,
      });

  let nextSession: ProviderSession | null;

  switch (event.method) {
    case 'session.started':
      nextSession = {
        ...baseSession(),
        provider: event.provider,
        status: 'connecting',
        createdAt: baseSession().createdAt ?? event.createdAt,
        updatedAt: event.createdAt,
      };
      break;
    case 'session.configured':
      nextSession = {
        ...baseSession(),
        modelRoute: readModelRoute(event.metadata?.modelRoute),
        // A session already marked terminal keeps that status: 'closed' is
        // preserved today, and a `dead` binding (archive#1827) must not be
        // resurrected to 'ready' by a stray/late configured event either —
        // in practice recovery never restarts a dead session (it's skipped
        // in `recoverOrchestrationSessions`, same as closed), so this is a
        // defensive mirror of the 'closed' guard, not a load-bearing path.
        status:
          baseSession().status === 'closed' || baseSession().status === 'dead'
            ? baseSession().status
            : 'ready',
        model: event.model ?? baseSession().model,
        updatedAt: event.createdAt,
      };
      break;
    case 'session.state-changed':
      nextSession = {
        ...baseSession(),
        // The same terminal guard as `session.configured`: a state change
        // (the interrupted-turn banner on a session a graceful stop closed)
        // reports the conversation's state, not a live engine, so it never
        // reopens a closed or dead binding. Only a new start does.
        status:
          baseSession().status === 'closed' || baseSession().status === 'dead'
            ? baseSession().status
            : mapOrchestrationSessionState(event.to),
        updatedAt: event.createdAt,
      };
      break;
    case 'session.exited':
      nextSession = {
        ...baseSession(),
        status: 'closed',
        updatedAt: event.createdAt,
      };
      break;
    case 'runtime.error':
      // Explicit missing-binding evidence is distinct from a failed turn.
      // Neither outcome closes the durable conversation or erases its last
      // reported cursor. A generic turn failure remains error/unknown, not
      // dead or ready. Other legacy/config errors keep their existing policy.
      nextSession =
        event.code === ENGINE_SESSION_BINDING_DEAD_CODE
          ? { ...baseSession(), status: 'dead', updatedAt: event.createdAt }
          : event.code === ENGINE_TURN_FAILED_CODE
            ? { ...baseSession(), status: 'error', updatedAt: event.createdAt }
            : existing
              ? { ...existing, updatedAt: event.createdAt }
              : null;
      break;
    default:
      nextSession = existing
        ? { ...existing, updatedAt: event.createdAt }
        : null;
      break;
  }

  return nextSession;
}

export function buildOrchestrationSessionSummary(options: {
  /** `threadId`: the session's own answer where it differs from its engine's. */
  readDurabilityProfile?: (
    provider: string | undefined,
    threadId?: string,
  ) => ProviderDurabilityProfile | undefined;
  persisted?: ProviderSession;
  loaded?: ProviderSession;
  events?: CanonicalRuntimeEvent[];
  /**
   * The event store's global sequence of each event, by `eventId`, for events
   * read from persisted rows. It lets the summary say where its terminal fact
   * and its running turn sit in the host's own order
   * (`lastTurnTerminalSequence`, `activeTurnSequence`). Absent for callers that
   * hold payloads only: the summary then names no sequence.
   */
  eventSequences?: ReadonlyMap<string, number>;
  /**
   * Overrides `events.length` for the summary's `eventCount` (archive#1867).
   * Callers that read only a bounded recent tail of events still report the
   * thread's true total via a separate `COUNT(*)`; without this override the
   * count would reflect only the tail size and silently underreport activity
   * for long sessions.
   */
  eventCount?: number;
  /**
   * REQUIRED (archive#1778 / ADR 0012). The wire type's `answerability`
   * member is required, and this builder is the only thing that can populate
   * it — but it cannot compute the process-local half, so the caller must
   * hand it over. That is the enforcement: a new emission path cannot reach
   * `OrchestrationSessionSummary` without stating whose process observed
   * what, and when.
   */
  answerability: SessionAnswerabilityObservation;
  /** Process-local watchdog observation; never reconstructed from event time. */
  turnProgress?: TurnProgressObservation;
  /** #4568: process-local capacity wait of a person's engine start. */
  engineStartWait?: EngineStartWaitObservation;
  /** #2309: the conversation activity projection's read for this thread. */
  conversationActivity?: ConversationTurnActivity;
  /** Durable current execution child, supplied by a lineage-aware reader. */
  currentSessionId?: string;
  /** Current unresolved requests; present even when the set is empty. */
  openRequestIds?: readonly string[];
  /**
   * #2456: the child-work projection's process-local read, handed over like
   * `turnProgress` — never reconstructed from events. A READER rather than a
   * value so this builder is the one place every emission path decorates:
   * it calls it with the summary's own thread and provider.
   */
  readChildWork?: (
    threadId: string,
    provider: string | undefined,
  ) => ChildWorkSessionView | undefined;
  readOwnedWork?: (threadId: string) => OwnedSessionActivity | undefined;
  /**
   * The CONVERSATION's first prompted turn, supplied only when this thread is a
   * continuation child (`EventStore.conversationRootFirstPromptedTurn`).
   *
   * #1536 B4: a continuation mints a new thread, so `events` here begin at the
   * SECOND thing the person said — and `displayTitle` renamed the conversation
   * on every turn, on every surface that titles a session from it. Passed as an
   * event rather than a string so it goes through `extractDisplayTitle` like
   * any other: one normalization, so a child and its root cannot render the
   * same prompt two different ways.
   */
  conversationFirstPromptedTurn?: CanonicalRuntimeEvent;
  /** Read time for `attachedSourceActivity`; defaults to the wall clock. */
  now?: number;
  /**
   * #2310: what the store knows about this thread's whole conversation
   * (`EventStore.conversationDraftFactsForThreads`). Omitted means the lineage
   * was not consulted, and the summary then makes no Draft claim (`draft`
   * stays absent unless the thread's own events rule it out).
   */
  conversationDraftFacts?: ConversationDraftFacts;
  /**
   * #5050: the admitted Station runtime home, for the "is `cwd` a folder
   * Station made" check. A READER so a list builder admits the home once per
   * build and only when some row has a `cwd`; resolving it per row repeated
   * the whole admission filesystem walk for every session. Omitted, the check
   * resolves the home itself.
   */
  readStationHome?: () => string;
}): OrchestrationSessionSummary {
  const base = options.loaded ?? options.persisted;
  const persistedNativeState =
    options.persisted?.provider === base?.provider &&
    options.persisted?.threadId === base?.threadId
      ? options.persisted
      : undefined;
  const resumeCursor =
    base?.resumeCursor !== undefined
      ? base.resumeCursor
      : persistedNativeState?.resumeCursor;
  const persistSession =
    base?.persistSession !== undefined
      ? base.persistSession
      : persistedNativeState?.persistSession;
  if (!base) {
    throw new Error('A persisted or loaded session is required');
  }

  const events = withoutCompletedTurnRecovery(options.events ?? []);
  const lastEvent = events.at(-1);
  const foldedLifecycle = projectSessionLifecycle({ session: base, events });
  const delegation = withPeerPendingRequest(
    extractDelegationContext(events),
    events,
  );
  const inputOrigin = delegation
    ? {
        kind: 'delegation' as const,
        taskId: delegation.taskId,
        ...(delegation.title ? { title: delegation.title } : {}),
      }
    : undefined;
  const configuredRouteEvent = [...events]
    .reverse()
    .find((event) => event.method === 'session.configured');
  const modelRoute =
    options.loaded && Object.hasOwn(options.loaded, 'modelRoute')
      ? readModelRoute(options.loaded.modelRoute)
      : configuredRouteEvent
        ? readModelRoute(configuredRouteEvent.metadata?.modelRoute)
        : readModelRoute(base.modelRoute);
  const effectiveSelection = extractEffectiveModelSelection(events);
  const selectionReceipt = extractModelSelectionReceipt(events);
  const modelLaunchPlan = extractModelLaunchPlan(events);
  const reportedModel = extractReportedModel(events);
  const appliedApprovalMode = extractAppliedApprovalMode(events);
  const currentModeId = extractEngineMode(events);
  const reportedApprovalReviewer = extractApprovalReviewer(events);
  const conversationIdentity = extractConversationIdentity(events);
  const displayTitle =
    (delegation?.title ? displayPromptTitle(delegation.title) : undefined) ??
    // The conversation's first prompt comes before this thread's own events,
    // so one pass over both lets a meaningful later prompt outrank a
    // low-content first one (#4266).
    extractDisplayTitle(
      options.conversationFirstPromptedTurn
        ? [options.conversationFirstPromptedTurn, ...events]
        : events,
    ) ??
    delegation?.title;
  const turnOrigin = extractTurnOrigin(events);
  const latestTurnTrigger = extractLatestTurnTrigger(events);
  const lastRuntimeError = findTerminalFailureEvent(events);
  const controlMode = base.controlMode ?? 'station-owned';
  const { draft, firstSendOutcome } = deriveSessionDraft({
    events,
    session: { ...base, controlMode },
    delegated: delegation !== undefined,
    ...(options.conversationDraftFacts
      ? { facts: options.conversationDraftFacts }
      : {}),
  });
  const lifecycle = foldFirstSendOutcome(foldedLifecycle, firstSendOutcome);
  const {
    projectSlug: lifecycleProjectSlug,
    assignedAgentSlug,
    ...lifecycleWithoutProjectSlug
  } = lifecycle;
  const attachedAttribution =
    controlMode === 'read-only-attached'
      ? extractAttachedSessionAttribution(events)
      : undefined;
  const projectSlug =
    delegation?.projectSlug ??
    (controlMode === 'read-only-attached'
      ? attachedAttribution?.state === 'attributed'
        ? attachedAttribution.slug
        : undefined
      : lifecycleProjectSlug);
  // archive#1462: only meaningful when nothing attributed the session. Note
  // this is now decided by ONE scan (see `extractAttachedSessionAttribution`)
  // — an older slug no longer outranks a newer ambiguity marker, which is
  // what let a corrected attribution be written and then ignored.
  const projectAttribution =
    !projectSlug && attachedAttribution?.state === 'ambiguous'
      ? {
          state: 'ambiguous' as const,
          candidates: attachedAttribution.candidates,
          ...(attachedAttribution.omittedCandidates
            ? { omittedCandidates: attachedAttribution.omittedCandidates }
            : {}),
        }
      : undefined;

  // #3071: the store's unresolved set counts a request its turn's abort left
  // behind, when the log predates recovery resolving it. The summary's
  // `pendingReview` already excludes it (same fold); the id lists must agree.
  const settledRequestIds = requestIdsSettledByTurnAbort(events);
  const openRequestIds = options.openRequestIds?.filter(
    (id) => !settledRequestIds.has(id),
  );
  const latestRequests = new Map<
    string,
    Extract<CanonicalRuntimeEvent, { method: 'request.opened' }>
  >();
  for (const event of events) {
    if (event.method === 'request.opened')
      latestRequests.set(event.requestId, event);
  }
  const summary: OrchestrationSessionSummary = {
    durability: options.readDurabilityProfile?.(base.provider, base.threadId),
    provider: base.provider,
    threadId: base.threadId,
    status: base.status,
    controlMode,
    // ONE call, at the one boundary where a summary becomes a response. The
    // fold above stays pure — no process-local fact ever enters
    // `projectSessionLifecycle`, so the same log yields the same
    // `lifecycleState` in every process at every moment (ADR 0012, rejected
    // option b).
    answerability: projectRequestAnswerability({
      threadAttachment: options.answerability.threadAttachment,
      lifecycleState: lifecycle.lifecycleState,
      providerRegistered: options.answerability.providerRegistered,
      observedBy: options.answerability.observedBy,
      observedAt: options.answerability.observedAt,
    }),
    ...(modelRoute ? { modelRoute } : {}),
    ...(base.model ? { model: base.model } : {}),
    ...(base.cwd ? { cwd: base.cwd } : {}),
    // #4389: a no-project chat's scratch folder is one Station made too.
    ...(base.cwd && isStationChatFolder(base.cwd, options.readStationHome?.())
      ? { cwdManagedWorkspace: true as const }
      : {}),
    ...(appliedApprovalMode ? { appliedApprovalMode } : {}),
    ...(currentModeId ? { currentModeId } : {}),
    ...(reportedApprovalReviewer ? { reportedApprovalReviewer } : {}),
    ...(resumeCursor !== undefined ? { resumeCursor } : {}),
    // A partial live projection cannot erase a persisted native cursor or its
    // persistence posture; explicit false still refuses a native continuation.
    ...(persistSession !== undefined ? { persistSession } : {}),
    ...(base.attachedSource ? { attachedSource: base.attachedSource } : {}),
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
    isLoaded: Boolean(options.loaded),
    isPersisted: Boolean(options.persisted),
    eventCount: options.eventCount ?? options.events?.length ?? 0,
    ...(turnOrigin ? { turnOrigin } : {}),
    ...(latestTurnTrigger ? { latestTurnTrigger } : {}),
    ...lifecycleWithoutProjectSlug,
    ...(assignedAgentSlug
      ? { assignedAgentSlug: agentId(assignedAgentSlug) }
      : {}),
    ...(projectSlug ? { projectSlug } : {}),
    ...conversationIdentity,
    ...(projectAttribution ? { projectAttribution } : {}),
    ...(lastEvent
      ? {
          lastEventAt: lastEvent.createdAt,
          lastEventMethod: lastEvent.method,
        }
      : {}),
    ...(lastRuntimeError
      ? { lastRuntimeErrorMessage: lastRuntimeError.message }
      : {}),
    ...((lastRuntimeError?.details as { usageLimit?: unknown } | undefined)
      ?.usageLimit === true
      ? { lastRuntimeErrorUsageLimit: true as const }
      : {}),
    ...(lastEvent?.method === 'turn.aborted' &&
    lastEvent.recoveryTerminal !== true
      ? { lastTurnAbortReason: lastEvent.reason }
      : {}),
    ...(latestTurnCutOff(events)
      ? { lastTurnCutOff: 'max-tokens' as const }
      : {}),
    ...turnIdentityFields(events, options.eventSequences),
    ...(options.turnProgress ? { turnProgress: options.turnProgress } : {}),
    ...(options.engineStartWait
      ? { engineStartWait: options.engineStartWait }
      : {}),
    ...(options.conversationActivity
      ? { conversationActivity: options.conversationActivity }
      : {}),
    ...(options.currentSessionId
      ? { currentSessionId: options.currentSessionId }
      : {}),
    ...(openRequestIds
      ? {
          openRequestIds: [...openRequestIds],
          openRequestKinds: Object.fromEntries(
            openRequestIds.flatMap((id) => {
              const event = latestRequests.get(id);
              if (!event || event.method !== 'request.opened') return [];
              const kind = isInputRequestEvent(event) ? 'input' : 'approval';
              return [[id, kind] as const];
            }),
          ),
          blockingOpenRequestIds: openRequestIds.filter(
            (id) =>
              !options.events?.some(
                (event) =>
                  event.method === 'request.opened' &&
                  event.requestId === id &&
                  event.blocking === false,
              ),
          ),
        }
      : {}),
    ...(delegation ? { delegation } : {}),
    ...(inputOrigin ? { inputOrigin } : {}),
    ...(displayTitle ? { displayTitle } : {}),
    ...effectiveSelection,
    ...((selectionReceipt.requestedModel ?? effectiveSelection.effectiveModel)
      ? {
          requestedModel:
            selectionReceipt.requestedModel ??
            effectiveSelection.effectiveModel,
        }
      : {}),
    ...(selectionReceipt.appliedModel
      ? { appliedModel: selectionReceipt.appliedModel }
      : {}),
    ...(modelLaunchPlan ? { modelLaunchPlan } : {}),
    ...(reportedModel ? { reportedModel } : {}),
    hasActiveTurn: hasOpenTurn(events),
    ...(controlMode === 'read-only-attached'
      ? {
          attachedSourceActivity: deriveAttachedSourceActivity(
            events,
            options.now ?? Date.now(),
            base.attachedSource?.lastWriteAt,
          ),
        }
      : {}),
    ...(draft !== undefined ? { draft } : {}),
  };
  const ownedWork = options.readOwnedWork?.(base.threadId);
  if (
    ownedWork &&
    (ownedWork.runningChildCount > 0 || ownedWork.pendingStopCount > 0)
  ) {
    summary.ownedWork = {
      ...ownedWork,
      state: ownedWork.pendingStops.some((stop) => stop.custody === 'unknown')
        ? 'unknown'
        : ownedWork.pendingStops.some((stop) => stop.custody === 'peer')
          ? 'waiting-on-peer'
          : ownedWork.pendingStopCount > 0
            ? 'stopping'
            : 'running',
      ownLifecycleState: lifecycle.lifecycleState,
    };
    summary.lifecycleState = 'running';
  }
  // #2456: a delegated session, as its parent's child work. Derived from the
  // summary's own folds (delegation + open turn + lifecycle), so it can never
  // disagree with the members it is computed from.
  const asChild = projectDelegateChildWork(summary, {
    depth: extractDelegationDepth(events),
    endedAt: extractTerminalTurnAt(events),
  });
  const children = options.readChildWork?.(base.threadId, base.provider);
  return children || asChild
    ? {
        ...summary,
        childWork: {
          ...(children ? { children } : {}),
          ...(asChild ? { asChild } : {}),
        },
      }
    : summary;
}

export function clientOriginIdentity(origin: ClientOrigin): string {
  const actor =
    origin.actor.kind === 'device'
      ? `device:${origin.actor.deviceId}`
      : origin.actor.kind;
  return JSON.stringify([actor, origin.reported.surface]);
}

/**
 * `'provider'` when the newest `turn.started` is a turn the engine opened on
 * its own (a reply to background work no one sent), read through the one
 * shared derivation. Absent for any other latest turn, or none.
 */
function extractLatestTurnTrigger(
  events: CanonicalRuntimeEvent[],
): OrchestrationSessionSummary['latestTurnTrigger'] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.method !== 'turn.started') continue;
    return isProviderTriggeredTurn(event) ? PROVIDER_TURN_TRIGGER : undefined;
  }
  return undefined;
}

function extractTurnOrigin(
  events: CanonicalRuntimeEvent[],
): OrchestrationSessionSummary['turnOrigin'] {
  let latestTurn: CanonicalRuntimeEvent | undefined;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.method === 'turn.started') {
      latestTurn = events[index];
      break;
    }
  }
  if (!latestTurn || !isClientOrigin(latestTurn.clientOrigin)) return undefined;

  const latestIdentity = clientOriginIdentity(latestTurn.clientOrigin);
  return {
    latest: latestTurn.clientOrigin,
    hasOtherOrigins: events.some(
      (event) =>
        event.method === 'turn.started' &&
        isClientOrigin(event.clientOrigin) &&
        clientOriginIdentity(event.clientOrigin) !== latestIdentity,
    ),
  };
}

function extractConversationIdentity(events: CanonicalRuntimeEvent[]): {
  conversationId?: string;
  environmentId?: string;
} {
  let conversationId: string | undefined;
  let environmentId: string | undefined;
  for (const event of [...events].reverse()) {
    if (
      event.method !== 'session.configured' &&
      event.method !== 'session.started'
    ) {
      continue;
    }
    const metadata =
      event.metadata && typeof event.metadata === 'object'
        ? event.metadata
        : undefined;
    conversationId ??= stringMeta(metadata, 'conversationId');
    environmentId ??= stringMeta(metadata, 'environmentId');
    if (conversationId && environmentId) break;
  }
  return {
    ...(conversationId ? { conversationId } : {}),
    ...(environmentId ? { environmentId } : {}),
  };
}

/** The first accepted start plan is durable across later resume events. */
function extractModelLaunchPlan(
  events: CanonicalRuntimeEvent[],
): ModelLaunchPlan | undefined {
  for (const event of events) {
    if (event.method !== 'session.configured') continue;
    const candidate = event.metadata?.[MODEL_LAUNCH_PLAN_METADATA_KEY];
    if (!candidate || typeof candidate !== 'object') continue;
    const plan = candidate as Record<string, unknown>;
    if (
      plan.kind === 'station-resolved' &&
      typeof plan.modelConnectionId === 'string' &&
      typeof plan.modelId === 'string' &&
      plan.evidence === 'catalog-accepted'
    ) {
      return {
        kind: 'station-resolved',
        modelConnectionId: plan.modelConnectionId,
        modelId: plan.modelId,
        evidence: 'catalog-accepted',
      };
    }
    if (
      plan.kind === 'engine-selected' &&
      (plan.evidence === 'adapter-declared' ||
        plan.evidence === 'capability-absent')
    ) {
      return { kind: 'engine-selected', evidence: plan.evidence };
    }
  }
  return undefined;
}

/**
 * Requested/applied identity is typed at the adapter's actual acceptance
 * boundary. Historical `session.configured.model` is intentionally not read:
 * ACP's legacy echo proves that field was not universally an apply receipt.
 */
function extractModelSelectionReceipt(
  events: CanonicalRuntimeEvent[],
): ModelSelectionReceipt {
  let requestedModel: string | undefined;
  let appliedModel: string | undefined;
  for (const event of [...events].reverse()) {
    if (!('metadata' in event)) continue;
    const candidate = event.metadata?.[MODEL_SELECTION_RECEIPT_METADATA_KEY];
    if (!candidate || typeof candidate !== 'object') continue;
    const receipt = candidate as Record<string, unknown>;
    const bounded = (value: unknown) =>
      typeof value === 'string' && value.trim() && value.trim().length <= 256
        ? value.trim()
        : undefined;
    requestedModel ??= bounded(receipt.requestedModel);
    appliedModel ??= bounded(receipt.appliedModel);
    if (requestedModel && appliedModel) break;
  }
  return {
    ...(requestedModel ? { requestedModel } : {}),
    ...(appliedModel ? { appliedModel } : {}),
  };
}

/**
 * Home needs enough identity to distinguish historical sessions without
 * projecting their full prompts. The first user turn that says something is
 * the title, and injected timezone context is removed before bounding.
 *
 * #4266: a low-content prompt ("Continue", "ok go ahead", the memory-recovery
 * continuation; `isLowContentPrompt`) is skipped, so the next prompted turn
 * names the session instead. Only when every prompt is low-content does the
 * first of them stand, which still says more than an engine fallback name.
 */
export function extractDisplayTitle(
  events: CanonicalRuntimeEvent[],
): string | undefined {
  let lowContentTitle: string | undefined;
  for (const event of events) {
    if (event.method !== 'turn.started') continue;
    // A long prompt stored out of line titles from its preview: a title is
    // a short prefix either way.
    const text = runtimeEventContentText(event.prompt)?.text;
    if (!text) continue;
    const prompt = clientOriginSender(event.clientOrigin)
      ? (unframeAgentMessage(text) ?? text)
      : text;
    const title = displayPromptTitle(prompt);
    if (!title) continue;
    if (!isLowContentPrompt(title)) return title;
    lowContentTitle ??= title;
  }
  return lowContentTitle;
}

function displayPromptTitle(prompt: string): string | undefined {
  const normalized = prompt
    .replace(/^\s*\[Timezone:\s*[^\]]*\]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return undefined;
  const codePoints = Array.from(normalized);
  if (codePoints.length <= DISPLAY_TITLE_MAX_LENGTH) return normalized;
  return `${codePoints
    .slice(0, DISPLAY_TITLE_MAX_LENGTH - 1)
    .join('')
    .trimEnd()}…`;
}

function effectiveModelBoundary(event: CanonicalRuntimeEvent): {
  effectiveModel?: string;
  effectiveModelOptions?: Record<string, string | number | boolean>;
  boundary: boolean;
} {
  if (
    event.method !== 'turn.started' &&
    event.method !== 'session.configured'
  ) {
    return { boundary: false };
  }
  const metadata =
    event.metadata && typeof event.metadata === 'object'
      ? event.metadata
      : undefined;
  const effectiveModel = stringMeta(metadata, 'effectiveModel');
  const rawOptions = metadata?.effectiveModelOptions;
  const effectiveModelOptions =
    rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
      ? Object.fromEntries(
          Object.entries(rawOptions)
            .slice(0, 16)
            .filter(
              (entry): entry is [string, string | number | boolean] =>
                entry[0].length <= 128 &&
                (typeof entry[1] === 'string' ||
                  (typeof entry[1] === 'number' && Number.isFinite(entry[1])) ||
                  typeof entry[1] === 'boolean') &&
                (typeof entry[1] !== 'string' || entry[1].length <= 128),
            ),
        )
      : undefined;
  const boundary =
    Boolean(effectiveModel) ||
    Object.keys(effectiveModelOptions ?? {}).length > 0;
  return {
    boundary,
    ...(effectiveModel ? { effectiveModel } : {}),
    ...(effectiveModel
      ? { effectiveModelOptions: effectiveModelOptions ?? {} }
      : {}),
  };
}

function extractEffectiveModelSelection(events: CanonicalRuntimeEvent[]): {
  effectiveModel?: string;
  effectiveModelOptions?: Record<string, string | number | boolean>;
} {
  for (const event of [...events].reverse()) {
    const selection = effectiveModelBoundary(event);
    if (selection.boundary) {
      return {
        ...(selection.effectiveModel
          ? { effectiveModel: selection.effectiveModel }
          : {}),
        ...(selection.effectiveModel
          ? { effectiveModelOptions: selection.effectiveModelOptions ?? {} }
          : {}),
      };
    }
  }
  return {};
}

/**
 * archive#1182: the latest independently-reported model identity, scanned
 * across every event method an adapter might carry `metadata.reportedModel`
 * on — `session.configured` (Codex's thread/start response, an ACP agent's
 * `model`-category config option), `turn.started` (unused today, reserved
 * for a future per-turn-confirmed-before-start signal), and `turn.completed`
 * (the Claude Agent SDK's per-turn assistant-message model, only known once
 * the turn's API response has arrived). Deliberately never falls back to
 * `effectiveModel` — an absent result here means "this engine did not
 * report," not "assume the requested value."
 *
 * archive#1182 fix round (review-found HIGH): a plain reverse scan can walk
 * straight past a model switch and surface a `reportedModel` that belongs to
 * a superseded model generation — e.g. Codex's archive#903 restatement republishes
 * `session.configured` with the new `model` but no `metadata` at all, and
 * Claude's `sendTurn` moves `record.session.model` with no republish, so the
 * new model only shows up via the next `turn.started`'s `effectiveModel`.
 * Either way, once we hit (scanning newest-first) a `session.configured` or
 * `turn.started` that establishes a fresh `effectiveModel` but does NOT carry
 * its own `reportedModel`, that event marks the boundary of the current
 * model generation: every `reportedModel` further back belongs to a prior
 * generation and must not be surfaced as if it confirms the current one. Stop
 * there and report absent rather than keep scanning into older history.
 */
function extractApprovalReviewer(events: readonly CanonicalRuntimeEvent[]) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    if (event.method === 'session.started') {
      const reviewer = event.metadata?.reportedApprovalReviewer;
      return event.provider === 'codex' && isEngineApprovalReviewer(reviewer)
        ? reviewer
        : undefined;
    }
    if (event.provider !== 'codex') continue;
    if (event.method === 'session.approval-reviewer-observed') {
      return isEngineApprovalReviewer(event.reviewer)
        ? event.reviewer
        : 'unknown';
    }
  }
  return undefined;
}

/**
 * #4433: the approval mode the engine last reported applying, as the client
 * folds it live (`session.configured` / `turn.started` metadata; an event
 * without a mode changes nothing). Newest first over the projection, which
 * keeps the latest of each.
 */
function readEngineMode(event: CanonicalRuntimeEvent): string | undefined {
  const modeId =
    event.method === 'session.engine-mode-observed'
      ? event.modeId
      : event.method === 'session.configured'
        ? event.metadata?.acpSessionMode
        : undefined;
  return typeof modeId === 'string' && modeId.length > 0 ? modeId : undefined;
}

function extractEngineMode(events: readonly CanonicalRuntimeEvent[]) {
  for (const event of [...events].reverse()) {
    if (event.method === 'session.started') return undefined;
    const modeId = readEngineMode(event);
    if (modeId) return modeId;
  }
  return undefined;
}

function extractAppliedApprovalMode(
  events: readonly CanonicalRuntimeEvent[],
): ApprovalMode | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (
      event?.method !== 'session.configured' &&
      event?.method !== 'turn.started'
    )
      continue;
    const mode = event.metadata?.approvalMode;
    if (isApprovalMode(mode)) return mode;
  }
  return undefined;
}

function extractReportedModel(
  events: CanonicalRuntimeEvent[],
): string | undefined {
  for (const event of [...events].reverse()) {
    if (
      event.method !== 'turn.started' &&
      event.method !== 'session.configured' &&
      event.method !== 'turn.completed'
    ) {
      continue;
    }
    const metadata =
      event.metadata && typeof event.metadata === 'object'
        ? event.metadata
        : undefined;
    const reportedModel = stringMeta(metadata, 'reportedModel');
    if (reportedModel) return reportedModel;
    if (effectiveModelBoundary(event).boundary) {
      // A fresh effectiveModel with no reportedModel of its own: everything
      // older belongs to a superseded model. Report absent, not stale.
      return undefined;
    }
  }
  return undefined;
}

type AttachedSessionAttribution =
  | { state: 'attributed'; slug: string }
  | { state: 'ambiguous'; candidates: string[]; omittedCandidates?: number };

/**
 * archive#1462: the attached-session envelope's attribution, as of the LATEST
 * `session.configured` that expresses one.
 *
 * The two states are read by ONE backwards scan on purpose. Reading them
 * separately — "newest event with a slug" and, only if that found nothing,
 * "newest event marked ambiguous" — makes an older slug outrank a newer
 * ambiguity marker, which is precisely the direction that lets a stale
 * arbitrary winner survive a correction (fix round; the follow service's
 * `attributionFingerprint` is the write-side half). An event that expresses
 * neither (a legacy envelope, or one whose slug/candidates fail the bounds
 * below) is not an attribution and is skipped, so the scan keeps looking
 * further back rather than reporting "unattributed" on a malformed record.
 */
function extractAttachedSessionAttribution(
  events: CanonicalRuntimeEvent[],
): AttachedSessionAttribution | undefined {
  for (const event of [...events].reverse()) {
    if (event.method !== 'session.configured') continue;
    const metadata =
      event.metadata && typeof event.metadata === 'object'
        ? event.metadata
        : undefined;
    const projectSlug = stringMeta(metadata, 'projectSlug');
    if (
      projectSlug &&
      projectSlug.length <= ATTACHED_SESSION_PROJECT_SLUG_MAX_LENGTH
    ) {
      return { state: 'attributed', slug: projectSlug };
    }
    const marker = stringMeta(metadata, 'projectAttribution');
    // #3386: the follow service found no project for this session and said
    // so. It is the newest statement, so nothing older is read past it — the
    // same precedence the writer's stored fingerprint uses.
    if (marker === 'unattributed') return undefined;
    if (marker !== 'ambiguous') continue;
    const raw = metadata?.projectCandidates;
    if (!Array.isArray(raw)) continue;
    const named = raw.filter(
      (value): value is string =>
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= ATTACHED_SESSION_PROJECT_SLUG_MAX_LENGTH,
    );
    const candidates = named.slice(0, ATTACHED_SESSION_PROJECT_CANDIDATES_MAX);
    if (candidates.length === 0) continue;
    // archive#1462 fix round: rendering 16 of 20 names as if that were the
    // whole list is an honesty gap inside the honesty feature. Carry the
    // count that did not fit so the surface can say so.
    const omitted = named.length - candidates.length;
    return {
      state: 'ambiguous',
      candidates,
      ...(omitted > 0 ? { omittedCandidates: omitted } : {}),
    };
  }
  return undefined;
}

function extractDelegationContext(
  events: CanonicalRuntimeEvent[],
): OrchestrationDelegationContext | undefined {
  for (const event of [...events].reverse()) {
    if (
      event.method !== 'session.configured' &&
      event.method !== 'session.started'
    ) {
      continue;
    }
    const metadata =
      event.metadata && typeof event.metadata === 'object'
        ? event.metadata
        : undefined;
    const taskId = stringMeta(metadata, 'taskId');
    if (!taskId) continue;
    return {
      taskId,
      ...(delegationEnvironmentKind(metadata)
        ? { environmentKind: delegationEnvironmentKind(metadata) }
        : {}),
      ...(stringMeta(metadata, 'environmentId')
        ? { environmentId: stringMeta(metadata, 'environmentId') }
        : {}),
      ...(stringMeta(metadata, 'environmentName')
        ? { environmentName: stringMeta(metadata, 'environmentName') }
        : {}),
      ...(stringMeta(metadata, 'connectionId')
        ? { connectionId: stringMeta(metadata, 'connectionId') }
        : {}),
      ...(delegationTargetKind(metadata)
        ? { targetKind: delegationTargetKind(metadata) }
        : {}),
      ...(stringMeta(metadata, 'targetId')
        ? { targetId: stringMeta(metadata, 'targetId') }
        : {}),
      ...(stringMeta(metadata, 'projectSlug')
        ? { projectSlug: stringMeta(metadata, 'projectSlug') }
        : {}),
      ...(delegationProjectSlugJoin(metadata)
        ? { projectSlugJoin: delegationProjectSlugJoin(metadata) }
        : {}),
      ...(stringMeta(metadata, 'parentTaskId')
        ? { parentTaskId: stringMeta(metadata, 'parentTaskId') }
        : {}),
      ...(stringMeta(metadata, 'delegationTitle')
        ? { title: stringMeta(metadata, 'delegationTitle') }
        : {}),
      ...(delegationMode(metadata) ? { mode: delegationMode(metadata) } : {}),
    };
  }
  return undefined;
}

/**
 * Metadata key on a delegator-side peer record's `session.configured` event
 * that carries the paired Station's last-reported open request (an object)
 * or its absence (`null`). Written only by
 * `OrchestrationService.recordPeerDelegationPendingRequest`; the event
 * carries no `taskId`, so it never restates the delegation binding.
 */
export const PEER_PENDING_REQUEST_METADATA_KEY = 'peerPendingRequest';

const PEER_REQUEST_TYPES = new Set([
  'approval',
  'permission',
  'confirmation',
  'input',
]);

/**
 * The latest peer pending-request observation in `events`: the request, or
 * `null` when the latest observation reported none, or `undefined` when no
 * observation is present. Malformed shapes read as `undefined` (no fact), so
 * a partial write can never name a request.
 */
export function extractPeerPendingRequestObservation(
  events: readonly CanonicalRuntimeEvent[],
): OrchestrationPeerPendingRequest | null | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.method !== 'session.configured') continue;
    const metadata =
      event.metadata && typeof event.metadata === 'object'
        ? event.metadata
        : undefined;
    if (!metadata || !(PEER_PENDING_REQUEST_METADATA_KEY in metadata)) continue;
    const value = metadata[PEER_PENDING_REQUEST_METADATA_KEY];
    if (value === null) return null;
    if (!value || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const observedAt =
      typeof record.observedAt === 'string' ? record.observedAt : '';
    if (!id || !observedAt) return undefined;
    return {
      id,
      ...(typeof record.type === 'string' && PEER_REQUEST_TYPES.has(record.type)
        ? {
            type: record.type as OrchestrationPeerPendingRequest['type'],
          }
        : {}),
      ...(typeof record.title === 'string' && record.title.trim()
        ? { title: record.title }
        : {}),
      // The binding pair is read only whole.
      ...(typeof record.eventId === 'string' &&
      record.eventId &&
      typeof record.threadId === 'string' &&
      record.threadId
        ? { eventId: record.eventId, threadId: record.threadId }
        : {}),
      ...(typeof record.body === 'string' && record.body.trim()
        ? { body: record.body }
        : {}),
      ...(typeof record.callerCanRespond === 'boolean'
        ? { callerCanRespond: record.callerCanRespond }
        : {}),
      observedAt,
    };
  }
  return undefined;
}

/** Only a peer record carries the paired Station's request. */
function withPeerPendingRequest(
  delegation: OrchestrationDelegationContext | undefined,
  events: readonly CanonicalRuntimeEvent[],
): OrchestrationDelegationContext | undefined {
  if (delegation?.environmentKind !== 'peer') return delegation;
  const observed = extractPeerPendingRequestObservation(events);
  return observed
    ? { ...delegation, peerPendingRequest: observed }
    : delegation;
}

/**
 * The durable event-store fact projection uses these exact one-event reducer
 * predicates. Keeping them beside the session reducer prevents a bounded
 * read from turning a malformed or partial metadata shape into an invented
 * session fact.
 */
export function projectionFactKeysForEvent(
  event: CanonicalRuntimeEvent,
): Array<{ key: string; first?: boolean }> {
  const facts: Array<{ key: string; first?: boolean }> = [];
  if (event.method === 'turn.started' && isClientOrigin(event.clientOrigin)) {
    // The write projector adds at most one `turn-origin:other` fact relative
    // to this fixed first fact. Together with the dedicated latest-turn slot,
    // those two rows answer diversity without retaining one row per device.
    facts.push({ key: 'turn-origin:first', first: true });
  }
  if (extractModelLaunchPlan([event])) {
    facts.push({ key: 'model-launch-plan', first: true });
  }
  if (extractDelegationContext([event])) {
    facts.push({ key: 'delegation' });
  }
  if (extractPeerPendingRequestObservation([event]) !== undefined) {
    facts.push({ key: 'peer-pending-request' });
  }
  if (extractAttachedSessionAttribution([event])) {
    facts.push({ key: 'attribution' });
  }
  const receipt = extractModelSelectionReceipt([event]);
  if (receipt.requestedModel) facts.push({ key: 'model-selection-requested' });
  if (receipt.appliedModel) facts.push({ key: 'model-selection-applied' });
  if (effectiveModelBoundary(event).boundary) {
    facts.push({ key: 'effective-model-boundary' });
  }
  if (extractReportedModel([event])) facts.push({ key: 'reported-model' });
  if (readEngineMode(event)) facts.push({ key: 'engine-mode' });
  if (
    event.method === 'session.approval-reviewer-observed' &&
    event.provider === 'codex'
  )
    facts.push({ key: 'approval-reviewer' });
  // A bounded projection retains one latest fact per initiator, not per turn:
  // a session can restart indefinitely, so adding turn identity to the key
  // makes retained state grow forever. The projector still matches event
  // turnId to the current terminal turn before using these facts.
  if (event.method === 'session.stop-settled') {
    facts.push({
      key: `settled-stop:${event.initiatedBy ?? 'unknown'}`,
    });
  }
  return facts;
}

/**
 * archive#3408: `'agent'` is the ONLY value either launch writer puts in the
 * binding event — `station-control-delegation.ts`'s delegated-task start and
 * `execution-target-execution.ts`'s foreground dispatch both write it. This
 * allowlist accepted only `'station-agent'|'agent-app'`, so the projected
 * delegation record for a locally-launched task carried no target binding at
 * all, and `station delegate events` (which reads this projection) refused the
 * caller's own task while `station delegate status` (which reads the raw
 * binding event) accepted it.
 */
function delegationTargetKind(
  metadata: Record<string, unknown> | undefined,
): 'station-agent' | 'agent-app' | 'agent' | undefined {
  const value = metadata?.targetKind;
  return value === 'station-agent' || value === 'agent-app' || value === 'agent'
    ? value
    : undefined;
}

/**
 * archive#1463: an unrecognised value is dropped rather than passed through —
 * a durable record written by a newer Station must not surface a join state
 * this Station cannot describe, and absence already has a defined meaning
 * ("recorded before this field existed").
 */
function delegationProjectSlugJoin(
  metadata: Record<string, unknown> | undefined,
): OrchestrationDelegationContext['projectSlugJoin'] {
  const value = metadata?.projectSlugJoin;
  return value === 'local' ||
    value === 'directory-corroborated' ||
    value === 'unverified-cross-machine'
    ? value
    : undefined;
}

function delegationEnvironmentKind(
  metadata: Record<string, unknown> | undefined,
): OrchestrationDelegationContext['environmentKind'] {
  const value = metadata?.environmentKind;
  return value === 'current' || value === 'ssh' || value === 'peer'
    ? value
    : undefined;
}

function stringMeta(
  metadata: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = metadata?.[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * The terminal fact of the session's latest turn of its latest invocation:
 * its own `turn.completed`, `turn.aborted` or `runtime.error`, read with the
 * lifecycle's own identity rule (`acceptsTurnTerminalEvent` against
 * `turnIdentityAnchorForEvents`). That anchor is the turn and invocation the
 * latest start accepted, and a steer that carries no invocation keeps the
 * invocation it steers, so a delayed completion of an earlier invocation that
 * reuses a native turn id is not this turn's. Undefined when none was
 * observed.
 *
 * A `runtime.error` that names no turn (a process-level error) is not a turn's
 * outcome once the turn has its own terminal fact; it is the fact only for a
 * turn that has none, which the process error ended. The turn's end time and
 * its cut-off both read this one fact.
 */
function latestTurnTerminalEvent(
  events: CanonicalRuntimeEvent[],
): CanonicalRuntimeEvent | undefined {
  let latestStart = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.method === 'turn.started') {
      latestStart = index;
      break;
    }
  }
  if (latestStart < 0) return undefined;
  const anchor = turnIdentityAnchorForEvents(events);
  let unattributedError: CanonicalRuntimeEvent | undefined;
  for (let index = events.length - 1; index > latestStart; index -= 1) {
    const event = events[index];
    if (!event) continue;
    if (event.method === 'runtime.error' && isDeferredRetriableTurnError(event))
      continue;
    if (isUnattributedRuntimeError(event)) {
      unattributedError ??= event;
      continue;
    }
    if (
      (event.method === 'turn.completed' ||
        event.method === 'turn.aborted' ||
        event.method === 'runtime.error') &&
      acceptsTurnTerminalEvent(event, anchor)
    )
      return event;
  }
  return unattributedError;
}

/**
 * The identity of the terminal fact the summary's end time and cut-off come
 * from ({@link latestTurnTerminalEvent}), and of the turn running now (the
 * lifecycle's own anchor, while a turn is open), with the host's global
 * sequence of each when the caller supplied it. Identity says whether a client's
 * card names the same turn as this summary; only the sequence says which of
 * the two is later, and only within one stream epoch (a replacement event store
 * restarts the numbering). The sequence fields are absent where the caller
 * holds payloads only, and when the terminal fact is a process-level error that
 * names no turn.
 */
function turnIdentityFields(
  events: CanonicalRuntimeEvent[],
  sequences?: ReadonlyMap<string, number>,
): Pick<
  OrchestrationSessionSummary,
  | 'lastTurnTerminalTurnId'
  | 'lastTurnTerminalInvocationId'
  | 'lastTurnTerminalSequence'
  | 'activeTurnId'
  | 'activeInvocationId'
  | 'activeTurnSequence'
> {
  const terminal = latestTurnTerminalEvent(events);
  const anchor = hasOpenTurn(events)
    ? turnIdentityAnchorForEvents(events)
    : undefined;
  const active =
    typeof anchor === 'string'
      ? { turnId: anchor }
      : anchor
        ? { turnId: anchor.turnId, invocationId: anchor.invocationId }
        : undefined;
  const terminalSequence =
    terminal?.turnId && terminal.eventId
      ? sequences?.get(terminal.eventId)
      : undefined;
  const activeStart = active
    ? activeTurnStartEvent(events, active.turnId)
    : undefined;
  const activeSequence = activeStart?.eventId
    ? sequences?.get(activeStart.eventId)
    : undefined;
  return {
    ...(terminalSequence !== undefined
      ? { lastTurnTerminalSequence: terminalSequence }
      : {}),
    ...(activeSequence !== undefined
      ? { activeTurnSequence: activeSequence }
      : {}),
    ...(terminal?.turnId ? { lastTurnTerminalTurnId: terminal.turnId } : {}),
    ...(terminal?.turnId && terminal.invocationId
      ? { lastTurnTerminalInvocationId: terminal.invocationId }
      : {}),
    ...(active ? { activeTurnId: active.turnId } : {}),
    ...(active?.invocationId
      ? { activeInvocationId: active.invocationId }
      : {}),
  };
}

/**
 * The start of the turn running now: the latest non-steer `turn.started` for
 * the anchored turn (a steer joins a running turn), else the latest start of
 * any kind.
 */
function activeTurnStartEvent(
  events: CanonicalRuntimeEvent[],
  turnId: string,
): CanonicalRuntimeEvent | undefined {
  let latest: CanonicalRuntimeEvent | undefined;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.method !== 'turn.started') continue;
    latest ??= event;
    if (event.turnId === turnId && event.inputKind !== 'steer') return event;
  }
  return latest;
}

/**
 * Each persisted event's global sequence by `eventId`, for
 * `buildOrchestrationSessionSummary`'s `eventSequences`.
 */
export function eventSequencesOf(
  rows: ReadonlyArray<{
    payload: { eventId?: string };
    globalSequence: number;
  }>,
): ReadonlyMap<string, number> {
  const sequences = new Map<string, number>();
  for (const row of rows)
    if (row.payload.eventId)
      sequences.set(row.payload.eventId, row.globalSequence);
  return sequences;
}

/**
 * #2459: when the session's latest turn actually ended — the time of that
 * turn's own terminal fact ({@link latestTurnTerminalEvent}). Deliberately not
 * `lastEventAt`: after a Station restart the last event is the restart's, and
 * a finished delegate would read as having run until then.
 */
function extractTerminalTurnAt(
  events: CanonicalRuntimeEvent[],
): string | undefined {
  return latestTurnTerminalEvent(events)?.createdAt;
}

/**
 * #2456: `AgentDelegationContext.depth`, as the delegate's launch stamped it
 * on `metadata.delegation` — read from the same binding event
 * `extractDelegationContext` reads. Absent unless a positive finite number.
 */
function extractDelegationDepth(
  events: CanonicalRuntimeEvent[],
): number | undefined {
  for (const event of [...events].reverse()) {
    if (
      event.method !== 'session.configured' &&
      event.method !== 'session.started'
    ) {
      continue;
    }
    const metadata =
      event.metadata && typeof event.metadata === 'object'
        ? (event.metadata as Record<string, unknown>)
        : undefined;
    if (!stringMeta(metadata, 'taskId')) continue;
    const delegation = metadata?.delegation;
    const depth =
      delegation && typeof delegation === 'object'
        ? (delegation as { depth?: unknown }).depth
        : undefined;
    return typeof depth === 'number' && Number.isFinite(depth) && depth > 0
      ? depth
      : undefined;
  }
  return undefined;
}

function delegationMode(
  metadata: Record<string, unknown> | undefined,
): string | undefined {
  const delegation = metadata?.delegation;
  if (!delegation || typeof delegation !== 'object') return undefined;
  const mode = (delegation as { mode?: unknown }).mode;
  return typeof mode === 'string' && mode.trim() ? mode : undefined;
}

export function buildAgentRunSummary(options: {
  persisted?: ProviderSession;
  loaded?: ProviderSession;
  events?: CanonicalRuntimeEvent[];
  /**
   * Overrides `events.length` for the run's `eventCount` (archive#1867) —
   * see {@link buildOrchestrationSessionSummary} for the rationale.
   */
  eventCount?: number;
  engineExecution?: AgentRunSummary['engineExecution'];
  /**
   * REQUIRED, for the same reason the summary builder's is (archive#1778):
   * `AgentRunSummary` re-declares a decision folded from the same raw
   * events, so leaving it undecorated leaves one of the three sibling shapes
   * ADR 0012 names outside the enforcement the required member exists to
   * provide.
   */
  answerability: SessionAnswerabilityObservation;
}): AgentRunSummary {
  const base = options.loaded ?? options.persisted;
  if (!base) {
    throw new Error('A persisted or loaded session is required');
  }

  const events = withoutCompletedTurnRecovery(options.events ?? []);
  const lastEvent = events.at(-1);
  const lastError = findTerminalFailureEvent(events);
  const configured = [...events]
    .reverse()
    .find((event) => event.method === 'session.configured');
  const lastResolvedRequestIds = new Set(
    events
      .filter((event) => event.method === 'request.resolved')
      .map((event) => event.requestId),
  );
  const hasOpenRequest = events.some(
    (event) =>
      event.method === 'request.opened' &&
      event.blocking !== false &&
      event.requestId &&
      !lastResolvedRequestIds.has(event.requestId),
  );

  const status = deriveAgentRunStatus({
    sessionStatus: base.status,
    events,
    hasOpenRequest,
  });
  const failureKind =
    status === 'failed' && lastError
      ? classifyAgentRunFailure(lastError)
      : undefined;
  const runtimeThreadId = extractRuntimeThreadId(base.resumeCursor);

  return {
    runId: base.threadId,
    sessionId: base.threadId,
    providerId: base.provider,
    source: 'orchestration',
    engineExecution: options.engineExecution ?? 'unknown',
    // The SAME derivation the session summary carries, over the SAME fold:
    // `projectSessionLifecycle` is re-run here rather than a lifecycle state
    // being passed in, so this shape cannot be decorated against a state
    // that disagrees with the one `buildOrchestrationSessionSummary` folded
    // from the identical inputs.
    answerability: projectRequestAnswerability({
      threadAttachment: options.answerability.threadAttachment,
      lifecycleState: projectSessionLifecycle({ session: base, events })
        .lifecycleState,
      providerRegistered: options.answerability.providerRegistered,
      observedBy: options.answerability.observedBy,
      observedAt: options.answerability.observedAt,
    }),
    status,
    ...(configured?.method === 'session.configured' && configured.cwd
      ? { cwd: configured.cwd }
      : {}),
    ...(runtimeThreadId ? { runtimeThreadId } : {}),
    startedAt: base.createdAt,
    updatedAt: lastEvent?.createdAt ?? base.updatedAt,
    ...(isTerminalAgentRunStatus(status)
      ? { completedAt: lastEvent?.createdAt ?? base.updatedAt }
      : {}),
    ...(failureKind ? { failureKind } : {}),
    ...(lastError?.method === 'runtime.error'
      ? { failureMessage: lastError.message }
      : {}),
    retryEligible: failureKind ? isAgentRunRetryEligible(failureKind) : false,
    attempt: 1,
    eventCount: options.eventCount ?? options.events?.length ?? 0,
  };
}

function classifyAgentRunFailure(
  event: Extract<CanonicalRuntimeEvent, { method: 'runtime.error' }>,
): AgentRunFailureKind {
  const code = event.code?.toLowerCase() ?? '';
  const message = event.message.toLowerCase();
  if (code.includes('offline') || message.includes('offline')) {
    return 'runtime_offline';
  }
  if (code.includes('recover') || message.includes('recover')) {
    return 'runtime_recovery';
  }
  if (code.includes('timeout') || message.includes('timeout')) {
    return 'timeout';
  }
  if (code.includes('cancel') || message.includes('cancel')) {
    return 'cancelled';
  }
  if (code.includes('tool')) {
    return 'tool_error';
  }
  if (event.retriable === true) {
    return 'runtime_recovery';
  }
  if (code.includes('agent')) {
    return 'agent_error';
  }
  if (event.retriable === false) {
    return 'agent_error';
  }
  return 'unknown';
}

function isAgentRunRetryEligible(kind: AgentRunFailureKind): boolean {
  return (
    kind === 'runtime_offline' ||
    kind === 'runtime_recovery' ||
    kind === 'timeout'
  );
}

/**
 * archive#1090: the `code` carried by the `runtime.error` a failed recovery
 * now leaves on the thread. Contains "recover" on purpose —
 * `classifyAgentRunFailure` reads that substring and classifies the run as
 * `runtime_recovery`, which `isAgentRunRetryEligible` treats as retryable.
 * A conversation Station could not reopen IS retryable: the usual cause is a
 * connection setting the user can change back.
 */

/**
 * Deterministic event id for a recovery failure, so the same failure recorded
 * on every subsequent restart collapses onto one row via
 * `appendEventIfAbsent`'s `INSERT OR IGNORE`. Without this, leaving the
 * session recoverable (below) would append a fresh identical error to the
 * transcript at every boot.
 *
 * Formatted as a UUID because `eventId` is a UUID everywhere else; the bytes
 * are a sha256 of the thread + message, not randomness.
 */
function recoveryFailureEventId(threadId: string, message: string): string {
  const hex = createHash('sha256')
    .update(`session-recovery-failed\u0000${threadId}\u0000${message}`)
    .digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/**
 * archive#3476: everything the engine-start half of session recovery needs.
 *
 * Extracted verbatim from the old body of {@link recoverOrchestrationSessions}
 * — this is the same pipeline that used to run once per persisted session at
 * boot. It now runs once per session, at the moment something actually needs
 * an engine, which is the whole point of the issue: 18 engines / 6.4 GB were
 * spawned 36 seconds after boot for conversations nobody had opened.
 */
export interface RecoveredSessionStartOptions {
  signal?: AbortSignal;
  /** Production composition reauthorizes the retained Project after preparation. */
  assertRetainedWorkspaceAuthorized?: (threadId: string) => Promise<void>;
  /** Production composition joins the same durable start/turn authority. */
  invokeSessionStart?: (
    threadId: string,
    invoke: () => Promise<ProviderSession>,
    input: ProviderSessionStartInput,
  ) => Promise<ProviderSession>;
  eventStore?: EventStore;
  assertAdapterReady: (
    adapter: ProviderAdapterShape,
    connectionId?: string,
  ) => Promise<void>;
  /** Binds the started session to the adapter now holding its engine. */
  trackStartedSession: (
    session: ProviderSession,
    adapter: ProviderAdapterShape,
  ) => void;
  logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
  /**
   * archive#895 wave B: re-resolve a recovered session's `ResolvedAgentDefinition`
   * (agent-authored tool servers/skills/prompt) before dispatch — the same
   * resolver `OrchestrationService.startSession` runs on a live start.
   * Optional — omitted in installations/tests that don't wire it, in which
   * case recovery input reaches the adapter exactly as before (A5).
   */
  resolveSessionAgent?: (
    input: ProviderSessionStartInput,
  ) => Promise<ProviderSessionStartInput>;
  /**
   * #2436: the conversation's recorded approval posture for the respawned
   * engine. Without it a dormant thread restarted with NO `modelOptions`, so
   * its posture was lost and Claude's spawn-only full-access grant could
   * never return.
   */
  applyApprovalPosture?: (
    adapter: ProviderAdapterShape,
    input: ProviderSessionStartInput,
  ) => Promise<ProviderSessionStartInput>;
  /**
   * archive#3549 review round 4 (independent, Codex), HIGH: recovery applied
   * `resolveSessionAgent` but NOT the agent's credential-profile pin, and
   * called `adapter.startSession` directly — so a pinned agent whose session
   * was recovered after a restart ran on the CONNECTION's account. The
   * original wrong-account defect survived in this path the whole time the
   * live-start path was being fixed three times over.
   *
   * Deliberately NOT lenient, unlike `resolveSessionAgent` above: that
   * resolver degrading costs a session its authored definition, which is
   * recoverable, while this one degrading bills a turn to the wrong account,
   * which is not. A rejection here refuses the command; it does not quarantine
   * the session.
   */
  applyCredentialProfile?: (
    input: ProviderSessionStartInput,
  ) => Promise<ProviderSessionStartInput>;
  /**
   * archive#895 wave B: replay the latest persisted `session.started` metadata for
   * a thread (reserved capability-delivery key already stripped by the
   * caller) so recovery input carries the same `metadata.agentSlug` /
   * `metadata.connectionId` a live start would have. `undefined` when no
   * metadata survives — recovery still proceeds (ACP falls back to the
   * resume cursor's connectionId; see acp-adapter.ts's archive#895 wave B doc
   * comment).
   */
  readSessionStartMetadata?: (
    threadId: string,
  ) => Record<string, unknown> | undefined;
  /**
   * The native resume binding the session's latest start recorded
   * (`NATIVE_RESUME_BINDING_METADATA_KEY` on its `session.started`), which
   * `readSessionStartMetadata` strips as a reserved key. A recovery that
   * resumes a native session on an adapter declaring
   * `continuity.recoveryBinding: 'required'` hands it back as
   * `nativeResumeBindingKey`. `undefined` when none was recorded.
   */
  readNativeResumeBindingKey?: (threadId: string) => string | undefined;
  /**
   * archive#1011: re-settle the recovered session's working directory the same way a
   * live start does (project binding → `cwd`). Recovery otherwise replays
   * only the `cwd` persisted at start, so a session created before that
   * resolution existed keeps recovering with none — and the engine keeps
   * inheriting the server process's directory. Optional; omitted in
   * installations/tests that don't wire it, in which case the persisted cwd
   * is used exactly as before.
   */
  resolveSessionCwd?: (
    input: ProviderSessionStartInput,
  ) => ProviderSessionStartInput | Promise<ProviderSessionStartInput>;
  /**
   * Shared model boundary supplied by OrchestrationService. It is invoked
   * before readiness or any adapter callback, including recovery.
   */
  prepareModelLaunch?: (
    adapter: ProviderAdapterShape,
    input: ProviderSessionStartInput,
    retainedModelId?: string,
  ) => ProviderSessionStartInput;
  recordAcceptedModelLaunch?: (
    adapter: ProviderAdapterShape,
    input: ProviderSessionStartInput,
  ) => void;
  /**
   * The engine-start lease, under the intent of whoever needs this start
   * (#4568). A capacity refusal is recorded like any failed reopen; a
   * person's Stop during the wait (`EngineStartCancelledError`) records
   * nothing, because nothing ran.
   */
  admitEngineStart?: (
    threadId: string,
  ) => Promise<RuntimeEngineStartLease | undefined>;
}

/**
 * The recorded native resume binding a start that resumes a session carries,
 * shared by restart recovery and the credential-profile retry. Only an
 * adapter declaring `continuity.recoveryBinding: 'required'` gets it, only
 * with a cursor to resume, and never when the start switches to another
 * credential profile, which changes the binding by design. Every other
 * adapter (Claude, Codex) gets none: its recorded key can change
 * legitimately (engine home, a deliberate profile switch, an older key
 * scheme), and passing it would refuse a resume that works today.
 */
export function recordedResumeBindingForStart(
  adapter: Pick<ProviderAdapterShape, 'metadata'>,
  resumeCursor: unknown,
  switchesCredentialProfile: boolean,
  readRecorded: () => string | undefined,
): string | undefined {
  if (resumeCursor === undefined || switchesCredentialProfile) return undefined;
  if (adapter.metadata?.continuity?.recoveryBinding !== 'required')
    return undefined;
  return readRecorded();
}

/**
 * archive#3476: start the engine for ONE already-restored session, using the
 * exact input a boot recovery pass used to build.
 *
 * Throws on every failure rather than swallowing it, because the caller is a
 * user-initiated turn: a session that silently never starts is worse than the
 * leak this change removes. Before rethrowing it leaves the same durable
 * evidence boot recovery left (archive#1090) — a `runtime.error` naming the
 * reason and `status: 'error'`, which keeps the row in the recovery set and
 * out of `closed`, so `resumeCursor` survives and the next attempt can work
 * once the user fixes the cause.
 */
export async function startRecoveredOrchestrationSession(options: {
  session: ProviderSession;
  adapter: ProviderAdapterShape;
  tenantExecutionContext?: TenantExecutionContext;
  options: RecoveredSessionStartOptions;
}): Promise<ProviderSession> {
  const { session, adapter, tenantExecutionContext } = options;
  const deps = options.options;
  try {
    throwIfAborted(deps.signal);
    // Metadata reads can fail for one damaged persisted event. Keep them
    // inside this session's boundary so the caller sees one typed failure.
    const recoveredMetadata = deps.readSessionStartMetadata?.(session.threadId);
    const recordedBindingKey = recordedResumeBindingForStart(
      adapter,
      session.resumeCursor,
      false,
      () => deps.readNativeResumeBindingKey?.(session.threadId),
    );
    let startInput: ProviderSessionStartInput = {
      threadId: session.threadId,
      provider: session.provider,
      ...(deps.prepareModelLaunch ? {} : { modelId: session.model }),
      cwd: session.cwd,
      resumeCursor: session.resumeCursor,
      ...(recordedBindingKey
        ? { nativeResumeBindingKey: recordedBindingKey }
        : {}),
      persistSession: session.persistSession,
      ...(tenantExecutionContext
        ? {
            tenantExecutionContext: tenantExecutionContextFromSession(
              tenantExecutionContext,
            ),
          }
        : {}),
      metadata: recoveredMetadata,
      ...(deps.signal ? { signal: deps.signal } : {}),
    };
    if (deps.resolveSessionCwd) {
      startInput = await raceWithSignal(
        Promise.resolve(deps.resolveSessionCwd(startInput)),
        deps.signal,
      );
    }
    startInput =
      deps.prepareModelLaunch?.(adapter, startInput, session.model) ??
      startInput;
    // chat-dock-maximize-readiness (AC8): model launch rejection above is
    // deliberately before this potentially side-effecting readiness probe.
    const recoveredConnectionId =
      typeof recoveredMetadata?.connectionId === 'string'
        ? recoveredMetadata.connectionId
        : undefined;
    await raceWithSignal(
      deps.assertAdapterReady(adapter, recoveredConnectionId),
      deps.signal,
    );
    if (deps.applyApprovalPosture) {
      startInput = await raceWithSignal(
        Promise.resolve(deps.applyApprovalPosture(adapter, startInput)),
        deps.signal,
      );
    }
    if (deps.resolveSessionAgent) {
      startInput = await raceWithSignal(
        Promise.resolve(deps.resolveSessionAgent(startInput)),
        deps.signal,
      );
    }
    const unavailableReason = sessionAgentStartUnavailableReason({
      agentSlug: startInput.metadata?.agentSlug,
      hasResolvedAgent:
        Boolean(startInput.agent) ||
        sessionDeliveryChannels(startInput.provider) === undefined,
    });
    if (unavailableReason) throw new Error(unavailableReason);
    // Apply credentials before reserving the independent engine-start slot.
    // Not wrapped in a try/catch: see `applyCredentialProfile`'s docs.
    if (deps.applyCredentialProfile) {
      startInput = await raceWithSignal(
        Promise.resolve(deps.applyCredentialProfile(startInput)),
        deps.signal,
      );
    }
    // #4435: the adapter's governance check runs before the start boundary,
    // as it does for a fresh start. Inside the boundary, a definitive refusal
    // (OpenCode's approval rules could not be read) was recorded as a start
    // that may have happened, and every retry was refused behind it.
    if (adapter.preflightStart)
      await raceWithSignal(adapter.preflightStart(startInput), deps.signal);
    throwIfAborted(deps.signal);
    const admissionLease = await deps.admitEngineStart?.(startInput.threadId);
    let recovered: ProviderSession;
    try {
      recovered = await withEngineStartPreparation<ProviderSession>(
        deps.signal,
        async (invokeProvider) => {
          await deps.assertRetainedWorkspaceAuthorized?.(startInput.threadId);
          throwIfAborted(deps.signal);
          // #2873: a respawn re-resolves the folder an agent's dispatch recorded
          // and refuses a different result, before any adapter call.
          assertDispatchCwdUnmoved(startInput, startInput.cwd);
          return withTenantExecutionContext(
            startInput.tenantExecutionContext,
            () =>
              deps.invokeSessionStart
                ? deps.invokeSessionStart(
                    startInput.threadId,
                    () =>
                      invokeProvider(() => adapter.startSession(startInput)),
                    startInput,
                  )
                : invokeProvider(() =>
                    runEngineOutsideStationServerScope(() =>
                      adapter.startSession(startInput),
                    ),
                  ),
          );
        },
      );
    } finally {
      admissionLease?.release();
    }
    deps.recordAcceptedModelLaunch?.(adapter, startInput);
    const nextSession = {
      ...session,
      ...recovered,
      createdAt: session.createdAt,
      model: recovered.model ?? session.model,
      cwd: recovered.cwd ?? session.cwd,
      resumeCursor: recovered.resumeCursor ?? session.resumeCursor,
      continuationSourceThreadId: session.continuationSourceThreadId,
      persistSession: session.persistSession,
      ...(tenantExecutionContext ? { tenantExecutionContext } : {}),
    };
    deps.trackStartedSession(nextSession, adapter);
    deps.eventStore?.upsertSession(nextSession);
    return nextSession;
  } catch (error) {
    // #4568: a person's Stop cancelled this start while it waited for the
    // start lease. No provider started and nothing failed, so the Session
    // keeps its record exactly as it was.
    if (
      error instanceof EngineStartCancelledError ||
      error instanceof ReceiverExecutionRefusal
    )
      throw error;
    const message = errorMessage(error);
    deps.logger.warn('Failed to recover provider session', {
      provider: session.provider,
      threadId: session.threadId,
      error: message,
    });
    // archive#1090's contract, preserved byte-for-byte now that the failure
    // happens at first use instead of at boot: a `runtime.error` on the
    // thread so the transcript says why, and `status: 'error'` (never
    // `closed`, which NULLs `resume_cursor`) so the conversation stays
    // reopenable once the user undoes whatever broke it.
    const failedAt = new Date().toISOString();
    const failure =
      error instanceof SessionStartIndeterminateError ||
      error instanceof SessionStartRefusedError
        ? {
            ...providerFailure(error.kind, error.failurePhase),
            code: error.code,
          }
        : {
            ...providerFailure('unavailable'),
            code: SESSION_RECOVERY_FAILED_CODE,
          };
    // archive#1399 fix round 2, B3: this literal always constructs
    // `method: 'runtime.error'`, never `tool.completed` — routed through
    // the safe sanitizer anyway (a true no-op here) so the writer-inventory
    // ratchet needs no per-call-site exemption reasoning.
    deps.eventStore?.appendEventIfAbsent(
      safeSanitizeUIBlockEventProvenance(
        {
          eventId: recoveryFailureEventId(session.threadId, message),
          provider: session.provider,
          threadId: session.threadId,
          createdAt: failedAt,
          method: 'runtime.error',
          ...failure,
          severity: 'error',
          retriable: failure.retryable,
          message: `This conversation could not be reopened: ${message}`,
        } satisfies ProviderRuntimeErrorEvent,
        (warnMessage, meta) => deps.logger.warn(warnMessage, meta),
      ),
    );
    deps.eventStore?.upsertSession({
      ...session,
      status: 'error',
      updatedAt: failedAt,
    });
    throw error;
  }
}

/**
 * Restore every persisted session's STATE at boot — and start no engines.
 *
 * archive#3476: this used to `await adapter.startSession(...)` for every row
 * the skips below did not exclude, serially. On a real installation that meant
 * one engine subprocess per conversation ever created, because nothing ever
 * closes an idle session: 18 engines in a 51-second burst 36 seconds after
 * boot, 6.4 GB resident. It was not even delivering what it cost — that same
 * server logged 14 `acp prerequisites missing` skips and 13 probe timeouts, so
 * most of those processes were spawned, failed their readiness probe, and
 * stayed resident, neither recovered nor reclaimed.
 *
 * The engine now materialises on the session's first turn, via
 * {@link startRecoveredOrchestrationSession} reached through
 * {@link resolveOrchestrationAdapterForThread}'s `materializeSession` hook.
 * That second half is not optional: without it every restored session would
 * fail its first use with `No provider session found for thread`.
 */
/** Only a completed pass certifies which durable targets could not be observed. */
export interface AttachedSessionRecoveryObservation {
  readonly scanObserved: boolean;
  readonly failedTargets: ReadonlyMap<
    string,
    {
      readonly provider: string;
      readonly reason: 'quarantined' | 'missing-adapter' | 'presence-failed';
    }
  >;
}

export async function recoverOrchestrationSessions(options: {
  adapterRegistry: IProviderAdapterRegistry;
  eventStore?: EventStore;
  /**
   * `adapter` is passed ONLY when that adapter says it already holds the
   * thread — see the `hasSession` call below. It is what binds the session's
   * attachment fact, so handing one over unconditionally would claim this
   * process is holding an engine it is not.
   */
  trackSession: (
    session: ProviderSession,
    adapter?: ProviderAdapterShape,
  ) => void;
  logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
  requireTenantExecutionContext?: () => boolean;
  validateRecoveredTenantExecutionContext?: (
    context: TenantExecutionContext | undefined,
  ) => TenantExecutionContext | undefined;
  /** Removes an invalid persisted row from every in-memory read/publish path. */
  quarantineSession?: (session: ProviderSession) => void;
}): Promise<AttachedSessionRecoveryObservation> {
  const persistedSessions = options.eventStore?.readSessions() ?? [];
  // archive#1101: threadIds this pass restored — quarantined,
  // read-only-attached, already-closed/dead, and no-adapter sessions are
  // skipped and never appear in the 'session.recovery.completed' milestone
  // this function publishes once the whole pass finishes.
  const restoredThreadIds: string[] = [];
  const failedTargets = new Map<
    string,
    {
      provider: string;
      reason: 'quarantined' | 'missing-adapter' | 'presence-failed';
    }
  >();
  for (const session of persistedSessions) {
    // Validate BEFORE every recovery escape hatch. In particular, an attached
    // session used to be tracked and published before this check, allowing an
    // invalid hosted row to return through the raw persistence/read-model
    // path without an adapter ever being started.
    const tenantExecutionContext =
      options.validateRecoveredTenantExecutionContext
        ? options.validateRecoveredTenantExecutionContext(
            session.tenantExecutionContext,
          )
        : session.tenantExecutionContext;
    if (options.requireTenantExecutionContext?.() && !tenantExecutionContext) {
      failedTargets.set(session.threadId, {
        provider: session.provider,
        reason: 'quarantined',
      });
      options.quarantineSession?.(session);
      options.eventStore?.markSessionClosed(session.threadId, session.provider);
      options.logger.warn(
        'Hosted provider session was quarantined because its tenant execution context is missing or invalid',
        { provider: session.provider, threadId: session.threadId },
      );
      continue;
    }
    if (session.controlMode === 'read-only-attached') {
      options.trackSession({
        ...session,
        ...(tenantExecutionContext ? { tenantExecutionContext } : {}),
      });
      continue;
    }
    // archive#1827: `dead` (an engine's own structured terminal answer for
    // this SPECIFIC binding, e.g. Claude's "No conversation found with
    // session ID: ...") is skipped exactly like `closed` — recovery must
    // stop replaying it. `error` is deliberately NOT skipped here: that is
    // archive#1090's contract for a possibly user-recoverable failure (a
    // config problem the SAME resumeCursor may work again once fixed), and
    // it must keep being retried on every boot exactly as it does today.
    if (session.status === 'closed' || session.status === 'dead') continue;
    // A provider whose adapter is not registered in this process (an
    // unloaded plugin) is still skipped entirely, exactly as before: its
    // rows have never entered the in-memory read model and this change is
    // not the place to start.
    const adapter = options.adapterRegistry.get(session.provider);
    if (!adapter) {
      failedTargets.set(session.threadId, {
        provider: session.provider,
        reason: 'missing-adapter',
      });
      continue;
    }
    restoredThreadIds.push(session.threadId);
    // archive#3476: THIS is the whole recovery pass now. The session's state
    // is restored — it is listed, addressable, and resumable — and no engine
    // is started.
    //
    // The adapter is bound ONLY if it says it already holds the thread. That
    // is normally false after a restart (every in-tree adapter's `hasSession`
    // is an in-memory map lookup over sessions this process started), and the
    // point is that it is now DERIVED: the attachment fact `answerability`
    // reads means "an adapter holds this thread", not "recovery ran". An
    // out-of-tree adapter that genuinely survives — one attached to an
    // external process rather than owning a child — reports true here and is
    // correctly recorded as attached without Station starting anything.
    //
    // Guarded because adapters can arrive from runtime-loaded plugins, where
    // the contract is not enforcement: an unhandled throw here would sink the
    // whole pass, and every later session with it. The old per-session
    // try/catch contained exactly that, and this keeps the property — a
    // provider that cannot answer is simply not treated as holding anything.
    let attachedAdapter: ProviderAdapterShape | undefined;
    try {
      if (await adapter.hasSession(session.threadId)) attachedAdapter = adapter;
    } catch (error) {
      failedTargets.set(session.threadId, {
        provider: session.provider,
        reason: 'presence-failed',
      });
      options.logger.warn(
        'Provider adapter could not report whether it still holds a recovered thread; treating it as not attached',
        {
          provider: session.provider,
          threadId: session.threadId,
          error: errorMessage(error),
        },
      );
    }
    options.trackSession(
      {
        ...session,
        ...(tenantExecutionContext ? { tenantExecutionContext } : {}),
      },
      attachedAdapter,
    );
  }
  // archive#1101: fires once per recoverOrchestrationSessions() call,
  // regardless of the fate of individual sessions in this pass — tests await
  // this instead of a fixed setTimeout() tick after service.initialize() to
  // know the recovery pass has settled. archive#3476 changed what it counts
  // from "attempted to start" to "restored", because there is no longer any
  // start to attempt here; the set of threadIds is the same one the old pass
  // would have entered its try/catch with.
  receiptBus.publish({
    kind: 'session.recovery.completed',
    attemptedCount: restoredThreadIds.length,
    threadIds: restoredThreadIds,
  });
  return { scanObserved: options.eventStore !== undefined, failedTargets };
}

function mapOrchestrationSessionState(
  state: string,
): ProviderSession['status'] {
  if (state === 'running') return 'running';
  if (state === 'errored') return 'error';
  if (state === 'exited') return 'closed';
  return 'ready';
}

function deriveAgentRunStatus(options: {
  sessionStatus: ProviderSession['status'];
  events: CanonicalRuntimeEvent[];
  hasOpenRequest: boolean;
}): AgentRunStatus {
  let status: AgentRunStatus | null = null;
  // archive#3558: tracked in lockstep with `deriveLifecycleTransition`'s own
  // identity fold (`session-lifecycle-service.ts`'s `projectSessionLifecycle`)
  // so `turn.completed`/`turn.aborted` below can apply the SAME identity
  // guard that fold already applies — the two functions read the identical
  // events and must not answer a stale/orphaned terminal event differently.
  //
  // archive#3581 (FIXED): this used to guard only a stale terminal that
  // arrived while `activeTurnId` was still the PRECEDING turn's id.
  // `nextActiveTurnId` resolves `runtime.error`/`session.exited` to
  // `activeTurnId = undefined` (no `preserveDeferredRetry` here), and
  // `acceptsTurnTerminalEvent(event, undefined)` is unconditionally `true`
  // — so a stale terminal arriving AFTER either of those two events used to
  // pass this guard exactly as if no guard existed. `deriveLifecycleTransition`
  // shared the identical hole. Both now fold `nextTurnIdentityAnchor`
  // instead of `nextActiveTurnId` for exactly this local variable — that
  // fold retains a turn's id across the error/exit that used to discard it,
  // so a terminal naming an EARLIER, already-superseded turn is rejected
  // while a turn's own later completion (after its own earlier error) is
  // still accepted (the discriminator is TURN IDENTITY, not the provenance
  // of `undefined` — see `nextTurnIdentityAnchor`'s doc and the
  // `orchestration-session-state.test.ts` test formerly named
  // "the turn-identity guard does not protect ..." (archive#3581), now
  // rewritten to assert the correct `failed` outcome). archive#3557's
  // turn-scoped `latestTerminalEventForTurn` (event-store.ts) already
  // prevents a stale-turn terminal from reaching either fold through the
  // BOUNDED projection most callers use; `readSession`'s full-log path was
  // never inside that protection to begin with — turn-scoping narrows what
  // the bounded projection retains, not what the full log contains — so this
  // guard was the only thing standing between that caller and the gap, and
  // is now closed at the source rather than merely belt-and-braces over a
  // defense that already covered it.
  //
  // archive#3581 review round 2: this fold (no stamp early-return of its
  // own) was never the bypassable half — `deriveLifecycleTransition`'s
  // stamp early-return was (see that function's `isStaleTurnTerminal`,
  // BLOCK 1), which is why the two folds could disagree on a STAMPED,
  // already-persisted stale terminal even after the fold-level fix above.
  // Also `nextTurnIdentityAnchor` no longer clears on an accepted
  // terminal — it retains the last-started turn's id for the session's
  // life (MEDIUM 3) — so this variable's name understates it slightly:
  // "the identity anchor", not merely "the preceding turn's id".
  let turnIdentityAnchor: TurnIdentityAnchor | undefined;
  for (const event of projectReadTurnOutcomes(options.events)) {
    switch (event.method) {
      case 'session.started':
        // Attach fact, not progress: adapters publish this on every
        // startSession including reattach/recovery, so it may only
        // initialize a run's status, never reset an established one
        // (archive#1073 — the lifecycle fold's reattach fix, applied to the runs
        // fold the same way).
        status ??= 'starting';
        break;
      case 'session.state-changed':
        if (event.to === 'running') status = 'running';
        if (event.to === 'awaiting-approval') status = 'waiting_for_approval';
        if (event.to === 'completed') status = 'completed';
        if (event.to === 'aborted') status = 'cancelled';
        if (event.to === 'errored') status = 'failed';
        break;
      case 'request.opened':
        if (event.blocking === false) break;
        status = 'waiting_for_approval';
        break;
      case 'request.resolved':
        if (event.blocking === false) break;
        // archive#1284 (HIGH 1): honor the resting state the PRODUCER
        // stamps, when it stamps one. `request.resolved` folding to
        // `running` unconditionally is right for the ordinary case — a real
        // user answering a real approval does resume the work — and wrong
        // for a resolution recorded on a session that had already ended,
        // which put dead threads on `listAgentRuns` as `running` with no
        // `completedAt`, i.e. sorted as the freshest active work.
        //
        // The synthetic resolution that motivated this is GONE (archive#1745
        // projects the orphan cancellation at read time and writes nothing).
        // The producers left are real adapters and, since #3071,
        // interrupted-turn recovery, which resolves a dead turn's requests
        // `expired` BEFORE it aborts the turn and stamps no state: its
        // resolution folds to `running` here and the abort and banner that
        // follow it decide. The arm stays, and is not dead: `sessionState`
        // is a general field on the event and a producer that stamps a
        // resting state must be honoured for exactly the reason above. The `?? 'running'` fallback covers a resolution
        // that stamps nothing, which is the ordinary live case.
        //
        // Read here rather than compensated for at the producer:
        // compensating for a deaf fold by emitting a second synthetic
        // `session.state-changed` event no runtime produced would fabricate
        // events and double the lifecycle stamp. This way the runs fold and
        // the lifecycle fold read the SAME field of the SAME event.
        status =
          agentRunStatusFromSessionState(event.sessionState) ?? 'running';
        break;
      case 'runtime.error':
        if (
          typeof turnIdentityAnchor === 'object' &&
          (event.turnId !== undefined || event.invocationId !== undefined) &&
          !acceptsTurnTerminalEvent(event, turnIdentityAnchor)
        )
          break;
        // UX audit AW-8 (live): the SAME rule as `session.exited` below, for
        // the route the audit actually reproduced. Killing a pooled Claude
        // Code engine after its turn had finished published
        // `runtime.error("... process terminated by signal SIGKILL")`, not a
        // `session.exited`, and this arm rewrote an answered session to
        // `failed` — transcript, token count and all still on screen. A
        // recorded turn outcome is the session's outcome; a later failure of
        // the process that hosted it is a fact about the substrate.
        //
        // The discriminator is TURN ATTRIBUTION, not merely lateness — see
        // `isUnattributedRuntimeError`'s doc for the two neighbouring cases
        // that must still fail the session (a turn's own late failure, and a
        // ghost turn's). archive#3473's synthesized orphan failure carries the
        // turn id it closes, so it is unaffected either way.
        if (
          !isUnattributedRuntimeError(event) ||
          !(status && isTerminalAgentRunStatus(status))
        ) {
          status = 'failed';
        }
        break;
      case 'turn.started':
        status = 'running';
        break;
      case 'turn.aborted':
        // archive#3558: an orphaned terminal for a turn the session has
        // moved past (codex's own protocol timing — a late `turn/completed`
        // for turn-1 arriving after turn-2 is already current) must not
        // report `cancelled` for a session that is genuinely still running
        // turn-2 — the same rule `deriveLifecycleTransition` already applies.
        if (acceptsTurnTerminalEvent(event, turnIdentityAnchor))
          status = 'cancelled';
        break;
      case 'turn.completed':
        // archive#3557/#3558 fix-round review BLOCK 3: a user Stop leaves
        // BOTH a `turn.aborted` (published synchronously by
        // `interruptTurn`) and a later `turn.completed` (codex's own async
        // confirmation, `finishReason: 'cancelled'` via
        // `mapTurnFinishReason('interrupted')`) on the SAME turn id.
        // Whichever of the two the bounded projection surfaces for this
        // turn — event-store.ts's `latestTerminalEventForTurn` always picks
        // the later-sequence row, ordinarily `turn.completed` — must read as
        // a cancellation, or a user-initiated Stop reports `completed`.
        if (acceptsTurnTerminalEvent(event, turnIdentityAnchor)) {
          status =
            event.finishReason === 'cancelled' ? 'cancelled' : 'completed';
        }
        break;
      case 'session.exited': {
        // archive#3451 finding 1: a defined `exitCode` is the SAME
        // observation `deriveLifecycleTransition` (session-lifecycle-service.ts)
        // already folds to 'failed'/'completed' — it is a real, later fact
        // about the process substrate (only `finalizeUnexpectedExit` ever
        // sets it, from an actual observed exit) and must win over an
        // earlier optimistic status, not just fill an empty slot (`??=`), or
        // a session that crashed mid-turn kept reading `running` with no
        // `completedAt` — sorted as the freshest active work on
        // `listAgentRuns`. An UNDEFINED exitCode is not an observation at
        // all — every adapter's intentional `stopSession`/`interruptTurn`
        // publishes `session.exited` with no exitCode — so it keeps `??=`
        // and never overrides a status a real terminal event already
        // recorded.
        // archive#3451 finding M1: exitCode 0 FILLS rather than overrides —
        // mirrors the identical fix in `deriveLifecycleTransition`
        // (session-lifecycle-service.ts). archive#3473's synthesized
        // runtime.error (which sets `status = 'failed'` in the case above)
        // can be followed by a `session.exited{exitCode:0}` for the SAME
        // crash (a graceful-shutdown handler, a kill racing a clean-exit
        // path) - the exit code is a fact about the OS process, not proof
        // the turn succeeded, and must not clobber an already-recorded
        // failure back to 'completed'.
        //
        // archive#3451 fix round D6: exact parity with the lifecycle fold
        // requires ALSO treating `options.sessionStatus === 'error' | 'dead'`
        // as an already-failed state, not just an in-loop `status ===
        // 'failed'`. `deriveLifecycleTransition`'s `from` is seeded from
        // `providerStatusToLifecycleState(session.status)` BEFORE its loop
        // even starts, so a session whose PERSISTED status is 'error'/'dead'
        // begins that fold already at 'failed' — while this fold only
        // consults `sessionStatus` AFTER the loop, as a fallback for when no
        // in-band event set anything. Without this, a session with
        // `sessionStatus: 'error'` and only a `session.exited{exitCode:0}`
        // (no in-band runtime.error) diverged: lifecycle read 'failed', the
        // run read 'completed' — the exact disagreement finding 1's whole
        // fix exists to prevent.
        //
        // UX audit AW-R8: none of the above may reach a run
        // whose OUTCOME is already recorded. `session.exited` is a fact
        // about the OS process, and Station keeps pooled engine processes
        // resident long after a turn ends — so the process this event
        // describes routinely dies MINUTES after the work it was hosting
        // finished. Letting a non-zero exit code overwrite an
        // already-recorded `completed`/`cancelled` is what relabelled two
        // answered sessions `Failed` while their transcripts still held the
        // completed answers (reports/2-agent-workflows/REPORT.md AW-R8). A
        // turn that was still IN PROGRESS has no recorded outcome — `status`
        // is `running`/`starting`/`waiting_for_approval`, not terminal — so
        // the arms below still fold that crash to `failed`, which is the
        // case archive#3451 finding 1 added them for.
        //
        // `isTerminalAgentRunStatus` is the SAME predicate
        // `deriveLifecycleTransition` expresses as
        // `isSessionLifecycleStateAtRest(from)` (#2540: an `idle` session's
        // finished turn is a completed run, via `sessionLifecycleOutcome`);
        // the two folds must answer this event identically or they diverge
        // exactly as archive#3451/#3581 catalogue.
        if (status && isTerminalAgentRunStatus(status)) break;
        const impliedFailed =
          !status &&
          (options.sessionStatus === 'error' ||
            options.sessionStatus === 'dead');
        if (event.exitCode === 0) {
          if (!impliedFailed) status = 'completed';
        } else if (event.exitCode !== undefined) {
          status = 'failed';
        } else {
          status ??= 'cancelled';
        }
        break;
      }
    }
    turnIdentityAnchor = nextTurnIdentityAnchor(turnIdentityAnchor, event);
  }

  if (status) return status;

  if (options.hasOpenRequest) return 'waiting_for_approval';

  if (options.sessionStatus === 'closed') return 'cancelled';
  if (options.sessionStatus === 'error') return 'failed';
  // archive#1827: a `dead` engine binding is a failure, same as `error` —
  // the distinction between the two only matters to recovery/replay.
  if (options.sessionStatus === 'dead') return 'failed';
  if (options.sessionStatus === 'running') return 'running';
  if (options.sessionStatus === 'connecting') return 'starting';
  return 'running';
}

/**
 * The run-status a stamped `sessionState` implies, or `null` when the
 * lifecycle state says nothing terminal about the run (`queued`, `running`,
 * `needs_input`, `review_pending`, `blocked` all mean work is still live,
 * which is what the caller's `'running'` default already expresses).
 * Only the three stopped states map, and they map exactly — spelling
 * included: the lifecycle contract spells it `canceled`, `AgentRunStatus`
 * spells it `cancelled`.
 */
function agentRunStatusFromSessionState(
  state: SessionLifecycleState | undefined,
): AgentRunStatus | null {
  return state ? (sessionLifecycleOutcome(state) ?? null) : null;
}

function isTerminalAgentRunStatus(status: AgentRunStatus): boolean {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  );
}

function extractRuntimeThreadId(resumeCursor: unknown): string | undefined {
  if (
    resumeCursor &&
    typeof resumeCursor === 'object' &&
    'codexThreadId' in resumeCursor &&
    typeof resumeCursor.codexThreadId === 'string'
  ) {
    return resumeCursor.codexThreadId;
  }
  return undefined;
}

// archive#3581 (FIXED): this used to walk BACKWARD and return `undefined` as
// soon as it hit ANY `turn.completed`/`turn.aborted`, treating the first one
// found from the end as proof there is nothing left to report a failure
// for. That is exactly the class of bug archive#3581 covers: a stale terminal for
// an EARLIER, already-superseded turn (arriving after that turn's own
// `runtime.error`, while a LATER turn is what's actually running/failed)
// sits at the end of the array and used to make this function discard the
// real failure — `deriveAgentRunStatus` would read `status === 'failed'`
// while `buildAgentRunSummary` reported no `failureKind`/`failureMessage`/
// `retryEligible` at all (the issue's own stated symptom). Now folds FORWARD
// with the same `nextTurnIdentityAnchor`/`acceptsTurnTerminalEvent` identity
// guard `deriveAgentRunStatus` applies: a terminal is only treated as
// clearing the failure when it is ACCEPTED (names the anchor turn, or no
// turn has ever started); a rejected (stale/orphaned) terminal leaves the
// last-recorded failure in place, exactly mirroring what the status fold
// above already decides for the SAME event.
//
// Behavior change worth naming (archive#3581 review LOW 2): a
// `turn.completed`/`turn.aborted` with NO `turnId` at all — malformed, or a
// legacy row from before turn ids were universal — used to unconditionally
// clear the failure (the old backward walk stopped at ANY terminal,
// regardless of `turnId`). `acceptsTurnTerminalEvent` requires
// `Boolean(event.turnId)`, so such a terminal is now REJECTED and no longer
// clears a recorded failure. Arguably the better answer (a terminal that
// cannot even name its own turn is weaker evidence than a real
// `runtime.error`), and only reachable via a malformed/legacy row.
function findTerminalFailureEvent(
  events: CanonicalRuntimeEvent[],
): Extract<CanonicalRuntimeEvent, { method: 'runtime.error' }> | undefined {
  let turnIdentityAnchor: TurnIdentityAnchor | undefined;
  let lastFailure:
    | Extract<CanonicalRuntimeEvent, { method: 'runtime.error' }>
    | undefined;
  for (const event of projectReadTurnOutcomes(events)) {
    const nextAnchor = nextTurnIdentityAnchor(turnIdentityAnchor, event);
    if (
      event.method === 'turn.started' &&
      lastFailure?.turnId !== undefined &&
      !acceptsTurnTerminalEvent(lastFailure, nextAnchor)
    ) {
      lastFailure = undefined;
    } else if (event.method === 'runtime.error') {
      if (
        typeof turnIdentityAnchor === 'object' &&
        (event.turnId !== undefined || event.invocationId !== undefined) &&
        !acceptsTurnTerminalEvent(event, turnIdentityAnchor)
      )
        continue;
      lastFailure = event;
    } else if (
      (event.method === 'turn.completed' || event.method === 'turn.aborted') &&
      acceptsTurnTerminalEvent(event, turnIdentityAnchor)
    ) {
      lastFailure = undefined;
    }
    turnIdentityAnchor = nextAnchor;
  }
  return lastFailure;
}

function readModelRoute(value: unknown): ProviderSession['modelRoute'] {
  if (!value || typeof value !== 'object') return undefined;
  const route = value as Record<string, unknown>;
  if (
    typeof route.connectionId !== 'string' ||
    typeof route.label !== 'string' ||
    typeof route.endpoint !== 'string'
  )
    return undefined;
  try {
    const url = new URL(route.endpoint);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return undefined;
    return {
      connectionId: route.connectionId,
      label: route.label.slice(0, 200),
      endpoint: url.origin,
    };
  } catch {
    return undefined;
  }
}
