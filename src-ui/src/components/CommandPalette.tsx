import type { PluginCommandEffectContent } from '@kontourai/station-contracts/plugin-command-effect';
import {
  useAgentsQuery,
  useMessageSearchQuery,
  usePluginsQuery,
  usePluginVisibilityQuery,
  useSkillsQuery,
} from '@kontourai/station-sdk';
import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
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
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import { useDeveloperFeatures } from '../hooks/useDeveloperFeatures';
import { useIsMobile } from '../hooks/useIsMobile';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import { useLocale } from '../i18n/LocaleContext';
import { isComposingKeyEvent } from '../lib/isComposingKeyEvent';
import { requestReportProblem } from '../lib/reportProblemEvents';
import { requestTroubleshoot } from '../lib/troubleshootEvents';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { useResolvedWorkspacePaneCatalog } from '../workspace-panes/resolvedWorkspacePaneCatalog';
import { presentWorkspacePaneAvailability } from '../workspace-panes/workspacePaneAvailabilityPresentation';
import {
  workspacePaneDirectRoute,
  workspacePaneRequiresLayoutIdentity,
} from '../workspace-panes/workspacePaneDirectRoute';
import { Button } from './Button';
import { useStationRoutesPreview } from './connections/useStationRoutes';
import { Dialog } from './Dialog';
import { LazyBoundary } from './LazyBoundary';
import { requestNewBoard } from './project-sidebar/new-board-events';
import { Empty, ErrorState, SkeletonBlock } from './state';
import './CommandPalette.css';
import { showChatPageOrDock } from '../app-shell/chat-placement';
import type {
  formatSettingsMessage,
  localizedSettingsTargetLabel,
  SettingsPaletteCommand,
} from '../views/settings/settings-catalog';
import {
  SETTINGS_DEEP_LINK_PATH,
  settingsDeepLinkParams,
} from '../views/settings/settings-deep-link';
import { commandFrecencyStorage } from './command-frecency-storage';
import {
  EMPTY_QUERY_SUGGESTION_IDS,
  emptyQueryGroups,
  groupRanked,
  isFrecencyEligible,
  type PaletteCommand,
  rankCommands,
} from './command-palette-utils';
import {
  type InstalledPluginCommandSource,
  projectPluginPaletteCommands,
} from './plugin-command-registry';

/** `dock.session1` … `dock.session9` — the ⌘1–⌘9 chat-switch bindings. */
const SESSION_SWITCH_SHORTCUT = /^dock\.session[1-9]$/;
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
type LegacySearchData = ReturnType<typeof useMessageSearchQuery>['data'];
/** Unmounting the owning observer cancels its consumed AbortSignal on mode switch. */
function LegacyMessageSearch({
  query,
  onData,
}: {
  query: string;
  onData: (data: LegacySearchData) => void;
}) {
  const { data } = useMessageSearchQuery(query);
  useEffect(() => {
    onData(data);
  }, [data, onData]);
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
  const [messageSearch, setMessageSearch] = useState<LegacySearchData>();
  const [query, setQuery] = useState('');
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
  >('idle');

  const inputRef = useRef<HTMLInputElement>(null);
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
  const { isMobile, isDesktop, isTauri } = usePlatformProfile();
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
        isOperator,
        developerToolsEnabled,
        experimentalTrustEnabled: developerFeatures.trust,
        experimentalStationRoutesEnabled: stationRoutesEnabled,
      }) ?? [],
    [
      isMobile,
      isDesktop,
      isOperator,
      settingsCatalog,
      developerToolsEnabled,
      developerFeatures.trust,
      stationRoutesEnabled,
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
  // #1418/#1419: read fresh at apply time too (`currentGeneration` below),
  // never from a row captured when the palette opened.
  const { data: plugins = [] } = usePluginsQuery() as {
    data: InstalledPluginCommandSource[];
  };
  const { apiBase } = useApiBase();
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
      setInitialProject(projectId);
      setConnectedSearch(false);
      setWorkspaceSearch(false);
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
    return () => {
      window.removeEventListener('open-project-search', openPalette);
      window.removeEventListener('open-command-palette', openPalette);
    };
  }, [openPalette]);

  const close = useCallback(() => {
    setOpen(false);
    setWorkspaceSearch(false);
    setConnectedSearch(false);
    setQuery('');
    setActiveIndex(0);
    setPaneNotice(null);
    setFrecencyNotice(null);
  }, []);

  const runCommand = useCallback(
    (command: PaletteCommand) => {
      // The shortcut registry is authoritative about disabled and contextual
      // availability. The palette may have indexed a row before focus changed,
      // so consult its live guard here — the one execution choke point — before
      // closing, invoking a raw handler, or recording frecency.
      if (command.canExecute && !command.canExecute()) return;
      if (command.closeOnRun !== false) close();
      command.run();
      if (isFrecencyEligible(command)) {
        commandFrecencyStorage.record(command.id);
      }
    },
    [close],
  );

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
      const canExecute = () =>
        !shortcut.disabled &&
        (!shortcut.when || evaluateShortcutWhen(shortcut.when));
      list.push({
        id: `command:${shortcut.id}`,
        label: shortcut.description,
        group: 'Commands',
        keywords: ['command', 'shortcut', shortcut.id],
        shortcut: shortcut.disabled
          ? undefined
          : formatShortcutChord(shortcut.modifiers, shortcut.key),
        disabled: !canExecute(),
        canExecute,
        run: shortcut.handler,
      });
    }

    if (isTauri && isDesktop) {
      list.push({
        id: 'action:quit-station',
        label: 'Quit Station',
        group: 'Actions',
        run: () => {
          void import('../platform/native/desktopWindow')
            .then(({ quitStation }) => quitStation())
            .catch(console.error);
        },
      });
    }

    // Actions
    // SHELL-19: "New chat" appeared twice — once from the ⌘T shortcut, which
    // starts one, and once here as an Action whose `run` was byte-identical to
    // "Open chat dock" below. Two labels for one behaviour, one of them a
    // promise the handler did not keep; the shortcut-derived row is the one
    // that actually opens a new chat, so this duplicate is gone.
    list.push({
      id: 'action:open-dock',
      label: 'Open chat dock',
      group: 'Actions',
      keywords: ['chat', 'dock', 'open', 'new'],
      run: () => showChatPageOrDock(() => setDockState(true)),
    });
    // #2062 review MED-6: the Boards section is hidden when the viewer has
    // none, and the only `+` lives inside it, so without this there is no way
    // to make the FIRST Board. This does not create one itself — it asks the
    // panel's Boards section, which owns the personal-layouts read, the slug
    // derivation and the rename state, to run the same create its `+` runs.
    // See `project-sidebar/new-board-events.ts` for why that indirection is
    // the reuse rather than a detour.
    list.push({
      id: 'action:new-board',
      label: 'New Board',
      group: 'Actions',
      keywords: ['board', 'new', 'create', 'personal', 'layout', 'page'],
      run: () => requestNewBoard(),
    });
    // #4470: starts a troubleshooting conversation with the Station
    // Assistant (`TroubleshootHost`, same overlays chunk). With no usable
    // engine it falls back to Report a problem and the CLI command.
    list.push({
      id: 'action:troubleshoot',
      label: 'Troubleshoot an issue',
      group: 'Actions',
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
      group: 'Actions',
      keywords: ['report', 'problem', 'bug', 'feedback', 'issue', 'github'],
      run: () => requestReportProblem(),
    });
    list.push({
      id: 'action:reset-command-history',
      label: 'Reset command history',
      group: 'Actions',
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
      list.push({
        id: `nav:${destination.id}`,
        label: destination.label(),
        group: 'Navigation',
        detail: destination.palette?.detail,
        keywords: destination.keywords ? [...destination.keywords] : undefined,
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
        label: settingsLocaleFormatter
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
        detail: settingsLocaleFormatter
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
                settingsLocaleFormatter?.targetLabel(
                  setting.highlight,
                  locale,
                ) ?? setting.label,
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
            settingsDeepLinkParams({
              view: setting.view,
              highlight: setting.highlight,
            }),
          );
        },
      });
    }

    // Chats — one row per open chat, from the store the dock renders.
    for (const chat of openChats) {
      list.push({
        id: `chat:${chat.sessionId}`,
        label: chat.label,
        group: 'Chats',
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
    for (const project of projects as Array<{ slug: string; name?: string }>) {
      if (!project?.slug) continue;
      list.push({
        id: `project:${project.slug}`,
        label: project.name || project.slug,
        group: 'Projects',
        keywords: ['project', project.slug],
        run: () => setProject(project.slug),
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
    isTauri,
    isDesktop,
  ]);

  const ranked = useMemo(
    () => rankCommands(query, commands, frecency),
    [query, commands, frecency],
  );
  const isEmptyQuery = query.trim().length === 0;
  const isMobileLayout = useIsMobile();
  const coarsePointer = useCoarsePointer();
  // #4694: an empty query is a guided list (Suggestions, Recent, Places, then
  // the rest of the index); a typed query keeps its ranked groups.
  const groups = useMemo(
    () =>
      isEmptyQuery
        ? emptyQueryGroups(
            commands,
            frecency,
            // A phone layout rarely has a keyboard to learn shortcuts for.
            isMobileLayout
              ? EMPTY_QUERY_SUGGESTION_IDS.filter(
                  (id) => id !== 'command:app.shortcuts',
                )
              : EMPTY_QUERY_SUGGESTION_IDS,
          )
        : groupRanked(ranked),
    [isEmptyQuery, commands, frecency, ranked, isMobileLayout],
  );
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

  // Manage focus: remember what was focused before, focus the input on open,
  // and restore on close through the shared return-focus module (archive#1245).
  //
  // The palette's own restore used to be `previouslyFocused.current.focus?.`
  // with no `isConnected` guard at all — worse than the archive#1126 shape the guard
  // was added for, and the palette is where it bites hardest: every command
  // navigates, so the element that opened the palette is routinely unmounted
  // by the command the palette just ran. `.focus` on a detached node is a
  // silent no-op and focus lands on `<body>`.
  //
  // Restoring on the next frame rather than synchronously is deliberate: the
  // command's `navigate` has to commit first, or the chain is still attached
  // and we would focus a node that is about to be torn down. Deferring also
  // lets the destination view's own initial focus win — the shared module
  // leaves an already-claimed focus alone (gap 1).
  useEffect(() => {
    if (open) {
      // Defer so the input is mounted.
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    const chain = returnFocusRef.current;
    if (chain.length === 0) return;
    returnFocusRef.current = [];
    const frame = restoreReturnFocus(chain);
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (ordered.length ? (i + 1) % ordered.length : 0));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) =>
          ordered.length ? (i - 1 + ordered.length) % ordered.length : 0,
        );
        return;
      }
      if (e.key === 'Enter' && !isComposingKeyEvent(e)) {
        e.preventDefault();
        const selected = ordered[activeIndex];
        if (selected) runCommand(selected);
      }
    },
    [ordered, activeIndex, close, runCommand],
  );

  if (!open) return null;
  if (surfaceVisibilityFlags.has('global-find') && !connectedSearch)
    return (
      <WorkspaceSearchBoundary
        key={JSON.stringify([
          pluginCommandEffectRequestScope?.authorityKey,
          initialProject,
        ])}
        query={query}
        onQueryChange={setQuery}
        onClose={close}
        projectId={initialProject}
        find={{
          commands,
          openChats,
          showSession: (id) => showSurface('chat', { session: id }),
          frecency,
          runCommand,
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
        query={query}
        onQueryChange={setQuery}
        onClose={close}
        onCommands={() => setWorkspaceSearch(false)}
      />
    );

  // Flat index across groups for aria-selected / highlight tracking.
  let flatIndex = -1;

  return (
    // A click-outside backdrop, not a control. Escape already closes the
    // palette (see onKeyDown below), so giving this a role and a tab stop
    // would add a second, unlabelled way to do the same thing and put a stop
    // between the user and the input.
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss; keyboard path is Escape.
    <div
      className="command-palette-overlay"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <LegacyMessageSearch
        query={debouncedMessageQuery}
        onData={setMessageSearch}
      />
      <div
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label={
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
              : 'Search Tasks and messages'}
          </Button>
          {/* One wrapping unit: on a narrow palette the field moves to its
              own line under the button instead of being squeezed (#4694). */}
          <div className="command-palette__search-field">
            {SearchIcon}
            <input
              ref={inputRef}
              // The palette is a modal the user explicitly summoned to type
              // into; landing anywhere else would be the surprise. Focus is
              // returned to the opener on close (restoreReturnFocus above).
              // biome-ignore lint/a11y/noAutofocus: user-invoked modal whose sole purpose is this input.
              autoFocus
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
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
            />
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
                <div className="command-palette__group-label">
                  {group.label}
                </div>
                <ul role="presentation">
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
                        {(cmd.icon as ReactNode) ? (
                          <span className="command-palette__option-icon">
                            {cmd.icon as ReactNode}
                          </span>
                        ) : null}
                        <span className="command-palette__option-label">
                          {cmd.label}
                          {cmd.detail && (
                            <small className="command-palette__option-detail">
                              {cmd.detail}
                            </small>
                          )}
                        </span>
                        {cmd.shortcut ? (
                          <kbd className="command-palette__option-shortcut">
                            {cmd.shortcut}
                          </kbd>
                        ) : (
                          <span className="command-palette__option-group">
                            {cmd.group}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
        {!coarsePointer && <PaletteKeyLegend />}
      </div>
    </div>
  );
}

/** #4694: the palette's own keys; not drawn for a finger-only pointer. */
function PaletteKeyLegend() {
  return (
    <ul className="command-palette__legend" aria-label="Palette keys">
      <li>
        <kbd>↑↓</kbd> Move
      </li>
      <li>
        <kbd>Enter</kbd> Open
      </li>
      <li>
        <kbd>Esc</kbd> Close
      </li>
    </ul>
  );
}
