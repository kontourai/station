import { isDeepStrictEqual } from 'node:util';
import {
  type ACPConnectionConfig,
  type ACPConnectionRegistryEntry,
  type ACPEngineInstallRecipe,
  type ACPPublicRegistrySourceStatus,
  ACPStatus,
  engineSupportsPlatform,
  installRecipeForPlatform,
  normalizeACPArgs,
} from '@kontourai/station-contracts/acp';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { acpApprovalControl } from '@kontourai/station-contracts/engine-capability-matrix';
import { sanitizeFreeText } from '@kontourai/station-shared/redaction';
import { Hono } from 'hono';
import {
  loadOrCreateAgentRegistry,
  materializeEngineAgent,
  registerEngineConnection,
  unregisterEngineConnection,
} from '../../domain/agent-registry.js';
import type { ConfigLoader } from '../../domain/config-loader.js';
import { nativeRuntimeConnectionIds } from '../../providers/adapter-identity.js';
import type { ProviderAdapterShape } from '../../providers/adapter-shape.js';
import {
  recaptureLoginShellPath,
  resolveAugmentedPath,
} from '../../providers/auth/cli-auth.js';
import { forgetCliProbes } from '../../providers/auth/shared-cli-probe.js';
import { listProviders } from '../../providers/registries/registry.js';
import type { RuntimeContext } from '../../runtime/types.js';
import {
  managedCapabilityRefusalBody,
  managedRegistryLimits,
} from '../../security/managed-capability-limits.js';
import {
  assertEngineAllowedByManagedPolicy,
  managedEngineRefusalBody,
} from '../../security/managed-engine-limits.js';
import { isOperatorActingInPerson } from '../../security/narrowed-operator-device.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import { listValidatedACPRegistryEntries } from '../../services/acp/acp-engine-descriptors.js';
import { ACPProviderRouteValidationError } from '../../services/acp/acp-process.js';
import { forgetEngineAuthStatus } from '../../services/acp/engine-auth-status.js';
import { engineCredentials } from '../../services/acp/engine-credentials.js';
import {
  acpConnectionIcon,
  builtInAcpEntries,
  builtInAcpEntryFor,
  engineInstallerFor,
  engineSetupEntries,
} from '../../services/acp/engine-setup.js';
import { engineSignIn } from '../../services/acp/engine-sign-in.js';
import type { PublicAgentRegistrySource } from '../../services/acp/public-agent-registry.js';
import {
  mapPublicRegistryListings,
  type PublicRegistryCatalog,
} from '../../services/acp/public-agent-registry-catalog.js';
import {
  acpConnectionSettingsId,
  legacyAcpConnectionDefaultModel,
  sanitizeRuntimeConfig,
} from '../../services/connections/connection-service-helpers.js';
import { engineHostAuth } from '../../services/engine-host-auth/service.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import {
  type IntegrationSecretResolution,
  SecretBindingResolutionError,
} from '../../services/secrets/secret-binding-administration.js';
import { acpOps } from '../../telemetry/metrics.js';
import { raceWithSignal, throwIfAborted } from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import { sanitizedTransportError } from '../../utils/outward-error.js';
import {
  createExpiringSharedRead,
  SharedReadBackedUpError,
} from '../../utils/shared-read.js';
import {
  acpConnectionSchema,
  acpConnectionUpdateSchema,
  acpDisableProviderSchema,
  acpSetProviderSchema,
  getBody,
  param,
  validate,
} from '../schemas/schemas.js';
import {
  captureConfigurationMutation,
  configurationMutationResponse,
} from '../system/configuration-activation.js';
import {
  type EngineObservation,
  STATUS_PREREQUISITES_REFRESH_BUDGET_MS,
  type StatusDiscovery,
} from '../system/system-status-routes.js';
import {
  changesAny,
  refuseUngrantedCommandChoice,
} from '../working-directory-authority.js';

/**
 * How long the re-check's shared configuration read may stay pending, in
 * multiples of the request deadline, before the next check retires it and reads
 * afresh. Well past one deadline, so ordinary slow reads are joined, not
 * replaced.
 */
const RECHECK_READ_CEILING_FACTOR = 4;
/** Retired reads allowed to stay unsettled before no new read begins. */
const RECHECK_MAX_RETIRED_READS = 2;

function getProviderConnections(): ACPConnectionConfig[] {
  return listProviders('acpConnections').flatMap((entry: any) =>
    (entry.provider.getConnections?.() || []).map((conn: any) => ({
      ...conn,
      source: 'plugin' as const,
    })),
  );
}

/**
 * #3355: an ACP connection may not take an id a native runtime Adapter
 * answers to (its engine id or public connection id). Both would resolve to
 * one public engine connection, and engine attribution — keyed by that id —
 * would then label the native engine's Agents `acp`. Every registered
 * `providerAdapter` entry counts, builtin or plugin, so an override cannot
 * reopen the id. Returns the refusal message, or `null` when the id is free.
 */
function nativeEngineIdCollision(id: string): string | null {
  const adapters = listProviders('providerAdapter').map(
    (entry) => entry.provider as ProviderAdapterShape,
  );
  const owner = nativeRuntimeConnectionIds(adapters).get(id);
  if (owner === undefined) return null;
  return `Connection id '${id}' is already used by the '${owner}' engine. Choose a different id for the ACP connection.`;
}

function mergeACPConnections(
  configConnections: ACPConnectionConfig[],
  providerConnections: ACPConnectionConfig[],
): ACPConnectionConfig[] {
  const configIds = new Set(
    configConnections.map((connection) => connection.id),
  );
  return [
    ...configConnections,
    ...providerConnections.filter(
      (connection) => !configIds.has(connection.id),
    ),
  ];
}

export interface UnconnectedACPRegistryEntry {
  id: string;
  name: string;
  /** The entry's command was found on the host. */
  detected: boolean;
  /** The install recipe for the host's platform, when the descriptor has one. */
  install?: ACPEngineInstallRecipe;
}

/**
 * Registry entries with no ACP connection yet (neither user-authored nor
 * plugin-provided), whether or not their command was found on the host. Keyed on
 * the ACP connection id, because a connected ACP Engine reports the generic
 * `engineId: 'acp'` in `listEngineConnectionStates` and can never be matched
 * against a registry id that way (station#1548). Read-only: nothing here
 * launches the command.
 */
export async function listUnconnectedACPRegistryEntries(configLoader: {
  loadACPConfig: () => Promise<{ connections: ACPConnectionConfig[] }>;
}): Promise<UnconnectedACPRegistryEntry[]> {
  return (await detectedRegistryEntries(configLoader))
    .filter((entry) => !entry.installed)
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      detected: entry.detected === true,
      ...(entry.hostInstall ? { install: entry.hostInstall } : {}),
    }));
}

/**
 * The connections that count as installed for every registry projection
 * (onboarding, Add engine, GET /connections): user config plus plugin-provided
 * connections, minus any whose engine identity is not registered. The install
 * route saves config BEFORE the identity CAS, so a failed commit leaves a
 * config entry that is retryable but not an installed Engine; counting it as
 * installed hid it from every repair surface at once (station#1548 review).
 * Transport-only contexts (no filesystem loader, test fixtures) carry no
 * identity evidence and keep the legacy reading: every config entry counts.
 */
/** A saved or plugin-provided connection by id, registered or not. */
export async function findACPConnection(
  configLoader: {
    loadACPConfig: () => Promise<{ connections: ACPConnectionConfig[] }>;
  },
  id: string,
): Promise<ACPConnectionConfig | undefined> {
  const config = await configLoader.loadACPConfig();
  return mergeACPConnections(config.connections, getProviderConnections()).find(
    (connection) => connection.id === id,
  );
}

/**
 * Whether an engine command's program may be started to read its state: the
 * connection is registered (a config saved after a failed first add is
 * retryable but not an added engine), its own switch is on, and so is the ACP
 * switch. A loader with no registry or app config carries no evidence and
 * keeps the legacy reading, as {@link installedACPConnections} does.
 */
export async function acpConnectionMayStart(
  configLoader: {
    getProjectHomeDir?: unknown;
    loadAppConfig?: unknown;
  },
  config: ACPConnectionConfig,
): Promise<boolean> {
  if (config.enabled === false) return false;
  const registeredIds = await registeredRuntimeConnectionIds(configLoader);
  if (!isRegisteredRuntimeConnection(config.id, registeredIds)) return false;
  if (typeof configLoader.loadAppConfig !== 'function') return true;
  const appConfig = (await configLoader.loadAppConfig()) as {
    agentConnections?: Record<string, { enabled?: boolean } | undefined>;
  };
  return appConfig.agentConnections?.acp?.enabled !== false;
}

async function installedACPConnections(
  configLoader: {
    loadACPConfig: (
      signal?: AbortSignal,
    ) => Promise<{ connections: ACPConnectionConfig[] }>;
  },
  signal?: AbortSignal,
): Promise<ACPConnectionConfig[]> {
  const config = await configLoader.loadACPConfig(signal);
  throwIfAborted(signal);
  const registeredIds = await registeredRuntimeConnectionIds(
    configLoader,
    signal,
  );
  return mergeACPConnections(
    config.connections,
    getProviderConnections(),
  ).filter((connection) =>
    isRegisteredRuntimeConnection(connection.id, registeredIds),
  );
}

/**
 * Registry entries with `detected` read after the login-shell PATH capture
 * has landed. Built-in entries detect with the synchronous `findCliBinary`,
 * which on the first call after start sees only the process PATH and
 * well-known dirs, so an engine reachable only through the user's shell PATH
 * read as not found. The capture is resolved once per process.
 */
async function detectedRegistryEntries(configLoader: {
  loadACPConfig: () => Promise<{ connections: ACPConnectionConfig[] }>;
}): Promise<ACPConnectionRegistryEntry[]> {
  await resolveAugmentedPath();
  return getRegistryEntries(await installedACPConnections(configLoader));
}

function getRegistryEntries(
  installedConnections: ACPConnectionConfig[],
  publicRegistry?: PublicAgentRegistrySource,
): ACPConnectionRegistryEntry[] {
  return getRegistryCatalog(installedConnections, publicRegistry).entries;
}

/**
 * The Add engine catalogue: built-in and plugin entries, then the public
 * agent registry's listings when this Station reads it. Built-ins win every
 * id; a listing only adds display facts to a built-in card.
 */
function getRegistryCatalog(
  installedConnections: ACPConnectionConfig[],
  publicRegistry?: PublicAgentRegistrySource,
): {
  entries: ACPConnectionRegistryEntry[];
  publicRefused: PublicRegistryCatalog['refused'];
} {
  const installedSources = new Map<string, 'user' | 'plugin'>();
  for (const connection of installedConnections) {
    if (!installedSources.has(connection.id)) {
      installedSources.set(
        connection.id,
        connection.source === 'plugin' ? 'plugin' : 'user',
      );
    }
  }

  const listings = listValidatedACPRegistryEntries();
  const builtIns = listings
    .filter(({ builtin }) => builtin)
    .map(({ entry }) => entry);
  for (const connection of installedConnections) {
    const variant = builtInAcpEntryFor(connection, builtIns);
    if (variant && !installedSources.has(variant.id)) {
      installedSources.set(
        variant.id,
        connection.source === 'plugin' ? 'plugin' : 'user',
      );
    }
  }
  const entriesById = new Map<string, ACPConnectionRegistryEntry>();
  for (const {
    entry: registryEntry,
    builtin,
    source: providerSource,
  } of listings) {
    const hostInstall = installRecipeForPlatform(
      registryEntry.install,
      process.platform,
    );
    entriesById.set(registryEntry.id, {
      ...registryEntry,
      // An entry that does not launch on this host is never connectable here.
      ...(engineSupportsPlatform(registryEntry, process.platform)
        ? {}
        : { detected: false }),
      source: builtin ? 'core' : 'plugin',
      // A plugin is named by the identity it registered under, never by a
      // label its own entries choose.
      sourceName: builtin
        ? (registryEntry.sourceName ?? providerSource)
        : providerSource,
      // Only the public registry projection below may set this.
      publicRegistry: undefined,
      installed: installedSources.has(registryEntry.id),
      installedSource: installedSources.get(registryEntry.id),
      // Always the server's own projection; a provider cannot supply it.
      hostInstall: hostInstall ? { ...hostInstall } : undefined,
    });
  }

  let publicRefused: PublicRegistryCatalog['refused'] = [];
  if (publicRegistry) {
    const present = Array.from(entriesById.values());
    const catalog = mapPublicRegistryListings({
      agents: publicRegistry.agents(),
      builtins: present.filter((entry) => entry.source === 'core'),
      takenIds: new Set(
        present
          .filter((entry) => entry.source !== 'core')
          .map((entry) => entry.id),
      ),
      platform: process.platform,
      arch: process.arch,
      commandExists: publicRegistry.commandExists,
    });
    publicRefused = catalog.refused;
    for (const [builtinId, listing] of catalog.enrichments) {
      const builtin = entriesById.get(builtinId);
      if (builtin) builtin.publicRegistry = listing;
    }
    const savedById = new Map(
      installedConnections.map((connection) => [connection.id, connection]),
    );
    for (const entry of catalog.entries) {
      const update = publicRegistryUpdate(savedById.get(entry.id), entry);
      entriesById.set(entry.id, {
        ...entry,
        ...(update && entry.publicRegistry
          ? { publicRegistry: { ...entry.publicRegistry, update } }
          : {}),
        installed: installedSources.has(entry.id),
        installedSource: installedSources.get(entry.id),
      });
    }
  }
  return {
    entries: Array.from(entriesById.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
    publicRefused,
  };
}

/**
 * What changed in the listing since a connection was added from it. Only a
 * connection that records its listing is compared; the saved connection is
 * reported on, never changed.
 */
function publicRegistryUpdate(
  saved: ACPConnectionConfig | undefined,
  entry: ACPConnectionRegistryEntry,
): { version: string; command?: string; args?: string[] } | undefined {
  const listing = entry.publicRegistry;
  if (!saved?.publicRegistry || !listing) return undefined;
  const launch = listing.hostLaunch;
  const commandChanged =
    launch !== undefined &&
    (saved.command !== launch.command ||
      !isDeepStrictEqual(saved.args ?? [], launch.args));
  if (!commandChanged && saved.publicRegistry.version === listing.version) {
    return undefined;
  }
  return {
    version: listing.version,
    ...(commandChanged && launch
      ? { command: launch.command, args: [...launch.args] }
      : {}),
  };
}

const DISABLED_PUBLIC_REGISTRY_STATUS: ACPPublicRegistrySourceStatus = {
  enabled: false,
  origin: 'none',
  fetchedAt: null,
  checkedAt: null,
  lastError: null,
  refreshing: false,
  refused: [],
};

/** The command the person confirmed, when the request carries one. */
async function confirmedCommand(
  request: Request,
): Promise<{ command: string; args: string[] } | undefined> {
  const body = (await request.json().catch(() => undefined)) as
    | { confirmCommand?: { command?: unknown; args?: unknown } }
    | undefined;
  const confirm = body?.confirmCommand;
  if (
    typeof confirm?.command !== 'string' ||
    !Array.isArray(confirm.args) ||
    !confirm.args.every((arg) => typeof arg === 'string')
  ) {
    return undefined;
  }
  return { command: confirm.command, args: confirm.args as string[] };
}

function findRegistryEntry(
  id: string,
  installedConnections: ACPConnectionConfig[],
  publicRegistry?: PublicAgentRegistrySource,
): ACPConnectionRegistryEntry | null {
  return (
    getRegistryEntries(installedConnections, publicRegistry).find(
      (entry) => entry.id === id,
    ) ?? null
  );
}

const ACP_PROVIDER_ROUTE_PUBLIC_ERRORS = Object.freeze({
  observation_required:
    'Provider routing must be observed before it can be changed.',
  provider_not_found:
    'The requested ACP provider was not advertised by this agent.',
  protocol_unsupported:
    'The requested protocol was not advertised for this ACP provider.',
});

function acpProviderRoutePublicError(
  error: ACPProviderRouteValidationError,
): string {
  return ACP_PROVIDER_ROUTE_PUBLIC_ERRORS[error.code];
}

function normalizeACPConnection(
  value: Record<string, any>,
): ACPConnectionConfig {
  return {
    id: value.id,
    name: value.name,
    command: value.command,
    args: normalizeACPArgs(value.args ?? []),
    icon: value.icon ?? '🔌',
    enabled: value.enabled !== false,
    ...(value.cwd ? { cwd: value.cwd } : {}),
    ...(value.interactive !== undefined
      ? { interactive: value.interactive }
      : {}),
    ...(value.provideToolServers
      ? { provideToolServers: value.provideToolServers }
      : {}),
    ...(value.publicRegistry ? { publicRegistry: value.publicRegistry } : {}),
  };
}

/**
 * Only after the connection's own probe succeeded. The probe (not this
 * function) is what decides whether a CLI ACP provider can be onboarded:
 * materializing the registry identity and the Agent file for a connection
 * that could not handshake is what put a permanently-broken engine's row in
 * the New Chat picker — an "Agent" for a provider that never worked, which
 * the built-in harnesses never produce (their defaults materialize from boot
 * adoption and Enable, both behind a ready engine). Callers gate on
 * `connectNewACPConnection`'s answer.
 */
async function registerPersistedACPConnection(
  ctx: RuntimeContext,
  id: string,
  name: string = id,
): Promise<Awaited<ReturnType<typeof materializeEngineAgent>> | undefined> {
  if (!(await registerACPConnectionIdentity(ctx, id))) return;
  return materializeEngineAgent(ctx.configLoader as ConfigLoader, id, name);
}

/**
 * The registry half of {@link registerPersistedACPConnection}: answers false
 * when the context has no durable identity path to register through.
 */
async function registerACPConnectionIdentity(
  ctx: RuntimeContext,
  id: string,
): Promise<boolean> {
  // Transport-only route fixtures do not expose a filesystem loader. Real
  // runtime contexts do, and therefore always take the durable identity path.
  if (
    typeof (ctx.configLoader as Partial<ConfigLoader>).getProjectHomeDir !==
    'function'
  )
    return false;
  await registerEngineConnection(
    ctx.configLoader as ConfigLoader,
    engineConnectionId(id),
    { kind: 'user-acp' },
  );
  return true;
}

/**
 * Puts a connection's record back as it was before this request wrote it,
 * only while the stored record is still the one this request wrote: a peer
 * that changed or removed it since keeps its commit (#5833). Answers whether
 * the record was put back.
 */
async function takeBackACPRecord(
  ctx: RuntimeContext,
  previous: ACPConnectionConfig,
  written: ACPConnectionConfig,
): Promise<boolean> {
  const config = await ctx.configLoader.loadACPConfig();
  const index = config.connections.findIndex(
    (candidate) => candidate.id === written.id,
  );
  if (index === -1 || !isDeepStrictEqual(config.connections[index], written))
    return false;
  config.connections[index] = previous;
  await ctx.configLoader.saveACPConfig(config);
  return true;
}

/**
 * Removes the settings a deleted connection kept beside its record (#5833),
 * so a connection added later under the same id starts without them. For a
 * connection called `acp`, the model an earlier writer kept for it under the
 * global adapter's entry goes too; that entry's own fields stay.
 */
async function removeACPConnectionSettings(
  ctx: RuntimeContext,
  id: string,
): Promise<void> {
  const loader = ctx.configLoader as Partial<ConfigLoader>;
  if (typeof loader.mutateAppConfig !== 'function') return;
  const settingsId = acpConnectionSettingsId(id);
  await loader.mutateAppConfig((current) => {
    const settings = current.agentConnections ?? {};
    const legacyModel = legacyAcpConnectionDefaultModel(settings, id);
    if (!(settingsId in settings) && legacyModel === undefined) return {};
    const { [settingsId]: _removed, ...next } = settings;
    if (legacyModel !== undefined) {
      const globalEntry = next[id] ?? {};
      const { defaultModel: _model, ...otherConfig } = (globalEntry.config ??
        {}) as Record<string, unknown>;
      const { config: _config, ...otherFields } = globalEntry;
      const kept =
        Object.keys(otherConfig).length > 0
          ? { ...otherFields, config: otherConfig }
          : otherFields;
      if (Object.keys(kept).length > 0) next[id] = kept;
      else delete next[id];
    }
    return { agentConnections: next };
  });
}

/**
 * Hand the connection to the bridge and report whether onboarding actually
 * worked: the probe's boolean, with a REJECTING probe (spawn/workspace
 * failure — the command never ran) read as the same "not onboarded" answer.
 * The catch is not error-to-success conversion: the durable connection and
 * its status are what carry the failure (the bridge records the probe's
 * phase+message on the connection, and every repair surface reads that), and
 * the caller's only decision here is whether the Agent may be created.
 */
async function connectNewACPConnection(
  ctx: RuntimeContext,
  connection: ACPConnectionConfig,
): Promise<boolean> {
  if (!connection.enabled) return false;
  try {
    return (await ctx.acpBridge.addConnection(connection)) === true;
  } catch {
    return false;
  }
}

/**
 * The receipt names the Agent the install materialized or adopted. The
 * install is already committed by the time this reads the file; an adopted
 * Agent can be selected while its file is mid-write (materializeEngineAgent
 * tolerates that), so an unreadable file must not turn a committed install
 * into a 500 — the slug alone is still an honest receipt.
 */
async function installedAgentReceipt(
  configLoader: ConfigLoader,
  slug: string,
): Promise<Record<string, unknown>> {
  try {
    return { slug, ...(await configLoader.loadAgent(slug)) };
  } catch {
    return { slug };
  }
}

async function unregisterPersistedACPConnection(
  ctx: RuntimeContext,
  id: string,
): Promise<void> {
  if (typeof (ctx.configLoader as any).getProjectHomeDir !== 'function') return;
  await unregisterEngineConnection(
    ctx.configLoader as ConfigLoader,
    engineConnectionId(id),
  );
}

/**
 * Saves the settings one ACP connection keeps beside its record (its default
 * model) under its own settings key, never the global ACP adapter's. It merges
 * only the keys this request names into the entry as it is when the write
 * runs, under the settings file's own mutation authority, so a commit a peer
 * made since this request began is never overwritten. It writes nothing when
 * the merge changes nothing, and it registers nothing.
 *
 * It answers how to take its write back: the connection's own keys only, as
 * they were when this write ran, so a peer's commit to anything else stands.
 * The caller uses it when the record write that follows fails, so the model is
 * never committed beside a response that says nothing was saved.
 */
async function saveACPConnectionSettings(
  ctx: RuntimeContext,
  id: string,
  config: Record<string, unknown>,
): Promise<() => Promise<void>> {
  const loader = ctx.configLoader as Partial<ConfigLoader>;
  if (typeof loader.mutateAppConfig !== 'function') {
    throw new Error('This Station cannot save connection settings.');
  }
  const settingsId = acpConnectionSettingsId(id);
  const sanitized = sanitizeRuntimeConfig(settingsId, config);
  let before:
    | {
        hadEntry: boolean;
        config: Record<string, unknown>;
        touched: string[];
        /** The global entry's model this write consumed, as it was. */
        consumedGlobalModel?: { value: unknown };
      }
    | undefined;
  await loader.mutateAppConfig((current) => {
    before = undefined;
    const settings = current.agentConnections ?? {};
    const entry = settings[settingsId] ?? {};
    const merged: Record<string, unknown> = { ...(entry.config ?? {}) };
    // A model an earlier writer kept for this connection under the global
    // adapter's entry moves to the connection's own key with this save.
    const legacyModel = legacyAcpConnectionDefaultModel(settings, id);
    if (legacyModel !== undefined) merged.defaultModel = legacyModel;
    // A key this request named and the sanitizer dropped (an emptied default
    // model) is cleared.
    for (const key of Object.keys(config)) {
      if (key in sanitized) merged[key] = sanitized[key];
      else delete merged[key];
    }
    // The global adapter's entry never keeps a connection's model once any
    // changing save ran: it moved above, an own edit superseded it, or the
    // connection already holds its own value and this one is stale. Either
    // way it is consumed, so no config write that later removes the own key
    // can bring it back. The own value stays as it is; the entry's switch and
    // every other field stay.
    const globalEntry = settingsId !== id ? settings[id] : undefined;
    const globalConfig = globalEntry?.config as
      | Record<string, unknown>
      | undefined;
    const globalHeldModel =
      globalConfig !== undefined && 'defaultModel' in globalConfig;
    if (!globalHeldModel && isDeepStrictEqual(merged, entry.config ?? {})) {
      return {};
    }
    before = {
      hadEntry: settingsId in settings,
      config: { ...(entry.config ?? {}) },
      touched: [
        ...new Set([
          ...Object.keys(config),
          ...(legacyModel !== undefined ? ['defaultModel'] : []),
        ]),
      ],
      ...(globalHeldModel
        ? { consumedGlobalModel: { value: globalConfig.defaultModel } }
        : {}),
    };
    const { [settingsId]: _own, ...others } = settings;
    const next: typeof settings = { ...others };
    // A key left holding nothing is removed, not kept as an empty shell.
    const holdsNothing =
      Object.keys(merged).length === 0 &&
      Object.keys(entry).every((key) => key === 'config');
    if (!holdsNothing) next[settingsId] = { ...entry, config: merged };
    if (globalHeldModel && globalEntry) {
      const { defaultModel: _consumed, ...otherConfig } = globalConfig;
      const { config: _config, ...otherFields } = globalEntry;
      const kept =
        Object.keys(otherConfig).length > 0
          ? { ...otherFields, config: otherConfig }
          : otherFields;
      if (Object.keys(kept).length > 0) next[id] = kept;
      else delete next[id];
    }
    return { agentConnections: next };
  });
  const written = before;
  return async () => {
    if (!written) return;
    await loader.mutateAppConfig?.((current) => {
      const settings = current.agentConnections ?? {};
      const entry = settings[settingsId] ?? {};
      const restored: Record<string, unknown> = { ...(entry.config ?? {}) };
      for (const key of written.touched) {
        if (key in written.config) restored[key] = written.config[key];
        else delete restored[key];
      }
      const { [settingsId]: _removed, ...others } = settings;
      const next: typeof settings =
        !written.hadEntry && Object.keys(restored).length === 0
          ? { ...others }
          : { ...settings, [settingsId]: { ...entry, config: restored } };
      // The model this write took from the global entry goes back, unless a
      // peer has written one there since.
      if (written.consumedGlobalModel) {
        const globalEntry = next[id] ?? {};
        const globalConfig = (globalEntry.config ?? {}) as Record<
          string,
          unknown
        >;
        if (!('defaultModel' in globalConfig)) {
          next[id] = {
            ...globalEntry,
            config: {
              ...globalConfig,
              defaultModel: written.consumedGlobalModel.value,
            },
          };
        }
      }
      return { agentConnections: next };
    });
  };
}

function isRegisteredRuntimeConnection(
  id: string,
  registeredIds: Set<string> | null,
): boolean {
  return registeredIds === null || registeredIds.has(id);
}

async function registeredRuntimeConnectionIds(
  configLoader: {
    loadACPConfig?: unknown;
    getProjectHomeDir?: unknown;
  },
  signal?: AbortSignal,
): Promise<Set<string> | null> {
  if (typeof (configLoader as any).getProjectHomeDir !== 'function') {
    return null;
  }
  const registry = await loadOrCreateAgentRegistry(
    configLoader as ConfigLoader,
    {},
    signal,
  );
  return new Set(registry.engineConnections.map(({ id }) => String(id)));
}

/**
 * One connection as GET /connections serves it: its config merged with the
 * bridge's live status. The create and install routes answer with this same
 * projection, because a connection whose first probe failed is not listed
 * (its identity never registered) and the response is then the only place
 * the caller can read the probe's status and reason.
 */
function connectionStatusView(
  cfg: ACPConnectionConfig,
  status: ReturnType<RuntimeContext['acpBridge']['getStatus']>,
) {
  return {
    id: cfg.id,
    name: cfg.name,
    command: cfg.command,
    cwd: cfg.cwd,
    icon: cfg.icon,
    enabled: cfg.enabled,
    source: cfg.source,
    publicRegistry: cfg.publicRegistry,
    provideToolServers: cfg.provideToolServers,
    ...(cfg.args?.some(Boolean) ? { argsConfigured: true as const } : {}),
    ...(cfg.interactive?.args.some(Boolean)
      ? { interactiveArgsConfigured: true as const }
      : {}),
    ...engineInstallerFor(cfg),
    ...(status.connections.find((s) => s.id === cfg.id) || {
      status: ACPStatus.UNAVAILABLE,
      modes: [],
      sessionId: null,
      mcpServers: [],
    }),
  };
}

function builtInConnectionPresentation(
  cfg: ACPConnectionConfig,
  entries: readonly ACPConnectionRegistryEntry[],
) {
  const entry = builtInAcpEntryFor(cfg, entries);
  return entry
    ? { registryId: entry.id, icon: acpConnectionIcon(cfg.icon, entry) }
    : {};
}

/**
 * Registers a saved connection that a background probe (the cold first-contact
 * continuation, or the periodic sweep) just handshaked for the first time.
 * The result counts only for the config that probe ran: the saved entry must
 * still match it exactly, or the result is dropped. Already-registered
 * connections never enter the configuration queue; the cold probe itself ran
 * outside it.
 */
async function registerFirstHandshakeACPConnection(
  ctx: RuntimeContext,
  probed: ACPConnectionConfig,
): Promise<'registered' | 'already-registered' | 'config-changed' | 'skipped'> {
  if (typeof ctx.configLoader.getProjectHomeDir !== 'function') {
    return 'skipped';
  }
  if (
    (await registeredRuntimeConnectionIds(ctx.configLoader))?.has(probed.id)
  ) {
    return 'already-registered';
  }
  const { value } = await captureConfigurationMutation(
    ctx.applyAgentConfigurationMutation,
    async (beginMutation) => {
      const saved = (await ctx.configLoader.loadACPConfig()).connections.find(
        (connection) => connection.id === probed.id,
      );
      if (!saved || !isDeepStrictEqual(saved, probed)) {
        return 'config-changed' as const;
      }
      if (
        (await registeredRuntimeConnectionIds(ctx.configLoader))?.has(probed.id)
      ) {
        return 'already-registered' as const;
      }
      beginMutation();
      await registerPersistedACPConnection(ctx, probed.id, probed.name);
      return 'registered' as const;
    },
  );
  return value;
}

/** #4520: the managed 403 body for an ACP connection that may not be created. */
function managedEngineCreationRefusal(connection: {
  publicRegistry?: unknown;
}) {
  try {
    assertEngineAllowedByManagedPolicy('acp', connection);
    return undefined;
  } catch (error) {
    return managedEngineRefusalBody(error);
  }
}

export function createACPRoutes(
  ctx: RuntimeContext,
  options: {
    /** Absent when this Station does not read the public agent registry. */
    publicAgentRegistry?: PublicAgentRegistrySource;
    personalHost?: boolean;
    /**
     * The host's engine discovery, which the re-check asks to look once. Absent,
     * the re-check answers the registry list only and says nothing of detection.
     */
    engineDiscovery?: Pick<StatusDiscovery, 'scansBegun' | 'observeAfter'>;
    /** How long a re-check waits its turn, and then works, before it gives up. */
    recheckBudgetMs?: number;
  } = {},
) {
  const app = new Hono();
  const publicRegistry = options.publicAgentRegistry;

  // Background first handshakes register here; nothing awaits them.
  ctx.acpBridge.onFirstHandshake?.((config) => {
    void registerFirstHandshakeACPConnection(ctx, config).catch((error) => {
      ctx.logger?.warn?.('ACP first-handshake registration failed', {
        id: config.id,
        error: errorMessage(error),
      });
    });
  });

  app.get('/setup', async (c) => {
    if (options.personalHost !== true)
      return c.json(
        {
          success: false,
          code: 'engine_setup_unavailable',
          error: 'Engine setup is available on personal Stations.',
        },
        404,
      );
    const authority = stationControlRequestAuthority(c.req.raw);
    const ownerAgent =
      authority?.kind === 'caller' &&
      authority.caller.principal?.elevationEligible === true &&
      authority.caller.principal.id === LOCAL_OPERATOR_PRINCIPAL_ID;
    if (!ownerAgent && !isOperatorActingInPerson(c.req.raw))
      return c.json(
        {
          success: false,
          error: 'Only the Station owner can inspect engine setup.',
        },
        403,
      );
    const config = await ctx.configLoader.loadACPConfig();
    const saved = mergeACPConnections(
      config.connections,
      getProviderConnections(),
    );
    await resolveAugmentedPath();
    const entries = getRegistryEntries(saved);
    const live = ctx.acpBridge.getStatus().connections;
    const data = engineSetupEntries(entries, saved, live);
    return c.json({
      success: true,
      data,
      guidance:
        'Open setupPath in Station to install, connect or sign in. These actions are completed by the person. Return to this chat afterward and re-read setup and list_agents. A handshake or HTTP advertisement does not verify a chat turn or tool delivery.',
    });
  });

  app.get('/status', (c) => {
    return c.json({ success: true, data: ctx.acpBridge.getStatus() });
  });

  app.get('/connections', async (c) => {
    const allConnections = await installedACPConnections(ctx.configLoader);
    const status = ctx.acpBridge.getStatus();
    const builtIns = builtInAcpEntries();
    const operator =
      isOperatorActingInPerson(c.req.raw) &&
      stationControlRequestAuthority(c.req.raw)?.kind !== 'caller';
    const connections = allConnections.map((cfg) => {
      const failure = ctx.acpBridge.lastChatStartFailure?.(cfg.id);
      return {
        ...connectionStatusView(cfg, status),
        ...(failure
          ? { lastChatStartFailure: operator ? failure : { at: failure.at } }
          : {}),
        ...builtInConnectionPresentation(cfg, builtIns),
        ...(acpApprovalControl(cfg.command) === 'requests'
          ? { stationApprovalRequests: true as const }
          : {}),
      };
    });
    return c.json({ success: true, data: connections });
  });

  // Saved user connections whose engine never registered (a failed first
  // add). Kept off GET /connections and every installed projection
  // (station#1548); this read is their repair handle.
  app.get('/connections/unregistered', async (c) => {
    const registeredIds = await registeredRuntimeConnectionIds(
      ctx.configLoader,
    );
    if (registeredIds === null) return c.json({ success: true, data: [] });
    const config = await ctx.configLoader.loadACPConfig();
    const status = ctx.acpBridge.getStatus();
    const builtIns = builtInAcpEntries();
    const data = config.connections
      .filter((connection) => !registeredIds.has(connection.id))
      .map((connection) => ({
        ...connectionStatusView(connection, status),
        ...builtInConnectionPresentation(connection, builtIns),
      }));
    return c.json({ success: true, data });
  });

  // Connect again for a saved connection, registered or not, whether or not
  // the bridge holds a probe for it (after a restart it does not hold
  // unregistered ones): the same probe-then-register as a repeated add, from
  // the saved config, so it chooses no command.
  app.post('/connections/:id/check', async (c) => {
    return configurationMutationResponse(
      await captureConfigurationMutation(
        ctx.applyAgentConfigurationMutation,
        async (beginMutation) => {
          const id = param(c, 'id');
          const saved = (
            await ctx.configLoader.loadACPConfig()
          ).connections.find((connection) => connection.id === id);
          if (!saved) {
            return c.json(
              { success: false, error: 'Connection not found' },
              404,
            );
          }
          beginMutation();
          const connected = await connectNewACPConnection(ctx, saved);
          if (connected) {
            await registerPersistedACPConnection(ctx, saved.id, saved.name);
          } else {
            ctx.acpBridge.continueFirstContact?.(saved.id);
          }
          return c.json({
            success: true,
            data: connectionStatusView(saved, ctx.acpBridge.getStatus()),
          });
        },
      ),
    );
  });

  app.get('/registry', async (c) => {
    await publicRegistry?.ready();
    publicRegistry?.refreshIfStale();
    await resolveAugmentedPath();
    const entries = getRegistryEntries(
      await installedACPConnections(ctx.configLoader),
      publicRegistry,
    );
    return c.json({ success: true, data: entries });
  });

  app.get('/registry/source', async (c) => {
    if (!publicRegistry) {
      return c.json({ success: true, data: DISABLED_PUBLIC_REGISTRY_STATUS });
    }
    await publicRegistry.ready();
    // The same bounded background check the catalogue read starts, so the
    // status a client reads first already says a download is running.
    publicRegistry.refreshIfStale();
    return c.json({
      success: true,
      data: await publicRegistryStatus(publicRegistry),
    });
  });

  // Downloads the public listing now. Operate tier, like the PATH re-check:
  // it makes this Station reach out to the network on request.
  app.post('/registry/source/refresh', async (c) => {
    if (!publicRegistry) {
      return c.json({ success: true, data: DISABLED_PUBLIC_REGISTRY_STATUS });
    }
    await publicRegistry.refresh();
    return c.json({
      success: true,
      data: await publicRegistryStatus(publicRegistry),
    });
  });

  async function publicRegistryStatus(
    source: PublicAgentRegistrySource,
  ): Promise<ACPPublicRegistrySourceStatus> {
    const status = source.status();
    const { publicRefused } = getRegistryCatalog(
      await installedACPConnections(ctx.configLoader),
      source,
    );
    return { ...status, refused: [...status.refused, ...publicRefused] };
  }

  // "Check again" after an install: re-read the login-shell PATH so a bin
  // directory the installer added to the shell rc since Station started is
  // searched, then list again, and look for the engines once. A POST at the
  // operate tier because it runs the host user's shell and the engines' own
  // detection (rate-limited and bounded); the GET above never does.
  //
  // `detection` is what that one look saw, with the time it was made, or says
  // it could not be made (the look ran out of time, failed, could not read the
  // PATH again, or was already running before this check began). A caller never
  // reads "not installed" from a reply that carries no observation.
  //
  // One check at a time: a check that arrives while another runs waits for it,
  // then reads the PATH and looks for itself. Its read and its look both begin
  // after it arrived, so neither can be the earlier check's sample, taken
  // before the change this check is about.
  //
  // Both the wait and the work are bounded by the discovery's own budget, so a
  // stuck read cannot hold the queue: a check that waits that long, or whose
  // work runs that long, answers `unobserved` (`timed_out`) and its turn is
  // released. A check whose caller has gone while it waits never starts.
  const recheckBudgetMs =
    options.recheckBudgetMs ?? STATUS_PREREQUISITES_REFRESH_BUDGET_MS;
  const recheckUnobserved = (
    reason: 'timed_out' | 'failed',
    cause?: 'settings_unreadable',
  ) => ({
    success: true,
    // The list is not what a check that gave up can answer; callers read it
    // again, and only `detection` says what the look saw.
    data: [] as ACPConnectionRegistryEntry[],
    detection: {
      status: 'unobserved' as const,
      reason,
      // Why a `failed` look will not mend by asking again right away: Station's
      // saved settings cannot be read, and two retired reads are still stuck
      // (one settling makes room again). Older readers of the reply see an
      // ordinary `failed`.
      ...(cause ? { cause } : {}),
    },
  });
  // The saved configuration is read by at most one check at a time: a check
  // that arrives while the read is pending joins it (it is a read of the same
  // files) instead of starting another, so a stalled disk cannot gather one
  // pending read per retry. A check whose deadline passes stops waiting on the
  // read and holds nothing on it. The read has a life of its own: once it is
  // older than the ceiling, the next check retires it (its abort signal
  // reaches the file read and the registry lookup) and starts a fresh one, and
  // with `RECHECK_MAX_RETIRED_READS` retired reads still unsettled no more
  // begin, so repeated stalls cannot pile up reads.
  const installedRead = createExpiringSharedRead({
    start: (signal) => installedACPConnections(ctx.configLoader, signal),
    ceilingMs: recheckBudgetMs * RECHECK_READ_CEILING_FACTOR,
    maxRetired: RECHECK_MAX_RETIRED_READS,
  });
  let recheckTurn: Promise<void> = Promise.resolve();
  app.post('/registry/recheck', async (c) => {
    const gone = c.req.raw.signal;
    const earlierCheck = recheckTurn;
    let endTurn = () => {};
    recheckTurn = new Promise<void>((resolve) => {
      endTurn = resolve;
    });
    // The next check still waits for the check before this one, even when this
    // one gave up waiting for it.
    const releaseTurn = () => void earlierCheck.then(endTurn);
    try {
      const waited = new AbortController();
      const waitTimer = setTimeout(() => waited.abort(), recheckBudgetMs);
      try {
        await raceWithSignal(
          earlierCheck,
          AbortSignal.any([gone, waited.signal]),
        );
      } catch {
        // Only the timer firing is a deadline; a caller who left is `failed`.
        return c.json(
          recheckUnobserved(
            !gone.aborted && waited.signal.aborted ? 'timed_out' : 'failed',
          ),
        );
      } finally {
        clearTimeout(waitTimer);
      }
      const ran = new AbortController();
      let runTimer = setTimeout(() => ran.abort(), recheckBudgetMs);
      const stop = AbortSignal.any([gone, ran.signal]);
      // The reads before the look have the budget to themselves. The look
      // then has its own budget inside the discovery, so this check only keeps
      // a backstop over it.
      const beginLook = () => {
        clearTimeout(runTimer);
        runTimer = setTimeout(() => ran.abort(), recheckBudgetMs * 2);
      };
      try {
        return c.json(
          await raceWithSignal(recheckRegistry(stop, beginLook), stop),
        );
      } catch (error) {
        // `timed_out` only when the deadline timer fired. Work that rejected
        // (an unreadable or malformed configuration) failed, and says so.
        return c.json(
          recheckUnobserved(
            !gone.aborted && ran.signal.aborted ? 'timed_out' : 'failed',
            error instanceof SharedReadBackedUpError
              ? 'settings_unreadable'
              : undefined,
          ),
        );
      } finally {
        clearTimeout(runTimer);
        // The work left behind sees this and stops before its next step.
        ran.abort();
      }
    } finally {
      releaseTurn();
    }
  });

  async function recheckRegistry(signal: AbortSignal, beginLook: () => void) {
    // A fresh read each time: the person has just installed, so a PATH read
    // within the last ten seconds can predate the install.
    const pathRead = await recaptureLoginShellPath(undefined, {
      fresh: true,
      signal,
    });
    throwIfAborted(signal);
    // Taken after the PATH is read again: a scan that began earlier looked
    // before the change this check is about.
    const began = options.engineDiscovery?.scansBegun();
    const entries = getRegistryEntries(
      await installedRead.join(signal),
      publicRegistry,
    );
    // The check has given up (its deadline passed or its caller left) while a
    // read was stuck: nothing is left to look for.
    throwIfAborted(signal);
    // This look must run each program itself, not read an answer from before.
    forgetCliProbes();
    beginLook();
    // Without a current PATH the look would search the one held from before
    // the install, and its miss would not be the engine's.
    const detection: EngineObservation | undefined =
      began === undefined
        ? undefined
        : pathRead
          ? await options.engineDiscovery?.observeAfter(began)
          : { status: 'unobserved', reason: 'failed' };
    return {
      success: true,
      data: entries,
      ...(detection ? { detection } : {}),
    };
  }

  app.post('/registry/:id/install', async (c) => {
    return configurationMutationResponse(
      await captureConfigurationMutation(
        ctx.applyAgentConfigurationMutation,
        async (beginMutation) => {
          const id = param(c, 'id');
          const collision = nativeEngineIdCollision(id);
          if (collision) {
            return c.json({ success: false, error: collision }, 400);
          }
          const config = await ctx.configLoader.loadACPConfig();
          const providerConns = getProviderConnections();
          const provided = providerConns.find((conn) => conn.id === id);
          if (provided) {
            return c.json(
              {
                success: false,
                error: `${provided.name || id} is already provided by a plugin.`,
              },
              409,
            );
          }

          const saved = mergeACPConnections(config.connections, providerConns);
          const entry = findRegistryEntry(id, saved, publicRegistry);
          if (!entry) {
            return c.json(
              {
                success: false,
                error: `Engine registry entry '${id}' not found`,
              },
              404,
            );
          }
          if (!engineSupportsPlatform(entry, process.platform)) {
            return c.json(
              {
                success: false,
                error: `${entry.name} does not run on ${process.platform}, the platform Station runs on.`,
              },
              400,
            );
          }

          const listing =
            entry.source === 'registry' ? entry.publicRegistry : undefined;
          // #4520: no ACP connection while the policy does not allow `acp`,
          // and none from the public registry under `acpRegistryAgents: false`.
          const engineRefusal = managedEngineCreationRefusal(
            entry.source === 'registry'
              ? { publicRegistry: listing ?? {} }
              : {},
          );
          if (engineRefusal) return c.json(engineRefusal, 403);
          // #4521: `limits.registries.acpRegistryInstalls: false` refuses an
          // engine from the public registry; Station's own entries remain.
          if (
            entry.source === 'registry' &&
            managedRegistryLimits()?.acpRegistryInstalls === false
          )
            return c.json(
              managedCapabilityRefusalBody(
                'installing engines from the ACP registry',
              ),
              403,
            );
          if (entry.source === 'registry') {
            // A public listing names the program and arguments Station will
            // run, so adding one is choosing a command: the same authority,
            // and the person must have confirmed exactly what runs now.
            const commandRefused = refuseUngrantedCommandChoice(c);
            if (commandRefused) return commandRefused;
            const launch = listing?.hostLaunch;
            if (!launch) {
              return c.json(
                {
                  success: false,
                  error:
                    listing?.unavailableReason ??
                    `${entry.name} cannot be connected on this computer.`,
                },
                400,
              );
            }
            const confirmed = await confirmedCommand(c.req.raw);
            if (
              !confirmed ||
              confirmed.command !== launch.command ||
              !isDeepStrictEqual(confirmed.args, launch.args)
            ) {
              return c.json(
                {
                  success: false,
                  code: 'registry-listing-not-confirmed',
                  error: `Review ${entry.name} again before connecting: the command confirmed is not the one the public registry lists now. Nothing was saved.`,
                },
                409,
              );
            }
          }

          const newConn = normalizeACPConnection({
            id: entry.id,
            name: entry.name,
            command: entry.command,
            args: entry.args || [],
            icon: entry.icon || '🔌',
            cwd: entry.cwd,
            enabled: true,
            interactive: entry.interactive,
            ...(listing
              ? { publicRegistry: { id: listing.id, version: listing.version } }
              : {}),
          });
          const existing = config.connections.find((conn) => conn.id === id);
          if (!existing && entry.source === 'core') {
            const builtIns = builtInAcpEntries();
            const alias = saved.find(
              (connection) =>
                builtInAcpEntryFor(connection, builtIns)?.id === id,
            );
            if (alias)
              return c.json(
                {
                  success: false,
                  error: `${alias.name || alias.id} already uses this engine. Open its saved setup.`,
                },
                409,
              );
          }
          const comparable =
            existing && entry.source === 'core'
              ? { ...existing, icon: acpConnectionIcon(existing.icon, entry) }
              : existing;
          if (existing && !isDeepStrictEqual(comparable, newConn)) {
            return c.json(
              {
                success: false,
                error: `${existing.name || id} is already saved with different settings. Use Edit setup on it, or remove it first.`,
              },
              409,
            );
          }
          const connection = existing ?? newConn;
          if (!existing) config.connections.push(connection);
          // Durable ACP config first, then the identity/default CAS. A failed
          // CAS deliberately leaves retryable config that remains invisible.
          await ctx.configLoader.saveACPConfig(config);
          beginMutation();
          // Probe BEFORE materializing anything user-visible. The old order
          // created the Agent (and the picker row) unconditionally, so an
          // engine that could not be onboarded left a permanent "Needs: …"
          // ghost row behind its own failed install. The config entry stays —
          // retryable, and invisible to every installed surface until the
          // identity below registers — and a later install/re-check of the
          // same entry re-probes and materializes once the engine works.
          const connected = await connectNewACPConnection(ctx, connection);
          // A never-connected engine that ran out of the request budget gets
          // its cold retry in the background; the response reads `probing`.
          if (!connected) ctx.acpBridge.continueFirstContact?.(connection.id);
          const agent = connected
            ? await registerPersistedACPConnection(
                ctx,
                connection.id,
                connection.name,
              )
            : undefined;
          acpOps.add(1, { op: 'create' });
          return c.json({
            success: true,
            data: connectionStatusView(connection, ctx.acpBridge.getStatus()),
            ...(agent
              ? {
                  agent: {
                    data: await installedAgentReceipt(
                      ctx.configLoader as ConfigLoader,
                      agent.slug,
                    ),
                    created: agent.created,
                  },
                }
              : {}),
          });
        },
      ),
    );
  });

  app.post('/connections', validate(acpConnectionSchema), async (c) => {
    // #4520: no ACP connection while the managed policy does not allow `acp`.
    const engineRefusal = managedEngineCreationRefusal({});
    if (engineRefusal) return c.json(engineRefusal, 403);
    // The command and folder a connection runs are chosen here.
    const commandRefused = refuseUngrantedCommandChoice(c);
    if (commandRefused) return commandRefused;
    return configurationMutationResponse(
      await captureConfigurationMutation(
        ctx.applyAgentConfigurationMutation,
        async (beginMutation) => {
          const body = getBody(c);
          if (!body.id || !body.command) {
            return c.json(
              { success: false, error: 'id and command are required' },
              400,
            );
          }
          const collision = nativeEngineIdCollision(body.id);
          if (collision) {
            return c.json({ success: false, error: collision }, 400);
          }
          const config = await ctx.configLoader.loadACPConfig();
          const newConn = normalizeACPConnection({
            id: body.id,
            name: body.name || body.id,
            command: body.command,
            args: body.args || [],
            icon: body.icon || '🔌',
            cwd: body.cwd,
            enabled: body.enabled !== false,
            ...(body.provideToolServers
              ? { provideToolServers: body.provideToolServers }
              : {}),
          });
          const existing = config.connections.find(
            (connection) => connection.id === newConn.id,
          );
          if (existing && !isDeepStrictEqual(existing, newConn)) {
            const name = existing.name || body.id;
            return c.json(
              {
                success: false,
                error: `${name} already uses the ID "${body.id}". Choose a different ID under Advanced, or use Edit setup on ${name}.`,
              },
              409,
            );
          }
          if (!existing) {
            config.connections.push(newConn);
            await ctx.configLoader.saveACPConfig(config);
          }
          beginMutation();
          // Same gate as the registry install: no handshake, no Agent.
          const connected = await connectNewACPConnection(ctx, newConn);
          if (connected) {
            await registerPersistedACPConnection(ctx, newConn.id, newConn.name);
          } else {
            ctx.acpBridge.continueFirstContact?.(newConn.id);
          }
          acpOps.add(1, { op: 'create' });
          return c.json({
            success: true,
            data: connectionStatusView(newConn, ctx.acpBridge.getStatus()),
          });
        },
      ),
    );
  });

  app.put(
    '/connections/:id',
    validate(acpConnectionUpdateSchema),
    async (c) => {
      return configurationMutationResponse(
        await captureConfigurationMutation(
          ctx.applyAgentConfigurationMutation,
          async (beginMutation) => {
            const id = param(c, 'id');
            // The settings it keeps beside its record travel in `config`;
            // everything else is the record's own.
            const {
              config: settingsConfig,
              args: requestedArgs,
              argsClearRequested,
              ...body
            } = getBody(c);
            const config = await ctx.configLoader.loadACPConfig();
            const idx = config.connections.findIndex((conn) => conn.id === id);
            if (idx === -1)
              return c.json(
                { success: false, error: 'Connection not found' },
                404,
              );
            const stored = config.connections[idx];
            // Both sides without empty-string arguments (an earlier form saved
            // blank arguments as ['']), so a rename is not read as a command
            // change.
            const previous = stored.args
              ? { ...stored, args: normalizeACPArgs(stored.args) }
              : stored;
            const args = normalizeACPArgs(requestedArgs ?? []);
            const updates = {
              ...body,
              ...(args.length > 0 || argsClearRequested === true
                ? { args }
                : {}),
            };
            const launchTargetChanged = changesAny(updates, previous, [
              'command',
              'cwd',
            ]);
            // Changing what a connection runs, or where, is choosing a
            // command; renaming or toggling it is not.
            if (changesAny(updates, previous, ['command', 'args', 'cwd'])) {
              const commandRefused = refuseUngrantedCommandChoice(c);
              if (commandRefused) return commandRefused;
            }
            if (
              launchTargetChanged &&
              updates.args === undefined &&
              previous.args?.length
            ) {
              return c.json(
                {
                  success: false,
                  error:
                    'Enter or clear the saved arguments when changing the command or working directory.',
                },
                400,
              );
            }
            // Only the fields this request sent are normalized, and the record
            // is otherwise kept exactly as it is stored: a save that sends the
            // model alone must not rewrite a supported record (an empty folder
            // or icon on disk), nor reconnect it. A sent empty folder means
            // none, and a sent empty icon means the default.
            const next: ACPConnectionConfig = { ...stored, ...updates, id };
            if ('cwd' in updates && next.cwd === '') delete next.cwd;
            if ('icon' in updates && next.icon === '') next.icon = '🔌';
            if (launchTargetChanged) delete next.interactive;
            if (changesAny(updates, previous, ['command', 'args'])) {
              delete next.publicRegistry;
            }
            const recordChanged = !isDeepStrictEqual(stored, next);
            if (!recordChanged && settingsConfig === undefined) {
              // Nothing to save or re-probe; still answer the status the
              // setup dialog reads.
              return c.json({
                success: true,
                data: connectionStatusView(previous, ctx.acpBridge.getStatus()),
              });
            }
            // The settings are written first, and only this connection's keys
            // of them: a failure here has changed nothing, so the record is
            // untouched and a second save repeats the whole change. Saving
            // settings registers nothing.
            // A record edit that names no settings still runs the same locked
            // merge with an empty patch where the connection can hold a model
            // an earlier writer kept under the global adapter's entry (id
            // `acp`): the merge moves that model to the connection's own key
            // with this first save, and writes nothing when there is none.
            const settingsPatch =
              settingsConfig ??
              (recordChanged && acpConnectionSettingsId(id) !== id
                ? {}
                : undefined);
            let takeBackSettings: (() => Promise<void>) | undefined;
            if (settingsPatch !== undefined) {
              beginMutation();
              try {
                takeBackSettings = await saveACPConnectionSettings(
                  ctx,
                  id,
                  settingsPatch,
                );
              } catch (error) {
                ctx.logger?.warn?.('ACP connection settings were not saved', {
                  id,
                  error: errorMessage(error),
                });
                return c.json(
                  {
                    success: false,
                    error: `Station could not save the settings for ${stored.name || id}. Nothing was changed.`,
                  },
                  500,
                );
              }
            }
            if (!recordChanged) {
              acpOps.add(1, { op: 'update' });
              return c.json({
                success: true,
                data: connectionStatusView(previous, ctx.acpBridge.getStatus()),
              });
            }
            config.connections[idx] = next;
            try {
              await ctx.configLoader.saveACPConfig(config);
            } catch (error) {
              // The record was not written, so the settings written for this
              // same request go back too: the response fails, and nothing of
              // it may stay committed.
              await takeBackSettings?.().catch((restoreError) =>
                ctx.logger?.warn?.(
                  'ACP connection settings could not be put back',
                  { id, error: errorMessage(restoreError) },
                ),
              );
              throw error;
            }
            beginMutation();
            if (changesAny(updates, previous, ['command', 'args', 'cwd'])) {
              engineSignIn()?.forget(id);
              forgetEngineAuthStatus(id);
            }
            await ctx.acpBridge.removeConnection(id);
            // Same gate as the create paths: an edit that still cannot
            // handshake does not (re)materialize the engine's Agent. An
            // Agent that already exists is left exactly as it is — the
            // projection marks it unavailable through the connection, and a
            // repair that does handshake materializes or adopts below.
            const connected = await connectNewACPConnection(ctx, next);
            if (connected) {
              let registered = false;
              try {
                registered = await registerACPConnectionIdentity(ctx, id);
              } catch (error) {
                // A registration the registry refuses late (a peer bound
                // the id to another runtime after this request read it)
                // must not leave the record and settings this request wrote
                // behind a failed response (#5833). The record goes back only
                // while it is still this request's write. The settings
                // take-back restores the keys this request wrote, as the
                // failed-record-write path does, so a peer's commit to any
                // other key stands.
                ctx.logger?.warn?.(
                  'ACP connection registration was refused; taking the save back',
                  { id, error: errorMessage(error) },
                );
                const restored = await takeBackACPRecord(
                  ctx,
                  stored,
                  next,
                ).catch((restoreError) => {
                  ctx.logger?.warn?.(
                    'ACP connection record could not be put back',
                    { id, error: errorMessage(restoreError) },
                  );
                  return false;
                });
                await takeBackSettings?.().catch((restoreError) =>
                  ctx.logger?.warn?.(
                    'ACP connection settings could not be put back',
                    { id, error: errorMessage(restoreError) },
                  ),
                );
                // Only a record put back is reconnected as it was; a peer
                // that changed the record since owns its own reconnect.
                if (restored) {
                  await ctx.acpBridge.removeConnection(id).catch(() => {});
                  await connectNewACPConnection(ctx, stored);
                }
                throw error;
              }
              if (registered)
                await materializeEngineAgent(
                  ctx.configLoader as ConfigLoader,
                  id,
                  next.name,
                );
            } else {
              ctx.acpBridge.continueFirstContact?.(id);
            }
            acpOps.add(1, { op: 'update' });
            return c.json({
              success: true,
              data: connectionStatusView(next, ctx.acpBridge.getStatus()),
            });
          },
        ),
      );
    },
  );

  app.delete('/connections/:id', async (c) => {
    return configurationMutationResponse(
      await captureConfigurationMutation(
        ctx.applyAgentConfigurationMutation,
        async (beginMutation) => {
          const id = param(c, 'id');
          const config = await ctx.configLoader.loadACPConfig();
          if (!config.connections.some((conn) => conn.id === id)) {
            return c.json(
              { success: false, error: 'Connection not found' },
              404,
            );
          }
          // Registry removal first means a following config-write failure
          // leaves only retryable, non-authoritative ACP data on disk.
          await unregisterPersistedACPConnection(ctx, id);
          config.connections = config.connections.filter(
            (conn) => conn.id !== id,
          );
          await ctx.configLoader.saveACPConfig(config);
          beginMutation();
          // Nor may the settings it kept beside its record (its default
          // model): a connection added later under the same id would inherit
          // them (#5833).
          await removeACPConnectionSettings(ctx, id).catch((error) =>
            ctx.logger?.warn?.('ACP connection settings could not be removed', {
              id,
              error: errorMessage(error),
            }),
          );
          engineSignIn()?.forget(id);
          forgetEngineAuthStatus(id);
          await ctx.acpBridge.removeConnection(id);
          // A key stored for this connection must not outlive it.
          await engineCredentials()
            ?.removeConnection(id)
            .catch(() =>
              ctx.logger?.warn?.('Stored engine keys could not be removed', {
                id,
              }),
            );
          // Nor may a Kiro sign-in or an engine-held secret Station kept for it.
          await engineHostAuth()
            ?.removeConnection(id)
            .catch(() =>
              ctx.logger?.warn?.(
                'Engine sign-in and secrets could not be removed',
                { id },
              ),
            );
          acpOps.add(1, { op: 'delete' });
          return c.json({ success: true });
        },
      ),
    );
  });

  app.post('/connections/:id/reconnect', async (c) => {
    const id = param(c, 'id');
    const connection = ctx.acpBridge
      .getStatus()
      .connections.find((entry) => entry.id === id);
    const persisted = (await ctx.configLoader.loadACPConfig()).connections.some(
      (entry) => entry.id === id,
    );
    if (!connection || persisted) {
      // A saved connection can outlive its probe (failed first contact or a
      // restart). Recover through the same serialized probe/register path as
      // Connect again, preserving the saved command and authored Agent.
      return configurationMutationResponse(
        await captureConfigurationMutation(
          ctx.applyAgentConfigurationMutation,
          async (beginMutation) => {
            const saved = (
              await ctx.configLoader.loadACPConfig()
            ).connections.find((entry) => entry.id === id);
            if (!saved)
              return c.json(
                { success: false, error: 'Connection not found' },
                404,
              );
            const refused = managedEngineCreationRefusal(saved);
            if (refused) return c.json(refused, 403);
            if (!saved.enabled)
              return c.json(
                {
                  success: false,
                  code: 'engine-disabled',
                  error: `${saved.name} is turned off. Turn it on from its engine page, then retry.`,
                },
                409,
              );
            beginMutation();
            const connected = await connectNewACPConnection(ctx, saved);
            if (!connected) {
              ctx.acpBridge.continueFirstContact?.(saved.id);
              const current = ctx.acpBridge
                .getStatus()
                .connections.find((entry) => entry.id === id);
              const failureDetail = current?.lastError
                ? {
                    phase: current.lastError.phase,
                    detail: sanitizeFreeText(current.lastError.message),
                  }
                : {};
              return c.json(
                {
                  success: false,
                  error: `Could not check ${saved.name}.`,
                  ...failureDetail,
                },
                502,
              );
            }
            const current = (
              await ctx.configLoader.loadACPConfig()
            ).connections.find((entry) => entry.id === id);
            if (!isDeepStrictEqual(current, saved))
              return c.json(
                {
                  success: false,
                  code: 'engine-setup-changed',
                  error:
                    'Engine setup changed while checking. Retry with the current setup.',
                },
                409,
              );
            await registerPersistedACPConnection(ctx, saved.id, saved.name);
            return c.json({ success: true });
          },
        ),
      );
    }
    // The probe contract already redacts secrets in `lastError.message`
    // (acp-probe.ts); the client-facing channel additionally runs it through
    // `sanitizeFreeText`, which strips paths/URLs and bounds the length. The
    // raw command/args are never echoed.
    const failure = (detail?: string, phase?: string) =>
      c.json(
        {
          success: false,
          // Connect again's own words; the engine's name, never the protocol.
          error: `Could not check ${connection.name || id}.`,
          ...(phase ? { phase } : {}),
          ...(detail ? { detail: sanitizeFreeText(detail) } : {}),
        },
        502,
      );
    try {
      const result = await ctx.acpBridge.reconnect(id);
      if (!result) {
        const current = ctx.acpBridge
          .getStatus()
          .connections.find((entry) => entry.id === id);
        return failure(current?.lastError?.message, current?.lastError?.phase);
      }
    } catch (error) {
      return failure(sanitizedTransportError(error).message);
    }
    return c.json({ success: true });
  });

  app.post(
    '/connections/:id/providers/set',
    validate(acpSetProviderSchema),
    async (c) => {
      const id = param(c, 'id');
      const body = getBody(c);
      let resolution: IntegrationSecretResolution | undefined;
      try {
        ctx.acpBridge.assertProviderSupported(
          id,
          body.providerId,
          body.apiType,
        );
        if (Object.keys(body.secretHeaderRefs ?? {}).length > 0) {
          if (!ctx.acpProviderSecretResolver) {
            throw new Error('ACP provider secret resolution is unavailable.');
          }
          resolution =
            await ctx.acpProviderSecretResolver.resolveForAcpProvider({
              connectionId: id,
              providerId: body.providerId,
              secretHeaderRefs: body.secretHeaderRefs ?? {},
            });
        }
        await ctx.acpBridge.setProvider(id, {
          providerId: body.providerId,
          apiType: body.apiType,
          baseUrl: body.baseUrl,
          headers: resolution?.environment,
        });
        resolution?.settlement.settle({ outcome: 'success' });
        return c.json({
          success: true,
          data: {
            providerId: body.providerId,
            apiType: body.apiType,
            baseUrl: body.baseUrl,
          },
        });
      } catch (error) {
        resolution?.settlement.settle({
          outcome: 'failure',
          reason: 'child_establishment_failed',
        });
        if (error instanceof SecretBindingResolutionError) {
          return c.json(
            {
              success: false,
              error: 'The ACP provider secret binding cannot be established.',
            },
            400,
          );
        }
        if (error instanceof ACPProviderRouteValidationError) {
          return c.json(
            { success: false, error: acpProviderRoutePublicError(error) },
            409,
          );
        }
        if (
          (error as Error | undefined)?.name ===
          'ACPProviderRoutingUnsupportedError'
        ) {
          return c.json(
            {
              success: false,
              error:
                'This ACP agent did not advertise provider routing support.',
            },
            409,
          );
        }
        throw error;
      }
    },
  );

  app.post(
    '/connections/:id/providers/disable',
    validate(acpDisableProviderSchema),
    async (c) => {
      const id = param(c, 'id');
      const body = getBody(c);
      try {
        await ctx.acpBridge.disableProvider(id, body.providerId);
        return c.json({ success: true });
      } catch (error) {
        if (
          (error as Error | undefined)?.name ===
          'ACPRequiredProviderDisableError'
        ) {
          return c.json(
            {
              success: false,
              error:
                'The requested ACP provider is required and cannot be disabled.',
            },
            409,
          );
        }
        if (
          (error as Error | undefined)?.name ===
          'ACPProviderRoutingUnsupportedError'
        ) {
          return c.json(
            {
              success: false,
              error:
                'This ACP agent did not advertise provider routing support.',
            },
            409,
          );
        }
        throw error;
      }
    },
  );

  return app;
}
