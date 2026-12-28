import type {
  AttentionItem,
  AttentionPeerRequestReference,
} from './attention.js';
import type { OrchestrationPeerPendingRequest } from './orchestration.js';

export const eventRequestInstance = (eventId: string) => `event:${eventId}`;
export const registryRequestInstance = (id: string) => `registry:${id}`;
export const noticeRequestInstance = (id: string) => `notice:${id}`;
export const pairingRequestInstance = (id: string) => `pairing:${id}`;
export const toolRequestInstance = (id: string) => `tool-request:${id}`;
export const proposedChangeInstance = (id: string) => `proposed-change:${id}`;
export const pluginProposalInstance = (id: string) => `plugin-proposal:${id}`;
export const gateReviewInstance = (id: string, pause?: string) =>
  `gate-review:${id}${pause === undefined ? '' : `:${pause}`}`;
/** Run ids are only unique within a Project, so the Project is part of it. */
export const gateExceptionInstance = (
  project: string,
  run: string,
  gate: string,
  attempt?: number,
) =>
  `gate-exception:${project}:${run}:${gate}${attempt === undefined ? '' : `:${attempt}`}`;

export function peerRequestInstance(
  environmentId: string,
  taskId: string,
  requestId: string,
  opening?: string,
) {
  const key = `peer:${environmentId}:${taskId}:${requestId}`;
  return opening === undefined ? key : `${key}:${opening}`;
}

export function observePeerRequestInstance(
  environmentId: string,
  taskId: string,
  requestId: string,
  observationId: string,
  eventId: string | undefined,
  prior:
    | Pick<
        OrchestrationPeerPendingRequest,
        'id' | 'instanceId' | 'instanceEventId' | 'eventId'
      >
    | null
    | undefined,
): { instanceId: string; instanceEventId?: string | null } {
  // Older minted IDs without a retained event have an unknown exact opening.
  const knownEvent =
    prior?.instanceEventId !== undefined
      ? prior.instanceEventId
      : (prior?.eventId ?? (prior?.instanceId ? undefined : null));
  const sameInstance =
    prior?.id === requestId &&
    (eventId === undefined || knownEvent === null || knownEvent === eventId);
  return {
    instanceId: sameInstance
      ? (prior.instanceId ??
        peerRequestInstance(environmentId, taskId, requestId))
      : peerRequestInstance(environmentId, taskId, requestId, observationId),
    instanceEventId: eventId ?? (sameInstance ? knownEvent : null),
  };
}

export function peerRequestInstanceKey(ref: AttentionPeerRequestReference) {
  return (
    ref.instanceId ??
    peerRequestInstance(ref.environmentId, ref.taskId, ref.requestId)
  );
}

export function requestInstanceKey(item: AttentionItem): string {
  if (item.requestInstanceId) return item.requestInstanceId;
  switch (item.kind) {
    case 'approval':
      return item.requestReference
        ? eventRequestInstance(item.requestReference.requestEventId)
        : noticeRequestInstance(item.source.notificationId);
    case 'review_pending':
    case 'needs_input': {
      if (item.environmentKind === 'peer') {
        const peer = item.peerRequestReference;
        return peer
          ? peerRequestInstance(peer.environmentId, peer.taskId, peer.requestId)
          : item.id;
      }
      const ref =
        item.kind === 'review_pending'
          ? item.requestReference
          : item.inputReference;
      return ref ? eventRequestInstance(ref.requestEventId) : item.id;
    }
    case 'device-pairing':
      return pairingRequestInstance(item.source.requestId);
    case 'tool-request':
      return toolRequestInstance(item.source.requestId);
    case 'proposed-change':
      return proposedChangeInstance(item.source.proposedChangeId);
    case 'plugin-lifecycle-proposal':
      return pluginProposalInstance(item.source.proposalId);
    case 'gate-review':
      return gateReviewInstance(item.source.reviewSessionRef);
    case 'gate-exception':
      return gateExceptionInstance(
        item.source.projectSlug,
        item.source.runId,
        item.source.gateId,
      );
    case 'session-failed':
    case 'setup-incomplete':
    case 'automations-held':
    case 'access-tokens-waiting':
    case 'login-owner':
    case 'device-owner':
    case 'gate-route-back':
    case 'gate-blocked':
    case 'pull-request-feedback':
    case 'automation-stopped':
    case 'task-question':
    case 'follow-up-due':
    case 'notice':
    case 'message-delivery':
      return item.id;
  }
}
