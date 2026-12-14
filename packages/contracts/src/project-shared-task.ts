import type {
  ProjectAccessAdministrationView,
  ProjectMembershipScope,
} from './project-membership.js';
import type { TaskStatus } from './task-graph.js';

export const PROJECT_SHARED_TASK_VERSION =
  'station.shared-project-task/v1' as const;
export interface ProjectSharedTaskSummary {
  version: typeof PROJECT_SHARED_TASK_VERSION;
  project: ProjectMembershipScope;
  task: { id: string; title: string; status: TaskStatus; createdAt: string };
  shareId: string;
  sharedAt: string;
}
export interface ProjectSharedTaskHumanMessage {
  actor: { kind: 'human' | 'agent'; label: string };
  sequence: number;
  body: { kind: 'human-message'; text: string };
  digests: { proposal: string; checkpoint: string };
  integrity: 'L0';
}
export type ProjectSharedTaskPublication =
  | { kind: 'shared'; publication: ProjectSharedTaskSummary }
  | {
      kind: 'unshared';
      project: ProjectMembershipScope;
      task: { id: string; createdAt: string };
    };
export interface ProjectSharedTaskPublicationExpectation {
  project: ProjectMembershipScope;
  task: { id: string; createdAt: string };
}
/** Capture only identifiers and revisions, never send the administration view. */
export interface ProjectTaskShareReview {
  title: string;
  actorId: string;
  viewers: { id: string; revision: number }[];
  pendingInvitationIds: string[];
}

export interface ProjectTaskShareExpectation
  extends ProjectSharedTaskPublicationExpectation {
  review?: ProjectTaskShareReview;
}

export function projectTaskShareReview(
  title: string,
  access: ProjectAccessAdministrationView,
): ProjectTaskShareReview {
  return {
    title,
    actorId: access.actingPrincipal.id,
    viewers: access.members
      .filter(
        (member) =>
          member.status === 'active' && member.actions.includes('view'),
      )
      .map(({ principal, revision }) => ({ id: principal.id, revision }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    pendingInvitationIds: access.invitations
      .filter((invite) => invite.status === 'pending')
      .map((invite) => invite.id)
      .sort(),
  };
}

export type ProjectSharedTaskHistory =
  | {
      kind: 'available';
      records: readonly ProjectSharedTaskHumanMessage[];
      checkpoint: {
        throughSeq: number;
        checkpointDigest: string;
        retainedAnchorSeq: number;
        retainedAnchorDigest: string;
      };
      hasMore: boolean;
      nextCursor?: string;
    }
  | {
      kind:
        | 'gap'
        | 'stale'
        | 'invalid-cursor'
        | 'not-found'
        | 'unavailable'
        | 'too-large';
    };
export type ProjectSharedTaskDocument =
  | {
      kind: 'snapshot';
      project: { id: string; slug: string };
      task: { id: string; createdAt: string };
      revision: string;
      text: string;
    }
  | { kind: 'not-found' | 'unavailable' | 'too-large' };

export const PROJECT_SHARED_TASK_PRESENCE_VERSION =
  'station.shared-task-presence/v1' as const;

/** Live, opt-in people other than this reader. Aliases belong to one publication. */
export interface ProjectSharedTaskPresence {
  version: typeof PROJECT_SHARED_TASK_PRESENCE_VERSION;
  shareId: string;
  generation: string;
  canPublish: boolean;
  selfLabel?: string;
  /** Available only to a participating browser with discussion permission. */
  canType?: true;
  people: readonly { key: string; label: string; typing?: true }[];
  /** Returned only on the matching visit's successful show, renewal or typing signal. */
  leaseId?: string;
}

export type ProjectSharedTaskPresenceCommand =
  | { command: 'show'; generation: string; visitId: string }
  | {
      command: 'typing';
      generation: string;
      visitId: string;
      leaseId: string;
      /** Increases per visit. Late activity must never undo a later stop. */
      sequence: number;
      typing: boolean;
    }
  | {
      command: 'renew' | 'hide';
      generation: string;
      visitId: string;
      leaseId: string;
    };
