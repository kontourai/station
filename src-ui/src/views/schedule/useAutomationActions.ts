import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { useCallback, useState } from 'react';
import { jobLabel } from '../../components/scheduler/jobName';
import { useNavigation } from '../../contexts/NavigationContext';
import { openChatsStore } from '../../contexts/open-chats-store';
import { useToast } from '../../contexts/ToastContext';
import {
  useDeleteJob,
  useFetchRunOutputRef,
  useRunJob,
  useToggleJob,
} from '../../hooks/useScheduler';
import { errorText } from '../../utils/errorText';
import { type AutomationRun, taskIdFromRunOutput } from './automationRuns';

/**
 * What a person can do to one automation from its page: run it, pause or
 * resume it, delete it. Each answers on the page, never as a silent refetch.
 */
export function useAutomationActions(job: SchedulerJob, running: boolean) {
  const { navigate } = useNavigation();
  const { showToast } = useToast();
  const runJob = useRunJob();
  const toggleJob = useToggleJob();
  const deleteJob = useDeleteJob();
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmPause, setConfirmPause] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const label = jobLabel(job);

  const startRun = () =>
    runJob.mutate(job.name, {
      onSuccess: () => showToast(`Started a run of '${label}'.`),
      onError: (error: Error) =>
        setNotice(`Failed to run '${label}': ${errorText(error)}`),
    });
  const changeEnabled = (enabled: boolean) =>
    toggleJob.mutate(
      { target: job.name, enabled },
      {
        onError: (error: Error) =>
          setNotice(
            `Couldn't ${enabled ? 'resume' : 'pause'} '${label}': ${errorText(error)}`,
          ),
      },
    );
  const confirmDelete = () => {
    setDeleteError(null);
    deleteJob.mutate(job.name, {
      onSuccess: () => {
        setDeleting(false);
        showToast(`Deleted '${label}'.`);
        navigate('/automations');
      },
      onError: (error: Error) =>
        setDeleteError(`Couldn't delete '${label}': ${errorText(error)}`),
    });
  };

  return {
    notice,
    setNotice,
    startRun,
    runPending: runJob.isPending,
    /** Pause asks first while a run is in progress; Resume never does. */
    toggle: () =>
      job.enabled && running
        ? setConfirmPause(true)
        : changeEnabled(!job.enabled),
    togglePending: toggleJob.isPending,
    changeEnabled,
    confirmPause,
    dismissPause: () => setConfirmPause(false),
    deleting,
    deletePending: deleteJob.isPending,
    deleteError,
    openDelete: () => {
      setDeleteError(null);
      setDeleting(true);
    },
    closeDelete: () => setDeleting(false),
    confirmDelete,
  };
}

/** Opening a run's chat or Task from the page; a failure is said there. */
export function useRunDestinations(onNotice: (notice: string | null) => void) {
  const { navigate } = useNavigation();
  const fetchOutput = useFetchRunOutputRef();
  const openChat = useCallback(
    async (conversationId: string) => {
      onNotice(null);
      const opened = await openChatsStore.openConversation(
        conversationId,
        undefined,
        { revealDock: true },
      );
      if (!opened) onNotice('Chat could not be opened.');
    },
    [onNotice],
  );
  const openTask = async (row: AutomationRun) => {
    onNotice(null);
    try {
      if (!row.run.outputRef) throw new Error('No output');
      const output = await fetchOutput.mutateAsync(row.run.outputRef);
      const taskId = taskIdFromRunOutput(output.content);
      if (!taskId) throw new Error('No Task');
      navigate(`/tasks/${encodeURIComponent(taskId)}`);
    } catch {
      onNotice('That run did not record a Task to open.');
    }
  };
  return { openChat, openTask };
}
