import type { AgentQuickPrompt } from '@kontourai/station-contracts/agent';
import type { AgentId } from '@kontourai/station-contracts/agent-identity';
import {
  LayoutNavigationProvider,
  useProjectLayoutQuery,
} from '@kontourai/station-sdk';
import { useWorkspacePaneHostActionsQuery } from '@kontourai/station-sdk/workspace-pane';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isLayoutRecordAbsent } from '../app-shell/layout-record-absent';
import { Button } from '../components/Button';
import { ResponsiveSurfaceActions } from '../components/ResponsiveDialogSurface';
import {
  describeReadFailure,
  ErrorState,
  SkeletonList,
  useRetainedReadFailure,
} from '../components/state';
import { useAgents } from '../contexts/AgentsContext';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import { useNavigation } from '../contexts/NavigationContext';
import { LAST_PROJECT_LAYOUT_KEY } from '../contexts/navigation-store';
import { useScopedProjectQuery } from '../contexts/ProjectsContext';
import { SDKAdapter } from '../core/SDKAdapter';
import {
  useCreateChatSession,
  useSendMessage,
} from '../hooks/useActiveChatSessions';
import { useSlashCommandHandler } from '../hooks/useSlashCommandHandler';
import { LayoutRenderer } from '../layouts';
import { focusWorkspacePaneHostAction } from '../workspace-panes/workspacePaneHostActionFocus';
import { hasSavedContent, LayoutRecovery } from './apps/SavedLayoutContent';
import './LayoutView.css';
import { layoutWorkspaceShape } from './layout-workspace-shape';
import {
  annotateUnavailableAgentLabel,
  type ProjectAgentFilterState,
  resolveLayoutLaunchAgent,
} from './layoutViewUtils';

export function LayoutView({
  projectSlug,
  layoutSlug,
}: {
  projectSlug: string;
  layoutSlug: string;
}) {
  const { apiBase } = useApiBase();
  const { activeTab, setDockState, setLayoutTab, setActiveChat, navigate } =
    useNavigation();

  const agents = useAgents();
  const layoutQuery = useProjectLayoutQuery(projectSlug, layoutSlug);
  const {
    data: layoutData,
    isLoading: layoutLoading,
    error: layoutQueryError,
    refetch: refetchLayout,
  } = layoutQuery;
  // Held across refetches so a retry (reconnect recovery, SSE resync, the
  // Retry button) does not drop the failure back to the skeleton and flicker.
  const layoutFailure = useRetainedReadFailure(layoutQuery);
  // The 404 the API actually answered — shared with `ProjectLayoutRenderer`,
  // which turns on the same answer to substitute an unplaced builtin layout
  // kind (#2065). See `isLayoutRecordAbsent` for why it is one derivation.
  // Read from the retained failure too, so re-checking a 404 keeps saying so.
  const layoutMissing = isLayoutRecordAbsent(
    layoutFailure?.error ?? layoutQueryError,
    false,
  );
  // A layout that is gone must not stay the restore target for `/`, or the
  // next cold load routes straight back into this not-found state. Done in an
  // effect, not in render: this is a write, and the render that discovered the
  // 404 may be discarded or replayed.
  useEffect(() => {
    if (!layoutMissing) return;
    try {
      localStorage.removeItem(LAST_PROJECT_LAYOUT_KEY);
    } catch {}
  }, [layoutMissing]);
  // The real two-input rule (archive#1004 closure residual)
  // needs this project's `ProjectConfig.agents` opt-in filter, not just
  // ownership — cache-shared with any other mounted consumer of the same
  // `['projects', projectSlug]` query key (project settings, sidebar), so
  // this rarely costs a fresh request.
  //
  // `isSuccess` (not just `data` truthiness) drives the ready/unknown
  // discriminant (archive#1004 closure, new): a project
  // legitimately without an `agents` filter still resolves `data` to an
  // object with `agents: undefined`, so gating on `data` alone can't tell
  // "no filter" apart from "haven't fetched yet" / "errored" — both read
  // as `undefined` either way. Only a SETTLED, SUCCESSFUL fetch may assert
  // "ready"; a still-loading or permanently-errored query stays 'unknown'
  // forever, so launches stay refused rather than failing open.
  const { data: projectConfig, isSuccess: projectConfigReady } =
    useScopedProjectQuery(projectSlug);
  const hostAuthority = useHostRequestAuthorityScope();
  const hostActions = useWorkspacePaneHostActionsQuery(projectSlug, {
    requestScope: hostAuthority,
    enabled: Boolean(hostAuthority),
  });
  const packageId = layoutData?.config?.plugin;
  // Plugin-owned launches always belong to captured server admission. A
  // catalog is display evidence, never permission to revive saved actions.
  const hostOwnsGlobalActions = typeof packageId === 'string';
  const noticeScope = JSON.stringify([packageId, projectSlug, layoutSlug]);
  const [pluginActionNotice, setPluginActionNotice] = useState<{
    scope: string;
    message: string;
  }>();
  const hasSavedPluginGlobals =
    hostOwnsGlobalActions &&
    Boolean(
      layoutData?.config?.actions?.length ||
        layoutData?.config?.globalSkills?.length,
    );
  const notice = hostOwnsGlobalActions
    ? ((pluginActionNotice?.scope === noticeScope
        ? pluginActionNotice.message
        : undefined) ??
      (hasSavedPluginGlobals
        ? 'Run supported plugin actions from the workspace action bar. Other saved actions are unavailable until the plugin is updated.'
        : undefined))
    : undefined;
  const projectAgentFilterAgents = projectConfig?.agents;
  const projectAgentFilter: ProjectAgentFilterState = useMemo(
    () =>
      projectConfigReady
        ? { status: 'ready' as const, agents: projectAgentFilterAgents }
        : { status: 'unknown' as const },
    [projectConfigReady, projectAgentFilterAgents],
  );

  // §3.3 two-input rule at launch time (archive#1004): every
  // prompt/action agent ref is annotated — never silently dropped — when
  // its `agent` isn't available in THIS project (owned by another project,
  // or global-but-excluded-by-the-project's-filter). `handleLaunchPrompt`
  // below independently refuses to launch it regardless of this
  // annotation.
  const annotateAgentRef = <T extends { label: string; agent?: AgentId }>(
    item: T,
  ): T =>
    annotateUnavailableAgentLabel(
      item,
      agents,
      projectSlug,
      projectAgentFilter,
    );

  const reviewPluginAction = <T extends { label: string }>(item: T): T =>
    hostOwnsGlobalActions
      ? {
          ...item,
          type: 'prompt',
          label: item.label.startsWith('Review ')
            ? item.label
            : `Review ${item.label}`,
        }
      : item;

  // Map LayoutConfig → workspace shape. Shared with the Board host (#2062),
  // which renders the same records through the same `LayoutRenderer`.
  const layout = layoutWorkspaceShape(layoutData, {
    annotateAgentRef,
    reviewPluginAction,
    hostOwnsGlobalActions,
  });

  const createChatSession = useCreateChatSession();
  const slashCommandHandler = useSlashCommandHandler();

  // Set active tab via NavigationContext
  const setActiveTabId = useCallback(
    (tabId: string) => {
      setLayoutTab(layoutSlug, tabId);
    },
    [layoutSlug, setLayoutTab],
  );

  // Use the active tab when it still exists in this layout; otherwise fall back
  // to the first tab. Guarding against a stale id matters because a remembered
  // tab (restored on layout switch) may have since been deleted.
  const layoutTabs = layout?.tabs ?? [];
  const activeTabId =
    (activeTab && layoutTabs.some((t: any) => t.id === activeTab)
      ? activeTab
      : layoutTabs[0]?.id) || '';

  const [refreshKey, setRefreshKey] = useState(0);
  const queryClient = useQueryClient();
  const isFetching = useIsFetching();

  // Wrap slash command handler to match useSendMessage signature
  const handleSlashCommand = useCallback(
    async (sessionId: string, content: string) => {
      return await slashCommandHandler(sessionId, content, {
        autocomplete: {
          openModel: () => {},
          closeCommand: () => {},
          closeAll: () => {},
        },
      });
    },
    [slashCommandHandler],
  );

  const sendMessage = useSendMessage(
    apiBase,
    undefined,
    undefined,
    handleSlashCommand,
  );

  const activeTabObject = layout?.tabs?.find((t: any) => t.id === activeTabId);
  const agent = agents.find((a) => a.slug === layout?.defaultAgent);

  const handleLaunchPrompt = useCallback(
    async (prompt: AgentQuickPrompt) => {
      // Even a stale renderer callback cannot select an unqualified Agent
      // after uninstall, withdrawal, or a catalog/SSE race.
      if (typeof packageId === 'string') {
        const actionId =
          typeof prompt.id === 'string' && prompt.id.startsWith(`${packageId}:`)
            ? prompt.id.slice(packageId.length + 1)
            : undefined;
        const contribution = hostActions.data?.contributions.find(
          ({ projection }) => projection.owner.pluginId === packageId,
        );
        if (
          actionId &&
          hostAuthority?.isCurrent() &&
          contribution?.projection.actions.some(
            (action) => action.id === actionId,
          ) &&
          focusWorkspacePaneHostAction(projectSlug, packageId, actionId)
        )
          return;
        setPluginActionNotice({
          scope: noticeScope,
          message:
            'This saved plugin action is unavailable. Use a supported workspace action, or update or reinstall the plugin.',
        });
        return;
      }
      // Never a silent launch (archive#1004): resolves only
      // to an agent actually available in THIS project — an agent owned by
      // a different project is refused here even if it was somehow still
      // clickable (e.g. a stale annotation, a plugin-rendered custom tab
      // that ignores the label marker above).
      const targetAgent = resolveLayoutLaunchAgent(
        prompt.agent || layout?.defaultAgent,
        agents,
        projectSlug,
        projectAgentFilter,
      );
      if (!targetAgent) return;

      // The layout declaration carries the message text itself; there is no
      // second server-side store to resolve an id against.
      const promptText = prompt.prompt;

      const sessionId = createChatSession(
        targetAgent.slug,
        targetAgent.name,
        prompt.label,
        projectSlug,
      );
      setActiveChat(sessionId);
      setDockState(true);

      await sendMessage(sessionId, targetAgent.slug, undefined, promptText);
    },
    [
      packageId,
      noticeScope,
      hostActions.data,
      hostAuthority,
      agents,
      layout?.defaultAgent,
      createChatSession,
      sendMessage,
      setDockState,
      setActiveChat,
      projectSlug,
      projectAgentFilter,
    ],
  );

  const handleRefresh = useCallback(() => {
    // Clear layout-scoped sessionStorage (context state + tab navigation hashes)
    const slug = layoutSlug;
    const prefixes = [`layout:${slug}`, `layout-${slug}-tab-`];
    prefixes.push(`layout:${projectSlug}:${slug}`);

    const keysToRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key && prefixes.some((p) => key.startsWith(p))) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((key) => sessionStorage.removeItem(key));

    // Invalidate all active React Query caches — only mounted queries refetch
    queryClient.invalidateQueries();

    setRefreshKey((prev) => prev + 1);
  }, [projectSlug, layoutSlug, queryClient]);

  const backToProject = (
    <Button onClick={() => navigate(`/projects/${projectSlug}`)}>
      Back to project
    </Button>
  );

  // 4-HOME-009. A layout that does not exist is a 404 the API already
  // answered; it used to `navigate` from inside render — a side effect React
  // does not guarantee, which is why the whimsical loader rotated forever over
  // an answered request — and a silent redirect hid the broken deep link
  // anyway. Render the shared not-found state with a way back instead.
  if (layoutMissing) {
    return (
      <ErrorState
        className="layout-view-state"
        title="Layout not found"
        description={
          <>
            This project has no layout called <code>{layoutSlug}</code>. It may
            have been removed, or the link may be out of date.
          </>
        }
        action={backToProject}
      />
    );
  }

  // A failure stays on screen while a retry is in flight; only the Retry
  // button reports the attempt. Dropping to the skeleton on every attempt is
  // what made an outage flicker.
  if (layoutFailure) {
    return (
      <ErrorState
        className="layout-view-state"
        title="Couldn't open this layout"
        description={describeReadFailure(layoutFailure.error)}
        action={
          <ResponsiveSurfaceActions>
            <Button
              pending={layoutFailure.retrying}
              onClick={() => void refetchLayout()}
            >
              Retry
            </Button>
            {backToProject}
          </ResponsiveSurfaceActions>
        }
      />
    );
  }

  if (layoutLoading) {
    return (
      <div className="layout-view-pending">
        <SkeletonList count={1} label="Opening layout" />
        {backToProject}
      </div>
    );
  }

  // The loader's bound: the query has settled, and it did not produce a
  // layout this view can render. Previously this fell back into the same
  // indefinite loader as a request still in flight, so an empty or
  // unrenderable answer looked exactly like a slow one.
  if (!layout) {
    return (
      <ErrorState
        className="layout-view-state"
        title="Couldn't load this layout"
        description="Station received an answer for this layout but could not read it."
        action={
          <ResponsiveSurfaceActions>
            <Button variant="primary" onClick={() => void refetchLayout()}>
              Retry
            </Button>
            {backToProject}
          </ResponsiveSurfaceActions>
        }
      />
    );
  }

  if (layoutData && !layout.tabs.length && hasSavedContent(layoutData))
    return <LayoutRecovery layout={layoutData} />;

  return (
    <SDKAdapter layout={layout}>
      <LayoutNavigationProvider
        activeTabId={activeTabId}
        layoutSlug={layout?.slug}
      >
        {notice ? (
          <p className="layout-action-notice" role="status">
            {notice}
          </p>
        ) : null}
        {layoutData && <LayoutRecovery layout={layoutData} />}
        <LayoutRenderer
          layout={layout}
          activeTab={activeTabObject}
          activeTabId={activeTabId}
          onTabChange={setActiveTabId}
          agent={agent}
          componentId={activeTabObject?.component}
          onLaunchPrompt={handleLaunchPrompt}
          onShowChat={() => setDockState(true)}
          refreshKey={refreshKey}
          onRefresh={handleRefresh}
          loading={isFetching > 0}
        />
      </LayoutNavigationProvider>
    </SDKAdapter>
  );
}
