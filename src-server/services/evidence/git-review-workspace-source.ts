import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { normalizeGitOrigin } from '@kontourai/station-contracts/git-remote-identity';
import type {
  IndependentReviewRequest,
  ReviewFindingLocation,
  ReviewGitTarget,
} from '@kontourai/station-contracts/review-evidence';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { execGit } from '../../utils/git-exec.js';
import { locateGitDirectories } from '../projects/git-directory-confinement.js';
import {
  type LiveRepository,
  ownRepositoryGitArgs,
  RepositoryConfigRefusedError,
  requireLiveRepository,
} from '../projects/git-read-repository.js';
import { parseWorktreeList } from '../projects/worktree-list-porcelain.js';
import { registeredWorktreeContainsSubmodules } from '../projects/worktree-provisioning-service.js';
import type {
  ReadOnlyReviewWorkspace,
  ReviewWorkspaceSource,
} from './review-evidence-module.js';

const GIT_SHA = /^[0-9a-f]{40}$/;
const MAX_REVIEWED_FILE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_REVIEW_WORKSPACES = 8;
const GIT_INSPECTION_TIMEOUT_MS = 2 * 60_000;
const GIT_MUTATION_TIMEOUT_MS = 30_000;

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
    const releaseAdmission = await acquireFileMutationLockAsync(lockPath);
    let ownerCommonDir: string;
    try {
      const retained = (await readdir(canonicalBase)).filter((name) =>
        name.startsWith('review-'),
      );
      if (retained.length >= this.#maxWorkspaces) {
        throw new Error(
          'Review workspace capacity is exhausted by protected workspaces.',
        );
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
        ownerCommonDir = live.commonDir;
        // execGit gives Git SIGTERM first on a timeout so it can clean up.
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
        try {
          await live.settleCreatedWorktree(workspaceRoot);
        } catch (error) {
          throw new Error(
            `Created worktree preserved at ${workspaceRoot}: metadata could not be settled`,
            { cause: error },
          );
        }
      } finally {
        await live.dispose();
      }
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
          const current = await requireLiveRepository(
            configuredWorkspace,
            configuredWorkspace,
            { newWorktree: true },
          );
          try {
            if (
              current.top !== canonicalRepoRoot ||
              current.commonDir !== ownerCommonDir
            )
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
                  [
                    ...current.repoArgs,
                    'worktree',
                    'list',
                    '--porcelain',
                    '-z',
                  ],
                  gitOptions,
                )
              ).stdout,
            ).find((entry) => entry.path === workspaceRoot);
            const readFolder = () =>
              lstatSync(workspaceRoot, { throwIfNoEntry: false });
            const folder = readFolder();
            if (!folder && !listed) {
              closed = true;
              return;
            }
            if (
              !listed ||
              listed.head !== target.headSha ||
              listed.branch ||
              (folder && !folder.isDirectory())
            )
              throw new Error(
                'The review worktree changed. Its folder was kept.',
              );
            if (folder) {
              const dotGit = join(workspaceRoot, '.git');
              const dotGitEntry = await lstat(dotGit, { bigint: true });
              const layout = dotGitEntry.isFile()
                ? await locateGitDirectories(workspaceRoot, dotGit, dotGitEntry)
                : null;
              if (
                !layout ||
                layout.commonDir !== current.commonDir ||
                dirname(layout.gitDir) !== join(current.commonDir, 'worktrees')
              )
                throw new Error(
                  'The review worktree changed. Its folder was kept.',
                );
            }
            if (
              await registeredWorktreeContainsSubmodules(
                current.commonDir,
                workspaceRoot,
              )
            )
              throw new Error(
                'Git keeps submodule repositories for this review worktree. Its Git record was kept.',
              );
            if (!(await current.unchanged()))
              throw new Error(
                'The review repository changed. Its worktree was kept.',
              );
            await execGit(
              [...current.repoArgs, 'worktree', 'remove', workspaceRoot],
              {
                ...gitOptions,
                assertCurrent: () => {
                  if (!folder && readFolder())
                    throw new Error(
                      'The review worktree returned. Its folder was kept.',
                    );
                },
              },
            );
            closed = true;
          } finally {
            await current.dispose();
          }
        } finally {
          await releaseCleanup();
        }
      },
    };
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
