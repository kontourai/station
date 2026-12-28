import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import {
  type EngineConnectionId,
  type EngineId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  curatedModelIdentityFor,
  modelRouteFamilyFor,
} from '@kontourai/station-contracts/model-inventory';
import type {
  AgentConnectionView,
  ModelOption,
  Prerequisite,
  RuntimeCatalogStatus,
} from '@kontourai/station-contracts/tool';
import {
  acpConnectionRuntimeAdapter,
  engineIdForAdapter,
  isAcpConnectionBacked,
} from '../../providers/adapter-identity.js';
import type {
  ProviderAdapterModelCatalog,
  ProviderAdapterShape,
} from '../../providers/adapter-shape.js';
import { getProviderAdapterRegistrationProvenance } from '../../providers/adapter-shape.js';
import { ACP_ADAPTER_CAPABILITIES } from '../../providers/adapters/acp-adapter.js';
import {
  connectionStatusFromRuntimeReadiness,
  resolveRuntimeAdapterReadiness,
} from '../../runtime/frameworks/runtime-adapter-readiness.js';
import { engineAllowedByManagedPolicy } from '../../security/managed-engine-limits.js';
import {
  awaitSettlementWithin,
  mapWithConcurrency,
  raceWithSignal,
  throwIfAborted,
} from '../../utils/bounded-async.js';
import { stationOwnsEngineSignIn } from '../acp/acp-engine-descriptors.js';
import {
  acpConnectionIcon,
  builtInAcpEntries,
  builtInAcpEntryFor,
} from '../acp/engine-setup.js';
import {
  type ACPConnectionStatus,
  acpConnectionSettingsId,
  acpProviderRoutingStatus,
  acpRuntimeCatalogStatus,
  buildACPCapabilityInventory,
  buildRuntimeCapabilityInventory,
  buildRuntimeCatalogStatus,
  credentialRecoveryProjectionForAdapter,
  legacyAcpConnectionDefaultModel,
  mergeRuntimeConfig,
  projectControlPlaneObservation,
  providerLabelForAdapter,
  recordRuntimeCatalogStatus,
  runtimeSettingsFor,
  runtimeSetupState,
} from './connection-service-helpers.js';

const MODEL_OPTION_MAX_ENTRIES = 1000;
const ADAPTER_ABORT_SETTLEMENT_MS = 650;
/**
 * How long an engine may take to list its models, and again its commands.
 * Longer than the 15 seconds Claude Code and Codex give themselves; without it
 * any other engine that hung there held up whoever asked for good.
 */
export const ENGINE_DISCOVERY_LIMIT_MS = 20_000;

/** A public connection identity paired with its canonical engine identity. */
type InspectedPublicConnection = {
  id: EngineConnectionId;
  engineId: EngineId;
};

type ConnectionInspectionRequest = {
  kind: 'runtime-capability-inventory';
  signal?: AbortSignal;
  /**
   * One limit for every engine's readiness check in this read. When it ends,
   * an engine that has not answered reads as "could not verify" and the
   * engines that did keep their result. `signal` ends the whole read instead.
   */
  checkSignal?: AbortSignal;
  /** Models and commands end with `checkSignal` too, not at their own limit. */
  discoveryEndsWithChecks?: boolean;
  concurrency?: number;
  /** Only this connection, so that it waits for no other one. */
  only?: string;
  includeCommands?: boolean;
  /**
   * `false` skips each Adapter's live model discovery, which can start the
   * engine's program (Claude's probe spawns Claude Code). The connection's
   * `runtimeCatalog` is then its built-in fallback, unrecorded, and its
   * status still comes from prerequisites alone.
   */
  includeModelCatalog?: boolean;
  includePrerequisites?: boolean;
  disableHostDiscovery?: boolean;
  allowBuiltInOnDiscoveryFailure?: boolean;
};

type ConnectionInspectionOutcome =
  | {
      kind: 'inspected';
      connections: AgentConnectionView[];
      freshness: 'live' | 'partial' | 'stale' | 'unknown';
      provenance: 'adapter-observation' | 'adapter-and-built-in';
      partial: boolean;
      retry: 'on-next-inspection';
    }
  | {
      kind: 'timed-out' | 'aborted' | 'unavailable';
      connections: AgentConnectionView[];
      freshness: 'unknown';
      provenance: 'none';
      partial: true;
      retry: 'on-next-inspection';
    };

/**
 * The ConnectionInspector Interface owns inspection freshness, provenance,
 * partial availability, timeout and retry semantics. This first vertical is
 * intentionally uncached: each inspection is a fresh Adapter observation;
 * inventory/quota cache ownership is a later ConnectionInspector vertical.
 * Callers receive public connection identities and never branch on Adapter
 * discovery contributions. Remaining Adapter optional methods (quota and
 * command/model-picker execution validation) are later verticals.
 */
export interface ConnectionInspector {
  inspect(
    request: ConnectionInspectionRequest,
  ): Promise<ConnectionInspectionOutcome>;
}

interface ConnectionInspectorDependencies {
  adapters(): ProviderAdapterShape[];
  appConfig(): AppConfig;
  acpConnections(): ACPConnectionConfig[];
  acpStatus(): { connections?: ACPConnectionStatus[] };
  /** Composition seam mapping a canonical engine to its public connection. */
  publicConnection(
    engineIdValue: EngineId,
  ): InspectedPublicConnection | undefined;
  now(): number;
  /**
   * Whether the person has added this engine. Absent, every engine counts as
   * added. An engine that is not added, or is turned off, is detected from
   * files and paths only and its program is never started.
   */
  engineAdded?(engineIdValue: EngineId): boolean;
  onInspectionFailure?(error: unknown): void;
  observeAdapter?<T>(
    adapter: ProviderAdapterShape,
    key: string,
    signal: AbortSignal,
    observe: () => Promise<T>,
  ): Promise<T>;
}

type AdapterCommands = Array<{
  name: string;
  description: string;
  argumentHint?: string;
  passthrough: boolean;
}>;

class ConnectionInspectorImplementation implements ConnectionInspector {
  constructor(private readonly dependencies: ConnectionInspectorDependencies) {}

  async inspect(
    request: ConnectionInspectionRequest,
  ): Promise<ConnectionInspectionOutcome> {
    const controller = new AbortController();
    const mirrorAbort = () => controller.abort(request.signal?.reason);
    if (request.signal?.aborted) mirrorAbort();
    else request.signal?.addEventListener('abort', mirrorAbort, { once: true });
    const scopedRequest = { ...request, signal: controller.signal };
    try {
      const connections = await this.inspectInventory(
        scopedRequest,
        (error) => {
          controller.abort(error);
          try {
            this.dependencies.onInspectionFailure?.(error);
          } catch {
            // Observation cannot break the total inspection Interface.
          }
        },
      );
      const catalogs = connections.map(
        (connection) => connection.runtimeCatalog,
      );
      const live = catalogs.filter(
        (catalog) => catalog?.source === 'live',
      ).length;
      const stale = catalogs.filter(
        (catalog) => catalog?.source === 'built-in',
      ).length;
      return {
        kind: 'inspected',
        connections,
        freshness:
          live === connections.length && connections.length > 0
            ? 'live'
            : live > 0
              ? 'partial'
              : stale > 0
                ? 'stale'
                : 'unknown',
        provenance: stale > 0 ? 'adapter-and-built-in' : 'adapter-observation',
        partial: connections.some(
          (connection) =>
            connection.runtimeCatalog?.source === 'none' ||
            connection.runtimeCatalog?.source === 'built-in' ||
            connection.runtimeCatalog?.truncated === true ||
            connection.config.inspectionPartial === true,
        ),
        retry: 'on-next-inspection',
      };
    } catch {
      return {
        kind: isTimeoutAbort(request.signal)
          ? 'timed-out'
          : request.signal?.aborted
            ? 'aborted'
            : 'unavailable',
        connections: [],
        freshness: 'unknown',
        provenance: 'none',
        partial: true,
        retry: 'on-next-inspection',
      };
    } finally {
      request.signal?.removeEventListener('abort', mirrorAbort);
    }
  }

  private async inspectInventory(
    request: ConnectionInspectionRequest,
    onFirstFailure: (error: unknown) => void,
  ): Promise<AgentConnectionView[]> {
    throwIfAborted(request.signal);
    const appConfig = this.dependencies.appConfig();
    const adapters = this.dependencies.adapters();
    const inspected = await mapWithConcurrency(
      // An ACP-backed adapter (OpenCode) has no connection of its own: its
      // connections are the ACP records projected below.
      adapters.filter(
        (adapter) =>
          adapter.provider !== 'acp' &&
          !isAcpConnectionBacked(adapter) &&
          this.isAskedFor(engineIdForAdapter(adapter), request),
      ),
      request.concurrency ?? 4,
      async (adapter) => this.inspectAdapter(adapter, appConfig, request),
      request.signal,
      {
        settleInFlightOnAbort: true,
        onFirstFailure,
      },
    );
    throwIfAborted(request.signal);
    const connections = inspected.flatMap((connection) =>
      connection ? [connection] : [],
    );
    const acpSettings = runtimeSettingsFor(appConfig, 'acp');
    const acpAdapter = adapters.find((adapter) => adapter.provider === 'acp');
    const acpConnections = this.dependencies
      .acpConnections()
      .filter(({ id }) => this.isAskedFor(engineId(id), request));
    // An engine Station signs in answers its handshake signed out, so the
    // handshake cannot say it is ready: its required rows (installed
    // runtime, Station's sign-in) come from the same readiness a chat is
    // gated on. Each read runs the installed runtime's `--version`, so the
    // reads share the inventory's concurrency bound; there are as many as
    // such engines (one today), and nothing is cached across inventories.
    const gated =
      acpAdapter && request.includePrerequisites !== false
        ? acpConnections.filter(
            (config) =>
              (acpSettings.enabled ?? true) &&
              config.enabled !== false &&
              stationOwnsEngineSignIn(config) &&
              // Only a connection the person added is run for its sign-in
              // rows: a config saved after a failed first add, or listed by
              // the catalogue alone, is detected, not started.
              this.dependencies.publicConnection(engineId(config.id)) !==
                undefined &&
              this.dependencies.engineAdded?.(engineId(config.id)) !== false,
          )
        : [];
    const gatePartial = new Set<string>();
    const gateRows = new Map<string, Prerequisite[]>(
      await mapWithConcurrency(
        gated,
        request.concurrency ?? 4,
        async (config) =>
          [
            config.id,
            await this.signInGateRows(
              acpAdapter!,
              config,
              request.signal,
              request.checkSignal,
              () => gatePartial.add(config.id),
            ),
          ] as const,
        request.signal,
      ),
    );
    throwIfAborted(request.signal);
    const builtIns = builtInAcpEntries();
    for (const config of acpConnections) {
      const engineIdValue = engineId(config.id);
      const identity = this.dependencies.publicConnection(engineIdValue);
      if (!identity) continue;
      const liveStatus = this.dependencies
        .acpStatus()
        .connections?.find((connection) => connection.id === config.id);
      const enabled = (acpSettings.enabled ?? true) && config.enabled !== false;
      const defaultModel = savedDefaultModel(appConfig, config.id);
      // One missing required row reads as setup required (see `gated`).
      const requiredMissing = enabled ? (gateRows.get(config.id) ?? []) : [];
      const status = !enabled
        ? 'disabled'
        : requiredMissing.length > 0 && !gatePartial.has(config.id)
          ? 'missing_prerequisites'
          : liveStatus?.status === 'available' && !gatePartial.has(config.id)
            ? 'ready'
            : 'degraded';
      const prerequisites: Prerequisite[] = [
        {
          id: 'acp-connection',
          name: config.name || config.id,
          description: `Configure the "${config.name || config.id}" custom engine to use its agents.`,
          status: liveStatus?.status === 'available' ? 'installed' : 'missing',
          category: 'optional',
        },
        ...requiredMissing,
      ];
      // archive#3054: the handshake's model config option IS this engine's
      // catalog — project it so the composer's wire-channel gate sees the
      // observed evidence it requires instead of an absent field. Hoisted so
      // the not-ready state reason below can quote the same observation.
      const runtimeCatalog = acpRuntimeCatalogStatus(liveStatus, config);
      // The engine a new chat on this connection starts with: an ACP-backed
      // adapter that claims it now (OpenCode, behind its Feature Preview),
      // otherwise ACP. A chat keeps the provider it started with.
      const runtimeAdapter = acpConnectionRuntimeAdapter(adapters, config);
      const icon = acpConnectionIcon(
        config.icon,
        builtInAcpEntryFor(config, builtIns),
      );
      connections.push({
        id: identity.id,
        kind: 'agent',
        type: 'acp',
        name: config.name || config.id,
        enabled,
        description:
          'External engine connection, driven as a command-backed CLI.',
        // archive#3344: the adapter's own declaration, never a second literal
        // — this view is the only capability source the composer sees for an
        // ACP session, and the copy that used to live here had lost
        // `image-input`.
        capabilities: [...ACP_ADAPTER_CAPABILITIES],
        // `loadSession` is a live initialize observation for THIS configured
        // CLI. Never reuse a former handshake after reconnect/offline: absent
        // or false is honestly no native resume.
        continuity: {
          resume:
            liveStatus?.status === 'available' &&
            liveStatus.capabilities?.loadSession === true
              ? 'same-session'
              : 'none',
          fork: 'none',
          rewind: 'none',
        },
        config: {
          engineId: runtimeAdapter ? engineIdForAdapter(runtimeAdapter) : 'acp',
          ...(runtimeAdapter ? { provider: runtimeAdapter.provider } : {}),
          // The default model the person chose for this connection, saved
          // with its settings. Absent until one is chosen: the engine then
          // picks its own.
          ...(defaultModel ? { defaultModel } : {}),
          // The connection's saved icon (a built-in's `brand:kiro`), so the
          // engines list draws the same mark for it connected as it does
          // while it is not connected yet.
          ...(icon ? { icon } : {}),
          ...(gatePartial.has(config.id) ? { inspectionPartial: true } : {}),
          ...(liveStatus ? { acpProbeStatus: liveStatus.status } : {}),
          // `readinessReason` mirrors what `inspectAdapter` projects for
          // runtime adapters: WHY this connection is not ready, from the
          // engine's own observation. For ACP that is the probe's actual
          // failure (e.g. the initialize handshake that did not settle), not
          // the readiness evidence's summary of what HAS been proven —
          // consumers quote this as an unavailability reason, where a
          // proven-nothing evidence summary ("a live model catalog is
          // available") reads as a contradiction.
          ...(status === 'ready'
            ? {}
            : {
                readinessReason:
                  requiredMissing[0]?.installGuide?.steps.at(-1) ??
                  liveStatus?.lastError?.message ??
                  runtimeCatalog.reason ??
                  undefined,
              }),
        },
        setup: {
          state: status === 'ready' ? 'ready' : 'configured',
          detected: liveStatus?.status === 'available',
          configured: true,
        },
        capabilityInventory: buildACPCapabilityInventory({
          connection: liveStatus,
          displayName: config.name || config.id,
          configuredCount: 1,
          connectedCount: liveStatus ? 1 : 0,
          enabled,
        }),
        controlPlaneObservation: projectControlPlaneObservation(liveStatus),
        runtimeCatalog,
        providerRouting: acpProviderRoutingStatus(liveStatus),
        prerequisites,
        status,
        lastCheckedAt: liveStatus?.handshakeObservedAt ?? null,
      });
    }
    return connections;
  }

  private isAskedFor(
    engineIdentity: EngineId,
    { only }: ConnectionInspectionRequest,
  ): boolean {
    return (
      only === undefined ||
      this.dependencies.publicConnection(engineIdentity)?.id === only
    );
  }

  private async inspectAdapter(
    adapter: ProviderAdapterShape,
    appConfig: AppConfig,
    request: ConnectionInspectionRequest,
  ): Promise<AgentConnectionView | undefined> {
    const engineIdValue = engineIdForAdapter(adapter);
    const identity = this.dependencies.publicConnection(engineIdValue);
    if (!identity) return undefined;
    const hostDiscoveryDisabled =
      request.disableHostDiscovery === true &&
      engineIdForAdapter(adapter) !== 'station';
    let probePartial = false;
    let unverified = false;
    // #4520: an engine the managed policy does not allow is never probed or
    // asked for its models: both can start the engine's program.
    const managedAllowed = engineAllowedByManagedPolicy(adapter.provider);
    const settings = runtimeSettingsFor(appConfig, engineIdValue);
    // #4520: an engine the managed policy does not allow reads as disabled
    // to every client; its threads are kept and run nothing.
    const enabled = (settings.enabled ?? true) && managedAllowed;
    // Only an engine that is added and turned on may have its program started
    // to be inspected. Any other is detected from files and paths alone, so
    // listing engines never runs one the person has not asked Station to use.
    const added = this.dependencies.engineAdded?.(engineIdValue);
    const mayStart = enabled && added !== false;
    const prerequisites = hostDiscoveryDisabled
      ? [
          {
            id: `${engineIdValue}-host-discovery`,
            name: `${adapter.metadata.displayName} host discovery`,
            description: 'Host discovery is disabled for this run.',
            status: 'missing' as const,
            category: 'required' as const,
          },
        ]
      : request.includePrerequisites === false || !managedAllowed
        ? []
        : await this.prerequisites(
            adapter,
            engineIdValue,
            request.signal,
            request.checkSignal,
            () => {
              probePartial = true;
              unverified = true;
            },
            !mayStart,
          );
    const readiness = resolveRuntimeAdapterReadiness({
      adapter,
      engineId: engineIdValue,
      enabled,
      prerequisites,
    });
    let liveCatalog: ProviderAdapterModelCatalog | undefined;
    let liveDiscoveryFailed = false;
    // An engine that did not answer its check is not asked anything else.
    const discoverModels =
      !hostDiscoveryDisabled &&
      managedAllowed &&
      mayStart &&
      !unverified &&
      request.includeModelCatalog !== false;
    if (discoverModels) {
      try {
        const listCatalog = adapter.listModelCatalog?.bind(adapter);
        const listModels = adapter.listModels?.bind(adapter);
        const discoverySignal = discoveryLimit(request);
        const discoveryOptions = {
          signal: discoverySignal,
          maxEntries: MODEL_OPTION_MAX_ENTRIES,
        };
        const discovery = listCatalog
          ? this.observeAdapter(adapter, 'catalog', discoverySignal, () =>
              listCatalog(discoveryOptions),
            )
          : listModels
            ? this.observeAdapter(
                adapter,
                'catalog',
                discoverySignal,
                async () => ({ models: await listModels(discoveryOptions) }),
              )
            : undefined;
        if (discovery) {
          liveCatalog =
            getProviderAdapterRegistrationProvenance(adapter) === 'builtin' &&
            adapter.metadata.abortSettlement === 'await'
              ? await this.inspectWithSettlement(discovery, discoverySignal)
              : await raceWithSignal(discovery, discoverySignal);
        }
      } catch {
        throwIfAborted(request.signal);
        liveDiscoveryFailed = true;
        probePartial = true;
      }
    }
    const runtimeCatalog = withCanonicalModelIdentity(
      buildRuntimeCatalogStatus({
        adapter,
        liveCatalog,
        liveDiscoveryFailed,
        allowBuiltInOnDiscoveryFailure:
          request.allowBuiltInOnDiscoveryFailure !== false,
        now: this.dependencies.now(),
        // Added and turned off reads differently from not added at all.
        ...(!mayStart &&
        managedAllowed &&
        !hostDiscoveryDisabled &&
        request.includeModelCatalog !== false
          ? {
              notRead:
                this.dependencies.engineAdded?.(engineIdValue) === false
                  ? ('not-added' as const)
                  : ('turned-off' as const),
            }
          : {}),
      }),
      // A plugin may register any clean engineId, including a built-in's, and
      // wins over the built-in with the same provider. Only a built-in
      // adapter's engine id names a reviewed route family (#1208 delta).
      getProviderAdapterRegistrationProvenance(adapter) === 'builtin'
        ? engineIdValue
        : undefined,
    );
    // A skipped discovery is not a catalog resolution to count.
    if (request.includeModelCatalog !== false && mayStart)
      recordRuntimeCatalogStatus({ adapter, catalog: runtimeCatalog });
    let commands: AdapterCommands = [];
    if (
      !hostDiscoveryDisabled &&
      mayStart &&
      !unverified &&
      request.includeCommands !== false
    ) {
      try {
        const commandsSignal = discoveryLimit(request);
        commands = await raceWithSignal(
          this.observeAdapter(
            adapter,
            'commands',
            commandsSignal,
            () =>
              adapter.getCommands?.({ signal: commandsSignal }) ??
              Promise.resolve([]),
          ),
          commandsSignal,
        );
      } catch {
        throwIfAborted(request.signal);
        probePartial = true;
      }
    }
    const name = settings.name?.trim() || adapter.metadata.displayName;
    return {
      id: identity.id,
      kind: 'agent',
      type: engineIdValue,
      name,
      enabled,
      description: adapter.metadata.description,
      capabilities: [...adapter.metadata.capabilities],
      continuity: adapter.metadata.continuity,
      ...(adapter.metadata.modelLaunch
        ? { modelLaunch: adapter.metadata.modelLaunch }
        : {}),
      config: {
        ...mergeRuntimeConfig(engineIdValue, appConfig, settings),
        provider: adapter.provider,
        providerLabel: providerLabelForAdapter(adapter),
        engineId: engineIdForAdapter(adapter),
        inspectionPartial: probePartial,
        readinessState: readiness.state,
        readinessReason: unverified
          ? `Station could not verify ${adapter.metadata.displayName}.`
          : readiness.reason,
      },
      setup: runtimeSetupState(
        appConfig,
        engineIdValue,
        prerequisites,
        readiness.ready,
        added,
      ),
      modelExecution: adapter.metadata.modelExecution,
      runtimeCatalog,
      capabilityInventory: buildRuntimeCapabilityInventory({
        adapter,
        id: engineIdValue,
        displayName: name,
        enabled,
        prerequisites,
        catalog: runtimeCatalog,
        commands,
      }),
      credentialRecovery: credentialRecoveryProjectionForAdapter(
        adapter,
        settings.credentialRecovery,
      ),
      prerequisites,
      // Not checked is neither ready nor missing something.
      status:
        unverified && enabled
          ? 'degraded'
          : connectionStatusFromRuntimeReadiness(readiness),
      lastCheckedAt: null,
    };
  }

  private async prerequisites(
    adapter: ProviderAdapterShape,
    engineIdValue: EngineId,
    signal: AbortSignal | undefined,
    checkSignal: AbortSignal | undefined,
    partial: () => void,
    detectOnly: boolean,
  ): Promise<Prerequisite[]> {
    const limit = eitherSignal(signal, checkSignal);
    try {
      throwIfAborted(limit);
      const probe = this.observeAdapter(
        adapter,
        'prerequisites',
        limit,
        () =>
          adapter.getPrerequisites?.({
            signal: limit,
            ...(detectOnly ? { detectOnly } : {}),
          }) ?? Promise.resolve([]),
      );
      const rows =
        getProviderAdapterRegistrationProvenance(adapter) === 'builtin' &&
        adapter.metadata.abortSettlement === 'await'
          ? await this.inspectWithSettlement(probe, limit)
          : await raceWithSignal(probe, limit);
      if (rows.some(({ reason }) => reason === 'timed_out')) partial();
      return rows;
    } catch {
      throwIfAborted(signal);
      partial();
      return [
        {
          id: `${engineIdValue}-inspection`,
          name: `${adapter.metadata.displayName} inspection`,
          description:
            'Station could not verify this connection’s prerequisites. Retry inspection before using it.',
          status: 'error',
          category: 'required',
        },
      ];
    }
  }

  /**
   * The required rows still missing for an engine Station signs in, read from
   * the ACP adapter's readiness for that one connection. A read that fails
   * or never settles costs only this row: it reads "could not verify", and
   * an abort still ends the inventory.
   */
  private async signInGateRows(
    acpAdapter: ProviderAdapterShape,
    config: ACPConnectionConfig,
    signal: AbortSignal | undefined,
    checkSignal: AbortSignal | undefined,
    partial: () => void,
  ): Promise<Prerequisite[]> {
    const limit = eitherSignal(signal, checkSignal);
    try {
      throwIfAborted(limit);
      const rows = await raceWithSignal(
        this.observeAdapter(
          acpAdapter,
          `prerequisites:${config.id}`,
          limit,
          () =>
            acpAdapter.getPrerequisites?.({
              ...(limit ? { signal: limit } : {}),
              connectionId: config.id,
            }) ?? Promise.resolve([]),
        ),
        limit,
      );
      const missing = rows.filter(
        (row) => row.category === 'required' && row.status !== 'installed',
      );
      if (missing.some(({ reason }) => reason === 'timed_out')) partial();
      return missing;
    } catch {
      throwIfAborted(signal);
      partial();
      return [
        {
          id: `${config.id}-inspection`,
          name: `${config.name || config.id} inspection`,
          description:
            'Station could not verify this engine’s prerequisites. Retry inspection before using it.',
          status: 'error',
          category: 'required',
        },
      ];
    }
  }

  private observeAdapter<T>(
    adapter: ProviderAdapterShape,
    key: string,
    signal: AbortSignal | undefined,
    observe: () => Promise<T>,
  ): Promise<T> {
    return signal && this.dependencies.observeAdapter
      ? this.dependencies.observeAdapter(adapter, key, signal, observe)
      : observe();
  }

  private async inspectWithSettlement<T>(
    discovery: Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    try {
      return await raceWithSignal(discovery, signal);
    } catch (error) {
      if (signal?.aborted)
        await awaitSettlementWithin(discovery, ADAPTER_ABORT_SETTLEMENT_MS);
      throw error;
    }
  }
}

function discoveryLimit({
  signal,
  checkSignal,
  discoveryEndsWithChecks,
}: ConnectionInspectionRequest): AbortSignal {
  const limit =
    (discoveryEndsWithChecks ? checkSignal : undefined) ??
    AbortSignal.timeout(ENGINE_DISCOVERY_LIMIT_MS);
  return signal ? AbortSignal.any([signal, limit]) : limit;
}

/** A signal that ends with whichever of the two ends first. */
function eitherSignal(
  signal: AbortSignal | undefined,
  other: AbortSignal | undefined,
): AbortSignal | undefined {
  return signal && other ? AbortSignal.any([signal, other]) : (signal ?? other);
}

function isTimeoutAbort(signal: AbortSignal | undefined): boolean {
  const reason = signal?.reason;
  return reason instanceof DOMException && reason.name === 'TimeoutError';
}

/** The default model saved with a connection's settings, when one is set. */
function savedDefaultModel(
  appConfig: AppConfig,
  connectionId: string,
): string | undefined {
  const value = runtimeSettingsFor(
    appConfig,
    acpConnectionSettingsId(connectionId),
  ).config?.defaultModel;
  return typeof value === 'string' && value.trim()
    ? value.trim()
    : legacyAcpConnectionDefaultModel(appConfig.agentConnections, connectionId);
}

/** Creates the deep inspection Module at the connection composition Seam. */
export function createConnectionInspector(
  dependencies: ConnectionInspectorDependencies,
): ConnectionInspector {
  return new ConnectionInspectorImplementation(dependencies);
}

/**
 * Decorate an engine's catalog with the reviewed identity for its route family.
 * This is THE decision point for engine routes; the launchable inventory reads
 * these decorations rather than deriving its own, so the two projections
 * cannot disagree (#1208 delta review).
 *
 * Keyed on the NATIVE id the engine issued, which is what the reviewed table
 * names -- for the Claude Code engine that is the alias `sonnet`, not whatever
 * it resolved to at discovery. Preferring `resolvedModel` here was an
 * inference on top of reviewed data, and it left the same row decorated on one
 * projection and bare on the other.
 */
function withCanonicalModelIdentity(
  catalog: RuntimeCatalogStatus | undefined,
  engine: string | undefined,
): RuntimeCatalogStatus | undefined {
  if (!catalog || !engine) return catalog;
  const family = modelRouteFamilyFor({ type: engine });
  if (!family) return catalog;
  const decorate = (models: ModelOption[]): ModelOption[] =>
    models.map((model) => {
      const canonicalModelIdentity = curatedModelIdentityFor({
        family,
        providerModel: model.originalId,
      });
      return canonicalModelIdentity
        ? { ...model, canonicalModelIdentity }
        : model;
    });
  return {
    ...catalog,
    models: decorate(catalog.models),
    builtInModels: decorate(catalog.builtInModels),
  };
}
