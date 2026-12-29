import {
  type ConnectionFailureReason,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import {
  useProjectLayoutQuery,
  useProjectLayoutsQuery,
  useQueryClient,
} from '@kontourai/station-sdk';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AfterFirstView } from './app-shell/AfterFirstView';
import { AppViewContent } from './app-shell/AppViewContent';
import { LayoutChatPlacementContext } from './app-shell/chat-placement';
import {
  type ChatWorkspacePreview,
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from './app-shell/chat-workspace-preview';
import { HomeRoutePendingSkeleton } from './app-shell/HomeRoutePendingSkeleton';
import { PromptLinkHost } from './app-shell/PromptLinkHost';
import { resolveLayoutChatPlacement } from './app-shell/project-layout-kind';
import { MainRegionSurface, RegionShells } from './app-shell/RegionShells';
import { resolveHomeSurface } from './app-shell/resolve-home-surface';
import {
  commitRouteChange,
  renderedLocationPathname,
} from './app-shell/route-view-transition';
import {
  getLegacyPathRedirect,
  getParentView,
  getPathForView,
  resolveViewFromPath,
} from './app-shell/routing';
import { useScrollRestoration } from './app-shell/useScrollRestoration';
import { CommandPaletteHost } from './components/CommandPaletteHost';
import { TaskShapingHost } from './components/chat/DeferredTaskShapingHost';
import { ChatAuthRecoveryProvider } from './components/chat-dock/ChatAuthRecoveryContext';
import {
  isDockOwnedViewType,
  isMobileDockFullscreen as isMobileDockFullscreenState,
} from './components/chat-dock/mobile-chrome';
import { DetailFooterSlot } from './components/DetailFooterSlot';
import { DialogHistoryHostBoundary } from './components/DialogHistoryHost';
import { Header } from './components/header/Header';
import { LazyBoundary } from './components/LazyBoundary';
import { NativeContextMenuGuard } from './components/NativeContextMenuGuard';
import { ConnectionBannerSource } from './components/notifications/ConnectionBannerSource';
import { DataFolderBannerSource } from './components/notifications/DataFolderBannerSource';
import { HomeRecoveryBannerSource } from './components/notifications/HomeRecoveryBannerSource';
import { HiddenWarningsPreviewContext } from './components/notifications/hidden-warnings';
import {
  SetupReturnNotice,
  StationDetailsHost,
  WorkspaceStationState,
} from './components/notifications/StationConditions';
import { ProjectSidebar } from './components/project-sidebar/ProjectSidebar';
import { Empty, ErrorState, useRetainedReadFailure } from './components/state';
import { StationConnectionsProvider } from './connections/StationConnectionsContext';
import { useAgents } from './contexts/AgentsContext';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from './contexts/ApiBaseContext';
import { useConfig } from './contexts/ConfigContext';
import { KERNEL_RESERVED_SHORTCUTS } from './contexts/kernelReservedShortcuts';
import { useModels } from './contexts/ModelsContext';
import { useNavigation } from './contexts/NavigationContext';
import { navigationStore } from './contexts/navigation-store';
import {
  ProjectsProvider,
  useScopedProjectsQuery,
} from './contexts/ProjectsContext';
import { PushNotificationsProvider } from './contexts/PushNotificationsContext';
import { useRegionModelOptional } from './contexts/RegionModelContext';
import { useToast } from './contexts/ToastContext';
import { useShowSurface } from './contexts/useShowSurface';
import { PluginWorkLanesHost } from './core/PluginWorkLanesHost';
import { useDockSlotPlacement } from './hooks/useIsMobile';
import { useSurfaceVisibility } from './hooks/useSurfaceVisibilityFlags';
import { isMainDesktopWindow } from './platform/native/mainWindow';
import { foldedDockRegion } from './regions/region-model';

/**
 * The cheatsheet is an overlay behind a keystroke — nothing about first paint
 * needs it, so it stays out of the entry chunk and loads when first opened.
 */
/**
 * Voice is behind `voiceS2SEnabled`, which is off unless an operator turns it
 * on, so the whole speech-to-speech surface has no business in the entry chunk.
 */
const loadVoicePill = () =>
  import('./components/voice/VoicePill').then((module) => ({
    default: module.VoicePill,
  }));

const loadShortcutsCheatsheet = () =>
  import('./components/ShortcutsCheatsheet').then((module) => ({
    default: module.ShortcutsCheatsheet,
  }));

const loadHomeWaitingDeviceNotice = () =>
  import('./views/home/HomeWaitingDeviceNotice').then((module) => ({
    default: module.HomeWaitingDeviceNotice,
  }));

const loadHomeRouteHostFailure = () =>
  import('./app-shell/HomeRouteHostFailure');

const loadDeferredAppOverlays = () =>
  import('./components/DeferredAppOverlays');

const loadChatWorkspaceGeometry = () =>
  import('./app-shell/ChatWorkspaceGeometrySource');

const loadStationLaunchChecks = () =>
  import('./components/StationLaunchChecks');
// After first view and not on demand: once Station is away it cannot serve this.
const loadStationEvidence = () =>
  import('./components/StationEvidenceSource').then((module) => ({
    default: module.StationEvidenceSource,
  }));

const loadOutboundQueueFlushMount = () =>
  import('./hooks/OutboundQueueFlushMount').then((module) => ({
    default: module.OutboundQueueFlushMount,
  }));

// The shared stream pulls in chat event projections. Start it with the shell,
// but keep those projections out of the first-paint bundle.
const loadServerEventsMount = () =>
  import('./hooks/ServerEventsMount').then((module) => ({
    default: module.ServerEventsMount,
  }));

import { useActiveStationName } from './hooks/useActiveStationName';
import { useFeatureSettings } from './hooks/useFeatureSettings';
import { FocusReporter } from './hooks/useFocusReporter';
import { useFoldSplit } from './hooks/useFoldSplit';
import { useIsMobile } from './hooks/useIsMobile';
import { useKeyboardShortcut } from './hooks/useKeyboardShortcut';
import { useNotificationOsAlerts } from './hooks/useNotificationOsAlerts';
import { usePushNotifications } from './hooks/usePushNotifications';
import { useQueryCacheReconnectSync } from './hooks/useQueryCacheReconnectSync';
import { useServerEventsListener } from './hooks/useServerEventsListener';
import { useDeviceWaitsForOwner } from './hooks/useStationPolicyReadOnly';
import { useTurnNotificationReads } from './hooks/useTurnNotificationReads';
import { checkServerHealth, probeServerConnection } from './lib/serverHealth';
import type { NavigationView } from './types';

function resolveCurrentLocation(options: {
  lastProject?: string | null;
  lastProjectLayout?: string | null;
}) {
  const currentPath = `${window.location.pathname}${window.location.search}`;
  const redirect = getLegacyPathRedirect(currentPath);
  if (redirect)
    window.history.replaceState(
      window.history.state,
      '',
      redirect + window.location.hash,
    );
  return resolveViewFromPath(redirect ?? currentPath, options);
}

const NO_SHORTCUT_MODIFIERS: ('cmd' | 'ctrl' | 'shift' | 'alt')[] = [];
/** `?` is Shift+/ on the layouts that type it with one key. */
const QUESTION_MARK_MODIFIERS: ('cmd' | 'ctrl' | 'shift' | 'alt')[] = ['shift'];

/**
 * The query-param key the `station <dir>` launcher (archive#1986) deep-links a
 * project selector under: `<uiUrl>/?project=<name>`.
 */
const PROJECT_SELECT_QUERY_KEY = 'project';

/**
 * Removes the one-shot `?project=` selector from the address bar once it has
 * been applied, mirroring the bootstrap-token flow's `history.replaceState`
 * strip so the deep-link never lingers, re-triggers, or is carried forward by
 * `navigationStore.navigate` (which preserves existing search params).
 */
function stripProjectSelectParam(): void {
  const params = new URLSearchParams(window.location.search);
  if (!params.has(PROJECT_SELECT_QUERY_KEY)) return;
  params.delete(PROJECT_SELECT_QUERY_KEY);
  const search = params.toString();
  const cleanUrl = `${window.location.pathname}${search ? `?${search}` : ''}${
    window.location.hash
  }`;
  window.history.replaceState(window.history.state, '', cleanUrl);
}

function App({
  loadServerEvents = loadServerEventsMount,
}: {
  loadServerEvents?: typeof loadServerEventsMount;
} = {}) {
  const { apiBase: API_BASE } = useApiBase();
  const [isSecondaryWindow] = useState(() => !isMainDesktopWindow());
  // The saved connection's display identity for unavailable-state copy —
  // `connectionFailureCopy`'s contract wants the short name the user saved,
  // with the URL as the address it actually tried (archive#3713).
  const { activeConnection } = useConnections();
  const activeConnectionName = useActiveStationName();
  const activeConnectionUrl = activeConnection?.url;
  const availableModels = useModels();
  const agents = useAgents();
  const { status: connectionStatus, reason: connectionFailureReason } =
    useConnectionStatus({
      checkHealth: checkServerHealth,
      probeEndpoint: probeServerConnection,
      pollInterval: 10_000,
    });

  // archive#1912: point the operator at anything blocking on them, at the OS
  // level, on desktop hosts. In-app surfaces are unchanged.
  useNotificationOsAlerts();
  // A turn ending the person attends to (chat on screen, focused window,
  // recent input) is read: its failure must not escalate to their other
  // devices minutes later.
  useTurnNotificationReads();
  // Register the listener before the lazy transport can start.
  useServerEventsListener();
  // archive#1223: invalidate the persisted (cache-first) query whitelist the
  // moment the connection is confirmed reachable, so restored/stale data is
  // immediately followed by a fresh refetch.
  useQueryCacheReconnectSync();
  // archive#1224 (offline): drain the outbound turn queue the
  // moment the connection is confirmed reachable (and once on mount, for a
  // queue that survived a restart into an already-reachable server).
  const {
    lastProject,
    lastProjectLayout,
    dockMode: dockSlotPreference,
    isDockOpen,
    isDockMaximized,
    setLayout,
    navigate,
  } = useNavigation();
  const isMobileViewport = useIsMobile();
  const workspaceRoot = useRef<HTMLDivElement>(null);
  const visibility = useSurfaceVisibility();
  const chatWorkspaceEnabled = visibility.flags.has('chat-workspace');
  const showNavigationHistory = visibility.flags.has('navigation-history');
  const measureChatWorkspace = chatWorkspaceEnabled && !isMobileViewport;
  const [geometry, setGeometry] = useState<ChatWorkspacePreview>();
  const mainRef = useRef<HTMLDivElement>(null);
  const mainFold = useFoldSplit(mainRef);
  const chatWorkspace = (measureChatWorkspace && geometry) || {
    ...DEFAULT_CHAT_WORKSPACE_PREVIEW,
    enabled: chatWorkspaceEnabled,
  };
  // A page folds its own columns by the room the side panels leave it.
  const pageWorkspace = useMemo(
    () => ({
      ...chatWorkspace,
      workspaceWidth: chatWorkspace.pageWidth ?? chatWorkspace.workspaceWidth,
    }),
    [chatWorkspace],
  );
  const {
    available: availableDockSlotPlacements,
    effective: effectiveDockSlotPlacement,
  } = useDockSlotPlacement(dockSlotPreference);
  const regionModel = useRegionModelOptional();
  // The dock region a coarse device renders: `RegionShells` mounts exactly
  // this one there (the fold), whatever its occupant — so it, not Chat's
  // region, is what the mobile full-screen predicate below must read (#1385
  // review). Undefined when no dock region is occupied.
  const renderedDockRegion = regionModel
    ? foldedDockRegion(regionModel.regions, regionModel.lastShownRegion)
    : undefined;
  const renderedDockState =
    regionModel && renderedDockRegion
      ? regionModel.regions[renderedDockRegion]
      : null;
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const {
    data: projects = [],
    isPending: projectsLoading,
    isError: projectsError,
  } = useScopedProjectsQuery();
  const awaitingOwner = useDeviceWaitsForOwner();
  const appConfig = useConfig();
  const { settings: featureSettings } = useFeatureSettings();
  const pushNotifications = usePushNotifications({
    enabled: featureSettings.pushNotificationsEnabled,
    apiBase: API_BASE,
    requestScope: useHostRequestAuthorityScope() ?? null,
  });
  const [showShortcutsCheatsheet, setShowShortcutsCheatsheet] = useState(false);
  const [currentView, setCurrentView] = useState<NavigationView>(() => {
    return resolveCurrentLocation({ lastProject, lastProjectLayout });
  });

  // Navigation functions (declared early so useEffect closures can reference them)
  //
  // A view with an address only commits through it: the store announces the
  // committed URL and the location listener below derives the view from it.
  // Setting the view first showed the destination before the unsaved-changes
  // guard had answered, and left it under the old URL when the guard kept
  // the person where they were.
  const navigateToView = useCallback(
    (view: NavigationView) => {
      if (view.type === 'layout') {
        setLayout(view.projectSlug, view.layoutSlug);
        return;
      }
      const path = getPathForView(view);
      if (path) navigate(path);
      else setCurrentView(view);
    },
    [navigate, setLayout],
  );

  // Two producers that used to share one `navigateHome` (#1523). Since `/`
  // renders whatever occupies `main` (#928 C2a), "go to `/`" and "show Home"
  // are different intents, and the name says which one a caller holds:
  //
  // `returnToOutlet` — leave this routed view for `/`, whatever occupies
  // `main`: the settings toggle's return (⌘, and the header gear), the
  // Settings view's Escape, the New Project modal's dismissal. A user who
  // had Activity in `main` gets Activity back, not Home.
  const returnToOutlet = useCallback(() => {
    navigate('/');
  }, [navigate]);
  // `showHome` — Home BY NAME: reveal the Home surface, which places it in
  // `main` (the model navigates to `/`). The not-found view's "Go home".
  const showSurface = useShowSurface();
  const showHome = useCallback(() => showSurface('home'), [showSurface]);

  // Listen for path changes (back/forward navigation). A page transition
  // that is waiting to capture the outgoing page holds this read until it
  // has (`commitRouteChange`); otherwise it applies at once, as it always did.
  useEffect(() => {
    const handlePathChange = () => {
      if (navigationStore.traversalAwaitsGuard) return;
      commitRouteChange(() =>
        setCurrentView(
          resolveCurrentLocation({ lastProject, lastProjectLayout }),
        ),
      );
    };

    handlePathChange(); // Initial call
    window.addEventListener('popstate', handlePathChange);
    return () => {
      window.removeEventListener('popstate', handlePathChange);
    };
  }, [lastProject, lastProjectLayout]);

  const handleAuthError = async (): Promise<boolean> => Promise.resolve(false);

  // Sessions are loaded automatically via ConversationsContext

  useEffect(() => {
    // Agents auto-load via context
  }, []);

  // Sync font size from config - handled by ChatDock

  // Auto-scroll to bottom when new messages arrive - handled by ChatDock

  // ⌘, (settings) and ⌘N (new project) are registered through the keyboard
  // registry below (`app.settings` / `app.newLayout`) — a second raw window
  // listener here double-fired them (⌘, toggled settings twice → no-op), so it
  // was removed. Chat shortcuts are handled by ChatDock.

  // Mark sessions as read - handled by ChatDock

  // Drag handling - handled by ChatDock

  // A `/?project=<name>` deep-link from the `station` launcher (archive#1986) pre-
  // selects a project. Read the selector once at mount (the launcher opens a
  // fresh page with it); an empty value is treated as absent.
  const requestedProject = useMemo(() => {
    if (window.location.pathname !== '/') return null;
    return (
      new URLSearchParams(window.location.search).get(
        PROJECT_SELECT_QUERY_KEY,
      ) || null
    );
  }, []);
  // Match the selector against the loaded projects by slug or display name. A
  // matched deep-link is preferred over the persisted `lastProject`; no match
  // falls through to the normal first-project auto-select (never an error).
  const matchedRequestedProject = useMemo(() => {
    if (!requestedProject) return undefined;
    return projects.find(
      (project: { slug: string; name?: string }) =>
        project.slug === requestedProject || project.name === requestedProject,
    );
  }, [requestedProject, projects]);

  // Determine which project the home route loads layouts for: the deep-linked
  // match when present, otherwise the first project. Keeping this one slug in
  // lockstep with the layouts query, `resolveHomeSurface`, and the retry
  // handler means the pre-selected project's first layout is the one applied.
  const firstProjectSlug =
    matchedRequestedProject?.slug || projects[0]?.slug || '';
  const {
    data: firstProjectLayouts = [],
    isPending: firstProjectLayoutsPending,
    isError: firstProjectLayoutsError,
  } = useProjectLayoutsQuery(firstProjectSlug, {
    enabled: !!firstProjectSlug,
  });

  const firstProjectLayoutsLoading =
    Boolean(firstProjectSlug) && firstProjectLayoutsPending;

  // Apply the `/?project=<name>` deep-link exactly once, after projects (and,
  // when matched, that project's layouts) have loaded. On a match this uses
  // `setLayout` so the selection persists like any other project navigation;
  // with no match it just consumes the param and lets auto-select proceed.
  const projectSelectApplied = useRef(false);
  useEffect(() => {
    if (projectSelectApplied.current) return;
    if (awaitingOwner || !requestedProject) return;
    if (projectsLoading) return;

    if (!matchedRequestedProject) {
      projectSelectApplied.current = true;
      stripProjectSelectParam();
      return;
    }

    // Wait for the matched project's layouts before choosing the target.
    if (firstProjectLayoutsLoading) return;

    projectSelectApplied.current = true;
    // Strip BEFORE navigating: `navigate` preserves existing search params, so
    // the selector must be gone before it builds the project URL.
    stripProjectSelectParam();
    const targetLayout = firstProjectLayouts[0]?.slug;
    if (targetLayout) {
      setLayout(matchedRequestedProject.slug, targetLayout);
    } else {
      navigate(`/projects/${matchedRequestedProject.slug}`);
    }
  }, [
    awaitingOwner,
    requestedProject,
    matchedRequestedProject,
    projectsLoading,
    firstProjectLayoutsLoading,
    firstProjectLayouts,
    setLayout,
    navigate,
  ]);

  // Single pre-render resolution point for what `/` means (archive#223 fix). Pure
  // + unit-tested in resolve-home-surface.test.ts — this is the only place
  // that decides the home route; `resolveViewFromPath`'s root-path branch
  // (routing.ts) stays a URL-parse convenience only, no longer trusted for
  // this render decision (see the comment at routing.ts's root branch).
  const homeSurface = useMemo(
    () =>
      resolveHomeSurface({
        connectionStatus,
        connectionFailureReason,
        projectsLoading,
        projectsError,
        projects,
        lastProject,
        lastProjectLayout,
        firstProjectSlug,
        firstProjectLayoutsLoading,
        firstProjectLayoutsError,
        firstProjectLayouts,
      }),
    [
      connectionStatus,
      connectionFailureReason,
      projectsLoading,
      projectsError,
      projects,
      lastProject,
      lastProjectLayout,
      firstProjectSlug,
      firstProjectLayoutsLoading,
      firstProjectLayoutsError,
      firstProjectLayouts,
    ],
  );
  // `pending` withholds a decision only until Home's surface has settled once
  // (#2414). After that it is a continuation still loading: creating the first
  // project re-enters `pending` while that project's layouts load, and
  // swapping Home for the skeleton then unmounted Home — and the first-run
  // chapter open inside it — for that moment. What `pending` exists to
  // withhold is the continuation (#223), and Home already renders a null one
  // as "nothing to resume", so it stays mounted and the offer arrives when the
  // layouts do. A failure resets this: after an error or an unavailable host,
  // Home has not settled on what the Station now says. So does a different
  // Station: what is recorded is WHICH Station Home settled for, so a switch
  // re-enters `pending` unsettled and shows the skeleton rather than keeping
  // the previous Station's Home up while the new one's projects load.
  const homeSurfaceIdentity = `${API_BASE}|${activeConnectionUrl ?? ''}`;
  const [homeSurfaceSettledFor, setHomeSurfaceSettledFor] = useState<
    string | null
  >(null);
  useEffect(() => {
    if (homeSurface.status === 'pending') return;
    setHomeSurfaceSettledFor(
      homeSurface.status === 'resolved' || homeSurface.status === 'empty'
        ? homeSurfaceIdentity
        : null,
    );
  }, [homeSurface.status, homeSurfaceIdentity]);
  const homeSurfaceSettled = homeSurfaceSettledFor === homeSurfaceIdentity;

  const chatsPreviewPending =
    currentView.type === 'chats' &&
    !currentView.usage &&
    visibility.previewsLoading;
  const chatsUnavailable =
    currentView.type === 'chats' &&
    !currentView.usage &&
    !chatWorkspace.enabled &&
    !chatsPreviewPending;
  let dockProjectSlug = chatsUnavailable
    ? new URLSearchParams(window.location.search).get(PROJECT_SELECT_QUERY_KEY)
    : null;
  if (dockProjectSlug === '.' || dockProjectSlug === '..')
    dockProjectSlug = null;
  const dockChatId = chatsUnavailable ? currentView.chatId : undefined;
  useEffect(() => {
    if (dockProjectSlug)
      navigate(
        `/projects/${encodeURIComponent(dockProjectSlug)}`,
        {
          dock: 'open',
          maximize: null,
          ...(dockChatId && { chat: dockChatId }),
        },
        { replace: true },
      );
  }, [dockChatId, dockProjectSlug, navigate]);
  const routePathname = renderedLocationPathname();
  const displayCurrentView: NavigationView =
    routePathname === '/'
      ? { type: 'home' }
      : dockProjectSlug
        ? { type: 'project', slug: dockProjectSlug }
        : chatsUnavailable
          ? { type: 'not-found', path: routePathname }
          : currentView;
  const isPanePopOut =
    isSecondaryWindow && displayCurrentView.type === 'workspace-pane';
  const selectedLayoutProjectSlug =
    displayCurrentView.type === 'layout'
      ? displayCurrentView.projectSlug
      : undefined;
  const selectedLayoutSlug =
    displayCurrentView.type === 'layout'
      ? displayCurrentView.layoutSlug
      : undefined;
  // `isPending`, not `isLoading`: the layout is UNKNOWN until the query has
  // an answer, whether or not a fetch is in flight. While the persisted cache
  // restores (`PersistQueryClientProvider`), every query sits idle with no
  // data — `isLoading` is false there — and a gate on it mounted the dock's
  // Chat for that frame, then tore it down for the layout's own Chat once the
  // record arrived: the double controller the gate exists to prevent, and a
  // transient `#chat-dock` on the Coding route (#3035 review). A layout route
  // only ever has both slugs, so the query is never disabled here; `isPending`
  // settles on its answer or its error.
  //
  // A failure being re-checked is still an answer. Without that, a failed
  // read mounted the dock, the dock's new observer re-ran the errored query
  // (TanStack loads a no-data query on observer mount regardless of
  // `refetchOnMount`), the query went pending, the dock unmounted, the retry
  // failed, and the cycle repeated about once a second for as long as the
  // layout endpoint failed.
  const selectedLayoutQuery = useProjectLayoutQuery(
    selectedLayoutProjectSlug,
    selectedLayoutSlug,
  );
  const selectedLayoutFailure = useRetainedReadFailure(selectedLayoutQuery);
  const selectedLayout = selectedLayoutQuery.data;
  const selectedLayoutUnknown =
    selectedLayoutQuery.isPending && !selectedLayoutFailure;
  // Derived from the same facts `ProjectLayoutRenderer` dispatches on, not
  // from the `type` word alone: a plugin-contributed layout typed 'chat'
  // renders its own tabs and keeps the ambient regions (#1446), and one typed
  // 'coding' keeps Chat in the dock.
  const layoutChatPlacement =
    displayCurrentView.type === 'chats'
      ? 'center'
      : displayCurrentView.type === 'layout' && !selectedLayoutUnknown
        ? resolveLayoutChatPlacement(selectedLayout)
        : 'none';
  const isChatWorkspaceLayout = layoutChatPlacement === 'viewport';
  // A layout route waits for its type before mounting the ambient controller.
  // This prevents even a loading frame from owning both the dock and the
  // full-screen Chat layout's event listeners/state machine. A dock that held
  // Chat on the page before stays through the wait, so what is typed there is
  // not lost; the answer that mounts a layout's own Chat removes it in the same
  // commit. A phone folds its dock with the page and waits as before.
  const dockHeldChat = useRef(false);
  // Every page has its panels. Where the page shows Chat itself (Chats, Usage,
  // a Chat layout) they hold everything but Chat. A device with one panel at a
  // time shows only a pane the reader asks to open over the page.
  const pageOwnsChat =
    displayCurrentView.type === 'chats' || isChatWorkspaceLayout;
  const showAmbientChatDock =
    !isPanePopOut &&
    (displayCurrentView.type !== 'layout' ||
      !selectedLayoutUnknown ||
      (dockHeldChat.current && !isMobileViewport)) &&
    (!pageOwnsChat ||
      (chatWorkspace.enabled && availableDockSlotPlacements.length > 1));
  useEffect(() => {
    dockHeldChat.current =
      showAmbientChatDock && layoutChatPlacement === 'none';
  }, [showAmbientChatDock, layoutChatPlacement]);
  /**
   * A maximized dock owns the workspace below the toolbar. Layouts that
   * occupy the workspace themselves do not acquire the ambient dock state.
   */
  const isAmbientMobileDockFullscreen =
    !isPanePopOut &&
    isMobileDockFullscreenState({
      isMobile: isMobileViewport,
      isDockOpen: renderedDockState ? renderedDockState.visible : isDockOpen,
      isDockMaximized: renderedDockState
        ? renderedDockState.maximized
        : isDockMaximized,
      isDockOwnedView:
        isDockOwnedViewType(displayCurrentView.type) ||
        Boolean(regionModel?.phoneLayer),
    });
  const isMobileDockFullscreen =
    isAmbientMobileDockFullscreen ||
    (isMobileViewport && isChatWorkspaceLayout);
  const retryHomeSurface = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    if (firstProjectSlug) {
      void queryClient.invalidateQueries({
        queryKey: ['projects', firstProjectSlug, 'layouts'],
      });
    }
  }, [firstProjectSlug, queryClient]);

  const handleSettingsSaved = () => {
    showToast('Settings saved successfully', { tone: 'success' });
  };

  // Keyboard shortcuts
  useKeyboardShortcut(
    'developer.open',
    'd',
    ['cmd', 'shift'],
    'Developer',
    useCallback(() => navigate('/developer'), [navigate]),
    !isPanePopOut,
    10,
  );

  useKeyboardShortcut(
    KERNEL_RESERVED_SHORTCUTS.settings.id,
    KERNEL_RESERVED_SHORTCUTS.settings.binding.key,
    [...KERNEL_RESERVED_SHORTCUTS.settings.binding.modifiers],
    'Toggle settings',
    useCallback(() => {
      if (displayCurrentView.type === 'settings') {
        // A toggle returns to where the user was: the outlet's occupant.
        returnToOutlet();
      } else {
        navigateToView({ type: 'settings' });
      }
    }, [displayCurrentView.type, returnToOutlet, navigateToView]),
    !isPanePopOut,
  );

  useKeyboardShortcut(
    'app.newLayout',
    'n',
    ['cmd'],
    'New project',
    useCallback(() => {
      navigateToView({ type: 'project-new' });
    }, [navigateToView]),
    !isPanePopOut,
  );

  useKeyboardShortcut(
    KERNEL_RESERVED_SHORTCUTS.shortcuts.id,
    KERNEL_RESERVED_SHORTCUTS.shortcuts.binding.key,
    [...KERNEL_RESERVED_SHORTCUTS.shortcuts.binding.modifiers],
    'Show keyboard shortcuts',
    useCallback(() => {
      setShowShortcutsCheatsheet(true);
    }, []),
  );
  // #4407: `?` is the key people try first for a shortcut list. A printable
  // key, so the registry leaves it to any text field that has focus.
  useKeyboardShortcut(
    'app.shortcutsHelp',
    '?',
    QUESTION_MARK_MODIFIERS,
    'Keyboard shortcuts help',
    useCallback(() => {
      setShowShortcutsCheatsheet(true);
    }, []),
  );

  const parentView = useMemo(
    () => getParentView(displayCurrentView),
    [displayCurrentView],
  );
  useKeyboardShortcut(
    'app.escapeUp',
    'Escape',
    NO_SHORTCUT_MODIFIERS,
    'Go up one level',
    useCallback(() => {
      if (parentView) navigateToView(parentView);
    }, [navigateToView, parentView]),
    !isPanePopOut && parentView !== null,
    -100,
  );

  useKeyboardShortcut(
    'dock.cycleMode',
    'm',
    ['cmd', 'shift'],
    'Cycle dock mode',
    useCallback(() => {
      if (availableDockSlotPlacements.length <= 1) return;
      const next =
        availableDockSlotPlacements[
          (availableDockSlotPlacements.indexOf(effectiveDockSlotPlacement) +
            1) %
            availableDockSlotPlacements.length
        ];
      if (!next) return;
      regionModel?.placeSurface('chat', next);
    }, [availableDockSlotPlacements, effectiveDockSlotPlacement, regionModel]),
    !isPanePopOut,
  );

  const splitWorkspace =
    chatWorkspaceEnabled &&
    mainFold &&
    (mainFold.axis === 'vertical'
      ? mainFold.start >= 320 && mainFold.end >= 320
      : mainFold.start >= 240 && mainFold.end >= 280);
  // SHELL-07: `.content-view` is the shell's one scroll container, so its
  // scroll memory belongs here rather than in any route. Keyed on pathname —
  // the same key an in-app navigation and a browser Back both land on.
  const contentViewRef = useRef<HTMLDivElement>(null);
  useScrollRestoration(contentViewRef, routePathname);
  // On a folded display the route outlet keeps its column off the crease
  // (`.fold-avoid-crease`); a split layout inside it snaps to the crease
  // itself instead.
  useFoldSplit(contentViewRef);

  // The routed view. Built once: it is what every route other than `/`
  // renders, and what `/` renders once the home surface has resolved.
  //
  // The boundary is what tells a dialog inside the view that its view was
  // removed rather than that it was closed (#2414): the Home branches below
  // swap this view for other states of the same URL, and a dialog taken down
  // by that swap must not travel history on its way out.
  const routedView =
    chatsPreviewPending || dockProjectSlug ? (
      <HomeRoutePendingSkeleton />
    ) : (
      <DialogHistoryHostBoundary>
        <AppViewContent
          currentView={displayCurrentView}
          stationUnavailable={
            connectionStatus === 'error' || connectionStatus === 'idle'
          }
          agents={agents}
          apiBase={API_BASE}
          availableModels={availableModels}
          defaultModel={appConfig?.defaultModel}
          onNavigate={navigateToView}
          onShowHome={showHome}
          onReturnToOutlet={returnToOutlet}
          onSettingsSaved={handleSettingsSaved}
          projectsLoading={projectsLoading}
          homeContinuation={
            homeSurface.status === 'resolved' ? homeSurface.target : null
          }
        />
      </DialogHistoryHostBoundary>
    );
  // The Home branches of the route outlet, byte-for-byte what `/` rendered
  // before `main` became choosable (#928 C2a): rendered by the Home region
  // shell through `MainRegionSurface`, which is where a null or `home`
  // occupant lands.
  const renderHomeRoute = () =>
    awaitingOwner ? (
      <LazyBoundary
        load={loadHomeWaitingDeviceNotice}
        pending={null}
        surface={{ id: 'waiting-device', label: 'what this device waits for' }}
        componentProps={{}}
      />
    ) : homeSurface.status === 'pending' && !homeSurfaceSettled ? (
      <HomeRoutePendingSkeleton />
    ) : homeSurface.status === 'host-unavailable' ? (
      <HomeRouteHostUnavailable
        reason={homeSurface.reason}
        host={activeConnectionName || API_BASE}
        address={activeConnectionUrl || API_BASE}
      />
    ) : homeSurface.status === 'error' ? (
      <HomeRouteError onRetry={retryHomeSurface} />
    ) : (
      routedView
    );

  const shell = (
    <PushNotificationsProvider value={pushNotifications}>
      <ProjectsProvider>
        <TaskShapingHost />
        <PromptLinkHost />
        {/* The route's Chat placement, for readers outside the layout: the
          region shells suspend the dock's Chat and the Chat chord goes to the
          Coding centre while it owns Chat (`resolveLayoutChatPlacement`). */}
        <LayoutChatPlacementContext.Provider value={layoutChatPlacement}>
          <ChatAuthRecoveryProvider onRequestAuth={handleAuthError}>
            {/* Mobile store builds can wait days for review, so check their selected
          Station's release channel at launch. The Settings surface consumes
          this same React Query key and renders the cached result/action
          without a duplicate request. */}
            {/* archive#2773: a rejected chunk is cached by React forever, and these mount
          above the whole shell — an unguarded 404 after a deploy rebuilt
          dist-ui would blank the app rather than lose one piece of chrome. */}
            <AfterFirstView>
              {/* #2585: tell Station whether this document is being looked
                at, so notification delivery can avoid interrupting a surface
                already in use. */}
              <FocusReporter />
              <LazyBoundary
                load={loadStationLaunchChecks}
                quiet
                componentProps={{ apiBase: API_BASE }}
              />
            </AfterFirstView>
            <LazyBoundary
              load={loadOutboundQueueFlushMount}
              quiet
              componentProps={{ apiBase: API_BASE }}
            />
            <LazyBoundary load={loadServerEvents} quiet componentProps={{}} />
            <div
              ref={workspaceRoot}
              className={
                isPanePopOut ? 'app app--pane-pop-out' : 'app app--with-sidebar'
              }
              data-chat-workspace={chatWorkspace.enabled || undefined}
              data-chat-span-dock={chatWorkspace.spanDock || undefined}
            >
              <ChatWorkspacePreviewContext.Provider value={chatWorkspace}>
                {/* SHELL-14: the shell chrome is already first in DOM order
              (measured: sidebar → toolbar → route → dock), so the keyboard
              defect was not the order — it was that there is no way PAST the
              chrome. This is the first focusable element in the document and
              moves focus into the route's own landmark. It is a button, not
              an `href="#…"` link, because `navigation-store` preserves
              `location.hash` across every navigation: a fragment link would
              stick `#station-main` onto every subsequent URL. */}
                <button
                  type="button"
                  className="skip-to-content"
                  onClick={() => {
                    const main = document.getElementById('station-main');
                    main?.focus();
                    main?.scrollTo({ top: 0 });
                  }}
                >
                  Skip to content
                </button>
                {!isPanePopOut && <ProjectSidebar />}
                <div
                  ref={mainRef}
                  data-workspace-split={
                    splitWorkspace ? mainFold.axis : undefined
                  }
                  className={`app__main${isPanePopOut ? ' app__main--pane-pop-out' : ''}${
                    isMobileDockFullscreen
                      ? ' app__main--mobile-dock-fullscreen'
                      : ''
                  }`}
                >
                  {!isPanePopOut && (
                    <Header
                      currentView={displayCurrentView}
                      onNavigate={navigateToView}
                      showNavigationHistory={showNavigationHistory}
                    />
                  )}
                  <AfterFirstView>
                    <LazyBoundary
                      load={loadStationEvidence}
                      componentProps={{}}
                      pending={null}
                      unavailable={() => null}
                    />
                  </AfterFirstView>
                  <ConnectionBannerSource />
                  <HomeRecoveryBannerSource />
                  <DataFolderBannerSource />
                  <StationDetailsHost />

                  {showShortcutsCheatsheet && (
                    <LazyBoundary
                      load={loadShortcutsCheatsheet}
                      componentProps={{
                        isOpen: true,
                        onClose: () => setShowShortcutsCheatsheet(false),
                      }}
                      opens={{
                        title: 'Keyboard shortcuts',
                        closeLabel: 'Close keyboard shortcuts',
                      }}
                    />
                  )}

                  {/* SHELL-14: the route outlet had no `main` landmark at all — a
                screen reader's landmark list held only the sidebar's `nav`
                and the toolbar's `header`. `tabIndex={-1}` makes it a
                programmatic focus target for the skip control without adding
                a tab stop of its own. */}
                  <main
                    className="main-content"
                    style={
                      isAmbientMobileDockFullscreen
                        ? { visibility: 'hidden' }
                        : undefined
                    }
                    id="station-main"
                    tabIndex={-1}
                    inert={isAmbientMobileDockFullscreen || undefined}
                    aria-hidden={isAmbientMobileDockFullscreen || undefined}
                  >
                    <div
                      className="content-view fold-avoid-crease"
                      ref={contentViewRef}
                    >
                      {[
                        'home',
                        'task',
                        'board',
                        'personal-board',
                        'project',
                        'layout',
                        'workspace-pane',
                        'project-session-board',
                        'project-flow-console',
                      ].includes(displayCurrentView.type) && (
                        <WorkspaceStationState />
                      )}
                      <SetupReturnNotice />
                      {routePathname === '/' ? (
                        // #928 C2a: `/` renders the `main` region's occupant.
                        // Home (the default, and what a null occupant means) is
                        // `renderHomeRoute` above; any other surface renders its
                        // own shell in `main`. Other routes ignore the occupant
                        // and render the routed view; the occupant is kept.
                        <MainRegionSurface
                          occupant={regionModel?.regions.main.occupant ?? null}
                          renderHome={renderHomeRoute}
                        />
                      ) : (
                        <ChatWorkspacePreviewContext.Provider
                          value={pageWorkspace}
                        >
                          {routedView}
                        </ChatWorkspacePreviewContext.Provider>
                      )}
                    </div>
                  </main>
                  {/* A detail view's mobile action bar mounts here, not inside the
                route outlet it is fixed over (DetailFooterSlot.tsx). It follows
                the outlet when the full-screen dock hides it. */}
                  <DetailFooterSlot hidden={isAmbientMobileDockFullscreen} />

                  {!isPanePopOut && (showAmbientChatDock || pageOwnsChat) && (
                    <RegionShells requestedOnly={!showAmbientChatDock} />
                  )}
                  {!isPanePopOut && (
                    <>
                      <CommandPaletteHost />
                      <LazyBoundary
                        load={loadDeferredAppOverlays}
                        componentProps={{}}
                        quiet
                      />
                    </>
                  )}
                  <NativeContextMenuGuard />
                  {/* Single floating voice affordance: the S2S pill. The separate STT
              FAB was unmounted here first — having both rendered two floating
              mics (opposite corners) whenever voice was enabled — and its
              module (`components/voice/GlobalVoiceButton.tsx`) has since been
              deleted, so no caller can bring the second mic back. STT while
              typing remains available via the inline VoiceOrb in the chat
              input. */}
                  {!isPanePopOut && featureSettings.voiceS2SEnabled && (
                    <LazyBoundary
                      load={loadVoicePill}
                      componentProps={{}}
                      quiet
                    />
                  )}
                </div>
              </ChatWorkspacePreviewContext.Provider>
            </div>
            {measureChatWorkspace && (
              <LazyBoundary
                load={loadChatWorkspaceGeometry}
                shareAcrossMounts
                quiet
                componentProps={{
                  root: workspaceRoot,
                  book: mainFold?.axis === 'vertical' ? mainFold : null,
                  onGeometry: setGeometry,
                }}
              />
            )}
          </ChatAuthRecoveryProvider>
        </LayoutChatPlacementContext.Provider>
      </ProjectsProvider>
    </PushNotificationsProvider>
  );
  return (
    <HiddenWarningsPreviewContext.Provider
      value={visibility.flags.has('hidden-warnings')}
    >
      {shell}
    </HiddenWarningsPreviewContext.Provider>
  );
}

function HomeRouteHostUnavailable({
  reason,
  host,
  address,
}: {
  reason: ConnectionFailureReason | null;
  /** The saved connection's short name when one exists, else the URL —
   * `connectionFailureCopy`'s own display contract (archive#3713:
   * "http://localhost:3141 isn't accepting this device" should name the
   * Station the user saved). */
  host: string;
  address: string;
}) {
  if (!address.trim()) {
    return (
      <Empty
        variant="prominent"
        label="Connect to a Station to get started"
        description="Choose a saved Station or add its address."
      />
    );
  }
  return (
    <LazyBoundary
      load={loadHomeRouteHostFailure}
      componentProps={{ reason, host, address }}
      surface={{ id: 'connection-details', label: 'the connection details' }}
      pending={null}
    />
  );
}

function HomeRouteError({ onRetry }: { onRetry: () => void }) {
  // The sidebar names what failed ("Couldn't load projects"); Home, the whole
  // pane, says it once and offers the one Retry.
  return (
    <ErrorState
      variant="prominent"
      title="Couldn't load your workspace"
      onRetry={onRetry}
    />
  );
}

function AppWithStationConnections(props: Parameters<typeof App>[0]) {
  return (
    <StationConnectionsProvider>
      <PluginWorkLanesHost>
        <App {...props} />
      </PluginWorkLanesHost>
    </StationConnectionsProvider>
  );
}

export default AppWithStationConnections;
