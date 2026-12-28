import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageFrameActions } from '../../components/page-frame';
import { jobLabel } from '../../components/scheduler/jobName';
import {
  OutcomeChip,
  RUN_WORDS,
  WriteOutcome,
} from '../../components/WriteOutcome';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { schedulerJobDialogStore } from '../../contexts/scheduler-job-dialog-store';
import {
  duplicateAutomationPrefill,
  ownChatMessage,
  pauseMessage,
} from './automationRow';
import { ANSWER_IN_CHAT } from './automationRuns';
import { DeleteAutomationDialog } from './DeleteAutomationDialog';
import type { useAutomationActions } from './useAutomationActions';
import type { useRunNow } from './useRunNow';

type Actions = ReturnType<typeof useAutomationActions>;

/**
 * Run now and Pause or Resume, with Edit, Duplicate and Delete behind ⋯, in
 * the page header's action cell. A header shows at most two labelled actions.
 */
export function AutomationActionBar({
  job,
  finished,
  running,
  actions,
  maySetUp,
  onSeeRun,
  onAnswer,
}: {
  job: SchedulerJob;
  /** A one-time automation that has had its run has nothing to pause. */
  finished: boolean;
  running: boolean;
  actions: Actions;
  /** Whether one this person makes would run. */
  maySetUp: boolean;
  /** Opens the run Run now answered with. */
  onSeeRun: (runId: string) => void;
  /** Opens the chat whose question holds up the run, while one does. */
  onAnswer?: () => void;
}) {
  const authority = useHostRequestAuthorityScope();
  const label = jobLabel(job);
  const runNow = onAnswer ? (
    <Button size="sm" variant="primary" onClick={onAnswer}>
      {ANSWER_IN_CHAT}
    </Button>
  ) : (
    <Button
      size="sm"
      disabled={
        !!job.projectHold || !!job.wontRun || running || actions.runPending
      }
      aria-busy={actions.runPending || undefined}
      onClick={actions.runNow.start}
    >
      Run now
    </Button>
  );
  const toggle = (
    <Button
      size="sm"
      disabled={
        actions.togglePending ||
        (!job.enabled && (!!job.wontRun || job.projectHold === 'unavailable'))
      }
      onClick={actions.toggle}
    >
      {job.enabled ? 'Pause' : 'Resume'}
    </Button>
  );
  return (
    <PageFrameActions>
      <ActionRow
        overflowLabel={`More actions for ${label}`}
        status={
          // A run that waits has started: its question is what counts now.
          !onAnswer &&
          (actions.runNow.ranFailed || actions.runNow.state.kind !== 'idle') ? (
            <RunNowOutcome runNow={actions.runNow} onSeeRun={onSeeRun} />
          ) : undefined
        }
        secondary={finished ? undefined : runNow}
        primary={finished ? runNow : toggle}
        overflow={[
          {
            key: 'edit',
            label: 'Edit',
            haspopup: 'dialog' as const,
            disabled:
              !authority || !!job.wontRun || job.projectHold === 'unavailable',
            onSelect: () => {
              if (authority) schedulerJobDialogStore.open({ authority, job });
            },
          },
          {
            key: 'duplicate',
            label: 'Duplicate',
            haspopup: 'dialog' as const,
            disabled: !maySetUp,
            onSelect: () => {
              if (authority)
                schedulerJobDialogStore.open({
                  authority,
                  prefill: duplicateAutomationPrefill(job),
                });
            },
          },
          {
            key: 'delete',
            label: 'Delete',
            tone: 'danger' as const,
            haspopup: 'dialog' as const,
            onSelect: actions.openDelete,
          },
        ]}
      />
    </PageFrameActions>
  );
}

/**
 * How Run now ended, beside its button. A run that started and ended in
 * failure is not a request to try again (that would start a second paid run):
 * it reads "Ran · didn't work" with the run to open.
 */
export function RunNowOutcome({
  runNow,
  onSeeRun,
}: {
  runNow: ReturnType<typeof useRunNow>;
  onSeeRun: (runId: string) => void;
}) {
  const { ranFailed } = runNow;
  const runId = ranFailed?.runId;
  if (ranFailed)
    return (
      <OutcomeChip
        tone="negative"
        chip="Ran · didn't work"
        hover={
          ranFailed.said
            ? `It said: ${ranFailed.said}`
            : 'The run started and ended in failure.'
        }
        action={
          runId
            ? { label: 'See run', onClick: () => onSeeRun(runId) }
            : undefined
        }
      />
    );
  return (
    <WriteOutcome
      state={runNow.state}
      words={RUN_WORDS}
      onCheck={runNow.check}
      onRetry={runNow.retry}
    />
  );
}

/** The two confirmations the actions can open. */
export function AutomationDialogs({
  job,
  finished,
  actions,
}: {
  job: SchedulerJob;
  finished: boolean;
  actions: Actions;
}) {
  const label = jobLabel(job);
  return (
    <>
      {actions.confirmPause && (
        <ConfirmModal
          isOpen
          title="Pause automation"
          message={pauseMessage(label)}
          variant="warning"
          confirmLabel="Pause"
          onConfirm={() => {
            actions.dismissPause();
            actions.changeEnabled(false);
          }}
          onCancel={actions.dismissPause}
        />
      )}
      {actions.confirmOwnChat && (
        <ConfirmModal
          isOpen
          title="Let it run in its own chat?"
          message={ownChatMessage(job)}
          confirmLabel="Use its own chat"
          pending={actions.ownChatPending}
          error={actions.ownChatError}
          onConfirm={actions.useOwnChat}
          onCancel={actions.closeOwnChat}
        />
      )}
      {actions.deleting && (
        <DeleteAutomationDialog
          label={label}
          canPause={job.enabled && !finished}
          pending={actions.deletePending}
          outcome={actions.deleteOutcome}
          onCheck={actions.checkDelete}
          onPause={() => {
            actions.closeDelete();
            actions.changeEnabled(false);
          }}
          onDelete={actions.confirmDelete}
          onCancel={actions.closeDelete}
        />
      )}
    </>
  );
}
