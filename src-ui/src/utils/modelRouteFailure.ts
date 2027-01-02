import type { ModelRouteFailure } from '@kontourai/station-contracts/connection-recovery';

export function modelRouteFailureLabel(
  reason: ModelRouteFailure['reason'],
): string {
  return reason === 'limit'
    ? 'Provider limit reached'
    : 'Provider access rejected';
}
