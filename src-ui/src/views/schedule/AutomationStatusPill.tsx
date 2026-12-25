import { StatusChip } from '../../components/StatusChip';
import type { AutomationStatus } from './automationRow';
import { WAITING_FOR_YOU } from './automationRuns';

const tone = {
  Active: 'positive',
  Held: 'neutral',
  Paused: 'neutral',
  Running: 'active',
  Done: 'neutral',
  Missed: 'neutral',
} as const;

export function AutomationStatusPill({
  status,
  waiting = false,
}: {
  status: AutomationStatus;
  /** Its run is held up by a question in its chat. */
  waiting?: boolean;
}) {
  if (waiting)
    return (
      <StatusChip tone="caution" className="automation-page__state">
        {WAITING_FOR_YOU}
      </StatusChip>
    );
  return (
    <StatusChip
      tone={tone[status]}
      running={status === 'Running'}
      className={`automation-page__state automation-page__state--${status.toLowerCase()}`}
    >
      {status}
    </StatusChip>
  );
}
