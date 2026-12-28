/**
 * Shared registry for pending tool approval requests.
 * Used by both VoltAgent elicitation and ACP permission requests.
 */

import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import {
  type ApprovalStatus,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import {
  isHostedSessionReadAuthority,
  type SessionReadAuthority,
  type TenantExecutionContext,
} from '@kontourai/station-contracts/tenancy';
import { MS_PER_MINUTE } from '@kontourai/station-contracts/time';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { approvalDuration, approvalOps } from '../../telemetry/metrics.js';
import { isOperatorOwner } from '../identity/operator-owner.js';
import type { EventBus } from '../orchestration/event-bus.js';
import {
  SOMEBODY_ELSES_PART_APPROVAL_COPY,
  SomebodyElsesPartError,
} from '../orchestration/somebody-elses-part.js';

interface ApprovalRequestMetadata {
  agentName?: string;
  agentSlug?: string;
  conversationId?: string;
  conversationTitle?: string;
  description?: string;
  guardianReason?: string;
  /**
   * #2589: the orchestration thread whose `request.opened` republishes this
   * approval (a Station-agent relay turn; stream-orchestrator.ts). Equal to
   * `conversationId` when set. Marks the approval as already on the
   * agent-activity card.
   */
  orchestrationThreadId?: string;
  purpose?: string;
  server?: string | null;
  source: 'acp' | 'runtime';
  title: string;
  tool?: string;
  toolName?: string;
}

interface ApprovalRegisterOptions {
  /**
   * Private, server-owned context for a registry approval. It is deliberately
   * never copied into lifecycle events or notification metadata.
   */
  authority?: SessionReadAuthority;
  metadata?: ApprovalRequestMetadata;
  /** Explicit backing session; never infer this from public event consumers. */
  sessionId?: string;
  timeoutMs?: number;
  requiresAnswer?: true;
}

// Lifecycle frames can carry the session identity needed for hosted SSE even
// when a programmatic registry caller supplied only `sessionId`, rather than
// a complete UI-facing approval metadata object.
type ApprovalLifecycleMetadata = Partial<ApprovalRequestMetadata>;

interface ApprovalBinding {
  /** The Station-owned session that admitted this hosted approval. */
  sessionId: string;
  tenantExecutionContext: TenantExecutionContext;
}

/**
 * Private runtime callbacks. Route composition installs them after the
 * registry is bootstrapped, before hosted approvals can be registered.
 */
interface HostedApprovalAuthorization {
  /** Runtime composition declares when tenant-safe binding is required. */
  isHosted: () => boolean;
  /** Validates a session binding before a hosted approval is registered. */
  resolveSessionTenant: (
    sessionId: string,
  ) => TenantExecutionContext | undefined;
  /** Reauthorizes a bound session at every hosted approval read/resolve. */
  canReadSession: (
    sessionId: string,
    authority: SessionReadAuthority,
  ) => boolean;
  /**
   * Personal mode: whether Station knows whose chat this id is. A frame whose
   * chat it does not know (an agent's own conversation id, or an earlier
   * version's chat stored without its owner) is treated as naming no chat.
   * Absent: every id is taken as a Session's.
   */
  isKnownSession?: (sessionId: string) => boolean;
  /**
   * Personal: whether a reader of `sessionId` may also answer its approvals
   * (the chat's owner, or a Project role with `approve`). Absent: only the
   * Station owner answers.
   */
  mayAnswerFor?: (
    sessionId: string,
    authority: SessionReadAuthority,
  ) => boolean;
  /** Personal: whether nothing is approved in this chat (declining is). */
  approvesNothing?: (sessionId: string) => boolean;
}

/**
 * How a pending approval finished — the same vocabulary the registry already
 * emits on {@link SERVER_EVENTS.APPROVAL_RESOLVED}, plus the one ending that
 * emits nothing because nobody was ever asked: a hosted registration refused
 * for want of a validated session binding.
 *
 * This exists because the boolean `register()` returns cannot tell a person
 * saying no from a person never answering. Both arrive as `false`, and a
 * caller reporting that to a user has to describe two situations with two
 * different next actions ("someone rejected this" / "nobody was there") in
 * one sentence. The registry knows which it was — it already logs and emits
 * the difference — so the difference now survives to the caller.
 */
export type ApprovalOutcome = ApprovalStatus | 'unbound';

interface PendingApproval {
  binding?: ApprovalBinding;
  metadata?: ApprovalLifecycleMetadata;
  resolve: (outcome: ApprovalOutcome, answer?: unknown) => void;
  reject: (error: Error) => void;
  createdAt: number;
}

export class ApprovalRegistry {
  private pending = new Map<string, PendingApproval>();
  private logger: any;
  private eventBus?: EventBus;

  constructor(
    logger: any,
    options?: {
      eventBus?: EventBus;
    } & Partial<HostedApprovalAuthorization>,
  ) {
    this.logger = logger;
    this.eventBus = options?.eventBus;
    if (
      options?.isHosted &&
      options.resolveSessionTenant &&
      options.canReadSession
    ) {
      this.setHostedAuthorization({
        isHosted: options.isHosted,
        resolveSessionTenant: options.resolveSessionTenant,
        canReadSession: options.canReadSession,
      });
    }
  }

  private hostedAuthorization?: HostedApprovalAuthorization;

  /**
   * Installs the request/session authority bridge after runtime bootstrap.
   * This changes no pending binding and never stores tenant data in events.
   */
  setHostedAuthorization(options: HostedApprovalAuthorization): void {
    this.hostedAuthorization = options;
  }

  /**
   * Register a pending approval and wait for resolution.
   * Returns a Promise<boolean> that resolves when the user responds.
   *
   * Use {@link registerForOutcome} instead when the caller has to tell the
   * user why the call did not run: this boolean deliberately keeps the
   * gate-shaped contract its callers want, and collapses every non-approval
   * into `false`.
   */
  register(
    approvalId: string,
    options: ApprovalRegisterOptions | number = MS_PER_MINUTE,
  ): Promise<boolean> {
    return this.registerForOutcome(approvalId, options).then(
      (outcome) => outcome === 'approved',
    );
  }

  /**
   * Register a pending approval and wait for its {@link ApprovalOutcome} —
   * the same wait as {@link register}, without discarding which ending it was.
   */
  registerForOutcome(
    approvalId: string,
    options: ApprovalRegisterOptions | number = MS_PER_MINUTE,
  ): Promise<ApprovalOutcome> {
    return this.registerForAnswer(approvalId, options).then(
      ({ outcome }) => outcome,
    );
  }

  /**
   * #3284: the same wait, keeping the data a request carries back with its
   * decision (an MCP elicitation's form answer). `answer` is whatever the
   * settling caller passed to {@link resolve}; a timeout, `cancel` or
   * `cancelAll` carries none. Callers validate it — the registry does not.
   */
  registerForAnswer(
    approvalId: string,
    options: ApprovalRegisterOptions | number = MS_PER_MINUTE,
  ): Promise<{ outcome: ApprovalOutcome; answer?: unknown }> {
    const timeoutMs =
      typeof options === 'number'
        ? options
        : (options.timeoutMs ?? MS_PER_MINUTE);
    const metadata = typeof options === 'number' ? undefined : options.metadata;
    const binding =
      typeof options === 'number' ? undefined : this.bindApproval(options);

    // A registry approval has no durable public row of its own. In hosted
    // mode it must therefore be anchored to a session validated by runtime
    // composition, or to request authority already minted by ingress. Do not
    // emit an opened event for an unbound request: even its id is a disclosure.
    if (this.hostedAuthorization?.isHosted() === true && !binding) {
      this.logger.warn('[ApprovalRegistry] Rejected unbound hosted approval', {
        approvalId,
      });
      return Promise.resolve({ outcome: 'unbound' });
    }

    // In hosted mode, bind the public lifecycle frame to precisely the
    // immutable session that admission validated. This is intentionally not
    // tenant data: the event route reauthorizes this session for its current
    // request authority, including after the pending entry is deleted.
    const eventMetadata: ApprovalLifecycleMetadata | undefined = binding
      ? { ...metadata, conversationId: binding.sessionId }
      : metadata;

    return new Promise<{ outcome: ApprovalOutcome; answer?: unknown }>(
      (resolve, reject) => {
        const timeout = setTimeout(() => {
          const entry = this.pending.get(approvalId);
          if (entry) {
            this.pending.delete(approvalId);
            this.logger.warn('[ApprovalRegistry] Timeout', { approvalId });
            // One value for both the emitted lifecycle status and the awaited
            // outcome, so the event and the caller can never disagree.
            const outcome: ApprovalOutcome = 'expired';
            this.emitResolved(approvalId, outcome, entry.metadata);
            resolve({ outcome });
          }
        }, timeoutMs);

        const wrappedResolve = (value: ApprovalOutcome, answer?: unknown) => {
          clearTimeout(timeout);
          resolve(
            answer === undefined
              ? { outcome: value }
              : { outcome: value, answer },
          );
        };

        this.pending.set(approvalId, {
          binding,
          metadata: eventMetadata,
          resolve: wrappedResolve,
          reject,
          createdAt: Date.now(),
        });
        approvalOps.add(1, { operation: 'request' });
        this.eventBus?.emit(SERVER_EVENTS.APPROVAL_OPENED, {
          approvalId,
          ...serializeMetadata(eventMetadata),
          allowedDecisions:
            typeof options !== 'number' && options.requiresAnswer
              ? []
              : approvalDecisions(),
        });
      },
    );
  }

  /**
   * Trusted internal settlement seam for an already-admitted pending entry.
   *
   * This is deliberately not an HTTP/public authorization API: external
   * callers must use `resolveAuthorized()` with a freshly minted request
   * authority. Hosted internal callers can settle only an entry carrying the
   * private session binding that was validated at registration time; they
   * cannot supply or select a tenant.
   */
  resolve(
    approvalId: string,
    approved: boolean,
    clientOrigin?: ClientOrigin,
    /** Carried to a {@link registerForAnswer} waiter (#3284). */
    answer?: unknown,
  ): boolean {
    const entry = this.pending.get(approvalId);
    if (!entry || !this.canSettleInternally(entry)) return false;
    return this.settle(approvalId, entry, approved, clientOrigin, answer);
  }

  /**
   * Close one pending request with nobody's decision — the turn that asked
   * was stopped (#3284). Same internal-settlement rule as {@link resolve}.
   */
  cancel(approvalId: string): boolean {
    const entry = this.pending.get(approvalId);
    if (!entry || !this.canSettleInternally(entry)) return false;
    this.pending.delete(approvalId);
    entry.resolve('cancelled');
    this.emitResolved(approvalId, 'cancelled', entry.metadata);
    return true;
  }

  /**
   * Resolve only after checking the same immutable binding used by event and
   * attention consumers. A false result is intentionally indistinguishable
   * from an unknown approval to public callers.
   */
  resolveAuthorized(
    approvalId: string,
    approved: boolean,
    authority?: SessionReadAuthority,
    clientOrigin?: ClientOrigin,
  ): boolean {
    const entry = this.pending.get(approvalId);
    if (
      !entry ||
      !this.canRead(approvalId, authority) ||
      !this.mayAnswer(entry, authority)
    )
      return false;
    if (approved) this.assertApproves(approvalId);
    return this.settle(approvalId, entry, approved, clientOrigin);
  }

  /** Throws the reason when a part of the approval's chat is somebody else's. */
  assertApproves(approvalId: string): void {
    const entry = this.pending.get(approvalId);
    const chat = entry?.binding?.sessionId ?? entry?.metadata?.conversationId;
    if (
      typeof chat === 'string' &&
      this.hostedAuthorization?.approvesNothing?.(chat)
    )
      throw new SomebodyElsesPartError(SOMEBODY_ELSES_PART_APPROVAL_COPY);
  }

  /**
   * Personal: who may answer an approval of a chat. A caller who may read
   * the chat, and is its owner or holds the Project's `approve`; an approval
   * that names no chat Station knows is the Station owner's alone. Anyone
   * else is answered exactly as for an approval that does not exist. With no
   * rule installed (an in-process caller with no request), unchanged.
   */
  private mayAnswer(
    entry: PendingApproval,
    authority: SessionReadAuthority | undefined,
  ): boolean {
    const rules = this.hostedAuthorization;
    if (!rules || rules.isHosted()) return true;
    if (!authority) return false;
    const chat = entry.binding?.sessionId ?? entry.metadata?.conversationId;
    if (
      typeof chat !== 'string' ||
      !chat ||
      rules.isKnownSession?.(chat) === false
    )
      return isOperatorOwner(authority.userId);
    if (rules.canReadSession(chat, authority) !== true) return false;
    return rules.mayAnswerFor
      ? rules.mayAnswerFor(chat, authority)
      : isOperatorOwner(authority.userId);
  }

  isPendingForSession(approvalId: string, sessionId: string): boolean {
    const entry = this.pending.get(approvalId);
    return (
      !!entry &&
      (entry.binding?.sessionId ?? entry.metadata?.conversationId) === sessionId
    );
  }

  has(approvalId: string): boolean {
    return this.pending.has(approvalId);
  }

  /** True only when the approval exists and the caller can read its binding. */
  canRead(approvalId: string, authority?: SessionReadAuthority): boolean {
    const entry = this.pending.get(approvalId);
    if (!entry) return false;
    if (this.hostedAuthorization?.isHosted() !== true) return true;
    if (
      !authority ||
      !isHostedSessionReadAuthority(authority) ||
      !authority.tenantExecutionContext ||
      !entry.binding
    ) {
      return false;
    }
    if (
      entry.binding.tenantExecutionContext.tenantId !==
      authority.tenantExecutionContext.tenantId
    ) {
      return false;
    }
    return (
      this.hostedAuthorization.canReadSession(
        entry.binding.sessionId,
        authority,
      ) === true
    );
  }

  /**
   * Authorizes an emitted lifecycle frame without consulting the pending map.
   * Resolved and timed-out entries are removed before their event is emitted,
   * so hosted SSE must reauthorize the admitted session carried in immutable
   * event metadata rather than retain a settled-entry tombstone.
   */
  canReadEvent(data: unknown, authority?: SessionReadAuthority): boolean {
    const conversationId =
      typeof data === 'object' && data !== null
        ? (data as Record<string, unknown>).conversationId
        : undefined;
    if (this.hostedAuthorization?.isHosted() !== true) {
      // RD-7, personal: a frame about a chat's approval reaches whoever may
      // read that chat (the Session read rule the runtime installs with
      // `setHostedAuthorization`, in personal mode too);
      // a frame that names no chat Station knows is the Station owner's alone. No
      // authority, or no installed rule, reaches no one.
      if (!authority) return false;
      if (
        typeof conversationId === 'string' &&
        conversationId &&
        this.hostedAuthorization?.isKnownSession?.(conversationId) !== false
      )
        return (
          this.hostedAuthorization?.canReadSession(
            conversationId,
            authority,
          ) === true
        );
      return isOperatorOwner(authority.userId);
    }
    if (
      !authority ||
      !isHostedSessionReadAuthority(authority) ||
      !authority.tenantExecutionContext
    ) {
      return false;
    }
    return (
      typeof conversationId === 'string' &&
      this.hostedAuthorization.canReadSession(conversationId, authority) ===
        true
    );
  }

  cancelAll(): number {
    let count = 0;
    for (const [approvalId, entry] of this.pending) {
      entry.resolve('cancelled');
      this.emitResolved(approvalId, 'cancelled', entry.metadata);
      count++;
    }
    this.pending.clear();
    return count;
  }

  /** Generate a unique approval ID */
  static generateId(prefix = 'approval'): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  private emitResolved(
    approvalId: string,
    status: ApprovalStatus,
    metadata?: ApprovalLifecycleMetadata,
    clientOrigin?: ClientOrigin,
  ): void {
    this.eventBus?.emit(SERVER_EVENTS.APPROVAL_RESOLVED, {
      approvalId,
      status,
      ...serializeMetadata(metadata),
      ...(clientOrigin ? { clientOrigin } : {}),
    });
  }

  private canSettleInternally(entry: PendingApproval): boolean {
    // Personal mode preserves the legacy in-process registry contract.
    if (this.hostedAuthorization?.isHosted() !== true) return true;
    // Hosted mode has no tenant-taking internal API. An internal process can
    // settle only a pending request already admitted with a sound session
    // binding; no session-less authority binding is accepted or retained.
    return entry.binding?.sessionId !== undefined;
  }

  private settle(
    approvalId: string,
    entry: PendingApproval,
    approved: boolean,
    clientOrigin?: ClientOrigin,
    answer?: unknown,
  ): boolean {
    const elapsed = Date.now() - entry.createdAt;
    // A settlement is always somebody's decision; only the timeout path above
    // produces an outcome nobody chose.
    const outcome: ApprovalOutcome = approved ? 'approved' : 'denied';
    entry.resolve(outcome, answer);
    this.pending.delete(approvalId);
    approvalOps.add(1, { operation: approved ? 'approve' : 'deny' });
    approvalDuration.record(elapsed, {
      action: approved ? 'approve' : 'deny',
    });
    this.emitResolved(approvalId, outcome, entry.metadata, clientOrigin);
    this.logger.info('[ApprovalRegistry] Resolved', { approvalId, approved });
    return true;
  }

  private bindApproval(
    options: ApprovalRegisterOptions,
  ): ApprovalBinding | undefined {
    const sessionId = options.sessionId ?? options.metadata?.conversationId;
    if (!sessionId) return undefined;
    const tenantExecutionContext =
      this.hostedAuthorization?.resolveSessionTenant(sessionId);
    if (tenantExecutionContext) return { sessionId, tenantExecutionContext };
    return undefined;
  }
}

function serializeMetadata(
  metadata?: ApprovalLifecycleMetadata,
): Record<string, string> {
  if (!metadata) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(metadata).flatMap(([key, value]) =>
      value == null ? [] : [[key, String(value)]],
    ),
  );
}
