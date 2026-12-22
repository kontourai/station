import type { EngineId } from '@kontourai/station-contracts/agent-identity';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type {
  ChildUsageRelation,
  ThreadUsageFigures,
  ThreadUsageNode,
  ThreadUsageTree,
} from '@kontourai/station-contracts/thread-usage-tree';
import { useId, useState } from 'react';
import {
  formatCostBuckets,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { formatDuration } from '../../utils/relativeTime';
import { DisclosureToggle } from '../DisclosureToggle';
import { StationRunLabel } from '../StationRunLabel';
import { StatusChip } from '../StatusChip';
import { describeReadFailure } from '../state';
import './ThreadUsageBreakdown.css';

/**
 * A conversation's usage roll-up and its breakdown: own turns first, then
 * each child (engine subagent or delegated task) nested by depth, each with
 * its own tokens, cost, tool uses and duration, and in plain words whether
 * the total counts it. The total says when it is partial, and why.
 *
 * Cost buckets are listed side by side and never added together: one per
 * currency for engine-reported cost, one per currency and price snapshot for
 * Station's estimates.
 */

const RELATION_TEXT: Record<ChildUsageRelation, string> = {
  added: 'counted',
  'included-in-parent': 'counted in parent',
  'not-reported': 'excluded',
};

/**
 * `totalTokens` is input + output only. The dialog's own "Total" above adds
 * cache for engines where that is backed, so this figure says what it is.
 */
function formatTokens(value: number | undefined): string | undefined {
  return value === undefined
    ? undefined
    : `${value.toLocaleString()} input + output tokens`;
}

/** What the summed input figures mean, in words; absent with no total. */
function describeCacheInclusion(
  tokens: ThreadUsageTree['total']['tokens'],
): string | undefined {
  switch (tokens.cacheInclusion) {
    case 'excluded':
      return 'Cache reads and writes excluded.';
    case 'not-established': {
      const engines = (tokens.providers ?? [])
        .map((provider) => engineDisplayLabel(provider as EngineId) ?? provider)
        .join(', ');
      return `Cache reads and writes weren’t added. Cached input rules are unclear${engines ? ` for ${engines}` : ''}.`;
    }
    case 'mixed':
      return 'Engines count cached input differently. This total mixes both methods.';
    default:
      return undefined;
  }
}

function figureParts(
  own: ThreadUsageFigures | undefined,
  showEstimates: boolean,
): string[] {
  if (!own) return ['Not reported'];
  const parts = [
    formatTokens(own.totalTokens),
    own.lastRequestTokens !== undefined
      ? `Last request only · ${own.lastRequestTokens.toLocaleString()} tokens`
      : undefined,
    own.unverifiedTokens !== undefined
      ? `${own.unverifiedTokens.toLocaleString()} tokens reported (meaning not established)`
      : undefined,
    formatCostBuckets(own.reportedCost, own.estimatedCost, showEstimates),
    own.toolUses !== undefined
      ? `${own.toolUses} tool ${own.toolUses === 1 ? 'use' : 'uses'}`
      : undefined,
    own.durationMs === undefined ? undefined : formatDuration(own.durationMs),
  ].filter((part): part is string => part !== undefined);
  if (parts.length) return parts;
  return [own.estimatedCost?.length ? 'Estimates hidden' : 'Not reported'];
}

function describeRelation(node: ThreadUsageNode): string | undefined {
  const relation = node.relation;
  if (!relation) return undefined;
  if (relation.tokens === relation.cost)
    return `Usage ${RELATION_TEXT[relation.tokens]}`;
  return `Tokens ${RELATION_TEXT[relation.tokens]}, cost ${RELATION_TEXT[relation.cost]}`;
}

function nodeLabel(node: ThreadUsageNode): string {
  if (node.depth === 0) return 'This chat';
  const kind =
    node.kind === 'station-delegate'
      ? node.location === 'paired-station' && !node.stationName
        ? 'Delegated task on a paired Station'
        : 'Delegated task'
      : 'Subagent';
  return node.title ? `${kind}: ${node.title}` : kind;
}

function flatten(node: ThreadUsageNode): ThreadUsageNode[] {
  return [node, ...node.children.flatMap(flatten)];
}

function BreakdownRow({
  node,
  showEstimates,
}: {
  node: ThreadUsageNode;
  showEstimates: boolean;
}) {
  const relation = describeRelation(node);
  const notCounted =
    node.relation &&
    (node.relation.tokens === 'not-reported' ||
      node.relation.cost === 'not-reported');
  return (
    <li
      className="thread-usage-breakdown__row"
      style={{ '--thread-usage-level': node.depth } as React.CSSProperties}
      data-kind={node.kind}
    >
      <div className="thread-usage-breakdown__row-head">
        <span className="thread-usage-breakdown__label">{nodeLabel(node)}</span>
        {node.location === 'paired-station' && node.stationName && (
          <StationRunLabel label={node.stationName} />
        )}
        {node.kindLabel && (
          <span className="thread-usage-breakdown__kind">{node.kindLabel}</span>
        )}
      </div>
      <div className="thread-usage-breakdown__figures">
        {figureParts(node.own, showEstimates).join(' · ')}
      </div>
      {relation && (
        <div
          className="thread-usage-breakdown__relation"
          data-partial={notCounted ? 'true' : undefined}
        >
          {relation}. {node.relation?.reason}
        </div>
      )}
      {node.subagents?.observability === 'not-reported' && (
        <div className="thread-usage-breakdown__note">
          Subagents not reported: {node.subagents.reason}
        </div>
      )}
    </li>
  );
}

export function ThreadUsageBreakdown({
  tree,
  isLoading,
  error,
}: {
  tree: ThreadUsageTree | undefined;
  isLoading?: boolean;
  error?: unknown;
}) {
  const [expanded, setExpanded] = useState(false);
  const headingId = useId();
  const rowsId = useId();
  const showEstimates = useShowEstimatedCosts();
  if (isLoading)
    return (
      <section className="thread-usage-breakdown" aria-busy="true">
        <h4 className="thread-usage-breakdown__title">Usage with children</h4>
        <div className="thread-usage-breakdown__note">Reading usage…</div>
      </section>
    );
  if (error)
    return (
      <section className="thread-usage-breakdown">
        <h4 className="thread-usage-breakdown__title">Usage with children</h4>
        <div className="thread-usage-breakdown__note">
          Unable to read usage: {describeReadFailure(error)}
        </div>
      </section>
    );
  if (!tree) return null;
  const { total } = tree;
  const tokens = total.tokens.totalTokens;
  const cacheNote = describeCacheInclusion(total.tokens);
  const cost = formatCostBuckets(
    total.cost.reportedCost,
    total.cost.estimatedCost,
    showEstimates,
  );
  const partial = !total.tokens.complete || !total.cost.complete;
  const rows = flatten(tree.root);
  return (
    <section className="thread-usage-breakdown" aria-labelledby={headingId}>
      <div className="thread-usage-breakdown__heading">
        <h4 id={headingId} className="thread-usage-breakdown__title">
          Usage with children
        </h4>
        {partial && <StatusChip tone="caution">Partial</StatusChip>}
      </div>
      <dl className="thread-usage-breakdown__total">
        <div>
          <dt>Input + output tokens</dt>
          <dd>{tokens?.toLocaleString() ?? 'Not reported'}</dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd>
            {cost ??
              (total.cost.estimatedCost?.length
                ? 'Estimates hidden'
                : 'Not reported')}
          </dd>
        </div>
      </dl>
      {cacheNote && (
        <div className="thread-usage-breakdown__note">{cacheNote}</div>
      )}
      {total.partialReasons.length > 0 && (
        <ul className="thread-usage-breakdown__reasons">
          {total.partialReasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      <DisclosureToggle
        className="thread-usage-breakdown__toggle"
        expanded={expanded}
        controls={expanded ? rowsId : undefined}
        onToggle={() => setExpanded((value) => !value)}
      >
        Breakdown ({rows.length})
      </DisclosureToggle>
      {expanded && (
        <ul id={rowsId} className="thread-usage-breakdown__rows">
          {rows.map((node, index) => (
            // A child id is unique only within the session that reported it.
            <BreakdownRow
              key={`${index}:${node.kind}:${node.id}`}
              node={node}
              showEstimates={showEstimates}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
