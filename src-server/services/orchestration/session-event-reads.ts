import type { ChildWorkSessionView } from '@kontourai/station-contracts/child-work';
import type { ConversationContextBoundaryTranscriptMarker } from '@kontourai/station-contracts/conversation-context-boundary';
import type {
  ConversationTurnActivity,
  EngineStartWaitObservation,
  OrchestrationConversationEventWindow,
  OrchestrationSessionDetail,
  OrchestrationSessionEventPage,
  OrchestrationSessionEventWindow,
  OrchestrationSessionSummary,
  OwnedSessionActivity,
} from '@kontourai/station-contracts/orchestration';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { requestIdsSettledByTurnAbort } from '@kontourai/station-shared/request-settlement';
import type { ProviderSession } from '../../providers/adapter-shape.js';
import { errorMessage } from '../../utils/error-message.js';
import {
  type ApprovalContentBinding,
  approvalContentBinding,
} from './event-content-spill.js';
import type { EventStore, PersistedRuntimeEvent } from './event-store.js';
import {
  type RequestReplayOutcome,
  replayRequestOutcome,
  type SessionAnswerabilityObservation,
  TURN_ABORT_SETTLED_REQUEST_STATUS,
} from './open-requests.js';
// Type-only import back into the service module: erased at runtime, so no
// import cycle exists.
import type { SessionReadScope } from './orchestration-service.js';
import {
  buildOrchestrationSessionSummary,
  type ConversationDraftFacts,
  conversationNameOption,
  eventSequencesOf,
} from './orchestration-session-state.js';
import type { TurnProgressTracker } from './turn-progress-tracker.js';

/** Provider resume state is server-only and can be arbitrarily large. */
function eventWindowSessionSummary(
  summary: OrchestrationSessionSummary,
): OrchestrationSessionSummary {
  const { resumeCursor: _resumeCursor, ...publicSummary } = summary;
  return publicSummary;
}

/** #2310: the lineage half of the Draft fold; absent without a store. */
function conversationDraftFactsOption(
  eventStore: EventStore | undefined,
  threadId: string,
): { conversationDraftFacts?: ConversationDraftFacts } {
  return eventStore
    ? { conversationDraftFacts: eventStore.conversationDraftFacts(threadId) }
    : {};
}

interface SessionEventReadsDeps {
  readDurabilityProfile?: Parameters<
    typeof buildOrchestrationSessionSummary
  >[0]['readDurabilityProfile'];
  eventStore?: EventStore;
  logger: { warn(message: string, meta?: Record<string, unknown>): void };

  /**
   * PRESERVES A SIDE EFFECT, not just a read: the service's own
   * `listSessions` fans out to every adapter and `trackSession`s each
   * result into the session maps. `readSessionEventPage` discards the
   * return value, which is exactly why the call looks deletable — it is
   * not (seam map C9 trap).
   */
  listSessions: (authority: SessionReadScope) => Promise<ProviderSession[]>;
  hydratePersistedTenantContexts: (
    sessions: readonly ProviderSession[],
  ) => void;
  loadedSessionForThread: (threadId: string) => ProviderSession | undefined;
  canReadSession: (threadId: string, authority: SessionReadScope) => boolean;
  canUserReadSession: (
    threadId: string,
    authority: SessionReadScope,
  ) => boolean;
  /**
   * The owner recorded for a Session (its row or its own start record),
   * undefined when none was ever recorded.
   */
  recordedSessionOwnerId?: (threadId: string) => string | undefined;
  readTurnProgress: TurnProgressTracker['read'];
  /** #4568: a person's engine start queued behind another, by thread. */
  readEngineStartWait?: (
    threadId: string,
  ) => EngineStartWaitObservation | undefined;
  /** #2456: the child-work projection's process-local read for a thread. */
  readChildWork?: (
    threadId: string,
    provider: string | undefined,
  ) => ChildWorkSessionView | undefined;
  readOwnedWork?: (threadId: string) => OwnedSessionActivity | undefined;
  /** #2309: the conversation activity projection's read for a thread. */
  readConversationActivity?: (
    threadId: string,
  ) => ConversationTurnActivity | undefined;
  observeAnswerability: (
    threadId: string,
    provider: string | undefined,
    observedAt: string,
  ) => SessionAnswerabilityObservation;
  readSession: (
    threadId: string,
    authority: SessionReadScope,
  ) => Promise<OrchestrationSessionDetail | null>;
}

/**
 * Event paging & stream replay (epic archive#4024, archive#4155): the C9 cluster
 * from the seam map — owns no fields; reads the session read model, turn
 * progress, and tenant hydration only through deps closures over the live
 * service members. The service keeps flat same-named forwarders with the
 * per-method `initialize()` latch (T9).
 */
export class SessionEventReads {
  constructor(private readonly deps: SessionEventReadsDeps) {}

  private conversationActivityOption(threadId: string): {
    conversationActivity?: ConversationTurnActivity;
  } {
    const conversationActivity = this.deps.readConversationActivity?.(threadId);
    return conversationActivity ? { conversationActivity } : {};
  }

  /**
   * archive#1284 (HIGH 2): what the PERSISTED log says about one request —
   * the read side of converge-on-read. Replayed from the thread's event
   * store rows through the one shared derivation (`open-requests.ts`), never
   * from a stored status flag and never from having witnessed a live
   * emission, so a consumer can reconcile itself at any moment regardless of
   * what it was or was not subscribed to when the resolution happened. This
   * is `status-function.md`'s posture applied to a second consumer: "there
   * is no stored status field that overrides computation."
   *
   * Synchronous by construction (the event store is synchronous SQLite): the
   * approval inbox calls it during wiring, on a path that must not introduce
   * an await between subscribing and sweeping.
   *
   * Returns `{ state: 'undetermined' }` when there is no event store to
   * read — the honest answer when nothing computed one, and distinct from
   * `unrecorded` ("the log is readable and does not know this request").
   * A consumer holding an irreversible action must treat them differently.
   *
   * TOTAL OVER ITS OWN RETURN TYPE (round-3 review, MEDIUM 1). A failing
   * read — `SQLITE_BUSY`, a corrupt page, a database locked by another
   * process — is `undetermined` by that member's own definition ("no
   * persisted log was readable"), so it is returned rather than thrown. This
   * is reached through a public method on `OrchestrationService` (a flat
   * forwarder) and is part of the approval inbox's `Pick<>` contract: a consumer that reads the four documented
   * states and gets an exception instead is exactly the surprise this
   * function exists to remove. The inbox's sweep also wraps this call, and
   * that stays — belt and braces on a path whose failure mode is a stranded
   * approval card.
   */
  readRequestOutcome(
    threadId: string,
    requestId: string,
  ): RequestReplayOutcome {
    const eventStore = this.deps.eventStore;
    if (!eventStore) return { state: 'undetermined' };
    try {
      const outcome = replayRequestOutcome(
        eventStore
          .listEventsForRequest(threadId, requestId)
          .map((event) => event.payload),
        requestId,
      );
      if (outcome.state !== 'open') return outcome;
      // #3071: the request's own events cannot say its turn was aborted.
      // The session projection carries the latest turn's start and terminal
      // beside every unresolved request, which is the turn context the
      // shared settle rule needs. A log written before recovery resolved
      // such a request itself reads settled here, so the approval inbox's
      // convergence sweep expires its notification.
      return requestIdsSettledByTurnAbort(
        eventStore
          .listSessionProjectionEvents(threadId, { hydrateAttachments: false })
          .map((event) => event.payload),
      ).has(requestId)
        ? { state: 'resolved', status: TURN_ABORT_SETTLED_REQUEST_STATUS }
        : outcome;
    } catch (error) {
      this.deps.logger.warn(
        'Could not read the persisted log for a request outcome',
        {
          threadId,
          requestId,
          error: errorMessage(error),
        },
      );
      return { state: 'undetermined' };
    }
  }

  async readSessionEventPage(
    threadId: string,
    options: {
      afterSequence: number;
      limit: number;
      authority: SessionReadScope;
    },
  ): Promise<OrchestrationSessionEventPage | null> {
    // A known page target never requires a global adapter inventory. Preserve
    // discovery for an untracked live session only when both point reads miss.
    let persisted = this.deps.eventStore?.readSessionByThread(threadId);
    let loaded = this.deps.loadedSessionForThread(threadId);
    if (!persisted && !loaded) {
      await this.deps.listSessions(INTERNAL_SESSION_READ_SCOPE);
      persisted = this.deps.eventStore?.readSessionByThread(threadId);
      loaded = this.deps.loadedSessionForThread(threadId);
    }
    if (persisted) this.deps.hydratePersistedTenantContexts([persisted]);
    if (!persisted && !loaded) return null;

    if (!this.deps.canReadSession(threadId, options.authority)) return null;
    const projectionEvents =
      this.deps.eventStore?.listSessionProjectionEvents(threadId, {
        hydrateAttachments: false,
      }) ?? [];
    const page = this.deps.eventStore?.listEventPage(threadId, options) ?? {
      events: [],
      hasMore: false,
      nextSequence: options.afterSequence,
      highWaterSequence: 0,
    };
    return {
      session: eventWindowSessionSummary(
        buildOrchestrationSessionSummary({
          readDurabilityProfile: this.deps.readDurabilityProfile,
          persisted,
          loaded,
          events: projectionEvents.map((event) => event.payload),
          eventSequences: eventSequencesOf(projectionEvents),
          eventCount: this.deps.eventStore?.countEventsByThread(threadId),
          ...conversationDraftFactsOption(this.deps.eventStore, threadId),
          ...conversationNameOption(this.deps.eventStore, threadId),
          turnProgress: this.deps.readTurnProgress(threadId),
          engineStartWait: this.deps.readEngineStartWait?.(threadId),
          readChildWork: this.deps.readChildWork,
          readOwnedWork: this.deps.readOwnedWork,
          ...this.conversationActivityOption(threadId),
          answerability: this.deps.observeAnswerability(
            threadId,
            (loaded ?? persisted)?.provider,
            new Date().toISOString(),
          ),
        }),
      ),
      events: page.events.map((event) => ({
        sequence: event.sequence,
        event: event.payload,
      })),
      hasMore: page.hasMore,
      nextSequence: page.nextSequence,
      highWaterSequence: page.highWaterSequence,
    };
  }

  /**
   * One out-of-line event content body (docs/design/event-content-spill.md),
   * under exactly the authority a window read of the same session uses, so
   * it works wherever the window does (hosted tenant scope included). The
   * lookup is by `(threadId, digest)`: a digest from another thread is not
   * found.
   */
  readEventContent(
    threadId: string,
    digest: string,
    authority: SessionReadScope,
  ): { kind: 'string' | 'json'; body: string; bytes: number } | null {
    const persisted = this.deps.eventStore?.readSessionByThread(threadId);
    if (persisted) this.deps.hydratePersistedTenantContexts([persisted]);
    const loaded = this.deps.loadedSessionForThread(threadId);
    if (
      (!persisted && !loaded) ||
      !this.deps.canReadSession(threadId, authority)
    )
      return null;
    return this.deps.eventStore?.readEventContentBody(threadId, digest) ?? null;
  }

  /**
   * docs/design/event-content-spill.md: everything an allow of this request
   * must load, as the server defines it: the stored request, the stored
   * `tool.started` events bound to it, and the viewed-content digest the
   * server's gate will check. A client loads every reference in these and
   * echoes the digest; it never derives the bound set itself.
   */
  readApprovalContentBinding(
    threadId: string,
    requestId: string,
    authority: SessionReadScope,
  ): ApprovalContentBinding | null {
    const persisted = this.deps.eventStore?.readSessionByThread(threadId);
    if (persisted) this.deps.hydratePersistedTenantContexts([persisted]);
    const loaded = this.deps.loadedSessionForThread(threadId);
    if (
      (!persisted && !loaded) ||
      !this.deps.canReadSession(threadId, authority)
    )
      return null;
    const store = this.deps.eventStore;
    const current = store?.readCurrentRequestEvent(threadId, requestId);
    if (current?.state !== 'found') return null;
    const request = current.event.payload;
    if (request.method !== 'request.opened') return null;
    return approvalContentBinding(request, (callIds) =>
      store!.boundToolStartedEvents(threadId, callIds),
    );
  }

  async readSessionEventWindow(
    threadId: string,
    options: {
      cursor?: string;
      direction?: 'newest';
      turnLimit: number;
      authority: SessionReadScope;
      signal?: AbortSignal;
    },
  ): Promise<OrchestrationSessionEventWindow | null> {
    options.signal?.throwIfAborted();
    const persisted = this.deps.eventStore?.readSessionByThread(threadId);
    options.signal?.throwIfAborted();
    if (persisted) this.deps.hydratePersistedTenantContexts([persisted]);
    const loaded = this.deps.loadedSessionForThread(threadId);
    options.signal?.throwIfAborted();
    if (
      (!persisted && !loaded) ||
      !this.deps.canReadSession(threadId, options.authority)
    ) {
      return null;
    }
    const window = this.deps.eventStore?.listEventWindowByTurn(
      threadId,
      options,
    ) ?? {
      events: [],
      hasMore: false,
      watermark: 0,
    };
    options.signal?.throwIfAborted();
    // The window is the bounded conversation payload. Its tail cannot also
    // stand in for the authoritative session summary: bindings and policy
    // facts may be older than the requested turn window.
    const projectionEvents =
      this.deps.eventStore?.listSessionProjectionEvents(threadId, {
        hydrateAttachments: false,
      }) ?? [];
    options.signal?.throwIfAborted();
    const fullSession = buildOrchestrationSessionSummary({
      readDurabilityProfile: this.deps.readDurabilityProfile,
      persisted,
      loaded,
      events: projectionEvents.map((event) => event.payload),
      eventSequences: eventSequencesOf(projectionEvents),
      eventCount: this.deps.eventStore?.countEventsByThread(threadId),
      ...conversationDraftFactsOption(this.deps.eventStore, threadId),
      ...conversationNameOption(this.deps.eventStore, threadId),
      turnProgress: this.deps.readTurnProgress(threadId),
      engineStartWait: this.deps.readEngineStartWait?.(threadId),
      readChildWork: this.deps.readChildWork,
      readOwnedWork: this.deps.readOwnedWork,
      ...this.conversationActivityOption(threadId),
      answerability: this.deps.observeAnswerability(
        threadId,
        (loaded ?? persisted)?.provider,
        new Date().toISOString(),
      ),
    });
    // An event-window hydration never sends a provider cursor back to an
    // adapter; the client needs identity/lifecycle metadata and the events.
    // Keep opaque provider state out of this bounded recovery response.
    return {
      protocolVersion: 1,
      session: eventWindowSessionSummary(fullSession),
      latestTool:
        this.deps.eventStore?.readCurrentTurnLatestTool(
          threadId,
          window.watermark,
        ) ?? null,
      events: window.events.map((event) => ({
        // The GLOBAL sequence, in the same space as `watermark` (the
        // thread-filtered stream head) and as the live SSE ids a reader
        // stitches past it. The per-thread `sequence` beside a global
        // watermark made a reader that orders by `sequence` interleave this
        // page with live frames wrongly — the legacy (no-lineage) conversation
        // branch below and the client's 404 fallback both serve this shape to
        // the conversation reader.
        sequence: event.globalSequence,
        event: event.payload,
        // archive#3386: the read's own budget report. Dropping it here is
        // what made the elision silent — the client receives identity fields
        // and no way to tell a withheld payload from an absent one.
        ...(event.elided ? { elided: event.elided } : {}),
      })),
      hasMore: window.hasMore,
      ...(window.nextCursor ? { nextCursor: window.nextCursor } : {}),
      ...(window.turnStartDetached ? { turnStartDetached: true as const } : {}),
      watermark: window.watermark,
    };
  }

  /**
   * Read a durable conversation without changing the identity of any runtime
   * event. Child sessions keep their own event cursors/endpoints; this is the
   * explicitly conversation-shaped transcript projection used by chat reload.
   */
  async readConversationEventWindow(
    conversationId: string,
    options: {
      cursor?: string;
      direction?: 'newest';
      turnLimit: number;
      authority: SessionReadScope;
      signal?: AbortSignal;
    },
  ): Promise<OrchestrationConversationEventWindow | null> {
    options.signal?.throwIfAborted();
    let lineages =
      this.deps.eventStore?.conversationSessions(conversationId) ?? [];
    options.signal?.throwIfAborted();
    // A pre-lineage record is still a one-session conversation.
    if (lineages.length === 0) {
      // An id already linked beneath another conversation is a child Session,
      // never a legacy conversation alias. Returning its transcript here
      // would split one durable conversation and bypass conversation-bound
      // authorization/aggregation.
      if (this.deps.eventStore?.conversationForSession(conversationId)) {
        return null;
      }
      const legacy = await this.readSessionEventWindow(conversationId, options);
      return legacy
        ? {
            ...legacy,
            conversationId,
            currentSessionId: conversationId,
            handoffs: [],
            contextBoundaries: [],
          }
        : null;
    }

    // Authorization is conversation-bound and fail-closed: an owner/tenant
    // that cannot read every linked execution session gets no partial
    // transcript or lineage disclosure.
    const details: Array<
      Awaited<ReturnType<(typeof this.deps)['readSession']>>
    > = [];
    for (const lineage of lineages) {
      options.signal?.throwIfAborted();
      details.push(
        await this.deps.readSession(lineage.sessionId, options.authority),
      );
      options.signal?.throwIfAborted();
    }
    const currentLineage = lineages.at(-1)!;
    const missingIndex = details.indexOf(null);
    if (missingIndex !== -1) {
      const { sessionId, predecessorSessionId } = currentLineage;
      const store = this.deps.eventStore!;
      if (
        missingIndex !== details.length - 1 ||
        !predecessorSessionId ||
        store.readSessionByThread(sessionId) ||
        this.deps.loadedSessionForThread(sessionId) ||
        // A successor whose owner was recorded (a start that failed, someone
        // else continuing) is folded only for a reader of that Session too:
        // a chat continued by someone else is not read through its earlier
        // part. One that never recorded an owner was never started.
        !this.successorReadable(sessionId, options.authority)
      )
        return null;
      // A boundary or handoff is itself part of the transcript. An ordinary
      // continuation reserves its id before starting the engine. Until the
      // child exists, show only the already-authorized history, leaving the
      // reservation in place for the next attempt.
      if (
        !this.isActiveUnmaterializedConversationSuccessor(
          conversationId,
          sessionId,
          predecessorSessionId,
        )
      ) {
        if (!this.hasEmptyContinuation(lineages)) return null;
        lineages = lineages.slice(0, -1);
      }
    }
    const current = missingIndex === -1 ? details.at(-1)! : details.at(-2)!;
    const window = this.deps.eventStore!.listConversationEventWindowByTurn(
      lineages.map((lineage) => lineage.sessionId),
      options,
    );
    options.signal?.throwIfAborted();
    const contextBoundaries: ConversationContextBoundaryTranscriptMarker[] =
      this.deps
        .eventStore!.listConversationContextBoundaries(conversationId)
        .flatMap((marker) =>
          marker.status === 'consumed' && marker.consumedAt
            ? [
                {
                  boundaryId: marker.boundaryId,
                  successorSessionId: marker.successorSessionId,
                  policy: marker.policy,
                  priorTranscriptInjected:
                    marker.policy === 'continue-from-history',
                  consumedAt: marker.consumedAt,
                  ...(marker.seed
                    ? {
                        seed: (({ text: _text, ...metadata }) => metadata)(
                          marker.seed,
                        ),
                      }
                    : {}),
                },
              ]
            : [],
        );
    options.signal?.throwIfAborted();
    return {
      protocolVersion: 1,
      conversationId,
      currentSessionId: lineages.at(-1)!.sessionId,
      // The bounded event page may omit a session's configuration event. Its
      // durable session summary is the per-turn Agent lineage, so a renderer
      // never substitutes the latest handoff target for an older answer. A
      // reserved-but-unmaterialized successor intentionally has no Agent
      // claim; its row must degrade to unknown rather than borrow its parent.
      sessionLineage: lineages.map((lineage, index) => {
        const detail = details[index];
        const presentation = this.deps.eventStore?.sessionAgentPresentation(
          lineage.sessionId,
        );
        return {
          sessionId: lineage.sessionId,
          ...(detail?.session.provider
            ? { provider: detail.session.provider }
            : {}),
          ...(detail?.session.assignedAgentSlug
            ? { agentSlug: detail.session.assignedAgentSlug }
            : {}),
          ...presentation,
        };
      }),
      handoffs: this.deps
        .eventStore!.listConversationHandoffs(conversationId)
        .map((marker) =>
          this.deps.eventStore!.projectConversationHandoff(marker),
        ),
      contextBoundaries,
      session: eventWindowSessionSummary(current!.session),
      events: window.events.map((event) => ({
        // The global sequence is stable across child sessions. It orders this
        // conversation projection without changing the event's child
        // `threadId`, which remains the endpoint/provenance identity.
        sequence: event.globalSequence,
        event: event.payload,
        ...(event.elided ? { elided: event.elided } : {}),
      })),
      hasMore: window.hasMore,
      ...(window.nextCursor ? { nextCursor: window.nextCursor } : {}),
      ...(window.turnStartDetached ? { turnStartDetached: true as const } : {}),
      watermark: window.watermark,
    };
  }

  private successorReadable(
    successorSessionId: string,
    authority: SessionReadScope,
  ): boolean {
    const owner = this.deps.recordedSessionOwnerId?.(successorSessionId);
    return (
      owner === undefined ||
      this.deps.canUserReadSession(successorSessionId, authority)
    );
  }

  /**
   * Whether the chat's newest Session is only a place kept for the next
   * message: Start fresh, a change of Agent or a continuation reserved it, and
   * its engine has not started. It names nobody, so every rule about the chat
   * asks the last Session that really exists instead.
   */
  endsUnstarted(
    lineage: ReturnType<EventStore['conversationSessions']>,
  ): boolean {
    const tail = lineage.at(-1);
    if (!tail?.predecessorSessionId) return false;
    const { conversationId, sessionId, predecessorSessionId } = tail;
    return (
      this.hasEmptyContinuation(lineage) ||
      (lineage.at(-2)?.sessionId === predecessorSessionId &&
        !this.deps.loadedSessionForThread(sessionId) &&
        !this.deps.eventStore?.readSessionByThread(sessionId) &&
        this.isActiveUnmaterializedConversationSuccessor(
          conversationId,
          sessionId,
          predecessorSessionId,
        ))
    );
  }

  /** Whether `authority` is asked only about the Sessions before that end. */
  foldsUnstartedEnd(
    lineage: ReturnType<EventStore['conversationSessions']>,
    authority: SessionReadScope,
  ): boolean {
    return (
      this.endsUnstarted(lineage) &&
      this.successorReadable(lineage.at(-1)!.sessionId, authority)
    );
  }

  /** Only a plain id reserved by resolveConversationContinuation may
   * be absent. Every preceding Session still needs its own read check. */
  hasEmptyContinuation(
    lineage: ReturnType<EventStore['conversationSessions']>,
  ): boolean {
    const store = this.deps.eventStore;
    const tail = lineage.at(-1);
    if (!store || !tail?.predecessorSessionId) return false;
    const { conversationId, sessionId, predecessorSessionId } = tail;
    const prefix = `${conversationId}:session:`;
    return (
      lineage.at(-2)?.sessionId === predecessorSessionId &&
      sessionId.startsWith(prefix) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        sessionId.slice(prefix.length),
      ) &&
      !this.deps.loadedSessionForThread(sessionId) &&
      !store.readSessionByThread(sessionId) &&
      !store.conversationContextBoundaryForSuccessor(sessionId) &&
      !store.conversationHandoffForSession(sessionId) &&
      store.countEventsByThread(sessionId) === 0 &&
      store.conversationSessions(conversationId).at(-1)?.sessionId === sessionId
    );
  }

  private isActiveUnmaterializedConversationSuccessor(
    conversationId: string,
    successorSessionId: string,
    predecessorSessionId: string,
  ): boolean {
    const store = this.deps.eventStore;
    if (!store) return false;
    const boundary =
      store.conversationContextBoundaryForSuccessor(successorSessionId);
    if (
      boundary &&
      boundary.conversationId === conversationId &&
      boundary.predecessorSessionId === predecessorSessionId &&
      boundary.successorSessionId === successorSessionId &&
      ['reserved', 'claimed', 'failed', 'indeterminate'].includes(
        boundary.status,
      )
    )
      return true;
    const handoff = store.conversationHandoffForSession(successorSessionId);
    return Boolean(
      handoff &&
        handoff.conversationId === conversationId &&
        handoff.predecessorSessionId === predecessorSessionId &&
        handoff.sessionId === successorSessionId,
    );
  }

  /**
   * Current global-sequence head of the orchestration event stream
   * (archive#1092) — what a fresh `orchestration:snapshot` frame advertises
   * as its resume cursor, and the reference point a reconnecting client's
   * `Last-Event-ID` cursor is compared against to decide replay vs snapshot.
   */
  readEventStreamHead(): number {
    return this.deps.eventStore?.headGlobalSequence() ?? 0;
  }

  readEventStreamEpoch(): string | undefined {
    return this.deps.eventStore?.eventStreamEpoch();
  }

  /**
   * The global-sequence cursor already assigned to a persisted event, keyed
   * by its canonical `eventId` (archive#1092). Used to set the SSE `id:` on
   * a live-forwarded frame — the event is already durably persisted by the
   * time an `EventBus` subscriber runs.
   */
  readEventGlobalSequence(eventId: string): number | undefined {
    return this.deps.eventStore?.readGlobalSequence(eventId);
  }

  /**
   * Ordered replay of events after a reconnecting client's global-sequence
   * cursor, optionally scoped to one thread (archive#1092 resume path).
   *
   * archive#1197: the raw store query has no ownership predicate (it's a
   * plain `global_sequence > ? [AND thread_id = ?]` scan), so this is the
   * single chokepoint for both `/events` replay branches (thread-scoped and
   * global) to apply the SAME per-event authorization gate the live path
   * already applies at `orchestration.ts:879` — `canUserReadSession`, same
   * argument order, same ownerless-is-unreadable treatment. Without this, a
   * caller could replay another user's full persisted history simply by
   * reconnecting with a stale `Last-Event-ID`.
   */
  readEventStreamReplay(
    afterGlobalSequence: number,
    options: { threadId?: string; limit: number },
    authority: SessionReadScope,
  ): PersistedRuntimeEvent[] {
    const candidates =
      this.deps.eventStore?.listEventsAfterGlobalSequence(
        afterGlobalSequence,
        options,
      ) ?? [];
    return candidates.filter((persisted) =>
      this.deps.canUserReadSession(persisted.threadId, authority),
    );
  }

  /** Bounded overflow recovery; advance across denied rows without publishing their ids. */
  readEventStreamReplayPage(
    afterGlobalSequence: number,
    options: { threadId?: string; through: number },
    authority: SessionReadScope,
  ): { events: PersistedRuntimeEvent[]; scannedThrough: number } {
    const store = this.deps.eventStore;
    if (!store) return { events: [], scannedThrough: options.through };
    const descriptors = store
      .listEventReplayDescriptors(afterGlobalSequence, {
        ...(options.threadId ? { threadId: options.threadId } : {}),
        limit: 64,
      })
      .filter((entry) => entry.globalSequence <= options.through);
    let bytes = 0;
    let limit = 0;
    for (const descriptor of descriptors) {
      // A single ingress-bounded event may exceed the page budget.
      if (limit > 0 && bytes + descriptor.serializedFrameBytes > 1024 * 1024)
        break;
      bytes += descriptor.serializedFrameBytes;
      limit++;
    }
    if (limit === 0) return { events: [], scannedThrough: options.through };
    const candidates = store.listEventsAfterGlobalSequence(
      afterGlobalSequence,
      {
        ...(options.threadId ? { threadId: options.threadId } : {}),
        limit,
      },
    );
    return {
      events: candidates.filter((event) =>
        this.deps.canUserReadSession(event.threadId, authority),
      ),
      scannedThrough: candidates.at(-1)?.globalSequence ?? options.through,
    };
  }

  readEventStreamReplayPlan(
    afterGlobalSequence: number,
    options: { threadId?: string; limit: number; maxSerializedBytes: number },
    authority: SessionReadScope,
  ): { count: number; fitsBudget: boolean } {
    let bytes = 0;
    let count = 0;
    for (const candidate of this.deps.eventStore?.listEventReplayDescriptors(
      afterGlobalSequence,
      options,
    ) ?? []) {
      if (!this.deps.canUserReadSession(candidate.threadId, authority))
        continue;
      count += 1;
      bytes += candidate.serializedFrameBytes;
      if (bytes > options.maxSerializedBytes)
        return { count, fitsBudget: false };
    }
    return { count, fitsBudget: true };
  }
}
