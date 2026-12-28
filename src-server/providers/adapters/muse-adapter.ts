import crypto from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { engineId } from '@kontourai/station-contracts/agent-identity';
import type { ConnectionQuotaResult } from '@kontourai/station-contracts/connection-quota';
import {
  EXTERNAL_ENGINE_DURABILITY,
  STEERING_ENGINE_DURABILITY,
} from '@kontourai/station-contracts/engine-capability-matrix';
import type {
  EngineCommandOutcome,
  EngineCommandRoute,
} from '@kontourai/station-contracts/engine-commands';
import {
  type ApprovalMode,
  ENGINE_APPROVAL_DECISIONS,
  ENGINE_SESSION_BINDING_DEAD_CODE,
  FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY,
  MUSE_HELD_TURN_UNFINISHED_CODE,
  MUSE_LINGERING_CHILD_REAPED_CODE,
  MUSE_SANDBOX_UNAVAILABLE_CODE,
  MUSE_SERVE_STOP_UNCONFIRMED_CODE,
  MUSE_SERVE_UNAVAILABLE_CODE,
  MUSE_TURN_IDLE_TIMEOUT_CODE,
  MUSE_TURN_SLOT_RELEASING_CODE,
  MUSE_TURN_TOTAL_TIMEOUT_CODE,
  readApprovalMode,
} from '@kontourai/station-contracts/provider';
import type {
  ProviderRuntimeEvent as CanonicalRuntimeEvent,
  EngineMcpServerStatus,
  ProviderRuntimeErrorEvent,
} from '@kontourai/station-contracts/runtime-events';
import {
  parseSessionGoalCommand,
  SESSION_GOAL_OBJECTIVE_MAX_CHARS,
  type SessionGoalCapability,
  type SessionGoalCommand,
  type SessionGoalControlResult,
  type SessionGoalRead,
} from '@kontourai/station-contracts/session-goal';
import type { Prerequisite } from '@kontourai/station-contracts/tool';
import { rmDirSyncRetrying } from '@kontourai/station-shared/fs-windows-compat';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import {
  ManagedApprovalCeilingStartRefusedError,
  managedCeilingRefuses,
} from '../../security/managed-approval-ceiling.js';
import {
  assertEngineAllowedByManagedPolicy,
  managedEngineLaunch,
  managedEnginePrerequisites,
} from '../../security/managed-engine-limits.js';
import {
  engineProgramForLaunch,
  engineProgramPrerequisite,
  resolveEngineProgram,
} from '../../services/connections/engine-program.js';
import { ensureEngineSpawnTmpDir } from '../../services/infra/engine-spawn-tmpdir.js';
import {
  endProcessTree,
  type ProcessTreeTermination,
  spawnOwnedChild,
  terminateProcessTree,
} from '../../services/infra/process-utils.js';
import {
  commitEngineLaunch,
  engineSessionTmpDir,
  sessionTempRoot,
  stampLaunchExit,
} from '../../services/infra/session-tmpdir.js';
import { withWorkloadSession } from '../../services/infra/workload-resources.js';
import {
  adapterSessionStartDuration,
  adapterTurnDuration,
  agentCapabilityUndelivered,
  providerOps,
} from '../../telemetry/metrics.js';
import { onExitAfterLastOutput } from '../../utils/child-last-output.js';
import { childProcessEnvironment } from '../../utils/child-process-environment.js';
import { errorMessage } from '../../utils/error-message.js';
import type { Logger } from '../../utils/logger.js';
import { createNdjsonLineSplitter } from '../../utils/ndjson-lines.js';
import type { BuiltinProviderAdapterMetadata } from '../adapter-shape.js';
import {
  type ProviderAdapterModelCatalog,
  type ProviderAdapterShape,
  type ProviderChildSteerResult,
  type ProviderNativeSessionIdentity,
  type ProviderSendTurnInput,
  type ProviderSession,
  type ProviderSessionStartInput,
  type ProviderTaskStopResult,
  ProviderTurnEndedError,
  type ProviderTurnStartResult,
  SendTurnRefusedError,
  SessionStartRefusedError,
  settledStartFailure,
} from '../adapter-shape.js';
import { type ResolvedAppHome } from '../app-home/app-home-profiles.js';
import { resolveAppHomeEnvForStart } from '../app-home/credential-profile-env.js';
import type { CliCommandResult } from '../auth/cli-auth.js';
import {
  buildCliRuntimePrerequisites,
  findCliBinary,
  resolveAugmentedPathSync,
  runReadinessProbe,
} from '../auth/cli-auth.js';
import {
  MUSE_API_KEY_ENV,
  MUSE_UNATTENDED_LAUNCHER_ENV,
  museCredentialPath,
  museCredentialState,
  withoutAmbientMuseApiKey,
} from '../auth/muse-auth.js';
import { cliInvocation } from '../auth/windows-cli-invocation.js';
import {
  providerFailure,
  providerFailureForCode,
} from '../provider-failure.js';
import {
  AsyncEventQueue,
  type AsyncEventStreamOptions,
} from '../sessions/async-event-queue.js';
import {
  decodeChatAttachments,
  rejectFileAttachments,
} from '../sessions/chat-attachments.js';
import { projectBoundedToolOutput } from '../tool-output-projection.js';
import {
  assertExecutionOverrideDelivery,
  mergeCapabilityDeliveryMetadata,
} from './capability-delivery-metadata.js';
import {
  adapterActionFor,
  engineCommandOutcomeText,
  readSlashCommandInvocation,
  type SlashCommandInvocation,
} from './engine-command-dispatch.js';
import {
  buildMuseExecArgs,
  museBackgroundTaskRowId,
  observeMuseToolTask,
  parseMuseLaunchedBackgroundTask,
  parseMuseLine,
  translateMuseRecord,
} from './muse-adapter-events.js';
import type {
  MuseActiveTurn,
  MuseProcessLike,
  MuseProviderMode,
  MuseSessionRecord,
  MuseSpawnResult,
} from './muse-adapter-types.js';
import {
  isMuseProviderMode,
  isMuseReasoningEffort,
  MUSE_MODEL_LAUNCH,
  MUSE_PROVIDER_MODES,
  MUSE_REASONING_EFFORTS,
  type MuseReasoningEffort,
} from './muse-adapter-types.js';
import {
  type MuseMcpListRunner,
  museMcpStatusFromList,
} from './muse-mcp-status.js';
import { museExecChildWorkNotReportedEvent } from './muse-serve-child-work.js';
import {
  type MuseDiscoveryDeps,
  museModelCatalog,
  museQuotaFailure,
  museQuotaResult,
  withMuseDiscoveryHost,
} from './muse-serve-discovery.js';
import type {
  MuseServeProcessLike,
  MuseServeSpawnResult,
} from './muse-serve-rpc.js';
import { museUuidV7 } from './muse-serve-rpc.js';
import {
  type MuseSchemaCommandRunner,
  type MuseServeSchemaCheck,
  MuseServeSchemaVerifier,
} from './muse-serve-schema.js';
import {
  MUSE_APPROVAL_DEADLINE_MS,
  MUSE_SERVE_APPROVAL_ACKNOWLEDGEMENT,
  MUSE_SERVE_HANDSHAKE_TIMEOUT_MS,
  MUSE_SERVE_INTERRUPT_SETTLE_MS,
  MUSE_SERVE_REQUEST_TIMEOUT_MS,
  MuseSandboxUnavailableError,
  type MuseServeHostPosture,
  MuseServeResumeRefusedError,
  type MuseServeSandboxReport,
  MuseServeSession,
  type MuseServeSessionMcpRequest,
  museSandboxLabel,
} from './muse-serve-session.js';
import {
  mintStationDefaultToolsServer,
  STATION_DEFAULT_TOOLS_SERVER_NAME,
  type StationDefaultToolsMcpOptions,
  type StationDefaultToolsRequest,
  stationDefaultToolsAbsent,
  stationDefaultToolsRequest,
} from './station-default-tools-mcp.js';
import { UNRESOLVED_TURN_TOOL_OUTPUT } from './unresolved-tool-output.js';

/**
 * Only `warn`/`info` are used, so the option is typed to exactly that slice —
 * a caller can pass a full `Logger` or a two-method stub, and neither this
 * adapter nor its tests can drift into `console.*`.
 */
type MuseAdapterLogger = Pick<Logger, 'warn' | 'info'>;

export interface MuseAdapterOptions {
  getConnectionLaunch?: () => Promise<{ binaryPath?: unknown }>;
  /**
   * Spawns one `muse exec --json` child. Injected by tests so no test in this
   * suite has to import `node:child_process` (the Vitest resource manifest
   * gate would then demand an explicit process-heavy classification).
   */
  processFactory?: (
    args: string[],
    cwd?: string,
    tmpDir?: string,
    /** The session's credential-profile home (`getAppHomeEnv`), when one applies. */
    envOverrides?: Record<string, string>,
    binaryPath?: unknown,
  ) => MuseSpawnResult;
  now?: () => Date;
  /**
   * #1942: the credential-profile (app-home) env for a session, from
   * `createCredentialProfileAppHomeEnvResolver({ engine: 'muse' })`:
   * `XDG_CONFIG_HOME` naming the profile, under which muse reads its
   * credential. `undefined` (or `{ profileRef: null }` with no env) keeps
   * the user's own Muse config. A selected profile that cannot be prepared
   * throws, and the session is refused rather than run on another account.
   * Applied to the session's serve host, every exec turn, the allowance
   * read (the connection's profile) and the model catalog (the active
   * profile), so each reads the account the connection runs on.
   */
  getAppHomeEnv?: (
    credentialProfileRef?: string | null,
    expectedCredential?: ProviderSessionStartInput['expectedCredential'],
  ) => Promise<ResolvedAppHome | undefined>;
  /**
   * #1942: the same env, resolved WITHOUT creating anything
   * (`createCredentialProfileAppHomeEnvPeek`), so readiness reports the
   * credential store a fresh session would read.
   */
  peekAppHomeEnv?: () => Promise<ResolvedAppHome | undefined>;
  /**
   * Reads the engine's own MCP servers at session start
   * (`muse-mcp-status.ts`), published as `engine-mcp.status`. Absent means
   * none is read: the Station runtime passes `runMuseMcpList`, and this
   * suite's adapters stay spawn-free.
   */
  listMcpServers?: MuseMcpListRunner;
  /** Mints the durable `--session-id` handed to every turn of a session. */
  newSessionId?: () => string;
  terminateProcess?: (processHandle: MuseProcessLike) => Promise<void>;
  logger?: MuseAdapterLogger;
  /** Injected so credential-presence detection is testable without touching a real home dir. */
  env?: NodeJS.ProcessEnv;
  /** Injected so credential-presence detection never needs a real file in tests. */
  credentialFileExists?: (path: string) => boolean;
  /**
   * Resolves the `muse` binary path for the readiness probe. Injected so the
   * credential-derivation tests exercise the INSTALLED branch on a host that
   * has no muse at all (CI): `buildCliRuntimePrerequisites` early-returns
   * `missing` before any derivation runs when the binary is absent.
   */
  findBinary?: (command: string) => string | null;
  /**
   * Runs the readiness probe. Injected so the same tests never spawn a real
   * process — this suite is deliberately spawn-free (see the resource
   * manifest gate in `scripts/vitest-resource-manifest.mjs`).
   */
  runCommand?: (
    command: string,
    args: string[],
    signal?: AbortSignal,
    /** {@link MUSE_UNATTENDED_LAUNCHER_ENV}, layered over Station's env. */
    envOverlay?: Record<string, string>,
  ) => Promise<CliCommandResult | null>;
  /**
   * Declared absolute per-turn budget in milliseconds (wall-clock from turn
   * start; activity never moves it). Absent means NO total budget: Station
   * does not end a live turn on a schedule of its own choosing. A declared
   * value outside (0, 24 h] also means no total budget, and is reported once
   * as a warning on the first turn. Never read from request/child/user
   * metadata — server-owned only.
   */
  turnTimeoutMs?: number;
  /**
   * Declared idle limit in milliseconds: a full window with no verified
   * protocol activity (non-empty streamed text, a newly started tool, or a
   * newly identified tool result) AND no tool in flight ends the turn.
   * Absent means NO idle bound: a silent turn is surfaced (the stall
   * watchdog's `progressSilence`) and the user decides whether to Stop it
   * (#2269). A declared value outside (0, 24 h] also means none, and is
   * reported once on the first turn. When declared it is also the window
   * after which a child still running after its turn settled is reaped.
   * Server-owned only.
   */
  turnIdleTimeoutMs?: number;
  /**
   * #2300: how long a send waits for a settled turn's child to exit before
   * refusing with the retryable `MUSE_TURN_SLOT_RELEASING_CODE`. Defaults to
   * {@link MUSE_SETTLED_CHILD_EXIT_WAIT_MS}; injected by tests.
   */
  settledChildExitWaitMs?: number;
  /**
   * #2452: drive sessions through `muse serve` (MSP), so tool approvals —
   * a workflow subagent's included — reach Station and workflow children
   * appear as child work. Absent means every session runs on `muse exec`,
   * byte-identical to before; the Station runtime opts in. Even when set, a
   * session falls back to `muse exec` (with a `muse-serve-unavailable`
   * warning) when the host cannot be used, and the `echo` e2e override
   * always runs exec (`--provider echo` is not honoured under serve).
   */
  serve?: MuseServeAdapterOptions;
  /**
   * #6067: mints the session credential for a chat's default Station tools,
   * held to the list given, for a `muse serve` host that granted
   * `sessionMcp` (`station-default-tools-mcp.ts`). Absent: no Muse session
   * gets Station tools. Never called for a `muse exec` session or a host
   * without the grant.
   */
  mintStationControlMcpAuth?: StationDefaultToolsMcpOptions['mintStationControlMcpAuth'];
  /** Revokes it: on stop, a failed start, and when the server is not attached. */
  revokeStationControlMcpAuth?: StationDefaultToolsMcpOptions['revokeStationControlMcpAuth'];
}

/** One start's default Station tools, from request to outcome. */
interface MuseStationToolsStart {
  request: StationDefaultToolsRequest | undefined;
  /** Why the default set was not delivered, when it was asked for. */
  undelivered: StationDefaultToolsRequest['undelivered'];
  /** A credential exists for this start and has not been revoked. */
  minted: boolean;
}

const MUSE_ENGINE_LABEL = 'Muse Code';
/** What `engine-mcp.status` says when a chat's Station tools are not attached. */
const MUSE_STATION_TOOLS_NOT_GRANTED =
  'This version of Muse Code does not take session MCP servers, so this chat has no Station tools. Update Muse Code, then start a new chat.';
const MUSE_STATION_TOOLS_EXEC =
  'This chat runs through `muse exec`, which takes no MCP servers, so it has no Station tools. Update Muse Code, then start a new chat.';
const MUSE_STATION_TOOLS_UNPREPARED =
  'Station could not prepare its tools for this chat. Start a new chat to try again.';
const MUSE_STATION_TOOLS_LOST =
  'Muse Code restarted without session MCP servers, so this chat lost its Station tools. Update Muse Code, then start a new chat.';

export interface MuseServeAdapterOptions {
  /** Spawns one `muse serve` host. Injected by tests (no real process). */
  spawnHost?: (
    posture: MuseServeHostPosture,
    cwd?: string,
    /** chat-host-images: the session's temp folder, the host's TMPDIR. */
    tmpDir?: string,
    /** #1942: the session's credential-profile home env, when one applies. */
    envOverrides?: Record<string, string>,
  ) => MuseServeSpawnResult;
  terminateHost?: (spawned: MuseServeSpawnResult) => Promise<unknown>;
  /** Station's bound on an unanswered approval (default 30 minutes). */
  approvalTimeoutMs?: number;
  /**
   * How long muse gets to act on a deadline decline before Station
   * escalates (default: the request timeout).
   */
  approvalEscalationMs?: number;
  /**
   * `XDG_DATA_HOME` for the host, for tests and isolated instances ONLY.
   * Production leaves it unset: a serve session uses the user's own muse
   * data home (memory, plugins, session index), exactly as `muse exec` does,
   * and `session/resume` only needs that home to be the same one each time.
   */
  dataHome?: string;
  handshakeTimeoutMs?: number;
  requestTimeoutMs?: number;
  interruptSettleMs?: number;
  newCommandId?: () => string;
  /**
   * Runs `muse --version` and `muse schema generate-json-schema` for the
   * structural check of a host whose schema fingerprint nobody verified
   * (`muse-serve-schema.ts`). Absent: such a host is refused, as before;
   * the Station runtime passes `runMuseSchemaCommand`.
   */
  schemaCommandRunner?: MuseSchemaCommandRunner;
  /** Bound on one schema check (default 15 s). */
  schemaCheckTimeoutMs?: number;
}

/**
 * #2269 (owner direction 2026-09-22: Station does not kill live work on its
 * own schedule). A live Muse turn has no Station-chosen bound. Two bounds
 * apply only when a server-owned caller DECLARES them, and no production
 * caller does (`station-runtime.ts` constructs this adapter with neither):
 *
 * - IDLE (`turnIdleTimeoutMs`, no default): a full window with no VERIFIED
 *   protocol activity (non-empty streamed text, a newly started tool, or a
 *   newly identified tool result) ends the turn — but never while a tool is
 *   in flight (a `tool.started` whose muse task has not finished, #2308) or
 *   background work the turn launched is pending (#2300): that is known
 *   in-progress work, not silence. Each verified activity reschedules the
 *   window, and the tool's task finishing (completed/failed/cancelled) or
 *   its result re-arms it. Its expiry is `MUSE_TURN_IDLE_TIMEOUT_CODE`. A
 *   30-minute default used to apply to every turn; it was the last timer
 *   that ended a live turn Station had not been asked to bound. A silent
 *   turn is now shown as silent (the stall watchdog's `progressSilence`,
 *   "No output for …" with a Stop button) and the user decides.
 * - TOTAL (`turnTimeoutMs`, no default): an absolute wall-clock ceiling from
 *   turn start. Its expiry is `MUSE_TURN_TOTAL_TIMEOUT_CODE`. A fixed 2 h
 *   default used to apply here and killed a healthy turn whose bash tool
 *   completed every ~5 minutes.
 *
 * A declared value outside (0, 24 h] is refused (no bound) and reported once,
 * never replaced by a bound nobody declared. No request/child/user metadata
 * can choose or extend either bound. Both are capped at 24 h (well inside
 * Node's setTimeout range).
 *
 * Separately, a child still running after its turn SETTLED is reaped one
 * window after the settle (#2328/#2300, {@link MUSE_LINGERING_CHILD_REAP_MS},
 * or the declared idle window). That bounds a process that outlived its
 * turn, not a live turn.
 */
export const MUSE_LINGERING_CHILD_REAP_MS = 30 * 60_000;
/** How long one successful `model/list` read is reused. */
const MUSE_MODEL_CATALOG_CACHE_MS = 60_000;
/** Bound on catalog rows kept from one `model/list`. */
const MUSE_MODEL_CATALOG_MAX_ENTRIES = 200;
export const MUSE_MAX_SUPERVISION_TIMEOUT_MS = 24 * 60 * 60_000;
/**
 * Resolution of the lingering-child reap window: a positive finite number
 * within the 24 h cap is honored; anything else (absent, zero, negative,
 * NaN, Infinity, above the cap) resolves to the given default — never to "no
 * bound", because a child that outlived its turn holds the session's slot.
 * Exported for unit tests. The declared turn bounds deliberately do not use
 * this: they have no default to fall back to (see
 * {@link resolveMuseTurnBudget}).
 */
export function resolveMuseSupervisionBound(
  value: number | undefined,
  defaultMs: number,
): number {
  if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MUSE_MAX_SUPERVISION_TIMEOUT_MS
  ) {
    return value;
  }
  return defaultMs;
}

/**
 * A declared turn bound (TOTAL or IDLE), or `undefined` for none. Absent -> none. A
 * declared value that is not a positive finite number within the 24 h cap
 * also resolves to none (reported as `invalid`), rather than to a substitute
 * budget nobody declared: the only choices for a malformed declaration are
 * inventing a budget or applying none, and inventing one is the failure this
 * policy exists to remove. The caller warns once so the misconfiguration is
 * visible.
 */
export function resolveMuseTurnBudget(value: number | undefined): {
  budgetMs: number | undefined;
  invalid: boolean;
} {
  if (value === undefined) return { budgetMs: undefined, invalid: false };
  if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MUSE_MAX_SUPERVISION_TIMEOUT_MS
  ) {
    return { budgetMs: value, invalid: false };
  }
  return { budgetMs: undefined, invalid: true };
}

/**
 * Terminal codes for an idle expiry and for a DECLARED absolute budget's
 * expiry. Defined in the provider contract so the UI reads the same values;
 * re-exported here for the adapter's existing importers.
 * `station-control-delegation.ts`'s budget reasons match these strings.
 */
export { MUSE_TURN_IDLE_TIMEOUT_CODE, MUSE_TURN_TOTAL_TIMEOUT_CODE };

// One JSON record, including a terminal record carrying the entire turn text.
export const MUSE_STDOUT_BUFFER_MAX_CHARS = 1_048_576;

/**
 * #2269: bound on remembered tool-result ids per turn (replay dedup for idle
 * rescheduling). A duplicate `tool_result` receipt must not extend the idle
 * window; the ids are remembered so a replay reads as a replay. The queue
 * evicts oldest-first past this cap — an evicted id replaying reads as new,
 * which only reschedules idle on what is still a protocol frame the child
 * actually emitted (and a declared total budget, if any, still bounds it).
 */
const MUSE_SEEN_TOOL_CALL_IDS_MAX = 500;

/**
 * Outputs for a call whose muse task reached `completed` / `failed` but
 * whose `tool_result` never arrived before the turn settled. The status
 * follows muse's reported phase; the sentence says the result is missing.
 */
export const MUSE_FINISHED_NO_RESULT_OUTPUT =
  'Muse reported the tool finished but sent no result.';
export const MUSE_FAILED_NO_RESULT_OUTPUT =
  'Muse reported the tool failed but sent no result.';

/** Output for a tool call muse cancelled before reporting a result. */
export const MUSE_CANCELLED_TOOL_OUTPUT =
  'Muse cancelled this tool call before it reported a result.';

/**
 * #2300: outputs for a background task's row (`muse-task:<taskId>`). The
 * first three follow the final phase muse itself reported for the task. The
 * last two are Station's: the turn was stopped (Stop kills the child's whole
 * process group, background work included), or it ended — the child exited,
 * or the turn closed for another reason — before muse reported the task's
 * fate, which is then unknown.
 */
/**
 * Commands a `muse serve` session runs as Station's own action rather than
 * as prompt text. `/compact` is MSP `session/compact` (muse's own `/compact`
 * gesture); live against Muse Code 1.4.18 it is refused `run_active` while a
 * turn runs and `compaction_unavailable` on a model without a summarizer
 * (`muse-serve-1.4.18-background-task-stop.jsonl`).
 */
const MUSE_SERVE_COMMANDS = [
  {
    name: 'compact',
    description:
      "Compact this session's conversation context (muse writes the summary).",
    passthrough: true,
    route: { kind: 'adapter-action', action: 'compact' },
  },
] as const satisfies ReadonlyArray<{
  name: string;
  description: string;
  passthrough: boolean;
  route: EngineCommandRoute;
}>;

/**
 * The resume cursor of a `muse serve` session: the durable muse session id,
 * re-attached on a fresh host with `session/resume`. An exec-fallback
 * session has none (exec turns are not resumed across Station restarts).
 */
interface MuseResumeCursor {
  museSessionId: string;
}

function readMuseResumeCursor(value: unknown): MuseResumeCursor | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const id = (value as Record<string, unknown>).museSessionId;
  return typeof id === 'string' && id.length > 0 && id.length <= 200
    ? { museSessionId: id }
    : undefined;
}

/**
 * What a serve session offers of muse's goal (MSP `goal/*`). Read, pause and
 * clear only: `goal/set` and `goal/resume` wake a goal turn at once on an
 * idle session (live 1.4.18: `goal/set` answered with the new turn's id and
 * that turn started), which would run work outside Station's turn
 * admission, the same reason Codex's goal resume is unsupported. Muse
 * reports no token budget, token use or elapsed time for a goal.
 */
const MUSE_GOAL_CAPABILITY: SessionGoalCapability = {
  implementation: 'engine',
  operations: ['read', 'pause', 'clear'],
  maxObjectiveChars: SESSION_GOAL_OBJECTIVE_MAX_CHARS,
  tokenBudget: 'unsupported',
  completion: 'implementation-reported',
  saveState: 'paused',
};

export const MUSE_BACKGROUND_TASK_COMPLETED_OUTPUT =
  'Muse reported this background task completed.';
const MUSE_BACKGROUND_TASK_FAILED_OUTPUT =
  'Muse reported this background task failed.';
const MUSE_BACKGROUND_TASK_CANCELLED_OUTPUT =
  'Muse cancelled this background task.';
export const MUSE_BACKGROUND_TASK_STOPPED_OUTPUT =
  "The turn was stopped before this background task reported a result. Muse's process exited after Station signalled its process group; that the task itself ended with it was not separately confirmed.";
export const MUSE_BACKGROUND_TASK_STOP_UNCONFIRMED_OUTPUT =
  "The turn was stopped before this background task reported a result. Station could not confirm that Muse's process stopped, so the task may still be running.";
export const MUSE_BACKGROUND_TASK_UNRESOLVED_OUTPUT =
  'The Muse turn ended before this background task reported a result, so whether it finished is unknown.';

/**
 * #2300: bound on background tasks tracked per turn. An announcement past it
 * is not tracked (logged once), so it neither opens a row nor holds the turn —
 * the turn then behaves for that task exactly as it did before #2300.
 */
export const MUSE_PENDING_BACKGROUND_TASKS_MAX = 64;

/**
 * #2300: how long a send waits for the PREVIOUS turn's child to
 * exit when that turn has already ended. The server frees a turn at its
 * `turn.completed`, but the child can still take a moment to exit (~160 ms
 * observed after muse's follow-up run), and until it does it owns the
 * session's `--session-id`. Past this wait the send is refused with the
 * retryable `MUSE_TURN_SLOT_RELEASING_CODE`.
 */
const MUSE_SETTLED_CHILD_EXIT_WAIT_MS = 5_000;

/**
 * A send refused because the previous turn's child had not yet exited (see
 * {@link MUSE_SETTLED_CHILD_EXIT_WAIT_MS}). A refusal to act, and retryable:
 * the same send succeeds once that process is gone.
 *
 * A `SendTurnRefusedError` because it IS a pre-effect refusal — nothing was
 * spawned — and that type is what makes the orchestration layer retire the
 * dispatch cleanly and rethrow it. Any other error thrown from `sendTurn` is
 * converted to `foreground_message_indeterminate` (the turn MAY have
 * started), which is what the plain "already has an active turn" error
 * became before #2300 (and, for a still-running occupant, until #2415).
 */
export class MuseTurnSlotReleasingError extends SendTurnRefusedError {
  readonly code = MUSE_TURN_SLOT_RELEASING_CODE;
  /**
   * Kept off the message: a client queue shows the refusal text to the user
   * verbatim, and a thread id there is noise. `sendTurn` logs it.
   */
  constructor(readonly threadId: string) {
    super(
      "Muse is still closing the previous turn's process; try again in a moment.",
      'busy',
    );
    this.name = 'MuseTurnSlotReleasingError';
  }
}

/**
 * `muse exec` (the serve fallback) runs `--approval-mode never` and relies
 * on muse's sandbox, which this machine's serve host said it cannot
 * enforce. A pre-effect refusal: nothing was spawned.
 */
class MuseExecSandboxUnavailableError extends SendTurnRefusedError {
  constructor(readonly reason: string | undefined) {
    super(
      `Muse cannot enforce its sandbox on this machine${
        reason ? ` (${reason})` : ''
      }, and \`muse serve\` is unavailable, so its fallback, \`muse exec\`, would run every command uncontained without asking. Choose Full access if that is intended.`,
      'permission_denied',
    );
    this.name = 'MuseExecSandboxUnavailableError';
  }
}

/**
 * Human form of a Station-owned duration, for user-facing warnings. Exact:
 * whole hours or whole minutes when the value is one, otherwise seconds
 * (fractional when needed) — a 90 s limit reads "90 seconds", never a
 * rounded "2 minutes".
 */
export function formatMuseDuration(ms: number): string {
  const unit = (value: number, name: string) =>
    `${value} ${name}${value === 1 ? '' : 's'}`;
  if (ms > 0 && ms % 3_600_000 === 0) return unit(ms / 3_600_000, 'hour');
  if (ms > 0 && ms % 60_000 === 0) return unit(ms / 60_000, 'minute');
  return unit(ms / 1_000, 'second');
}

// #1942: the credential-store read moved to `auth/muse-auth.ts`, beside the
// Claude and Codex ones, so the app-home route reads it without this file.
export { museCredentialPath, museCredentialState };

/**
 * Names the startup provider a CONTAINED run may put on `muse exec`.
 *
 * Station has never passed `--provider`, so muse's own default (`meta`) has
 * always applied — which makes a muse turn cost a real Meta key and a network
 * round trip, and is why no journey has ever run one. muse ships an `echo`
 * provider precisely for this: a byte-compatible event envelope produced from
 * the prompt alone, no key, no network, deterministic reply (live-verified
 * against Muse Code 1.0.1-R1848.1).
 *
 * The variable NAMES the request; it does not authorize it. Authorization is
 * the conjunction in {@link museProviderOverrideContained} — see that
 * function for why the name alone cannot be trusted.
 */
export const MUSE_PROVIDER_OVERRIDE_ENV = 'STATION_E2E_MUSE_PROVIDER';

/** Bound on the refused value echoed back in the first turn's warning. */
export const MUSE_REFUSED_VALUE_MAX_CHARS = 120;

/**
 * The runner-owned instance namespace for the one suite that asks for this.
 *
 * CROSS-FILE COUPLE — this pattern must match `scripts/run-e2e-suite.mjs`'s
 * `e2e-${suite}-${Date.now()}-${base36}` minting; change both together. It is
 * a transcription of a shape produced in another file, with no shared constant
 * and nothing that fails if the two drift, so it is pinned by comment at both
 * ends the way a wire format would be. `resource-posture.ts`'s
 * `STARTER_CLEAN_INSTALL_INSTANCE` transcribes the same minting for its own
 * suite and carries the same coupling.
 *
 * Drift is silent in the SAFE direction — a mismatch makes the override inert
 * and reds `agents-new-muse-echo-turn.spec.ts` rather than widening anything —
 * but it reds it as a mystery, so the pointer is worth more than the guard.
 */
const MUSE_E2E_SMOKE_LIVE_INSTANCE = /^e2e-smoke-live-[a-z0-9]+-[a-z0-9]+$/;

/**
 * Whether this process is the disposable E2E runtime the override is for.
 *
 * Uses the same temp-home plus instance-namespace authorization pattern as
 * other isolated E2E seams: keep one journey deterministic without weakening
 * a persistent home, so "the explicit E2E value alone has no effect".
 *
 * What the conjunction buys, precisely, and what it does not:
 *
 * On a CLI-SPAWNED server both markers are spawn-owned.
 * `packages/cli/src/commands/lifecycle.ts` builds the child env by spreading
 * `process.env` and then OVERWRITING `STATION_HOME_SOURCE` (from its own
 * resolved flag decision) and `STATION_INSTANCE_ID` (from the runner-owned
 * instance name), so neither can be forged from a `.env` — which matters
 * because `src-server/index.ts` imports `dotenv/config`, and a `.env` file in
 * the server's cwd is otherwise enough to put ANY variable into `process.env`.
 * That is the case this gate is for, and there the name alone is inert.
 *
 * On a DIRECTLY-LAUNCHED server (`npm run dev:server`, or the built
 * `dist-server/command-station.js` entry run by hand — both load dotenv before
 * anything else) there is no attestation at all: nothing
 * server-side produces or cross-checks either marker, so a `.env` can set all
 * three variables and the override applies. This gate accepts that residual
 * rather than closing it — exactly as `resource-posture.ts` does with the same
 * two markers. The line drawn is "a production server started the normal way
 * cannot be flipped by a file", not "these markers are unforgeable".
 */
function museProviderOverrideContained(env: NodeJS.ProcessEnv): boolean {
  return (
    env.STATION_HOME_SOURCE === '--temp-home' &&
    MUSE_E2E_SMOKE_LIVE_INSTANCE.test(env.STATION_INSTANCE_ID ?? '')
  );
}

/** Why a named override did not become argv. */
interface MuseProviderOverrideRefusal {
  /**
   * `uncontained-environment` — the runtime is not the disposable E2E one, so
   * the variable has no effect here whatever it says.
   * `not-a-provider-mode` — contained, but the value is not one muse accepts.
   */
  reason: 'uncontained-environment' | 'not-a-provider-mode';
  value: string;
}

/**
 * Resolves the override, or refuses it with the state that refused it.
 *
 * Unset (or whitespace) means UNSET and is silent: the caller emits no
 * `--provider` at all and the invocation is byte-identical to the one Station
 * has always built.
 *
 * Containment is checked BEFORE the vocabulary, because on an uncontained
 * runtime the value is beside the point — even a perfectly spelled `echo` has
 * no effect there, and reporting "not a provider mode" would name the wrong
 * problem. A value outside {@link MUSE_PROVIDER_MODES} is then refused rather
 * than forwarded: it would be spliced straight into the engine's option
 * surface, so `--workspace`, `-w /etc` or `--yolo` sitting in a misconfigured
 * environment would be an argv injection into state-mutating flags. Both
 * refusals fall back to the pre-existing default rather than throwing, so one
 * environment variable cannot take the runtime down at construction.
 */
export function resolveMuseProviderOverride(
  env: NodeJS.ProcessEnv,
  onRefused?: (refusal: MuseProviderOverrideRefusal) => void,
): MuseProviderMode | undefined {
  const raw = env[MUSE_PROVIDER_OVERRIDE_ENV]?.trim();
  if (!raw) return undefined;
  if (!museProviderOverrideContained(env)) {
    onRefused?.({ reason: 'uncontained-environment', value: raw });
    return undefined;
  }
  if (!isMuseProviderMode(raw)) {
    onRefused?.({ reason: 'not-a-provider-mode', value: raw });
    return undefined;
  }
  return raw;
}

/**
 * Cap on the stderr tail retained per turn. The tail is never published on its
 * own — it is appended to the `runtime.error` a failed turn publishes, which
 * is the only diagnosis a user gets for (say) an expired key.
 */
const MUSE_STDERR_TAIL_MAX_CHARS = 400;

/**
 * Cap on the accumulated/reported turn text folded into a failed turn's
 * `runtime.error.message` (archive#3450). Sized the same order as
 * `MUSE_STDERR_TAIL_MAX_CHARS` so the two DETAILS this file appends —
 * `outputTextDetail` (this bound) and `stderrDetail` — total <= 900 chars
 * and can never together blow `runtime-auth-health-monitor.ts`'s
 * `MAX_RUNTIME_MESSAGE_LENGTH` (4096) on their own.
 *
 * The two halves reach that bound differently, and only one of them makes it
 * literal. `outputTextDetail` scrubs BEFORE it truncates, so 500 is its real
 * ceiling — `redactSecrets` can LENGTHEN a string (`Bearer x` ->
 * `Bearer [REDACTED]`), and bounding after it is what pins the number.
 * `stderrDetail` cannot do the same: `handleStderr` already slices the raw
 * text to `MUSE_STDERR_TAIL_MAX_CHARS` at accumulation time, so it redacts a
 * pre-truncated buffer and its 400 can expand. Both remain far under 4096
 * even at redaction's worst expansion ratio, so the safety conclusion holds
 * either way — but only the first bound is exact.
 *
 * This bounds only those two appended details. It does NOT bound the
 * `outcome.error.message` PREFIX they are appended to — that prefix was once
 * unbounded at the `muse-terminal-not-completed` call site (archive#3450;
 * `effect.terminal`/`effect.reason` interpolated verbatim), which
 * `MUSE_TERMINAL_FIELD_MAX_CHARS` bounds separately, below.
 */
const MUSE_OUTPUT_TEXT_DETAIL_MAX_CHARS = 500;

/**
 * Cap on `effect.terminal`/`effect.reason` when interpolated into
 * `muse-terminal-not-completed`'s `runtime.error.message` prefix
 * (archive#3450). Both come from `extractString`
 * (`muse-adapter-events.ts:17-19`), a bare `typeof value === 'string'` with
 * no length cap of its own — so either field can carry up to
 * `MUSE_STDOUT_BUFFER_MAX_CHARS` (1,048,576) chars of child-controlled JSONL.
 * Unbounded, an oversized `reason` would blow `MAX_RUNTIME_MESSAGE_LENGTH`
 * through the message PREFIX rather than through `outputTextDetail`/
 * `stderrDetail` (which `MUSE_OUTPUT_TEXT_DETAIL_MAX_CHARS`/
 * `MUSE_STDERR_TAIL_MAX_CHARS` already bound) — the same
 * `RuntimeAuthHealthEventDiagnostic` throw archive#3450 exists to remove,
 * reached by a route the discriminated union does not touch.
 */
const MUSE_TERMINAL_FIELD_MAX_CHARS = 200;

/**
 * The terminal outcome `settleTurn` publishes exactly one event for.
 *
 * A discriminated union rather than one object with optional `aborted`/
 * `error` flags (archive#3450): the old shape let a caller pass both
 * `aborted: true` and `error`, which nothing checked — the union makes
 * "exactly one of aborted/error/completed" a compile-time property of every
 * call site instead of a comment asserting it holds.
 */
type MuseTurnSettleOutcome =
  | {
      kind: 'aborted';
      abortReason: string;
      /**
       * #2300: whether the child is known to have stopped. Only then may a
       * pending background row say its process exited.
       */
      terminationConfirmed: boolean;
    }
  | {
      kind: 'error';
      error: { message: string; code: string };
      /**
       * True for a Station-owned deadline. The deadline, not anything muse
       * wrote, is why the turn ended, and muse writes unrelated warnings to
       * stderr on every run (workspace banner, rules-file truncation), so
       * appending the stderr tail would present those as the cause.
       */
      omitStderr?: boolean;
      /**
       * Turn text muse had produced or reported before the failure. Never
       * published as `turn.completed.outputText` (this outcome never
       * publishes `turn.completed`) — folded, bounded, into
       * `runtime.error.message` by `outputTextDetail` instead, so it is not
       * silently dropped when it is the only carrier of the text (e.g. no
       * deltas streamed and `run_terminal.text` never reached anywhere
       * else).
       */
      outputText?: string;
    }
  | {
      kind: 'completed';
      finishReason: 'stop' | 'cancelled' | 'other';
      outputText?: string;
    };

/**
 * #4520: one muse launch (`muse exec` or `muse serve`) with the managed
 * policy's pinned binary, arguments and environment merged in. Pinned
 * arguments follow Station's own, so the subcommand stays first.
 */
function museLaunch(
  args: readonly string[],
  envOverrides: NodeJS.ProcessEnv,
  binaryPath?: unknown,
) {
  // #4515: `muse exec` and `muse serve` both start here, so an engine the
  // managed policy does not allow is refused before anything is resolved.
  assertEngineAllowedByManagedPolicy('muse');
  const launch = managedEngineLaunch(
    'muse',
    {
      command: engineProgramForLaunch(
        resolveEngineProgram('muse', { binaryPath }),
        findCliBinary,
      ),
      args,
      env: {
        ...process.env,
        PATH: resolveAugmentedPathSync(),
        ...envOverrides,
      } as Record<string, string | undefined>,
    },
    'station',
  );
  return { ...launch, ...cliInvocation(launch.command, launch.args) };
}

/**
 * `modelOptions.effort` as a Muse tier, or `undefined` when none was asked
 * for. A value muse has no tier for is refused before anything reaches the
 * engine (`input_unsupported`), never coerced to a nearby tier and never
 * dropped while the turn runs as if it had applied.
 */
function readMuseReasoningEffort(
  modelOptions: Record<string, unknown> | undefined,
): MuseReasoningEffort | undefined {
  const value = modelOptions?.effort;
  if (value === undefined || value === null) return undefined;
  if (isMuseReasoningEffort(value)) return value;
  throw new SendTurnRefusedError(
    `Muse Code has no reasoning effort ${JSON.stringify(
      typeof value === 'string'
        ? value.slice(0, MUSE_REFUSED_VALUE_MAX_CHARS)
        : value,
    )}. It offers: ${MUSE_REASONING_EFFORTS.join(', ')}.`,
    'input_unsupported',
  );
}

/**
 * A muse child's final environment. #1942: under a credential profile (an
 * `XDG_CONFIG_HOME` override), the ambient `META_API_KEY` is removed, so the
 * run signs in as the profile and never bills the key's account.
 */
function museChildEnv(
  launchEnv: Record<string, string | undefined>,
  tmpDir: string | undefined,
  profileEnv: Record<string, string> | undefined,
): NodeJS.ProcessEnv {
  const env = childProcessEnvironment({
    ...launchEnv,
    TMPDIR: tmpDir ?? ensureEngineSpawnTmpDir(),
  });
  return museProfileOmitsApiKey(profileEnv)
    ? withoutAmbientMuseApiKey(env)
    : env;
}

/** #1942: whether a muse run under `profileEnv` must drop the ambient key. */
function museProfileOmitsApiKey(
  profileEnv: Record<string, string> | undefined,
): boolean {
  return profileEnv?.XDG_CONFIG_HOME !== undefined;
}

/** Exported for the #4520 spawn-level test; the adapter is its caller. */
export function createMuseProcess(
  args: string[],
  cwd?: string,
  /** A session's own Station-owned TMPDIR (`session-tmpdir.ts`). */
  tmpDir?: string,
  /** #1942: the session's credential-profile home env. */
  envOverrides?: Record<string, string>,
  binaryPath?: unknown,
): MuseSpawnResult {
  // #4520: a managed policy's pinned launch fields (`managedEngineLaunch`).
  const launch = museLaunch(args, { ...envOverrides }, binaryPath);
  // Mirrors the Codex spawn recipe (windowsHide + detached + piped stdio +
  // a Station-owned TMPDIR), routed through `spawnOwnedChild` so a per-turn
  // spawner's children are registered and reapable if Station dies without
  // running cleanup — a per-turn process leaks worse than a per-session one.
  const { proc, release } = spawnOwnedChild(launch.command, [...launch.args], {
    cwd,
    // #2663: the PATH `muse` was resolved from, so a launcher script found
    // off the service PATH can find its interpreter (see spawnCodexProcess).
    env: museChildEnv(launch.env, tmpDir, envOverrides),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return { process: proc as unknown as MuseProcessLike, release };
}

/**
 * Environment the host gets beyond Station's usual child environment. Only
 * an explicit `dataHome` (tests, isolated instances) moves muse's data home;
 * production passes none, so the user's own is used.
 */
export function museServeEnvOverrides(dataHome?: string): NodeJS.ProcessEnv {
  return dataHome ? { XDG_DATA_HOME: dataHome } : {};
}

/** `muse serve` argv for a host posture. The sandbox is on unless disabled. */
export function buildMuseServeArgs(posture: MuseServeHostPosture): string[] {
  return ['serve', ...(posture.disableSandbox ? ['--disable-sandbox'] : [])];
}

/** Exported for the #4520 spawn-level test; the adapter is its caller. */
export function createMuseServeHost(
  posture: MuseServeHostPosture,
  cwd?: string,
  dataHome?: string,
  tmpDir?: string,
  /** #1942: the session's credential-profile home env. */
  envOverrides?: Record<string, string>,
  sessionId?: string,
  binaryPath?: unknown,
): MuseServeSpawnResult {
  const launch = museLaunch(
    buildMuseServeArgs(posture),
    {
      ...envOverrides,
      ...museServeEnvOverrides(dataHome),
    },
    binaryPath,
  );
  if (dataHome) mkdirSync(dataHome, { recursive: true });
  const env = museChildEnv(launch.env, tmpDir, envOverrides);
  const { proc, release } = spawnOwnedChild(launch.command, [...launch.args], {
    cwd,
    env: withWorkloadSession(env, sessionId),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return { process: proc as unknown as MuseServeProcessLike, release };
}

/**
 * Ends a host: stdin is already closed (the host exits on EOF and flushes its
 * durable log), so give it a moment to leave on its own, then take the
 * process group down.
 */
async function terminateMuseServeHost(
  spawned: MuseServeSpawnResult,
): Promise<ProcessTreeTermination> {
  const processHandle = spawned.process;
  if (processHandle.exitCode === null && processHandle.signalCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 2_000);
      processHandle.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  return endProcessTree(processHandle, {
    graceMs: 500,
    killConfirmMs: 1_000,
    processGroup: true,
  });
}

async function terminateMuseProcess(
  processHandle: MuseProcessLike,
): Promise<void> {
  await terminateProcessTree(processHandle, {
    graceMs: 100,
    killConfirmMs: 1_000,
    processGroup: true,
  });
}

/**
 * Muse Code adapter.
 *
 * Architecture note — this is the repo's first PER-TURN external engine.
 * `muse exec --json` runs ONE prompt, streams JSONL on stdout, and exits;
 * continuity across turns comes from reusing `--session-id`, which two live
 * `muse exec` runs were proven to share context through. So:
 *
 * - `startSession` spawns nothing. It mints the durable muse session id and
 *   publishes `session.started` + `session.configured`.
 * - `sendTurn` spawns the turn's child and tears it down when the turn ends.
 * - A child exit is a NORMAL per-turn event and must never publish
 *   `session.exited`; only `stopSession` does that.
 *
 * #2300 — `run_terminal` does not always end the turn. Muse's `workflow`
 * tool launches work in the background and returns
 * `{"status":"launched","taskId":…}` at once; the run then reaches its
 * `run_terminal`, but `muse exec` does NOT exit. It waits for the task,
 * reports the task's `task_lifecycle` completion, submits an automatic
 * follow-up run (`command_accepted` from `muse-runtime-background-terminal`)
 * that reports the result, and exits after that run's own `run_terminal`
 * (live-measured on muse 1.3.0-R3401.1; the capture is
 * `__tests__/fixtures/muse-1.3-background-workflow-turn.jsonl`). Owner
 * decision on #2300: Station HOLDS the turn open across that.
 *
 * - A launch announces a background task: its row is opened as
 *   `tool.started` with `toolCallId: muse-task:<taskId>` and settled by the
 *   task's final `task_lifecycle` phase. That id scheme is persisted in the
 *   event log, so it is a deliberate one-way choice: the prefix keeps the row
 *   distinct from the launching call's own row (`tool:<call_id>`, completed
 *   when the launch returned) and from any real muse `call_id`.
 * - A COMPLETED `run_terminal` while the turn is still owed a background
 *   report (below) does not settle. The follow-up run is published on the SAME turn — its
 *   text as a new item, joined to earlier text by a paragraph break, its
 *   tools as ordinary rows — and `turn.completed` fires once, at the last
 *   run's terminal, with the composed text. No second `turn.started` is
 *   ever minted (#2324 owns provider-triggered turns).
 * - The hold lasts until every announced task has settled AND a follow-up
 *   run has reported it. Muse delivers each settled task's result in a
 *   follow-up run; the follow-up is recognised by its `command_accepted`
 *   (client id `muse-runtime-background-terminal`), and its terminal releases
 *   the tasks it reported. If muse stops stamping that id, nothing releases
 *   the hold early: the follow-up text still lands on the turn, and the
 *   turn closes when the child exits.
 * - UNVERIFIED muse invariant: that muse also submits a follow-up for a task
 *   that settles BEFORE the run that launched it ends. The only live
 *   capture settles the task after run 1's terminal. The hold for such a
 *   task therefore still delivers a follow-up that does come, but if muse
 *   instead exits cleanly (code 0, no signal) with no task still pending
 *   and no follow-up started, the turn closes exactly as it did before
 *   #2300: `turn.completed`, `stop`, the text so far, and no warning. A
 *   non-zero or signal exit, or one with a task still pending, gets the
 *   warning below.
 * - Neither the idle deadline nor any other Station-chosen bound applies
 *   while a task is pending or the turn is held: it runs until muse finishes
 *   or someone presses Stop, which kills the child's process group and
 *   closes pending rows cancelled. A held turn with no user to press Stop —
 *   a delegated or Station-initiated turn — therefore runs until muse
 *   finishes it. (A budget a server-owned caller DECLARES via
 *   `turnTimeoutMs` still applies; no production caller declares one.)
 * - A held turn that ends any other way — a follow-up terminal that is not
 *   `completed`, the child exiting first, or a declared budget — closes its
 *   pending rows as unresolved, publishes a `runtime.warning`
 *   (`muse-held-turn-unfinished`, carrying the terminal and reason, or the
 *   exit code) and closes the turn with `turn.completed` (`finishReason`
 *   from the terminal, or `other`). Never `runtime.error`: that marks the
 *   session failed and offers "Send again", which would re-launch the
 *   workflow run 1 already started.
 * - The background row is named `<tool>_background` (e.g.
 *   `workflow_background`), not the launching tool's own name: it is not a
 *   second call of that tool, and per-name tool counts must not read it as
 *   one.
 * - Turns that launch nothing are unchanged, down to their timing.
 */
export class MuseAdapter implements ProviderAdapterShape {
  readonly provider = 'muse' as const;
  readonly metadata: BuiltinProviderAdapterMetadata;
  private static readonly baseMetadata = {
    approvalDecisions: ENGINE_APPROVAL_DECISIONS.muse,
    displayName: 'Muse Code',
    durability: EXTERNAL_ENGINE_DURABILITY,
    // `resume` is declared per instance (constructor): only a serve adapter
    // resumes. `muse serve` has `session/fork` (live 1.4.18: a new session
    // with `forkedFrom`), but Station's conversation fork is replay-only and
    // no route activates a native fork, so none is claimed. `rewind` is
    // experimental-only in MSP.
    continuity: { resume: 'none', fork: 'none', rewind: 'none' },
    builtin: true,
    engineId: engineId('muse'),
    // `abortSettlement` is declared per instance (constructor): only an
    // adapter that lists its catalog through a `muse serve` host has a
    // discovery call to settle.
    //
    // The one model channel muse genuinely has, declared once in
    // `MUSE_MODEL_LAUNCH`. Without this, `resolveModelLaunchPlan` returns
    // `override-unsupported` and every model request is refused before
    // `buildMuseExecArgs` ever runs — while the capability matrix claims
    // `modelSelection: session/flag`.
    modelLaunch: MUSE_MODEL_LAUNCH,
  } as const;

  private readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  private readonly sessions = new Map<string, MuseSessionRecord>();
  private readonly processFactory: NonNullable<
    MuseAdapterOptions['processFactory']
  >;
  private readonly now: () => Date;
  private readonly newSessionId: () => string;
  private readonly terminateProcess: (
    processHandle: MuseProcessLike,
  ) => Promise<void>;

  private readonly env: NodeJS.ProcessEnv;
  private readonly credentialFileExists: (path: string) => boolean;
  private readonly findBinary: (command: string) => string | null;
  private readonly turnTimeoutMs: number | undefined;
  /** A declared `turnTimeoutMs` that was refused; reported on the first turn. */
  private readonly refusedTurnTimeoutMs: unknown;
  private refusedTurnTimeoutReported = false;
  /** The declared idle bound, or `undefined` for none (the default). */
  private readonly turnIdleTimeoutMs: number | undefined;
  /** A declared `turnIdleTimeoutMs` that was refused; reported on the first turn. */
  private readonly refusedTurnIdleTimeoutMs: unknown;
  private refusedTurnIdleTimeoutReported = false;
  /** How long a child may outlive its settled turn before it is reaped. */
  private readonly lingeringChildReapMs: number;
  /**
   * Resolved ONCE, at construction, from {@link MUSE_PROVIDER_OVERRIDE_ENV}:
   * a mid-run env mutation cannot change what a session's later turns run
   * under. `undefined` is the default and means no `--provider` is emitted.
   */
  private readonly providerOverride: MuseProviderMode | undefined;
  /**
   * The refused raw value, held for the FIRST turn to report rather than
   * logged where it was found.
   *
   * `station-runtime.ts` builds this adapter in a FIELD INITIALIZER, and its
   * logger closure reads `this.logger` lazily precisely because the runtime's
   * own logger is not assigned until later in its constructor body. So
   * anything this constructor logs reaches an `undefined` logger and is
   * dropped — a warning nothing ever emits. Deferring the report to the first
   * turn is what makes it real, and {@link providerNoticeReported} keeps it to
   * one per process rather than one per turn.
   */
  private readonly providerRefusal: MuseProviderOverrideRefusal | undefined;
  private providerNoticeReported = false;
  /**
   * #2266: muse's catalog (`model/list`) and allowance (`usage/read`), read
   * through a short-lived `muse serve` host. Present only on an adapter that
   * runs serve and selects models (not under the `echo` override, where no
   * model is ever applied); absent, Station reads no catalog and no quota.
   */
  readonly listModelCatalog?: ProviderAdapterShape['listModelCatalog'];
  readonly listModels?: ProviderAdapterShape['listModels'];
  readonly readQuotaSnapshot?: ProviderAdapterShape['readQuotaSnapshot'];
  /**
   * The commands Station runs itself on a `muse serve` session
   * ({@link MUSE_SERVE_COMMANDS}). Absent where no session can run serve.
   */
  readonly getCommands?: ProviderAdapterShape['getCommands'];
  /**
   * A serve session's children keep running, and keep taking a steer
   * (`subagent/sendMessage`), after the turn that launched them ended: muse
   * ends a workflow's turn at launch (`muse-serve-1.4.18-workflow-child-steer`).
   * Absent on an exec-only adapter, whose sessions name no child.
   */
  readonly childSteerOutlivesParentTurn?: true;
  /** Muse's goal on a serve session ({@link MUSE_GOAL_CAPABILITY}). */
  readonly goals?: ProviderAdapterShape['goals'];
  private catalogCache?: {
    /** The profile env the catalog was read under (`''` for global). */
    account: string;
    observedAt: number;
    catalog: ProviderAdapterModelCatalog;
  };
  /**
   * The last serve host's report that it cannot enforce its sandbox. MSP
   * defines availability as a property of the machine, the same for every
   * host, so a later start can refuse a posture that relies on it before
   * the start boundary (`preflightStart`). Cleared by a host that reports
   * otherwise.
   */
  private sandboxUnavailable: MuseServeSandboxReport | undefined;
  /** Structural schema verdicts, per fingerprint, for this adapter's hosts. */
  private schemaVerifier?: MuseServeSchemaVerifier;

  constructor(private readonly options: MuseAdapterOptions = {}) {
    // `resume` and `tool-calls` are NOT claimed: Station implements no
    // adoption of a pre-existing muse session. `approvals` is claimed only
    // when sessions run through `muse serve`, the one channel that carries
    // them (#2452); a session that falls back to exec announces that it
    // cannot ask (`muse-serve-unavailable`).
    this.metadata = {
      ...MuseAdapter.baseMetadata,
      // Mid-turn input rides `turn/steer`, which only `muse serve` carries;
      // an exec-only adapter cannot steer at all, and a serve adapter's
      // exec-fallback session says so per session (`canSteerTurn`).
      durability: options.serve
        ? STEERING_ENGINE_DURABILITY
        : EXTERNAL_ENGINE_DURABILITY,

      description: options.serve
        ? 'Muse Code engine over the local muse CLI: one `muse serve` host per session, `muse exec` per turn as the fallback.'
        : 'Muse Code engine over the local muse CLI, one `muse exec` per turn.',
      capabilities: [
        'agent-runtime',
        'session-lifecycle',
        'external-process',
        'image-input',
        ...(options.serve ? (['approvals'] as const) : []),
      ],
      // #2880: only serve sessions ask; exec opens no requests.
      ...(options.serve
        ? { approvalAcknowledgement: MUSE_SERVE_APPROVAL_ACKNOWLEDGEMENT }
        : {}),
    };
    this.processFactory = options.processFactory ?? createMuseProcess;
    this.now = options.now ?? (() => new Date());
    this.newSessionId = options.newSessionId ?? (() => crypto.randomUUID());
    this.terminateProcess = options.terminateProcess ?? terminateMuseProcess;
    this.env = options.env ?? process.env;
    this.credentialFileExists = options.credentialFileExists ?? existsSync;
    this.findBinary = options.findBinary ?? findCliBinary;
    // Neither turn bound has a default (see MUSE_LINGERING_CHILD_REAP_MS's
    // doc); a malformed declaration is kept to be reported, not replaced.
    const budget = resolveMuseTurnBudget(options.turnTimeoutMs);
    this.turnTimeoutMs = budget.budgetMs;
    this.refusedTurnTimeoutMs = budget.invalid
      ? options.turnTimeoutMs
      : undefined;
    const idle = resolveMuseTurnBudget(options.turnIdleTimeoutMs);
    this.turnIdleTimeoutMs = idle.budgetMs;
    this.refusedTurnIdleTimeoutMs = idle.invalid
      ? options.turnIdleTimeoutMs
      : undefined;
    // The reap window fails CLOSED to its default: a child that outlived its
    // turn holds the session's slot, so "no bound" is not an option here.
    this.lingeringChildReapMs = resolveMuseSupervisionBound(
      this.turnIdleTimeoutMs,
      MUSE_LINGERING_CHILD_REAP_MS,
    );
    let refusal: MuseProviderOverrideRefusal | undefined;
    this.providerOverride = resolveMuseProviderOverride(this.env, (refused) => {
      refusal = refused;
    });
    this.providerRefusal = refusal;
    if (options.serve) this.childSteerOutlivesParentTurn = true;
    if (options.serve?.schemaCommandRunner) {
      this.schemaVerifier = new MuseServeSchemaVerifier({
        resolveCommand: () => this.findMuseProgram(),
        run: options.serve.schemaCommandRunner,
        ...(options.serve.schemaCheckTimeoutMs !== undefined
          ? { timeoutMs: options.serve.schemaCheckTimeoutMs }
          : {}),
      });
    }
    if (options.serve && this.providerOverride !== 'echo') {
      const serve = options.serve;
      this.metadata = {
        ...this.metadata,
        abortSettlement: 'await',
        // A serve session resumes after a Station restart: `session/resume`
        // of its durable id (live 1.4.18, across two `muse serve`
        // processes). Exec sessions, and every session under `echo`, run on
        // `muse exec` and do not; a serve adapter's exec-fallback session
        // reports no resume cursor.
        continuity: {
          ...MuseAdapter.baseMetadata.continuity,
          resume: 'same-session',
        },
      };
      this.listModelCatalog = (request) =>
        this.readModelCatalog(serve, request);
      this.listModels = async (request) =>
        (await this.readModelCatalog(serve, request)).models;
      this.readQuotaSnapshot = async ({ connectionId, credentialProfileRef }) =>
        this.readMuseQuota(serve, connectionId, credentialProfileRef);
      this.getCommands = async () =>
        MUSE_SERVE_COMMANDS.map((command) => ({ ...command }));
      this.goals = {
        read: async (threadId) => this.readGoal(threadId),
        control: async (threadId, command) =>
          this.controlGoal(threadId, command),
      };
    }
  }

  private discoveryDeps(
    serve: MuseServeAdapterOptions,
    appHomeEnv?: Record<string, string>,
    binaryPath?: unknown,
  ): MuseDiscoveryDeps {
    // The posture is irrelevant to a query; the default sandboxed host is
    // what every session starts from.
    const posture: MuseServeHostPosture = { disableSandbox: false };
    return {
      // #1942: under the profile's config, like a session's host, so the
      // read reports that account rather than the global one.
      spawnHost: () =>
        serve.spawnHost
          ? appHomeEnv
            ? serve.spawnHost(posture, undefined, undefined, appHomeEnv)
            : serve.spawnHost(posture)
          : createMuseServeHost(
              posture,
              undefined,
              serve.dataHome,
              undefined,
              appHomeEnv,
              undefined,
              binaryPath,
            ),
      terminateHost: serve.terminateHost ?? terminateMuseServeHost,
      timeoutMs: serve.handshakeTimeoutMs ?? MUSE_SERVE_HANDSHAKE_TIMEOUT_MS,
      ...this.schemaCheckFor(serve, appHomeEnv, binaryPath),
    };
  }

  /**
   * The schema check for hosts started under `appHomeEnv`: the export runs
   * under the env the host itself runs under (the profile's config and data
   * homes, and no ambient key on a profile run), plus the unattended
   * launcher switches, so it reports the binary that host was launched from.
   */
  private schemaCheckFor(
    serve: MuseServeAdapterOptions,
    appHomeEnv: Record<string, string> | undefined,
    binaryPath?: unknown,
  ): { checkSchema?: MuseServeSchemaCheck } {
    const verifier = this.schemaVerifier;
    if (!verifier) return {};
    const env: Record<string, string> = {
      ...MUSE_UNATTENDED_LAUNCHER_ENV,
      ...appHomeEnv,
      ...(serve.dataHome ? { XDG_DATA_HOME: serve.dataHome } : {}),
    };
    const omitEnv = museProfileOmitsApiKey(appHomeEnv)
      ? [MUSE_API_KEY_ENV]
      : undefined;
    return {
      checkSchema: (initializeResult) =>
        verifier.check(initializeResult, {
          env,
          ...(binaryPath === undefined
            ? {}
            : { command: this.findMuseProgram(binaryPath) }),
          ...(omitEnv ? { omitEnv } : {}),
        }),
    };
  }

  /**
   * `model/list` with no session (no row is `isActive`). A successful read
   * is reused for {@link MUSE_MODEL_CATALOG_CACHE_MS}, so inspecting
   * connections does not start a host each time; a failure is never cached.
   */
  private async readModelCatalog(
    serve: MuseServeAdapterOptions,
    request: { signal?: AbortSignal; maxEntries?: number } | undefined,
  ): Promise<ProviderAdapterModelCatalog> {
    const maxEntries = Math.max(
      1,
      Math.min(
        MUSE_MODEL_CATALOG_MAX_ENTRIES,
        Math.floor(request?.maxEntries ?? MUSE_MODEL_CATALOG_MAX_ENTRIES),
      ),
    );
    // The catalog is read under the connection's active profile: which
    // models muse offers can depend on the signed-in account, and a profile
    // connection may have no global sign-in at all. Cached per account.
    const appHomeEnv = (await this.resolveAppHomeEnv())?.env;
    const { binaryPath } = (await this.options.getConnectionLaunch?.()) ?? {};
    const account = JSON.stringify([appHomeEnv, binaryPath]);
    const cached = this.catalogCache;
    const now = this.now().getTime();
    if (
      !cached ||
      cached.account !== account ||
      now - cached.observedAt >= MUSE_MODEL_CATALOG_CACHE_MS
    ) {
      const result = await withMuseDiscoveryHost(
        this.discoveryDeps(serve, appHomeEnv, binaryPath),
        'model/list',
        {},
        request?.signal,
      );
      this.catalogCache = {
        account,
        observedAt: now,
        catalog: museModelCatalog(result, MUSE_MODEL_CATALOG_MAX_ENTRIES),
      };
    }
    const catalog = this.catalogCache!.catalog;
    const truncated =
      catalog.truncated === true || catalog.models.length > maxEntries;
    return {
      models: catalog.models.slice(0, maxEntries),
      ...(truncated ? { truncated: true } : {}),
    };
  }

  /** `usage/read`: muse's subscription allowance, when it has observed one. */
  private async readMuseQuota(
    serve: MuseServeAdapterOptions,
    connectionId: string,
    credentialProfileRef: string | null | undefined,
  ): Promise<ConnectionQuotaResult> {
    try {
      // #1942: the profile the connection runs on, resolved with a session's
      // rule: a named profile that cannot be prepared fails the read rather
      // than reporting the global account's allowance.
      const account = await this.resolveAppHomeEnv(credentialProfileRef);
      if (
        credentialProfileRef !== undefined &&
        account?.profileRef !== credentialProfileRef
      ) {
        return { kind: 'unavailable', reason: 'not-reported' };
      }
      const appHomeEnv = account?.env;
      const { binaryPath } = (await this.options.getConnectionLaunch?.()) ?? {};
      return museQuotaResult(
        await withMuseDiscoveryHost(
          this.discoveryDeps(serve, appHomeEnv, binaryPath),
          'usage/read',
          {},
          undefined,
        ),
        connectionId,
        appHomeEnv ? 'profile' : 'global',
      );
    } catch (error) {
      this.options.logger?.warn?.('Muse quota read unavailable', {
        error: errorMessage(error),
      });
      return museQuotaFailure(error);
    }
  }

  /**
   * The model this session can honestly claim.
   *
   * Under `echo`, `buildMuseExecArgs` drops `--model` (muse refuses the
   * combination outright), so no selection is ever applied — and a session
   * that reports one would be asserting a fact nothing computed. The REQUEST
   * is still legitimate and is still remembered on the record: agents carry a
   * default model, and refusing the turn over it would be the wrong trade.
   * What is withheld is the CLAIM that it took effect.
   */
  private appliedModelId(modelId: string | undefined): string | undefined {
    return this.providerOverride === 'echo' ? undefined : modelId;
  }

  /**
   * Reports a refused `turnTimeoutMs` / `turnIdleTimeoutMs` declaration once,
   * on the first turn — deferred for the same reason as
   * {@link reportProviderNoticeOnce}: this adapter is built before the
   * runtime's logger is wired.
   */
  private reportRefusedTurnBudgetOnce(): void {
    const logger = this.options.logger;
    if (!logger?.warn) return;
    if (
      !this.refusedTurnTimeoutReported &&
      this.refusedTurnTimeoutMs !== undefined
    ) {
      logger.warn(
        `Ignoring Muse turnTimeoutMs=${String(this.refusedTurnTimeoutMs)}: not a positive number of milliseconds up to ${MUSE_MAX_SUPERVISION_TIMEOUT_MS}. Muse turns run with no total budget.`,
      );
      this.refusedTurnTimeoutReported = true;
    }
    if (
      !this.refusedTurnIdleTimeoutReported &&
      this.refusedTurnIdleTimeoutMs !== undefined
    ) {
      logger.warn(
        `Ignoring Muse turnIdleTimeoutMs=${String(this.refusedTurnIdleTimeoutMs)}: not a positive number of milliseconds up to ${MUSE_MAX_SUPERVISION_TIMEOUT_MS}. Muse turns run with no idle bound.`,
      );
      this.refusedTurnIdleTimeoutReported = true;
    }
  }

  /**
   * Says, exactly once and only when there is something to say, what provider
   * this process's muse turns are actually running under.
   *
   * Every branch is surprising in a log that does not mention it: a named
   * override silently inert on an uncontained runtime, a misspelled one
   * silently keeping the old default, and an accepted `echo` silently
   * replacing the model with a prompt echo.
   *
   * The flag is burned only once a logger call actually RAN.
   *
   * That guard does NOT cover the `station-runtime.ts` case, and should not be
   * read as covering it: the shim it passes is always a truthy object whose
   * methods no-op internally while the runtime's own logger is unassigned, so
   * `logger.warn` is present and this code cannot tell the notice was
   * swallowed. Deferring the report to the first turn is what handles that —
   * by then the runtime logger is wired. The guard is for the case it can
   * actually see: an adapter constructed with NO logger at all, which is every
   * `new MuseAdapter()` in the tests and any future caller that omits one.
   * There, burning the flag on a call that never happened would silence the
   * notice for the life of the process.
   *
   * A throwing `warn` deliberately leaves the flag unburned: the throw fails
   * that turn, and the next turn tries the notice again rather than treating
   * an unreported state as reported.
   */
  private reportProviderNoticeOnce(): void {
    if (this.providerNoticeReported) return;
    const logger = this.options.logger;
    if (this.providerRefusal !== undefined) {
      if (!logger?.warn) return;
      logger.warn(
        this.providerRefusal.reason === 'uncontained-environment'
          ? `Ignoring ${MUSE_PROVIDER_OVERRIDE_ENV}: it applies only to a disposable end-to-end runtime (a --temp-home under a runner-owned instance id), and this is not one. Muse turns keep the engine's own default provider.`
          : `Ignoring ${MUSE_PROVIDER_OVERRIDE_ENV}: not one of ${MUSE_PROVIDER_MODES.join(
              ', ',
            )}. Muse turns keep the engine's own default provider.`,
        // Scrubbed and bounded: the refused value is arbitrary environment
        // content, and the point of echoing it is to show the operator their
        // typo, not to relay whatever else was mis-assigned to the variable.
        {
          reason: this.providerRefusal.reason,
          value: redactSecrets(this.providerRefusal.value).slice(
            0,
            MUSE_REFUSED_VALUE_MAX_CHARS,
          ),
        },
      );
      this.providerNoticeReported = true;
      return;
    }
    if (this.providerOverride === 'echo') {
      if (!logger?.info) return;
      logger.info(
        `${MUSE_PROVIDER_OVERRIDE_ENV}=echo: muse turns run its echo provider, which answers from the prompt alone. No model is selected and no model answers.`,
      );
      this.providerNoticeReported = true;
    }
  }

  /**
   * The app-home env readiness reads under. A peek that fails names no
   * home: readiness then reports the user's own store, and the start itself
   * refuses a profile it cannot prepare.
   */
  private async peekReadinessAppHomeEnv(): Promise<Record<string, string>> {
    try {
      return (await this.options.peekAppHomeEnv?.())?.env ?? {};
    } catch {
      return {};
    }
  }

  async getPrerequisites(options?: {
    signal?: AbortSignal;
    detectOnly?: boolean;
  }): Promise<Prerequisite[]> {
    // muse exposes no auth-STATUS surface: its only auth verbs are
    // `muse auth set` (writes a key from stdin) and `muse login` (interactive
    // browser flow), neither safe to run as a readiness check, and there is no
    // read-only equivalent of `codex login status`. Deriving the auth state
    // from `muse --version` exiting 0 would report "authenticated" on the
    // strength of the binary merely running — a label nothing computes.
    //
    // So this observes the credential STORE instead, which is the same line
    // docs/design/connections-onboarding.md §1 already draws for the AWS
    // credential chain: presence is detectable, contents are never read. The
    // key's validity is proven on first use, surfacing as the `runtime.error`
    // `settleTurn` publishes for a turn that ends without a completed
    // terminal, which carries the bounded tail of muse's own stderr.
    //
    // #4515: an engine the managed policy does not allow is never run.
    const managed = managedEnginePrerequisites('muse', 'muse', 'Muse Code');
    if (managed) return managed;
    const program = resolveEngineProgram(
      'muse',
      await this.options.getConnectionLaunch?.(),
    );
    // The credential store is read as a file and runs nothing, so one reader
    // serves both the full check and a detect-only one.
    const readCredentialStore = async () => {
      const profileEnv = await this.peekReadinessAppHomeEnv();
      const env = { ...this.env, ...profileEnv };
      return museCredentialState(
        museProfileOmitsApiKey(profileEnv)
          ? withoutAmbientMuseApiKey(env)
          : env,
        this.credentialFileExists,
      );
    };
    return buildCliRuntimePrerequisites({
      command: 'muse',
      ...engineProgramPrerequisite(program),
      displayName: 'Muse Code',
      versionArgs: ['--version'],
      authArgs: ['--version'],
      findBinary: this.findBinary,
      // Not added and turned on: found on the path, and the credential store
      // read as a file (below), with no `--version`.
      ...(options?.detectOnly ? { detectOnly: true as const } : {}),
      // The `muse` launcher must answer `--version` without downloading or
      // prompting (MUSE_UNATTENDED_LAUNCHER_ENV).
      runCommand: (command, args, signal) =>
        (this.options.runCommand ?? runReadinessProbe)(command, args, signal, {
          ...MUSE_UNATTENDED_LAUNCHER_ENV,
        }),
      installStep:
        'Install the Muse Code CLI and ensure `muse` is on PATH. If `muse` is installed but its binary is missing, rerun the Muse installer.',
      authStep:
        'Run `muse auth set --api-key-stdin` (or set META_API_KEY) before starting Station.',
      // #1942: the store a fresh session would read: the connection's active
      // credential profile or app home when one applies (peeked, creating
      // nothing), else the user's own.
      detectAuthState: readCredentialStore,
      detectAuthStateFromFiles: readCredentialStore,
      signal: options?.signal,
    });
  }

  /**
   * #1942: the session's credential-profile env, with Codex's failure rule
   * (`CodexAdapter.resolveAppHomeEnv`): once a profile is named (here or as
   * the connection's active one, which the resolver itself refuses on), a
   * failure refuses the start, because running on the global account would
   * bill an account nobody selected. A failure with no profile named
   * degrades to the global config with a warning.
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
        this.options.logger?.warn?.(
          'Muse app-home profile lookup failed; continuing with the global Muse config.',
          { reason: errorMessage(error) },
        );
      },
    );
  }

  /**
   * `muse exec` always runs `--approval-mode never` and relies on muse's
   * sandbox. Once a serve host reported this machine cannot enforce one,
   * exec would run tools uncontained AND unprompted, which only Station's
   * `never` (no approvals, no sandbox) asks for; every other posture is
   * refused. Nothing is known before a serve host answered, and the `echo`
   * override runs no tools.
   */
  private execSandboxRefusal(
    approvalMode: ApprovalMode | undefined,
  ): MuseExecSandboxUnavailableError | undefined {
    if (
      !this.options.serve ||
      this.providerOverride === 'echo' ||
      !this.sandboxUnavailable ||
      approvalMode === 'never'
    ) {
      return undefined;
    }
    return new MuseExecSandboxUnavailableError(this.sandboxUnavailable.reason);
  }

  /**
   * Records what a serve host explicitly said about this machine's sandbox.
   * Only an explicit `available` clears a learned `unavailable`: a host that
   * omits the field (or sends a value Station does not know) claims nothing,
   * and must not re-open an unsandboxed, unprompted exec fallback.
   */
  private learnSandbox(session: MuseServeSession): void {
    const reported = session.reportedSandbox;
    if (!reported) return;
    if (reported.availability === 'available') {
      this.sandboxUnavailable = undefined;
      return;
    }
    this.sandboxUnavailable = {
      unavailable: true,
      ...(reported.reason ? { reason: reported.reason } : {}),
    };
  }

  /**
   * A definitive refusal before the start boundary: an effort muse has no
   * tier for can never start, so nothing is recorded as maybe-started.
   */
  async preflightStart(input: ProviderSessionStartInput): Promise<void> {
    readMuseReasoningEffort(input.modelOptions);
    if (
      this.options.serve &&
      this.sandboxUnavailable &&
      readApprovalMode(input.modelOptions) === 'auto'
    ) {
      throw new SessionStartRefusedError(
        new MuseSandboxUnavailableError(this.sandboxUnavailable.reason).message,
        'sandbox_unavailable',
      );
    }
  }

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    const stationTools: MuseStationToolsStart = {
      request: stationDefaultToolsRequest(input, MUSE_ENGINE_LABEL),
      undelivered: [],
      minted: false,
    };
    // An execution override refuses a start it cannot deliver in full:
    // before anything is spawned, as the resolver did while this engine
    // had no tool server cell at all.
    assertExecutionOverrideDelivery(
      input.metadata,
      stationTools.request?.undelivered ?? [],
    );
    let host: MuseServeSession | undefined;
    try {
      return await this.startSessionWith(input, stationTools, (session) => {
        host = session;
      });
    } catch (error) {
      // A start that failed after its credential was minted leaves none.
      if (stationTools.minted)
        this.options.revokeStationControlMcpAuth?.(input.threadId);
      // A live session of this thread is no settled failure; nor is a host
      // whose processes may still be there.
      if (
        !this.sessions.has(input.threadId) &&
        (!host || (await host.confirmStartEnded()))
      )
        throw settledStartFailure(error);
      throw error;
    }
  }

  private async startSessionWith(
    input: ProviderSessionStartInput,
    stationTools: MuseStationToolsStart,
    launching: (host: MuseServeSession) => void,
  ): Promise<ProviderSession> {
    if (this.sessions.has(input.threadId)) {
      throw new Error(`Muse session already exists: ${input.threadId}`);
    }
    const startedAt = Date.now();
    const { binaryPath } = (await this.options.getConnectionLaunch?.()) ?? {};
    if (binaryPath !== undefined)
      engineProgramForLaunch(
        resolveEngineProgram('muse', { binaryPath }),
        this.findBinary,
      );
    const requestedApprovalMode = readApprovalMode(input.modelOptions);
    const reasoningEffort = readMuseReasoningEffort(input.modelOptions);
    // A resume continues the durable muse session the cursor names, through
    // `muse serve` only. Any failure refuses the start: never a new session
    // (or an exec one) standing in for the conversation's.
    const resume =
      input.resumeCursor === undefined || input.resumeCursor === null
        ? undefined
        : readMuseResumeCursor(input.resumeCursor);
    if (input.resumeCursor != null && !resume) {
      throw new Error(
        'This conversation carries a resume cursor Muse Code cannot read, so its session cannot be continued.',
      );
    }
    if (resume && (!this.options.serve || this.providerOverride === 'echo')) {
      throw new Error(
        "This conversation's Muse session can only be continued through `muse serve`, which this Station does not run for Muse.",
      );
    }
    // #1942: the credential profile this session runs under, resolved before
    // anything is spawned. A selected profile that cannot be prepared refuses
    // the start (see `resolveAppHomeEnv`).
    const appHomeEnv = (
      await this.resolveAppHomeEnv(
        input.credentialProfileRef,
        input.expectedCredential,
      )
    )?.env;
    // chat-host-images: prepared once, here; the serve host and every exec
    // turn get this one folder, and none is created later in the session.
    const sessionTmpDir = engineSessionTmpDir(input.threadId);
    // #2452: a `muse serve` host first, when this runtime enables it. Any
    // failure to use it (no such subcommand, a failed handshake, a schema
    // this Station has not verified, a refused session start) falls back to
    // `muse exec` for THIS session, and says so below.
    let serve: MuseServeSession | undefined;
    let serveStarted:
      | Awaited<ReturnType<MuseServeSession['start']>>
      | undefined;
    let serveUnavailable: string | undefined;
    // #6067: the chat's default Station tools, as one session MCP server. The
    // credential is minted by `provide`, which the serve session calls only
    // once its own host granted `sessionMcp`.
    const stationToolList = stationTools.request?.tools;
    const sessionMcp: MuseServeSessionMcpRequest | undefined = stationToolList
      ? {
          name: STATION_DEFAULT_TOOLS_SERVER_NAME,
          provide: () => {
            const minted = mintStationDefaultToolsServer(
              input.threadId,
              stationToolList,
              this.options,
            );
            if ('undelivered' in minted) {
              stationTools.undelivered.push(minted.undelivered);
              return undefined;
            }
            stationTools.minted = true;
            return {
              url: minted.server.url,
              headers: { Authorization: minted.server.authorization },
            };
          },
        }
      : undefined;
    if (this.options.serve && this.providerOverride !== 'echo') {
      const candidate = this.createServeSession(
        input.threadId,
        input.cwd,
        sessionTmpDir,
        appHomeEnv,
        binaryPath,
      );
      launching(candidate);
      try {
        serveStarted = await candidate.start({
          ...(input.cwd ? { cwd: input.cwd } : {}),
          ...(input.modelId ? { modelId: input.modelId } : {}),
          approvalMode: requestedApprovalMode,
          ...(resume ? { resumeSessionId: resume.museSessionId } : {}),
          ...(sessionMcp ? { sessionMcp } : {}),
        });
        serve = candidate;
        this.learnSandbox(candidate);
      } catch (error) {
        // A host that answered before failing still said whether this
        // machine has a sandbox; the exec fallback below depends on it.
        this.learnSandbox(candidate);
        if (error instanceof MuseSandboxUnavailableError) {
          // Settled: the host was closed before any session existed, and
          // exec would run the same posture in the same missing sandbox.
          this.sandboxUnavailable = {
            unavailable: true,
            ...(error.reason ? { reason: error.reason } : {}),
          };
          throw new SessionStartRefusedError(
            error.message,
            'sandbox_unavailable',
          );
        }
        if (resume) throw await this.resumeFailure(input, candidate, error);
        serveUnavailable = errorMessage(error);
        this.options.logger?.warn?.(
          'Muse serve unavailable; this session falls back to muse exec.',
          { reason: serveUnavailable },
        );
      }
    }
    if (this.sessions.has(input.threadId)) {
      await serve?.stop();
      throw new Error(`Muse session already exists: ${input.threadId}`);
    }
    if (!serveStarted) {
      const refusal = this.execSandboxRefusal(requestedApprovalMode);
      if (refusal) {
        throw new SessionStartRefusedError(
          refusal.message,
          'sandbox_unavailable',
        );
      }
    }
    // #4518: exec always runs `--approval-mode never`, which is `auto` in
    // Station's vocabulary (see `buildMuseExecArgs`): it has no channel to
    // answer an approval, so it cannot run stricter. Under a managed ceiling
    // below `auto`, a session that would run on exec (serve disabled, the echo
    // override, or a failed serve start) is refused before it exists, rather
    // than reporting a posture above the ceiling.
    if (!serveStarted && managedCeilingRefuses('auto')) {
      throw new ManagedApprovalCeilingStartRefusedError(
        serveUnavailable
          ? 'Muse Code could not start `muse serve`, and its fallback, `muse exec`, runs tools without approval prompts (Auto).'
          : 'Muse Code runs here through `muse exec`, which runs tools without approval prompts (Auto).',
      );
    }
    // #6067: the default Station tools are delivered only when the serve
    // session says its server went out with the session. Anything else (an
    // exec session, a host without the grant, a refused mint) leaves no live
    // credential and a receipt, and the instructions are then withheld.
    const stationToolsDelivered = serveStarted?.sessionMcp === 'attached';
    let stationToolsNote: string | undefined;
    if (stationToolList && !stationToolsDelivered) {
      if (stationTools.minted) {
        this.options.revokeStationControlMcpAuth?.(input.threadId);
        stationTools.minted = false;
      }
      if (!serveStarted) {
        stationToolsNote = MUSE_STATION_TOOLS_EXEC;
        stationTools.undelivered.length = 0;
        stationTools.undelivered.push(
          stationDefaultToolsAbsent(
            'this session runs through `muse exec`, which takes no MCP servers',
          ),
        );
      } else if (serveStarted.sessionMcp === 'not-granted') {
        stationToolsNote = MUSE_STATION_TOOLS_NOT_GRANTED;
        stationTools.undelivered.push(
          stationDefaultToolsAbsent(
            'this Muse Code host did not grant session MCP servers (`sessionMcp`) at initialize',
          ),
        );
      } else {
        stationToolsNote = MUSE_STATION_TOOLS_UNPREPARED;
      }
    }
    const stationToolsStatus: EngineMcpServerStatus | undefined =
      stationToolList
        ? stationToolsDelivered
          ? {
              name: STATION_DEFAULT_TOOLS_SERVER_NAME,
              // Muse reports no connection state for a session server.
              state: 'configured',
              scope: 'session',
            }
          : {
              name: STATION_DEFAULT_TOOLS_SERVER_NAME,
              state: 'failed',
              scope: 'session',
              error: stationToolsNote ?? MUSE_STATION_TOOLS_UNPREPARED,
            }
        : undefined;
    const museSessionId = serveStarted?.museSessionId ?? this.newSessionId();
    const nowIso = this.now().toISOString();
    // What the session REPORTS is what a turn will actually apply, which under
    // `echo` is no model at all — see `appliedModelId`. `record.modelId` below
    // keeps the request itself. Under serve, the model the host reported.
    const appliedModelId = serveStarted
      ? (serveStarted.modelId ?? input.modelId)
      : this.appliedModelId(input.modelId);
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      // Exec: ready immediately, there is no process until the first turn.
      // Serve: the host's handshake has already completed.
      status: 'ready',
      model: appliedModelId,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(serveStarted
        ? {
            resumeCursor: {
              museSessionId,
            } satisfies MuseResumeCursor,
          }
        : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const record: MuseSessionRecord = {
      externalThreadId: input.threadId,
      museSessionId,
      session,
      cwd: input.cwd,
      modelId: input.modelId,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(requestedApprovalMode ? { approvalMode: requestedApprovalMode } : {}),
      stopped: false,
      ...(serve ? { serve } : {}),
      ...(sessionTmpDir ? { tmpDir: sessionTmpDir } : {}),
      ...(appHomeEnv ? { appHomeEnv } : {}),
      ...(binaryPath === undefined ? {} : { binaryPath }),
      ...(stationToolsStatus ? { stationTools: stationToolsStatus } : {}),
      ...(stationToolsDelivered
        ? { stationToolsCredential: true as const }
        : {}),
    };
    // The record owns the credential from here: `stopSession` revokes it.
    stationTools.minted = false;
    this.sessions.set(input.threadId, record);
    // chat-host-images: the folder prepared at the start is recorded now that
    // this record is the thread's session. An exec session spawns per turn,
    // after the first turn's instruction is composed, so recording it here is
    // what lets that instruction name it.
    commitEngineLaunch(
      input.threadId,
      sessionTmpDir ? { own: sessionTmpDir } : undefined,
    );
    // The folder may have gone while the serve host started (an earlier
    // session's queued removal); exec turns then get no session folder rather
    // than a TMPDIR that does not exist.
    if (sessionTmpDir && sessionTempRoot(input.threadId) !== sessionTmpDir)
      delete record.tmpDir;
    const transportMetadata = serveStarted
      ? {
          museTransport: 'serve',
          museApprovalMode: serveStarted.plan.museMode,
          museSandbox: museSandboxLabel(
            serveStarted.plan,
            serveStarted.sandbox,
          ),
          ...(serveStarted.plan.stationMode
            ? { approvalMode: serveStarted.plan.stationMode }
            : {}),
        }
      : {
          museTransport: 'exec',
          // Exec runs `--approval-mode never` inside muse's sandbox, which is
          // what `auto` applies under serve. Reported only when a posture was
          // requested, so the chip names what applied instead of the request.
          ...(requestedApprovalMode ? { approvalMode: 'auto' } : {}),
        };

    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      createdAt: nowIso,
      method: 'session.started',
      sessionId: input.threadId,
      initialState: 'created',
      metadata: {
        ...input.metadata,
        museSessionId,
      },
    });
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      createdAt: nowIso,
      method: 'session.configured',
      sessionId: input.threadId,
      // ADAPTER-LEVEL withhold only, and the distinction matters: omitting
      // `model` here is not the same as clearing it downstream. The session
      // projection folds this event as `event.model ?? baseSession.model`
      // (`services/orchestration/orchestration-session-state.ts`), which reads
      // an absent — and an explicitly-`undefined` — `model` as CARRY-FORWARD,
      // so a row pre-seeded with a model keeps that claim through the READ
      // MODEL even though this adapter's own record is honest. Clearing it end
      // to end needs a contract-level cleared-marker the fold honors, plus a
      // projection test: #848. Until then, do not read this withhold as
      // end-to-end clearing.
      ...(appliedModelId ? { model: appliedModelId } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
      metadata: {
        ...this.toolServersReceipt(
          input.metadata,
          stationTools,
          stationToolsDelivered,
        ),
        museSessionId,
        ...transportMetadata,
      },
    });
    if (record.stationTools) {
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: nowIso,
        method: 'engine-mcp.status',
        servers: [record.stationTools],
        complete: false,
      });
    }
    // Only an adapter configured for serve (the Station runtime) says what
    // its exec sessions cannot report: that is the configuration the muse
    // matrix cell's `declared` claim describes.
    if (!serve && this.options.serve) {
      this.publishExecTransportFacts(input.threadId, serveUnavailable);
    }
    serve?.announceStartSchema();
    if (
      serveStarted?.sandbox.unavailable &&
      !serveStarted.plan.disableSandbox
    ) {
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: this.now().toISOString(),
        method: 'runtime.warning',
        severity: 'warning',
        code: MUSE_SANDBOX_UNAVAILABLE_CODE,
        message:
          'Muse cannot enforce its sandbox on this machine, so the commands it runs in this session are not contained. Auto is refused here.',
        details: {
          ...(serveStarted.sandbox.reason
            ? { reason: serveStarted.sandbox.reason }
            : {}),
        },
      });
    }

    // Best effort and off the start's path: a slow or failed read delays and
    // refuses nothing.
    void this.reportEngineMcpServers(record);

    providerOps.add(1, {
      operation: 'adapter-session-start',
      provider: this.provider,
    });
    adapterSessionStartDuration.record(Date.now() - startedAt, {
      provider: this.provider,
    });
    return record.session;
  }

  /**
   * #6067: the channel-stage tool server receipt for `session.configured`,
   * and its metric. Station delivers one server to Muse at most (the default
   * Station tools); every other server the start's Agent resolved is
   * receipted as not delivered. A start that named none is returned as is.
   */
  private toolServersReceipt(
    metadata: Record<string, unknown> | undefined,
    stationTools: MuseStationToolsStart,
    delivered: boolean,
  ): Record<string, unknown> | undefined {
    const request = stationTools.request;
    if (!request) return metadata;
    const undelivered = [...request.undelivered, ...stationTools.undelivered];
    for (const entry of undelivered) {
      agentCapabilityUndelivered.add(1, {
        provider: this.provider,
        capability: entry.capability,
        reason: entry.reason,
      });
    }
    return mergeCapabilityDeliveryMetadata(metadata, 'toolServers', {
      source: 'agent',
      requested: request.requested,
      delivered: delivered ? [STATION_DEFAULT_TOOLS_SERVER_NAME] : [],
      undelivered,
    });
  }

  /**
   * A later host of a session did not grant `sessionMcp`: its Station tools
   * are gone. The credential is revoked and the status says so.
   */
  private stationToolsLost(threadId: string): void {
    const record = this.sessions.get(threadId);
    if (!record?.stationToolsCredential) return;
    delete record.stationToolsCredential;
    this.options.revokeStationControlMcpAuth?.(threadId);
    record.stationTools = {
      name: STATION_DEFAULT_TOOLS_SERVER_NAME,
      state: 'failed',
      scope: 'session',
      error: MUSE_STATION_TOOLS_LOST,
    };
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: this.now().toISOString(),
      method: 'engine-mcp.status',
      servers: [record.stationTools],
      complete: false,
    });
  }

  /**
   * The MCP servers muse's own config enables for this session's folder,
   * read under the session's own profile env (so a credential profile's
   * `settings.json` is the one listed) and the unattended launcher switches.
   * Configuration only: see `muse-mcp-status.ts` for why nothing here is
   * `ready`, and why no reconnect is declared.
   */
  private async reportEngineMcpServers(
    record: MuseSessionRecord,
  ): Promise<void> {
    const list = this.options.listMcpServers;
    if (!list) return;
    try {
      const command = this.findMuseProgram(record.binaryPath);
      if (!command) return;
      const result = await list({
        command,
        ...(record.cwd ? { cwd: record.cwd } : {}),
        env: { ...MUSE_UNATTENDED_LAUNCHER_ENV, ...record.appHomeEnv },
        ...(museProfileOmitsApiKey(record.appHomeEnv)
          ? { omitEnv: [MUSE_API_KEY_ENV] }
          : {}),
      });
      if (result?.code !== 0) return;
      const listed = museMcpStatusFromList(result.stdout);
      if (!listed) return;
      // The session may have ended, or been replaced, while muse answered.
      if (this.sessions.get(record.externalThreadId) !== record) return;
      if (record.stopped) return;
      // A complete list replaces what was known, so the session's own
      // Station tools entry is restated first, ahead of any server of the
      // same name in muse's config.
      const stationTools = record.stationTools;
      const servers: EngineMcpServerStatus[] = stationTools
        ? [
            stationTools,
            ...listed.filter((server) => server.name !== stationTools.name),
          ]
        : listed;
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        method: 'engine-mcp.status',
        servers,
        complete: true,
      });
    } catch (error) {
      this.options.logger?.warn?.('Muse MCP server list could not be read.', {
        reason: redactSecrets(errorMessage(error)).slice(
          0,
          MUSE_REFUSED_VALUE_MAX_CHARS,
        ),
      });
    }
  }

  /** The durable muse session id a resume cursor names. */
  nativeSessionIdentity(
    resumeCursor: unknown,
  ): ProviderNativeSessionIdentity | undefined {
    const cursor = readMuseResumeCursor(resumeCursor);
    return cursor ? { sessionId: cursor.museSessionId } : undefined;
  }

  /**
   * A resume that did not happen. Muse no longer having the session (or
   * answering with another) ends that binding: published as
   * `engine-session-binding-dead`, which recovery does not retry. Anything
   * else (no host, a failed handshake) leaves the cursor to retry.
   */
  private async resumeFailure(
    input: ProviderSessionStartInput,
    host: MuseServeSession,
    error: unknown,
  ): Promise<Error> {
    if (error instanceof MuseServeResumeRefusedError) {
      const base = () => ({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: this.now().toISOString(),
      });
      // With its host gone the start is settled: announced and ended around
      // the cause, as the ACP adapter does. The cause alone would leave a
      // session that never started, which no later message can use.
      // Still running for all Station knows, it gets no record: the send
      // reports it, and the chat offers to start again.
      if (await host.confirmStartEnded()) {
        this.publish({
          ...base(),
          method: 'session.started',
          sessionId: input.threadId,
          metadata: { ...input.metadata },
        });
        this.publish({
          ...base(),
          method: 'runtime.error',
          ...providerFailure('session_gone'),
          severity: 'error',
          code: ENGINE_SESSION_BINDING_DEAD_CODE,
          retriable: false,
          message: error.message,
        } satisfies ProviderRuntimeErrorEvent);
        this.publish({
          ...base(),
          method: 'session.exited',
          sessionId: input.threadId,
          reason: 'start-refused',
        });
      }
      return new Error(error.message);
    }
    return new Error(
      `Muse Code could not resume this conversation's session: ${redactSecrets(
        errorMessage(error),
      ).slice(0, MUSE_REFUSED_VALUE_MAX_CHARS * 2)}`,
    );
  }

  /**
   * What an exec session cannot do, said once at its start. `muse exec`
   * names no subagent (its muse matrix cell is declared for serve), so its
   * child work is `not-reported` rather than an empty "nothing running" it
   * never derived. When serve was wanted and could not be used, the reason
   * is published: approvals cannot reach Station on this path.
   */
  private publishExecTransportFacts(
    threadId: string,
    serveUnavailable: string | undefined,
  ): void {
    const createdAt = this.now().toISOString();
    this.publish(museExecChildWorkNotReportedEvent({ threadId, createdAt }));
    if (serveUnavailable === undefined) return;
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt,
      method: 'runtime.warning',
      severity: 'warning',
      code: MUSE_SERVE_UNAVAILABLE_CODE,
      message:
        "Muse's approval channel (`muse serve`) could not be used, so this session runs through `muse exec`: tools run without asking you, inside muse's sandbox.",
      details: {
        reason: redactSecrets(serveUnavailable).slice(
          0,
          MUSE_REFUSED_VALUE_MAX_CHARS * 2,
        ),
      },
    });
  }

  private findMuseProgram(binaryPath?: unknown): string | null {
    const program = resolveEngineProgram('muse', { binaryPath });
    return program.source === 'managed'
      ? program.command
      : program.command
        ? this.findBinary(program.command)
        : null;
  }

  private createServeSession(
    threadId: string,
    cwd: string | undefined,
    tmpDir: string | undefined,
    appHomeEnv?: Record<string, string>,
    binaryPath?: unknown,
  ): MuseServeSession {
    const serve = this.options.serve ?? {};
    const spawnHost =
      serve.spawnHost ??
      ((
        posture: MuseServeHostPosture,
        hostCwd?: string,
        hostTmpDir?: string,
        envOverrides?: Record<string, string>,
      ) =>
        createMuseServeHost(
          posture,
          hostCwd,
          serve.dataHome,
          hostTmpDir,
          envOverrides,
          threadId,
          binaryPath,
        ));
    return new MuseServeSession({
      threadId,
      now: this.now,
      publish: (event) => this.publish(event),
      ...(this.options.logger ? { logger: this.options.logger } : {}),
      onSessionMcpLost: () => this.stationToolsLost(threadId),
      // A re-host (after a host exit) runs under the same profile.
      spawnHost: (posture) =>
        appHomeEnv
          ? spawnHost(posture, cwd, tmpDir, appHomeEnv)
          : spawnHost(posture, cwd, tmpDir),
      // Muse moved the session's model itself: what this session reports
      // (and retains for later turns) follows it.
      onModelChanged: (modelId) => {
        const record = this.sessions.get(threadId);
        if (!record || record.serve === undefined) return;
        record.modelId = modelId;
        record.session = { ...record.session, model: modelId };
      },
      terminateHost: serve.terminateHost ?? terminateMuseServeHost,
      ...this.schemaCheckFor(serve, appHomeEnv, binaryPath),
      newCommandId: serve.newCommandId ?? (() => museUuidV7()),
      approvalTimeoutMs: resolveMuseSupervisionBound(
        serve.approvalTimeoutMs,
        MUSE_APPROVAL_DEADLINE_MS,
      ),
      approvalEscalationMs:
        serve.approvalEscalationMs ??
        serve.requestTimeoutMs ??
        MUSE_SERVE_REQUEST_TIMEOUT_MS,
      handshakeTimeoutMs:
        serve.handshakeTimeoutMs ?? MUSE_SERVE_HANDSHAKE_TIMEOUT_MS,
      requestTimeoutMs: serve.requestTimeoutMs ?? MUSE_SERVE_REQUEST_TIMEOUT_MS,
      interruptSettleMs:
        serve.interruptSettleMs ?? MUSE_SERVE_INTERRUPT_SETTLE_MS,
    });
  }

  async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    const record = this.requireSession(input.threadId);
    // `stopSession` sets `stopped` and then AWAITS termination. During that
    // await the child's exit handler frees the turn slot, which re-opens the
    // guard below — so without this check a turn could spawn after stop, bill
    // tokens, and publish `content.text-delta`/`turn.completed` AFTER
    // `session.exited`.
    if (record.stopped) {
      throw this.refuseSend(
        input.threadId,
        new SendTurnRefusedError(
          'This Muse session is stopped.',
          'session_gone',
        ),
      );
    }
    if (record.serve) return this.sendServeTurn(record, record.serve, input);
    // A command this adapter lists runs as a serve request
    // (`MUSE_SERVE_COMMANDS`); `muse exec` has none, and as prompt text it
    // would reach the model as an ordinary message. The listing is
    // provider-wide, so this exec-fallback session refuses it instead.
    const listedCommand =
      this.getCommands && !input.attachments?.length
        ? readSlashCommandInvocation(input.input)
        : undefined;
    if (listedCommand && adapterActionFor(MUSE_SERVE_COMMANDS, listedCommand)) {
      throw this.refuseSend(
        input.threadId,
        new SendTurnRefusedError(
          `Muse's /${listedCommand.name} runs only on a \`muse serve\` session, and this session runs on \`muse exec\`. Nothing was sent.`,
          'input_unsupported',
        ),
      );
    }
    // The slot is held until the child EXITS, not until the turn settles: two
    // `muse exec` processes must never run concurrently against one
    // `--session-id`. #2300: the server frees a turn at its
    // terminal event, so a queued send can arrive while the previous child
    // is still exiting; that is waited out briefly, not refused.
    const previous = record.activeTurn;
    if (previous?.settled && !previous.terminationUnconfirmed) {
      await this.waitForSlotRelease(previous);
      // A Stop that lands during the wait acts on the OLD turn (the one
      // still in the slot), which is the right target; this send is then
      // refused cleanly, as a pre-effect refusal, rather than thrown as a
      // plain error the orchestration layer would record as indeterminate.
      if (record.stopped) {
        throw this.refuseSend(
          input.threadId,
          new SendTurnRefusedError(
            'This Muse session is stopped.',
            'session_gone',
          ),
        );
      }
    }
    const occupant = record.activeTurn;
    if (occupant) {
      // Retryable only while the previous child is merely exiting. If
      // Station already tried to stop it and could not confirm it stopped
      // (Stop, stopSession, or a deadline reap left it termination-
      // unconfirmed), no prompt retry will succeed: the slot frees only if
      // the process exits on its own or the lingering-child reap, one window
      // later, confirms stopping it (with no declared idle bound, measured
      // from the settle: an unconfirmed Stop is retried 30 minutes after the
      // Stop, not after the turn's last activity). That is the definitive refusal, still a
      // pre-effect one so the dispatch is retired cleanly.
      if (occupant.settled && !occupant.terminationUnconfirmed) {
        throw this.refuseSend(
          input.threadId,
          new MuseTurnSlotReleasingError(input.threadId),
        );
      }
      if (occupant.settled) {
        throw this.refuseSend(
          input.threadId,
          new SendTurnRefusedError(
            'Station could not confirm that the previous Muse process stopped. It will try stopping it again; this message can be sent again after that.',
            'conflict',
          ),
        );
      }
      // #2415: the occupant is a live turn. Refusing is certain and nothing
      // was spawned, so this is a pre-effect refusal too; a plain error here
      // was recorded as an indeterminate turn start, whose lingering
      // boundary row blocked every later send on the thread. The thread id
      // stays out of the message (see `refuseSend`).
      throw this.refuseSend(
        input.threadId,
        new SendTurnRefusedError(
          'This Muse session already has an active turn.',
          'busy',
        ),
      );
    }
    const sandboxRefusal = this.execSandboxRefusal(
      readApprovalMode(input.modelOptions) ?? record.approvalMode,
    );
    if (sandboxRefusal) throw this.refuseSend(input.threadId, sandboxRefusal);
    let requestedEffort: MuseReasoningEffort | undefined;
    try {
      requestedEffort =
        readMuseReasoningEffort(input.modelOptions) ?? record.reasoningEffort;
    } catch (error) {
      throw this.refuseSend(input.threadId, error as Error);
    }
    // Under `echo` the flag is dropped (`buildMuseExecArgs`), so no tier is
    // claimed either.
    const appliedEffort =
      this.providerOverride === 'echo' ? undefined : requestedEffort;
    this.reportProviderNoticeOnce();
    this.reportRefusedTurnBudgetOnce();
    const turnId = crypto.randomUUID();
    const modelId = input.modelId ?? record.modelId;
    const decoded = decodeChatAttachments(input.attachments);
    rejectFileAttachments('Muse Code', decoded);
    if (decoded.length && this.providerOverride === 'echo')
      throw new Error('Muse echo does not accept image attachments.');
    let imageDirectory: string | undefined;
    const imagePaths: string[] = [];
    const cleanupImages = () => {
      if (!imageDirectory) return;
      try {
        rmDirSyncRetrying(imageDirectory, { maxRetries: 3, retryDelay: 100 });
      } catch {
        this.options.logger?.warn?.('Muse image staging cleanup was deferred.');
      }
      imageDirectory = undefined;
    };
    try {
      if (decoded.length)
        imageDirectory = mkdtempSync(join(tmpdir(), 'station-muse-images-'));
      for (const [index, image] of decoded.entries()) {
        const extension = image.attachment.mimeType.split('/')[1];
        const path = join(imageDirectory!, `${index}.${extension}`);
        writeFileSync(path, Buffer.from(image.base64, 'base64'), {
          mode: 0o600,
        });
        imagePaths.push(path);
      }
    } catch (error) {
      cleanupImages();
      throw error;
    }
    const args = buildMuseExecArgs({
      imagePaths,
      sessionId: record.museSessionId,
      prompt: input.input,
      modelId,
      cwd: record.cwd,
      // Omitted entirely when unset, which is the default: the argv is then
      // byte-identical to the one Station has always built.
      ...(this.providerOverride ? { provider: this.providerOverride } : {}),
      ...(appliedEffort ? { reasoningEffort: appliedEffort } : {}),
    });

    let spawned: MuseSpawnResult;
    try {
      spawned =
        record.binaryPath !== undefined
          ? this.processFactory(
              args,
              record.cwd,
              record.tmpDir,
              record.appHomeEnv,
              record.binaryPath,
            )
          : record.appHomeEnv
            ? this.processFactory(
                args,
                record.cwd,
                record.tmpDir,
                record.appHomeEnv,
              )
            : this.processFactory(args, record.cwd, record.tmpDir);
    } catch (error) {
      cleanupImages();
      throw error;
    }
    const turnStartedAt = Date.now();
    let resolveSlotReleased: () => void = () => {};
    const slotReleased = new Promise<void>((resolve) => {
      resolveSlotReleased = resolve;
    });
    const turn: MuseActiveTurn = {
      turnId,
      ...(input.invocationId ? { invocationId: input.invocationId } : {}),
      process: spawned.process,
      release: () => {
        try {
          spawned.release?.();
        } finally {
          cleanupImages();
        }
      },
      startedAt: turnStartedAt,
      idleLimitMs: this.turnIdleTimeoutMs,
      lingeringChildReapMs: this.lingeringChildReapMs,
      totalLimitMs: this.turnTimeoutMs,
      lastProgressAt: turnStartedAt,
      seenToolCallIds: [],
      toolTasks: new Map(),
      openToolCalls: new Map(),
      awaitingResultToolCalls: new Map(),
      pendingBackgroundTasks: new Map(),
      awaitingReportTasks: new Set(),
      settledBeforeHold: new Set(),
      slotReleased,
      resolveSlotReleased,
      heldRuns: 0,
      runSeparatorPending: false,
      runStreamedText: false,
      backgroundRowsClosedAtSettle: 0,
      outputText: '',
      settled: false,
      interrupted: false,
      stderrText: '',
      stderrLogged: false,
    };
    record.activeTurn = turn;
    record.modelId = modelId;
    const appliedModelId = this.appliedModelId(modelId);
    record.session = {
      ...record.session,
      status: 'running',
      // Under `echo` the claim is CLEARED, not carried: a plain
      // `modelId ?? record.session.model` would let an earlier reported model
      // survive a turn that provably ran without one.
      model:
        this.providerOverride === 'echo'
          ? undefined
          : (appliedModelId ?? record.session.model),
      updatedAt: this.now().toISOString(),
    };
    this.attachProcess(record, turn);
    this.armTurnDeadlines(record, turn);

    // Carries the server-owned
    // `firstTurnInstructionsComposed` marker (reserved metadata, stripped
    // from any caller-supplied value) onto THIS turn's own persisted
    // record — see the constant's doc comment in provider.ts — so the
    // delegate-seam disclosure can derive 'delivered' from this turn
    // having actually composed it, not merely from having started.
    // #2269: host-authored supervision facts for the delegation projection.
    // Computed here from server-owned config only — never from
    // `input.metadata` (caller-influenced) or child output. The projection
    // forwards these; other adapters omit them (honest unknown).
    const turnStartedAtIso = new Date(turnStartedAt).toISOString();
    const turnStartedMetadata: Record<string, unknown> = {
      ...(input.recoveryCorrelationId
        ? { recoveryCorrelationId: input.recoveryCorrelationId }
        : {}),
      ...(input.metadata?.[FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]
        ? { [FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]: true }
        : {}),
      // #2452: exec applies `--approval-mode never` inside muse's sandbox
      // whatever was requested — `auto` in Station's vocabulary — so a
      // requested posture is answered with what actually applied.
      ...(readApprovalMode(input.modelOptions) ? { approvalMode: 'auto' } : {}),
      // The `--reasoning-effort` this process was started with.
      ...(appliedEffort ? { museReasoningEffort: appliedEffort } : {}),
      // Each bound appears only when it was declared, because only then
      // does anything enforce it. With neither (production), the
      // declaration says exactly that: this turn has no Station-imposed
      // bound, and the delegation projection shows "none declared".
      supervision: {
        provider: this.provider,
        turnId,
        startedAt: turnStartedAtIso,
        ...(this.turnTimeoutMs === undefined
          ? {}
          : {
              deadlineAt: new Date(
                turnStartedAt + this.turnTimeoutMs,
              ).toISOString(),
              totalLimitMs: this.turnTimeoutMs,
            }),
        ...(this.turnIdleTimeoutMs === undefined
          ? {}
          : { idleLimitMs: this.turnIdleTimeoutMs }),
      },
    };
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      createdAt: this.now().toISOString(),
      method: 'turn.started',
      turnId,
      ...(turn.invocationId ? { invocationId: turn.invocationId } : {}),
      prompt: input.displayInput ?? input.input,
      ...(input.ambientContext ? { ambientContext: input.ambientContext } : {}),
      ...(Object.keys(turnStartedMetadata).length > 0
        ? { metadata: turnStartedMetadata }
        : {}),
    });
    providerOps.add(1, {
      operation: 'adapter-turn-start',
      provider: this.provider,
    });

    return { threadId: input.threadId, turnId };
  }

  private async sendServeTurn(
    record: MuseSessionRecord,
    serve: MuseServeSession,
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    const decoded = decodeChatAttachments(input.attachments);
    rejectFileAttachments('Muse Code', decoded);
    const invocation =
      decoded.length === 0
        ? readSlashCommandInvocation(input.input)
        : undefined;
    if (
      invocation &&
      this.getCommands &&
      adapterActionFor(MUSE_SERVE_COMMANDS, invocation) === 'compact'
    ) {
      return this.compactServeSession(serve, input, invocation);
    }
    const approvalMode: ApprovalMode | undefined = readApprovalMode(
      input.modelOptions,
    );
    let turnId: string;
    try {
      const reasoningEffort =
        readMuseReasoningEffort(input.modelOptions) ?? record.reasoningEffort;
      ({ turnId } = await serve.sendTurn({
        ...(reasoningEffort ? { reasoningEffort } : {}),
        prompt: input.input,
        displayPrompt: input.displayInput ?? input.input,
        ...(input.invocationId ? { invocationId: input.invocationId } : {}),
        images: decoded.map((image) => ({
          mediaType: image.attachment.mimeType,
          base64: image.base64,
        })),
        ...(input.modelId ? { modelId: input.modelId } : {}),
        ...(approvalMode ? { approvalMode } : {}),
        ...(input.ambientContext
          ? { ambientContext: input.ambientContext }
          : {}),
        ...(input.recoveryCorrelationId
          ? { recoveryCorrelationId: input.recoveryCorrelationId }
          : {}),
        ...(input.metadata?.[FIRST_TURN_INSTRUCTIONS_COMPOSED_METADATA_KEY]
          ? { firstTurnInstructionsComposed: true }
          : {}),
      }));
    } catch (error) {
      if (error instanceof SendTurnRefusedError) {
        throw this.refuseSend(input.threadId, error);
      }
      throw error;
    }
    if (input.modelId) record.modelId = input.modelId;
    record.session = {
      ...record.session,
      status: 'running',
      model: input.modelId ?? record.session.model,
      updatedAt: this.now().toISOString(),
    };
    providerOps.add(1, {
      operation: 'adapter-turn-start',
      provider: this.provider,
    });
    return { threadId: input.threadId, turnId };
  }

  /**
   * `/compact` on a serve session: `session/compact`, shown on a turn of its
   * own. Muse admits compaction and runs it after the ack, so the line says
   * it started (or that muse had nothing to compact), never that it
   * finished. A refusal (a turn running, compaction unavailable for the
   * session's model) refuses the send before anything happened.
   */
  private async compactServeSession(
    serve: MuseServeSession,
    input: ProviderSendTurnInput,
    invocation: SlashCommandInvocation,
  ): Promise<ProviderTurnStartResult> {
    if (invocation.args) {
      throw this.refuseSend(
        input.threadId,
        new SendTurnRefusedError(
          "Muse's /compact takes no instructions; send /compact on its own.",
          'input_unsupported',
        ),
      );
    }
    let outcome: EngineCommandOutcome;
    try {
      outcome = await serve.compact();
    } catch (error) {
      if (error instanceof SendTurnRefusedError) {
        throw this.refuseSend(input.threadId, error);
      }
      throw error;
    }
    const turnId = crypto.randomUUID();
    const text = engineCommandOutcomeText(
      'Muse Code',
      invocation.name,
      outcome,
    );
    const base = {
      provider: this.provider,
      threadId: input.threadId,
      turnId,
      ...(input.invocationId ? { invocationId: input.invocationId } : {}),
    };
    this.publish({
      ...base,
      eventId: crypto.randomUUID(),
      createdAt: this.now().toISOString(),
      method: 'turn.started',
      prompt: input.displayInput ?? input.input,
      metadata: { museTransport: 'serve' },
    });
    // Opened and closed together: the session already takes another send,
    // so this turn must never read as open after the send returns.
    this.publish({
      ...base,
      eventId: crypto.randomUUID(),
      createdAt: this.now().toISOString(),
      itemId: `${turnId}:command`,
      method: 'content.text-delta',
      delta: text,
    });
    this.publish({
      ...base,
      eventId: crypto.randomUUID(),
      createdAt: this.now().toISOString(),
      method: 'turn.completed',
      finishReason: 'stop',
      outputText: text,
    });
    return { threadId: input.threadId, turnId };
  }

  /**
   * The session's goal as muse last reported it. Never starts or re-hosts
   * anything. Unknown (`provider-unavailable`) after a resume until muse
   * reports a change, or when muse reports a status Station cannot name.
   */
  private readGoal(threadId: string): SessionGoalRead {
    const record = this.sessions.get(threadId);
    if (!record || record.stopped)
      return { state: 'unavailable', reason: 'session-not-live' };
    if (!record.serve) return { state: 'unsupported' };
    const state = record.serve.goalState;
    if (!state?.known)
      return { state: 'unavailable', reason: 'provider-unavailable' };
    return {
      state: 'available',
      capability: { ...MUSE_GOAL_CAPABILITY },
      goal: state.goal,
    };
  }

  private async controlGoal(
    threadId: string,
    input: SessionGoalCommand,
  ): Promise<SessionGoalControlResult> {
    const command = parseSessionGoalCommand(input);
    if (!command) return { state: 'refused', reason: 'invalid-command' };
    const record = this.sessions.get(threadId);
    if (!record || record.stopped)
      return { state: 'refused', reason: 'session-not-live' };
    if (!record.serve) return { state: 'unsupported' };
    // See MUSE_GOAL_CAPABILITY: both would start a goal turn.
    if (command.operation === 'set' || command.operation === 'resume')
      return { state: 'unsupported' };
    return record.serve.controlGoal(command.operation);
  }

  /**
   * #2452: stop ONE Muse workflow subagent (`subagent/stop`), leaving the
   * turn and its siblings running. Serve sessions only: `muse exec` names no
   * subagent, so an exec session has nothing to address.
   */
  async stopProviderTask(
    threadId: string,
    taskId: string,
  ): Promise<ProviderTaskStopResult> {
    const record = this.requireSession(threadId);
    if (!record.serve) return { outcome: 'unsupported' };
    return record.serve.stopChild(taskId);
  }

  /**
   * Input for one running Muse subagent (`subagent/sendMessage`), leaving the
   * turn and its siblings alone. Serve sessions only: an exec session names
   * no subagent, so it has none to address.
   */
  async steerChildWork(
    threadId: string,
    childId: string,
    turnId: string,
    input: string,
  ): Promise<ProviderChildSteerResult> {
    const record = this.requireSession(threadId);
    if (!record.serve) return { outcome: 'unsupported' };
    const text = input.trim();
    if (!text) throw new Error('Steer input is empty.');
    return record.serve.steerChild(childId, turnId, text);
  }

  /**
   * Only a serve session has a mid-turn input channel (`turn/steer`); one on
   * the `muse exec` fallback runs one prompt per process.
   */
  canSteerTurn(threadId: string): boolean {
    return this.sessions.get(threadId)?.serve !== undefined;
  }

  /**
   * #1952: adds `input` to the running serve turn (`turn/steer` with that
   * turn as `expectedTurnId`), published as `turn.started` with `inputKind:
   * 'steer'` like every steering engine. A turn that is not running is
   * refused with {@link ProviderTurnEndedError}; an exec session is refused
   * before any effect.
   */
  async steerTurn(
    threadId: string,
    input: string,
    turnId: string,
  ): Promise<void> {
    const record = this.requireSession(threadId);
    if (!record.serve) {
      throw new SendTurnRefusedError(
        'This Muse session runs on `muse exec`, which cannot take input mid-turn. Send the message as a new turn.',
        'input_unsupported',
      );
    }
    const text = input.trim();
    if (!text) throw new Error('Steer input is empty.');
    if (record.stopped) throw new ProviderTurnEndedError();
    await record.serve.steer(turnId, text);
  }

  async interruptTurn(threadId: string, turnId?: string) {
    const record = this.requireSession(threadId);
    if (record.serve) return record.serve.interrupt(turnId);
    const turn = record.activeTurn;
    // Deliberately NOT gated on `turn.settled`. The slot is held until the
    // child exits, so a child that emits `run_terminal` and then wedges is
    // still occupying this session — stop is the only user-facing way to
    // reclaim it, and skipping a settled turn here left the session blocked
    // until the turn deadline. `settleTurn`/`finishTurn` are both idempotent,
    // so re-entering with a settled turn cannot double-close it.
    if (!turn) return { outcome: 'no-active-turn' } as const;
    if (turnId && turnId !== turn.turnId) {
      return { outcome: 'target-mismatch', activeTurnId: turn.turnId } as const;
    }
    turn.interrupted = true;
    const terminationConfirmed = await this.terminateTurn(turn);
    // The child's `exit` handler settles the turn (`turn.aborted`, because
    // `interrupted` is set) and frees the slot. If the process never emits
    // `exit` after being terminated, settle and free here so the turn cannot
    // stay open — and the session cannot stay blocked — forever.
    this.settleTurn(record, turn, {
      kind: 'aborted',
      abortReason: 'interrupted',
      terminationConfirmed,
    });
    if (terminationConfirmed) {
      this.finishTurn(record, turn);
      return { outcome: 'cancelled', turnId: turn.turnId } as const;
    }
    // Keep the settled turn handle in the single slot. The child is still
    // alive, so freeing it would allow a replacement turn to overwrite the
    // only handle capable of a forced teardown retry.
    return { outcome: 'termination-unconfirmed', turnId: turn.turnId } as const;
  }

  /**
   * Serve sessions (#2452) answer the engine's own approval (see
   * `MuseServeSession.respond`) or question (`request_user_input`, answered
   * with the form content in `context`; see
   * `MuseServeSession.answerUserInput`). `muse exec` exposes no channel, so
   * an exec session never publishes `request.opened` and there is nothing to
   * resolve against the engine. Publish-only there, mirroring the Ollama
   * adapter: a caller that resolves an unknown request still gets a matching
   * `request.resolved` rather than a thrown error.
   */
  async respondToRequest(
    threadId: string,
    requestId: string,
    decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
    context?: Parameters<ProviderAdapterShape['respondToRequest']>[3],
  ): Promise<void> {
    const serve = this.sessions.get(threadId)?.serve;
    if (serve) {
      if (serve.hasUserInput(requestId)) {
        await serve.answerUserInput(requestId, decision, {
          ...(context?.inputContent !== undefined
            ? { inputContent: context.inputContent }
            : {}),
          ...(context?.expectedRequestEventId !== undefined
            ? { expectedRequestEventId: context.expectedRequestEventId }
            : {}),
        });
        return;
      }
      if (context?.inputContent !== undefined)
        throw new Error('This request does not accept question answers.');
      await serve.respond(requestId, decision);
      return;
    }
    const statusMap: Record<
      string,
      'approved' | 'denied' | 'cancelled' | 'expired'
    > = {
      accept: 'approved',
      acceptForSession: 'approved',
      decline: 'denied',
      cancel: 'cancelled',
    };
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: this.now().toISOString(),
      requestId,
      method: 'request.resolved',
      status: statusMap[decision] ?? 'cancelled',
    });
  }

  async stopSession(threadId: string): Promise<void> {
    const record = this.sessions.get(threadId);
    if (!record) return;
    record.stopped = true;
    // #6067: a stopping session's Station tools stop working at once.
    if (record.stationToolsCredential) {
      delete record.stationToolsCredential;
      this.options.revokeStationControlMcpAuth?.(threadId);
    }
    const serveStop = await record.serve?.stop();
    if (serveStop && !serveStop.terminationConfirmed) {
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId,
        createdAt: this.now().toISOString(),
        method: 'runtime.warning',
        severity: 'warning',
        code: MUSE_SERVE_STOP_UNCONFIRMED_CODE,
        message:
          'Muse host shutdown is unconfirmed. Station has kept this session and its process record; its stop is still pending.',
      });
      throw new Error('Muse session stop could not confirm host termination.');
    }
    const turn = record.activeTurn;
    if (turn) {
      turn.interrupted = true;
      const terminationConfirmed = await this.terminateTurn(turn);
      if (!terminationConfirmed) {
        // Retain both the session and the original child handle. Deleting the
        // record here would abandon a live process and could let a later stop
        // kill an unrelated replacement turn instead.
        throw new Error(
          `Muse session stop could not confirm termination for turn ${turn.turnId}.`,
        );
      }
      this.settleTurn(record, turn, {
        kind: 'aborted',
        abortReason: 'session-stopped',
        terminationConfirmed: true,
      });
      this.finishTurn(record, turn);
    }
    this.sessions.delete(threadId);
    const nowIso = this.now().toISOString();
    record.session = {
      ...record.session,
      status: 'closed',
      updatedAt: nowIso,
    };
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: nowIso,
      method: 'session.exited',
      sessionId: threadId,
      reason: 'stopped',
    });
  }

  async listSessions(): Promise<ProviderSession[]> {
    return [...this.sessions.values()].map((record) => record.session);
  }

  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }

  async stopAll(): Promise<void> {
    try {
      await Promise.all(
        [...this.sessions.keys()].map((threadId) => this.stopSession(threadId)),
      );
    } finally {
      this.events.close();
    }
  }

  streamEvents(
    options?: AsyncEventStreamOptions,
  ): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }

  private publish(event: CanonicalRuntimeEvent): void {
    // chat-host-images: which launch this exit ends, taken now (see
    // `stampLaunchExit`).
    stampLaunchExit(event);
    this.events.push(event);
  }

  private requireSession(threadId: string): MuseSessionRecord {
    const record = this.sessions.get(threadId);
    if (!record) {
      throw new Error(`Muse session not found for thread: ${threadId}`);
    }
    return record;
  }

  private attachProcess(record: MuseSessionRecord, turn: MuseActiveTurn): void {
    let warned = false;
    const stdout = createNdjsonLineSplitter(
      (line) => this.handleStdoutLine(record, turn, line),
      {
        maxChars: MUSE_STDOUT_BUFFER_MAX_CHARS,
        onOverflow: () => {
          if (warned) return;
          warned = true;
          this.options.logger?.warn?.(
            'Muse stdout line exceeded the frame cap and was discarded.',
          );
        },
      },
    );
    turn.process.stdout.on('data', stdout.write);
    const stderr = new StringDecoder('utf8');
    turn.process.stderr.on('data', (chunk: Buffer | string) => {
      this.handleStderr(
        turn,
        typeof chunk === 'string' ? chunk : stderr.write(chunk),
      );
    });
    let over = false;
    const ended = (code: number | null) => {
      if (over) return;
      over = true;
      stdout.end();
      // A per-turn child exiting is normal; it is NOT a session exit. But the
      // turn must still close, or `hasOpenTurn` stays true forever.
      if (!turn.settled) {
        if (turn.interrupted) {
          this.settleTurn(record, turn, {
            kind: 'aborted',
            abortReason: 'interrupted',
            // The child just exited: that much is observed.
            terminationConfirmed: true,
          });
        } else if (
          turn.heldRuns > 0 &&
          code === 0 &&
          !turn.process.signalCode &&
          turn.pendingBackgroundTasks.size === 0 &&
          turn.awaitingReportTasks.size > 0 &&
          [...turn.awaitingReportTasks].every((taskId) =>
            turn.settledBeforeHold.has(taskId),
          )
        ) {
          // #2300 (conservative), for exactly the UNVERIFIED case: every
          // task the turn is held for settled BEFORE the turn was first held
          // (i.e. before the run that launched it ended), no follow-up run
          // was accepted in this hold, and muse then exited cleanly. The one
          // live capture shows muse following up a task that settles AFTER
          // that terminal, never one that settled before it — so this exit
          // is closed exactly as before #2300: a completed turn with the
          // text so far, `stop`, and no warning. Any other clean exit while
          // held (a task pending at the first terminal that then settled, or
          // a follow-up that started and was cut off) is the verified shape
          // going wrong, and gets the warning below.
          this.settleTurn(record, turn, {
            kind: 'completed',
            finishReason: 'stop',
            outputText: turn.outputText,
          });
        } else if (turn.heldRuns > 0) {
          // #2300: a held turn whose child exited without a further
          // terminal. Run 1 completed, so this is not a failed turn — and a
          // `runtime.error` would offer "Send again", re-launching the work
          // run 1 already started. `other` because nothing reported how the
          // follow-up ended: it is not a proven `stop`, so it gets no clear
          // authority (`finish-reason-authority.ts`). Any task still pending
          // is closed as unresolved by settle; the exit itself is recorded
          // by the warning.
          const signal = turn.process.signalCode;
          this.publishHeldTurnUnfinished(
            record,
            turn,
            `Muse's process exited (${
              signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
            }) before it delivered the result of background work this turn launched.`,
          );
          this.settleTurn(record, turn, {
            kind: 'completed',
            finishReason: 'other',
            outputText: turn.outputText,
          });
        } else {
          this.settleTurn(record, turn, {
            kind: 'error',
            error: {
              message: `Muse exited before reporting a terminal result (code: ${code ?? 'unknown'}).`,
              code: 'muse-exit-without-terminal',
            },
          });
        }
      }
      // The child is gone: only now is it safe to free the turn slot and drop
      // the owned-process record. Freeing at `run_terminal` (while the child
      // still runs) would let a second `muse exec` start against the same
      // `--session-id`, and would un-register a child that can still wedge.
      this.releaseOwnedChild(turn);
      this.finishTurn(record, turn);
    };
    // A turn that has its result, or that someone stopped, is over at once. A
    // turn without one waits for the last output: its result may be in there.
    turn.process.once('exit', (code) => {
      if (turn.settled || turn.interrupted) ended(code);
    });
    onExitAfterLastOutput(
      turn.process,
      [
        (closed) => turn.process.stdout.once('close', closed),
        (closed) => turn.process.stderr.once('close', closed),
      ],
      (code) => ended(code),
    );
    turn.process.on('error', (error) => {
      // A child that failed to start emits `error` and may never emit `exit`
      // (spawn ENOENT), so this path frees the slot itself.
      this.settleTurn(record, turn, {
        kind: 'error',
        error: {
          message: `Muse failed to start: ${error.message}`,
          code: 'muse-spawn-failed',
        },
      });
      this.finishTurn(record, turn);
    });
  }

  private handleStdoutLine(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
    line: string,
  ): void {
    const parsed = parseMuseLine(line);
    if (!parsed) {
      // Malformed or unshaped lines are tolerated, not fatal: a partial write
      // or a future envelope must never tear down a live turn.
      if (line.trim()) {
        this.options.logger?.warn?.(
          'Muse emitted a JSONL line Station could not parse.',
        );
      }
      return;
    }
    const effect = translateMuseRecord(parsed);
    if (effect.kind === 'ignored') return;
    if (turn.settled) return;

    if (effect.kind === 'text-delta') {
      turn.itemId ??= crypto.randomUUID();
      // #2300: the first text of a follow-up run is joined to the held
      // run's text by a paragraph break, in the stream itself, so what the
      // live transcript renders and `turn.completed.outputText` agree.
      const delta = turn.runSeparatorPending
        ? `\n\n${effect.delta}`
        : effect.delta;
      turn.runSeparatorPending = false;
      turn.runStreamedText = true;
      turn.outputText += delta;
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        method: 'content.text-delta',
        turnId: turn.turnId,
        itemId: turn.itemId,
        delta,
      });
      // `translateMuseRecord` already drops empty deltas, so reaching here is
      // verified protocol activity — never a heartbeat. Reschedules IDLE only;
      // a declared total never moves.
      this.noteVerifiedActivity(record, turn);
      return;
    }

    if (effect.kind === 'background-follow-up') {
      // #2300: muse submitted the run that reports every background task
      // settled so far, so the turn no longer owes their report; its
      // terminal can release the hold. A task that settles DURING this run
      // lands in `awaitingReportTasks` again and holds the turn for the next
      // follow-up.
      turn.awaitingReportTasks.clear();
      return;
    }

    if (effect.kind === 'task-lifecycle') {
      // #2300: a final phase for an announced background task settles its
      // row. Such a task has no `tool.*` binding (muse reports only its
      // final phase), so `observeMuseToolTask` below ignores it.
      if (turn.pendingBackgroundTasks.has(effect.taskId)) {
        this.settleBackgroundTask(record, turn, effect.taskId, effect.phase);
      }
      // #2308: muse 1.3 names the tool and its `call_id` on the tool task's
      // lifecycle records, so a start can be opened under the SAME id its
      // `tool_result` later closes (see `observeMuseToolTask`).
      const observed = observeMuseToolTask(
        turn.toolTasks,
        effect,
        MUSE_SEEN_TOOL_CALL_IDS_MAX,
      );
      if (!observed) return;
      if (observed.kind === 'cancelled') {
        this.closeCancelledTool(record, turn, observed);
        return;
      }
      if (observed.kind === 'finished') {
        // The task ended; its result is still owed and still pairs, but the
        // tool is no longer running, so it stops holding idle disarmed. A
        // result that never arrives is closed as unresolved at settle.
        if (
          turn.openToolCalls.has(observed.toolCallId) &&
          !turn.awaitingResultToolCalls.has(observed.toolCallId)
        ) {
          turn.awaitingResultToolCalls.set(
            observed.toolCallId,
            observed.outcome,
          );
          this.noteVerifiedActivity(record, turn);
        }
        return;
      }
      const start = observed;
      // At most one start per call id, and never a start for a call whose
      // result already arrived: that would reopen a finished row.
      if (
        turn.openToolCalls.has(start.toolCallId) ||
        turn.seenToolCallIds.includes(start.toolCallId)
      ) {
        return;
      }
      turn.openToolCalls.set(start.toolCallId, start.toolName);
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        method: 'tool.started',
        turnId: turn.turnId,
        itemId: `tool:${start.toolCallId}`,
        toolCallId: start.toolCallId,
        toolName: start.toolName,
      });
      // A newly started tool is verified activity, counted once per call id
      // exactly like a newly identified result.
      this.noteVerifiedActivity(record, turn);
      return;
    }

    if (effect.kind === 'tool-completed') {
      // A result that omits `correlation_facts.tool_name` still pairs with
      // the start this turn opened under its `call_id`, which named the tool
      // from muse's own `task_kind`. With no such start there is nothing to
      // name it by, so it is dropped rather than published under a guess.
      const toolName =
        effect.toolName ?? turn.openToolCalls.get(effect.toolCallId);
      if (!toolName) return;
      // At most one `tool.completed` per call id per turn: a result for a
      // call already closed (by an earlier result, or by its task reporting
      // `cancelled`) is dropped, so a replayed or late receipt cannot add a
      // second outcome row. `seenToolCallIds` is bounded (oldest-first), so
      // a call evicted from it reads as new again — the same disclosed
      // bound its idle bookkeeping has.
      if (turn.seenToolCallIds.includes(effect.toolCallId)) return;
      // Its own itemId keeps the tool row distinct from the assistant text
      // item, and matches the `tool.started` itemId for the same call.
      turn.openToolCalls.delete(effect.toolCallId);
      turn.awaitingResultToolCalls.delete(effect.toolCallId);
      const isNewToolResult = !turn.seenToolCallIds.includes(effect.toolCallId);
      const preview = projectBoundedToolOutput(effect.output);
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: record.externalThreadId,
        createdAt: this.now().toISOString(),
        method: 'tool.completed',
        turnId: turn.turnId,
        itemId: `tool:${effect.toolCallId}`,
        toolCallId: effect.toolCallId,
        toolName,
        status: effect.status,
        ...(effect.output === null ? {} : { output: preview.value }),
        ...(preview.receipt ? { outputReceipt: preview.receipt } : {}),
      });
      // Replay/duplicate completion receipts must not extend idle: only a
      // NEWLY identified tool result counts. Malformed/unknown/heartbeat
      // frames never reach this branch (`ignored` returns above).
      if (isNewToolResult) {
        if (turn.seenToolCallIds.length >= MUSE_SEEN_TOOL_CALL_IDS_MAX) {
          turn.seenToolCallIds.shift();
        }
        turn.seenToolCallIds.push(effect.toolCallId);
      }
      // #2300: after the launching call's own row closed, so its background
      // row reads after it. Opening one disarms idle, so it precedes the
      // activity note below.
      const launchedTaskId = parseMuseLaunchedBackgroundTask(
        toolName,
        effect.output,
      );
      if (launchedTaskId !== null) {
        this.announceBackgroundTask(
          record,
          turn,
          launchedTaskId,
          effect.toolCallId,
          toolName,
        );
      }
      if (isNewToolResult) {
        this.noteVerifiedActivity(record, turn);
      }
      return;
    }

    // #2300: a turn still owed a background report (a task pending, or
    // settled with no follow-up run submitted for it yet) is held; a held
    // turn's text accumulates across runs, and a terminal that is not
    // `completed` closes it honestly rather than as a failure (see the class
    // docblock).
    if (effect.completed && this.owesBackgroundReport(turn)) {
      this.appendRunTerminalText(turn, effect.text);
      this.holdTurn(turn);
      return;
    }
    if (turn.heldRuns > 0) {
      this.appendRunTerminalText(turn, effect.text);
      if (!effect.completed) {
        const terminal = this.boundedTerminalField(effect.terminal);
        const reason = this.boundedTerminalField(effect.reason);
        this.publishHeldTurnUnfinished(
          record,
          turn,
          `Muse's follow-up run ended without completing (terminal: ${terminal ?? 'unknown'}${reason ? `, reason: ${reason}` : ''}).`,
        );
      }
      this.settleTurn(record, turn, {
        kind: 'completed',
        // `stop` only for a completed terminal; otherwise muse's own
        // terminal classifies it (`cancelled` or `other`), neither of which
        // carries clear authority (`finish-reason-authority.ts`).
        finishReason: effect.finishReason,
        outputText: turn.outputText,
      });
      return;
    }

    // `run_terminal.text` is the FULL turn text, so it is used only when no
    // deltas streamed — appending it would duplicate what the transcript
    // already rendered. On the failure branch this is that text's only
    // remaining carrier (`settleTurn`'s `outputTextDetail` folds it into
    // `runtime.error.message` — archive#3450).
    const outputText =
      turn.outputText.length > 0 ? turn.outputText : (effect.text ?? undefined);
    // Bounded (archive#3450 — MUSE_TERMINAL_FIELD_MAX_CHARS):
    // `effect.terminal`/`effect.reason` are child-controlled JSONL with no
    // length cap of their own, and this message's PREFIX is not covered by
    // `outputTextDetail`'s/`stderrDetail`'s bounds.
    const boundedTerminal = this.boundedTerminalField(effect.terminal);
    const boundedReason = this.boundedTerminalField(effect.reason);
    this.settleTurn(
      record,
      turn,
      effect.completed
        ? { kind: 'completed', finishReason: effect.finishReason, outputText }
        : {
            kind: 'error',
            outputText,
            error: {
              message: `Muse turn ended without completing (terminal: ${boundedTerminal ?? 'unknown'}${boundedReason ? `, reason: ${boundedReason}` : ''}).`,
              code: 'muse-terminal-not-completed',
            },
          },
    );
  }

  /**
   * Retains a bounded stderr tail; publishes NOTHING on its own.
   *
   * muse writes to stderr on every single invocation (`muse: workspace root:
   * <path>`), so publishing a `runtime.warning` here put a content-free toast
   * in front of the user on every turn — a new noise class (Codex's
   * equivalent warning is per-SESSION). The tail is instead appended to the
   * `runtime.error` a failed turn publishes, where it is the actual
   * diagnosis, and relayed once per turn to the server log so routine stderr
   * is recorded without interrupting anyone.
   *
   * The bound matters independently: `AsyncEventQueue` clears itself on
   * overflow, so an unbounded relay of a chatty child could discard the
   * turn's real events.
   */
  private handleStderr(turn: MuseActiveTurn, chunk: string): void {
    if (!chunk.trim()) return;
    // Keep the TAIL, not the head. muse prints a routine banner
    // (`muse: workspace root: …`, plus any rules-file warning) on every
    // invocation, which is ~300 chars before a failure reason is ever
    // written — retaining the head spent the whole budget on the banner and
    // dropped the one line this error exists to carry.
    turn.stderrText = (turn.stderrText + chunk).slice(
      -MUSE_STDERR_TAIL_MAX_CHARS,
    );
    if (turn.stderrLogged) return;
    turn.stderrLogged = true;
    this.options.logger?.info?.('Muse emitted stderr output during a turn.');
  }

  /**
   * The bounded stderr tail, formatted for a terminal error message.
   *
   * Scrubbed on the way out. Canonical runtime events are persisted and
   * rendered verbatim — `redactDeep` guards the LOGGING seam, not this one —
   * and muse is the first adapter to carry raw child stderr into an event
   * payload. Auth failures are exactly the output most likely to echo a
   * credential back, so the bound here is on content as well as length.
   */
  private stderrDetail(turn: MuseActiveTurn): string {
    const tail = redactSecrets(turn.stderrText).trim();
    return tail ? ` muse stderr: ${tail}` : '';
  }

  /**
   * Bounded, SCRUBBED formatting of turn text muse had produced or reported
   * before a failure, for `runtime.error.message` (archive#3450).
   *
   * Two of the four `error`-outcome call sites compute and pass
   * `outputText` — `handleStdoutLine`'s non-`completed` `run_terminal`
   * branch and `armTurnDeadline`'s timeout — and this is the only place that
   * outcome ever reads it, since a failed turn never publishes
   * `turn.completed`. Dropping it silently would be a product regression at
   * the narrower of the two: when no `content.text-delta` streamed, a
   * non-`completed` `run_terminal.text` is the ONLY carrier of that text
   * anywhere in the event stream, and `event-store.ts`'s message-search
   * indexing reads only `turn.completed.outputText` — so a failed turn's
   * sole explanatory text would otherwise vanish from both the transcript
   * and search. When deltas DID stream, this is redundant with what the
   * durable projection already reconstructed from them, but including it is
   * harmless (bounded, same as the stderr tail below).
   *
   * `redactSecrets` (archive#3450): `stderrDetail` scrubs
   * because "auth failures are exactly the output most likely to echo a
   * credential back" — and this detail lands in the exact same
   * `runtime.error.message` string, at failure time, from a `run_terminal`
   * whose `text` muse itself produced. `turn.outputText` is already
   * published unscrubbed elsewhere (`content.text-delta`,
   * `turn.completed.outputText`), so this adds no new exposure class, but
   * leaving it unscrubbed here specifically would put unredacted text
   * immediately next to a redacted stderr tail inside one string.
   */
  private outputTextDetail(outputText: string | undefined): string {
    const trimmed = outputText?.trim();
    if (!trimmed) return '';
    // Redact BEFORE truncating, not after. Truncating first defeats the scrub
    // on a secret that straddles the cut — `slice(-500)` of a 600-char string
    // starting mid-token leaves a fragment with no `sk-` prefix, which
    // `redactSecrets` cannot match and which then publishes. Redacting first
    // also makes the bound literally true, since redaction can LENGTHEN a
    // string (`Bearer x` -> `Bearer [REDACTED]`).
    const redacted = redactSecrets(trimmed);
    const tail =
      redacted.length > MUSE_OUTPUT_TEXT_DETAIL_MAX_CHARS
        ? redacted.slice(-MUSE_OUTPUT_TEXT_DETAIL_MAX_CHARS)
        : redacted;
    return ` muse output before failure: ${tail}`;
  }

  /**
   * Bounds `effect.terminal`/`effect.reason` before they are interpolated
   * into `muse-terminal-not-completed`'s `runtime.error.message` PREFIX
   * (archive#3450 — see `MUSE_TERMINAL_FIELD_MAX_CHARS`).
   * Head-truncated, not tail: unlike `outputTextDetail`'s free-form assistant
   * text (where the most RECENT content is the more diagnostic end), these
   * are short discriminator-shaped fields, so the front of an oversized value
   * is the more legible truncation.
   *
   * Scrubbed for the same reason `outputTextDetail` and `stderrDetail` are:
   * this lands in the same `runtime.error.message`, at the same failure
   * moment, from the same `run_terminal` record — and `reason` is the field
   * an engine is most likely to fill with an auth error (`401 unauthorized
   * for key sk-…`), which is the category that motivated scrubbing at all.
   * Leaving it bare would put one unredacted segment between two redacted
   * ones in a single string.
   */
  private boundedTerminalField(value: string | null): string | null {
    if (!value) return value;
    const redacted = redactSecrets(value);
    return redacted.length > MUSE_TERMINAL_FIELD_MAX_CHARS
      ? `${redacted.slice(0, MUSE_TERMINAL_FIELD_MAX_CHARS)}…`
      : redacted;
  }

  /**
   * archive#3450: a failed turn publishes `runtime.error` ONLY — never
   * alongside `turn.completed`. Before that fix every non-aborted failure
   * path pushed BOTH events into the same `AsyncEventQueue`: the lifecycle
   * fold reads strict FIFO and lands on `failed` (the last write wins
   * there), but every OTHER consumer of the stream — the "your agent
   * finished" push notification, `engine_turn` telemetry, the
   * `turn.event.projected` receipt, and `background-tasks-store.ts`'s
   * `closeDelegate` (which no-ops once the card already read `completed`) —
   * observed the intermediate `turn.completed` first and reported success
   * for a turn that failed. See bedrock-adapter.ts's and ollama-adapter.ts's
   * `publishTurnFailure` (archive#3442), which this mirrors.
   *
   * `MuseTurnSettleOutcome`'s discriminated union (archive#3450) is
   * what makes "exactly one of `turn.aborted` / `runtime.error` /
   * `turn.completed` per turn" true here: a caller cannot construct an
   * `outcome` that is both `aborted` and `error`, so this `switch` is
   * exhaustive by construction rather than by a comment asserting every call
   * site happens to agree.
   */
  private settleTurn(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
    outcome: MuseTurnSettleOutcome,
  ): void {
    if (turn.settled) return;
    turn.settled = true;
    const nowIso = this.now().toISOString();

    // #2308: a tool this turn started but never reported a result for is
    // closed BEFORE the turn's terminal. Muse's engine run is one process
    // per turn, and once the turn settles this adapter reads nothing more
    // from it, so no result can ever reach Station for these calls. The
    // projection deliberately carries an open call past its turn
    // (station#1558), so without this the row would read "running" forever.
    // For a call still RUNNING, `unresolved` with the turn-scoped sentence
    // says exactly that: no result, fate unknown — not a failure and not a
    // cancellation. A call whose task muse already reported finished keeps
    // that verdict (see below). (A task
    // that is proposed and never starts opened no row, so it needs none.)
    const openToolCalls = [...turn.openToolCalls];
    const finishedPhases = new Map(turn.awaitingResultToolCalls);
    turn.openToolCalls.clear();
    turn.awaitingResultToolCalls.clear();
    for (const [toolCallId, toolName] of openToolCalls) {
      // A call whose task muse reported finished keeps muse's verdict; only
      // a call still RUNNING at settle has an unknown fate.
      const phase = finishedPhases.get(toolCallId);
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: record.externalThreadId,
        createdAt: nowIso,
        method: 'tool.completed',
        turnId: turn.turnId,
        itemId: `tool:${toolCallId}`,
        toolCallId,
        toolName,
        ...(phase === 'completed'
          ? { status: 'success', output: MUSE_FINISHED_NO_RESULT_OUTPUT }
          : phase === 'failed'
            ? { status: 'error', output: MUSE_FAILED_NO_RESULT_OUTPUT }
            : { status: 'unresolved', output: UNRESOLVED_TURN_TOOL_OUTPUT }),
      });
    }
    // #2300: background work still pending when the turn ends gets the same
    // closure, also BEFORE the terminal. `aborted` means Stop / stopSession,
    // which signal the child's process group: `cancelled`, with wording that
    // claims no more than was observed. Anything else (the child exited, a
    // declared budget, a follow-up terminal that did not complete) leaves
    // the task's fate unknown: `unresolved`. Settle is final for this turn —
    // the adapter reads nothing from the child after it — so nothing later
    // supersedes these rows.
    const pendingBackground = [...turn.pendingBackgroundTasks];
    turn.pendingBackgroundTasks.clear();
    turn.awaitingReportTasks.clear();
    for (const [taskId, task] of pendingBackground) {
      const rowId = museBackgroundTaskRowId(taskId);
      this.rememberSettledRow(turn, rowId);
      this.publish({
        eventId: crypto.randomUUID(),
        provider: this.provider,
        threadId: record.externalThreadId,
        createdAt: nowIso,
        method: 'tool.completed',
        turnId: turn.turnId,
        itemId: `tool:${rowId}`,
        toolCallId: rowId,
        toolName: task.toolName,
        ...(outcome.kind === 'aborted'
          ? {
              status: 'cancelled',
              output: outcome.terminationConfirmed
                ? MUSE_BACKGROUND_TASK_STOPPED_OUTPUT
                : MUSE_BACKGROUND_TASK_STOP_UNCONFIRMED_OUTPUT,
            }
          : {
              status: 'unresolved',
              output: MUSE_BACKGROUND_TASK_UNRESOLVED_OUTPUT,
            }),
      });
    }
    if (outcome.kind !== 'aborted') {
      turn.backgroundRowsClosedAtSettle = pendingBackground.length;
    }
    // Parity with the pre-#2308 schedule for a settled turn: there, the idle
    // timer was always pending at settle, so a child that lingers after its
    // terminal was reaped one idle window on. Several things now leave a
    // live turn with no idle timer — no idle bound declared (the default,
    // #2269), a tool in flight (#2308), background work pending, and a turn
    // held for its follow-up run (#2300) — so the invariant is restored here
    // directly: a turn that settles with no idle timer gets the
    // lingering-child reap, from now (the time before was the turn's, not
    // the child's). Keyed on the missing timer rather than on the reasons it
    // was missing, so a future reason to disarm idle cannot silently strand
    // a lingering child (and with it the session's slot) again. A timer that
    // already fired (a declared idle deadline that caused this settle) is
    // still set, so it is not rescheduled. If the reap ends a child whose
    // background rows were closed here, it is announced
    // (`scheduleIdleTimer`), not silent.
    if (!turn.idleTimeoutHandle) {
      this.scheduleIdleTimer(record, turn);
    }

    switch (outcome.kind) {
      case 'aborted':
        this.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId: record.externalThreadId,
          createdAt: nowIso,
          method: 'turn.aborted',
          turnId: turn.turnId,
          ...(turn.invocationId ? { invocationId: turn.invocationId } : {}),
          reason: outcome.abortReason,
        });
        break;
      case 'error':
        this.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId: record.externalThreadId,
          createdAt: nowIso,
          method: 'runtime.error',
          ...providerFailureForCode(outcome.error.code),
          severity: 'error',
          turnId: turn.turnId,
          ...(turn.invocationId ? { invocationId: turn.invocationId } : {}),
          // The bounded output-text detail and stderr tail ride the error
          // rather than a warning of their own: for a turn that died on an
          // expired key or an unknown model, this message is the ONLY
          // diagnosis the user gets, and an exit code alone names nothing.
          message: `${outcome.error.message}${this.outputTextDetail(outcome.outputText)}${outcome.omitStderr ? '' : this.stderrDetail(turn)}`,
          code: outcome.error.code,
          retriable: false,
        } satisfies ProviderRuntimeErrorEvent);
        break;
      case 'completed':
        this.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId: record.externalThreadId,
          createdAt: nowIso,
          method: 'turn.completed',
          turnId: turn.turnId,
          ...(turn.invocationId ? { invocationId: turn.invocationId } : {}),
          finishReason: outcome.finishReason,
          ...(outcome.outputText === undefined
            ? {}
            : { outputText: outcome.outputText }),
        });
        break;
      default: {
        // Exhaustiveness check: a new `MuseTurnSettleOutcome` variant that
        // isn't handled above fails the build here, not at runtime.
        const unhandled: never = outcome;
        throw new Error(
          `Unhandled Muse turn settle outcome: ${JSON.stringify(unhandled)}`,
        );
      }
    }

    adapterTurnDuration.record(Date.now() - turn.startedAt, {
      provider: this.provider,
    });
    providerOps.add(1, {
      operation: 'adapter-turn-complete',
      provider: this.provider,
    });

    if (!record.stopped) {
      record.session = {
        ...record.session,
        status: outcome.kind === 'error' ? 'error' : 'ready',
        updatedAt: nowIso,
      };
    }
  }

  /**
   * Idempotent slot release, run when the child is GONE (exit or spawn error)
   * or after termination is confirmed — never merely because the turn
   * settled. It drops the owned-process registry record, clears both
   * per-turn deadlines, and frees the session's single turn slot.
   */
  private finishTurn(record: MuseSessionRecord, turn: MuseActiveTurn): void {
    this.clearTurnTimers(turn);
    // Deliberately does NOT release the owned-process record. Freeing the turn
    // slot is a usability act (the session must not stay blocked by a wedged
    // child); un-registering the child is a safety act, and is only correct
    // once the child is actually gone. `terminateProcessTree` can fail to
    // confirm exit after SIGKILL, and Node emits `error` post-spawn too, so
    // releasing on those paths would hand Station's crash cleanup an orphan it
    // can no longer see. Release happens in the `exit` handler alone — which
    // still fires if the survivor exits later.
    if (record.activeTurn === turn) {
      record.activeTurn = undefined;
    }
    turn.resolveSlotReleased();
  }

  /** Drops the owned-process record. Only ever called once the child exited. */
  private releaseOwnedChild(turn: MuseActiveTurn): void {
    turn.release?.();
    turn.release = undefined;
  }

  /**
   * Arms the per-turn deadlines.
   *
   * - TOTAL is armed only when the server declared a budget
   *   (`turnTimeoutMs`), once, and never rescheduled. With no declaration a
   *   live turn is never ended on a Station-chosen schedule; a wedged child
   *   is visible as silence and stopped by the user.
   * - IDLE is armed only when the server declared an idle bound
   *   (`turnIdleTimeoutMs`); with none (the default, #2269) a silent live
   *   turn is surfaced as silence and stopped by the user. When declared it
   *   is rescheduled by verified protocol activity alone
   *   (`noteVerifiedActivity`) and is not armed while a tool is in flight.
   *   Malformed/unknown/heartbeat/stderr frames and duplicate completion
   *   receipts never touch it.
   *
   * Both settle with a terminal event FIRST — so the reason the user sees is
   * the deadline, not a downstream "exited before reporting a terminal
   * result" — and the child is then terminated and the slot freed, in the
   * same settle→terminate→finish order as before.
   */
  /**
   * Settles a deadline-killed turn, then terminates the child and frees the
   * slot ONLY once termination is confirmed — the same semantics as
   * `interruptTurn`'s `termination-unconfirmed` path. The original code
   * freed the slot in `.finally`, so an unconfirmed kill let a replacement
   * `muse exec` start against the same `--session-id` while the old child
   * could still be alive. On the unconfirmed path only the timers are
   * cleared; the slot stays held until the late `exit` handler releases and
   * frees it exactly once. The `activeTurn` guard keeps a late callback for
   * a superseded turn from touching its replacement's timers or slot.
   */
  private settleTimeoutTurn(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
    outcome: MuseTurnSettleOutcome,
  ): void {
    this.settleTurn(record, turn, outcome);
    void this.terminateTurn(turn).then((confirmed) => {
      if (record.activeTurn !== turn) return;
      if (confirmed) {
        this.finishTurn(record, turn);
      } else {
        this.clearTurnTimers(turn);
      }
    });
  }

  /** Clears both per-turn deadlines without freeing the slot. Idempotent. */
  private clearTurnTimers(turn: MuseActiveTurn): void {
    if (turn.totalTimeoutHandle) {
      clearTimeout(turn.totalTimeoutHandle);
      turn.totalTimeoutHandle = undefined;
    }
    if (turn.idleTimeoutHandle) {
      clearTimeout(turn.idleTimeoutHandle);
      turn.idleTimeoutHandle = undefined;
    }
  }

  private armTurnDeadlines(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
  ): void {
    const totalLimitMs = turn.totalLimitMs;
    if (totalLimitMs !== undefined) {
      const totalHandle = setTimeout(() => {
        // #2300: a held turn is closed without `runtime.error` even by a
        // declared budget; the warning records why it ended.
        if (turn.heldRuns > 0) {
          this.publishHeldTurnUnfinished(
            record,
            turn,
            `Muse did not finish within the turn budget of ${formatMuseDuration(totalLimitMs)} declared for it, so Station stopped it before it delivered the result of background work this turn launched.`,
          );
          this.settleTimeoutTurn(record, turn, {
            kind: 'completed',
            finishReason: 'other',
            outputText: turn.outputText,
          });
          return;
        }
        this.settleTimeoutTurn(record, turn, {
          kind: 'error',
          outputText: turn.outputText.length > 0 ? turn.outputText : undefined,
          omitStderr: true,
          error: {
            message: `Muse did not finish the turn within the ${totalLimitMs}ms turn budget declared for it, so Station stopped it.`,
            code: MUSE_TURN_TOTAL_TIMEOUT_CODE,
          },
        });
      }, totalLimitMs);
      // A pending deadline must never be the reason the process stays alive.
      totalHandle.unref?.();
      turn.totalTimeoutHandle = totalHandle;
    }
    this.armIdleDeadline(record, turn);
  }

  /**
   * (Re)arms the declared idle deadline `idleLimitMs` from now; a no-op when
   * none was declared. Called once at turn start and again on every verified
   * protocol activity. Never called for
   * anything else — notably never for approval state (muse has no approval
   * channel) and never by the total path.
   *
   * While a tool is in flight (an open call whose muse task has not reached
   * `completed`/`failed`/`cancelled`) the deadline is cleared and NOT
   * re-armed: a running tool is known work, however long it runs. The task
   * finishing, or its result, is verified activity and re-arms it.
   */
  private armIdleDeadline(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
  ): void {
    if (turn.idleTimeoutHandle) {
      clearTimeout(turn.idleTimeoutHandle);
      turn.idleTimeoutHandle = undefined;
    }
    if (turn.settled) return;
    // #2269: no declared idle bound (the default) means a silent live turn is
    // never ended by Station. It is surfaced as silence instead — the stall
    // watchdog's `progressSilence` keys on the same parent-visible events —
    // and the user decides whether to Stop it.
    if (turn.idleLimitMs === undefined) return;
    if (this.hasToolInFlight(turn)) return;
    // #2300: pending background work is known work too, and owner decision
    // 2 gives a held turn no post-terminal budget: it runs until muse
    // finishes it or the user presses Stop.
    if (turn.pendingBackgroundTasks.size > 0) return;
    if (turn.heldRuns > 0) return;
    this.scheduleIdleTimer(record, turn);
  }

  /** True while any open call's muse task has not yet finished. */
  private hasToolInFlight(turn: MuseActiveTurn): boolean {
    return turn.openToolCalls.size > turn.awaitingResultToolCalls.size;
  }

  /**
   * Starts the per-turn idle timer from now: on a live turn, the declared
   * idle bound (`idleLimitMs`, called from `armIdleDeadline` only when one was
   * declared); on a settled turn, the lingering-child reap
   * (`lingeringChildReapMs`, called from `settleTurn`). A live turn's timer
   * that is still pending when the turn settles keeps running and reaps
   * instead. On a settled turn the callback only reaps the lingering child —
   * announced with a `runtime.warning` when settle closed background rows
   * (#2300).
   */
  private scheduleIdleTimer(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
  ): void {
    const idleLimitMs = turn.settled
      ? turn.lingeringChildReapMs
      : turn.idleLimitMs;
    if (idleLimitMs === undefined) return;
    const handle = setTimeout(() => {
      const lastActivityIso = new Date(turn.lastProgressAt).toISOString();
      if (turn.settled) {
        this.reapSettledChild(record, turn, idleLimitMs, lastActivityIso);
        return;
      }
      this.settleTimeoutTurn(record, turn, {
        kind: 'error',
        outputText: turn.outputText.length > 0 ? turn.outputText : undefined,
        omitStderr: true,
        error: {
          message: `Muse turn was idle for ${idleLimitMs}ms, the idle bound declared for it, with no verified protocol activity and no tool reported running (last activity at ${lastActivityIso}), so Station stopped it.`,
          code: MUSE_TURN_IDLE_TIMEOUT_CODE,
        },
      });
    }, idleLimitMs);
    handle.unref?.();
    turn.idleTimeoutHandle = handle;
  }

  /**
   * #2300: the run reached a completed `run_terminal` while background work
   * is pending, so the turn stays open for muse's follow-up run. Its text
   * becomes a new item, joined to what came before by a paragraph break.
   * Idle stays disarmed (`armIdleDeadline`) while the work is pending.
   */
  private holdTurn(turn: MuseActiveTurn): void {
    // A turn held only because a settled task is still owed its report may
    // have idle armed from run 1's activity; a held turn has no idle bound.
    if (turn.idleTimeoutHandle) {
      clearTimeout(turn.idleTimeoutHandle);
      turn.idleTimeoutHandle = undefined;
    }
    turn.heldRuns += 1;
    turn.itemId = undefined;
    turn.runStreamedText = false;
    turn.runSeparatorPending = turn.outputText.length > 0;
  }

  /**
   * #2300: true while the turn is owed a background report: a task is still
   * pending, or settled without a follow-up run having reported it yet.
   */
  private owesBackgroundReport(turn: MuseActiveTurn): boolean {
    return (
      turn.pendingBackgroundTasks.size > 0 || turn.awaitingReportTasks.size > 0
    );
  }

  /**
   * #2300: records why a held turn ended without muse delivering its
   * background result, before the turn's own `turn.completed`. The turn is
   * never closed with `runtime.error` (see the class docblock), so this
   * warning is the durable record of the terminal, reason, or exit code:
   * persisted in the event log and shown in the session diagnostics log,
   * toasted live, not rendered in the transcript.
   */
  private publishHeldTurnUnfinished(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
    message: string,
  ): void {
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: record.externalThreadId,
      createdAt: this.now().toISOString(),
      method: 'runtime.warning',
      severity: 'warning',
      turnId: turn.turnId,
      code: MUSE_HELD_TURN_UNFINISHED_CODE,
      message,
    });
  }

  /**
   * Reaps a child still running after its turn settled (the #2328 parity
   * reap). Silent when nothing the turn knew of could still be running in
   * it; announced when settle closed background rows as unresolved (#2300),
   * with wording that depends on whether termination was confirmed. Frees
   * the slot only once termination is confirmed, as `settleTimeoutTurn`
   * does.
   */
  private reapSettledChild(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
    idleLimitMs: number,
    lastActivityIso: string,
  ): void {
    const announce = turn.backgroundRowsClosedAtSettle > 0;
    void this.terminateTurn(turn).then((confirmed) => {
      if (announce) {
        this.publish({
          eventId: crypto.randomUUID(),
          provider: this.provider,
          threadId: record.externalThreadId,
          createdAt: this.now().toISOString(),
          method: 'runtime.warning',
          severity: 'warning',
          turnId: turn.turnId,
          code: MUSE_LINGERING_CHILD_REAPED_CODE,
          message: confirmed
            ? `Muse was still running ${formatMuseDuration(idleLimitMs)} after its turn ended, with background work from that turn unreported (last activity at ${lastActivityIso}), so Station stopped its process group. Whether that work stopped with it was not separately confirmed.`
            : `Muse was still running ${formatMuseDuration(idleLimitMs)} after its turn ended, with background work from that turn unreported (last activity at ${lastActivityIso}). Station tried to stop its process but could not confirm it stopped, so that work may still be running.`,
        });
      }
      if (record.activeTurn !== turn) return;
      if (confirmed) {
        this.finishTurn(record, turn);
      } else {
        this.clearTurnTimers(turn);
      }
    });
  }

  /**
   * #2300: logs a send refusal with its thread id — kept out of the error
   * text, which a client queue shows to the user verbatim — and returns
   * the error for the caller to throw.
   */
  private refuseSend(threadId: string, error: Error): Error {
    this.options.logger?.warn?.(
      `Muse refused a send for thread ${threadId}: ${error.message}`,
    );
    return error;
  }

  /**
   * #2300: waits, bounded by
   * {@link MUSE_SETTLED_CHILD_EXIT_WAIT_MS}, for a settled turn's child to
   * exit and free the slot. Resolves either way; the caller re-checks.
   */
  private async waitForSlotRelease(turn: MuseActiveTurn): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        turn.slotReleased,
        new Promise<void>((resolve) => {
          timer = setTimeout(
            resolve,
            this.options.settledChildExitWaitMs ??
              MUSE_SETTLED_CHILD_EXIT_WAIT_MS,
          );
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * #2300: folds a run's `run_terminal.text` into the turn text of a held
   * turn. That text is the run's FULL text, so it is appended only when the
   * run streamed none — the same rule the single-run path follows.
   */
  private appendRunTerminalText(
    turn: MuseActiveTurn,
    text: string | null,
  ): void {
    if (turn.runStreamedText || !text) return;
    turn.outputText += turn.runSeparatorPending ? `\n\n${text}` : text;
    turn.runSeparatorPending = false;
  }

  /**
   * #2300: opens the row for a background task a `workflow` result
   * announced. Idempotent per task id, including after it settled, so a
   * replayed launch result cannot reopen a finished row.
   */
  private announceBackgroundTask(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
    taskId: string,
    toolCallId: string,
    toolName: string,
  ): void {
    const rowId = museBackgroundTaskRowId(taskId);
    if (
      turn.pendingBackgroundTasks.has(taskId) ||
      turn.seenToolCallIds.includes(rowId)
    ) {
      return;
    }
    if (turn.pendingBackgroundTasks.size >= MUSE_PENDING_BACKGROUND_TASKS_MAX) {
      this.options.logger?.warn?.(
        `Muse launched more than ${MUSE_PENDING_BACKGROUND_TASKS_MAX} background tasks in one turn; the rest are not tracked and do not hold the turn open.`,
      );
      return;
    }
    // Not the launching tool's own name: this row is not a second call of
    // it, and per-name tool counts (turn provenance) must not read it so.
    const rowToolName = `${toolName}_background`;
    turn.pendingBackgroundTasks.set(taskId, {
      toolCallId,
      toolName: rowToolName,
      announcedAt: Date.now(),
    });
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: record.externalThreadId,
      createdAt: this.now().toISOString(),
      method: 'tool.started',
      turnId: turn.turnId,
      itemId: `tool:${rowId}`,
      toolCallId: rowId,
      toolName: rowToolName,
    });
  }

  /**
   * #2300: settles a background task's row from muse's own final phase.
   * Non-final phases are ignored. Verified activity: with nothing else
   * pending, idle re-arms from here for the follow-up run.
   */
  private settleBackgroundTask(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
    taskId: string,
    phase: string,
  ): void {
    const status =
      phase === 'completed'
        ? ('success' as const)
        : phase === 'failed'
          ? ('error' as const)
          : phase === 'cancelled'
            ? ('cancelled' as const)
            : undefined;
    if (!status) return;
    const task = turn.pendingBackgroundTasks.get(taskId);
    if (!task) return;
    turn.pendingBackgroundTasks.delete(taskId);
    // Muse reports every settled task in a follow-up run; until one has,
    // the turn is still owed that report (`owesBackgroundReport`).
    turn.awaitingReportTasks.add(taskId);
    if (turn.heldRuns === 0) turn.settledBeforeHold.add(taskId);
    const rowId = museBackgroundTaskRowId(taskId);
    this.rememberSettledRow(turn, rowId);
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: record.externalThreadId,
      createdAt: this.now().toISOString(),
      method: 'tool.completed',
      turnId: turn.turnId,
      itemId: `tool:${rowId}`,
      toolCallId: rowId,
      toolName: task.toolName,
      status,
      output:
        status === 'success'
          ? MUSE_BACKGROUND_TASK_COMPLETED_OUTPUT
          : status === 'error'
            ? MUSE_BACKGROUND_TASK_FAILED_OUTPUT
            : MUSE_BACKGROUND_TASK_CANCELLED_OUTPUT,
    });
    this.noteVerifiedActivity(record, turn);
  }

  /** Records a closed row id so nothing can reopen it (bounded, oldest-first). */
  private rememberSettledRow(turn: MuseActiveTurn, rowId: string): void {
    if (turn.seenToolCallIds.includes(rowId)) return;
    if (turn.seenToolCallIds.length >= MUSE_SEEN_TOOL_CALL_IDS_MAX) {
      turn.seenToolCallIds.shift();
    }
    turn.seenToolCallIds.push(rowId);
  }

  /**
   * Closes a started tool whose muse task reported `cancelled` (see
   * `observeMuseToolTask`). Published as `cancelled` because that is the
   * outcome muse itself reported — not a failure nothing observed, and not
   * `unresolved`, which asserts that no verdict arrived. The call leaves
   * `openToolCalls`, so the idle deadline re-arms once nothing else is in
   * flight; the cancel is itself verified activity. It is also recorded as
   * seen, so a later start for the same `call_id` cannot reopen the row.
   */
  private closeCancelledTool(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
    tool: { toolName: string; toolCallId: string },
  ): void {
    if (!turn.openToolCalls.delete(tool.toolCallId)) return;
    turn.awaitingResultToolCalls.delete(tool.toolCallId);
    this.publish({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: record.externalThreadId,
      createdAt: this.now().toISOString(),
      method: 'tool.completed',
      turnId: turn.turnId,
      itemId: `tool:${tool.toolCallId}`,
      toolCallId: tool.toolCallId,
      toolName: tool.toolName,
      status: 'cancelled',
      output: MUSE_CANCELLED_TOOL_OUTPUT,
    });
    if (!turn.seenToolCallIds.includes(tool.toolCallId)) {
      if (turn.seenToolCallIds.length >= MUSE_SEEN_TOOL_CALL_IDS_MAX) {
        turn.seenToolCallIds.shift();
      }
      turn.seenToolCallIds.push(tool.toolCallId);
    }
    this.noteVerifiedActivity(record, turn);
  }

  /**
   * Records verified protocol activity and reschedules the IDLE deadline
   * only. Callers are `handleStdoutLine`'s text-delta, new-tool-start,
   * tool-task-finished and new-tool-result branches, `closeCancelledTool`,
   * and `settleBackgroundTask` (#2300)
   * — i.e. facts the child actually emitted — never stderr noise, malformed
   * lines, heartbeats, or duplicate receipts.
   */
  private noteVerifiedActivity(
    record: MuseSessionRecord,
    turn: MuseActiveTurn,
  ): void {
    if (turn.settled) return;
    if (record.activeTurn !== turn) return;
    turn.lastProgressAt = Date.now();
    this.armIdleDeadline(record, turn);
  }

  private terminateTurn(turn: MuseActiveTurn): Promise<boolean> {
    if (turn.terminationPromise) return turn.terminationPromise;
    const operation = this.terminateProcess(turn.process)
      .then(() => true)
      .catch((error: unknown) => {
        this.options.logger?.warn?.(
          `Muse turn process termination was not confirmed: ${errorMessage(error)}`,
        );
        // #2300: a later send must not be told this slot frees itself.
        turn.terminationUnconfirmed = true;
        return false;
      })
      .finally(() => {
        if (turn.terminationPromise === operation) {
          turn.terminationPromise = undefined;
        }
      });
    turn.terminationPromise = operation;
    return operation;
  }
}
