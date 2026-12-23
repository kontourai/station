import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import { pullRequestFeedbackKey as pullKey } from '@kontourai/station-contracts/pull-request-feedback';
import {
  pullSignal,
  type WorkGrouping,
  type WorkItem,
  type WorkPull,
  type WorkSignal,
  workSignal,
} from '@kontourai/station-contracts/work-follow-up';
import {
  gitHubIssueUrlFromWorkItemRef,
  type ProviderWorkItem,
  trackerIssueUrl,
  workItemRefFromGitHubIssueUrl,
  workItemRefKey,
} from '@kontourai/station-contracts/work-item-provider';

export const groupings: Record<WorkGrouping, string> = {
  tracker: 'Tracker item',
  task: 'Task',
  chat: 'Conversation',
  agent: 'Agent',
  knowledge: 'Knowledge & evidence',
  repository: 'Repository',
  stack: 'PR stack',
  project: 'Project',
  status: 'Next step',
};
export const labels = {
  attention: 'Needs attention',
  working: 'In progress',
  watching: 'Watching',
  done: 'Done',
};
export function subtaskProgress(children: readonly WorkItem[]) {
  const done = children.filter((child) => child.task?.status === 'done').length;
  const noun = children.length === 1 ? 'subtask' : 'subtasks';
  return `${done} of ${children.length} ${noun} done`;
}

export type WorkRow = {
  key: string;
  item: WorkItem;
  title: string;
  signal: WorkSignal;
  pull?: WorkPull;
};
export type WorkGroup = {
  key: string;
  label: string;
  rows: WorkRow[];
  issue?: ProviderWorkItem;
};
export type WorkView = 'all' | 'attention' | 'pulls' | 'watching' | 'done';
const repo = (p: WorkPull) => `${p.repository.owner}/${p.repository.name}`;
export const pullLabel = (p: WorkPull) =>
  `${repo(p)} ${pullRequestWording(p).reference}`;
export const trackers = (i: WorkItem) => [
  ...new Set(
    [
      i.task?.tracker,
      ...i.commitments.map((c) => c.history.at(-1)?.tracker),
    ].filter((s): s is string => !!s),
  ),
];
export function trackerUrl(ref: string) {
  const canonical = gitHubIssueUrlFromWorkItemRef(ref) ?? trackerIssueUrl(ref);
  if (canonical) return canonical;
  try {
    const url = new URL(ref);
    if (url.protocol === 'https:' && !url.username && !url.password)
      return url.href;
  } catch {
    return undefined;
  }
}
export function trackerLabel(ref: string) {
  const link = trackerUrl(ref);
  if (!link) return ref;
  const url = new URL(link);
  if (url.host === 'github.com')
    return `GitHub · ${url.pathname.slice(1).replace('/issues/', '#')}`;
  if (url.host === 'linear.app' && url.pathname.includes('/issue/'))
    return `Linear · ${url.pathname.split('/issue/')[1]?.split('/')[0]}`;
  if (
    url.hostname.endsWith('.atlassian.net') &&
    url.pathname.includes('/browse/')
  )
    return `Jira · ${url.pathname.split('/browse/')[1]}`;
  return url.host + url.pathname;
}
function repoId(p: WorkPull) {
  return JSON.stringify([
    p.provider,
    p.host.toLowerCase(),
    repo(p).toLowerCase(),
  ]);
}
function stackRoots(items: WorkItem[]) {
  const pulls = new Map(
    items.flatMap((i) => i.pulls.map((p) => [pullKey(p), p] as const)),
  );
  const byBranch = new Map<string, WorkPull | null>();
  for (const p of pulls.values()) {
    if (!p.snapshot?.sourceBranch || p.snapshot.pullRequestState !== 'OPEN')
      continue;
    const key = repoId(p) + p.snapshot.sourceBranch;
    byBranch.set(key, byBranch.has(key) ? null : p);
  }
  const memo = new Map<string, WorkPull>();
  for (const p of pulls.values()) {
    const chain = new Set<WorkPull>();
    let tip = p;
    while (!memo.has(pullKey(tip))) {
      chain.add(tip);
      const parent =
        tip.snapshot?.targetBranch &&
        byBranch.get(repoId(tip) + tip.snapshot.targetBranch);
      if (!parent || tip.snapshot?.pullRequestState !== 'OPEN') break;
      if (chain.has(parent)) {
        for (const node of chain) memo.set(pullKey(node), node);
        break;
      }
      tip = parent;
    }
    for (const node of chain)
      if (!memo.has(pullKey(node)))
        memo.set(pullKey(node), memo.get(pullKey(tip)) ?? tip);
  }
  return memo;
}
const rank = { attention: 0, watching: 1, working: 2, done: 3 };
export function buildWorkGroups(
  items: WorkItem[],
  issues: ProviderWorkItem[],
  group: WorkGrouping,
  view: WorkView,
  query: string,
  now: number,
) {
  const groups = new Map<string, WorkGroup>();
  const byRef = new Map(
    issues.flatMap((i) =>
      i.workItemRef?.includes(':')
        ? [[workItemRefKey(i.workItemRef), i] as const]
        : [],
    ),
  );
  const stack = group === 'stack' ? stackRoots(items) : undefined;
  const search = query.toLowerCase().trim();
  const byTask = new Map(
    items.flatMap((i) => (i.task ? [[i.task.taskId, i] as const] : [])),
  );
  const matched = new Set<string>();
  function ensure(key: string, label: string, issue?: ProviderWorkItem) {
    let entry = groups.get(key);
    if (!entry) {
      entry = { key, label, rows: [], issue };
      groups.set(key, entry);
    }
    return entry;
  }
  for (const item of items) {
    const { task, chats, pulls } = item;
    const title =
      task?.title ??
      item.commitments[0]?.history.at(-1)?.next ??
      chats[0]?.title ??
      (pulls[0] && pullLabel(pulls[0])) ??
      'Saved follow-up';
    const refs = trackers(item);
    const agents = [
      ...new Set(
        [task?.agent, ...chats.map((c) => c.agent)].filter(
          (s): s is string => !!s,
        ),
      ),
    ];
    const base = workSignal(item, now);
    const separate =
      view === 'pulls' || group === 'repository' || group === 'stack';
    if (view === 'pulls' && !pulls.length) continue;
    const context = [
      title,
      item.project,
      ...refs,
      ...agents,
      ...chats.map((c) => c.title),
      ...(task?.references.map((r) => r.label) ?? []),
      ...item.commitments.map(
        (c) => `${c.history.at(-1)?.owner} ${c.history.at(-1)?.next}`,
      ),
    ]
      .join(' ')
      .toLowerCase();
    for (const pull of separate && pulls.length ? pulls : [undefined]) {
      const signal =
        pull && (view === 'pulls' || view === 'all')
          ? pullSignal(pull, now)
          : base;
      if (view !== 'all' && view !== 'pulls' && base.state !== view) continue;
      const row: WorkRow = {
        item,
        signal,
        pull,
        title,
        key: item.key + (pull ? pullKey(pull) : ''),
      };
      const visible = pull ? [pull] : pulls;
      const haystack =
        context +
        ' ' +
        visible
          .map((p) => `${pullLabel(p)} ${p.snapshot?.title ?? ''}`)
          .join(' ')
          .toLowerCase();
      const add = (key: string, label: string, issue?: ProviderWorkItem) => {
        if (
          search &&
          !haystack.includes(search) &&
          !label.toLowerCase().includes(search) &&
          !issue?.title.toLowerCase().includes(search)
        )
          return;
        ensure(key, label, issue).rows.push(row);
      };
      switch (group) {
        case 'status':
          add(signal.state, labels[signal.state]);
          break;
        case 'project':
          add(item.project ?? '', item.project ?? 'No project');
          break;
        case 'tracker': {
          if (!refs.length) add('', 'No tracker item');
          const seen = new Set<string>();
          for (const ref of refs) {
            const normalized =
              workItemRefFromGitHubIssueUrl(ref) ?? trackerIssueUrl(ref) ?? ref;
            const key = normalized.includes(':')
              ? workItemRefKey(normalized)
              : JSON.stringify([item.key, ref]);
            if (seen.has(key)) continue;
            seen.add(key);
            matched.add(key);
            add(key, trackerLabel(normalized), byRef.get(key));
          }
          break;
        }
        case 'agent':
          if (!agents.length) add('', 'Unassigned');
          for (const agent of agents) add(agent, agent);
          break;
        case 'chat':
          if (!chats.length) add('', 'No linked chat');
          for (const [id, c] of new Map(chats.map((c) => [c.id, c])))
            add(id, c.title ?? `Chat · ${id.slice(0, 10)}`);
          break;
        case 'knowledge':
          if (!task?.references.length) add('', 'No linked reference');
          for (const [key, ref] of new Map(
            task?.references.map((r) => [JSON.stringify([r.kind, r.id]), r]),
          ))
            add(key, ref.label);
          break;
        case 'task': {
          const candidate = task?.parent && byTask.get(task.parent.taskId);
          const parent =
            candidate?.task?.taskCreatedAt === task?.parent?.taskCreatedAt
              ? candidate
              : undefined;
          add(
            parent?.key ?? (task ? item.key : ''),
            parent?.task?.title ?? task?.title ?? 'No Task',
          );
          break;
        }
        case 'repository':
          add(
            pull ? repoId(pull) : '',
            pull ? `${pull.host} / ${repo(pull)}` : 'No linked PR',
          );
          break;
        case 'stack': {
          const root = pull && stack?.get(pullKey(pull));
          add(
            root ? pullKey(root) : '',
            root ? `Based on ${pullLabel(root)}` : 'No linked PR',
          );
          break;
        }
      }
    }
  }
  if (group === 'tracker' && view === 'all')
    for (const [key, issue] of byRef) {
      if (
        !matched.has(key) &&
        `${key} ${issue.title}`.toLowerCase().includes(search)
      )
        ensure(key, trackerLabel(key), issue);
    }
  const priority = (g: WorkGroup) =>
    g.rows.length ? Math.min(...g.rows.map((r) => rank[r.signal.state])) : 4;
  return [...groups.values()].sort(
    (a, b) =>
      priority(a) - priority(b) ||
      Number(!a.key) - Number(!b.key) ||
      a.label.localeCompare(b.label),
  );
}
