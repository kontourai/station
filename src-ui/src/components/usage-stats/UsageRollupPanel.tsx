import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import { taskStatusLabel } from '@kontourai/station-contracts/task-graph';
import type { UsageRollupRow } from '@kontourai/station-contracts/usage-rollup';
import { useUsageRollupQuery } from '@kontourai/station-sdk/usage-rollup-query';
import { formatCostAmount } from '@kontourai/station-shared/usage-measurement';
import { useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { formatCost, useShowEstimatedCosts } from '../../lib/cost-formatting';
import { formatDateTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import { ChoiceMenu } from '../ChoiceMenu';
import { Dialog } from '../Dialog';
import { BrandIcon } from '../icons/BrandIcon';
import { CheckGlyph, DocumentGlyph, WarningGlyph } from '../icons/Glyph';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { TokenCostDetails } from './UsageDetails';
import { UsagePeriod } from './UsagePeriod';
import {
  CoverageRecords,
  UsageProvider,
  UsageReceiptRecord,
} from './UsageRecords';
import { UsageRowName } from './UsageRowName';
import { UsageTable } from './UsageTable';
import { UsageViewChart } from './UsageViewChart';
import {
  formatUsageValue,
  groupLabels,
  usageGroupLabels,
  usageRowValue,
} from './usage-view-model';
import './UsageRollupPanel.css';
import { StatusChip } from '../StatusChip';
import { EstimatedCostsSetting } from './EstimatedCostsSetting';

const emptyPageLabel = 'This page has no usage records';

type Days = 7 | 14 | 30;
const groups = [
  'provider',
  'model',
  'station',
  'conversation',
  'task',
  'day',
] as const;
type GroupBy = (typeof groups)[number];

function tokens(value: number | undefined) {
  return value === undefined ? '—' : value.toLocaleString();
}

function cost(
  single: { amount: number; currency: string } | undefined,
  buckets: Array<{ amount: number; currency: string }> | undefined,
) {
  const amounts = single ? [single] : buckets;
  if (!amounts?.length) return '—';
  const labels = amounts.map(
    ({ amount, currency }) => `${formatCostAmount(amount)} ${currency}`,
  );
  return labels.length === 1 ? labels[0]! : `Mixed: ${labels.join(', ')}`;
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

function estimateLabel(row: UsageRollupRow, showEstimates: boolean) {
  const partial = row.pricingStatus === 'partial';
  const amounts = row.estimatedCost
    ? [row.estimatedCost]
    : row.estimatedCostBuckets;
  if (!amounts?.length) return partial ? 'Partially priced' : 'Not priced';
  const values = amounts.map(
    (amount) =>
      `${formatCost(amount, 'estimated', showEstimates)} (${snapshotLabel(amount)})`,
  );
  const mixed =
    amounts.length > 1 ? 'Mixed estimate currencies or snapshots: ' : '';
  return `${partial ? 'Partially priced · ' : ''}${mixed}${values.join(', ')}`;
}

function ReportedTokens({
  rows,
  group,
}: {
  rows: readonly UsageRollupRow[];
  group: GroupBy;
}) {
  const measured = rows.flatMap((row) => {
    const value = usageRowValue(row, 'tokens');
    return value === undefined ? [] : [{ row, value }];
  });
  if (!measured.length)
    return (
      <Empty
        variant="compact"
        label="Token counts unavailable for this period"
      />
    );
  const top = measured.sort((a, b) => b.value - a.value).slice(0, 5);
  const labelOf = usageGroupLabels(rows, group);
  const label = `Reported tokens by ${groupLabels[group].toLowerCase()}`;
  return (
    <div className="usage-rollup__comparison">
      <div className="usage-views__header">
        <h4>{label}</h4>
        <ul className="usage-views__legend" aria-label="Token types">
          <li>
            <span
              className="usage-chart__bar"
              data-series="input"
              aria-hidden="true"
            />
            Input
          </li>
          <li>
            <span
              className="usage-chart__bar"
              data-series="output"
              aria-hidden="true"
            />
            Output
          </li>
        </ul>
      </div>
      <UsageViewChart
        label={label}
        showValues
        hint={
          top.length < rows.length
            ? `Showing ${top.length} of ${rows.length} groups. See all in Tokens & costs.`
            : 'Select a bar for the breakdown.'
        }
        marks={top.map(({ row, value }) => ({
          key: row.key,
          label: row.key.startsWith(`${group}:`) ? labelOf(row) : row.key,
          icon:
            group === 'provider' && row.key.startsWith('provider:') ? (
              <BrandIcon
                size={20}
                name={labelOf(row)}
                engineId={
                  parseEngineId(row.key.slice('provider:'.length)) ?? undefined
                }
              />
            ) : undefined,
          value,
          measurement: formatUsageValue(value, 'tokens'),
          detail: `Input ${row.inputTokens?.toLocaleString() ?? 'not reported'} · Output ${row.outputTokens?.toLocaleString() ?? 'not reported'}`,
          segments: [
            { key: 'input', value: row.inputTokens ?? 0 },
            { key: 'output', value: row.outputTokens ?? 0 },
          ],
        }))}
      />
    </div>
  );
}

/** Keep coverage visible before any numeric claim. */
export function UsageRollupPanel({ embedded = false }: { embedded?: boolean }) {
  const scope = useHostRequestAuthorityScope();
  const showEstimates = useShowEstimatedCosts();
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
  const coverage = error ? [] : (data?.coverage ?? []);
  const hasGap =
    coverage.length === 0 || coverage.some((item) => item.state !== 'complete');
  const rows = data?.rows ?? [];
  const hasCost = rows.some(
    (row) => row.reportedCost || row.reportedCostBuckets?.length,
  );
  const hasEstimate = rows.some(
    (row) =>
      row.estimatedCost ||
      row.estimatedCostBuckets?.length ||
      row.pricingStatus === 'partial',
  );
  const receipts = data?.receipts ?? [];
  const labelOf = usageGroupLabels(rows, groupBy);
  const emptyWindow =
    !rows.length &&
    !data?.taskOutcomes?.length &&
    !receipts.length &&
    !cursor &&
    !data?.nextCursor;

  return (
    <section className="usage-rollup" aria-label="Usage across Stations">
      <div className="usage-rollup__header">
        {!embedded && <h3>Usage across Stations</h3>}
        <Button
          variant="ghost"
          size="sm"
          className={
            hasGap
              ? 'usage-rollup__coverage usage-rollup__coverage--gap'
              : 'usage-rollup__coverage'
          }
          aria-haspopup="dialog"
          disabled={!data}
          onClick={() => setShowCoverage(true)}
        >
          {!isLoading &&
            scope?.isCurrent() &&
            (hasGap ? <WarningGlyph /> : <CheckGlyph />)}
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
        <UsagePeriod
          value={days}
          onChange={(value) => {
            setDays(value);
            setCursor(undefined);
          }}
        />
        <ChoiceMenu<GroupBy>
          showLabel
          label="Group"
          value={groupBy}
          options={groups.map((id) => ({ id, label: groupLabels[id] }))}
          onChange={(value) => {
            setGroupBy(value);
            setCursor(undefined);
          }}
        />
      </div>
      {!scope?.isCurrent() ? (
        <Empty label="Connect to this Station to view authorized usage." />
      ) : isLoading ? (
        <SkeletonBlock count={3} label="Loading usage receipts" />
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
        <Empty
          variant="compact"
          label="Usage was not reported for this period"
        />
      ) : (
        <>
          {rows.length > 0 && (
            <>
              <ReportedTokens rows={rows} group={groupBy} />
              <TokenCostDetails hasCost={hasCost}>
                <EstimatedCostsSetting />
                {showEstimates && rows.length > 0 && !hasEstimate && (
                  <p>Estimates need matching rates and token counts.</p>
                )}
                <UsageTable
                  label="Tokens & costs"
                  key={JSON.stringify([scopeKey, groupBy, days])}
                  rows={rows}
                  rowKey={(row) => row.key}
                  heading={{
                    label: groupLabels[groupBy],
                    cell: (row) =>
                      row.key.startsWith(`${groupBy}:`) ? (
                        groupBy === 'provider' ? (
                          <UsageProvider
                            provider={row.key.slice(groupBy.length + 1)}
                          />
                        ) : (
                          <UsageRowName
                            row={row}
                            group={groupBy}
                            name={labelOf(row)}
                          />
                        )
                      ) : (
                        row.key
                      ),
                  }}
                  columns={[
                    { label: 'Input', cell: (row) => tokens(row.inputTokens) },
                    {
                      label: 'Output',
                      cell: (row) => tokens(row.outputTokens),
                    },
                    {
                      label: 'Cache read',
                      hidden: !rows.some(
                        (row) => row.cacheReadTokens !== undefined,
                      ),
                      cell: (row) => tokens(row.cacheReadTokens),
                    },
                    {
                      label: 'Cache write',
                      hidden: !rows.some(
                        (row) => row.cacheWriteTokens !== undefined,
                      ),
                      cell: (row) => tokens(row.cacheWriteTokens),
                    },
                    {
                      label: 'Reasoning',
                      hidden: !rows.some(
                        (row) => row.reasoningTokens !== undefined,
                      ),
                      cell: (row) => tokens(row.reasoningTokens),
                    },
                    {
                      label: 'Reported cost',
                      hidden: !hasCost,
                      cell: (row) =>
                        cost(row.reportedCost, row.reportedCostBuckets),
                    },
                    {
                      label: 'Estimate',
                      wide: true,
                      hidden: !showEstimates || !hasEstimate,
                      cell: (row) => estimateLabel(row, showEstimates),
                    },
                  ]}
                />
              </TokenCostDetails>
            </>
          )}
          {!!data?.taskOutcomes?.length && (
            <section
              className="content-stack"
              aria-labelledby="usage-task-outcomes-title"
            >
              <h4 id="usage-task-outcomes-title">
                Task outcomes and recorded cost
              </h4>
              <p>
                Current workflow state. Result quality is not independently
                evaluated here.
              </p>
              <UsageTable
                label="Task outcomes"
                key={JSON.stringify([scopeKey, days])}
                rows={data.taskOutcomes}
                rowKey={(outcome) =>
                  JSON.stringify([outcome.stationId, outcome.taskId])
                }
                heading={{
                  label: 'Task',
                  cell: (outcome) => (
                    <>
                      {outcome.taskId}
                      {outcome.state === 'available' && (
                        <time dateTime={outcome.taskCreatedAt}>
                          {formatDateTime(
                            outcome.taskCreatedAt,
                            'Creation time unavailable',
                          )}
                        </time>
                      )}
                    </>
                  ),
                }}
                columns={[
                  { label: 'Station', cell: (outcome) => outcome.stationId },
                  {
                    label: 'Workflow state',
                    cell: (outcome) =>
                      outcome.state === 'available' ? (
                        <StatusChip>
                          {taskStatusLabel(outcome.status)}
                        </StatusChip>
                      ) : (
                        'Outcome unavailable'
                      ),
                  },
                  {
                    label: 'Recorded cost',
                    cell: (outcome) =>
                      cost(undefined, outcome.reportedCostBuckets),
                  },
                  {
                    label: 'Receipts',
                    cell: (outcome) => outcome.receiptCount,
                  },
                ]}
              />
            </section>
          )}
          <div className="usage-rollup__footer">
            {receipts.length ? (
              <Button
                variant="secondary"
                aria-haspopup="dialog"
                onClick={() => setShowReceipts(true)}
              >
                <DocumentGlyph /> View receipts ({receipts.length})
              </Button>
            ) : (
              <span>{emptyPageLabel}</span>
            )}
            {cursor && (
              <Button variant="secondary" onClick={() => setCursor(undefined)}>
                First page
              </Button>
            )}
            {data?.nextCursor && (
              <Button
                variant="secondary"
                onClick={() => setCursor(data.nextCursor)}
              >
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
          <p>
            Coverage shows how many observed turns included usage data. Gaps can
            leave totals incomplete.
          </p>
          {!isLoading && !error && coverage.length === 0 && (
            <Empty label="Sources did not report coverage for this period" />
          )}
          {error && <p>Coverage could not be refreshed.</p>}
          {isLoading && <SkeletonBlock count={1} label="Loading coverage" />}
          <CoverageRecords coverage={coverage} />
        </Dialog>
      )}
      {showReceipts && data && (
        <Dialog
          title="Usage receipts"
          closeLabel="Close usage receipts"
          onClose={() => setShowReceipts(false)}
        >
          <p>
            Receipts show engine usage. Check your provider account for charges.
          </p>
          {!receipts.length && (
            <Empty variant="compact" label={emptyPageLabel} />
          )}
          {receipts.map((receipt) => (
            <UsageReceiptRecord
              key={JSON.stringify([receipt.stationId, receipt.id])}
              receipt={receipt}
              showEstimates={showEstimates}
            />
          ))}
        </Dialog>
      )}
    </section>
  );
}
