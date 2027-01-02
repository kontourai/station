import type {
  WorkspacePaneDescriptor,
  WorkspacePaneInstance,
  WorkspacePaneRendererCandidate,
} from '@kontourai/station-contracts';
import { WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-coding-panels';
import { withWorkspacePaneInstanceLayoutBinding } from '@kontourai/station-contracts/workspace-pane';
import type { WorkspacePaneAvailabilityAction } from '@kontourai/station-contracts/workspace-pane-availability';
import { matchesLegacyProjectLayoutPaneId } from '@kontourai/station-contracts/workspace-pane-layout-adapter';
import { useProjectLayoutQuery } from '@kontourai/station-sdk';
import { type ReactNode, useEffect, useState } from 'react';
import { Button } from '../components/Button';
import { ErrorState, SkeletonList } from '../components/state';
import { useConfig } from '../contexts/ConfigContext';
import { useNavigation } from '../contexts/NavigationContext';
import { LayoutRenderer } from '../layouts';
import { describeStationFailure } from '../utils/stationFailure';
import { getBuiltinWorkspacePaneRenderer } from './builtinWorkspacePaneRegistry';
import { trackMcpAppDisplayModeDecision } from './mcpAppDisplayModeTelemetry';
import { PluginWorkspacePaneSDKBoundary } from './PluginWorkspacePaneSDKBoundary';
import { relatedPaneCaller } from './relatedPanesHost';
import { useResolvedWorkspacePaneCatalog } from './resolvedWorkspacePaneCatalog';
import { TurnedOffReason, TurnOnLayout } from './TurnOnLayout';
import { WorkspacePaneAvailabilityList } from './WorkspacePaneAvailabilityList';
import { WorkspacePaneCatalogRefreshNotice } from './WorkspacePaneCatalogRefreshNotice';
import { WorkspacePaneFrame } from './WorkspacePaneFrame';
import { WorkspacePaneStandardDataView } from './WorkspacePaneStandardDataView';
import {
  presentWorkspacePaneCatalogEntry,
  type WorkspacePaneAvailabilityCatalogEntry,
} from './workspacePaneAvailabilityPresentation';
import {
  WORKSPACE_PANE_ACTION_ELSEWHERE,
  WORKSPACE_PANE_AVAILABILITY_CHECKING,
  WORKSPACE_PLUGIN_PANE_UNBOUND,
} from './workspacePaneCopy';
import { workspacePaneRequiresLayoutIdentity } from './workspacePaneDirectRoute';
import { isWorkspacePaneInstanceOwnedByProject } from './workspacePaneHostAdmission';
import {
  resolveClientTrustedPluginLayout,
  selectClientWorkspacePaneRenderer,
} from './workspacePaneRendererSelection';
// This route renders the shared project-surface frame (`project-page` /
// `project-page__inner`), and it is its OWN lazily loaded chunk — so it
// imports the stylesheet that defines that frame rather than inheriting the
// project page's chunk. #1636: without this a direct load of a pane's URL
// rendered it edge to edge with no padding, while arriving from the project
// page looked right.
//
// The frame root also carries `data-workspace-pane-route`, which replaces the
// `project-page__workspace-pane-route` class this route used to emit. That
// class had no rule in any stylesheet in the repo and never had one: it is a
// hook for tests and for the Tauri shell's diagnostics, not a style contract.
// Spelling a hook as a `project-page__*` BEM element promises a rule in the
// project page's stylesheet — which is precisely the confusion that let the
// three REAL borrowed classes above go unnoticed — so it says what it is.
import '../views/project-page-frame.css';

type McpResourceFailure = {
  descriptorId: string;
  instanceId: string;
  ref: string;
  fingerprint: string;
};

/**
 * A terminal MCP fact applies only to the declaration that made its complete
 * presentation set eligible. Include the complete normalized descriptor (the
 * renderer ref and versioned identity live there), the selected renderer, and
 * the placed contribution snapshot. The standard-data alternative's
 * contribution and incarnation remain inside the descriptor, so a lifecycle
 * replacement cannot consume a result from its predecessor.
 */
function mcpResolutionFingerprint(
  descriptor: WorkspacePaneDescriptor | undefined,
  candidate: WorkspacePaneRendererCandidate | undefined,
  instance: WorkspacePaneInstance | undefined,
): string | undefined {
  if (candidate?.renderer.kind !== 'mcp-tool-ui' || !instance) return undefined;
  return JSON.stringify({
    descriptor,
    renderer: candidate,
    contribution: instance.boundContext?.contribution,
  });
}

function declaredStandardDataAlternative(
  candidate: WorkspacePaneRendererCandidate | undefined,
): WorkspacePaneRendererCandidate | undefined {
  return candidate?.source === 'alternative' &&
    candidate.renderer.kind === 'standard-data'
    ? candidate
    : undefined;
}

export function WorkspacePaneRouteView({
  projectSlug,
  projectName,
  layoutSlug,
  descriptorId,
  instanceId,
}: {
  projectSlug: string;
  projectName?: string;
  layoutSlug?: string;
  descriptorId: string;
  instanceId: string;
}) {
  const { navigate } = useNavigation();
  const config = useConfig();
  const catalog = useResolvedWorkspacePaneCatalog(projectSlug);
  const [mcpResourceFailure, setMcpResourceFailure] =
    useState<McpResourceFailure>();
  const entry = catalog.entries.find(
    (candidate) =>
      candidate.descriptor.id === descriptorId &&
      candidate.instance &&
      (candidate.instance.instanceId === instanceId ||
        matchesLegacyProjectLayoutPaneId(candidate.instance, instanceId)),
  );
  const requiresSelectedLayout = entry
    ? workspacePaneRequiresLayoutIdentity(entry.descriptor)
    : false;
  const layoutQuery = useProjectLayoutQuery(projectSlug, layoutSlug ?? '', {
    enabled: requiresSelectedLayout && Boolean(layoutSlug),
  });
  const currentMcpResolutionFingerprint = mcpResolutionFingerprint(
    entry?.descriptor,
    entry?.selectedRenderer,
    entry?.instance,
  );

  useEffect(() => {
    setMcpResourceFailure((current) =>
      current?.fingerprint === currentMcpResolutionFingerprint
        ? current
        : undefined,
    );
  }, [currentMcpResolutionFingerprint]);

  const handleAction = (
    _entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ): string => {
    if (action.code === 'retry-availability-check') {
      void catalog.refetch();
      return WORKSPACE_PANE_AVAILABILITY_CHECKING;
    }
    return WORKSPACE_PANE_ACTION_ELSEWHERE;
  };

  const canExecuteAction = (
    _entry: WorkspacePaneAvailabilityCatalogEntry,
    action: WorkspacePaneAvailabilityAction,
  ) => action.code === 'retry-availability-check';

  if (catalog.isLoading && !entry) {
    return <SkeletonList count={1} label="Loading workspace pane" />;
  }
  // #2319: a failed background revalidation keeps the answer it had; only a
  // catalog that never loaded is an error screen.
  if (catalog.isError && catalog.data === undefined) {
    return (
      <ErrorState
        title="Couldn't load this pane"
        action={
          <Button
            onClick={() => void catalog.refetch()}
            pending={catalog.isFetching}
          >
            Retry
          </Button>
        }
      />
    );
  }
  // #2345: "doesn't have that pane" is a claim about the CURRENT catalog.
  // When the refresh just failed, the cached one cannot support it (a plugin
  // installed elsewhere while the route was down is exactly the pane a deep
  // link would name), so say what is actually known.
  if (!entry && catalog.isRefetchError) {
    return (
      <ErrorState
        title="Couldn’t refresh panes"
        description="Station couldn’t check this Project’s current panes, so it can’t tell whether this one exists."
        action={
          <Button
            onClick={() => void catalog.refetch()}
            pending={catalog.isFetching}
          >
            Retry
          </Button>
        }
      />
    );
  }
  if (!entry) {
    return (
      <ErrorState
        title="Workspace pane not found"
        description="This Project doesn’t have that pane."
        action={
          <button
            type="button"
            onClick={() =>
              navigate(`/projects/${encodeURIComponent(projectSlug)}`)
            }
          >
            Back to Project
          </button>
        }
      />
    );
  }

  // #2345: the pane below comes from a catalog whose refresh just failed.
  // It still works, so it stays mounted, marked as possibly out of date.
  const refreshNotice =
    catalog.data === undefined ? null : (
      <WorkspacePaneCatalogRefreshNotice
        projectSlug={projectSlug}
        projectName={projectName}
        retainedAt={catalog.dataUpdatedAt}
        failed={catalog.isRefetchError}
        failure={
          catalog.error
            ? describeStationFailure(catalog.error).title
            : undefined
        }
        onRetry={() => void catalog.refetch()}
        retrying={catalog.isFetching}
      />
    );

  // The states below are facts about the catalog too ("unavailable",
  // "cannot mount"), so a failed refresh qualifies them the same way.
  const withRefreshNotice = (state: ReactNode) =>
    refreshNotice ? (
      <>
        {refreshNotice}
        {state}
      </>
    ) : (
      state
    );

  const matchingMcpResourceFailure =
    mcpResourceFailure?.descriptorId === entry.descriptor.id &&
    mcpResourceFailure.instanceId === entry.instance?.instanceId &&
    mcpResourceFailure.fingerprint === currentMcpResolutionFingerprint
      ? mcpResourceFailure
      : undefined;
  const asyncRendererSelection =
    matchingMcpResourceFailure && entry.instance
      ? selectClientWorkspacePaneRenderer(entry.descriptor, {
          mcpAppsEnabled: config?.mcpUiHost !== false,
          instance: entry.instance,
          unavailableMcpToolRefs: matchingMcpResourceFailure
            ? [matchingMcpResourceFailure.ref]
            : undefined,
        })
      : undefined;
  const selectedRenderer =
    declaredStandardDataAlternative(
      asyncRendererSelection?.state === 'selected'
        ? asyncRendererSelection.candidate
        : undefined,
    ) ?? entry.selectedRenderer;

  const handleMcpUiResolution = (resolution: {
    ref: string;
    status: 'missing_resource' | 'render_revoked';
  }) => {
    if (
      !entry.instance ||
      !currentMcpResolutionFingerprint ||
      selectedRenderer?.renderer.kind !== 'mcp-tool-ui' ||
      selectedRenderer.renderer.ref !== resolution.ref
    ) {
      return;
    }
    setMcpResourceFailure((current) => {
      const next = {
        descriptorId: entry.descriptor.id,
        instanceId: entry.instance!.instanceId,
        ref: resolution.ref,
        fingerprint: currentMcpResolutionFingerprint,
      };
      return current?.descriptorId === next.descriptorId &&
        current.instanceId === next.instanceId &&
        current.ref === next.ref &&
        current.fingerprint === next.fingerprint
        ? current
        : next;
    });
  };

  if (
    entry.availability.state === 'available' &&
    requiresSelectedLayout &&
    !layoutSlug
  ) {
    return withRefreshNotice(
      <ErrorState
        title="Workspace pane needs a selected layout"
        description="Open a Project layout to use this pane with its configured workspace."
        action={
          <button
            type="button"
            onClick={() =>
              navigate(`/projects/${encodeURIComponent(projectSlug)}`)
            }
          >
            Back to Project
          </button>
        }
      />,
    );
  }

  if (
    entry.availability.state === 'available' &&
    entry.instance &&
    !isWorkspacePaneInstanceOwnedByProject(entry.instance, catalog.projectId)
  ) {
    return withRefreshNotice(
      <ErrorState
        title="Workspace pane unavailable"
        description="This pane belongs to a different Project."
      />,
    );
  }

  if (requiresSelectedLayout && layoutSlug && layoutQuery.isLoading) {
    return <SkeletonList count={1} label="Opening this pane" />;
  }
  if (requiresSelectedLayout && layoutSlug && !layoutQuery.data) {
    return withRefreshNotice(
      <ErrorState
        title="Workspace pane unavailable"
        description="The selected layout no longer resolves for this Project."
      />,
    );
  }
  const boundInstance =
    entry.instance && requiresSelectedLayout && layoutQuery.data
      ? withWorkspacePaneInstanceLayoutBinding(entry.instance, layoutQuery.data)
      : entry.instance;
  if (entry.instance && requiresSelectedLayout && !boundInstance) {
    return withRefreshNotice(
      <ErrorState
        title="Workspace pane unavailable"
        description="Station could not bind this pane to the selected layout."
      />,
    );
  }

  if (
    entry.availability.state === 'available' &&
    selectedRenderer?.renderer.kind === 'standard-data' &&
    boundInstance
  ) {
    return (
      <section
        className="project-page"
        data-workspace-pane-route=""
        aria-label={entry.descriptor.name}
      >
        <div className="project-page__inner">
          {refreshNotice}
          <WorkspacePaneFrame
            instanceId={boundInstance.instanceId}
            paneName={entry.descriptor.name}
          >
            <WorkspacePaneStandardDataView
              renderer={selectedRenderer.renderer}
              instance={boundInstance}
            />
          </WorkspacePaneFrame>
        </div>
      </section>
    );
  }

  const Pane = getBuiltinWorkspacePaneRenderer(
    entry.descriptor,
    entry.instance,
  );
  if (
    entry.availability.state === 'available' &&
    Pane &&
    boundInstance &&
    catalog.projectId
  ) {
    const fill =
      entry.descriptor.id === WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID;
    return (
      <section
        className="project-page"
        data-workspace-pane-route=""
        data-workspace-pane-fill={fill || undefined}
        aria-label={entry.descriptor.name}
      >
        <div className="project-page__inner">
          {refreshNotice}
          <WorkspacePaneFrame
            instanceId={boundInstance.instanceId}
            paneName={entry.descriptor.name}
            fill={fill}
          >
            <Pane descriptor={entry.descriptor} instance={boundInstance} />
          </WorkspacePaneFrame>
        </div>
      </section>
    );
  }

  const trustedPluginLayout =
    selectedRenderer?.renderer.kind === 'plugin-component' && entry.instance
      ? resolveClientTrustedPluginLayout(
          entry.descriptor,
          selectedRenderer,
          entry.instance,
        )
      : null;

  if (
    entry.availability.state === 'available' &&
    selectedRenderer &&
    boundInstance &&
    selectedRenderer.renderer.kind !== 'standard-data' &&
    (selectedRenderer.renderer.kind !== 'plugin-component' ||
      trustedPluginLayout !== null)
  ) {
    const selectedTab = {
      id: boundInstance.instanceId,
      label: entry.descriptor.name,
      description: entry.descriptor.description,
      component: selectedRenderer.renderer,
      actions: entry.descriptor.actions,
    };
    const paneLayout = {
      name: entry.descriptor.name,
      slug: boundInstance.instanceId,
      tabs: [selectedTab],
    };
    const renderer = (
      <LayoutRenderer
        componentId={selectedRenderer.renderer}
        trustedPluginLayout={trustedPluginLayout ?? undefined}
        layout={paneLayout}
        activeTab={selectedTab}
        activeTabId={selectedTab.id}
        onMcpUiResolution={handleMcpUiResolution}
        mcpUiResolutionIdentity={currentMcpResolutionFingerprint}
        mcpUiPaneIdentity={{
          descriptorId: boundInstance.descriptorId,
          instanceId: boundInstance.instanceId,
          stateKey: boundInstance.stateKey,
        }}
        onMcpUiDisplayModeDecision={trackMcpAppDisplayModeDecision}
      />
    );
    const owningPluginName =
      trustedPluginLayout &&
      boundInstance.boundContext?.contribution?.provenance.origin === 'plugin'
        ? boundInstance.boundContext.contribution.provenance.pluginId
        : undefined;
    if (trustedPluginLayout && (!owningPluginName || !catalog.projectSlug)) {
      return withRefreshNotice(
        <ErrorState
          title="Workspace pane unavailable"
          description={WORKSPACE_PLUGIN_PANE_UNBOUND}
        />,
      );
    }
    return (
      <section
        className="project-page"
        data-workspace-pane-route=""
        aria-label={entry.descriptor.name}
      >
        <div className="project-page__inner">
          {refreshNotice}
          <WorkspacePaneFrame
            instanceId={boundInstance.instanceId}
            paneName={entry.descriptor.name}
          >
            {trustedPluginLayout ? (
              // The server-issued catalog Project id matches this occurrence
              // above, and the slug comes from that same Project record. Reuse
              // the ONE SDK composition; do not create parallel authorities.
              <PluginWorkspacePaneSDKBoundary
                layout={paneLayout}
                projectSlug={catalog.projectSlug!}
                pluginName={owningPluginName!}
                related={
                  catalog.projectId
                    ? relatedPaneCaller({
                        occurrenceId: String(boundInstance.instanceId),
                        instance: boundInstance,
                        projectId: catalog.projectId,
                        projectSlug: catalog.projectSlug!,
                        layoutSlug: layoutSlug ?? null,
                        projectPane: true,
                        label: entry.descriptor.name,
                      })
                    : null
                }
              >
                {renderer}
              </PluginWorkspacePaneSDKBoundary>
            ) : (
              renderer
            )}
          </WorkspacePaneFrame>
        </div>
      </section>
    );
  }

  if (entry.availability.state === 'available') {
    return withRefreshNotice(
      <ErrorState
        title={`${entry.descriptor.name} unavailable`}
        description="This version of Station doesn’t include this pane."
        action={
          <button
            type="button"
            onClick={() =>
              navigate(`/projects/${encodeURIComponent(projectSlug)}`)
            }
          >
            Back to Project
          </button>
        }
      />,
    );
  }

  const presentation = presentWorkspacePaneCatalogEntry(entry);
  if (presentation.turnedOff)
    return (
      <section
        className="project-page"
        data-workspace-pane-route=""
        aria-labelledby="workspace-pane-route-title"
      >
        <div className="project-page__inner">
          {refreshNotice}
          <div className="content-stack">
            <h2 id="workspace-pane-route-title">
              {entry.descriptor.name} is turned off
            </h2>
            {presentation.turnedOff.layout ? (
              <TurnOnLayout layout={presentation.turnedOff.layout}>
                <p>
                  <TurnedOffReason {...presentation} />
                </p>
              </TurnOnLayout>
            ) : (
              <p>
                <TurnedOffReason {...presentation} />
              </p>
            )}
          </div>
        </div>
      </section>
    );

  return (
    <section
      className="project-page"
      data-workspace-pane-route=""
      aria-labelledby="workspace-pane-route-title"
    >
      <div className="project-page__inner">
        {refreshNotice}
        <h2 id="workspace-pane-route-title">
          {entry.descriptor.name} unavailable
        </h2>
        <WorkspacePaneAvailabilityList
          entries={[entry]}
          aria-label="Workspace pane availability"
          onSelect={() => undefined}
          onAction={handleAction}
          canExecuteAction={canExecuteAction}
        />
      </div>
    </section>
  );
}
