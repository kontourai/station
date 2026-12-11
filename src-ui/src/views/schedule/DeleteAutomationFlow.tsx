import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { jobLabel } from '../../components/scheduler/jobName';
import type { useDeleteJob } from '../../hooks/useScheduler';
import { DeleteAutomationDialog } from './DeleteAutomationDialog';
import { useDeleteAutomation } from './useDeleteAutomation';

/**
 * The delete confirmation for one automation of the list, with the truthful
 * outcome of the delete in the dialog (the page has its own through
 * `useAutomationActions`). The caller's mutation is passed in so the list's
 * row keeps showing the delete in flight.
 */
export function DeleteAutomationFlow({
  job,
  deleteJob,
  canPause,
  onPause,
  onDeleted,
  onCancel,
}: {
  job: SchedulerJob;
  deleteJob: ReturnType<typeof useDeleteJob>;
  canPause: boolean;
  onPause: () => void;
  onDeleted: () => void;
  onCancel: () => void;
}) {
  const remove = useDeleteAutomation(job, deleteJob, onDeleted);
  return (
    <DeleteAutomationDialog
      label={jobLabel(job)}
      canPause={canPause}
      pending={remove.pending}
      outcome={remove.outcome}
      onCheck={remove.check}
      onPause={onPause}
      onDelete={remove.remove}
      onCancel={onCancel}
    />
  );
}
