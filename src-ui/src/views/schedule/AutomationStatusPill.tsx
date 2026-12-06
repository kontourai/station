import type { AutomationStatus } from './automationRow';
import './automations-list.css';

/**
 * The status beside the page's title: the same dot and word the list draws
 * for the row, in a pill. Paused stays neutral however it came about; the
 * notice and the list's flag carry the alarm.
 */
export function AutomationStatusPill({ status }: { status: AutomationStatus }) {
  const tone = status.toLowerCase();
  // Only the list's modifier is shared: it carries the dot's look. The
  // list's row class also carries the row's grid area and its phone padding,
  // which are not the pill's.
  return (
    <span
      className={`automation-pill automation-pill--${tone} automations-row__status--${tone}`}
    >
      <span className="automations-row__status-dot" aria-hidden="true" />
      {status}
    </span>
  );
}
