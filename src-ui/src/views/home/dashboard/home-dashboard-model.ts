import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { deriveTaskLane } from '@kontourai/station-contracts/task-lane';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { currentExecution } from '../../project-page/task-run-session';

/** The period every usage figure on Home covers: the Usage page's default. */
export const DASHBOARD_DAYS = 14;

export interface ProjectTaskRow {
  /** Absent when no Project this Station lists owns these Tasks. */
  slug?: string;
  name: string;
  open: number;
  done: number;
  /** Of the open ones: blocked, or ready for review. */
  waiting: number;
}

/**
 * Tasks by Project, by the derivation the Tasks page uses. Pull requests are
 * not read here, so a Task waiting only on its pull request stays where its run
 * and its own status put it.
 */
export function projectTaskRows(
  tasks: readonly TaskListRecord[],
  sessions: readonly OrchestrationSessionSummary[],
  projects: readonly { slug: string; id?: string; name?: string }[],
): ProjectTaskRow[] {
  const sessionsById = new Map(
    sessions.map((session) => [session.threadId, session]),
  );
  const rows = new Map<string, ProjectTaskRow>();
  for (const task of tasks) {
    const sessionId = task.sessionId?.trim();
    const { placement, rung } = deriveTaskLane({
      task,
      session: sessionId
        ? currentExecution(sessionsById, sessionId)
        : undefined,
      pullRequests: undefined,
    });
    const shelf = placement.kind === 'shelf' ? placement.shelf : undefined;
    if (shelf === 'canceled') continue;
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
    if (shelf === 'done') row.done += 1;
    else {
      row.open += 1;
      // A Task whose agent asks something is a question to a person instead.
      if (rung === 'markedBlocked' || rung === 'markedReview') row.waiting += 1;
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
