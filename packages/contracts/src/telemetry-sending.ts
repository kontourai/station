import type { TelemetryTierResolution } from './product-telemetry.js';

// On its own, so that Home can ask this at the start without loading the list
// of everything a report can hold.

/**
 * Whether a resolution forbids every send, a tier-lowered reason included:
 * Do Not Track, or a managed policy that turns telemetry off.
 */
export function telemetrySendingForbidden(
  resolution: Pick<TelemetryTierResolution, 'reason'> | undefined,
): boolean {
  return resolution?.reason === 'DNT' || resolution?.reason === 'managed';
}
