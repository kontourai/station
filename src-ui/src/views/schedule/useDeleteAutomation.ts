import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { jobLabel } from '../../components/scheduler/jobName';
import { useToast } from '../../contexts/ToastContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import { type useDeleteJob, useSchedulerJobs } from '../../hooks/useScheduler';

/**
 * Deleting one automation, told truthfully. A delete that timed out may have
 * happened, so the automation list is read before the dialog says anything,
 * and a person's own Check reads it again. Only a list without the automation
 * means it is gone.
 */
export function useDeleteAutomation(
  job: SchedulerJob,
  deleteJob: ReturnType<typeof useDeleteJob>,
  onDeleted: () => void,
) {
  const { showToast } = useToast();
  const jobs = useSchedulerJobs();
  const remove = useConfirmedWrite<void, void>({
    write: () =>
      new Promise<void>((resolve, reject) =>
        deleteJob.mutate(job.name, {
          onSuccess: () => resolve(),
          onError: (error: Error) => reject(error),
        }),
      ),
    readBack: async () => {
      const answer = await jobs.refetch();
      if (answer.isError || !answer.data) return 'unknown';
      return answer.data.some((current) => current.name === job.name)
        ? 'not-applied'
        : 'applied';
    },
    onSaved: () => {
      showToast(`Deleted '${jobLabel(job)}'.`);
      onDeleted();
    },
  });
  return {
    outcome: remove.state,
    pending: deleteJob.isPending,
    remove: () => void remove.run(),
    check: () => void remove.check(),
    reset: remove.reset,
  };
}
