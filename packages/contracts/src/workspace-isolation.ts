export type ParallelWriterPolicy = 'isolate' | 'share-with-warning' | 'refuse';

export const PARALLEL_WRITER_REFUSED_CODE = 'parallel_writer_refused';
export const PARALLEL_WRITER_WARNING_CODE = 'parallel_writer_workspace';

export const PARALLEL_WRITER_DECISION_METADATA_KEY = 'parallelWriterDecision';

export interface ParallelWriterDecision {
  policy: ParallelWriterPolicy;
  reason: string;
}

export type WorkspaceIsolationMode = 'shared' | 'worktree';

/**
 * The workspace mode a new project chat starts in, resolved once:
 * the project record's own choice, then the Station default
 * (`AppConfig.defaultWorkspaceIsolation`), then `'shared'`.
 *
 * Exported rather than inlined because more than one seam has to reach the
 * SAME answer. The execution-target resolver decides the mode, and the
 * plugin foreground-invocation admission separately re-checks it as a
 * provisioning precondition — if those two disagree, a Station whose default
 * is `worktree` resolves a worktree for a project that names no mode and is
 * then refused admission to provision it. A second reader of a resolution is
 * a second chance to get the resolution wrong; there is one function, and
 * every reader calls it.
 */
export function resolveWorkspaceIsolationMode(
  projectDefault: WorkspaceIsolationMode | undefined,
  stationDefault: WorkspaceIsolationMode | undefined,
): WorkspaceIsolationMode {
  return projectDefault ?? stationDefault ?? 'shared';
}

export type WorktreeCleanupPolicy = 'cleanup' | 'preserve';

export type WorktreeCleanupPreservedReason =
  | 'submodules'
  | 'unsafe-config'
  | 'status-unavailable'
  | 'unsaved-work'
  /** A Git merge, pick or rebase in it isn't finished. */
  | 'unfinished-operation'
  /** Its folder isn't on the branch Station made for it any more. */
  | 'other-branch'
  /** Its agent failed, so that somebody can look; nothing in it is unsaved. */
  | 'agent-failed';

/** Work that only a separate copy has: it would be gone with the copy. */
export interface WorktreeUnsavedWork {
  /** Changed, new or deleted files that are in no commit. */
  files: number;
  /**
   * Commits that no other branch and no remote has. Only a discard loses
   * them, so it is 0 for a copy that Station kept: its branch would stay.
   */
  commits: number;
  /** How many of `files` Git ignores and no tool made, such as `.env`. */
  ignored?: number;
  /**
   * How many of `files` are folders with a Git repository of their own. They
   * come first in `names`.
   */
  repositories?: number;
  /** Up to 50 of the files, the ignored ones before the others. */
  names?: string[];
  /**
   * Up to 50 folders such as `dist` with what a build made. They go with the
   * copy and aren't in `files`; a document or a picture in one is.
   */
  buildFolders?: string[];
}

/** A branch that stayed when its copy's folder went, because it has commits. */
export interface WorktreeBranchLeft {
  branch: string;
  /** How many its base branch doesn't have; absent when Station can't tell. */
  commits?: number;
  /** When its newest commit was made. */
  at?: string;
}

/** Why Station kept a copy it would otherwise have removed. */
export interface WorktreeCleanupPreservation {
  reason: WorktreeCleanupPreservedReason;
  /** What stood in the way when Station looked, for `unsaved-work`. */
  unsaved?: WorktreeUnsavedWork;
}

export type WorktreeBranchOperation =
  | 'rebase-in-progress'
  | 'bisect-in-progress';

export interface WorktreeIsolationPolicy {
  branchPrefix?: string;
  cleanupOnCompletion?: boolean;
  preserveOnFailure?: boolean;
  baseRef?: string;
  worktreeBaseDir?: string;
}

export interface WorkspaceIsolationConfig {
  mode: WorkspaceIsolationMode;
  policy?: WorktreeIsolationPolicy;
}

/**
 * #4507: who owns a provisioned worktree when it is not the Session that
 * started in it. A Task-owned worktree is shared by every Session of that
 * Task and is finalized when the Task reaches `done` or `canceled`, never
 * when one of its Sessions exits. Absent: the starting Session owns it.
 */
export interface WorktreeTaskOwner {
  kind: 'task';
  taskId: string;
}

export interface WorktreeSessionMetadata {
  mode: 'worktree';
  repoPath: string;
  path: string;
  branch: string;
  baseRef: string;
  /** Resolved commit used to create this worktree; absent on older records. */
  baseCommit?: string;
  cleanupPolicy: WorktreeCleanupPolicy;
  preserveOnFailure: boolean;
  createdAt: string;
  /** #4507: set only for a Task-owned worktree; see {@link WorktreeTaskOwner}. */
  owner?: WorktreeTaskOwner;
}

export type WorkspaceIsolationMetadata =
  | { mode: 'shared' }
  | WorktreeSessionMetadata;

/**
 * #4771: what became of a worktree Session's output, recorded at most once.
 *
 * - `discarded`: a person asked; Station removed the worktree it created for
 *   that Session and its branch. A discard is refused, before anything is
 *   removed, while the branch has moved on or another checkout has it. Only
 *   when completing an earlier discard whose worktree is already gone is the
 *   branch kept in those cases, and the evidence says why (`branchKept`).
 *   Files the repository ignores are removed with the worktree without
 *   needing `acceptUncommittedLoss`; the evidence counts them.
 * - `kept`: derived, never asserted. The base's current tip contained the
 *   worktree branch's head commit when it was recorded. A squash merge does
 *   not contain the head commit, so it is never `kept`; see `released`.
 * - `released`: a pull request whose head branch and head commit match the
 *   worktree branch was open or merged when it was recorded.
 * - `cleaned-up-without-decision`: the Session's cleanup policy removed the
 *   worktree and no decision had been recorded.
 */
export type WorktreeOutputOutcome =
  | 'discarded'
  | 'kept'
  | 'released'
  | 'cleaned-up-without-decision';

/**
 * Who settled it, derived by Station from the request's authenticated
 * principal (or Station's own cleanup policy), never named by the caller.
 */
export type WorktreeOutputSettlementActor =
  | { kind: 'person'; id: string }
  | { kind: 'station'; id: 'worktree-cleanup-policy' };

/** The forge's own answer about the pull request a `released` names. */
export interface WorktreeOutputPullRequestEvidence {
  provider: string;
  host: string;
  repository: { owner: string; name: string };
  ref: string;
  url: string;
  /** The forge's state when recorded: `OPEN` or `MERGED`. */
  state: string;
  sourceBranch: string;
  targetBranch: string;
  headSha: string;
}

/** What Station checked or did; which fields appear depends on the outcome. */
export interface WorktreeOutputSettlementEvidence {
  /** `kept`: the base ref's tip that contained the head commit. */
  containingCommit?: string;
  /** `released`: the pull request read from the forge. */
  pullRequest?: WorktreeOutputPullRequestEvidence;
  /** `discarded`: the worktree had uncommitted or untracked changes. */
  hadUncommittedChanges?: boolean;
  /** `discarded`: the folder was already absent when Station checked it for this decision. */
  folderAlreadyMissing?: true;
  /** `discarded`: the request accepted losing those changes. */
  acceptedUncommittedLoss?: boolean;
  /**
   * `discarded`: how many ignored paths `git status` listed in the worktree
   * when it was removed. Every untracked path is listed, so an ignored
   * directory counts each file in it. Ignored files are removed without
   * `acceptUncommittedLoss`.
   */
  ignoredEntries?: number;
  /**
   * `discarded`: whether this settlement's own Git effect removed the
   * worktree registration and deleted the branch (`false` when it was
   * already gone, or kept).
   */
  removedWorktree?: boolean;
  removedBranch?: boolean;
  /** `discarded`: the request left the folder at the recorded path alone. */
  leftFolder?: boolean;
  /** The person who chose to leave the folder, including on a retry. */
  leftFolderBy?: WorktreeOutputSettlementActor;
  /** Git still had a record for the path when the folder was left. */
  registrationLeft?: boolean;
  /**
   * `cleaned-up-without-decision`: what was observed after the cleanup
   * policy ran. It says what is gone, not who removed it; `unknown` when git
   * could not tell.
   */
  afterCleanup?: {
    worktree: 'present' | 'absent' | 'unknown';
    branch: 'present' | 'absent' | 'unknown';
  };
  /** `cleaned-up-without-decision`: the branches with commits of the work. */
  branchesLeft?: WorktreeBranchLeft[];
  /** How many more there are than the record can name. */
  moreBranchesLeft?: number;
  /**
   * `discarded`: why the branch was kept: it gained a commit after the head
   * was recorded (`moved`), or another checkout has it checked out
   * (`checked-out-elsewhere`). A detached rebase can still need the branch
   * (`rebase-in-progress` or `bisect-in-progress`), even if the folder is offline.
   */
  branchKept?:
    | 'moved'
    | 'recreated'
    | 'checked-out-elsewhere'
    | 'rebase-in-progress'
    | 'bisect-in-progress';
  /** `kept`: the branch the base ref named when it was checked. */
  baseBranch?: string;
  /** `cleaned-up-without-decision`: the Session's terminal state. */
  terminalState?: 'completed' | 'failed' | 'cancelled';
}

/**
 * One worktree Session's settlement. `pending` exists only for a discard
 * whose Git effect may have started; it is never a decided outcome.
 */
export interface WorktreeOutputSettlement {
  sessionId: string;
  state: 'pending' | 'settled';
  outcome: WorktreeOutputOutcome;
  actor: WorktreeOutputSettlementActor;
  requestKey: string;
  repoPath: string;
  worktreePath: string;
  branch: string;
  baseRef: string;
  /** The commit the worktree started from; absent on older records. */
  baseCommit?: string;
  /** The worktree branch's head commit the decision was made on. */
  headCommit?: string;
  evidence: WorktreeOutputSettlementEvidence;
  requestedAt: string;
  settledAt?: string;
}

/** The body a person sends to settle; Station derives everything else. */
export type WorktreeOutputSettlementRequest =
  | {
      requestKey: string;
      outcome: 'discarded';
      /** Required to discard a worktree with uncommitted or untracked changes. */
      acceptUncommittedLoss?: boolean;
      /**
       * The branch head the person was shown (`WorktreeDiscardInspection`).
       * A branch that has gained a commit since is refused (`branch-moved`),
       * so a commit made while the confirmation was open is not lost.
       */
      expectedHead?: string;
      /** Discard only the branch when something else occupies the path. */
      leaveFolder?: true;
      /** Clear the record only if the folder, Git's record, and branch are absent. */
      expectedAbsent?: true;
    }
  | { requestKey: string; outcome: 'kept' }
  | {
      requestKey: string;
      outcome: 'released';
      pullRequest: {
        provider: string;
        host: string;
        repository: { owner: string; name: string };
        ref: string;
      };
    };

/** The worktree a conversation holds, as the Session that owns it recorded it. */
export interface SessionWorktreeFacts {
  path: string;
  branch: string;
  baseRef: string;
  createdAt: string;
}

/** Open chat worktrees and other linked checkouts found for this Project. */
export interface ProjectWorktreesRead {
  kept: Array<{
    conversationId: string;
    title: string;
    path: string;
    branch: string;
    lastActivityAt: string;
    turnRunning: boolean;
    folderState: 'present' | 'missing' | 'unread' | 'not-checked';
    discardPending: boolean;
    cleanupPreservedReason?: WorktreeCleanupPreservedReason;
    /** For `unsaved-work`: what nobody else has. */
    cleanupUnsaved?: WorktreeUnsavedWork;
    canDiscard: boolean;
  }>;
  unrecorded: Array<{
    path: string;
    branch: string | null;
    folderName: string;
    removeCommand: string | null;
  }>;
  repositories: Array<{ path: string; truncated: boolean; unread: boolean }>;
  inventoryLimited: boolean;
  unrecordedLimited?: boolean;
}

export const WORKTREE_DISCARD_REFUSAL_DETAIL = 'worktree-discard-refusal';

/**
 * What discarding a Session's worktree would lose, read now. It records and
 * removes nothing; a discard is judged again when it is asked for.
 */
export type WorktreeDiscardInspection =
  | {
      state: 'missing';
      /** The folder itself is absent, including when Git still lists it. */
      folderMissing?: true;
      /** Git still lists the worktree with a lock. */
      locked?: true;
      /** The reason Git stored with the lock, for display. */
      lockReason?: string;
      /** The folder, its Git record, and the branch are gone. */
      nothingLeftToDiscard?: true;
      /** This host can settle the record without changing Git. */
      canClearRecord?: true;
      /** The branch head (or pending discard's recorded head); send as `expectedHead`. */
      head?: string;
      containsSubmodules?: boolean;
      blockedDetail?: string;
      turnRunning?: boolean;
      branchCheckedOutElsewhere?: boolean;
      branchOperation?: WorktreeBranchOperation;
    }
  /**
   * A folder is still on disk and Git no longer lists it as this Session's
   * worktree. A discard is refused until a person deals with that folder.
   */
  | { state: 'left-behind'; blockedDetail?: string }
  /** Git lists the folder, with another branch or a detached checkout. */
  | {
      state: 'different-checkout';
      checkout: 'other-branch' | 'detached';
      blockedDetail?: string;
    }
  | {
      state: 'folder-not-worktree';
      head: string | null;
      commitsNotOnBase: boolean | null;
      baseBranch: string | null;
      turnRunning: boolean;
      branchCheckedOutElsewhere: boolean;
      leftByDiscard: boolean;
      pathKind: 'folder' | 'file-or-link';
      pathListed?: boolean;
      checkout?: 'other-branch' | 'detached';
      blockedDetail?: string;
      branchOperation?: WorktreeBranchOperation;
    }
  | { state: 'unreadable'; detail: string }
  | {
      state: 'present';
      /** The branch head; send it back as `expectedHead`. */
      head: string;
      uncommittedChanges: boolean;
      branchOperation?: WorktreeBranchOperation;
      /** Git lists this worktree with a lock. */
      locked?: true;
      /** The reason Git stored with the lock, for display. */
      lockReason?: string;
      /**
       * Paths the repository ignores (build output, local settings). A
       * discard removes them with the folder and asks for no acceptance.
       */
      ignoredFiles: number;
      /** What a discard loses for good. Absent when Station can't tell. */
      unsaved?: WorktreeUnsavedWork;
      /** Git still holds submodule data for this worktree. */
      containsSubmodules?: boolean;
      /** Host-authored explanation for a blocked discard. */
      blockedDetail?: string;
      /**
       * `false` when every commit is on the base branch, or the branch has
       * none of its own. `null` when it has commits and the base names no
       * branch Station can compare with.
       */
      commitsNotOnBase: boolean | null;
      baseBranch: string | null;
      /** A discard is refused (`session-running`) while this is true. */
      turnRunning: boolean;
      /** A discard is refused (`branch-checked-out-elsewhere`) while this is true. */
      branchCheckedOutElsewhere: boolean;
    };

/**
 * Why a settlement request was refused. A refusal records nothing and
 * removes nothing. (`settlement-pending` reports an earlier discard whose
 * removal may already have happened; that discard, not this request, did
 * it.)
 */
export type WorktreeOutputSettlementRefusal =
  /** The caller lost its authority over the Session while Station checked. */
  | 'authority-changed'
  /** A turn is running in the Session's worktree. */
  | 'session-running'
  /** Another checkout has the Session's branch checked out. */
  | 'branch-checked-out-elsewhere'
  /** The recorded path is used by a worktree on another branch or detached. */
  | 'worktree-other-branch'
  | 'worktree-detached'
  /** The worktree path is a symlink or not a directory. */
  | 'worktree-path-not-a-directory'
  /** The path now holds something other than this chat's worktree. */
  | 'worktree-replaced'
  /** A branch-only discard found the chat's own worktree at the path. */
  | 'folder-is-worktree'
  /** An absent path reappeared before Git removal. */
  | 'worktree-path-returned'
  /** A clear-record request found the folder, Git's record, branch, or a pending discard. */
  | 'discard-not-empty'
  /** The Session's repository is no longer at its recorded path. */
  | 'repository-missing'
  /** `kept` with base `HEAD` while the base checkout's HEAD is detached. */
  | 'base-detached'
  /** `kept` with a base that names the Session's own branch. */
  | 'base-is-session-branch'
  | 'already-settled'
  | 'request-key-mismatch'
  | 'settlement-pending'
  | 'not-a-worktree-session'
  | 'task-owned-worktree'
  | 'worktree-missing'
  | 'unsafe-repository-config'
  | 'uncommitted-changes'
  | 'worktree-status-unavailable'
  | 'worktree-has-submodules'
  | 'branch-moved'
  | WorktreeBranchOperation
  | 'branch-unreadable'
  /**
   * Git did not remove the worktree, and the answer's sentence says which
   * way: it is locked, Git refused, Git could not finish, or Git was
   * interrupted by a signal. The discard stays pending.
   */
  | 'removal-failed'
  /**
   * A discard was asked for a folder that is on disk but has no Git record.
   * An interrupted removal can leave this behind.
   * Station deletes no folder Git will not vouch for. A person deletes it,
   * and a later discard then finishes.
   */
  | 'folder-left-behind'
  | 'no-new-commits'
  | 'base-unresolvable'
  | 'base-does-not-contain-head'
  | 'pull-request-unavailable'
  | 'pull-request-not-open-or-merged'
  | 'pull-request-mismatch';

export interface ObservedSessionWorkspace {
  branch?: string;
  diffStat?: {
    insertions: number;
    deletions: number;
    files: number;
    baseRef: string;
    observedAt: string;
  };
}
