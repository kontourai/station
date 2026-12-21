import type {
  TokenReports,
  UsageStats,
} from '@kontourai/station-contracts/usage-stats';
import { StationHttpError } from '@kontourai/station-sdk';
import { useStationUsageQuery } from '@kontourai/station-sdk/station-usage-query';
import { useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  formatUsdBreakdown,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { Button } from '../Button';
import { ChoiceMenu } from '../ChoiceMenu';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { TokenCostDetails, UsageDetails } from './UsageDetails';
import { UsageTable } from './UsageTable';
import './UsageRollupPanel.css';
import './StationUsagePanel.css';

type Group = 'provider' | 'model' | 'principal' | 'date';
interface Row {
  id: string;
  label: string;
  messages: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  tokenReports?: TokenReports;
  reportedCostUsd?: number;
  estimatedCostUsd?: number;
}

function rowsFor(stats: UsageStats, group: Group): Row[] {
  const rows: Row[] =
    group === 'principal'
      ? Object.entries(stats.byPrincipal ?? {}).map(([id, entry]) => ({
          id: `${group}:${id}`,
          label: entry.principal.display,
          ...entry.usage,
        }))
      : Object.entries(
          group === 'provider'
            ? (stats.byProvider ?? {})
            : group === 'model'
              ? stats.byModel
              : stats.byDate,
        ).map(([id, usage]) => ({ id: `${group}:${id}`, label: id, ...usage }));
  const unknown = stats.unallocated?.[group];
  if (unknown)
    rows.push({
      id: 'unallocated',
      label: 'Unknown / unallocated',
      ...unknown,
    });
  return rows.sort(
    (a, b) => b.messages - a.messages || a.label.localeCompare(b.label),
  );
}

const amount = (value: number | undefined) =>
  value === undefined ? '—' : `${value.toFixed(4)} USD`;

export function StationUsagePanel({
  initiallyExpanded = false,
  explorer = false,
}: {
  initiallyExpanded?: boolean;
  explorer?: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  const showEstimates = useShowEstimatedCosts();
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [group, setGroup] = useState<Group>('provider');
  const query = useStationUsageQuery(scope ?? undefined, {
    enabled: expanded,
    keepPreviousData: false,
  });
  const overview = scope?.isCurrent() && !query.error ? query.data : undefined;
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('Messages');
  const rows = overview
    ? rowsFor(overview.stats, group).filter((row) =>
        row.label
          .toLocaleLowerCase()
          .includes(search.trim().toLocaleLowerCase()),
      )
    : [];
  if (sort === 'Name') rows.sort((a, b) => a.label.localeCompare(b.label));
  if (sort === 'Reported cost')
    rows.sort((a, b) => (b.reportedCostUsd ?? -1) - (a.reportedCostUsd ?? -1));
  const hasCost = rows.some((row) => row.reportedCostUsd !== undefined);
  const peak = rows.reduce((max, row) => Math.max(max, row.messages), 1);
  return (
    <section
      className="usage-rollup station-usage"
      aria-labelledby="station-usage-title"
    >
      <div className="usage-rollup__header">
        <div>
          <h3 id="station-usage-title">This Station</h3>
          <p>Operator view · local usage only</p>
        </div>
        <Button
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Hide overview' : 'View station usage'}
        </Button>
      </div>
      {expanded &&
        (!scope ? (
          <p>Connect to this Station to read its overview.</p>
        ) : query.isLoading ? (
          <SkeletonBlock count={2} label="Loading station usage" />
        ) : query.error ? (
          <ErrorState
            variant="compact"
            title="Station overview unavailable"
            description={
              query.error instanceof StationHttpError &&
              [401, 403].includes(query.error.status)
                ? 'Local operator access is required. Automatic refresh is paused.'
                : 'The current connection could not read this instance.'
            }
            action={
              <Button size="sm" onClick={() => void query.refetch()}>
                Retry
              </Button>
            }
          />
        ) : overview ? (
          <>
            <dl className="station-usage__totals">
              <div>
                <dt>Messages / turns</dt>
                <dd>
                  {overview.stats.lifetime.totalMessages.toLocaleString()}
                </dd>
              </div>
              <div>
                <dt>Conversations</dt>
                <dd>
                  {overview.stats.lifetime.totalConversations.toLocaleString()}
                </dd>
              </div>
              <div>
                <dt>Reported cost</dt>
                <dd>{amount(overview.stats.lifetime.reportedCostUsd)}</dd>
              </div>
              {showEstimates && (
                <div>
                  <dt>Estimate</dt>
                  <dd>
                    {formatUsdBreakdown(
                      undefined,
                      overview.stats.lifetime.estimatedCostUsd,
                      showEstimates,
                      4,
                    ) ?? '—'}
                  </dd>
                </div>
              )}
            </dl>
            <div className="usage-rollup__controls">
              <ChoiceMenu<Group>
                showLabel
                label="Breakdown"
                value={group}
                onChange={(value) => {
                  setSearch('');
                  setGroup(value);
                }}
                options={[
                  { id: 'provider', label: 'Provider / engine' },
                  { id: 'model', label: 'Model' },
                  { id: 'principal', label: 'Person' },
                  { id: 'date', label: 'UTC day' },
                ]}
              />
            </div>
            {explorer && (
              <div className="account-line">
                <label>
                  Filter rows{' '}
                  <input
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </label>
                <ChoiceMenu
                  showLabel
                  label="Sort by"
                  value={sort}
                  onChange={setSort}
                  options={['Messages', 'Name', 'Reported cost'].map((id) => ({
                    id,
                    label: id,
                  }))}
                />
                {search && <small>Totals above include all rows.</small>}
              </div>
            )}
            {rows.length > 0 ? (
              <ol
                className="station-usage__ranking"
                aria-label="Recorded activity breakdown"
              >
                {rows.map((row) => (
                  <li
                    key={row.id}
                    className={
                      row.id === 'unallocated'
                        ? 'station-usage__unknown'
                        : undefined
                    }
                  >
                    <div className="station-usage__rank-label">
                      <span>{row.label}</span>
                      <strong>{row.messages.toLocaleString()}</strong>
                    </div>
                    <div className="station-usage__track" aria-hidden="true">
                      <span
                        style={{ width: `${(row.messages / peak) * 100}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <Empty
                variant="compact"
                label={
                  search
                    ? 'No matching rows'
                    : 'Nothing recorded in this breakdown'
                }
              />
            )}
            <TokenCostDetails hasCost={hasCost}>
              <UsageTable
                key={JSON.stringify([group, search, sort])}
                label="Tokens & costs"
                rows={rows}
                rowKey={(row) => row.id}
                heading={{ label: 'Group', cell: (row) => row.label }}
                columns={[
                  {
                    label: 'Messages / turns',
                    cell: (row) => row.messages.toLocaleString(),
                  },
                  {
                    label: 'Input',
                    cell: (row) =>
                      row.tokenReports?.input
                        ? row.inputTokens.toLocaleString()
                        : '—',
                  },
                  {
                    label: 'Output',
                    cell: (row) =>
                      row.tokenReports?.output
                        ? row.outputTokens.toLocaleString()
                        : '—',
                  },
                  {
                    label: 'Cache read',
                    hidden: !rows.some(
                      (row) =>
                        row.tokenReports?.cacheRead &&
                        row.cacheReadTokens !== undefined,
                    ),
                    cell: (row) =>
                      row.tokenReports?.cacheRead
                        ? (row.cacheReadTokens?.toLocaleString() ?? '—')
                        : '—',
                  },
                  {
                    label: 'Cache write',
                    hidden: !rows.some(
                      (row) =>
                        row.tokenReports?.cacheWrite &&
                        row.cacheWriteTokens !== undefined,
                    ),
                    cell: (row) =>
                      row.tokenReports?.cacheWrite
                        ? (row.cacheWriteTokens?.toLocaleString() ?? '—')
                        : '—',
                  },
                  {
                    label: 'Reported cost',
                    hidden: !hasCost,
                    cell: (row) => amount(row.reportedCostUsd),
                  },
                  {
                    label: 'Estimate',
                    hidden:
                      !showEstimates ||
                      !rows.some((row) => row.estimatedCostUsd !== undefined),
                    cell: (row) =>
                      formatUsdBreakdown(
                        undefined,
                        row.estimatedCostUsd,
                        showEstimates,
                        4,
                      ) ?? '—',
                  },
                ]}
              />
            </TokenCostDetails>
            <UsageDetails label="Coverage & sources">
              <p>
                Counts saved chats and engine sessions only, with fleet usage
                counted once. Direct calls, peer serving, voice, realtime and
                embeddings aren't included.
              </p>
              <p>
                Context size isn't token use, and dates are UTC. Usage without a
                recorded person stays unassigned.
              </p>
              <dl className="station-usage__sources">
                <div>
                  <dt>Updated</dt>
                  <dd>
                    {overview.stats.snapshot?.rescannedAt
                      ? new Date(
                          overview.stats.snapshot.rescannedAt,
                        ).toLocaleString()
                      : 'Unknown'}
                  </dd>
                </div>
                <div>
                  <dt>Engine source</dt>
                  <dd>{overview.stats.snapshot?.engineUsage ?? 'unknown'}</dd>
                </div>
                <div>
                  <dt>Unreadable messages</dt>
                  <dd>
                    {overview.stats.snapshot?.skippedMessages ?? 'unknown'}
                  </dd>
                </div>
                <div>
                  <dt>Messages without cost</dt>
                  <dd>
                    {overview.stats.snapshot?.missingMessageCosts ?? 'unknown'}
                  </dd>
                </div>
              </dl>
            </UsageDetails>
            {overview.stats.snapshot?.mirroredEngineActivity && (
              <p>{overview.stats.snapshot.mirroredEngineActivity.reason}</p>
            )}
            {overview.stats.snapshot?.ambiguousRelayActivity && (
              <p>
                {overview.stats.snapshot.ambiguousRelayActivity.completedTurns.toLocaleString()}{' '}
                unresolved relay turns are excluded from these totals:{' '}
                {overview.stats.snapshot.ambiguousRelayActivity.reason}
              </p>
            )}
            {overview.stats.legacySummary && (
              <p>
                An older, unverified summary from before an upgrade is kept but
                not counted here.
              </p>
            )}
          </>
        ) : (
          <Empty variant="compact" label="Station usage not reported" />
        ))}
    </section>
  );
}
