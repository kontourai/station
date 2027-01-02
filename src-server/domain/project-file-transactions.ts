import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  PROJECT_IDENTITY_NOT_PREPARED_CODE,
  type ProjectIdentityNotPreparedCode,
} from '@kontourai/station-contracts/project-identity';
import { fsyncDirectorySync } from '@kontourai/station-shared/fs-windows-compat';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { isSafePathSegment } from '../knowledge-index/path-safety.js';
import { KnowledgeStoreUnavailableError } from '../knowledge-store/errors.js';
import {
  type JsonFileSnapshot,
  mutateJsonFile,
  publishJsonFileWithOwnedLock,
  readJsonFileSnapshot,
} from './file-storage-helpers.js';
import {
  type ProjectDocumentFiles,
  ProjectDocumentRoot,
  type ProjectDocumentTransactionFaults,
} from './project-document-transactions.js';
import { clearTrashedProject, projectTrashPath } from './project-trash.js';
import { moveTaskRecordings } from './task-recordings.js';

export type { ProjectDocumentFiles };

export class FileStorageConflictError extends Error {
  readonly code = 'file_storage_conflict';

  constructor(message: string) {
    super(message);
    this.name = 'FileStorageConflictError';
  }
}

/**
 * The project path is already occupied — a name collision, not a lost race
 * (4-HOME-007). Both are 409s and both were reported with the CAS sentence
 * "Project storage changed before the operation could commit", which told a
 * user creating a second "Audit Alpha" nothing about the name they typed.
 * A separate type is what lets the route answer the two differently; the
 * `instanceof FileStorageConflictError` branches that already exist keep
 * working unchanged.
 */
export class FileStorageAlreadyExistsError extends FileStorageConflictError {
  /** The slug that is already in use, as it exists on disk. */
  readonly takenSlug: string;

  constructor(message: string, takenSlug: string) {
    super(message);
    this.name = 'FileStorageAlreadyExistsError';
    this.takenSlug = takenSlug;
  }
}

export class FileStorageNotFoundError extends Error {
  // Widened from the literal so a discriminated subclass can narrow it back:
  // readers compare by string and the wire sends a string either way.
  readonly code: string = 'file_storage_not_found';

  constructor(message: string) {
    super(message);
    this.name = 'FileStorageNotFoundError';
  }
}

/**
 * A Project the server FOUND with no prepared portable identity record —
 * distinct from a removed Project, which is a plain
 * {@link FileStorageNotFoundError}. A subclass (not a message variant) so the
 * identity route answers the two differently while every existing
 * `instanceof FileStorageNotFoundError` catch keeps working. The wire code is
 * the shared {@link PROJECT_IDENTITY_NOT_PREPARED_CODE} seam constant.
 */
export class ProjectIdentityNotPreparedError extends FileStorageNotFoundError {
  override readonly code: ProjectIdentityNotPreparedCode =
    PROJECT_IDENTITY_NOT_PREPARED_CODE;

  constructor(message: string) {
    super(message);
    this.name = 'ProjectIdentityNotPreparedError';
  }
}

/**
 * The Project itself is not stored here (no record, or an emptied one). A
 * subclass, not a message variant, so a route can answer "no such Project"
 * (#4855). It keeps the inherited `file_storage_not_found` code, which
 * storage readers and the identity route already branch on, so every
 * existing `instanceof` catch and code check reads it exactly as before.
 */
export class ProjectNotFoundError extends FileStorageNotFoundError {
  constructor(projectSlug: string) {
    super(`Project '${projectSlug}' not found`);
    this.name = 'ProjectNotFoundError';
  }
}

export class FileStorageUnavailableError extends Error {
  readonly code = 'file_storage_unavailable';

  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'FileStorageUnavailableError';
  }
}

export interface StoredFileRevision<T> {
  readonly value: T;
  replace(next: T): Promise<void>;
  remove(): Promise<void>;
}

export interface ProjectStoredFileRevision<T> extends StoredFileRevision<T> {
  createLayout(layoutSlug: string, value: unknown): Promise<void>;
  /** Server-only read admission under the existing Project mutation owner. */
  withCurrentRead?<R>(operation: (value: T) => Promise<R>): Promise<R>;
  /** Atomically replace this Project's manifest under this exact Project revision. */
  replaceManifest?(
    expected: unknown,
    next: unknown,
    assertCurrent?: () => void,
  ): Promise<void>;
}

export interface ProjectFileTransactionFaults {
  afterLockAcquired?: (projectSlug: string) => Promise<void> | void;
  afterPublish?: (path: string) => void;
  afterRemoveCommit?: (path: string) => void;
  afterProjectCreatePrepared?: (projectSlug: string) => Promise<void> | void;
  afterProjectCreateCommit?: (path: string) => void;
  documents?: ProjectDocumentTransactionFaults;
}

type Parser<T> = (value: unknown) => T;
type ListParser<T> = (value: unknown) => T[];
interface RevisionOptions {
  projectRevision?: boolean;
  /** The error a missing file reads as; a plain not-found by default. */
  missing?: () => FileStorageNotFoundError;
  requiredProjectFingerprint?: string;
}

function fingerprint(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function readFingerprint(path: string): string | null {
  try {
    return fingerprint(readFileSync(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function assertTransactionSegment(kind: string, value: string): void {
  if (!isSafePathSegment(value) || value === '.') {
    throw new Error(`${kind} must be a safe path segment`);
  }
}

function isStorageOutcomeError(error: unknown): boolean {
  return (
    error instanceof FileStorageConflictError ||
    error instanceof FileStorageNotFoundError ||
    error instanceof FileStorageUnavailableError
  );
}

/**
 * One project-scoped mutation authority. Its lock lives outside the deletable
 * project tree, so Project deletion and every nested Layout/record mutation
 * share an exact cross-process ordering boundary.
 */
export class ProjectFileTransactions {
  readonly #coordinationRoot: string;

  constructor(
    private readonly projectHomeDir: string,
    private readonly faults: ProjectFileTransactionFaults = {},
    private readonly validateProject?: (value: unknown) => unknown,
  ) {
    this.#coordinationRoot = join(projectHomeDir, '.storage-transactions');
  }

  projectDirectory(projectSlug: string): string {
    assertTransactionSegment('project slug', projectSlug);
    return join(this.projectHomeDir, 'projects', projectSlug);
  }

  projectPath(projectSlug: string): string {
    return join(this.projectDirectory(projectSlug), 'project.json');
  }

  layoutPath(projectSlug: string, layoutSlug: string): string {
    assertTransactionSegment('layout slug', layoutSlug);
    return join(
      this.projectDirectory(projectSlug),
      'layouts',
      `${layoutSlug}.json`,
    );
  }

  readProject<T>(
    projectSlug: string,
    parse: Parser<T>,
  ): ProjectStoredFileRevision<T> {
    return this.#readRevision(
      projectSlug,
      this.projectPath(projectSlug),
      parse,
      `Project '${projectSlug}' not found`,
      {
        projectRevision: true,
        missing: () => new ProjectNotFoundError(projectSlug),
      },
    ) as ProjectStoredFileRevision<T>;
  }

  readLayout<T>(
    projectSlug: string,
    layoutSlug: string,
    parse: Parser<T>,
  ): StoredFileRevision<T> {
    const project = this.#readValidatedProject(projectSlug);
    return this.#readRevision(
      projectSlug,
      this.layoutPath(projectSlug, layoutSlug),
      parse,
      `Layout '${layoutSlug}' not found in project '${projectSlug}'`,
      { requiredProjectFingerprint: project.fingerprint ?? undefined },
    );
  }

  async createProject(projectSlug: string, value: unknown): Promise<void> {
    await this.#withProjectLock(projectSlug, async () => {
      const path = this.projectPath(projectSlug);
      if (readFingerprint(path) !== null) {
        throw new FileStorageAlreadyExistsError(
          `Project '${projectSlug}' already exists`,
          projectSlug,
        );
      }
      await this.#publish(path, value);
    });
  }

  /** Publish the complete initial Project outside the catalog, then rename once. */
  async createProjectWithManifest(
    projectSlug: string,
    value: unknown,
    manifest: unknown,
  ): Promise<void> {
    const projectValue = structuredClone(value);
    const manifestValue = structuredClone(manifest);
    const destination = this.projectDirectory(projectSlug);
    await this.#withProjectLock(projectSlug, async () => {
      if (existsSync(destination)) {
        throw new FileStorageAlreadyExistsError(
          `Project '${projectSlug}' already exists`,
          projectSlug,
        );
      }
      const staging = join(
        this.#coordinationRoot,
        `initial-project-${randomUUID()}`,
      );
      await mkdir(staging, { mode: 0o700 });
      let published = false;
      try {
        await this.#publish(join(staging, 'project.json'), projectValue);
        await this.#publish(join(staging, 'manifest.json'), manifestValue);
        fsyncDirectorySync(staging);
        await this.faults.afterProjectCreatePrepared?.(projectSlug);
        await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
        await rename(staging, destination);
        published = true;
        fsyncDirectorySync(dirname(destination));
        fsyncDirectorySync(this.#coordinationRoot);
        this.faults.afterProjectCreateCommit?.(destination);
      } catch (error) {
        // A post-rename error cannot make a committed create look safe to replay.
        const projectBytes = JSON.stringify(projectValue, null, 2);
        const manifestBytes = JSON.stringify(manifestValue, null, 2);
        try {
          if (
            readFileSync(join(destination, 'project.json'), 'utf8') ===
              projectBytes &&
            readFileSync(join(destination, 'manifest.json'), 'utf8') ===
              manifestBytes
          ) {
            published = true;
            return;
          }
        } catch {}
        if (isStorageOutcomeError(error)) throw error;
        throw new FileStorageUnavailableError(
          'Project identity publication is unavailable',
          error,
        );
      } finally {
        if (!published) await rm(staging, { recursive: true, force: true });
      }
    });
  }

  async createLayout(
    projectSlug: string,
    layoutSlug: string,
    value: unknown,
  ): Promise<void> {
    const revision = this.readProject(projectSlug, (project) => project);
    await revision.createLayout(layoutSlug, value);
  }

  async deleteLayout<T>(
    projectSlug: string,
    layoutSlug: string,
    updateProject: (value: unknown) => T | undefined,
  ): Promise<void> {
    await this.#withProjectLock(projectSlug, async () => {
      const current = this.#readValidatedProject(projectSlug);
      const path = this.layoutPath(projectSlug, layoutSlug);
      if (readFingerprint(path) === null)
        throw new FileStorageNotFoundError('Layout not found');
      const next = updateProject(current.value);
      if (next === undefined) {
        await this.#remove(path);
        return;
      }
      const projectPath = this.projectPath(projectSlug);
      await this.#publish(projectPath, next);
      try {
        await this.#remove(path);
      } catch (error) {
        await this.#publish(projectPath, current.value);
        throw error;
      }
    });
  }

  async upsertRecord<T extends { id: string; projectId: string }>(
    projectSlug: string,
    expectedProjectId: string,
    path: string,
    record: T,
    parse: ListParser<T>,
  ): Promise<void> {
    await this.#withProjectLock(projectSlug, async () => {
      const project = this.#readValidatedProject(projectSlug);
      if (
        !project.value ||
        typeof project.value !== 'object' ||
        (project.value as { id?: unknown }).id !== expectedProjectId
      ) {
        throw new FileStorageConflictError(
          'Project identity changed before the record could commit',
        );
      }
      this.#assertProjectPath(projectSlug, path);
      await mutateJsonFile<unknown>(path, [], (value) => {
        const records = parse(value);
        const index = records.findIndex((entry) => entry.id === record.id);
        if (index >= 0) records[index] = record;
        else records.push(record);
        return records;
      });
    });
  }

  async deleteRecord<T extends { id: string; projectId: string }>(
    projectSlug: string,
    expectedProjectId: string,
    path: string,
    expected: T,
    parse: ListParser<T>,
  ): Promise<boolean> {
    return this.#withProjectLock(projectSlug, async () => {
      const project = this.#readValidatedProject(projectSlug);
      if (
        !project.value ||
        typeof project.value !== 'object' ||
        (project.value as { id?: unknown }).id !== expectedProjectId
      ) {
        throw new FileStorageConflictError(
          'Project identity changed before the record could be deleted',
        );
      }
      this.#assertProjectPath(projectSlug, path);
      let deleted = false;
      await mutateJsonFile<unknown>(path, [], (value) => {
        const records = parse(value);
        const index = records.findIndex((entry) => entry.id === expected.id);
        if (index < 0) return records;
        if (JSON.stringify(records[index]) !== JSON.stringify(expected)) {
          throw new FileStorageConflictError(
            'Stored record changed before deletion could commit',
          );
        }
        records.splice(index, 1);
        deleted = true;
        return records;
      });
      return deleted;
    });
  }

  #readRevision<T>(
    projectSlug: string,
    path: string,
    parse: Parser<T>,
    missingMessage: string,
    options: RevisionOptions = {},
  ): StoredFileRevision<T> {
    let snapshot: JsonFileSnapshot<unknown>;
    try {
      snapshot = readJsonFileSnapshot<unknown>(path, undefined);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw (
          options.missing?.() ?? new FileStorageNotFoundError(missingMessage)
        );
      }
      throw new FileStorageUnavailableError(
        'Project storage is unavailable',
        error,
      );
    }
    if (snapshot.fingerprint === null) {
      throw options.missing?.() ?? new FileStorageNotFoundError(missingMessage);
    }
    let value: T;
    try {
      if (options.projectRevision) this.validateProject?.(snapshot.value);
      value = parse(snapshot.value);
    } catch (error) {
      throw new FileStorageUnavailableError(
        'Project storage contains an invalid record',
        error,
      );
    }
    const expected = snapshot.fingerprint;
    const admissionValue = options.projectRevision
      ? structuredClone(value)
      : undefined;
    let intent: string | undefined;
    let pending: Promise<void> | undefined;
    let applied = false;

    const runIntent = (nextIntent: string, operation: () => Promise<void>) => {
      if (intent !== undefined && intent !== nextIntent) {
        return Promise.reject(
          new FileStorageConflictError(
            'Stored revision already owns a different transition',
          ),
        );
      }
      intent = nextIntent;
      if (applied) return Promise.resolve();
      if (pending) return pending;
      const attempt = operation()
        .then(() => {
          applied = true;
        })
        .finally(() => {
          pending = undefined;
        });
      pending = attempt;
      return attempt;
    };

    const revision = {
      value,
      ...(options.projectRevision
        ? {
            withCurrentRead: <R>(operation: (current: T) => Promise<R>) =>
              this.#withProjectLock(projectSlug, async () => {
                if (readFingerprint(path) !== expected) {
                  throw new FileStorageConflictError(
                    'Project changed before invocation admission',
                  );
                }
                return operation(structuredClone(admissionValue as T));
              }),
            replaceManifest: (
              expectedManifest: unknown,
              next: unknown,
              assertCurrent?: () => void,
            ) => {
              const manifestPath = join(
                this.projectDirectory(projectSlug),
                'manifest.json',
              );
              const expectedSerialized = JSON.stringify(expectedManifest);
              const ownedExpected = JSON.parse(expectedSerialized) as unknown;
              const serialized = JSON.stringify(next);
              const ownedNext = JSON.parse(serialized) as unknown;
              return runIntent(
                `replace-manifest:${expectedSerialized}:${serialized}`,
                () =>
                  this.#withProjectLock(projectSlug, async () => {
                    if (readFingerprint(path) !== expected) {
                      throw new FileStorageConflictError(
                        'Project changed before the manifest could update',
                      );
                    }
                    let current: unknown;
                    let currentFingerprint: string | null;
                    try {
                      const currentBytes = readFileSync(manifestPath, 'utf8');
                      currentFingerprint = fingerprint(currentBytes);
                      current = JSON.parse(currentBytes);
                    } catch (error) {
                      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                        throw new FileStorageNotFoundError(
                          `Project '${projectSlug}' has no portable identity`,
                        );
                      }
                      throw error;
                    }
                    if (!isDeepStrictEqual(current, ownedExpected)) {
                      throw new FileStorageConflictError(
                        'Project identity changed before the manifest could update',
                      );
                    }
                    if (readFingerprint(manifestPath) !== currentFingerprint) {
                      throw new FileStorageConflictError(
                        'Project identity changed before the manifest could publish',
                      );
                    }
                    assertCurrent?.();
                    if (isDeepStrictEqual(current, ownedNext)) return;
                    await this.#publish(manifestPath, ownedNext, assertCurrent);
                  }),
              );
            },
          }
        : {}),
      replace: (next: T): Promise<void> => {
        const serialized = JSON.stringify(next);
        const ownedNext = JSON.parse(serialized) as T;
        return runIntent(`replace:${serialized}`, () =>
          this.#withProjectLock(projectSlug, async () => {
            if (
              options.requiredProjectFingerprint !== undefined &&
              readFingerprint(this.projectPath(projectSlug)) !==
                options.requiredProjectFingerprint
            ) {
              throw new FileStorageConflictError(
                'Project changed before the stored record could update',
              );
            }
            if (readFingerprint(path) !== expected) {
              throw new FileStorageConflictError(
                'Stored record changed before the update could commit',
              );
            }
            await this.#publish(path, ownedNext);
          }),
        );
      },
      remove: (): Promise<void> =>
        runIntent('remove', () =>
          this.#withProjectLock(projectSlug, async () => {
            if (
              options.requiredProjectFingerprint !== undefined &&
              readFingerprint(this.projectPath(projectSlug)) !==
                options.requiredProjectFingerprint
            ) {
              throw new FileStorageConflictError(
                'Project changed before the stored record could be deleted',
              );
            }
            if (readFingerprint(path) !== expected) {
              throw new FileStorageConflictError(
                'Stored record changed before deletion could commit',
              );
            }
            await this.#remove(path);
          }),
        ),
      ...(options.projectRevision
        ? {
            createLayout: (
              layoutSlug: string,
              next: unknown,
            ): Promise<void> => {
              assertTransactionSegment('layout slug', layoutSlug);
              const serialized = JSON.stringify(next);
              const ownedNext = JSON.parse(serialized) as unknown;
              return runIntent(
                `create-layout:${layoutSlug}:${serialized}`,
                () =>
                  this.#withProjectLock(projectSlug, async () => {
                    if (readFingerprint(path) !== expected) {
                      throw new FileStorageConflictError(
                        'Project changed before the Layout could be created',
                      );
                    }
                    const layoutPath = this.layoutPath(projectSlug, layoutSlug);
                    if (readFingerprint(layoutPath) !== null) {
                      throw new FileStorageConflictError(
                        `Layout '${layoutSlug}' already exists`,
                      );
                    }
                    await this.#publish(layoutPath, ownedNext);
                  }),
              );
            },
          }
        : {}),
    };
    return Object.freeze(revision);
  }

  #readValidatedProject(projectSlug: string): JsonFileSnapshot<unknown> {
    let project: JsonFileSnapshot<unknown>;
    try {
      project = readJsonFileSnapshot<unknown>(
        this.projectPath(projectSlug),
        undefined,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new ProjectNotFoundError(projectSlug);
      }
      throw new FileStorageUnavailableError(
        'Project storage is unavailable',
        error,
      );
    }
    if (project.fingerprint === null) {
      throw new ProjectNotFoundError(projectSlug);
    }
    try {
      this.validateProject?.(project.value);
    } catch (error) {
      throw new FileStorageUnavailableError(
        'Project storage contains an invalid record',
        error,
      );
    }
    return project;
  }

  #assertProjectPath(projectSlug: string, path: string): void {
    const projectRoot = resolve(this.projectDirectory(projectSlug));
    const target = resolve(path);
    const fromProject = relative(projectRoot, target);
    if (
      fromProject === '' ||
      fromProject === '..' ||
      fromProject.startsWith(`..${sep}`) ||
      resolve(projectRoot, fromProject) !== target
    ) {
      throw new FileStorageUnavailableError(
        'Project record path is outside its Project storage root',
      );
    }
  }

  async #publish(
    path: string,
    value: unknown,
    assertCurrent?: () => void,
  ): Promise<void> {
    let admissionRefused = false;
    try {
      await publishJsonFileWithOwnedLock(path, value, {
        assertCurrent: () => {
          try {
            assertCurrent?.();
          } catch (error) {
            admissionRefused = true;
            throw error;
          }
        },
      });
      this.faults.afterPublish?.(path);
    } catch (error) {
      if (admissionRefused) throw error;
      // A rename may have committed before a later durability/fault seam
      // reported failure. Exact bytes are authoritative for this capability.
      const expected = `${JSON.stringify(value, null, 2)}`;
      try {
        if (readFileSync(path, 'utf8') === expected) return;
      } catch {}
      if (isStorageOutcomeError(error)) throw error;
      throw new FileStorageUnavailableError(
        'Project storage publication is unavailable',
        error,
      );
    }
  }

  async #remove(path: string): Promise<void> {
    const projectDirectory = this.#projectDirectoryContaining(path);
    const removingProject = path === join(projectDirectory, 'project.json');
    if (removingProject) {
      const trashRoot = join(this.#coordinationRoot, 'trash');
      await mkdir(trashRoot, { recursive: true, mode: 0o700 });
      const trash = projectTrashPath(this.projectHomeDir, path);
      // Tasks stay, so theirs leaves the folder first.
      await moveTaskRecordings(this.projectHomeDir, projectDirectory);
      try {
        await rename(projectDirectory, trash);
        fsyncDirectorySync(dirname(projectDirectory));
        fsyncDirectorySync(trashRoot);
        this.faults.afterRemoveCommit?.(path);
      } catch (error) {
        if (!existsSync(projectDirectory) && existsSync(trash)) {
          // The rename is the authoritative deletion commit. Trash cleanup is
          // maintenance and must not make an applied delete look retryable.
          // What stays now goes with the deletion's clean-up, or at a start.
          await clearTrashedProject(trash).catch(() => {});
          return;
        }
        throw error;
      }
      await clearTrashedProject(trash).catch(() => {});
      return;
    }

    try {
      await unlink(path);
      fsyncDirectorySync(dirname(path));
      this.faults.afterRemoveCommit?.(path);
    } catch (error) {
      if (!existsSync(path)) return;
      throw error;
    }
  }

  #projectDirectoryContaining(path: string): string {
    const projectsRoot = join(this.projectHomeDir, 'projects');
    const relative = path.slice(projectsRoot.length + 1);
    return join(projectsRoot, relative.split(/[\\/]/, 1)[0] ?? '');
  }

  /**
   * Runs one crash-safe, multi-file transaction over a Project document root
   * (a knowledge namespace's `metadata.json` and `files/`). The root may be a
   * configured directory outside the Project tree.
   *
   * Two locks are held, always in this order: the Project lock, so a document
   * write and Project deletion are ordered; then the root's own identity lock,
   * so two Projects configured onto one directory, or an earlier Station build
   * writing the same root, never interleave. Any journal a crashed writer left
   * in the root is recovered before `body` runs, or the root is refused.
   *
   * Errors keep the knowledge-store contract: lock and I/O failures are
   * `KnowledgeStoreUnavailableError`, a changed read set is
   * `KnowledgeStoreConflictError`, an untrustworthy root or journal is
   * `KnowledgeStoreCorruptionError`, and a `body` rejection passes through
   * unchanged with nothing published.
   *
   * Whoever waited here while the Project was deleted gets
   * `ProjectNotFoundError`, and its folder isn't made again. So does a caller
   * that began with another Project of the same name (`projectId`).
   */
  async mutateDocuments<T>(
    projectSlug: string,
    root: string,
    operation: string,
    body: (files: ProjectDocumentFiles, projectId?: string) => T | Promise<T>,
    projectId?: string,
  ): Promise<T> {
    let release: () => Promise<void>;
    try {
      release = await this.#acquireProjectLock(projectSlug);
    } catch (error) {
      throw new KnowledgeStoreUnavailableError({ cause: error });
    }
    try {
      const current = this.#projectId(projectSlug);
      if (projectId && current && projectId !== current)
        throw new ProjectNotFoundError(projectSlug);
      const documents = new ProjectDocumentRoot(
        root,
        this.projectHomeDir,
        this.faults.documents,
      );
      return await documents.run(operation, (files) => body(files, current));
    } finally {
      await release().catch(() => {});
    }
  }

  /** {@link mutateDocuments} for read-only work; it still repairs a crash. */
  readDocuments<T>(
    projectSlug: string,
    root: string,
    body: (files: ProjectDocumentFiles, projectId?: string) => T | Promise<T>,
    projectId?: string,
  ): Promise<T> {
    return this.mutateDocuments(
      projectSlug,
      root,
      'read-repair',
      body,
      projectId,
    );
  }

  /** `undefined` for a Project whose record can't be read: it is still there. */
  #projectId(projectSlug: string): string | undefined {
    const path = join(
      this.projectHomeDir,
      'projects',
      projectSlug,
      'project.json',
    );
    if (!existsSync(path)) throw new ProjectNotFoundError(projectSlug);
    try {
      const { id } = JSON.parse(readFileSync(path, 'utf8'));
      return typeof id === 'string' ? id : undefined;
    } catch {
      return undefined;
    }
  }

  async #acquireProjectLock(projectSlug: string): Promise<() => Promise<void>> {
    const locksRoot = join(this.#coordinationRoot, 'projects');
    const key = createHash('sha256').update(projectSlug).digest('hex');
    await mkdir(locksRoot, { recursive: true, mode: 0o700 });
    return acquireFileMutationLockAsync(join(locksRoot, `${key}.mutation`));
  }

  async #withProjectLock<T>(
    projectSlug: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    let release: (() => Promise<void>) | undefined;
    try {
      release = await this.#acquireProjectLock(projectSlug);
      await this.faults.afterLockAcquired?.(projectSlug);
      return await operation();
    } catch (error) {
      if (isStorageOutcomeError(error)) throw error;
      throw new FileStorageUnavailableError(
        'Project storage mutation is unavailable',
        error,
      );
    } finally {
      // Releasing ownership is maintenance after the operation outcome is
      // known. It must not turn a committed mutation into a retryable result.
      await release?.().catch(() => {});
    }
  }
}
