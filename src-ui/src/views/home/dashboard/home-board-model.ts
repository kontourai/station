import type { HomeLaneItem } from '../home-lane-model';
import type { HomeWorkLanes } from '../useHomeWorkLanes';
import type { ProjectTaskRow } from './home-dashboard-model';

export interface HomeProject {
  /** Absent for the chats that belong to no Project. */
  slug?: string;
  name: string;
  tasks?: ProjectTaskRow;
  /** Its newest work that can be gone on with, wherever else it is listed. */
  last?: HomeLaneItem;
  /**
   * When anything in it last changed, also a chat asked in its channel, which
   * no list has; absent when nothing is in it.
   */
  at?: number;
}

interface ProjectWork {
  listed: HomeLaneItem[];
  tasks?: ProjectTaskRow;
  at?: number;
}

/**
 * The Projects, most recently worked in first, then the chats without one.
 * Those of a Project that is gone are among them, once the Projects are known.
 */
export function homeProjects({
  projects,
  known,
  lanes,
  tasks,
  canContinue,
}: {
  projects: readonly { slug: string; name?: string }[];
  /** False while the Projects are not read: which are gone is not known. */
  known: boolean;
  lanes: Pick<
    HomeWorkLanes,
    | 'needsYou'
    | 'running'
    | 'idle'
    | 'recentlyFinished'
    | 'settled'
    | 'done'
    | 'askedElsewhere'
  >;
  tasks: readonly ProjectTaskRow[];
  canContinue: (item: HomeLaneItem) => boolean;
}): HomeProject[] {
  const bySlug = new Map<string, ProjectWork>();
  for (const { slug } of projects) bySlug.set(slug, { listed: [] });
  const withoutProject: ProjectWork = { listed: [] };
  for (const task of tasks) {
    const group = task.slug && bySlug.get(task.slug);
    if (group) group.tasks ??= task;
  }

  // Stable sorting keeps lane order when several chats changed together.
  for (const lane of [
    lanes.needsYou,
    lanes.running,
    lanes.idle,
    lanes.recentlyFinished,
    lanes.settled,
    lanes.done ?? [],
  ]) {
    for (const item of lane) {
      if (item.environmentId) continue;
      const group = item.projectSlug
        ? (bySlug.get(item.projectSlug) ?? (known ? withoutProject : undefined))
        : withoutProject;
      if (!group) continue;
      group.listed.push(item);
      group.at = Math.max(group.at ?? item.updatedAt, item.updatedAt);
    }
  }
  // Channel chats affect Project recency only. They cannot create a loose row.
  for (const item of lanes.askedElsewhere ?? []) {
    if (item.environmentId || !item.projectSlug) continue;
    const group = bySlug.get(item.projectSlug);
    if (group) group.at = Math.max(group.at ?? item.updatedAt, item.updatedAt);
  }

  const describe = (slug: string | undefined, name: string): HomeProject => {
    const group = slug === undefined ? withoutProject : bySlug.get(slug);
    return {
      slug,
      name,
      tasks: group?.tasks,
      last: group?.listed
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .find(canContinue),
      at: group?.at,
    };
  };
  const rows = projects
    .map(({ slug, name }) => describe(slug, name || slug))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || a.name.localeCompare(b.name));
  const loose = describe(undefined, 'No project');
  return loose.at !== undefined ? [...rows, loose] : rows;
}
