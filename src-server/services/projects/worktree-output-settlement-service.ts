import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  type OwnerIdentity,
  type OwnerLiveness,
  ownerLivenessFromProbe,
} from '@kontourai/monument';
import type { IPullRequestProvider } from '@kontourai/station-contracts/pull-request-provider';
import type {
  WorktreeBranchLeft,
  WorktreeDiscardInspection,
  WorktreeOutputSettlement,
  WorktreeOutputSettlementEvidence,
  WorktreeOutputSettlementRefusal,
  WorktreeOutputSettlementRequest,
  WorktreeSessionMetadata,
} from '@kontourai/station-contracts/workspace-isolation';
import {
  lookupProcessBirthFingerprintCachedAsync,
  probeExactProcessIdentity,
} from '@kontourai/station-shared/process-identity';
import { withinDeadline } from '../../utils/bounded-async.js';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import { createLogger } from '../../utils/logger.js';
import type {
  StoredWorktreeOutputSettlement,
  WorktreeOutputSettlementStore,
} from '../orchestration/worktree-output-settlement-store.js';
import { readPullRequestByIdentity } from '../pull-requests/pull-request-identity-read.js';
import {
  cleanupPolicyForTerminalState,
  type SessionWorktreeDiscard,
  type SessionWorktreeInspection,
  sessionExitWorktreeMetadata,
  type WorktreeProvisioningService,
  type WorktreeTerminalState,
} from './worktree-provisioning-service.js';

export type WorktreeOutputSettlementResult =
  /** This request's own record. */
  | { kind: 'recorded'; settlement: WorktreeOutputSettlement }
  /**
   * A record made earlier: a replay of the same request, or an earlier
   * discard this request found half done and completed as it was recorded.
   */
  | { kind: 'existing'; settlement: WorktreeOutputSettlement }
  | {
      kind: 'refused';
      reason: WorktreeOutputSettlementRefusal;
      detail?: string;
      /** The record that stands in the way, when one does. */
      settlement?: WorktreeOutputSettlement;
    };

type SettlementWorktrees = Pick<
  WorktreeProvisioningService,
  | 'observeSessionWorktree'
  | 'isSessionWorktreeIntact'
  | 'inspectSessionWorktree'
  | 'readUnsavedWork'
  | 'readBranchChanges'
  | 'baseContainment'
  | 'discardSessionWorktree'
  | 'readSessionBranchHead'
  | 'sessionWorktreeRemovalProblem'
  | 'finalize'
>;

interface SettleInput {
  sessionId: string;
  metadata: WorktreeSessionMetadata;
  /** Derived by the caller from the request's authenticated principal. */
  actor: { kind: 'person'; id: string };
  request: WorktreeOutputSettlementRequest;
  /**
   * The caller's authority over the Session, asked again after Station's
   * Git and forge reads and immediately before anything is recorded or
   * removed.
   */
  stillAuthorized: () => boolean;
}

type InspectInput = Pick<SettleInput, 'sessionId' | 'metadata'>;
type RefusedInspection = {
  kind: 'refused';
  result: WorktreeOutputSettlementResult;
};
type PresentInspection = Extract<
  SessionWorktreeInspection,
  { kind: 'present' }
>;
type MissingFolderInspection = Extract<
  SessionWorktreeInspection,
  { kind: 'folder-missing' }
>;
type ReplacedFolderInspection = Extract<
  SessionWorktreeInspection,
  { kind: 'folder-not-worktree' }
>;
type DiscardInspection =
  | PresentInspection
  | MissingFolderInspection
  | ReplacedFolderInspection;

const logger = createLogger({ name: 'worktree-output-settlement' });

/** The request key every cleanup-policy record carries; one per Session. */
const CLEANUP_REQUEST_KEY = 'cleanup-policy';

/**
 * How long a `released` request waits for the forge. Operations on one
 * Session are serialized, so Session-exit cleanup can wait behind this read.
 */
const DEFAULT_FORGE_DEADLINE_MS = 30_000;

const refused = (
  reason: WorktreeOutputSettlementRefusal,
  detail?: string,
  settlement?: WorktreeOutputSettlement,
): WorktreeOutputSettlementResult => ({
  kind: 'refused',
  reason,
  ...(detail === undefined ? {} : { detail }),
  ...(settlement ? { settlement } : {}),
});

const lower = (value: string) => value.toLowerCase();

const AUTHORITY_CHANGED = refused(
  'authority-changed',
  'Your access to this Session changed; nothing was recorded or removed.',
);

const INSPECTION_REFUSAL: Record<
  Extract<SessionWorktreeInspection, { kind: 'refused' }>['reason'],
  WorktreeOutputSettlementRefusal
> = {
  'unsafe-config': 'unsafe-repository-config',
  'branch-unreadable': 'branch-unreadable',
  'not-a-directory': 'worktree-path-not-a-directory',
  replaced: 'worktree-replaced',
  foreign: 'worktree-replaced',
  'private-git-storage': 'unsafe-repository-config',
  'repository-missing': 'repository-missing',
};

const DISCARD_REFUSAL: Record<
  Extract<SessionWorktreeDiscard, { kind: 'refused' }>['reason'],
  WorktreeOutputSettlementRefusal
> = {
  ...INSPECTION_REFUSAL,
  'uncommitted-changes': 'uncommitted-changes',
  submodules: 'worktree-has-submodules',
  'branch-moved': 'branch-moved',
  'branch-checked-out-elsewhere': 'branch-checked-out-elsewhere',
  'rebase-in-progress': 'rebase-in-progress',
  'bisect-in-progress': 'bisect-in-progress',
  'status-unavailable': 'worktree-status-unavailable',
  'folder-left': 'folder-left-behind',
  'folder-is-worktree': 'folder-is-worktree',
  'worktree-path-returned': 'worktree-path-returned',
  'worktree-other-branch': 'worktree-other-branch',
  'worktree-detached': 'worktree-detached',
};

/**
 * What a replay must repeat exactly: the outcome and every input that
 * decides it. The request key itself is compared separately.
 */
function requestDigest(request: WorktreeOutputSettlementRequest): string {
  const canonical =
    request.outcome === 'discarded'
      ? [
          request.outcome,
          request.acceptUncommittedLoss === true,
          // Only when sent, so a request without it keeps the digest it had.
          ...(request.expectedHead ? [request.expectedHead] : []),
          ...(request.leaveFolder ? ['leaveFolder'] : []),
          ...(request.expectedAbsent ? ['expectedAbsent'] : []),
        ]
      : request.outcome === 'kept'
        ? [request.outcome]
        : [
            request.outcome,
            request.pullRequest.provider,
            lower(request.pullRequest.host),
            lower(request.pullRequest.repository.owner),
            lower(request.pullRequest.repository.name),
            request.pullRequest.ref,
          ];
  return `sha256:${createHash('sha256').update(JSON.stringify(canonical)).digest('hex')}`;
}

/**
 * The worktree a Session started in, from its own `session.started` record:
 * Session-owned, Task-owned (#4507, shared by the Task's Sessions and
 * settled with the Task, not here), or none.
 */
export function sessionWorktreeForSettlement(
  events: unknown[],
  sessionId: string,
):
  | { kind: 'session'; metadata: WorktreeSessionMetadata }
  | { kind: 'task-owned' }
  | { kind: 'none' } {
  for (const event of events) {
    const started = event as {
      method?: unknown;
      sessionId?: unknown;
      metadata?: { worktree?: { owner?: unknown } };
    } | null;
    if (
      started?.method === 'session.started' &&
      started.sessionId === sessionId &&
      started.metadata?.worktree?.owner !== undefined
    )
      return { kind: 'task-owned' };
  }
  const metadata = sessionExitWorktreeMetadata(events, sessionId, true);
  return metadata ? { kind: 'session', metadata } : { kind: 'none' };
}

/** How long Git may take to say whether a folder has changes. */
const CHANGES_WITHIN_MS = 5_000;

/**
 * The copies of a repository that these Sessions got for themselves and that
 * are still there, for the question before their chat is deleted. A Task's
 * copy is the Task's.
 */
export async function separateCopiesOf(
  sessionIds: readonly string[],
  deps: {
    startEvents(sessionId: string): Promise<unknown[]>;
    settlements?: Pick<WorktreeOutputSettlementService, 'inspectForDiscard'>;
  },
): Promise<{ path: string; uncommittedChanges?: boolean }[]> {
  const found = await Promise.all(
    sessionIds.map(async (sessionId) => {
      const worktree = sessionWorktreeForSettlement(
        await deps.startEvents(sessionId),
        sessionId,
      );
      if (worktree.kind !== 'session' || !existsSync(worktree.metadata.path))
        return [];
      const { metadata } = worktree;
      const inspection =
        deps.settlements &&
        (await withinDeadline(
          deps.settlements.inspectForDiscard({ sessionId, metadata }),
          CHANGES_WITHIN_MS,
          () => undefined,
        ).catch(() => undefined));
      return {
        path: metadata.path,
        ...(inspection?.state === 'present'
          ? { uncommittedChanges: inspection.uncommittedChanges }
          : {}),
      };
    }),
  );
  return [...new Map(found.flat().map((copy) => [copy.path, copy])).values()];
}

/**
 * This process's birth fingerprint, read once without blocking the event
 * loop: it never changes while the process lives. A failed read is retried
 * on the next use rather than kept.
 */
let ownBirth: Promise<string | null> | undefined;
async function ownProcessBirth(): Promise<string | null> {
  ownBirth ??= lookupProcessBirthFingerprintCachedAsync(process.pid).catch(
    () => null,
  );
  const birth = await ownBirth;
  if (!birth) ownBirth = undefined;
  return birth;
}

/**
 * #4771: records what became of a worktree Session's output, at most once.
 *
 * Settlement is a recorded fact. The only Git effect is a discard removing
 * the worktree and branch Station created; `kept` and `released` are
 * derived from what Git and the forge say now, never from the caller's
 * word. A discard writes its intent (`pending`) before the Git effect, so a
 * crash between the two converges on retry. Operations on one Session run
 * one at a time in this process. Across processes, a pending intent names
 * the process that wrote it, and another process abandons or completes it
 * only once that process is provably gone; a retry with the intent's own
 * request key always completes it.
 */
/**
 * The branches as the record can hold them. It has a limit, and must never
 * fail once the folder is gone, so it says how many it leaves out.
 */
function fittingBranches(
  all: readonly WorktreeBranchLeft[],
): Pick<WorktreeOutputSettlementEvidence, 'branchesLeft' | 'moreBranchesLeft'> {
  let fitting = all.length;
  while (JSON.stringify(all.slice(0, fitting)).length > 6000) fitting -= 1;
  return {
    ...(all.length > 0 ? { branchesLeft: all.slice(0, fitting) } : {}),
    ...(fitting < all.length ? { moreBranchesLeft: all.length - fitting } : {}),
  };
}

export class WorktreeOutputSettlementService {
  private readonly queue = createKeyedSerialQueue();
  private readonly now: () => Date;
  private readonly ownerId = randomUUID();
  private owner?: OwnerIdentity;
  private readonly liveness: OwnerLiveness;

  constructor(
    private readonly deps: {
      store: WorktreeOutputSettlementStore;
      worktrees: SettlementWorktrees;
      pullRequestProviders: () => IPullRequestProvider[];
      /** Whether a Session has a running turn in this directory. */
      isWorkspaceBusy?: (path: string) => boolean;
      now?: () => Date;
      forgeDeadlineMs?: number;
      /** Process liveness; the exact pid-and-birth probe by default. */
      liveness?: OwnerLiveness;
    },
  ) {
    this.now = deps.now ?? (() => new Date());
    // This instance's own earlier intent is never in flight when a new
    // request runs: the per-Session queue finished it first.
    this.liveness =
      deps.liveness ??
      ownerLivenessFromProbe(probeExactProcessIdentity, {
        isReleased: (id) => id === this.ownerId,
      });
  }

  read(sessionId: string): WorktreeOutputSettlement | undefined {
    return this.deps.store.read(sessionId)?.record;
  }

  settle(input: SettleInput): Promise<WorktreeOutputSettlementResult> {
    return this.queue.run(input.sessionId, () => this.settleNow(input));
  }

  /**
   * #5990: what a discard would lose, for the person about to confirm one.
   * The same reads a discard is judged on; nothing is recorded or removed.
   */
  inspectForDiscard(input: InspectInput): Promise<WorktreeDiscardInspection> {
    // In the Session's queue, so it never reads a folder a discard is removing.
    return this.queue.run(input.sessionId, async () => {
      const inspection = await this.inspect(input, true);
      const pending = this.deps.store.read(input.sessionId)?.record;
      const turnRunning =
        this.deps.isWorkspaceBusy?.(input.metadata.path) === true;
      if (inspection.kind === 'folder-missing') {
        const head =
          inspection.head ??
          (pending?.state === 'pending' ? pending.headCommit : undefined);
        return {
          state: 'missing',
          folderMissing: true,
          ...(inspection.locked
            ? { locked: true, lockReason: inspection.lockReason }
            : {}),
          ...(!inspection.pathListed &&
          !head &&
          !inspection.checkedOutElsewhere &&
          pending?.state !== 'pending'
            ? { nothingLeftToDiscard: true, canClearRecord: true }
            : {}),
          ...(head ? { head } : {}),
          turnRunning,
          branchCheckedOutElsewhere: inspection.checkedOutElsewhere,
          branchOperation: inspection.branchOperation,
          containsSubmodules: inspection.containsSubmodules,
        };
      }
      if (inspection.kind === 'refused') {
        const refusal = inspection.result;
        if (refusal.kind !== 'refused') return { state: 'missing' };
        return refusal.reason === 'worktree-missing'
          ? {
              state: 'missing',
              blockedDetail:
                "This worktree's branch is gone. Review the folder in Git before discarding it.",
            }
          : {
              state: 'unreadable',
              detail:
                refusal.detail ?? 'Station could not inspect this worktree.',
            };
      }
      // A branch with no commit of its own has none to lose, whatever its
      // base names.
      const { head } = inspection;
      const ownCommits =
        head !== undefined && input.metadata.baseCommit !== head;
      const containment = ownCommits
        ? await this.deps.worktrees.baseContainment(input.metadata, head)
        : undefined;
      const compared =
        containment?.kind === 'contained' ||
        containment?.kind === 'not-contained'
          ? containment
          : undefined;
      const branch = {
        commitsNotOnBase: ownCommits
          ? compared
            ? compared.kind === 'not-contained'
            : null
          : false,
        baseBranch: compared?.baseBranch ?? null,
        turnRunning,
        branchCheckedOutElsewhere: inspection.checkedOutElsewhere,
        branchOperation: inspection.branchOperation,
      };
      const unsaved =
        inspection.kind === 'present'
          ? await this.deps.worktrees
              .readUnsavedWork(input.metadata)
              .catch(() => undefined)
          : undefined;
      return inspection.kind === 'folder-not-worktree'
        ? {
            state: 'folder-not-worktree',
            ...branch,
            head: inspection.head ?? null,
            leftByDiscard:
              inspection.possibleLeftover && pending?.state === 'pending',
            pathKind: inspection.pathKind,
            pathListed: inspection.pathListed,
            ...(inspection.refusal === 'worktree-other-branch'
              ? { checkout: 'other-branch' as const }
              : inspection.refusal === 'worktree-detached'
                ? { checkout: 'detached' as const }
                : {}),
          }
        : {
            state: 'present',
            ...branch,
            head: inspection.head,
            uncommittedChanges: inspection.dirty,
            ignoredFiles: inspection.ignoredEntries,
            ...(unsaved ? { unsaved } : {}),
            ...(inspection.locked
              ? { locked: true, lockReason: inspection.lockReason }
              : {}),
            containsSubmodules: inspection.containsSubmodules,
          };
    });
  }

  /**
   * The Session-exit cleanup policy, recorded: when it removes the worktree
   * and no decision exists, the record says exactly that, and whether the
   * worktree and branch are actually gone afterwards. A crash between the
   * removal and this record leaves no record (not a decision).
   */
  finalizeSessionExit(input: {
    sessionId: string;
    metadata: WorktreeSessionMetadata;
    terminalState: WorktreeTerminalState;
  }): Promise<'removed' | 'preserved'> {
    return this.queue.run(input.sessionId, async () => {
      // Only a policy that removes the worktree needs a path git may
      // remove; one that preserves it leaves it untouched either way.
      if (
        cleanupPolicyForTerminalState(input.metadata, input.terminalState) ===
        'cleanup'
      ) {
        const problem = await this.deps.worktrees.sessionWorktreeRemovalProblem(
          input.metadata,
        );
        if (problem) throw new Error(problem);
      }
      const decided = this.deps.store.read(input.sessionId) !== undefined;
      const head = decided
        ? undefined
        : await this.deps.worktrees
            .readSessionBranchHead(input.metadata)
            .catch(() => undefined);
      let branchesLeft: WorktreeBranchLeft[] = [];
      const result = await this.deps.worktrees.finalize({
        ...input,
        onBranchesLeft: (branches) => {
          branchesLeft = branches;
        },
        onPreserved: (reason, unsaved) => {
          try {
            this.deps.store.recordCleanupPreservation(
              input.sessionId,
              { reason, ...(unsaved ? { unsaved } : {}) },
              input.terminalState,
            );
          } catch {
            logger.warn(
              'Could not record why Session cleanup preserved the worktree.',
            );
          }
        },
      });
      if (result === 'removed' && !decided)
        await this.recordCleanup(input, head, branchesLeft);
      return result;
    });
  }

  /** The changes on a branch that a removed worktree left, and on no other. */
  async readBranchChanges(input: {
    sessionId: string;
    metadata: WorktreeSessionMetadata;
    branch: string;
  }) {
    const record = this.read(input.sessionId);
    return record?.evidence.branchesLeft?.some(
      ({ branch }) => branch === input.branch,
    )
      ? await this.deps.worktrees.readBranchChanges(
          input.metadata,
          input.branch,
          record.headCommit,
        )
      : undefined;
  }

  readCleanupPreservation(sessionId: string) {
    return this.deps.store.readCleanupPreservation(sessionId);
  }

  private async recordCleanup(
    input: {
      sessionId: string;
      metadata: WorktreeSessionMetadata;
      terminalState: WorktreeTerminalState;
    },
    head: string | undefined,
    branchesLeft: WorktreeBranchLeft[],
  ): Promise<void> {
    // Cleanup can keep a changed or checked-out branch.
    const afterCleanup = await this.deps.worktrees
      .observeSessionWorktree(input.metadata)
      .catch(() => ({ worktree: 'unknown', branch: 'unknown' }) as const);
    const at = this.now().toISOString();
    this.deps.store.insert({
      requestDigest: CLEANUP_REQUEST_KEY,
      record: {
        ...this.identity(input.sessionId, input.metadata),
        state: 'settled',
        outcome: 'cleaned-up-without-decision',
        actor: { kind: 'station', id: 'worktree-cleanup-policy' },
        requestKey: CLEANUP_REQUEST_KEY,
        ...(head ? { headCommit: head } : {}),
        evidence: {
          terminalState: input.terminalState,
          afterCleanup,
          ...fittingBranches(branchesLeft),
        },
        requestedAt: at,
        settledAt: at,
      },
    });
  }

  private async settleNow(
    input: SettleInput,
  ): Promise<WorktreeOutputSettlementResult> {
    const digest = requestDigest(input.request);
    const existing = this.deps.store.read(input.sessionId);
    if (existing?.record.state === 'settled')
      return answerSettled(existing, input.request, digest);
    if (this.deps.isWorkspaceBusy?.(input.metadata.path))
      return refused(
        'session-running',
        input.request.outcome === 'discarded'
          ? undefined
          : "A turn is running in the Session's worktree; settle it once the Session is idle.",
      );
    if (input.request.outcome === 'discarded' && input.request.expectedAbsent)
      return existing
        ? refused('discard-not-empty')
        : this.clearRecord(input, digest);
    if (existing) {
      const pending = await this.resolvePending(input, existing, digest);
      if (pending) return pending;
    }
    switch (input.request.outcome) {
      case 'discarded':
        return this.discard(input, input.request, digest);
      case 'kept':
        return this.keep(input, digest);
      case 'released':
        return this.release(input, input.request, digest);
    }
  }

  /**
   * A pending discard. Its own request key completes it. Another request
   * waits while the process that wrote it may still be running it; once that
   * process is gone, an intent whose worktree is intact had no effect and
   * gives way (`undefined`: proceed), and one whose removal started is
   * completed as it was recorded.
   */
  private async resolvePending(
    input: SettleInput,
    existing: StoredWorktreeOutputSettlement,
    digest: string,
  ): Promise<WorktreeOutputSettlementResult | undefined> {
    const { record } = existing;
    const sameKey = record.requestKey === input.request.requestKey;
    if (sameKey && existing.requestDigest !== digest)
      return refused(
        'request-key-mismatch',
        'This request key was used for a different settlement request.',
        record,
      );
    if (!sameKey && !this.ownerGone(existing))
      return refused(
        'settlement-pending',
        'Another settlement of this worktree may still be in progress.',
        record,
      );
    if (
      !sameKey &&
      (await this.deps.worktrees.isSessionWorktreeIntact(
        input.metadata,
        input.sessionId,
      ))
    ) {
      if (input.request.outcome === 'discarded' && input.request.leaveFolder)
        return refused('folder-is-worktree');
      this.deps.store.abandonPending(input.sessionId, record.requestKey);
      return undefined;
    }
    if (input.request.outcome !== 'discarded')
      return refused(
        'settlement-pending',
        'A discard of this worktree started and has not been recorded yet; only completing it can settle this Session.',
        record,
      );
    const chooseLeaveFolder =
      !sameKey && input.request.leaveFolder && !record.evidence.leftFolder;
    if (!sameKey && (input.request.expectedHead || input.request.leaveFolder)) {
      const head = await this.deps.worktrees.readSessionBranchHead(
        input.metadata,
      );
      if (head && head !== input.request.expectedHead)
        return refused('branch-moved');
      if (chooseLeaveFolder && head && head !== record.headCommit)
        return refused('branch-moved');
    }
    const owner = chooseLeaveFolder ? await this.processOwner() : undefined;
    if (!input.stillAuthorized()) return AUTHORITY_CHANGED;
    if (owner) {
      const updated = this.deps.store.choosePendingLeaveFolder(
        existing,
        input.actor,
        owner,
      );
      if (!updated) return refused('settlement-pending');
      existing = updated;
    }
    return this.completeDiscard(
      input.metadata,
      existing,
      sameKey ? 'recorded' : 'existing',
    );
  }

  /** Provably gone: this instance's own finished attempt, or a dead process. */
  private ownerGone(stored: StoredWorktreeOutputSettlement): boolean {
    return stored.owner !== undefined && this.liveness(stored.owner) === 'dead';
  }

  private async processOwner(): Promise<OwnerIdentity> {
    if (this.owner) return this.owner;
    const birth = await ownProcessBirth();
    const owner: OwnerIdentity = birth
      ? { id: this.ownerId, pid: process.pid, identityKind: 'exact', birth }
      : { id: this.ownerId, pid: process.pid, identityKind: 'unverified' };
    if (birth) this.owner = owner;
    return owner;
  }

  private async discard(
    input: SettleInput,
    request: Extract<WorktreeOutputSettlementRequest, { outcome: 'discarded' }>,
    digest: string,
  ): Promise<WorktreeOutputSettlementResult> {
    const inspection = await this.inspect(input, true);
    if (inspection.kind === 'refused') return inspection.result;
    if (inspection.kind === 'present' && request.leaveFolder)
      return refused('folder-is-worktree');
    if (inspection.branchOperation) return refused(inspection.branchOperation);
    if (inspection.kind === 'folder-not-worktree' && !request.leaveFolder) {
      const pending = this.deps.store.read(input.sessionId)?.record;
      return refused(
        inspection.possibleLeftover && pending?.state === 'pending'
          ? 'folder-left-behind'
          : DISCARD_REFUSAL[inspection.refusal],
      );
    }
    if (
      inspection.kind !== 'folder-not-worktree' &&
      inspection.containsSubmodules
    )
      return refused('worktree-has-submodules');
    const head = inspection.head;
    if (!head && inspection.kind !== 'folder-not-worktree')
      return refused(
        'worktree-missing',
        'The worktree and its branch are already gone.',
      );
    if (inspection.checkedOutElsewhere)
      return refused('branch-checked-out-elsewhere');
    if (
      (request.leaveFolder || request.expectedHead !== undefined) &&
      head !== undefined &&
      request.expectedHead !== head
    )
      return refused('branch-moved');
    const accept =
      inspection.kind === 'present' && request.acceptUncommittedLoss === true;
    if (inspection.kind === 'present' && inspection.dirty && !accept)
      return refused('uncommitted-changes');
    const owner = await this.processOwner();
    if (!input.stillAuthorized()) return AUTHORITY_CHANGED;
    const pending = this.deps.store.insert({
      requestDigest: digest,
      owner,
      record: {
        ...this.identity(input.sessionId, input.metadata),
        state: 'pending',
        outcome: 'discarded',
        actor: input.actor,
        requestKey: request.requestKey,
        ...(head ? { headCommit: head } : {}),
        evidence: {
          ...(inspection.kind === 'present'
            ? { hadUncommittedChanges: inspection.dirty }
            : inspection.kind === 'folder-missing'
              ? { folderAlreadyMissing: true }
              : {}),
          ...(request.leaveFolder
            ? { leftFolder: true, leftFolderBy: input.actor }
            : {}),
          acceptedUncommittedLoss: accept,
        },
        requestedAt: this.now().toISOString(),
      },
    });
    if (pending.kind === 'exists')
      return answerExisting(pending.stored, request, digest);
    return this.completeDiscard(
      input.metadata,
      pending.stored,
      'recorded',
      request.leaveFolder === true,
    );
  }

  private async clearRecord(
    input: SettleInput,
    digest: string,
  ): Promise<WorktreeOutputSettlementResult> {
    const inspection = await this.inspect(input, true);
    if (inspection.kind === 'refused') return inspection.result;
    if (
      inspection.kind !== 'folder-missing' ||
      inspection.pathListed ||
      inspection.head !== undefined ||
      inspection.checkedOutElsewhere
    )
      return refused('discard-not-empty');
    return this.recordSettled(input, digest, undefined, {
      folderAlreadyMissing: true,
      removedWorktree: false,
      removedBranch: false,
    });
  }

  private async completeDiscard(
    metadata: WorktreeSessionMetadata,
    stored: StoredWorktreeOutputSettlement,
    kind: 'recorded' | 'existing',
    freshLeaveFolder = false,
  ): Promise<WorktreeOutputSettlementResult> {
    const { record } = stored;
    const leaveFolder = record.evidence.leftFolder === true;
    if (!record.headCommit && !leaveFolder)
      throw new Error('A pending discard has no recorded head commit.');
    const result = await this.deps.worktrees.discardSessionWorktree({
      metadata,
      sessionId: record.sessionId,
      expectedHead: record.headCommit,
      acceptUncommittedLoss:
        !leaveFolder && record.evidence.acceptedUncommittedLoss === true,
      leaveFolder,
      folderAlreadyMissing: record.evidence.folderAlreadyMissing,
    });
    if (result.kind === 'refused') {
      // A fresh branch-only refusal has no earlier removal to finish.
      if (
        this.ownerGone(stored) &&
        (freshLeaveFolder ||
          (await this.deps.worktrees.isSessionWorktreeIntact(
            metadata,
            record.sessionId,
          )))
      )
        this.deps.store.abandonPending(record.sessionId, record.requestKey);
      return refused(DISCARD_REFUSAL[result.reason], result.detail);
    }
    const evidence = { ...record.evidence };
    if (result.leftFolder === false) delete evidence.leftFolderBy;
    if (result.leftFolder) {
      delete evidence.hadUncommittedChanges;
      delete evidence.ignoredEntries;
    }
    const settled = this.deps.store.settlePending({
      sessionId: record.sessionId,
      requestKey: record.requestKey,
      evidence: {
        ...evidence,
        ...(result.hadUncommittedChanges !== undefined
          ? {
              hadUncommittedChanges:
                record.evidence.hadUncommittedChanges === true ||
                result.hadUncommittedChanges,
            }
          : {}),
        ...(result.ignoredEntries !== undefined
          ? { ignoredEntries: result.ignoredEntries }
          : {}),
        removedWorktree: result.removedWorktree,
        removedBranch: result.removedBranch,
        ...(result.branchKept ? { branchKept: result.branchKept } : {}),
        ...(result.leftFolder !== undefined
          ? { leftFolder: result.leftFolder }
          : {}),
        ...(result.registrationLeft !== undefined
          ? { registrationLeft: result.registrationLeft }
          : {}),
      },
      settledAt: this.now().toISOString(),
    });
    return { kind, settlement: settled.record };
  }

  private async keep(
    input: SettleInput,
    digest: string,
  ): Promise<WorktreeOutputSettlementResult> {
    const inspection = await this.inspect(input);
    if (inspection.kind === 'refused') return inspection.result;
    if (inspection.dirty)
      return refused(
        'uncommitted-changes',
        'The worktree has uncommitted or untracked changes, which the base cannot contain.',
      );
    if (input.metadata.baseCommit === inspection.head)
      return refused(
        'no-new-commits',
        'The worktree branch has no commit beyond the one it started from.',
      );
    const containment = await this.deps.worktrees.baseContainment(
      input.metadata,
      inspection.head,
    );
    if (containment.kind === 'detached')
      return refused(
        'base-detached',
        "The base is HEAD and the repository's checkout is detached, so it names no branch to keep onto.",
      );
    if (containment.kind === 'unresolvable')
      return refused(
        'base-unresolvable',
        `${input.metadata.baseRef} does not name a local or remote-tracking branch in the repository.`,
      );
    if (containment.baseBranch === input.metadata.branch)
      return refused(
        'base-is-session-branch',
        `${input.metadata.baseRef} names the Session's own branch ${input.metadata.branch}, which trivially contains its head.`,
      );
    if (containment.kind === 'not-contained')
      return refused(
        'base-does-not-contain-head',
        `${containment.baseBranch} (${containment.baseTip}) does not contain ${inspection.head}. A squash or rebase merge does not contain the branch head; record such a merge as released with its pull request.`,
      );
    return this.recordSettled(input, digest, inspection.head, {
      containingCommit: containment.baseTip,
      baseBranch: containment.baseBranch,
    });
  }

  private async release(
    input: SettleInput,
    request: Extract<WorktreeOutputSettlementRequest, { outcome: 'released' }>,
    digest: string,
  ): Promise<WorktreeOutputSettlementResult> {
    const inspection = await this.inspect(input);
    if (inspection.kind === 'refused') return inspection.result;
    if (inspection.dirty)
      return refused(
        'uncommitted-changes',
        'The worktree has uncommitted or untracked changes, which no pull request contains.',
      );
    const read = await withinDeadline(
      readPullRequestByIdentity(
        this.deps.pullRequestProviders,
        request.pullRequest,
      ),
      this.deps.forgeDeadlineMs ?? DEFAULT_FORGE_DEADLINE_MS,
      () => undefined,
    );
    if (read?.kind !== 'current')
      return refused(
        'pull-request-unavailable',
        read
          ? 'Station could not read that pull request from its forge.'
          : 'The forge did not answer in time.',
      );
    const pr = read.pullRequest;
    // The forge's own word, and exactly OPEN or MERGED (as Task close-out).
    if (pr.state !== 'OPEN' && pr.state !== 'MERGED')
      return refused(
        'pull-request-not-open-or-merged',
        `The pull request is ${pr.state}.`,
      );
    if (
      !sameIdentity(request.pullRequest, pr) ||
      pr.sourceBranch !== input.metadata.branch ||
      pr.headSha !== inspection.head
    )
      return refused(
        'pull-request-mismatch',
        `The pull request's head is not ${input.metadata.branch} at ${inspection.head}.`,
      );
    return this.recordSettled(input, digest, inspection.head, {
      pullRequest: {
        provider: pr.provider,
        host: pr.host,
        repository: pr.repository,
        ref: pr.ref,
        url: pr.url,
        state: pr.state,
        sourceBranch: pr.sourceBranch,
        targetBranch: pr.targetBranch,
        headSha: inspection.head,
      },
    });
  }

  private inspect(
    input: InspectInput,
  ): Promise<PresentInspection | RefusedInspection>;
  private inspect(
    input: InspectInput,
    allowMissingFolder: true,
  ): Promise<DiscardInspection | RefusedInspection>;
  private async inspect(
    input: InspectInput,
    allowMissingFolder = false,
  ): Promise<DiscardInspection | RefusedInspection> {
    const inspection = await this.deps.worktrees.inspectSessionWorktree(
      input.metadata,
      input.sessionId,
      allowMissingFolder,
    );
    if (inspection.kind === 'unregistered-folder')
      return { kind: 'refused', result: refused('folder-left-behind') };
    if (inspection.kind === 'different-checkout')
      return { kind: 'refused', result: refused(inspection.reason) };
    if (inspection.kind === 'missing')
      return {
        kind: 'refused',
        result: refused(
          'worktree-missing',
          "The Session's worktree or its branch is no longer in place.",
        ),
      };
    if (inspection.kind === 'refused')
      return {
        kind: 'refused',
        result: refused(
          INSPECTION_REFUSAL[inspection.reason],
          inspection.detail,
        ),
      };
    return inspection;
  }

  private recordSettled(
    input: SettleInput,
    digest: string,
    head: string | undefined,
    evidence: WorktreeOutputSettlementEvidence,
  ): WorktreeOutputSettlementResult {
    if (!input.stillAuthorized()) return AUTHORITY_CHANGED;
    const at = this.now().toISOString();
    const inserted = this.deps.store.insert({
      requestDigest: digest,
      record: {
        ...this.identity(input.sessionId, input.metadata),
        state: 'settled',
        outcome: input.request.outcome,
        actor: input.actor,
        requestKey: input.request.requestKey,
        ...(head ? { headCommit: head } : {}),
        evidence,
        requestedAt: at,
        settledAt: at,
      },
    });
    return inserted.kind === 'inserted'
      ? { kind: 'recorded', settlement: inserted.stored.record }
      : answerExisting(inserted.stored, input.request, digest);
  }

  private identity(sessionId: string, metadata: WorktreeSessionMetadata) {
    return {
      sessionId,
      repoPath: metadata.repoPath,
      worktreePath: metadata.path,
      branch: metadata.branch,
      baseRef: metadata.baseRef,
      ...(metadata.baseCommit ? { baseCommit: metadata.baseCommit } : {}),
    };
  }
}

function answerSettled(
  existing: StoredWorktreeOutputSettlement,
  request: WorktreeOutputSettlementRequest,
  digest: string,
): WorktreeOutputSettlementResult {
  const { record } = existing;
  if (record.requestKey !== request.requestKey) {
    if (
      request.outcome === 'discarded' &&
      record.outcome === 'discarded' &&
      (request.expectedHead === undefined ||
        request.expectedHead === record.headCommit)
    )
      return { kind: 'existing', settlement: record };
    return refused(
      'already-settled',
      `This Session's worktree output is already recorded as ${record.outcome}.`,
      record,
    );
  }
  return existing.requestDigest === digest
    ? { kind: 'existing', settlement: existing.record }
    : refused(
        'request-key-mismatch',
        'This request key was used for a different settlement request.',
        existing.record,
      );
}

/** A row another writer inserted first. */
function answerExisting(
  existing: StoredWorktreeOutputSettlement,
  request: WorktreeOutputSettlementRequest,
  digest: string,
): WorktreeOutputSettlementResult {
  return existing.record.state === 'settled'
    ? answerSettled(existing, request, digest)
    : refused(
        'settlement-pending',
        'Another settlement of this worktree is in progress.',
        existing.record,
      );
}

function sameIdentity(
  named: Extract<
    WorktreeOutputSettlementRequest,
    { outcome: 'released' }
  >['pullRequest'],
  observed: {
    provider: string;
    host: string;
    repository: { owner: string; name: string };
    ref: string;
  },
): boolean {
  return (
    named.provider === observed.provider &&
    lower(named.host) === lower(observed.host) &&
    lower(named.repository.owner) === lower(observed.repository.owner) &&
    lower(named.repository.name) === lower(observed.repository.name) &&
    named.ref === observed.ref
  );
}
