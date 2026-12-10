import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  projectWorkLanes,
  useConversationInventoryQuery,
  useOrchestrationSessionsQuery,
  useStationReadScope,
  type WorkLaneId,
  type WorkLaneProjection,
  type WorkLaneThread,
} from '@kontourai/station-sdk';
import { useMemo, useSyncExternalStore } from 'react';
import { useConversationWorkState } from '../../components/chat-dock/useConversationWorkState';
import { useAgents } from '../../contexts/AgentsContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useScopedProjectsQuery } from '../../contexts/ProjectsContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { isStationReadAccessRefusal } from '../../lib/queryDefaults';
import {
  readSnoozes,
  snoozesVersion,
  subscribeSnoozes,
} from '../../utils/activity-snooze-store';
import { withConversationInventory } from './conversation-inventory-facts';
import { partitionHomeWorkItems } from './home-lane-model';
import type { HomeWorkItem } from './home-view-model';
import { useInboxWorkItems } from './useInboxWorkItems';
import { useWorkFacts } from './useWorkFacts';
import { workStatus } from './work-status';

const EMPTY_SESSIONS: NonNullable<
  ReturnType<typeof useOrchestrationSessionsQuery>['data']
> = [];

export function usePluginWorkLanes(projectSlug?: string): WorkLaneProjection {
  const scope = useStationReadScope();
  const { namespace } = useAuthorityPersistence();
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
  const actualSessions = sessions.data ?? EMPTY_SESSIONS;
  const items = useInboxWorkItems(agents, actualSessions);
  const inventoryById = useMemo(
    () => new Map(inventory.data?.map((row) => [row.id, row])),
    [inventory.data],
  );
  const scopedItems = useMemo(
    () =>
      withConversationInventory(
        items.filter(
          (item) => !projectSlug || item.projectSlug === projectSlug,
        ),
        inventoryById,
      ),
    [items, projectSlug, inventoryById],
  );
  const factSources = useMemo(() => ({ inventoryById }), [inventoryById]);
  const facts = useWorkFacts(scopedItems, actualSessions, factSources);
  const workState = useConversationWorkState();
  const now = useCoarseNow(undefined, { enabled: !!scope });
  useSyncExternalStore(subscribeSnoozes, snoozesVersion, snoozesVersion);

  if (
    !scope ||
    !namespace ||
    isStationReadAccessRefusal(sessions.error) ||
    isStationReadAccessRefusal(inventory.error)
  ) {
    return { state: 'unavailable' };
  }
  if (!sessions.data)
    return { state: sessions.isError ? 'unavailable' : 'loading' };
  const lastKnown =
    sessions.isError ||
    inventory.isError ||
    sessions.isPaused ||
    inventory.isPaused;
  const localStation = stationName
    ? { id: namespace, label: stationName }
    : undefined;
  const settlementAvailable =
    workState.supported &&
    !workState.query.isError &&
    workState.scopeKey === JSON.stringify([scope.apiBase, scope.authorityKey]);
  const repositories = new Map(
    projects.isError
      ? []
      : projects.data?.map((project) => [
          project.slug,
          project.repositoryDisplay,
        ]),
  );
  const sessionsById = new Map(
    actualSessions.map((session) => [session.threadId, session]),
  );
  const lanes = partitionHomeWorkItems({
    items: scopedItems.filter(
      (item) => facts.get(item.id)?.hostDetails !== false,
    ),
    now,
    workFacts: facts,
    snoozedUntil: new Map(Object.entries(readSnoozes(now, namespace))),
    resolution: settlementAvailable
      ? new Set(Object.keys(workState.settled))
      : undefined,
  });
  const threads: WorkLaneThread[] = [];
  const rows: [WorkLaneId, readonly HomeWorkItem[]][] = [
    ['needsYou', lanes.needsYou],
    ['running', lanes.running],
    [
      'idle',
      [
        ...lanes.idle,
        ...lanes.recentlyFinished,
        ...(!settlementAvailable ? lanes.settled : []),
      ],
    ],
    ['snoozed', lanes.snoozed],
    ['settled', settlementAvailable ? lanes.settled : []],
  ];
  for (const [lane, items] of rows) {
    for (const item of items) {
      const fact = facts.get(item.id);
      const conversation = inventoryById.get(item.id);
      const session = item.orchestrationThreadId
        ? sessionsById.get(item.orchestrationThreadId)
        : undefined;
      const engineId = parseEngineId(
        session?.provider ?? conversation?.provider,
      );
      const engineLabel = engineId ? engineDisplayLabel(engineId) : null;
      const station = fact?.station ?? (session ? localStation : undefined);
      const repository = item.projectSlug
        ? repositories.get(item.projectSlug)
        : undefined;
      const diff = fact?.observedWorkspace?.diffStat;
      threads.push({
        id: item.id,
        lane,
        title: item.title,
        status: workStatus(item, now, fact, lastKnown).word,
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
    state: lastKnown ? 'last-known' : 'current',
    observedAt: sessions.dataUpdatedAt,
    settlementAvailable,
    threads,
  });
}
