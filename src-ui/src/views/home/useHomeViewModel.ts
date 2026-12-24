import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  findPrimaryChatLayout,
  type LayoutMetadataReadView,
} from '@kontourai/station-contracts/layout';
import {
  useAcknowledgeConversationMutation,
  useConversationInventoryQuery,
  useOrchestrationSessionsQuery,
  useRemoteSessionsQuery,
  useSshEnvironmentsQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import {
  listProjectLayouts,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type {
  HomeRemoteReadError,
  HomeRemoteReadState,
} from '../../components/home/HomeRecentWorkSection';
import {
  type ListRefresh,
  refreshListQueries,
  useListRefresh,
} from '../../components/refresh/ListRefresh';
import { createUpdatingSource } from '../../components/refresh/updatingSource';
import { useAgents, useAgentsLoaded } from '../../contexts/AgentsContext';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { navigationStore } from '../../contexts/navigation-store';
import {
  openChatsStore,
  useOpenWorkChats,
} from '../../contexts/open-chats-store';
import { useScopedProjectsQuery } from '../../contexts/ProjectsContext';
import { useShowSurface } from '../../contexts/useShowSurface';
import { useCatalogModelLabel } from '../../hooks/useCatalogModelLabel';
import { useDegradedQueryState } from '../../hooks/useDegradedQueryState';
import {
  availablePlacements,
  dockFoldsToOneRegion,
  useDockSlotDevice,
} from '../../hooks/useIsMobile';
import { useOwnFailure } from '../../hooks/useOwnFailure';
import { isLoopbackOrigin } from '../../lib/accountSharingOrigin';
import { pagePresses } from '../../lib/page-presses';
import {
  isRemoteInventoryUnavailable,
  isStationReadAccessRefusal,
  optionalRemoteInventoryRefetch,
  stationViewReadQueryOptions,
} from '../../lib/queryDefaults';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import type { NavigationView } from '../../types';
import { describeStationFailure } from '../../utils/stationFailure';
import { withConversationInventory } from './conversation-inventory-facts';
import { useHomeTaskStatus } from './home-task-status-loader';
import {
  buildHomeWorkItems,
  type HomeWorkItem,
  withProjectNames,
} from './home-view-model';
import { useWorkFacts } from './useWorkFacts';
import type { WorkFactsById } from './work-facts';
import {
  focusChatEventDetailForAction,
  openRemoteSessionReader,
  resolveWorkItemOpenAction,
} from './work-item-open-policy';
import { hasUnseenDelegationResult } from './work-status';

export type HomeViewNavigation = Extract<
  NavigationView,
  { type: 'layout' } | { type: 'project' }
>;

interface HomeWorkData {
  projects: NonNullable<ReturnType<typeof useScopedProjectsQuery>['data']>;
  /**
   * The agent catalog, exposed because Home's rows draw an agent icon and
   * that icon must resolve against the SAME catalog the rows' labels were
   * built from (`buildHomeWorkItems` already receives it). A row component
   * fetching its own would be a second read that can disagree.
   */
  agents: ReturnType<typeof useAgents>;
  actionsLoading: boolean;
  firstSession: boolean;
  workItems: HomeWorkItem[];
  /**
   * Status facts by item id (`buildWorkFacts`), derived beside `workItems`
   * from the same session, chat and Task records rather than carried on the
   * items: `HomeWorkItem` is the Home role's projection surface.
   */
  workFacts?: WorkFactsById;
  workLoading: boolean;
  workDegraded: boolean;
  workError: boolean;
  /** Rows are on screen from an earlier answer: when it came, and whether a refresh failed over it. */
  workHeld?: {
    since: number;
    failed: boolean;
    failedReads?: readonly unknown[];
  };
  retryWork: () => void;
  refreshWork: ListRefresh;
  /** Fed by `WorkListsUpdatingProbe`; read it in the status leaf. */
  workUpdating: ReturnType<typeof createUpdatingSource>;
  remoteReadError?: HomeRemoteReadError;
  remoteRead: HomeRemoteReadState;
  remoteUnavailable: NonNullable<
    ReturnType<typeof useRemoteSessionsQuery>['data']
  >['unavailable'];
  remoteAuthenticationRequired: NonNullable<
    ReturnType<typeof useRemoteSessionsQuery>['data']
  >['authenticationRequired'];
}

function useHomeWorkData(): HomeWorkData {
  const { apiBase } = useApiBase();
  const { namespace } = useAuthorityPersistence();
  const projectsQuery = useScopedProjectsQuery();
  const projects = projectsQuery.data ?? [];
  const projectNames = useMemo(
    () =>
      new Map(
        (projectsQuery.data ?? []).map((project) => [
          project.slug,
          project.name,
        ]),
      ),
    [projectsQuery.data],
  );
  const sessions = useOrchestrationSessionsQuery();
  const inventory = useConversationInventoryQuery();
  const tasks = useTasksQuery();
  const taskStatus = useHomeTaskStatus(tasks.data);
  const remoteSessions = useRemoteSessionsQuery(stationViewReadQueryOptions);
  const remoteError = remoteSessions.error;
  const remoteAccessRefused = isStationReadAccessRefusal(remoteError);
  const remoteSessionsResult = remoteAccessRefused
    ? undefined
    : remoteSessions.data;
  // A refusal matters only if another computer is set up to be shown.
  const environments = useSshEnvironmentsQuery({
    enabled: remoteAccessRefused,
  });
  const refusalMatters =
    environments.isError || Boolean(environments.data?.length);
  const ownRemoteFailure = useOwnFailure(
    remoteSessions.isError && !remoteAccessRefused,
  );
  // Advice the reader can follow: a browser on the Station's own computer. A
  // phone, or a browser reaching it over the network, is on another one.
  const { isMobile } = usePlatformProfile();
  const canOpenHere =
    !isMobile &&
    isLoopbackOrigin(new URL(apiBase, window.location.href).origin);
  const remoteReadError =
    remoteSessions.isError &&
    (remoteAccessRefused ? refusalMatters : ownRemoteFailure) &&
    !(remoteError instanceof StationHttpError && remoteError.status === 404)
      ? {
          description: remoteAccessRefused
            ? remoteError.status === 401
              ? 'Sign in to this Station to see remote work.'
              : canOpenHere
                ? `Run “station open” on ${currentDeviceNoun().stationComputer} to see work on your other Stations.`
                : "This sign-in can't show work on other computers."
            : undefined,
          retry: remoteAccessRefused
            ? undefined
            : () => void remoteSessions.refetch(),
          facts: remoteAccessRefused
            ? undefined
            : [
                remoteSessions.dataUpdatedAt,
                describeStationFailure(remoteError).title,
              ],
        }
      : undefined;
  const agents = useAgents();
  const agentsLoaded = useAgentsLoaded();
  // archive#3391: Home's rows name a model the way the New Chat surfaces
  // do — through the connection catalogs, not the stored id.
  const { resolveModelLabel, isLoading: pickerCatalogLoading } =
    useCatalogModelLabel();
  // #1582 B9: Home names WORK, so a chat nothing has been put into is not one
  // of its items. The inboxes list every open chat — see `useInboxWorkItems`
  // and `useOpenWorkChats`.
  const openChatItems = useOpenWorkChats(
    agents,
    sessions.data ?? [],
    resolveModelLabel,
  );
  const remoteEnvironments = remoteSessionsResult?.environments ?? [];
  const inventoryById = useMemo(
    () =>
      new Map(
        (inventory.data ?? []).map((conversation) => [
          conversation.id,
          conversation,
        ]),
      ),
    [inventory.data],
  );
  const workItems = useMemo(() => {
    const items = buildHomeWorkItems({
      chats: {},
      sessions: sessions.data ?? [],
      tasks: tasks.data ?? [],
      taskStatus: taskStatus.status,
      retainTaskChildren: true,
      agents,
      chatItems: openChatItems,
      remoteEnvironments,
      resolveModelLabel,
    });
    return withProjectNames(
      withConversationInventory(items, inventoryById),
      projectNames,
    );
  }, [
    agents,
    inventoryById,
    projectNames,
    openChatItems,
    remoteEnvironments,
    resolveModelLabel,
    sessions.data,
    tasks.data,
    taskStatus.status,
  ]);
  const factSources = useMemo(
    () => ({ tasks: tasks.data ?? [], remoteEnvironments, inventoryById }),
    [remoteEnvironments, tasks.data, inventoryById],
  );
  const workFacts = useWorkFacts(workItems, sessions.data ?? [], factSources);
  const workLoading =
    workItems.length === 0 &&
    (sessions.isLoading ||
      tasks.isLoading ||
      taskStatus.pending ||
      inventory.isLoading);
  const workError =
    workItems.length === 0 &&
    !workLoading &&
    (sessions.isError ||
      tasks.isError ||
      taskStatus.failed ||
      inventory.isError);
  const ownWorkError = useOwnFailure(workError);
  // Rows held from an earlier answer say how old they are. A read that failed
  // over held rows dates the rows by its own last answer; offline, by the
  // oldest of the three.
  const answered = [sessions, tasks, inventory].filter(
    (query) => query.dataUpdatedAt > 0,
  );
  const failedOverHeld = answered.filter((query) => query.isError);
  const workHeld =
    workItems.length > 0 && answered.length > 0
      ? {
          since: Math.min(
            ...(failedOverHeld.length ? failedOverHeld : answered).map(
              (query) => query.dataUpdatedAt,
            ),
          ),
          failed: failedOverHeld.length > 0,
          failedReads: (
            [
              ['chats', sessions],
              ['tasks', tasks],
              ['inventory', inventory],
            ] as const
          ).flatMap(([id, query]) =>
            query.isError && query.dataUpdatedAt > 0
              ? [
                  [
                    id,
                    query.dataUpdatedAt,
                    query.error
                      ? describeStationFailure(query.error).title
                      : undefined,
                  ],
                ]
              : [],
          ),
        }
      : undefined;
  const [workRetrySeq, bumpWorkRetry] = useReducer((n: number) => n + 1, 0);
  // Not `isFetching` here: reading it would re-render all of Home as each
  // background read starts and ends.
  const [workUpdating] = useState(createUpdatingSource);
  const workQueryState = useDegradedQueryState({
    isPending: workLoading,
    resetKey: workRetrySeq,
  });
  const refreshWork = useListRefresh({
    scope: JSON.stringify([apiBase, namespace]),
    refresh: (recover) => {
      if (recover) bumpWorkRetry();
      return refreshListQueries(
        sessions.refetch,
        tasks.refetch,
        inventory.refetch,
        ...(isRemoteInventoryUnavailable(remoteError)
          ? []
          : [optionalRemoteInventoryRefetch(remoteSessions.refetch)]),
      );
    },
  });
  return {
    projects,
    agents,
    firstSession:
      projectsQuery.isSuccess &&
      agentsLoaded &&
      projects.length === 0 &&
      workItems.length === 0 &&
      !workLoading &&
      !workError,
    actionsLoading:
      !agentsLoaded || projectsQuery.isLoading || pickerCatalogLoading,
    workItems,
    workFacts,
    // Quiet, not empty: until the failure is its own, the list still loads.
    workLoading: workLoading || (workError && !ownWorkError),
    workDegraded: workQueryState === 'degraded',
    workError: ownWorkError,
    workHeld,
    retryWork: () => void refreshWork.run(true),
    refreshWork,
    workUpdating,
    remoteReadError,
    remoteRead: {
      answered: remoteSessionsResult !== undefined,
      succeeded: remoteSessions.isSuccess,
    },
    remoteUnavailable: remoteSessionsResult?.unavailable ?? [],
    remoteAuthenticationRequired:
      remoteSessionsResult?.authenticationRequired ?? [],
  };
}

/**
 * #3239: where a chat opened from Home LIVES. A chat
 * whose project has a Coding layout belongs in that layout's centre, not in
 * a dock squeezed under Home; a chat with no project, or whose project has
 * no Coding layout, stays in the dock, and a device that folds every region
 * into the bottom dock (a phone) keeps the dock everywhere. Resolves to the
 * layout's slug, or `null` when the dock is the destination. Read from the
 * query cache, fetched once when cold; a failed read means "no layout".
 */
type CodingLayoutFor = (
  projectSlug: string | undefined,
) => Promise<string | null>;

function useContinueWork(
  onNavigate: (view: NavigationView) => void,
  // #928: Activity is a region surface, not a route, so "open this session"
  // reveals the surface with the session as its intent rather than navigating
  // to a placement that no longer exists. `showSurface` is the one seam that
  // does both halves — it commands the region model, and falls back to the
  // canonical deep link when no region host is mounted.
  showActivitySession: (sessionId: string) => void,
  acknowledge: (
    conversationId: string,
    updatedAt: string,
    readVersion: number | undefined,
  ) => void,
  codingLayoutFor: CodingLayoutFor,
) {
  const authority = useHostRequestAuthorityScope();
  const pending = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => pending.current?.(), []);
  return (task: HomeWorkItem) => {
    pending.current?.();
    const presses = pagePresses();
    if (task.conversationUpdatedAt) {
      acknowledge(task.id, task.conversationUpdatedAt, task.readVersion);
    }
    if (task.kind === 'task') {
      onNavigate({ type: 'task', taskId: task.id });
      return;
    }
    const action = resolveWorkItemOpenAction(task);
    if (action.kind === 'remote') {
      openRemoteSessionReader(action);
      return;
    }
    if (task.kind === 'remote-session') return;
    if (action.kind === 'navigate') {
      showActivitySession(action.threadId);
      return;
    }
    const detail = focusChatEventDetailForAction(action);
    if (!detail) {
      showActivitySession(task.id);
      return;
    }
    // The chat is focused first, synchronously: the shared focus action is
    // what opens or rehydrates it, and the layout route below keeps the
    // active chat (`navigation-store` carries `chat` across a route change),
    // so the Coding host centres the chat it finds active.
    openChatsStore.focus(detail);
    const { projectSlug } = task;
    if (!projectSlug) return;
    const origin = navigationStore.getSnapshot();
    const expectedChat =
      detail.conversationId ?? detail.sessionId ?? detail.threadId;
    let focusedChat = origin.activeChat;
    let dockWasOpen = origin.isDockOpen;
    let current = true;
    const unsubscribe = navigationStore.subscribe(() => {
      const next = navigationStore.getSnapshot();
      if (
        next.pathname !== origin.pathname ||
        next.selectedAgent !== origin.selectedAgent ||
        next.selectedProject !== origin.selectedProject ||
        next.selectedLayout !== origin.selectedLayout ||
        next.selectedProjectLayout !== origin.selectedProjectLayout ||
        next.activeConversation !== origin.activeConversation ||
        next.activeTab !== origin.activeTab ||
        next.activeWorkspacePane !== origin.activeWorkspacePane ||
        next.activeWorkspacePaneScope !== origin.activeWorkspacePaneScope ||
        (dockWasOpen && !next.isDockOpen)
      ) {
        cancel();
      } else if (next.activeChat !== focusedChat) {
        if (focusedChat === expectedChat || next.activeChat !== expectedChat)
          cancel();
        else focusedChat = next.activeChat;
      }
      dockWasOpen = next.isDockOpen;
    });
    const cancel = () => {
      current = false;
      unsubscribe();
      if (pending.current === cancel) pending.current = undefined;
    };
    pending.current = cancel;
    void codingLayoutFor(projectSlug)
      .then((layoutSlug) => {
        if (
          current &&
          pagePresses() === presses &&
          authority?.isCurrent() === true &&
          layoutSlug
        )
          onNavigate({ type: 'layout', projectSlug, layoutSlug });
      })
      .finally(cancel);
  };
}

export function useHomeViewModel(onNavigate: (view: NavigationView) => void) {
  const data = useHomeWorkData();
  const acknowledge = useAcknowledgeConversationMutation();
  const showSurface = useShowSurface();
  const queryClient = useQueryClient();
  const { apiBase } = useApiBase();
  // The same fold the region model uses to decide the dock is the only
  // region: on such a device the Coding layout's chat IS the dock, so the
  // route adds nothing but a page change.
  const bottomOnly = dockFoldsToOneRegion(
    availablePlacements(useDockSlotDevice()),
  );
  const codingLayoutFor: CodingLayoutFor = async (projectSlug) => {
    if (!projectSlug || bottomOnly) return null;
    try {
      // The same key `useProjectLayoutsQuery` writes, so a sidebar that has
      // already listed this project's layouts answers without a request.
      const layouts: LayoutMetadataReadView[] = await queryClient.fetchQuery({
        queryKey: ['projects', projectSlug, 'layouts'],
        queryFn: () => listProjectLayouts(apiBase, projectSlug),
        staleTime: 60_000,
      });
      // The layout whose centre is Chat (#2995), whoever contributed it.
      return findPrimaryChatLayout(layouts)?.slug ?? null;
    } catch {
      return null;
    }
  };
  return {
    ...data,
    // #2310 review M3: the "Continue" card must name work. A Draft
    // has none — nothing was ever sent — and stays reachable in its lane.
    primaryWorkItem: data.workItems.find(
      (task) =>
        task.kind !== 'remote-session' &&
        task.lifecycleLabel !== 'Draft' &&
        !hasUnseenDelegationResult(task, data.workFacts?.get(task.id)) &&
        !data.workFacts?.get(task.id)?.runRootId,
    ),
    continueWork: useContinueWork(
      onNavigate,
      (sessionId) => showSurface('chat', { session: sessionId }),
      (conversationId, updatedAt, readVersion) =>
        acknowledge.mutate({
          conversationId,
          updatedAt,
          ...(readVersion === undefined ? {} : { readVersion }),
        }),
      codingLayoutFor,
    ),
  };
}
