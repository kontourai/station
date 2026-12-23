import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { SCHEDULER_RECENT_OUTCOMES_LIMIT } from '@kontourai/station-contracts/scheduler';
import {
  TASK_LANE_LABELS,
  TASK_SHELF_LABELS,
} from '@kontourai/station-contracts/task-lane';
import {
  useApiQuery,
  useOrchestrationSessionsQuery,
  useRemoteSessionsQuery,
  useSchedulerJobs,
  useTasksQuery,
} from '@kontourai/station-sdk';
import {
  fetchUsageRollup,
  useUsageRollupQuery,
} from '@kontourai/station-sdk/usage-rollup-query';
import { type ReactNode, useEffect, useMemo } from 'react';
import { Button } from '../../../components/Button';
import { HomeNeedsYou } from '../../../components/home/HomeRecentWorkSection';
import { InlineLink } from '../../../components/InlineLink';
import { TimeGlyph, WarningGlyph } from '../../../components/icons/Glyph';
import { jobLabel } from '../../../components/scheduler/jobName';
import {
  Empty,
  HeldReadNote,
  ReadFailure,
  SkeletonBlock,
  useRetainedReadFailure,
} from '../../../components/state';
import { useHostRequestAuthorityScope } from '../../../contexts/ApiBaseContext';
import { schedulerJobDialogStore } from '../../../contexts/scheduler-job-dialog-store';
import { useActiveStationName } from '../../../hooks/useActiveStationName';
import { useOnline } from '../../../hooks/useOnline';
import {
  formatCostBuckets,
  useShowEstimatedCosts,
} from '../../../lib/cost-formatting';
import { stationViewReadQueryOptions } from '../../../lib/queryDefaults';
import { requestTaskShaping } from '../../../lib/task-shaping';
import { formatTokenCount } from '../../../utils/formatTokenCount';
import { messageTime } from '../../../utils/relativeTime';
import { WORK_STATUS_WORDS } from '../../../utils/work-status-words';
import { outcomesSummary } from '../../schedule/automationRow';
import { OutcomeCells, OutcomeLegend } from '../../schedule/OutcomeStrip';
import {
  ActivityBars,
  buildHeatRows,
  type HeatRow,
  WINDOW_RANGE_LABEL,
} from '../blocks/activity-bars';
import { workAttentionCount } from '../home-lane-model';
import type { HomeWorkItem } from '../home-view-model';
import type { useHomeViewModel } from '../useHomeViewModel';
import type { HomeWorkLanes } from '../useHomeWorkLanes';
import { type DayColumn, DayColumns } from './DayColumns';
import {
  automationsWithRuns,
  axisCeiling,
  coverageNote,
  DASHBOARD_DAYS,
  engineSeries,
  latestRuns,
  MAX_ENGINE_SERIES,
  OPEN_TASK_STATES,
  type OpenTaskState,
  observedEngines,
  projectTaskRows,
  type TokenDay,
  tokenDays,
  UNSPLIT_SERIES,
  usageTotals,
} from './home-dashboard-model';
import './HomeDashboard.css';

/** A figure whose read failed with nothing held. */
const UNAVAILABLE = 'Unavailable';
const PERIOD = `Last ${DASHBOARD_DAYS} days`;
/** What fits the height a card holds from the first paint. */
const CHART_ROWS = 3;
/** Fewer than the table's, so an automation's name keeps its room. */
const CHART_RUNS = 8;
/** Home stays open for hours; its figures need not follow every turn. */
const USAGE_READ = {
  staleTime: 60_000,
  refetchInterval: 300_000,
  retry: false,
} as const;

const TASK_STATE_LABELS: Record<OpenTaskState, string> = {
  needs_you: TASK_LANE_LABELS.needs_you,
  running: WORK_STATUS_WORDS.working,
  in_review: TASK_LANE_LABELS.in_review,
  idle: TASK_LANE_LABELS.idle,
  backlog: TASK_SHELF_LABELS.backlog,
};

const utcDay = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const dayLabel = (date: string) => utcDay.format(new Date(date));
const seriesLabel = (series: string) =>
  series === UNSPLIT_SERIES
    ? 'Other engines'
    : series === 'station'
      ? 'Station'
      : (engineDisplayLabel(series) ?? series);
/**
 * " on 3 Stations" for a count of work, which paired Stations add to. Empty
 * with none paired: the heading names the one Station every figure is of.
 * Home already holds that list, by the same key.
 */
function useWorkStations(): string {
  const paired =
    useRemoteSessionsQuery(stationViewReadQueryOptions).data?.environments
      .length ?? 0;
  return paired > 0 ? ` on ${paired + 1} Stations` : '';
}
const count = (value: number, noun: string) =>
  `${value.toLocaleString()} ${noun}${value === 1 ? '' : 's'}`;

function useDashboardUsage() {
  const scope = useHostRequestAuthorityScope();
  const base = {
    days: DASHBOARD_DAYS,
    groupBy: 'day',
    localOnly: true,
    pageSize: 1,
  } as const;
  const usage = useUsageRollupQuery(base, {
    ...USAGE_READ,
    requestScope: scope ?? undefined,
    requireRequestScope: true,
  });
  const engines = observedEngines(usage.data?.coverage ?? []).slice(
    0,
    MAX_ENGINE_SERIES,
  );
  const split = useApiQuery(
    [
      'home-usage-by-engine',
      scope?.apiBase ?? '',
      scope?.authorityKey ?? '',
      engines,
    ],
    (signal) =>
      Promise.all(
        engines.map(async (provider) => ({
          provider,
          rows: (
            await fetchUsageRollup(
              { ...base, provider },
              { requestScope: scope ?? undefined, signal },
            )
          ).rows,
        })),
      ),
    {
      ...USAGE_READ,
      enabled: Boolean(scope?.isCurrent() && usage.data?.rows.length),
    },
  );
  return {
    usage,
    split,
    refreshing: usage.isFetching || split.isFetching,
    /** Both reads, the split first: one press clears the notice once. */
    refresh: async () => {
      if (split.isError) await split.refetch();
      await usage.refetch();
    },
  };
}

export interface HomeDashboardProps {
  /** Every lane, including the item that leads the page as Continue. */
  lanes: HomeWorkLanes;
  /** The lanes as listed: without that item. */
  listedLanes: HomeWorkLanes;
  /** The Continue section, when it holds an item. */
  continueId?: string;
  model: ReturnType<typeof useHomeViewModel>;
  resolveProjectOpen: (row: HeatRow) => (() => void) | null;
  /** Whether every chart is drawn as its table. */
  tables: boolean;
  onTables: (tables: boolean) => void;
  /** Told once the figures are on the page. */
  onShown: (shown: boolean) => void;
}

/**
 * Home's figures and charts: what needs the person, what is running, and what
 * the last two weeks used. Loaded after the first view with its own reads, so
 * a cold Home never waits on it.
 *
 * It mounts in two parts with Continue, which Home draws at once, between
 * them: `lead` is the figures, what needs the person and the tokens chart;
 * `rest` is the other charts. Home's board (`.home-view__board`) places them.
 */
export function HomeDashboard({
  part,
  ...props
}: HomeDashboardProps & { part: 'lead' | 'rest' }) {
  if (part === 'lead') return <HomeDashboardLead {...props} />;
  const { lanes, model, resolveProjectOpen, tables } = props;
  return (
    <div className="home-dash">
      <div className="home-dash__stack">
        <TasksCard projects={model.projects} tables={tables} />
        <AutomationsCard tables={tables} />
      </div>
      <ActivityCard
        lanes={lanes}
        onOpen={model.continueWork}
        resolveProjectOpen={resolveProjectOpen}
        tables={tables}
      />
    </div>
  );
}

function HomeDashboardLead({
  lanes,
  listedLanes,
  continueId,
  model,
  tables,
  onTables,
  onShown,
}: HomeDashboardProps) {
  useEffect(() => onShown(true), [onShown]);
  const { usage, split, refreshing, refresh } = useDashboardUsage();
  const usageFailure = useRetainedReadFailure(usage, { held: true });
  const online = useOnline();
  const showEstimates = useShowEstimatedCosts();
  // A failed refresh keeps the last answer, with its age. One this device may
  // no longer read does not.
  const usageData =
    usageFailure && !usageFailure.retryable ? undefined : usage.data;
  const totals = useMemo(() => usageTotals(usageData?.rows ?? []), [usageData]);
  const note = usageData ? coverageNote(usageData.coverage) : null;
  const usageStale = Boolean(usageData) && (usageFailure !== null || !online);
  const usageMark = usageStale
    ? `As of ${messageTime(usage.dataUpdatedAt, Date.now())}`
    : !usageData && (usageFailure || !online)
      ? UNAVAILABLE
      : null;
  const needsYou = workAttentionCount(
    lanes.needsYou,
    lanes.now,
    lanes.childrenById,
    model.workFacts,
  );
  const station = useActiveStationName();
  const workStations = useWorkStations();
  const missingStations =
    model.remoteUnavailable.length +
    model.remoteAuthenticationRequired.length +
    (model.remoteReadError ? 1 : 0);
  // Rows held over a failed read are not "now": they are as old as that answer.
  const held = model.workHeld;
  const asOf =
    held && (held.failed || !online)
      ? `As of ${messageTime(held.since, Date.now())}`
      : 'Now';
  const workMark = asOf === 'Now' ? null : asOf;
  const nowDetail = `${asOf}${workStations}`;
  const nowNote = missingStations
    ? `${count(missingStations, 'Station')} missing`
    : null;
  const jump = (listed: number, headingId: string) => {
    const target =
      (listed > 0 ? document.getElementById(headingId) : null) ??
      (continueId ? document.getElementById(continueId) : null);
    target?.scrollIntoView({ block: 'start' });
    target?.focus({ preventScroll: true });
  };
  const usageValue = (value: string | undefined) =>
    usageData
      ? (value ?? (usageData.rows.length ? 'Not reported' : 'None recorded'))
      : usageFailure || !online
        ? UNAVAILABLE
        : null;
  const reported = formatCostBuckets(
    totals.reported,
    undefined,
    false,
    'signature',
  );
  const estimated = showEstimates
    ? formatCostBuckets(undefined, totals.estimated, true, 'signature')
    : undefined;
  const usagePending = !usageData && !usageFailure && online;

  return (
    <section className="home-dash" aria-labelledby="home-dash-heading">
      <div className="home-dash__top">
        <div className="home-view__section-heading">
          <h2 id="home-dash-heading">
            At a glance{station ? ` on ${station}` : ''}
          </h2>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={tables}
            onClick={() => onTables(!tables)}
          >
            {tables ? 'Show charts' : 'Show tables'}
          </Button>
        </div>
        <ul className="home-dash__figures">
          <Figure
            label={WORK_STATUS_WORDS.needsYou}
            value={needsYou.toLocaleString()}
            detail={nowDetail}
            mark={workMark}
            note={nowNote}
            attention={needsYou > 0}
            onOpen={
              needsYou > 0
                ? () =>
                    jump(listedLanes.needsYou.length, 'home-needs-you-heading')
                : undefined
            }
          />
          <Figure
            label={WORK_STATUS_WORDS.working}
            value={lanes.running.length.toLocaleString()}
            detail={nowDetail}
            mark={workMark}
            note={nowNote}
            onOpen={
              lanes.running.length > 0
                ? () => jump(listedLanes.running.length, 'home-running-heading')
                : undefined
            }
          />
          <Figure
            label="Tokens"
            value={usageValue(
              totals.tokens === undefined
                ? undefined
                : formatTokenCount(totals.tokens),
            )}
            detail={PERIOD}
            mark={usageMark}
            roomForNote
            note={note}
            to="/usage"
          />
          <Figure
            label="Reported cost"
            value={usageValue(reported)}
            detail={PERIOD}
            mark={usageMark}
            roomForNote
            note={estimated}
            to="/usage"
          />
        </ul>
      </div>
      {listedLanes.needsYou.length > 0 && (
        <HomeNeedsYou
          lanes={listedLanes}
          label={
            listedLanes.needsYou.length < lanes.needsYou.length
              ? 'Also needs you'
              : WORK_STATUS_WORDS.needsYou
          }
          agents={model.agents}
          workFacts={model.workFacts}
          onOpen={model.continueWork}
        />
      )}
      <ChartCard
        title="Tokens by engine"
        period={`${PERIOD}, by UTC day`}
        to="/usage"
        linkLabel="Usage"
        busy={usagePending}
        lead
        tall={!tables}
        notice={
          usageStale || (!online && !usageData) ? (
            <HeldReadNote
              since={usage.dataUpdatedAt}
              failed
              retrying={refreshing}
              onRefresh={() => void refresh()}
            />
          ) : split.isError && usageData ? (
            <CardNotice
              text="Engines didn’t load"
              retrying={split.isFetching}
              onRetry={() => void split.refetch()}
            />
          ) : null
        }
      >
        {usageFailure && !usageData && online ? (
          <ReadFailure
            thing="usage"
            failure={usageFailure}
            onRetry={() => void usage.refetch()}
          />
        ) : usageData ? (
          <TokensChart usage={usageData} split={split.data} tables={tables} />
        ) : (
          online && <SkeletonBlock count={1} label="Loading tokens" />
        )}
      </ChartCard>
    </section>
  );
}

/** One number: what it is, the figure, the period, then what qualifies it. */
function Figure({
  label,
  value,
  detail,
  note,
  mark,
  roomForNote,
  attention,
  to,
  onOpen,
}: {
  label: string;
  /** `null` while the first read is on its way. */
  value: string | null;
  detail: string;
  note?: string | null;
  /** Marks a figure from an earlier answer, and says when it was read. */
  mark?: string | null;
  /** Keeps the note's line before the note is known, so nothing moves. */
  roomForNote?: boolean;
  attention?: boolean;
  to?: string;
  onOpen?: () => void;
}) {
  const body = (
    <>
      <span className="home-dash__figure-label">
        {label}
        {mark && (
          <span className="home-dash__figure-mark" title={mark}>
            {mark === UNAVAILABLE ? <WarningGlyph /> : <TimeGlyph />}
            {/* The value already says Unavailable. */}
            {mark !== UNAVAILABLE && <span className="sr-only">, {mark}</span>}
          </span>
        )}
      </span>{' '}
      <strong
        className="home-dash__figure-value"
        data-words={(value && !/\d/.test(value)) || undefined}
        data-attention={attention || undefined}
      >
        {value ?? <span className="sr-only">Loading</span>}
      </strong>{' '}
      <span
        className="home-dash__figure-detail"
        data-room={roomForNote || undefined}
      >
        {detail}
        {note && (
          <>
            {' '}
            <span className="home-dash__figure-dot">·</span>{' '}
            <span className="home-dash__figure-note">{note}</span>
          </>
        )}
      </span>
    </>
  );
  return (
    <li>
      {to ? (
        <InlineLink to={to} className="home-dash__figure">
          {body}
        </InlineLink>
      ) : onOpen ? (
        <button type="button" className="home-dash__figure" onClick={onOpen}>
          {body}
        </button>
      ) : (
        <div className="home-dash__figure">{body}</div>
      )}
    </li>
  );
}

function ChartCard({
  title,
  period,
  notice,
  to,
  linkLabel,
  busy,
  lead,
  tall,
  children,
}: {
  title: string;
  period: string;
  /** What is wrong with these figures, in the period's own line. */
  notice?: ReactNode;
  to?: string;
  linkLabel?: string;
  busy?: boolean;
  /** The chart beside the figures (`HomeView.css` places it). */
  lead?: boolean;
  /** The height of a chart over days, whatever its read answers. */
  tall?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className="home-dash__card"
      aria-label={title}
      aria-busy={busy || undefined}
      data-lead={lead || undefined}
      data-tall={tall || undefined}
    >
      <div className="home-dash__card-heading">
        <h3>{title}</h3>
        {to && linkLabel && (
          <InlineLink to={to} className="home-dash__card-link">
            {linkLabel}
          </InlineLink>
        )}
        {notice || <p>{period}</p>}
      </div>
      {children}
    </section>
  );
}

/** A part of a card that did not load, said where the card says its period. */
function CardNotice({
  text,
  retrying,
  onRetry,
}: {
  text: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="held-read-note" role="status">
      <span className="held-read-note__glyph" aria-hidden="true">
        <WarningGlyph />
      </span>
      <span>{text}</span>
      <span aria-hidden="true">·</span>
      <Button
        variant="ghost"
        tone="link"
        size="sm"
        pending={retrying}
        onClick={onRetry}
      >
        Retry
      </Button>
    </div>
  );
}

const byEngine = (parts: TokenDay['parts']) =>
  parts
    .map(
      ({ series, tokens }) =>
        `${seriesLabel(series)} ${formatTokenCount(tokens)}`,
    )
    .join(', ');

function dayFigure(day: TokenDay): string {
  if (!day.recorded) return 'no usage recorded';
  if (day.tokens === undefined) return 'tokens not reported';
  return `${formatTokenCount(day.tokens)} tokens`;
}

function TokensChart({
  usage,
  split,
  tables,
}: {
  usage: NonNullable<ReturnType<typeof useUsageRollupQuery>['data']>;
  split?: Parameters<typeof tokenDays>[1];
  tables: boolean;
}) {
  const days = useMemo(() => tokenDays(usage, split ?? []), [usage, split]);
  const peak = Math.max(0, ...days.map((day) => day.tokens ?? 0));
  if (peak === 0)
    return (
      <Empty
        variant="compact"
        label={
          days.some((day) => day.recorded)
            ? 'No tokens reported in this period'
            : 'No usage recorded in this period'
        }
      />
    );
  // In the order the reads returned (most turns first), so a stack and its
  // legend agree; the unsplit remainder is always last.
  const present = new Set(
    days.flatMap((day) => day.parts.map(({ series }) => series)),
  );
  const series = [
    ...new Set((split ?? []).map(({ provider }) => engineSeries(provider))),
    UNSPLIT_SERIES,
  ].filter((name) => present.has(name));
  const columns: DayColumn[] = days.map((day) => {
    const parts = byEngine(day.parts);
    return {
      key: day.date,
      label: dayLabel(day.date),
      detail: `${dayLabel(day.date)}: ${dayFigure(day)}${split && parts ? ` (${parts})` : ''}`,
      recorded: day.recorded,
      total: day.tokens ?? 0,
      parts: day.parts.map((part) => ({
        series: part.series,
        value: part.tokens,
      })),
    };
  });
  return (
    <>
      {tables ? (
        <div className="home-dash__table">
          <table aria-label="Tokens by engine">
            <thead>
              <tr>
                <th scope="col">Day (UTC)</th>
                <th scope="col">Tokens</th>
                <th scope="col">By engine</th>
              </tr>
            </thead>
            <tbody>
              {days.map((day) => (
                <tr key={day.date}>
                  <th scope="row">{dayLabel(day.date)}</th>
                  <td>
                    {day.tokens === undefined
                      ? day.recorded
                        ? 'Not reported'
                        : 'No record'
                      : day.tokens.toLocaleString()}
                  </td>
                  <td>{split ? byEngine(day.parts) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <DayColumns
            name="Tokens on a day"
            days={columns}
            ceiling={axisCeiling(peak)}
            formatTick={formatTokenCount}
          />
          {/* Its line is there before the engines are, so the plot keeps its
              height when they arrive. */}
          <ul className="home-dash__legend" aria-label="Engines">
            {(split ? series : []).map((name) => (
              <li key={name}>
                <span
                  className="home-dash__swatch"
                  data-series={name}
                  aria-hidden="true"
                />
                {seriesLabel(name)}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function TasksCard({
  projects,
  tables,
}: {
  projects: HomeDashboardProps['model']['projects'];
  tables: boolean;
}) {
  // The reads Home already holds, by the same keys: no request of their own.
  const tasks = useTasksQuery();
  const sessions = useOrchestrationSessionsQuery();
  const rows = useMemo(
    () => projectTaskRows(tasks.data ?? [], sessions.data ?? [], projects),
    [tasks.data, sessions.data, projects],
  );
  const failure = useRetainedReadFailure(tasks, { held: true });
  if (failure && !tasks.data)
    return (
      <ChartCard title="Open Tasks by Project" period="Now">
        <ReadFailure
          thing="Tasks"
          failure={failure}
          onRetry={() => void tasks.refetch()}
        />
      </ChartCard>
    );
  // A Project with nothing open has no bar; the table still lists it.
  const open = rows.filter((row) => row.open > 0);
  if (open.length === 0)
    return (
      <ChartCard title="Open Tasks by Project" period="Now" busy={!tasks.data}>
        {tasks.data ? (
          <Empty
            variant="compact"
            label="No open Tasks"
            action={
              <Button
                size="sm"
                onClick={() =>
                  requestTaskShaping({
                    projectSlug:
                      projects.length === 1 ? projects[0].slug : undefined,
                  })
                }
              >
                New task
              </Button>
            }
          />
        ) : (
          <SkeletonBlock count={1} label="Loading Tasks" />
        )}
      </ChartCard>
    );
  const shown = tables ? rows : open.slice(0, CHART_ROWS);
  const peak = Math.max(1, ...rows.map((row) => row.open));
  const totals = OPEN_TASK_STATES.map((state) => ({
    state,
    total: rows.reduce((sum, row) => sum + row.states[state], 0),
  })).filter(({ total }) => total > 0);
  const hidden = tables ? 0 : open.length - shown.length;
  return (
    <ChartCard
      title="Open Tasks by Project"
      period={
        hidden > 0
          ? `Now, first ${shown.length} of ${open.length} Projects`
          : 'Now'
      }
      notice={
        failure && (
          <HeldReadNote
            since={tasks.dataUpdatedAt}
            failed
            retrying={failure.retrying}
            onRefresh={() => void tasks.refetch()}
          />
        )
      }
    >
      {tables ? (
        <div className="home-dash__table">
          <table aria-label="Open Tasks by Project">
            <thead>
              <tr>
                <th scope="col">Project</th>
                {totals.map(({ state }) => (
                  <th scope="col" key={state}>
                    {TASK_STATE_LABELS[state]}
                  </th>
                ))}
                <th scope="col">{TASK_SHELF_LABELS.done}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={row.slug ?? row.name}>
                  <th scope="row">{row.name}</th>
                  {totals.map(({ state }) => (
                    <td key={state}>{row.states[state]}</td>
                  ))}
                  <td>{row.done}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <ul className="home-dash__bars">
            {shown.map((row) => {
              const states = OPEN_TASK_STATES.filter(
                (state) => row.states[state] > 0,
              );
              const body = (
                <>
                  <span className="home-dash__bar-name">{row.name}</span>{' '}
                  <span className="home-dash__bar" aria-hidden="true">
                    {states.map((state) => (
                      <span
                        key={state}
                        data-state={state}
                        style={{
                          inlineSize: `${(row.states[state] / peak) * 100}%`,
                        }}
                      />
                    ))}
                  </span>
                  <span className="home-dash__bar-value">
                    {row.open} open
                    <span className="sr-only">
                      {states.length > 0 &&
                        `: ${states.map((state) => `${row.states[state]} ${TASK_STATE_LABELS[state]}`).join(', ')}`}
                      . {row.done} done
                    </span>
                  </span>
                </>
              );
              return (
                <li key={row.slug ?? row.name}>
                  {row.slug ? (
                    <InlineLink
                      to={`/projects/${encodeURIComponent(row.slug)}/layouts/tasks`}
                      className="home-dash__row"
                    >
                      {body}
                    </InlineLink>
                  ) : (
                    <div className="home-dash__row">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
          <ul className="home-dash__legend" aria-label="Task states">
            {totals.map(({ state, total }) => (
              <li key={state}>
                <span
                  className="home-dash__swatch"
                  data-state={state}
                  aria-hidden="true"
                />
                {TASK_STATE_LABELS[state]} {total}
              </li>
            ))}
          </ul>
        </>
      )}
    </ChartCard>
  );
}

function AutomationsCard({ tables }: { tables: boolean }) {
  const scope = useHostRequestAuthorityScope();
  const jobs = useSchedulerJobs();
  const failure = useRetainedReadFailure(jobs, { held: true });
  const online = useOnline();
  const known = jobs.data ?? [];
  const run = automationsWithRuns(known);
  const shown = tables ? run : run.slice(0, CHART_ROWS);
  const runs = tables ? SCHEDULER_RECENT_OUTCOMES_LIMIT : CHART_RUNS;
  return (
    <ChartCard
      title="Automation runs"
      period={
        run.length > shown.length
          ? `First ${shown.length} of ${run.length}, latest ${runs} runs`
          : `Latest ${runs} runs of each, oldest first`
      }
      notice={
        (!online || (failure && jobs.data)) && (
          <HeldReadNote
            since={jobs.dataUpdatedAt}
            failed
            retrying={jobs.isFetching}
            onRefresh={() => void jobs.refetch()}
          />
        )
      }
      to="/automations"
      linkLabel="Automations"
      busy={!jobs.data && !failure && online}
    >
      {failure && !jobs.data && online ? (
        <ReadFailure
          thing="automations"
          failure={failure}
          onRetry={() => void jobs.refetch()}
        />
      ) : !jobs.data ? (
        online && <SkeletonBlock count={1} label="Loading automation runs" />
      ) : run.length === 0 ? (
        <Empty
          variant="compact"
          label={
            known.length === 0
              ? 'No automations yet'
              : known.some((job) => job.recentOutcomes)
                ? 'No runs recorded yet'
                : 'Recent runs unknown'
          }
          action={
            known.length === 0 &&
            scope && (
              <Button
                size="sm"
                onClick={() =>
                  schedulerJobDialogStore.open({ authority: scope })
                }
              >
                New automation
              </Button>
            )
          }
        />
      ) : tables ? (
        <div className="home-dash__table">
          <table aria-label="Automation runs">
            <thead>
              <tr>
                <th scope="col">Automation</th>
                <th scope="col">Latest runs</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((job) => (
                <tr key={`${job.provider}:${job.name}`}>
                  <th scope="row">{jobLabel(job)}</th>
                  <td>{outcomesSummary(job)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <ul className="home-dash__bars home-dash__bars--runs">
            {shown.map((job) => {
              const recent = latestRuns(job, CHART_RUNS);
              const outcomes = recent.recentOutcomes?.outcomes ?? [];
              const failed = outcomes.filter((one) => one === 'failed').length;
              return (
                <li key={`${job.provider}:${job.name}`}>
                  <InlineLink
                    to={`/automations/${encodeURIComponent(job.name)}`}
                    className="home-dash__row"
                  >
                    <span className="home-dash__bar-name">{jobLabel(job)}</span>{' '}
                    <OutcomeCells
                      outcomes={outcomes}
                      label={outcomesSummary(recent)}
                    />
                    <span className="home-dash__bar-value" aria-hidden="true">
                      {failed} failed
                    </span>
                  </InlineLink>
                </li>
              );
            })}
          </ul>
          <OutcomeLegend
            jobs={shown.map((job) => latestRuns(job, CHART_RUNS))}
          />
        </>
      )}
    </ChartCard>
  );
}

function ActivityCard({
  lanes,
  onOpen,
  resolveProjectOpen,
  tables,
}: {
  lanes: HomeWorkLanes;
  onOpen: (item: HomeWorkItem) => void;
  resolveProjectOpen: HomeDashboardProps['resolveProjectOpen'];
  tables: boolean;
}) {
  const stations = useWorkStations();
  // Lanes, not raw work: a snoozed item is out of the lists, so it is out of
  // the chart as well. A chat marked done is still where work has been.
  const rows = buildHeatRows(
    [
      ...lanes.needsYou,
      ...lanes.running,
      ...lanes.idle,
      ...lanes.recentlyFinished,
      ...lanes.settled,
      ...(lanes.done ?? []),
    ],
    lanes.now,
  );
  // One bar is not a comparison. The chart earns its height past one row.
  if (rows.length < 2) return null;
  return (
    <ChartCard
      title="Where the work has been"
      period={`Chats and Tasks updated in ${WINDOW_RANGE_LABEL}${stations}`}
    >
      {tables ? (
        <div className="home-dash__table">
          <table aria-label="Where the work has been">
            <thead>
              <tr>
                <th scope="col">Project</th>
                <th scope="col">Updated</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.project}>
                  <th scope="row">{row.project}</th>
                  <td>{row.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ActivityBars
          rows={rows}
          onOpen={onOpen}
          resolveProjectOpen={resolveProjectOpen}
        />
      )}
    </ChartCard>
  );
}
