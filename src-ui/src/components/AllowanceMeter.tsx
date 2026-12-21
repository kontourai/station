import type { CSSProperties } from 'react';
import { allowancePercent } from '../lib/accountAllowance';
import './AllowanceMeter.css';

/**
 * How much of one allowance is left, as a bar. It states one allowance and
 * never a total: callers draw one per account, so two accounts are two bars.
 */
export function AllowanceMeter({
  left,
  label,
  leftText,
}: {
  /** Percent left, 0 to 100. */
  left: number;
  /** Names what the bar measures, for a screen reader: "Weekly limit". */
  label: string;
  /** The words beside the bar, when they are not "<left>% left" rounded. */
  leftText?: string;
}) {
  return (
    <meter
      className={`allowance-meter${left <= 20 ? ' allowance-meter--low' : ''}`}
      min={0}
      max={100}
      value={left}
      style={{ '--allowance-left': `${left}%` } as CSSProperties}
      aria-label={`${label}: ${leftText ?? `${allowancePercent(left)} left`}`}
    />
  );
}
