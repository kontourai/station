import { basename } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type {
  ProjectWorktreesRead,
  WorktreeCleanupPreservation,
} from '@kontourai/station-contracts/workspace-isolation';
import {
  mapWithConcurrency,
  withinDeadline,
} from '../../utils/bounded-async.js';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import {
  canonicalPathThroughExistingAncestorAsync,
  isCanonicalPathWithin,
  isMissingPathError,
} from '../../utils/path-containment.js';
import type { WorktreeFilesystemBudget } from '../../utils/worktree-fs-budget.js';
import type { EventStore } from '../orchestration/event-store.js';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';
import { createSessionActivityReader } from '../orchestration/session-activity-reader.js';
import {
  type ProjectRepositoryForRead,
  resolveProjectRepositoryForRead,
} from './git-read-repository.js';
import {
  createWorktreePathProbes,
  readVerifiedWorktrees,
  WorktreeListingChangedError,
} from './verified-worktrees.js';
import type { WorktreeOutputSettlementService } from './worktree-output-settlement-service.js';
import { isProvisionedWorktreeName } from './worktree-provisioning-service.js';

type Repository = Extract<ProjectRepositoryForRead, { ok: true }>;
type Project = { id: string; slug: string; repositoryDirectory?: string };
type ReadInput = {
  project: Project;
  authority: SessionReadAuthority;
  purpose: 'list' | 'sizes';
  includeUnrecorded: boolean;
  mayDiscard: boolean;
  /** The caller is a device paired with limited access (RD-1). */
  narrowed: boolean;
};
type Listing = Awaited<ReturnType<typeof readVerifiedWorktrees>>;
type RepositoryRead =
  | {
      state: 'read';
      root: string;
      commonDir: string;
      listing: Listing;
      reused?: true;
    }
  | { state: 'unread'; root: string; commonDir?: string }
  | { state: 'absent'; root: string };
type ReusableListing = {
  folder: string;
  repository: Repository;
  scanRepository: Repository;
  listing: Listing;
};
type RecentScan = {
  work: string;
  expiresAt: number;
  listings: ReadonlyMap<string, ReusableListing>;
};
const READ_TIMEOUT_MS = 5_000;
const SCAN_TIMEOUT_MS = 8_000;
const SCAN_REUSE_MS = 5_000;
const MAX_RECENT_SCANS = 8;
const MAX_REUSABLE_LISTINGS = 8;
const MAX_TASK_CHECKOUT_DIRECTORIES = 4096;
type PathProbes = ReturnType<typeof createWorktreePathProbes>;

async function readListing(
  repository: Repository,
  probes: PathProbes,
  signal: AbortSignal,
): Promise<Listing> {
  try {
    return await readVerifiedWorktrees(
      repository,
      READ_TIMEOUT_MS,
      probes.verify,
      signal,
    );
  } catch (error) {
    if (!(error instanceof WorktreeListingChangedError)) throw error;
    signal.throwIfAborted();
    const retry = await resolveProjectRepositoryForRead(
      repository.top,
      repository.top,
      { timeoutMs: READ_TIMEOUT_MS },
    );
    if (!retry.ok || retry.commonDir !== repository.commonDir) throw error;
    return readVerifiedWorktrees(retry, READ_TIMEOUT_MS, probes.verify, signal);
  }
}

function repositoryReads(
  existingPath: (path: string) => Promise<string | undefined>,
  probes: PathProbes,
  signal: AbortSignal,
) {
  const folders = new Map<string, Promise<RepositoryRead>>();
  const listings = new Map<
    string,
    { repository: Repository; result: Promise<Listing> }
  >();
  const reusable = new Map<string, ReusableListing>();
  const read = async (
    folder: string,
    previous: ReusableListing | undefined,
  ): Promise<RepositoryRead> => {
    const root = await existingPath(folder);
    signal.throwIfAborted();
    if (!root) return { state: 'absent', root: folder };
    if (
      previous?.folder === root &&
      (await previous.repository.unchanged()) &&
      (previous.scanRepository === previous.repository ||
        (await previous.scanRepository.unchanged()))
    ) {
      const { top, commonDir } = previous.repository;
      return {
        state: 'read',
        root: top,
        commonDir,
        listing: previous.listing,
        reused: true,
      };
    }
    signal.throwIfAborted();
    const repository = await resolveProjectRepositoryForRead(root, root, {
      timeoutMs: READ_TIMEOUT_MS,
    });
    if (!repository.ok)
      return {
        state: repository.state === 'not-a-repository' ? 'absent' : 'unread',
        root,
      };
    let listing = listings.get(repository.commonDir);
    if (!listing) {
      listing = { repository, result: readListing(repository, probes, signal) };
      listings.set(repository.commonDir, listing);
    }
    try {
      const result = await listing.result;
      if (
        reusable.size < MAX_REUSABLE_LISTINGS &&
        !result.truncated &&
        !result.unverified.size
      )
        reusable.set(folder, {
          folder: root,
          repository,
          scanRepository: listing.repository,
          listing: result,
        });
      return {
        state: 'read',
        root: repository.top,
        commonDir: repository.commonDir,
        listing: result,
      };
    } catch {
      return {
        state: 'unread',
        root: repository.top,
        commonDir: repository.commonDir,
      };
    }
  };
  const get = (
    folder: string,
    previous?: ReadonlyMap<string, ReusableListing>,
  ) => {
    let result = folders.get(folder);
    if (!result) {
      result = read(folder, previous?.get(folder)).catch(() => ({
        state: 'unread',
        root: folder,
      }));
      folders.set(folder, result);
    }
    return result;
  };
  return { get, reusable };
}

const UNSAFE_COMMAND_CHARACTER = /[^\p{L}\p{M}\p{Nd} ._+@,=~:/-]/u;
const REVIEW_WORKTREE_NAME = /^review-[0-9a-f-]{36}$/u;

export function worktreeRemoveCommand(
  repo: string,
  path: string,
  windows: boolean,
) {
  const paths = repo + path;
  const checked = windows ? paths.replaceAll('\\', '') : paths;
  if (UNSAFE_COMMAND_CHARACTER.test(checked)) return null;
  if (windows) {
    if ([repo, path].some((value) => /^[\\/]{2}/u.test(value))) return null;
    const quote = (value: string) =>
      `"${value.endsWith('\\') ? `${value}.` : value}"`;
    return `git -C ${quote(repo)} worktree remove -- ${quote(path)}`;
  }
  return `git -C '${repo}' worktree remove -- '${path}'`;
}

function folderState(
  recordedPath: string,
  path: string | undefined,
  read: RepositoryRead | undefined,
): ProjectWorktreesRead['kept'][number]['folderState'] {
  if (!read || read.state === 'unread') return 'unread';
  if (read.state === 'absent') return 'not-checked';
  if (
    read.listing.unverified.has(recordedPath) ||
    (path && read.listing.unverified.has(path))
  )
    return 'unread';
  if (
    path &&
    read.listing.entries.some((entry) => !entry.main && entry.path === path)
  )
    return 'present';
  return read.listing.truncated ? 'not-checked' : 'missing';
}

async function checkFolder(
  recordedPath: string,
  path: string | null | undefined,
  read: RepositoryRead | undefined,
  probes: PathProbes,
): Promise<ProjectWorktreesRead['kept'][number]['folderState']> {
  if (path === null) return 'unread';
  const state = folderState(recordedPath, path, read);
  if (state !== 'present' || !path || read?.state !== 'read' || !read.reused)
    return state;
  const check = await probes.verify(path, read.commonDir, true);
  if (check.state === 'unreadable') return 'unread';
  return check.state === 'leads-back' && check.path === path
    ? 'present'
    : 'missing';
}

function cleanupPreservation(kept: WorktreeCleanupPreservation | undefined) {
  return kept
    ? {
        cleanupPreservedReason: kept.reason,
        ...(kept.unsaved ? { cleanupUnsaved: kept.unsaved } : {}),
      }
    : {};
}

export function createProjectKeptWorktreeReader(deps: {
  filesystemBudget: WorktreeFilesystemBudget;
  orchestrationService: Pick<
    OrchestrationService,
    | 'listSessionReadModel'
    | 'firstStartedMetadataOfThread'
    | 'currentConversationSessionId'
    | 'canUserReadSession'
    | 'canUserEndSession'
  >;
  taskCheckoutDirectories: () => readonly string[];
  eventStore: Pick<
    EventStore,
    | 'conversationTitle'
    | 'listWorktreeStartRecords'
    | 'listWorktreeCheckoutDirectories'
  >;
  settlements: Pick<
    WorktreeOutputSettlementService,
    'read' | 'readCleanupPreservation'
  >;
  otherProjectDirectories: (projectId: string) => readonly string[];
  stationDirectories: readonly string[];
  reviewWorkspaceDirectory: string;
}) {
  const probes = createWorktreePathProbes(deps.filesystemBudget);
  const existingPath = (path: string) =>
    probes.realpath(path).catch((error: unknown) => {
      if (isMissingPathError(error)) return undefined;
      throw error;
    });
  const activity = createSessionActivityReader(deps);
  const snapshot = (project: Project, signal: AbortSignal) => ({
    starts: deps.eventStore.listWorktreeStartRecords(project.id),
    listings: repositoryReads(existingPath, probes, signal),
    expiresAt: performance.now() + SCAN_REUSE_MS,
    signal,
    exclusions: undefined as
      | Promise<
          | {
              checkouts: Set<string>;
              directories: string[];
              projects: string[];
              review: string | undefined;
            }
          | undefined
        >
      | undefined,
  });
  const exclusionPaths = async (project: Project, signal: AbortSignal) => {
    const catalog = deps.eventStore.listWorktreeStartRecords();
    const directories = deps.eventStore.listWorktreeCheckoutDirectories();
    if (catalog.truncated || !directories) return undefined;
    const taskDirectories = new Set(deps.taskCheckoutDirectories());
    if (taskDirectories.size > MAX_TASK_CHECKOUT_DIRECTORIES) return undefined;
    const paths = [...new Set(catalog.records.flatMap((row) => row.paths))];
    const resolvePaths = async (values: readonly string[]) =>
      (await mapWithConcurrency(values, 16, existingPath, signal)).filter(
        (path) => path !== undefined,
      );
    const projectFolders = [...deps.otherProjectDirectories(project.id)];
    if (project.repositoryDirectory)
      projectFolders.push(project.repositoryDirectory);
    const [checkouts, projects, review, workingFolders] = await Promise.all([
      resolvePaths(paths),
      resolvePaths(projectFolders),
      existingPath(deps.reviewWorkspaceDirectory),
      mapWithConcurrency(
        [
          ...new Set([
            ...directories,
            ...taskDirectories,
            ...deps.stationDirectories,
          ]),
        ],
        16,
        async (path) =>
          (await existingPath(path)) ??
          canonicalPathThroughExistingAncestorAsync(path, probes, signal),
        signal,
      ),
    ]);
    return {
      checkouts: new Set(checkouts),
      projects,
      review,
      directories: workingFolders,
    };
  };

  const read = async (
    input: ReadInput,
    shared: ReturnType<typeof snapshot>,
    previous: RecentScan | undefined,
    remember: (scan: RecentScan) => void,
  ) => {
    const { project, authority, includeUnrecorded, mayDiscard, narrowed } =
      input;
    const orchestration = deps.orchestrationService;
    const roots = shared.starts.records.map(({ threadId }) => threadId);
    const rows =
      roots.length === 0
        ? []
        : await activity.projectWorktrees({
            project,
            authority,
            threadIds: roots.map((id) =>
              orchestration.currentConversationSessionId(id),
            ),
            canReadOwner: (id) =>
              orchestration.canUserReadSession(id, authority),
          });
    const open = rows.flatMap((row) => {
      const settlement = deps.settlements.read(row.conversationId);
      return settlement?.state === 'settled'
        ? []
        : [{ ...row, discardPending: settlement?.state === 'pending' }];
    });
    // Keep the handoff tied to the work the caller can read now. Access,
    // settlements and active turns are checked independently for each request.
    const work = JSON.stringify(
      open.map(
        ({
          conversationId,
          path,
          repoPath,
          branch,
          lastActivityAt,
          turnRunning,
          discardPending,
        }) => [
          conversationId,
          path,
          repoPath,
          branch,
          lastActivityAt,
          turnRunning,
          discardPending,
        ],
      ),
    );
    const previousListings =
      previous?.work === work && previous.expiresAt > performance.now()
        ? previous.listings
        : undefined;
    const current =
      project.repositoryDirectory &&
      (includeUnrecorded || open.some((row) => !row.repoPath))
        ? await shared.listings.get(
            project.repositoryDirectory,
            previousListings,
          )
        : undefined;
    const repositories = new Map<
      string,
      ProjectWorktreesRead['repositories'][number]
    >();
    const recordListing = (read: RepositoryRead | undefined) => {
      if (!read || read.state === 'absent') return;
      const key = read.commonDir ?? read.root;
      if (!repositories.has(key)) {
        repositories.set(key, {
          path: read.root,
          truncated: read.state === 'read' && read.listing.truncated,
          unread: read.state === 'unread',
        });
      }
    };
    recordListing(current);
    const checked = await mapWithConcurrency(
      open,
      8,
      async ({ repoPath, ...row }) => {
        const read = repoPath
          ? await shared.listings.get(repoPath, previousListings)
          : current;
        recordListing(read);
        shared.signal.throwIfAborted();
        const path = await existingPath(row.path).catch(() => null);
        const state = await checkFolder(row.path, path, read, probes);
        return {
          canonicalPath: state === 'present' ? path : undefined,
          row: {
            ...row,
            ...cleanupPreservation(
              deps.settlements.readCleanupPreservation(row.conversationId),
            ),
            folderState: state,
            canDiscard:
              mayDiscard &&
              orchestration.canUserEndSession(
                row.conversationId,
                authority.userId,
                authority.tenantExecutionContext,
                narrowed,
              ),
          } satisfies ProjectWorktreesRead['kept'][number],
        };
      },
      shared.signal,
    );
    let unrecordedLimited = false;
    let unrecorded: ProjectWorktreesRead['unrecorded'] = [];
    if (includeUnrecorded && current?.state === 'read') {
      shared.exclusions ??= exclusionPaths(project, shared.signal).catch(
        () => undefined,
      );
      const excluded = await shared.exclusions;
      if (!excluded) unrecordedLimited = true;
      else {
        unrecorded = current.listing.entries.flatMap(
          ({ main, path, branch }) =>
            main ||
            path === current.root ||
            excluded.checkouts.has(path) ||
            excluded.directories.some((cwd) =>
              isCanonicalPathWithin(path, cwd),
            ) ||
            excluded.projects.some(
              (projectPath) =>
                isCanonicalPathWithin(path, projectPath) ||
                isCanonicalPathWithin(projectPath, path),
            ) ||
            REVIEW_WORKTREE_NAME.test(basename(path)) ||
            (excluded.review && isCanonicalPathWithin(excluded.review, path)) ||
            isProvisionedWorktreeName(basename(path)) ||
            (branch && isProvisionedWorktreeName(basename(branch)))
              ? []
              : [
                  {
                    path,
                    branch,
                    folderName: basename(path),
                    removeCommand: worktreeRemoveCommand(
                      current.root,
                      path,
                      process.platform === 'win32',
                    ),
                  },
                ],
        );
      }
    }
    shared.signal.throwIfAborted();
    // Negative observations can recover between requests. Share a complete
    // positive scan with the next size request, whose folder probes are fresh.
    if (
      input.purpose === 'list' &&
      checked.length > 0 &&
      checked.every(({ canonicalPath }) => canonicalPath !== undefined) &&
      shared.listings.reusable.size > 0 &&
      shared.expiresAt > performance.now()
    ) {
      remember({
        work,
        expiresAt: shared.expiresAt,
        listings: shared.listings.reusable,
      });
    }
    const inventory: ProjectWorktreesRead = {
      kept: checked.map(({ row }) => row),
      unrecorded,
      repositories: [...repositories.values()],
      inventoryLimited: shared.starts.truncated,
      ...(unrecordedLimited ? { unrecordedLimited: true } : {}),
    };
    return {
      inventory,
      present: checked.flatMap(({ row, canonicalPath }) =>
        canonicalPath
          ? [
              {
                conversationId: row.conversationId,
                lastActivityAt: row.lastActivityAt,
                turnRunning: row.turnRunning,
                path: canonicalPath,
              },
            ]
          : [],
      ),
    };
  };

  type Answer = Awaited<ReturnType<typeof read>>;
  type Waiter = {
    input: ReadInput;
    resolve: (result: Answer) => void;
    reject: (error: unknown) => void;
    answer: Promise<Answer | undefined>;
    expired: () => boolean;
  };
  const queued = new Map<string, Waiter[]>();
  const recent = new Map<string, RecentScan>();
  const serial = createKeyedSerialQueue();

  return (input: ReadInput, timeoutMs = SCAN_TIMEOUT_MS) => {
    let resolve!: Waiter['resolve'];
    let reject!: Waiter['reject'];
    const promise = new Promise<Answer>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    let expired = false;
    const answer = withinDeadline(promise, timeoutMs, () => {
      expired = true;
      return undefined;
    });
    const { id, slug, repositoryDirectory } = input.project;
    const key = JSON.stringify([id, slug, repositoryDirectory]);
    const waiter = { input, resolve, reject, answer, expired: () => expired };
    const waiting = queued.get(key);
    if (waiting) {
      waiting.push(waiter);
      return answer;
    }
    const batch = [waiter];
    queued.set(key, batch);
    void serial.run(key, async () => {
      const controller = new AbortController();
      try {
        await setImmediate();
        // Readers arriving during a scan wait for the next snapshot.
        queued.delete(key);
        const live = batch.filter((entry) => !entry.expired());
        if (!live.length) return;
        const sizesOnly = live.every(({ input }) => input.purpose === 'sizes');
        const previous = sizesOnly ? recent.get(key) : undefined;
        recent.delete(key);
        const remember = (scan: RecentScan) => {
          recent.set(key, scan);
          if (recent.size > MAX_RECENT_SCANS) {
            const oldest = recent.keys().next().value;
            if (oldest !== undefined) recent.delete(oldest);
          }
        };
        const shared = Promise.resolve().then(() =>
          snapshot(input.project, controller.signal),
        );
        for (const entry of live) {
          void shared
            .then((value) => read(entry.input, value, previous, remember))
            .then(entry.resolve, entry.reject);
        }
        await Promise.allSettled(live.map((entry) => entry.answer));
      } finally {
        controller.abort();
      }
    });
    return answer;
  };
}
