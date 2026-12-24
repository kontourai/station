import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  deriveTaskLane,
  type TaskLaneId,
  type TaskShelfId,
} from '@kontourai/station-contracts/task-lane';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { currentExecution } from '../../project-page/task-run-session';

/** The period every usage figure on Home covers: the Usage page's default. */
export const DASHBOARD_DAYS = 14;
/** Open work by the Tasks page's lanes; its two review lanes are one here. */
export const OPEN_TASK_STATES = [
  'needs_you',
  'running',
  'in_review',
  'idle',
  'backlog',
] as const;
export type OpenTaskState = (typeof OPEN_TASK_STATES)[number];

export interface ProjectTaskRow {
  /** Absent when no Project this Station lists owns these Tasks. */
  slug?: string;
  name: string;
  states: Record<OpenTaskState, number>;
  open: number;
  done: number;
}

function openState(
  placement: TaskLaneId | TaskShelfId,
): OpenTaskState | 'done' | 'canceled' {
  return placement === 'ready_to_merge' ? 'in_review' : placement;
}

/**
 * Tasks by Project and state, filed by the derivation Home's rows and the
 * Tasks page use. Pull requests are not read here, so a Task waiting only on
 * its pull request stays where its run and its own status put it.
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
    const { placement } = deriveTaskLane({
      task,
      session: sessionId
        ? currentExecution(sessionsById, sessionId)
        : undefined,
      pullRequests: undefined,
    });
    const state = openState(
      placement.kind === 'shelf' ? placement.shelf : placement.lane,
    );
    if (state === 'canceled') continue;
    const project = projects.find(
      ({ slug, id }) => slug === task.projectId || id === task.projectId,
    );
    const key = project?.slug ?? task.projectId;
    let row = rows.get(key);
    if (!row) {
      row = {
        slug: project?.slug,
        name: project?.name || project?.slug || 'Project unavailable',
        states: {
          needs_you: 0,
          running: 0,
          in_review: 0,
          idle: 0,
          backlog: 0,
        },
        open: 0,
        done: 0,
      };
      rows.set(key, row);
    }
    if (state === 'done') row.done += 1;
    else {
      row.states[state] += 1;
      row.open += 1;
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
