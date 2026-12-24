import { existsSync } from 'node:fs';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { AgentStewardshipStore } from '../agents/agent-stewardship-store.js';
import { DeviceShareStore } from '../devices/device-shares.js';
import { DiscordGatewayConfigurationStore } from '../discord/discord-gateway-config-store.js';
import { forgetProjectImports } from '../knowledge/knowledge-document-import-service.js';
import {
  forgetProjectFactoryRuns,
  hasProjectFactoryRuns,
} from '../open-factory/open-factory-run-service.js';
import { ToolLibraryService } from '../plugins/tool-library-service.js';
import {
  PullRequestFeedbackStore,
  pullRequestFeedbackStorePath,
} from '../pull-requests/pull-request-feedback-store.js';
import { forgetProjectSetups } from './operator-setup-service.js';
import { ProjectBindingsStore } from './project-binding-store.js';
import { forgetProjectChatDefaults } from './project-chat-defaults.js';
import { ProjectCreationService } from './project-creation-service.js';
import type { DeletionNote, DeletionStep } from './project-deletion-cleanup.js';
import { ProjectS3Sources } from './project-s3-sources.js';
import { forgetProjectWorkingConfiguration } from './project-working-configuration.js';
import { ProposedChangeService } from './proposed-change-service.js';

/** Without a file nobody ever used it, and there is nothing in it. */
function withFeedback<T>(
  home: string,
  use: (store: PullRequestFeedbackStore) => T,
): T | undefined {
  const path = pullRequestFeedbackStorePath(home);
  if (!existsSync(path)) return undefined;
  const store = new PullRequestFeedbackStore(path);
  try {
    return use(store);
  } finally {
    store.close();
  }
}

/** The short name of its Project, for each review of a pull request. */
export function reviewedProjects(home: string): string[] {
  return withFeedback(home, (store) => store.reviewedProjects()) ?? [];
}

/** Whether there are reviews, proposed changes or Factory runs of a Project. */
export function hasWorkRecords(
  home: string,
  { id, slug }: { id: string; slug: string },
): boolean {
  const changes = new ProposedChangeService(home);
  return (
    [id, slug].some((projectId) => changes.list({ projectId }).length > 0) ||
    hasProjectFactoryRuns(home, id) ||
    (withFeedback(home, (store) => store.hasReviews(slug)) ?? false)
  );
}

/**
 * Stores in the Station home that keep a Project's settings, names, addresses
 * or texts under its ID. All of them read their file again for every change,
 * so a second instance does no harm, and each is cleaned whether or not its
 * feature is switched on now.
 *
 * A new store that names a Project belongs here, and into
 * `__tests__/helpers/fill-project-stores.ts`.
 */
export function projectStoreSteps({
  home,
  storage,
  deviceShares,
}: {
  home: string;
  storage: IStorageAdapter;
  /** The one that keeps them in memory, while devices can be shared. */
  deviceShares: () => Pick<DeviceShareStore, 'forgetProject'> | undefined;
}): DeletionStep[] {
  /** For records that name the Project by its slug. */
  const dated = ({ id, slug, at }: DeletionNote) => ({
    id,
    slug,
    at: at ?? new Date().toISOString(),
  });
  return [
    {
      name: 'folders on this computer',
      run: ({ id }) => new ProjectBindingsStore(home).forgetProject(id),
    },
    {
      name: 'S3 sources',
      run: ({ id }) => new ProjectS3Sources(home, () => true).forgetProject(id),
    },
    {
      name: 'shared devices',
      run: ({ id }) =>
        (deviceShares() ?? new DeviceShareStore(home)).forgetProject(id),
    },
    {
      name: 'Discord',
      run: ({ slug }) =>
        new DiscordGatewayConfigurationStore(home).forgetProject(slug),
    },
    {
      name: 'agent teams',
      run: ({ id }) => new AgentStewardshipStore(home).forgetProject(id),
    },
    {
      name: 'tools',
      run: ({ id }) => new ToolLibraryService(home).forgetProject(id),
    },
    {
      name: 'working configuration',
      run: ({ id }) => forgetProjectWorkingConfiguration(home, id),
    },
    {
      name: 'setup commands',
      run: ({ id }) => forgetProjectSetups(home, id),
    },
    {
      name: 'originals of imported documents',
      run: ({ id }) => forgetProjectImports(home, id),
    },
    {
      name: 'Factory runs',
      run: ({ id }) => forgetProjectFactoryRuns(home, id),
    },
    {
      name: 'last used models',
      run: ({ id }) => forgetProjectChatDefaults(home, id),
    },
    {
      name: 'proposed changes',
      run: (project) =>
        new ProposedChangeService(home).forgetProject(dated(project)),
    },
    {
      name: 'creation request',
      run: ({ id }) =>
        new ProjectCreationService(home, storage).forgetProject(id),
    },
    {
      name: 'pull request reviews',
      run: (project) =>
        withFeedback(home, (store) => store.forgetProject(dated(project))) ??
        true,
    },
  ];
}
