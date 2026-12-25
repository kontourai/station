import type { ChatMessage } from '../../types';
import { oncePerMessage } from './oncePerMessage';

type TranscriptRowKind =
  | 'message:user'
  | 'message:assistant'
  | 'message:system';

interface TranscriptMessageRow {
  readonly id: string;
  readonly kind: TranscriptRowKind;
  readonly message: ChatMessage;
  readonly index: number;
}

export type TranscriptRow = TranscriptMessageRow;

const isSystemEvent = oncePerMessage(
  (message: ChatMessage) =>
    message.content?.startsWith('[SYSTEM_EVENT]') === true,
);

/**
 * What tells a turn's rows without an id apart. A failed turn's card is stored
 * as a user row beside the person's own message, and two rows under one key
 * leave a stale copy of the first on screen.
 */
export function turnRowPart(message: ChatMessage): string {
  return message.role === 'user' && isSystemEvent(message)
    ? 'event'
    : message.role;
}

function messageIdentity(sessionId: string, message: ChatMessage): string {
  const explicitId = (message as ChatMessage & { id?: unknown }).id;
  if (typeof explicitId === 'string' && explicitId.length > 0) {
    return `${sessionId}:message:${explicitId}`;
  }
  if (message.traceId) return `${sessionId}:trace:${message.traceId}`;
  if (message.turnId)
    return `${sessionId}:turn:${message.turnId}:${turnRowPart(message)}`;
  // Server rows normally carry an id, trace id, or turn id. Keep the final
  // key content-derived rather than position-derived so prepending cannot
  // remount an already-rendered persisted row.
  return `${sessionId}:message:${message.timestamp ?? 'untimed'}:${message.role}:${message.content}`;
}

// Replay rebuilds JSON records, including provenance slots and form parts.
// Opaque values still require identity; shared event payloads short-circuit here.
function sameProjectedData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
      if (!sameProjectedData(left[index], right[index])) return false;
    }
    return true;
  }
  if (
    !left ||
    !right ||
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    Object.getPrototypeOf(left) !== Object.prototype ||
    Object.getPrototypeOf(right) !== Object.prototype
  )
    return false;
  // Replayed tool payloads can contain many small records. Compare their
  // own fields without allocating key arrays at each level.
  let count = 0;
  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue;
    if (
      !Object.hasOwn(right, key) ||
      !sameProjectedData(Reflect.get(left, key), Reflect.get(right, key))
    )
      return false;
    count++;
  }
  for (const key in right) {
    if (Object.hasOwn(right, key)) count--;
  }
  return count === 0;
}

function sameMessage(left: ChatMessage, right: ChatMessage): boolean {
  if (left.content !== right.content) return false;
  const keys = Object.keys(left) as Array<keyof ChatMessage>;
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(right, key)) return false;
    if (Object.is(left[key], right[key])) continue;
    if (key !== 'contentParts' && key !== 'provenance') return false;
    if (!sameProjectedData(left[key], right[key])) return false;
  }
  return true;
}

/**
 * The transcript is a presentation projection over Station's canonical
 * messages. It never writes events; unchanged rows retain their previous
 * object identity so a live delta only invalidates the affected row.
 *
 * Work activities are NOT projected into separate fold/work rows any more
 * (the pre-#2652-redesign "Show N work activities" disclosure): a message's
 * `contentParts` array is ordered — text, reasoning, and tool parts appear
 * in the order the runtime events occurred, on the live path
 * (`streamHandlers.ts`), the durable projection
 * (`runtime-event-projection.ts`, which flushes buffered text before pushing
 * a tool part), and the SDK refresh path (`mapConversationMessages`). The
 * message renderer (`MessageContent`) preserves that derived reading order,
 * so hoisting work parts out of the message here would discard an ordering
 * the data actually carries.
 */
export function projectTranscriptMessages(
  sessionId: string,
  messages: readonly ChatMessage[],
  previous: readonly TranscriptRow[] = [],
): readonly TranscriptRow[] {
  let changed = false;
  const projected: TranscriptRow[] = [];
  messages.forEach((message, index) => {
    const id = messageIdentity(sessionId, message);
    const kind = `message:${message.role}` as TranscriptRowKind;
    // A moved row needs a new index anyway. Look directly at the only
    // reusable slot, still checking the session-scoped identity on switches.
    const prior = previous[index];
    if (
      prior?.id === id &&
      prior.kind === kind &&
      prior.index === index &&
      (prior.message === message || sameMessage(prior.message, message))
    ) {
      projected.push(prior);
      return;
    }
    changed = true;
    projected.push({ id, kind, message, index });
  });
  return !changed && projected.length === previous.length
    ? previous
    : projected;
}
