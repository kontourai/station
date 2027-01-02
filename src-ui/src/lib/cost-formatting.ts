import type { ConversationStatsMeasurement } from '@kontourai/station-contracts/runtime';
import {
  formatCostAmount,
  formatMeasuredCostUsd as formatUsd,
  UNREPORTED_MEASUREMENT_TEXT,
} from '@kontourai/station-shared/usage-measurement';
import { useSyncExternalStore } from 'react';
import { deviceSettingsStore } from './device-settings-store';

const getShowEstimatedCosts = () =>
  deviceSettingsStore.get('replySignature').estimates ?? true;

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
  deviceSettingsStore.update('replySignature', (current) => ({
    ...current,
    estimates: show,
  }));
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
      ? formatUsd(cost.amount, fractionDigits)
      : `${formatCostAmount(cost.amount, fractionDigits)} ${cost.currency}`;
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

let chatCurrencyFormat:
  | { currency: string; formatter: Intl.NumberFormat }
  | undefined;

function formatChatCost({ amount, currency }: Cost): string {
  if (Math.abs(amount) > 0 && Math.abs(amount) < 0.01)
    return currency === 'USD'
      ? formatUsd(amount)
      : `${formatCostAmount(amount)} ${currency}`;
  try {
    if (chatCurrencyFormat && chatCurrencyFormat.currency === currency)
      return chatCurrencyFormat.formatter.format(amount);
    const formatter = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
    });
    if (!chatCurrencyFormat) {
      // The next render may have a different default locale.
      queueMicrotask(() => {
        chatCurrencyFormat = undefined;
      });
    }
    chatCurrencyFormat = { currency, formatter };
    return formatter.format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

export function formatCostBuckets(
  reported: readonly Cost[] | undefined,
  estimated: readonly Cost[] | undefined,
  showEstimates: boolean,
  presentation?: 'signature' | 'details',
): string | undefined {
  const formatBucket = (bucket: Cost, source: 'reported' | 'estimated') => {
    if (!presentation) return formatCost(bucket, source, showEstimates);
    const amount = formatChatCost(bucket);
    if (source === 'estimated') return `${amount} est.`;
    return presentation === 'details' ? `${amount} reported` : amount;
  };
  return (
    [
      ...(reported ?? []).map((bucket) => formatBucket(bucket, 'reported')),
      ...(showEstimates ? (estimated ?? []) : []).map((bucket) =>
        formatBucket(bucket, 'estimated'),
      ),
    ]
      .filter(Boolean)
      .join(' · ') || undefined
  );
}
