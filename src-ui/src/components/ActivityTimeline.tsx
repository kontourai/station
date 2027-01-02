import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import type { DailyStats } from '@kontourai/station-contracts/usage-stats';
import { useActivityUsageQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import {
  formatUsdBreakdown,
  useShowEstimatedCosts,
} from '../lib/cost-formatting';
import './ActivityTimeline.css';
import { DateField } from './DateField';
import { describeReadFailure, ErrorState, SkeletonBlock } from './state';
import { describeDailyHistoryGap } from './usage-stats/period';
import { legacyCostEstimate } from './usage-stats/utils';

// Series rungs are theme tokens, not literals (#2140). These were the dark
// chart palette written into `style={}`, which the theme cannot reach, so the
// light theme painted the same six fills at 2.2-2.7:1 against a white panel
// -- under the 3:1 graphic floor. index.css carries a measured rung per theme.
const AGENT_COLORS = [
  'var(--accent-primary)',
  'var(--series-1)',
  'var(--series-2)',
  'var(--series-3)',
  'var(--series-4)',
  'var(--series-5)',
  'var(--series-6)',
];

function fmt(d: Date) {
  return d.toISOString().split('T')[0];
}
function shortAgent(a: string) {
  return a.startsWith('kiro-') ? a.slice(5) : a.split(':').pop() || a;
}

export function ActivityTimeline() {
  const showEstimates = useShowEstimatedCosts();
  const [fromDate, setFromDate] = useState(() =>
    fmt(new Date(Date.now() - 13 * MS_PER_DAY)),
  );
  const [toDate, setToDate] = useState(() => fmt(new Date()));
  const [hoverDate, setHoverDate] = useState<string | null>(null);

  const {
    data,
    isLoading: loading,
    isError,
    error,
    refetch,
  } = useActivityUsageQuery(fromDate, toDate);

  // archive#771: this used to fall straight through to `!data?.byDate` on a
  // settled error, so a failed read vanished — no chart, no message, no
  // console trace. Cached data from a prior successful load still renders
  // (never blank a working page on a refetch failure).
  if (loading && !data)
    return <SkeletonBlock count={1} label="Loading activity" />;
  if (isError) {
    return (
      <ErrorState
        title="Couldn't load activity"
        description={describeReadFailure(error)}
        action={
          <button type="button" onClick={() => refetch()}>
            Retry
          </button>
        }
      />
    );
  }
  if (!data?.byDate) return null;

  const dates: string[] = [];
  const d = new Date(fromDate);
  const end = new Date(toDate);
  while (d <= end) {
    dates.push(fmt(d));
    d.setUTCDate(d.getUTCDate() + 1);
  }

  const agentSet = new Set<string>();
  let reportedCost: number | undefined;
  let estimatedCost: number | undefined;
  for (const day of Object.values(data.byDate) as DailyStats[]) {
    for (const a of Object.keys(day.byAgent)) agentSet.add(a);
    if (day.reportedCostUsd !== undefined)
      reportedCost = (reportedCost ?? 0) + day.reportedCostUsd;
    const estimate = day.estimatedCostUsd ?? legacyCostEstimate(day);
    if (estimate !== undefined) estimatedCost = (estimatedCost ?? 0) + estimate;
  }
  const totalCost = formatUsdBreakdown(
    reportedCost,
    estimatedCost,
    showEstimates,
  );
  const agents = Array.from(agentSet);
  const agentColorMap: Record<string, string> = {};
  agents.forEach((a, i) => {
    agentColorMap[a] = AGENT_COLORS[i % AGENT_COLORS.length];
  });

  const maxMessages = Math.max(
    1,
    ...dates.map((d) => data.byDate[d]?.messages || 0),
  );
  const hoverDay: DailyStats | undefined = hoverDate
    ? data.byDate[hoverDate]
    : undefined;
  const hoverCost =
    hoverDay &&
    formatUsdBreakdown(
      hoverDay.reportedCostUsd,
      hoverDay.estimatedCostUsd ?? legacyCostEstimate(hoverDay),
      showEstimates,
    );
  const historyGap = describeDailyHistoryGap(
    data.lifetime?.engineUsageCoverage,
    data.snapshot,
    data.unallocated?.date,
  );

  return (
    <div>
      <p>
        {data.snapshot?.projection === 'retained-source-v1'
          ? 'UTC daily history · Dated retained observations.'
          : 'UTC daily history · Station-recorded messages only.'}
      </p>
      {historyGap && <p>{historyGap}</p>}
      {/* Date range picker */}
      <div className="timeline-date-picker">
        <label className="timeline-label" htmlFor="timeline-from-date">
          From:
        </label>
        <DateField
          id="timeline-from-date"
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
          className="timeline-date-input"
        />
        <label className="timeline-label" htmlFor="timeline-to-date">
          To:
        </label>
        <DateField
          id="timeline-to-date"
          value={toDate}
          onChange={(e) => setToDate(e.target.value)}
          className="timeline-date-input"
        />
      </div>

      {/* Summary bar */}
      {(() => {
        const rs = data.rangeSummary;
        const streak = data.lifetime?.streak ?? 0;
        return (
          <div className="timeline-summary">
            <span>
              Current Streak: <strong>{streak} days</strong>
            </span>
            <span>
              Days Active:{' '}
              <strong>
                {rs?.activeDays ?? 0}/{rs?.totalDays ?? dates.length}
              </strong>
            </span>
            <span>
              Total:{' '}
              <strong>{(rs?.totalMessages ?? 0).toLocaleString()} msgs</strong>
            </span>
            <span>
              Avg/Day: <strong>{(rs?.avgPerDay ?? 0).toFixed(1)} msgs</strong>
            </span>
            {totalCost && (
              <span>
                Cost: <strong>{totalCost}</strong>
              </span>
            )}
          </div>
        );
      })()}

      {/* Chart + hover detail */}
      <div className="timeline-chart-wrap">
        {/* Hover tooltip */}
        {hoverDate && hoverDay && (
          <div data-testid="chart-tooltip" className="timeline-tooltip">
            <div className="timeline-tooltip-date">
              {new Date(`${hoverDate}T12:00:00`).toLocaleDateString(undefined, {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
              })}
            </div>
            <div className="timeline-tooltip-stats">
              ({hoverDay.messages} messages{hoverCost && ` · ${hoverCost}`})
            </div>
            {Object.entries(hoverDay.byAgent)
              .sort(([, a], [, b]) => (b as number) - (a as number))
              .map(([agent, count]: [string, unknown]) => (
                <div key={agent} className="timeline-tooltip-agent">
                  <span
                    className="timeline-agent-dot"
                    style={{ background: agentColorMap[agent] }}
                  />
                  <span className="timeline-tooltip-agent-name">
                    {shortAgent(agent)}
                  </span>
                  <span className="timeline-tooltip-agent-count">
                    {count as number}
                  </span>
                </div>
              ))}
          </div>
        )}

        {/* Stacked bar chart */}
        <div className="timeline-bars-container">
          {/* Y-axis labels */}
          <div className="timeline-y-axis">
            <span>{maxMessages}</span>
            <span>{Math.round(maxMessages / 2)}</span>
            <span>0</span>
          </div>
          {/* Bars */}
          <div className="timeline-bars">
            {dates.map((date) => {
              const day = data.byDate[date];
              const isHovered = date === hoverDate;
              const totalH =
                day && day.messages > 0
                  ? (day.messages / maxMessages) * 100
                  : 0;
              return (
                <div
                  key={date}
                  data-testid={`chart-col-${date}`}
                  className="timeline-bar-col"
                >
                  <div
                    data-testid={`chart-hover-${date}`}
                    onPointerEnter={() => setHoverDate(date)}
                    onPointerLeave={() => setHoverDate(null)}
                    className="timeline-bar-hover-target"
                  />
                  <div
                    className="timeline-bar-visual"
                    style={{
                      height: totalH > 0 ? `${totalH}%` : '2px',
                      opacity: hoverDate && !isHovered ? 0.4 : 1,
                    }}
                  >
                    {totalH > 0 ? (
                      <div className="timeline-bar-stack">
                        {agents.map((agent) => {
                          const count = day!.byAgent[agent] || 0;
                          if (!count) return null;
                          const pct = (count / day!.messages) * 100;
                          return (
                            <div
                              key={agent}
                              style={{
                                height: `${pct}%`,
                                minHeight: 2,
                                background: agentColorMap[agent],
                              }}
                            />
                          );
                        })}
                      </div>
                    ) : (
                      <div className="timeline-bar-empty" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* X-axis labels */}
      <div className="timeline-x-axis">
        {dates.map((date, i) => (
          <div key={date} className="timeline-x-label">
            {i % Math.max(1, Math.floor(dates.length / 7)) === 0
              ? date.slice(5)
              : ''}
          </div>
        ))}
      </div>

      {/* Legend */}
      <div className="timeline-legend">
        {agents.map((agent) => (
          <span key={agent} className="timeline-legend-item">
            <span
              className="timeline-legend-swatch"
              style={{ background: agentColorMap[agent] }}
            />
            {shortAgent(agent)}
          </span>
        ))}
      </div>
    </div>
  );
}
