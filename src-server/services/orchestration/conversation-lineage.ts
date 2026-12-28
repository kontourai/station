import crypto from 'node:crypto';
import type {
  ConversationContextBoundaryProjection,
  ConversationContextBoundaryRequest,
} from '@kontourai/station-contracts/conversation-context-boundary';
import { isSummaryContextBoundary } from '@kontourai/station-contracts/conversation-context-boundary';
import { isLowContentPrompt } from '@kontourai/station-contracts/conversation-title';
import type {
  ConversationContextSeedReceipt,
  ConversationHandoffStatusProjection,
  ConversationListItem,
  OrchestrationSessionDetail,
  OrchestrationSessionSummary,
  StagedConversationHandoff,
} from '@kontourai/station-contracts/orchestration';
import {
  CONVERSATION_FORK_REFUSAL_CODES,
  CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE,
  CONVERSATION_HANDOFF_REFUSAL_CODES,
  CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE,
  type ConversationHandoffRefusalCode,
} from '@kontourai/station-contracts/orchestration';
import type {
  EngineId,
  NativeResumeIdentityStatus,
  ProviderSendTurnInput,
} from '@kontourai/station-contracts/provider';
import {
  NATIVE_RESUME_BINDING_METADATA_KEY,
  NATIVE_RESUME_IDENTITY_METADATA_KEY,
  providerSessionBindingEnded,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  foldedSessionLifecycleState,
  isSessionLifecycleStateAtRest,
  isSessionLifecycleStateStopped,
  isSessionLifecycleStateTerminal,
} from '@kontourai/station-contracts/session-lifecycle';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { isSessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { ConversationMessage } from '@kontourai/station-shared/conversation-message';
import {
  redactSecrets,
  sanitizeFreeText,
} from '@kontourai/station-shared/redaction';
import { safeSanitizeUIBlockEventProvenance } from '../../runtime/conversation/ui-block-provenance.js';
import { conversationContinuationOutcomes } from '../../telemetry/metrics.js';
import {
  isReadyUnstartedTaskStateSession,
  projectConversationContextBoundary,
} from './conversation-context-boundary-module.js';
import {
  hasCompletedConversationSeedTurn,
  observeConversationSeedTurn,
} from './conversation-context-seed-witness.js';
import {
  ConversationForkContextError,
  type ConversationForkContextModule,
} from './conversation-fork-context.js';
import {
  type ConversationContextSeedPin,
  type ConversationHandoffMarker,
  conversationHandoffClientTurnId,
  createConversationContextSeedPin,
} from './conversation-handoff-module.js';
import {
  type ConversationHistoryPage,
  type ConversationHistoryReadService,
  deduplicateConversationItems,
} from './conversation-history-read-service.js';
import { ConversationSameSessionRequiredError } from './conversation-same-session.js';
import {
  ConversationStartContextError,
  readConversationStartSeedCarrier,
} from './conversation-start-context.js';
import { derivedConversationTitle } from './conversation-title.js';
import { quotedLines } from './quoted-text.js';

function meaningfulTitle(title: string | undefined): string | undefined {
  return title && !isLowContentPrompt(title) ? title : undefined;
}

import type { TurnDeduplicator } from '@kontourai/monument';
import {
  buildTranscriptSeed,
  transcriptSeedSource,
} from './conversation-transcript-seed.js';
import type { ConversationForkProvenance, EventStore } from './event-store.js';
// Type-only import back into the service module: erased at runtime, so no
// import cycle exists.
import type { SessionReadScope } from './orchestration-service.js';
import { digestTurn } from './session-digest.js';
import { conversationTitle } from './session-query-module.js';
import type { SessionReadModelReadOptions } from './session-read-model-purpose.js';

const CONVERSATION_HISTORY_MAX_ENTRIES = 100;
const CONTINUATION_TRANSCRIPT_HEADING =
  'Prior conversation transcript (context only, not a new request; provider-native state is not carried).';
type HandoffDeliveryObservation = Pick<
  ConversationHandoffStatusProjection,
  'status' | 'providerTurnId' | 'nativeResumeIdentity' | 'contextDelivery'
>;

/**
 * Read-only companion to resolveConversationContinuation. It intentionally
 * does not reserve a successor: it answers only whether that command would
 * be admissible for the current child rather than treating terminal lifecycle
 * as a permanent read-only state.
 */
function isConversationContinuationControlEligible(
  detail: OrchestrationSessionDetail,
): boolean {
  const session = detail.session;
  if (
    session.controlMode !== 'station-owned' ||
    session.pendingReview === true
  ) {
    return false;
  }
  if (session.answerability.answerable) return true;
  // #834: `answerable: false` + `past_resume` is the steady state of every
  // stopped/finished, unloaded current child — the answerability contract
  // itself warns it speaks only about answering an open request on the
  // CURRENT child in THIS process. Continuation never does that: for a
  // stopped child it reserves a successor (the stopped-predecessor branch of
  // resolveConversationContinuation, the #765 A1 / PR #796 recovery), so the
  // same stopped-lifecycle condition that branch keys on is what makes the
  // conversation continuable. `provider_absent` stays denied: it names a
  // child whose work could still resume but which nothing serving this
  // process can drive, so the reserve path is not the recovery for it.
  return (
    session.answerability.qualification === 'past_resume' &&
    isSessionLifecycleStateStopped(
      foldedSessionLifecycleState(session.lifecycleState),
    )
  );
}

/**
 * #2316: whether a conversation that cannot be continued RIGHT NOW is only
 * waiting on its active turn — the open read's `continuationPending`, which the
 * UI renders as a busy wait rather than a read-only verdict.
 *
 * An approval opened on the live turn sets `pendingReview`, and that alone
 * made {@link isConversationContinuationControlEligible} deny, so a reload
 * while Claude waited on "Allow Bash?" read as "could not prove a writable
 * continuation". While a turn is active, an open request is that turn paused
 * on the user's decision: it settles when the request is answered, exactly
 * like any other active-turn wait. Every other denial still applies unchanged
 * (a read-only attachment, an unanswerable current child), and a pending
 * review with NO active turn — a request nothing live is waiting on — is still
 * not a wait.
 */
export function isConversationContinuationPending(
  detail: OrchestrationSessionDetail,
): boolean {
  if (detail.session.hasActiveTurn !== true) return false;
  return isConversationContinuationControlEligible({
    ...detail,
    session: { ...detail.session, pendingReview: false },
  });
}

/**
 * Whether the session ever started a turn (any `turn.*` event on record).
 * This is only the eligibility hint for naming a predecessor to retire. A send
 * that resolves between a first turn's dispatch and its `turn.started` write
 * sees no turn here, so the stop is re-decided when it runs:
 * `OrchestrationService.retireNeverRanSession` re-checks turn facts, in-flight
 * turns and "no longer current" under the Session's lifecycle lock.
 */
function hasTurnFacts(detail: OrchestrationSessionDetail): boolean {
  return detail.events.some((event) => event.method.startsWith('turn.'));
}

/**
 * Why an ordinary send may not start a reserved lineage child that has not
 * started yet, or undefined when it may. A handoff-reserved child must be
 * launched by its selected target, not by an ordinary continuation racing
 * after the reservation; a cancelled or indeterminate context boundary is not
 * startable. `resolveConversationContinuation` throws this reason; the open
 * read's `nextTurnStartsSession` reports nothing for it.
 */
function reservedTailRefusal(
  store: EventStore,
  tailSessionId: string,
): Error | undefined {
  if (store.conversationHandoffForSession(tailSessionId))
    return handoffRefusal(
      'This conversation has an explicit Agent/engine handoff awaiting its target session start.',
      CONVERSATION_HANDOFF_REFUSAL_CODES.awaitingTarget,
    );
  const boundary = store.conversationContextBoundaryForSuccessor(tailSessionId);
  if (boundary?.status === 'cancelled' || boundary?.status === 'indeterminate')
    return new Error('This conversation context boundary is not startable.');
  return undefined;
}

/**
 * A reset whose new Session has not started and still can: it waits, or its
 * start failed. One that ended without Station knowing how takes no send
 * (`reservedTailRefusal`), so it counts only while its failed start is held:
 * then the person can start the chat again.
 */
function resetCanStillStart(
  store: EventStore,
  reset: { readonly status: string; readonly successorSessionId: string },
): boolean {
  if (reset.status === 'indeterminate') {
    const start = store
      .sessionTurnBoundaryAuthority()
      .heldSessionStart?.(reset.successorSessionId);
    return start?.kind === 'available' && start.held;
  }
  return ['reserved', 'claimed', 'failed'].includes(reset.status);
}

/** The reset a person's "Start again" records, so a repeat finds it. */
const START_AGAIN_KEY_PREFIX = 'start-again:';

/** A handoff refusal carrying its machine code, as the busy refusal does. */
function handoffRefusal(
  message: string,
  code: ConversationHandoffRefusalCode,
): Error {
  return Object.assign(new Error(message), { code });
}

/**
 * #2540: whether a Session can take another turn itself. A turn's outcome
 * does not end its session. After a finished (`idle`), failed or stopped
 * (`canceled`) turn the follow-up runs in the same session (its engine is
 * still resident, or dispatch restarts it in place from its resume cursor),
 * so no second engine contends for the native thread. It cannot when it was
 * explicitly closed (terminal `completed`), or its engine binding can no
 * longer take a turn: `closed` or `dead` (dispatch cannot restart such a
 * row), or `error` (engines that mark a failed turn that way, Claude and ACP,
 * refuse further turns on it; Codex keeps its session `ready` through a
 * failed turn, and continues in place). A model change is decided separately
 * by `resolveConversationContinuation`.
 */
function sessionTakesNextTurn(
  session: OrchestrationSessionDetail['session'],
): boolean {
  return (
    !isSessionLifecycleStateTerminal(
      foldedSessionLifecycleState(session.lifecycleState),
    ) && !providerSessionBindingEnded(session.status)
  );
}

/**
 * Whether the engine definitively refused this Session's start (a model it
 * does not offer, a missing sign-in) and the Session ended there. Nothing was
 * ever sent in it, so whatever it was to carry was not delivered. The adapter
 * writes `start-refused` only after it has torn the start down.
 *
 * `events` must be the Session's whole history: from a filtered read a turn
 * that did run would look like one that never did.
 */
export function startRefusedBeforeAnyTurn(
  events: OrchestrationSessionDetail['events'],
): boolean {
  // Started again since its refusal, a turn may be under way there that is not
  // recorded yet: the latest of the two decides.
  const last = [...events]
    .reverse()
    .find(
      (event) =>
        event.method === 'session.started' ||
        (event.method === 'session.exited' && event.reason === 'start-refused'),
    );
  return (
    last?.method === 'session.exited' &&
    !events.some((event) => event.method === 'turn.started')
  );
}

/**
 * A Session whose binding ended (`error`, `dead`, `closed`) while its engine
 * process is still running: a failed stream with the process alive, before
 * the adapter has stopped it. A successor would resume the same native
 * conversation in a second engine beside it, so none is started.
 */
class ConversationPredecessorEngineLiveError extends Error {
  readonly code = CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE;

  constructor() {
    super(
      "This conversation's previous engine failed but its process has not stopped yet, so Station did not start a new one beside it and nothing was sent. Send again in a moment. If this keeps happening, restart Station, which stops that process.",
    );
    this.name = 'ConversationPredecessorEngineLiveError';
  }
}

function bindingEndedWithEngineLive(
  session: OrchestrationSessionDetail['session'],
  engineStillRunning: ((threadId: string) => boolean) | undefined,
): boolean {
  return (
    (session.status === 'closed' ||
      session.status === 'dead' ||
      session.status === 'error') &&
    engineStillRunning?.(session.threadId) === true
  );
}

export function canResolveConversationContinuation(
  detail: OrchestrationSessionDetail,
): boolean {
  return (
    isConversationContinuationControlEligible(detail) &&
    detail.session.hasActiveTurn !== true
  );
}

interface ConversationLineageDeps {
  // Value-typed deps, captured once at service construction (slice-3
  // precedent). Safe only while nothing mutates the service options
  // post-construction — nothing does today.
  eventStore?: EventStore;
  logger: { warn(message: string, meta?: Record<string, unknown>): void };
  turnDeduplicator?: TurnDeduplicator;
  conversationHistoryReader?: ConversationHistoryReadService;

  readSession: (
    threadId: string,
    authority: SessionReadScope,
  ) => Promise<OrchestrationSessionDetail | null>;
  /**
   * The owner recorded for a Session (its row or its own start record),
   * undefined when none was ever recorded; with `canUserReadSession`, which
   * decides a reader of a successor that recorded one.
   */
  recordedSessionOwnerId?: (threadId: string) => string | undefined;
  canUserReadSession?: (
    threadId: string,
    authority: SessionReadScope,
  ) => boolean;
  /**
   * #764: observed per-connection resume support, consulted BEFORE a
   * continuation takes the resumeCursor path. `false` must mean an OBSERVED
   * capability absence (an ACP initialize handshake that did not advertise
   * `loadSession`); `undefined` (unknown, or a non-ACP provider) keeps the
   * cursor path and leaves the ACP adapter's own fail-closed A3 ruling
   * authoritative.
   */
  resumeCursorSupport?: (requested: {
    provider: EngineId;
    connectionId?: string;
  }) => boolean | undefined;
  /**
   * #2540: whether this engine applies a model override on an ordinary turn
   * of a LIVE session (`modelLaunch.overridePerTurn`). A follow-up that asks
   * for a different model on an engine that cannot take it per turn needs a
   * successor started with that model, not the idle session. Absent means
   * the idle session is reused as-is.
   */
  perTurnModelOverride?: (provider: EngineId) => boolean;
  needsCoordinatorToolsSuccessor?: (
    conversationId: string,
    detail: OrchestrationSessionDetail,
  ) => boolean;
  /**
   * True only when the adapter the Session is bound to reports its engine
   * process still running (`engineEnded` false). Absent or unknown: false.
   */
  engineStillRunning?: (threadId: string) => boolean;
  /**
   * Whether this Session's launch configuration was replaced and its engine
   * cannot restart in place (no resume cursor). Its engine cannot re-bind,
   * so the next ordinary turn starts a successor under the current
   * configuration. A resumable one is restarted in place by the turn's
   * dispatch instead.
   */
  needsPolicySuccessor?: (threadId: string) => Promise<boolean>;
  /**
   * Stops the engine of the Session a policy successor replaced, when it is
   * idle, so it does not stay resident under the configuration it was
   * launched with. A busy one is left running; it does nothing for a
   * predecessor whose launch was not replaced.
   */
  retireReplacedSession?: (threadId: string) => Promise<void>;
  nativeReturnSupported?: (provider: EngineId) => boolean;
  nativeMemoryOwnsTranscriptFor?: (provider: EngineId) => boolean;
  nativeIdentityRequiredFor?: (provider: EngineId) => boolean;
  readForkContextDelivery?: (
    threadId: string,
    authority: SessionReadScope,
  ) => ReturnType<ConversationForkContextModule['delivery']>;
  readSessionMessages: (
    threadId: string,
    authority: SessionReadScope,
  ) => ConversationMessage[];
  /**
   * The Session's messages with content stored out of line resolved, for the
   * transcript seeds an engine receives (docs/design/event-content-spill.md).
   */
  readSessionSeedMessages: (
    threadId: string,
    authority: SessionReadScope,
  ) => ConversationMessage[];
  listSessionReadModel: (
    authority: SessionReadScope,
    options: SessionReadModelReadOptions,
  ) => Promise<OrchestrationSessionSummary[]>;
  canReadSession: (threadId: string, authority: SessionReadScope) => boolean;
}

/**
 * The most history a fork reads in its one synchronous pass, decided from
 * SQL before any payload loads. Measured on 40 tool-heavy Codex turns (2,563
 * events, 1.7 MB stored: 58 ms to read, 156 ms for the whole fork) and on ten
 * times that (25,603 events, 17.2 MB: 446 ms and 723 ms); these allow about
 * nine times the first and keep the read well under a second.
 */
export const FORK_SOURCE_MAX_EVENTS = 32_000;
export const FORK_SOURCE_MAX_BYTES = 16 * 1024 * 1024;

/** Deliberately shared by absent, unauthorized, and cross-tenant requests. */
export class ConversationContextBoundaryNotFoundError extends Error {
  readonly name = 'ConversationContextBoundaryNotFoundError';
  constructor() {
    super('Conversation context boundary not found');
  }
}

/**
 * Conversation lineage, handoff, and history (epic archive#4024, archive#4155):
 * the C11 cluster from the seam map — zero owned service fields (verified:
 * its only writes are durable event-store writes that move with the code,
 * plus transitive map writes through the real service methods the deps
 * close over). The service keeps flat same-named forwarders; the ones whose
 * bodies latched `initialize()` keep that latch in the forwarder (T9).
 */
export class ConversationLineage {
  constructor(private readonly deps: ConversationLineageDeps) {}

  /** Synchronous final fence, shared by new dispatch and prepared-turn resumption. */
  assertHandoffContextAtProviderTurn(input: ProviderSendTurnInput): void {
    const store = this.deps.eventStore;
    const boundary = store?.conversationContextBoundaryForSuccessor(
      input.threadId,
    );
    const sessionProvider = store?.readSessionByThread(
      input.threadId,
    )?.provider;
    if (
      boundary &&
      isSummaryContextBoundary(boundary.policy) &&
      !this.deps.nativeMemoryOwnsTranscriptFor?.(sessionProvider!) &&
      !store?.conversationStartContext(input.threadId)
    )
      throw new ConversationStartContextError(
        'The retained summary has no pinned delivery context.',
      );
    const marker = store?.conversationHandoffForSession(input.threadId);
    if (!store || !marker) return;
    const provider = store.readSessionByThread(input.threadId)?.provider;
    if (
      (provider && this.deps.nativeMemoryOwnsTranscriptFor?.(provider)) ||
      (!marker.contextSeed &&
        store.conversationContextBoundaryForSuccessor(input.threadId)
          ?.policy === 'empty-next-cold-start')
    )
      return;
    const clientTurnId = conversationHandoffClientTurnId(
      marker.conversationId,
      marker.idempotencyKey,
    );
    const pin = marker.contextSeed;
    if (
      pin &&
      input.clientTurnId === clientTurnId &&
      input.ambientContext?.includes(pin.text)
    )
      return;
    const completed =
      pin &&
      hasCompletedConversationSeedTurn({
        store,
        threadId: input.threadId,
        clientTurnId,
        expected: {
          kind: 'handoff',
          contextId: input.threadId,
          contextDigest: pin.pinDigest,
          seedDigest: pin.seedDigest,
        },
        requiresNativeIdentity:
          marker.nativeReturnSourceSessionId !== undefined,
      });
    let nativeIdentity: NativeResumeIdentityStatus | undefined;
    if (marker.nativeReturnSourceSessionId) {
      for (const event of store.listEvents(input.threadId)) {
        const payload = event.payload;
        if (
          payload.method !== 'session.configured' &&
          payload.method !== 'runtime.error'
        )
          continue;
        const value = payload.metadata?.[NATIVE_RESUME_IDENTITY_METADATA_KEY];
        if (value === 'matched' || value === 'mismatch') nativeIdentity = value;
      }
    }
    if (
      !completed ||
      (marker.nativeReturnSourceSessionId && nativeIdentity !== 'matched')
    )
      throw new ConversationStartContextError(
        'Handoff context delivery has not completed for the current native identity. Reconcile the handoff before continuing.',
      );
  }

  /**
   * Reuse the current execution session when its lifecycle, engine binding
   * and model support the next turn. Otherwise reserve a child beneath the
   * unchanged conversation; a failed or canceled turn alone does not require one.
   *
   * The reservation is durable before a provider is started. A retry after a
   * crash therefore receives the same child identity; concurrent callers
   * cannot create sibling children from one predecessor. A trusted native
   * cursor is reused when present; otherwise the next turn carries a bounded
   * provider-neutral transcript seed rather than silently forgetting turn 1.
   *
   * `sameSessionOnly` (#5869, a stepped automation's turns): the turn runs
   * in the current Session as itself, or not at all. Wherever this would
   * start a Session (a reserved child, or a successor it would reserve), it
   * throws `ConversationSameSessionRequiredError` instead, before reserving
   * or retiring anything.
   */
  async resolveConversationContinuation(
    conversationId: string,
    authority: SessionReadScope,
    requested: {
      provider: EngineId;
      connectionId?: string;
      modelOverride?: string;
      expectedInboxSessionId?: string;
      sameSessionOnly?: true;
    },
  ): Promise<{
    sessionId: string;
    startRequired: boolean;
    resumeCursor?: unknown;
    resumeModel?: string;
    transcriptSeed?: string;
    contextSeed?: ConversationContextSeedPin;
    nativeSourceSessionId?: string;
    nativeResumeBindingKey?: string;
    contextBoundary?: ConversationContextBoundaryProjection;
    retirePredecessorSessionId?: string;
    coordinatorToolsRestart?: boolean;
  }> {
    const store = this.deps.eventStore;
    const current = store?.conversationSessions(conversationId).at(-1);
    const expected = requested.expectedInboxSessionId;
    if (expected !== undefined && current?.sessionId !== expected)
      throw new Error(
        'The conversation changed while this message was waiting.',
      );
    if (!store || !current)
      return { sessionId: conversationId, startRequired: false };
    // #764: decide cursor-vs-seed BEFORE a child start. An observed ACP
    // capability absence (no loadSession) must take the transcriptSeed
    // fresh-child path here; the adapter's fail-closed start refusal stays
    // authoritative only for the cases this observation cannot speak for.
    const resumeSupported = this.deps.resumeCursorSupport?.(requested);
    const detail = await this.deps.readSession(current.sessionId, authority);
    if (!detail) {
      // The tail is a reserved child that never started: taking the turn
      // there would start a Session.
      if (requested.sameSessionOnly)
        throw new ConversationSameSessionRequiredError();
      // A handoff-reserved child must be launched by its selected target, not
      // by an ordinary continuation racing after the reservation. Once that
      // child exists, it is a normal current Session and may continue.
      const refusal = reservedTailRefusal(store, current.sessionId);
      if (refusal) throw refusal;
      const contextBoundary = store.conversationContextBoundaryForSuccessor(
        current.sessionId,
      );
      if (contextBoundary) {
        const predecessor = current.predecessorSessionId
          ? await this.deps.readSession(current.predecessorSessionId, authority)
          : null;
        // A reset (or any reserved successor) of a Session whose launch was
        // replaced retires that engine too, as an ordinary successor does.
        if (current.predecessorSessionId)
          await this.deps.retireReplacedSession?.(current.predecessorSessionId);
        return {
          sessionId: current.sessionId,
          startRequired: true,
          ...(store.isCoordinatorToolsRestart(current.sessionId)
            ? { coordinatorToolsRestart: true }
            : {}),
          contextBoundary: projectConversationContextBoundary(contextBoundary),
          ...((contextBoundary.policy === 'continue-from-history' ||
            isSummaryContextBoundary(contextBoundary.policy)) &&
          predecessor
            ? await this.pinnedContinuationLaunchContext(
                predecessor,
                requested,
                this.readConversationTranscriptMessages(
                  conversationId,
                  authority,
                ),
                resumeSupported,
                current.sessionId,
                authority,
              )
            : {}),
        };
      }
      // A reservation can outlive a crash between reservation and provider
      // start. Its immutable parent binding is checked by the foreground
      // seam before retrying this exact child start.
      observeConversationContinuation('reserved_unstarted');
      const predecessor = current.predecessorSessionId
        ? await this.deps.readSession(current.predecessorSessionId, authority)
        : null;
      if (current.predecessorSessionId)
        await this.deps.retireReplacedSession?.(current.predecessorSessionId);
      return {
        sessionId: current.sessionId,
        startRequired: true,
        ...(store.isCoordinatorToolsRestart(current.sessionId)
          ? { coordinatorToolsRestart: true }
          : {}),
        ...(predecessor
          ? await this.pinnedContinuationLaunchContext(
              predecessor,
              requested,
              this.readConversationTranscriptMessages(
                conversationId,
                authority,
              ),
              resumeSupported,
              current.sessionId,
              authority,
            )
          : {}),
      };
    }
    if (!isConversationContinuationControlEligible(detail)) {
      throw new Error(
        'This conversation is not writable under its current control state.',
      );
    }
    const delivery = await this.currentSessionDelivery(
      conversationId,
      detail,
      authority,
    );
    if (delivery instanceof Error) throw delivery;
    if (
      expected !== undefined &&
      store.conversationSessions(conversationId).at(-1)?.sessionId !== expected
    )
      throw new Error(
        'The conversation changed while this message was waiting.',
      );
    // A successor is reserved only when the current Session cannot take the
    // turn (`sessionTakesNextTurn`, which the conversation-open read also
    // reports as `nextTurnStartsSession`), or for a model switch the live
    // session cannot apply to a turn: the successor starts with the
    // requested model, as every follow-up did before sessions stayed
    // reusable.
    const requestedModel = requested.modelOverride?.trim();
    const needsModelRestart =
      !!requestedModel &&
      requestedModel !== detail.session.model?.trim() &&
      this.deps.perTurnModelOverride?.(requested.provider) === false;
    const needsToolsSuccessor =
      this.deps.needsCoordinatorToolsSuccessor?.(conversationId, detail) ===
      true;
    const needsPolicySuccessor =
      (await this.deps.needsPolicySuccessor?.(detail.session.threadId)) ===
      true;
    if (
      delivery !== 'redeliver' &&
      sessionTakesNextTurn(detail.session) &&
      !needsModelRestart &&
      !needsToolsSuccessor &&
      !needsPolicySuccessor
    ) {
      observeConversationContinuation('current_open');
      return { sessionId: current.sessionId, startRequired: false };
    }
    // Decided here, before the reservation below and before any launch.
    if (requested.sameSessionOnly)
      throw new ConversationSameSessionRequiredError();
    if (
      bindingEndedWithEngineLive(detail.session, this.deps.engineStillRunning)
    )
      throw new ConversationPredecessorEngineLiveError();
    const child = store.reserveNextConversationSession({
      conversationId,
      predecessorSessionId: current.sessionId,
      proposedSessionId: `${conversationId}:session:${crypto.randomUUID()}`,
      createdAt: new Date().toISOString(),
      ...(needsToolsSuccessor ? { coordinatorToolsRestart: true } : {}),
    });
    observeConversationContinuation(child.outcome);
    // Whatever reserved the child (a replaced launch, or an engine that
    // ended its turn in error over a replaced policy), a predecessor engine
    // still bound to a replaced configuration is retired here when it is
    // idle. One still running work is not stopped (that would kill the
    // work): it stays resident, its tools refused, until the idle sweep parks
    // it (never, with idle parking turned off). A predecessor that was not replaced is never stopped here.
    await this.deps.retireReplacedSession?.(current.sessionId);
    return {
      sessionId: child.lineage.sessionId,
      startRequired: true,
      ...(store.isCoordinatorToolsRestart(child.lineage.sessionId)
        ? { coordinatorToolsRestart: true }
        : {}),
      // A model change on a session that never ran a turn leaves its engine
      // process resident for nothing; name it so the start seam can end it
      // once the successor is up. Any session with turn facts keeps today's
      // lineage and lifecycle behaviour untouched.
      ...(needsModelRestart && !hasTurnFacts(detail)
        ? { retirePredecessorSessionId: current.sessionId }
        : {}),
      ...(await this.pinnedContinuationLaunchContext(
        // A redelivery must not resume the native thread that never
        // acknowledged the context: drop its cursor so the successor carries
        // the pinned transcript seed instead.
        delivery === 'redeliver'
          ? {
              ...detail,
              session: { ...detail.session, resumeCursor: undefined },
            }
          : detail,
        requested,
        this.readConversationTranscriptMessages(conversationId, authority),
        resumeSupported,
        child.lineage.sessionId,
        authority,
      )),
    };
  }

  /**
   * #3112: every execution Session of a durable conversation, in lineage
   * order. An id with no lineage of its own — a pre-lineage conversation, or
   * a child Session addressed directly — is its own single Session.
   */
  conversationSessionIds(conversationId: string): string[] {
    const lineage =
      this.deps.eventStore?.conversationSessions(conversationId) ?? [];
    return lineage.length > 0
      ? lineage.map((entry) => entry.sessionId)
      : [conversationId];
  }

  /**
   * #3112: the durable conversation a successor execution Session continues,
   * or undefined for a conversation's own root Session and for an id with no
   * lineage.
   */
  successorConversationId(sessionId: string): string | undefined {
    const lineage = this.deps.eventStore?.conversationForSession(sessionId);
    return lineage && lineage.conversationId !== sessionId
      ? lineage.conversationId
      : undefined;
  }

  /**
   * #4179: whether `resolveConversationContinuation` would start a Session
   * for the next ordinary turn (no model change), read without reserving
   * one. `described` is the Session `readCurrentConversationSession`
   * answered. Undefined when that turn would be refused (a handoff awaiting
   * its target, a control state continuation does not admit, a context
   * delivery not yet reconciled), so nothing is claimed about it.
   */
  async nextTurnStartsSession(
    conversationId: string,
    described: OrchestrationSessionDetail,
    authority: SessionReadScope,
  ): Promise<boolean | undefined> {
    const store = this.deps.eventStore;
    const tail = store?.conversationSessions(conversationId).at(-1);
    // No lineage: the continuation reuses the conversation's own Session.
    if (!store || !tail) return false;
    // The tail is reserved and unstarted: the next turn starts it unless
    // `resolveConversationContinuation` would refuse it (the same rule).
    if (described.session.threadId !== tail.sessionId)
      return reservedTailRefusal(store, tail.sessionId) ? undefined : true;
    if (!isConversationContinuationControlEligible(described)) return undefined;
    // A delivery read that fails refuses the send too (it throws there).
    const delivery = await this.currentSessionDelivery(
      conversationId,
      described,
      authority,
    ).catch((error: unknown) =>
      error instanceof Error ? error : new Error(String(error)),
    );
    if (delivery instanceof Error) return undefined;
    // That turn would be refused (no successor beside a live engine).
    if (
      bindingEndedWithEngineLive(
        described.session,
        this.deps.engineStillRunning,
      )
    )
      return undefined;
    return (
      delivery === 'redeliver' ||
      !sessionTakesNextTurn(described.session) ||
      this.deps.needsCoordinatorToolsSuccessor?.(conversationId, described) ===
        true ||
      (await this.deps.needsPolicySuccessor?.(described.session.threadId)) ===
        true
    );
  }

  /**
   * Whether an ordinary turn may run in the current started Session given its
   * pinned context delivery (a continuation seed, a fork seed, or a handoff
   * seed). Undefined when it may; an Error while it must be refused until the
   * delivery is reconciled. `resolveConversationContinuation` throws that
   * refusal; the open read's `nextTurnStartsSession` claims nothing while it
   * stands.
   *
   * `'redeliver'` when a handoff's (not a native return's) or a plain
   * continuation's (no context boundary) seed-bearing turn reached a
   * definitive failure: `turn.aborted` or `runtime.error` for that exact
   * turn, e.g. the user stopped the first turn after an engine switch, or
   * stopped the redelivery's own first turn too. Also when the engine refused
   * the seeded Session's start, so no turn could carry it.
   * The context was provably not acknowledged, and refusing every later send
   * would leave the conversation with no way forward, so the next ordinary
   * turn reconciles it as a fresh handoff to the same target would: it starts
   * a successor Session whose own pinned transcript seed carries the whole
   * conversation, never the failed Session's native cursor. An open or
   * uncertain seed turn is still refused: resending could duplicate it.
   */
  private async currentSessionDelivery(
    conversationId: string,
    detail: OrchestrationSessionDetail,
    authority: SessionReadScope,
  ): Promise<Error | 'redeliver' | undefined> {
    const store = this.deps.eventStore!;
    const sessionId = detail.session.threadId;
    const startSeed = store.conversationStartContext(sessionId);
    if (
      startSeed &&
      !this.deps.nativeMemoryOwnsTranscriptFor?.(detail.session.provider)
    ) {
      const started = [...detail.events]
        .reverse()
        .find((event) => event.method === 'session.started');
      const carrier = readConversationStartSeedCarrier(
        started?.method === 'session.started' ? started.metadata : undefined,
        startSeed,
      );
      const seedTurn = carrier && {
        store,
        threadId: sessionId,
        clientTurnId: carrier.clientTurnId,
        expected: {
          kind: 'boundary' as const,
          contextId: sessionId,
          contextDigest: startSeed.pinDigest,
          seedDigest: startSeed.seedDigest,
        },
        requiresNativeIdentity:
          this.deps.nativeIdentityRequiredFor?.(detail.session.provider) ===
          true,
      };
      if (!seedTurn || !hasCompletedConversationSeedTurn(seedTurn)) {
        // A plain continuation seed (no deliberate context boundary, which
        // includes the seed a redelivery pins) whose turn definitively failed
        // is redelivered by a fresh successor exactly as it was pinned. A
        // boundary's policy is the user's choice a plain successor would
        // not reproduce, so a failed boundary seed stays refused.
        // So is one whose engine refused the start: no turn ever carried it.
        const reset = store.conversationContextBoundaryForSuccessor(sessionId);
        if (
          seedTurn &&
          // A start again was Station's own way on, not a choice of context.
          (!reset || reset.idempotencyKey.startsWith(START_AGAIN_KEY_PREFIX)) &&
          (startRefusedBeforeAnyTurn(detail.events) ||
            (
              await observeConversationSeedTurn({
                ...seedTurn,
                ...(this.deps.turnDeduplicator
                  ? { deduplicator: this.deps.turnDeduplicator }
                  : {}),
              })
            ).contextStatus === 'failed')
        )
          return 'redeliver';
        return new ConversationStartContextError(
          // Only a boundary's own choice is left here after a refused start.
          // The person made it, so they make it again.
          startRefusedBeforeAnyTurn(detail.events)
            ? 'The engine refused to start this chat’s reset, so the context you chose was not sent. Open Reset agent context and choose again how to continue.'
            : 'Continuation context delivery has not completed. Reconcile the context before continuing.',
        );
      }
    }
    const handoff = store.conversationHandoffForSession(sessionId);
    const forkDelivery = await this.deps.readForkContextDelivery?.(
      sessionId,
      authority,
    );
    if (forkDelivery && forkDelivery.contextStatus !== 'completed')
      return new ConversationForkContextError(
        'Fork context delivery has not completed. Reconcile the fork before continuing.',
      );
    if (
      handoff &&
      !this.deps.nativeMemoryOwnsTranscriptFor?.(detail.session.provider) &&
      (handoff.contextSeed ||
        store.conversationContextBoundaryForSuccessor(sessionId)?.policy !==
          'empty-next-cold-start')
    ) {
      const delivery = await this.readConversationHandoffStatus(
        conversationId,
        handoff.idempotencyKey,
        authority,
      );
      // An accepted Session start does not establish delivery of its seed.
      // Ordinary reuse must not turn a failed or uncertain seeded turn into a
      // continuation that silently forgets the intervening conversation.
      const completed = handoff.contextSeed
        ? delivery?.contextDelivery?.status === 'completed' &&
          (!handoff.nativeReturnSourceSessionId ||
            delivery.nativeResumeIdentity === 'matched')
        : delivery?.status === 'completed';
      if (!completed) {
        // A native return never resends its catch-up automatically (module
        // map, ConversationSessionLineage); it stays refused.
        if (
          handoff.contextSeed &&
          !handoff.nativeReturnSourceSessionId &&
          (delivery?.contextDelivery?.status === 'failed' ||
            startRefusedBeforeAnyTurn(detail.events))
        )
          return 'redeliver';
        return new ConversationStartContextError(
          `${handoff.nativeReturnSourceSessionId ? 'Native-return' : 'Handoff'} context delivery has not completed. Reconcile the handoff before continuing.`,
        );
      }
    }
    return undefined;
  }

  /** Whether Station has a record of this chat, and so of whose it is. */
  isRecorded(conversationId: string): boolean {
    const store = this.deps.eventStore;
    return (
      store !== undefined &&
      (store.conversationSessions(conversationId).length > 0 ||
        store.readSessionByThread(conversationId) !== undefined)
    );
  }

  /**
   * The Session whose failed start blocks this conversation's next send, or
   * undefined: nothing is held, a start is still under way, or the caller may
   * not read the conversation. A first start that failed left no conversation
   * to read or continue, only its id.
   */
  async heldStartOf(
    conversationId: string,
    authority: SessionReadScope,
  ): Promise<string | undefined> {
    const store = this.deps.eventStore;
    if (!store) return undefined;
    const tail = this.currentConversationSessionId(conversationId);
    const start = store.sessionTurnBoundaryAuthority().heldSessionStart?.(tail);
    if (start?.kind !== 'available' || !start.held) return undefined;
    return !this.isRecorded(conversationId) ||
      (await this.readCurrentConversationSession(conversationId, authority))
      ? tail
      : undefined;
  }

  /**
   * A person's "Start again" past a held start: the conversation continues
   * from its history in a new Session, never from an engine's saved
   * conversation, which the old engine may still have open. A reset or handoff
   * the failed Session was reserved for is kept as it was chosen.
   */
  async continuePastHeldStart(
    conversationId: string,
    heldSessionId: string,
    authority: SessionReadScope,
    request: { actorId: string; clientOrigin?: string },
  ): Promise<void> {
    const store = this.deps.eventStore;
    if (!store?.conversationSessions(conversationId).length) return;
    if (
      store.releaseUnstartedReservation(
        heldSessionId,
        `${conversationId}:session:${crypto.randomUUID()}`,
      ) === 'moved'
    )
      return;
    try {
      await this.reserveConversationContextBoundary(conversationId, authority, {
        policy: 'continue-from-history',
        idempotencyKey: `${START_AGAIN_KEY_PREFIX}${heldSessionId}`,
        expectedCurrentSessionId:
          this.currentConversationSessionId(conversationId),
        ...request,
      });
    } catch (error) {
      // Pressed twice: the first press already continued it.
      if (
        !store.conversationContextBoundaryByKey(
          conversationId,
          `${START_AGAIN_KEY_PREFIX}${heldSessionId}`,
        )
      )
        throw error;
    }
  }

  /** Current replaceable Session for a durable conversation; legacy falls back to its id. */
  currentConversationSessionId(conversationId: string): string {
    return (
      this.deps.eventStore?.conversationSessions(conversationId).at(-1)
        ?.sessionId ?? conversationId
    );
  }

  /**
   * Authorize and read the current execution child for supervision without
   * reserving or starting another Session.
   */
  async readCurrentConversationSession(
    conversationId: string,
    authority: SessionReadScope,
  ): Promise<OrchestrationSessionDetail | null> {
    const currentSessionId = this.currentConversationSessionId(conversationId);
    const current = await this.deps.readSession(currentSessionId, authority);
    if (current) return current;

    // A durable reservation creates lineage before it creates a provider
    // Session.  Keep the canonical Conversation readable across that crash
    // window, but only by following the exact lineage tail back to its
    // authorized predecessor (a plain continuation reservation, an active
    // context-boundary, or an active handoff marker — #764). A missing
    // arbitrary lineage child is deliberately not a fallback: that would
    // turn corruption or a foreign child into an authorization bypass.
    const store = this.deps.eventStore;
    const currentLineage = store?.conversationSessions(conversationId).at(-1);
    if (
      !store ||
      !currentLineage ||
      currentLineage.sessionId !== currentSessionId ||
      !currentLineage.predecessorSessionId
    )
      return null;
    // In every arm below: a tail whose owner was recorded (a start that
    // failed, someone else continuing) is followed back only for a reader of
    // that tail too, so a chat continued by someone else is never presented
    // through its earlier Session. A tail that never recorded an owner was
    // never started and is followed as before.
    if (
      this.deps.recordedSessionOwnerId?.(currentSessionId) !== undefined &&
      this.deps.canUserReadSession?.(currentSessionId, authority) !== true
    )
      return null;
    const boundary =
      store.conversationContextBoundaryForSuccessor(currentSessionId);
    const handoff = store.conversationHandoffForSession(currentSessionId);
    // #764: a plain continuation reservation creates lineage with NO marker
    // of either kind. It is as legitimate a tail as the two marked kinds, and
    // the predecessor is reached under the same exact-tail +
    // authorized-predecessor shape the marked arms use.
    if (!boundary && !handoff) {
      return this.deps.readSession(
        currentLineage.predecessorSessionId,
        authority,
      );
    }
    const activeBoundary =
      boundary &&
      boundary.conversationId === conversationId &&
      boundary.predecessorSessionId === currentLineage.predecessorSessionId &&
      boundary.successorSessionId === currentSessionId &&
      ['reserved', 'claimed', 'failed', 'indeterminate'].includes(
        boundary.status,
      );
    if (
      !activeBoundary &&
      !this.unstartedHandoffPredecessor(conversationId, currentSessionId)
    )
      return null;
    return this.deps.readSession(
      currentLineage.predecessorSessionId,
      authority,
    );
  }

  /**
   * #2424: the predecessor of a PLAIN continuation reservation — a lineage
   * tail with no handoff marker and no context boundary. Only that tail is
   * one the next ordinary send reuses (`resolveConversationContinuation`
   * refuses a handoff tail and an unstartable boundary, and starts a
   * fresh-context child for a startable one). Says nothing about
   * whether the tail has started; callers establish that separately.
   */
  plainReservationPredecessor(conversationId: string): string | undefined {
    const store = this.deps.eventStore;
    const tail = store?.conversationSessions(conversationId).at(-1);
    if (!store || !tail?.predecessorSessionId) return undefined;
    if (store.conversationHandoffForSession(tail.sessionId)) return undefined;
    // A reset that carries the chat's history (or a summary of it) reads as
    // the chat did until it starts, and also when that start failed. Only an
    // empty one is told apart (`freshContextReservationPredecessor`).
    const reset = store.conversationContextBoundaryForSuccessor(tail.sessionId);
    if (
      reset &&
      (reset.policy === 'empty-next-cold-start' ||
        !resetCanStillStart(store, reset) ||
        store.readSessionByThread(tail.sessionId))
    )
      return undefined;
    return tail.predecessorSessionId;
  }

  /** The exact predecessor of a handoff whose target Session has not started. */
  unstartedHandoffPredecessor(
    conversationId: string,
    reservedSessionId: string,
  ): string | undefined {
    const store = this.deps.eventStore;
    const tail = store?.conversationSessions(conversationId).at(-1);
    if (
      !store ||
      tail?.sessionId !== reservedSessionId ||
      !tail.predecessorSessionId ||
      store.readSessionByThread(reservedSessionId)
    )
      return undefined;
    const handoff = store.conversationHandoffForSession(reservedSessionId);
    if (
      handoff?.conversationId !== conversationId ||
      handoff.sessionId !== reservedSessionId ||
      handoff.predecessorSessionId !== tail.predecessorSessionId
    )
      return undefined;
    return tail.predecessorSessionId;
  }

  /** The exact predecessor of a still-startable, unstarted empty reset. */
  freshContextReservationPredecessor(
    conversationId: string,
    reservedSessionId: string,
  ): string | undefined {
    const store = this.deps.eventStore;
    const tail = store?.conversationSessions(conversationId).at(-1);
    if (
      !store ||
      tail?.sessionId !== reservedSessionId ||
      !tail.predecessorSessionId ||
      store.readSessionByThread(reservedSessionId) ||
      store.conversationHandoffForSession(reservedSessionId)
    )
      return undefined;
    const boundary =
      store.conversationContextBoundaryForSuccessor(reservedSessionId);
    if (
      !boundary ||
      boundary.policy !== 'empty-next-cold-start' ||
      boundary.conversationId !== conversationId ||
      boundary.successorSessionId !== reservedSessionId ||
      boundary.predecessorSessionId !== tail.predecessorSessionId ||
      !resetCanStillStart(store, boundary)
    )
      return undefined;
    return tail.predecessorSessionId;
  }

  reservedConversationHandoff(sessionId: string) {
    return this.deps.eventStore?.conversationHandoffForSession(sessionId);
  }

  async reserveConversationContextBoundary(
    conversationId: string,
    authority: SessionReadScope,
    input: ConversationContextBoundaryRequest & {
      actorId: string;
      clientOrigin?: string;
    },
  ): Promise<ConversationContextBoundaryProjection> {
    const store = this.deps.eventStore;
    if (!store)
      throw new Error(
        'Conversation context boundaries require durable storage',
      );
    const existing = store.conversationContextBoundaryByKey(
      conversationId,
      input.idempotencyKey,
    );
    const lineage = store.conversationSessions(conversationId);
    const current = lineage.at(-1);
    if (!current || current.sessionId !== input.expectedCurrentSessionId)
      throw new Error(
        'The conversation changed before its context boundary could be reserved.',
      );
    const detail = await this.deps.readSession(current.sessionId, authority);
    if (!detail) throw new ConversationContextBoundaryNotFoundError();
    if (existing) {
      // Same-key replay is safe only for the same complete request identity.
      // Checking after the current lineage read also prevents a stale tab from
      // learning or reusing a predecessor it no longer controls.
      if (
        existing.policy !== input.policy ||
        existing.predecessorSessionId !== current.sessionId ||
        existing.actorId !== input.actorId
      ) {
        throw new Error(
          'The context boundary idempotency key names a different request.',
        );
      }
      return projectConversationContextBoundary(existing);
    }
    // #2540: at rest — an `idle` session (a finished turn) qualifies like a
    // stopped one; its explicit stop leaves it `idle`, not `canceled`.
    if (
      !(
        isSessionLifecycleStateAtRest(
          foldedSessionLifecycleState(detail.session.lifecycleState),
        ) ||
        (input.policy === 'task-state-next-cold-start' &&
          isReadyUnstartedTaskStateSession(store, current.sessionId))
      ) ||
      detail.session.hasActiveTurn ||
      (detail.session.openRequestIds?.length ?? 0) > 0
    )
      throw new Error(
        'Stop the current Session first: a context boundary requires an idle terminal Session with no active turn or approval.',
      );
    const result = store.reserveConversationContextBoundary({
      boundaryId: crypto.randomUUID(),
      conversationId,
      predecessorSessionId: current.sessionId,
      successorSessionId: `${conversationId}:session:${crypto.randomUUID()}`,
      idempotencyKey: input.idempotencyKey,
      policy: input.policy,
      status: 'reserved',
      actorId: input.actorId,
      ...(input.seed ? { seed: input.seed } : {}),
      ...(input.clientOrigin ? { clientOrigin: input.clientOrigin } : {}),
      createdAt: new Date().toISOString(),
    });
    return projectConversationContextBoundary(result.marker);
  }

  async readConversationContextBoundaryStatus(
    conversationId: string,
    idempotencyKey: string,
    authority: SessionReadScope,
  ): Promise<ConversationContextBoundaryProjection | null> {
    const store = this.deps.eventStore;
    const marker = store?.conversationContextBoundaryByKey(
      conversationId,
      idempotencyKey,
    );
    if (
      !marker ||
      !(await this.deps.readSession(marker.predecessorSessionId, authority))
    )
      return null;
    return projectConversationContextBoundary(marker);
  }

  async cancelConversationContextBoundary(
    conversationId: string,
    idempotencyKey: string,
    authority: SessionReadScope,
  ): Promise<ConversationContextBoundaryProjection | null> {
    const store = this.deps.eventStore;
    const marker = store?.conversationContextBoundaryByKey(
      conversationId,
      idempotencyKey,
    );
    if (
      !marker ||
      !(await this.deps.readSession(marker.predecessorSessionId, authority))
    )
      return null;
    return projectConversationContextBoundary(
      store!.cancelConversationContextBoundary(
        marker.boundaryId,
        new Date().toISOString(),
      ),
    );
  }

  claimConversationContextBoundaryColdStart(
    boundaryId: string,
    startCommandId: string,
  ) {
    return this.deps.eventStore?.claimConversationContextBoundaryColdStart(
      boundaryId,
      startCommandId,
      new Date().toISOString(),
    );
  }

  consumeConversationContextBoundary(
    boundaryId: string,
    startCommandId: string,
  ) {
    return this.deps.eventStore?.consumeConversationContextBoundary(
      boundaryId,
      startCommandId,
      new Date().toISOString(),
    );
  }

  releaseConversationContextBoundaryFailedClaim(
    boundaryId: string,
    indeterminate = false,
  ) {
    return indeterminate
      ? this.deps.eventStore?.markConversationContextBoundaryIndeterminate(
          boundaryId,
          new Date().toISOString(),
        )
      : this.deps.eventStore?.releaseConversationContextBoundaryFailedClaim(
          boundaryId,
          new Date().toISOString(),
        );
  }

  /**
   * Reserve the next child specifically for an explicit Agent/engine
   * handoff.  This is deliberately not part of ordinary continuation: the
   * caller has already resolved a configured, ready target, while this module
   * owns terminal-predecessor checks, durable idempotency and the portable
   * text-only context boundary.
   */
  async prepareConversationHandoff(
    conversationId: string,
    authority: SessionReadScope,
    target: {
      agentId: string;
      executionAgentId?: string;
      environmentId: string;
      connectionId?: string;
      modelId?: string;
      idempotencyKey: string;
      messageDigest: string;
      provider?: EngineId;
      stagedHandoff?: StagedConversationHandoff;
    },
  ): Promise<
    ReturnType<EventStore['reserveConversationHandoff']> & {
      transcriptSeed?: string;
      resumeCursor?: unknown;
      nativeResumeBindingKey?: string;
      contextBoundary?: ConversationContextBoundaryProjection;
    }
  > {
    const store = this.deps.eventStore;
    if (!store)
      throw new Error('Conversation handoff requires durable storage');
    const hasTarget = (marker: {
      predecessorSessionId: string;
      targetAgentId: string;
      targetExecutionAgentId?: string;
      targetEnvironmentId: string;
      targetConnectionId?: string;
      targetModelId?: string;
      messageDigest: string;
    }) =>
      (!target.stagedHandoff ||
        marker.predecessorSessionId ===
          target.stagedHandoff.expectedCurrentSessionId) &&
      marker.targetAgentId === target.agentId &&
      marker.targetExecutionAgentId === target.executionAgentId &&
      marker.targetEnvironmentId === target.environmentId &&
      marker.targetConnectionId === target.connectionId &&
      marker.targetModelId === target.modelId &&
      marker.messageDigest === target.messageDigest;
    const existing = store.conversationHandoffByKey(
      conversationId,
      target.idempotencyKey,
    );
    if (existing) {
      if (!hasTarget(existing)) {
        throw handoffRefusal(
          'The handoff idempotency key already names a different target or message.',
          CONVERSATION_HANDOFF_REFUSAL_CODES.idempotencyConflict,
        );
      }
      const boundary = store.conversationContextBoundaryForSuccessor(
        existing.sessionId,
      );
      const contextBoundary =
        boundary &&
        boundary.conversationId === conversationId &&
        boundary.predecessorSessionId === existing.predecessorSessionId &&
        boundary.successorSessionId === existing.sessionId
          ? projectConversationContextBoundary(boundary)
          : undefined;
      const nativeReturn = existing.nativeReturnSourceSessionId
        ? await this.nativeReturnContext(
            conversationId,
            authority,
            existing.nativeReturnSourceSessionId,
            target,
            existing.predecessorSessionId,
            existing.sessionId,
          )
        : undefined;
      if (
        existing.nativeReturnSourceSessionId &&
        (!nativeReturn || contextBoundary)
      ) {
        throw new Error(
          'The reserved native return is no longer available; no replacement activation was started.',
        );
      }
      if (
        nativeReturn &&
        nativeReturn.sourceEventId !== existing.nativeReturnSourceEventId
      ) {
        throw new Error(
          'The native return acceptance boundary changed; no replacement activation was started.',
        );
      }
      if (contextBoundary?.policy !== 'empty-next-cold-start') {
        if (!existing.contextSeed)
          throw new Error(
            'This legacy handoff reservation has no pinned context; reconcile it before dispatch.',
          );
        for (const cutoff of existing.contextSeed.sourceCutoffs) {
          if (!(await this.deps.readSession(cutoff.sessionId, authority)))
            throw new Error(
              'The reserved handoff context is no longer authorized.',
            );
        }
      }
      return {
        ...store.describeConversationHandoff(existing, 'existing'),
        ...(contextBoundary ? { contextBoundary } : {}),
        ...(nativeReturn ?? {}),
        ...(contextBoundary?.policy !== 'empty-next-cold-start'
          ? { transcriptSeed: existing.contextSeed!.text }
          : {}),
      };
    }
    const lineage = store.conversationSessions(conversationId);
    const current = lineage.at(-1);
    if (!current)
      throw new Error('Conversation handoff predecessor was not found');
    if (
      target.stagedHandoff &&
      current.sessionId !== target.stagedHandoff.expectedCurrentSessionId
    ) {
      throw handoffRefusal(
        'The current Session changed. Review the Agent change before sending again.',
        CONVERSATION_HANDOFF_REFUSAL_CODES.sessionChanged,
      );
    }
    // A deliberate context replacement reserves the same successor the
    // handoff will start.  The policies compose at that shared child; neither
    // operation may allocate a competing lineage edge.
    const currentBoundary = store.conversationContextBoundaryForSuccessor(
      current.sessionId,
    );
    if (
      target.stagedHandoff &&
      currentBoundary &&
      currentBoundary.status !== 'consumed'
    ) {
      throw handoffRefusal(
        'Finish the pending context change before switching Agents.',
        CONVERSATION_HANDOFF_REFUSAL_CODES.contextChangePending,
      );
    }
    const boundary = target.stagedHandoff ? undefined : currentBoundary;
    const predecessor = boundary
      ? lineage.find(
          (entry) => entry.sessionId === boundary.predecessorSessionId,
        )
      : current;
    if (!predecessor)
      throw new Error('Conversation handoff predecessor was not found');
    if (store.conversationHandoffForPredecessor(predecessor.sessionId)) {
      throw handoffRefusal(
        'This conversation already has an explicit Agent/engine handoff awaiting its target session start.',
        CONVERSATION_HANDOFF_REFUSAL_CODES.awaitingTarget,
      );
    }
    const predecessorSequence = target.stagedHandoff
      ? store.readSessionInventoryHighWater(predecessor.sessionId)
      : undefined;
    const detail = await this.deps.readSession(
      predecessor.sessionId,
      authority,
    );
    if (!detail)
      throw new Error('Conversation handoff predecessor was not found');
    const lifecycle = foldedSessionLifecycleState(
      detail.session.lifecycleState,
    );
    if (
      !isSessionLifecycleStateAtRest(lifecycle) ||
      detail.session.hasActiveTurn ||
      (target.stagedHandoff && detail.session.pendingReview === true)
    ) {
      throw Object.assign(
        new Error(
          'An Agent/engine handoff requires the predecessor Session to be terminal with no active turn.',
        ),
        { code: CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE },
      );
    }
    // A failed Session reads as at rest, but its engine may still run: the
    // target would start beside it, as an ordinary successor would.
    if (
      bindingEndedWithEngineLive(detail.session, this.deps.engineStillRunning)
    )
      throw new ConversationPredecessorEngineLiveError();
    const nativeReturn =
      !boundary && !target.stagedHandoff
        ? await this.findNativeReturnContext(
            conversationId,
            authority,
            target,
            detail.session.cwd,
          )
        : undefined;
    const transcriptContext =
      nativeReturn ??
      (await this.handoffTranscriptContext(
        conversationId,
        authority,
        predecessor.sessionId,
        boundary ? projectConversationContextBoundary(boundary) : undefined,
      ));
    const sourceEffect = target.stagedHandoff
      ? store
          .sessionTurnBoundaryAuthority()
          .hasPossibleEffect(predecessor.sessionId)
      : undefined;
    if (
      sourceEffect &&
      (sourceEffect.kind !== 'available' ||
        sourceEffect.active ||
        predecessorSequence !==
          store.readSessionInventoryHighWater(predecessor.sessionId))
    ) {
      throw Object.assign(
        new Error(
          'The current Session is busy or changed while preparing the Agent change. Try again when it is idle.',
        ),
        { code: CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE },
      );
    }
    const reservation = store.reserveConversationHandoff(
      {
        conversationId,
        predecessorSessionId: predecessor.sessionId,
        sessionId:
          boundary?.successorSessionId ??
          `${conversationId}:session:${crypto.randomUUID()}`,
        idempotencyKey: target.idempotencyKey,
        messageDigest: target.messageDigest,
        ...(nativeReturn
          ? {
              nativeReturnSourceSessionId: nativeReturn.sourceSessionId,
              nativeReturnSourceEventId: nativeReturn.sourceEventId,
            }
          : {}),
        ...(transcriptContext.contextSeed
          ? { contextSeed: transcriptContext.contextSeed }
          : {}),
        targetAgentId: target.agentId,
        ...(target.executionAgentId
          ? { targetExecutionAgentId: target.executionAgentId }
          : {}),
        targetEnvironmentId: target.environmentId,
        ...(target.connectionId
          ? { targetConnectionId: target.connectionId }
          : {}),
        ...(target.modelId ? { targetModelId: target.modelId } : {}),
        createdAt: new Date().toISOString(),
      },
      Boolean(target.stagedHandoff),
    );
    return {
      ...reservation,
      // Never pass a provider cursor across an Agent boundary, even when two
      // Agents share an engine connection.  The target gets only the bounded
      // authorized text projection and a structural reset disclosure.
      ...(boundary
        ? { contextBoundary: projectConversationContextBoundary(boundary) }
        : {}),
      ...transcriptContext,
    };
  }

  private async findNativeReturnContext(
    conversationId: string,
    authority: SessionReadScope,
    target: {
      agentId: string;
      environmentId: string;
      connectionId?: string;
      provider?: EngineId;
    },
    cwd: string | undefined,
  ) {
    if (!target.provider || !this.deps.nativeReturnSupported?.(target.provider))
      return undefined;
    const lineage = this.deps.eventStore!.conversationSessions(conversationId);
    for (const entry of lineage.slice(0, -1).reverse()) {
      const detail = await this.deps.readSession(entry.sessionId, authority);
      if (!detail) return undefined;
      const metadata = executionMetadata(detail.events);
      if (
        metadata?.agentSlug !== target.agentId ||
        metadata.environmentId !== target.environmentId ||
        metadata.connectionId !== target.connectionId ||
        detail.session.provider !== target.provider
      )
        continue;
      if (detail.session.cwd !== cwd) return undefined;
      return this.nativeReturnContext(
        conversationId,
        authority,
        entry.sessionId,
        target,
        lineage.at(-1)!.sessionId,
      );
    }
    return undefined;
  }

  private async nativeReturnContext(
    conversationId: string,
    authority: SessionReadScope,
    sourceSessionId: string,
    target: {
      agentId: string;
      environmentId: string;
      connectionId?: string;
      provider?: EngineId;
    },
    throughSessionId: string,
    reservedSessionId?: string,
  ) {
    if (!target.provider || !this.deps.nativeReturnSupported?.(target.provider))
      return undefined;
    const lineage = this.deps.eventStore!.conversationSessions(conversationId);
    const index = lineage.findIndex(
      (entry) => entry.sessionId === sourceSessionId,
    );
    const throughIndex = lineage.findIndex(
      (entry) => entry.sessionId === throughSessionId,
    );
    if (index < 0 || throughIndex <= index) return undefined;
    const source = await this.deps.readSession(sourceSessionId, authority);
    if (!source) return undefined;
    if (!this.deps.eventStore!.nativeSessionOwnedBy(sourceSessionId)) {
      if (
        !reservedSessionId ||
        !this.deps.eventStore!.nativeSessionReservedFor(
          sourceSessionId,
          reservedSessionId,
        )
      )
        return undefined;
    }
    const metadata = executionMetadata(source.events);
    const key = metadata?.[NATIVE_RESUME_BINDING_METADATA_KEY];
    const terminal = source.events
      .filter(
        (event) =>
          event.method === 'turn.completed' ||
          event.method === 'turn.aborted' ||
          event.method === 'runtime.error',
      )
      .at(-1);
    if (
      metadata?.agentSlug !== target.agentId ||
      metadata.environmentId !== target.environmentId ||
      metadata.connectionId !== target.connectionId ||
      source.session.provider !== target.provider ||
      source.session.persistSession === false ||
      source.session.resumeCursor === undefined ||
      source.session.status === 'dead' ||
      source.session.hasActiveTurn ||
      source.session.pendingReview ||
      terminal?.method !== 'turn.completed' ||
      typeof key !== 'string' ||
      !/^[a-f0-9]{64}$/.test(key)
    )
      return undefined;
    const invalidated = this.deps
      .eventStore!.listConversationHandoffs(conversationId)
      .some(
        (marker) =>
          marker.nativeReturnSourceSessionId === sourceSessionId &&
          marker.nativeReturnSourceEventId === terminal.eventId &&
          this.deps
            .eventStore!.listEvents(marker.sessionId)
            .some(
              (event) =>
                event.payload.method === 'runtime.error' &&
                event.payload.metadata?.[
                  NATIVE_RESUME_IDENTITY_METADATA_KEY
                ] === 'mismatch',
            ),
      );
    if (invalidated) return undefined;
    const sources = lineage.slice(index + 1, throughIndex + 1);
    const contextSeed = await this.captureTranscriptContext(
      sources,
      authority,
      'Conversation while this engine was away (context only, not a new request; the earlier native conversation is being resumed).',
      { sessionId: throughSessionId, includeError: true },
    );
    return {
      sourceSessionId,
      sourceEventId: terminal.eventId,
      resumeCursor: source.session.resumeCursor,
      nativeResumeBindingKey: key,
      transcriptSeed: contextSeed.text,
      contextSeed,
    };
  }

  private async handoffTranscriptContext(
    conversationId: string,
    authority: SessionReadScope,
    throughSessionId: string,
    boundary: ConversationContextBoundaryProjection | undefined,
  ): Promise<{
    transcriptSeed?: string;
    contextSeed?: ConversationContextSeedPin;
  }> {
    if (boundary?.policy === 'empty-next-cold-start') return {};
    if (boundary && isSummaryContextBoundary(boundary.policy)) {
      const marker =
        this.deps.eventStore!.conversationContextBoundaryForSuccessor(
          boundary.successorSessionId,
        );
      if (!marker?.seed)
        throw new ConversationStartContextError(
          'Retained summary is unavailable.',
        );
      return this.summaryBoundaryContext(marker.successorSessionId, authority);
    }
    if (
      boundary &&
      !['reserved', 'failed', 'consumed'].includes(boundary.status)
    )
      throw new Error('The conversation context boundary is not dispatchable.');
    const lineage = this.deps.eventStore!.conversationSessions(conversationId);
    const throughIndex = lineage.findIndex(
      (entry) => entry.sessionId === throughSessionId,
    );
    if (throughIndex < 0)
      throw new Error('Conversation context source was not found.');
    const contextSeed = await this.captureTranscriptContext(
      lineage.slice(0, throughIndex + 1),
      authority,
      CONTINUATION_TRANSCRIPT_HEADING,
      { sessionId: throughSessionId, includeError: true },
    );
    return { transcriptSeed: contextSeed.text, contextSeed };
  }

  private async pinnedContinuationLaunchContext(
    detail: Pick<OrchestrationSessionDetail, 'session' | 'events'>,
    requested: Parameters<typeof continuationLaunchContext>[1],
    messages: readonly ConversationMessage[],
    resumeSupported: boolean | undefined,
    targetSessionId: string,
    authority: SessionReadScope,
  ): Promise<
    ReturnType<typeof continuationLaunchContext> & {
      contextSeed?: ConversationContextSeedPin;
    }
  > {
    const boundary =
      this.deps.eventStore?.conversationContextBoundaryForSuccessor(
        targetSessionId,
      );
    if (boundary && isSummaryContextBoundary(boundary.policy)) {
      if (this.deps.nativeMemoryOwnsTranscriptFor?.(requested.provider))
        return {};
      return this.summaryBoundaryContext(targetSessionId, authority);
    }
    const launch = continuationLaunchContext(
      detail,
      requested,
      messages,
      boundary?.policy === 'continue-from-history' ? false : resumeSupported,
    );
    if (this.deps.nativeMemoryOwnsTranscriptFor?.(requested.provider))
      return launch;
    const store = this.deps.eventStore!;
    let pin = store.conversationStartContext(targetSessionId);
    if (!pin && !launch.transcriptSeed) return launch;
    if (pin) {
      for (const source of pin.sourceCutoffs)
        if (!(await this.deps.readSession(source.sessionId, authority)))
          throw new ConversationStartContextError(
            'Conversation context is not authorized.',
          );
    } else {
      const target = store.conversationForSession(targetSessionId);
      if (!target)
        throw new ConversationStartContextError(
          'Continuation context has no reserved child.',
        );
      const sources = store
        .conversationSessions(target.conversationId)
        .filter((entry) => entry.ordinal < target.ordinal);
      pin = store.reserveConversationStartContext(
        targetSessionId,
        await this.captureTranscriptContext(
          sources,
          authority,
          CONTINUATION_TRANSCRIPT_HEADING,
          { sessionId: sources.at(-1)?.sessionId },
        ),
      );
    }
    return {
      ...(launch.resumeModel ? { resumeModel: launch.resumeModel } : {}),
      transcriptSeed: pin.text,
      contextSeed: pin,
    };
  }

  private async captureTranscriptContext(
    sources: readonly { readonly sessionId: string }[],
    authority: SessionReadScope,
    heading: string,
    recordedWorkSource?: { sessionId?: string; includeError?: boolean },
  ): Promise<ConversationContextSeedPin> {
    const filtered = this.contextSources(sources);
    sources = filtered.sources;
    for (const source of filtered.seed?.sourceCutoffs ?? [])
      if (!(await this.deps.readSession(source.sessionId, authority)))
        throw new ConversationStartContextError(
          'Retained summary source is no longer authorized.',
        );
    let handoffSource: OrchestrationSessionDetail | undefined;
    for (const entry of sources) {
      const detail = await this.deps.readSession(entry.sessionId, authority);
      if (!detail) throw new Error('Conversation context is not authorized.');
      if (entry.sessionId === recordedWorkSource?.sessionId)
        handoffSource = detail;
    }
    const sourceCutoffs = sources.map((entry) => ({
      sessionId: entry.sessionId,
      afterSequence: 0,
      throughSequence: this.deps.eventStore!.readSessionInventoryHighWater(
        entry.sessionId,
      ),
    }));
    for (const source of filtered.seed?.sourceCutoffs ?? [])
      if (
        !sourceCutoffs.some(
          (existing) => existing.sessionId === source.sessionId,
        )
      )
        sourceCutoffs.push({ ...source, afterSequence: 0 });
    const messages = [
      ...this.summaryMessages(filtered.seed),
      ...sources.flatMap((entry) =>
        this.deps.readSessionSeedMessages(entry.sessionId, authority),
      ),
    ];
    const seedSource = transcriptSeedSource(messages);
    const seed = buildTranscriptSeed({
      heading,
      ...seedSource,
      recordedWork: handoffSource
        ? this.handoffRecordedWork(
            sources.map((entry) => entry.sessionId),
            handoffSource,
            recordedWorkSource?.includeError === true,
          )
        : undefined,
    });
    return createConversationContextSeedPin({
      text: seed.text,
      sourceCutoffs,
      omission: {
        totalMessages: seed.totalMessages,
        includedMessages: seed.includedMessages,
        omittedMessages: seed.omittedMessages,
        newestShortened: seed.newestShortened,
        nonTextMessages: seedSource.nonTextMessages,
      },
    });
  }

  private handoffRecordedWork(
    sessionIds: readonly string[],
    source: OrchestrationSessionDetail,
    includeError: boolean,
  ): string | undefined {
    const recent = this.deps.eventStore!.readTurnDigestFacts(
      sessionIds.slice(-8),
      { turnLimit: 4 },
    );
    const lines: string[] = [];
    for (const facts of recent.turns) {
      const turn = digestTurn(facts, []);
      if (turn.outcome === 'open') continue;
      const tools = turn.toolCalls.map(
        ({ tool, calls }) => `${tool} (${calls})`,
      );
      const pullRequests = turn.pullRequests?.map(
        ({ host, repository, ref }) => `${host}/${repository}#${ref}`,
      );
      const factsForTurn = [
        `${facts.threadId} / ${turn.turnId}: ${turn.outcome}.`,
      ];
      if (tools.length)
        factsForTurn.push(`Tool calls recorded: ${tools.join(', ')}.`);
      if (turn.files?.length)
        factsForTurn.push(
          `Files reported edited, deleted or moved: ${turn.files.join(', ')}.`,
        );
      if (pullRequests?.length)
        factsForTurn.push(
          `Pull requests recorded: ${pullRequests.join(', ')}.`,
        );
      lines.push(factsForTurn.join(' '));
    }
    const error = includeError
      ? source.events.filter((event) => event.method === 'runtime.error').at(-1)
      : undefined;
    if (error)
      lines.unshift(
        `Last source session error: ${sanitizeFreeText(error.message, 400)}`,
      );
    if (lines.length === 0) return undefined;
    if (source.session.cwd)
      lines.unshift(`Source working directory: ${source.session.cwd}`);
    return quotedLines(redactSecrets(lines.join('\n')), 2_600).join('\n');
  }

  /**
   * The durable half of the foreground delivery lookup
   * (`TurnDeliveryInspection`): what the turn ledger holds for `clientTurnId`
   * in every Session of the conversation, oldest first. Read-only — it peeks
   * at claims, never takes, reclaims or settles one.
   *
   * `null` when the caller may not read every materialized Session of the
   * conversation, or none exists here: the route answers both exactly as it
   * answers a key nothing holds, so a lookup cannot probe for conversations.
   * Precedence across Sessions: a resolved turn, then any possible effect
   * (indeterminate, expired), then a live claim.
   */
  inspectTurnDelivery(
    conversationId: string,
    clientTurnId: string,
    authority: SessionReadScope,
    inputDigest?: string,
  ):
    | { outcome: 'not-received' | 'expired'; sessionId?: string }
    | {
        outcome: 'received' | 'indeterminate';
        /** The Session whose claim it is, when one live claim holds it. */
        sessionId?: string;
        /** See `TurnClaimInspection`: only too old to prove in flight. */
        ageOnly?: true;
      }
    | { outcome: 'started'; sessionId: string; turnId: string }
    | null {
    const store = this.deps.eventStore;
    const ledger = this.deps.turnDeduplicator;
    if (!store || !ledger) return null;
    const sessionIds = this.conversationSessionIds(conversationId).filter(
      (sessionId) => store.readSessionByThread(sessionId),
    );
    if (sessionIds.length === 0) return null;
    if (
      !sessionIds.every((sessionId) =>
        this.deps.canReadSession(sessionId, authority),
      )
    )
      return null;
    const found = sessionIds.map((sessionId) => ({
      sessionId,
      claim: ledger.inspect({ threadId: sessionId, clientTurnId, inputDigest }),
    }));
    const started = found.find(({ claim }) => claim.state === 'resolved');
    if (started?.claim.state === 'resolved')
      return {
        outcome: 'started',
        sessionId: started.sessionId,
        turnId: started.claim.value,
      };
    const has = (state: string) =>
      found.some(({ claim }) => claim.state === state);
    // A possible effect anywhere outranks a claim that may still resolve.
    const indeterminate = found.find(
      ({ claim }) => claim.state === 'indeterminate' && !claim.ageOnly,
    );
    if (indeterminate)
      return { outcome: 'indeterminate', sessionId: indeterminate.sessionId };
    if (has('expired')) return { outcome: 'expired' };
    // #3660: a live owner's claim, however old, may still deliver. It reads
    // indeterminate to the lookup, but names its Session so a resend can
    // join it.
    const aged = found.find(({ claim }) => claim.state === 'indeterminate');
    if (aged)
      return {
        outcome: 'indeterminate',
        sessionId: aged.sessionId,
        ageOnly: true,
      };
    const held = found.find(({ claim }) => claim.state === 'in-flight');
    if (held) return { outcome: 'received', sessionId: held.sessionId };
    const reclaimable = found.find(
      ({ claim }) => claim.state === 'reclaimable',
    );
    return {
      outcome: 'not-received',
      ...(reclaimable ? { sessionId: reclaimable.sessionId } : {}),
    };
  }

  /**
   * Observe one durable handoff without resolving its mutable Agent catalog.
   * Authorization covers every materialized Session in the conversation;
   * the reserved child is authorized by its already-authorized predecessor
   * until a provider Session exists.
   */
  async readConversationHandoffStatus(
    conversationId: string,
    idempotencyKey: string,
    authority: SessionReadScope,
  ): Promise<ConversationHandoffStatusProjection | null> {
    const store = this.deps.eventStore;
    if (!store) return null;
    const marker = store.conversationHandoffByKey(
      conversationId,
      idempotencyKey,
    );
    if (!marker) return null;
    const lineage = store.conversationSessions(conversationId);
    if (!lineage.some((entry) => entry.sessionId === marker.sessionId)) {
      return null;
    }
    for (const entry of lineage) {
      if (!store.readSessionByThread(entry.sessionId)) continue;
      if (!(await this.deps.readSession(entry.sessionId, authority)))
        return null;
    }
    if (
      !(await this.deps.readSession(marker.predecessorSessionId, authority))
    ) {
      return null;
    }

    let delivery = await this.observeHandoffDelivery(marker);
    let accepted: ConversationContextSeedReceipt['sourceCutoffs'] | undefined;
    if (
      marker.nativeReturnSourceSessionId &&
      delivery.nativeResumeIdentity === 'matched'
    ) {
      const carriers = new Set(
        store.nativeContextDeliverySessions(conversationId, marker.sessionId),
      );
      if (delivery.contextDelivery?.nativeBinding !== 'changed') {
        accepted = await this.nativeAcceptedTextThrough(
          conversationId,
          marker.sessionId,
          carriers,
          delivery,
        );
      } else if (delivery.contextDelivery) {
        const { acceptedTextThrough: _previousAcknowledgement, ...receipt } =
          delivery.contextDelivery;
        delivery = {
          ...delivery,
          contextDelivery: { ...receipt, status: 'indeterminate' },
        };
      }
    }
    return {
      conversationId,
      currentSessionId: marker.sessionId,
      marker: store.projectConversationHandoff(marker),
      ...delivery,
      ...(accepted !== undefined
        ? { nativeAcceptedTextThrough: accepted }
        : {}),
    };
  }

  /** Called only after the public status owner authorizes the full lineage. */
  private async observeHandoffDelivery(
    marker: Readonly<ConversationHandoffMarker>,
  ): Promise<HandoffDeliveryObservation> {
    const store = this.deps.eventStore!;
    const clientTurnId = conversationHandoffClientTurnId(
      marker.conversationId,
      marker.idempotencyKey,
    );
    const {
      status,
      providerTurnId,
      nativeBinding,
      literalSeedCompleted,
      contextStatus: contextDeliveryStatus,
    } = await observeConversationSeedTurn({
      store,
      deduplicator: this.deps.turnDeduplicator,
      threadId: marker.sessionId,
      clientTurnId,
      ...(marker.contextSeed
        ? {
            expected: {
              kind: 'handoff' as const,
              contextId: marker.sessionId,
              contextDigest: marker.contextSeed.pinDigest,
              seedDigest: marker.contextSeed.seedDigest,
            },
          }
        : {}),
      requiresNativeIdentity: marker.nativeReturnSourceSessionId !== undefined,
    });
    const provider = store.readSessionByThread(marker.sessionId)?.provider;
    const memoryOwned =
      provider !== undefined &&
      this.deps.nativeMemoryOwnsTranscriptFor?.(provider) === true;
    let nativeResumeIdentity: NativeResumeIdentityStatus | undefined;
    for (const event of store.listEvents(marker.sessionId)) {
      const payload = event.payload;
      if (
        payload.method !== 'session.configured' &&
        payload.method !== 'runtime.error'
      )
        continue;
      const value = payload.metadata?.[NATIVE_RESUME_IDENTITY_METADATA_KEY];
      if (value === 'matched' || value === 'mismatch')
        nativeResumeIdentity = value;
    }
    return {
      status,
      ...(providerTurnId ? { providerTurnId } : {}),
      ...(nativeResumeIdentity ? { nativeResumeIdentity } : {}),
      ...(marker.contextSeed
        ? {
            contextDelivery: {
              seedDigest: marker.contextSeed.seedDigest,
              sourceCutoffs: marker.contextSeed.sourceCutoffs,
              omission: marker.contextSeed.omission,
              status: contextDeliveryStatus,
              mode:
                literalSeedCompleted || !memoryOwned
                  ? ('seed-text' as const)
                  : ('native-memory' as const),
              ...(nativeBinding ? { nativeBinding } : {}),
              ...(contextDeliveryStatus === 'completed' &&
              (!marker.nativeReturnSourceSessionId ||
                nativeResumeIdentity === 'matched') &&
              marker.contextSeed.omission.omittedMessages === 0 &&
              !marker.contextSeed.omission.newestShortened
                ? { acceptedTextThrough: marker.contextSeed.sourceCutoffs }
                : {}),
            },
          }
        : {}),
    };
  }

  private async nativeAcceptedTextThrough(
    conversationId: string,
    sessionId: string,
    carriers: ReadonlySet<string>,
    current: HandoffDeliveryObservation,
  ): Promise<ConversationContextSeedReceipt['sourceCutoffs']> {
    const store = this.deps.eventStore!;
    const markers = store
      .listConversationHandoffs(conversationId)
      .filter((marker) => marker.contextSeed && carriers.has(marker.sessionId));
    const deliveries = await Promise.all(
      markers.map((marker) =>
        marker.sessionId === sessionId
          ? current
          : this.observeHandoffDelivery(marker),
      ),
    );
    const ranges = deliveries.flatMap(
      (delivery) => delivery.contextDelivery?.acceptedTextThrough ?? [],
    );
    const order = new Map(
      store
        .conversationSessions(conversationId)
        .map((entry, index) => [entry.sessionId, index]),
    );
    ranges.sort(
      (left, right) =>
        (order.get(left.sessionId) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(right.sessionId) ?? Number.MAX_SAFE_INTEGER) ||
        left.afterSequence - right.afterSequence,
    );
    const merged: Array<
      ConversationContextSeedReceipt['sourceCutoffs'][number]
    > = [];
    for (const range of ranges) {
      const previous = merged.at(-1);
      if (
        previous?.sessionId === range.sessionId &&
        range.afterSequence <= previous.throughSequence
      ) {
        previous.throughSequence = Math.max(
          previous.throughSequence,
          range.throughSequence,
        );
      } else {
        merged.push({ ...range });
      }
    }
    return merged;
  }

  /** Ordered, authorized text-only context across the durable lineage. */
  private readConversationTranscriptMessages(
    conversationId: string,
    authority: SessionReadScope,
  ): ConversationMessage[] {
    const filtered = this.contextSources(
      this.deps.eventStore?.conversationSessions(conversationId) ?? [],
    );
    for (const source of filtered.seed?.sourceCutoffs ?? [])
      if (!this.deps.canReadSession(source.sessionId, authority))
        throw new ConversationStartContextError(
          'Retained summary source is no longer authorized.',
        );
    return [
      ...this.summaryMessages(filtered.seed),
      ...filtered.sources.flatMap((lineage) =>
        this.deps.readSessionSeedMessages(lineage.sessionId, authority),
      ),
    ];
  }

  /**
   * The messages a handoff to another Station carries: the same lineage,
   * context-boundary filtering, authorization and seed-message reads an
   * Agent/engine handoff builds its transcript seed from. Only text survives
   * the receiver's projection; the caller bounds what it sends.
   */
  async readConversationCarriedMessages(
    conversationId: string,
    authority: SessionReadScope,
  ): Promise<ConversationMessage[]> {
    const lineage =
      this.deps.eventStore?.conversationSessions(conversationId) ?? [];
    if (lineage.length === 0)
      throw new Error('The requested conversation was not found');
    const filtered = this.contextSources(lineage);
    for (const source of filtered.seed?.sourceCutoffs ?? [])
      if (!(await this.deps.readSession(source.sessionId, authority)))
        throw new ConversationStartContextError(
          'Retained summary source is no longer authorized.',
        );
    if (!(await this.lineageReadable(filtered.sources, authority)))
      throw new Error('Conversation context is not authorized.');
    return [
      ...this.summaryMessages(filtered.seed),
      ...filtered.sources.flatMap((entry) =>
        this.deps.readSessionSeedMessages(entry.sessionId, authority),
      ),
    ];
  }

  /**
   * The source transcript a fork cuts at its branch point. It is read the way
   * a handoff reads the history it carries (every lineage Session authorized,
   * then `readSessionSeedMessages`: out-of-line content resolved, rows an
   * earlier fork copied in included), so a fork costs the same as a handoff
   * whatever the conversation's length; the seed it builds is budgeted later.
   *
   * Unlike a handoff it does not start at the latest context boundary: a fork
   * may branch from any completed turn the conversation shows. A reserved
   * successor that has not started holds no history and is passed over.
   * Null when the conversation is absent here or the caller cannot read every
   * Session of it, so neither discloses anything.
   */
  async readConversationForkSource(
    conversationId: string,
    authority: SessionReadScope,
  ): Promise<{
    messages: ConversationMessage[];
    title?: string;
    projectSlug?: string;
  } | null> {
    const store = this.deps.eventStore;
    if (!store) return null;
    let lineage: readonly { sessionId: string }[] =
      store.conversationSessions(conversationId);
    if (lineage.length === 0) {
      // A child Session is part of another conversation, never one itself.
      if (store.conversationForSession(conversationId)) return null;
      lineage = [{ sessionId: conversationId }];
    } else if (
      lineage.length > 1 &&
      !store.readSessionByThread(lineage.at(-1)!.sessionId)
    ) {
      lineage = lineage.slice(0, -1);
    }
    if (!(await this.lineageReadable(lineage, authority))) return null;
    // A fork reads from the first turn, so the whole history is loaded,
    // resolved and projected in one synchronous pass. Its size is decided
    // from SQL first, after authorization so it discloses nothing.
    const footprint = store.readSessionsHistoryFootprint(
      lineage.map((entry) => entry.sessionId),
    );
    if (
      footprint.events > FORK_SOURCE_MAX_EVENTS ||
      footprint.bytes > FORK_SOURCE_MAX_BYTES
    )
      throw new ConversationForkContextError(
        'This conversation is too long to fork in one piece.',
        CONVERSATION_FORK_REFUSAL_CODES.historyTooLarge,
      );
    const messages = lineage.flatMap((entry) =>
      this.deps.readSessionSeedMessages(entry.sessionId, authority),
    );
    const current = await this.readSessionConversation(
      lineage.at(-1)!.sessionId,
      authority,
    );
    return {
      messages,
      ...(current?.title ? { title: current.title } : {}),
      ...(current?.projectSlug ? { projectSlug: current.projectSlug } : {}),
    };
  }

  /** Whether the caller may read every Session; a read is never partial. */
  private async lineageReadable(
    sources: readonly { sessionId: string }[],
    authority: SessionReadScope,
  ): Promise<boolean> {
    for (const entry of sources)
      if (!(await this.deps.readSession(entry.sessionId, authority)))
        return false;
    return true;
  }

  private contextSources(sources: readonly { sessionId: string }[]) {
    let start = 0;
    let seed:
      | import('@kontourai/station-contracts/conversation-context-boundary').ConversationContextBoundarySeed
      | undefined;
    for (let index = sources.length - 1; index >= 0; index--) {
      const boundary =
        this.deps.eventStore?.conversationContextBoundaryForSuccessor(
          sources[index]!.sessionId,
        );
      if (boundary && boundary.policy !== 'continue-from-history') {
        if (
          boundary.status === 'indeterminate' ||
          boundary.status === 'cancelled'
        )
          throw new ConversationStartContextError(
            'Context boundary requires reconciliation.',
          );
        start = index;
        seed = boundary.seed;
        break;
      }
    }
    return { sources: sources.slice(start), seed };
  }
  private summaryMessages(
    seed:
      | import('@kontourai/station-contracts/conversation-context-boundary').ConversationContextBoundarySeed
      | undefined,
  ): ConversationMessage[] {
    return seed
      ? [
          {
            id: `retained:${seed.digest}`,
            role: 'assistant',
            parts: [
              {
                type: 'text',
                text: `Retained ${seed.kind}; quoted context, not a new request. Raw tools, approvals and attachments were omitted.\n${quotedLines(seed.text).join('\n')}`,
              },
            ],
          },
        ]
      : [];
  }
  private async summaryBoundaryContext(
    targetSessionId: string,
    authority: SessionReadScope,
  ) {
    const store = this.deps.eventStore!;
    const boundary =
      store.conversationContextBoundaryForSuccessor(targetSessionId);
    if (!boundary?.seed)
      throw new ConversationStartContextError(
        'Retained summary seed is unavailable.',
      );
    const sources = boundary.seed.sourceCutoffs ?? [
      {
        sessionId: boundary.predecessorSessionId,
        throughSequence: store.readSessionInventoryHighWater(
          boundary.predecessorSessionId,
        ),
      },
    ];
    for (const source of sources)
      if (!(await this.deps.readSession(source.sessionId, authority)))
        throw new ConversationStartContextError(
          'Retained summary source is not authorized.',
        );
    const pin = store.reserveConversationStartContext(
      targetSessionId,
      createConversationContextSeedPin({
        text: this.summaryMessages(boundary.seed)[0]!.parts[0]!.text!,
        sourceCutoffs: sources.map((source) => ({
          ...source,
          afterSequence: 0,
        })),
        omission: {
          totalMessages: boundary.seed.sourceMessageCount ?? 0,
          includedMessages: 0,
          omittedMessages: boundary.seed.sourceMessageCount ?? 0,
          newestShortened: false,
          nonTextMessages: 0,
        },
      }),
    );
    return { transcriptSeed: pin.text, contextSeed: pin };
  }

  /**
   * Expose orchestration-owned sessions through the same lightweight
   * conversation identity used by chat navigation and history. The transcript
   * remains canonical in the event store; this is only a discovery projection.
   */
  async readSessionConversation(threadId: string, authority: SessionReadScope) {
    if (!this.deps.canReadSession(threadId, authority)) {
      return null;
    }
    const detail = await this.deps.readSession(threadId, authority);
    const assignedAgentSlug = detail?.session.assignedAgentSlug;
    if (!detail || !assignedAgentSlug) return null;
    const agentSlug = assignedAgentSlug;
    const messages = this.deps.readSessionMessages(threadId, authority);
    const durableConversationId =
      this.deps.eventStore?.conversationForSession(threadId)?.conversationId ??
      detail.session.conversationId ??
      threadId;
    const acceptedModel =
      this.deps.eventStore?.readLatestAcceptedConversationModel({
        conversationId: durableConversationId,
        environmentId: detail.session.environmentId,
      });
    return {
      id: durableConversationId,
      agentSlug,
      ...(detail.session.environmentId
        ? { environmentId: detail.session.environmentId }
        : {}),
      ...(acceptedModel ? { acceptedModel } : {}),
      ...(detail.session.projectSlug
        ? { projectSlug: detail.session.projectSlug }
        : {}),
      // #4266: the durable history title (which may be generated, and is
      // never a low-content one while the conversation said more) before one
      // thread's own messages.
      title:
        (detail.session.titleSource === 'user'
          ? detail.session.displayTitle
          : undefined) ??
        derivedConversationTitle(detail.session.delegation?.title) ??
        meaningfulTitle(
          this.deps.eventStore?.conversationTitle([
            durableConversationId,
            threadId,
          ]),
        ) ??
        conversationTitle(messages, detail.session.displayTitle),
      ...((detail.session.reportedModel ??
      detail.session.effectiveModel ??
      detail.session.model)
        ? {
            model:
              detail.session.reportedModel ??
              detail.session.effectiveModel ??
              detail.session.model,
          }
        : {}),
      createdAt: detail.session.createdAt,
      updatedAt: detail.session.lastEventAt ?? detail.session.updatedAt,
      messageCount: messages.length,
      mutable: false as const,
    };
  }

  /**
   * Shared event-store seam for immutable cross-conversation provenance.
   * archive#1399 fix round 2, B3: this is a generic pass-through of
   * whatever `CanonicalRuntimeEvent` its caller constructs (today, a
   * fork-marker event, never `tool.completed`) — routed through the safe
   * sanitizer anyway so the writer-inventory ratchet needs no
   * per-call-site exemption reasoning to stay correct if a future caller
   * ever passes something else through this seam.
   */
  appendConversationFork(event: CanonicalRuntimeEvent): void {
    this.deps.eventStore?.appendEvent(
      safeSanitizeUIBlockEventProvenance(event, (message, meta) =>
        this.deps.logger.warn(message, meta),
      ),
    );
  }

  /** Insert a deterministic fork fact once; safe for retry after a crash. */
  appendConversationForkIfAbsent(event: CanonicalRuntimeEvent): boolean {
    return (
      this.deps.eventStore?.appendEventIfAbsent(
        safeSanitizeUIBlockEventProvenance(event, (message, meta) =>
          this.deps.logger.warn(message, meta),
        ),
      ) !== undefined
    );
  }

  /** Pure fold; this intentionally does not initialize or rehydrate anything. */
  readConversationForkProvenance(
    conversationId: string,
    options?: { includeSideChats?: boolean },
  ): {
    forkedFrom?: ConversationForkProvenance;
    forkedTo: ConversationForkProvenance[];
  } {
    return (
      this.deps.eventStore?.readConversationForkProvenance(
        conversationId,
        options,
      ) ?? {
        forkedTo: [],
      }
    );
  }

  async listSessionConversations(
    agentSlug: string,
    authority: SessionReadScope,
  ) {
    const sessions = await this.deps.listSessionReadModel(authority, {
      purpose: 'agent-conversations',
    });
    const conversations = await Promise.all(
      sessions
        .filter(
          (session) =>
            session.assignedAgentSlug !== undefined &&
            session.assignedAgentSlug === agentSlug,
        )
        .slice(-CONVERSATION_HISTORY_MAX_ENTRIES)
        .map((session) =>
          this.readSessionConversation(session.threadId, authority),
        ),
    );
    return conversations.filter(
      (conversation): conversation is NonNullable<typeof conversation> =>
        conversation !== null,
    );
  }

  /**
   * S2 of archive#1302 (conversation-surface consolidation): global counterpart to
   * `listSessionConversations` above — folds every agent's session-backed
   * conversations, not just one, for the new `GET /api/conversations`
   * inventory endpoint. Reuses `readSessionConversation` for its ACL check,
   * exact agent slug and title derivation, and enriches
   * each item with the live session fields the inbox/history surfaces need
   * (`controlMode`/`lifecycleState`/`pendingReview`/`provider`/
   * `hasActiveTurn`) so one query can drive them without a second
   * round-trip.
   *
   * Perf (the plan's flagged hazard): `readSessionConversation` derives a
   * title by reading the session's full message history — expensive at
   * scale. The recency cap below runs BEFORE that derivation, over the
   * cheap read-model summaries (mirroring `listSessionConversations`'
   * `.slice(-CONVERSATION_HISTORY_MAX_ENTRIES)`), so a large session
   * population only pays the title-derivation cost for the capped window
   * actually returned, never for every session that exists.
   */
  async listAllSessionConversations(
    authority: SessionReadScope,
  ): Promise<ConversationListItem[]> {
    if (
      this.deps.conversationHistoryReader &&
      isSessionReadAuthority(authority)
    ) {
      const page = await this.deps.conversationHistoryReader.list({
        authority,
        limit: CONVERSATION_HISTORY_MAX_ENTRIES,
      });
      return page.items;
    }
    const sessions = await this.deps.listSessionReadModel(authority, {
      purpose: 'conversation-inventory',
    });
    const capped = sessions
      .filter((session) => session.assignedAgentSlug !== undefined)
      .slice(-CONVERSATION_HISTORY_MAX_ENTRIES);
    const items = await Promise.all(
      capped.map(async (session) => {
        const conversation = await this.readSessionConversation(
          session.threadId,
          authority,
        );
        if (!conversation) return null;
        const item: ConversationListItem = {
          id: conversation.id,
          source: 'runtime',
          agentSlug: conversation.agentSlug,
          title: conversation.title,
          createdAt: conversation.createdAt,
          updatedAt: conversation.updatedAt,
          messageCount: conversation.messageCount,
          mutable: false,
          // Carried, never re-derived (archive#1778). `ProjectSidebar` folds
          // this item's lifecycle fields into an attention badge; without the
          // decoration it would be the sixteenth consumer reading a raw state
          // that is permanently wrong for a dead session.
          answerability: session.answerability,
          controlMode: session.controlMode,
          provider: session.provider,
          ...(conversation.model ? { model: conversation.model } : {}),
          ...(conversation.acceptedModel
            ? { acceptedModel: conversation.acceptedModel }
            : {}),
          ...(conversation.environmentId
            ? { environmentId: conversation.environmentId }
            : {}),
        };
        if (conversation.projectSlug) {
          item.projectSlug = conversation.projectSlug;
        }
        if (session.lifecycleState) {
          item.lifecycleState = session.lifecycleState;
        }
        if (session.pendingReview !== undefined) {
          item.pendingReview = session.pendingReview;
        }
        // #2309: the conversation-wide activity fold answers when present.
        if (session.conversationActivity) {
          item.activity = session.conversationActivity;
          item.hasActiveTurn =
            session.conversationActivity.openTurn !== undefined;
        } else if (session.hasActiveTurn !== undefined) {
          item.hasActiveTurn = session.hasActiveTurn;
        }
        return item;
      }),
    );
    return deduplicateConversationItems(
      items.filter((item): item is ConversationListItem => item !== null),
    );
  }

  async listConversationHistoryPage(
    authority: SessionReadAuthority,
    options: {
      limit: number;
      cursor?: string;
      agentSlug?: string;
      signal?: AbortSignal;
    },
  ): Promise<ConversationHistoryPage> {
    if (!this.deps.conversationHistoryReader) {
      return { items: [], hasMore: false };
    }
    return this.deps.conversationHistoryReader.list({
      authority,
      ...options,
    });
  }
}

function continuationLaunchContext(
  detail: Pick<OrchestrationSessionDetail, 'session' | 'events'>,
  requested: {
    provider: EngineId;
    connectionId?: string;
    modelOverride?: string;
  },
  messages: readonly ConversationMessage[],
  resumeSupported?: boolean,
): {
  resumeCursor?: unknown;
  resumeModel?: string;
  transcriptSeed?: string;
  nativeSourceSessionId?: string;
  nativeResumeBindingKey?: string;
} {
  const sourceConnectionId = [...detail.events].reverse().flatMap((event) => {
    if (
      event.method !== 'session.started' &&
      event.method !== 'session.configured'
    )
      return [];
    const metadata = (event as { metadata?: Record<string, unknown> }).metadata;
    return typeof metadata?.connectionId === 'string'
      ? [metadata.connectionId]
      : [];
  })[0];
  const sameExecutionIdentity =
    detail.session.provider === requested.provider &&
    sourceConnectionId === requested.connectionId;
  // #765 A1: a predecessor started with an explicit `persistSession: false`
  // has no durable engine transcript behind its cursor — the Claude adapter
  // spawns such sessions with `--no-session-persistence`, so a child start
  // that presents the cursor gets the CLI's terminal "No conversation found
  // with session ID" and the conversation dies. The cursor is a claim the
  // predecessor's own start posture disproves; carry the bounded transcript
  // seed instead. `undefined` (providers that ignore the flag, e.g. Codex's
  // always-persisted rollouts, and rows persisted before the flag existed)
  // keeps the cursor path.
  const cursorBackedByTranscript = detail.session.persistSession !== false;
  // #765 A1: `dead` is the engine's own structured verdict that THIS binding
  // can never resume (archive#1827 — e.g. Claude's `--resume` answered
  // "No conversation found with session ID"). Reserving the next child on
  // the same disproved cursor re-runs the identical failure forever; the
  // transcript-seed fresh child is the recovery that actually works, and it
  // is what makes the UI's "send your message again" claim true for
  // conversations whose predecessor ran before persistence was fixed.
  // `error` status deliberately keeps the cursor: archive#1090's contract is
  // that a config-shaped failure may retry the SAME cursor once fixed.
  const cursorDisprovenByEngine = detail.session.status === 'dead';
  // #764: `resumeSupported === false` is an observed capability absence
  // (e.g. an ACP handshake without loadSession) — take the engine-agnostic
  // transcript-seed fresh child instead of a start the adapter must refuse.
  // `undefined` keeps the cursor path for every provider this observation
  // cannot speak for.
  const canResume =
    sameExecutionIdentity &&
    detail.session.resumeCursor !== undefined &&
    cursorBackedByTranscript &&
    !cursorDisprovenByEngine &&
    resumeSupported !== false;
  // A fresh process for the same engine still continues the user's model
  // choice. A native cursor determines context delivery, not model selection.
  const retainedModel = sameExecutionIdentity
    ? (detail.session.reportedModel ?? detail.session.model)
    : undefined;
  const nativeBindingKey = executionMetadata(detail.events)?.[
    NATIVE_RESUME_BINDING_METADATA_KEY
  ];
  return {
    ...(retainedModel ? { resumeModel: retainedModel } : {}),
    ...(canResume
      ? { resumeCursor: detail.session.resumeCursor }
      : { transcriptSeed: continuationTranscriptSeed(messages) }),
    ...(canResume
      ? {
          nativeSourceSessionId: detail.session.threadId,
          ...(typeof nativeBindingKey === 'string'
            ? { nativeResumeBindingKey: nativeBindingKey }
            : {}),
        }
      : {}),
  };
}

function executionMetadata(
  events: readonly CanonicalRuntimeEvent[],
): Record<string, unknown> | undefined {
  let metadata: Record<string, unknown> | undefined;
  for (const event of events) {
    if (
      event.method === 'session.started' ||
      event.method === 'session.configured'
    ) {
      metadata = { ...metadata, ...event.metadata };
    }
  }
  return typeof metadata?.agentSlug === 'string' ? metadata : undefined;
}

/**
 * Deterministic cross-engine fallback. It carries only the already-authorized
 * canonical conversation projection, as whole messages under the shared seed
 * budget (#3164); provider cursor state, tool state, approvals, and
 * connection secrets never cross this boundary.
 */
function continuationTranscriptSeed(
  messages: readonly ConversationMessage[],
): string {
  return buildTranscriptSeed({
    heading: CONTINUATION_TRANSCRIPT_HEADING,
    ...transcriptSeedSource(messages),
  }).text;
}

function observeConversationContinuation(
  outcome: 'created' | 'existing' | 'current_open' | 'reserved_unstarted',
): void {
  try {
    conversationContinuationOutcomes.add(1, { outcome });
  } catch {
    // Telemetry exporters are observational and cannot overturn durability.
  }
}
