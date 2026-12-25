import type { TaskStatus } from './task-graph.js';

/**
 * Read-only, provider-observed usage facts. These are not invoices and never
 * grant billing or routing authority (station#4135).
 */
export interface PublishedTariffBasis {
  routeId: string;
  modelRevision: string;
  tariffId: string;
  sourceUrl: string;
  sourceArtifactId: string;
  reviewedAt: string;
  effectiveAt: string;
  validUntil: string;
  cacheInput: 'disjoint' | 'included';
  reasoning: 'included-in-output' | 'separate' | 'unknown';
  reasoningPerMillion?: number;
}

export type PublishedRateRetailEquivalent =
  | {
      state: 'available' | 'stale';
      amount: number;
      currency: string;
      basis: PublishedTariffBasis;
    }
  | {
      state: 'unavailable';
      reason:
        | 'price-unavailable'
        | 'route-unverified'
        | 'category-unverified'
        | 'tariff-not-effective';
    };

export interface PricingSnapshot {
  id: string;
  /** When this immutable catalog observation was captured, not when read. */
  capturedAt: string;
  /** The catalog authority that produced this observation. */
  source?: string;
  currency: string;
  provider: string;
  model: string;
  inputPerMillion?: number;
  outputPerMillion?: number;
  cacheReadPerMillion?: number;
  cacheWritePerMillion?: number;
  publishedTariff?: PublishedTariffBasis;
}

/** The absence of a price is evidence too; never render it as a zero. */
export type UsagePricingStatus = 'priced' | 'partial' | 'unpriced';

export interface OpenCodeStepModelObservation {
  source: 'opencode-step-started';
  assistantMessageId: string;
  /** Exact OpenCode providerID and model.id from the same step. */
  providerId: string;
  modelId: string;
}

export interface UsageReceipt {
  /** Stable receipt identity. Replacement receipts retain this identity. */
  id: string;
  /** The exact canonical event that Station observed. */
  sourceEventId?: string;
  /** Durable order within this Station thread; resolves observation-time ties. */
  sourceSequence?: number;
  stationId: string;
  provider: string;
  model?: string;
  servedModelObservation?: OpenCodeStepModelObservation;
  /** Opaque engine/profile attribution; absent means the account is unknown. */
  accountKey?: string;
  /**
   * The engine connection last recorded in this process run. Absent means it
   * recorded none (including every pre-attribution session); it is never
   * inferred from `provider`.
   */
  connectionId?: string;
  /**
   * The model connection of the accepted Station-resolved launch plan in
   * effect at this usage, within the same process. Absent when the engine
   * chose its own model or nothing was recorded.
   */
  modelConnectionId?: string;
  threadId?: string;
  turnId?: string;
  conversationId?: string;
  taskId?: string;
  /** Station Agent identity recorded for the turn. Absent when unattributed. */
  agentId?: string;
  /** Display name recorded with the turn's Agent assignment. */
  agentName?: string;
  /** The Project the Session ran in (#5068), from its start record. */
  projectSlug?: string;
  occurredAt?: string;
  /** When Station observed this fact. Undefined is an honest legacy gap. */
  observedAt?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  /** Explicit serving-route identity; provider/model labels alone do not establish it. */
  route?: {
    id: string;
    modelRevision: string;
    tariffId: string;
    provenance: {
      authority: 'provider-reported' | 'host-observed';
      sourceRef: string;
    };
  };
  retailEquivalent?: PublishedRateRetailEquivalent;
  /** Exact provider amount; it is never recomputed or normalized. */
  reportedCost?: { amount: number; currency: string };
  /** A locally computed estimate under this immutable snapshot only. */
  estimatedCost?: {
    amount: number;
    currency: string;
    pricingSnapshotId: string;
    /** Immutable snapshot observation; absent only on pre-snapshot receipts. */
    pricingSnapshotObservedAt?: string;
    pricingSnapshotSource?: string;
  };
  /** Snapshot provenance for this receipt, including unpriceable receipts. */
  pricing: {
    status: UsagePricingStatus;
    pricingSnapshotId?: string;
    pricingSnapshotCapturedAt?: string;
    pricingSnapshotSource?: string;
    /** Exact catalog identity used for a priced receipt. */
    provider?: string;
    model?: string;
    currency?: string;
  };
}

export type UsageCoverageState =
  | 'complete'
  | 'partial'
  | 'offline'
  | 'stale'
  | 'unknown';

export interface UsageCoverage {
  stationId: string;
  state: UsageCoverageState;
  reason?: string;
  observedAt?: string;
  /** Last Station observation included in this window, if one exists. */
  observedThrough?: string;
  /** Freshness is explicit so an old complete source does not read as live. */
  freshness?: 'fresh' | 'stale' | 'unknown';
  /** What Station observed versus what the provider actually reported. */
  observedTurnCount?: number;
  usageReportedTurnCount?: number;
  /** Provider/window subcoverage; the source state is their weakest result. */
  providers?: UsageProviderCoverage[];
  /** Material omitted after global deduplication exceeded the aggregate cap. */
  droppedReceiptCount?: number;
  /** The requested observation window of the omitted aggregate material. */
  droppedReceiptWindow?: { from: string; to: string };
  window: { from: string; to: string };
}

export interface UsageProviderCoverage {
  provider: string;
  state: UsageCoverageState;
  window: { from: string; to: string };
  observedTurnCount?: number;
  usageReportedTurnCount?: number;
  observedThrough?: string;
  freshness?: 'fresh' | 'stale' | 'unknown';
  reason?: string;
}

/** Row groupings a usage rollup supports. */
export type UsageRollupGroupBy =
  | 'provider'
  | 'model'
  | 'station'
  | 'conversation'
  | 'task'
  | 'project'
  | 'agent'
  | 'day'
  | 'connection'
  | 'modelConnection';

export interface UsageRollupRow {
  key: string;
  stationId: string;
  provider: string;
  model?: string;
  /** Set only on `groupBy: 'connection'` rows with recorded attribution. */
  connectionId?: string;
  /** Set only on `groupBy: 'modelConnection'` rows with recorded attribution. */
  modelConnectionId?: string;
  conversationId?: string;
  taskId?: string;
  /** Set on `groupBy: 'project'` rows with recorded attribution. */
  projectSlug?: string;
  /** Set on attributed `groupBy: 'agent'` rows. */
  agentId?: string;
  /** Agent registry name, latest recorded name, ID fallback, or Unattributed. */
  agentName?: string;
  day?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  /** Only values sharing one currency may appear in this total. */
  reportedCost?: { amount: number; currency: string };
  /** Only estimates sharing one immutable snapshot and currency are summed. */
  estimatedCost?: {
    amount: number;
    currency: string;
    pricingSnapshotId: string;
    pricingSnapshotObservedAt?: string;
    pricingSnapshotSource?: string;
  };
  /** The displayed estimate can be incomplete even when a priced bucket exists. */
  pricingStatus: UsagePricingStatus;
  /** Cost buckets preserve mixed currencies/snapshots instead of erasing them. */
  reportedCostBuckets?: Array<{ amount: number; currency: string }>;
  estimatedCostBuckets?: Array<{
    amount: number;
    currency: string;
    pricingSnapshotId: string;
    pricingSnapshotCapturedAt?: string;
    pricingSnapshotSource?: string;
  }>;
  receiptCount: number;
}

export interface UsageRollup {
  window: { from: string; to: string };
  rows: UsageRollupRow[];
  coverage: UsageCoverage[];
  receipts: UsageReceipt[];
  /**
   * Bounded source material used to derive `rows`. This is deliberately
   * separate from the receipt drilldown page: changing a page cursor must
   * never turn a full-window total into a page total. It is an internal
   * source-transfer field and is omitted by the public route.
   */
  aggregateReceipts?: UsageReceipt[];
  nextCursor?: string;
  taskOutcomes?: UsageTaskOutcome[];
}

/** Current Task workflow state, never an independent assessment of result quality. */
export type UsageTaskOutcome =
  | {
      stationId: string;
      taskId: string;
      receiptCount: number;
      reportedCostBuckets: Array<{ amount: number; currency: string }>;
      state: 'available';
      taskCreatedAt: string;
      status: TaskStatus;
    }
  | {
      stationId: string;
      taskId: string;
      receiptCount: number;
      reportedCostBuckets: Array<{ amount: number; currency: string }>;
      state: 'unavailable' | 'restricted';
    };

export function isPublishedTariffBasis(
  value: unknown,
): value is PublishedTariffBasis {
  if (!value || typeof value !== 'object') return false;
  const basis = value as Record<string, unknown>;
  for (const key of [
    'routeId',
    'modelRevision',
    'tariffId',
    'sourceUrl',
    'sourceArtifactId',
  ])
    if (typeof basis[key] !== 'string' || !basis[key].trim()) return false;
  for (const key of ['reviewedAt', 'effectiveAt', 'validUntil'])
    if (
      typeof basis[key] !== 'string' ||
      !Number.isFinite(Date.parse(basis[key]))
    )
      return false;
  if (
    Date.parse(String(basis.validUntil)) < Date.parse(String(basis.effectiveAt))
  )
    return false;
  return (
    ['disjoint', 'included'].includes(String(basis.cacheInput)) &&
    ['included-in-output', 'separate', 'unknown'].includes(
      String(basis.reasoning),
    ) &&
    (basis.reasoningPerMillion === undefined ||
      (typeof basis.reasoningPerMillion === 'number' &&
        Number.isFinite(basis.reasoningPerMillion) &&
        basis.reasoningPerMillion >= 0))
  );
}

/**
 * #5068: a Project's total and its coordinator's share from its per-Task
 * rollup rows (`groupBy: 'task'` filtered to the Project). Every receipt lands
 * in exactly one row: the coordinator's (no Task) or one Task's. Tokens are
 * input plus output; a row that reported neither adds nothing, and a total
 * nothing reported to is `undefined`, never zero.
 */
export function projectUsageTotals(rows: readonly UsageRollupRow[]): {
  total?: number;
  coordinator?: number;
} {
  let total: number | undefined;
  let coordinator: number | undefined;
  for (const row of rows) {
    if (row.inputTokens === undefined && row.outputTokens === undefined)
      continue;
    const value = (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
    total = (total ?? 0) + value;
    if (!row.taskId) coordinator = (coordinator ?? 0) + value;
  }
  return { total, coordinator };
}

/** Turn trigger attribution for Landing Tax analytics. */
export type LandingTaxTurnTrigger =
  | 'user'
  | 'ci_failure'
  | 'git_conflict'
  | 'poll';

/** Terminal or current state of a Task's pull request for Landing Tax analytics. */
export type LandingTaxPrTerminalState = 'open' | 'merged' | 'closed_unmerged';

/** PR milestone facts joined against canonical `UsageReceipt` observations. */
export interface LandingTaxTaskMilestone {
  taskId: string;
  /** ISO timestamp when the Task's PR was first opened. Absent if no PR opened. */
  prFirstOpenedAt?: string;
  /** Current or terminal PR state. */
  prTerminalState?: LandingTaxPrTerminalState;
  /** True when an open PR is stale/dirty (conflicting or abandoned past threshold). */
  staleDirty?: boolean;
  /** Optional per-turn trigger tags (`turnId` -> trigger tag). */
  turnTriggers?: Readonly<Record<string, LandingTaxTurnTrigger>>;
}

export interface LandingTaxTaskBreakdown {
  taskId: string;
  prFirstOpenedAt?: string;
  prTerminalState?: LandingTaxPrTerminalState;
  staleDirty?: boolean;
  prePrOpenTokens?: number;
  postPrOpenTokens?: number;
  totalTaskTokens?: number;
  /** `postPrOpenTokens / totalTaskTokens`; undefined when unknown or no PR opened. */
  landingTaxRatio?: number;
  tokensByTrigger?: Readonly<Partial<Record<LandingTaxTurnTrigger, number>>>;
  receiptCount: number;
}

/**
 * Post-PR token efficiency rollup. Missing or unknown evidence stays
 * `undefined` and surfaces through `coverage` — never fabricated as zero.
 */
export interface LandingTaxSummary {
  window: { from: string; to: string };
  coverage: UsageCoverage[];
  /** `postPrOpenTokens / totalTaskTokens` across PR tasks with token evidence. */
  landingTaxRatio?: number;
  prePrOpenTokens?: number;
  postPrOpenTokens?: number;
  totalTaskTokens?: number;
  /** Tokens spent in closed_unmerged or stale-dirty PR tasks. */
  deadBranchTokens?: number;
  /** Total PR-task tokens divided by merged PR count; undefined when unmeasurable. */
  tokensPerMergedPr?: number;
  mergedPrCount: number;
  closedUnmergedPrCount: number;
  openPrCount: number;
  staleDirtyPrCount: number;
  tokensByTrigger: Readonly<Partial<Record<LandingTaxTurnTrigger, number>>>;
  tasks: readonly LandingTaxTaskBreakdown[];
}
