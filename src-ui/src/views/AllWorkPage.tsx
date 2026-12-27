import {
  type NeedsYou,
  needsYou as readNeedsYou,
} from '@kontourai/station-contracts/attention';
import {
  TASK_BOARD_LANES,
  TASK_BOARD_SHELVES,
  taskBoardGroupLabel,
} from '@kontourai/station-contracts/task-lane';
import {
  type OrchestrationSessionSummary,
  type TaskListRecord,
  useOrchestrationSessionsQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { Input, Select, Tooltip } from '@kontourai/ui/react';
import { useMemo } from 'react';
import { ActionOverflowMenu } from '../components/ActionOverflowMenu';
import { Button } from '../components/Button';
import { Count } from '../components/Count';
import { InlineLink } from '../components/InlineLink';
import { AgentIcon } from '../components/icons/AgentIcon';
import { ArrowDownGlyph, SearchGlyph } from '../components/icons/Glyph';
import { usePageHeader } from '../components/page-frame';
import { StatusChip } from '../components/StatusChip';
import {
  Empty,
  ErrorState,
  FilteredEmpty,
  SkeletonList,
} from '../components/state';
import { useAgents } from '../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useNavigation } from '../contexts/NavigationContext';
import { useScopedProjectsQuery } from '../contexts/ProjectsContext';
import { useCoarseNow } from '../hooks/useCoarseNow';
import { useScopedAttention } from '../hooks/useScopedAttention';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import { isStationReadAccessRefusal } from '../lib/queryDefaults';
import { relativeTimeFromIso } from '../utils/relativeTime';
import { useProjectSearch } from './project-page/project-room-navigation';
import { deriveTaskListActivity } from './project-page/task-list-activity';
import { LazyWorkMap } from './work-follow-up/LazyWorkMap';
import './AllWorkPage.css';

const groups = [...TASK_BOARD_LANES, ...TASK_BOARD_SHELVES];
const pageSize = 50;

function workRows(
  tasks: TaskListRecord[],
  sessions: OrchestrationSessionSummary[] | undefined,
  needs: NeedsYou,
) {
  return deriveTaskListActivity(tasks, sessions, needs)
    .map(({ task, session, derivation, requests, waiting }) => {
      const { board, now } = derivation;
      const agent =
        now && 'run' in now
          ? now.run.assignedAgentSlug
          : now?.kind === 'waiting'
            ? now.agentId
            : undefined;
      const assigned =
        session &&
        session !== 'unreadable' &&
        session.controlMode !== 'read-only-attached'
          ? session.assignedAgentSlug
          : undefined;
      return {
        task,
        group: board.kind === 'lane' ? board.lane : board.shelf,
        needsYou: requests > 0,
        waiting,
        agentId: agent ?? assigned ?? task.agentId,
      };
    })
    .sort(
      (a, b) =>
        Number(b.needsYou) - Number(a.needsYou) ||
        b.task.updatedAt.localeCompare(a.task.updatedAt) ||
        a.task.id.localeCompare(b.task.id),
    );
}

export default function AllWorkPage() {
  const tasks = useTasksQuery(undefined, {
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
  const projects = useScopedProjectsQuery();
  const sessions = useOrchestrationSessionsQuery();
  const { attention, query: requests } = useScopedAttention(
    useHostRequestAuthorityScope(),
  );
  const needs = useMemo(
    () =>
      readNeedsYou(
        isStationReadAccessRefusal(requests.error) ? undefined : attention,
      ),
    [attention, requests.error],
  );
  const agents = useAgents();
  const flags = useSurfaceVisibilityFlags();
  const { updateParams, navigate, setLayout } = useNavigation();
  const params = new URLSearchParams(useProjectSearch());
  const query = params.get('q') ?? '';
  const project = params.get('project') ?? '';
  const requestedState = params.get('state');
  const state =
    requestedState &&
    (requestedState === 'all' ||
      requestedState === 'waiting' ||
      groups.some((group) => group === requestedState))
      ? requestedState
      : 'open';
  const needsYou = params.get('filter') === 'needs-you';
  const limit = Math.max(
    pageSize,
    Number.parseInt(params.get('show') ?? '', 10) || pageSize,
  );
  const now = useCoarseNow();
  const rows = useMemo(
    () =>
      workRows(
        isStationReadAccessRefusal(tasks.error) ? [] : (tasks.data ?? []),
        isStationReadAccessRefusal(sessions.error) ? undefined : sessions.data,
        needs,
      ),
    [tasks.data, tasks.error, sessions.data, sessions.error, needs],
  );
  const projectsById = new Map<string, string>();
  const names = new Map<string, string>();
  const writable = new Set<string>();
  if (!isStationReadAccessRefusal(projects.error)) {
    for (const p of projects.data ?? []) {
      projectsById.set(p.id, p.slug);
      if (!('kind' in p) && !p.lifecycle) writable.add(p.slug);
      names.set(p.slug, p.name || p.slug);
    }
  }
  const projectSlug = (task: TaskListRecord) =>
    projectsById.get(task.projectId) ?? task.projectId;
  const choices = Array.from(names.keys()).sort((a, b) =>
    (names.get(a) ?? '').localeCompare(names.get(b) ?? ''),
  );
  const needle = query.trim().toLocaleLowerCase();
  const matching = rows.filter(
    ({ task, group, waiting }) =>
      (!project || project === projectSlug(task)) &&
      (state === 'all' ||
        (state === 'open'
          ? group !== 'done' && group !== 'canceled'
          : state === 'waiting'
            ? waiting
            : group === state)) &&
      (!needle || task.title.toLocaleLowerCase().includes(needle)),
  );
  const asked = matching.filter((row) => row.needsYou);
  const visible = needsYou ? asked : matching;
  const unknown =
    (needsYou || state === 'waiting') &&
    (!needs.known ||
      !sessions.data ||
      isStationReadAccessRefusal(sessions.error));
  const count =
    tasks.data?.length && !tasks.error && !unknown ? visible.length : undefined;
  const title = useMemo(
    () => (
      <>
        All work{' '}
        {count !== undefined && <Count quiet aria-hidden value={count} />}
      </>
    ),
    [count],
  );
  usePageHeader({ title });

  if (
    tasks.error &&
    (!tasks.data?.length || isStationReadAccessRefusal(tasks.error))
  )
    return (
      <ErrorState
        title="Couldn’t load Tasks"
        onRetry={() => void tasks.refetch()}
      />
    );
  if (!tasks.data) return <SkeletonList label="Loading Tasks" count={4} />;

  function filter(change: Record<string, string | null>) {
    updateParams({ ...change, show: null });
  }
  const projectPicker = (
    <Select
      aria-label="Project"
      value={project}
      onChange={(e) => filter({ project: e.target.value || null })}
    >
      <option value="">All Projects</option>
      {project && !choices.includes(project) && (
        <option value={project}>Project unavailable</option>
      )}
      {choices.map((id) => (
        <option key={id} value={id}>
          {names.get(id)}
        </option>
      ))}
    </Select>
  );
  const destinations = choices.filter((id) => writable.has(id));
  const agentsById = new Map(
    agents.map((agent) => [String(agent.slug), agent]),
  );
  return (
    <div className="all-work content-stack">
      {count !== undefined && (
        <span className="sr-only" role="status">
          {count} {count === 1 ? 'Task' : 'Tasks'}
        </span>
      )}
      {tasks.error && (
        <ErrorState
          variant="compact"
          title="Couldn’t refresh Tasks"
          onRetry={() => void tasks.refetch()}
        />
      )}
      {projects.error && (
        <ErrorState
          variant="compact"
          title="Couldn’t refresh Project names"
          onRetry={() => void projects.refetch()}
        />
      )}
      {sessions.error && (
        <ErrorState
          variant="compact"
          title="Couldn’t refresh agent activity"
          onRetry={() => void sessions.refetch()}
        />
      )}
      {requests.error && (
        <ErrorState
          variant="compact"
          title="Couldn’t refresh requests"
          onRetry={() => void requests.refetch()}
        />
      )}

      {rows.length > 0 && (
        <div className="all-work__filters">
          <div className="all-work__search">
            <SearchGlyph />
            <Input
              type="search"
              aria-label="Find a Task"
              placeholder="Find a Task"
              value={query}
              onChange={(e) => filter({ q: e.target.value || null })}
            />
          </div>
          {projectPicker}
          <Select
            aria-label="Task state"
            value={state}
            onChange={(e) =>
              filter({
                state: e.target.value === 'open' ? null : e.target.value,
                ...(e.target.value === 'waiting' && { filter: null }),
              })
            }
          >
            <option value="open">Open</option>
            <option value="waiting">Waiting</option>
            <option value="all">All states</option>
            {groups.map((group) => (
              <option key={group} value={group}>
                {taskBoardGroupLabel(group)}
              </option>
            ))}
          </Select>
          <Button
            active={needsYou}
            aria-pressed={needsYou}
            onClick={() =>
              filter({
                filter: needsYou ? null : 'needs-you',
                ...(state === 'waiting' && { state: null }),
              })
            }
          >
            Needs you{' '}
            {asked.length > 0 && (
              <span className="nav-row__dot" aria-hidden="true" />
            )}
          </Button>
        </div>
      )}
      {!rows.length ? (
        <Empty
          label="No Tasks yet"
          action={
            destinations.length > 0 ? (
              <ActionOverflowMenu
                label="Choose a Project"
                triggerText="Choose a Project"
                triggerGlyph={<ArrowDownGlyph />}
                actions={destinations.map((slug) => ({
                  key: slug,
                  label: names.get(slug) ?? slug,
                  onSelect: () => setLayout(slug, 'tasks', { newTask: true }),
                }))}
              />
            ) : projects.data && !projects.error ? (
              <Button onClick={() => navigate('/projects/new')}>
                New Project
              </Button>
            ) : undefined
          }
        />
      ) : unknown ? (
        requests.error || sessions.error ? null : (
          <SkeletonList label="Checking Task activity" count={4} />
        )
      ) : !visible.length ? (
        <FilteredEmpty
          query={query}
          title="No matching Tasks"
          clearLabel="Show all Tasks"
          onClear={() =>
            filter({ state: 'all', project: null, q: null, filter: null })
          }
        />
      ) : (
        <ul className="all-work__list">
          {visible.slice(0, limit).map(({ task, group, needsYou, agentId }) => {
            const agent = agentId ? agentsById.get(agentId) : undefined;
            return (
              <li key={task.id}>
                <InlineLink
                  className="all-work__row"
                  to={`/tasks/${encodeURIComponent(task.id)}`}
                >
                  <strong>{task.title}</strong>
                  <span className="all-work__project">
                    {names.get(projectSlug(task)) ??
                      (projects.isLoading ? '…' : 'Project unavailable')}
                  </span>
                  <StatusChip
                    className="all-work__state"
                    tone={
                      needsYou
                        ? 'caution'
                        : group === 'in_progress'
                          ? 'active'
                          : undefined
                    }
                  >
                    {needsYou ? 'Needs you' : taskBoardGroupLabel(group)}
                  </StatusChip>
                  {agent && (
                    <Tooltip className="all-work__agent" label={agent.name}>
                      <AgentIcon
                        size={18}
                        agent={agent}
                        accessibleLabel={agent.name}
                      />
                    </Tooltip>
                  )}
                  <time dateTime={task.updatedAt}>
                    {relativeTimeFromIso(task.updatedAt, now)}
                  </time>
                </InlineLink>
              </li>
            );
          })}
        </ul>
      )}
      {visible.length > limit && (
        <div className="all-work__more">
          <Button
            onClick={() => updateParams({ show: String(limit + pageSize) })}
          >
            Show more
          </Button>
        </div>
      )}
      {flags.has('work-follow-up') && (!project || names.has(project)) && (
        <LazyWorkMap
          slug={project || undefined}
          projectPicker={!rows.length && projectPicker}
        />
      )}
    </div>
  );
}
