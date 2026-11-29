import type { AutomationStatus } from './automationRow';

/**
 * The status beside the page's title: the same dot and word the list draws
 * for the row, in a pill. Paused stays neutral however it came about; the
 * notice and the list's flag carry the alarm.
 */
export function AutomationStatusPill({ status }: { status: AutomationStatus }) {
  return (
    <span
      className={`automation-pill automation-pill--${status.toLowerCase()}`}
    >
      <span className="automation-pill__dot" aria-hidden="true" />
      {status}
    </span>
  );
}
