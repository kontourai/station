import { realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { ProjectWorktreesRead } from '@kontourai/station-contracts/workspace-isolation';
import { mapWithConcurrency } from '../../utils/bounded-async.js';
import { isCanonicalPathWithin } from '../../utils/path-containment.js';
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

/** The Station host's shell interprets the command, regardless of the client OS. */
function worktreeRemoveCommand(repo: string, path: string, windows: boolean) {
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(repo + path)) return null;
  const quote = (value: string) =>
    `'${windows ? value.replace(/['‘’‚‛]/gu, '$&$&') : value.replaceAll("'", "'\\''")}'`;
  return `git -C ${quote(repo)} worktree remove -- ${quote(path)}`;
}

function folderState(
  path: string | undefined,
  read: RepositoryRead | undefined,
): ProjectWorktreesRead['kept'][number]['folderState'] {
  if (!read || read.state === 'unread') return 'unread';
  if (read.state === 'absent') return 'missing';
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
    | 'successorConversationId'
    | 'canUserReadSession'
    | 'canUserMutateSession'
  >;
  eventStore: Pick<
    EventStore,
    'conversationTitle' | 'listWorktreeStartRecords'
  >;
  settlements: Pick<WorktreeOutputSettlementService, 'read'>;
  otherProjectDirectories: (projectId: string) => readonly string[];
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
              projects: string[];
              review: string | undefined;
            }
          | undefined
        >
      | undefined,
    readers: 0,
  });
  // Share the physical snapshot only. Each request folds and authorizes its own rows.
  const inFlight = new Map<string, ReturnType<typeof snapshot>>();
  const exclusionPaths = async (projectId: string) => {
    const catalog = deps.eventStore.listWorktreeStartRecords();
    if (catalog.truncated) return undefined;
    const paths = [...new Set(catalog.records.flatMap((row) => row.paths))];
    const resolvePaths = async (values: readonly string[]) =>
      (await mapWithConcurrency(values, 16, existingPath)).filter(
        (path) => path !== undefined,
      );
    const [checkouts, projects, review] = await Promise.all([
      resolvePaths(paths),
      resolvePaths(deps.otherProjectDirectories(projectId)),
      existingPath(deps.reviewWorkspaceDirectory),
    ]);
    return { checkouts: new Set(checkouts), projects, review };
  };

  return async (input: {
    project: Project;
    authority: SessionReadAuthority;
    includeUnrecorded: boolean;
    mayDiscard: boolean;
  }): Promise<ProjectWorktreesRead> => {
    const { project, authority, includeUnrecorded, mayDiscard } = input;
    const key = JSON.stringify([
      project.id,
      project.slug,
      project.repositoryDirectory,
    ]);
    let shared = inFlight.get(key);
    if (!shared) {
      shared = snapshot(project);
      inFlight.set(key, shared);
    }
    ++shared.readers;
    try {
      const orchestration = deps.orchestrationService;
      const roots = new Set(
        shared.starts.records.map(
          ({ threadId }) =>
            orchestration.successorConversationId(threadId) ?? threadId,
        ),
      );
      const rows =
        roots.size === 0
          ? []
          : await activity.projectWorktrees({
              project,
              authority,
              threadIds: [...roots].map((id) =>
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
      let inventoryLimited = shared.starts.truncated;
      let unrecorded: ProjectWorktreesRead['unrecorded'] = [];
      if (includeUnrecorded && current?.state === 'read') {
        shared.exclusions ??= exclusionPaths(project.id).catch(() => undefined);
        const excluded = await shared.exclusions;
        if (!excluded) inventoryLimited = true;
        else {
          unrecorded = current.listing.entries.flatMap(
            ({ main, path, branch }) =>
              main ||
              path === current.root ||
              excluded.checkouts.has(path) ||
              excluded.projects.some((projectPath) =>
                isCanonicalPathWithin(path, projectPath),
              ) ||
              (excluded.review &&
                isCanonicalPathWithin(excluded.review, path)) ||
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
        inventoryLimited,
      };
    } finally {
      if (--shared.readers === 0) inFlight.delete(key);
    }
  };
}
