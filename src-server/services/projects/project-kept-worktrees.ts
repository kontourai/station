import { realpath } from 'node:fs/promises';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { ProjectWorktreesRead } from '@kontourai/station-contracts/workspace-isolation';
import type { EventStore } from '../orchestration/event-store.js';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';
import { createSessionActivityReader } from '../orchestration/session-activity-reader.js';
import { resolveProjectRepositoryForRead } from './git-read-repository.js';
import { readVerifiedWorktrees } from './verified-worktrees.js';
import type { WorktreeOutputSettlementService } from './worktree-output-settlement-service.js';

export function createProjectKeptWorktreeReader(deps: {
  orchestrationService: Pick<
    OrchestrationService,
    | 'listSessionReadModel'
    | 'firstStartedMetadataOfThread'
    | 'canUserReadSession'
  >;
  eventStore: Pick<
    EventStore,
    'conversationTitle' | 'listThreadIdsStartedIn' | 'listRecordedWorktreePaths'
  >;
  settlements: Pick<WorktreeOutputSettlementService, 'read'>;
}) {
  const activity = createSessionActivityReader(deps);

  return async (input: {
    project: { id: string; slug: string; workingDirectory?: string };
    authority: SessionReadAuthority;
    includeUnrecorded: boolean;
  }): Promise<ProjectWorktreesRead> => {
    const { project, authority, includeUnrecorded } = input;
    const rows = await activity.projectWorktrees({
      slug: project.slug,
      authority,
      threadIds: deps.eventStore.listThreadIdsStartedIn(project.id),
      canReadOwner: (id) =>
        deps.orchestrationService.canUserReadSession(id, authority),
    });
    const open = rows.flatMap((row) => {
      const settlement = deps.settlements.read(row.conversationId);
      return settlement?.state === 'settled'
        ? []
        : [{ ...row, discardPending: settlement?.state === 'pending' }];
    });

    // A Project can move while a chat's checkout stays in its original repository.
    // Provisioning records the repository root. Resolve aliases before sharing reads.
    const timeoutMs = 5_000;
    const listings = new Map<
      string,
      ReturnType<typeof readVerifiedWorktrees>
    >();
    const folders = new Map<
      string,
      ReturnType<typeof resolveProjectRepositoryForRead>
    >();
    const list = async (folder: string | undefined) => {
      if (!folder) return [];
      const root = await realpath(folder).catch(() => folder);
      let resolved = folders.get(root);
      if (!resolved) {
        resolved = resolveProjectRepositoryForRead(root, root, { timeoutMs });
        folders.set(root, resolved);
      }
      const repository = await resolved;
      if (!repository.ok) {
        if (repository.state === 'not-a-repository') return [];
        throw new Error('Project repository could not be verified');
      }
      let listing = listings.get(repository.commonDir);
      if (!listing) {
        listing = readVerifiedWorktrees(repository, timeoutMs);
        listings.set(repository.commonDir, listing);
      }
      return listing;
    };
    const current = await list(project.workingDirectory);
    const kept = await Promise.all(
      open.map(async ({ repoPath, ...row }) => {
        const entries = repoPath ? await list(repoPath) : current;
        return {
          ...row,
          folderPresent: entries.some(
            (entry) => !entry.main && entry.path === row.path,
          ),
        };
      }),
    );
    if (!includeUnrecorded || current.length === 0)
      return { kept, unrecorded: [] };

    const recorded = new Set(deps.eventStore.listRecordedWorktreePaths());
    const unrecorded = current.flatMap(({ main, path, branch }) =>
      !main && !recorded.has(path) ? [{ path, branch }] : [],
    );
    return { kept, unrecorded };
  };
}
