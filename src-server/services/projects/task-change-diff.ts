import { isDeepStrictEqual } from 'node:util';
import type {
  RelationGraphLink,
  TaskDispatchRecord,
  TaskKeptDeclaredPullRequest,
  TaskRecord,
} from '@kontourai/station-contracts/task-graph';
import type {
  ChangedTask,
  ChangeText,
} from '../orchestration/recorded-changes-store.js';
import type { TaskWorkChatRecord } from './task-relationship-state.js';

/** The parts of the Task file a person can see change. */
export interface TaskChangeState {
  readonly tasks: readonly TaskRecord[];
  readonly workChats: readonly TaskWorkChatRecord[];
  readonly links: readonly RelationGraphLink[];
  readonly dispatches: readonly TaskDispatchRecord[];
  readonly declaredPullRequestKeeps: readonly TaskKeptDeclaredPullRequest[];
}

/**
 * Every field of a Task: its name in the record, or `false` when it is
 * Station's own bookkeeping, a projection that is never stored, or says
 * nothing that another field here does not say. A new field does not compile
 * until this is decided.
 */
const FIELDS: Record<keyof TaskRecord, string | false> = {
  title: 'title',
  description: 'description',
  status: 'status',
  repairStop: 'repair_stop',
  priority: 'priority',
  projectId: 'project',
  agentId: 'agent',
  skillName: 'skill',
  parent: 'parent',
  workItemRef: 'work_item',
  closeOnMerge: 'close_on_merge',
  pullRequestWatch: 'pull_request_watch',
  overviewReopenedAt: 'overview_reopened',
  id: false,
  // Any text a caller sent. The record's own author is the answer to "who".
  createdBy: false,
  createdAt: false,
  updatedAt: false,
  createdClientOrigin: false,
  updatedClientOrigin: false,
  statusLocked: false,
  // Said by the dispatch, and by the status it moves.
  dispatchedAt: false,
  sessionId: false,
  workspaceBinding: false,
  taskWorktree: false,
  taskWorktreeUnknown: false,
  automation: false,
  sourceProvider: false,
  workItemObservedAt: false,
  workItemNativeId: false,
  workItemProvenance: false,
  // Said by the status.
  endedAt: false,
  resumes: false,
  pullRequestWatchHold: false,
  relationshipRevision: false,
};
const VISIBLE = Object.entries(FIELDS).filter(
  (entry): entry is [keyof TaskRecord, string] => entry[1] !== false,
);

export interface TaskChange {
  readonly task: ChangedTask;
  readonly projectId: string;
  readonly texts: readonly ChangeText[];
  readonly status?: { readonly before?: string; readonly after: string };
  readonly heldByAgent?: string;
}

const text = (value: unknown): string | undefined =>
  value === undefined
    ? undefined
    : typeof value === 'string'
      ? value
      : JSON.stringify(value);

export const keptPullRequestReference = ({
  host,
  repository: { owner, name },
  ref,
}: Pick<TaskKeptDeclaredPullRequest, 'host' | 'repository' | 'ref'>) =>
  `${host}/${owner}/${name}#${ref}`;

/** What a save changes that a person can see, for each Task. */
export function taskChanges(
  before: TaskChangeState,
  after: TaskChangeState,
): TaskChange[] {
  const priorTasks = new Map(before.tasks.map((task) => [task.id, task]));
  const texts = new Map<string, ChangeText[]>();
  const note = (taskId: string, change: ChangeText) => {
    const known = texts.get(taskId);
    if (known) known.push(change);
    else texts.set(taskId, [change]);
  };

  const removed: TaskRecord[] = [];
  const kept = new Set(after.tasks.map((task) => task.id));
  for (const task of before.tasks)
    if (!kept.has(task.id)) {
      removed.push(task);
      note(task.id, { field: 'deleted' });
    }
  for (const task of after.tasks) {
    const known = priorTasks.get(task.id);
    if (known === task) continue;
    // An id can be used again. Another Task then begins; the first one ended.
    const prior = known?.createdAt === task.createdAt ? known : undefined;
    if (!prior) note(task.id, { field: 'created' });
    for (const [key, field] of VISIBLE) {
      const was = prior?.[key];
      const is = task[key];
      if (is === was || isDeepStrictEqual(is, was)) continue;
      if (!prior && is === '') continue;
      note(task.id, {
        field,
        ...(text(was) === undefined ? {} : { before: text(was) }),
        ...(text(is) === undefined ? {} : { after: text(is) }),
      });
    }
  }

  const compare = (
    field: string,
    was: ReadonlyMap<string, string>,
    is: ReadonlyMap<string, string>,
  ) => {
    for (const [key, taskId] of is)
      if (!was.has(key)) note(taskId, { field, after: key.split('\0')[1] });
    for (const [key, taskId] of was)
      if (!is.has(key)) note(taskId, { field, before: key.split('\0')[1] });
  };
  for (const [field, read] of Object.entries(LISTS))
    compare(field, read(before), read(after));

  const all = new Map([
    ...removed.map((task) => [task.id, task] as const),
    ...after.tasks.map((task) => [task.id, task] as const),
  ]);
  return [...texts].flatMap(([taskId, changes]) => {
    const task = all.get(taskId);
    return task
      ? [
          {
            task: { id: task.id, createdAt: task.createdAt },
            projectId: task.projectId,
            texts: changes,
            ...(changes.some(({ field }) => field === 'status')
              ? {
                  status: {
                    ...(priorTasks.get(task.id)?.createdAt === task.createdAt
                      ? { before: priorTasks.get(task.id)!.status }
                      : {}),
                    after: task.status,
                  },
                }
              : {}),
            ...(task.agentId ? { heldByAgent: task.agentId } : {}),
          },
        ]
      : [];
  });
}

/** `<taskId>\0<what it is>` to the Task. Two of a kind on a Task are one line. */
const listed = (
  rows: Iterable<readonly [taskId: string, what: string]>,
): ReadonlyMap<string, string> =>
  new Map([...rows].map(([taskId, what]) => [`${taskId}\0${what}`, taskId]));

const LISTS: Record<
  string,
  (state: TaskChangeState) => ReadonlyMap<string, string>
> = {
  chat: (state) =>
    listed(
      state.workChats
        .filter((chat) => chat.linked)
        .map((chat) => [chat.task.taskId, chat.conversationId]),
    ),
  link: (state) =>
    listed(
      state.links
        .filter((link) => link.sourceType === 'task')
        .map((link) => [
          link.sourceId,
          `${link.relationType} ${link.targetId}`,
        ]),
    ),
  given_to_agent: (state) =>
    listed(state.dispatches.map((sent) => [sent.taskId, sent.sessionId])),
  kept_pull_request: (state) =>
    listed(
      state.declaredPullRequestKeeps.map((keep) => [
        keep.taskId,
        keptPullRequestReference(keep),
      ]),
    ),
};
