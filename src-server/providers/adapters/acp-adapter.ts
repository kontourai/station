import { ENGINE_APPROVAL_DECISIONS } from '@kontourai/station-contracts/provider';
import { ACP_RESUME_CONFIGURATION_CHANGED_CODE } from '@kontourai/station-contracts/provider-failure';
import {
  interpretAcpTurnStop,
  PROVIDER_TURN_TRIGGER,
  type ProviderRuntimeErrorEvent,
} from '@kontourai/station-contracts/runtime-events';
import {
  assertEngineAllowedByManagedPolicy,
  managedEngineLaunch,
  managedEnginePrerequisites,
} from '../../security/managed-engine-limits.js';
import type { ACPClientCallbacks } from '../../services/acp/acp-bridge-types.js';
import {
  ProviderRefusalError,
  providerFailure,
  providerFailureForCode,
} from '../provider-failure.js';
/**
 * AcpAdapter — ProviderAdapterShape implementation for ACP-connected agent
 * apps (e.g. Kiro), driven through the canonical adapter seam (ADR-0008).
 *
 * This file owns: connection resolution, lazy ACPProcess lifecycle per
 * threadId, client callback construction (reusing createACPBridgeClient's
 * fs/terminal/ext-* handlers, with a canonical `requestPermission`
 * override), turn start/complete/abort, and getCommands()/getPrerequisites()
 * aggregation. It does not translate events itself: native ACP events are
 * translated to CanonicalRuntimeEvent by the pure mapper in
 * acp-adapter-events.ts.
 *
 * Reused substrate (called, not rewritten): ACPProcess (spawn/initialize/
 * newSession/prompt/cancel/setMode/setConfigOption/extMethod/destroy),
 * createACPBridgeClient (fs/terminal/
 * ext-notification/ext-method handlers), ApprovalRegistry (satisfies
 * createACPBridgeClient's parameter type only), ACPConnectionConfig/ACPConfig.
 */

import crypto from 'node:crypto';
import { resolve } from 'node:path';
import {
  type ContentBlock,
  type McpServer,
  type PermissionOption,
  type PromptResponse,
  RequestError,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import {
  type EngineId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import {
  ACP_ENGINE_DURABILITY,
  ACP_MODEL_OVERRIDE_PER_TURN,
  type AcpApprovalControl,
  acpApprovalControl,
} from '@kontourai/station-contracts/engine-capability-matrix';
import type {
  EngineCommandOutcome,
  EngineCommandRoute,
} from '@kontourai/station-contracts/engine-commands';
import { ENGINE_CREDENTIAL_DEFAULT_PROFILE } from '@kontourai/station-contracts/engine-credential-provider';
import type {
  InputRequestContent,
  InputRequestForm,
  InputRequestUrl,
} from '@kontourai/station-contracts/input-request';
import type {
  CapabilityUndelivered,
  ResolvedAgentDefinition,
  StationConfinement,
} from '@kontourai/station-contracts/provider';
import {
  ACP_AGENT_PROJECTION_UNAPPLIED_CODE,
  ACP_APPROVAL_TAKEOVER_FAILED_CODE,
  ACP_SESSION_REWOUND_CODE,
  ACP_SESSION_REWOUND_LATE_CODE,
  ACP_SESSION_STARTED_FRESH_CODE,
  ENGINE_CREDENTIAL_PROFILE_UNSUPPORTED_CODE,
  ENGINE_SIGN_IN_REQUIRED_CODE,
  FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY,
  MODEL_NOT_ADVERTISED_CODE,
  MODEL_SELECTION_RECEIPT_METADATA_KEY,
  modelSelectionReceipt,
  PROVIDER_SESSION_START_FAILED_CODE,
  readApprovalMode,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  SESSION_REWIND_AFFECTED_PATHS_MAX,
  type SessionCapabilityDeliveryMetadata,
  type SessionLiveContinuity,
  type SessionRewindOutcome,
} from '@kontourai/station-contracts/provider';
import type { TenantExecutionContext } from '@kontourai/station-contracts/tenancy';
import type { Prerequisite, ToolDef } from '@kontourai/station-contracts/tool';
import { TURN_ENGINE_DISPLAY_NAME_METADATA_KEY } from '@kontourai/station-contracts/turn-provenance';
import { validateInputRequestContent } from '@kontourai/station-shared/input-request';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import {
  isOpenCodeEditShaped,
  toolRequestNeedsPerson,
} from '@kontourai/station-shared/tool-request-preview';
import { isDelegatedToolAllowed } from '../../runtime/agents/delegation.js';
import {
  delegatedApprovalDenial,
  type StagedPreToolPolicyEvaluator,
} from '../../runtime/agents/pre-tool-policy.js';
import {
  BUILTIN_STATION_DOCS_TOOL_SERVER_ID,
  isBuiltinStationDocs,
} from '../../runtime/bootstrap/station-control-runtime-env.js';
import { isAutoApprovedExternalTool } from '../../runtime/tools/tool-executor.js';
import type { InvocationContext } from '../../runtime/types.js';
import { createACPBridgeClient } from '../../services/acp/acp-bridge-client.js';
import type { ManagedTerminal } from '../../services/acp/acp-bridge-types.js';
import {
  registryLaunchEnvFor,
  resolveManagedRuntimeLaunch,
  stationOwnsEngineSignIn,
} from '../../services/acp/acp-engine-descriptors.js';
import {
  acpAdvertisedModelCatalog,
  findAcpModelConfigOption,
  parseAcpSessionModelState,
  resolveAcpEngineVariant,
} from '../../services/acp/acp-handshake-facts.js';
import {
  type AcpInboundExtensionHandler,
  type AcpInboundExtensionRefusalReason,
  AcpInboundExtensionRegistry,
  type AcpInboundExtensionRequestHandlerId,
  createAcpInboundExtensionRequestHandler,
  REVIEWED_INBOUND_EXTENSION_REQUESTS,
} from '../../services/acp/acp-inbound-extension-policy.js';
import { COLD_START_OPERATION_TIMEOUT_MS } from '../../services/acp/acp-probe.js';
import {
  ACPProcess,
  type ACPProcessOptions,
  type ACPSpawnedLaunch,
} from '../../services/acp/acp-process.js';
import type { AcpSessionTerminals } from '../../services/acp/acp-session-terminals.js';
import {
  AntigravityPromptFailure,
  antigravityPromptFailure,
} from '../../services/acp/antigravity-prompt-outcome.js';
import {
  clearEngineSignInRefusal,
  engineSignInStatus,
  engineStatusCheckable,
  isAcpAuthRequired,
  recordEngineSignInRefused,
  stderrSaysSignedOut,
} from '../../services/acp/engine-auth-status.js';
import { engineCredentialEnvFor } from '../../services/acp/engine-credentials.js';
import { prepareManagedAcpWorkspace } from '../../services/acp/managed-acp-workspace.js';
import {
  type OpenCodeApprovalFloor,
  withStationOpenCodeApprovalConfig,
} from '../../services/acp/opencode-approval-launch.js';
import {
  type OpenCodeAgentReader,
  openCodeAgentReader,
  verifyOpenCodeApprovalFloor,
} from '../../services/acp/opencode-approval-verify.js';
import {
  findOpenCodeProjectCode,
  openCodeEditNeedsPerson,
  openCodeProjectCodeRefusal,
} from '../../services/acp/opencode-project-config.js';
import {
  createStderrTail,
  engineFacingProbeMessage,
  STDERR_SETTLE_MS,
} from '../../services/acp/probe-messages.js';
import { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import { installEngineHostAuthResponders } from '../../services/engine-host-auth/responder.js';
import {
  commitEngineLaunch,
  engineSessionTmpDir,
  type LaunchedRoot,
  launchedRootOf,
  removeLaunchedRoot,
  stampLaunchExit,
} from '../../services/infra/session-tmpdir.js';
import {
  sharedUntrustedContentLedger,
  type UntrustedContentLedger,
  untrustedContentAncestry,
} from '../../services/plugins/untrusted-content-policy.js';
import {
  acpPersistenceTarget,
  untrustedPersistenceTarget,
} from '../../services/plugins/untrusted-persistence-protection.js';
import {
  acpPassthroughSessions,
  acpResumeSessions,
  agentCapabilityUndelivered,
  sessionCwdResolution,
} from '../../telemetry/metrics.js';
import { raceWithSignal } from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import { isRecord } from '../../utils/is-record.js';
import { expandTilde } from '../../utils/paths.js';
import type { BuiltinProviderAdapterMetadata } from '../adapter-shape.js';
import {
  ApprovalGovernanceRefusedError,
  AttachmentInputUnsupportedError,
  type ProviderRuntimeEvent as CanonicalRuntimeEvent,
  type ProviderAdapterShape,
  type ProviderSendTurnInput,
  type ProviderSession,
  ProviderSessionStartFailedError,
  type ProviderSessionStartInput,
  ProviderSessionStartingError,
  ProviderTurnEndedError,
  type ProviderTurnStartResult,
  SendTurnRefusedError,
  SessionRewindingError,
  SessionStartRefusedError,
} from '../adapter-shape.js';
import {
  augmentedSpawnEnv,
  buildCliRuntimePrerequisites,
  findCliBinaryAsync,
} from '../auth/cli-auth.js';
import {
  ACP_TRANSPORT_CLOSED_CODE,
  ACP_TRANSPORT_CLOSED_GUIDANCE,
  ACP_UNKNOWN_FAILURE_GUIDANCE,
} from '../delegated-runtime-failure.js';
import {
  effectiveModelMetadata,
  reportedModelMetadata,
} from '../llm/effective-model-metadata.js';
import {
  classifyProviderQuotaFailure,
  PROVIDER_PLAN_QUOTA_EXHAUSTED_CODE,
  PROVIDER_PLAN_QUOTA_MESSAGE,
  providerQuotaEventDetails,
} from '../provider-plan-quota.js';
import { AsyncEventQueue } from '../sessions/async-event-queue.js';
import {
  decodeChatAttachments,
  rejectFileAttachments,
} from '../sessions/chat-attachments.js';
import {
  type AcpExtensionErrorNotification,
  type AcpMapperContext,
  acpReportsPerTurnPromptUsage,
  mapAcpDecisionToApprovalStatus,
  mapAcpDecisionToOutcome,
  mapAcpExtensionNotification,
  mapAcpPromptUsage,
  mapAcpSessionUpdate,
  mapAcpStopReasonToTurnCompletion,
} from './acp-adapter-events.js';
import {
  kiroCustomAgentsMeta,
  kiroProjectedModeApplied,
} from './acp-agent-projection.js';
import {
  ACP_ENGINE_DECIDES_APPROVAL_MESSAGE,
  type AcpAppliedApprovalMode,
  acpAppliedApprovalMode,
  acpApprovalFloor,
  acpApprovalModeAllows,
  assertAcpStartConfinement,
  governedModeRefusal,
  isOpenCodeGovernedMode,
} from './acp-approval-mode.js';
import {
  type AcpSubagentWire,
  acpChildWorkNotReportedEvent,
  acpSubagentWires,
  settleAcpNestedSubagentsAtPromptEnd,
} from './acp-child-work.js';
import {
  acpCommandAnswer,
  acpCommandFailure,
  acpDeclaredCommands,
  resolveAcpCommandRoute,
} from './acp-command-routes.js';
import {
  type CursorRequestDecision,
  type CursorTodo,
  cursorPlanRejected,
  cursorPlanResponse,
  cursorQuestionResponse,
  cursorQuestionSkipped,
  cursorTodosToPlanEntries,
  readCursorAskQuestion,
  readCursorCreatePlan,
} from './acp-cursor-extensions.js';
import {
  type AcpInputDecision,
  type AcpInputRequestRead,
  CORE_ELICITATION_METHOD,
  elicitationReply,
  kiroUserInputReply,
  readCoreElicitation,
  readKiroMcpElicitation,
  readKiroOpenExternalUrl,
  readKiroUserInput,
} from './acp-input-requests.js';
import {
  isKiroWorkspaceRead,
  kiroPermissionRefusal,
  readKiroPermission,
} from './acp-kiro-permissions.js';
import {
  acpLaunchToolServerIds,
  acpLaunchToolServerResolver,
  acpStationControlAuthIsBounded,
  acpStationControlToolSelection,
} from './acp-launch-tool-servers.js';
import {
  type AcpToolServerSkip,
  type AcpToolServerSkipReason,
  resolveAcpPassthroughMcpServers,
} from './acp-mcp-passthrough.js';
import {
  acpReattachRefusalStartsNewSession,
  assertAcpReattachedRequestedSession,
} from './acp-reattach-identity.js';
import {
  acpRewindPointMatches,
  acpSessionContinuity,
  readAcpRewindAnswer,
  readAcpRewindConflicts,
  readAcpRewindPoints,
  readAcpUserMessageId,
  resolveAcpFork,
  resolveAcpMcpReconnect,
  resolveAcpRewind,
} from './acp-session-actions.js';
import {
  AcpSettingUnverifiedError,
  type AdvertisedAcpModeCatalog,
  advertisedAcpSessionModes,
  applyAcpEffort,
  applyAdvertisedAcpSessionMode,
  findAcpEffortConfigOption,
  isFullAccessAcpMode,
  permittedAcpSessionMode,
  requestedAcpEffort,
  requestedAcpSessionMode,
} from './acp-session-mode.js';
import {
  type AcpSteerActiveRunSource,
  acpSteerDeclined,
  acpSteerParams,
  isAcpInvalidParams,
  isAcpMethodNotFound,
  resolveAcpSteerChannel,
} from './acp-steer.js';
import { acpTerminalFactsHandler } from './acp-terminal-facts.js';
import {
  AcpToolUpdateGlobalBudget,
  AcpToolUpdateSupervisor,
  engineToolKind,
} from './acp-tool-update-supervisor.js';
import {
  assertExecutionOverrideDelivery,
  mergeCapabilityDeliveryMetadata,
} from './capability-delivery-metadata.js';
import {
  dispatchEngineCommand,
  type EngineCommandPort,
  readSlashCommandInvocation,
} from './engine-command-dispatch.js';
import { externalPreToolPolicyIdentity } from './external-pre-tool-policy-identity.js';
import {
  grokInputRequest,
  grokQuestionCancelled,
  grokQuestionResponse,
} from './harness-questions.js';
import {
  type OpenCodeVersion,
  openCodeAcpApprovalUnsupportedReason,
  openCodeServesNatively,
  openCodeVersionProbe,
} from './opencode-version-probe.js';

/** Matches the `any`-typed logger threaded through the existing ACP substrate (acp-manager.ts, acp-connection.ts, ACPProcessOptions.logger). */
type AcpLogger = any;

type AcpDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel';

/** Stable internal outcome for a user stop or adapter shutdown racing start. */
class AcpSessionStartCancelledError extends Error {
  constructor() {
    super('ACP session start was cancelled before it became ready.');
    this.name = 'AcpSessionStartCancelledError';
  }
}

const ACP_TOOL_SERVER_SKIP_REASON_MAP: Record<
  AcpToolServerSkipReason,
  CapabilityUndelivered['reason']
> = {
  'not-found': 'not-found',
  disabled: 'disabled',
  'requires-env-secrets': 'secret-boundary-env',
  'unsupported-transport': 'unsupported-transport',
  'binary-not-found': 'binary-not-found',
  // archive#1684: the ACP-only third state. NOT 'engine-unsupported' — that
  // one says the engine CLASS has no channel for this capability, which is
  // false here: the class has a reviewed mechanism, and this one connection's
  // live handshake is what withheld it.
  'engine-capability-absent': 'engine-capability-absent',
  'delivery-failed': 'delivery-failed',
};

function toCapabilityUndelivered(
  skip: AcpToolServerSkip,
): CapabilityUndelivered {
  return {
    capability: 'toolServers',
    id: skip.id,
    reason: ACP_TOOL_SERVER_SKIP_REASON_MAP[skip.reason],
    detail: skip.detail,
  };
}

/**
 * archive#895: an ACP session's resume cursor — the ACP-native session id
 * plus the Station connection id that owns it (mirrors codex's
 * `isResumeCursor` cursor-typing style). The connectionId lets recovery
 * re-resolve the connection when `startSession` input carries no
 * `metadata.connectionId` (orchestration-session-state.ts only persists
 * `resumeCursor`/`cwd`/`model`, not the full session-start metadata bag,
 * unless a `readSessionStartMetadata` callback is wired — see
 * orchestration-session-state.ts's recovery doc comment).
 */
export interface AcpResumeCursor {
  acpSessionId: string;
  connectionId: string;
  /**
   * archive#895: a short sha256 fingerprint of the
   * connection's execution identity at the moment this cursor was captured
   * (see `acpExecutionIdentity`/`acpConnectionFingerprint`). Why this is
   * load-bearing: `routes/connections/acp.ts`'s `PUT /connections/:id`
   * removes and re-adds a connection IN PLACE under the same `id` — so a
   * same-id match alone does not prove the process being resumed is the one
   * that produced this transcript; the id could now point at a different
   * command/args/cwd, or even a different CLI entirely.
   *
   * MANDATORY — no legacy-cursor exemption. `resumeCursor` is
   * caller-authorable through the authenticated orchestration API
   * (`routes/orchestration/orchestration.ts` accepts it verbatim), so an
   * "absent fingerprint ⇒ trust it" fallback is a client-craftable bypass
   * of this whole identity check, not a real legacy-data case: the ACP
   * adapter captured no resume cursors at all before this field was added
   * (archive#895), so no
   * genuinely-legacy fingerprint-less ACP cursor population exists.
   * `startReservedSession` rejects any resume cursor missing this field.
   */
  connectionFingerprint: string;
}

/**
 * A session-scoped frame that names another engine session than this one.
 * One process serves one Station session, but an engine may run a subagent
 * as a session of its own on the same connection and stream that child's
 * updates there too (Grok 1.0.77: the child's prompt arrives as a
 * `user_message_chunk` under the child's `sessionId`). The child's turn, text
 * and usage are not this session's; its lineage reaches Station through the
 * parent's child-work frames instead. Until the process has a session
 * (during `session/new`, or a `session/load` replaying history) nothing is
 * foreign: no child exists yet.
 */
function isForeignAcpSessionFrame(
  record: { process?: Pick<ACPProcess, 'sessionId'> },
  frameSessionId: unknown,
): boolean {
  if (typeof frameSessionId !== 'string') return false;
  // The record exists before its process does.
  const own = record.process?.sessionId ?? null;
  return own !== null && frameSessionId !== own;
}

/** Bound on the engine prompt ids a session remembers as already turned. */
const ACP_KNOWN_ENGINE_PROMPTS_MAX = 64;

function rememberEnginePrompt(
  record: Pick<AcpSessionRecord, 'knownEnginePromptIds'>,
  enginePromptId: string,
): void {
  const known = (record.knownEnginePromptIds ??= []);
  if (known.includes(enginePromptId)) return;
  known.push(enginePromptId);
  if (known.length > ACP_KNOWN_ENGINE_PROMPTS_MAX) known.shift();
}

/** `metadata.trigger` for a terminal that ends the open provider turn `turnId`. */
function providerTurnMetadata(
  record: Pick<AcpSessionRecord, 'providerTurn'>,
  turnId: string,
): { metadata?: { trigger: typeof PROVIDER_TURN_TRIGGER } } {
  return record.providerTurn?.turnId === turnId
    ? { metadata: { trigger: PROVIDER_TURN_TRIGGER } }
    : {};
}

/** Clears the open provider turn `turnId`, remembering its engine prompt. */
function forgetProviderTurn(
  record: Pick<AcpSessionRecord, 'providerTurn' | 'knownEnginePromptIds'>,
  turnId: string,
): void {
  if (record.providerTurn?.turnId !== turnId) return;
  rememberEnginePrompt(record, record.providerTurn.enginePromptId);
  record.providerTurn = undefined;
}

/** Bound on the engine's own failure detail quoted into a turn failure. */
const ACP_FAILURE_DETAIL_MAX_CHARS = 1000;

/**
 * A failed ACP request's text, with the engine's own detail when it put one
 * in the JSON-RPC error's `data`. Grok answers a failed prompt
 * `-32603 Internal error` and says why only in `data.message` ("API
 * error (status 400 Bad Request): ..."). An engine built on the ACP SDK
 * answers the same with a thrown error's text in `data.details`. The detail
 * is one line, redacted and bounded.
 */
function acpFailureMessage(error: unknown): string {
  const base = errorMessage(error);
  const data =
    error !== null && typeof error === 'object'
      ? (error as { data?: unknown }).data
      : undefined;
  const { message, details } =
    data !== null && typeof data === 'object'
      ? (data as { message?: unknown; details?: unknown })
      : {};
  const raw = typeof message === 'string' ? message : details;
  if (typeof raw !== 'string') return base;
  const detail = redactSecrets(raw.replace(/\s+/g, ' ').trim());
  if (!detail || base.includes(detail)) return base;
  const bounded =
    detail.length > ACP_FAILURE_DETAIL_MAX_CHARS
      ? `${detail.slice(0, ACP_FAILURE_DETAIL_MAX_CHARS - 1)}…`
      : detail;
  return `${base}: ${bounded}`;
}

export function isAcpResumeCursor(value: unknown): value is AcpResumeCursor {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AcpResumeCursor).acpSessionId === 'string' &&
    typeof (value as AcpResumeCursor).connectionId === 'string'
  );
}

/**
 * archive#895: the exact execution identity a
 * connection is spawned with — `command`/`args` from the connection config,
 * plus `effectiveCwd`, the SAME resolved value `startReservedSession` spawns
 * `ACPProcess` with (session cwd, connection cwd, or the managed session
 * workspace), not
 * `config.cwd` alone. Binding to `config.cwd` only was an earlier bug: two
 * sessions against a connection with an unset config `cwd` but different
 * caller-supplied workspaces (`input.cwd`) would hash identically and
 * silently share a fingerprint, defeating the whole check for exactly the
 * connections most likely to leave `cwd` unset.
 *
 * Deliberately a plain named-fields function, NOT `Pick<ACPConnectionConfig,
 * ...>`: a `Pick<>` would silently include (or, worse, silently keep
 * excluding) whatever fields a future `ACPConnectionConfig` change adds —
 * any future identity-bearing field (e.g. an `env` passthrough) must be
 * added to this parameter list and `AcpExecutionIdentity` DELIBERATELY, by
 * a human deciding it belongs in the resume identity, never by accident.
 */
interface AcpExecutionIdentity {
  command: string;
  args: string[];
  effectiveCwd: string;
}

export function acpExecutionIdentity(params: {
  command: string;
  args?: string[];
  effectiveCwd: string;
}): AcpExecutionIdentity {
  return {
    command: params.command,
    args: params.args ?? [],
    effectiveCwd: params.effectiveCwd,
  };
}

/**
 * Short (16 hex chars / 64 bits) sha256 of an `AcpExecutionIdentity` —
 * collision resistance for this identity-pinning use case doesn't need the
 * full digest, and it keeps persisted cursors compact.
 */
export function acpConnectionFingerprint(
  identity: AcpExecutionIdentity,
): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(identity))
    .digest('hex')
    .slice(0, 16);
}

/**
 * The directory a connection starts a session in when the session has none
 * of its own: its configured `cwd`, tilde-expanded and resolved, else none
 * (the adapter then prepares a Station-managed workspace). The one
 * derivation, shared by the spawn below and by the dispatch scope check
 * that must decide on the same directory before it (#2873).
 */
export function acpConnectionDefaultCwd(config: {
  cwd?: string;
}): string | undefined {
  return config.cwd ? resolve(expandTilde(config.cwd)) : undefined;
}

/** How long a passed start preflight stands for the start that follows. */
export const START_PREFLIGHT_REUSE_MS = 60_000;

/**
 * chat-host-images: whether an ACP engine process exiting on its own ends its
 * session's temp-root launch. Only the session's current process, while no
 * approval-floor relaunch is starting its replacement: that replacement shares
 * the folder and, until it is swapped in, `record.process` is still the old
 * process.
 */
export function acpEngineExitEndsLaunch(input: {
  current: boolean;
  record: { process?: unknown; relaunching?: boolean };
  engine: unknown;
}): boolean {
  return (
    input.current &&
    input.record.process === input.engine &&
    !input.record.relaunching
  );
}

export interface AcpAdapterOptions {
  /** An empty result clears the last failed chat start for this engine. */
  onChatStart?: (
    connectionId: string,
    failure?: { at: string; detail: string },
  ) => void;
  /**
   * The engine id this adapter's sessions and events carry. `acp` (the
   * default) for the registered ACP adapter; an engine that runs one of its
   * transports over ACP (OpenCode's fallback) holds an unregistered one
   * under its own id.
   */
  provider?: EngineId;
  /**
   * Which saved connections this adapter runs. Absent: every one
   * `getConnections` lists.
   */
  connectionFilter?: (config: ACPConnectionConfig) => boolean;
  /** #4828: where untrusted reads are looked up; the shared ledger by default. */
  untrustedContentLedger?: UntrustedContentLedger;
  getConnections: () => Promise<ACPConnectionConfig[]>;
  /**
   * How long a start waits for a model option sent after `session/new`.
   * Defaults to {@link ACP_MODEL_ADVERTISEMENT_WAIT_MS}.
   */
  modelAdvertisementWaitMs?: number;
  /**
   * #3290: how long a new engine process may take to start and resume the
   * session when the approval floor changes. Defaults to the cold-start
   * bound an engine probe allows (`COLD_START_OPERATION_TIMEOUT_MS`).
   */
  approvalRelaunchTimeoutMs?: number;
  /** Injectable clock for the start preflight's reuse window (#3290). */
  now?: () => number;
  /** #3924: tests replace the project scan (`opencode-project-config.ts`). */
  findOpenCodeProjectCode?: (cwd: string) => Promise<string[]>;
  /**
   * #3290: reads OpenCode's resolved agent rules (`opencode debug agent`);
   * tests replace it. Defaults to running the connection's command.
   */
  readOpenCodeAgents?: (input: {
    command: string;
    cwd: string;
    env: NodeJS.ProcessEnv;
  }) => OpenCodeAgentReader;
  /**
   * Reads which OpenCode a binary is (`opencode-version-probe.ts`); tests
   * replace it. Defaults to the shared cached `--version` probe.
   */
  probeOpenCodeVersion?: (
    binary: string,
  ) => Promise<OpenCodeVersion | undefined>;
  /** Overrides {@link DEFAULT_SEND_TURN_START_WAIT_MS} (tests). */
  sendTurnStartWaitMs?: number;
  /** Bound on a rewind's engine answer (default 30 s); a test seam. */
  rewindAnswerTimeoutMs?: number;
  /** Bound on a timed-out rewind's late answer (default 5 min); a test seam. */
  rewindLateAnswerTimeoutMs?: number;
  logger?: AcpLogger;
  processFactory?: (opts: ACPProcessOptions) => ACPProcess;
  /** Injectable Station home for private unbound-session workspaces. */
  managedWorkspaceHomeDir?: string;
  resolvePluginGateways?: import('../../services/plugins/plugin-tool-gateway.js').ResolvePluginGateways;
  /** Resolve Station's shared staged policy for a real resolved agent. */
  resolvePreToolPolicy?: (
    input: ProviderSessionStartInput,
  ) => Promise<StagedPreToolPolicyEvaluator | undefined>;
  /**
   * Resolve a Station tool-server id (`ToolDef.id`, kind 'mcp') to its
   * configured definition for MCP passthrough (docs/design/connections-onboarding.md
   * §5).
   *
   * Consulted for connections with a non-empty `provideToolServers`, AND —
   * as of archive#1547 AC5 — exactly once per session for
   * `station-docs`, whatever the connection opted into. The
   * off-by-default passthrough case therefore no longer means "never
   * called": Station grants the credential-free docs server on its own
   * account (see the grant block in `startSession`). Returning `null` for
   * that id is a supported outcome and simply means no documentation is
   * delivered.
   *
   * archive#1684 CORRECTS what this comment used to assert — that an ACP
   * engine "can never carry `station-control`". It can, when the connected
   * CLI advertises `mcpCapabilities.http` at `initialize`; see
   * `mintStationControlMcpAuth` below. The docs grant is unaffected and
   * still unconditional: a CLI that does NOT advertise it is exactly the
   * population the grant was written for, and a CLI that does gets both.
   *
   * Defaults to a no-op resolver (always `null`) so existing call sites and
   * tests that don't wire it keep passthrough off and receive no grant.
   */
  resolveToolServer?: (id: string) => Promise<ToolDef | null>;
  /**
   * archive#1684 (the ACP analog of codex-adapter.ts's option of the same
   * name): mint a per-session, station-control-scoped bearer token on the
   * 12-hour bounded default TTL (`DEFAULT_TTL_MS`, revoked eagerly on stop
   * and on a failed start) and return it together with the BARE
   * header-channel endpoint URL
   * (`buildStationControlMcpHeaderUrl` — no token in the query string; the
   * credential rides `Authorization: Bearer` instead).
   *
   * Called ONLY when BOTH hold: the session's resolved tool servers name
   * `station-control`, AND this session's own live `initialize` result
   * advertised `agentCapabilities.mcpCapabilities.http`. The second
   * condition is the whole reason the `acp` matrix cell carries
   * `basis: 'runtime_observation'` — the cell declares that a mechanism
   * exists, and this gate is what makes it true for one connection. A
   * missing closure degrades to not delivering the built-in server (with a
   * receipt), never to a thrown or blocked session start.
   */
  mintStationControlMcpAuth?: (
    threadId: string,
    tenantExecutionContext?: TenantExecutionContext,
    coordinatorGeneration?: number,
    /**
     * #6067: the only tools the credential may serve (the default
     * orchestration set). The closure answers with the list the credential
     * is actually held to; the adapter delivers nothing unless they match.
     */
    allowedTools?: readonly string[],
  ) =>
    | { url: string; token: string; allowedTools?: readonly string[] }
    | undefined;
  mintStationKnowledgeMcpAuth?: (
    threadId: string,
    tenantExecutionContext?: TenantExecutionContext,
    coordinatorGeneration?: number,
  ) => { url: string; token: string } | undefined;
  /** Best-effort cleanup counterpart to `mintStationControlMcpAuth` — called
   * on ordinary session stop and on a failed start. Never required; a
   * missing closure just means the token lives out its bounded TTL. */
  revokeStationControlMcpAuth?: (
    threadId: string,
    serverId?:
      | 'station-control'
      | 'station-knowledge'
      | 'coordinator-control'
      | 'coordinator-knowledge',
  ) => void;
  /**
   * #3994: the agent session's terminals as command terminal sessions,
   * confined to `cwd`. Undefined where the host has no terminal sessions;
   * its terminals are then plain child processes.
   */
  agentTerminals?: (input: {
    threadId: string;
    projectSlug?: string;
    cwd: string;
    /** #2497: the session's current confinement, read at each create. */
    confinement: () => StationConfinement | undefined;
  }) => AcpSessionTerminals | undefined;
}

/** Last-known slash command surfaced by a live ACP session (aggregated across sessions in `getCommands()` — see Risks: no per-connection threadId param on the shared shape). */
interface AcpSlashCommand {
  name: string;
  description: string;
  argumentHint?: string;
}

/**
 * A pending mid-turn `session/request_permission` call, keyed by requestId.
 * `resolve` is invoked by `respondToRequest` with the adapter-level decision;
 * the `requestPermission` handler built in this file awaits this and
 * maps the decision + `options` into the ACP `RequestPermissionOutcome` via
 * `mapAcpDecisionToOutcome` (acp-adapter-events.ts).
 */
interface AcpPendingRequest {
  resolve: (decision: AcpDecision, content?: InputRequestContent) => void;
  options: PermissionOption[];
  /**
   * The Station turn running when the engine opened it, or absent when none
   * was (an MCP sign-in link from a reconnect, an engine's own request
   * between turns). Prompt end settles only its own turn's requests.
   */
  openedInTurnId?: string;
  /**
   * #3390: the form a harness question opened (Cursor's
   * `cursor/ask_question`), answered with content, and the id of the
   * `request.opened` event an answer must name.
   */
  inputRequest?: InputRequestForm | InputRequestUrl;
  eventId?: string;
  /**
   * Tool-level session-grant identity (`params.toolCall.name`), stored so
   * `respondToRequest` can remember an `acceptForSession` grant. Absent
   * when the agent named no tool (nothing is granted or remembered).
   */
  toolName?: string;
  /**
   * #2933: the request is addressed to a person (`toolRequestNeedsPerson`:
   * a plan exit, or a tool named as a harness question). A session answer to
   * it is a one-call accept and mints no session grant, so a later plan exit
   * is still reviewed.
   */
  needsPerson?: true;
  /**
   * #3924: an edit on a Station-governed OpenCode session. A session answer
   * to it is sent to the engine as allow-once and kept as Station's own
   * edit grant: OpenCode's "always" covers every later edit (`always: ["*"]`),
   * which would let one reach an OpenCode configuration path unasked.
   */
  governedEdit?: true;
  /**
   * The request offered "Allow everything for this session": it is not
   * addressed to a person and has an allow-once option, so the answer can be
   * sent as allow-once. An `all` answer to any other request mints nothing.
   */
  allOffered?: true;
  /**
   * The stamped turn the request opened in, if any. Its `request.opened` and
   * every `request.resolved` for it name this turn and send, so the
   * execution coordinator owns them and the stall watch pauses while a
   * person decides.
   */
  origin?: AcpTurnOrigin;
}

type AcpTurnOrigin = {
  readonly turnId: string;
  readonly invocationId: string;
};

export interface AcpSessionRecord {
  session: ProviderSession;
  process: ACPProcess;
  connectionId: string;
  /**
   * The connection's configured name when this session started (the name the
   * chat header shows). Stamped on each turn so its provenance names the
   * engine instead of the generic `acp` provider.
   */
  connectionName?: string;
  /** The connection's display name: what copy calls this engine. */
  engineName: string;
  command: string;
  args?: string[];
  /**
   * Bumps on each `session/prompt` this Station turn owns. A
   * cancel+reprompt steer increments it so the cancelled prompt's settlement
   * cannot complete or fail the still-open turn.
   */
  promptEpoch: number;
  promptSettled?: Promise<void>;
  steering?: boolean;
  steerFallbackObserved?: boolean;
  /** Invalidation generation captured when this session start was accepted. */
  generation: number;
  /** A `session.started` receipt was published and needs a terminal peer. */
  startedPublished?: boolean;
  /**
   * Server-accepted launch facts retained solely to re-establish this ACP
   * session after the engine refuses its own credential-refresh callback.
   * This deliberately excludes `signal` (which may already be aborted) and
   * replaces `resumeCursor` with the cursor the first process actually
   * produced. It never contains an engine credential.
   */
  recoveryStart: Omit<
    ProviderSessionStartInput,
    'threadId' | 'resumeCursor' | 'signal'
  >;
  pendingRequests: Map<string, AcpPendingRequest>;
  /**
   * The active turn runs a routed engine command rather than a
   * `session/prompt`, so a prompt hand-off steer cannot take it over.
   */
  activeTurnRunsEngineCommand?: boolean;
  /**
   * Tool-level session grants from `acceptForSession` (mirrors
   * claude-adapter/station-agent-adapter `approvedTools`). The grant is
   * checked Station-side because an agent that only offers `allow_once`
   * degrades the `allow_always` wire preference to a one-call allow.
   * Dies with the session.
   */
  approvedTools: Set<string>;
  /**
   * The session-wide grant (`sessionGrantScope: 'all'`): every later request
   * a grant may answer, never one addressed to a person (`needsPerson`,
   * which includes the #3924 configuration-edit guard) nor one in a
   * delegated session that may not grant approvals. Checked Station-side
   * after authored policy, like the mode; dropped when the approval mode
   * changes.
   */
  allApproved?: boolean;
  preToolPolicy?: StagedPreToolPolicyEvaluator;
  staleToolPolicyTurnId?: string;
  delegation?: InvocationContext['delegation'];
  activeTurnId?: string;
  /**
   * The invocation Station assigned the send that opened `turnId`. Every
   * event of that turn carries it: the turn's boundary row retires only on
   * a terminal naming that invocation, and a row left behind reads as a
   * turn still running to everything that waits for the chat to idle. A
   * steer continues the turn, so it keeps the original send's invocation.
   */
  activeTurnOrigin?: AcpTurnOrigin;
  /**
   * The turn each open tool call started in, so its progress and terminal
   * name that turn even when they arrive after it ended.
   */
  toolCallOrigins?: Map<string, AcpTurnOrigin | null>;
  stopping?: boolean;
  /** At most one engine re-establishment is attempted for this session. */
  credentialRecoveryAttempted?: boolean;
  /**
   * #2497: the session's server-derived confinement (#2493) as it stands:
   * the start's, then each turn's. The engine's terminal commands run on the
   * host only while it is `host`.
   */
  executionConfinement: StationConfinement | undefined;
  currentModeId?: string;
  changingEngineMode?: boolean;
  /**
   * #3290: who decides which of this session's actions ask, from the
   * command it was launched with (`acpApprovalControl`).
   */
  approvalControl: AcpApprovalControl;
  /**
   * #3290: the approval mode a `station`-controlled session answers the
   * engine's permission requests with (`acp-approval-mode.ts`). Absent on an
   * `engine`-controlled session, which applies none.
   */
  approvalMode?: AcpAppliedApprovalMode;
  /**
   * #3290: the launch configuration the current engine process runs under;
   * absent when it runs on the engine's own configuration.
   */
  approvalFloor?: OpenCodeApprovalFloor;
  /**
   * #3924: a person allowed this session's edits (`acceptForSession` on a
   * governed edit). Answers later edits once each, never one that
   * `openCodeEditNeedsPerson` addresses to a person.
   */
  openCodeEditGrant?: boolean;
  /** #3290: launches a replacement process for this session on a floor. */
  relaunch?: (floor: OpenCodeApprovalFloor | undefined) => Promise<ACPProcess>;
  /**
   * chat-host-images: a relaunch is starting a replacement engine that
   * shares this launch's temp folder; the old process dying meanwhile must
   * not release it.
   */
  relaunching?: boolean;
  /** The current process exited while a relaunch was starting its replacement. */
  exitedDuringRelaunch?: boolean;
  /** chat-host-images: the temp-root launch this session committed. */
  hostImageLaunch?: LaunchedRoot;
  /** The MCP servers the session was established with, for a relaunch. */
  mcpServers?: McpServer[];
  /**
   * A turn the engine opened on its own (`PROVIDER_TURN_TRIGGER`), while it
   * runs: Station's turn id for it and the engine prompt it is.
   */
  providerTurn?: { turnId: string; enginePromptId: string };
  /**
   * Engine prompt ids that already had a turn: ones seen running while
   * Station's own send was the active turn, and provider turns that ended or
   * were stopped. Most recent last, bounded. Grok restates a running prompt,
   * so a late repeat of one never opens a provider turn.
   */
  knownEnginePromptIds?: string[];
  /**
   * The engine prompts Station last saw reported running (a Station turn's
   * or the engine's own), most recent last and bounded: a notice naming one
   * of them restates it and is not a prompt starting.
   */
  seenEnginePromptIds?: string[];
  /**
   * Recent readings of the engine's clock less Station's, from frames
   * stamped with the engine's own time (`_meta.agentTimestampMs`, Grok):
   * each is the stamp less when Station read the frame, so transit and
   * Station's own lag only ever lower it, and a replayed old frame lowers it
   * a lot. The largest is the best estimate. Most recent last, bounded.
   */
  engineClockSamples?: number[];
  /** Whether a frame naming another session was dropped (logged once). */
  droppedForeignFrame?: boolean;
  /** Drops `session/update` while a relaunch replays history (`session/load`). */
  suppressSessionUpdates?: boolean;
  configOptions?: unknown[];
  /** Last advertised ACP session-mode catalog (station#1945). */
  acpModeCatalog?: AdvertisedAcpModeCatalog;
  slashCommands?: AcpSlashCommand[];
  /**
   * Fix (external autoApprove parity): the resolved session agent
   * (session-agent-resolution.ts), carrying the authored
   * `tools.autoApprove` patterns Station's `requestPermission` override
   * checks BEFORE surfacing a request to Station's ApprovalRegistry —
   * mirrors Station-engine's `isAutoApproved` gate. `undefined` for
   * synthetic (`__acp:`) or agent-less sessions, matching every other
   * `ResolvedAgentDefinition` consumer in this file.
   */
  agent?: ResolvedAgentDefinition;
  /**
   * Credential-shaped inbound extension methods already surfaced to the user
   * on this session (see `publishCredentialRefusalWarning`). The observed
   * live traffic sends the same method twice before `initialize` is
   * answered, and one transcript warning per session per method is the
   * useful amount.
   */
  credentialRefusalsSurfaced?: Set<string>;
  /**
   * The engine's ids for each turn's prompts (`user_message_id_assigned`),
   * oldest first, at most {@link ACP_TURN_MESSAGES_MAX} turns: the points a
   * rewind or a native fork names. A steer that cancels and re-prompts gets a
   * second id in the same turn: `firstMessageId` is the turn's own prompt (a
   * rewind reverts from it), `lastMessageId` the latest (a fork keeps the
   * whole turn). Kept for this engine process only; a turn whose id was not
   * seen cannot be a target. The single ledger for these ids.
   */
  /**
   * Woken by every `config_option_update`: a start waiting for a model
   * option the engine sends after answering `session/new`.
   */
  configOptionWaiters?: Set<() => void>;
  /** The subagent wires the handshake identified (`acp-child-work.ts`). */
  acpSubagentWires?: ReadonlySet<AcpSubagentWire>;
  /** Where the engine names its running prompt, for a run steer (`acp-steer.ts`). */
  acpSteerActiveRunSource?: AcpSteerActiveRunSource;
  /** The running prompt the engine last named, if it names one. */
  acpActiveRunId?: string;
  /** An in-place rewind is waiting on the engine; no turn may start. */
  rewinding?: boolean;
  /** A rewind past its deadline is still with the engine; no rewind may start. */
  rewindPendingLate?: boolean;
  /** Sends still preparing their turn (mode, effort, a relaunch); no rewind may start. */
  sendsPreparing?: number;
  /** Turns this record has started, so a late rewind can tell one began since. */
  turnsStarted?: number;
  turnMessages?: Array<{
    turnId: string;
    firstMessageId: string;
    lastMessageId: string;
    /**
     * The start of the turn's prompt text, kept where the engine names its
     * rewind points by index (`prompt-index`), to check a point is this
     * turn before anything is rewound.
     */
    promptText?: string;
    /** When the engine reported starting the turn's prompt, in epoch ms. */
    startedAt?: number;
    /**
     * When the engine reported starting the next prompt it ran after this
     * one (a turn's or its own), in epoch ms. The engine runs one prompt at
     * a time, so this turn's rewind point was made before it.
     */
    nextStartedAt?: number;
  }>;
  /** The start of the running Station turn's prompt text (see `turnMessages`). */
  activePromptText?: string;
  /** Cursor's todo list as `cursor/create_plan`/`cursor/update_todos` left it. */
  cursorTodos?: CursorTodo[];
  /**
   * Extension notifications bound to `acp.turn-error-cause` (an exact,
   * evidenced tuple — see `src-shared/extension-notification-bindings.ts`)
   * received during the current turn window (archive#4084) — see
   * `AcpMapperState.turnErrorNotifications` in acp-adapter-events.ts (this
   * field's type; the mapper appends to it via `ctx.state`, structurally the
   * same object as this record). Reset to an empty array at the start of
   * every `sendTurn` and read (last entry) by its `.catch` handler to
   * enrich an otherwise-generic turn failure with the message the engine
   * also reported over a separate notification in that same window.
   */
  turnErrorNotifications?: AcpExtensionErrorNotification[];
  /**
   * TurnIds cancelled by `interruptTurn` whose `prompt()` has not yet
   * settled (archive#4084) — LEAK-CLEANUP mechanics
   * only; see `turnErrorNotificationsSuppressed` below for where the actual
   * suppression decision now lives and
   * `AcpMapperState.quarantinedTurnIds` in acp-adapter-events.ts for the
   * full rationale (this field's type; structurally the same object as
   * this record).
   */
  quarantinedTurnIds?: Set<string>;
  /**
   * Whether the CURRENT turn's entire error-cause retention window is
   * suppressed (archive#4084) — see
   * `AcpMapperState.turnErrorNotificationsSuppressed` in
   * acp-adapter-events.ts for the full rationale (this field's type;
   * structurally the same object as this record). Snapshotted once, at
   * `sendTurn` start, from whether `quarantinedTurnIds` was non-empty at
   * that moment; never re-derived afterward, so a later leak-cleanup
   * deletion from that live set cannot reopen this turn's window.
   */
  turnErrorNotificationsSuppressed?: boolean;
  /** Bounded per-session owner for ACP's redraw-style tool updates. */
  toolUpdateSupervisor: AcpToolUpdateSupervisor;
  /**
   * True while `session/resume` or `session/load` reattaches this record to
   * its native session. Replayed content is history Station already stored,
   * so it is not published; session-state updates (commands, mode, config,
   * usage) still apply. `sendTurn` waits for the start (`startSettled`).
   */
  reattaching?: boolean;
  /**
   * Settles (never rejects) when this record's `startSession` finishes,
   * successfully or not. The record is visible to `sendTurn` from before the
   * engine starts, so a send that arrives meanwhile waits on this instead of
   * racing the start. Absent once nothing is pending.
   */
  startSettled?: Promise<void>;
  /** Why this record's start failed, for a send that waited on it. */
  startFailure?: unknown;
  /** Sends waiting in `whenSessionReady`, woken when a Stop begins. */
  startWaiters?: Set<() => void>;
}

/**
 * How long a send waits for its session's engine start (for a restored ACP
 * session, the reattach) before refusing retryably. Short: the client keeps
 * the message queued and re-sends it.
 */
const DEFAULT_SEND_TURN_START_WAIT_MS = 15_000;

/** The first line of an error, bounded, for a user-facing refusal. */
function shortReason(error: unknown): string {
  const line = errorMessage(error).split('\n')[0]?.trim() || 'unknown error';
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/**
 * How this engine can reattach to a stored session: `session/resume` (no
 * history replay) when advertised, else `session/load`. Omitted and `null`
 * both mean `resume` is not advertised.
 */
function acpReattachMethod(
  initResult: ACPProcess['initResult'],
): 'resume' | 'load' | undefined {
  const capabilities = initResult?.agentCapabilities;
  if (capabilities?.sessionCapabilities?.resume != null) return 'resume';
  if (capabilities?.loadSession === true) return 'load';
  return undefined;
}

/**
 * The `session/update` kinds an ACP `session/load` replays as history
 * (ACP: the agent streams the entire conversation back before it answers
 * the load request).
 */
const ACP_HISTORY_REPLAY_UPDATES: ReadonlySet<string> = new Set([
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
]);

/**
 * The ACP engine's declared capabilities, exported because
 * `connection-inspector.ts` cannot reach this adapter's metadata: it filters
 * ACP out of its adapter loop and hand-builds the ACP `AgentConnectionView`
 * from live connection config instead. That hand-built view used to carry its
 * own capability literal, which had silently dropped `image-input` — so the
 * composer, which gives a connection's declared capabilities precedence,
 * refused every image on an engine whose adapter builds real image
 * `ContentBlock`s and whose server-side gate accepts them (archive#3344).
 * One array, both readers.
 */
export const ACP_ADAPTER_CAPABILITIES = [
  'agent-runtime',
  'image-input',
  'session-lifecycle',
  'tool-calls',
  'interrupt',
  'approvals',
  'acp',
] as const;

/**
 * archive#4075 stage 2 map correction (verified, not a gap): this adapter's
 * three `...input.metadata` spreads (`startSession`'s `recoveryStart` above,
 * the `session.started` publish, and `session.configured`'s publish) all
 * forward `input.metadata` — the `ProviderSessionStartInput.metadata` object
 * STATION ITSELF composed to start this session (which is where
 * `metadata.userId` already lives, per stage 1/2's principal work) — never a
 * value received FROM the ACP protocol. Nothing in this file reads a
 * protocol-inbound `userId`/actor field and writes it into an outbound
 * canonical event's `metadata`; ACP inbound has no vocabulary for one in the
 * first place (there is no `userId` anywhere in `session/update` or its
 * sibling notification shapes). So "ACP inbound cannot inject an actor" is
 * correct as stated, and durable per-turn attribution for an ACP-connected
 * agent works exactly like every other adapter: Station's own resolved
 * principal rides `metadata.userId` (via `input.metadata`, already spread
 * here) and the `ClientOriginTurnPropagation`-stamped `principal` field on
 * `turn.started`, both stamped by ORCHESTRATION before this adapter ever
 * sees the turn — this file needs no change to participate correctly.
 */
/**
 * How long a start waits for a model option the engine sends after answering
 * `session/new` (kiro-cli 3.3 loads its model list asynchronously), before
 * refusing a requested model as not advertised.
 */
const ACP_MODEL_ADVERTISEMENT_WAIT_MS = 5_000;

/** What a `session/new`, `session/resume` or `session/load` answer advertises. */
type AdvertisedSessionState = {
  configOptions?: unknown[];
  modes?: Parameters<typeof advertisedAcpSessionModes>[0]['modes'];
  models?: unknown;
};

/**
 * Adopt a session answer's mode catalog by the one rule every way of opening
 * a session uses, and read its models. A catalog with no modes leaves the
 * session's current mode as it was. `configOptions` is the caller's to set:
 * a fresh session replaces it, a reattach keeps it when the answer has none.
 */
function adoptAdvertisedSessionState(
  record: Pick<AcpSessionRecord, 'acpModeCatalog' | 'currentModeId'>,
  answer: AdvertisedSessionState,
): {
  modeCatalog: AdvertisedAcpModeCatalog;
  sessionModels: ReturnType<typeof parseAcpSessionModelState>;
  currentModelId?: string;
} {
  const modeCatalog = advertisedAcpSessionModes({
    configOptions: answer.configOptions,
    modes: answer.modes,
  });
  record.acpModeCatalog = modeCatalog;
  if (modeCatalog.modes.length > 0) {
    record.currentModeId = modeCatalog.currentModeId;
  }
  const sessionModels = parseAcpSessionModelState(answer.models);
  return {
    modeCatalog,
    sessionModels,
    currentModelId: acpAdvertisedModelCatalog(
      answer.configOptions,
      sessionModels.kind === 'listed' ? sessionModels.state : undefined,
    ).currentModelId,
  };
}

/**
 * After a reattach, apply the start's explicit model, mode and effort where
 * the resumed session differs from them (`applyAcpEffort` skips an effort
 * already current). A model, mode or effort the session does not advertise is
 * skipped; an engine that answers a set with another value than asked still
 * fails, as at a fresh start.
 */
async function reapplyRequestedSessionState(input: {
  process: ACPProcess;
  record: Pick<
    AcpSessionRecord,
    'configOptions' | 'acpModeCatalog' | 'currentModeId'
  >;
  sessionModels: { availableModels: Array<{ modelId: string }> } | undefined;
  reportedModel: string | undefined;
  requestedModel: string | undefined;
  requestedMode: string | undefined;
  requestedEffort: string | undefined;
  connectionId: string;
  logger: AcpLogger;
}): Promise<{
  reportedModel: string | undefined;
  modelSelection?: ReturnType<typeof modelSelectionReceipt>;
}> {
  const { record, requestedModel } = input;
  let reportedModel = input.reportedModel;
  let modelSelection: ReturnType<typeof modelSelectionReceipt> | undefined;
  // Mode first, as a fresh start does: a mode can carry its own model.
  const catalog = record.acpModeCatalog;
  if (
    input.requestedMode &&
    catalog &&
    input.requestedMode !== record.currentModeId &&
    catalog.modes.some((mode) => mode.id === input.requestedMode)
  ) {
    const appliedMode = await applyAdvertisedAcpSessionMode(
      input.process,
      { ...catalog, currentModeId: record.currentModeId },
      input.requestedMode,
      input.connectionId,
    );
    record.currentModeId = appliedMode.currentModeId;
    record.acpModeCatalog = {
      ...catalog,
      currentModeId: appliedMode.currentModeId,
    };
    if (appliedMode.configOptions)
      record.configOptions = appliedMode.configOptions;
  }
  // A model or effort the resumed session will not take leaves the reopen
  // on what the engine reports (`reportedModel`), logged: the conversation
  // opened before this reapply existed, and must not stop opening because of
  // it. A mode that fails is refused above, as on a fresh start, since a
  // governed session's mode is a boundary, not a preference.
  try {
    if (requestedModel && requestedModel !== reportedModel) {
      const modelOption = findAcpModelConfigOption(record.configOptions);
      if (
        modelOption?.options.some((option) => option.value === requestedModel)
      ) {
        const response = await input.process.setConfigOption(
          modelOption.id,
          requestedModel,
        );
        const applied = findAcpModelConfigOption(
          (response as { configOptions?: unknown } | null)?.configOptions,
        );
        if (
          applied?.id !== modelOption.id ||
          applied.currentValue !== requestedModel
        ) {
          throw new AcpSettingUnverifiedError(
            `ACP model application unverified: connection '${input.connectionId}' reported '${applied?.currentValue ?? 'no current value'}' after '${requestedModel}' was requested.`,
          );
        }
        record.configOptions = (
          response as { configOptions: unknown[] }
        ).configOptions;
        reportedModel = requestedModel;
        modelSelection = modelSelectionReceipt(requestedModel, requestedModel);
      } else if (
        !modelOption &&
        input.sessionModels?.availableModels.some(
          (model) => model.modelId === requestedModel,
        )
      ) {
        await input.process.setModel(requestedModel);
        reportedModel = requestedModel;
        modelSelection = modelSelectionReceipt(requestedModel, requestedModel);
      }
    }
    const effortOption = findAcpEffortConfigOption(record.configOptions);
    // An option that lists no values takes any (as `applyAcpEffort` does).
    if (
      input.requestedEffort &&
      effortOption &&
      (effortOption.values.length === 0 ||
        effortOption.values.includes(input.requestedEffort))
    ) {
      const applied = await applyAcpEffort(
        input.process,
        record.configOptions,
        input.requestedEffort,
        input.connectionId,
      );
      if (applied.configOptions) record.configOptions = applied.configOptions;
    }
  } catch (error) {
    // Only the engine's refusal keeps the reopen: an answered JSON-RPC error
    // (it carries a numeric `code`) or a setting it would not confirm. A
    // closed connection or an exited engine fails the start, as any start
    // whose engine is gone does.
    const answered =
      typeof (error as { code?: unknown } | null)?.code === 'number';
    if (!answered && !(error instanceof AcpSettingUnverifiedError)) throw error;
    input.logger.warn?.(
      `ACP connection '${input.connectionId}': a reopened session kept the engine's model or effort; reapplying the requested one failed.`,
      error instanceof Error ? error.message : error,
    );
  }
  return {
    reportedModel,
    ...(modelSelection ? { modelSelection } : {}),
  };
}

/** `options` with `option` in place of the entry of the same id, or added. */
function mergeAcpConfigOption(
  options: unknown,
  option: { id: string },
): unknown[] {
  const list = Array.isArray(options) ? options : [];
  const at = list.findIndex(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as { id?: unknown }).id === option.id,
  );
  return at < 0
    ? [...list, option]
    : list.map((entry, index) => (index === at ? option : entry));
}

/** Turns whose engine prompt ids one ACP session keeps for rewind and fork. */
export const ACP_TURN_MESSAGES_MAX = 500;
/** How much of a turn's prompt text the ledger keeps to check a rewind point. */
const ACP_TURN_PROMPT_TEXT_MAX = 1024;
/**
 * How late Station may read an engine prompt's first notice. A prompt's
 * window starts and ends this much before the notices that bound it, so the
 * windows of consecutive prompts still tile time and a point lands in only
 * one (live, on one host, a point came 10-22 ms after its notice).
 */
const ACP_REWIND_NOTICE_LAG_MS = 250;
/**
 * How far the engine's clock may be from Station's before its rewind points'
 * times cannot be read against Station's notices.
 */
const ACP_ENGINE_CLOCK_MAX_OFFSET_MS = 500;

/** Recent engine prompt ids remembered to tell a restated notice from a new one. */
const ACP_SEEN_ENGINE_PROMPTS_MAX = 64;

/** Clock readings a session keeps; the largest of them is the estimate. */
const ACP_ENGINE_CLOCK_SAMPLES_MAX = 32;

/** Remember how far the engine's clock is from Station's, when a frame says. */
function noteEngineClock(
  record: Pick<AcpSessionRecord, 'engineClockSamples'>,
  params: unknown,
): void {
  const meta = isRecord(params) ? params._meta : undefined;
  const stamped = isRecord(meta) ? meta.agentTimestampMs : undefined;
  if (typeof stamped !== 'number' || !Number.isFinite(stamped)) return;
  const samples = (record.engineClockSamples ??= []);
  samples.push(stamped - Date.now());
  if (samples.length > ACP_ENGINE_CLOCK_SAMPLES_MAX) samples.shift();
}

/** The engine's clock less Station's, as best the stamped frames say. */
function engineClockOffset(
  record: Pick<AcpSessionRecord, 'engineClockSamples'>,
): number | undefined {
  const samples = record.engineClockSamples;
  return samples?.length ? Math.max(...samples) : undefined;
}

/**
 * For a managed-runtime connection, the installed runtime readiness should
 * run (`null` when it is not installed or cannot launch); undefined for any
 * other connection.
 */
function managedRuntimeReadiness(config: {
  command: string;
  args?: readonly string[];
}): { runtime: string | null } | undefined {
  try {
    const launch = resolveManagedRuntimeLaunch(config);
    return launch ? { runtime: launch.command } : undefined;
  } catch {
    return { runtime: null };
  }
}

/**
 * How long a rewind waits for the engine's answer before it is reported
 * failed and the session takes turns again (the live revert answered in well
 * under a second; this is the bound, not the expectation).
 */
const ACP_REWIND_ANSWER_TIMEOUT_MS = 30_000;
/** How long a rejected request waits to learn whether its process ended. */
const ACP_PROCESS_EXIT_GRACE_MS = 2_000;

/** Whether `process` has ended, or ends within `graceMs`. */
function acpProcessEndsSoon(
  process: ACPProcess,
  graceMs: number,
): Promise<boolean> {
  if (!process.isAlive) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      process.off('exit', onExit);
      resolve(!process.isAlive);
    }, graceMs);
    process.once('exit', onExit);
  });
}

/** How long a timed-out rewind's answer is still waited for (5 min). */
const ACP_REWIND_LATE_ANSWER_TIMEOUT_MS = 5 * 60_000;
const ACP_REWIND_TIMED_OUT = Symbol('acp-rewind-timed-out');

/**
 * Whether this start carries instructions that ride the first turn (the
 * Agent's prompt or Station's instructions on the first-turn channel), which
 * orchestration sends again after a fresh start.
 */
function startHasFirstTurnInstructions(
  metadata: Record<string, unknown> | undefined,
): boolean {
  const report = metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
    | {
        systemPrompt?: { channel?: unknown; firstTurnInstructions?: unknown };
        stationInstructions?: { channel?: unknown; firstTurnText?: unknown };
      }
    | undefined;
  const text = (value: unknown) =>
    typeof value === 'string' && value.trim().length > 0;
  return (
    (report?.systemPrompt?.channel === 'first-turn' &&
      text(report.systemPrompt.firstTurnInstructions)) ||
    (report?.stationInstructions?.channel === 'first-turn' &&
      text(report.stationInstructions.firstTurnText))
  );
}

/**
 * Fails a reattach the engine answered with another session
 * (`acp-reattach-identity.ts`), counted on every reattach path.
 */
function assertReattachedSession(
  connectionId: string,
  handshake: Parameters<typeof assertAcpReattachedRequestedSession>[0],
  requestedSessionId: string,
  answer: unknown,
): void {
  try {
    assertAcpReattachedRequestedSession(handshake, requestedSessionId, answer);
  } catch (error) {
    acpResumeSessions.add(1, { connectionId, outcome: 'other-session' });
    throw error;
  }
}

export class AcpAdapter implements ProviderAdapterShape {
  readonly provider: EngineId;
  readonly metadata = {
    approvalDecisions: ENGINE_APPROVAL_DECISIONS.acp,
    // #2880: the protocol has no acknowledgement of a decision; delivery is
    // not reported.
    approvalAcknowledgement: 'none' as const,
    // `sessionGrantScope: 'all'`: the session-wide grant (`allApproved`).
    sessionGrantScopes: ['all'] as const,
    displayName: 'Custom engine',
    description:
      'Custom engine connections launched from a configured command (e.g. Kiro), driven through the canonical ACP adapter seam.',
    capabilities: [...ACP_ADAPTER_CAPABILITIES],
    // ACP's `loadSession` is negotiated per connected CLI. A global adapter
    // declaration would overstate arbitrary/older connections; the inspector
    // must project an observed connection-specific capability instead.
    durability: ACP_ENGINE_DURABILITY,
    continuity: { resume: 'none', fork: 'none', rewind: 'none' },
    builtin: true,
    engineId: engineId('acp'),
    privateMemoryFirstTurn: true as const,
    // A fresh ACP session can advertise a model config option and confirm an
    // applied value through session/set_config_option, or list `models` and
    // accept session/set_model (#352). Resume and per-turn lack the fresh
    // session evidence either fail-closed path requires.
    modelLaunch: {
      defaultAtStart: 'engine-selected',
      omissionAtResume: 'engine-selected',
      omissionPerTurn: 'engine-selected',
      overrideAtStart: true,
      overrideAtResume: false,
      overridePerTurn: ACP_MODEL_OVERRIDE_PER_TURN,
    },
  } as const satisfies BuiltinProviderAdapterMetadata;

  private readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  private readonly sessions = new Map<string, AcpSessionRecord>();
  private readonly startingSessionThreads = new Set<string>();
  private readonly startingSessionTasks = new Map<
    string,
    Promise<ProviderSession>
  >();
  private readonly recoveryTasks = new Map<string, Promise<void>>();
  private readonly sessionStopGenerations = new Map<string, number>();
  private readonly toolUpdateBudget = new AcpToolUpdateGlobalBudget();
  private shuttingDown = false;

  private readonly approvalRelaunchTimeoutMs: number;
  private readonly now: () => number;
  /** #3290: governance checks `preflightStart` passed, by thread. */
  private readonly startPreflights = new Map<
    string,
    { command: string; cwd: string; floor: OpenCodeApprovalFloor; at: number }
  >();

  constructor(private readonly options: AcpAdapterOptions) {
    this.provider = options.provider ?? 'acp';
    this.now = options.now ?? Date.now;
    this.approvalRelaunchTimeoutMs =
      options.approvalRelaunchTimeoutMs ?? COLD_START_OPERATION_TIMEOUT_MS;
  }

  private async connections(): Promise<ACPConnectionConfig[]> {
    const all = await this.options.getConnections();
    const filter = this.options.connectionFilter;
    return filter ? all.filter(filter) : all;
  }

  private async resolvePreToolPolicy(
    input: ProviderSessionStartInput,
  ): Promise<StagedPreToolPolicyEvaluator | undefined> {
    if (!input.agent || !this.options.resolvePreToolPolicy) return undefined;
    try {
      return await this.options.resolvePreToolPolicy(input);
    } catch (error) {
      const reason = `Station pre-tool policy could not be prepared; tool execution was denied: ${errorMessage(error)}`;
      return async () => ({
        behavior: 'deny',
        denial: { allowed: false, reason },
      });
    }
  }

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    assertAcpStartConfinement(input);
    if (this.shuttingDown) {
      throw new Error(
        'ACP adapter is shutting down and cannot start a session.',
      );
    }
    if (
      this.sessions.has(input.threadId) ||
      this.startingSessionThreads.has(input.threadId)
    ) {
      throw new Error(`ACP session already exists: ${input.threadId}`);
    }
    this.startingSessionThreads.add(input.threadId);
    const generation = this.sessionStopGenerations.get(input.threadId) ?? 0;
    const start = this.startReservedSession(input, { generation });
    this.startingSessionTasks.set(input.threadId, start);
    try {
      return await start;
    } finally {
      this.startingSessionThreads.delete(input.threadId);
      if (this.startingSessionTasks.get(input.threadId) === start) {
        this.startingSessionTasks.delete(input.threadId);
      }
      this.maybeForgetGeneration(input.threadId);
    }
  }

  /**
   * #3290: Station governs only build and plan, and only once OpenCode itself
   * resolves Station's rules for them. Otherwise the chat is not started
   * under a mode nothing would apply.
   */
  private async assertStartGovernable(
    input: ProviderSessionStartInput,
    command: string,
    cwd: string,
    floor: OpenCodeApprovalFloor,
  ): Promise<void> {
    const startMode = requestedAcpSessionMode(input.modelOptions);
    if (startMode && !isOpenCodeGovernedMode(startMode)) {
      throw new ApprovalGovernanceRefusedError(governedModeRefusal(startMode));
    }
    const verified = await this.verifyApprovalFloor(command, cwd, floor);
    if (!verified.ok) {
      throw new ApprovalGovernanceRefusedError(
        `Station can't apply its approval mode to OpenCode, so the chat was not started: ${verified.reason}.`,
      );
    }
  }

  /**
   * #3290: the governance check of a start, run by the orchestrator before
   * it claims the start boundary, so a refusal is definitive. The result is
   * kept briefly for the start that follows.
   */
  async preflightStart(input: ProviderSessionStartInput): Promise<void> {
    assertAcpStartConfinement(input);
    // The same connection the start resolves, a resumed one included.
    const connectionId =
      typeof input.metadata?.connectionId === 'string'
        ? input.metadata.connectionId
        : isAcpResumeCursor(input.resumeCursor)
          ? input.resumeCursor.connectionId
          : undefined;
    const config = (await this.connections()).find(
      (candidate) => candidate.id === connectionId,
    );
    // #4520: before the start boundary is claimed, so the refusal is
    // definitive (see startSession for the same check on a direct start).
    if (config) assertEngineAllowedByManagedPolicy('acp', config);
    if (!config || acpApprovalControl(config.command) !== 'station') return;
    const floor = acpApprovalFloor(
      acpAppliedApprovalMode(
        readApprovalMode(input.modelOptions),
        input.confinement,
      ),
    );
    if (!floor) return;
    const cwd =
      input.cwd ||
      acpConnectionDefaultCwd(config) ||
      (await prepareManagedAcpWorkspace(
        { kind: 'session', connectionId: config.id, threadId: input.threadId },
        this.options.managedWorkspaceHomeDir,
      ));
    await this.assertStartGovernable(input, config.command, cwd, floor);
    this.startPreflights.set(input.threadId, {
      command: config.command,
      cwd,
      floor,
      at: this.now(),
    });
  }

  private async startReservedSession(
    input: ProviderSessionStartInput,
    options?: { credentialRecoveryAttempted?: boolean; generation?: number },
  ): Promise<ProviderSession> {
    // archive#895: fail-closed on a MALFORMED
    // resume cursor. A present-but-invalid-shape resumeCursor (e.g. a
    // caller-crafted `{}` through the authenticated orchestration API, or a
    // corrupted persisted record) must never silently fall through to the
    // fresh session/new branch below just because `isAcpResumeCursor`
    // returns false — that would show the user a brand-new native session
    // while Station's own transcript implies a resumed one. Only a fully
    // ABSENT cursor (undefined/null) selects the fresh-session path. Placed
    // before connection resolution and any process construction.
    if (
      input.resumeCursor !== undefined &&
      input.resumeCursor !== null &&
      !isAcpResumeCursor(input.resumeCursor)
    ) {
      throw new Error(
        "This conversation's resume record is malformed and cannot be resumed.",
      );
    }

    // archive#895: fall back to the resume cursor's connectionId when
    // startSession input carries no metadata.connectionId — the recovery
    // path (orchestration-session-state.ts) may not have persisted metadata
    // for older sessions, but the resumeCursor is always persisted.
    const connectionId =
      typeof input.metadata?.connectionId === 'string'
        ? input.metadata.connectionId
        : isAcpResumeCursor(input.resumeCursor)
          ? input.resumeCursor.connectionId
          : undefined;
    const connections = await this.connections();
    const config = connections.find(
      (candidate) => candidate.id === connectionId,
    );
    if (!config) {
      throw new Error(
        `Unknown ACP connection: ${connectionId ?? '(none provided)'}`,
      );
    }
    // #4520: a connection added from the public ACP registry does not run
    // when the managed policy sets `limits.engines.acpRegistryAgents: false`.
    assertEngineAllowedByManagedPolicy('acp', config);
    // Station keeps one engine sign-in per connection it signs in itself,
    // under the default profile: sign-in, status and the probe all use it.
    // Another profile is refused here, before anything is launched, rather
    // than answered with the default profile's token.
    if (
      input.credentialProfileRef &&
      input.credentialProfileRef !== ENGINE_CREDENTIAL_DEFAULT_PROFILE &&
      stationOwnsEngineSignIn(config)
    ) {
      throw new SessionStartRefusedError(
        `${config.name.trim() || config.id} signs in through Station with one sign-in per connection, so it cannot use credential profile '${input.credentialProfileRef}'. Start it without a credential profile, or add another connection for a second sign-in.`,
        ENGINE_CREDENTIAL_PROFILE_UNSUPPORTED_CODE,
      );
    }
    // #3290: an engine that decides which of its actions ask is not started
    // with an approval mode it would never apply. The server sends a mode
    // only to a `station` connection, so this refuses a caller-carried one.
    const approvalControl = acpApprovalControl(config.command);
    const requestedApprovalMode = readApprovalMode(input.modelOptions);
    if (approvalControl === 'engine' && requestedApprovalMode) {
      throw new Error(ACP_ENGINE_DECIDES_APPROVAL_MESSAGE);
    }

    // archive#1011: the SESSION's cwd wins over the connection's configured
    // default. `config.cwd` is a fallback for a connection used without a
    // workspace; taking it first meant a chat bound to a project launched the
    // CLI in the connection's directory instead — the same class of silent
    // wrong-directory bug the orchestration layer resolves for every engine.
    //
    // archive#1403: the LAST resort is a private Station-managed workspace, never
    // HOME or process.cwd(). Workspace-indexing ACP CLIs recursively scan
    // their launch directory, so HOME traversed protected macOS roots and
    // triggered recurring TCC prompts. Resolution stays here because only
    // the adapter can see `config.cwd`; preparation fails closed and the
    // deterministic connection/thread identity survives resume and restart.
    // `||`, not `??`: an empty string is falsy but not nullish, and Node's
    // `spawn` treats `cwd: ''` as "inherit the parent's" — an exact synonym for
    // the bug this chain closes. Not hypothetical: the Connections form
    // initialises Working Directory to `''` and always sends the field, and the
    // route schema is `cwd: z.string().optional()` with no `.min(1)`, so a user
    // who leaves that box alone persists `cwd: ""`. With `??` that empty string
    // won the chain and the CLI landed in Station's install directory.
    //
    // `config.cwd` is also the one leg that never passed through `expandTilde`.
    // Station stores working directories with a literal `~` and this field is
    // free text, so `~/x` reached `spawn` as a RELATIVE path: ENOENT, thrown as
    // an uncaught exception that took the whole server down on the connection
    // probe — and the message named the command, not the cwd.
    //
    // Expansion only. An existence check was tried and backed out here: a
    // directory that does not exist yet is not obviously an error, and silently
    // relocating to $HOME is the same class of lie archive#1087 removed.
    //
    // archive#1089: the crash that paragraph deferred ("tracked separately") had
    // no issue behind it and is now closed at the right layer — `ACPProcess`
    // listens for the child's `'error'` event, so a working directory that does
    // not exist fails THIS session with `Cannot start '<command>': its working
    // directory does not exist: <path>` instead of reaching the process-level
    // uncaughtException handler and taking the whole server down. Nothing is
    // relocated, and the message names the directory rather than the command.
    // Keeping the check there rather than duplicating it here covers the probe
    // path (acp-probe.ts) with the same mechanism.
    // `resolve` as well as `expandTilde` — see probeCwd(). A relative
    // `config.cwd` otherwise resolves against Station's own directory at spawn
    // time and is handed to `session/new` as a string the agent reads
    // differently.
    const connectionCwd = acpConnectionDefaultCwd(config);
    const cwd =
      input.cwd ||
      connectionCwd ||
      (await prepareManagedAcpWorkspace(
        {
          kind: 'session',
          connectionId: config.id,
          threadId: input.threadId,
        },
        this.options.managedWorkspaceHomeDir,
      ));

    // archive#1023: the orchestration resolver records every other engine's
    // session-cwd outcome but can only report `acp_connection_default` for
    // this one, because the connection-level fallback lives here. Record the
    // outcome the resolver could not see, on the same instrument, so the ACP
    // path is observable rather than the one silent branch left.
    sessionCwdResolution.add(1, {
      provider: 'acp',
      // Derived from the SAME expressions the chain uses, including the
      // expanded connection cwd rather than its raw configured value.
      source: input.cwd ? 'explicit' : connectionCwd ? 'connection' : 'none',
      outcome: input.cwd
        ? 'resolved'
        : connectionCwd
          ? 'connection_default'
          : 'managed_workspace',
      reason: input.cwd
        ? 'session_bound'
        : connectionCwd
          ? 'acp_connection_default'
          : 'acp_without_connection_directory',
    });

    // archive#895: resume-time identity binding — all
    // three checks are resume-only (a fresh session/new never carries a
    // resumeCursor) and run BEFORE any process is spawned, so a stale,
    // mismatched, or identity-less resume never pays the cost of starting a
    // CLI it's about to reject.
    if (isAcpResumeCursor(input.resumeCursor)) {
      if (
        typeof input.metadata?.connectionId === 'string' &&
        input.metadata.connectionId !== input.resumeCursor.connectionId
      ) {
        throw new Error(
          `ACP resume connection mismatch: session metadata names connection '${input.metadata.connectionId}' but the resume cursor was captured under connection '${input.resumeCursor.connectionId}'.`,
        );
      }
      // NO legacy-cursor exemption — see
      // AcpResumeCursor.connectionFingerprint's doc comment. `resumeCursor`
      // is caller-authorable through the authenticated orchestration API,
      // so tolerating an absent fingerprint would let a client-crafted
      // cursor bypass identity binding entirely.
      if (!input.resumeCursor.connectionFingerprint) {
        throw new Error(
          "This conversation's resume record is missing its connection identity and cannot be resumed.",
        );
      }
      // `effectiveCwd` must be the SAME resolved
      // `cwd` the process is actually spawned with (below), not
      // `config.cwd` alone — otherwise two sessions against a connection
      // with an unset config cwd but different caller-supplied workspaces
      // would hash identically and silently share a fingerprint.
      const currentFingerprint = acpConnectionFingerprint(
        acpExecutionIdentity({
          command: config.command,
          args: config.args,
          effectiveCwd: cwd,
        }),
      );
      if (currentFingerprint !== input.resumeCursor.connectionFingerprint) {
        throw new SessionStartRefusedError(
          'This conversation was started under a different engine connection configuration. Open Reset agent context and choose Continue with chat history to start a new Session in this conversation.',
          ACP_RESUME_CONFIGURATION_CHANGED_CODE,
        );
      }
    }

    // #3290: nothing requested leaves OpenCode on its own configuration; a
    // mode puts it on Station's floor for that mode.
    const startApprovalMode =
      approvalControl === 'engine'
        ? undefined
        : acpAppliedApprovalMode(requestedApprovalMode, input.confinement);
    const startApprovalFloor =
      approvalControl === 'station'
        ? acpApprovalFloor(startApprovalMode)
        : undefined;
    if (startApprovalFloor) {
      const preflight = this.startPreflights.get(input.threadId);
      this.startPreflights.delete(input.threadId);
      // A preflight this start already passed (moments ago, same command,
      // directory and floor) is not repeated; anything else is checked here.
      if (
        !preflight ||
        preflight.command !== config.command ||
        preflight.cwd !== cwd ||
        preflight.floor !== startApprovalFloor ||
        this.now() - preflight.at > START_PREFLIGHT_REUSE_MS
      ) {
        await this.assertStartGovernable(
          input,
          config.command,
          cwd,
          startApprovalFloor,
        );
      } else {
        // #3924: the rule read is reused; the project scan is not, since
        // code could have been added since the preflight.
        const refusal = await this.projectCodeRefusal(cwd, startApprovalFloor);
        if (refusal) {
          throw new ApprovalGovernanceRefusedError(
            `Station can't apply its approval mode to OpenCode, so the chat was not started: ${refusal}.`,
          );
        }
      }
    }
    const preToolPolicy = await this.resolvePreToolPolicy(input);
    const createdAt = new Date().toISOString();
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'connecting',
      model: input.modelId,
      cwd,
      resumeCursor: input.resumeCursor,
      createdAt,
      updatedAt: createdAt,
    };

    const record: AcpSessionRecord = {
      session,
      process: undefined as unknown as ACPProcess,
      connectionId: config.id,
      ...(config.name.trim() ? { connectionName: config.name.trim() } : {}),
      engineName: config.name.trim() || config.id,
      command: config.command,
      args: config.args,
      promptEpoch: 0,
      generation: options?.generation ?? this.sessionGeneration(input.threadId),
      approvalControl,
      ...(startApprovalMode ? { approvalMode: startApprovalMode } : {}),
      ...(startApprovalFloor ? { approvalFloor: startApprovalFloor } : {}),
      recoveryStart: {
        provider: input.provider,
        cwd: input.cwd,
        cwdDefaulted: input.cwdDefaulted,
        modelId: input.modelId,
        modelOptions: input.modelOptions
          ? { ...input.modelOptions }
          : undefined,
        workspaceIsolation: input.workspaceIsolation,
        metadata: input.metadata ? { ...input.metadata } : undefined,
        credentialProfileRef: input.credentialProfileRef,
        persistSession: input.persistSession,
        agent: input.agent,
        tenantExecutionContext: input.tenantExecutionContext,
        // #3290: the start's confinement bounds the approval mode a
        // re-established session comes back in.
        ...(input.confinement ? { confinement: input.confinement } : {}),
      },
      pendingRequests: new Map(),
      approvedTools: new Set(),
      preToolPolicy,
      delegation:
        input.metadata?.delegation &&
        typeof input.metadata.delegation === 'object'
          ? (input.metadata.delegation as InvocationContext['delegation'])
          : undefined,
      agent: input.agent,
      credentialRecoveryAttempted: options?.credentialRecoveryAttempted,
      executionConfinement: input.confinement,
      toolUpdateSupervisor: undefined as unknown as AcpToolUpdateSupervisor,
    };
    record.toolUpdateSupervisor = new AcpToolUpdateSupervisor(
      session,
      (event) => this.publishForTurn(record, event),
      this.toolUpdateBudget,
    );

    const terminals = new Map<string, ManagedTerminal>();
    const sessionTerminals = this.options.agentTerminals?.({
      threadId: input.threadId,
      ...(typeof input.metadata?.projectSlug === 'string' && {
        projectSlug: input.metadata.projectSlug,
      }),
      cwd,
      confinement: () => record.executionConfinement,
    });
    let terminalCounter = 0;
    const logger = this.options.logger ?? console;

    const processFactory =
      this.options.processFactory ?? ((opts) => new ACPProcess(opts));
    // #3290: a governed OpenCode is launched on Station's floor for its mode,
    // merged into whatever inline configuration it already had; the same
    // launch is reused to move the session onto another floor.
    const launchEnv = registryLaunchEnvFor(config);
    // Resolved once: a relaunch onto another approval floor keeps the same
    // session directory.
    const tmpDir = engineSessionTmpDir(input.threadId);
    // Shared by relaunches: the start's failure quotes whichever launch spoke last.
    const stderrTail = createStderrTail();
    let initializing = true;
    let slowInitialization = false;
    function flushCompleteLines() {
      for (const line of stderrTail.drainComplete())
        globalThis.process.stderr.write(redactSecrets(line) + '\n');
    }
    function finishInitialization() {
      if (!initializing) return;
      initializing = false;
      for (const line of stderrTail.lines())
        globalThis.process.stderr.write(redactSecrets(line) + '\n');
    }
    const launchProcess = (
      floor: OpenCodeApprovalFloor | undefined,
      openCode2: boolean,
    ) =>
      processFactory({
        command: config.command,
        args: config.args,
        cwd,
        launchEnv,
        connection: config,
        workloadSessionId: input.threadId,
        ...(tmpDir ? { tmpDir } : {}),
        credentialEnv: () => engineCredentialEnvFor(config),
        // #3957: not offered, because OpenCode's own tools already write
        // every edit; its client write would only be a redundant copy. The
        // bridge refuses one it sends anyway (`fileMethodsOffered`).
        ...(approvalControl === 'station'
          ? {
              clientCapabilities: {
                fs: { readTextFile: false, writeTextFile: false },
                terminal: true,
              },
            }
          : {}),
        ...(floor && !openCode2
          ? {
              spawnEnv: (env: NodeJS.ProcessEnv) =>
                withStationOpenCodeApprovalConfig(env, floor),
            }
          : {}),
        createClient: (spawned) =>
          this.buildClient(record, {
            spawned,
            connection: config,
            cwd,
            terminals,
            ...(sessionTerminals && { sessionTerminals }),
            nextTerminalId: () => `acp-term-${++terminalCounter}`,
            logger,
          }),
        logger,
        // During initialization log the final diagnosis once, after both
        // pipes settle. A line can arrive split across several chunks.
        onStderr: (chunk: string) => {
          stderrTail.push(chunk);
          if (!initializing)
            globalThis.process.stderr.write(redactSecrets(chunk));
          else if (slowInitialization) flushCompleteLines();
        },
        onStderrEnd: stderrTail.end,
      });
    // chat-host-images: an engine that exits on its own publishes no
    // session.exited, so the launch's temp root is released when that
    // process exits while it is still this session's current process and no
    // relaunch is starting its replacement (which shares the folder; a
    // relaunch swaps `record.process` before destroying the old one).
    const launch = async (floor: OpenCodeApprovalFloor | undefined) => {
      const openCode2 =
        approvalControl === 'station' &&
        (await this.openCodeLaunchVersion(config.command))?.major === 2;
      if (openCode2 && floor === 'confined')
        throw new ApprovalGovernanceRefusedError(
          openCodeAcpApprovalUnsupportedReason('2.x'),
        );
      const engine = launchProcess(floor, openCode2);
      (
        engine as { once?: (event: string, listener: () => void) => unknown }
      ).once?.('exit', () => {
        if (
          record.relaunching &&
          this.sessions.get(input.threadId) === record &&
          record.process === engine
        )
          record.exitedDuringRelaunch = true;
        // A turn the engine opened itself has no prompt to fail with it.
        if (
          !record.relaunching &&
          !record.stopping &&
          this.sessions.get(input.threadId) === record &&
          record.process === engine
        )
          this.endProviderTurnWithProcess(record, 'exited');
        if (
          acpEngineExitEndsLaunch({
            current: this.sessions.get(input.threadId) === record,
            record,
            engine,
          })
        )
          removeLaunchedRoot(input.threadId, record.hostImageLaunch);
      });
      return engine;
    };
    const acpProcess = await launch(startApprovalFloor);
    record.process = acpProcess;
    record.relaunch = launch;
    let settleStart!: () => void;
    record.startSettled = new Promise<void>((resolve) => {
      settleStart = resolve;
    });
    this.sessions.set(input.threadId, record);
    // Recorded only once this record is the thread's session.
    commitEngineLaunch(input.threadId, tmpDir ? { own: tmpDir } : undefined);
    record.hostImageLaunch = launchedRootOf(input.threadId);

    try {
      // A silent initialize may never settle. Let complete diagnostics
      // through after ten seconds, without failing or restarting the engine.
      const report = setTimeout(() => {
        slowInitialization = true;
        flushCompleteLines();
      }, 10_000);
      report.unref?.();
      try {
        await acpProcess.start();
      } finally {
        clearTimeout(report);
      }
      finishInitialization();
      // Known from `initialize` on, so a subagent frame during session start
      // is read under the same identity.
      record.acpSubagentWires = acpSubagentWires(acpProcess.initResult);
      record.acpSteerActiveRunSource = resolveAcpSteerChannel(
        acpProcess.initResult,
      ).activeRun;
      this.requireCurrentGeneration(input.threadId, record.generation);
      // Withhold first-turn guidance from the start event until we know
      // whether reattachment replaced the native transcript.
      const resuming = isAcpResumeCursor(input.resumeCursor);
      let startMetadata = input.metadata;
      const delivery = startMetadata?.[
        SESSION_CAPABILITY_DELIVERY_METADATA_KEY
      ] as SessionCapabilityDeliveryMetadata | undefined;
      if (resuming && delivery?.stationInstructions?.channel === 'first-turn') {
        const report = { ...delivery };
        delete report.stationInstructions;
        startMetadata = {
          ...startMetadata,
          [SESSION_CAPABILITY_DELIVERY_METADATA_KEY]: report,
        };
      }
      record.startedPublished = true;
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: new Date().toISOString(),
        method: 'session.started',
        sessionId: input.threadId,
        initialState: 'created',
        metadata: { ...startMetadata, cwd, connectionId: config.id },
      });

      // archive#895: an authored input.agent.toolServers (including an
      // authored empty array) wins over the connection's provideToolServers
      // — see ResolvedAgentDefinition's doc comment (authored-field-wins).
      const agentToolServers = input.agent?.toolServers;
      const passthroughSource: 'agent' | 'connection-default' =
        agentToolServers !== undefined ? 'agent' : 'connection-default';
      const requestedToolServerIds = acpLaunchToolServerIds(
        input.agent,
        config,
      );

      // archive#1684 — THE LIVE GATE for the built-in station-control server.
      //
      // The `acp` matrix cell names a delivery mechanism whose
      // `basis` is `'runtime_observation'`: it declares that a reviewed,
      // non-secret-crossing mechanism EXISTS for this engine class, and that
      // using it requires a live observation of THIS subject. This block is
      // that observation being read, and it is the only place it can be
      // read — the matrix is static data and the resolver runs before any
      // process exists. `session-agent-resolution.ts`'s static `!== undefined`
      // exemption may therefore let station-control through to an ACP session
      // that this gate then refuses; that divergence is documented there and
      // is safe in one direction only, because a refusal here delivers
      // nothing and emits a receipt.
      //
      // Three cases, deliberately NOT collapsed into one boolean (see
      // docs/guides/code-quality.md, "a default that decides"): observed-yes,
      // observed-no, and never-observed are three different facts, and the
      // last two produce different receipts. A single
      // `mcpCapabilities?.http === true` test would report a session that
      // never got an `initialize` result as an engine that answered no.
      const mcpHttp =
        acpProcess.initResult?.agentCapabilities?.mcpCapabilities?.http;
      let stationControlAuth:
        | { url: string; token: string; allowedTools?: readonly string[] }
        | undefined;
      let stationControlUnavailable:
        | { reason: AcpToolServerSkipReason; detail: string }
        | undefined;
      // Only consult the gate (and only ever mint) when the session's
      // resolved tool servers actually name station-control — an unrelated
      // ACP session must not mint a credential it will never use.
      //
      // This early exit is NOT sufficient on its own: it keys on an ID, while
      // `isBuiltinStationControl` in the passthrough decides delivery on an
      // IDENTITY. They disagree for an id-sharing impostor and for a genuine
      // built-in whose persisted `args[0]` no longer resolves to the shipped
      // server path. The reconciliation right after
      // `resolveAcpPassthroughMcpServers` below — mint-but-not-delivered ⇒
      // revoke now, with its own receipt — is what closes that gap.
      if (
        agentToolServers?.some(
          (server) =>
            server.coordinatorDerived &&
            server.coordinatorGeneration === undefined,
        )
      )
        throw new Error('Coordinator generation is required.');
      if (requestedToolServerIds?.includes('station-control')) {
        if (mcpHttp === true) {
          const control = agentToolServers?.find(
            (server) => server.id === 'station-control',
          );
          const derived = control?.coordinatorDerived === true;
          // #6067: the default orchestration set. This engine cannot filter
          // one server's tools, so the credential itself is held to the list.
          const defaultTools = acpStationControlToolSelection(control);
          stationControlAuth = defaultTools
            ? this.options.mintStationControlMcpAuth?.(
                input.threadId,
                input.tenantExecutionContext,
                undefined,
                defaultTools,
              )
            : derived
              ? this.options.mintStationControlMcpAuth?.(
                  input.threadId,
                  input.tenantExecutionContext,
                  agentToolServers?.find(
                    (server) => server.id === 'station-control',
                  )?.coordinatorGeneration,
                )
              : input.tenantExecutionContext
                ? this.options.mintStationControlMcpAuth?.(
                    input.threadId,
                    input.tenantExecutionContext,
                  )
                : this.options.mintStationControlMcpAuth?.(input.threadId);
          if (
            defaultTools &&
            stationControlAuth &&
            !acpStationControlAuthIsBounded(stationControlAuth, defaultTools)
          ) {
            // A credential that is not held to the list would serve the
            // whole server. Never delivered: revoked, and receipted below.
            this.options.revokeStationControlMcpAuth?.(input.threadId);
            stationControlAuth = undefined;
          }
          if (!stationControlAuth) {
            // The engine said yes and Station still produced nothing: a
            // Station-side wiring gap, never a fact about the engine. Saying
            // 'engine-capability-absent' here would be a receipt blaming a
            // CLI that did exactly what was asked of it.
            stationControlUnavailable = {
              reason: 'delivery-failed',
              detail:
                'the engine advertised mcpCapabilities.http, but no station-control MCP auth could be minted for this session',
            };
          }
        } else if (acpProcess.initResult == null) {
          stationControlUnavailable = {
            reason: 'engine-capability-absent',
            detail:
              "no initialize result was available for this session; the engine's MCP HTTP capability could not be observed",
          };
        } else {
          stationControlUnavailable = {
            reason: 'engine-capability-absent',
            detail:
              'the connected engine did not advertise mcpCapabilities.http at initialize',
          };
        }
      }

      // Defensive isolation: passthrough
      // resolution is a best-effort enrichment, never a session-start
      // gate — an unexpected throw here (a buggy resolveToolServer, etc.)
      // must degrade to "no passthrough servers", not abort the whole ACP
      // session start.
      let passthroughMcpServers: Awaited<
        ReturnType<typeof resolveAcpPassthroughMcpServers>
      >['servers'] = [];
      let stationKnowledgeAuth =
        requestedToolServerIds?.includes('station-knowledge') &&
        mcpHttp === true
          ? this.options.mintStationKnowledgeMcpAuth?.(
              input.threadId,
              input.tenantExecutionContext,
              ...(agentToolServers?.find(
                (server) => server.id === 'station-knowledge',
              )?.coordinatorDerived
                ? [
                    agentToolServers.find(
                      (server) => server.id === 'station-knowledge',
                    )?.coordinatorGeneration,
                  ]
                : []),
            )
          : undefined;
      const stationKnowledgeUnavailable = {
        reason:
          acpProcess.initResult == null || mcpHttp !== true
            ? ('engine-capability-absent' as const)
            : ('delivery-failed' as const),
        detail:
          acpProcess.initResult == null
            ? 'no runtime MCP capability observation is available'
            : mcpHttp !== true
              ? 'the engine did not advertise HTTP MCP support'
              : 'Knowledge session auth could not be minted',
      };
      const capabilityUndelivered: CapabilityUndelivered[] = [];
      try {
        const resolved = await resolveAcpPassthroughMcpServers({
          gatewayIds: agentToolServers
            ?.filter((s) => s.pluginGateway)
            .map((s) => s.id),
          gatewayUnavailableReason:
            mcpHttp === false ? 'engine-capability-absent' : 'delivery-failed',
          gateways:
            mcpHttp === true
              ? await this.options.resolvePluginGateways?.(input)
              : undefined,
          toolServerIds: requestedToolServerIds,
          ...(stationControlAuth ? { stationControlAuth } : {}),
          ...(stationKnowledgeAuth ? { stationKnowledgeAuth } : {}),
          stationKnowledgeUnavailable,
          ...(stationControlUnavailable ? { stationControlUnavailable } : {}),
          resolveToolServer: acpLaunchToolServerResolver(
            input.agent,
            this.options.resolveToolServer,
          ),
          logger,
        });
        passthroughMcpServers = resolved.servers;
        if (resolved.skipped.length > 0) {
          logger.warn?.(
            `ACP connection '${config.id}': skipped ${resolved.skipped.length} opted-in tool server(s) for MCP passthrough`,
            resolved.skipped,
          );
          capabilityUndelivered.push(
            ...resolved.skipped.map(toCapabilityUndelivered),
          );
        }
        // archive#1684: the mint keyed on the id
        // `'station-control'`; delivery keyed on `isBuiltinStationControl`.
        // When those disagree a credential exists that nothing will ever
        // present, and the receipts above describe a DIFFERENT fact — an
        // id-sharing impostor is reported `secret-boundary-env` (or delivered
        // as an ordinary stdio server, which is the correct outcome and stays
        // unchanged), and neither says a word about the live token. Revoke it
        // the moment it is known to be undeliverable rather than leaving it
        // live until `stopSession` or the 12-hour TTL, and record WHY in
        // wording that cannot be mistaken for the secret-boundary refusal.
        if (stationControlAuth && !resolved.stationControlDelivered) {
          this.options.revokeStationControlMcpAuth?.(
            input.threadId,
            agentToolServers?.find((server) => server.id === 'station-control')
              ?.coordinatorDerived
              ? 'coordinator-control'
              : 'station-control',
          );
          stationControlAuth = undefined;
          // `not-found` short-circuits BEFORE
          // the identity branch, so "did not match the built-in identity"
          // would assert a comparison that never ran — nothing resolved, and
          // `isBuiltinStationControl` was never called. Naming the identity
          // check in that case is the same defect this whole reconciliation
          // exists to remove, one size smaller. Say only what was computed.
          const unresolved = resolved.skipped.some(
            (skip) =>
              skip.id === 'station-control' && skip.reason === 'not-found',
          );
          capabilityUndelivered.push({
            capability: 'toolServers',
            id: 'station-control',
            reason: 'delivery-failed',
            detail: unresolved
              ? 'a station-control credential was minted for this session, but the id resolved to no tool server at all, so no identity comparison was performed; nothing was delivered and the token was revoked immediately'
              : 'a station-control credential was minted for this session, but the resolved tool server did not match the built-in station-control identity (isBuiltinStationControl); nothing was delivered and the token was revoked immediately',
          });
          logger.warn?.(
            `ACP connection '${config.id}': a station-control MCP credential was minted but not delivered (identity check failed); it has been revoked.`,
          );
        }
        if (stationKnowledgeAuth && !resolved.stationKnowledgeDelivered) {
          this.options.revokeStationControlMcpAuth?.(
            input.threadId,
            agentToolServers?.find(
              (server) => server.id === 'station-knowledge',
            )?.coordinatorDerived
              ? 'coordinator-knowledge'
              : 'station-knowledge',
          );
          stationKnowledgeAuth = undefined;
        }
      } catch (error) {
        // A throw here means nothing was delivered, so a credential minted
        // above is now unpresentable exactly as in the reconciliation branch —
        // revoke it on this path too rather than leaving it live for the
        // 12-hour TTL. Same reasoning, weaker case (this receipt is honest
        // rather than misleading), but the credential lifetime should not
        // depend on which way the resolution failed.
        if (stationControlAuth) {
          if (
            agentToolServers?.find((server) => server.id === 'station-control')
              ?.coordinatorDerived
          )
            this.options.revokeStationControlMcpAuth?.(
              input.threadId,
              'coordinator-control',
            );
          else this.options.revokeStationControlMcpAuth?.(input.threadId);
          stationControlAuth = undefined;
        }
        if (stationKnowledgeAuth)
          this.options.revokeStationControlMcpAuth?.(
            input.threadId,
            agentToolServers?.find(
              (server) => server.id === 'station-knowledge',
            )?.coordinatorDerived
              ? 'coordinator-knowledge'
              : 'station-knowledge',
          );
        logger.warn?.(
          `ACP connection '${config.id}': MCP passthrough resolution failed unexpectedly; continuing without passthrough tool servers.`,
          error,
        );
        capabilityUndelivered.push({
          capability: 'toolServers',
          reason: 'delivery-failed',
          detail: errorMessage(error),
        });
      }
      assertExecutionOverrideDelivery(input.metadata, capabilityUndelivered);
      for (const entry of capabilityUndelivered) {
        agentCapabilityUndelivered.add(1, {
          provider: this.provider,
          capability: entry.capability,
          reason: entry.reason,
        });
      }
      // archive#1547 AC5 — the runtime docs grant.
      //
      // Its original premise was "an ACP engine can never receive
      // `station-control`". archive#1684 narrowed that premise but did not
      // remove it: an ACP engine receives station-control only when its
      // connected CLI advertises `mcpCapabilities.http` at `initialize`, so
      // the population this grant was written for — a command-backed CLI
      // that cannot run the built-in assistant, whose user therefore talks
      // to the engine's OWN agent, which is exactly the agent
      // `builtinStationAgentSpec` does not cover (it grants only the
      // `station` slug) — still exists, and is now identified per
      // connection rather than per engine class. Without this, the engine
      // that the built-in-assistant empty state is talking about is
      // precisely the engine that receives no documentation, and the
      // sentence "it can still explain Station" would be a claim with no
      // producer (delivery protocol §6).
      //
      // Deliberately UNCONDITIONAL, not gated on the station-control gate
      // above: this server needs no credential and no capability, so making
      // its delivery depend on another server's outcome would only create a
      // way for a capable engine to lose documentation it can plainly
      // receive.
      //
      // Three properties make this a grant rather than a substitution, and
      // each was a way to get it wrong:
      //
      //  1. It is appended AFTER the authored/connection resolution above and
      //     never participates in it. `passthroughSource` and `requested` keep
      //     meaning exactly what they meant — Station adding a server on its
      //     own account must not be reported as the agent having authored one,
      //     and must not flip a connection-default session into an
      //     agent-authored one.
      //  2. It never displaces anything. An id already delivered — authored,
      //     or opted in via `provideToolServers` — wins and this adds nothing,
      //     so a user who opted a connection into tool servers keeps exactly
      //     the set they chose.
      //  3. It is identity-checked, and the check fails toward genuine.
      //     Post-#3063 the ConfigLoader overlay injects the real shipped
      //     command/args for any def resolved under a registered built-in
      //     id, so `isBuiltinStationDocs` passing here guarantees the
      //     GENUINE docs bundle is what spawns — an unrelated binary a user
      //     saved under `integrations/station-docs/` cannot ride this grant
      //     into an engine, because its authored command/args never survive
      //     loading. A def that reaches here WITHOUT the overlay's genuine
      //     identity (hand-built, stale path) simply fails the check and is
      //     not granted. See `isBuiltinStationControl`'s doc comment
      //     (station-control-runtime-env.ts) for the full contract.
      //
      // The whole grant is only safe because the server declares no `env` —
      // pinned by the AC3 guard in `runtime-default-agent.test.ts` — so it
      // crosses the §5 secret boundary the same way it crosses every other
      // channel: by having no secret. `resolveAcpPassthroughMcpServers` is
      // reused rather than hand-rolled so the env filter, the transport
      // check, and the binary-existence check are the identical ones every
      // other passthrough server passes.
      const runtimeProvided: string[] = [];
      if (
        !passthroughMcpServers.some(
          (server) => server.name === BUILTIN_STATION_DOCS_TOOL_SERVER_ID,
        )
      ) {
        try {
          const resolveOne = this.options.resolveToolServer;
          const docs = await resolveOne?.(BUILTIN_STATION_DOCS_TOOL_SERVER_ID);
          if (
            docs &&
            isBuiltinStationDocs(BUILTIN_STATION_DOCS_TOOL_SERVER_ID, docs)
          ) {
            const granted = await resolveAcpPassthroughMcpServers({
              toolServerIds: [BUILTIN_STATION_DOCS_TOOL_SERVER_ID],
              resolveToolServer: async () => docs,
              logger,
            });
            passthroughMcpServers = [
              ...passthroughMcpServers,
              ...granted.servers,
            ];
            runtimeProvided.push(
              ...granted.servers.map((server) => server.name),
            );
            if (granted.skipped.length > 0) {
              // Recorded, never silent: this server exists to be delivered,
              // so a build where it cannot be is a fact an operator needs.
              // It is NOT pushed into `capabilityUndelivered` — that list is
              // the receipt for what the AGENT asked for, and nothing the
              // agent asked for failed here.
              logger.warn?.(
                `ACP connection '${config.id}': the built-in Station docs server could not be delivered`,
                granted.skipped,
              );
            }
          }
        } catch (error) {
          // Same defensive isolation as the passthrough block above: the docs
          // grant is an enrichment and must never be able to fail a session
          // start. An engine with no documentation still works.
          logger.warn?.(
            `ACP connection '${config.id}': the built-in Station docs grant failed unexpectedly; continuing without it.`,
            error,
          );
        }
      }

      if (passthroughMcpServers.length > 0) {
        acpPassthroughSessions.add(1, {
          connectionId: config.id,
          serverCount: String(passthroughMcpServers.length),
          source: passthroughSource,
        });
      }

      // archive#1182: the ACP agent's own reported model, read from the
      // `session/new`, `session/resume` or `session/load` answer by
      // `acpAdvertisedModelCatalog`; an answer that names none leaves it
      // honestly unset.
      let reportedModel: string | undefined;
      let verifiedModelSelection:
        | ReturnType<typeof modelSelectionReceipt>
        | undefined;

      // archive#895: resume via session/load when the caller supplied a
      // resume cursor, else start a fresh session/new — both branches
      // deliver the SAME resolved passthroughMcpServers (LoadSessionRequest
      // requires `mcpServers`, so tool servers ARE deliverable on resume;
      // see acp-mcp-passthrough.ts's header). Fail-closed rationale
      // (decided ambiguity A3): falling back to newSession on a
      // non-loadSession CLI would show the user their full Station-side
      // history against an engine process with no context — silent
      // degradation. Failing start reproduces today's observable outcome
      // for recovery (session closed) with a truthful reason.
      this.requireCurrentGeneration(input.threadId, record.generation);
      record.mcpServers = passthroughMcpServers;
      // The session's agent, on an engine that takes client agents in
      // `session/new` and `session/load` `_meta` (acp-agent-projection.ts).
      const agentProjection = kiroCustomAgentsMeta(
        acpProcess.initResult,
        input.agent ? [input.agent] : [],
      );
      if (agentProjection && 'refused' in agentProjection)
        this.publishAgentProjectionWarning(record, agentProjection.refused);
      const sessionMeta =
        agentProjection && 'meta' in agentProjection
          ? agentProjection.meta
          : undefined;
      // Set when a reviewed engine refused the reattach in the one way that
      // makes a new engine session the only route (acp-reattach-identity.ts).
      let startedFresh: { reason: string; remedy: string } | undefined;
      if (isAcpResumeCursor(input.resumeCursor)) {
        const reattach = acpReattachMethod(acpProcess.initResult);
        if (!reattach) {
          acpResumeSessions.add(1, {
            connectionId: config.id,
            outcome: 'load-unsupported',
          });
          throw new Error(
            "This engine's CLI does not advertise session loading (ACP session/resume or loadSession); the previous conversation cannot be resumed.",
          );
        }
        const acpSessionId = input.resumeCursor.acpSessionId;
        // A turn sent while the engine reattaches would race the history
        // suppression below, so `sendTurn` waits for the start to finish.
        // `session/load` makes the engine replay the whole conversation as
        // `session/update` notifications before it answers; `session/resume`
        // does not. Station already holds that history, so a replay is not
        // published: persisting it stored a second, turn-less copy of every
        // earlier answer.
        record.reattaching = true;
        try {
          let outcome: 'resumed' | 'loaded' = 'loaded';
          // The answer carries the same `modes`, `configOptions` and
          // `models` a `session/new` answer does.
          let reattached: AdvertisedSessionState | undefined;
          try {
            if (reattach === 'resume') {
              try {
                reattached = await acpProcess.resumeSession(
                  acpSessionId,
                  cwd,
                  passthroughMcpServers,
                );
                outcome = 'resumed';
              } catch (error) {
                // An engine that advertises `sessionCapabilities.resume` but
                // answers "method not found" is loaded instead. Any other
                // failure is real and propagates (fail closed: loading after
                // an unexplained resume failure could mask it).
                if (
                  !isAcpMethodNotFound(error) ||
                  acpProcess.initResult?.agentCapabilities?.loadSession !== true
                ) {
                  throw error;
                }
                reattached = await acpProcess.loadSession(
                  acpSessionId,
                  cwd,
                  passthroughMcpServers,
                  sessionMeta,
                );
                outcome = 'loaded';
              }
            } else {
              // Sent again on load: the engine registers client agents per
              // session process and has none after a restart.
              reattached = await acpProcess.loadSession(
                acpSessionId,
                cwd,
                passthroughMcpServers,
                sessionMeta,
              );
              outcome = 'loaded';
            }
          } catch (error) {
            startedFresh = acpReattachRefusalStartsNewSession(
              acpProcess.initResult,
              error,
              // What the engine process actually received, after the
              // connection's stored credential, the host environment and
              // any locked managed pin (acp-process.ts spawnedEnvHas).
              (name) => acpProcess.spawnedEnvHas(name),
            );
            if (!startedFresh) throw error;
            acpResumeSessions.add(1, {
              connectionId: config.id,
              outcome: 'started-fresh',
            });
          }
          if (!startedFresh && reattached) {
            // An engine that answered with a new session in place of this one
            // fails the resume: continuing would run the conversation against
            // an engine that holds none of it.
            assertReattachedSession(
              config.id,
              acpProcess.initResult,
              acpSessionId,
              reattached,
            );
            // The SDK dispatches each notification without awaiting it before
            // reading the next message, so the last replayed updates can still
            // be in flight (as microtasks) when the response resolves. Yield a
            // macrotask so they land while the replay is still suppressed.
            await new Promise<void>((resolve) => setImmediate(resolve));
            // A reopened session can change mode and effort only through what
            // this answer advertised. A field it leaves out keeps what the
            // session already holds (a `config_option_update` sent meanwhile).
            if (Array.isArray(reattached.configOptions))
              record.configOptions = reattached.configOptions;
            const reattachedState = adoptAdvertisedSessionState(record, {
              ...reattached,
              configOptions: record.configOptions,
            });
            reportedModel = reattachedState.currentModelId;
            // An engine need not keep a conversation's model or options across
            // processes: Antigravity 1.5.8 resumes on its account default.
            // So what this start explicitly asks for is applied again where
            // the resumed session differs. Only explicit requests: no governed
            // default mode (that is a fresh session's), and a value the
            // session no longer advertises leaves the reattach as it is, with
            // the engine's own reported model, rather than refusing to reopen.
            const reapplied = await reapplyRequestedSessionState({
              process: acpProcess,
              record,
              sessionModels:
                reattachedState.sessionModels.kind === 'listed'
                  ? reattachedState.sessionModels.state
                  : undefined,
              reportedModel,
              requestedModel: input.modelId?.trim(),
              // A governed start has already refused a mode outside build and
              // plan (`assertStartGovernable`), for a reopen as for a new chat.
              requestedMode: permittedAcpSessionMode(
                reattachedState.modeCatalog,
                requestedAcpSessionMode(input.modelOptions),
                input.confinement,
              ),
              requestedEffort: requestedAcpEffort(input.modelOptions),
              connectionId: config.id,
              logger,
            });
            reportedModel = reapplied.reportedModel;
            verifiedModelSelection = reapplied.modelSelection;
            acpResumeSessions.add(1, { connectionId: config.id, outcome });
          }
        } finally {
          record.reattaching = false;
        }
      }
      if (!isAcpResumeCursor(input.resumeCursor) || startedFresh) {
        const sessionResult = await acpProcess.newSession(
          cwd,
          passthroughMcpServers,
          sessionMeta,
        );
        if (sessionMeta) {
          const applied = kiroProjectedModeApplied(
            sessionMeta.kiro.modeId,
            sessionResult,
          );
          if (!applied.applied) {
            // Running an agent the engine supplied (with its own
            // permissions) under Station's agent is refused outright; an
            // agent the engine merely did not take leaves its default mode,
            // which is said.
            if (
              (sessionResult.modes as { currentModeId?: unknown } | undefined)
                ?.currentModeId === sessionMeta.kiro.modeId
            )
              throw new Error(
                `ACP agent projection refused: ${applied.reason}.`,
              );
            this.publishAgentProjectionWarning(record, applied.reason);
          }
        }
        session.resumeCursor = {
          acpSessionId: sessionResult.sessionId,
          connectionId: config.id,
          connectionFingerprint: acpConnectionFingerprint(
            acpExecutionIdentity({
              command: config.command,
              args: config.args,
              effectiveCwd: cwd,
            }),
          ),
        } satisfies AcpResumeCursor;
        if (startedFresh) {
          // Orchestration delivers the first-turn context again on the next
          // turn; this tells it before the warning below is stored.
          session.engineContextStartedFresh = true;
          // Said in the conversation, never silent: the history Station
          // shows is no longer the engine's context.
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId: input.threadId,
            createdAt: new Date().toISOString(),
            method: 'runtime.warning',
            severity: 'warning',
            code: ACP_SESSION_STARTED_FRESH_CODE,
            message: [
              `${record.engineName} ${startedFresh.reason}, so Station started a new ${record.engineName} session. Earlier messages are still shown here, but ${record.engineName} does not have them.`,
              ...(startHasFirstTurnInstructions(input.metadata)
                ? [
                    "Station sends this chat's instructions again with your next message.",
                  ]
                : []),
              startedFresh.remedy,
            ].join(' '),
            details: { connectionId: config.id },
          });
        }
        // A `config_option_update` that arrived before this answer may hold
        // a model option the answer itself left out.
        const updatedBeforeAnswer = record.configOptions;
        record.configOptions = sessionResult.configOptions;
        const advertised = adoptAdvertisedSessionState(record, sessionResult);
        const modeCatalog = advertised.modeCatalog;
        // #2569: a full-access mode is the ACP form of approval `never`.
        // Outside a `host` session it is not applied, and the session keeps
        // (and reports, as `acpSessionMode`) the connection's own current
        // mode. `mode` is not an effective-model-option key, so nothing
        // reports the withheld request as applied.
        //
        // A fresh `session/new` applies a start mode, including the governed
        // default below; a reattach applies only an explicit one, where the
        // resumed session differs (`reapplyRequestedSessionState`). (A
        // credential re-establishment's `recoveryStart` carries the start's
        // confinement for the approval mode, #3290.)
        const requestedMode =
          permittedAcpSessionMode(
            modeCatalog,
            requestedAcpSessionMode(input.modelOptions),
            input.confinement,
          ) ??
          // #3290: a governed session runs build unless it asked for plan;
          // `default_agent` is pinned, but a managed configuration outranks
          // that, and its agent would keep its own rules.
          (startApprovalFloor &&
          modeCatalog.currentModeId &&
          !isOpenCodeGovernedMode(modeCatalog.currentModeId)
            ? 'build'
            : undefined);
        if (requestedMode) {
          if (modeCatalog.modes.length === 0) {
            throw new Error(
              `ACP mode option unavailable: connection '${config.id}' did not advertise a session mode for this session.`,
            );
          }
          const appliedMode = await applyAdvertisedAcpSessionMode(
            acpProcess,
            modeCatalog,
            requestedMode,
            config.id,
          );
          record.currentModeId = appliedMode.currentModeId;
          record.acpModeCatalog = {
            ...modeCatalog,
            currentModeId: appliedMode.currentModeId,
          };
          if (appliedMode.configOptions) {
            record.configOptions = appliedMode.configOptions;
          }
        }
        // #352: a `model` config option is preferred; an agent without one
        // may still list models on the session and switch with set_model.
        const sessionModelsObservation = advertised.sessionModels;
        const sessionModels =
          sessionModelsObservation.kind === 'listed'
            ? sessionModelsObservation.state
            : undefined;
        reportedModel = advertised.currentModelId;
        const requestedModel = input.modelId?.trim();
        let modelOption = requestedModel
          ? findAcpModelConfigOption(sessionResult.configOptions)
          : undefined;
        // kiro-cli 3.3 can answer session/new before its model list has
        // loaded and send the `model` option in a config_option_update
        // afterwards: use one that already came, or wait a bounded time for
        // it, before refusing a requested model as not advertised. Only an
        // engine that speaks config options at all is waited on; one with no
        // options and no model list is refused at once, as before.
        const speaksConfigOptions =
          (sessionResult.configOptions?.length ?? 0) > 0 ||
          (updatedBeforeAnswer?.length ?? 0) > 0;
        if (
          requestedModel &&
          !modelOption &&
          sessionModelsObservation.kind === 'absent' &&
          speaksConfigOptions
        ) {
          modelOption =
            findAcpModelConfigOption(updatedBeforeAnswer) ??
            (await this.awaitAdvertisedModelOption(
              record,
              this.options.modelAdvertisementWaitMs ??
                ACP_MODEL_ADVERTISEMENT_WAIT_MS,
            ));
          this.requireCurrentGeneration(input.threadId, record.generation);
          if (modelOption) {
            record.configOptions = mergeAcpConfigOption(
              record.configOptions,
              modelOption,
            );
            reportedModel =
              acpAdvertisedModelCatalog(record.configOptions, undefined)
                .currentModelId ?? reportedModel;
          }
        }
        if (
          requestedModel &&
          !modelOption &&
          sessionModelsObservation.kind === 'refused'
        ) {
          throw new SessionStartRefusedError(
            `ACP model list refused: connection '${config.id}' listed models beyond Station's bounds for this session.`,
            MODEL_NOT_ADVERTISED_CODE,
          );
        }
        if (requestedModel && !modelOption && sessionModels) {
          if (
            !sessionModels.availableModels.some(
              (model) => model.modelId === requestedModel,
            )
          ) {
            throw new SessionStartRefusedError(
              `ACP model value unsupported: connection '${config.id}' did not advertise '${requestedModel}' for this session.`,
              MODEL_NOT_ADVERTISED_CODE,
            );
          }
          // The set_model answer carries no current value to read back; an
          // agent refuses an unknown id with an error, so success is the
          // acceptance this dialect offers.
          await acpProcess.setModel(requestedModel);
          reportedModel = requestedModel;
          verifiedModelSelection = modelSelectionReceipt(
            requestedModel,
            requestedModel,
          );
        } else if (requestedModel) {
          if (!modelOption) {
            throw new SessionStartRefusedError(
              `ACP model option unavailable: connection '${config.id}' did not advertise a model configuration option or model list for this session.`,
              MODEL_NOT_ADVERTISED_CODE,
            );
          }
          if (
            !modelOption.options.some(
              (option) => option.value === requestedModel,
            )
          ) {
            throw new SessionStartRefusedError(
              `ACP model value unsupported: connection '${config.id}' did not advertise '${requestedModel}' for this session.`,
              MODEL_NOT_ADVERTISED_CODE,
            );
          }
          const response = await acpProcess.setConfigOption(
            modelOption.id,
            requestedModel,
          );
          const appliedOption = findAcpModelConfigOption(
            (response as { configOptions?: unknown } | null)?.configOptions,
          );
          if (
            appliedOption?.id !== modelOption.id ||
            appliedOption.currentValue !== requestedModel
          ) {
            throw new Error(
              `ACP model application unverified: connection '${config.id}' reported '${appliedOption?.currentValue ?? 'no current value'}' after '${requestedModel}' was requested.`,
            );
          }
          record.configOptions = (
            response as { configOptions: unknown[] }
          ).configOptions;
          reportedModel = appliedOption.currentValue;
          verifiedModelSelection = modelSelectionReceipt(
            requestedModel,
            appliedOption.currentValue,
          );
        }
        // Effort, only through an option the session advertised; a session
        // with none refuses it rather than dropping it (acp-session-mode.ts).
        const requestedEffort = requestedAcpEffort(input.modelOptions);
        if (requestedEffort) {
          const applied = await applyAcpEffort(
            acpProcess,
            record.configOptions ?? sessionResult.configOptions,
            requestedEffort,
            config.id,
          );
          if (applied.configOptions)
            record.configOptions = applied.configOptions;
        }
      }

      session.status = 'ready';
      session.updatedAt = new Date().toISOString();
      this.requireCurrentGeneration(input.threadId, record.generation);

      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: new Date().toISOString(),
        method: 'session.configured',
        sessionId: input.threadId,
        model: input.modelId,
        cwd,
        metadata: (() => {
          const deliveryMetadata = mergeCapabilityDeliveryMetadata(
            {
              ...(startedFresh ? input.metadata : startMetadata),
              ...effectiveModelMetadata(input.modelId, input.modelOptions),
              ...reportedModelMetadata(reportedModel),
              ...(verifiedModelSelection
                ? {
                    [MODEL_SELECTION_RECEIPT_METADATA_KEY]:
                      verifiedModelSelection,
                  }
                : {}),
              ...(record.currentModeId
                ? { acpSessionMode: record.currentModeId }
                : {}),
              ...(record.acpModeCatalog?.modes.length
                ? { acpSessionModes: record.acpModeCatalog.modes }
                : {}),
              // #3290: the mode this session answers permission requests
              // with, so the approval control shows what applies.
              ...(record.approvalMode
                ? { approvalMode: record.approvalMode }
                : {}),
            },
            'toolServers',
            {
              source: passthroughSource,
              // Deliberately NOT widened by the runtime docs grant: nothing
              // authored or opted into it, and saying otherwise would report
              // the agent as having asked for a server it never named.
              requested:
                agentToolServers !== undefined
                  ? agentToolServers.map((server) => server.id)
                  : (config.provideToolServers ?? []),
              delivered: passthroughMcpServers.map((server) => server.name),
              ...(runtimeProvided.length > 0 ? { runtimeProvided } : {}),
              undelivered: capabilityUndelivered,
            },
          );
          const existing = deliveryMetadata[
            SESSION_CAPABILITY_DELIVERY_METADATA_KEY
          ] as SessionCapabilityDeliveryMetadata | undefined;
          return {
            ...deliveryMetadata,
            [SESSION_CAPABILITY_DELIVERY_METADATA_KEY]: {
              ...existing,
              ...(record.preToolPolicy
                ? {
                    toolPolicy: {
                      coverage: 'partial' as const,
                      permissionHook: 'requestPermission' as const,
                      evidence: 'sharedStagedPolicy' as const,
                      toolIdentity: 'self-reported' as const,
                      limitation:
                        'Only ACP calls that invoke requestPermission and report a tool name are covered; the external engine reports that identity.',
                    },
                  }
                : {}),
            } satisfies SessionCapabilityDeliveryMetadata,
          };
        })(),
      });
      // ACP has no subagent concept: an engine whose handshake names no
      // subagent reporter cannot say what runs under it, which is not the
      // same as nothing running.
      if (!record.acpSubagentWires?.size)
        this.publish(acpChildWorkNotReportedEvent(input.threadId));

      this.options.onChatStart?.(config.id);
      return session;
    } catch (caught) {
      // The engine's own "not signed in" answer is a refusal with a typed
      // code, so a surface can say "sign in" instead of showing raw text.
      const closedBeforeStart =
        errorMessage(caught) === 'ACP connection closed';
      if (closedBeforeStart) await stderrTail.settled(STDERR_SETTLE_MS);
      const lastStderrLine = stderrTail.lastLine();
      // Kiro CLI signed out never sends `auth_required`: it prints its
      // vendor's signed-out text and exits before answering `initialize`.
      const signedOutOnStderr =
        closedBeforeStart && stderrSaysSignedOut(config, lastStderrLine);
      const signInRequired = isAcpAuthRequired(caught) || signedOutOnStderr;
      if (signInRequired) recordEngineSignInRefused(config);
      // Until initialize answers, we have sent neither a session request
      // nor a prompt. Once it answers, a lost reply can hide a live session.
      const exitedBeforeInitialize =
        !signInRequired &&
        closedBeforeStart &&
        !record.startedPublished &&
        acpProcess.initResult === null &&
        (await acpProcessEndsSoon(acpProcess, ACP_PROCESS_EXIT_GRACE_MS)) &&
        this.isCurrentGeneration(input.threadId, record.generation);
      if (exitedBeforeInitialize) {
        // One structured record for this exit, including earlier startup lines.
        const lines = stderrTail.lines().map((line) => redactSecrets(line));
        initializing = false;
        const detail = lastStderrLine
          ? redactSecrets(lastStderrLine)
          : 'The engine exited before it connected.';
        logger.warn?.(
          {
            connectionId: config.id,
            engine: redactSecrets(config.name),
            threadId: input.threadId,
            ...(lines.length > 1 ? { earlierLines: lines.slice(0, -1) } : {}),
            ...(lines.length || !lastStderrLine ? { detail } : {}),
          },
          'ACP process exited before initialization',
        );
        this.options.onChatStart?.(config.id, {
          detail,
          at: new Date().toISOString(),
        });
      }
      finishInitialization();
      const error = signInRequired
        ? new SessionStartRefusedError(
            `${config.name} needs you to sign in before it can start a chat. ${
              signedOutOnStderr
                ? redactSecrets(lastStderrLine ?? '')
                : errorMessage(caught)
            }`,
            ENGINE_SIGN_IN_REQUIRED_CODE,
          )
        : exitedBeforeInitialize
          ? new SessionStartRefusedError(
              'The engine stopped before it could start the chat. Nothing was sent.',
              PROVIDER_SESSION_START_FAILED_CODE,
            )
          : closedBeforeStart && lastStderrLine
            ? new Error(
                redactSecrets(
                  engineFacingProbeMessage(caught, config, lastStderrLine),
                ),
                { cause: caught },
              )
            : caught;
      record.startFailure = error;
      // A Stop that landed while `session/new` was in flight ends the start
      // as a stop whatever the engine then said: the user asked for it, so a
      // refusal arriving afterwards is not reported as the model's.
      const superseded =
        error instanceof SessionStartRefusedError &&
        !this.isCurrentGeneration(input.threadId, record.generation);
      const cancelled =
        error instanceof AcpSessionStartCancelledError || superseded;
      session.status = 'error';
      session.updatedAt = new Date().toISOString();
      // archive#1684: the session never started — a station-control MCP token
      // minted above would otherwise linger unused until its TTL expires.
      // Best-effort and id-tolerant (revokeStationControlMcpToken ignores an
      // unknown id), so a session that never minted one is a no-op.
      this.options.revokeStationControlMcpAuth?.(input.threadId);
      try {
        await acpProcess.destroy();
        if (this.sessions.get(input.threadId) === record) {
          this.sessions.delete(input.threadId);
        }
        if (cancelled && record.startedPublished) {
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId: input.threadId,
            createdAt: new Date().toISOString(),
            method: 'session.exited',
            sessionId: input.threadId,
            reason: 'stopped',
          });
        }
        // `session.started` went out before `session/new` answered, so the
        // service has bound this thread to this adapter. A refused start ends
        // that session: say why, then end it, or the thread stays bound and
        // the very retry the refusal invites fails with "Session already
        // exists". `exitCode` is deliberately absent (no process observation):
        // the cause is the `runtime.error`, which is what folds the lifecycle
        // to `failed` with the engine's own words.
        if (
          error instanceof SessionStartRefusedError &&
          !superseded &&
          record.startedPublished
        ) {
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId: input.threadId,
            createdAt: new Date().toISOString(),
            method: 'runtime.error',
            ...providerFailure(error.kind, error.failurePhase),
            severity: 'error',
            code: error.code,
            message: error.message,
          } satisfies ProviderRuntimeErrorEvent);
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId: input.threadId,
            createdAt: new Date().toISOString(),
            method: 'session.exited',
            sessionId: input.threadId,
            reason: 'start-refused',
          });
        }
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'ACP session startup failed and process cleanup was not confirmed.',
        );
      }
      throw error;
    } finally {
      record.startSettled = undefined;
      settleStart();
    }
  }

  /**
   * A send that arrives while its session is still starting (the record is
   * registered before the engine answers, and a restored ACP session spends
   * that time reattaching) waits for the start rather than racing it: updates
   * during a reattach are treated as replayed history and dropped, so a turn
   * opened then would lose its own output. Orchestration awaits this before
   * taking the thread's turn-start claim, so Stop/End/park never queue
   * behind it. Nothing reaches the engine here.
   */
  async whenSessionReady(
    threadId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    const record = this.sessions.get(threadId);
    const pending = record?.startSettled;
    if (!record || !pending) return;
    const waitMs =
      this.options.sendTurnStartWaitMs ?? DEFAULT_SEND_TURN_START_WAIT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    const outcome = await raceWithSignal(
      Promise.race([
        pending.then(() => 'settled' as const),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), waitMs);
        }),
        // A Stop does not wait for the start to unwind before this send
        // learns it will never run.
        new Promise<'stopping'>((resolve) => {
          wake = () => resolve('stopping');
          record.startWaiters ??= new Set();
          record.startWaiters.add(wake);
        }),
      ]),
      options.signal,
    ).finally(() => {
      clearTimeout(timer);
      if (wake) record.startWaiters?.delete(wake);
    });
    // Still starting: retryable, so the client keeps the message queued.
    if (outcome === 'timeout') throw new ProviderSessionStartingError();
    // A Stop ended the start: the user's decision, so definitive.
    if (
      outcome === 'stopping' ||
      record.stopping ||
      record.startFailure instanceof AcpSessionStartCancelledError
    ) {
      throw new SendTurnRefusedError(
        "The agent's session ended before it was ready. Nothing was sent.",
        'session_gone',
      );
    }
    if (record.startFailure !== undefined) {
      // The engine's own words stay in the log; the refusal is user-facing.
      this.options.logger?.warn?.(
        {
          threadId,
          connectionId: record.connectionId,
          err: record.startFailure,
        },
        'ACP send refused: the session it waited for failed to start',
      );
      throw new ProviderSessionStartFailedError(
        shortReason(record.startFailure),
      );
    }
    if (this.sessions.get(threadId) !== record) {
      throw new SendTurnRefusedError(
        "The agent's session ended before it was ready. Nothing was sent.",
        'session_gone',
      );
    }
  }

  async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    // Counted from entry until the turn is active or refused: its
    // preparation (mode, effort, an approval relaunch of the engine process)
    // must not overlap a rewind, which refuses while this is above zero.
    const record = this.sessions.get(input.threadId);
    if (record) record.sendsPreparing = (record.sendsPreparing ?? 0) + 1;
    try {
      return await this.startPreparedTurn(input);
    } finally {
      if (record) record.sendsPreparing = (record.sendsPreparing ?? 1) - 1;
    }
  }

  async setLiveEngineMode(
    ...[threadId, modeId, access]: Parameters<
      NonNullable<ProviderAdapterShape['setLiveEngineMode']>
    >
  ): ReturnType<NonNullable<ProviderAdapterShape['setLiveEngineMode']>> {
    const record = this.sessions.get(threadId);
    if (
      !access.current() ||
      !record ||
      record.stopping ||
      !record.process.sessionId
    )
      return { state: 'refused', reason: 'session-not-live' };
    if (
      record.activeTurnId ||
      record.startSettled ||
      record.sendsPreparing ||
      record.rewinding ||
      record.relaunching ||
      record.reattaching ||
      record.changingEngineMode
    )
      return { state: 'refused', reason: 'busy' };
    const catalog = record.acpModeCatalog;
    if (
      !catalog?.modes.some((mode) => mode.id === modeId) ||
      (record.approvalFloor && !isOpenCodeGovernedMode(modeId))
    )
      return { state: 'refused', reason: 'unsupported-mode' };
    if (
      isFullAccessAcpMode(catalog, modeId) &&
      (record.executionConfinement !== 'host' || !access.mayGrantFullAccess())
    )
      return { state: 'refused', reason: 'permission-required' };

    record.changingEngineMode = true;
    try {
      const applied = await applyAdvertisedAcpSessionMode(
        record.process,
        catalog,
        modeId,
        record.connectionId,
      );
      if (record.stopping || this.sessions.get(threadId) !== record)
        return { state: 'indeterminate' };
      record.recoveryStart = {
        ...record.recoveryStart,
        modelOptions: {
          ...record.recoveryStart.modelOptions,
          mode: applied.currentModeId,
        },
      };
      record.currentModeId = applied.currentModeId;
      record.acpModeCatalog = {
        ...catalog,
        currentModeId: applied.currentModeId,
      };
      if (applied.configOptions) record.configOptions = applied.configOptions;
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId,
        createdAt: new Date().toISOString(),
        method: 'session.engine-mode-observed',
        modeId: applied.currentModeId,
      });
      return { state: 'applied', modeId: applied.currentModeId };
    } catch {
      return { state: 'indeterminate' };
    } finally {
      record.changingEngineMode = false;
    }
  }

  private async startPreparedTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    const record = this.requireSession(input.threadId);
    const configured = (await this.connections()).some(
      (connection) => connection.id === record.connectionId,
    );
    if (
      !configured ||
      this.sessions.get(input.threadId) !== record ||
      record.stopping
    ) {
      throw new SendTurnRefusedError(
        'This engine is disconnected. Continue with another agent.',
        'session_gone',
      );
    }
    // Orchestration waits in `whenSessionReady` before claiming the turn; a
    // caller that did not (or a start that began since) is refused
    // retryably rather than racing the start.
    if (record.startSettled) throw new ProviderSessionStartingError();
    if (record.changingEngineMode)
      throw new SendTurnRefusedError(
        'Wait for the engine mode change to finish.',
        'busy',
      );

    // #2497: the turn carries the session's confinement as it stands now (a
    // revoked grant re-confines it); the engine's terminal commands follow.
    if (input.confinement !== undefined)
      record.executionConfinement = input.confinement;
    // #2415: a send that races the session's active turn is refused here,
    // before any provider-visible effect, so it must be a
    // `SendTurnRefusedError`. A plain error is recorded by orchestration as
    // an INDETERMINATE turn start, and that lingering boundary row reads as
    // an in-flight turn that blocks every later send on the thread — for a
    // send that provably never started. The turn-start coordinator does not
    // refuse this case first: it serializes turn STARTS, and an accepted
    // turn that is still running does not block its claim.
    if (record.rewinding) throw new SessionRewindingError();
    if (record.activeTurnId) {
      throw new SendTurnRefusedError(
        `ACP session '${input.threadId}' already has an active turn.`,
        'busy',
      );
    }
    const turnId = crypto.randomUUID();
    // Every throw below runs before the first provider-visible effect (no
    // prompt sent, no `turn.started` published), so each is a
    // `SendTurnRefusedError`: orchestration surfaces the message honestly
    // instead of reporting the turn as possibly started.
    let decodedAttachments: ReturnType<typeof decodeChatAttachments>;
    try {
      decodedAttachments = decodeChatAttachments(input.attachments);
    } catch (error) {
      throw new SendTurnRefusedError(errorMessage(error), 'input_unsupported');
    }
    // Both attachment refusals carry a structured code: the same send is
    // refused again on retry, so the client must not present it as a
    // transient failure.
    try {
      rejectFileAttachments('This engine', decodedAttachments);
    } catch (error) {
      throw new AttachmentInputUnsupportedError(errorMessage(error));
    }
    if (
      decodedAttachments.length > 0 &&
      record.process.initResult?.agentCapabilities?.promptCapabilities
        ?.image !== true
    ) {
      throw new AttachmentInputUnsupportedError(
        'This engine did not advertise image attachment support.',
      );
    }
    // #3290: the server sends the conversation's posture on a turn that
    // changes it; from here on the session answers requests with it.
    const turnApprovalMode = readApprovalMode(input.modelOptions);
    let approvalTakeoverFailed = false;
    if (turnApprovalMode) {
      if (record.approvalControl === 'engine') {
        throw new SendTurnRefusedError(
          ACP_ENGINE_DECIDES_APPROVAL_MESSAGE,
          'input_unsupported',
        );
      }
      const applied = acpAppliedApprovalMode(
        turnApprovalMode,
        input.confinement,
      );
      // Station takes over from the engine's own configuration, or moves
      // between floors: relaunch on the floor and resume the same session.
      const floor =
        record.approvalControl === 'station'
          ? acpApprovalFloor(applied)
          : undefined;
      const switched: { ok: true } | { ok: false; reason: string } =
        floor === record.approvalFloor
          ? { ok: true }
          : await this.relaunchOnApprovalFloor(record, floor);
      if (switched.ok) {
        // The session-wide grant was given under the mode it replaces.
        if (record.approvalMode !== applied) record.allApproved = false;
        record.approvalMode = applied;
        // A credential re-establishment restarts from `recoveryStart`; it
        // must come back in the mode the session runs now.
        record.recoveryStart = {
          ...record.recoveryStart,
          modelOptions: {
            ...record.recoveryStart.modelOptions,
            approvalMode: turnApprovalMode,
          },
        };
      } else {
        // The session keeps the process, floor and mode it had. Say so,
        // and report nothing as applied that is not.
        const running = record.approvalFloor;
        const message = running
          ? running === 'full'
            ? "Couldn't switch OpenCode to Station's approval rules; it is still running with full access"
            : "Couldn't switch OpenCode to Station's full-access rules; it's still asking first as before"
          : "Couldn't switch OpenCode to Station's approval rules; it's still using its own settings";
        this.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId: input.threadId,
          createdAt: new Date().toISOString(),
          method: 'runtime.warning',
          severity: 'warning',
          code: ACP_APPROVAL_TAKEOVER_FAILED_CODE,
          message: `${message}: ${switched.reason}.`,
          details: {
            requestedApprovalMode: applied,
            reason: switched.reason,
            ...(record.approvalMode
              ? { appliedApprovalMode: record.approvalMode }
              : {}),
          },
        });
        // A turn may run only under rules at least as strict as the pick.
        // OpenCode's own settings are not known to be (its defaults allow
        // shell commands and edits), and full access is looser than any
        // other mode, so only a failed move from Ask or Auto to full access
        // still runs, at the stricter mode it already had.
        if (running !== 'confined') {
          throw new ApprovalGovernanceRefusedError(
            `${message}, so this message was not sent: ${switched.reason}.`,
          );
        }
        approvalTakeoverFailed = true;
      }
    }
    const turnCatalog = record.acpModeCatalog ?? { modes: [] };
    // #2569: see startSession.
    const requestedMode = permittedAcpSessionMode(
      turnCatalog,
      requestedAcpSessionMode(input.modelOptions),
      input.confinement,
    );
    if (
      requestedMode &&
      record.approvalFloor &&
      !isOpenCodeGovernedMode(requestedMode)
    ) {
      throw new ApprovalGovernanceRefusedError(
        governedModeRefusal(requestedMode),
      );
    }
    if (requestedMode && requestedMode !== turnCatalog.currentModeId) {
      if (turnCatalog.modes.length === 0) {
        throw new SendTurnRefusedError(
          'ACP mode option unavailable: this session did not advertise a session mode.',
          'input_unsupported',
        );
      }
      try {
        const appliedMode = await applyAdvertisedAcpSessionMode(
          record.process,
          turnCatalog,
          requestedMode,
          record.connectionId,
        );
        record.currentModeId = appliedMode.currentModeId;
        record.acpModeCatalog = {
          ...turnCatalog,
          currentModeId: appliedMode.currentModeId,
        };
        if (appliedMode.configOptions) {
          record.configOptions = appliedMode.configOptions;
        }
      } catch (error) {
        throw new SendTurnRefusedError(
          errorMessage(error),
          'input_unsupported',
        );
      }
    }
    const turnEffort = requestedAcpEffort(input.modelOptions);
    if (turnEffort) {
      let applied: { configOptions?: unknown[] };
      try {
        applied = await applyAcpEffort(
          record.process,
          record.configOptions,
          turnEffort,
          record.connectionId,
        );
      } catch (error) {
        throw new SendTurnRefusedError(
          errorMessage(error),
          'input_unsupported',
        );
      }
      if (applied.configOptions) record.configOptions = applied.configOptions;
    }
    if (record.stopping || this.sessions.get(input.threadId) !== record)
      throw new SendTurnRefusedError(
        'This ACP session has stopped.',
        'unavailable',
      );
    // No rewind can have begun meanwhile: it refuses while a send prepares.
    if (record.activeTurnId)
      throw new SendTurnRefusedError(
        `ACP session '${input.threadId}' already has an active turn.`,
        'busy',
      );
    record.activeTurnId = turnId;
    record.activePromptText = input.input?.slice(0, ACP_TURN_PROMPT_TEXT_MAX);
    record.turnsStarted = (record.turnsStarted ?? 0) + 1;
    record.activeTurnOrigin =
      input.invocationId === undefined
        ? undefined
        : { turnId, invocationId: input.invocationId };
    record.session.status = 'running';
    record.session.updatedAt = new Date().toISOString();
    // archive#4084: start this turn's error-notification window clean —
    // discards anything retained from a prior turn (already consumed or
    // discarded when that turn settled below) rather than letting a stale
    // notification enrich an unrelated later failure.
    record.turnErrorNotifications = [];
    // archive#4084: snapshot suppression ONCE, here, at
    // turn start — if any interrupted-but-unsettled prompt exists for this
    // session right now, THIS turn's retention window is suppressed for its
    // entire duration, immune to quarantinedTurnIds later losing that entry
    // (leak cleanup only, once the cancelled prompt settles — see
    // AcpMapperState.turnErrorNotificationsSuppressed for why re-deriving
    // this per notification from the live set is wrong). Fail-closed only
    // for this turn; does not block the turn itself from starting.
    record.turnErrorNotificationsSuppressed =
      (record.quarantinedTurnIds?.size ?? 0) > 0;

    const observedMode = record.acpModeCatalog?.currentModeId;
    if (requestedMode && observedMode) {
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: new Date().toISOString(),
        method: 'session.engine-mode-observed',
        modeId: observedMode,
      });
    }
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      createdAt: new Date().toISOString(),
      turnId,
      ...this.turnOrigin(record, turnId),
      method: 'turn.started',
      // Transcript-facing: the typed text, never the composed model input.
      prompt: input.displayInput ?? input.input,
      attachments: input.attachments,
      // muse-adapter.ts and codex-adapter.ts persist this too (the
      // uncomposed ambient text TurnStartedEvent.ambientContext's doc comment
      // names). This adapter once silently omitted it, so a crash-recovery
      // replay of an ACP turn (session-recovery-coordinator.ts's
      // `buildReplayInput`, sourced from this very event) had no ambient
      // context to recompose at all — including a pending first-turn
      // instructions receipt riding it.
      ...(input.ambientContext ? { ambientContext: input.ambientContext } : {}),
      metadata: {
        ...effectiveModelMetadata(
          input.modelId ?? record.session.model,
          input.modelOptions,
        ),
        ...(record.connectionName
          ? { [TURN_ENGINE_DISPLAY_NAME_METADATA_KEY]: record.connectionName }
          : {}),
        // Carries the server-owned
        // `firstTurnInstructionsComposed` marker onto THIS turn's own
        // persisted record — see the constant's doc comment in
        // provider.ts — so the delegate-seam disclosure can derive
        // 'delivered' from this turn having actually composed it, not
        // merely from having started.
        ...(input.metadata?.[FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]
          ? { [FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]: true }
          : {}),
        // #3290: the mode this turn's permission requests are answered with,
        // and whether the mode the turn asked for could not be switched to.
        ...(record.approvalMode ? { approvalMode: record.approvalMode } : {}),
        ...(approvalTakeoverFailed ? { approvalTakeoverFailed: true } : {}),
      },
    });

    const content: ContentBlock[] = [
      ...(input.input ? [{ type: 'text' as const, text: input.input }] : []),
      ...decodedAttachments.map(({ attachment, base64 }) => ({
        type: 'image' as const,
        data: base64,
        mimeType: attachment.mimeType,
      })),
    ];
    record.promptEpoch += 1;
    // A slash command the live session routes as its own request runs as
    // that request; anything else, and a command the engine turns out not
    // to have, is prompt text (acp-command-routes.ts).
    const invocation =
      decodedAttachments.length === 0
        ? readSlashCommandInvocation(input.input)
        : undefined;
    const promptEpoch = record.promptEpoch;
    const asPromptText = () =>
      record.process.prompt(content, (failure) => {
        if (
          record.promptEpoch !== promptEpoch ||
          !this.ownsActiveTurn(input.threadId, record, turnId) ||
          record.quarantinedTurnIds?.has(turnId) ||
          record.turnErrorNotificationsSuppressed ||
          record.pendingRequests.size > 0
        )
          return;
        this.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId: input.threadId,
          createdAt: new Date().toISOString(),
          turnId,
          ...this.turnOrigin(record, turnId),
          method: 'runtime.warning',
          severity: 'warning',
          code: failure.code,
          message: `${failure.message} The engine has not closed the turn.`,
        });
      });
    const routed = invocation
      ? resolveAcpCommandRoute(record.process.initResult, invocation)
      : undefined;
    const sessionId = record.process.sessionId;
    record.activeTurnRunsEngineCommand = Boolean(
      invocation && (routed?.refusal || (routed?.params && sessionId)),
    );
    const settlement: Promise<PromptResponse> =
      invocation && routed
        ? dispatchEngineCommand(
            this.engineCommandPort(record, turnId, asPromptText),
            invocation,
            {
              route: routed.route,
              ...(routed.params && sessionId
                ? { params: routed.params(sessionId) }
                : {}),
              ...(routed.refusal ? { refusal: routed.refusal } : {}),
            },
          )
        : asPromptText();
    this.bindPromptSettlement(
      record,
      input.threadId,
      turnId,
      record.promptEpoch,
      settlement,
    );

    return {
      threadId: input.threadId,
      turnId,
      resumeCursor: record.session.resumeCursor,
    };
  }

  /**
   * How a slash command reaches this session's engine
   * (`engine-command-dispatch.ts`): a routed request is an ACP extension
   * method, and what it answers, or why nothing was sent, is shown as the
   * engine's output on this turn. ACP performs no adapter action itself.
   */
  private engineCommandPort(
    record: AcpSessionRecord,
    turnId: string,
    asPromptText: () => Promise<PromptResponse>,
  ): EngineCommandPort<PromptResponse> {
    return {
      engineName: record.engineName,
      asPromptText,
      request: async (route, params) => {
        try {
          return acpCommandAnswer(
            await record.process.extMethod(route.method, params),
          );
        } catch (error) {
          return acpCommandFailure(error);
        }
      },
      answerTurn: (text) => {
        this.publishForTurn(record, {
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId: record.session.threadId,
          createdAt: new Date().toISOString(),
          turnId,
          itemId: `${turnId}:command`,
          method: 'content.text-delta',
          delta: text,
        });
        return { stopReason: 'end_turn' };
      },
    };
  }

  async interruptTurn(threadId: string, turnId?: string) {
    const record = this.requireSession(threadId);
    const activeTurnId = record.activeTurnId;
    if (!activeTurnId) return { outcome: 'no-active-turn' } as const;
    if (turnId && turnId !== activeTurnId) {
      return { outcome: 'target-mismatch', activeTurnId } as const;
    }
    const targetTurnId = turnId ?? activeTurnId;
    // archive#4084: quarantine BEFORE awaiting cancel()
    // — a notification tied to this cancelled operation can arrive at any
    // point from here until its `prompt()` promise actually settles
    // (sendTurn's `.then`/`.catch`, which is what clears this entry). Set
    // unconditionally, even though a race below may report
    // 'target-mismatch': the point is exactly that ownership can shift
    // before cancellation is confirmed, and a late notification from this
    // turn must never enrich whatever turn ends up active afterward.
    record.quarantinedTurnIds ??= new Set();
    record.quarantinedTurnIds.add(targetTurnId);
    // ACP has no per-tool cancellation acknowledgement. Preserve the latest
    // bounded redraw and close every live tool row before awaiting the child;
    // this makes an interrupt truthful even when the process never settles.
    record.toolUpdateSupervisor.cancelAll();
    this.settleRequestsAtPromptEnd(record, threadId, targetTurnId);
    this.settlePromptEndState(record, threadId, targetTurnId, 'cancelled');
    // A provider turn has no prompt whose settlement lifts its quarantine,
    // so it is lifted here once the cancel is sent, on every path: kept, it
    // would suppress every later turn. Accepted trade-off: a cause the
    // cancelled wake reports later than this can enrich the next turn's
    // failure; waiting for the wake's own end instead could wait forever.
    const wake = record.providerTurn?.turnId === targetTurnId;
    try {
      await record.process.cancel();
    } finally {
      if (wake) record.quarantinedTurnIds.delete(targetTurnId);
    }
    if (!this.ownsActiveTurn(threadId, record, targetTurnId)) {
      return {
        outcome: 'target-mismatch',
        activeTurnId: record.activeTurnId,
      } as const;
    }
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      turnId: targetTurnId,
      ...this.turnOrigin(record, targetTurnId),
      method: 'turn.aborted',
      reason: 'interrupted',
      ...providerTurnMetadata(record, targetTurnId),
    });
    forgetProviderTurn(record, targetTurnId);
    record.activeTurnId = undefined;
    record.session.status = 'ready';
    record.session.updatedAt = new Date().toISOString();
    return { outcome: 'cancelled', turnId: targetTurnId } as const;
  }

  sessionDurability(threadId: string) {
    const record = this.sessions.get(threadId);
    if (!record) return undefined;
    const channel = resolveAcpSteerChannel(record.process.initResult).channel;
    return channel === 'cancel-reprompt' ||
      record.steerFallbackObserved ||
      (channel === 'run-steer' && !record.acpActiveRunId)
      ? ACP_ENGINE_DURABILITY
      : {
          ...ACP_ENGINE_DURABILITY,
          steerPlacement: {
            state: 'native' as const,
            boundary: 'engine-defined' as const,
            detail: 'Additional input uses the live engine steering channel.',
          },
        };
  }

  async steerTurn(
    threadId: string,
    input: string,
    turnId: string,
  ): Promise<void> {
    const record = this.requireSession(threadId);
    if (record.activeTurnId !== turnId) {
      throw new ProviderTurnEndedError();
    }
    const text = input.trim();
    if (!text) {
      throw new Error('Steer input is empty.');
    }
    if (record.steering)
      throw new SendTurnRefusedError(
        'A steer is already being applied.',
        'busy',
      );
    record.steering = true;
    try {
      const native = await this.tryNativeAcpSteer(
        record,
        threadId,
        turnId,
        text,
      );
      if (!native) {
        await this.steerByCancelReprompt(record, threadId, turnId, text);
      }
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId,
        createdAt: new Date().toISOString(),
        turnId,
        method: 'turn.started',
        prompt: text,
        inputKind: 'steer',
        ...(native ? {} : { steerInterruptedRun: true as const }),
      });
    } finally {
      record.steering = false;
    }
  }

  async respondToRequest(
    threadId: string,
    requestId: string,
    decision: AcpDecision,
    context?: Parameters<ProviderAdapterShape['respondToRequest']>[3],
  ): Promise<void> {
    const record = this.requireSession(threadId);
    const pending = record.pendingRequests.get(requestId);
    if (!pending) {
      throw new Error(`Unknown ACP permission request: ${requestId}`);
    }

    let content: InputRequestContent | undefined;
    if (pending.inputRequest?.body.kind === 'url') {
      // A link carries nothing back: the answer says only whether the
      // person opened it, which grants nothing.
      if (context?.inputContent !== undefined)
        throw new Error('A link request does not accept answers.');
    } else if (pending.inputRequest) {
      if (
        context?.expectedRequestEventId !== pending.eventId ||
        decision === 'acceptForSession'
      )
        throw new Error('Inspect this question before answering it.');
      // Checked again against the form this adapter opened: this is the
      // copy that reaches the engine.
      if (decision === 'accept')
        content = validateInputRequestContent(
          pending.inputRequest as InputRequestForm,
          context?.inputContent,
        );
      else if (context?.inputContent !== undefined)
        throw new Error('A declined question cannot carry answers.');
    } else if (context?.inputContent !== undefined)
      throw new Error('This request does not accept question answers.');

    const allScoped =
      decision === 'acceptForSession' && context?.sessionGrantScope === 'all';
    const allGrant = allScoped && pending.allOffered === true;
    if (
      !pending.inputRequest &&
      (decision === 'accept' || decision === 'acceptForSession') &&
      !pending.options.some(({ kind }) => kind === 'allow_once')
    ) {
      throw new Error('This ACP request does not offer Allow once.');
    }
    record.pendingRequests.delete(requestId);
    // #2933: a plan exit is answered for this call only: no session grant is
    // minted, and the agent is sent its allow-once option, not allow-always.
    const effective =
      decision === 'acceptForSession' &&
      (pending.needsPerson || (allScoped && !allGrant))
        ? 'accept'
        : decision;
    // Station owns the all-tools grant. Sending allow-once keeps the engine
    // from caching a permission across later approval-mode changes.
    if (allGrant) {
      record.allApproved = true;
    } else if (effective === 'acceptForSession' && pending.governedEdit) {
      record.openCodeEditGrant = true;
    } else if (effective === 'acceptForSession' && pending.toolName) {
      record.approvedTools.add(pending.toolName);
    }
    pending.resolve(
      allGrant || (effective === 'acceptForSession' && pending.governedEdit)
        ? 'accept'
        : effective,
      content,
    );

    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      ...pending.origin,
      requestId,
      method: 'request.resolved',
      status: mapAcpDecisionToApprovalStatus(decision),
      acknowledgement: this.metadata.approvalAcknowledgement,
    });
  }

  async stopSession(threadId: string): Promise<void> {
    this.invalidateSession(threadId);
    const current = this.sessions.get(threadId);
    if (current) this.prepareRecordForStop(current);
    // A detached credential recovery may be between process teardown and a
    // replacement start. Joining it after invalidation makes an explicit
    // stop win that race; the recovery checks the same generation before it
    // can create a new child or mint a replacement station-control token.
    try {
      await this.joinLifecycleTasks(threadId);
      const record = this.sessions.get(threadId);
      if (!record) return;
      await this.stopRecord(record, 'stopped');
    } finally {
      this.maybeForgetGeneration(threadId);
    }
  }

  async listSessions(): Promise<ProviderSession[]> {
    // Discovery binds listed sessions in orchestration. Until session.started,
    // only the adapter owns the launch. Keep failed cleanup visible once the
    // start settles with the process still in our care.
    return [...this.sessions.values()]
      .filter((record) => record.startedPublished || !record.startSettled)
      .map((record) => record.session);
  }

  isSessionWorkspaceReadOnly(threadId: string): boolean {
    const session = this.sessions.get(threadId);
    return (
      session?.approvalFloor !== undefined && session.currentModeId === 'plan'
    );
  }

  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }

  async stopAll(): Promise<void> {
    this.shuttingDown = true;
    const threadIds = new Set([
      ...this.sessions.keys(),
      ...this.startingSessionTasks.keys(),
      ...this.recoveryTasks.keys(),
    ]);
    await Promise.all(
      [...threadIds].map((threadId) => this.stopSession(threadId)),
    );
    await Promise.allSettled([
      ...this.startingSessionTasks.values(),
      ...this.recoveryTasks.values(),
    ]);
    for (const threadId of threadIds) this.maybeForgetGeneration(threadId);
    this.events.close();
  }

  private sessionGeneration(threadId: string): number {
    return this.sessionStopGenerations.get(threadId) ?? 0;
  }

  private invalidateSession(threadId: string): void {
    this.sessionStopGenerations.set(
      threadId,
      this.sessionGeneration(threadId) + 1,
    );
  }

  private isCurrentGeneration(threadId: string, generation: number): boolean {
    return (
      !this.shuttingDown && this.sessionGeneration(threadId) === generation
    );
  }

  private requireCurrentGeneration(threadId: string, generation: number): void {
    if (!this.isCurrentGeneration(threadId, generation)) {
      throw new AcpSessionStartCancelledError();
    }
  }

  private maybeForgetGeneration(threadId: string): void {
    if (
      !this.sessions.has(threadId) &&
      !this.startingSessionTasks.has(threadId) &&
      !this.recoveryTasks.has(threadId) &&
      !this.startingSessionThreads.has(threadId)
    ) {
      this.sessionStopGenerations.delete(threadId);
    }
  }

  private async joinLifecycleTasks(threadId: string): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    const start = this.startingSessionTasks.get(threadId);
    const recovery = this.recoveryTasks.get(threadId);
    if (start) tasks.push(start);
    if (recovery) tasks.push(recovery);
    await Promise.allSettled(tasks);
  }

  private async stopRecord(
    record: AcpSessionRecord,
    reason: string,
  ): Promise<void> {
    const threadId = record.session.threadId;
    this.prepareRecordForStop(record);
    try {
      await record.process.destroy();
    } finally {
      // Token revocation cannot be conditional on process teardown. A child
      // that failed to exit is quarantined in this record, but it must never
      // retain authority to Station while an operator retries destruction.
      this.options.revokeStationControlMcpAuth?.(threadId);
    }
    if (this.sessions.get(threadId) !== record) return;
    this.sessions.delete(threadId);
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      method: 'session.exited',
      sessionId: threadId,
      reason,
    });
  }

  /**
   * An ACP permission request belongs to the prompt that raised it: once
   * `session/prompt` settles, the engine has stopped waiting and will never
   * read the answer. Left open, it stayed open everywhere that folds
   * `request.opened`/`request.resolved` — the approval inbox and its header
   * count, the approval toast queue, the chat's pending-approval banner —
   * while the transcript had already retired the card at `turn.completed`
   * (`approvalRetiredBy`). Settling it here as `cancelled` is the same
   * terminal the interrupt path publishes, and it is what every one of those
   * consumers already clears on.
   *
   * Only the ending turn's own requests: one opened outside any turn (an MCP
   * sign-in link a reconnect asked for) or in another turn is still awaited
   * by the engine, and stays open. Interrupt and steer settle the cancelled
   * turn the same way: `session/cancel` ends that prompt, not the others.
   */
  private settleRequestsAtPromptEnd(
    record: AcpSessionRecord,
    threadId: string,
    turnId: string,
  ): void {
    for (const [requestId, pending] of record.pendingRequests) {
      if (pending.openedInTurnId !== turnId) continue;
      record.pendingRequests.delete(requestId);
      pending.resolve('cancel');
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId,
        createdAt: new Date().toISOString(),
        ...pending.origin,
        requestId,
        method: 'request.resolved',
        status: mapAcpDecisionToApprovalStatus('cancel'),
      });
    }
  }

  private prepareRecordForStop(record: AcpSessionRecord): void {
    const threadId = record.session.threadId;
    record.toolUpdateSupervisor.dispose();
    for (const wake of record.startWaiters ?? []) wake();
    if (!record.stopping) {
      record.stopping = true;
      for (const wake of [...(record.configOptionWaiters ?? [])]) wake();
      record.activeTurnId = undefined;
      for (const [requestId, pending] of record.pendingRequests) {
        pending.resolve('cancel');
        this.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId,
          createdAt: new Date().toISOString(),
          ...pending.origin,
          requestId,
          method: 'request.resolved',
          status: mapAcpDecisionToApprovalStatus('cancel'),
        });
      }
      record.pendingRequests.clear();
    }
  }

  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }

  async getPrerequisites(options?: {
    signal?: AbortSignal;
    connectionId?: string;
    detectOnly?: boolean;
    mayStartConnection?: (connectionId: string) => boolean;
  }): Promise<Prerequisite[]> {
    const connections = await this.connections();
    if (connections.length === 0) {
      return [];
    }

    // chat-dock-maximize-readiness (AC8): scope to the selected connection so
    // a ready OpenCode is not rejected because an unavailable Cursor sibling
    // adds a missing prerequisite to the aggregate. Absent preserves the
    // aggregate behavior (system-status / onboarding panels).
    const scoped = options?.connectionId
      ? connections.filter((config) => config.id === options.connectionId)
      : connections;
    if (scoped.length === 0) {
      return [];
    }
    // #4515: an engine the managed policy does not allow is never run.
    if (managedEnginePrerequisites('acp', 'acp', 'ACP')) {
      return scoped.flatMap(
        (config) =>
          managedEnginePrerequisites('acp', config.command, config.name) ?? [],
      );
    }

    const results = await Promise.all(
      scoped.map((config) => {
        // A managed engine is not a program on PATH: its runtime is the
        // install's, or there is none until it is installed.
        const managed = managedRuntimeReadiness(config);
        const ownsSignIn = stationOwnsEngineSignIn(config);
        return buildCliRuntimePrerequisites({
          command: config.command,
          displayName: config.name,
          versionArgs: ['--version'],
          // A connection turned off or not added, like a caller that asked to
          // detect only, is looked for on the path and nothing is run for it.
          ...(options?.detectOnly ||
          config.enabled === false ||
          options?.mayStartConnection?.(config.id) === false
            ? { detectOnly: true as const }
            : {}),
          ...(managed
            ? { findBinary: () => managed.runtime, runtime: 'managed' as const }
            : {}),
          ...(ownsSignIn ? { signIn: 'station' as const } : {}),
          ...(options?.signal ? { signal: options.signal } : {}),
          // #1940: no generic engine command proves sign-in (a `--version`
          // exit 0 used to read as signed in), and a handshake does not
          // either: some engines refuse only at the first prompt. Only the
          // engine's documented status command, or what the engine itself
          // said, decides it (engine-auth-status.ts).
          detectAuthState: async () =>
            (await engineSignInStatus(config, { commandOnly: true })).state,
          // Detecting only: what the vault or an earlier run recorded, never
          // the status command.
          detectAuthStateFromFiles: async () =>
            (
              await engineSignInStatus(config, {
                commandOnly: true,
                detectOnly: true,
              })
            ).state,
          unverifiedAuthDescription: engineStatusCheckable(config)
            ? `Station could not tell whether ${config.name} is signed in.`
            : `Station has no way to check whether ${config.name} is signed in. If a chat reports that it needs a sign-in, sign in from this engine's page.`,
          installStep: managed
            ? `Install ${config.name} from its sign-in panel in Customize › Engines.`
            : `Install ${config.name} and ensure \`${config.command}\` is on PATH.`,
          authStep: ownsSignIn
            ? `Sign in to ${config.name} from its sign-in panel in Customize › Engines.`
            : `Sign in with ${config.name} itself if it asks you to.`,
        });
      }),
    );

    return results.flat();
  }

  /**
   * Each command a live session listed or its declared methods route, with
   * how it runs on that session (`EngineCommandRoute`). Every one reaches
   * the engine (`passthrough`); the route says whether as prompt text or as
   * the engine's own request. Aggregated across sessions by name, as before:
   * `sendTurn` resolves the route again on the session a command is sent to.
   */
  async getCommands(): Promise<
    Array<{
      name: string;
      description: string;
      argumentHint?: string;
      passthrough: boolean;
      route: EngineCommandRoute;
      connectionIds: string[];
    }>
  > {
    const commands = new Map<
      string,
      AcpSlashCommand & { route: EngineCommandRoute }
    >();
    const listedBy = new Map<string, Set<string>>();
    const lists = (name: string, connectionId: string) =>
      listedBy.set(name, (listedBy.get(name) ?? new Set()).add(connectionId));
    for (const record of this.sessions.values()) {
      const handshake = record.process.initResult;
      for (const command of record.slashCommands ?? []) {
        lists(command.name, record.connectionId);
        commands.set(command.name, {
          ...command,
          route: resolveAcpCommandRoute(handshake, {
            name: command.name,
            args: '',
          }).route,
        });
      }
      for (const command of acpDeclaredCommands(handshake)) {
        lists(command.name, record.connectionId);
        if (!commands.has(command.name)) commands.set(command.name, command);
      }
    }
    return [...commands.values()].map((command) => ({
      name: command.name,
      description: command.description,
      argumentHint: command.argumentHint,
      passthrough: true,
      route: command.route,
      connectionIds: [...(listedBy.get(command.name) ?? [])],
    }));
  }

  /**
   * This session's continuity as its own engine declared it at `initialize`
   * (`acp-session-actions.ts`). The adapter's `metadata.continuity` stays
   * `none`: it speaks for every ACP engine, and most declare neither.
   */
  sessionContinuity(threadId: string): SessionLiveContinuity {
    const record = this.sessions.get(threadId);
    if (!record || record.stopping || !record.process.sessionId)
      return { live: false, fork: 'none', rewind: 'none' };
    return { live: true, ...acpSessionContinuity(record.process.initResult) };
  }

  /**
   * The model config option the engine advertises on this session, waiting
   * up to `waitMs` for a `config_option_update` to bring one. Undefined when
   * none arrives, or the session is stopped meanwhile.
   */
  private async awaitAdvertisedModelOption(
    record: AcpSessionRecord,
    waitMs: number,
  ): Promise<ReturnType<typeof findAcpModelConfigOption>> {
    // Real time, not the injectable clock: a frozen test clock must not
    // turn this bound into an endless wait.
    const deadline = Date.now() + waitMs;
    let found = findAcpModelConfigOption(record.configOptions);
    while (!found && !record.stopping && Date.now() < deadline) {
      record.configOptionWaiters ??= new Set();
      const waiters = record.configOptionWaiters;
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          waiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, Math.max(0, deadline - Date.now()));
        waiters.add(wake);
      });
      found = findAcpModelConfigOption(record.configOptions);
    }
    return found;
  }

  /** Remember the engine's id for the running turn's prompt. */
  private recordTurnMessage(record: AcpSessionRecord, update: unknown): void {
    const messageId = readAcpUserMessageId(update);
    if (messageId) this.recordTurnPrompt(record, messageId);
  }

  /**
   * Remember `messageId` as the engine's id for the running Station turn's
   * prompt, in the ledger rewind and fork resolve a turn through. `startedAt`
   * is given where the engine reports the prompt starting (Grok's queue
   * notice), whose rewind points are matched by time and preview; only then
   * are the start and the prompt text kept.
   */
  private recordTurnPrompt(
    record: AcpSessionRecord,
    messageId: string,
    startedAt?: number,
  ): void {
    const turnId = record.activeTurnId;
    if (!turnId) return;
    record.turnMessages ??= [];
    const known = record.turnMessages.find((entry) => entry.turnId === turnId);
    // The first id stays: it is the turn's own prompt, and a later one is a
    // steer's re-prompt inside the same turn.
    if (known) known.lastMessageId = messageId;
    else {
      record.turnMessages.push({
        turnId,
        firstMessageId: messageId,
        lastMessageId: messageId,
        ...(startedAt !== undefined
          ? {
              startedAt,
              ...(record.activePromptText !== undefined
                ? { promptText: record.activePromptText }
                : {}),
            }
          : {}),
      });
      if (record.turnMessages.length > ACP_TURN_MESSAGES_MAX)
        record.turnMessages.splice(
          0,
          record.turnMessages.length - ACP_TURN_MESSAGES_MAX,
        );
    }
  }

  /**
   * Reconnect one of the engine's MCP servers, optionally starting its OAuth
   * sign-in (the consent link then arrives as a URL request). Only an engine
   * a reviewed table names (`resolveAcpMcpReconnect`); any other answers
   * `not-declared`.
   */
  async reconnectMcpServer(
    threadId: string,
    name: string,
    options: { startOAuth: boolean },
  ): Promise<EngineCommandOutcome> {
    const record = this.requireSession(threadId);
    const binding = resolveAcpMcpReconnect(record.process.initResult);
    const sessionId = record.process.sessionId;
    if (!binding || !sessionId) return { kind: 'not-declared' };
    if (binding.kind === 'replace-list')
      return this.reconnectByReplacingList(
        record,
        sessionId,
        binding,
        name,
        options,
      );
    try {
      return acpCommandAnswer(
        await record.process.extMethod(binding.method, {
          sessionId,
          serverName: name,
          startOAuth: options.startOAuth,
        }),
      );
    } catch (error) {
      return acpCommandFailure(error);
    }
  }

  /**
   * Reconnect a server on an engine whose only MCP call replaces the list
   * the client passed (`replace-list`): send the list without the server,
   * then the session's list again, and the engine stops and restarts that
   * one. Only a server Station passed can be reconnected so, and there is
   * no OAuth step to start. When the second send fails the first is undone
   * as best it can be, and the failure is reported either way.
   */
  private async reconnectByReplacingList(
    record: AcpSessionRecord,
    sessionId: string,
    binding: { method: string; vendor: string },
    name: string,
    options: { startOAuth: boolean },
  ): Promise<EngineCommandOutcome> {
    const servers = record.mcpServers ?? [];
    if (!servers.some((server) => server.name === name))
      return {
        kind: 'failed',
        message: `${binding.vendor} can restart only an MCP server Station passed to this session; '${name}' comes from its own configuration.`,
      };
    if (options.startOAuth)
      return {
        kind: 'failed',
        message: `${binding.vendor} has no MCP sign-in Station can start; reconnect without it.`,
      };
    const send = (mcpServers: McpServer[]) =>
      record.process.extMethod(binding.method, { sessionId, mcpServers });
    try {
      await send(servers.filter((server) => server.name !== name));
    } catch (error) {
      return acpCommandFailure(error);
    }
    try {
      await send(servers);
    } catch (error) {
      const restored = await send(servers).then(
        () => true,
        () => false,
      );
      const failure = acpCommandFailure(error);
      if (restored || failure.kind !== 'failed') return failure;
      return {
        kind: 'failed',
        message: `${failure.message} ${binding.vendor} may now be running this conversation without '${name}' until it restarts.`,
      };
    }
    return {
      kind: 'answered',
      success: true,
      text: `${binding.vendor} restarted the MCP server '${name}'.`,
    };
  }

  /**
   * Resolve a Station turn to the engine's prompt index, on an engine that
   * names rewind and fork points by index. Counting points is no anchor: a
   * wake takes an index without a point, and a prompt the engine handles
   * itself (a built-in slash command) takes neither. Each point says when it
   * was created (`created_at`; live, 10-22 ms after the engine's first notice
   * of its prompt, and later when a prompt hook runs first), and the engine
   * runs one prompt at a time, so a turn's point is the one point created in
   * its window: from its prompt's first notice to the next prompt's, both
   * moved `ACP_REWIND_NOTICE_LAG_MS` earlier for Station reading a notice
   * late, so consecutive windows tile time. A point's time is read on
   * Station's clock, less the engine's measured offset, and only while that
   * offset is within `ACP_ENGINE_CLOCK_MAX_OFFSET_MS`. The point's preview
   * must also be the turn's, and every turn the ledger holds must resolve
   * so, each to its own point at a rising index; otherwise nothing
   * resolves. The one exception is a turn other than the chosen one whose
   * text is a slash command: the engine may have run it itself, without a
   * point.
   */
  private async promptIndexForTurn(
    record: AcpSessionRecord,
    process: ACPProcess,
    sessionId: string,
    pointsMethod: string,
    turns: NonNullable<AcpSessionRecord['turnMessages']>,
    position: number,
    read: <T>(answer: Promise<T>) => Promise<T | typeof ACP_REWIND_TIMED_OUT>,
  ): Promise<{ index: number } | { failed: string }> {
    const offset = engineClockOffset(record);
    if (
      offset === undefined ||
      Math.abs(offset) > ACP_ENGINE_CLOCK_MAX_OFFSET_MS
    )
      return {
        failed: `${record.engineName}'s clock is not known to agree with Station's, so its rewind points cannot be matched to this conversation's turns. Nothing was changed.`,
      };
    const listed = await read(process.extMethod(pointsMethod, { sessionId }));
    if (listed === ACP_REWIND_TIMED_OUT)
      return {
        failed: `${record.engineName} did not list its rewind points in time. Nothing was changed.`,
      };
    const points = readAcpRewindPoints(listed);
    if (!points)
      return {
        failed: `${record.engineName} listed its rewind points in a shape Station cannot read. Nothing was changed.`,
      };
    const resolved: number[] = [];
    // Every turn the ledger holds is resolved, not only the chosen one and
    // those after it: a turn shorter than the lag allowance can lose its
    // point to the next window, and following that chain back always ends
    // at a turn left with none, wherever in the conversation it starts.
    let chosen: number | undefined;
    for (const [k, turn] of turns.entries()) {
      const isChosen = k === position;
      const startedAt = turn.startedAt;
      const next = turn.nextStartedAt;
      const inWindow =
        startedAt === undefined
          ? []
          : points.filter((point) => {
              if (point.createdAt === undefined) return false;
              // The point's time on Station's clock.
              const made = point.createdAt - offset;
              return (
                made >= startedAt - ACP_REWIND_NOTICE_LAG_MS &&
                (next === undefined || made < next - ACP_REWIND_NOTICE_LAG_MS)
              );
            });
      const [point] = inWindow;
      // A turn that was a slash command the engine ran itself has no point,
      // and that does not move the others; the chosen turn must still have
      // one (`chosen` stays unset otherwise, and nothing resolves).
      if (inWindow.length === 0 && turn.promptText?.trimStart().startsWith('/'))
        continue;
      if (
        inWindow.length !== 1 ||
        !point ||
        !acpRewindPointMatches(point, turn.promptText) ||
        point.index <= (resolved.at(-1) ?? -1)
      )
        return {
          failed: `${record.engineName}'s rewind points do not line up with this conversation's turns, so Station cannot tell which one is this turn. Nothing was changed.`,
        };
      resolved.push(point.index);
      if (isChosen) chosen = point.index;
    }
    const index = chosen;
    return index === undefined
      ? {
          failed: `${record.engineName}'s rewind points do not line up with this conversation's turns, so Station cannot tell which one is this turn. Nothing was changed.`,
        }
      : { index };
  }

  /** Race `answer` against the rewind deadline; read-only steps only. */
  private rewindRead<T>(
    answer: Promise<T>,
  ): Promise<T | typeof ACP_REWIND_TIMED_OUT> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      answer,
      new Promise<typeof ACP_REWIND_TIMED_OUT>((resolve) => {
        timer = setTimeout(
          () => resolve(ACP_REWIND_TIMED_OUT),
          this.options.rewindAnswerTimeoutMs ?? ACP_REWIND_ANSWER_TIMEOUT_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  }

  /**
   * Rewind the engine's context to before `turnId`: that turn and every
   * later one are hidden from the model, and the engine restores files its
   * write tools changed in them. Refused, before anything reaches the
   * engine, on an engine without a declared rewind, while a turn runs, and
   * for a turn whose prompt id this process did not see. The transcript keeps
   * every turn; an append-only `runtime.warning` marker records the rewind.
   */
  async rewindSession(
    threadId: string,
    turnId: string,
  ): Promise<SessionRewindOutcome> {
    const record = this.sessions.get(threadId);
    const sessionId = record?.process.sessionId;
    if (!record || record.stopping || !sessionId)
      return { kind: 'refused', reason: 'not-live' };
    const binding = resolveAcpRewind(record.process.initResult);
    if (!binding) return { kind: 'refused', reason: 'unsupported' };
    // Busy: a turn runs, a send is still preparing it (it may relaunch the
    // engine process), or an earlier rewind is still with the engine.
    if (record.activeTurnId) return { kind: 'refused', reason: 'turn-running' };
    if ((record.sendsPreparing ?? 0) > 0)
      return { kind: 'refused', reason: 'send-preparing' };
    if (record.rewinding || record.rewindPendingLate)
      return { kind: 'refused', reason: 'rewind-pending' };
    // A snapshot: the ledger the engine is rewound against, whatever the
    // live record holds when its answer arrives.
    const turns = [...(record.turnMessages ?? [])];
    const index = turns.findIndex((entry) => entry.turnId === turnId);
    const point = turns[index];
    if (!point) return { kind: 'refused', reason: 'unknown-turn' };
    // `sendTurn` refuses to start a turn while this is set, so no turn can
    // reach the engine (or this ledger) between the request and its answer.
    record.rewinding = true;
    let answer: ReturnType<typeof readAcpRewindAnswer>;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const sentTo = record.process;
      let params: Record<string, unknown> = {
        sessionId,
        messageId: point.firstMessageId,
      };
      if (binding.target === 'prompt-index') {
        // Read-only steps first: which index this turn is, and whether
        // applying the rewind would overwrite files changed outside the
        // engine since. Either failing changes nothing.
        const read = <T>(answer: Promise<T>) => this.rewindRead(answer);
        const located = await this.promptIndexForTurn(
          record,
          sentTo,
          sessionId,
          binding.pointsMethod,
          turns,
          index,
          read,
        );
        if ('failed' in located)
          return { kind: 'failed', message: located.failed };
        const target = {
          sessionId,
          targetPromptIndex: located.index,
          mode: 'all',
        };
        const preview = await read(
          sentTo.extMethod(binding.method, { ...target, force: false }),
        );
        if (preview === ACP_REWIND_TIMED_OUT)
          return {
            kind: 'failed',
            message: `${record.engineName} did not answer the rewind preview in time. Nothing was changed.`,
          };
        const conflicts = readAcpRewindConflicts(preview);
        if (!conflicts)
          return {
            kind: 'failed',
            message: `${record.engineName} answered the rewind preview in a shape Station cannot read. Nothing was changed.`,
          };
        if (conflicts.length > 0)
          return {
            kind: 'failed',
            message: `Files changed outside ${record.engineName} since that turn, and rewinding would overwrite them: ${conflicts.slice(0, 10).join(', ')}${conflicts.length > 10 ? `, and ${conflicts.length - 10} more` : ''}. Nothing was changed.`,
          };
        params = { ...target, force: true };
      }
      const answered = sentTo.extMethod(binding.method, params);
      // The request has no timeout of its own, and every send waits on this
      // one: an engine that never answers must not hold the session busy.
      const timedOut = new Promise<typeof ACP_REWIND_TIMED_OUT>((resolve) => {
        deadline = setTimeout(
          () => resolve(ACP_REWIND_TIMED_OUT),
          this.options.rewindAnswerTimeoutMs ?? ACP_REWIND_ANSWER_TIMEOUT_MS,
        );
      });
      const result = await Promise.race([answered, timedOut]);
      if (result === ACP_REWIND_TIMED_OUT) {
        this.followLateRewind(
          record,
          threadId,
          turnId,
          turns,
          answered,
          sentTo,
        );
        return {
          kind: 'failed',
          message: `${record.engineName} did not answer the rewind in time. Nothing is marked rewound yet; if the engine applies it later, the conversation says so.`,
        };
      }
      answer = readAcpRewindAnswer(result, SESSION_REWIND_AFFECTED_PATHS_MAX);
    } catch (error) {
      const failure = acpCommandFailure(error);
      return {
        kind: 'failed',
        message:
          failure.kind === 'failed'
            ? failure.message
            : `${record.engineName} has no rewind on this session.`,
      };
    } finally {
      if (deadline) clearTimeout(deadline);
      record.rewinding = false;
    }
    if (!answer.success)
      return {
        kind: 'failed',
        message:
          answer.message ?? `${record.engineName} did not rewind the session.`,
      };
    return this.applyRewind(record, threadId, turnId, turns, answer);
  }

  /** Cut the ledger to before `turnId` and publish the rewind marker. */
  private applyRewind(
    record: AcpSessionRecord,
    threadId: string,
    turnId: string,
    turns: NonNullable<AcpSessionRecord['turnMessages']>,
    answer: { affectedFiles?: { count: number; paths: string[] } },
  ): Extract<SessionRewindOutcome, { kind: 'rewound' }> {
    const index = turns.findIndex((entry) => entry.turnId === turnId);
    const hiddenTurnIds = turns.slice(index).map((entry) => entry.turnId);
    record.turnMessages = turns.slice(0, index);
    const files = answer.affectedFiles;
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      method: 'runtime.warning',
      severity: 'warning',
      code: ACP_SESSION_REWOUND_CODE,
      message: `${record.engineName} rewound this conversation; ${hiddenTurnIds.length === 1 ? 'one turn is' : `${hiddenTurnIds.length} turns are`} hidden from it${files ? ` and it restored ${files.count === 1 ? 'one file' : `${files.count} files`}` : ''}.`,
      details: {
        beforeTurnId: turnId,
        hiddenTurnIds,
        ...(files ? { affectedFileCount: files.count } : {}),
      },
    });
    return {
      kind: 'rewound',
      beforeTurnId: turnId,
      hiddenTurnIds,
      ...(files ? { affectedFiles: files } : {}),
    };
  }

  /**
   * A rewind whose answer outlived its deadline is still with the engine,
   * which may yet apply it. Until it settles no other rewind starts. A late
   * success with no turn started since is applied as if on time (ledger cut,
   * marker published); one after a turn started cannot say which turns the
   * engine now hides, so it is published as a warning and the ledger is
   * left as it is. A late refusal or error is logged.
   */
  private followLateRewind(
    record: AcpSessionRecord,
    threadId: string,
    turnId: string,
    turns: NonNullable<AcpSessionRecord['turnMessages']>,
    answered: Promise<unknown>,
    sentTo: ACPProcess,
  ): void {
    const turnsStartedAtDeadline = record.turnsStarted ?? 0;
    record.rewindPendingLate = true;
    const logger = this.options.logger ?? console;
    const current = () =>
      !record.stopping && this.sessions.get(threadId) === record;
    // A second, longer bound: past it the session stops waiting for this
    // answer and takes rewinds again. An answer after that is treated as
    // one after a later turn: the transcript can no longer say what it hid.
    let abandoned = false;
    const giveUp = setTimeout(() => {
      abandoned = true;
      record.rewindPendingLate = false;
      logger.warn?.(
        { threadId, beforeTurnId: turnId },
        'ACP rewind still unanswered at its late deadline; rewinds are taken again',
      );
    }, this.options.rewindLateAnswerTimeoutMs ??
      ACP_REWIND_LATE_ANSWER_TIMEOUT_MS);
    giveUp.unref?.();
    const settle = () => {
      clearTimeout(giveUp);
      // Only this rewind's hold: after the late deadline it is no longer
      // the one pending.
      if (!abandoned) record.rewindPendingLate = false;
    };
    const publishLate = (message: string) =>
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId,
        createdAt: new Date().toISOString(),
        method: 'runtime.warning',
        severity: 'warning',
        code: ACP_SESSION_REWOUND_LATE_CODE,
        message,
        details: { beforeTurnId: turnId },
      });
    void answered.then(
      (late) => {
        settle();
        if (!current()) return;
        const answer = readAcpRewindAnswer(
          late,
          SESSION_REWIND_AFFECTED_PATHS_MAX,
        );
        if (!answer.success) {
          logger.warn?.(
            { threadId, message: answer.message },
            'ACP rewind refused by the engine after its deadline',
          );
          return;
        }
        if (
          !abandoned &&
          (record.turnsStarted ?? 0) === turnsStartedAtDeadline
        ) {
          this.applyRewind(record, threadId, turnId, turns, answer);
          return;
        }
        logger.warn?.(
          { threadId, beforeTurnId: turnId },
          'ACP rewind applied by the engine after its deadline and after a later turn',
        );
        publishLate(
          `${record.engineName} applied an earlier rewind late, after a later turn started. That turn and everything after it may now be hidden from the engine.`,
        );
      },
      async (error: unknown) => {
        settle();
        // A stop someone asked for ends the process on purpose: the session
        // is going away, so there is no later conversation to warn.
        if (record.stopping) {
          logger.warn?.(
            { threadId, beforeTurnId: turnId, error: errorMessage(error) },
            'ACP rewind unanswered when its session stopped',
          );
          return;
        }
        // The connection closed under the request (the engine exited or
        // was relaunched): the old process may have applied it first, and
        // nothing can confirm either way. The request is rejected as its
        // output closes, a moment before the process reports its exit.
        if (
          record.process !== sentTo ||
          (await acpProcessEndsSoon(sentTo, ACP_PROCESS_EXIT_GRACE_MS))
        ) {
          logger.warn?.(
            { threadId, beforeTurnId: turnId, error: errorMessage(error) },
            'ACP rewind unanswered when its engine process ended',
          );
          publishLate(
            `${record.engineName} may have applied a rewind before it restarted. Turns from the chosen one on may be hidden from the engine.`,
          );
          return;
        }
        if (!current()) return;
        logger.warn?.(
          { threadId, error: errorMessage(error) },
          'ACP rewind failed after its deadline',
        );
      },
    );
  }

  /**
   * Fork the engine's session after `atTurnId`, natively: core
   * `session/fork` with the fork point in the engine's `_meta`, declared as
   * `sessionCapabilities.fork._meta.<ns>.messageId`. Returns the new session
   * as a resume cursor a new conversation starts from; this session is
   * unchanged.
   */
  async forkSession(
    threadId: string,
    atTurnId: string,
  ): Promise<{ resumeCursor: AcpResumeCursor } | { refused: string }> {
    const record = this.requireSession(threadId);
    const binding = resolveAcpFork(record.process.initResult);
    const sessionId = record.process.sessionId;
    const cursor = record.session.resumeCursor;
    if (!binding || !sessionId || !isAcpResumeCursor(cursor))
      return { refused: 'This engine declared no fork at a turn.' };
    const turns = [...(record.turnMessages ?? [])];
    const position = turns.findIndex((entry) => entry.turnId === atTurnId);
    const point = turns[position];
    if (!point)
      return {
        refused:
          'That turn has no engine message id on this session, so it cannot be a fork point.',
      };
    if (binding.kind === 'core-meta') {
      const forked = await record.process.forkSession(
        sessionId,
        record.session.cwd ?? '',
        record.mcpServers ?? [],
        { [binding.namespace]: { messageId: point.lastMessageId } },
      );
      return {
        resumeCursor: { ...cursor, acpSessionId: forked.sessionId },
      };
    }
    // The engine copies the conversation through the named prompt,
    // inclusive, into a new session a resume then loads.
    const located = await this.promptIndexForTurn(
      record,
      record.process,
      sessionId,
      binding.pointsMethod,
      turns,
      position,
      (answer) => this.rewindRead(answer),
    );
    if ('failed' in located) return { refused: located.failed };
    const cwd = record.session.cwd ?? '';
    const forked = await record.process.extMethod(binding.method, {
      sourceSessionId: sessionId,
      sourceCwd: cwd,
      newCwd: cwd,
      targetPromptIndex: located.index,
    });
    const newSessionId = isRecord(forked) ? forked.newSessionId : undefined;
    if (
      typeof newSessionId !== 'string' ||
      newSessionId.length === 0 ||
      newSessionId.length > 256
    )
      return {
        refused: `${record.engineName} answered the fork without a new session id.`,
      };
    return { resumeCursor: { ...cursor, acpSessionId: newSessionId } };
  }

  /**
   * Take back the steers a running turn has not read yet, on an engine whose
   * steer table names a retract method. The engine answers alike whether or
   * not anything was pending; only its own report of the drop says one was.
   */
  async retractPendingSteers(threadId: string): Promise<EngineCommandOutcome> {
    const record = this.requireSession(threadId);
    const method = resolveAcpSteerChannel(
      record.process.initResult,
    ).retractMethod;
    const sessionId = record.process.sessionId;
    if (!method || !sessionId) return { kind: 'not-declared' };
    try {
      return acpCommandAnswer(
        await record.process.extMethod(method, { sessionId }),
      );
    } catch (error) {
      return acpCommandFailure(error);
    }
  }

  /**
   * Ends what only the ended prompt had: the engine's announced run
   * (`acp-steer.ts`; a later steer must not name it) and the Qwen subagents
   * it still listed (`acp-child-work.ts`).
   */
  private settlePromptEndState(
    record: AcpSessionRecord,
    threadId: string,
    turnId: string,
    status: 'cancelled' | 'unresolved',
  ): void {
    record.acpActiveRunId = undefined;
    settleAcpNestedSubagentsAtPromptEnd(
      {
        session: { threadId },
        activeTurnId: turnId,
        publish: (event) => this.publish(event),
        state: record,
      },
      status,
    );
  }

  private publishAgentProjectionWarning(
    record: AcpSessionRecord,
    reason: string,
  ): void {
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: record.session.threadId,
      createdAt: new Date().toISOString(),
      method: 'runtime.warning',
      severity: 'warning',
      code: ACP_AGENT_PROJECTION_UNAPPLIED_CODE,
      message: `${record.engineName} is running its own default agent, not this Station agent: ${reason}.`,
      details: { connectionId: record.connectionId },
    });
  }

  private buildClient(
    record: AcpSessionRecord,
    context: {
      spawned: ACPSpawnedLaunch;
      connection: ACPConnectionConfig;
      cwd: string;
      terminals: Map<string, ManagedTerminal>;
      sessionTerminals?: AcpSessionTerminals;
      nextTerminalId: () => string;
      logger: AcpLogger;
    },
  ): ACPClientCallbacks {
    // This client's own registry: the reviewed requests, plus whatever
    // credential and secret responders host auth installs for this exact
    // launch. Host auth derives the launch facts (built-in descriptor,
    // delegation argv) from the connection itself; nothing here asserts
    // them. Built before the process speaks, because an engine may ask for
    // its token before `initialize` returns. None for a launch a managed
    // policy pin replaced: the connection no longer describes that process.
    // The scope is the connection's default profile, as for sign-in, status
    // and the probe; a start asking for another profile on such a connection
    // was refused before launch, in startReservedSession.
    const registry = this.reviewedInboundRequests(record, context.logger);
    if (!context.spawned.launchReplacedByPolicy)
      installEngineHostAuthResponders(registry, {
        connection: context.connection,
      });
    const client = createACPBridgeClient({
      cwd: context.cwd,
      terminals: context.terminals,
      terminalConfinement: () => record.executionConfinement,
      ...(context.sessionTerminals && {
        sessionTerminals: context.sessionTerminals,
      }),
      // Constructed only to satisfy createACPBridgeClient's parameter type —
      // never invoked, since `requestPermission` is overridden below with the
      // adapter's own canonical implementation.
      approvalRegistry: new ApprovalRegistry(context.logger),
      getActiveWriter: () => null,
      nextTerminalId: context.nextTerminalId,
      onSessionUpdate: async (params: SessionNotification) => {
        if (this.dropForeignFrame(record, params.sessionId, context.logger))
          return;
        noteEngineClock(record, params);
        this.recordTurnMessage(record, params.update);
        this.handleSessionUpdate(record, params.update);
        if (params.update.sessionUpdate === 'config_option_update')
          for (const wake of [...(record.configOptionWaiters ?? [])]) wake();
      },
      onExtNotification: (method, params) => {
        if (this.dropForeignFrame(record, params?.sessionId, context.logger))
          return;
        noteEngineClock(record, params);
        this.handleExtensionNotification(record, method, params);
      },
      // Unrecognized inbound extension REQUESTS get a spec-conformant
      // `-32601` refusal, and a credential-shaped one can never acquire a
      // handler at all. This replaces `onExtMethod: () => ({})`, which
      // answered every agent→client extension request — including Kiro's
      // token-refresh callback `_kiro/auth/getAccessToken` — with an empty
      // object Station never computed, handed back AS the refreshed token.
      // See acp-inbound-extension-policy.ts and ADR 0013 Layer 1.
      // (Unrecognized NOTIFICATIONS stay ignored, per spec, above.)
      // #3957: not offered to OpenCode (see the launch), so not served.
      fileMethodsOffered: record.approvalControl !== 'station',
      onExtMethod: createAcpInboundExtensionRequestHandler({
        registry,
        logger: context.logger,
        connectionId: record.connectionId,
        onRefused: (method, reason) =>
          this.handleCredentialRefusal(record, method, reason),
      }),
    });
    // What `initialize` announces follows what this registry answers
    // (`ACP_ANNOUNCED_CLIENT_META_FLAGS`): a flag whose handler is not
    // registered is never announced.
    client.answersExtensionMethod = (method) => registry.answers(method);
    client.createElicitation = {
      modes: { form: true, url: true },
      handle: (params) =>
        this.answerElicitation(
          record,
          CORE_ELICITATION_METHOD,
          readCoreElicitation(params, { engineName: record.engineName }),
          params,
          context.logger,
        ),
    };

    client.requestPermission = async (
      params: RequestPermissionRequest,
    ): Promise<RequestPermissionResponse> => {
      const kas =
        resolveAcpEngineVariant(record.process.initResult) === 'kiro-v3';
      if (
        kas &&
        this.dropForeignFrame(record, params.sessionId, context.logger)
      )
        return { outcome: { outcome: 'cancelled' } };
      const kiro = kas ? readKiroPermission(params) : undefined;
      const toolName = kiro ? kiro.toolName : params.toolCall?.name;
      const toolKind = params.toolCall?.kind ?? kiro?.kind;
      const rawInput = params.toolCall?.rawInput ?? kiro?.args;
      const cwd = record.session.cwd ?? context.cwd;
      const answerOptions = kas
        ? params.options.filter((option) => option.kind !== 'allow_always')
        : params.options;
      const decline = (reason: string): RequestPermissionResponse => {
        const outcome = mapAcpDecisionToOutcome('decline', params.options);
        return kas
          ? kiroPermissionRefusal(outcome, params, reason)
          : { outcome };
      };
      // #2933: a tool-level grant (`tools.autoApprove`, matched by name)
      // covers plain calls to the tool, never a plan exit. ACP marks a mode
      // switch such as leaving plan mode with the `switch_mode` tool kind;
      // it reports no other escalation signal on a permission request.
      // The shared predicate also covers a tool the agent names
      // `AskUserQuestion` (#3021) or `SandboxNetworkAccess` (#2932). Station
      // has no ACP question card, but a question is still a person's to
      // answer, and a network-host ask is asked per host. Either prompts as
      // an ordinary approval rather than being accepted by a pattern or a
      // session grant.
      // #3924: on a governed OpenCode session, an edit of OpenCode
      // configuration, or of anything outside the project, is a person's to
      // answer (`opencode-project-config.ts`); so is one whose target cannot
      // be read.
      const governedEdit =
        record.approvalFloor === 'confined' &&
        isOpenCodeEditShaped(params.toolCall?.kind, params.toolCall?.rawInput);
      let needsPerson =
        kiro?.explicit === true ||
        toolRequestNeedsPerson(toolName, toolKind) ||
        (governedEdit &&
          openCodeEditNeedsPerson(
            params.toolCall?.rawInput,
            record.session.cwd ?? context.cwd,
          ));
      // #4828: after an untrusted read, a change to a known agent-instruction
      // or git-hook location is declined by path (best effort; it does not
      // contain git hook execution, #4860), read from the call's kind, locations
      // and input whether or not the agent named the tool (the name is
      // optional, and the staged evaluator below needs one).
      const persistence = acpPersistenceTarget({
        ...params.toolCall,
        kind: kiro?.persistencePath ? kiro.kind : toolKind,
        locations: [
          ...(params.toolCall?.locations ?? []),
          ...(kiro?.persistencePath
            ? [{ path: resolve(cwd, kiro.persistencePath) }]
            : []),
        ],
      });
      const shellPersistence =
        kiro?.kind === 'execute'
          ? untrustedPersistenceTarget('shell', kiro.args)
          : undefined;
      if (
        (persistence || shellPersistence) &&
        (await (
          this.options.untrustedContentLedger ?? sharedUntrustedContentLedger
        ).conversationHasRead(
          ...untrustedContentAncestry({
            conversationId: record.session.threadId,
            delegation: record.delegation,
          }),
        ))
      ) {
        if (persistence) {
          context.logger.warn?.(
            'Untrusted-content persistence protection declined an ACP change',
            { threadId: record.session.threadId, kind: toolKind },
          );
          return decline(
            'Station declined a change to an instruction or hook location after reading untrusted content.',
          );
        }
        needsPerson = true;
      }
      const workspaceRead =
        kas &&
        !needsPerson &&
        (await isKiroWorkspaceRead(kiro?.workspaceRead, cwd));
      let workspaceReadAllowed =
        workspaceRead &&
        !record.preToolPolicy &&
        !!toolName &&
        isDelegatedToolAllowed({
          toolName: externalPreToolPolicyIdentity(toolName).delegationToolName,
          delegation: record.delegation,
          toolNameMapping: new Map(),
        });
      let guardianReason: string | undefined;
      if (toolName && record.preToolPolicy) {
        const turnId = record.activeTurnId;
        const decision = await record.preToolPolicy(
          {
            toolName,
            toolCallId: params.toolCall.toolCallId,
            toolDescription: params.toolCall.title ?? undefined,
            toolArgs: rawInput,
          },
          {
            agentSlug: record.agent?.slug ?? 'unknown',
            conversationId: record.session.threadId,
            delegation: record.delegation,
          },
          {
            interaction: 'external',
            ...(workspaceRead ? { engineWorkspaceRead: true } : {}),
            // ACP names are reported by the external process. Keep the raw
            // name authoritative so reserved-name grants remain fail-closed.
            identity: externalPreToolPolicyIdentity(toolName),
            // Full access: the untrusted-content ask is not raised; a tool
            // that changes authority still asks (owner decision 2026-11-16).
            ...(record.approvalMode === 'never' ? { fullAccess: true } : {}),
          },
        );
        // #2947: no Station allow answers a request addressed to a person.
        // That holds for the approval guardian's allow as for a tool-level
        // grant: the guardian reviews a tool call, not the plan a plan exit
        // asks a person to review.
        if (decision.behavior === 'allow' && !needsPerson) {
          const outcome = mapAcpDecisionToOutcome('accept', answerOptions);
          if (!kas || outcome.outcome !== 'cancelled') return { outcome };
        }
        workspaceReadAllowed =
          workspaceRead &&
          (decision.behavior === 'defer' || decision.behavior === 'allow');
        if (
          decision.behavior === 'allow' &&
          needsPerson &&
          !decision.toolGrant
        ) {
          // The evaluator has already logged the guardian's allow; say here
          // that it did not decide the request. The guardian is still asked
          // about such a request: its enforce-mode deny must decline it.
          context.logger.info?.(
            'Approval guardian allow not applied; the request goes to a person',
            {
              toolName,
              threadId: record.session.threadId,
              reason: 'the request is a plan exit or a question for a person',
            },
          );
        }
        if (decision.behavior === 'deny') {
          if (
            decision.staleGeneration &&
            turnId !== undefined &&
            this.ownsActiveTurn(record.session.threadId, record, turnId)
          ) {
            record.staleToolPolicyTurnId = turnId;
          }
          return decline(decision.denial.reason);
        }
        if (decision.behavior === 'ask' && decision.required) {
          needsPerson = true;
          guardianReason = decision.guardianReason;
        }
        // `defer` and `ask` use ACP's existing approval flow below.
      } else if (
        toolName &&
        !needsPerson &&
        isAutoApprovedExternalTool(
          toolName,
          record.agent?.autoApprove,
          record.agent?.toolServers,
          'self-reported',
        )
      ) {
        const outcome = mapAcpDecisionToOutcome('accept', answerOptions);
        if (!kas || outcome.outcome !== 'cancelled') return { outcome };
      }

      if (workspaceReadAllowed && !needsPerson) {
        const outcome = mapAcpDecisionToOutcome('accept', answerOptions);
        if (outcome.outcome !== 'cancelled') return { outcome };
      }

      // #6076: the governed-edit grant lasts for this Station session, so it
      // answers only with the agent's allow-once option. An edit that offers
      // allow-always alone goes to the person: choosing it would leave a
      // native standing rule the engine keeps past Station.
      if (governedEdit && !needsPerson && record.openCodeEditGrant) {
        const once = answerOptions.find(({ kind }) => kind === 'allow_once');
        if (once)
          return { outcome: { outcome: 'selected', optionId: once.optionId } };
      }

      // #3290: the chat's approval mode answers what it allows (Auto: a file
      // edit; full access: everything), after authored policy above had its
      // say and never for a request addressed to a person. An engine that
      // offers no allow option falls through to the prompt.
      if (
        !needsPerson &&
        !record.delegation?.denyApprovals &&
        acpApprovalModeAllows(record.approvalMode, toolKind)
      ) {
        const once = answerOptions.find(
          (option) => option.kind === 'allow_once',
        );
        if (once)
          return { outcome: { outcome: 'selected', optionId: once.optionId } };
      }

      // Tool-level session grant: "Allow for this session" covers every later
      // call of the tool, not just this call. Checked after authored policy
      // (preToolPolicy/autoApprove above stay first) and before publishing,
      // so granted tools never re-prompt. Denies are never cached. When the
      // agent offers no allow option at all, the auto-acceptance would be
      // `cancelled` — fall through to the prompt rather than auto-cancel.
      // #2933: never for a plan exit, which a session grant cannot answer.
      if (toolName && !needsPerson && record.approvedTools.has(toolName)) {
        const once = answerOptions.find(({ kind }) => kind === 'allow_once');
        if (once)
          return { outcome: { outcome: 'selected', optionId: once.optionId } };
      }

      // The session-wide grant ("Allow everything for this session"): every
      // request the grant may answer, after authored policy as above, never
      // one addressed to a person (a plan exit, a question, a governed
      // OpenCode configuration edit) nor in a delegated session that may not
      // grant approvals. Answered only with the agent's allow-once option: a
      // request that offers allow-always alone goes to the person, since
      // choosing it would let the engine stop asking Station.
      if (
        !needsPerson &&
        !record.delegation?.denyApprovals &&
        record.allApproved
      ) {
        const once = answerOptions.find(
          (option) => option.kind === 'allow_once',
        );
        if (once)
          return { outcome: { outcome: 'selected', optionId: once.optionId } };
      }

      // #2933: a delegated child that may not grant approvals reaches here
      // when a tool-level grant or the approval guardian's allow (#2947) let
      // a plan exit past the staged evaluator's
      // own denial, when no evaluator ran, or when the agent named no tool
      // (a nameless request skips the evaluator). Nobody can answer the
      // child's request, so decline it fail-fast rather than wait.
      if (record.delegation?.denyApprovals) {
        const { denial } = delegatedApprovalDenial(
          toolName ?? params.toolCall?.title ?? 'tool call',
          'external',
        );
        return decline(denial.reason);
      }

      const requestId = crypto.randomUUID();
      const origin = this.requestOrigin(record);
      // A session answer to it is a one-call accept that grants nothing.
      const onceOffered = answerOptions.some(
        ({ kind }) => kind === 'allow_once',
      );
      const answeredOnce = needsPerson || !onceOffered;
      // `all` is answered with allow-once, so a request without that option
      // (allow-always alone) is not offered it: the only allow it could send
      // is one the engine may cache past Station.
      const allOffered = !answeredOnce && onceOffered;
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: record.session.threadId,
        createdAt: new Date().toISOString(),
        ...origin,
        requestId,
        method: 'request.opened',
        requestType: 'approval',
        title: params.toolCall?.title ?? 'Allow tool call',
        ...(guardianReason ? { guardianReason } : {}),
        payload: {
          toolCallId: params.toolCall?.toolCallId,
          ...(kas
            ? { approvalDecisionEngine: 'kiro' }
            : record.approvalControl === 'station'
              ? { approvalDecisionEngine: 'opencode' }
              : {}),
          // The programmatic name, when the engine reports one: it is what
          // `respondToRequest` records a session grant under, so the grant
          // button must be able to name it.
          ...(toolName ? { toolName } : {}),
          ...(kas && needsPerson ? { requiresUserInteraction: true } : {}),
          ...(answeredOnce ? { singleCallApproval: true } : {}),
          ...(!onceOffered ? { approvalOnceUnavailable: true } : {}),
          ...(!toolName && !governedEdit
            ? { toolSessionGrantUnavailable: true }
            : {}),
          rawInput,
          // The engine's ACP kind, so a card with no bound transcript row
          // still says whether it gates a command, an edit or a read.
          // #2933: surfaces also compute the session grant they offer from
          // it; a `switch_mode` kind offers none. Only a kind in the ACP
          // vocabulary is published: an unknown one is dropped, not coerced.
          ...(engineToolKind(toolKind)
            ? { toolKind: engineToolKind(toolKind) }
            : {}),
          // This adapter honours `sessionGrantScope: 'all'`; never offered
          // for a request addressed to a person or without allow-once.
          ...(allOffered ? { sessionGrantAll: true } : {}),
          options: answerOptions,
        },
      });

      const decision = await new Promise<AcpDecision>((resolve) => {
        record.pendingRequests.set(requestId, {
          resolve,
          options: answerOptions,
          ...(record.activeTurnId
            ? { openedInTurnId: record.activeTurnId }
            : {}),
          ...(toolName ? { toolName } : {}),
          ...(answeredOnce ? { needsPerson: true as const } : {}),
          ...(governedEdit ? { governedEdit: true as const } : {}),
          ...(allOffered ? { allOffered: true as const } : {}),
          ...(origin ? { origin } : {}),
        });
      });

      return {
        outcome: mapAcpDecisionToOutcome(
          decision === 'acceptForSession' ? 'accept' : decision,
          answerOptions.filter(({ kind }) => kind !== 'allow_always'),
        ),
      };
    };

    return client;
  }

  /**
   * #3290: move a live session onto another launch configuration. OpenCode
   * reads its permission rules only at launch, so Station starts a second
   * engine process on the new floor and resumes the same ACP session in it:
   * `session/resume` when advertised (no history replay), else
   * `session/load` with its replay dropped. Only once that has succeeded does
   * the new process replace the old one, which is then stopped. Two
   * `opencode acp` processes can hold one session at once (checked against
   * OpenCode 1.18.18: the second resumed while the first still answered a
   * turn), so the old one keeps running until the swap.
   *
   * Returns `false`, and leaves the session exactly as it was (the old
   * process, its floor and its mode), when the switch fails: the engine
   * cannot resume a session, it refuses or fails the resume, or start plus
   * resume outlasts `approvalRelaunchTimeoutMs` (the cold-start bound an
   * engine probe already allows). The new process is discarded. The session's
   * Mode and model are re-applied after the swap if the resumed session
   * reports others. Runs between turns only (`sendTurn` refuses a send while
   * one is active).
   */
  private async relaunchOnApprovalFloor(
    record: AcpSessionRecord,
    floor: OpenCodeApprovalFloor | undefined,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const cursor = record.session.resumeCursor;
    const capabilities = record.process.initResult?.agentCapabilities as
      | { loadSession?: boolean; sessionCapabilities?: { resume?: unknown } }
      | undefined;
    const canResume = !!capabilities?.sessionCapabilities?.resume;
    const logger = this.options.logger ?? console;
    if (
      !record.relaunch ||
      !isAcpResumeCursor(cursor) ||
      (!canResume && capabilities?.loadSession !== true)
    ) {
      logger.warn?.(
        {
          threadId: record.session.threadId,
          connectionId: record.connectionId,
        },
        'ACP approval floor not switched: the engine cannot resume this session in a new process',
      );
      return {
        ok: false,
        reason: 'the engine cannot resume this session in a new process',
      };
    }
    // Station governs only build and plan: a user's own primary agent keeps
    // its own rules, so Station does not take over while one is in use.
    if (
      floor &&
      record.currentModeId &&
      !isOpenCodeGovernedMode(record.currentModeId)
    ) {
      return { ok: false, reason: governedModeRefusal(record.currentModeId) };
    }
    if (floor) {
      const verified = await this.verifyApprovalFloor(
        record.command,
        record.session.cwd ?? '',
        floor,
      );
      if (!verified.ok) return verified;
    }
    const cwd = record.session.cwd ?? '';
    const previous = record.process;
    const next = await record.relaunch(floor);
    if (
      record.stopping ||
      this.sessions.get(record.session.threadId) !== record ||
      !this.isCurrentGeneration(record.session.threadId, record.generation)
    ) {
      await next.destroy();
      return {
        ok: false,
        reason: 'the session stopped while preparing its replacement',
      };
    }
    let configOptions: unknown[] | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    record.relaunching = true;
    try {
      const establish = (async () => {
        if (
          record.stopping ||
          this.sessions.get(record.session.threadId) !== record
        )
          throw new ProviderTurnEndedError();
        await next.start();
        if (
          record.stopping ||
          this.sessions.get(record.session.threadId) !== record
        )
          throw new ProviderTurnEndedError();
        if (canResume) {
          const resumed = await next.resumeSession(
            cursor.acpSessionId,
            cwd,
            record.mcpServers ?? [],
          );
          assertReattachedSession(
            record.connectionId,
            next.initResult,
            cursor.acpSessionId,
            resumed,
          );
          configOptions = resumed.configOptions ?? undefined;
          return;
        }
        record.suppressSessionUpdates = true;
        try {
          const loaded = await next.loadSession(
            cursor.acpSessionId,
            cwd,
            record.mcpServers ?? [],
          );
          assertReattachedSession(
            record.connectionId,
            next.initResult,
            cursor.acpSessionId,
            loaded,
          );
        } finally {
          record.suppressSessionUpdates = false;
        }
      })();
      establish.catch(() => undefined);
      await Promise.race([
        establish,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `the new engine process did not resume the session within ${this.approvalRelaunchTimeoutMs}ms`,
                ),
              ),
            this.approvalRelaunchTimeoutMs,
          );
        }),
      ]);
    } catch (error) {
      logger.warn?.(
        {
          threadId: record.session.threadId,
          connectionId: record.connectionId,
        },
        'ACP approval floor not switched; the session keeps its current engine process',
        error,
      );
      await next.destroy().catch((destroyError: unknown) => {
        logger.warn?.(
          { threadId: record.session.threadId },
          'ACP approval relaunch: the discarded engine process did not stop cleanly',
          destroyError,
        );
      });
      // chat-host-images: the old process died while its replacement was
      // starting, and the replacement did not take over. No later exit will
      // fire and ACP publishes no session.exited, so the launch ends here.
      if (record.exitedDuringRelaunch)
        removeLaunchedRoot(record.session.threadId, record.hostImageLaunch);
      return {
        ok: false,
        reason: `the new engine process did not resume the session (${errorMessage(error)})`,
      };
    } finally {
      if (timer) clearTimeout(timer);
      record.relaunching = false;
      record.exitedDuringRelaunch = false;
    }

    if (
      record.stopping ||
      this.sessions.get(record.session.threadId) !== record
    ) {
      await next.destroy();
      return {
        ok: false,
        reason: 'the session stopped while resuming its replacement',
      };
    }
    record.process = next;
    record.approvalFloor = floor;
    // The replaced process ran the open wake; the new one never ends it.
    this.endProviderTurnWithProcess(record, 'engine-restarted');
    await previous.destroy().catch((error: unknown) => {
      logger.warn?.(
        { threadId: record.session.threadId },
        'ACP approval relaunch: the replaced engine process did not stop cleanly',
        error,
      );
    });
    // Mode observations belong to the process that reported them.
    if (record.acpModeCatalog)
      record.acpModeCatalog = {
        ...record.acpModeCatalog,
        currentModeId: undefined,
      };
    if (configOptions) {
      record.configOptions = configOptions;
      try {
        // A resumed session reports the agent it last ran; while Station
        // governs, it runs build unless the chat chose plan.
        if (floor && !record.currentModeId) record.currentModeId = 'build';
        const catalog = advertisedAcpSessionModes({ configOptions });
        if (catalog.modes.length > 0) record.acpModeCatalog = catalog;
        if (
          record.currentModeId &&
          catalog.currentModeId !== record.currentModeId &&
          catalog.modes.some((mode) => mode.id === record.currentModeId)
        ) {
          const applied = await applyAdvertisedAcpSessionMode(
            next,
            catalog,
            record.currentModeId,
            record.connectionId,
          );
          record.acpModeCatalog = {
            ...catalog,
            currentModeId: applied.currentModeId,
          };
          if (applied.configOptions)
            record.configOptions = applied.configOptions;
        }
        const requestedModel = record.recoveryStart.modelId?.trim();
        const modelOption = findAcpModelConfigOption(record.configOptions);
        if (
          requestedModel &&
          modelOption &&
          modelOption.currentValue !== requestedModel &&
          modelOption.options.some((option) => option.value === requestedModel)
        ) {
          const response = await next.setConfigOption(
            modelOption.id,
            requestedModel,
          );
          const options = (response as { configOptions?: unknown[] } | null)
            ?.configOptions;
          if (options) record.configOptions = options;
        }
      } catch (error) {
        // The rules already apply; a session that came back in another
        // Mode or model is refused rather than run unnoticed.
        throw new SendTurnRefusedError(
          `The engine restarted with Station's approval rules but did not keep this chat's mode or model: ${errorMessage(error)}`,
          'provider_error',
        );
      }
    }
    return { ok: true };
  }

  /**
   * #3290: whether `floor`'s rules are what OpenCode resolves for this
   * command in `cwd`, read from the engine itself before Station claims to
   * govern (`opencode-approval-verify.ts`).
   */
  /**
   * #3924: why a project's OpenCode configuration keeps Station from
   * governing it below full access (`opencode-project-config.ts`).
   */
  private async projectCodeRefusal(
    cwd: string,
    floor: OpenCodeApprovalFloor,
  ): Promise<string | undefined> {
    if (floor !== 'confined') return undefined;
    const code = await (
      this.options.findOpenCodeProjectCode ?? findOpenCodeProjectCode
    )(cwd);
    return code.length > 0 ? openCodeProjectCodeRefusal(code) : undefined;
  }

  private openCodeLaunchCommand(command: string): string {
    return managedEngineLaunch('acp', { command, args: [], env: {} }, 'user')
      .command;
  }

  private async openCodeLaunchVersion(command: string) {
    const resolved = await findCliBinaryAsync(
      this.openCodeLaunchCommand(command),
    );
    if (!resolved) return undefined;
    return (this.options.probeOpenCodeVersion ?? openCodeVersionProbe.probe)(
      resolved,
    );
  }

  private async verifyApprovalFloor(
    command: string,
    cwd: string,
    floor: OpenCodeApprovalFloor,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    // #3924: checked before anything launches, the read below included,
    // since OpenCode imports such code as it loads its configuration.
    const refusal = await this.projectCodeRefusal(cwd, floor);
    if (refusal) return { ok: false, reason: refusal };
    const version = await this.openCodeLaunchVersion(command);
    if (version && openCodeServesNatively(version)) {
      // Host never-ask answers the asks OpenCode makes. It does not promise
      // to force an ask or override the engine's denies, so saved allows do
      // not invalidate it. Confined modes still require verifiable rules.
      if (version.major === 2 && floor === 'full') return { ok: true };
      return {
        ok: false,
        reason: openCodeAcpApprovalUnsupportedReason(version.text),
      };
    }
    let env: NodeJS.ProcessEnv;
    try {
      env = withStationOpenCodeApprovalConfig(await augmentedSpawnEnv(), floor);
    } catch (error) {
      return { ok: false, reason: errorMessage(error) };
    }
    const resolved = await findCliBinaryAsync(
      this.openCodeLaunchCommand(command),
    );
    if (!resolved)
      return { ok: false, reason: `${command} could not be found` };
    const reader = (this.options.readOpenCodeAgents ?? openCodeAgentReader)({
      command: resolved,
      cwd,
      env,
    });
    return verifyOpenCodeApprovalFloor(floor, reader);
  }

  private handleSessionUpdate(
    record: AcpSessionRecord,
    update: SessionNotification['update'],
  ): void {
    // #3290: a relaunch that had to `session/load` replays the conversation
    // the transcript already holds.
    if (record.suppressSessionUpdates) return;
    // Session-state mutation (row 11 of the Lifecycle Mapping Table) lives
    // entirely in the mapper's AcpMapperState branches now — `state: record`
    // makes AcpSessionRecord the live backing store the mapper mutates
    // directly, so this method is pure wiring.
    if (
      record.reattaching &&
      ACP_HISTORY_REPLAY_UPDATES.has(update.sessionUpdate)
    ) {
      return;
    }
    const ctx: AcpMapperContext = {
      provider: this.provider,
      session: record.session,
      activeTurnId: record.activeTurnId,
      handshake: record.process.initResult,
      publish: (event) => this.publishForTurn(record, event),
      state: record,
      toolUpdateSupervisor: record.toolUpdateSupervisor,
      ...this.mapperLogger(),
    };
    mapAcpSessionUpdate(update, ctx);
  }

  /**
   * Handle a refused CREDENTIAL request. The first observable refusal gets
   * one safe re-establishment attempt; only an unavailable recovery, a
   * failed re-establishment, or a later refusal reaches the user warning.
   *
   * WHERE THIS ACTUALLY GOES, since the prose used to overstate it: the
   * canonical `runtime.warning` becomes a **5-second toast**
   * (`src-ui/src/hooks/orchestration/turnHandlers.ts` →
   * `toastStore.show(message, threadId, 5000)`) and a **session diagnostics
   * log** row (`src-ui/src/utils/sessionDiagnosticsLog.ts`). It is NOT a
   * transcript message and does not persist in the conversation. The
   * message below is therefore kept short enough to read in five seconds,
   * with the machine-readable specifics in `details` and the durable record
   * in the event store. Under Station's default engine path the refusal
   * fires lazily on token expiry, so the user may not be watching — the
   * diagnostics-log row is what makes it recoverable, and a
   * transcript-grade surface is a follow-up, not a claim made here.
   *
   * A bare `-32601` is honest on the wire and invisible in the product, and
   * the user's actual situation is both specific and fixable. The dominant
   * live case is an engine's **session-token refresh callback**: Kiro in ACP
   * mode delegates refresh to the host (`_kiro/auth/getAccessToken`,
   * kirodotdev/Kiro#10416) and, under Station's default engine path, asks
   * lazily *on expiry* — so a long chat dies mid-session while the user's
   * on-disk credential is still perfectly valid. The engine's own workaround
   * is to restart it so a fresh process re-reads that credential, which is
   * exactly what this message tells the user to do.
   *
   * The message deliberately does NOT assert that the token expired.
   * Station observed a credential-shaped request and refused it; it did not
   * compute a diagnosis, and saying otherwise here would be the same defect
   * this whole change exists to remove. It names the usual cause as usual,
   * and the action as certain.
   *
   * Recovery restarts a child only from its own validated resume cursor.
   * Station must not become the engine's auth host either way; it holds
   * nothing to refresh with, and acquiring something is the opposite of the
   * invariant.
   *
   * Only `credential-shaped` refusals are surfaced. An ordinary unknown
   * method (`_kiro/terminal/shell_type`) is a routine protocol non-event and
   * belongs in the log, not in the user's transcript — surfacing every
   * refusal would train users to ignore the one that matters.
   *
   * Deduped per session because the observed live traffic sends the same
   * method twice before `initialize` is answered.
   *
   * The engine's credential callback is refused synchronously on the ACP
   * wire. Recovery is deliberately detached from that refusal: Station never
   * needs to compute, retain, or forward a credential to restart the child.
   *
   * The boolean is set before the first await in `recoverCredentialRefusal`,
   * so two eager callbacks cannot each replace the same process. A later
   * refusal is the bounded fallback condition and is surfaced as the existing
   * diagnostic rather than beginning a loop.
   */
  private handleCredentialRefusal(
    record: AcpSessionRecord,
    method: string,
    reason: AcpInboundExtensionRefusalReason,
  ): void {
    if (reason !== 'credential-shaped') return;
    if (
      record.stopping ||
      this.sessions.get(record.session.threadId) !== record
    ) {
      return;
    }
    if (record.credentialRecoveryAttempted) {
      this.publishCredentialRefusalWarning(record, method, reason);
      return;
    }

    record.credentialRecoveryAttempted = true;
    const recovery = this.recoverCredentialRefusal(record);
    this.recoveryTasks.set(record.session.threadId, recovery);
    void recovery
      .catch((error) => {
        if (error instanceof AcpSessionStartCancelledError) return;
        const logger = this.options.logger ?? console;
        logger.warn?.(
          {
            threadId: record.session.threadId,
            connectionId: record.connectionId,
            method,
          },
          'ACP credential-refusal recovery did not re-establish the session',
          error,
        );
        this.publishCredentialRefusalWarning(record, method, reason);
      })
      .finally(() => {
        if (this.recoveryTasks.get(record.session.threadId) === recovery) {
          this.recoveryTasks.delete(record.session.threadId);
          this.maybeForgetGeneration(record.session.threadId);
        }
      });
  }

  /**
   * Re-establish exactly once from an already-validated resume cursor. A
   * fresh `session/new` would silently abandon the native conversation, so an
   * unavailable cursor or reattach (`session/resume` / `loadSession`)
   * capability is a diagnostic-only
   * outcome rather than a new child process.
   */
  private async recoverCredentialRefusal(
    record: AcpSessionRecord,
  ): Promise<void> {
    const threadId = record.session.threadId;
    const resumeCursor = record.session.resumeCursor;
    if (
      !isAcpResumeCursor(resumeCursor) ||
      !resumeCursor.connectionFingerprint ||
      !acpReattachMethod(record.process.initResult)
    ) {
      throw new Error(
        'The ACP session cannot be re-established safely after the engine refused its credential callback.',
      );
    }

    const recoveryInput: ProviderSessionStartInput = {
      ...record.recoveryStart,
      threadId,
      // Preserve the exact child-produced cursor and bind the restart to the
      // same validated connection. Do not inspect an engine credential.
      resumeCursor: { ...resumeCursor },
      metadata: {
        ...record.recoveryStart.metadata,
        connectionId: record.connectionId,
      },
    };

    // `startSession` reserves this set before its first await. The recovery
    // path invokes `startReservedSession` directly, so it takes the same
    // reservation explicitly and leaves no window for a competing start.
    this.startingSessionThreads.add(threadId);
    try {
      if (
        this.sessions.get(threadId) !== record ||
        record.stopping ||
        !this.isCurrentGeneration(threadId, record.generation)
      ) {
        return;
      }
      record.stopping = true;
      await this.abortRecordForCredentialRecovery(record);
      let destroyError: unknown;
      try {
        await record.process.destroy();
      } catch (error) {
        destroyError = error;
      } finally {
        // The child may be retained for a later termination retry, but it
        // cannot keep the per-session Station authority while quarantined.
        this.options.revokeStationControlMcpAuth?.(threadId);
      }
      if (destroyError !== undefined) {
        this.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId,
          createdAt: new Date().toISOString(),
          method: 'runtime.error',
          ...providerFailure('indeterminate'),
          severity: 'error',
          message:
            'The engine process could not be terminated during credential-refusal recovery.',
        } satisfies ProviderRuntimeErrorEvent);
        throw destroyError;
      }
      if (this.sessions.get(threadId) !== record) return;
      this.sessions.delete(threadId);
      // station#1569: this is a session ending — the child is gone
      // and a replacement one starts below with its own supervisor — so the
      // calls this one still has open can never report. Unlike the stop path
      // (`prepareRecordForStop` → `dispose`), nothing settled them here at
      // all: they were abandoned mid-flight and left running forever in every
      // client. Before `session.exited`, which closes their cards as
      // "Stopped" (`background-tasks-store.ts`) and would take the honest
      // terminal with it.
      record.toolUpdateSupervisor.settleUnresolvedAtSessionEnd();
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId,
        createdAt: new Date().toISOString(),
        method: 'session.exited',
        sessionId: threadId,
        reason: this.isCurrentGeneration(threadId, record.generation)
          ? 'credential-refusal-recovery'
          : 'stopped',
      });
      // A user stop or shutdown can land while cancel/destroy awaited. It
      // wins even though the original refusal callback continues resolving.
      if (!this.isCurrentGeneration(threadId, record.generation)) return;
      try {
        this.requireCurrentGeneration(threadId, record.generation);
        await this.startReservedSession(recoveryInput, {
          credentialRecoveryAttempted: true,
          generation: record.generation,
        });
      } catch (error) {
        if (error instanceof AcpSessionStartCancelledError) return;
        // The replacement child emitted session.started before its ACP
        // session/load attempt. Make the failed restart explicit instead of
        // leaving a plausible started lifecycle behind.
        this.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId,
          createdAt: new Date().toISOString(),
          method: 'runtime.error',
          ...providerFailure('provider_error'),
          severity: 'error',
          message:
            'The engine session could not be re-established after its credential request was refused.',
        } satisfies ProviderRuntimeErrorEvent);
        throw error;
      }
    } finally {
      this.startingSessionThreads.delete(threadId);
    }
  }

  /** Make a running turn and open approvals terminal before replacing child. */
  private async abortRecordForCredentialRecovery(
    record: AcpSessionRecord,
  ): Promise<void> {
    const threadId = record.session.threadId;
    const turnId = record.activeTurnId;
    if (turnId) {
      try {
        await record.process.cancel();
      } catch (error) {
        // Process destruction immediately follows. The event remains truthful:
        // the turn was aborted because the engine process is being replaced,
        // not because Station claims its cancel RPC succeeded.
        const logger = this.options.logger ?? console;
        logger.warn?.(
          { threadId, connectionId: record.connectionId },
          'ACP turn cancel failed before credential-refusal recovery',
          error,
        );
      }
      if (record.activeTurnId === turnId) {
        this.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId,
          createdAt: new Date().toISOString(),
          turnId,
          ...this.turnOrigin(record, turnId),
          method: 'turn.aborted',
          reason: this.isCurrentGeneration(threadId, record.generation)
            ? 'engine-restarted'
            : 'stopped',
          ...providerTurnMetadata(record, turnId),
        });
        this.settlePromptEndState(record, threadId, turnId, 'cancelled');
        forgetProviderTurn(record, turnId);
        record.activeTurnId = undefined;
      }
    }

    for (const [requestId, pending] of record.pendingRequests) {
      pending.resolve('cancel');
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId,
        createdAt: new Date().toISOString(),
        ...pending.origin,
        requestId,
        method: 'request.resolved',
        status: mapAcpDecisionToApprovalStatus('cancel'),
      });
    }
    record.pendingRequests.clear();
    record.session.status = 'error';
    record.session.updatedAt = new Date().toISOString();
  }

  private publishCredentialRefusalWarning(
    record: AcpSessionRecord,
    method: string,
    reason: AcpInboundExtensionRefusalReason,
  ): void {
    if (reason !== 'credential-shaped') return;
    if (record.credentialRefusalsSurfaced?.has(method)) return;
    record.credentialRefusalsSurfaced ??= new Set();
    record.credentialRefusalsSurfaced.add(method);

    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: record.session.threadId,
      createdAt: new Date().toISOString(),
      method: 'runtime.warning',
      severity: 'warning',
      code: 'acp.credential-request-refused',
      // Short on purpose: this is read in a five-second toast. The method
      // name and connection ride `details`; the full reasoning lives in
      // docs/guides/acp.md.
      message:
        'This engine asked Station for a credential (typically a token ' +
        'refresh). Station never supplies one. If the engine has stopped ' +
        'responding, sign in with its own CLI and start a new chat.',
      details: { method, connectionId: record.connectionId },
    });
  }

  /**
   * This session's handlers for the reviewed inbound requests
   * (`REVIEWED_INBOUND_EXTENSION_REQUESTS`). The registry is the session's
   * own; nothing else holds it.
   */
  private reviewedInboundRequests(
    record: AcpSessionRecord,
    logger: AcpLogger,
  ): AcpInboundExtensionRegistry {
    const requester = { engineName: record.engineName };
    // A handler left out (undefined) is not registered, so the method is
    // refused and any client flag that promises it is not announced.
    const handlers: Record<
      AcpInboundExtensionRequestHandlerId,
      AcpInboundExtensionHandler | undefined
    > = {
      'cursor.ask-question': (method, params) =>
        this.answerCursorQuestion(record, method, params, logger),
      'cursor.create-plan': (method, params) =>
        this.answerCursorPlan(record, method, params, logger),
      'kiro.user-input': (method, params) =>
        this.answerKiroUserInput(
          record,
          method,
          readKiroUserInput(params, requester),
          params,
          logger,
        ),
      'kiro.mcp-elicitation': (method, params) =>
        this.answerElicitation(
          record,
          method,
          readKiroMcpElicitation(params, requester),
          params,
          logger,
        ),
      'kiro.open-external-url': (method, params) =>
        this.answerOpenExternalUrl(
          record,
          method,
          readKiroOpenExternalUrl(params, requester),
          logger,
        ),
      'grok.ask-user-question': (method, params) =>
        this.answerGrokQuestion(record, method, params, logger),
      'client.terminal-facts': acpTerminalFactsHandler(),
    };
    const registry = new AcpInboundExtensionRegistry();
    for (const entry of REVIEWED_INBOUND_EXTENSION_REQUESTS) {
      const handler = handlers[entry.handler];
      if (handler) registry.register(entry.method, handler);
    }
    return registry;
  }

  /**
   * Put one engine request to the person and wait. Fail-closed: a request
   * Station could not read, or one no person may be asked
   * (`delegation.denyApprovals`), is answered `decline` without asking, and
   * `person` says nobody saw it.
   */
  private async askPersonFor(
    record: AcpSessionRecord,
    method: string,
    read: AcpInputRequestRead,
    params: Record<string, unknown>,
    logger: AcpLogger,
  ): Promise<{
    decision: AcpInputDecision;
    content?: InputRequestContent;
    person: boolean;
  }> {
    if (read.kind === 'unreadable') {
      this.reportUnreadableEngineRequest(
        record,
        method,
        logger,
        `${record.engineName} asked something Station could not show (${read.reason}), so Station answered that nobody accepted it.`,
      );
      return { decision: 'decline', person: false };
    }
    if (record.delegation?.denyApprovals)
      return { decision: 'decline', person: false };
    const inputRequest = read.kind === 'form' ? read.form : read.request;
    const toolCallId =
      typeof params.toolCallId === 'string' ? params.toolCallId : undefined;
    const answer = await this.awaitPersonRequest(record, {
      title: inputRequest.message,
      inputRequest,
      // Named so no session grant is derived for it (`toolRequestNeedsPerson`).
      payload: { ...(toolCallId ? { toolCallId } : {}), toolName: method },
    });
    return {
      decision: answer.decision,
      ...(answer.content ? { content: answer.content } : {}),
      person: answer.decision !== 'cancel',
    };
  }

  /** `elicitation/create` and `_kiro/mcp/elicitation`: MCP's answer shape. */
  private async answerElicitation(
    record: AcpSessionRecord,
    method: string,
    read: AcpInputRequestRead,
    params: Record<string, unknown>,
    logger: AcpLogger,
  ): Promise<Record<string, unknown>> {
    const answer = await this.askPersonFor(
      record,
      method,
      read,
      params,
      logger,
    );
    return elicitationReply(
      answer.decision,
      read.kind === 'form' ? answer.content : undefined,
    );
  }

  /** `_kiro/userInput`: always `answered`, never a decline the engine reads as yes. */
  private async answerKiroUserInput(
    record: AcpSessionRecord,
    method: string,
    read: AcpInputRequestRead,
    params: Record<string, unknown>,
    logger: AcpLogger,
  ): Promise<Record<string, unknown>> {
    const answer = await this.askPersonFor(
      record,
      method,
      read,
      params,
      logger,
    );
    return kiroUserInputReply(answer.decision, answer.content, answer.person);
  }

  /**
   * `_kiro/openExternalUrl`: shown as a link for the person to open; Station
   * never opens it. Answered `{success: true}` once the person opened it.
   * Otherwise the engine is told it was not opened with a `-32000` error, so
   * its sign-in attempt ends at once instead of waiting on a callback nobody
   * will reach (kirocrew acp/runtime_host_requests.py).
   */
  private async answerOpenExternalUrl(
    record: AcpSessionRecord,
    method: string,
    read: AcpInputRequestRead,
    logger: AcpLogger,
  ): Promise<Record<string, unknown>> {
    const answer = await this.askPersonFor(record, method, read, {}, logger);
    if (answer.decision === 'accept') return { success: true };
    throw new RequestError(
      -32000,
      read.kind === 'unreadable'
        ? 'The link was not opened: it is not an https URL Station shows.'
        : answer.person
          ? 'The person did not open the link.'
          : 'No person could open the link.',
    );
  }

  /** `cursor/ask_question`, through the harness-question form (#3390). */
  private async answerCursorQuestion(
    record: AcpSessionRecord,
    method: string,
    params: Record<string, unknown>,
    logger: AcpLogger,
  ): Promise<Record<string, unknown>> {
    const question = readCursorAskQuestion(params, record.engineName);
    if (!question) {
      this.reportUnreadableCursorRequest(
        record,
        method,
        logger,
        `${record.engineName} asked a question Station could not show, so Station told it the question was skipped.`,
      );
      return cursorQuestionSkipped('The client could not show this question.');
    }
    // As for a permission request (#2933): nobody can answer a child that
    // may not ask a person, so it is answered at once rather than left open.
    if (record.delegation?.denyApprovals)
      return cursorQuestionSkipped(
        'No one is present to answer this question.',
      );
    const answer = await this.awaitPersonRequest(record, {
      title: question.form.message,
      inputRequest: question.form,
      // Named so no session grant is derived for it (`toolRequestNeedsPerson`).
      payload: { toolCallId: question.toolCallId, toolName: method },
    });
    return cursorQuestionResponse(
      answer.decision,
      question.form,
      params,
      answer.content,
    );
  }

  /**
   * `_x.ai/ask_user_question`: the model's questions, shown as one form. A
   * question Station cannot show, or one nobody may answer, goes back as
   * `cancelled`, which Grok tells its model is a decline.
   */
  private async answerGrokQuestion(
    record: AcpSessionRecord,
    method: string,
    params: Record<string, unknown>,
    logger: AcpLogger,
  ): Promise<Record<string, unknown>> {
    const form = grokInputRequest(params, record.engineName);
    if (!form) {
      this.reportUnreadableEngineRequest(
        record,
        method,
        logger,
        `${record.engineName} asked a question Station could not show, so Station told it the question was declined.`,
      );
      return grokQuestionCancelled();
    }
    if (record.delegation?.denyApprovals) return grokQuestionCancelled();
    const toolCallId =
      typeof params.toolCallId === 'string' ? params.toolCallId : undefined;
    const answer = await this.awaitPersonRequest(record, {
      title: form.message,
      inputRequest: form,
      // Named so no session grant is derived for it (`toolRequestNeedsPerson`).
      payload: { ...(toolCallId ? { toolCallId } : {}), toolName: method },
    });
    return grokQuestionResponse(answer.decision, form, answer.content);
  }

  /**
   * `cursor/create_plan`: a plan-mode request to approve a plan, shown whole
   * as a plan-review form. Only an approved plan reaches the session's plan
   * surface; a rejected or unanswered one leaves it as it was.
   */
  private async answerCursorPlan(
    record: AcpSessionRecord,
    method: string,
    params: Record<string, unknown>,
    logger: AcpLogger,
  ): Promise<Record<string, unknown>> {
    const plan = readCursorCreatePlan(params, record.engineName);
    if (!plan) {
      this.reportUnreadableCursorRequest(
        record,
        method,
        logger,
        `${record.engineName} sent a plan Station could not show, so Station told it the plan was not approved.`,
      );
      return cursorPlanRejected('The client could not show this plan.');
    }
    if (record.delegation?.denyApprovals)
      return cursorPlanRejected('No one is present to review this plan.');
    const answer = await this.awaitPersonRequest(record, {
      title: plan.name
        ? `${record.engineName} wants you to review a plan: ${plan.name}`
        : `${record.engineName} wants you to review a plan`,
      inputRequest: plan.form,
      payload: { toolCallId: plan.toolCallId, toolName: method },
    });
    const response = cursorPlanResponse(answer.decision, answer.content);
    // An approval that lands as the session stops plans nothing for a
    // session that has already ended.
    if (
      (response.outcome as { outcome: string }).outcome === 'accepted' &&
      !record.stopping
    ) {
      record.cursorTodos = plan.todos;
      // A plan approved mid-turn belongs to that turn, so it carries the
      // send's invocation like any other engine-reported plan.
      this.publishForTurn(record, {
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: record.session.threadId,
        createdAt: new Date().toISOString(),
        turnId: record.activeTurnId,
        method: 'plan.updated',
        entries: cursorTodosToPlanEntries(plan.todos),
      });
    }
    return response;
  }

  /**
   * Publish a form addressed to a person and wait for the answer. It is
   * settled with `cancel` like any permission request when the prompt ends,
   * the turn is interrupted or the session stops.
   */
  private awaitPersonRequest(
    record: AcpSessionRecord,
    request: {
      title: string;
      inputRequest: InputRequestForm | InputRequestUrl;
      payload: Record<string, unknown>;
    },
  ): Promise<{
    decision: CursorRequestDecision;
    content?: InputRequestContent;
  }> {
    if (record.stopping) return Promise.resolve({ decision: 'cancel' });
    const requestId = crypto.randomUUID();
    const eventId = crypto.randomUUID();
    const origin = this.requestOrigin(record);
    this.publish({
      eventId,
      provider: this.provider,
      threadId: record.session.threadId,
      createdAt: new Date().toISOString(),
      ...origin,
      requestId,
      method: 'request.opened',
      requestType: 'approval',
      title: request.title,
      payload: { ...request.payload, inputRequest: request.inputRequest },
    });
    return new Promise((resolve) => {
      record.pendingRequests.set(requestId, {
        resolve: (decision, content) =>
          resolve({
            // `respondToRequest` refuses a session answer to a form.
            decision: decision === 'acceptForSession' ? 'accept' : decision,
            ...(content ? { content } : {}),
          }),
        options: [],
        needsPerson: true,
        eventId,
        inputRequest: request.inputRequest,
        ...(record.activeTurnId ? { openedInTurnId: record.activeTurnId } : {}),
        ...(origin ? { origin } : {}),
      });
    });
  }

  private reportUnreadableCursorRequest(
    record: AcpSessionRecord,
    method: string,
    logger: AcpLogger,
    message: string,
  ): void {
    this.reportUnreadableEngineRequest(record, method, logger, message);
  }

  private reportUnreadableEngineRequest(
    record: AcpSessionRecord,
    method: string,
    logger: AcpLogger,
    message: string,
  ): void {
    logger.warn?.('refused unreadable engine extension request', {
      method,
      connectionId: record.connectionId,
    });
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: record.session.threadId,
      createdAt: new Date().toISOString(),
      method: 'runtime.warning',
      severity: 'warning',
      code: 'acp.extension-request-unreadable',
      message,
      details: { method, connectionId: record.connectionId },
    });
  }

  /**
   * Whether a frame names another session than this one, and is dropped
   * (`isForeignAcpSessionFrame`). The first drop per session is logged, so
   * an engine that renamed its own session would not go silently dark.
   */
  private dropForeignFrame(
    record: AcpSessionRecord,
    frameSessionId: unknown,
    logger: AcpLogger,
  ): boolean {
    if (!isForeignAcpSessionFrame(record, frameSessionId)) return false;
    if (!record.droppedForeignFrame) {
      record.droppedForeignFrame = true;
      logger.warn?.(
        'Dropped ACP frames naming another engine session (a subagent of its own, or a renamed session)',
        {
          threadId: record.session.threadId,
          connectionId: record.connectionId,
        },
      );
    }
    return true;
  }

  private handleExtensionNotification(
    record: AcpSessionRecord,
    method: string,
    params: Record<string, unknown>,
  ): void {
    const ctx: AcpMapperContext = {
      provider: this.provider,
      session: record.session,
      activeTurnId: record.activeTurnId,
      publish: (event) => this.publishForTurn(record, event),
      state: record,
      toolUpdateSupervisor: record.toolUpdateSupervisor,
      engineTurns: {
        started: (enginePromptId) =>
          this.engineTurnStarted(record, enginePromptId),
        ended: (enginePromptId, stopReason, failure) =>
          this.engineTurnEnded(record, enginePromptId, stopReason, failure),
      },
      ...this.mapperLogger(),
    };
    mapAcpExtensionNotification(method, params, ctx);
  }

  /**
   * The process that ran an open provider turn is gone (it exited, or a
   * relaunch replaced it), so that turn's own end will never arrive. A
   * Station turn ends through its prompt; this one is ended here.
   */
  private endProviderTurnWithProcess(
    record: AcpSessionRecord,
    why: 'exited' | 'engine-restarted',
  ): void {
    const turn = record.providerTurn;
    if (!turn) return;
    record.providerTurn = undefined;
    rememberEnginePrompt(record, turn.enginePromptId);
    if (record.activeTurnId !== turn.turnId) return;
    const threadId = record.session.threadId;
    record.turnErrorNotifications = undefined;
    this.settleRequestsAtPromptEnd(record, threadId, turn.turnId);
    const base = {
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      turnId: turn.turnId,
      metadata: { trigger: PROVIDER_TURN_TRIGGER },
    } as const;
    if (why === 'exited') {
      this.publish({
        ...base,
        method: 'runtime.error',
        ...providerFailure('provider_error'),
        severity: 'error',
        message: `${record.engineName} exited during a turn it started itself.`,
      } satisfies ProviderRuntimeErrorEvent);
      record.session.status = 'error';
    } else {
      this.publish({ ...base, method: 'turn.aborted', reason: why });
      record.session.status = 'ready';
    }
    record.session.updatedAt = new Date().toISOString();
    record.activeTurnId = undefined;
  }

  /**
   * The engine is running prompt `enginePromptId`. While Station's own send
   * is the active turn, that is the send's prompt and is remembered. With no
   * turn open, a prompt Station never sent is one the engine opened itself
   * (a wake after background work), and becomes a provider turn so its reply
   * has a turn to land in.
   */
  private engineTurnStarted(
    record: AcpSessionRecord,
    enginePromptId: string,
  ): void {
    if (record.stopping) return;
    const seen = (record.seenEnginePromptIds ??= []);
    // Only a prompt's first notice says it started: the engine restates the
    // running prompt, and while a cancel finishes it still names the old one.
    const first = !seen.includes(enginePromptId);
    if (first) {
      seen.push(enginePromptId);
      if (seen.length > ACP_SEEN_ENGINE_PROMPTS_MAX) seen.shift();
      // A new prompt closes the last remembered turn's window.
      const last = record.turnMessages?.at(-1);
      if (last && last.nextStartedAt === undefined)
        last.nextStartedAt = Date.now();
    }
    if (record.activeTurnId) {
      if (!record.providerTurn) {
        rememberEnginePrompt(record, enginePromptId);
        // The engine started this turn's prompt: it is a rewind and fork
        // point, in the order the engine ran it.
        // On the prompt's first notice, so now is when it started.
        if (first) this.recordTurnPrompt(record, enginePromptId, Date.now());
      }
      return;
    }
    if (record.knownEnginePromptIds?.includes(enginePromptId)) return;
    const turnId = `provider:${crypto.randomUUID()}`;
    record.providerTurn = { turnId, enginePromptId };
    record.activeTurnId = turnId;
    record.activeTurnOrigin = undefined;
    record.session.status = 'running';
    record.session.updatedAt = new Date().toISOString();
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: record.session.threadId,
      createdAt: new Date().toISOString(),
      turnId,
      method: 'turn.started',
      metadata: { trigger: PROVIDER_TURN_TRIGGER },
    });
  }

  /** An engine prompt ended; it closes the provider turn it opened. */
  private engineTurnEnded(
    record: AcpSessionRecord,
    enginePromptId: string,
    stopReason: string | undefined,
    failure: string | undefined,
  ): void {
    const turn = record.providerTurn;
    if (!turn || turn.enginePromptId !== enginePromptId) return;
    record.providerTurn = undefined;
    rememberEnginePrompt(record, enginePromptId);
    if (record.activeTurnId !== turn.turnId) return;
    record.turnErrorNotifications = undefined;
    // A request the wake opened (a permission, a question) ends with it.
    this.settleRequestsAtPromptEnd(
      record,
      record.session.threadId,
      turn.turnId,
    );
    const base = {
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: record.session.threadId,
      createdAt: new Date().toISOString(),
      turnId: turn.turnId,
      metadata: { trigger: PROVIDER_TURN_TRIGGER },
    } as const;
    if (stopReason === 'error') {
      this.publish({
        ...base,
        method: 'runtime.error',
        ...providerFailure('provider_error'),
        severity: 'error',
        message: failure ?? `${record.engineName} reported an error.`,
      } satisfies ProviderRuntimeErrorEvent);
      record.session.status = 'error';
    } else if (stopReason === 'cancelled') {
      this.publish({ ...base, method: 'turn.aborted', reason: 'interrupted' });
      record.session.status = 'ready';
    } else {
      this.publish(
        interpretAcpTurnStop(
          {
            ...base,
            method: 'turn.completed',
            ...mapAcpStopReasonToTurnCompletion(stopReason),
          },
          'acp-transport',
        ),
      );
      record.session.status = 'ready';
    }
    record.session.updatedAt = new Date().toISOString();
    record.activeTurnId = undefined;
  }

  /**
   * The adapter's logger in the mapper's `warn(message, fields)` shape, when
   * one was given; otherwise the mapper keeps its own module logger.
   */
  private mapperLogger(): Pick<AcpMapperContext, 'logger'> {
    const logger = this.options.logger;
    if (!logger?.warn) return {};
    return {
      logger: {
        warn: (message: string, fields?: Record<string, unknown>) =>
          logger.warn(fields ?? {}, message),
      },
    };
  }

  private publish(incoming: CanonicalRuntimeEvent): void {
    // The mappers build events as the ACP adapter's; one built for another
    // engine (`AcpAdapterOptions.provider`) carries that engine's id.
    const event =
      incoming.provider === this.provider
        ? incoming
        : { ...incoming, provider: this.provider };
    // chat-host-images: which launch this exit ends, taken now (see
    // `stampLaunchExit`).
    stampLaunchExit(event);
    this.events.push(event);
  }

  /**
   * Publishes an engine-reported event with the invocation of the turn it
   * belongs to, as the other adapters' shared origin spread does: the
   * activity fold and the execution coordinator credit a delta, a tool or a
   * stop to a turn only when the event names that turn's invocation. A tool
   * call keeps the turn it started in, so a call that outlives its turn is
   * never credited to the next one.
   */
  private publishForTurn(
    record: AcpSessionRecord,
    incoming: CanonicalRuntimeEvent,
  ): void {
    // An MCP report says whether this session can reconnect a server
    // (`reconnectMcpServer`), so a surface offers the action only then.
    const event =
      incoming.method === 'engine-mcp.status' &&
      resolveAcpMcpReconnect(record.process.initResult)
        ? { ...incoming, reconnect: true as const }
        : incoming;
    if (event.invocationId !== undefined) {
      this.publish(event);
      return;
    }
    const origin = record.activeTurnOrigin;
    const current =
      origin && record.activeTurnId === origin.turnId ? origin : undefined;
    if (
      event.method === 'tool.started' ||
      event.method === 'tool.progress' ||
      event.method === 'tool.completed'
    ) {
      const calls = (record.toolCallOrigins ??= new Map());
      // Recorded at first sight, with no origin when no stamped turn is
      // open: the supervisor re-emits `tool.started` on a metadata update,
      // and that must not adopt whichever send is open by then.
      if (event.method === 'tool.started' && !calls.has(event.toolCallId))
        calls.set(event.toolCallId, current ?? null);
      const call = calls.get(event.toolCallId);
      if (event.method === 'tool.completed') calls.delete(event.toolCallId);
      this.publish(
        call
          ? {
              ...event,
              turnId: event.turnId ?? call.turnId,
              invocationId: call.invocationId,
            }
          : event,
      );
      return;
    }
    this.publish(
      current && event.turnId === current.turnId
        ? { ...event, invocationId: current.invocationId }
        : event,
    );
  }

  private requireSession(threadId: string): AcpSessionRecord {
    const record = this.sessions.get(threadId);
    if (!record || record.stopping) {
      throw new Error(`Unknown ACP session: ${threadId}`);
    }
    return record;
  }

  /**
   * The stamped turn a request opening now belongs to: the active turn, when
   * Station's send opened it. A request raised outside such a turn names no
   * turn and no send.
   */
  private requestOrigin(record: AcpSessionRecord): AcpTurnOrigin | undefined {
    const origin = record.activeTurnOrigin;
    return origin && record.activeTurnId === origin.turnId
      ? { turnId: origin.turnId, invocationId: origin.invocationId }
      : undefined;
  }

  /** The send's invocation, for events of the exact turn it opened. */
  private turnOrigin(
    record: AcpSessionRecord,
    turnId: string,
  ): { invocationId?: string } {
    const origin = record.activeTurnOrigin;
    return origin?.turnId === turnId
      ? { invocationId: origin.invocationId }
      : {};
  }

  private ownsActiveTurn(
    threadId: string,
    record: AcpSessionRecord,
    turnId: string,
  ): boolean {
    return (
      !record.stopping &&
      this.sessions.get(threadId) === record &&
      record.activeTurnId === turnId
    );
  }

  private failStaleToolPolicyTurn(
    record: AcpSessionRecord,
    threadId: string,
    turnId: string,
  ): boolean {
    if (record.staleToolPolicyTurnId !== turnId) return false;
    record.staleToolPolicyTurnId = undefined;
    record.turnErrorNotifications = undefined;
    this.settleRequestsAtPromptEnd(record, threadId, turnId);
    this.settlePromptEndState(record, threadId, turnId, 'unresolved');
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      turnId,
      ...this.turnOrigin(record, turnId),
      method: 'runtime.error',
      ...providerFailure('permission_denied'),
      severity: 'error',
      code: 'stale_generation',
      message:
        "Station blocked this tool because the Agent's configuration changed after this session started. Send your next message to continue this conversation under the current configuration.",
    } satisfies ProviderRuntimeErrorEvent);
    record.session.status = 'error';
    record.session.updatedAt = new Date().toISOString();
    record.activeTurnId = undefined;
    return true;
  }

  private bindPromptSettlement(
    record: AcpSessionRecord,
    threadId: string,
    turnId: string,
    promptEpoch: number,
    prompt: ReturnType<ACPProcess['prompt']>,
  ): void {
    record.promptSettled = prompt.then(
      () => undefined,
      () => undefined,
    );
    prompt
      .then((response) => {
        // archive#4084: unquarantine unconditionally —
        // this specific prompt() has now settled, regardless of whether it
        // still owns the active turn (an interrupted turn's own settlement
        // lands here too, since interruptTurn does not replace this
        // handler). Must run before the ownsActiveTurn early return below,
        // or a superseded turn's quarantine would never clear.
        const interrupted = record.quarantinedTurnIds?.delete(turnId) === true;
        // The engine answered, so a sign-in refusal it gave earlier is stale.
        clearEngineSignInRefusal({
          id: record.connectionId,
          command: record.command,
          args: record.args,
        });
        // What this prompt consumed belongs to its turn even when the turn
        // was interrupted or steered past it, so it is published before the
        // ownership checks below (a stopped session publishes nothing).
        const usage =
          acpReportsPerTurnPromptUsage(record.process.initResult) &&
          'usage' in response
            ? mapAcpPromptUsage(response.usage)
            : undefined;
        if (usage && !record.stopping && this.sessions.get(threadId) === record)
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId,
            createdAt: new Date().toISOString(),
            turnId,
            ...this.turnOrigin(record, turnId),
            method: 'token-usage.updated',
            ...usage,
          });
        if (record.promptEpoch !== promptEpoch) return;
        if (!this.ownsActiveTurn(threadId, record, turnId)) return;
        if (
          response.stopReason !== 'cancelled' &&
          this.failStaleToolPolicyTurn(record, threadId, turnId)
        )
          return;
        const failure = response[antigravityPromptFailure];
        if (failure && !interrupted && !record.turnErrorNotificationsSuppressed)
          throw failure;
        record.turnErrorNotifications = undefined;
        this.settleRequestsAtPromptEnd(record, threadId, turnId);
        this.settlePromptEndState(
          record,
          threadId,
          turnId,
          response.stopReason === 'cancelled' ? 'cancelled' : 'unresolved',
        );
        this.publish(
          interpretAcpTurnStop(
            {
              eventId: crypto.randomUUID(),
              provider: this.provider,
              threadId,
              createdAt: new Date().toISOString(),
              turnId,
              ...this.turnOrigin(record, turnId),
              method: 'turn.completed',
              ...mapAcpStopReasonToTurnCompletion(response.stopReason),
            },
            'acp-transport',
          ),
        );
        record.session.status = 'ready';
        record.session.updatedAt = new Date().toISOString();
        record.activeTurnId = undefined;
      })
      .catch((error) => {
        record.quarantinedTurnIds?.delete(turnId);
        if (record.promptEpoch !== promptEpoch) return;
        if (!this.ownsActiveTurn(threadId, record, turnId)) return;
        if (this.failStaleToolPolicyTurn(record, threadId, turnId)) return;
        // #2265: a classified provider-plan quota exhaustion publishes
        // fixed safe copy plus bounded facts — never the engine's raw
        // message, and never the co-reported notification text (which is
        // correlation, not a proven cause, and stays out of this terminal).
        const quota = classifyProviderQuotaFailure(error);
        const coReportedCause = record.turnErrorNotifications?.at(-1)?.message;
        record.turnErrorNotifications = undefined;
        this.settleRequestsAtPromptEnd(record, threadId, turnId);
        this.settlePromptEndState(record, threadId, turnId, 'unresolved');
        if (error instanceof AntigravityPromptFailure) {
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId,
            createdAt: new Date().toISOString(),
            turnId,
            ...this.turnOrigin(record, turnId),
            method: 'runtime.error',
            ...providerFailure(error.kind),
            severity: 'error',
            code: error.code,
            message: error.message,
          } satisfies ProviderRuntimeErrorEvent);
        } else if (quota) {
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId,
            createdAt: new Date().toISOString(),
            turnId,
            ...this.turnOrigin(record, turnId),
            method: 'runtime.error',
            ...providerFailure('quota_exhausted'),
            severity: 'error',
            code: PROVIDER_PLAN_QUOTA_EXHAUSTED_CODE,
            message: PROVIDER_PLAN_QUOTA_MESSAGE,
            details: providerQuotaEventDetails(quota),
          } satisfies ProviderRuntimeErrorEvent);
        } else if (isAcpAuthRequired(error)) {
          recordEngineSignInRefused({
            id: record.connectionId,
            command: record.command,
            args: record.args,
          });
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId,
            createdAt: new Date().toISOString(),
            turnId,
            method: 'runtime.error',
            ...providerFailure('auth'),
            severity: 'error',
            code: ENGINE_SIGN_IN_REQUIRED_CODE,
            message: `${record.engineName} needs you to sign in before it can answer. ${errorMessage(error)}`,
          } satisfies ProviderRuntimeErrorEvent);
        } else if (
          error instanceof Error &&
          !(error instanceof RequestError) &&
          error.message === 'ACP connection closed'
        ) {
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId,
            createdAt: new Date().toISOString(),
            turnId,
            ...this.turnOrigin(record, turnId),
            method: 'runtime.error',
            ...providerFailureForCode(ACP_TRANSPORT_CLOSED_CODE),
            severity: 'error',
            code: ACP_TRANSPORT_CLOSED_CODE,
            message: ACP_TRANSPORT_CLOSED_GUIDANCE,
          } satisfies ProviderRuntimeErrorEvent);
        } else {
          const delegated = record.recoveryStart.metadata?.taskId === threadId;
          const baseMessage = delegated
            ? ACP_UNKNOWN_FAILURE_GUIDANCE
            : acpFailureMessage(error);
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId,
            createdAt: new Date().toISOString(),
            turnId,
            ...this.turnOrigin(record, turnId),
            method: 'runtime.error',
            ...providerFailure('provider_error'),
            severity: 'error',
            message:
              !delegated && coReportedCause
                ? `${baseMessage} — engine also reported during this turn: ${coReportedCause}`
                : baseMessage,
          } satisfies ProviderRuntimeErrorEvent);
        }
        record.session.status = 'error';
        record.session.updatedAt = new Date().toISOString();
        record.activeTurnId = undefined;
      });
  }

  private async tryNativeAcpSteer(
    record: AcpSessionRecord,
    threadId: string,
    turnId: string,
    text: string,
  ): Promise<boolean> {
    const selection = resolveAcpSteerChannel(record.process.initResult);
    const sessionId = record.process.sessionId;
    if (!sessionId || selection.channel === 'cancel-reprompt') return false;
    if (selection.channel === 'prompt-handoff') {
      // A routed engine command is not a prompt to take over: cancel and
      // re-prompt, as for any engine.
      if (record.activeTurnRunsEngineCommand) return false;
      // Antigravity 1.5.8 refuses a mid-turn prompt while the running one
      // waits on a permission or question answer, and the refusal would end
      // the turn. Refuse the steer instead, before anything is sent: the
      // turn and its open request stay as they were.
      if (record.pendingRequests.size > 0)
        throw new ProviderRefusalError(
          `${record.engineName} cannot take a message while it waits for your answer to its request. Answer it first, then send the message.`,
          'conflict',
        );
      this.steerByPromptHandoff(record, threadId, turnId, text);
      return true;
    }
    // A run steer joins the prompt the engine announced; with none known it
    // would be refused, so the turn is steered by cancel + re-prompt.
    const params = acpSteerParams(
      selection.channel,
      sessionId,
      text,
      record.acpActiveRunId,
    );
    if (!params) return false;
    for (const method of selection.methods) {
      let result: unknown;
      try {
        result = await record.process.extMethod(method, params);
      } catch (error) {
        // The named run ended or was replaced before the steer arrived:
        // steer the turn by cancel + re-prompt instead, which reports a turn
        // that has itself ended as such.
        if (selection.channel === 'run-steer' && isAcpInvalidParams(error)) {
          record.acpActiveRunId = undefined;
          return false;
        }
        if (!isAcpMethodNotFound(error)) throw error;
        continue;
      }
      if (acpSteerDeclined(selection.channel, result))
        throw new ProviderTurnEndedError();
      return true;
    }
    return false;
  }

  /**
   * The engine takes a mid-turn `session/prompt` as a steer: it answers the
   * running prompt at once and carries the work on under this one. Nothing
   * is cancelled; the turn's settlement moves to the new prompt, so the
   * earlier answer cannot complete the still-running turn.
   */
  private steerByPromptHandoff(
    record: AcpSessionRecord,
    threadId: string,
    turnId: string,
    text: string,
  ): void {
    record.promptEpoch += 1;
    this.bindPromptSettlement(
      record,
      threadId,
      turnId,
      record.promptEpoch,
      record.process.prompt([{ type: 'text', text }]),
    );
  }

  private async steerByCancelReprompt(
    record: AcpSessionRecord,
    threadId: string,
    turnId: string,
    text: string,
  ): Promise<void> {
    record.steerFallbackObserved = true;
    const previousPrompt = record.promptSettled;
    record.promptEpoch += 1;
    const promptEpoch = record.promptEpoch;
    record.toolUpdateSupervisor.cancelAll();
    this.settleRequestsAtPromptEnd(record, threadId, turnId);
    this.settlePromptEndState(record, threadId, turnId, 'cancelled');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          await record.process.cancel();
          await previousPrompt;
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  'The engine did not finish cancelling the active prompt.',
                ),
              ),
            10_000,
          );
        }),
      ]);
    } catch (error) {
      // This epoch has superseded the old prompt: stop owns its terminal
      // outcome when cancellation cannot be confirmed, never a replacement.
      await this.stopSession(threadId);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (
      record.activeTurnId !== turnId ||
      record.stopping ||
      this.sessions.get(threadId) !== record
    ) {
      throw new ProviderTurnEndedError();
    }
    const continuation = `Continue the current task from where you stopped, taking this additional user instruction into account. If it changes the task, follow the new direction.\n\n${text}`;
    this.bindPromptSettlement(
      record,
      threadId,
      turnId,
      promptEpoch,
      record.process.prompt([{ type: 'text', text: continuation }]),
    );
  }
}
