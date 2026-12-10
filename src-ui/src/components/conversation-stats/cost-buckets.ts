import type {
  ThreadUsageEstimatedCost,
  ThreadUsageReportedCost,
} from '@kontourai/station-contracts/thread-usage-tree';
import { formatMeasuredCostUsd } from '@kontourai/station-shared/usage-measurement';

function formatMoney(
  amount: number,
  currency: string,
  compact = false,
): string {
  if (compact && currency === 'USD' && amount > 0 && amount < 0.01)
    return formatMeasuredCostUsd(amount);
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      maximumFractionDigits: amount > 0 && amount < 0.01 ? 4 : 2,
    }).format(amount);
  } catch {
    // A currency code Intl does not know is still shown, never dropped.
    return `${amount.toFixed(2)} ${currency}`;
  }
}

export function formatCostBuckets(
  reported: readonly ThreadUsageReportedCost[] | undefined,
  estimated: readonly ThreadUsageEstimatedCost[] | undefined,
  presentation: 'breakdown' | 'signature' | 'details' = 'breakdown',
): string | undefined {
  const compact = presentation !== 'breakdown';
  const parts = [
    ...(reported ?? []).map((bucket) => {
      const amount = formatMoney(bucket.amount, bucket.currency, compact);
      return presentation === 'signature' ? amount : `${amount} reported`;
    }),
    ...(estimated ?? []).map((bucket) =>
      compact
        ? `${formatMoney(bucket.amount, bucket.currency, true)} est.`
        : `~${formatMoney(bucket.amount, bucket.currency)} estimated`,
    ),
  ];
  // Listed side by side, never joined with "+": these amounts are not
  // summable with each other.
  return parts.length > 0 ? parts.join(' · ') : undefined;
}
