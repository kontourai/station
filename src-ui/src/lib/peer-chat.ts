import type { ChatMessage } from '../contexts/active-chats-state';

export interface PeerChatBinding {
  environmentId: string;
  stationName: string;
  conversationId: string;
  sessionId?: string;
  agentId: string;
  executionAgentId?: string;
  expectedDefinitionFingerprint?: string;
  projectSlug?: string;
  projectName?: string;
  model?: string;
  providerOptions?: Record<string, unknown>;
  pending?: { id: string; text: string; dispatched: boolean };
}

/** Retained text is readable without granting its old destination any authority. */
export function readPeerChatMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): ChatMessage[] => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.content !== 'string'
    )
      return [];
    return [
      {
        role:
          entry.role === 'user' || entry.role === 'assistant'
            ? entry.role
            : 'system',
        content: entry.content,
        ...(typeof entry.id === 'string' ? { id: entry.id } : {}),
        ...(typeof entry.clientId === 'string'
          ? { clientId: entry.clientId }
          : {}),
        ...(typeof entry.timestamp === 'number'
          ? { timestamp: entry.timestamp }
          : {}),
      },
    ];
  });
}

export function readRetainedPeerPendingText(
  value: unknown,
): string | undefined {
  if (!value || typeof value !== 'object' || !('pending' in value)) return;
  const pending = value.pending;
  if (
    pending &&
    typeof pending === 'object' &&
    'text' in pending &&
    typeof pending.text === 'string'
  )
    return pending.text;
}

export function readPeerChatBinding(
  value: unknown,
): PeerChatBinding | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const v = value as Record<string, unknown>;
  if (
    (v.version !== undefined && v.version !== 1) ||
    !['environmentId', 'stationName', 'conversationId', 'agentId'].every(
      (key) => typeof v[key] === 'string' && v[key],
    )
  )
    return;
  const optional = (key: string) =>
    typeof v[key] === 'string' ? (v[key] as string) : undefined;
  const pending =
    v.pending && typeof v.pending === 'object'
      ? (v.pending as Record<string, unknown>)
      : undefined;
  if (
    v.pending !== undefined &&
    (!pending ||
      typeof pending.id !== 'string' ||
      !pending.id ||
      typeof pending.text !== 'string')
  )
    return;
  return {
    environmentId: v.environmentId as string,
    stationName: v.stationName as string,
    conversationId: v.conversationId as string,
    agentId: v.agentId as string,
    sessionId: optional('sessionId'),
    projectSlug: optional('projectSlug'),
    projectName: optional('projectName'),
    executionAgentId: optional('executionAgentId'),
    expectedDefinitionFingerprint: optional('expectedDefinitionFingerprint'),
    model: optional('model'),
    providerOptions:
      v.providerOptions &&
      typeof v.providerOptions === 'object' &&
      !Array.isArray(v.providerOptions)
        ? (v.providerOptions as Record<string, unknown>)
        : undefined,
    ...(pending &&
    typeof pending.id === 'string' &&
    typeof pending.text === 'string'
      ? {
          pending: {
            id: pending.id,
            text: pending.text,
            dispatched: pending.dispatched !== false,
          },
        }
      : {}),
  };
}

/** A rollback build may inspect the backup, but must never auto-send it. */
export function passivePeerChatBackup(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const pending = record.pending;
  return pending && typeof pending === 'object' && !Array.isArray(pending)
    ? { ...record, pending: { ...pending, dispatched: true } }
    : record;
}
