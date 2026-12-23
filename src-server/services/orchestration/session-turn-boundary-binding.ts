import type { TurnClaim } from '@kontourai/monument';
import type {
  RecoveryLedgerProcessIdentity,
  RecoveryOwner,
} from '@kontourai/monument/recovery';
import {
  type BoundaryTerminal,
  createSessionTurnBoundaryAuthority as createAuthority,
  createInMemorySessionTurnBoundaryAuthority as createMemoryAuthority,
  ORCHESTRATION_SHUTDOWN_EXIT_REASON,
  type SessionTurnBoundaryAuthority as PortableAuthority,
  type SessionTurnBoundaryClaim as PortableClaim,
  type SessionTurnBoundaryCoordinator as PortableCoordinator,
  type SessionStartBoundaryClaim,
  SHUTDOWN_RETAINED_BOUNDARIES,
} from '@kontourai/monument/session-boundary';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import { SESSION_START_HELD_CODE } from '@kontourai/station-contracts/orchestration';
import {
  PROVIDER_FAILURE_RETRYABLE,
  type ProviderFailure,
  SESSION_START_INDETERMINATE_CODE,
} from '@kontourai/station-contracts/provider-failure';
import {
  type CanonicalRuntimeEvent,
  isDeferredRetriableTurnError,
} from '@kontourai/station-contracts/runtime-events';
import { SessionStartRefusedError } from '../../providers/adapter-shape.js';
import type { CapturedTurnIntent } from './prepared-turn-intent.js';

export { SESSION_START_INDETERMINATE_CODE } from '@kontourai/station-contracts/provider-failure';

export type SessionTurnBoundaryCoordinator = PortableCoordinator<
  CapturedTurnIntent,
  TurnClaim
>;
export type SessionTurnBoundaryClaim = PortableClaim<
  CapturedTurnIntent,
  TurnClaim
>;
export type SessionTurnBoundaryAuthority = PortableAuthority<
  CapturedTurnIntent,
  TurnClaim,
  CanonicalRuntimeEvent
>;

function terminalFromEvent(
  event: CanonicalRuntimeEvent,
): BoundaryTerminal | undefined {
  if (
    event.method !== 'turn.completed' &&
    event.method !== 'turn.aborted' &&
    event.method !== 'runtime.error' &&
    event.method !== 'session.exited'
  )
    return undefined;
  // Settlement owns this refusal. The diagnostic cannot retire an invocation.
  if (
    event.method === 'runtime.error' &&
    event.code === MODEL_PROVIDER_AMBIGUOUS_CODE &&
    event.failurePhase === 'refused'
  )
    return;
  const retire = !(
    (event.method === 'runtime.error' &&
      (event.code === SESSION_START_INDETERMINATE_CODE ||
        isDeferredRetriableTurnError(event))) ||
    (event.method === 'turn.aborted' && event.recoveryTerminal === true)
  );
  if (!retire && event.invocationId === undefined) return undefined;
  const turnId = 'turnId' in event ? event.turnId : undefined;
  return {
    threadId: event.threadId,
    retire,
    ...(typeof turnId === 'string' ? { providerTurnId: turnId } : {}),
    ...(event.invocationId === undefined
      ? {}
      : { invocationId: event.invocationId }),
    sessionTerminal:
      event.method === 'session.exited' ||
      (event.method === 'runtime.error' &&
        typeof turnId !== 'string' &&
        event.invocationId === undefined),
    terminalCreatedAt: event.createdAt,
    terminalEventId: event.eventId,
    ...(event.method === 'session.exited' &&
    event.reason === ORCHESTRATION_SHUTDOWN_EXIT_REASON
      ? { retain: SHUTDOWN_RETAINED_BOUNDARIES }
      : {}),
  };
}

export function createSessionTurnBoundaryAuthority(options: {
  coordinator: SessionTurnBoundaryCoordinator;
  owner: RecoveryOwner;
  processIdentity: RecoveryLedgerProcessIdentity;
}): SessionTurnBoundaryAuthority {
  return createAuthority({ ...options, terminalFromEvent });
}

export function createInMemorySessionTurnBoundaryAuthority(): SessionTurnBoundaryAuthority {
  return createMemoryAuthority<
    CapturedTurnIntent,
    TurnClaim,
    CanonicalRuntimeEvent
  >(terminalFromEvent);
}

/** Terminate an engine message so the explanation that follows reads as its own sentence. */
function sentence(message: string): string {
  const trimmed = message.trim();
  if (!trimmed) return '';
  return /[.!?]$/.test(trimmed) ? `${trimmed} ` : `${trimmed}. `;
}

const SESSION_START_HELD =
  "Station couldn't confirm that this chat's agent stopped after it failed to start. Your message wasn't sent.";

const START_MAY_HAVE_COMPLETED =
  'Provider session creation may have completed. Inspect the session before retrying.';

export class SessionStartIndeterminateError
  extends Error
  implements ProviderFailure
{
  readonly kind = 'indeterminate';
  readonly failurePhase = 'indeterminate';
  get retryable(): boolean {
    return PROVIDER_FAILURE_RETRYABLE[this.kind];
  }
  readonly code = SESSION_START_INDETERMINATE_CODE;
  constructor(cause?: unknown, reportedMessage?: string) {
    super(
      reportedMessage ??
        `${cause instanceof Error ? sentence(cause.message) : ''}${START_MAY_HAVE_COMPLETED}`,
      { cause },
    );
    this.name = 'SessionStartIndeterminateError';
  }
}

/** The held refusal, led by the engine's own failure when it is known. */
export function sessionStartHeldMessage(failure: string): string {
  const cause = failure
    .replace(START_MAY_HAVE_COMPLETED, '')
    .replace(SESSION_START_HELD, '')
    .trim();
  return `${sentence(cause)}${SESSION_START_HELD}`;
}

/**
 * The refusal of a start because an earlier one of this Session failed and
 * what it launched may still be running. Nothing was started or sent.
 */
export class SessionStartHeldError extends Error {
  readonly code = SESSION_START_HELD_CODE;
  constructor() {
    super(SESSION_START_HELD);
    this.name = 'SessionStartHeldError';
  }
}

const SESSION_START_ADMISSION_REFUSED =
  'Session start admission is unavailable; no provider call was made.';

/** Invoke only after policy/resource admission; retain uncertainty across restart. */
export async function runSessionStartWithBoundary<T>(
  authority: SessionTurnBoundaryAuthority,
  threadId: string,
  invoke: () => Promise<T>,
  admission?: SessionStartBoundaryClaim,
): Promise<T> {
  if (admission && admission.threadId !== threadId)
    throw new Error(
      'Session start admission does not match the requested session.',
    );
  const owned = admission
    ? { kind: 'owner' as const, claim: admission }
    : authority.claimSessionStart(threadId, new Date().toISOString());
  if (owned.kind !== 'owner') {
    const start = authority.heldSessionStart?.(threadId);
    if (start?.kind === 'available' && start.held)
      throw new SessionStartHeldError();
    throw new Error(SESSION_START_ADMISSION_REFUSED);
  }
  if (
    owned.claim.beginInvocation(new Date().toISOString()).kind !== 'applied'
  ) {
    owned.claim.indeterminate(new Date().toISOString());
    throw new Error(SESSION_START_ADMISSION_REFUSED);
  }
  let result: T;
  try {
    result = await invoke();
  } catch (error) {
    // A definitive refusal settles the start: the thread is not fenced behind
    // an inspection that has nothing to find. Anything the claim cannot confirm
    // releasing stays the conservative indeterminate start.
    if (
      error instanceof SessionStartRefusedError &&
      owned.claim.refused?.().kind === 'applied'
    )
      throw error;
    owned.claim.indeterminate(new Date().toISOString());
    throw new SessionStartIndeterminateError(error);
  }
  if (owned.claim.started().kind !== 'applied')
    throw new SessionStartIndeterminateError();
  return result;
}
