import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { execGit } from '../../utils/git-exec.js';
import { JsonFileStore } from '../infra/json-store.js';
import { judgeRepositoryConfigEntries } from '../projects/git-repository-config.js';
import type {
  CheckpointIndexStore,
  TurnCheckpointPhase,
} from './checkpoint-index-store.js';
import {
  type CheckpointRefStore,
  type CheckpointRepository,
  CheckpointRepositoryRefused,
  dropNestedRepositoryChanges,
  withCheckpointRepository,
  withQuarantinedObjects,
} from './checkpoint-ref-store.js';
import { CHECKPOINT_MUTATION_LOCK } from './checkpoint-retention.js';

const RESTORE_GIT_TIMEOUT_MS = 60_000;
const RESTORE_PREVIEW_TTL_MS = 5 * 60_000;
const RESTORE_PREVIEW_PATH_LIMIT = 200;
const RESTORE_PREVIEW_LIMIT = 128;
const RESTORE_PREVIEW_OWNER_LIMIT = 16;
const TURN_PATCH_MAX_BYTES = 512 * 1024;
export const RESTORE_LOCK_TIMEOUT_MS = 15 * 60_000;
type AcquireRestoreLock = typeof acquireFileMutationLockAsync;

type CheckpointRestoreEvent = {
  id: string;
  threadId: string;
  turnId: string;
  phase: TurnCheckpointPhase;
  checkpointId: string;
  commitSha: string;
  treeSha: string;
  repoRoot: string;
  restoredAt: string;
  previewId: string;
  previousTreeSha: string;
  recoveryRef: string;
  undoTurn?: true;
};

type CheckpointRestoreReceipt = CheckpointRestoreEvent & {
  restored: boolean;
};

type RestoreDocument = { version: 1; events: CheckpointRestoreEvent[] };

export type CheckpointRestorePreview = {
  previewId: string;
  threadId: string;
  turnId: string;
  phase: TurnCheckpointPhase;
  undoTurn?: true;
  checkpointId: string;
  repoRoot: string;
  targetTreeSha: string;
  targetCommitSha: string;
  currentTreeSha: string;
  paths: Array<{ path: string; status: string }>;
  pathsTruncated: boolean;
  expiresAt: string;
};

type StoredPreview = CheckpointRestorePreview & { ownerKey: string };

export class CheckpointRestoreService {
  private readonly audit: JsonFileStore<RestoreDocument>;
  private readonly lockPath: string;
  private readonly acquireLock: AcquireRestoreLock;
  private readonly previews = new Map<string, StoredPreview>();

  constructor(
    private readonly indexStore: Pick<CheckpointIndexStore, 'readTurn'>,
    private readonly refStore: Pick<CheckpointRefStore, 'readCheckpoint'>,
    dataDir: string,
    options: { acquireLock?: AcquireRestoreLock } = {},
  ) {
    this.audit = new JsonFileStore(
      join(dataDir, 'checkpoint-restores.json'),
      {
        version: 1,
        events: [],
      },
      { durableAtomicWrite: true, atomicWriteDurability: 'crash-safe' },
    );
    this.lockPath = join(dataDir, CHECKPOINT_MUTATION_LOCK);
    this.acquireLock = options.acquireLock ?? acquireFileMutationLockAsync;
  }

  async preview(input: {
    threadId: string;
    turnId: string;
    phase: TurnCheckpointPhase | 'undo';
    ownerKey: string;
  }): Promise<CheckpointRestorePreview> {
    this.prunePreviews(input.ownerKey);
    const phase = input.phase === 'undo' ? 'baseline' : input.phase;
    const undoTurn = input.phase === 'undo';
    const target = await this.resolveTarget({ ...input, phase });
    await assertRepositoryConfigRunnable(target.repoRoot);
    const currentTreeSha = await snapshotWorkingTree(target.repoRoot);
    if (undoTurn)
      await this.assertTurnCanBeUndone(input, target.repoRoot, currentTreeSha);
    const paths = await changedPaths(
      target.repoRoot,
      currentTreeSha,
      target.treeSha,
    );
    const preview: StoredPreview = {
      previewId: randomUUID(),
      ...input,
      phase,
      ...(undoTurn ? { undoTurn: true } : {}),
      checkpointId: target.checkpointId,
      repoRoot: target.repoRoot,
      targetTreeSha: target.treeSha,
      targetCommitSha: target.commitSha,
      currentTreeSha,
      paths: paths.slice(0, RESTORE_PREVIEW_PATH_LIMIT),
      pathsTruncated: paths.length > RESTORE_PREVIEW_PATH_LIMIT,
      expiresAt: new Date(Date.now() + RESTORE_PREVIEW_TTL_MS).toISOString(),
    };
    this.previews.set(preview.previewId, preview);
    const { ownerKey: _ownerKey, ...publicPreview } = preview;
    return publicPreview;
  }

  async readTurnDiff(input: {
    threadId: string;
    turnId: string;
  }): Promise<string> {
    return (await this.readTurnPatch(input)).patch;
  }

  async readTurnPatch(input: {
    threadId: string;
    turnId: string;
  }): Promise<{ patch: string; revision: string }> {
    const [baseline, settle] = await Promise.all([
      this.resolveTarget({ ...input, phase: 'baseline' }),
      this.resolveTarget({ ...input, phase: 'settle' }),
    ]);
    if (baseline.repoRoot !== settle.repoRoot)
      throw new CheckpointRestoreError('checkpoint_identity_mismatch');
    return inOwnRepository(baseline.repoRoot, async (repository) => {
      const { stdout } = await execGit(
        [
          ...repository.repoArgs,
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '--src-prefix=a/',
          '--dst-prefix=b/',
          '--find-renames',
          '--end-of-options',
          baseline.commitSha,
          settle.commitSha,
        ],
        {
          cwd: repository.top,
          encoding: 'utf-8',
          timeout: RESTORE_GIT_TIMEOUT_MS,
          maxBuffer: TURN_PATCH_MAX_BYTES,
        },
      );
      const revision = createHash('sha256')
        .update(
          JSON.stringify([baseline.checkpointId, settle.checkpointId, stdout]),
        )
        .digest('hex');
      return { patch: stdout, revision };
    });
  }

  async restore(input: {
    threadId: string;
    turnId: string;
    previewId: string;
    expectedCurrentTreeSha: string;
    ownerKey: string;
    confirmed: true;
    isAuthorized?: () => boolean;
  }): Promise<CheckpointRestoreReceipt> {
    // One restore can legitimately spend several bounded 60s Git calls
    // resolving, snapshotting, materializing, and verifying. The shared
    // lock must wait longer than that transaction or a duplicate request
    // fails at the old generic 10s default instead of serializing to the
    // same audited no-op receipt.
    const release = await this.acquireLock(this.lockPath, {
      timeoutMs: RESTORE_LOCK_TIMEOUT_MS,
    });
    try {
      return await this.restoreExclusive(input);
    } finally {
      await release();
    }
  }

  listEvents(threadId: string): CheckpointRestoreEvent[] {
    return this.audit
      .read()
      .events.filter((event) => event.threadId === threadId)
      .map((event) => structuredClone(event));
  }

  restoreBinding(previewId: string, ownerKey: string) {
    const preview = this.previews.get(previewId);
    if (
      !preview ||
      preview.ownerKey !== ownerKey ||
      Date.parse(preview.expiresAt) <= Date.now()
    )
      throw new CheckpointRestoreError('preview_invalid');
    return { repoRoot: preview.repoRoot, undoTurn: preview.undoTurn === true };
  }

  private async restoreExclusive(input: {
    threadId: string;
    turnId: string;
    previewId: string;
    expectedCurrentTreeSha: string;
    ownerKey: string;
    confirmed: true;
    isAuthorized?: () => boolean;
  }): Promise<CheckpointRestoreReceipt> {
    if (input.confirmed !== true)
      throw new CheckpointRestoreError('confirmation_required');
    if (input.isAuthorized?.() === false)
      throw new CheckpointRestoreError('authorization_changed');
    const preview = this.previews.get(input.previewId);
    this.previews.delete(input.previewId);
    if (
      !preview ||
      preview.ownerKey !== input.ownerKey ||
      preview.threadId !== input.threadId ||
      preview.turnId !== input.turnId ||
      Date.parse(preview.expiresAt) <= Date.now()
    )
      throw new CheckpointRestoreError('preview_invalid');
    if (input.expectedCurrentTreeSha !== preview.currentTreeSha)
      throw new CheckpointRestoreError('workspace_changed');
    const target = await this.resolveTarget(preview);
    if (
      target.checkpointId !== preview.checkpointId ||
      target.treeSha !== preview.targetTreeSha ||
      target.commitSha !== preview.targetCommitSha ||
      target.repoRoot !== preview.repoRoot
    )
      throw new CheckpointRestoreError('checkpoint_identity_mismatch');
    // Again here, not only at preview: the config can change in between.
    await assertRepositoryConfigRunnable(preview.repoRoot);
    const currentTree = await snapshotWorkingTree(preview.repoRoot);
    if (currentTree !== preview.currentTreeSha)
      throw new CheckpointRestoreError('workspace_changed');
    if (preview.undoTurn)
      await this.assertTurnCanBeUndone(preview, preview.repoRoot, currentTree);
    if (input.isAuthorized?.() === false)
      throw new CheckpointRestoreError('authorization_changed');
    const recoveryRef = `refs/station/restore-recovery/${input.previewId}`;
    await inOwnRepository(preview.repoRoot, async (repository) => {
      await assertStillOwn(repository);
      await execGit(
        [...repository.repoArgs, 'update-ref', recoveryRef, currentTree],
        {
          cwd: repository.top,
          timeout: RESTORE_GIT_TIMEOUT_MS,
          encoding: 'utf-8',
        },
      );
    });
    const previous = [...this.audit.read().events]
      .reverse()
      .find((event) => event.previewId === input.previewId);
    if (currentTree === preview.targetTreeSha && previous)
      return { ...previous, restored: false };
    if (currentTree !== preview.targetTreeSha)
      await materializeTree(preview.repoRoot, target.commitSha);

    const verifiedTree = await snapshotWorkingTree(preview.repoRoot);
    if (verifiedTree !== preview.targetTreeSha)
      throw new CheckpointRestoreError('restore_verification_failed');
    const event: CheckpointRestoreEvent = {
      id: randomUUID(),
      threadId: preview.threadId,
      turnId: preview.turnId,
      phase: preview.phase,
      checkpointId: preview.checkpointId,
      commitSha: target.commitSha,
      treeSha: preview.targetTreeSha,
      repoRoot: preview.repoRoot,
      restoredAt: new Date().toISOString(),
      previewId: preview.previewId,
      previousTreeSha: currentTree,
      recoveryRef,
      ...(preview.undoTurn ? { undoTurn: true } : {}),
    };
    const document = this.audit.read();
    document.events.push(event);
    this.audit.write(document);
    return { ...event, restored: currentTree !== preview.targetTreeSha };
  }

  private async assertTurnCanBeUndone(
    input: { threadId: string; turnId: string },
    repoRoot: string,
    currentTree: string,
  ): Promise<void> {
    const settle = await this.resolveTarget({ ...input, phase: 'settle' });
    if (settle.repoRoot !== repoRoot)
      throw new CheckpointRestoreError('checkpoint_identity_mismatch');
    if (settle.treeSha !== currentTree)
      throw new CheckpointRestoreError('workspace_changed');
  }

  private async resolveTarget(input: {
    threadId: string;
    turnId: string;
    phase: TurnCheckpointPhase;
  }) {
    const record = this.indexStore.readTurn(input.threadId, input.turnId);
    const phase = record?.[input.phase];
    if (!phase) throw new CheckpointRestoreError('checkpoint_missing');
    if (phase.status === 'failed')
      throw new CheckpointRestoreError('checkpoint_failed');
    if (phase.status !== 'captured')
      throw new CheckpointRestoreError('checkpoint_missing');

    const live = await this.refStore.readCheckpoint({
      repoDir: phase.repoRoot,
      threadId: input.threadId,
      checkpointId: phase.checkpointId,
    });
    if (live.status === 'object_pruned')
      throw new CheckpointRestoreError('checkpoint_pruned');
    if (live.status !== 'ok' || !live.checkpoint)
      throw new CheckpointRestoreError('checkpoint_missing');
    if (
      live.checkpoint.commitSha !== phase.commitSha ||
      live.checkpoint.treeSha !== phase.treeSha
    )
      throw new CheckpointRestoreError('checkpoint_identity_mismatch');

    // A restore cleans and rewrites the work tree of whichever repository
    // git finds from this folder, and the folder is member-writable: only
    // the folder's own repository is restored into.
    const canonicalRoot = await inOwnRepository(
      phase.repoRoot,
      async (repository) => repository.top,
    );
    return { ...phase, repoRoot: canonicalRoot };
  }

  private prunePreviews(ownerKey: string): void {
    const now = Date.now();
    for (const [id, preview] of this.previews)
      if (Date.parse(preview.expiresAt) <= now) this.previews.delete(id);
    const ownerEntries = [...this.previews.entries()].filter(
      ([, preview]) => preview.ownerKey === ownerKey,
    );
    for (const [id] of ownerEntries.slice(
      0,
      Math.max(0, ownerEntries.length - RESTORE_PREVIEW_OWNER_LIMIT + 1),
    ))
      this.previews.delete(id);
    while (this.previews.size >= RESTORE_PREVIEW_LIMIT)
      this.previews.delete(this.previews.keys().next().value!);
  }
}

/**
 * Runs `run` against a snapshot of `repoRoot`'s own repository
 * (`withCheckpointRepository`): the repository is named on every git call,
 * never discovered from the folder, and git runs with the config that was
 * judged here, not one read again from `.git/config`.
 *
 * #2410: a snapshot of the work tree runs `add -A` (a repository-defined
 * clean filter) and materializing runs `read-tree -u` (a smudge filter), as
 * the operator. A repository whose own config defines one is refused, by
 * the rule the coding routes and checkpoint capture apply.
 */
async function inOwnRepository<T>(
  repoRoot: string,
  run: (repository: CheckpointRepository) => Promise<T>,
): Promise<T> {
  try {
    return await withCheckpointRepository(
      repoRoot,
      { timeoutMs: RESTORE_GIT_TIMEOUT_MS },
      (repository) => {
        const verdict = judgeRepositoryConfigEntries(repository.config, 'read');
        if (!verdict.ok) {
          throw new CheckpointRestoreError(
            verdict.code === 'repository-config-refused'
              ? 'repository_config_refused'
              : 'repository_config_unreadable',
          );
        }
        return run(repository);
      },
    );
  } catch (error) {
    if (!(error instanceof CheckpointRepositoryRefused)) throw error;
    throw new CheckpointRestoreError(
      error.reason === 'repository_config_refused'
        ? 'repository_config_refused'
        : 'workspace_changed',
    );
  }
}

/**
 * Immediately before anything is written, cleaned or checked out: the
 * repository must still be the folder's own and the same files. A `.git`
 * swapped in the moment between this and git opening the path is still
 * followed.
 */
async function assertStillOwn(repository: CheckpointRepository): Promise<void> {
  if (!(await repository.stillOwn())) {
    throw new CheckpointRestoreError('workspace_changed');
  }
}

function changedPaths(repoRoot: string, current: string, target: string) {
  return inOwnRepository(repoRoot, async (repository) => {
    const output = await execGit(
      [
        ...repository.repoArgs,
        'diff',
        '--name-status',
        '--no-renames',
        '-z',
        current,
        target,
        '--',
      ],
      {
        cwd: repository.top,
        timeout: RESTORE_GIT_TIMEOUT_MS,
        encoding: 'utf-8',
      },
    );
    const fields = output.stdout.split('\0').filter(Boolean);
    return fields.flatMap((field, index) => {
      if (index % 2 !== 0) return [];
      return [{ status: field, path: fields[index + 1] ?? '' }];
    });
  });
}

function assertRepositoryConfigRunnable(repoRoot: string): Promise<void> {
  return inOwnRepository(repoRoot, async () => undefined);
}

async function withTemporaryIndex<T>(
  run: (index: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'station-restore-'));
  try {
    return await run(join(dir, 'index'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** git in `repository`, with a temporary index. */
function indexedGit(
  repository: CheckpointRepository,
  index: string,
  env: NodeJS.ProcessEnv = {},
) {
  return (args: string[], options: { input?: string } = {}) =>
    execGit([...repository.repoArgs, ...args], {
      cwd: repository.top,
      encoding: 'utf-8' as const,
      timeout: RESTORE_GIT_TIMEOUT_MS,
      env: { GIT_INDEX_FILE: index, ...env },
      ...options,
    });
}

/**
 * The tree of the work tree as it is, written as objects into the
 * repository (the recovery ref and the preview's diff need them), built in
 * quarantine first (`withQuarantinedObjects`).
 */
function snapshotWorkingTree(repoRoot: string): Promise<string> {
  return inOwnRepository(repoRoot, (repository) =>
    withTemporaryIndex((index) =>
      withQuarantinedObjects(repository, async (quarantine) => {
        const git = indexedGit(repository, index, quarantine);
        await git(['read-tree', 'HEAD']);
        await git(['add', '-A', '--', '.']);
        await dropNestedRepositoryChanges(git);
        return (await git(['write-tree'])).stdout.trim();
      }),
    ),
  );
}

function materializeTree(repoRoot: string, commitSha: string): Promise<void> {
  return inOwnRepository(repoRoot, (repository) =>
    withTemporaryIndex(async (index) => {
      const git = indexedGit(repository, index);
      await git(['read-tree', 'HEAD']);
      await assertStillOwn(repository);
      // Remove only untracked, non-ignored files. Ignored build/config material is not part of checkpoints.
      await git(['clean', '-fd', '--', '.']);
      await assertStillOwn(repository);
      await git(['read-tree', '--reset', '-u', `${commitSha}^{tree}`]);
    }),
  );
}

class CheckpointRestoreError extends Error {
  constructor(
    readonly reason:
      | 'confirmation_required'
      | 'checkpoint_missing'
      | 'checkpoint_failed'
      | 'checkpoint_pruned'
      | 'checkpoint_identity_mismatch'
      | 'restore_verification_failed'
      | 'preview_invalid'
      | 'workspace_changed'
      | 'authorization_changed'
      | 'repository_config_refused'
      | 'repository_config_unreadable',
  ) {
    super(reason);
  }
}
