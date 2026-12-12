import type {
  TokenReports,
  UsageStats,
} from '@kontourai/station-contracts/usage-stats';
import { StationHttpError } from '@kontourai/station-sdk';
import { useStationUsageQuery } from '@kontourai/station-sdk/station-usage-query';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  formatUsdBreakdown,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { Button } from '../Button';
import { ArrowDownGlyph } from '../icons/Glyph';
import { Empty, ErrorState, SkeletonBlock } from '../state';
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
              <label className="station-usage__filter">
                <span>Breakdown</span>
                <span className="station-usage__picker">
                  <select
                    className="choice-trigger"
                    value={group}
                    onChange={(event) => {
                      setSearch('');
                      setGroup(event.target.value as Group);
                    }}
                  >
                    <option value="provider">Provider / engine</option>
                    <option value="model">Model</option>
                    <option value="principal">Person</option>
                    <option value="date">UTC day</option>
                  </select>
                  <ArrowDownGlyph className="choice-caret" />
                </span>
              </label>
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
                <label htmlFor="breakdown-sort">
                  Sort by{' '}
                  <Select
                    id="breakdown-sort"
                    value={sort}
                    onChange={(event) => setSort(event.target.value)}
                  >
                    {['Messages', 'Name', 'Reported cost'].map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </Select>
                </label>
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
            <details className="station-usage__details">
              <summary>Tokens & costs</summary>
              <div className="usage-rollup__table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Group</th>
                      <th>Messages / turns</th>
                      <th>Input</th>
                      <th>Output</th>
                      <th>Cache read</th>
                      <th>Cache write</th>
                      <th>Reported cost</th>
                      {showEstimates && <th>Estimate</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id}>
                        <th scope="row">{row.label}</th>
                        <td>{row.messages.toLocaleString()}</td>
                        <td>
                          {row.tokenReports?.input
                            ? row.inputTokens.toLocaleString()
                            : '—'}
                        </td>
                        <td>
                          {row.tokenReports?.output
                            ? row.outputTokens.toLocaleString()
                            : '—'}
                        </td>
                        <td>
                          {row.tokenReports?.cacheRead
                            ? (row.cacheReadTokens?.toLocaleString() ?? '—')
                            : '—'}
                        </td>
                        <td>
                          {row.tokenReports?.cacheWrite
                            ? (row.cacheWriteTokens?.toLocaleString() ?? '—')
                            : '—'}
                        </td>
                        <td>{amount(row.reportedCostUsd)}</td>
                        {showEstimates && (
                          <td>
                            {formatUsdBreakdown(
                              undefined,
                              row.estimatedCostUsd,
                              showEstimates,
                              4,
                            ) ?? '—'}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
            <details className="station-usage__details">
              <summary>Coverage & sources</summary>
              <p>
                Counts saved chats and engine sessions only, with fleet usage
                counted once. Direct calls, peer serving, voice, realtime and
                embeddings aren't included.
              </p>
              <p>
                A dash (—) means not reported. Context size isn't token use, and
                dates are UTC. Usage without a recorded person stays unassigned.
                Costs are partial totals and estimates, not a bill.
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
            </details>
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
