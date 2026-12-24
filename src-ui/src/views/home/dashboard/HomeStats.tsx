import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { useApiQuery, useSchedulerJobs } from '@kontourai/station-sdk';
import {
  fetchUsageRollup,
  useUsageRollupQuery,
} from '@kontourai/station-sdk/usage-rollup-query';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Button } from '../../../components/Button';
import { InlineLink } from '../../../components/InlineLink';
import { TimeGlyph, WarningGlyph } from '../../../components/icons/Glyph';
import { jobLabel } from '../../../components/scheduler/jobName';
import {
  Empty,
  HeldReadNote,
  SkeletonBlock,
  useRetainedReadFailure,
} from '../../../components/state';
import type { RetainedReadFailure } from '../../../components/state/useRetainedReadFailure';
import { useHostRequestAuthorityScope } from '../../../contexts/ApiBaseContext';
import { schedulerJobDialogStore } from '../../../contexts/scheduler-job-dialog-store';
import { useActiveStationName } from '../../../hooks/useActiveStationName';
import { useKeepTrying } from '../../../hooks/useKeepTrying';
import { useOnline } from '../../../hooks/useOnline';
import { useShowEstimatedCosts } from '../../../lib/cost-formatting';
import { formatTokenCount } from '../../../utils/formatTokenCount';
import { outcomesSummary } from '../../schedule/automationRow';
import { OutcomeCells, OutcomeLegend } from '../../schedule/OutcomeStrip';
import {
  HOME_CHARTS,
  type HomeChart,
  writeCardSizes,
} from '../home-card-sizes';
import { type DayColumn, DayColumns } from './DayColumns';
import {
  automationsWithRuns,
  axisCeiling,
  coverageNote,
  DASHBOARD_DAYS,
  engineSeries,
  latestRuns,
  MAX_ENGINE_SERIES,
  observedEngines,
  type TokenDay,
  tokenDays,
  UNSPLIT_SERIES,
  usageCost,
  usageTokens,
} from './home-dashboard-model';
import './HomeStats.css';

/** What fits the height a chart holds from the first paint. */
const CHART_ROWS = 3;
/** Fewer than the table's, so an automation's name keeps its room. */
const CHART_RUNS = 8;
/** Home stays open for hours; its figures need not follow every turn. */
export const USAGE_READ = {
  staleTime: 60_000,
  refetchInterval: 300_000,
  retry: false,
} as const;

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

function useHomeUsage() {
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
  const failure = useRetainedReadFailure(usage, { held: true });
  const online = useOnline();
  // A failed refresh keeps the last answer, with its age. One this device may
  // no longer read does not.
  const data = failure && !failure.retryable ? undefined : usage.data;
  useKeepTrying(failure?.retryable === true, () => void usage.refetch());
  useKeepTrying(split.isError, () => void split.refetch());
  return {
    usage,
    split,
    data,
    failure,
    online,
    stale: Boolean(data) && (failure !== null || !online),
  };
}

/**
 * How it has been going: the tokens of the last 14 days and how each
 * automation's latest runs ended, in one card.
 *
 * A chart with figures has its full height and one without is a single row,
 * so an empty Station has no tall empty boxes. Each starts at the size it had
 * last time; charts that turn out to have figures grow together, once both
 * reads have answered, and none shrinks while the page is open.
 */
export function HomeStats({
  apiBase,
  fullCharts,
  onFull,
}: {
  apiBase: string;
  fullCharts: readonly HomeChart[];
  /** Told which charts are full, for the page to keep its place by. */
  onFull: (charts: string) => void;
}) {
  const [tables, setTables] = useState(false);
  const station = useActiveStationName();
  const usage = useHomeUsage();
  const jobs = useSchedulerJobs();
  const jobsFailure = useRetainedReadFailure(jobs, { held: true });
  /** Whether each has figures; undefined until its read answers. */
  const hasFigures: Record<HomeChart, boolean | undefined> = {
    tokens: usage.data && (usageTokens(usage.data.rows) ?? 0) > 0,
    automations: jobs.data && automationsWithRuns(jobs.data).length > 0,
  };
  const answered =
    !usage.online ||
    Boolean((usage.data || usage.failure) && (jobs.data || jobsFailure));
  const [full, setFull] = useState(fullCharts);
  const grown = HOME_CHARTS.filter(
    (chart) => answered && hasFigures[chart] && !full.includes(chart),
  );
  if (grown.length > 0) setFull([...full, ...grown]);
  const next = HOME_CHARTS.filter(
    (chart) => hasFigures[chart] ?? fullCharts.includes(chart),
  ).join();
  useEffect(() => {
    if (answered)
      writeCardSizes(apiBase, {
        charts: HOME_CHARTS.filter((chart) => next.split(',').includes(chart)),
      });
  }, [apiBase, next, answered]);
  const sizes = full.join();
  useEffect(() => onFull(sizes), [onFull, sizes]);
  return (
    <section className="home-board__stats" aria-labelledby="home-stats-heading">
      <div className="home-board__heading">
        <h2 id="home-stats-heading">The last {DASHBOARD_DAYS} days</h2>
        {station && <p>on {station}</p>}
        <div className="home-board__heading-actions">
          <Button
            variant="ghost"
            tone="link"
            className="home-board__link"
            aria-pressed={tables}
            onClick={() => setTables(!tables)}
          >
            {tables ? 'Show charts' : 'Show tables'}
          </Button>
          <InlineLink to="/usage" className="home-board__link">
            Usage
          </InlineLink>
        </div>
      </div>
      <div className="home-board__card home-stats">
        <TokensPane
          answer={usage}
          full={full.includes('tokens')}
          tables={tables}
        />
        <AutomationsPane
          jobs={jobs}
          failure={jobsFailure}
          full={full.includes('automations')}
          tables={tables}
        />
      </div>
    </section>
  );
}

/** "about $78 without Codex": what the engines and Station's prices add up to. */
function costWords(
  split: Parameters<typeof usageCost>[0],
  showEstimates: boolean,
  /** There are engines beyond the ones read one by one. */
  more: boolean,
): string | undefined {
  const { costs, without } = usageCost(split, showEstimates);
  if (costs.length === 0) return undefined;
  const digits = (amount: number) => (amount >= 10 ? 0 : 2);
  const sum = costs
    .map(({ currency, amount }) =>
      /^[A-Z]{3}$/.test(currency)
        ? new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency,
            minimumFractionDigits: digits(amount),
            maximumFractionDigits: digits(amount),
          }).format(amount)
        : `${amount.toFixed(digits(amount))} ${currency}`,
    )
    .join(' and ');
  const missing = without.map(seriesLabel);
  if (more) missing.push('others');
  if (missing.length === 0) return `about ${sum}`;
  return `about ${sum} without ${
    missing.length > 2 ? 'some engines' : missing.join(' and ')
  }`;
}

function TokensPane({
  answer: { usage, split, data, failure, stale, online },
  full,
  tables,
}: {
  answer: ReturnType<typeof useHomeUsage>;
  full: boolean;
  tables: boolean;
}) {
  const showEstimates = useShowEstimatedCosts();
  const tokens = usageTokens(data?.rows ?? []);
  const cost =
    data &&
    split.data &&
    costWords(
      split.data,
      showEstimates,
      observedEngines(data.coverage).length > split.data.length,
    );
  const note = data ? coverageNote(data.coverage) : null;
  return (
    <Pane
      chart="tokens"
      title="Tokens"
      figure={tokens ? formatTokenCount(tokens) : undefined}
      about={['tokens', cost].filter(Boolean).join(' · ')}
      period={[note, 'By engine, each UTC day'].filter(Boolean).join(' · ')}
      full={full}
      says={
        !data || tokens
          ? undefined
          : data.rows.length
            ? 'No tokens reported in this period'
            : 'No usage recorded in this period'
      }
      failed={
        failure && !data && online ? { thing: 'usage', failure } : undefined
      }
      busy={!data && !failure && online}
      notice={
        stale || (!online && !data) ? (
          <HeldReadNote since={usage.dataUpdatedAt} failed />
        ) : split.isError && data ? (
          <CardNotice text="Engines didn’t load" />
        ) : null
      }
    >
      {tokens && data ? (
        <TokensChart usage={data} split={split.data} tables={tables} />
      ) : null}
    </Pane>
  );
}

function AutomationsPane({
  jobs,
  failure,
  full,
  tables,
}: {
  jobs: ReturnType<typeof useSchedulerJobs>;
  failure: ReturnType<typeof useRetainedReadFailure>;
  full: boolean;
  tables: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  const online = useOnline();
  const known = jobs.data ?? [];
  const run = automationsWithRuns(known);
  const shown = tables ? run : run.slice(0, CHART_ROWS);
  return (
    <Pane
      chart="automations"
      title="Automations"
      period={
        run.length > shown.length
          ? `${shown.length} of ${run.length}, latest runs of each, oldest first`
          : 'Latest runs of each, oldest first'
      }
      full={full}
      says={
        !jobs.data || run.length
          ? undefined
          : known.length === 0
            ? 'No automations yet'
            : known.some((job) => job.recentOutcomes)
              ? 'No runs recorded yet'
              : 'Recent runs unknown'
      }
      failed={
        failure && !jobs.data && online
          ? { thing: 'automations', failure }
          : undefined
      }
      action={
        jobs.data && known.length === 0 && scope ? (
          <Button
            size="sm"
            onClick={() => schedulerJobDialogStore.open({ authority: scope })}
          >
            New automation
          </Button>
        ) : null
      }
      busy={!jobs.data && !failure && online}
      notice={
        !online || (failure && jobs.data) ? (
          <HeldReadNote since={jobs.dataUpdatedAt} failed />
        ) : null
      }
    >
      {run.length === 0 ? null : tables ? (
        <div className="home-stats__table">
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
          <ul className="home-stats__bars home-stats__bars--runs">
            {shown.map((job) => {
              const recent = latestRuns(job, CHART_RUNS);
              const outcomes = recent.recentOutcomes?.outcomes ?? [];
              const failed = outcomes.filter((one) => one === 'failed').length;
              return (
                <li key={`${job.provider}:${job.name}`}>
                  <InlineLink
                    to={`/automations/${encodeURIComponent(job.name)}`}
                    className="home-stats__row"
                  >
                    <span className="home-stats__bar-name">
                      <span className="home-stats__icon" aria-hidden="true">
                        <TimeGlyph />
                      </span>
                      <span>{jobLabel(job)}</span>
                    </span>{' '}
                    <OutcomeCells
                      outcomes={outcomes}
                      label={outcomesSummary(recent)}
                    />
                    <span className="home-stats__bar-value" aria-hidden="true">
                      {failed > 0 && `${failed} failed`}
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
    </Pane>
  );
}

/** One chart: its figure in words, then the chart; or one row without. */
function Pane({
  chart,
  title,
  figure,
  about,
  period,
  says,
  full,
  notice,
  failed,
  action,
  busy,
  children,
}: {
  chart: HomeChart;
  title: string;
  /** The number the chart adds up to. */
  figure?: string;
  /** What that number is, after it. */
  about?: string;
  period: string;
  /** What it says when it has no figures. */
  says?: string;
  /** Whether it has the height of a chart, or of one row. */
  full: boolean;
  /** What is wrong with these figures, in the period's own line. */
  notice?: ReactNode;
  /** A read that failed with nothing held. */
  failed?: { thing: string; failure: RetainedReadFailure };
  /** How to start, beside the name. */
  action?: ReactNode;
  busy: boolean;
  children?: ReactNode;
}) {
  const line =
    notice ||
    (failed ? (
      <CardNotice
        text={`Couldn't load ${failed.thing}`}
        trying={failed.failure.retryable}
      />
    ) : (
      <p>{(!full && says) || period}</p>
    ));
  return (
    <section
      className="home-stats__pane"
      aria-label={title}
      aria-busy={busy || undefined}
      data-chart={chart}
      data-full={full || undefined}
    >
      <div className="home-stats__heading">
        <h3>
          {figure ? (
            <>
              <strong>{figure}</strong> {about}
            </>
          ) : (
            title
          )}
        </h3>
        {action && <div className="home-stats__action">{action}</div>}
        {line}
      </div>
      {!full ? null : busy || failed ? (
        <SkeletonBlock count={1} label={`Loading ${title}`} />
      ) : (
        children || (says && <Empty variant="compact" label={says} />)
      )}
    </section>
  );
}

/**
 * Something that did not load, said in a heading's own line. Nothing is asked
 * of the person: it is read again until it answers (`useKeepTrying`).
 */
export function CardNotice({
  text,
  trying = true,
  inRows = false,
}: {
  text: string;
  /** False for what trying again cannot change, such as a refusal. */
  trying?: boolean;
  /** The rows say it too, so a narrow heading keeps its room. */
  inRows?: boolean;
}) {
  return (
    <div
      className="held-read-note"
      role="status"
      data-in-rows={inRows || undefined}
    >
      <span className="held-read-note__glyph" aria-hidden="true">
        <WarningGlyph />
      </span>
      <span>
        {text}
        {trying && <span className="home-board__trying"> · Trying again</span>}
      </span>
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
        <div className="home-stats__table">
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
          <ul className="home-stats__legend" aria-label="Engines">
            {(split ? series : []).map((name) => (
              <li key={name}>
                <span
                  className="home-stats__swatch"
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
