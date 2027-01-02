import { StatusChip } from '../../components/StatusChip';
import { StatusChipFrame } from '../../components/StatusChipFrame';
import { LiveStatusGlyph } from '../../components/status/LiveStatusGlyph';
import {
  type AutomationStatus,
  NEEDS_A_DECISION,
  statusClass,
} from './automationRow';
import { WAITING_FOR_YOU } from './automationRuns';

const tone = {
  Active: 'positive',
  Held: 'neutral',
  "Won't run": 'neutral',
  Paused: 'neutral',
  Running: 'active',
  Done: 'neutral',
  Missed: 'neutral',
  Interrupted: 'neutral',
} as const;

export function AutomationStatusPill({
  status,
  waiting = false,
}: {
  status: AutomationStatus;
  /** Its run is held up by a question in its chat. */
  waiting?: boolean;
}) {
  // Both wait for the person, so both take the accent and the "!" that say
  // so everywhere; amber is only for something that may be stuck.
  if (waiting || status === NEEDS_A_DECISION)
    return (
      <StatusChipFrame
        tone="neutral"
        className="automation-page__state automation-page__state--needs-you"
        glyph={<LiveStatusGlyph kind="needs-you" />}
      >
        {waiting ? WAITING_FOR_YOU : status}
      </StatusChipFrame>
    );
  return (
    <StatusChip
      tone={tone[status]}
      running={status === 'Running'}
      className={`automation-page__state automation-page__state--${statusClass(status)}`}
    >
      {status}
    </StatusChip>
  );
}
