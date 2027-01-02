import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { knowledgeRootIncarnationKey } from '@kontourai/station-shared/knowledge-root-identity';
import { sameOwner } from '../services/identity/operator-owner.js';
import type { MemoryWorkspaceCoordinate } from './memory-file-anchors.js';
import type { MemoryProject, MemoryReviewService } from './memory-review.js';
import type { MemoryRootManager } from './memory-root.js';

export interface MemoryBriefProviderDeps {
  manager: Pick<MemoryRootManager, 'findRoot'>;
  review: Pick<MemoryReviewService, 'brief'>;
  enabled: () => boolean;
  /** The person asking, derived from the request, or none. */
  authority: (request: Request) => SessionReadAuthority | undefined;
  isRequestCurrent: (request: Request) => boolean;
  sessionProject?: (
    owner: string,
    sessionId: string,
  ) => MemoryProject | undefined;
  sessionAllowsRead?: (owner: string, conversationId: string) => boolean;
  mayReadRoot: (request: Request, root: KnowledgeStoreRoot) => Promise<boolean>;
  guardReadResponse: (
    request: Request,
    roots: readonly KnowledgeStoreRoot[],
    response: Response,
  ) => Promise<Response>;
}

/**
 * The brief for a new session's first turn. It takes the same steps as the
 * brief route: derive the person from the request, find only their root,
 * check they may read it, and let the delivery guard have the last word.
 * Anything short of all of that is no brief, never someone else's memory.
 */
/**
 * How a brief's turn ended. The caller reports exactly one of these:
 * `delivered` when the agent is actually invoked with the brief in its input,
 * `abandoned` when the turn ends first for any other reason (a refusal, a
 * replayed turn, an error). Until then the conversation is only reserved.
 */
export interface MemoryBriefDelivery {
  delivered(): void;
  abandoned(): void;
}

export interface MemoryBrief extends MemoryBriefDelivery {
  text: string | null;
  entries: number;
  /** Reopen the root and recheck the reviewed text before committing the turn. */
  recheck(): Promise<boolean>;
  /** Synchronous last check inside the actual send, after admission. */
  isCurrent(): boolean;
}

export interface MemoryBriefSession {
  /** Undefined for direct callers. Null when the relay has no recorded owner. */
  relayOwner?: string | null;
  conversationId?: string;
  workspace?: MemoryWorkspaceCoordinate;
}

type ReadMemoryBrief = (
  session: MemoryBriefSession,
) => Promise<MemoryBrief | null>;

interface TurnMemoryRequest {
  read?: ReadMemoryBrief;
  sending?: (id: string, owner: string, input: string) => void;
}

const memoryBriefRequest = new AsyncLocalStorage<TurnMemoryRequest>();

export function markFreshMemoryTurn(id: string, owner: string, input: string) {
  memoryBriefRequest.getStore()?.sending?.(id, owner, input);
}

export async function withMemoryBriefRequest<T>(
  read: ReadMemoryBrief,
  run: () => Promise<T>,
  capture?: {
    sending: NonNullable<TurnMemoryRequest['sending']>;
    accepted(result: unknown): Promise<void>;
  },
): Promise<T> {
  const turn: TurnMemoryRequest = { read, sending: capture?.sending };
  let result: T;
  try {
    result = await memoryBriefRequest.run(turn, run);
  } finally {
    turn.read = undefined;
    turn.sending = undefined;
  }
  try {
    await capture?.accepted(result);
  } catch {
    // The chat was already accepted. A declined proposal must never cause a resend.
  }
  return result;
}

export function pendingExternalMemoryBrief(
  session: MemoryBriefSession,
): Promise<MemoryBrief | null> | undefined {
  return memoryBriefRequest.getStore()?.read?.(session);
}

export function privateMemoryAccess(
  deps: Omit<MemoryBriefProviderDeps, 'review'>,
  request: Request,
  relayOwner?: string | null,
) {
  const isCurrent = () =>
    deps.enabled() && !request.signal.aborted && deps.isRequestCurrent(request);
  if (!isCurrent()) return null;
  const scope = deps.authority(request);
  if (
    scope?.mode !== 'personal' ||
    relayOwner === null ||
    (relayOwner !== undefined && !sameOwner(relayOwner, scope.userId))
  )
    return null;
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('Private memory authority ended.');
  };
  return {
    scope,
    isCurrent,
    async read<T>(
      serve: (
        scope: SessionReadAuthority,
        root: KnowledgeStoreRoot,
        assertCurrent: () => void,
      ) => Promise<T>,
    ) {
      const root = await deps.manager.findRoot(scope, assertCurrent);
      if (!root || !(await deps.mayReadRoot(request, root))) return null;
      const result = await serve(scope, root, assertCurrent);
      const guarded = await deps.guardReadResponse(
        request,
        [root],
        new Response(null, { status: 200 }),
      );
      return guarded.ok && isCurrent() ? result : null;
    },
  };
}

export function createMemoryBriefProvider(
  deps: MemoryBriefProviderDeps & {
    /** Most turns that may hold a reservation at once. Default 1000. */
    maxInFlight?: number;
  },
) {
  // A conversation is briefed once. Station's relay sends every turn as plain
  // text, so "first turn" cannot be read from the message; it is the first time
  // this person's conversation gets a brief to the model. A restart forgets, and
  // briefs a long-running conversation once more, still as labelled background.
  //
  // `done`: briefed (or nothing to brief). `reserved`: one turn holds the brief
  // until it reports `delivered` or `abandoned`. Every turn reports, on every path
  // (the route's `finally` and the stream's), so there is no timeout: a timeout
  // would let a second turn take the brief while the first still carries it. Each
  // reservation has its own owner token, so a late or repeated report from a turn
  // can never release another turn's reservation. Keys are hashes, so a long
  // caller-chosen id costs a fixed 64 characters, and `reserved` holds only turns
  // in flight.
  const done = new Set<string>();
  const reserved = new Map<string, symbol>();
  const MAX_REMEMBERED = 5000;
  // Turns that can hold a reservation at once. Past it a turn simply gets no brief.
  const MAX_IN_FLIGHT = deps.maxInFlight ?? 1000;
  const keyOf = (userId: string, conversationId: string) =>
    createHash('sha256')
      .update(`${userId}\u0000${conversationId}`)
      .digest('hex');
  const finish = (key: string, owner: symbol) => {
    if (reserved.get(key) !== owner) return;
    reserved.delete(key);
    done.add(key);
    if (done.size > MAX_REMEMBERED) {
      const oldest = done.values().next().value;
      if (oldest !== undefined) done.delete(oldest);
    }
  };
  const release = (key: string, owner: symbol) => {
    if (reserved.get(key) === owner) reserved.delete(key);
  };
  return async (
    request: Request,
    session: MemoryBriefSession = {},
  ): Promise<MemoryBrief | null> => {
    const access = privateMemoryAccess(deps, request, session.relayOwner);
    if (!access) return null;
    const { scope } = access;
    // A direct chat request can supply a conversation ID in its body. Only
    // the relay can identify the actual Session receiving Project context.
    const readProject = () =>
      sameOwner(session.relayOwner ?? undefined, scope.userId) &&
      session.conversationId
        ? deps.sessionProject?.(scope.userId, session.conversationId)
        : undefined;
    const project = readProject();
    const isCurrent = () => {
      try {
        const current = deps.authority(request);
        const fresh = project && readProject();
        return (
          access.isCurrent() &&
          current?.mode === 'personal' &&
          current.userId === scope.userId &&
          (!project ||
            (fresh?.projectId === project.projectId &&
              fresh.projectSlug === project.projectSlug)) &&
          (session.conversationId === undefined ||
            !deps.sessionAllowsRead ||
            deps.sessionAllowsRead(scope.userId, session.conversationId) ===
              true)
        );
      } catch {
        return false;
      }
    };
    if (!isCurrent()) return null;
    const key = session.conversationId
      ? keyOf(scope.userId, session.conversationId)
      : undefined;
    const owner = Symbol('memory-brief');
    let onAbort: (() => void) | undefined;
    if (key) {
      if (
        done.has(key) ||
        reserved.has(key) ||
        reserved.size >= MAX_IN_FLIGHT ||
        request.signal.aborted
      )
        return null;
      reserved.set(key, owner);
      // A client that goes away stops holding the brief at once, even while the work
      // it started is still waiting on something. A report that arrives later from
      // that turn finds it no longer owns the reservation and changes nothing, and an
      // aborted turn never invokes the agent.
      onAbort = () => release(key, owner);
      request.signal.addEventListener('abort', onAbort, { once: true });
    }
    let handedOff = false;
    try {
      const read = () =>
        access.read(async (owner, root, assertCurrent) => ({
          root: knowledgeRootIncarnationKey(root),
          brief: await deps.review.brief(owner, root, assertCurrent, {
            sessionProject: project ?? null,
            workspace: session.workspace,
          }),
        }));
      const initial = await read();
      if (!initial || !isCurrent()) return null;
      const { brief } = initial;
      if (!brief.text) {
        if (key) finish(key, owner);
        if (onAbort) request.signal.removeEventListener('abort', onAbort);
        return {
          text: null,
          entries: 0,
          recheck: async () => false,
          isCurrent,
          delivered: () => {},
          abandoned: () => {},
        };
      }
      handedOff = true;
      return {
        text: brief.text,
        entries: brief.entries.length,
        isCurrent,
        async recheck() {
          if (!isCurrent() || (key && reserved.get(key) !== owner))
            return false;
          try {
            const fresh = await read();
            return (
              fresh?.root === initial.root &&
              fresh.brief.text === brief.text &&
              (!key || reserved.get(key) === owner) &&
              isCurrent()
            );
          } catch {
            // The chat can proceed without private context.
            return false;
          }
        },
        delivered: () => {
          if (key) finish(key, owner);
          if (onAbort) request.signal.removeEventListener('abort', onAbort);
        },
        // After delivery this changes nothing: the conversation stays briefed.
        abandoned: () => {
          if (key) release(key, owner);
          if (onAbort) request.signal.removeEventListener('abort', onAbort);
        },
      };
    } finally {
      if (key && !handedOff) {
        release(key, owner);
        if (onAbort) request.signal.removeEventListener('abort', onAbort);
      }
    }
  };
}
