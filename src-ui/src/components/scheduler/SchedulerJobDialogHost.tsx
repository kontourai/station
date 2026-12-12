import { useAgentsQuery } from '@kontourai/station-sdk';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useProjects } from '../../contexts/ProjectsContext';
import {
  type SchedulerJobDialogRequest,
  schedulerJobDialogStore,
} from '../../contexts/scheduler-job-dialog-store';
import { useReconcilingCatalogRefresh } from '../../hooks/useNewChatSelectionModel';
import { useSchedulerProviders } from '../../hooks/useScheduler';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { StationUiError } from '../../utils/StationUiError';
import { LazyBoundary } from '../LazyBoundary';
import { useNewChatSetupReturn } from '../modals/useNewChatSetupReturn';

const loadJobForm = () =>
  import('./JobFormModal').then(({ JobFormModal }) => ({
    default: JobFormModal,
  }));

const SETUP_PATHS = ['/agents', '/customize'];
function SchedulerJobDialog({
  request,
}: {
  request: SchedulerJobDialogRequest;
}) {
  const { data: providers = [] } = useSchedulerProviders();
  const agents = useAgentsQuery();
  // Unchanged retained rows may share identity across successful reads.
  useReconcilingCatalogRefresh(
    agents.catalogState,
    agents.dataUpdatedAt,
    agents.refetch,
  );
  const [ready, setReady] = useState(false);
  const [setupError, setSetupError] = useState<unknown>();
  const checkingSetup =
    agents.isFetching || agents.catalogState === 'reconciling';
  useEffect(() => {
    if (!checkingSetup && agents.isSuccess) setSetupError(undefined);
  }, [checkingSetup, agents.isSuccess]);
  const close = () => schedulerJobDialogStore.close(request);
  const setup = useNewChatSetupReturn({
    authority: request.authority,
    onCancel: close,
    onResume: setSetupError,
    revalidate: async () => {
      const result = await agents.refetch({ throwOnError: true });
      if (result.data?.catalogState === 'reconciling')
        throw new StationUiError(
          'Could not verify the agent setup while Station updates its catalog.',
        );
    },
    workflowLabel: request.job ? 'Edit Job' : 'Add Job',
    readyToResume: ready && !checkingSetup && !agents.isError,
    allowedPaths: SETUP_PATHS,
  });
  const { projects } = useProjects();
  const preview = useSurfaceVisibilityFlags();
  const projectId =
    request.job?.projectId ?? request.prefill?.proposal?.record.job.projectId;
  const project = projectId
    ? {
        id: projectId,
        name:
          projects.find(({ id }) => id === projectId)?.name ?? 'its project',
      }
    : undefined;
  const projectProposalOff = Boolean(
    request.prefill?.proposal && projectId && !preview.has('project-schedules'),
  );
  return (
    <LazyBoundary
      load={loadJobForm}
      surface={{ id: 'automation-form', label: 'automation form' }}
      pending={null}
      shareAcrossMounts
      componentProps={{
        job: request.job,
        editIdentity: request.jobId
          ? { jobId: request.jobId, scope: request.authority }
          : undefined,
        prefill: request.prefill,
        project,
        providers,
        onClose: setup.close,
        hidden: setup.suspended,
        setupError: projectProposalOff
          ? new StationUiError(
              'Turn on Project schedules to create this automation.',
            )
          : setupError,
        checkingSetup,
        interactionDisabled: setup.pending || projectProposalOff,
        onReadinessChange: setReady,
        onSetupAgent: (target) => {
          setSetupError(undefined);
          setup.begin(target);
        },
      }}
    />
  );
}
export function SchedulerJobDialogHost() {
  const request = useSyncExternalStore(
    schedulerJobDialogStore.subscribe,
    schedulerJobDialogStore.getSnapshot,
  );
  const authority = useHostRequestAuthorityScope();
  const current =
    request?.authority.isCurrent() &&
    authority?.authorityKey === request.authority.authorityKey &&
    authority.apiBase === request.authority.apiBase;
  useEffect(() => {
    if (request && !current) schedulerJobDialogStore.close(request);
  }, [current, request]);
  return request && current ? (
    <SchedulerJobDialog key={request.epoch} request={request} />
  ) : null;
}
