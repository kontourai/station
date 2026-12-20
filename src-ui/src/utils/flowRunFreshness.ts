import type { FlowRunBinding } from '../contexts/active-chats-state';
import { formatDateTime } from './relativeTime';

/** The transcript and header must agree even on older bindings (archive#189). */
export function describeFlowRunFreshness(binding: FlowRunBinding): {
  status: 'unknown' | 'ungated' | 'gated';
  detail: string;
} {
  const freshness = binding.freshness;
  if (!freshness) {
    return { status: 'unknown', detail: 'evaluation state not reported' };
  }

  // `gateOutcomeCount` is Flow's per-gate-id outcome record, which it REPLACES
  // on re-evaluation — so it counts distinct gates with an outcome, not how
  // many times anything ran. Phrased as "N gate outcomes" for that reason;
  // "evaluated N times" would be a number the data cannot support.
  const state = !(freshness.gateOutcomeCount > 0)
    ? 'never evaluated'
    : freshness.lastEvaluatedAt
      ? `last evaluated ${formatEvaluatedAt(freshness.lastEvaluatedAt)}`
      : `${freshness.gateOutcomeCount} gate outcomes, time unrecorded`;

  if (freshness.blockedReason !== 'ungated-step') {
    return { status: 'gated', detail: state };
  }
  return {
    status: 'ungated',
    detail: binding.currentStep
      ? `${state}, no gate on step ${binding.currentStep}`
      : `${state}, no gate on the current step`,
  };
}

function formatEvaluatedAt(iso: string): string {
  return formatDateTime(iso, iso);
}
