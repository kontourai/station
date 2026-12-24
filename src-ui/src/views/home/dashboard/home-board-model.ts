import type { HomeLaneItem } from '../home-lane-model';
import type { HomeWorkLanes } from '../useHomeWorkLanes';
import type { ProjectTaskRow } from './home-dashboard-model';

export interface HomeProject {
  /** Absent for the chats that belong to no Project. */
  slug?: string;
  name: string;
  tasks?: ProjectTaskRow;
  /** The newest work that is not already listed above it. */
  last?: HomeLaneItem;
  /** Some of its work is listed above it. */
  above: boolean;
  /** When anything in it last changed. */
  at: number;
}

/**
 * The Projects, most recently worked in first, then the chats without one.
 * `last` leaves out what the page lists above, so nothing is said twice.
 */
export function homeProjects({
  projects,
  lanes,
  tasks,
  finished = [],
  canContinue,
}: {
  projects: readonly { slug: string; name?: string }[];
  lanes: Pick<
    HomeWorkLanes,
    'needsYou' | 'running' | 'idle' | 'recentlyFinished' | 'settled' | 'done'
  >;
  tasks: readonly ProjectTaskRow[];
  /** The finished chats the page names above. */
  finished?: readonly HomeLaneItem[];
  canContinue: (item: HomeLaneItem) => boolean;
}): HomeProject[] {
  const listed = [...lanes.needsYou, ...lanes.running, ...finished];
  const rest = [
    ...lanes.idle,
    ...lanes.recentlyFinished,
    ...lanes.settled,
    ...(lanes.done ?? []),
  ].filter((item) => !finished.includes(item));
  const mine = (item: HomeLaneItem) => !item.environmentId;
  const describe = (slug: string | undefined, name: string): HomeProject => {
    const here = (item: HomeLaneItem) =>
      mine(item) && (item.projectSlug || undefined) === slug;
    const others = rest.filter(here).sort((a, b) => b.updatedAt - a.updatedAt);
    const above = listed.filter(here);
    return {
      slug,
      name,
      tasks: slug ? tasks.find((row) => row.slug === slug) : undefined,
      last: others.find(canContinue),
      above: above.length > 0,
      at: Math.max(0, ...[...others, ...above].map((item) => item.updatedAt)),
    };
  };
  const rows = projects
    .map(({ slug, name }) => describe(slug, name || slug))
    .sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  const loose = describe(undefined, 'No project');
  return loose.at > 0 ? [...rows, loose] : rows;
}
