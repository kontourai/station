import { type SemanticTone } from '@kontourai/ui/react';
import type { ReactNode } from 'react';
import { useCoarseNow } from '../hooks/useCoarseNow';
import {
  releaseVersionLabel,
  releaseVersionShortLabel,
} from '../lib/releaseVersionLabel';
import { absoluteTime, relativeTimeAgo } from '../utils/relativeTime';
import './StatusSummary.css';
import { StatusChip } from './StatusChip';

/** Shared hierarchy for a named resource: identity, status, then check metadata. */
export function StatusSummary({
  title,
  headingId,
  badge,
  current,
  target,
  checkedAt,
  compact = false,
  action,
}: {
  title: ReactNode;
  headingId?: string;
  badge?: { label: string; tone: SemanticTone } | null;
  current?: string | null;
  target?: string | null;
  checkedAt?: number | null;
  /**
   * One status row (Updates): versions as short prose, the check as a
   * relative time, and `action` beside the badge.
   */
  compact?: boolean;
  action?: ReactNode;
}) {
  if (compact)
    return (
      <CompactStatusSummary
        title={title}
        headingId={headingId}
        badge={badge}
        current={current}
        target={target}
        checkedAt={checkedAt}
        action={action}
      />
    );
  const Title = headingId ? 'h3' : 'p';
  const checked = checkedAt && checkedAt > 0 ? new Date(checkedAt) : null;
  const now = new Date();
  const clock = checked?.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
  const day =
    checked && checked.toDateString() !== now.toDateString()
      ? checked.toLocaleDateString([], {
          month: 'short',
          day: 'numeric',
          ...(checked.getFullYear() !== now.getFullYear()
            ? { year: 'numeric' }
            : {}),
        })
      : null;
  const transition = !!current && !!target && target !== current;
  return (
    <header className="status-summary">
      <div className="status-summary__heading">
        <Title id={headingId} className="status-summary__title">
          {title}
        </Title>
        {badge && (
          <span className="status-summary__badge" role="status">
            <StatusChip tone={badge.tone}>{badge.label}</StatusChip>
          </span>
        )}
      </div>
      {(current || checked) && (
        <div className="status-summary__facts">
          {current && (
            <p className="status-summary__version">
              <code title={current}>{releaseVersionLabel(current)}</code>
              {transition && target && (
                <>
                  <span aria-hidden="true"> → </span>
                  <span className="sr-only"> to </span>
                  <code title={target}>{releaseVersionLabel(target)}</code>
                </>
              )}
            </p>
          )}
          {checked && (
            <small className="status-summary__checked">
              <span>Last checked</span>
              <time
                dateTime={checked.toISOString()}
                title={checked.toLocaleString()}
              >
                {day ? `${day}, ${clock}` : clock}
              </time>
            </small>
          )}
        </div>
      )}
    </header>
  );
}

function CompactStatusSummary({
  title,
  headingId,
  badge,
  current,
  target,
  checkedAt,
  action,
}: {
  title: ReactNode;
  headingId?: string;
  badge?: { label: string; tone: SemanticTone } | null;
  current?: string | null;
  target?: string | null;
  checkedAt?: number | null;
  action?: ReactNode;
}) {
  const checked = checkedAt && checkedAt > 0 ? checkedAt : null;
  // Only "Checked 5 min ago" reads the clock: without a check, no timer.
  const now = useCoarseNow(undefined, { enabled: checked !== null });
  const Title = headingId ? 'h3' : 'p';
  const transition = !!current && !!target && target !== current;
  // Two Nightlies of one day share a date; only then does the row need more.
  const short =
    transition &&
    releaseVersionShortLabel(current) === releaseVersionShortLabel(target)
      ? releaseVersionLabel
      : releaseVersionShortLabel;
  return (
    <header className="status-summary status-summary--compact">
      <div className="status-summary__identity">
        <Title id={headingId} className="status-summary__title">
          {title}
        </Title>
        {(current || checked) && (
          <p className="status-summary__meta">
            {current && (
              <span
                title={
                  transition && target ? `${current} → ${target}` : current
                }
              >
                {short(current)}
                {transition && target && (
                  <>
                    <span aria-hidden="true"> → </span>
                    <span className="sr-only"> to </span>
                    {short(target)}
                  </>
                )}
              </span>
            )}
            {current && checked && <span aria-hidden="true"> · </span>}
            {checked && (
              <time
                dateTime={new Date(checked).toISOString()}
                title={absoluteTime(checked)}
              >
                Checked {relativeTimeAgo(checked, now)}
              </time>
            )}
          </p>
        )}
      </div>
      {badge && (
        <span className="status-summary__badge" role="status">
          <StatusChip tone={badge.tone}>{badge.label}</StatusChip>
        </span>
      )}
      {action && <div className="status-summary__action">{action}</div>}
    </header>
  );
}
