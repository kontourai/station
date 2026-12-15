import { createHash } from 'node:crypto';
import {
  type ChatDeliveryLogEntry,
  type ChatDeliveryOutcome,
  parseChatDeliveryLogEntry,
} from '@kontourai/station-contracts/chat-app';

interface Reply {
  kind: number;
  content: string;
  tags: readonly (readonly string[])[];
}

type BuzzEvent = Reply & { id: string; pubkey: string };

/** The embedding host must verify the full roster and root against this live session.
 * Return undefined if either is unknown. A cached channel list is insufficient. */
export interface BuzzThread {
  readonly channelId: string;
  readonly rootId: string;
  readonly verifiedMembers: readonly string[];
  readonly snapshot: {
    readonly status: string;
    readonly cached?: boolean;
    readonly viewer?: string;
    readonly communityId?: string;
    readonly session: {
      readonly messages: {
        replyTemplate(channel: string, root: string, text: string): Reply;
        reply(channel: string, root: string, text: string): string;
      };
      readonly outbox?: {
        observeSend(
          listener: (
            event: BuzzEvent,
            signal: AbortSignal,
          ) => (() => void) | undefined,
        ): () => void;
      };
    };
  };
}

/** Fresh, authorized facts from the embedding Station, never a request body. */
export interface ReviewedTaskSource {
  principalId: string;
  projectId: string;
  taskId: string;
  revision: number;
  stationOrigin: string;
}

const eventKey = /^[a-f0-9]{64}$/;

export function selectBuzzReply(
  app: string,
  thread: BuzzThread | undefined,
  source: ReviewedTaskSource | undefined,
) {
  if (!thread || !source) return;
  const { snapshot, channelId, rootId, verifiedMembers } = thread;
  const { session, viewer, communityId } = snapshot;
  const { principalId, projectId, taskId, revision, stationOrigin } = source;
  const { outbox, messages } = session;
  if (
    snapshot.status !== 'ready' ||
    snapshot.cached ||
    !outbox ||
    !communityId ||
    !viewer ||
    !eventKey.test(viewer) ||
    !eventKey.test(rootId) ||
    !Array.isArray(verifiedMembers) ||
    !verifiedMembers.includes(viewer) ||
    !verifiedMembers.every(
      (member) => typeof member === 'string' && eventKey.test(member),
    ) ||
    new Set(verifiedMembers).size !== verifiedMembers.length ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof taskId !== 'string' ||
    !taskId ||
    !projectId ||
    !principalId ||
    !URL.canParse(stationOrigin) ||
    new URL(stationOrigin).origin !== stationOrigin ||
    !stationOrigin.startsWith('https://') ||
    taskId === '.' ||
    taskId === '..'
  )
    return;
  const preview = Object.freeze({
    app,
    externalWorkspaceId: communityId,
    externalChannelId: channelId,
    externalThreadId: rootId,
    externalUserId: viewer,
    principalId,
    projectId,
    taskId,
    taskRevision: revision,
  });
  // Changing the operator or refreshing consent must not replay the same publication.
  const id = createHash('sha256')
    .update(
      JSON.stringify([
        'reviewed-task',
        app,
        communityId,
        channelId,
        rootId,
        projectId,
        taskId,
        revision,
      ]),
    )
    .digest('hex');
  const entry = {
    ...preview,
    id,
    direction: 'outbound',
    action: 'notify',
    outcome: { state: 'pending' },
    createdAt: new Date().toISOString(),
  } satisfies ChatDeliveryLogEntry;
  if (!parseChatDeliveryLogEntry(entry)) return;
  const members = Object.freeze([...verifiedMembers].sort());
  let template: Reply;
  let text: string;
  try {
    text = `Reviewed v${revision} · Open in Station: <${stationOrigin}/tasks/${encodeURIComponent(taskId)}>`;
    template = messages.replyTemplate(channelId, rootId, text);
  } catch {
    // The live session may have lost write access since the last snapshot.
    return;
  }
  // Some Buzz channels add mentions or invocations automatically.
  const tags = [
    ['h', channelId],
    ['e', rootId, '', 'reply'],
  ];
  if (
    template.kind !== 9 ||
    template.content !== text ||
    JSON.stringify(template.tags) !== JSON.stringify(tags)
  )
    return;
  return {
    review: Object.freeze({ ...preview, members, text }),
    entry,
    session,
    send: () => observeReply(outbox, messages, viewer, channelId, rootId, text),
  };
}

async function observeReply(
  outbox: NonNullable<BuzzThread['snapshot']['session']['outbox']>,
  messages: BuzzThread['snapshot']['session']['messages'],
  viewer: string,
  channel: string,
  root: string,
  text: string,
): Promise<
  Extract<ChatDeliveryOutcome, { state: 'delivered' | 'unconfirmed' }>
> {
  // Buzz captures observers inside reply(), before it returns the local event ID.
  // Only their completion callback establishes relay acceptance or verified echo.
  const unknown = { state: 'unconfirmed' } as const;
  let accepted: ((id: string | undefined) => void) | undefined;
  const confirmation = new Promise<string | undefined>((resolve) => {
    accepted = resolve;
  });
  let lifetime: AbortSignal | undefined;
  const disconnected = () => accepted?.(undefined);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const stop = outbox.observeSend((event, signal) => {
    if (
      event.kind !== 9 ||
      event.pubkey !== viewer ||
      event.content !== text ||
      !event.tags.some((t) => t[0] === 'h' && t[1] === channel) ||
      !event.tags.some((t) => t[0] === 'e' && t[1] === root && t[3] === 'reply')
    )
      return;
    lifetime = signal;
    signal.addEventListener('abort', disconnected, { once: true });
    return () => accepted?.(event.id);
  });
  try {
    let id: string;
    try {
      id = messages.reply(channel, root, text);
    } finally {
      stop();
    }
    if (!lifetime || lifetime.aborted || !eventKey.test(id)) return unknown;
    timeout = setTimeout(disconnected, 12_000);
    return (await confirmation) === id
      ? { state: 'delivered', externalMessageId: id }
      : unknown;
  } finally {
    clearTimeout(timeout);
    lifetime?.removeEventListener('abort', disconnected);
    accepted = undefined;
  }
}
