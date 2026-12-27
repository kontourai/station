import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';

/** Tasks a Project shows on Home before the way to all of them. */
export const SHARED_TASK_ROWS = 3;

const isOpen = ({ task }: ProjectSharedTaskSummary) =>
  task.status !== 'done' && task.status !== 'canceled';

/**
 * The first open Tasks of a Project, those in progress before the others and
 * the latest shared first: the list itself has no order. `all` is how many
 * are shared, when that is more than these. A Project without an open Task
 * shows only its own row.
 */
export function firstSharedTasks(tasks: readonly ProjectSharedTaskSummary[]) {
  const shown = tasks
    .filter(isOpen)
    .sort(
      (a, b) =>
        Number(b.task.status === 'in_progress') -
          Number(a.task.status === 'in_progress') ||
        Date.parse(b.sharedAt) - Date.parse(a.sharedAt),
    )
    .slice(0, SHARED_TASK_ROWS);
  return {
    shown,
    all:
      shown.length > 0 && tasks.length > shown.length
        ? tasks.length
        : undefined,
  };
}

/** What stands under a Project until the next look, by the share ids. */
export interface StandingTasks {
  shown: readonly string[];
  known: readonly string[];
  /** The way to all of them has a row. */
  all: boolean;
}

export function standNow(
  tasks: readonly ProjectSharedTaskSummary[],
): StandingTasks {
  const { shown, all } = firstSharedTasks(tasks);
  return {
    shown: shown.map(({ shareId }) => shareId),
    known: tasks.map(({ shareId }) => shareId),
    all: all !== undefined,
  };
}

/**
 * The newest answer in the places of the first one: a Task keeps its row
 * whatever its state becomes, one that is no longer shared leaves, and one
 * that was added is only counted.
 */
export function tasksInPlace(
  tasks: readonly ProjectSharedTaskSummary[],
  standing: StandingTasks,
) {
  const byId = new Map(tasks.map((task) => [task.shareId, task]));
  return {
    shown: standing.shown.flatMap((id) => byId.get(id) ?? []),
    all: standing.all ? tasks.length : undefined,
    added: tasks.filter(
      (task) => isOpen(task) && !standing.known.includes(task.shareId),
    ).length,
  };
}

/** "New in #general", or in how many channels. */
export function newIn(channels: readonly string[]): string | undefined {
  if (channels.length === 0) return undefined;
  return channels.length === 1
    ? `New in #${channels[0]}`
    : `New in ${channels.length} channels`;
}
