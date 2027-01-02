import type {
  WorkspacePaneDescriptor,
  WorkspacePaneInstance,
} from '@kontourai/station-contracts/workspace-pane';
import {
  type WorkspacePaneAvailability as PaneAvailability,
  resolveWorkspacePaneAvailability,
  type WorkspacePaneAvailabilityInput,
} from '@kontourai/station-contracts/workspace-pane-availability';
import { useProjectWorkspacePanesQuery } from '@kontourai/station-sdk/workspace-pane';
import { useMemo, useSyncExternalStore } from 'react';
import { isDistinctFrameOrigin } from '../components/mcp-ui/frameOrigin';
import { useConfig, useConfigSettled } from '../contexts/ConfigContext';
import { pluginRegistry } from '../core/PluginRegistry';
import {
  developerPaneEnabled,
  useDeveloperFeatures,
} from '../hooks/useDeveloperFeatures';
import {
  type PlatformProfile,
  usePlatformProfile,
} from '../platform/PlatformProfileContext';
import {
  adaptWorkspacePaneAvailabilityInput,
  useWorkspacePaneAvailabilityFacts,
  type WorkspacePaneAvailabilityFacts,
} from './workspacePaneAvailabilityAdapters';
import type { WorkspacePaneAvailabilityCatalogEntry } from './workspacePaneAvailabilityPresentation';
import { selectClientWorkspacePaneRenderer } from './workspacePaneRendererSelection';

type CatalogAvailabilityEntry = {
  descriptorId: WorkspacePaneDescriptor['id'];
  instanceId?: WorkspacePaneInstance['instanceId'];
  /** Server-owned, bounded availability facts; the host adds its renderer fact. */
  input?: WorkspacePaneAvailabilityInput;
  availability: PaneAvailability;
};

type WorkspacePaneCatalogSnapshot = {
  /** Canonical Project identity issued by the catalog route. */
  projectId: string;
  /** Canonical slug issued from the same server-side Project record. */
  projectSlug?: string;
  descriptors: readonly WorkspacePaneDescriptor[];
  instances: readonly WorkspacePaneInstance[];
  /** The layouts a person can turn on and off in Browse layouts. */
  contributions?: readonly { id: string; name: string }[];
  /** Optional only while an older server/SDK pair is in flight. */
  availability?: readonly CatalogAvailabilityEntry[];
};

export type ClientWorkspacePaneRendererPresence =
  | 'present'
  | 'missing'
  | 'unknown';

export interface ResolvedWorkspacePaneCatalogEntry
  extends WorkspacePaneAvailabilityCatalogEntry {
  descriptor: WorkspacePaneDescriptor;
  /** Absent for a known descriptor which has not yet been placed. */
  instance?: WorkspacePaneInstance;
  /**
   * Client-side component registration, deliberately separate from the
   * resolver result. Presence here never proves the renderer executed.
   */
  clientRendererPresence: ClientWorkspacePaneRendererPresence;
  pluginManifestPresent?: boolean;
  /** Hosts that supply more context must rerun all checks for the chosen mode. */
  availabilityInput?: WorkspacePaneAvailabilityInput;
  /** Exact declared renderer selected from host facts; absent when none qualify. */
  selectedRenderer?: Extract<
    ReturnType<typeof selectClientWorkspacePaneRenderer>,
    { state: 'selected' }
  >['candidate'];
}

export interface ResolvedWorkspacePaneCatalog {
  /** Absent only while an older server has not issued a canonical identity. */
  projectId?: string;
  projectSlug?: string;
  entries: readonly ResolvedWorkspacePaneCatalogEntry[];
  /** A display fact for responsive presentation, never a capability verdict. */
  platform: Pick<PlatformProfile, 'target' | 'isMobile' | 'isDesktop'>;
  rendererGate: 'remote-isolation' | null;
}

export function rendererGateFromPluginRegistryLoadStatus(status: {
  failure?: string;
}): 'remote-isolation' | null {
  return status.failure === 'remote-isolation' ? 'remote-isolation' : null;
}

/**
 * Whether the client facts renderer selection reads have SETTLED — and
 * deliberately not "do we have them".
 *
 * #1536 H1-1: this was `config === null`, and `useConfig()` returns null for a
 * FAILED `/api/config` read exactly as it does for one in flight
 * (`ConfigContext.useConfigSnapshot`). The app's query defaults are
 * `retry: 1` with no refetch on mount or focus (`main.tsx`), so a failed config
 * read never retries on its own — every plugin-component and mcp-tool-ui pane
 * would have read "Loading…" forever, with the "Check again" action REMOVED
 * because a pending presentation withholds it. A settled failure has to fall
 * back to the real reason and its retry: it is an answer, not a wait.
 *
 * `configSettled` is `ConfigContext.useConfigSettled()` (`!isFetching`), which
 * is true for an errored read — so an error can only reach the `false` branch
 * here. `configLoaded` is there for the restored-but-revalidating case: the
 * persisted snapshot is data renderer selection can legitimately read, so
 * having it means nothing is pending even while a revalidation is in flight.
 */
export function workspacePaneRendererFactsPending(input: {
  pluginRegistryLoading: boolean;
  /** A config document is readable — restored or freshly fetched. */
  configLoaded: boolean;
  /** The config query has answered, successfully OR with an error. */
  configSettled: boolean;
}): boolean {
  if (input.pluginRegistryLoading) return true;
  return !input.configLoaded && !input.configSettled;
}

/**
 * Whether this descriptor's renderer selection reads a client fact that may not
 * have settled yet.
 *
 * A `plugin-component` is present only once its bundle registers a trusted
 * layout, and an `mcp-tool-ui` only while app config admits the MCP host — both
 * arrive after first paint. A `builtin-component`'s presence is a static
 * canonical-registry check and a `standard-data` view is decided by the
 * instance's own bound contribution: neither can be "not known yet", so
 * neither may claim to be still loading.
 */
function rendererSelectionReadsUnsettledFacts(
  descriptor: WorkspacePaneDescriptor,
): boolean {
  return [
    descriptor.renderer.kind,
    descriptor.alternativeRenderer?.renderer.kind,
  ].some((kind) => kind === 'plugin-component' || kind === 'mcp-tool-ui');
}

function unavailableUntilCatalogIsResolved(): PaneAvailability {
  return {
    state: 'unsupported',
    reason: { code: 'rollout-unknown', source: 'product-rollout' },
    action: { type: 'learn-more', code: 'view-rollout' },
  };
}

/**
 * Re-runs the shared resolver with one host-owned fact. Server input is kept
 * intact, so unknown/required host and deployment capability facts remain
 * fail-closed instead of being replaced by a UI availability shortcut.
 */
export function resolveWorkspacePaneCatalogPresentation(
  snapshot: WorkspacePaneCatalogSnapshot | undefined,
  profile: PlatformProfile,
  facts?: WorkspacePaneAvailabilityFacts,
  mcpAppsEnabled = true,
  pluginFramesEnabled = false,
  rendererGate: 'remote-isolation' | null = null,
  /**
   * The client facts renderer selection reads — the plugin registry's bundles
   * and app config — have not settled. A renderer that is not registered YET
   * is indistinguishable here from one that is gone, so without this the
   * resolver reported `renderer: 'missing'` during every cold load and each
   * plugin pane spent seconds claiming to be "Temporarily unavailable".
   */
  rendererFactsPending = false,
): ResolvedWorkspacePaneCatalog {
  const availabilityByDescriptor = new Map<
    WorkspacePaneDescriptor['id'],
    {
      descriptor?: CatalogAvailabilityEntry;
      instances: Map<
        WorkspacePaneInstance['instanceId'],
        CatalogAvailabilityEntry
      >;
    }
  >();
  for (const entry of snapshot?.availability ?? []) {
    const entries = availabilityByDescriptor.get(entry.descriptorId) ?? {
      instances: new Map<
        WorkspacePaneInstance['instanceId'],
        CatalogAvailabilityEntry
      >(),
    };
    if (entry.instanceId === undefined) {
      entries.descriptor = entry;
    } else {
      entries.instances.set(entry.instanceId, entry);
    }
    availabilityByDescriptor.set(entry.descriptorId, entries);
  }
  const instancesByDescriptor = new Map<
    WorkspacePaneDescriptor['id'],
    WorkspacePaneInstance[]
  >();
  for (const instance of snapshot?.instances ?? []) {
    const instances = instancesByDescriptor.get(instance.descriptorId) ?? [];
    instances.push(instance);
    instancesByDescriptor.set(instance.descriptorId, instances);
  }

  const layouts = new Map(
    (snapshot?.contributions ?? []).map(({ id, name }) => [id, { id, name }]),
  );

  const resolveEntry = (
    descriptor: WorkspacePaneDescriptor,
    instance?: WorkspacePaneInstance,
  ): ResolvedWorkspacePaneCatalogEntry => {
    const rendererSelection = selectClientWorkspacePaneRenderer(descriptor, {
      mcpAppsEnabled,
      pluginFramesEnabled,
      instance,
    });
    const clientRendererPresence =
      rendererSelection.state === 'selected' ? 'present' : 'missing';
    const projections = availabilityByDescriptor.get(descriptor.id);
    const projection = instance
      ? (projections?.instances.get(instance.instanceId) ??
        projections?.descriptor)
      : projections?.descriptor;
    const availabilityInput: WorkspacePaneAvailabilityInput | undefined =
      projection?.input
        ? {
            ...adaptWorkspacePaneAvailabilityInput(
              projection.input,
              facts ?? {},
            ),
            renderer: clientRendererPresence,
          }
        : undefined;
    const availability = availabilityInput
      ? resolveWorkspacePaneAvailability(
          availabilityInput,
          descriptor.modes[0].contextRequirement,
        )
      : unavailableUntilCatalogIsResolved();
    const contributionId = instance?.boundContext?.contribution?.id;
    const layout =
      contributionId === undefined ? undefined : layouts.get(contributionId);
    // A descriptor without a known origin belongs to no app.
    const app =
      descriptor.provenance?.origin === 'plugin'
        ? descriptor.provenance.pluginId
        : undefined;
    return {
      descriptor,
      ...(instance ? { instance } : {}),
      ...(layout ? { layout } : {}),
      availability,
      availabilityInput,
      // Remote isolation can only explain a renderer absence when this
      // descriptor is POSITIVELY plugin-hosted. "Not in the builtin registry"
      // is not that claim — mcp-tool-ui and standard-data renderers are also
      // absent from it, and enabling extensions repairs none of them (sol
      // of archive#2640).
      ...(rendererGate && descriptor.renderer.kind === 'plugin-component'
        ? { rendererGate }
        : app !== undefined && pluginRegistry.turnOff?.isOff(app)
          ? { rendererGate: 'app-off' as const, app }
          : {}),
      // Only where the renderer is not selected AND its selection actually
      // depends on a fact still arriving. A descriptor whose renderer resolved
      // does not become "pending" because some OTHER pane's bundle is slow, and
      // a built-in that is genuinely absent from the canonical registry is not
      // waiting for anything.
      ...(rendererFactsPending &&
      rendererSelection.state !== 'selected' &&
      rendererSelectionReadsUnsettledFacts(descriptor)
        ? { rendererResolution: 'pending' as const }
        : {}),
      clientRendererPresence,
      ...(projection?.input?.context?.pluginManifest === undefined
        ? {}
        : {
            pluginManifestPresent:
              projection.input.context.pluginManifest === 'present',
          }),
      ...(rendererSelection.state === 'selected'
        ? { selectedRenderer: rendererSelection.candidate }
        : {}),
    };
  };

  return {
    ...(snapshot?.projectId ? { projectId: snapshot.projectId } : {}),
    ...(snapshot?.projectSlug ? { projectSlug: snapshot.projectSlug } : {}),
    entries: (snapshot?.descriptors ?? []).flatMap((descriptor) => {
      const instances = instancesByDescriptor.get(descriptor.id) ?? [];
      return instances.length > 0
        ? instances.map((instance) => resolveEntry(descriptor, instance))
        : [resolveEntry(descriptor)];
    }),
    platform: {
      target: profile.target,
      isMobile: profile.isMobile,
      isDesktop: profile.isDesktop,
    },
    rendererGate,
  };
}

/** One resolved-catalog seam for Project, add menu, palette, and direct URL. */
export function useResolvedWorkspacePaneCatalog(
  projectSlug: string,
  options?: { refetchOnMount: 'always' },
) {
  const query = useProjectWorkspacePanesQuery(projectSlug, {
    enabled: Boolean(projectSlug),
    refetchOnMount: options?.refetchOnMount,
    // Never hold the previous Project's catalog across a slug change: its
    // panes would read as this Project's.
    keepPreviousData: false,
  });
  const profile = usePlatformProfile();
  const { flow, readiness, trust } = useDeveloperFeatures();
  const config = useConfig();
  const configSettled = useConfigSettled();
  // The registry is populated asynchronously after the pane catalog may have
  // resolved. Its settled load status is the notification boundary that makes
  // newly registered (including isolated remote) layouts selectable.
  const pluginRegistryLoadStatus = useSyncExternalStore(
    pluginRegistry.subscribe,
    pluginRegistry.getLoadStatus,
  );
  const facts = useWorkspacePaneAvailabilityFacts();
  const catalog = useMemo(() => {
    // Read the snapshot in the calculation as well as subscribing above:
    // its identity is the registry-change invalidation for this projection.
    void pluginRegistryLoadStatus;
    return resolveWorkspacePaneCatalogPresentation(
      query.data as WorkspacePaneCatalogSnapshot | undefined,
      profile,
      facts,
      config?.mcpUiHost !== false,
      isDistinctFrameOrigin(config?.pluginFrameOrigin),
      rendererGateFromPluginRegistryLoadStatus(pluginRegistryLoadStatus),
      workspacePaneRendererFactsPending({
        pluginRegistryLoading: pluginRegistryLoadStatus.state === 'loading',
        configLoaded: config !== null,
        configSettled,
      }),
    );
  }, [
    config,
    config?.mcpUiHost,
    config?.pluginFrameOrigin,
    configSettled,
    facts,
    pluginRegistryLoadStatus,
    profile,
    query.data,
  ]);

  const entries = useMemo(
    () =>
      catalog.entries.filter((entry) =>
        developerPaneEnabled(entry.descriptor, { flow, readiness, trust }),
      ),
    [catalog.entries, flow, readiness, trust],
  );
  return { ...query, ...catalog, registeredEntries: catalog.entries, entries };
}
