/**
 * #4507: the durable record of each Task's own worktree.
 *
 * Kept in its own home-root file (`task-worktrees.json`) rather than on the
 * Task record: the task store's validator refuses unknown fields, so a Task
 * record carrying this would make every Task unreadable to an older Station
 * after a downgrade or an update rollback. Older builds never read this file.
 *
 * Entries are keyed by Task id and bound to the Task incarnation
 * (`taskCreatedAt`), so a Task recreated under the same id does not inherit
 * the record. Its checkout's path and branch are derived from the Task id
 * alone, though, so such a Task's first dispatch adopts a checkout still
 * registered at that path (Task ids are server-generated, so this needs a
 * restored or hand-edited task store). An entry that does not validate is ignored on its own (never
 * reused, never finalized) instead of making the other Tasks' entries
 * unreadable; the next provisioning for that Task replaces it.
 *
 * A file that cannot be read at all (corrupt, or written by a newer Station
 * in a version this one does not know) reads as having no entries, so every
 * Task still opens and is compared against its Project checkout; it is
 * logged once. Writes still refuse it: `update` never replaces a file it
 * could not read.
 */
import { join } from 'node:path';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import {
  acquireFileMutationLockAsync,
  type FileMutationLock,
} from '@kontourai/station-shared/lifecycle-events';
import { errorMessage } from '../../utils/error-message.js';
import { isRecord } from '../../utils/is-record.js';
import { createLogger } from '../../utils/logger.js';
import { JsonFileStore } from '../infra/json-store.js';

const logger = createLogger({ name: 'task-worktree-store' });

export const TASK_WORKTREE_STORE_FILE = 'task-worktrees.json';

/**
 * Why a terminal Task's worktree was kept instead of removed. `policy`:
 * its cleanup policy keeps it. `uncommitted` / `unpushed`: removing it would
 * lose work. `session-running`: a Session in it has a running turn, and
 * finalization is retried when that turn ends. `checked-out-elsewhere`:
 * the branch was kept because another checkout needs it. `failed`: finalization
 * could not complete (see `detail`).
 */
export type TaskWorktreeKeptReason =
  | 'policy'
  | 'uncommitted'
  | 'unpushed'
  | 'session-running'
  | 'checked-out-elsewhere'
  | 'unsafe-config'
  | 'failed';

export interface TaskWorktreeEntry {
  taskCreatedAt: string;
  worktree: WorktreeSessionMetadata;
  kept?: { reason: TaskWorktreeKeptReason; at: string; detail?: string };
}

interface TaskWorktreeStoreData {
  version: 1;
  entries: Record<string, unknown>;
}

const ENTRY_KEYS = ['taskCreatedAt', 'worktree', 'kept'] as const;
const WORKTREE_KEYS = [
  'mode',
  'repoPath',
  'path',
  'branch',
  'baseRef',
  'baseCommit',
  'cleanupPolicy',
  'preserveOnFailure',
  'createdAt',
  'owner',
] as const;
const KEPT_REASONS: readonly TaskWorktreeKeptReason[] = [
  'policy',
  'uncommitted',
  'unpushed',
  'session-running',
  'checked-out-elsewhere',
  'unsafe-config',
  'failed',
];

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]) {
  return Object.keys(value).every((key) => keys.includes(key));
}

function isKeptReason(value: unknown): value is TaskWorktreeKeptReason {
  return KEPT_REASONS.some((reason) => reason === value);
}

/** The entry for `taskId`, or undefined when it is absent or not valid. */
function parseTaskWorktreeEntry(
  taskId: string,
  value: unknown,
): TaskWorktreeEntry | undefined {
  if (!isRecord(value) || !onlyKeys(value, ENTRY_KEYS)) return undefined;
  const { taskCreatedAt, worktree, kept } = value;
  if (!nonBlank(taskCreatedAt)) return undefined;
  if (!isRecord(worktree) || !onlyKeys(worktree, WORKTREE_KEYS))
    return undefined;
  const {
    mode,
    repoPath,
    path,
    branch,
    baseRef,
    baseCommit,
    cleanupPolicy,
    preserveOnFailure,
    createdAt,
    owner,
  } = worktree;
  if (
    mode !== 'worktree' ||
    !nonBlank(repoPath) ||
    !nonBlank(path) ||
    !nonBlank(branch) ||
    !nonBlank(baseRef) ||
    (baseCommit !== undefined && !nonBlank(baseCommit)) ||
    (cleanupPolicy !== 'cleanup' && cleanupPolicy !== 'preserve') ||
    typeof preserveOnFailure !== 'boolean' ||
    !nonBlank(createdAt)
  )
    return undefined;
  // The record belongs to exactly this Task; one naming another Task is a
  // transplant, never a checkout this Task may reuse or finalize.
  if (
    !isRecord(owner) ||
    !onlyKeys(owner, ['kind', 'taskId']) ||
    owner.kind !== 'task' ||
    owner.taskId !== taskId
  )
    return undefined;
  let keptEntry: TaskWorktreeEntry['kept'];
  if (kept !== undefined) {
    if (!isRecord(kept) || !onlyKeys(kept, ['reason', 'at', 'detail']))
      return undefined;
    const { reason, at, detail } = kept;
    if (
      !isKeptReason(reason) ||
      !nonBlank(at) ||
      (detail !== undefined && typeof detail !== 'string')
    )
      return undefined;
    keptEntry = {
      reason,
      at,
      ...(typeof detail === 'string' ? { detail } : {}),
    };
  }
  return {
    taskCreatedAt,
    worktree: {
      mode,
      repoPath,
      path,
      branch,
      baseRef,
      ...(typeof baseCommit === 'string' ? { baseCommit } : {}),
      cleanupPolicy,
      preserveOnFailure,
      createdAt,
      owner: { kind: 'task', taskId },
    },
    ...(keptEntry ? { kept: keptEntry } : {}),
  };
}

export class TaskWorktreeStore {
  private readonly path: string;
  private readonly store: JsonFileStore<TaskWorktreeStoreData>;

  constructor(
    homeDir: string,
    private readonly acquireLock: FileMutationLock = acquireFileMutationLockAsync,
  ) {
    this.path = join(homeDir, TASK_WORKTREE_STORE_FILE);
    this.store = new JsonFileStore<TaskWorktreeStoreData>(
      this.path,
      { version: 1, entries: {} },
      { onCorruption: 'throw', durableAtomicWrite: true },
    );
  }

  private load(): TaskWorktreeStoreData {
    const data = this.store.read();
    if (!isRecord(data) || data.version !== 1 || !isRecord(data.entries))
      throw new Error(`Task worktree store is not readable: ${this.path}`);
    return data;
  }

  private unreadableLogged = false;

  /**
   * For reads: an unreadable file has no entries (see the module note);
   * `unreadable` says so, for a reader that must not treat that as "none".
   */
  private loadForRead(): TaskWorktreeStoreData & { unreadable?: true } {
    try {
      const data = this.load();
      this.unreadableLogged = false;
      return data;
    } catch (error) {
      if (!this.unreadableLogged) {
        this.unreadableLogged = true;
        logger.warn('Task worktree store is unreadable; reading no entries', {
          path: this.path,
          error: errorMessage(error),
        });
      }
      return { version: 1, entries: {}, unreadable: true };
    }
  }

  /**
   * The Task's entry, or `unreadable` when the file cannot be read, so a
   * caller can tell "no worktree" from "cannot tell".
   */
  readState(
    taskId: string,
    taskCreatedAt: string,
  ):
    | { state: 'recorded'; entry: TaskWorktreeEntry }
    | { state: 'none' }
    | { state: 'unreadable' } {
    const data = this.loadForRead();
    if (data.unreadable) return { state: 'unreadable' };
    const entry = parseTaskWorktreeEntry(taskId, data.entries[taskId]);
    return entry?.taskCreatedAt === taskCreatedAt
      ? { state: 'recorded', entry }
      : { state: 'none' };
  }

  /** The Task's entry for this incarnation, if any. */
  read(taskId: string, taskCreatedAt: string): TaskWorktreeEntry | undefined {
    const entry = parseTaskWorktreeEntry(
      taskId,
      this.loadForRead().entries[taskId],
    );
    return entry?.taskCreatedAt === taskCreatedAt ? entry : undefined;
  }

  /** Every valid entry, or `unreadable` when the file cannot be read. */
  listState():
    | {
        state: 'listed';
        entries: Array<{ taskId: string; entry: TaskWorktreeEntry }>;
      }
    | { state: 'unreadable' } {
    const data = this.loadForRead();
    if (data.unreadable) return { state: 'unreadable' };
    return {
      state: 'listed',
      entries: Object.entries(data.entries).flatMap(([taskId, value]) => {
        const entry = parseTaskWorktreeEntry(taskId, value);
        return entry ? [{ taskId, entry }] : [];
      }),
    };
  }

  /** Every valid entry, for the deferred-finalization sweep. */
  list(): Array<{ taskId: string; entry: TaskWorktreeEntry }> {
    return Object.entries(this.loadForRead().entries).flatMap(
      ([taskId, value]) => {
        const entry = parseTaskWorktreeEntry(taskId, value);
        return entry ? [{ taskId, entry }] : [];
      },
    );
  }

  /**
   * Replaces (or, with `undefined`, removes) the Task's entry under the
   * store's cross-process lock. `transition` sees the current valid entry.
   */
  async update(
    taskId: string,
    transition: (
      current: TaskWorktreeEntry | undefined,
    ) => TaskWorktreeEntry | undefined,
  ): Promise<void> {
    const release = await this.acquireLock(`${this.path}.mutation`);
    try {
      const data = this.load();
      const next = transition(
        parseTaskWorktreeEntry(taskId, data.entries[taskId]),
      );
      const entries = { ...data.entries };
      if (next) entries[taskId] = next;
      else delete entries[taskId];
      this.store.write({ version: 1, entries });
    } finally {
      await release();
    }
  }
}
