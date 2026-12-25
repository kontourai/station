import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { StationHttpError } from '@kontourai/station-sdk';
import { useCallback, useState } from 'react';
import { jobLabel } from '../../components/scheduler/jobName';
import { useNavigation } from '../../contexts/NavigationContext';
import { openChatsStore } from '../../contexts/open-chats-store';
import {
  useDeleteJob,
  useEditJob,
  useFetchRunOutputRef,
  useToggleJob,
} from '../../hooks/useScheduler';
import { errorText } from '../../utils/errorText';
import { scheduledAgentSlug } from './automationRow';
import { type AutomationRun, taskIdFromRunOutput } from './automationRuns';
import { useDeleteAutomation } from './useDeleteAutomation';
import { useRunNow } from './useRunNow';

/** Why Station left the automation where it runs. */
function ownChatRefusal(error: Error): string {
  if (
    error instanceof StationHttpError &&
    error.code === 'automation_target_owner_only'
  )
    return 'Only the person who owns this automation can let it run in a chat.';
  return `It still runs as before. ${errorText(error)}`;
}

/**
 * What a person can do to one automation from its page: run it, pause or
 * resume it, delete it. Each answers on the page, never as a silent refetch.
 */
export function useAutomationActions(job: SchedulerJob, running: boolean) {
  const { navigate } = useNavigation();
  const runNow = useRunNow(job);
  const toggleJob = useToggleJob();
  const deleteJob = useDeleteJob();
  const editJob = useEditJob();
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<{
    action: 'pause' | 'delete' | 'own-chat';
    job: SchedulerJob;
  } | null>(null);
  const [movedToOwnChat, setMovedToOwnChat] = useState(false);
  const jobId = job.unattendedPrincipal?.jobId;
  const action =
    confirmation?.job.name === job.name &&
    confirmation.job.unattendedPrincipal?.jobId === jobId
      ? confirmation.action
      : null;
  const dismiss = () => setConfirmation(null);
  const label = jobLabel(job);
  const remove = useDeleteAutomation(job, deleteJob, () => {
    dismiss();
    navigate('/automations');
  });

  const changeEnabled = (enabled: boolean) =>
    toggleJob.mutate(
      { target: job.name, enabled, jobId },
      {
        onError: (error: Error) =>
          setNotice(
            `Couldn't ${enabled ? 'resume' : 'pause'} '${label}': ${errorText(error)}`,
          ),
      },
    );

  return {
    notice,
    setNotice,
    runNow,
    runPending: runNow.pending,
    /** Pause asks first while a run is in progress; Resume never does. */
    toggle: () =>
      job.enabled && running
        ? setConfirmation({ action: 'pause', job })
        : changeEnabled(!job.enabled),
    togglePending: toggleJob.isPending,
    changeEnabled,
    confirmOwnChat: action === 'own-chat',
    openOwnChat: () => {
      editJob.reset();
      setConfirmation({ action: 'own-chat', job });
    },
    closeOwnChat: dismiss,
    ownChatPending: editJob.isPending,
    ownChatError: editJob.error ? ownChatRefusal(editJob.error) : null,
    /** Only where its runs land changes; nothing starts through it. */
    useOwnChat: () =>
      editJob.mutate(
        {
          target: job.name,
          jobId,
          changes: {
            target: { kind: 'dedicated', agent: scheduledAgentSlug(job) },
          },
        },
        {
          onSuccess: () => {
            dismiss();
            setMovedToOwnChat(true);
          },
        },
      ),
    /** Until the page is left: the answer to moving it. */
    movedToOwnChat,
    confirmPause: action === 'pause',
    dismissPause: dismiss,
    deleting: action === 'delete',
    deletePending: remove.pending,
    deleteOutcome: remove.outcome,
    checkDelete: remove.check,
    openDelete: () => {
      remove.reset();
      setConfirmation({ action: 'delete', job });
    },
    closeDelete: dismiss,
    confirmDelete: remove.remove,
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
    // Three different facts: the run recorded no output, the read failed, or
    // the read succeeded and named no Task. Only the last is "No Task recorded".
    if (!row.run.outputRef) {
      onNotice('No Task recorded');
      return;
    }
    let content: string;
    try {
      content = (await fetchOutput.mutateAsync(row.run.outputRef)).content;
    } catch {
      onNotice("Couldn't load that run's output");
      return;
    }
    const taskId = taskIdFromRunOutput(content);
    if (!taskId) {
      onNotice('No Task recorded');
      return;
    }
    navigate(`/tasks/${encodeURIComponent(taskId)}`);
  };
  return { openChat, openTask };
}
