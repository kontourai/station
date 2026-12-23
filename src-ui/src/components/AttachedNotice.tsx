import type { ReactNode } from 'react';
import { ErrorState } from './state';
import './AttachedNotice.css';

/**
 * What went wrong with one panel or control, shown on it, with the next step
 * beside it. It hangs over the page, so nothing else moves. The parent must be
 * a containing block (`position: relative`).
 */
export function AttachedNotice({
  title,
  action,
  place = 'below',
  attempt,
}: {
  title: string;
  action?: ReactNode;
  /** `below` hangs from the panel; `over` covers the line above a control. */
  place?: 'below' | 'over';
  /** Changes with each try, so the same failure is seen and heard again. */
  attempt?: number;
}) {
  return (
    <div key={attempt} className={`attached-notice attached-notice--${place}`}>
      <ErrorState variant="compact" title={title} action={action} />
    </div>
  );
}
