import { taskStatusLabel } from '@kontourai/station-contracts/task-graph';
import type {
  UsageCoverage,
  UsageProviderCoverage,
  UsageReceipt,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import {
  type UsageRollupQuery,
  useUsageRollupQuery,
} from '@kontourai/station-sdk/usage-rollup-query';
import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { formatCost, useShowEstimatedCosts } from '../../lib/cost-formatting';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { CheckGlyph, InfoGlyph } from '../icons/Glyph';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import './UsageRollupPanel.css';
import { StatusChip } from '../StatusChip';
import { EstimatedCostsSetting } from './EstimatedCostsSetting';

const EMPTY_PAGE = 'No receipts on this page';

type Days = 7 | 14 | 30;
type GroupBy = NonNullable<UsageRollupQuery['groupBy']>;

function tokens(value: number | undefined) {
  return value === undefined ? '—' : value.toLocaleString();
}

function cost(
  single: { amount: number; currency: string } | undefined,
  buckets: Array<{ amount: number; currency: string }> | undefined,
) {
  if (single) return `${single.amount.toFixed(4)} ${single.currency}`;
  if (buckets?.length === 1)
    return `${buckets[0]!.amount.toFixed(4)} ${buckets[0]!.currency}`;
  if (buckets?.length)
    return `Mixed: ${buckets
      .map((bucket) => `${bucket.amount.toFixed(4)} ${bucket.currency}`)
      .join(', ')}`;
  return '—';
}

function snapshotLabel(value: {
  pricingSnapshotId: string;
  pricingSnapshotObservedAt?: string;
  pricingSnapshotCapturedAt?: string;
  pricingSnapshotSource?: string;
}) {
  const capturedAt =
    value.pricingSnapshotObservedAt ?? value.pricingSnapshotCapturedAt;
  return `${value.pricingSnapshotId}${value.pricingSnapshotSource ? ` from ${value.pricingSnapshotSource}` : ''}${capturedAt ? `, captured ${capturedAt}` : ''}`;
}

function SourceCoverage({
  source,
}: {
  source: UsageCoverage | UsageProviderCoverage;
}) {
  const station = 'stationId' in source;
  const name = station ? source.stationId : source.provider;
  return (
    <section className="usage-source" aria-label={name}>
      <header>
        <strong>{name}</strong>
        <StatusChip tone={source.state === 'complete' ? 'positive' : 'caution'}>
          {source.state}
        </StatusChip>
      </header>
      {(source.observedTurnCount !== undefined ||
        source.usageReportedTurnCount !== undefined) && (
        <p>
          {source.usageReportedTurnCount ?? '—'}/
          {source.observedTurnCount ?? '—'} turns reported usage
        </p>
      )}
      {source.reason && <p>{source.reason}</p>}
      {station && source.droppedReceiptCount !== undefined && (
        <p>
          {source.droppedReceiptCount} receipts omitted
          {source.droppedReceiptWindow &&
            ` for ${source.droppedReceiptWindow.from} to ${source.droppedReceiptWindow.to}`}
        </p>
      )}
      <p className="usage-source__time">
        {source.window.from} to {source.window.to} ·{' '}
        {source.freshness ?? 'unknown'} freshness
        <br />
        {source.observedThrough
          ? `Observed through ${source.observedThrough}`
          : 'Observation time unknown'}
      </p>
    </section>
  );
}

/** Table-first read surface; coverage is displayed before any numeric claim. */
export function UsageRollupPanel() {
  const scope = useHostRequestAuthorityScope();
  const showEstimates = useShowEstimatedCosts();
  const groupId = useId();
  const [days, setDays] = useState<Days>(14);
  const [groupBy, setGroupBy] = useState<GroupBy>('provider');
  const scopeKey = JSON.stringify([scope?.apiBase, scope?.authorityKey]);
  const [cursorState, setCursorState] = useState<{
    scopeKey: string;
    value: string;
  }>();
  const cursor =
    cursorState?.scopeKey === scopeKey ? cursorState.value : undefined;
  const setCursor = (value: string | undefined) =>
    setCursorState(value ? { scopeKey, value } : undefined);
  const [showCoverage, setShowCoverage] = useState(false);
  const [showReceipts, setShowReceipts] = useState(false);
  const {
    data: response,
    isLoading,
    error,
    refetch,
  } = useUsageRollupQuery(
    {
      days,
      groupBy,
      cursor,
      pageSize: 25,
    },
    {
      requestScope: scope ?? undefined,
      requireRequestScope: true,
      keepPreviousData: false,
    },
  );
  const data = scope?.isCurrent() && !error ? response : undefined;
  const coverage = data?.coverage ?? [];
  const hasGap = coverage.some((item) => item.state !== 'complete');
  const receipts = data?.receipts ?? [];
  const emptyWindow =
    !data?.rows?.length &&
    !data?.taskOutcomes?.length &&
    !receipts.length &&
    !cursor &&
    !data?.nextCursor;

  return (
    <section className="usage-rollup" aria-labelledby="usage-rollup-title">
      <div className="usage-rollup__header">
        <h3 id="usage-rollup-title">Usage across Stations</h3>
        <Button
          className="usage-rollup__coverage"
          aria-haspopup="dialog"
          disabled={!data}
          onClick={() => setShowCoverage(true)}
        >
          <InfoGlyph />
          {error
            ? 'Coverage unavailable'
            : !scope?.isCurrent()
              ? 'Connection required'
              : isLoading
                ? 'Loading coverage'
                : coverage.length === 0
                  ? 'Coverage unknown'
                  : hasGap
                    ? 'Coverage incomplete'
                    : 'Coverage complete'}
        </Button>
      </div>
      <div className="usage-rollup__controls">
        <EstimatedCostsSetting />
        <fieldset>
          <legend>Window</legend>
          {([7, 14, 30] as const).map((value) => (
            <Button
              key={value}
              active={days === value}
              aria-pressed={days === value}
              onClick={() => {
                setDays(value);
                setCursor(undefined);
              }}
            >
              {days === value && <CheckGlyph />}
              {value} days
            </Button>
          ))}
        </fieldset>
        <label htmlFor={groupId}>
          Group
          <Select
            id={groupId}
            value={groupBy}
            onChange={(event) => {
              setGroupBy(event.target.value as GroupBy);
              setCursor(undefined);
            }}
          >
            <option value="provider">Provider</option>
            <option value="model">Model</option>
            <option value="station">Station</option>
            <option value="conversation">Conversation</option>
            <option value="task">Task</option>
            <option value="day">Day</option>
          </Select>
        </label>
      </div>
      {!scope?.isCurrent() ? (
        <Empty label="Connect to this Station to view authorized usage." />
      ) : isLoading ? (
        <SkeletonBlock count={3} label="Loading usage" />
      ) : error ? (
        <ErrorState
          variant="compact"
          title="Couldn't load the usage rollup"
          action={
            <Button size="sm" onClick={() => void refetch()}>
              Retry
            </Button>
          }
        />
      ) : emptyWindow ? (
        <Empty variant="compact" label="No usage reported for this window" />
      ) : (
        <>
          <p className="usage-rollup__legend">
            A dash (—) means not reported. Estimates are separate from reported
            cost.
          </p>
          <div className="usage-rollup__table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{groupBy}</th>
                  <th>Input</th>
                  <th>Output</th>
                  <th>Reasoning</th>
                  <th>Cache read</th>
                  <th>Cache write</th>
                  <th>Reported cost</th>
                  {showEstimates && <th>Estimate</th>}
                </tr>
              </thead>
              <tbody>
                {(data?.rows ?? []).map((row: UsageRollupRow) => (
                  <tr key={row.key}>
                    <th scope="row">
                      {row.key.startsWith(`${groupBy}:`)
                        ? row.key.slice(groupBy.length + 1)
                        : row.key}
                    </th>
                    <td>{tokens(row.inputTokens)}</td>
                    <td>{tokens(row.outputTokens)}</td>
                    <td>{tokens(row.reasoningTokens)}</td>
                    <td>{tokens(row.cacheReadTokens)}</td>
                    <td>{tokens(row.cacheWriteTokens)}</td>
                    <td>{cost(row.reportedCost, row.reportedCostBuckets)}</td>
                    {showEstimates && (
                      <td>
                        {row.estimatedCost
                          ? `${formatCost(row.estimatedCost, 'estimated', showEstimates)} (${snapshotLabel(row.estimatedCost)})`
                          : row.estimatedCostBuckets?.length
                            ? `Mixed estimate currencies or snapshots: ${row.estimatedCostBuckets.map((bucket) => `${formatCost(bucket, 'estimated', showEstimates)} (${snapshotLabel(bucket)})`).join(', ')}`
                            : row.pricingStatus === 'unpriced'
                              ? 'Not priced'
                              : 'Partially priced'}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="usage-rollup__details">
            <summary>Cost and token details</summary>
            <dl className="usage-rollup__cost-boundaries">
              <div>
                <dt>Account charges</dt>
                <dd>Not reported</dd>
              </div>
              <div>
                <dt>Subscription fee allocation</dt>
                <dd>Not configured</dd>
              </div>
              <div>
                <dt>Quota consumption</dt>
                <dd>Not reported</dd>
              </div>
            </dl>
            <p>
              Summary-generation tokens appear in compaction details, outside
              these totals.
            </p>
          </details>
          <section aria-labelledby="usage-task-outcomes-title">
            <h4 id="usage-task-outcomes-title">
              Task outcomes and recorded cost
            </h4>
            <p>
              Current workflow state. Result quality is not independently
              evaluated here.
            </p>
            {data?.taskOutcomes?.length ? (
              <div className="usage-rollup__table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Station</th>
                      <th>Task</th>
                      <th>Workflow state</th>
                      <th>Recorded cost</th>
                      <th>Receipts</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.taskOutcomes.map((outcome) => (
                      <tr
                        key={JSON.stringify([
                          outcome.stationId,
                          outcome.taskId,
                        ])}
                      >
                        <td>{outcome.stationId}</td>
                        <th scope="row">
                          {outcome.taskId}
                          {outcome.state === 'available' && (
                            <small>
                              {' '}
                              ·{' '}
                              <time dateTime={outcome.taskCreatedAt}>
                                {outcome.taskCreatedAt}
                              </time>
                            </small>
                          )}
                        </th>
                        <td>
                          {outcome.state === 'available' ? (
                            <StatusChip>
                              {taskStatusLabel(outcome.status)}
                            </StatusChip>
                          ) : (
                            'Outcome unavailable'
                          )}
                        </td>
                        <td>{cost(undefined, outcome.reportedCostBuckets)}</td>
                        <td>{outcome.receiptCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty label="Task outcomes not reported in this usage window" />
            )}
          </section>
          <div className="usage-rollup__footer">
            {receipts.length ? (
              <Button
                aria-haspopup="dialog"
                onClick={() => setShowReceipts(true)}
              >
                Receipt drilldown ({receipts.length})
              </Button>
            ) : (
              <span>{EMPTY_PAGE}</span>
            )}
            {cursor && (
              <Button onClick={() => setCursor(undefined)}>First page</Button>
            )}
            {data?.nextCursor && (
              <Button onClick={() => setCursor(data.nextCursor)}>
                Next receipts
              </Button>
            )}
          </div>
        </>
      )}
      {showCoverage && (
        <Dialog
          title="Source coverage"
          closeLabel="Close source coverage"
          onClose={() => setShowCoverage(false)}
        >
          {!isLoading && !error && coverage.length === 0 && (
            <Empty
              variant="compact"
              label="No source coverage reported for this window"
            />
          )}
          {error && <p>Coverage could not be refreshed.</p>}
          {isLoading && <SkeletonBlock count={1} label="Loading coverage" />}
          {coverage.map((item) => (
            <div key={item.stationId}>
              <SourceCoverage source={item} />
              {item.providers?.map((provider) => (
                <SourceCoverage key={provider.provider} source={provider} />
              ))}
            </div>
          ))}
        </Dialog>
      )}
      {showReceipts && !error && (
        <Dialog
          title="Usage receipts"
          closeLabel="Close usage receipts"
          onClose={() => setShowReceipts(false)}
        >
          {!receipts.length && <Empty variant="compact" label={EMPTY_PAGE} />}
          {receipts.map((receipt: UsageReceipt) => (
            <p key={receipt.id}>
              {receipt.provider} · {receipt.model ?? 'model unreported'} ·{' '}
              {tokens(receipt.inputTokens)} input ·{' '}
              {receipt.observedAt ?? 'ingestion time unknown'} ·{' '}
              {receipt.pricing?.status ?? 'unpriced'}
              {showEstimates && (
                <>
                  {' · Published-rate retail: '}
                  {receipt.retailEquivalent?.state === 'available' ||
                  receipt.retailEquivalent?.state === 'stale'
                    ? `${receipt.retailEquivalent.amount.toFixed(6)} ${receipt.retailEquivalent.currency} est. (${receipt.retailEquivalent.state}; ${receipt.retailEquivalent.basis.routeId}; tariff ${receipt.retailEquivalent.basis.tariffId}; ${receipt.retailEquivalent.basis.sourceUrl})`
                    : 'Unavailable'}
                </>
              )}
              {' · Account charge: Not reported'}
              {receipt.conversationId ? (
                <>
                  {' · '}
                  <a
                    href={`/chat/${encodeURIComponent(receipt.conversationId)}`}
                  >
                    Conversation
                  </a>
                </>
              ) : null}
              {receipt.taskId ? (
                <>
                  {' · '}
                  <a href={`/tasks/${encodeURIComponent(receipt.taskId)}`}>
                    Task
                  </a>
                </>
              ) : null}
            </p>
          ))}
        </Dialog>
      )}
    </section>
  );
}
