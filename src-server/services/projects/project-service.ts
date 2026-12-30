import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readdir, rmdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { BUILTIN_KNOWLEDGE_NAMESPACES } from '@kontourai/station-contracts/knowledge';
import {
  DEFAULT_PROJECT_COORDINATOR_EFFORT,
  nextAvailableProjectSlug,
  PROJECT_BRIEF_RECORD_FIELDS,
  PROJECT_ICON_PROBLEM_MESSAGES,
  type ProjectConfig,
  type ProjectMetadata,
  projectIconProblem,
} from '@kontourai/station-contracts/project';
import {
  PROJECT_CHAT_DEFAULT_RECORD_FIELDS,
  type ProjectChatDefaultRecordField,
} from '@kontourai/station-contracts/project-chat-defaults';
import {
  type ProjectPortableIdentity,
  selectPrimaryResource,
} from '@kontourai/station-contracts/project-identity';
import {
  PROJECT_OVERRIDE_RECORD_FIELDS,
  type ProjectOverrideRecordField,
} from '@kontourai/station-contracts/project-settings-overrides';
import {
  resolveWorkspaceIsolationMode,
  type WorkspaceIsolationMode,
} from '@kontourai/station-contracts/workspace-isolation';
import {
  projectUpdatesWithoutLockedFields,
  withoutLockedProjectOverrides,
} from '../../domain/managed-settings.js';
import {
  FileStorageAlreadyExistsError,
  FileStorageUnavailableError,
  type ProjectStoredFileRevision,
} from '../../domain/project-file-transactions.js';
import { parseProjectPortableIdentity } from '../../domain/project-identity-record.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import {
  projectManifestBackfills,
  projectOps,
} from '../../telemetry/metrics.js';
import { execGit } from '../../utils/git-exec.js';
import { createLogger } from '../../utils/logger.js';
import { expandTilde, resolveHomeDir } from '../../utils/paths.js';
import {
  ProjectRepositoryRefusedError,
  requireProjectRepository,
} from './git-read-repository.js';
import type { ProjectManifestStore } from './project-manifest-store.js';
import type { ProjectPlaces } from './project-places.js';
import type { ProjectShortNames } from './project-short-names.js';

const logger = createLogger({ name: 'project-service' });

export class ProjectWorktreeDirectoryError extends Error {
  readonly code = 'project_worktree_directory_invalid';

  constructor(
    readonly projectSlug: string,
    readonly workingDirectory: string | undefined,
    readonly reason:
      | 'missing'
      | 'not-directory'
      | 'not-git-worktree'
      | 'unreachable',
  ) {
    const directory = workingDirectory
      ? `'${workingDirectory}'`
      : 'an empty path';
    const detail =
      reason === 'missing'
        ? 'does not exist'
        : reason === 'not-directory'
          ? 'is not a directory'
          : reason === 'unreachable'
            ? 'did not respond to a filesystem check in time (unreachable or stalled mount?)'
            : 'is not inside a Git working tree';
    super(
      `Project '${projectSlug}' cannot use worktree isolation: configured working directory ${directory} ${detail}. Choose a Git repository directory or switch workspace isolation to shared.`,
    );
    this.name = 'ProjectWorktreeDirectoryError';
  }
}

/**
 * Whole-check deadline. This validation sits on the create/update request and
 * send paths, where a stalled network mount must produce a bounded, truthful
 * refusal instead of a hung request. The probe itself runs in a killable git
 * subprocess (see checkWorktreeDirectory); this outer deadline bounds the
 * caller even when the child cannot be reaped (uninterruptible-sleep mounts).
 */
const WORKTREE_DIRECTORY_CHECK_TIMEOUT_MS = 5_000;

/**
 * Race `check` against the deadline. A timed-out probe cannot be cancelled
 * (fs has no abort), so the loser is left to settle in the background with
 * its rejection consumed.
 */
export async function raceWorktreeDirectoryCheck<T>(
  check: Promise<T>,
  projectSlug: string,
  workingDirectory: string | undefined,
  timeoutMs: number = WORKTREE_DIRECTORY_CHECK_TIMEOUT_MS,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      check,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new ProjectWorktreeDirectoryError(
                projectSlug,
                workingDirectory,
                'unreachable',
              ),
            ),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    check.catch(() => undefined);
  }
}

/** Validate the persisted-directory precondition before worktree provisioning. */
/**
 * A `PUT /projects/:slug` body, as `updateProject` accepts it.
 *
 * The settings-override fields additionally accept `null`, which DROPS the
 * override (#2144 slice 2). Null is not a stored value for any of them —
 * `projectSchema` has no null — so "clear this" needs a spelling that is not
 * "store this", and `undefined` cannot be it: a spread merge cannot tell an
 * absent key from one the caller explicitly left out.
 */
export type ProjectUpdate = Partial<
  Omit<
    ProjectConfig,
    | 'id'
    | 'slug'
    | 'createdAt'
    | ProjectOverrideRecordField
    | ProjectChatDefaultRecordField
    | 'defaultAgent'
    | 'icon'
  >
> & {
  [K in ProjectOverrideRecordField | ProjectChatDefaultRecordField]?:
    | ProjectConfig[K]
    | null;
} & {
  defaultAgent?: ProjectConfig['defaultAgent'] | null;
  /** `''` and `null` clear the icon; see {@link withoutClearedIcon}. */
  icon?: string | null;
};

/**
 * `''` and `null` both mean "no icon" on a write: the settings form's None
 * sends `''` (its text field's empty value) and an API caller may send
 * `null`. Neither is stored — a stored `''` is an icon field that says
 * nothing, and `projectSchema` admits no null — so the field is dropped.
 */
function withoutClearedIcon<T extends { icon?: string | null }>(
  record: T,
): Omit<T, 'icon'> & { icon?: string } {
  if (record.icon !== '' && record.icon !== null) {
    return record as Omit<T, 'icon'> & { icon?: string };
  }
  const { icon: _cleared, ...rest } = record;
  return rest;
}

/**
 * A project icon the contracts rule refuses, from a caller that did not go
 * through the routes' schema (which refuses it first, with the same text).
 */
export class ProjectIconRefusedError extends Error {}

/**
 * Applies the contracts icon rule (`projectIconProblem`) to an icon being
 * written. Only a NEW value is checked: `''`/`null` clear the icon, and a
 * value equal to the stored one is not a change, so an unrelated update to a
 * project whose icon predates the rule is not refused for it. The renderer
 * already shows such an icon as none.
 */
function assertWritableProjectIcon(
  icon: string | null | undefined,
  stored?: string,
): void {
  if (icon === undefined || icon === null || icon === '' || icon === stored) {
    return;
  }
  const problem = projectIconProblem(icon);
  if (problem) {
    throw new ProjectIconRefusedError(PROJECT_ICON_PROBLEM_MESSAGES[problem]);
  }
}

/**
 * A `POST /projects` body, as `createProject` accepts it.
 *
 * Carries the same `null`-means-drop allowance as {@link ProjectUpdate}, and
 * for a reason that is not optional: `projectUpdateSchema` IS
 * `projectCreateSchema.partial()`, so the route's validator admits `null` on
 * create whatever this type says. Symmetric types keep the service honest
 * about what the schema already lets through.
 */
export type ProjectCreate = Omit<
  ProjectConfig,
  | 'id'
  | 'createdAt'
  | 'updatedAt'
  | ProjectOverrideRecordField
  | ProjectChatDefaultRecordField
  | 'defaultAgent'
  | 'icon'
> & {
  [K in ProjectOverrideRecordField | ProjectChatDefaultRecordField]?:
    | ProjectConfig[K]
    | null;
} & {
  defaultAgent?: ProjectConfig['defaultAgent'] | null;
  icon?: string | null;
};

/** Raising a Project's new-chat approval mode to full access without the grant. */
export class ProjectFullAccessDefaultRefusal extends Error {
  readonly code = 'approval-full-access-not-granted';
  constructor() {
    super(
      'Starting new chats at full access needs full-access permission. No changes were saved.',
    );
    this.name = 'ProjectFullAccessDefaultRefusal';
  }
}

export async function assertProjectWorktreeDirectory(
  projectSlug: string,
  workingDirectory: string | undefined,
  timeoutMs?: number,
): Promise<void> {
  if (!workingDirectory) {
    throw new ProjectWorktreeDirectoryError(
      projectSlug,
      workingDirectory,
      'missing',
    );
  }
  await raceWorktreeDirectoryCheck(
    checkWorktreeDirectory(projectSlug, workingDirectory, timeoutMs),
    projectSlug,
    workingDirectory,
    timeoutMs,
  );
}

async function checkWorktreeDirectory(
  projectSlug: string,
  workingDirectory: string,
  timeoutMs: number = WORKTREE_DIRECTORY_CHECK_TIMEOUT_MS,
): Promise<void> {
  // The git child is the ONLY thing that touches the configured path: an
  // in-process fs probe against a dead mount parks a libuv threadpool worker
  // forever, and a handful of retries can stall every fs operation the server
  // owns. A subprocess is independently terminable and holds no worker.
  try {
    const { stdout } = await execGit(
      // EXPAND. Project working directories are stored tilde-literal, so
      // `git -C '~/dev/x'` fails with "cannot change to" and gets classified
      // below as reason 'missing' — producing "configured working directory
      // '~/dev/x' does not exist", a false statement about a directory that
      // does exist. Worktree isolation was therefore unavailable for every
      // project created through the UI (archive#3155).
      [
        '-C',
        resolve(expandTilde(workingDirectory)),
        'rev-parse',
        '--is-inside-work-tree',
      ],
      // LC_ALL pins git's message language so stderr classification below
      // stays stable across host locales.
      { encoding: 'utf8', timeout: timeoutMs, env: { LC_ALL: 'C' } },
    );
    if (stdout.trim() === 'true') {
      // git answered, so the folder is reachable; now the in-process check
      // that the repository it found is the folder's own. A `.git` file in
      // a member-writable folder can name any repository on this computer,
      // and worktree isolation would then branch and check THAT one out.
      try {
        const folder = resolve(expandTilde(workingDirectory));
        await requireProjectRepository(folder, folder);
        return;
      } catch (error) {
        if (!(error instanceof ProjectRepositoryRefusedError)) throw error;
      }
    }
    throw new ProjectWorktreeDirectoryError(
      projectSlug,
      workingDirectory,
      'not-git-worktree',
    );
  } catch (error) {
    if (error instanceof ProjectWorktreeDirectoryError) throw error;
    const failure = error as {
      killed?: boolean;
      signal?: string | null;
      stderr?: unknown;
    };
    if (failure.killed === true || failure.signal != null) {
      throw new ProjectWorktreeDirectoryError(
        projectSlug,
        workingDirectory,
        'unreachable',
      );
    }
    const stderr = typeof failure.stderr === 'string' ? failure.stderr : '';
    if (stderr.includes('cannot change to')) {
      throw new ProjectWorktreeDirectoryError(
        projectSlug,
        workingDirectory,
        stderr.includes('Not a directory') ? 'not-directory' : 'missing',
      );
    }
    // Everything else — not a repository, git absent, permission refusals —
    // is "not a usable work tree for this Station".
    throw new ProjectWorktreeDirectoryError(
      projectSlug,
      workingDirectory,
      'not-git-worktree',
    );
  }
}

/** Slugify a project name into a URL/filesystem-safe identifier. */
function slugifyProjectName(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'project'
  );
}

/** Host-owned folder for a project that did not name another path. */
function stationOwnedWorkspaceDirectory(
  slug: string,
  home: string = resolveHomeDir(),
): string {
  return join(home, 'workspaces', slug);
}

/** Stored spelling of {@link stationOwnedWorkspaceDirectory}. */
export function defaultedProjectWorkingDirectory(
  slug: string,
  home: string = resolveHomeDir(),
): string {
  return resolve(expandTilde(stationOwnedWorkspaceDirectory(slug, home)));
}

/** The folder of a Project that names none. */
export interface NewFolder {
  /** Where it is made. Absent: where the last one was. */
  parent?: string;
  /** What an attempt that was cut off had made. */
  folder?: string;
  /** Told its name before it is made. */
  announce?: (folder: string) => void;
}

async function isEmptyFolder(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length === 0;
  } catch {
    return false;
  }
}

export class ProjectService {
  /**
   * `manifests` is optional so a caller that only needs project CRUD (tests,
   * migrations) is not forced to construct a manifest store. Production wires
   * it in `runtime-service-bootstrap.ts`: archive#1499 writes a manifest
   * sidecar for every NEW project so the legacy `workingDirectory`-only path
   * shrinks monotonically instead of persisting as a permanent second mode
   * (`docs/design/portable-project-identity.md` §5, and its archive#1302
   * "designed but dead" precedent).
   */
  /**
   * `stationDefaultWorkspaceIsolation` reads this Station's
   * `AppConfig.defaultWorkspaceIsolation` (#2144 slice 2) so the worktree
   * directory preflights below judge the mode a chat will ACTUALLY start in,
   * not just the one the project record names. Optional, and absent resolves
   * to the shared checkout — which is how every caller behaved before the
   * Station default existed.
   */
  constructor(
    private storageAdapter: IStorageAdapter,
    private manifests?: Pick<ProjectManifestStore, 'ensureProjectManifest'> &
      Partial<
        Pick<
          ProjectManifestStore,
          | 'readRecord'
          | 'manifestPath'
          | 'deriveIdentity'
          | 'completeProjectManifest'
        >
      >,
    private stationDefaultWorkspaceIsolation?: () => Promise<
      WorkspaceIsolationMode | undefined
    >,
    /** Whether something of a deleted Project still names a short name. */
    readonly shortNames?: ProjectShortNames,
    /** Where Station makes a Project's folder. */
    readonly places?: ProjectPlaces,
  ) {}

  /**
   * The mode a new chat in this project would start in — the project's own
   * choice, then this Station's default, then shared. The preflights below
   * are the early, specific "this directory is not a git repository" the
   * person gets at save time instead of a failed chat start; they have to ask
   * the same question `execution-target-resolver.ts` asks, or a project
   * inheriting a Station default of `worktree` skips the check entirely and
   * finds out at the first turn.
   */
  private async effectiveWorkspaceIsolation(
    projectMode: WorkspaceIsolationMode | undefined,
  ): Promise<WorkspaceIsolationMode> {
    return resolveWorkspaceIsolationMode(
      projectMode,
      await this.stationDefaultWorkspaceIsolation?.(),
    );
  }

  /**
   * Effective Station workspace isolation, or a Project's override if a
   * slug is supplied. Read-only.
   */
  async workspaceIsolationFor(slug?: string): Promise<WorkspaceIsolationMode> {
    return this.effectiveWorkspaceIsolation(
      slug === undefined
        ? undefined
        : this.storageAdapter.getProject(slug).defaultWorkspaceIsolation,
    );
  }

  listProjects(): ProjectMetadata[] {
    return this.storageAdapter
      .listProjects()
      .map((project) => this.withRepositoryDisplay(project));
  }

  getProject(slug: string): ProjectConfig {
    return this.withRepositoryDisplay(this.storageAdapter.getProject(slug));
  }

  private readonly repositoryDisplays = new Map<
    string,
    { stamp: string; remote?: string }
  >();

  private withRepositoryDisplay<
    T extends { slug: string; repositorySource?: { canonicalRemote: string } },
  >(project: T): T {
    let stamp = 'absent';
    let key = project.slug;
    try {
      const path = this.manifests?.manifestPath?.(project.slug);
      if (path) {
        key = path;
        try {
          const info = statSync(path);
          stamp = `${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}`;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        const cached = this.repositoryDisplays.get(key);
        if (cached?.stamp === stamp) {
          const remote =
            stamp === 'absent'
              ? project.repositorySource?.canonicalRemote
              : cached.remote;
          return remote ? { ...project, repositoryDisplay: remote } : project;
        }
      }
      const manifest = this.manifests?.readRecord?.(project.slug);
      const primary = manifest
        ? selectPrimaryResource(parseProjectPortableIdentity(manifest).repos)
        : undefined;
      const remote =
        primary?.ok && primary.resource.kind === 'git'
          ? primary.resource.canonicalRemote
          : manifest
            ? undefined
            : project.repositorySource?.canonicalRemote;
      this.rememberRepositoryDisplay(key, stamp, remote);
      return remote ? { ...project, repositoryDisplay: remote } : project;
    } catch {
      if (this.repositoryDisplays.get(key)?.stamp !== stamp) {
        logger.debug('Project repository display unavailable', {
          projectSlug: project.slug,
        });
        this.rememberRepositoryDisplay(key, stamp);
      }
      return project;
    }
  }

  private rememberRepositoryDisplay(
    key: string,
    stamp: string,
    remote?: string,
  ): void {
    if (this.repositoryDisplays.size >= 256)
      this.repositoryDisplays.delete(
        this.repositoryDisplays.keys().next().value!,
      );
    this.repositoryDisplays.set(key, { stamp, remote });
  }

  /**
   * `shortName` says where `config.slug` comes from:
   * - `chosen` (as when absent): somebody asked for this one, so it is refused
   *   while anything of an earlier Project still names it;
   * - `from-name`: it was only made from the name. The name stays, and the
   *   Project gets the next free short name;
   * - `take-back`: somebody brings an earlier Project back, and knows that what
   *   it left will belong to it again.
   *
   * `newFolder` is about a Project that names no folder of its own.
   */
  createProject(
    config: ProjectCreate,
    reservedId?: string,
    shortName: 'chosen' | 'from-name' | 'take-back' = 'chosen',
    newFolder?: NewFolder,
  ): Promise<ProjectConfig> {
    return this.oneAtATime(() =>
      this.create(config, reservedId, shortName, newFolder),
    );
  }

  private creating: Promise<unknown> = Promise.resolve();

  /** So that a second creation sees the name the first one took. */
  private oneAtATime<T>(create: () => Promise<T>): Promise<T> {
    const created = this.creating.then(create);
    this.creating = created.catch(() => undefined);
    return created;
  }

  private async create(
    config: ProjectCreate,
    reservedId: string | undefined,
    shortName: 'chosen' | 'from-name' | 'take-back',
    newFolder: NewFolder = {},
  ): Promise<ProjectConfig> {
    assertWritableProjectIcon(config.icon);
    let made: string | undefined;
    let project: ProjectConfig;
    try {
      // #4517: a project may not choose a setting the managed policy locks.
      project = await this.prepareProjectConfig(
        projectUpdatesWithoutLockedFields(config),
        reservedId,
        shortName,
        {
          ...newFolder,
          announce: (folder) => {
            made = folder;
            newFolder.announce?.(folder);
          },
        },
      );
      await this.publishNewProject(project);
    } catch (error) {
      // Only an empty one, and a saved request looks after its own.
      if (made && !newFolder.announce && !this.worksIn(made))
        await rmdir(made).catch(() => {});
      throw error;
    }
    if (made && newFolder.parent) this.places?.remember(newFolder.parent);
    projectOps.add(1, { operation: 'create' });
    // Readers never see a field a lock hides, the create response included,
    // and every response names the same repository a later read would.
    return this.withRepositoryDisplay(withoutLockedProjectOverrides(project));
  }

  /**
   * Publishes a new Project together with its identity, so that a stop leaves
   * both or neither. Where the identity can't be worked out beforehand, or
   * other files lie in the Project's place, the Project comes first.
   */
  private async publishNewProject(project: ProjectConfig): Promise<void> {
    const publish = this.storageAdapter.createProjectWithIdentity?.bind(
      this.storageAdapter,
    );
    const place = this.manifests?.manifestPath?.(project.slug);
    if (
      this.manifests?.deriveIdentity &&
      publish &&
      !(place && existsSync(dirname(place)))
    ) {
      const derived = await this.manifests
        .deriveIdentity(project)
        .catch(() => undefined);
      if (derived?.ok) {
        await publish(project, derived.identity);
        projectManifestBackfills.add(1, { outcome: 'created' });
        return;
      }
    }
    await this.storageAdapter.createProject(project);
    // The manifest is derived from the project record that was just written,
    // so it is created AFTER the project exists on disk. `ensureProjectManifest`
    // is an exclusive create: if something else got there first, the winner's
    // portable id stands.
    //
    // BEST-EFFORT, deliberately: the project IS created at this point, and the
    // absence of a manifest is the defined compat state (§5 point 1), so a
    // failure here loses nothing. Letting it propagate turned a successful
    // creation into a 400 from the route's catch (and swallowed the create
    // telemetry below) for causes that have nothing to do with the request —
    // one corrupt `<home>/config/project-bindings.json` is read via
    // `hostAliases()` for every git-backed project and would break creating
    // them all; an unreadable sidecar, EACCES, ENOSPC, or a read-only home do
    // the same. The binding store's `onCorruption: 'throw'` is right and stays:
    // a silently-empty read there would turn every bound resource into
    // `unbound`.
    if (this.manifests) {
      try {
        const made = await this.manifests.ensureProjectManifest(project);
        // Not an error to the caller either, but it left no trace at all.
        if (made.outcome === 'unavailable')
          logger.warn(
            'Project was created without an identity; it is prepared once a page needs it',
            { project: project.slug, reason: made.reason },
          );
      } catch (error) {
        projectManifestBackfills.add(1, { outcome: 'failed' });
        logger.warn(
          'Project was created, but writing its manifest sidecar failed; it stays on the working-directory compat path',
          { project: project.slug, error },
        );
      }
    }
  }

  /**
   * Gives a Project the identity it was cut off from. Answers why not, for
   * whoever has to finish it by hand.
   */
  async completeProject(
    slug: string,
  ): Promise<
    | { state: 'complete' | 'completed' }
    | { state: 'incomplete'; reason: string }
  > {
    const result = await this.manifests?.completeProjectManifest?.(
      this.storageAdapter.getProject(slug),
    );
    if (!result || result.outcome === 'existing') return { state: 'complete' };
    return result.outcome === 'unavailable'
      ? { state: 'incomplete', reason: result.reason }
      : { state: 'completed' };
  }

  async createAttachedProject(
    config: Omit<ProjectConfig, 'id' | 'createdAt' | 'updatedAt'>,
    portableIdentity: ProjectPortableIdentity,
  ): Promise<ProjectConfig> {
    const identity = parseProjectPortableIdentity(portableIdentity);
    const create = this.storageAdapter.createProjectWithIdentity?.bind(
      this.storageAdapter,
    );
    if (!create)
      throw new FileStorageUnavailableError(
        'This storage adapter cannot atomically attach a portable Project.',
      );
    const project = await this.oneAtATime(async () => {
      const prepared = await this.prepareProjectConfig(
        config,
        undefined,
        'chosen',
      );
      await create(prepared, identity);
      return prepared;
    });
    projectOps.add(1, { operation: 'create' });
    // Readers never see a field a lock hides, the create response included.
    // Its only caller keeps the id and slug, so no repository label here.
    return withoutLockedProjectOverrides(project);
  }

  /**
   * A Project of this name is there under a numbered short name, because of an
   * earlier one. It is refused like any other name that is taken.
   */
  private refuseSameName(base: string): void {
    const there = (this.shortNames?.projects() ?? []).some((slug) => {
      if (!slug.startsWith(`${base}-`)) return false;
      try {
        const { name } = this.storageAdapter.getProject(slug);
        return slugifyProjectName(name) === base;
      } catch {
        // One that can't be read must not stop every other one.
        return false;
      }
    });
    if (there)
      throw new FileStorageAlreadyExistsError(
        'A Project with this name already exists',
        base,
      );
  }

  private worksIn(folder: string): boolean {
    try {
      return this.storageAdapter
        .listProjects()
        .some(({ workingDirectory }) => workingDirectory === folder);
    } catch {
      return true;
    }
  }

  /** A visible folder; without places to choose from, one in the data folder. */
  private async makeFolder(
    name: string,
    slug: string,
    { parent, folder, announce }: NewFolder = {},
  ): Promise<string> {
    if (this.places) {
      // An attempt that was cut off made it, and it is still empty.
      if (folder && (await isEmptyFolder(folder))) return folder;
      return this.places.claim({ name, parent }, announce);
    }
    const workspace = defaultedProjectWorkingDirectory(slug);
    await mkdir(workspace, { recursive: true });
    return workspace;
  }

  private async prepareProjectConfig(
    config: ProjectCreate,
    reservedId: string | undefined,
    shortName: 'chosen' | 'from-name' | 'take-back',
    newFolder?: NewFolder,
  ): Promise<ProjectConfig> {
    // #2144 slice 2, same rule as `updateProject`: `null` on a
    // settings-override field means "no override", not "store null". The two
    // schemas are one schema — `projectUpdateSchema` IS
    // `projectCreateSchema.partial()` — so create receives the null the
    // route's validator lets through, and `projectSchema`
    // (file-storage-schemas.ts) admits none, which would make a brand-new
    // record unloadable on its first read.
    //
    // Dropped HERE, before anything reads the fields: the worktree preflight
    // below asks what mode this project will resolve to, and `null` is not a
    // mode — passing it through would make "no override" look like a choice
    // to whatever read it next.
    const normalized = withoutClearedIcon({ ...config }) as Omit<
      ProjectConfig,
      'id' | 'createdAt' | 'updatedAt'
    >;
    for (const field of [
      ...PROJECT_OVERRIDE_RECORD_FIELDS,
      ...PROJECT_CHAT_DEFAULT_RECORD_FIELDS,
    ]) {
      if ((config as Record<string, unknown>)[field] === null) {
        delete normalized[field];
      }
    }
    // Rebound, not reassigned: a reassigned parameter keeps its declared
    // (nullable) type, and every read below must see the narrowed one.
    if (config.defaultAgent === null) delete normalized.defaultAgent;
    if (normalized.copyEngineChats === true) delete normalized.copyEngineChats;
    const input = normalized;

    // Derive name from working directory basename if not provided
    let name = input.name;
    if ((!name || name === 'Untitled') && input.workingDirectory) {
      const basename = input.workingDirectory.split('/').filter(Boolean).pop();
      if (basename) {
        name = basename.charAt(0).toUpperCase() + basename.slice(1);
      }
    }
    name = name || input.name;

    // Derive slug from name when the caller omits it — the storage layer
    // requires a slug for the on-disk project path (archive#597).
    let slug = input.slug?.trim();
    if (!slug) {
      const base = slugifyProjectName(name);
      slug =
        (await this.shortNames?.free(base)) ??
        nextAvailableProjectSlug(
          base,
          this.storageAdapter.listProjects().map((project) => project.slug),
        );
    } else if (
      this.shortNames &&
      shortName !== 'take-back' &&
      // A Project that is there is refused by the storage, by its name.
      !this.shortNames.projects().includes(slug)
    ) {
      if (shortName === 'from-name') {
        this.refuseSameName(slug);
        slug = await this.shortNames.free(slug);
      } else await this.shortNames.assertFree(slug);
    }

    const isolation = await this.effectiveWorkspaceIsolation(
      input.defaultWorkspaceIsolation,
    );
    const requestedDirectory = input.workingDirectory?.trim()
      ? resolve(expandTilde(input.workingDirectory.trim()))
      : undefined;
    if (!requestedDirectory) {
      if (isolation === 'worktree') {
        await assertProjectWorktreeDirectory(slug, undefined);
      } else {
        input.workingDirectory = await this.makeFolder(name, slug, newFolder);
      }
    } else if (isolation === 'worktree') {
      await assertProjectWorktreeDirectory(slug, requestedDirectory);
    }

    const now = new Date().toISOString();
    // #5062/#5068: a blank or `null` brief field is no value.
    for (const field of PROJECT_BRIEF_RECORD_FIELDS) {
      const value = (input as Record<string, unknown>)[field];
      if (value === null || (typeof value === 'string' && !value.trim()))
        delete (input as Record<string, unknown>)[field];
    }
    const project: ProjectConfig = {
      coordinatorEffort: DEFAULT_PROJECT_COORDINATOR_EFFORT,
      ...input,
      ...(typeof input.goal === 'string' ? { goal: input.goal.trim() } : {}),
      name,
      slug,
      id: reservedId ?? randomUUID(),
      knowledgeNamespaces: [...BUILTIN_KNOWLEDGE_NAMESPACES],
      createdAt: now,
      updatedAt: now,
    };
    if (project.defaultEnvironment?.kind === 'current') {
      delete project.defaultEnvironment;
    }
    return project;
  }

  async updateProject(
    slug: string,
    requested: ProjectUpdate,
    options: {
      /**
       * The caller's own proof it may raise the Project's new-chat approval
       * mode to full access (`mayGrantFullAccess`, decided by the route).
       * Checked here against the revision this update replaces, so a save
       * that read `never` cannot land after the mode was lowered.
       */
      mayRaiseFullAccessDefault?: boolean;
      rulesAdopted?: boolean;
      rulesDismissed?: boolean;
    } = {},
  ): Promise<ProjectConfig> {
    const revision = this.storageAdapter.projectRevision(slug);
    const existing = revision.value;
    // #4517: a managed lock outranks a project's override of that setting.
    // A hidden field sent back as "no choice" is dropped, so the stored
    // value stays; any other change to it is refused.
    const updates = projectUpdatesWithoutLockedFields(requested, existing);
    if (
      updates.defaultApprovalMode === 'never' &&
      existing.defaultApprovalMode !== 'never' &&
      options.mayRaiseFullAccessDefault !== true
    )
      throw new ProjectFullAccessDefaultRefusal();
    assertWritableProjectIcon(updates.icon, existing.icon);
    // Cleared AFTER the spread, so `''`/`null` also removes a stored icon.
    const updated: ProjectConfig = withoutClearedIcon({
      ...existing,
      ...updates,
      ...(updates.icon !== undefined
        ? { iconDisabled: updates.iconDisabled ?? !updates.icon }
        : {}),
      updatedAt: new Date().toISOString(),
    }) as ProjectConfig;
    // #2144 slice 2: `null` on a settings-override field DROPS the override
    // rather than storing it. Storing it is not an option that merely reads
    // oddly — `projectSchema` (file-storage-schemas.ts) has no null for any
    // of these, so a stored null makes the record unloadable on the next
    // read. Applied after the spread so it also clears a field the existing
    // record carried.
    for (const field of [
      ...PROJECT_OVERRIDE_RECORD_FIELDS,
      ...PROJECT_CHAT_DEFAULT_RECORD_FIELDS,
    ]) {
      if ((updates as Record<string, unknown>)[field] === null) {
        delete updated[field];
      }
    }
    // #5062/#5068: the brief and model fields drop on `null` or blank text.
    for (const field of PROJECT_BRIEF_RECORD_FIELDS) {
      const value = (updates as Record<string, unknown>)[field];
      if (value === null || (typeof value === 'string' && !value.trim()))
        delete updated[field];
    }
    if (typeof updated.goal === 'string') updated.goal = updated.goal.trim();
    if (options.rulesAdopted && updated.instructions) {
      updated.instructionsMigratedAt ??= updated.updatedAt;
      updated.legacyRulesResolution = 'copied';
    } else if (options.rulesDismissed) {
      updated.legacyRulesResolution = 'dismissed';
    }
    if (updates.defaultAgent === null) delete updated.defaultAgent;
    if (updated.copyEngineChats === true) delete updated.copyEngineChats;
    if (updated.defaultEnvironment?.kind === 'current') {
      delete updated.defaultEnvironment;
    }
    // The trigger list gains `null` (#2144 slice 2): dropping the project's
    // own mode is a change of the effective mode exactly as setting it is —
    // the project stops naming one and lands on the Station default, which
    // may be `worktree`. Without it, "use the Station default" was the one
    // edit that could newly require a git repository and never check for one.
    if (
      ('workingDirectory' in updates ||
        updates.defaultWorkspaceIsolation === 'worktree' ||
        updates.defaultWorkspaceIsolation === null) &&
      (await this.effectiveWorkspaceIsolation(
        updated.defaultWorkspaceIsolation,
      )) === 'worktree'
    ) {
      await assertProjectWorktreeDirectory(slug, updated.workingDirectory);
    }
    await revision.replace(updated);
    projectOps.add(1, { operation: 'update' });
    // The response is a read: it hides what `getProject` hides (#4517).
    return this.withRepositoryDisplay(withoutLockedProjectOverrides(updated));
  }

  /**
   * #5069: the one writer of `ProjectConfig.lifecycle` (`undefined` makes the
   * Project active). The ordinary update refuses the field at its route.
   */
  async setProjectLifecycle(
    slug: string,
    lifecycle: ProjectConfig['lifecycle'],
  ): Promise<ProjectConfig> {
    const revision = this.storageAdapter.projectRevision(slug);
    const updated: ProjectConfig = {
      ...revision.value,
      updatedAt: new Date().toISOString(),
    };
    if (lifecycle) updated.lifecycle = lifecycle;
    else delete updated.lifecycle;
    await revision.replace(updated);
    projectOps.add(1, { operation: 'lifecycle' });
    return updated;
  }

  async deleteProject(
    project: string | ProjectStoredFileRevision<ProjectConfig>,
  ): Promise<void> {
    const revision =
      typeof project === 'string'
        ? this.storageAdapter.projectRevision(project)
        : project;
    await revision.remove();
    projectOps.add(1, { operation: 'delete' });
  }

  /**
   * Persists the explicit sidebar order (archive#3315): `order` is the WHOLE
   * project set, and each slug gets `position` = its index.
   *
   * A partial payload is refused, by cardinality and membership against the
   * known set. This is what makes "a stale client cannot silently reorder a
   * partial set it mislabeled as full" a check rather than a hope. Both of the
   * alternatives lose:
   *
   *  - Leaving omitted projects untouched appends them deterministically only
   *    while they have never been positioned. After any earlier full reorder
   *    an omitted project keeps a stale position that collides with a listed
   *    project's new one, and the pair falls through to the name tiebreak — so
   *    a user who dragged `birch` to the top could be shown `alder` there.
   *  - Clearing omitted positions fixes that collision but hands a stale REST
   *    client a bigger weapon: `{order:["birch"]}` would silently discard the
   *    operator's whole hand-made order instead of touching one row.
   *
   * With fullness enforced no project can carry a stale position, because
   * every project is rewritten on every reorder. The UI already sends the full
   * list, so this refuses only callers that were already wrong.
   */
  async reorderProjects(order: readonly string[]): Promise<ProjectMetadata[]> {
    const all = this.storageAdapter.listProjects();
    const known = new Set(all.map((project) => project.slug));
    const unknown = order.filter((slug) => !known.has(slug));
    if (unknown.length > 0) {
      throw new Error(`Unknown project slug '${unknown[0]}'`);
    }
    if (new Set(order).size !== order.length) {
      throw new Error('Project order cannot repeat a slug');
    }
    const listed = new Set(order);
    // Sorted, not in list order: the diagnostic must not change shape with the
    // current positions it is complaining about.
    const missing = all
      .map((project) => project.slug)
      .filter((slug) => !listed.has(slug))
      .sort();
    if (missing.length > 0) {
      throw new Error(
        `Project order must list every project; missing ${missing
          .map((slug) => `'${slug}'`)
          .join(', ')}`,
      );
    }
    const updatedAt = new Date().toISOString();
    for (const [index, slug] of order.entries()) {
      const revision = this.storageAdapter.projectRevision(slug);
      if (revision.value.position === index) continue;
      await revision.replace({
        ...revision.value,
        position: index,
        updatedAt,
      });
    }
    projectOps.add(1, { operation: 'reorder' });
    return this.listProjects();
  }
}
