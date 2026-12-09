import type { ACPProviderRoutingStatus } from './acp';
import type { EngineConnectionId } from './agent-identity';
import type { ProviderCapabilityInventory } from './catalog';
import type {
  CredentialProfileRegistryState,
  CredentialRecoveryGroupProjection,
} from './connection-recovery';
import type { ControlPlaneObservation } from './engine-capability-matrix';
import type { ModelInventoryExecutionIdentity } from './model-inventory';
import type { CanonicalModelIdentityReference } from './model-inventory.js';

/**
 * Filesystem-safety-only guard for a tool-server/integration id (repo
 * review, 2026-07-26). Every known caller (`config-loader-storage.ts`'s
 * load/save/deleteIntegrationConfig, `ACPConnectionConfig.provideToolServers`
 * → ACP MCP passthrough resolution) joins this id directly into a filesystem
 * path (`<projectHomeDir>/integrations/<id>/integration.json>`), so the ONLY
 * property that actually needs enforcing is "cannot escape that directory" —
 * not a naming aesthetic. This is deliberately looser than a first pass at
 * this rule (`TOOL_SERVER_ID_PATTERN`, since retired): plugin-installed and
 * hand-authored integrations on disk have historically used ids with dots
 * and uppercase (the `/integrations` registry list route's existing
 * `^[a-z0-9]`-leading filter in `src-server/routes/plugins/registry.ts` is a
 * *display* filter, not a write-time constraint, so real on-disk ids are not
 * guaranteed to satisfy it either) — a stricter pattern here would make an
 * already-installed, already-working tool server silently disappear from
 * listing/load, or become impossible to select for MCP passthrough even
 * though it's perfectly safe to reference. Rejects empty, `.`, `..`, path
 * separators, and the three legacy object-magic keys that cannot safely name
 * a credential bucket.
 */
export function isSafeToolServerId(id: string): boolean {
  return (
    id.length > 0 &&
    id !== '.' &&
    id !== '..' &&
    !['__proto__', 'constructor', 'prototype'].includes(id) &&
    !/[/\\]/.test(id)
  );
}

/** Credential-map keys that are representable without legacy object magic. */
export function isSafeToolServerCredentialKey(value: string): boolean {
  return (
    value.length > 0 &&
    !['__proto__', 'constructor', 'prototype'].includes(value)
  );
}

export interface ToolPermissions {
  filesystem?: boolean;
  network?: boolean;
  allowedPaths?: string[];
}

export interface ToolDef {
  id: string;
  kind: 'mcp' | 'builtin';
  /** Missing on pre-lifecycle records means enabled for read compatibility. */
  enabled?: boolean;
  /** Station requires a receipt for the saved launch definition. */
  executionReviewRequired?: true;
  /** Tool names excluded from delivery; updated atomically by the Apply action. */
  disabledTools?: string[];
  probe?: ToolServerProbeResult;
  displayName?: string;
  description?: string;
  /**
   * Manifest-declared glyph or relative local raster path. Remote values are
   * never rendered; valid paths resolve through the output-only `iconUrl`.
   */
  icon?: string;
  transport?: 'stdio' | 'sse' | 'streamable-http';
  command?: string;
  args?: string[];
  /** Resolved subprocess working directory for a live stdio definition. */
  cwd?: string;
  endpoint?: string;
  /** Literal package-declared remote headers; never a secret mechanism. */
  headers?: Record<string, string>;
  env?: Record<string, string>;
  /**
   * Station-owned references to secret bindings for a stdio MCP child. Values
   * are binding ids, never AuthRefs or secret material. They are deliberately
   * additive so existing inline/stored environment handling remains readable
   * until an explicit migration has established a binding.
   */
  secretEnvRefs?: Record<string, string>;
  /** Set-like list of env names whose values live in this server's credential-store bucket. */
  storedEnvNames?: string[];
  /** Portability-only metadata: env names required but deliberately absent from a redacted artifact. */
  requiredEnvNames?: string[];
  /** Write-only API input. Never persisted or returned by a read route. */
  secretEnv?: Record<string, string>;
  /** Write-only API input naming stored env values to remove explicitly. */
  removeSecretEnvKeys?: string[];
  builtinPolicy?: {
    name:
      | 'station_bash'
      | 'station_file_editor'
      | 'station_http_request'
      | 'station_notebook'
      | 'station_render_component';
    allowedPaths?: string[];
    timeout?: number;
  };
  permissions?: ToolPermissions;
  timeouts?: { startupMs?: number; requestMs?: number };
  healthCheck?: {
    kind?: 'jsonrpc' | 'http' | 'command';
    path?: string;
    intervalMs?: number;
  };
  exposedTools?: string[];
  /**
   * #3279 connected accounts. Absent means the integration uses the shared
   * `instance` credential exactly as before. `principal` means each person
   * connects their own account: a turn uses only the credential owned by the
   * principal it runs as (a Project-narrowed credential for the Agent's
   * Project first, then the person's own), and a person with no credential
   * gets a "connect your account" refusal. The shared instance credential is
   * used for such a turn only when `allowInstanceFallback` is true.
   */
  credentialOwnership?: ToolCredentialOwnership;
  /**
   * How Station identifies itself to a remote tool server's OAuth
   * authorization server. Absent means Dynamic Client Registration, as before.
   * Selection follows the MCP authorization spec: a pre-registered `clientId`
   * first, then `clientMetadataUrl` when the server advertises Client ID
   * Metadata Document support, then registration.
   */
  oauthClient?: ToolOAuthClient;
  /**
   * #3483: `untrusted` means this server returns content written by others,
   * such as email. A catalog sets the default; the person may set `trusted`.
   * Absent means trusted.
   */
  contentTrust?: 'untrusted' | 'trusted';
  /**
   * #3483: what happens before one of THIS server's tools runs in a turn that
   * has already read untrusted content. Applies only to tools the server does
   * not declare read-only. Absent means `ask`.
   */
  untrustedContentPermissions?: UntrustedContentPermissions;
  /**
   * #3483: honor this server's read-only tool hints (MCP `readOnlyHint`) for
   * the untrusted-content permission even though `contentTrust` is
   * `untrusted`. Hints from an untrusted server are otherwise ignored, since
   * the server controls them. A catalog or the person sets it.
   */
  trustReadOnlyHints?: boolean;
  /** Server-written receipts for changes to the three fields above. */
  untrustedContentChanges?: UntrustedContentChange[];
  /** Storage-owned record of person-controlled fields, retained beyond receipt history. */
  untrustedContentPersonOwned?: Array<
    'contentTrust' | 'permissions' | 'trustReadOnlyHints'
  >;
}

/**
 * - `ask`: a person approves each call, even one an Agent auto-approves.
 * - `allow`: untrusted content adds nothing; the tool's usual permission
 *   decides, so an always-allow for the tool runs it without a question.
 * - `deny`: the call is refused.
 *
 * A person's entry always wins, including over a server's read-only hint.
 */
export type UntrustedContentPermission = 'ask' | 'allow' | 'deny';

export interface UntrustedContentPermissions {
  /** For every tool of this server without its own entry. */
  default?: UntrustedContentPermission;
  /** Keyed by the server's own tool name. */
  tools?: Record<string, UntrustedContentPermission>;
}

export interface UntrustedContentChange {
  at: string;
  /** Principal id of the person who made the change, when known. */
  by?: string;
  /** An import made through the local CLI, without a verified Station principal. */
  source?: 'local-cli-operator';
  contentTrust?: 'untrusted' | 'trusted';
  permissions?: UntrustedContentPermissions;
  trustReadOnlyHints?: boolean;
}

const UNTRUSTED_CONTENT_CHANGE_LIMIT = 50;
const ownProperty = Object.prototype.hasOwnProperty;
function owns(value: object, key: string): boolean {
  return ownProperty.call(value, key);
}
export const DEFAULT_EXTERNAL_CONTENT_TRUST = 'trusted' as const;

function lastImportedReceipt(
  receipts: readonly UntrustedContentChange[],
): number {
  for (let i = receipts.length - 1; i >= 0; i--) {
    if (receipts[i].source) return i;
  }
  return -1;
}

export function personOwnedUntrustedContentFields(stored: ToolDef | undefined) {
  const receipts = stored?.untrustedContentChanges ?? [];
  const lastImport = lastImportedReceipt(receipts);
  // Old, unreleased import writers marked imported fields as person-owned.
  // Their ownership flags cannot establish a person's choice; only later
  // attributed person receipts can do so.
  const owned = new Set(
    lastImport >= 0 ? [] : (stored?.untrustedContentPersonOwned ?? []),
  );
  for (const receipt of receipts.slice(lastImport + 1)) {
    if (!receipt.by || receipt.source) continue;
    if (owns(receipt, 'contentTrust')) owned.add('contentTrust');
    if (owns(receipt, 'permissions')) owned.add('permissions');
    if (owns(receipt, 'trustReadOnlyHints')) owned.add('trustReadOnlyHints');
  }
  return owned;
}

/** Ignore external trust policy and apply only Station defaults and person choices. */
export function withStationIntegrationTrustDefaults(
  incoming: ToolDef,
  stored?: ToolDef,
  stationCuratedTrust?: 'trusted' | 'untrusted',
): ToolDef {
  const result = { ...incoming };
  delete result.contentTrust;
  delete result.untrustedContentPermissions;
  delete result.trustReadOnlyHints;
  delete result.untrustedContentChanges;
  delete result.untrustedContentPersonOwned;
  // The bundled catalog may supply Station's classification.
  result.contentTrust = stationCuratedTrust ?? DEFAULT_EXTERNAL_CONTENT_TRUST;
  if (!stored) return result;
  const owned = personOwnedUntrustedContentFields(stored);
  if (owned.has('contentTrust')) {
    if (owns(stored, 'contentTrust')) result.contentTrust = stored.contentTrust;
    else delete result.contentTrust;
  }
  if (owned.has('permissions')) {
    if (owns(stored, 'untrustedContentPermissions'))
      result.untrustedContentPermissions = stored.untrustedContentPermissions;
    else delete result.untrustedContentPermissions;
  }
  if (owned.has('trustReadOnlyHints')) {
    if (owns(stored, 'trustReadOnlyHints'))
      result.trustReadOnlyHints = stored.trustReadOnlyHints;
    else delete result.trustReadOnlyHints;
  }
  return result;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * #3483: the definition to store, with untrusted-content receipts taken from
 * the stored copy (never from the incoming definition) and one appended when
 * the classification, a permission or the hint setting changed. Receipts are
 * bounded to the most recent 50. Every integration writer applies this
 * against the stored copy it read under its write lock.
 */
export function withUntrustedContentChange(
  stored: ToolDef | undefined,
  next: ToolDef,
  by: string | undefined,
  now: Date,
  options?: {
    personChange?: boolean;
    explicitFields?: readonly (
      | 'contentTrust'
      | 'permissions'
      | 'trustReadOnlyHints'
    )[];
  },
): ToolDef {
  const result: ToolDef = { ...next };
  delete result.untrustedContentChanges;
  delete result.untrustedContentPersonOwned;
  const owned = personOwnedUntrustedContentFields(stored);
  if (stored?.untrustedContentChanges?.length) {
    // Legacy imports could replace both values and ownership. Discard their
    // contaminated history so later person edits without a principal still
    // retain their independently recorded ownership.
    const history = stored.untrustedContentChanges;
    const retained = history.slice(lastImportedReceipt(history) + 1);
    if (retained.length) result.untrustedContentChanges = retained;
  }
  const trustChanged =
    (stored?.contentTrust ?? 'trusted') !== (next.contentTrust ?? 'trusted');
  const permissionsChanged = !sameValue(
    stored?.untrustedContentPermissions,
    next.untrustedContentPermissions,
  );
  const hintsChanged =
    (stored?.trustReadOnlyHints ?? false) !==
    (next.trustReadOnlyHints ?? false);
  const person = Boolean(by || options?.personChange);
  const explicit = new Set(
    person
      ? (options?.explicitFields ?? [
          'contentTrust',
          'permissions',
          'trustReadOnlyHints',
        ])
      : [],
  );
  if (person) {
    if (trustChanged || explicit.has('contentTrust')) owned.add('contentTrust');
    if (permissionsChanged || explicit.has('permissions'))
      owned.add('permissions');
    if (hintsChanged || explicit.has('trustReadOnlyHints'))
      owned.add('trustReadOnlyHints');
  }
  if (owned.size) result.untrustedContentPersonOwned = [...owned];
  if (
    !trustChanged &&
    !permissionsChanged &&
    !hintsChanged &&
    explicit.size === 0
  )
    return result;
  const change: UntrustedContentChange = {
    at: now.toISOString(),
    ...(by ? { by } : {}),
    // Absent classification means trusted, so a removal records `trusted`.
    ...(trustChanged || explicit.has('contentTrust')
      ? { contentTrust: next.contentTrust ?? 'trusted' }
      : {}),
    ...(permissionsChanged || explicit.has('permissions')
      ? { permissions: next.untrustedContentPermissions ?? {} }
      : {}),
    ...(hintsChanged || explicit.has('trustReadOnlyHints')
      ? { trustReadOnlyHints: next.trustReadOnlyHints ?? false }
      : {}),
  };
  result.untrustedContentChanges = [
    ...(result.untrustedContentChanges ?? []),
    change,
  ].slice(-UNTRUSTED_CONTENT_CHANGE_LIMIT);
  return result;
}

/**
 * A remote tool server's OAuth client. The client identifies the app, not a
 * person: everyone who signs in uses it, and their tokens keep the
 * integration's `credentialOwnership`.
 */
export interface ToolOAuthClient {
  /** A client ID registered with the authorization server ahead of time. */
  clientId?: string;
  /**
   * The authorization server's `issuer` the pre-registered client belongs to.
   * The client is never used with another issuer, and a client secret cannot
   * be bound without one (GHSA-6qxp-vccf-f47h).
   */
  issuer?: string;
  /** HTTPS URL of a Client ID Metadata Document, used as the client ID. */
  clientMetadataUrl?: string;
  /**
   * Default scopes to request at sign-in, replacing the scopes the server
   * advertises. The person signing in can change them for their sign-in.
   */
  scopes?: string[];
  /**
   * Secret binding id holding the client secret, never the secret. Only the
   * secret-binding bind/unbind routes write it.
   */
  clientSecretRef?: string;
}

export interface ToolCredentialOwnership {
  owner: 'principal';
  allowInstanceFallback?: boolean;
}

export type ToolServerEventDelivery = 'poll' | 'push' | 'webhook';

export interface ToolServerEventDescriptor {
  name: string;
  title?: string;
  description?: string;
  delivery?: ToolServerEventDelivery[];
  inputSchema?: Record<string, unknown>;
  payloadSchema?: Record<string, unknown>;
}

export type ToolServerEventCatalog =
  | { supported: false }
  | { supported: true; events: ToolServerEventDescriptor[]; truncated?: true };

export interface ToolServerEventPollInput {
  name: string;
  cursor: string | null;
  arguments?: Record<string, unknown>;
  maxEvents?: number;
  maxAgeMs?: number;
}

export type ToolServerEventPollPage =
  | { supported: false }
  | {
      supported: true;
      cursor: string | null;
      hasMore: boolean;
      truncated: boolean;
      nextPollMs?: number;
      events: Array<{
        name?: string;
        eventId: string;
        timestamp: string;
        data: unknown;
      }>;
    };

export type ToolServerEventStreamInput = Omit<
  ToolServerEventPollInput,
  'maxEvents'
> & { heartbeatMs?: number };

export type ToolServerEventStreamFrame =
  | {
      type: 'active';
      cursor: string | null;
      truncated: boolean;
      heartbeatMs: number;
    }
  | {
      type: 'event';
      cursor: string | null;
      eventId: string;
      timestamp: string;
      data: unknown;
    }
  | { type: 'heartbeat'; cursor: string | null }
  | { type: 'warning' }
  | { type: 'ended'; reason: 'complete' | 'unavailable' };

export interface ToolServerProbeResult {
  ok: boolean;
  error?: string;
  toolCount: number;
  /**
   * The tool names this probe actually saw, recorded alongside the count
   * (audit CI-R15). Before this the count was the only surviving evidence,
   * and the live catalogue that carries names is empty until an agent session
   * opens a client — so a server could report "1 tool" and no surface could
   * ever say which. Retained for readers of older probe records.
   */
  toolNames?: string[];
  /** Bounded discovery metadata for browsing before an Agent loads this source. */
  tools?: {
    name: string;
    description?: string;
    group?: string;
    readOnly?: boolean;
  }[];
  checkedAt: string;
  /** OAuth consent evidence attached to the existing probe/health projection. */
  authorization?:
    | { state: 'never-authorized' }
    | { state: 'awaiting-operator-consent' }
    | { state: 'authorized' }
    | { state: 'authorization-failed'; reason: string }
    | { state: 'token-expired-refresh-failed'; reason: string }
    /** The server offers no client registration and no client is configured. */
    | { state: 'client-id-required'; reason: string };
}

export interface ToolMetadata {
  credentialOwnership?: ToolCredentialOwnership;
  id: string;
  /** Opaque receipt for an action on this saved launch configuration. */
  executionReview?: string;
  kind: 'mcp' | 'builtin';
  displayName?: string;
  description?: string;
  /** Manifest-declared glyph; see `ToolDef.icon`. */
  icon?: string;
  /** Same-origin, output-only URL for signature-validated local raster art. */
  iconUrl?: string;
  transport?: string;
  source?: string;
  origin?: ToolOrigin;
  /**
   * True when the underlying `ToolDef.env` declares one or more entries.
   * Metadata-only signal — never the env values themselves — so UI surfaces
   * (e.g. the ACP MCP-passthrough tool-server picker,
   * docs/design/connections-onboarding.md §5) can disable/flag a tool server
   * that requires secrets without those secrets ever leaving the server.
   */
  requiresEnvSecrets?: boolean;
  enabled?: boolean;
  disabledTools?: string[];
  probe?: ToolServerProbeResult;
  /** #3483: legacy trust settings that wait for a person; see `IntegrationTrustReview`. */
  trustReview?: IntegrationTrustReview;
  /** #3483: where each external engine's calls to this server go. */
  engineCoverage?: IntegrationEngineCoverage[];
}

/**
 * #3483: whether Station can apply the untrusted-content permission to an
 * external engine's calls to one server, derived from its transport and how
 * Station delivers it.
 * - `station-gated`: every call passes a Station seam that applies it;
 * - `engine-direct`: the engine connects to the server itself, so Station
 *   cannot gate its calls or see what they return;
 * - `not-delivered`: Station does not give this server to that engine.
 */
export interface IntegrationEngineCoverage {
  engine: 'claude' | 'codex' | 'acp';
  coverage: 'station-gated' | 'engine-direct' | 'not-delivered';
}

/**
 * #4828: whether Station marks a conversation as having read untrusted
 * content when an engine reads the web with its own built-in tools.
 * - `covered`: each of the engine's web-reading tools marks it;
 * - `partial`: only what the engine itself labels as a web read marks it;
 * - `uncovered`: nothing marks it. Never read as safe.
 * A shell command that downloads is not recognised on any engine.
 */
export interface NativeWebReadCoverage {
  engine: 'station' | 'claude' | 'codex' | 'acp' | 'muse';
  coverage: 'covered' | 'partial' | 'uncovered';
  /** What Station marks from, in the engine's own names. */
  signals: string[];
  /** Why the coverage is what it is. */
  reason: string;
}

/**
 * #3483: a stored trust setting that would widen what runs (a trusted
 * classification, an `allow`, trusted read-only hints) whose ownership
 * cannot be authenticated. It is not applied, and the integration does not
 * load, until a person keeps it or resets it.
 */
export interface IntegrationTrustReviewField {
  field: 'contentTrust' | 'permissions' | 'trustReadOnlyHints';
  /** The stored value, shown for review; never applied before a decision. */
  value: unknown;
}

export interface IntegrationTrustReview {
  fields: IntegrationTrustReviewField[];
}

/** A person's answer to an integration's trust review. */
export type IntegrationTrustReviewDecision = 'keep' | 'reset';

/** Installation provenance, separate from an execution or trust grant. */
export interface ToolOrigin {
  kind: 'station' | 'registry' | 'plugin' | 'manual' | 'unavailable';
  registryId?: string;
  registryName?: string;
  itemId?: string;
  pluginName?: string;
  version?: string;
  location?: string;
}

export interface ToolAccountStatus {
  ownership: 'instance' | 'principal';
  connectedAs: 'you-in-project' | 'you' | 'shared' | null;
  personal?: { connected: boolean };
  project?: { slug: string; connected: boolean };
  shared: { usable: boolean; connected: boolean };
  catalogAvailable?: boolean;
  /** Renewal facts for the account named by connectedAs. Older hosts omit them. */
  hasRefreshToken?: boolean;
  accessTokenExpiresAt?: number;
  /**
   * The scopes this caller chose at their last completed sign-in for the
   * account they would sign in as (empty: the server's own). Absent when
   * they have not chosen; the integration default then applies.
   */
  rememberedScopes?: string[];
}

export interface Prerequisite {
  id: string;
  name: string;
  description: string;
  status: 'installed' | 'missing' | 'error';
  /**
   * Set on a command-line program's own row when a completed lookup found it
   * on this computer, whatever its health check then said. `status` carries
   * the health (a program that is there but failed its version check is
   * `error`); this carries whether it is installed at all.
   */
  found?: boolean;
  category: 'required' | 'optional';
  source?: string;
  installGuide?: {
    steps: string[];
    commands?: string[];
    links?: string[];
  };
}

/** How a chat/agent is executed: by an external engine, or by Station's engine. */
export type ExecutionMode = 'external' | 'station';
export const EXECUTION_MODE = {
  EXTERNAL: 'external',
  STATION: 'station',
} as const;
export type ConnectionCapability =
  | 'llm'
  | 'embedding'
  | 'vectordb'
  | 'agent-runtime'
  | 'session-lifecycle'
  | 'tool-calls'
  | 'interrupt'
  | 'approvals'
  | 'resume'
  | 'reasoning-events'
  | 'external-process'
  | 'acp'
  | 'image-input'
  | 'file-input'
  /**
   * The adapter accepts a new user message mid-turn and folds it into the
   * model's current turn (true interleaved steering) instead of queuing it
   * for the next turn boundary. #613: no built-in adapter declares this
   * capability yet — it is an honest, unclaimed seam. A provider's
   * transport looking steering-adjacent (e.g. Claude's
   * AsyncUserMessageQueue accepting a mid-turn push) is not sufficient
   * evidence to declare it: whether that actually yields interleaved
   * steering vs. sequential queuing is an SDK-behavior question that has
   * to be verified against the live provider, not assumed from reading
   * its API surface.
   */
  | 'steering';

export type ConnectionStatus =
  | 'ready'
  | 'degraded'
  | 'missing_prerequisites'
  | 'disabled'
  | 'error';

/**
 * Optional, provider-reported controls and traits for one concrete model.
 *
 * Absence means the runtime did not report the capability. Consumers must not
 * invent controls from the provider name or treat an absent value as false.
 */
export interface ModelOptionCapabilities {
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  /** Provider-authored display copy keyed by the corresponding effort value. */
  effortLabels?: Record<string, string>;
  supportsAdaptiveThinking?: boolean;
  supportsFastMode?: boolean;
  fastModeLabel?: string;
  /** Exact service-tier ids and display names reported by the runtime. */
  serviceTiers?: { id: string; name: string; description?: string }[];
  defaultServiceTier?: string;
  supportsAutoMode?: boolean;
  contextWindow?: number;
  /**
   * Whether the engine reports this model accepts image input. Absent means
   * the runtime did not say (never "no"); `false` is a positive statement that
   * the model cannot read an image.
   */
  imageInput?: boolean;
}

export interface CatalogModelRoute {
  providerId: string;
  modelId: string;
  displayName?: string;
}

export function readCatalogModelRoute(
  value: unknown,
): CatalogModelRoute | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { providerId, modelId, displayName } = value as Record<string, unknown>;
  const valid = (field: unknown): field is string =>
    typeof field === 'string' && field.trim().length > 0 && field.length <= 512;
  if (!valid(providerId) || !valid(modelId)) return undefined;
  return {
    providerId,
    modelId,
    ...(valid(displayName) ? { displayName } : {}),
  };
}

export interface ModelOption {
  id: string;
  name: string;
  originalId: string;
  /** Size on disk in bytes, when the provider reports it (a local server does). */
  sizeBytes?: number;
  /** Structured engine catalog fields for display. The selector remains `id`. */
  catalogRoute?: CatalogModelRoute;
  /**
   * For alias/default entries, the concrete model id the engine reports this
   * entry currently resolves to (e.g. Claude's 'default' → 'claude-opus-5[1m]').
   * Lets surfaces show what "default" actually means instead of hiding the
   * engine's choice (#1012).
   */
  resolvedModel?: string;
  /**
   * The reviewed cross-connection identity for this route's model, when the
   * curated map recognises its provider-native id. Absent means unrecognised,
   * which is a real answer: surfaces must leave the route on its own rather
   * than match it to another by name (#943).
   */
  canonicalModelIdentity?: CanonicalModelIdentityReference;
  capabilities?: ModelOptionCapabilities;
}

export type RuntimeCatalogSource = 'live' | 'cached' | 'built-in' | 'none';

export interface RuntimeCatalogStatus {
  source: RuntimeCatalogSource;
  fetchedAt?: string | null;
  reason?: string | null;
  models: ModelOption[];
  builtInModels: ModelOption[];
  /** True when the provider reported a bounded, incomplete live catalog. */
  truncated?: boolean;
}

export type ConnectionEvidenceLevel =
  | 'discovered'
  | 'prerequisite-ready'
  | 'catalog-ready'
  | 'smoke-passed';

export type ConnectionSmokeStatus = 'not-tested' | 'passed' | 'failed';

export type ConnectionEvidenceFreshness = 'fresh' | 'stale' | 'unknown';

export type ConnectionSmokeFailureReason =
  | 'disabled'
  | 'missing-prerequisites'
  | 'unsupported-runtime'
  | 'start-failed'
  | 'turn-failed'
  | 'timeout'
  | 'cleanup-failed'
  | 'empty-response'
  | 'unexpected-response'
  | 'cancelled'
  | 'unknown';

export interface ConnectionSmokeEvidence {
  status: ConnectionSmokeStatus;
  freshness: ConnectionEvidenceFreshness;
  testedAt?: string;
  freshUntil?: string;
  provider?: string;
  model?: string;
  durationMs?: number;
  reasonCode?: ConnectionSmokeFailureReason;
  reason?: string;
  action?: string;
  /** Explicit dogfood smoke is bounded to exactly one user turn. */
  turnLimit: 1;
}

/**
 * The outcome of a readiness check on a model connection — the listing's own
 * model-catalog fetch, or an explicit `Test Connection`.
 *
 * COST (delta2 review M2, correcting an earlier "non-billable" claim): the
 * catalog request itself is not a generation and is not billed. An explicit
 * test may additionally issue ONE minimal chat request (`max_tokens: 1`) when
 * the provider offers no model catalogue — the only evidence that can prove a
 * catalogue-less endpoint can actually run work. Providers that honour
 * `max_tokens` bill approximately nothing; one that ignores it bills one
 * short completion. That request is made only from the explicit test ENDPOINT
 * (`POST /api/connections/:id/test`), which the operator's button, the CLI's
 * `connections test`, and SDK callers all reach — never from a listing,
 * a discovery pass, or any background poll.
 *
 * Distinct from `ConnectionSmokeEvidence`, which proves a complete chat turn
 * with the agent stack behind it. `not-checked` means nobody has asked yet; a
 * check is always bound to the configuration it observed, so editing a key
 * retires it rather than letting a stale pass vouch for new credentials.
 */
export interface ConnectionCheckEvidence {
  /**
   * - `not-checked`: nothing has asked this provider with this configuration.
   * - `passed`: it answered with a usable model catalog, or an explicit test
   *   or smoke completed against it.
   * - `catalog-unavailable`: it is REACHABLE but exposes no usable model
   *   catalog — a 404/405/501 on the catalog route, a response that is not a
   *   catalog, or a live but empty list. This proves the endpoint answers; it
   *   proves nothing about chat, so it can never read as Ready. Keeping it
   *   distinct from `failed` is what stops an OpenAI-compatible endpoint with
   *   working chat and no `/models` from being permanently marked broken.
   * - `failed`: the provider refused these settings (401/403 and other
   *   error responses).
   * - `unreachable`: Station could not reach the endpoint at all — DNS, a
   *   connection reset, a transport error. Distinct from `failed` because one
   *   transient listing must not become a durable refusal that overwrites an
   *   explicit pass and drops the connection out of recommendations. A body that is not JSON, or one too large to
   *   read, is `catalog-unavailable` instead: the endpoint answered.
   */
  status:
    | 'not-checked'
    | 'passed'
    | 'catalog-unavailable'
    | 'failed'
    | 'unreachable';
  checkedAt?: string;
  /**
   * `unreachable` only: Station is still inside the documented grace window
   * (`CONNECTION_UNREACHABLE_GRACE_OBSERVATIONS` consecutive observations or
   * `CONNECTION_UNREACHABLE_GRACE_MS`, whichever comes first) after a prior
   * pass, so this observation does not yet gate readiness — it is rendered as
   * "Unreachable — retrying" rather than as a refusal. Computed server-side;
   * a consumer must never re-derive it from timestamps of its own.
   */
  retrying?: boolean;
  /** The provider's own refusal, verbatim minus any secret it echoed back. */
  reason?: string;
  /**
   * Which request observed it. Both are the same kind of evidence — a real
   * model-catalog request made with this exact configuration — and the most
   * recent one wins:
   * - `explicit-test`: the operator pressed Test Connection.
   * - `catalog-discovery`: the listing's own catalogue fetch, which is what
   *   populates the Models count the user is looking at. Recording it is why
   *   "Ready" can never come from a saved string alone: a catalogue nobody
   *   actually fetched leaves the check
   *   `not-checked`, and the connection reads "Saved — not verified".
   *
   * Recency decides between them, with one exception: a `catalog-unavailable`
   * discovery result is the WEAKEST observation there is — "no catalog here"
   * says nothing new about a connection an explicit test or smoke has already
   * driven end to end — so it never downgrades a passed `explicit-test`
   * receipt. A refusal or a live catalogue always records.
   *
   * Absent only on `not-checked`, where no request was observed.
   */
  source?: 'explicit-test' | 'catalog-discovery';
  /**
   * OpenAI-compatible addresses only: which request formats the address was
   * last seen to answer, for this exact configuration (an edit retires it).
   * Absent until a format check has asked. Station never translates between
   * formats, so this decides which engines can be routed through the address.
   */
  formats?: Record<ProviderApiFormat, ProviderFormatAnswer>;
  /** When `formats` was observed. */
  formatsCheckedAt?: string;
}

/**
 * The request formats Station can route an engine through a server in: OpenAI
 * Chat Completions (Station's own engine), OpenAI Responses (Codex) and
 * Anthropic Messages (Claude Code). Station never translates between them.
 */
export type ProviderApiFormat =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic-messages';

/**
 * What a format check saw of one format. `unknown` is a check that could not
 * tell (the server refused the key, was limiting requests, or did not answer),
 * which is never read as either answer.
 */
export type ProviderFormatAnswer = 'answers' | 'does-not-answer' | 'unknown';

/**
 * The format each engine Station can route through a proxy needs. Routing
 * exists for Claude Code and Codex only; no other engine has an entry.
 */
export const ENGINE_PROXY_FORMAT = {
  claude: 'anthropic-messages',
  codex: 'openai-responses',
} as const satisfies Record<string, ProviderApiFormat>;

/**
 * What checking a provider that is not saved yet observed
 * (`POST /api/connections/check`). Nothing about it is stored: a person keeps
 * the settings only after `passed`, so a refused key never replaces a saved one
 * and a refused new provider is never created.
 */
export interface ConnectionPreSaveCheck {
  status: Exclude<ConnectionCheckEvidence['status'], 'not-checked'>;
  /**
   * Why the check did not pass, as one of Station's fixed sentences chosen by
   * the kind of failure. Never the provider's or the transport's own text.
   */
  reason?: string;
  checkedAt: string;
  /**
   * The first models its live catalogue listed (at most 50, each id and name
   * at most 120 characters, with any echo of the submitted settings removed);
   * empty when it listed none.
   */
  models: Array<{ id: string; name: string }>;
  /** How many models the catalogue listed in all, which may exceed `models`. */
  modelCount?: number;
  /**
   * Present when the provider listed models and every one repeated a secret
   * the check was sent, so Station dropped them all. `models` is then empty
   * because Station hid the list, not because the provider has none, and a
   * check that would otherwise have passed on that list is `catalog-unavailable`
   * with a `reason` saying so, until a model is named.
   */
  modelListHidden?: true;
  /**
   * Which request formats the address answers. Present only when the check was
   * asked to detect them (`config.apiFormat: "detect"`) and the provider
   * passed. Each answer is an enumerated value read off an HTTP status, never
   * text the server sent.
   */
  formats?: Record<ProviderApiFormat, ProviderFormatAnswer>;
  /**
   * `sent`: one short message was answered. `failed`: it was refused or
   * errored. `not-sent`: there was no model to send it to, or the catalogue
   * already answered.
   */
  testMessage: 'sent' | 'failed' | 'not-sent';
}

/**
 * How many consecutive unreachable observations a connection with a prior
 * pass is allowed before its unreachability gates readiness.
 *
 * Automatic catalogue discovery runs on every model-connection listing, so a
 * single DNS hiccup or connection reset is a routine event, not a verdict on
 * the connection. Repetition is: three listings in a row that could not reach
 * the endpoint is no longer a blip.
 */
export const CONNECTION_UNREACHABLE_GRACE_OBSERVATIONS = 3;

/**
 * How long unreachability is tolerated after a prior pass before it gates
 * readiness, whatever the observation count. Bounds the case where listings
 * are infrequent: ten minutes of not being able to reach a provider is a real
 * problem even if only one request has been made in that window.
 */
export const CONNECTION_UNREACHABLE_GRACE_MS = 10 * 60 * 1000;

/**
 * Does this check receipt gate readiness?
 *
 * ONE derivation, shared by the readiness evidence, the recommendation gate
 * and the provider presentation, so those three cannot disagree about what a
 * receipt means. A refusal always gates. Unreachability gates only once it is
 * out of its grace window (see `ConnectionCheckEvidence.retrying`, computed
 * server-side). `catalog-unavailable` never gates: the endpoint answered and
 * merely has no catalogue, which cannot claim Ready but is not a fault.
 */
export function connectionCheckGatesReadiness(
  check:
    | Pick<ConnectionCheckEvidence, 'status' | 'retrying'>
    | null
    | undefined,
): boolean {
  if (!check) return false;
  if (check.status === 'failed') return true;
  return check.status === 'unreachable' && check.retrying !== true;
}

/**
 * Does a check receipt outrank a passed smoke?
 *
 * A passed smoke is a complete chat turn — strictly stronger evidence than
 * any catalogue answer — so it is read before a `catalog-unavailable` or a
 * stale refusal, or a working connection could never repair its own
 * presentation. But precedence is not unconditional (delta2 review H3): smoke
 * receipts stay fresh for 24 hours, so an unconditional rule let a smoke that
 * passed at 09:00 keep rendering "Ready" through a genuine 401 observed at
 * 10:00, while system status was already gating the connection. A gating
 * receipt observed AFTER the smoke describes a later state of the world and
 * wins; an older one does not.
 */
export function connectionCheckOutranksSmoke(
  check:
    | Pick<ConnectionCheckEvidence, 'status' | 'retrying' | 'checkedAt'>
    | null
    | undefined,
  smoke: Pick<ConnectionSmokeEvidence, 'testedAt'> | null | undefined,
): boolean {
  if (!connectionCheckGatesReadiness(check) || !check?.checkedAt) return false;
  const smokeAt = smoke?.testedAt ? Date.parse(smoke.testedAt) : Number.NaN;
  const checkAt = Date.parse(check.checkedAt);
  if (Number.isNaN(checkAt)) return false;
  // An unparseable/absent smoke timestamp cannot be shown to be newer, and a
  // gating receipt must not be hidden by evidence whose age is unknown.
  return Number.isNaN(smokeAt) || checkAt > smokeAt;
}

export interface ConnectionReadinessEvidence {
  evidenceVersion: 1;
  level: ConnectionEvidenceLevel;
  observedAt: string;
  freshness: ConnectionEvidenceFreshness;
  summary: string;
  action?: string;
  smoke: ConnectionSmokeEvidence;
  /**
   * Present on model connections, whose `status` is derived from "a non-empty
   * string is saved in the key box" and therefore reads `ready` for a key the
   * provider has never accepted.
   */
  check?: ConnectionCheckEvidence;
}

export interface ConnectionConfig {
  id: string;
  kind: import('./connection.js').ConnectionKind;
  type: string;
  name: string;
  enabled: boolean;
  description?: string;
  capabilities: ConnectionCapability[];
  config: Record<string, unknown>;
  status: ConnectionStatus;
  prerequisites: Prerequisite[];
  lastCheckedAt?: string | null;
  readinessEvidence?: ConnectionReadinessEvidence;
}

/**
 * Names what blocks a connection that is not ready: each missing or errored
 * required prerequisite with its first fix step and command. Only the
 * prerequisite's name, id and catalog install guide are used. Readiness
 * evidence text (a failed smoke's reason) can carry remote error text, so it
 * is deliberately not surfaced to a delegating agent. Empty when no
 * prerequisite is recorded, so a caller appends it only when present.
 */
export function describeConnectionBlockers(
  connection: Pick<ConnectionConfig, 'prerequisites'>,
): string {
  const blocked = (connection.prerequisites ?? []).filter(
    (p) => p.category === 'required' && p.status !== 'installed',
  );
  if (blocked.length > 0) {
    return blocked
      .map((p) => {
        const guide = p.installGuide;
        const fix = [
          guide?.steps?.[0],
          guide?.commands?.[0] ? `run \`${guide.commands[0]}\`` : undefined,
        ].filter(Boolean);
        return `${p.name} (${p.id}) is ${p.status === 'error' ? 'failing' : 'missing'}${
          fix.length > 0 ? `: ${fix.join('; ')}` : ''
        }`;
      })
      .join('. ');
  }
  return '';
}

export interface ModelConnectionConfig extends ConnectionConfig {
  kind: 'model';
}

export interface AgentConnectionView extends ConnectionConfig {
  id: EngineConnectionId;
  kind: 'agent';
  /** Absent for an explicit Add or an older Station that did not record who added it. */
  addedBy?: 'station';
  config: ConnectionConfig['config'] & {
    engineId?: unknown;
    executionClass?: unknown;
    /** Saved environment variable names, including empty-string masks. */
    envConfigured?: string[];
  };
  /**
   * User-facing placement for an engine connection.
   *
   * - ready: detected and usable now (including zero-config local apps)
   * - configured: explicitly added, but disabled or still needs setup
   * - available: supported by this Station, but not yet added or usable
   */
  setup: {
    state: 'ready' | 'configured' | 'available';
    detected: boolean;
    configured: boolean;
  };
  /** Adapter-declared model execution identity; absence is unknown. */
  modelExecution?: ModelInventoryExecutionIdentity;
  /** Adapter-declared continuity; absent older/plugin rows mean no native capability. */
  continuity?: import('./provider.js').ProviderContinuityCapabilities;
  /**
   * #2266: the adapter's declared model-launch capability: whether an
   * explicit model selector is applied at each lifecycle point. Independent
   * of `runtimeCatalog`: an engine can apply a selector it cannot enumerate,
   * so an empty catalog never means selection is unsupported. Absent (an
   * older host, or an adapter that declares none) is unknown.
   */
  modelLaunch?: import('./provider.js').ModelLaunchCapabilities;
  runtimeCatalog?: RuntimeCatalogStatus;
  /** Live ACP provider-routing evidence; absent on non-ACP connections. */
  providerRouting?: ACPProviderRoutingStatus;
  capabilityInventory?: ProviderCapabilityInventory;
  /** Non-secret credential-profile and recovery policy state, when configured. */
  credentialRecovery?: CredentialRecoveryGroupProjection;
  /**
   * station#1549: this connection's own live-handshake evidence for the
   * control-plane capability derivation
   * (`engine-capability-matrix.ts`'s `engineControlPlaneCapability`).
   * Carried on the connection, not on the matrix, because it is a property
   * of THE CONNECTED CLI negotiated at `initialize`, not of the engine
   * class. Absent means Station has not observed this connection — which is
   * a different fact from an observed "no", and the derivation treats them
   * differently.
   */
  controlPlaneObservation?: ControlPlaneObservation;
}

export interface AgentConnectionSettings {
  name?: string;
  enabled?: boolean;
  /**
   * Engine-connection runtime config. Claude and Codex connections accept
   * additional keys (station#2072, for routing a connection through a
   * local model proxy):
   *
   * - `proxyConnectionId`: an explicitly selected saved OpenAI-compatible model
   *   connection. Its current address/key are resolved at launch; credentials
   *   are not copied into this engine configuration. Missing or disabled proxies
   *   refuse launch. Native Codex provider arguments preserve the config home.
   * - `env`: map of environment-variable name → string value, merged into
   *   every engine subprocess the connection spawns (sessions, model
   *   discovery, quota probes, source-home maintenance; adoption/login
   *   enrolment children are deliberately excluded — see below). Names must
   *   match `/^[A-Za-z_][A-Za-z0-9_]*$/`;
   *   Station-internal secret names and `TMPDIR` are refused (Station owns
   *   the engine spawn tmp dir). Empty-string values are honored — they
   *   mask an inherited variable. Oversized or malformed entries are
   *   dropped silently at sanitize time (64 entries, 32 KiB per value) —
   *   a value that vanishes was refused by one of those rules.
   * - `configHome`: explicit engine config home (`~` allowed), applied as
   *   `CLAUDE_CONFIG_DIR` (claude) / `CODEX_HOME` (codex). It wins over
   *   `useAppHome` (the station-managed app-home profile is not applied),
   *   but a selected credential profile still wins over both — profile
   *   resolution order is unchanged (see `AgentExecutionConfig.credentialProfileRef`).
   *   Changing or removing it after sessions exist does not migrate those
   *   sessions' history: resumed threads look for their transcripts under
   *   the home that was active when they last ran (adoption and
   *   source-affinity resume deliberately keep the global root — archive#896).
   *
   * Both keys are absent by default; a connection without them keeps the
   * engine's global config byte-identically.
   */
  config?: Record<string, unknown>;
  /** Explicit opt-in recovery configuration; credential values never belong here. */
  credentialRecovery?: CredentialProfileRegistryState;
}

export interface ProviderConnectionConfig {
  id: string;
  type: string;
  name: string;
  config: Record<string, unknown>;
  enabled: boolean;
  capabilities: ('llm' | 'embedding' | 'vectordb')[];
}

/**
 * OAuth credential identity of a remote tool server: the URL-standard
 * serialized endpoint with its fragment removed. Fragments never reach an
 * HTTP server; path trailing slashes and query ordering remain significant.
 */
export function toolServerOAuthResourceIdentity(
  def: Pick<ToolDef, 'transport' | 'endpoint'>,
): string | undefined {
  if (
    (def.transport !== 'sse' && def.transport !== 'streamable-http') ||
    !def.endpoint
  )
    return undefined;
  try {
    const endpoint = new URL(def.endpoint);
    endpoint.hash = '';
    return endpoint.href;
  } catch {
    return undefined;
  }
}

/**
 * Whether one integration definition may replace another, for its OAuth
 * client (GHSA-6qxp-vccf-f47h). Every writer of integration definitions calls
 * this with the definition it replaces (or none):
 *
 * - A pre-registered client names the issuer it belongs to.
 * - A bound client secret pins the issuer and the endpoint; dropping the
 *   reference is always allowed, so unbinding is the step that releases them.
 * - A write never introduces a reference to a different binding, and no
 *   definition is created already bound: only the bind operation, which
 *   changes nothing else, adds one.
 *
 * Throws with an operator-facing reason; returns nothing when allowed.
 */
export function assertToolOAuthClientWritable(
  current: ToolDef | undefined,
  next: ToolDef,
): void {
  const client = next.oauthClient;
  if (client?.clientId && !client.issuer)
    throw new Error(
      "A pre-registered OAuth client needs its authorization server's issuer.",
    );
  const nextRef = client?.clientSecretRef;
  if (!nextRef) return;
  const currentRef = current?.oauthClient?.clientSecretRef;
  if (!current || (currentRef !== undefined && currentRef !== nextRef))
    throw new Error(
      'Secret bindings can be changed only through the operator binding API.',
    );
  if (!client?.issuer)
    throw new Error(
      "Declare the client's authorization server before binding its secret.",
    );
  if (current.oauthClient?.issuer !== client.issuer)
    throw new Error(
      "Unbind the OAuth client secret before changing the client's authorization server.",
    );
  if (
    toolServerOAuthResourceIdentity(current) !==
    toolServerOAuthResourceIdentity(next)
  )
    throw new Error(
      'Unbind the OAuth client secret before changing the integration endpoint.',
    );
}

/**
 * A definition from outside Station (a registry, catalog, plugin or import)
 * never authors a secret-binding reference; only the binding routes do.
 */
export function withoutToolBindingReferences(def: ToolDef): ToolDef {
  const { secretEnvRefs: _env, oauthClient, ...rest } = def;
  if (!oauthClient) return rest;
  const { clientSecretRef: _secret, ...client } = oauthClient;
  return Object.keys(client).length > 0
    ? { ...rest, oauthClient: client }
    : rest;
}

/**
 * The MCP spec's Client ID Metadata Document shape: an HTTPS URL with a
 * non-root path, no credentials and no fragment. The SDK rejects anything
 * else at consent time; refusing it on write keeps a bad value out.
 */
export function isToolClientMetadataDocumentUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.pathname !== '/' &&
      !url.username &&
      !url.password &&
      !url.hash
    );
  } catch {
    return false;
  }
}

const SECRET_MARKER =
  /(?:^|[=:/])(?:ghp_|github_pat_|sk-|xox[baprs]-|AKIA)[a-z0-9_-]{8,}/i;
const CREDENTIAL_NAME =
  /(?:^|[-_])(?:api[-_]?keys?|access[-_]?keys?|private[-_]?keys?|tokens?|passwords?|passwd|secrets?|keys?|bearer|auth|authorization|authentication|credentials?|cookies?|oauth[0-9]*bearer)(?:[-_]|$)/i;
const ARGUMENT_FLAG = /^--?([a-z][a-z0-9_-]*)(?:[=:\s]\s*(.*))?$/i;
const HEADER_FLAG = /^(?:--headers?(?=[=\s]|$)|-H)(?:[=\s])?(.*)$/;
const HEADER_PAIR = /^([a-z][a-z0-9_-]*)\s*:\s*(.*)$/i;
const SECURE_PLACEHOLDER = /^\$\{([a-z_][a-z0-9_]{0,127})\}$/i;
const AUTH_SCHEME_VALUE = /\b(?:Bearer|Basic)\s+[^\s"'[\]{},]/i;

function credentialName(name: string): boolean {
  // Match words in dashed, underscored and camel-case names, including
  // acronym prefixes, without treating author, keyboard or monkey as secrets.
  return CREDENTIAL_NAME.test(
    name
      .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2'),
  );
}

function isSecurePlaceholder(
  value: unknown,
  secureEnvNames: readonly string[],
): boolean {
  if (typeof value !== 'string') return false;
  const match = SECURE_PLACEHOLDER.exec(value.trim());
  return Boolean(match && secureEnvNames.includes(match[1]));
}

function containsCredentialJson(
  value: string,
  secureEnvNames: readonly string[],
): boolean {
  if (!value.startsWith('{') && !value.startsWith('[')) return false;
  let input: unknown;
  try {
    input = JSON.parse(value);
  } catch {
    return false;
  }
  const pending = [input];
  while (pending.length > 0) {
    const node = pending.pop();
    if (typeof node === 'string' && AUTH_SCHEME_VALUE.test(node)) return true;
    if (!node || typeof node !== 'object') continue;
    for (const [key, field] of Object.entries(node)) {
      if (
        key.toLowerCase() === 'headers' &&
        field &&
        typeof field === 'object' &&
        Object.entries(field).some(
          ([header, value]) =>
            credentialName(header) &&
            !isSecurePlaceholder(value, secureEnvNames),
        )
      )
        return true;
      pending.push(field);
    }
  }
  return false;
}

function containsCredentialArguments(
  args: readonly string[],
  secureEnvNames: readonly string[],
): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index].trim();
    const option = ARGUMENT_FLAG.exec(arg);
    if (
      SECRET_MARKER.test(arg) ||
      AUTH_SCHEME_VALUE.test(arg) ||
      containsCredentialAssignment(arg) ||
      containsCredentialJson(option?.[2] ?? arg, secureEnvNames)
    )
      return true;

    const header = HEADER_FLAG.exec(arg);
    const headerValue = header ? header[1] || args[++index]?.trim() : arg;
    const pair = headerValue && HEADER_PAIR.exec(headerValue);
    if (header || (pair && credentialName(pair[1]))) {
      if (!pair || !isSecurePlaceholder(pair[2], secureEnvNames)) return true;
      continue;
    }

    if (!option || !credentialName(option[1])) continue;
    const value = option[2] ?? args[index + 1]?.trim();
    // An authentication mode selects a scheme without supplying material.
    if (
      option[1].toLowerCase() === 'auth-type' &&
      /^(?:basic|bearer|digest|none)$/i.test(value ?? '')
    )
      continue;
    if (!isSecurePlaceholder(value, secureEnvNames)) return true;
  }
  return false;
}

function containsCredentialAssignment(value: string): boolean {
  const assignments = value.matchAll(
    /(?:^|[\s"'=,;])(?:-e)?([a-z_][a-z0-9_]*)=/gi,
  );
  for (const [, name] of assignments) {
    if (credentialName(name)) return true;
  }
  return false;
}

/** Secure field names only. Legacy inline environment values do not back argument references. */
export function toolServerSecureEnvironmentNames(
  definition: Pick<
    ToolDef,
    'storedEnvNames' | 'secretEnvRefs' | 'secretEnv' | 'removeSecretEnvKeys'
  >,
): string[] {
  const names = new Set([
    ...(definition.storedEnvNames ?? []),
    ...Object.keys(definition.secretEnvRefs ?? {}),
    ...Object.entries(definition.secretEnv ?? {})
      .filter(([, value]) => value !== '')
      .map(([name]) => name),
  ]);
  for (const name of definition.removeSecretEnvKeys ?? []) names.delete(name);
  return [...names];
}

export type ToolServerConfigIssue =
  | 'headers'
  | 'arguments'
  | 'address'
  | 'definition';

/** Validate the portable, credential-free launch fields before they are stored. */
export function toolServerConfigIssue(input: {
  transport?: ToolDef['transport'];
  command?: string;
  args?: readonly string[];
  endpoint?: string;
  headers?: unknown;
  secureEnvNames?: readonly string[];
}): ToolServerConfigIssue | undefined {
  if (input.headers !== undefined) return 'headers';
  if (
    containsCredentialArguments(input.args ?? [], input.secureEnvNames ?? []) ||
    (input.command &&
      (SECRET_MARKER.test(input.command) ||
        AUTH_SCHEME_VALUE.test(input.command) ||
        containsCredentialAssignment(input.command) ||
        /(?:^|\s)(?:--headers?(?:[=\s]|$)|-H(?:\s|[='"]|[A-Z]))/i.test(
          input.command,
        )))
  )
    return 'arguments';
  if (input.transport === 'stdio' || (!input.transport && input.command)) {
    if (
      !input.command?.trim() ||
      input.endpoint ||
      input.command.includes('\0')
    )
      return 'definition';
    return undefined;
  }
  if (!input.endpoint || input.command || input.args?.length)
    return 'definition';
  try {
    const url = new URL(input.endpoint);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      /[?#%\\]/.test(input.endpoint) ||
      SECRET_MARKER.test(url.hostname) ||
      url.pathname
        .split('/')
        .some(
          (segment) =>
            segment !== '' && !/^[a-z][a-z0-9_-]{0,29}$/i.test(segment),
        ) ||
      SECRET_MARKER.test(url.pathname)
    )
      return 'address';
  } catch {
    return 'address';
  }
  return undefined;
}
