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

/** "New in #general", or in how many channels. */
export function newIn(channels: readonly string[]): string | undefined {
  if (channels.length === 0) return undefined;
  return channels.length === 1
    ? `New in #${channels[0]}`
    : `New in ${channels.length} channels`;
}
