import {
  type ChildWorkItem,
  childWorkKey,
  childWorkKindOf,
} from '@kontourai/station-contracts/child-work';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { childWorkStatusLabel } from '../../utils/child-work-display';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { remoteWorkItemThreadId } from '../../views/home/work-item-open-policy';
import { workStatus } from '../../views/home/work-status';
import { engineParents } from '../../workspace-panes/agents/childWorkSelectors';
import type { MobileActivityGroup } from './mobile-activity-groups';
import { type StationInventory, stationSnapshot } from './offlineStations';

export interface ChatMapSource {
  openAgent: (session: string, childId: string, childTitle: string) => void;
  sessions: readonly OrchestrationSessionSummary[];
  inventory?: StationInventory;
}
export interface ChatMapOptions extends ChatMapSource {
  phone: boolean;
  filter: string;
  allStations: boolean;
  reveal: () => void;
}

export interface MapBranch {
  key: string;
  title: string;
  station: string;
  kind: 'Chat' | 'Task' | 'Delegated chat' | 'Sub-agent';
  word: string;
  waiting: boolean;
  containsWaiting: boolean;
  running: boolean;
  offline: boolean;
  item: HomeWorkItem;
  group: MobileActivityGroup;
  child?: ChildWorkItem;
  children: MapBranch[];
}

interface Project {
  key: string;
  label: string;
  roots: MapBranch[];
  waiting: number;
  running: number;
  count: number;
}

export interface MapPlaces {
  order: Map<string, number>;
  snapshot: ReturnType<typeof stationSnapshot>;
}

const threadKey = (environmentId: string | undefined, thread: string) =>
  JSON.stringify([environmentId, thread]);

/** Resolve edges only between visible rows from the same Station. A filtered
 * parent cannot supply even a label. A root stays visible on a broken edge. */
export function chatMapModel(
  groups: MobileActivityGroup[],
  options: ChatMapOptions,
  now: number,
  facts: WorkFactsById | undefined,
  projectNames: ReadonlyMap<string, string> | undefined,
  previous?: MapPlaces,
) {
  const rows = new Map<string, MapBranch>();
  const parent = new Map<MapBranch, MapBranch>();
  const threads = new Map<string, MapBranch>();
  const inventory =
    options.inventory?.authority && !options.inventory.error
      ? options.inventory.data
      : undefined;
  const denied = new Set(
    inventory?.authenticationRequired.map((env) => env.environmentId),
  );
  const live = new Map(
    inventory?.environments
      .filter((env) => !denied.has(env.environmentId))
      .map((env) => [
        env.environmentId,
        new Set(env.sessions.map((session) => session.threadId)),
      ]),
  );
  function add(group: MobileActivityGroup, item: HomeWorkItem) {
    if (
      rows.has(item.id) ||
      (item.environmentId &&
        !live.get(item.environmentId)?.has(remoteWorkItemThreadId(item) ?? ''))
    )
      return;
    const row = facts?.get(item.id);
    const status = workStatus(item, now, row);
    const branch: MapBranch = {
      key: JSON.stringify(['row', item.id]),
      item,
      group,
      title: item.title,
      station:
        item.environmentLabel ??
        row?.station?.label ??
        row?.chatBinding?.stationName ??
        'This Station',
      kind: item.kind === 'task' ? 'Task' : 'Chat',
      word: status.word,
      containsWaiting: false,
      waiting: !row?.stationSilent && status.lane === 'needsYou',
      running: !row?.stationSilent && status.lane === 'running',
      offline: row?.stationSilent === true,
      children: [],
    };
    rows.set(item.id, branch);
    const ids = item.environmentId
      ? [remoteWorkItemThreadId(item)]
      : row?.station ||
          row?.hostDetails === false ||
          item.delegationEnvironmentKind === 'peer'
        ? []
        : [
            item.orchestrationThreadId,
            ...(item.orchestrationThreadIds ?? []),
            item.conversationId,
            item.taskSessionId,
          ];
    for (const id of ids)
      if (id) threads.set(threadKey(item.environmentId, id), branch);
  }
  for (const group of groups) {
    for (const item of [...group.items, ...(group.older ?? [])]) {
      add(group, item);
      for (const member of group.childrenById?.get(item.id) ?? []) {
        add(group, member);
        const root = rows.get(item.id);
        const child = rows.get(member.id);
        if (
          root &&
          child &&
          root !== child &&
          member.environmentId === item.environmentId
        )
          parent.set(child, root);
      }
    }
  }
  const native = new Set<string>();
  function attach(
    session: OrchestrationSessionSummary,
    environmentId?: string,
  ) {
    const owner = threads.get(threadKey(environmentId, session.threadId));
    if (!owner || owner.offline) return;
    const delegate = session.childWork?.asChild;
    if (delegate?.producer === 'station-delegate') {
      owner.kind = 'Delegated chat';
      const parentId = delegate.parent?.taskId;
      const root = parentId && threads.get(threadKey(environmentId, parentId));
      if (root && root !== owner) parent.set(owner, root);
    }
    const report = session.childWork?.children;
    if (report?.observability !== 'reported') return;
    const agents = new Map<ChildWorkItem, MapBranch>();
    for (const child of [...report.running, ...(report.settled ?? [])]) {
      if (
        child.producer === 'station-delegate' ||
        childWorkKindOf(child) !== 'agent' ||
        child.reporterThreadId !== session.threadId
      )
        continue;
      const key = JSON.stringify(['agent', environmentId, childWorkKey(child)]);
      if (native.has(key)) continue;
      native.add(key);
      agents.set(child, {
        ...owner,
        key,
        kind: 'Sub-agent',
        child,
        title: child.title || child.kindLabel || 'Sub-agent',
        waiting: false,
        running: child.status === 'running',
        word: childWorkStatusLabel(child),
        children: [],
      });
    }
    const parents = engineParents([...agents.keys()]);
    for (const [child, branch] of agents) {
      const parent = parents.get(child);
      const ancestor = parent && agents.get(parent);
      (ancestor ?? owner).children.push(branch);
    }
  }
  for (const session of options.sessions) attach(session);
  for (const env of options.inventory?.data?.environments ?? []) {
    if (live.has(env.environmentId))
      for (const session of env.sessions) attach(session, env.environmentId);
  }
  const projects = new Map<string, Project>();
  const lookup = new Map<string, MapBranch>();
  for (const row of rows.values()) {
    const root = parent.get(row);
    if (root) {
      const seen = new Set([row]);
      let cursor: MapBranch | undefined = root;
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        cursor = parent.get(cursor);
      }
      if (!cursor) {
        root.children.push(row);
        continue;
      }
      parent.delete(row);
    }
    const { item } = row;
    const stationId = item.environmentId ?? facts?.get(item.id)?.station?.id;
    const label =
      (!stationId && item.projectSlug
        ? projectNames?.get(item.projectSlug)
        : undefined) ?? item.projectLabel;
    const key = JSON.stringify([
      'project',
      stationId,
      item.projectSlug ?? label,
    ]);
    let project = projects.get(key);
    if (!project) {
      project = { key, label, roots: [], waiting: 0, running: 0, count: 0 };
      projects.set(key, project);
    }
    project.roots.push(row);
  }
  const priority = new Map<string, number>();
  const order = new Map<string, number>();
  const rank = (key: string) =>
    previous?.order.get(key) ?? Number.MAX_SAFE_INTEGER;
  function place(siblings: { key: string }[]) {
    siblings.sort(
      (a, b) =>
        rank(a.key) - rank(b.key) ||
        (priority.get(a.key) ?? 2) - (priority.get(b.key) ?? 2),
    );
    for (const row of siblings) order.set(row.key, order.size);
  }
  function count(row: MapBranch, project: Project): number {
    lookup.set(row.key, row);
    project.count++;
    if (row.waiting) project.waiting++;
    if (row.running) project.running++;
    let first = row.waiting ? 0 : row.running ? 1 : 2;
    for (const child of row.children)
      first = Math.min(first, count(child, project));
    row.containsWaiting = first === 0;
    place(row.children);
    priority.set(row.key, first);
    return first;
  }
  const sections = [...projects.values()];
  for (const project of sections) {
    for (const root of project.roots) count(root, project);
    priority.set(project.key, project.waiting ? 0 : project.running ? 1 : 2);
    place(project.roots);
  }
  place(sections);
  const snapshot = stationSnapshot(
    previous?.snapshot,
    options.inventory,
    options.filter,
    [...rows.values()].map((row) => row.item),
  );
  const offline =
    snapshot?.stations.filter(
      (s) => s.offline && (options.allStations || s.rows.length),
    ) ?? [];
  return { sections, lookup, offline, places: { order, snapshot } };
}
