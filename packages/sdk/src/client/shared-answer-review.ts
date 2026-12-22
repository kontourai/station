import {
  TASK_REVIEW_LIMITS as limits,
  parseSharedAnswerReviewAppend,
  parseSharedAnswerReviewCreate,
  parseTaskReviewAnchor,
  type SharedAnswerReviewAnchor,
  type SharedAnswerReviewAppend,
  type SharedAnswerReviewCreate,
  type SharedAnswerReviewThread,
} from '@kontourai/station-contracts/task-review';
import {
  isSharedResultRef,
  type SharedResultRef,
  type SharedTaskIdentity,
} from '@kontourai/station-contracts/task-room-work';
import { z } from 'zod/v3';
import { envelopeError } from './api-error-message';
import { getJson, mutateJson } from './http';
import {
  type SharedWorkRequestOptions,
  sharedResultRequest,
  TaskRoomWorkProtocolError,
} from './task-room-work';

const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !!value.trim() && !/\p{Cs}/u.test(value));
const actor = text(limits.authorIdChars);
const author = {
  actorId: actor,
  createdAt: z.string().datetime({ offset: true }),
};
const event = z.union([
  z
    .object({
      ...author,
      kind: z.enum(['comment', 'reply']),
      body: text(limits.bodyChars),
    })
    .strict(),
  z
    .object({
      ...author,
      kind: z.literal('resolved'),
      reason: text(limits.reasonChars),
    })
    .strict(),
  z
    .object({
      ...author,
      kind: z.literal('reopened'),
      reason: text(limits.reasonChars).optional(),
    })
    .strict(),
]);
const id = z.string().uuid();
const reply = z
  .object({
    reference: z.custom<SharedResultRef>(isSharedResultRef),
    agentId: text(160),
    requesterId: actor,
    ordinals: z
      .array(z.number().int().positive().max(limits.eventsPerThread))
      .min(1)
      .max(8)
      .refine((items) => new Set(items).size === items.length),
  })
  .strict();

const thread = z
  .object({
    threadId: id,
    agentReplies: z.array(reply).optional(),
    anchor: z.custom<SharedAnswerReviewAnchor>((value) => {
      const anchor = parseTaskReviewAnchor(value);
      return anchor?.kind === 'whole' || anchor?.kind === 'text-quote';
    }),
    state: z.enum(['open', 'resolved']),
    events: z.array(event).min(1).max(limits.eventsPerThread),
  })
  .strict()
  .refine(({ state, events }) => {
    let resolved = false;
    for (const [i, item] of events.entries()) {
      if ((i === 0) !== (item.kind === 'comment')) return false;
      if (item.kind === 'reopened' && !resolved) return false;
      if (item.kind === 'resolved' && resolved) return false;
      resolved = item.kind === 'resolved';
    }
    return resolved === (state === 'resolved');
  });
const list = z
  .array(thread)
  .max(limits.threadsPerTask)
  .refine(
    (threads) =>
      new Set(threads.map((item) => item.threadId)).size === threads.length,
  );

// A reply points forward to a publication in this conversation. Its
// ordinals index the full history, including resolve and reopen events.
function matchesReplies(
  original: SharedResultRef,
  thread: SharedAnswerReviewThread,
) {
  const turns = new Set<string>();
  const sequences = new Set<number>();
  for (const reply of thread.agentReplies ?? []) {
    const next = reply.reference;
    const key = JSON.stringify([next.sessionId, next.turnId]);
    if (
      next.taskId !== original.taskId ||
      next.projectId !== original.projectId ||
      next.taskCreatedAt !== original.taskCreatedAt ||
      next.conversationId !== original.conversationId ||
      next.originSessionId !== original.originSessionId ||
      next.sequence <= original.sequence ||
      (next.sessionId === original.sessionId &&
        next.turnId === original.turnId) ||
      turns.has(key) ||
      sequences.has(next.sequence) ||
      !reply.ordinals.every((ordinal) => {
        const item = thread.events[ordinal - 1];
        return item?.kind === 'comment' || item?.kind === 'reply';
      })
    )
      return false;
    turns.add(key);
    sequences.add(next.sequence);
  }
  return true;
}

function invalid(): never {
  throw new TaskRoomWorkProtocolError('Invalid shared answer review.');
}
async function request(
  apiBase: string,
  scope: SharedTaskIdentity,
  reference: SharedResultRef,
  principalId: string,
  options: SharedWorkRequestOptions,
  input?: SharedAnswerReviewCreate | SharedAnswerReviewAppend,
  threadId?: string,
) {
  const target = sharedResultRequest(apiBase, scope, reference, options);
  if (
    target.options.authentication !== 'omit' ||
    !actor.safeParse(principalId).success
  )
    invalid();
  target.checkCurrent();
  const transport = {
    ...target.options,
    headers: { 'X-Station-Review-Actor': encodeURIComponent(principalId) },
    maxResponseBytes: 8 * 1024 * 1024,
  };
  const suffix = threadId ? `/${encodeURIComponent(threadId)}` : '';
  const url = `${target.path}/review${suffix}?${target.query}`;
  const response = input
    ? await mutateJson(url, 'POST', transport, input)
    : await getJson(url, transport);
  const body: unknown = await response.json();
  target.checkCurrent();
  if (!response.ok)
    throw envelopeError(response, body, 'Answer comments are unavailable.');
  const data = input
    ? z.object({ reference: z.unknown(), thread }).strict()
    : z.object({ reference: z.unknown(), threads: list }).strict();
  const parsed = z
    .object({ success: z.literal(true), data })
    .strict()
    .safeParse(body);
  if (
    response.status !== 200 ||
    !parsed.success ||
    !target.matches(parsed.data.data.reference)
  )
    invalid();
  const value = parsed.data.data;
  const threads = 'threads' in value ? value.threads : [value.thread];
  if (!threads.every((item) => matchesReplies(target.captured, item)))
    invalid();
  return value;
}

/** Only the signed-in account on the publishing Station can review an answer. */
export async function fetchSharedAnswerReview(
  apiBase: string,
  scope: SharedTaskIdentity,
  reference: SharedResultRef,
  principalId: string,
  options: SharedWorkRequestOptions,
): Promise<readonly SharedAnswerReviewThread[]> {
  const value = await request(apiBase, scope, reference, principalId, options);
  if (!('threads' in value)) invalid();
  return value.threads;
}

/** A lost write response is ambiguous. Reread the review before acting again. */
export async function createSharedAnswerReview(
  apiBase: string,
  scope: SharedTaskIdentity,
  reference: SharedResultRef,
  principalId: string,
  input: SharedAnswerReviewCreate,
  options: SharedWorkRequestOptions,
): Promise<SharedAnswerReviewThread> {
  const command = parseSharedAnswerReviewCreate(input);
  if (!command) invalid();
  const value = await request(
    apiBase,
    scope,
    reference,
    principalId,
    options,
    command,
  );
  if (!('thread' in value)) invalid();
  const first = value.thread.events[0];
  const anchor = parseTaskReviewAnchor(value.thread.anchor);
  if (
    first.kind !== 'comment' ||
    first.actorId !== principalId ||
    first.body !== command.body ||
    JSON.stringify(anchor) !== JSON.stringify(command.anchor)
  )
    invalid();
  return value.thread;
}

export async function appendSharedAnswerReview(
  apiBase: string,
  scope: SharedTaskIdentity,
  reference: SharedResultRef,
  principalId: string,
  threadId: string,
  input: SharedAnswerReviewAppend,
  options: SharedWorkRequestOptions,
): Promise<SharedAnswerReviewThread> {
  const command = parseSharedAnswerReviewAppend(input);
  if (!id.safeParse(threadId).success || !command) invalid();
  const value = await request(
    apiBase,
    scope,
    reference,
    principalId,
    options,
    command,
    threadId,
  );
  if (!('thread' in value) || value.thread.threadId !== threadId) invalid();
  const last = value.thread.events[value.thread.events.length - 1];
  if (
    last.actorId !== principalId ||
    last.kind !== command.kind ||
    (command.kind === 'reply'
      ? !('body' in last) || last.body !== command.body
      : !('reason' in last)
        ? command.reason !== undefined
        : last.reason !== command.reason)
  )
    invalid();
  return value.thread;
}
