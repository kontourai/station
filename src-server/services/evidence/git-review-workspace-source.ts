import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, renameSync } from 'node:fs';
import { mkdir, readdir, realpath } from 'node:fs/promises';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { normalizeGitOrigin } from '@kontourai/station-contracts/git-remote-identity';
import type {
  IndependentReviewRequest,
  ReviewFindingLocation,
  ReviewGitTarget,
} from '@kontourai/station-contracts/review-evidence';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { execGit } from '../../utils/git-exec.js';
import { isRecord } from '../../utils/is-record.js';
import { createLogger } from '../../utils/logger.js';
import { JsonFileStore } from '../infra/json-store.js';
import { linkedWorktreeLocation } from '../projects/git-directory-confinement.js';
import {
  type LiveRepository,
  ownRepositoryGitArgs,
  RepositoryConfigRefusedError,
  requireLiveRepository,
} from '../projects/git-read-repository.js';
import { parseWorktreeList } from '../projects/worktree-list-porcelain.js';
import { registeredWorktreeContainsSubmodules } from '../projects/worktree-provisioning-service.js';
import {
  type ReadOnlyReviewWorkspace,
  ReviewWorkspaceCapacityError,
  ReviewWorkspaceCleanupError,
  type ReviewWorkspaceSource,
} from './review-evidence-module.js';

const logger = createLogger({ name: 'review-workspaces' });
const GIT_SHA = /^[0-9a-f]{40}$/;
const MAX_REVIEWED_FILE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_REVIEW_WORKSPACES = 8;
const GIT_INSPECTION_TIMEOUT_MS = 2 * 60_000;
const GIT_MUTATION_TIMEOUT_MS = 30_000;
const REVIEW_WORKTREE_NAME =
  /^review-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const REVIEW_RECORDS = '.closed-review-worktrees.json';
const UNREADABLE_REVIEW_RECORDS = `${REVIEW_RECORDS}.unreadable-`;
const openReviewRoots = new Set<string>();

interface GitReviewProjectResolver {
  workspace(projectSlug: string): string | undefined;
}

interface GitReviewWorkspaceSourceOptions {
  maxWorkspaces?: number;
}

interface GitReviewRangeChange {
  status: string;
  oldPath?: string;
  newPath?: string;
}

export interface GitReviewRangeInspection {
  repositoryRoot: string;
  target: ReviewGitTarget;
  changes: GitReviewRangeChange[];
}

interface DetachedReviewCheckout {
  root: string;
  configuredWorkspace: string;
  repoRoot: string;
  commonDir: string;
  gitDir: string;
  recordStamp: string;
  head: string;
}

type ReviewLeftover =
  | (DetachedReviewCheckout & { reason: string })
  | { root: string; reason: string; creation: true };

function gitRecordStamp(gitDir: string): string | undefined {
  const info = lstatSync(gitDir, { bigint: true, throwIfNoEntry: false });
  return info?.isDirectory()
    ? `${info.dev}:${info.ino}:${info.birthtimeNs}`
    : undefined;
}

function cleanupReason(error: unknown): string {
  const reason =
    error instanceof Error
      ? 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr.trim() ||
          'Git did not finish removing the review worktree.'
        : error.message
      : 'Git could not check the review worktree.';
  return reason
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .trim()
    .slice(0, 600);
}

/** Kept outside the checkout so the record never makes plain Git removal dirty. */
function closedReviewStore(base: string): JsonFileStore<unknown> {
  return new JsonFileStore(
    join(base, REVIEW_RECORDS),
    {},
    {
      maxReadBytes: 2 * 1024 * 1024,
      durableAtomicWrite: true,
      onCorruption: 'throw',
    },
  );
}

function readClosedReviews(
  base: string,
  store: JsonFileStore<unknown>,
): Map<string, ReviewLeftover> | undefined {
  try {
    const data = store.read((text) => {
      const decoded: unknown = JSON.parse(text);
      if (!isRecord(decoded))
        throw new Error('Review records must be an object.');
      return decoded;
    });
    const entries = new Map<string, ReviewLeftover>();
    if (!isRecord(data)) return entries;
    for (const [name, value] of Object.entries(data)) {
      if (!REVIEW_WORKTREE_NAME.test(name) || !isRecord(value)) continue;
      const root = join(base, name);
      if (value.creation === true && typeof value.reason === 'string') {
        entries.set(root, {
          root,
          reason: value.reason.slice(0, 600),
          creation: true,
        });
        continue;
      }
      const {
        configuredWorkspace,
        repoRoot,
        commonDir,
        gitDir,
        recordStamp,
        head,
        reason,
      } = value;
      if (
        typeof configuredWorkspace !== 'string' ||
        !isAbsolute(configuredWorkspace) ||
        typeof repoRoot !== 'string' ||
        !isAbsolute(repoRoot) ||
        typeof commonDir !== 'string' ||
        !isAbsolute(commonDir) ||
        typeof gitDir !== 'string' ||
        dirname(gitDir) !== join(commonDir, 'worktrees') ||
        typeof recordStamp !== 'string' ||
        !/^\d+:\d+:\d+$/.test(recordStamp) ||
        typeof head !== 'string' ||
        !GIT_SHA.test(head) ||
        typeof reason !== 'string'
      )
        continue;
      entries.set(root, {
        root,
        configuredWorkspace,
        repoRoot,
        commonDir,
        gitDir,
        recordStamp,
        head,
        reason: reason.slice(0, 600),
      });
    }
    return entries;
  } catch {
    const archive = join(
      base,
      `${UNREADABLE_REVIEW_RECORDS}${Date.now()}-${randomUUID()}`,
    );
    const primary = join(base, REVIEW_RECORDS);
    try {
      for (const suffix of ['.previous', '']) {
        if (lstatSync(`${primary}${suffix}`, { throwIfNoEntry: false }))
          renameSync(`${primary}${suffix}`, `${archive}${suffix}`);
      }
      logger.warn('Moved unreadable review worktree records aside');
      const fresh = new Map<string, ReviewLeftover>();
      writeClosedReviews(store, fresh);
      return fresh;
    } catch {
      logger.warn('Could not move unreadable review worktree records aside');
      return undefined;
    }
  }
}

function writeClosedReviews(
  store: JsonFileStore<unknown>,
  reviews: Map<string, ReviewLeftover>,
): void {
  try {
    store.write(
      Object.fromEntries(
        Array.from(reviews, ([path, { root: _root, ...record }]) => [
          basename(path),
          record,
        ]),
      ),
    );
  } catch {
    logger.warn('Could not save closed review worktree records');
  }
}

function recordReviewLeftover(
  base: string,
  store: JsonFileStore<unknown>,
  record: ReviewLeftover,
): void {
  const records = readClosedReviews(base, store);
  if (!records) return;
  records.set(record.root, record);
  writeClosedReviews(store, records);
}

export class GitReviewWorkspaceSource implements ReviewWorkspaceSource {
  readonly #maxWorkspaces: number;

  constructor(
    private readonly projects: GitReviewProjectResolver,
    private readonly workspaceBaseDir: string,
    options: GitReviewWorkspaceSourceOptions = {},
  ) {
    this.#maxWorkspaces =
      options.maxWorkspaces ?? DEFAULT_MAX_REVIEW_WORKSPACES;
    if (
      !Number.isInteger(this.#maxWorkspaces) ||
      this.#maxWorkspaces < 1 ||
      this.#maxWorkspaces > 64
    ) {
      throw new Error('Review workspace capacity is invalid.');
    }
  }

  async open(
    input: IndependentReviewRequest['target'],
  ): Promise<ReadOnlyReviewWorkspace> {
    const configuredWorkspace = this.projects.workspace(input.projectSlug);
    if (!configuredWorkspace) {
      throw new Error(`Project workspace not found: ${input.projectSlug}`);
    }
    // The Project's folder is member-writable: a `.git` file there can name
    // any repository on this computer, and a review checks out and reads
    // whichever one git finds. Only the Project's own is reviewed, and it
    // is named on every call rather than discovered again.
    const repository = await ownRepositoryGitArgs(
      configuredWorkspace,
      configuredWorkspace,
    );
    const canonicalRepoRoot = repository.top;
    const inspection = await inspectGitReviewRange(canonicalRepoRoot, input);
    const { target } = inspection;

    await mkdir(this.workspaceBaseDir, { recursive: true, mode: 0o700 });
    const canonicalBase = await realpath(this.workspaceBaseDir);
    const workspaceRoot = join(canonicalBase, `review-${randomUUID()}`);
    assertContained(canonicalBase, workspaceRoot);
    const lockPath = join(canonicalBase, '.workspaces.mutation');
    const closedStore = closedReviewStore(canonicalBase);
    const releaseAdmission = await acquireFileMutationLockAsync(lockPath);
    let checkout: DetachedReviewCheckout;
    try {
      const retainedPaths = (names: string[]) =>
        names
          .filter((name) => REVIEW_WORKTREE_NAME.test(name))
          .map((name) => join(canonicalBase, name));
      let names = await readdir(canonicalBase);
      let retained = retainedPaths(names);
      if (retained.length >= this.#maxWorkspaces) {
        const leftovers = readClosedReviews(canonicalBase, closedStore);
        if (leftovers?.size) {
          await this.#retryLeftovers(leftovers);
          writeClosedReviews(closedStore, leftovers);
        }
        names = await readdir(canonicalBase);
        retained = retainedPaths(names);
        if (retained.length >= this.#maxWorkspaces) {
          const entries = retained
            .slice(0, this.#maxWorkspaces)
            .map((path) => ({
              path,
              reason: openReviewRoots.has(path)
                ? 'A review is running in this worktree.'
                : (leftovers
                    ?.get(path)
                    ?.reason.replaceAll(path, 'this worktree') ??
                  'Station has no record of how this review ended.'),
            }));
          const notice = !leftovers
            ? 'Station could not read its review worktree records.'
            : names.some((name) => name.startsWith(UNREADABLE_REVIEW_RECORDS))
              ? 'Station saved unreadable review worktree records under timestamped names.'
              : undefined;
          const additional = retained.length - entries.length;
          throw new ReviewWorkspaceCapacityError(
            entries,
            [
              notice,
              additional
                ? `There are ${additional} more protected worktrees in this folder.`
                : undefined,
            ]
              .filter(Boolean)
              .join('\n'),
          );
        }
      }
      // `worktree add` checks the head out, which runs a smudge filter the
      // repository's own config defines, as the operator. Refused by the
      // rule worktree provisioning applies (`git-repository-config.ts`),
      // judged on Station's copy of the config, which is the only config
      // git reads for the checkout (`git-read-repository.ts`); and the
      // repository must still be the one that was checked when the
      // checkout starts.
      let live: LiveRepository;
      try {
        live = await requireLiveRepository(
          configuredWorkspace,
          configuredWorkspace,
          { newWorktree: true },
        );
      } catch (error) {
        if (!(error instanceof RepositoryConfigRefusedError)) throw error;
        throw new Error(
          error.keys.length > 0
            ? `Review target repository's own git configuration sets ${error.keys.join(', ')}, which Station does not check out with.`
            : "Review target repository's git configuration could not be read.",
        );
      }
      try {
        if (live.top !== canonicalRepoRoot || !(await live.unchanged())) {
          throw new Error(
            'Review target repository changed while it was checked.',
          );
        }
        // execGit gives Git SIGTERM first on a timeout so it can clean up.
        try {
          await execGit(
            [
              ...live.repoArgs,
              'worktree',
              'add',
              '--detach',
              workspaceRoot,
              target.headSha,
            ],
            { cwd: live.top, env: live.env, timeout: GIT_MUTATION_TIMEOUT_MS },
          );
        } catch (error) {
          if (lstatSync(workspaceRoot, { throwIfNoEntry: false }))
            recordReviewLeftover(canonicalBase, closedStore, {
              root: workspaceRoot,
              reason: 'Git did not finish creating the review worktree.',
              creation: true,
            });
          throw error;
        }
        try {
          await live.settleCreatedWorktree(workspaceRoot);
          const link = await linkedWorktreeLocation(
            workspaceRoot,
            live.commonDir,
          );
          if (link.shape !== 'directory')
            throw new Error(
              'The review Git record did not lead back to its checkout.',
            );
          const recordStamp = gitRecordStamp(link.gitDir);
          if (!recordStamp)
            throw new Error('The review Git record was missing.');
          checkout = {
            root: workspaceRoot,
            configuredWorkspace: resolve(configuredWorkspace),
            repoRoot: canonicalRepoRoot,
            commonDir: live.commonDir,
            gitDir: link.gitDir,
            recordStamp,
            head: target.headSha,
          };
        } catch (error) {
          recordReviewLeftover(canonicalBase, closedStore, {
            root: workspaceRoot,
            reason:
              'Station could not verify the new review worktree’s Git record.',
            creation: true,
          });
          throw new Error(
            `Created worktree preserved at ${workspaceRoot}: metadata could not be settled`,
            { cause: error },
          );
        }
      } finally {
        await live.dispose();
      }
      openReviewRoots.add(workspaceRoot);
    } finally {
      await releaseAdmission();
    }
    let closed = false;

    return {
      root: workspaceRoot,
      target,
      validateLocation: (location) =>
        validateLocation(repository.args, target.headSha, location),
      close: async () => {
        if (closed) return;
        const releaseCleanup = await acquireFileMutationLockAsync(lockPath);
        try {
          if (closed) return;
          openReviewRoots.delete(workspaceRoot);
          await this.#removeCheckout(checkout);
          const leftovers = readClosedReviews(canonicalBase, closedStore);
          if (leftovers?.delete(workspaceRoot))
            writeClosedReviews(closedStore, leftovers);
          closed = true;
        } catch (error) {
          const reason = cleanupReason(error);
          recordReviewLeftover(canonicalBase, closedStore, {
            ...checkout,
            reason,
          });
          throw new ReviewWorkspaceCleanupError(workspaceRoot, reason, error);
        } finally {
          await releaseCleanup();
        }
      },
    };
  }

  async #retryLeftovers(leftovers: Map<string, ReviewLeftover>): Promise<void> {
    for (const [path, checkout] of leftovers) {
      if ('creation' in checkout || openReviewRoots.has(path)) continue;
      try {
        await this.#removeCheckout(checkout);
        leftovers.delete(path);
      } catch (error) {
        checkout.reason = cleanupReason(error);
      }
    }
  }

  async #removeCheckout(checkout: DetachedReviewCheckout): Promise<void> {
    const {
      root,
      configuredWorkspace,
      repoRoot,
      commonDir,
      gitDir,
      recordStamp,
      head,
    } = checkout;
    const current = await requireLiveRepository(
      configuredWorkspace,
      configuredWorkspace,
      { newWorktree: true },
    );
    try {
      if (current.top !== repoRoot || current.commonDir !== commonDir)
        throw new Error(
          'The review repository changed. Its worktree was kept.',
        );
      const gitOptions = {
        cwd: current.top,
        env: { ...current.env, GIT_NO_REPLACE_OBJECTS: '1' },
        timeout: GIT_MUTATION_TIMEOUT_MS,
      };
      const listed = parseWorktreeList(
        (
          await execGit(
            [...current.repoArgs, 'worktree', 'list', '--porcelain', '-z'],
            gitOptions,
          )
        ).stdout,
      ).find((entry) => entry.path === root);
      const readFolder = () => lstatSync(root, { throwIfNoEntry: false });
      const folder = readFolder();
      if (!folder && !listed) return;
      const link =
        folder?.isDirectory() &&
        (await linkedWorktreeLocation(root, commonDir));
      if (
        !listed ||
        gitRecordStamp(gitDir) !== recordStamp ||
        listed.head !== head ||
        listed.branch ||
        (folder && !folder.isDirectory()) ||
        (link && (link.shape !== 'directory' || link.gitDir !== gitDir))
      )
        throw new Error('The review worktree changed. Its folder was kept.');
      if (await registeredWorktreeContainsSubmodules(commonDir, root))
        throw new Error(
          'Git keeps submodule repositories for this review worktree. Its Git record was kept.',
        );
      if (!(await current.unchanged()))
        throw new Error(
          'The review repository changed. Its worktree was kept.',
        );
      // The checkout is read-only for reviewers. Changes can still be the
      // caller's work or recovery data, so the retry has no force option.
      await execGit([...current.repoArgs, 'worktree', 'remove', root], {
        ...gitOptions,
        assertCurrent: () => {
          if (gitRecordStamp(gitDir) !== recordStamp)
            throw new Error(
              'The review Git record changed. Its worktree was kept.',
            );
          if (!folder && readFolder())
            throw new Error(
              'The review worktree returned. Its folder was kept.',
            );
        },
      });
    } finally {
      await current.dispose();
    }
  }
}

/** Frozen range inspection shared by workspace materialization and routing. */
export async function inspectGitReviewRange(
  repositoryRoot: string,
  input: IndependentReviewRequest['target'],
): Promise<GitReviewRangeInspection> {
  // Callers pass a Project's folder or its repository's root; either way
  // the repository must be that folder's own (see `open`).
  const repository = await ownRepositoryGitArgs(repositoryRoot, repositoryRoot);
  const baseSha = await resolveCommit(repository.args, input.baseRevision);
  const headSha = await resolveCommit(repository.args, input.headRevision);
  if (baseSha === headSha)
    throw new Error('Review target range has no revision change.');
  const diff = (
    await execGit(
      [
        ...repository.args,
        'diff',
        '--no-ext-diff',
        '--binary',
        baseSha,
        headSha,
        '--',
      ],
      { maxBuffer: 64 * 1024 * 1024, timeout: GIT_INSPECTION_TIMEOUT_MS },
    )
  ).stdout;
  const nameStatus = (
    await execGit(
      [
        ...repository.args,
        'diff',
        '--name-status',
        '-z',
        '--find-renames',
        baseSha,
        headSha,
        '--',
      ],
      { maxBuffer: 4 * 1024 * 1024, timeout: GIT_INSPECTION_TIMEOUT_MS },
    )
  ).stdout;
  const origin = await execGit(
    [...repository.args, 'config', '--get', 'remote.origin.url'],
    { encoding: 'utf8', timeout: GIT_INSPECTION_TIMEOUT_MS },
  ).catch(() => ({ stdout: '', stderr: '' }));
  return {
    repositoryRoot,
    target: {
      ...input,
      repositoryId:
        normalizeGitOrigin(origin.stdout.trim()) ||
        `local:${createHash('sha256').update(repositoryRoot).digest('hex')}`,
      baseSha,
      headSha,
      diffSha256: createHash('sha256').update(diff).digest('hex'),
    },
    changes: parseNameStatus(nameStatus),
  };
}

/** The immutable review repository identity, without requiring a changed range. */
export async function readReviewRepositoryIdentity(
  projectRoot: string,
): Promise<string> {
  const repository = await ownRepositoryGitArgs(projectRoot, projectRoot);
  const origin = await execGit(
    [...repository.args, 'config', '--get', 'remote.origin.url'],
    { encoding: 'utf8', timeout: GIT_INSPECTION_TIMEOUT_MS },
  ).catch(() => ({ stdout: '', stderr: '' }));
  return (
    normalizeGitOrigin(origin.stdout.trim()) ||
    `local:${createHash('sha256').update(repository.top).digest('hex')}`
  );
}

async function resolveCommit(
  repo: readonly string[],
  revision: string,
): Promise<string> {
  const value = (
    await execGit([...repo, 'rev-parse', '--verify', `${revision}^{commit}`], {
      timeout: GIT_INSPECTION_TIMEOUT_MS,
    })
  ).stdout.trim();
  if (!GIT_SHA.test(value)) throw new Error('Review revision is invalid.');
  return value;
}

async function validateLocation(
  repo: readonly string[],
  headSha: string,
  location: ReviewFindingLocation,
): Promise<void> {
  const treeEntry = (
    await execGit([...repo, 'ls-tree', '-z', headSha, '--', location.file], {
      timeout: GIT_INSPECTION_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
    })
  ).stdout;
  const match = /^(100644|100755) blob [0-9a-f]{40}\t([^\0]+)\0$/.exec(
    treeEntry,
  );
  if (!match || match[2] !== location.file) {
    throw new Error(
      'Review finding location is absent from the reviewed head.',
    );
  }
  const content = (
    await execGit([...repo, 'show', `${headSha}:${location.file}`], {
      encoding: 'utf8',
      timeout: GIT_INSPECTION_TIMEOUT_MS,
      maxBuffer: MAX_REVIEWED_FILE_BYTES + 1,
    })
  ).stdout;
  if (Buffer.byteLength(content) > MAX_REVIEWED_FILE_BYTES) {
    throw new Error('Review finding file exceeds the byte limit.');
  }
  const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length;
  if (location.line > lineCount) {
    throw new Error('Review finding line is absent from the reviewed head.');
  }
}

function assertContained(root: string, target: string): void {
  const rel = relative(resolve(root), resolve(target));
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error('Review workspace path is outside its coordination root.');
  }
}

function parseNameStatus(value: string): GitReviewRangeChange[] {
  const parts = value.split('\0');
  parts.pop();
  const changes: GitReviewRangeChange[] = [];
  for (let index = 0; index < parts.length; ) {
    const status = parts[index++];
    if (!status || !/^[ACDMRTUXB][0-9]*$/.test(status)) {
      throw new Error('Review range contains a malformed name-status record.');
    }
    const oldPath = parts[index++];
    const newPath =
      status.startsWith('R') || status.startsWith('C')
        ? parts[index++]
        : undefined;
    if (!safePath(oldPath) || (newPath !== undefined && !safePath(newPath))) {
      throw new Error('Review range contains a malformed path.');
    }
    changes.push(
      newPath === undefined
        ? status.startsWith('D')
          ? { status, oldPath }
          : { status, newPath: oldPath }
        : { status, oldPath, newPath },
    );
  }
  return changes;
}

function safePath(path: string | undefined): path is string {
  return Boolean(
    path && /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\\).+$/.test(path),
  );
}
