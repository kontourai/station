import {
  type AttentionItem,
  type AttentionPeerRequestReference,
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

export interface InboxTerminalEvidence {
  settled: ReadonlySet<string>;
  links: ReadonlySet<string>;
}

export function exactKey(threadId: string, requestId: string, eventId: string) {
  return JSON.stringify(['request', threadId, requestId, eventId]);
}

export function peerInboxRequestKey(peer: AttentionPeerRequestReference) {
  if (peer.threadId && peer.requestEventId)
    return JSON.stringify([
      'peer-request',
      peer.environmentId,
      peer.taskId,
      peer.threadId,
      peer.requestId,
      peer.requestEventId,
    ]);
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
      const key = peer && peerInboxRequestKey(peer);
      if (key) return { key, exact: true };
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
      return { key: item.id };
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
    if (
      source === 'approval-inbox' &&
      typeof metadata?.threadId === 'string' &&
      typeof metadata.requestId === 'string' &&
      typeof metadata.requestEventId === 'string'
    )
      return {
        key: exactKey(
          metadata.threadId,
          metadata.requestId,
          metadata.requestEventId,
        ),
        link,
        notificationId: id,
        exact: true,
      };
    return { key: link, link, notificationId: id };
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
  { key, link, notificationId, exact }: InboxRequestIdentity,
  { settled, links }: InboxTerminalEvidence,
) {
  return (
    settled.has(key) ||
    (link !== undefined &&
      (settled.has(link) || (!exact && links.has(link)))) ||
    (notificationId !== undefined && settled.has(`notice:${notificationId}`))
  );
}

export function visibleInboxAttention(
  attention: readonly AttentionItem[],
  terminal: InboxTerminalEvidence,
): AttentionItem[] {
  const byRequest = new Map<string, AttentionItem>();
  for (const item of attention) {
    const identity = attentionRequestIdentity(item);
    if (
      !identity ||
      item.acknowledgedAt ||
      requestIsSettled(identity, terminal)
    )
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
  terminal: InboxTerminalEvidence,
) {
  const projected = attention?.items ?? [];
  const count = projected.filter(isNeedsYouAttentionItem).length;
  const visible = visibleInboxAttention(projected, terminal).filter(
    isNeedsYouAttentionItem,
  ).length;
  return Math.max(0, (attention?.needsYouCount ?? count) - (count - visible));
}
