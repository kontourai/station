import { normalizeGitOrigin } from '@kontourai/station-contracts/git-remote-identity';
import type { LayoutMetadataReadView } from '@kontourai/station-contracts/layout';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { TASK_OVERVIEW_AUTO_RESOLVE_DEFAULT_DAYS } from '@kontourai/station-contracts/task-overview';
import {
  type OrchestrationSessionSummary,
  useOrchestrationSessionsQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { Count } from '../../components/Count';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonList } from '../../components/state';
import { useAgents } from '../../contexts/AgentsContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useShowSurface } from '../../contexts/useShowSurface';
import type { useGitStatus } from '../../hooks/useGitStatus';
import { projectViewPreferences } from '../../lib/project-views';
import { openSessionFromSummary } from '../../utils/openSession';
import { sessionRecency, sessionTitle } from '../../utils/sessionDisplay';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { sessionWorkStatuses } from '../sessions/sessions-lane-model';
import { ProjectDefaultsCard } from './ProjectDefaultsCard';
import { ProjectFolderCard } from './ProjectFolderCard';
import { ProjectOverviewComposer } from './ProjectOverviewComposer';
import { ProjectViewsCard } from './ProjectViewsCard';
import { projectOverviewGroups } from './project-overview-model';
import { TASK_TONE } from './taskStatusPresentation';
import { useTaskBoardModel } from './useTaskBoardModel';
import './ProjectOverviewSection.css';

export function ProjectOverviewSection({
  project,
  gitStatus,
  layouts,
}: {
  project: ProjectConfig;
  gitStatus?: ReturnType<typeof useGitStatus>['data'];
  layouts: readonly LayoutMetadataReadView[];
}) {
  const { slug } = project;
  const { navigate } = useNavigationActions();
  const show = useShowSurface();
  const agents = useAgents();
  const tasksRead = useTasksQuery(slug);
  const sessionsRead = useOrchestrationSessionsQuery();
  const tasks = tasksRead.data ?? [];
  const sessions = (sessionsRead.data ?? [])
    .filter((session) => session.projectSlug === slug)
    .sort((a, b) => sessionRecency(b) - sessionRecency(a));
  const board = useTaskBoardModel({
    projectSlug: slug,
    tasks,
    tasksSettled: tasksRead.isSuccess,
    agents,
    readPullRequests:
      normalizeGitOrigin(project.repositoryDisplay).startsWith('github.com/') &&
      tasks.some(({ status }) => status !== 'done' && status !== 'canceled'),
  });
  const now = Date.now();
  const { groups, placements } = projectOverviewGroups({
    tasks,
    derivations: board.derivations,
    autoResolveDays: TASK_OVERVIEW_AUTO_RESOLVE_DEFAULT_DAYS,
    now,
  });
  const waiting =
    groups.find(({ id }) => id === 'waiting_on_you')?.taskIds ?? [];
  const progressing = groups
    .filter(({ id }) => id === 'working' || id === 'landing')
    .flatMap(({ taskIds }) => taskIds);
  const byTask = new Map(tasks.map((task) => [task.id, task]));
  const chatStatuses = sessionWorkStatuses(sessions, agents, now);
  const taskThreadIds = new Set(tasks.map((task) => task.sessionId));
  const runningChats = sessions.filter((session) => {
    const status = chatStatuses.get(session.threadId);
    return (
      !taskThreadIds.has(session.threadId) &&
      (status?.rung === 'running' || status?.rung === 'quiet')
    );
  });
  const ready =
    tasksRead.isSuccess &&
    sessionsRead.isSuccess &&
    tasks.length === 0 &&
    sessions.length === 0;
  const settings = `/projects/${encodeURIComponent(slug)}/settings`;
  const preferences = projectViewPreferences(project);
  const openChat = (chat: OrchestrationSessionSummary) =>
    openSessionFromSummary(chat, show);

  function taskRow(id: string, review = false) {
    const task = byTask.get(id);
    const placement = placements.get(id);
    const tone =
      board.presentations.get(id)?.tone ?? board.derivations.get(id)?.tone;
    if (!task || !placement || !tone) return null;
    const open = () => navigate(`/tasks/${encodeURIComponent(task.id)}`);
    return (
      <li key={task.id} className="project-overview__row">
        <button type="button" className="project-overview__open" onClick={open}>
          {task.title}
        </button>
        {review ? (
          <Button variant="ghost" onClick={open}>
            Review
          </Button>
        ) : (
          <StatusChip tone={TASK_TONE[tone].badge}>{placement.word}</StatusChip>
        )}
      </li>
    );
  }

  return (
    <ProjectOverviewComposer
      project={project}
      ready={ready}
      renderLayout={(composer, defaults) => (
        <div className="page-columns project-overview">
          <div className="page-columns__main">
            {composer}
            {tasksRead.isError && (
              <ErrorState
                variant="compact"
                title="Couldn't load Tasks"
                onRetry={() => void tasksRead.refetch()}
              />
            )}
            {sessionsRead.isError && (
              <ErrorState
                variant="compact"
                title="Couldn't load chats"
                onRetry={() => void sessionsRead.refetch()}
              />
            )}
            {board.status === 'loading' && !tasksRead.isError && !ready && (
              <SkeletonList count={2} label="Loading Tasks" />
            )}
            {waiting.length > 0 && (
              <PageSection
                title="Waiting on you"
                actions={<Count value={waiting.length} />}
              >
                <ul className="project-overview__rows">
                  {waiting.map((id) => taskRow(id, true))}
                </ul>
              </PageSection>
            )}
            {(progressing.length > 0 || runningChats.length > 0) && (
              <PageSection title="In progress">
                <ul className="project-overview__rows">
                  {progressing.map((id) => taskRow(id))}
                  {runningChats.map((chat) => (
                    <li key={chat.threadId} className="project-overview__row">
                      <button
                        type="button"
                        className="project-overview__open"
                        onClick={() => openChat(chat)}
                      >
                        {sessionTitle(chat)}
                      </button>
                      <StatusChip tone="active">
                        {chatStatuses.get(chat.threadId)?.word ??
                          WORK_STATUS_WORDS.working}
                      </StatusChip>
                    </li>
                  ))}
                </ul>
              </PageSection>
            )}
            {sessions.length > 0 && (
              <PageSection title="Recent chats">
                <ul className="project-overview__rows">
                  {sessions.slice(0, 5).map((chat) => (
                    <li key={chat.threadId} className="project-overview__row">
                      <button
                        type="button"
                        className="project-overview__open"
                        onClick={() => openChat(chat)}
                      >
                        {sessionTitle(chat)}
                      </button>
                      {chatStatuses.get(chat.threadId)?.rung === 'failed' && (
                        <Button variant="ghost" onClick={() => openChat(chat)}>
                          Why it failed
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </PageSection>
            )}
          </div>
          <aside className="page-columns__aside">
            <ProjectFolderCard
              project={project}
              status={gitStatus}
              onChange={() => navigate(settings, { section: 'workspace' })}
            />
            {defaults && (
              <ProjectDefaultsCard
                defaults={defaults}
                onChange={() => navigate(settings, { section: 'new-chat' })}
              />
            )}
            <ProjectViewsCard
              slug={slug}
              layouts={layouts}
              preferences={preferences}
            />
          </aside>
        </div>
      )}
    />
  );
}
