import type { ReactNode } from 'react';
import { ErrorState } from '../components/state';
import './TaskPlanNotice.css';

/**
 * What went wrong with a Task's plan, on the panel that shows it, with the next
 * step beside it. It hangs over the page, so nothing else moves. For these
 * panels only: other places use the shared notice.
 */
export function TaskPlanNotice({
  title,
  action,
  attempt,
}: {
  title: string;
  action?: ReactNode;
  /** Changes with each try, so the same failure is seen and heard again. */
  attempt?: number;
}) {
  return (
    <div key={attempt} className="task-plan-notice">
      <ErrorState variant="compact" title={title} action={action} />
    </div>
  );
}
