import { isPluginRegistryTrust } from '@kontourai/station-contracts/registry-trust';
import {
  parseWorkspacePaneDescriptor,
  workspacePaneModesSatisfiableBy,
} from '@kontourai/station-contracts/workspace-pane';
import { resolveWorkspacePaneAvailability } from '@kontourai/station-contracts/workspace-pane-availability';
import { usePluginsQuery } from '@kontourai/station-sdk';
import type { InstalledPluginRecord } from '@kontourai/station-sdk/client';
import { useEffect, useState } from 'react';
import { ArrowDownGlyph, ArrowRightGlyph } from '../../components/icons/Glyph';
import { usePaneRelations } from '../../contexts/PaneRelationsContext';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { pluginRegistry } from '../../core/PluginRegistry';
import { PluginWorkspacePaneSDKBoundary } from '../../workspace-panes/PluginWorkspacePaneSDKBoundary';
import { relatedPaneCaller } from '../../workspace-panes/relatedPanesHost';
import {
  type ResolvedWorkspacePaneCatalogEntry,
  useResolvedWorkspacePaneCatalog,
} from '../../workspace-panes/resolvedWorkspacePaneCatalog';
import { WorkspacePaneFrame } from '../../workspace-panes/WorkspacePaneFrame';
import { isWorkspacePaneInstanceOwnedByProject } from '../../workspace-panes/workspacePaneHostAdmission';
import { resolveClientTrustedPluginLayout } from '../../workspace-panes/workspacePaneRendererSelection';

interface TaskScope {
  taskId: string;
  projectId: string;
  projectSlug: string;
}

const taskContexts = new Set(['project', 'task'] as const);

function taskApp(
  {
    descriptor,
    instance,
    selectedRenderer,
    rendererGate,
    availabilityInput,
  }: ResolvedWorkspacePaneCatalogEntry,
  scope: TaskScope,
  stationId: string,
  plugins: readonly InstalledPluginRecord[],
) {
  const bound = instance?.boundContext;
  const contribution = bound?.contribution;
  const pluginId = contribution?.provenance.pluginId;
  if (
    !instance ||
    !pluginId ||
    !contribution?.lifecycleGeneration ||
    !isWorkspacePaneInstanceOwnedByProject(instance, scope.projectId) ||
    (bound?.taskId !== undefined && bound.taskId !== scope.taskId) ||
    descriptor.provenance.origin !== 'plugin' ||
    descriptor.provenance.pluginId !== pluginId ||
    !descriptor.placement.supportedRegions.some(
      (region) => region === 'primary' || region === 'standalone',
    ) ||
    rendererGate ||
    selectedRenderer?.source !== 'primary' ||
    selectedRenderer.renderer.kind !== 'plugin-component' ||
    availabilityInput?.pluginVisibility !== 'visible' ||
    availabilityInput.installation !== 'ready'
  )
    return null;

  const mode = workspacePaneModesSatisfiableBy(descriptor, taskContexts).find(
    ({ contextRequirement: needs }) =>
      needs?.task &&
      !needs.requiredAgents?.length &&
      !needs.requiredProviders?.length,
  );
  if (!mode) return null;
  // The Project catalog cannot know which Task the viewer just opened.
  // Supply that one fact and recheck every downstream requirement.
  const availability = resolveWorkspacePaneAvailability(
    {
      ...availabilityInput,
      context: { ...availabilityInput.context, task: 'present' },
    },
    mode.contextRequirement,
  );
  if (availability.state !== 'available') return null;

  // The inventory and Project catalog can refresh independently during an update.
  const current = parseWorkspacePaneDescriptor(descriptor);
  if (!current) return null;
  const plugin = plugins.find((row) => row.name === pluginId);
  const loaded = pluginRegistry.getLayoutManifest(pluginId);
  if (
    !plugin ||
    'status' in plugin ||
    !plugin.hasBundle ||
    plugin.browserDisabled ||
    plugin.installationReadiness?.state !== 'ready' ||
    !plugin.installationGeneration ||
    plugin.installationGeneration !== loaded?.installationGeneration ||
    plugin.version !== contribution.version ||
    !Array.isArray(plugin.workspacePanes) ||
    !plugin.workspacePanes.some(
      (pane) =>
        pane?.id === descriptor.id &&
        JSON.stringify(parseWorkspacePaneDescriptor(pane)) ===
          JSON.stringify(current),
    ) ||
    !hasGrants(plugin.permissions) ||
    !hasGrants(loaded.permissions) ||
    !isPluginRegistryTrust(plugin.registryTrust) ||
    plugin.registryTrust.state === 'unavailable'
  )
    return null;

  const pane = {
    ...instance,
    boundContext: {
      projectId: scope.projectId,
      taskId: scope.taskId,
      contribution,
    },
  };
  const Renderer = resolveClientTrustedPluginLayout(
    descriptor,
    selectedRenderer,
    pane,
  );
  if (!Renderer) return null;
  const caller = relatedPaneCaller({
    ...scope,
    occurrenceId: instance.instanceId,
    instance: pane,
    layoutSlug: null,
    label: descriptor.name,
    target: { descriptorId: descriptor.id, modeId: mode.id, key: scope.taskId },
  });
  if (!caller) return null;
  const signer =
    plugin.registryTrust.state === 'verified'
      ? plugin.registryTrust.receipt.signer
      : null;
  const tab = {
    id: JSON.stringify([
      stationId,
      scope.taskId,
      instance.instanceId,
      caller.generation,
    ]),
    label: descriptor.name,
    component: selectedRenderer.renderer,
  };
  return {
    key: JSON.stringify([tab.id, mode.id, plugin.installationGeneration]),
    caller,
    Renderer,
    tab,
    instanceId: instance.instanceId,
    layout: { name: descriptor.name, slug: tab.id, tabs: [tab] },
    signer,
  };
}

// GET /plugins returns a grant projection in place of the manifest's permission list.
function hasGrants(permissions: unknown) {
  return (
    permissions !== null &&
    typeof permissions === 'object' &&
    'missing' in permissions &&
    Array.isArray(permissions.missing) &&
    permissions.missing.length === 0
  );
}

export function TaskApps(scope: TaskScope) {
  const catalog = useResolvedWorkspacePaneCatalog(scope.projectSlug, {
    refetchOnMount: 'always',
  });
  const plugins = usePluginsQuery({ refetchOnMount: 'always', retry: false });
  const { stationId } = usePaneRelations();
  const model = useRegionModelOptional();
  const [selected, select] = useState<string | null>(null);
  const apps =
    stationId &&
    model &&
    plugins.isFetchedAfterMount &&
    catalog.isFetchedAfterMount &&
    !plugins.isError &&
    !catalog.isError &&
    catalog.projectId === scope.projectId &&
    catalog.projectSlug === scope.projectSlug
      ? catalog.entries.flatMap(
          (entry) => taskApp(entry, scope, stationId, plugins.data ?? []) ?? [],
        )
      : [];
  const active = apps.find((app) => app.key === selected);
  const withdrawn = selected !== null && !active;
  useEffect(() => {
    if (withdrawn) select(null);
  }, [withdrawn]);
  if (!apps.length) return null;

  return (
    <section className="task-workspace__experiences" aria-label="Task apps">
      <h3>Task apps</h3>
      <div className="task-workspace__experience-list">
        {apps.map(({ key, tab, caller, signer }) => (
          <button
            type="button"
            key={key}
            className="task-workspace__experience"
            aria-expanded={active?.key === key}
            onClick={() => select(active?.key === key ? null : key)}
          >
            <span className="task-workspace__experience-label">
              {active?.key === key ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
              <bdi>{tab.label}</bdi>
            </span>
            <span className="task-workspace__experience-owner">
              App {caller.pluginId} ·{' '}
              {signer ? `Signing key ${signer.keyId}` : 'Unverified publisher'}
            </span>
          </button>
        ))}
      </div>
      {active && (
        <WorkspacePaneFrame
          key={active.key}
          instanceId={active.instanceId}
          paneName={active.tab.label}
        >
          <PluginWorkspacePaneSDKBoundary
            layout={active.layout}
            projectSlug={scope.projectSlug}
            pluginName={active.caller.pluginId}
            related={active.caller}
          >
            <active.Renderer layout={active.layout} activeTab={active.tab} />
          </PluginWorkspacePaneSDKBoundary>
        </WorkspacePaneFrame>
      )}
    </section>
  );
}
