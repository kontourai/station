import { useAgentsQuery } from '@kontourai/station-sdk';
import { useEffect, useState } from 'react';
import { useProjects } from '../../contexts/ProjectsContext';
import {
  type SchedulerJobDialogRequest,
  schedulerJobDialogStore,
} from '../../contexts/scheduler-job-dialog-store';
import {
  automationChatId,
  useAutomationChat,
} from '../../hooks/useAutomationChat';
import { useReconcilingCatalogRefresh } from '../../hooks/useNewChatSelectionModel';
import { useSchedulerProviders } from '../../hooks/useScheduler';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { StationUiError } from '../../utils/StationUiError';
import { useNewChatSetupReturn } from '../modals/useNewChatSetupReturn';
import { JobFormModal } from './JobFormModal';

const SETUP_PATHS = ['/agents', '/customize'];

function useAutomationProject(request: SchedulerJobDialogRequest) {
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
  return { project, projectProposalOff };
}

export default function SchedulerJobDialog({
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
    workflowLabel: 'automation',
    readyToResume: ready && !checkingSetup && !agents.isError,
    allowedPaths: SETUP_PATHS,
  });
  const { project, projectProposalOff } = useAutomationProject(request);
  const chat = useAutomationChat(
    request.job
      ? automationChatId(request.job)
      : request.prefill?.conversationId,
    request.authority.apiBase,
  );
  const jobId = request.jobId ?? request.job?.unattendedPrincipal?.jobId;
  return (
    <JobFormModal
      job={request.job}
      editIdentity={jobId ? { jobId, scope: request.authority } : undefined}
      prefill={request.prefill}
      project={project}
      chatAgentSlug={chat.slug}
      // From inside that chat it is simply this one.
      chatName={request.job ? chat.title : undefined}
      findingChatAgent={chat.pending}
      providers={providers}
      onClose={setup.close}
      hidden={setup.suspended}
      setupError={
        projectProposalOff
          ? new StationUiError(
              'Turn on Project schedules to create this automation.',
            )
          : setupError
      }
      checkingSetup={checkingSetup}
      interactionDisabled={setup.pending || projectProposalOff}
      onReadinessChange={setReady}
      onSetupAgent={(target) => {
        setSetupError(undefined);
        setup.begin(target);
      }}
    />
  );
}
