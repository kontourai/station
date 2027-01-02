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
  const remove = useConfirmedWrite<SchedulerJob, void>({
    write: ({ name, unattendedPrincipal }) =>
      new Promise<void>((resolve, reject) =>
        deleteJob.mutate(
          unattendedPrincipal
            ? { target: name, jobId: unattendedPrincipal.jobId }
            : name,
          {
            onSuccess: () => resolve(),
            onError: (error: Error) => reject(error),
          },
        ),
      ),
    readBack: async ({ name, unattendedPrincipal }) => {
      const answer = await jobs.refetch();
      if (answer.isError || !answer.data) return 'unknown';
      return answer.data.some(
        (current) =>
          current.name === name &&
          (!unattendedPrincipal ||
            current.unattendedPrincipal?.jobId === unattendedPrincipal.jobId),
      )
        ? 'absent'
        : 'applied';
    },
    onSaved: (_, deleted) => {
      showToast(`Deleted '${jobLabel(deleted)}'.`, { tone: 'success' });
      onDeleted();
    },
  });
  return {
    outcome: remove.state,
    pending: deleteJob.isPending,
    remove: () => void remove.run(job),
    check: () => void remove.check(),
    reset: remove.reset,
  };
}
