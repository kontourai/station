// Meter rungs are theme tokens (#2140). The literals this returned were the
// dark values, painted through `style={}` where the theme cannot follow; on
// light the mid and low rungs measured 2.2:1 and 2.5:1 against a white panel.
export function getContextWindowColor(percentage: number): string {
  return percentage > 80
    ? 'var(--meter-high)'
    : percentage > 50
      ? 'var(--meter-mid)'
      : 'var(--meter-low)';
}

export function formatAverageTokens(
  totalTokens: number | undefined,
  turns: number,
) {
  // `undefined` is "never measured", and an average of an unmeasured
  // figure is not zero — the caller renders the shared unreported dash
  // (archive#3201).
  if (turns <= 0 || totalTokens === undefined) {
    return null;
  }

  return Math.round(totalTokens / turns).toLocaleString();
}

/**
 * An engine-reported cost in the engine's own unit, never as USD: `0.0745
 * credits`, `1.20 EUR`. A currency code stays a suffix; a vendor unit is
 * pluralized only when it is a plain lowercase word.
 */
export function formatReportedCost(cost: {
  amount: number;
  unit: string;
}): string {
  const amount =
    cost.amount >= 100
      ? cost.amount.toFixed(0)
      : cost.amount >= 1
        ? cost.amount.toFixed(2)
        : cost.amount.toPrecision(3).replace(/0+$/, '').replace(/\.$/, '');
  const word = /^[a-z]+$/.test(cost.unit);
  const unit =
    word && cost.amount !== 1 && !cost.unit.endsWith('s')
      ? `${cost.unit}s`
      : cost.unit;
  return `${amount} ${unit}`;
}

/**
 * The cost of one turn, or `undefined` when there is none to divide: no cost
 * was reported, or no turn was counted. The Usage tab's
 * average reads this, so a zero-turn chat shows no per-turn cost.
 */
export function perTurnCostUsd(stats: {
  estimatedCost?: number;
  turns: number;
}): number | undefined {
  return stats.estimatedCost === undefined || stats.turns <= 0
    ? undefined
    : stats.estimatedCost / stats.turns;
}
