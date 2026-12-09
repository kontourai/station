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
  aliases?: string[];
}

export interface InboxTerminalEvidence {
  settled: ReadonlySet<string>;
  aliases: ReadonlyMap<string, string>;
}

export function exactKey(threadId: string, requestId: string, eventId: string) {
  return JSON.stringify(['request', threadId, requestId, eventId]);
}

function peerRequestIdentity(
  peer: AttentionPeerRequestReference,
): InboxRequestIdentity {
  const scope = [
    'peer-request',
    peer.environmentId,
    peer.taskId,
    peer.requestId,
  ];
  const alias = JSON.stringify(scope);
  if (peer.threadId && peer.requestEventId)
    return {
      key: JSON.stringify([...scope, peer.threadId, peer.requestEventId]),
      aliases: [alias],
    };
  return { key: alias };
}

export function peerInboxRequestKey(peer: AttentionPeerRequestReference) {
  return peerRequestIdentity(peer).key;
}

function localAlias(threadId: string, requestId: string) {
  return JSON.stringify(['request', threadId, requestId]);
}

function noticeKey(id: string) {
  return `notice:${id}`;
}

export function canonicalRequestKey(
  key: string,
  aliases: ReadonlyMap<string, string>,
) {
  let next = aliases.get(key);
  while (next !== undefined && next !== key) {
    key = next;
    next = aliases.get(key);
  }
  return key;
}

export function inboxRequestAliases(
  attention: readonly AttentionItem[],
  notices: readonly Notification[],
  previous: ReadonlyMap<string, string>,
) {
  const aliases = new Map(previous);
  for (const notice of notices) {
    const identity = notificationRequestIdentity(notice);
    if (!identity) continue;
    for (const alias of identity.aliases ?? []) {
      // A stored response can arrive after attention has already moved on to
      // another event with the same link. Its explicit event keeps its own key.
      if (!aliases.has(alias)) aliases.set(alias, identity.key);
    }
  }
  for (const item of attention) {
    const identity = attentionRequestIdentity(item);
    if (!identity) continue;
    for (const alias of identity.aliases ?? [])
      aliases.set(alias, identity.key);
  }
  return aliases;
}

export function attentionRequestIdentity(
  item: AttentionItem,
): InboxRequestIdentity | undefined {
  switch (item.kind) {
    case 'approval': {
      const { notificationId } = item.source;
      const link = `approval:${notificationId}`;
      const ref = item.requestReference;
      return ref
        ? {
            key: exactKey(ref.threadId, ref.requestId, ref.requestEventId),
            aliases: [link, localAlias(ref.threadId, ref.requestId)],
          }
        : { key: link };
    }
    case 'device-pairing':
      return {
        key: `device-pairing:${item.source.requestId}`,
        aliases: item.source.notificationId
          ? [noticeKey(item.source.notificationId)]
          : undefined,
      };
    case 'tool-request':
      return { key: `tool-request:${item.source.requestId}` };
    case 'review_pending':
    case 'needs_input': {
      const peer =
        item.environmentKind === 'peer' ? item.peerRequestReference : undefined;
      if (peer) return peerRequestIdentity(peer);
      const ref =
        item.environmentKind === 'peer'
          ? undefined
          : item.kind === 'review_pending'
            ? item.requestReference
            : item.inputReference;
      if (ref)
        return {
          key: exactKey(ref.threadId, ref.requestId, ref.requestEventId),
          aliases: [localAlias(ref.threadId, ref.requestId)],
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

export function notificationRequestIdentity({
  id,
  source,
  category,
  metadata,
}: Notification): InboxRequestIdentity | undefined {
  if (
    category === 'approval' ||
    category === BLOCKING_NOTIFICATION_CATEGORIES.approvalRequest
  ) {
    const link = `approval:${id}`;
    if (
      source === 'approval-inbox' &&
      typeof metadata?.threadId === 'string' &&
      typeof metadata.requestId === 'string'
    ) {
      const alias = localAlias(metadata.threadId, metadata.requestId);
      if (typeof metadata.requestEventId === 'string')
        return {
          key: exactKey(
            metadata.threadId,
            metadata.requestId,
            metadata.requestEventId,
          ),
          aliases: [link, alias],
        };
      return { key: alias, aliases: [link] };
    }
    return { key: link };
  }
  if (
    category === 'device-pairing' ||
    category === BLOCKING_NOTIFICATION_CATEGORIES.devicePairing
  ) {
    if (source === 'device-pairing' && typeof metadata?.requestId === 'string')
      return {
        key: `device-pairing:${metadata.requestId}`,
        aliases: [noticeKey(id)],
      };
    return { key: noticeKey(id) };
  }
  if (category === 'tool-request' || category === 'needs_input')
    return { key: noticeKey(id) };
}

export function requestIsSettled(
  key: string,
  { settled, aliases }: InboxTerminalEvidence,
) {
  return settled.has(canonicalRequestKey(key, aliases));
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
      requestIsSettled(identity.key, terminal)
    )
      continue;
    const key = canonicalRequestKey(identity.key, terminal.aliases);
    if (!byRequest.has(key) || item.kind === 'approval')
      byRequest.set(key, item);
  }
  return attention.filter((item) => {
    const identity = attentionRequestIdentity(item);
    return (
      !identity ||
      byRequest.get(canonicalRequestKey(identity.key, terminal.aliases)) ===
        item
    );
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
