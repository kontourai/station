import type {
  UsageCoverage,
  UsageReceipt,
} from '@kontourai/station-contracts/usage-rollup';
import type { UsageAggregator } from './usage-aggregator.js';
import type {
  UsageReceiptSource,
  UsageRollupReadAuthority,
  UsageRollupRequest,
} from './usage-rollup-service.js';

function fallbackCoverage(
  stationId: string,
  { from, to }: UsageRollupRequest,
  receipts: readonly UsageReceipt[] | undefined,
): UsageCoverage {
  const source = { stationId, window: { from, to } };
  if (!receipts)
    return {
      ...source,
      state: 'unknown',
      reason: 'canonical session usage unavailable',
    };
  if (!receipts.length)
    return {
      ...source,
      state: 'unknown',
      reason: 'no indexed usage observations for this window',
      freshness: 'unknown',
    };
  if (receipts.some((receipt) => !receipt.observedAt))
    return {
      ...source,
      state: 'partial',
      reason: 'legacy receipts have no Station-observed ingestion time',
    };
  return { ...source, state: 'complete' };
}

/** Adapter over existing canonical EventStore folds; no second event model. */
export class LocalUsageReceiptSource implements UsageReceiptSource {
  constructor(
    readonly stationId: string,
    private readonly usageAggregator: Pick<
      UsageAggregator,
      'readUsageReceipts'
    >,
  ) {}

  async read(
    request: UsageRollupRequest,
    authority: UsageRollupReadAuthority,
    _signal: AbortSignal,
  ) {
    // Both reads narrow inside the bounded selection: filtering after the
    // 500-observation aggregate would let a busy engine or connection crowd
    // a quiet one out of the window and still report it as covered.
    const filter = {
      ...(request.groupBy === 'agent' ? { includeAgentAttribution: true } : {}),
      ...(request.provider ? { provider: request.provider } : {}),
      ...(request.connectionId !== undefined
        ? { connectionId: request.connectionId }
        : {}),
      ...(request.modelConnectionId !== undefined
        ? { modelConnectionId: request.modelConnectionId }
        : {}),
    };
    const page =
      request.drilldown === false
        ? undefined
        : this.usageAggregator.readUsageReceipts(this.stationId, authority, {
            ...request,
            filter,
          });
    const aggregate = this.usageAggregator.readUsageReceipts(
      this.stationId,
      authority,
      {
        from: request.from,
        to: request.to,
        pageSize: 500,
        aggregate: true,
        filter,
      },
    );
    const baseCoverage =
      aggregate?.coverage ??
      page?.coverage ??
      fallbackCoverage(
        this.stationId,
        request,
        page?.receipts ?? aggregate?.receipts,
      );
    const coverage: UsageCoverage =
      (!aggregate || aggregate.nextCursor) && baseCoverage.state === 'complete'
        ? {
            ...baseCoverage,
            state: 'partial',
            reason: aggregate
              ? 'aggregate observation limit reached (500); additional window material is missing'
              : 'canonical aggregate usage unavailable',
          }
        : baseCoverage;
    return {
      receipts: page?.receipts ?? [],
      ...(aggregate ? { aggregateReceipts: aggregate.receipts } : {}),
      coverage,
      ...(page?.nextCursor ? { nextCursor: page.nextCursor } : {}),
    };
  }
}
