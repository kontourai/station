import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectDeletionChannels } from '@kontourai/station-contracts/project-deletion';
import { removeProjectToolServerCredentials } from '@kontourai/station-shared/tool-server-credential-store';
import { emptyProjectTrash } from '../../domain/project-trash.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import {
  deleteBrowserProject,
  hasBrowserData,
} from '../../services/browser/browser-project-deletion.js';
import type { BrowserService } from '../../services/browser/browser-service.js';
import type { DeviceShareStore } from '../../services/devices/device-shares.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import type { KnowledgeService } from '../../services/knowledge/knowledge-service.js';
import type { NotificationService } from '../../services/notifications/notification-service.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import type { RecordedChangesStore } from '../../services/orchestration/recorded-changes-store.js';
import {
  livingProjects,
  ProjectDeletionCleanup,
} from '../../services/projects/project-deletion-cleanup.js';
import { projectStoreSteps } from '../../services/projects/project-deletion-stores.js';
import type { ProjectLibraryUploads } from '../../services/projects/project-library-uploads.js';
import { createProjectMembershipRuntime } from '../../services/projects/project-membership-runtime.js';
import type { ProjectMembershipService } from '../../services/projects/project-membership-service.js';
import type { ProjectRoomAgentModule } from '../../services/projects/project-room-agent-module.js';
import {
  openProjectRoomCoordinatorStore,
  type ProjectRoomCoordinatorStore,
} from '../../services/projects/project-room-coordinator-store.js';
import { projectDeletionBlock } from '../../services/projects/project-room-deletion.js';
import type { ProjectRoomService } from '../../services/projects/project-room-service.js';
import type { ProjectRoomStore } from '../../services/projects/project-room-store.js';
import type { SchedulerService } from '../../services/scheduling/scheduler-service.js';
import type { TerminalSessions } from '../../services/terminal/terminal-sessions.js';
import { readMirrorDeployment } from './project-room-mirror-transport.js';
import { mirrorSetupPath } from './project-room-setup-storage.js';

const COORDINATOR_FILE = 'project-room-coordinator.sqlite';
const MEMBERSHIP_FILE = 'project-membership.sqlite';

/** A part that is opened after the routes. Until then the step is tried later. */
function ready<T>(part: T | undefined, name: string): T {
  if (part === undefined) throw new Error(`${name} is not ready yet`);
  return part;
}

export function composeProjectDeletion(deps: {
  noteWhoIsHere: () => void;
  home: string;
  stationId: () => string;
  /** `STATION_PROJECT_ROOM_MIRROR`, when an operator set the file by hand. */
  mirrorPath?: string;
  rooms: ProjectRoomStore;
  roomService: ProjectRoomService;
  roomAgents: () => ProjectRoomAgentModule | undefined;
  /** `null` when this Station runs no channel coordinator now. */
  coordinator: () => ProjectRoomCoordinatorStore | null | undefined;
  /** `undefined` while this Station runs no terminals. */
  terminals: () =>
    | Pick<TerminalSessions<Request>, 'deleteProject' | 'hasHistory'>
    | undefined;
  /** Who changed what. The entries of its Tasks stay with them. */
  recordedChanges: () => Pick<RecordedChangesStore, 'forget'> | undefined;
  /** Kept in memory while devices can be shared. */
  deviceShares: () => Pick<DeviceShareStore, 'forgetProject'> | undefined;
  /** `undefined` on a hosted Station. */
  library: () => Pick<ProjectLibraryUploads, 'clearDeletedProject'> | undefined;
  /** `undefined` while this Station runs no Browser. */
  browser: () => BrowserService | undefined;
  notifications: () => NotificationService | undefined;
  scheduler: () => Pick<SchedulerService, 'forgetJobs'> | undefined;
  chats: Pick<OrchestrationService, 'forgetCopiedChatsOf'>;
  /** `undefined` while sharing Projects is switched off. */
  membership: ProjectMembershipService | undefined;
  storage: IStorageAdapter;
  knowledge: Pick<KnowledgeService, 'removeIndexes'>;
  stationName: (stationId: string) => string | null | undefined;
  deviceName: (deviceId: string) => string | undefined;
  report: (message: string, meta: object) => void;
}) {
  const here = (localProjectId: string) => ({
    stationId: deps.stationId(),
    localProjectId,
  });
  /**
   * A part that is switched off now may have been on when the Project was
   * used. Its file then still holds what has to go, so it is opened for that.
   * Without a file there is nothing: the part was never used.
   */
  function withCoordinator<T>(
    use: (store: ProjectRoomCoordinatorStore) => T,
  ): T | undefined {
    const store = deps.coordinator();
    if (store !== null) return use(ready(store, 'The channel coordinator'));
    if (!existsSync(join(deps.home, 'security', COORDINATOR_FILE)))
      return undefined;
    const opened = openProjectRoomCoordinatorStore(deps.home);
    try {
      return use(opened.store);
    } finally {
      opened.close();
    }
  }
  function withMembership<T>(
    use: (membership: ProjectMembershipService) => T,
  ): T | undefined {
    if (deps.membership) return use(deps.membership);
    if (!existsSync(join(deps.home, 'security', MEMBERSHIP_FILE)))
      return undefined;
    const opened = createProjectMembershipRuntime(
      deps.home,
      deps.stationId(),
      deps.storage,
    );
    try {
      return use(opened.service);
    } finally {
      opened.close();
    }
  }

  function mirrorSettings() {
    const path = deps.mirrorPath ?? mirrorSetupPath(deps.home);
    if (!existsSync(path)) return undefined;
    const config = readMirrorDeployment(deps.home, path);
    // The Station that only confirms who is alive holds no channels.
    return 'slug' in config ? config : undefined;
  }

  /** The original knows the other Station as a peer, the copy as a device. */
  function stationName(stationId: string): string | null {
    const known = deps.stationName(stationId);
    if (known) return known;
    try {
      const config = mirrorSettings();
      return config?.transfer.sourceStationId === stationId
        ? (deps.deviceName(config.deviceId) ?? null)
        : null;
    } catch {
      return null;
    }
  }

  /** A copy made by hand is named only in its private settings file. */
  function copyByHand(localProjectId: string) {
    const config = mirrorSettings();
    if (!config?.manualMove) return undefined;
    const { transfer } = config;
    if (transfer.sourceLocalProjectId === localProjectId)
      return transfer.targetStationId;
    if (transfer.targetLocalProjectId === localProjectId)
      return transfer.sourceStationId;
    return undefined;
  }

  const cleanup = new ProjectDeletionCleanup(deps.home, {
    steps: [
      {
        // First: until then more of the chats go that the question said stay.
        name: 'deletion of copied chats',
        run: ({ slug, at }) => deps.chats.forgetCopiedChatsOf(slug, at),
      },
      {
        name: 'folder',
        run: ({ id }) => emptyProjectTrash(deps.home, (gone) => gone === id),
      },
      {
        name: 'Library files',
        run: ({ id }) => {
          const library = deps.library();
          if (library) return library.clearDeletedProject(id);
          // A hosted Station has no Library, and never had one.
          return !existsSync(join(deps.home, 'project-library'));
        },
      },
      {
        name: 'search index',
        run: async ({ slug, indexes }) => {
          const names = [...(await livingProjects(deps.home)).keys()];
          await deps.knowledge.removeIndexes(
            indexes ?? [],
            names.some((name) => name.toLowerCase() === slug.toLowerCase()),
          );
        },
      },
      {
        name: 'record of changes',
        run: ({ id }) =>
          ready(deps.recordedChanges(), 'The record of changes').forget({
            project: id,
          }),
      },
      {
        name: 'browser',
        run: ({ id }) => deleteBrowserProject(deps.home, id, deps.browser()),
      },
      {
        name: 'terminals',
        run: ({ id }) => {
          const terminals = deps.terminals();
          if (terminals) return terminals.deleteProject(id);
          const path = join(deps.home, 'terminal-sessions.json');
          return (
            !existsSync(path) ||
            !readFileSync(path, 'utf8').includes(JSON.stringify(id))
          );
        },
      },
      {
        name: 'notifications',
        run: async ({ id }) => {
          await ready(deps.notifications(), 'Notifications').forgetForProject(
            id,
          );
        },
      },
      {
        name: 'schedules',
        run: ({ id, jobIds = [] }) =>
          ready(deps.scheduler(), 'The scheduler').forgetJobs(id, jobIds),
      },
      ...projectStoreSteps(deps),
      {
        name: 'channels',
        run: async ({ id }) => {
          const agents = ready(deps.roomAgents(), 'Agents in channels');
          const result = await deps.roomService.deleteProject(here(id), {
            forgetRequests: (ids) => agents.forget(ids),
            forgetCoordinator: (project) =>
              withCoordinator((store) => store.deleteProject(project)) ?? true,
            members: (
              withMembership((membership) => membership.everMembers(id)) ?? []
            ).map((person) => ({ kind: 'person', id: person })),
          });
          return result.complete;
        },
      },
      {
        name: 'sign-ins for it alone',
        run: ({ id, slug, by }) =>
          removeProjectToolServerCredentials(deps.home, slug, [
            LOCAL_OPERATOR_PRINCIPAL_ID,
            ...(by ? [by] : []),
            ...(withMembership((membership) => membership.everMembers(id)) ??
              []),
          ]),
      },
      {
        name: 'members',
        // Which still ask who the members were.
        after: ['channels', 'sign-ins for it alone'],
        run: ({ id }) =>
          withMembership((membership) => {
            deps.noteWhoIsHere();
            return membership.deleteProject(id);
          }),
      },
    ],
    report: deps.report,
  });

  return {
    cleanup,
    hasTerminalHistory: async (localProjectId: string) =>
      (await deps.terminals()?.hasHistory(localProjectId)) ?? false,
    hasBrowserData: (localProjectId: string) =>
      hasBrowserData(deps.home, localProjectId),
    /** A correction would change a repository that other people or Stations rely on. */
    repositoryTie(
      localProjectId: string,
      ownerId: string,
    ): 'people' | 'tasks' | 'stations' | undefined {
      const project = here(localProjectId);
      const others = withMembership((membership) =>
        membership.heldByOthers(localProjectId, ownerId),
      );
      if (others) return others;
      if (deps.rooms.copiesOf(project).length) return 'stations';
      // The owner's own messages refer to the stable Project ID.
      return deps.rooms.countOf(project, ownerId).byOtherPeople
        ? 'people'
        : undefined;
    },
    /** What the question before Delete says about channels and people. */
    describe(localProjectId: string, ownerId: string): ProjectDeletionChannels {
      const project = here(localProjectId);
      const { messages, byOtherPeople } = deps.rooms.countOf(project, ownerId);
      const copies = deps.rooms.copiesOf(project);
      let byHand: string | undefined;
      let handKnown = true;
      try {
        byHand = copies.length ? copyByHand(localProjectId) : undefined;
      } catch {
        // Not told apart: a safety copy is then treated as one, and refused.
        handKnown = false;
      }
      const blocked = projectDeletionBlock(
        copies,
        handKnown && byHand !== undefined,
      );
      return {
        messages,
        byOtherPeople,
        agentChats: new Set(deps.rooms.remainsOf(project).sessionIds).size,
        copies: copies.map((copy) => {
          const stationId = copy.stationId ?? byHand;
          return {
            station: stationId ? stationName(stationId) : null,
            goesOn:
              copy.takesOver ||
              copy.here === 'copy' ||
              copy.here === 'moved-away',
          };
        }),
        ...(blocked ? { blocked } : {}),
        losingAccess:
          withMembership((membership) =>
            membership.countMembers(localProjectId, ownerId),
          ) ?? 0,
      };
    },
  };
}
