import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { MemoryWorkspaceCoordinate } from './memory-file-anchors.js';
import type { MemoryReviewService } from './memory-review.js';
import type { MemoryRootManager } from './memory-root.js';

export interface MemoryBriefProviderDeps {
  manager: Pick<MemoryRootManager, 'findRoot'>;
  review: Pick<MemoryReviewService, 'brief' | 'withBriefSnapshot'>;
  enabled: () => boolean;
  /** The person asking, derived from the request, or none. */
  authority: (request: Request) => SessionReadAuthority | undefined;
  isRequestCurrent: (request: Request) => boolean;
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
  invokeIfCurrent<T>(
    invoke: () => Promise<T>,
  ): Promise<{ current: true; result: T } | { current: false }>;
}

export interface MemoryBrief extends MemoryBriefDelivery {
  text: string | null;
  entries: number;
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

const memoryBriefRequest = new AsyncLocalStorage<ReadMemoryBrief>();

export async function withMemoryBriefRequest<T>(
  read: ReadMemoryBrief,
  run: () => Promise<T>,
): Promise<T> {
  let readForTurn: ReadMemoryBrief | undefined = read;
  try {
    return await memoryBriefRequest.run(
      (session) => readForTurn?.(session) ?? Promise.resolve(null),
      run,
    );
  } finally {
    readForTurn = undefined;
  }
}

export function pendingExternalMemoryBrief(
  session: MemoryBriefSession,
): Promise<MemoryBrief | null> | undefined {
  return memoryBriefRequest.getStore()?.(session);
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
    (relayOwner !== undefined && relayOwner !== scope.userId)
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
    const { scope, isCurrent } = access;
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
      const snapshot = await access.read(async (scope, root, assertCurrent) => {
        const readDigest = () =>
          deps.review.withBriefSnapshot(
            scope,
            root,
            assertCurrent,
            async (digest) => digest,
          );
        const before = await readDigest();
        const brief = await deps.review.brief(scope, root, assertCurrent, {
          workspace: session.workspace,
        });
        const after = await readDigest();
        return before === after
          ? { brief, scope, root, assertCurrent, after }
          : null;
      });
      if (!snapshot || !isCurrent()) return null;
      const { brief, scope, root, assertCurrent, after } = snapshot;
      if (!brief.text) {
        if (key) finish(key, owner);
        if (onAbort) request.signal.removeEventListener('abort', onAbort);
        return {
          text: null,
          entries: 0,
          isCurrent,
          delivered: () => {},
          abandoned: () => {},
          invokeIfCurrent: async (invoke) => ({
            current: true,
            result: await invoke(),
          }),
        };
      }
      handedOff = true;
      return {
        text: brief.text,
        entries: brief.entries.length,
        isCurrent,
        invokeIfCurrent: (invoke) =>
          deps.review.withBriefSnapshot(
            scope,
            root,
            assertCurrent,
            async (digest) =>
              digest === after && isCurrent()
                ? { current: true as const, result: await invoke() }
                : { current: false as const },
          ),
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
