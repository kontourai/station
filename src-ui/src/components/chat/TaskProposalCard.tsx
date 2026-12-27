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
import { useEffect, useRef, useState } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { useNavigation } from '../../contexts/NavigationContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import {
  setTaskProposalDeclined,
  taskProposalDeclined,
} from '../../lib/task-proposal-answer';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { TrackerBrand } from '../icons/TrackerBrand';
import { LazyTaskMarkdown } from '../LazyTaskMarkdown';
import { ErrorState } from '../state';
import { LiveStatusGlyph } from '../status/LiveStatusGlyph';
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
  // The host lists this graduated entry only where it serves issue import.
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
  const [declined, setDeclined] = useState(() =>
    taskProposalDeclined(sessionId, turnId),
  );
  // Its own buttons go when the card is answered, so focus follows the answer.
  const next = useRef<HTMLButtonElement>(null);
  const answered = useRef(false);
  useEffect(() => {
    if (!answered.current) return;
    answered.current = false;
    next.current?.focus({ preventScroll: true });
  });
  function decline(value: boolean) {
    answered.current = true;
    setTaskProposalDeclined(sessionId, turnId, value);
    setDeclined(value);
  }
  async function accept() {
    if (create.isPending || taskId) return;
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
      answered.current = true;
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
            : 'Task creation or brief saving did not finish. Your proposal is kept. Retry Create Task to finish saving; an existing Task will be reused.',
      );
    }
  }
  if (taskId)
    return (
      <section
        className="task-proposal task-proposal--created"
        aria-label="Task proposal"
      >
        <p className="task-proposal__answer" role="status">
          <LiveStatusGlyph kind="done" />
          <span>
            Task created: <strong>{proposal.title}</strong>
          </span>
        </p>
        <Button
          ref={next}
          variant="secondary"
          size="sm"
          onClick={() => navigate(`/tasks/${encodeURIComponent(taskId)}`)}
        >
          Open Task
        </Button>
        {failure && <ErrorState variant="compact" title={failure} />}
      </section>
    );
  if (declined)
    return (
      <section
        className="task-proposal task-proposal--declined"
        aria-label="Task proposal"
      >
        <p className="task-proposal__answer">
          <span>Not a Task for now: {proposal.title}</span>
        </p>
        <Button
          ref={next}
          variant="ghost"
          size="sm"
          onClick={() => decline(false)}
        >
          Show again
        </Button>
      </section>
    );
  return (
    <section className="task-proposal" aria-label="Task proposal">
      <span className="task-proposal__eyebrow">Make this a Task?</span>
      <TaskProposalDetails proposal={proposal} Text={LazyTaskMarkdown} />
      {issueRef && (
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
      {importEnabled && projectId && !!relations.error && (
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
      {failure && <ErrorState variant="compact" title={failure} />}
      <div className="task-proposal__foot">
        <span className="task-proposal__note">
          {projectId && projectId === selectedProject
            ? 'This chat goes on and is linked to the Task.'
            : 'This chat goes on.'}
        </span>
        <div className="task-proposal__actions">
          <Button
            ref={next}
            disabled={create.isPending}
            onClick={() => decline(true)}
          >
            Not now
          </Button>
          <Button
            variant="primary"
            disabled={!selectedProject || needsSource}
            pending={create.isPending}
            pendingLabel="Creating Task…"
            onClick={() => void accept()}
          >
            Create Task
          </Button>
        </div>
      </div>
    </section>
  );
}
