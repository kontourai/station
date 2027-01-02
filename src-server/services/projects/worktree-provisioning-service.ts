import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, type Stats } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import type { EngineId } from '@kontourai/station-contracts/provider';
import { WORKTREE_UNAVAILABLE_CODE } from '@kontourai/station-contracts/provider-failure';
import {
  isSessionLifecycleState,
  sessionLifecycleOutcome,
} from '@kontourai/station-contracts/session-lifecycle';
import type {
  WorkspaceIsolationConfig,
  WorktreeBranchLeft,
  WorktreeBranchOperation,
  WorktreeCleanupPolicy,
  WorktreeCleanupPreservation,
  WorktreeCleanupPreservedReason,
  WorktreeIsolationPolicy,
  WorktreeOutputSettlementEvidence,
  WorktreeSessionMetadata,
  WorktreeTaskOwner,
  WorktreeUnsavedWork,
} from '@kontourai/station-contracts/workspace-isolation';
import {
  worktreeCleanupTotal,
  worktreeConflictPreventedTotal,
  worktreeProvisionDuration,
  worktreeProvisionTotal,
} from '../../telemetry/metrics.js';
import { withinDeadline } from '../../utils/bounded-async.js';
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
import { branchesOpenElsewhere } from './branches-open-elsewhere.js';
import {
  linkedWorktreeLocation,
  readSmallRegularFile,
} from './git-directory-confinement.js';
import {
  type LiveRepository,
  RepositoryConfigRefusedError,
  requireLiveRepository,
} from './git-read-repository.js';
import { copiesFolderOf, makeCopiesFolder } from './project-places.js';
import { jjWorkspace } from './version-control.js';
import type { NamedFiles } from './worktree-ignored-work.js';
import {
  parseWorktreeList,
  type WorktreeListEntry,
} from './worktree-list-porcelain.js';
import {
  commitsOnlyHere,
  describeUnsaved,
  hasUnfinishedOperation,
  leftRefs,
  looseCommits,
  namedRefs,
  SEE_EVERYTHING,
  stagedFiles,
  unsavedFiles,
} from './worktree-unsaved-work.js';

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
function dirtyRepositoryRefusal(
  changed: readonly string[],
): WorktreePreparationError {
  const shown = changed.slice(0, DIRTY_PATHS_SHOWN).map((line) =>
    line
      .slice(3)
      .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
      .trim(),
  );
  const remainingChangedPathCount = changed.length - shown.length;
  const more = remainingChangedPathCount
    ? `, and ${remainingChangedPathCount} more`
    : '';
  const count =
    changed.length === 1
      ? '1 uncommitted change'
      : `${changed.length} uncommitted changes`;
  return new WorktreePreparationError(
    {
      code: 'task-worktree-project-dirty',
      changedPaths: shown,
      remainingChangedPathCount,
    },
    `Cannot provision isolated worktree from a dirty repository: the Project folder has ${count} (${shown.join(', ')}${more}). A new worktree starts from a commit and would not include them; commit or discard them, then start again.`,
  );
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
  | 'foreign'
  | 'private-git-storage'
  | 'repository-missing';

type SessionWorktreeLocation =
  | { shape: Exclude<SessionWorktreeShape, 'directory'> }
  | { shape: 'directory'; gitDir: string };

type SessionWorktreeShapeRefusal = Exclude<
  SessionWorktreeShape,
  'directory' | 'missing'
>;

const SHAPE_DETAIL: Record<SessionWorktreeShapeRefusal, string> = {
  'not-a-directory':
    "The Session's worktree path is a symlink or not a directory; nothing was touched.",
  replaced:
    "The Session's worktree path now holds something other than its worktree; nothing was touched.",
  foreign: 'The worktree points into a different Git repository.',
  'private-git-storage':
    'This delegated worktree has private Git storage. Use Git in its checkout to manage its output.',
  'repository-missing':
    "The Session's repository is no longer at its recorded path; nothing was touched.",
};

type DifferentCheckout = 'worktree-other-branch' | 'worktree-detached';
type BranchKept = NonNullable<WorktreeOutputSettlementEvidence['branchKept']>;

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
      branchOperation?: WorktreeBranchOperation;
    }
  | {
      kind: 'folder-missing';
      locked?: true;
      lockReason?: string;
      head?: string;
      registered: boolean;
      pathListed: boolean;
      checkedOutElsewhere: boolean;
      branchOperation?: WorktreeBranchOperation;
      containsSubmodules: boolean;
    }
  | {
      kind: 'folder-not-worktree';
      head?: string;
      pathKind: 'folder' | 'file-or-link';
      pathListed: boolean;
      possibleLeftover: boolean;
      refusal:
        | DifferentCheckout
        | 'folder-left'
        | 'replaced'
        | 'not-a-directory';
      checkedOutElsewhere: boolean;
      branchOperation?: WorktreeBranchOperation;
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
      branchKept?: BranchKept;
      hadUncommittedChanges?: boolean;
      ignoredEntries?: number;
      leftFolder?: boolean;
      registrationLeft?: boolean;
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
        | WorktreeBranchOperation
        | 'status-unavailable'
        | 'unsafe-config'
        /** On disk, and not listed by Git as this Session's worktree. */
        | 'folder-left'
        | 'folder-is-worktree'
        | 'worktree-path-returned'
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

function assertTaskWorktreeStillMissing(folder: string): void {
  if (!lstatOrMissing(dirname(folder))?.isDirectory())
    throw new TaskPreviousWorktreeError(
      'task-worktree-parent-unavailable',
      folder,
    );
  if (lstatOrMissing(folder))
    throw new Error('The previous Task worktree is back on disk.');
}

function recordContainsSubmodules(gitDir: string): boolean {
  return lstatOrMissing(join(gitDir, 'modules')) !== undefined;
}

function worktreeRecordFolder(gitDir: string, pointer: string): string {
  // worktree.useRelativePaths makes the pointer relative to the Git record.
  return canonicalizePath(dirname(resolve(gitDir, pointer.trim())));
}

async function worktreeRecordDirectories(commonDir: string): Promise<string[]> {
  const records = join(commonDir, 'worktrees');
  const stats = lstatOrMissing(records);
  if (!stats) return [];
  if (!stats.isDirectory())
    throw new Error('The Git worktree records are not a directory.');
  return (await readdir(records, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(records, entry.name));
}

// Git for Windows resolves relative gitdir pointers through the checked
// common directory's junction, so its listing can name a temporary path.
// Only reconcile an exact branch and pointer. Never treat that listing as
// evidence that the actual checkout is absent.
type TaskRegistration = WorktreeListEntry & { listedPath?: string };

async function taskRegistration(
  repository: LiveRepository,
  entry: WorktreeListEntry,
): Promise<TaskRegistration> {
  if (process.platform !== 'win32' || !entry.branch || existsSync(entry.path))
    return entry;
  const { commonDir, env } = repository;
  for (const record of await worktreeRecordDirectories(commonDir)) {
    const head = await readSmallRegularFile(join(record, 'HEAD'), 8192);
    if (head?.toString('utf8').trimEnd() !== `ref: refs/heads/${entry.branch}`)
      continue;
    const pointer = (await readSmallRegularFile(join(record, 'gitdir'), 8192))
      ?.toString('utf8')
      .trimEnd();
    if (!pointer || isAbsolute(pointer)) continue;
    const linked = join(env.GIT_COMMON_DIR, 'worktrees', basename(record));
    const path = worktreeRecordFolder(record, pointer);
    if (
      path !== entry.path &&
      worktreeRecordFolder(linked, pointer) === entry.path
    )
      return { ...entry, path, listedPath: entry.path };
  }
  return entry;
}

async function registeredWorktreeRecords(
  commonDir: string,
  folder: string,
): Promise<string[]> {
  const expected = canonicalizePath(folder);
  const matched: string[] = [];
  for (const gitDir of await worktreeRecordDirectories(commonDir)) {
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

/**
 * Runs a removal while Git's record of the folder names it in full. Station
 * reads the repository through a checked view of it, and from there Git for
 * Windows follows a relative name (`worktree.useRelativePaths`) to nowhere. A
 * record that is still there afterwards says what it said before.
 */
async function withFullRecord<T>(
  commonDir: string,
  folder: string,
  remove: () => Promise<T>,
): Promise<T> {
  if (process.platform !== 'win32') return remove();
  const short: Array<{ file: string; said: Buffer }> = [];
  // Without a record Git says itself what is wrong.
  const records = await registeredWorktreeRecords(commonDir, folder).catch(
    () => [],
  );
  for (const record of records) {
    const file = join(record, 'gitdir');
    const said = await readSmallRegularFile(file, 8192);
    if (said && !isAbsolute(said.toString('utf8').trimEnd()))
      short.push({ file, said });
  }
  try {
    for (const { file } of short)
      await writeFile(file, `${join(folder, '.git').replaceAll('\\', '/')}\n`);
    return await remove();
  } finally {
    for (const { file, said } of short)
      if (lstatOrMissing(file)?.isFile()) await writeFile(file, said);
  }
}

export async function registeredWorktreeContainsSubmodules(
  commonDir: string,
  folder: string,
): Promise<boolean> {
  return (await registeredWorktreeRecords(commonDir, folder)).some(
    recordContainsSubmodules,
  );
}

/** Git's branch-use checks also cover operations that leave HEAD detached. */
async function detachedBranchUse(
  repository: LiveRepository,
  ref: string,
): Promise<WorktreeBranchOperation | undefined> {
  const matchesBranch = (value: Buffer | null) => {
    const branch = value?.toString('utf8').trimEnd();
    return branch === ref || (branch && `refs/heads/${branch}` === ref);
  };
  const linked = await worktreeRecordDirectories(repository.commonDir);
  for (const gitDir of new Set([
    repository.gitDir,
    repository.commonDir,
    ...linked,
  ])) {
    const apply = join(gitDir, 'rebase-apply');
    const merge = join(gitDir, 'rebase-merge');
    const applying = lstatOrMissing(apply);
    const merging = lstatOrMissing(merge);
    const state = applying ? apply : merge;
    if (
      (applying && !applying.isDirectory()) ||
      (merging && !merging.isDirectory())
    )
      throw new Error('The Git rebase state is not a directory.');
    if (
      (applying || merging) &&
      !(state === apply && lstatOrMissing(join(apply, 'applying'))) &&
      matchesBranch(
        await readSmallRegularFile(join(state, 'head-name'), 8 * 1024),
      )
    )
      return 'rebase-in-progress';
    const updates = await readSmallRegularFile(
      join(merge, 'update-refs'),
      1024 * 1024,
    );
    // Git stores each ref followed by its old and new object IDs.
    if (
      updates
        ?.toString('utf8')
        .split(/\r?\n/)
        .some((line, index) => index % 3 === 0 && line === ref)
    )
      return 'rebase-in-progress';
    if (
      lstatOrMissing(join(gitDir, 'BISECT_LOG')) &&
      matchesBranch(
        await readSmallRegularFile(join(gitDir, 'BISECT_START'), 8 * 1024),
      )
    )
      return 'bisect-in-progress';
  }
  return undefined;
}

/** #4771: why a discard keeps the Session's branch, or `undefined`. */
function branchKeptReason(
  tip: string,
  expectedHead: string | undefined,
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
  'task-worktree-parent-unavailable':
    'If this folder is on a drive or network share, reconnect it. Create it again only if you deleted it, since Station will then forget the previous Task worktree.',
  'task-worktree-locked':
    'Git has the previous Task worktree locked. Reconnect its drive or unlock it with git worktree unlock, then dispatch again.',
  'task-worktree-create-unfinished':
    "Git did not finish creating this Task's worktree. Remove it with git worktree remove --force --force, then dispatch again.",
  'task-worktree-has-submodules':
    'Git still holds submodule data for the previous Task worktree. Save it, then remove this worktree with Git before retrying.',
  'task-worktree-project-dirty':
    'The Project folder has uncommitted changes. Commit or discard them in Git, then dispatch again.',
  'task-worktree-uses-jj':
    'This repository uses jj, and separate copies don’t work with jj yet. Choose “Work in the folder” in the Project’s settings, then dispatch again.',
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
  worktreeParentPath?: string;
  changedPaths?: readonly string[];
  remainingChangedPathCount?: number;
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

async function checkJjWorktree(
  folder: string,
  excludeUncommittedSource?: boolean,
) {
  const jj = await jjWorkspace(folder);
  // The second-writer exception needs an actual colocated Git checkout.
  // It must never create a branch in a parent of a standalone jj workspace.
  if (jj && !(excludeUncommittedSource && jj.colocated))
    throw new WorktreePreparationError(
      { code: 'task-worktree-uses-jj' },
      'This repository uses jj, and separate copies don’t work with jj yet. Start without a separate copy.',
    );
}

class TaskPreviousWorktreeError extends WorktreePreparationError {
  constructor(
    readonly code:
      | 'task-worktree-parent-unavailable'
      | 'task-worktree-locked'
      | 'task-worktree-create-unfinished'
      | 'task-worktree-has-submodules',
    readonly worktreePath: string,
  ) {
    super({
      code,
      worktreePath,
      ...(code === 'task-worktree-parent-unavailable'
        ? { worktreeParentPath: dirname(worktreePath) }
        : {}),
    });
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
        | 'branch-recreated'
        | 'session-running'
        | 'checked-out-elsewhere'
        | 'unsafe-config'
        | 'failed';
      detail?: string;
    };

interface SessionDiscardRequest {
  metadata: WorktreeSessionMetadata;
  sessionId: string;
  expectedHead?: string;
  acceptUncommittedLoss: boolean;
  leaveFolder?: boolean;
  folderAlreadyMissing?: boolean;
}

interface TaskFinalizationRequest {
  metadata: WorktreeSessionMetadata;
  taskId: string;
  terminalState: WorktreeTerminalState;
  /** Whether a Session in this directory has a running turn. */
  isWorkspaceBusy?: (path: string) => boolean;
}

const TASK_KEPT_DETAIL = {
  submodules: 'Git still holds submodule repositories for the worktree.',
  'unsafe-config': undefined,
  'status-unavailable': 'Station could not check the worktree for changes.',
  'unsaved-work': undefined,
  'unfinished-operation':
    'A Git merge, pick or rebase in the worktree is not finished.',
  'other-branch': undefined,
  'agent-failed': undefined,
} satisfies Record<WorktreeCleanupPreservedReason, string | undefined>;

interface WorktreeCleanupRequest {
  metadata: WorktreeSessionMetadata;
  terminalState: WorktreeTerminalState;
  /** Required by lifecycle cleanup; binds hostile metadata to its owner. */
  sessionId?: string;
  onPreserved?: (
    reason: WorktreeCleanupPreservedReason,
    unsaved?: WorktreeUnsavedWork,
  ) => void;
  /** The folder is gone; these branches still have commits of it. */
  onBranchesLeft?: (branches: WorktreeBranchLeft[]) => void;
}

type LooseCommits = Awaited<ReturnType<typeof looseCommits>>;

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
      /** Written to Git's standard input. */
      input?: string;
      /** Stop and refuse when Git answers more than this. */
      maxOutputBytes?: number;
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
/** More commits without a branch than this are not named: the copy stays. */
const MAX_LOOSE_BRANCHES = 20;
const MAX_BRANCH_NUMBER = 1000;
/** As much of a patch as the workspace's own changes may have. */
const MAX_CHANGES_BYTES = 4 * 1024 * 1024;

/** Git answered more than the caller can use, and was stopped. */
export class GitOutputTooLargeError extends Error {}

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
  allowReplacement = false,
): void {
  // #4507: a Task-owned worktree belongs to no Session, so no Session's exit
  // or continuation may claim it through this check.
  if (metadata.owner !== undefined)
    throw new Error('Worktree cleanup metadata is not bound to its session');
  assertWorktreeNameBinding(metadata, threadId, allowReplacement);
}

/**
 * #4507: where a Task's worktree is made when no policy names a base
 * directory, which Task dispatch never does: beside the repository, named
 * for the Task.
 */
export function defaultTaskWorktreePath(repoRoot: string, taskId: string) {
  return join(
    copiesFolderOf(repoRoot),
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
  allowReplacement = false,
): boolean {
  const expectedSuffix = worktreeSessionSegment(threadId);
  return (
    Boolean(expectedSuffix) &&
    metadata.branch.split('/').at(-1) === expectedSuffix &&
    basename(
      allowReplacement
        ? recordedWorktreePath(metadata.path)
        : canonicalizePath(metadata.path),
    ) === expectedSuffix
  );
}

function assertWorktreeNameBinding(
  metadata: WorktreeSessionMetadata,
  threadId: string,
  allowReplacement = false,
): void {
  if (!worktreeNamedFor(metadata, threadId, allowReplacement))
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
  allowReplacement = false,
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
      return worktreeNamedFor(
        candidate as WorktreeSessionMetadata,
        sessionId,
        allowReplacement,
      )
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
  return resolve(expandTilde(policyBaseDir ?? copiesFolderOf(repoRoot)));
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

/** Git lists the recorded name even if someone replaced it with a symlink. */
function recordedWorktreePath(path: string): string {
  return join(canonicalizePath(dirname(path)), basename(path));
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
  preserveFinalComponent?: boolean;
}): void {
  const repoRoot = canonicalizePath(input.repoRoot);
  const worktreeBaseDir = canonicalizePath(input.worktreeBaseDir);
  const worktreePath = input.preserveFinalComponent
    ? recordedWorktreePath(input.worktreePath)
    : canonicalizePath(input.worktreePath);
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
      input?: string;
      maxOutputBytes?: number;
    } = {},
  ): Promise<GitCommandResult> {
    const allowCodes = options.allowCodes ?? [0];
    return await new Promise((resolve, reject) => {
      const child = spawnGit(args, {
        cwd: options.cwd,
        env: { ...options.env, LC_ALL: 'C' },
        stdio: [
          options.input === undefined ? 'ignore' : 'pipe',
          'pipe',
          'pipe',
        ],
      });
      // Git may answer and close before it has read everything.
      child.stdin?.on('error', () => {});
      child.stdin?.end(options.input);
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
      let answered = 0;
      childStdout.on('data', (chunk: string) => {
        answered += Buffer.byteLength(chunk);
        if (options.maxOutputBytes && answered > options.maxOutputBytes) {
          stdout = '';
          child.kill('SIGKILL');
          reject(new GitOutputTooLargeError('Git answered too much.'));
        } else stdout += chunk;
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
  private readonly namedFiles: (folder: string) => NamedFiles;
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
    options: {
      commandTimeoutMs?: number;
      /** The files that a folder's chats named; see `files-named-in-chats.ts`. */
      namedFiles?: (folder: string) => NamedFiles;
    } = {},
  ) {
    this.namedFiles =
      options.namedFiles ?? (() => ({ names: [], kept: new Set() }));
    const timeoutMs =
      options.commandTimeoutMs ?? DEFAULT_GIT_COMMAND_TIMEOUT_MS;
    this.git = {
      run: (args, runOptions) =>
        withinDeadline(
          git.run(args, { ...runOptions, timeoutMs }),
          timeoutMs +
            (usesWorktreeAddGrace(args) ? 2 * GROUP_KILL_GRACE_MS : 0),
          () => {
            throw new GitCommandTimeoutError(
              `git ${gitSubcommand(args)}`,
              timeoutMs,
            );
          },
          { unref: true },
        ),
    };
    this.ownRepository = (folder, projectRoot, openOptions) =>
      withinDeadline(
        ownRepository(folder, projectRoot, openOptions),
        timeoutMs,
        () => {
          throw new GitCommandTimeoutError('Opening the repository', timeoutMs);
        },
        { unref: true, onLate: (late) => void late.dispose() },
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
    await checkJjWorktree(request.repoPath);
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
      assertTaskWorktreeStillMissing(stale.path);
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
        stale,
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
    entry: TaskRegistration,
  ): Promise<void> {
    const folder = entry.path;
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
      // Its record goes, and with it the only trace of commits on no branch.
      const [recordDir] = await registeredWorktreeRecords(commonDir, folder);
      if (recordDir && lstatOrMissing(join(recordDir, 'reftable')))
        throw new Error(
          'Git keeps the history of the previous Task worktree in a format Station can’t read (reftable). Save its commits, run git worktree prune, then dispatch again.',
        );
      // Without a log its record holds no commit that could go with it.
      if (
        recordDir &&
        entry.branch &&
        lstatOrMissing(join(recordDir, 'logs', 'HEAD'))?.size
      )
        await this.nameLooseCommits(
          repository,
          entry.branch,
          await looseCommits(this.git.run, repository, recordDir, entry.branch),
        );
      if (entry.listedPath) {
        // This is a new snapshot. Refuse an ambiguous or moved registration,
        // and never ask Git to remove a checkout at the temporary spelling.
        const listing = await this.git.run(
          [
            '-C',
            repository.top,
            ...repository.repoArgs,
            'worktree',
            'list',
            '--porcelain',
            '-z',
          ],
          { env: repository.env },
        );
        const matches = parseWorktreeList(listing.stdout)
          .map(canonicalWorktreeEntry)
          .filter((candidate) => candidate.path === entry.listedPath);
        const current = matches.length === 1 && matches[0];
        if (
          !current ||
          current.locked ||
          current.branch !== entry.branch ||
          (await taskRegistration(repository, current)).path !== folder
        )
          throw new Error('The previous Task worktree registration changed.');
        assertTaskWorktreeStillMissing(entry.listedPath);
      }
      assertTaskWorktreeStillMissing(folder);
      result = await this.git.run(
        [
          '-C',
          repository.top,
          ...repository.repoArgs,
          'worktree',
          'remove',
          '--',
          entry.listedPath ?? folder,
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
  async finalizeForTask(
    request: TaskFinalizationRequest,
  ): Promise<TaskWorktreeFinalization> {
    // One removal at a time in a repository: two copies on the same commit
    // would each take the other's branch as the place where it is safe.
    return this.inRepositoryQueue(request.metadata.repoPath, () =>
      this.finalizeForTaskNow(request),
    );
  }

  private async finalizeForTaskNow(
    request: TaskFinalizationRequest,
  ): Promise<TaskWorktreeFinalization> {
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
    const opened = await this.openOwnRepository(metadata);
    if ('refused' in opened)
      return {
        outcome: 'kept',
        reason: 'unsafe-config',
        detail: opened.refused.detail,
      };
    const { repository } = opened;
    try {
      const env = repository.env;
      const head = await this.ownBranchTip(repository, metadata.branch);
      if (head.kind !== 'tip')
        return {
          outcome: 'kept',
          reason: 'failed',
          detail:
            head.kind === 'refused' ? head.detail : BRANCH_UNREADABLE.detail,
        };
      const tip = head.commit;
      const look = await this.lookForUnsavedWork(repository, metadata, {
        thorough: true,
      });
      if ('kept' in look)
        return {
          outcome: 'kept',
          reason:
            look.kept === 'unsafe-config'
              ? 'unsafe-config'
              : look.kept === 'unfinished-operation'
                ? 'uncommitted'
                : 'failed',
          detail: look.detail ?? TASK_KEPT_DETAIL[look.kept],
        };
      if (look.unsaved.files > 0)
        return {
          outcome: 'kept',
          reason: 'uncommitted',
          detail:
            look.changed > 0
              ? 'The worktree has uncommitted or untracked changes.'
              : look.unsaved.repositories
                ? `The worktree has a Git repository of its own in ${look.unsaved.names?.[0]}.`
                : `The worktree has files Git ignores that are nowhere else, such as ${look.unsaved.names?.[0]}.`,
        };
      // A finished Task still shows its changes, so its folder stays while the
      // work is only here. Whether the branch goes is asked again below.
      if (
        (await commitsOnlyHere(this.git.run, repository, {
          branch: metadata.branch,
          commits: [tip, ...look.loose.shown],
        })) > 0
      )
        return {
          outcome: 'kept',
          reason: 'unpushed',
          detail: `Branch ${metadata.branch} has commits no remote or other branch has.`,
        };
      await this.nameLooseCommits(repository, metadata.branch, look.loose);
      const last = await this.ownBranchTip(repository, metadata.branch);
      if (
        last.kind !== 'tip' ||
        last.commit !== tip ||
        !(await this.nothingLeftToSave(repository, metadata))
      )
        return {
          outcome: 'kept',
          reason: 'uncommitted',
          detail: 'The worktree gained changes while it was being finalized.',
        };
      // Without `--force`, so git itself refuses a worktree that gained a
      // change after the checks above (a turn starting, a terminal write):
      // the change is kept, never deleted.
      const removed = await withFullRecord(
        repository.commonDir,
        metadata.path,
        () =>
          this.git.run(
            [
              '-C',
              repository.top,
              ...SEE_EVERYTHING,
              ...repository.repoArgs,
              'worktree',
              'remove',
              metadata.path,
            ],
            { allowCodes: [0, 128], env },
          ),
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
      const branch = await this.deleteMergedBranch(repository, metadata, tip);
      if ('failure' in branch)
        return { outcome: 'kept', reason: 'failed', detail: branch.failure };
      // Its commits stay on it: only the base branch having them removes it.
      if (!branch.removed && branch.kept !== 'own-commits')
        return {
          outcome: 'kept',
          reason:
            branch.kept === 'recreated'
              ? 'branch-recreated'
              : branch.kept === 'moved'
                ? 'unpushed'
                : 'checked-out-elsewhere',
          detail:
            branch.kept === 'moved'
              ? 'The worktree was removed. Its branch changed during cleanup and was kept.'
              : branch.kept === 'recreated'
                ? 'The worktree was removed. Its branch was recreated during cleanup and was kept.'
                : branch.kept === 'rebase-in-progress'
                  ? 'The worktree was removed. Git kept the branch for a rebase in progress.'
                  : branch.kept === 'bisect-in-progress'
                    ? 'The worktree was removed. Git kept the branch for a bisect in progress.'
                    : 'The worktree was removed. Its branch was kept because another folder has it checked out.',
        };
    } finally {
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
    assertWorktreeMetadataSessionBinding(metadata, sessionId, true);
    return (
      (await this.sessionWorktreeLocation(metadata)).shape === 'directory' &&
      (await this.branchCheckouts(metadata, true)).registered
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
    inspectDiscard = false,
  ): Promise<SessionWorktreeInspection> {
    assertWorktreeMetadataSessionBinding(metadata, sessionId, inspectDiscard);
    const location = await this.sessionWorktreeLocation(metadata);
    const { shape } = location;
    if (shape === 'repository-missing' || shape === 'private-git-storage')
      return { kind: 'refused', reason: shape, detail: SHAPE_DETAIL[shape] };
    if (shape === 'missing' && !inspectDiscard) return { kind: 'missing' };
    if (shape !== 'directory' && shape !== 'missing' && !inspectDiscard)
      return { kind: 'refused', reason: shape, detail: SHAPE_DETAIL[shape] };
    const checkouts = await this.branchCheckouts(metadata, inspectDiscard);
    if (shape !== 'directory' || !checkouts.registered) {
      if (!inspectDiscard) {
        return checkouts.atPath
          ? {
              kind: 'different-checkout',
              reason: differentCheckout(checkouts.atPath),
            }
          : { kind: 'unregistered-folder' };
      }
      const opened = await this.openOwnRepository(metadata);
      if ('refused' in opened) return opened.refused;
      try {
        const tip = await this.ownBranchTip(opened.repository, metadata.branch);
        if (tip.kind === 'refused') return tip;
        const branch = {
          ...(tip.kind === 'tip' ? { head: tip.commit } : {}),
          checkedOutElsewhere: checkouts.elsewhere,
          ...(tip.kind === 'tip'
            ? {
                branchOperation: await detachedBranchUse(
                  opened.repository,
                  `refs/heads/${metadata.branch}`,
                ),
              }
            : {}),
        };
        if (shape !== 'missing')
          return {
            kind: 'folder-not-worktree',
            ...branch,
            pathKind: shape === 'not-a-directory' ? 'file-or-link' : 'folder',
            pathListed: checkouts.atPath !== undefined,
            possibleLeftover: shape === 'replaced',
            refusal:
              shape === 'not-a-directory'
                ? shape
                : shape === 'directory' && checkouts.atPath
                  ? differentCheckout(checkouts.atPath)
                  : 'replaced',
          };
        return {
          kind: 'folder-missing',
          ...branch,
          ...inspectionLock(checkouts.atPath),
          registered: checkouts.registered,
          pathListed: checkouts.atPath !== undefined,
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
        ...(inspectDiscard
          ? {
              branchOperation: await detachedBranchUse(
                repository,
                `refs/heads/${metadata.branch}`,
              ),
            }
          : {}),
        head: head.commit,
        ...(await this.worktreeStatus(worktree)),
        containsSubmodules: recordContainsSubmodules(location.gitDir),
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
    | { kind: 'branch'; name: string; ref: string; tip: string }
    | { kind: 'unresolvable' }
    | { kind: 'detached' }
  > {
    const ref = metadata.baseRef;
    const named = ref.startsWith('refs/')
      ? undefined
      : await this.refTip(metadata, `refs/heads/${ref}`);
    if (named)
      return {
        kind: 'branch',
        name: ref,
        ref: `refs/heads/${ref}`,
        tip: named,
      };
    const fullName = ref.startsWith('refs/')
      ? ref
      : await this.symbolicFullName(metadata, ref);
    const branch = /^refs\/(?:heads|remotes)\/(.+)$/.exec(fullName)?.[1];
    if (branch) {
      const tip = await this.refTip(metadata, fullName);
      return tip
        ? { kind: 'branch', name: branch, ref: fullName, tip }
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
  async discardSessionWorktree(
    request: SessionDiscardRequest,
  ): Promise<SessionWorktreeDiscard> {
    return this.inRepositoryQueue(request.metadata.repoPath, () =>
      this.discardSessionWorktreeNow(request),
    );
  }

  private async discardSessionWorktreeNow(
    request: SessionDiscardRequest,
  ): Promise<SessionWorktreeDiscard> {
    const { metadata } = request;
    assertWorktreeMetadataSessionBinding(metadata, request.sessionId, true);
    const { shape } = await this.sessionWorktreeLocation(metadata);
    if (shape === 'repository-missing' || shape === 'private-git-storage')
      return { kind: 'refused', reason: shape, detail: SHAPE_DETAIL[shape] };
    const checkouts = await this.branchCheckouts(metadata, true);
    const intact = shape === 'directory' && checkouts.registered;
    const folderMissing = shape === 'missing';
    if (request.folderAlreadyMissing && !request.leaveFolder && !folderMissing)
      return { kind: 'refused', reason: 'worktree-path-returned' };
    if (request.leaveFolder && intact)
      return { kind: 'refused', reason: 'folder-is-worktree' };
    if (!request.leaveFolder && !folderMissing && !intact)
      return {
        kind: 'refused',
        reason:
          shape === 'directory' && checkouts.atPath
            ? differentCheckout(checkouts.atPath)
            : shape === 'replaced' && !checkouts.atPath
              ? 'folder-left'
              : shape === 'not-a-directory'
                ? shape
                : 'replaced',
      };
    const leftFolder = request.leaveFolder === true && !folderMissing;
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
      if (
        (kept && (intact || request.leaveFolder)) ||
        (request.leaveFolder && checkouts.elsewhere)
      )
        return {
          kind: 'refused',
          reason:
            kept === 'moved' ? 'branch-moved' : 'branch-checked-out-elsewhere',
        };
      let removed: {
        hadUncommittedChanges?: boolean;
        ignoredEntries?: number;
      } = {};
      const removeWorktree = checkouts.registered && !leftFolder;
      if (
        leftFolder &&
        (await this.ownCheckoutUsesBranch(repository, metadata, checkouts))
      )
        return { kind: 'refused', reason: 'folder-is-worktree' };
      if (tip.kind === 'tip') {
        const operation = await detachedBranchUse(
          repository,
          `refs/heads/${metadata.branch}`,
        );
        if (operation) return { kind: 'refused', reason: operation };
      }
      if (removeWorktree) {
        // Its record goes, and with it the only trace of commits on no branch.
        // The person was told that none of them is lost.
        try {
          await this.keepLooseCommits(repository, metadata);
        } catch (error) {
          logger.warn('Could not keep the commits of a discarded worktree', {
            error: errorMessage(error),
          });
          return { kind: 'refused', reason: 'status-unavailable' };
        }
        const result = await this.removeOwnWorktree(
          repository,
          metadata,
          request.acceptUncommittedLoss,
          folderMissing,
        );
        if (result.kind === 'refused') return result;
        removed = result;
      }
      const branch =
        tip.kind === 'tip' && !kept
          ? await this.deleteOwnBranch(repository, metadata, tip.commit)
          : { removed: false, ...(kept ? { kept } : {}) };
      if ('beforeDelete' in branch && branch.beforeDelete && leftFolder) {
        const reason = branch.kept;
        if (
          reason === 'rebase-in-progress' ||
          reason === 'bisect-in-progress' ||
          reason === 'checked-out-elsewhere'
        )
          return {
            kind: 'refused',
            reason:
              reason === 'checked-out-elsewhere'
                ? 'branch-checked-out-elsewhere'
                : reason,
          };
      }
      if ('failure' in branch) {
        if (leftFolder) return { kind: 'refused', reason: 'branch-unreadable' };
        throw new Error(branch.failure);
      }
      return {
        kind: 'discarded',
        removedWorktree: removeWorktree,
        removedBranch: branch.removed,
        ...('kept' in branch && branch.kept ? { branchKept: branch.kept } : {}),
        ...removed,
        ...(request.leaveFolder ? { leftFolder } : {}),
        ...(leftFolder
          ? { registrationLeft: checkouts.atPath !== undefined }
          : {}),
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
    const { shape } = await this.sessionWorktreeLocation(metadata);
    return shape === 'directory' || shape === 'missing'
      ? undefined
      : SHAPE_DETAIL[shape];
  }

  /** #4771: the shape check; see {@link SessionWorktreeShape}. */
  private async sessionWorktreeLocation(
    metadata: WorktreeSessionMetadata,
  ): Promise<SessionWorktreeLocation> {
    const top = await this.git.run(
      ['-C', metadata.repoPath, 'rev-parse', '--show-toplevel'],
      { allowCodes: [0, 128] },
    );
    if (
      top.code !== 0 ||
      canonicalizePath(top.stdout.trim()) !==
        canonicalizePath(metadata.repoPath)
    )
      return { shape: 'repository-missing' };
    const entry = lstatOrMissing(metadata.path);
    if (!entry) return { shape: 'missing' };
    if (entry.isSymbolicLink() || !entry.isDirectory())
      return { shape: 'not-a-directory' };
    const common = await this.git.run([
      '-C',
      metadata.repoPath,
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]);
    return linkedWorktreeLocation(
      metadata.path,
      canonicalizePath(common.stdout.trimEnd()),
    );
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

  /**
   * What would be gone with a copy: see `worktree-unsaved-work.ts`. `kept`
   * when Station can't tell, or when a Git operation in it isn't finished.
   */
  private async lookForUnsavedWork(
    repository: LiveRepository,
    metadata: WorktreeSessionMetadata,
    { thorough = false }: { thorough?: boolean } = {},
  ): Promise<
    | { unsaved: WorktreeUnsavedWork; changed: number; loose: LooseCommits }
    | { kept: WorktreeCleanupPreservedReason; detail?: string }
  > {
    try {
      const records = await registeredWorktreeRecords(
        repository.commonDir,
        metadata.path,
      );
      if (records.some(recordContainsSubmodules)) return { kept: 'submodules' };
      const [recordDir] = records;
      if (!recordDir || records.length > 1)
        throw new Error('Git has more than one record of this worktree.');
      if (await hasUnfinishedOperation(recordDir))
        return { kept: 'unfinished-operation' };
      const git = this.git.run;
      let changed: string[];
      let ignored: string[] = [];
      let repositories: string[] = [];
      let buildFolders: string[] = [];
      if (lstatOrMissing(metadata.path)) {
        const worktree = await this.ownRepository(
          metadata.path,
          metadata.path,
          {},
        );
        try {
          ({ changed, ignored, repositories, buildFolders } =
            await unsavedFiles(git, worktree, repository.top, {
              thorough,
              named: this.namedFiles(metadata.path),
            }));
        } finally {
          await worktree.dispose();
        }
      } else changed = await stagedFiles(git, repository, recordDir);
      return {
        unsaved: describeUnsaved({
          changed,
          ignored,
          repositories,
          buildFolders,
          commits: 0,
        }),
        changed: changed.length,
        loose: await looseCommits(git, repository, recordDir, metadata.branch),
      };
    } catch (error) {
      if (error instanceof RepositoryConfigRefusedError)
        return {
          kept: 'unsafe-config',
          detail: unsafeConfigDetail(error.keys),
        };
      logger.warn('Could not read what only a worktree has', {
        error: errorMessage(error),
      });
      return { kept: 'status-unavailable' };
    }
  }

  /** Makes all these references at a commit in one step, or, if a name is taken, none. */
  private async makeRefs(
    repository: LiveRepository,
    refs: readonly string[],
    commit: string,
  ): Promise<boolean> {
    const made = await this.git.run(
      [
        '--git-dir',
        repository.commonDir,
        'update-ref',
        '-m',
        'station: commit of a removed copy',
        '--stdin',
      ],
      {
        allowCodes: [0, 1, 128],
        // Otherwise a pointer to nothing would make what it points to.
        input: refs
          .map((ref) => `option no-deref\ncreate ${ref} ${commit}\n`)
          .join(''),
      },
    );
    if (made.code === 0) return true;
    // Also taken: a name that is a folder of other names.
    if (
      !/(?:reference|symref) already exists|exists; cannot create/.test(
        made.stderr,
      )
    )
      throw new Error(`Git could not name a commit: ${made.stderr.trim()}`);
    return false;
  }

  /** Keeps a commit out of sight, in the branch's {@link leftRefs}. */
  private async keepCommit(
    repository: LiveRepository,
    branch: string,
    commit: string,
  ): Promise<string> {
    const ref = `${leftRefs(branch)}/${commit}`;
    if (!(await this.makeRefs(repository, [ref], commit))) {
      const refs = await this.refsUnder(repository, leftRefs(branch));
      if (refs.get(ref) !== commit)
        throw new Error('Another commit is kept under this name.');
    }
    return ref;
  }

  /** Whether `commit` is `tip` or one before it. */
  private async has(
    repository: LiveRepository,
    tip: string,
    commit: string,
  ): Promise<boolean> {
    const answer = await this.git.run(
      [
        '-C',
        repository.top,
        ...repository.repoArgs,
        'merge-base',
        '--is-ancestor',
        commit,
        tip,
      ],
      {
        allowAnyCode: true,
        env: { ...repository.env, GIT_NO_REPLACE_OBJECTS: '1' },
      },
    );
    return answer.code === 0;
  }

  /** Before a discard: every commit of the copy that no branch has. */
  private async keepLooseCommits(
    repository: LiveRepository,
    metadata: WorktreeSessionMetadata,
  ): Promise<void> {
    const { branch } = metadata;
    for (const recordDir of await registeredWorktreeRecords(
      repository.commonDir,
      metadata.path,
    )) {
      if (lstatOrMissing(join(recordDir, 'reftable')))
        throw new Error('Station cannot read this history (reftable).');
      // Without a log the record holds no commit that could go with it.
      if (!lstatOrMissing(join(recordDir, 'logs', 'HEAD'))?.size) continue;
      const { shown, rest } = await looseCommits(
        this.git.run,
        repository,
        recordDir,
        branch,
      );
      for (const commit of [...shown, ...rest])
        await this.keepCommit(repository, branch, commit);
    }
  }

  /** The references below `root` that name a commit themselves. */
  private async refsUnder(
    repository: LiveRepository,
    root: string,
  ): Promise<Map<string, string>> {
    const listed = await this.git.run(
      [
        '-C',
        repository.top,
        ...repository.repoArgs,
        'for-each-ref',
        '--format=%(objectname) %(refname) %(symref)',
        `${root}/`,
      ],
      { env: { ...repository.env, GIT_NO_REPLACE_OBJECTS: '1' } },
    );
    return new Map(
      listed.stdout.split('\n').flatMap((line) => {
        const [commit, ref, target] = line.split(' ');
        return commit && ref && !target ? [[ref, commit] as const] : [];
      }),
    );
  }

  /**
   * The numbered branches next to `branch` that Station made and that are
   * still there: their name, where they are now and the commit they are for.
   */
  private async numberedBranches(
    repository: LiveRepository,
    branch: string,
  ): Promise<Array<{ name: string; tip: string; made: string }>> {
    const marks = namedRefs(branch);
    const found: Array<{ name: string; tip: string; made: string }> = [];
    for (const [ref, made] of await this.refsUnder(repository, marks)) {
      const name = `${branch}-${ref.slice(marks.length + 1)}`;
      const tip = await this.ownBranchTip(repository, name);
      if (tip.kind !== 'tip') continue;
      // Renamed since, its name can be somebody else's by now.
      if (await this.has(repository, tip.commit, made))
        found.push({ name, tip: tip.commit, made });
    }
    return found;
  }

  /**
   * Gives every commit that no branch has a name before the folder goes: all
   * of them one nobody sees, and what was made on no branch also a branch next
   * to the copy's. Git refuses a taken name, so nothing is replaced.
   */
  private async nameLooseCommits(
    repository: LiveRepository,
    branch: string,
    { shown, rest }: LooseCommits,
  ): Promise<void> {
    if (shown.length > MAX_LOOSE_BRANCHES)
      throw new Error('There are too many commits without a branch.');
    for (const commit of [...rest, ...shown])
      await this.keepCommit(repository, branch, commit);
    let number = 0;
    for (const commit of shown) {
      // Another Station may have been faster with the same commit.
      const named = await this.numberedBranches(repository, branch);
      if (named.some(({ made }) => made === commit)) continue;
      do {
        number += 1;
        if (number > MAX_BRANCH_NUMBER)
          throw new Error('There is no free name for a commit.');
      } while (
        // The mark says that this branch is Station's, however it goes on.
        !(await this.makeRefs(
          repository,
          [`refs/heads/${branch}-${number}`, `${namedRefs(branch)}/${number}`],
          commit,
        ))
      );
    }
  }

  /**
   * The branches of a removed folder that have commits the base branch lacks:
   * its own, and those with its name and a number, also from an earlier try.
   */
  private async branchesLeft(
    repository: LiveRepository,
    metadata: WorktreeSessionMetadata,
  ): Promise<WorktreeBranchLeft[]> {
    const repo = ['-C', repository.top, ...repository.repoArgs];
    const env = { ...repository.env, GIT_NO_REPLACE_OBJECTS: '1' };
    const own = await this.ownBranchTip(repository, metadata.branch);
    const base = await this.resolveBaseBranch(metadata).catch(() => undefined);
    const left: WorktreeBranchLeft[] = [];
    for (const [branch, tip] of [
      ...(own.kind === 'tip' ? [[metadata.branch, own.commit] as const] : []),
      ...(await this.numberedBranches(repository, metadata.branch)).map(
        ({ name, tip }) => [name, tip] as const,
      ),
    ]) {
      const counted =
        base?.kind === 'branch'
          ? await this.git.run(
              [...repo, 'rev-list', '--count', tip, '--not', base.tip],
              { allowAnyCode: true, env },
            )
          : undefined;
      const commits = counted?.code === 0 ? counted.stdout.trim() : '';
      if (commits === '0') continue;
      const made = await this.git.run(
        [...repo, 'show', '--no-patch', '--format=%cI', tip],
        { allowAnyCode: true, env },
      );
      left.push({
        branch,
        ...(/^\d+$/.test(commits) ? { commits: Number(commits) } : {}),
        ...(/^\d{4}-/.test(made.stdout) ? { at: made.stdout.trim() } : {}),
      });
    }
    return left;
  }

  /**
   * The last look directly before a folder goes. Git itself doesn't mind
   * ignored files, what the index hides, or commits without a branch.
   */
  private async nothingLeftToSave(
    repository: LiveRepository,
    metadata: WorktreeSessionMetadata,
  ): Promise<boolean> {
    const look = await this.lookForUnsavedWork(repository, metadata);
    return (
      'unsaved' in look &&
      look.unsaved.files === 0 &&
      look.loose.shown.length + look.loose.rest.length === 0
    );
  }

  /** What a branch has over the base branch, or undefined without a base. */
  async readBranchChanges(
    metadata: WorktreeSessionMetadata,
    branch: string,
    /** Where the copy's own branch was when its folder went. */
    head: string | undefined,
  ): Promise<{ baseBranch: string; diff: string } | undefined> {
    const opened = await this.openOwnRepository(metadata);
    if ('refused' in opened) return undefined;
    const { repository } = opened;
    try {
      const base = await this.resolveBaseBranch(metadata);
      if (base.kind !== 'branch') return undefined;
      // Exactly this branch, not what a tag or a pointer of its name leads to.
      const tip = await this.ownBranchTip(repository, branch);
      if (tip.kind !== 'tip') return undefined;
      // Renamed since, its name can be somebody else's by now.
      const still =
        branch === metadata.branch
          ? head !== undefined && (await this.has(repository, tip.commit, head))
          : // Of this very commit: the name can move between two reads.
            (await this.numberedBranches(repository, metadata.branch)).some(
              (one) => one.name === branch && one.tip === tip.commit,
            );
      if (!still) return undefined;
      const diff = await this.git.run(
        [
          '-C',
          repository.top,
          ...repository.repoArgs,
          'diff',
          '--no-color',
          `${base.tip}...${tip.commit}`,
          '--',
        ],
        {
          maxOutputBytes: MAX_CHANGES_BYTES,
          env: { ...repository.env, GIT_NO_REPLACE_OBJECTS: '1' },
        },
      );
      return { baseBranch: base.name, diff: diff.stdout };
    } finally {
      await repository.dispose();
    }
  }

  /** What a discard of this copy would lose, or undefined when unknown. */
  async readUnsavedWork(
    metadata: WorktreeSessionMetadata,
  ): Promise<WorktreeUnsavedWork | undefined> {
    const opened = await this.openOwnRepository(metadata);
    if ('refused' in opened) return undefined;
    const { repository } = opened;
    try {
      const head = await this.ownBranchTip(repository, metadata.branch);
      const look = await this.lookForUnsavedWork(repository, metadata, {
        thorough: true,
      });
      if (!('unsaved' in look)) return undefined;
      // Those on no branch stay out of sight after a discard, so none is lost.
      const commits = await commitsOnlyHere(this.git.run, repository, {
        branch: metadata.branch,
        commits: head.kind === 'tip' ? [head.commit] : [],
        staying: [
          ...look.loose.shown,
          ...look.loose.rest,
          ...(
            await this.refsUnder(repository, leftRefs(metadata.branch))
          ).values(),
        ],
      });
      return { ...look.unsaved, commits };
    } finally {
      await repository.dispose();
    }
  }

  /** #4771: the branch's tip, refusing a branch that is a symbolic ref. */
  private async ownBranchTip(
    repository: LiveRepository,
    branch: string,
    real = false,
  ): Promise<
    | { kind: 'tip'; commit: string }
    | { kind: 'missing' }
    | {
        kind: 'refused';
        reason: 'unsafe-config' | 'branch-unreadable';
        detail: string;
      }
  > {
    const repo = real
      ? ['--git-dir', repository.commonDir]
      : ['-C', repository.top, ...repository.repoArgs];
    const env = {
      ...(real ? undefined : repository.env),
      GIT_NO_REPLACE_OBJECTS: '1',
    };
    const ref = `refs/heads/${branch}`;
    // `rev-parse` also finds a tag that is called like the branch's full name,
    // so the commit comes from the one question that takes the name exactly.
    const exact = await this.git.run(
      [...repo, 'show-ref', '--verify', '--hash', ref],
      { allowCodes: [0, 1, 128], env },
    );
    const at = exact.code === 0 ? exact.stdout.trim() : undefined;
    const tip = await this.git.run(
      [
        ...repo,
        'rev-parse',
        '--verify',
        '--quiet',
        `${at && FULL_COMMIT.test(at) ? at : ref}^{commit}`,
      ],
      { allowCodes: [0, 1, 128], env },
    );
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
    const commit = tip.stdout.trim();
    if (tip.code === 0 && FULL_COMMIT.test(commit))
      return at === commit ? { kind: 'tip', commit } : { kind: 'missing' };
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
        // `traditional` would list every file of installed packages.
        '--ignored=matching',
      ],
      { env: { ...worktree.env, GIT_NO_REPLACE_OBJECTS: '1' } },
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
    mustStayMissing = false,
    /** Asked as the very last thing: false refuses the removal. */
    stillClean?: () => Promise<boolean>,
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
    const removalShape = async () =>
      (await this.sessionWorktreeLocation(metadata)).shape;
    const initialShape = await removalShape();
    if (mustStayMissing && initialShape !== 'missing')
      return { kind: 'refused', reason: 'worktree-path-returned' };
    if (initialShape !== 'directory' && initialShape !== 'missing')
      return { kind: 'refused', reason: initialShape };
    let status: { dirty: boolean; ignoredEntries: number } | undefined;
    if (initialShape === 'directory') {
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
      } catch (error) {
        logger.warn('Could not read worktree status before removal', {
          error: errorMessage(error),
        });
        return { kind: 'refused', reason: 'status-unavailable' };
      } finally {
        await worktree.dispose();
      }
      if (status.dirty && !acceptUncommittedLoss) return UNCOMMITTED_REFUSAL;
    }
    const remove = (force: boolean) =>
      withFullRecord(repository.commonDir, metadata.path, () =>
        this.git.run(
          [
            '-C',
            repository.top,
            ...SEE_EVERYTHING,
            ...repository.repoArgs,
            'worktree',
            'remove',
            ...(force ? ['--force'] : []),
            metadata.path,
          ],
          {
            allowAnyCode: true,
            env: { ...repository.env, GIT_NO_REPLACE_OBJECTS: '1' },
          },
        ),
      );
    if (stillClean && !(await stillClean())) return UNCOMMITTED_REFUSAL;
    // Git checks populated submodules before checking for uncommitted files.
    // Without that check, --force would remove even a manually populated submodule.
    // Git has no missing-only removal. Recheck with no await before launching it.
    if (initialShape === 'missing' && lstatOrMissing(metadata.path))
      return { kind: 'refused', reason: 'worktree-path-returned' };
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
      const shape = await removalShape();
      if (shape !== 'directory')
        return {
          kind: 'refused',
          reason: shape === 'missing' ? 'replaced' : shape,
        };
      if (!(await this.branchCheckouts(metadata)).registered)
        return { kind: 'refused', reason: 'replaced' };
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
    if (
      removed.code === 128 &&
      /^fatal: validation failed, cannot remove working tree: '[\s\S]*'(?: does not point back to '[\s\S]*'| is not a \.git file(?:, error code \d+)?| does not exist)$/.test(
        removed.stderr.trimEnd(),
      )
    )
      return { kind: 'refused', reason: 'foreign' };
    throw new WorktreeRemovalError(
      `git worktree remove failed with ${removed.signal ?? `code ${removed.code}`}: ${removed.stderr.trim() || removed.stdout.trim()}`,
      removed.signal
        ? 'signaled'
        : removed.code !== 128
          ? 'incomplete'
          : gitRefusedLockedWorktree(removed.stderr)
            ? 'locked'
            : 'refused',
    );
  }

  /**
   * Delete at the confirmed tip in the real Git directory. A checked copy
   * can contain a separate packed-refs file. The runner disables reference hooks.
   */
  private async deleteOwnBranch(
    repository: LiveRepository,
    metadata: WorktreeSessionMetadata,
    tip: string,
    /** Deletes only while this branch is still exactly there. */
    base?: { ref: string; tip: string },
  ): Promise<
    | { removed: true }
    | { removed: false; kept: BranchKept; beforeDelete?: true }
    | { removed: false; failure: string }
  > {
    const gitDir = ['--git-dir', repository.commonDir];
    const ref = `refs/heads/${metadata.branch}`;
    const inUse = () => this.branchUse(repository, metadata, ref);
    const before = await inUse();
    if (before) return { removed: false, kept: before, beforeDelete: true };
    const deleted = await this.git.run(
      base
        ? [...gitDir, 'update-ref', '--stdin']
        : [...gitDir, 'update-ref', '--no-deref', '-d', ref, tip],
      {
        allowCodes: [0, 1, 128],
        ...(base
          ? {
              input: [
                'start',
                'option no-deref',
                `verify ${base.ref} ${base.tip}`,
                'option no-deref',
                `delete ${ref} ${tip}`,
                'prepare',
                'commit',
                '',
              ].join('\n'),
            }
          : {}),
      },
    );
    if (deleted.code !== 0) {
      const current = await this.ownBranchTip(
        repository,
        metadata.branch,
        true,
      );
      if (current.kind === 'missing') return { removed: true };
      if (
        /is at [a-f0-9]+ but expected [a-f0-9]+$/.test(deleted.stderr.trimEnd())
      )
        return { removed: false, kept: 'moved' };
      // The base branch went meanwhile: nobody knows any more what it has.
      if (base && /unable to resolve reference/.test(deleted.stderr))
        return { removed: false, kept: 'moved' };
      return {
        removed: false,
        failure: `git update-ref failed: ${deleted.stderr.trim() || 'Git gave no reason.'}`,
      };
    }
    const restoreIfAbsent = async () => {
      const restored = await this.git.run(
        [...gitDir, 'update-ref', '--no-deref', ref, tip, ''],
        { allowCodes: [0, 1, 128] },
      );
      if (
        restored.code !== 0 &&
        !/(?:dangling symref|reference) already exists$/.test(
          restored.stderr.trimEnd(),
        )
      )
        throw new Error(
          `git update-ref could not restore the branch: ${restored.stderr.trim()}`,
        );
    };
    let kept: BranchKept | undefined;
    try {
      kept = await inUse();
    } catch (error) {
      await restoreIfAbsent();
      return { removed: false, failure: errorMessage(error) };
    }
    if (kept) {
      await restoreIfAbsent();
      return { removed: false, kept };
    }
    const remaining = await this.ownBranchTip(
      repository,
      metadata.branch,
      true,
    );
    if (remaining.kind === 'refused') throw new Error(remaining.detail);
    if (remaining.kind === 'missing') return { removed: true };
    return { removed: false, kept: 'recreated' };
  }

  /**
   * Deletes the copy's branch only if its base branch has every commit of it.
   * Git checks both branches and deletes in one step, so nobody can move the
   * base, or delete it, in between. In doubt the branch stays: it is small.
   */
  private async deleteMergedBranch(
    repository: LiveRepository,
    metadata: WorktreeSessionMetadata,
    tip: string,
  ) {
    const kept = { removed: false as const, kept: 'own-commits' as const };
    const base = await this.resolveBaseBranch(metadata);
    if (base.kind !== 'branch' || !base.ref.startsWith('refs/heads/'))
      return kept;
    if (base.ref === `refs/heads/${metadata.branch}`) return kept;
    const alias = await this.git.run(
      ['--git-dir', repository.commonDir, 'symbolic-ref', '-q', base.ref],
      { allowCodes: [0, 1, 128] },
    );
    if (alias.code !== 1) return kept;
    const merged = await this.git.run(
      [
        '-C',
        repository.top,
        ...repository.repoArgs,
        'merge-base',
        '--is-ancestor',
        tip,
        base.tip,
      ],
      {
        allowAnyCode: true,
        env: { ...repository.env, GIT_NO_REPLACE_OBJECTS: '1' },
      },
    );
    if (merged.code !== 0) return kept;
    // Git's check looks through a base that just became a pointer, even one to
    // the branch it deletes. So the commit has a name of its own until the
    // base is seen to have it still, and keeps it if anything is odd.
    const safety = await this.keepCommit(repository, metadata.branch, tip);
    const deleted = await this.deleteOwnBranch(repository, metadata, tip, base);
    const pointer = await this.git.run(
      ['--git-dir', repository.commonDir, 'symbolic-ref', '-q', base.ref],
      { allowAnyCode: true },
    );
    const now = await this.git.run(
      [
        '--git-dir',
        repository.commonDir,
        'show-ref',
        '--verify',
        '--hash',
        base.ref,
      ],
      { allowAnyCode: true },
    );
    if (pointer.code === 1 && now.stdout.trim() === base.tip) {
      await this.git.run(
        [
          '--git-dir',
          repository.commonDir,
          'update-ref',
          '--no-deref',
          '-d',
          safety,
          tip,
        ],
        { allowAnyCode: true },
      );
      return deleted;
    }
    if (!deleted.removed) return deleted;
    // Back under its own name, if nobody has taken that meanwhile.
    await this.git.run(
      [
        '--git-dir',
        repository.commonDir,
        'update-ref',
        '--no-deref',
        `refs/heads/${metadata.branch}`,
        tip,
        '',
      ],
      { allowAnyCode: true },
    );
    return kept;
  }

  private async branchUse(
    repository: LiveRepository,
    metadata: WorktreeSessionMetadata,
    ref: string,
  ): Promise<'checked-out-elsewhere' | WorktreeBranchOperation | undefined> {
    const checkouts = await this.branchCheckouts(metadata, true);
    // Git can list a foreign checkout as live at an old worktree path.
    // Ask Git which repository it sees there independently of the classifier.
    if (
      checkouts.elsewhere ||
      (await this.ownCheckoutUsesBranch(repository, metadata, checkouts))
    )
      return 'checked-out-elsewhere';
    return detachedBranchUse(repository, ref);
  }

  private async ownCheckoutUsesBranch(
    repository: LiveRepository,
    metadata: WorktreeSessionMetadata,
    checkouts: { registered: boolean; atPath?: WorktreeListEntry },
  ): Promise<boolean> {
    if (!checkouts.registered || checkouts.atPath?.prunable) return false;
    if (!lstatOrMissing(metadata.path)?.isDirectory()) return false;
    // This discovery command reads no refs or checkout content. The runner
    // still applies the no-hooks, no-network and config hardening.
    const common = await this.git.run(
      [
        '-C',
        metadata.path,
        'rev-parse',
        '--path-format=absolute',
        '--git-common-dir',
      ],
      {
        allowCodes: [0, 128],
        env: { GIT_CEILING_DIRECTORIES: dirname(metadata.path) },
      },
    );
    return (
      common.code === 0 &&
      canonicalizePath(common.stdout.trimEnd()) ===
        canonicalizePath(repository.commonDir)
    );
  }

  private async readOwnedBranch(metadata: WorktreeSessionMetadata) {
    const opened = await this.openOwnRepository(metadata);
    if ('refused' in opened) return opened.refused;
    try {
      return await this.ownBranchTip(opened.repository, metadata.branch);
    } finally {
      await opened.repository.dispose();
    }
  }

  async readSessionBranchHead(
    metadata: WorktreeSessionMetadata,
  ): Promise<string | undefined> {
    const head = await this.readOwnedBranch(metadata);
    return head.kind === 'tip' ? head.commit : undefined;
  }

  /** What remains after cleanup, where Git can verify it. */
  async observeSessionWorktree(metadata: WorktreeSessionMetadata): Promise<{
    worktree: 'present' | 'absent' | 'unknown';
    branch: 'present' | 'absent' | 'unknown';
  }> {
    const branch = await this.readOwnedBranch(metadata);
    let worktree: 'present' | 'absent' | 'unknown';
    try {
      worktree =
        lstatOrMissing(metadata.path) ||
        (await this.branchCheckouts(metadata, true)).atPath
          ? 'present'
          : 'absent';
    } catch {
      worktree = 'unknown';
    }
    return {
      worktree,
      branch:
        branch.kind === 'tip'
          ? 'present'
          : branch.kind === 'missing'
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
      await checkJjWorktree(request.repoPath, request.excludeUncommittedSource);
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
    let kept: WorktreeCleanupPreservation | undefined;
    await this.cleanup({
      metadata: {
        ...metadata,
        cleanupPolicy: 'cleanup',
        preserveOnFailure: false,
      },
      terminalState: 'cancelled',
      onPreserved: (reason, unsaved) => {
        kept = { reason, ...(unsaved ? { unsaved } : {}) };
      },
    });
    // No Session stands for this copy, so no list shows it.
    if (kept)
      logger.warn(
        `LEAKED WORKTREE: kept the worktree of a start that failed at ${metadata.path}`,
        {
          worktreePath: metadata.path,
          worktreeBranch: metadata.branch,
          worktreeRepoPath: metadata.repoPath,
          ...kept,
        },
      );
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

  /** One removal at a time in a repository; see {@link finalizeForTask}. */
  async cleanup(
    request: WorktreeCleanupRequest,
  ): Promise<'removed' | 'preserved'> {
    return await this.inRepositoryQueue(request.metadata.repoPath, () =>
      this.cleanupNow(request),
    );
  }

  private async cleanupNow(
    request: WorktreeCleanupRequest,
  ): Promise<'removed' | 'preserved'> {
    const { metadata } = request;
    if (request.sessionId)
      assertWorktreeMetadataSessionBinding(metadata, request.sessionId);
    const policy = cleanupPolicyForTerminalState(
      metadata,
      request.terminalState,
    );
    if (policy === 'preserve') {
      // A copy kept because its agent failed: a person decides about it, so
      // they hear what is in it. Any other kept copy is its chat's own.
      if (metadata.cleanupPolicy === 'cleanup' && request.onPreserved) {
        const unsaved = await this.readUnsavedWork(metadata).catch(
          () => undefined,
        );
        if (unsaved && unsaved.files + unsaved.commits > 0)
          request.onPreserved('unsaved-work', unsaved);
        else request.onPreserved('agent-failed');
      }
      return await this.preserve(request);
    }

    try {
      const problem = await this.sessionWorktreeRemovalProblem(metadata);
      if (problem) throw new Error(problem);
      const checkouts = await this.branchCheckouts(metadata);
      if (!checkouts.registered) {
        if (checkouts.atPath)
          request.onPreserved?.(await this.awayFromBranch(metadata));
        throw new Error(
          'Worktree cleanup target is not registered to its session branch',
        );
      }
      const opened = await this.openOwnRepository(metadata);
      if ('refused' in opened) {
        request.onPreserved?.('unsafe-config');
        return await this.preserve(request);
      }
      const { repository } = opened;
      try {
        const head = await this.ownBranchTip(repository, metadata.branch);
        if (head.kind === 'refused') throw new Error(head.detail);
        const tip = head.kind === 'tip' ? head.commit : undefined;
        const before = await this.lookForUnsavedWork(repository, metadata, {
          thorough: true,
        });
        if ('kept' in before) {
          request.onPreserved?.(before.kept);
          return await this.preserve(request);
        }
        const { unsaved } = before;
        if (unsaved.files > 0) {
          request.onPreserved?.('unsaved-work', unsaved);
          return await this.preserve(request);
        }
        await this.nameLooseCommits(repository, metadata.branch, before.loose);
        // Never forced: what arrives after that look makes Git refuse.
        const removed = await this.removeOwnWorktree(
          repository,
          metadata,
          false,
          false,
          () => this.nothingLeftToSave(repository, metadata),
        );
        if (removed.kind === 'refused') {
          const { reason } = removed;
          if (reason === 'uncommitted-changes') {
            const after = await this.lookForUnsavedWork(repository, metadata);
            request.onPreserved?.(
              'unsaved-work',
              'unsaved' in after && after.unsaved.files > 0
                ? after.unsaved
                : { files: 1, commits: 0 },
            );
            return await this.preserve(request);
          }
          if (
            reason === 'submodules' ||
            reason === 'unsafe-config' ||
            reason === 'status-unavailable'
          ) {
            request.onPreserved?.(reason);
            return await this.preserve(request);
          }
          throw new Error(
            removed.detail ?? `Worktree cleanup refused (${reason}).`,
          );
        }
        if (tip) {
          const branch = await this.deleteMergedBranch(
            repository,
            metadata,
            tip,
          );
          if ('failure' in branch) throw new Error(branch.failure);
        }
        const left = await this.branchesLeft(repository, metadata);
        if (left.length > 0) request.onBranchesLeft?.(left);
      } finally {
        await repository.dispose();
      }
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

  /** Why a copy isn't on its branch: Git is in the middle of something? */
  private async awayFromBranch(
    metadata: WorktreeSessionMetadata,
  ): Promise<'unfinished-operation' | 'other-branch'> {
    const location = await this.sessionWorktreeLocation(metadata);
    return location.shape === 'directory' &&
      (await hasUnfinishedOperation(location.gitDir).catch(() => false))
      ? 'unfinished-operation'
      : 'other-branch';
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
   * #4771: where git has the metadata's branch checked out: at its own path
   * (`registered`), and whether at any other path too (`elsewhere`), the
   * repository's main checkout included. Same checks as cleanup.
   */
  private async branchCheckouts(
    metadata: WorktreeSessionMetadata,
    allowReplacement = false,
  ): Promise<{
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
    const pathForComparison = allowReplacement
      ? recordedWorktreePath
      : canonicalizePath;
    const expectedPath = pathForComparison(metadata.path);
    const branchSuffix = metadata.branch.split('/').at(-1);
    if (!branchSuffix || basename(expectedPath) !== branchSuffix) {
      throw new Error('Invalid worktree cleanup path shape');
    }
    assertWorktreePathPolicy({
      repoRoot,
      worktreeBaseDir: dirname(expectedPath),
      worktreePath: expectedPath,
      preserveFinalComponent: allowReplacement,
    });
    const registered = await this.git.run([
      '-C',
      repoRoot,
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ]);
    const entries = parseWorktreeList(registered.stdout).map((entry) => ({
      ...entry,
      path: pathForComparison(entry.path),
    }));
    const atPath = entries.find((entry) => entry.path === expectedPath);
    const onBranch = entries.filter(
      (entry) => entry.branch === metadata.branch,
    );
    return {
      registered: atPath?.branch === metadata.branch,
      atPath,
      elsewhere: onBranch.some((entry) => entry.path !== expectedPath),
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
        staleOwnRecord: TaskRegistration | undefined;
        checkedOutElsewhere: boolean;
        /** Gone folders git still registers this branch at, elsewhere. */
        staleElsewhere: TaskRegistration[];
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
      const own: TaskRegistration[] = [];
      for (const entry of registered) {
        if (entry.branch === branch)
          own.push(owner ? await taskRegistration(repository, entry) : entry);
      }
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

      // Before the changes are counted: git calls nearly all work in progress
      // in a jj repository uncommitted, and committing it is not the way out.
      // A copy Station makes to keep two writers apart is still made: its
      // branch reaches jj through git, and refusing would stop the writer.
      await checkJjWorktree(repoRoot, request.excludeUncommittedSource);

      const status = await this.git.run([...repo, 'status', '--porcelain'], {
        env,
      });
      const changed = status.stdout.split('\n').filter((line) => line.trim());
      if (changed.length > 0 && !request.excludeUncommittedSource) {
        worktreeConflictPreventedTotal.add(1, {
          detection_source: 'dirty_repo',
        });
        throw dirtyRepositoryRefusal(changed);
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

      if (reattach) {
        // git refuses this for the folders it can list, but not for the main
        // one when the Project folder is itself a linked worktree.
        const open = await branchesOpenElsewhere(
          { commonDir: repository.commonDir },
          async (args) =>
            (await this.git.run([...repo, ...args], { env })).stdout,
        );
        if (open.has(branch))
          throw new WorktreePreparationError({
            code: 'task-worktree-branch-in-use',
          });
      }

      await makeCopiesFolder(worktreeBaseDir);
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
