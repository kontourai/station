/**
 * #3161: a pull request or a file an EXTERNAL engine (Claude Code, Codex, an
 * ACP agent) declares through the `declare_pull_request` and `declare_file`
 * Station Control tools.
 *
 * Station's own engine declares an output with a native tool call whose
 * authority is a grant bound to its turn (`native-output-turn-grant.ts`). An
 * external engine has no such call, so this is the second admission
 * authority: the SAME grant authority and declaration operation, instantiated
 * for Station Control. The authority is the verified caller's own session and
 * that session's active turn, never a model argument, and the call id is
 * minted here. Everything after admission is the existing path:
 *
 * - the declaration waits as an opaque pending handle;
 * - it lands in the durable event store in the savepoint of that turn's
 *   `turn.completed`, and is dropped when the turn aborts, errors, is
 *   interrupted or the session is replaced (the grant's lease no longer
 *   holds, so `takeTerminalAdmissions` never admits it);
 * - the Task-incarnation fence (#3106) applies where a person keeps the
 *   declaration onto a Task, which is unchanged.
 *
 * A declaration is a candidate only. It never links, keeps or completes
 * anything by itself.
 */
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { servicePrincipal } from '@kontourai/station-contracts/principal';
import type { DeclaredOutputDescriptor } from '@kontourai/station-contracts/session-output-declaration';
import {
  createNativeOutputDeclarationOperation,
  type DeclaredFileRefusal,
  DeclaredFileRefusedError,
  type NativeOutputDeclarationOperation,
  type NativeOutputTerminalAdmission,
  readWorkspaceFile,
} from '../../runtime/native-output-declaration.js';
import {
  createNativeOutputGrantAuthority,
  type NativeOutputCallFacts,
  type NativeOutputGrantAuthority,
} from '../../runtime/native-output-turn-grant.js';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import { isCanonicalPathStrictlyWithin } from '../../utils/path-containment.js';

export type StationControlDeclarationOutcome =
  | 'declared'
  | 'already-declared'
  | 'no-active-turn';

/** Why a declaration was refused; the route answers each with fixed copy. */
export type StationControlDeclarationUnavailableReason =
  | 'unconfigured'
  | 'too-many-declarations'
  | 'no-workspace'
  | 'unreadable-identity'
  | 'turn-closed'
  | 'not-admitted'
  | DeclaredFileRefusal;

/** The output could not be read, or could not be admitted, as asked. */
export class StationControlDeclarationUnavailableError extends Error {
  constructor(readonly reason: StationControlDeclarationUnavailableReason) {
    super(`Station Control declaration refused: ${reason}`);
    this.name = 'StationControlDeclarationUnavailableError';
  }
}

type PullRequestDescriptor = Extract<
  DeclaredOutputDescriptor,
  { kind: 'pull-request' }
>;

/** The pull request a caller names: the link store's identity, parsed. */
export interface StationControlPullRequestIdentity {
  provider: string;
  host: string;
  owner: string;
  repository: string;
  ref: string;
}

/** A session's running turn, as the lease for everything declared in it. */
export interface StationControlActiveTurn {
  turnId: string;
  adapterId: string;
  /** True while this exact turn on this exact adapter is still the live one. */
  isCurrent(): boolean;
}

interface StationControlDeclarationDeps {
  /** The session's running turn; `undefined` when it has none. */
  activeTurn(sessionId: string): StationControlActiveTurn | undefined;
  workspaceRoot(sessionId: string): string | undefined;
  /**
   * Every pull request already declared in the session, durable; `null` when
   * there are more than the reader will compare (the caller refuses rather
   * than guess).
   */
  declaredPullRequests(sessionId: string): PullRequestDescriptor[] | null;
  /** Absent when this Station reads no pull requests; files need none. */
  resolver?: {
    read(
      input: StationControlPullRequestIdentity & {
        nativeId: string;
        facts: NativeOutputCallFacts;
      },
    ): Promise<PullRequestDescriptor | null>;
    readIdentity(
      input: StationControlPullRequestIdentity & { workingDirectory: string },
    ): Promise<PullRequestDescriptor | null>;
  };
  /** Stores a declared file's content with the chat; see the operation. */
  keepFile?: (bytes: Buffer) => boolean;
}

export interface StationControlDeclarations {
  declare(input: {
    sessionId: string;
    pullRequest: StationControlPullRequestIdentity;
    label?: string;
  }): Promise<StationControlDeclarationOutcome>;
  /** `path` is relative to the session's folder, or absolute inside it. */
  declareFile(input: {
    sessionId: string;
    path: string;
    mediaType?: string;
    label?: string;
  }): Promise<StationControlDeclarationOutcome>;
  takeTerminalAdmissions(
    sessionId: string,
    turnId: string,
    eventId: string,
  ): NativeOutputTerminalAdmission[];
  commit(handles: readonly string[]): void;
  rollback(handles: readonly string[]): void;
  retireTerminal(sessionId: string, turnId: string): void;
  /** Revoke every turn of a session now: an interrupt, a replacement. */
  retireSession(sessionId: string): void;
  dispose(): void;
}

/**
 * Two identities name one pull request when every component agrees. The host
 * and repository are case-insensitive on every forge Station reads (and the
 * link store lowercases the host); the ref is an integer string compared
 * exactly. Components are compared one by one, never as one joined string, so
 * `owner/repo-2` cannot be taken for `owner/repo`.
 */
function samePullRequest(
  a: StationControlPullRequestIdentity,
  b: StationControlPullRequestIdentity,
): boolean {
  return (
    a.provider === b.provider &&
    a.host.toLowerCase() === b.host.toLowerCase() &&
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.repository.toLowerCase() === b.repository.toLowerCase() &&
    a.ref === b.ref
  );
}

const identityOf = (descriptor: PullRequestDescriptor) => ({
  provider: descriptor.provider,
  host: descriptor.host,
  owner: descriptor.repository.owner,
  repository: descriptor.repository.name,
  ref: descriptor.ref,
});

export function createStationControlDeclarations(
  deps: StationControlDeclarationDeps,
): StationControlDeclarations {
  const authority: NativeOutputGrantAuthority =
    createNativeOutputGrantAuthority();
  const operation: NativeOutputDeclarationOperation =
    createNativeOutputDeclarationOperation({
      authority,
      workspaceForCall: (facts) => facts.workspaceRoot,
      ...(deps.resolver
        ? { readPullRequest: (input) => deps.resolver!.read(input) }
        : {}),
      ...(deps.keepFile ? { keepFile: deps.keepFile } : {}),
      // The engine keeps working long after it declares (waiting on CI, on
      // review): a declaration waits for its turn, not for 60 seconds.
      retention: 'turn-lease',
    });
  const principal = servicePrincipal('station-control', 'Station Control');
  const grants = new Map<
    string,
    {
      sessionId: string;
      turnId: string;
      grant: ReturnType<typeof authority.issue>;
      turn: StationControlActiveTurn;
    }
  >();
  const turnKey = (sessionId: string, turnId: string) =>
    JSON.stringify([sessionId, turnId]);
  // Turns revoked while still running (an interrupt): nothing more is
  // admitted for them even if the engine goes on to complete the turn.
  const revokedTurns = new Set<string>();
  // One declaration per session at a time, so two concurrent calls for one
  // pull request cannot both pass the repeat check.
  const queues = createKeyedSerialQueue();

  /**
   * Release the grants of turns that are no longer live. A turn that ends
   * with no terminal event (the engine exits, the adapter is replaced) never
   * reaches `retireTerminal`, and the authority admits at most 256 live
   * grants for the whole service: without this, such turns would end
   * declaring until a restart.
   */
  const sweepStale = () => {
    for (const [key, entry] of grants) {
      if (entry.turn.isCurrent()) continue;
      grants.delete(key);
      revokedTurns.delete(key);
      authority.retireTerminal(entry.sessionId, entry.turnId);
    }
  };

  const grantFor = (sessionId: string, turn: StationControlActiveTurn) => {
    const key = turnKey(sessionId, turn.turnId);
    if (revokedTurns.has(key)) return null;
    const existing = grants.get(key);
    if (existing) return existing.grant;
    sweepStale();
    const workspaceRoot = deps.workspaceRoot(sessionId);
    const grant = authority.issue(
      {
        threadId: sessionId,
        turnId: turn.turnId,
        principal,
        adapterId: turn.adapterId,
        configurationLease: turn,
        ...(workspaceRoot ? { workspaceRoot } : {}),
      },
      { isCurrent: () => turn.isCurrent() },
    );
    if (grant) grants.set(key, { sessionId, turnId: turn.turnId, grant, turn });
    return grant;
  };

  /** Whether the session already declared this pull request, durably or in this turn. */
  const repeatCheck = (
    sessionId: string,
    turn: StationControlActiveTurn,
    pullRequest: StationControlPullRequestIdentity,
  ) => {
    const durable = deps.declaredPullRequests(sessionId);
    if (!durable)
      throw new StationControlDeclarationUnavailableError(
        'too-many-declarations',
      );
    return () =>
      [
        ...durable,
        ...operation
          .pendingDescriptors(sessionId, turn.turnId)
          .filter(
            (descriptor): descriptor is PullRequestDescriptor =>
              descriptor.kind === 'pull-request',
          ),
      ].some((descriptor) =>
        samePullRequest(identityOf(descriptor), pullRequest),
      );
  };

  /**
   * The exact read: the provider answers for this identity in THIS session's
   * own repository, or the declaration is refused.
   */
  const readExact = async (
    sessionId: string,
    pullRequest: StationControlPullRequestIdentity,
  ) => {
    if (!deps.resolver)
      throw new StationControlDeclarationUnavailableError('unconfigured');
    const workspaceRoot = deps.workspaceRoot(sessionId);
    if (!workspaceRoot)
      throw new StationControlDeclarationUnavailableError('no-workspace');
    const exact = await deps.resolver.readIdentity({
      ...pullRequest,
      workingDirectory: workspaceRoot,
    });
    if (!exact)
      throw new StationControlDeclarationUnavailableError(
        'unreadable-identity',
      );
    return exact;
  };

  /** Bind a server-minted call to the turn's grant and declare through the operation. */
  const admit = async (
    sessionId: string,
    turn: StationControlActiveTurn,
    output: Parameters<NativeOutputDeclarationOperation['declare']>[1],
  ): Promise<'declared' | 'no-active-turn'> => {
    const grant = grantFor(sessionId, turn);
    // A server-minted call id: the model names no call, session or turn.
    const scope = grant ? authority.bindNativeCall(grant, randomUUID()) : null;
    if (!scope)
      throw new StationControlDeclarationUnavailableError('turn-closed');
    try {
      await operation.declare(scope, output);
    } catch {
      // The operation's text names its own seams; the caller gets one answer.
      if (!deps.activeTurn(sessionId)) return 'no-active-turn';
      throw new StationControlDeclarationUnavailableError('not-admitted');
    }
    return 'declared';
  };

  const run = async (
    input: Parameters<StationControlDeclarations['declare']>[0],
  ): Promise<StationControlDeclarationOutcome> => {
    const { sessionId, pullRequest } = input;
    const turn = deps.activeTurn(sessionId);
    if (!turn) return 'no-active-turn';
    const alreadyDeclared = repeatCheck(sessionId, turn, pullRequest);
    if (alreadyDeclared()) return 'already-declared';
    const exact = await readExact(sessionId, pullRequest);
    // The read took time: the turn may have ended, and a repeat may have
    // landed through the pending set.
    const still = deps.activeTurn(sessionId);
    if (!still || still.turnId !== turn.turnId) return 'no-active-turn';
    if (alreadyDeclared()) return 'already-declared';
    return admit(sessionId, turn, {
      ...(input.label === undefined ? {} : { label: input.label }),
      pullRequest: {
        provider: exact.provider,
        host: exact.host,
        owner: exact.repository.owner,
        repository: exact.repository.name,
        ref: exact.ref,
        nativeId: exact.nativeId,
      },
    });
  };

  /** The file as it is now, by the same rules as Station's own engine. */
  const readFile = async (
    root: string,
    { path, mediaType }: { path: string; mediaType?: string },
  ) => {
    try {
      // These engines mostly name files by their full path.
      const folder = isAbsolute(path)
        ? [root, await realpath(root)].find((own) =>
            isCanonicalPathStrictlyWithin(own, resolve(path)),
          )
        : undefined;
      const requestedPath = folder ? relative(folder, resolve(path)) : path;
      return (await readWorkspaceFile({ root, requestedPath, mediaType }))
        .descriptor;
    } catch (error) {
      throw new StationControlDeclarationUnavailableError(
        error instanceof DeclaredFileRefusedError ? error.reason : 'not-a-file',
      );
    }
  };

  const runFile = async (
    input: Parameters<StationControlDeclarations['declareFile']>[0],
  ): Promise<StationControlDeclarationOutcome> => {
    const { sessionId, label } = input;
    const turn = deps.activeTurn(sessionId);
    if (!turn) return 'no-active-turn';
    const root = deps.workspaceRoot(sessionId);
    if (!root)
      throw new StationControlDeclarationUnavailableError('no-workspace');
    const { relativePath, digest, mediaType } = await readFile(root, input);
    const still = deps.activeTurn(sessionId);
    if (!still || still.turnId !== turn.turnId) return 'no-active-turn';
    // The same version again in one turn is one hand-over. A changed file is
    // a new one, and so is the same file in a later turn.
    if (
      operation
        .pendingDescriptors(sessionId, turn.turnId)
        .some(
          (pending) =>
            pending.kind === 'workspace-file' &&
            pending.relativePath === relativePath &&
            pending.digest === digest,
        )
    )
      return 'already-declared';
    return admit(sessionId, turn, {
      ...(label === undefined ? {} : { label }),
      file: { path: relativePath, ...(mediaType ? { mediaType } : {}) },
    });
  };

  return {
    declare(input) {
      return queues.run(input.sessionId, () => run(input));
    },
    declareFile(input) {
      return queues.run(input.sessionId, () => runFile(input));
    },
    takeTerminalAdmissions: (sessionId, turnId, eventId) =>
      operation.takeTerminalAdmissions(sessionId, turnId, eventId),
    commit: (handles) => operation.commit(handles),
    rollback: (handles) => operation.rollback(handles),
    retireTerminal(sessionId, turnId) {
      revokedTurns.delete(turnKey(sessionId, turnId));
      grants.delete(turnKey(sessionId, turnId));
      authority.retireTerminal(sessionId, turnId);
    },
    retireSession(sessionId) {
      const running = deps.activeTurn(sessionId);
      if (running) revokedTurns.add(turnKey(sessionId, running.turnId));
      for (const [key, entry] of grants) {
        if (entry.sessionId !== sessionId) continue;
        grants.delete(key);
        authority.retireTerminal(entry.sessionId, entry.turnId);
      }
    },
    dispose() {
      revokedTurns.clear();
      grants.clear();
      authority.dispose();
    },
  };
}
