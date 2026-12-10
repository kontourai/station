import type { ConversationStatsMeasurement } from '@kontourai/station-contracts/runtime';
import {
  formatMeasuredCostUsd as formatUsd,
  UNREPORTED_MEASUREMENT_TEXT,
} from '@kontourai/station-shared/usage-measurement';
import { useSyncExternalStore } from 'react';
import { deviceSettingsStore } from './device-settings-store';

const getShowEstimatedCosts = () =>
  deviceSettingsStore.get('showEstimatedCosts');

export function conversationCostSource(
  measurement: ConversationStatsMeasurement | undefined,
) {
  return measurement?.source === 'engine-events' &&
    measurement.provider !== 'claude'
    ? 'reported'
    : 'estimated';
}

export function useShowEstimatedCosts(): boolean {
  return useSyncExternalStore(
    deviceSettingsStore.subscribe,
    getShowEstimatedCosts,
    getShowEstimatedCosts,
  );
}

export function setShowEstimatedCosts(show: boolean): void {
  deviceSettingsStore.set('showEstimatedCosts', show);
}

export function formatMeasuredCostUsd(
  amount: number | undefined,
  source: 'reported' | 'estimated',
  showEstimates = getShowEstimatedCosts(),
): string {
  return (
    formatCost(
      amount === undefined ? undefined : { amount, currency: 'USD' },
      source,
      showEstimates,
    ) ?? UNREPORTED_MEASUREMENT_TEXT
  );
}

export function formatCost(
  cost: { amount: number; currency: string } | undefined,
  source: 'reported' | 'estimated',
  showEstimates = getShowEstimatedCosts(),
  fractionDigits = 4,
): string | undefined {
  if (!cost || (source === 'estimated' && !showEstimates)) return undefined;
  const amount =
    cost.currency === 'USD'
      ? fractionDigits === 4
        ? formatUsd(cost.amount)
        : `$${cost.amount.toFixed(fractionDigits)}`
      : `${cost.amount.toFixed(fractionDigits)} ${cost.currency}`;
  return source === 'estimated' ? `${amount} est.` : amount;
}

export function formatUsdBreakdown(
  reported: number | undefined,
  estimate: number | undefined,
  showEstimates: boolean,
  fractionDigits = 2,
): string | undefined {
  return (
    [
      formatCost(
        reported === undefined
          ? undefined
          : { currency: 'USD', amount: reported },
        'reported',
        showEstimates,
        fractionDigits,
      ),
      formatCost(
        estimate === undefined
          ? undefined
          : { currency: 'USD', amount: estimate },
        'estimated',
        showEstimates,
        fractionDigits,
      ),
    ]
      .filter(Boolean)
      .join(' · ') || undefined
  );
}

type Cost = { amount: number; currency: string };

export function formatCostBuckets(
  reported: readonly Cost[] | undefined,
  estimated: readonly Cost[] | undefined,
  showEstimates: boolean,
): string | undefined {
  return (
    [
      ...(reported ?? []).map((bucket) =>
        formatCost(bucket, 'reported', showEstimates),
      ),
      ...(estimated ?? []).map((bucket) =>
        formatCost(bucket, 'estimated', showEstimates),
      ),
    ]
      .filter(Boolean)
      .join(' · ') || undefined
  );
}
