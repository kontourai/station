import { StatusChip } from '../../components/StatusChip';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import type { AutomationStatus } from './automationRow';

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
      {status === 'Running' ? WORK_STATUS_WORDS.working : status}
    </StatusChip>
  );
}
