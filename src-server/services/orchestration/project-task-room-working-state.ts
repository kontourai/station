/** Private worker-backed persistence for one SharedWorkingState document. */
import { Worker } from 'node:worker_threads';
import {
  DEFAULT_RETAINED_WORKING_STATE_OPERATIONS,
  MAX_WORKING_STATE_SNAPSHOT_BYTES,
  type TextDocumentOperation,
  type WorkingStateSnapshot,
} from '../../domain/shared-working-state.js';
import { createLogger } from '../../utils/logger.js';
import type { ChangeAuthor } from '../projects/task-change-author.js';
import type { RecordedPlace } from './recorded-changes-store.js';

const logger = createLogger({ name: 'project-task-room-working-state' });
type UnavailableReason =
  | 'response-deadline'
  | 'worker-error'
  | 'worker-exit'
  | 'malformed-response'
  | 'post-message-failed'
  | 'worker-unavailable-reply'
  | 'closed';

function reportUnavailable(operation: string, reason: UnavailableReason) {
  // Diagnostics must not interrupt settlement of the unavailable result.
  try {
    logger.warn('Task room working state unavailable', {
      event: 'project-task-room-working-state-unavailable',
      operation,
      reason,
    });
  } catch {}
}

export interface ProjectTaskRoomWorkingState {
  read(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    after?: string;
  }): Promise<WorkingProjection>;
  readRevisionOrdinals(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    revision: string;
    revisions: readonly string[];
  }): Promise<
    | { kind: 'available'; revisionOrdinals: Readonly<Record<string, number>> }
    | { kind: 'unavailable' }
  >;
  settle(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    intentId: string;
    intentDigest: string;
    actorId: string;
    actorLabel?: string;
    actorKind?: 'human' | 'agent';
    publicationCorrelation?: {
      agentSessionId: string;
      runId: string;
    };
    publicationPrincipal?: {
      operatorId: string;
      deviceId: string;
      policyRevision: string;
    };
    epoch: number;
    operations: readonly TextDocumentOperation[];
    /** Proposal seeding rechecks emptiness inside the write transaction. */
    onlyIfEmpty?: boolean;
    /** Who changes the Plan, for the Task's history. Saved with the change. */
    recorded?: RecordedPlace & { readonly author: ChangeAuthor };
    /** Keep a replaceable candidate until an explicit revision reference. */
    coalesceRevisionPublication?: true;
    /** E2E/reference-only bulk replay seed; never emits immutable evidence. */
    suppressRevisionPublicationForDiagnostic?: true;
    /** Parent-owned authorization fence immediately before SQLite COMMIT. */
    beforeCommit?: () => Promise<boolean>;
  }): Promise<WorkingSettlement>;
  receipt(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    intentId: string;
    intentDigest: string;
  }): Promise<WorkingSettlement | { kind: 'missing' }>;
  readRevisionPublication(input: {
    scope: { projectId: string; taskId: string; documentId: string };
  }): Promise<RevisionPublicationRead>;
  /**
   * Stored receipts plus claimed publications not yet frozen. Replaceable
   * candidates do not reserve immutable ledger capacity (#4055).
   */
  revisionLedgerUsage?(): Promise<
    | {
        readonly kind: 'available';
        readonly count: number;
        readonly recordBytes: number;
      }
    | { readonly kind: 'unavailable' }
  >;
  requestRevisionPublication?(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    workingRevision: string;
    initialPrincipal: {
      operatorId: string;
      deviceId: string;
      policyRevision: string;
    };
    initialActorId: string;
    beforeCommit: () => Promise<boolean>;
  }): Promise<
    | { kind: 'requested' }
    | { kind: 'existing'; evidenceRevision: string }
    | { kind: 'unavailable' }
  >;
  releaseRevisionPublication?(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    intentId: string;
  }): Promise<'released' | 'unavailable'>;
  markRevisionPublication(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    intentId: string;
    evidenceRevision: string;
  }): Promise<'marked' | 'duplicate' | 'conflict' | 'unavailable'>;
  removeRevisionPublication(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    intentId: string;
    evidenceRevision: string;
  }): Promise<'removed' | 'missing' | 'conflict' | 'unavailable'>;
  recovery(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    generation: string;
    value: unknown;
  }): Promise<'stored' | 'unavailable'>;
  readRecovery(input: {
    scope: { projectId: string; taskId: string; documentId: string };
  }): Promise<
    | { kind: 'available'; generation: string; value: unknown }
    | { kind: 'unavailable' }
  >;
  agentLifecycle(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    intentId: string;
    value: unknown;
  }): Promise<'stored' | 'unavailable'>;
  readAgentLifecycles(input: {
    scope: { projectId: string; taskId: string; documentId: string };
  }): Promise<readonly { intentId: string; value: unknown }[]>;
  removeAgentLifecycle(input: {
    scope: { projectId: string; taskId: string; documentId: string };
    intentId: string;
  }): Promise<'removed' | 'unavailable'>;
  privateSnapshot(input: {
    scope: { projectId: string; taskId: string; documentId: string };
  }): Promise<WorkingStateSnapshot | undefined>;
  /** Starts SQLite change detection only while at least one room stream needs it. */
  watch(listener: () => void): () => void;
  close(): Promise<void>;
}
export interface WorkingProjection {
  readonly kind: 'snapshot' | 'delta' | 'gap' | 'unavailable';
  readonly revision?: string;
  readonly text?: string;
  readonly floor?: string;
}
export interface WorkingSettlement {
  readonly kind:
    | 'committed'
    | 'duplicate'
    | 'conflict'
    | 'rejected'
    | 'unavailable';
  readonly revision?: string;
  readonly text?: string;
  /**
   * With `rejected`. `document-full`: this document's revision evidence would
   * exceed its record bounds. `evidence-ledger-full`: the Station-wide
   * revision evidence ledger has no room for an eager internal publication.
   * Coalesced room saves apply only the per-document bound (#4055).
   */
  readonly reason?:
    | 'revision-publication-pending'
    | 'document-full'
    | 'evidence-ledger-full';
}

export interface RevisionPublication {
  readonly intentId: string;
  readonly scope: { projectId: string; taskId: string; documentId: string };
  readonly freezeRequested?: boolean;
  readonly baseWorkingRevision: string;
  readonly workingRevision: string;
  readonly snapshot: WorkingStateSnapshot;
  readonly actorId: string;
  readonly actorLabel?: string;
  readonly actorKind: 'human' | 'agent';
  readonly principal: {
    readonly operatorId: string;
    readonly deviceId: string;
    readonly policyRevision: string;
  };
  readonly correlation: {
    projectId: string;
    taskId: string;
    agentSessionId?: string;
    runId?: string;
  };
  readonly parentEvidenceRevision?: string;
  readonly evidenceRevision?: string;
  readonly createdAt: string;
}

type RevisionPublicationRead =
  | { readonly kind: 'available'; readonly publication: RevisionPublication }
  | { readonly kind: 'missing' | 'unavailable' };

interface ProjectTaskRoomWorkingStateTestOptions {
  /** Test-only worker source for failure and recovery proofs. */
  workerSourceUrl?: URL;
  /** Test-only bound; production uses the room worker response budget. */
  responseTimeoutMs?: number;
  /** Test-only retained revision window; production uses the domain default. */
  maxRetainedOperations?: number;
  /** Test/reference-only working snapshot allowance; publication stays 512 KiB. */
  maxWorkingSnapshotBytes?: number;
  /** Test-only idle span before the worker is retired; production uses a minute. */
  idleRetireMs?: number;
  /** Test-only pause between tries while the worker keeps failing. */
  retryPauseMs?: number;
}

const WORKER_RESPONSE_TIMEOUT_MS = 5_000;
/**
 * A worker that has not answered yet is still starting, which on a busy
 * computer takes far longer than an answer does.
 */
const WORKER_START_BUDGETS = 3;
/** After a second failure in a row, how long to wait before the next try. */
const WORKER_RETRY_PAUSE_MS = 5_000;
/**
 * The worker is a whole V8 isolate (about 18 MB on macOS) and an idle Station
 * has no room open, so it starts on the first request and is retired once it
 * has had no request in flight and no watcher for this long. Every durable fact
 * is in SQLite and each reply follows its commit, so a retired worker holds
 * nothing the next one would miss.
 */
const WORKER_IDLE_RETIRE_MS = 60_000;

export function createProjectTaskRoomWorkingState(
  databasePath: string,
  options: ProjectTaskRoomWorkingStateTestOptions = {},
): ProjectTaskRoomWorkingState {
  const source =
    options.workerSourceUrl ??
    new URL(
      import.meta.url.endsWith('.ts')
        ? './project-task-room-working-state-worker.ts'
        : './project-task-room-working-state-worker.js',
      import.meta.url,
    );
  const responseTimeoutMs =
    options.responseTimeoutMs ?? WORKER_RESPONSE_TIMEOUT_MS;
  const maxRetainedOperations =
    options.maxRetainedOperations ?? DEFAULT_RETAINED_WORKING_STATE_OPERATIONS;
  if (!Number.isSafeInteger(maxRetainedOperations) || maxRetainedOperations < 1)
    throw new Error('room working-state retained-operation limit is malformed');
  const maxWorkingSnapshotBytes =
    options.maxWorkingSnapshotBytes ?? MAX_WORKING_STATE_SNAPSHOT_BYTES;
  if (
    !Number.isSafeInteger(maxWorkingSnapshotBytes) ||
    maxWorkingSnapshotBytes < MAX_WORKING_STATE_SNAPSHOT_BYTES ||
    maxWorkingSnapshotBytes > 16 * 1024 * 1024
  )
    throw new Error('room working-state snapshot limit is malformed');
  const idleRetireMs = options.idleRetireMs ?? WORKER_IDLE_RETIRE_MS;
  const retryPauseMs = options.retryPauseMs ?? WORKER_RETRY_PAUSE_MS;
  let worker: Worker | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Retired workers still terminating; close() waits for them. */
  const retiring = new Set<Promise<unknown>>();
  let closed = false;
  /** Whether the current worker has answered, so its start is over. */
  let answered = false;
  /** Failures since the last answer, with the latest reason and the next try. */
  let failures = 0;
  let failureReason: UnavailableReason = 'worker-error';
  let retryAt = 0;
  let rewatchTimer: ReturnType<typeof setTimeout> | undefined;
  let closeSettlement: Promise<void> | undefined;
  let sequence = 0;
  const pending = new Map<
    number,
    {
      resolve: (value: any) => void;
      operation: string;
      timer: ReturnType<typeof setTimeout>;
      beforeCommit?: () => Promise<boolean>;
      /** The worker it was sent to, once one could take it. */
      target?: Worker;
      /** The worker has taken it up; the ones after it wait their turn. */
      begun?: true;
    }
  >();
  const watchers = new Set<() => void>();
  /**
   * The last worker while it ends. No other starts before it has: it may still
   * be inside a commit, and only its end settles whether that commit landed.
   */
  let ending: Promise<unknown> | undefined;
  const afterEnding = (next: () => void) => {
    if (ending) void ending.then(() => afterEnding(next));
    else next();
  };
  /** Detached first, so its exit is a retirement rather than a failure. */
  const detach = () => {
    const owned = worker;
    worker = undefined;
    if (!owned) return;
    answered = false;
    const termination: Promise<unknown> = owned
      .terminate()
      .catch(() => undefined)
      .then(() => {
        if (ending === termination) ending = undefined;
        retiring.delete(termination);
      });
    ending = termination;
    retiring.add(termination);
  };
  const notifyWatchers = () => {
    for (const watcher of watchers) {
      try {
        watcher();
      } catch {}
    }
  };
  const settlePending = (reason: UnavailableReason) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      reportUnavailable(entry.operation, reason);
      entry.resolve({ kind: 'unavailable' });
    }
    pending.clear();
  };
  /**
   * What was in flight is unavailable; sending it again reads its receipt from
   * SQLite, so nothing is written twice. The next request starts a fresh
   * worker, so one slow or broken answer never leaves every Task's brief
   * unavailable until a restart.
   */
  const fail = (reason: UnavailableReason) => {
    failures += 1;
    failureReason = reason;
    retryAt = failures > 1 ? Date.now() + retryPauseMs : 0;
    detach();
    settlePending(reason);
    if (closed || !watchers.size) return;
    // Watchers ask for nothing themselves, so they need the worker back.
    clearTimeout(rewatchTimer);
    rewatchTimer = setTimeout(
      () =>
        afterEnding(() => {
          if (closed || !watchers.size) return;
          acquire();
          notifyWatchers();
        }),
      retryPauseMs,
    );
    rewatchTimer.unref?.();
  };
  const retireIfIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    if (!worker || closed || pending.size || watchers.size) return;
    // acquire() and close() clear this timer, so it fires only while idle.
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      detach();
    }, idleRetireMs);
    idleTimer.unref?.();
  };
  const acquire = (): Worker => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    if (worker) return worker;
    const started = new Worker(source, {
      workerData: {
        databasePath,
        maxRetainedOperations,
        maxWorkingSnapshotBytes,
      },
      ...(source.pathname.endsWith('.ts')
        ? { execArgv: ['--import', 'tsx'] }
        : {}),
    });
    worker = started;
    // Only the current worker's events count; a retired one has been detached.
    const current = () => worker === started;
    started.on('message', (value: any) => {
      if (current()) onMessage(started, value);
    });
    started.on('error', () => {
      if (current()) fail('worker-error');
    });
    started.on('exit', () => {
      if (current()) fail('worker-exit');
    });
    if (watchers.size) started.postMessage({ value: { type: 'watch' } });
    return started;
  };
  const onMessage = (from: Worker, value: any) => {
    if (value?.type === 'changed') {
      notifyWatchers();
      return;
    }
    if (value?.type === 'begun' && Number.isSafeInteger(value.id)) {
      const entry = pending.get(value.id);
      if (!entry) return;
      entry.begun = true;
      clearTimeout(entry.timer);
      entry.timer = deadline(value.id, responseTimeoutMs);
      return;
    }
    if (value?.type === 'before-commit' && Number.isSafeInteger(value.id)) {
      const entry = pending.get(value.id);
      void Promise.resolve(entry?.beforeCommit?.() ?? true)
        .then((allowed) => {
          if (worker === from)
            from.postMessage({
              type: 'before-commit-result',
              id: value.id,
              question: value.question,
              allowed: allowed === true,
            });
        })
        .catch(() => {
          if (worker === from)
            from.postMessage({
              type: 'before-commit-result',
              id: value.id,
              question: value.question,
              allowed: false,
            });
        });
      return;
    }
    if (!value || !Number.isSafeInteger(value.id))
      return fail('malformed-response');
    answered = true;
    failures = 0;
    const entry = pending.get(value.id);
    if (entry) {
      pending.delete(value.id);
      clearTimeout(entry.timer);
      if (value.result?.kind === 'unavailable')
        reportUnavailable(entry.operation, 'worker-unavailable-reply');
      entry.resolve(value.result);
      retireIfIdle();
    }
  };
  /**
   * The worker answers one request after another. A request's time counts from
   * when the worker takes it up; while it waits behind another one, that
   * one's own deadline notices a worker that hangs.
   */
  const deadline = (id: number, ms: number): ReturnType<typeof setTimeout> =>
    setTimeout(() => {
      const entry = pending.get(id);
      if (!entry) return;
      if (!entry.begun && [...pending.values()].some(({ begun }) => begun)) {
        entry.timer = deadline(id, responseTimeoutMs);
        return;
      }
      if (entry.target) return fail('response-deadline');
      // The last worker is still ending, so nothing was sent.
      pending.delete(id);
      reportUnavailable(entry.operation, 'response-deadline');
      entry.resolve({ kind: 'unavailable' });
    }, ms);
  const request = <T>(
    value: { type: string },
    beforeCommit?: () => Promise<boolean>,
  ): Promise<T> =>
    new Promise((resolve) => {
      if (closed || (!worker && Date.now() < retryAt)) {
        reportUnavailable(value.type, closed ? 'closed' : failureReason);
        return resolve({ kind: 'unavailable' } as T);
      }
      const id = ++sequence;
      const timer = deadline(
        id,
        answered ? responseTimeoutMs : responseTimeoutMs * WORKER_START_BUDGETS,
      );
      pending.set(id, { resolve, timer, beforeCommit, operation: value.type });
      afterEnding(() => {
        const entry = pending.get(id);
        if (!entry) return;
        try {
          entry.target = acquire();
        } catch {
          return fail('worker-error');
        }
        try {
          entry.target.postMessage({ id, value });
        } catch {
          fail('post-message-failed');
        }
      });
    });
  return Object.freeze({
    readRevisionOrdinals: (
      input: Parameters<ProjectTaskRoomWorkingState['readRevisionOrdinals']>[0],
    ) =>
      request<
        Awaited<ReturnType<ProjectTaskRoomWorkingState['readRevisionOrdinals']>>
      >({ ...input, type: 'revision-ordinals' }),
    read: (input: Parameters<ProjectTaskRoomWorkingState['read']>[0]) =>
      request<WorkingProjection>({ type: 'read', ...input }),
    settle: (input: Parameters<ProjectTaskRoomWorkingState['settle']>[0]) => {
      const { beforeCommit, ...value } = input;
      return request<WorkingSettlement>(
        { type: 'settle', ...value },
        beforeCommit,
      );
    },
    receipt: (input: Parameters<ProjectTaskRoomWorkingState['receipt']>[0]) =>
      request<WorkingSettlement | { kind: 'missing' }>({
        type: 'receipt',
        ...input,
      }),
    revisionLedgerUsage: () =>
      request<
        | { kind: 'available'; count: number; recordBytes: number }
        | { kind: 'unavailable' }
      >({ type: 'revision-ledger-usage' }),
    readRevisionPublication: (
      input: Parameters<
        ProjectTaskRoomWorkingState['readRevisionPublication']
      >[0],
    ) =>
      request<RevisionPublicationRead>({
        type: 'read-revision-publication',
        ...input,
      }),
    requestRevisionPublication: (
      input: Parameters<
        NonNullable<ProjectTaskRoomWorkingState['requestRevisionPublication']>
      >[0],
    ) => {
      const { beforeCommit, ...value } = input;
      return request<
        | { kind: 'requested' }
        | { kind: 'existing'; evidenceRevision: string }
        | { kind: 'unavailable' }
      >({ type: 'request-revision-publication', ...value }, beforeCommit);
    },
    releaseRevisionPublication: async (
      input: Parameters<
        NonNullable<ProjectTaskRoomWorkingState['releaseRevisionPublication']>
      >[0],
    ) =>
      (
        await request<{ kind: 'released' | 'unavailable' }>({
          type: 'release-revision-publication',
          ...input,
        })
      ).kind,
    markRevisionPublication: async (
      input: Parameters<
        ProjectTaskRoomWorkingState['markRevisionPublication']
      >[0],
    ) =>
      (
        await request<{
          kind: 'marked' | 'duplicate' | 'conflict' | 'unavailable';
        }>({ type: 'mark-revision-publication', ...input })
      ).kind,
    removeRevisionPublication: async (
      input: Parameters<
        ProjectTaskRoomWorkingState['removeRevisionPublication']
      >[0],
    ) =>
      (
        await request<{
          kind: 'removed' | 'missing' | 'conflict' | 'unavailable';
        }>({ type: 'remove-revision-publication', ...input })
      ).kind,
    recovery: async (
      input: Parameters<ProjectTaskRoomWorkingState['recovery']>[0],
    ) =>
      (
        await request<{ kind: 'stored' | 'unavailable' }>({
          type: 'recovery',
          ...input,
        })
      ).kind,
    readRecovery: (
      input: Parameters<ProjectTaskRoomWorkingState['readRecovery']>[0],
    ) =>
      request<
        | { kind: 'available'; generation: string; value: unknown }
        | { kind: 'unavailable' }
      >({ type: 'read-recovery', ...input }),
    agentLifecycle: async (
      input: Parameters<ProjectTaskRoomWorkingState['agentLifecycle']>[0],
    ) =>
      (
        await request<{ kind: 'stored' | 'unavailable' }>({
          type: 'agent-lifecycle',
          ...input,
        })
      ).kind,
    readAgentLifecycles: async (
      input: Parameters<ProjectTaskRoomWorkingState['readAgentLifecycles']>[0],
    ) => {
      const result = await request<{ kind: 'available'; values: unknown[] }>({
        type: 'read-agent-lifecycles',
        ...input,
      });
      return result?.kind === 'available' && Array.isArray(result.values)
        ? (result.values as readonly { intentId: string; value: unknown }[])
        : [];
    },
    removeAgentLifecycle: async (
      input: Parameters<ProjectTaskRoomWorkingState['removeAgentLifecycle']>[0],
    ) =>
      (
        await request<{ kind: 'removed' | 'unavailable' }>({
          type: 'remove-agent-lifecycle',
          ...input,
        })
      ).kind,
    privateSnapshot: (
      input: Parameters<ProjectTaskRoomWorkingState['privateSnapshot']>[0],
    ) =>
      request<WorkingStateSnapshot | undefined>({
        type: 'private-snapshot',
        ...input,
      }),
    watch: (listener: () => void) => {
      watchers.add(listener);
      // Establish the initial read boundary synchronously. A remote commit can
      // otherwise land before the worker receives its watch message and before
      // its first PRAGMA data_version sample.
      try {
        listener();
      } catch {}
      if (watchers.size === 1 && !closed) {
        // A worker started here is told to watch as it starts.
        if (worker) worker.postMessage({ value: { type: 'watch' } });
        else
          afterEnding(() => {
            if (!closed && watchers.size) acquire();
          });
      }
      return () => {
        watchers.delete(listener);
        if (!watchers.size && !closed && worker) {
          worker.postMessage({ value: { type: 'unwatch' } });
          retireIfIdle();
        }
      };
    },
    close: async () => {
      if (closeSettlement) return closeSettlement;
      closed = true;
      clearTimeout(idleTimer);
      clearTimeout(rewatchTimer);
      detach();
      settlePending('closed');
      closeSettlement = Promise.all(retiring).then(() => undefined);
      return closeSettlement;
    },
  });
}
