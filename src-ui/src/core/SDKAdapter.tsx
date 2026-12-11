import type { LayoutDefinition } from '@kontourai/station-contracts/layout';
import type { PaneRelatedPanesHost } from '@kontourai/station-contracts/workspace-pane-host-contract';
import {
  _setApiBase,
  _setProviderFunctions,
  type SDKContextValue,
  type SDKHost,
  SDKProvider,
  type SDKToast,
  type ToastAction,
  type ToastRequest,
  type ToastType,
  useProjectLayoutQuery,
  useProjectLayoutsQuery,
  useSDK,
  useNavigation as useSDKNavigation,
  useStationReadScope,
} from '@kontourai/station-sdk';
import {
  getPluginHeaders,
  mountPluginTelemetryPane,
} from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useMemo } from 'react';
import {
  useActiveChatActions,
  useActiveChatState,
} from '../contexts/ActiveChatsContext';
import { useAgents } from '../contexts/AgentsContext';
import { useApiBase } from '../contexts/ApiBaseContext';
import { useAuth } from '../contexts/AuthContext';
import { useConfig } from '../contexts/ConfigContext';
import { useConversations } from '../contexts/ConversationsContext';
import { useModels } from '../contexts/ModelsContext';
import {
  useNavigation,
  useNavigationActions,
} from '../contexts/NavigationContext';
import { useToast } from '../contexts/ToastContext';
import {
  useCreateChatSession,
  useLaunchChat,
  useOpenConversation,
  useSendMessage,
} from '../hooks/useActiveChatSessions';
import { useSlashCommandHandler } from '../hooks/useSlashCommandHandler';
import { useToolApproval } from '../hooks/useToolApproval';
import { copyToClipboard } from '../lib/clipboard';
import { openPluginExternalLink } from '../platform/openExternalLink';
import { usePluginWorkLanes } from '../views/home/usePluginWorkLanes';
import {
  usePaneConfirmChrome,
  usePaneHostFacts,
  usePanePromptChrome,
} from '../workspace-panes/paneHostShellChrome';
import {
  configureProvider,
  getActiveProviderId,
  getProvider,
  hasProvider,
  registerProvider,
} from './layoutProviders';
import { useSDKShortcutsHost } from './sdkShortcutsHost';

const EMPTY_LAYOUTS: never[] = [];

function usePluginConversations(agentSlug?: string) {
  const navigation = useSDKNavigation();
  return useConversations(agentSlug ?? navigation.selectedAgent ?? '');
}

function usePluginToolApproval() {
  const { apiBase } = useSDK();
  return useToolApproval(apiBase);
}

/** Every button a toast request names, `action` first; none is `undefined`. */
function toastActions(request: ToastRequest): ToastAction[] | undefined {
  const actions = [
    ...(request.action ? [request.action] : []),
    ...(request.actions ?? []),
  ];
  return actions.length > 0 ? actions : undefined;
}

interface SDKAdapterProps {
  children: ReactNode;
  authToken?: string;
  layout?: LayoutDefinition;
  /**
   * Project slug already admitted by the host's authoritative bound context.
   * Direct Pane routes use this instead of ambient navigation selection.
   */
  boundProjectSlug?: string;
  /** Owning installed plugin, distinct from this Pane occurrence/layout id. */
  boundPluginName?: string;
  /** The occurrence's related-pane capability, when its placement offers one. */
  relatedPanes?: PaneRelatedPanesHost;
  /**
   * #5463: the app this screen is, when the host renders an installed app as
   * the person's own. A chat the app starts is labelled "Sent from" it.
   */
  appName?: string;
}

function PluginSDKProvider({
  value,
  children,
}: {
  value: SDKContextValue;
  children: ReactNode;
}) {
  // Work lanes are a general SDK read. Ops Cockpit checks its own pane preview.
  const workLanes = usePluginWorkLanes();
  return <SDKProvider value={{ ...value, workLanes }}>{children}</SDKProvider>;
}

/**
 * SDKAdapter - Provides SDK context to plugin components
 * Injects core app contexts into the SDK for plugin consumption
 */
export function SDKAdapter({
  children,
  layout,
  boundProjectSlug,
  boundPluginName,
  relatedPanes,
  appName,
}: SDKAdapterProps) {
  // Get API base from the single source of truth
  const { apiBase } = useApiBase();

  _setApiBase(apiBase);
  const paneId = useId();
  const paneTelemetry = useQuery({
    queryKey: ['plugin-telemetry-pane', apiBase, boundPluginName, paneId],
    enabled: !!boundPluginName,
    staleTime: 240000,
    gcTime: 0,
    refetchInterval: 240000,
    retry: false,
    queryFn: ({ signal }) =>
      mountPluginTelemetryPane(apiBase, boundPluginName!, signal),
  });
  const pluginApiIdentity = useMemo(
    () =>
      boundPluginName
        ? Object.freeze({
            pluginName: boundPluginName,
            telemetryCapability: () =>
              paneTelemetry.data &&
              Date.parse(paneTelemetry.data.expiresAt) > Date.now()
                ? paneTelemetry.data.token
                : undefined,
            getHeaders: (extraHeaders?: Record<string, string>) =>
              getPluginHeaders(extraHeaders, boundPluginName),
          })
        : undefined,
    [boundPluginName, paneTelemetry.data],
  );

  // Configure process-wide host functions only. Plugin request identity stays
  // on the SDKProvider value below and is never installed as ambient state.
  useEffect(() => {
    _setProviderFunctions({
      getProvider,
      hasProvider,
      getActiveProviderId,
      registerProvider,
      configureProvider,
    });
  }, []);

  // Get all the core contexts
  const agents = useAgents();
  const navigation = useNavigation((state) => ({
    pathname: state.pathname,
    selectedAgent: state.selectedAgent,
    selectedProject: boundProjectSlug ?? state.selectedProject,
    // Direct Panes own their layout; an ambient layout must not leak in.
    selectedProjectLayout: boundProjectSlug
      ? null
      : state.selectedProjectLayout,
    activeConversation: state.activeConversation,
    activeChat: state.activeChat,
    activeTab: state.activeTab,
    isDockOpen: state.isDockOpen,
    isDockMaximized: state.isDockMaximized,
  }));
  const navigationActions = useNavigationActions();
  const sdkNavigation = useMemo(
    () => ({ ...navigation, ...navigationActions }),
    [navigation, navigationActions],
  );
  const { selectedProject, selectedProjectLayout } = navigation;
  const { data: layouts = EMPTY_LAYOUTS } = useProjectLayoutsQuery(
    selectedProject || '',
    {
      enabled: !!selectedProject,
    },
  );
  const { data: activeLayout } = useProjectLayoutQuery(
    selectedProject || '',
    selectedProjectLayout || '',
    {
      enabled: !!selectedProject && !!selectedProjectLayout,
    },
  );
  const toast = useToast();
  // The public SDK has shipped both `showToast(message, type, duration)` and
  // the object form used by the first-party starters. The shell context's
  // second argument is an internal session id, so passing it through directly
  // silently turns a public toast type into attribution and renders an object
  // as `[object Object]`. Normalize both public spellings at the ONE adapter
  // seam instead of teaching plugin panes about shell storage.
  const sdkToast = useMemo<SDKToast>(
    () => ({
      ...toast,
      showToast: (
        request: string | ToastRequest,
        type: ToastType = 'info',
        duration?: number,
      ) =>
        typeof request === 'string'
          ? toast.showToast(request, undefined, duration, undefined, type)
          : toast.showToast(
              request.message,
              undefined,
              request.duration,
              toastActions(request),
              request.type ?? 'info',
            ),
    }),
    [toast],
  );
  const sendMessage = useSendMessage(apiBase);
  const createChatSession = useCreateChatSession();
  const activeChatActions = useActiveChatActions();
  const openConversation = useOpenConversation(apiBase);
  const hostLaunchChat = useLaunchChat(apiBase);
  // #5463: a chat an app starts carries the app's name. Every other caller's
  // arguments pass through unchanged.
  const launchChat = useMemo<typeof hostLaunchChat>(
    () =>
      appName
        ? (
            agentSlug,
            agentName,
            initialMessage,
            projectSlug,
            projectName,
            execution,
            ambientContext,
          ) =>
            hostLaunchChat(
              agentSlug,
              agentName,
              initialMessage,
              projectSlug,
              projectName,
              execution,
              ambientContext,
              appName,
            )
        : hostLaunchChat,
    [appName, hostLaunchChat],
  );
  const auth = useAuth();

  // The installed plugin this pane belongs to, as the host admitted it. Only
  // `PluginWorkspacePaneSDKBoundary` passes one; the layout routes
  // (LayoutView, PersonalBoardView, LayoutWorkspacePane) mount layouts whose
  // `plugin` field is editable config, so they have no verified identity.
  const verifiedPlugin = boundPluginName;

  // Host services. The dialogs are the shell's own chrome, rendered here
  // beside the plugin: this adapter is mounted exactly while it renders its
  // children, so `active` is constant and unmount settles an open request.
  // They name who asked, so a plugin's dialog cannot pass as Station's.
  const requester = verifiedPlugin ?? 'an unverified layout';
  const { confirm, confirmChrome } = usePaneConfirmChrome(
    true,
    undefined,
    requester,
  );
  const { prompt, promptChrome } = usePanePromptChrome(true, requester);
  const facts = usePaneHostFacts();
  const sdkHost = useMemo<SDKHost>(
    () => ({
      clipboard: { writeText: copyToClipboard },
      openExternal: openPluginExternalLink,
      prompt,
      confirm,
    }),
    [prompt, confirm],
  );
  const shortcuts = useSDKShortcutsHost(verifiedPlugin);

  // Create SDK context value with injected contexts. The agents, navigation,
  // toast and auth slots are the SDK's published contracts (#2399), so this
  // object is where the host is checked against them.
  const sdkValue = useMemo(
    () =>
      ({
        apiBase,
        ...(pluginApiIdentity ? { pluginApiIdentity } : {}),
        ...(relatedPanes ? { relatedPanes } : {}),
        contexts: {
          agents: { useAgents: () => agents },
          layouts: {
            useLayouts: () => layouts,
            useLayout: () => ({ data: activeLayout?.config ?? layout }),
          },
          conversations: {
            useConversations: usePluginConversations,
          },
          models: { useModels, useAvailableModels: useModels },
          navigation: { useNavigation: () => sdkNavigation },
          toast: { useToast: () => sdkToast },
          config: { useApiBase: () => ({ apiBase }), useConfig },
          auth: { useAuth: () => auth },
          host: { useHost: () => sdkHost, facts },
          ...(shortcuts ? { shortcuts } : {}),
          activeChats: {
            useSendMessage: () => sendMessage,
            useCreateChatSession: () => createChatSession,
            useActiveChatActions: () => activeChatActions,
            useActiveChatState,
            useOpenConversation: () => openConversation,
            useLaunchChat: () => launchChat,
          },
        },
        hooks: {
          slashCommandHandler: useSlashCommandHandler,
          toolApproval: usePluginToolApproval,
        },
      }) satisfies SDKContextValue,
    [
      apiBase,
      pluginApiIdentity,
      relatedPanes,
      agents,
      layouts,
      activeLayout?.config,
      layout,
      sdkNavigation,
      sdkToast,
      sendMessage,
      createChatSession,
      activeChatActions,
      openConversation,
      launchChat,
      auth,
      sdkHost,
      facts,
      shortcuts,
    ],
  );

  const readScope = useStationReadScope();
  const Provider =
    readScope && (boundPluginName || layout?.plugin)
      ? PluginSDKProvider
      : SDKProvider;
  return (
    <Provider value={sdkValue}>
      {children}
      {confirmChrome}
      {promptChrome}
    </Provider>
  );
}
