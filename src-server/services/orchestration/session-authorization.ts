import { isDeepStrictEqual } from 'node:util';
import {
  INTERNAL_SESSION_READ_SCOPE,
  isSessionReadAuthority,
  type TenantExecutionContext,
} from '@kontourai/station-contracts/tenancy';
import type { ProviderSession } from '../../providers/adapter-shape.js';
import { isOperatorWithFullStanding } from '../../security/narrowed-operator-device.js';
import { sessionOwnerCacheOps } from '../../telemetry/metrics.js';
import type { StationControlCallerPrincipalSource } from '../../tools/station-control-shared.js';
import {
  isOperatorOwner,
  isSomebodyElses,
  sameOwner,
  sameStation,
} from '../identity/operator-owner.js';
import type { EventStore } from './event-store.js';
// Type-only import back into the service module: erased at runtime, so no
// import cycle exists.
import type { SessionReadScope } from './orchestration-service.js';
import {
  type OrchestrationStreamPresenceSubject,
  orchestrationStreamPresenceSubjectForSession,
} from './orchestration-stream-presence.js';

// archive#1120: bounded per-thread `threadId -> ownerUserId` cache backing
// `sessionOwnerUserId()` (the /events SSE route's per-event authorization
// gate). Sized like `attached-session-follow-service.ts`'s MAX_SEEN_EVENT_IDS
// LRU — generous relative to realistic concurrently-relevant thread counts.
const SESSION_OWNER_CACHE_MAX_ENTRIES = 2_048;

/**
 * Station #90 lane D (station #122): the principal an agent session acts for, read
 * from the server's own ownership record. Its only `source` is
 * `session-owner`: the session's recorded `metadata.userId`, stamped
 * server-side from the authenticated caller that started it. A session with
 * no recorded owner acts for no one; nothing infers an owner for it.
 */
export interface SessionActingPrincipal {
  readonly id: string;
  readonly source: StationControlCallerPrincipalSource;
  /**
   * Owner decision RD-1: the session was started for its owner from a turn a
   * paired device without owner standing sent (`narrowed-device`). It acts
   * for its owner, never with the operator's elevated agent powers.
   */
  readonly narrowed?: true;
}

/** #4568: who began a start that no Session record answers for yet. */
export interface PendingStartOwner {
  readonly userId: string;
  readonly tenantExecutionContext?: TenantExecutionContext;
}

export interface PersonalConversationAccess {
  canRead(requesterId: string, ownerId: string): boolean;
  ownerIds(requesterId: string): readonly string[] | undefined;
  /** The operator, or a device tied to no person. Never decides about reading. */
  ownedByOperator?(ownerId: string): boolean;
  /** The operator has still to say whose this device or login is. */
  ownerIsAsked?(ownerId: string): boolean;
}

interface SessionAuthorizationDeps {
  // Every dep is a raw option VALUE from OrchestrationServiceOptions —
  // this cluster calls no service method at all, which is what makes the
  // seam one-way. Pass the options raw (two different call forms exist for
  // requireTenantExecutionContext).
  eventStore?: EventStore;
  requireTenantExecutionContext?: () => boolean;
  validateRecoveredTenantExecutionContext?: (
    context: TenantExecutionContext | undefined,
  ) => TenantExecutionContext | undefined;
  personalConversationAccess?: PersonalConversationAccess;
  sessionOwnerCacheMaxEntries?: number;
}

/**
 * Tenancy & owner authorization (epic archive#4024, archive#4166): the C8 cluster
 * from the seam map — the file's predicate hub (`canReadSession` was its
 * most-called private helper) and the first extracted cluster with ZERO
 * back-closures into sibling clusters, which is why both indexes
 * (`tenantContexts`, `sessionOwnerCache`) MOVE here rather than staying on
 * the service: after this slice, no code outside this module can write
 * either map. `cacheSessionOwner` is the owner cache's sole writer, so the
 * positive-only invariant its docblock argues is now structurally enforced.
 * The two `initialize()` latches (`canUserReadSession`,
 * `resolveSessionPresenceSubject`) stay on the service forwarders (T9).
 * `sessionOwnerUserId` widened from the service's `private` for its one
 * out-of-cluster caller (the station-agent turn-correlation branch).
 *
 * CONSTRUCT EXACTLY ONCE, in the OrchestrationService constructor. A second
 * instance holds empty maps and answers hosted reads `false` while every
 * C8-only test stays green — the split-map hazard the extraction plan named.
 */
export class SessionAuthorization {
  /** Never derived from command metadata; persists only in the event store. */
  private readonly tenantContexts = new Map<string, TenantExecutionContext>();
  /**
   * threadId -> ownerUserId (archive#1120). Backs `sessionOwnerUserId()`,
   * called per event per connected client from the `/events` SSE route's
   * `canUserReadSession` authorization gate. Only ever holds a POSITIVE,
   * already-resolved owner — see `cacheSessionOwner()`'s doc comment for
   * the safety argument. Bounded LRU (insertion order, refreshed on
   * access) via `SESSION_OWNER_CACHE_MAX_ENTRIES`.
   */
  private readonly sessionOwnerCache = new Map<string, string>();
  /**
   * threadId -> the owner a fresh accepted start stamped (`metadata.userId`)
   * while that start's own `session.started` has not yet settled (#4480).
   * The adapter echoes that metadata, and the echo becomes the durable
   * owner, but it reaches the store through the observed-event publish,
   * which retries asynchronously under SQLite contention (#3560). Without
   * this, a command sent right after the start (a delegation's initial
   * turn) can reach the command gate first and be refused as "Session not
   * found".
   *
   * Bound only when the stamp is the requesting principal's own (a fork's
   * admitted requester, whose stamp is what becomes durable) or the start is
   * internal. Consulted only when the store has no durable owner; never
   * enters the positive cache and never answers a read (SSE, transcript,
   * `canReadSession`). Dropped when the adapter stream settles the start's
   * `session.started` (appended, declined, abandoned after retries, or lost
   * to a fault before publishing) or delivers a `session.exited`; when an
   * owner-bearing `session.configured` or any `session.exited` is appended;
   * when a failed start is cleaned up; and on thread teardown. A start whose
   * `session.started` already settled never binds one.
   *
   * It is the owner for the same policy the durable owner gets: on a
   * personal (non-hosted) install a `personalConversationAccess` reader of
   * the stamped owner passes during the window exactly as after the durable
   * owner lands; hosted installs still require the bound tenant.
   *
   * Every `canReadSessionForCommand` caller sees it: `dispatchWithReceipt`'s
   * pre-dispatch gate and its in-command rechecks (the native `sendTurn`
   * generation check, `steerChildWork`, `respondToRequest`), the start
   * reattach (`sessionState.canRead`), attached-session adoption,
   * `canUserMutateSession`, `retireNeverRanSession`, the discard/delete
   * member gate, `authorizeDurableStationTurn` and
   * `recoverDurableNativeOutput`.
   */
  private readonly startOwners = new Map<string, string>();
  private readonly sessionOwnerCacheMaxEntries: number;
  /** Process-local currentness fence, not a second authorization/owner store. */
  private readGeneration = {};
  private transcriptReadsClosed = false;
  private readonly transcriptOwnerRead:
    | ReturnType<EventStore['createIsolatedTranscriptReads']>
    | undefined;

  constructor(private readonly deps: SessionAuthorizationDeps) {
    // Bind this owner's exact incarnation; old authorizers cannot borrow a
    // replacement runtime's worker. In-memory composition creates no worker.
    this.transcriptOwnerRead =
      typeof deps.eventStore?.createIsolatedTranscriptReads === 'function'
        ? deps.eventStore.createIsolatedTranscriptReads()
        : undefined;
    this.sessionOwnerCacheMaxEntries =
      deps.sessionOwnerCacheMaxEntries ?? SESSION_OWNER_CACHE_MAX_ENTRIES;
    if (
      !Number.isInteger(this.sessionOwnerCacheMaxEntries) ||
      this.sessionOwnerCacheMaxEntries < 1
    ) {
      throw new Error('sessionOwnerCacheMaxEntries must be a positive integer');
    }
  }

  /** The one raw read handed out (slice-3's `tenantContextFor` closure). */
  tenantContextFor(threadId: string): TenantExecutionContext | undefined {
    return this.tenantContexts.get(threadId);
  }

  /** C7 `trackSession` and C12's start hook bind a validated context. */
  bindTenantContext(threadId: string, context: TenantExecutionContext): void {
    this.readGeneration = {};
    this.tenantContexts.set(threadId, Object.freeze({ ...context }));
  }

  /** The slice-2 teardown seam's unconditional core delete. */
  forgetTenantContext(threadId: string): void {
    this.readGeneration = {};
    this.tenantContexts.delete(threadId);
    this.startOwners.delete(threadId);
  }

  /** C12's start hook: the accepted start's stamped owner, pending its event. */
  bindStartOwner(threadId: string, ownerUserId: string): void {
    this.startOwners.set(threadId, ownerUserId);
  }

  /** The start's `session.started` settled, or the session ended: see `startOwners`. */
  settleStartOwner(threadId: string): void {
    this.startOwners.delete(threadId);
  }

  /**
   * Owner-cache invalidation (C17 smoke, the slice-2 `ownerCache` aspect,
   * and C2's session.started/configured publish). Returns `Map.delete`'s
   * boolean — C2's telemetry gates on whether the delete removed anything.
   */
  invalidateSessionOwner(threadId: string): boolean {
    this.readGeneration = {};
    return this.sessionOwnerCache.delete(threadId);
  }

  captureReadCurrentness(): () => boolean {
    const generation = this.readGeneration;
    return () => generation === this.readGeneration;
  }

  stopTranscriptReads(): void {
    this.transcriptReadsClosed = true;
    this.readGeneration = {};
  }

  /**
   * The fixed owner set an owner-narrowed store read may match: the caller's
   * own principal, plus every owner of the personal conversation account the
   * caller belongs to (personal mode only). The same policy as
   * {@link canReadSession}, expressed as owner ids.
   */
  transcriptOwnerConstraint(
    authority: import('@kontourai/station-contracts/tenancy').SessionReadAuthority,
  ): {
    ownerUserId: string;
    ownerUserIds?: readonly string[];
  } {
    const personalOwners =
      this.deps.requireTenantExecutionContext?.() !== true &&
      authority.mode === 'personal' &&
      isSessionReadAuthority(authority)
        ? this.deps.personalConversationAccess?.ownerIds(authority.userId)
        : undefined;
    return {
      ...(personalOwners ? { ownerUserIds: [...personalOwners] } : {}),
      ownerUserId: authority.userId,
    };
  }

  /** Same policy and positive cache; only a cold durable lookup crosses the async seam. */
  async canReadSessionAsync(
    threadId: string,
    scope: SessionReadScope,
    current: () => boolean,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const sameGeneration = this.captureReadCurrentness();
    if (this.transcriptReadsClosed || !current()) return false;
    let needsOwner = false;
    const preflight = this.canReadWithOwner(threadId, scope, () => {
      needsOwner = true;
      return undefined;
    });
    if (!needsOwner) return preflight;
    const cached = this.sessionOwnerCache.get(threadId);
    sessionOwnerCacheOps.add(1, {
      outcome: cached === undefined ? 'miss' : 'hit',
    });
    // A failure rejects; it never reads as an ownerless (unreadable) session.
    const owner = cached ?? (await this.readOwnerAsync(threadId, signal));
    if (!current() || !sameGeneration()) return false;
    const allowed = this.canReadWithOwner(threadId, scope, () => owner);
    if (!current() || !sameGeneration()) return false;
    if (owner !== undefined) this.cacheSessionOwner(threadId, owner);
    return allowed;
  }

  private async readOwnerAsync(threadId: string, signal?: AbortSignal) {
    // Source authority is constructor-bound, exactly like the synchronous path;
    // a per-call caller cannot substitute a function that invents owner facts.
    if (this.transcriptReadsClosed || !this.transcriptOwnerRead)
      throw new Error('Session owner read unavailable');
    return this.transcriptOwnerRead.readOwner(threadId, signal);
  }

  /**
   * archive#1120: this is the `/events` SSE route's per-event,
   * per-connected-client authorization gate (`canUserReadSession` ->
   * `canReadSession` -> here), so it must stay cheap — a full
   * `eventStore.listEvents(threadId)` per call was a 50x N amplification on
   * a streaming burst. Session ownership is established exactly once, by
   * whichever `session.started`/`session.configured` event first carries a
   * `metadata.userId` for a threadId (stamped into the start input by the
   * server code that starts the session, from its resolved principal; the
   * `/commands` route accepts no `startSession`), and every later command
   * against that thread already requires `canReadSession` to pass for the
   * SAME owner (`dispatchWithReceipt`'s pre-dispatch check), so no later
   * event can legitimately carry a different owner. `sessionOwnerCache`
   * exploits that: a resolved owner is cached and reused; see
   * `cacheSessionOwner()` for why a stale hit still can't produce a wrong
   * answer, and `projectAndPublishEvent()` for the invalidation that keeps
   * it from ever needing to.
   */
  sessionOwnerUserId(threadId: string): string | undefined {
    const recorded = this.sessionOwnRecordedOwnerId(threadId);
    if (recorded !== undefined) return recorded;
    // A Session the server reserved in a conversation that has not started
    // yet answers with its lineage's owner (`reservedLineageAttribution`);
    // a start in flight for it names its own. Not cached either: the
    // Session's own record takes over once it starts.
    if (!this.startOwners.has(threadId)) {
      const inherited = this.reservedLineageAttribution(threadId);
      if (inherited) return inherited.ownerUserId;
    }
    // Deliberately NOT cached (archive#1120 safety requirement): an
    // ownerless/unresolved result (an unknown thread, or one whose
    // ownership-shaped event has not been written yet) always falls through
    // to a full store read on the next call. Caching a negative result here
    // could let a thread that later legitimately resolves an owner stay
    // stuck on a stale "no owner" answer, unreadable by its own owner.
    return undefined;
  }

  /**
   * The owner a Session's own records name (its row or its own start
   * record), never one it inherits along its conversation's lineage:
   * undefined for a reserved Session that never started.
   */
  sessionOwnRecordedOwnerId(threadId: string): string | undefined {
    const cached = this.sessionOwnerCache.get(threadId);
    if (cached !== undefined) {
      // Refresh LRU recency on access (re-insert moves it to the end of
      // Map iteration order, mirroring attached-session-follow-service.ts's
      // `rememberEvent`).
      this.sessionOwnerCache.delete(threadId);
      this.sessionOwnerCache.set(threadId, cached);
      sessionOwnerCacheOps.add(1, { outcome: 'hit' });
      return cached;
    }
    sessionOwnerCacheOps.add(1, { outcome: 'miss' });
    // archive#3495: the whole predicate lives in SQL and at most ONE row comes
    // back. archive#1867 had already narrowed this from `listEvents(threadId)`
    // to the ownership-shaped methods, but the read stayed unbounded: on the
    // live store's hot thread it returned 517,718 rows (2,146 ms, rss 45 MB ->
    // 893 MB), `JSON.parse`d all 517,718 payloads (+661 ms, rss -> 1,206 MB),
    // read `payload.metadata.userId` off each, found none, and returned
    // `undefined` — per event, per connected client, because the negative
    // below is deliberately never cached. That is the amplification that took
    // the backend from 618 MB to 2.7 GB in ten seconds and timed out the
    // readiness probe (677 supervisor restarts in one day).
    //
    // `findSessionOwnerUserId` keeps the identical `created_at DESC, sequence
    // DESC` ordering and the identical predicate (ownership-shaped method,
    // string `metadata.userId`), so it returns exactly the row this loop would
    // have stopped on. Same answer, no materialization.
    const ownerUserId = this.deps.eventStore?.findSessionOwnerUserId(threadId);
    if (ownerUserId !== undefined) {
      this.cacheSessionOwner(threadId, ownerUserId);
      return ownerUserId;
    }
    return undefined;
  }

  /**
   * Whose a Session the server reserved in a conversation is (a reset, a
   * fresh start, a continuation) before it records an owner of its own: the
   * owner the Session before it on the server-written lineage recorded,
   * with what limits that Session (started for nobody, or from a narrowed
   * device's turn), so a reset never lifts a limit. Followed back across
   * further reserved Sessions to the first with an owner on record. Only
   * for a Session whose own records clearly name nobody, only along links
   * of the same conversation; a Session started for nobody, no owner on
   * record anywhere, or a store that cannot say is `undefined`: unknown,
   * and nobody gets in.
   */
  reservedLineageAttribution(threadId: string):
    | {
        ownerUserId: string;
        unattributedAgent: boolean;
        narrowedDevice?: true;
      }
    | undefined {
    const store = this.deps.eventStore;
    if (!store) return undefined;
    try {
      const own = store.findSessionOwnerAttribution(threadId);
      if (own.ownerUserId !== undefined || own.unattributedAgent)
        return undefined;
      let lineage = store.conversationForSession(threadId);
      const seen = new Set<string>([threadId]);
      while (lineage?.predecessorSessionId) {
        const predecessorId = lineage.predecessorSessionId;
        if (seen.has(predecessorId) || seen.size > 64) return undefined;
        seen.add(predecessorId);
        const predecessor = store.conversationForSession(predecessorId);
        if (predecessor?.conversationId !== lineage.conversationId)
          return undefined;
        const recorded = store.findSessionOwnerAttribution(predecessorId);
        if (recorded.ownerUserId !== undefined)
          return {
            ownerUserId: recorded.ownerUserId,
            unattributedAgent: recorded.unattributedAgent,
            ...(recorded.narrowedDevice ? { narrowedDevice: true } : {}),
          };
        if (recorded.unattributedAgent) return undefined;
        lineage = predecessor;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  /** See {@link SessionActingPrincipal}. Never reads request input. */
  sessionActingPrincipal(threadId: string): SessionActingPrincipal | undefined {
    // B2: a session an agent started without a verified acting principal
    // acts for no one, whatever owner its record carries. Owner and marker
    // come from one statement so they describe the same store state.
    const recorded =
      this.deps.eventStore?.findSessionOwnerAttribution?.(threadId);
    // A reserved Session acts as its lineage's owner would, limits included.
    const attribution =
      recorded &&
      recorded.ownerUserId === undefined &&
      !recorded.unattributedAgent &&
      !this.startOwners.has(threadId)
        ? (this.reservedLineageAttribution(threadId) ?? recorded)
        : recorded;
    if (!attribution || attribution.unattributedAgent) return undefined;
    const owner = attribution.ownerUserId;
    return owner === undefined
      ? undefined
      : {
          id: owner,
          source: 'session-owner',
          ...(attribution.narrowedDevice ? { narrowed: true as const } : {}),
        };
  }

  /**
   * archive#1120 safety argument: this cache can only ever be populated
   * with a POSITIVE owner already read, just now, straight from the event
   * store — never a guess, default, or "no owner" placeholder. Given that,
   * a cache HIT can only return a value that was true at some point after
   * this thread's owner was durably established, and — per the write-path
   * invariant documented on `sessionOwnerUserId()` — that owner cannot
   * change after being set (every further command against the thread is
   * itself gated on already being that same owner). So a hit is always
   * exactly what a fresh full read would return. `projectAndPublishEvent()`
   * additionally invalidates this entry on every subsequent
   * `session.started`/`session.configured` event for the thread, so even
   * if that invariant were ever weakened elsewhere, a stale entry cannot
   * survive past the next ownership-shaped event — the next read recomputes
   * from the fresh store state and only re-caches if it again resolves a
   * concrete owner. There is no code path that stores `undefined`/absent
   * ownership in this map.
   */
  private cacheSessionOwner(threadId: string, ownerUserId: string): void {
    this.sessionOwnerCache.delete(threadId);
    this.sessionOwnerCache.set(threadId, ownerUserId);
    while (this.sessionOwnerCache.size > this.sessionOwnerCacheMaxEntries) {
      const oldest = this.sessionOwnerCache.keys().next().value;
      if (oldest === undefined) break;
      this.sessionOwnerCache.delete(oldest);
      sessionOwnerCacheOps.add(1, { outcome: 'evicted' });
    }
  }

  /**
   * One policy for every session-derived read. A session is readable only by
   * its recorded principal owner, or (personal mode) by a member of that
   * owner's personal conversation account. A session with no recorded owner
   * is readable by no caller, in either mode. In hosted mode both the
   * request and persisted binding must be independently trustworthy: a
   * personal-mode authority, absent request binding, malformed/unknown
   * persisted binding, ownerless row, or exact-tenant mismatch is invisible.
   *
   * The owner cache remains the only owner lookup. Tenant context is read
   * from the private session record and validated through the runtime's
   * registry-backed validator; it never reaches a public projection.
   */
  canReadSession(threadId: string, scope: SessionReadScope): boolean {
    // Reading asks what the Session's own records name: a reserved Session
    // that never started is read through its predecessor
    // (`readCurrentConversationSession`), not as an empty Session of the
    // owner it inherits for sending and stopping.
    return this.canReadWithOwner(threadId, scope, () =>
      this.sessionOwnRecordedOwnerId(threadId),
    );
  }

  /** Only the bound store may provide ownership observations. Keep the
   * inventory and policy together for this synchronous selection. */
  withSessionInventory<T>(
    scope: SessionReadScope,
    consume: (
      sessions: ProviderSession[],
      canRead: (threadId: string) => boolean,
    ) => T,
    signal: AbortSignal | undefined,
    listing: object,
  ): Promise<T> {
    const store = this.deps.eventStore;
    if (!store) throw new Error('Session inventory unavailable');
    return store.withSessionInventory(
      (sessions, owner) => {
        this.hydratePersistedTenantContexts(sessions);
        return consume(sessions, (id) =>
          this.canReadWithOwner(id, scope, () => owner(id)),
        );
      },
      signal,
      listing,
    );
  }

  private canReadWithOwner(
    threadId: string,
    scope: SessionReadScope,
    readOwner: () => string | undefined,
  ): boolean {
    const runtimeScope: unknown = scope;
    if (runtimeScope === INTERNAL_SESSION_READ_SCOPE) return true;
    // Its rows go a few at a time, and after a stop some are still there: from
    // the first one on, nobody sees half a chat.
    if (this.deps.eventStore?.conversationDeletions?.isDeleted(threadId))
      return false;

    const hosted = this.deps.requireTenantExecutionContext?.() === true;
    const authority = isSessionReadAuthority(runtimeScope)
      ? runtimeScope
      : undefined;

    if (hosted) {
      // An omitted or forged object is never a hosted authority.
      if (authority?.mode !== 'hosted' || !authority.tenantExecutionContext) {
        return false;
      }
      const persisted = this.validStoredTenantExecutionContext(threadId);
      if (
        !persisted ||
        persisted.tenantId !== authority.tenantExecutionContext.tenantId
      ) {
        return false;
      }
      const ownerUserId = readOwner();
      return ownerUserId !== undefined && ownerUserId === authority.userId;
    }

    // A deployment-mode mismatch is never silently accepted.
    if (authority && authority.mode !== 'personal') return false;
    if (!authority) return false;
    const userId = authority.userId;
    const ownerUserId = readOwner();
    // Nobody owns it, so nobody reads it: an unknown or made-up id included.
    if (ownerUserId === undefined) return false;
    // A personal Station's approved devices belong to one conversation
    // account. Device principals remain unchanged for action attribution.
    // Hosted authority returned above and never reaches this policy.
    if (this.deps.personalConversationAccess?.canRead(userId, ownerUserId))
      return true;
    // Every other owner is exact principal-id equality, or the same connected
    // Station under its earlier id. An owner that names no principal (a display
    // alias, say) is readable by no one.
    return userId === ownerUserId || sameStation(userId, ownerUserId);
  }

  /**
   * #4568: may `scope` read a start `owner` has begun that no Session record
   * answers for yet (a brand-new chat's engine-start wait)? The same rule as
   * {@link canReadSession}, with the owner and tenant taken from the start's
   * own server-derived command context instead of a persisted record.
   */
  canReadPendingStart(
    owner: PendingStartOwner,
    scope: SessionReadScope,
  ): boolean {
    const runtimeScope: unknown = scope;
    if (runtimeScope === INTERNAL_SESSION_READ_SCOPE) return true;
    const authority = isSessionReadAuthority(runtimeScope)
      ? runtimeScope
      : undefined;
    if (this.deps.requireTenantExecutionContext?.() === true) {
      if (authority?.mode !== 'hosted' || !authority.tenantExecutionContext)
        return false;
      const tenant = this.deps.validateRecoveredTenantExecutionContext?.(
        owner.tenantExecutionContext,
      );
      return (
        tenant !== undefined &&
        tenant.tenantId === authority.tenantExecutionContext.tenantId &&
        owner.userId === authority.userId
      );
    }
    if (!authority || authority.mode !== 'personal') return false;
    if (
      this.deps.personalConversationAccess?.canRead(
        authority.userId,
        owner.userId,
      )
    )
      return true;
    return authority.userId === owner.userId;
  }

  /** #4568: the command-side mirror of {@link canReadPendingStart} (a Stop). */
  canCommandPendingStart(
    owner: PendingStartOwner,
    userId: string | undefined,
    tenantExecutionContext: TenantExecutionContext | undefined,
  ): boolean {
    if (userId === undefined) return true;
    if (this.deps.requireTenantExecutionContext?.()) {
      const tenant = this.deps.validateRecoveredTenantExecutionContext?.(
        owner.tenantExecutionContext,
      );
      return (
        tenant !== undefined &&
        tenantExecutionContext !== undefined &&
        tenant.tenantId === tenantExecutionContext.tenantId &&
        owner.userId === userId
      );
    }
    return (
      owner.userId === userId ||
      this.deps.personalConversationAccess?.canRead(userId, owner.userId) ===
        true
    );
  }

  /** Validate the persisted binding with the runtime's trusted registry seam. */
  private validStoredTenantExecutionContext(
    threadId: string,
  ): TenantExecutionContext | undefined {
    const candidate = this.tenantContexts.get(threadId);
    // A hosted service without this validator is misconfigured. Failing
    // closed here prevents an in-memory or syntactically-shaped binding from
    // bypassing registry membership checks.
    if (!this.deps.validateRecoveredTenantExecutionContext) return undefined;
    return this.deps.validateRecoveredTenantExecutionContext(candidate);
  }

  /**
   * Populate the private tenant binding index while a persistence scan is
   * already in progress. Live SSE authorization then remains O(1), like the
   * owner cache, rather than performing a `readSessions().find()` per event.
   */
  hydratePersistedTenantContexts(sessions: readonly ProviderSession[]): void {
    for (const session of sessions) {
      // Listing sessions rehydrates these bindings while transcript reads run.
      if (
        isDeepStrictEqual(
          this.tenantContexts.get(session.threadId),
          session.tenantExecutionContext,
        )
      )
        continue;
      this.readGeneration = {};
      if (session.tenantExecutionContext) {
        this.tenantContexts.set(
          session.threadId,
          Object.freeze({ ...session.tenantExecutionContext }),
        );
      } else {
        this.tenantContexts.delete(session.threadId);
      }
    }
  }

  /**
   * Command-side adoption does not mint a public authority. It reuses the
   * exact tenant/owner policy inputs that dispatch already owns.
   */
  canReadSessionForCommand(
    threadId: string,
    userId: string | undefined,
    tenantExecutionContext: TenantExecutionContext | undefined,
  ): boolean {
    if (this.deps.requireTenantExecutionContext?.()) {
      // Command dispatch is not the live SSE hot path. Hydrate the private
      // binding index before its first command-side authorization decision so
      // a freshly constructed service cannot mistake a valid persisted source
      // for an unbound one.
      this.hydratePersistedTenantContexts(
        this.deps.eventStore?.readSessions() ?? [],
      );
      const persisted = this.validStoredTenantExecutionContext(threadId);
      if (
        !tenantExecutionContext ||
        !persisted ||
        persisted.tenantId !== tenantExecutionContext.tenantId
      ) {
        return false;
      }
      const ownerUserId = this.commandOwnerUserId(threadId);
      return ownerUserId !== undefined && ownerUserId === userId;
    }
    // Internal commands (no caller) keep their existing reach.
    if (userId === undefined) return true;
    const ownerUserId = this.commandOwnerUserId(threadId);
    if (ownerUserId === undefined) return false;
    return (
      ownerUserId === userId ||
      sameStation(ownerUserId, userId) ||
      this.deps.personalConversationAccess?.canRead(userId, ownerUserId) ===
        true
    );
  }

  /**
   * Authority model v2 (RD-7): may this caller CHANGE the Session (send,
   * steer, stop, discard, adopt, retire)? Reading never gives that right:
   *
   * - its owner may;
   * - the operator with full standing may change every Session they may
   *   read, as the Station's owner (what they do is recorded as theirs);
   * - everybody else (another person, an agent acting for one, another
   *   Station, the operator through a narrowed device) only their own.
   *
   * - and the owner writes nothing in a chat with a part that is somebody
   *   else's ({@link ownerWritesInSomebodyElses}).
   *
   * Answering a request is decided by its own check, and ending or tidying up
   * by {@link canEndSessionForCommand}, not here.
   */
  canChangeSessionForCommand(
    threadId: string,
    userId: string | undefined,
    tenantExecutionContext: TenantExecutionContext | undefined,
    narrowed = false,
  ): boolean {
    return (
      this.canEndSessionForCommand(
        threadId,
        userId,
        tenantExecutionContext,
        narrowed,
      ) && !this.ownerWritesInSomebodyElses(threadId, userId)
    );
  }

  /**
   * Whether `userId` is the Station's owner and a part of this Session's chat
   * is somebody else's. A chat goes on in new Sessions, each with the owner it
   * was started for, and what is written goes on from all of them. Only an
   * answer the owner gave counts (`isSomebodyElses`), asked again each time: a
   * part nobody was asked about, or that names nobody, changes nothing.
   */
  ownerWritesInSomebodyElses(
    threadId: string,
    userId: string | undefined,
  ): boolean {
    if (
      userId === undefined ||
      this.deps.requireTenantExecutionContext?.() ||
      !isOperatorOwner(userId)
    )
      return false;
    const store = this.deps.eventStore;
    const conversationId =
      store?.conversationForSession?.(threadId)?.conversationId ?? threadId;
    const asked = new Set<string>();
    for (const sessionId of new Set([
      threadId,
      ...(store?.conversationSessions?.(conversationId) ?? []).map(
        (linked) => linked.sessionId,
      ),
    ])) {
      const owner = this.sessionOwnRecordedOwnerId(sessionId);
      if (owner === undefined || asked.has(owner)) continue;
      if (isSomebodyElses(owner)) return true;
      asked.add(owner);
    }
    return false;
  }

  /**
   * The change rule for what ends or tidies up, never starts a turn and never
   * gives the Agent words: stopping, discarding, deleting, naming, looking at
   * a diff, settling a worktree. The owner keeps it where they may no longer
   * write. Anything else asks {@link canChangeSessionForCommand}.
   */
  canEndSessionForCommand(
    threadId: string,
    userId: string | undefined,
    tenantExecutionContext: TenantExecutionContext | undefined,
    narrowed = false,
  ): boolean {
    if (this.deps.requireTenantExecutionContext?.())
      return this.canReadSessionForCommand(
        threadId,
        userId,
        tenantExecutionContext,
      );
    if (userId === undefined) return true;
    const ownerUserId = this.commandOwnerUserId(threadId);
    if (ownerUserId === undefined) return false;
    if (sameOwner(ownerUserId, userId)) return true;
    return (
      isOperatorWithFullStanding(userId, narrowed) &&
      this.deps.personalConversationAccess?.canRead(userId, ownerUserId) ===
        true
    );
  }

  /** The durable owner, else a pending start's stamped owner (`startOwners`). */
  commandOwnerUserId(threadId: string): string | undefined {
    return this.sessionOwnerUserId(threadId) ?? this.startOwners.get(threadId);
  }

  /**
   * Resolves the private identity that a completion notification may use to
   * check stream presence. Hosted sessions require both a resolved owner and
   * their registry-valid persisted tenant binding; an incomplete binding is
   * never allowed to borrow another tenant's same-user presence. An ownerless
   * session has no subject in either mode: nobody may read it, so there is
   * nobody to notify about it.
   */
  resolveSessionPresenceSubject(
    threadId: string,
  ): OrchestrationStreamPresenceSubject | undefined {
    const ownerUserId = this.sessionOwnerUserId(threadId);
    if (!ownerUserId) return undefined;
    const hosted = this.deps.requireTenantExecutionContext?.() === true;
    if (!hosted) {
      return orchestrationStreamPresenceSubjectForSession(ownerUserId);
    }
    const tenantExecutionContext =
      this.validStoredTenantExecutionContext(threadId);
    return tenantExecutionContext
      ? orchestrationStreamPresenceSubjectForSession(
          ownerUserId,
          tenantExecutionContext,
        )
      : undefined;
  }
}
