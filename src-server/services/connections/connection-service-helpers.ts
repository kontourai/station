import type {
  ACPConnectionConfig,
  ACPProviderInfo,
  ACPProviderRoutingStatus,
  ACPStatusValue,
} from '@kontourai/station-contracts/acp';
import type { EngineId } from '@kontourai/station-contracts/agent-identity';
import type {
  GuidanceAssetReference,
  ProviderCapabilityFreshness,
  ProviderCapabilityInventory,
  ProviderCapabilityStatus,
  ProviderSessionSurfaceEvidence,
} from '@kontourai/station-contracts/catalog';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { hasConfigurableEngineProgram } from '@kontourai/station-contracts/connection';
import {
  type CredentialRecoveryGroupProjection,
  resolveCredentialProfileApplicationCapability,
} from '@kontourai/station-contracts/connection-recovery';
import type { ControlPlaneObservation } from '@kontourai/station-contracts/engine-capability-matrix';
import type {
  AgentConnectionSettings,
  AgentConnectionView,
  ConnectionCapability,
  ConnectionConfig,
  ConnectionStatus,
  ModelOption,
  ModelOptionCapabilities,
  Prerequisite,
  ProviderConnectionConfig,
  RuntimeCatalogStatus,
} from '@kontourai/station-contracts/tool';
import {
  isSafeToolServerId,
  readCatalogModelRoute,
} from '@kontourai/station-contracts/tool';
import type {
  ProviderAdapterModelCatalog,
  ProviderAdapterShape,
} from '../../providers/adapter-shape.js';
import { getProviderAdapterRegistrationProvenance } from '../../providers/adapter-shape.js';
import { findAcpEffortConfigOption } from '../../providers/adapters/acp-session-mode.js';
import {
  normalizeCredentialProfileRegistry,
  projectCredentialProfileRegistry,
} from '../../providers/app-home/credential-profile-registry.js';
import { hasRequiredMissingPrerequisites } from '../../runtime/frameworks/runtime-adapter-readiness.js';
import {
  providerCatalogBuiltInModelCount,
  providerCatalogModelCount,
  providerCatalogOps,
} from '../../telemetry/metrics.js';
import {
  type AcpDeclaredHandshake,
  acpAdvertisedModelCatalog,
} from '../acp/acp-handshake-facts.js';
import type { AcpSessionModelState } from '../acp/acp-process.js';
import {
  openCodeCatalogModel,
  openCodeModelImageInput,
} from '../acp/opencode-model-capabilities.js';
import {
  sanitizeConnectionConfigHome,
  sanitizeConnectionEnvMap,
} from './connection-env.js';
import { connectionBinaryPath } from './engine-program.js';

export type RuntimeConnectionProjection = Omit<AgentConnectionView, 'id'> & {
  /** Adapter-private selector; ConnectionService brands the public projection. */
  id: string;
};

/** archive#895 wave B: per-connection session-surface evidence from a live ACP
 * `initialize` handshake (see `ProviderSessionSurfaceEvidence`). archive#1549:
 * the same handshake now also feeds `controlPlaneObservation` below — the
 * binding/picker layer's evidence half. Still NOT the session-delivery map,
 * which stays static per matrix (agent-engine-unification.md §4.1b). */
type ACPConnectionCapabilitiesStatus = {
  loadSession?: boolean;
  mcpCapabilities?: { http?: boolean; sse?: boolean };
  promptCapabilities?: {
    image?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
  sessionCapabilities?: { resume?: unknown };
  providers?: boolean;
};

export type ACPConnectionStatus = {
  id: string;
  status?: ACPStatusValue;
  /** ADR 0013: the agent's self-reported `initialize` facts. */
  declaredHandshake?: AcpDeclaredHandshake;
  /** #352: the session's `models` list (the `session/set_model` dialect). */
  sessionModels?: AcpSessionModelState;
  slashCommands?: Array<{
    name: string;
    description?: string;
    hint?: string;
  }>;
  capabilities?: ACPConnectionCapabilitiesStatus;
  /** archive#1549: ISO-8601 instant of the last SUCCESSFUL initialize handshake. */
  handshakeObservedAt?: string;
  /**
   * archive#3054: the connection's live config options from the initialize
   * handshake. The category 'model' entry IS the engine's model catalog —
   * the manager status has always carried it; this type finally admits it
   * so the connection view can project a runtimeCatalog from it.
   */
  configOptions?: Array<{
    id?: string;
    category?: string;
    currentValue?: string;
    options?: Array<string | { name?: string; value?: string }>;
  }>;
  /** Present only after a capability-gated providers/list observation. */
  providerRouting?: ACPProviderInfo[];
  /** False means a provider mutation outdates the retained observation. */
  providerRoutingCurrent?: boolean;
  /**
   * Why the most recent probe failed, verbatim from the manager status
   * (`getACPManagerStatus`); absent when the last probe succeeded or never
   * ran. The initialize phase's message is the engine's own observation of
   * WHY the connection is unavailable.
   */
  lastError?: { message: string; phase: string };
};

export const MODEL_CAPABILITY_SET = new Set<ConnectionCapability>([
  'llm',
  'embedding',
  'vectordb',
]);

export function hasRequiredMissing(prerequisites: Prerequisite[]): boolean {
  return hasRequiredMissingPrerequisites(prerequisites);
}

export function statusFromPrerequisites(
  enabled: boolean,
  prerequisites: Prerequisite[],
): ConnectionStatus {
  if (!enabled) {
    return 'disabled';
  }
  if (hasRequiredMissing(prerequisites)) {
    return 'missing_prerequisites';
  }
  return 'ready';
}

export function toModelConnection(
  connection: ProviderConnectionConfig,
  prerequisites: Prerequisite[],
): ConnectionConfig {
  const capabilities = connection.capabilities.filter((capability) =>
    MODEL_CAPABILITY_SET.has(capability as ConnectionCapability),
  ) as ConnectionCapability[];
  return {
    id: connection.id,
    kind: 'model',
    type: connection.type,
    name: connection.name,
    enabled: connection.enabled,
    capabilities,
    config: connection.config,
    description: connection.type,
    prerequisites,
    status: statusFromPrerequisites(connection.enabled, prerequisites),
    lastCheckedAt: null,
  };
}

export function credentialRecoveryProjectionForAdapter(
  adapter: ProviderAdapterShape,
  value: unknown,
): CredentialRecoveryGroupProjection {
  return projectCredentialProfileRegistry(
    normalizeCredentialProfileRegistry(value),
    resolveCredentialProfileApplicationCapability(adapter.metadata.recovery),
  );
}

export function providerLabelForAdapter(adapter: ProviderAdapterShape): string {
  return adapter.metadata.displayName.replace(/\s+Runtime$/, '');
}

export function runtimeSettingsFor(
  appConfig: AppConfig,
  id: EngineId | string,
): AgentConnectionSettings {
  return appConfig.agentConnections?.[id] ?? {};
}

export function runtimeSetupState(
  appConfig: AppConfig,
  id: string,
  prerequisites: Prerequisite[],
  ready: boolean,
  added?: boolean,
): AgentConnectionView['setup'] {
  const configured =
    added ?? Object.hasOwn(appConfig.agentConnections ?? {}, id);
  const cliPrerequisites = prerequisites.filter((prerequisite) =>
    prerequisite.id.endsWith('-cli'),
  );
  const detected =
    cliPrerequisites.length > 0
      ? cliPrerequisites.every(
          (prerequisite) => prerequisite.status === 'installed',
        )
      : ready;

  return {
    state:
      added === false
        ? 'available'
        : ready
          ? 'ready'
          : configured
            ? 'configured'
            : 'available',
    detected,
    configured,
  };
}

/**
 * The claude connection's opted-in skill materialization ids
 * (docs/design/connections-onboarding.md §5). Filesystem-safety-checked
 * with the same predicate the MCP passthrough slice added
 * (`isSafeToolServerId`) — this list ultimately joins into
 * `<sessionCwd>/.claude/skills/<id>/` (claude-skills-materialization.ts),
 * so the only property that matters is "cannot escape that directory".
 */
const CLAUDE_RUNTIME_ID = 'claude';

/**
 * archive#896 wave 2: codex's app-home opt-in (docs/design/
 * connections-onboarding.md §1.1) — mirrors claude's `useAppHome`
 * field. Codex does not get `provideSkills`: skills stay claude/
 * workspace-channel only for now.
 */
const CODEX_RUNTIME_ID = 'codex';

function sanitizeProvideSkills(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string' || !isSafeToolServerId(raw) || seen.has(raw)) {
      continue;
    }
    seen.add(raw);
    result.push(raw);
  }
  return result;
}

function runtimeDefaultConfig(
  id: string,
  appConfig: AppConfig,
): Record<string, unknown> {
  if (id === 'acp') {
    return {};
  }
  return {
    defaultModel: appConfig.defaultModel,
    ...(id === CLAUDE_RUNTIME_ID
      ? {
          provideSkills: [],
          // App-home profile opt-in (archive#896, agent-engine-unification.md
          // §6.1's overlay model, channel 2) — absent/off by default, same
          // "never silent" hygiene rule as `provideSkills`.
          useAppHome: false,
        }
      : {}),
    // archive#896 wave 2: codex gets the same app-home opt-in as claude,
    // but never `provideSkills` (skills stay claude/workspace-channel only
    // for now).
    ...(id === CODEX_RUNTIME_ID ? { useAppHome: false } : {}),
  };
}

/**
 * The settings entry the global ACP adapter owns: its Enabled switch for every
 * ACP engine, and no overrides.
 */
const GLOBAL_ACP_SETTINGS_ID = 'acp';

/**
 * Where one user ACP connection keeps its own settings (its default model).
 * A connection may be called `acp`, and that id names the global adapter's
 * entry, so its settings live under a key of their own instead: saving the
 * connection can never reach, or be read as, the switch that turns every ACP
 * engine on or off. Any other id is its own key.
 */
export function acpConnectionSettingsId(connectionId: string): string {
  return connectionId === GLOBAL_ACP_SETTINGS_ID
    ? `acp-connection:${connectionId}`
    : connectionId;
}

/**
 * The default model an earlier writer saved for a connection called `acp`
 * under the global ACP adapter's own entry, the only key it had. It belongs to
 * the individual connection (the global entry keeps no overrides), so it is
 * read as that connection's model until the connection has its own settings
 * key. The first save through the connection's route that changes anything
 * moves it: it is written to the own key and removed from here, so no copy
 * remains that a later config write or a new connection with the same id could
 * bring back. Every later changing save removes a model left here too, and
 * keeps the own value. `undefined` for every other id.
 */
export function legacyAcpConnectionDefaultModel(
  agentConnections: AppConfig['agentConnections'],
  connectionId: string,
): string | undefined {
  const settingsId = acpConnectionSettingsId(connectionId);
  if (settingsId === connectionId || settingsId in (agentConnections ?? {})) {
    return undefined;
  }
  // Rollback and roll-forward support covers released builds only. An empty
  // own-key marker (`{ config: {} }`) beside a global model came only from
  // unreleased intermediate builds of this change, whose homes are not
  // supported.
  const value = agentConnections?.[connectionId]?.config?.defaultModel;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function sanitizeRuntimeConfig(
  id: string,
  config: Record<string, unknown>,
): Record<string, unknown> {
  if (id === GLOBAL_ACP_SETTINGS_ID) {
    return {};
  }
  const defaultModel = config.defaultModel;
  const sanitized: Record<string, unknown> =
    typeof defaultModel === 'string' && defaultModel.trim().length > 0
      ? { defaultModel: defaultModel.trim() }
      : {};
  if (hasConfigurableEngineProgram(id)) {
    const binaryPath = connectionBinaryPath(config.binaryPath);
    if (binaryPath !== undefined) sanitized.binaryPath = binaryPath;
  }
  if (id === CLAUDE_RUNTIME_ID) {
    // Absent/empty ⇒ off, the default — never inferred (docs/design/
    // connections-onboarding.md §5's "never silent" hygiene rule).
    sanitized.provideSkills = sanitizeProvideSkills(config.provideSkills);
    // `useAppHome` is kept ONLY as a literal boolean — anything else
    // (absent, a string, an object) collapses to `false`, never inferred.
    sanitized.useAppHome = config.useAppHome === true;
  }
  if (id === CODEX_RUNTIME_ID) {
    // archive#896 wave 2: same boolean-only contract as claude; codex
    // never gains `provideSkills`.
    sanitized.useAppHome = config.useAppHome === true;
  }
  if (id === CLAUDE_RUNTIME_ID || id === CODEX_RUNTIME_ID) {
    // station#2072: per-connection env + config-home overrides (proxy
    // routing). Same drop-never-throw convention as the fields above;
    // keys absent from the input stay absent from the output, so a
    // connection without overrides persists today's exact config shape.
    // Precedence (configHome wins over useAppHome; a selected credential
    // profile wins over both) is documented on AgentConnectionSettings.config
    // and enforced at spawn assembly, not here.
    if (
      typeof config.proxyConnectionId === 'string' &&
      config.proxyConnectionId.trim()
    ) {
      sanitized.proxyConnectionId = config.proxyConnectionId.trim();
    }
    const env = sanitizeConnectionEnvMap(config.env);
    if (Object.keys(env).length > 0) sanitized.env = env;
    const configHome = sanitizeConnectionConfigHome(config.configHome);
    if (configHome) sanitized.configHome = configHome;
  }
  return sanitized;
}

export function mergeRuntimeConfig(
  id: string,
  appConfig: AppConfig,
  overrides: AgentConnectionSettings,
): Record<string, unknown> {
  const config = {
    ...runtimeDefaultConfig(id, appConfig),
    ...sanitizeRuntimeConfig(id, overrides.config ?? {}),
  };
  // A hand-edited invalid path still counts as a launch choice when clearing it.
  if (
    hasConfigurableEngineProgram(id) &&
    overrides.config?.binaryPath !== undefined &&
    config.binaryPath === undefined
  )
    config.binaryPath = '';
  return config;
}

const MODEL_OPTION_MAX_ENTRIES = 1000;
const MODEL_OPTION_TEXT_MAX_LENGTH = 512;
const MODEL_OPTION_CAPABILITY_VALUE_MAX_ENTRIES = 32;

function normalizeModelCapabilities(
  value: unknown,
): ModelOptionCapabilities | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const candidate = value as Record<string, unknown>;
  const capabilities: ModelOptionCapabilities = {};
  let reported = false;
  for (const key of [
    'supportsEffort',
    'supportsAdaptiveThinking',
    'supportsFastMode',
    'supportsAutoMode',
  ] as const) {
    if (typeof candidate[key] === 'boolean') {
      capabilities[key] = candidate[key];
      reported = true;
    }
  }
  if (
    typeof candidate.contextWindow === 'number' &&
    Number.isSafeInteger(candidate.contextWindow) &&
    candidate.contextWindow > 0
  ) {
    capabilities.contextWindow = candidate.contextWindow;
    reported = true;
  }
  if (Array.isArray(candidate.supportedEffortLevels)) {
    const levels: string[] = [];
    const seen = new Set<string>();
    for (const level of candidate.supportedEffortLevels) {
      if (
        typeof level !== 'string' ||
        level.length === 0 ||
        level.length > MODEL_OPTION_TEXT_MAX_LENGTH ||
        seen.has(level)
      ) {
        continue;
      }
      if (levels.length === MODEL_OPTION_CAPABILITY_VALUE_MAX_ENTRIES) {
        break;
      }
      seen.add(level);
      levels.push(level);
    }
    capabilities.supportedEffortLevels = levels;
    reported = true;
  }
  if (
    candidate.effortLabels &&
    typeof candidate.effortLabels === 'object' &&
    !Array.isArray(candidate.effortLabels)
  ) {
    const labels: Record<string, string> = {};
    for (const [key, label] of Object.entries(candidate.effortLabels).slice(
      0,
      MODEL_OPTION_CAPABILITY_VALUE_MAX_ENTRIES,
    )) {
      if (
        key.length > 0 &&
        key.length <= MODEL_OPTION_TEXT_MAX_LENGTH &&
        typeof label === 'string' &&
        label.length > 0 &&
        label.length <= MODEL_OPTION_TEXT_MAX_LENGTH
      ) {
        labels[key] = label;
      }
    }
    if (Object.keys(labels).length > 0) {
      capabilities.effortLabels = labels;
      reported = true;
    }
  }
  if (
    typeof candidate.fastModeLabel === 'string' &&
    candidate.fastModeLabel.length > 0 &&
    candidate.fastModeLabel.length <= MODEL_OPTION_TEXT_MAX_LENGTH
  ) {
    capabilities.fastModeLabel = candidate.fastModeLabel;
    reported = true;
  }
  if (Array.isArray(candidate.serviceTiers)) {
    const tiers: NonNullable<ModelOptionCapabilities['serviceTiers']> = [];
    for (const tier of candidate.serviceTiers) {
      if (
        !tier ||
        typeof tier !== 'object' ||
        typeof tier.id !== 'string' ||
        !tier.id.trim() ||
        tier.id.length > MODEL_OPTION_TEXT_MAX_LENGTH ||
        typeof tier.name !== 'string' ||
        !tier.name.trim() ||
        tier.name.length > MODEL_OPTION_TEXT_MAX_LENGTH ||
        tiers.some((entry) => entry.id === tier.id)
      )
        continue;
      tiers.push({
        id: tier.id,
        name: tier.name,
        ...(typeof tier.description === 'string' &&
        tier.description.trim() &&
        tier.description.length <= MODEL_OPTION_TEXT_MAX_LENGTH
          ? { description: tier.description.trim() }
          : {}),
      });
      if (tiers.length === MODEL_OPTION_CAPABILITY_VALUE_MAX_ENTRIES) break;
    }
    if (tiers.length) {
      capabilities.serviceTiers = tiers;
      if (
        typeof candidate.defaultServiceTier === 'string' &&
        tiers.some((tier) => tier.id === candidate.defaultServiceTier)
      )
        capabilities.defaultServiceTier = candidate.defaultServiceTier;
      reported = true;
    }
  }
  return reported ? capabilities : undefined;
}

function normalizeModelOptionsWithBounds(value: unknown): {
  models: ModelOption[];
  truncated: boolean;
} {
  if (!Array.isArray(value)) {
    return { models: [], truncated: false };
  }
  const models: ModelOption[] = [];
  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.id !== 'string' ||
      item.id.length === 0 ||
      item.id.length > MODEL_OPTION_TEXT_MAX_LENGTH ||
      typeof item.name !== 'string' ||
      item.name.length === 0 ||
      item.name.length > MODEL_OPTION_TEXT_MAX_LENGTH
    ) {
      continue;
    }
    const originalId =
      typeof item.originalId === 'string' ? item.originalId : item.id;
    if (
      originalId.length === 0 ||
      originalId.length > MODEL_OPTION_TEXT_MAX_LENGTH
    ) {
      continue;
    }
    if (models.length === MODEL_OPTION_MAX_ENTRIES) {
      return { models, truncated: true };
    }
    const capabilities = normalizeModelCapabilities(
      (item as Record<string, unknown>).capabilities,
    );
    const rawResolved = (item as Record<string, unknown>).resolvedModel;
    const trimmedResolved =
      typeof rawResolved === 'string' ? rawResolved.trim() : '';
    const resolvedModel =
      trimmedResolved.length > 0 &&
      trimmedResolved.length <= MODEL_OPTION_TEXT_MAX_LENGTH &&
      trimmedResolved !== item.id
        ? trimmedResolved
        : undefined;
    const catalogRoute = readCatalogModelRoute(item.catalogRoute);
    models.push({
      id: item.id,
      name: item.name,
      originalId,
      ...(catalogRoute ? { catalogRoute } : {}),
      ...(resolvedModel ? { resolvedModel } : {}),
      ...(capabilities ? { capabilities } : {}),
    });
  }
  return { models, truncated: false };
}

export function buildRuntimeCatalogStatus({
  adapter,
  liveCatalog,
  liveDiscoveryFailed,
  allowBuiltInOnDiscoveryFailure,
  now,
  notRead,
}: {
  adapter: ProviderAdapterShape;
  liveCatalog?: ProviderAdapterModelCatalog;
  liveDiscoveryFailed: boolean;
  allowBuiltInOnDiscoveryFailure: boolean;
  now: number;
  /**
   * The engine is not added and turned on, so its models were not asked for:
   * the catalogue says so instead of claiming none exists.
   */
  notRead?: 'turned-off' | 'not-added';
}): RuntimeCatalogStatus | undefined {
  // Claude and Codex expose a live catalog. A dated in-repo snapshot here
  // was still shown when that probe was empty or failed, which hid later
  // models. Keep the field for schema compatibility; do not populate it.
  const builtInModels: ModelOption[] = [];
  const normalizedLiveCatalog = normalizeModelOptionsWithBounds(
    liveCatalog?.models,
  );
  const liveModels = normalizedLiveCatalog.models;
  const liveCatalogTruncated = Boolean(
    liveCatalog?.truncated || normalizedLiveCatalog.truncated,
  );
  if (liveCatalog !== undefined) {
    return {
      source: 'live',
      fetchedAt: new Date(now).toISOString(),
      reason: liveCatalogTruncated
        ? 'Live runtime catalog was truncated by its bounded entry limit.'
        : null,
      models: liveModels,
      builtInModels,
      ...(liveCatalogTruncated ? { truncated: true } : {}),
    };
  }

  if (liveDiscoveryFailed) {
    if (allowBuiltInOnDiscoveryFailure && builtInModels.length > 0) {
      return {
        source: 'built-in',
        fetchedAt: null,
        reason:
          'Live runtime catalog is unavailable, so Station is showing its built-in models.',
        models: [],
        builtInModels,
      };
    }
    return {
      source: 'none',
      fetchedAt: null,
      reason: 'Live runtime model discovery failed.',
      models: [],
      builtInModels: [],
    };
  }

  if (builtInModels.length > 0) {
    return {
      source: 'built-in',
      fetchedAt: null,
      reason: adapter.listModels
        ? 'Live runtime catalog is unavailable, so Station is showing its built-in models.'
        : 'This runtime uses built-in models because it does not expose a live catalog.',
      models: [],
      builtInModels,
    };
  }

  return {
    source: 'none',
    fetchedAt: null,
    reason:
      notRead === 'turned-off'
        ? 'Station lists this engine’s models once it is turned on.'
        : notRead === 'not-added'
          ? 'Station lists this engine’s models once it is added and turned on.'
          : 'No runtime model catalog is available for this connection.',
    models: [],
    builtInModels: [],
  };
}

/**
 * Models a picker may show for this catalog. A live answer — including an
 * empty one — is authoritative; built-in entries must not replace it.
 */
export function visibleRuntimeCatalogModels(
  catalog: RuntimeCatalogStatus | undefined,
): ModelOption[] {
  if (!catalog) return [];
  if (catalog.source === 'live') return catalog.models;
  if (catalog.models.length > 0) return catalog.models;
  return catalog.builtInModels;
}

export function recordRuntimeCatalogStatus({
  adapter,
  catalog,
}: {
  adapter: ProviderAdapterShape;
  catalog: RuntimeCatalogStatus | undefined;
}): void {
  const builtin =
    getProviderAdapterRegistrationProvenance(adapter) === 'builtin';
  const attributes = {
    provider: builtin ? adapter.provider : 'plugin',
    source: catalog?.source ?? 'none',
    hasModelCapabilities:
      catalog?.models.some((model) => model.capabilities !== undefined) ??
      false,
  };
  providerCatalogOps.add(1, {
    op: 'resolve_catalog',
    ...attributes,
    hasLiveDiscovery: Boolean(adapter.listModelCatalog ?? adapter.listModels),
  });
  providerCatalogModelCount.record(catalog?.models.length ?? 0, attributes);
  providerCatalogBuiltInModelCount.record(
    catalog?.builtInModels.length ?? 0,
    attributes,
  );
}

function providerCapabilityStatusFor(
  enabled: boolean,
  prerequisites: Prerequisite[],
  catalog: RuntimeCatalogStatus | undefined,
): ProviderCapabilityStatus {
  if (!enabled) return 'disabled';
  if (hasRequiredMissing(prerequisites)) return 'warning';
  if (!catalog || catalog.source === 'none') return 'unknown';
  return 'ready';
}

function providerCapabilityFreshnessFor(
  catalog: RuntimeCatalogStatus | undefined,
): ProviderCapabilityFreshness {
  if (!catalog) return 'unknown';
  if (catalog.source === 'live') return 'live';
  if (catalog.source === 'cached') return 'cached';
  if (catalog.source === 'built-in') return 'stale';
  return 'unknown';
}

function runtimeCapabilityProvenance({
  connectionId,
  connectionName,
}: {
  connectionId: string;
  connectionName: string;
}): GuidanceAssetReference {
  return {
    kind: 'provider-capability',
    id: connectionId,
    name: connectionName,
    owner: 'provider',
    providerId: connectionId,
    connectionId,
  };
}

export function buildRuntimeCapabilityInventory({
  adapter,
  id,
  displayName,
  enabled,
  prerequisites,
  catalog,
  commands,
}: {
  adapter: ProviderAdapterShape;
  id: string;
  displayName: string;
  enabled: boolean;
  prerequisites: Prerequisite[];
  catalog: RuntimeCatalogStatus | undefined;
  commands: Awaited<
    ReturnType<NonNullable<ProviderAdapterShape['getCommands']>>
  >;
}): ProviderCapabilityInventory {
  const visibleModels = visibleRuntimeCatalogModels(catalog);
  return {
    providerId: adapter.provider,
    connectionId: id,
    displayName,
    status: providerCapabilityStatusFor(enabled, prerequisites, catalog),
    authStatus: hasRequiredMissing(prerequisites)
      ? 'unauthenticated'
      : 'unknown',
    checkedAt: catalog?.fetchedAt ?? undefined,
    freshness: providerCapabilityFreshnessFor(catalog),
    source: 'provider',
    message: catalog?.reason ?? undefined,
    models: visibleModels.map((model) => ({
      id: model.id,
      name: model.name,
      provider: adapter.provider,
    })),
    skills: [],
    slashCommands: (commands ?? []).map((command) => ({
      id: command.name.replace(/^\//, ''),
      name: `/${command.name.replace(/^\//, '')}`,
      description: command.description,
      inputHint: command.argumentHint,
      provenance: runtimeCapabilityProvenance({
        connectionId: id,
        connectionName: displayName,
      }),
    })),
  };
}

/** archive#895 wave B: project a single connection's live-handshake capabilities
 * (`ACPConnectionCapabilitiesStatus`) into `ProviderSessionSurfaceEvidence` —
 * stdio is always included in `mcpTransports` (the probe-not-advertisement
 * baseline, agent-engine-unification.md §4.1); http/sse are added only when
 * the handshake actually advertised them. `undefined` when no live
 * capabilities were captured (probe never succeeded yet). */
function projectSessionSurfaces(
  connection: ACPConnectionStatus | undefined,
): ProviderSessionSurfaceEvidence | undefined {
  const capabilities = connection?.capabilities;
  if (!capabilities) return undefined;
  const mcpTransports: Array<'stdio' | 'http' | 'sse'> = ['stdio'];
  if (capabilities.mcpCapabilities?.http) mcpTransports.push('http');
  if (capabilities.mcpCapabilities?.sse) mcpTransports.push('sse');
  return {
    loadSession: capabilities.loadSession,
    mcpTransports,
    promptImage: capabilities.promptCapabilities?.image,
    promptAudio: capabilities.promptCapabilities?.audio,
    promptEmbeddedContext: capabilities.promptCapabilities?.embeddedContext,
    sessionResume: capabilities.sessionCapabilities?.resume !== undefined,
  };
}

/**
 * archive#1549: takes THE ONE connection's live status, not a list.
 *
 * It previously took `{ connections?: ACPConnectionStatus[] }` and read
 * `connections?.[0]` for `sessionSurfaces` — which reads as a
 * first-connection collapse and was reported as one. It is not: the sole
 * call site already passes a synthetic single-element array built from that
 * connection's own `liveStatus`, and
 * `connection-service-helpers.test.ts`'s per-connection test pins it. The
 * defect was in the SHAPE, which invited exactly that misreading; taking the
 * single connection makes the per-connection contract structural.
 */
export function buildACPCapabilityInventory({
  connection,
  displayName,
  configuredCount,
  connectedCount,
  enabled,
}: {
  connection: ACPConnectionStatus | undefined;
  /** The connection's configured name. */
  displayName: string;
  configuredCount: number;
  connectedCount: number;
  enabled: boolean;
}): ProviderCapabilityInventory {
  const observedAt = connection?.handshakeObservedAt;
  const declared = observedAt ? connection?.declaredHandshake : undefined;
  // Narrowed once rather than optional-chained inside the map: `connection`
  // is necessarily defined there (the array came off it), and
  // `${connection?.id}` is the one form that would silently mint the literal
  // id "undefined:cmd" instead of failing — a substitute that participates in an
  // IDENTITY, not a display (docs/guides/code-quality.md).
  const slashCommands = connection
    ? (connection.slashCommands ?? []).map((command) => ({
        id: `${connection.id}:${command.name.replace(/^\//, '')}`,
        name: command.name.startsWith('/') ? command.name : `/${command.name}`,
        description: command.description,
        inputHint: command.hint,
        provenance: runtimeCapabilityProvenance({
          connectionId: connection.id,
          connectionName: displayName,
        }),
      }))
    : [];

  return {
    providerId: 'acp',
    connectionId: 'acp',
    displayName,
    ...(declared?.agentInfo?.version
      ? { version: declared.agentInfo.version }
      : {}),
    ...(observedAt ? { checkedAt: observedAt } : {}),
    status: !enabled
      ? 'disabled'
      : configuredCount === 0
        ? 'warning'
        : connectedCount > 0
          ? 'ready'
          : 'warning',
    authStatus: configuredCount > 0 ? 'unknown' : 'unauthenticated',
    freshness: connectedCount > 0 ? 'live' : 'unknown',
    source: 'provider',
    message:
      configuredCount === 0
        ? 'Configure a command-backed engine connection to expose external runtime capabilities.'
        : undefined,
    models: acpAdvertisedModels(connection),
    skills: [],
    slashCommands,
    sessionSurfaces: projectSessionSurfaces(connection),
    ...(declared && observedAt
      ? { declaredHandshake: { ...declared, observedAt } }
      : {}),
  };
}

/** The connection's catalog, by the rule a session start applies. */
function acpAdvertisedModels(
  liveStatus: ACPConnectionStatus | undefined,
): Array<{ id: string; name: string }> {
  return acpAdvertisedModelCatalog(
    liveStatus?.configOptions,
    liveStatus?.sessionModels,
  ).models;
}

/**
 * archive#1549: the per-connection `ControlPlaneObservation` the capability
 * derivation (`engineControlPlaneCapability`) consumes — derived from the
 * SAME live handshake `projectSessionSurfaces` above projects, so the
 * evidence a surface explains and the evidence a capability is derived from
 * are one record.
 *
 * Keyed on the HANDSHAKE, not on the presence of capabilities. A successful
 * `initialize` that carried no `agentCapabilities` at all — legal in the ACP
 * SDK, and not defaulted on the client path — is a real observation whose
 * answer is `mcpHttp: false`. Keying on capability presence would report a CLI
 * Station has connected to, handshaked with, and created a session on as "not
 * checked yet", permanently and unfixably.
 *
 * `undefined` therefore means exactly one thing: no handshake has ever
 * succeeded for this connection. That is NOT `{ mcpHttp: false }` — "never
 * met this CLI" and "this CLI says no" are different facts and the derivation
 * gives them different answers (`observation-required` vs `chat-only`).
 *
 * An observation without a timestamp is not recorded: undated evidence
 * cannot be reasoned about for staleness, and inventing `Date.now()` here
 * would date the read, not the observation.
 */
export function projectControlPlaneObservation(
  connection: ACPConnectionStatus | undefined,
): ControlPlaneObservation | undefined {
  const observedAt = connection?.handshakeObservedAt;
  if (!observedAt) return undefined;
  return {
    mcpHttp: connection?.capabilities?.mcpCapabilities?.http === true,
    observedAt,
  };
}

/**
 * The effort control an ACP connection offers: the values of its advertised
 * reasoning-effort config option (`findAcpEffortConfigOption`, the option a
 * session start and each turn apply effort through), labelled with the
 * engine's own names. Nothing when it advertises no such option or lists no
 * values, so the composer shows no effort field rather than one Station made
 * up. The option is session-wide, so every model in the catalog carries it.
 */
function acpEffortCapabilities(
  configOptions: unknown,
): Pick<
  ModelOptionCapabilities,
  'supportsEffort' | 'supportedEffortLevels' | 'effortLabels'
> {
  const option = findAcpEffortConfigOption(configOptions);
  if (!option || option.values.length === 0) return {};
  return {
    supportsEffort: true,
    supportedEffortLevels: [...option.values],
    ...(Object.keys(option.names).length > 0
      ? { effortLabels: { ...option.names } }
      : {}),
  };
}

/**
 * archive#3054: project an ACP connection's live model catalog into the
 * RuntimeCatalogStatus every other engine connection already carries. The
 * catalog is the handshake's category-'model' config option, else its
 * session `models` list (#352) — a real runtime
 * observation (archive#1549's handshakeObservedAt dates it), which is exactly
 * the evidence the acp capability matrix's wire-channel model-selection gate
 * requires. Without this projection the in-chat model button stayed disabled
 * for every ACP engine while the catalog sat in the manager status.
 */
export function acpRuntimeCatalogStatus(
  liveStatus: ACPConnectionStatus | undefined,
  /** The connection's current configuration, to reject a stale per-model cache. */
  config?: ACPConnectionConfig,
): RuntimeCatalogStatus {
  const effort = acpEffortCapabilities(liveStatus?.configOptions);
  const models = acpAdvertisedModels(liveStatus).map((entry) => {
    // OpenCode's per-model image input, read from the cache the
    // post-handshake listing fills. Memory only; never spawns here.
    const imageInput = openCodeModelImageInput(
      liveStatus?.id,
      entry.id,
      config,
    );
    const catalogRoute = openCodeCatalogModel(
      liveStatus?.id,
      entry.id,
      config,
    )?.catalogRoute;
    const capabilities: ModelOptionCapabilities = {
      ...effort,
      ...(imageInput === undefined ? {} : { imageInput }),
    };
    return {
      id: entry.id,
      name: entry.name,
      originalId: entry.id,
      ...(catalogRoute ? { catalogRoute } : {}),
      ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    };
  });
  if (models.length === 0) {
    return {
      source: 'none',
      reason: liveStatus?.handshakeObservedAt
        ? "The engine's initialize handshake advertised no model catalog."
        : 'No successful initialize handshake has been observed yet.',
      models: [],
      builtInModels: [],
    };
  }
  return {
    source: 'live',
    fetchedAt: liveStatus?.handshakeObservedAt ?? null,
    reason: null,
    models,
    builtInModels: [],
  };
}

/** Project ACP provider evidence without collapsing absent and observed-negative facts. */
export function acpProviderRoutingStatus(
  liveStatus: ACPConnectionStatus | undefined,
): ACPProviderRoutingStatus {
  if (!liveStatus?.handshakeObservedAt) {
    return {
      source: 'none',
      reason: 'No successful initialize handshake has been observed yet.',
      providers: [],
    };
  }
  if (liveStatus.capabilities?.providers !== true) {
    return {
      source: 'none',
      reason:
        "The engine's initialize handshake advertises no providers capability.",
      providers: [],
    };
  }
  if (liveStatus.providerRoutingCurrent === false) {
    return {
      source: 'stale',
      fetchedAt: liveStatus.handshakeObservedAt,
      reason:
        'Provider routing changed, but no post-mutation observation has succeeded yet.',
      providers: liveStatus.providerRouting ?? [],
    };
  }
  if (!liveStatus.providerRouting) {
    return {
      source: 'none',
      reason:
        'Provider routing was advertised but has not been observed successfully.',
      providers: [],
    };
  }
  return {
    source: 'live',
    fetchedAt: liveStatus.handshakeObservedAt,
    reason: null,
    providers: liveStatus.providerRouting,
  };
}
