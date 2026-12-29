import type { HomeLaneItem } from '../home-lane-model';
import type { HomeWorkItem } from '../home-view-model';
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
  const work = [
    ...lanes.needsYou,
    ...lanes.running,
    ...lanes.idle,
    ...lanes.recentlyFinished,
    ...lanes.settled,
    ...(lanes.done ?? []),
  ];
  const slugs = new Set(projects.map(({ slug }) => slug));
  const placeOf = ({ projectSlug }: HomeWorkItem) =>
    projectSlug && (!known || slugs.has(projectSlug)) ? projectSlug : undefined;
  const describe = (slug: string | undefined, name: string): HomeProject => {
    const isHere = (item: HomeWorkItem) =>
      !item.environmentId && placeOf(item) === slug;
    const all = work.filter(isHere).sort((a, b) => b.updatedAt - a.updatedAt);
    // Chats without a Project have a row only for what it can list.
    const unlisted = slug ? (lanes.askedElsewhere ?? []).filter(isHere) : [];
    const changed = [...all, ...unlisted].map(({ updatedAt }) => updatedAt);
    return {
      slug,
      name,
      tasks: slug ? tasks.find((row) => row.slug === slug) : undefined,
      last: all.find(canContinue),
      at: changed.length ? Math.max(...changed) : undefined,
    };
  };
  const rows = projects
    .map(({ slug, name }) => describe(slug, name || slug))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || a.name.localeCompare(b.name));
  const loose = describe(undefined, 'No project');
  return loose.at !== undefined ? [...rows, loose] : rows;
}
