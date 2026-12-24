import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { UsageRollupRow } from '@kontourai/station-contracts/usage-rollup';
import { providerCostScope } from '@kontourai/station-shared/usage-fold';

/** One engine's usage, a row for each day. */
export interface EngineUsage {
  provider: string;
  rows: readonly UsageRollupRow[];
}

type Money = { currency: string; amount: number };

export interface UsageCost {
  /** The sum, for each currency. */
  costs: Money[];
  /** Engines with tokens and no cost at all: they are not in the sum. */
  without: string[];
  /** Engines with a cost on some days only: the sum is a little low. */
  partly: string[];
}

/** Input plus output, or `undefined` when neither was reported. */
export function usageRowTokens(row: UsageRollupRow): number | undefined {
  if (row.inputTokens === undefined && row.outputTokens === undefined)
    return undefined;
  return (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
}

export const engineName = (provider: string) =>
  engineDisplayLabel(provider) ?? provider;

const reportedOf = (row: UsageRollupRow) =>
  row.reportedCostBuckets ?? (row.reportedCost ? [row.reportedCost] : []);
const estimatedOf = (row: UsageRollupRow) =>
  row.estimatedCostBuckets ?? (row.estimatedCost ? [row.estimatedCost] : []);

/**
 * What the usage cost, as one sum. An engine's own figure and Station's
 * estimate can describe the same turns, so for each engine and day the
 * engine's own counts, and the estimate only where there is none. It needs
 * the usage of each engine: a total over all of them cannot tell.
 *
 * An engine whose figure is a running total has all of a chat's cost on the
 * chat's last day, so for it the whole period decides: with any figure of its
 * own no day is estimated, and a day without one misses nothing.
 */
export function usageCost(
  engines: readonly EngineUsage[],
  showEstimates: boolean,
): UsageCost {
  const totals = new Map<string, number>();
  const priced = new Set<string>();
  const unpriced = new Set<string>();
  for (const { provider, rows } of engines) {
    const name = engineName(provider);
    const running =
      providerCostScope(provider) === 'engine-process-cumulative' &&
      rows.some((row) => reportedOf(row).length > 0);
    for (const row of rows) {
      const reported = reportedOf(row);
      const known =
        reported.length || running || !showEstimates
          ? reported
          : estimatedOf(row);
      if (known.length) priced.add(name);
      else if (!running && usageRowTokens(row)) unpriced.add(name);
      for (const { currency, amount } of known)
        totals.set(currency, (totals.get(currency) ?? 0) + amount);
    }
  }
  return {
    costs: [...totals].map(([currency, amount]) => ({ currency, amount })),
    without: [...unpriced].filter((name) => !priced.has(name)),
    partly: [...unpriced].filter((name) => priced.has(name)),
  };
}

function amountWords({ currency, amount }: Money): string {
  const digits = amount >= 10 ? 0 : 2;
  if (!/^[A-Z]{3}$/.test(currency))
    return `${amount.toFixed(digits)} ${currency}`;
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount);
}

/** "about $78", or `undefined` when nothing has a cost. */
export function aboutCost(costs: readonly Money[]): string | undefined {
  return costs.length
    ? `about ${costs.map(amountWords).join(' and ')}`
    : undefined;
}
