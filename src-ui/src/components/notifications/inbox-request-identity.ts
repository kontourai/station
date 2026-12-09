import {
  type AttentionItem,
  type AttentionProjection,
  isNeedsYouAttentionItem,
} from '@kontourai/station-contracts/attention';
import {
  BLOCKING_NOTIFICATION_CATEGORIES,
  type Notification,
} from '@kontourai/station-contracts/notification';

export interface InboxRequestIdentity {
  key: string;
  link?: string;
  notificationId?: string;
  exact?: true;
}

function exactKey(threadId: string, requestId: string, eventId: string) {
  return JSON.stringify(['request', threadId, requestId, eventId]);
}

export function attentionRequestIdentity(
  item: AttentionItem,
): InboxRequestIdentity | undefined {
  switch (item.kind) {
    case 'approval': {
      const { notificationId } = item.source;
      const link = `approval:${notificationId}`;
      const ref = item.requestReference;
      return {
        key: ref
          ? exactKey(ref.threadId, ref.requestId, ref.requestEventId)
          : link,
        link,
        notificationId,
        ...(ref ? { exact: true } : {}),
      };
    }
    case 'device-pairing': {
      const key = `device-pairing:${item.source.requestId}`;
      return { key, link: key, notificationId: item.source.notificationId };
    }
    case 'tool-request': {
      const key = `tool-request:${item.source.requestId}`;
      return { key, link: key };
    }
    case 'review_pending':
    case 'needs_input': {
      const peer =
        item.environmentKind === 'peer' ? item.peerRequestReference : undefined;
      if (peer?.threadId && peer.requestEventId) {
        return {
          key: JSON.stringify([
            'peer-request',
            peer.environmentId,
            peer.taskId,
            peer.threadId,
            peer.requestId,
            peer.requestEventId,
          ]),
          exact: true,
        };
      }
      const ref =
        item.environmentKind === 'peer'
          ? undefined
          : item.kind === 'review_pending'
            ? item.requestReference
            : item.inputReference;
      if (ref)
        return {
          key: exactKey(ref.threadId, ref.requestId, ref.requestEventId),
          exact: true,
        };
      return { key: JSON.stringify([item.kind, item.id, item.updatedAt]) };
    }
    case 'proposed-change':
    case 'plugin-lifecycle-proposal':
    case 'gate-review':
    case 'gate-exception':
      return { key: JSON.stringify([item.kind, item.id, item.updatedAt]) };
    case 'session-failed':
    case 'setup-incomplete':
    case 'gate-route-back':
    case 'gate-blocked':
    case 'pull-request-feedback':
      return undefined;
  }
}

export function notificationRequestIdentity(
  { id, source, category, metadata }: Notification,
  mirrors: ReadonlyMap<string, InboxRequestIdentity>,
): InboxRequestIdentity | undefined {
  if (
    category === 'approval' ||
    category === BLOCKING_NOTIFICATION_CATEGORIES.approvalRequest
  ) {
    const link = `approval:${id}`;
    const key =
      source === 'approval-inbox' &&
      typeof metadata?.threadId === 'string' &&
      typeof metadata.requestId === 'string' &&
      typeof metadata.requestEventId === 'string'
        ? exactKey(
            metadata.threadId,
            metadata.requestId,
            metadata.requestEventId,
          )
        : link;
    return { key, link, notificationId: id };
  }
  if (
    category === 'device-pairing' ||
    category === BLOCKING_NOTIFICATION_CATEGORIES.devicePairing
  ) {
    if (
      source === 'device-pairing' &&
      typeof metadata?.requestId === 'string'
    ) {
      const key = `device-pairing:${metadata.requestId}`;
      return { key, link: key, notificationId: id };
    }
    return mirrors.get(id) ?? { key: `notice:${id}`, notificationId: id };
  }
  if (category === 'tool-request' || category === 'needs_input') {
    return { key: `notice:${id}`, notificationId: id };
  }
}

export function requestIsSettled(
  { key, link, notificationId }: InboxRequestIdentity,
  settled: ReadonlySet<string>,
) {
  return (
    settled.has(key) ||
    (link !== undefined && settled.has(link)) ||
    (notificationId !== undefined && settled.has(`notice:${notificationId}`))
  );
}

export function visibleInboxAttention(
  attention: readonly AttentionItem[],
  settled: ReadonlySet<string>,
): AttentionItem[] {
  const byRequest = new Map<string, AttentionItem>();
  for (const item of attention) {
    const identity = attentionRequestIdentity(item);
    if (!identity || item.acknowledgedAt || requestIsSettled(identity, settled))
      continue;
    if (!byRequest.has(identity.key) || item.kind === 'approval')
      byRequest.set(identity.key, item);
  }
  return attention.filter((item) => {
    const identity = attentionRequestIdentity(item);
    return !identity || byRequest.get(identity.key) === item;
  });
}

export function inboxAttentionCount(
  attention: AttentionProjection | undefined,
  settled: ReadonlySet<string>,
) {
  const projected = attention?.items ?? [];
  const count = projected.filter(isNeedsYouAttentionItem).length;
  const visible = visibleInboxAttention(projected, settled).filter(
    isNeedsYouAttentionItem,
  ).length;
  return Math.max(0, (attention?.needsYouCount ?? count) - (count - visible));
}
