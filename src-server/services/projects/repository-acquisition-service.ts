import type { ChildProcess } from 'node:child_process';
import { type Dir, mkdirSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  opendir,
  realpath,
  rename,
  rm,
  rmdir,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { normalizeGitOrigin } from '@kontourai/station-contracts/git-remote-identity';
import type {
  ProjectRepositorySource,
  RepositoryAcquisition,
  RepositoryAcquisitionRequest,
} from '@kontourai/station-contracts/project';
import { NO_GLOBAL_GIT_CONFIG_ENV } from '@kontourai/station-shared/git-no-global-config';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { z } from 'zod/v3';
import {
  execGit,
  GitCloneIncomplete,
  isLocalGitSource,
  readGitPresence,
  spawnCancellableGit,
} from '../../utils/git-exec.js';
import { createLogger } from '../../utils/logger.js';
import { isCanonicalPathWithin } from '../../utils/path-containment.js';
import { expandTilde } from '../../utils/paths.js';
import { JsonFileStore } from '../infra/json-store.js';
import { readCheckoutRemotes } from './checkout-remote-reader.js';
import { requireProjectRepository } from './git-read-repository.js';
import { checkRepositoryConfig } from './git-repository-config.js';
import { ProjectPlaceError, ProjectPlaces } from './project-places.js';
import { stationsGitHubToolFor } from './stations-github-tool.js';

const logger = createLogger({ name: 'repository-acquisitions' });
const requestIdSchema = z.string().uuid();
const MAX_RETAINED_ACQUISITIONS = 1000;
const SWEEP_LOCK_WAIT_MS = 25;
const CANCEL_LOCK_WAIT_MS = 5000;

function missingPath(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

export const repositoryAcquisitionRequestSchema = z
  .object({
    requestId: requestIdSchema,
    sourceUrl: z.string().trim().min(1).max(2048),
    sourceRef: z.string().min(1).max(256).optional(),
    subdirectory: z.string().min(1).max(1024).optional(),
    projectName: z.string().min(1).max(512).optional(),
    parentDirectory: z.string().min(1).max(4096).optional(),
  })
  .strict();

const recordSchema = z
  .object({
    schemaVersion: z.literal(1),
    request: repositoryAcquisitionRequestSchema,
    phase: z.enum(['acquiring', 'ready', 'failed', 'cancelled']),
    attempt: z.number().int().positive(),
    checkoutPath: z.string().min(1),
    workingDirectory: z.string().min(1).optional(),
    resolvedCommit: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/)
      .optional(),
    canonicalRemote: z.string().min(1).optional(),
    error: z.string().max(256).optional(),
    cause: z.enum(['git-missing', 'github-sign-in']).optional(),
    interrupted: z.literal(true).optional(),
    cleanup: z.literal('pending').optional(),
    updatedAt: z.string().datetime(),
  })
  .strict();

const placingSchema = z
  .object({
    attempt: z.number().int().positive(),
    folder: z.string().refine(isAbsolute),
    commit: z.string().regex(/^[a-f0-9]{40,64}$/),
  })
  .strict();

export class RepositoryAcquisitionConflict extends Error {}
export class RepositoryAcquisitionInputError extends Error {}

function isOwnedRequestDirectory(
  stat: Awaited<ReturnType<typeof lstat>>,
  resolved: string,
  expected: string,
) {
  return stat.isDirectory() && !stat.isSymbolicLink() && resolved === expected;
}

function validateSource(
  request: Pick<
    RepositoryAcquisitionRequest,
    'sourceUrl' | 'sourceRef' | 'subdirectory'
  >,
): void {
  const source = request.sourceUrl;
  if (
    request.subdirectory &&
    (request.subdirectory
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          part.toLowerCase() === '.git',
      ) ||
      Array.from(request.subdirectory).some(
        (character) =>
          character === '\\' ||
          character === ':' ||
          character.charCodeAt(0) < 32 ||
          character.charCodeAt(0) === 127,
      ))
  )
    throw new RepositoryAcquisitionInputError(
      'Choose a repository-relative subdirectory without traversal or special characters.',
    );
  if (
    Array.from(source).some(
      (character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    throw new RepositoryAcquisitionInputError(
      'Repository source contains control characters.',
    );
  if (isLocalGitSource(source)) {
    // Anything without a scheme or host reads as a local path here, including
    // a mistyped URL, so the reason names both accepted forms.
    if (!isAbsolute(source))
      throw new RepositoryAcquisitionInputError(
        'Use an HTTPS or SSH repository URL, or an absolute path to a local mirror.',
      );
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      throw new RepositoryAcquisitionInputError('Repository URL is malformed.');
    }
    if (!['https:', 'ssh:'].includes(url.protocol)) {
      throw new RepositoryAcquisitionInputError(
        'Use an HTTPS or SSH repository URL. Other URL schemes are not accepted.',
      );
    }
    if (
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol === 'https:' && url.username)
    ) {
      throw new RepositoryAcquisitionInputError(
        'Use an HTTPS or SSH repository URL without embedded credentials, query or fragment.',
      );
    }
    // A special scheme reports an empty path as '/', ssh:// as ''.
    if (!url.hostname || url.pathname === '/' || url.pathname === '') {
      throw new RepositoryAcquisitionInputError(
        'Include the host and the repository path in the URL.',
      );
    }
  } else if (
    !/^(?:[a-zA-Z0-9._-]+@)?[a-zA-Z0-9.-]+:[a-zA-Z0-9._/-]+$/.test(source)
  ) {
    throw new RepositoryAcquisitionInputError(
      'Use an HTTPS or SSH repository URL, or an absolute path to a local mirror.',
    );
  }
  if (
    request.sourceRef &&
    (request.sourceRef.startsWith('-') ||
      Array.from(request.sourceRef).some(
        (character) =>
          character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127,
      ))
  ) {
    throw new RepositoryAcquisitionInputError(
      'Choose a branch or tag without whitespace or a leading dash.',
    );
  }
}

/**
 * Every git step after the clone except the first remote read: they answer
 * from the checkout's own files and need neither the account's credentials
 * nor its proxy, so they read no global or system configuration. Only the
 * clone (credential helpers, proxy) and the first remote read after it (the
 * clone identity check) keep the ordinary environment; `connections.md` names
 * them.
 */
const OFFLINE_GIT_ENV: NodeJS.ProcessEnv = { ...NO_GLOBAL_GIT_CONFIG_ENV };

async function workingDirectory(
  record: RepositoryAcquisition,
): Promise<string> {
  const directory = record.request.subdirectory
    ? resolve(record.checkoutPath, record.request.subdirectory)
    : record.checkoutPath;
  const actual = await realpath(directory);
  const expected = resolve(
    await realpath(record.checkoutPath),
    record.request.subdirectory ?? '.',
  );
  if (actual !== expected || !(await lstat(directory)).isDirectory())
    throw new Error(
      'Repository subdirectory must be a real directory within the checkout.',
    );
  return directory;
}

const attemptFolderName = (id: string, attempt: number) =>
  `.station-clone-${id}-${attempt}`;

/** `harbor-map` for `git@host:owner/harbor-map.git`. */
function repositoryName(sourceUrl: string): string {
  const last = sourceUrl
    .replace(/[\\/]+$/, '')
    .split(/[\\/:]/)
    .pop();
  return last?.replace(/\.git$/i, '') || 'repository';
}

/** Domain receipt owns clone outcome; Activity may project it but cannot replace it. */
export class RepositoryAcquisitionService {
  private readonly root: string;
  private readonly clones = new Map<
    string,
    { controller: AbortController; child: ChildProcess }
  >();

  constructor(
    homeDir: string,
    private readonly projects: () => readonly {
      workingDirectory?: string;
    }[] = () => [],
    private readonly places = new ProjectPlaces(homeDir, projects),
  ) {
    this.root = join(homeDir, 'repository-acquisitions');
  }

  /**
   * Where an attempt clones to. Its own name, so that only what this attempt
   * made is ever removed; a finished clone gets another one. Earlier clones
   * lie beside their receipt.
   */
  private isAttemptFolder(id: string, attempt: number, path: string) {
    return (
      path === join(this.root, id, `checkout-${attempt}`) ||
      (isAbsolute(path) && basename(path) === attemptFolderName(id, attempt))
    );
  }

  /**
   * Makes the empty folder an attempt clones to. What is made here is this
   * attempt's, and its receipt lets it be removed again. A folder that was
   * there before is not, so the attempt takes the next number instead.
   */
  private async makeAttemptFolder(parent: string, id: string, first: number) {
    for (let attempt = first; ; attempt += 1) {
      const checkoutPath = join(parent, attemptFolderName(id, attempt));
      try {
        await mkdir(checkoutPath);
        return { attempt, checkoutPath };
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
          attempt - first >= 100
        )
          throw new RepositoryAcquisitionInputError(
            new ProjectPlaceError('not-writable').message,
          );
      }
    }
  }

  private store(id: string) {
    z.string().uuid().parse(id);
    return new JsonFileStore<RepositoryAcquisition | null>(
      join(this.root, id, 'operation.json'),
      null,
      { onCorruption: 'throw', durableAtomicWrite: true, maxReadBytes: 16384 },
    );
  }

  async findReusable(
    raw: unknown,
    assertCurrent: () => void,
  ): Promise<RepositoryAcquisition[]> {
    const source = repositoryAcquisitionRequestSchema
      .omit({ requestId: true })
      .parse(raw);
    validateSource(source);
    assertCurrent();
    let directory: Dir;
    try {
      directory = await opendir(this.root);
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      )
        return [];
      throw error;
    }
    const candidates: RepositoryAcquisition[] = [];
    let inspected = 0;
    for await (const entry of directory) {
      assertCurrent();
      if (++inspected > MAX_RETAINED_ACQUISITIONS)
        throw new RepositoryAcquisitionConflict(
          'Too many retained acquisitions to search. Use a retained operation ID or choose an existing folder.',
        );
      if (
        !entry.isDirectory() ||
        !z.string().uuid().safeParse(entry.name).success
      )
        continue;
      const record = this.get(entry.name);
      if (
        record?.phase === 'ready' &&
        record.canonicalRemote === normalizeGitOrigin(source.sourceUrl) &&
        record.request.sourceRef === source.sourceRef &&
        record.request.subdirectory === source.subdirectory
      ) {
        candidates.push(record);
        if (candidates.length === 20) break;
      }
    }
    assertCurrent();
    return candidates;
  }

  async reuse(
    id: string,
    assertCurrent: () => void,
  ): Promise<RepositoryAcquisition> {
    assertCurrent();
    const source = await this.projectSource(id);
    assertCurrent();
    const record = this.get(id);
    if (record?.phase !== 'ready')
      throw new RepositoryAcquisitionConflict(
        'The retained checkout is no longer available.',
      );
    return { ...record, workingDirectory: source.workingDirectory };
  }

  /** Where a finished clone was about to go, for when Station stops there. */
  private placing(id: string) {
    z.string().uuid().parse(id);
    return new JsonFileStore<z.infer<typeof placingSchema> | null>(
      join(this.root, id, 'placing.json'),
      null,
      { onCorruption: 'throw', durableAtomicWrite: true, maxReadBytes: 8192 },
    );
  }

  /**
   * Station stopped after a finished clone got its place and before that was
   * noted: the clone is good, and the person may have opened it already. So it
   * is finished here, never removed and never cloned again beside it.
   */
  private async finishPlacing(
    record: RepositoryAcquisition,
  ): Promise<RepositoryAcquisition | undefined> {
    const placing = placingSchema
      .nullable()
      .parse(this.placing(record.request.requestId).read());
    if (placing?.attempt !== record.attempt) return undefined;
    const { folder, commit } = placing;
    const moved = await lstat(record.checkoutPath).then(
      () => false,
      (error: unknown) => {
        if (missingPath(error)) return true;
        throw error;
      },
    );
    if (!moved) {
      // Only the name was claimed, by an empty folder.
      if (process.platform !== 'win32') await rmdir(folder).catch(() => {});
      return undefined;
    }
    const placed = { ...record, checkoutPath: folder };
    const selectedDirectory = await workingDirectory(placed);
    const remotes = await readCheckoutRemotes(folder, { env: OFFLINE_GIT_ENV });
    if (
      !record.canonicalRemote ||
      !remotes.ok ||
      !remotes.remotes.some(
        (remote) =>
          remote.name === 'origin' &&
          normalizeGitOrigin(remote.url) === record.canonicalRemote,
      )
    )
      return undefined;
    return {
      ...placed,
      phase: 'ready',
      workingDirectory: selectedDirectory,
      resolvedCommit: commit,
      updatedAt: new Date().toISOString(),
    };
  }

  private cancellation(id: string) {
    z.string().uuid().parse(id);
    return new JsonFileStore<{ cancelledAt: string } | null>(
      join(this.root, id, 'cancellation.json'),
      null,
      { onCorruption: 'throw', durableAtomicWrite: true, maxReadBytes: 2048 },
    );
  }

  async cancel(
    id: string,
    assertCurrent: () => void = () => {},
  ): Promise<RepositoryAcquisition | null> {
    assertCurrent();
    requestIdSchema.parse(id);
    if (!this.get(id)) return null;
    const directory = join(this.root, id);
    const release = await acquireFileMutationLockAsync(
      join(directory, 'publication.mutation'),
    );
    try {
      assertCurrent();
      const current = this.get(id);
      if (!current || current.phase === 'cancelled') return current;
      if (current.phase === 'ready')
        throw new RepositoryAcquisitionConflict(
          'A verified checkout is already available. Choose another source to set it aside; existing files are preserved.',
        );
      const cancelledAt = new Date().toISOString();
      this.cancellation(id).write({ cancelledAt });
      const clone = this.clones.get(id);
      if (
        clone &&
        clone.child.exitCode === null &&
        clone.child.signalCode === null
      )
        clone.controller.abort();
      this.store(id).write({
        ...current,
        phase: 'cancelled',
        updatedAt: cancelledAt,
        cleanup: 'pending',
      });
    } finally {
      await release();
    }

    // The operation lock outlasts the tracked child and the offline verification
    // steps. It also fences a clone started by another process on this home.
    const finish = await acquireFileMutationLockAsync(
      join(directory, 'operation.mutation'),
      { timeoutMs: CANCEL_LOCK_WAIT_MS },
    ).catch(() => undefined);
    if (!finish) return this.get(id);
    try {
      assertCurrent();
      const cancelled = this.get(id);
      if (cancelled) await this.cleanCheckout(cancelled, assertCurrent);
      return this.get(id);
    } finally {
      await finish();
    }
  }

  /** Both callers hold operation.mutation for the checkout's whole attempt. */
  private async removeOwnedCheckout(
    {
      request: { requestId: id },
      attempt,
      checkoutPath,
    }: RepositoryAcquisition,
    assertCurrent: () => void,
  ): Promise<boolean> {
    requestIdSchema.parse(id);
    if (
      !Number.isSafeInteger(attempt) ||
      attempt < 1 ||
      !this.isAttemptFolder(id, attempt, checkoutPath)
    )
      return false;
    const rootReal = await realpath(this.root);
    const directory = join(rootReal, id);
    const elsewhere = basename(checkoutPath) === attemptFolderName(id, attempt);
    const checkout = elsewhere
      ? checkoutPath
      : join(directory, `checkout-${attempt}`);
    const requestDir = await lstat(directory);
    if (
      !isOwnedRequestDirectory(requestDir, await realpath(directory), directory)
    )
      return false;

    const checkoutDir = await lstat(checkout).catch((error: unknown) => {
      if (missingPath(error)) return null;
      throw error;
    });
    if (!checkoutDir) return true;
    if (checkoutDir.isSymbolicLink() || !checkoutDir.isDirectory())
      return false;

    const release = await acquireFileMutationLockAsync(
      join(directory, 'publication.mutation'),
      { timeoutMs: SWEEP_LOCK_WAIT_MS },
    );
    try {
      const current = this.get(id);
      if (!current || current.phase === 'ready' || current.attempt !== attempt)
        return false;
      const checkoutReal = await realpath(checkout);
      for (const project of this.projects()) {
        if (!project.workingDirectory) continue;
        const projectReal = await realpath(
          expandTilde(project.workingDirectory),
        ).catch((error: unknown) => {
          if (missingPath(error)) return null;
          throw error;
        });
        if (
          projectReal &&
          (isCanonicalPathWithin(checkoutReal, projectReal) ||
            (isCanonicalPathWithin(rootReal, projectReal) &&
              isCanonicalPathWithin(projectReal, checkoutReal)))
        )
          return false;
      }
      const currentDir = await lstat(directory);
      if (
        !isOwnedRequestDirectory(
          currentDir,
          await realpath(directory),
          directory,
        ) ||
        currentDir.dev !== requestDir.dev ||
        currentDir.ino !== requestDir.ino
      )
        return false;
      assertCurrent();
      await rm(checkout, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
      return true;
    } finally {
      await release();
    }
  }

  private async cleanCheckout(
    record: RepositoryAcquisition,
    assertCurrent: () => void,
  ): Promise<void> {
    const id = record.request.requestId;
    const removed = await this.removeOwnedCheckout(record, assertCurrent).catch(
      () => false,
    );
    assertCurrent();
    if (!removed)
      logger.warn('Repository acquisition checkout cleanup is pending', {
        requestId: id,
      });
    const cleanup = removed ? undefined : 'pending';
    if (cleanup === record.cleanup) return;

    const release = await acquireFileMutationLockAsync(
      join(this.root, id, 'publication.mutation'),
      { timeoutMs: SWEEP_LOCK_WAIT_MS },
    );
    try {
      assertCurrent();
      const current = this.get(id);
      if (
        !current ||
        current.phase === 'ready' ||
        current.attempt !== record.attempt
      )
        return;
      const { cleanup: _cleanup, ...receipt } = current;
      this.store(id).write(cleanup ? { ...receipt, cleanup } : receipt);
    } finally {
      await release();
    }
  }

  async reconcileInterrupted(): Promise<void> {
    try {
      const directory = await opendir(this.root);
      let inspected = 0;
      for await (const entry of directory) {
        if (++inspected > MAX_RETAINED_ACQUISITIONS) break;
        if (
          !entry.isDirectory() ||
          !requestIdSchema.safeParse(entry.name).success
        )
          continue;
        const id = entry.name;
        const release = await acquireFileMutationLockAsync(
          join(this.root, id, 'operation.mutation'),
          { timeoutMs: SWEEP_LOCK_WAIT_MS },
        ).catch(() => undefined);
        if (!release) continue;
        try {
          let record = this.get(id);
          if (record?.phase === 'acquiring') {
            const placed = await this.finishPlacing(record).catch(
              () => undefined,
            );
            record = await this.publish(
              placed ?? {
                ...record,
                phase: 'failed',
                interrupted: true,
                error: 'The clone stopped when Station restarted.',
                updatedAt: new Date().toISOString(),
                cleanup: 'pending',
              },
              () => {},
              SWEEP_LOCK_WAIT_MS,
            );
          }
          if (
            record &&
            record.phase !== 'ready' &&
            (record.cleanup === 'pending' || record.phase === 'cancelled')
          ) {
            await this.cleanCheckout(record, () => {});
          }
        } catch {
          logger.warn('Repository acquisition could not be reconciled', {
            requestId: id,
          });
        } finally {
          await release();
        }
      }
    } catch (error) {
      if (!missingPath(error))
        logger.warn('Repository acquisitions could not be scanned');
    }
  }

  private async publish(
    record: RepositoryAcquisition,
    assertCurrent: () => void,
    timeoutMs?: number,
  ): Promise<RepositoryAcquisition> {
    const id = record.request.requestId;
    const release = await acquireFileMutationLockAsync(
      join(this.root, id, 'publication.mutation'),
      { timeoutMs },
    );
    try {
      assertCurrent();
      const current = this.get(id);
      if (current?.phase === 'cancelled') return current;
      this.store(id).write(record);
      return record;
    } finally {
      await release();
    }
  }

  get(id: string): RepositoryAcquisition | null {
    const value = this.store(id).read();
    if (value === null) return null;
    const parsed = recordSchema.safeParse(value);
    if (!parsed.success)
      throw new Error('Repository acquisition receipt is corrupt.');
    const record = parsed.data;
    validateSource(record.request);
    if (
      record.request.requestId !== id ||
      !(record.phase === 'ready'
        ? isAbsolute(record.checkoutPath)
        : this.isAttemptFolder(id, record.attempt, record.checkoutPath))
    ) {
      throw new Error(
        'Repository acquisition receipt does not match its owned directory.',
      );
    }
    if (
      record.phase === 'ready' &&
      (!record.resolvedCommit || !record.canonicalRemote)
    ) {
      throw new Error('Ready repository receipt is incomplete.');
    }
    const cancellation = this.cancellation(id).read();
    if (cancellation) {
      const { cancelledAt } = z
        .object({ cancelledAt: z.string().datetime() })
        .strict()
        .parse(cancellation);
      return { ...record, phase: 'cancelled', updatedAt: cancelledAt };
    }
    return record;
  }

  async projectSource(
    id: string,
    directory?: string,
  ): Promise<{
    workingDirectory: string;
    repositorySource: ProjectRepositorySource;
  }> {
    const record = this.get(id);
    if (
      record?.phase !== 'ready' ||
      !record.resolvedCommit ||
      !record.canonicalRemote
    ) {
      throw new RepositoryAcquisitionConflict(
        'Acquire and verify the repository before creating the Project.',
      );
    }
    const selectedDirectory = await workingDirectory(record).catch(() => {
      throw new RepositoryAcquisitionConflict(
        'The selected repository subdirectory is unavailable. Reacquire or choose a folder explicitly.',
      );
    });
    if (directory && resolve(directory) !== selectedDirectory) {
      throw new RepositoryAcquisitionConflict(
        'The selected directory no longer matches this acquisition.',
      );
    }
    try {
      const repository = await requireProjectRepository(
        record.checkoutPath,
        record.checkoutPath,
        { env: OFFLINE_GIT_ENV },
      );
      const checkout = await lstat(record.checkoutPath);
      if (
        !checkout.isDirectory() ||
        checkout.isSymbolicLink() ||
        repository.top !== (await realpath(record.checkoutPath))
      )
        throw new Error('Checkout root changed.');
      const config = await checkRepositoryConfig(
        record.checkoutPath,
        'read',
        [],
        OFFLINE_GIT_ENV,
      );
      if (!config.ok) throw new Error('Checkout configuration was refused.');
      const options = {
        cwd: record.checkoutPath,
        timeout: 10000,
        env: { ...OFFLINE_GIT_ENV },
      };
      const commit = (
        await execGit(['rev-parse', '--verify', 'HEAD^{commit}'], options)
      ).stdout.trim();
      const indexDirectory = await mkdtemp(
        join(tmpdir(), 'station-acquisition-index-'),
      );
      let status: string;
      try {
        // A fresh index does not inherit assume-unchanged or skip-worktree bits.
        const indexedOptions = {
          ...options,
          env: {
            ...options.env,
            GIT_INDEX_FILE: join(indexDirectory, 'index'),
          },
        };
        await execGit(['read-tree', record.resolvedCommit], indexedOptions);
        status = (
          await execGit(
            [
              'status',
              '--porcelain=v1',
              '--untracked-files=normal',
              '--ignored=matching',
            ],
            indexedOptions,
          )
        ).stdout;
      } finally {
        await rm(indexDirectory, { recursive: true, force: true });
      }
      const remotes = await readCheckoutRemotes(record.checkoutPath, {
        env: OFFLINE_GIT_ENV,
      });
      if (
        commit !== record.resolvedCommit ||
        status.trim() ||
        !remotes.ok ||
        !remotes.remotes.some(
          (remote) =>
            remote.name === 'origin' &&
            normalizeGitOrigin(remote.url) === record.canonicalRemote,
        )
      ) {
        throw new Error('Checkout no longer matches acquisition.');
      }
    } catch {
      throw new RepositoryAcquisitionConflict(
        'The acquired working copy changed or could not be verified. Reacquire it, or choose the folder explicitly. Existing files were preserved.',
      );
    }
    return {
      workingDirectory: selectedDirectory,
      repositorySource: {
        acquisitionId: record.request.requestId,
        attempt: record.attempt,
        sourceUrl: record.request.sourceUrl,
        ...(record.request.sourceRef
          ? { sourceRef: record.request.sourceRef }
          : {}),
        canonicalRemote: record.canonicalRemote,
        resolvedCommit: record.resolvedCommit,
        acquiredAt: record.updatedAt,
        ...(record.request.subdirectory
          ? { subdirectory: record.request.subdirectory }
          : {}),
      },
    };
  }

  async acquire(
    raw: RepositoryAcquisitionRequest,
    retry = false,
    assertCurrent: () => void = () => {},
  ): Promise<RepositoryAcquisition> {
    assertCurrent();
    const request = repositoryAcquisitionRequestSchema.parse(raw);
    validateSource(request);
    const directory = join(this.root, request.requestId);
    mkdirSync(directory, { recursive: true });
    const release = await acquireFileMutationLockAsync(
      join(directory, 'operation.mutation'),
    );
    try {
      assertCurrent();
      const previous = this.get(request.requestId);
      if (previous && !isDeepStrictEqual(previous.request, request)) {
        throw new RepositoryAcquisitionConflict(
          'This request ID already names a different repository or ref.',
        );
      }
      if (
        previous &&
        (previous.phase === 'ready' || previous.phase === 'cancelled' || !retry)
      )
        return previous;
      const parent = await this.places
        .prepareParent(request.parentDirectory)
        .catch((error: unknown) => {
          throw error instanceof ProjectPlaceError
            ? new RepositoryAcquisitionInputError(error.message)
            : error;
        });
      assertCurrent();
      const { attempt, checkoutPath } = await this.makeAttemptFolder(
        parent,
        request.requestId,
        (previous?.attempt ?? 0) + 1,
      );
      const canonicalRemote = normalizeGitOrigin(request.sourceUrl);
      const acquiring: RepositoryAcquisition = {
        schemaVersion: 1,
        request,
        phase: 'acquiring',
        attempt,
        checkoutPath,
        ...(canonicalRemote ? { canonicalRemote } : {}),
        updatedAt: new Date().toISOString(),
      };
      // Until the receipt names the folder, nothing else would remove it.
      const forget = () => rmdir(checkoutPath).catch(() => {});
      const admitted = await this.publish(acquiring, assertCurrent).catch(
        async (error: unknown) => {
          if (this.get(request.requestId)?.checkoutPath !== checkoutPath)
            await forget();
          throw error;
        },
      );
      if (admitted.phase === 'cancelled') {
        await forget();
        return admitted;
      }
      let ready: RepositoryAcquisition;
      let visible: string | undefined;
      // Back under the name its receipt has, which is the one that is removed.
      const takeBack = async () => {
        if (visible) await rename(visible, checkoutPath).catch(() => {});
        visible = undefined;
      };
      try {
        const args = [
          '-c',
          'core.protectHFS=true',
          '-c',
          'core.protectNTFS=true',
          'clone',
          '--no-checkout',
          '--no-local',
        ];
        if (request.sourceRef) args.push('--branch', request.sourceRef);
        args.push('--', request.sourceUrl, checkoutPath);
        const githubTool = await stationsGitHubToolFor(request.sourceUrl);
        assertCurrent();
        const controller = new AbortController();
        const { child, completed } = spawnCancellableGit(
          args,
          {
            assertCurrent,
            cwd: directory,
            timeout: 120000,
            hardening: {
              allowFileProtocol: isLocalGitSource(request.sourceUrl),
              ...(githubTool ? { githubTool } : {}),
            },
          },
          controller.signal,
        );
        this.clones.set(request.requestId, { controller, child });
        try {
          await completed;
        } finally {
          this.clones.delete(request.requestId);
        }
        assertCurrent();
        const afterClone = this.get(request.requestId);
        if (afterClone?.phase === 'cancelled') return afterClone;
        const remotes = await readCheckoutRemotes(checkoutPath);
        assertCurrent();
        if (
          !remotes.ok ||
          !remotes.remotes.some(
            (remote) =>
              remote.name === 'origin' &&
              normalizeGitOrigin(remote.url) === canonicalRemote,
          )
        ) {
          throw new Error('Clone identity did not verify.');
        }
        const commit = (
          await execGit(['rev-parse', '--verify', 'HEAD^{commit}'], {
            assertCurrent,
            cwd: checkoutPath,
            timeout: 10000,
            env: { ...OFFLINE_GIT_ENV },
          })
        ).stdout.trim();
        assertCurrent();
        if (!/^[a-f0-9]{40,64}$/.test(commit))
          throw new Error('Commit could not be resolved.');
        const config = await checkRepositoryConfig(
          checkoutPath,
          'read',
          [],
          OFFLINE_GIT_ENV,
        );
        assertCurrent();
        if (!config.ok) throw new Error('Checkout configuration was refused.');
        const offline = {
          assertCurrent,
          cwd: checkoutPath,
          timeout: 30000,
          // Acquisition materializes bytes; installed filters require separate setup consent.
          env: { ...OFFLINE_GIT_ENV },
        };
        // The clone is on the branch that was asked for, or the default one,
        // which follows the remote's; a tag is on none. Its files are taken by
        // commit, so it stays there, whatever the branch is called.
        await execGit(['reset', '--hard', commit], offline);
        assertCurrent();
        await workingDirectory(acquiring);
        assertCurrent();
        visible = await this.places.moveIn(
          checkoutPath,
          request.projectName ?? repositoryName(request.sourceUrl),
          (folder) =>
            this.placing(request.requestId).write({ attempt, folder, commit }),
        );
        const placed = { ...acquiring, checkoutPath: visible };
        const selectedDirectory = await workingDirectory(placed);
        if (request.parentDirectory)
          this.places.remember(request.parentDirectory);
        ready = {
          ...placed,
          phase: 'ready',
          workingDirectory: selectedDirectory,
          resolvedCommit: commit,
          canonicalRemote,
          updatedAt: new Date().toISOString(),
        };
      } catch (failure) {
        await takeBack();
        // Keep the started-effect receipt uncertain until an authorized explicit retry.
        assertCurrent();
        // The address is not at fault when there is no git to ask it with.
        const gitMissing = (await readGitPresence()) === 'not_installed';
        assertCurrent();
        const cause = gitMissing
          ? ('git-missing' as const)
          : failure instanceof GitCloneIncomplete &&
              failure.noSignInFor === 'github.com'
            ? ('github-sign-in' as const)
            : undefined;
        const failed: RepositoryAcquisition = {
          ...acquiring,
          phase: 'failed',
          error: gitMissing
            ? "Git isn't installed on the Station computer. Install it, then try again."
            : cause
              ? 'This repository needs a GitHub sign-in on the Station computer.'
              : "Git couldn't copy this repository. Check the address, this computer's access to it, and the branch or tag, then try again.",
          ...(cause ? { cause } : {}),
          updatedAt: new Date().toISOString(),
          cleanup: 'pending',
        };
        // Half a clone is no use to anybody, and it lies where people look.
        await this.cleanCheckout(
          await this.publish(failed, assertCurrent),
          assertCurrent,
        );
        return this.get(request.requestId) ?? failed;
      }
      // A publication failure must preserve uncertainty about the completed clone.
      try {
        const published = await this.publish(ready, assertCurrent);
        // Cancelled while it got its place.
        if (published.phase === 'cancelled') await takeBack();
        return published;
      } catch (error) {
        // Unless the receipt was written after all, it doesn't know the folder.
        if (this.get(request.requestId)?.phase !== 'ready') await takeBack();
        throw error;
      }
    } finally {
      await release();
    }
  }
}
