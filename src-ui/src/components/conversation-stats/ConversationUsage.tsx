import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { ConversationStatsResponse } from '@kontourai/station-contracts/runtime';
import type {
  ThreadUsageNode,
  ThreadUsageTree,
} from '@kontourai/station-contracts/thread-usage-tree';
import {
  cacheInclusiveTotalTokens,
  providerPromptCacheInclusivity,
} from '@kontourai/station-shared/usage-fold';
import { formatMeasuredTokens } from '@kontourai/station-shared/usage-measurement';
import { useState } from 'react';
import {
  conversationCostSource,
  formatCost,
  formatCostBuckets,
  formatMeasuredCostUsd,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { modelIdentityLabel } from '../../utils/modelCapabilities';
import { Button } from '../Button';
import { BrandIcon } from '../icons/BrandIcon';
import { ArrowDownGlyph, ChartGlyph, EngineGlyph, glyph } from '../icons/Glyph';
import { pairedStationName } from '../StationRunLabel';
import { ErrorState, SkeletonBlock } from '../state';
import { UsageViewChart } from '../usage-stats/UsageViewChart';
import {
  formatAverageTokens,
  formatReportedCost,
  perTurnCostUsd,
} from './utils';
import './ConversationUsage.css';

function flatten(node: ThreadUsageNode): ThreadUsageNode[] {
  return [node, ...node.children.flatMap(flatten)];
}

function who(node: ThreadUsageNode): string {
  if (node.depth === 0) return 'This chat';
  if (node.location === 'paired-station')
    return `${pairedStationName(node.stationName)} · ${node.title || 'Delegated task'}`;
  const kind = node.kind === 'engine-subagent' ? 'subagent' : 'delegated task';
  return node.title ? `${node.title} · ${kind}` : (node.kindLabel ?? kind);
}

const TableGlyph = glyph('M2 3h12v10H2zM2 6.5h12M2 10h12M7 6.5V13');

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
  engineName,
  modelLabel,
  accountKind,
  hasContext = false,
  sparse = false,
}: {
  stats: ConversationStatsResponse;
  tree?: ThreadUsageTree;
  treeLoading?: boolean;
  treeError?: unknown;
  retryTree: () => void;
  engineName?: string;
  modelLabel?: { id: string; name: string };
  accountKind?: 'subscription' | 'model';
  hasContext?: boolean;
  sparse?: boolean;
}) {
  const showEstimates = useShowEstimatedCosts();
  const [table, setTable] = useState(false);
  const cache = providerPromptCacheInclusivity(stats.measurement?.provider);
  // Include engines that ran but reported no tokens. The top-level token
  // fields can refer to the sole reporter, even when it is the predecessor.
  const byEngine =
    stats.engines && stats.engines.length > 1 ? stats.engines : undefined;
  const split = byEngine ? [] : tokenSplit(stats);
  const total = byEngine
    ? undefined
    : (cacheInclusiveTotalTokens(stats.measurement?.provider, stats) ??
      stats.totalTokens);
  const measuredSegments = split.filter((part) => part.value !== undefined);
  const noCache =
    stats.cacheReadTokens === undefined && stats.cacheWriteTokens === undefined;
  const canStack =
    (cache === 'disjoint' || noCache) &&
    total !== undefined &&
    total > 0 &&
    measuredSegments.reduce((sum, part) => sum + (part.value ?? 0), 0) ===
      total;
  // Cache reads can already be included in input. Compare the measurements
  // on a common scale without adding overlapping counts to the total.
  const largest = Math.max(
    0,
    ...measuredSegments.map(({ value }) => value ?? 0),
  );
  const canChart = canStack || (largest > 0 && measuredSegments.length > 1);
  const reported = stats.reportedCosts?.map(formatReportedCost) ?? [];
  const costSource = conversationCostSource(stats.measurement);
  const measuredCost = formatCost(
    stats.estimatedCost === undefined
      ? undefined
      : { amount: stats.estimatedCost, currency: 'USD' },
    costSource,
    showEstimates,
  );
  const costs = [...reported, measuredCost].filter(Boolean);

  const rows =
    tree && tree.root.children.length > 0
      ? flatten(tree.root).sort(
          (a, b) => (b.own?.totalTokens ?? -1) - (a.own?.totalTokens ?? -1),
        )
      : [];
  const treeTotal = tree?.total.tokens.totalTokens;
  const legend = [
    {
      label: 'New input',
      value:
        stats.inputTokens === undefined && stats.cacheWriteTokens === undefined
          ? undefined
          : (stats.inputTokens ?? 0) + (stats.cacheWriteTokens ?? 0),
    },
    { label: 'Output', value: stats.outputTokens },
    { label: 'Reused from cache', value: stats.cacheReadTokens },
  ];
  const hasSplit = measuredSegments.length > 0;
  const modelIds = Object.keys(stats.modelStats ?? {});
  const singleModel =
    !byEngine &&
    modelIds.length === 1 &&
    (modelLabel?.id === modelIds[0]
      ? modelLabel.name
      : modelIdentityLabel(modelIds[0]));
  const missing = [
    !hasContext && 'Context size',
    !hasSplit && !byEngine && 'Tokens',
    modelIds.length === 0 && 'Models',
    stats.estimatedCost === undefined && reported.length === 0 && 'Cost',
    !accountKind && 'Account limits',
  ].filter(Boolean);
  const average = formatAverageTokens(total, stats.turns);
  const averageCost = perTurnCostUsd(stats);
  return (
    <div className="conversation-usage">
      <h4>This chat used</h4>
      <dl className="conversation-usage__summary">
        <div>
          <dt>Tokens</dt>
          <dd>
            {byEngine ? 'Reported by engine' : formatMeasuredTokens(total)}
          </dd>
        </div>
        {(costs.length > 0 || accountKind !== 'model') && (
          <div
            className={
              costs.length > 1 ? 'conversation-usage__costs' : undefined
            }
          >
            <dt>Cost</dt>
            <dd>
              {costs.join(' · ') ||
                (stats.estimatedCost !== undefined && !showEstimates
                  ? 'Estimates hidden'
                  : 'Not reported')}
            </dd>
          </div>
        )}
      </dl>
      <dl className="conversation-usage__counts">
        <div>
          <dt>Turns</dt>
          <dd>{stats.turns.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Tool calls</dt>
          <dd>{stats.toolCalls.toLocaleString()}</dd>
        </div>
      </dl>
      {sparse && !byEngine && missing.length > 0 && (
        <section aria-label="Unreported usage">
          <h4>
            {engineName ? `Not reported by ${engineName}` : 'Not reported'}
          </h4>
          <ul className="conversation-usage__missing">
            {missing.map((label) => (
              <li key={String(label)}>{label}</li>
            ))}
          </ul>
        </section>
      )}
      {byEngine && (
        <table
          className="conversation-usage__table"
          aria-label="Tokens by engine"
        >
          <thead>
            <tr>
              <th scope="col">Engine</th>
              <th scope="col">Turns</th>
              <th scope="col">Tokens</th>
            </tr>
          </thead>
          <tbody>
            {byEngine.map((engine) => (
              <tr key={engine.provider}>
                <th scope="row">
                  <span className="chat-details-usage__engine">
                    <BrandIcon
                      name=""
                      engineId={engine.provider}
                      size={20}
                      fallback={<EngineGlyph />}
                    />
                    {engineDisplayLabel(engine.provider) ?? engine.provider}
                  </span>
                </th>
                <td>{engine.turns.toLocaleString()}</td>
                <td>
                  {formatMeasuredTokens(
                    cacheInclusiveTotalTokens(engine.provider, engine) ??
                      engine.totalTokens,
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {(canChart || rows.length > 0) && (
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
            <ChartGlyph /> Chart
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-pressed={table}
            onClick={() => setTable(true)}
          >
            <TableGlyph /> Table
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
                  <th scope="row">
                    {noCache && part.label === 'Cache read'
                      ? 'Reused from cache'
                      : part.label}
                  </th>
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
        ) : !canStack ? (
          <dl className="conversation-usage__comparison">
            {measuredSegments.map(({ label, value }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {formatMeasuredTokens(value)}
                  <meter aria-label={label} value={value} max={largest} />
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <>
            <div
              className="usage-chart__track conversation-usage__split"
              aria-hidden="true"
            >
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
              {legend.map(({ label, value }, index) => (
                <div key={label}>
                  <dt>
                    {value !== undefined && (
                      <span
                        className="usage-chart__bar"
                        aria-hidden="true"
                        data-color={index}
                      />
                    )}
                    {label}
                  </dt>
                  <dd>{formatMeasuredTokens(value)}</dd>
                </div>
              ))}
            </dl>
            {stats.cacheWriteTokens !== undefined &&
              stats.cacheWriteTokens > 0 && (
                <p>New input includes cache writes.</p>
              )}
          </>
        ))}
      {rows.length === 0 && singleModel && (
        <details className="conversation-usage__model" key={modelIds[0]}>
          <summary>
            <ArrowDownGlyph />
            Model
            <span>{singleModel}</span>
          </summary>
          <textarea
            aria-label="Model ID"
            value={modelIds[0]}
            readOnly
            rows={2}
            onFocus={(event) => event.currentTarget.select()}
          />
        </details>
      )}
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
              showValues
              marks={rows.map((node) => {
                const value = node.own?.totalTokens;
                const share =
                  treeTotal &&
                  value !== undefined &&
                  node.relation?.tokens !== 'not-reported'
                    ? `Of this chat ${Math.round((value * 100) / treeTotal)}%`
                    : (node.relation?.reason ?? relation(node));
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
      {(average ||
        (averageCost !== undefined &&
          (showEstimates || costSource === 'reported'))) && (
        <details>
          <summary>
            <ArrowDownGlyph />
            More
          </summary>
          <dl className="chat-details-usage__totals">
            {average && (
              <div>
                <dt>Tokens per turn</dt>
                <dd>{average}</dd>
              </div>
            )}
            {averageCost !== undefined &&
              (showEstimates || costSource === 'reported') && (
                <div>
                  <dt>Cost per turn</dt>
                  <dd>
                    {formatMeasuredCostUsd(
                      averageCost,
                      costSource,
                      showEstimates,
                    )}
                  </dd>
                </div>
              )}
          </dl>
          {accountKind === 'subscription' &&
            measuredCost &&
            costSource === 'estimated' && (
              <p>
                The estimate uses API prices. Your subscription covers usage
                under its limits.
              </p>
            )}
        </details>
      )}
    </div>
  );
}

function relation(node: ThreadUsageNode): string {
  if (node.location === 'paired-station') return 'No';
  if (node.relation?.tokens !== 'not-reported') return 'Yes';
  return node.kind === 'station-delegate' ? 'No, own chat' : 'No';
}
