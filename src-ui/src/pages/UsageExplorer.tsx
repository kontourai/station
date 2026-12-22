import { useConnections } from '@kontourai/station-connect';
import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import type {
  DailyStats,
  UsageStats,
} from '@kontourai/station-contracts/usage-stats';
import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { ActivityTimeline } from '../components/ActivityTimeline';
import { Button } from '../components/Button';
import { AchievementsBadge } from '../components/badges/AchievementsBadge';
import { useAccountIdentity } from '../components/header/AccountIdentity';
import {
  CalendarGlyph,
  ChartGlyph,
  DashboardGlyph,
  GlobeGlyph,
  MonitorGlyph,
  SparkleGlyph,
  TerminalGlyph,
  TimeGlyph,
} from '../components/icons/Glyph';
import { InsightsDashboard } from '../components/monitoring/InsightsDashboard';
import { Empty, ErrorState, SkeletonBlock } from '../components/state';
import {
  DelegatedRuns,
  useDelegatedRunsEnabled,
} from '../components/usage-stats/DelegatedRuns';
import { describeDailyHistoryGap } from '../components/usage-stats/period';
import { StationUsagePanel } from '../components/usage-stats/StationUsagePanel';
import { UsageRollupPanel } from '../components/usage-stats/UsageRollupPanel';
import {
  UsagePeriodSection,
  UsageStatsPanel,
} from '../components/usage-stats/UsageStatsPanel';
import {
  formatRecordedCost,
  legacyCostEstimate,
} from '../components/usage-stats/utils';
import { useAnalytics } from '../contexts/AnalyticsContext';
import { useAuth } from '../contexts/AuthContext';
import { navigationStore } from '../contexts/navigation-store';
import { pluginRegistry } from '../core/PluginRegistry';
import { useShowEstimatedCosts } from '../lib/cost-formatting';
import { StationPicker } from './StationPicker';
import { bounds, defaults, type Layout, LayoutEditor } from './UsageLayout';

function measure(
  day: DailyStats,
  metric: Layout['metric'],
  estimates: boolean,
) {
  switch (metric) {
    case 'Messages':
      return day.messages;
    case 'Input tokens':
      return !day.tokenReports?.input ? undefined : day.inputTokens;
    case 'Output tokens':
      return !day.tokenReports?.output ? undefined : day.outputTokens;
    case 'Cost': {
      const estimate = estimates
        ? (day.estimatedCostUsd ?? legacyCostEstimate(day))
        : undefined;
      return estimate === undefined
        ? day.reportedCostUsd
        : (day.reportedCostUsd ?? 0) + estimate;
    }
  }
}
function ActivityStrip({
  stats,
  layout,
  from,
  to,
}: {
  stats: UsageStats;
  layout: Layout;
  from: string;
  to: string;
}) {
  const estimates = useShowEstimatedCosts();
  const start = Date.parse(from);
  const length = 1 + (Date.parse(to) - start) / MS_PER_DAY;
  if (length < 2 || length > 31) return null;
  const days = Array.from({ length }, (_, i) => {
    const date = new Date(start + i * MS_PER_DAY).toISOString().slice(0, 10);
    const day = stats.byDate[date];
    const value = day ? measure(day, layout.metric, estimates) : undefined;
    const label =
      day && layout.metric === 'Cost'
        ? formatRecordedCost(day, estimates, 4)
        : (value?.toLocaleString() ?? 'Not recorded');
    return { date, value, label };
  });
  const peak = Math.max(0, ...days.map((d) => d.value ?? 0));
  const measured = days.filter((d) => d.value !== undefined).length;
  return (
    <figure className="account-strip">
      <figcaption>
        {layout.metric}
        <span>
          {measured} of {length} days recorded
        </span>
      </figcaption>
      <div
        role="img"
        aria-label={
          layout.metric +
          ' by day, ' +
          measured +
          ' of ' +
          length +
          ' days recorded'
        }
      >
        {days.map((d) => (
          <span
            key={d.date}
            title={d.date + ' · ' + d.label}
            data-measured={d.value !== undefined}
            style={{
              opacity:
                d.value === undefined
                  ? 1
                  : 0.25 + 0.75 * (peak ? d.value / peak : 0),
            }}
          />
        ))}
      </div>
    </figure>
  );
}
function DailyRecords({
  stats,
  layout,
}: {
  stats: UsageStats;
  layout: Layout;
}) {
  const estimates = useShowEstimatedCosts();
  const [sort, setSort] = useState('Newest');
  const range = bounds(layout);
  const rows = Object.entries(stats.byDate)
    .filter(([date]) => !range || (date >= range.from && date <= range.to))
    .map(([date, day]) => {
      const value = measure(day, layout.metric, estimates);
      return {
        date,
        value,
        label:
          layout.metric === 'Cost'
            ? formatRecordedCost(day, estimates, 4)
            : (value?.toLocaleString() ?? 'Not reported'),
      };
    })
    .sort((a, b) =>
      sort === 'Highest'
        ? (b.value ?? -1) - (a.value ?? -1)
        : sort === 'Oldest'
          ? a.date.localeCompare(b.date)
          : b.date.localeCompare(a.date),
    );
  const peak = rows.reduce((m, row) => Math.max(m, row.value ?? 0), 0);
  if (!rows.length)
    return range && !layout.hidden.includes('Summary') ? null : (
      <Empty variant="compact" label="Nothing recorded for these dates" />
    );
  return (
    <section className="profile-card">
      <div className="account-line">
        <h2>{layout.metric} by UTC day</h2>
        <Select
          aria-label="Sort daily records"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          {['Newest', 'Oldest', 'Highest'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Select>
        <Button
          variant="ghost"
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob(
                [
                  JSON.stringify(
                    {
                      metric: layout.metric,
                      period: range
                        ? { from: range.from, to: range.to }
                        : 'All recorded days',
                      rows,
                    },
                    null,
                    2,
                  ),
                ],
                { type: 'application/json' },
              ),
            );
            const a = document.createElement('a');
            a.href = url;
            a.download = 'station-daily-usage.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          Export JSON
        </Button>
      </div>
      <p>Recorded days only. Missing days are omitted.</p>
      <ol className="account-records" data-compact={layout.compact}>
        {rows.map((row) => (
          <li key={row.date}>
            <time>{row.date}</time>
            <span>
              {layout.bars && row.value !== undefined && (
                <meter aria-hidden="true" value={row.value} max={peak || 1} />
              )}
            </span>
            <strong>{row.label}</strong>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Overview({ storageKey }: { storageKey: string }) {
  const { usageStats: stats, error, retryUsage, loading } = useAnalytics();
  const { preferences } = useAccountIdentity();
  const [layout, change] = useState(defaults);
  const range = bounds(layout);
  if (!stats && loading)
    return <SkeletonBlock count={3} label="Loading usage" />;
  if (!stats || error)
    return (
      <ErrorState
        title="Usage unavailable"
        action={<Button onClick={() => void retryUsage()}>Retry</Button>}
      />
    );
  const gap = describeDailyHistoryGap(
    stats.lifetime.engineUsageCoverage,
    stats.snapshot,
    stats.unallocated?.date,
  );
  return (
    <>
      <LayoutEditor storageKey={storageKey} layout={layout} change={change} />
      {stats.snapshot?.engineUsage === 'unavailable' && (
        <p role="status">Engine usage unavailable. Totals may be incomplete.</p>
      )}
      {gap && <p>{gap}</p>}
      {range === false ? (
        <ErrorState
          variant="compact"
          title="Choose an ordered range of up to 366 days."
        />
      ) : layout.order.every((w) => layout.hidden.includes(w)) ? (
        <p>Select a widget in Customize to display activity.</p>
      ) : (
        layout.order.map((widget) => {
          if (layout.hidden.includes(widget)) return null;
          if (widget === 'Daily records')
            return <DailyRecords key={widget} stats={stats} layout={layout} />;
          const period = widget === 'Comparison' ? range?.previous : range;
          return (
            <section key={widget} className="profile-card account-summary">
              <h2>{widget === 'Comparison' ? 'Previous period' : 'Summary'}</h2>
              {period ? (
                <>
                  <small className="account-dates">
                    <CalendarGlyph /> {period.from} – {period.to} UTC
                  </small>
                  {layout.bars && (
                    <ActivityStrip
                      stats={stats}
                      layout={layout}
                      from={period.from}
                      to={period.to}
                    />
                  )}
                  <UsagePeriodSection from={period.from} to={period.to} />
                </>
              ) : widget === 'Summary' ? (
                <UsageStatsPanel lifetimeOnly />
              ) : (
                <p>Select a bounded period to compare.</p>
              )}
            </section>
          );
        })
      )}
      {stats.snapshot && (
        <small>
          Last rebuild ·{' '}
          {new Date(stats.snapshot.rescannedAt).toLocaleString(undefined, {
            timeZone: preferences.zone || undefined,
            timeZoneName: 'short',
          })}
        </small>
      )}
    </>
  );
}

function Maintenance({ guardOwner }: { guardOwner: string }) {
  const { rescan } = useAnalytics();
  const [status, setStatus] = useState('');
  return (
    <>
      <Button
        disabled={status === 'Rebuilding…'}
        onClick={async () => {
          setStatus('Rebuilding…');
          try {
            await rescan();
            setStatus('Rebuilt usage');
          } catch {
            setStatus('Usage rebuild failed');
          }
        }}
      >
        Rebuild usage
      </Button>
      <span role="status">{status}</span>
      <InsightsDashboard guardOwner={guardOwner} />
    </>
  );
}

export function UsageExplorer({
  station,
  operator,
}: {
  station?: string;
  operator: boolean;
}) {
  const { user } = useAuth();
  const fleet = useDelegatedRunsEnabled();
  const [view, setView] = useState('Overview');
  const guardOwner = useId();
  const views = [
    'Overview',
    ...(fleet ? ['Delegated runs'] : []),
    'History',
    'Milestones',
    ...(operator ? ['Breakdown', 'Across Stations', 'Diagnostics'] : []),
  ];
  const current = views.includes(view) ? view : 'Overview';
  const { activeConnection } = useConnections();
  const key = JSON.stringify([
    'station.usage.views.v1',
    activeConnection?.environmentId ?? activeConnection?.id ?? station,
    user?.alias,
  ]);
  return (
    <>
      <div className="account-banner">
        <span className="account-scope-icon">
          {current === 'Across Stations' ? <GlobeGlyph /> : <MonitorGlyph />}
        </span>
        <div>
          <small>Reporting scope</small>
          <h2>
            {current === 'Across Stations'
              ? 'All authorized Stations'
              : station || 'Connected Station'}
          </h2>
        </div>
      </div>
      <StationPicker section="usage" />
      <nav aria-label="Usage views" className="account-views">
        {views.map((v) => (
          <Button
            key={v}
            variant={v === current ? 'primary' : 'ghost'}
            aria-pressed={current === v}
            onClick={() => {
              if (v === current) return;
              navigationStore.runNavigationGuards(() => setView(v), undefined, {
                owner: guardOwner,
              });
            }}
          >
            {
              {
                Overview: <DashboardGlyph />,
                'Delegated runs': <MonitorGlyph />,
                History: <TimeGlyph />,
                Milestones: <SparkleGlyph />,
                Breakdown: <ChartGlyph />,
                'Across Stations': <GlobeGlyph />,
                Diagnostics: <TerminalGlyph />,
              }[v]
            }
            {v}
          </Button>
        ))}
      </nav>
      {current === 'Overview' && <Overview key={key} storageKey={key} />}
      {current === 'Breakdown' && (
        <>
          <p>All time · independent of the overview period</p>
          <StationUsagePanel initiallyExpanded explorer />
        </>
      )}
      {current === 'Delegated runs' && <DelegatedRuns />}
      {current === 'History' && <ActivityTimeline />}
      {current === 'Milestones' && (
        <AchievementsBadge links={pluginRegistry.getLinks('achievements')} />
      )}
      {current === 'Across Stations' && <UsageRollupPanel />}
      {current === 'Diagnostics' && <Maintenance guardOwner={guardOwner} />}
    </>
  );
}
