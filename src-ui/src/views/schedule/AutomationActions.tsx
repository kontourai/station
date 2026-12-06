import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { ActionRow } from '../../components/ActionRow';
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

/**
 * Run now and Pause or Resume, with Edit, Duplicate and Delete behind ⋯, in
 * the page header's action cell. A header shows at most two labelled actions.
 */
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
  const runNow = (
    <Button
      size="sm"
      disabled={running || actions.runPending}
      onClick={actions.startRun}
    >
      Run now
    </Button>
  );
  const toggle = (
    <Button size="sm" disabled={actions.togglePending} onClick={actions.toggle}>
      {job.enabled ? 'Pause' : 'Resume'}
    </Button>
  );
  return (
    <PageFrameActions>
      <ActionRow
        overflowLabel={`More actions for ${label}`}
        secondary={finished ? undefined : runNow}
        primary={finished ? runNow : toggle}
        overflow={[
          {
            key: 'edit',
            label: 'Edit',
            haspopup: 'dialog' as const,
            disabled: !authority,
            onSelect: () => {
              if (authority) schedulerJobDialogStore.open({ authority, job });
            },
          },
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
