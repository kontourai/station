import { realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { ProjectWorktreesRead } from '@kontourai/station-contracts/workspace-isolation';
import { mapWithConcurrency } from '../../utils/bounded-async.js';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import {
  canonicalPathThroughExistingAncestor,
  isCanonicalPathWithin,
} from '../../utils/path-containment.js';
import type { EventStore } from '../orchestration/event-store.js';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';
import { createSessionActivityReader } from '../orchestration/session-activity-reader.js';
import {
  type ProjectRepositoryForRead,
  resolveProjectRepositoryForRead,
} from './git-read-repository.js';
import {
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
  includeUnrecorded: boolean;
  mayDiscard: boolean;
};
type Listing = Awaited<ReturnType<typeof readVerifiedWorktrees>>;
type RepositoryRead =
  | { state: 'read'; root: string; commonDir: string; listing: Listing }
  | { state: 'unread'; root: string; commonDir?: string }
  | { state: 'absent'; root: string };
const READ_TIMEOUT_MS = 5_000;

async function existingPath(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === 'ENOENT' ||
      (error as NodeJS.ErrnoException).code === 'ENOTDIR'
    )
      return undefined;
    throw error;
  }
}

async function readListing(repository: Repository): Promise<Listing> {
  try {
    return await readVerifiedWorktrees(repository, READ_TIMEOUT_MS);
  } catch (error) {
    if (!(error instanceof WorktreeListingChangedError)) throw error;
    const retry = await resolveProjectRepositoryForRead(
      repository.top,
      repository.top,
      { timeoutMs: READ_TIMEOUT_MS },
    );
    if (!retry.ok || retry.commonDir !== repository.commonDir) throw error;
    return readVerifiedWorktrees(retry, READ_TIMEOUT_MS);
  }
}

function repositoryReads() {
  const folders = new Map<string, Promise<RepositoryRead>>();
  const listings = new Map<string, Promise<Listing>>();
  const read = async (folder: string): Promise<RepositoryRead> => {
    const root = await existingPath(folder);
    if (!root) return { state: 'absent', root: folder };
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
      listing = readListing(repository);
      listings.set(repository.commonDir, listing);
    }
    try {
      return {
        state: 'read',
        root: repository.top,
        commonDir: repository.commonDir,
        listing: await listing,
      };
    } catch {
      return {
        state: 'unread',
        root: repository.top,
        commonDir: repository.commonDir,
      };
    }
  };
  return (folder: string) => {
    let result = folders.get(folder);
    if (!result) {
      result = read(folder).catch(() => ({ state: 'unread', root: folder }));
      folders.set(folder, result);
    }
    return result;
  };
}

const UNSAFE_COMMAND_CHARACTER = /[^\p{L}\p{M}\p{Nd} ._+@,=~:/-]/u;
const REVIEW_WORKTREE_NAME = /^review-[0-9a-f-]{36}$/u;

function worktreeRemoveCommand(repo: string, path: string, windows: boolean) {
  const paths = repo + path;
  const checked = windows ? paths.replaceAll('\\', '') : paths;
  if (UNSAFE_COMMAND_CHARACTER.test(checked)) return null;
  return `git -C '${repo}' worktree remove -- '${path}'`;
}

function folderState(
  path: string | undefined,
  read: RepositoryRead | undefined,
): ProjectWorktreesRead['kept'][number]['folderState'] {
  if (!read || read.state === 'unread') return 'unread';
  if (read.state === 'absent') return 'not-checked';
  if (
    path &&
    read.listing.entries.some((entry) => !entry.main && entry.path === path)
  )
    return 'present';
  return read.listing.truncated ? 'not-checked' : 'missing';
}

export function createProjectKeptWorktreeReader(deps: {
  orchestrationService: Pick<
    OrchestrationService,
    | 'listSessionReadModel'
    | 'firstStartedMetadataOfThread'
    | 'currentConversationSessionId'
    | 'canUserReadSession'
    | 'canUserMutateSession'
  >;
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
  const activity = createSessionActivityReader(deps);
  const snapshot = (project: Project) => ({
    starts: deps.eventStore.listWorktreeStartRecords(project.id),
    listings: repositoryReads(),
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
  const exclusionPaths = async (project: Project) => {
    const catalog = deps.eventStore.listWorktreeStartRecords();
    const directories = deps.eventStore.listWorktreeCheckoutDirectories();
    if (catalog.truncated || !directories) return undefined;
    const paths = [...new Set(catalog.records.flatMap((row) => row.paths))];
    const resolvePaths = async (values: readonly string[]) =>
      (await mapWithConcurrency(values, 16, existingPath)).filter(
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
        [...new Set([...directories, ...deps.stationDirectories])],
        16,
        async (path) =>
          (await existingPath(path)) ??
          canonicalPathThroughExistingAncestor(path),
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
  ): Promise<ProjectWorktreesRead> => {
    const { project, authority, includeUnrecorded, mayDiscard } = input;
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
    const current =
      project.repositoryDirectory &&
      (includeUnrecorded || open.some((row) => !row.repoPath))
        ? await shared.listings(project.repositoryDirectory)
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
    const kept = await mapWithConcurrency(
      open,
      8,
      async ({ repoPath, ...row }) => {
        const read = repoPath ? await shared.listings(repoPath) : current;
        recordListing(read);
        const state = await existingPath(row.path).then(
          (path) => folderState(path, read),
          () => 'unread' as const,
        );
        return {
          ...row,
          cleanupPreservedReason: deps.settlements.readCleanupPreservation(
            row.conversationId,
          ),
          folderState: state,
          canDiscard:
            mayDiscard &&
            orchestration.canUserMutateSession(
              row.conversationId,
              authority.userId,
              authority.tenantExecutionContext,
            ),
        };
      },
    );
    let unrecordedLimited = false;
    let unrecorded: ProjectWorktreesRead['unrecorded'] = [];
    if (includeUnrecorded && current?.state === 'read') {
      shared.exclusions ??= exclusionPaths(project).catch(() => undefined);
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
    return {
      kept,
      unrecorded,
      repositories: [...repositories.values()],
      inventoryLimited: shared.starts.truncated,
      ...(unrecordedLimited ? { unrecordedLimited: true } : {}),
    };
  };

  type Waiter = {
    input: ReadInput;
    resolve: (result: ProjectWorktreesRead) => void;
    reject: (error: unknown) => void;
  };
  const queued = new Map<string, Waiter[]>();
  const serial = createKeyedSerialQueue();

  return (input: ReadInput): Promise<ProjectWorktreesRead> =>
    new Promise((resolve, reject) => {
      const { id, slug, repositoryDirectory } = input.project;
      const key = JSON.stringify([id, slug, repositoryDirectory]);
      const waiter = { input, resolve, reject };
      const waiting = queued.get(key);
      if (waiting) {
        waiting.push(waiter);
        return;
      }
      const batch = [waiter];
      queued.set(key, batch);
      void serial.run(key, async () => {
        await setImmediate();
        // Readers arriving during a scan wait for the next snapshot.
        queued.delete(key);
        const shared = Promise.resolve().then(() => snapshot(input.project));
        await Promise.all(
          batch.map(({ input, resolve, reject }) =>
            shared.then((value) => read(input, value)).then(resolve, reject),
          ),
        );
      });
    });
}
