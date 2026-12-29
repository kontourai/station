import { createHash, webcrypto } from 'node:crypto';

/**
 * @vitest-environment jsdom
 */

import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { type ReactNode, Suspense, useEffect } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  phoneObservation,
  waitingDeviceReply,
} from '../../../tests/helpers/waiting-device';
import App from '../App';
import { markHomeStartPainted } from '../app-shell/after-home-paint';
import { resolveLayoutChatPlacement } from '../app-shell/project-layout-kind';
import { failedLazyBoundaries } from '../components/LazyBoundary';
import { ResponsiveDialogSurface } from '../components/ResponsiveDialogSurface';
import {
  type UpdateNotice,
  useOpenUpdatesRequest,
  useUpdateNotices,
} from '../components/updates/updatesEvents';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { AuthorityQueryProvider } from '../contexts/AuthorityQueryContext';
import { bannerStore } from '../contexts/banner-store';
import { openChatsStore } from '../contexts/open-chats-store';
import { MOBILE_MEDIA_QUERY } from '../hooks/useIsMobile';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';
import { useServerEventsListener } from '../hooks/useServerEventsListener';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { DEFAULT_DEVICE_REGION_ARRANGEMENT } from '../regions/region-model';
import type { NavigationView } from '../types';
import { flushHistoryTraversals } from './fixtures/history-traversals';

const serverEventsMount = vi.hoisted(() => vi.fn(() => null));
// Connection authority is exercised by station-connection-registry.test.tsx;
// these shell routing fixtures intentionally supply no query/credential graph.
vi.mock('../connections/StationConnectionsContext', () => ({
  StationConnectionsProvider: ({ children }: { children: ReactNode }) =>
    children,
}));
vi.mock('../hooks/ServerEventsMount', () => ({
  ServerEventsMount: serverEventsMount,
}));
// Outbox transport is qualified by its mounted controller suites. This shell
// routing fixture has no credential graph or QueryClient.
vi.mock('../hooks/OutboundQueueFlushMount', () => ({
  OutboundQueueFlushMount: () => null,
}));

vi.mock('../components/chat/DeferredTaskShapingHost', () => ({
  TaskShapingHost: () => null,
}));

vi.mock('../contexts/open-chats-store', () => ({
  openChatsStore: {
    focus: vi.fn(),
    registerNavigation: ({ focus }: any) => {
      openChatsStore.focus = focus;
      return vi.fn();
    },
  },
  useOpenChats: () => [],
}));

interface QueryState<T> {
  data?: T;
  isLoading?: boolean;
  /**
   * TanStack's "no answer yet", fetching or not. Left out, it reads as
   * settled: every fixture here that gives `data` is an answered query, and
   * `data: undefined` with it absent is a settled miss (the `/` routes).
   */
  isPending?: boolean;
  isError?: boolean;
  error?: unknown;
  errorUpdatedAt?: number;
  fetchStatus?: 'fetching' | 'paused' | 'idle';
}

interface ProjectFixture {
  slug: string;
  name?: string;
}

interface LayoutFixture {
  slug: string;
}

interface SelectedLayoutFixture {
  type?: string;
  config?: Record<string, unknown>;
  primary?: string;
  presentation?: string;
  catalogContribution?: {
    id: string;
    version: string;
    sourceIdentity: { id: string; kind: 'builtin' | 'local' | 'remote' };
    provenance: { origin: 'builtin' | 'plugin' | 'mcp'; pluginId?: string };
  };
}

/**
 * The layout record: `hooks.layout` as given, or a real query of
 * `layoutReads` where a test needs App and the routed view to be two readers
 * that learn the answer for themselves.
 */
const layoutReads: {
  client: QueryClient | null;
  read: (layoutSlug: string) => Promise<SelectedLayoutFixture>;
} = { client: null, read: () => new Promise(() => undefined) };
const idleClient = new QueryClient();
function useLayoutStub(projectSlug?: string, layoutSlug?: string) {
  const query = useQuery(
    {
      queryKey: ['layout', projectSlug, layoutSlug],
      queryFn: () => layoutReads.read(layoutSlug!),
      enabled: Boolean(layoutReads.client && layoutSlug),
      retry: false,
    },
    layoutReads.client ?? idleClient,
  );
  return layoutReads.client ? query : hooks.layout;
}

const {
  hooks,
  homeConnection,
  authenticatedFetch,
  connectionState,
  coreUpdateStatus,
  invalidateQueries,
  navigate,
  showSurface,
  setDockMode,
  setLayout,
  showToast,
  chatControllerAction,
  registerRegionSurfaceHost,
  unsubscribePushNotifications,
} = vi.hoisted(() => ({
  hooks: {
    chatWorkspace: false,
    chatPreviewLoading: false,
    projects: { data: [], isLoading: false, isError: false } as QueryState<
      ProjectFixture[]
    >,
    layouts: { data: [], isLoading: false, isError: false } as QueryState<
      LayoutFixture[]
    >,
    layout: {
      data: undefined,
      isLoading: false,
    } as QueryState<SelectedLayoutFixture>,
    navigation: {
      lastProject: null as string | null,
      lastProjectLayout: null as string | null,
      dockMode: 'bottom' as const,
    },
    // `null` is the legacy no-provider mount every other test in this file
    // uses. A test that needs App's region wiring supplies a stub instead.
    regionModel: null as Record<string, unknown> | null,
  },
  homeConnection: {
    apiBase: 'http://station.test',
    id: 'home-connection',
    environmentId: 'home-environment',
  },
  authenticatedFetch: vi.fn(),
  connectionState: {
    status: 'connected',
    reason: null as string | null,
    pendingApproval: null as null | {
      requestKind: 'direct' | 'code';
      matchNumber?: string;
      expiresAt: number;
      remainingMs: number;
    },
  },
  coreUpdateStatus: {
    data: undefined as
      | {
          updateAvailable: boolean;
          installKind?: 'source-checkout' | 'desktop-bundle' | 'unknown';
          applyMethod?: 'git-pull' | 'reinstall' | 'self-update';
          behind?: number;
          channel?: string;
        }
      | undefined,
  },
  invalidateQueries: vi.fn(),
  navigate: vi.fn(),
  showSurface: vi.fn(),
  setDockMode: vi.fn(),
  setLayout: vi.fn(),
  showToast: vi.fn(),
  chatControllerAction: vi.fn(),
  registerRegionSurfaceHost: vi.fn(() => () => undefined),
  unsubscribePushNotifications: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>().then(
    ({ OrchestrationSessionsContext, PERSISTED_QUERY_GC_TIME_MS }) => ({
      OrchestrationSessionsContext,
      PERSISTED_QUERY_GC_TIME_MS,
    }),
  )),
  authenticatedFetch,
  useSystemStatusForApiBaseQuery: () => ({
    data: undefined,
    error: null,
    isError: false,
    isLoading: false,
    isPending: false,
  }),
  useProjectsQuery: () => ({
    ...hooks.projects,
    isPending: hooks.projects.isPending ?? hooks.projects.isLoading,
  }),
  useProjectLayoutsQuery: () => ({
    ...hooks.layouts,
    isPending: hooks.layouts.isPending ?? hooks.layouts.isLoading,
  }),
  useProjectLayoutQuery: (projectSlug?: string, layoutSlug?: string) =>
    useLayoutStub(projectSlug, layoutSlug),
  useCoreUpdateStatusQuery: () => coreUpdateStatus,
  useQueryClient: () => ({ invalidateQueries }),
  DevicePairingRequiredError: class DevicePairingRequiredError extends Error {},
  unsubscribePushNotifications,
  fetchWebPushRegistration: async () => ({
    publicKey: 'AQAB',
    registration: {
      status: 'paired',
      fingerprint: createHash('sha256')
        .update(
          JSON.stringify([
            'https://push.test/home-subscription',
            'p-home',
            'a-home',
          ]),
        )
        .digest('hex'),
    },
  }),
  subscribePushNotifications: vi.fn(),
  // App raises OS alerts for blocking requests (#1912); this route's subject
  // is navigation, so an empty notification list keeps it silent.
  LIVE_NOTIFICATION_STATUSES: ['pending', 'delivered'],
  useNotificationsQuery: () => ({ data: [] }),
  // App reads Feature Previews for the chat workspace layout; none enabled
  // keeps this route on the default layout.
  useFeaturePreviewsQuery: () => ({
    data: hooks.chatPreviewLoading
      ? undefined
      : [{ id: 'chat-workspace', enabled: hooks.chatWorkspace }],
    isLoading: hooks.chatPreviewLoading,
  }),
  // The deferred overlays' troubleshooting host (#4470) reads these at module
  // load; a name missing here fails that lazy chunk into a second alert.
  useEngineConnectionsQuery: () => ({ data: [] }),
  usePrepareTroubleshootMutation: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));
// The SDK mock above covers the ROOT BARREL only. Query domains that ship as
// dedicated subpath exports (to keep them out of the entry bundle's hoisted
// graph) are separate module specifiers and are NOT covered by it — an
// unmocked one reaches real react-query and throws "No QueryClient set",
// which this route's deferred overlays render as a second role="alert" and
// which reads here as an unrelated query failure. Mock the subpath too.
vi.mock('@kontourai/station-sdk/resource-posture', () => ({
  useResourcePostureQuery: () => ({
    data: undefined,
    error: null,
    isError: false,
    isLoading: false,
    isPending: false,
  }),
}));
// `connectionFailureCopy` is deliberately the REAL implementation: the
// per-reason unavailable test below asserts the copy the user actually reads,
// so a stub would let App wire the reason to nothing and still pass
// (archive#3711).
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  connectionFailureCopy: (
    await importOriginal<typeof import('@kontourai/station-connect')>()
  ).connectionFailureCopy,
  useConnections: () => ({
    apiBase: homeConnection.apiBase,
    credentialAuthorityGeneration: () => 0,
    activeConnection: homeConnection,
  }),
  useConnectionStatus: () => ({
    status: connectionState.status,
    reason: connectionState.reason,
  }),
  // The same pending-request fact the header chip reads.
  usePendingPairingApproval: () => connectionState.pendingApproval,
}));
// The launch update check reads its connected-server context through real
// react-query (#2032), and this file renders App without a QueryClient. A
// settled remote-server context keeps the check on the browser-shell path the
// update banner test below exercises.
vi.mock('../hooks/useConnectedServerUpdateContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../hooks/useConnectedServerUpdateContext')
  >()),
  useConnectedServerUpdateContext: () => ({
    scopeKey: 'scope:station.test',
    apiBase: 'http://station.test',
    connectionName: 'station',
    reachability: 'connected',
    kind: 'remote-server',
    identity: null,
    identitySettled: true,
    identityReady: true,
    nativeObservationPending: false,
    claimedOwnerUnresolved: false,
    isCurrent: () => true,
  }),
}));

/**
 * A route chunk this file can hold open, so the navigation tests below can
 * observe what App's own `setCurrentView` does to a route that is not ready
 * yet. Only `schedule` suspends; every other route in this file renders
 * synchronously, so the `<Suspense>` wrapper added to the mock is transparent
 * to the tests that were here before it.
 */
const scheduleChunk = vi.hoisted(() => {
  const state = { arrived: false };
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = () => {
      state.arrived = true;
      resolve();
    };
  });
  return { state, promise, release: () => release() };
});

/**
 * A dialog the routed view can hold open, standing in for the first-run
 * chapter Home renders: the real `ResponsiveDialogSurface`, so its history
 * layer is registered exactly as a real view's would be.
 */
const routeDialog = vi.hoisted(() => ({ open: false }));

vi.mock('../app-shell/AppViewContent', () => ({
  AppViewContent: ({
    currentView,
    onNavigate,
    onShowHome,
    homeContinuation,
  }: {
    currentView: unknown;
    onNavigate: (view: unknown) => void;
    onShowHome: () => void;
    homeContinuation?: unknown;
  }) => (
    <>
      {/* Mirrors the real component's structure: the route body sits inside a
          Suspense boundary that AppViewContent owns, so whether a fallback
          replaces the departing body is decided by the PRIORITY of the update
          App dispatches — which is what the navigation-urgency tests read. */}
      <Suspense
        fallback={<div data-testid="route-pending-stub">route pending</div>}
      >
        <RouteBody currentView={currentView} />
      </Suspense>
      <ViewChat currentView={currentView} />
      <button type="button" onClick={() => onNavigate({ type: 'schedule' })}>
        Go to Schedule
      </button>
      {/* The real not-found view's "Go home" (`AppViewContent.test.tsx` pins
          that it calls `onShowHome`); this fixture reads what App hands it. */}
      <button type="button" onClick={onShowHome}>
        Go home
      </button>
      <div data-testid="home-continuation">
        {JSON.stringify(homeContinuation ?? null)}
      </div>
      {routeDialog.open && (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Route dialog"
          onClose={() => undefined}
        >
          <p>Open in the routed view</p>
        </ResponsiveDialogSurface>
      )}
    </>
  ),
}));

function RouteBody({ currentView }: { currentView: unknown }) {
  if (
    (currentView as { type?: string }).type === 'schedule' &&
    !scheduleChunk.state.arrived
  ) {
    throw scheduleChunk.promise;
  }
  return (
    <div data-testid="app-view-content">{JSON.stringify(currentView)}</div>
  );
}

/** The routed view's own Chat: a layout has one once its record says so. */
function ViewChat({ currentView }: { currentView: unknown }) {
  const view = currentView as {
    type: string;
    projectSlug?: string;
    layoutSlug?: string;
  };
  const layout = useLayoutStub(view.projectSlug, view.layoutSlug).data;
  const holdsChat =
    view.type === 'chats' ||
    (view.type === 'layout' &&
      Boolean(layout) &&
      resolveLayoutChatPlacement(layout) !== 'none');
  return holdsChat ? <ChatLayoutController /> : null;
}

/** Chat areas alive now, and the most there have been at one moment. */
const liveChats = { now: 0, most: 0 };
function useCountedChat() {
  useEffect(() => {
    liveChats.now += 1;
    liveChats.most = Math.max(liveChats.most, liveChats.now);
    return () => {
      liveChats.now -= 1;
    };
  }, []);
}

function ChatLayoutController() {
  useCountedChat();
  useEffect(() => {
    const unregister = openChatsStore.registerNavigation({
      focus: () => chatControllerAction('fullscreen:focus'),
    });
    const onNewChat = () => chatControllerAction('fullscreen:new');
    window.addEventListener('station:open-new-chat', onNewChat);
    return () => {
      unregister();
      window.removeEventListener('station:open-new-chat', onNewChat);
    };
  }, []);
  return <div data-testid="fullscreen-chat-controller" />;
}

function AmbientChatControllerStub() {
  useCountedChat();
  useEffect(() => {
    const unregister = openChatsStore.registerNavigation({
      focus: () => chatControllerAction('dock:focus'),
    });
    const onNewChat = () => chatControllerAction('dock:new');
    window.addEventListener('station:open-new-chat', onNewChat);
    return () => {
      unregister();
      window.removeEventListener('station:open-new-chat', onNewChat);
    };
  }, []);
  return <div data-testid="ambient-chat-controller" />;
}

// Chat reaches the dock two ways and both are stubbed to the same controller:
// the model-less `ChatDock` mount, and — since #2045 — as a pane of the
// region's host, which `RegionShells` renders through `renderAmbientChatPane`.
// Reads the QueryClient, which this file renders App without.
vi.mock('../components/StationEvidenceSource', () => ({
  StationEvidenceSource: () => null,
}));
vi.mock('../components/chat-dock/ChatDock', () => ({
  ChatDock: () => <AmbientChatControllerStub />,
  renderAmbientChatPane: () => <AmbientChatControllerStub />,
}));
// The region host itself is not this route's subject, and its dock chrome
// reads the registry off a real region model (`surfaces`), which this file's
// stub does not carry. Reduced to its one contract this file relies on:
// the host renders Chat's pane through the renderer it is handed, with the
// open dock's chrome that renderer reads.
let chatFile: { surfaceId: string } | null = null;
vi.mock('../contexts/ChatFileOrigin', () => ({
  useChatFileOrigin: () => chatFile,
}));
vi.mock('../workspace-panes/RegionPaneHost', async () => {
  const { useRegionModelOptional } = await import(
    '../contexts/RegionModelContext'
  );
  return {
    // Chat renders where the region (as the shells see it) holds Chat.
    RegionPaneHost: ({
      regionId,
      renderChatPane,
    }: {
      regionId: 'left' | 'right' | 'bottom';
      renderChatPane: (
        instance: undefined,
        onRequestAuth: undefined,
        shellChrome: { isDockOpen: boolean; isCollapsedDragPreview: boolean },
      ) => ReactNode;
    }) => {
      const model = useRegionModelOptional();
      if (model?.regions[regionId].occupant?.startsWith('file-preview:'))
        return (
          <div data-testid="chat-file-preview">
            {model.regions[regionId].occupant}
          </div>
        );
      return model?.regions[regionId].panes.includes('chat')
        ? renderChatPane(undefined, undefined, {
            isDockOpen: true,
            isCollapsedDragPreview: false,
          })
        : null;
    },
  };
});
vi.mock('../components/CommandPaletteHost', () => ({
  CommandPaletteHost: () => null,
}));
// The notification opener is a child of the deferred overlay boundary.
vi.mock('../components/notifications/NotificationStationOpener', () => ({
  NotificationStationOpener: () => (
    <div data-testid="deferred-overlays-mounted" />
  ),
}));
// #928 C2a: the Activity shell is what `main` renders when Activity occupies
// it. Stubbed: its content (the sessions surface) is not this route's
// subject; WHICH shell the outlet mounts, and with which region, is.
vi.mock('../components/header/Header', async () => {
  const { getHeaderBreadcrumb } = await import('../components/header/utils');
  return {
    Header: ({ currentView }: { currentView: NavigationView }) => (
      <header>
        Workspace toolbar
        <span>{getHeaderBreadcrumb(currentView)?.projectSlug}</span>
      </header>
    ),
  };
});
vi.mock('../components/notifications/ConnectionBannerSource', () => ({
  ConnectionBannerSource: () => null,
}));
vi.mock('../components/project-sidebar/ProjectSidebar', () => ({
  ProjectSidebar: () => <nav aria-label="Projects" />,
}));
vi.mock('../components/ShortcutsCheatsheet', () => ({
  ShortcutsCheatsheet: () => null,
}));
vi.mock('../components/voice/VoicePill', () => ({ VoicePill: () => null }));
// App renders inside `ActiveChatsProvider` in `main.tsx`, not here. The
// deferred overlays' troubleshooting host (#4470) launches chats through
// `useLaunchChat`, which needs that provider, so it is stubbed.
vi.mock('../hooks/useActiveChatSessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useActiveChatSessions')>()),
  useLaunchChat: () => vi.fn(),
}));
// Both hooks, because EnginesStep calls `useAgentsLoaded` and this route
// renders it. Spreading the real module instead would pull the real
// AgentsContext, which reaches the SDK and needs a second, larger mock —
// so this stays a bare factory and simply has to stay complete. That is
// the standing hazard: the next export added here fails in a file whose
// author never opened this one (archive#3112).
vi.mock('../contexts/AgentsContext', () => ({
  useAgent: () => null,
  useAgents: () => [],
  useAgentsLoaded: () => true,
}));
vi.mock('../contexts/ApiBaseContext', () => {
  const scope = {
    get apiBase() {
      return homeConnection.apiBase;
    },
    authorityKey: 'app-home-route:test-authority',
    isCurrent: () => true,
  };
  return {
    useApiBase: () => ({ apiBase: homeConnection.apiBase }),
    useHostRequestAuthorityScope: () => scope,
  };
});
vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => ({ defaultModel: 'codex-mini' }),
  useConfigActions: () => ({ updateConfig: vi.fn() }),
}));
vi.mock('../contexts/ModelsContext', () => ({ useModels: () => [] }));
vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({
    lastProject: hooks.navigation.lastProject,
    lastProjectLayout: hooks.navigation.lastProjectLayout,
    dockMode: hooks.navigation.dockMode,
    setLayout,
    setDockMode,
    navigate,
  });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});
vi.mock('../contexts/ProjectsContext', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../contexts/ProjectsContext')>();
  return {
    ...actual,
    ProjectsProvider: ({ children }: { children: ReactNode }) => (
      <>{children}</>
    ),
  };
});
// The stubs below describe an ARRANGEMENT; the registry is the real one,
// supplied here the way the provider supplies it, because `RegionShells`
// reads `surfaces` to decide which dock occupants get a host (#2045).
vi.mock('../contexts/RegionModelContext', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../contexts/RegionModelContext')>();
  const { REGION_SURFACE_REGISTRY } = await import('../regions/region-model');
  return {
    ...actual,
    // The provider's STATE is this file's stub; what a reader sees of it
    // still passes through the real suspension (`SuspendRegionSurfaces`), so
    // the Coding layout's suspended Chat is App's real behaviour here.
    useRegionModelOptional: () =>
      actual.useSuspendedRegionModel(
        (hooks.regionModel && {
          surfaces: REGION_SURFACE_REGISTRY,
          ...hooks.regionModel,
        }) as never,
      ),
  };
});
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast }),
}));
let exercisePushLifecycle = false;
vi.mock('../hooks/useFeatureSettings', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../hooks/useFeatureSettings')>();
  return {
    useFeatureSettings: () => {
      const feature = actual.useFeatureSettings();
      return exercisePushLifecycle
        ? feature
        : {
            settings: {
              voiceS2SEnabled: false,
              pushNotificationsEnabled: false,
            },
          };
    },
  };
});
vi.mock('../hooks/useKeyboardShortcut', () => ({
  useKeyboardShortcut: vi.fn(),
}));
vi.mock('../hooks/useServerEventsListener', () => ({
  useServerEventsListener: vi.fn(),
}));
vi.mock('../hooks/useQueryCacheReconnectSync', () => ({
  useQueryCacheReconnectSync: vi.fn(),
}));
vi.mock('../hooks/useOutboundQueueFlush', () => ({
  useOutboundQueueFlush: vi.fn(),
}));
vi.mock('../hooks/useTurnNotificationReads', () => ({
  useTurnNotificationReads: vi.fn(),
}));

function resetHooks() {
  hooks.chatWorkspace = false;
  hooks.chatPreviewLoading = false;
  hooks.projects = { data: [], isLoading: false, isError: false };
  hooks.layouts = { data: [], isLoading: false, isError: false };
  hooks.layout = { data: undefined, isLoading: false, isError: false };
  layoutReads.client = null;
  hooks.navigation = {
    lastProject: null,
    lastProjectLayout: null,
    dockMode: 'bottom',
  };
  hooks.regionModel = null;
  chatFile = null;
  routeDialog.open = false;
  registerRegionSurfaceHost.mockClear();
  coreUpdateStatus.data = undefined;
  window.history.replaceState({}, '', '/');
  invalidateQueries.mockClear();
  navigate.mockReset();
  showSurface.mockClear();
  setDockMode.mockClear();
  setLayout.mockClear();
  showToast.mockClear();
  chatControllerAction.mockClear();
  vi.mocked(useKeyboardShortcut).mockClear();
}

describe('App home route resolution', () => {
  beforeEach(() => {
    bannerStore.reset();
    resetHooks();
    connectionState.status = 'connected';
    connectionState.reason = null;
    authenticatedFetch.mockReset();
    exercisePushLifecycle = false;
    unsubscribePushNotifications.mockClear();
  });

  test('a waiting phone sees confirmation help instead of the failed workspace or first steps', async () => {
    const { status, body } = waitingDeviceReply;
    hooks.projects = {
      isLoading: false,
      isError: true,
      error: new StationHttpError(status, body.error, body),
    };
    const phone = (principalId?: string) => (
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'phone',
          observation: phoneObservation(principalId),
        }}
      >
        <App />
      </AuthorityPersistenceContext.Provider>
    );
    vi.stubGlobal('innerWidth', 390);
    try {
      const view = render(phone());
      expect(screen.queryByText("Couldn't load your workspace")).toBeNull();
      expect(
        await screen.findByText('This device isn’t set up as yours yet.'),
      ).toBeTruthy();
      expect(
        screen.getByText(
          'If this is your Station, confirm it on its computer in Manage Station › Devices with access. If you’re a guest, ask the owner to connect it.',
        ),
      ).toBeTruthy();
      expect(screen.queryByTestId('home-continuation')).toBeNull();
      expect(
        screen.queryByText(/New Project|Create your first|Choose an engine/i),
      ).toBeNull();
      hooks.projects = {
        data: [{ slug: 'notes' }],
        isLoading: false,
        isError: false,
      };
      view.rerender(phone());
      expect(screen.getByText(/isn’t set up as yours yet/)).toBeTruthy();
      view.rerender(phone('human:local:operator'));
      expect(screen.queryByText(/isn’t set up as yours yet/)).toBeNull();
      expect(screen.getByTestId('home-continuation').textContent).toContain(
        'notes',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('Home stays closed with confirmation help when the waiting probe fails to load', async () => {
    hooks.projects = { data: [{ slug: 'notes' }], isLoading: false };
    const failLoad = vi.fn(async () => {
      throw new Error('Waiting probe unavailable');
    });
    vi.doMock('../contexts/waitingDeviceProbe', failLoad);
    const client = new QueryClient();
    try {
      render(
        <QueryClientProvider client={client}>
          <AuthorityQueryProvider
            localUiApiBase="http://local.test"
            fetchObservation={async () => phoneObservation()}
          >
            <App />
          </AuthorityQueryProvider>
        </QueryClientProvider>,
      );
      await waitFor(() => expect(failLoad).toHaveBeenCalled());
      await act(async () => vi.dynamicImportSettled());
      expect(
        await screen.findByText('This device isn’t set up as yours yet.'),
      ).toBeTruthy();
      expect(screen.queryByTestId('home-continuation')).toBeNull();
    } finally {
      vi.doUnmock('../contexts/waitingDeviceProbe');
      client.clear();
    }
  });

  test('starts the app-wide event subscription after its startup boundary loads', async () => {
    vi.mocked(useServerEventsListener).mockClear();
    serverEventsMount.mockClear();
    render(<App />);
    await waitFor(() => expect(serverEventsMount).toHaveBeenCalled());
    expect(useServerEventsListener).toHaveBeenCalled();
    expect(
      vi.mocked(useServerEventsListener).mock.invocationCallOrder[0],
    ).toBeLessThan(serverEventsMount.mock.invocationCallOrder[0]!);
  });

  test('asks again by itself for an event transport that did not arrive, and says nothing', async () => {
    serverEventsMount.mockClear();
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('chunk unavailable'))
      .mockResolvedValue({ default: serverEventsMount });
    render(<App loadServerEvents={load} />);
    await waitFor(() => expect(failedLazyBoundaries.size).toBe(1));
    expect(
      screen.queryByText("Couldn't load this part of Station."),
    ).toBeNull();
    expect(serverEventsMount).not.toHaveBeenCalled();
    // The network is back: what is missing is asked for at once.
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(serverEventsMount).toHaveBeenCalled());
    // Lost, then fetched to see that it is there, then mounted.
    expect(load).toHaveBeenCalledTimes(3);
  });

  test('resetting device defaults stops browser push while Home owns the route without prompting for permission', async () => {
    exercisePushLifecycle = true;
    const previous = deviceSettingsStore.get('featureSettings');
    const workerDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'serviceWorker',
    );
    const pushDescriptor = Object.getOwnPropertyDescriptor(
      window,
      'PushManager',
    );
    const notificationDescriptor = Object.getOwnPropertyDescriptor(
      window,
      'Notification',
    );
    const subscription = {
      endpoint: 'https://push.test/home-subscription',
      toJSON: () => ({
        endpoint: 'https://push.test/home-subscription',
        keys: { p256dh: 'p-home', auth: 'a-home' },
      }),
      options: {
        userVisibleOnly: true,
        applicationServerKey: new Uint8Array([1, 0, 1]).buffer,
      },
      unsubscribe: vi.fn(async () => {
        current = null;
        return true;
      }),
    };
    let current: typeof subscription | null = subscription;
    const registration = {
      pushManager: { getSubscription: async () => current },
    };
    const cryptoDescriptor = Object.getOwnPropertyDescriptor(window, 'crypto');
    Object.defineProperty(window, 'crypto', {
      configurable: true,
      value: webcrypto,
    });
    const requestPermission = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: async () => registration,
        getRegistration: async () => registration,
      },
    });
    Object.defineProperty(window, 'PushManager', {
      configurable: true,
      value: class PushManager {},
    });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'granted', requestPermission },
    });
    deviceSettingsStore.set('featureSettings', {
      ...previous,
      pushNotificationsEnabled: true,
    });
    const mounted = render(<App />);
    try {
      expect(screen.getByTestId('app-view-content').textContent).toBe(
        '{"type":"home"}',
      );
      await act(async () => deviceSettingsStore.resetMany(['featureSettings']));
      await waitFor(() =>
        expect(subscription.unsubscribe).toHaveBeenCalledOnce(),
      );
      await waitFor(() =>
        expect(unsubscribePushNotifications).toHaveBeenCalledWith(
          subscription.endpoint,
          homeConnection.apiBase,
          {
            requestScope: expect.objectContaining({
              authorityKey: 'app-home-route:test-authority',
            }),
          },
        ),
      );
      expect(requestPermission).not.toHaveBeenCalled();
    } finally {
      mounted.unmount();
      deviceSettingsStore.set('featureSettings', previous);
      exercisePushLifecycle = false;
      for (const [target, key, descriptor] of [
        [navigator, 'serviceWorker', workerDescriptor],
        [window, 'PushManager', pushDescriptor],
        [window, 'Notification', notificationDescriptor],
        [window, 'crypto', cryptoDescriptor],
      ] as const) {
        if (descriptor) Object.defineProperty(target, key, descriptor);
        else Reflect.deleteProperty(target, key);
      }
    }
  });

  test('loads the launch update checker once Home has painted and publishes a server review notice', async () => {
    coreUpdateStatus.data = {
      updateAvailable: true,
      installKind: 'source-checkout',
      applyMethod: 'git-pull',
      behind: 3,
    };

    let notices: readonly UpdateNotice[] = [];
    let request: ReturnType<typeof useOpenUpdatesRequest>;
    function UpdatesObserver() {
      notices = useUpdateNotices();
      request = useOpenUpdatesRequest();
      return null;
    }
    render(
      <>
        <App />
        <UpdatesObserver />
      </>,
    );
    // The check is startup work Home's first view does not wait for: nothing
    // loads or publishes before Home's composer paints.
    await act(async () => {
      await vi.dynamicImportSettled();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(notices).toEqual([]);
    act(() => markHomeStartPainted());
    await waitFor(() =>
      expect(notices).toContainEqual(
        expect.objectContaining({
          target: 'server',
          message:
            'Server checkout is 3 commits behind its configured upstream.',
          // The Updates server section states the comparison itself.
          summaryOnly: true,
        }),
      ),
    );
    expect(
      notices.find((notice) => notice.id === 'launch-update')!.onAction,
    ).toBeUndefined();
    expect(request!.pending).toBe(false);
  });

  test.each(['projects', 'layouts'] as const)(
    'keeps Home pending while the %s cache is restoring without a fetch',
    async (query) => {
      hooks.projects = {
        data: [{ slug: 'dev' }],
        isLoading: false,
        isPending: false,
      };
      hooks.layouts = {
        data: [{ slug: 'code' }],
        isLoading: false,
        isPending: false,
      };
      hooks[query] = {
        data: undefined,
        isLoading: false,
        isPending: true,
        fetchStatus: 'idle',
      };
      const { rerender } = render(<App />);
      await act(async () => undefined);
      expect(
        screen.getByRole('status', { name: /loading your workspace/i }),
      ).toBeTruthy();
      expect(screen.queryByTestId('app-view-content')).toBeNull();
      hooks[query] =
        query === 'projects'
          ? { data: [{ slug: 'dev' }], isPending: false }
          : { data: [{ slug: 'code' }], isPending: false };
      await act(async () => rerender(<App />));
      expect(screen.getByTestId('app-view-content').textContent).toBe(
        '{"type":"home"}',
      );
    },
  );

  test('a native pane pop-out renders its route without the main workspace chrome', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {
        metadata: {
          currentWindow: {
            label:
              'workspace-pane-pop-out-8b094e38-b8b0-4148-a44e-a660159e740a',
          },
        },
      },
    });
    window.history.replaceState(
      {},
      '',
      '/projects/dev/panes/files/workspace-files',
    );
    try {
      render(<App />);
      await act(async () => undefined);
      expect(screen.queryByRole('navigation', { name: 'Projects' })).toBeNull();
      expect(screen.queryByText('Workspace toolbar')).toBeNull();
      expect(screen.getByRole('main')).toBeTruthy();
      expect(screen.getByTestId('app-view-content')).toBeTruthy();
      expect(screen.queryByTestId('ambient-chat-controller')).toBeNull();
      await act(async () => {
        window.history.pushState({}, '', '/?surface=activity&session=result');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      expect(screen.getByRole('navigation', { name: 'Projects' })).toBeTruthy();
      expect(screen.getByText('Workspace toolbar')).toBeTruthy();
      expect(screen.getByTestId('ambient-chat-controller')).toBeTruthy();
      await act(async () => {
        window.history.replaceState(
          {},
          '',
          '/projects/dev/panes/files/workspace-files',
        );
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      expect(screen.queryByRole('navigation', { name: 'Projects' })).toBeNull();
      expect(screen.queryByTestId('ambient-chat-controller')).toBeNull();
    } finally {
      Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    }
  });

  test('renders pending root route without exposing stale restore state, then settles on Home without redirecting', async () => {
    hooks.navigation.lastProject = 'ghost-project';
    hooks.navigation.lastProjectLayout = 'ghost-layout';
    hooks.projects = { data: [], isLoading: true, isError: false };

    const { rerender } = render(<App />);
    await act(async () => undefined);

    expect(
      screen.getByRole('status', { name: /loading your workspace/i }),
    ).toBeTruthy();
    expect(screen.queryByTestId('app-view-content')).toBeNull();

    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    hooks.layouts = {
      data: [{ slug: 'code' }],
      isLoading: false,
      isError: false,
    };
    await act(async () => rerender(<App />));

    expect(screen.getByTestId('app-view-content').textContent).toBe(
      '{"type":"home"}',
    );
    expect(screen.getByTestId('app-view-content').textContent).not.toContain(
      'ghost-project',
    );
    expect(setLayout).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  /**
   * #2414. Creating the first project re-enters `pending` while that
   * project's layouts load. Home had already rendered, so swapping it for the
   * skeleton unmounted it — and the first-run chapter open inside it — for
   * that moment. Node identity is what shows it stayed mounted.
   */
  test('Home stays mounted while the first project’s layouts load, and offers the continuation once they arrive', async () => {
    const { rerender } = render(<App />);
    await act(async () => undefined);
    const home = screen.getByTestId('app-view-content');
    expect(home.textContent).toBe('{"type":"home"}');

    hooks.projects = {
      data: [{ slug: 'first' }],
      isLoading: false,
      isError: false,
    };
    hooks.layouts = { data: undefined, isLoading: true, isError: false };
    await act(async () => rerender(<App />));

    expect(
      screen.queryByRole('status', { name: /loading your workspace/i }),
    ).toBeNull();
    expect(screen.getByTestId('app-view-content')).toBe(home);
    // What `pending` withholds is the continuation, and it withholds it.
    expect(screen.getByTestId('home-continuation').textContent).toBe('null');

    hooks.layouts = {
      data: [{ slug: 'code' }],
      isLoading: false,
      isError: false,
    };
    await act(async () => rerender(<App />));

    expect(screen.getByTestId('app-view-content')).toBe(home);
    expect(
      JSON.parse(screen.getByTestId('home-continuation').textContent ?? ''),
    ).toEqual({ type: 'layout', projectSlug: 'first', layoutSlug: 'code' });
    expect(setLayout).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  test('switching to another Station while its projects load shows the skeleton, not the previous Station’s Home', async () => {
    const { rerender } = render(<App />);
    await act(async () => undefined);
    expect(screen.getByTestId('app-view-content').textContent).toBe(
      '{"type":"home"}',
    );

    homeConnection.apiBase = 'http://other-station.test';
    try {
      hooks.projects = { data: undefined, isLoading: true, isError: false };
      await act(async () => rerender(<App />));
      expect(
        screen.getByRole('status', { name: /loading your workspace/i }),
      ).toBeTruthy();
      expect(screen.queryByTestId('app-view-content')).toBeNull();
    } finally {
      homeConnection.apiBase = 'http://station.test';
    }
  });

  /**
   * #2414, the other half. The outlet still swaps the routed view for other
   * states of `/` (here: the host became unavailable), and a dialog open in
   * that view goes down with it. App wraps the view in the boundary that tells
   * the dialog its view was removed rather than that it was closed, so its
   * cleanup must not travel history — the traversal that, in a browser,
   * cancelled a navigation started in that window. jsdom cannot show the
   * cancellation, so this observes the traversal itself as a popstate.
   */
  test('a dialog in the routed view starts no history traversal when the outlet swaps the view away', async () => {
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    hooks.layouts = {
      data: [{ slug: 'code' }],
      isLoading: false,
      isError: false,
    };
    routeDialog.open = true;
    const { rerender } = render(<App />);
    await waitFor(() =>
      expect(window.history.state?.__stationDialog).toBeTruthy(),
    );
    expect(screen.getByRole('dialog', { name: 'Route dialog' })).toBeTruthy();

    const landed: string[] = [];
    const onPopState = () => landed.push(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    try {
      connectionState.status = 'error';
      hooks.projects = { data: [], isLoading: false, isError: true };
      await act(async () => rerender(<App />));
      expect(
        await screen.findByText('This Station is unavailable right now'),
      ).toBeTruthy();
      expect(screen.queryByRole('dialog', { name: 'Route dialog' })).toBeNull();

      // jsdom runs a traversal as two chained 0ms tasks; these are task
      // turns that let one land, not a wait for time to pass.
      await flushHistoryTraversals();
      expect(landed).toEqual([]);
      expect(window.location.pathname).toBe('/');
    } finally {
      window.removeEventListener('popstate', onPopState);
    }
  });

  test('retrying a first-project layouts error invalidates projects and layout query keys', async () => {
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    hooks.layouts = { data: [], isLoading: false, isError: true };

    render(<App />);
    await act(async () => undefined);

    expect(screen.getByRole('alert').textContent).toContain(
      "Couldn't load your workspace",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(invalidateQueries).toHaveBeenNthCalledWith(1, {
      queryKey: ['projects'],
    });
    expect(invalidateQueries).toHaveBeenNthCalledWith(2, {
      queryKey: ['projects', 'dev', 'layouts'],
    });
  });

  // archive#3711: the old state here claimed "offline" for EVERY
  // non-connected status — an auth rejection against a reachable Station
  // became a false device-network claim. With no reason yet derived, the copy
  // claims nothing beyond unavailability; with a typed reason, it renders
  // that reason's own actionable copy (#3297).
  test('does not claim it is retrying a Station when no address exists', async () => {
    connectionState.status = 'error';
    connectionState.reason = 'network-unreachable';
    hooks.projects = { data: [], isLoading: false, isError: true };
    homeConnection.apiBase = '';
    try {
      render(<App />);
      await act(async () => undefined);
      expect(
        screen.getByText('Connect to a Station to get started'),
      ).toBeTruthy();
      expect(screen.queryByText(/Trying again shortly/)).toBeNull();
      expect(screen.queryByText(/connection to \./)).toBeNull();
    } finally {
      homeConnection.apiBase = 'http://station.test';
    }
  });

  test('renders an in-place unavailable workspace state without an impossible retry', async () => {
    connectionState.status = 'error';
    hooks.projects = { data: [], isLoading: false, isError: true };

    render(<App />);
    await act(async () => undefined);

    expect(
      await screen.findByText('This Station is unavailable right now'),
    ).toBeTruthy();
    // The word the old state asserted must be gone: nothing here observed a
    // device network state.
    expect(screen.queryByText(/offline/i)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  // The reason-threading is caller wiring App.tsx owns (the resolver unit
  // tests cannot see it): replacing `connectionFailureReason` with null at
  // the resolveHomeSurface call site must redden THIS test.
  test('renders the per-reason copy when the connection layer has a verdict', async () => {
    connectionState.status = 'error';
    connectionState.reason = 'authentication-failed';
    hooks.projects = { data: [], isLoading: false, isError: true };

    render(<App />);
    await act(async () => undefined);

    // connectionFailureCopy('authentication-failed', host): the summary names
    // the host and the refusal; the action names re-pairing. Assert the
    // distinctive fragments rather than the full sentence so copy edits in
    // the connect package don't false-fail this wiring test.
    expect(await screen.findByText(/isn't accepting this device/)).toBeTruthy();
    expect(screen.queryByText(/offline/i)).toBeNull();
  });

  // Field report: the header read "Awaiting approval" while this card read
  // "isn't accepting this device" — every probe 401s until approval. Both now
  // derive from the one pending-request fact.
  test('a pending access request reads as waiting, not as a refusal', async () => {
    connectionState.status = 'error';
    connectionState.reason = 'authentication-failed';
    connectionState.pendingApproval = {
      requestKind: 'direct',
      matchNumber: '482913',
      expiresAt: Date.now() + 120_000,
      remainingMs: 120_000,
    };
    hooks.projects = { data: [], isLoading: false, isError: true };
    try {
      render(<App />);
      await act(async () => undefined);

      expect(
        await screen.findByText(
          /^Waiting for approval on .* Your number is 482 913\./,
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/isn't accepting this device/)).toBeNull();
    } finally {
      connectionState.pendingApproval = null;
    }
  });

  // #928 slice C: App's `navigateToView` no longer intercepts an `activity`
  // view — the union has no such member. The producers that used to mint it
  // (Home's "View Activity", "Open Activity" and continue-work seams) call
  // `showSurface` themselves, and `HomeView.test.tsx` asserts that directly
  // against the real Home render rather than through a fixture button here.

  test('/?project=<name> pre-selects the matching project via setLayout, overriding lastProject, and strips the param', () => {
    // A persisted lastProject would normally win; the deep-link must override it.
    hooks.navigation.lastProject = 'persisted';
    hooks.navigation.lastProjectLayout = 'persisted-layout';
    hooks.projects = {
      data: [{ slug: 'persisted' }, { slug: 'target-slug', name: 'Target' }],
      isLoading: false,
      isError: false,
    };
    hooks.layouts = {
      data: [{ slug: 'code' }],
      isLoading: false,
      isError: false,
    };
    // Match by display name to prove slug/name matching (navigation uses slug).
    window.history.replaceState({}, '', '/?project=Target');

    render(<App />);

    expect(setLayout).toHaveBeenCalledWith('target-slug', 'code');
    expect(window.location.search).toBe('');
  });

  test('/?project=<name> falls back to auto-select when nothing matches, without erroring, and consumes the param', () => {
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    hooks.layouts = {
      data: [{ slug: 'code' }],
      isLoading: false,
      isError: false,
    };
    window.history.replaceState({}, '', '/?project=ghost-project');

    render(<App />);

    // No project matched: the deep-link applies nothing and the normal Home
    // route renders (the first-project continuation), never a navigation.
    expect(setLayout).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('app-view-content').textContent).toBe(
      '{"type":"home"}',
    );
    expect(window.location.search).toBe('');
  });

  test('a Chats deep link takes over the centre only while its preview is enabled', async () => {
    window.history.replaceState({}, '', '/chats/conv%3Aone');
    hooks.chatPreviewLoading = true;
    const view = render(<App />);
    expect(
      screen.getByRole('status', { name: 'Loading your workspace' }),
    ).toBeTruthy();
    expect(screen.queryByTestId('app-view-content')).toBeNull();
    expect(screen.queryByTestId('ambient-chat-controller')).toBeNull();

    hooks.chatPreviewLoading = false;
    view.rerender(<App />);
    expect(await screen.findByTestId('ambient-chat-controller')).toBeTruthy();
    expect(screen.getByTestId('app-view-content').textContent).toContain(
      'not-found',
    );
    expect(screen.queryByTestId('fullscreen-chat-controller')).toBeNull();

    hooks.chatWorkspace = true;
    view.rerender(<App />);
    expect(
      await screen.findByTestId('fullscreen-chat-controller'),
    ).toBeTruthy();
    expect(screen.queryByTestId('ambient-chat-controller')).toBeNull();
    expect(screen.getByTestId('app-view-content').textContent).toBe(
      JSON.stringify({ type: 'chats', chatId: 'conv:one' }),
    );
    expect(screen.getByText('Workspace toolbar')).toBeTruthy();
    await act(async () => {
      window.history.pushState({}, '', '/chats');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByTestId('app-view-content').textContent).toBe(
      JSON.stringify({ type: 'chats' }),
    );
  });

  test.each([false, true])(
    'old Coding opens the supported chat workspace with the preview set to %s',
    async (enabled) => {
      window.history.replaceState(
        {},
        '',
        '/projects/demo/layouts/coding/files',
      );
      hooks.chatWorkspace = enabled;
      render(<App />);
      if (enabled) {
        expect(
          await screen.findByTestId('fullscreen-chat-controller'),
        ).toBeTruthy();
        expect(window.location.search).toBe('?project=demo');
        expect(navigate).not.toHaveBeenCalled();
      } else {
        expect(navigate).toHaveBeenCalledWith(
          '/projects/demo',
          { dock: 'open', maximize: null },
          { replace: true },
        );
        expect(
          within(screen.getByText('Workspace toolbar')).getByText('demo'),
        ).toBeTruthy();
        expect(screen.queryByTestId('app-view-content')).toBeNull();
      }
    },
  );

  test('an old Coding deep link opens its selected chat in the Project dock with the preview off', () => {
    window.history.replaceState(
      {},
      '',
      '/projects/demo/layouts/coding?chat=conv-1',
    );
    hooks.chatWorkspace = false;

    render(<App />);

    expect(navigate).toHaveBeenCalledWith(
      '/projects/demo',
      { chat: 'conv-1', dock: 'open', maximize: null },
      { replace: true },
    );
  });

  test('scoped Chats cannot redirect out of Projects', async () => {
    window.history.replaceState({}, '', '/chats?project=%2e%2e');
    hooks.chatWorkspace = false;
    render(<App />);

    expect((await screen.findByTestId('app-view-content')).textContent).toBe(
      JSON.stringify({ type: 'not-found', path: '/chats' }),
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  test('loads a legacy stats deep link on the Usage tab with Chat workspace off', async () => {
    window.history.replaceState({}, '', '/stats?chat=conv%3Aone#message-1');
    hooks.chatPreviewLoading = false;
    hooks.chatWorkspace = false;
    render(<App />);
    expect(
      await screen.findByTestId('fullscreen-chat-controller'),
    ).toBeTruthy();
    expect(screen.getByTestId('app-view-content').textContent).toBe(
      JSON.stringify({ type: 'chats', usage: true, chatId: 'conv:one' }),
    );
    expect(window.location.pathname).toBe('/usage');
    expect(window.location.search).toBe('?chat=conv%3Aone');
    expect(window.location.hash).toBe('#message-1');
    expect(screen.queryByTestId('ambient-chat-controller')).toBeNull();
  });

  test('mounts one chat event owner for a full-screen chat layout', async () => {
    window.history.replaceState({}, '', '/projects/demo/layouts/chat');
    hooks.layout = { data: { type: 'chat' }, isLoading: false };

    render(<App />);
    await act(async () => undefined);

    expect(screen.getByTestId('fullscreen-chat-controller')).toBeTruthy();
    expect(screen.queryByTestId('ambient-chat-controller')).toBeNull();

    openChatsStore.focus({ sessionId: 'fixture' });
    window.dispatchEvent(new CustomEvent('station:open-new-chat'));

    expect(chatControllerAction).toHaveBeenCalledTimes(2);
    expect(chatControllerAction).toHaveBeenNthCalledWith(1, 'fullscreen:focus');
    expect(chatControllerAction).toHaveBeenNthCalledWith(2, 'fullscreen:new');
  });

  /**
   * #928. `RegionShells` registers for general commands only while
   * `showAmbientChatDock` holds. That suppression
   * is why `showSurface` alone could not reveal anything from a Chat
   * workspace layout, so the host's own registration — what `useShowSurface`
   * reads to decide between commanding the model and navigating — is asserted
   * against App's real gate rather than against a restatement of it.
   */
  const regionModelStub = () => ({
    regions: DEFAULT_DEVICE_REGION_ARRANGEMENT,
    lastShownRegion: 'bottom',
    registerRegionSurfaceHost,
    placeSurface: vi.fn(),
  });

  test('full Chats shows the requested file beside its one conversation', async () => {
    window.history.replaceState({}, '', '/chats/repair');
    hooks.chatWorkspace = true;
    const surfaceId = 'file-preview:0123456789abcdef0123456789abcdef';
    hooks.regionModel = {
      ...regionModelStub(),
      lastShownRegion: 'right',
      regions: {
        ...DEFAULT_DEVICE_REGION_ARRANGEMENT,
        right: {
          visible: true,
          size: 400,
          panes: [surfaceId],
          occupant: surfaceId,
          maximized: false,
        },
      },
    };
    const view = render(<App />);
    expect(
      await screen.findByTestId('fullscreen-chat-controller'),
    ).toBeTruthy();
    expect(screen.queryByTestId('chat-file-preview')).toBeNull();
    chatFile = { surfaceId };
    view.rerender(<App />);
    expect((await screen.findByTestId('chat-file-preview')).textContent).toBe(
      surfaceId,
    );
    expect(screen.getByTestId('fullscreen-chat-controller')).toBeTruthy();
    expect(screen.queryByTestId('ambient-chat-controller')).toBeNull();
    expect(registerRegionSurfaceHost).not.toHaveBeenCalled();
  });

  /**
   * #1385 review: the mobile full-screen predicate reads the shell a coarse
   * device RENDERS — the folded dock region (`foldedDockRegion`, the same
   * expression `RegionShells` mounts by) — whatever its occupant, matching
   * its own docblock ("any occupant, not just Chat"). Navigation's flags are
   * absent from this file's mock, so a predicate reading them cannot pass
   * these; one reading Chat's region alone cannot pass the Activity case.
   */
  describe('the mobile full-screen dock follows the rendered shell (#1385)', () => {
    const MOBILE_MEDIA_QUERY =
      '(max-width: 768px), (max-height: 540px) and (pointer: coarse)';
    const appMain = () => document.querySelector('.app__main');
    const fullscreenClass = 'app__main--mobile-dock-fullscreen';

    function installMobileViewport() {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === MOBILE_MEDIA_QUERY,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }));
    }

    test.each([
      {
        name: 'Activity maximized as the folded occupant',
        regions: {
          ...DEFAULT_DEVICE_REGION_ARRANGEMENT,
          right: {
            visible: true,
            size: 400,
            panes: ['activity'],
            occupant: 'activity',
            maximized: true,
          },
        },
        lastShownRegion: 'right' as const,
        fullscreen: true,
      },
      {
        name: 'Chat maximized as the folded occupant (unchanged behaviour)',
        regions: {
          ...DEFAULT_DEVICE_REGION_ARRANGEMENT,
          bottom: {
            visible: true,
            size: 320,
            panes: ['chat'],
            occupant: 'chat',
            maximized: true,
          },
        },
        lastShownRegion: 'bottom' as const,
        fullscreen: true,
      },
      {
        name: 'Activity shown but not maximized',
        regions: {
          ...DEFAULT_DEVICE_REGION_ARRANGEMENT,
          right: {
            visible: true,
            size: 400,
            panes: ['activity'],
            occupant: 'activity',
            maximized: false,
          },
        },
        lastShownRegion: 'right' as const,
        fullscreen: false,
      },
    ])('$name', async ({ regions, lastShownRegion, fullscreen }) => {
      installMobileViewport();
      try {
        hooks.regionModel = {
          ...regionModelStub(),
          regions,
          lastShownRegion,
        };

        render(<App />);
        await act(async () => undefined);

        expect(appMain()).not.toBeNull();
        expect(appMain()?.classList.contains(fullscreenClass)).toBe(fullscreen);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  test('registers a region surface host on Home', async () => {
    hooks.regionModel = regionModelStub();

    render(<App />);
    await act(async () => undefined);

    expect(registerRegionSurfaceHost).toHaveBeenCalled();
  });

  test('the deferred overlays chunk renders on Home without a load error', async () => {
    hooks.regionModel = regionModelStub();

    render(<App />);

    // Waiting for the chunk makes this independent of how fast the dynamic
    // import settles: an overlay that reads a hook the mocks above lack
    // fails the whole chunk into its boundary, and the marker never renders.
    await screen.findByTestId('deferred-overlays-mounted');
    expect(document.querySelector('.lazy-boundary__error')).toBeNull();
  });

  /**
   * #928 C2a: `/` renders the `main` region's occupant, and with the default
   * arrangement (Home in `main`) that is the Home route. What these prove is
   * the outlet's STRUCTURE under the region model — the route body is the
   * direct child of `main#station-main > .content-view`, with no shell
   * wrapper around it, and each of the Home route's four states still
   * reaches `/`. They do not compare against the pre-C2a tree: that tree is
   * gone from this branch, so "identical to base" is a claim only a
   * cross-tree capture could make. The no-model mount is asserted against
   * the same structure, which is what "the shell adds nothing" reduces to.
   *
   * `HomeView`'s own root (`section.home-view`) is inside the mocked
   * `AppViewContent` here and is pinned by `HomeView.test.tsx`.
   */
  const outlet = () =>
    document.querySelector('main#station-main > .content-view');

  test('the default arrangement renders the Home route body as the direct child of the outlet', async () => {
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    hooks.layouts = {
      data: [{ slug: 'code' }],
      isLoading: false,
      isError: false,
    };
    expect(DEFAULT_DEVICE_REGION_ARRANGEMENT.main.occupant).toBe('home');

    for (const regionModel of [null, regionModelStub()]) {
      hooks.regionModel = regionModel;
      const rendered = render(<App />);
      await act(async () => undefined);

      const content = outlet();
      expect(content).not.toBeNull();
      // The mocked `AppViewContent` renders two siblings (the route body and
      // its navigation fixture button); the route body comes first, with no
      // element between the outlet and it.
      const body = screen.getByTestId('app-view-content');
      expect(body.parentElement).toBe(content);
      expect(content?.firstElementChild).toBe(body);
      expect(body.textContent).toBe('{"type":"home"}');
      expect(screen.queryByTestId('activity-region-shell')).toBeNull();
      expect(navigate).not.toHaveBeenCalled();
      rendered.unmount();
    }
  });

  test('the pending skeleton renders at / under the default arrangement', async () => {
    hooks.projects = { data: [], isLoading: true, isError: false };
    hooks.regionModel = regionModelStub();

    render(<App />);
    await act(async () => undefined);

    const status = screen.getByRole('status', {
      name: /loading your workspace/i,
    });
    expect(status.closest('main#station-main > .content-view')).toBe(outlet());
    expect(screen.queryByTestId('app-view-content')).toBeNull();
  });

  test('the host-unavailable state renders at / under the default arrangement', async () => {
    connectionState.status = 'error';
    hooks.projects = { data: [], isLoading: false, isError: true };
    hooks.regionModel = regionModelStub();

    render(<App />);
    await act(async () => undefined);

    const unavailable = await screen.findByText(
      'This Station is unavailable right now',
    );
    expect(unavailable.closest('main#station-main > .content-view')).toBe(
      outlet(),
    );
    expect(screen.queryByTestId('app-view-content')).toBeNull();
  });

  test('the error state renders at / under the default arrangement', async () => {
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    hooks.layouts = { data: [], isLoading: false, isError: true };
    hooks.regionModel = regionModelStub();

    render(<App />);
    await act(async () => undefined);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain("Couldn't load your workspace");
    // One shared Retry, drawn by the family: not a hand-built button.
    expect(
      within(alert).getByRole('button', { name: 'Retry' }).className,
    ).toContain('button');
    expect(alert.closest('main#station-main > .content-view')).toBe(outlet());
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['projects'] });
  });

  test('a retired Activity occupant in main renders Home', async () => {
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    hooks.regionModel = {
      ...regionModelStub(),
      regions: {
        ...DEFAULT_DEVICE_REGION_ARRANGEMENT,
        main: {
          visible: true,
          size: 0,
          panes: ['activity'],
          occupant: 'activity',
        },
      },
    };

    render(<App />);
    await act(async () => undefined);

    const body = await screen.findByTestId('app-view-content');
    expect(body.closest('main#station-main')).not.toBeNull();
  });

  test('a main occupant with no registered shell (a retired id) renders Home, not a blank outlet', async () => {
    // Orchestrator fault injection on the C2a branch: replacing the
    // `MainRegionSurface` fallback with `() => null` stayed green, so the
    // stale-id branch had no test. A persisted arrangement (slice D) can
    // name a surface a later build no longer registers; the outlet must
    // fall back to Home rather than render nothing.
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    hooks.regionModel = {
      ...regionModelStub(),
      regions: {
        ...DEFAULT_DEVICE_REGION_ARRANGEMENT,
        main: {
          visible: true,
          size: 0,
          panes: ['retired-surface'],
          occupant: 'retired-surface',
        },
      },
    };

    render(<App />);
    await act(async () => undefined);

    const body = await screen.findByTestId('app-view-content');
    expect(body.closest('main#station-main')).not.toBeNull();
    expect(screen.queryByTestId('activity-region-shell')).toBeNull();
  });

  test('a routed view renders on another route while main keeps its occupant', async () => {
    window.history.replaceState({}, '', '/apps/library');
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    const stub = {
      ...regionModelStub(),
      setRegion: vi.fn(),
      regions: {
        ...DEFAULT_DEVICE_REGION_ARRANGEMENT,
        main: {
          visible: true,
          size: 0,
          panes: ['activity'],
          occupant: 'activity',
        },
      },
    };
    hooks.regionModel = stub;

    render(<App />);
    await act(async () => undefined);

    expect(screen.getByTestId('app-view-content').textContent).toBe(
      '{"type":"apps","tab":"library"}',
    );
    expect(screen.queryByTestId('activity-region-shell')).toBeNull();
    // Ignored, not cleared: App writes nothing to the model on a route change.
    expect(stub.placeSurface).not.toHaveBeenCalled();
    expect(stub.setRegion).not.toHaveBeenCalled();
    expect(stub.regions.main.occupant).toBe('activity');

    // Coming back to `/` shows the kept occupant.
    await act(async () => {
      window.history.pushState({}, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await screen.findByTestId('app-view-content')).toBeTruthy();
  });

  /**
   * #1523. Since `/` renders `main`'s occupant, "go to `/`" and "show Home"
   * are different intents, and App holds one producer of each. Both are
   * driven with Activity in `main` — the arrangement where the two diverge.
   */
  const activityInMain = () => ({
    ...regionModelStub(),
    regions: {
      ...DEFAULT_DEVICE_REGION_ARRANGEMENT,
      main: {
        visible: true,
        size: 0,
        panes: ['activity'],
        occupant: 'activity',
      },
    },
  });

  test('the not-found view’s Go home reveals the Home surface, not whatever occupies main', async () => {
    window.history.replaceState({}, '', '/nowhere');
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    hooks.regionModel = activityInMain();

    render(<App />);
    await act(async () => undefined);
    expect(screen.getByTestId('app-view-content').textContent).toContain(
      '"type":"not-found"',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Go home' }));

    // Home BY NAME: the Home surface is placed in `main` (the model navigates
    // to `/` itself). A bare `navigate('/')` would have shown Activity.
    expect(showSurface).toHaveBeenCalledTimes(1);
    expect(showSurface).toHaveBeenCalledWith('home');
    expect(navigate).not.toHaveBeenCalled();
  });

  test('the settings toggle’s return goes to the outlet, whatever occupies main, and NOT to the Home surface', async () => {
    window.history.replaceState({}, '', '/settings');
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
    hooks.regionModel = activityInMain();

    render(<App />);
    await act(async () => undefined);
    expect(screen.getByTestId('app-view-content').textContent).toContain(
      '"type":"settings"',
    );

    // ⌘, is registered through `useKeyboardShortcut` (mocked here); the last
    // registration holds the handler closed over the current view.
    const registration = vi
      .mocked(useKeyboardShortcut)
      .mock.calls.filter(([id]) => id === 'app.settings')
      .at(-1);
    if (!registration) throw new Error('app.settings chord not registered');
    const handler = registration[4] as () => void;
    act(() => {
      handler();
    });

    // A toggle returns to where the user was — `/` and its occupant,
    // Activity here — so it must not route through the Home reveal.
    expect(navigate).toHaveBeenCalledWith('/');
    expect(showSurface).not.toHaveBeenCalled();
  });

  // #1582 H3: Escape twice on Schedule with Add Job open landed on Home. The
  // dialog was never the problem — it consumes the first Escape correctly.
  // The second reached `app.escapeUp`, which App arms from
  // `getParentView(view) !== null`, and that used to fall back to Home for
  // every unlisted view, arming the "go up" shortcut on a page with nothing
  // above it. This asserts the production wiring, not the derivation alone:
  // the registration on Schedule must be disabled, while Settings — which
  // really is a full-page overlay of Home — keeps it.
  test.each([
    ['/automations', false],
    ['/agents', false],
    ['/settings', true],
  ])(
    'arms app.escapeUp on %s only when the view has a parent',
    async (path, expectedEnabled) => {
      window.history.replaceState({}, '', path);
      hooks.projects = { data: [], isLoading: false, isError: false };

      render(<App />);
      await act(async () => undefined);

      const registration = vi
        .mocked(useKeyboardShortcut)
        .mock.calls.filter(([id]) => id === 'app.escapeUp')
        .at(-1);
      if (!registration) throw new Error('app.escapeUp was never registered');
      expect(registration[1]).toBe('Escape');
      expect(registration[5]).toBe(expectedEnabled);
    },
  );

  describe('Chat ownership on the Chats and app View routes', () => {
    const openBottom = () => ({
      ...regionModelStub(),
      regions: {
        ...DEFAULT_DEVICE_REGION_ARRANGEMENT,
        bottom: {
          ...DEFAULT_DEVICE_REGION_ARRANGEMENT.bottom,
          visible: true,
        },
      },
    });

    test('desktop Chats routes shortcuts through a single chat controller', async () => {
      window.history.replaceState({}, '', '/chats?project=demo');
      hooks.chatWorkspace = true;
      hooks.regionModel = openBottom();

      render(<App />);
      await act(async () => undefined);

      expect(screen.getByTestId('fullscreen-chat-controller')).toBeTruthy();
      expect(screen.queryByTestId('ambient-chat-controller')).toBeNull();
      expect(registerRegionSurfaceHost).not.toHaveBeenCalled();

      openChatsStore.focus({ sessionId: 'fixture' });
      window.dispatchEvent(new CustomEvent('station:open-new-chat'));
      expect(chatControllerAction.mock.calls).toEqual([
        ['fullscreen:focus'],
        ['fullscreen:new'],
      ]);
    });

    /**
     * `PersistQueryClientProvider` keeps every query idle while the persisted
     * cache restores, so for that frame the layout query has no answer AND
     * `isLoading` is false. A gate on `isLoading` mounted the dock's Chat
     * there, then tore it down for the centre's Chat once the record arrived
     * (the CI trace on #3035: `#chat-dock` attached before the layout request
     * was even issued). The layout is unknown until the query is no longer
     * pending, and an unknown layout mounts no dock host at all.
     */
    test('while the layout record is pending but idle (a restoring cache), no dock host mounts; it mounts once the record arrives', async () => {
      window.history.replaceState({}, '', '/projects/demo/layouts/tooling');
      hooks.layout = { data: undefined, isLoading: false, isPending: true };
      hooks.regionModel = openBottom();

      const { rerender } = render(<App />);
      await act(async () => undefined);

      // `RegionShells` is App's only dock host and registers on mount, so a
      // dock mounted for the pending frame registers here.
      expect(registerRegionSurfaceHost).not.toHaveBeenCalled();
      expect(screen.queryByTestId('ambient-chat-controller')).toBeNull();

      hooks.layout = {
        data: { type: 'coding', config: { plugin: 'fixture-plugin' } },
        isLoading: false,
        isPending: false,
      };
      await act(async () => rerender(<App />));

      // The declared app View keeps Chat in the dock.
      expect(registerRegionSurfaceHost).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('ambient-chat-controller')).toBeTruthy();
    });

    /**
     * The on-device loop: a failed layout read mounted the dock, the dock's
     * new observer re-ran the errored query, the query went pending, and the
     * dock unmounted, about once a second for as long as the read failed.
     * Re-checking a failure must leave the dock host where it is.
     */
    test('re-checking a failed layout read keeps the dock host mounted', async () => {
      window.history.replaceState({}, '', '/projects/demo/layouts/tooling');
      const outage = new TypeError('Failed to fetch');
      hooks.layout = {
        data: undefined,
        isLoading: false,
        isPending: false,
        isError: true,
        error: outage,
        errorUpdatedAt: 1,
        fetchStatus: 'idle',
      };
      hooks.regionModel = openBottom();
      const { rerender } = render(<App />);
      await act(async () => undefined);
      expect(registerRegionSurfaceHost).toHaveBeenCalledTimes(1);

      // What TanStack reports once that re-check starts.
      hooks.layout = {
        data: undefined,
        isLoading: true,
        isPending: true,
        isError: false,
        error: null,
        errorUpdatedAt: 1,
        fetchStatus: 'fetching',
      };
      await act(async () => rerender(<App />));

      // ...and fails again: the half of the cycle that remounted the dock.
      hooks.layout = {
        data: undefined,
        isLoading: false,
        isPending: false,
        isError: true,
        error: new TypeError('Failed to fetch'),
        errorUpdatedAt: 2,
        fetchStatus: 'idle',
      };
      await act(async () => rerender(<App />));

      // An unmount and remount would register the host a second time.
      expect(registerRegionSurfaceHost).toHaveBeenCalledTimes(1);
    });

    describe('going to a layout whose record is still loading', () => {
      const CHAT_LAYOUT: SelectedLayoutFixture = { type: 'chat' };
      const PLAIN_LAYOUT: SelectedLayoutFixture = {
        type: 'coding',
        config: { plugin: 'fixture-plugin' },
      };
      const CENTER_LAYOUT = {
        type: 'custom',
        config: { plugin: 'fixture-plugin' },
        primary: 'chat',
        presentation: 'stack',
      } satisfies SelectedLayoutFixture;
      let resolveLayout: (layout: SelectedLayoutFixture) => void;

      beforeEach(() => {
        layoutReads.client = new QueryClient();
        layoutReads.read = () =>
          new Promise((resolve) => {
            resolveLayout = resolve;
          });
        hooks.regionModel = openBottom();
        liveChats.most = 0;
      });

      /**
       * Station answers, and `shown` is the Chat on screen afterwards. The
       * answer lands outside `act`, which would merge the commits of App and
       * of the routed view and so hide a moment with two Chats.
       */
      async function answer(
        layout: SelectedLayoutFixture,
        shown: () => HTMLElement | null,
      ) {
        resolveLayout(layout);
        await waitFor(() => {
          expect(layoutReads.client!.isFetching()).toBe(0);
          expect(shown()).not.toBeNull();
        });
        await flushHistoryTraversals();
      }

      async function openPage(path: string) {
        window.history.replaceState({}, '', path);
        const mounted = render(<App />);
        await act(async () => undefined);
        return mounted;
      }

      async function goTo(path: string) {
        await act(async () => {
          window.history.pushState({}, '', path);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
      }

      const dockChat = () => screen.queryByTestId('ambient-chat-controller');
      const viewChat = () => screen.queryByTestId('fullscreen-chat-controller');

      test('keeps the same dock before and after the answer', async () => {
        await openPage('/projects/demo');
        const dock = dockChat();
        expect(dock).not.toBeNull();

        await goTo('/projects/demo/layouts/tooling');
        expect(dockChat()).toBe(dock);

        await answer(PLAIN_LAYOUT, dockChat);
        expect(dockChat()).toBe(dock);
        expect(viewChat()).toBeNull();
        expect(liveChats.most).toBe(1);
      });

      test.each([
        ['the whole view', CHAT_LAYOUT],
        ['the centre', CENTER_LAYOUT],
      ])(
        'gives way to a layout with its own Chat in %s, never two at once',
        async (_where, layout) => {
          await openPage('/projects/demo');
          await goTo('/projects/demo/layouts/own-chat');
          expect(dockChat()).not.toBeNull();
          expect(viewChat()).toBeNull();

          await answer(layout, viewChat);

          expect(viewChat()).not.toBeNull();
          expect(dockChat()).toBeNull();
          expect(liveChats.most).toBe(1);
        },
      );

      test.each([
        ['the whole view', CHAT_LAYOUT],
        ['the centre', CENTER_LAYOUT],
      ])(
        'mounts no dock Chat for the wait after a layout with its own in %s',
        async (_where, layout) => {
          await openPage('/projects/demo/layouts/own-chat');
          await answer(layout, viewChat);
          expect(viewChat()).not.toBeNull();

          await goTo('/projects/demo/layouts/tooling');
          expect(dockChat()).toBeNull();
          expect(viewChat()).toBeNull();

          await answer(PLAIN_LAYOUT, dockChat);
          expect(dockChat()).not.toBeNull();
          expect(liveChats.most).toBe(1);
        },
      );

      test('a phone waits without a dock, as before', async () => {
        vi.stubGlobal('matchMedia', (query: string) => ({
          matches: query === MOBILE_MEDIA_QUERY,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }));
        try {
          const mounted = await openPage('/projects/demo');
          expect(dockChat()).not.toBeNull();

          await goTo('/projects/demo/layouts/tooling');
          expect(dockChat()).toBeNull();

          await answer(PLAIN_LAYOUT, dockChat);
          expect(dockChat()).not.toBeNull();
          expect(liveChats.most).toBe(1);
          mounted.unmount();
        } finally {
          vi.unstubAllGlobals();
        }
      });
    });

    test('a plugin layout typed coding keeps Chat in the dock', async () => {
      window.history.replaceState({}, '', '/projects/demo/layouts/tooling');
      hooks.layout = {
        data: { type: 'coding', config: { plugin: 'fixture-plugin' } },
        isLoading: false,
      };
      hooks.regionModel = openBottom();

      render(<App />);
      await act(async () => undefined);

      expect(screen.getByTestId('ambient-chat-controller')).toBeTruthy();
    });

    test('a phone opens Chats without a second dock controller', async () => {
      const width = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 390,
      });
      try {
        window.history.replaceState({}, '', '/chats?project=demo');
        hooks.chatWorkspace = true;
        hooks.regionModel = openBottom();

        render(<App />);
        await act(async () => undefined);

        expect(screen.getByTestId('fullscreen-chat-controller')).toBeTruthy();
        expect(screen.queryByTestId('ambient-chat-controller')).toBeNull();
      } finally {
        Object.defineProperty(window, 'innerWidth', {
          configurable: true,
          value: width,
        });
      }
    });
  });

  test('registers no region surface host for a full-screen chat layout', async () => {
    window.history.replaceState({}, '', '/projects/demo/layouts/chat');
    hooks.layout = { data: { type: 'chat' }, isLoading: false };
    hooks.regionModel = regionModelStub();

    render(<App />);
    await act(async () => undefined);

    expect(registerRegionSurfaceHost).not.toHaveBeenCalled();
  });

  /**
   * #1446. A plugin-contributed layout may carry `type: 'chat'` and still
   * render its own declared tabs through `LayoutView`; only the layout that
   * renders `ChatWorkspaceLayout` owns the whole viewport. The suppression
   * above must not fire on the word alone, or every installed example layout
   * loses its dock, Activity, and every region surface.
   */
  test('registers a region surface host for a plugin-contributed layout typed chat', async () => {
    window.history.replaceState({}, '', '/projects/demo/layouts/minimal');
    hooks.layout = {
      data: {
        type: 'chat',
        config: {
          tabs: [
            {
              id: 'workspace',
              component: {
                kind: 'plugin-component',
                name: 'minimal-workspace',
              },
            },
          ],
        },
        catalogContribution: {
          id: 'plugin:minimal-layout:minimal',
          version: '1.0.0',
          sourceIdentity: { id: 'minimal-layout', kind: 'local' },
          provenance: { origin: 'plugin', pluginId: 'minimal-layout' },
        },
      },
      isLoading: false,
    };
    hooks.regionModel = regionModelStub();

    render(<App />);
    await act(async () => undefined);

    expect(registerRegionSurfaceHost).toHaveBeenCalled();
    // `findBy`: the region host is behind `RegionShells`' lazy boundary.
    expect(await screen.findByTestId('ambient-chat-controller')).toBeTruthy();
  });
});

/**
 * What #3660's "the placeholder replaces the departing body" rests on, asserted
 * against App's OWN navigation rather than against a hand-dispatched re-render.
 *
 * React replaces a Suspense boundary's committed children with its fallback
 * when an **urgent** update suspends, and keeps them revealed — rendering no
 * fallback at all — when the suspending update is a transition. Station's
 * navigation is urgent today: `navigateToView` and the `popstate` listener both
 * call a plain `setCurrentView`. Nothing in the type system says so, and the
 * placeholder work in `app-shell/RoutePendingSkeleton` is only honest while it
 * stays that way, so both entry points are driven here for real: wrapping
 * either `setCurrentView` in `startTransition` leaves the departing route on
 * screen and reddens these.
 */
/**
 * React does not unmount a Suspense boundary's committed children when an
 * update suspends — it keeps them mounted and hides them with an inline
 * `display: none`. So "the departing route left the screen" is a visibility
 * question, not a presence one, and `queryByTestId` cannot answer it.
 */
function hiddenByReact(element: HTMLElement): boolean {
  for (
    let node: HTMLElement | null = element;
    node;
    node = node.parentElement
  ) {
    if (node.style.display === 'none') return true;
  }
  return false;
}

describe('App navigation is urgent, so a slow route reveals its placeholder', () => {
  beforeEach(() => {
    bannerStore.reset();
    resetHooks();
    connectionState.status = 'connected';
    connectionState.reason = null;
    authenticatedFetch.mockReset();
    hooks.projects = {
      data: [{ slug: 'dev' }],
      isLoading: false,
      isError: false,
    };
  });

  test('back/forward: App’s popstate listener replaces the departing route', async () => {
    window.history.replaceState({}, '', '/apps/library');
    render(<App />);
    await act(async () => undefined);
    expect(screen.getByTestId('app-view-content').textContent).toBe(
      '{"type":"apps","tab":"library"}',
    );

    // The real path: App listens for popstate and calls setCurrentView itself.
    await act(async () => {
      window.history.pushState({}, '', '/automations');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(screen.getByTestId('route-pending-stub')).toBeTruthy();
    expect(hiddenByReact(screen.getByTestId('app-view-content'))).toBe(true);
  });

  test('a click through navigateToView does the same', async () => {
    window.history.replaceState({}, '', '/apps/library');
    render(<App />);
    await act(async () => undefined);
    expect(screen.getByTestId('app-view-content').textContent).toBe(
      '{"type":"apps","tab":"library"}',
    );

    // The other real path: a view calls `onNavigate`, which is App's
    // `navigateToView`. The store commits the URL and announces it, as
    // `navigationStore.navigate` does.
    navigate.mockImplementation((path: string) => {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Go to Schedule' }));
    });

    expect(screen.getByTestId('route-pending-stub')).toBeTruthy();
    expect(hiddenByReact(screen.getByTestId('app-view-content'))).toBe(true);

    // And the placeholder is only held while the route really is unresolved.
    await act(async () => {
      scheduleChunk.release();
      await scheduleChunk.promise;
    });
    const settled = screen.getByTestId('app-view-content');
    expect(settled.textContent).toBe('{"type":"schedule"}');
    expect(hiddenByReact(settled)).toBe(false);
    expect(screen.queryByTestId('route-pending-stub')).toBeNull();
  });

  test('a navigation the unsaved-changes guard holds leaves the view under its URL', async () => {
    window.history.replaceState({}, '', '/apps/library');
    render(<App />);
    await act(async () => undefined);
    // The guard is asking: `navigationStore.navigate` returns without
    // committing or announcing anything.
    navigate.mockImplementation(() => {});
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Go to Schedule' }));
    });
    expect(navigate).toHaveBeenCalledWith('/automations');
    expect(window.location.pathname).toBe('/apps/library');
    expect(screen.queryByTestId('route-pending-stub')).toBeNull();
    const view = screen.getByTestId('app-view-content');
    expect(view.textContent).toBe('{"type":"apps","tab":"library"}');
    expect(hiddenByReact(view)).toBe(false);
  });
});
