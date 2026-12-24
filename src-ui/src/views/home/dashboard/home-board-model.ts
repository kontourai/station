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
  /** When anything in it last changed. */
  at: number;
}

/** The Projects, most recently worked in first, then the chats without one. */
export function homeProjects({
  projects,
  lanes,
  tasks,
  canContinue,
}: {
  projects: readonly { slug: string; name?: string }[];
  lanes: Pick<
    HomeWorkLanes,
    'needsYou' | 'running' | 'idle' | 'recentlyFinished' | 'settled' | 'done'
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
  const mine = (item: HomeLaneItem) => !item.environmentId;
  const describe = (slug: string | undefined, name: string): HomeProject => {
    const here = (item: HomeLaneItem) =>
      mine(item) && (item.projectSlug || undefined) === slug;
    const all = work.filter(here).sort((a, b) => b.updatedAt - a.updatedAt);
    return {
      slug,
      name,
      tasks: slug ? tasks.find((row) => row.slug === slug) : undefined,
      last: all.find(canContinue),
      at: all[0]?.updatedAt ?? 0,
    };
  };
  const rows = projects
    .map(({ slug, name }) => describe(slug, name || slug))
    .sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  const loose = describe(undefined, 'No project');
  return loose.at > 0 ? [...rows, loose] : rows;
}
