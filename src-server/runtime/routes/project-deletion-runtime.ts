import { existsSync } from 'node:fs';
import type { ProjectDeletionChannels } from '@kontourai/station-contracts/project-lifecycle';
import type { NotificationService } from '../../services/notifications/notification-service.js';
import { ProjectDeletionCleanup } from '../../services/projects/project-deletion-cleanup.js';
import type { ProjectMembershipService } from '../../services/projects/project-membership-service.js';
import type { ProjectRoomAgentModule } from '../../services/projects/project-room-agent-module.js';
import type { ProjectRoomCoordinatorStore } from '../../services/projects/project-room-coordinator-store.js';
import { projectDeletionBlock } from '../../services/projects/project-room-deletion.js';
import type { ProjectRoomService } from '../../services/projects/project-room-service.js';
import type { ProjectRoomStore } from '../../services/projects/project-room-store.js';
import type { SchedulerService } from '../../services/scheduling/scheduler-service.js';
import { readMirrorDeployment } from './project-room-mirror-transport.js';
import { mirrorSetupPath } from './project-room-setup-storage.js';

/** A part that is opened after the routes. Until then the step is tried later. */
function ready<T>(part: T | undefined, name: string): T {
  if (part === undefined) throw new Error(`${name} is not ready yet`);
  return part;
}

export function composeProjectDeletion(deps: {
  home: string;
  stationId: () => string;
  /** `STATION_PROJECT_ROOM_MIRROR`, when an operator set the file by hand. */
  mirrorPath?: string;
  rooms: ProjectRoomStore;
  roomService: ProjectRoomService;
  roomAgents: () => ProjectRoomAgentModule | undefined;
  /** `null` when this Station runs no channel coordinator. */
  coordinator: () => ProjectRoomCoordinatorStore | null | undefined;
  notifications: () => NotificationService | undefined;
  scheduler: () => Pick<SchedulerService, 'forgetJobs'> | undefined;
  membership: ProjectMembershipService | undefined;
  stationName: (stationId: string) => string | null | undefined;
  report: (message: string, meta: object) => void;
}) {
  const here = (localProjectId: string) => ({
    stationId: deps.stationId(),
    localProjectId,
  });
  const coordinator = () => {
    const store = deps.coordinator();
    return store === null ? null : ready(store, 'The channel coordinator');
  };

  /** A copy made by hand is named only in its private settings file. */
  function copyByHand(localProjectId: string) {
    const path = deps.mirrorPath ?? mirrorSetupPath(deps.home);
    if (!existsSync(path)) return undefined;
    const config = readMirrorDeployment(deps.home, path);
    if (!('manualMove' in config) || !config.manualMove) return undefined;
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
        name: 'notifications',
        run: async ({ id }) => {
          await ready(deps.notifications(), 'Notifications').forgetForProject(
            id,
          );
        },
      },
      {
        name: 'schedules',
        run: ({ jobIds }) =>
          jobIds && ready(deps.scheduler(), 'The scheduler').forgetJobs(jobIds),
      },
      {
        name: 'channels',
        run: async ({ id }) => {
          const agents = ready(deps.roomAgents(), 'Agents in channels');
          const coordinated = coordinator();
          const result = await deps.roomService.deleteProject(here(id), {
            forgetRequests: (ids) => agents.forget(ids),
            forgetCoordinator: (project) => coordinated?.deleteProject(project),
            members: (deps.membership?.everMembers(id) ?? []).map((person) => ({
              kind: 'person',
              id: person,
            })),
          });
          return result.complete;
        },
      },
      {
        name: 'members',
        // The steps before it still ask who the members were.
        afterAll: true,
        run: ({ id }) => deps.membership?.deleteProject(id),
      },
    ],
    // These rebuild whole files, so they wait for a start.
    atNextStart: [
      { name: 'channels', run: () => deps.rooms.eraseLeftovers() },
      {
        name: 'agents in channels',
        run: () =>
          ready(deps.roomAgents(), 'Agents in channels').eraseLeftovers(),
      },
      {
        name: 'channel coordinator',
        run: () => coordinator()?.eraseLeftovers() ?? true,
      },
      {
        name: 'members',
        run: () => deps.membership?.eraseLeftovers() ?? true,
      },
    ],
    report: deps.report,
  });

  return {
    cleanup,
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
            station: (stationId && deps.stationName(stationId)) || null,
            goesOn:
              copy.takesOver ||
              copy.here === 'copy' ||
              copy.here === 'moved-away',
          };
        }),
        ...(blocked ? { blocked } : {}),
        losingAccess:
          deps.membership?.countMembers(localProjectId, ownerId) ?? 0,
      };
    },
  };
}
