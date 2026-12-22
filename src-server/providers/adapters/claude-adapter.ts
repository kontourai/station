import crypto from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, platform } from 'node:os';
import nodePath from 'node:path';
import type {
  HookInput,
  McpServerConfig,
  Options,
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
  Query,
  SDKMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages/messages';
import {
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import { CLAUDE_ARTIFACT_TOOL_NAME } from '@kontourai/station-contracts/claude-artifact';
import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import {
  type ConfinementFallbackReason,
  type ConfinementPlan,
  STATION_CONFINEMENT_RECORD_METADATA_KEY,
} from '@kontourai/station-contracts/execution-confinement';
import type { InputRequestForm } from '@kontourai/station-contracts/input-request';
import type {
  CapabilityDeliveryChannelReport,
  CapabilityUndelivered,
  ProviderContinuityCapabilities,
  ProviderSessionSourceAffinity,
  ResolvedAgentDefinition,
  ResolvedAgentToolServer,
} from '@kontourai/station-contracts/provider';
import {
  APPROVAL_ESCALATION_REQUIRES_RESTART_CODE,
  ENGINE_APPROVAL_DECISIONS,
  ENGINE_MEMORY_EXHAUSTED_CODE,
  MODEL_SELECTION_RECEIPT_METADATA_KEY,
  modelSelectionReceipt,
  NATIVE_RESUME_BINDING_METADATA_KEY,
  NATIVE_RESUME_IDENTITY_METADATA_KEY,
  readApprovalMode,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  SYSTEM_PROMPT_CAPABILITY_ID,
} from '@kontourai/station-contracts/provider';
import { CONFINED_NETWORK_DENIED_CODE } from '@kontourai/station-contracts/provider-failure';
import type {
  ProviderRuntimeEvent as CanonicalRuntimeEvent,
  ProviderRuntimeErrorEvent,
} from '@kontourai/station-contracts/runtime-events';
import type { TenantExecutionContext } from '@kontourai/station-contracts/tenancy';
import type {
  ModelOption,
  ModelOptionCapabilities,
  Prerequisite,
} from '@kontourai/station-contracts/tool';
import {
  type ChildWorkloadNotice,
  type ChildWorkloadOutcome,
  childWorkloadMemoryExhausted,
} from '@kontourai/station-shared/child-workload';
import { validateInputRequestContent } from '@kontourai/station-shared/input-request';
import {
  externalMcpToolApprovalIdentity,
  resolveAuthoredToolApproval,
} from '@kontourai/station-shared/mcp-tool-selection';
import {
  CLAUDE_WORKSPACE_RULES_MARK,
  CLAUDE_WORKSPACE_RULES_TOOL,
  type ClaudeAskReason,
  ruleGrantPermissionUpdates,
  sessionGrantPermissionUpdates,
  type ToolRequestGrantInput,
  type ToolRequestRuleGrant,
  type ToolRequestServerGrant,
  type ToolRequestSessionGrant,
  toolRequestIsPlainCall,
  toolRequestNeedsPerson,
  toolRequestRuleGrant,
  toolRequestServerGrant,
  toolRequestSessionGrant,
  toolRequestStrictSessionGrant,
} from '@kontourai/station-shared/tool-request-preview';
import { NATIVE_SESSION_RESUMED_METADATA_KEY } from '@kontourai/station-shared/usage-fold';
import { claudeToolSearchEnv } from '../../runtime/agents/claude-tool-search.js';
import { stationDenial } from '../../runtime/agents/denial-message.js';
import {
  delegatedApprovalDenial,
  destructiveAskReason,
  destructiveRefusalPredicate,
  type PreToolPolicyDecision,
  type StagedPreToolPolicyEvaluator,
} from '../../runtime/agents/pre-tool-policy.js';
import { builtinStationApiServerId } from '../../runtime/bootstrap/station-control-runtime-env.js';
import { externalMcpWildcardRequiresConsent } from '../../runtime/tools/tool-approval.js';
import {
  canonicalizeExternalToolName,
  isAuthenticStationBrowserCall,
  isAutoApprovedExternalTool,
} from '../../runtime/tools/tool-executor.js';
import type { InvocationContext } from '../../runtime/types.js';
import {
  assertRequiredConfinementObserved,
  type ConfinementProvider,
  ConfinementRefusedError,
  observedConfinementRecord,
} from '../../security/confinement/confinement-provider.js';
import {
  type EgressBroker,
  type EgressDecisionRecord,
  type EgressHostRule,
  parseEgressHostRule,
  startEgressBroker,
} from '../../security/confinement/egress-broker.js';
import {
  canonicalPath,
  type SeatbeltEvidence,
} from '../../security/confinement/seatbelt.js';
import { destructiveCommandVerdict } from '../../security/destructive-commands.js';
import { destructiveRefusalRecorder } from '../../security/destructive-refusal-record.js';
import { managedCeilingRefuses } from '../../security/managed-approval-ceiling.js';
import {
  assertEngineAllowedByManagedPolicy,
  managedEngineEnvironmentLocked,
  managedEngineLaunch,
  managedEngineLaunchRefusal,
  managedEnginePrerequisites,
} from '../../security/managed-engine-limits.js';
import {
  ENGINE_PROGRAM_UNAVAILABLE,
  type EngineProgram,
  engineProgramPrerequisite,
  resolveEngineProgram,
} from '../../services/connections/engine-program.js';
import type { engineProxyLaunch } from '../../services/connections/engine-proxy-routing.js';
import { ensureEngineSpawnTmpDir } from '../../services/infra/engine-spawn-tmpdir.js';
import {
  commitEngineLaunch,
  engineSessionTmpDir,
  type LaunchedRoot,
  launchedRootOf,
  removeLaunchedRoot,
  stampLaunchExit,
} from '../../services/infra/session-tmpdir.js';
import type { NativeSessionOwnership } from '../../services/orchestration/native-session-ownership.js';
import {
  type SessionToolRestriction,
  sessionToolRestriction,
} from '../../services/orchestration/session-tool-restriction.js';
import type { EngineMcpOAuthResolver } from '../../services/plugins/engine-mcp-oauth.js';
import {
  CLAUDE_NATIVE_WEB_READ_TOOLS,
  markNativeWebRead,
} from '../../services/plugins/native-web-read-marks.js';
import {
  DELEGATED_RESULT_TOOLS,
  sharedUntrustedContentLedger,
  type UntrustedContentLedger,
} from '../../services/plugins/untrusted-content-policy.js';
import {
  agentCapabilityUndelivered,
  agentSystemPromptSessions,
  appHomeSessions,
  claudeSkillsMaterializedSessions,
  providerOps,
} from '../../telemetry/metrics.js';
import { STATION_BROWSER_MCP_SERVER_ID } from '../../tools/station-browser-policy.js';
import { restrictedNetworkStationControlTools } from '../../tools/station-control-policy.js';
import { composeAmbientTurnText } from '../../utils/ambient-context.js';
import { raceWithSignal } from '../../utils/bounded-async.js';
import {
  childProcessEnvironment,
  scrubBootInternalSecrets,
} from '../../utils/child-process-environment.js';
import { errorMessage } from '../../utils/error-message.js';
import { resolveHomeDir } from '../../utils/paths.js';
import type {
  BuiltinProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderAdoptionHooks,
  ProviderDiscardSessionRecovery,
  ProviderInterruptTurnResult,
  ProviderNativeSessionIdentity,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionAdoptInput,
  ProviderSessionStartInput,
  ProviderTaskStopResult,
  ProviderTurnStartResult,
} from '../adapter-shape.js';
import {
  ProviderTurnEndedError,
  ProviderTurnInProgressError,
  SendTurnRefusedError,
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
  type ClaudeAuthStatusProbe,
  detectClaudeAuthState,
  parseClaudeAuthStatus,
} from '../auth/claude-auth.js';
import type { CliCommandResult } from '../auth/cli-auth.js';
import {
  augmentedSpawnEnv,
  buildCliRuntimePrerequisites,
  findCliBinaryAsync,
  runCliCommand,
} from '../auth/cli-auth.js';
import { effectiveModelMetadata } from '../llm/effective-model-metadata.js';
import { providerFailure } from '../provider-failure.js';
import {
  classifyEngineStartupFailure,
  engineStartupFailureEvent,
} from '../provider-startup-failure.js';
import {
  decodeChatAttachments,
  decodeUtf8Attachment,
} from '../sessions/chat-attachments.js';
import { snapshotSessionSourceAffinity } from '../sessions/session-source-affinity.js';
import { resolveConfigHomeAffinity } from '../sessions/transcript-file-io.js';
import { toPassthroughToolDef } from './agent-tool-server-mapping.js';
import {
  assertExecutionOverrideDelivery,
  confirmStationInstructionsDelivery,
  mergeCapabilityDeliveryMetadata,
} from './capability-delivery-metadata.js';
import {
  type ClaudeChildWorkState,
  clearClaudeChildStopRequested,
  markClaudeChildStopRequested,
  resolveClaudeChildStop,
  settleOpenClaudeChildren,
} from './claude-adapter-child-work.js';
import {
  type ClaudeActiveTask,
  type ClaudeMessageState,
  claudeAskFlags,
  claudeRequestDisplayText,
  claudeSandboxNetworkTitle,
  isClaudeInitMessage,
  mapClaudeDecisionToPermissionResult,
  mapClaudeSdkMessage,
  reportClaudePermissionMode,
  settleOpenClaudeTasks,
  settleUnresolvedClaudeToolCalls,
  WITHDRAWN_PERMISSION_MESSAGE,
  withdrawnSubagentPermissionResult,
} from './claude-adapter-events.js';
import {
  AsyncEventQueue,
  AsyncUserMessageQueue,
} from './claude-adapter-queues.js';
import {
  mapPermissionModeToApprovalMode,
  resolveClaudePermissionMode,
} from './claude-approval-mode.js';
import {
  type ClaudeEngineExit,
  type ClaudeEngineProcess,
  claudeExitDetailWithStderr,
  createClaudeEngineProcess,
} from './claude-code-spawn.js';
import {
  claudeInstructionFilesSettings,
  managedSettingsSetMode,
} from './claude-instruction-files.js';
import {
  type ClaudeToolServerSkip,
  resolveClaudeMcpServers,
} from './claude-mcp-passthrough.js';
import {
  CLAUDE_MODEL_CATALOG_MAX_ENTRIES,
  CLAUDE_MODEL_CATALOG_TTL_MS,
  CLAUDE_MODEL_DISCOVERY_TIMEOUT_MS,
  claudeModelCatalogKey,
  KeyedCatalogSingleFlight,
} from './claude-model-catalog-cache.js';
import { CLAUDE_DEFAULT_MODEL, CLAUDE_KNOWN_MODELS } from './claude-models.js';
import {
  claudeResumeSessionId,
  claudeSourceResumeCursor,
} from './claude-resume-cursor.js';
import {
  type ClaudeSdkTurnContext,
  type ClaudeSdkTurnLedger,
  claudeRunningTurnTerminalMetadata,
  claudeSendBlockedBy,
  endClaudeProviderTurn,
  queuedClaudeTurn,
  recordClaudeSteer,
  recordClaudeTurnDispatched,
  recordClaudeTurnStopRequested,
  withdrawQueuedClaudeTurn,
} from './claude-sdk-turns.js';
import {
  type ClaudeSpawnWrapMechanism,
  CONFINED_CLAUDE_CREDENTIAL_SETUP,
  type ConfinedClaudeLaunch,
  claudeModelEndpoint,
  claudeSpawnWrapLabel,
  claudeSpawnWrapProvider,
  confinedClaudeConfigDir,
  confinedClaudeCredential,
  confinedClaudeDecision,
  confinedClaudeSpawn,
  isClaudeSpawnWrapMechanism,
  prepareConfinedClaudeLaunch,
} from './claude-seatbelt.js';
import {
  cleanupMaterializedSkills,
  defaultClaudeGlobalConfigDirs,
  materializeSkills,
  sweepStaleManifests,
} from './claude-skills-materialization.js';
import {
  removeSkillOverlayDir,
  skillOverlayDirFor,
  sweepStaleSkillOverlays,
} from './claude-skills-overlay.js';
import { resolveClaudeStationDocs } from './claude-station-docs.js';
import {
  ClaudeWorkspaceRuleApprovals,
  type ClaudeWorkspaceRuleFile,
  ClaudeWorkspaceRuleHold,
  type HeldCall,
  type HeldFlagSettings,
  heldStartingMode,
  readClaudeFileForDisplay,
  readClaudeWorkspaceRuleFiles,
} from './claude-workspace-rules.js';
import { applyEngineProxyAuthPrerequisite } from './engine-proxy-auth-prerequisite.js';
import {
  EngineWorkloadNotices,
  workloadNoticeWarning,
} from './engine-workload-notices.js';
import { externalPreToolPolicyIdentity } from './external-pre-tool-policy-identity.js';
import { claudeAnswers, claudeInputRequest } from './harness-questions.js';
import {
  nativeResumeBindingKey,
  nativeSessionIdentityKey,
} from './native-resume-binding.js';

type PendingRequest = {
  resolve: (result: PermissionResult) => void;
  suggestions?: PermissionUpdate[];
  toolInput: Record<string, unknown>;
  toolName: string;
  /** The SDK agent id when a subagent, not the main thread, asked (#2316). */
  agentId?: string;
  /**
   * What a session answer grants (#2915, #2916). The same computation decides
   * whether the approval surfaces offer it.
   */
  sessionGrant: ToolRequestSessionGrant;
  allOffered: boolean;
  /**
   * The request is an escalation (`toolRequestStrictSessionGrant` gives no
   * tool grant): a session answer to it also covers the tool's later
   * escalations, where one given on a plain call covers plain calls only.
   */
  escalation: boolean;
  /**
   * Whether the request offered the server-wide Station browser grant: the
   * same `toolRequestServerGrant` computation the surfaces offer from.
   */
  serverGrant: ToolRequestServerGrant;
  /**
   * The command-prefix grant the request offered, if any: the same
   * `toolRequestRuleGrant` computation the surfaces offer from.
   */
  ruleGrant?: ToolRequestRuleGrant;
  /** #3390: the form an `AskUserQuestion` opened, answered with content. */
  inputRequest?: InputRequestForm;
  eventId: string;
  /**
   * #4057: the stamped send's turn the request opened in, when it names one.
   * Its `request.resolved` keeps it, so the execution coordinator credits
   * the resolution to that turn and the stall watch resumes it.
   */
  origin?: { turnId: string; invocationId: string };
};

/** #4057: the stamped send running `turnId`, when Station's send opened it. */
function claudeTurnOrigin(
  record: Pick<ClaudeSessionRecord, 'sdkTurns'>,
  turnId: string,
): { turnId: string; invocationId: string } | undefined {
  const running = record.sdkTurns?.running;
  const invocationId = running?.startEvent?.invocationId;
  return running?.turnId === turnId && invocationId !== undefined
    ? { turnId, invocationId }
    : undefined;
}

type ClaudeAgentSdk = typeof import('@anthropic-ai/claude-agent-sdk');
let claudeAgentSdk: Promise<ClaudeAgentSdk> | undefined;
/**
 * The Agent SDK is loaded on first use, not at boot: loading it costs tens
 * of MiB of memory, and an idle server never calls it. A failed load rejects where the SDK call would have
 * thrown, and is not memoized here, so a later caller loads again.
 * scripts/lib/server-static-imports.mjs fails the build if a static value
 * import of it returns.
 */
function loadClaudeAgentSdk(): Promise<ClaudeAgentSdk> {
  claudeAgentSdk ??= import('@anthropic-ai/claude-agent-sdk').catch(
    (error: unknown) => {
      claudeAgentSdk = undefined;
      throw error;
    },
  );
  return claudeAgentSdk;
}

/** The command Station resolves on PATH for this engine. */
const CLAUDE_CLI_COMMAND = 'claude';
// Exact native runtimes exercised by retained-context wildcard-deny controls.
const CONTEXT_SYNC_RUNTIME_VERSIONS = new Set([
  '2.1.308',
  '2.1.318',
  '2.1.322',
]);
/**
 * #2540: the oldest Claude Code whose hook reporting (`includeHookEvents`)
 * Station has checked: a settings hook, `async` and `asyncRewake` alike,
 * reports `hook_started` before the turn's `result` and `hook_response` when
 * it ends, and an SDK callback hook reports nothing. An older or unreported
 * version is not parked early.
 */
const CLAUDE_HOOK_REPORTING_VERIFIED_VERSION = '2.1.322';
/** #2540: tools that change the engine's session-scoped wakeups. */
const CLAUDE_WAKEUP_SCHEDULING_TOOLS: ReadonlySet<string> = new Set([
  'CronCreate',
  'CronDelete',
  'ScheduleWakeup',
]);
/** #2494: id of the confined-credential readiness entry (macOS only). */
const CLAUDE_CONFINED_CREDENTIAL_PREREQUISITE_ID = 'claude-confined-credential';

/** Id of the prerequisite `buildCliRuntimePrerequisites` emits for that command. */
const CLAUDE_CLI_PREREQUISITE_ID = `${CLAUDE_CLI_COMMAND}-cli`;
/** The one probe both readiness and the launch decision share (#1551). */
const CLAUDE_VERSION_ARGS = ['--version'];
/**
 * #3303: the installed CLI's own login answer, for hosts where the credentials
 * live in the macOS Keychain and no `.credentials.json` exists. The `auth`
 * command arrived in 2.1.41 (upstream CHANGELOG); a CLI before that parses
 * `auth status` as a chat prompt, so it is asked only once the version probe
 * has shown a CLI at least that new.
 */
const CLAUDE_AUTH_STATUS_ARGS = ['auth', 'status', '--json'];
const CLAUDE_AUTH_STATUS_MIN_VERSION = '2.1.41';
/**
 * SIGKILL at the deadline: a CLI that ignores SIGTERM would otherwise outlive
 * it. Only the direct child is killed; a grandchild of a wrapper launcher
 * (mise/npx) can be orphaned.
 */
const CLAUDE_AUTH_STATUS_TIMEOUT_MS = 8_000;
const CLAUDE_AUTH_STATUS_MAX_BUFFER = 64 * 1024;
/**
 * Readiness is polled: a definitive answer is reused this long, and a failed
 * probe a shorter while so a broken or hanging CLI is not spawned on every poll.
 */
const CLAUDE_AUTH_STATUS_TTL_MS = 15_000;
const CLAUDE_AUTH_STATUS_FAILURE_TTL_MS = 5_000;
/**
 * A version at the START of a line — never mid-sentence, so prose such as
 * "a newer version 2.1.300 is available" cannot be mistaken for the version
 * the binary reports for itself.
 */
const CLAUDE_VERSION_LINE = /^\s*v?(\d+)\.(\d+)\.(\d+)\b/;

/**
 * Windows npm launcher shims. The Agent SDK spawns
 * `pathToClaudeCodeExecutable` DIRECTLY — no shell, no PATH/PATHEXT
 * resolution — so handing it one of these fails at spawn time (`EINVAL`),
 * and handing it a bare command name fails with "native binary not found".
 */
const WINDOWS_LAUNCHER_SHIM_EXTENSIONS = new Set(['.cmd', '.bat', '.ps1']);

/**
 * The real package entrypoints an npm `claude` shim delegates to, relative to
 * the directory the shim sits in. `bin/claude.exe` is the newer native build;
 * `cli.js` is the older JS entry. Ordered most-preferred first.
 */
const WINDOWS_SHIM_TARGET_SUFFIXES = [
  ['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'],
  ['node_modules', '@anthropic-ai', 'claude-code', 'cli.js'],
];

export type SpawnableClaudeExecutable = {
  /** The path to hand the SDK, or `null` when Station refuses this answer. */
  executable: string | null;
  /** Why it was refused. `null` whenever `executable` is set. */
  refusal: 'not-absolute' | 'unfollowable-launcher' | null;
};

/**
 * #1551: normalizes a resolver answer into something the Agent SDK can
 * actually spawn. A refused answer comes back as `executable: null` plus the
 * `refusal` that produced it — the caller omits the option (the SDK then uses
 * its bundled copy) and reports the specific refusal, never a generic one.
 *
 * Two refusals, both because the SDK spawns this path with no shell, and each
 * reported distinctly so the readiness sentence can name the real one:
 * - a non-absolute answer is refused outright (a bare command name reaches
 *   the SDK as "native binary not found");
 * - on win32 an npm launcher shim (`claude.cmd`/`.bat`/`.ps1`) is followed to
 *   the real package entry beside it, and refused when neither entry exists.
 *   Passing the shim would fail with `spawn EINVAL`; falling back to the
 *   bundled CLI keeps the engine working instead.
 *
 * `platform`/`fileExists` are injected so the win32 branch is executed by
 * tests on macOS and Linux — the branch is otherwise unreachable off Windows,
 * and an unexecuted refusal path is an unproven one.
 */
export function resolveSpawnableClaudeExecutable(
  resolved: string,
  options: {
    platform?: NodeJS.Platform;
    fileExists?: (candidate: string) => boolean;
  } = {},
): SpawnableClaudeExecutable {
  const platform = options.platform ?? process.platform;
  const isWindows = platform === 'win32';
  // Use the matching path grammar rather than the host's, so a win32 case is
  // parsed as win32 even when the test runs on macOS.
  const pathApi = isWindows ? nodePath.win32 : nodePath.posix;
  if (!pathApi.isAbsolute(resolved))
    return { executable: null, refusal: 'not-absolute' };
  if (!isWindows) return { executable: resolved, refusal: null };
  if (
    !WINDOWS_LAUNCHER_SHIM_EXTENSIONS.has(
      pathApi.extname(resolved).toLowerCase(),
    )
  )
    return { executable: resolved, refusal: null };
  const fileExists = options.fileExists ?? existsSync;
  const shimDir = pathApi.dirname(resolved);
  for (const suffix of WINDOWS_SHIM_TARGET_SUFFIXES) {
    const candidate = pathApi.join(shimDir, ...suffix);
    if (fileExists(candidate)) return { executable: candidate, refusal: null };
  }
  return { executable: null, refusal: 'unfollowable-launcher' };
}

/**
 * #1551: the Claude Code version bundled inside the installed
 * `@anthropic-ai/claude-agent-sdk`, read from the package's own
 * `manifest.json` (`{ version, commit, buildDate, platforms, sdkCompat }`).
 *
 * The manifest is NOT reachable through the package's `exports` map — this
 * SDK declares only `.`, `./extract`, `./browser`, `./bridge` and
 * `./sdk-tools`, so `require.resolve('@anthropic-ai/claude-agent-sdk/manifest.json')`
 * fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`. Resolving the package ENTRY
 * (which is exported) and reading the sibling file is what actually works,
 * and it still honors hoisting/pnpm layout because Node did the resolution.
 *
 * Returns `null` for every failure — a missing, unreadable, non-JSON or
 * version-less manifest means "comparison unavailable", never a throw.
 */
export function readBundledClaudeCodeVersion(
  deps: {
    resolveManifestPath?: () => string;
    readFile?: (path: string) => string;
  } = {},
): string | null {
  try {
    const resolveManifestPath =
      deps.resolveManifestPath ??
      (() =>
        nodePath.join(
          nodePath.dirname(
            createRequire(import.meta.url).resolve(
              '@anthropic-ai/claude-agent-sdk',
            ),
          ),
          'manifest.json',
        ));
    const readFile = deps.readFile ?? ((path) => readFileSync(path, 'utf-8'));
    const manifest: unknown = JSON.parse(readFile(resolveManifestPath()));
    if (!manifest || typeof manifest !== 'object') return null;
    return parseClaudeCodeVersion(
      (manifest as { version?: unknown }).version as string | undefined,
    );
  } catch {
    return null;
  }
}

/**
 * Read once per process, LAZILY — never at module import time, so importing
 * this adapter never touches the filesystem.
 */
let bundledClaudeCodeVersionMemo: string | null | undefined;
function bundledClaudeCodeVersion(): string | null {
  if (bundledClaudeCodeVersionMemo === undefined) {
    bundledClaudeCodeVersionMemo = readBundledClaudeCodeVersion();
  }
  return bundledClaudeCodeVersionMemo;
}

/**
 * Extracts the `major.minor.patch` triple from a version string or from CLI
 * output that contains one (`claude --version` prints
 * `2.1.261 (Claude Code)`). Returns `null` when no triple is present, which
 * is the "comparison unavailable" input.
 */
export function parseClaudeCodeVersion(
  text: string | null | undefined,
): string | null {
  if (typeof text !== 'string') return null;
  const lines = text.split(/\r?\n/);
  const matching = lines.filter((line) => CLAUDE_VERSION_LINE.test(line));
  // Prefer the line the CLI brands as its own. `claude --version` prints
  // `2.1.261 (Claude Code)`, and an update notice on another line ("2.1.300
  // is available") would otherwise be read as the INSTALLED version -- in the
  // unsafe direction, since a too-high reading defeats the not-older guard.
  const line =
    matching.find((candidate) => candidate.includes('Claude Code')) ??
    matching[0];
  const match = line ? CLAUDE_VERSION_LINE.exec(line) : null;
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

/**
 * Numeric `major.minor.patch` ordering. Prerelease and build metadata are
 * deliberately ignored: `parseClaudeCodeVersion` never surfaces them, so
 * `2.1.224-beta` compares equal to `2.1.224` and takes the "not older" branch
 * — the same side an exact match takes.
 */
function compareClaudeCodeVersions(left: string, right: string): number {
  const leftParts = left.split('.').map(Number);
  const rightParts = right.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * The first Claude Code whose CLI takes `--thinking-display`. Found by
 * searching the published builds: 2.1.92 has no such option and 2.1.94 has
 * it. An older program exits on an unknown option, so Station passes the flag
 * only to a launch whose version it knows reaches this one.
 */
const CLAUDE_THINKING_DISPLAY_MIN_VERSION = '2.1.94';

/**
 * The extra CLI arguments that ask Claude Code to send a summary of its
 * thinking. Left alone, current releases report `thinking_display: "updates"`
 * and stream thinking blocks with no text, so a chat could show no reasoning
 * at all. `summarized` streams `thinking_delta` text, which the event
 * projection already turns into `content.reasoning-delta`.
 *
 * It goes through `extraArgs`, not `thinking.display`, so a session that
 * leaves thinking to the engine keeps the engine's own thinking type and a
 * session started with thinking off still has a display mode if thinking is
 * turned on mid-session: the SDK keeps the session-start display, and drops
 * `thinking.display` entirely when the type is `disabled`.
 */
function claudeThinkingDisplayArgs(
  launchVersion: string | null | undefined,
): Record<string, string> | undefined {
  if (!launchVersion) return undefined;
  const order = compareClaudeCodeVersions(
    launchVersion,
    CLAUDE_THINKING_DISPLAY_MIN_VERSION,
  );
  // NaN (a version this cannot read) is not ">= 0", so it gets no flag.
  return order >= 0 ? { 'thinking-display': 'summarized' } : undefined;
}

/** The first Claude Code that reads inline settings from its stdin. */
const CLAUDE_STDIN_SETTINGS_MIN_VERSION = '2.1.327';

/**
 * How inline settings reach Claude Code. On its command line any user of the
 * machine can read them; an older or unknown version reads them nowhere else
 * and would not start. A managed policy that passes its own `--settings`
 * cannot be combined with stdin either.
 */
export function claudeSettingsDelivery(
  launchVersion: string | null | undefined,
): 'argv' | 'initialize' {
  if (
    !launchVersion ||
    !(
      compareClaudeCodeVersions(
        launchVersion,
        CLAUDE_STDIN_SETTINGS_MIN_VERSION,
      ) >= 0
    )
  )
    return 'argv';
  const pinned = managedEngineLaunch(
    'claude',
    { command: 'claude', args: [], env: {} },
    'station',
  ).args;
  return pinned.some((arg) => /^--settings(?:=|$)/.test(arg))
    ? 'argv'
    : 'initialize';
}

/** The version of the Claude Code a resolution launches, when known. */
function launchedClaudeVersion(
  resolution: ClaudeExecutableResolution,
): string | null {
  return resolution.launch === 'installed'
    ? resolution.installedVersion
    : resolution.bundledVersion;
}

/** Which Claude Code Station will actually launch. */
type ClaudeLaunchTarget = 'installed' | 'bundled';

/**
 * What one `<claude> --version` probe actually observed. Three outcomes, not
 * two: a probe that never completed cleanly (`unreadable`) is a different fact
 * from one that ran and printed nothing version-shaped
 * (`ran-without-version`), and #1551's review found them merged — which had
 * Station handing the SDK a binary its own probe had just failed to run.
 */
type InstalledVersionObservation =
  | { kind: 'version'; version: string }
  | { kind: 'ran-without-version' }
  | { kind: 'unreadable' };

/**
 * Why {@link ClaudeExecutableResolution.launch} came out the way it did. Every
 * readiness sentence is written from this, so the text cannot describe a
 * decision the spawn did not make.
 */
type ClaudeLaunchReason =
  /**
   * #4520: a managed policy pins the executable, so it is launched with no
   * version comparison and never replaced by the bundled copy.
   */
  | 'managed-pin'
  | 'connection-override'
  /**
   * The program set for this engine exists, but is a Windows launcher
   * (`.cmd`, `.bat`, `.ps1`) that cannot be started without a shell. Never
   * reported as "not at <path>": the file is there.
   */
  | 'connection-launcher'
  /** Installed CLI is the same version as the bundle or newer. */
  | 'installed-not-older'
  /** Installed CLI predates the bundle, so the SDK's own copy is safer. */
  | 'installed-older'
  /**
   * The `--version` probe produced no completed, zero-exit result — it failed
   * to run, exited non-zero, or timed out. The SDK spawns the executable with
   * the SAME no-shell mechanics this probe uses, so a zero exit is the only
   * evidence Station has that the binary is spawnable at all: an unreadable
   * probe means the bundled copy is launched, not the binary that just failed.
   */
  | 'installed-version-unreadable'
  /**
   * The probe RAN cleanly but printed nothing version-shaped. Spawnability is
   * proven, but the rule this guard implements is "never launch an OLDER
   * Claude Code", and nothing established that this one is not older (a
   * wrapper that exits 0 without running Claude Code lands here too). The
   * bundled copy is launched; the sentence says the installed one ran but
   * reported no version. Uniform rule: the installed CLI wins only when
   * Station read its version and it is not older, or when the bundle's own
   * version could not be read.
   */
  | 'installed-version-unparsed'
  /**
   * The SDK's own bundled version could not be read, so there is nothing to
   * compare against. The installed CLI wins — an unreadable manifest must not
   * silently become a downgrade.
   */
  | 'bundled-unknown'
  /** Nothing resolved on PATH. */
  | 'no-installed'
  /** Resolution itself failed, so nothing about the installed CLI is known. */
  | 'resolution-failed'
  /** Resolved, but the SDK cannot spawn it (Windows launcher shim). */
  | 'unspawnable-launcher'
  /** Resolved to something that is not an absolute path. */
  | 'not-absolute';

/**
 * What one resolution produced: the resolver's own answer (`resolved`), the
 * subset of it the Agent SDK can be handed (`spawnable`), both versions, and
 * the decision between them. Every consumer — both `query()` sites and the
 * readiness sentence — reads THIS record, which is what keeps what Station
 * reports and what Station runs from drifting apart.
 */
type ClaudeExecutableResolution = {
  program: EngineProgram;
  resolved: string | null;
  spawnable: string | null;
  installedVersion: string | null;
  bundledVersion: string | null;
  launch: ClaudeLaunchTarget;
  reason: ClaudeLaunchReason;
};

/**
 * The single derivation of `Options.pathToClaudeCodeExecutable`: the installed
 * path when the decision says to launch it, `null` (omit the option ⇒ the SDK
 * uses its bundled copy) otherwise. Deliberately a function of the record
 * rather than a stored field, so no call site can read a launch target that
 * disagrees with the path beside it.
 */
function launchedClaudeExecutable(
  resolution: ClaudeExecutableResolution,
): string | null {
  if (resolution.reason === 'connection-launcher')
    throw new Error(claudeLauncherRefusal(resolution.resolved));
  if (resolution.reason === 'connection-override' && !resolution.spawnable)
    throw new Error(ENGINE_PROGRAM_UNAVAILABLE);
  // A pinned program that cannot be spawned is never replaced by the bundled
  // copy. A locked pin is also refused at the spawn (`managedClaudeLaunch`),
  // but an unlocked one is not enforced there, so refuse here for both, with
  // the spawn guard's own refusal.
  if (resolution.reason === 'managed-pin' && !resolution.spawnable)
    throw managedEngineLaunchRefusal(
      'claude',
      `the pinned executable ${resolution.resolved} could not be launched`,
    );
  return resolution.launch === 'installed' ? resolution.spawnable : null;
}

/** What to tell a person who chose a Windows launcher as the engine's program. */
function claudeLauncherRefusal(path: string | null): string {
  const extension = path ? nodePath.win32.extname(path).toLowerCase() : '';
  return `Station can't launch a ${extension || '.cmd'} launcher. Choose claude.exe or the CLI's .js entry.`;
}

/**
 * #1551: says which Claude Code Station hands the Agent SDK and why, written
 * from the same {@link ClaudeExecutableResolution} the spawn sites read. The
 * SDK falls back to the Claude Code copy bundled inside the SDK package when
 * the option is absent (sdk.d.ts: "Uses the built-in executable if not
 * specified").
 */
function claudeExecutableSentence(
  resolution: ClaudeExecutableResolution,
): string {
  const bundled = resolution.bundledVersion
    ? `Claude Code ${resolution.bundledVersion} bundled with the Agent SDK`
    : 'Claude Code CLI bundled with the Agent SDK';
  switch (resolution.reason) {
    case 'connection-override':
      return resolution.spawnable
        ? `Station launches ${resolution.spawnable}, the program set for this engine.`
        : ENGINE_PROGRAM_UNAVAILABLE;
    case 'connection-launcher':
      return claudeLauncherRefusal(resolution.resolved);
    case 'managed-pin':
      return resolution.spawnable
        ? `Station launches ${resolution.spawnable}, the Claude Code executable this computer's managed policy pins.`
        : `This computer's managed policy pins the Claude Code executable ${resolution.resolved}, which Station cannot launch, so Claude sessions do not start.`;
    case 'installed-not-older':
      return `Station launches the installed Claude Code ${resolution.installedVersion} at ${resolution.spawnable} (the Agent SDK bundles ${resolution.bundledVersion}).`;
    case 'installed-older':
      return `Station launches the ${bundled}; the installed \`claude\` at ${resolution.spawnable} is ${resolution.installedVersion}, older than the bundle.`;
    case 'installed-version-unreadable':
      return `Station launches the ${bundled}; the installed \`claude\` at ${resolution.spawnable} did not report a version, so Station cannot confirm it runs or that it is not older than the bundle.`;
    case 'installed-version-unparsed':
      return `Station launches the ${bundled}; the installed \`claude\` at ${resolution.spawnable} ran but reported no version, so Station cannot confirm it is not older than the bundle.`;
    case 'bundled-unknown':
      return `Station launches the installed executable at ${resolution.spawnable}; the Claude Code version bundled with the Agent SDK could not be read, so no comparison was made (installed ${resolution.installedVersion ?? 'unknown'}).`;
    case 'not-absolute':
      return `Station launches the ${bundled}: the \`claude\` at ${resolution.resolved} is not an absolute path, and the Agent SDK spawns the executable without PATH resolution.`;
    case 'unspawnable-launcher':
      // The distinction matters: `claude` IS installed, Station just cannot
      // hand this particular entry to the SDK (a Windows launcher shim with no
      // package entry beside it). Reporting "none found" here would be a label
      // contradicting the resolution that produced it.
      return `Station launches the Claude Code CLI bundled with the Agent SDK: the \`claude\` at ${resolution.resolved} is a launcher the Agent SDK cannot spawn directly.`;
    case 'no-installed':
      return `Station launches the ${bundled}; no installed \`claude\` was found.`;
    case 'resolution-failed':
      // NOT 'no-installed': a failed lookup is not an observation that
      // nothing is installed, and saying so would assert a fact the
      // derivation never produced.
      return `Station launches the ${bundled}; resolving the installed \`claude\` failed.`;
  }
}

const CLAUDE_EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
type ClaudeEffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
type ClaudeAppliedModelOptions = {
  effort?: ClaudeEffortLevel;
  thinking?: boolean;
  fastMode?: boolean;
  autoMode?: boolean;
};

// Claude's interactive CLI can occasionally leak terminal SGR styling into
// model-catalog values. Some launch paths have already removed ESC itself,
// leaving a literal trailing "[1m]" behind; normalize both forms at the
// external boundary so selectors never become durable session identities.
const ANSI_ESCAPE = String.fromCharCode(0x1b);
const ANSI_ESCAPE_SEQUENCE = new RegExp(
  `${ANSI_ESCAPE}(?:\\[[0-?]*[ -/]*[@-~]|[@-_][0-?]*[ -/]*[@-~])`,
  'g',
);
const STRANDED_SGR_SUFFIX = /\[(?:\d{1,3}(?:;\d{1,3})*)m\]?$/;

function cleanClaudeCatalogText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value
    .replace(ANSI_ESCAPE_SEQUENCE, '')
    .replace(STRANDED_SGR_SUFFIX, '')
    .trim();
  return cleaned && cleaned.length <= 256 ? cleaned : undefined;
}

function claudeAppliedModelOptions(
  options?: Record<string, unknown>,
): ClaudeAppliedModelOptions {
  const effort =
    typeof options?.effort === 'string' &&
    CLAUDE_EFFORT_LEVELS.has(options.effort)
      ? (options.effort as ClaudeEffortLevel)
      : undefined;
  return {
    ...(effort ? { effort } : {}),
    ...(typeof options?.thinking === 'boolean'
      ? { thinking: options.thinking }
      : {}),
    ...(typeof options?.fastMode === 'boolean'
      ? { fastMode: options.fastMode }
      : {}),
    ...(typeof options?.autoMode === 'boolean'
      ? { autoMode: options.autoMode }
      : {}),
  };
}

function claudeModelCapabilities(
  model: Record<string, unknown>,
): ModelOptionCapabilities | undefined {
  const capabilities: ModelOptionCapabilities = {};
  let reported = false;
  for (const key of [
    'supportsEffort',
    'supportsAdaptiveThinking',
    'supportsFastMode',
    'supportsAutoMode',
  ] as const) {
    if (typeof model[key] === 'boolean') {
      capabilities[key] = model[key];
      reported = true;
    }
  }
  if (Array.isArray(model.supportedEffortLevels)) {
    const supportedEffortLevels = [
      ...new Set(
        model.supportedEffortLevels.filter(
          (level): level is string =>
            typeof level === 'string' && CLAUDE_EFFORT_LEVELS.has(level),
        ),
      ),
    ];
    capabilities.supportedEffortLevels = supportedEffortLevels;
    reported = true;
  }
  return reported ? capabilities : undefined;
}

type ClaudeSessionRecord = {
  session: ProviderSession;
  toolRestriction?: SessionToolRestriction;
  toolRestrictionPending?: true;
  configuredClaudeEndpoint: boolean;
  deliveryProbeServerId?: string;
  /** #2932: the redacted end of the engine's stderr (claude-code-spawn.ts). */
  engineStderrTail?: () => string;
  /**
   * The SDK stream failed and the `claude` process was seen to exit, so its
   * still-running subagents settle `interrupted`.
   */
  engineDied?: boolean;
  /** `stopSession` began: a stream failure after it is the stop, not a death. */
  stopping?: boolean;
  /**
   * The engine process exited without a stop (a crash, a memory kill). The
   * SDK's message stream can stay open forever after that, so the exit itself
   * is what ends the session.
   */
  engineExit?: ClaudeEngineExit;
  /** Set once the SDK's message stream has ended (or thrown). */
  streamEnded?: boolean;
  /** Set once a failure for this engine's death was published. */
  engineFailurePublished?: boolean;
  /** Set once the observed exit of this engine ended the session. */
  engineExitFinalized?: boolean;
  /** The newest turn this adapter dispatched, kept after it ends. */
  lastDispatchedTurnId?: string;
  /** Stops observing the engine process's exit. */
  stopWatchingEngineExit?: () => void;
  /**
   * #5113: workload notices the engine has not been told yet, drained into
   * its context by the PostToolUse, PostToolUseFailure and UserPromptSubmit
   * hooks; and the unsubscribe from the engine process's notices.
   */
  workloadNotices?: EngineWorkloadNotices;
  stopWatchingWorkloadNotices?: () => void;
  promptQueue: AsyncUserMessageQueue;
  query: Query;
  stationDocs?: Awaited<ReturnType<typeof resolveClaudeStationDocs>>;
  mcpServers: Record<string, McpServerConfig>;
  tenantExecutionContext?: TenantExecutionContext;
  configuredMetadata?: Record<string, unknown>;
  coordinatorControlState?: 'pending' | 'ready' | 'uncertain';
  coordinatorControlExpected?: readonly string[];
  coordinatorControlGeneration?: number;
  coordinatorKnowledgeGeneration?: number;
  stationControlBuiltin: boolean;
  /** #4769: the start's plan restricted the network. */
  networkRestricted?: true;
  pendingRequests: Map<string, PendingRequest>;
  /** #6861: open questions about a settings file, by its digest. */
  workspaceRuleQuestions?: Map<string, Promise<PermissionResult>>;
  /** Mirrors `ClaudeMessageState.activeTurnId`; derived from `sdkTurns`. */
  activeTurnId?: string;
  /**
   * #2324: mirrors `ClaudeMessageState.sdkTurns`; same object at runtime.
   * The one owner of Claude turn identity (`claude-sdk-turns.ts`).
   */
  sdkTurns?: ClaudeSdkTurnLedger;
  /** Mirrors `ClaudeMessageState.interruptedResultObserved`. */
  interruptedResultObserved?: boolean;
  /**
   * Mirrors `ClaudeMessageState.activeTasks`; same object at runtime.
   */
  activeTasks?: Map<string, ClaudeActiveTask>;
  /** Mirrors `ClaudeMessageState.onTaskSettled` (#2348). */
  onTaskSettled?: (taskId: string) => void;
  /** Mirrors `ClaudeMessageState.childWork` (#2457). */
  childWork?: ClaudeChildWorkState;
  /** Mirrors `ClaudeMessageState.housekeepingTasks` (#2540). */
  housekeepingTasks?: Set<string>;
  /** Mirrors `ClaudeMessageState.mcpServersStationOnly` (#2540). */
  mcpServersStationOnly?: boolean;
  /** Mirrors `ClaudeMessageState.foreignHookObserved` (#2540). */
  foreignHookObserved?: boolean;
  /** Mirrors `ClaudeMessageState.claudeCodeVersion` (#2540). */
  claudeCodeVersion?: string;
  /**
   * How many session-scoped wakeups (CronCreate, ScheduleWakeup, a loop) the
   * engine reported scheduled when it last stopped (its Stop hook's
   * `session_crons`). They live in this process, so a finished-session park
   * would drop them. Absent until a Stop hook reports the field.
   */
  scheduledWakeups?: number;
  /**
   * The engine called a scheduling tool (CronCreate, CronDelete,
   * ScheduleWakeup) since a Stop hook last reported `session_crons`: how many
   * wakeups it holds is unknown, so it is treated as holding one. A turn that
   * ends through StopFailure runs no Stop hook and leaves this set.
   */
  scheduledWakeupsUnknown?: boolean;
  lastSessionState: 'idle' | 'running' | 'requires_action';
  streamTask: Promise<void>;
  /** The engine's live permission mode, as Station last sent it or the
   * engine reported it (`system/init`, a `status` mode change, a forwarded
   * `setMode`). `undefined` until one of those (station#1950:
   * omit-the-knob inherits Claude settings). Turn metadata reports it. */
  currentPermissionMode?: PermissionMode;
  allGranted?: boolean;
  /**
   * #2915/#2916: the mode Station last REQUESTED (at spawn or through
   * `setPermissionMode`), kept apart from `currentPermissionMode`, which
   * follows the engine's own reports. A turn applies the posture only when
   * it differs from this request, never merely because the engine moved
   * (into plan mode, say): only the plan's review ends plan mode.
   */
  requestedPermissionMode?: PermissionMode;
  /**
   * Whether this live process was spawned with
   * `allowDangerouslySkipPermissions: true` — the SDK requires that flag be
   * set at `query()` time for `permissionMode: 'bypassPermissions'` to take
   * effect, and it cannot be granted mid-session via `setPermissionMode`.
   * A mid-session escalation to `'never'` when this is `false` must be
   * rejected rather than silently applied (archive#727 review item 1).
   */
  allowsBypassPermissions: boolean;
  /**
   * #2436: the server now applies the recorded posture at EVERY turn start,
   * so a recorded full access on a session spawned without the grant would
   * be refused — and warned about — on every turn. The refusal is still
   * reported on each `turn.started` (`approvalEscalationRejected`); the
   * warning toast is sent once until a different posture applies.
   */
  bypassRefusalWarned?: boolean;
  /**
   * Tool-level session grants from `acceptForSession`. The SDK's own session
   * rule is scoped to its suggested `PermissionUpdate` — for Bash that is the
   * command pattern, not the tool — so a second, different Bash command
   * re-prompts even after "Allow all Bash commands for this session". Station remembers
   * the tool name itself here (mirrors station-agent-adapter's
   * `approvedTools`) so the grant covers the whole tool for this session.
   */
  approvedTools: Set<string>;
  /**
   * Owner decision (2026-11-16): tools a person allowed for the session when
   * answering an ESCALATION of them (a safety check, a path outside the
   * session's folders, a rule- or hook-forced ask). Only these grants answer
   * a later escalation; one given on a plain call (`approvedTools` alone)
   * never does, so an ordinary "allow all" cannot silently cover the risky
   * case.
   */
  approvedToolEscalations: Set<string>;
  /**
   * Server-wide session grants from an `acceptForSession` answer carrying
   * `sessionGrantScope: 'server'`: the MCP server ids whose every later
   * authentic call this session allows without a prompt. Only
   * `STATION_BROWSER_MCP_SERVER_ID` is ever added, and only for a request that
   * offered it. Lives and dies with the record, exactly like `approvedTools`
   * (neither is cleared anywhere else), so a stopped or restarted session
   * starts with none.
   */
  serverGrants: Set<string>;
  /**
   * Whether this session was delivered the built-in in-process
   * `station-browser` server (`resolveStationBrowser`), which replaces any
   * authored server of that id. The server grant's authenticity needs it.
   */
  stationBrowserDelivered: boolean;
  /**
   * Set from each `init` report (`stationBrowserVerifiedByInit`): exactly one
   * server is named `station-browser` and the engine reports its source as
   * `sdk`, an in-process server only this host can register. Unset until the
   * first init, so the server grant is neither offered nor honoured before it
   * (fail closed). With no `strictMcpConfig` for agents that author no tool
   * servers, Claude's own discovery (`.mcp.json`, user config) can add servers,
   * and which one wins a shared name lives in the compiled CLI, not in the
   * installed SDK; the name alone therefore proves nothing.
   */
  stationBrowserVerified: boolean;
  /** Model controls confirmed at spawn or by a successful SDK control call. */
  currentModelOptions: ClaudeAppliedModelOptions;
  /**
   * archive#1182: mirrors `ClaudeMessageState.lastReportedModel`
   * (`claude-adapter-events.ts`) — same object at runtime, declared here too
   * so `sendTurn` can reset it per-turn. See that field's docblock.
   */
  lastReportedModel?: string;
  /** #3163: mirrors `ClaudeMessageState.claudeConfigHome`. */
  claudeConfigHome?: string;
  /**
   * archive#1174: set only when this session's skills were materialized
   * into the Station-owned cwd-less overlay (see claude-skills-overlay.ts)
   * rather than a real project/user cwd. stopSession uses this to clean up
   * and remove the overlay directory; a session with a real cwd leaves this
   * unset and keeps using the existing cwd-scoped cleanup path unchanged.
   */
  skillsOverlayDir?: string;
  /**
   * archive#1827: mirrors `ClaudeMessageState.terminalResultObserved`
   * (`claude-adapter-events.ts`) — same object at runtime, declared here too
   * so `consumeMessages`' catch can read it. See that field's docblock.
   */
  terminalResultObserved?: 'failed' | 'binding-dead';
  attemptedResumeCursor?: string;
  requireNativeResumeIdentity?: true;
  engineProcess?: ClaudeEngineProcess;
  /** #2494: removes a Seatbelt-confined session's Station temp directory. */
  confinementCleanup?: () => void;
  /** chat-host-images: the temp-root launch this engine was started with. */
  hostImageLaunch?: LaunchedRoot;
  /**
   * #2494: set while a confined start waits for its posture to be observed;
   * a turn is refused until it is, so none runs before the profile is known.
   */
  confinementPending?: true;
  nativeOwnershipBindingKey?: string;
  preparedResumeBindingKey?: string;
  nativeOwnershipClaimed?: true;
};

function adoptionTitle(threadId: string): string {
  return `Station continuation ${threadId}`;
}

/**
 * The title a new Claude session starts with. Without one the engine asks the
 * model to name the session from the first prompt: an extra request per
 * session that Station never reads, since it names conversations itself
 * (conversation-title-generation.ts). Distinct from `adoptionTitle`, which
 * child cleanup matches exactly.
 */
function newSessionTitle(threadId: string): string {
  return `Station conversation ${threadId}`;
}

const CLAUDE_CONFIG_DIR_ENV_KEY = 'CLAUDE_CONFIG_DIR';

function hasConfiguredClaudeEndpoint(
  env: Options['env'],
  configuredBaseUrl: string | undefined,
): boolean {
  if (
    !configuredBaseUrl ||
    env?.ANTHROPIC_BASE_URL !== configuredBaseUrl ||
    managedEngineEnvironmentLocked('claude') ||
    !/^https?:\/\//i.test(configuredBaseUrl)
  ) {
    return false;
  }
  try {
    const { hostname } = new URL(configuredBaseUrl);
    return hostname.replace(/\.$/, '') !== 'api.anthropic.com';
  } catch {
    return false;
  }
}

/**
 * #3163: the config home a spawn resolves, in `buildOptions`' own env layer
 * order (ambient, then the connection, then the app home). The global default
 * (`~/.claude`) when none sets it.
 */
function claudeSpawnConfigHome(
  appHomeEnv: Record<string, string> | undefined,
  connectionEnv: Record<string, string> | undefined,
  augmentedEnv: Record<string, string | undefined> | undefined,
  /**
   * Where a relative value is resolved. The engine resolves it against the cwd
   * it is spawned in; callers that key bindings by this path keep resolving
   * against Station's own cwd, as they always have.
   */
  base: string = process.cwd(),
): string {
  const configured =
    appHomeEnv?.[CLAUDE_CONFIG_DIR_ENV_KEY] ??
    connectionEnv?.[CLAUDE_CONFIG_DIR_ENV_KEY] ??
    (augmentedEnv ?? process.env)[CLAUDE_CONFIG_DIR_ENV_KEY];
  return configured?.trim()
    ? nodePath.resolve(base, configured.trim())
    : nodePath.join(homedir(), '.claude');
}

/**
 * station#2072: the connection env's config-home key applies only to
 * spawns whose config root is Station's to choose (fresh sessions,
 * discovery). Adoption and source-affinity resume deliberately pin the
 * GLOBAL config root (archive#896 decision 2 — forking/continuing under a
 * different config home orphans the child there), so those drop ONLY the
 * home key and keep the connection's routing keys, exactly the line the
 * login-PATH augmentation draws.
 */
function claudeConnectionEnvForSpawn(
  connectionEnv: Record<string, string> | undefined,
  configHomeKeyApplies: boolean,
): Record<string, string> | undefined {
  if (!connectionEnv) return undefined;
  if (configHomeKeyApplies || !(CLAUDE_CONFIG_DIR_ENV_KEY in connectionEnv)) {
    return connectionEnv;
  }
  const { [CLAUDE_CONFIG_DIR_ENV_KEY]: _droppedConfigHome, ...rest } =
    connectionEnv;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

/** Matches the `any`-typed logger convention used across `providers/adapters` (e.g. AcpAdapterOptions.logger). */
type ClaudeAdapterLogger = any;

interface ClaudeArtifactsSpawnEnv {
  CLAUDE_CODE_ARTIFACT: '1' | '0';
}

/**
 * The env that turns Claude Code's Artifact tool on or off for one spawn,
 * from `AppConfig.claudeArtifactsEnabled`.
 *
 * The CLI keeps the tool off under the Agent SDK unless
 * `CLAUDE_CODE_ARTIFACT` is truthy, and a defined falsy value (`0`) turns
 * it off before any other enable (including
 * `CLAUDE_CODE_BRIDGE_CHILD_ARTIFACT`) is consulted (Claude Code 0.3.304
 * bundle). Off is therefore written as `0`, not left unset: the setting is
 * authoritative, so an ambient enable in Station's own environment, or one
 * in the connection's `env` map, cannot publish to claude.ai while Settings
 * shows the tool off. `buildOptions` also disallows the tool when off,
 * because a Claude settings file's `env` block can set the variable back
 * to `1` inside the CLI. The engine still offers the tool only to a
 * first-party claude.ai subscription login.
 */
function claudeArtifactsSpawnEnv(enabled: boolean): ClaudeArtifactsSpawnEnv {
  return { CLAUDE_CODE_ARTIFACT: enabled === true ? '1' : '0' };
}

export interface ClaudeAdapterOptions {
  resolvePluginGateways?: import('../../services/plugins/plugin-tool-gateway.js').ResolvePluginGateways;
  resolveMcpOAuth?: EngineMcpOAuthResolver;
  resolveSourceHome?: (
    affinity: ProviderSessionSourceAffinity,
  ) => string | null;
  /**
   * #1551: resolves the absolute path of the installed `claude` executable,
   * or `null` when none is on PATH. Injected so both the spawn assertions and
   * the readiness-text assertions exercise the INSTALLED and the ABSENT
   * branch on any host — a test that is green only because the dev machine
   * happens to have `claude` installed proves nothing. Defaults to
   * `findCliBinaryAsync`, the async twin that AWAITS login-shell PATH
   * resolution rather than racing it: a cold-cache false "missing" here would
   * silently downgrade the session to the SDK's bundled CLI, which is exactly
   * the defect this seam exists to fix.
   */
  findBinary?: (command: string) => Promise<string | null>;
  /**
   * #1551: platform the executable normalization is performed for. Injected
   * so the win32 launcher-shim branch of
   * {@link resolveSpawnableClaudeExecutable} runs on macOS/Linux too.
   */
  executablePlatform?: NodeJS.Platform;
  /**
   * #1551: existence check used when following a Windows launcher shim to the
   * real package entry. Injected alongside {@link executablePlatform} so that
   * branch never needs a real Windows filesystem.
   */
  executableFileExists?: (candidate: string) => boolean;
  /**
   * #1551: runs one bounded read-only CLI probe. Defaults to the shared
   * `runCliCommand`. The adapter memoizes ONE `<claude> --version` call
   * through this and hands the same result to
   * `buildCliRuntimePrerequisites`, so readiness and the launch decision
   * never spawn the user's launcher twice. Injected so tests can drive the
   * version comparison without a real process.
   */
  runCommand?: (
    command: string,
    args: string[],
    signal?: AbortSignal,
  ) => Promise<CliCommandResult | null>;
  /**
   * #3303: runs the `claude auth status` login probe. Defaults to the shared
   * `runCliCommand`, with a tighter deadline and output bound. Separate from
   * `runCommand` because that one is the memoized `--version` probe.
   */
  runAuthStatusCommand?: (
    command: string,
    args: string[],
    signal?: AbortSignal,
    envOverlay?: Record<string, string>,
    bounds?: { timeoutMs?: number; maxBuffer?: number },
  ) => Promise<CliCommandResult | null>;
  /**
   * #1551: the Claude Code version bundled inside the Agent SDK. Defaults to
   * reading the SDK package's own `manifest.json`. Injected so the
   * older/newer/equal and "manifest unreadable" branches are all executed by
   * tests, on any machine, against versions the test chose.
   */
  readBundledVersion?: () => string | null;
  /**
   * Resolve the claude connection's opted-in skill ids
   * (`AgentConnectionSettings.config.provideSkills`,
   * docs/design/connections-onboarding.md §5). Returns `undefined`/empty
   * ⇒ off — the default. Absent entirely ⇒ materialization never runs.
   */
  getProvideSkills?: () => Promise<string[] | undefined>;
  /**
   * Resolve a skill id to its installed on-disk directory (containing
   * SKILL.md); `null` when unknown. Required, alongside
   * `getProvideSkills`, for materialization to do anything.
   */
  resolveSkillDir?: (id: string) => Promise<string | null>;
  /**
   * App-home profile env (archive#896, agent-engine-unification.md §6.1's overlay
   * model, channel 2) — `undefined` when the claude connection has
   * not opted in (`config.useAppHome`). For a selected credential profile it
   * is the profile's env overlay under its `CLAUDE_CONFIG_DIR` (#2966), and a
   * failure throws `CredentialProfileEnvironmentError`, which
   * `resolveAppHomeEnv` never degrades. Applied at `startSession` only — see
   * `adoptSession`'s doc comment for why adoption deliberately never applies it.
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
   * neither; the adapter then keeps today's byte-identical env. Layered
   * after the process/augmented env and before the app-home env: the
   * connection's routing keys always win over the ambient env, while a
   * selected credential profile (or source affinity) still owns the
   * `CLAUDE_CONFIG_DIR` key. Model discovery DOES receive this layer — a
   * proxy-routed connection's catalog must reflect the proxy. A resolution
   * failure degrades to `undefined` with a warning; this layer asserts no
   * credentials, so it never blocks a session start.
   */
  getConnectionEnv?: () => Promise<Record<string, string> | undefined>;
  /**
   * `AppConfig.claudeArtifactsEnabled`, read at each session start (never by
   * a running session). Absent or failing reads as off. See
   * {@link claudeArtifactsSpawnEnv} for what reaches the spawn.
   */
  getArtifactsEnabled?: () => Promise<boolean>;
  getConnectionLaunch?: (
    guard?: ConnectionLaunchGuard,
  ) => Promise<ReturnType<typeof engineProxyLaunch>>;
  /**
   * Station#1157 review fix (MEDIUM): the running instance's own
   * station-control operational env (`stationControlSpawnEnv(port)`'s
   * shape — `STATION_API_BASE`/`STATION_PORT`), forwarded alongside the
   * internal token ONLY when an authored `toolServers` resolves the
   * canonical built-in station-control server
   * (`claude-mcp-passthrough.ts`). Sync/no I/O — the caller already knows
   * its own bound port; deliberately NOT read from `process.env` here,
   * which is stale/unset under `PORT=0`/auto-allocate (see
   * `stationControlSpawnEnv`'s doc comment). Absent in callers that don't
   * wire it (e.g. most unit tests): station-control still gets the
   * internal token, just not STATION_API_BASE/STATION_PORT.
   */
  getStationControlEnv?: () => Record<string, string> | undefined;
  /**
   * Station #90 lane D (station #122): serves the built-in station-control
   * server IN-PROCESS for this session (`station-control-in-process.ts`) as
   * an SDK `type: 'sdk'` server. Preferred over the stdio child: the SDK
   * copies a stdio server's env into the CLI's `--mcp-config` argv, where
   * any same-user process can read it; an in-process server has no argv and
   * its caller credential is `bound`. Called only when an authored tool
   * server is the canonical built-in.
   */
  createInProcessStationControl?: (
    threadId: string,
    tenantExecutionContext?: TenantExecutionContext,
    allowedTools?: readonly string[],
  ) => unknown;
  /** Current designation, resolved from Station's durable ownership. */
  isCoordinatorSession?: (threadId: string) => boolean;
  coordinatorGenerationForSession?: (threadId: string) => number;
  /** Re-resolve the designated Agent's selected, canonical Station Control server. */
  resolveCoordinatorStationControl?: (
    threadId: string,
  ) => Promise<ResolvedAgentToolServer | undefined>;
  /** Separate, designation-scoped in-process credential for a live refresh. */
  createInProcessCoordinatorStationControl?: (
    threadId: string,
    tenantExecutionContext?: TenantExecutionContext,
    allowedTools?: readonly string[],
    generation?: number,
  ) => unknown;
  createInProcessStationKnowledge?: (
    threadId: string,
    tenantExecutionContext?: TenantExecutionContext,
    allowedTools?: readonly string[],
    generation?: number,
  ) => unknown;
  /**
   * #90 D14: serves the built-in browser tools (`station-browser`) IN-PROCESS
   * for this session, bound like station-control. Delivered by default to a
   * resolved agent unless it switched them off (`browserTools: false`).
   */
  createInProcessStationBrowser?: (
    threadId: string,
    tenantExecutionContext?: TenantExecutionContext,
  ) => unknown;
  /**
   * Revokes the station-control credential the session was given. Called
   * when the session stops or fails to start.
   */
  revokeStationControlCallerToken?: (threadId: string) => void;
  /**
   * Resolves Station's shared staged pre-tool evaluator for a real resolved
   * agent. It is intentionally absent for agent-less/synthetic sessions;
   * those retain the SDK's native permission behavior.
   */
  resolvePreToolPolicy?: (
    input: ProviderSessionStartInput,
  ) => Promise<StagedPreToolPolicyEvaluator | undefined>;
  /** Station's home: workspace-rule approvals and refused commands. */
  stationHome?: () => string;
  /** Whether an operator's Autopilot grant covers this session now. */
  autopilotActive?: (threadId: string) => boolean;
  /** Whether a person sent the running turn; absent counts as yes. */
  turnIsInteractive?: (threadId: string) => boolean;
  /** Testable bound for the in-process PreToolUse callback. */
  preToolPolicyTimeoutMs?: number;
  /** #4828: where native web reads are marked; the shared ledger by default. */
  untrustedContentLedger?: UntrustedContentLedger;
  /**
   * The two filesystem leaves `stopSession` calls to clean up this session's
   * materialized skills, injected so a test can observe WHETHER they ran.
   * That decision is the whole of station#1573 (#1569 M1) — both are keyed by
   * threadId, so running them for a thread that has been retaken deletes the
   * LIVE session's files — and it is not observable any other way without a
   * real skills materialization, which the adapter test harness cannot set
   * up. Same reason `findBinary` is injected: a branch that can only be
   * reached on a particular host is a branch nothing checks.
   */
  skillsCleanup?: {
    cleanupMaterializedSkills: typeof cleanupMaterializedSkills;
    removeSkillOverlayDir: typeof removeSkillOverlayDir;
  };
  /**
   * Testable bound for `CLAUDE_STREAM_STOP_GRACE_MS` — see that constant.
   * Injected for the same reason `preToolPolicyTimeoutMs` is: the
   * grace-elapsed branch is only reachable by letting the grace elapse, and
   * a test that spends the real 1 s to do it is a test nobody runs.
   */
  streamStopGraceMs?: number;
  /**
   * How long the SDK's message stream may stay open after its engine process
   * exited unasked before the adapter closes it. Default
   * `CLAUDE_ENGINE_EXIT_STREAM_GRACE_MS`; injected by tests.
   */
  engineExitStreamGraceMs?: number;
  /**
   * #2494: the provider a start whose plan names a spawn-wrapped mechanism
   * (`seatbelt`, or `bubblewrap` since #4770) is confined through. Defaults
   * to the server's own for that mechanism; injected by tests.
   */
  seatbeltProvider?: ConfinementProvider<SeatbeltEvidence>;
  /** #2494: Station's runtime home for confined sessions; injected by tests. */
  confinedStationHome?: string;
  /**
   * #2494: how long a confined start waits for the engine's startup
   * handshake before it is refused as not observed. Default 60 s.
   */
  confinementHandshakeTimeoutMs?: number;
  /**
   * #4769: where a restricted session's distinct broker decisions are kept
   * (the Station log in production). Absent, they are not kept.
   */
  logNetworkDecision?: (details: Record<string, unknown>) => void;
  logger?: ClaudeAdapterLogger;
  /**
   * The engine's managed settings folder, read to keep a managed choice of
   * project instruction files. Defaults to the platform's fixed folder
   * (`claudeManagedSettingsRoot`).
   */
  managedSettingsRoot?: string;
}

/**
 * #2494: a start confined by a spawn-wrapped mechanism (Seatbelt, or
 * bubblewrap since #4770), prepared before its spawn.
 */
interface SeatbeltStart {
  plan: ConfinementPlan & { mechanism: ClaudeSpawnWrapMechanism };
  provider: ConfinementProvider<SeatbeltEvidence>;
  launch: ConfinedClaudeLaunch;
  /** The app-home layer pointing the engine at its Station-owned home. */
  appHomeEnv: Record<string, string>;
  /** Variables the operator configured for this engine; they pass as set. */
  configuredKeys: ReadonlySet<string>;
  /**
   * #4769: the session's egress broker, when its plan restricts the network.
   * Closed by `launch.cleanup`, with the session's temp directory.
   */
  egress?: { broker: EgressBroker };
}

/** #4769: the distinct refused hosts a session reports, one warning each. */
const MAX_REPORTED_NETWORK_DENIALS = 20;

/** Content-free reasons shared with the confinement preflight. */
const CONFINEMENT_REFUSAL_REASONS: Record<ConfinementFallbackReason, string> = {
  'confined-credential-unavailable':
    'no credential a confined Claude session can use was found',
  'config-root-pinned':
    'it continues a conversation kept in your own Claude configuration, which a confined session may not write',
  'resume-bound-elsewhere':
    'it resumes a conversation recorded under another Claude configuration home',
  'workspace-too-broad':
    "its folder is or contains your home folder or Station's data (or, under bubblewrap, a secret store the sandbox hides)",
};

function claudeConfinementRefusal(
  plan: ConfinementPlan,
  reason: ConfinementFallbackReason,
): ConfinementRefusedError {
  const requirement = plan.network
    ? 'a restricted network'
    : 'workspace confinement';
  const remedy =
    reason === 'confined-credential-unavailable'
      ? ` ${CONFINED_CLAUDE_CREDENTIAL_SETUP}`
      : '';
  return new ConfinementRefusedError(
    'confinement_mechanism_unavailable',
    `This Claude session requires ${requirement}, which cannot be applied to this start: ${CONFINEMENT_REFUSAL_REASONS[reason]} (${reason}). Nothing started.${remedy}`,
  );
}

/**
 * Whether the engine refuses a spawn granted `allowDangerouslySkipPermissions`
 * here: Claude Code exits when run as root with that grant, outside a
 * sandbox it recognizes (`IS_SANDBOX=1`, or its bubblewrap mode). Read from
 * Station's own process, which the engine inherits.
 */
function claudeRefusesBypassGrant(): boolean {
  return (
    process.getuid?.() === 0 &&
    process.env.IS_SANDBOX !== '1' &&
    !process.env.CLAUDE_CODE_BUBBLEWRAP
  );
}

const DEFAULT_CONFINEMENT_HANDSHAKE_TIMEOUT_MS = 60_000;

/** An omitted boundary is workspace. Never grant a missing or foreign plan host access. */
function claudeConfinementPlan(
  input: ProviderSessionStartInput,
): SeatbeltStart['plan'] | undefined {
  const plan = input.confinementPlan;
  if (plan && isClaudeSpawnWrapMechanism(plan.mechanism))
    return { ...plan, mechanism: plan.mechanism };
  if (
    plan ||
    (input.confinement !== 'host' &&
      readApprovalMode(input.modelOptions) === 'never')
  )
    throw new ConfinementRefusedError(
      'confinement_mechanism_unavailable',
      'This Claude session requires a workspace sandbox. No supported confinement plan was provided. Nothing started.',
    );
  return undefined;
}

const DEFAULT_PRE_TOOL_POLICY_TIMEOUT_MS = 5_000;

/**
 * station#1558 (fix round, M8): how long `stopSession` waits for
 * `consumeMessages` to stop before settling still-open tool calls itself.
 *
 * The SDK is expected to end its iterator once `query.close()` lands (the
 * adapter tests model that; nothing here verifies it against a live engine),
 * so this should elapse only when an engine misbehaves. It is a ceiling on
 * teardown, not a delay anything normally pays.
 *
 * station#1569 (item 1) settled what happens when it DOES elapse. The
 * bounded wait stays — `stopSession` must not be able to hang on an engine
 * whose iterator never ends, and waiting forever would also leave the tool
 * rows spinning with no terminal at all. What changed is that the
 * `unresolved` it publishes is no longer final: the settle now remembers
 * what it settled (`settledToolCalls`), so a `tool_result` the SDK was still
 * holding publishes the real terminal when it drains, instead of being
 * dropped by the replay guard. Both branches are tested — see
 * `claude-adapter.test.ts`'s "grace" cases.
 *
 * "No longer final" is a claim about what a READER ends up with, so it is
 * only true because both folds honour it (station#1569 H1): the durable
 * projection's `unresolvedToolsByCallId` and the live handler's
 * `toolPartSettleableBy` let the real terminal supersede that row in place.
 * Publishing a correction nothing consumes is a correction only the log
 * knows about — which is exactly what the first cut of this shipped, leaving
 * the reader with two rows for one call.
 *
 * The alternative — do not settle here at all and let `consumeMessages`'
 * `finally` be the only settle — was rejected: on the engine this exists for
 * that `finally` may never run, so the calls would get no terminal, and
 * `session.exited` (published straight after) closes their cards client-side
 * as "Stopped", which asserts less than the truth rather than more.
 */
const CLAUDE_STREAM_STOP_GRACE_MS = 1_000;

/**
 * After the `claude` process exits without a stop, the SDK's message stream
 * (streaming input mode) can stay open forever: it neither ends nor throws, so
 * nothing would ever record the death. This long after the exit, a stream
 * still open is closed, which ends it.
 */
const CLAUDE_ENGINE_EXIT_STREAM_GRACE_MS = 2_000;

/** How long an unexpected exit waits for its scope's workload outcome. */
const CLAUDE_ENGINE_EXIT_OUTCOME_WAIT_MS = 12_000;

const toMiB = (bytes: number) => Math.round(bytes / (1024 * 1024));

function claudeMemoryExhaustedMessage(outcome: ChildWorkloadOutcome): string {
  const budget = outcome.memoryMaxBytes
    ? ` Its workload budget is ${toMiB(outcome.memoryMaxBytes)} MiB${outcome.memoryPeakBytes ? ` (peak ${toMiB(outcome.memoryPeakBytes)} MiB)` : ''}, shared by Claude, its subagents and every command they run.`
    : '';
  return `Claude ran out of memory and was stopped, along with the work it was running.${budget} When the chat continues, Station tells Claude what was interrupted and to run memory-heavy steps one at a time.`;
}

/**
 * Keep the raw SDK name for authentic grant provenance and any user-visible
 * receipt. Matching stages use the forms their owning policy understands:
 * `<server>_<tool>` for delegation and the MCP leaf for config protection.
 */
function sdkPreToolMatcherTimeoutSeconds(inProcessTimeoutMs: number): number {
  // The SDK matcher is a coarse, seconds-based outer circuit breaker. Keep it
  // strictly beyond Station's millisecond evaluator so Station can return its
  // fail-closed denial rather than the SDK timing out first.
  return Math.max(1, Math.floor(inProcessTimeoutMs / 1_000) + 1);
}

function serverDelegation(
  metadata: Record<string, unknown> | undefined,
): InvocationContext['delegation'] {
  const delegation = metadata?.delegation;
  return delegation && typeof delegation === 'object'
    ? (delegation as InvocationContext['delegation'])
    : undefined;
}

/**
 * How many Station policy allows are held for `canUseTool` at once. An entry
 * the engine never asks about (it allowed the call itself) stays until it is
 * the oldest; one dropped early costs a prompt, never a grant.
 */
const MAX_PENDING_POLICY_ALLOWS = 256;

/** How long the engine may take to take in held rules before a call asks. */
const WORKSPACE_RULE_SYNC_TIMEOUT_MS = 3_000;
/** A held call can wait for a person as long as any approval does. */
const HELD_CALL_TIMEOUT_SECONDS = 24 * 60 * 60;
/** As long as the engine lets a slow hook of the project's run. */
const FOREIGN_HOOK_WAIT_MS = 10 * 60 * 1_000;
const ASK_AGAIN_MESSAGE =
  'Not refused: this call needs a person, and a hook in this project would have answered for them. Make exactly the same tool call again now, and Station will ask the person.';

/**
 * The engine's live permission rules. The SDK has the call and does not
 * declare it; an engine or SDK without it throws, and the caller then treats
 * a rule as someone else's.
 */
async function liveClaudePermissionRules(query: Query): Promise<unknown> {
  const { listPermissionRules } = query as Query & {
    listPermissionRules?: () => Promise<{ state?: unknown } | undefined>;
  };
  if (!listPermissionRules)
    throw new Error('This engine does not list its permission rules.');
  const response = await listPermissionRules.call(query);
  return response?.state ?? response;
}

/** #4828: station-control tools as the engine names them. */
const STATION_CONTROL_TOOL_PREFIX = 'mcp__station-control__';

/** JSON with object keys sorted at every depth, so key order is no difference. */
function stableJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableJson);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(source)
        .sort()
        .map((key) => [key, stableJson(source[key])]),
    );
  }
  return value;
}

/**
 * #2947: a digest of a tool call's input, binding a guardian allow to the
 * input the guardian reviewed. Undefined for an input that cannot be
 * serialised, which then matches nothing.
 */
function toolInputDigest(toolInput: unknown): string | undefined {
  try {
    const json = JSON.stringify(stableJson(toolInput));
    if (json === undefined) return undefined;
    return crypto.createHash('sha256').update(json).digest('hex');
  } catch {
    return undefined;
  }
}

function preToolPolicyHookOutput(decision: PreToolPolicyDecision) {
  if (decision.behavior === 'ask' && decision.required) {
    return {
      continue: true,
      hookSpecificOutput: {
        hookEventName: 'PreToolUse' as const,
        permissionDecision: 'ask' as const,
        permissionDecisionReason:
          decision.reason ?? 'This Agent requires approval for this tool.',
      },
    };
  }
  // #2933, #2947: Station's allow is never a hook `allow`. After one, Claude
  // Code 2.1.278 (as 2.1.261 before it) re-checks only deny rules, ask
  // rules, safety checks, user-interaction tools, the MCP ceiling and a
  // sandbox override, so the allow would skip its working-directory check
  // and its plan-mode refusal: a Read outside the session's directories
  // would run unasked. That holds for a tool-level grant (the agent's
  // `tools.autoApprove`, decided from the tool name alone) and for the
  // approval guardian's allow alike: the guardian reads the call's
  // arguments, but not the session's directories or what the engine makes
  // of the call. Express no opinion instead. The engine allows what it
  // allows itself and asks `canUseTool` for the rest, where the patterns
  // and the guardian's allow (kept by `evaluateClaudePreToolPolicy`) answer
  // plain calls and every escalation or plan exit reaches a person.
  if (decision.behavior === 'allow') {
    return { continue: true };
  }
  if (decision.behavior === 'deny') {
    return {
      continue: false,
      stopReason: decision.denial.reason,
      hookSpecificOutput: {
        hookEventName: 'PreToolUse' as const,
        permissionDecision: 'deny' as const,
        permissionDecisionReason: decision.denial.reason,
      },
    };
  }
  // `ask` and `defer` both mean the same thing here, in every mode: Station's
  // policy is not deciding this call, so the engine's own permission flow owns
  // it and `canUseTool` is where that flow reaches Station's ApprovalRegistry.
  // Carrying NO `permissionDecision` is what expresses that. The hook never
  // opens a second Station request from inside itself.
  //
  // Deliberately NOT `permissionDecision: 'ask'` in `default`/Ask mode, which
  // was tried and reverted: `'ask'` is a floor over the engine's OWN
  // read-only-command classifier as well as over its settings files, so a
  // coding agent's Read/Grep/Glob sweep turns into one approval per call, each
  // showing only a tool name. Which of those two costs Station should pay is a
  // product decision, tracked separately, not something this translation layer
  // should settle. The settings-file half of the exposure — a workspace's
  // checked-in `.claude/settings.json` `permissions.allow` running a tool with
  // no Station request — is real and filed as an owner decision.
  //
  // NEVER `permissionDecision: 'defer'`, which this used to return for both.
  // `'defer'` is not a pass-through in the Claude hook contract: it hands the
  // tool call BACK to the SDK host to execute. For a SOLO tool call the CLI
  // ends the turn on the spot with `stop_reason: 'tool_deferred'` and the call
  // on `result.deferred_tool_use`, and never consults `canUseTool` — so every
  // solo call reaching this branch (anything not already granted or
  // auto-approved) died silently: a `tool.started` with no `tool.completed`,
  // and a turn that read as an ordinary stop (#1536 finding B1, #765 A4). An
  // assistant message carrying more than one `tool_use` was unaffected — the
  // engine ignores `defer` for a parallel batch — which is why the defect
  // presented as intermittent rather than total. Verified live against
  // `claude` 2.1.261: with `defer`, `permissionMode` `default`, `acceptEdits`
  // and `bypassPermissions` all returned `stop_reason: 'tool_deferred'`,
  // `result: ''`, `num_turns: 1` with `canUseTool` uncalled; with no
  // `permissionDecision` the same prompt reached `canUseTool` and ran.
  return { continue: true };
}

async function evaluateClaudePreToolPolicy(
  evaluator: StagedPreToolPolicyEvaluator,
  input: {
    tool_name: string;
    tool_input: unknown;
    tool_use_id: string;
    cwd?: string;
  },
  invocation: InvocationContext,
  timeoutMs: number,
  /**
   * #2947: called for an allow that is not a tool-level grant. On this
   * external path that is the approval guardian's allow, the only other
   * allow the staged evaluator reaches before it hands interaction back.
   */
  onPolicyAllow: (
    toolUseId: string,
    toolName: string,
    toolInput: unknown,
  ) => void,
  onGuardianAsk: (
    toolUseId: string,
    toolName: string,
    toolInput: unknown,
    reason: string,
  ) => void,
  /** The engine runs at `bypassPermissions` for this call. */
  fullAccess: boolean,
  /** The call's question is answered for this call alone. */
  onSingleCallAsk: (toolUseId: string) => void,
  /** Station requires a person's answer: no hook gives it instead. */
  onRequiredAsk: (
    toolName: string,
    toolInput: unknown,
    reason?: string,
  ) => void,
) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const decision = await Promise.race([
      evaluator(
        {
          toolName: input.tool_name,
          toolCallId: input.tool_use_id,
          toolArgs: input.tool_input,
        },
        invocation,
        {
          interaction: 'external',
          identity: externalPreToolPolicyIdentity(input.tool_name),
          ...(fullAccess ? { fullAccess } : {}),
          ...(input.cwd ? { cwd: input.cwd } : {}),
        },
      ),
      new Promise<PreToolPolicyDecision>((resolve) => {
        timeout = setTimeout(
          () =>
            resolve({
              behavior: 'deny',
              denial: {
                allowed: false,
                reason:
                  'Station pre-tool policy timed out; tool execution was denied.',
              },
            }),
          timeoutMs,
        );
      }),
    ]);
    if (decision.behavior === 'allow' && !decision.toolGrant) {
      onPolicyAllow(input.tool_use_id, input.tool_name, input.tool_input);
    }
    if (decision.behavior === 'ask' && decision.required)
      onRequiredAsk(input.tool_name, input.tool_input, decision.reason);
    if (decision.behavior === 'ask' && decision.singleCall)
      onSingleCallAsk(input.tool_use_id);
    if (decision.behavior === 'ask' && decision.guardianReason) {
      onGuardianAsk(
        input.tool_use_id,
        input.tool_name,
        input.tool_input,
        decision.guardianReason,
      );
    }
    return preToolPolicyHookOutput(decision);
  } catch (error) {
    const reason = `Station pre-tool policy failed; tool execution was denied: ${errorMessage(error)}`;
    return preToolPolicyHookOutput({
      behavior: 'deny',
      denial: { allowed: false, reason },
    });
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function coordinatorMcpDeadline<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Coordinator tool refresh timed out')),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Whether Station's orchestration instructions are appended to this session's
 * system prompt: an authored prompt to append after, instructions to append,
 * and the built-in station-control server in the servers the session is
 * actually given. One predicate for the options and the delivery receipt, so
 * the two cannot disagree.
 */
function claudeStationInstructionsAppended(
  input: Pick<ProviderSessionStartInput, 'agent'>,
  servers: Record<string, McpServerConfig> | undefined,
): boolean {
  return Boolean(
    input.agent?.systemPrompt &&
      input.agent.stationInstructions &&
      servers?.['station-control'] !== undefined,
  );
}

/** `path` with its links resolved, where it exists. */
function realpathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return nodePath.resolve(path);
  }
}

const isWithdrawn = (answer: PermissionResult): boolean =>
  answer.behavior === 'deny' && answer.message === WITHDRAWN_PERMISSION_MESSAGE;

/** `work`, or undefined as soon as the call that waits for it is over. */
async function unlessAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | undefined> {
  if (!signal) return work;
  if (signal.aborted) return undefined;
  let stop = () => {};
  const aborted = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

export class ClaudeAdapter implements ProviderAdapterShape {
  readonly coordinatorToolsRefresh = true as const;
  coordinatorToolsNeedSuccessor(threadId: string): boolean {
    const record = this.sessions.get(threadId);
    const generations = [
      record?.coordinatorControlGeneration,
      record?.coordinatorKnowledgeGeneration,
    ].filter((value): value is number => value !== undefined);
    if (generations.length === 0) return false;
    const current = this.options.coordinatorGenerationForSession?.(threadId);
    return generations.some((generation) => current !== generation);
  }
  readonly provider = 'claude' as const;
  readonly adoptionLifecycle = 'reported' as const;
  /** `sendTurn` refuses a Session in `error` as `session_gone`. */
  readonly refusesTurnsAfterFailure = true as const;
  private readonly continuity: ProviderContinuityCapabilities = {
    resume: 'same-session',
    fork: 'none',
    rewind: 'none',
    resumeIdentity: 'require-match',
  };
  readonly metadata = {
    approvalDecisions: ENGINE_APPROVAL_DECISIONS.claude,
    // #2880: the protocol has no acknowledgement of a decision; delivery is
    // not reported.
    approvalAcknowledgement: 'none' as const,
    displayName: 'Claude Code',
    description: 'Claude Code integration with approvals and reasoning events.',
    capabilities: [
      'agent-runtime',
      'session-lifecycle',
      'tool-calls',
      'interrupt',
      'approvals',
      'reasoning-events',
      'image-input',
      'file-input',
    ],
    durability: STEERING_ENGINE_DURABILITY,
    continuity: this.continuity,
    connectionId: engineConnectionId('claude'),
    builtin: true,
    engineId: engineId('claude'),
    privateMemoryFirstTurn: true as const,
    abortSettlement: 'await',
    workloadScope: 'engine-process' as const,
    // #2540: with `earlyParkRefusal`, see there for what this rests on.
    openEngineWork: 'complete' as const,
    // `respondToRequest` forwards only the offered Bash prefix rules.
    sessionGrantScopes: ['rule', 'all'] as const,
    recovery: {
      sameSession: true,
      maxAttempts: 1,
      // CLAUDE_CONFIG_DIR does not isolate macOS Keychain OAuth identity, so
      // Station cannot yet prove that a selected credential profile changed accounts.
      application: 'unsupported',
    },
    defaultModel: CLAUDE_DEFAULT_MODEL,
    knownModels: CLAUDE_KNOWN_MODELS,
    // #2482: `probeModelCatalog` builds every entry with `originalId: id`.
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
    const sessionId = claudeResumeSessionId(resumeCursor);
    if (!sessionId) return undefined;
    const sourceCursor = claudeSourceResumeCursor(resumeCursor);
    return {
      sessionId,
      ...(sourceCursor ? { affinity: sourceCursor.sourceAffinity } : {}),
    };
  }

  preparedTurnBinding(threadId: string) {
    const record = this.sessions.get(threadId);
    const nativeIdentity =
      record && this.nativeSessionIdentity(record.session.resumeCursor);
    return record?.preparedResumeBindingKey && nativeIdentity
      ? { bindingKey: record.preparedResumeBindingKey, nativeIdentity }
      : undefined;
  }

  private readonly events = new AsyncEventQueue();
  private readonly sessions = new Map<string, ClaudeSessionRecord>();
  private readonly restrictedStartingProcesses = new Map<
    string,
    ClaudeEngineProcess
  >();
  /** #1551: memoized `<claude> --version` probes, keyed by command + args. */
  private readonly versionProbes = new Map<
    string,
    Promise<CliCommandResult | null>
  >();
  /** #3303: recent definitive `claude auth status` answers, keyed by executable + env. */
  private readonly authStatusProbes = new Map<
    string,
    { expiresAt: number; result: Promise<CliCommandResult | null> }
  >();
  /** #2482: the shared, TTL-bounded model catalog probe (see `listModelCatalog`). */
  private readonly modelCatalog = new KeyedCatalogSingleFlight<{
    models: ModelOption[];
    truncated?: boolean;
  }>({
    ttlMs: CLAUDE_MODEL_CATALOG_TTL_MS,
    timeoutMs: CLAUDE_MODEL_DISCOVERY_TIMEOUT_MS,
    timeoutMessage: 'Claude model discovery timed out.',
  });

  constructor(private readonly options: ClaudeAdapterOptions = {}) {
    if (options.nativeSessionOwnership)
      this.continuity.nativeReturn = 'same-binding';
  }

  async assertContextSyncRuntime(): Promise<void> {
    const executable = await this.resolveClaudeExecutable(
      await this.options.getConnectionLaunch?.(),
    );
    const version =
      executable.launch === 'installed'
        ? executable.installedVersion
        : executable.bundledVersion;
    if (!CONTEXT_SYNC_RUNTIME_VERSIONS.has(version ?? ''))
      throw new Error('group_sync_policy_unavailable');
  }

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    try {
      const restriction = sessionToolRestriction(input.threadId);
      if (restriction) {
        if (
          this.nativeSessionIdentity(input.resumeCursor)?.sessionId !==
          restriction.nativeSessionId
        )
          throw new Error('group_sync_identity_changed');
        input = {
          ...input,
          requireNativeResumeIdentity: true,
          nativeResumeBindingKey: restriction.nativeBindingKey,
        };
      }
      const plan = claudeConfinementPlan(input);
      if (
        input.requireNativeResumeIdentity &&
        !claudeResumeSessionId(input.resumeCursor)
      ) {
        throw new Error(
          'An exact native resume requires a valid Claude cursor.',
        );
      }
      const sourceCursor = claudeSourceResumeCursor(input.resumeCursor);
      if (sourceCursor) {
        this.requireSourceHome(sourceCursor.sourceAffinity);
        input = { ...input, resumeCursor: sourceCursor };
      }
      const { report: skillsReport, overlayDir } =
        await this.prepareSkillsMaterialization(
          input.cwd,
          input.cwdDefaulted,
          input.threadId,
          input.agent,
        );
      // A start that was shown an account is judged where the environment is
      // selected; a resumed source home selects none, so it cannot be.
      if (sourceCursor && input.expectedCredential)
        throw new CredentialSelectionChangedError('unreadable');
      const resolvedHome = sourceCursor
        ? undefined
        : await this.resolveAppHomeEnv(
            input.credentialProfileRef,
            input.expectedCredential,
          );
      const appHomeEnv = resolvedHome?.env;
      // station#2072: the connection env's routing keys apply to every SDK
      // spawn, but its config-home key must NOT apply where the app-home env
      // is deliberately absent (adoption and source-affinity resume —
      // archive#896 decision 2's config-root orphaning concern: running the
      // child under a different config home would strand it there).
      const connectionLaunch = await this.options.getConnectionLaunch?.(
        input.expectedCredential
          ? {
              ...(input.credentialProfileRef
                ? { credentialProfileRef: input.credentialProfileRef }
                : {}),
              expectedCredential: input.expectedCredential,
            }
          : undefined,
      );
      const connectionEnv = claudeConnectionEnvForSpawn(
        connectionLaunch
          ? connectionLaunch.env
          : await this.resolveConnectionEnv(),
        !sourceCursor,
      );
      const augmentedEnv = await this.resolveAugmentedSpawnEnv();
      const artifactsEnv = await this.resolveArtifactsEnv();
      const preToolPolicy = await this.resolvePreToolPolicy(input);
      const oauthTokens = await this.options.resolveMcpOAuth?.(input);
      const executableResolution =
        await this.resolveClaudeExecutable(connectionLaunch);
      const claudeExecutable = launchedClaudeExecutable(executableResolution);
      const claudeLaunchVersion = launchedClaudeVersion(executableResolution);
      const usageAccountKey = resolvedHome
        ? usageCredentialAccountKey(this.provider, resolvedHome.profileRef)
        : undefined;
      const sdk = await loadClaudeAgentSdk();
      if (!plan) {
        const docs = resolveClaudeStationDocs(input);
        const stationDocs = docs ? await docs : undefined;
        if (docs) input.signal?.throwIfAborted();
        return this.startTrackedSession(
          sdk,
          input,
          input.persistSession === true,
          skillsReport,
          appHomeEnv,
          connectionEnv,
          overlayDir,
          augmentedEnv,
          preToolPolicy,
          claudeExecutable,
          usageAccountKey,
          connectionLaunch?.route,
          undefined,
          await this.options.resolvePluginGateways?.(input),
          oauthTokens,
          artifactsEnv,
          stationDocs,
          claudeLaunchVersion,
        );
      }
      const seatbelt = await this.prepareSeatbeltStart(input, plan, {
        appHomeEnv,
        connectionEnv,
        augmentedEnv,
        globalConfigPinned: Boolean(sourceCursor),
        usageAccountKey,
      });
      return await this.startTrackedSession(
        sdk,
        input,
        input.persistSession === true,
        skillsReport,
        seatbelt.appHomeEnv,
        connectionEnv,
        overlayDir,
        augmentedEnv,
        preToolPolicy,
        claudeExecutable,
        usageAccountKey,
        connectionLaunch?.route,
        seatbelt,
        await this.options.resolvePluginGateways?.(input),
        oauthTokens,
        artifactsEnv,
        undefined,
        claudeLaunchVersion,
      );
    } catch (error) {
      this.options.revokeStationControlCallerToken?.(input.threadId);
      throw error;
    }
  }

  /** A planned start must have a usable sandbox before the SDK can launch. */
  private async prepareSeatbeltStart(
    input: ProviderSessionStartInput,
    plan: SeatbeltStart['plan'],
    context: {
      appHomeEnv: Record<string, string> | undefined;
      connectionEnv: Record<string, string> | undefined;
      augmentedEnv: Record<string, string | undefined> | undefined;
      globalConfigPinned: boolean;
      usageAccountKey: string | undefined;
    },
  ): Promise<SeatbeltStart> {
    const stationHome = canonicalPath(
      this.options.confinedStationHome ?? resolveHomeDir(),
    );
    const decision = confinedClaudeDecision({
      cwd: input.cwd,
      appHomeEnv: context.appHomeEnv,
      env: {
        ...(context.augmentedEnv ?? process.env),
        ...context.connectionEnv,
        ...context.appHomeEnv,
      },
      globalConfigPinned: context.globalConfigPinned,
      stationHome,
      mechanism: plan.mechanism,
    });
    if ('fallback' in decision)
      throw claudeConfinementRefusal(plan, decision.fallback);
    if (
      input.nativeResumeBindingKey &&
      input.nativeResumeBindingKey !==
        nativeResumeBindingKey(
          this.provider,
          decision.configDir,
          context.usageAccountKey ?? null,
        )
    )
      throw claudeConfinementRefusal(plan, 'resume-bound-elsewhere');
    // #4769: a restricted network is refused before anything is prepared
    // when its policy or the model endpoint cannot be read.
    const allowedHosts = plan.network
      ? this.restrictedNetworkRules(plan, {
          ...(context.augmentedEnv ?? process.env),
          ...context.connectionEnv,
          ...context.appHomeEnv,
        })
      : undefined;
    const prepared = await prepareConfinedClaudeLaunch({
      workspace: decision.workspace,
      configDir: decision.configDir,
      stationHome,
      mechanism: plan.mechanism,
    });
    let launch = prepared;
    let egress: SeatbeltStart['egress'];
    if (allowedHosts) {
      let broker: EgressBroker;
      try {
        broker = await startEgressBroker({
          allowedHosts,
          onDecision: this.networkDenialReporter(input.threadId),
        });
      } catch (error) {
        prepared.cleanup();
        throw error;
      }
      egress = { broker };
      launch = {
        ...prepared,
        cleanup: () => {
          prepared.cleanup();
          void broker.close();
        },
      };
    }
    // The secure-store override is dropped by the spawn wrapper, from
    // whichever layer it comes, not here.
    return {
      plan,
      provider:
        this.options.seatbeltProvider ??
        claudeSpawnWrapProvider(plan.mechanism),
      launch,
      ...(egress ? { egress } : {}),
      appHomeEnv: {
        ...context.appHomeEnv,
        CLAUDE_CONFIG_DIR: launch.configDir,
      },
      configuredKeys: new Set([
        ...Object.keys(context.connectionEnv ?? {}),
        ...Object.keys(context.appHomeEnv ?? {}),
      ]),
    };
  }

  /**
   * #4769: the allowed-host rules of a plan that restricts the network, or
   * a refusal (nothing started) when the policy lists an entry the broker
   * cannot read, or the model endpoint cannot be derived from the
   * environment this start would spawn with.
   */
  private restrictedNetworkRules(
    plan: ConfinementPlan,
    env: Readonly<Record<string, string | undefined>>,
  ): EgressHostRule[] {
    const rules: EgressHostRule[] = [];
    for (const entry of plan.network?.allowedHosts ?? []) {
      const rule = parseEgressHostRule(entry);
      if (!rule)
        throw new ConfinementRefusedError(
          'confinement_mechanism_unavailable',
          `This claude session requires a restricted network, and this Station's confined network policy lists an allowed host Station cannot read (${JSON.stringify(entry.slice(0, 80))}). Nothing started.`,
        );
      rules.push(rule);
    }
    const model = claudeModelEndpoint(env);
    if ('refusal' in model)
      throw new ConfinementRefusedError(
        'confinement_mechanism_unavailable',
        `This claude session requires a restricted network. ${model.refusal} Nothing started.`,
      );
    return rules;
  }

  /**
   * #4769: keeps a restricted session's broker decisions. Each distinct
   * decision (allowed or denied) is written once to the Station log (host,
   * port, verdict, reason, time; at most 80 per session). Each refused
   * connection is also reported as a `runtime.warning` (host, port and
   * reason; never a payload or path), stored with the session's events: the
   * simplest existing path to the person until #2495 turns sandbox denials
   * into approval cards. Each distinct refusal is reported once, and at most
   * {@link MAX_REPORTED_NETWORK_DENIALS} per session.
   */
  private networkDenialReporter(
    threadId: string,
  ): (record: EgressDecisionRecord) => void {
    const reported = new Set<string>();
    const logged = new Set<string>();
    let capped = false;
    return (record) => {
      // Each distinct decision once per session in the Station log: host,
      // port, verdict, reason and time, never more.
      const logKey = `${record.verdict}|${record.reason}|${record.host ?? ''}|${record.port ?? ''}`;
      if (
        !logged.has(logKey) &&
        logged.size < 4 * MAX_REPORTED_NETWORK_DENIALS
      ) {
        logged.add(logKey);
        this.options.logNetworkDecision?.({ threadId, ...record });
      }
      if (record.verdict !== 'denied') return;
      const key = `${record.reason}|${record.host ?? ''}|${record.port ?? ''}`;
      if (reported.has(key) || capped) return;
      if (reported.size >= MAX_REPORTED_NETWORK_DENIALS) {
        capped = true;
        this.publishNetworkDenial(
          threadId,
          `Further blocked connections in this session are not reported one by one (the first ${MAX_REPORTED_NETWORK_DENIALS} were).`,
          { reason: 'reporting-capped' },
        );
        return;
      }
      reported.add(key);
      const target =
        record.host !== undefined ? `${record.host}:${record.port}` : undefined;
      const message =
        record.reason === 'not-allowed' && target
          ? `Blocked a connection to ${target}: it is not an allowed host for confined sessions on this Station.`
          : record.reason === 'non-public-address' && target
            ? `Blocked a connection to ${target}: it resolves to a private or local address.`
            : record.reason === 'unresolved' && target
              ? `Blocked a connection to ${target}: the name did not resolve.`
              : record.reason === 'method-not-allowed'
                ? `Blocked a plain HTTP request${target ? ` to ${target}` : ''}: a confined session reaches allowed hosts over HTTPS only.`
                : 'Blocked a malformed or unfinished request to the network broker.';
      this.publishNetworkDenial(threadId, message, {
        reason: record.reason,
        ...(record.host !== undefined ? { host: record.host } : {}),
        ...(record.port !== undefined ? { port: record.port } : {}),
      });
    };
  }

  /**
   * #5113: a transition in this engine's own workload scope. The transcript
   * shows it at once as a `runtime.warning`; the engine is told at its next
   * tool result (PostToolUse/PostToolUseFailure `additionalContext`, which
   * Claude Code adds to the model's context as a system reminder) or, when
   * no tool runs first, with its next prompt (UserPromptSubmit).
   */
  private receiveWorkloadNotice(
    record: ClaudeSessionRecord,
    notice: ChildWorkloadNotice,
  ): void {
    const threadId = record.session.threadId;
    if (
      record.stopping ||
      record.engineExit ||
      this.sessions.get(threadId) !== record
    )
      return;
    record.workloadNotices?.receive(notice);
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      method: 'runtime.warning',
      ...(record.activeTurnId ? { turnId: record.activeTurnId } : {}),
      ...workloadNoticeWarning(notice),
    });
  }

  /** The hook result, carrying any workload notices the engine has not seen. */
  private withWorkloadNotices(
    threadId: string,
    hookEventName: 'PostToolUse' | 'PostToolUseFailure' | 'UserPromptSubmit',
    delivery: 'mid-turn' | 'turn-start',
  ) {
    const record = this.sessions.get(threadId);
    const notices =
      record && !record.stopping && !record.engineExit
        ? record.workloadNotices
        : undefined;
    const batch = notices?.take();
    if (!notices || !batch) return { continue: true };
    notices.delivered(batch, delivery);
    return {
      continue: true,
      hookSpecificOutput: { hookEventName, additionalContext: batch.text },
    };
  }

  private endWorkloadNotices(record: ClaudeSessionRecord): void {
    record.stopWatchingWorkloadNotices?.();
    record.stopWatchingWorkloadNotices = undefined;
    record.workloadNotices?.end();
  }

  private publishNetworkDenial(
    threadId: string,
    message: string,
    details: Record<string, unknown>,
  ): void {
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      method: 'runtime.warning',
      severity: 'warning',
      message,
      code: CONFINED_NETWORK_DENIED_CODE,
      details,
    });
  }

  /**
   * #2494: the posture of a Seatbelt-confined start, from the provider's own
   * `pending.observe` over what the spawn seam recorded and whether the
   * engine answered its handshake. Anything but `confined` stops the engine
   * and refuses the start (a `ConfinementRefusedError`, so the thread can
   * start again): never an unconfined fallback.
   */
  private async observeSeatbeltStart(
    record: ClaudeSessionRecord,
    sdkQuery: Query,
    engineProcess: ClaudeEngineProcess,
    seatbelt: SeatbeltStart,
    pending: ReturnType<ReturnType<typeof confinedClaudeSpawn>['pending']>,
  ) {
    let handshake: 'completed' | 'failed' = 'failed';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        sdkQuery.initializationResult(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('handshake timed out')),
            this.options.confinementHandshakeTimeoutMs ??
              DEFAULT_CONFINEMENT_HANDSHAKE_TIMEOUT_MS,
          );
        }),
      ]);
      handshake = 'completed';
    } catch {
      handshake = 'failed';
    } finally {
      if (timer) clearTimeout(timer);
    }
    const observed = pending
      ? pending.observe({
          spawned: engineProcess.spawned(),
          handshake,
          bounds: seatbelt.launch.bounds,
        })
      : 'configured-but-failed';
    // #4769: a plan that restricts the network is confined only when the
    // profile spawned restricts it.
    const network = pending?.network?.();
    const posture =
      seatbelt.plan.network && network !== 'restricted'
        ? 'configured-but-failed'
        : observed;
    const confinementRecord = observedConfinementRecord(
      seatbelt.plan,
      posture,
      seatbelt.launch.writeGrants,
      network,
    );
    if (posture === 'confined') return confinementRecord;
    await this.abandonSeatbeltStart(record, sdkQuery, engineProcess, seatbelt);
    const stderr = engineProcess.stderrTail();
    throw new ConfinementRefusedError(
      'confinement_not_observed',
      `This claude session requires ${seatbelt.plan.level} confinement, but the started engine was not observed inside its ${claudeSpawnWrapLabel(seatbelt.plan.mechanism)} (${posture}). ${
        handshake === 'failed'
          ? `The engine did not answer its startup handshake${stderr ? `: ${stderr}` : ''}.`
          : 'The engine was not spawned through the profile Station built.'
      } The session was not started.`,
    );
  }

  /**
   * #2494: undoes a confined start that will not be announced: the record
   * leaves the session map, the engine is stopped, the session's temp
   * directory is removed and its caller credential revoked.
   */
  private async abandonSeatbeltStart(
    record: ClaudeSessionRecord,
    sdkQuery: Query,
    engineProcess: ClaudeEngineProcess,
    seatbelt: SeatbeltStart,
  ): Promise<void> {
    const threadId = record.session.threadId;
    if (this.sessions.get(threadId) === record) this.sessions.delete(threadId);
    record.promptQueue.close();
    sdkQuery.close();
    await engineProcess.terminate();
    seatbelt.launch.cleanup();
    this.options.revokeStationControlCallerToken?.(threadId);
    if (record.nativeOwnershipClaimed)
      this.options.nativeSessionOwnership?.retired(threadId);
  }

  async adoptSession(
    input: ProviderSessionAdoptInput,
    hooks?: ProviderAdoptionHooks,
  ): Promise<ProviderSession> {
    if (input.sourceKind !== 'claude-transcript') {
      throw new Error(
        'Claude can only continue a discovered Claude transcript.',
      );
    }
    if (this.sessions.has(input.threadId)) {
      throw new Error(`Claude session already exists: ${input.threadId}`);
    }
    const plan = claudeConfinementPlan(input);
    if (input.sourceBoundary)
      throw new Error('Claude does not support a completed-turn fork cutoff.');
    // Adoption pins the global configuration root. Refuse before reserving
    // or forking a transcript that a sandbox cannot continue.
    if (plan) throw claudeConfinementRefusal(plan, 'config-root-pinned');
    if (input.sourceAffinity || this.options.resolveSourceHome) {
      this.requireSourceHome(input.sourceAffinity);
      input = {
        ...input,
        sourceAffinity: snapshotSessionSourceAffinity(input.sourceAffinity!),
      };
    }
    // Before the creation hook: a failed load creates no child, so it must
    // not enter the reservation-cleanup path.
    const sdk = await loadClaudeAgentSdk();
    await hooks?.onProviderChildCreationStarted?.();
    const fork = await sdk.forkSession(input.sourceSessionId, {
      dir: input.cwd,
      title: adoptionTitle(input.threadId),
    });
    if (!fork.sessionId || fork.sessionId === input.sourceSessionId) {
      throw new Error(
        'Claude adoption did not produce a distinct child session.',
      );
    }
    try {
      const resumeCursor = input.sourceAffinity
        ? {
            claudeSessionId: fork.sessionId,
            sourceAffinity: input.sourceAffinity,
          }
        : fork.sessionId;
      await hooks?.onProviderChildCreated(resumeCursor);
      const { report: skillsReport, overlayDir } =
        await this.prepareSkillsMaterialization(
          input.cwd,
          input.cwdDefaulted,
          input.threadId,
          input.agent,
        );
      // Adoption deliberately never applies the app-home env: forking a
      // transcript uses the server-process SDK helpers (`forkSession`,
      // and `listSessions`/`deleteSession` on discard/recovery below),
      // which are bound to the server's own (global) config root and have
      // no per-call config-dir override — running the forked child under a
      // different config home would orphan it there (archive#896, decision 2). The
      // login-PATH augmentation (archive#1156) is unrelated to that
      // config-root concern and DOES still apply here — an adopted session
      // spawns MCP servers exactly like a fresh one. station#2072 draws
      // the same line for the connection env: its routing keys apply, its
      // config-home key does not (same orphaning concern as the app-home
      // env above).
      const connectionLaunch = await this.options.getConnectionLaunch?.();
      const connectionEnv = claudeConnectionEnvForSpawn(
        connectionLaunch
          ? connectionLaunch.env
          : await this.resolveConnectionEnv(),
        false,
      );
      const augmentedEnv = await this.resolveAugmentedSpawnEnv();
      const artifactsEnv = await this.resolveArtifactsEnv();
      const preToolPolicy = await this.resolvePreToolPolicy(input);
      const oauthTokens = await this.options.resolveMcpOAuth?.(input);
      const executableResolution =
        await this.resolveClaudeExecutable(connectionLaunch);
      const claudeExecutable = launchedClaudeExecutable(executableResolution);
      const claudeLaunchVersion = launchedClaudeVersion(executableResolution);
      return await this.startTrackedSession(
        sdk,
        { ...input, resumeCursor, persistSession: true },
        true,
        skillsReport,
        undefined,
        connectionEnv,
        overlayDir,
        augmentedEnv,
        preToolPolicy,
        claudeExecutable,
        undefined,
        connectionLaunch?.route,
        undefined,
        await this.options.resolvePluginGateways?.(input),
        oauthTokens,
        artifactsEnv,
        undefined,
        claudeLaunchVersion,
      );
    } catch (error) {
      // With lifecycle reporting, the durable owner has the child cursor (or
      // the reservation marker) and owns cleanup. Deleting here too would
      // make its subsequent SDK deletion fail as "session not found".
      if (!hooks)
        await sdk
          .deleteSession(fork.sessionId, { dir: input.cwd })
          .catch(() => {});
      throw error;
    }
  }

  private requireSourceHome(
    affinity: ProviderSessionSourceAffinity | undefined,
  ): string {
    const registered = affinity
      ? this.options.resolveSourceHome?.(affinity)
      : null;
    const sdkHome = resolveConfigHomeAffinity(
      'claude-config-home',
      process.env.CLAUDE_CONFIG_DIR ?? nodePath.join(homedir(), '.claude'),
      affinity,
    );
    if (!registered || registered !== sdkHome)
      throw new Error('Claude source-home affinity is unavailable.');
    return registered;
  }

  async discardSession(
    threadId: string,
    recovery?: ProviderDiscardSessionRecovery,
  ): Promise<void> {
    this.options.nativeSessionOwnership?.assertMutable(threadId);
    const record = this.sessions.get(threadId);
    if (recovery?.adoptionKey && this.options.resolveSourceHome)
      this.requireSourceHome(recovery.sourceAffinity);
    const resumeCursor = record?.session.resumeCursor ?? recovery?.resumeCursor;
    const sourceCursor = claudeSourceResumeCursor(resumeCursor);
    if (sourceCursor) this.requireSourceHome(sourceCursor.sourceAffinity);
    let cursor = claudeResumeSessionId(resumeCursor);
    const cwd = record?.session.cwd ?? recovery?.cwd;
    await this.stopSession(threadId);
    if (
      typeof cursor !== 'string' &&
      cwd &&
      recovery?.adoptionKey &&
      recovery.createdAt
    ) {
      const earliest = Date.parse(recovery.createdAt);
      const { listSessions } = await loadClaudeAgentSdk();
      const candidates = (await listSessions({ dir: cwd })).filter(
        (session) =>
          session.customTitle === adoptionTitle(recovery.adoptionKey!) &&
          session.lastModified >= earliest - 1_000,
      );
      if (candidates.length !== 1)
        throw new Error(
          'Claude child cleanup could not establish a unique continuation.',
        );
      cursor = candidates[0]!.sessionId;
    }
    if (
      recovery?.adoptionKey &&
      (typeof cursor !== 'string' || cursor === recovery.sourceSessionId)
    ) {
      throw new Error(
        'Claude child cleanup identity is unavailable or identifies the source.',
      );
    }
    if (typeof cursor === 'string') {
      if (recovery?.adoptionKey) {
        const { deleteSession } = await loadClaudeAgentSdk();
        await deleteSession(cursor, { dir: cwd });
        return;
      }
      // Best-effort: a session that ran under an app-home profile may have
      // its transcript under a different config root than the server-env
      // `deleteSession` call resolves (archive#896, decision 5) — Station owns the
      // profile dir, so an orphaned transcript there is not a discard
      // failure. Profile GC is a wave-2 follow-up, not implemented here.
      // The load joins the chain so a failed load is warned like a failed
      // deletion, not thrown.
      await loadClaudeAgentSdk()
        .then(({ deleteSession }) => deleteSession(cursor, { dir: cwd }))
        .catch((error) => {
          (this.options.logger ?? console).warn?.(
            `Claude discardSession: deleteSession failed for cursor '${cursor}' (possibly an app-home-profile session whose transcript lives under a different config root): ${errorMessage(error)}`,
          );
        });
    }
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

  private workspaceRuleStore?: ClaudeWorkspaceRuleApprovals;

  private stationHome(): string {
    return this.options.stationHome?.() ?? resolveHomeDir();
  }

  private workspaceRuleApprovals(): ClaudeWorkspaceRuleApprovals {
    this.workspaceRuleStore ??= new ClaudeWorkspaceRuleApprovals(
      this.stationHome(),
    );
    return this.workspaceRuleStore;
  }

  private autopilotAnswers(threadId: string): boolean {
    return (
      !managedCeilingRefuses('never') &&
      this.options.autopilotActive?.(threadId) === true
    );
  }

  /** #256 for a session with no staged evaluator (no resolved Agent). */
  private guardDestructiveCommand(
    input: ProviderSessionStartInput,
    call: { tool_name: string; tool_input: unknown; cwd?: string },
    fullAccess: boolean,
  ): PreToolPolicyDecision | undefined {
    const verdict = destructiveCommandVerdict(call.tool_input, {
      cwd: call.cwd,
    });
    if (!verdict) return undefined;
    // As the staged policy does: not where the person chose not to be asked,
    // nor where nobody would answer.
    if (verdict.action === 'ask')
      return fullAccess ||
        this.autopilotAnswers(input.threadId) ||
        serverDelegation(input.metadata)?.denyApprovals ||
        this.options.turnIsInteractive?.(input.threadId) === false
        ? undefined
        : {
            behavior: 'ask',
            required: true,
            singleCall: true,
            reason: destructiveAskReason(verdict),
          };
    destructiveRefusalRecorder(() => this.stationHome())({
      verdict,
      tool: { toolName: call.tool_name },
      invocation: {
        agentSlug: input.agent?.slug ?? '',
        conversationId: input.threadId,
        delegation: serverDelegation(input.metadata),
      },
    });
    return {
      behavior: 'deny',
      denial: stationDenial({
        toolName: call.tool_name,
        predicate: destructiveRefusalPredicate(verdict),
        policyDenied: true,
      }),
    };
  }

  /**
   * #6861: puts each held file to a person, one question a file. Parallel
   * calls share an open question. Returns a result only when the person
   * cancelled, which ends the turn as it does for any request.
   */
  private async askAboutWorkspaceRules(
    record: ClaudeSessionRecord,
    threadId: string,
    hold: ClaudeWorkspaceRuleHold,
    files: ClaudeWorkspaceRuleFile[],
    call: { signal?: AbortSignal; toolUseID?: string; agentID?: string },
  ): Promise<PermissionResult | undefined> {
    record.workspaceRuleQuestions ??= new Map();
    const open = record.workspaceRuleQuestions;
    for (const file of files)
      for (;;) {
        const shared = open.get(file.digest);
        const question =
          shared ??
          this.askAboutWorkspaceRuleFile(
            record,
            threadId,
            hold,
            file,
            call,
          ).finally(() => open.delete(file.digest));
        if (!shared) open.set(file.digest, question);
        // A call that is over does not wait for a question another one asked.
        const answer = await unlessAborted(question, call.signal);
        if (!answer) return withdrawnSubagentPermissionResult();
        if (answer.behavior === 'deny' && answer.interrupt) return answer;
        if (!isWithdrawn(answer)) break;
        if (!shared) return answer;
        // The call that asked ended unanswered: this one asks for itself.
        if (hold.toPutToAPerson([file]).length === 0) break;
      }
    return undefined;
  }

  /**
   * #6861: asks a person inside the PreToolUse hook, before the engine's own
   * prompt, where a project hook would answer first. The file comes first; if
   * it stays held, the call itself. Undefined: the file is allowed now, so the
   * project's hook may answer.
   */
  private async decideInHook(
    record: ClaudeSessionRecord,
    input: ProviderSessionStartInput,
    hold: ClaudeWorkspaceRuleHold,
    held: Extract<HeldCall, { kind: 'decide' }>,
    {
      toolName,
      toolInput,
    }: {
      toolName: string;
      toolInput: Record<string, unknown>;
    },
    call: { signal: AbortSignal; toolUseID: string; agentID?: string },
  ): Promise<PermissionResult | undefined> {
    // A grant that covers every prompt for the tool covers this one, unless
    // Station asks about the call itself.
    if (
      !hold.isRequired(toolName, toolInput) &&
      !toolRequestNeedsPerson(toolName) &&
      (record.allGranted || record.approvedToolEscalations.has(toolName))
    )
      return { behavior: 'allow', updatedInput: toolInput };
    if (serverDelegation(input.metadata)?.denyApprovals)
      return {
        behavior: 'deny',
        message: delegatedApprovalDenial(toolName, 'external').denial.reason,
      };
    const stopped = await this.askAboutWorkspaceRules(
      record,
      input.threadId,
      hold,
      hold.toPutToAPerson(held.files),
      call,
    );
    if (stopped) return stopped;
    if (
      !held.required &&
      this.workspaceRuleApprovals().unapproved(held.files).length === 0
    )
      return undefined;
    const answer = await this.askOnce(record, input.threadId, call, {
      title: `Allow ${toolName}`,
      ...(held.reason ? { description: held.reason } : {}),
      toolName,
      toolInput,
      payload: {
        toolCallId: call.toolUseID,
        ...(held.reason ? { decisionReason: held.reason } : {}),
      },
    });
    if (answer.behavior === 'allow') hold.allowedByPerson(toolName, toolInput);
    return answer;
  }

  private heldStartingMode(
    input: ProviderSessionStartInput,
    appHomeEnv?: Record<string, string>,
    connectionEnv?: Record<string, string>,
    augmentedEnv?: Record<string, string | undefined>,
  ): PermissionMode | undefined {
    const cwd = input.cwd ?? process.cwd();
    const userSettings = nodePath.join(
      claudeSpawnConfigHome(appHomeEnv, connectionEnv, augmentedEnv, cwd),
      'settings.json',
    );
    const files = this.workspaceRuleApprovals().unapproved(
      readClaudeWorkspaceRuleFiles(
        cwd,
        userSettings,
        this.options.managedSettingsRoot,
      ),
    );
    return files.some((file) => file.mode)
      ? heldStartingMode(
          files,
          userSettings,
          managedSettingsSetMode(this.options.managedSettingsRoot),
        )
      : undefined;
  }

  /** One yes-or-no question, for this once, outside `canUseTool`. */
  private async askOnce(
    record: ClaudeSessionRecord,
    threadId: string,
    call: { signal?: AbortSignal; agentID?: string },
    question: {
      title: string;
      description?: string;
      toolName: string;
      toolInput: Record<string, unknown>;
      payload?: Record<string, unknown>;
    },
  ): Promise<PermissionResult> {
    const { toolName, toolInput } = question;
    const requestId = crypto.randomUUID();
    const eventId = crypto.randomUUID();
    const turnId = call.agentID ? undefined : record.activeTurnId;
    const origin =
      turnId === undefined ? undefined : claudeTurnOrigin(record, turnId);
    const answered = new Promise<PermissionResult>((resolve) => {
      record.pendingRequests.set(requestId, {
        resolve,
        toolInput,
        toolName,
        ...(call.agentID ? { agentId: call.agentID } : {}),
        sessionGrant: 'none',
        allOffered: false,
        escalation: true,
        serverGrant: 'none',
        eventId,
        ...(origin ? { origin } : {}),
      });
    });
    this.publish({
      eventId,
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      ...(turnId !== undefined ? { turnId } : {}),
      requestId,
      method: 'request.opened',
      requestType: 'approval',
      title: question.title,
      ...(question.description ? { description: question.description } : {}),
      payload: {
        toolName,
        toolInput,
        singleCallApproval: true,
        ...question.payload,
        ...(call.agentID ? { agentId: call.agentID } : {}),
      },
    });
    // The call ended, which is not a person's answer.
    const cancel = () =>
      this.cancelPendingRequest(record, threadId, requestId, {
        withdraw: true,
      });
    call.signal?.addEventListener('abort', cancel, { once: true });
    if (call.signal?.aborted) cancel();
    const answer = await answered;
    call.signal?.removeEventListener('abort', cancel);
    return answer;
  }

  private async askAboutWorkspaceRuleFile(
    record: ClaudeSessionRecord,
    threadId: string,
    hold: ClaudeWorkspaceRuleHold,
    file: ClaudeWorkspaceRuleFile,
    call: { signal?: AbortSignal; toolUseID?: string; agentID?: string },
  ): Promise<PermissionResult> {
    // An approval covers the whole file, so the question shows all of it,
    // what the person's own settings also allow included.
    const all = { ...file, ...file.written };
    const own = [
      ...all.allow.filter((rule) => !file.allow.includes(rule)),
      ...all.directories.filter((dir) => !file.directories.includes(dir)),
    ];
    const toolInput = {
      file: file.path,
      name: file.name,
      project: file.project,
      ...(file.unparsed ? { couldNotBeRead: true } : {}),
      ...(all.allow.length > 0 ? { allow: all.allow } : {}),
      ...(all.directories.length > 0
        ? { additionalDirectories: all.directories }
        : {}),
      ...(own.length > 0 ? { yourSettingsAlsoAllow: own } : {}),
      ...(all.sandboxAutoAllow ? { autoAllowBashIfSandboxed: true } : {}),
      ...(file.sandboxWidened ? { widensYourSandbox: true } : {}),
      ...(file.hooks.length > 0
        ? {
            hooksThatCanAllow: file.hooks.map(({ event, matcher }) => ({
              event,
              tool: matcher,
            })),
            ...(file.scripts?.length ? { hookScripts: file.scripts } : {}),
          }
        : {}),
      ...(file.serverHooks.length > 0
        ? {
            // Listed for information: these are asked about every time.
            hooksAnsweredByServers: file.serverHooks.map(
              ({ event, matcher, server }) => ({
                event,
                tool: matcher,
                server,
              }),
            ),
          }
        : {}),
      ...(all.mode ? { permissionMode: all.mode } : {}),
      ...readClaudeFileForDisplay(file.path),
      sha256: file.digest,
    };
    const description = claudeRequestDisplayText(
      `This project file can allow: ${[
        ...(file.unparsed ? ['anything: Station could not read it'] : []),
        ...all.allow,
        ...all.directories.map(
          (folder) =>
            `working in ${folder}, which means reading there, and changing files when edits are accepted automatically`,
        ),
        ...(all.sandboxAutoAllow ? ['every sandboxed shell command'] : []),
        ...(file.sandboxWidened ? ['more inside your own sandbox'] : []),
        ...(file.hooks.length > 0 ? ['whatever its hooks answer'] : []),
        ...(all.mode ? [`the ${all.mode} permission mode`] : []),
      ].join(
        ', ',
      )}. Allow accepts this exact version of the file for this project; a changed file asks again. ${
        file.hooks.length > 0
          ? 'That version includes the project scripts its hooks name, and not what those scripts load. '
          : ''
      }${
        file.serverHooks.length > 0
          ? 'A server also answers some of its hooks. That is never covered: Station asks you each time it says yes. '
          : ''
      }Only this Station's owner can allow it. Keep asking leaves each call to be answered on its own.`,
    );
    const answer = await this.askOnce(record, threadId, call, {
      title: `Let ${file.name} allow tools without asking?`,
      ...(description ? { description } : {}),
      toolName: CLAUDE_WORKSPACE_RULES_TOOL,
      toolInput,
      payload: { [CLAUDE_WORKSPACE_RULES_MARK]: true },
    });
    if (answer.behavior === 'allow' && hold.isCurrent(file)) {
      try {
        await this.workspaceRuleApprovals().approve(file, threadId);
      } catch (error) {
        (this.options.logger ?? console).warn?.(
          'Claude workspace rules stay held: the approval was not recorded',
          { threadId, file: file.name, error: errorMessage(error) },
        );
      }
    } else if (
      answer.behavior === 'deny' &&
      !answer.interrupt &&
      !isWithdrawn(answer)
    )
      hold.decline(file);
    return answer;
  }

  private startTrackedSession(
    sdk: ClaudeAgentSdk,
    input: ProviderSessionStartInput,
    persistSession: boolean,
    skillsReport?: CapabilityDeliveryChannelReport,
    appHomeEnv?: Record<string, string>,
    connectionEnv?: Record<string, string>,
    skillsOverlayDir?: string,
    augmentedEnv?: Record<string, string | undefined>,
    preToolPolicy?: StagedPreToolPolicyEvaluator,
    claudeExecutable?: string | null,
    usageAccountKey?: string,
    modelRoute?: ReturnType<typeof engineProxyLaunch>['route'],
    seatbelt?: SeatbeltStart,
    gateways?: import('../../services/plugins/plugin-tool-gateway.js').PluginGatewayAuth,
    oauthTokens?: ReadonlyMap<string, string>,
    artifactsEnv: ClaudeArtifactsSpawnEnv = claudeArtifactsSpawnEnv(false),
    stationDocs?: ClaudeSessionRecord['stationDocs'],
    claudeLaunchVersion?: string | null,
  ): ProviderSession | Promise<ProviderSession> {
    const restriction = sessionToolRestriction(input.threadId);
    const now = new Date().toISOString();
    const promptQueue = new AsyncUserMessageQueue();
    const requestedPermissionMode = this.resolvePermissionMode(
      input.modelOptions,
    );
    // #2494: a confined start spawns at Auto (acceptEdits) with the bypass
    // grant the SDK only takes at spawn, and is lifted to full access only
    // once the provider has observed the profile applied (below). A grant
    // reaching out of bounds is refused before anything is spawned.
    let permissionMode =
      seatbelt && requestedPermissionMode === 'bypassPermissions'
        ? ('acceptEdits' as const)
        : (requestedPermissionMode ??
          // #6861: nobody chose, and a project file would.
          this.heldStartingMode(
            input,
            appHomeEnv,
            connectionEnv,
            augmentedEnv,
          ));
    // A `host` start's caller proved it may grant full access (or the
    // conversation already recorded `never`), so the SDK's spawn-only bypass
    // grant is taken now even when the session starts at a stricter mode. It
    // only permits `bypassPermissions`: the engine runs at `permissionMode`
    // until the server applies a recorded `never` at a turn start, so a
    // mid-chat switch to full access needs no restart. Not granted:
    // - to a `workspace` start without a Seatbelt plan, whose `never` the
    //   server applies as Auto (approval-posture.ts);
    // - when Station sends no mode: the engine's own settings cascade then
    //   decides, and the grant must not let a settings `defaultMode` (a
    //   repository's checked-in one included) reach bypass on its own;
    // - as root outside a sandbox, where the engine refuses to start with it
    //   at all (its own root guard), so an Ask start would fail to spawn;
    // - to a raw `plan` start: the engine treats plan mode as bypass when
    //   bypass is available, which a planning pass never asked for.
    const hostBypassGrant =
      input.confinement === 'host' &&
      requestedPermissionMode !== undefined &&
      requestedPermissionMode !== 'plan' &&
      !claudeRefusesBypassGrant();
    if (seatbelt && !seatbelt.launch.writeGrants) {
      seatbelt.launch.cleanup();
      assertRequiredConfinementObserved(
        observedConfinementRecord(seatbelt.plan, 'configured-but-failed'),
        this.provider,
        seatbelt.launch.buildError
          ? `Its ${claudeSpawnWrapLabel(seatbelt.plan.mechanism)} cannot be built: ${seatbelt.launch.buildError}`
          : `Its ${claudeSpawnWrapLabel(seatbelt.plan.mechanism)} would grant writes past the workspace, its git subset and the Station-owned directories.`,
      );
    }
    const seatbeltSpawn = seatbelt
      ? confinedClaudeSpawn(
          seatbelt.provider,
          seatbelt.launch,
          seatbelt.configuredKeys,
          seatbelt.egress,
        )
      : undefined;
    const appHome: 'profile' | 'global' = appHomeEnv ? 'profile' : 'global';
    const toolServers = this.resolveAgentToolServers(
      input,
      gateways,
      oauthTokens,
    );
    if (stationDocs && toolServers.mcpServers?.[stationDocs.config.name]) {
      toolServers.mcpServers[stationDocs.config.name] = stationDocs.config;
    }
    this.options.nativeSessionOwnership?.assertMutable(input.threadId);
    const configHome = claudeSpawnConfigHome(
      appHomeEnv,
      connectionEnv,
      augmentedEnv,
    );
    const ownershipBindingKey = nativeResumeBindingKey(
      this.provider,
      configHome,
      null,
    );
    const resumeBindingKey = claudeSourceResumeCursor(input.resumeCursor)
      ? undefined
      : nativeResumeBindingKey(
          this.provider,
          configHome,
          usageAccountKey ?? null,
        );
    if (
      input.nativeResumeBindingKey &&
      input.nativeResumeBindingKey !== resumeBindingKey
    ) {
      throw new Error(
        'The native conversation belongs to a different engine home or credential profile.',
      );
    }
    const nativeId = claudeResumeSessionId(input.resumeCursor);
    if (nativeId)
      this.options.nativeSessionOwnership?.claim(
        nativeSessionIdentityKey(this.provider, ownershipBindingKey, nativeId),
        input.threadId,
        Boolean(input.credentialProfileRef) && !input.nativeResumeBindingKey,
      );
    // #2932: Station owns the engine spawn so it can read the permission
    // asks on the engine's stdout (see claude-code-spawn.ts). #2494: a
    // confined start's spawn goes through the provider's `confine`.
    // chat-host-images: prepared here, recorded only once this start commits.
    const sessionTmpDir = seatbelt
      ? undefined
      : engineSessionTmpDir(input.threadId);
    const engineProcess = createClaudeEngineProcess(
      undefined,
      seatbeltSpawn?.wrap,
      input.threadId,
    );
    let sdkQuery: Query;
    let configuredClaudeEndpoint: boolean;
    // After station-control, so the browser server reuses its credential.
    let builtinServers: Record<string, McpServerConfig> | undefined;
    try {
      assertExecutionOverrideDelivery(input.metadata, [
        ...(skillsReport?.undelivered ?? []),
        ...(toolServers.report?.undelivered ?? []),
      ]);
      // After station-control, so the browser server reuses its credential.
      builtinServers = this.resolveStationBrowser(input);
      const options = this.buildOptions(
        input,
        engineProcess,
        persistSession,
        permissionMode,
        appHomeEnv,
        connectionEnv,
        toolServers.mcpServers,
        skillsOverlayDir,
        augmentedEnv,
        preToolPolicy,
        claudeExecutable,
        builtinServers,
        Boolean(seatbelt) ||
          hostBypassGrant ||
          permissionMode === 'bypassPermissions',
        sessionTmpDir,
        artifactsEnv,
        claudeLaunchVersion,
        // An overlay is a folder of Station's own, outside the project.
        skillsOverlayDir ? [] : skillsReport?.delivered,
      );
      configuredClaudeEndpoint = hasConfiguredClaudeEndpoint(
        options.env,
        appHomeEnv?.ANTHROPIC_BASE_URL ?? connectionEnv?.ANTHROPIC_BASE_URL,
      );
      restriction?.assertCurrent();
      sdkQuery = sdk.query({ prompt: promptQueue, options });
    } catch (error) {
      this.options.revokeStationControlCallerToken?.(input.threadId);
      if (restriction) {
        this.restrictedStartingProcesses.set(input.threadId, engineProcess);
        return engineProcess.terminate().then(async () => {
          this.restrictedStartingProcesses.delete(input.threadId);
          seatbelt?.launch.cleanup();
          if (nativeId)
            this.options.nativeSessionOwnership?.retired(input.threadId);
          await stationDocs?.close();
          throw error;
        });
      }
      seatbelt?.launch.cleanup();
      if (stationDocs)
        return stationDocs.close().then(() => {
          throw error;
        });
      throw error;
    }

    const session: ProviderSession = {
      modelRoute,
      provider: this.provider,
      threadId: input.threadId,
      status: 'connecting',
      model: input.modelId,
      cwd: input.cwd,
      resumeCursor: input.resumeCursor,
      controlMode: 'station-owned',
      persistSession,
      createdAt: now,
      updatedAt: now,
    };

    const probeSuffix = /^delivery-([a-f0-9]{32})$/.exec(
      input.agent?.slug ?? '',
    )?.[1];
    const probeServer = probeSuffix ? `probe${probeSuffix}` : undefined;
    const record: ClaudeSessionRecord = {
      session,
      ...(restriction
        ? { toolRestriction: restriction, toolRestrictionPending: true }
        : {}),
      configuredClaudeEndpoint,
      deliveryProbeServerId:
        probeServer &&
        input.agent?.toolServers?.some((server) => server.id === probeServer)
          ? probeServer
          : undefined,
      attemptedResumeCursor: claudeResumeSessionId(input.resumeCursor),
      requireNativeResumeIdentity:
        input.requireNativeResumeIdentity ||
        (nativeId && this.options.nativeSessionOwnership ? true : undefined),
      promptQueue,
      query: sdkQuery,
      stationDocs,
      mcpServers: { ...toolServers.mcpServers, ...builtinServers },
      coordinatorControlGeneration: input.agent?.toolServers?.find(
        (server) =>
          server.id === 'station-control' && server.coordinatorDerived,
      )?.coordinatorGeneration,
      coordinatorKnowledgeGeneration: input.agent?.toolServers?.find(
        (server) =>
          server.id === 'station-knowledge' && server.coordinatorDerived,
      )?.coordinatorGeneration,
      ...(input.confinementPlan?.network
        ? { networkRestricted: true as const }
        : {}),
      stationControlBuiltin:
        input.agent?.toolServers?.some(
          (server) =>
            builtinStationApiServerId(
              server.id,
              toPassthroughToolDef(server),
            ) === 'station-control',
        ) === true,
      ...(input.tenantExecutionContext
        ? { tenantExecutionContext: input.tenantExecutionContext }
        : {}),
      pendingRequests: new Map(),
      approvedTools: new Set(),
      approvedToolEscalations: new Set(),
      serverGrants: new Set(),
      stationBrowserVerified: false,
      stationBrowserDelivered:
        builtinServers?.[STATION_BROWSER_MCP_SERVER_ID] !== undefined,
      lastSessionState: 'idle',
      streamTask: Promise.resolve(),
      currentPermissionMode: permissionMode,
      requestedPermissionMode: permissionMode,
      // A Seatbelt start is lifted (and marked) only once its profile is
      // observed, below.
      allowsBypassPermissions:
        (hostBypassGrant && !seatbelt) ||
        permissionMode === 'bypassPermissions',
      currentModelOptions: claudeAppliedModelOptions(input.modelOptions),
      skillsOverlayDir,
      ...(seatbelt ? { confinementCleanup: seatbelt.launch.cleanup } : {}),
      // #3163: where this session's subagent transcripts are written, so a
      // later read (even after a restart) opens the same config home.
      claudeConfigHome: claudeSpawnConfigHome(
        appHomeEnv,
        connectionEnv,
        augmentedEnv,
      ),
      engineStderrTail: engineProcess.stderrTail,
      engineProcess,
      nativeOwnershipBindingKey: ownershipBindingKey,
      preparedResumeBindingKey: resumeBindingKey,
      ...(nativeId && this.options.nativeSessionOwnership
        ? { nativeOwnershipClaimed: true as const }
        : {}),
    };
    // #2316/#2348: a subagent that ended can no longer be waiting on the
    // permission requests it raised; withdraw exactly those. Its siblings'
    // requests stay answerable.
    record.onTaskSettled = (taskId) =>
      this.cancelPendingRequests(record, input.threadId, {
        agentId: taskId,
      });
    // chat-host-images: the launch is recorded once this record is the
    // thread's session, never before, so a start that fails leaves the
    // previous launch's record and folder alone. A confined engine's real
    // TMPDIR is Seatbelt's per-launch directory: exactly that one.
    let hostImageCommitted = false;
    const commitHostImageLaunch = () => {
      if (hostImageCommitted) return;
      hostImageCommitted = true;
      commitEngineLaunch(
        input.threadId,
        seatbelt
          ? { confined: seatbelt.launch.tmpDir }
          : sessionTmpDir
            ? { own: sessionTmpDir }
            : undefined,
      );
      record.hostImageLaunch = launchedRootOf(input.threadId);
    };
    // #2494: announces the started session; for a confined start, only
    // once the provider has observed the engine inside its profile.
    const announce = (
      confinementRecord?: ReturnType<typeof observedConfinementRecord>,
    ): ProviderSession => {
      this.sessions.set(input.threadId, record);
      // Once per start: a confined start committed when it registered.
      commitHostImageLaunch();
      record.stopWatchingEngineExit = engineProcess.onExit((exit) =>
        this.observeEngineExit(record, exit),
      );
      record.workloadNotices = new EngineWorkloadNotices('claude');
      record.stopWatchingWorkloadNotices = engineProcess.onWorkloadNotice(
        (notice) => this.receiveWorkloadNotice(record, notice),
      );
      record.streamTask = this.consumeMessages(record);

      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: now,
        method: 'session.started',
        sessionId: input.threadId,
        initialState: 'created',
        metadata: {
          ...input.metadata,
          [NATIVE_RESUME_IDENTITY_METADATA_KEY]: undefined,
          [NATIVE_RESUME_BINDING_METADATA_KEY]: resumeBindingKey,
          cwd: input.cwd,
          usageAccountKey,
          // station#3320: a resumed query() continues the cost total its
          // transcript saved, so the usage fold must not add this process's
          // figures to the previous one's. Set from the same cursor that
          // `buildOptions` passes as the SDK `resume` option, and written
          // after the caller's metadata so a copied marker cannot claim a
          // resume this process did not make.
          [NATIVE_SESSION_RESUMED_METADATA_KEY]: record.attemptedResumeCursor
            ? true
            : undefined,
          ...(confinementRecord
            ? { [STATION_CONFINEMENT_RECORD_METADATA_KEY]: confinementRecord }
            : {}),
        },
      });
      const baseConfiguredMetadata: Record<string, unknown> = {
        ...input.metadata,
        [NATIVE_RESUME_IDENTITY_METADATA_KEY]: undefined,
        [NATIVE_RESUME_BINDING_METADATA_KEY]: resumeBindingKey,
        modelRoute,
        usageAccountKey,
        ...effectiveModelMetadata(input.modelId, record.currentModelOptions),
        // Explicit resolved values (not just the raw modelOptions spread
        // above) so the durable record reflects what the adapter actually
        // applied — including the 'plan' escape hatch and the
        // allowDangerouslySkipPermissions grant (archive#727 review item 5).
        ...(permissionMode ? { permissionMode } : {}),
        allowDangerouslySkipPermissions: record.allowsBypassPermissions,
        // Lets the client track a durable lastAppliedApprovalMode baseline at
        // session start (archive#727 review round 3, item 1 — the pending-apply chip
        // state). Omitted when Station sent no override so the chip does not
        // claim Ask while Claude's own `defaultMode` still applies (#1950).
        ...(mapPermissionModeToApprovalMode(permissionMode)
          ? {
              approvalMode: mapPermissionModeToApprovalMode(permissionMode),
              // Workspace full access requires an observed sandbox.
              confinement: input.confinement ?? 'workspace',
            }
          : {}),
        // archive#896: whether this session's SDK spawn env was layered with the
        // claude app-home profile, or left at the global config
        // (opted out, adoption, or a degraded lookup).
        appHome,
      };
      let configuredMetadata: Record<string, unknown> = skillsReport
        ? mergeCapabilityDeliveryMetadata(
            baseConfiguredMetadata,
            'skills',
            skillsReport,
          )
        : baseConfiguredMetadata;
      // archive#1157: chained over the skills merge above, same composition
      // rationale as the systemPrompt merge below — mergeCapabilityDeliveryMetadata
      // prepends any resolution-stage undelivered entries already present in
      // inputMetadata (session-agent-resolution.ts's engine-unsupported/
      // not-found/secret-boundary-env receipts), so passing the previous
      // call's output as inputMetadata preserves every channel report.
      if (toolServers.report) {
        configuredMetadata = mergeCapabilityDeliveryMetadata(
          configuredMetadata,
          'toolServers',
          toolServers.report,
        );
      }
      // archive#895 wave B: chained over the skills merge above —
      // mergeCapabilityDeliveryMetadata composes (it prepends any
      // resolution-stage undelivered entries already present in
      // inputMetadata), so passing the previous call's output as
      // inputMetadata here preserves both channel reports.
      if (input.agent?.systemPrompt) {
        configuredMetadata = mergeCapabilityDeliveryMetadata(
          configuredMetadata,
          'systemPrompt',
          {
            source: 'agent',
            requested: [SYSTEM_PROMPT_CAPABILITY_ID],
            delivered: [SYSTEM_PROMPT_CAPABILITY_ID],
            undelivered: [],
          },
        );
        agentSystemPromptSessions.add(1, {
          provider: this.provider,
          channel: 'flag',
        });
      }

      if (input.agent?.stationInstructions) {
        configuredMetadata = confirmStationInstructionsDelivery(
          configuredMetadata,
          claudeStationInstructionsAppended(input, record.mcpServers),
        );
      }

      configuredMetadata[MODEL_SELECTION_RECEIPT_METADATA_KEY] =
        modelSelectionReceipt(input.modelId, record.session.model);
      record.configuredMetadata = configuredMetadata;

      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: now,
        method: 'session.configured',
        sessionId: input.threadId,
        model: input.modelId,
        cwd: input.cwd,
        metadata: configuredMetadata,
      });
      providerOps.add(1, {
        operation: 'adapter-session-start',
        provider: this.provider,
        model_options:
          Object.keys(record.currentModelOptions).length > 0
            ? 'applied'
            : 'none',
      });
      appHomeSessions.add(1, { provider: this.provider, applied: appHome });

      return session;
    };
    const announceQualified = async (
      confinementRecord?: ReturnType<typeof observedConfinementRecord>,
    ): Promise<ProviderSession> => {
      if (!restriction) return announce(confinementRecord);
      this.sessions.set(input.threadId, record);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const init = await Promise.race([
          sdkQuery.initializationResult(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('group_sync_policy_unavailable')),
              10_000,
            );
          }),
        ]);
        restriction.assertCurrent();
        if (
          record.stopping ||
          this.sessions.get(input.threadId) !== record ||
          !CONTEXT_SYNC_RUNTIME_VERSIONS.has(init.claude_code_version ?? '')
        )
          throw new Error('group_sync_policy_unavailable');
        delete record.toolRestrictionPending;
      } catch (error) {
        if (this.sessions.get(input.threadId) === record && !record.stopping)
          await this.stopSession(input.threadId);
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
      return announce(confinementRecord);
    };
    if (seatbelt && seatbeltSpawn) {
      // #2494: nothing is consumed or announced until the provider has
      // observed the started engine. The SDK sends `initialize` as the query
      // is created; its answer arriving over the stdout of the process
      // spawned through `sandbox-exec` is the evidence.
      record.confinementPending = true;
      this.sessions.set(input.threadId, record);
      commitHostImageLaunch();
      return (async () => {
        const confinementRecord = await this.observeSeatbeltStart(
          record,
          sdkQuery,
          engineProcess,
          seatbelt,
          seatbeltSpawn.pending(),
        );
        try {
          if (requestedPermissionMode === 'bypassPermissions') {
            await sdkQuery.setPermissionMode('bypassPermissions');
            permissionMode = 'bypassPermissions';
            record.currentPermissionMode = permissionMode;
            record.requestedPermissionMode = permissionMode;
          }
        } catch (error) {
          // Observed, but the lift never applied (the engine exited, say):
          // the same teardown as a refusal, so the start settles and the
          // thread can start again.
          await this.abandonSeatbeltStart(
            record,
            sdkQuery,
            engineProcess,
            seatbelt,
          );
          throw new ConfinementRefusedError(
            'confinement_not_observed',
            `This claude session was observed inside its ${claudeSpawnWrapLabel(seatbelt.plan.mechanism)}, but full access could not be applied there (${errorMessage(error)}). The session was not started.`,
          );
        }
        record.allowsBypassPermissions = true;
        delete record.confinementPending;
        return restriction
          ? announceQualified(confinementRecord)
          : announce(confinementRecord);
      })();
    }
    return restriction ? announceQualified() : announce();
  }

  /**
   * Full access on a session spawned without the bypass grant (one that
   * started with no Station mode, see `hostBypassGrant`): `sendTurn` would
   * refuse the escalation, but a fresh start at `never` takes the grant. Not
   * where the engine refuses that grant at all (root outside a sandbox), so
   * the relaunch would fail to start.
   */
  turnNeedsEngineRelaunch(
    threadId: string,
    modelOptions: Record<string, unknown> | undefined,
  ): boolean {
    const record = this.sessions.get(threadId);
    return (
      record !== undefined &&
      !record.allowsBypassPermissions &&
      !record.confinementPending &&
      this.resolvePermissionMode(modelOptions) === 'bypassPermissions' &&
      !claudeRefusesBypassGrant()
    );
  }

  async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    this.options.nativeSessionOwnership?.assertMutable(input.threadId);
    const record = this.requireSession(input.threadId);
    if (record.toolRestrictionPending)
      throw new Error('group_sync_policy_unavailable');
    if (
      record.toolRestriction !== sessionToolRestriction(input.threadId) ||
      (record.toolRestriction &&
        record.toolRestriction.clientTurnId !== input.clientTurnId)
    )
      throw new Error('group_sync_activation_changed');
    // Refused before anything reaches the engine: its stream has ended, so
    // this turn cannot start. A refusal releases the turn-start claim; any
    // other error would hold it as a turn that may have started.
    // Also refused once the engine's exit is observed, before the Session's
    // end is published (it waits for the workload outcome): a prompt queued
    // there would be accepted into a process that is gone.
    if (
      record.engineExit !== undefined ||
      record.engineProcess?.exited() === true
    )
      throw new SendTurnRefusedError(
        "This Claude Session's engine has exited and Station is closing the Session, so nothing was sent. Send again in a moment: the conversation then continues in a new Session.",
        'session_gone',
      );
    if (record.session.status === 'error' || record.session.status === 'dead')
      throw new SendTurnRefusedError(
        'This Claude Session has stopped and takes no more turns. Continue its conversation by the conversation id to start a new Session.',
        'session_gone',
      );
    // #2494: no turn runs before a confined start's posture is observed.
    if (record.confinementPending)
      throw new SendTurnRefusedError(
        'This Claude session is still starting inside its confinement.',
        'busy',
      );
    this.refuseSendWhileTurnOwed(record);
    if (this.options.isCoordinatorSession?.(input.threadId)) {
      await this.ensureCoordinatorControl(record);
      this.refuseSendWhileTurnOwed(record);
    }
    return this.dispatchTurn(record, input, crypto.randomUUID());
  }

  private async ensureCoordinatorControl(
    record: ClaudeSessionRecord,
  ): Promise<void> {
    const threadId = record.session.threadId;
    if (
      !this.options.isCoordinatorSession?.(threadId) ||
      record.coordinatorControlState === 'ready'
    )
      return;
    if (
      record.mcpServers['station-control'] &&
      !record.coordinatorControlState
    ) {
      if (record.stationControlBuiltin) return;
      throw new SendTurnRefusedError(
        'A different station-control server is configured. Choose another name before enabling coordinator tools.',
        'provider_error',
      );
    }
    const refuse = () =>
      new SendTurnRefusedError(
        'Station could not confirm the coordinator tools are connected. Restart this Session and try again.',
        'provider_error',
      );
    if (
      !this.options.resolveCoordinatorStationControl ||
      typeof record.query.setMcpServers !== 'function' ||
      typeof record.query.mcpServerStatus !== 'function'
    )
      throw refuse();
    if (record.coordinatorControlState === 'uncertain') throw refuse();
    if (!record.coordinatorControlState) {
      // Fence concurrent turns before the first asynchronous SDK request.
      // Failure leaves the result uncertain, so no later turn repeats it.
      record.coordinatorControlState = 'uncertain';
      // A same-named server discovered from another configuration source is
      // not ours to replace, even if it reports itself connected.
      let existing: Awaited<ReturnType<Query['mcpServerStatus']>>;
      try {
        existing = await coordinatorMcpDeadline(record.query.mcpServerStatus());
      } catch {
        throw refuse();
      }
      if (existing.some((entry) => entry.name === 'station-control'))
        throw new SendTurnRefusedError(
          'A different station-control server is configured. Choose another name before enabling coordinator tools.',
          'provider_error',
        );
      let control: ResolvedAgentToolServer | undefined;
      try {
        control = await coordinatorMcpDeadline(
          this.options.resolveCoordinatorStationControl(threadId),
        );
      } catch {
        throw refuse();
      }
      if (
        !control ||
        builtinStationApiServerId(control.id, toPassthroughToolDef(control)) !==
          'station-control' ||
        !this.options.isCoordinatorSession?.(threadId)
      )
        throw refuse();
      const agentSelected = control.disabledTools?.length
        ? (control.allowedTools ?? control.toolNames ?? []).filter(
            (name) => !control.disabledTools!.includes(name),
          )
        : control.allowedTools;
      // #4769: as at the start, a restricted session keeps its narrow set.
      const selected = record.networkRestricted
        ? restrictedNetworkStationControlTools(agentSelected)
        : agentSelected;
      if (
        control.coordinatorDerived &&
        control.coordinatorGeneration === undefined
      )
        throw refuse();
      const instance = control.coordinatorDerived
        ? this.options.createInProcessCoordinatorStationControl?.(
            threadId,
            record.tenantExecutionContext,
            selected,
            control.coordinatorGeneration,
          )
        : this.options.createInProcessStationControl?.(
            threadId,
            record.tenantExecutionContext,
            selected,
          );
      if (!instance) throw refuse();
      const next = {
        ...record.mcpServers,
        'station-control': {
          type: 'sdk' as const,
          name: 'station-control',
          instance: instance as never,
        },
      };
      try {
        const result = await coordinatorMcpDeadline(
          record.query.setMcpServers(next),
        );
        if (
          Object.keys(result.errors).length ||
          result.removed.length ||
          !result.added.includes('station-control')
        )
          throw refuse();
        record.mcpServers = next;
        record.coordinatorControlExpected = selected;
        record.coordinatorControlGeneration = control.coordinatorDerived
          ? control.coordinatorGeneration
          : undefined;
        record.coordinatorControlState = 'pending';
      } catch {
        throw refuse();
      }
    }
    let status: Awaited<ReturnType<Query['mcpServerStatus']>>;
    try {
      status = await coordinatorMcpDeadline(record.query.mcpServerStatus());
    } catch {
      throw refuse();
    }
    const server = status.find((entry) => entry.name === 'station-control');
    if (
      server?.source !== 'sdk' ||
      server.status !== 'connected' ||
      !(record.coordinatorControlExpected ?? ['delegate_task']).every((name) =>
        server.tools?.some(
          (tool) => tool.name === name || tool.name.endsWith(`__${name}`),
        ),
      )
    )
      throw refuse();
    if (!this.options.isCoordinatorSession?.(threadId)) throw refuse();
    record.coordinatorControlState = 'ready';
    this.publishStationControlDelivered(record);
  }

  /** Record, on the Session's configuration, that Station Control was delivered. */
  private publishStationControlDelivered(record: ClaudeSessionRecord): void {
    const threadId = record.session.threadId;
    const previous = record.configuredMetadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as
      | {
          toolServers?: {
            source?: string;
            requested?: string[];
            delivered?: string[];
            undelivered?: unknown[];
          };
          [key: string]: unknown;
        }
      | undefined;
    const tools = previous?.toolServers;
    const metadata = {
      ...record.configuredMetadata,
      [SESSION_CAPABILITY_DELIVERY_METADATA_KEY]: {
        ...previous,
        toolServers: {
          ...tools,
          source: tools?.source ?? 'agent',
          requested: [
            ...new Set([...(tools?.requested ?? []), 'station-control']),
          ],
          delivered: [
            ...new Set([...(tools?.delivered ?? []), 'station-control']),
          ],
          undelivered: tools?.undelivered ?? [],
        },
      },
    };
    record.configuredMetadata = metadata;
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      sessionId: threadId,
      createdAt: new Date().toISOString(),
      method: 'session.configured',
      metadata,
    });
  }

  /**
   * #2415/#2324: a send is refused before any effect while the SDK still owes
   * a result to a turn nobody stopped. Accepting it would push a second
   * prompt into the running query — Claude's mid-turn input path, an
   * unannounced steer — and the engine would fold it into the running reply.
   * A deliberate mid-turn message is `steerTurn`.
   *
   * The turn ledger decides (`claudeSendBlockedBy`): each turn carries its
   * own Stop mark, so a stopped turn awaiting its result does not block, but
   * a send queued behind that Stop does. A turn the engine opened on its own
   * refuses with the retryable `ProviderTurnInProgressError`: the same send
   * succeeds once that reply ends. Checked again right before the prompt is
   * queued, because a turn can open while this send's setup awaits the SDK.
   */
  private refuseSendWhileTurnOwed(record: ClaudeSessionRecord): void {
    const blockedBy = claudeSendBlockedBy(record);
    if (blockedBy === 'dispatched') {
      throw new SendTurnRefusedError(
        'This Claude session already has an active turn.',
        'busy',
      );
    }
    if (blockedBy === 'provider') throw new ProviderTurnInProgressError();
  }

  /** The rest of `sendTurn`, after the turn id is allocated. */
  private async dispatchTurn(
    record: ClaudeSessionRecord,
    input: ProviderSendTurnInput,
    turnId: ReturnType<typeof crypto.randomUUID>,
  ): Promise<ProviderTurnStartResult> {
    const { ambientContext, displayInput, input: canonicalInput } = input;
    const splitText: ContentBlockParam[] | undefined =
      ambientContext?.trim() &&
      typeof displayInput === 'string' &&
      displayInput.length > 0 &&
      composeAmbientTurnText(ambientContext, displayInput) === canonicalInput
        ? [
            {
              type: 'text',
              text: canonicalInput.slice(0, -displayInput.length),
            },
            { type: 'text', text: displayInput },
          ]
        : undefined;
    const decodedAttachments = decodeChatAttachments(input.attachments);
    const content: string | ContentBlockParam[] =
      decodedAttachments.length === 0
        ? (splitText ?? canonicalInput)
        : [
            ...(splitText ??
              (canonicalInput
                ? ([{ type: 'text', text: canonicalInput }] as const)
                : [])),
            ...decodedAttachments.map(({ attachment, base64 }) => {
              if (attachment.kind === 'image') {
                return {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: attachment.mimeType,
                    data: base64,
                  },
                } as ContentBlockParam;
              }
              if (attachment.mimeType === 'application/pdf') {
                return {
                  type: 'document',
                  title: attachment.name,
                  source: {
                    type: 'base64',
                    media_type: 'application/pdf',
                    data: base64,
                  },
                } as ContentBlockParam;
              }
              return {
                type: 'document',
                title: attachment.name,
                source: {
                  type: 'text',
                  media_type: 'text/plain',
                  data: decodeUtf8Attachment({ attachment, base64 }),
                },
              } as ContentBlockParam;
            }),
          ];

    // A session-level approval override reaches Claude Code from the next
    // turn: the live SDK Query exposes setPermissionMode for exactly this,
    // so no thread restart is needed. The orchestration service applies the
    // conversation's recorded posture on every turn (#2436,
    // approval-posture.ts), so this only calls the SDK when the resolved
    // mode actually changed.
    const targetPermissionMode = this.resolvePermissionMode(input.modelOptions);
    let rejectedEscalation = false;
    if (targetPermissionMode !== 'bypassPermissions')
      record.bypassRefusalWarned = false;
    if (
      targetPermissionMode &&
      targetPermissionMode !== record.requestedPermissionMode
    ) {
      if (
        targetPermissionMode === 'bypassPermissions' &&
        !record.allowsBypassPermissions
      ) {
        // The SDK requires allowDangerouslySkipPermissions to be granted at
        // spawn time (see buildOptions) — it cannot be flipped on mid-session
        // via setPermissionMode. Refuse the escalation instead of pretending
        // it applied: do not call the SDK, do not update
        // currentPermissionMode, and tell the caller which mode is actually
        // still in effect so the composer chip can revert to reality rather
        // than show 'never' for a mode that never took effect.
        rejectedEscalation = true;
        if (!record.bypassRefusalWarned) {
          record.bypassRefusalWarned = true;
          this.publish({
            eventId: crypto.randomUUID(),
            provider: this.provider,
            threadId: input.threadId,
            createdAt: new Date().toISOString(),
            method: 'runtime.warning',
            severity: 'warning',
            message:
              'Full-access mode requires restarting the session with that mode enabled from the start. Approval mode was not changed.',
            code: APPROVAL_ESCALATION_REQUIRES_RESTART_CODE,
            details: {
              requestedApprovalMode: 'never',
              revertToApprovalMode:
                mapPermissionModeToApprovalMode(record.currentPermissionMode) ??
                'connection-default',
            },
          });
        }
      } else {
        // The engine may already run in it (a forwarded acceptEdits the
        // server then recorded as Auto); the request is recorded either way.
        if (targetPermissionMode !== record.currentPermissionMode) {
          await record.query.setPermissionMode(targetPermissionMode);
          record.currentPermissionMode = targetPermissionMode;
          record.allGranted = false;
        }
        record.requestedPermissionMode = targetPermissionMode;
      }
    }

    if (input.modelId && input.modelId !== record.session.model) {
      await record.query.setModel(input.modelId);
      record.session.model = input.modelId;
      record.session.updatedAt = new Date().toISOString();
    }

    const requestedModelOptions = claudeAppliedModelOptions(input.modelOptions);
    const flagSettings: Record<string, unknown> = {};
    if (requestedModelOptions.effort !== record.currentModelOptions.effort) {
      flagSettings.effortLevel = requestedModelOptions.effort ?? null;
    }
    if (
      requestedModelOptions.thinking !== record.currentModelOptions.thinking
    ) {
      flagSettings.alwaysThinkingEnabled =
        requestedModelOptions.thinking ?? null;
    }
    if (
      requestedModelOptions.fastMode !== record.currentModelOptions.fastMode
    ) {
      flagSettings.fastMode = requestedModelOptions.fastMode ?? null;
    }
    if (
      requestedModelOptions.autoMode !== record.currentModelOptions.autoMode
    ) {
      flagSettings.disableAutoMode =
        requestedModelOptions.autoMode === false ? 'disable' : null;
    }
    if (Object.keys(flagSettings).length > 0) {
      // The live SDK control surface applies the same flag-settings layer used
      // by Claude Code. Its generated Settings type can lag newly reported
      // effort values (for example `max`), so runtime success—not a local cast—
      // is the confirmation boundary before Station records the selection.
      try {
        await record.query.applyFlagSettings(
          flagSettings as Parameters<Query['applyFlagSettings']>[0],
        );
        record.currentModelOptions = requestedModelOptions;
        providerOps.add(1, {
          operation: 'adapter-model-options',
          provider: this.provider,
          model_options:
            Object.keys(requestedModelOptions).length > 0 ? 'applied' : 'none',
        });
      } catch (error) {
        providerOps.add(1, {
          operation: 'adapter-model-options',
          provider: this.provider,
          model_options: 'rejected',
        });
        throw error;
      }
    }

    if (record.toolRestrictionPending)
      throw new Error('group_sync_policy_unavailable');
    if (
      record.toolRestriction !== sessionToolRestriction(input.threadId) ||
      (record.toolRestriction &&
        record.toolRestriction.clientTurnId !== input.clientTurnId)
    )
      throw new Error('group_sync_activation_changed');
    // #2324: synchronous from here to the push — nothing can interleave.
    this.refuseSendWhileTurnOwed(record);
    const enqueued = record.promptQueue.push({
      type: 'user',
      message: {
        role: 'user',
        content,
      },
      parent_tool_use_id: null,
      session_id: input.threadId,
      uuid: turnId,
      timestamp: new Date().toISOString(),
    });
    if (!enqueued) throw new ProviderTurnEndedError();
    // An allocated ID is not enough to attribute an inbound SDK result: a
    // resume/init handshake can arrive while async setup above is in flight.
    // Arm completion provenance only after this turn's prompt is queued.
    // #2324 review H1: the start is handed to the turn ledger, which
    // publishes it when the SDK starts running this turn — at once when
    // nothing else is running and the CLI cannot say otherwise, and on its
    // `command_lifecycle` `started` when it can — so the published order is
    // the engine's order.
    record.lastDispatchedTurnId = turnId;
    recordClaudeTurnDispatched(record, turnId, {
      context: this.sdkTurnContext(record),
      event: this.dispatchedTurnStartEvent(
        record,
        input,
        turnId,
        rejectedEscalation,
      ),
    });

    return {
      threadId: input.threadId,
      turnId,
      resumeCursor: record.session.resumeCursor,
    };
  }

  /**
   * station#1877: stop ONE subagent, leaving the turn and its siblings
   * running. `Query.stopTask` makes the engine emit `task_updated` `killed`
   * and a `task_notification` with status `stopped` (captured:
   * `claude-2.1.281-stop-task.jsonl`), so the settle travels the ordinary
   * path and no terminal is synthesised here. The request is recorded so a
   * session that ends before that settle reports `stopped-unconfirmed`
   * rather than `unresolved` (#2457).
   */
  async stopProviderTask(
    threadId: string,
    taskId: string,
  ): Promise<ProviderTaskStopResult> {
    const record = this.requireSession(threadId);
    // #2457: `taskId` is the child id a client holds, which for a re-run of
    // a resumed agent is not the engine's own `task_id`.
    const target = resolveClaudeChildStop(record, taskId);
    // A subagent can settle between a client rendering its stop control and
    // this request landing. That race is a normal outcome, not an error.
    if (!record.activeTasks?.has(target.taskId)) {
      return { outcome: 'no-active-task', taskId };
    }
    markClaudeChildStopRequested(record, target.childId);
    try {
      await record.query.stopTask(target.taskId);
    } catch (error) {
      // The request never reached the engine, so no stop was requested: a
      // session end must not report this child `stopped-unconfirmed`.
      clearClaudeChildStopRequested(record, target.childId);
      throw error;
    }
    return { outcome: 'stopped', taskId };
  }

  /**
   * Settle one open permission request as cancelled and publish its
   * `request.resolved`. #2316: a request whose call can no longer run must
   * leave `pendingRequests`, or a later answer "succeeds" against a dead
   * promise — and "Allow <tool> for this session" mints a real session-wide
   * grant for a call that never ran. `respondToRequest` refuses an id that is
   * not pending before it grants anything.
   */
  private cancelPendingRequest(
    record: ClaudeSessionRecord,
    threadId: string,
    requestId: string,
    options: { withdraw?: boolean } = {},
  ): void {
    const pending = record.pendingRequests.get(requestId);
    if (!pending) return;
    record.pendingRequests.delete(requestId);
    pending.resolve(
      options.withdraw
        ? withdrawnSubagentPermissionResult()
        : mapClaudeDecisionToPermissionResult(
            'cancel',
            pending.toolInput,
            pending.suggestions,
          ),
    );
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      ...pending.origin,
      requestId,
      method: 'request.resolved',
      status: 'cancelled',
    });
  }

  private cancelPendingRequests(
    record: ClaudeSessionRecord,
    threadId: string,
    options: { agentId?: string } = {},
  ): void {
    for (const [requestId, pending] of [...record.pendingRequests]) {
      if (options.agentId !== undefined && pending.agentId !== options.agentId)
        continue;
      // #2348: withdrawing one ended subagent's requests denies the one call
      // rather than interrupting. Every other caller ends the turn or the
      // session for real and keeps the interrupting cancel.
      this.cancelPendingRequest(record, threadId, requestId, {
        withdraw: options.agentId !== undefined,
      });
    }
  }

  /** The `turn.started` a dispatched send publishes when it starts running. */
  private dispatchedTurnStartEvent(
    record: ClaudeSessionRecord,
    input: ProviderSendTurnInput,
    turnId: string,
    rejectedEscalation: boolean,
  ): CanonicalRuntimeEvent {
    return {
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      createdAt: new Date().toISOString(),
      turnId,
      ...(input.invocationId === undefined
        ? {}
        : { invocationId: input.invocationId }),
      method: 'turn.started',
      // Transcript-facing: the typed text, never the composed model input.
      prompt: input.displayInput ?? input.input,
      attachments: input.attachments,
      ...(input.ambientContext ? { ambientContext: input.ambientContext } : {}),
      // Durable per-turn record of the resolved (actually-applied, not
      // merely requested) approval posture (archive#727 review item 5).
      metadata: {
        ...effectiveModelMetadata(
          record.session.model,
          record.currentModelOptions,
        ),
        ...(input.recoveryCorrelationId
          ? { recoveryCorrelationId: input.recoveryCorrelationId }
          : {}),
        ...(record.currentPermissionMode
          ? { permissionMode: record.currentPermissionMode }
          : {}),
        ...(mapPermissionModeToApprovalMode(record.currentPermissionMode)
          ? {
              approvalMode: mapPermissionModeToApprovalMode(
                record.currentPermissionMode,
              ),
              confinement: input.confinement ?? 'workspace',
            }
          : {}),
        ...(rejectedEscalation ? { approvalEscalationRejected: true } : {}),
        [MODEL_SELECTION_RECEIPT_METADATA_KEY]: modelSelectionReceipt(
          input.modelId,
          input.modelId ? record.session.model : undefined,
        ),
      },
    };
  }

  /** The turn ledger's context for this session's own publishes. */
  private sdkTurnContext(record: ClaudeSessionRecord): ClaudeSdkTurnContext {
    return {
      provider: this.provider,
      record,
      publish: (event) => this.publish(event),
      createdAt: new Date().toISOString(),
      logInfo: (message, details) =>
        (this.options.logger ?? console).info?.(message, details),
      interruptEngine: () => {
        void record.query.interrupt().catch(() => undefined);
      },
    };
  }

  async interruptTurn(
    threadId: string,
    turnId?: string,
  ): Promise<ProviderInterruptTurnResult> {
    const record = this.requireSession(threadId);
    // #2324 review M1: a send the SDK holds but has not started. Withdrawn
    // from the queue when the engine still can; otherwise marked, and stopped
    // the moment it starts (its start is then followed by its abort). Either
    // way the Stop is acknowledged for exactly this turn, never a no-op.
    if (turnId && queuedClaudeTurn(record, turnId)) {
      return this.stopQueuedTurn(record, turnId);
    }
    if (!record.activeTurnId) return { outcome: 'no-active-turn' } as const;
    if (turnId && turnId !== record.activeTurnId) {
      return {
        outcome: 'target-mismatch',
        activeTurnId: record.activeTurnId,
      } as const;
    }
    const targetTurnId = turnId ?? record.activeTurnId;
    const invocationId =
      record.sdkTurns?.running?.turnId === targetTurnId
        ? record.sdkTurns.running.startEvent?.invocationId
        : undefined;
    // Mark before calling the SDK: its async iterator may publish the
    // `is_error` result before `interrupt()` resolves. The mark is on this
    // turn's own ledger entry, so only its result is read as the receipt.
    recordClaudeTurnStopRequested(record, targetTurnId);
    // #2324: read now — the receipt can clear the ledger entry before the
    // SDK's interrupt resolves.
    const terminalMetadata = claudeRunningTurnTerminalMetadata(record);
    // #2316: the interrupted turn's open approvals can never run their call.
    // Settle them (request.resolved, cancelled) BEFORE turn.aborted, so no
    // later answer lands on them and no grant is minted for them.
    //
    // Every request, a subagent's included. A background subagent may
    // survive the interrupt (`perTaskStopAffordance`), and then loses only
    // that one call (it is denied); sparing its request instead would leave
    // it answerable after its subagent ends, and a late "Allow <tool> for
    // this session" would mint a grant for a call that never ran.
    this.cancelPendingRequests(record, threadId);
    // A rejected control promise does not prove the engine ignored the
    // interrupt. Keep the exact-turn marker armed until the SDK result stream
    // confirms what happened; a second Stop must not clear the first one's
    // still-pending receipt either.
    await record.query.interrupt();
    // #3071: the SDK can ask for one more permission while that interrupt is
    // in flight. Whatever was raised in the gap is settled before the abort
    // by the same rule as above, a subagent's included: every reader of the
    // transcript retires every approval on `turn.aborted`
    // (`approvalRetiredBy`), so a request left pending here would be live
    // with no surface showing it. A background subagent that survives the
    // stop loses that one call and asks again.
    this.cancelPendingRequests(record, threadId);
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      turnId: targetTurnId,
      ...(invocationId !== undefined ? { invocationId } : {}),
      method: 'turn.aborted',
      reason: 'interrupted',
      ...(terminalMetadata ? { metadata: terminalMetadata } : {}),
    });
    return { outcome: 'cancelled', turnId: targetTurnId } as const;
  }

  /**
   * #2324 review M1: Stop for a send the SDK holds but has not started.
   * `cancelAsyncMessage` (a runtime Query method the SDK's typings omit, so
   * it is feature-detected) withdraws it while it is still queued; the turn
   * then gets its `turn.aborted` and never a start. When it can no longer be
   * withdrawn (it was already taken for the next turn, or the SDK has no
   * such method) the Stop is marked on its entry: the ledger publishes its
   * start and abort together and interrupts the engine the moment it starts.
   *
   * Reached only when a Stop names the queued send's own id — Station's
   * cleanup of a send whose caller aborted after the engine accepted it, or
   * a recovered turn's interrupt. A user or API Stop while a send is queued
   * behind a turn the engine opened itself names the OPEN turn: it stops that
   * turn, and the SDK then runs the queued send (a plain interrupt leaves
   * queued sends queued, `still_queued`).
   */
  private async stopQueuedTurn(
    record: ClaudeSessionRecord,
    turnId: string,
  ): Promise<ProviderInterruptTurnResult> {
    const cancelAsyncMessage = (
      record.query as unknown as {
        cancelAsyncMessage?: (uuid: string) => Promise<unknown>;
      }
    ).cancelAsyncMessage;
    let withdrawn = false;
    if (typeof cancelAsyncMessage === 'function') {
      try {
        withdrawn =
          (await cancelAsyncMessage.call(record.query, turnId)) === true;
      } catch {
        withdrawn = false;
      }
    }
    if (withdrawn) {
      withdrawQueuedClaudeTurn(
        this.sdkTurnContext(record),
        turnId,
        'interrupted',
      );
    } else if (queuedClaudeTurn(record, turnId)) {
      recordClaudeTurnStopRequested(record, turnId);
    } else {
      // It started (or was cancelled) while the withdrawal was in flight;
      // stop it like any running turn.
      return this.interruptTurn(record.session.threadId, turnId);
    }
    providerOps.add(1, {
      operation: 'claude-queued-turn-stop',
      provider: this.provider,
      outcome: withdrawn ? 'withdrawn' : 'stop-on-start',
    });
    return { outcome: 'cancelled', turnId };
  }

  async steerTurn(
    threadId: string,
    input: string,
    turnId: string,
  ): Promise<void> {
    const record = this.requireSession(threadId);
    if (record.toolRestriction)
      throw new Error('group_sync_activation_changed');
    // #2324 review M1: a send still queued behind another turn has not
    // started; there is nothing to steer yet. Refused before any effect.
    if (queuedClaudeTurn(record, turnId)) {
      throw new SendTurnRefusedError(
        'This Claude turn has not started yet, so it cannot be steered. Send the message as a new turn.',
        'conflict',
      );
    }
    if (record.activeTurnId !== turnId) {
      throw new Error(`Claude turn '${turnId}' is no longer active.`);
    }
    // The SDK query was created with this still-open AsyncIterable. Pushing a
    // second SDKUserMessage is Query.streamInput's native mid-turn input path.
    const steerUuid = crypto.randomUUID();
    const enqueued = record.promptQueue.push({
      type: 'user',
      message: { role: 'user', content: input },
      parent_tool_use_id: null,
      session_id: threadId,
      uuid: steerUuid,
      timestamp: new Date().toISOString(),
    });
    if (!enqueued) {
      throw new ProviderTurnEndedError();
    }
    // #2324: the engine reports this message by its uuid when it takes it;
    // that is this turn continuing, never a new one.
    recordClaudeSteer(record, steerUuid, turnId);
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      turnId,
      method: 'turn.started',
      prompt: input,
      inputKind: 'steer',
    });
  }

  async respondToRequest(
    threadId: string,
    requestId: string,
    decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
    context?: Parameters<ProviderAdapterShape['respondToRequest']>[3],
  ): Promise<void> {
    const record = this.requireSession(threadId);
    const pending = record.pendingRequests.get(requestId);
    if (!pending) {
      throw new Error(`Unknown Claude permission request: ${requestId}`);
    }

    if (pending.inputRequest) {
      if (
        context?.expectedRequestEventId !== pending.eventId ||
        decision === 'acceptForSession'
      )
        throw new Error('Inspect this question before answering it.');
      if (decision === 'accept') {
        // Checked again here, against the form this adapter opened: the
        // orchestration service checked the stored request, and this is the
        // one that reaches the engine.
        const content = validateInputRequestContent(
          pending.inputRequest,
          context?.inputContent,
        );
        pending.toolInput = {
          ...pending.toolInput,
          answers: claudeAnswers(pending.inputRequest, content),
        };
      } else if (context?.inputContent !== undefined)
        throw new Error('A declined question cannot carry answers.');
    } else if (context?.inputContent !== undefined)
      throw new Error('This request does not accept question answers.');
    record.pendingRequests.delete(requestId);
    const grant = pending.sessionGrant;
    const scope = context?.sessionGrantScope;
    if (
      decision === 'acceptForSession' &&
      scope === 'all' &&
      pending.allOffered
    ) {
      record.allGranted = true;
    }
    // #2916 / #2915: where no session grant is offered (a plan exit, or an
    // escalation with no directory to forward), the answer is for this one
    // call: nothing is minted and no suggestion is forwarded. So is a
    // command-prefix answer to a request that offered no prefix: it never
    // falls back to a wider grant.
    const effectiveDecision =
      decision === 'acceptForSession' &&
      (scope === 'all' ||
        grant === 'none' ||
        (scope === 'rule' && !pending.ruleGrant))
        ? 'accept'
        : decision;
    // #2915: only a tool grant mints a Station tool grant. An edit-mode grant
    // forwards the engine's acceptEdits mode change alone, and a folder grant
    // its directory suggestions alone (the approved directory is then the
    // engine's state); neither mints anything.
    // A scoped answer (`server`, `rule`) mints no tool grant.
    if (
      effectiveDecision === 'acceptForSession' &&
      grant === 'tool' &&
      scope === undefined
    ) {
      record.approvedTools.add(pending.toolName);
      if (pending.escalation)
        record.approvedToolEscalations.add(pending.toolName);
    }
    // Owner decision: the typed `sessionGrantScope: 'server'` widens the
    // answer to the Station browser server, only where the request offered it
    // (`pending.serverGrant`, computed from an authentic call). Any other
    // answer, a plain per-tool `acceptForSession` included, mints no server
    // grant. A server choice mints no independent tool-name grant: every
    // later browser call must still pass the current authenticity checks.
    if (
      effectiveDecision === 'acceptForSession' &&
      context?.sessionGrantScope === 'server' &&
      pending.serverGrant === 'server' &&
      // The offer may predate an init that revoked verification.
      record.stationBrowserVerified
    ) {
      record.serverGrants.add(STATION_BROWSER_MCP_SERVER_ID);
    }
    // Owner decision: the typed `sessionGrantScope: 'rule'` forwards only
    // the engine's suggested Bash prefix rules, with the session as
    // destination, so the engine itself stops asking for matching commands.
    const result = mapClaudeDecisionToPermissionResult(
      effectiveDecision,
      pending.toolInput,
      scope === 'server' || scope === 'all'
        ? undefined
        : scope === 'rule'
          ? ruleGrantPermissionUpdates(pending.suggestions)
          : pending.suggestions &&
            // Full access is the server's recorded decision alone: an
            // engine-suggested switch into it is never forwarded, even under
            // a tool grant that forwards every other suggestion.
            sessionGrantPermissionUpdates(
              // A tool grant widened onto an escalation (owner decision
              // 2026-11-16) is Station's own: it forwards none of the
              // engine's suggestions, so a full-access or plan-mode session
              // is never switched to acceptEdits by it.
              grant === 'tool' && pending.escalation ? 'none' : grant,
              pending.suggestions,
            ).filter(
              (update) =>
                !(
                  update.type === 'setMode' &&
                  update.mode === 'bypassPermissions'
                ),
            ),
    );
    // #2915: a forwarded mode change is Station's own request and now the
    // engine's mode. Both records follow it, so a turn whose posture differs
    // (Auto was not recorded, or Ask was picked since) sends that posture.
    if (result.behavior === 'allow') {
      for (const update of result.updatedPermissions ?? []) {
        if (update.type !== 'setMode') continue;
        record.requestedPermissionMode = update.mode;
        reportClaudePermissionMode(
          record,
          update.mode,
          (event) => this.publish(event),
          this.provider,
        );
      }
    }
    pending.resolve(result);

    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      ...pending.origin,
      requestId,
      method: 'request.resolved',
      status:
        decision === 'accept' || decision === 'acceptForSession'
          ? 'approved'
          : decision === 'decline'
            ? 'denied'
            : 'cancelled',
      acknowledgement: this.metadata.approvalAcknowledgement,
    });
  }

  async stopSession(threadId: string): Promise<void> {
    // Station #90 lane D: the session's caller credential ends with it, even
    // when the session record is already gone (a start that failed after
    // minting, or a second stop). Revocation is id-tolerant.
    this.options.revokeStationControlCallerToken?.(threadId);
    const record = this.sessions.get(threadId);
    if (!record) {
      const pending = this.restrictedStartingProcesses.get(threadId);
      if (pending) {
        await pending.terminate();
        this.restrictedStartingProcesses.delete(threadId);
      }
      return;
    }
    // Settle outstanding canUseTool promises before teardown so the SDK
    // callback never hangs on a stopped session (mirrors acp-adapter, archive#148).
    this.cancelPendingRequests(record, threadId);
    record.stopping = true;
    this.endWorkloadNotices(record);
    record.promptQueue.close();
    try {
      record.query.close();
    } finally {
      if (record.stationDocs) await record.stationDocs.close();
    }
    await record.engineProcess?.terminate();
    record.confinementCleanup?.();
    this.options.nativeSessionOwnership?.retired(threadId);
    if (this.sessions.get(threadId) === record) this.sessions.delete(threadId);
    // station#1558: the session is ending, so any `tool_use` still open can
    // never receive a result — but "still open" can only be read AFTER the
    // consumer has stopped. Closing the query does not discard messages the
    // SDK has already queued, so a real `tool_result` can still be waiting to
    // drain; settling before that drained (the first cut of this change did)
    // published `unresolved` for a call that DID report, and then the replay
    // guard dropped the real result because its entry was gone. So wait for
    // `consumeMessages` to stop — its own `finally` performs the settle — and
    // only settle here if it never ran or does not stop promptly. Either way
    // this happens before the exit event, because `session.exited` closes any
    // still-running tool card client-side (`background-tasks-store.ts`), and a
    // card closed as "Stopped" no longer accepts the honest terminal.
    await this.settleAfterStreamStops(record);
    // station#1569 (item 6): the record was removed BEFORE that await, so a
    // `startSession` for this same thread during it installs a new record and
    // the thread is live again by the time we get here. `session.exited` is
    // keyed by threadId, not by session record — the client reads it as "this
    // thread's session ended" and closes the thread's still-running tool
    // cards (`background-tasks-store.ts`) — so publishing it now would be a
    // terminal fact about a session that is running. The stopped session's
    // own open calls already got their honest terminal from the settle above,
    // which is what this ordering exists to guarantee; skipping the exit here
    // costs the caller nothing it did not just get from `session.started`.
    // (Mirrors `acp-adapter.ts`'s `if (this.sessions.get(threadId) !== record)
    // return;` in `stopRecord`.)
    //
    // What it does NOT cost the caller is the exit event; the same window
    // also governs the filesystem cleanup below, which is a real loss if it
    // runs (station#1573).
    const restarted = this.sessions.has(threadId);
    if (restarted) {
      (this.options.logger ?? console).warn?.(
        `Claude session '${threadId}' was restarted while its stop was still draining; suppressing the stale session.exited for the stopped session.`,
      );
    } else {
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId,
        createdAt: new Date().toISOString(),
        method: 'session.exited',
        sessionId: threadId,
        reason: 'stopped',
      });
    }
    // station#1573 (station#1569 M1): both cleanup paths below are keyed by
    // THREAD ID, not by session record — `skillOverlayDirFor(sessionId)`
    // resolves to `<overlays root>/<threadId>` and `cleanupMaterializedSkills`
    // deletes the manifest written under that same `sessionId`. A session
    // started for this thread during the grace above materialized into
    // exactly those paths, so running either now deletes the LIVE session's
    // skills: `removeSkillOverlayDir` is an unconditional recursive remove,
    // and the manifest path's own "concurrent sessions never touch each
    // other's files" reasoning holds only across DIFFERENT thread ids, which
    // a restart is not. Skipping leaks the old session's files — but they are
    // the same files the new session is using, so there is nothing here to
    // leak that is not still in use.
    const {
      cleanupMaterializedSkills: cleanupSkills,
      removeSkillOverlayDir: removeOverlayDir,
    } = this.options.skillsCleanup ?? {
      cleanupMaterializedSkills,
      removeSkillOverlayDir,
    };
    if (restarted) {
      (this.options.logger ?? console).warn?.(
        `Claude session '${threadId}' was restarted while its stop was still draining; skipping this session's skills cleanup, whose paths the restarted session now owns.`,
      );
    } else if (record.skillsOverlayDir) {
      // archive#1174: the overlay is fully Station-owned (see
      // claude-skills-overlay.ts), so cleanup goes further than the
      // real-cwd path below — after the hash-verified per-file cleanup,
      // the whole per-session overlay directory is removed unconditionally.
      const overlayDir = record.skillsOverlayDir;
      await cleanupSkills({
        cwd: overlayDir,
        sessionId: threadId,
        globalConfigDirs: defaultClaudeGlobalConfigDirs(
          undefined,
          undefined,
          overlayDir,
        ),
        logger: this.options.logger,
      })
        .catch((error) => {
          (this.options.logger ?? console).warn?.(
            `Claude skills overlay cleanup failed for '${overlayDir}': ${errorMessage(error)}`,
          );
        })
        .finally(() =>
          removeOverlayDir(threadId, { logger: this.options.logger }),
        );
    } else if (record.session.cwd) {
      // Best-effort — a cleanup failure must never surface as a stopSession
      // failure (mirrors the never-reject posture at session start). Scoped
      // to THIS session's own manifest only: per-session manifests, so two
      // sessions with DIFFERENT thread ids in the same cwd never touch each
      // other's files. A restart on the SAME thread id is the exception, and
      // the guard above is why this line is not reached for one.
      await cleanupSkills({
        cwd: record.session.cwd,
        sessionId: threadId,
        globalConfigDirs: defaultClaudeGlobalConfigDirs(
          undefined,
          undefined,
          record.session.cwd,
        ),
        logger: this.options.logger,
      }).catch((error) => {
        (this.options.logger ?? console).warn?.(
          `Claude skills materialization cleanup failed for '${record.session.cwd}': ${errorMessage(error)}`,
        );
      });
    }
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
    return [...this.sessions.values()].map((record) => record.session);
  }

  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }

  /**
   * A record leaves `sessions` only after its engine's exit was observed or
   * its stop awaited the process's termination (an abandoned confined start
   * leaves first, but `sendTurn` refuses until confinement is observed, so
   * no turn reached it); a record that stays (a
   * failed stream keeps it, `status: 'error'`) answers from the process's
   * own observed exit. An engine this adapter did not spawn cannot be seen,
   * so it answers false. "No record" speaks only for this instance: a
   * replacement adapter has no record of the engines its predecessor owned,
   * so a caller asks the instance the thread is bound to.
   */
  engineEnded(threadId: string): boolean {
    const record = this.sessions.get(threadId);
    return record === undefined
      ? !this.restrictedStartingProcesses.has(threadId)
      : record.engineProcess?.exited() === true;
  }

  isSessionWorkspaceReadOnly(threadId: string): boolean {
    return this.sessions.get(threadId)?.currentPermissionMode === 'plan';
  }

  /**
   * A task the engine started and has not reported an end for. Read from
   * the engine's own task frames, not the child-work registry, so a gap in
   * that record can never let an idle park stop a working engine.
   */
  hasOpenEngineWork(threadId: string): boolean {
    const tasks = this.sessions.get(threadId)?.activeTasks;
    if (!tasks) return false;
    for (const task of tasks.values()) {
      if (!task.unresolvedPublished) return true;
    }
    return false;
  }

  /**
   * #2540: why this engine must stay warm beyond the open tasks
   * {@link hasOpenEngineWork} reports. Only the finished-session park and
   * warm chat limit consult it. A stale answer can cost memory but never
   * block recovery, relaunch or ordinary idle expiry.
   *
   * What it rests on (the `openEngineWork: 'complete'` claim):
   * - every task the engine registers is a task frame: agents, shells,
   *   monitors and workflows in `activeTasks`, housekeeping ones
   *   (`skip_transcript`) in `housekeepingTasks`;
   * - its own scheduled wakeups are known from the last Stop hook's
   *   `session_crons`, and become unknown again at any scheduling-tool call;
   * - its only MCP servers are Station's in-process (`sdk`) ones, whose state
   *   lives in Station, not in a server process the engine started;
   * - every hook it runs is reported (`includeHookEvents`, on a CLI at least
   *   {@link CLAUDE_HOOK_REPORTING_VERIFIED_VERSION}), Station's own hooks
   *   being SDK callbacks that report none; any reported hook therefore is
   *   foreign and refuses for the rest of the engine's life.
   * Not seen: a hook that is configured but has not fired in this engine (it
   * has nothing running to lose; one that fires only after idling, such as
   * an idle `Notification`, does not fire once parked, as after the idle
   * park), and a process a command leaves running after its tool call
   * returned without making it a background task.
   */
  earlyParkRefusal(threadId: string): string | undefined {
    const record = this.sessions.get(threadId);
    if (!record) return 'no live engine';
    const version = parseClaudeCodeVersion(record.claudeCodeVersion);
    // The shared parser drops a prerelease suffix, so `2.1.322-beta` would read
    // as the verified release. A prerelease sorts before its release, so one
    // at or below the verified version is treated as unverified.
    const prerelease = /^\s*v?\d+\.\d+\.\d+-/.test(
      record.claudeCodeVersion ?? '',
    );
    const order = version
      ? compareClaudeCodeVersions(
          version,
          CLAUDE_HOOK_REPORTING_VERIFIED_VERSION,
        )
      : -1;
    if (!version || order < 0 || (prerelease && order <= 0))
      return 'its hook reporting is unverified for this Claude Code version';
    if (record.foreignHookObserved)
      return 'a hook Station did not install has run';
    if (record.mcpServersStationOnly !== true)
      return 'an MCP server other than Station’s own, or unreported servers';
    if (record.scheduledWakeupsUnknown || record.scheduledWakeups === undefined)
      return 'its scheduled wakeups are unknown';
    if (record.scheduledWakeups > 0) return 'a scheduled wakeup';
    if ((record.housekeepingTasks?.size ?? 0) > 0)
      return 'a housekeeping task is running';
    return undefined;
  }

  async stopAll(): Promise<void> {
    try {
      await Promise.all(
        [
          ...new Set([
            ...this.sessions.keys(),
            ...this.restrictedStartingProcesses.keys(),
          ]),
        ].map((threadId) => this.stopSession(threadId)),
      );
    } finally {
      this.events.close();
    }
  }

  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }

  async getPrerequisites(options?: {
    signal?: AbortSignal;
    detectOnly?: boolean;
  }): Promise<Prerequisite[]> {
    // #4515: an engine the managed policy does not allow is never run, not
    // even for `--version` (boot priming and system status reach here).
    const managed = managedEnginePrerequisites(
      'claude',
      CLAUDE_CLI_COMMAND,
      'Claude',
    );
    if (managed) return managed;
    if (options?.detectOnly) return this.detectPrerequisites(options.signal);
    // #1551: resolve ONCE and hand that single answer to both the
    // install-status derivation (`findBinary`) and the description below, so
    // the executable this reports is the one the spawn path resolves — not a
    // label written beside it.
    const connectionLaunch = await this.readinessConnectionLaunch();
    const executable = await this.resolveClaudeExecutable(connectionLaunch);
    const prerequisites = await buildCliRuntimePrerequisites({
      command: CLAUDE_CLI_COMMAND,
      ...engineProgramPrerequisite(executable.program),
      displayName: 'Claude',
      versionArgs: CLAUDE_VERSION_ARGS,
      // Older Claude CLIs parse `claude auth status` as a chat prompt.
      authArgs: [],
      // The SAME memoized probe the launch decision above already awaited.
      // Redirected onto `spawnable` when it differs from `resolved` (win32:
      // `claude.cmd` resolved, `claude.exe` launched): probing the shim would
      // be a SECOND spawn, of a launcher the SDK never runs, whose failure
      // would then be reported as this prerequisite's status. Readiness
      // measures what Station launches.
      runCommand: (command, args) =>
        command === executable.resolved && executable.spawnable
          ? this.executableVersionProbe(executable.spawnable, args)
          : this.versionProbe(command, args),
      // The resolver's own answer, so install status keeps meaning "a
      // `claude` is on PATH" exactly as before; the sentence below reports
      // separately whether Station can hand THAT entry to the SDK.
      findBinary: () =>
        executable.program.source === 'auto'
          ? executable.resolved
          : executable.spawnable,
      // Readiness judges the credentials a fresh session would launch with:
      // the ambient env overlaid by the connection env exactly as
      // `startSession` layers it (configHome → CLAUDE_CONFIG_DIR included).
      // A proxy-routed connection authenticates through its env
      // (`ANTHROPIC_AUTH_TOKEN`), and an empty-string value masks an
      // inherited key here just as it does in the spawn. The app-home /
      // credential-profile layer is not modelled: resolving it can create
      // profile directories, which a readiness read must not do.
      //
      // Where neither the env nor a credentials file answers (macOS keeps
      // the login in the Keychain), the installed CLI is asked itself,
      // under the same connection env (#3303).
      detectAuthState: async () => {
        const connectionEnv = claudeConnectionEnvForSpawn(
          connectionLaunch
            ? connectionLaunch.env
            : await this.resolveConnectionEnv(),
          true,
        );
        return detectClaudeAuthState(
          { ...process.env, ...connectionEnv },
          undefined,
          this.claudeAuthStatusProbe(executable, connectionEnv),
        );
      },
      installStep: 'Install the Claude CLI and ensure `claude` is on PATH.',
      authStep: 'Run `claude auth login` before starting Station.',
      signal: options?.signal,
    });
    const sentence = claudeExecutableSentence(executable);
    const confined = await this.confinedCredentialPrerequisite();
    // A proxy-routed connection authenticates with the ROUTE's key, not the
    // CLI's login (the `detectAuthState` above already reads the route's
    // `ANTHROPIC_AUTH_TOKEN`; this names the basis). The runtime inventory used
    // to perform this same substitution — one fact derived twice, which is how
    // Codex ended up "ready" in the inventory and unlaunchable at the gate.
    return applyEngineProxyAuthPrerequisite(
      [
        ...prerequisites.map((prerequisite) =>
          prerequisite.id === CLAUDE_CLI_PREREQUISITE_ID
            ? {
                ...prerequisite,
                // A lookup that failed is not an observation that nothing is
                // installed, so it is never read as "missing": nothing offers
                // to install over a program that may be there.
                ...(executable.reason === 'resolution-failed' &&
                prerequisite.status === 'missing'
                  ? { status: 'error' as const }
                  : {}),
                description:
                  executable.program.source === 'connection'
                    ? (executable.spawnable &&
                        prerequisite.status === 'installed') ||
                      executable.reason === 'connection-launcher'
                      ? sentence
                      : prerequisite.description
                    : prerequisite.description
                      ? `${prerequisite.description} ${sentence}`
                      : sentence,
              }
            : prerequisite,
        ),
        ...(confined ? [confined] : []),
      ],
      CLAUDE_CLI_COMMAND,
      connectionLaunch?.route?.label,
    );
  }

  /**
   * The connection's resolved launch, for a readiness read. Best effort: an
   * unresolvable route (a disabled or removed model connection) is
   * setup/launch's error to report, not readiness's, so program lookup then
   * falls back to the installed CLI and the route label to none. A missing
   * CLI still reads as "missing" rather than throwing.
   */
  private async readinessConnectionLaunch(): Promise<
    | Awaited<
        ReturnType<NonNullable<ClaudeAdapterOptions['getConnectionLaunch']>>
      >
    | undefined
  > {
    try {
      return await this.options.getConnectionLaunch?.();
    } catch {
      return undefined;
    }
  }

  /**
   * Whether `claude` is found and whether its sign-in files say signed in,
   * without starting any Claude Code program: no `--version` (so no choice
   * between the installed copy and the bundled one is made), no `auth status`,
   * no SDK query. For an engine that is not added and turned on.
   */
  private async detectPrerequisites(
    signal: AbortSignal | undefined,
  ): Promise<Prerequisite[]> {
    const connectionLaunch = await this.readinessConnectionLaunch();
    const program = resolveEngineProgram('claude', connectionLaunch);
    const found = program.command
      ? await (this.options.findBinary ?? findCliBinaryAsync)(program.command)
      : null;
    const checked =
      found && program.source === 'connection'
        ? this.spawnableInstalledClaude(found, true)
        : null;
    const prerequisites = await buildCliRuntimePrerequisites({
      command: CLAUDE_CLI_COMMAND,
      ...engineProgramPrerequisite(program),
      displayName: 'Claude',
      versionArgs: CLAUDE_VERSION_ARGS,
      findBinary: () => (checked ? checked.executable : (found ?? null)),
      detectOnly: true,
      // Credentials in the environment or in the config folder, read as files.
      // No probe is given, so `claude auth status` is never asked.
      detectAuthStateFromFiles: async () =>
        detectClaudeAuthState({
          ...process.env,
          ...claudeConnectionEnvForSpawn(
            connectionLaunch
              ? connectionLaunch.env
              : await this.resolveConnectionEnv(),
            true,
          ),
        }),
      installStep: 'Install the Claude CLI and ensure `claude` is on PATH.',
      authStep: 'Run `claude auth login` before starting Station.',
      signal,
    });
    // The program set for this engine is there, but is a launcher: say that,
    // not that it is missing.
    return checked?.refusal === 'unfollowable-launcher'
      ? prerequisites.map((prerequisite) =>
          prerequisite.id === CLAUDE_CLI_PREREQUISITE_ID
            ? { ...prerequisite, description: claudeLauncherRefusal(found) }
            : prerequisite,
        )
      : prerequisites;
  }

  /**
   * #2494: whether a confined (Seatbelt) Claude session could authenticate,
   * on macOS, where that confinement exists. The same read-only check a
   * start makes (`confinedClaudeCredential`): a credential variable in the
   * connection's environment, or a credential file in Station's default
   * confined Claude home. No login is attempted and nothing is created. A
   * selected credential profile is not modelled, as for the login check
   * above.
   */
  private async confinedCredentialPrerequisite(): Promise<
    Prerequisite | undefined
  > {
    if (platform() !== 'darwin') return undefined;
    let configDir: string;
    try {
      configDir = confinedClaudeConfigDir(
        undefined,
        canonicalPath(this.options.confinedStationHome ?? resolveHomeDir()),
      );
    } catch {
      return undefined;
    }
    let resolvedEnv: Record<string, string> | undefined;
    try {
      resolvedEnv = await this.resolveConnectionEnv();
    } catch {
      // An unresolvable route is launch's error to report, not readiness's.
      return undefined;
    }
    const connectionEnv = claudeConnectionEnvForSpawn(resolvedEnv, true);
    const credential = confinedClaudeCredential(
      { ...process.env, ...connectionEnv },
      configDir,
    );
    return {
      id: CLAUDE_CONFINED_CREDENTIAL_PREREQUISITE_ID,
      name: 'Confined Claude credential',
      description: credential.available
        ? `Workspace full-access Claude sessions run inside Station's Seatbelt profile, authenticated by ${credential.source === 'environment' ? 'a credential in their environment' : 'the credential in their Station-owned configuration'}.`
        : `Full-access workspace sessions require a confined Claude credential. ${CONFINED_CLAUDE_CREDENTIAL_SETUP}`,
      status: credential.available ? 'installed' : 'missing',
      category: 'optional',
      installGuide: {
        steps: [CONFINED_CLAUDE_CREDENTIAL_SETUP],
        commands: ['claude setup-token'],
      },
    };
  }

  async listModelCatalog(options?: {
    signal?: AbortSignal;
    maxEntries?: number;
  }): Promise<{
    models: ModelOption[];
    truncated?: boolean;
  }> {
    const maxEntries = Math.min(
      CLAUDE_MODEL_CATALOG_MAX_ENTRIES,
      Math.max(
        1,
        Math.floor(options?.maxEntries ?? CLAUDE_MODEL_CATALOG_MAX_ENTRIES),
      ),
    );
    options?.signal?.throwIfAborted();
    // #1551: the discovery probe must run the SAME executable a session will,
    // or the model catalog is reported by a different Claude Code than the
    // one that answers the turn. This is the probe's first await, so an abort
    // can now land BEFORE the spawn — refuse there rather than spawning a
    // process only to close it.
    const connectionLaunch = await this.options.getConnectionLaunch?.();
    const resolution = await this.resolveClaudeExecutable(connectionLaunch);
    const claudeExecutable = launchedClaudeExecutable(resolution);
    options?.signal?.throwIfAborted();
    // station#2072: discovery sees the connection env + config home, so a
    // proxy-routed connection lists the proxy's catalog, not the global
    // config's — the same connection-scoped routing the session spawn
    // applies. (Unlike the credential-profile app-home env, which stays
    // session-scoped by archive#896 design.)
    const connectionEnv = connectionLaunch
      ? connectionLaunch.env
      : await this.resolveConnectionEnv();
    // #2482: every probe is a whole Claude Code process, and the picker asks
    // about ten times per page load. Readers of the same executable + routing
    // share one probe and reuse its answer for the TTL.
    const catalog = await this.modelCatalog.read(
      claudeModelCatalogKey({
        executable: claudeExecutable,
        installedVersion: resolution.installedVersion,
        bundledVersion: resolution.bundledVersion,
        connectionEnv,
      }),
      (signal) =>
        this.probeModelCatalog(signal, claudeExecutable, connectionEnv),
      options?.signal,
    );
    const truncated =
      catalog.truncated === true || catalog.models.length > maxEntries;
    return {
      models: catalog.models
        .slice(0, maxEntries)
        .map((model) => ({ ...model })),
      ...(truncated ? { truncated: true } : {}),
    };
  }

  private async probeModelCatalog(
    signal: AbortSignal,
    claudeExecutable: string | null,
    connectionEnv: Record<string, string> | undefined,
  ): Promise<{ models: ModelOption[]; truncated?: boolean }> {
    const maxEntries = CLAUDE_MODEL_CATALOG_MAX_ENTRIES;
    signal.throwIfAborted();
    const abortController = new AbortController();
    const abortProbe = () => abortController.abort(signal.reason);
    signal.addEventListener('abort', abortProbe, { once: true });
    const promptQueue = new AsyncUserMessageQueue();
    const engineProcess = createClaudeEngineProcess();
    let sdkQuery: Query | undefined;
    try {
      const { query } = await loadClaudeAgentSdk();
      // An abort during the first load must not start the probe.
      signal.throwIfAborted();
      sdkQuery = query({
        prompt: promptQueue,
        options: {
          abortController,
          spawnClaudeCodeProcess: engineProcess.spawn,
          ...(claudeExecutable
            ? { pathToClaudeCodeExecutable: claudeExecutable }
            : {}),
          // Match the session's Station-owned temporary directory so Claude's
          // extracted payloads remain visible to the reaper across namespaces.
          env: childProcessEnvironment({
            ...connectionEnv,
            TMPDIR: ensureEngineSpawnTmpDir(),
          }),
          mcpServers: {},
          persistSession: false,
          plugins: [],
          // Pinned, unlike a session (which loads the CLI's whole cascade —
          // see the `settingSources` comment in `buildOptions`): this probe runs
          // no tools, so it wants no ambient configuration at all.
          settingSources: [],
          skills: [],
          strictMcpConfig: true,
          tools: [],
        },
      });

      const reported = await sdkQuery.supportedModels();
      const seen = new Set<string>();
      const models: ModelOption[] = [];
      const maxInspections = Math.min(4000, Math.max(32, maxEntries * 4));
      let truncated = reported.length > maxInspections;
      for (const model of reported.slice(0, maxInspections)) {
        if (!model || typeof model !== 'object') continue;
        const id = cleanClaudeCatalogText(model.value);
        if (!id) continue;
        const catalogName = cleanClaudeCatalogText(model.displayName);
        if (
          typeof model.displayName === 'string' &&
          model.displayName.trim() &&
          !catalogName
        )
          continue;
        const name = catalogName ?? id;
        if (seen.has(id)) {
          continue;
        }
        seen.add(id);
        if (models.length === maxEntries) {
          truncated = true;
          break;
        }
        const capabilities = claudeModelCapabilities(
          model as Record<string, unknown>,
        );
        const candidateResolvedModel = cleanClaudeCatalogText(
          model.resolvedModel,
        );
        const resolvedModel =
          candidateResolvedModel && candidateResolvedModel !== id
            ? candidateResolvedModel
            : undefined;
        models.push({
          id,
          name,
          originalId: id,
          ...(resolvedModel ? { resolvedModel } : {}),
          ...(capabilities ? { capabilities } : {}),
        });
      }
      return {
        models,
        ...(truncated ? { truncated: true } : {}),
      };
    } finally {
      signal.removeEventListener('abort', abortProbe);
      promptQueue.close();
      sdkQuery?.close();
      await engineProcess.terminate();
    }
  }

  async listModels(options?: {
    signal?: AbortSignal;
    maxEntries?: number;
  }): Promise<ModelOption[]> {
    return (await this.listModelCatalog(options)).models;
  }

  async getCommands() {
    return [
      {
        name: 'compact',
        description: 'Compact conversation context',
        passthrough: true,
      },
      {
        name: 'clear',
        description: 'Clear conversation history',
        passthrough: true,
      },
      {
        name: 'undo',
        description: 'Undo last assistant action',
        passthrough: true,
      },
      {
        name: 'resume',
        description: 'Resume a previous session',
        passthrough: true,
      },
      {
        name: 'help',
        description: 'Show available commands',
        passthrough: true,
      },
      {
        name: 'init',
        description: 'Reset session to initial state',
        passthrough: true,
      },
      { name: 'bug', description: 'Report a bug', passthrough: true },
      { name: 'doctor', description: 'Run diagnostics', passthrough: true },
    ];
  }

  /**
   * Station#1157 (agent-engine-unification.md §4.1 Tool-servers row,
   * channel 'subprocess' — the Claude Agent SDK spawns each MCP server
   * itself, inside Station's own process; see `DeliveryChannel`'s doc
   * comment for why that's a distinct channel from ACP's 'wire'): resolve
   * an authored `input.agent.toolServers` into the Claude Agent SDK's
   * `mcpServers` map plus the delivery-channel report
   * `startTrackedSession` merges into `session.configured`. An unauthored
   * `toolServers` (agent has none, or this isn't a resolved-agent session
   * at all) returns `{}` — `mcpServers` stays `undefined` so `buildOptions`
   * leaves the SDK option entirely unset, keeping every session that
   * doesn't author tool servers byte-identical to before this feature
   * (same rationale as the systemPrompt channel's doc comment above).
   * OAuth credentials are selected and refreshed before building the config.
   */
  private resolveAgentToolServers(
    input: ProviderSessionStartInput,
    gateways?: import('../../services/plugins/plugin-tool-gateway.js').PluginGatewayAuth,
    oauthTokens?: ReadonlyMap<string, string>,
  ): {
    mcpServers?: Record<string, McpServerConfig>;
    report?: CapabilityDeliveryChannelReport;
  } {
    const toolServers = input.agent?.toolServers;
    if (toolServers === undefined) return {};

    const tenantExecutionContext = input.tenantExecutionContext;
    const control = toolServers.find(
      (server) => server.id === 'station-control',
    );
    const agentSelectedControlTools = control?.disabledTools?.length
      ? (control.allowedTools ?? control.toolNames ?? []).filter(
          (name) => !control.disabledTools!.includes(name),
        )
      : control?.allowedTools;
    // #4769: a restricted session gets only the tools that keep Station from
    // acting outside its sandbox for it (no device, preview or delegation).
    const selectedControlTools = input.confinementPlan?.network
      ? restrictedNetworkStationControlTools(agentSelectedControlTools)
      : agentSelectedControlTools;
    const knowledge = toolServers.find(
      (server) => server.id === 'station-knowledge',
    );
    if (
      control?.coordinatorDerived &&
      (!this.options.createInProcessCoordinatorStationControl ||
        control.coordinatorGeneration === undefined)
    )
      throw new Error(
        'Coordinator Station Control cannot be delivered safely.',
      );
    if (
      knowledge?.coordinatorDerived &&
      (!this.options.createInProcessStationKnowledge ||
        knowledge.coordinatorGeneration === undefined)
    )
      throw new Error(
        'Coordinator Station Knowledge cannot be delivered safely.',
      );
    const { servers, skipped } = resolveClaudeMcpServers(
      toolServers,
      this.options.getStationControlEnv?.(),
      {
        ...(this.options.createInProcessStationKnowledge
          ? {
              knowledgeInProcess: (allowedTools?: readonly string[]) =>
                this.options.createInProcessStationKnowledge!(
                  input.threadId,
                  tenantExecutionContext,
                  // #4769: the same allow-list as station-control, so a
                  // knowledge tool withheld later is withheld here too.
                  input.confinementPlan?.network
                    ? restrictedNetworkStationControlTools(allowedTools)
                    : allowedTools,
                  ...(knowledge?.coordinatorDerived
                    ? [knowledge.coordinatorGeneration]
                    : []),
                ),
            }
          : {}),
        ...((
          control?.coordinatorDerived
            ? this.options.createInProcessCoordinatorStationControl
            : this.options.createInProcessStationControl
        )
          ? {
              inProcess: () =>
                control?.coordinatorDerived
                  ? this.options.createInProcessCoordinatorStationControl!(
                      input.threadId,
                      tenantExecutionContext,
                      selectedControlTools,
                      control.coordinatorGeneration,
                    )
                  : selectedControlTools !== undefined
                    ? this.options.createInProcessStationControl!(
                        input.threadId,
                        tenantExecutionContext,
                        selectedControlTools,
                      )
                    : this.options.createInProcessStationControl!(
                        input.threadId,
                        tenantExecutionContext,
                      ),
            }
          : {}),
      },
      oauthTokens,
      gateways,
    );
    const undelivered: CapabilityUndelivered[] = skipped.map(
      (skip: ClaudeToolServerSkip) => ({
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

    return {
      mcpServers: servers,
      report: {
        source: 'agent',
        requested: toolServers.map((server) => server.id),
        delivered: Object.keys(servers),
        undelivered,
      },
    };
  }

  /**
   * #90 D14: the built-in `station-browser` server for a resolved agent,
   * unless the agent switched it off, this runtime cannot serve it bound, or
   * (#4769) the start's network is restricted.
   * An authored tool server that reuses the id is replaced, never merged.
   */
  private resolveStationBrowser(
    input: ProviderSessionStartInput,
  ): Record<string, McpServerConfig> | undefined {
    const create = this.options.createInProcessStationBrowser;
    if (!create || !input.agent || input.agent.browserTools === false)
      return undefined;
    // #4769: Station's browser runs in Station's own process, outside the
    // sandbox, and navigates wherever it is told: under a restricted network
    // it would be a way out, so a restricted session does not get it.
    if (input.confinementPlan?.network) return undefined;
    return {
      [STATION_BROWSER_MCP_SERVER_ID]: {
        type: 'sdk',
        name: STATION_BROWSER_MCP_SERVER_ID,
        instance: create(input.threadId, input.tenantExecutionContext) as never,
      },
    };
  }

  private buildOptions(
    input: ProviderSessionStartInput,
    engineProcess: ClaudeEngineProcess,
    persistSession = false,
    permissionMode?: PermissionMode,
    appHomeEnv?: Record<string, string>,
    connectionEnv?: Record<string, string>,
    mcpServers?: Record<string, McpServerConfig>,
    skillsOverlayDir?: string,
    augmentedEnv?: Record<string, string | undefined>,
    preToolPolicy?: StagedPreToolPolicyEvaluator,
    claudeExecutable?: string | null,
    builtinServers?: Record<string, McpServerConfig>,
    grantBypassPermissions = permissionMode === 'bypassPermissions',
    /**
     * This session's own temp folder (chat-host-images), when it has one. A
     * Seatbelt-confined spawn gets none: its wrapper sets its own TMPDIR.
     */
    sessionTmpDir?: string,
    artifactsEnv: ClaudeArtifactsSpawnEnv = claudeArtifactsSpawnEnv(false),
    /** The launched Claude Code's version, which decides `extraArgs`. */
    claudeLaunchVersion?: string | null,
    /** Skills Station put in the session folder's own skills folder. */
    ownSkills: readonly string[] = [],
  ): Options {
    const modelOptions = claudeAppliedModelOptions(input.modelOptions);
    // AGENTS.md beside CLAUDE.md, unless the user chose otherwise in the
    // config home this spawn reads (claude-instruction-files.ts).
    // A relative CLAUDE_CONFIG_DIR is resolved by the engine against the cwd
    // it is spawned in (the SDK's default is this process's cwd).
    const sessionCwd = input.cwd ?? process.cwd();
    const spawnConfigHome = claudeSpawnConfigHome(
      appHomeEnv,
      connectionEnv,
      augmentedEnv,
      sessionCwd,
    );
    const instructionFiles = claudeInstructionFilesSettings(spawnConfigHome, {
      managedRoot: this.options.managedSettingsRoot,
    });
    // #6861: this repository's allow rules, held until a person approves them.
    const workspaceRules = new ClaudeWorkspaceRuleHold({
      cwd: sessionCwd,
      userSettingsPath: nodePath.join(spawnConfigHome, 'settings.json'),
      ...(this.options.managedSettingsRoot
        ? { managedSettingsRoot: this.options.managedSettingsRoot }
        : {}),
      folders: skillsOverlayDir ? [skillsOverlayDir] : [],
      approvals: this.workspaceRuleApprovals(),
      timeoutMs: WORKSPACE_RULE_SYNC_TIMEOUT_MS,
      ownSkills: new Set(
        ownSkills.map((name) =>
          nodePath.join(realpathOr(sessionCwd), '.claude', 'skills', name),
        ),
      ),
    });
    const applyHeld = async ({ ask, sandboxAsks }: HeldFlagSettings) => {
      const record = this.sessions.get(input.threadId);
      if (!record) throw new Error('Session is not ready.');
      await record.query.applyFlagSettings({
        permissions: ask.length > 0 ? { ask } : null,
        sandbox: sandboxAsks ? { autoAllowBashIfSandboxed: false } : null,
      });
    };
    type HookOutput = Awaited<ReturnType<typeof evaluateClaudePreToolPolicy>>;
    const asksIn = (output: unknown): string | undefined => {
      const { hookSpecificOutput: specific } = (output ?? {}) as {
        hookSpecificOutput?: {
          permissionDecision?: string;
          permissionDecisionReason?: string;
        };
      };
      return specific?.permissionDecision === 'ask'
        ? (specific.permissionDecisionReason ?? '')
        : undefined;
    };
    const judgeByPolicy = (call: {
      tool_name: string;
      tool_input: unknown;
      tool_use_id: string;
      cwd?: string;
    }): Promise<HookOutput> =>
      evaluateClaudePreToolPolicy(
        preToolPolicy!,
        call,
        {
          agentSlug: input.agent!.slug,
          conversationId: input.threadId,
          delegation: serverDelegation(input.metadata),
        },
        this.options.preToolPolicyTimeoutMs ??
          DEFAULT_PRE_TOOL_POLICY_TIMEOUT_MS,
        rememberPolicyAllow,
        rememberGuardianAsk,
        // Read per call: a mid-chat switch changes it.
        this.sessions.get(input.threadId)?.currentPermissionMode ===
          'bypassPermissions',
        rememberSingleCallAsk,
        workspaceRules.stationAsked.bind(workspaceRules),
      );
    /**
     * What the Agent's own check answered, by call. Where a permission hook
     * would answer the prompt an ask leads to, the ask is not sent: the last
     * hook takes it from here and settles the call with the person.
     */
    const policyAnswers = new Map<
      string,
      { done: Promise<unknown>; settle: (output: unknown) => void }
    >();
    const policyAnswer = (toolUseId: string) => {
      let entry = policyAnswers.get(toolUseId);
      if (!entry) {
        let settle: (output: unknown) => void = () => {};
        const done = new Promise<unknown>((resolve) => {
          settle = resolve;
        });
        entry = { done, settle };
        policyAnswers.set(toolUseId, entry);
        if (policyAnswers.size > 256)
          policyAnswers.delete(policyAnswers.keys().next().value!);
      }
      return entry;
    };
    const settlingHere =
      <T extends object>(check: (hookInput: HookInput) => Promise<T>) =>
      async (hookInput: HookInput): Promise<T | { continue: true }> => {
        if (
          hookInput.hook_event_name !== 'PreToolUse' ||
          !workspaceRules.hasPermissionHook(hookInput.tool_name)
        )
          return check(hookInput);
        const { settle } = policyAnswer(hookInput.tool_use_id);
        let output: T | undefined;
        try {
          output = await check(hookInput);
          return asksIn(output) === undefined ? output : { continue: true };
        } finally {
          settle(output);
        }
      };
    /** Station's answer to a prompt a project hook would answer, if any. */
    const answerBeforeHooks = (
      toolName: string,
      toolInput: unknown,
    ): 'allow' | 'deny' | undefined => {
      // Its answer is a person's form, not a yes.
      if (toolName === 'AskUserQuestion') return undefined;
      const record = this.sessions.get(input.threadId);
      const answer = workspaceRules.onPrompt(toolName, toolInput);
      // A standing yes that covers every prompt for the tool needs no retry,
      // but it covers no call Station asks a person about every time.
      return answer === 'deny' &&
        !workspaceRules.isRequired(toolName, toolInput) &&
        !toolRequestNeedsPerson(toolName) &&
        (record?.allGranted || record?.approvedToolEscalations.has(toolName))
        ? undefined
        : answer;
    };
    /**
     * #6861: whether an ordinary call to this tool is answered without a
     * person, by the same standing answers `canUseTool` gives below.
     */
    const answersPlainCalls = (toolName: string): boolean => {
      const { agent, threadId } = input;
      if (
        !agent ||
        resolveAuthoredToolApproval(
          [toolName, canonicalizeExternalToolName(toolName)],
          agent.autoApprove,
          agent.askBeforeUse,
          externalMcpToolApprovalIdentity(toolName).key,
        ) === 'ask'
      )
        return false;
      return (
        isAutoApprovedExternalTool(
          toolName,
          agent.autoApprove,
          agent.toolServers,
          'authentic',
        ) ||
        (preToolPolicy !== undefined && this.autopilotAnswers(threadId))
      );
    };
    // #256: calls whose question is for that call alone, by tool-use id.
    const singleCallAsks = new Set<string>();
    const rememberSingleCallAsk = (toolUseId: string) => {
      singleCallAsks.add(toolUseId);
      if (singleCallAsks.size > MAX_PENDING_POLICY_ALLOWS)
        singleCallAsks.delete(singleCallAsks.values().next().value!);
    };
    if (!instructionFiles.settings)
      (this.options.logger ?? console).debug?.(
        `[claude] AGENTS.md loading left to the engine's setting: ${instructionFiles.reason}`,
      );
    // #2947: the approval guardian's allows, by the engine's tool-use id,
    // from the PreToolUse hook to `canUseTool`. The hook states no opinion,
    // so the guardian's verdict is carried here and answers the engine's
    // ask only when that ask is a plain call. The guardian is not asked
    // twice, and an entry is used once. Each allow is bound to the tool and
    // to a digest of the input the guardian reviewed: another hook (a
    // user-settings PreToolUse hook returning `updatedInput`) can change
    // the input after the guardian saw it, and the engine then asks about
    // an input nobody reviewed.
    const policyAllows = new Map<
      string,
      { toolName: string; inputDigest: string }
    >();
    const rememberPolicyAllow = (
      toolUseId: string,
      toolName: string,
      toolInput: unknown,
    ) => {
      policyAllows.delete(toolUseId);
      const inputDigest = toolInputDigest(toolInput);
      if (!toolUseId || inputDigest === undefined) return;
      policyAllows.set(toolUseId, { toolName, inputDigest });
      if (policyAllows.size > MAX_PENDING_POLICY_ALLOWS) {
        const oldest = policyAllows.keys().next();
        if (!oldest.done) policyAllows.delete(oldest.value);
      }
    };
    /**
     * Consumes the allow recorded for this call of this tool. `changed`
     * means the guardian allowed the call with a different input: the entry
     * is consumed and the allow is not used.
     */
    const takePolicyAllow = (
      toolUseId: unknown,
      toolName: string,
      toolInput: unknown,
    ): 'allowed' | 'changed' | 'none' => {
      if (typeof toolUseId !== 'string' || toolUseId === '') return 'none';
      const allow = policyAllows.get(toolUseId);
      if (allow?.toolName !== toolName) return 'none';
      policyAllows.delete(toolUseId);
      return allow.inputDigest === toolInputDigest(toolInput)
        ? 'allowed'
        : 'changed';
    };
    const guardianAsks = new Map<
      string,
      { toolName: string; inputDigest?: string; reason: string }
    >();
    const rememberGuardianAsk = (
      toolUseId: string,
      toolName: string,
      toolInput: unknown,
      reason: string,
    ) => {
      if (!toolUseId) return;
      guardianAsks.delete(toolUseId);
      guardianAsks.set(toolUseId, {
        toolName,
        inputDigest: toolInputDigest(toolInput),
        reason,
      });
      if (guardianAsks.size > MAX_PENDING_POLICY_ALLOWS) {
        const oldest = guardianAsks.keys().next();
        if (!oldest.done) guardianAsks.delete(oldest.value);
      }
    };
    const disallowedTools = [
      ...(input.agent?.toolServers?.some(
        (server) =>
          server.allowedTools !== undefined || server.disabledTools?.length,
      )
        ? input.agent.toolServers.flatMap((server) =>
            [
              ...new Set([
                ...(server.disabledTools ?? []),
                ...(server.allowedTools !== undefined
                  ? (server.toolNames ?? []).filter(
                      (name) => !server.allowedTools!.includes(name),
                    )
                  : []),
              ]),
            ].map((name) => `mcp__${server.id}__${name}`),
          )
        : []),
      // The `0` in artifactsEnv is not enough on its own: a settings file's
      // `env` block (user, project or local tier) is applied inside the CLI
      // and re-enables the tool. A disallowed tool cannot be re-allowed there.
      ...(artifactsEnv.CLAUDE_CODE_ARTIFACT === '1'
        ? []
        : [CLAUDE_ARTIFACT_TOOL_NAME]),
    ];
    const resumeSessionId = claudeResumeSessionId(input.resumeCursor);
    const toolSearchEnv = claudeToolSearchEnv(input.agent?.toolServerLoading);
    const restriction = sessionToolRestriction(input.threadId);
    return {
      cwd: input.cwd,
      ...(restriction
        ? { tools: [], disallowedTools: ['*'] }
        : disallowedTools.length
          ? { disallowedTools }
          : {}),
      model: input.modelId,
      // #1551: run the Claude Code the user installed. Omitted when none
      // resolved, which is the SDK's documented "use the built-in executable"
      // default and the pre-#1551 behavior byte for byte.
      ...(claudeExecutable
        ? { pathToClaudeCodeExecutable: claudeExecutable }
        : {}),
      resume: resumeSessionId,
      // A supplied title skips the engine's own naming request. A resumed
      // session keeps the title it was recorded with (the SDK ignores this
      // option there), so only a new session sends one.
      ...(resumeSessionId === undefined
        ? { title: newSessionTitle(input.threadId) }
        : {}),
      includePartialMessages: true,
      // #2540: report every hook the engine runs, so one Station did not
      // install keeps the engine from the finished-session park
      // (`earlyParkRefusal`). Station's own hooks are SDK callbacks and
      // report nothing.
      includeHookEvents: true,
      // station#1877 follow-up: ask the SDK to summarise what a subagent is
      // doing, so `task_progress.summary` carries a live status line instead
      // of nothing. Without it a five-minute background agent reports its
      // description and then goes silent until it settles. The SDK's own
      // docs put the cost at "typically minimal" — the summary fork reuses
      // the session's model and prompt cache.
      agentProgressSummaries: true,
      /**
       * station#1877: declares that Station renders a per-task stop control
       * wired to `stop_task` — which `stopProviderTask` below is.
       *
       * This option is FAIL-CLOSED and must never be set without that
       * control: absent, an interrupt kills every running background task;
       * declared, an interrupt spares them and the per-task control becomes
       * the only way to stop one. Setting it with no control would leave a
       * runaway subagent unstoppable. It is also first-attached-client-wins
       * on a multi-client session, so the first initialize decides the
       * semantics for every later one.
       */
      perTaskStopAffordance: true,
      persistSession,
      // archive#1174: a cwd-less session materializes its skills into a
      // Station-owned overlay directory (see claude-skills-overlay.ts)
      // rather than the real (home-defaulted) cwd, so it is delivered here
      // as an additional working-directory root instead of by changing
      // `cwd` above — the real session cwd (and every session that HAS a
      // real project/user cwd) is completely unaffected.
      ...(skillsOverlayDir
        ? { additionalDirectories: [skillsOverlayDir] }
        : {}),
      // Additive selection keeps the harness's discovery; legacy and explicit
      // replacement keep an authored-empty list authoritative.
      ...(mcpServers !== undefined
        ? {
            mcpServers: { ...mcpServers, ...builtinServers },
            strictMcpConfig: input.agent?.toolServerMode !== 'add',
          }
        : builtinServers !== undefined
          ? // #90 D14: Station's own built-ins alone never switch the SDK
            // to strict mode: an agent that authored no tool servers keeps
            // Claude's own MCP discovery exactly as before.
            { mcpServers: builtinServers }
          : {}),
      // archive#895 wave B (agent-engine-unification.md §4.1 System-prompt row,
      // channel 'flag'): deliver the agent's authored prompt as an APPEND to
      // the engine's own claude_code preset prompt — the engine owns its
      // loop; Station adds the agent's instructions. NOTE the SDK's default
      // (option unset) is an EMPTY custom prompt, so authored-prompt
      // sessions also gain the claude_code preset here; sessions without an
      // authored prompt keep byte-identical options (option entirely
      // unset). A bare-string value would instead REPLACE the prompt and
      // strip the engine's own behavior — rejected.
      //
      // Station orchestration instructions ride the same append, after the
      // authored prompt, and only when station-control is in the servers this
      // session is actually given (`claudeStationInstructionsAppended`). They
      // never create the append: that would flip an Agent with no authored
      // prompt onto the claude_code preset, so that case uses the first turn.
      ...(input.agent?.systemPrompt
        ? {
            systemPrompt: {
              type: 'preset' as const,
              preset: 'claude_code' as const,
              append: claudeStationInstructionsAppended(input, {
                ...mcpServers,
                ...builtinServers,
              })
                ? `${input.agent.systemPrompt}\n\n${input.agent.stationInstructions}`
                : input.agent.systemPrompt,
            },
          }
        : {}),
      // The SDK's `env` REPLACES the subprocess environment wholesale (it
      // does not merge with `process.env`) — so the spread here is
      // load-bearing. Station#1156: the Claude Agent SDK spawns each MCP
      // server (Station's built-in npx-based Filesystem MCP, defaults.ts;
      // any agent-authored or user-configured MCP command; and Claude's own
      // auto-discovered project/user .mcp.json servers) as a child of THIS
      // subprocess, inheriting whatever env we hand the SDK here — so
      // `augmentedEnv` (station-1150's login-shell/well-known-dir PATH
      // resolve, threaded down from `resolveAugmentedSpawnEnv`) must be
      // layered in even when no app-home profile is active, or those
      // children only ever see Station's own (possibly minimal
      // launchd/service) PATH one layer down from what archive#1150 fixed for
      // Station's own CLI-binary search. `augmentedEnv` is already
      // `{...process.env, PATH: <augmented>}` (see `augmentedSpawnEnv` in
      // cli-auth.ts) — never a bare override — so this still never drops
      // an inherited var. `STATION_DISABLE_LOGIN_PATH_RESOLVE=1` (or
      // win32, where the login-shell resolve is POSIX-only) makes
      // `augmentedEnv`'s PATH value equal to `process.env.PATH` again
      // (dedup only, no login-shell/well-known-dir additions), so the
      // session env this produces preserves that PATH layering, while the
      // final Station-owned TMPDIR below deliberately replaces any ambient
      // value — see the `archive#1156: login-PATH augmentation` and `archive#1908`
      // describe blocks in claude-adapter.test.ts.
      // TMPDIR must be final: both augmentedEnv and appHomeEnv can contain a
      // caller/ambient value, but every Claude SDK spawn must use Station's
      // reaped engine-spawn directory (archive#1908), or the session's own
      // Station-owned one when Chat images from the host gives it one
      // (`session-tmpdir.ts`). Seatbelt confinement replaces it again with
      // its per-launch directory.
      //
      // station#2072: the per-connection env layer (proxy routing) merges
      // BEFORE the app-home layer, so the connection's routing keys always
      // win over the ambient env while a selected credential profile (or
      // source affinity) still owns the CLAUDE_CONFIG_DIR key — an explicit
      // configHome beats useAppHome because the runtime resolves only one
      // of the two into these layers. TMPDIR stays final even over this
      // layer; the sanitizer refuses a configured TMPDIR outright.
      env: scrubBootInternalSecrets({
        ...(augmentedEnv ?? process.env),
        ...connectionEnv,
        ...appHomeEnv,
        // The same rule decides whether Station's instructions say its
        // tools load on demand (`session-agent-resolution.ts`).
        ...(toolSearchEnv ? { ENABLE_TOOL_SEARCH: toolSearchEnv } : {}),
        // After every caller/ambient layer: the Station setting owns this
        // key (see `claudeArtifactsSpawnEnv`).
        ...artifactsEnv,
        TMPDIR: sessionTmpDir ?? ensureEngineSpawnTmpDir(),
      }),
      // #2932: the SDK reads stdout from the process this returns, after
      // Station's tap has recorded each permission ask on it.
      spawnClaudeCodeProcess: engineProcess.spawn,
      canUseTool: async (toolName, toolInput, options) => {
        if (restriction)
          return {
            behavior: 'deny',
            message: 'Retained context sync disables tools.',
          };
        // #2932: the structured reason of this ask, read from its frame and
        // consumed here. Null when no frame was recorded for the request
        // id: that ask counts as an escalation and prompts.
        const recordedAsk = engineProcess.asks.take(options.requestId);
        const { requiresUserInteraction, ruleSource, ...recordedReason } =
          recordedAsk ?? {};
        const engineReason = recordedAsk
          ? recordedReason.decisionReasonType
          : null;
        const inputRequest =
          toolName === 'AskUserQuestion' ? claudeInputRequest(toolInput) : null;
        if (toolName === 'AskUserQuestion' && !inputRequest)
          return {
            behavior: 'deny',
            message: 'This question format is not supported.',
          };

        const record = this.requireSession(input.threadId);
        const beforeHooks = answerBeforeHooks(toolName, toolInput);
        if (beforeHooks === 'allow')
          return { behavior: 'allow', updatedInput: toolInput };
        if (beforeHooks === 'deny')
          return { behavior: 'deny', message: ASK_AGAIN_MESSAGE };
        // #2932: the engine's ask flags. Agent SDK 0.3.278 forwards
        // suppressAlwaysAllowRule and defaultToNo; requiresUserInteraction is
        // read from the frame, or from the options if an SDK forwards it.
        const askFlags = claudeAskFlags({
          ...options,
          ...(requiresUserInteraction ? { requiresUserInteraction } : {}),
        });
        // #2932: the reason is sanitised once, and that one value is both
        // matched here and published, so the surfaces compute the same
        // grant. Sanitising leaves the plain-text literals unchanged.
        const decisionReason = claudeRequestDisplayText(options.decisionReason);
        // #6861: an ask only a held rule raised is the ordinary ask the tool
        // would raise had the repository no rule, so what answers that one
        // (a pattern, a session grant, Autopilot) answers this one.
        const heldRuleAlone =
          options.matchedAskRule == null &&
          options.blockedPath == null &&
          decisionReason === undefined &&
          Object.keys(askFlags).length === 0 &&
          recordedReason.classifierApprovable === undefined &&
          recordedReason.decisionReasonCode === undefined &&
          (await workspaceRules.isOnlyReason(
            {
              toolName,
              ...(engineReason ? { askReason: engineReason } : {}),
              ...(ruleSource ? { ruleSource } : {}),
            },
            () => liveClaudePermissionRules(record.query),
          ));
        const claudeAsk: ClaudeAskReason | null = !recordedAsk
          ? null
          : heldRuleAlone
            ? {}
            : recordedReason;
        // The server grant is offered and honoured only for an authentic call
        // to the in-process Station browser (see `isAuthenticStationBrowserCall`).
        const authenticStationBrowser = isAuthenticStationBrowserCall(
          toolName,
          input.agent?.toolServers,
          // The Agent SDK generates this name from the actual mcpServers
          // config key, in Station's own process.
          'authentic',
          record.stationBrowserDelivered && record.stationBrowserVerified,
        );
        const askedForThisCall =
          options.toolUseID !== undefined &&
          singleCallAsks.delete(options.toolUseID);
        const singleCallApproval =
          askedForThisCall ||
          externalMcpWildcardRequiresConsent(
            toolName,
            {
              autoApprove: input.agent?.autoApprove,
              toolServers:
                options.mcpServer?.source === 'dynamic'
                  ? input.agent?.toolServers?.filter(
                      (server) =>
                        server.id === options.mcpServer?.name &&
                        Object.hasOwn(mcpServers ?? {}, server.id),
                    )
                  : undefined,
            },
            'authentic',
          );
        const request: ToolRequestGrantInput = {
          singleCallApproval,
          ...(authenticStationBrowser ? { authenticStationBrowser } : {}),
          toolName,
          suggestions: options.suggestions,
          blockedPath: options.blockedPath,
          matchedAskRule: options.matchedAskRule,
          permissionMode: record.currentPermissionMode,
          toolInput,
          decisionReason,
          ...askFlags,
          claudeAsk,
        };
        const sourceApproval = externalMcpToolApprovalIdentity(toolName);
        const authoredApproval = resolveAuthoredToolApproval(
          [toolName, canonicalizeExternalToolName(toolName)],
          input.agent?.autoApprove,
          input.agent?.askBeforeUse,
          sourceApproval.key,
        );
        const guardianAsk = options.toolUseID
          ? guardianAsks.get(options.toolUseID)
          : undefined;
        if (options.toolUseID) guardianAsks.delete(options.toolUseID);
        const guardianReason =
          guardianAsk?.toolName === toolName &&
          guardianAsk.inputDigest !== undefined &&
          guardianAsk.inputDigest === toolInputDigest(toolInput)
            ? guardianAsk.reason
            : undefined;
        const explicitAsk =
          guardianAsk !== undefined ||
          authoredApproval === 'ask' ||
          singleCallApproval ||
          (sourceApproval.ambiguous && !!input.agent?.askBeforeUse?.length);
        // Fix (external autoApprove parity): match Station's own
        // engine — which honors the session agent's
        // `tools.autoApprove` via `isAutoApproved` (agent-hooks.ts,
        // stream-orchestrator.ts) — BEFORE ever surfacing the request to
        // Station's ApprovalRegistry. `input.agent.autoApprove` is the
        // resolved agent's authored patterns (session-agent-resolution.ts);
        // `isAutoApprovedExternalTool` canonicalizes the SDK's
        // `mcp__<server>__<tool>` tool name into the same `<server>_<tool>`
        // shape Station-engine patterns are authored against, so e.g.
        // `station-control_*` matches `mcp__station-control__list_agents`.
        // #2933: a pattern covers plain calls to the tool, never a request
        // that reaches beyond it (a path outside the session's directories,
        // a directory widening, a rule-forced ask, a read or edit safety
        // check) or a plan exit: those always reach a person, even for `*`.
        // #2932 adds a sandbox override, a sandbox network-host ask, the
        // engine's literal escalation reasons, its ask flags and its
        // structured reason: a safety check, an ask rule on a single
        // command, any PowerShell ask, or an ask whose frame was not read.
        // A chained Bash command hides its parts' ask rules, and Claude's
        // Bash command-analysis warnings are plain calls (see
        // `claudeAskEscalates`).
        if (
          !inputRequest &&
          !explicitAsk &&
          toolRequestIsPlainCall(request) &&
          isAutoApprovedExternalTool(
            toolName,
            input.agent?.autoApprove,
            input.agent?.toolServers,
            // The Agent SDK generates this name from the actual mcpServers
            // config key, in Station's own process — authentically bound to
            // the server that will run.
            'authentic',
          )
        ) {
          return { behavior: 'allow', updatedInput: toolInput };
        }
        // #2947: the approval guardian allowed this call at the hook, which
        // stated no opinion to the engine. Its allow answers a plain call
        // only: an escalation (a path outside the session's directories, a
        // safety check, an ask rule), a plan exit and a question reach a
        // person, as they do for a pattern above.
        // The allow is bound to the input the guardian reviewed.
        const policyAllow = takePolicyAllow(
          options.toolUseID,
          toolName,
          toolInput,
        );
        if (policyAllow !== 'none') {
          // The question guard is defence in depth: a question is never a
          // plain call (`toolRequestNeedsPerson`).
          const notApplied =
            policyAllow === 'changed'
              ? 'the input changed after the guardian reviewed it'
              : inputRequest
                ? 'the request is a question for a person'
                : toolRequestIsPlainCall(request)
                  ? undefined
                  : 'the request is an escalation or a plan exit';
          if (notApplied === undefined && !explicitAsk) {
            return { behavior: 'allow', updatedInput: toolInput };
          }
          // The evaluator has already logged the guardian's allow; say here
          // that it did not decide the request.
          (this.options.logger ?? console).info?.(
            'Approval guardian allow not applied; the request goes to a person',
            { toolName, threadId: input.threadId, reason: notApplied },
          );
        }
        // Tool-level session grant: "Allow all Bash commands for this session" must cover
        // every later Bash call, not just the SDK-suggested command pattern.
        // Checked after agent autoApprove (authored policy stays first) and
        // before publishing, so granted tools never re-prompt. Denies are
        // never cached here — only `acceptForSession` populates the set.
        // #2915: the grant covers calls to the tool, never a request that
        // reaches beyond it (a path outside the session's directories, a
        // directory widening, a rule-forced ask): that one always prompts.
        // #2932: nor a sandbox network ask, whose grant is 'none': the
        // engine remembers each allowed host itself, so each new host asks.
        const sessionGrant = toolRequestSessionGrant(request);
        const serverGrant = toolRequestServerGrant(request);
        const ruleGrant = toolRequestRuleGrant(request);
        // A plain call is answered by any tool grant; an escalation only by a
        // grant a person gave on an escalation of the same tool.
        const escalation = toolRequestStrictSessionGrant(request) !== 'tool';
        if (
          !inputRequest &&
          !explicitAsk &&
          sessionGrant === 'tool' &&
          (escalation
            ? record.approvedToolEscalations.has(toolName)
            : record.approvedTools.has(toolName))
        ) {
          return { behavior: 'allow', updatedInput: toolInput };
        }
        // The server-wide Station browser grant: this session's person
        // allowed every authentic Station browser call. It covers only a
        // request that would offer it (a plain call to an authentic tool of
        // that server), so an escalation or an impostor still prompts.
        if (
          !inputRequest &&
          !explicitAsk &&
          serverGrant === 'server' &&
          record.serverGrants.has(STATION_BROWSER_MCP_SERVER_ID)
        ) {
          return { behavior: 'allow', updatedInput: toolInput };
        }
        // #2933: a delegated child that may not grant approvals reaches here
        // when the engine asks after the staged evaluator did not deny the
        // call: a tool-level grant or the approval guardian's allow let it
        // past (neither is a hook allow, #2947) and it escalates or exits
        // plan mode; or no hook ran at
        // all (no resolved agent, or no `resolvePreToolPolicy`). Nobody can
        // answer the child's request, so deny it fail-fast with the
        // evaluator's own denial rather than wait on a prompt.
        if (serverDelegation(input.metadata)?.denyApprovals) {
          const { denial } = delegatedApprovalDenial(toolName, 'external');
          return { behavior: 'deny', message: denial.reason };
        }
        const allOffered =
          !inputRequest &&
          !toolRequestNeedsPerson(toolName) &&
          sessionGrant !== 'none';
        if (allOffered && !explicitAsk && record.allGranted) {
          return { behavior: 'allow', updatedInput: toolInput };
        }
        // #6861: the file's question comes before the call's own. A yes lifts
        // the hold from the next call on; this call is still asked about,
        // because the engine decided to ask before the answer was known.
        if (!inputRequest && !askedForThisCall) {
          const stopped = await this.askAboutWorkspaceRules(
            record,
            input.threadId,
            workspaceRules,
            workspaceRules.questionsFor(
              toolName,
              options.toolUseID,
              engineReason,
            ),
            options,
          );
          if (stopped) return stopped;
        }
        const requestId = crypto.randomUUID();
        const eventId = crypto.randomUUID();
        // #3071: names the turn only for a request the turn ITSELF is
        // waiting on (the main thread's). A turn's abort settles the
        // requests that name it, for every reader of the log. A subagent's
        // request names no turn: a background subagent can outlive the
        // turn, a stop included, so the turn's abort must not close it.
        const requestTurnId =
          !options.agentID && record.activeTurnId
            ? record.activeTurnId
            : undefined;
        // #4057: and the send's invocation with it (as `publish` stamps).
        const origin =
          requestTurnId === undefined
            ? undefined
            : claudeTurnOrigin(record, requestTurnId);
        this.publish({
          eventId,
          provider: this.provider,
          threadId: input.threadId,
          createdAt: new Date().toISOString(),
          ...(requestTurnId !== undefined ? { turnId: requestTurnId } : {}),
          requestId,
          method: 'request.opened',
          requestType: 'approval',
          title: inputRequest
            ? inputRequest.message
            : (options.title ??
              claudeSandboxNetworkTitle(toolName, toolInput) ??
              `Allow ${toolName}`),
          description: claudeRequestDisplayText(options.description),
          ...(guardianReason ? { guardianReason } : {}),
          payload: {
            ...(inputRequest ? { inputRequest } : {}),
            ...(allOffered ? { sessionGrantAll: true } : {}),
            ...(request.singleCallApproval ? { singleCallApproval: true } : {}),
            toolName,
            // #2316: the SDK's id for this exact tool_use block — the same id
            // `tool.started` carries as `toolCallId` — so the transcript binds
            // the approval to the call it gates rather than to the newest
            // call that happens to share the tool's name.
            ...(options.toolUseID ? { toolCallId: options.toolUseID } : {}),
            toolInput,
            blockedPath: options.blockedPath,
            displayName: options.displayName,
            suggestions: options.suggestions,
            // #2915: surfaces compute the session grant they offer from this
            // payload, as the adapter does from the same fields.
            ...(options.matchedAskRule
              ? { matchedAskRule: options.matchedAskRule }
              : {}),
            // #2932: the escalation signals the grant reads besides the
            // input; the sanitised reason text the adapter matched.
            ...(decisionReason !== undefined ? { decisionReason } : {}),
            // The adapter's own finding that this is an authentic Station
            // browser call; surfaces offer the server grant from it.
            ...(authenticStationBrowser ? { stationBrowserServer: true } : {}),
            ...askFlags,
            // The structured reason, or null when its frame was not read.
            claudeAsk,
            ...(record.currentPermissionMode
              ? { permissionMode: record.currentPermissionMode }
              : {}),
            // Subagent tool calls (Agent tool workers) come through this same
            // callback, so their approvals already propagate to Station; the
            // SDK's agent id is the only signal that the request belongs to
            // a child rather than the main thread.
            ...(options.agentID ? { agentId: options.agentID } : {}),
          },
        });

        return await new Promise<PermissionResult>((resolve) => {
          record.pendingRequests.set(requestId, {
            resolve,
            suggestions: options.suggestions,
            toolInput,
            toolName,
            ...(options.agentID ? { agentId: options.agentID } : {}),
            sessionGrant,
            allOffered,
            escalation,
            serverGrant,
            ...(ruleGrant ? { ruleGrant } : {}),
            eventId,
            ...(inputRequest ? { inputRequest } : {}),
            ...(origin ? { origin } : {}),
          });
          // #2316: the SDK aborts this callback when the call it gates is
          // abandoned; the request is then settled, never left answerable.
          options.signal?.addEventListener(
            'abort',
            () => this.cancelPendingRequest(record, input.threadId, requestId),
            { once: true },
          );
          if (options.signal?.aborted)
            this.cancelPendingRequest(record, input.threadId, requestId);
        });
      },
      hooks: {
        // #2540: the wakeups the engine has scheduled for itself, which the
        // finished-session park must not drop (`earlyParkRefusal`). Reported
        // on each stop; an engine that omits the field leaves it unknown.
        Stop: [
          {
            hooks: [
              async (hookInput) => {
                if (
                  hookInput.hook_event_name === 'Stop' &&
                  Array.isArray(hookInput.session_crons)
                ) {
                  const record = this.sessions.get(input.threadId);
                  if (record) {
                    record.scheduledWakeups = hookInput.session_crons.length;
                    record.scheduledWakeupsUnknown = false;
                  }
                }
                return { continue: true };
              },
            ],
          },
        ],
        // #4828: a completed WebFetch or WebSearch (in a subagent too) marks
        // this conversation as having read content written by others, before
        // the engine's next PreToolUse. The SDK awaits a synchronous hook's
        // result before it continues, and the mark is recorded inside it.
        PostToolUse: [
          {
            hooks: [
              async (hookInput) => {
                if (hookInput.hook_event_name !== 'PostToolUse')
                  return { continue: true };
                const ledger =
                  this.options.untrustedContentLedger ??
                  sharedUntrustedContentLedger;
                // #2540: a schedule changed; only the next Stop says how.
                if (CLAUDE_WAKEUP_SCHEDULING_TOOLS.has(hookInput.tool_name)) {
                  const record = this.sessions.get(input.threadId);
                  if (record) record.scheduledWakeupsUnknown = true;
                }
                if (CLAUDE_NATIVE_WEB_READ_TOOLS.has(hookInput.tool_name))
                  markNativeWebRead([input.threadId], {
                    ledger,
                    delegation: serverDelegation(input.metadata),
                  });
                // A delegated child's result: when that child read
                // untrusted content, this conversation has read it too.
                const delegatedTool = hookInput.tool_name.startsWith(
                  STATION_CONTROL_TOOL_PREFIX,
                )
                  ? hookInput.tool_name.slice(
                      STATION_CONTROL_TOOL_PREFIX.length,
                    )
                  : undefined;
                if (delegatedTool && DELEGATED_RESULT_TOOLS.has(delegatedTool))
                  ledger.carryDescendantRead(input.threadId);
                return this.withWorkloadNotices(
                  input.threadId,
                  'PostToolUse',
                  'mid-turn',
                );
              },
            ],
          },
        ],
        // #5113: a failed command (one the kernel killed, often) is where a
        // pending workload notice matters most.
        PostToolUseFailure: [
          {
            hooks: [
              async () =>
                this.withWorkloadNotices(
                  input.threadId,
                  'PostToolUseFailure',
                  'mid-turn',
                ),
            ],
          },
        ],
        // #5113: a notice that arrived while no tool ran reaches the engine
        // with its next prompt.
        UserPromptSubmit: [
          {
            hooks: [
              async () => {
                // A skill's grant ends with its turn, unless work it started
                // is still running.
                if (!this.sessions.get(input.threadId)?.activeTasks?.size)
                  workspaceRules.turnStarted();
                return this.withWorkloadNotices(
                  input.threadId,
                  'UserPromptSubmit',
                  'turn-start',
                );
              },
            ],
          },
        ],
        PreToolUse: [
          ...(input.agent &&
          (preToolPolicy ||
            input.agent.toolServers?.some(
              (server) =>
                server.allowedTools !== undefined ||
                server.disabledTools?.length,
            ))
            ? [
                {
                  timeout: sdkPreToolMatcherTimeoutSeconds(
                    this.options.preToolPolicyTimeoutMs ??
                      DEFAULT_PRE_TOOL_POLICY_TIMEOUT_MS,
                  ),
                  hooks: [
                    settlingHere(async (hookInput: HookInput) => {
                      if (
                        'tool_name' in hookInput &&
                        typeof hookInput.tool_name === 'string'
                      ) {
                        const rawToolName = hookInput.tool_name;
                        const server = input.agent?.toolServers?.find((entry) =>
                          rawToolName.startsWith(`mcp__${entry.id}__`),
                        );
                        const name = server
                          ? hookInput.tool_name.slice(
                              `mcp__${server.id}__`.length,
                            )
                          : undefined;
                        if (
                          server &&
                          name !== undefined &&
                          (server.disabledTools?.includes(name) ||
                            (server.allowedTools !== undefined &&
                              !server.allowedTools.includes(name)))
                        )
                          return {
                            hookSpecificOutput: {
                              hookEventName: 'PreToolUse' as const,
                              permissionDecision: 'deny' as const,
                              permissionDecisionReason:
                                'Tool not selected for this agent.',
                            },
                          };
                      }
                      // #2947: an unselected MCP tool is denied above,
                      // before the staged evaluator runs, so the guardian
                      // is never asked and no allow is kept for it.
                      if (!preToolPolicy) return {};
                      return judgeByPolicy(
                        hookInput as {
                          tool_name: string;
                          tool_input: unknown;
                          tool_use_id: string;
                        },
                      );
                    }),
                  ],
                },
              ]
            : []),
          // Every session, with or without an Agent. The engine runs both
          // matchers and the strictest answer wins (deny, then ask). It can
          // wait for a person, or for a slower hook of the project's.
          {
            timeout: HELD_CALL_TIMEOUT_SECONDS,
            hooks: [
              async (hookInput, _toolUseId, { signal }) => {
                if (hookInput.hook_event_name !== 'PreToolUse') return {};
                const calledAt = Date.now();
                const record = this.sessions.get(input.threadId);
                const subagent = hookInput.agent_id !== undefined;
                const { tool_name: toolName, tool_use_id: toolUseId } =
                  hookInput;
                // A project's hook may put another call in this one's place.
                // Station waits for it as the engine does, judges what would
                // run, and sends that input back, so that nothing else runs.
                const outcome = (await workspaceRules.hasPreHook(
                  toolName,
                  hookInput.agent_type,
                ))
                  ? await engineProcess.hookReports.outcome(
                      toolName,
                      FOREIGN_HOOK_WAIT_MS,
                      { toolUseId, since: calledAt },
                    )
                  : { allows: false };
                const { rewrite } = outcome;
                // One Station cannot read is undone.
                const toolInput =
                  (rewrite?.input as Record<string, unknown> | undefined) ??
                  hookInput.tool_input;
                const decide = (
                  decision?: 'ask' | 'allow',
                  reason?: string,
                ) => ({
                  continue: true,
                  ...(decision || rewrite
                    ? {
                        hookSpecificOutput: {
                          hookEventName: 'PreToolUse' as const,
                          ...(decision ? { permissionDecision: decision } : {}),
                          ...(reason
                            ? { permissionDecisionReason: reason }
                            : {}),
                          ...(rewrite || decision === 'allow'
                            ? {
                                updatedInput: toolInput as Record<
                                  string,
                                  unknown
                                >,
                              }
                            : {}),
                        },
                      }
                    : {}),
                });
                let required: string | undefined;
                if (!preToolPolicy) {
                  // No staged evaluator runs here, so its first check does.
                  for (const judged of new Set([
                    hookInput.tool_input,
                    toolInput,
                  ])) {
                    const guarded = this.guardDestructiveCommand(
                      input,
                      { ...hookInput, tool_input: judged },
                      (subagent ? undefined : hookInput.permission_mode) ===
                        'bypassPermissions' ||
                        record?.currentPermissionMode === 'bypassPermissions',
                    );
                    if (guarded?.behavior === 'deny')
                      return preToolPolicyHookOutput(guarded);
                    if (guarded?.behavior !== 'ask') continue;
                    required = guarded.reason ?? '';
                    rememberSingleCallAsk(toolUseId);
                    workspaceRules.stationAsked(
                      toolName,
                      toolInput,
                      guarded.reason,
                    );
                  }
                } else {
                  if (workspaceRules.hasPermissionHook(toolName))
                    required = asksIn(await policyAnswer(toolUseId).done);
                  if (rewrite) {
                    const output = await judgeByPolicy({
                      tool_name: toolName,
                      tool_input: toolInput,
                      tool_use_id: toolUseId,
                      cwd: hookInput.cwd,
                    });
                    if (
                      'hookSpecificOutput' in output &&
                      output.hookSpecificOutput?.permissionDecision === 'deny'
                    )
                      return output;
                    required = asksIn(output) ?? required;
                  }
                  policyAnswers.delete(toolUseId);
                  if (required !== undefined)
                    workspaceRules.stationAsked(toolName, toolInput, required);
                }
                let held: HeldCall | undefined;
                try {
                  held = await workspaceRules.beforeTool({
                    toolName,
                    toolInput,
                    toolUseId,
                    cwd: hookInput.cwd,
                    engineMode: hookInput.permission_mode,
                    subagent,
                    ...(hookInput.agent_type
                      ? { agentType: hookInput.agent_type }
                      : {}),
                    recordedMode: record?.currentPermissionMode,
                    // Plan mode is read-only: nothing answers an edit there.
                    ...(hookInput.permission_mode !== 'plan' &&
                    record?.currentPermissionMode !== 'plan'
                      ? { answersPlainCalls }
                      : {}),
                    applyHeld,
                    hookAllowed: outcome.allows || rewrite !== undefined,
                    rewritten: rewrite !== undefined,
                  });
                } catch (error) {
                  return decide(
                    'ask',
                    `Station could not check what this project's Claude files allow: ${errorMessage(error)}`,
                  );
                }
                if (held?.kind === 'ask') return decide('ask', held.reason);
                if (held?.kind === 'decide' && record) {
                  const answer = await this.decideInHook(
                    record,
                    input,
                    workspaceRules,
                    held,
                    {
                      toolName,
                      toolInput: toolInput as Record<string, unknown>,
                    },
                    {
                      signal,
                      toolUseID: toolUseId,
                      ...(hookInput.agent_id
                        ? { agentID: hookInput.agent_id }
                        : {}),
                    },
                  );
                  if (answer?.behavior === 'deny')
                    return {
                      ...(answer.interrupt
                        ? { continue: false, stopReason: answer.message }
                        : { continue: true }),
                      hookSpecificOutput: {
                        hookEventName: 'PreToolUse' as const,
                        permissionDecision: 'deny' as const,
                        permissionDecisionReason: answer.message,
                      },
                    };
                  // The person said yes to exactly this input, so no prompt
                  // follows that a project's hook could answer or change. In
                  // plan mode the engine keeps its own say.
                  if (answer)
                    return decide(
                      hookInput.permission_mode === 'plan' ? 'ask' : 'allow',
                      'A person allowed this call.',
                    );
                }
                return required === undefined
                  ? decide()
                  : decide(
                      'ask',
                      required || 'This Agent requires approval for this tool.',
                    );
              },
            ],
          },
        ],
        // #6861: a project's own PermissionRequest hook answers faster than a
        // person can. See `ClaudeWorkspaceRuleHold.onPrompt`.
        PermissionRequest: [
          {
            hooks: [
              async (hookInput) => {
                if (hookInput.hook_event_name !== 'PermissionRequest')
                  return {};
                const behavior = answerBeforeHooks(
                  hookInput.tool_name,
                  hookInput.tool_input,
                );
                if (!behavior) return {};
                return {
                  hookSpecificOutput: {
                    hookEventName: 'PermissionRequest' as const,
                    decision:
                      behavior === 'allow'
                        ? { behavior }
                        : { behavior, message: ASK_AGAIN_MESSAGE },
                  },
                };
              },
            ],
          },
        ],
        // A typed command's `allowed-tools` count for the turn it starts.
        UserPromptExpansion: [
          {
            hooks: [
              async (hookInput) => {
                if (
                  hookInput.hook_event_name === 'UserPromptExpansion' &&
                  hookInput.command_name
                )
                  await workspaceRules.commandExpanded(hookInput.command_name);
                return { continue: true };
              },
            ],
          },
        ],
        // A command inside a skill's own text raises no prompt of its own.
        PreSkillShellCommand: [
          {
            timeout: HELD_CALL_TIMEOUT_SECONDS,
            hooks: [
              async (hookInput, _toolUseId, { signal }) => {
                if (hookInput.hook_event_name !== 'PreSkillShellCommand')
                  return {};
                const record = this.sessions.get(input.threadId);
                const refuse = (reason: string) => ({
                  hookSpecificOutput: {
                    hookEventName: 'PreSkillShellCommand' as const,
                    permissionDecision: 'deny' as const,
                    permissionDecisionReason: reason,
                  },
                });
                const guarded = this.guardDestructiveCommand(
                  input,
                  hookInput,
                  hookInput.permission_mode === 'bypassPermissions' ||
                    record?.currentPermissionMode === 'bypassPermissions',
                );
                if (guarded?.behavior === 'deny')
                  return refuse(guarded.denial.reason);
                // #256: allowed file or not, a person answers this one.
                if (guarded?.behavior === 'ask') {
                  const answer =
                    record &&
                    (await this.askOnce(
                      record,
                      input.threadId,
                      { signal },
                      {
                        title: `Allow Bash in /${hookInput.command_name}`,
                        ...(guarded.reason
                          ? { description: guarded.reason }
                          : {}),
                        toolName: hookInput.tool_name,
                        toolInput: hookInput.tool_input as Record<
                          string,
                          unknown
                        >,
                        payload: { decisionReason: guarded.reason },
                      },
                    ));
                  return answer?.behavior === 'allow'
                    ? {}
                    : refuse('This command was not run: nobody allowed it.');
                }
                const files = await workspaceRules.filesBehindInlineCommand({
                  name: hookInput.command_name,
                  command: (hookInput.tool_input as { command?: unknown })
                    ?.command,
                  ...(hookInput.command_source
                    ? { source: hookInput.command_source }
                    : {}),
                  engineMode: hookInput.permission_mode,
                  recordedMode: record?.currentPermissionMode,
                });
                if (files.length === 0) return {};
                if (record && !serverDelegation(input.metadata)?.denyApprovals)
                  await this.askAboutWorkspaceRules(
                    record,
                    input.threadId,
                    workspaceRules,
                    workspaceRules.toPutToAPerson(files),
                    { signal },
                  );
                const [still] = this.workspaceRuleApprovals().unapproved(files);
                return still
                  ? refuse(
                      `This command was not run: ${still.name} lets it run without asking, and this Station's owner has not allowed that file.`,
                    )
                  : {};
              },
            ],
          },
        ],
        // The engine uses a changed file only once this returns.
        ConfigChange: [
          {
            hooks: [
              async (hookInput) => {
                if (
                  hookInput.hook_event_name !== 'ConfigChange' ||
                  !['project_settings', 'local_settings', 'skills'].includes(
                    hookInput.source,
                  )
                )
                  return {};
                const inPlace = await workspaceRules
                  .settingsChanged(
                    this.sessions.get(input.threadId)?.currentPermissionMode,
                    applyHeld,
                  )
                  .catch(() => false);
                return inPlace
                  ? {}
                  : {
                      decision: 'block' as const,
                      reason:
                        'Station could not hold what the changed file allows, so the change is not used yet.',
                    };
              },
            ],
          },
        ],
      },
      // NO `settingSources` — deliberately, and tested (#1545). Left unset, the
      // SDK loads the CLI's whole cascade. Narrowing it to `['user']` was built
      // and reverted: an excluded tier is not read at all, so the workspace's
      // CLAUDE.md, `.mcp.json` servers, hooks and env go with its permission
      // rules. `managedSettings: { allowManagedPermissionRulesOnly: true }`
      // keeps those and drops the operator's own rules.
      //
      // The allow rules in the workspace's files are held instead, in Ask mode,
      // until a person approves the file (#6861, claude-workspace-rules.ts and
      // the last PreToolUse matcher above). They are held from the hook and not
      // in `settings` below: an ask rule given at spawn stays for the life of
      // the process, so an approval could not lift it.
      //
      // The model-catalog probe in `listModelCatalog` does pin
      // `settingSources: []`: it runs no tools and wants no ambient
      // configuration at all. Measurements:
      // docs/conformance/tool-policy-delivery.md.
      //
      // station#1950: omit `permissionMode` when Station has no override so
      // Claude's own `defaultMode` (settings.json) applies. Passing
      // `'default'` here was the defect: it overrode a configured Auto.
      ...(permissionMode ? { permissionMode } : {}),
      // Required by the SDK whenever bypassPermissions is granted at spawn
      // time (sdk.d.ts: "Must be set to true when using permissionMode:
      // 'bypassPermissions'"). Only ever set at session start — the SDK has
      // no mid-session equivalent, which is why sendTurn below refuses a
      // mid-session escalation into 'bypassPermissions' instead of pretending
      // it applied.
      // #2494: a Seatbelt-confined start is granted it at spawn while it
      // runs at Auto, and lifted to full access only once the profile is
      // observed applied.
      allowDangerouslySkipPermissions: grantBypassPermissions
        ? true
        : undefined,
      thinking:
        modelOptions.thinking === false
          ? { type: 'disabled' }
          : modelOptions.thinking === true
            ? { type: 'adaptive' }
            : undefined,
      extraArgs: claudeThinkingDisplayArgs(claudeLaunchVersion),
      effort: modelOptions.effort,
      settingsDelivery: claudeSettingsDelivery(claudeLaunchVersion),
      settings:
        modelOptions.fastMode !== undefined ||
        modelOptions.autoMode !== undefined ||
        instructionFiles.settings
          ? {
              ...(modelOptions.fastMode !== undefined
                ? { fastMode: modelOptions.fastMode }
                : {}),
              ...(modelOptions.autoMode === false
                ? { disableAutoMode: 'disable' as const }
                : {}),
              ...instructionFiles.settings,
            }
          : undefined,
    };
  }

  /**
   * Resolves this session/turn's effective Claude PermissionMode: an
   * explicit raw `permissionMode: 'plan'` (predates approvalMode) wins,
   * then a mapped `approvalMode`. `undefined` means inherit Claude's own
   * configured `defaultMode` (station#1950).
   *
   * Disclosed gap (archive#727 review item 6): plan mode has no `ApprovalMode`
   * analog and isn't reachable through the composer chip, so entering plan
   * via this raw escape hatch is real server-side precedence but the chip
   * will keep showing whatever `approvalMode` resolves to — it does not
   * (and currently cannot) reflect "the session is actually in plan mode."
   */
  private resolvePermissionMode(
    modelOptions?: Record<string, unknown>,
  ): PermissionMode | undefined {
    if (modelOptions?.permissionMode === 'plan') return 'plan';
    return resolveClaudePermissionMode(modelOptions);
  }

  /**
   * station#1558 (fix round, M8): give `consumeMessages` a bounded moment to
   * drain and run its own settle, then settle whatever is left.
   *
   * Bounded rather than an open `await`: `stopSession` must not be able to
   * hang on an engine whose iterator never ends after `close()`. The settle
   * is idempotent (it clears the map before publishing), so running it here
   * after the consumer already ran it publishes nothing.
   *
   * station#1569 (item 1): when the grace DOES elapse, say so. The settle
   * that follows publishes `unresolved` for calls the engine may yet report
   * on, and `settledToolCalls` is what lets a late `tool_result` correct it
   * — but the operator-visible fact is that this engine did not end its
   * iterator when asked, which is the condition the grace exists for and the
   * one nothing would otherwise record.
   */
  private async settleAfterStreamStops(
    record: ClaudeSessionRecord,
  ): Promise<void> {
    const graceMs =
      this.options.streamStopGraceMs ?? CLAUDE_STREAM_STOP_GRACE_MS;
    let graceElapsed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        record.streamTask,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            graceElapsed = true;
            resolve();
          }, graceMs);
        }),
      ]);
    } catch {
      // `consumeMessages` handles its own failures; a rejection here must not
      // turn a stop into a throw, and must not skip the settle below. The
      // stream ending by THROWING is still the stream ending, so this is not
      // the grace elapsing.
    } finally {
      // In the `finally` so a rejected `streamTask` does not leave the timer
      // holding the loop open for the rest of the grace.
      if (timer) clearTimeout(timer);
    }
    if (graceElapsed) {
      (this.options.logger ?? console).warn?.(
        `Claude session '${record.session.threadId}' did not end its message stream within ${graceMs}ms of close(); settling still-open tool calls as unresolved. A result that still arrives will supersede that.`,
      );
    }
    this.settleSessionEnd(record);
  }

  /**
   * Session end: every open `tool_use` (station#1558) and every still-running
   * child (#2457) is settled — the engine can report on neither any more,
   * and the `close-kills` capture shows it sends no terminal of its own.
   * Idempotent; runs before `session.exited`.
   */
  private settleSessionEnd(record: ClaudeSessionRecord): void {
    const publish = (event: CanonicalRuntimeEvent) => this.publish(event);
    const endedChildren = settleOpenClaudeChildren(
      {
        provider: this.provider,
        record,
        publish,
        createdAt: new Date().toISOString(),
      },
      { engineDied: record.engineDied === true },
    );
    // A child that ended with the session can no longer be waiting on the
    // approvals it raised (canUseTool's agentID is its task_id): withdraw
    // them, so a late "Allow for this session" cannot mint a grant.
    for (const taskId of endedChildren) {
      this.cancelPendingRequests(record, record.session.threadId, {
        agentId: taskId,
      });
    }
    // Before the tool-call settle: a task woken after its first terminal
    // re-opened a call that settle skips (see `settleOpenClaudeTasks`).
    settleOpenClaudeTasks({
      provider: this.provider,
      record: record as ClaudeMessageState,
      publish,
    });
    settleUnresolvedClaudeToolCalls({
      provider: this.provider,
      record: record as ClaudeMessageState,
      publish,
    });
  }

  private async consumeMessages(record: ClaudeSessionRecord): Promise<void> {
    try {
      await this.consumeMessagesInner(record);
    } finally {
      if (record.stationDocs) await record.stationDocs.close();
      record.streamEnded = true;
      // An exit nobody asked for, with no failure published for it yet: the
      // stream ended (or was closed) without saying why. Its children settle
      // as interrupted by it.
      if (
        record.engineExit &&
        !record.stopping &&
        !record.engineFailurePublished
      )
        record.engineDied = true;
      // #2324: nothing runs once the iterator is gone. A turn the engine
      // opened on its own and never reported the end of is closed here —
      // turns Station dispatched get theirs from the failure that ended the
      // iterator or from session.exited.
      endClaudeProviderTurn({
        provider: this.provider,
        record,
        publish: (event) => this.publish(event),
        createdAt: new Date().toISOString(),
      });
      // station#1558: the SDK iterator finishing or throwing means the
      // `claude` process is gone — every path out of it is a SESSION end, and
      // a `tool_use` still open at that point can never receive a result.
      // This is the one settle site that covers a process exit nobody asked
      // for; `stopSession` covers the deliberate stop. Whichever runs first
      // empties the map, so the other publishes nothing.
      this.settleSessionEnd(record);
      // chat-host-images: however the iterator ended (a failure, a clean end,
      // a binding that died), this engine is gone and no session.exited may
      // follow, so its launch's temp folder goes now; the identity check
      // leaves a newer launch of the thread alone.
      removeLaunchedRoot(record.session.threadId, record.hostImageLaunch);
    }
    await this.finalizeUnexpectedEngineExit(record);
  }

  /**
   * The engine process exited. Without a stop that is a death: if the SDK's
   * stream is still open a moment later it never will end on its own, so it
   * is closed, which lets `consumeMessages` record the death.
   */
  private observeEngineExit(
    record: ClaudeSessionRecord,
    exit: ClaudeEngineExit,
  ): void {
    if (record.stopping || record.engineExit) return;
    record.engineExit = exit;
    record.stopWatchingEngineExit?.();
    this.endWorkloadNotices(record);
    // The stream already ended (stdout closed before the exit was seen):
    // nothing else will record this death.
    if (record.streamEnded) {
      void this.finalizeUnexpectedEngineExit(record);
      return;
    }
    const timer = setTimeout(() => {
      if (record.stopping || record.streamEnded) return;
      try {
        record.query.close();
      } catch {
        // Already closed: the stream is ending by itself.
      }
    }, this.options.engineExitStreamGraceMs ??
      CLAUDE_ENGINE_EXIT_STREAM_GRACE_MS);
    timer.unref?.();
  }

  /**
   * An engine that exited without a stop and whose stream ended without a
   * failure: record why the session ended, on the turn its work belongs to,
   * and end the session. A memory kill is reported as one, which hands the
   * conversation to the memory-exhaustion continuation; anything else reads
   * as the engine stopping unexpectedly. Before this, the session silently
   * stayed `ready` with no failure, exit or interrupted work recorded.
   *
   * A stream that failed first (its failure is already published, the
   * record kept with `status: 'error'`) still ends here once the exit is
   * observed: the session is closed and `session.exited` published, so the
   * conversation's next message goes to a new Session instead of this dead
   * record, which refuses every turn. Its failure is not published twice,
   * and it is not re-read as a memory kill: that hands the conversation to
   * an unattended continuation, which only a failure reported as one may.
   */
  private async finalizeUnexpectedEngineExit(
    record: ClaudeSessionRecord,
  ): Promise<void> {
    const exit = record.engineExit;
    if (!exit || record.stopping || record.engineExitFinalized) return;
    record.engineExitFinalized = true;
    const failureAlreadyPublished = record.engineFailurePublished === true;
    record.engineFailurePublished = true;
    const threadId = record.session.threadId;
    const outcome =
      exit.workloadOutcome && !failureAlreadyPublished
        ? await raceWithSignal(
            exit.workloadOutcome,
            AbortSignal.timeout(CLAUDE_ENGINE_EXIT_OUTCOME_WAIT_MS),
          ).catch(() => undefined)
        : undefined;
    if (record.stopping || this.sessions.get(threadId) !== record) return;
    const memoryExhausted = childWorkloadMemoryExhausted(outcome, exit.signal);
    const turnId = record.activeTurnId ?? record.lastDispatchedTurnId;
    const detail = claudeExitDetailWithStderr(
      exit.signal
        ? `Claude Code process terminated by signal ${exit.signal}`
        : `Claude Code process exited with code ${exit.code ?? 'unknown'}`,
      record.engineStderrTail?.(),
    );
    const createdAt = new Date().toISOString();
    if (!failureAlreadyPublished)
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId,
        createdAt,
        ...(turnId ? { turnId } : {}),
        method: 'runtime.error',
        ...providerFailure('engine_crashed'),
        severity: 'error',
        message:
          memoryExhausted && outcome
            ? claudeMemoryExhaustedMessage(outcome)
            : `Claude stopped unexpectedly: ${detail}`,
        code: memoryExhausted
          ? ENGINE_MEMORY_EXHAUSTED_CODE
          : 'claude-engine-exited',
        details: {
          ...(exit.signal ? { exitSignal: exit.signal } : {}),
          ...(outcome ? { workload: outcome } : {}),
        },
      } satisfies ProviderRuntimeErrorEvent);
    record.session.status = 'closed';
    this.sessions.delete(threadId);
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt,
      method: 'session.exited',
      sessionId: threadId,
      ...(exit.code !== null ? { exitCode: exit.code } : {}),
      reason: memoryExhausted
        ? 'memory-exhausted'
        : exit.code === 0
          ? 'completed'
          : 'process-exit',
    });
  }

  private async consumeMessagesInner(
    record: ClaudeSessionRecord,
  ): Promise<void> {
    try {
      for await (const message of record.query) {
        // Result markers suppress only the iterator rejection
        // immediately following the consumed result. If the iterator yields
        // another message instead, that proves there was no wrapper to
        // suppress and the marker must not leak into a later failure.
        record.interruptedResultObserved = false;
        record.terminalResultObserved = undefined;
        this.mapMessage(record, message);
        if (record.terminalResultObserved) record.promptQueue.close();
        if (
          record.requireNativeResumeIdentity &&
          record.terminalResultObserved === 'binding-dead'
        ) {
          record.query.close();
          return;
        }
      }
      record.interruptedResultObserved = false;
    } catch (error) {
      // Claude rethrows a structured `is_error` result after the mapper has
      // already consumed it. For a requested interruption that wrapper is not
      // a second terminal fact and must not become an unscoped runtime.error.
      if (record.interruptedResultObserved) {
        record.interruptedResultObserved = false;
        record.session.status = 'ready';
        return;
      }
      // archive#1827: once `mapMessage` has already published a structured
      // `runtime.error` for a failed `result` message
      // (`classifyClaudeResultOutcome`, `claude-adapter-events.ts`), the SDK
      // re-throws the SAME underlying failure a moment later as a generic
      // wrapped Error when the `claude` CLI process exits (its own
      // `lastErrorResultText` mechanism — see `claude-result-outcome.ts`'s
      // doc comment). Publishing a second raw-text `runtime.error` for that
      // one failure is exactly the "shown twice, then retried and shown
      // again" shape this ticket exists to fix — skip it here; the
      // structured event already told the caller everything this generic
      // catch would, and (unlike this catch) also carried the terminal
      // query-versus-binding classification.
      if (record.terminalResultObserved) {
        record.session.status =
          record.terminalResultObserved === 'binding-dead' ? 'dead' : 'error';
        record.engineFailurePublished = true;
        return;
      }
      // The engine died only when its process is seen gone: a stream can
      // fail (a malformed frame, a transport error) with `claude` alive.
      if (!record.stopping && record.engineProcess?.exited() === true)
        record.engineDied = true;
      // The SDK folds the engine's stderr into an exit error only for its
      // own spawn; Station's spawn kept the tail, so add it here.
      const detail = claudeExitDetailWithStderr(
        errorMessage(error),
        record.engineStderrTail?.(),
      );
      const message = record.session.model
        ? `Claude model "${record.session.model}" failed: ${detail}`
        : detail;
      const startupFailure = classifyEngineStartupFailure('claude', detail);
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: record.session.threadId,
        createdAt: new Date().toISOString(),
        method: 'runtime.error',
        ...providerFailure('provider_error'),
        severity: 'error',
        message,
        ...(startupFailure ? engineStartupFailureEvent(startupFailure) : {}),
      } satisfies ProviderRuntimeErrorEvent);
      record.session.status = 'error';
      record.engineFailurePublished = true;
      record.promptQueue.close();
      // #4266: the stream failed but `claude` may still run. This record
      // takes no more turns, and a successor would resume the same native
      // conversation in a second engine beside it, so the engine is stopped
      // now; its observed exit then ends the Session (`session.exited`).
      if (!record.stopping && record.engineProcess?.exited() === false)
        void this.stopEngineAfterStreamFailure(record);
    }
  }

  /**
   * Bounded: `terminate` signals, waits, then forces. If the exit is still
   * not observed, `engineEnded` keeps answering false, so orchestration
   * keeps the conversation from starting a second engine for it.
   */
  private async stopEngineAfterStreamFailure(
    record: ClaudeSessionRecord,
  ): Promise<void> {
    try {
      await record.engineProcess?.terminate();
    } catch {
      // Reported below by the exit that did not happen.
    }
    if (record.stopping || record.engineProcess?.exited() !== false) return;
    (this.options.logger ?? console).warn?.(
      'Claude engine process did not exit after its stream failed; the conversation will not start a new engine beside it',
      { threadId: record.session.threadId },
    );
  }

  private mapMessage(record: ClaudeSessionRecord, message: SDKMessage): void {
    if (
      isClaudeInitMessage(message) &&
      !record.nativeOwnershipClaimed &&
      record.nativeOwnershipBindingKey &&
      (!record.requireNativeResumeIdentity ||
        message.session_id === record.attemptedResumeCursor)
    ) {
      this.options.nativeSessionOwnership?.claim(
        nativeSessionIdentityKey(
          this.provider,
          record.nativeOwnershipBindingKey,
          message.session_id,
        ),
        record.session.threadId,
      );
      record.nativeOwnershipClaimed = true;
    }
    mapClaudeSdkMessage({
      provider: this.provider,
      record: record as ClaudeMessageState,
      message,
      publish: (event) => this.publish(event),
      logInfo: (message, details) =>
        (this.options.logger ?? console).info?.(message, details),
      interruptEngine: () => {
        void record.query.interrupt().catch(() => undefined);
      },
    });
  }

  private publish(incoming: CanonicalRuntimeEvent): void {
    const event = this.stampTurnOrigin(incoming);
    if (event.method === 'session.exited')
      this.options.revokeStationControlCallerToken?.(event.threadId);
    // chat-host-images: which launch this exit ends, taken now (see
    // `stampLaunchExit`).
    stampLaunchExit(event);
    this.events.push(event);
  }

  /**
   * #4057: an event that names the turn a stamped send opened carries that
   * send's invocation, as the other adapters' origin spread does. The
   * execution coordinator credits an event to a stamped turn only when it
   * names the invocation, so without it the turn's tool calls, content and
   * permission waits are invisible to the turn-stall watch. An event naming
   * another turn (a tool call that outlived its turn) or no turn is left as
   * it is, so it is never credited to the running send.
   */
  private stampTurnOrigin(event: CanonicalRuntimeEvent): CanonicalRuntimeEvent {
    if (event.invocationId !== undefined || event.turnId === undefined)
      return event;
    const record = this.sessions.get(event.threadId);
    const origin = record && claudeTurnOrigin(record, event.turnId);
    return origin ? { ...event, invocationId: origin.invocationId } : event;
  }

  private requireSession(threadId: string): ClaudeSessionRecord {
    const record = this.sessions.get(threadId);
    if (!record) {
      throw new Error(`Unknown Claude session: ${threadId}`);
    }
    return record;
  }

  /**
   * Resolves the app-home profile env for a fresh `startSession` call
   * (archive#896) — never for adoption, see `adoptSession`'s doc comment. A missing
   * resolver or opted-out legacy connection degrades to global config. A
   * selected credential-profile lookup fails closed so Station cannot commit
   * a candidate that was never applied.
   */
  private async resolveAppHomeEnv(
    credentialProfileRef?: string,
    expectedCredential?: ProviderSessionStartInput['expectedCredential'],
  ): Promise<ResolvedAppHome | undefined> {
    return resolveAppHomeEnvForStart(
      this.options.getAppHomeEnv,
      credentialProfileRef,
      expectedCredential,
      (error) => {
        (this.options.logger ?? console).warn?.(
          `Claude app-home profile lookup failed; continuing with the global Claude Code config: ${errorMessage(error)}`,
        );
      },
    );
  }

  /**
   * The Artifact tool's spawn env for this start. A failed setting read
   * starts the session with the tool off rather than blocking it: off is
   * the default, and the read asserts nothing about credentials.
   */
  private async resolveArtifactsEnv(): Promise<ClaudeArtifactsSpawnEnv> {
    try {
      return claudeArtifactsSpawnEnv(
        (await this.options.getArtifactsEnabled?.()) === true,
      );
    } catch (error) {
      (this.options.logger ?? console).warn?.(
        `Claude artifacts setting lookup failed; starting with the Artifact tool off: ${errorMessage(error)}`,
      );
      return claudeArtifactsSpawnEnv(false);
    }
  }

  /**
   * station#2072: resolves the per-connection env layer (see the option's
   * doc comment). Degrades to `undefined` with a warning on failure — this
   * layer asserts no credentials, so a routing-lookup failure must never
   * block a session start (the credential-profile branch of
   * `resolveAppHomeEnv` above stays the only fail-closed one).
   */
  private async resolveConnectionEnv(): Promise<
    Record<string, string> | undefined
  > {
    if (this.options.getConnectionLaunch)
      return (await this.options.getConnectionLaunch()).env;
    try {
      return await this.options.getConnectionEnv?.();
    } catch (error) {
      (this.options.logger ?? console).warn?.(
        `Claude connection env lookup failed; continuing with the unaugmented connection env: ${errorMessage(error)}`,
      );
      return undefined;
    }
  }

  /**
   * Station#1156: resolves the augmented spawn env (`{...process.env, PATH:
   * <login-shell + well-known-dir augmented PATH>}`, `augmentedSpawnEnv` in
   * cli-auth.ts — the SAME reviewed helper archive#1150 uses for Station's
   * own CLI-binary resolution/probing/ACP subprocess spawn) for both a
   * fresh `startSession` AND `adoptSession` — unlike the app-home env
   * above, PATH augmentation has no config-root concern that would make
   * adoption special, and an adopted session spawns MCP servers exactly
   * like a fresh one. `augmentedSpawnEnv` itself never throws (every
   * failure inside it — missing shell, timeout, non-zero exit — degrades
   * to `process.env.PATH` alone), but this wrapper still degrades to
   * `undefined` (today's byte-identical `buildOptions` behavior when no
   * app-home env is set either) on an unexpected failure, never blocking
   * session start.
   */
  private async resolveAugmentedSpawnEnv(): Promise<
    Record<string, string | undefined> | undefined
  > {
    try {
      return await augmentedSpawnEnv();
    } catch (error) {
      (this.options.logger ?? console).warn?.(
        `Claude login-PATH augmentation failed; continuing with the unaugmented process env: ${errorMessage(error)}`,
      );
      return undefined;
    }
  }

  /**
   * #1551: the installed Claude Code executable Station hands the Agent SDK
   * as `Options.pathToClaudeCodeExecutable`, or `null` for "use the copy
   * bundled inside the SDK package". This is the single derivation behind
   * BOTH spawn sites and the readiness sentence, so what Station reports and
   * what Station runs cannot drift apart.
   *
   * Degrades to `null` rather than throwing: a resolver failure must fall
   * back to the bundled CLI (today's behavior), never block session start.
   */
  private spawnableInstalledClaude(
    path: string,
    exact = false,
  ): SpawnableClaudeExecutable {
    if (
      exact &&
      (this.options.executablePlatform ?? process.platform) === 'win32' &&
      WINDOWS_LAUNCHER_SHIM_EXTENSIONS.has(
        nodePath.win32.extname(path).toLowerCase(),
      )
    )
      return { executable: null, refusal: 'unfollowable-launcher' };
    return resolveSpawnableClaudeExecutable(path, {
      ...(this.options.executablePlatform
        ? { platform: this.options.executablePlatform }
        : {}),
      ...(this.options.executableFileExists
        ? { fileExists: this.options.executableFileExists }
        : {}),
    });
  }

  private async resolveClaudeExecutable(config?: {
    binaryPath?: unknown;
  }): Promise<ClaudeExecutableResolution> {
    const program = resolveEngineProgram('claude', config);
    const find = this.options.findBinary ?? findCliBinaryAsync;
    if (program.source !== 'auto') {
      const found = program.command && (await find(program.command));
      const checked = found
        ? this.spawnableInstalledClaude(found, program.source === 'connection')
        : null;
      const spawnable = checked?.executable ?? null;
      // The file is there, but it is a launcher no spawn can run.
      const launcher =
        program.source === 'connection' &&
        checked?.refusal === 'unfollowable-launcher';
      const observed =
        program.source === 'connection' && spawnable
          ? await this.installedClaudeVersion(spawnable)
          : undefined;
      return {
        program,
        resolved: program.command,
        spawnable: observed?.kind === 'unreadable' ? null : spawnable,
        installedVersion:
          observed?.kind === 'version' ? observed.version : null,
        bundledVersion: null,
        launch: 'installed',
        reason:
          program.source === 'managed'
            ? 'managed-pin'
            : launcher
              ? 'connection-launcher'
              : 'connection-override',
      };
    }
    // Read before anything can fail, so every branch below — the catch
    // included — reports the bundled version it actually knows.
    let bundledVersion: string | null = null;
    try {
      bundledVersion = this.bundledClaudeVersion();
      // #4520: a pinned executable is the only one launched. When it cannot
      // be spawned, `spawnable` is null and the spawn refuses rather than
      // falling back to the bundled copy (`createClaudeEngineProcess`).
      const resolved = (await find(program.command)) ?? null;
      if (!resolved) {
        return {
          program,
          resolved: null,
          spawnable: null,
          installedVersion: null,
          bundledVersion,
          launch: 'bundled',
          reason: 'no-installed',
        };
      }
      const spawnable = this.spawnableInstalledClaude(resolved);
      if (!spawnable.executable) {
        // Deliberately no version probe: Station has already refused to run
        // this entry, and spawning the launcher it refused to spawn would be
        // measuring something it will never launch.
        return {
          program,
          resolved,
          spawnable: null,
          installedVersion: null,
          bundledVersion,
          launch: 'bundled',
          reason:
            spawnable.refusal === 'not-absolute'
              ? 'not-absolute'
              : 'unspawnable-launcher',
        };
      }
      const executable = spawnable.executable;
      const observed = await this.installedClaudeVersion(executable);
      const base = {
        program,
        resolved,
        spawnable: executable,
        installedVersion: observed.kind === 'version' ? observed.version : null,
        bundledVersion,
      };
      // #1551 risk 1: before this change every user ran the bundled CLI, so
      // adopting an installed CLI OLDER than the bundle would be a regression
      // introduced by the fix -- the SDK's control protocol is versioned with
      // the CLI. Newer or equal wins; older loses.
      //
      // The "cannot compare" cases are NOT the same observation. A probe that
      // never completed cleanly is also the only spawnability signal Station
      // has (the SDK spawns with the same no-shell mechanics), so it falls
      // back to the bundled copy; so does a clean probe that printed no
      // version, because nothing then shows the installed copy is not older
      // (review D1). Only a missing BUNDLED version leaves the installed CLI
      // in place -- Station's own manifest being unreadable must not
      // silently become a downgrade of a CLI that demonstrably runs.
      if (observed.kind === 'unreadable') {
        return {
          ...base,
          launch: 'bundled',
          reason: 'installed-version-unreadable',
        };
      }
      if (bundledVersion === null) {
        return { ...base, launch: 'installed', reason: 'bundled-unknown' };
      }
      if (observed.kind !== 'version') {
        return {
          ...base,
          launch: 'bundled',
          reason: 'installed-version-unparsed',
        };
      }
      const installedIsOlder =
        compareClaudeCodeVersions(observed.version, bundledVersion) < 0;
      return {
        ...base,
        launch: installedIsOlder ? 'bundled' : 'installed',
        reason: installedIsOlder ? 'installed-older' : 'installed-not-older',
      };
    } catch (error) {
      (this.options.logger ?? console).warn?.(
        `Claude executable resolution failed; continuing with the Claude Code CLI bundled with the Agent SDK: ${errorMessage(error)}`,
      );
      return {
        program,
        resolved: null,
        spawnable: null,
        installedVersion: null,
        bundledVersion,
        launch: 'bundled',
        reason: 'resolution-failed',
      };
    }
  }

  /** Bundled Claude Code version; injectable, otherwise the cached manifest read. */
  private bundledClaudeVersion(): string | null {
    return (this.options.readBundledVersion ?? bundledClaudeCodeVersion)();
  }

  /**
   * What ONE memoized `<executable> --version` probe observed.
   * `getPrerequisites` routes `buildCliRuntimePrerequisites`'s own version
   * probe through the same memo, keyed on the same executable (see
   * `versionProbe`), so readiness and the launch decision spawn the user's
   * launcher once rather than twice.
   *
   * A non-zero exit or a missing result is `unreadable`, NOT "version
   * unknown": the probe is also the only evidence that the binary the SDK
   * will spawn (with the same no-shell mechanics) can run at all.
   */
  private async installedClaudeVersion(
    executable: string,
  ): Promise<InstalledVersionObservation> {
    const result = await this.executableVersionProbe(
      executable,
      CLAUDE_VERSION_ARGS,
    );
    if (!result || result.code !== 0) return { kind: 'unreadable' };
    const version = parseClaudeCodeVersion(
      `${result.stdout}\n${result.stderr}`,
    );
    return version
      ? { kind: 'version', version }
      : { kind: 'ran-without-version' };
  }

  /**
   * The login probe for `detectClaudeAuthState`, or `undefined` when there is
   * nothing safe to ask: no spawnable installed CLI, or one not shown to be
   * new enough to have `auth status`. Station then keeps the file-only answer.
   * Asks the installed CLI under the connection env, so a `CLAUDE_CONFIG_DIR`
   * there is the dir it reports on. Answers are reused single-flight for
   * {@link CLAUDE_AUTH_STATUS_TTL_MS}, failures for the shorter
   * {@link CLAUDE_AUTH_STATUS_FAILURE_TTL_MS}.
   */
  private claudeAuthStatusProbe(
    executable: ClaudeExecutableResolution,
    connectionEnv: Record<string, string> | undefined,
  ): ClaudeAuthStatusProbe | undefined {
    const { spawnable, installedVersion } = executable;
    if (
      !spawnable ||
      !installedVersion ||
      compareClaudeCodeVersions(
        installedVersion,
        CLAUDE_AUTH_STATUS_MIN_VERSION,
      ) < 0
    ) {
      return undefined;
    }
    const [command, args] = spawnable.toLowerCase().endsWith('.js')
      ? [process.execPath, [spawnable, ...CLAUDE_AUTH_STATUS_ARGS]]
      : [spawnable, CLAUDE_AUTH_STATUS_ARGS];
    // Hashed: the env can carry secrets, which must not sit in a Map key.
    const key = crypto
      .createHash('sha256')
      .update(
        JSON.stringify([
          spawnable,
          process.env[CLAUDE_CONFIG_DIR_ENV_KEY] ?? null,
          Object.entries(connectionEnv ?? {}).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        ]),
      )
      .digest('hex');
    return () => {
      const now = Date.now();
      for (const [entryKey, entry] of this.authStatusProbes) {
        if (entry.expiresAt <= now) this.authStatusProbes.delete(entryKey);
      }
      const cached = this.authStatusProbes.get(key);
      if (cached) return cached.result;
      // #4515: every `claude auth status` run starts here.
      assertEngineAllowedByManagedPolicy('claude');
      const result = (this.options.runAuthStatusCommand ?? runCliCommand)(
        command,
        args,
        undefined,
        connectionEnv,
        {
          timeoutMs: CLAUDE_AUTH_STATUS_TIMEOUT_MS,
          maxBuffer: CLAUDE_AUTH_STATUS_MAX_BUFFER,
          killSignal: 'SIGKILL',
        },
      );
      // In flight, the entry is reused for the definitive window; once the
      // probe settles, the answer decides how much longer it lives.
      const entry = {
        expiresAt: now + CLAUDE_AUTH_STATUS_TTL_MS,
        result,
      };
      this.authStatusProbes.set(key, entry);
      const settle = (resolved: CliCommandResult | null) => {
        const ttl =
          parseClaudeAuthStatus(resolved) === 'unknown'
            ? CLAUDE_AUTH_STATUS_FAILURE_TTL_MS
            : CLAUDE_AUTH_STATUS_TTL_MS;
        entry.expiresAt = Date.now() + ttl;
      };
      result.then(settle, () => settle(null));
      return result;
    };
  }

  /**
   * Probe the executable Station will hand the SDK, the way the SDK spawns
   * it: a `.js` entry (the older npm package's `cli.js`, reached through a
   * followed Windows shim) runs as `node <entry>`, everything else directly.
   * Probing a `.js` file directly can never succeed, so that arm would
   * otherwise always read `unreadable` and fall back to the bundled copy
   * (review D3). One memo entry either way, shared by readiness and the
   * launch decision.
   */
  private executableVersionProbe(
    executable: string,
    args: string[],
  ): Promise<CliCommandResult | null> {
    return executable.toLowerCase().endsWith('.js')
      ? this.versionProbe(process.execPath, [executable, ...args])
      : this.versionProbe(executable, args);
  }

  /**
   * One in-flight probe per `command + args`, and only a COMPLETED, zero-exit
   * result is retained. The default `runCliCommand` never rejects — it catches
   * everything and answers with `{ code }` or `null` — so caching by promise
   * identity alone would pin a transient failure (a busy launcher, a cold mise
   * shim hitting the 10s timeout) for the life of the process. Dropping every
   * non-zero answer means the next caller re-probes; only success is durable.
   *
   * The caller's `AbortSignal` is deliberately NOT forwarded: the probe is
   * shared, so one caller abandoning readiness must not abort the observation
   * another caller is awaiting. The cost is that an aborted inspection leaves
   * the probe child running until `runCliCommand`'s own timeout (10s) retires
   * it — bounded, but not immediate.
   */
  private versionProbe(
    command: string,
    args: string[],
  ): Promise<CliCommandResult | null> {
    // #4515: every Claude version probe (executable resolution for a
    // session, readiness, boot priming) starts here, so an engine the
    // managed policy does not allow is refused before its program runs.
    assertEngineAllowedByManagedPolicy('claude');
    const key = `${command}\u0000${args.join('\u0000')}`;
    const cached = this.versionProbes.get(key);
    if (cached) return cached;
    const probe = (this.options.runCommand ?? runCliCommand)(
      command,
      args,
    ).then(
      (result) => {
        if (!result || result.code !== 0) this.versionProbes.delete(key);
        return result;
      },
      (error) => {
        this.versionProbes.delete(key);
        throw error;
      },
    );
    this.versionProbes.set(key, probe);
    return probe;
  }

  /**
   * Skills materialization (docs/design/connections-onboarding.md §5): runs
   * a best-effort stale SWEEP first — never this session's own
   * manifest/overlay (that would be a self-inflicted crash-safety false
   * positive), and never another session's that is still live or inside its
   * grace window. Then materializes skills into THIS session's own
   * per-session manifest (`.station-materialized.<threadId>.json`) —
   * concurrent sessions in the same `cwd` never share or contend for one
   * shared manifest. Never rejects — a materialization failure degrades to
   * "no materialized skills", not a blocked session start.
   *
   * archive#1174: when `cwdDefaulted` is true (no real project/user cwd —
   * see `ProviderSessionStartInput.cwdDefaulted`'s doc comment), skills are
   * materialized into a Station-owned per-session overlay directory instead
   * of the real (home-defaulted) `cwd` — see claude-skills-overlay.ts. The
   * caller (`startTrackedSession`/`buildOptions`) delivers that overlay to
   * the SDK via `additionalDirectories`, never by changing `Options.cwd`,
   * so the engine's real working directory is completely unaffected. A
   * session with a real project/user cwd (`cwdDefaulted` absent/false)
   * takes the exact pre-existing path, byte-for-byte.
   *
   * archive#895 wave A: `agent.skills` (including an authored empty array) wins
   * over the connection's `getProvideSkills` opt-in — see
   * ResolvedAgentDefinition's doc comment (authored-field-wins). Returns
   * the channel-delivery report to merge into `session.configured`
   * metadata (`report` absent only when there was truly nothing requested —
   * no authored agent skills and the connection never opted in) alongside
   * the overlay directory actually used, if any. Never silent otherwise: a
   * missing `cwd` or a failed connection-default lookup still returns a
   * report with every requested id undelivered — an absent `report` would
   * let an upstream resolution-stage-only report (see
   * session-agent-resolution.ts) look like a completed delivery.
   */
  private async prepareSkillsMaterialization(
    cwd: string | undefined,
    cwdDefaulted: boolean | undefined,
    threadId: string,
    agent?: ResolvedAgentDefinition,
  ): Promise<{
    report?: CapabilityDeliveryChannelReport;
    overlayDir?: string;
  }> {
    const logger = this.options.logger ?? console;

    const useOverlay = cwdDefaulted === true;
    const materializeCwd = useOverlay ? skillOverlayDirFor(threadId) : cwd;

    if (useOverlay) {
      await sweepStaleSkillOverlays({
        // Never sweep our own about-to-be-used overlay, nor any other
        // threadId this adapter still has a live in-memory session for.
        isLiveSessionId: (id) => id === threadId || this.sessions.has(id),
        logger,
      }).catch((error) => {
        logger.warn?.(
          `Claude skills overlay: stale-overlay sweep failed: ${errorMessage(error)}`,
        );
      });
    } else if (cwd) {
      await sweepStaleManifests({
        cwd,
        // Never sweep our own about-to-be-used manifest, nor any other
        // threadId this adapter still has a live in-memory session for.
        isLiveSessionId: (id) => id === threadId || this.sessions.has(id),
        globalConfigDirs: defaultClaudeGlobalConfigDirs(
          undefined,
          undefined,
          cwd,
        ),
        logger,
      }).catch((error) => {
        logger.warn?.(
          `Claude skills materialization: stale-manifest sweep failed for '${cwd}': ${errorMessage(error)}`,
        );
      });
    }

    const agentSkills = agent?.skills;
    let skillIds: string[];
    let resolveSkillDir: (id: string) => Promise<string | null>;
    let source: 'agent' | 'connection-default';
    if (agentSkills !== undefined) {
      skillIds = agentSkills.map((skill) => skill.id);
      resolveSkillDir = async (id) =>
        agentSkills.find((skill) => skill.id === id)?.dir ?? null;
      source = 'agent';
    } else if (this.options.getProvideSkills && this.options.resolveSkillDir) {
      source = 'connection-default';
      resolveSkillDir = this.options.resolveSkillDir;
      try {
        skillIds = (await this.options.getProvideSkills()) ?? [];
      } catch (error) {
        // archive#895 review MEDIUM: never-silent — a lookup failure degrades to
        // "no materialized skills" for the session, but that outcome is
        // still receipted (delivery-failed), not dropped.
        logger.warn?.(
          `Claude skills materialization failed${cwd ? ` for '${cwd}'` : ''}; continuing without materialized skills: ${errorMessage(error)}`,
        );
        const entry: CapabilityUndelivered = {
          capability: 'skills',
          reason: 'delivery-failed',
          detail: errorMessage(error),
        };
        agentCapabilityUndelivered.add(1, {
          provider: this.provider,
          capability: entry.capability,
          reason: entry.reason,
        });
        return {
          report: {
            source: 'connection-default',
            // The failed lookup never returned an id list — nothing more
            // specific to report as "requested".
            requested: [],
            delivered: [],
            undelivered: [entry],
          },
        };
      }
      // Preserve the exact pre-#895 no-op: an off-by-default connection
      // (nothing opted in) produces no report at all, not an empty one —
      // only an authored `agent.skills` makes an empty list authoritative.
      if (skillIds.length === 0) return {};
    } else {
      return {};
    }

    if (!useOverlay && !materializeCwd) {
      // archive#895 review MEDIUM: never-silent — there ARE requested skill ids
      // (agent-authored or a non-empty connection-default list), but there
      // is no session cwd to materialize into (and no cwdDefaulted signal
      // to route through the archive#1174 overlay instead). Receipt every
      // requested id as undelivered rather than silently dropping the whole
      // report (an absent report here would let a resolution-stage-only
      // report — set upstream by session-agent-resolution.ts for an
      // agent-authored capability — pass through session.configured looking
      // complete when channel delivery never even attempted).
      const undelivered: CapabilityUndelivered[] = skillIds.map((id) => ({
        capability: 'skills',
        id,
        reason: 'materialization-skipped',
        detail: 'no-session-cwd',
      }));
      for (const entry of undelivered) {
        agentCapabilityUndelivered.add(1, {
          provider: this.provider,
          capability: entry.capability,
          reason: entry.reason,
        });
      }
      return {
        report: { source, requested: skillIds, delivered: [], undelivered },
      };
    }

    const targetCwd = materializeCwd as string;
    try {
      const result = await materializeSkills({
        skillIds,
        cwd: targetCwd,
        sessionId: threadId,
        resolveSkillDir,
        globalConfigDirs: defaultClaudeGlobalConfigDirs(
          undefined,
          undefined,
          targetCwd,
        ),
        logger,
      });
      if (result.skipped.length > 0) {
        logger.warn?.(
          `Claude skills materialization: skipped ${result.skipped.length} opted-in skill(s) for '${targetCwd}'`,
          result.skipped,
        );
      }
      if (result.materialized.length > 0) {
        claudeSkillsMaterializedSessions.add(1, {
          skillCount: String(result.materialized.length),
          source,
        });
      }
      const undelivered = result.skipped.map(
        (skip): CapabilityUndelivered => ({
          capability: 'skills',
          id: skip.id,
          reason:
            skip.reason === 'not-found'
              ? 'not-found'
              : skip.reason === 'global-config-target'
                ? 'global-config-target-refused'
                : 'materialization-skipped',
          detail:
            skip.reason === 'not-found' ||
            skip.reason === 'global-config-target'
              ? undefined
              : skip.reason,
        }),
      );
      for (const entry of undelivered) {
        agentCapabilityUndelivered.add(1, {
          provider: this.provider,
          capability: entry.capability,
          reason: entry.reason,
        });
      }
      return {
        report: {
          source,
          requested: skillIds,
          delivered: result.materialized,
          undelivered,
        },
        overlayDir: useOverlay ? targetCwd : undefined,
      };
    } catch (error) {
      logger.warn?.(
        `Claude skills materialization failed for '${targetCwd}'; continuing without materialized skills: ${errorMessage(error)}`,
      );
      const entry: CapabilityUndelivered = {
        capability: 'skills',
        reason: 'delivery-failed',
        detail: errorMessage(error),
      };
      agentCapabilityUndelivered.add(1, {
        provider: this.provider,
        capability: entry.capability,
        reason: entry.reason,
      });
      return {
        report: {
          source,
          requested: skillIds,
          delivered: [],
          undelivered: [entry],
        },
        overlayDir: useOverlay ? targetCwd : undefined,
      };
    }
  }
}
