import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, type Stats } from 'node:fs';
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { EngineId } from '@kontourai/station-contracts/provider';
import { WORKTREE_UNAVAILABLE_CODE } from '@kontourai/station-contracts/provider-failure';
import {
  isSessionLifecycleState,
  sessionLifecycleOutcome,
} from '@kontourai/station-contracts/session-lifecycle';
import type {
  WorkspaceIsolationConfig,
  WorktreeCleanupPolicy,
  WorktreeCleanupPreservedReason,
  WorktreeIsolationPolicy,
  WorktreeSessionMetadata,
  WorktreeTaskOwner,
} from '@kontourai/station-contracts/workspace-isolation';
import {
  worktreeCleanupTotal,
  worktreeConflictPreventedTotal,
  worktreeProvisionDuration,
  worktreeProvisionTotal,
} from '../../telemetry/metrics.js';
import { errorMessage } from '../../utils/error-message.js';
import { spawnGit } from '../../utils/git-exec.js';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import { createLogger } from '../../utils/logger.js';
import { expandTilde } from '../../utils/paths.js';
import {
  GROUP_KILL_GRACE_MS,
  OWN_PROCESS_GROUP,
  stopProcessTree,
} from '../../utils/process-group-exec.js';
import {
  locateGitDirectories,
  readSmallRegularFile,
} from './git-directory-confinement.js';
import {
  type LiveRepository,
  RepositoryConfigRefusedError,
  requireLiveRepository,
} from './git-read-repository.js';
import {
  parseWorktreeList,
  type WorktreeListEntry,
} from './worktree-list-porcelain.js';

const logger = createLogger({ name: 'worktree-provisioning' });

export type WorktreeTerminalState = 'completed' | 'failed' | 'cancelled';

export { WORKTREE_UNAVAILABLE_CODE } from '@kontourai/station-contracts/provider-failure';

export class WorktreeUnavailableError extends Error {
  readonly code = WORKTREE_UNAVAILABLE_CODE;

  constructor(cause?: unknown) {
    super(
      `${WORKTREE_UNAVAILABLE_CODE}: ${cause instanceof Error ? cause.message : 'The Project worktree is unavailable.'}`,
      { cause },
    );
    this.name = 'WorktreeUnavailableError';
  }
}

export interface WorktreeProvisionRequest {
  repoPath: string;
  threadId: string;
  providerKind: EngineId;
  isolation?: WorkspaceIsolationConfig;
  signal?: AbortSignal;
  /** The caller holds a resumed create claim and verified no Session started. */
  adoptUnstartedWorktree?: true;
  /**
   * #5960: provision even when the Project folder has uncommitted changes.
   * The new worktree starts from the resolved base commit and never holds
   * them. Set only where leaving them out is the point: a delegated writer
   * isolated from another agent writing in that folder, whose uncommitted
   * changes are that agent's work in progress, not the new writer's input.
   */
  excludeUncommittedSource?: true;
}

/** #4507: provisioning a Task-owned worktree, one per Task. */
export interface TaskWorktreeProvisionRequest {
  repoPath: string;
  taskId: string;
  providerKind: EngineId;
  isolation: WorkspaceIsolationConfig & { mode: 'worktree' };
  /** The worktree the Task already records, if any. */
  recorded?: WorktreeSessionMetadata;
}

export interface TaskWorktreeProvisionResult {
  metadata: WorktreeSessionMetadata;
  /**
   * `reused`: the Task's recorded worktree, verified. `adopted`: a worktree
   * at this Task's own path and branch that git has registered but the Task
   * did not record yet (an earlier provisioning finished after its record
   * could be written, or Station stopped in between). `created`: new.
   */
  provenance: 'reused' | 'adopted' | 'created';
}

const DIRTY_PATHS_SHOWN = 3;

/**
 * #5960: the dirty-repository refusal names what is uncommitted and what to
 * do, not only that something is. `changed` is `git status --porcelain`
 * output, one line per path; the paths are the Project's own, which the
 * caller could already read.
 */
function dirtyRepositoryRefusal(changed: readonly string[]): string {
  const shown = changed.slice(0, DIRTY_PATHS_SHOWN).map((line) =>
    line
      .slice(3)
      .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
      .trim(),
  );
  const more =
    changed.length > DIRTY_PATHS_SHOWN
      ? `, and ${changed.length - DIRTY_PATHS_SHOWN} more`
      : '';
  const count =
    changed.length === 1
      ? '1 uncommitted change'
      : `${changed.length} uncommitted changes`;
  return `Cannot provision isolated worktree from a dirty repository: the Project folder has ${count} (${shown.join(', ')}${more}). A new worktree starts from a commit and would not include them; commit or discard them, then start again.`;
}

/**
 * #4507: why a refused config keeps a Task worktree. A refused include
 * (`include.path`, `includeIf.*.path`) is reported when the configuration
 * it pulls in from another file is refused; every other refused key names
 * a program git would run.
 */
function unsafeConfigDetail(keys: readonly string[]): string {
  if (keys.length === 0)
    return "The repository's config could not be read; the worktree was not touched.";
  const includes = keys.filter((key) => /^include(if\..+)?\.path$/i.test(key));
  const programs = keys.filter((key) => !includes.includes(key));
  const parts = [
    ...(programs.length > 0
      ? [`sets ${programs.join(', ')}, which git would run`]
      : []),
    ...(includes.length > 0
      ? [
          `pulls in configuration from another file (${includes.join(', ')}) that Station refuses to run git with`,
        ]
      : []),
  ];
  return `The repository's own config ${parts.join(' and ')}; the worktree was not touched.`;
}

const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * #4771: what is at a Session worktree's recorded place before any git
 * command touches it. `git worktree remove` deletes through a symlink, so a
 * path that is not a plain directory holding a linked worktree's `.git`
 * file is never handed to git.
 */
type SessionWorktreeShape =
  | 'directory'
  | 'missing'
  | 'not-a-directory'
  | 'replaced'
  | 'repository-missing';

type SessionWorktreeShapeRefusal = Exclude<
  SessionWorktreeShape,
  'directory' | 'missing'
>;

const SHAPE_DETAIL: Record<SessionWorktreeShapeRefusal, string> = {
  'not-a-directory':
    "The Session's worktree path is a symlink or not a directory; nothing was touched.",
  replaced:
    "The Session's worktree path now holds something other than its worktree; nothing was touched.",
  'repository-missing':
    "The Session's repository is no longer at its recorded path; nothing was touched.",
};

type DifferentCheckout = 'worktree-other-branch' | 'worktree-detached';

function differentCheckout(entry: WorktreeListEntry): DifferentCheckout {
  return entry.branch ? 'worktree-other-branch' : 'worktree-detached';
}

function inspectionLock(entry: WorktreeListEntry | undefined): {
  locked?: true;
  lockReason?: string;
} {
  if (!entry?.locked) return {};
  const reason = entry.lockReason?.replace(/\s+/gu, ' ').trim();
  if (!reason) return { locked: true };
  const characters = Array.from(reason);
  const lockReason =
    characters.length > 200 ? `${characters.slice(0, 199).join('')}…` : reason;
  return { locked: true, lockReason };
}

/** #4771: a Session worktree's state, read for a settlement. */
export type SessionWorktreeInspection =
  | {
      kind: 'present';
      head: string;
      dirty: boolean;
      /** Ignored paths `git status` listed; a removal deletes them too. */
      ignoredEntries: number;
      containsSubmodules: boolean;
      locked?: true;
      lockReason?: string;
      /** Another checkout has the Session's branch checked out. */
      checkedOutElsewhere: boolean;
    }
  | {
      kind: 'folder-missing';
      locked?: true;
      lockReason?: string;
      head?: string;
      pathListed: boolean;
      checkedOutElsewhere: boolean;
      containsSubmodules: boolean;
    }
  | { kind: 'missing' }
  | { kind: 'unregistered-folder' }
  | { kind: 'different-checkout'; reason: DifferentCheckout }
  | {
      kind: 'refused';
      reason:
        | 'unsafe-config'
        | 'branch-unreadable'
        | SessionWorktreeShapeRefusal;
      detail: string;
    };

/** #4771: what discarding a Session's worktree did, or why it did nothing. */
export type SessionWorktreeDiscard =
  | {
      kind: 'discarded';
      removedWorktree: boolean;
      removedBranch: boolean;
      /** Why the branch was kept, when it was. */
      branchKept?: 'moved' | 'checked-out-elsewhere';
      hadUncommittedChanges?: boolean;
      ignoredEntries?: number;
    }
  /** A refusal happens before anything is removed. */
  | {
      kind: 'refused';
      reason:
        | 'uncommitted-changes'
        | 'submodules'
        | 'branch-moved'
        | 'branch-unreadable'
        | 'branch-checked-out-elsewhere'
        | 'unsafe-config'
        /** On disk, and not listed by Git as this Session's worktree. */
        | 'folder-left'
        | DifferentCheckout
        | SessionWorktreeShapeRefusal;
      detail?: string;
    };

/** Git refused before removing anything, could not finish, or was interrupted. */
export type WorktreeRemovalFailure =
  | 'locked'
  | 'refused'
  | 'incomplete'
  | 'signaled';

/** `git worktree remove` did not remove the worktree. */
export class WorktreeRemovalError extends Error {
  constructor(
    message: string,
    readonly failure: WorktreeRemovalFailure,
  ) {
    super(message);
    this.name = 'WorktreeRemovalError';
  }
}

function lstatOrMissing(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function recordContainsSubmodules(gitDir: string): boolean {
  return lstatOrMissing(join(gitDir, 'modules')) !== undefined;
}

function worktreeRecordFolder(gitDir: string, pointer: string): string {
  // worktree.useRelativePaths makes the pointer relative to the Git record.
  return canonicalizePath(dirname(resolve(gitDir, pointer.trim())));
}

async function registeredWorktreeRecords(
  commonDir: string,
  folder: string,
): Promise<string[]> {
  const records = join(commonDir, 'worktrees');
  const expected = canonicalizePath(folder);
  const matched: string[] = [];
  for (const entry of await readdir(records, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const gitDir = join(records, entry.name);
    const pointer = await readSmallRegularFile(
      join(gitDir, 'gitdir'),
      8 * 1024,
    ).catch(() => null);
    if (
      !pointer ||
      worktreeRecordFolder(gitDir, pointer.toString('utf8')) !== expected
    )
      continue;
    matched.push(gitDir);
  }
  if (matched.length === 0)
    throw new Error('The listed worktree Git record could not be read.');
  return matched;
}

async function registeredWorktreeContainsSubmodules(
  commonDir: string,
  folder: string,
): Promise<boolean> {
  return (await registeredWorktreeRecords(commonDir, folder)).some(
    recordContainsSubmodules,
  );
}

/** #4771: why a discard keeps the Session's branch, or `undefined`. */
function branchKeptReason(
  tip: string,
  expectedHead: string,
  checkouts: { elsewhere: boolean },
): 'moved' | 'checked-out-elsewhere' | undefined {
  if (tip !== expectedHead) return 'moved';
  return checkouts.elsewhere ? 'checked-out-elsewhere' : undefined;
}

const UNCOMMITTED_REFUSAL = {
  kind: 'refused',
  reason: 'uncommitted-changes',
} as const;

const TASK_WORKTREE_REFUSALS = {
  'task-worktree-locked':
    'Git has the previous Task worktree locked. Reconnect its drive or unlock it with git worktree unlock, then dispatch again.',
  'task-worktree-create-unfinished':
    "Git did not finish creating this Task's worktree. Remove it with git worktree remove --force --force, then dispatch again.",
  'task-worktree-has-submodules':
    'Git still holds submodule data for the previous Task worktree. Save it, then remove this worktree with Git before retrying.',
  'task-worktree-project-dirty':
    'The Project folder has uncommitted changes. Commit or discard them in Git, then dispatch again.',
  'task-worktree-path-occupied':
    "Something already occupies the Task's worktree path. Move it or choose another worktree folder, then dispatch again.",
  'task-worktree-branch-in-use':
    "Another worktree has the Task's branch checked out. Switch that worktree to another branch, then dispatch again.",
  'task-worktree-base-unavailable':
    'Git could not find the worktree base. Choose an existing branch or commit for the base, then dispatch again.',
  'task-worktree-repository-config':
    "Station could not use the repository's Git configuration. Review it or choose a shared workspace, then dispatch again.",
} as const;

export interface TaskWorktreeRefusal {
  code: keyof typeof TASK_WORKTREE_REFUSALS;
  worktreePath?: string;
}

export class WorktreePreparationError extends Error {
  readonly taskMessage: string;
  constructor(
    readonly refusal: TaskWorktreeRefusal,
    detail?: string,
  ) {
    super(detail ?? TASK_WORKTREE_REFUSALS[refusal.code]);
    this.taskMessage = TASK_WORKTREE_REFUSALS[refusal.code];
  }
}

class TaskPreviousWorktreeError extends WorktreePreparationError {
  constructor(
    readonly code:
      | 'task-worktree-locked'
      | 'task-worktree-create-unfinished'
      | 'task-worktree-has-submodules',
    readonly worktreePath: string,
  ) {
    super({ code, worktreePath });
  }
}

export class SessionWorktreeAddUnfinishedError extends Error {
  constructor() {
    super(
      'Git did not finish creating this chat’s worktree. Remove the unfinished worktree with Git, then start again.',
    );
  }
}

function gitRefusedLockedWorktree(stderr: string): boolean {
  return /^fatal: cannot remove a locked working tree(?:[,;]|\r?\n|$)/.test(
    stderr,
  );
}

const BRANCH_UNREADABLE = {
  kind: 'refused',
  reason: 'branch-unreadable',
  detail: 'Git could not read this worktree’s branch.',
} as const;

const SUBMODULE_REFUSAL = { kind: 'refused', reason: 'submodules' } as const;

function gitRefusedDirtyWorktree(stderr: string): boolean {
  return /^fatal: '[\s\S]*' contains modified or untracked files, use --force to delete it$/.test(
    stderr.trimEnd(),
  );
}

/** #4507: what finalizing a Task-owned worktree did. */
export type TaskWorktreeFinalization =
  | { outcome: 'removed' | 'missing' }
  | {
      outcome: 'kept';
      reason:
        | 'policy'
        | 'uncommitted'
        | 'unpushed'
        | 'session-running'
        | 'unsafe-config'
        | 'failed';
      detail?: string;
    };

interface WorktreeCleanupRequest {
  metadata: WorktreeSessionMetadata;
  terminalState: WorktreeTerminalState;
  /** Required by lifecycle cleanup; binds hostile metadata to its owner. */
  sessionId?: string;
  onPreserved?: (reason: WorktreeCleanupPreservedReason) => void;
}

type GitCommandResult = {
  stdout: string;
  stderr: string;
  code: number;
  signal?: NodeJS.Signals;
};

export interface GitCommandRunner {
  run(
    args: string[],
    options?: {
      cwd?: string;
      allowCodes?: number[];
      /** Resolve whatever the exit code is; the caller reads it. */
      allowAnyCode?: boolean;
      env?: NodeJS.ProcessEnv;
      /** Stop the command when it runs longer than this. */
      timeoutMs?: number;
    },
  ): Promise<GitCommandResult>;
}

/**
 * #4507: how long one git command (or opening a repository) may take before
 * provisioning, adoption or finalization gives up on it. Generous, since a
 * first checkout of a large repository is slow; its purpose is that a hung
 * command cannot hold a Task's or a repository's queue forever.
 */
const DEFAULT_GIT_COMMAND_TIMEOUT_MS = 300_000;

const GIT_SUBCOMMANDS = new Set([
  'branch',
  'rev-list',
  'rev-parse',
  'status',
  'worktree',
]);

/** The subcommand a git argument list runs, for messages (never its paths). */
function gitSubcommand(args: readonly string[]): string {
  return args.find((arg) => GIT_SUBCOMMANDS.has(arg)) ?? 'command';
}

class GitCommandTimeoutError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(`${label} did not finish within ${timeoutMs} ms`);
    this.name = 'GitCommandTimeoutError';
  }
}

/**
 * Settles with `pending`, or rejects once `timeoutMs` passes. A value that
 * arrives after the deadline is handed to `onLate` (to release it).
 */
function withinDeadline<T>(
  pending: Promise<T>,
  timeoutMs: number,
  label: string,
  onLate?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      reject(new GitCommandTimeoutError(label, timeoutMs));
    }, timeoutMs);
    timer.unref?.();
    pending.then(
      (value) => {
        clearTimeout(timer);
        if (expired) onLate?.(value);
        else resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        if (!expired) reject(error);
      },
    );
  });
}

const DEFAULT_BRANCH_PREFIX = 'station/session';
/** #4507: a Task-owned worktree's branch prefix unless the policy names one. */
const DEFAULT_TASK_BRANCH_PREFIX = 'station/task';

/**
 * #4507: the identity a Task-owned worktree's path and branch are derived
 * from. Prefixed so it can never equal a Session thread id's segment.
 */
function taskWorktreeOwnerKey(taskId: string): string {
  return `task-${taskId}`;
}
const DEFAULT_BASE_REF = 'HEAD';

function shouldUseWorktreeIsolation(
  isolation?: WorkspaceIsolationConfig,
): isolation is WorkspaceIsolationConfig & { mode: 'worktree' } {
  return isolation?.mode === 'worktree';
}

function validateWorktreePolicy(policy: WorktreeIsolationPolicy = {}) {
  const branchPrefix = normalizeBranchPrefix(policy.branchPrefix);
  const baseRef =
    typeof policy.baseRef === 'string' && policy.baseRef.trim()
      ? policy.baseRef.trim()
      : DEFAULT_BASE_REF;

  validateGitRefSegment(baseRef, 'baseRef');

  return {
    branchPrefix,
    baseRef,
    cleanupPolicy: resolveCleanupPolicy(policy),
    preserveOnFailure: policy.preserveOnFailure !== false,
    worktreeBaseDir:
      typeof policy.worktreeBaseDir === 'string' &&
      policy.worktreeBaseDir.trim()
        ? policy.worktreeBaseDir.trim()
        : undefined,
  };
}

function buildWorktreeBranchName(input: {
  threadId: string;
  branchPrefix?: string;
}): string {
  const branchPrefix = normalizeBranchPrefix(input.branchPrefix);
  const suffix = worktreeSessionSegment(input.threadId);
  const branch = `${branchPrefix}/${suffix}`;
  validateGitRefSegment(branch, 'branch');
  return branch;
}

/** Prove hostile persisted cleanup metadata still belongs to this session. */
export function assertWorktreeMetadataSessionBinding(
  metadata: WorktreeSessionMetadata,
  threadId: string,
): void {
  // #4507: a Task-owned worktree belongs to no Session, so no Session's exit
  // or continuation may claim it through this check.
  if (metadata.owner !== undefined)
    throw new Error('Worktree cleanup metadata is not bound to its session');
  assertWorktreeNameBinding(metadata, threadId);
}

/**
 * #4507: where a Task's worktree is made when no policy names a base
 * directory, which Task dispatch never does: beside the repository, named
 * for the Task.
 */
export function defaultTaskWorktreePath(repoRoot: string, taskId: string) {
  return join(
    defaultWorktreeBaseDir(repoRoot),
    worktreeSessionSegment(taskWorktreeOwnerKey(taskId)),
  );
}

/** #4507: prove hostile persisted metadata belongs to exactly this Task. */
function assertWorktreeMetadataTaskBinding(
  metadata: WorktreeSessionMetadata,
  taskId: string,
): void {
  if (
    !taskId ||
    metadata.owner?.kind !== 'task' ||
    metadata.owner.taskId !== taskId
  )
    throw new Error('Worktree metadata is not bound to its Task');
  assertWorktreeNameBinding(metadata, taskWorktreeOwnerKey(taskId));
}

/** Whether a worktree's branch and folder carry the name made for `threadId`. */
function worktreeNamedFor(
  metadata: Pick<WorktreeSessionMetadata, 'branch' | 'path'>,
  threadId: string,
): boolean {
  const expectedSuffix = worktreeSessionSegment(threadId);
  return (
    Boolean(expectedSuffix) &&
    metadata.branch.split('/').at(-1) === expectedSuffix &&
    basename(canonicalizePath(metadata.path)) === expectedSuffix
  );
}

function assertWorktreeNameBinding(
  metadata: WorktreeSessionMetadata,
  threadId: string,
): void {
  if (!worktreeNamedFor(metadata, threadId))
    throw new Error('Worktree cleanup metadata is not bound to its session');
}

/**
 * The worktree a Session's exit finalizes: the one its own `session.started`
 * record names and that Session owns. #4507: a Task-owned worktree outlives
 * its Sessions and is finalized when the Task finishes, so none is returned
 * for it. Nor for a later Session of a conversation (#5990): its start record
 * carries the conversation's worktree, which is named for and owned by the
 * conversation's first Session, so it is not this Session's to finalize or
 * settle.
 */
export function sessionExitWorktreeMetadata(
  events: unknown[],
  sessionId: string,
): WorktreeSessionMetadata | undefined {
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    const sessionStart = event as {
      method?: unknown;
      sessionId?: unknown;
      metadata?: unknown;
    };
    if (
      sessionStart.method !== 'session.started' ||
      sessionStart.sessionId !== sessionId
    ) {
      continue;
    }
    const metadata = sessionStart.metadata;
    if (!metadata || typeof metadata !== 'object') continue;
    const worktree = (metadata as Record<string, unknown>).worktree;
    if (!worktree || typeof worktree !== 'object') continue;
    const candidate = worktree as Partial<WorktreeSessionMetadata>;
    if (candidate.owner !== undefined) return undefined;
    if (
      candidate.mode === 'worktree' &&
      typeof candidate.repoPath === 'string' &&
      typeof candidate.path === 'string' &&
      typeof candidate.branch === 'string' &&
      typeof candidate.baseRef === 'string' &&
      (candidate.cleanupPolicy === 'cleanup' ||
        candidate.cleanupPolicy === 'preserve') &&
      typeof candidate.preserveOnFailure === 'boolean' &&
      typeof candidate.createdAt === 'string'
    ) {
      return worktreeNamedFor(candidate as WorktreeSessionMetadata, sessionId)
        ? (candidate as WorktreeSessionMetadata)
        : undefined;
    }
  }
  return undefined;
}

/** Preserve on any non-clean exit even if lifecycle projection says canceled. */
export function terminalWorktreeStateForExit(input: {
  lifecycleState: unknown;
  exitCode?: number;
  events: unknown[];
}): WorktreeTerminalState {
  const outcome = isSessionLifecycleState(input.lifecycleState)
    ? sessionLifecycleOutcome(input.lifecycleState)
    : undefined;
  // A clean terminal completion proves recovery succeeded even when its event
  // history contains an earlier runtime error.
  if (outcome === 'completed' && input.exitCode === 0) {
    return 'completed';
  }
  if (
    (input.exitCode !== undefined && input.exitCode !== 0) ||
    input.events.some(
      (event) =>
        !!event &&
        typeof event === 'object' &&
        ((event as { method?: unknown }).method === 'runtime.error' ||
          (event as { lifecycleState?: unknown }).lifecycleState === 'failed'),
    )
  ) {
    return 'failed';
  }
  if (outcome) return outcome;
  return input.exitCode === 0 ? 'completed' : 'cancelled';
}

function resolveCleanupPolicy(
  policy: WorktreeIsolationPolicy,
): WorktreeCleanupPolicy {
  return policy.cleanupOnCompletion === false ? 'preserve' : 'cleanup';
}

function normalizeBranchPrefix(branchPrefix?: string): string {
  const value = branchPrefix?.trim() || DEFAULT_BRANCH_PREFIX;
  const normalized = value.replace(/^\/+|\/+$/g, '');
  validateGitRefSegment(normalized, 'branchPrefix');
  return normalized;
}

function sanitizeRefSegment(value: string): string {
  const sanitized = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (!sanitized) {
    throw new Error('Cannot build worktree branch for an empty session id');
  }
  return sanitized;
}

/**
 * Keep the readable prefix while binding every name to the full session id.
 * The digest is 32 hex chars (128 bits): thread ids can be caller-supplied, so
 * the binding must be collision-resistant against an ATTACKER-chosen id pair —
 * a shorter truncation (48 bits) left a practical ~2^24 birthday search that
 * could alias two sessions' worktrees and let transplanted cleanup metadata
 * delete the other session's live worktree. Segment stays ≤113 chars, within
 * git ref and filesystem component limits.
 */
const WORKTREE_NAME_DIGEST_LENGTH = 32;
const WORKTREE_NAME_SUFFIX = new RegExp(
  `-[0-9a-f]{${WORKTREE_NAME_DIGEST_LENGTH}}$`,
);

export function isProvisionedWorktreeName(name: string): boolean {
  return WORKTREE_NAME_SUFFIX.test(name);
}

function worktreeSessionSegment(threadId: string): string {
  const suffix = sanitizeRefSegment(threadId);
  const digest = createHash('sha256')
    .update(threadId)
    .digest('hex')
    .slice(0, WORKTREE_NAME_DIGEST_LENGTH);
  return `${suffix}-${digest}`;
}

function validateGitRefSegment(value: string, label: string): void {
  if (!value) {
    throw new Error(`Invalid worktree ${label}: value is required`);
  }
  if (
    value.startsWith('-') ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.includes('..') ||
    value.includes('@{') ||
    value.includes('\\') ||
    /[\s~^:?*[\\]/.test(value) ||
    hasControlCharacter(value) ||
    value.split('/').some((part) => !part || part.endsWith('.lock'))
  ) {
    throw new Error(`Invalid worktree ${label}: ${value}`);
  }
}

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

function resolveWorktreeBaseDir(repoRoot: string, policyBaseDir?: string) {
  // EXPAND. `worktreeBaseDir` is a free-text policy field, so `~/worktrees`
  // would otherwise `resolve()` to a LITERAL `~` directory relative to the
  // process cwd — Station's own install root — and every worktree for the
  // session would be provisioned inside it. That is the exact failure
  // archive#3155 shipped for knowledge namespaces, and archive#3147 for file
  // previews: silent, and wrong in a place nobody looks.
  //
  // Latent rather than live today: no route, CLI command, UI surface or doc
  // sets `worktreeBaseDir` (grepped across src-server/routes, packages/cli,
  // src-ui and docs — the field is declared in the contract and read only
  // here). This is the guard being placed before the producer exists, not a
  // reachable bug being closed.
  //
  // The default branch cannot carry a tilde — it is derived from `repoRoot`,
  // itself already expanded upstream — but expanding both is simpler than a
  // conditional and cannot drift if the default ever changes.
  return resolve(
    expandTilde(policyBaseDir ?? defaultWorktreeBaseDir(repoRoot)),
  );
}

/**
 * Where Station puts a repository's session worktrees unless a policy says
 * otherwise: a `<repo>-worktrees` folder beside it.
 */
function defaultWorktreeBaseDir(repoRoot: string): string {
  return join(dirname(repoRoot), `${basename(repoRoot)}-worktrees`);
}

function assertContainedPath(
  parent: string,
  child: string,
  label: string,
): void {
  const relativePath = relative(parent, child);
  if (
    relativePath === '' ||
    relativePath.startsWith('..') ||
    relativePath.includes(`..${sep}`)
  ) {
    throw new Error(`Invalid worktree ${label}: ${child}`);
  }
}

function canonicalWorktreeEntry<T extends { path: string }>(entry: T): T {
  return { ...entry, path: canonicalizePath(entry.path) };
}

function canonicalizePath(path: string): string {
  let existingPath = resolve(path);
  const missingSegments: string[] = [];

  while (!existsSync(existingPath)) {
    const parent = dirname(existingPath);
    if (parent === existingPath) {
      return resolve(path);
    }
    missingSegments.unshift(basename(existingPath));
    existingPath = parent;
  }

  return resolve(realpathSync(existingPath), ...missingSegments);
}

function assertWorktreePathPolicy(input: {
  repoRoot: string;
  worktreeBaseDir: string;
  worktreePath: string;
}): void {
  const repoRoot = canonicalizePath(input.repoRoot);
  const worktreeBaseDir = canonicalizePath(input.worktreeBaseDir);
  const worktreePath = canonicalizePath(input.worktreePath);
  const pathRelativeToRepo = relative(repoRoot, worktreePath);

  if (worktreeBaseDir === repoRoot || worktreePath === repoRoot) {
    throw new Error('Invalid worktree path: cannot use repository root');
  }
  if (
    pathRelativeToRepo &&
    !pathRelativeToRepo.startsWith('..') &&
    !pathRelativeToRepo.includes(`..${sep}`)
  ) {
    throw new Error(
      'Invalid worktree path: cannot provision inside repository root',
    );
  }

  assertContainedPath(worktreeBaseDir, worktreePath, 'path');
}

export function cleanupPolicyForTerminalState(
  metadata: WorktreeSessionMetadata,
  terminalState: WorktreeTerminalState,
): WorktreeCleanupPolicy {
  if (terminalState === 'failed' && metadata.preserveOnFailure) {
    return 'preserve';
  }
  return metadata.cleanupPolicy;
}

function usesWorktreeAddGrace(args: readonly string[]): boolean {
  return (
    OWN_PROCESS_GROUP &&
    args.some((arg, index) => arg === 'worktree' && args[index + 1] === 'add')
  );
}

export class SpawnGitCommandRunner implements GitCommandRunner {
  async run(
    args: string[],
    options: {
      cwd?: string;
      allowCodes?: number[];
      allowAnyCode?: boolean;
      env?: NodeJS.ProcessEnv;
      timeoutMs?: number;
    } = {},
  ): Promise<GitCommandResult> {
    const allowCodes = options.allowCodes ?? [0];
    return await new Promise((resolve, reject) => {
      const child = spawnGit(args, {
        cwd: options.cwd,
        env: { ...options.env, LC_ALL: 'C' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      // Git can unlink an initializing worktree on SIGTERM.
      const timer =
        options.timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              if (usesWorktreeAddGrace(args)) stopProcessTree(child);
              else child.kill('SIGKILL');
            }, options.timeoutMs);
      timer?.unref?.();
      child.on('close', () => clearTimeout(timer));
      let stdout = '';
      let stderr = '';

      // stdio is explicitly piped above, so these streams are always present.
      const childStdout = child.stdout as NonNullable<typeof child.stdout>;
      const childStderr = child.stderr as NonNullable<typeof child.stderr>;
      childStdout.setEncoding('utf8');
      childStderr.setEncoding('utf8');
      childStdout.on('data', (chunk) => {
        stdout += chunk;
      });
      childStderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('error', reject);
      child.on('close', (code, signal) => {
        const exitCode = code ?? 1;
        const result = {
          stdout,
          stderr,
          code: exitCode,
          ...(signal ? { signal } : {}),
        };
        if (
          options.allowAnyCode ||
          (!signal && allowCodes.includes(exitCode))
        ) {
          resolve(result);
          return;
        }
        reject(
          new Error(
            `git ${args.join(' ')} failed with ${signal ?? `code ${exitCode}`}: ${
              stderr.trim() || stdout.trim()
            }`,
          ),
        );
      });
    });
  }
}

export class WorktreeProvisioningService {
  /**
   * #4507: Task provisioning runs one at a time per repository in this
   * process. `worktree add` changes the repository's shared state (the first
   * one creates its `worktrees` directory), and creation refuses when the
   * repository changed while it was preparing, so two concurrent creations
   * in one repository would refuse each other.
   */
  private readonly repositoryQueue = createKeyedSerialQueue();
  private readonly git: GitCommandRunner;
  private readonly ownRepository: (
    folder: string,
    projectRoot: string,
    options: { newWorktree?: true },
  ) => Promise<LiveRepository>;

  constructor(
    git: GitCommandRunner = new SpawnGitCommandRunner(),
    /**
     * The repository a Project folder may be provisioned from, opened for
     * the checkout `worktree add` makes (`requireLiveRepository`: its own
     * git directory named, Station's judged copy of its config as the
     * common directory). Replaceable for tests that script the runner.
     */
    ownRepository: (
      folder: string,
      projectRoot: string,
      options: { newWorktree?: true },
    ) => Promise<LiveRepository> = requireLiveRepository,
    /** #4507: see {@link DEFAULT_GIT_COMMAND_TIMEOUT_MS}. */
    options: { commandTimeoutMs?: number } = {},
  ) {
    const timeoutMs =
      options.commandTimeoutMs ?? DEFAULT_GIT_COMMAND_TIMEOUT_MS;
    this.git = {
      run: (args, runOptions) =>
        withinDeadline(
          git.run(args, { ...runOptions, timeoutMs }),
          timeoutMs +
            (usesWorktreeAddGrace(args) ? 2 * GROUP_KILL_GRACE_MS : 0),
          `git ${gitSubcommand(args)}`,
        ),
    };
    this.ownRepository = (folder, projectRoot, openOptions) =>
      withinDeadline(
        ownRepository(folder, projectRoot, openOptions),
        timeoutMs,
        'Opening the repository',
        (late) => void late.dispose(),
      );
  }

  /** Read-only continuation proof, sharing cleanup's hostile-metadata checks. */
  async assertSessionWorkspace(
    metadata: WorktreeSessionMetadata,
    ownerThreadId: string,
  ): Promise<void> {
    assertWorktreeMetadataSessionBinding(metadata, ownerThreadId);
    await this.assertRecordedWorktreeReady(metadata);
  }

  /** #4507: read-only proof that a Task's recorded worktree is still its own. */
  async assertTaskWorkspace(
    metadata: WorktreeSessionMetadata,
    taskId: string,
  ): Promise<void> {
    assertWorktreeMetadataTaskBinding(metadata, taskId);
    await this.assertRecordedWorktreeReady(metadata);
  }

  /**
   * #4507: the one worktree a Task's Sessions run in. Idempotent per Task:
   * the recorded worktree is verified and reused; a registered worktree at
   * the Task's own derived path and branch is adopted; otherwise one is
   * created. Callers serialize calls for one Task and record the result on
   * the Task before anything else can observe it.
   */
  async provisionForTask(
    request: TaskWorktreeProvisionRequest,
  ): Promise<TaskWorktreeProvisionResult> {
    if (request.recorded) {
      assertWorktreeMetadataTaskBinding(request.recorded, request.taskId);
      // A recorded worktree removed by hand, or left behind when its
      // repository moved, is provisioned again (below) rather than leaving
      // the Task undispatchable. One that exists must still be git's own
      // registration on its branch.
      if (existsSync(request.recorded.path)) {
        await this.assertRecordedWorktreeReady(request.recorded);
        return { metadata: request.recorded, provenance: 'reused' };
      }
    }
    return await this.inRepositoryQueue(request.repoPath, () =>
      this.provisionNewTaskWorktree(request),
    );
  }

  private async provisionNewTaskWorktree(
    request: TaskWorktreeProvisionRequest,
  ): Promise<TaskWorktreeProvisionResult> {
    const owner: WorktreeTaskOwner = { kind: 'task', taskId: request.taskId };
    const ownerKey = taskWorktreeOwnerKey(request.taskId);
    const policy = validateWorktreePolicy({
      ...request.isolation.policy,
      branchPrefix:
        request.isolation.policy?.branchPrefix ?? DEFAULT_TASK_BRANCH_PREFIX,
    });
    const found = await this.registeredOwnerWorktree(
      request.repoPath,
      ownerKey,
      owner,
      policy,
    );
    if (found.kind === 'registered')
      return { metadata: found.metadata, provenance: 'adopted' };
    if (found.checkedOutElsewhere)
      throw new WorktreePreparationError({
        code: 'task-worktree-branch-in-use',
      });
    // The Task's own branch outlived its checkout (removed by hand, or the
    // repository moved): forget only this branch's registrations whose
    // folders are gone, then check the branch out again instead of refusing
    // it. Other worktrees' records are never touched, even when their
    // folders are missing (an unmounted volume, a move in progress).
    const staleRecords = found.staleOwnRecord
      ? [...found.staleElsewhere, found.staleOwnRecord]
      : found.staleElsewhere;
    for (const stale of staleRecords) {
      if (stale.locked) {
        await this.assertWorktreeAddFinished(
          stale,
          found.repoRoot,
          owner,
          found.commonDir,
        );
        throw new TaskPreviousWorktreeError('task-worktree-locked', stale.path);
      }
      if (lstatOrMissing(stale.path))
        throw new Error('The previous Task worktree is back on disk.');
      if (
        await registeredWorktreeContainsSubmodules(found.commonDir, stale.path)
      )
        throw new TaskPreviousWorktreeError(
          'task-worktree-has-submodules',
          stale.path,
        );
    }
    for (const stale of staleRecords)
      await this.forgetMissingRegistration(
        found.repoRoot,
        found.commonDir,
        stale.path,
      );
    const startedAt = performance.now();
    try {
      const metadata = await this.createWorktree({
        repoPath: request.repoPath,
        ownerKey,
        owner,
        policy,
        reuseOwnBranch: true,
      });
      worktreeProvisionTotal.add(1, {
        outcome: 'success',
        provider_kind: request.providerKind,
        reason: 'created',
      });
      return { metadata, provenance: 'created' };
    } catch (error) {
      worktreeProvisionTotal.add(1, {
        outcome: 'failure',
        provider_kind: request.providerKind,
        reason: errorReason(error),
      });
      throw error;
    } finally {
      worktreeProvisionDuration.record(performance.now() - startedAt, {
        provider_kind: request.providerKind,
      });
    }
  }

  /**
   * #4507: the repository and the Task's worktree, each opened through the
   * judged-config reader. A refused config is the worktree kept as
   * `unsafe-config`; any other open failure is thrown.
   */
  private async openCheckedForFinalization(
    metadata: WorktreeSessionMetadata,
  ): Promise<
    | { repository: LiveRepository; worktree: LiveRepository }
    | { kept: TaskWorktreeFinalization }
  > {
    const unsafe = (error: RepositoryConfigRefusedError) => ({
      kept: {
        outcome: 'kept' as const,
        reason: 'unsafe-config' as const,
        detail: unsafeConfigDetail(error.keys),
      },
    });
    let repository: LiveRepository;
    try {
      repository = await this.ownRepository(
        metadata.repoPath,
        metadata.repoPath,
        { newWorktree: true },
      );
    } catch (error) {
      if (error instanceof RepositoryConfigRefusedError) return unsafe(error);
      throw error;
    }
    try {
      const worktree = await this.ownRepository(
        metadata.path,
        metadata.path,
        {},
      );
      return { repository, worktree };
    } catch (error) {
      await repository.dispose();
      if (error instanceof RepositoryConfigRefusedError) return unsafe(error);
      throw error;
    }
  }

  /** #4507: forget a Task's exact Git record after its checkout disappears. */
  private async forgetMissingRegistration(
    repoRoot: string,
    commonDir: string,
    folder: string,
  ): Promise<void> {
    if (await registeredWorktreeContainsSubmodules(commonDir, folder))
      throw new TaskPreviousWorktreeError(
        'task-worktree-has-submodules',
        folder,
      );
    const repository = await this.ownRepository(repoRoot, repoRoot, {
      newWorktree: true,
    });
    let result: GitCommandResult;
    try {
      if (lstatOrMissing(folder))
        throw new Error('The previous Task worktree is back on disk.');
      result = await this.git.run(
        [
          '-C',
          repository.top,
          ...repository.repoArgs,
          'worktree',
          'remove',
          '--',
          folder,
        ],
        { allowAnyCode: true, env: repository.env },
      );
    } finally {
      await repository.dispose();
    }
    if (result.code === 0) return;
    if (result.code === 128 && gitRefusedLockedWorktree(result.stderr))
      throw new TaskPreviousWorktreeError('task-worktree-locked', folder);
    throw new Error('Git could not clear the previous Task worktree record.');
  }

  private async inRepositoryQueue<T>(
    repoPath: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.repositoryQueue.run(canonicalizePath(repoPath), operation);
  }

  /**
   * #4507: Task-terminal finalization of a Task-owned worktree. Removal
   * deletes the checkout and its branch, so it happens only when nothing
   * would be lost: the policy allows it, no Session in the worktree has a
   * running turn, the checkout has no uncommitted or untracked change, and
   * the branch has no commit that only it holds (none that a remote-tracking
   * ref or another local branch does not also reach). A squash merge leaves
   * the branch's own commits off the base branch, so "merged" is not the
   * test; being on a remote is. Anything else keeps the worktree and branch
   * and says why.
   */
  async finalizeForTask(request: {
    metadata: WorktreeSessionMetadata;
    taskId: string;
    terminalState: WorktreeTerminalState;
    /** Whether a Session in this directory has a running turn. */
    isWorkspaceBusy?: (path: string) => boolean;
  }): Promise<TaskWorktreeFinalization> {
    const { metadata } = request;
    assertWorktreeMetadataTaskBinding(metadata, request.taskId);
    // Gone already (removed by hand, or its repository moved): nothing to
    // remove, and its branch, if any, is left alone.
    if (!existsSync(metadata.path)) return { outcome: 'missing' };
    if (
      cleanupPolicyForTerminalState(metadata, request.terminalState) ===
      'preserve'
    ) {
      await this.preserve({ metadata, terminalState: request.terminalState });
      return { outcome: 'kept', reason: 'policy' };
    }
    if (request.isWorkspaceBusy?.(metadata.path))
      return { outcome: 'kept', reason: 'session-running' };
    await this.assertRegisteredCleanupTarget(metadata);
    // Every git call below runs through Station's judged copy of the
    // repository's config, as creation does (#2411): `status` and a
    // non-forced `worktree remove` run clean filters, and the repository's
    // own config (a member-writable file) may name one. A config that
    // defines such a program keeps the worktree; nothing is run.
    const opened = await this.openCheckedForFinalization(metadata);
    if ('kept' in opened) return opened.kept;
    const { repository, worktree } = opened;
    try {
      const repo = ['-C', repository.top, ...repository.repoArgs];
      const env = repository.env;
      const changes = await this.git.run(
        [
          '-C',
          worktree.top,
          ...worktree.repoArgs,
          'status',
          '--porcelain',
          '--untracked-files=all',
        ],
        { env: worktree.env },
      );
      if (changes.stdout.trim())
        return {
          outcome: 'kept',
          reason: 'uncommitted',
          detail: 'The worktree has uncommitted or untracked changes.',
        };
      const branchRef = `refs/heads/${metadata.branch}`;
      // The tip checked here is the only one the branch may be deleted at.
      const tip = (
        await this.git.run(
          [
            ...repo,
            'rev-parse',
            '--verify',
            '--end-of-options',
            `${branchRef}^{commit}`,
          ],
          { env },
        )
      ).stdout.trim();
      // The Task's branch must be a branch, not a symbolic ref to another
      // one (something in the worktree can repoint it at `main`): every
      // check below would then judge, and the deletion reach, that other
      // branch.
      const symbolic = await this.git.run(
        [...repo, 'symbolic-ref', '-q', branchRef],
        { allowCodes: [0, 1, 128], env },
      );
      if (symbolic.code === 0)
        return {
          outcome: 'kept',
          reason: 'failed',
          detail: `Branch ${metadata.branch} is a symbolic ref to ${symbolic.stdout.trim()}; nothing was removed.`,
        };
      const unique = await this.git.run(
        [
          ...repo,
          'rev-list',
          '--max-count=1',
          tip,
          '--not',
          '--remotes',
          // `--exclude` patterns for `--branches` are branch names without
          // `refs/heads/`; a prefixed one excludes nothing, and the Task's
          // own branch would then count as another branch reaching its
          // commits.
          `--exclude=${metadata.branch}`,
          '--branches',
        ],
        { env },
      );
      if (unique.stdout.trim())
        return {
          outcome: 'kept',
          reason: 'unpushed',
          detail: `Branch ${metadata.branch} has commits no remote or other branch has.`,
        };
      // Without `--force`, so git itself refuses a worktree that gained a
      // change after the checks above (a turn starting, a terminal write):
      // the change is kept, never deleted.
      const removed = await this.git.run(
        [...repo, 'worktree', 'remove', metadata.path],
        { allowCodes: [0, 128], env },
      );
      if (removed.code !== 0) {
        if (gitRefusedDirtyWorktree(removed.stderr))
          return {
            outcome: 'kept',
            reason: 'uncommitted',
            detail: 'The worktree gained changes while it was being finalized.',
          };
        throw new Error(
          `git worktree remove failed: ${removed.stderr.trim() || removed.stdout.trim()}`,
        );
      }
      // Deleted only if the branch still points at the tip that was
      // checked: a commit made since moves it, and git refuses. Run against
      // the repository's real git directory, never the judged copy: where
      // links need privilege the copy's `packed-refs` is a copy, and a
      // deletion there would rewrite only the copy while the branch lived
      // on. `update-ref` runs no filters; the only program it can start is
      // the `reference-transaction` hook, and the git runner already sets
      // `core.hooksPath` to the null device for every call (`spawnGit`), so
      // no hook runs. Nothing here may set `core.hooksPath` again: a later
      // `-c` would win over the runner's.
      const real = ['--git-dir', repository.commonDir];
      const deleted = await this.git.run(
        // `--no-deref`: a branch repointed after the check above is deleted
        // itself, never the branch it points to.
        [...real, 'update-ref', '--no-deref', '-d', branchRef, tip],
        { allowCodes: [0, 1, 128] },
      );
      if (deleted.code !== 0) {
        // Only "is at <new> but expected <tip>" means the branch moved; a
        // stale lock, an unknown repository extension or an ownership
        // refusal is a failure to delete, not new work.
        const moved = /but expected/.test(deleted.stderr);
        return {
          outcome: 'kept',
          reason: moved ? 'unpushed' : 'failed',
          detail: moved
            ? `The worktree was removed; branch ${metadata.branch} moved while it was being finalized and is kept.`
            : `The worktree was removed; branch ${metadata.branch} could not be deleted: ${deleted.stderr.trim() || `git exited ${deleted.code}`}`,
        };
      }
      // Never report a branch removed that still exists.
      const remaining = await this.git.run(
        [...real, 'rev-parse', '--verify', '--quiet', branchRef],
        { allowCodes: [0, 1, 128] },
      );
      if (remaining.code === 128)
        return {
          outcome: 'kept',
          reason: 'failed',
          detail: `The worktree was removed; whether branch ${metadata.branch} is gone could not be confirmed.`,
        };
      if (remaining.code === 0)
        return {
          outcome: 'kept',
          reason: 'failed',
          detail: `The worktree was removed, but branch ${metadata.branch} is still present.`,
        };
    } finally {
      await worktree.dispose();
      await repository.dispose();
    }
    worktreeCleanupTotal.add(1, {
      outcome: 'success',
      policy: 'cleanup',
      terminal_state: request.terminalState,
    });
    return { outcome: 'removed' };
  }

  /**
   * #4771: whether a Session's own worktree is untouched by any removal: its
   * folder is a plain directory holding a linked worktree and git registers
   * it on the Session's branch. Throws for metadata not bound to the Session.
   */
  async isSessionWorktreeIntact(
    metadata: WorktreeSessionMetadata,
    sessionId: string,
  ): Promise<boolean> {
    assertWorktreeMetadataSessionBinding(metadata, sessionId);
    return (
      (await this.sessionWorktreeShape(metadata)) === 'directory' &&
      (await this.cleanupTargetRegistered(metadata))
    );
  }

  /**
   * #4771: the facts a settlement of a Session's worktree is judged on: the
   * branch's head commit, whether the checkout has uncommitted or untracked
   * changes, and whether another checkout has the branch. `status` runs
   * through Station's judged copy of the repository's config, as
   * finalization does (#2411).
   */
  async inspectSessionWorktree(
    metadata: WorktreeSessionMetadata,
    sessionId: string,
    allowMissingFolder = false,
  ): Promise<SessionWorktreeInspection> {
    assertWorktreeMetadataSessionBinding(metadata, sessionId);
    const shape = await this.sessionWorktreeShape(metadata);
    if (shape === 'missing') {
      if (!allowMissingFolder) return { kind: 'missing' };
      const checkouts = await this.branchCheckouts(metadata);
      const opened = await this.openOwnRepository(metadata);
      if ('refused' in opened) return opened.refused;
      try {
        const tip = await this.ownBranchTip(opened.repository, metadata.branch);
        if (tip.kind === 'refused') return tip;
        return {
          kind: 'folder-missing',
          ...inspectionLock(checkouts.atPath),
          pathListed: checkouts.atPath !== undefined,
          ...(tip.kind === 'tip' ? { head: tip.commit } : {}),
          checkedOutElsewhere: checkouts.elsewhere,
          containsSubmodules:
            checkouts.registered &&
            (await registeredWorktreeContainsSubmodules(
              opened.repository.commonDir,
              metadata.path,
            )),
        };
      } finally {
        await opened.repository.dispose();
      }
    }
    if (shape !== 'directory')
      return { kind: 'refused', reason: shape, detail: SHAPE_DETAIL[shape] };
    const checkouts = await this.branchCheckouts(metadata);
    if (!checkouts.registered) {
      const opened = await this.openOwnRepository(metadata);
      if ('refused' in opened) return opened.refused;
      try {
        const tip = await this.ownBranchTip(opened.repository, metadata.branch);
        if (tip.kind === 'refused') return tip;
        return checkouts.atPath
          ? {
              kind: 'different-checkout',
              reason: differentCheckout(checkouts.atPath),
            }
          : { kind: 'unregistered-folder' };
      } finally {
        await opened.repository.dispose();
      }
    }
    const dotGit = join(metadata.path, '.git');
    const layout = await locateGitDirectories(
      metadata.path,
      dotGit,
      await lstat(dotGit, { bigint: true }),
    );
    if (layout && dirname(layout.commonDir) === layout.gitDir) {
      return {
        kind: 'refused',
        reason: 'unsafe-config',
        detail:
          'This delegated worktree has private Git storage. Use Git in its checkout to manage its output.',
      };
    }
    const opened = await this.openCheckedForFinalization(metadata);
    if ('kept' in opened)
      return {
        kind: 'refused',
        reason: 'unsafe-config',
        detail: ('detail' in opened.kept && opened.kept.detail) || '',
      };
    const { repository, worktree } = opened;
    try {
      const head = await this.ownBranchTip(repository, metadata.branch);
      if (head.kind === 'missing') return head;
      if (head.kind === 'refused') return head;
      return {
        kind: 'present',
        head: head.commit,
        ...(await this.worktreeStatus(worktree)),
        containsSubmodules:
          layout !== null && recordContainsSubmodules(layout.gitDir),
        ...inspectionLock(checkouts.atPath),
        checkedOutElsewhere: checkouts.elsewhere,
      };
    } finally {
      await worktree.dispose();
      await repository.dispose();
    }
  }

  /**
   * #4771: the branch `baseRef` names now and whether its tip contains
   * `commit`, read in the worktree's repository. A base must name a local or
   * remote-tracking branch: a branch name is read as `refs/heads/<name>`, so
   * a tag of the same name cannot stand in for it; any spelling of `HEAD` is
   * the branch it has checked out, and detached when it has none. A tag or a
   * commit id names no branch to keep onto. Replacement objects are ignored,
   * so a replace ref cannot make an unrelated commit look contained.
   */
  async baseContainment(
    metadata: WorktreeSessionMetadata,
    commit: string,
  ): Promise<
    | {
        kind: 'contained' | 'not-contained';
        baseTip: string;
        baseBranch: string;
      }
    | { kind: 'unresolvable' }
    | { kind: 'detached' }
  > {
    const repo = ['-C', metadata.repoPath];
    const env = { GIT_NO_REPLACE_OBJECTS: '1' };
    const base = await this.resolveBaseBranch(metadata);
    if (base.kind !== 'branch') return base;
    const ancestor = await this.git.run(
      [...repo, 'merge-base', '--is-ancestor', commit, base.tip],
      { allowCodes: [0, 1], env },
    );
    return {
      kind: ancestor.code === 0 ? 'contained' : 'not-contained',
      baseTip: base.tip,
      baseBranch: base.name,
    };
  }

  /** #4771: see {@link baseContainment}. */
  private async resolveBaseBranch(
    metadata: WorktreeSessionMetadata,
  ): Promise<
    | { kind: 'branch'; name: string; tip: string }
    | { kind: 'unresolvable' }
    | { kind: 'detached' }
  > {
    const ref = metadata.baseRef;
    const named = ref.startsWith('refs/')
      ? undefined
      : await this.refTip(metadata, `refs/heads/${ref}`);
    if (named) return { kind: 'branch', name: ref, tip: named };
    const fullName = ref.startsWith('refs/')
      ? ref
      : await this.symbolicFullName(metadata, ref);
    const branch = /^refs\/(?:heads|remotes)\/(.+)$/.exec(fullName)?.[1];
    if (branch) {
      const tip = await this.refTip(metadata, fullName);
      return tip
        ? { kind: 'branch', name: branch, tip }
        : { kind: 'unresolvable' };
    }
    // `HEAD`, `@` or (on a case-insensitive filesystem) `head` while the
    // checkout is detached all print as `HEAD` in some case. Any other name
    // that is not a full ref (`ORIG_HEAD`, `FETCH_HEAD`) is not a checkout,
    // so it is unresolvable rather than detached.
    return fullName.toUpperCase() === 'HEAD'
      ? { kind: 'detached' }
      : { kind: 'unresolvable' };
  }

  private async symbolicFullName(
    metadata: WorktreeSessionMetadata,
    ref: string,
  ): Promise<string> {
    const named = await this.git.run(
      [
        '-C',
        metadata.repoPath,
        'rev-parse',
        '--symbolic-full-name',
        '--end-of-options',
        ref,
      ],
      { allowCodes: [0, 128], env: { GIT_NO_REPLACE_OBJECTS: '1' } },
    );
    // `--end-of-options` is echoed on its own line before the name.
    return named.code === 0
      ? (named.stdout.trim().split('\n').at(-1) ?? '').replace(
          /^--end-of-options$/,
          '',
        )
      : '';
  }

  /** The commit a full ref name points at, or `undefined`. */
  private async refTip(
    metadata: WorktreeSessionMetadata,
    fullName: string,
  ): Promise<string | undefined> {
    const tip = await this.git.run(
      [
        '-C',
        metadata.repoPath,
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        `${fullName}^{commit}`,
      ],
      { allowCodes: [0, 1, 128], env: { GIT_NO_REPLACE_OBJECTS: '1' } },
    );
    const commit = tip.stdout.trim();
    return tip.code === 0 && FULL_COMMIT.test(commit) ? commit : undefined;
  }

  /**
   * #4771: removes exactly the worktree and branch Station created for this
   * Session, and nothing else. Converges: a worktree or branch already gone
   * is not an error. The branch is deleted only at `expectedHead`, the head
   * the decision was made on, and only while no other checkout has it; any
   * refusal happens before anything is removed. Once an earlier attempt
   * removed the worktree, a branch that moved or is checked out elsewhere is
   * kept and the result says why.
   */
  async discardSessionWorktree(request: {
    metadata: WorktreeSessionMetadata;
    sessionId: string;
    expectedHead: string;
    acceptUncommittedLoss: boolean;
  }): Promise<SessionWorktreeDiscard> {
    const { metadata } = request;
    assertWorktreeMetadataSessionBinding(metadata, request.sessionId);
    const shape = await this.sessionWorktreeShape(metadata);
    if (shape !== 'directory' && shape !== 'missing')
      return { kind: 'refused', reason: shape, detail: SHAPE_DETAIL[shape] };
    const checkouts = await this.branchCheckouts(metadata);
    const opened = await this.openOwnRepository(metadata);
    if ('refused' in opened) return opened.refused;
    const repository = opened.repository;
    try {
      const tip = await this.ownBranchTip(repository, metadata.branch);
      if (tip.kind === 'refused') return tip;
      const kept =
        tip.kind === 'tip'
          ? branchKeptReason(tip.commit, request.expectedHead, checkouts)
          : undefined;
      // Nothing removed yet: refuse rather than leave a half discard.
      if (kept && checkouts.registered && shape === 'directory')
        return {
          kind: 'refused',
          reason:
            kept === 'moved' ? 'branch-moved' : 'branch-checked-out-elsewhere',
        };
      let removed: {
        hadUncommittedChanges?: boolean;
        ignoredEntries?: number;
      } = {};
      if (checkouts.registered) {
        const result = await this.removeOwnWorktree(
          repository,
          metadata,
          request.acceptUncommittedLoss,
        );
        if (result.kind === 'refused') return result;
        removed = result;
      } else if (shape === 'directory') {
        // #5990: the folder is on disk and Git does not list it as this
        // chat's worktree. That is what an interrupted `git worktree remove`
        // leaves (Git drops the registration even when it could not delete
        // every file), and also what a folder someone has since put to
        // another use looks like. Station cannot tell the two apart and
        // deletes neither: a person removes the folder, and discards again.
        // Without this refusal the branch would go and the discard would be
        // recorded while the folder was still there.
        return {
          kind: 'refused',
          reason: checkouts.atPath
            ? differentCheckout(checkouts.atPath)
            : 'folder-left',
        };
      }
      const branch =
        tip.kind === 'tip' && !kept
          ? await this.deleteOwnBranch(repository, metadata.branch, tip.commit)
          : { removed: false, ...(kept ? { kept } : {}) };
      return {
        kind: 'discarded',
        removedWorktree: checkouts.registered,
        removedBranch: branch.removed,
        ...('kept' in branch && branch.kept ? { branchKept: branch.kept } : {}),
        ...removed,
      };
    } finally {
      await repository.dispose();
    }
  }

  /**
   * #4771: why Session-exit cleanup must not hand this worktree path to git
   * (a symlink, a non-directory or another repository), or `undefined`.
   * `worktree remove --force` would delete through it.
   */
  async sessionWorktreeRemovalProblem(
    metadata: WorktreeSessionMetadata,
  ): Promise<string | undefined> {
    const shape = await this.sessionWorktreeShape(metadata);
    return shape === 'not-a-directory' || shape === 'replaced'
      ? SHAPE_DETAIL[shape]
      : undefined;
  }

  /** #4771: the shape check; see {@link SessionWorktreeShape}. */
  private async sessionWorktreeShape(
    metadata: WorktreeSessionMetadata,
  ): Promise<SessionWorktreeShape> {
    const top = await this.git.run(
      ['-C', metadata.repoPath, 'rev-parse', '--show-toplevel'],
      { allowCodes: [0, 128] },
    );
    if (
      top.code !== 0 ||
      canonicalizePath(top.stdout.trim()) !==
        canonicalizePath(metadata.repoPath)
    )
      return 'repository-missing';
    const entry = lstatOrMissing(metadata.path);
    if (!entry) return 'missing';
    if (entry.isSymbolicLink() || !entry.isDirectory())
      return 'not-a-directory';
    // A linked worktree has a `.git` file; a directory there is another
    // repository, and none at all is not a worktree git can operate.
    return lstatOrMissing(join(metadata.path, '.git'))?.isFile()
      ? 'directory'
      : 'replaced';
  }

  /** #4771: the repository, opened through the judged-config reader. */
  private async openOwnRepository(
    metadata: WorktreeSessionMetadata,
  ): Promise<
    | { repository: LiveRepository }
    | { refused: { kind: 'refused'; reason: 'unsafe-config'; detail: string } }
  > {
    try {
      return {
        repository: await this.ownRepository(
          metadata.repoPath,
          metadata.repoPath,
          { newWorktree: true },
        ),
      };
    } catch (error) {
      if (!(error instanceof RepositoryConfigRefusedError)) throw error;
      return {
        refused: {
          kind: 'refused',
          reason: 'unsafe-config',
          detail: unsafeConfigDetail(error.keys),
        },
      };
    }
  }

  /** #4771: the branch's tip, refusing a branch that is a symbolic ref. */
  private async ownBranchTip(
    repository: LiveRepository,
    branch: string,
  ): Promise<
    | { kind: 'tip'; commit: string }
    | { kind: 'missing' }
    | {
        kind: 'refused';
        reason: 'unsafe-config' | 'branch-unreadable';
        detail: string;
      }
  > {
    const repo = ['-C', repository.top, ...repository.repoArgs];
    const env = repository.env;
    const ref = `refs/heads/${branch}`;
    // A symbolic ref would make every check below, and the deletion, reach
    // the branch it points to (see `finalizeForTask`).
    const symbolic = await this.git.run([...repo, 'symbolic-ref', '-q', ref], {
      allowCodes: [0, 1, 128],
      env,
    });
    if (symbolic.code === 0)
      return {
        kind: 'refused',
        reason: 'unsafe-config',
        detail: `Branch ${branch} is a symbolic ref to ${symbolic.stdout.trim()}.`,
      };
    if (symbolic.code !== 1) return BRANCH_UNREADABLE;
    const tip = await this.git.run(
      [...repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`],
      { allowCodes: [0, 1, 128], env },
    );
    const commit = tip.stdout.trim();
    if (tip.code === 0 && FULL_COMMIT.test(commit))
      return { kind: 'tip', commit };
    if (tip.code !== 1) return BRANCH_UNREADABLE;
    // Peeling also returns 1 when an existing ref points at a missing object.
    const direct = await this.git.run(
      [...repo, 'rev-parse', '--verify', '--quiet', ref],
      { allowCodes: [0, 1, 128], env },
    );
    return direct.code === 1 && !direct.stderr.trim()
      ? { kind: 'missing' }
      : BRANCH_UNREADABLE;
  }

  /**
   * #4771: whether the checkout has uncommitted or untracked changes, and how
   * many ignored entries it holds. Ignored files are reported, not treated
   * as changes: build output would otherwise make every discard need
   * `acceptUncommittedLoss`.
   */
  private async worktreeStatus(
    worktree: LiveRepository,
  ): Promise<{ dirty: boolean; ignoredEntries: number }> {
    const changes = await this.git.run(
      [
        '-C',
        worktree.top,
        ...worktree.repoArgs,
        'status',
        '--porcelain',
        '--untracked-files=all',
        '--ignored=traditional',
      ],
      { env: worktree.env },
    );
    const lines = changes.stdout.split('\n').filter(Boolean);
    const ignoredEntries = lines.filter((line) =>
      line.startsWith('!! '),
    ).length;
    return { dirty: lines.length > ignoredEntries, ignoredEntries };
  }

  /**
   * #4771: `worktree remove`, forced only when the request accepted losing
   * uncommitted changes. The same command clears Git's record of a missing folder.
   */
  private async removeOwnWorktree(
    repository: LiveRepository,
    metadata: WorktreeSessionMetadata,
    acceptUncommittedLoss: boolean,
  ): Promise<
    | {
        kind: 'removed';
        hadUncommittedChanges?: boolean;
        ignoredEntries?: number;
      }
    | Extract<SessionWorktreeDiscard, { kind: 'refused' }>
  > {
    const hasSubmoduleStorage = () =>
      registeredWorktreeContainsSubmodules(repository.commonDir, metadata.path);
    if (await hasSubmoduleStorage()) return SUBMODULE_REFUSAL;
    let status: { dirty: boolean; ignoredEntries: number } | undefined;
    if (lstatOrMissing(metadata.path)) {
      let worktree: LiveRepository;
      try {
        worktree = await this.ownRepository(metadata.path, metadata.path, {});
      } catch (error) {
        if (error instanceof RepositoryConfigRefusedError)
          return {
            kind: 'refused',
            reason: 'unsafe-config',
            detail: unsafeConfigDetail(error.keys),
          };
        throw error;
      }
      try {
        status = await this.worktreeStatus(worktree);
      } finally {
        await worktree.dispose();
      }
      if (status.dirty && !acceptUncommittedLoss) return UNCOMMITTED_REFUSAL;
    }
    const remove = (force: boolean) =>
      this.git.run(
        [
          '-C',
          repository.top,
          ...repository.repoArgs,
          'worktree',
          'remove',
          ...(force ? ['--force'] : []),
          metadata.path,
        ],
        { allowAnyCode: true, env: repository.env },
      );
    // Git checks populated submodules before checking for uncommitted files.
    // Without that check, --force would remove even a manually populated submodule.
    let removed = await remove(false);
    if (
      removed.code === 128 &&
      removed.stderr.trimEnd() ===
        'fatal: working trees containing submodules cannot be moved or removed'
    )
      return SUBMODULE_REFUSAL;
    if (removed.code === 128 && gitRefusedDirtyWorktree(removed.stderr)) {
      if (!status || !acceptUncommittedLoss) return UNCOMMITTED_REFUSAL;
      if (await hasSubmoduleStorage()) return SUBMODULE_REFUSAL;
      removed = await remove(true);
    }
    if (removed.code === 0)
      return {
        kind: 'removed',
        ...(status
          ? {
              hadUncommittedChanges: status.dirty,
              ignoredEntries: status.ignoredEntries,
            }
          : {}),
      };
    throw new WorktreeRemovalError(
      `git worktree remove failed with ${removed.signal ?? `code ${removed.code}`}: ${removed.stderr.trim() || removed.stdout.trim()}`,
      removed.signal
        ? 'signaled'
        : removed.code !== 128
          ? 'incomplete'
          : // Git's own sentence, not the path, which may hold the word.
            /^fatal: cannot remove a locked working tree(?:[,;]|\r?\n|$)/.test(
                removed.stderr,
              )
            ? 'locked'
            : 'refused',
    );
  }

  /**
   * #4771: deletes the branch only while it still points at `tip`, against
   * the repository's real git directory (see `finalizeForTask`).
   */
  private async deleteOwnBranch(
    repository: LiveRepository,
    branch: string,
    tip: string,
  ): Promise<{ removed: boolean; kept?: 'moved' }> {
    const deleted = await this.git.run(
      [
        '--git-dir',
        repository.commonDir,
        'update-ref',
        '--no-deref',
        '-d',
        `refs/heads/${branch}`,
        tip,
      ],
      { allowCodes: [0, 1, 128] },
    );
    if (deleted.code === 0) return { removed: true };
    if (/but expected/.test(deleted.stderr))
      return { removed: false, kept: 'moved' };
    throw new Error(
      `git update-ref failed: ${deleted.stderr.trim() || `git exited ${deleted.code}`}`,
    );
  }

  /** #4771: the branch head a Session's cleanup is about to remove, if readable. */
  async readSessionBranchHead(
    metadata: WorktreeSessionMetadata,
  ): Promise<string | undefined> {
    const head = await this.git.run(
      [
        '-C',
        metadata.repoPath,
        'rev-parse',
        '--verify',
        '--quiet',
        `refs/heads/${metadata.branch}^{commit}`,
      ],
      { allowCodes: [0, 1, 128] },
    );
    const commit = head.stdout.trim();
    return head.code === 0 && FULL_COMMIT.test(commit) ? commit : undefined;
  }

  /**
   * #4771: what is left of a Session's worktree and branch, observed now.
   * Nothing here says who removed them; `unknown` when git could not tell.
   */
  async observeSessionWorktree(metadata: WorktreeSessionMetadata): Promise<{
    worktree: 'present' | 'absent' | 'unknown';
    branch: 'present' | 'absent' | 'unknown';
  }> {
    const branch = await this.git.run(
      [
        '-C',
        metadata.repoPath,
        'rev-parse',
        '--verify',
        '--quiet',
        `refs/heads/${metadata.branch}^{commit}`,
      ],
      { allowCodes: [0, 1, 128] },
    );
    let worktree: 'present' | 'absent' | 'unknown';
    try {
      worktree =
        lstatOrMissing(metadata.path) ||
        (await this.cleanupTargetRegistered(metadata))
          ? 'present'
          : 'absent';
    } catch {
      worktree = 'unknown';
    }
    return {
      worktree,
      branch:
        branch.code === 0
          ? 'present'
          : branch.code === 1
            ? 'absent'
            : 'unknown',
    };
  }

  async provision(
    request: WorktreeProvisionRequest,
  ): Promise<WorktreeSessionMetadata | null> {
    if (!shouldUseWorktreeIsolation(request.isolation)) {
      return null;
    }

    const startedAt = performance.now();
    try {
      request.signal?.throwIfAborted();
      const policy = validateWorktreePolicy(request.isolation.policy);
      const registered = request.adoptUnstartedWorktree
        ? await this.registeredOwnerWorktree(
            request.repoPath,
            request.threadId,
            undefined,
            policy,
          )
        : undefined;
      let metadata: WorktreeSessionMetadata;
      if (registered?.kind === 'registered') {
        const inspection = await this.inspectSessionWorktree(
          registered.metadata,
          request.threadId,
        );
        if (
          inspection.kind !== 'present' ||
          inspection.dirty ||
          inspection.checkedOutElsewhere ||
          inspection.head !== registered.currentBaseCommit
        )
          throw new Error(
            'The reserved Session worktree cannot be safely adopted.',
          );
        metadata = { ...registered.metadata, baseCommit: inspection.head };
      } else {
        metadata = await this.inRepositoryQueue(request.repoPath, () =>
          this.createWorktree({
            repoPath: request.repoPath,
            ownerKey: request.threadId,
            policy,
            signal: request.signal,
            ...(request.excludeUncommittedSource
              ? { excludeUncommittedSource: true as const }
              : {}),
          }),
        );
      }
      // Git must settle its registration before a cancelled checkout can be removed.
      if (request.signal?.aborted) {
        const reason: unknown = request.signal.reason;
        try {
          await this.discardUnstarted(metadata);
        } catch (cleanupError) {
          if (reason instanceof Error)
            Reflect.set(reason, 'cause', cleanupError);
          logger.warn(
            `LEAKED WORKTREE: could not remove cancelled worktree at ${metadata.path}`,
            {
              worktreePath: metadata.path,
              worktreeBranch: metadata.branch,
              worktreeRepoPath: metadata.repoPath,
              cleanupError: errorMessage(cleanupError),
            },
          );
        }
        throw reason;
      }
      worktreeProvisionTotal.add(1, {
        outcome: 'success',
        provider_kind: request.providerKind,
        reason: registered?.kind === 'registered' ? 'adopted' : 'created',
      });
      return metadata;
    } catch (error) {
      worktreeProvisionTotal.add(1, {
        outcome: 'failure',
        provider_kind: request.providerKind,
        reason: errorReason(error),
      });
      throw error;
    } finally {
      worktreeProvisionDuration.record(performance.now() - startedAt, {
        provider_kind: request.providerKind,
      });
    }
  }

  async discardUnstarted(metadata: WorktreeSessionMetadata): Promise<void> {
    await this.cleanup({
      metadata: {
        ...metadata,
        cleanupPolicy: 'cleanup',
        preserveOnFailure: false,
      },
      terminalState: 'cancelled',
    });
  }

  async preserve(request: WorktreeCleanupRequest): Promise<'preserved'> {
    const policy = cleanupPolicyForTerminalState(
      request.metadata,
      request.terminalState,
    );
    worktreeCleanupTotal.add(1, {
      outcome: 'preserved',
      policy,
      terminal_state: request.terminalState,
    });
    return 'preserved';
  }

  async finalize(
    request: WorktreeCleanupRequest,
  ): Promise<'removed' | 'preserved'> {
    return await this.cleanup(request);
  }

  async cleanup(
    request: WorktreeCleanupRequest,
  ): Promise<'removed' | 'preserved'> {
    if (request.sessionId) {
      assertWorktreeMetadataSessionBinding(request.metadata, request.sessionId);
    }
    const policy = cleanupPolicyForTerminalState(
      request.metadata,
      request.terminalState,
    );
    if (policy === 'preserve') {
      return await this.preserve(request);
    }

    try {
      await this.assertRegisteredCleanupTarget(request.metadata);
      const commonDir = await this.git.run([
        '-C',
        request.metadata.repoPath,
        'rev-parse',
        '--path-format=absolute',
        '--git-common-dir',
      ]);
      if (
        await registeredWorktreeContainsSubmodules(
          commonDir.stdout.trimEnd(),
          request.metadata.path,
        )
      ) {
        request.onPreserved?.('submodules');
        return await this.preserve(request);
      }
      await this.git.run([
        '-C',
        request.metadata.repoPath,
        'worktree',
        'remove',
        '--force',
        request.metadata.path,
      ]);
      await this.git.run(
        [
          '-C',
          request.metadata.repoPath,
          'branch',
          '-D',
          request.metadata.branch,
        ],
        { allowCodes: [0, 1] },
      );
      worktreeCleanupTotal.add(1, {
        outcome: 'success',
        policy,
        terminal_state: request.terminalState,
      });
      return 'removed';
    } catch (error) {
      worktreeCleanupTotal.add(1, {
        outcome: 'failure',
        policy,
        terminal_state: request.terminalState,
      });
      throw error;
    }
  }

  /**
   * Cleanup receives persisted data, so treat it as hostile until git confirms
   * the exact source repository owns this path and branch. This deliberately
   * repeats the creation path policy before issuing a destructive command.
   */
  private async assertRegisteredCleanupTarget(
    metadata: WorktreeSessionMetadata,
  ): Promise<WorktreeListEntry> {
    const { registered, atPath } = await this.branchCheckouts(metadata);
    if (!registered || !atPath) {
      throw new Error(
        'Worktree cleanup target is not registered to its session branch',
      );
    }
    return atPath;
  }

  private async assertRecordedWorktreeReady(
    metadata: WorktreeSessionMetadata,
  ): Promise<void> {
    const entry = await this.assertRegisteredCleanupTarget(metadata);
    await this.assertWorktreeAddFinished(
      entry,
      metadata.repoPath,
      metadata.owner,
    );
  }

  private async assertWorktreeAddFinished(
    entry: WorktreeListEntry,
    repoPath: string,
    owner: WorktreeTaskOwner | undefined,
    commonDir?: string,
  ): Promise<void> {
    if (!entry.locked || entry.lockReason !== 'initializing') return;
    commonDir ??= (
      await this.git.run([
        '-C',
        repoPath,
        'rev-parse',
        '--path-format=absolute',
        '--git-common-dir',
      ])
    ).stdout.trim();
    const records = await registeredWorktreeRecords(commonDir, entry.path);
    if (
      records.some((record) => lstatOrMissing(join(record, 'index'))?.isFile())
    )
      return;
    if (owner)
      throw new TaskPreviousWorktreeError(
        'task-worktree-create-unfinished',
        entry.path,
      );
    throw new SessionWorktreeAddUnfinishedError();
  }

  /**
   * Whether git registers this exact path on this exact branch in the
   * metadata's own repository. Throws for metadata whose repository or path
   * shape is not Station's; answers `false` only for "not registered".
   */
  private async cleanupTargetRegistered(
    metadata: WorktreeSessionMetadata,
  ): Promise<boolean> {
    return (await this.branchCheckouts(metadata)).registered;
  }

  /**
   * #4771: where git has the metadata's branch checked out: at its own path
   * (`registered`), and whether at any other path too (`elsewhere`), the
   * repository's main checkout included. Same checks as cleanup.
   */
  private async branchCheckouts(metadata: WorktreeSessionMetadata): Promise<{
    registered: boolean;
    elsewhere: boolean;
    atPath?: WorktreeListEntry;
  }> {
    const repoRoot = (
      await this.git.run([
        '-C',
        metadata.repoPath,
        'rev-parse',
        '--show-toplevel',
      ])
    ).stdout.trim();
    if (
      !repoRoot ||
      canonicalizePath(repoRoot) !== canonicalizePath(metadata.repoPath)
    ) {
      throw new Error('Invalid worktree cleanup repository');
    }
    const expectedPath = canonicalizePath(metadata.path);
    const branchSuffix = metadata.branch.split('/').at(-1);
    if (!branchSuffix || basename(expectedPath) !== branchSuffix) {
      throw new Error('Invalid worktree cleanup path shape');
    }
    assertWorktreePathPolicy({
      repoRoot,
      worktreeBaseDir: dirname(expectedPath),
      worktreePath: expectedPath,
    });
    const registered = await this.git.run([
      '-C',
      repoRoot,
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ]);
    const entries = parseWorktreeList(registered.stdout).map(
      canonicalWorktreeEntry,
    );
    const atPath = entries.find((entry) => entry.path === expectedPath);
    const onBranch = entries.filter(
      (entry) => entry.branch === metadata.branch,
    );
    return {
      atPath,
      registered: atPath?.branch === metadata.branch,
      elsewhere: onBranch.some(
        (entry) => entry.path !== expectedPath && !entry.prunable,
      ),
    };
  }

  /**
   * #4507: the worktree git has registered at this owner's derived path on
   * its derived branch, if any. Only an exact path and branch match counts;
   * anything else at that path is left for creation to refuse.
   */
  private async registeredOwnerWorktree(
    repoPath: string,
    ownerKey: string,
    owner: WorktreeTaskOwner | undefined,
    policy: ReturnType<typeof validateWorktreePolicy>,
  ): Promise<
    | {
        kind: 'registered';
        metadata: WorktreeSessionMetadata;
        currentBaseCommit?: string;
      }
    | {
        kind: 'absent';
        repoRoot: string;
        /** The repository's real common git directory (from the checked open). */
        commonDir: string;
        branchExists: boolean;
        /** Git still registers this branch at the derived path, now gone. */
        staleOwnRecord: WorktreeListEntry | undefined;
        checkedOutElsewhere: boolean;
        /** Gone folders git still registers this branch at, elsewhere. */
        staleElsewhere: WorktreeListEntry[];
      }
  > {
    // The folder's own repository, opened the way creation opens it, never
    // one a `.git` file in the Project folder points git at.
    let repository: LiveRepository;
    try {
      repository = await this.ownRepository(repoPath, repoPath, {
        newWorktree: true,
      });
    } catch (error) {
      if (error instanceof RepositoryConfigRefusedError)
        throw new WorktreeRepositoryConfigError(error.keys);
      throw error;
    }
    try {
      const repoRoot = repository.top;
      const repo = ['-C', repoRoot, ...repository.repoArgs];
      const env = repository.env;
      const branch = buildWorktreeBranchName({
        threadId: ownerKey,
        branchPrefix: policy.branchPrefix,
      });
      const branchExists =
        (
          await this.git.run(
            [
              ...repo,
              'rev-parse',
              '--verify',
              '--quiet',
              `refs/heads/${branch}`,
            ],
            { allowCodes: [0, 1], env },
          )
        ).code === 0;
      const worktreeBaseDir = resolveWorktreeBaseDir(
        repoRoot,
        policy.worktreeBaseDir,
      );
      const worktreePath = join(
        worktreeBaseDir,
        worktreeSessionSegment(ownerKey),
      );
      assertWorktreePathPolicy({ repoRoot, worktreeBaseDir, worktreePath });
      const registered = parseWorktreeList(
        (
          await this.git.run(
            [...repo, 'worktree', 'list', '--porcelain', '-z'],
            {
              env,
            },
          )
        ).stdout,
      ).map(canonicalWorktreeEntry);
      const expectedPath = canonicalizePath(worktreePath);
      const own = registered.filter((entry) => entry.branch === branch);
      const checkedOutElsewhere = own.some(
        (entry) => entry.path !== expectedPath && existsSync(entry.path),
      );
      const absent = {
        kind: 'absent' as const,
        repoRoot,
        commonDir: repository.commonDir,
        branchExists,
        checkedOutElsewhere,
        // Reused only while no existing checkout elsewhere holds the
        // branch; then git refuses the second checkout, as it should.
        staleOwnRecord:
          !checkedOutElsewhere && !existsSync(worktreePath)
            ? own.find((entry) => entry.path === expectedPath)
            : undefined,
        staleElsewhere: checkedOutElsewhere
          ? []
          : own.filter(
              (entry) => entry.path !== expectedPath && !existsSync(entry.path),
            ),
      };
      const entry = own.find((entry) => entry.path === expectedPath);
      if (!existsSync(worktreePath) || !entry) return absent;
      await this.assertWorktreeAddFinished(
        entry,
        repoRoot,
        owner,
        repository.commonDir,
      );
      return {
        kind: 'registered',
        ...(owner
          ? {}
          : {
              currentBaseCommit: await this.resolveBaseCommit(
                repo,
                { ...env, GIT_NO_REPLACE_OBJECTS: '1' },
                policy.baseRef,
              ),
            }),
        metadata: {
          mode: 'worktree',
          repoPath: repoRoot,
          path: worktreePath,
          branch,
          baseRef: policy.baseRef,
          cleanupPolicy: policy.cleanupPolicy,
          preserveOnFailure: policy.preserveOnFailure,
          createdAt: new Date().toISOString(),
          ...(owner ? { owner } : {}),
        },
      };
    } finally {
      await repository.dispose();
    }
  }

  private async resolveBaseCommit(
    repo: string[],
    env: NodeJS.ProcessEnv,
    baseRef: string,
  ): Promise<string> {
    const resolved = await this.git.run(
      [
        ...repo,
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        `${baseRef}^{commit}`,
      ],
      { allowCodes: [0, 1], env },
    );
    const baseCommit = resolved.stdout.trim();
    if (resolved.code !== 0 || !FULL_COMMIT.test(baseCommit))
      throw new WorktreeBaseRefError(baseRef);
    return baseCommit;
  }

  private async createWorktree(request: {
    repoPath: string;
    /** The identity the branch and path are derived from. */
    ownerKey: string;
    owner?: WorktreeTaskOwner;
    policy: ReturnType<typeof validateWorktreePolicy>;
    /**
     * #4507: a Task-owned worktree checks out its own existing branch again
     * instead of refusing it; the branch name is derived from the owner, so
     * an existing one is that owner's.
     */
    reuseOwnBranch?: boolean;
    /** See {@link WorktreeProvisionRequest.excludeUncommittedSource}. */
    excludeUncommittedSource?: true;
    signal?: AbortSignal;
  }): Promise<WorktreeSessionMetadata> {
    const { policy, signal } = request;
    signal?.throwIfAborted();
    // The Project's folder is member-writable: a `.git` file there can name
    // any repository on this computer, and provisioning would branch and
    // check out whichever one git finds. Only the folder's own repository
    // is provisioned from, and every call below names it (`repo`) rather
    // than letting git discover it again.
    //
    // #2411: `worktree add` checks files out, which runs a smudge filter the
    // repository's own config defines, as the operator (and the `status`
    // just below runs a clean filter). Refused by the rule the coding routes
    // apply before `status`, `diff` and `checkout` (#2363), judged on
    // Station's copy of the config, which is the only config git reads
    // here (`env`).
    let repository: LiveRepository;
    try {
      repository = await this.ownRepository(
        request.repoPath,
        request.repoPath,
        { newWorktree: true },
      );
    } catch (error) {
      if (error instanceof RepositoryConfigRefusedError) {
        throw new WorktreeRepositoryConfigError(error.keys);
      }
      throw error;
    }
    try {
      const repoRoot = repository.top;
      const repo = ['-C', repoRoot, ...repository.repoArgs];
      // A recorded commit must select its own tree, even if replace refs change.
      const env = { ...repository.env, GIT_NO_REPLACE_OBJECTS: '1' };

      const status = await this.git.run([...repo, 'status', '--porcelain'], {
        env,
      });
      const changed = status.stdout.split('\n').filter((line) => line.trim());
      if (changed.length > 0 && !request.excludeUncommittedSource) {
        worktreeConflictPreventedTotal.add(1, {
          detection_source: 'dirty_repo',
        });
        throw new WorktreePreparationError(
          { code: 'task-worktree-project-dirty' },
          dirtyRepositoryRefusal(changed),
        );
      }

      const branch = buildWorktreeBranchName({
        threadId: request.ownerKey,
        branchPrefix: policy.branchPrefix,
      });
      const branchExists = await this.git.run(
        [...repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
        { allowCodes: [0, 1], env },
      );
      const reattach = branchExists.code === 0 && request.reuseOwnBranch;
      if (branchExists.code === 0 && !reattach) {
        worktreeConflictPreventedTotal.add(1, {
          detection_source: 'branch_exists',
        });
        throw new Error(`Worktree branch already exists: ${branch}`);
      }

      const baseCommit = await this.resolveBaseCommit(
        repo,
        env,
        policy.baseRef,
      );

      const worktreeBaseDir = resolveWorktreeBaseDir(
        repoRoot,
        policy.worktreeBaseDir,
      );
      const worktreePath = join(
        worktreeBaseDir,
        worktreeSessionSegment(request.ownerKey),
      );
      assertWorktreePathPolicy({ repoRoot, worktreeBaseDir, worktreePath });
      if (existsSync(worktreePath)) {
        worktreeConflictPreventedTotal.add(1, {
          detection_source: 'path_exists',
        });
        throw new WorktreePreparationError(
          { code: 'task-worktree-path-occupied', worktreePath },
          `Worktree path already exists: ${worktreePath}`,
        );
      }

      await mkdir(worktreeBaseDir, { recursive: true });
      // The checks above took several git calls; what they checked must
      // still be there when the checkout starts.
      if (!(await repository.unchanged())) {
        throw new Error(
          'The repository changed while Station was preparing the worktree',
        );
      }
      signal?.throwIfAborted();
      await this.git.run(
        reattach
          ? [...repo, 'worktree', 'add', worktreePath, branch]
          : [
              ...repo,
              'worktree',
              'add',
              '-b',
              branch,
              worktreePath,
              baseCommit,
            ],
        { env },
      );
      try {
        await repository.settleCreatedWorktree(worktreePath);
      } catch (error) {
        throw new Error(
          `Created worktree preserved at ${worktreePath}: metadata could not be settled`,
          { cause: error },
        );
      }

      return {
        mode: 'worktree',
        repoPath: repoRoot,
        path: worktreePath,
        branch,
        baseRef: policy.baseRef,
        // A checkout of an existing branch did not start from `baseRef`.
        ...(reattach ? {} : { baseCommit }),
        cleanupPolicy: policy.cleanupPolicy,
        preserveOnFailure: policy.preserveOnFailure,
        createdAt: new Date().toISOString(),
        ...(request.owner ? { owner: request.owner } : {}),
      };
    } finally {
      await repository.dispose();
    }
  }
}

/**
 * #2411: provisioning refused because the repository's own config defines a
 * program that checking files out would run. The message is written for the
 * person starting the chat: what was refused, why, and what to do.
 */
export class WorktreeRepositoryConfigError extends WorktreePreparationError {
  readonly code = 'repository-config-refused' as const;
  constructor(readonly keys: readonly string[]) {
    super(
      { code: 'task-worktree-repository-config' },
      keys.length > 0
        ? `Station did not create an isolated worktree: this repository's own .git/config sets ${keys.join(', ')}, which git would run while checking files out. Remove them, or start the chat without worktree isolation.`
        : "Station did not create an isolated worktree: git could not read this repository's configuration.",
    );
    this.name = 'WorktreeRepositoryConfigError';
  }
}

export class WorktreeBaseRefError extends WorktreePreparationError {
  constructor(baseRef: string) {
    super(
      { code: 'task-worktree-base-unavailable' },
      `Station could not resolve worktree base ${baseRef} to a Git commit.`,
    );
    this.name = 'WorktreeBaseRefError';
  }
}

function errorReason(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  if (error instanceof WorktreeRepositoryConfigError)
    return 'repository_config_refused';
  if (error.message.includes('dirty repository')) return 'dirty_repo';
  if (error.message.includes('already exists')) return 'conflict';
  if (error.message.includes('Invalid worktree')) return 'policy_invalid';
  return 'git_error';
}
