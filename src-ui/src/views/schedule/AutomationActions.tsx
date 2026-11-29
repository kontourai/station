import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { ActionOverflowMenu } from '../../components/ActionOverflowMenu';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageFrameActions } from '../../components/page-frame';
import { jobLabel } from '../../components/scheduler/jobName';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { schedulerJobDialogStore } from '../../contexts/scheduler-job-dialog-store';
import { duplicateAutomationPrefill } from './automationRow';
import { DeleteAutomationDialog } from './DeleteAutomationDialog';
import type { useAutomationActions } from './useAutomationActions';

type Actions = ReturnType<typeof useAutomationActions>;

/** Run now, Pause or Resume, Edit and ⋯, in the page header's action cell. */
export function AutomationActionBar({
  job,
  finished,
  running,
  actions,
}: {
  job: SchedulerJob;
  /** A one-time automation that has had its run has nothing to pause. */
  finished: boolean;
  running: boolean;
  actions: Actions;
}) {
  const authority = useHostRequestAuthorityScope();
  const label = jobLabel(job);
  return (
    <PageFrameActions>
      <Button
        size="sm"
        disabled={running || actions.runPending}
        onClick={actions.startRun}
      >
        Run now
      </Button>
      {!finished && (
        <Button
          size="sm"
          disabled={actions.togglePending}
          onClick={actions.toggle}
        >
          {job.enabled ? 'Pause' : 'Resume'}
        </Button>
      )}
      <Button
        size="sm"
        disabled={!authority}
        onClick={() => {
          if (authority) schedulerJobDialogStore.open({ authority, job });
        }}
      >
        Edit
      </Button>
      <ActionOverflowMenu
        label={`More actions for ${label}`}
        actions={[
          {
            key: 'duplicate',
            label: 'Duplicate',
            haspopup: 'dialog' as const,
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
          message={`Pausing '${label}' stops the run in progress.`}
          variant="warning"
          confirmLabel="Pause"
          onConfirm={() => {
            actions.dismissPause();
            actions.changeEnabled(false);
          }}
          onCancel={actions.dismissPause}
        />
      )}
      {actions.deleting && (
        <DeleteAutomationDialog
          label={label}
          canPause={job.enabled && !finished}
          pending={actions.deletePending}
          error={actions.deleteError}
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
