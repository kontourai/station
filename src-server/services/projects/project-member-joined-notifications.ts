import { createHash } from 'node:crypto';
import type { NotificationEnvelopeV1 } from '@kontourai/station-contracts/notification';
import { principalIdMatchesKind } from '@kontourai/station-contracts/principal';
import type { NotificationService } from '../notifications/notification-service.js';
import type { ProjectMemberJoined } from './project-membership-service.js';

/** Source and dedupe namespace of a joined Project member. */
const PROJECT_MEMBER_JOINED_SOURCE = 'project-membership';

/**
 * Tells the Project's owner, and whoever sent the invitation, that somebody
 * accepted it: a line in their Inbox and nothing else. It asks for nothing, so
 * it never interrupts, whatever the alerts setting says. The notification
 * service re-checks each reader's membership at delivery.
 */
export async function notifyProjectMemberJoined(
  notificationService: Pick<NotificationService, 'scheduleEnveloped'>,
  event: ProjectMemberJoined,
) {
  const readers = new Set([...event.ownerIds, event.invitedBy.id]);
  readers.delete(event.member.id);
  for (const principalId of readers) {
    // The principal audience addresses people only.
    if (!principalIdMatchesKind(principalId, 'human')) continue;
    const envelope: NotificationEnvelopeV1 = {
      v: 1,
      source: { kind: 'system', subsystem: PROJECT_MEMBER_JOINED_SOURCE },
      audience: {
        kind: 'principal',
        principalId,
        projectId: event.scope.localProjectId,
      },
      urgency: 'info',
      target: {
        kind: 'path',
        path: `/projects/${encodeURIComponent(event.scope.localProjectSlug)}/settings?section=people`,
      },
      interrupt: 'silent',
    };
    await notificationService.scheduleEnveloped(
      PROJECT_MEMBER_JOINED_SOURCE,
      {
        category: 'member-joined',
        title: `${event.member.display} joined ${event.projectName}`,
        body:
          principalId === event.invitedBy.id
            ? 'With an invitation link you sent.'
            : `With an invitation link sent by ${event.invitedBy.display}.`,
        // One record per entry and reader, without either id in it.
        dedupeTag: `${PROJECT_MEMBER_JOINED_SOURCE}:${createHash('sha256')
          .update(JSON.stringify([event.invitationId, principalId]))
          .digest('hex')
          .slice(0, 40)}`,
        metadata: { projectSlug: event.scope.localProjectSlug },
      },
      envelope,
    );
  }
}
