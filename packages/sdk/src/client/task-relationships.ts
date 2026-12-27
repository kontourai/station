import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  type TaskChildCreateInput,
  type TaskChildrenResult,
  type TaskHistory,
  type TaskIdentity,
  type TaskParentMutationInput,
  type TaskParentMutationResult,
  type TaskRecord,
  type TaskWorkChatMutationInput,
  type TaskWorkChatMutationResult,
  type TaskWorkChatsResult,
} from '@kontourai/station-contracts/task-graph';
import { z } from 'zod';
import {
  type ApiRequestScope,
  type ClientRequestOptions,
  getJson,
  mutateJson,
} from './http';

type ScopedOptions = ClientRequestOptions & { requestScope: ApiRequestScope };

const text = z.string().min(1).max(4096);
const identity = z.strictObject({
  taskId: text,
  taskCreatedAt: z.iso.datetime(),
});
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const record = z
  .object({
    id: text,
    projectId: text,
    title: z.string().min(1).max(512),
    description: z.string().max(12000),
    priority: z.enum(TASK_PRIORITIES),
    status: z.enum(TASK_STATUSES),
    createdBy: text,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    parent: identity.optional(),
    relationshipRevision: revision.optional(),
    agentId: text.optional(),
    skillName: text.optional(),
  })
  .passthrough();
const parentResult = z.strictObject({
  child: identity,
  parent: identity.nullable(),
  previousParent: identity.nullable(),
  revision,
});
const chatResult = z.strictObject({
  task: identity,
  conversationId: text,
  linked: z.boolean(),
  revision,
});
const childrenResult = z.strictObject({
  task: identity,
  children: z.array(record).max(10000),
});
const chatsResult = z.strictObject({
  task: identity,
  chats: z.array(z.strictObject({ conversationId: text, revision })).max(10000),
});
async function unwrap<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const wire: unknown = await response.json();
  const body = z
    .object({ success: z.literal(true), data: schema })
    .safeParse(wire);
  if (!response.ok || !body.success)
    throw new Error('Task relationship unavailable');
  return body.data.data;
}
const bounded = (options: ScopedOptions): ScopedOptions => ({
  ...options,
  maxResponseBytes: Math.min(
    options.maxResponseBytes ?? 2 * 1024 * 1024,
    2 * 1024 * 1024,
  ),
});
const path = (taskId: string) => `/api/tasks/${encodeURIComponent(taskId)}`;
export function fetchTaskChildren(
  apiBase: string,
  task: TaskIdentity,
  options: ScopedOptions,
): Promise<TaskChildrenResult> {
  return getJson(
    `${apiBase}${path(task.taskId)}/children?taskCreatedAt=${encodeURIComponent(task.taskCreatedAt)}`,
    bounded(options),
  ).then((response) => unwrap(response, childrenResult));
}
export function createTaskChild(
  apiBase: string,
  input: TaskChildCreateInput,
  options: ScopedOptions,
): Promise<{ task: TaskRecord; relationship: TaskParentMutationResult }> {
  return mutateJson(
    `${apiBase}${path(input.parent.taskId)}/children`,
    'POST',
    bounded(options),
    input,
  ).then((response) =>
    unwrap(
      response,
      z.strictObject({ task: record, relationship: parentResult }),
    ),
  );
}
export function setTaskParent(
  apiBase: string,
  input: TaskParentMutationInput,
  options: ScopedOptions,
): Promise<TaskParentMutationResult> {
  return mutateJson(
    `${apiBase}${path(input.child.taskId)}/parent`,
    'PUT',
    bounded(options),
    input,
  ).then((response) => unwrap(response, parentResult));
}
export function fetchTaskWorkChats(
  apiBase: string,
  task: TaskIdentity,
  options: ScopedOptions,
): Promise<TaskWorkChatsResult> {
  return getJson(
    `${apiBase}${path(task.taskId)}/work-chats?taskCreatedAt=${encodeURIComponent(task.taskCreatedAt)}`,
    bounded(options),
  ).then((response) => unwrap(response, chatsResult));
}
export function setTaskWorkChat(
  apiBase: string,
  input: TaskWorkChatMutationInput,
  options: ScopedOptions,
): Promise<TaskWorkChatMutationResult> {
  const { linked, ...body } = input;
  return mutateJson(
    `${apiBase}${path(input.task.taskId)}/work-chats`,
    linked ? 'POST' : 'DELETE',
    bounded(options),
    body,
  ).then((response) => unwrap(response, chatResult));
}

/** A known candidate's current revision, including a prior unlink tombstone. */
export function fetchTaskWorkChat(
  apiBase: string,
  task: TaskIdentity,
  conversationId: string,
  options: ScopedOptions,
): Promise<TaskWorkChatMutationResult> {
  return getJson(
    `${apiBase}${path(task.taskId)}/work-chats/${encodeURIComponent(conversationId)}?taskCreatedAt=${encodeURIComponent(task.taskCreatedAt)}`,
    bounded(options),
  ).then((response) => unwrap(response, chatResult));
}

const historyPerson = z.object({
  name: z.string().max(512).optional(),
  you: z.literal(true).optional(),
  owner: z.literal(true).optional(),
  former: z.literal(true).optional(),
});
const historyActor = z.discriminatedUnion('kind', [
  historyPerson.extend({ kind: z.literal('person') }),
  z.object({
    kind: z.literal('agent'),
    id: text.optional(),
    name: z.string().max(512).optional(),
    for: historyPerson.optional(),
    unverified: z.literal(true).optional(),
  }),
  z.object({
    kind: z.literal('automation'),
    name: z.string().max(512).optional(),
    setUpBy: historyPerson.optional(),
  }),
  z.object({ kind: z.literal('station'), reason: z.string().optional() }),
  z.object({ kind: z.literal('unknown') }),
]);
const historyState = z.object({
  at: z.iso.datetime(),
  by: historyActor,
  agent: z.object({ id: text, name: z.string().optional() }).optional(),
  status: z
    .object({
      before: z.enum(TASK_STATUSES).optional(),
      after: z.enum(TASK_STATUSES),
    })
    .optional(),
});
const history = z.object({
  task: identity,
  entries: z.array(
    historyState.extend({
      id: text,
      kind: z.enum(['change', 'restored', 'gap']),
      texts: z.array(
        z.object({
          field: text,
          before: z.string().optional(),
          after: z.string().optional(),
          removed: z.literal(true).optional(),
          link: z.enum(['added', 'taken_off']).optional(),
          opens: z
            .discriminatedUnion('kind', [
              z.object({
                kind: z.literal('chat'),
                conversationId: text,
                title: z.string().optional(),
              }),
              z.object({
                kind: z.literal('task'),
                taskId: text,
                title: z.string(),
              }),
            ])
            .optional(),
        }),
      ),
      unconfirmed: z.literal(true).optional(),
      textsRemovedBy: historyActor.optional(),
    }),
  ),
  total: z.number().int().nonnegative(),
  before: z.number().int().positive().optional(),
  states: z.array(historyState),
  complete: z.boolean(),
  canRemoveTexts: z.boolean(),
  planKeptForReview: z.literal(true).optional(),
});

/** Who changed the Task, newest first. `before` comes from the last answer. */
export function fetchTaskHistory(
  apiBase: string,
  task: TaskIdentity,
  page: { limit?: number; before?: number },
  options: ScopedOptions,
): Promise<TaskHistory> {
  const query = new URLSearchParams({ taskCreatedAt: task.taskCreatedAt });
  if (page.limit) query.set('limit', String(page.limit));
  if (page.before) query.set('before', String(page.before));
  return getJson(
    `${apiBase}${path(task.taskId)}/history?${query}`,
    bounded(options),
  ).then((response) => unwrap(response, history));
}

/** Takes the old and new text of one change out of the history, for good. */
export function removeTaskHistoryTexts(
  apiBase: string,
  task: TaskIdentity,
  changeId: string,
  options: ScopedOptions,
): Promise<null> {
  return mutateJson(
    `${apiBase}${path(task.taskId)}/history/${encodeURIComponent(changeId)}/remove-texts`,
    'POST',
    bounded(options),
    { taskCreatedAt: task.taskCreatedAt },
  ).then((response) => unwrap(response, z.null()));
}
