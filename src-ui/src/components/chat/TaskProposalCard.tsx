import {
  type TaskProposal,
  taskProposalBrief,
} from '@kontourai/station-contracts/task-graph';
import { proposalGitHubIssueRef } from '@kontourai/station-contracts/work-item-provider';
import {
  StationHttpError,
  taskQueries,
  useCreateTaskMutation,
  useQueryClient,
  useSessionRelationsQuery,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { useNavigation } from '../../contexts/NavigationContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { describeStationFailure } from '../../utils/stationFailure';
import { AttachedNotice } from '../AttachedNotice';
import { Button } from '../Button';
import { TrackerBrand } from '../icons/TrackerBrand';
import { LazyTaskMarkdown } from '../LazyTaskMarkdown';
import { ErrorState } from '../state';
import { TaskProposalDetails } from './TaskProposalDetails';
import './TaskShaping.css';

export function TaskProposalCard({
  proposal,
  sessionId,
  turnId,
  projectId,
  conversationId,
}: {
  proposal: TaskProposal;
  sessionId: string;
  turnId: string;
  projectId?: string;
  conversationId?: string;
}) {
  const create = useCreateTaskMutation();
  const importEnabled = useSurfaceVisibilityFlags().has('github-issue-import');
  const relations = useSessionRelationsQuery(sessionId);
  const proposed = proposalGitHubIssueRef(proposal.goal);
  const original = relations.data?.shapingIssueRef;
  const issueRef = importEnabled && projectId ? (original ?? proposed) : null;
  const mismatch = !!issueRef && issueRef !== proposed;
  const [choice, setChoice] = useState<{ key: string; link: boolean }>();
  const choiceKey = JSON.stringify([sessionId, turnId, issueRef, proposed]);
  const linkIssue =
    choice?.key === choiceKey ? choice.link : mismatch ? undefined : true;
  const needsSource =
    importEnabled &&
    !!projectId &&
    (!relations.data || !!relations.error || linkIssue === undefined);
  const queryClient = useQueryClient();
  const { navigate } = useNavigation();
  const { projects } = useProjects();
  const [selectedProject, setSelectedProject] = useState(projectId ?? '');
  const [acceptedId, setAcceptedId] = useState<string>();
  const priorId = relations.data?.links.find(
    (link) =>
      link.sourceType === 'task' &&
      link.targetType === 'session' &&
      link.targetId === sessionId &&
      link.source === 'user' &&
      link.relationType === 'spawned_session' &&
      link.metadata?.shapingTurnId === turnId &&
      link.metadata?.proposalBriefSaved === true,
  )?.sourceId;
  const taskId = acceptedId ?? priorId;
  const [failure, setFailure] = useState<string>();
  async function accept() {
    if (create.isPending) return;
    if (taskId) {
      navigate(`/tasks/${encodeURIComponent(taskId)}`);
      return;
    }
    if (!selectedProject || needsSource) return;
    setFailure(undefined);
    const brief = taskProposalBrief(proposal);
    if (brief.length > 12_000) {
      setFailure(
        'This proposal is too long to save. Ask the agent for a shorter proposal (under 12,000 characters including the checklist).',
      );
      return;
    }
    try {
      const task = await create.mutateAsync({
        projectId: selectedProject,
        title: proposal.title,
        description: proposal.goal,
        proposalBrief: brief,
        createdBy: 'user',
        shapingSource: { sessionId, turnId },
        ...(issueRef && linkIssue
          ? { githubIssueImport: true as const, workItemRef: issueRef }
          : {}),
      });
      setAcceptedId(task.id);
      for (const [key, chat] of Object.entries(
        activeChatsStore.getSnapshot(),
      )) {
        if (
          key === sessionId ||
          chat.currentSessionId === sessionId ||
          (conversationId && chat.conversationId === conversationId)
        )
          activeChatsStore.updateChat(key, { taskShaping: false });
      }
      await queryClient.invalidateQueries({
        queryKey: taskQueries.sessionRelations(sessionId).queryKey,
      });
      await queryClient.invalidateQueries({
        queryKey: taskQueries.list(selectedProject).queryKey,
        exact: true,
        refetchType: 'all',
      });
      navigate(`/tasks/${encodeURIComponent(task.id)}`);
    } catch (error) {
      if (
        error instanceof StationHttpError &&
        error.code === 'work_item_has_open_task'
      ) {
        setFailure(
          'This issue has an open Task. Open it from the Project’s Tasks.',
        );
        return;
      }
      if (
        issueRef &&
        linkIssue &&
        error instanceof StationHttpError &&
        [403, 404, 422].includes(error.status)
      ) {
        setFailure(describeStationFailure(error).body);
        return;
      }
      // A capacity refusal after the Task was created names it (#4007):
      // offer to open it rather than a retry that cannot succeed.
      const createdTaskId =
        error instanceof StationHttpError &&
        error.code === 'revision-history-full' &&
        typeof (error.details as { taskId?: unknown } | undefined)?.taskId ===
          'string'
          ? (error.details as { taskId: string }).taskId
          : undefined;
      if (createdTaskId) setAcceptedId(createdTaskId);
      setFailure(
        error instanceof StationHttpError && error.status === 409
          ? "This proposal no longer matches the agent's answer. Ask the agent for a fresh proposal."
          : error instanceof StationHttpError &&
              (error.code === 'task-document-full' ||
                error.code === 'revision-history-full')
            ? // The server's own words carry its capacity figure (#4007);
              // retrying cannot help, so no retry is promised.
              error.message
            : "The Task wasn't finished. Press Create Task again; nothing is made twice.",
      );
    }
  }
  return (
    <section className="task-proposal" aria-label="Task proposal">
      <span className="task-proposal__eyebrow">
        {taskId
          ? 'Task proposal · Accepted'
          : 'Task proposal · Review before creating'}
      </span>
      <TaskProposalDetails proposal={proposal} Text={LazyTaskMarkdown} />
      {!taskId && issueRef && (
        <div>
          {mismatch && (
            <p>
              {proposed
                ? 'The proposal names a different issue.'
                : 'The proposal omits the original issue.'}{' '}
              Choose how to save this Task.
            </p>
          )}
          <label>
            <input
              type={mismatch ? 'radio' : 'checkbox'}
              checked={linkIssue === true}
              disabled={create.isPending}
              onChange={(event) =>
                setChoice({ key: choiceKey, link: event.target.checked })
              }
            />
            <TrackerBrand name="GitHub" markOnly /> Link this Task to{' '}
            {issueRef.slice(7)}
          </label>
          {mismatch && (
            <label>
              <input
                type="radio"
                checked={linkIssue === false}
                disabled={create.isPending}
                onChange={() => setChoice({ key: choiceKey, link: false })}
              />{' '}
              Create without an issue link
            </label>
          )}
        </div>
      )}
      {!taskId && importEnabled && projectId && !!relations.error && (
        <ErrorState
          variant="compact"
          title="Couldn’t check the original issue"
          onRetry={() => void relations.refetch()}
          retrying={relations.isFetching}
        />
      )}
      {!projectId && (
        <label>
          Project
          <select
            aria-label="Task project"
            value={selectedProject}
            onChange={(event) => setSelectedProject(event.target.value)}
          >
            <option value="">Choose a project</option>
            {projects.map((project) => (
              <option key={project.slug} value={project.slug}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="task-proposal__foot">
        <p className="task-proposal__note">
          Your chat stays as it is. Creating keeps this brief and links the
          conversation.
        </p>
        {failure && (
          <AttachedNotice
            place="over"
            title={failure}
            attempt={create.submittedAt}
          />
        )}
      </div>
      <Button
        variant="primary"
        disabled={(!selectedProject || needsSource) && !taskId}
        pending={create.isPending}
        pendingLabel="Creating Task…"
        onClick={() => void accept()}
      >
        {taskId ? 'Open Task' : 'Create Task'}
      </Button>
    </section>
  );
}
