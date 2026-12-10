import { StatusChip } from '../../components/StatusChip';
import { type AutomationStatus, automationStatusLabel } from './automationRow';

const tone = {
  Active: 'positive',
  Paused: 'neutral',
  Running: 'active',
  Done: 'neutral',
  Missed: 'neutral',
} as const;

export function AutomationStatusPill({ status }: { status: AutomationStatus }) {
  return (
    <StatusChip
      tone={tone[status]}
      running={status === 'Running'}
      className={`automation-page__state automation-page__state--${status.toLowerCase()}`}
    >
      {automationStatusLabel(status)}
    </StatusChip>
  );
}
