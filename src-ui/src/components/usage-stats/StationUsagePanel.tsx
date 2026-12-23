import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type {
  TokenReports,
  UsageStats,
} from '@kontourai/station-contracts/usage-stats';
import { StationHttpError } from '@kontourai/station-sdk';
import { useStationUsageQuery } from '@kontourai/station-sdk/station-usage-query';
import { useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  formatMeasuredCostUsd,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { Button } from '../Button';
import { ChoiceMenu } from '../ChoiceMenu';
import { BrandIcon } from '../icons/BrandIcon';
import { ArrowDownGlyph, ArrowUpGlyph } from '../icons/Glyph';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { TokenCostDetails, UsageDetails } from './UsageDetails';
import { UsageProvider } from './UsageRecords';
import { UsageTable } from './UsageTable';
import { UsageViewChart } from './UsageViewChart';
import './UsageRollupPanel.css';
import './StationUsagePanel.css';

type Group = 'provider' | 'model' | 'principal' | 'date';
interface Row {
  id: string;
  label: string;
  provider?: string;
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
        ).map(([id, usage]) => ({
          id: `${group}:${id}`,
          label: group === 'provider' ? (engineDisplayLabel(id) ?? id) : id,
          provider: group === 'provider' ? id : undefined,
          ...usage,
        }));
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

function tokenCount(row: Row, type: keyof TokenReports) {
  if (!row.tokenReports?.[type]) return undefined;
  return row[`${type}Tokens` as const]?.toLocaleString();
}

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
  const groups = overview ? rowsFor(overview.stats, group) : [];
  const filter = search.trim().toLocaleLowerCase();
  const rows = groups.filter(
    (row) =>
      row.label.toLocaleLowerCase().includes(filter) ||
      row.provider?.toLocaleLowerCase().includes(filter),
  );
  const canSortCost = groups.some((row) => row.reportedCostUsd !== undefined);
  const activeSort =
    sort === 'Reported cost' && !canSortCost ? 'Messages' : sort;
  if (activeSort === 'Name')
    rows.sort((a, b) => a.label.localeCompare(b.label));
  if (activeSort === 'Reported cost')
    rows.sort((a, b) => (b.reportedCostUsd ?? -1) - (a.reportedCostUsd ?? -1));
  const hasCost = rows.some((row) => row.reportedCostUsd !== undefined);
  const lifetime = overview?.stats.lifetime;
  const preview = rows.slice(0, 5);
  return (
    <section
      className="usage-rollup station-usage"
      aria-labelledby="station-usage-title"
    >
      <div className="usage-rollup__header station-usage__header">
        <div>
          <h3 id="station-usage-title">This Station</h3>
          <p>Local usage · Operator only</p>
        </div>
        <Button
          variant="ghost"
          aria-label={expanded ? 'Hide overview' : 'View station usage'}
          title={expanded ? 'Hide overview' : 'View station usage'}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ArrowUpGlyph /> : <ArrowDownGlyph />}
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
              {lifetime?.reportedCostUsd !== undefined && (
                <div>
                  <dt>Reported cost</dt>
                  <dd>
                    {formatMeasuredCostUsd(
                      lifetime.reportedCostUsd,
                      'reported',
                    )}
                  </dd>
                </div>
              )}
              {showEstimates && lifetime?.estimatedCostUsd !== undefined && (
                <div>
                  <dt>Estimate</dt>
                  <dd>
                    {formatMeasuredCostUsd(
                      lifetime.estimatedCostUsd,
                      'estimated',
                      showEstimates,
                    )}
                  </dd>
                </div>
              )}
            </dl>
            <div className="station-usage__filters">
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
              {explorer && (
                <>
                  <ChoiceMenu
                    showLabel
                    label="Sort by"
                    value={activeSort}
                    onChange={setSort}
                    options={(canSortCost
                      ? ['Messages', 'Name', 'Reported cost']
                      : ['Messages', 'Name']
                    ).map((id) => ({ id, label: id }))}
                  />
                  <input
                    className="control control--input"
                    type="search"
                    aria-label="Filter rows"
                    placeholder="Filter rows"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </>
              )}
            </div>
            {filter && <small>Totals above include all rows.</small>}
            {rows.length > 0 ? (
              <div className="usage-rollup__comparison">
                <h4>Messages / turns</h4>
                <UsageViewChart
                  label="Recorded activity breakdown"
                  showValues
                  hint={
                    rows.length > preview.length
                      ? `Showing ${preview.length} of ${rows.length} groups. See all in Tokens & costs.`
                      : 'Select a bar for token counts.'
                  }
                  marks={preview.map((row) => ({
                    key: row.id,
                    label: row.label,
                    icon: row.provider ? (
                      <BrandIcon
                        size={20}
                        name={row.label}
                        engineId={parseEngineId(row.provider) ?? undefined}
                      />
                    ) : undefined,
                    value: row.messages,
                    segments: row.provider
                      ? [{ key: row.provider, value: row.messages }]
                      : undefined,
                    measurement: row.messages.toLocaleString(),
                    muted: row.id === 'unallocated',
                    detail: `Input ${tokenCount(row, 'input') ?? 'not reported'} · Output ${tokenCount(row, 'output') ?? 'not reported'}`,
                  }))}
                />
              </div>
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
            {rows.length > 0 && (
              <TokenCostDetails hasCost={hasCost}>
                <UsageTable
                  key={JSON.stringify([group, search, sort])}
                  label="Tokens & costs"
                  rows={rows}
                  rowKey={(row) => row.id}
                  heading={{
                    label: 'Group',
                    cell: (row) =>
                      row.provider ? (
                        <UsageProvider provider={row.provider} />
                      ) : (
                        row.label
                      ),
                  }}
                  missingMeasurements={{
                    after: 1,
                    label: 'No tokens or costs reported',
                  }}
                  columns={[
                    {
                      label: 'Messages / turns',
                      cell: (row) => row.messages.toLocaleString(),
                    },
                    ...(
                      ['input', 'output', 'cacheRead', 'cacheWrite'] as const
                    ).map((type) => ({
                      label: {
                        input: 'Input',
                        output: 'Output',
                        cacheRead: 'Cache read',
                        cacheWrite: 'Cache write',
                      }[type],
                      hidden:
                        type !== 'input' &&
                        type !== 'output' &&
                        !rows.some(
                          (row) => tokenCount(row, type) !== undefined,
                        ),
                      cell: (row: Row) => tokenCount(row, type),
                    })),
                    {
                      label: 'Reported cost',
                      hidden: !hasCost,
                      cell: (row) =>
                        row.reportedCostUsd === undefined
                          ? undefined
                          : formatMeasuredCostUsd(
                              row.reportedCostUsd,
                              'reported',
                            ),
                    },
                    {
                      label: 'Estimate',
                      hidden:
                        !showEstimates ||
                        !rows.some((row) => row.estimatedCostUsd !== undefined),
                      cell: (row) =>
                        row.estimatedCostUsd === undefined
                          ? undefined
                          : formatMeasuredCostUsd(
                              row.estimatedCostUsd,
                              'estimated',
                              showEstimates,
                            ),
                    },
                  ]}
                />
              </TokenCostDetails>
            )}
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
