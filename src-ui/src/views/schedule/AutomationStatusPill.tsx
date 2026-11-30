import type { AutomationStatus } from './automationRow';
import './automations-list.css';

/**
 * The status beside the page's title: the same dot and word the list draws
 * for the row, in a pill. Paused stays neutral however it came about; the
 * notice and the list's flag carry the alarm.
 */
export function AutomationStatusPill({ status }: { status: AutomationStatus }) {
  return (
    <span
      className={`automation-pill automations-row__status automations-row__status--${status.toLowerCase()}`}
    >
      <span className="automations-row__status-dot" aria-hidden="true" />
      {status}
    </span>
  );
}
