import type { NeedsYou } from '@kontourai/station-contracts/attention';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { deriveTaskListActivity } from '../../project-page/task-list-activity';

/** The period every usage figure on Home covers: the Usage page's default. */
export const DASHBOARD_DAYS = 14;

export interface ProjectTaskRow {
  /** Absent when no Project this Station lists owns these Tasks. */
  slug?: string;
  name: string;
  open: number;
  done: number;
  /** Of the open ones: blocked or ready for review, with nothing asked. */
  waiting: number;
}

/**
 * Tasks by Project, counted by the function behind All Tasks, so both say the
 * same numbers. Pull requests are not read here, so a Task waiting only on its
 * pull request stays where its run and its own status put it. None is counted
 * as waiting until the bell and the chats have answered.
 */
export function projectTaskRows(
  tasks: readonly TaskListRecord[],
  sessions: readonly OrchestrationSessionSummary[] | undefined,
  needs: NeedsYou,
  projects: readonly { slug: string; id?: string; name?: string }[],
): ProjectTaskRow[] {
  const rows = new Map<string, ProjectTaskRow>();
  for (const { task, derivation, waiting } of deriveTaskListActivity(
    tasks,
    sessions,
    needs,
  )) {
    const { board } = derivation;
    const group = board.kind === 'lane' ? board.lane : board.shelf;
    if (group === 'canceled') continue;
    const project = projects.find(
      ({ slug, id }) => slug === task.projectId || id === task.projectId,
    );
    const key = project?.slug ?? task.projectId;
    let row = rows.get(key);
    if (!row) {
      row = {
        slug: project?.slug,
        name: project?.name || project?.slug || 'Project unavailable',
        open: 0,
        done: 0,
        waiting: 0,
      };
      rows.set(key, row);
    }
    if (group === 'done') row.done += 1;
    else {
      row.open += 1;
      if (waiting) row.waiting += 1;
    }
  }
  return [...rows.values()].sort(
    (a, b) =>
      b.open - a.open || b.done - a.done || a.name.localeCompare(b.name),
  );
}

/** Automations with a recorded run: those whose latest run failed lead. */
export function automationsWithRuns(
  jobs: readonly SchedulerJob[],
): SchedulerJob[] {
  const failedLast = (job: SchedulerJob) =>
    job.recentOutcomes?.outcomes.at(-1) === 'failed' ? 0 : 1;
  return jobs
    .filter((job) => job.recentOutcomes?.outcomes.length)
    .sort((a, b) => failedLast(a) - failedLast(b));
}

/** The same automation, with only its latest `limit` runs. */
export function latestRuns(job: SchedulerJob, limit: number): SchedulerJob {
  const recent = job.recentOutcomes;
  if (!recent || recent.outcomes.length <= limit) return job;
  return {
    ...job,
    recentOutcomes: { outcomes: recent.outcomes.slice(-limit), more: true },
  };
}
