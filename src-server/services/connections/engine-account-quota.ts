import type { ConnectionQuotaResult } from '@kontourai/station-contracts/connection-quota';
import type {
  EngineAccountEngine,
  EngineAccountUsage,
} from '@kontourai/station-contracts/engine-accounts';
import { managedEngineRefusalFor } from '../../security/managed-engine-limits.js';

export async function readEngineAccountQuota(
  engine: EngineAccountEngine,
  readQuota?: () => Promise<ConnectionQuotaResult> | undefined,
): Promise<EngineAccountUsage> {
  const refusal = managedEngineRefusalFor(engine);
  const unknown = {
    status: 'unknown' as const,
    fetchedAt: new Date().toISOString(),
    reason:
      refusal?.message ??
      'Station has no official reading for this account’s limits.',
  };
  if (refusal || !readQuota) return unknown;

  let result: ConnectionQuotaResult | undefined;
  try {
    result = await readQuota();
  } catch {
    return unknown;
  }
  if (result?.kind !== 'snapshot' || result.snapshot.provider !== engine)
    return unknown;

  const { observedAt, plan, windows } = result.snapshot;
  const observation = {
    fetchedAt: observedAt,
    ...(plan ? { planLabel: plan.value.type } : {}),
  };
  if (windows.length === 0) return { ...unknown, ...observation };

  return {
    ...observation,
    status: 'ok',
    exhausted: result.snapshot.limitReached?.value === 'rate_limit_reached',
    windows: windows.map((window) => ({
      id: window.id,
      label:
        window.label ?? (window.id === 'primary' ? 'Primary' : 'Secondary'),
      usedPercent: window.usedPercent,
      ...(window.scope ? { scope: window.scope } : {}),
      ...(window.windowDurationMins !== undefined
        ? { durationSeconds: window.windowDurationMins * 60 }
        : {}),
      ...(window.resetDeadlineAt ? { resetsAt: window.resetDeadlineAt } : {}),
    })),
  };
}
