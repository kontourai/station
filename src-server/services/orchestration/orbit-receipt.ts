import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { withoutDiscardedText } from '@kontourai/station-contracts/runtime-events';
import type { OrbitRunReceipt } from '@kontourai/station-contracts/standing-agents';
import type { EventStore } from './event-store.js';

const toolLimit = 48;
const textLimit = 8_000;
const deltaLimit = 256;

/** Only the placed turn can speak for this run, even after the chat moves on. */
export function readOrbitReceipt(
  store: EventStore,
  entry: ConversationInboxEntry | undefined,
  conversationId: string,
): OrbitRunReceipt | null {
  if (entry?.state !== 'sent' || entry.conversationId !== conversationId)
    return null;
  const { sessionId, turnId } = entry;
  if (
    !sessionId ||
    !turnId ||
    (store.conversationForSession(sessionId)?.conversationId ?? sessionId) !==
      conversationId
  )
    return null;

  const terminal = store.listTurnEventsByMethods(
    sessionId,
    turnId,
    ['turn.completed'],
    1,
  )[0];
  const event =
    terminal && store.resolveCanonicalEventContent(terminal.payload);
  const output =
    event?.method === 'turn.completed' ? event.outputText : undefined;
  let reply = typeof output === 'string' ? output : '';
  let partial = false;
  // Missing stored content is not an empty answer. Earlier text can be
  // progress commentary, so don't substitute it for a known missing reply.
  if (output === undefined || (typeof output === 'string' && !reply.trim())) {
    const deltas = store.listTurnEventsByMethods(
      sessionId,
      turnId,
      ['content.text-delta', 'content.text-discarded'],
      deltaLimit + 1,
    );
    partial = deltas.length > deltaLimit;
    reply = withoutDiscardedText(
      store
        .resolveEventContent(deltas.slice(0, deltaLimit))
        .map(({ payload }) => payload),
    )
      .map((payload) =>
        payload.method === 'content.text-delta' ? payload.delta : '',
      )
      .join('');
  }

  // Tool arguments and outputs can be large and sensitive. Return only verdicts.
  const results = store.listTurnEventsByMethods(
    sessionId,
    turnId,
    ['tool.completed'],
    toolLimit + 1,
  );
  const tools = results
    .slice(0, toolLimit)
    .flatMap(({ payload }) =>
      payload.method === 'tool.completed'
        ? [{ name: payload.toolName.slice(0, 160), status: payload.status }]
        : [],
    );
  const open = store.listOpenRequestIdsByThreads([sessionId]).get(sessionId);
  const request = open?.length
    ? store
        .listTurnEventsByMethods(sessionId, turnId, ['request.opened'], 64)
        .find(
          ({ payload }) =>
            payload.method === 'request.opened' &&
            open.includes(payload.requestId),
        )?.payload
    : undefined;
  return {
    ...(request?.method === 'request.opened'
      ? { openRequest: request.title.slice(0, 240) }
      : {}),
    reply: reply.slice(0, textLimit),
    replyTruncated: partial || reply.length > textLimit,
    tools,
    toolsTruncated: results.length > toolLimit,
    message: entry.message,
  };
}
