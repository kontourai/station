import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  deriveTaskLane,
  type TaskLaneId,
  type TaskShelfId,
} from '@kontourai/station-contracts/task-lane';
import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import type {
  UsageCoverage,
  UsageRollup,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { isDeclaredUsageProvider } from '@kontourai/station-shared/usage-fold';
import { currentExecution } from '../../project-page/task-run-session';

/** The period every usage figure on Home covers: the Usage page's default. */
export const DASHBOARD_DAYS = 14;
/** Engines drawn as their own series; more become "Other engines". */
export const MAX_ENGINE_SERIES = 5;

/** Input plus output, or `undefined` when neither was reported. */
function rowTokens(row: UsageRollupRow): number | undefined {
  if (row.inputTokens === undefined && row.outputTokens === undefined)
    return undefined;
  return (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
}

/** The window's tokens; nothing reported stays absent, never zero. */
export function usageTokens(
  rows: readonly UsageRollupRow[],
): number | undefined {
  const reported = rows.flatMap((row) => rowTokens(row) ?? []);
  return reported.length
    ? reported.reduce((sum, tokens) => sum + tokens, 0)
    : undefined;
}

/**
 * One cost for the window, per currency, and the engines with tokens it says
 * nothing about. An engine's own figure and Station's estimate can describe
 * the same turns, so a day takes the engine's and else the estimate.
 */
export function usageCost(
  split: readonly { provider: string; rows: readonly UsageRollupRow[] }[],
  showEstimates: boolean,
): { costs: { currency: string; amount: number }[]; without: string[] } {
  const totals = new Map<string, number>();
  const priced = new Set<string>();
  const used = new Set<string>();
  for (const { provider, rows } of split) {
    const series = engineSeries(provider);
    for (const row of rows) {
      if (rowTokens(row)) used.add(series);
      const reported =
        row.reportedCostBuckets ?? (row.reportedCost ? [row.reportedCost] : []);
      const estimated =
        row.estimatedCostBuckets ??
        (row.estimatedCost ? [row.estimatedCost] : []);
      const known = reported.length || !showEstimates ? reported : estimated;
      for (const { currency, amount } of known) {
        priced.add(series);
        totals.set(currency, (totals.get(currency) ?? 0) + amount);
      }
    }
  }
  return {
    costs: [...totals].map(([currency, amount]) => ({ currency, amount })),
    without: [...used].filter((series) => !priced.has(series)),
  };
}

/** What the usage figures leave out, or `null` when the read was complete. */
export function coverageNote(
  coverage: readonly UsageCoverage[],
): string | null {
  if (coverage.length === 0) return 'Usage coverage is unknown';
  const observed = coverage.reduce(
    (sum, source) => sum + (source.observedTurnCount ?? 0),
    0,
  );
  const reporting = coverage.reduce(
    (sum, source) => sum + (source.usageReportedTurnCount ?? 0),
    0,
  );
  if (observed > reporting)
    return `From ${reporting.toLocaleString()} of ${observed.toLocaleString()} turns`;
  // `unknown` with no turn observed is a window nothing ran in, not a gap.
  return coverage.every(
    ({ state, observedTurnCount }) =>
      state === 'complete' || (state === 'unknown' && observedTurnCount === 0),
  )
    ? null
    : 'Some usage is missing';
}

/** The engines this Station observed in the window, most turns first. */
export function observedEngines(coverage: readonly UsageCoverage[]): string[] {
  const turns = new Map<string, number>();
  for (const source of coverage)
    for (const { provider, observedTurnCount } of source.providers ?? [])
      if (isDeclaredUsageProvider(provider) && observedTurnCount !== 0)
        turns.set(
          provider,
          (turns.get(provider) ?? 0) + (observedTurnCount ?? 0),
        );
  return [...turns]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([provider]) => provider);
}

export interface TokenDay {
  /** The UTC date, `YYYY-MM-DD`. */
  date: string;
  /** False: Station has no usage record for the day, which is not zero. */
  recorded: boolean;
  tokens?: number;
  parts: { series: string; tokens: number }[];
}

/**
 * The series an engine is drawn as. Station's own providers (Bedrock, Ollama)
 * share one name on screen, so they share one series.
 */
export function engineSeries(provider: string): string {
  return engineDisplayLabel(provider) === 'Station' ? 'station' : provider;
}

/** The series for tokens the per-engine reads did not account for. */
export const UNSPLIT_SERIES = 'unsplit';

/**
 * Every UTC day of the read's own window, with its tokens by engine. A day the
 * store has no row for is kept and marked, so a gap is never drawn as a zero.
 */
export function tokenDays(
  usage: Pick<UsageRollup, 'rows' | 'window'>,
  split: readonly { provider: string; rows: readonly UsageRollupRow[] }[],
): TokenDay[] {
  const byDay = (rows: readonly UsageRollupRow[]) =>
    new Map(rows.flatMap((row) => (row.day ? [[row.day, row] as const] : [])));
  const totals = byDay(usage.rows);
  const engines = split.map(({ provider, rows }) => ({
    provider,
    rows: byDay(rows),
  }));
  const days: TokenDay[] = [];
  const end = Date.parse(`${usage.window.to}T00:00:00Z`);
  for (
    let time = Date.parse(`${usage.window.from}T00:00:00Z`);
    time <= end;
    time += MS_PER_DAY
  ) {
    const date = new Date(time).toISOString().slice(0, 10);
    const row = totals.get(date);
    const total = row && rowTokens(row);
    const parts: TokenDay['parts'] = [];
    for (const { provider, rows } of engines) {
      const engineRow = rows.get(date);
      const tokens = engineRow && rowTokens(engineRow);
      if (!tokens) continue;
      const series = engineSeries(provider);
      const part = parts.find((one) => one.series === series);
      if (part) part.tokens += tokens;
      else parts.push({ series, tokens });
    }
    const split = parts.reduce((sum, part) => sum + part.tokens, 0);
    // The engine reads can be a moment newer than the total, never older.
    const tokens = total === undefined ? undefined : Math.max(total, split);
    if (tokens !== undefined && tokens > split)
      parts.push({ series: UNSPLIT_SERIES, tokens: tokens - split });
    days.push({
      date,
      recorded: row !== undefined,
      ...(tokens === undefined ? {} : { tokens }),
      parts,
    });
  }
  return days;
}

/** The first round number at or above `value`, for the axis. */
export function axisCeiling(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 4, 5, 10].find((multiple) => multiple * power >= value);
  return (step ?? 10) * power;
}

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
