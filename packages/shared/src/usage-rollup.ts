import type {
  UsageCoverage,
  UsageReceipt,
  UsageRollup,
  UsageRollupGroupBy,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import {
  providerCostScope,
  providerPromptCacheInclusivity,
  providerUsageScope,
} from './usage-fold.js';

export const USAGE_ROLLUP_MAX_RECEIPTS = 500;
export const USAGE_ROLLUP_MAX_PAGE_SIZE = 100;

export interface UsageReceiptObservation extends UsageReceipt {
  /** Local assignment order, used for labels before projecting public receipts. */
  agentNameSourceSequence?: number;
}

export interface UsageRollupFoldInput {
  from: string;
  to: string;
  receipts: readonly UsageReceiptObservation[];
  /** Full bounded-window material, distinct from the paginated drilldown. */
  aggregateReceipts?: readonly UsageReceiptObservation[];
  coverage: readonly UsageCoverage[];
  groupBy?: UsageRollupGroupBy;
  cursor?: string;
  pageSize?: number;
}

function validAmount(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function addMeasured(current: number | undefined, next: number | undefined) {
  return validAmount(next) ? (current ?? 0) + next : current;
}

function worstPricingStatus(
  current: UsageRollupRow['pricingStatus'],
  next: UsageReceipt['pricing']['status'],
): UsageRollupRow['pricingStatus'] {
  const rank = { priced: 0, partial: 1, unpriced: 2 } as const;
  return rank[next] > rank[current] ? next : current;
}

function addCostBucket(
  buckets: Array<{ amount: number; currency: string }>,
  cost: UsageReceipt['reportedCost'],
) {
  if (!cost || !validAmount(cost.amount)) return;
  const bucket = buckets.find((item) => item.currency === cost.currency);
  if (bucket) bucket.amount += cost.amount;
  else buckets.push({ ...cost });
}

function keyFor(
  receipt: UsageReceipt,
  groupBy: UsageRollupFoldInput['groupBy'],
) {
  if (groupBy === 'agent')
    return receipt.agentId
      ? `agent:${JSON.stringify(receipt.agentId)}`
      : 'agent:unattributed';
  // Rollup windows use Station observation time. Provider-created clocks can
  // be late, early, or skewed and cannot move a Station-observed receipt into
  // a different local reporting day.
  const day = receipt.observedAt?.slice(0, 10);
  const part =
    groupBy === 'model'
      ? receipt.model
      : groupBy === 'station'
        ? receipt.stationId
        : groupBy === 'conversation'
          ? receipt.conversationId
          : groupBy === 'task'
            ? receipt.taskId
            : groupBy === 'project'
              ? receipt.projectSlug
              : groupBy === 'day'
                ? day
                : groupBy === 'connection'
                  ? receipt.connectionId
                  : groupBy === 'modelConnection'
                    ? receipt.modelConnectionId
                    : receipt.provider;
  // A connection id is configuration text and may be any word, including
  // `unattributed`; its keys quote the id so a real id never shares the
  // bucket for usage that recorded none.
  if (groupBy === 'connection' || groupBy === 'modelConnection')
    return `${groupBy}:${JSON.stringify(part ?? null)}`;
  return `${groupBy ?? 'provider'}:${part ?? 'unattributed'}`;
}

function publicReceipt({
  agentNameSourceSequence: _sequence,
  ...receipt
}: UsageReceiptObservation): UsageReceipt {
  return receipt;
}

/**
 * Pure receipt rollup. It deliberately does not turn absent fields into zero,
 * mix currencies/snapshots, or infer cache-inclusive totals for undeclared
 * providers. The existing provider declaration remains the one authority.
 */
export function foldUsageReceipts(input: UsageRollupFoldInput): UsageRollup {
  const pageSize = Math.min(
    Math.max(input.pageSize ?? 50, 1),
    USAGE_ROLLUP_MAX_PAGE_SIZE,
  );
  // Receipt identity is stable across local replay and peer pagination. A
  // repeated id is replacement, not another billable event; later observed
  // data wins so delayed corrections cannot double-count.
  const deduplicated = reconcileUsageReceiptObservations(
    input.aggregateReceipts ?? input.receipts,
  );
  // A rollup window is a Station observation window, never an untrusted
  // provider clock window. Legacy rows with no Station clock are deliberately
  // excluded here; a caller that elects to expose their lifetime total must
  // do so through a separately labelled legacy policy, not every date range.
  const aggregateMaterial = [...deduplicated.values()]
    .filter(
      (receipt) =>
        receipt.observedAt !== undefined &&
        receipt.observedAt >= `${input.from}T00:00:00.000Z` &&
        receipt.observedAt <= `${input.to}T23:59:59.999Z`,
    )
    .sort(
      (left, right) =>
        left.observedAt!.localeCompare(right.observedAt!) ||
        left.id.localeCompare(right.id),
    );
  // This is a global cap, so it must be applied only after cross-source
  // replacement/deduplication. The source(s) whose surviving material falls
  // past the cap are explicitly partial rather than silently disappearing.
  const dropped = aggregateMaterial.slice(USAGE_ROLLUP_MAX_RECEIPTS);
  const droppedByStation = new Map<string, number>();
  for (const receipt of dropped) {
    droppedByStation.set(
      receipt.stationId,
      (droppedByStation.get(receipt.stationId) ?? 0) + 1,
    );
  }
  const accepted = aggregateMaterial.slice(0, USAGE_ROLLUP_MAX_RECEIPTS);
  const accumulator = new UsageReceiptRowAccumulator(input.groupBy);
  for (const receipt of accepted) accumulator.add(receipt);
  // Source cursors are consumed before this fold. Keeping this function free
  // of a second offset prevents a remote page from being skipped twice.
  // `receipts` has already been selected by its source cursor. Never apply a
  // second offset here; doing so skips an entire page after a remote source
  // has advanced its observed-time/id cursor.
  const receipts = input.receipts
    .filter(
      (receipt) =>
        receipt.observedAt !== undefined &&
        receipt.observedAt >= `${input.from}T00:00:00.000Z` &&
        receipt.observedAt <= `${input.to}T23:59:59.999Z`,
    )
    .sort(
      (left, right) =>
        left.observedAt!.localeCompare(right.observedAt!) ||
        left.id.localeCompare(right.id),
    )
    .slice(0, pageSize);
  return {
    window: { from: input.from, to: input.to },
    rows: accumulator.snapshot(),
    aggregateReceipts:
      input.groupBy === 'agent' ? accepted.map(publicReceipt) : accepted,
    coverage: input.coverage.map((coverage) => {
      const droppedReceiptCount = droppedByStation.get(coverage.stationId);
      return droppedReceiptCount === undefined
        ? coverage
        : {
            ...coverage,
            state: 'partial' as const,
            reason: 'aggregate receipt cap reached',
            droppedReceiptCount,
            droppedReceiptWindow: { from: input.from, to: input.to },
          };
    }),
    receipts:
      input.groupBy === 'agent' ? receipts.map(publicReceipt) : receipts,
  };
}

/** Aggregates already reconciled receipts; the caller owns deduplication and query budgets. */
export class UsageReceiptRowAccumulator {
  private readonly rowMap = new Map<string, UsageRollupRow>();
  private readonly agentNameSequences = new Map<string, number>();
  constructor(
    private readonly groupBy: UsageRollupFoldInput['groupBy'],
    initial: readonly UsageRollupRow[] = [],
  ) {
    for (const row of initial) this.rowMap.set(row.key, cloneUsageRow(row));
  }
  add(receipt: UsageReceiptObservation): void {
    const key = keyFor(receipt, this.groupBy);
    const row = this.rowMap.get(key) ?? {
      key,
      stationId: receipt.stationId,
      provider: receipt.provider,
      ...(receipt.model ? { model: receipt.model } : {}),
      ...(receipt.conversationId
        ? { conversationId: receipt.conversationId }
        : {}),
      ...(receipt.taskId ? { taskId: receipt.taskId } : {}),
      ...(this.groupBy === 'project' && receipt.projectSlug
        ? { projectSlug: receipt.projectSlug }
        : {}),
      ...(this.groupBy === 'agent'
        ? {
            ...(receipt.agentId ? { agentId: receipt.agentId } : {}),
            agentName: receipt.agentId ?? 'Unattributed',
          }
        : {}),
      // Only the grouping that keys on a connection names it: other rows mix
      // connections, and private summary rows must keep their closed shape.
      ...(this.groupBy === 'connection' && receipt.connectionId
        ? { connectionId: receipt.connectionId }
        : {}),
      ...(this.groupBy === 'modelConnection' && receipt.modelConnectionId
        ? { modelConnectionId: receipt.modelConnectionId }
        : {}),
      ...(receipt.observedAt ? { day: receipt.observedAt.slice(0, 10) } : {}),
      pricingStatus: receipt.pricing?.status ?? 'unpriced',
      receiptCount: 0,
    };
    if (this.groupBy === 'agent' && receipt.agentId && receipt.agentName) {
      const sequence = receipt.agentNameSourceSequence ?? 0;
      if (sequence >= (this.agentNameSequences.get(key) ?? 0)) {
        row.agentName = receipt.agentName;
        this.agentNameSequences.set(key, sequence);
      }
    }
    const hadTokenMeasurements =
      row.inputTokens !== undefined ||
      row.outputTokens !== undefined ||
      row.cacheReadTokens !== undefined ||
      row.cacheWriteTokens !== undefined;
    row.inputTokens = addMeasured(row.inputTokens, receipt.inputTokens);
    row.outputTokens = addMeasured(row.outputTokens, receipt.outputTokens);
    row.reasoningTokens = addMeasured(
      row.reasoningTokens,
      receipt.reasoningTokens,
    );
    row.cacheReadTokens = addMeasured(
      row.cacheReadTokens,
      receipt.cacheReadTokens,
    );
    row.cacheWriteTokens = addMeasured(
      row.cacheWriteTokens,
      receipt.cacheWriteTokens,
    );
    // This query makes cache semantics explicit. It does not generate an
    // extra total: callers may only use a cache-inclusive label when shared
    // authority says the provider is disjoint.
    providerPromptCacheInclusivity(receipt.provider);
    if (receipt.reportedCost && validAmount(receipt.reportedCost.amount)) {
      row.reportedCostBuckets ??= [];
      addCostBucket(row.reportedCostBuckets, receipt.reportedCost);
      if (!row.reportedCost) row.reportedCost = { ...receipt.reportedCost };
      else if (row.reportedCost.currency === receipt.reportedCost.currency)
        row.reportedCost.amount += receipt.reportedCost.amount;
      else {
        delete row.reportedCost;
      }
    }
    if (receipt.estimatedCost && validAmount(receipt.estimatedCost.amount)) {
      row.estimatedCostBuckets ??= [];
      const bucket = row.estimatedCostBuckets.find(
        (item) =>
          item.currency === receipt.estimatedCost!.currency &&
          item.pricingSnapshotId === receipt.estimatedCost!.pricingSnapshotId &&
          item.pricingSnapshotCapturedAt ===
            receipt.estimatedCost!.pricingSnapshotObservedAt &&
          item.pricingSnapshotSource ===
            receipt.estimatedCost!.pricingSnapshotSource,
      );
      if (bucket) bucket.amount += receipt.estimatedCost.amount;
      else
        row.estimatedCostBuckets.push({
          amount: receipt.estimatedCost.amount,
          currency: receipt.estimatedCost.currency,
          pricingSnapshotId: receipt.estimatedCost.pricingSnapshotId,
          ...(receipt.estimatedCost.pricingSnapshotObservedAt
            ? {
                pricingSnapshotCapturedAt:
                  receipt.estimatedCost.pricingSnapshotObservedAt,
              }
            : {}),
          ...(receipt.estimatedCost.pricingSnapshotSource
            ? {
                pricingSnapshotSource:
                  receipt.estimatedCost.pricingSnapshotSource,
              }
            : {}),
        });
      if (!row.estimatedCost) row.estimatedCost = { ...receipt.estimatedCost };
      else if (
        row.estimatedCost.currency === receipt.estimatedCost.currency &&
        row.estimatedCost.pricingSnapshotId ===
          receipt.estimatedCost.pricingSnapshotId &&
        row.estimatedCost.pricingSnapshotObservedAt ===
          receipt.estimatedCost.pricingSnapshotObservedAt &&
        row.estimatedCost.pricingSnapshotSource ===
          receipt.estimatedCost.pricingSnapshotSource
      )
        row.estimatedCost.amount += receipt.estimatedCost.amount;
      else {
        delete row.estimatedCost;
      }
    }
    // Provider-cost companion receipts have no token estimate of their own;
    // they must not downgrade the status of the paired, snapshot-priced token
    // receipt merely because the provider reported an exact charge instead.
    if (
      receipt.inputTokens !== undefined ||
      receipt.outputTokens !== undefined ||
      receipt.cacheReadTokens !== undefined ||
      receipt.cacheWriteTokens !== undefined
    )
      row.pricingStatus = hadTokenMeasurements
        ? worstPricingStatus(
            row.pricingStatus,
            receipt.pricing?.status ?? 'unpriced',
          )
        : (receipt.pricing?.status ?? 'unpriced');
    row.receiptCount += 1;
    this.rowMap.set(key, row);
  }
  snapshot(): UsageRollupRow[] {
    return [...this.rowMap.values()].map((value) => {
      const row = cloneUsageRow(value);
      if (row.reportedCostBuckets?.length === 1)
        row.reportedCost = { ...row.reportedCostBuckets[0] };
      else if ((row.reportedCostBuckets?.length ?? 0) > 1)
        delete row.reportedCost;
      if (row.estimatedCostBuckets?.length === 1) {
        const bucket = row.estimatedCostBuckets[0];
        row.estimatedCost = {
          amount: bucket.amount,
          currency: bucket.currency,
          pricingSnapshotId: bucket.pricingSnapshotId,
          ...(bucket.pricingSnapshotCapturedAt
            ? { pricingSnapshotObservedAt: bucket.pricingSnapshotCapturedAt }
            : {}),
          ...(bucket.pricingSnapshotSource
            ? { pricingSnapshotSource: bucket.pricingSnapshotSource }
            : {}),
        };
      } else if ((row.estimatedCostBuckets?.length ?? 0) > 1)
        delete row.estimatedCost;
      return row;
    });
  }
}
function cloneUsageRow(row: UsageRollupRow): UsageRollupRow {
  return {
    ...row,
    ...(row.reportedCost ? { reportedCost: { ...row.reportedCost } } : {}),
    ...(row.estimatedCost ? { estimatedCost: { ...row.estimatedCost } } : {}),
    ...(row.reportedCostBuckets
      ? {
          reportedCostBuckets: row.reportedCostBuckets.map((bucket) => ({
            ...bucket,
          })),
        }
      : {}),
    ...(row.estimatedCostBuckets
      ? {
          estimatedCostBuckets: row.estimatedCostBuckets.map((bucket) => ({
            ...bucket,
          })),
        }
      : {}),
  };
}

/**
 * One receipt per receipt id. A repeated id is the same fact observed again,
 * never another billable event: observations are ordered by durable source
 * sequence (then observation time) and reconciled, a cumulative reporter's
 * sparse restatement keeping the components it omitted. Shared by the
 * windowed rollup and the conversation usage tree.
 */
export function reconcileUsageReceiptObservations(
  receipts: readonly UsageReceiptObservation[],
): Map<string, UsageReceiptObservation> {
  const deduplicated = new Map<string, UsageReceiptObservation>();
  const observations = [...receipts].sort((left, right) => {
    const identity =
      left.id.localeCompare(right.id) ||
      left.stationId.localeCompare(right.stationId) ||
      (left.threadId ?? '').localeCompare(right.threadId ?? '');
    if (identity) return identity;
    const hasSequence =
      Number(left.sourceSequence !== undefined) -
      Number(right.sourceSequence !== undefined);
    if (hasSequence) return hasSequence;
    return (
      (left.sourceSequence ?? 0) - (right.sourceSequence ?? 0) ||
      (left.observedAt ?? '').localeCompare(right.observedAt ?? '')
    );
  });
  for (const receipt of observations) {
    const current = deduplicated.get(receipt.id);
    deduplicated.set(
      receipt.id,
      current ? mergeReceiptObservations(current, receipt) : receipt,
    );
  }
  return deduplicated;
}

function mergeReceiptObservations(
  current: UsageReceiptObservation,
  candidate: UsageReceiptObservation,
): UsageReceiptObservation {
  const sequenceOrdered =
    current.stationId === candidate.stationId &&
    current.threadId === candidate.threadId &&
    current.sourceSequence !== undefined &&
    candidate.sourceSequence !== undefined;
  const candidateIsNewer = sequenceOrdered
    ? candidate.sourceSequence! >= current.sourceSequence!
    : (candidate.observedAt ?? '') >= (current.observedAt ?? '');
  const newer = candidateIsNewer ? candidate : current;
  const older = candidateIsNewer ? current : candidate;
  const cumulativeTokens =
    providerUsageScope(newer.provider) === 'session-cumulative' &&
    !newer.reportedCost;
  const cumulativeCost =
    providerCostScope(newer.provider) === 'engine-process-cumulative' &&
    newer.reportedCost !== undefined;
  if (!cumulativeTokens && !cumulativeCost) return newer;
  const result = { ...newer };
  let inheritedComponent = false;
  if (cumulativeTokens) {
    for (const field of [
      'inputTokens',
      'outputTokens',
      'cacheReadTokens',
      'cacheWriteTokens',
      'reasoningTokens',
    ] as const) {
      if (result[field] === undefined && older[field] !== undefined) {
        result[field] = older[field];
        inheritedComponent = true;
      }
    }
  }
  const sameRoute =
    older.route?.id === newer.route?.id &&
    older.route?.modelRevision === newer.route?.modelRevision &&
    older.route?.tariffId === newer.route?.tariffId;
  if (older.model !== newer.model) delete result.model;
  if (
    cumulativeTokens &&
    (!sameRoute ||
      inheritedComponent ||
      older.model !== newer.model ||
      older.pricing.pricingSnapshotId !== newer.pricing.pricingSnapshotId)
  )
    delete result.retailEquivalent;
  if (
    cumulativeTokens &&
    (inheritedComponent ||
      older.model !== newer.model ||
      older.pricing.pricingSnapshotId !== newer.pricing.pricingSnapshotId)
  ) {
    delete result.estimatedCost;
    result.pricing = { ...newer.pricing, status: 'unpriced' };
  }
  return result;
}
