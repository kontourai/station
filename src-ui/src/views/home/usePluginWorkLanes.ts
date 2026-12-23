import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  projectWorkLanes,
  StationRequestAuthorityError,
  useConversationInventoryQuery,
  useOrchestrationSessionsQuery,
  useRemoteSessionsQuery,
  useStationReadScope,
  useTasksQuery,
  type WorkLaneId,
  type WorkLaneProjection,
  type WorkLaneThread,
} from '@kontourai/station-sdk';
import { useCallback, useLayoutEffect, useMemo } from 'react';
import { useConversationWorkState } from '../../components/chat-dock/useConversationWorkState';
import { useWorkSnoozes } from '../../components/chat-dock/useWorkSnoozes';
import { useAgents } from '../../contexts/AgentsContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useScopedProjectsQuery } from '../../contexts/ProjectsContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import {
  isRemoteInventoryUnavailable,
  isStationReadAccessRefusal,
  remoteInventoryBlocked,
} from '../../lib/queryDefaults';
import { withConversationInventory } from './conversation-inventory-facts';
import { partitionHomeWorkItems } from './home-lane-model';
import { useHomeTaskStatus } from './home-task-status-loader';
import { type HomeWorkItem, isTerminalLifecycle } from './home-view-model';
import { useInboxWorkItems } from './useInboxWorkItems';
import { useWorkFacts } from './useWorkFacts';
import { workStatus } from './work-status';

const EMPTY_SESSIONS: NonNullable<
  ReturnType<typeof useOrchestrationSessionsQuery>['data']
> = [];

export function usePluginWorkLanes(): (
  projectSlug?: string,
) => WorkLaneProjection {
  const scope = useStationReadScope();
  const { namespace, observation } = useAuthorityPersistence();
  const stationName = useActiveStationName();
  const agents = useAgents();
  const readTarget = scope
    ? { targetApiBase: scope.apiBase, requestScope: scope }
    : undefined;
  const sessions = useOrchestrationSessionsQuery(
    { enabled: !!scope, retry: false },
    scope ?? null,
  );
  const inventory = useConversationInventoryQuery({
    enabled: !!scope,
    readTarget,
    refetchInterval: 30_000,
    retry: false,
  });
  const projects = useScopedProjectsQuery({
    enabled: !!scope,
    readTarget,
    retry: false,
  });
  // Like Home, these two readers use the per-authority QueryClient.
  const tasks = useTasksQuery(undefined, { enabled: !!scope, retry: false });
  const blocked = remoteInventoryBlocked(observation);
  const remote = useRemoteSessionsQuery({
    enabled: !!scope && !blocked,
    retry: false,
  });
  const actualSessions = sessions.data ?? EMPTY_SESSIONS;
  const taskRows = isStationReadAccessRefusal(tasks.error)
    ? undefined
    : tasks.data;
  const remoteInventory =
    blocked || isRemoteInventoryUnavailable(remote.error)
      ? undefined
      : remote.data;
  const remoteEnvironments = remoteInventory?.environments;
  const items = useInboxWorkItems(
    agents,
    actualSessions,
    undefined,
    taskRows,
    remoteEnvironments,
  );
  const inventoryById = useMemo(
    () => new Map(inventory.data?.map((row) => [row.id, row])),
    [inventory.data],
  );
  const workItems = useMemo(
    () => withConversationInventory(items, inventoryById),
    [items, inventoryById],
  );
  const factSources = useMemo(
    () => ({ inventoryById, tasks: taskRows, remoteEnvironments }),
    [inventoryById, taskRows, remoteEnvironments],
  );
  const facts = useWorkFacts(workItems, actualSessions, factSources);
  const workState = useConversationWorkState();
  const now = useCoarseNow(undefined, { enabled: !!scope });
  const snoozes = useWorkSnoozes(workItems, now, facts);
  const sources = [
    sessions,
    inventory,
    tasks,
    projects,
    ...(blocked ? [] : [remote]),
  ];
  const refused =
    [sessions, inventory, projects].some(({ error }) =>
      isStationReadAccessRefusal(error),
    ) ||
    sources.some(
      ({ error }) =>
        error instanceof StationRequestAuthorityError ||
        (isStationReadAccessRefusal(error) && error.status === 401),
    );
  // Tasks are held back until their wording has loaded (#5057).
  const taskStatus = useHomeTaskStatus(taskRows);
  const loading =
    taskStatus.pending ||
    sources.some(({ isPending, isPaused }) => isPending && !isPaused);
  const lastKnown =
    blocked ||
    sources.some(({ isError, isPaused }) => isError || isPaused) ||
    !!remoteInventory?.unavailable.length ||
    !!remoteInventory?.authenticationRequired.length;
  const settlementAvailable =
    !!scope &&
    workState.supported &&
    !workState.query.isError &&
    workState.scopeKey === JSON.stringify([scope.apiBase, scope.authorityKey]);
  const observedAt = Math.min(
    sessions.dataUpdatedAt || Infinity,
    inventory.dataUpdatedAt || Infinity,
    projects.dataUpdatedAt || Infinity,
    (taskRows && tasks.dataUpdatedAt) || Infinity,
    (remoteInventory && remote.dataUpdatedAt) || Infinity,
    (settlementAvailable && workState.query.dataUpdatedAt) || Infinity,
  );
  const state =
    !scope ||
    !namespace ||
    refused ||
    (!sessions.data && (sessions.isError || sessions.isPaused))
      ? 'unavailable'
      : loading
        ? 'loading'
        : lastKnown
          ? 'last-known'
          : 'current';

  const repositories = useMemo(() => {
    const bySlug = new Map<string, string>();
    for (const project of projects.data ?? []) {
      if ('repositoryDisplay' in project && project.repositoryDisplay) {
        bySlug.set(project.slug, project.repositoryDisplay);
      }
    }
    return bySlug;
  }, [projects.data]);
  const observedSessionIds = useMemo(
    () => new Set(actualSessions.map((session) => session.threadId)),
    [actualSessions],
  );
  const snoozedUntil = useMemo(
    () => new Map(Object.entries(snoozes)),
    [snoozes],
  );
  return useCallback(
    (projectSlug?: string) => {
      if (state === 'loading' || state === 'unavailable') return { state };
      const localStation =
        stationName && namespace
          ? { id: namespace, label: stationName }
          : undefined;
      const lanes = partitionHomeWorkItems({
        items: workItems.filter(
          (item) =>
            (!projectSlug ||
              (!item.environmentId && item.projectSlug === projectSlug)) &&
            (item.kind === 'remote-session' ||
              facts.get(item.id)?.hostDetails !== false),
        ),
        now,
        workFacts: facts,
        snoozedUntil,
        resolution: settlementAvailable
          ? new Set(Object.keys(workState.settled))
          : undefined,
      });
      const threads: WorkLaneThread[] = [];
      const rows: [WorkLaneId, readonly HomeWorkItem[]][] = [
        ['needsYou', lanes.needsYou],
        ['running', lanes.running],
        ['idle', lanes.idle],
        ['snoozed', lanes.snoozed],
        ['settled', [...lanes.recentlyFinished, ...lanes.settled]],
      ];
      for (const [lane, items] of rows) {
        for (const item of items) {
          const fact = facts.get(item.id);
          const localSession =
            item.orchestrationThreadId &&
            observedSessionIds.has(item.orchestrationThreadId);
          const engineId =
            item.provider ??
            parseEngineId(inventoryById.get(item.id)?.provider);
          const engineLabel = engineId ? engineDisplayLabel(engineId) : null;
          const station =
            item.environmentId && item.environmentLabel
              ? { id: item.environmentId, label: item.environmentLabel }
              : (fact?.station ?? (localSession ? localStation : undefined));
          const repository =
            item.projectSlug && !item.environmentId
              ? repositories.get(item.projectSlug)
              : undefined;
          const diff = fact?.observedWorkspace?.diffStat;
          const status = workStatus(item, now, fact, state === 'last-known');
          threads.push({
            id: item.id,
            lane:
              lane === 'idle' && isTerminalLifecycle(item.lifecycleLabel)
                ? 'settled'
                : lane,
            title: item.title,
            status: status.word,
            ...(repository ? { repository } : {}),
            ...(station ? { station } : {}),
            ...(engineId && engineLabel
              ? { engine: { id: engineId, label: engineLabel } }
              : {}),
            ...(diff
              ? {
                  diffStat: {
                    insertions: diff.insertions,
                    deletions: diff.deletions,
                    observedAt: diff.observedAt,
                  },
                }
              : {}),
          });
        }
      }
      return projectWorkLanes({
        state,
        observedAt,
        settlementAvailable,
        threads,
      });
    },
    [
      state,
      stationName,
      namespace,
      workItems,
      facts,
      now,
      snoozedUntil,
      settlementAvailable,
      workState.settled,
      observedSessionIds,
      inventoryById,
      repositories,
      observedAt,
    ],
  );
}

export function PluginWorkLanesBridge({
  publish,
}: {
  publish: (read: ReturnType<typeof usePluginWorkLanes>) => void;
}) {
  const read = usePluginWorkLanes();
  useLayoutEffect(() => publish(read), [publish, read]);
  return null;
}
