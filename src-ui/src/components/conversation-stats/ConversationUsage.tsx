import type { ConversationStatsResponse } from '@kontourai/station-contracts/runtime';
import type {
  ThreadUsageNode,
  ThreadUsageTree,
} from '@kontourai/station-contracts/thread-usage-tree';
import { providerPromptCacheInclusivity } from '@kontourai/station-shared/usage-fold';
import { formatMeasuredTokens } from '@kontourai/station-shared/usage-measurement';
import { useState } from 'react';
import {
  conversationCostSource,
  formatCost,
  formatCostBuckets,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { Button } from '../Button';
import { ErrorState, SkeletonBlock } from '../state';
import { UsageViewChart } from '../usage-stats/UsageViewChart';
import { formatReportedCost } from './utils';
import './ConversationUsage.css';

function flatten(node: ThreadUsageNode): ThreadUsageNode[] {
  return [node, ...node.children.flatMap(flatten)];
}

function who(node: ThreadUsageNode): string {
  if (node.depth === 0) return 'This chat';
  const kind = node.kind === 'engine-subagent' ? 'subagent' : 'delegated task';
  return node.title ? `${node.title} · ${kind}` : (node.kindLabel ?? kind);
}

function tokenSplit(stats: ConversationStatsResponse) {
  const cache = providerPromptCacheInclusivity(stats.measurement?.provider);
  return [
    {
      label: cache === 'disjoint' ? 'Input uncached' : 'Input',
      value: stats.inputTokens,
      color: 0,
    },
    { label: 'Cache write', value: stats.cacheWriteTokens, color: 0 },
    { label: 'Output', value: stats.outputTokens, color: 1 },
    { label: 'Cache read', value: stats.cacheReadTokens, color: 2 },
  ];
}

export function ConversationUsage({
  stats,
  tree,
  treeLoading,
  treeError,
  retryTree,
}: {
  stats: ConversationStatsResponse;
  tree?: ThreadUsageTree;
  treeLoading?: boolean;
  treeError?: unknown;
  retryTree: () => void;
}) {
  const showEstimates = useShowEstimatedCosts();
  const [table, setTable] = useState(false);
  const cache = providerPromptCacheInclusivity(stats.measurement?.provider);
  const split = tokenSplit(stats);
  const total =
    stats.totalTokens !== undefined && cache === 'disjoint'
      ? stats.totalTokens +
        (stats.cacheReadTokens ?? 0) +
        (stats.cacheWriteTokens ?? 0)
      : stats.totalTokens;
  const measuredSegments = split.filter((part) => part.value !== undefined);
  const canChart =
    cache === 'disjoint' &&
    total !== undefined &&
    total > 0 &&
    measuredSegments.reduce((sum, part) => sum + (part.value ?? 0), 0) ===
      total;
  const reported = stats.reportedCosts?.map(formatReportedCost) ?? [];
  const measuredCost = formatCost(
    stats.estimatedCost === undefined
      ? undefined
      : { amount: stats.estimatedCost, currency: 'USD' },
    conversationCostSource(stats.measurement),
    showEstimates,
  );
  const costs = [...reported, measuredCost].filter(Boolean);
  const rows = tree
    ? flatten(tree.root).sort(
        (a, b) => (b.own?.totalTokens ?? -1) - (a.own?.totalTokens ?? -1),
      )
    : [];
  const treeTotal = tree?.total.tokens.totalTokens;
  const hasSplit = measuredSegments.length > 0;
  return (
    <div className="conversation-usage">
      <h4>This chat used</h4>
      <dl className="chat-details-usage__totals">
        <div>
          <dt>Tokens</dt>
          <dd>{formatMeasuredTokens(total)}</dd>
        </div>
        <div>
          <dt>Turns</dt>
          <dd>{stats.turns.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Tool calls</dt>
          <dd>{stats.toolCalls.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd>{costs.join(' · ') || 'Not reported'}</dd>
        </div>
      </dl>
      {(hasSplit || rows.length > 0) && (
        <fieldset
          aria-label="Usage display"
          className="conversation-usage__display"
        >
          <Button
            size="sm"
            variant="secondary"
            aria-pressed={!table}
            onClick={() => setTable(false)}
          >
            Chart
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-pressed={table}
            onClick={() => setTable(true)}
          >
            Table
          </Button>
        </fieldset>
      )}
      {hasSplit &&
        (table || !canChart ? (
          <table className="conversation-usage__table" aria-label="Token split">
            <thead>
              <tr>
                <th scope="col">Token type</th>
                <th scope="col">Tokens</th>
              </tr>
            </thead>
            <tbody>
              {split.map((part) => (
                <tr key={part.label}>
                  <th scope="row">{part.label}</th>
                  <td>{formatMeasuredTokens(part.value)}</td>
                </tr>
              ))}
            </tbody>
            {total !== undefined && (
              <tfoot>
                <tr>
                  <th scope="row">Total</th>
                  <td>{formatMeasuredTokens(total)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        ) : (
          <>
            <div className="usage-chart__track" aria-hidden="true">
              {measuredSegments.map((part) => (
                <span
                  key={part.label}
                  className="usage-chart__bar"
                  data-color={part.color}
                  style={
                    {
                      '--usage-bar-size': `${(100 * (part.value ?? 0)) / total}%`,
                    } as React.CSSProperties
                  }
                />
              ))}
            </div>
            <dl className="chat-details-usage__totals">
              <div>
                <dt>New input</dt>
                <dd>
                  {formatMeasuredTokens(
                    stats.inputTokens === undefined &&
                      stats.cacheWriteTokens === undefined
                      ? undefined
                      : (stats.inputTokens ?? 0) +
                          (stats.cacheWriteTokens ?? 0),
                  )}
                </dd>
              </div>
              <div>
                <dt>Output</dt>
                <dd>{formatMeasuredTokens(stats.outputTokens)}</dd>
              </div>
              <div>
                <dt>Reused from cache</dt>
                <dd>{formatMeasuredTokens(stats.cacheReadTokens)}</dd>
              </div>
            </dl>
            {stats.cacheWriteTokens !== undefined && (
              <p>New input includes cache writes.</p>
            )}
          </>
        ))}
      {treeLoading && (
        <SkeletonBlock count={1} label="Loading usage by agent" />
      )}
      {Boolean(treeError) && (
        <ErrorState
          variant="compact"
          title="Couldn't load usage by agent"
          action={
            <Button size="sm" onClick={retryTree}>
              Retry
            </Button>
          }
        />
      )}
      {rows.length > 0 && (
        <>
          <h4>By agent</h4>
          {table ? (
            <table
              className="conversation-usage__table"
              aria-label="Usage by agent"
            >
              <thead>
                <tr>
                  <th scope="col">Who</th>
                  <th scope="col">Tokens</th>
                  <th scope="col">In total</th>
                  <th scope="col">Cost</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((node) => (
                  <tr key={JSON.stringify([node.kind, node.threadId, node.id])}>
                    <th scope="row">{who(node)}</th>
                    <td>{formatMeasuredTokens(node.own?.totalTokens)}</td>
                    <td>{relation(node)}</td>
                    <td>
                      {formatCostBuckets(
                        node.own?.reportedCost,
                        node.own?.estimatedCost,
                        showEstimates,
                      ) ?? 'Not reported'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <UsageViewChart
              label="Usage by agent"
              marks={rows.map((node) => {
                const value = node.own?.totalTokens;
                const share =
                  treeTotal &&
                  value !== undefined &&
                  node.relation?.tokens !== 'not-reported'
                    ? `Of this chat ${Math.round((value * 100) / treeTotal)}%`
                    : relation(node);
                const cost = formatCostBuckets(
                  node.own?.reportedCost,
                  node.own?.estimatedCost,
                  showEstimates,
                );
                return {
                  key: JSON.stringify([node.kind, node.threadId, node.id]),
                  label: who(node),
                  value,
                  measurement:
                    value === undefined
                      ? 'Not reported'
                      : `${value.toLocaleString()} tokens`,
                  detail: [share, cost].filter(Boolean).join(' · '),
                  muted: node.relation?.tokens === 'not-reported',
                };
              })}
            />
          )}
        </>
      )}
    </div>
  );
}

function relation(node: ThreadUsageNode): string {
  if (node.relation?.tokens !== 'not-reported') return 'Yes';
  return node.kind === 'station-delegate' ? 'No, own chat' : 'No';
}
