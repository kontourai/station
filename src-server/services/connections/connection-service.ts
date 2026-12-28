import { createHash, randomUUID } from 'node:crypto';
import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import {
  type EngineConnectionId,
  engineConnectionId,
  engineId,
  parseEngineId,
} from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type {
  ConnectionQuotaResult,
  ConnectionQuotaSnapshot,
} from '@kontourai/station-contracts/connection-quota';
import type {
  AllowanceRoutingPreference,
  CredentialProfile,
  CredentialProfileApplicationCapability,
  CredentialProfileApplicationProjection,
  CredentialRecoveryGroupProjection,
  UsageLimitContinueOnProfile,
} from '@kontourai/station-contracts/connection-recovery';
import { resolveCredentialProfileApplicationCapability } from '@kontourai/station-contracts/connection-recovery';
import { connectionUnusableReason } from '@kontourai/station-contracts/connection-usability';
import type { FleetContributionManifest } from '@kontourai/station-contracts/fleet-contribution';
import {
  declaredContributionConnectionIds,
  isFleetContributionEnabled,
} from '@kontourai/station-contracts/fleet-contribution';
import type {
  ConnectionInventoryFailure,
  LaunchableModelInventory,
} from '@kontourai/station-contracts/model-inventory';
import { isLlmModelConnection } from '@kontourai/station-contracts/model-inventory';
import {
  type EngineId,
  isAcpFamilyEngine,
} from '@kontourai/station-contracts/provider';
import {
  type AgentConnectionView,
  CONNECTION_UNREACHABLE_GRACE_MS,
  CONNECTION_UNREACHABLE_GRACE_OBSERVATIONS,
  type ConnectionCheckEvidence,
  type ConnectionConfig,
  type ConnectionPreSaveCheck,
  type ConnectionReadinessEvidence,
  type ConnectionSmokeFailureReason,
  type ConnectionStatus,
  connectionCheckGatesReadiness,
  ENGINE_PROXY_FORMAT,
  type ModelOption,
  type Prerequisite,
  type ProviderApiFormat,
  type ProviderConnectionConfig,
  type ProviderFormatAnswer,
} from '@kontourai/station-contracts/tool';
import { sanitizeFreeText } from '@kontourai/station-shared/redaction';
import {
  type AgentRegistry,
  EngineConnectionBindingCollisionError,
} from '../../domain/agent-registry.js';
import {
  acpConnectionRuntimeAdapter,
  connectionIdForAdapter,
  engineIdForAdapter,
  isAcpConnectionBacked,
  nativeRuntimeConnectionIds,
} from '../../providers/adapter-identity.js';
import type { ProviderAdapterShape } from '../../providers/adapter-shape.js';
import { credentialProfilesRouteAlike } from '../../providers/app-home/credential-profile-env.js';
import type { LegacyCredentialProfileRegistryState } from '../../providers/app-home/credential-profile-registry.js';
import {
  deleteCredentialProfile,
  normalizeCredentialProfileRegistry,
  projectCredentialProfileRegistry,
  setCredentialProfileEnrollment,
  setCredentialProfileEnv,
  setCredentialRecoveryAutomaticPolicy,
  upsertCredentialProfile,
} from '../../providers/app-home/credential-profile-registry.js';
import { clearCliProbes } from '../../providers/auth/shared-cli-probe.js';
import {
  assertEngineAllowedByManagedPolicy,
  managedEngineEnvironmentLocked,
} from '../../security/managed-engine-limits.js';
import { errorMessage } from '../../utils/error-message.js';
import { createLogger } from '../../utils/logger.js';
import { engineSignInAfterRefusal } from '../acp/engine-auth-status.js';
import { builtInAcpEntries, builtInAcpEntryFor } from '../acp/engine-setup.js';
import {
  type EngineProxyRoute,
  engineNeedsProxyFormat,
  engineProxyLaunch,
  proxyFormatRefusal,
  proxyLaunchRefusal,
  proxyProviderEditRefusal,
  resolveEngineProxy,
} from './engine-proxy-routing.js';
import {
  buildFormatEvidence,
  FORMAT_EVIDENCE_FIELD,
  readFormatEvidence,
  settleCredentialRevision,
  stillTheCheckedConfiguration,
  withoutFormatEvidence,
  withoutStationRecords,
} from './provider-format-evidence.js';

type CredentialProfileApplicationSettlement =
  | { kind: 'staged' }
  | { kind: 'adopted' }
  | { kind: 'already-adopted' }
  | { kind: 'rolled-back' }
  | { kind: 'already-rolled-back' }
  | { kind: 'superseded' }
  | { kind: 'unknown' };

import {
  curatedModelIdentityFor,
  modelRouteFamilyFor,
} from '@kontourai/station-contracts/model-inventory';
import {
  createEmbeddingProvider,
  createLLMProvider,
  createVectorDbProvider,
} from '../../providers/connection-factories.js';
import {
  classifyCatalogFailure,
  type SafeModelCatalog,
  safeListModelCatalog,
} from '../../providers/llm/model-catalog.js';
import type {
  ILLMProvider,
  LLMModel,
} from '../../providers/llm/model-provider-types.js';
import { redactProviderIdentifiers } from '../../providers/llm/provider-reason-redaction.js';
import { providerHttpErrorStatus } from '../../providers/registries/catalog-http.js';
import {
  configOps,
  credentialProfileApplication,
  fleetContributionManifestTotal,
  fleetContributionModelCount,
  modelInventoryDiagnosticCount,
  modelInventoryModelCount,
  modelInventoryRefreshDuration,
  modelInventoryRefreshTotal,
  modelInventoryResponseTotal,
} from '../../telemetry/metrics.js';
import {
  awaitSettlementWithin,
  mapWithConcurrency,
  raceWithSignal,
  settleConcurrentWork,
  throwIfAborted,
} from '../../utils/bounded-async.js';
import { prepareManagedAcpWorkspace } from '../acp/managed-acp-workspace.js';
import type { CredentialApplicationHandle } from '../orchestration/credential-application-ledger.js';
import type { CredentialProfileRecoveryAdapter } from '../orchestration/credential-recovery-module.js';
import type { EventStore } from '../orchestration/event-store.js';
import { selectExpiringAllowance } from './allowance-routing-policy.js';
import { createConnectionInspector } from './connection-inspector.js';
import { deriveConnectionReadinessEvidence } from './connection-readiness-evidence.js';
import type {
  ClassifiedConnectionFailure,
  CredentialRecoverySelectionRefusalReason,
} from './connection-recovery-policy.js';
import { selectCredentialRecoveryCandidate } from './connection-recovery-policy.js';
import {
  redactConnectionSecretEchoes,
  withoutCredentialModels,
} from './connection-refusal-redaction.js';
import {
  type ACPConnectionStatus,
  hasRequiredMissing,
  MODEL_CAPABILITY_SET,
  type RuntimeConnectionProjection,
  sanitizeRuntimeConfig,
  toModelConnection,
} from './connection-service-helpers.js';
import {
  type ConnectionSmokeEvidenceStore,
  deriveConnectionSmokeFreshUntil,
  MemoryConnectionSmokeEvidenceStore,
  type StoredConnectionSmokeResult,
} from './connection-smoke-evidence-store.js';
import { keepUnchangedInvalidProgram } from './engine-program.js';
import { projectFleetContributionManifest } from './fleet-contribution-manifest.js';
import type {
  AppConfigLaunchabilitySnapshot,
  AppConfigLaunchabilitySource,
  LaunchabilityRevisionSource,
} from './launchability-revision.js';
import {
  boundLaunchableModelInventory,
  buildLaunchableModelInventory,
  type ModelConnectionInventorySource,
} from './launchable-model-inventory.js';
import {
  assertProviderCheckDestination,
  createProviderCheckFetch,
} from './provider-check-destination.js';
import {
  CATALOG_ABSENT_WORDS,
  CATALOG_EMPTY_WORDS,
  CHAT_NO_RESPONSE_WORDS,
  CHAT_TIMED_OUT_WORDS,
  MODEL_NOT_FOUND_WORDS,
  NO_MODEL_WORDS,
  providerCheckChatChunkWords,
  providerCheckFailureWords,
  providerCheckFlattenedCatalogWords,
} from './provider-check-words.js';
import { detectProviderFormats } from './provider-format-check.js';
import type {
  ProviderLaunchabilitySnapshot,
  ProviderService,
} from './provider-service.js';
import type {
  RuntimeAuthenticationFailure,
  RuntimeAuthHealthMonitor,
} from './runtime-auth-health-monitor.js';

const RUNTIME_AUTH_PREREQUISITE_ID = 'runtime-authentication';
const MODEL_INVENTORY_REFRESH_TIMEOUT_MS = 5000;
const MODEL_INVENTORY_ABORT_SETTLEMENT_MS = 650;
const MODEL_INVENTORY_DISCOVERY_TIMEOUT_MS =
  MODEL_INVENTORY_REFRESH_TIMEOUT_MS - MODEL_INVENTORY_ABORT_SETTLEMENT_MS;
export const MODEL_INVENTORY_STALE_MAX_AGE_MS = 15 * 60 * 1000;
const MODEL_INVENTORY_MAX_CONNECTIONS = 64;
const MODEL_INVENTORY_DISCOVERY_CONCURRENCY = 4;
const MODEL_INVENTORY_DIAGNOSTIC_ID = 'station:model-inventory';

class ObsoleteModelInventoryError extends Error {}

export class ModelSelectionRequiredError extends Error {
  readonly modelOptions: ModelOption[];

  constructor(message: string, modelOptions: ModelOption[] = []) {
    super(message);
    this.name = 'ModelSelectionRequiredError';
    this.modelOptions = modelOptions;
  }
}

/**
 * A save sent a user ACP connection to the generic connection save. Its name,
 * switch and default model are saved through its engine route, so nothing was
 * written.
 */
export class EngineRouteRequiredError extends Error {
  readonly code = 'use_engine_route';

  constructor(name: string) {
    super(
      `${name}'s name, on/off switch and default model are saved through its engine setup, not with this save. Nothing was saved.`,
    );
    this.name = 'EngineRouteRequiredError';
  }
}

/** A create named a model connection id that is already configured. */
export class ConnectionAlreadyExistsError extends Error {
  constructor(id: string) {
    super(
      `Connection '${id}' already exists; update it instead of creating it again.`,
    );
    this.name = 'ConnectionAlreadyExistsError';
  }
}

/** Opaque, in-memory handoff between selection/staging and provider adoption. */
interface CredentialProfileApplicationAttempt {
  connectionId: string;
  attemptId: string;
  candidateProfileRef: string;
  capability: CredentialProfileApplicationCapability;
}

interface AutomaticCredentialProfileStageResult {
  attempt?: CredentialProfileApplicationAttempt;
  refusalReason?: CredentialRecoverySelectionRefusalReason | 'conflict';
}

class InventorySiblingAbort extends Error {
  constructor(cause: unknown) {
    super('Model inventory sibling discovery aborted after a branch failed.', {
      cause,
    });
  }
}

/**
 * How long one read waits for every readiness check together. A check that has
 * not answered by then costs its own row, never the read. An engine's program
 * may take longer (30 seconds); the row then says it was not verified, not
 * that something is wrong.
 */
const CONNECTION_CHECK_TIMEOUT_MS = 12_000;

/** What a runtime inventory read may start; both default to included. */
interface RuntimeConnectionInspectionOptions {
  signal?: AbortSignal;
  /** Overrides `CONNECTION_CHECK_TIMEOUT_MS` for a read with less time. */
  checkTimeoutMs?: number;
  /**
   * `true` ends the engines' models and commands with the checks too, for a
   * read that has to be over in time. An engine that was still busy with them
   * is listed without its own list.
   */
  discoveryEndsWithChecks?: boolean;
  /** Engines checked at once; one that never answers holds its place. */
  concurrency?: number;
  /** Only this engine connection, so that it waits for no other one. */
  only?: string;
  /**
   * `false` reads engines without asking the model connections anything.
   * Station's own engine then reads as having no ready provider.
   */
  includeModelConnections?: boolean;
  includeModelCatalog?: boolean;
  includeCommands?: boolean;
  includePrerequisites?: boolean;
}

function connectionCheckSignal(
  options: Pick<RuntimeConnectionInspectionOptions, 'checkTimeoutMs'> = {},
): AbortSignal {
  return AbortSignal.timeout(
    options.checkTimeoutMs ?? CONNECTION_CHECK_TIMEOUT_MS,
  );
}

/** For a provider asked beside everything else, so that nothing waits. */
const PROVIDER_LIST_LIMIT_MS = 30_000;
const KNOWN_WITHOUT_LIST_MS = 5_000;

function passedItsTest(check: ConnectionCheckEvidence | null | undefined) {
  return check?.status === 'passed' && check.source === 'explicit-test';
}

/** What a provider said when it was last asked. */
export interface ModelProviderAnswer {
  prerequisites?: Prerequisite[];
  modelOptions?: unknown;
  check?: ConnectionCheckEvidence;
  /** Station cannot read what is saved about it. */
  failure?: ConnectionInventoryFailure;
}

interface ModelCatalogCacheEntry {
  fingerprint: string;
  observedAt: string;
  cachedAt: number;
  models: LLMModel[];
}

interface ModelInventoryRefreshGeneration {
  epoch: number;
  sourceRevisions: number[];
  controller: AbortController;
  promise: Promise<LaunchableModelInventory>;
}

/**
 * The public connection an engine identity is registered under, or
 * `undefined` when the registry does not list it. The one mapping both the
 * live inspector and the static engine attribution resolve through.
 */
function publicEngineConnection(
  adapters: readonly ProviderAdapterShape[],
  registry: AgentRegistry | undefined,
  engineIdentity: EngineId,
): { id: EngineConnectionId; engineId: EngineId } | undefined {
  const adapter = adapters.find(
    (candidate) => adapterEngineIdOrUndefined(candidate) === engineIdentity,
  );
  const publicId = engineConnectionId(
    adapter ? connectionIdForAdapter(adapter) : engineIdentity,
  );
  if (
    registry &&
    engineIdentity !== 'station' &&
    !registry.engineConnections.some((connection) => connection.id === publicId)
  ) {
    return undefined;
  }
  return { id: publicId, engineId: engineIdentity };
}

/**
 * An Adapter's engine id, or `undefined` when reading it throws (a plugin
 * Adapter with a broken `metadata` accessor). One such Adapter must not stop
 * its siblings from resolving their own identities.
 */
function adapterEngineIdOrUndefined(
  adapter: ProviderAdapterShape,
): EngineId | undefined {
  try {
    return engineIdForAdapter(adapter);
  } catch {
    return undefined;
  }
}

const logger = createLogger({ name: 'connection-service' });

/** An Adapter's `provider` key for a log line, never throwing. */
function adapterProviderLabel(adapter: ProviderAdapterShape): string {
  try {
    return String(adapter.provider);
  } catch {
    return 'unknown';
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => [key, canonicalize(entry)]),
  );
}

/**
 * What a launch's check of an engine's route was asked of: the provider as the
 * person set it. The first check may give a provider that had none its
 * credential revision, which is not a change to it.
 */
function routeCheckKey(
  engine: string,
  connection: ProviderConnectionConfig,
): string {
  return `${engine}|${connection.id}|${connectionFingerprint({
    ...connection,
    config: withoutStationRecords(connection.config),
  })}`;
}

/** Waits for `work`, but no longer than `signal` allows; `work` runs on. */
async function settleWithin(
  work: Promise<void>,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!signal) return work;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<void>((resolve) => {
    onAbort = () => resolve();
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    await Promise.race([work, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function connectionFingerprint(connection: ProviderConnectionConfig): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        canonicalize({
          type: connection.type,
          enabled: connection.enabled,
          capabilities: [...connection.capabilities].sort(),
          // What a format check saw is a record about the configuration, not
          // part of it: keeping it would retire every receipt at each check.
          config: withoutFormatEvidence(connection.config),
        }),
      ),
    )
    .digest('hex');
}

/**
 * An address the person named as Anthropic-format, as the Anthropic adapter is
 * given it: Claude Code adds `/v1/messages` to the address without `/v1`, and
 * the adapter adds `/v1/models` the same way.
 */
function anthropicCheckCandidate(
  candidate: ProviderConnectionConfig,
): ProviderConnectionConfig {
  const text = (value: unknown) =>
    typeof value === 'string' ? value.trim() : '';
  return {
    ...candidate,
    type: 'anthropic',
    config: {
      apiKey: text(candidate.config.apiKey),
      baseUrl: text(candidate.config.baseUrl)
        .replace(/\/+$/, '')
        .replace(/\/v1$/, ''),
      ...(text(candidate.config.defaultModel)
        ? { defaultModel: text(candidate.config.defaultModel) }
        : {}),
    },
  };
}

function connectionSmokeFingerprint(connection: ConnectionConfig): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        canonicalize({
          id: connection.id,
          kind: connection.kind,
          type: connection.type,
          enabled: connection.enabled,
          capabilities: [...connection.capabilities].sort(),
          config: withoutFormatEvidence(connection.config),
        }),
      ),
    )
    .digest('hex');
}

function externalEngineRegistryBinding(
  connection: ConnectionConfig,
  adapters: readonly ProviderAdapterShape[],
): { id: EngineConnectionId; settingsId: string } | null {
  if (connection.kind !== 'agent') return null;
  if (connection.config?.engineId === 'station') return null;
  if (
    connection.type === 'acp' &&
    isAcpFamilyEngine(connection.config?.engineId as string | undefined)
  ) {
    return {
      id: engineConnectionId(connection.id),
      settingsId: connection.id,
    };
  }
  const adapter = adapters.find(
    (candidate) => engineIdForAdapter(candidate) === connection.type,
  );
  return adapter
    ? {
        id: connectionIdForAdapter(adapter),
        settingsId: engineIdForAdapter(adapter),
      }
    : null;
}

function valueFingerprint(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(value)))
    .digest('hex');
}

function configuredModelsFor(connection: ProviderConnectionConfig): LLMModel[] {
  const defaultModel = connection.config.defaultModel;
  if (typeof defaultModel !== 'string' || defaultModel.trim().length === 0) {
    return [];
  }
  const id = defaultModel.trim();
  return [{ id, name: id }];
}

function staleInventorySnapshot(
  snapshot: LaunchableModelInventory,
): LaunchableModelInventory {
  const diagnostics = [
    ...snapshot.diagnostics,
    {
      connectionId: MODEL_INVENTORY_DIAGNOSTIC_ID,
      code: 'refresh-unavailable' as const,
      message:
        'Station is serving the last successful inventory because refresh is unavailable.',
    },
  ];
  const uniqueDiagnostics = [
    ...new Map(
      diagnostics.map((item) => [
        `${item.connectionId}\u0000${item.code}\u0000${item.message}`,
        item,
      ]),
    ).values(),
  ].sort(
    (left, right) =>
      (left.connectionId < right.connectionId
        ? -1
        : left.connectionId > right.connectionId
          ? 1
          : 0) ||
      (left.code < right.code ? -1 : left.code > right.code ? 1 : 0) ||
      (left.message < right.message
        ? -1
        : left.message > right.message
          ? 1
          : 0),
  );
  return boundLaunchableModelInventory({
    ...snapshot,
    models: snapshot.models.map((model) => ({
      ...model,
      availability: 'stale',
      freshness: model.freshness === 'live' ? 'cached' : model.freshness,
    })),
    diagnostics: uniqueDiagnostics,
  });
}

async function withinInventoryDeadline<T>(
  operation: () => Promise<T>,
  controller: AbortController,
  startedAt: number,
): Promise<T> {
  const pending = Promise.resolve().then(operation);
  const timer = setTimeout(
    () => controller.abort(new Error('Model inventory refresh timed out.')),
    MODEL_INVENTORY_DISCOVERY_TIMEOUT_MS,
  );
  try {
    const result = await raceWithSignal(pending, controller.signal);
    if (Date.now() - startedAt > MODEL_INVENTORY_REFRESH_TIMEOUT_MS) {
      controller.abort(new Error('Model inventory refresh timed out.'));
      throw controller.signal.reason;
    }
    return result;
  } catch (error) {
    if (!controller.signal.aborted) {
      controller.abort(new InventorySiblingAbort(error));
    }
    await awaitSettlementWithin(pending, MODEL_INVENTORY_ABORT_SETTLEMENT_MS);
    if (controller.signal.reason instanceof InventorySiblingAbort) {
      throw controller.signal.reason.cause;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export interface ConnectionSmokeRunInput {
  connectionId: string;
  provider: EngineId;
  modelId?: string;
  cwd: string;
  metadata?: Record<string, unknown>;
  /** Server-only profile selector; never copied into smoke metadata/events. */
  credentialProfileRef?: string;
  /** Turn deadline; orchestration adds one separately bounded cleanup grace. */
  timeoutMs: number;
}

export type ConnectionSmokeRunResult =
  | { ok: true; durationMs: number; model?: string }
  | {
      ok: false;
      durationMs: number;
      reasonCode: ConnectionSmokeFailureReason;
      reason: string;
      action: string;
      model?: string;
    };

export type ConnectionSmokeRunner = (
  input: ConnectionSmokeRunInput,
) => Promise<ConnectionSmokeRunResult>;

function applyRuntimeAuthenticationFailure<
  T extends RuntimeConnectionProjection,
>(runtime: T, failure: RuntimeAuthenticationFailure): T {
  const provider = runtime.config.provider as EngineId | undefined;
  const providerLabel =
    typeof runtime.config.providerLabel === 'string'
      ? runtime.config.providerLabel
      : runtime.name;
  const readinessReason =
    typeof runtime.config.proxyConnectionId === 'string'
      ? 'The last request could not sign in through this proxy. Check the address and key in Providers, then run Check connection on this engine to prove recovery.'
      : `${providerLabel}'s sign-in has expired. Sign in again to use it.`;
  return {
    ...runtime,
    status: 'missing_prerequisites',
    lastCheckedAt: failure.observedAt,
    config: {
      ...runtime.config,
      readinessState: 'missing_prerequisites',
      readinessReason,
      ...(typeof runtime.config.proxyConnectionId === 'string'
        ? {}
        : { signInRefused: true }),
    },
    prerequisites: [
      ...runtime.prerequisites.filter(
        (prerequisite) => prerequisite.id !== RUNTIME_AUTH_PREREQUISITE_ID,
      ),
      {
        id: RUNTIME_AUTH_PREREQUISITE_ID,
        name: `${providerLabel} authentication`,
        description: readinessReason,
        status: 'missing',
        category: 'required',
      },
    ],
    capabilityInventory: runtime.capabilityInventory
      ? {
          ...runtime.capabilityInventory,
          providerId: provider ?? runtime.capabilityInventory.providerId,
          status: 'warning',
          authStatus: 'unauthenticated',
          checkedAt: failure.observedAt,
          message: readinessReason,
        }
      : undefined,
  };
}

/** An explicit chat probe is bounded; it never blocks a listing. */
const CHAT_PROBE_TIMEOUT_MS = 15_000;

/** The whole of one check before a save: the catalogue and the test message. */
const CHECK_BEFORE_SAVE_DEADLINE_MS = 30_000;
/** How long a proxy's yes for an engine is taken again without asking. */
const RECENT_ROUTE_ANSWER_MS = 10_000;
/**
 * The whole route guard, every engine in a write together, is held to this: it
 * runs while the config queue is held, so nothing behind it waits longer.
 */
const ROUTE_GUARD_DEADLINE_MS = 20_000;
/** At most this many launch checks of routes are remembered at once. */
const LAUNCH_CHECKS_LIMIT = 32;
/** A launch asks again once when its provider changed under the first check. */
const LAUNCH_CHECK_ATTEMPTS = 2;
/** How long a check before a save is remembered for the save that follows it. */
const PRE_SAVE_FORMATS_MS = 15 * 60_000;
/** At most this many unsaved checks are remembered at once. */
const PRE_SAVE_FORMATS_LIMIT = 16;

/** What a check's answer carries of the provider's catalogue. */
const PRE_SAVE_MODEL_LIMIT = 50;
const PRE_SAVE_TEXT_LIMIT = 120;

/**
 * How a provider's own answer about its catalogue becomes a check receipt.
 * One table, read by discovery and by the explicit test, so the two cannot
 * classify the same failure differently.
 */
/**
 * What the chat probe saw, in the provider's own terms.
 *
 * The status is read off the failure structurally
 * (`LLMStreamChunk.errorStatus`, or the thrown error's own field), never
 * matched out of the message — see `providerHttpErrorStatus`. A failure
 * carrying no status keeps the provider's message unchanged rather than being
 * sorted into a class Station cannot actually tell it belongs to.
 */
function describeChatProbeFailure(
  message: string | undefined,
  status: number | undefined,
): string {
  const detail = message?.trim() || 'The provider rejected the chat request.';
  if (status === 401 || status === 403) {
    return `The provider refused a minimal chat request with these credentials (HTTP ${status}). ${detail}`;
  }
  if (status === 404) {
    // The model id is deliberately NOT quoted here: every configured string
    // is redacted out of a surfaced reason (see
    // `connection-refusal-redaction.ts`), so naming it would print
    // "[redacted]" where the useful word should be.
    return `${MODEL_NOT_FOUND_WORDS} ${detail}`;
  }
  return detail;
}

const MODEL_CHECK_STATUS_BY_REASON_KIND: Record<
  'refused' | 'no-catalog' | 'unreachable',
  ModelCheckStatus
> = {
  refused: 'failed',
  'no-catalog': 'catalog-unavailable',
  unreachable: 'unreachable',
};

type ModelCheckStatus = Exclude<
  ConnectionCheckEvidence['status'],
  'not-checked'
>;

/**
 * A provider's catalogue is its own text, and a hostile or careless one can put
 * the key it was sent into a model id or name. The saved record, the save
 * response, a re-read and the inventory all project those entries, so an entry
 * that carries this connection's credential is dropped before any of them sees
 * it. Every other entry, and the catalogue's own source and flags, are kept.
 */
function withoutCredentialEntries(
  catalog: SafeModelCatalog,
  connection: ProviderConnectionConfig,
): FilteredModelCatalog {
  const models = withoutCredentialModels(catalog.models, connection.config);
  if (models.length === catalog.models.length) return catalog;
  // A live list that the filter emptied is not an empty catalogue: the
  // provider did list models, and Station hid them all.
  return {
    ...catalog,
    models,
    ...(models.length === 0 ? { listHiddenByFilter: true as const } : {}),
  };
}

/** A catalogue after its credential entries were dropped. */
type FilteredModelCatalog = SafeModelCatalog & {
  /** Every model the provider listed carried the key, so none are shown. */
  listHiddenByFilter?: true;
};

/**
 * What a person reads when the provider listed models and every one repeated
 * the key. It is not "the provider lists no models", and it says what to do.
 */
const MODEL_LIST_HIDDEN_REASON =
  "The provider's model list repeated the key, so Station hid it. Enter a default model to finish.";

type ModelCheckOutcome = {
  status: ModelCheckStatus;
  /** Redacted transport detail for local diagnostics only. */
  diagnostic?: string;
  /** Only fixed sentences may enter responses or check receipts. */
  publicReason?: string;
  /** The models a live catalogue listed, when the check read one. */
  models?: Array<{ id: string; name: string }>;
  /** Whether the one-token chat request ran and how it came out. */
  testMessage?: 'sent' | 'failed';
  /**
   * `catalog-unavailable` only: the connection already NAMES a model and the
   * one-token chat request still gave nothing to judge (it timed out, was
   * aborted, or finished empty). That is a probe that did not finish, not a
   * missing model, so it must not tell anyone to add one.
   */
  chatProbeIncomplete?: true;
};

/** One bound check receipt: what a real request with this exact config saw. */
interface ModelCheckObservation {
  configurationFingerprint: string;
  checkedAt: string;
  status: ModelCheckStatus;
  reason?: string;
  source: 'explicit-test' | 'catalog-discovery';
  /**
   * `unreachable` only — how long Station has been unable to reach this
   * endpoint, and whether it had ever reached it before (station RT-06 delta2
   * review M1).
   *
   * Discovery runs on every listing, so one DNS failure, connection reset or
   * momentary provider outage used to overwrite an explicit pass with a
   * durable refusal and drop an otherwise healthy connection out of every
   * recommendation. These three fields are what turn "one listing missed" into
   * "this connection is down": a run that follows a pass is tolerated for
   * `CONNECTION_UNREACHABLE_GRACE_OBSERVATIONS` consecutive observations or
   * `CONNECTION_UNREACHABLE_GRACE_MS`, whichever comes first. With no prior
   * pass there is nothing to protect and nothing to wait for.
   */
  unreachable?: { since: string; consecutive: number; afterPass: boolean };
}

export class ConnectionService {
  private smokeRunner: ConnectionSmokeRunner | null = null;
  /**
   * What a check before a save saw of the formats an address answers, for the
   * short while between that check and the save it leads to. Kept in this
   * process only, under a digest of the address, the named format and the key
   * that were checked, so a save keeps exactly what its own check observed and
   * a client cannot claim answers it never got. The digest is never stored.
   */
  private readonly preSaveFormats = new Map<
    string,
    {
      checkedAt: string;
      expiresAt: number;
      formats: Record<ProviderApiFormat, ProviderFormatAnswer>;
    }
  >();
  private readonly modelCatalogCache = new Map<
    string,
    ModelCatalogCacheEntry
  >();
  /**
   * What the last explicit `Test Connection` observed, per model connection.
   *
   * Live-process only, deliberately: this is a cheap non-billable probe whose
   * whole value is being current, and a receipt that survived a restart would
   * be vouching for a provider nobody has asked since. It is bound to the
   * configuration it observed so a key edit retires it (RT-06).
   */
  private readonly modelCheckObservations = new Map<
    string,
    ModelCheckObservation
  >();
  /** Checks a person asked for; a listing of the models is not one. */
  private readonly testedModelConnections = new Map<string, string>();
  private modelInventoryEpoch = 0;
  private modelInventorySnapshot: LaunchableModelInventory | null = null;
  private modelInventoryRefresh: ModelInventoryRefreshGeneration | null = null;
  private readonly appConfigLaunchabilitySource: AppConfigLaunchabilitySource | null;
  private readonly launchabilityUnsubscribes: Array<() => void> = [];
  /** Live conveniences only; restart opens the same durable ledger row. */
  private readonly credentialApplicationClaims = new Map<
    string,
    CredentialApplicationClaim
  >();
  private readonly credentialApplicationLegacyImports = new Map<
    string,
    Promise<boolean>
  >();
  /** Serializes stage/delete in this Module; SQLite remains the cross-process truth. */
  private readonly credentialApplicationWork = new Map<string, Promise<void>>();
  private disposed = false;
  private readonly endsWithThis: Array<() => void> = [];

  createCredentialProfileRecoveryAdapter(
    resolveConnectionId: (provider: string) => string | undefined,
  ): CredentialProfileRecoveryAdapter {
    return {
      listContinueOnProfiles: async (provider) => {
        const connectionId = resolveConnectionId(provider);
        return connectionId
          ? this.listUsageLimitContinueOnProfiles(connectionId)
          : [];
      },
      stage: async ({
        provider,
        failure,
        recoveryFingerprint,
        consentedProfileRef,
      }) => {
        const connectionId = resolveConnectionId(provider);
        if (!connectionId) return { kind: 'unavailable' };
        try {
          const rawAttempt =
            await this.stageAutomaticCredentialProfileApplication(
              connectionId,
              failure,
              recoveryFingerprint as ReturnType<typeof randomUUID>,
              consentedProfileRef,
            );
          const attempt = rawAttempt
            ? Object.freeze({
                candidateProfileRef: rawAttempt.candidateProfileRef,
                capability: rawAttempt.capability,
                commit: () =>
                  this.settleCredentialProfileApplication(
                    rawAttempt.connectionId,
                    rawAttempt.attemptId,
                    'commit',
                  ),
                rollback: () =>
                  this.settleCredentialProfileApplication(
                    rawAttempt.connectionId,
                    rawAttempt.attemptId,
                    'rollback',
                  ),
                inspect: (action: 'commit' | 'rollback') =>
                  this.inspectCredentialProfileApplication(
                    rawAttempt.connectionId,
                    rawAttempt.attemptId,
                    action,
                  ),
                acknowledge: () =>
                  this.acknowledgeCredentialProfileApplication(
                    rawAttempt.connectionId,
                    rawAttempt.attemptId,
                  ),
              })
            : undefined;
          return attempt
            ? { kind: 'staged', attempt }
            : { kind: 'unavailable' };
        } catch {
          return { kind: 'indeterminate' };
        }
      },
      inspectStartup: ({ provider, application, action }) => {
        const connectionId = resolveConnectionId(provider);
        return connectionId
          ? this.inspectCredentialApplicationHandle(
              connectionId,
              application,
              action,
            )
          : Promise.resolve({ kind: 'indeterminate' as const });
      },
      settleStartup: ({ provider, application, action }) => {
        const connectionId = resolveConnectionId(provider);
        return connectionId
          ? this.settleCredentialApplicationHandle(
              connectionId,
              application,
              action,
            )
          : Promise.resolve({ kind: 'indeterminate' as const });
      },
      acknowledgeStartup: ({ provider, application }) => {
        const connectionId = resolveConnectionId(provider);
        return connectionId
          ? this.acknowledgeCredentialApplicationHandle(
              connectionId,
              application,
            )
          : Promise.resolve({ kind: 'unavailable' as const });
      },
    };
  }

  constructor(
    private readonly providerService: Pick<
      ProviderService,
      | 'listProviderConnections'
      | 'saveProviderConnection'
      | 'updateProviderConnection'
      | 'deleteProviderConnection'
      | 'checkHealth'
    > &
      Partial<
        Pick<
          ProviderService,
          'captureLaunchabilitySnapshot' | 'getLaunchabilityRevision'
        >
      >,
    private readonly getProviderAdapters: () => ProviderAdapterShape[],
    private readonly getACPConnections: () => Promise<ACPConnectionConfig[]>,
    private readonly getACPStatus: () => {
      connections?: ACPConnectionStatus[];
    },
    private readonly getAppConfig: () => Promise<AppConfig>,
    private readonly updateAppConfig: (
      updates: Partial<AppConfig>,
    ) => Promise<AppConfig>,
    /** Private durable protocol; deliberately not derived from AppConfig. */
    private readonly credentialApplicationLedger: CredentialApplicationFactory,
    private readonly runtimeAuthHealth?: Pick<
      RuntimeAuthHealthMonitor,
      'getFailure'
    > &
      Partial<
        Pick<
          RuntimeAuthHealthMonitor,
          | 'chatSignInWorkingSince'
          | 'dispose'
          | 'knows'
          | 'noteSignedInAgain'
          | 'signInWorkingSince'
        >
      >,
    private readonly smokeEvidenceStore: ConnectionSmokeEvidenceStore = new MemoryConnectionSmokeEvidenceStore(),
    private readonly launchabilityRevisionSources: LaunchabilityRevisionSource[] = [],
    private readonly mutateAppConfig?: (
      mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
    ) => Promise<AppConfig>,
    /**
     * Identity authority is deliberately separate from provider/ACP config.
     * A config write that has not completed this registry step is an orphan:
     * retained for retry, but never projected as a connection or default.
     */
    private readonly agentRegistry?: {
      load: () => Promise<AgentRegistry>;
      register: (id: EngineConnectionId) => Promise<AgentRegistry>;
      unregister: (id: EngineConnectionId) => Promise<AgentRegistry>;
      /**
       * Writes a native engine's settings and registers it in one registry
       * state (#5832): an identity registered under another source, or one
       * that can never be registered, is refused before `writeSettings`
       * runs, and nothing after it can refuse. An identity already
       * registered natively only has its settings written. A registry
       * without it (a test composition) reads, writes and registers in three
       * steps.
       */
      saveNative?: (
        id: EngineConnectionId,
        writeSettings: () => Promise<void>,
      ) => Promise<unknown>;
      /**
       * Refuses an identity that can never be registered (a retired id, an
       * Agent that owns it) without writing. Run before settings are saved.
       */
      assertRegistrable?: (id: EngineConnectionId) => Promise<void>;
    },
  ) {
    this.appConfigLaunchabilitySource =
      this.launchabilityRevisionSources.find(
        (source): source is AppConfigLaunchabilitySource =>
          typeof (source as Partial<AppConfigLaunchabilitySource>)
            .captureAppConfigLaunchabilitySnapshot === 'function',
      ) ?? null;
    for (const source of this.launchabilityRevisionSources) {
      this.launchabilityUnsubscribes.push(
        source.onLaunchabilityChange(() => this.invalidateModelInventory()),
      );
    }
  }

  /** For what is kept about these connections elsewhere, to end with them. */
  endWith(end: () => void): void {
    if (this.disposed) end();
    else this.endsWithThis.push(end);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const end of this.endsWithThis.splice(0)) end();
    for (const unsubscribe of this.launchabilityUnsubscribes.splice(0)) {
      unsubscribe();
    }
    this.invalidateModelInventory();
    // Runtime bootstrap constructs this monitor for this service; retain its
    // subscription/timers only for this ConnectionService lifetime.
    this.runtimeAuthHealth?.dispose?.();
  }

  /**
   * The engine refused a message on this account for its sign-in, and nobody
   * signed in through Station since. Its own status can't tell: Claude Code
   * says "signed in" with a login that has expired.
   */
  signInRefusal(engine: EngineId, accountRef?: string | null) {
    const failure = this.runtimeAuthHealth?.getFailure(engine, accountRef);
    return failure && !failure.signedInAgainAt ? failure : null;
  }

  /**
   * Which saved account an engine runs on, by connection; read only where it
   * matters here. Never shown: it tells an answer about one account from one
   * about another.
   */
  async accountsInUse(
    runtimes: readonly { id: string; config: Record<string, unknown> }[],
  ): Promise<ReadonlyMap<string, string | undefined>> {
    const known = runtimes.filter(
      ({ config }) =>
        typeof config.provider === 'string' &&
        this.runtimeAuthHealth?.knows?.(config.provider),
    );
    return new Map(
      await Promise.all(
        known.map(
          async ({ id }) =>
            [
              id,
              (await this.readCredentialRecoveryState(id)).activeProfileRef,
            ] as const,
        ),
      ),
    );
  }

  /** Since when the sign-in a chat runs on works again after a refusal. */
  chatSignInWorkingSince(chat: { provider: EngineId; threadId: string }) {
    return this.runtimeAuthHealth?.chatSignInWorkingSince?.(chat);
  }

  /** A sign-in Station ran for this account ended well. */
  noteSignedInAgain(engine: EngineId, accountRef?: string | null): void {
    this.runtimeAuthHealth?.noteSignedInAgain?.(engine, accountRef);
  }

  setSmokeRunner(runner: ConnectionSmokeRunner): void {
    this.smokeRunner = runner;
  }

  /**
   * Where a one-turn smoke runs: a private probe workspace under the Station
   * home, never the server's own working directory (#4380). The server runs
   * from its code root, which for an installed archive is a read-only version
   * directory; an engine sandbox started there creates `.git`/`.agents`
   * placeholders in it, and an empty `.git` used to make the next `start`
   * treat the signed archive as a source checkout.
   */
  private smokeWorkingDirectory(connectionId: string): Promise<string> {
    return prepareManagedAcpWorkspace({ kind: 'probe', connectionId });
  }

  /**
   * Fold one automatic catalogue fetch into the same bound check receipt an
   * explicit Test Connection writes — as one of THREE answers, not two
   * (station RT-06 delta review H1).
   *
   * - `passed`: a live, non-empty catalogue. The provider answered with
   *   usable models.
   * - `catalog-unavailable`: the endpoint is reachable but has no usable
   *   catalogue — a 404/405/501 on the catalogue route, a body that is not a
   *   catalogue, or a live but EMPTY list. Plenty of OpenAI-compatible
   *   servers serve chat and no `/models`; recording that as a refusal
   *   marked a working connection permanently broken, and recording an empty
   *   list as a pass claimed "Ready to use in chats and agents" off a
   *   response that established no model and no chat endpoint.
   * - `failed`: the provider refused these settings, or could not be reached.
   *
   * Everything else (a timeout, an abort, a fall back to configured
   * selectors with no provider answer, or no provider implementation at all)
   * is Station giving up, and must leave whatever was previously observed
   * alone rather than manufacture a refusal for a slow but healthy provider.
   */
  private recordModelCatalogDiscovery(
    connection: ProviderConnectionConfig,
    discovered: FilteredModelCatalog,
    provider: ILLMProvider | null,
  ): void {
    if (!provider) return;
    const checkedAt = new Date().toISOString();
    const configurationFingerprint = connectionFingerprint(connection);
    if (discovered.source === 'live') {
      this.recordModelCheck(connection.id, {
        configurationFingerprint,
        checkedAt,
        status: discovered.models.length > 0 ? 'passed' : 'catalog-unavailable',
        ...(discovered.models.length > 0
          ? {}
          : {
              // A list the filter emptied is never the provider's empty list.
              reason: discovered.listHiddenByFilter
                ? MODEL_LIST_HIDDEN_REASON
                : 'The provider answered with an empty model catalog, which proves it is reachable but not that it can chat.',
            }),
        source: 'catalog-discovery',
      });
      return;
    }
    if (!discovered.reason || !discovered.reasonKind) return;
    this.recordModelCheck(connection.id, {
      configurationFingerprint,
      checkedAt,
      status: MODEL_CHECK_STATUS_BY_REASON_KIND[discovered.reasonKind],
      reason:
        connectionUnusableReason(connection) ??
        providerCheckFlattenedCatalogWords(
          discovered.reasonKind,
          discovered.reason,
        ),
      source: 'catalog-discovery',
    });
  }

  /** When a person last checked this model connection, in this run. */
  testedAt(connectionId: string): string | undefined {
    return this.testedModelConnections.get(connectionId);
  }

  /**
   * Write a check receipt, unless a stronger standing one already says more.
   *
   * `catalog-unavailable` from discovery is the weakest observation there is:
   * "this endpoint has no model catalogue" says nothing new about a
   * connection an explicit Test Connection has already driven end to end, and
   * letting the next listing overwrite that pass is what made an earned
   * "Ready" un-earnable for a catalogue-less endpoint. A refusal or a live
   * catalogue is always news and always records; an explicit test always
   * records, because the operator just asked for it.
   *
   * Delta2 review H1 (widened): this holds for an explicit REFUSAL too, and
   * for exactly the same reason. An explicit test that reached the chat route
   * and was turned away is a stronger, later observation than "this endpoint
   * publishes no catalogue"; letting the next listing replace it with
   * `catalog-unavailable` silently un-gated a connection the provider had
   * just refused — the inverse of the false pass this exception was written
   * to prevent.
   */
  private recordModelCheck(
    connectionId: string,
    observation: ModelCheckObservation,
  ): void {
    const existing = this.modelCheckObservations.get(connectionId);
    const supersedable =
      observation.source === 'catalog-discovery' &&
      observation.status === 'catalog-unavailable' &&
      existing?.configurationFingerprint ===
        observation.configurationFingerprint &&
      existing.source === 'explicit-test' &&
      (existing.status === 'passed' || existing.status === 'failed');
    if (supersedable) return;
    this.modelCheckObservations.set(
      connectionId,
      this.withUnreachableRun(observation, existing),
    );
  }

  /**
   * Carry an unreachable run forward across observations of the SAME
   * configuration, so "how long has this been unreachable" is a fact about
   * the endpoint rather than about the last request.
   */
  private withUnreachableRun(
    observation: ModelCheckObservation,
    existing: ModelCheckObservation | undefined,
  ): ModelCheckObservation {
    if (observation.status !== 'unreachable') return observation;
    const prior =
      existing?.configurationFingerprint ===
      observation.configurationFingerprint
        ? existing
        : undefined;
    const priorRun =
      prior?.status === 'unreachable' ? prior.unreachable : undefined;
    return {
      ...observation,
      unreachable: {
        since: priorRun?.since ?? observation.checkedAt,
        consecutive: (priorRun?.consecutive ?? 0) + 1,
        // A run that began by replacing a pass keeps that provenance for as
        // long as it lasts; an edit to the connection retires the receipt
        // (different fingerprint) and starts a new run with no protection.
        afterPass: priorRun?.afterPass ?? prior?.status === 'passed',
      },
    };
  }

  /**
   * Project one recorded observation into the public check evidence — the
   * single place `retrying` is computed. Every consumer (the readiness
   * evidence, the recommendation gate, the provider card) then reads the ONE
   * shared predicate `connectionCheckGatesReadiness` rather than re-deriving
   * a grace window of its own.
   */
  private checkEvidenceFor(
    connectionId: string,
    configurationFingerprint: string,
    now = Date.now(),
    config: Record<string, unknown> = {},
  ): ConnectionCheckEvidence {
    const recorded = this.modelCheckObservations.get(connectionId);
    // The formats are the stored answers, and only while they still describe
    // this configuration: an edit to the address, the named format or the key
    // has already retired them.
    const seen = readFormatEvidence(config);
    const formats = seen
      ? { formats: seen.formats, formatsCheckedAt: seen.checkedAt }
      : {};
    if (recorded?.configurationFingerprint !== configurationFingerprint) {
      return { status: 'not-checked', ...formats };
    }
    return {
      status: recorded.status,
      ...formats,
      checkedAt: recorded.checkedAt,
      ...(recorded.reason ? { reason: recorded.reason } : {}),
      source: recorded.source,
      ...(recorded.status === 'unreachable'
        ? { retrying: this.unreachableIsRetrying(recorded, now) }
        : {}),
    };
  }

  private unreachableIsRetrying(
    observation: ModelCheckObservation,
    now: number,
  ): boolean {
    const run = observation.unreachable;
    if (!run?.afterPass) return false;
    if (run.consecutive >= CONNECTION_UNREACHABLE_GRACE_OBSERVATIONS) {
      return false;
    }
    const since = Date.parse(run.since);
    if (Number.isNaN(since)) return false;
    return now - since < CONNECTION_UNREACHABLE_GRACE_MS;
  }

  private resolveModelCatalog(
    connection: ProviderConnectionConfig,
    catalog: SafeModelCatalog,
    epoch: number,
  ): { catalog: SafeModelCatalog; observedAt: string | null } {
    const fingerprint = connectionFingerprint(connection);
    const cached = this.modelCatalogCache.get(connection.id);
    if (cached && cached.fingerprint !== fingerprint) {
      this.modelCatalogCache.delete(connection.id);
    }

    if (catalog.source === 'live') {
      const observedAt = new Date().toISOString();
      if (
        epoch === this.modelInventoryEpoch &&
        catalog.models.length > 0 &&
        !catalog.truncated
      ) {
        this.modelCatalogCache.set(connection.id, {
          fingerprint,
          observedAt,
          cachedAt: Date.now(),
          models: catalog.models,
        });
      } else if (epoch === this.modelInventoryEpoch) {
        this.modelCatalogCache.delete(connection.id);
      }
      return { catalog, observedAt };
    }

    if (
      (catalog.source === 'configured' || catalog.source === 'built-in') &&
      catalog.models.length > 0
    ) {
      return { catalog, observedAt: new Date().toISOString() };
    }

    const matchingCache = this.modelCatalogCache.get(connection.id);
    if (
      matchingCache?.fingerprint === fingerprint &&
      Date.now() - matchingCache.cachedAt <= MODEL_INVENTORY_STALE_MAX_AGE_MS
    ) {
      return {
        catalog: { source: 'cached', models: matchingCache.models },
        observedAt: matchingCache.observedAt,
      };
    }
    if (matchingCache) this.modelCatalogCache.delete(connection.id);
    return { catalog, observedAt: null };
  }

  private invalidateModelInventory(): void {
    this.modelInventoryEpoch += 1;
    this.modelInventoryRefresh?.controller.abort(
      new Error('Model inventory configuration changed.'),
    );
    this.modelInventoryRefresh = null;
    this.modelInventorySnapshot = null;
    this.modelCatalogCache.clear();
  }

  private captureLaunchabilityRevisions(): number[] {
    return this.launchabilityRevisionSources.map((source) =>
      source.getLaunchabilityRevision(),
    );
  }

  private revisionsAreCurrent(revisions: number[]): boolean {
    return this.launchabilityRevisionSources.every(
      (source, index) => source.getLaunchabilityRevision() === revisions[index],
    );
  }

  private providerSnapshotIsCurrent(
    snapshot: ProviderLaunchabilitySnapshot | null,
  ): boolean {
    return (
      snapshot === null ||
      this.providerService.getLaunchabilityRevision === undefined ||
      this.providerService.getLaunchabilityRevision() === snapshot.revision
    );
  }

  private appConfigSnapshotIsCurrent(
    snapshot: AppConfigLaunchabilitySnapshot | null,
  ): boolean {
    return (
      snapshot === null ||
      this.appConfigLaunchabilitySource === null ||
      this.appConfigLaunchabilitySource.getLaunchabilityRevision() ===
        snapshot.revision
    );
  }

  private invalidateUnobservedMutation(): void {
    // Its program, address or sign-in may be another one now.
    clearCliProbes();
    if (this.launchabilityRevisionSources.length === 0) {
      this.invalidateModelInventory();
    }
  }

  private readonly ordinaryObservations = new WeakMap<
    ProviderAdapterShape,
    Map<string, Set<{ signal: AbortSignal }>>
  >();

  private async observeOrdinaryAdapter<T>(
    adapter: ProviderAdapterShape,
    key: string,
    signal: AbortSignal,
    observe: () => Promise<T>,
  ): Promise<T> {
    throwIfAborted(signal);
    let observations = this.ordinaryObservations.get(adapter);
    if (!observations) {
      observations = new Map();
      this.ordinaryObservations.set(adapter, observations);
    }
    const inFlight =
      observations.get(key) ?? new Set<{ signal: AbortSignal }>();
    // An abandoned observation remains owned until the adapter settles.
    if ([...inFlight].some((owner) => owner.signal.aborted)) {
      throw new Error('A previous engine observation is still settling.');
    }
    const owner = { signal };
    inFlight.add(owner);
    observations.set(key, inFlight);
    try {
      return await observe();
    } finally {
      inFlight.delete(owner);
      if (inFlight.size === 0) observations.delete(key);
    }
  }

  async listConnections(
    options: RuntimeConnectionInspectionOptions = {},
  ): Promise<ConnectionConfig[]> {
    return (await this.listConnectionsWithFailures(options)).connections;
  }

  /** Every connection that could be read, and the model rows that could not. */
  private async listConnectionsWithFailures(
    options: RuntimeConnectionInspectionOptions = {},
  ): Promise<{
    connections: ConnectionConfig[];
    failures: ConnectionInventoryFailure[];
  }> {
    const checkSignal = connectionCheckSignal(options);
    const discoveryPromise = this.discoverModelConnections({
      signal: options.signal,
      checkSignal,
      includePrerequisites: options.includePrerequisites,
    });
    const modelsPromise = discoveryPromise.then((discovery) =>
      discovery.sources.map((item) => item.connection),
    );
    const [discovery, models, runtimes] = await Promise.all([
      discoveryPromise,
      modelsPromise,
      this.listRuntimeConnectionsForModels(modelsPromise, {
        ...options,
        checkSignal,
        boundAdapterObservations: true,
      }),
    ]);
    return {
      connections: [...models, ...runtimes],
      failures: discovery.failures,
    };
  }

  /**
   * The MODEL INVENTORY: the connections that can serve an LLM, plus the ones
   * that could not be read.
   *
   * archive#3747: this used to return every provider connection, vector stores
   * included, and left each consumer to re-derive `capabilities.includes('llm')`
   * for itself. The name is the contract now — `isLlmModelConnection` is the
   * one place that decides membership, and a vector store is read through
   * `listConnections()` (the full projection the Knowledge section already
   * uses), not through an inventory that says "models".
   *
   * archive#3748: `failures` travels with the rows so a caller can never mistake
   * "could not read this" for "you have none of these".
   */
  async listModelConnectionInventory(
    signal?: AbortSignal,
    checkSignal?: AbortSignal,
  ): Promise<{
    connections: ConnectionConfig[];
    failures: ConnectionInventoryFailure[];
  }> {
    const discovery = await this.discoverModelConnections({
      signal,
      checkSignal,
    });
    return {
      connections: discovery.sources
        .map((item) => item.connection)
        .filter(isLlmModelConnection),
      failures: discovery.failures,
    };
  }

  /** The providers that can serve an LLM, as saved; this asks none of them. */
  savedModelProviders(): Array<{ id: string; settings: string }> {
    return this.providerService.listProviderConnections().flatMap((record) => {
      try {
        return isLlmModelConnection(toModelConnection(record, []))
          ? [{ id: record.id, settings: connectionFingerprint(record) }]
          : [];
      } catch {
        // It says so itself, by name, once it is described.
        return [{ id: record.id, settings: 'unreadable' }];
      }
    });
  }

  /** Asks one provider. It rejects when no answer came before `signal` ended. */
  async askModelProvider(
    id: string,
    signal: AbortSignal,
  ): Promise<ModelProviderAnswer> {
    for (;;) {
      signal.throwIfAborted();
      const record = this.savedProvider(id);
      if (!record) throw new Error(`Connection '${id}' not found`);
      const epoch = this.modelInventoryEpoch;
      try {
        const { sources, failures } = await this.discoverModelConnections({
          connections: [record],
          signal,
          checkSignal: signal,
          // One that passed its test without a list is not waited for long.
          catalogTimeoutMs: passedItsTest(this.getModelConnectionCheck(id))
            ? KNOWN_WITHOUT_LIST_MS
            : PROVIDER_LIST_LIMIT_MS,
        });
        if (failures[0]) return { failure: failures[0] };
        const [source] = sources;
        if (!source?.answered)
          throw new Error(`Provider '${id}' gave no answer.`);
        const { prerequisites, config, readinessEvidence } = source.connection;
        return {
          prerequisites,
          modelOptions: config.modelOptions,
          check: readinessEvidence?.check,
        };
      } catch (error) {
        // Settings that changed meanwhile say nothing about this provider.
        if (epoch === this.modelInventoryEpoch) throw error;
      }
    }
  }

  /**
   * A provider as it is saved now, with what it last answered. Without an
   * answer, everything only it can tell is left out.
   */
  describeModelProvider(
    id: string,
    answer?: ModelProviderAnswer,
  ): ConnectionConfig | undefined {
    const record = this.savedProvider(id);
    if (!record) return undefined;
    const saved = toModelConnection(record, answer?.prerequisites ?? []);
    const { modelOptions: _saved, ...config } = saved.config;
    if (!answer) return { ...saved, config };
    return this.withReadinessEvidence(
      {
        ...saved,
        config: answer.modelOptions
          ? { ...config, modelOptions: answer.modelOptions }
          : saved.config,
      },
      connectionFingerprint(record),
    );
  }

  async listModelConnections(
    signal?: AbortSignal,
    checkSignal?: AbortSignal,
  ): Promise<ConnectionConfig[]> {
    return (await this.listModelConnectionInventory(signal, checkSignal))
      .connections;
  }

  /**
   * Per-row isolation (archive#3748). One row that throws — a malformed
   * persisted config, a provider factory that rejects, a catalogue read that
   * blows up in a way `safeListModelCatalog` does not cover — used to abandon
   * the whole map, so BOTH `/api/connections/models` and
   * `/api/connections/agents` answered with an empty list. A record that cannot
   * be read now costs exactly itself and is named in `failures`.
   *
   * Two classes of throw are deliberately NOT isolated, because they are
   * control flow rather than a bad row: an aborted signal, and a generation
   * that went obsolete mid-flight. Both mean the whole result is void, and
   * swallowing them would publish a half-computed inventory as a complete one.
   * A caller that passes `abortOnFailure` has likewise said it wants the first
   * failure rather than the survivors (the launchable-model inventory, which
   * must not publish a partial catalogue as whole), so it still gets the throw.
   */
  private async discoverModelConnections(
    options: {
      connections?: ProviderConnectionConfig[];
      signal?: AbortSignal;
      checkSignal?: AbortSignal;
      epoch?: number;
      concurrency?: number;
      includePrerequisites?: boolean;
      catalogTimeoutMs?: number;
      abortOnFailure?: (error: unknown) => void;
    } = {},
  ): Promise<{
    sources: ModelConnectionInventorySource[];
    failures: ConnectionInventoryFailure[];
  }> {
    const connections =
      options.connections ?? this.providerService.listProviderConnections();
    const epoch = options.epoch ?? this.modelInventoryEpoch;
    const failures: ConnectionInventoryFailure[] = [];
    const checkSignal = options.checkSignal ?? connectionCheckSignal();
    const discoverOne = async (
      connection: ProviderConnectionConfig,
    ): Promise<ModelConnectionInventorySource> => {
      // A provider that is turned off is not checked: turning off one that
      // does not answer must not wait for it.
      const prerequisites =
        options.includePrerequisites === false || !connection.enabled
          ? []
          : await this.checkedModelPrerequisites(
              connection,
              options.signal,
              checkSignal,
            );
      const base = {
        ...toModelConnection(connection, prerequisites ?? []),
        // Not checked is neither ready nor missing something.
        ...(prerequisites === null && connection.enabled
          ? { status: 'degraded' as const }
          : {}),
      };
      const provider = createLLMProvider(connection);
      if (!provider) this.modelCatalogCache.delete(connection.id);
      const discovered: FilteredModelCatalog = withoutCredentialEntries(
        prerequisites === null
          ? {
              source: 'unavailable',
              models: configuredModelsFor(connection),
              reason: 'It did not answer in time.',
              reasonKind: 'unreachable',
            }
          : provider
            ? await safeListModelCatalog(
                provider,
                configuredModelsFor(connection),
                options.catalogTimeoutMs,
                options.signal,
              )
            : { source: 'unavailable', models: [] },
        connection,
      );
      throwIfAborted(options.signal);
      if (epoch !== this.modelInventoryEpoch) {
        throw new ObsoleteModelInventoryError(
          'Model inventory generation is obsolete.',
        );
      }
      // RT-06 review H2: this listing's own catalogue fetch IS a check —
      // a real model-catalog request made with this exact configuration,
      // and the one whose result the user is looking at in the Models
      // count. Recording it is what makes "Ready" always trace to a
      // provider response instead of to a saved string.
      this.recordModelCatalogDiscovery(connection, discovered, provider);
      const { catalog, observedAt } = this.resolveModelCatalog(
        connection,
        discovered,
        epoch,
      );
      const models = catalog.models;
      // Identity is decided here, once, from the connection's own route
      // family -- so every client path (catalog query, raw connection rows,
      // New Chat) reads the same decoration instead of deriving or dropping
      // it. Review round on #1208.
      const family = modelRouteFamilyFor(connection);
      const modelOptions = models.map((model) => {
        const canonicalModelIdentity = curatedModelIdentityFor({
          family,
          providerModel: model.id,
        });
        return {
          id: model.id,
          name: model.name,
          originalId: model.id,
          ...(model.sizeBytes !== undefined
            ? { sizeBytes: model.sizeBytes }
            : {}),
          ...(canonicalModelIdentity ? { canonicalModelIdentity } : {}),
        };
      });
      const projected = this.withReadinessEvidence(
        {
          ...base,
          kind: 'model' as const,
          config:
            modelOptions.length > 0
              ? { ...base.config, modelOptions }
              : base.config,
        },
        connectionFingerprint(connection),
      );
      const answered =
        prerequisites !== null &&
        // Some servers chat and never list models: a test that passed counts.
        (!discovered.gaveUp ||
          passedItsTest(projected.readinessEvidence?.check));
      return {
        connection: projected as ConnectionConfig & { kind: 'model' },
        ...(answered ? { answered } : {}),
        execution: provider?.execution ?? null,
        catalog: {
          source: catalog.source,
          observedAt,
          models,
          ...(catalog.truncated ? { truncated: true } : {}),
        },
      } satisfies ModelConnectionInventorySource;
    };
    const settled = await mapWithConcurrency(
      connections,
      options.concurrency ?? MODEL_INVENTORY_DISCOVERY_CONCURRENCY,
      async (connection) => {
        try {
          return await discoverOne(connection);
        } catch (error) {
          // Control flow, not a bad row: the caller is being told the whole
          // result is void, and a survivor list would be a lie about it.
          if (options.signal?.aborted) throw error;
          if (epoch !== this.modelInventoryEpoch) throw error;
          if (options.abortOnFailure) throw error;
          failures.push({
            connectionId: connection.id,
            name: connection.name || connection.id,
            reason:
              error instanceof Error
                ? sanitizeFreeText(error.message)
                : 'This connection could not be read.',
          });
          return null;
        }
      },
      options.signal,
      options.abortOnFailure
        ? {
            settleInFlightOnAbort: true,
            onFirstFailure: options.abortOnFailure,
          }
        : undefined,
    );
    return {
      sources: settled.filter(
        (item): item is ModelConnectionInventorySource => item !== null,
      ),
      failures,
    };
  }

  /**
   * The AGENT/runtime inventory, carrying the same `failures` (archive#3748).
   * A model row that could not be read is exactly what used to empty this
   * route too, so the reason travels with it rather than being lost one seam
   * away from where it is rendered.
   */
  async listRuntimeConnectionInventory(
    options: RuntimeConnectionInspectionOptions = {},
  ): Promise<{
    connections: AgentConnectionView[];
    failures: ConnectionInventoryFailure[];
  }> {
    const checkSignal = connectionCheckSignal(options);
    const inventoryPromise =
      options.includeModelConnections === false ||
      (options.only !== undefined && (await this.needsNoProvider(options.only)))
        ? Promise.resolve({ connections: [], failures: [] })
        : this.listModelConnectionInventory(options.signal, checkSignal);
    const connections = await this.listRuntimeConnectionsForModels(
      inventoryPromise.then((inventory) => inventory.connections),
      { ...options, checkSignal, boundAdapterObservations: true },
    );
    return { connections, failures: (await inventoryPromise).failures };
  }

  /** Only Station's own engine is ready or not by what a provider says. */
  private async needsNoProvider(id: string): Promise<boolean> {
    return (
      this.getProviderAdapters().some(
        (adapter) =>
          adapter.provider !== 'station-agent' &&
          engineIdForAdapter(adapter) === id,
      ) || (await this.getACPConnections()).some((saved) => saved.id === id)
    );
  }

  /**
   * Every caller gets live model discovery and commands unless it opts out;
   * the built-in agent binding opts out of both because it reads only
   * status, capabilities and identity, and either can start an engine.
   */
  async listRuntimeConnections(
    options: RuntimeConnectionInspectionOptions = {},
  ): Promise<AgentConnectionView[]> {
    return (await this.listRuntimeConnectionInventory(options)).connections;
  }

  /**
   * The engine each configured runtime connection runs, derived from the
   * connection record and its Adapter alone — no live inspection (#3355).
   *
   * An engine id is static (`engineIdForAdapter`; `'acp'` for every ACP
   * connection, exactly what the inspector projects). Agent attribution used
   * to read it off `listRuntimeConnections`, a total live inspection, so one
   * Adapter throwing — or one slow inspection on a time-bounded read — took
   * every Agent's engine mark with it. This enumerates the same connections
   * the inspector does, through the same public-identity resolver, so the
   * two cannot name a different engine for one connection; readiness stays
   * on the live read.
   */
  async listEngineConnectionIdentities(): Promise<
    Array<{
      id: EngineConnectionId;
      engineId: EngineId;
      type: string;
      icon?: string;
    }>
  > {
    const acpConnections = await this.getACPConnections();
    const adapters = this.getProviderAdapters();
    const registry = this.agentRegistry
      ? await this.agentRegistry.load()
      : undefined;
    const identities: Array<{
      id: EngineConnectionId;
      engineId: EngineId;
      type: string;
      icon?: string;
    }> = [];
    for (const adapter of adapters) {
      // Per Adapter, never total: an Adapter whose identity cannot be read
      // loses only its own connection's attribution.
      try {
        if (adapter.provider === 'acp' || isAcpConnectionBacked(adapter))
          continue;
        const adapterEngineId = engineIdForAdapter(adapter);
        const identity = publicEngineConnection(
          adapters,
          registry,
          adapterEngineId,
        );
        if (!identity) continue;
        identities.push({
          id: identity.id,
          engineId: adapterEngineId,
          type: adapterEngineId,
        });
      } catch (error: unknown) {
        logger.debug(
          'Engine identity unavailable for one Adapter; its Agents lose only their own engine attribution',
          {
            adapter: adapterProviderLabel(adapter),
            error: sanitizeFreeText(String(error)),
          },
        );
      }
    }
    const nativeIds = nativeRuntimeConnectionIds(adapters);
    const builtIns = builtInAcpEntries();
    for (const config of acpConnections) {
      // Parsed, never assumed: a config id that is not a clean identity has
      // no public connection, and must not abort its siblings' attribution.
      const configEngineId = parseEngineId(config.id);
      if (!configEngineId) continue;
      // A stored ACP connection that shares a native engine's id (written
      // before the ACP routes refused such ids) resolves to that engine's
      // public connection. Keyed by connection id, the ACP entry would then
      // relabel every native Agent as `acp`; the native engine keeps the id,
      // and the collision is logged once per id so it can be repaired.
      if (nativeIds.has(config.id)) {
        this.reportAcpNativeIdCollision(config.id);
        continue;
      }
      const identity = publicEngineConnection(
        adapters,
        registry,
        configEngineId,
      );
      if (!identity) continue;
      // The inspector's projection: an ACP-backed adapter claiming the
      // connection names the engine, otherwise ACP.
      const runtimeAdapter = acpConnectionRuntimeAdapter(adapters, config);
      const icon = builtInAcpEntryFor(config, builtIns)?.icon;
      identities.push({
        id: identity.id,
        engineId: runtimeAdapter
          ? engineIdForAdapter(runtimeAdapter)
          : engineId('acp'),
        type: 'acp',
        ...(icon && icon !== '🔌' ? { icon } : {}),
      });
    }
    return identities;
  }

  private readonly reportedAcpNativeIdCollisions = new Set<string>();

  private reportAcpNativeIdCollision(id: string): void {
    if (this.reportedAcpNativeIdCollisions.has(id)) return;
    this.reportedAcpNativeIdCollisions.add(id);
    logger.warn(
      'An ACP connection shares its id with a native engine; engine attribution keeps the native engine. Delete the ACP connection and add it again under a different id.',
      { connectionId: id },
    );
  }

  /**
   * Canonical engine identity and navigable connection identity used by
   * readiness and other control-plane callers.
   */
  async listEngineConnectionStates(signal?: AbortSignal): Promise<
    Array<{
      engineId: EngineId;
      engineConnectionId: EngineConnectionId;
      enabled: boolean;
    }>
  > {
    const connections = await this.listRuntimeConnections({
      signal,
      includeModelCatalog: false,
      includeCommands: false,
    });
    return connections.map((connection) => {
      const rawEngineId = connection.config.engineId;
      if (typeof rawEngineId !== 'string') {
        throw new Error(
          `Runtime connection '${connection.id}' is missing its engine identity.`,
        );
      }
      return {
        engineId: engineId(rawEngineId),
        engineConnectionId: engineConnectionId(connection.id),
        enabled: connection.enabled,
      };
    });
  }

  /**
   * Onboarding catalog. Unlike the configured listing, this includes
   * unregistered adapters, but still projects their clean public
   * EngineConnectionId paired with each Adapter's canonical EngineId.
   */
  async listRuntimeConnectionCatalog(
    options: RuntimeConnectionInspectionOptions = {},
  ): Promise<AgentConnectionView[]> {
    const checkSignal = connectionCheckSignal(options);
    return this.listRuntimeConnectionsForModels(
      this.listModelConnections(options.signal, checkSignal),
      {
        ...options,
        checkSignal,
        registryAuthoritative: false,
        boundAdapterObservations: true,
      },
    );
  }

  private async listRuntimeConnectionsForModels(
    modelsInput: ConnectionConfig[] | Promise<ConnectionConfig[]>,
    options: {
      adapters?: ProviderAdapterShape[];
      acpConnections?: ACPConnectionConfig[];
      appConfig?: AppConfig;
      signal?: AbortSignal;
      checkSignal?: AbortSignal;
      discoveryEndsWithChecks?: boolean;
      concurrency?: number;
      only?: string;
      includeCommands?: boolean;
      includeModelCatalog?: boolean;
      includePrerequisites?: boolean;
      disableHostDiscovery?: boolean;
      allowBuiltInOnDiscoveryFailure?: boolean;
      abortOnFailure?: (error: unknown) => void;
      registryAuthoritative?: boolean;
      boundAdapterObservations?: boolean;
    } = {},
  ): Promise<AgentConnectionView[]> {
    // Both kinds of connection are checked under one limit, so the engines do
    // not wait for the models: a silent model server would use up their time.
    const modelsPromise = Promise.resolve(modelsInput);
    void modelsPromise.catch(() => undefined);
    const [appConfig, acpConnections] = await raceWithSignal(
      Promise.all([
        options.appConfig ?? this.getAppConfig(),
        options.acpConnections ?? this.getACPConnections(),
      ]),
      options.signal,
    );
    const adapters = options.adapters ?? this.getProviderAdapters();
    const registry =
      this.agentRegistry && options.registryAuthoritative !== false
        ? await raceWithSignal(this.agentRegistry.load(), options.signal)
        : undefined;
    // The catalogue lists engines that are not registered too, so it reads the
    // registry only to tell which of them the person has added. A registry
    // that cannot be read leaves every engine not added: an engine is never
    // started on a guess.
    const addedRegistry =
      registry ??
      (this.agentRegistry
        ? await raceWithSignal(
            this.agentRegistry.load().catch(() => null),
            options.signal,
          )
        : undefined);
    const inspector = createConnectionInspector({
      adapters: () => adapters,
      appConfig: () => appConfig,
      acpConnections: () => acpConnections,
      acpStatus: () => this.getACPStatus(),
      publicConnection: (engineIdentity) =>
        publicEngineConnection(adapters, registry, engineIdentity),
      ...(addedRegistry === undefined
        ? {}
        : {
            engineAdded: (engineIdentity) =>
              addedRegistry !== null &&
              publicEngineConnection(
                adapters,
                addedRegistry,
                engineIdentity,
              ) !== undefined,
          }),
      onInspectionFailure: options.abortOnFailure,
      ...(options.boundAdapterObservations
        ? {
            observeAdapter: (adapter, key, signal, observe) =>
              this.observeOrdinaryAdapter(adapter, key, signal, observe),
          }
        : {}),
      now: () => Date.now(),
    });
    const inspection = await inspector.inspect({
      kind: 'runtime-capability-inventory',
      signal: options.signal,
      checkSignal: options.checkSignal ?? connectionCheckSignal(),
      discoveryEndsWithChecks: options.discoveryEndsWithChecks,
      concurrency: options.concurrency,
      ...(options.only === undefined ? {} : { only: options.only }),
      includeCommands: options.includeCommands,
      includeModelCatalog: options.includeModelCatalog,
      includePrerequisites: options.includePrerequisites,
      disableHostDiscovery:
        options.disableHostDiscovery ??
        process.env.STATION_E2E_FIRST_RUN === '1',
      allowBuiltInOnDiscoveryFailure: options.allowBuiltInOnDiscoveryFailure,
    });
    if (inspection.kind !== 'inspected') {
      throw new Error(
        `Runtime capability inspection ${inspection.kind}; retry before publishing inventory.`,
      );
    }
    const runtimes = inspection.connections;
    const models = await raceWithSignal(modelsPromise, options.signal);

    const hasReadyModel = models.some(
      (model) =>
        model.enabled &&
        model.capabilities.includes('llm') &&
        model.status === 'ready',
    );
    const adoptedIds = new Set(
      addedRegistry?.engineConnections
        .filter(
          ({ source }) =>
            source?.kind === 'native' && source.addedBy === 'station',
        )
        .map(({ id }) => String(id)),
    );
    const activeAccounts = await this.accountsInUse(runtimes);
    const projected = runtimes.map((runtime) => {
      const engineRuntime =
        runtime.config.provider === 'station-agent'
          ? {
              ...runtime,
              status: hasReadyModel
                ? ('ready' as const)
                : ('missing_prerequisites' as const),
              config: {
                ...runtime.config,
                readinessReason: hasReadyModel
                  ? 'Station’s engine has an available provider.'
                  : 'Station’s engine requires an available provider.',
              },
              prerequisites: [
                {
                  id: 'station-model-connection',
                  name: 'Provider',
                  description: 'Station requires at least one ready provider.',
                  status: hasReadyModel
                    ? ('installed' as const)
                    : ('missing' as const),
                  category: 'required' as const,
                },
              ],
            }
          : runtime;
      const provider = engineRuntime.config.provider;
      const failure =
        typeof provider === 'string'
          ? this.signInRefusal(provider, activeAccounts.get(runtime.id))
          : null;
      const signInWorkingSince =
        provider === 'acp'
          ? engineSignInAfterRefusal(runtime.id).workingSince
          : typeof provider === 'string'
            ? this.runtimeAuthHealth?.signInWorkingSince?.(
                provider,
                activeAccounts.get(runtime.id),
              )
            : undefined;
      if (signInWorkingSince)
        engineRuntime.config = { ...engineRuntime.config, signInWorkingSince };
      let proxyRoute: EngineProxyRoute | undefined;
      try {
        proxyRoute = resolveEngineProxy(
          engineRuntime.config,
          this.providerService.listProviderConnections(),
        )?.route;
      } catch {
        /* Setup and launch report invalid proxy settings. */
      }
      if (proxyRoute) {
        engineRuntime.config = {
          ...engineRuntime.config,
          modelRoute: proxyRoute,
        };
        // The auth CELL is not rewritten here. Its basis — the CLI's own login
        // or the route's key — is the adapter's answer, resolved at the launch
        // seam every spawn already goes through
        // (`engine-proxy-auth-prerequisite.ts`). This projection used to
        // substitute it a second time, and only here: the adapter and the
        // launch gate (`orchestration-service.assertAdapterReady`) disagreed
        // with the projected "ready", so one payload carried
        // `status: "ready"` beside `readinessState: "unavailable_prerequisites"`
        // while `codex` refused to start on "prerequisites missing: Codex
        // login" (2026-10-22).
      }
      const observed = failure
        ? applyRuntimeAuthenticationFailure(engineRuntime, failure)
        : engineRuntime;
      const projected = adoptedIds.has(runtime.id)
        ? { ...observed, addedBy: 'station' as const }
        : observed;
      return this.withReadinessEvidence(
        projected,
        this.runtimeConnectionFingerprint(
          projected,
          appConfig,
          acpConnections,
          options.adapters ?? this.getProviderAdapters(),
        ),
      );
    });
    return projected;
  }

  private async refreshLaunchableModelInventory(
    signal: AbortSignal,
    epoch: number,
    providerSnapshot: ProviderLaunchabilitySnapshot | null,
    appConfigSnapshot: AppConfigLaunchabilitySnapshot | null,
    abortOnFailure: (error: unknown) => void,
  ): Promise<LaunchableModelInventory> {
    const allModelConnections = [
      ...(providerSnapshot?.connections ??
        this.providerService.listProviderConnections()),
    ].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    );
    const allAdapters = [...this.getProviderAdapters()].sort((left, right) => {
      const leftId = engineIdForAdapter(left);
      const rightId = engineIdForAdapter(right);
      return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
    });
    const modelConnectionsInput = allModelConnections.slice(
      0,
      MODEL_INVENTORY_MAX_CONNECTIONS,
    );
    const adapters = allAdapters.slice(0, MODEL_INVENTORY_MAX_CONNECTIONS);
    const discoveryPromise = this.discoverModelConnections({
      connections: modelConnectionsInput,
      signal,
      epoch,
      concurrency: MODEL_INVENTORY_DISCOVERY_CONCURRENCY,
      includePrerequisites: true,
      abortOnFailure,
    });
    const modelViewsPromise = discoveryPromise.then((discovery) =>
      discovery.sources.map((item) => item.connection),
    );
    const [discovery, agentConnections] = await settleConcurrentWork(
      [
        discoveryPromise,
        this.listRuntimeConnectionsForModels(modelViewsPromise, {
          adapters,
          acpConnections: [],
          ...(appConfigSnapshot ? { appConfig: appConfigSnapshot.config } : {}),
          signal,
          concurrency: MODEL_INVENTORY_DISCOVERY_CONCURRENCY,
          includeCommands: false,
          includePrerequisites: true,
          allowBuiltInOnDiscoveryFailure: false,
          abortOnFailure,
        }),
      ],
      abortOnFailure,
    );
    throwIfAborted(signal);
    if (epoch !== this.modelInventoryEpoch) {
      throw new Error('Model inventory generation is obsolete.');
    }
    const omittedCount =
      Math.max(0, allModelConnections.length - modelConnectionsInput.length) +
      Math.max(0, allAdapters.length - adapters.length);
    return buildLaunchableModelInventory({
      observedAt: new Date().toISOString(),
      // This path passes `abortOnFailure`, so per-row isolation is off and a
      // failure has already thrown: `failures` is empty by construction here.
      modelConnections: discovery.sources,
      agentConnections,
      diagnostics:
        omittedCount > 0
          ? [
              {
                connectionId: MODEL_INVENTORY_DIAGNOSTIC_ID,
                code: 'discovery-limited',
                message: `${omittedCount} connection inventories were omitted by the bounded refresh limit.`,
              },
            ]
          : [],
    });
  }

  private currentModelInventoryRefresh(): Promise<LaunchableModelInventory> {
    if (this.modelInventoryRefresh) return this.modelInventoryRefresh.promise;
    const providerSnapshot =
      this.providerService.captureLaunchabilitySnapshot?.() ?? null;
    if (!this.providerSnapshotIsCurrent(providerSnapshot)) {
      throw new Error('Model inventory generation is obsolete.');
    }
    const epoch = this.modelInventoryEpoch;
    const controller = new AbortController();
    const startedAt = Date.now();
    const generation: ModelInventoryRefreshGeneration = {
      epoch,
      sourceRevisions: [],
      controller,
      promise: Promise.resolve(null as never),
    };
    let appConfigSnapshot: AppConfigLaunchabilitySnapshot | null = null;
    const refresh = withinInventoryDeadline(
      async () => {
        appConfigSnapshot =
          (await this.appConfigLaunchabilitySource?.captureAppConfigLaunchabilitySnapshot()) ??
          null;
        generation.sourceRevisions = this.captureLaunchabilityRevisions();
        if (
          !this.providerSnapshotIsCurrent(providerSnapshot) ||
          !this.appConfigSnapshotIsCurrent(appConfigSnapshot)
        ) {
          throw new Error('Model inventory generation is obsolete.');
        }
        throwIfAborted(controller.signal);
        const abortOnFailure = (error: unknown): void => {
          if (!controller.signal.aborted) {
            controller.abort(new InventorySiblingAbort(error));
          }
        };
        return this.refreshLaunchableModelInventory(
          controller.signal,
          epoch,
          providerSnapshot,
          appConfigSnapshot,
          abortOnFailure,
        );
      },
      controller,
      startedAt,
    )
      .then((inventory) => {
        if (
          epoch !== this.modelInventoryEpoch ||
          !this.revisionsAreCurrent(generation.sourceRevisions) ||
          !this.providerSnapshotIsCurrent(providerSnapshot) ||
          !this.appConfigSnapshotIsCurrent(appConfigSnapshot)
        ) {
          throw new Error('Model inventory generation is obsolete.');
        }
        this.modelInventorySnapshot = inventory;
        modelInventoryRefreshTotal.add(1, { outcome: 'success' });
        modelInventoryModelCount.record(inventory.models.length);
        modelInventoryDiagnosticCount.record(inventory.diagnostics.length);
        modelInventoryRefreshDuration.record(Date.now() - startedAt, {
          outcome: 'success',
        });
        return inventory;
      })
      .catch((error) => {
        const abortReason = controller.signal.reason;
        const outcome =
          abortReason instanceof InventorySiblingAbort
            ? 'error'
            : controller.signal.aborted
              ? abortReason instanceof Error &&
                abortReason.message === 'Model inventory refresh timed out.'
                ? 'timeout'
                : 'aborted'
              : 'error';
        modelInventoryRefreshTotal.add(1, { outcome });
        modelInventoryRefreshDuration.record(Date.now() - startedAt, {
          outcome,
        });
        throw error;
      })
      .finally(() => {
        if (this.modelInventoryRefresh === generation) {
          this.modelInventoryRefresh = null;
        }
      });
    generation.promise = refresh;
    this.modelInventoryRefresh = generation;
    return refresh;
  }

  /**
   * The current in-memory model-inventory snapshot, or `null` before the
   * first refresh has completed. Deliberately synchronous and read-only —
   * unlike `listLaunchableModelInventory()` it never triggers a refresh, so
   * a caller on a hot per-request path (archive#1299: resolving a
   * model's real context-window size for the stats route) can consult
   * whatever is already cached without adding request latency or new I/O.
   * A caller that needs the freshest possible inventory should still use
   * `listLaunchableModelInventory()`.
   */
  getCachedLaunchableModelInventory(): LaunchableModelInventory | null {
    return this.modelInventorySnapshot;
  }

  async listLaunchableModelInventory(): Promise<LaunchableModelInventory> {
    try {
      const inventory = await this.currentModelInventoryRefresh();
      modelInventoryResponseTotal.add(1, { outcome: 'fresh' });
      return inventory;
    } catch (error) {
      const snapshot = this.modelInventorySnapshot;
      const snapshotAge = snapshot
        ? Date.now() - Date.parse(snapshot.observedAt)
        : Number.POSITIVE_INFINITY;
      if (
        !snapshot ||
        !Number.isFinite(snapshotAge) ||
        snapshotAge > MODEL_INVENTORY_STALE_MAX_AGE_MS
      ) {
        modelInventoryResponseTotal.add(1, { outcome: 'error' });
        throw error;
      }
      modelInventoryResponseTotal.add(1, { outcome: 'stale' });
      return staleInventorySnapshot(snapshot);
    }
  }

  /**
   * archive#1398: the contributed-subset manifest this Station would
   * offer to its owner's fleet (`docs/design/inference-fleet.md` §4.2). No
   * route serves it yet — slice 2 owns the authenticated
   * `inference:invoke`-scoped surface, and exposing contributed model names
   * on today's `orchestration:read` connections family would widen the
   * disclosure §5.3 is about to narrow.
   *
   * Two properties matter more than the projection itself:
   *
   * - **A Station that has not opted in does no work.** The inventory is
   *   only refreshed when the opt-in is on AND at least one connection is
   *   marked, so an untouched Station's behavior is byte-identical to before
   *   this method existed (pinned by `fleet-contribution-service.test.ts`).
   * - **An inventory failure is reported, not swallowed.** A rejected
   *   refresh becomes `inventory-unavailable` — "unknown", not "contributes
   *   nothing" — because those two read identically in an empty array and
   *   mean opposite things to a consumer deciding whether to route here.
   *
   * Reads through `listLaunchableModelInventory()` (compute-on-demand with a
   * bounded stale snapshot), never `getCachedLaunchableModelInventory()`:
   * archive#1430's second finding is that the cached snapshot is populated
   * as a side effect of the Connections route, so a manifest built from it
   * would be a function of whether this Station's operator opened a page.
   */
  async getFleetContributionManifest(): Promise<FleetContributionManifest> {
    const appConfig = await this.getAppConfig();
    const config = appConfig.fleetContribution;
    const projectedAt = new Date().toISOString();
    const offersAnything =
      isFleetContributionEnabled(config) &&
      declaredContributionConnectionIds(config).length > 0;

    let inventory: LaunchableModelInventory | null = null;
    if (offersAnything) {
      try {
        inventory = await this.listLaunchableModelInventory();
      } catch {
        inventory = null;
      }
    }

    const manifest = projectFleetContributionManifest({
      projectedAt,
      config,
      inventory,
    });
    fleetContributionManifestTotal.add(1, {
      participation: manifest.participation,
    });
    fleetContributionModelCount.record(manifest.models.length);
    return manifest;
  }

  /**
   * Live per-candidate tool-surface lookup for Dispatch's `structured-tools`
   * capability derivation (archive#1430, backs `DispatchEvidenceSource.getModelToolSurface`).
   *
   * Reads through `listLaunchableModelInventory()` — the same deterministic,
   * compute-on-demand accessor `getFleetContributionManifest()` uses, and for
   * the identical reason: a Dispatch grade must not depend on whether this
   * Station's operator happened to open the Connections page since the last
   * connection edit. Never `getCachedLaunchableModelInventory()`.
   *
   * One inventory computation for the whole batch, not one per binding
   * (`listLaunchableModelInventory()` itself dedupes concurrent callers into
   * one in-flight refresh). Returns one entry per requested binding, in the
   * SAME order as `bindings` — an array rather than a
   * connectionId-keyed map, because a single connection can expose many
   * models and `connectionId` alone is not a unique key here.
   *
   * A lookup failure (the inventory refresh itself throws — e.g. a
   * concurrent generation race) propagates to the caller rather than
   * silently returning `null` for every binding; `dispatch-model-policy.ts`'s
   * `fetchModelToolSurfaceList` is the layer that catches it and degrades to
   * "no candidate derives `structured-tools` for this turn," matching how
   * `fetchReadinessEvidenceMap` already treats a readiness-evidence failure.
   */
  async getModelToolSurface(
    bindings: readonly { connectionId: string; modelId: string }[],
  ): Promise<ReadonlyArray<readonly string[] | null>> {
    if (bindings.length === 0) return [];
    const inventory = await this.listLaunchableModelInventory();
    return bindings.map(({ connectionId, modelId }) => {
      const record = inventory.models.find(
        (model) =>
          model.connectionKind === 'model' &&
          model.connectionId === connectionId &&
          (model.providerModel === modelId || model.aliases.includes(modelId)),
      );
      return record ? record.toolSurface : null;
    });
  }

  /**
   * One connection by id. Pass inspection options to read it without the
   * checks that can start an engine (a caller that needs only its saved
   * settings, or its identity, does not start the program to get them).
   */
  async getConnection(
    id: string,
    options: RuntimeConnectionInspectionOptions = {},
  ): Promise<ConnectionConfig | null> {
    const read = await this.readConnection(id, options);
    return read.status === 'found' ? read.connection : null;
  }

  /**
   * One connection by its id, for a caller that must tell "no such id" from
   * "that id is saved but could not be read". Discovery drops a row it cannot
   * read from the connections, so searching them alone would call a saved,
   * unreadable provider absent.
   *
   * It asks only this one, so no other that is silent holds it up.
   */
  async readConnection(
    id: string,
    options: RuntimeConnectionInspectionOptions = {},
  ): Promise<
    | { status: 'found'; connection: ConnectionConfig }
    | { status: 'unreadable'; failure: ConnectionInventoryFailure }
    | { status: 'absent' }
  > {
    const provider = this.savedProvider(id);
    const { connections, failures } = provider
      ? await this.discoverModelConnections({
          connections: [provider],
          signal: options.signal,
          checkSignal: connectionCheckSignal(options),
          includePrerequisites: options.includePrerequisites,
        }).then(({ sources, failures }) => ({
          connections: sources.map((source) => source.connection),
          failures,
        }))
      : await this.listRuntimeConnectionInventory({ ...options, only: id });
    const connection = connections.find((candidate) => candidate.id === id);
    if (connection) return { status: 'found', connection };
    const failure = failures.find((candidate) => candidate.connectionId === id);
    return failure ? { status: 'unreadable', failure } : { status: 'absent' };
  }

  /**
   * A provider as it is saved, its key included: for the server's own use,
   * never for an answer. Unlike {@link readConnection} it contacts nobody.
   */
  savedProvider(id: string): ProviderConnectionConfig | undefined {
    return this.providerService
      .listProviderConnections()
      .find((provider) => provider.id === id);
  }

  /**
   * `createOnly` refuses to replace an existing connection: a create that
   * reuses an id would otherwise overwrite that record wholesale, including
   * its stored secrets. Agent connections are adapter-owned and can only be
   * updated, never created, so a create-only save of one is always a reuse of
   * an existing registration and is refused; they are updated through PUT.
   */
  async saveConnection(
    connection: ConnectionConfig,
    options: {
      createOnly?: boolean;
      /**
       * Called once, immediately before the first write. An error thrown
       * before it left the stored settings untouched; one thrown after it
       * (the write itself, the quota snapshot, reloading the row) leaves the
       * outcome unknown to the caller, who must not say nothing was saved.
       */
      onWriteBegin?: () => void;
    } = {},
  ): Promise<ConnectionConfig> {
    if (connection.kind === 'model') {
      if (
        options.createOnly &&
        this.providerService
          .listProviderConnections()
          .some((candidate) => candidate.id === connection.id)
      ) {
        throw new ConnectionAlreadyExistsError(connection.id);
      }
      const prepared = await this.prepareModelConnectionForSave({
        id: connection.id,
        type: connection.type,
        name: connection.name,
        config: Object.fromEntries(
          Object.entries(connection.config).filter(
            ([key]) => key !== 'modelOptions',
          ),
        ),
        enabled: connection.enabled,
        capabilities: connection.capabilities.filter((capability) =>
          MODEL_CAPABILITY_SET.has(capability),
        ) as ProviderConnectionConfig['capabilities'],
      });
      // A provider an engine routes through keeps answering that engine's
      // format, or the edit is refused before anything is written.
      await this.assertRoutedProviderEditAnswers(
        this.providerService
          .listProviderConnections()
          .find((candidate) => candidate.id === prepared.id),
        prepared,
      );
      options.onWriteBegin?.();
      await this.providerService.saveProviderConnection(
        this.withCheckedFormats(prepared),
      );
      this.invalidateUnobservedMutation();
    } else {
      // A create cannot make an adapter-owned engine connection: it can only
      // reach an existing registration, which is an update's to change.
      if (options.createOnly)
        throw new ConnectionAlreadyExistsError(connection.id);
      // Resolve from the raw provider/ACP projection so a previous failed
      // registry CAS can be retried. The public listing remains registry-only.
      const current = (
        await this.listRuntimeConnectionsForModels(
          this.listModelConnections(),
          {
            registryAuthoritative: false,
            // Only the connection's identity and type are read here. Its
            // readiness is read after the save, as the connection will then
            // be: inspecting the row as it is now would start the engine of
            // a connection this save is turning off.
            includePrerequisites: false,
            includeModelCatalog: false,
            includeCommands: false,
          },
        )
      ).find((candidate) => {
        const binding = externalEngineRegistryBinding(
          candidate,
          this.getProviderAdapters(),
        );
        return (binding?.id ?? candidate.id) === connection.id;
      });
      if (current?.kind !== 'agent') {
        throw new Error(`Connection '${connection.id}' not found`);
      }
      // #4520: no connection is set up for an engine the managed policy
      // does not allow.
      assertEngineAllowedByManagedPolicy(current.type);
      const binding = externalEngineRegistryBinding(
        current,
        this.getProviderAdapters(),
      );
      const settingsId = binding?.settingsId ?? current.id;
      if (connection.config.proxyConnectionId) {
        resolveEngineProxy(
          connection.config,
          this.providerService.listProviderConnections(),
        );
        // A proxy newly chosen for an engine is asked for the engine's format
        // first. Station does no translation, so a proxy that does not answer it
        // would fail every chat, and the refusal is made before anything is
        // written. An engine kept on the proxy it already uses is not asked
        // again: a name or a model edit must not wait on the network.
        if (
          connection.config.proxyConnectionId !==
          current.config?.proxyConnectionId
        )
          await this.assertProxyAnswersEngineFormat(
            current.type,
            String(connection.config.proxyConnectionId),
          );
      }

      // A user ACP connection's name, Enabled switch and default model are
      // the ACP route's: it is the one writer that also owns the connection's
      // process and its registration. A save here would write the settings
      // and then register, and a registration refused after the write cannot
      // be taken back without either overwriting a peer's commit or
      // rewriting a file nothing changed. So it is refused before any write
      // (nothing is read for writing, nothing is published).
      if (
        current.type === 'acp' &&
        (await this.getACPConnections()).some(
          (candidate) => candidate.id === connection.id,
        )
      ) {
        throw new EngineRouteRequiredError(current.name);
      }

      // Refuse unusable settings before the write begins, so the refusal is
      // one that stored nothing.
      const config = sanitizeRuntimeConfig(settingsId, connection.config);
      const writeSettings = async () => {
        options.onWriteBegin?.();
        await this.mutateRuntimeConnections((agentConnections) => ({
          ...agentConnections,
          [settingsId]: {
            ...(agentConnections[settingsId] ?? {}),
            name: connection.name,
            enabled: connection.enabled,
            config: keepUnchangedInvalidProgram(
              settingsId,
              config,
              connection.config,
              agentConnections[settingsId]?.config,
            ),
          },
        }));
      };
      // The settings go first: an engine the person turned off must never be
      // registered on its default (on) settings, so a settings write that
      // fails registers nothing. Everything that can refuse the registration
      // is checked before the write, inside the same registry state as the
      // registration, so a refusal never leaves half the change on disk and
      // a written save never has its settings put back (#5832).
      if (binding && this.agentRegistry?.saveNative) {
        await this.agentRegistry.saveNative(binding.id, writeSettings);
      } else if (binding && this.agentRegistry) {
        // Test compositions only: production always wires saveNative, so this
        // three-step path (with no put-back) never runs against a real home.
        const registered = (
          await this.agentRegistry.load()
        ).engineConnections.find(
          (item) => String(item.id) === String(binding.id),
        );
        if (registered && (registered.source?.kind ?? 'native') !== 'native')
          throw new EngineConnectionBindingCollisionError(String(binding.id));
        if (!registered)
          await this.agentRegistry.assertRegistrable?.(binding.id);
        await writeSettings();
        if (!registered) await this.agentRegistry.register(binding.id);
      } else {
        await writeSettings();
      }
      this.invalidateUnobservedMutation();
      configOps.add(1, {
        op: 'update_runtime_connection',
        id: settingsId,
      });
    }

    await this.invalidateQuotaSnapshot(connection.id);

    const saved =
      connection.kind === 'model'
        ? await this.reloadSavedProvider(connection.id)
        : await this.getConnection(connection.id);
    if (!saved) {
      throw new Error(
        `Failed to reload connection '${connection.id}' after save.`,
      );
    }
    return saved;
  }

  private async reloadSavedProvider(
    id: string,
  ): Promise<ConnectionConfig | null> {
    // A change to an unrelated engine default invalidates discovery too.
    // Recheck only the saved row, once, without repeating the write or
    // starting engines. Never acknowledge a replacement as our own save.
    const read = () =>
      this.providerService
        .listProviderConnections()
        .find((row) => row.id === id);
    const stored = read();
    if (!stored || this.disposed) return null;
    const fingerprint = valueFingerprint(stored);
    const unchanged = () => {
      const current = read();
      return (
        !this.disposed && current && valueFingerprint(current) === fingerprint
      );
    };
    const inspect = async () => {
      const { sources } = await this.discoverModelConnections({
        connections: [stored],
      });
      return unchanged() ? (sources[0]?.connection ?? null) : null;
    };
    try {
      return await inspect();
    } catch (error) {
      if (!(error instanceof ObsoleteModelInventoryError) || !unchanged())
        throw error;
      return inspect();
    }
  }

  private async prepareModelConnectionForSave(
    connection: ProviderConnectionConfig,
  ): Promise<ProviderConnectionConfig> {
    if (
      connection.type !== 'ollama' ||
      !connection.enabled ||
      !connection.capabilities.includes('llm')
    ) {
      return connection;
    }

    const provider = createLLMProvider(connection);
    if (!provider) {
      throw new ModelSelectionRequiredError(
        'Ollama is unavailable. Start Ollama and choose a model before saving this connection.',
      );
    }
    const catalog = withoutCredentialEntries(
      await safeListModelCatalog(provider, []),
      connection,
    );
    const modelOptions = catalog.models.map((model) => ({
      id: model.id,
      name: model.name,
      originalId: model.id,
    }));
    const configuredModel =
      typeof connection.config.defaultModel === 'string'
        ? connection.config.defaultModel.trim()
        : '';
    const existingConnection = this.providerService
      .listProviderConnections()
      .find((candidate) => candidate.id === connection.id);
    const unchangedLaunchability =
      existingConnection !== undefined &&
      connectionFingerprint(existingConnection) ===
        connectionFingerprint(connection);

    if (catalog.source !== 'live') {
      if (configuredModel && unchangedLaunchability) {
        return connection;
      }
      throw new ModelSelectionRequiredError(
        'Could not load installed models from Ollama. Check the Base URL and make sure Ollama is running, then try again.',
      );
    }

    if (catalog.listHiddenByFilter) {
      // Not "no models installed": the server listed some, and Station hid
      // them. A model the person named is the only way to finish.
      if (configuredModel) return connection;
      throw new ModelSelectionRequiredError(MODEL_LIST_HIDDEN_REASON);
    }

    if (configuredModel) {
      if (!modelOptions.some((model) => model.id === configuredModel)) {
        throw new ModelSelectionRequiredError(
          `The Ollama model '${configuredModel}' is not currently available. Choose an installed model before saving.`,
          modelOptions,
        );
      }
      return connection;
    }

    if (modelOptions.length === 1) {
      return {
        ...connection,
        config: {
          ...connection.config,
          defaultModel: modelOptions[0].id,
        },
      };
    }

    throw new ModelSelectionRequiredError(
      modelOptions.length === 0
        ? 'No Ollama models are installed. Install a model, then save this connection again.'
        : 'Choose which installed Ollama model Station should use by default.',
      modelOptions,
    );
  }

  async deleteConnection(
    id: string,
    options: {
      /**
       * Called once, just before the first write. A failure before it left
       * everything as it was; a failure after it (the write itself, the quota
       * snapshot) may have removed the connection, so the caller must not say
       * it still exists.
       */
      onWriteBegin?: () => void;
    } = {},
  ): Promise<void> {
    const connection = await this.getConnection(id);
    if (!connection) {
      throw new Error(`Connection '${id}' not found`);
    }
    if (connection.kind === 'model') {
      options.onWriteBegin?.();
      await this.providerService.deleteProviderConnection(id);
      this.invalidateUnobservedMutation();
      await this.invalidateQuotaSnapshot(id);
      return;
    }

    const registry = await this.agentRegistry?.load();
    const registryConnection = registry?.engineConnections.find(
      (candidate) => String(candidate.id) === id,
    );
    const settingsId = String(registryConnection?.id ?? id);
    options.onWriteBegin?.();
    await this.mutateRuntimeConnections((agentConnections) => {
      const nextRuntimeConnections = { ...agentConnections };
      delete nextRuntimeConnections[settingsId];
      return nextRuntimeConnections;
    });
    if (this.agentRegistry) {
      const identity = registryConnection?.id;
      if (identity) await this.agentRegistry.unregister(identity);
    }
    this.invalidateUnobservedMutation();
    await this.invalidateQuotaSnapshot(id);
    configOps.add(1, { op: 'reset_runtime_connection', id });
  }

  /**
   * `mutate` is also told whether the stored settings had a map at all, and
   * may return `undefined` to leave none, so a rollback can restore the file
   * as it was rather than as an empty map.
   */
  private async mutateRuntimeConnections(
    mutate: (
      current: NonNullable<AppConfig['agentConnections']>,
      stored: boolean,
    ) => AppConfig['agentConnections'],
  ): Promise<AppConfig> {
    if (this.mutateAppConfig) {
      return this.mutateAppConfig((current) => ({
        agentConnections: mutate(
          current.agentConnections ?? {},
          current.agentConnections !== undefined,
        ),
      }));
    }
    const current = await this.getAppConfig();
    return this.updateAppConfig({
      agentConnections: mutate(
        current.agentConnections ?? {},
        current.agentConnections !== undefined,
      ),
    });
  }

  private credentialRecoveryAdapter(
    connectionId: string,
  ): ProviderAdapterShape | undefined {
    return this.getProviderAdapters().find((adapter) => {
      const runtimeId = engineIdForAdapter(adapter);
      return (
        runtimeId === connectionId ||
        connectionIdForAdapter(adapter) === connectionId
      );
    });
  }

  private credentialRecoverySettingsId(connectionId: string): string {
    const adapter = this.credentialRecoveryAdapter(connectionId);
    return adapter ? engineIdForAdapter(adapter) : connectionId;
  }

  private credentialRecoveryCapability(connectionId: string) {
    return resolveCredentialProfileApplicationCapability(
      this.credentialRecoveryAdapter(connectionId)?.metadata.recovery,
    );
  }

  private credentialApplicationProjection(
    capability: CredentialProfileApplicationCapability,
    activeProfileRef: string | undefined,
    application: CredentialApplication | undefined,
  ): CredentialProfileApplicationProjection {
    if (!application)
      return { capability, ...(activeProfileRef ? { activeProfileRef } : {}) };
    const outcome =
      application.state === 'reserved' ||
      application.state === 'staged' ||
      application.state === 'commit-pending'
        ? 'staged'
        : application.state === 'adopted'
          ? 'adopted'
          : application.state === 'rolled-back'
            ? 'rolled_back'
            : 'failed';
    return {
      capability,
      ...(activeProfileRef ? { activeProfileRef } : {}),
      ...(application.state === 'reserved' ||
      application.state === 'staged' ||
      application.state === 'commit-pending'
        ? { pendingProfileRef: application.candidateProfileRef }
        : {}),
      outcome,
    };
  }

  private async openCredentialApplication(
    connectionId: string,
    attemptId: string,
  ): Promise<CredentialApplicationClaim | undefined> {
    const claim = this.credentialApplicationClaims.get(attemptId);
    return claim?.application.connectionId === connectionId ? claim : undefined;
  }

  private async mutateCredentialRecovery(
    connectionId: string,
    mutate: (
      state: LegacyCredentialProfileRegistryState,
    ) => LegacyCredentialProfileRegistryState,
  ): Promise<CredentialRecoveryGroupProjection> {
    const connection = await this.getConnection(connectionId);
    if (connection?.kind !== 'agent') {
      throw new Error(`Agent connection '${connectionId}' not found`);
    }
    const capability = this.credentialRecoveryCapability(connectionId);
    const settingsId = this.credentialRecoverySettingsId(connectionId);
    let projected: CredentialRecoveryGroupProjection | undefined;
    await this.mutateRuntimeConnections((agentConnections) => {
      const current = agentConnections[settingsId] ?? {};
      const normalizedCurrent = normalizeCredentialProfileRegistry(
        current.credentialRecovery,
      );
      const requested = mutate(normalizedCurrent);
      const mutated =
        requested.pendingApplication || requested.applicationReceipts?.length
          ? {
              ...requested,
              pendingApplication: undefined,
              applicationReceipts: undefined,
            }
          : requested;
      const credentialRecovery =
        mutated === normalizedCurrent
          ? normalizedCurrent
          : normalizeCredentialProfileRegistry(mutated);
      projected = projectCredentialProfileRegistry(
        credentialRecovery,
        capability,
      );
      if (mutated === normalizedCurrent) return agentConnections;
      return {
        ...agentConnections,
        [settingsId]: { ...current, credentialRecovery },
      };
    });
    // A profile transition can change which Codex account the next pull sees.
    // Never retain a successful snapshot across that account boundary.
    await this.invalidateQuotaSnapshot(connectionId);
    return projected as CredentialRecoveryGroupProjection;
  }

  private async readCredentialRecoveryState(
    connectionId: string,
  ): Promise<LegacyCredentialProfileRegistryState> {
    const appConfig = await this.getAppConfig();
    return normalizeCredentialProfileRegistry(
      appConfig.agentConnections?.[
        this.credentialRecoverySettingsId(connectionId)
      ]?.credentialRecovery,
    );
  }

  private async withCredentialApplicationLock<T>(
    connectionId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const prior =
      this.credentialApplicationWork.get(connectionId) ?? Promise.resolve();
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.credentialApplicationWork.set(connectionId, held);
    await prior;
    try {
      const mutation = await this.credentialApplicationLedger.mutate(
        connectionId,
        work,
      );
      if (mutation.kind !== 'applied')
        throw new Error('Credential profile mutation is busy.');
      return mutation.value;
    } finally {
      release?.();
      if (this.credentialApplicationWork.get(connectionId) === held)
        this.credentialApplicationWork.delete(connectionId);
    }
  }

  /**
   * Old config-backed receipts are imported once into the private ledger and
   * stripped in the same serialized config mutation. Afterwards config owns
   * profile catalog/policy/active selection only; it cannot forge or erase an
   * application obligation through a full-config PUT.
   */
  private async importLegacyCredentialApplications(
    connectionId: string,
  ): Promise<boolean> {
    const existing = this.credentialApplicationLegacyImports.get(connectionId);
    if (existing) return existing;
    const imported = (async () => {
      const state = await this.readCredentialRecoveryState(connectionId);
      const legacy = [
        ...(state.pendingApplication
          ? [{ ...state.pendingApplication, outcome: 'staged' as const }]
          : []),
        ...(state.applicationReceipts ?? []),
      ];
      if (legacy.length === 0) return true;
      for (const application of legacy) {
        const reserved = this.credentialApplicationLedger.start({
          recoveryFingerprint: application.attemptId,
          connectionId,
          candidateProfileRef: application.candidateProfileRef,
          previousProfileRef: state.activeProfileRef,
          now:
            ('recordedAt' in application
              ? application.recordedAt
              : undefined) ?? new Date().toISOString(),
        });
        const claim =
          reserved.kind === 'owner'
            ? reserved.claim
            : await this.openCredentialApplication(
                connectionId,
                application.attemptId,
              );
        // Preserve the source authority if SQLite cannot prove every legacy
        // obligation exists. A later startup can retry safely; stripping now
        // would turn a capacity or storage fault into lost compensation work.
        if (!claim) return false;
        if (reserved.kind !== 'owner') continue;
        const now = new Date().toISOString();
        if (claim.staged(now).kind !== 'applied') return false;
        if (application.outcome === 'adopted')
          if (claim.settle('adopted', now).kind !== 'applied') return false;
        if (application.outcome === 'rolled_back')
          if (claim.settle('rolled-back', now).kind !== 'applied') return false;
        if (application.outcome === 'superseded')
          if (claim.settle('superseded', now).kind !== 'applied') return false;
      }
      await this.mutateCredentialRecovery(connectionId, (current) => ({
        ...current,
        pendingApplication: undefined,
        applicationReceipts: undefined,
      }));
      return true;
    })();
    this.credentialApplicationLegacyImports.set(connectionId, imported);
    try {
      const complete = await imported;
      if (!complete)
        this.credentialApplicationLegacyImports.delete(connectionId);
      return complete;
    } catch (error) {
      this.credentialApplicationLegacyImports.delete(connectionId);
      throw error;
    }
  }

  /**
   * Moves legacy config-backed evidence before routes can accept a config
   * write. This is retryable: incomplete imports deliberately leave their
   * source records intact rather than silently deleting recovery authority.
   */
  async migrateLegacyCredentialApplicationsAtStartup(): Promise<void> {
    const appConfig = await this.getAppConfig();
    const connections = Object.entries(appConfig.agentConnections ?? {})
      .filter(([, connection]) => {
        const recovery = connection?.credentialRecovery as
          | Record<string, unknown>
          | undefined;
        return Boolean(
          recovery &&
            (Object.hasOwn(recovery, 'pendingApplication') ||
              Object.hasOwn(recovery, 'applicationReceipts')),
        );
      })
      .map(([connectionId]) => connectionId);
    for (const connectionId of connections) {
      const imported =
        await this.importLegacyCredentialApplications(connectionId);
      if (!imported) {
        throw new Error(
          `Credential recovery migration for '${connectionId}' is incomplete.`,
        );
      }
    }
  }

  async getCredentialRecovery(
    connectionId: string,
  ): Promise<CredentialRecoveryGroupProjection> {
    // Only its kind is read: that does not need an inspection, which
    // would run the engine's checks a second time for a caller that already
    // resolved the connection.
    const connection = await this.getConnection(connectionId, {
      includePrerequisites: false,
      includeModelCatalog: false,
      includeCommands: false,
    });

    if (connection?.kind !== 'agent') {
      throw new Error(`Agent connection '${connectionId}' not found`);
    }
    await this.importLegacyCredentialApplications(connectionId);
    const appConfig = await this.getAppConfig();
    const settingsId = this.credentialRecoverySettingsId(connectionId);
    const projected = projectCredentialProfileRegistry(
      appConfig.agentConnections?.[settingsId]?.credentialRecovery,
      this.credentialRecoveryCapability(connectionId),
    );
    return {
      ...projected,
      application: this.credentialApplicationProjection(
        this.credentialRecoveryCapability(connectionId),
        projected.application.activeProfileRef,
        this.credentialApplicationLedger.latest(connectionId),
      ),
    };
  }

  async upsertCredentialProfile(
    connectionId: string,
    profile: CredentialProfile,
  ): Promise<CredentialRecoveryGroupProjection> {
    return this.mutateCredentialRecovery(
      connectionId,
      (state) => upsertCredentialProfile(state, profile).state,
    );
  }

  async deleteCredentialProfile(
    connectionId: string,
    ref: string,
  ): Promise<CredentialRecoveryGroupProjection> {
    return this.withCredentialApplicationLock(connectionId, async () => {
      const obligation = this.credentialApplicationLedger.latest(connectionId);
      if (
        obligation &&
        (obligation.candidateProfileRef === ref ||
          obligation.previousProfileRef === ref)
      ) {
        throw new Error(
          'Credential profile is referenced by an unresolved application.',
        );
      }
      return this.mutateCredentialRecovery(
        connectionId,
        (state) => deleteCredentialProfile(state, ref).state,
      );
    });
  }

  /** Replaces a profile's non-secret env overlay; `{}` clears it. */
  async setCredentialProfileEnv(
    connectionId: string,
    ref: string,
    env: Record<string, string>,
  ): Promise<CredentialRecoveryGroupProjection> {
    return this.mutateCredentialRecovery(
      connectionId,
      (state) => setCredentialProfileEnv(state, ref, env).state,
    );
  }

  async setCredentialProfileEnrollment(
    connectionId: string,
    ref: string,
    enrolled: boolean,
  ): Promise<CredentialRecoveryGroupProjection> {
    return this.mutateCredentialRecovery(
      connectionId,
      (state) => setCredentialProfileEnrollment(state, ref, enrolled).state,
    );
  }

  async setCredentialRecoveryAutomaticPolicy(
    connectionId: string,
    automatic: boolean,
    allowancePreference?: AllowanceRoutingPreference | null,
  ): Promise<CredentialRecoveryGroupProjection> {
    if (
      automatic &&
      this.credentialRecoveryCapability(connectionId) === 'unsupported'
    ) {
      throw new Error(
        'Automatic credential recovery is unsupported for this connection.',
      );
    }
    return this.mutateCredentialRecovery(
      connectionId,
      (state) =>
        setCredentialRecoveryAutomaticPolicy(
          state,
          automatic,
          allowancePreference,
        ).state,
    );
  }

  async stageCredentialProfileApplication(
    connectionId: string,
    input: { candidateProfileRef: string; attemptId: string },
  ): Promise<CredentialProfileApplicationProjection> {
    return this.withCredentialApplicationLock(connectionId, () =>
      this.stageCredentialProfileApplicationUnlocked(connectionId, input),
    );
  }

  /** Caller holds the connection-scoped application lock. */
  private async stageCredentialProfileApplicationUnlocked(
    connectionId: string,
    input: { candidateProfileRef: string; attemptId: string },
  ): Promise<CredentialProfileApplicationProjection> {
    const current = await this.getCredentialRecovery(connectionId);
    const reserved = this.credentialApplicationLedger.start({
      recoveryFingerprint: input.attemptId,
      connectionId,
      candidateProfileRef: input.candidateProfileRef,
      previousProfileRef: current.application.activeProfileRef,
      now: new Date().toISOString(),
    });
    if (reserved.kind !== 'owner') return current.application;
    this.credentialApplicationClaims.set(input.attemptId, reserved.claim);
    // Another ConnectionService process may delete a profile after our first
    // config read. SQLite owns the reservation, but config is a separate
    // durable store, so verify the candidate again before exposing/staging it.
    const afterReserve = await this.readCredentialRecoveryState(connectionId);
    if (
      !afterReserve.profiles?.some(
        (profile) => profile.ref === input.candidateProfileRef,
      )
    ) {
      const now = new Date().toISOString();
      if (reserved.claim.settle('rolled-back', now).kind === 'applied')
        reserved.claim.acknowledge(now);
      this.credentialApplicationClaims.delete(input.attemptId);
      return current.application;
    }
    if (reserved.claim.staged(new Date().toISOString()).kind !== 'applied') {
      return current.application;
    }
    return this.credentialApplicationProjection(
      this.credentialRecoveryCapability(connectionId),
      current.application.activeProfileRef,
      { ...reserved.claim.application, state: 'staged' },
    );
  }

  /**
   * Manual application shares the exact same atomic staging transition as
   * recovery. It intentionally does not dispatch a verification turn: a UI,
   * API, or CLI caller must arrange that explicit/billable action and only
   * commit after its correlated completion.
   */
  private async beginCredentialProfileApplication(
    connectionId: string,
    candidateProfileRef: string,
  ): Promise<CredentialProfileApplicationAttempt> {
    const attempt: CredentialProfileApplicationAttempt = {
      connectionId,
      attemptId: randomUUID(),
      candidateProfileRef,
      capability: this.credentialRecoveryCapability(connectionId),
    };
    const application = await this.stageCredentialProfileApplication(
      connectionId,
      attempt,
    );
    if (
      application.outcome !== 'staged' ||
      application.pendingProfileRef !== candidateProfileRef
    ) {
      credentialProfileApplication.add(1, {
        source: 'manual',
        capability: application.capability,
        outcome: 'rejected',
        scope: 'not_applicable',
        reason:
          application.capability === 'unsupported' ? 'unsupported' : 'conflict',
      });
      throw new Error('Credential profile application could not be staged.');
    }
    credentialProfileApplication.add(1, {
      source: 'manual',
      capability: application.capability,
      outcome: 'staged',
      scope: 'not_applicable',
      reason: 'requested',
    });
    return attempt;
  }

  /**
   * Explicit, billable manual application. The one-turn provider smoke is the
   * adoption proof: process start alone never changes the active credential profile.
   */
  async applyCredentialProfile(
    connectionId: string,
    candidateProfileRef: string,
    options: { confirmed: boolean; timeoutMs?: number },
  ): Promise<CredentialProfileApplicationProjection> {
    if (!options.confirmed) {
      throw new Error(
        'Explicit confirmation is required because credential application sends one potentially billable chat turn.',
      );
    }
    const attempt = await this.beginCredentialProfileApplication(
      connectionId,
      candidateProfileRef,
    );
    try {
      await this.runCredentialProfileSmoke(attempt, options);
    } catch {
      return this.rollbackManualCredentialProfileApplication(attempt);
    }
    return this.commitManualCredentialProfileApplication(attempt);
  }

  private async runCredentialProfileSmoke(
    attempt: CredentialProfileApplicationAttempt,
    options: { timeoutMs?: number },
  ): Promise<void> {
    const connection = await this.getConnection(attempt.connectionId);
    const provider = connection?.config.provider as EngineId | undefined;
    if (
      connection?.kind !== 'agent' ||
      !connection.enabled ||
      !connection.capabilities.includes('agent-runtime') ||
      !provider ||
      !this.smokeRunner
    ) {
      throw new Error(
        'Credential profile application cannot run a provider smoke.',
      );
    }
    const result = await this.smokeRunner({
      connectionId: attempt.connectionId,
      provider,
      ...(typeof connection.config.defaultModel === 'string'
        ? { modelId: connection.config.defaultModel }
        : {}),
      cwd: await this.smokeWorkingDirectory(attempt.connectionId),
      credentialProfileRef: attempt.candidateProfileRef,
      timeoutMs: Math.max(5_000, Math.min(options.timeoutMs ?? 45_000, 60_000)),
    });
    if (!result.ok) throw new Error('Credential profile adoption failed.');
  }

  private async commitManualCredentialProfileApplication(
    attempt: CredentialProfileApplicationAttempt,
  ): Promise<CredentialProfileApplicationProjection> {
    const committed = await this.confirmCredentialProfileApplication(
      attempt.connectionId,
      attempt.attemptId,
    );
    if (!committed)
      throw new Error('Credential profile application completion is stale.');
    const application = (await this.getCredentialRecovery(attempt.connectionId))
      .application;
    credentialProfileApplication.add(1, {
      source: 'manual',
      capability: attempt.capability,
      outcome: 'adopted',
      scope: 'not_applicable',
      reason: 'requested',
    });
    return application;
  }

  private async rollbackManualCredentialProfileApplication(
    attempt: CredentialProfileApplicationAttempt,
  ): Promise<CredentialProfileApplicationProjection> {
    const rolledBack = await this.confirmCredentialProfileRollback(
      attempt.connectionId,
      attempt.attemptId,
    ).catch(() => false);
    const application = (await this.getCredentialRecovery(attempt.connectionId))
      .application;
    credentialProfileApplication.add(1, {
      source: 'manual',
      capability: attempt.capability,
      outcome: rolledBack ? 'rolled_back' : 'failed',
      scope: 'not_applicable',
      reason: rolledBack ? 'adoption_failed' : 'conflict',
    });
    return application;
  }

  /**
   * Selects and stages one automatic candidate in the same config mutation.
   * The selector is the only account-switch decision point; it returns no
   * candidate identity for every refusal.
   */
  async stageAutomaticCredentialProfileApplication(
    connectionId: string,
    failure: ClassifiedConnectionFailure,
    attemptId: ReturnType<typeof randomUUID> = randomUUID(),
    /** A person's "Continue on <label>": stage exactly this profile. */
    consentedProfileRef?: string,
  ): Promise<CredentialProfileApplicationAttempt | undefined> {
    return this.withCredentialApplicationLock(connectionId, async () => {
      const capability = this.credentialRecoveryCapability(connectionId);
      if (capability !== 'restart_resume') {
        credentialProfileApplication.add(1, {
          source: 'recovery',
          capability,
          outcome: 'rejected',
          scope: failure.scope,
          reason: 'unsupported',
        });
        return undefined;
      }
      const result = await this.stageAutomaticCredentialProfileTransition(
        connectionId,
        failure,
        capability,
        attemptId,
        consentedProfileRef,
      );
      if (result.attempt) return result.attempt;
      credentialProfileApplication.add(1, {
        source: 'recovery',
        capability,
        outcome: 'rejected',
        scope: failure.scope,
        reason: result.refusalReason ?? 'conflict',
      });
      return undefined;
    });
  }

  private async stageAutomaticCredentialProfileTransition(
    connectionId: string,
    failure: ClassifiedConnectionFailure,
    capability: CredentialProfileApplicationCapability,
    attemptId: ReturnType<typeof randomUUID>,
    consentedProfileRef?: string,
  ): Promise<AutomaticCredentialProfileStageResult> {
    const state = await this.readCredentialRecoveryState(connectionId);
    if (consentedProfileRef !== undefined)
      return this.stageConsentedCredentialProfileTransition(
        connectionId,
        failure,
        capability,
        attemptId,
        state,
        consentedProfileRef,
      );
    const candidates = (state.group?.enrolledProfileRefs ?? []).filter(
      (ref) => ref !== state.activeProfileRef,
    );
    // #2966: prefer the first enrolled candidate that routes like the active
    // profile. When none does, offer the first anyway so the selector refuses
    // it as `environment_mismatch` rather than reporting "not enrolled".
    const profileOf = (ref: string | undefined) =>
      state.profiles.find((profile) => profile.ref === ref);
    const active = profileOf(state.activeProfileRef);
    const adapter = this.credentialRecoveryAdapter(connectionId);
    const eligible = candidates.filter(
      (ref) =>
        selectCredentialRecoveryCandidate({
          capability: adapter?.metadata.recovery,
          failure,
          policy: state.policy,
          group: state.group,
          activeProfileRef: state.activeProfileRef,
          candidateProfileRef: ref,
          profiles: state.profiles,
        }).outcome === 'selected',
    );
    const observations: Array<{
      profileRef: string;
      snapshot?: ConnectionQuotaSnapshot;
    }> = [];
    const readQuota = adapter?.readQuotaSnapshot?.bind(adapter);
    if (state.policy.allowancePreference && readQuota) {
      const byProfile = new Map<string, ConnectionQuotaSnapshot>();
      await mapWithConcurrency(eligible, 4, async (profileRef) => {
        try {
          const result = await readQuota({
            connectionId,
            credentialProfileRef: profileRef,
          });
          if (result.kind === 'snapshot')
            byProfile.set(profileRef, result.snapshot);
        } catch {
          /* Unavailable evidence preserves enrollment order. */
        }
      });
      observations.push(
        ...eligible.map((profileRef) => ({
          profileRef,
          snapshot: byProfile.get(profileRef),
        })),
      );
    }
    if (observations.length > 0) {
      const current = await this.readCredentialRecoveryState(connectionId);
      const admission = (value: typeof state) =>
        JSON.stringify({
          activeProfileRef: value.activeProfileRef,
          profiles: value.profiles.map(({ ref, env, envInvalid }) => ({
            ref,
            env,
            envInvalid,
          })),
          group: value.group,
          policy: value.policy,
        });
      if (admission(current) !== admission(state))
        return { refusalReason: 'conflict' };
    }
    const allowance =
      state.policy.allowancePreference && adapter
        ? selectExpiringAllowance({
            candidates: observations,
            preference: state.policy.allowancePreference,
            connectionId,
            provider: adapter.provider,
            now: Date.now(),
          })
        : undefined;
    const preferred = allowance?.preferredProfileRef;
    const eligibleFallbacks = eligible.filter(
      (ref) => !allowance?.excludedProfileRefs.includes(ref),
    );
    if (eligible.length > 0 && eligibleFallbacks.length === 0)
      return { refusalReason: 'insufficient_allowance' };
    const candidateProfileRef =
      preferred ??
      eligibleFallbacks[0] ??
      candidates.find((ref) =>
        credentialProfilesRouteAlike(profileOf(ref), active),
      ) ??
      candidates[0];

    const selection = selectCredentialRecoveryCandidate({
      capability:
        this.credentialRecoveryAdapter(connectionId)?.metadata.recovery,
      failure,
      policy: state.policy,
      group: state.group,
      activeProfileRef: state.activeProfileRef,
      candidateProfileRef,
      profiles: state.profiles,
    });
    if (selection.outcome !== 'selected')
      return { refusalReason: selection.reason };
    if (state.policy.allowancePreference)
      logger.debug('Credential recovery candidate ordering resolved', {
        reason: preferred ? 'allowance-expiry' : 'allowance-unavailable',
      });
    const attempt: CredentialProfileApplicationAttempt = {
      connectionId,
      attemptId,
      candidateProfileRef: selection.candidateProfileRef,
      capability,
    };
    const application = await this.stageCredentialProfileApplicationUnlocked(
      connectionId,
      attempt,
    );
    return application.outcome === 'staged' &&
      application.pendingProfileRef === attempt.candidateProfileRef
      ? { attempt }
      : { refusalReason: 'conflict' };
  }

  /**
   * A person's "Continue on <label>" on a usage-limit stop: the one profile
   * they chose, through the same selector as automatic recovery with only the
   * `automatic` opt-in replaced by their consent. No allowance ranking: the
   * person picked the account.
   */
  private async stageConsentedCredentialProfileTransition(
    connectionId: string,
    failure: ClassifiedConnectionFailure,
    capability: CredentialProfileApplicationCapability,
    attemptId: ReturnType<typeof randomUUID>,
    state: LegacyCredentialProfileRegistryState,
    candidateProfileRef: string,
  ): Promise<AutomaticCredentialProfileStageResult> {
    const selection = selectCredentialRecoveryCandidate({
      capability:
        this.credentialRecoveryAdapter(connectionId)?.metadata.recovery,
      failure,
      policy: state.policy,
      group: state.group,
      activeProfileRef: state.activeProfileRef,
      candidateProfileRef,
      profiles: state.profiles,
      consented: true,
    });
    if (selection.outcome !== 'selected')
      return { refusalReason: selection.reason };
    const attempt: CredentialProfileApplicationAttempt = {
      connectionId,
      attemptId,
      candidateProfileRef: selection.candidateProfileRef,
      capability,
    };
    const application = await this.stageCredentialProfileApplicationUnlocked(
      connectionId,
      attempt,
    );
    return application.outcome === 'staged' &&
      application.pendingProfileRef === attempt.candidateProfileRef
      ? { attempt }
      : { refusalReason: 'conflict' };
  }

  /**
   * The profiles a usage-limit stop on this connection may be continued on:
   * enrolled, not active, and selectable with the person's consent for an
   * account-scoped limit. Empty when the connection cannot switch profiles.
   */
  async listUsageLimitContinueOnProfiles(
    connectionId: string,
  ): Promise<UsageLimitContinueOnProfile[]> {
    const capability = this.credentialRecoveryCapability(connectionId);
    // Staging only applies `restart_resume` (see the automatic path).
    if (capability !== 'restart_resume') return [];
    const state = await this.readCredentialRecoveryState(connectionId);
    const adapter = this.credentialRecoveryAdapter(connectionId);
    const failure: ClassifiedConnectionFailure = {
      kind: 'rate-limit',
      scope: 'account',
      timing: {},
      usageLimit: true,
    };
    return (state.group?.enrolledProfileRefs ?? [])
      .filter(
        (ref) =>
          selectCredentialRecoveryCandidate({
            capability: adapter?.metadata.recovery,
            failure,
            policy: state.policy,
            group: state.group,
            activeProfileRef: state.activeProfileRef,
            candidateProfileRef: ref,
            profiles: state.profiles,
            consented: true,
          }).outcome === 'selected',
      )
      .map((ref) => {
        const label = state.profiles.find(
          (profile) => profile.ref === ref,
        )?.label;
        return label ? { ref, label } : { ref };
      });
  }

  async commitCredentialProfileApplication(
    connectionId: string,
    attemptId: string,
  ): Promise<CredentialProfileApplicationProjection> {
    await this.settleCredentialProfileApplication(
      connectionId,
      attemptId,
      'commit',
    );
    return (await this.getCredentialRecovery(connectionId)).application;
  }

  /** Returns false for a stale/superseded completion without disturbing it. */
  async confirmCredentialProfileApplication(
    connectionId: string,
    attemptId: string,
  ): Promise<boolean> {
    return (
      (
        await this.settleCredentialProfileApplication(
          connectionId,
          attemptId,
          'commit',
        )
      ).kind === 'adopted'
    );
  }

  /**
   * Total exact settlement for automatic recovery. The registry owns both the
   * durable write and its restart-visible receipt, so a post-write throw is
   * read back as an idempotent fact instead of guessed from an exception.
   */
  async settleCredentialProfileApplication(
    connectionId: string,
    attemptId: string,
    action: 'commit' | 'rollback',
  ): Promise<
    CredentialProfileApplicationSettlement | { kind: 'indeterminate' }
  > {
    let candidateProfileRef: string | undefined;
    try {
      const claim = await this.openCredentialApplication(
        connectionId,
        attemptId,
      );
      if (!claim) return { kind: 'indeterminate' };
      const transition = claim.settle(
        action === 'commit' ? 'commit-pending' : 'rolled-back',
        new Date().toISOString(),
      );
      if (transition.kind === 'applied') {
        if (action === 'commit') {
          candidateProfileRef = claim.application.candidateProfileRef;
          await this.mutateCredentialRecovery(connectionId, (state) => ({
            ...state,
            activeProfileRef: claim.application.candidateProfileRef,
            pendingApplication: undefined,
            applicationReceipts: undefined,
          }));
          if (
            claim.settle('adopted', new Date().toISOString()).kind !== 'applied'
          ) {
            return { kind: 'indeterminate' };
          }
        }
        return action === 'commit'
          ? { kind: 'adopted' }
          : { kind: 'rolled-back' };
      }
      return this.inspectCredentialProfileApplication(
        connectionId,
        attemptId,
        action,
      );
    } catch {
      // Config persistence may report after it durably adopted the exact
      // candidate. Read that non-secret fact back before classifying a commit
      // as unknown; retrying profile mutation after this boundary is unsafe.
      if (action === 'commit' && candidateProfileRef) {
        try {
          const state = await this.readCredentialRecoveryState(connectionId);
          if (state.activeProfileRef === candidateProfileRef) {
            const reopened = await this.openCredentialApplication(
              connectionId,
              attemptId,
            );
            if (
              reopened?.settle('adopted', new Date().toISOString()).kind ===
              'applied'
            )
              return { kind: 'adopted' };
            return { kind: 'already-adopted' };
          }
        } catch {
          // The durable registry remains commit-pending for exact startup
          // inspection; never infer a rollback from a failed readback.
        }
      }
      return { kind: 'indeterminate' };
    }
  }

  async inspectCredentialProfileApplication(
    connectionId: string,
    attemptId: string,
    _action: 'commit' | 'rollback' = 'commit',
  ): Promise<
    CredentialProfileApplicationSettlement | { kind: 'indeterminate' }
  > {
    try {
      const connection = await this.getConnection(connectionId);
      if (connection?.kind !== 'agent') return { kind: 'indeterminate' };
      const claim = await this.openCredentialApplication(
        connectionId,
        attemptId,
      );
      if (!claim) return { kind: 'indeterminate' };
      const state = claim.application.state;
      if (state === 'adopted') return { kind: 'adopted' };
      if (state === 'rolled-back') return { kind: 'rolled-back' };
      if (state === 'superseded') return { kind: 'superseded' };
      if (state === 'staged' || state === 'reserved') return { kind: 'staged' };
      return { kind: 'indeterminate' };
    } catch {
      return { kind: 'indeterminate' };
    }
  }

  /** Startup receives this opaque handle from EventStore's private join. */
  private async inspectCredentialApplicationHandle(
    connectionId: string,
    application: CredentialApplicationHandle,
    _action: 'commit' | 'rollback',
  ): Promise<
    CredentialProfileApplicationSettlement | { kind: 'indeterminate' }
  > {
    const connection = await this.getConnection(connectionId);
    if (connection?.kind !== 'agent') return { kind: 'indeterminate' };
    switch (application.application.state) {
      case 'adopted':
        return { kind: 'adopted' };
      case 'rolled-back':
        return { kind: 'rolled-back' };
      case 'superseded':
        return { kind: 'superseded' };
      case 'reserved':
      case 'staged':
        return { kind: 'staged' };
      default:
        return { kind: 'indeterminate' };
    }
  }

  private async settleCredentialApplicationHandle(
    connectionId: string,
    application: CredentialApplicationHandle,
    action: 'commit' | 'rollback',
  ): Promise<
    CredentialProfileApplicationSettlement | { kind: 'indeterminate' }
  > {
    const now = new Date().toISOString();
    if (action === 'rollback')
      return application.settle('rolled-back', now).kind === 'applied'
        ? { kind: 'rolled-back' }
        : { kind: 'indeterminate' };
    if (application.settle('commit-pending', now).kind !== 'applied')
      return { kind: 'indeterminate' };
    try {
      await this.mutateCredentialRecovery(connectionId, (state) => ({
        ...state,
        activeProfileRef: application.application.candidateProfileRef,
        pendingApplication: undefined,
        applicationReceipts: undefined,
      }));
      return application.settle('adopted', new Date().toISOString()).kind ===
        'applied'
        ? { kind: 'adopted' }
        : { kind: 'indeterminate' };
    } catch {
      const state = await this.readCredentialRecoveryState(connectionId).catch(
        () => undefined,
      );
      if (
        state?.activeProfileRef === application.application.candidateProfileRef
      ) {
        application.settle('adopted', new Date().toISOString());
        return { kind: 'already-adopted' };
      }
      return { kind: 'indeterminate' };
    }
  }

  private async acknowledgeCredentialApplicationHandle(
    connectionId: string,
    application: CredentialApplicationHandle,
  ): Promise<{ kind: 'applied' } | { kind: 'unavailable' }> {
    if ((await this.getConnection(connectionId))?.kind !== 'agent')
      return { kind: 'unavailable' };
    return application.acknowledge(new Date().toISOString()).kind === 'applied'
      ? { kind: 'applied' }
      : { kind: 'unavailable' };
  }

  /** A receipt is deleted only after the owning recovery has a durable terminal. */
  async acknowledgeCredentialProfileApplication(
    connectionId: string,
    attemptId: string,
  ): Promise<{ kind: 'applied' } | { kind: 'unavailable' }> {
    try {
      const claim = await this.openCredentialApplication(
        connectionId,
        attemptId,
      );
      if (!claim) return { kind: 'unavailable' };
      return claim.acknowledge(new Date().toISOString()).kind === 'applied'
        ? { kind: 'applied' }
        : { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  /** Returns false for a stale/superseded rollback without disturbing it. */
  async confirmCredentialProfileRollback(
    connectionId: string,
    attemptId: string,
  ): Promise<boolean> {
    return (
      (
        await this.settleCredentialProfileApplication(
          connectionId,
          attemptId,
          'rollback',
        )
      ).kind === 'rolled-back'
    );
  }

  async testConnection(id: string): Promise<{
    healthy: boolean;
    status: ConnectionStatus;
    prerequisites: Prerequisite[];
    reason?: string;
    checkedAt?: string;
  }> {
    const connection = await this.getConnection(id);
    if (!connection) {
      throw new Error(`Connection '${id}' not found`);
    }

    if (connection.kind === 'model') {
      const providerConnection = this.providerService
        .listProviderConnections()
        .find((candidate) => candidate.id === id);
      if (!providerConnection) {
        throw new Error(`Connection '${id}' not found`);
      }

      const llmProvider = createLLMProvider(providerConnection);
      let outcome: ModelCheckOutcome;
      if (llmProvider) {
        // `healthCheck` is still the declared health contract (and carries the
        // provider metric), but it answers a bare boolean — exactly the
        // information the user needs and never got: "✗ Connection failed" with
        // no reason, no HTTP code and no remediation (RT-06). On the failure
        // path only, re-ask the same question so the answer can be classified
        // without quoting the transport error.
        outcome = (await this.providerService.checkHealth(
          llmProvider,
          providerConnection.type,
        ))
          ? { status: 'passed' }
          : await this.probeModelConnection(llmProvider, providerConnection);
      } else if (hasRequiredMissing(connection.prerequisites)) {
        outcome = {
          status: 'failed',
          publicReason:
            'This connection is missing required setup, so Station cannot reach the provider.',
        };
      } else {
        outcome = { status: 'passed' };
      }
      const healthy = outcome.status === 'passed';
      const reason = healthy
        ? undefined
        : (connectionUnusableReason(providerConnection) ??
          outcome.publicReason);
      if (!healthy && outcome.diagnostic) {
        logger.debug('A saved provider check did not pass', {
          type: providerConnection.type,
          status: outcome.status,
          diagnostic: outcome.diagnostic,
        });
      }
      // RT-06: the outcome is recorded against the configuration it observed,
      // so the connection view, the hub card and the provider page all read
      // one derivation instead of the prerequisite guess.
      const checkedAt = new Date().toISOString();
      this.testedModelConnections.set(id, checkedAt);
      this.recordModelCheck(id, {
        configurationFingerprint: connectionFingerprint(providerConnection),
        checkedAt,
        status: outcome.status,
        ...(reason ? { reason } : {}),
        source: 'explicit-test',
      });
      // A proxy or custom endpoint is routed to by format, so its formats are
      // asked again whenever it is checked and has answered. A service preset
      // is never asked: its key is not sent to routes it does not use.
      if (
        providerConnection.type === 'openai-compat' &&
        (providerConnection.config.apiFormat !== undefined ||
          providerConnection.config.isProxy === true) &&
        (outcome.status === 'passed' ||
          outcome.status === 'catalog-unavailable')
      ) {
        await this.checkSavedFormats(id).catch(() => undefined);
      }
      this.invalidateModelInventory();
      return {
        healthy,
        // Review M2: this used to fall back to the STORED status, so a
        // refused test answered `{ healthy: false, status: 'ready' }` — an
        // internally inconsistent payload for any direct API/SDK consumer,
        // and the same saved-string-as-readiness claim the rest of this
        // change removes. The status is re-derived from the receipt just
        // written, so the endpoint cannot contradict the connection view a
        // refetch is about to show.
        status: this.statusFromCheck(connection, healthy),
        prerequisites: connection.prerequisites,
        checkedAt,
        ...(reason ? { reason } : {}),
      };
    }

    return {
      healthy: !hasRequiredMissing(connection.prerequisites),
      status: connection.status,
      prerequisites: connection.prerequisites,
    };
  }

  /** The digest a check and the save it leads to agree on: address, named format, key. */
  private preSaveFormatsKey(config: Record<string, unknown>): string {
    const text = (value: unknown) =>
      typeof value === 'string' ? value.trim() : '';
    return createHash('sha256')
      .update(
        JSON.stringify([
          text(config.baseUrl).replace(/\/+$/, ''),
          text(config.apiFormat),
          text(config.apiKey),
        ]),
      )
      .digest('hex');
  }

  private rememberPreSaveFormats(
    config: Record<string, unknown>,
    formats: Record<ProviderApiFormat, ProviderFormatAnswer>,
    checkedAt: string,
  ): void {
    const now = Date.now();
    for (const [key, entry] of this.preSaveFormats)
      if (entry.expiresAt <= now) this.preSaveFormats.delete(key);
    // Newest last: past the cap the oldest check is the one forgotten.
    while (this.preSaveFormats.size >= PRE_SAVE_FORMATS_LIMIT) {
      const oldest = this.preSaveFormats.keys().next().value;
      if (oldest === undefined) break;
      this.preSaveFormats.delete(oldest);
    }
    this.preSaveFormats.set(this.preSaveFormatsKey(config), {
      checkedAt,
      expiresAt: now + PRE_SAVE_FORMATS_MS,
      formats,
    });
  }

  /**
   * A provider as it is saved, with what its own check just saw of its formats.
   * Only a check of this exact address, named format and key counts: the answers
   * come from what this process observed, never from the request.
   */
  private withCheckedFormats(
    connection: ProviderConnectionConfig,
  ): ProviderConnectionConfig {
    if (connection.type !== 'openai-compat') return connection;
    const seen = this.preSaveFormats.get(
      this.preSaveFormatsKey(connection.config),
    );
    if (!seen || seen.expiresAt <= Date.now()) return connection;
    // The answers are taken at the credential revision this save will carry,
    // so the revision is settled before the record is built.
    const config = settleCredentialRevision(
      this.providerService
        .listProviderConnections()
        .find((candidate) => candidate.id === connection.id)?.config,
      connection.config,
    );
    return {
      ...connection,
      config: {
        ...config,
        [FORMAT_EVIDENCE_FIELD]: buildFormatEvidence(
          config,
          seen.formats,
          seen.checkedAt,
        ),
      },
    };
  }

  /**
   * Which request formats a saved OpenAI-compatible provider answers, asked
   * now with the key and address it was saved with, and kept with the provider
   * for this exact configuration: an edit to the address, the named format or
   * the key retires the answers. Every request goes through the check's
   * destination policy and never follows a redirect.
   */
  async checkSavedFormats(
    id: string,
    options: {
      signal?: AbortSignal;
      forEngineRoute?: boolean;
      /** The provider as a launch read it: asked as that, not as read again. */
      asked?: ProviderConnectionConfig;
    } = {},
  ): Promise<{
    formats: Record<ProviderApiFormat, ProviderFormatAnswer>;
    checkedAt: string;
  }> {
    const connection =
      options.asked ??
      this.providerService
        .listProviderConnections()
        .find((candidate) => candidate.id === id);
    if (!connection) throw new Error(`Connection '${id}' not found`);
    const address =
      typeof connection.config.baseUrl === 'string'
        ? connection.config.baseUrl.trim()
        : '';
    if (connection.type !== 'openai-compat' || !address) {
      throw new Error('Only a provider with an address has request formats.');
    }
    // A person may ask only of a proxy or an address they added themselves: a
    // service preset's key is never sent to routes the preset does not use.
    // The gate on saving an engine's route is Station asking for that save, of
    // the address that save names, and asks of any saved address.
    if (
      !options.forEngineRoute &&
      connection.config.isProxy !== true &&
      typeof connection.config.apiFormat !== 'string'
    ) {
      throw new Error(
        'Only a provider added by its address, or a proxy, has request formats.',
      );
    }
    const apiKey =
      typeof connection.config.apiKey === 'string'
        ? connection.config.apiKey.trim()
        : '';
    const formats = await detectProviderFormats(
      {
        address,
        ...(apiKey ? { apiKey } : {}),
        fetch: createProviderCheckFetch(),
      },
      AbortSignal.any([
        AbortSignal.timeout(CHECK_BEFORE_SAVE_DEADLINE_MS),
        ...(options.signal ? [options.signal] : []),
      ]),
    );
    const checkedAt = new Date().toISOString();
    // The write waits on the provider file's own lock, which another writer may
    // hold. It is given only the time the caller has left, so a check made under
    // the app-config queue never holds that queue past its deadline.
    await settleWithin(
      this.keepFormatEvidence(connection, formats, checkedAt),
      options.signal,
    );
    this.invalidateModelInventory();
    return { formats, checkedAt };
  }

  /**
   * Keep what a check saw with the provider it was asked of. The answers are
   * compared and written under the provider file's lock, against the record as
   * it is stored once that lock is held: only if it is still the configuration
   * they were asked of (address, named format, key and credential revision) do
   * the answers join it, and then only the evidence fields are set on that
   * fresh record. A provider edited while the write waited, however late the
   * write lands, keeps its edit and gets no answers; and a failed write loses
   * only the stored copy, never the answer the caller is about to read.
   */
  private async keepFormatEvidence(
    asked: ProviderConnectionConfig,
    formats: Record<ProviderApiFormat, ProviderFormatAnswer>,
    checkedAt: string,
  ): Promise<void> {
    try {
      await this.providerService.updateProviderConnection(
        asked.id,
        (stored) => {
          if (
            !stored ||
            !stillTheCheckedConfiguration(asked.config, stored.config)
          )
            return undefined;
          // The answers are taken at the credential revision the save will carry.
          const config = settleCredentialRevision(stored.config, stored.config);
          return {
            ...stored,
            config: {
              ...config,
              [FORMAT_EVIDENCE_FIELD]: buildFormatEvidence(
                config,
                formats,
                checkedAt,
              ),
            },
          };
        },
      );
    } catch (error) {
      logger.debug('Station could not keep a provider format check.', {
        error: errorMessage(error),
      });
    }
  }

  /**
   * An engine routed through a proxy was last asked at most this long ago. A
   * write that arrives with the question already settled by a moment-ago answer
   * for the same proxy configuration does not ask it again.
   */
  private readonly recentRouteAnswers = new Map<string, number>();

  /**
   * A route to an engine is allowed only to a proxy that answers its format.
   * `reuseRecent` accepts a yes this write's own earlier question just got.
   */
  private async assertProxyAnswersEngineFormat(
    engine: string,
    proxyId: string,
    {
      reuseRecent = false,
      signal,
    }: { reuseRecent?: boolean; signal?: AbortSignal } = {},
  ): Promise<void> {
    if (!engineNeedsProxyFormat(engine)) return;
    const proxy = this.providerService
      .listProviderConnections()
      .find((candidate) => candidate.id === proxyId);
    const key = proxy
      ? `${engine}|${proxyId}|${connectionFingerprint(proxy)}`
      : undefined;
    if (
      reuseRecent &&
      key &&
      (this.recentRouteAnswers.get(key) ?? 0) > Date.now()
    )
      return;
    let answer: ProviderFormatAnswer;
    try {
      answer = (
        await this.checkSavedFormats(proxyId, {
          forEngineRoute: true,
          ...(signal ? { signal } : {}),
        })
      ).formats[ENGINE_PROXY_FORMAT[engine]];
    } catch (error) {
      // A refused destination or a deadline is a check that could not tell.
      if (error instanceof Error && /not found/i.test(error.message))
        throw error;
      answer = 'unknown';
    }
    if (answer !== 'answers') throw proxyFormatRefusal(engine, answer);
    if (key) {
      this.recentRouteAnswers.set(key, Date.now() + RECENT_ROUTE_ANSWER_MS);
      for (const [stale, until] of this.recentRouteAnswers)
        if (until <= Date.now()) this.recentRouteAnswers.delete(stale);
    }
  }

  /**
   * The one question every writer of an engine's proxy route has to pass: for
   * each engine the config writer is about to point at a proxy it was not
   * pointed at, does that proxy answer the engine's format? A route that does
   * not change is not asked again, so a rename or a model edit never waits on
   * the network. Called by the config writer itself (`ConfigLoader`), which is
   * where the connection route, `PUT /config/app`, `station config set` and
   * Station Control's `update_config` all converge.
   */
  async assertEngineRoutesAnswer(
    before: AppConfig['agentConnections'],
    after: AppConfig['agentConnections'],
  ): Promise<void> {
    const changed = Object.keys(ENGINE_PROXY_FORMAT).flatMap((engine) => {
      const next = after?.[engine]?.config?.proxyConnectionId;
      if (typeof next !== 'string' || !next) return [];
      if (next === before?.[engine]?.config?.proxyConnectionId) return [];
      return [{ engine, proxyId: next }];
    });
    if (changed.length === 0) return;
    // The prerequisites every writer of a route meets, before any network: an
    // existing, enabled, OpenAI-compatible provider with a valid address and a
    // key. The dedicated route asks the same question in the same words.
    const connections = this.providerService.listProviderConnections();
    for (const { proxyId } of changed)
      resolveEngineProxy({ proxyConnectionId: proxyId }, connections);
    // One deadline for the whole guard, both engines together: it runs while
    // the config queue is held, so nothing behind it waits any longer.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), ROUTE_GUARD_DEADLINE_MS);
    try {
      for (const { engine, proxyId } of changed) {
        await this.assertProxyAnswersEngineFormat(engine, proxyId, {
          reuseRecent: true,
          signal: deadline.signal,
        });
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * A route loaded from the stored config is active only once Station has seen
   * its proxy answer the engine's format for its current configuration. Anything
   * written through a writer was asked before it was saved, and that answer is
   * stored with the provider; a route that arrives any other way (a file edited
   * by hand, a config from before this was asked, a proxy whose key or address
   * changed under it) has no such answer, and is asked once, before the first
   * launch through it. A proxy that does not answer is a refused launch, in a
   * fixed sentence that says where to check it: Station never launches the
   * engine on another connection in its place.
   */
  async assertEngineRouteChecked(
    engine: string,
    config: Record<string, unknown> | undefined,
    connections: readonly ProviderConnectionConfig[] = this.providerService.listProviderConnections(),
  ): Promise<void> {
    if (!engineNeedsProxyFormat(engine)) return;
    const id = config?.proxyConnectionId;
    if (typeof id !== 'string' || !id) return;
    // A route to a provider that cannot carry it (missing, disabled, keyless, no
    // valid address) is refused in the route's own fixed sentence, as a launch
    // would, before anything is asked: there is nothing to check.
    resolveEngineProxy(config, connections);
    const proxy = connections.find((candidate) => candidate.id === id);
    if (!proxy) return;
    const format = ENGINE_PROXY_FORMAT[engine];
    if (readFormatEvidence(proxy.config)?.formats[format] === 'answers') return;
    const key = routeCheckKey(engine, proxy);
    // Asked once for this configuration: a proxy that did not answer stays
    // refused until the person checks it under Providers (which stores a
    // passing answer, read above) or changes it (which changes the key).
    let asking = this.launchChecks.get(key);
    if (!asking) {
      if (this.launchChecks.size >= LAUNCH_CHECKS_LIMIT)
        this.launchChecks.clear();
      asking = this.checkSavedFormats(id, {
        forEngineRoute: true,
        // The check reads the provider in this same turn, as the snapshot was.
        asked: proxy,
      })
        .then((checked) => checked.formats[format])
        .catch((): ProviderFormatAnswer => 'unknown');
      this.launchChecks.set(key, asking);
    }
    if ((await asking) !== 'answers') throw proxyLaunchRefusal(engine);
  }

  /** A launch's check of a route, shared by launches that arrive together. */
  private readonly launchChecks = new Map<
    string,
    Promise<ProviderFormatAnswer>
  >();

  /**
   * The proxy launch an engine's session is started with: the route from the
   * stored config, after the check above has let it through.
   */
  async checkedEngineProxyLaunch(
    engine: 'claude' | 'codex',
    config: Record<string, unknown> | undefined,
  ): Promise<ReturnType<typeof engineProxyLaunch>> {
    // Under a locked managed environment no route is applied, so none is asked.
    if (managedEngineEnvironmentLocked(engine))
      return engineProxyLaunch(
        engine,
        config,
        this.providerService.listProviderConnections(),
      );
    // The launch is built from the providers the check was asked of, never from
    // a later read: an answer belongs to the configuration it was asked about.
    // A provider that changed while the check ran is asked again as it is now,
    // once; if it changes again, the launch is refused.
    for (let attempt = 0; attempt < LAUNCH_CHECK_ATTEMPTS; attempt += 1) {
      const asked = this.providerService.listProviderConnections();
      await this.assertEngineRouteChecked(engine, config, asked);
      if (this.routeUnchangedSince(engine, config, asked))
        return engineProxyLaunch(engine, config, asked);
    }
    throw proxyLaunchRefusal(engine);
  }

  /** Whether the route's provider is, now, exactly what a check was asked of. */
  private routeUnchangedSince(
    engine: string,
    config: Record<string, unknown> | undefined,
    asked: readonly ProviderConnectionConfig[],
  ): boolean {
    const id = config?.proxyConnectionId;
    if (typeof id !== 'string' || !id) return true;
    const before = asked.find((candidate) => candidate.id === id);
    const now = this.providerService
      .listProviderConnections()
      .find((candidate) => candidate.id === id);
    if (!before || !now) return before === now;
    return routeCheckKey(engine, before) === routeCheckKey(engine, now);
  }

  /**
   * An edit to a provider an engine routes through must leave the proxy
   * answering that engine's format. The new address and key are asked before
   * the edit is written, and a proxy that no longer answers refuses the edit in
   * a fixed sentence that says what to change first.
   */
  async assertRoutedProviderEditAnswers(
    previous: ProviderConnectionConfig | undefined,
    next: ProviderConnectionConfig,
  ): Promise<void> {
    if (
      !previous ||
      (previous.type !== 'openai-compat' && next.type !== 'openai-compat')
    )
      return;
    const address = (config: Record<string, unknown>) =>
      typeof config.baseUrl === 'string'
        ? config.baseUrl.trim().replace(/\/+$/, '')
        : '';
    const key = (config: Record<string, unknown>) =>
      typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
    const addressAndKeyKept =
      address(previous.config) === address(next.config) &&
      key(previous.config) === key(next.config);
    // A rename or a model edit changes nothing a route depends on.
    if (
      addressAndKeyKept &&
      previous.enabled === next.enabled &&
      previous.type === next.type
    )
      return;
    const settings = (await this.getAppConfig()).agentConnections ?? {};
    const routed = Object.keys(ENGINE_PROXY_FORMAT).filter(
      (engine) => settings[engine]?.config?.proxyConnectionId === next.id,
    ) as Array<keyof typeof ENGINE_PROXY_FORMAT>;
    if (routed.length === 0) return;
    // An edit may not take away what lets an engine route through this
    // provider: the same prerequisites a route is saved under, in the same
    // words, applied to the provider as it would be saved. A keyless provider
    // is still saved for ordinary model use when no engine is routed to it.
    resolveEngineProxy({ proxyConnectionId: next.id }, [next]);
    if (addressAndKeyKept) return;
    let formats: Record<ProviderApiFormat, ProviderFormatAnswer> | undefined;
    try {
      formats = await detectProviderFormats(
        {
          address: address(next.config),
          ...(key(next.config) ? { apiKey: key(next.config) } : {}),
          fetch: createProviderCheckFetch(),
        },
        AbortSignal.timeout(CHECK_BEFORE_SAVE_DEADLINE_MS),
      );
    } catch {
      // A refused destination or a deadline is a check that could not tell.
    }
    for (const engine of routed) {
      const answer = formats?.[ENGINE_PROXY_FORMAT[engine]] ?? 'unknown';
      if (answer !== 'answers') throw proxyProviderEditRefusal(engine, answer);
    }
  }

  /**
   * Check a provider that is not saved, or a saved one with settings the
   * person has not kept yet (a replaced key), and answer what the check saw.
   *
   * Nothing is stored: no connection, no check receipt, no inventory change.
   * The caller keeps the settings only after a `passed` answer, which is what
   * lets a rejected key leave the saved provider as it was. It makes the same
   * requests an explicit Test Connection makes, so it carries the same cost
   * note: a provider with no model catalogue gets one minimal chat request.
   *
   * The candidate's own key is the only key used: nothing here reads a saved
   * provider. Every request goes through the check's destination policy
   * (`provider-check-destination.ts`), and the whole check is bounded by
   * `CHECK_BEFORE_SAVE_DEADLINE_MS` and the caller's `signal`.
   *
   * It fails closed. A required probe that did not finish (the test message
   * timed out, or produced nothing to judge) is not a pass. The answer is a
   * bounded, redacted projection of what was seen, never the provider's own
   * catalogue verbatim.
   */
  async checkBeforeSave(
    candidate: ProviderConnectionConfig,
    options: { signal?: AbortSignal } = {},
  ): Promise<ConnectionPreSaveCheck> {
    const checkedAt = new Date().toISOString();
    const address =
      typeof candidate.config.baseUrl === 'string'
        ? candidate.config.baseUrl.trim()
        : '';
    if (address)
      await assertProviderCheckDestination(address, undefined, options.signal);
    // One policed `fetch` for every request this check makes, the format probes
    // included: a custom address cannot reach what the policy refuses.
    const checkFetch = createProviderCheckFetch();
    // A person who named Anthropic's format for an address gets the check
    // Claude Code's own requests would meet: Anthropic's model list, then its
    // Messages route. The OpenAI adapter would ask a server that may not
    // speak OpenAI at all, and so could never add a Messages-only endpoint.
    const namedAnthropic =
      candidate.type === 'openai-compat' &&
      candidate.config.apiFormat === 'anthropic';
    const llmProvider = createLLMProvider(
      namedAnthropic ? anthropicCheckCandidate(candidate) : candidate,
      { fetch: checkFetch },
    );
    if (!llmProvider) {
      return {
        status: 'failed',
        reason:
          'Station cannot reach this provider with these settings. Check the address and the key.',
        checkedAt,
        models: [],
        modelCount: 0,
        testMessage: 'not-sent',
      };
    }
    const signal = AbortSignal.any([
      AbortSignal.timeout(CHECK_BEFORE_SAVE_DEADLINE_MS),
      ...(options.signal ? [options.signal] : []),
    ]);
    const outcome = await this.probeModelConnection(
      llmProvider,
      candidate,
      signal,
    );
    let { status, testMessage } = outcome;
    let reason = outcome.publicReason;
    let diagnostic = outcome.diagnostic;
    const namedModel =
      typeof candidate.config.defaultModel === 'string' &&
      candidate.config.defaultModel.trim() !== '';
    // The success is decided after the filter, not before it. A provider that
    // listed models but only ones that repeat the key has proved the address
    // and the key were accepted, and has given Station nothing it may show:
    // that is not a pass, and it is not the provider's empty catalogue. A
    // model the person named still goes on to the test message below.
    const modelListHidden =
      (outcome.models?.length ?? 0) > 0 &&
      withoutCredentialModels(outcome.models ?? [], candidate.config).length ===
        0;
    if (status === 'passed' && modelListHidden && !namedModel) {
      status = 'catalog-unavailable';
      reason = MODEL_LIST_HIDDEN_REASON;
    }
    // No catalogue, a model the person already named, and a test message that
    // did not finish: Station gave up. That is not "add a model" (they did), and
    // it is not a pass, so it reads as a check that could not complete.
    if (status === 'catalog-unavailable' && outcome.chatProbeIncomplete) {
      status = 'unreachable';
    }
    // A catalogue that listed models proves the address and the key were
    // accepted; a short message to the model the person chose proves it can
    // answer. Only a model they named is used: the first listed one may be an
    // embedding model, and a refusal from that would blame a working key.
    if (status === 'passed' && !testMessage && namedModel) {
      const chat = await this.probeChatCompletion(
        llmProvider,
        candidate,
        signal,
      );
      if (chat.status === 'passed') {
        testMessage = 'sent';
      } else if (chat.status === 'failed') {
        testMessage = 'failed';
        status = 'failed';
        reason = chat.publicReason;
        diagnostic = this.redactProviderReason(chat.reason ?? '', candidate);
      } else {
        // The probe was required and did not finish: it timed out, or it
        // produced nothing to judge. Station gave up, which is not a pass.
        status = 'unreachable';
        reason = chat.publicReason;
        diagnostic = this.redactProviderReason(chat.reason ?? '', candidate);
      }
    }
    // The cause stays on the server, in the log, redacted against what this
    // check was sent. It is never part of the answer.
    if (status !== 'passed' && diagnostic) {
      logger.debug('A provider check before a save did not pass', {
        type: candidate.type,
        status,
        diagnostic,
      });
    }
    // Which formats the address answers is asked only of a server that
    // answered, and only when the caller asked for it (`apiFormat: "detect"`,
    // which only the custom endpoint form sends). A format the person named is
    // theirs, and a service preset's key is not sent to routes it never uses.
    const detectFormats =
      candidate.type === 'openai-compat' &&
      address !== '' &&
      (candidate.config.apiFormat === 'detect' || namedAnthropic) &&
      (status === 'passed' || status === 'catalog-unavailable');
    const formats = detectFormats
      ? await detectProviderFormats(
          {
            address,
            ...(typeof candidate.config.apiKey === 'string' &&
            candidate.config.apiKey.trim()
              ? { apiKey: candidate.config.apiKey.trim() }
              : {}),
            fetch: checkFetch,
          },
          signal,
        )
      : undefined;
    if (formats)
      this.rememberPreSaveFormats(candidate.config, formats, checkedAt);
    // The named format decides the pass: an address that lists models but does
    // not answer Anthropic's Messages route is not one Claude Code can use, and
    // one with no model list that does answer it is.
    if (namedAnthropic && formats) {
      const messages = formats['anthropic-messages'];
      if (messages === 'answers') {
        if (status === 'catalog-unavailable') {
          status = 'passed';
          reason = undefined;
        }
      } else {
        status = messages === 'does-not-answer' ? 'failed' : 'unreachable';
        reason =
          messages === 'does-not-answer'
            ? "This address does not answer Anthropic's format. Check the address, or choose another format."
            : "Station could not confirm that this address answers Anthropic's format. Check the address and the key.";
      }
    }
    return {
      status,
      ...(reason ? { reason } : {}),
      checkedAt,
      ...this.boundedPreSaveCatalogue(outcome.models ?? [], candidate),
      ...(modelListHidden ? { modelListHidden: true as const } : {}),
      ...(formats ? { formats } : {}),
      testMessage: testMessage ?? 'not-sent',
    };
  }

  /**
   * The catalogue a check reports: a few entries, each short. A catalogue is
   * the provider's own text, and a hostile or careless one can put a credential
   * in an id or a name, so an entry that carries the key is dropped here by the
   * same whole-token policy every other catalogue surface uses. The diagnostic
   * scrubber is not applied to a model id or name: its length heuristic would
   * rewrite an ordinary id that merely contains a short key.
   */
  private boundedPreSaveCatalogue(
    models: ReadonlyArray<{ id: string; name: string }>,
    candidate: ProviderConnectionConfig,
  ): Pick<ConnectionPreSaveCheck, 'models' | 'modelCount'> {
    const clean = (text: string) => text.slice(0, PRE_SAVE_TEXT_LIMIT);
    // An entry that carries the key is dropped outright, as the saved record
    // drops it, so the check and the record list the same models.
    const kept = withoutCredentialModels(models, candidate.config);
    return {
      models: kept.slice(0, PRE_SAVE_MODEL_LIMIT).map((model) => ({
        id: clean(model.id),
        name: clean(model.name || model.id),
      })),
      modelCount: kept.length,
    };
  }

  /**
   * What an explicit Test Connection actually observed, classified.
   *
   * The catalogue answer alone cannot decide this. `listModels` flattens an
   * unavailable catalogue to an empty array on the key-based providers, so
   * asking it alone cannot tell "the provider refused" from "the provider has
   * no catalogue" — and an OpenAI-compatible endpoint that serves chat and no
   * `/models` is the second, not the first (delta review H1). When the
   * catalogue is merely absent, the operator has explicitly asked Station to
   * check, so it goes on to ask the chat route directly; that is the only way
   * such a connection can ever earn "Ready".
   */
  private async probeModelConnection(
    provider: ILLMProvider,
    connection: ProviderConnectionConfig,
    signal?: AbortSignal,
  ): Promise<ModelCheckOutcome> {
    let catalogNote: string;
    // The same note in words a response or receipt may show.
    let catalogWords: string;
    try {
      const catalog = provider.listModelCatalog
        ? await provider.listModelCatalog(signal ? { signal } : undefined)
        : {
            source: 'live' as const,
            models: await provider.listModels(signal ? { signal } : undefined),
          };
      if (catalog.source === 'live' && catalog.models.length > 0) {
        return {
          status: 'passed',
          models: catalog.models.map((model) => ({
            id: model.id,
            name: model.name || model.id,
          })),
        };
      }
      // Only an ANSWER can be `catalog-unavailable`: a live (if empty)
      // catalogue, or a route that reported it has none. An `unavailable`
      // carrying no classification means Station never got an answer at all,
      // which proves no reachability and must not read as if it had —
      // `unreachable`, not a refusal, because nothing here is the provider
      // turning these settings away (delta2 review M1).
      if (catalog.source !== 'live' && catalog.reasonKind !== 'no-catalog') {
        return {
          status: catalog.reasonKind
            ? MODEL_CHECK_STATUS_BY_REASON_KIND[catalog.reasonKind]
            : 'unreachable',
          diagnostic: this.redactProviderReason(
            catalog.reason ??
              'Station could not complete a model-catalog request with these settings.',
            connection,
          ),
          publicReason: providerCheckFlattenedCatalogWords(
            catalog.reasonKind,
            catalog.reason,
          ),
        };
      }
      catalogNote =
        catalog.source === 'live'
          ? 'The provider answered with an empty model catalog.'
          : (catalog.reason ?? 'This provider offers no model catalog.');
      catalogWords =
        catalog.source === 'live' ? CATALOG_EMPTY_WORDS : CATALOG_ABSENT_WORDS;
    } catch (error) {
      const message = errorMessage(error);
      const reasonKind = classifyCatalogFailure(error);
      const publicReason = providerCheckFailureWords(error, 'catalog');
      if (reasonKind !== 'no-catalog') {
        return {
          status: MODEL_CHECK_STATUS_BY_REASON_KIND[reasonKind],
          diagnostic: this.redactProviderReason(message, connection),
          publicReason,
        };
      }
      catalogNote = message;
      catalogWords = publicReason;
    }

    const chat = await this.probeChatCompletion(provider, connection, signal);
    if (chat.status === 'passed')
      return { status: 'passed', testMessage: 'sent' };
    if (chat.status === 'failed') {
      return {
        status: 'failed',
        testMessage: 'failed',
        diagnostic: this.redactProviderReason(
          chat.reason ?? 'The minimal chat request did not succeed.',
          connection,
        ),
        publicReason: chat.publicReason,
      };
    }
    return {
      status: 'catalog-unavailable',
      diagnostic: this.redactProviderReason(
        `${catalogNote} ${chat.reason ?? ''}`.trim(),
        connection,
      ),
      publicReason: `${catalogWords} ${chat.publicReason}`,
      ...(chat.cause === 'incomplete' ? { chatProbeIncomplete: true } : {}),
    };
  }

  /**
   * One bounded, minimal chat turn, run ONLY from an explicit Test Connection
   * and only when the catalogue route gave Station nothing to go on.
   *
   * COST: `maxTokens: 1` keeps this to a single generated token. Providers
   * that honour it bill approximately nothing; a provider that ignores it
   * bills one short completion. That is a deliberate judgement — it runs on
   * the explicit test ENDPOINT only (the operator's button, the CLI's
   * `connections test`, an SDK caller), never on a listing or a background
   * poll, and it is the only evidence that can earn "Ready" for an endpoint
   * with no model catalogue.
   *
   * Delta2 review M2: a failure is classified by the status the provider
   * attached, not by one word for everything. 401/403 is these credentials
   * being refused; 404 is this MODEL not being on this endpoint, which is a
   * fixable naming mistake and must not be reported as a refusal. A timeout
   * or a stream that produced nothing to judge stays `skipped` — Station gave
   * up, which is not an observation of the provider.
   */
  private async probeChatCompletion(
    provider: ILLMProvider,
    connection: ProviderConnectionConfig,
    callerSignal?: AbortSignal,
  ): Promise<
    | { status: 'passed' }
    | {
        status: 'failed' | 'skipped';
        reason?: string;
        /**
         * `reason` in the fixed sentences a check before a save may show.
         * Chosen by the failure's kind, never taken from its text.
         */
        publicReason: string;
        /**
         * Why a `skipped` probe was skipped: no model was named to send it to,
         * or a named model's request timed out, was aborted or finished empty.
         */
        cause?: 'no-model' | 'incomplete';
      }
  > {
    const model =
      typeof connection.config.defaultModel === 'string'
        ? connection.config.defaultModel.trim()
        : '';
    if (!model) {
      return {
        status: 'skipped',
        cause: 'no-model',
        publicReason: NO_MODEL_WORDS,
        reason:
          // Names the field, not just the concept (review M1): every provider
          // form that can reach this now HAS a "Default model" field, and an
          // instruction is only actionable if it says where to carry it out.
          'Set a default model on this connection — its "Default model" field — so Station can verify chat directly.',
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error('The chat check timed out.')),
      CHAT_PROBE_TIMEOUT_MS,
    );
    try {
      for await (const chunk of provider.createStream({
        model,
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 1,
        signal: callerSignal
          ? AbortSignal.any([controller.signal, callerSignal])
          : controller.signal,
      })) {
        // The ai-sdk path yields errors as chunks rather than throwing
        // (archive#3586), so a refusal arrives here, not in the catch.
        if (chunk.type === 'error') {
          return {
            status: 'failed',
            reason: describeChatProbeFailure(chunk.error, chunk.errorStatus),
            publicReason: providerCheckChatChunkWords(
              chunk.errorStatus,
              chunk.error,
            ),
          };
        }
        // A stream torn down by the timeout or the caller ends with a bare
        // `finish` chunk; that is Station giving up, not the provider
        // answering, so it is checked before anything counts as an answer.
        if (controller.signal.aborted || callerSignal?.aborted) break;
        // Only answer content the probe observed counts. A `finish` chunk (its
        // usage, finish reason or reported model) can arrive for a stream that
        // produced no text at all, so it proves a stream ended, not that the
        // model answered.
        if (
          chunk.type === 'text-delta' &&
          typeof chunk.content === 'string' &&
          chunk.content.trim().length > 0
        ) {
          return { status: 'passed' };
        }
      }
      if (controller.signal.aborted || callerSignal?.aborted) {
        return {
          status: 'skipped',
          cause: 'incomplete',
          reason: 'The chat check timed out before the provider answered.',
          publicReason: CHAT_TIMED_OUT_WORDS,
        };
      }
      return {
        status: 'skipped',
        cause: 'incomplete',
        reason: 'The chat check produced no response to judge.',
        publicReason: CHAT_NO_RESPONSE_WORDS,
      };
    } catch (error) {
      if (controller.signal.aborted || callerSignal?.aborted) {
        return {
          status: 'skipped',
          cause: 'incomplete',
          reason: 'The chat check timed out before the provider answered.',
          publicReason: CHAT_TIMED_OUT_WORDS,
        };
      }
      return {
        status: 'failed',
        reason: describeChatProbeFailure(
          errorMessage(error),
          providerHttpErrorStatus(error),
        ),
        publicReason: providerCheckFailureWords(error, 'chat'),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The connection's status once the check just observed is folded in. A
   * refusal is a live observation of the provider and outranks the stored
   * prerequisite-derived status; a pass cannot promote a connection whose
   * prerequisites are genuinely missing.
   */
  private statusFromCheck(
    connection: ConnectionConfig,
    healthy: boolean,
  ): ConnectionStatus {
    if (!healthy) {
      return connection.status === 'disabled'
        ? 'disabled'
        : 'missing_prerequisites';
    }
    return connection.status;
  }

  /**
   * Remove known credentials and provider identifiers before local logging.
   *
   * Two passes, because they remove different things and neither can do the
   * other's job. `redactConnectionSecretEchoes` scrubs values this connection
   * HOLDS — see `connection-refusal-redaction.ts` for what that covers and
   * cannot. `redactProviderIdentifiers` scrubs identity the PROVIDER supplies:
   * an AWS refusal quotes the account, the principal and the resource, none of
   * which are in the config (archive#3654 review, H3). These diagnostics can
   * still carry unknown transport values, so never use them as public reasons.
   *
   * ORDER MATTERS, and the integration test for this found it the hard way:
   * the provider pass runs FIRST, on the text the provider actually produced.
   * The config pass rewrites substrings anywhere in the message, so a region
   * or a model id sitting INSIDE an ARN (`arn:aws:bedrock:us-east-1::
   * foundation-model/<model>`) becomes `arn:aws:bedrock:[redacted]::…` — no
   * longer an ARN to any pattern, and the account and resource around it
   * survive. Run it the other way and each pass sees the shape it was written
   * for.
   */
  private redactProviderReason(
    message: string,
    connection: ProviderConnectionConfig,
  ): string {
    return redactConnectionSecretEchoes(
      redactProviderIdentifiers(connection.type, message),
      connection.config,
    );
  }

  /**
   * Model connections whose latest check — bound to the configuration they
   * hold right now — is a fault that gates readiness, and which fault it is:
   * `failed` (the provider refused these settings) or `unreachable` (Station
   * could not reach the endpoint, past its grace window). The distinction
   * travels with the id so a consumer can say which one happened instead of
   * printing "refused" over a network outage (delta2 review M1).
   *
   * Review H1: `readinessEvidence` was the only thing a refusal changed,
   * while system status derived chat readiness from `activeAgents.has(
   * 'default')` and the Home/agent probe from "an enabled LLM connection
   * exists". So the hub could say a connection's check failed and, directly
   * above it, recommend the same connection as chat-capable. This is the one
   * derivation those legibility surfaces read.
   *
   * Deliberately NOT consulted by the execution path. A receipt is a claim
   * about the past; the delivery attempt performs its own authoritative
   * request and reports what actually happens. Gating execution on a stale
   * refusal could strand a connection that has since started working, which
   * is a worse failure than an over-cautious recommendation.
   */
  /**
   * The standing check receipt for ONE model connection — read, never probed
   * (archive#3654 review round 2).
   *
   * A caller that wants the classified state of a single connection had to go
   * through `listModelConnections()`, which runs catalogue discovery against
   * EVERY configured model connection at concurrency 4. That turned one
   * targeted read of a documented public endpoint into network traffic to
   * every provider the operator has, at whatever frequency an external client
   * chooses to poll — the caller cannot see the amplification, and neither can
   * the provider being called.
   *
   * This reads what is already recorded and nothing else: no provider is
   * constructed, no request is made, and no other connection is touched. The
   * receipt is bound to the configuration the connection holds RIGHT NOW, so
   * an edited key retires it rather than letting a stale pass vouch for new
   * settings; `not-checked` is the honest answer when nothing has observed
   * this configuration yet.
   */
  getModelConnectionCheck(id: string): ConnectionCheckEvidence | null {
    const connection = this.providerService
      .listProviderConnections()
      .find((candidate) => candidate.id === id);
    if (!connection) return null;
    return this.checkEvidenceFor(
      id,
      connectionFingerprint(connection),
      Date.now(),
      connection.config,
    );
  }

  checkGatedModelConnectionIds(): Map<string, 'failed' | 'unreachable'> {
    const gated = new Map<string, 'failed' | 'unreachable'>();
    const now = Date.now();
    for (const connection of this.providerService.listProviderConnections()) {
      const check = this.checkEvidenceFor(
        connection.id,
        connectionFingerprint(connection),
        now,
        connection.config,
      );
      // `connectionCheckGatesReadiness` is the shared predicate, not a local
      // opinion: a refusal always gates, unreachability gates only once it is
      // out of its grace window, and `catalog-unavailable` never gates — the
      // endpoint answered and merely has no catalogue, which cannot claim
      // Ready but is not a broken connection (delta review H1).
      if (connectionCheckGatesReadiness(check)) {
        gated.set(
          connection.id,
          check.status === 'unreachable' ? 'unreachable' : 'failed',
        );
      }
    }
    return gated;
  }

  async readQuotaSnapshot(
    id: string,
    profileRef?: string | null,
  ): Promise<ConnectionQuotaResult> {
    const registry = await this.agentRegistry?.load();
    // Public IDs are the persisted contract, while runtime IDs are accepted at
    // this boundary because callers can legitimately hold an adapter identity.
    const registryConnection = registry?.engineConnections.find(
      (candidate) => String(candidate.id) === id,
    );
    const publicConnectionId = String(registryConnection?.id ?? id);
    const engineIdentity = String(registryConnection?.id ?? id);
    const connection = await this.getConnection(publicConnectionId);
    if (!connection) throw new Error(`Connection '${id}' not found`);
    // The read starts the engine's program, so a turned-off engine is not
    // asked: it reports nothing, which is not an allowance of zero.
    if (!connection.enabled)
      return {
        kind: 'unavailable',
        reason: 'not-reported',
        detail: 'Station reads this once the engine is turned on.',
      };
    const adapter = this.getProviderAdapters().find(
      (candidate) => engineIdForAdapter(candidate) === engineIdentity,
    );
    const appConfig = await this.getAppConfig();
    const profiles = normalizeCredentialProfileRegistry(
      appConfig.agentConnections?.[engineIdentity]?.credentialRecovery,
    );
    if (
      typeof profileRef === 'string' &&
      !profiles.profiles.some((profile) => profile.ref === profileRef)
    ) {
      return { kind: 'unavailable', reason: 'not-reported' };
    }
    const credentialProfileRef =
      profileRef === undefined ? profiles.activeProfileRef : profileRef;
    return adapter?.readQuotaSnapshot
      ? adapter.readQuotaSnapshot({
          connectionId: publicConnectionId,
          ...(credentialProfileRef !== undefined
            ? { credentialProfileRef }
            : {}),
        })
      : { kind: 'unavailable', reason: 'unsupported-provider' };
  }

  private async invalidateQuotaSnapshot(id: string): Promise<void> {
    const registry = await this.agentRegistry?.load();
    const registryConnection = registry?.engineConnections.find(
      (candidate) => String(candidate.id) === id,
    );
    const publicConnectionId = String(registryConnection?.id ?? id);
    const engineIdentity = String(registryConnection?.id ?? id);
    for (const adapter of this.getProviderAdapters()) {
      if (engineIdForAdapter(adapter) === engineIdentity) {
        adapter.invalidateQuotaSnapshot?.({ connectionId: publicConnectionId });
      }
    }
  }

  async smokeConnection(
    id: string,
    options: { confirmed: boolean; timeoutMs?: number },
  ): Promise<ConnectionReadinessEvidence> {
    if (!options.confirmed) {
      throw new Error(
        'Explicit confirmation is required because this smoke sends one potentially billable chat turn.',
      );
    }
    const connection = await this.getConnection(id);
    if (!connection) throw new Error(`Connection '${id}' not found`);
    const configurationFingerprint =
      await this.captureConnectionSmokeFingerprint(connection);
    const startedAt = new Date();
    const provider =
      connection.type === 'acp'
        ? 'acp'
        : typeof connection.config.provider === 'string'
          ? (connection.config.provider as EngineId)
          : null;
    let result: ConnectionSmokeRunResult;
    if (!connection.enabled) {
      result = this.localSmokeFailure(
        'disabled',
        'This connection is disabled.',
        'Enable it before running the smoke.',
      );
    } else if (
      hasRequiredMissing(
        connection.prerequisites.filter(
          (item) =>
            ![
              RUNTIME_AUTH_PREREQUISITE_ID,
              'claude-auth',
              'codex-auth',
            ].includes(item.id),
        ),
      )
    ) {
      result = this.localSmokeFailure(
        'missing-prerequisites',
        'Required connection prerequisites are missing.',
        'Complete the required setup, then run the smoke again.',
      );
    } else if (
      connection.kind !== 'agent' ||
      !connection.capabilities.includes('agent-runtime') ||
      !provider ||
      !this.smokeRunner
    ) {
      result = this.localSmokeFailure(
        'unsupported-runtime',
        'This connection does not expose a supported chat runtime smoke.',
        'Use a Claude, Codex, Ollama, or configured command-backed engine connection.',
      );
    } else {
      const configuredModel =
        typeof connection.config.defaultModel === 'string'
          ? connection.config.defaultModel.trim() || undefined
          : undefined;
      const runtimeModels = (connection as AgentConnectionView).runtimeCatalog
        ?.models;
      const adapter = this.getProviderAdapters().find(
        (candidate) => engineIdForAdapter(candidate) === connection.type,
      );
      const allowsOmittedModel =
        connection.type === 'acp' ||
        adapter?.metadata.modelLaunch?.defaultAtStart === 'engine-selected';
      try {
        if (!allowsOmittedModel && !configuredModel) {
          result = this.localSmokeFailure(
            'unsupported-runtime',
            'This runtime has no configured model selector.',
            'Configure an exact default model before running the smoke.',
          );
        } else if (
          configuredModel &&
          runtimeModels &&
          runtimeModels.length > 0 &&
          !runtimeModels.some((model) => model.id === configuredModel)
        ) {
          result = this.localSmokeFailure(
            'unsupported-runtime',
            'The configured model is absent from the runtime catalog.',
            'Select a model reported by the runtime before running the smoke.',
          );
        } else {
          result = await this.smokeRunner({
            connectionId: connection.id,
            provider,
            modelId: configuredModel,
            cwd: await this.smokeWorkingDirectory(connection.id),
            ...(connection.type === 'acp'
              ? { metadata: { connectionId: connection.id } }
              : {}),
            timeoutMs: Math.max(
              5_000,
              Math.min(options.timeoutMs ?? 45_000, 60_000),
            ),
          });
        }
      } catch {
        result = this.localSmokeFailure(
          'unknown',
          'The bounded smoke runner failed before it could publish a safe receipt.',
          'Check Station logs for cleanup or runtime errors before trying again.',
        );
      }
    }
    const testedAt = new Date().toISOString();
    const stored: StoredConnectionSmokeResult = {
      evidenceVersion: 2,
      connectionId: connection.id,
      configurationFingerprint,
      status: result.ok ? 'passed' : 'failed',
      testedAt,
      freshUntil: deriveConnectionSmokeFreshUntil(testedAt),
      provider: provider ?? connection.type,
      ...(result.model ? { model: result.model } : {}),
      durationMs: result.durationMs || Date.now() - startedAt.getTime(),
      ...(!result.ok
        ? {
            reasonCode: result.reasonCode,
            reason: result.reason,
            action: result.action,
          }
        : {}),
      turnLimit: 1,
    };
    const currentConnection = await this.getConnection(id);
    if (
      !currentConnection ||
      (await this.captureConnectionSmokeFingerprint(currentConnection)) !==
        configurationFingerprint
    ) {
      throw new Error(
        `Connection '${id}' changed while its smoke was running; the result was discarded.`,
      );
    }
    await this.smokeEvidenceStore.record(stored);
    this.invalidateModelInventory();
    return deriveConnectionReadinessEvidence(connection, stored);
  }

  private localSmokeFailure(
    reasonCode: ConnectionSmokeFailureReason,
    reason: string,
    action: string,
  ): ConnectionSmokeRunResult {
    return { ok: false, durationMs: 0, reasonCode, reason, action };
  }

  private withReadinessEvidence<T extends ConnectionConfig>(
    connection: T,
    configurationFingerprint = connectionSmokeFingerprint(connection),
  ): T {
    const stored = this.smokeEvidenceStore.get(connection.id);
    const matchingStored =
      stored?.configurationFingerprint === configurationFingerprint
        ? stored
        : null;
    // RT-06: a model connection reads `ready` off "a non-empty key string is
    // saved". The explicit check is the only observation that can refute it,
    // and it is bound to the configuration it observed — editing the key
    // changes the fingerprint, which retires the receipt rather than letting a
    // stale pass vouch for new credentials.
    const check: ConnectionCheckEvidence | null =
      connection.kind === 'model'
        ? this.checkEvidenceFor(
            connection.id,
            configurationFingerprint,
            Date.now(),
            connection.config,
          )
        : null;
    return {
      ...connection,
      ...(check?.checkedAt ? { lastCheckedAt: check.checkedAt } : {}),
      readinessEvidence: deriveConnectionReadinessEvidence(
        connection,
        matchingStored,
        undefined,
        check,
      ),
    };
  }

  private async captureConnectionSmokeFingerprint(
    connection: ConnectionConfig,
  ): Promise<string> {
    if (connection.kind === 'model') {
      const raw = this.providerService
        .listProviderConnections()
        .find((candidate) => candidate.id === connection.id);
      return raw
        ? connectionFingerprint(raw)
        : connectionSmokeFingerprint(connection);
    }
    const [appConfig, acpConnections] = await Promise.all([
      this.getAppConfig(),
      this.getACPConnections(),
    ]);
    return this.runtimeConnectionFingerprint(
      connection as AgentConnectionView,
      appConfig,
      acpConnections,
      this.getProviderAdapters(),
    );
  }

  private runtimeConnectionFingerprint(
    connection: ConnectionConfig,
    appConfig: AppConfig,
    acpConnections: ACPConnectionConfig[],
    adapters: ProviderAdapterShape[],
  ): string {
    const acpConnection = acpConnections.find(
      (candidate) => candidate.id === connection.id,
    );
    if (acpConnection) {
      // Which adapter runs it changes what the connection projects. The key
      // is added only while an ACP-backed adapter claims the connection
      // (OpenCode, preview on), so every other connection keeps the
      // fingerprint its saved smoke results were recorded under.
      const runtime = acpConnectionRuntimeAdapter(
        adapters,
        acpConnection,
      )?.provider;
      return valueFingerprint({
        type: 'acp',
        connection: acpConnection,
        ...(runtime ? { runtime } : {}),
      });
    }
    const rawEngineIdentity = connection.config?.engineId;
    const engineIdentity =
      typeof rawEngineIdentity === 'string' ? rawEngineIdentity : connection.id;
    const adapter = adapters.find(
      (candidate) => engineIdForAdapter(candidate) === engineIdentity,
    );
    return valueFingerprint({
      type: 'adapter',
      provider: adapter?.provider ?? connection.type,
      engineId: adapter ? engineIdForAdapter(adapter) : engineIdentity,
      settings: appConfig.agentConnections?.[engineIdentity] ?? null,
      proxy:
        this.providerService
          .listProviderConnections()
          .find(
            (candidate) =>
              candidate.id ===
              appConfig.agentConnections?.[engineIdentity]?.config
                ?.proxyConnectionId,
          ) ?? null,
    });
  }

  /** Null when the connection did not answer its check in time. */
  private async checkedModelPrerequisites(
    connection: ProviderConnectionConfig,
    signal: AbortSignal | undefined,
    checkSignal: AbortSignal,
  ): Promise<Prerequisite[] | null> {
    const limit = signal ? AbortSignal.any([signal, checkSignal]) : checkSignal;
    try {
      return await this.collectModelPrerequisites(connection, limit);
    } catch (error) {
      if (signal?.aborted || !checkSignal.aborted) throw error;
      return null;
    }
  }

  private async collectModelPrerequisites(
    connection: ProviderConnectionConfig,
    signal?: AbortSignal,
  ): Promise<Prerequisite[]> {
    const providers = [
      createLLMProvider(connection),
      createEmbeddingProvider(connection),
      createVectorDbProvider(connection),
    ].filter(Boolean);

    const prerequisiteSets = await Promise.all(
      providers.map(async (provider) => {
        if (
          provider &&
          'getPrerequisites' in provider &&
          typeof provider.getPrerequisites === 'function'
        ) {
          return (
            (await raceWithSignal(
              provider.getPrerequisites({ signal }),
              signal,
            )) ?? []
          );
        }
        return [];
      }),
    );

    const deduped = new Map<string, Prerequisite>();
    for (const prerequisites of prerequisiteSets) {
      for (const prerequisite of prerequisites) {
        deduped.set(prerequisite.id, prerequisite);
      }
    }
    return [...deduped.values()];
  }
}
type CredentialApplicationFactory = ReturnType<
  EventStore['createCredentialApplicationFactory']
>;
type CredentialApplicationClaim = Extract<
  ReturnType<CredentialApplicationFactory['start']>,
  { kind: 'owner' }
>['claim'];
type CredentialApplication = CredentialApplicationClaim['application'];
