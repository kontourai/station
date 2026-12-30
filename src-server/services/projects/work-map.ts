import type {
  ConversationPullRequestLink,
  PullRequestLinkIdentity,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import { pullRequestFeedbackKey as prKey } from '@kontourai/station-contracts/pull-request-feedback';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type {
  WorkChat,
  WorkCommitment,
  WorkItem,
  WorkPull,
  WorkSource,
} from '@kontourai/station-contracts/work-follow-up';
import type { PullRequestFeedbackRuntime } from '../../runtime/routes/runtime-pull-request-feedback.js';
import type { TaskGraphService } from './task-graph-service.js';

export interface WorkInputs {
  graph: ReturnType<TaskGraphService['workMapCandidates']>;
  projects: readonly { id: string; slug: string }[];
  links: [string, ConversationPullRequestLink[]][];
  sessions: (ids: string[]) => Map<string, WorkChat>;
  canReadTask: (taskId: string) => boolean;
  feedback?: Pick<
    PullRequestFeedbackRuntime,
    'activeFeedback' | 'workLinks' | 'workSnapshots' | 'linkedSnapshotsEnabled'
  >;
  waitsAvailable?: boolean;
  waits: readonly {
    key: string;
    source: string;
    chat: string;
    since: string;
    until: string;
  }[];
}
export function sameSource(source: WorkSource, item: WorkItem) {
  return (
    (!source.task ||
      (item.task?.taskId === source.task.taskId &&
        item.task.taskCreatedAt === source.task.taskCreatedAt)) &&
    (!source.sessionId ||
      item.chats.some((c) => c.sessionId === source.sessionId)) &&
    (!source.pull || item.pulls.some((p) => prKey(p) === prKey(source.pull!)))
  );
}
function taskItem(task: TaskRecord, project: string): WorkItem {
  return {
    key: JSON.stringify(['task', task.id, task.createdAt]),
    project,
    task: {
      taskId: task.id,
      taskCreatedAt: task.createdAt,
      title: task.title,
      status: task.status,
      updatedAt: task.updatedAt,
      endedAt: task.endedAt,
      tracker: task.workItemRef,
      provider: task.sourceProvider,
      verifiedTracker: task.workItemProvenance === 'project-board',
      agent: task.agentId,
      parent: task.parent,
      references: [],
    },
    chats: [],
    pulls: [],
    commitments: [],
  };
}

/** Read only local facts. Shared PRs keep each Task and each chat as a separate edge. */
export function projectWork(
  input: WorkInputs,
  notes: WorkCommitment[],
  extra?: string,
) {
  const { graph, feedback } = input;
  const enabled = feedback?.linkedSnapshotsEnabled() === true;
  const derived = enabled ? feedback.workLinks() : [];
  const claims = new Map(
    enabled ? feedback.activeFeedback().map((f) => [f.key, f]) : [],
  );
  const waits = enabled ? input.waits : [];
  const projectIds = new Map(input.projects.map((p) => [p.slug, p.id]));
  const projects = new Map(
    input.projects.flatMap(
      (p) =>
        [
          [p.id, p.slug],
          [p.slug, p.slug],
        ] as const,
    ),
  );
  const items = new Map<string, WorkItem>();
  const tasks = new Map<string, WorkItem>();
  const ids = new Set<string>(extra ? [extra] : []);
  const sources = new Map<string, Set<string>>();
  function associate(taskId: string, id: string) {
    if (!tasks.has(taskId)) return;
    const set = sources.get(taskId) ?? new Set<string>();
    set.add(id);
    sources.set(taskId, set);
    ids.add(id);
  }
  for (const task of graph.tasks) {
    const project = projects.get(task.projectId);
    if (!project || !input.canReadTask(task.id)) continue;
    const item = taskItem(task, project);
    item.projectId = projectIds.get(project);
    items.set(item.key, item);
    tasks.set(task.id, item);
    if (task.sessionId) associate(task.id, task.sessionId);
  }
  for (const chat of graph.chats) {
    if (
      tasks.get(chat.task.taskId)?.task?.taskCreatedAt ===
      chat.task.taskCreatedAt
    )
      associate(chat.task.taskId, chat.conversationId);
  }
  for (const dispatch of graph.dispatches)
    associate(dispatch.taskId, dispatch.sessionId);
  for (const link of graph.links) {
    if (link.targetType === 'task' && link.sourceType === 'session')
      associate(link.targetId, link.sourceId);
    if (link.sourceType !== 'task') continue;
    if (link.targetType === 'session') associate(link.sourceId, link.targetId);
    if (['artifact', 'receipt', 'external', 'file'].includes(link.targetType)) {
      const label =
        typeof link.metadata?.label === 'string'
          ? link.metadata.label
          : link.targetId;
      tasks.get(link.sourceId)?.task?.references.push({
        kind: link.targetType,
        id: link.targetId,
        label: label.slice(0, 300),
        at: link.createdAt,
      });
    }
  }
  for (const keep of graph.keeps)
    associate(keep.taskId, keep.provenance.sessionId);
  for (const note of notes)
    if (note.source.sessionId) ids.add(note.source.sessionId);
  for (const [id] of input.links) ids.add(id);
  for (const wait of waits) {
    ids.add(wait.chat);
    ids.add(wait.source);
  }
  for (const claim of claims.values()) ids.add(claim.chat);
  for (const link of derived) ids.add(link.conversationId);
  const sessions = input.sessions([...ids]);
  const byConversation = new Map([...sessions.values()].map((c) => [c.id, c]));
  const chatItems = new Map<string, Set<WorkItem>>();
  for (const [taskId, task] of tasks) {
    if (
      task.task?.parent &&
      tasks.get(task.task.parent.taskId)?.task?.taskCreatedAt !==
        task.task.parent.taskCreatedAt
    )
      delete task.task.parent;
    for (const id of sources.get(taskId) ?? []) {
      const chat = sessions.get(id);
      if (!chat || (chat.project && chat.project !== task.project)) continue;
      task.chats.push(chat);
      const targets = chatItems.get(chat.id) ?? new Set<WorkItem>();
      targets.add(task);
      chatItems.set(chat.id, targets);
    }
  }
  function direct(chat: WorkChat) {
    const key = JSON.stringify(['chat', chat.id]);
    let item = items.get(key);
    if (!item) {
      item = {
        key,
        project: chat.project,
        projectId: chat.project ? projectIds.get(chat.project) : undefined,
        chats: [],
        pulls: [],
        commitments: [],
      };
      items.set(key, item);
    }
    if (!item.chats.includes(chat)) item.chats.push(chat);
    return item;
  }
  const linkedClaims = new Set<string>();
  const pulls = new Map<string, WorkPull>();
  const waitIndex = new Map<string, WorkPull['waits']>();
  for (const wait of waits) {
    const parent = sessions.get(wait.chat) ?? byConversation.get(wait.chat);
    const source = sessions.get(wait.source) ?? byConversation.get(wait.source);
    if (!parent || !source) continue;
    const list = waitIndex.get(wait.key) ?? [];
    list.push({ chat: parent.id, since: wait.since, until: wait.until });
    waitIndex.set(wait.key, list);
  }
  function add(
    item: WorkItem,
    link: PullRequestLinkIdentity,
    origin: WorkPull['origin'],
    at?: string,
    chatId?: string,
  ) {
    const key = prKey(link);
    if (chatId && claims.get(key)?.chat === chatId) linkedClaims.add(key);
    let pull = pulls.get(key);
    if (!pull) {
      const { provider, host, repository, ref } = link;
      pull = {
        provider,
        host,
        repository,
        ref,
        origin,
        linkedAt: at,
        waits: waitIndex.get(key) ?? [],
      };
      pulls.set(key, pull);
    }
    const existing = item.pulls.find((p) => prKey(p) === key);
    if (!existing) item.pulls.push({ ...pull, origin, linkedAt: at });
  }
  for (const keep of graph.keeps) {
    const item = tasks.get(keep.taskId);
    const chat = item?.chats.find(
      (c) => c.sessionId === keep.provenance.sessionId,
    );
    if (item && chat) add(item, keep, 'task-declared', keep.keptAt, chat.id);
  }
  function attach(chat: WorkChat, links: ConversationPullRequestLink[]) {
    if (!links.length) return;
    const targets = chatItems.get(chat.id) ?? [direct(chat)];
    for (const item of targets)
      for (const link of links)
        add(item, link, link.source, link.linkedAt, chat.id);
  }
  for (const [id, links] of input.links) {
    const chat = sessions.get(id);
    if (chat) attach(chat, links);
  }
  for (const link of derived) {
    const item = tasks.get(link.taskId);
    if (
      item?.task?.taskCreatedAt === link.taskCreatedAt &&
      item.chats.some((c) => c.id === link.conversationId)
    )
      add(
        item,
        link.identity,
        'branch-derived',
        link.derivedAt,
        link.conversationId,
      );
  }
  if (enabled && pulls.size) {
    const snapshots = feedback.workSnapshots([...pulls.values()]);
    for (const item of items.values())
      for (const pull of item.pulls) {
        const key = prKey(pull);
        pull.snapshot = snapshots.get(key);
        const claim = claims.get(key);
        if (claim && linkedClaims.has(key))
          pull.feedback = {
            chat: claim.chat,
            state: claim.state,
            since: claim.since,
          };
      }
  }
  for (const note of notes) {
    const source = note.source;
    const task = source.task && tasks.get(source.task.taskId);
    const chat = source.sessionId && sessions.get(source.sessionId);
    const linked = chat ? chatItems.get(chat.id) : undefined;
    const target =
      task ??
      (chat ? (linked?.size === 1 ? [...linked][0] : direct(chat)) : undefined);
    // The exact session is authorized above. A Task can name its conversation's root.
    const match = chat && !source.task ? { pull: source.pull } : source;
    if (target && sameSource(match, target)) {
      target.commitments.push(note);
      continue;
    }
    // A detached reminder remains the operator's. Never inherit a replacement Task's access.
    const key = `detached:${note.id}`;
    items.set(key, {
      key,
      chats: [],
      pulls: [],
      commitments: [{ ...note, source: {} }],
      missingSource: true,
    });
  }
  return { items: [...items.values()], sessions, feedbackEnabled: enabled };
}
