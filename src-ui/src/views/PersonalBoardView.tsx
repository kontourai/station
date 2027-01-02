import {
  FullScreenLoader,
  LayoutNavigationProvider,
  StationHttpError,
  usePersonalLayoutQuery,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { Empty, ErrorState } from '../components/state';
import {
  useNavigation,
  useNavigationActions,
} from '../contexts/NavigationContext';
import { SDKAdapter } from '../core/SDKAdapter';
import { LayoutRenderer } from '../layouts';
import { describeStationFailure } from '../utils/stationFailure';
import { hasSavedContent, LayoutRecovery } from './apps/SavedLayoutContent';
import { layoutWorkspaceShape } from './layout-workspace-shape';
import { AgentSetup } from './plugin-management/AgentSetup';
import { SavedWorkReview } from './work-follow-up/SavedWorkReview';

export function PersonalBoardView({ boardSlug }: { boardSlug: string }) {
  const query = usePersonalLayoutQuery(boardSlug);
  const { data: board, isLoading, error, refetch } = query;
  const [refreshKey, setRefreshKey] = useState(0);
  const activeTabId = useNavigation((state) => state.activeTab);
  const { updateParams } = useNavigationActions();
  const setActiveTabId = (tab: string) => updateParams({ tab });

  if (board?.config.workReview !== undefined)
    return <SavedWorkReview query={query} slug={boardSlug} />;

  const layout = layoutWorkspaceShape(board, {
    annotateAgentRef: (item) => item,
    reviewPluginAction: (item) => item,
    hostOwnsGlobalActions: false,
  });

  if (isLoading && !layout) return <FullScreenLoader />;

  if (error || !layout || !board) {
    const missing =
      error instanceof StationHttpError ? error.status === 404 : false;
    return (
      <ErrorState
        title={missing ? 'View not found' : 'Could not open this view'}
        description={
          missing
            ? 'Check your access. If this view moved into a project, open it there.'
            : (describeStationFailure(error as Error | undefined).body ??
              'Station could not read this view.')
        }
        action={
          missing ? undefined : (
            <button type="button" onClick={() => refetch()}>
              Retry
            </button>
          )
        }
      />
    );
  }

  const activeTab =
    layout.tabs.find((tab: { id: string }) => tab.id === activeTabId) ??
    layout.tabs[0];

  if (layout.tabs.length === 0)
    return hasSavedContent(board) ? (
      <LayoutRecovery layout={board} />
    ) : (
      <Empty
        label={layout.name}
        description="This view has no saved content or tabs."
      />
    );

  const pluginApp = typeof board?.config.plugin === 'string';
  return (
    <SDKAdapter layout={layout} appName={pluginApp ? layout.name : undefined}>
      {layout.plugin && <AgentSetup plugin={layout.plugin} />}
      <LayoutRecovery layout={board} />
      <LayoutNavigationProvider
        activeTabId={activeTab?.id}
        layoutSlug={layout.slug}
      >
        <LayoutRenderer
          layout={layout}
          canLaunchPrompts={false}
          showIdentity={pluginApp}
          activeTab={activeTab}
          activeTabId={activeTab?.id}
          onTabChange={setActiveTabId}
          componentId={activeTab?.component}
          refreshKey={refreshKey}
          onRefresh={() => setRefreshKey((key) => key + 1)}
          loading={isLoading}
        />
      </LayoutNavigationProvider>
    </SDKAdapter>
  );
}
