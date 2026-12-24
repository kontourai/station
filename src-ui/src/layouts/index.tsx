import {
  type LayoutComponentRef,
  normalizeLayoutComponentRef,
} from '@kontourai/station-contracts';
import type { AgentQuickPrompt } from '@kontourai/station-contracts/agent';
import type {
  MCPAppDisplayModeDecision,
  MCPAppPanePresentationIdentity,
} from '@kontourai/station-contracts/mcp-app-display-mode';
import { FullScreenError, LayoutHeader } from '@kontourai/station-sdk';
import type { JSX } from 'react';
import { useSyncExternalStore } from 'react';
import { Button } from '../components/Button';
import { FlowRunConsole } from '../components/flow/FlowRunConsole';
import { LayoutIcon } from '../components/icons/LayoutIcon';
import { MCPToolUIFrame } from '../components/mcp-ui/MCPToolUIFrame';
import { StationExtensionsAccess } from '../components/registry/StationExtensionsAccess';
import { Empty, ErrorState, SkeletonBlock } from '../components/state';
import { TroubleshootAction } from '../components/troubleshoot/TroubleshootAction';
import {
  PLUGIN_INVENTORY_UNAVAILABLE_MESSAGE,
  pluginRegistry,
} from '../core/PluginRegistry';
import type { AgentSummary, LayoutDefinition, LayoutTab } from '../types';
import { log } from '../utils/logger';
import { PersonalBoardDashboard } from '../views/personal-board/PersonalBoardDashboard';

export interface AgentLayoutProps {
  agent?: AgentSummary;
  layout?: LayoutDefinition;
  activeTab?: LayoutTab;
  /**
   * The Project a HOST bound this layout to, independently of the route
   * (#2157: a project Layout docked beside Chat while the route shows another
   * project). Plugin tabs already read the bound project through
   * `SDKAdapter`'s rewritten navigation; this exists for the built-in tabs
   * that read the UI's own `NavigationContext` instead — `flow-run-console`
   * is the one that does. Absent for the route-bound hosts (`LayoutView`,
   * `PersonalBoardView`), whose tabs keep reading the route.
   */
  boundProjectSlug?: string;
  onLaunchPrompt?: (prompt: AgentQuickPrompt) => void;
  onLaunchWorkflow?: (workflowId: string) => void;
  onShowChat?: () => void;
  onRequestAuth?: () => Promise<boolean>;
  onSendToChat?: (text: string, agent?: string) => void;
  /**
   * A terminal MCP UI resolver result. This is observational only: the frame
   * continues to own resource loading, CSP, sandboxing, and approval policy.
   */
  onMcpUiResolution?: (resolution: {
    ref: string;
    status: 'missing_resource' | 'render_revoked';
  }) => void;
  /** Immutable declaration identity that scopes an MCP resolver attempt. */
  mcpUiResolutionIdentity?: string;
  mcpUiPaneIdentity?: MCPAppPanePresentationIdentity;
  mcpUiDisplayMode?: 'inline' | 'fullscreen';
  mcpUiHostAvailableDisplayModes?: readonly ('inline' | 'fullscreen')[];
  onMcpUiRequestDisplayMode?: (mode: 'inline' | 'fullscreen') => boolean;
  onMcpUiDisplayModeDecision?: (decision: MCPAppDisplayModeDecision) => void;
}

export type AgentLayoutComponent = (props: AgentLayoutProps) => JSX.Element;

// Builtin layout components are explicit so plugin names cannot accidentally
// shadow internal surfaces or fall through silently.
const builtinRegistry: Record<string, AgentLayoutComponent> = {};
const loggedComponents = new Set<string>();

const DefaultLayout: AgentLayoutComponent = ({ layout, onShowChat }) => (
  <div className="workspace-default">
    <Empty
      variant="prominent"
      icon={
        <svg
          className="workspace-default__icon"
          aria-hidden="true"
          width="48"
          height="48"
          viewBox="0 0 48 48"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="6" y="10" width="36" height="28" rx="4" />
          <path d="M6 18h36" />
          <circle cx="14" cy="14" r="1.5" fill="currentColor" stroke="none" />
          <circle cx="20" cy="14" r="1.5" fill="currentColor" stroke="none" />
          <circle cx="26" cy="14" r="1.5" fill="currentColor" stroke="none" />
          <path d="M16 28l4-4 3 3 5-5 4 4" opacity="0.5" />
        </svg>
      }
      label={layout?.name || 'Layout'}
      description="Start a chat to work in this layout."
      action={
        <button
          type="button"
          className="workspace-default__btn"
          onClick={() => onShowChat?.()}
        >
          Open Chat
        </button>
      }
    />
  </div>
);

/**
 * The one sentence a tab gets when the server would not say what it holds
 * (#2090).
 *
 * It names no plugin, no operator, no installation, no Builder run, and
 * offers no action — because the server cannot tell a plugin this person
 * cannot see from one that was never installed, and re-acquiring that
 * distinction is exactly the existence oracle #2103 closed. The register is
 * `WorkspacePaneRouteView`'s descriptor-free answer ("This Project doesn't
 * have that pane"), NOT
 * `workspacePaneAvailabilityPresentation.ts`'s `pane-not-available-to-viewer`
 * string, which names an operator and a place to go.
 */
const LAYOUT_TAB_UNAVAILABLE_MESSAGE = 'This tab is not available.';

// No `role="status"`: this is the slot's permanent content for this reader,
// not something that becomes true while they are looking at it, and a live
// region announces on mount.
const UnavailableLayoutTab: AgentLayoutComponent = () => (
  <div className="workspace-default">
    <Empty
      variant="prominent"
      label="Tab not available"
      description={LAYOUT_TAB_UNAVAILABLE_MESSAGE}
    />
  </div>
);

const UnsupportedLayoutComponent: AgentLayoutComponent = ({
  activeTab,
  layout,
}) => {
  const loadStatus = useSyncExternalStore(
    pluginRegistry.subscribe,
    pluginRegistry.getLoadStatus,
  );
  const declared = activeTab?.component;
  const component =
    typeof declared === 'string'
      ? normalizeLayoutComponentRef(declared)
      : declared;
  const pluginTab = component?.kind === 'plugin-component';

  // The extension registry is deliberately lazy. On a fresh document the
  // project layout can resolve before that chunk has fetched the installed
  // bundles, so an empty component map while the registry is still loading is
  // not evidence that the declared component is unsupported. Keep the pane in
  // a real loading state; the registry subscription above re-renders this slot
  // as soon as the component map is populated (or the load settles degraded).
  if (pluginTab && loadStatus.state === 'loading') {
    return <SkeletonBlock count={3} label="Loading extension layout" />;
  }

  // S3 SQ-6, authority model E-7: this plugin was withdrawn (turned off,
  // removed, hidden or no longer ready) after its code may have run in this
  // window. The registry disposed it, but code that ignores disposal keeps
  // running until the window reloads, which it tries when next hidden; until
  // then the surface says so.
  const turnedOff =
    pluginTab && component
      ? (pluginRegistry.turnOff?.turnedOffPluginFor(component.name) ?? null)
      : null;
  if (turnedOff) {
    return (
      <div className="workspace-default" role="status">
        <Empty
          variant="prominent"
          label={`${turnedOff} is no longer available.`}
          description="Reload to stop it in this window."
          action={
            <Button onClick={() => window.location.reload()}>Reload</Button>
          }
        />
      </div>
    );
  }

  // A plugin-provided view withheld by the remote-isolation policy is not
  // "missing" — naming installation as the cause would send the user to
  // reinstall a plugin the server already has. Name the real refusal and
  // offer the same path the chrome banner does (archive#2539).
  if (pluginTab && loadStatus.failure === 'remote-isolation') {
    return (
      <div className="workspace-default" role="status">
        <Empty
          variant="prominent"
          label="Extensions are off on this device"
          description="This view needs extension code from the selected Station."
          action={<StationExtensionsAccess onlyWhenOff />}
        />
      </div>
    );
  }

  // Legacy string tabs can share a layout with unrelated components. Match
  // the declared plugin owner, never a prefix of the component name.
  if (
    pluginTab &&
    loadStatus.state === 'degraded' &&
    (loadStatus.failure === 'registry-unavailable' ||
      (loadStatus.failure === 'bundle-load-failure' &&
        (typeof declared !== 'string' ||
          (layout?.plugin &&
            loadStatus.failedPluginNames.includes(layout.plugin)))))
  ) {
    return (
      <div className="workspace-default">
        <ErrorState
          title="Couldn't load extensions"
          description={
            loadStatus.failure === 'registry-unavailable'
              ? PLUGIN_INVENTORY_UNAVAILABLE_MESSAGE
              : 'Retry loading extensions. If this keeps happening, check for a Station update.'
          }
          action={
            <Button onClick={() => void pluginRegistry.reload()}>Retry</Button>
          }
        />
      </div>
    );
  }

  let detail = 'This layout tab references a component Station cannot render.';

  if (pluginTab) {
    detail = `Plugin layout component "${component.name}" is not installed or registered.`;
  } else if (component?.kind === 'builtin-component') {
    detail = `Builtin layout component "${component.name}" is not supported.`;
  } else if (component?.kind === 'mcp-tool-ui') {
    detail = `MCP UI layout component "${component.ref}" is not available in this build.`;
  } else if (component && typeof component === 'object') {
    detail = 'This layout tab uses an unsupported layout component reference.';
  }

  return (
    <div className="workspace-default" role="status">
      <Empty
        variant="prominent"
        label="Unsupported layout tab"
        description={detail}
        action={
          <TroubleshootAction
            request={{ code: 'unsupported-layout-tab', message: detail }}
          />
        }
      />
    </div>
  );
};

const MCPToolUILayout: AgentLayoutComponent = ({
  activeTab,
  layout,
  onLaunchPrompt,
  onMcpUiResolution,
  mcpUiResolutionIdentity,
  mcpUiPaneIdentity,
  mcpUiDisplayMode,
  mcpUiHostAvailableDisplayModes,
  onMcpUiRequestDisplayMode,
  onMcpUiDisplayModeDecision,
  ...props
}) => {
  const component = activeTab?.component;
  let normalized: LayoutComponentRef;

  try {
    normalized = normalizeLayoutComponentRef(
      component as string | LayoutComponentRef,
    );
  } catch {
    return <UnsupportedLayoutComponent activeTab={activeTab} />;
  }

  if (normalized.kind !== 'mcp-tool-ui') {
    return <UnsupportedLayoutComponent activeTab={activeTab} />;
  }

  const fallbackComponentName =
    typeof (normalized as { fallbackComponent?: unknown }).fallbackComponent ===
    'string'
      ? (normalized as { fallbackComponent: string }).fallbackComponent
      : undefined;
  const fallbackComponent = fallbackComponentName
    ? pluginRegistry.getLayout(fallbackComponentName)
    : undefined;
  const renderFallback = fallbackComponent
    ? () => {
        const FallbackComponent = fallbackComponent as AgentLayoutComponent;
        return (
          <FallbackComponent
            layout={layout}
            activeTab={activeTab}
            onLaunchPrompt={onLaunchPrompt}
            {...props}
          />
        );
      }
    : undefined;

  return (
    <MCPToolUIFrame
      component={normalized}
      fallbackComponent={renderFallback}
      fallbackComponentName={
        fallbackComponent ? fallbackComponentName : undefined
      }
      onResolutionStatus={onMcpUiResolution}
      resolutionIdentity={mcpUiResolutionIdentity}
      paneIdentity={mcpUiPaneIdentity}
      currentDisplayMode={mcpUiDisplayMode}
      hostAvailableDisplayModes={mcpUiHostAvailableDisplayModes}
      onRequestDisplayMode={onMcpUiRequestDisplayMode}
      onDisplayModeDecision={onMcpUiDisplayModeDecision}
    />
  );
};

type KitLayoutDefinition = LayoutDefinition & {
  kit?: {
    contributionRef?: string;
    standardViews?: Array<{
      tabId?: string;
      projection?: string;
      schemaRef?: string;
      readOnly?: boolean;
    }>;
  };
};

/**
 * The standard-view fallback renders declaration metadata only. React text
 * rendering escapes every value, and this component has no action, tool, or
 * iframe capability. MCP app views continue through MCPToolUIFrame.
 */
const KitStandardViewLayout: AgentLayoutComponent = ({ layout, activeTab }) => {
  const kit = (layout as KitLayoutDefinition | undefined)?.kit;
  const view = kit?.standardViews?.find(
    (candidate) => candidate.tabId === activeTab?.id,
  );

  if (view?.readOnly !== true) {
    return <UnsupportedLayoutComponent activeTab={activeTab} />;
  }

  return (
    <section className="workspace-default" aria-label="Read-only Kit view">
      <Empty variant="prominent" label="Kit view" description="Read-only" />
      <details>
        <summary>Details</summary>
        <pre className="workspace-default__description">
          {JSON.stringify(
            {
              contribution: kit?.contributionRef,
              projection: view.projection,
              schemaRef: view.schemaRef,
              readOnly: true,
            },
            null,
            2,
          )}
        </pre>
      </details>
    </section>
  );
};

builtinRegistry.default = DefaultLayout;
// Project-wide Flow run console: include in a layout via
// { kind: 'builtin-component', name: 'flow-run-console' }.
// The bound project where a host supplies one (#2157); the route's otherwise,
// which is `FlowRunConsole`'s own fallback for an absent prop.
builtinRegistry['flow-run-console'] = ({ boundProjectSlug }) => (
  <FlowRunConsole projectSlug={boundProjectSlug} />
);
builtinRegistry['kit-standard-view'] = KitStandardViewLayout;

function resolvePluginLayoutComponent(
  componentId: string,
): AgentLayoutComponent {
  const pluginComponent = pluginRegistry.getLayout(componentId);
  if (pluginComponent) {
    if (!loggedComponents.has(componentId)) {
      log.plugin(`Loaded layout component: ${componentId}`);
      loggedComponents.add(componentId);
    }
    return pluginComponent as AgentLayoutComponent;
  }

  return UnsupportedLayoutComponent;
}

/**
 * Whether this tab carries the read verdict from #2090.
 *
 * The flag is set by `layoutWorkspaceShape` from the RESPONSE's
 * `paneReferences`, never copied from a stored tab, so it is not part of the
 * persisted `LayoutTab` contract and is read structurally here.
 */
function layoutTabUnavailable(tab: LayoutTab): boolean {
  return (tab as { unavailable?: unknown }).unavailable === true;
}

function resolveLayoutComponent(
  component?: string | LayoutComponentRef,
): AgentLayoutComponent {
  if (!component) return DefaultLayout;

  let normalized: LayoutComponentRef;
  try {
    normalized = normalizeLayoutComponentRef(component);
  } catch {
    return UnsupportedLayoutComponent;
  }

  switch (normalized.kind) {
    case 'plugin-component':
      return resolvePluginLayoutComponent(normalized.name);
    case 'builtin-component':
      return builtinRegistry[normalized.name] ?? UnsupportedLayoutComponent;
    case 'mcp-tool-ui':
      return MCPToolUILayout;
    default:
      return UnsupportedLayoutComponent;
  }
}

interface LayoutRendererProps extends AgentLayoutProps {
  componentId?: string | LayoutComponentRef;
  onRefresh?: () => void;
  loading?: boolean;
  activeTabId?: string;
  onTabChange?: (tabId: string) => void;
  refreshKey?: number;
  /** Exact direct-pane plugin component already authorized by its occurrence. */
  trustedPluginLayout?: AgentLayoutComponent;
  /** A host can disable prompt actions even when it supplies a launcher. */
  canLaunchPrompts?: boolean;
  /** #5463: show the layout's name and icon before its tabs, as an app bar. */
  showIdentity?: boolean;
}

export function LayoutRenderer({
  componentId,
  layout,
  activeTab,
  onRefresh,
  loading,
  activeTabId,
  onTabChange,
  onLaunchPrompt: hostLaunchPrompt,
  canLaunchPrompts,
  refreshKey = 0,
  trustedPluginLayout,
  showIdentity,
  ...props
}: LayoutRendererProps) {
  // A host that declares it cannot launch does not get to hand one over by
  // passing a handler as well; the declaration wins for the header and the
  // tabs alike.
  const onLaunchPrompt =
    canLaunchPrompts === false ? undefined : hostLaunchPrompt;
  // Re-resolve the component when the plugin registry's status changes: a
  // live registry reload (e.g. consent granted without a page reload) must
  // swap a mounted fallback for the newly registered layout instead of
  // stranding the stale selection.
  useSyncExternalStore(pluginRegistry.subscribe, pluginRegistry.getLoadStatus);
  try {
    return (
      <>
        {layout?.dashboard && (
          <PersonalBoardDashboard
            boardSlug={layout.slug}
            definition={layout.dashboard}
          />
        )}
        {layout && (
          <LayoutHeader
            layoutName={layout.name}
            identity={
              showIdentity
                ? {
                    name: layout.name,
                    icon: <LayoutIcon layout={layout} />,
                  }
                : undefined
            }
            tabs={layout.tabs?.map((tab) => ({
              id: tab.id,
              label: tab.label,
              icon: tab.icon,
            }))}
            activeTabId={activeTabId}
            onTabChange={onTabChange}
            canLaunchPrompts={onLaunchPrompt !== undefined}
            actions={layout.actions}
            layoutPrompts={layout.globalSkills}
            onLayoutPromptSelect={onLaunchPrompt}
            onLaunchAction={
              onLaunchPrompt
                ? (action) =>
                    onLaunchPrompt({
                      id: action.data,
                      label: action.label,
                      prompt:
                        action.type === 'inline-prompt'
                          ? action.data
                          : action.label,
                    })
                : undefined
            }
            title={activeTab?.label || layout.name}
            description={activeTab?.description || layout.description || ''}
            tabActions={activeTab?.actions as any}
            tabPrompts={activeTab?.skills as any}
            onTabPromptSelect={
              onLaunchPrompt
                ? (action: any) =>
                    onLaunchPrompt({
                      id: action.data || action.id,
                      label: action.label,
                      prompt:
                        action.type === 'inline-prompt'
                          ? action.data
                          : action.prompt || action.label,
                    })
                : undefined
            }
            onRefresh={onRefresh}
            loading={loading}
          />
        )}
        {layout?.tabs
          ? // Only mount the active tab to avoid duplicate data fetching
            layout.tabs.map((tab) => {
              const isActive = tab.id === activeTabId;
              if (!isActive) return null;
              // #2090 — ahead of every resolution, including the trusted
              // direct-pane component, because this is not a question about
              // which renderer exists. Without it the bundle never loads,
              // `resolveLayoutComponent` returns the unsupported placeholder,
              // and the region asserts a cause the server never derived and
              // that is false: `Plugin layout component "X" is not installed
              // or registered.` — sending the reader to reinstall a plugin
              // this Station already has. Same shape as the remote-isolation
              // branch in `UnsupportedLayoutComponent`, which exists for
              // exactly this reason and says so.
              const Component = layoutTabUnavailable(tab)
                ? UnavailableLayoutTab
                : (trustedPluginLayout ??
                  resolveLayoutComponent(tab.component));
              return (
                <div key={tab.id} className="workspace-tab-content">
                  <Component
                    key={`${tab.id}-${refreshKey}`}
                    layout={layout}
                    activeTab={tab}
                    onLaunchPrompt={onLaunchPrompt}
                    {...props}
                  />
                </div>
              );
            })
          : // Fallback for layouts without tabs
            (() => {
              if (layout?.dashboard) return null;
              const Component = resolveLayoutComponent(componentId);
              return (
                <Component
                  key={refreshKey}
                  layout={layout}
                  activeTab={activeTab}
                  onLaunchPrompt={onLaunchPrompt}
                  {...props}
                />
              );
            })()}
      </>
    );
  } catch (error) {
    log.api('Error rendering layout:', error);
    return (
      <FullScreenError
        title="Error loading layout"
        description="Something unexpected happened while rendering this layout."
        onRetry={() => window.location.reload()}
      />
    );
  }
}
