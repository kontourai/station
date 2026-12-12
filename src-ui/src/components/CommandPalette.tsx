import { isPendingAttentionItem } from '@kontourai/station-contracts/attention';
import type { PluginCommandEffectContent } from '@kontourai/station-contracts/plugin-command-effect';
import {
  useAgentsQuery,
  useAttentionQuery,
  useMessageSearchQuery,
  usePersonalLayoutsQuery,
  usePluginsQuery,
  usePluginVisibilityQuery,
  useSkillsQuery,
} from '@kontourai/station-sdk';
import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { boardPath } from '../app-shell/board-route';
import { showChatPageOrDock } from '../app-shell/chat-placement';
import { useChatWorkspacePreview } from '../app-shell/chat-workspace-preview';
import { APP_DESTINATION_REGISTRY } from '../app-shell/destination-registry';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { useDeviceSettings } from '../contexts/DeviceSettingsContext';
import {
  evaluateShortcutWhen,
  formatShortcutChord,
  useShortcutRegistry,
} from '../contexts/KeyboardShortcutsContext';
import { KERNEL_RESERVED_SHORTCUTS } from '../contexts/kernelReservedShortcuts';
import { useNavigation } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import {
  openChatIdentitiesSnapshot,
  openChatsStore,
} from '../contexts/open-chats-store';
import { useScopedProjectsQuery } from '../contexts/ProjectsContext';
import { useShowSurface, useShowSurfacePage } from '../contexts/useShowSurface';
import { useActiveStationName } from '../hooks/useActiveStationName';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import { useDeveloperFeatures } from '../hooks/useDeveloperFeatures';
import { useIsMobile } from '../hooks/useIsMobile';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import { useLocale } from '../i18n/LocaleContext';
import { copyToClipboard } from '../lib/clipboard';
import { openConnectionsModal } from '../lib/connectionModalEvents';
import { isComposingKeyEvent } from '../lib/isComposingKeyEvent';
import { openNewChatDraft } from '../lib/newChatIntent';
import { requestReportProblem } from '../lib/reportProblemEvents';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../lib/startup-presentation';
import { requestTroubleshoot } from '../lib/troubleshootEvents';
import { hasLocalStationForProfile } from '../platform/client-origin-surface';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { isApprovalLivePending } from '../utils/attention';
import type {
  formatSettingsMessage,
  localizedSettingsTargetLabel,
  SettingsPaletteCommand,
} from '../views/settings/settings-catalog';
import {
  SETTINGS_DEEP_LINK_PATH,
  settingsDeepLinkParams,
} from '../views/settings/settings-deep-link';
import { useResolvedWorkspacePaneCatalog } from '../workspace-panes/resolvedWorkspacePaneCatalog';
import { presentWorkspacePaneAvailability } from '../workspace-panes/workspacePaneAvailabilityPresentation';
import {
  workspacePaneDirectRoute,
  workspacePaneRequiresLayoutIdentity,
} from '../workspace-panes/workspacePaneDirectRoute';
import { Button } from './Button';
import { commandFrecencyStorage } from './command-frecency-storage';
import {
  commandPaletteLink,
  openChatPermissionCommand,
  useChatPermissionCommand,
} from './command-palette-chat';
import {
  ACTIONS_GROUP,
  ASK_COMMAND_ID,
  ASK_GROUP,
  CHATS_GROUP,
  COPY_LINK_COMMAND_ID,
  emptyQueryGroups,
  GO_TO_GROUP,
  isFrecencyEligible,
  leadWithEmptyQueryActions,
  type PaletteCommand,
  type PaletteGroup,
  parsePaletteQuery,
  rankCommands,
} from './command-palette-utils';
import { useStationRoutesPreview } from './connections/useStationRoutes';
import { Dialog } from './Dialog';
import {
  ArrowRightGlyph,
  CheckGlyph,
  LinkGlyph,
  MessageGlyph,
  SettingsGlyph,
  ShieldGlyph,
  SparkleGlyph,
} from './icons/Glyph';
import { LayoutIcon } from './icons/LayoutIcon';
import { ProjectIcon } from './icons/ProjectIcon';
import { LazyBoundary } from './LazyBoundary';
import {
  type InstalledPluginCommandSource,
  projectPluginPaletteCommands,
} from './plugin-command-registry';
import { destinationIcon } from './project-sidebar/nav-items';
import { useSidebarPillRegions } from './project-sidebar/pill-region-open';
import { sidebarLayoutPaneId } from './project-sidebar/pill-region-placement';
import {
  ResponsiveDialogSurface,
  type ResponsiveDialogSurfaceProps,
} from './ResponsiveDialogSurface';
import { Empty, ErrorState, SkeletonBlock } from './state';
import './CommandPalette.css';

const PaletteOverlayContext = createContext<{
  onClose: () => void;
  sheet: boolean;
} | null>(null);

export function CommandPaletteOverlay({
  onClose,
  sheet = false,
  children,
}: {
  onClose: () => void;
  sheet?: boolean;
  children: ReactNode;
}) {
  return (
    <PaletteOverlayContext.Provider value={{ onClose, sheet }}>
      {children}
    </PaletteOverlayContext.Provider>
  );
}

export function CommandPalettePanel({
  id,
  label,
  onKeyDown,
  bounds,
  coarsePointer = false,
  sheet = false,
  searchRef,
  restoreFocusOnClose,
  children,
}: {
  id?: string;
  label: string;
  onKeyDown: ResponsiveDialogSurfaceProps['onPanelKeyDown'];
  bounds?: Pick<CSSProperties, 'top' | 'left' | 'width' | 'height'>;
  coarsePointer?: boolean;
  sheet?: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  restoreFocusOnClose?: boolean;
  children: ReactNode;
}) {
  const overlay = useContext(PaletteOverlayContext);
  if (!overlay)
    throw new Error('CommandPalettePanel needs CommandPaletteOverlay');
  useLayoutEffect(() => {
    if (initialStartupIsActive())
      return afterInitialStartup(() => searchRef.current?.focus());
  }, [searchRef]);
  return (
    <ResponsiveDialogSurface
      layer="popover"
      historyMode="none"
      sheetGesture={false}
      initialFocusRef={searchRef}
      initialFocusPolicy="always"
      restoreFocusOnClose={restoreFocusOnClose}
      onClose={overlay.onClose}
      ariaLabel={label}
      overlayStyle={
        {
          '--responsive-host-raised-layer': 'var(--layer-palette)',
        } as CSSProperties
      }
      overlayClassName={
        overlay.sheet
          ? 'command-palette-overlay command-palette-overlay--sheet responsive-sheet'
          : 'command-palette-overlay'
      }
      panelAttributes={{ id }}
      panelClassName={[
        'command-palette',
        bounds && 'chat-palette',
        bounds && coarsePointer && 'chat-palette--coarse',
        sheet && 'command-palette--sheet',
      ]
        .filter(Boolean)
        .join(' ')}
      panelStyle={bounds && { ...bounds, maxWidth: bounds.width }}
      onPanelKeyDown={onKeyDown}
    >
      {children}
    </ResponsiveDialogSurface>
  );
}

/** `dock.session1` … `dock.session9` — the ⌘1–⌘9 chat-switch bindings. */
const SESSION_SWITCH_SHORTCUT = /^dock\.session[1-9]$/;
/**
 * The shortcut-backed commands that lead the Actions (`navigation-22` 4): New
 * chat and New project. They keep their live chord; every other shortcut
 * stays under Commands, found by typing.
 */
const LEADING_SHORTCUT_ACTIONS = new Set(['dock.newChat', 'app.newLayout']);
/** Shown beside Go to's Settings row; the destination carries the chord. */
const SETTINGS_SHORTCUT_ID = 'app.settings';
const loadWorkspaceSearch = () => import('./search/WorkspaceSearchPalette');
export function WorkspaceSearchBoundary({
  load = loadWorkspaceSearch,
  ...props
}: {
  load?: typeof loadWorkspaceSearch;
  query: string;
  onQueryChange: (query: string) => void;
  onClose: () => void;
  onCommands?: () => void;
  find?: import('./search/WorkspaceSearchPalette').GlobalFindShell;
  projectId?: string;
  initialFilter?: 'Messages';
}) {
  const frame = (children: ReactNode) => (
    <Dialog
      title="Search this Station"
      closeLabel="Close search"
      historyMode="none"
      onClose={props.onClose}
    >
      {children}
    </Dialog>
  );
  return (
    <LazyBoundary
      load={load}
      componentProps={props}
      pending={frame(<SkeletonBlock count={1} label="Opening search" />)}
      unavailable={(retry) =>
        frame(
          <ErrorState
            title="Search unavailable"
            description="Couldn't load search."
            action={<Button onClick={retry}>Retry search</Button>}
          />,
        )
      }
    />
  );
}
type LegacySearchResult = Pick<
  ReturnType<typeof useMessageSearchQuery>,
  'data' | 'isFetching'
> & { query: string };
/** Unmounting the owning observer cancels its consumed AbortSignal on mode switch. */
function LegacyMessageSearch({
  query,
  onData,
}: {
  query: string;
  onData: (result: LegacySearchResult) => void;
}) {
  const { data, isFetching } = useMessageSearchQuery(query);
  useEffect(() => {
    onData({ query, data, isFetching });
  }, [query, data, isFetching, onData]);
  return null;
}

function settingsScopeDetail(
  scope: SettingsPaletteCommand['scope'],
  locale: Parameters<typeof formatSettingsMessage>[1],
  formatMessage: typeof formatSettingsMessage,
) {
  switch (scope) {
    case 'station':
      return formatMessage('scopeStation', locale);
    case 'defaults':
      return formatMessage('scopeDefaults', locale);
    case 'account':
      return formatMessage('scopeAccount', locale);
    case 'personal':
      return formatMessage('scopePersonal', locale);
    case 'device':
      return formatMessage('scopeDevice', locale);
    case 'mixed':
      return formatMessage('scopeMixed', locale);
    case 'temporary':
      return formatMessage('scopeTemporary', locale);
    case 'informational':
      return formatMessage('scopeInformational', locale);
  }
}

type SettingsLocaleFormatter = {
  formatMessage: typeof formatSettingsMessage;
  targetLabel: typeof localizedSettingsTargetLabel;
};
type SettingsCatalogModule = Pick<
  typeof import('../views/settings/settings-catalog'),
  | 'formatSettingsMessage'
  | 'localizedSettingsTargetLabel'
  | 'settingsPaletteCommands'
>;

const SearchIcon = (
  <svg
    className="command-palette__search-icon"
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </svg>
);

export function CommandPalette() {
  const showSurfacePage = useShowSurfacePage();
  const showSurface = useShowSurface();
  const [open, setOpen] = useState(false);
  const [initialProject, setInitialProject] = useState<string>();
  const [connectedSearch, setConnectedSearch] = useState(false);
  const [workspaceSearch, setWorkspaceSearch] = useState(false);
  const [messagesOnly, setMessagesOnly] = useState(false);
  const [legacySearch, setMessageSearch] = useState<LegacySearchResult>();
  // What was typed, and the text the palette searches for. A leading `>` asks
  // for actions only (`navigation-22` 6) and is not part of the search.
  const [rawQuery, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const { text: query, actionsOnly } = parsePaletteQuery(rawQuery);
  const [activeIndex, setActiveIndex] = useState(0);
  const [debouncedMessageQuery, setDebouncedMessageQuery] = useState('');
  const [paneNotice, setPaneNotice] = useState<{
    label: string;
    stateLabel: string;
    reasonLabel: string;
    actionLabel?: string;
  } | null>(null);
  const [frecencyNotice, setFrecencyNotice] = useState<string | null>(null);
  // #1418/#1419: surfaces a refusal or an abort settled for a plugin
  // command, e.g. "Unsaved changes blocked this navigation."
  const [pluginCommandNotice, setPluginCommandNotice] = useState<string | null>(
    null,
  );
  // Settings has a broad registry and contracts dependency. Keep it out of
  // the shell entry chunk: this projection is useful only while the palette
  // is open, and the actual Settings route stays independently lazy.
  const [settingsCatalog, setSettingsCatalog] =
    useState<SettingsCatalogModule | null>(null);
  const [settingsCatalogLoadState, setSettingsCatalogLoadState] = useState<
    'idle' | 'loading' | 'failed'
  >('loading');

  const returnFocusRef = useRef<HTMLElement[]>([]);
  // archive#3313: previewFlag-gated destinations (Developer, enabled previews)
  // appear here iff their flag is on — same set the sidebar filters with.
  const surfaceVisibilityFlags = useSurfaceVisibilityFlags();

  const {
    navigate,
    setProject,
    setDockState,
    selectedProject,
    selectedProjectLayout,
    activeChat,
    activeConversation,
    isDockOpen,
  } = useNavigation();
  const { getAllShortcuts } = useShortcutRegistry();
  const platformProfile = usePlatformProfile();
  const { isMobile, isDesktop } = platformProfile;
  const offersConnectDevice = hasLocalStationForProfile(platformProfile);
  const stationName = useActiveStationName();
  const { locale } = useLocale();

  useEffect(() => {
    // The initial palette list stays its inexpensive shell projection. Load
    // this large, route-owned inventory only once someone starts searching;
    // that also avoids unrelated live-chat updates rebuilding the index.
    if (!open || query.trim().length === 0 || settingsCatalog) return;
    let cancelled = false;
    setSettingsCatalogLoadState('loading');
    void import('../views/settings/settings-catalog').then(
      ({
        formatSettingsMessage,
        localizedSettingsTargetLabel,
        settingsPaletteCommands,
      }) => {
        if (cancelled) return;
        setSettingsCatalog({
          formatSettingsMessage,
          localizedSettingsTargetLabel,
          settingsPaletteCommands,
        });
        setSettingsCatalogLoadState('idle');
      },
      () => {
        if (cancelled) return;
        // The rest of the palette remains usable if its optional Settings
        // projection cannot arrive. Show that partial result explicitly
        // instead of leaving a misleading empty search state.
        setSettingsCatalogLoadState('failed');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, query, settingsCatalog]);

  const developerFeatures = useDeveloperFeatures();
  const stationRoutesEnabled = useStationRoutesPreview();
  const chatWorkspace = useChatWorkspacePreview().enabled;
  const { developerToolsEnabled } = useDeviceSettings();
  // The operator read, asked only while the palette is open with Developer
  // tools on: it decides whether Device hosts is offered, and no other entry
  // needs it. The query is shared with Settings, so it is one request. Only a
  // successful answer is proof: a refusal or a failure leaves the entry out,
  // including one that follows an earlier success (the query keeps that
  // success's `data`, so `data` alone would keep offering the entry).
  const operatorRead = usePluginVisibilityQuery({
    enabled: open && developerToolsEnabled,
  });
  const isOperator = operatorRead.isSuccess;
  const settingsCommands = useMemo(
    () =>
      settingsCatalog?.settingsPaletteCommands({
        isMobile,
        isDesktop,
        includeSections: chatWorkspace,
        isOperator,
        developerToolsEnabled,
        experimentalTrustEnabled: developerFeatures.trust,
        experimentalStationRoutesEnabled: stationRoutesEnabled,
        chatWorkspaceEnabled: chatWorkspace,
      }) ?? [],
    [
      isMobile,
      isDesktop,
      isOperator,
      settingsCatalog,
      developerToolsEnabled,
      developerFeatures.trust,
      stationRoutesEnabled,
      chatWorkspace,
    ],
  );
  const settingsLocaleFormatter: SettingsLocaleFormatter | null =
    settingsCatalog
      ? {
          formatMessage: settingsCatalog.formatSettingsMessage,
          targetLabel: settingsCatalog.localizedSettingsTargetLabel,
        }
      : null;

  useEffect(() => {
    if (settingsCommands.length === 0) return;
    commandFrecencyStorage.reconcileSettings(
      new Set(settingsCommands.map((command) => command.id)),
    );
  }, [settingsCommands]);

  // Command sources. Palette is global, so these queries are always mounted;
  // they share react-query cache with the views that own them.
  const { data: agents = [] } = useAgentsQuery();
  const { data: projects = [] } = useScopedProjectsQuery();
  const { data: skills = [] } = useSkillsQuery();
  // Apps are the viewer's own Boards: one row each under Go to, beside the
  // sidebar's Apps list.
  const { data: layouts } = usePersonalLayoutsQuery();
  const apps = Array.isArray(layouts) ? layouts : [];
  const { regions: besideRegions, openInRegion } = useSidebarPillRegions();
  const besideRegion = besideRegions.includes('right')
    ? 'right'
    : besideRegions[0];
  // #1418/#1419: read fresh at apply time too (`currentGeneration` below),
  // never from a row captured when the palette opened.
  const { data: plugins = [] } = usePluginsQuery() as {
    data: InstalledPluginCommandSource[];
  };
  const { apiBase } = useApiBase();
  const permissionCommand = useChatPermissionCommand(open && chatWorkspace);
  const { data: attention } = useAttentionQuery(apiBase, {
    enabled: open && chatWorkspace,
  });
  const pendingApprovals =
    open && chatWorkspace
      ? (attention?.items ?? []).filter(
          (item) =>
            item.kind === 'approval' &&
            isPendingAttentionItem(item) &&
            isApprovalLivePending(item),
        )
      : [];
  const approvalCount = pendingApprovals.length;
  // An execution or registry approval can also belong to a Task. Count
  // durable chats only when the host chat store resolves every approval.
  const waitingChats = new Set(
    pendingApprovals.map(({ sessionId }) =>
      sessionId
        ? activeChatsStore.getChatForExecutionSession(sessionId)?.conversationId
        : undefined,
    ),
  );
  const waitingChatCount = waitingChats.has(undefined) ? 0 : waitingChats.size;
  // Captured once per render for the plugin command effect coordinator
  // (station#1418/#1419 review round 2, HIGH): a settlement retried after a
  // Station switch must authenticate for the SAME Station its admission was
  // captured under, or fail fast — never go out silently unauthenticated
  // against whichever Station is active by the time it finally retries.
  const pluginCommandEffectRequestScope = useHostRequestAuthorityScope();
  // SHELL-19: the palette used to advertise "Switch to session 1" … "Switch to
  // session 9" as nine static commands whatever the truth was — there was one
  // session, and eight of those rows ran a handler that returns without doing
  // anything. These are the live open chats, so a row exists iff a chat does.
  //
  // Two deliberate narrowings, both about cost. The projection is identity and
  // label only and keeps its reference when neither changed, so a streaming
  // chat's per-token store notification no longer rebuilds and reranks this
  // whole command index. And the subscription is mounted only while the
  // palette is open: a closed palette renders `null`, so it has no reason to
  // re-render for anything at all.
  const subscribeToOpenChats = useCallback(
    (onStoreChange: () => void) =>
      open ? openChatsStore.subscribe(onStoreChange) : () => {},
    [open],
  );
  const openChats = useSyncExternalStore(
    subscribeToOpenChats,
    openChatIdentitiesSnapshot,
    openChatIdentitiesSnapshot,
  );
  // #1418/#1419: a global "focused chat" signal DOES exist —
  // navigationStore's `activeChat`/`activeConversation` name it, and
  // `isChatInForeground` (hooks/orchestration/chatForeground.ts) treats them
  // as the on-screen chat while a Chat surface is showing.
  // `getChatKeyForExecutionSession` resolves either identifier (chat key,
  // execution session id, or conversationId) against the registered chats.
  // Gated on `isDockOpen` so this never claims a chat is focused while no
  // Chat surface is actually showing it, and it never guesses among several
  // open chats — only the one navigationStore itself calls active.
  //
  // Known gap: `isDockOpen` is incomplete — a full-screen Chat surface never
  // sets it, so a plugin seed-composer command run while Chat is full-screen
  // sees no active chat here. `chatForeground.ts` counts full-screen Chat
  // surfaces for exactly that case; this gate does not use it yet.
  const activeChatId = useMemo(() => {
    if (!isDockOpen) return null;
    const resolved =
      (activeChat
        ? activeChatsStore.getChatKeyForExecutionSession(activeChat)
        : undefined) ??
      (activeConversation
        ? activeChatsStore.getChatKeyForExecutionSession(activeConversation)
        : undefined) ??
      null;
    // Read `openChats` (rather than only listing it as a dependency): it
    // recomputes this whenever `activeChatsStore` changes — exactly when a
    // stale resolution here (e.g. a chat's conversationId just got assigned)
    // needs recomputing — and it never claims a chat still registered under
    // a stale key is "focused" once it is actually gone from the open list.
    if (resolved && !openChats.some((chat) => chat.sessionId === resolved)) {
      return null;
    }
    return resolved;
  }, [isDockOpen, activeChat, activeConversation, openChats]);
  const pluginPaletteCommands = useMemo(
    () =>
      projectPluginPaletteCommands(plugins, {
        activeChatId,
        hasProject: Boolean(selectedProject),
        // No global "current session"/"current task" concept reaches the
        // palette either (#1361 gap, same reasoning as above); never claim
        // availability this surface cannot prove.
        hasSession: false,
        hasTask: false,
        // A destination's retired ids still name it (`registry` is Apps).
        destinationIds: new Set(
          APP_DESTINATION_REGISTRY.getPalette(surfaceVisibilityFlags).flatMap(
            (destination) => [destination.id, ...(destination.aliases ?? [])],
          ),
        ),
        occupiedCommandIds: new Set(),
      }),
    [plugins, activeChatId, selectedProject, surfaceVisibilityFlags],
  );
  const pluginGenerationByName = useMemo(
    () => new Map(plugins.map((plugin) => [plugin.name, plugin])),
    [plugins],
  );
  const runPluginCommand = useCallback(
    (command: (typeof pluginPaletteCommands)[number]) => {
      const { contribution, pluginName, installationGeneration } = command;
      if (!installationGeneration) return;
      const currentGeneration = () =>
        pluginGenerationByName.get(pluginName)?.installationGeneration ??
        undefined;
      const notify = (message: string) => setPluginCommandNotice(message);
      const context =
        selectedProject || activeChatId
          ? {
              ...(selectedProject ? { projectSlug: selectedProject } : {}),
              ...(activeChatId ? { activeChatSessionId: activeChatId } : {}),
            }
          : undefined;
      if (contribution.intent.kind === 'navigate') {
        const surfaceId = contribution.intent.surfaceId;
        void import('./plugin-command-effect-transport').then(
          ({ getPluginCommandEffectCoordinator }) => {
            getPluginCommandEffectCoordinator().runCommand({
              apiBase,
              requestScope: pluginCommandEffectRequestScope,
              pluginId: pluginName,
              commandId: contribution.id,
              installationGeneration,
              target: { kind: 'destination', destinationId: surfaceId },
              context,
              currentGeneration,
              notify,
              apply: (content: PluginCommandEffectContent) => {
                if (content.kind !== 'navigate') return false;
                const destination = APP_DESTINATION_REGISTRY.get(
                  content.destinationId,
                );
                if (!destination) return false;
                // Match a built-in palette destination: region surfaces use
                // the page verb, which updates the RegionModel directly and
                // does not enter navigate()'s asynchronous guard flow. Guard
                // preflight below remains specific to route destinations.
                if (destination.regionSurface) {
                  showSurfacePage(destination.regionSurface);
                  return true;
                }
                // Owner decision (#1419): a plugin-command navigation settles
                // `aborted` with a notice rather than opening the async
                // discard-changes dialog `navigate()` would otherwise run —
                // the local effect stays one synchronous step. Answered for
                // THIS target: `wouldNavigationGuardBlock` shares the exact
                // predicate `navigate()` itself uses, so a guard that would
                // never actually run (same pathname, no guard registered)
                // never blocks this command either.
                if (
                  navigationStore.wouldNavigationGuardBlock(destination.route)
                ) {
                  notify(
                    'Unsaved changes are blocking navigation. This command was cancelled.',
                  );
                  return false;
                }
                if (destination.palette?.params) {
                  navigate(destination.route, destination.palette.params);
                } else {
                  navigate(destination.route);
                }
                return true;
              },
            });
          },
        );
        return;
      }
      // contribution.intent.kind === 'seed-composer' (the registry marks
      // every other kind unavailable, so `run` never reaches this otherwise).
      if (!activeChatId) return;
      const draft = activeChatsStore.captureComposerDraft(activeChatId);
      if (!draft) {
        notify('This chat is no longer open. The command was cancelled.');
        return;
      }
      void import('./plugin-command-effect-transport').then(
        ({ getPluginCommandEffectCoordinator }) => {
          getPluginCommandEffectCoordinator().runCommand({
            apiBase,
            requestScope: pluginCommandEffectRequestScope,
            pluginId: pluginName,
            commandId: contribution.id,
            installationGeneration,
            target: { kind: 'composer', sessionId: activeChatId },
            context,
            currentGeneration,
            notify,
            apply: (content: PluginCommandEffectContent) =>
              content.kind === 'seed-composer' &&
              draft.replaceInputIfUnchanged(content.text),
          });
        },
      );
    },
    [
      apiBase,
      pluginCommandEffectRequestScope,
      activeChatId,
      selectedProject,
      pluginGenerationByName,
      navigate,
      showSurfacePage,
    ],
  );
  const frecency = useSyncExternalStore(
    commandFrecencyStorage.subscribe,
    commandFrecencyStorage.read,
    commandFrecencyStorage.read,
  );
  // A palette keystroke must not start a transcript request. The deferred
  // value both debounces dispatch (200ms) and changes the react-query key, so
  // TanStack Query receives the previous request's AbortSignal on replacement.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedMessageQuery(query), 200);
    return () => window.clearTimeout(timer);
  }, [query]);
  const messageSearch = legacySearch?.data;
  const messageMatches = messageSearch?.matches ?? [];
  const remoteSearchStates =
    messageSearch?.instances.filter(
      (instance) => instance.instanceId !== 'local',
    ) ?? [];
  const deferredRemoteInstanceCount = messageSearch?.deferredInstanceCount ?? 0;
  const paneCatalog = useResolvedWorkspacePaneCatalog(selectedProject ?? '');

  // Capture the return target at the moment the palette is *asked* for, not in
  // the effect that reacts to `open`. The input carries `autoFocus`, which
  // React applies while committing the palette's DOM — before any effect runs
  // so an effect-time `document.activeElement` reads the palette's own input
  // and the restore has nothing outside the palette to return to.
  //
  // A pointer or touch opener passes itself as `detail.trigger`: a tapped
  // button is not focused on every touch platform, so `activeElement` alone
  // would miss it (#4694).
  const openPalette = useCallback(
    (event?: Event) => {
      const trigger =
        event instanceof CustomEvent &&
        event.detail?.trigger instanceof HTMLElement
          ? event.detail.trigger
          : null;
      const projectId =
        event instanceof CustomEvent ? event.detail?.projectId : undefined;
      if (projectId && !surfaceVisibilityFlags.has('global-find')) return;
      if (projectId) event?.preventDefault();
      const messages =
        event instanceof CustomEvent && event.type === 'open-message-search';
      setInitialProject(projectId);
      setConnectedSearch(false);
      setWorkspaceSearch(messages);
      setMessagesOnly(messages);
      if (messages)
        setQuery(
          typeof event.detail?.query === 'string' ? event.detail.query : '',
        );
      returnFocusRef.current = captureReturnFocus(trigger);
      setOpen(true);
    },
    [surfaceVisibilityFlags],
  );

  useKeyboardShortcut(
    KERNEL_RESERVED_SHORTCUTS.commandPalette.id,
    KERNEL_RESERVED_SHORTCUTS.commandPalette.binding.key,
    [...KERNEL_RESERVED_SHORTCUTS.commandPalette.binding.modifiers],
    'Open command palette',
    () => openPalette(),
  );

  // Allow non-keyboard surfaces (e.g. the status bar) to open the palette.
  useEffect(() => {
    window.addEventListener('open-command-palette', openPalette);
    window.addEventListener('open-project-search', openPalette);
    window.addEventListener('open-message-search', openPalette);
    return () => {
      window.removeEventListener('open-project-search', openPalette);
      window.removeEventListener('open-message-search', openPalette);
      window.removeEventListener('open-command-palette', openPalette);
    };
  }, [openPalette]);

  const close = useCallback(() => {
    const opener = returnFocusRef.current;
    returnFocusRef.current = [];
    if (opener.length) restoreReturnFocus(opener);
    setOpen(false);
    setWorkspaceSearch(false);
    setConnectedSearch(false);
    setQuery('');
    setActiveIndex(0);
    setPaneNotice(null);
    setFrecencyNotice(null);
  }, []);

  const runCommand = useCallback(
    (command: PaletteCommand, options: { beside?: boolean } = {}) => {
      // The shortcut registry is authoritative about disabled and contextual
      // availability. The palette may have indexed a row before focus changed,
      // so consult its live guard here — the one execution choke point — before
      // closing, invoking a raw handler, or recording frecency.
      if (command.canExecute && !command.canExecute()) return;
      if (command.closeOnRun !== false) close();
      // ⌘Enter opens beside where a row can; any other row opens as Enter does.
      if (options.beside && command.beside) command.beside();
      else command.run();
      if (isFrecencyEligible(command)) {
        commandFrecencyStorage.record(command.id);
      }
    },
    [close],
  );

  const copyLink = useCallback(async () => {
    const copied = await copyToClipboard(commandPaletteLink(apiBase));
    setFrecencyNotice(copied ? 'Link copied.' : 'Could not copy the link.');
  }, [apiBase]);

  useEffect(() => {
    if (
      !open ||
      !chatWorkspace ||
      workspaceSearch ||
      connectedSearch ||
      messagesOnly
    )
      return;
    const onCopy = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'c' ||
        isComposingKeyEvent(event) ||
        !(event.target instanceof HTMLElement) ||
        !event.target.closest('.command-palette, .global-find') ||
        (event.target instanceof HTMLInputElement &&
          event.target.selectionStart !== event.target.selectionEnd) ||
        window.getSelection()?.toString()
      )
        return;
      event.preventDefault();
      void copyLink();
    };
    window.addEventListener('keydown', onCopy);
    return () => window.removeEventListener('keydown', onCopy);
  }, [
    open,
    chatWorkspace,
    workspaceSearch,
    connectedSearch,
    messagesOnly,
    copyLink,
  ]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [];

    // The shortcut editor and command palette consume the same live command
    // registry. A customized binding changes how a command is invoked, never
    // whether the command exists.
    for (const shortcut of getAllShortcuts()) {
      if (shortcut.id === 'command-palette') continue;
      // The ⌘1–⌘9 bindings stay registered (and stay listed in the shortcuts
      // cheatsheet, which is a keyboard reference); what they must not do is
      // masquerade as nine navigable destinations here. The Chats group below
      // carries the ones that exist.
      if (SESSION_SWITCH_SHORTCUT.test(shortcut.id)) continue;
      // Go to's Settings row opens the same place and shows this chord.
      if (shortcut.id === SETTINGS_SHORTCUT_ID) continue;
      const canExecute = () =>
        (shortcut.id === KERNEL_RESERVED_SHORTCUTS.desktopQuit.id ||
          !shortcut.disabled) &&
        (!shortcut.when || evaluateShortcutWhen(shortcut.when));
      list.push({
        id: `command:${shortcut.id}`,
        label: shortcut.description,
        group: LEADING_SHORTCUT_ACTIONS.has(shortcut.id)
          ? ACTIONS_GROUP
          : 'Commands',
        keywords: ['command', 'shortcut', shortcut.id],
        shortcut: shortcut.disabled
          ? undefined
          : formatShortcutChord(shortcut.modifiers, shortcut.key),
        disabled: !canExecute(),
        canExecute,
        run: shortcut.handler,
      });
    }

    // Actions
    if (chatWorkspace) {
      list.push({
        id: COPY_LINK_COMMAND_ID,
        label: 'Copy link',
        group: ACTIONS_GROUP,
        icon: <LinkGlyph />,
        shortcut: formatShortcutChord(['cmd'], 'c'),
        keywords: ['url', 'share page', 'share chat'],
        closeOnRun: false,
        run: () => void copyLink(),
      });
      if (permissionCommand) {
        list.push({
          id: 'action:chat-permission-mode',
          label: 'Change this chat’s permission mode',
          group: ACTIONS_GROUP,
          icon: <ShieldGlyph />,
          detail: `Currently ${permissionCommand.modeLabel}`,
          keywords: ['permissions', 'approval mode', 'sandbox'],
          run: () => openChatPermissionCommand(permissionCommand),
        });
      }
      if (approvalCount > 0) {
        const count = waitingChatCount || approvalCount;
        const label = waitingChatCount ? 'chat' : 'approval';
        list.push({
          id: 'action:review-approvals',
          label: 'Review pending approvals',
          group: ACTIONS_GROUP,
          icon: <CheckGlyph />,
          keywords: [
            'permissions',
            'approval requests',
            'waiting for approval',
          ],
          detail:
            count === 1
              ? `1 ${label} is waiting on you`
              : `${count} ${label}s are waiting on you`,
          run: () => navigate('/notifications', { category: 'approval' }),
        });
      }
    }
    // SHELL-19: "New chat" appeared twice — once from the ⌘T shortcut, which
    // starts one, and once here as an Action whose `run` was byte-identical to
    // "Open chat dock" below. Two labels for one behaviour, one of them a
    // promise the handler did not keep; the shortcut-derived row is the one
    // that actually opens a new chat, so this duplicate is gone.
    list.push({
      id: 'action:open-dock',
      label: 'Open chat dock',
      group: ACTIONS_GROUP,
      keywords: ['chat', 'dock', 'open', 'new'],
      run: () => showChatPageOrDock(() => setDockState(true)),
    });
    // Connect a device and Add a provider lead the Actions beside New chat
    // and New project (`navigation-22` 4). Connect a device is the Station
    // menu's own: it asks the connections dialog to invite another device, and
    // is left out where this device has no Station of its own to invite to.
    if (offersConnectDevice) {
      list.push({
        id: 'action:connect-device',
        label: 'Connect a device',
        group: ACTIONS_GROUP,
        kind: 'Station',
        keywords: ['connect', 'device', 'pair', 'phone', 'invite', 'add'],
        run: () => openConnectionsModal({ mode: 'pair-host' }),
      });
    }
    list.push({
      id: 'action:add-provider',
      label: 'Add a provider',
      group: ACTIONS_GROUP,
      kind: 'Customize',
      keywords: ['provider', 'model', 'api key', 'connect', 'add'],
      run: () => navigate('/customize/providers/new'),
    });
    // #4470: starts a troubleshooting conversation with the Station
    // Assistant (`TroubleshootHost`, same overlays chunk). With no usable
    // engine it falls back to Report a problem and the CLI command.
    list.push({
      id: 'action:troubleshoot',
      label: 'Troubleshoot an issue',
      group: ACTIONS_GROUP,
      keywords: [
        'troubleshoot',
        'triage',
        'bug',
        'broken',
        'not working',
        'crash',
        'help',
        'support',
        'debug',
      ],
      run: () => requestTroubleshoot(),
    });
    // #766 item 4: opens the Report-a-problem dialog (hosted by
    // `ReportProblemHost` in the same overlays chunk), which previews the
    // captured context before the user chooses GitHub issue or local bundle.
    list.push({
      id: 'action:report-problem',
      label: 'Report a problem',
      group: ACTIONS_GROUP,
      keywords: ['report', 'problem', 'bug', 'feedback', 'issue', 'github'],
      run: () => requestReportProblem(),
    });
    list.push({
      id: 'action:reset-command-history',
      label: 'Reset command history',
      group: ACTIONS_GROUP,
      keywords: ['history', 'frecency', 'recent', 'privacy', 'device'],
      closeOnRun: false,
      run: () => {
        setFrecencyNotice(
          commandFrecencyStorage.reset()
            ? 'Command history reset on this device.'
            : 'Command history could not be reset on this device.',
        );
      },
    });

    // Navigation (static)
    for (const destination of APP_DESTINATION_REGISTRY.getPalette(
      surfaceVisibilityFlags,
    )) {
      const params = destination.palette?.params;
      const goTo = destination.palette?.goTo;
      // The Station page is reached by the Station's own name; its registry
      // label stays what a typed "station" finds.
      const label =
        destination.id === 'station' && stationName
          ? stationName
          : (goTo?.label ?? destination.label());
      const settingsChord =
        destination.id === 'settings'
          ? getAllShortcuts().find(
              (shortcut) =>
                shortcut.id === SETTINGS_SHORTCUT_ID && !shortcut.disabled,
            )
          : undefined;
      list.push({
        id: `nav:${destination.id}`,
        label,
        group: GO_TO_GROUP,
        icon: destination.icon ? destinationIcon(destination.icon) : undefined,
        kind: goTo?.kind,
        goToOrder: goTo?.order,
        shortcut: settingsChord
          ? formatShortcutChord(settingsChord.modifiers, settingsChord.key)
          : undefined,
        detail: destination.palette?.detail,
        keywords: [
          ...(destination.keywords ?? []),
          ...(label === destination.label() ? [] : [destination.label()]),
        ],
        run: () => {
          // A `regionSurface` destination is a place (Activity; Home, when a
          // palette entry is registered for it): go to its page, the same
          // verb as its sidebar row.
          if (destination.regionSurface) {
            showSurfacePage(destination.regionSurface);
            return;
          }
          if (params) navigate(destination.route, { ...params });
          else navigate(destination.route);
        },
      });
    }

    // Plugin commands (#1418/#1419): a row is not authority — every effect
    // still needs the server's own admission — so an unavailable row stays
    // visible with an exact reason rather than disappearing or silently
    // failing when chosen.
    for (const command of pluginPaletteCommands) {
      const unavailableReason = command.unavailableReason;
      list.push({
        id: command.paletteId,
        label: command.contribution.title,
        group: 'Plugins',
        keywords: [
          command.pluginName,
          ...(command.contribution.keywords ?? []),
        ],
        detail: unavailableReason ?? command.contribution.subtitle,
        disabled: unavailableReason !== null,
        run: () => {
          if (unavailableReason !== null) return;
          runPluginCommand(command);
        },
      });
    }

    // Generated from the rendered-settings catalog, never DOM text or a
    // second parallel list. An unavailable row remains an explanation rather
    // than a disabled navigation that silently does nothing.
    for (const setting of settingsCommands) {
      list.push({
        id: setting.id,
        label:
          settingsLocaleFormatter && setting.highlight
            ? settingsLocaleFormatter.formatMessage('paletteTitle', locale, {
                target: settingsLocaleFormatter.targetLabel(
                  setting.highlight,
                  locale,
                ),
              })
            : setting.label,
        group: settingsLocaleFormatter
          ? settingsLocaleFormatter.formatMessage('paletteGroup', locale)
          : 'Settings',
        keywords: [...setting.keywords],
        matchContiguous: chatWorkspace,
        icon:
          setting.view === 'permissions' ? <ShieldGlyph /> : <SettingsGlyph />,
        detail:
          chatWorkspace && setting.id === 'settings:section:permissions'
            ? 'Settings › Permissions · default mode, allowed commands, network'
            : !setting.highlight
              ? `Settings › ${setting.label}`
              : settingsLocaleFormatter
                ? setting.unavailable
                  ? settingsLocaleFormatter.formatMessage(
                      setting.unavailableReason === 'desktop'
                        ? 'unavailableDesktop'
                        : 'unavailableMobile',
                      locale,
                    )
                  : settingsScopeDetail(
                      setting.scope,
                      locale,
                      settingsLocaleFormatter.formatMessage,
                    )
                : '',
        closeOnRun: !setting.unavailable,
        disabled: setting.unavailable,
        run: () => {
          if (setting.unavailable) {
            setPaneNotice({
              label:
                (setting.highlight &&
                  settingsLocaleFormatter?.targetLabel(
                    setting.highlight,
                    locale,
                  )) ||
                setting.label,
              stateLabel:
                settingsLocaleFormatter?.formatMessage(
                  'unavailableStatus',
                  locale,
                ) ?? 'Unavailable',
              reasonLabel:
                settingsLocaleFormatter?.formatMessage(
                  setting.unavailableReason === 'desktop'
                    ? 'unavailableDesktop'
                    : 'unavailableMobile',
                  locale,
                ) ?? '',
            });
            return;
          }
          navigate(
            SETTINGS_DEEP_LINK_PATH,
            setting.highlight
              ? settingsDeepLinkParams({
                  view: setting.view,
                  highlight: setting.highlight,
                })
              : { view: setting.view },
          );
        },
      });
    }

    // Chats — one row per open chat, from the store the dock renders.
    for (const chat of openChats) {
      list.push({
        id: `chat:${chat.sessionId}`,
        label: chat.label,
        group: CHATS_GROUP,
        icon: <MessageGlyph />,
        keywords: [
          'chat',
          'session',
          'switch',
          ...(chat.agentSlug ? [chat.agentSlug] : []),
          ...(chat.projectSlug ? [chat.projectSlug] : []),
        ],
        run: () => openChatsStore.focus({ sessionId: chat.sessionId }),
      });
    }

    // Projects
    for (const project of projects) {
      if (!project?.slug) continue;
      list.push({
        id: `project:${project.slug}`,
        label: project.name || project.slug,
        group: GO_TO_GROUP,
        icon: <ProjectIcon project={project} size={16} fallback="initials" />,
        kind: 'Project',
        goToOrder: 30,
        keywords: ['project', project.slug],
        run: () => setProject(project.slug),
      });
    }

    // Apps → their own screen; ⌘Enter opens one beside the page where a dock
    // region can hold it.
    for (const app of apps as Array<{
      id: string;
      slug: string;
      name?: string;
      icon?: string;
    }>) {
      if (!app?.slug) continue;
      const paneId = sidebarLayoutPaneId({ kind: 'board', layoutId: app.id });
      list.push({
        id: `app:${app.slug}`,
        label: app.name || app.slug,
        group: GO_TO_GROUP,
        icon: (
          <LayoutIcon
            layout={{ name: app.name || app.slug, icon: app.icon }}
            size={16}
          />
        ),
        kind: 'App',
        goToOrder: 40,
        keywords: ['app', app.slug],
        run: () => navigate(boardPath(app.slug)),
        beside:
          paneId && besideRegion
            ? () => openInRegion(paneId, besideRegion)
            : undefined,
      });
    }

    // Workspace Pane options remain in the same ranking and listbox model as
    // all other commands. An unavailable pane reveals its resolver-backed
    // state and bounded action without trying to mount a renderer.
    for (const entry of paneCatalog.entries) {
      const presentation = presentWorkspacePaneAvailability(
        entry.availability,
        entry.rendererGate,
        entry.rendererResolution,
      );
      const route =
        entry.instance && selectedProject
          ? workspacePaneDirectRoute(
              selectedProject,
              entry.descriptor,
              entry.instance,
              selectedProjectLayout,
            )
          : null;
      const available = presentation.state === 'available' && route !== null;
      const needsSelectedLayout =
        workspacePaneRequiresLayoutIdentity(entry.descriptor) && route === null;
      list.push({
        id: `workspace-pane:${entry.instance?.instanceId ?? entry.descriptor.id}`,
        label: entry.descriptor.name,
        group: 'Workspace panes',
        keywords: [
          'workspace',
          'pane',
          entry.descriptor.id,
          presentation.state,
          presentation.reasonCode,
        ],
        detail: needsSelectedLayout
          ? 'Layout needed: Open this Project layout before using this pane.'
          : `${presentation.stateLabel}: ${presentation.reasonLabel}`,
        closeOnRun: available,
        disabled: needsSelectedLayout,
        run: () => {
          if (available && route) {
            navigate(route);
            return;
          }
          setPaneNotice(
            needsSelectedLayout
              ? {
                  label: entry.descriptor.name,
                  stateLabel: 'Layout needed',
                  reasonLabel:
                    'Open this Project layout before using this pane.',
                }
              : {
                  label: entry.descriptor.name,
                  stateLabel: presentation.stateLabel,
                  reasonLabel: presentation.reviewExtensions
                    ? 'Review extension access in this Project’s pane picker or the current Station’s details.'
                    : presentation.reasonLabel,
                  actionLabel: presentation.actionLabel,
                },
          );
        },
      });
    }

    // Agents → /agents/{slug}
    for (const agent of agents as Array<{ slug: string; name?: string }>) {
      if (!agent?.slug) continue;
      list.push({
        id: `agent:${agent.slug}`,
        label: agent.name || agent.slug,
        group: 'Agents',
        keywords: ['agent', agent.slug],
        run: () => navigate(`/agents/${encodeURIComponent(agent.slug)}`),
      });
    }

    // Skills → /skills/{name}
    for (const skill of skills as Array<{ id?: string; name?: string }>) {
      const name = skill?.name || skill?.id;
      if (!name) continue;
      list.push({
        id: `skill:${name}`,
        label: name,
        group: 'Skills',
        keywords: ['skill', 'guidance'],
        run: () => navigate(`/skills/${encodeURIComponent(name)}`),
      });
    }

    // Transcript content is deliberately its own result group. Excerpts are
    // plain React text children below; no HTML string or innerHTML path exists
    // for model output, including when it contains markup-looking characters.
    if (query.trim().length >= 2) {
      for (const match of messageMatches) {
        if (!match.agentSlug) continue;
        const remote =
          match.sourceInstanceId && match.sourceInstanceName
            ? {
                sourceInstanceId: match.sourceInstanceId,
                sourceInstanceName: match.sourceInstanceName,
              }
            : undefined;
        list.push({
          id: `message:${match.sourceInstanceId ?? 'local'}:${match.conversationId}:${match.messageId}`,
          label: match.excerpt,
          group: 'Messages',
          detail: remote
            ? `${match.role === 'user' ? 'You' : 'Agent'} · On ${remote.sourceInstanceName} · Remote opening is not available here; review its connection.`
            : `${match.role === 'user' ? 'You' : 'Agent'} · Project: ${match.projectSlug ?? 'No project'} · Engine: ${match.engine ?? 'Unknown'}`,
          closeOnRun: !remote,
          run: () =>
            openChatsStore.focus({
              conversationId: match.conversationId,
              agentSlug: match.agentSlug,
              projectSlug: match.projectSlug,
              messageId: match.messageId,
              ...remote,
            }),
        });
      }
    }

    return list;
  }, [
    agents,
    projects,
    apps,
    besideRegion,
    openInRegion,
    offersConnectDevice,
    stationName,
    skills,
    navigate,
    setProject,
    setDockState,
    getAllShortcuts,
    paneCatalog.entries,
    selectedProject,
    selectedProjectLayout,
    messageMatches,
    openChats,
    query,
    surfaceVisibilityFlags,
    settingsCommands,
    settingsLocaleFormatter,
    locale,
    pluginPaletteCommands,
    runPluginCommand,
    showSurfacePage,
    chatWorkspace,
    copyLink,
    permissionCommand,
    approvalCount,
    waitingChatCount,
  ]);

  // A leading `>` narrows the search to the Actions.
  const searched = useMemo(
    () =>
      actionsOnly
        ? commands.filter((command) => command.group === ACTIONS_GROUP)
        : commands,
    [actionsOnly, commands],
  );
  const ranked = useMemo(
    () => rankCommands(query, searched, frecency),
    [query, searched, frecency],
  );
  const isEmptyQuery = query.trim().length === 0 && !actionsOnly;
  const isMobileLayout = useIsMobile();
  const coarsePointer = useCoarsePointer();
  // Keyboard hints (the footer, the Esc key and a row's chord) mean nothing to
  // a finger, so one condition hides them together.
  const showKeyboardHints = !coarsePointer && !isMobileLayout;
  // `>` with nothing after it lists the Actions in the order the empty palette
  // leads with, then the rest as they were ranked.
  const listed = useMemo(
    () =>
      actionsOnly && query.trim().length === 0
        ? leadWithEmptyQueryActions(ranked)
        : ranked,
    [actionsOnly, query, ranked],
  );
  const askText = query.trim();
  const ask = useMemo<PaletteCommand | undefined>(() => {
    if (actionsOnly || !askText) return undefined;
    return {
      id: ASK_COMMAND_ID,
      label: chatWorkspace
        ? `Ask Station: “${askText}”`
        : `Ask Station about “${askText}”`,
      group: ASK_GROUP,
      detail: chatWorkspace
        ? 'Open a new chat draft with your question'
        : undefined,
      shortcut: chatWorkspace
        ? formatShortcutChord(['cmd'], 'Enter')
        : undefined,
      icon: chatWorkspace ? <SparkleGlyph /> : undefined,
      // A draft in a new chat, never a sent turn: the person reads it first.
      run: () => {
        void openNewChatDraft({ initialPrompt: askText }, () =>
          showChatPageOrDock(() => setDockState(true)),
        );
      },
    };
  }, [actionsOnly, askText, chatWorkspace, setDockState]);
  const canOfferAsk =
    settingsCatalogLoadState !== 'failed' &&
    !!settingsCatalog &&
    (askText.length < 2 ||
      (legacySearch?.query === query && !legacySearch.isFetching));
  const groups = useMemo<PaletteGroup[]>(() => {
    if (isEmptyQuery) return emptyQueryGroups(commands);
    if (!chatWorkspace || actionsOnly) {
      return [
        {
          label: actionsOnly ? ACTIONS_GROUP : '',
          commands: ask ? [...listed, { ...ask, score: 0 }] : listed,
        },
      ];
    }
    if (listed.length === 0) {
      return ask && canOfferAsk
        ? [{ label: 'No matching commands', commands: [{ ...ask, score: 0 }] }]
        : [];
    }
    const settings = listed.filter((command) =>
      command.id.startsWith('settings:'),
    );
    const actions = listed.filter((command) => command.group === ACTIONS_GROUP);
    const other = listed.filter(
      (command) =>
        !command.id.startsWith('settings:') && command.group !== ACTIONS_GROUP,
    );
    return [
      { label: settings[0]?.group ?? '', commands: settings },
      { label: ACTIONS_GROUP, commands: actions },
      { label: '', commands: other },
    ].filter((group) => group.commands.length > 0);
  }, [
    isEmptyQuery,
    commands,
    listed,
    actionsOnly,
    ask,
    canOfferAsk,
    chatWorkspace,
  ]);
  // The rows in the order they are drawn. Arrow keys, Enter and the
  // announced option all index this list, so the highlighted row is the one
  // that runs even when grouping reorders the ranked results.
  const ordered = useMemo(
    () => groups.flatMap((group) => group.commands),
    [groups],
  );

  // Clamp the highlight whenever the result set changes.
  useEffect(() => {
    setActiveIndex((i) => {
      if (ordered.length === 0) return 0;
      return Math.min(i, ordered.length - 1);
    });
  }, [ordered.length]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (
        chatWorkspace &&
        (e.target !== searchRef.current || isComposingKeyEvent(e))
      )
        return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (ordered.length) {
          const step = e.key === 'ArrowDown' ? 1 : -1;
          const next = (activeIndex + step + ordered.length) % ordered.length;
          setActiveIndex(next);
          document
            .getElementById(`command-palette-option-${next}`)
            ?.scrollIntoView?.({ block: 'nearest' });
        }
        return;
      }
      if (e.key === 'Enter' && !isComposingKeyEvent(e)) {
        e.preventDefault();
        const selected = ordered[activeIndex];
        if (selected) runCommand(selected, { beside: e.metaKey || e.ctrlKey });
      }
    },
    [ordered, activeIndex, chatWorkspace, runCommand],
  );

  if (!open) return null;
  if (
    surfaceVisibilityFlags.has('global-find') &&
    !connectedSearch &&
    !messagesOnly
  )
    return (
      <WorkspaceSearchBoundary
        key={JSON.stringify([
          pluginCommandEffectRequestScope?.authorityKey,
          initialProject,
        ])}
        query={rawQuery}
        onQueryChange={setQuery}
        onClose={close}
        projectId={initialProject}
        find={{
          commands,
          openChats,
          showSession: (id) => showSurface('chat', { session: id }),
          frecency,
          runCommand,
          ask,
          keyboardLegend: showKeyboardHints ? <PaletteKeyLegend /> : undefined,
          projects,
          selectedProject,
          connectedSearch: () => setConnectedSearch(true),
          notice: paneNotice
            ? [
                paneNotice.label,
                paneNotice.stateLabel,
                paneNotice.reasonLabel,
                paneNotice.actionLabel,
              ]
                .filter(Boolean)
                .join(' · ')
            : pluginCommandNotice || frecencyNotice,
          settingsState: settingsCatalogLoadState,
        }}
      />
    );
  if (workspaceSearch)
    return (
      <WorkspaceSearchBoundary
        query={rawQuery}
        onQueryChange={setQuery}
        onClose={close}
        onCommands={messagesOnly ? undefined : () => setWorkspaceSearch(false)}
        initialFilter={messagesOnly ? 'Messages' : undefined}
      />
    );

  // Flat index across groups for aria-selected / highlight tracking.
  let flatIndex = -1;

  return (
    <CommandPaletteOverlay onClose={close} sheet={isMobileLayout}>
      <LegacyMessageSearch
        query={debouncedMessageQuery}
        onData={setMessageSearch}
      />
      <CommandPalettePanel
        sheet={isMobileLayout}
        searchRef={searchRef}
        label={
          connectedSearch ? 'Search connected Stations' : 'Command palette'
        }
        onKeyDown={onKeyDown}
      >
        <div className="command-palette__input-row">
          <Button
            variant="secondary"
            onClick={() =>
              connectedSearch
                ? setConnectedSearch(false)
                : setWorkspaceSearch(true)
            }
          >
            {connectedSearch
              ? 'Back to Station search'
              : 'Search tasks and messages'}
          </Button>
          {/* One wrapping unit: on a narrow palette the field moves to its
              own line under the button instead of being squeezed (#4694). */}
          <div className="command-palette__search-field">
            {SearchIcon}
            <input
              ref={searchRef}
              className="command-palette__input"
              type="text"
              role="combobox"
              aria-expanded={ordered.length > 0}
              aria-controls={
                ordered.length > 0 ? 'command-palette-listbox' : undefined
              }
              aria-autocomplete="list"
              aria-label={
                connectedSearch
                  ? 'Search connected Stations'
                  : 'Search commands, projects and chats'
              }
              // Focus stays in the input while the arrows move `activeIndex`,
              // so without this a screen reader announces nothing at all as the
              // user arrows through results. The option ids already existed and
              // nothing pointed at them. Undefined — never a dangling id — when
              // there are no results to point at. Clamped inline, not just via
              // the post-render effect above: a background query refresh can
              // shrink the rows while the palette is open, and the effect only
              // corrects `activeIndex` one render AFTER the attribute would
              // have pointed at a removed option
              aria-activedescendant={
                ordered.length
                  ? `command-palette-option-${Math.min(
                      activeIndex,
                      ordered.length - 1,
                    )}`
                  : undefined
              }
              // #4407: the long form was cut off at the palette's width.
              placeholder={
                connectedSearch
                  ? 'Search connected Stations…'
                  : 'Search commands, projects and chats…'
              }
              value={rawQuery}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
            />
            {showKeyboardHints && (
              <kbd className="command-palette__key">esc</kbd>
            )}
          </div>
        </div>

        {paneNotice && (
          <div className="command-palette__pane-notice" role="status">
            <strong>
              {paneNotice.label}: {paneNotice.stateLabel}
            </strong>
            <span>{paneNotice.reasonLabel}</span>
            {paneNotice.actionLabel && (
              <span>
                {paneNotice.actionLabel} is required. Open the Project pane
                catalog to review this bounded next step.
              </span>
            )}
          </div>
        )}

        {frecencyNotice && (
          <div className="command-palette__pane-notice" role="status">
            {frecencyNotice}
          </div>
        )}

        {pluginCommandNotice && (
          <div className="command-palette__pane-notice" role="status">
            {pluginCommandNotice}
          </div>
        )}

        {settingsCatalogLoadState === 'loading' && query.trim() && (
          <SkeletonBlock count={1} label="Loading additional commands" />
        )}

        {settingsCatalogLoadState === 'failed' && query.trim() && (
          <div className="command-palette__pane-notice" role="status">
            <strong>Additional commands are unavailable.</strong>
            <span>The rest of command search is still available.</span>
          </div>
        )}

        {query.trim().length >= 2 &&
          (remoteSearchStates.length > 0 ||
            deferredRemoteInstanceCount > 0) && (
            <div className="command-palette__search-state" role="status">
              {remoteSearchStates.map((instance) => (
                <span key={instance.instanceId}>
                  {instance.instanceName}:{' '}
                  {instance.status === 'empty'
                    ? 'no matching messages'
                    : instance.status === 'available'
                      ? 'searched'
                      : instance.status === 'timed_out'
                        ? 'search timed out'
                        : instance.status === 'refused'
                          ? 'connection refused'
                          : instance.status === 'authentication_required'
                            ? 'access needs repair'
                            : instance.status === 'deferred'
                              ? 'not searched (capacity limit)'
                              : 'unreachable'}
                </span>
              ))}
              {deferredRemoteInstanceCount > 0 && (
                <span>
                  {deferredRemoteInstanceCount} more instance
                  {deferredRemoteInstanceCount === 1 ? '' : 's'} deferred by
                  capacity limit
                </span>
              )}
            </div>
          )}

        {ordered.length === 0 ? (
          <Empty variant="compact" label="No matching commands" />
        ) : (
          <ul
            className="command-palette__results"
            id="command-palette-listbox"
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: ul/li IS the canonical listbox/option markup.
            role="listbox"
            aria-label="Command results"
          >
            {groups.map((group) => (
              <li key={group.label} role="presentation">
                {group.label && (
                  <div className="command-palette__group-label">
                    {group.label}
                  </div>
                )}
                <ul
                  role={
                    chatWorkspace && !isEmptyQuery && group.label
                      ? 'group'
                      : 'presentation'
                  }
                  aria-label={
                    chatWorkspace && !isEmptyQuery
                      ? group.label || undefined
                      : undefined
                  }
                  className={`command-palette__group-rows${
                    // Go to and Actions are short, quiet rows: two columns where
                    // there is room, one on a phone (`navigation-22`).
                    isEmptyQuery &&
                    !isMobileLayout &&
                    (
                      group.label === GO_TO_GROUP ||
                        group.label === ACTIONS_GROUP
                    )
                      ? ' command-palette__group-rows--columns'
                      : ''
                  }`}
                >
                  {group.commands.map((cmd) => {
                    flatIndex += 1;
                    const index = flatIndex;
                    const isActive = index === activeIndex;
                    return (
                      // An ARIA listbox option. The listbox pattern keeps
                      // keyboard support on the combobox input above (arrows
                      // move activeIndex, Enter runs it) with focus never
                      // leaving that input, and announces the highlighted row
                      // through the input's aria-activedescendant. Giving the
                      // option its own tabIndex would break that focus model.
                      // Valid only because aria-activedescendant is wired —
                      // without it these warnings point at a real defect.
                      // biome-ignore lint/a11y/useKeyWithClickEvents: listbox option; keys handled on the combobox input.
                      // biome-ignore lint/a11y/useFocusableInteractive: aria-activedescendant pattern, focus stays in the input.
                      <li
                        key={cmd.id}
                        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: ul/li IS the canonical listbox/option markup.
                        role="option"
                        id={`command-palette-option-${index}`}
                        aria-selected={isActive}
                        aria-disabled={cmd.disabled || undefined}
                        className={`command-palette__option${
                          isActive ? ' command-palette__option--active' : ''
                        }`}
                        onMouseMove={() => setActiveIndex(index)}
                        onClick={() => runCommand(cmd)}
                      >
                        {chatWorkspace && (
                          <span
                            className="command-palette__option-icon"
                            aria-hidden="true"
                          >
                            {(cmd.icon as ReactNode) ?? <ArrowRightGlyph />}
                          </span>
                        )}
                        <span className="command-palette__option-label">
                          {cmd.label}
                          {cmd.detail && (
                            <small className="command-palette__option-detail">
                              {cmd.detail}
                            </small>
                          )}
                        </span>
                        {cmd.shortcut && showKeyboardHints ? (
                          <kbd className="command-palette__key">
                            {cmd.shortcut}
                          </kbd>
                        ) : cmd.kind ? (
                          <span className="command-palette__option-group">
                            {cmd.kind}
                          </span>
                        ) : !isEmptyQuery &&
                          !actionsOnly &&
                          (!chatWorkspace || !group.label) &&
                          cmd.id !== ASK_COMMAND_ID ? (
                          <span className="command-palette__option-group">
                            {cmd.group}
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
        {showKeyboardHints && <PaletteKeyLegend />}
      </CommandPalettePanel>
    </CommandPaletteOverlay>
  );
}

/**
 * The palette's own keys, drawn as its footer (`navigation-22` 6). Not drawn
 * for a finger-only pointer or on a phone, where the sheet has no footer.
 */
function PaletteKeyLegend() {
  // The platform's own spelling of the command key, so the hint matches the
  // chord a person presses.
  const modifier = formatShortcutChord(['cmd'], '');
  const chatWorkspace = useChatWorkspacePreview().enabled;
  return (
    <ul className="command-palette__legend" aria-label="Palette keys">
      <li>
        <kbd className="command-palette__key">↑↓</kbd> Move
      </li>
      <li>
        <kbd className="command-palette__key">Enter</kbd> Open
      </li>
      <li>
        <kbd className="command-palette__key">{`${modifier}Enter`}</kbd> Open
        beside
      </li>
      {chatWorkspace && (
        <li>
          <kbd className="command-palette__key">{`${modifier}C`}</kbd> Copy link
        </li>
      )}
      <li className="command-palette__legend-end">
        Type <kbd className="command-palette__key">&gt;</kbd> for actions only
      </li>
    </ul>
  );
}
