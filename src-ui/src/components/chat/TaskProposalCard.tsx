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
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { useNavigation } from '../../contexts/NavigationContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { stationViewReadQueryOptions } from '../../lib/queryDefaults';
import {
  setTaskProposalDeclined,
  taskProposalDeclined,
  useTaskProposalAcceptance,
} from '../../lib/task-proposal-answer';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  CREATE_TASK_LABEL,
  describeTaskProposalFailure,
} from '../../utils/stationFailure.taskProposal';
import { Button } from '../Button';
import { TrackerBrand } from '../icons/TrackerBrand';
import { LazyTaskMarkdown } from '../LazyTaskMarkdown';
import { AttachedNotice, ErrorState } from '../state';
import {
  CreatedTaskProposal,
  TaskProposalDetails,
} from './TaskProposalDetails';

function useProposalLinks(sessionId: string, turnId: string) {
  const relations = useSessionRelationsQuery(sessionId);
  const queryClient = useQueryClient();
  const { remembered, remember } = useTaskProposalAcceptance(sessionId, turnId);
  // Keep the mutation result until a newer read supersedes the pre-create links.
  const [created, setCreated] = useState<{ id: string; updatedAt: number }>();
  const [conflictAt, setConflictAt] = useState<number>();
  const otherProject = conflictAt !== undefined;
  // Two devices may accept before the first has finished saving the brief.
  // Only a fresh read after a conflict may open that still-unmarked link.
  const refreshed =
    otherProject && !relations.error && relations.dataUpdatedAt !== conflictAt;
  const priorId = relations.data?.links.find(
    (link) =>
      link.sourceType === 'task' &&
      link.targetType === 'session' &&
      link.targetId === sessionId &&
      link.source === 'user' &&
      link.relationType === 'spawned_session' &&
      link.metadata?.shapingTurnId === turnId &&
      (link.metadata?.proposalBriefSaved === true || refreshed),
  )?.sourceId;
  const taskId =
    priorId ??
    (created?.updatedAt === relations.dataUpdatedAt ? created?.id : undefined);
  useEffect(() => {
    if (relations.data && !relations.error) remember(taskId);
  }, [relations.data, relations.error, remember, taskId]);

  // The query already retries before reporting failure. Give a slow reconnect
  // one more chance without locking the unanswered card again.
  const retried = useRef(false);
  const { error, refetch } = relations;
  useEffect(() => {
    if (
      !error ||
      otherProject ||
      retried.current ||
      !stationViewReadQueryOptions.retry(0, error)
    )
      return;
    const timer = setTimeout(() => {
      retried.current = true;
      void refetch();
    }, 5000);
    return () => clearTimeout(timer);
  }, [error, otherProject, refetch]);

  return {
    relations,
    otherProject,
    async checkOtherProject() {
      setConflictAt(relations.dataUpdatedAt);
      // Only the current reader's links can supply a destination.
      await queryClient.cancelQueries({
        queryKey: taskQueries.sessionRelations(sessionId).queryKey,
        exact: true,
      });
      await refetch();
    },
    waiting: !relations.data && !error && !relations.errorUpdatedAt,
    remembered: !relations.data && remembered,
    taskId,
    accepted(id: string) {
      remember(id);
      const queryKey = taskQueries.sessionRelations(sessionId).queryKey;
      // A retry begun before the click can still be returning the old empty list.
      const current = queryClient.getQueryState(queryKey);
      if (current?.fetchStatus === 'fetching')
        void queryClient.cancelQueries({ queryKey, exact: true });
      setCreated({
        id,
        updatedAt: current?.dataUpdatedAt ?? relations.dataUpdatedAt,
      });
    },
  };
}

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
  const {
    relations,
    waiting,
    taskId,
    remembered,
    accepted,
    otherProject,
    checkOtherProject,
  } = useProposalLinks(sessionId, turnId);
  const proposed = proposalGitHubIssueRef(proposal.goal);
  const original = relations.data?.shapingIssueRef;
  const issueRef = importEnabled && projectId ? (original ?? proposed) : null;
  const mismatch = !!issueRef && issueRef !== proposed;
  const [choice, setChoice] = useState<{ key: string; link: boolean }>();
  const choiceKey = JSON.stringify([sessionId, turnId, issueRef, proposed]);
  const linkIssue =
    choice?.key === choiceKey ? choice.link : mismatch ? undefined : true;
  const needsSource = waiting || linkIssue === undefined;
  const queryClient = useQueryClient();
  const { navigate } = useNavigation();
  const { projects } = useProjects();
  const [selectedProject, setSelectedProject] = useState(projectId ?? '');
  const [failure, setFailure] = useState<string>();
  const [tries, setTries] = useState(0);
  const [declined, setDeclined] = useState(() =>
    taskProposalDeclined(sessionId, turnId),
  );
  // Its own buttons go when the card is answered, so focus follows the answer.
  const next = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<'created' | 'declined' | 'proposal' | null>(null);
  const answer = taskId ? 'created' : declined ? 'declined' : 'proposal';
  useLayoutEffect(() => {
    const button = next.current;
    if (focusAfter.current !== answer || !button || button.disabled) return;
    focusAfter.current = null;
    button.focus({ preventScroll: true });
  });
  function decline(value: boolean) {
    focusAfter.current = value ? 'declined' : 'proposal';
    setTaskProposalDeclined(sessionId, turnId, value);
    setDeclined(value);
  }
  async function accept() {
    if (create.isPending || taskId) return;
    if (!selectedProject || needsSource) return;
    setFailure(undefined);
    setTries((count) => count + 1);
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
      focusAfter.current = 'created';
      accepted(task.id);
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
        error.code === 'task_proposal_other_project'
      ) {
        await checkOtherProject();
        return;
      }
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
      if (createdTaskId) accepted(createdTaskId);
      setFailure(describeTaskProposalFailure(error));
    }
  }
  if (otherProject && !taskId)
    return (
      <p className="task-proposal" role="status">
        This proposal was accepted in another Project. Ask for a new proposal to
        create a separate Task.
      </p>
    );
  if (taskId || remembered) {
    const failed = !taskId && !!relations.error;
    return (
      <AttachedNotice
        className="task-proposal__link-notice"
        notice={
          failed
            ? {
                tone: 'warning',
                text: 'Couldn’t check the Task link',
                action: {
                  label: 'Retry',
                  onClick: () => void relations.refetch(),
                  pending: relations.isFetching,
                },
              }
            : null
        }
      >
        <CreatedTaskProposal
          title={proposal.title}
          buttonRef={next}
          failed={failed}
          onOpen={
            taskId
              ? () => navigate(`/tasks/${encodeURIComponent(taskId)}`)
              : undefined
          }
        >
          {failure && <ErrorState variant="compact" title={failure} />}
        </CreatedTaskProposal>
      </AttachedNotice>
    );
  }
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
        <AttachedNotice
          className="task-proposal__note"
          notice={
            failure
              ? { tone: 'warning', text: failure, attempt: tries }
              : importEnabled && projectId && relations.error
                ? {
                    tone: 'warning',
                    text: 'Couldn’t check the original issue',
                    action: {
                      label: 'Retry',
                      onClick: () => void relations.refetch(),
                      pending: relations.isFetching,
                    },
                  }
                : null
          }
        >
          {projectId && projectId === selectedProject
            ? 'This chat goes on and is linked to the Task.'
            : 'This chat goes on.'}
        </AttachedNotice>
        <div className="task-proposal__actions">
          <Button
            ref={next}
            disabled={waiting || create.isPending}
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
            {CREATE_TASK_LABEL}
          </Button>
        </div>
      </div>
    </section>
  );
}
