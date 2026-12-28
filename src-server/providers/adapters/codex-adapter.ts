import crypto from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import {
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import type {
  ConnectionQuotaResult,
  ConnectionQuotaSnapshot,
  ConnectionQuotaSnapshotUpdate,
} from '@kontourai/station-contracts/connection-quota';
import { mergeQuotaSnapshot } from '@kontourai/station-contracts/connection-quota';
import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import { STATION_CONFINEMENT_RECORD_METADATA_KEY } from '@kontourai/station-contracts/execution-confinement';
import type {
  CapabilityDeliveryChannelReport,
  CapabilityUndelivered,
  ProviderContinuityCapabilities,
  ProviderSessionSourceAffinity,
} from '@kontourai/station-contracts/provider';
import {
  ENGINE_APPROVAL_DECISIONS,
  ENGINE_SESSION_BINDING_DEAD_CODE,
  FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY,
  MODEL_SELECTION_RECEIPT_METADATA_KEY,
  modelSelectionReceipt,
  NATIVE_RESUME_BINDING_METADATA_KEY,
  NATIVE_RESUME_IDENTITY_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type {
  ProviderRuntimeEvent as CanonicalRuntimeEvent,
  ProviderRuntimeErrorEvent,
} from '@kontourai/station-contracts/runtime-events';
import type {
  ModelOptionCapabilities,
  Prerequisite,
} from '@kontourai/station-contracts/tool';
import { validateInputRequestContent } from '@kontourai/station-shared/input-request';
import { toolRequestNeedsPerson } from '@kontourai/station-shared/tool-request-preview';
import { codexInitialize } from '../../provider-handshakes.js';
import type {
  PreToolPolicyDecision,
  StagedPreToolPolicyEvaluator,
} from '../../runtime/agents/pre-tool-policy.js';
import { builtinStationApiServerId } from '../../runtime/bootstrap/station-control-runtime-env.js';
import { codexDynamicTools } from '../../runtime/mcp/codex-dynamic-tools.js';
import type { InvocationContext } from '../../runtime/types.js';
import {
  assertRequiredConfinementObserved,
  ConfinementRefusedError,
  observedConfinementRecord,
} from '../../security/confinement/confinement-provider.js';
import { managedEnginePrerequisites } from '../../security/managed-engine-limits.js';
import {
  engineProgramPrerequisite,
  resolveEngineProgram,
} from '../../services/connections/engine-program.js';
import type { engineProxyLaunch } from '../../services/connections/engine-proxy-routing.js';
import { engineSpawnTmpDirPath } from '../../services/infra/engine-spawn-tmpdir.js';
import { prepareManagedEngineWorkspace } from '../../services/infra/managed-engine-workspace.js';
import {
  commitEngineLaunch,
  engineSessionTmpDir,
} from '../../services/infra/session-tmpdir.js';
import { WORKLOAD_SESSION_ENV } from '../../services/infra/workload-budget.js';
import type { NativeSessionOwnership } from '../../services/orchestration/native-session-ownership.js';
import { isStationChatFolder } from '../../services/orchestration/no-project-chat-folder.js';
import { SESSION_CONFINEMENT_ROOT_METADATA_KEY } from '../../services/orchestration/session-project-identity.js';
import type { EngineMcpOAuthResolver } from '../../services/plugins/engine-mcp-oauth.js';
import {
  adapterSessionStartDuration,
  agentCapabilityUndelivered,
  appHomeSessions,
  codexToolServersDelivered,
  connectionQuotaReads,
  providerOps,
} from '../../telemetry/metrics.js';
import {
  restrictedNetworkStationControlTools,
  stationControlToolPolicy,
} from '../../tools/station-control-policy.js';
import {
  abortError,
  awaitSettlementWithin,
  raceWithSignal,
  throwIfAborted,
} from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import type { Logger } from '../../utils/logger.js';
import { onNdjsonLines } from '../../utils/ndjson-lines.js';
import type { BuiltinProviderAdapterMetadata } from '../adapter-shape.js';
import {
  type ProviderAdapterModelCatalog,
  type ProviderAdapterShape,
  type ProviderAdoptionHooks,
  type ProviderChildSteerResult,
  type ProviderDiscardSessionRecovery,
  type ProviderInterruptTurnResult,
  type ProviderNativeSessionIdentity,
  type ProviderSendTurnInput,
  type ProviderSession,
  type ProviderSessionAdoptInput,
  type ProviderSessionStartInput,
  type ProviderTaskStopResult,
  ProviderTurnEndedError,
  type ProviderTurnStartResult,
  SendTurnRefusedError,
  settledStartFailure,
  settleUnlaunchedStart,
} from '../adapter-shape.js';
import {
  type ResolvedAppHome,
  usageCredentialAccountKey,
} from '../app-home/app-home-profiles.js';
import { CredentialSelectionChangedError } from '../app-home/credential-expectation.js';
import {
  type ConnectionLaunchGuard,
  resolveAppHomeEnvForStart,
} from '../app-home/credential-profile-env.js';
import {
  buildCliRuntimePrerequisites,
  type CliAuthState,
  type CliCommandResult,
  findCliBinary,
  parseCliAuthState,
  runCliCommand,
  runReadinessProbe,
} from '../auth/cli-auth.js';
import {
  defaultCodexGlobalConfigDir,
  detectCodexAuthState,
} from '../auth/codex-auth.js';
import { savedAccountEnv } from '../auth/saved-account-env.js';
import {
  effectiveModelMetadata,
  reportedModelMetadata,
} from '../llm/effective-model-metadata.js';
import { providerFailure } from '../provider-failure.js';
import {
  classifyEngineStartupFailure,
  EngineStartupFailure,
  engineStartupFailureEvent,
} from '../provider-startup-failure.js';
import {
  decodeChatAttachments,
  rejectFileAttachments,
} from '../sessions/chat-attachments.js';
import {
  isCodexRolloutName,
  otherCodexRolloutName,
} from '../sessions/codex-rollout-file.js';
import { MAX_ROLLOUT_HEADER_BYTES } from '../sessions/codex-rollout-session-source.js';
import {
  isSessionSourceAffinity,
  snapshotSessionSourceAffinity,
} from '../sessions/session-source-affinity.js';
import { readStoredLeadingLine } from '../sessions/transcript-file-io.js';
import { acpStationControlAuthIsBounded } from './acp-launch-tool-servers.js';
import { toPassthroughToolDef } from './agent-tool-server-mapping.js';
import {
  assertExecutionOverrideDelivery,
  mergeCapabilityDeliveryMetadata,
} from './capability-delivery-metadata.js';
import {
  codexChildSteerTarget,
  codexRunningChildTurnId,
  codexRunningChildTurns,
  refreshCodexChildSteerControls,
  requestStop as requestCodexChildStop,
} from './codex-adapter-child-work.js';
import {
  codexResumeCursor,
  endsAtCompletedCodexTurn,
  extractForkedThread,
  extractStringField,
  extractThread,
  extractTurn,
  isResumeCursor,
  mapApprovalResolutionStatus,
  resolveApprovalOutcome,
  resolveSessionGrantAutoApproval,
} from './codex-adapter-events.js';
import {
  CodexAdapterTransport,
  createCodexProcess,
  createCodexSessionRecord,
} from './codex-adapter-transport.js';
import {
  type CodexSessionRecord,
  codexTurnAlreadyTerminal,
  markCodexTurnTerminal,
} from './codex-adapter-types.js';
import { CODEX_APPROVAL_ACKNOWLEDGEMENT } from './codex-approval-delivery.js';
import {
  codexSandboxModeOfPolicy,
  mapCodexApprovalReviewer,
  mapCodexKnobsToApprovalMode,
  planCodexTurnSandbox,
  readCodexSandboxPolicy,
  reportedCodexThreadSandbox,
  resolveCodexExecutionKnobs,
} from './codex-approval-mode.js';
import { CodexBoundToolChannel } from './codex-bound-tool-channel.js';
import {
  codexConfinementConfigArgs,
  codexThreadSandboxRequest,
  describeCodexSandboxGap,
  observeCodexSandboxPosture,
  requiredByReportedPolicy,
  STATION_CODEX_PERMISSION_PROFILE,
} from './codex-confinement.js';
import { CodexGoals } from './codex-goals.js';
import {
  type CodexStationMcpAuth,
  type CodexToolServerSkip,
  resolveCodexMcpServers,
} from './codex-mcp-passthrough.js';
import type { CodexModelOptions } from './codex-models.js';
import { terminateCodexProcess } from './codex-process-termination.js';
import { findUnaccountedCodexConfig } from './codex-project-config-provenance.js';
import {
  CODEX_TOOL_LIST_CHANGED_FEATURE,
  CodexToolFamilyQualification,
} from './codex-tool-families.js';
import { applyEngineProxyAuthPrerequisite } from './engine-proxy-auth-prerequisite.js';
import { externalPreToolPolicyIdentity } from './external-pre-tool-policy-identity.js';
import { codexAnswers, codexInputRequest } from './harness-questions.js';
import {
  nativeResumeBindingKey,
  nativeSessionIdentityKey,
} from './native-resume-binding.js';

type CodexAdapterLogger = Pick<Logger, 'warn'>;
type CodexExecutionKnobs = NonNullable<
  ReturnType<typeof resolveCodexExecutionKnobs>
>;

interface CodexAdapterOptions {
  promptSuggestionsEnabled?: () => boolean;
  /**
   * #2376 slice 3: the `codex-tool-families` Feature Preview. On, a Codex
   * whose version qualified gets Station Control as tool families on the
   * header-token path (`toolFamiliesAdmitted`). Absent means off.
   */
  toolFamiliesEnabled?: () => boolean;
  boundToolsEnabled?: () => boolean;
  boundToolsEpoch?: () => number | undefined;
  resolveBoundToolPolicy?: (
    input: ProviderSessionStartInput,
  ) => Promise<StagedPreToolPolicyEvaluator | undefined>;
  createBoundTools?: (input: {
    sessionId: string;
    tenantExecutionContext?: import('@kontourai/station-contracts/tenancy').TenantExecutionContext;
    includeBrowser: boolean;
    includeDevices: boolean;
    /** The whole station-control catalog, at `bound` (#2376 slice 2). */
    stationControl?: { allowedTools?: readonly string[] };
    isCurrent: () => boolean;
  }) => Promise<
    import('../../runtime/mcp/station-control-in-process.js').CodexBoundToolServer
  >;
  resolvePluginGateways?: import('../../services/plugins/plugin-tool-gateway.js').ResolvePluginGateways;
  resolveMcpOAuth?: EngineMcpOAuthResolver;
  processFactory?: (
    appHomeEnv?: Record<string, string>,
    extraArgs?: string[],
    tmpDir?: string,
    binaryPath?: unknown,
  ) => ReturnType<typeof createCodexProcess>;
  now?: () => Date;
  /**
   * App-home profile env (archive#896 wave 2, agent-engine-unification.md §6.1's
   * overlay model, channel 2) — `undefined` when the codex
   * connection has not opted in (`config.useAppHome`). For a selected
   * credential profile it is the profile's env overlay under its `CODEX_HOME`
   * (#2966), and a failure throws `CredentialProfileEnvironmentError`,
   * which `resolveAppHomeEnv` never degrades. Applied at `startSession` and
   * quota reads only — model discovery deliberately keeps today's
   * byte-identical global env (Ambiguity C).
   */
  getAppHomeEnv?: (
    credentialProfileRef?: string | null,
    expectedCredential?: ProviderSessionStartInput['expectedCredential'],
  ) => Promise<ResolvedAppHome | undefined>;
  nativeSessionOwnership?: NativeSessionOwnership;
  /**
   * station#2072: per-connection env overrides + explicit config home,
   * resolved from `AgentConnectionSettings.config` (`env` map and
   * `configHome`, sanitized and tilde-expanded by the runtime's closure —
   * see `connection-env.ts`). `undefined` when the connection configured
   * neither; the adapter then keeps today's byte-identical spawn calls.
   * Applied to EVERY `codex app-server` child of this connection —
   * sessions (merged under the app-home/source-affinity home key), model
   * discovery, and quota probes — because a proxy-routed connection's
   * catalog and account observations must reflect the proxy. A resolution
   * failure degrades to `undefined` with a warning; this layer asserts no
   * credentials, so it never blocks a spawn.
   */
  getConnectionEnv?: () => Promise<Record<string, string> | undefined>;
  getConnectionLaunch?: (
    guard?: ConnectionLaunchGuard,
  ) => Promise<ReturnType<typeof engineProxyLaunch>>;
  /**
   * Readiness seams, injectable so the installed branch and the probe's
   * environment are exercised on any host (a host without `codex` would
   * otherwise short-circuit before the login probe runs). Default to
   * `findCliBinary` and `runCliCommand`.
   */
  findBinary?: (command: string) => string | null;
  runCommand?: (
    command: string,
    args: string[],
    signal?: AbortSignal,
    envOverlay?: Record<string, string>,
  ) => Promise<CliCommandResult | null>;
  /** Resolve only a source-owned affinity registered by runtime composition. */
  resolveSourceHome?: (
    affinity: ProviderSessionSourceAffinity,
  ) => string | null | Promise<string | null>;
  /**
   * The env overlay a resolved source home requires: a credential profile's
   * routing overlay when the home is that profile's, else undefined. A
   * rejection refuses the continuation; it never falls back to the bare home,
   * which would pair the profile's credentials with another endpoint.
   */
  resolveSourceHomeEnv?: (
    sourceHome: string,
  ) => Promise<Record<string, string> | undefined>;
  /**
   * archive#1195: mints a per-session, short-lived, station-control-scoped
   * bearer credential delivered only through private thread configuration — called ONLY when the resolved agent's
   * `toolServers` includes the canonical built-in station-control server
   * (see `resolveAgentToolServers`). `threadId` is Station's own session
   * id, used as the token's revocation key. Undefined/missing (older/test
   * callers) degrades to skipping the built-in server's delivery entirely
   * (codex-mcp-passthrough.ts never falls back to any other credential) —
   * never a thrown/blocked session start.
   */
  mintStationControlMcpAuth?: (
    threadId: string,
    tenantExecutionContext?: import('@kontourai/station-contracts/tenancy').TenantExecutionContext,
    allowedTools?: readonly string[],
    coordinatorGeneration?: number,
    /** #2376 slice 3: the credential starts at the tool-family index. */
    toolFamilies?: true,
  ) => CodexStationMcpAuth | undefined;
  mintStationKnowledgeMcpAuth?: (
    threadId: string,
    tenantExecutionContext?: import('@kontourai/station-contracts/tenancy').TenantExecutionContext,
    allowedTools?: readonly string[],
    coordinatorGeneration?: number,
  ) => CodexStationMcpAuth | undefined;
  /** Best-effort cleanup counterpart to `mintStationControlMcpAuth` — called
   * on ordinary session stop. Never required to be provided; a missing
   * closure just means the token lives out its bounded TTL instead. */
  revokeStationControlMcpAuth?: (threadId: string) => void;
  logger?: CodexAdapterLogger;
  /** Test-only override; production reads are always bounded to five seconds. */
  quotaTimeoutMs?: number;
  /** Station home for private workspaces of otherwise-unbound sessions. */
  managedWorkspaceHomeDir?: string;
  /** Test-only cache controls; production cache is 30 seconds and 64 entries. */
  quotaCacheTtlMs?: number;
  quotaCacheMaxEntries?: number;
}

/** The Agent's canonical built-in station-control entry, if it has one. */
function canonicalStationControl(input: ProviderSessionStartInput) {
  const candidate = input.agent?.toolServers?.find(
    (server) => server.id === 'station-control',
  );
  return candidate &&
    builtinStationApiServerId(candidate.id, toPassthroughToolDef(candidate)) ===
      'station-control'
    ? candidate
    : undefined;
}

/** `(allowedTools ?? toolNames ?? []) − disabledTools`, or `allowedTools`. */
function selectedStationControlTools(
  control: NonNullable<ReturnType<typeof canonicalStationControl>>,
): readonly string[] | undefined {
  return control.disabledTools?.length
    ? (control.allowedTools ?? control.toolNames ?? []).filter(
        (name) => !control.disabledTools!.includes(name),
      )
    : control.allowedTools;
}

/**
 * The largest arguments Codex may hand a bound tool, by tool. Browser and
 * device tools take small inputs, and their whole input lands in a durable
 * approval event, so they keep 40,000 bytes in every Session. The rest of
 * the station-control catalog accepts what its HTTP route accepts
 * (`html_render` takes up to 256 KiB of HTML).
 */
const BOUND_TOOL_ARGUMENT_MAX_BYTES = 40_000;
const BOUND_CATALOG_ARGUMENT_MAX_BYTES = 1_048_576;

function boundToolArgumentMaxBytes(name: string, catalog: boolean): number {
  return catalog && !name.startsWith('browser_') && !name.startsWith('device_')
    ? BOUND_CATALOG_ARGUMENT_MAX_BYTES
    : BOUND_TOOL_ARGUMENT_MAX_BYTES;
}

function codexBoundToolResult(value: unknown) {
  if (
    !value ||
    typeof value !== 'object' ||
    !('content' in value) ||
    !Array.isArray(value.content)
  )
    throw new Error('bound-tool-executed-result-withheld');
  const items = value.content.map((item: unknown) => {
    if (!item || typeof item !== 'object')
      throw new Error('bound-tool-executed-result-withheld');
    const content = item as Record<string, unknown>;
    if (content.type === 'text' && typeof content.text === 'string')
      return { type: 'inputText', text: content.text };
    if (
      content.type === 'image' &&
      typeof content.data === 'string' &&
      typeof content.mimeType === 'string' &&
      /^image\/(png|jpeg|webp|gif)$/.test(content.mimeType)
    )
      return {
        type: 'inputImage',
        imageUrl: `data:${content.mimeType};base64,${content.data}`,
      };
    throw new Error('bound-tool-executed-result-withheld');
  });
  // An MCP-app tool (basis, session inventory) puts its data here and only a
  // summary in `content`; Codex's MCP client shows it to the model, so the
  // dynamic-tool reply does too.
  if (
    'structuredContent' in value &&
    value.structuredContent &&
    typeof value.structuredContent === 'object'
  )
    items.push({
      type: 'inputText',
      text: JSON.stringify(value.structuredContent),
    });
  const refused = items.some((item) => {
    if (item.type !== 'inputText' || typeof item.text !== 'string')
      return false;
    try {
      const parsed: unknown = JSON.parse(item.text);
      return (
        !!parsed &&
        typeof parsed === 'object' &&
        'ok' in parsed &&
        parsed.ok === false
      );
    } catch {
      return false;
    }
  });
  const result = {
    contentItems: items,
    success: !refused && !('isError' in value && value.isError === true),
  };
  if (Buffer.byteLength(JSON.stringify(result)) > 8 * 1024 * 1024)
    throw new Error('bound-tool-executed-result-withheld');
  return result;
}

interface CodexNativeAdoption {
  input: ProviderSessionAdoptInput;
  hooks: ProviderAdoptionHooks;
  marker: string;
}

function mapReasoningEffort(options?: CodexModelOptions): string | null {
  const effort = options?.effort ?? options?.reasoningEffort;
  return typeof effort === 'string' && effort.trim() ? effort.trim() : null;
}

function mapServiceTier(options: CodexModelOptions): string | null {
  if (options.serviceTier === null) return null;
  if (typeof options.serviceTier === 'string' && options.serviceTier.trim())
    return options.serviceTier.trim();
  if (options.fastMode === true) return 'fast';
  return null;
}

function mapCodexModelCatalogEntry(model: any): {
  id: string;
  name: string;
  originalId: string;
  capabilities?: ModelOptionCapabilities;
} | null {
  const id =
    typeof model?.model === 'string'
      ? model.model
      : typeof model?.id === 'string'
        ? model.id
        : null;
  if (!id) return null;
  const name =
    typeof model?.displayName === 'string' &&
    model.displayName.trim().length > 0
      ? model.displayName
      : id;
  const supportedEffortLevels: string[] = [];
  const effortLabels: Record<string, string> = {};
  if (Array.isArray(model.supportedReasoningEfforts)) {
    for (const option of model.supportedReasoningEfforts) {
      const effort =
        typeof option === 'object' &&
        option !== null &&
        typeof (option as { reasoningEffort?: unknown }).reasoningEffort ===
          'string'
          ? (option as { reasoningEffort: string }).reasoningEffort
          : null;
      if (
        effort &&
        !supportedEffortLevels.includes(effort) &&
        supportedEffortLevels.length < 16
      ) {
        supportedEffortLevels.push(effort);
        const label =
          typeof option.description === 'string' &&
          option.description.trim().length > 0 &&
          option.description.trim().length <= 128
            ? option.description.trim()
            : undefined;
        if (label) effortLabels[effort] = label;
      }
    }
  }
  const serviceTiers: NonNullable<ModelOptionCapabilities['serviceTiers']> = [];
  const reportedTiers =
    Array.isArray(model.serviceTiers) && model.serviceTiers.length
      ? model.serviceTiers
      : Array.isArray(model.additionalSpeedTiers)
        ? model.additionalSpeedTiers.map((id: unknown) => ({
            id,
            name:
              id === 'fast' ? 'Fast' : id === 'ultrafast' ? 'Ultrafast' : id,
          }))
        : [];
  for (const tier of reportedTiers) {
    if (
      !tier ||
      typeof tier !== 'object' ||
      typeof tier.id !== 'string' ||
      !tier.id.trim() ||
      tier.id.length > 128 ||
      serviceTiers.some((entry) => entry.id === tier.id)
    )
      continue;
    const name =
      typeof tier.name === 'string' &&
      tier.name.trim() &&
      tier.name.length <= 128
        ? tier.name.trim()
        : tier.id;
    const description =
      typeof tier.description === 'string' &&
      tier.description.trim() &&
      tier.description.length <= 512
        ? tier.description.trim()
        : tier.id === 'ultrafast'
          ? 'Lower latency, higher cost.'
          : undefined;
    serviceTiers.push({
      id: tier.id,
      name,
      ...(description ? { description } : {}),
    });
    if (serviceTiers.length === 16) break;
  }
  if (
    serviceTiers.length &&
    !serviceTiers.some(
      (tier) => tier.id === 'default' || tier.id === 'standard',
    )
  )
    // The CLI can list only extra tiers; "default" explicitly selects Standard.
    serviceTiers.unshift({ id: 'default', name: 'Standard' });
  const supportsFastMode = serviceTiers.some(
    (tier) => tier.id === 'fast' || tier.id === 'priority',
  );
  const modalities = model.inputModalities;
  const imageInput =
    Array.isArray(modalities) &&
    modalities.length &&
    modalities.every((entry: unknown) => typeof entry === 'string')
      ? modalities.includes('image')
      : undefined;
  const capabilities: ModelOptionCapabilities | undefined =
    supportedEffortLevels.length > 0 ||
    serviceTiers.length > 0 ||
    imageInput !== undefined
      ? {
          ...(imageInput !== undefined ? { imageInput } : {}),
          ...(supportedEffortLevels.length > 0
            ? {
                supportsEffort: true,
                supportedEffortLevels,
                ...(Object.keys(effortLabels).length > 0
                  ? { effortLabels }
                  : {}),
              }
            : {}),
          ...(supportsFastMode
            ? { supportsFastMode: true, fastModeLabel: 'Fast' }
            : {}),
          ...(serviceTiers.length ? { serviceTiers } : {}),
          ...(typeof model.defaultServiceTier === 'string' &&
          serviceTiers.some((tier) => tier.id === model.defaultServiceTier)
            ? { defaultServiceTier: model.defaultServiceTier }
            : {}),
        }
      : undefined;
  return {
    id,
    name,
    originalId: id,
    ...(capabilities ? { capabilities } : {}),
  };
}

type CodexModelListResult = {
  data?: Array<any>;
  nextCursor?: string | null;
};

/** The executable name this adapter probes and spawns. */
const CODEX_CLI_COMMAND = 'codex';
/** How long a resolver's admission answer waits for its Session start. */
const TOOL_FAMILY_ADMISSION_HOLD_MS = 5 * 60_000;
const TOOL_FAMILY_ADMISSIONS_MAX = 256;

const CODEX_MODEL_MAX_ENTRIES = 1000;
const CODEX_MODEL_MAX_PAGES = 32;
const CODEX_MODEL_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const CODEX_MODEL_CACHE_TTL_MS = 30 * 1000;
const CODEX_MODEL_DISCOVERY_TIMEOUT_MS = 15 * 1000;
const CODEX_QUOTA_TIMEOUT_MS = 5_000;
/** Pull reads are short-lived so logout/profile changes cannot be masked. */
const CODEX_QUOTA_CACHE_TTL_MS = 30 * 1000;
const CODEX_QUOTA_CACHE_MAX_ENTRIES = 64;
const CODEX_ADOPTION_REQUEST_TIMEOUT_MS = 15_000;
const CODEX_ADOPTION_LIST_PAGE_LIMIT = 100;
const CODEX_ADOPTION_LIST_MAX_PAGES = 8;
const CODEX_ADOPTION_READ_MAX_CANDIDATES = 32;
const CODEX_ADOPTION_RECONCILIATION_TIMEOUT_MS = 30_000;
const CODEX_ADOPTION_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const CODEX_ADOPTION_MAX_FORK_TURNS = 10_000;
/**
 * #2486 review: a child's own `turn/interrupt` only settles on a response or
 * the process exiting (`CodexAdapterTransport.sendRequest`) — unbounded, a
 * hung child RPC would re-hang exactly the path this feature exists to
 * unblock (the parent step). A few seconds is generous against the live
 * captures, where a child interrupt round-trip took single-digit
 * milliseconds (codex-0.155.1-collab-v1-client-interrupt-unblocks-parent.jsonl).
 */
const CODEX_CHILD_INTERRUPT_TIMEOUT_MS = 5_000;
const CODEX_THREAD_SOURCE_KINDS = [
  'cli',
  'vscode',
  'exec',
  'appServer',
  'subAgent',
  'subAgentReview',
  'subAgentCompact',
  'subAgentThreadSpawn',
  'subAgentOther',
  'unknown',
] as const;

function quotaCacheIdentity(options: {
  connectionId: string;
  credentialProfileRef?: string;
  accountScope: 'profile' | 'global';
}): { cacheKey: string; accountScope: 'profile' | 'global' } {
  const accountIdentity =
    options.accountScope === 'profile'
      ? `profile:${options.credentialProfileRef ?? ''}`
      : 'global';
  return {
    accountScope: options.accountScope,
    cacheKey: `${options.connectionId}\u0000${accountIdentity}`,
  };
}

class CodexQuotaTransportError extends Error {
  constructor(
    readonly code: string | number | undefined,
    message: string,
  ) {
    super(message);
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function boundedIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim() &&
    Buffer.byteLength(value) <= 512 &&
    !Array.from(value).some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    })
  );
}

function nativeUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      value,
    )
  );
}

function boundedFilesystemPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    Buffer.byteLength(value) <= 4096 &&
    !Array.from(value).some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code === 0 || (code >= 0x7f && code <= 0x9f);
    })
  );
}

function boundedRemainingTime(deadline: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new Error('Codex cleanup reconciliation exceeded its deadline.');
  }
  return Math.min(5_000, remaining);
}

function timestampMillis(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value * 1_000;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

async function readCodexAdoptionRolloutHeader(
  sourceHome: string,
  listedPath: string,
): Promise<{
  id: string;
  forkedFromId: string;
  threadSource: string;
} | null> {
  try {
    if (!isAbsolute(listedPath) || !isCodexRolloutName(listedPath)) {
      return null;
    }
    // Codex may have compressed, or restored, the file since it was listed.
    const candidatePath = existsSync(listedPath)
      ? listedPath
      : otherCodexRolloutName(listedPath);
    const sessionsPath = join(sourceHome, 'sessions');
    if (!existsSync(sessionsPath)) return null;
    const sessionsStat = lstatSync(sessionsPath);
    if (!sessionsStat.isDirectory() || sessionsStat.isSymbolicLink()) {
      return null;
    }
    const sessionsRoot = realpathSync(sessionsPath);
    const candidateStat = lstatSync(candidatePath);
    if (!candidateStat.isFile() || candidateStat.isSymbolicLink()) return null;
    const canonicalCandidate = realpathSync(candidatePath);
    const relativePath = relative(sessionsRoot, canonicalCandidate);
    if (
      !relativePath ||
      relativePath === '..' ||
      relativePath.startsWith(`..${sep}`) ||
      isAbsolute(relativePath)
    ) {
      return null;
    }
    const first = await readStoredLeadingLine(
      canonicalCandidate,
      MAX_ROLLOUT_HEADER_BYTES,
    );
    if (!first) return null;
    const envelope = record(JSON.parse(first));
    const payload = record(envelope?.payload);
    if (envelope?.type !== 'session_meta') return null;
    const id = string(payload?.id);
    const forkedFromId = string(payload?.forked_from_id);
    const threadSource = string(payload?.thread_source);
    return id && forkedFromId && threadSource
      ? { id, forkedFromId, threadSource }
      : null;
  } catch {
    return null;
  }
}

/** #3800: the `activePermissionProfile.id` of a thread response, if any. */
function readActivePermissionProfileId(result: unknown): string | undefined {
  const profile = record(record(result)?.activePermissionProfile);
  return typeof profile?.id === 'string' ? profile.id : undefined;
}

function validateCodexForkExecution(
  result: unknown,
  expectedCwd: string | undefined,
  expectedKnobs?: CodexExecutionKnobs,
): void {
  const response = record(result);
  const sandbox = record(response?.sandbox);
  const expectedSandboxType = expectedKnobs
    ? {
        'danger-full-access': 'dangerFullAccess',
        'read-only': 'readOnly',
        'workspace-write': 'workspaceWrite',
      }[expectedKnobs.sandbox]
    : undefined;
  if (
    !response ||
    typeof expectedCwd !== 'string' ||
    response.cwd !== expectedCwd ||
    !boundedIdentifier(response.approvalPolicy) ||
    !boundedIdentifier(sandbox?.type) ||
    (expectedKnobs !== undefined &&
      (response.approvalPolicy !== expectedKnobs.approvalPolicy ||
        sandbox.type !== expectedSandboxType))
  ) {
    throw new Error(
      'Codex fork response did not confirm the requested workspace and execution policy.',
    );
  }
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function quotaPercent(value: unknown): number | undefined {
  const candidate = number(value);
  return candidate !== undefined &&
    Number.isInteger(candidate) &&
    candidate >= 0 &&
    candidate <= 100
    ? candidate
    : undefined;
}

function requireValidGroup(
  present: boolean,
  valid: boolean,
  group: string,
): void {
  if (present && !valid) {
    throw new CodexQuotaTransportError(
      'invalid_rate_limit_response',
      `Codex returned a malformed ${group} rate-limit group.`,
    );
  }
}

function isCodexAccountLimit(limitId: unknown): boolean {
  return limitId === undefined || limitId === 'codex';
}

/** Projects only values explicitly supplied by Codex; it never fills a missing window. */
/**
 * Projects the Codex app-server protocol only. The snake_case transcript
 * dialect belongs to the ferry importer; accepting it here would silently
 * guess which protocol produced the payload.
 */
export function projectCodexQuotaUpdate(
  payload: unknown,
  connectionId: string,
  observedAt: string,
  accountScope: 'profile' | 'global' = 'global',
): ConnectionQuotaSnapshotUpdate | null {
  const root = record(payload);
  if (!root) {
    throw new CodexQuotaTransportError(
      'invalid_rate_limit_response',
      'Codex returned a malformed rate-limit envelope.',
    );
  }
  const hasRateLimits = Object.hasOwn(root, 'rateLimits');
  const limits = hasRateLimits ? record(root.rateLimits) : root;
  if (!limits) {
    throw new CodexQuotaTransportError(
      'invalid_rate_limit_response',
      'Codex returned a malformed rate-limit envelope.',
    );
  }
  const windows = ['primary', 'secondary'].flatMap((id) => {
    if (limits[id] === null) return [];
    const window = record(limits[id]);
    const usedPercent = quotaPercent(window?.usedPercent);
    if (!window) {
      requireValidGroup(Object.hasOwn(limits, id), false, id);
      return [];
    }
    requireValidGroup(true, usedPercent !== undefined, id);
    const validUsedPercent = usedPercent as number;
    const label = string(window.limitName);
    const windowDurationMins = number(window.windowDurationMins);
    const resetsAt = number(window.resetsAt);
    requireValidGroup(
      window.windowDurationMins !== undefined &&
        window.windowDurationMins !== null,
      windowDurationMins !== undefined,
      `${id}.windowDurationMins`,
    );
    requireValidGroup(
      window.resetsAt !== undefined && window.resetsAt !== null,
      resetsAt !== undefined,
      `${id}.resetsAt`,
    );
    return [
      {
        id,
        ...(isCodexAccountLimit(limits.limitId)
          ? { scope: 'account' as const }
          : {}),
        usedPercent: validUsedPercent,
        observedAt,
        ...(label ? { label } : {}),
        ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
        // An explicitly unavailable reset revokes prior deadline qualification.
        ...(window.resetsAt === null ? { resetDeadlineAt: undefined } : {}),
        ...(resetsAt === undefined
          ? {}
          : {
              resetsAt,
              ...(Number.isFinite(new Date(resetsAt * 1_000).getTime())
                ? { resetDeadlineAt: new Date(resetsAt * 1_000).toISOString() }
                : {}),
            }),
      },
    ];
  });
  const credits = record(limits.credits);
  const hasCredits = credits?.hasCredits;
  const unlimited = credits?.unlimited;
  const planType = string(limits.planType);
  const limitReached = string(limits.rateLimitReachedType);
  const spendControl = record(limits.spendControl);
  requireValidGroup(
    limits.credits !== undefined && limits.credits !== null,
    Boolean(credits) &&
      typeof hasCredits === 'boolean' &&
      typeof unlimited === 'boolean' &&
      (credits?.balance === undefined ||
        credits?.balance === null ||
        string(credits?.balance) !== undefined),
    'credits',
  );
  requireValidGroup(
    limits.spendControl !== undefined && limits.spendControl !== null,
    Boolean(spendControl) &&
      typeof spendControl?.limit === 'string' &&
      typeof spendControl?.used === 'string' &&
      quotaPercent(spendControl?.remainingPercent) !== undefined &&
      number(spendControl?.resetsAt) !== undefined,
    'spendControl',
  );
  return {
    connectionId,
    provider: 'codex',
    source: 'provider-reported',
    accountScope,
    ...(planType ? { plan: { value: { type: planType }, observedAt } } : {}),
    windows,
    ...(limits.credits === null
      ? { credits: null }
      : typeof hasCredits === 'boolean' && typeof unlimited === 'boolean'
        ? {
            credits: {
              value: {
                hasCredits,
                unlimited,
                ...(string(credits?.balance)
                  ? { balance: string(credits?.balance)! }
                  : {}),
              },
              observedAt,
            },
          }
        : {}),
    ...(limitReached
      ? { limitReached: { value: limitReached, observedAt } }
      : {}),
    ...(limits.spendControl === null
      ? { spendControl: null }
      : spendControl &&
          typeof spendControl.limit === 'string' &&
          typeof spendControl.used === 'string' &&
          quotaPercent(spendControl.remainingPercent) !== undefined &&
          number(spendControl.resetsAt) !== undefined
        ? {
            spendControl: {
              value: {
                limit: spendControl.limit,
                used: spendControl.used,
                remainingPercent: quotaPercent(spendControl.remainingPercent)!,
                resetsAt: number(spendControl.resetsAt)!,
              },
              observedAt,
            },
          }
        : {}),
  };
}

export function projectCodexQuotaSnapshot(
  payload: unknown,
  connectionId: string,
  observedAt: string,
  accountScope: 'profile' | 'global' = 'global',
): ConnectionQuotaSnapshot | null {
  const update = projectCodexQuotaUpdate(
    payload,
    connectionId,
    observedAt,
    accountScope,
  );
  if (!update) return null;
  const snapshot = mergeQuotaSnapshot(undefined, update);
  return snapshot ? { ...snapshot, baselineAt: snapshot.observedAt } : null;
}

function codexMessageInput(
  text: string | undefined,
  images: ReturnType<typeof decodeChatAttachments>,
) {
  return [
    ...(text ? [{ type: 'text', text, text_elements: [] }] : []),
    ...images.map(({ attachment }) => ({
      type: 'image',
      url: attachment.dataUrl,
    })),
  ];
}

/** A bound-tool refusal whose reason the model is given as the result. */
class CodexBoundToolReasonedRefusal extends Error {
  constructor(readonly reason: string) {
    super('bound-tool-refused');
  }
}

type CodexStartFailureReport = Omit<
  ProviderRuntimeErrorEvent,
  'eventId' | 'provider' | 'threadId' | 'createdAt' | 'method'
>;

export class CodexAdapter implements ProviderAdapterShape {
  readonly adoptionLifecycle = 'reported' as const;
  readonly provider = 'codex' as const;
  private readonly continuity: ProviderContinuityCapabilities = {
    resume: 'same-session',
    fork: 'none',
    rewind: 'none',
    resumeIdentity: 'require-match',
  };
  readonly metadata = {
    approvalDecisions: ENGINE_APPROVAL_DECISIONS.codex,
    // #2880: Codex's `serverRequest/resolved` acknowledges the request closed.
    approvalAcknowledgement: CODEX_APPROVAL_ACKNOWLEDGEMENT,
    displayName: 'Codex',
    sessionGrantScopes: ['all'] as const,
    description: 'Codex app-server runtime over the local Codex CLI.',
    capabilities: [
      'agent-runtime',
      'session-lifecycle',
      'tool-calls',
      'interrupt',
      'approvals',
      'resume',
      'external-process',
      'image-input',
    ],
    durability: STEERING_ENGINE_DURABILITY,
    continuity: this.continuity,
    connectionId: engineConnectionId('codex'),
    builtin: true,
    engineId: engineId('codex'),
    privateMemoryFirstTurn: true as const,
    abortSettlement: 'await',
    workloadScope: 'engine-process' as const,
    recovery: {
      sameSession: true,
      maxAttempts: 1,
      application: 'restart_resume',
      dispatchSettlement: 'provider-response',
    },
    reviewIsolation: 'read-only',
    // #2482: `mapCodexModelCatalogEntry` builds every entry with
    // `originalId: id`.
    modelCatalogIdentityMapped: true,
    modelLaunch: {
      defaultAtStart: 'engine-selected',
      omissionAtResume: 'engine-selected',
      omissionPerTurn: 'engine-selected',
      overrideAtStart: true,
      overrideAtResume: true,
      overridePerTurn: true,
    },
  } as const satisfies BuiltinProviderAdapterMetadata;

  nativeSessionIdentity(
    resumeCursor: unknown,
  ): ProviderNativeSessionIdentity | undefined {
    if (!isResumeCursor(resumeCursor)) return undefined;
    return {
      sessionId: resumeCursor.codexThreadId,
      ...(resumeCursor.sourceAffinity
        ? {
            affinity: snapshotSessionSourceAffinity(
              resumeCursor.sourceAffinity,
            ),
          }
        : {}),
    };
  }

  preparedTurnBinding(threadId: string) {
    const record = this.transport.getSession(threadId);
    const nativeIdentity =
      record && this.nativeSessionIdentity(record.session.resumeCursor);
    return record?.preparedResumeBindingKey && nativeIdentity
      ? { bindingKey: record.preparedResumeBindingKey, nativeIdentity }
      : undefined;
  }

  private readonly transport: CodexAdapterTransport;
  readonly goals: CodexGoals;
  private readonly processFactory: NonNullable<
    CodexAdapterOptions['processFactory']
  >;
  private readonly now: () => Date;
  private modelCatalogCache: {
    value: ProviderAdapterModelCatalog;
    observedAt: number;
  } | null = null;
  private modelCatalogFlight: Promise<ProviderAdapterModelCatalog> | null =
    null;
  private modelCatalogController: AbortController | null = null;
  private modelCatalogWaiters = 0;
  private readonly startingSessionThreads = new Set<string>();
  private readonly quotaSnapshots = new Map<
    string,
    { snapshot: ConnectionQuotaSnapshot; cachedAt: number }
  >();
  private quotaSnapshotGeneration = 0;
  private readonly toolFamilyQualification: CodexToolFamilyQualification;
  /** One admission answer per Session start, shared by resolver and start. */
  private readonly toolFamilyAdmissions = new Map<
    string,
    { admitted: Promise<boolean>; at: number }
  >();

  constructor(private readonly options: CodexAdapterOptions = {}) {
    // The binary a session spawn resolves (`spawnCodexProcess`).
    this.toolFamilyQualification = new CodexToolFamilyQualification(
      async () => {
        const program = resolveEngineProgram(
          'codex',
          await this.resolveConnectionLaunch(),
        );
        return program.command
          ? (options.findBinary ?? findCliBinary)(program.command)
          : null;
      },
      (command, args) => (options.runCommand ?? runCliCommand)(command, args),
      () => this.now().getTime(),
    );
    if (options.nativeSessionOwnership)
      this.continuity.nativeReturn = 'same-binding';
    this.processFactory =
      options.processFactory ??
      ((env, extraArgs, tmpDir, binaryPath) =>
        createCodexProcess(undefined, env, extraArgs, tmpDir, binaryPath));
    this.now = options.now ?? (() => new Date());
    this.transport = new CodexAdapterTransport(
      this.now,
      undefined,
      (record, payload) => this.mergeQuotaNotification(record, payload),
      (method) =>
        this.options.logger?.warn?.('Codex notification dropped', {
          provider: 'codex',
          method,
        }),
      (threadId) => this.options.revokeStationControlMcpAuth?.(threadId),
      () =>
        this.options.logger?.warn?.(
          'Codex app-server emitted stderr; details are withheld',
          { provider: 'codex' },
        ),
    );
    this.goals = new CodexGoals(this.transport);
  }

  /**
   * #2376 slice 3: whether Codex may get Station Control as tool families:
   * the preview is on and the installed Codex is at least the qualified
   * version. The session resolver asks for a new Session's `threadId` when
   * it composes the instructions' families line; that start then takes the
   * same answer (`takeToolFamilyAdmission`), so the line and the credential
   * cannot disagree and one start probes the version at most once.
   * `startWithReservation` narrows the answer to the header-token path.
   */
  toolFamiliesAdmitted(threadId?: string, eligible = true): Promise<boolean> {
    const now = this.now().getTime();
    const enabled = this.options.toolFamiliesEnabled?.() === true;
    const held = threadId ? this.toolFamilyAdmissions.get(threadId) : undefined;
    // The resolver composed this start without a families line for another
    // reason (its station-control was bound): hold a no, so a preview that
    // flips before the start cannot admit an index credential the
    // instructions never explain.
    if (threadId && !eligible) {
      this.holdToolFamilyAdmission(threadId, Promise.resolve(false), now);
      return Promise.resolve(false);
    }
    // A held answer can only narrow: the preview switched off since then
    // withdraws it, and one that said no never turns into yes (its
    // instructions carry no families line).
    if (held && now - held.at < TOOL_FAMILY_ADMISSION_HOLD_MS)
      return enabled ? held.admitted : Promise.resolve(false);
    const admitted = enabled
      ? this.toolFamilyQualification.admitted()
      : Promise.resolve(false);
    if (threadId) this.holdToolFamilyAdmission(threadId, admitted, now);
    return admitted;
  }

  private holdToolFamilyAdmission(
    threadId: string,
    admitted: Promise<boolean>,
    now: number,
  ): void {
    // An answer nobody took (the start failed or never came) is dropped
    // once it is older than the hold, and the map stays bounded.
    for (const [key, entry] of this.toolFamilyAdmissions)
      if (now - entry.at >= TOOL_FAMILY_ADMISSION_HOLD_MS)
        this.toolFamilyAdmissions.delete(key);
    if (this.toolFamilyAdmissions.size >= TOOL_FAMILY_ADMISSIONS_MAX)
      this.toolFamilyAdmissions.delete(
        this.toolFamilyAdmissions.keys().next().value!,
      );
    this.toolFamilyAdmissions.set(threadId, { admitted, at: now });
  }

  /** The answer the resolver got for this start, or a fresh one; used once. */
  private takeToolFamilyAdmission(threadId: string): Promise<boolean> {
    const admitted = this.toolFamiliesAdmitted(threadId);
    this.toolFamilyAdmissions.delete(threadId);
    return admitted;
  }

  async getPrerequisites(options?: {
    signal?: AbortSignal;
    detectOnly?: boolean;
  }): Promise<Prerequisite[]> {
    // #4515: an engine the managed policy does not allow is never run, not
    // even for `--version` or `login status`.
    const managed = managedEnginePrerequisites(
      'codex',
      CODEX_CLI_COMMAND,
      'Codex',
    );
    if (managed) return managed;
    const launch = await this.resolveConnectionLaunch();
    const program = resolveEngineProgram('codex', launch);
    const programOptions = engineProgramPrerequisite(program);
    // An engine that is not added and turned on is only looked for on the
    // path, and its sign-in is read from the credential file in the home the
    // connection would use, as the Accounts read does. `codex login status`
    // is the only thing that could answer beyond that file, and it runs the
    // program, so where the file cannot be read the row reads "could not be
    // verified".
    if (options?.detectOnly)
      return buildCliRuntimePrerequisites({
        command: CODEX_CLI_COMMAND,
        ...programOptions,
        displayName: 'Codex',
        versionArgs: ['--version'],
        detectOnly: true,
        detectAuthStateFromFiles: async (): Promise<CliAuthState> => {
          // A proxy-routed connection authenticates with the route's key.
          if (launch.route) return 'authenticated';
          const home = defaultCodexGlobalConfigDir({
            ...process.env,
            ...launch.env,
          });
          return detectCodexAuthState(home);
        },
        ...(this.options.findBinary
          ? { findBinary: this.options.findBinary }
          : {}),
        installStep: 'Install the Codex CLI and ensure `codex` is on PATH.',
        authStep:
          'Run `codex login` on the Station computer, then check the connection.',
        signal: options.signal,
      });
    // The `codex login status` probe runs under the connection env, as every
    // `codex app-server` child of this connection does — so a configured
    // configHome (→ CODEX_HOME) is the account readiness reports on. The
    // app-home / credential-profile layer is not modelled: resolving it can
    // create profile directories, which a readiness read must not do.
    //
    // Resolve the LAUNCH, not just the env: the route is part of the answer
    // for a proxy-routed connection (see the `detectAuthState` comment below),
    // and only the launch resolves it.
    const connectionEnv = launch.env;
    const runCommand = this.options.runCommand ?? runReadinessProbe;
    const prerequisites = await buildCliRuntimePrerequisites({
      command: CODEX_CLI_COMMAND,
      ...programOptions,
      displayName: 'Codex',
      versionArgs: ['--version'],
      authArgs: ['login', 'status'],
      // A connection routed through a selected model connection
      // (`config.proxyConnectionId`) authenticates with THAT connection's key:
      // `engineProxyLaunch` passes it as `STATION_ENGINE_PROXY_KEY` and as
      // `model_provider` overrides on every `codex app-server` spawn, and never
      // asks the CLI to log in. `codex login status` therefore answered "Not
      // logged in" (exit 1) for a connection that runs fine — `codex exec`
      // over the same proxy answered with no login at all on 2026-10-22 — and
      // that single wrong answer marked the engine "Setup required" in the
      // inventory AND made the launch gate
      // (`orchestration-service.assertAdapterReady`) refuse to start it:
      // `POST /api/connections/codex/smoke` reported `codex prerequisites
      // missing: Codex login`. Route present ⇒ the CLI's login is not the
      // credential, so it is not probed.
      ...(launch.route
        ? {
            detectAuthState: async (): Promise<CliAuthState> => 'authenticated',
          }
        : {}),
      runCommand: (command, args, signal) =>
        runCommand(command, args, signal, connectionEnv),
      // Readiness judges the credentials a fresh session would launch with,
      // resolved exactly as a spawn resolves them. A proxy-routed connection
      // authenticates through its env: the launch injects the
      // `model_providers.station-proxy` provider whose `env_key` is
      // `STATION_ENGINE_PROXY_KEY`, so the CLI's own login state is
      // irrelevant there — `codex login status` cannot see the proxy and
      // reports "Not logged in" for a connection that works. The Claude
      // adapter makes the same decision through its connection env. Without
      // a proxy route, keep the plain probe under the connection env, where
      // a configured configHome (→ CODEX_HOME) is the account it reports on.
      detectAuthState: async () => {
        if (launch.route) return 'authenticated';
        const result = await runCommand(
          program.command,
          ['login', 'status'],
          options?.signal,
          launch.env,
        );
        return result ? parseCliAuthState(result, 'codex') : 'unknown';
      },
      ...(this.options.findBinary
        ? { findBinary: this.options.findBinary }
        : {}),
      installStep: 'Install the Codex CLI and ensure `codex` is on PATH.',
      authStep:
        'Run `codex login` on the Station computer, then check the connection.',
      signal: options?.signal,
    });
    return applyEngineProxyAuthPrerequisite(
      prerequisites,
      CODEX_CLI_COMMAND,
      launch.route?.label,
    );
  }

  async readQuotaSnapshot(options: {
    connectionId: string;
    credentialProfileRef?: string | null;
  }): Promise<ConnectionQuotaResult> {
    // Resolve the credential namespace before consulting cache: the same
    // connection can legitimately address a profile or global Codex account.
    const account = await this.resolveAppHomeEnv(options.credentialProfileRef);
    if (
      options.credentialProfileRef !== undefined &&
      account?.profileRef !== options.credentialProfileRef
    ) {
      return { kind: 'unavailable', reason: 'not-reported' };
    }
    const appHomeEnv = account?.env;
    const { accountScope, cacheKey } = quotaCacheIdentity({
      connectionId: options.connectionId,
      credentialProfileRef: account?.profileRef ?? undefined,
      accountScope: appHomeEnv ? 'profile' : 'global',
    });
    const cacheTtlMs = this.options.quotaCacheTtlMs ?? CODEX_QUOTA_CACHE_TTL_MS;
    const cached = this.quotaSnapshots.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt <= cacheTtlMs) {
      return { kind: 'snapshot', snapshot: cached.snapshot };
    }
    if (cached) this.quotaSnapshots.delete(cacheKey);
    const generation = this.quotaSnapshotGeneration;
    // station#2072: the quota probe is an app-server child of this
    // connection too — it sees the connection env merged under the
    // resolved profile home, same precedence as the session spawn.
    const quotaLaunch = await this.resolveConnectionLaunch();
    const connectionEnvForQuota = account?.profileRef
      ? savedAccountEnv('codex', quotaLaunch.env, process.env)
      : quotaLaunch.env;
    let processHandle: ReturnType<typeof createCodexProcess> | undefined;
    const pending = new Map<
      string,
      { resolve(value: unknown): void; reject(error: Error): void }
    >();
    let requestId = 0;
    const fail = (error: Error) => {
      for (const entry of pending.values()) entry.reject(error);
      pending.clear();
    };
    let detachStdout: (() => void) | undefined;
    try {
      const quotaEnv = appHomeEnv
        ? { ...connectionEnvForQuota, ...appHomeEnv }
        : connectionEnvForQuota;
      processHandle = this.createConnectionProcess(quotaLaunch, quotaEnv);
      detachStdout = onNdjsonLines(processHandle.stdout, (line) => {
        let message: any;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        // Only string ids are ours (`send` below); a numeric id is a Codex
        // server request, never a reply, and must not settle `"1"` (#562).
        const id = typeof message?.id === 'string' ? message.id : null;
        if (!id || !pending.has(id)) return;
        const entry = pending.get(id)!;
        pending.delete(id);
        message.error
          ? entry.reject(
              new CodexQuotaTransportError(
                typeof message.error?.code === 'string' ||
                  typeof message.error?.code === 'number'
                  ? message.error.code
                  : undefined,
                string(message.error?.message) ?? 'Codex quota read failed',
              ),
            )
          : entry.resolve(message.result);
      });
      processHandle.on('error', (error) =>
        fail(new Error(`Codex app-server failed to start: ${error.message}`)),
      );
      processHandle.on('exit', (code) =>
        fail(
          new Error(
            `Codex app-server exited before responding (code: ${code ?? 'unknown'})`,
          ),
        ),
      );
      // #774: same door as the catalog one-shot — a stdin write after the
      // reader is gone EPIPEs on the stdin stream, not the ChildProcess.
      processHandle.stdin.on('error', (error) =>
        fail(
          new Error(`Codex app-server stdin write failed: ${error.message}`),
        ),
      );
      const send = (method: string, params?: unknown) => {
        const id = String(++requestId);
        const response = new Promise<unknown>((resolve, reject) =>
          pending.set(id, { resolve, reject }),
        );
        processHandle!.stdin.write(
          `${JSON.stringify(params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params })}\n`,
        );
        return response;
      };
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error('quota-timeout')),
          this.options.quotaTimeoutMs ?? CODEX_QUOTA_TIMEOUT_MS,
        ),
      );
      await Promise.race([send('initialize', codexInitialize()), timeout]);
      processHandle.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`,
      );
      const payload = await Promise.race([
        send('account/rateLimits/read', null),
        timeout,
      ]);
      const snapshot = projectCodexQuotaSnapshot(
        payload,
        options.connectionId,
        this.now().toISOString(),
        accountScope,
      );
      const result: ConnectionQuotaResult = snapshot
        ? { kind: 'snapshot', snapshot }
        : {
            kind: 'unavailable',
            reason: 'provider-error',
            detail: 'Codex returned no rate-limit snapshot.',
          };
      if (snapshot && generation === this.quotaSnapshotGeneration) {
        this.cacheQuotaSnapshot(cacheKey, snapshot);
      }
      connectionQuotaReads.add(1, { outcome: result.kind });
      return result;
    } catch (error) {
      const reason =
        error instanceof Error && error.message === 'quota-timeout'
          ? 'timeout'
          : error instanceof CodexQuotaTransportError &&
              (error.code === 'authentication_required' ||
                error.code === 'not_authenticated')
            ? 'not-authenticated'
            : 'provider-error';
      this.options.logger?.warn?.('Codex quota read unavailable', {
        provider: 'codex',
        reason,
      });
      connectionQuotaReads.add(1, { outcome: reason });
      return { kind: 'unavailable', reason };
    } finally {
      detachStdout?.();
      if (processHandle)
        await terminateCodexProcess(processHandle).catch(() => undefined);
    }
  }

  /** Stores pull and push observations under one bounded account-scoped cache. */
  private cacheQuotaSnapshot(
    cacheKey: string,
    snapshot: ConnectionQuotaSnapshot,
  ): void {
    this.quotaSnapshots.set(cacheKey, { snapshot, cachedAt: Date.now() });
    while (
      this.quotaSnapshots.size >
      (this.options.quotaCacheMaxEntries ?? CODEX_QUOTA_CACHE_MAX_ENTRIES)
    ) {
      this.quotaSnapshots.delete(this.quotaSnapshots.keys().next().value!);
    }
  }

  private mergeQuotaNotification(
    session: CodexSessionRecord,
    payload: unknown,
  ): void {
    const connectionId = session.quotaConnectionId;
    const accountScope = session.quotaAccountScope;
    const cacheKey = session.quotaCacheKey;
    if (!connectionId || !accountScope || !cacheKey) {
      this.options.logger?.warn?.('Codex quota notification dropped', {
        provider: 'codex',
        reason: 'missing-routing-identity',
      });
      return;
    }

    const envelope = record(payload);
    const limits = record(envelope?.rateLimits) ?? envelope;
    if (!isCodexAccountLimit(limits?.limitId)) return;

    const observedAt = this.now().toISOString();
    try {
      const update = projectCodexQuotaUpdate(
        payload,
        connectionId,
        observedAt,
        accountScope,
      );
      if (!update) return;
      const cached = this.quotaSnapshots.get(cacheKey);
      // A rolling observation is not a baseline. Until a successful pull has
      // established one, preserve only fields present in this update.
      const baseline = cached?.snapshot.baselineAt
        ? cached.snapshot
        : undefined;
      if (
        baseline &&
        (baseline.connectionId !== update.connectionId ||
          baseline.provider !== update.provider ||
          baseline.accountScope !== update.accountScope)
      ) {
        // `mergeQuotaSnapshot()` intentionally keeps its null-on-mismatch
        // contract. At this cache-owning boundary, however, a mismatch proves
        // that the entry is mislabeled and must not remain readable.
        this.quotaSnapshots.delete(cacheKey);
        this.options.logger?.warn?.('Codex quota cache identity violation', {
          provider: 'codex',
          connectionId,
          accountScope,
        });
        return;
      }
      const snapshot = mergeQuotaSnapshot(baseline, update);
      if (!snapshot) return;
      // A notification observed during a pull wins over that older in-flight
      // result. This is intentionally global to the existing pull generation.
      this.quotaSnapshotGeneration += 1;
      this.cacheQuotaSnapshot(cacheKey, snapshot);
    } catch {
      this.options.logger?.warn?.('Codex quota notification dropped', {
        provider: 'codex',
        reason: 'invalid-rate-limit-notification',
      });
    }
  }

  invalidateQuotaSnapshot(options?: { connectionId?: string }): void {
    this.quotaSnapshotGeneration += 1;
    if (options?.connectionId) {
      const prefix = `${options.connectionId}\u0000`;
      for (const key of this.quotaSnapshots.keys()) {
        if (key.startsWith(prefix)) this.quotaSnapshots.delete(key);
      }
    } else this.quotaSnapshots.clear();
  }

  async listModels(options?: {
    signal?: AbortSignal;
    maxEntries?: number;
  }): Promise<
    Array<{
      id: string;
      name: string;
      originalId: string;
    }>
  > {
    return (await this.listModelCatalog(options)).models;
  }

  async listModelCatalog(options?: {
    signal?: AbortSignal;
    maxEntries?: number;
  }): Promise<ProviderAdapterModelCatalog> {
    throwIfAborted(options?.signal);
    const maxEntries = Math.min(
      CODEX_MODEL_MAX_ENTRIES,
      Math.max(1, Math.floor(options?.maxEntries ?? CODEX_MODEL_MAX_ENTRIES)),
    );
    const cached = this.modelCatalogCache;
    if (
      cached &&
      this.now().getTime() - cached.observedAt < CODEX_MODEL_CACHE_TTL_MS
    ) {
      return this.projectModelCatalog(cached.value, maxEntries);
    }

    let flight = this.modelCatalogFlight;
    if (!flight) {
      const controller = new AbortController();
      const timeout = setTimeout(() => {
        controller.abort(new Error('Codex model discovery timed out.'));
      }, CODEX_MODEL_DISCOVERY_TIMEOUT_MS);
      this.modelCatalogController = controller;
      flight = this.discoverModelCatalog({
        signal: controller.signal,
        maxEntries: CODEX_MODEL_MAX_ENTRIES,
      })
        .then((catalog) => {
          this.modelCatalogCache = {
            value: catalog,
            observedAt: this.now().getTime(),
          };
          for (const record of this.transport.listSessions()) {
            if (record.childWork)
              refreshCodexChildSteerControls({
                record,
                nowIso: () => this.now().toISOString(),
                publish: (event) => this.transport.publish(event),
              });
          }
          return catalog;
        })
        .finally(() => {
          clearTimeout(timeout);
          if (this.modelCatalogFlight === flight) {
            this.modelCatalogFlight = null;
          }
          if (this.modelCatalogController === controller) {
            this.modelCatalogController = null;
          }
        });
      this.modelCatalogFlight = flight;
    }

    const controller = this.modelCatalogController;
    this.modelCatalogWaiters += 1;
    let released = false;
    const release = (reason?: unknown): boolean => {
      if (released) return false;
      released = true;
      this.modelCatalogWaiters -= 1;
      if (
        this.modelCatalogWaiters === 0 &&
        this.modelCatalogFlight === flight &&
        controller &&
        !controller.signal.aborted
      ) {
        controller.abort(reason);
        return true;
      }
      return false;
    };

    try {
      const catalog = await raceWithSignal(flight, options?.signal);
      return this.projectModelCatalog(catalog, maxEntries);
    } catch (error) {
      const cancelledSharedFlight =
        options?.signal?.aborted === true &&
        release(abortError(options.signal));
      if (cancelledSharedFlight) {
        await flight.catch(() => undefined);
      }
      throw error;
    } finally {
      release();
    }
  }

  private projectModelCatalog(
    catalog: ProviderAdapterModelCatalog,
    maxEntries: number,
  ): ProviderAdapterModelCatalog {
    const models = catalog.models.slice(0, maxEntries).map((model) => ({
      ...model,
    }));
    const truncated =
      catalog.truncated === true || catalog.models.length > maxEntries;
    return {
      models,
      ...(truncated ? { truncated: true } : {}),
    };
  }

  private async discoverModelCatalog(options: {
    signal: AbortSignal;
    maxEntries: number;
  }): Promise<ProviderAdapterModelCatalog> {
    const maxEntries = options.maxEntries;
    // station#2072: model discovery sees the connection env + explicit
    // config home, so a proxy-routed connection lists the proxy's catalog.
    // The credential-profile app-home env stays session-scoped (archive#896
    // pin above) — profile homes are per-account credential state, the
    // connection env is connection-level routing.
    const connectionLaunch = await this.resolveConnectionLaunch();
    const processHandle = this.createConnectionProcess(
      connectionLaunch,
      connectionLaunch.env,
    );
    let termination: Promise<unknown> | null = null;
    const terminate = () => {
      termination ??= terminateCodexProcess(processHandle);
      return termination;
    };
    const pending = new Map<
      string,
      {
        resolve(value: unknown): void;
        reject(error: Error): void;
      }
    >();
    let requestId = 0;
    const failPending = (error: Error) => {
      for (const entry of pending.values()) {
        entry.reject(error);
      }
      pending.clear();
    };
    let receivedBytes = 0;
    let responseLimitExceeded = false;
    const onStdoutData = (chunk: Buffer | string) => {
      if (responseLimitExceeded) return;
      receivedBytes += Buffer.byteLength(chunk);
      if (receivedBytes <= CODEX_MODEL_MAX_RESPONSE_BYTES) return;
      responseLimitExceeded = true;
      failPending(
        new Error('Codex model catalog exceeded the response limit.'),
      );
      void terminate();
    };
    processHandle.stdout.on('data', onStdoutData);
    const onAbort = () => {
      failPending(abortError(options?.signal));
      void terminate();
    };
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    const detachStdout = onNdjsonLines(processHandle.stdout, (line) => {
      if (responseLimitExceeded) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      let payload: any;
      try {
        payload = JSON.parse(trimmed);
      } catch {
        return;
      }
      // Only string ids are ours; a numeric id is a Codex server request,
      // never a reply to `model/list` (#562).
      const id = typeof payload?.id === 'string' ? payload.id : null;
      if (!id) return;
      const pendingRequest = pending.get(id);
      if (!pendingRequest) return;
      pending.delete(id);
      if (payload.error) {
        pendingRequest.reject(
          new Error(
            typeof payload.error?.message === 'string'
              ? payload.error.message
              : 'Codex model/list failed',
          ),
        );
        return;
      }
      pendingRequest.resolve(payload.result);
    });

    processHandle.on('exit', (code) => {
      failPending(
        new Error(
          `Codex app-server exited before responding (code: ${code ?? 'unknown'})`,
        ),
      );
    });
    processHandle.on('error', (error) => {
      failPending(
        new Error(`Codex app-server failed to start: ${error.message}`),
      );
    });
    // #774: a write landing after the child's stdin reader is gone emits
    // 'error' (EPIPE) on the stdin stream itself — not on the ChildProcess.
    // Unhandled, it crashes the whole server; route it through the same
    // failPending door (idempotent: `pending` is cleared by whichever of
    // exit/error fires first).
    processHandle.stdin.on('error', (error) => {
      failPending(
        new Error(`Codex app-server stdin write failed: ${error.message}`),
      );
    });

    const sendRequest = <T = unknown>(
      method: string,
      params?: unknown,
    ): Promise<T> => {
      throwIfAborted(options?.signal);
      const id = String(++requestId);
      const payload =
        params === undefined
          ? { jsonrpc: '2.0', id, method }
          : { jsonrpc: '2.0', id, method, params };
      const response = new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve, reject });
      });
      processHandle.stdin.write(`${JSON.stringify(payload)}\n`);
      return response;
    };

    try {
      await sendRequest('initialize', codexInitialize());
      processHandle.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`,
      );
      const models: any[] = [];
      let cursor: string | null | undefined = null;
      const seenCursors = new Set<string>();
      let pageCount = 0;
      let truncated = false;
      do {
        if (pageCount >= CODEX_MODEL_MAX_PAGES) {
          throw new Error('Codex model catalog exceeded the page limit.');
        }
        pageCount += 1;
        const result: CodexModelListResult = await sendRequest('model/list', {
          cursor,
          limit: Math.min(100, maxEntries - models.length),
          includeHidden: false,
        });
        const remaining = maxEntries - models.length;
        const pageModels = result.data ?? [];
        models.push(...pageModels.slice(0, remaining));
        if (models.length >= maxEntries) {
          truncated =
            Boolean(result.nextCursor) || pageModels.length > remaining;
          break;
        }
        const nextCursor = result.nextCursor;
        if (nextCursor && seenCursors.has(nextCursor)) {
          throw new Error('Codex model pagination cursor did not advance.');
        }
        if (nextCursor) seenCursors.add(nextCursor);
        cursor = nextCursor;
      } while (cursor);
      const mappedModels = models
        .map(mapCodexModelCatalogEntry)
        .filter((entry): entry is NonNullable<typeof entry> => !!entry)
        .slice(0, maxEntries);
      return {
        models: mappedModels,
        ...(truncated ? { truncated: true } : {}),
      };
    } finally {
      options?.signal?.removeEventListener('abort', onAbort);
      processHandle.stdout.removeListener('data', onStdoutData);
      detachStdout();
      await terminate();
    }
  }

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    if (
      input.requireNativeResumeIdentity &&
      !isResumeCursor(input.resumeCursor)
    ) {
      throw new Error('An exact native resume requires a valid Codex cursor.');
    }
    return this.startWithReservation(input);
  }

  async adoptSession(
    input: ProviderSessionAdoptInput,
    hooks?: ProviderAdoptionHooks,
  ): Promise<ProviderSession> {
    const adoption = this.validateNativeAdoption(input, hooks);
    return this.startWithReservation(
      { ...input, credentialProfileRef: undefined, resumeCursor: undefined },
      adoption,
    );
  }

  private async startWithReservation(
    input: ProviderSessionStartInput,
    adoption?: CodexNativeAdoption,
  ): Promise<ProviderSession> {
    if (
      this.transport.hasSession(input.threadId) ||
      this.startingSessionThreads.has(input.threadId)
    ) {
      throw new Error(`Codex session already exists: ${input.threadId}`);
    }
    this.startingSessionThreads.add(input.threadId);
    try {
      if (adoption) return await this.startReservedSession(input, adoption);
      return await settleUnlaunchedStart((launching) =>
        this.startReservedSession(input, undefined, launching),
      );
    } catch (error) {
      this.options.revokeStationControlMcpAuth?.(input.threadId);
      throw error;
    } finally {
      this.startingSessionThreads.delete(input.threadId);
    }
  }

  async discardSession(
    threadId: string,
    recovery?: ProviderDiscardSessionRecovery,
  ): Promise<void> {
    this.options.nativeSessionOwnership?.assertMutable(threadId);
    const source = this.validateDiscardRecovery(threadId, recovery);
    const cursor = isResumeCursor(recovery?.resumeCursor)
      ? recovery.resumeCursor
      : undefined;
    if (
      record(recovery?.resumeCursor)?.codexThreadId !== undefined &&
      !cursor
    ) {
      throw new Error('Codex cleanup cursor is invalid.');
    }
    const live = this.transport.getSession(threadId);
    const liveCursor = isResumeCursor(live?.session.resumeCursor)
      ? live.session.resumeCursor
      : undefined;
    for (const cursorAffinity of [
      cursor?.sourceAffinity,
      liveCursor?.sourceAffinity,
    ]) {
      if (
        cursorAffinity &&
        (cursorAffinity.kind !== source.affinity.kind ||
          cursorAffinity.ref !== source.affinity.ref)
      ) {
        throw new Error('Codex cleanup cursor belongs to another source home.');
      }
    }
    if (
      cursor &&
      liveCursor &&
      cursor.codexThreadId !== liveCursor.codexThreadId
    ) {
      throw new Error('Codex cleanup cursors identify different children.');
    }
    const nativeChildId = cursor?.codexThreadId ?? liveCursor?.codexThreadId;
    if (nativeChildId) {
      if (
        !nativeUuid(nativeChildId) ||
        nativeChildId === source.sourceSessionId
      ) {
        throw new Error('Codex cleanup refused to delete the source thread.');
      }
      if (live) {
        if (live.codexThreadId && live.codexThreadId !== nativeChildId) {
          throw new Error(
            'Codex cleanup cursor does not match the live child.',
          );
        }
        try {
          await this.boundedProviderRequest(
            this.transport,
            live,
            'thread/delete',
            { threadId: nativeChildId },
          );
        } finally {
          await this.transport.stopSession(threadId, () =>
            this.now().toISOString(),
          );
        }
        return;
      }
      await this.withSourceHomeMaintenance(source.affinity, async (client) => {
        await this.boundedProviderRequest(
          client.transport,
          client.record,
          'thread/delete',
          { threadId: nativeChildId },
        );
      });
      return;
    }

    // A timed-out fork can still finish in its old process. Terminate that
    // process before observing the durable home; never send a second fork.
    if (live) {
      await this.transport.stopSession(threadId, () =>
        this.now().toISOString(),
      );
    }
    await this.withSourceHomeMaintenance(source.affinity, async (client) => {
      const childId = await this.findAdoptionChildForCleanup(
        client.transport,
        client.record,
        source.sourceSessionId,
        source.marker,
        source.cwd,
        source.createdAtMs,
        client.sourceHome,
      );
      await this.boundedProviderRequest(
        client.transport,
        client.record,
        'thread/delete',
        { threadId: childId },
      );
    });
  }

  private validateDiscardRecovery(
    threadId: string,
    recovery: ProviderDiscardSessionRecovery | undefined,
  ): {
    affinity: ProviderSessionSourceAffinity;
    sourceSessionId: string;
    marker: string;
    cwd: string;
    createdAtMs: number;
  } {
    if (
      recovery?.sourceKind !== 'codex-rollout' ||
      !recovery.sourceAffinity ||
      recovery.sourceAffinity.kind !== 'codex-config-home' ||
      !isSessionSourceAffinity(recovery.sourceAffinity) ||
      !nativeUuid(recovery.sourceSessionId) ||
      !boundedIdentifier(recovery.adoptionKey) ||
      !boundedFilesystemPath(recovery.cwd) ||
      !Number.isFinite(Date.parse(recovery.createdAt ?? '')) ||
      recovery.adoptionKey !== threadId ||
      !this.options.resolveSourceHome
    ) {
      throw new Error('Codex cleanup source binding is unavailable.');
    }
    return {
      affinity: snapshotSessionSourceAffinity(recovery.sourceAffinity),
      sourceSessionId: recovery.sourceSessionId,
      marker: `station-adoption:${threadId}`,
      cwd: recovery.cwd,
      createdAtMs: Date.parse(recovery.createdAt!),
    };
  }

  private async withSourceHomeMaintenance<T>(
    affinity: ProviderSessionSourceAffinity,
    operation: (client: {
      transport: CodexAdapterTransport;
      record: CodexSessionRecord;
      sourceHome: string;
    }) => Promise<T>,
  ): Promise<T> {
    const sourceHome = await this.options.resolveSourceHome?.(affinity);
    if (!boundedFilesystemPath(sourceHome) || !isAbsolute(sourceHome)) {
      throw new Error('Codex source-home affinity is no longer available.');
    }
    const sourceHomeEnv = await this.options.resolveSourceHomeEnv?.(sourceHome);
    const transport = new CodexAdapterTransport(this.now);
    const externalThreadId = `codex-maintenance:${crypto.randomUUID()}`;
    // station#2072: routing keys ride this maintenance child; the source
    // home always owns CODEX_HOME (same precedence as the session spawn).
    const launch = await this.resolveConnectionLaunch();
    const record = createCodexSessionRecord({
      externalThreadId,
      process: this.createConnectionProcess(
        { ...launch, args: [] },
        {
          // Only a saved account's home has an environment of its own.
          ...(sourceHomeEnv
            ? savedAccountEnv('codex', launch.env, process.env)
            : launch.env),
          ...sourceHomeEnv,
          CODEX_HOME: sourceHome,
        },
      ),
      provider: this.provider,
      threadId: externalThreadId,
      model: '',
      nowIso: () => this.now().toISOString(),
    });
    transport.setStdoutIngressLimit(record, CODEX_ADOPTION_MAX_RESPONSE_BYTES);
    transport.registerSession(record);
    transport.handleProcess(record);
    try {
      await this.boundedProviderRequest(
        transport,
        record,
        'initialize',
        codexInitialize(),
      );
      transport.sendNotification(record, 'initialized');
      return await operation({ transport, record, sourceHome });
    } finally {
      await transport.stopSession(externalThreadId, () =>
        this.now().toISOString(),
      );
    }
  }

  private async findAdoptionChildForCleanup(
    transport: CodexAdapterTransport,
    sessionRecord: CodexSessionRecord,
    sourceSessionId: string,
    marker: string,
    cwd: string,
    createdAtMs: number,
    sourceHome: string,
  ): Promise<string> {
    const deadline = Date.now() + CODEX_ADOPTION_RECONCILIATION_TIMEOUT_MS;
    const candidates: Array<{ id: string; path: string }> = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    let exhausted = false;
    for (let page = 0; page < CODEX_ADOPTION_LIST_MAX_PAGES; page += 1) {
      const result: { data?: unknown; nextCursor?: unknown } =
        await this.boundedProviderRequest(
          transport,
          sessionRecord,
          'thread/list',
          {
            cursor,
            limit: CODEX_ADOPTION_LIST_PAGE_LIMIT,
            sourceKinds: CODEX_THREAD_SOURCE_KINDS,
          },
          boundedRemainingTime(deadline),
        );
      if (!Array.isArray(result?.data)) {
        throw new Error('Codex cleanup inventory response is invalid.');
      }
      for (const candidate of result.data) {
        const candidateRecord = record(candidate);
        const id = string(candidateRecord?.id);
        const path = string(candidateRecord?.path);
        const candidateCreatedAt = timestampMillis(candidateRecord?.createdAt);
        if (
          !nativeUuid(id) ||
          !boundedFilesystemPath(path) ||
          id === sourceSessionId ||
          candidates.some((existing) => existing.id === id) ||
          candidateRecord?.cwd !== cwd ||
          candidateCreatedAt === undefined ||
          candidateCreatedAt < createdAtMs - 1_000
        ) {
          continue;
        }
        candidates.push({ id, path });
        if (candidates.length > CODEX_ADOPTION_READ_MAX_CANDIDATES) {
          throw new Error(
            'Codex cleanup inventory exceeded its candidate limit.',
          );
        }
      }
      const nextCursor: unknown = result.nextCursor;
      if (nextCursor === null || nextCursor === undefined) {
        exhausted = true;
        break;
      }
      if (
        typeof nextCursor !== 'string' ||
        !nextCursor ||
        Buffer.byteLength(nextCursor) > 4096 ||
        seenCursors.has(nextCursor)
      ) {
        throw new Error('Codex cleanup inventory cursor is invalid.');
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
    if (!exhausted) {
      throw new Error('Codex cleanup inventory was truncated.');
    }

    const matches: string[] = [];
    for (const [index, candidate] of candidates.entries()) {
      if (index > 0 && index % 8 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      boundedRemainingTime(deadline);
      const thread = await readCodexAdoptionRolloutHeader(
        sourceHome,
        candidate.path,
      );
      if (
        thread?.id === candidate.id &&
        thread.threadSource === marker &&
        thread.forkedFromId === sourceSessionId
      ) {
        matches.push(candidate.id);
        if (matches.length > 1) break;
      }
    }
    if (matches.length !== 1) {
      throw new Error(
        matches.length === 0
          ? 'Codex cleanup could not prove whether the fork created a child.'
          : 'Codex cleanup found more than one matching child.',
      );
    }
    return matches[0]!;
  }

  private validateNativeAdoption(
    input: ProviderSessionAdoptInput,
    hooks: ProviderAdoptionHooks | undefined,
  ): CodexNativeAdoption {
    if (input.sourceKind !== 'codex-rollout') {
      throw new Error('Codex can only continue a discovered Codex rollout.');
    }
    if (
      !input.sourceAffinity ||
      !isSessionSourceAffinity(input.sourceAffinity) ||
      input.sourceAffinity.kind !== 'codex-config-home' ||
      !this.options.resolveSourceHome
    ) {
      throw new Error('Codex source-home affinity is unavailable.');
    }
    if (
      input.sourceBoundary?.kind !== 'completed-turn' ||
      !boundedIdentifier(input.sourceBoundary.providerTurnId) ||
      !boundedIdentifier(input.sourceBoundary.observedEventId)
    ) {
      throw new Error('Codex continuation requires a completed native turn.');
    }
    if (
      !nativeUuid(input.sourceSessionId) ||
      !boundedIdentifier(input.threadId) ||
      !boundedFilesystemPath(input.cwd) ||
      input.sourceSessionId === input.threadId
    ) {
      throw new Error('Codex continuation source identity is invalid.');
    }
    if (!hooks?.onProviderChildCreationStarted) {
      throw new Error('Codex adoption lifecycle reporting is unavailable.');
    }
    return {
      input: {
        ...input,
        sourceAffinity: snapshotSessionSourceAffinity(input.sourceAffinity),
        sourceBoundary: Object.freeze({ ...input.sourceBoundary }),
      },
      hooks,
      marker: `station-adoption:${input.threadId}`,
    };
  }

  private async startReservedSession(
    input: ProviderSessionStartInput,
    adoption?: CodexNativeAdoption,
    /** Called once the engine process exists. */
    launching?: () => void,
  ): Promise<ProviderSession> {
    this.options.nativeSessionOwnership?.assertMutable(input.threadId);
    // A default HOME is not a project binding. Windows sandbox preparation
    // recursively applies ACLs to its writable root; using HOME can spend
    // minutes changing unrelated files and granting sandbox access to launchers.
    // Keep the workspace deterministic across restarts, as ACP does, and fail
    // before spawning if it cannot be prepared. Explicit/adopted folders win,
    // and so does a folder Station already made for this chat (#4389's
    // no-project scratch folder, or a recorded managed workspace): one chat,
    // one private folder, prepared once.
    if (
      input.cwdDefaulted &&
      input.confinement !== 'host' &&
      !adoption &&
      !(
        input.cwd &&
        isStationChatFolder(input.cwd, this.options.managedWorkspaceHomeDir)
      )
    ) {
      input = {
        ...input,
        cwd: await prepareManagedEngineWorkspace(
          'codex',
          {
            kind: 'session',
            connectionId: string(input.metadata?.connectionId) ?? 'codex',
            threadId: input.threadId,
          },
          this.options.managedWorkspaceHomeDir,
        ),
      };
    }
    // #3800: refused before Codex is spawned, since a project `mcp_servers`
    // command runs outside the sandbox at thread start (start, resume, fork
    // and respawn all come through here).
    // Without a cwd Codex runs in the server's own directory, so that is the
    // one checked.
    if (input.confinement !== 'host') {
      const cwd = input.cwd ?? process.cwd();
      const stamped = input.metadata?.[SESSION_CONFINEMENT_ROOT_METADATA_KEY];
      // Missing, malformed and explicit empty stamps confer no config trust.
      // The cwd above is a scan location, never an authority fallback.
      const unaccounted = await findUnaccountedCodexConfig(cwd, {
        root: typeof stamped === 'string' ? stamped : '',
        codexHome: process.env.CODEX_HOME,
      });
      if (unaccounted)
        throw new ConfinementRefusedError(
          'confinement_workspace_incompatible',
          `This codex session was not started: ${unaccounted} is Codex project configuration that did not come from its repository's upstream (it is not on a remote-tracking branch of the repository containing the session's Project folder with these exact bytes, it is inside another repository below that folder, or there is no such repository, remote or recorded folder), and a session that does not run as the operator would load it. Commit and push \`.codex\` to its upstream and fetch, remove it, or run the session as the operator (a host session).`,
        );
    }
    this.options.nativeSessionOwnership?.assertMutable(input.threadId);
    const startedAt = Date.now();
    const resumeRecord =
      input.resumeCursor &&
      typeof input.resumeCursor === 'object' &&
      !Array.isArray(input.resumeCursor)
        ? (input.resumeCursor as Record<string, unknown>)
        : null;
    if (
      resumeRecord &&
      'codexThreadId' in resumeRecord &&
      !isResumeCursor(input.resumeCursor)
    ) {
      throw new Error('Codex resume cursor is invalid.');
    }
    const resumeCursor = isResumeCursor(input.resumeCursor)
      ? input.resumeCursor
      : undefined;
    const sourceAffinity =
      adoption?.input.sourceAffinity ?? resumeCursor?.sourceAffinity;
    let appHomeEnv: Record<string, string> | undefined;
    let appHome: 'profile' | 'global' | 'source';
    let resolvedHome: ResolvedAppHome | undefined;
    let sourceIsSavedAccount = false;
    if (sourceAffinity) {
      const sourceHome = await this.options.resolveSourceHome?.(sourceAffinity);
      if (!boundedFilesystemPath(sourceHome) || !isAbsolute(sourceHome)) {
        throw new Error('Codex source-home affinity is no longer available.');
      }
      // Same precedence as a profile spawn: overlay, then the home key.
      const profileEnv = await this.options.resolveSourceHomeEnv?.(sourceHome);
      sourceIsSavedAccount = profileEnv !== undefined;
      appHomeEnv = { ...profileEnv, CODEX_HOME: sourceHome };
      appHome = 'source';
    } else {
      resolvedHome = await this.resolveAppHomeEnv(
        input.credentialProfileRef,
        input.expectedCredential,
      );
      appHomeEnv = resolvedHome?.env;
      appHome = appHomeEnv ? 'profile' : 'global';
    }
    // A start shown an account is judged where the environment is selected; a
    // source home selects none, so it cannot be.
    if (sourceAffinity && input.expectedCredential)
      throw new CredentialSelectionChangedError('unreadable');
    const quotaConnectionId = string(input.metadata?.connectionId);
    // #2376 slice 2: with the bound channel on, station-control travels as
    // `dynamicTools` at `bound` and no header token is minted. Codex keeps a
    // thread's `dynamicTools` from `thread/start` across `thread/resume` and
    // `thread/fork` and accepts no new ones there, so a continuation takes
    // the catalog only when its own thread started with it (the cursor's
    // `boundCatalog`); any other continuation keeps the header-token server.
    const boundControl = canonicalStationControl(input);
    const catalogEligible =
      this.options.boundToolsEnabled?.() === true &&
      !!this.options.createBoundTools &&
      !!boundControl &&
      !boundControl.coordinatorDerived &&
      !adoption;
    const boundCatalog =
      catalogEligible &&
      (resumeCursor ? resumeCursor.boundCatalog === true : true);
    // An adopted lineage forks a source thread Station holds no cursor for;
    // if it started with the catalog, the fork kept those `dynamicTools`.
    // Serve them on the bound channel beside the header-token server rather
    // than leave persisted copies the model would call and see fail.
    const servesCatalog =
      boundCatalog || (catalogEligible && !!resumeCursor?.sourceAffinity);
    // A thread that holds the catalog but may not use it now (preview off,
    // or its control server became coordinator-derived) gets the header
    // server, and its persisted copies are refused with a pointer to it.
    const catalogWithdrawn =
      resumeCursor?.boundCatalog === true && !servesCatalog;
    // #2376 slice 3: station-control as tool families, only on the
    // header-token path (never the bound catalog, whose channel has no
    // disclosure) and never for an adopted fork, whose source thread Station
    // did not start. A coordinator-derived server is on that path too and is
    // admitted: its credential is per-session and re-minted like any other.
    // Codex persists a thread's history but not its tool list, and every
    // start mints a credential that begins at the index, so a continuation
    // gets families only when its thread started with them (the cursor's
    // `toolFamilies`): a thread told nothing about families keeps the whole
    // catalog it has been using.
    // `servesCatalog` covers `boundCatalog` and also a source-affinity
    // continuation that serves the catalog beside the header server.
    const toolFamiliesEligible =
      !!boundControl &&
      !servesCatalog &&
      !adoption &&
      (resumeCursor ? resumeCursor.toolFamilies === true : true);
    let toolFamiliesAdmitted = false;
    if (toolFamiliesEligible)
      toolFamiliesAdmitted = await this.takeToolFamilyAdmission(input.threadId);
    else this.toolFamilyAdmissions.delete(input.threadId);
    const toolServers = await this.resolveAgentToolServers(
      input,
      boundCatalog,
      toolFamiliesAdmitted,
    );
    const toolFamilies = toolServers.toolFamilies === true;
    // station#2072: the connection env layer merges UNDER the app-home
    // home key — a source-affinity or credential-profile home always owns
    // CODEX_HOME (an adopted session must run where its rollout lives),
    // while the connection's routing keys (proxy base URLs etc.) win over
    // the ambient env. An explicit configHome lands here exactly when no
    // profile/affinity home did (the runtime resolves only one of
    // configHome/useAppHome into these layers).
    const connectionLaunch = await this.resolveConnectionLaunch(
      input.expectedCredential
        ? {
            ...(input.credentialProfileRef
              ? { credentialProfileRef: input.credentialProfileRef }
              : {}),
            expectedCredential: input.expectedCredential,
          }
        : undefined,
    );
    const connectionEnv =
      resolvedHome?.profileRef || sourceIsSavedAccount
        ? savedAccountEnv('codex', connectionLaunch.env, process.env)
        : connectionLaunch.env;
    const spawnEnv =
      connectionEnv && appHomeEnv
        ? { ...connectionEnv, ...appHomeEnv }
        : (connectionEnv ?? appHomeEnv);
    const configurationHome =
      spawnEnv?.CODEX_HOME ??
      process.env.CODEX_HOME ??
      join(homedir(), '.codex');
    const ownershipBindingKey = nativeResumeBindingKey(
      this.provider,
      configurationHome,
      null,
    );
    const resumeBindingKey = sourceAffinity
      ? undefined
      : nativeResumeBindingKey(
          this.provider,
          configurationHome,
          resolvedHome?.profileRef ?? null,
        );
    if (
      input.nativeResumeBindingKey &&
      input.nativeResumeBindingKey !== resumeBindingKey
    ) {
      throw new Error(
        'The native conversation belongs to a different engine home or credential profile.',
      );
    }
    if (resumeCursor)
      this.options.nativeSessionOwnership?.claim(
        nativeSessionIdentityKey(
          this.provider,
          ownershipBindingKey,
          resumeCursor.codexThreadId,
        ),
        input.threadId,
        Boolean(input.credentialProfileRef) && !input.nativeResumeBindingKey,
      );
    const spawnArgs = [
      ...connectionLaunch.args,
      ...(toolServers.configArgs ?? []),
      ...codexConfinementConfigArgs(
        input.confinement,
        input.confinementPlan?.delegatedCodexGit,
        configurationHome,
        input.cwd,
      ),
    ];
    // Only a session start gets the per-session TMPDIR; quota, model and
    // maintenance probes keep the shared engine-spawn directory.
    const sessionTmpDir = engineSessionTmpDir(input.threadId);
    // The workload launcher attributes this engine's scope to the session.
    const sessionSpawnEnv = {
      ...spawnEnv,
      [WORKLOAD_SESSION_ENV]: input.threadId,
    };
    // Without a session folder the call is exactly the two-argument one
    // the workload change made.
    const extraArgs = spawnArgs.length ? spawnArgs : undefined;
    const processHandle =
      connectionLaunch.binaryPath !== undefined
        ? this.processFactory(
            sessionSpawnEnv,
            extraArgs,
            sessionTmpDir,
            connectionLaunch.binaryPath,
          )
        : sessionTmpDir
          ? this.processFactory(sessionSpawnEnv, extraArgs, sessionTmpDir)
          : this.processFactory(sessionSpawnEnv, extraArgs);
    launching?.();
    const record = createCodexSessionRecord({
      externalThreadId: input.threadId,
      process: processHandle,
      provider: this.provider,
      threadId: input.threadId,
      model: input.modelId ?? '',
      resumeCursor: input.resumeCursor,
      nowIso: () => this.now().toISOString(),
    });
    record.childModelAcceptsImages = (modelId) =>
      this.modelCatalogCache?.value.models.find((model) => model.id === modelId)
        ?.capabilities?.imageInput !== false;
    const delegation = input.metadata?.delegation;
    record.denyApprovals =
      typeof delegation === 'object' &&
      delegation !== null &&
      'denyApprovals' in delegation &&
      delegation.denyApprovals === true;
    record.preparedResumeBindingKey = resumeBindingKey;
    // Where Codex writes this session's thread rollouts, children included:
    // a child's transcript ref names it, never a file path.
    if (isAbsolute(configurationHome)) record.codexHome = configurationHome;
    if (sourceAffinity) {
      this.transport.setStdoutIngressLimit(
        record,
        CODEX_ADOPTION_MAX_RESPONSE_BYTES,
      );
      record.withholdCumulativeUsage = true;
    }
    if (quotaConnectionId && appHome !== 'source') {
      record.quotaConnectionId = quotaConnectionId;
      const quotaIdentity = quotaCacheIdentity({
        connectionId: quotaConnectionId,
        credentialProfileRef: input.credentialProfileRef,
        accountScope: appHome,
      });
      record.quotaAccountScope = quotaIdentity.accountScope;
      record.quotaCacheKey = quotaIdentity.cacheKey;
    }

    // Retained so a later `session.configured` can restate it: consumers read
    // `cwd` off the latest such event, so an event that omits it erases the
    // session's working directory downstream (archive#903).
    if (input.cwd) {
      record.session.cwd = input.cwd;
    }

    this.transport.registerSession(record);
    // chat-host-images: recorded only once this record is the thread's
    // session, so a start that throws before here keeps the old launch.
    commitEngineLaunch(
      input.threadId,
      sessionTmpDir ? { own: sessionTmpDir } : undefined,
    );
    this.transport.handleProcess(record);

    let announced = false;
    /** Why the start failed, where Codex or Station can say. */
    let report: CodexStartFailureReport | undefined;
    try {
      const control = boundControl;
      const includeBrowser =
        !!input.agent && input.agent.browserTools !== false;
      const includeDevices = !!control && !control.coordinatorDerived;
      const epoch = this.options.boundToolsEpoch?.();
      let retired = false;
      const bindingCurrent = () => {
        if (retired) return false;
        try {
          if (
            !record.stopped &&
            !record.boundChannelClosed &&
            this.transport.getSession(input.threadId) === record &&
            this.options.boundToolsEnabled?.() === true &&
            this.options.boundToolsEpoch?.() === epoch
          )
            return true;
        } catch {}
        retired = true;
        return false;
      };
      // The Agent's selection, reduced for a restricted network as Claude's
      // in-process server is (#4769).
      const selectedControl = control
        ? selectedStationControlTools(control)
        : undefined;
      const boundControlTools = input.confinementPlan?.network
        ? restrictedNetworkStationControlTools(selectedControl)
        : selectedControl;
      const boundTools =
        servesCatalog ||
        (this.options.boundToolsEnabled?.() &&
          this.options.createBoundTools &&
          (includeBrowser || includeDevices))
          ? await this.options.createBoundTools!({
              sessionId: input.threadId,
              tenantExecutionContext: input.tenantExecutionContext,
              includeBrowser,
              includeDevices,
              ...(servesCatalog
                ? {
                    stationControl:
                      boundControlTools === undefined
                        ? {}
                        : { allowedTools: boundControlTools },
                  }
                : {}),
              isCurrent: bindingCurrent,
            })
          : undefined;
      record.closeBoundTools = boundTools?.close;
      record.boundChannelCurrent = boundTools ? bindingCurrent : undefined;
      let boundPolicy: StagedPreToolPolicyEvaluator | undefined;
      // Resolved for every Agent session, bound tools or not, and kept on the
      // record: holding it keeps the session's launch binding, so a change to
      // its Agent or integrations restarts it at the next turn. Only bound
      // tools are decided by it.
      if (input.agent && this.options.resolveBoundToolPolicy) {
        try {
          record.launchPolicy =
            await this.options.resolveBoundToolPolicy(input);
        } catch {
          record.launchPolicy = undefined;
        }
        if (boundTools)
          boundPolicy = record.launchPolicy as
            | StagedPreToolPolicyEvaluator
            | undefined;
      }
      // Every station-control tool (devices included) is held to the
      // Agent's selection again here; browser tools follow `browserTools`.
      const offeredTools =
        boundTools?.tools.filter((tool) => {
          if (tool.name.startsWith('browser_')) return true;
          if (control?.disabledTools?.includes(tool.name)) return false;
          const selection = servesCatalog
            ? boundControlTools
            : control?.allowedTools;
          return selection === undefined || selection.includes(tool.name);
        }) ?? [];
      assertExecutionOverrideDelivery(
        input.metadata,
        toolServers.report?.undelivered ?? [],
      );
      record.promptSuggestions =
        this.options.promptSuggestionsEnabled?.() === true;
      await this.transport.sendRequest(
        record,
        'initialize',
        codexInitialize(!!boundTools || record.promptSuggestions),
      );
      this.transport.sendNotification(record, 'initialized');
      const authoredSelection = await this.authoredMcpConfig(
        record,
        input,
        toolServers.mcpDelivered ?? [],
      );
      const authoredMcpConfig =
        toolServers.privateConfig || authoredSelection
          ? { ...authoredSelection, ...toolServers.privateConfig }
          : undefined;

      const modelOptions = (input.modelOptions ?? {}) as CodexModelOptions;
      // #2493: `never` reaches `danger-full-access` only for a `host`
      // session; the orchestration service derives confinement, and an
      // absent value confines.
      const approvalKnobs = resolveCodexExecutionKnobs(
        input.modelOptions,
        input.reviewIsolation,
        input.confinement,
      );
      // #2494 D1: a workspace session Station sends no mode to still asks
      // Codex for its sandbox at thread level, with `approvalPolicy` left
      // unset so Codex's own configuration keeps governing approvals. Codex
      // configured `never` + `danger-full-access` then runs confined from the
      // start instead of being refused; only a Codex that still reports
      // something wider is refused below.
      const sandboxRequest =
        approvalKnobs?.sandbox ??
        (input.confinementPlan?.policyBasis === 'workspace-floor'
          ? ('workspace-write' as const)
          : undefined);
      // #3800: outside `host`, workspace-write is the permission profile the
      // spawn selects; sending the mode would replace it.
      const sandboxWire = codexThreadSandboxRequest(
        sandboxRequest,
        input.confinement,
      );
      const approvalWire = {
        ...(approvalKnobs
          ? { approvalPolicy: approvalKnobs.approvalPolicy }
          : {}),
        ...(sandboxWire ? { sandbox: sandboxWire } : {}),
      };
      const result = adoption
        ? await this.forkNativeAdoption(record, adoption, {
            approvalKnobs,
            ...(sandboxWire ? { sandboxRequest: sandboxWire } : {}),
            serviceTier: mapServiceTier(modelOptions),
            ...(authoredMcpConfig ? { config: authoredMcpConfig } : {}),
          })
        : resumeCursor
          ? await this.transport.sendRequest(record, 'thread/resume', {
              threadId: resumeCursor.codexThreadId,
              cwd: input.cwd,
              model: input.modelId,
              ...approvalWire,
              serviceTier: mapServiceTier(modelOptions),
              persistExtendedHistory: false,
              ...(authoredMcpConfig ? { config: authoredMcpConfig } : {}),
            })
          : await this.transport.sendRequest(record, 'thread/start', {
              cwd: input.cwd,
              model: input.modelId,
              ...approvalWire,
              experimentalRawEvents: false,
              ...(boundTools
                ? {
                    dynamicTools: codexDynamicTools(offeredTools),
                  }
                : {}),
              persistExtendedHistory: false,
              ...(authoredMcpConfig ? { config: authoredMcpConfig } : {}),
              serviceTier: mapServiceTier(modelOptions),
            });
      if (record.stdoutIngressLimit?.exceeded) {
        throw new Error(
          'Codex bounded stdout ingress exceeded its byte limit.',
        );
      }

      const reportedReviewer = mapCodexApprovalReviewer(
        extractStringField(result, 'approvalsReviewer'),
      );
      if (input.confinement === 'workspace' && reportedReviewer === 'automatic')
        throw new ConfinementRefusedError(
          'confinement_not_observed',
          'Codex reported automatic approval review, but this workspace session requires a person to review escalations. Check the Codex approval reviewer requirements before restarting the session.',
        );

      const codexThread = extractThread(result);
      const offeredNames = new Set(offeredTools.map((tool) => tool.name));
      if (!boundTools && catalogWithdrawn)
        record.boundToolHandler = async (params) => {
          // Point only a station-control name at its MCP twin; a saved
          // browser or device copy has no twin on the header server.
          const tool =
            params && typeof params === 'object' && !Array.isArray(params)
              ? (params as Record<string, unknown>).tool
              : undefined;
          throw new Error(
            typeof tool === 'string' && stationControlToolPolicy(tool)
              ? 'bound-catalog-withdrawn'
              : 'bound-tool-refused',
          );
        };
      if (boundTools) {
        const channel = new CodexBoundToolChannel(
          codexThread.id,
          offeredNames,
          () =>
            record.activeTurnId &&
            record.activeTurnId !== record.terminalPublishedForTurnId &&
            !record.cancelledBoundTurns?.has(record.activeTurnId)
              ? record.activeTurnId
              : undefined,
          bindingCurrent,
        );
        record.boundToolHandler = async (params, rpcKey) => {
          if (!params || typeof params !== 'object' || Array.isArray(params))
            throw new Error('bound-tool-refused');
          const payload = params as Record<string, unknown>;
          if (
            typeof payload.threadId !== 'string' ||
            payload.threadId.length > 256 ||
            typeof payload.turnId !== 'string' ||
            payload.turnId.length > 256 ||
            typeof payload.callId !== 'string' ||
            payload.callId.length > 256 ||
            typeof payload.tool !== 'string' ||
            payload.tool.length > 256 ||
            payload.namespace != null
          )
            throw new Error('bound-tool-refused');
          // Before the size check: a withdrawn catalog name gets its pointer
          // whatever it carries, and never reaches the cap or approval.
          if (
            catalogWithdrawn &&
            !offeredNames.has(payload.tool) &&
            stationControlToolPolicy(payload.tool)
          )
            throw new Error('bound-catalog-withdrawn');
          if (
            Buffer.byteLength(JSON.stringify(payload.arguments) ?? '') >
            boundToolArgumentMaxBytes(payload.tool, servesCatalog)
          )
            throw new Error('bound-tool-refused');
          const call = {
            threadId: payload.threadId,
            turnId: payload.turnId,
            callId: payload.callId,
            name: payload.tool,
          };
          const invoked = channel.invoke(
            call,
            (current) => {
              if (boundTools.expired())
                throw new Error('bound-tool-session-restart-required');
              record.activeBoundRequests?.set(rpcKey, call);
              return this.approveBoundTool(
                record,
                call.turnId,
                call.name,
                payload.arguments,
                rpcKey,
                input,
                call.callId,
                boundPolicy,
                current,
              );
            },
            async (current) => {
              if (boundTools.expired())
                throw new Error('bound-tool-session-restart-required');
              const response = await boundTools.call(
                call.name,
                payload.arguments,
                () =>
                  current() && !record.cancelledBoundTurns?.has(call.turnId),
              );
              return codexBoundToolResult(response);
            },
            () => !record.cancelledBoundRequests?.has(rpcKey),
          );
          // A replaced-configuration refusal reaches the model as the tool's
          // result: a JSON-RPC error reaches it only as a bare failure, with
          // nothing it can act on.
          return invoked.catch((error: unknown) => {
            if (error instanceof CodexBoundToolReasonedRefusal)
              return {
                success: false,
                contentItems: [{ type: 'inputText', text: error.reason }],
              };
            throw error;
          });
        };
        const close = record.closeBoundTools;
        record.closeBoundTools = async () => {
          channel.close();
          await close?.();
        };
      }
      if (
        resumeCursor &&
        (input.requireNativeResumeIdentity ||
          this.options.nativeSessionOwnership) &&
        codexThread.id !== resumeCursor?.codexThreadId
      ) {
        report = {
          ...providerFailure('session_gone'),
          severity: 'error',
          code: ENGINE_SESSION_BINDING_DEAD_CODE,
          retriable: false,
          message:
            'The engine opened a different native conversation; the requested resume was refused.',
          metadata: { [NATIVE_RESUME_IDENTITY_METADATA_KEY]: 'mismatch' },
        };
        throw new Error(
          'The engine opened a different native conversation; the requested resume was refused.',
        );
      }
      // #2559: the sandbox the thread actually runs in. Codex reports it on
      // start, resume and fork alike; when it does not, what Station asked
      // for is the best-known value.
      const reportedSandbox = readCodexSandboxPolicy(
        (result as { sandbox?: unknown } | undefined)?.sandbox,
      );
      const reportedApprovalPolicy = (
        result as { approvalPolicy?: unknown } | undefined
      )?.approvalPolicy;
      // #2494: the confinement record comes from Codex's response, never
      // from the sandbox Station sent. A start whose policy requires
      // confinement and whose engine does not report it applied is refused
      // here, before it is claimed or announced; the catch below stops the
      // process. The requirement also follows the approval policy Codex
      // reports: a workspace session Codex runs at `never` (its own
      // configuration, when Station sent no knobs) requires confinement too.
      const plan = requiredByReportedPolicy(
        input.confinementPlan,
        reportedApprovalPolicy,
      );
      const reportedProfile = readActivePermissionProfileId(result);
      const sandboxEvidence = {
        requested: sandboxRequest,
        reported: reportedSandbox,
        workspace: input.cwd,
        permittedRoots: [
          ...(sessionTmpDir ? [sessionTmpDir] : []),
          engineSpawnTmpDirPath(),
          ...(plan?.delegatedCodexGit?.writableDirectories ?? []),
        ],
        // #3800: Station relies on its profile wherever it sent no mode.
        ...(sandboxRequest && !sandboxWire
          ? { requestedProfile: STATION_CODEX_PERMISSION_PROFILE }
          : {}),
        reportedProfile,
      };
      const confinementRecord = plan
        ? observedConfinementRecord(
            plan,
            plan.mechanism === 'codex-sandbox'
              ? observeCodexSandboxPosture(sandboxEvidence)
              : 'configured-but-failed',
          )
        : undefined;
      // INVARIANT (#2494 D5): this refusal runs before `session.started` is
      // published below. `ConfinementRefusedError` is a
      // `SessionStartRefusedError`, whose contract lets the start boundary
      // settle the thread only because no session was announced: moving this
      // after the publish would leave an announced session with no end.
      if (confinementRecord)
        assertRequiredConfinementObserved(
          confinementRecord,
          this.provider,
          describeCodexSandboxGap(sandboxEvidence),
        );
      record.reportedApprovalReviewer = reportedReviewer;
      this.transport.setCodexThreadId(record, codexThread.id);
      this.options.nativeSessionOwnership?.claim(
        nativeSessionIdentityKey(
          this.provider,
          ownershipBindingKey,
          codexThread.id,
        ),
        input.threadId,
      );
      const nativeResumeCursor = {
        codexThreadId: codexThread.id,
        // What Codex persisted with the thread, not this start's mode: a
        // thread that started with the catalog keeps it on every resume.
        ...((boundCatalog && !resumeCursor) ||
        (resumeCursor?.boundCatalog &&
          resumeCursor.codexThreadId === codexThread.id)
          ? { boundCatalog: true as const }
          : {}),
        // Likewise for tool families: the thread started with them, so its
        // history may name family tools a later credential must reload.
        ...((toolFamilies && !resumeCursor) ||
        (resumeCursor?.toolFamilies &&
          resumeCursor.codexThreadId === codexThread.id)
          ? { toolFamilies: true as const }
          : {}),
        ...(sourceAffinity
          ? {
              sourceAffinity: snapshotSessionSourceAffinity(sourceAffinity),
            }
          : {}),
      };
      // archive#1182: the app-server's own `thread/start`/`thread/resume`
      // response — genuinely reported by Codex, not merely Station's
      // request echoed back. Proof this can diverge from what was
      // requested: `codex-models.ts` documents that Station deliberately
      // leaves `model` unset so Codex applies its own built-in default —
      // in that case `input.modelId` is undefined/empty and this field is
      // the ONLY place the resolved model ever appears.
      const reportedModelFromInit =
        extractStringField(result, 'model') ?? undefined;
      record.threadSandbox = reportedCodexThreadSandbox(
        reportedSandbox,
        sandboxRequest,
        reportedProfile === STATION_CODEX_PERMISSION_PROFILE,
      );
      // #2559 R5: what `session.configured` reports is the sandbox Codex
      // said the thread runs in; the requested mode only when it said
      // nothing. A sandbox with no Station mode (an external one) is not
      // reported as one.
      const configuredSandbox = reportedSandbox
        ? codexSandboxModeOfPolicy(reportedSandbox)
        : approvalKnobs?.sandbox;
      const configuredApprovalPolicy =
        reportedApprovalPolicy === undefined
          ? approvalKnobs?.approvalPolicy
          : reportedApprovalPolicy;
      record.session = {
        ...record.session,
        modelRoute: connectionLaunch.route,
        status: 'ready',
        model: reportedModelFromInit ?? input.modelId,
        updatedAt: this.now().toISOString(),
        resumeCursor: nativeResumeCursor,
      };

      announced = true;
      this.transport.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: this.now().toISOString(),
        method: 'session.started',
        sessionId: input.threadId,
        initialState: 'created',
        metadata: {
          ...input.metadata,
          usageAccountKey: resolvedHome
            ? usageCredentialAccountKey(this.provider, resolvedHome.profileRef)
            : undefined,
          codexThreadId: codexThread.id,
          reportedApprovalReviewer: reportedReviewer,
          ...(confinementRecord
            ? { [STATION_CONFINEMENT_RECORD_METADATA_KEY]: confinementRecord }
            : {}),
          ...(adoption
            ? {
                continuation: 'native-fork',
                continuationBoundaryTurnId:
                  adoption.input.sourceBoundary!.providerTurnId,
                continuationBoundaryObservedEventId:
                  adoption.input.sourceBoundary!.observedEventId,
              }
            : {}),
          ...(sourceAffinity
            ? {
                usageAvailability: 'unavailable',
                usageUnavailableReason:
                  'inherited-cumulative-counter-without-durable-baseline',
              }
            : {}),
        },
      });
      const baseConfiguredMetadata: Record<string, unknown> = {
        ...input.metadata,
        [NATIVE_RESUME_BINDING_METADATA_KEY]: resumeBindingKey,
        [NATIVE_RESUME_IDENTITY_METADATA_KEY]:
          resumeCursor?.codexThreadId === codexThread.id
            ? 'matched'
            : undefined,
        usageAccountKey: resolvedHome
          ? usageCredentialAccountKey(this.provider, resolvedHome.profileRef)
          : undefined,
        // Note: `effectiveModel` here is sourced from `record.session.model`
        // (reported-or-requested, pre-existing behavior kept for
        // back-compat with every consumer already reading it as "the best
        // known model label"), so it equals `reportedModel` whenever the
        // app-server actually returned one. The two only diverge in the
        // direction that matters: when the app-server reports nothing,
        // `effectiveModel` still shows the requested value (or the
        // session's prior model) while `reportedModel` is correctly
        // absent — never the reverse.
        ...effectiveModelMetadata(record.session.model, modelOptions),
        ...reportedModelMetadata(reportedModelFromInit),
        reasoningEffort: mapReasoningEffort(modelOptions),
        fastMode: modelOptions.fastMode ?? false,
        approvalMode: configuredSandbox
          ? mapCodexKnobsToApprovalMode({
              approvalPolicy: configuredApprovalPolicy,
              sandbox: configuredSandbox,
            })
          : 'connection-default',
        ...(configuredApprovalPolicy
          ? {
              approvalPolicy: configuredApprovalPolicy,
              ...(configuredSandbox
                ? {
                    sandbox: configuredSandbox,
                  }
                : {}),
              // #2493: the pair alone no longer says whether `never` is
              // confined to the workspace.
              confinement: input.confinement ?? 'workspace',
            }
          : {}),
        codexThreadId: codexThread.id,
        // Source-home continuations remain distinct from connection profiles
        // and the process-global Codex home.
        appHome,
        ...(sourceAffinity
          ? {
              usageAvailability: 'unavailable',
              usageUnavailableReason:
                'inherited-cumulative-counter-without-durable-baseline',
            }
          : {}),
        [MODEL_SELECTION_RECEIPT_METADATA_KEY]: modelSelectionReceipt(
          input.modelId,
          record.session.model,
        ),
      };
      // archive#1195: chained the same way claude-adapter.ts's toolServers
      // merge is — mergeCapabilityDeliveryMetadata prepends any
      // resolution-stage undelivered entries session-agent-resolution.ts
      // already recorded, so passing the previous metadata as inputMetadata
      // preserves that report.
      baseConfiguredMetadata.modelRoute = connectionLaunch.route;
      const configuredMetadata = toolServers.report
        ? mergeCapabilityDeliveryMetadata(
            baseConfiguredMetadata,
            'toolServers',
            toolServers.report,
          )
        : baseConfiguredMetadata;

      this.transport.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: this.now().toISOString(),
        method: 'session.configured',
        sessionId: input.threadId,
        model: record.session.model,
        cwd: input.cwd,
        metadata: configuredMetadata,
      });

      providerOps.add(1, {
        operation: 'adapter-session-start',
        provider: this.provider,
        model_options:
          mapReasoningEffort(modelOptions) || mapServiceTier(modelOptions)
            ? 'applied'
            : 'none',
      });
      adapterSessionStartDuration.record(Date.now() - startedAt, {
        provider: this.provider,
      });
      if (appHome !== 'source') {
        appHomeSessions.add(1, { provider: this.provider, applied: appHome });
      }

      this.transport.clearStdoutIngressLimit(record);

      return record.session;
    } catch (error) {
      // archive#1195: the session never actually started — its
      // station-control MCP token (if one was minted) would otherwise
      // linger unused until its TTL expires.
      this.options.revokeStationControlMcpAuth?.(input.threadId);
      let treeGone: boolean;
      try {
        await this.transport.stopSession(
          record.externalThreadId,
          () => this.now().toISOString(),
          { unannounced: !announced },
        );
        treeGone = await this.transport.confirmTreeGone(record);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'Codex startup failed and process termination was not confirmed.',
        );
      }
      const startupFailure = classifyEngineStartupFailure('codex', error);
      if (startupFailure)
        report = {
          severity: 'error',
          ...engineStartupFailureEvent(startupFailure),
        };
      // Unannounced and possibly still running, it gets no record of its own:
      // the send reports it, and the chat offers to start again.
      if (report && (announced || treeGone))
        this.reportFailedStart(input, report, !announced);
      if (startupFailure) {
        const failure = new EngineStartupFailure(startupFailure);
        throw treeGone ? settledStartFailure(failure) : failure;
      }
      throw treeGone ? settledStartFailure(error) : error;
    }
  }

  /**
   * A settled start that never announced its session announces and ends it
   * around the cause, as the ACP adapter does: a cause alone would leave a
   * session that never started, which no later message can use.
   */
  private reportFailedStart(
    input: ProviderSessionStartInput,
    report: CodexStartFailureReport,
    settled: boolean,
  ): void {
    const base = () => ({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      createdAt: this.now().toISOString(),
    });
    if (settled)
      this.transport.publish({
        ...base(),
        method: 'session.started',
        sessionId: input.threadId,
        metadata: { ...input.metadata },
      });
    this.transport.publish({
      ...base(),
      method: 'runtime.error',
      ...report,
    } satisfies ProviderRuntimeErrorEvent);
    if (settled)
      this.transport.publish({
        ...base(),
        method: 'session.exited',
        sessionId: input.threadId,
        reason: 'start-refused',
      });
  }

  private async authoredMcpConfig(
    record: CodexSessionRecord,
    input: ProviderSessionStartInput,
    delivered: string[],
  ): Promise<Record<string, unknown> | undefined> {
    const authored = input.agent?.toolServers ?? [];
    if (
      input.agent?.toolServerMode === undefined &&
      !authored.some(
        (server) =>
          server.allowedTools !== undefined ||
          server.toolNames !== undefined ||
          server.disabledTools !== undefined,
      )
    )
      return undefined;
    // #6067: the default orchestration set alone, added beside Codex's own
    // servers. Its list comes from the session record and its credential
    // serves only that list, so nothing here depends on what Codex has
    // configured: no read, and a Codex that cannot answer one still starts
    // the chat as it did before the default set existed.
    if (
      input.agent?.toolServerMode === 'add' &&
      authored.length > 0 &&
      authored.every((server) => server.stationDefault)
    ) {
      const defaults: Record<string, unknown> = {};
      for (const server of authored) {
        if (!delivered.includes(server.id)) continue;
        const key = `mcp_servers.${server.id}`;
        defaults[`${key}.enabled`] = true;
        defaults[`${key}.disabled_tools`] = server.disabledTools ?? [];
        defaults[`${key}.enabled_tools`] = server.allowedTools ?? [];
      }
      return defaults;
    }
    const result = await this.boundedProviderRequest<{
      config?: {
        mcp_servers?: Record<string, { enabled_tools?: string[] | null }>;
      };
    }>(this.transport, record, 'config/read', {
      cwd: input.cwd,
      includeLayers: false,
    });
    if (!result.config || typeof result.config !== 'object')
      throw new Error('Codex did not provide its MCP configuration.');
    const servers = result.config.mcp_servers ?? {};
    if (typeof servers !== 'object' || Array.isArray(servers))
      throw new Error('Codex provided an invalid MCP configuration.');
    const overrides: Record<string, unknown> = {};
    const keep = new Set(delivered);
    if (input.agent?.toolServerMode === 'replace') {
      for (const id of Object.keys(servers)) {
        if (!/^[a-zA-Z0-9_-]+$/.test(id))
          throw new Error('Codex provided an unsupported MCP server identity.');
        overrides[`mcp_servers.${id}.enabled`] = keep.has(id);
      }
    }
    for (const server of authored) {
      if (!keep.has(server.id)) continue;
      const key = `mcp_servers.${server.id}`;
      overrides[`${key}.enabled`] = true;
      overrides[`${key}.disabled_tools`] = server.disabledTools ?? [];
      if (server.allowedTools !== undefined)
        overrides[`${key}.enabled_tools`] = server.allowedTools;
      else if (
        servers[server.id]?.enabled_tools !== undefined &&
        servers[server.id]?.enabled_tools !== null
      ) {
        if (!server.toolNames?.length)
          throw new Error(
            'Check this integration’s tools before replacing a harness tool selection.',
          );
        overrides[`${key}.enabled_tools`] = server.toolNames;
      }
    }
    return overrides;
  }

  private async forkNativeAdoption(
    record: CodexSessionRecord,
    adoption: CodexNativeAdoption,
    execution: {
      approvalKnobs?: CodexExecutionKnobs;
      /** The thread-level sandbox mode to send (`codexThreadSandboxRequest`). */
      sandboxRequest?: CodexExecutionKnobs['sandbox'];
      serviceTier: string | null;
      config?: Record<string, unknown>;
    },
  ): Promise<unknown> {
    const boundary = adoption.input.sourceBoundary!;
    await adoption.hooks.onProviderChildCreationStarted!();
    const result = await this.boundedProviderRequest(
      this.transport,
      record,
      'thread/fork',
      {
        threadId: adoption.input.sourceSessionId,
        lastTurnId: boundary.providerTurnId,
        cwd: adoption.input.cwd,
        threadSource: adoption.marker,
        ...(execution.approvalKnobs
          ? { approvalPolicy: execution.approvalKnobs.approvalPolicy }
          : {}),
        ...(execution.sandboxRequest
          ? { sandbox: execution.sandboxRequest }
          : {}),
        serviceTier: execution.serviceTier,
        ...(execution.config ? { config: execution.config } : {}),
        ephemeral: false,
        ...(adoption.input.modelId !== undefined
          ? { model: adoption.input.modelId }
          : {}),
      },
    );
    const child = extractForkedThread(result);
    if (
      !nativeUuid(child.id) ||
      child.id === adoption.input.sourceSessionId ||
      child.forkedFromId !== adoption.input.sourceSessionId ||
      child.threadSource !== adoption.marker ||
      child.turns.length > CODEX_ADOPTION_MAX_FORK_TURNS
    ) {
      throw new Error(
        'Codex fork response did not confirm an independent child.',
      );
    }
    const cursor = {
      codexThreadId: child.id,
      sourceAffinity: snapshotSessionSourceAffinity(
        adoption.input.sourceAffinity!,
      ),
    };
    await adoption.hooks.onProviderChildCreated(cursor);
    validateCodexForkExecution(
      result,
      adoption.input.cwd,
      execution.approvalKnobs,
    );
    if (!endsAtCompletedCodexTurn(child.turns, boundary.providerTurnId)) {
      throw new Error(
        'Codex fork response did not confirm the completed cutoff turn.',
      );
    }
    return result;
  }

  private async boundedProviderRequest<T = unknown>(
    transport: CodexAdapterTransport,
    record: CodexSessionRecord,
    method: string,
    params: unknown,
    timeoutMs = CODEX_ADOPTION_REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        transport.sendRequest<T>(record, method, params),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () =>
              reject(
                new Error(
                  `Codex ${method} did not settle within ${timeoutMs}ms.`,
                ),
              ),
            timeoutMs,
          );
        }),
      ]);
      const encoded = JSON.stringify(result);
      if (
        encoded !== undefined &&
        Buffer.byteLength(encoded) > CODEX_ADOPTION_MAX_RESPONSE_BYTES
      ) {
        throw new Error(`Codex ${method} response exceeded its byte limit.`);
      }
      return result;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  /**
   * archive#1195 (agent-engine-unification.md §4.1 Tool-servers row,
   * channel 'wire' — `codex app-server` independently manages its own
   * outbound MCP connections; see `DeliveryChannel`'s doc comment for why
   * that's a distinct channel from Claude's 'subprocess'): resolve an
   * authored `input.agent.toolServers` into `-c mcp_servers....` config
   * args for the `codex app-server` spawn argv, plus the delivery-channel
   * report `startReservedSession` merges into `session.configured`. An
   * unauthored `toolServers` (agent has none, or this isn't a
   * resolved-agent session at all) returns `{}` — `configArgs` stays
   * `undefined` so the spawn argv is byte-identical to before this feature
   * for every session that doesn't author tool servers.
   */
  private async resolveAgentToolServers(
    input: ProviderSessionStartInput,
    /**
     * #2376 slice 2: station-control goes over the bound channel instead, so
     * no header token is minted and Codex gets no station-control MCP entry.
     */
    boundCatalog = false,
    /** #2376 slice 3: mint station-control at the family index. */
    toolFamilies = false,
  ): Promise<{
    configArgs?: string[];
    privateConfig?: Record<string, unknown>;
    report?: CapabilityDeliveryChannelReport;
    /** Ids Codex's own MCP configuration carries (`authoredMcpConfig`). */
    mcpDelivered?: string[];
    /** Station Control was delivered at the family index. */
    toolFamilies?: true;
  }> {
    const authoredServers = input.agent?.toolServers;
    if (authoredServers === undefined) return {};
    const boundControl = boundCatalog
      ? canonicalStationControl(input)
      : undefined;
    const toolServers = boundControl
      ? authoredServers.filter((server) => server !== boundControl)
      : authoredServers;
    if (
      toolServers.some(
        (server) =>
          server.coordinatorDerived &&
          server.coordinatorGeneration === undefined,
      )
    )
      throw new Error('Coordinator generation is required.');

    const oauthTokens = await this.options.resolveMcpOAuth?.(input);
    const hasBuiltinStationControl = toolServers.some(
      (server) =>
        builtinStationApiServerId(server.id, toPassthroughToolDef(server)) ===
        'station-control',
    );
    // Only mint (and therefore only ever hand out) a station-control MCP
    // token when the resolved toolServers actually include it — a session
    // with no authored station-control never gets one, and
    // resolveCodexMcpServers's own isBuiltinStationControl gate is what
    // actually decides whether an entry qualifies as the canonical server
    // (this is just an early-exit so an unrelated session never mints a
    // token it will never use).
    const control = toolServers.find(
      (server) => server.id === 'station-control',
    );
    const selectedControlTools = control?.disabledTools?.length
      ? (control.allowedTools ?? control.toolNames ?? []).filter(
          (name) => !control.disabledTools!.includes(name),
        )
      : control?.allowedTools;
    const mintedStationControl = hasBuiltinStationControl
      ? toolFamilies
        ? this.options.mintStationControlMcpAuth?.(
            input.threadId,
            input.tenantExecutionContext,
            selectedControlTools,
            control?.coordinatorDerived
              ? control.coordinatorGeneration
              : undefined,
            true,
          )
        : control?.coordinatorDerived
          ? this.options.mintStationControlMcpAuth?.(
              input.threadId,
              input.tenantExecutionContext,
              selectedControlTools,
              control.coordinatorGeneration,
            )
          : selectedControlTools !== undefined
            ? this.options.mintStationControlMcpAuth?.(
                input.threadId,
                input.tenantExecutionContext,
                selectedControlTools,
              )
            : input.tenantExecutionContext
              ? this.options.mintStationControlMcpAuth?.(
                  input.threadId,
                  input.tenantExecutionContext,
                )
              : this.options.mintStationControlMcpAuth?.(input.threadId)
      : undefined;
    // #6067: the default set is delivered only on a credential that says it
    // serves exactly that list. Codex's own `enabled_tools` filter is a
    // second bound, not the first: a mint that ignored the list (an older or
    // mis-wired closure) is revoked and nothing is delivered.
    const defaultSetUnconfirmed =
      control?.stationDefault === true &&
      mintedStationControl !== undefined &&
      !(
        typeof mintedStationControl === 'object' &&
        acpStationControlAuthIsBounded(
          mintedStationControl as { allowedTools?: readonly string[] },
          selectedControlTools ?? [],
        )
      );
    if (defaultSetUnconfirmed)
      this.options.revokeStationControlMcpAuth?.(input.threadId);
    const stationControlMcpUrl = defaultSetUnconfirmed
      ? undefined
      : mintedStationControl;

    const knowledge = toolServers.find(
      (server) =>
        builtinStationApiServerId(server.id, toPassthroughToolDef(server)) ===
        'station-knowledge',
    );
    const selectedKnowledgeTools = knowledge?.disabledTools?.length
      ? (knowledge.allowedTools ?? knowledge.toolNames ?? []).filter(
          (name) => !knowledge.disabledTools!.includes(name),
        )
      : knowledge?.allowedTools;
    const stationKnowledgeMcpUrl = knowledge
      ? this.options.mintStationKnowledgeMcpAuth?.(
          input.threadId,
          input.tenantExecutionContext,
          selectedKnowledgeTools,
          ...(knowledge.coordinatorDerived
            ? [knowledge.coordinatorGeneration]
            : []),
        )
      : undefined;
    const { configArgs, privateConfig, deliveredIds, skipped } =
      resolveCodexMcpServers(
        toolServers,
        stationControlMcpUrl,
        stationKnowledgeMcpUrl,
        oauthTokens,
        await this.options.resolvePluginGateways?.(input),
      );
    // Codex re-lists a server's tools after `load_tool_family` only with this
    // feature on (`npm run qualify:tool-disclosure`). It rides the same
    // private thread configuration as the credential, on start and resume.
    const familiesDelivered =
      toolFamilies &&
      stationControlMcpUrl !== undefined &&
      deliveredIds.includes('station-control');
    if (familiesDelivered)
      privateConfig[CODEX_TOOL_LIST_CHANGED_FEATURE] = true;
    const undelivered: CapabilityUndelivered[] = skipped.map(
      (skip: CodexToolServerSkip) => ({
        capability: 'toolServers',
        id: skip.id,
        reason: skip.reason,
        detail: skip.detail,
      }),
    );
    for (const entry of undelivered) {
      agentCapabilityUndelivered.add(1, {
        provider: this.provider,
        capability: entry.capability,
        reason: entry.reason,
      });
    }
    if (deliveredIds.length > 0) {
      codexToolServersDelivered.add(deliveredIds.length, {
        provider: this.provider,
      });
    }

    return {
      configArgs: configArgs.length > 0 ? configArgs : undefined,
      privateConfig: Object.keys(privateConfig).length
        ? privateConfig
        : undefined,
      report: {
        source: 'agent',
        requested: authoredServers.map((server) => server.id),
        delivered: boundControl
          ? authoredServers
              .filter(
                (server) =>
                  server === boundControl || deliveredIds.includes(server.id),
              )
              .map((server) => server.id)
          : deliveredIds,
        undelivered,
      },
      mcpDelivered: deliveredIds,
      ...(familiesDelivered ? { toolFamilies: true as const } : {}),
    };
  }

  /**
   * Resolves the app-home profile env for a fresh `startSession` call
   * (archive#896 wave 2). A missing resolver or an opted-out connection degrades to
   * global CODEX_HOME. Ordinary lookup failures also degrade to global, while
   * an explicitly selected credential profile fails closed so Station cannot
   * claim or commit a candidate that was never applied.
   */
  private async resolveAppHomeEnv(
    credentialProfileRef?: string | null,
    expectedCredential?: ProviderSessionStartInput['expectedCredential'],
  ): Promise<ResolvedAppHome | undefined> {
    return resolveAppHomeEnvForStart(
      this.options.getAppHomeEnv,
      credentialProfileRef,
      expectedCredential,
      (error) => {
        (this.options.logger ?? console).warn?.(
          `Codex app-home profile lookup failed; continuing with the global Codex config: ${errorMessage(error)}`,
        );
      },
    );
  }

  /**
   * station#2072: resolves the per-connection env layer (see the option's
   * doc comment). Degrades to `undefined` with a warning on failure — this
   * layer asserts no credentials, so a routing-lookup failure must never
   * block a spawn (the credential-profile branch of `resolveAppHomeEnv`
   * above stays the only fail-closed one).
   */
  private createConnectionProcess(
    launch: ReturnType<typeof engineProxyLaunch>,
    env: Record<string, string> | undefined,
  ): ReturnType<typeof createCodexProcess> {
    if (launch.binaryPath !== undefined)
      return this.processFactory(
        env,
        launch.args.length ? launch.args : undefined,
        undefined,
        launch.binaryPath,
      );
    if (launch.args.length) return this.processFactory(env, launch.args);
    if (env) return this.processFactory(env);
    return this.processFactory();
  }

  private async resolveConnectionLaunch(
    guard?: ConnectionLaunchGuard,
  ): Promise<ReturnType<typeof engineProxyLaunch>> {
    if (this.options.getConnectionLaunch)
      return this.options.getConnectionLaunch(guard);
    return { env: await this.resolveConnectionEnv(), args: [] };
  }

  private async resolveConnectionEnv(): Promise<
    Record<string, string> | undefined
  > {
    if (this.options.getConnectionLaunch)
      return (await this.options.getConnectionLaunch()).env;
    try {
      return await this.options.getConnectionEnv?.();
    } catch (error) {
      (this.options.logger ?? console).warn?.(
        `Codex connection env lookup failed; continuing with the unaugmented connection env: ${errorMessage(error)}`,
      );
      return undefined;
    }
  }

  async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    this.options.nativeSessionOwnership?.assertMutable(input.threadId);
    const record = this.transport.requireSession(input.threadId);
    if (
      record.activeTurnId &&
      record.terminalPublishedForTurnId !== record.activeTurnId
    )
      throw new SendTurnRefusedError(
        'Codex already has an active turn.',
        'busy',
      );
    const turnStartedAt = Date.now();
    const invocationId = input.invocationId;
    const modelOptions = (input.modelOptions ?? {}) as CodexModelOptions;
    const hasModelOptions = Boolean(
      mapReasoningEffort(modelOptions) || mapServiceTier(modelOptions),
    );
    const decodedAttachments = decodeChatAttachments(input.attachments);
    rejectFileAttachments('Codex', decodedAttachments);
    // Resolved fresh from this turn's modelOptions so a mode picked in the
    // composer takes effect starting with the very next turn — the
    // orchestration service applies the conversation's recorded posture on
    // every turn (#2436, approval-posture.ts), including a Default pick
    // resolved to a concrete pair (#2409), so an unset field here means "no
    // posture recorded," not "clear the previous one."
    const approvalKnobs = resolveCodexExecutionKnobs(
      input.modelOptions,
      input.reviewIsolation,
      input.confinement,
    );
    // #2559: `turn/start` ignores a sandbox mode string; its only sandbox
    // override is a full `sandboxPolicy` (`planCodexTurnSandbox` says when).
    // With a posture the plan always names the sandbox the turn runs in.
    const thread = record.threadSandbox ?? {};
    const postured = approvalKnobs
      ? {
          knobs: approvalKnobs,
          plan: planCodexTurnSandbox(approvalKnobs, thread, input.confinement),
        }
      : undefined;
    const sandboxPolicy = postured
      ? postured.plan.sandboxPolicy
      : planCodexTurnSandbox(undefined, thread, input.confinement)
          .sandboxPolicy;
    // Bind and publish before the parser handles the next notification, which
    // can complete this turn in the same stdout chunk as the start response.
    const acceptTurn = (result: unknown): ProviderTurnStartResult => {
      const turnId = extractTurn(result).id;
      const origins = record.turnInvocationIds;
      if (origins.has(turnId)) origins.set(turnId, null);
      else origins.set(turnId, invocationId ?? null);
      record.activeTurnId = turnId;
      // archive#3473 fix round: a new turn starts with no terminal published
      // for it yet — clear whatever the PREVIOUS turn (if any) left behind.
      record.terminalPublishedForTurnId = undefined;
      record.activeTurnStartedAt = turnStartedAt;
      record.turnOutput.set(turnId, '');
      // archive#903: restate the model when a turn changes it — `session.configured` is
      // the only event that carries a model into the read model and the
      // persisted row, and it is otherwise published once at session start.
      if (input.modelId && input.modelId !== record.session.model) {
        this.transport.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId: input.threadId,
          createdAt: this.now().toISOString(),
          method: 'session.configured',
          sessionId: input.threadId,
          model: input.modelId,
          ...(record.session.cwd ? { cwd: record.session.cwd } : {}),
          metadata: {
            [MODEL_SELECTION_RECEIPT_METADATA_KEY]: modelSelectionReceipt(
              input.modelId,
              input.modelId,
            ),
          },
        });
      }
      record.session = {
        ...record.session,
        status: 'running',
        updatedAt: this.now().toISOString(),
        model: input.modelId ?? record.session.model,
      };
      // The mode this turn really runs at: Station's own bound-tool approvals
      // read it, so full access asks nothing there either.
      if (postured) {
        const mode = mapCodexKnobsToApprovalMode({
          approvalPolicy: postured.knobs.approvalPolicy,
          sandbox: postured.plan.applied,
        });
        if (record.appliedApprovalMode !== mode) record.allGranted = false;
        record.appliedApprovalMode = mode;
      }

      this.transport.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: this.now().toISOString(),
        method: 'turn.started',
        turnId,
        ...(invocationId ? { invocationId } : {}),
        // Transcript-facing: the typed text, never the composed model input.
        prompt: input.displayInput ?? input.input,
        attachments: input.attachments,
        ...(input.ambientContext
          ? { ambientContext: input.ambientContext }
          : {}),
        // Durable per-turn record of the resolved approval posture (archive#727
        // review item 5) — turn/start has no dedicated "turn configured"
        // event, so this reuses turn.started's existing metadata bag rather
        // than adding a new canonical event for one field pair.
        metadata: {
          ...effectiveModelMetadata(
            input.modelId ?? record.session.model,
            modelOptions,
          ),
          ...(input.recoveryCorrelationId
            ? { recoveryCorrelationId: input.recoveryCorrelationId }
            : {}),
          ...(postured
            ? {
                approvalPolicy: postured.knobs.approvalPolicy,
                // #2559: the sandbox this turn runs in (the thread's, or the
                // policy just sent), never merely the one requested, and the
                // mode that pair really is. Lets the client track a durable
                // lastAppliedApprovalMode baseline (archive#727 review round 3,
                // item 1).
                sandbox: postured.plan.applied,
                approvalMode: mapCodexKnobsToApprovalMode({
                  approvalPolicy: postured.knobs.approvalPolicy,
                  sandbox: postured.plan.applied,
                }),
                confinement: input.confinement ?? 'workspace',
              }
            : {}),
          [MODEL_SELECTION_RECEIPT_METADATA_KEY]: modelSelectionReceipt(
            input.modelId,
            input.modelId ? record.session.model : undefined,
          ),
          // Independent review MEDIUM-1: carries the server-owned
          // `firstTurnInstructionsComposed` marker onto THIS turn's own
          // persisted record — see the constant's doc comment in
          // provider.ts — so the delegate-seam disclosure can derive
          // 'delivered' from this turn having actually composed it, not
          // merely from having started.
          ...(input.metadata?.[FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]
            ? { [FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]: true }
            : {}),
        },
      });

      return {
        threadId: input.threadId,
        turnId,
        resumeCursor: codexResumeCursor(
          record.codexThreadId,
          record.session.resumeCursor,
          turnId,
        ),
      };
    };
    // #5113: workload notices that arrived while no turn ran.
    const workloadNotices = record.workloadNotices?.take();
    let result: ProviderTurnStartResult;
    try {
      result = await this.transport.sendRequest(
        record,
        'turn/start',
        {
          threadId: record.codexThreadId,
          input: [
            ...(workloadNotices
              ? [
                  {
                    type: 'text',
                    text: workloadNotices.text,
                    text_elements: [],
                  },
                ]
              : []),
            ...codexMessageInput(input.input, decodedAttachments),
          ],
          model: input.modelId,
          effort: mapReasoningEffort(modelOptions),
          ...(approvalKnobs
            ? { approvalPolicy: approvalKnobs.approvalPolicy }
            : {}),
          ...(sandboxPolicy ? { sandboxPolicy } : {}),
          serviceTier:
            modelOptions.serviceTier === null
              ? null
              : (mapServiceTier(modelOptions) ?? undefined),
        },
        { mapResult: acceptTurn },
      );
      if (workloadNotices)
        record.workloadNotices?.delivered(workloadNotices, 'turn-start');
      // Applies to this turn and every later one (TurnStartParams), and
      // replaces a permission profile (#3800).
      if (sandboxPolicy) {
        const { stationProfile: _replaced, ...rest } = thread;
        record.threadSandbox = { ...rest, policy: sandboxPolicy };
      }
      providerOps.add(1, {
        operation: 'adapter-model-options',
        provider: this.provider,
        model_options: hasModelOptions ? 'applied' : 'none',
      });
    } catch (error) {
      if (workloadNotices) record.workloadNotices?.restore(workloadNotices);
      if (hasModelOptions) {
        providerOps.add(1, {
          operation: 'adapter-model-options',
          provider: this.provider,
          model_options: 'rejected',
        });
      }
      throw error;
    }

    return result;
  }

  async steerTurn(
    threadId: string,
    input: string,
    turnId: string,
  ): Promise<void> {
    const record = this.transport.requireSession(threadId);
    if (record.activeTurnId !== turnId) {
      throw new ProviderTurnEndedError();
    }
    const text = input.trim();
    if (!text) {
      throw new Error('Steer input is empty.');
    }
    try {
      await this.transport.sendRequest(record, 'turn/steer', {
        threadId: record.codexThreadId,
        input: [{ type: 'text', text, text_elements: [] }],
        expectedTurnId: turnId,
      });
    } catch (error) {
      const message = errorMessage(error).toLowerCase();
      if (
        message.includes('no active turn') ||
        message.includes('cannot accept same-turn steering')
      ) {
        throw new ProviderTurnEndedError();
      }
      throw error;
    }
    this.transport.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: this.now().toISOString(),
      turnId,
      method: 'turn.started',
      prompt: text,
      inputKind: 'steer',
    });
  }

  readonly childSteerImages = true;

  async steerChildWork(
    threadId: string,
    childId: string,
    turnId: string,
    input: string,
    images?: import('@kontourai/station-contracts/chat-attachment').ChatAttachmentInput[],
  ): Promise<ProviderChildSteerResult> {
    const record = this.transport.requireSession(threadId);
    const target = codexChildSteerTarget(
      record,
      childId,
      turnId,
      !!images?.length,
    );
    if (target !== 'ready') return { outcome: target };
    const text = input.trim();
    const decoded = decodeChatAttachments(images);
    rejectFileAttachments('Codex', decoded);
    if (!text && !decoded.length) throw new Error('Steer input is empty.');
    try {
      const result = await this.transport.sendRequest(record, 'turn/steer', {
        threadId: childId,
        input: codexMessageInput(text, decoded),
        expectedTurnId: turnId,
      });
      if (extractStringField(result, 'turnId') !== turnId)
        throw new Error('Codex returned an unexpected child steer turn id.');
    } catch (error) {
      const message = errorMessage(error).toLowerCase();
      if (
        message.includes(
          'direct app-server input is not allowed for multi-agent v2',
        )
      )
        return { outcome: 'unsupported' };
      if (
        message.includes('no active turn') ||
        message.includes('cannot accept same-turn steering')
      )
        return { outcome: 'no-active-task' };
      throw error;
    }
    return { outcome: 'steered', turnId };
  }

  private rememberCancelledTurn(record: CodexSessionRecord, turnId: string) {
    const cancelledTurns = (record.cancelledBoundTurns ??= new Set());
    cancelledTurns.delete(turnId);
    cancelledTurns.add(turnId);
    for (const oldest of cancelledTurns) {
      if (cancelledTurns.size <= 32) break;
      cancelledTurns.delete(oldest);
    }
  }

  async interruptTurn(threadId: string, turnId?: string) {
    const record = this.transport.requireSession(threadId);
    const activeTurnId = record.activeTurnId;
    if (!activeTurnId) {
      return { outcome: 'no-active-turn' } as const;
    }
    // archive#3473 fix round (B1/H3): mirrors claude-adapter.ts's and
    // acp-adapter.ts's own target-mismatch guard — codex was the only
    // adapter without one. `activeTurnId` is populated from a BOUNDED fact
    // set (`event-store.ts`'s `listSessionProjectionEvents`), not the full
    // event log; for a second turn on the same thread, that bounded set can
    // make the orchestration-side turn-id derivation stale (see
    // `interruptibleTurnIdForEvents`'s identity check). Refusing a mismatched
    // explicit `turnId` here is the adapter's own backstop against acting on
    // a caller's stale id.
    if (turnId && turnId !== activeTurnId) {
      return { outcome: 'target-mismatch', activeTurnId } as const;
    }
    this.rememberCancelledTurn(record, activeTurnId);
    this.transport.cancelBoundToolApprovals(record, { turnId: activeTurnId });
    const targetTurnId = turnId ?? activeTurnId;

    // #2486: Codex has no per-child stop that leaves the parent's turn
    // running (see `stopProviderTask`), so ending the parent's turn ANY way
    // — including a plain user-initiated Stop, here — would otherwise leave
    // every still-running child an orphan with nothing left addressing it.
    // Interrupt every currently tracked live child first, proven live in
    // codex-0.155.1-collab-v1-parent-stop-cascades-children.jsonl (both
    // children settle before the parent does). Concurrent and each
    // individually bounded (`interruptCodexChild`), so the group itself is
    // bounded too, never N sequential waits.
    await this.interruptLiveCodexChildren(record);

    // #2486 review: `targetTurnId` was captured and validated BEFORE the
    // cascade, which awaits real RPCs — `record.activeTurnId` can move on
    // while it runs (a new turn started, or a concurrent interrupt already
    // finished this one). Re-read and re-validate with the SAME guards used
    // above, rather than acting on a snapshot that may already be stale: a
    // turn that started DURING the cascade must never be aborted or
    // stamped by an interrupt request that predates it.
    const activeAfterCascade = record.activeTurnId;
    if (activeAfterCascade !== targetTurnId) {
      if (!activeAfterCascade) return { outcome: 'no-active-turn' } as const;
      return {
        outcome: 'target-mismatch',
        activeTurnId: activeAfterCascade,
      } as const;
    }

    return this.requestCodexParentTurnInterrupt(record, threadId, targetTurnId);
  }

  /**
   * #2486 review: single-flight guard around
   * {@link performCodexParentTurnInterrupt}. `stopProviderTask` (per-child)
   * and `interruptTurn`'s cascade (plain Stop) can both reach the parent
   * step for the SAME record — two concurrent per-child stops for
   * different children of one parent is the case the review named.
   *
   * The flight is keyed by TURN, not by record: a new turn can start while
   * an earlier interrupt's RPC is still out (`sendTurn` overwrites
   * `activeTurnId`), and a stop for that new turn must send its own
   * interrupt. Joining the earlier flight would report the NEW turn as
   * stopped while it kept running. Only a call for the same turn shares.
   */
  private requestCodexParentTurnInterrupt(
    record: CodexSessionRecord,
    threadId: string,
    targetTurnId: string,
  ): Promise<ProviderInterruptTurnResult> {
    const existing = record.parentInterruptInFlight;
    if (existing && existing.turnId === targetTurnId) return existing.promise;
    const promise = this.performCodexParentTurnInterrupt(
      record,
      threadId,
      targetTurnId,
    ).finally(() => {
      if (record.parentInterruptInFlight?.promise === promise) {
        record.parentInterruptInFlight = undefined;
      }
    });
    record.parentInterruptInFlight = { turnId: targetTurnId, promise };
    return promise;
  }

  /**
   * The actual `turn/interrupt` RPC and its bookkeeping for the SESSION's
   * own (parent) turn — factored out of `interruptTurn` so
   * `stopProviderTask` can call it directly without also re-running
   * `interruptTurn`'s child cascade (which would interrupt every sibling,
   * not just the one child a per-child stop targets). Reached only through
   * {@link requestCodexParentTurnInterrupt}'s single-flight guard.
   *
   * archive#3473 fix round (H3): do NOT clear `activeTurnId` (or mark the
   * terminal published) until the RPC actually succeeds and `turn.aborted`
   * is actually about to be published — matching claude/acp exactly. The
   * previous synchronous-before-await clear left two callers with no
   * fallback: `orchestration-service.ts`'s recovery `interrupt` hook and its
   * accept-then-abort race cleanup both catch a rejection and rely on "a
   * later canonical terminal event" to close the turn — which is
   * `publishOrphanedTurnFailure`'s job, and a clear here (regardless of
   * outcome) silently disarmed it. `runCooperativeStop`'s cooperative-stop
   * deadline branch (the one caller that DOES have its own unconditional
   * fallback) stays safe via `rejectPendingRpcRequests`'s in-flight check.
   */
  private async performCodexParentTurnInterrupt(
    record: CodexSessionRecord,
    threadId: string,
    targetTurnId: string,
  ) {
    this.rememberCancelledTurn(record, targetTurnId);
    try {
      await this.transport.sendRequest(
        record,
        'turn/interrupt',
        {
          threadId: record.codexThreadId,
          turnId: targetTurnId,
        },
        // archive#3451 fix round D2: tracked so a forced teardown that has to
        // force-reject this RPC can tell it apart from an abandoned interrupt
        // targeting a DIFFERENT (earlier) turn. #776: its `finally` below
        // settles the open approvals, so a teardown door leaves them to it.
        { turnId: targetTurnId, settlesApprovals: true },
      );
    } finally {
      // #2316: settle the interrupted turn's open approvals whether or not the
      // interrupt RPC succeeded. A rejected RPC used to throw past this, and
      // the approvals stayed pending — a late "Allow <tool> for this session"
      // then minted a grant for a call that never ran.
      this.cancelPendingApprovals(record);
    }

    // `targetTurnId` really was interrupted — that fact does not depend on
    // what is active NOW. But if the turn already reached its own terminal
    // (it completed normally while this RPC was still out), that terminal
    // stands: a second, contradictory `turn.aborted` must not follow it.
    if (!codexTurnAlreadyTerminal(record, targetTurnId)) {
      markCodexTurnTerminal(record, targetTurnId);
      record.turnOutput.delete(targetTurnId);
      record.turnOutputItemId?.delete(targetTurnId);
      this.transport.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId,
        createdAt: this.now().toISOString(),
        turnId: targetTurnId,
        method: 'turn.aborted',
        reason: 'interrupted',
      });
    }
    // #2486 review: the SESSION-level bookkeeping is a different claim — "is
    // THIS still the turn Station is tracking" — and must only change for
    // the turn actually interrupted. The RPC round-trip above can outlive a
    // successor starting after the old turn's terminal. Clearing here
    // regardless would clobber the successor's tracking.
    if (record.activeTurnId === targetTurnId) {
      record.activeTurnId = undefined;
    }
    return { outcome: 'cancelled', turnId: targetTurnId } as const;
  }

  /**
   * #2486: `turn/interrupt` for ONE child's own {threadId, turnId} — never
   * throws, so a failed child interrupt never stops the caller from still
   * reaching the parent step (`stopProviderTask`, `interruptTurn`'s
   * cascade). #2486 review: also never hangs past
   * {@link CODEX_CHILD_INTERRUPT_TIMEOUT_MS} — `sendRequest` only settles on
   * a response or the process exiting, and an unbounded await here would
   * re-hang the exact path this feature exists to unblock. On timeout the
   * RPC is left running (its eventual settlement is still logged if it
   * fails) and this returns anyway.
   */
  private async interruptCodexChild(
    record: CodexSessionRecord,
    childId: string,
    childTurnId: string,
  ): Promise<void> {
    const request = this.transport
      .sendRequest(record, 'turn/interrupt', {
        threadId: childId,
        turnId: childTurnId,
      })
      .then(
        () => undefined,
        (error: unknown) => {
          (this.options.logger ?? console).warn?.(
            `Codex: interrupting subagent ${childId} failed: ${errorMessage(error)}`,
          );
        },
      );
    const settledInTime = await awaitSettlementWithin(
      request,
      CODEX_CHILD_INTERRUPT_TIMEOUT_MS,
    );
    if (!settledInTime) {
      (this.options.logger ?? console).warn?.(
        `Codex: interrupting subagent ${childId} did not answer turn/interrupt within ${CODEX_CHILD_INTERRUPT_TIMEOUT_MS}ms; proceeding to the parent without confirmation`,
      );
    }
  }

  /**
   * Every currently live tracked child, interrupted before the parent —
   * CONCURRENTLY, never sequentially (a sequential sweep would let N
   * children each consume their own {@link CODEX_CHILD_INTERRUPT_TIMEOUT_MS}
   * budget, multiplying the wait before the parent step by N). Each
   * individual interrupt is already bounded, so the group's wall-clock time
   * is bounded to that same ceiling regardless of how many children there
   * are.
   */
  private async interruptLiveCodexChildren(
    record: CodexSessionRecord,
  ): Promise<void> {
    await Promise.all(
      codexRunningChildTurns(record).map(({ childId, turnId }) =>
        this.interruptCodexChild(record, childId, turnId),
      ),
    );
  }

  /**
   * #2486: stop ONE Codex subagent. Codex offers no client mechanism that
   * unblocks the parent's turn any softer way (its "wait" collabAgentToolCall
   * can take 100s+ to notice the child's interrupt, or never resolve within
   * any bounded window — codex-0.155.1-collab-v1-client-turn-interrupt.jsonl),
   * so this ALSO ends the reporting session's own active turn — the matrix's
   * `subagentControl.stop.endsParentTurn` says so. Exactly two interrupts:
   * the child, then the parent — never `interruptTurn`'s cascading sweep,
   * which would also end any OTHER running sibling. The parent step runs
   * even when the child interrupt failed OR timed out, so the parent is
   * never left hanging on a child that can no longer (or has not yet)
   * report.
   *
   * Live proof: codex-0.155.1-collab-v1-client-interrupt-unblocks-parent.jsonl
   * (the parent's own turn/completed arrives ~4ms after its interrupt
   * request, instead of never resolving within any bounded window).
   */
  async stopProviderTask(
    threadId: string,
    taskId: string,
  ): Promise<ProviderTaskStopResult> {
    const record = this.transport.requireSession(threadId);
    // A subagent can settle (or its own turn id can still be unknown, see
    // `codexRunningChildTurnId`) between a client rendering its stop control
    // and this request landing. That race is a normal outcome, not an error.
    const childTurnId = codexRunningChildTurnId(record, taskId);
    if (childTurnId === undefined) {
      return { outcome: 'no-active-task', taskId };
    }
    await this.interruptCodexChild(record, taskId, childTurnId);
    // Immediate "stop requested" feedback, exactly like the MODEL-initiated
    // closeAgent/interruptAgent/subAgentActivity-interrupted paths already
    // give — never claims `cancelled` itself; only the child's own later
    // `turn/completed` does that.
    requestCodexChildStop(
      {
        record,
        nowIso: () => this.now().toISOString(),
        publish: (event) => this.transport.publish(event),
      },
      taskId,
    );
    if (record.activeTurnId) {
      await this.requestCodexParentTurnInterrupt(
        record,
        threadId,
        record.activeTurnId,
      );
    }
    return { outcome: 'stopped', taskId };
  }

  private async approveBoundTool(
    record: CodexSessionRecord,
    turnId: string,
    tool: string,
    args: unknown,
    rpcKey: string,
    input: ProviderSessionStartInput,
    callId: string,
    policy: StagedPreToolPolicyEvaluator | undefined,
    current: () => boolean,
  ): Promise<boolean> {
    const server = tool.startsWith('browser_')
      ? 'station-browser'
      : 'station-control';
    const name = `mcp__${server}__${tool}`;
    if (!policy || !input.agent || !current()) return false;
    const fullAccess = record.appliedApprovalMode === 'never';
    const rawDelegation = input.metadata?.delegation;
    const delegation =
      rawDelegation && typeof rawDelegation === 'object'
        ? (rawDelegation as InvocationContext['delegation'])
        : undefined;
    let decision: PreToolPolicyDecision;
    try {
      decision = await raceWithSignal(
        policy(
          { toolName: name, toolCallId: callId, toolArgs: args },
          {
            agentSlug: input.agent.slug,
            conversationId: input.threadId,
            delegation,
          },
          {
            interaction: 'external',
            identity: externalPreToolPolicyIdentity(name),
            ...(fullAccess ? { fullAccess } : {}),
          },
        ),
        AbortSignal.timeout(5_000),
      );
    } catch {
      return false;
    }
    if (!current()) return false;
    if (decision.behavior === 'deny') {
      if (decision.staleGeneration || decision.generationSettling)
        throw new CodexBoundToolReasonedRefusal(decision.denial.reason);
      return false;
    }
    if (decision.behavior === 'allow') return true;
    // Full access answers what Station's policy leaves open (`defer`); a
    // required ask (a tool that changes authority) still reaches a person.
    if (
      decision.behavior === 'defer' &&
      (fullAccess || record.approvedTools.has(name))
    )
      return true;
    if (delegation?.denyApprovals) return false;
    const allOffered =
      decision.behavior === 'defer' && !toolRequestNeedsPerson(name);
    if (allOffered && record.allGranted) return true;
    record.boundToolApprovals ??= new Map();
    const pending = record.boundToolApprovals;
    if (pending.size >= 16 || record.cancelledBoundTurns?.has(turnId))
      return false;
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      pending.set(requestId, {
        resolve,
        turnId,
        rpcKey,
        toolName: name,
        allOffered,
      });
      this.transport.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId: record.externalThreadId,
        turnId,
        createdAt: this.now().toISOString(),
        requestId,
        method: 'request.opened',
        requestType: 'approval',
        title: `Allow ${tool}`,
        ...(decision.behavior === 'ask' && decision.guardianReason
          ? { guardianReason: decision.guardianReason }
          : {}),
        payload: {
          toolName: name,
          toolInput: args,
          ...(allOffered ? { sessionGrantAll: true } : {}),
        },
      });
    });
  }

  /** Settle open approvals so no answer can land after cancellation (#2316). */
  private cancelPendingApprovals(record: CodexSessionRecord): void {
    this.transport.cancelBoundToolApprovals(record);
    for (const [requestId, pending] of record.pendingApprovals) {
      const outcome = resolveApprovalOutcome(
        pending.method,
        pending.payload,
        'cancel',
      );
      this.transport.replyToApproval(record, {
        requestId,
        rpcRequestId: pending.rpcRequestId,
        method: pending.method,
        ...(pending.blocking === false ? { blocking: false } : {}),
        result: outcome.result,
        status: mapApprovalResolutionStatus(outcome.decision),
      });
    }
    record.pendingApprovals.clear();
  }

  async respondToRequest(
    threadId: string,
    requestId: string,
    decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
    context?: Parameters<ProviderAdapterShape['respondToRequest']>[3],
  ): Promise<void> {
    const record = this.transport.requireSession(threadId);
    const bound = record.boundToolApprovals?.get(requestId);
    if (bound) {
      if (context?.inputContent !== undefined)
        throw new Error('This request does not accept question answers.');
      if (
        record.activeTurnId !== bound.turnId ||
        record.cancelledBoundTurns?.has(bound.turnId) ||
        record.cancelledBoundRequests?.has(bound.rpcKey) ||
        record.boundChannelClosed ||
        record.boundChannelCurrent?.() !== true
      ) {
        this.transport.cancelBoundToolApprovals(record, { requestId });
        throw new Error('This Codex approval request is not open.');
      }
      record.boundToolApprovals!.delete(requestId);
      if (decision === 'acceptForSession') {
        if (context?.sessionGrantScope !== 'all') {
          record.approvedTools.add(bound.toolName);
        } else if (bound.allOffered) {
          record.allGranted = true;
        }
      }
      this.transport.publish({
        eventId: crypto.randomUUID(),
        provider: 'codex',
        threadId,
        createdAt: this.now().toISOString(),
        requestId,
        method: 'request.resolved',
        status: mapApprovalResolutionStatus(decision),
      });
      bound.resolve(decision === 'accept' || decision === 'acceptForSession');
      return;
    }
    const pending = record.pendingApprovals.get(requestId);
    if (!pending) {
      // Answered already, closed by Codex, or never opened: in each case
      // there is nothing open to answer, so the copy says only that.
      throw new Error('This Codex approval request is not open.');
    }

    if (pending.method === 'item/tool/requestUserInput') {
      const form = codexInputRequest(pending.payload);
      if (
        !form ||
        !context?.expectedRequestEventId ||
        context.expectedRequestEventId !== pending.openedEventId ||
        decision === 'acceptForSession'
      )
        throw new Error('Inspect this question before answering it.');
      const content =
        decision === 'accept'
          ? validateInputRequestContent(form, context?.inputContent)
          : undefined;
      if (decision !== 'accept' && context?.inputContent !== undefined)
        throw new Error('A cancelled question cannot carry answers.');
      record.pendingApprovals.delete(requestId);
      this.transport.replyToApproval(record, {
        requestId,
        rpcRequestId: pending.rpcRequestId,
        method: pending.method,
        ...(pending.blocking === false ? { blocking: false } : {}),
        result: {
          answers: content ? codexAnswers(form, content) : {},
        },
        status: mapApprovalResolutionStatus(decision),
      });
      return;
    }
    if (context?.inputContent !== undefined)
      throw new Error('This request does not accept question answers.');
    record.pendingApprovals.delete(requestId);
    const allScoped =
      decision === 'acceptForSession' && context?.sessionGrantScope === 'all';
    const outcome = resolveApprovalOutcome(
      pending.method,
      pending.payload,
      allScoped ? 'accept' : decision,
    );
    if (allScoped && pending.allOffered) record.allGranted = true;
    // Tool-level session grant (mirrors claude-adapter `approvedTools`): on
    // top of the decision `resolveApprovalOutcome` sends Codex, Station
    // remembers the tool itself so a later, different call of it does not
    // prompt. Recorded only when the wire
    // outcome actually accepts — a data-collecting elicitation declines on
    // the wire even for `acceptForSession`, and must not mint a grant.
    if (
      decision === 'acceptForSession' &&
      !allScoped &&
      pending.toolName &&
      resolveSessionGrantAutoApproval(pending.method, pending.payload) !== null
    ) {
      record.approvedTools.add(pending.toolName);
    }
    this.transport.replyToApproval(record, {
      requestId,
      rpcRequestId: pending.rpcRequestId,
      method: pending.method,
      result: outcome.result,
      status: mapApprovalResolutionStatus(outcome.decision),
    });
  }

  async stopSession(threadId: string): Promise<void> {
    const record = this.transport.getSession(threadId);
    if (record) {
      if (record.activeTurnId) {
        this.rememberCancelledTurn(record, record.activeTurnId);
      }
      this.transport.cancelBoundToolApprovals(record);
    }
    await this.transport.stopSession(threadId, () => this.now().toISOString());
    // archive#1195: best-effort — a session that stops cleanly no longer
    // needs its station-control MCP token; a session that never had one is
    // a no-op (revokeStationControlMcpToken tolerates an unknown id).
    this.options.revokeStationControlMcpAuth?.(threadId);
    this.options.nativeSessionOwnership?.retired(threadId);
  }

  async retireSession(threadId: string) {
    try {
      await this.stopSession(threadId);
      return { status: 'retired' as const };
    } catch {
      return { status: 'indeterminate' as const };
    }
  }

  async listSessions(): Promise<ProviderSession[]> {
    return this.transport.listSessions().map((record) => record.session);
  }

  isSessionWorkspaceReadOnly(threadId: string): boolean {
    return (
      this.transport.getSession(threadId)?.threadSandbox?.policy?.type ===
      'readOnly'
    );
  }

  async hasSession(threadId: string): Promise<boolean> {
    return this.transport.hasSession(threadId);
  }

  async sampleNextPrompt(threadId: string, turnId: string): Promise<unknown> {
    const record = this.transport.getSession(threadId);
    if (
      !record?.promptSuggestions ||
      record.stopped ||
      record.terminalPublishedForTurnId !== turnId ||
      record.activeTurnId ||
      record.sampledTurnId === turnId ||
      !this.options.promptSuggestionsEnabled?.()
    )
      return;
    // One outstanding sample per engine, even if it never answers.
    for (const request of record.pendingRpcRequests.values()) {
      if (request.method === 'thread/sample') return;
    }
    record.sampledTurnId = turnId;
    const result = await this.transport.sendRequest<{
      sourceTurnId: string;
      text?: string | null;
    } | null>(record, 'thread/sample', {
      threadId: record.codexThreadId,
      expectedTurnId: turnId,
      disableMcp: true,
      effort: 'low',
      prompt:
        'Predict one short follow-up the user is likely to type next, in their language. Return only the message, under 20 words. Use no tools. Return nothing if there is no clear next step.',
    });
    if (
      result?.sourceTurnId === turnId &&
      this.transport.getSession(threadId) === record &&
      !record.activeTurnId &&
      record.terminalPublishedForTurnId === turnId &&
      !record.stopped
    )
      return result.text;
  }

  async stopAll(): Promise<void> {
    const catalogFlight = this.modelCatalogFlight;
    this.modelCatalogController?.abort(
      new Error('Codex adapter stopped during model discovery.'),
    );
    if (catalogFlight) {
      await catalogFlight.catch(() => undefined);
    }
    await this.transport.stopAll(() => this.now().toISOString());
  }

  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.transport.streamEvents(options);
  }
}
