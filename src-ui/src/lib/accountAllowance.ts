import type { EngineAccountUsageWindow } from '@kontourai/station-contracts/engine-accounts';

export function percentLeft(usedPercent: number) {
  return Math.max(0, Math.min(100, 100 - usedPercent));
}

// Keep the endpoints for a provider-reported empty or full allowance.
export function allowancePercent(left: number) {
  if (left > 0 && left < 0.01) return '<0.01%';
  if (left > 99.99 && left < 100) return '>99.99%';
  const maximumFractionDigits = left < 1 || left > 99 ? 2 : 0;
  return `${left.toLocaleString(undefined, { maximumFractionDigits })}%`;
}

// A model or feature can have the same duration as the account's own week.
export function weeklyAllowanceLeft(
  windows: readonly Pick<
    EngineAccountUsageWindow,
    'id' | 'scope' | 'durationSeconds' | 'usedPercent'
  >[],
) {
  const weekly = windows.find(
    (window) =>
      window.scope === 'account' &&
      (window.durationSeconds === undefined
        ? window.id === 'seven-day' || window.id === 'weekly'
        : window.durationSeconds === 604_800),
  );
  return weekly && percentLeft(weekly.usedPercent);
}
