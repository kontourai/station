/**
 * GitHub Copilot through the Copilot SDK: a vendor-native Station engine,
 * behind the `copilot-sdk-engine` Feature Preview
 * (docs/decisions/copilot-sdk-engine.md). The existing ACP built-in
 * (`copilot --acp`) is a separate connection and is unchanged.
 *
 * One Copilot runtime per Station session: the SDK spawns the person's own
 * installed Copilot CLI in headless stdio mode, with Station's child
 * environment and the session's own TMPDIR. How each SDK capability binds to
 * a generic Station seam:
 *
 * - create/resume: `createSession` / `resumeSession`; the resume cursor is
 *   `{ copilotSessionId }`, scoped by `nativeResumeBindingKey` to the
 *   runtime's configuration home. A session whose runtime did not apply
 *   `permissionMode: 'manual'` is refused.
 * - turns: `send({ mode: 'enqueue', clientTurnId })`; a turn ends on the
 *   `session.idle` after its own `user.message`, or on a root
 *   `session.error` for its message (the SDK's own `sendAndWait` matching).
 * - steer: `send({ mode: 'immediate' })` into the running turn.
 * - interrupt: `abort()`, confirmed by the turn's own `session.idle`.
 * - approvals: `onPermissionRequest` → `request.opened` / `respondToRequest`
 *   (`copilot-sdk-approval.ts`); the mode is derived again on every turn.
 * - rewind: `session.history.rewind` at the turn's `user.message` event id,
 *   restoring captured files (`enableFileChangeTracking`).
 * - subagents, usage, MCP status, reroutes: `copilot-sdk-events.ts`.
 * - MCP reconnect: `session.mcp.restartServer`.
 * - Station tools (#6067): a chat's default orchestration tools go out as one
 *   HTTP MCP server in `SessionConfig.mcpServers`, on a credential held to
 *   that list (`station-default-tools-mcp.ts`), and are kept only when the
 *   runtime then lists the server as configured.
 * - runtime death: the connection watch settles the turn and ends the session.
 *
 * Every entry point that starts work selects the preview again, so turning
 * it off stops new sessions and new turns at once. Stop, interrupt and
 * answering an open request stay available so nothing is stranded.
 */

import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  ModelInfo,
  PermissionRequest,
  PermissionRequestResult,
  ResumeSessionConfig,
  SessionConfig,
  SessionEvent,
} from '@github/copilot-sdk';
import { engineId } from '@kontourai/station-contracts/agent-identity';
import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import type { EngineCommandOutcome } from '@kontourai/station-contracts/engine-commands';
import {
  ACP_SESSION_REWOUND_CODE,
  type ApprovalMode,
  type CapabilityUndelivered,
  ENGINE_APPROVAL_DECISIONS,
  type ModelLaunchCapabilities,
  NATIVE_RESUME_BINDING_METADATA_KEY,
  PROVIDER_COPILOT_SDK,
  readApprovalMode,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  SESSION_REWIND_AFFECTED_PATHS_MAX,
  type SessionLiveContinuity,
  type SessionRewindOutcome,
  type StationConfinement,
} from '@kontourai/station-contracts/provider';
import {
  FEATURE_PREVIEW_DISABLED_CODE,
  SESSION_RECOVERY_FAILED_CODE,
  SESSION_START_IN_FLIGHT_CODE,
} from '@kontourai/station-contracts/provider-failure';
import type {
  EngineMcpServerStatus,
  ProviderRuntimeErrorBody,
  ProviderRuntimeEvent,
} from '@kontourai/station-contracts/runtime-events';
import type { Prerequisite } from '@kontourai/station-contracts/tool';
import type { DestructiveRequestGuard } from '../../security/destructive-request-guard.js';
import {
  assertEngineAllowedByManagedPolicy,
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
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { ensureEngineSpawnTmpDir } from '../../services/infra/engine-spawn-tmpdir.js';
import {
  commitEngineLaunch,
  engineSessionTmpDir,
  stampLaunchExit,
} from '../../services/infra/session-tmpdir.js';
import { agentCapabilityUndelivered } from '../../telemetry/metrics.js';
import { childProcessEnvironment } from '../../utils/child-process-environment.js';
import { errorMessage } from '../../utils/error-message.js';
import type { Logger } from '../../utils/logger.js';
import type {
  BuiltinProviderAdapterMetadata,
  ProviderAdapterShape,
} from '../adapter-shape.js';
import {
  AttachmentInputUnsupportedError,
  type ProviderInterruptTurnResult,
  type ProviderSendTurnInput,
  type ProviderSession,
  type ProviderSessionStartInput,
  ProviderTurnEndedError,
  type ProviderTurnStartResult,
  SendTurnRefusedError,
  SessionRewindingError,
  SessionStartRefusedError,
} from '../adapter-shape.js';
import {
  buildCliRuntimePrerequisites,
  findCliBinary,
  resolveAugmentedPathSync,
  runCliCommand,
} from '../auth/cli-auth.js';
import { providerFailureForCode } from '../provider-failure.js';
import {
  AsyncEventQueue,
  type AsyncEventStreamOptions,
} from '../sessions/async-event-queue.js';
import {
  assertExecutionOverrideDelivery,
  mergeCapabilityDeliveryMetadata,
} from './capability-delivery-metadata.js';
import {
  type CopilotAppliedApprovalMode,
  copilotAppliedApprovalMode,
  copilotManagedApprovalRequired,
  copilotModeAllows,
  copilotPermissionResult,
  copilotPermissionView,
  copilotRealPath,
  copilotSessionGrantKey,
} from './copilot-sdk-approval.js';
import {
  type CopilotEventBody,
  CopilotSdkEventTranslator,
} from './copilot-sdk-events.js';
import {
  type CopilotSdkClientFactory,
  type CopilotSdkClientPort,
  type CopilotSdkLaunch,
  type CopilotSdkSessionPort,
  createCopilotSdkClient,
} from './copilot-sdk-port.js';
import { nativeResumeBindingKey } from './native-resume-binding.js';
import {
  mintStationDefaultToolsServer,
  STATION_DEFAULT_TOOLS_SERVER_NAME,
  type StationDefaultToolsMcpOptions,
  type StationDefaultToolsServer,
  stationDefaultToolsAbsent,
  stationDefaultToolsRequest,
} from './station-default-tools-mcp.js';

const COPILOT_SDK_DISPLAY_NAME = 'GitHub Copilot (SDK)';
const PREVIEW_DISABLED_MESSAGE =
  'Turn on GitHub Copilot through the Copilot SDK in Settings → Advanced → Feature previews.';
/** What `engine-mcp.status` says when a chat's Station tools are not attached. */
const STATION_TOOLS_NOT_CONFIGURED =
  'This GitHub Copilot CLI did not take the MCP server Station passed, so this chat has no Station tools. Update the GitHub Copilot CLI, then start a new chat.';
const STATION_TOOLS_UNPREPARED =
  'Station could not prepare its tools for this chat. Start a new chat to try again.';

/** How long an interrupt waits for the runtime's own `session.idle`. */
const COPILOT_SDK_INTERRUPT_SETTLE_MS = 10_000;
/** How long a new session's runtime gets to list its configured MCP servers. */
const COPILOT_SDK_STATION_TOOLS_CONFIRM_MS = 10_000;
/** How long a model catalogue read is reused. */
const MODEL_CATALOG_TTL_MS = 5 * 60_000;
/** Translated events that only mean something inside a running turn. */
const TURN_OUTPUT_METHODS: ReadonlySet<string> = new Set([
  'content.text-delta',
  'content.reasoning-delta',
  'tool.started',
  'tool.completed',
]);
/** Restored file paths a failed rewind's message names. */
const REWIND_FAILURE_PATHS_SHOWN = 5;

const COPILOT_SDK_MODEL_LAUNCH: ModelLaunchCapabilities = {
  defaultAtStart: 'engine-selected',
  omissionAtResume: 'retain-session-model',
  omissionPerTurn: 'retain-session-model',
  overrideAtStart: true,
  overrideAtResume: true,
  overridePerTurn: false,
};

type CopilotLogger = Pick<Logger, 'warn' | 'info'>;

interface CopilotSdkAdapterOptions {
  /** #256: refuses a home or root wipe before any mode or grant answers. */
  guardCommand?: DestructiveRequestGuard;
  /** The `copilot-sdk-engine` preview; selected at every entry point. */
  preview: FeaturePreviewSelector;
  clientFactory?: CopilotSdkClientFactory;
  /** Resolves the Copilot CLI to launch, or `null` when none is installed. */
  resolveCliPath?: () => string | null;
  getConnectionLaunch?: () => Promise<{ binaryPath?: unknown }>;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  newId?: () => string;
  logger?: CopilotLogger;
  interruptSettleMs?: number;
  /** Only for the readiness tests: replaces running `copilot --version`. */
  findBinary?: (command: string) => string | null;
  /**
   * #6067: mints the session credential for a chat's default Station tools,
   * held to the list given (`station-default-tools-mcp.ts`). Absent: no
   * Copilot SDK session gets Station tools.
   */
  mintStationControlMcpAuth?: StationDefaultToolsMcpOptions['mintStationControlMcpAuth'];
  /** Revokes it: on stop, a failed start, and when the runtime did not take the server. */
  revokeStationControlMcpAuth?: StationDefaultToolsMcpOptions['revokeStationControlMcpAuth'];
  /** How long the runtime gets to list its configured MCP servers. */
  stationToolsConfirmMs?: number;
}

/** The resume cursor this adapter writes and reads. */
interface CopilotResumeCursor {
  copilotSessionId: string;
}

function readResumeCursor(value: unknown): CopilotResumeCursor | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const id = (value as { copilotSessionId?: unknown }).copilotSessionId;
  return typeof id === 'string' && id.length > 0 && id.length <= 256
    ? { copilotSessionId: id }
    : undefined;
}

interface PendingPermission {
  /** Answered for this call only; no session grant is kept. */
  singleCall?: true;
  request: PermissionRequest;
  managed: boolean;
  resolve: (result: PermissionRequestResult) => void;
}

/**
 * Whether a model call (`assistant.usage`'s `interactionType`) is the root
 * agent's own reply. A session-level call carries no `agentId` but is not the
 * reply: a sampling request an engine tool made, background work or a
 * compaction ends at its own limit and says nothing about the reply. Absent:
 * the runtime did not classify the call, which is how an ordinary reply
 * arrives. A class this build does not know is not read.
 */
function isReplyInteraction(interactionType: string | undefined): boolean {
  return (
    interactionType === undefined ||
    interactionType === 'conversation-agent' ||
    interactionType === 'conversation-user'
  );
}

interface ActiveTurn {
  turnId: string;
  /** The runtime echoed this turn's `user.message` (its `clientTurnId`). */
  consumed: boolean;
  /**
   * The submitted message's id (from `send()`, or its `user.message` echo),
   * which `session.error` and `session.warning` name as their origin.
   */
  messageId?: string;
  /** An interrupt was asked for: an aborted idle ends the turn even unechoed. */
  interruptRequested: boolean;
  /**
   * The finish reason the runtime reported for the root agent's latest model
   * call (`assistant.usage`'s `finishReason`, in the OpenAI vocabulary). A
   * turn whose last call ended `length` stopped at the output limit.
   */
  lastFinishReason?: string;
  settled: Promise<void>;
  settle: () => void;
}

interface CopilotSessionRecord {
  session: ProviderSession;
  client: CopilotSdkClientPort;
  copilot: CopilotSdkSessionPort;
  cwd: string;
  /** The working directory's real path; approvals compare against it. */
  /** `undefined` when it cannot be resolved: then every read and write asks. */
  realCwd: string | undefined;
  /** The mode the last turn (or the start) asked for, before confinement. */
  requestedMode: ApprovalMode | undefined;
  /** The mode answering requests now (`copilotAppliedApprovalMode`). */
  mode: CopilotAppliedApprovalMode;
  grants: Set<string>;
  translator: CopilotSdkEventTranslator;
  pending: Map<string, PendingPermission>;
  activeTurn?: ActiveTurn;
  /** Station turn id → the id of its `user.message` event (the rewind point). */
  rewindPoints: Map<string, string>;
  turnOrder: string[];
  rewinding: boolean;
  stopWatch: () => void;
  ended: boolean;
  /** A Station Control credential is live for this session; revoked when it ends. */
  stationToolsCredential: boolean;
  /**
   * Why this chat's Station tools were not attached, as `engine-mcp.status`
   * shows it. Restated on every complete report from the runtime, which
   * does not know the server.
   */
  stationToolsNote?: EngineMcpServerStatus;
  /**
   * Terminal signals (a policy block or a root error) for a message id the
   * running turn has not learned yet: `send()` resolves after the runtime
   * admits the message, and the signal can arrive first.
   */
  earlyTerminals: Map<string, string>;
}

/** Strictness of an applied mode: a lower rank asks a person for more. */
const MODE_RANK: Record<CopilotAppliedApprovalMode, number> = {
  ask: 0,
  auto: 1,
  never: 2,
};

/**
 * On Windows an npm-installed `copilot` is a `.cmd` shim, which the SDK
 * cannot spawn. Its package entry beside it is a `.js` file the SDK runs with
 * Node (`@github/copilot` declares `bin: { copilot: "npm-loader.js" }`).
 */
export function resolveCopilotCliLaunchPath(found: string): string | null {
  if (!/\.(cmd|bat|ps1)$/i.test(found)) return found;
  const entry = join(
    dirname(found),
    'node_modules',
    '@github',
    'copilot',
    'npm-loader.js',
  );
  return existsSync(entry) ? entry : null;
}

function defaultResolveCliPath(program: EngineProgram): string | null {
  const found = program.command && findCliBinary(program.command);
  return found ? resolveCopilotCliLaunchPath(found) : null;
}

/** The configuration home the runtime keeps sessions in (`COPILOT_HOME`). */
function copilotHome(env: NodeJS.ProcessEnv): string {
  return env.COPILOT_HOME || join(homedir(), '.copilot');
}

export class CopilotSdkAdapter implements ProviderAdapterShape {
  readonly provider = PROVIDER_COPILOT_SDK;
  readonly metadata: BuiltinProviderAdapterMetadata = {
    approvalDecisions: ENGINE_APPROVAL_DECISIONS['copilot-sdk'],
    displayName: COPILOT_SDK_DISPLAY_NAME,
    description:
      'GitHub Copilot through the Copilot SDK, over your installed Copilot CLI (Feature Preview).',
    capabilities: [
      'agent-runtime',
      'session-lifecycle',
      'external-process',
      'approvals',
    ],
    builtin: true,
    engineId: engineId(PROVIDER_COPILOT_SDK),
    durability: STEERING_ENGINE_DURABILITY,
    continuity: {
      resume: 'same-session',
      fork: 'none',
      rewind: 'in-place',
      nativeReturn: 'same-binding',
      // `preflightStart` refuses a resume without its recorded binding.
      recoveryBinding: 'required',
    },
    modelLaunch: COPILOT_SDK_MODEL_LAUNCH,
    approvalAcknowledgement: 'in-process',
  };

  private readonly events = new AsyncEventQueue<ProviderRuntimeEvent>();
  private readonly sessions = new Map<string, CopilotSessionRecord>();
  /** Threads whose start is between its first check and its record. */
  private readonly starting = new Set<string>();
  private readonly clientFactory: CopilotSdkClientFactory;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly interruptSettleMs: number;
  private readonly stationToolsConfirmMs: number;
  private modelCatalog?: { at: number; models: ModelInfo[] };

  constructor(private readonly options: CopilotSdkAdapterOptions) {
    this.clientFactory = options.clientFactory ?? createCopilotSdkClient;
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => crypto.randomUUID());
    this.interruptSettleMs =
      options.interruptSettleMs ?? COPILOT_SDK_INTERRUPT_SETTLE_MS;
    this.stationToolsConfirmMs =
      options.stationToolsConfirmMs ?? COPILOT_SDK_STATION_TOOLS_CONFIRM_MS;
  }

  /** Selects the preview now; never cached (also read by native adoption). */
  previewEnabled(): boolean {
    return this.options.preview.select({
      enabled: () => true,
      disabled: () => false,
    });
  }

  private publish(
    threadId: string,
    turnId: string | undefined,
    body: CopilotEventBody,
  ): void {
    const event = {
      eventId: this.newId(),
      provider: this.provider,
      threadId,
      createdAt: this.now().toISOString(),
      ...(turnId ? { turnId } : {}),
      ...body,
    } as ProviderRuntimeEvent;
    // Lets the session's own TMPDIR be removed once its launch has exited.
    stampLaunchExit(event);
    this.events.push(event);
  }

  private bindingKey(): string {
    return nativeResumeBindingKey(
      PROVIDER_COPILOT_SDK,
      copilotHome(this.managedLaunch('', this.env).env),
      null,
    );
  }

  private managedLaunch(command: string, env: NodeJS.ProcessEnv) {
    return managedEngineLaunch(
      PROVIDER_COPILOT_SDK,
      { command, args: [], env },
      'station',
    );
  }

  /**
   * How one runtime starts: the CLI, Station's child environment (the
   * process environment, so the runtime also reads `GH_TOKEN`, `GITHUB_TOKEN`
   * and `COPILOT_*` from it, as the person's own CLI would), and a TMPDIR.
   */
  private runtimeLaunch(
    cliPath: string,
    cwd: string,
    tmpDir: string | undefined,
  ): CopilotSdkLaunch {
    const launch = this.managedLaunch(cliPath, {
      ...this.env,
      PATH: resolveAugmentedPathSync(),
    });
    const env = Object.fromEntries(
      Object.entries(
        childProcessEnvironment({
          ...launch.env,
          TMPDIR: tmpDir ?? ensureEngineSpawnTmpDir(),
        } as Record<string, string | undefined>),
      ).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
    return { cliPath, args: [...launch.args], env, cwd };
  }

  private async resolveProgram(): Promise<EngineProgram> {
    return resolveEngineProgram(
      PROVIDER_COPILOT_SDK,
      await this.options.getConnectionLaunch?.(),
    );
  }

  private async resolveCliPath(): Promise<string | null> {
    const program = await this.resolveProgram();
    if (program.source === 'auto' && this.options.resolveCliPath)
      return this.options.resolveCliPath();
    const path = defaultResolveCliPath(program);
    if (!path && program.source === 'connection')
      throw new Error(ENGINE_PROGRAM_UNAVAILABLE);
    if (!path && program.source === 'managed')
      throw managedEngineLaunchRefusal(
        PROVIDER_COPILOT_SDK,
        'the pinned executable could not be launched',
      );
    return path;
  }

  async getPrerequisites(options?: {
    signal?: AbortSignal;
    detectOnly?: boolean;
  }): Promise<Prerequisite[]> {
    if (!this.previewEnabled()) {
      return [
        {
          id: 'copilot-sdk-preview',
          name: 'Feature preview',
          description: PREVIEW_DISABLED_MESSAGE,
          status: 'missing',
          category: 'required',
        } as Prerequisite,
      ];
    }
    const managed = managedEnginePrerequisites(
      PROVIDER_COPILOT_SDK,
      'copilot',
      COPILOT_SDK_DISPLAY_NAME,
    );
    if (managed) return managed;
    const program = await this.resolveProgram();
    return buildCliRuntimePrerequisites({
      command: 'copilot',
      ...engineProgramPrerequisite(program),
      ...(program.source === 'auto'
        ? this.options.findBinary
          ? { findBinary: this.options.findBinary }
          : {}
        : {
            findBinary: () => defaultResolveCliPath(program),
            runCommand: (command, args, signal) =>
              command.toLowerCase().endsWith('.js')
                ? runCliCommand(process.execPath, [command, ...args], signal)
                : runCliCommand(command, args, signal),
          }),
      displayName: COPILOT_SDK_DISPLAY_NAME,
      versionArgs: ['--version'],
      // Not added and turned on: found on the path, `--version` not run.
      ...(options?.detectOnly ? { detectOnly: true as const } : {}),
      installStep:
        'Install the GitHub Copilot CLI (https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) and ensure `copilot` is on PATH.',
      authStep:
        'Run `copilot login` on the computer Station runs on, or set COPILOT_GITHUB_TOKEN before starting Station.',
      // The CLI has no read-only sign-in check; a missing sign-in surfaces as
      // the first turn's error.
      detectAuthState: async () => 'unknown',
      unverifiedAuthDescription:
        'Copilot has no sign-in check Station can run; a missing sign-in shows on the first message.',
      signal: options?.signal,
    });
  }

  /**
   * A resume must name the configuration home its session was recorded
   * under. A cursor without a recorded binding key (none was stored, or it
   * did not survive) cannot be shown to belong here, so it is refused rather
   * than resumed unchecked.
   */
  async preflightStart(input: ProviderSessionStartInput): Promise<void> {
    this.refuseStartUnlessEnabled();
    assertEngineAllowedByManagedPolicy(PROVIDER_COPILOT_SDK);
    if (
      input.resumeCursor !== undefined &&
      input.nativeResumeBindingKey !== this.bindingKey()
    ) {
      throw new SessionStartRefusedError(
        input.nativeResumeBindingKey === undefined
          ? 'This Copilot session has no recorded configuration home, so Station cannot resume it safely.'
          : 'This Copilot session was recorded under a different Copilot configuration home.',
        SESSION_RECOVERY_FAILED_CODE,
      );
    }
  }

  private refuseStartUnlessEnabled(): void {
    if (!this.previewEnabled())
      throw new SessionStartRefusedError(
        PREVIEW_DISABLED_MESSAGE,
        FEATURE_PREVIEW_DISABLED_CODE,
      );
  }

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    const threadId = input.threadId;
    if (this.sessions.has(threadId))
      throw new Error(`Copilot SDK session already exists: ${threadId}`);
    if (this.starting.has(threadId))
      throw new SessionStartRefusedError(
        'This Copilot session is already starting.',
        SESSION_START_IN_FLIGHT_CODE,
      );
    this.starting.add(threadId);
    try {
      return await this.startSessionOnce(input);
    } finally {
      this.starting.delete(threadId);
    }
  }

  private async startSessionOnce(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    await this.preflightStart(input);
    const threadId = input.threadId;
    // #6067: the only tool server this engine is given is the chat's default
    // Station tools. An execution override refuses a start it cannot deliver
    // in full, before a runtime is launched.
    const stationTools = stationDefaultToolsRequest(
      input,
      COPILOT_SDK_DISPLAY_NAME,
    );
    assertExecutionOverrideDelivery(
      input.metadata,
      stationTools?.undelivered ?? [],
    );
    const cliPath = await this.resolveCliPath();
    if (!cliPath)
      throw new Error(
        'The GitHub Copilot CLI is not installed or not on PATH. Install it and run `copilot login`.',
      );
    const cwd = input.cwd ?? process.cwd();
    const realCwd = copilotRealPath(cwd, cwd);
    // The session's own TMPDIR, as for every Station-launched engine.
    const sessionTmpDir = engineSessionTmpDir(threadId);
    const client = await this.clientFactory(
      this.runtimeLaunch(cliPath, cwd, sessionTmpDir),
    );
    const requestedMode = readApprovalMode(input.modelOptions);
    const mode = copilotAppliedApprovalMode(requestedMode, input.confinement);
    // Minted once the runtime is up, and revoked below unless the runtime
    // confirms it took the server.
    const stationToolsUndelivered: CapabilityUndelivered[] = [];
    let stationServer: StationDefaultToolsServer | undefined;
    if (stationTools?.tools) {
      const minted = mintStationDefaultToolsServer(
        threadId,
        stationTools.tools,
        this.options,
      );
      if ('undelivered' in minted)
        stationToolsUndelivered.push(minted.undelivered);
      else stationServer = minted.server;
    }
    // Filled once the session exists; events before that are held.
    let record: CopilotSessionRecord | undefined;
    const early: SessionEvent[] = [];
    const sessionConfig = {
      clientName: 'station',
      workingDirectory: cwd,
      streaming: true,
      includeSubAgentStreamingEvents: false,
      permissionMode: 'manual',
      enableFileChangeTracking: true,
      ...(input.modelId ? { model: input.modelId } : {}),
      // The credential serves only the default tools, so no engine-side
      // filter is relied on (`MCPServerConfig.tools` is left at its default).
      ...(stationServer
        ? {
            mcpServers: {
              [STATION_DEFAULT_TOOLS_SERVER_NAME]: {
                type: 'http' as const,
                url: stationServer.url,
                headers: { Authorization: stationServer.authorization },
              },
            },
          }
        : {}),
      onEvent: (event: SessionEvent) => {
        if (!record) {
          early.push(event);
          return;
        }
        this.onSessionEvent(record, event);
      },
      onPermissionRequest: (
        request: PermissionRequest,
        invocation: { promptRequest?: unknown },
      ) => this.onPermissionRequest(() => record, request, invocation),
    } satisfies Partial<SessionConfig> & Partial<ResumeSessionConfig>;
    const cursor = readResumeCursor(input.resumeCursor);
    let copilot: CopilotSdkSessionPort;
    const rewindPoints = new Map<string, string>();
    const turnOrder: string[] = [];
    try {
      copilot = cursor
        ? await client.resumeSession(cursor.copilotSessionId, sessionConfig)
        : await client.createSession(sessionConfig);
      // A resumed session restores its own mode: refuse unless the runtime
      // reports `manual` applied, so its own automatic approvals never
      // answer for Station.
      const applied = copilot.permissionModeResult;
      if (!applied?.success || applied.mode !== 'manual')
        throw new SessionStartRefusedError(
          `Copilot did not apply manual approvals to this session (${
            applied
              ? `it runs ${applied.mode}`
              : 'it reported no permission mode'
          }), so Station will not run it.`,
          SESSION_RECOVERY_FAILED_CODE,
        );
      // Rewind points survive a resume: the persisted `user.message` events
      // still carry the `clientTurnId` each Station turn sent.
      if (cursor)
        for (const event of await copilot.getEvents()) {
          if (event.type !== 'user.message') continue;
          const turnId = event.data.clientTurnId;
          if (turnId && !rewindPoints.has(turnId)) {
            rewindPoints.set(turnId, event.id);
            turnOrder.push(turnId);
          }
        }
    } catch (error) {
      if (stationServer) this.options.revokeStationControlMcpAuth?.(threadId);
      await client.stop();
      throw error;
    }
    // #6067: the runtime's own word that the server is in this session's
    // configuration. Without it (an older Copilot CLI that does not serve
    // the listing, or one that dropped the server) the credential is revoked
    // and the chat gets no Station tools and no instructions for them.
    let stationToolsDelivered = false;
    if (stationServer) {
      stationToolsDelivered = await Promise.race([
        copilot.listConfiguredMcpServers().then(
          (servers) =>
            servers.some(
              (server) =>
                server.name === STATION_DEFAULT_TOOLS_SERVER_NAME &&
                server.enabled,
            ),
          () => false,
        ),
        // An unanswered listing is not a yes.
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(
            () => resolve(false),
            this.stationToolsConfirmMs,
          );
          timer.unref?.();
        }),
      ]);
      if (!stationToolsDelivered) {
        this.options.revokeStationControlMcpAuth?.(threadId);
        stationToolsUndelivered.push(
          stationDefaultToolsAbsent(
            'the Copilot runtime did not list the Station tools server as configured for this session (`session.mcp.listConfigured`)',
          ),
        );
      }
    }
    const toolServersUndelivered = [
      ...(stationTools?.undelivered ?? []),
      ...stationToolsUndelivered,
    ];
    for (const entry of toolServersUndelivered) {
      agentCapabilityUndelivered.add(1, {
        provider: this.provider,
        capability: entry.capability,
        reason: entry.reason,
      });
    }
    const stationToolsNote: EngineMcpServerStatus | undefined =
      stationTools?.tools && !stationToolsDelivered
        ? {
            name: STATION_DEFAULT_TOOLS_SERVER_NAME,
            state: 'failed',
            scope: 'session',
            error: stationServer
              ? STATION_TOOLS_NOT_CONFIGURED
              : STATION_TOOLS_UNPREPARED,
          }
        : undefined;
    const createdAt = this.now().toISOString();
    const resumeCursor: CopilotResumeCursor = {
      copilotSessionId: copilot.sessionId,
    };
    const created: CopilotSessionRecord = {
      session: {
        provider: this.provider,
        threadId,
        status: 'ready',
        cwd,
        ...(input.modelId ? { model: input.modelId } : {}),
        resumeCursor,
        createdAt,
        updatedAt: createdAt,
      },
      client,
      copilot,
      cwd,
      realCwd,
      requestedMode,
      mode,
      grants: new Set(),
      translator: new CopilotSdkEventTranslator(),
      pending: new Map(),
      rewindPoints,
      turnOrder,
      rewinding: false,
      stopWatch: () => undefined,
      ended: false,
      stationToolsCredential: stationToolsDelivered,
      ...(stationToolsNote ? { stationToolsNote } : {}),
      earlyTerminals: new Map(),
    };
    record = created;
    this.sessions.set(threadId, created);
    created.stopWatch = client.watchConnection((error) =>
      this.onRuntimeLost(created, error),
    );
    commitEngineLaunch(
      threadId,
      sessionTmpDir ? { own: sessionTmpDir } : undefined,
    );
    // Recovery replays the start from this event's metadata (connection,
    // agent) and reads the binding key back from it to resume under it.
    this.publish(threadId, undefined, {
      method: 'session.started',
      sessionId: copilot.sessionId,
      metadata: {
        ...input.metadata,
        [NATIVE_RESUME_BINDING_METADATA_KEY]: this.bindingKey(),
      },
    });
    this.publish(threadId, undefined, {
      method: 'session.configured',
      sessionId: copilot.sessionId,
      cwd,
      ...(input.modelId ? { model: input.modelId } : {}),
      metadata: {
        // The channel-stage receipt, only for a start that named a server.
        ...(stationTools
          ? {
              [SESSION_CAPABILITY_DELIVERY_METADATA_KEY]:
                mergeCapabilityDeliveryMetadata(input.metadata, 'toolServers', {
                  source: 'agent',
                  requested: stationTools.requested,
                  delivered: stationToolsDelivered
                    ? [STATION_DEFAULT_TOOLS_SERVER_NAME]
                    : [],
                  undelivered: toolServersUndelivered,
                })[SESSION_CAPABILITY_DELIVERY_METADATA_KEY],
            }
          : {}),
        [NATIVE_RESUME_BINDING_METADATA_KEY]: this.bindingKey(),
        approvalMode: mode,
      },
    });
    if (stationToolsNote)
      this.publish(threadId, undefined, {
        method: 'engine-mcp.status',
        servers: [stationToolsNote],
        complete: false,
      });
    for (const event of early) this.onSessionEvent(created, event);
    return created.session;
  }

  private requireRecord(threadId: string): CopilotSessionRecord {
    const record = this.sessions.get(threadId);
    if (!record) throw new Error(`No Copilot SDK session: ${threadId}`);
    return record;
  }

  /**
   * The mode a turn runs under, derived again from what the turn carries:
   * its own approval mode (or the last one asked for) and its confinement.
   * A turn without a confinement is not a `host` session, so full access
   * that was granted to one is withdrawn rather than carried over.
   */
  private applyTurnMode(
    record: CopilotSessionRecord,
    modelOptions: Record<string, unknown> | undefined,
    confinement: StationConfinement | undefined,
  ): void {
    record.requestedMode =
      readApprovalMode(modelOptions) ?? record.requestedMode;
    const next = copilotAppliedApprovalMode(record.requestedMode, confinement);
    if (next === record.mode) return;
    // A stricter mode also drops the grants a person gave under the looser
    // one; a looser mode keeps them, since it only asks a person for less.
    if (MODE_RANK[next] < MODE_RANK[record.mode]) record.grants.clear();
    record.mode = next;
  }

  async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    if (!this.previewEnabled())
      throw new SendTurnRefusedError(PREVIEW_DISABLED_MESSAGE, 'unavailable');
    const record = this.requireRecord(input.threadId);
    if (record.rewinding) throw new SessionRewindingError();
    if (record.activeTurn)
      throw new SendTurnRefusedError(
        'A Copilot turn is still running. Wait for it, steer it, or stop it.',
        'busy',
      );
    if (input.attachments?.length)
      throw new AttachmentInputUnsupportedError(
        'Attachments are not supported on the Copilot SDK engine yet.',
      );
    this.applyTurnMode(record, input.modelOptions, input.confinement);
    const turnId = this.newId();
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    record.activeTurn = {
      turnId,
      consumed: false,
      interruptRequested: false,
      settled,
      settle,
    };
    record.earlyTerminals.clear();
    record.session = { ...record.session, status: 'running' };
    this.publish(input.threadId, turnId, {
      method: 'turn.started',
      turnId,
      prompt: input.displayInput ?? input.input,
      ...(input.clientTurnId ? { clientTurnId: input.clientTurnId } : {}),
      metadata: { approvalMode: record.mode },
    });
    // `input` already carries any ambient context (the orchestration composes
    // it; `ambientContext` only records what was composed), so it is sent as is.
    const prompt = input.input;
    try {
      const messageId = await record.copilot.send({
        prompt,
        mode: 'enqueue',
        clientTurnId: turnId,
      });
      const active = record.activeTurn;
      if (active?.turnId === turnId) {
        active.messageId ??= messageId;
        const early = record.earlyTerminals.get(messageId);
        if (early !== undefined)
          this.settleTurn(record, {
            method: 'turn.aborted',
            turnId,
            reason: early,
          });
      }
      record.earlyTerminals.clear();
    } catch (error) {
      this.settleTurn(record, {
        method: 'turn.aborted',
        turnId,
        reason: `Copilot did not accept the message: ${errorMessage(error)}`,
      });
      throw error;
    }
    return {
      threadId: input.threadId,
      turnId,
      resumeCursor: record.session.resumeCursor,
    };
  }

  /**
   * Steering joins the running turn under that turn's mode: the steer
   * carries no posture of its own, and orchestration refuses a steer across
   * a confinement change (`confinement-changed`).
   */
  async steerTurn(
    threadId: string,
    input: string,
    turnId: string,
  ): Promise<void> {
    if (!this.previewEnabled())
      throw new SendTurnRefusedError(PREVIEW_DISABLED_MESSAGE, 'unavailable');
    const record = this.requireRecord(threadId);
    if (record.activeTurn?.turnId !== turnId)
      throw new ProviderTurnEndedError();
    const text = input.trim();
    if (!text) throw new Error('Steer input is empty.');
    await record.copilot.send({ prompt: text, mode: 'immediate' });
    this.publish(threadId, turnId, {
      method: 'turn.started',
      turnId,
      prompt: text,
      inputKind: 'steer',
    });
  }

  async interruptTurn(
    threadId: string,
    turnId?: string,
  ): Promise<ProviderInterruptTurnResult> {
    const record = this.sessions.get(threadId);
    const active = record?.activeTurn;
    if (!record || !active) return { outcome: 'no-active-turn' };
    if (turnId && turnId !== active.turnId)
      return { outcome: 'target-mismatch', activeTurnId: active.turnId };
    this.declineOpenRequests(record);
    active.interruptRequested = true;
    try {
      await record.copilot.abort();
    } catch (error) {
      // A runtime that cannot take the abort is gone: nothing is running.
      this.onRuntimeLost(record, error);
      return { outcome: 'cancelled', turnId: active.turnId };
    }
    const confirmed = await Promise.race([
      active.settled.then(() => true),
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), this.interruptSettleMs);
        timer.unref?.();
      }),
    ]);
    return confirmed
      ? { outcome: 'cancelled', turnId: active.turnId }
      : { outcome: 'termination-unconfirmed', turnId: active.turnId };
  }

  /**
   * The runtime stopped answering (its process died or its pipe closed): the
   * running turn ends aborted, open requests are answered, and the session
   * ends. A later start resumes it from its cursor.
   */
  private onRuntimeLost(record: CopilotSessionRecord, error: unknown): void {
    if (record.ended) return;
    record.ended = true;
    record.stopWatch();
    const threadId = record.session.threadId;
    this.revokeStationTools(record);
    if (this.sessions.get(threadId) === record) this.sessions.delete(threadId);
    this.declineOpenRequests(record);
    const active = record.activeTurn;
    if (active)
      this.settleTurn(record, {
        method: 'turn.aborted',
        turnId: active.turnId,
        reason: 'The Copilot runtime stopped.',
      });
    this.options.logger?.warn('Copilot runtime connection lost', {
      threadId,
      error: errorMessage(error),
    });
    void record.client.stop();
    this.publish(threadId, undefined, {
      method: 'session.exited',
      sessionId: record.copilot.sessionId,
      reason: 'The Copilot runtime stopped.',
    });
  }

  private onSessionEvent(
    record: CopilotSessionRecord,
    event: SessionEvent,
  ): void {
    if (record.ended) return;
    const threadId = record.session.threadId;
    const active = record.activeTurn;
    const turnId = active?.turnId;
    if (event.type === 'user.message') {
      const clientTurnId = event.data.clientTurnId;
      if (clientTurnId && !record.rewindPoints.has(clientTurnId)) {
        record.rewindPoints.set(clientTurnId, event.id);
        record.turnOrder.push(clientTurnId);
      }
      if (active && clientTurnId === active.turnId && !event.agentId) {
        active.consumed = true;
        active.messageId = event.data.messageId;
      }
      return;
    }
    if (
      event.type === 'assistant.usage' &&
      active &&
      !event.agentId &&
      isReplyInteraction(event.data.interactionType)
    )
      active.lastFinishReason = event.data.finishReason;
    for (const body of record.translator.translate(event, {
      threadId,
      turnId,
    })) {
      // Output with no Station turn running (a runtime still draining after
      // an abort) belongs to no turn, so it is not shown.
      if (!active && TURN_OUTPUT_METHODS.has(body.method)) continue;
      // A complete MCP report replaces what was known: a chat whose Station
      // tools were not attached keeps the note that says why.
      const note = record.stationToolsNote;
      if (note && body.method === 'engine-mcp.status' && body.complete) {
        this.publish(threadId, turnId, {
          ...body,
          servers: [
            note,
            ...body.servers.filter((server) => server.name !== note.name),
          ],
        });
        continue;
      }
      this.publish(threadId, turnId, body);
    }
    if (event.type === 'session.error') {
      this.onSessionError(record, event);
      return;
    }
    // A prompt hook blocked the message: the runtime never runs it, so no
    // `user.message` follows and the turn ends here (as the SDK's own
    // `sendAndWait` reads `policy_blocked`).
    if (
      event.type === 'session.warning' &&
      event.data.warningType === 'policy_blocked' &&
      !event.agentId
    ) {
      this.publish(threadId, turnId, {
        method: 'runtime.warning',
        severity: 'warning',
        code: 'copilot_sdk_prompt_blocked',
        message: event.data.message,
      });
      this.endTurnForOrigin(
        record,
        event.data.originatingMessageId,
        event.data.message,
      );
      return;
    }
    // Only the idle after this turn's own message ends it: an idle left over
    // from an earlier run must not complete a turn that has not started. An
    // interrupted turn the runtime never echoed ends on its aborted idle.
    if (
      event.type === 'session.idle' &&
      active &&
      (active.consumed || (active.interruptRequested && event.data.aborted)) &&
      event.data.mode !== 'autopilot'
    ) {
      this.settleTurn(
        record,
        event.data.aborted
          ? {
              method: 'turn.aborted',
              turnId: active.turnId,
              reason: 'Interrupted.',
            }
          : {
              method: 'turn.completed',
              turnId: active.turnId,
              finishReason:
                active.lastFinishReason === 'length' ? 'max-tokens' : 'stop',
            },
      );
    }
  }

  /**
   * A subagent's error belongs to the subagent (its own failure arrives as
   * `subagent.failed`). A root error the runtime can recover from
   * (`eligibleForAutoSwitch`, for example a rate limit) is a warning. Any
   * other root error is reported; it ends the turn only when it is for this
   * turn's message, as the SDK's own `sendAndWait` reads it.
   */
  private onSessionError(
    record: CopilotSessionRecord,
    event: Extract<SessionEvent, { type: 'session.error' }>,
  ): void {
    if (event.agentId) return;
    const threadId = record.session.threadId;
    const active = record.activeTurn;
    const details = {
      errorType: event.data.errorType,
      ...(event.data.statusCode !== undefined
        ? { statusCode: event.data.statusCode }
        : {}),
    };
    if (event.data.eligibleForAutoSwitch) {
      this.publish(threadId, active?.turnId, {
        method: 'runtime.warning',
        severity: 'warning',
        code: 'copilot_sdk_session_error_recoverable',
        message: event.data.message,
        details,
      });
      return;
    }
    this.publish(threadId, active?.turnId, {
      method: 'runtime.error',
      ...providerFailureForCode(undefined),
      severity: 'error',
      message: event.data.message,
      code: 'copilot_sdk_session_error',
      details,
    } satisfies ProviderRuntimeErrorBody);
    this.endTurnForOrigin(
      record,
      event.data.originatingMessageId,
      event.data.message,
    );
  }

  /**
   * Ends the running turn for a terminal signal naming `origin`: when it is
   * the turn's message, or, with no origin, once the turn's message was
   * echoed. A signal for a message the turn has not learned yet is held until
   * `send()` returns its id; one for any other message is left alone.
   */
  private endTurnForOrigin(
    record: CopilotSessionRecord,
    origin: string | undefined,
    reason: string,
  ): void {
    const active = record.activeTurn;
    if (!active) return;
    if (!origin) {
      if (active.consumed)
        this.settleTurn(record, {
          method: 'turn.aborted',
          turnId: active.turnId,
          reason,
        });
      return;
    }
    if (origin === active.messageId) {
      this.settleTurn(record, {
        method: 'turn.aborted',
        turnId: active.turnId,
        reason,
      });
      return;
    }
    if (active.messageId === undefined && record.earlyTerminals.size < 16)
      record.earlyTerminals.set(origin, reason);
  }

  private settleTurn(
    record: CopilotSessionRecord,
    terminal: Extract<
      CopilotEventBody,
      { method: 'turn.completed' | 'turn.aborted' }
    >,
  ): void {
    const active = record.activeTurn;
    if (!active || active.turnId !== terminal.turnId) return;
    const threadId = record.session.threadId;
    for (const body of record.translator.settleOpenChildren(threadId))
      this.publish(threadId, active.turnId, body);
    record.activeTurn = undefined;
    record.session = {
      ...record.session,
      status: 'ready',
      updatedAt: this.now().toISOString(),
    };
    this.publish(threadId, active.turnId, terminal);
    active.settle();
  }

  private onPermissionRequest(
    current: () => CopilotSessionRecord | undefined,
    request: PermissionRequest,
    invocation: { promptRequest?: unknown } | undefined,
  ): Promise<PermissionRequestResult> | PermissionRequestResult {
    const record = current();
    if (!record || record.ended) return { kind: 'user-not-available' };
    const guarded =
      request.kind === 'shell'
        ? this.options.guardCommand?.({
            threadId: record.session.threadId,
            toolName: 'shell',
            command: request.fullCommandText,
            ...(record.realCwd ? { cwd: record.realCwd } : {}),
          })
        : undefined;
    if (guarded?.decision === 'refuse') {
      this.publish(record.session.threadId, record.activeTurn?.turnId, {
        method: 'runtime.warning',
        severity: 'warning',
        code: 'destructive-command-refused',
        message: guarded.reason,
      });
      return copilotPermissionResult('decline');
    }
    const managed = copilotManagedApprovalRequired(request, invocation);
    if (
      // Full access asks nothing; below it only a person answers a delete.
      (guarded?.decision !== 'ask' || record.mode === 'never') &&
      copilotModeAllows(
        record.mode,
        request,
        { realCwd: record.realCwd, grants: record.grants },
        managed,
      )
    )
      return { kind: 'approve-once' };
    const requestId = this.newId();
    const view = copilotPermissionView(request);
    return new Promise<PermissionRequestResult>((resolve) => {
      record.pending.set(requestId, {
        request,
        managed,
        resolve,
        // #256: this one delete, whatever scope the answer names.
        ...(guarded ? { singleCall: true as const } : {}),
      });
      this.publish(record.session.threadId, record.activeTurn?.turnId, {
        method: 'request.opened',
        requestId,
        requestType: 'approval',
        blocking: true,
        title: view.title,
        payload: {
          toolName: view.toolName,
          toolKind: view.toolKind,
          toolInput: view.toolInput,
          ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}),
          ...(managed ? { managedApprovalRequired: true } : {}),
          ...(guarded ||
          !copilotSessionGrantKey(request, record.realCwd, managed)
            ? { singleCallApproval: true }
            : {}),
        },
      });
    });
  }

  async respondToRequest(
    threadId: string,
    requestId: string,
    decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
  ): Promise<void> {
    const record = this.requireRecord(threadId);
    const pending = record.pending.get(requestId);
    if (!pending) throw new Error(`No open Copilot request: ${requestId}`);
    record.pending.delete(requestId);
    if (decision === 'acceptForSession' && !pending.singleCall) {
      const key = copilotSessionGrantKey(
        pending.request,
        record.realCwd,
        pending.managed,
      );
      if (key) record.grants.add(key);
    }
    pending.resolve(copilotPermissionResult(decision));
    this.publish(threadId, record.activeTurn?.turnId, {
      method: 'request.resolved',
      requestId,
      blocking: true,
      status:
        decision === 'accept' || decision === 'acceptForSession'
          ? 'approved'
          : decision === 'decline'
            ? 'denied'
            : 'cancelled',
      acknowledgement: 'in-process',
    });
  }

  private declineOpenRequests(record: CopilotSessionRecord): void {
    for (const [requestId, pending] of record.pending) {
      pending.resolve({ kind: 'user-not-available' });
      this.publish(record.session.threadId, record.activeTurn?.turnId, {
        method: 'request.resolved',
        requestId,
        blocking: true,
        status: 'cancelled',
        acknowledgement: 'in-process',
      });
    }
    record.pending.clear();
  }

  sessionContinuity(threadId: string): SessionLiveContinuity {
    return {
      live: this.sessions.has(threadId),
      rewind: this.previewEnabled() ? 'in-place' : 'none',
      fork: 'none',
    };
  }

  async rewindSession(
    threadId: string,
    turnId: string,
  ): Promise<SessionRewindOutcome> {
    if (!this.previewEnabled())
      return { kind: 'refused', reason: 'unsupported' };
    const record = this.sessions.get(threadId);
    if (!record) return { kind: 'refused', reason: 'not-live' };
    if (record.rewinding) return { kind: 'refused', reason: 'rewind-pending' };
    if (record.activeTurn) return { kind: 'refused', reason: 'turn-running' };
    const eventId = record.rewindPoints.get(turnId);
    const index = record.turnOrder.indexOf(turnId);
    if (!eventId || index < 0)
      return { kind: 'refused', reason: 'unknown-turn' };
    record.rewinding = true;
    try {
      const result = await record.copilot.rewind({
        eventId,
        mode: 'conversation-and-files',
      });
      const restored = result.restoredFiles;
      switch (result.outcome) {
        case 'session-busy':
          return { kind: 'refused', reason: 'turn-running' };
        case 'unsupported-remote-session':
          return { kind: 'refused', reason: 'unsupported' };
        case 'success':
        case 'checkpoint-cleanup-failed':
        case 'snapshot-prune-failed': {
          const hiddenTurnIds = record.turnOrder.splice(index);
          for (const hidden of hiddenTurnIds)
            record.rewindPoints.delete(hidden);
          const affectedFiles =
            restored.length > 0
              ? {
                  count: restored.length,
                  paths: restored.slice(0, SESSION_REWIND_AFFECTED_PATHS_MAX),
                }
              : undefined;
          this.publish(threadId, undefined, {
            method: 'runtime.warning',
            severity: 'warning',
            code: ACP_SESSION_REWOUND_CODE,
            message: 'Copilot was rewound to before an earlier message.',
            details: {
              beforeTurnId: turnId,
              hiddenTurnIds,
              ...(affectedFiles
                ? { affectedFileCount: affectedFiles.count }
                : {}),
            },
          });
          return {
            kind: 'rewound',
            beforeTurnId: turnId,
            hiddenTurnIds,
            ...(affectedFiles ? { affectedFiles } : {}),
          };
        }
        default: {
          // files-rolled-back, rollback-incomplete, truncation-failed,
          // file-change-tracking-disabled: the runtime's own refusal or a
          // partial failure, reported as it gave it. Files it restored
          // before failing are named, since they did change.
          const files =
            restored.length > 0
              ? ` It had already restored ${restored.length} file(s): ${restored
                  .slice(0, REWIND_FAILURE_PATHS_SHOWN)
                  .join(', ')}${
                  restored.length > REWIND_FAILURE_PATHS_SHOWN ? ', …' : ''
                }.`
              : '';
          return {
            kind: 'failed',
            message: `Copilot could not rewind (${result.outcome})${
              result.error ? `: ${result.error}` : ''
            }.${files}`,
          };
        }
      }
    } catch (error) {
      return { kind: 'failed', message: errorMessage(error) };
    } finally {
      record.rewinding = false;
    }
  }

  async reconnectMcpServer(
    threadId: string,
    serverName: string,
    options: { startOAuth: boolean },
  ): Promise<EngineCommandOutcome> {
    if (!this.previewEnabled())
      return { kind: 'failed', message: PREVIEW_DISABLED_MESSAGE };
    const record = this.sessions.get(threadId);
    if (!record)
      return { kind: 'failed', message: 'The session is not running.' };
    // `restartServer` has no sign-in option; a server that needs one reports
    // `needs-auth` again and the engine's own OAuth flow runs from there.
    if (options.startOAuth) return { kind: 'unsupported' };
    try {
      await record.copilot.restartMcpServer(serverName);
      return { kind: 'answered', success: true };
    } catch (error) {
      return { kind: 'failed', message: errorMessage(error) };
    }
  }

  async listModels(options?: {
    signal?: AbortSignal;
    maxEntries?: number;
  }): Promise<Array<{ id: string; name: string; originalId: string }>> {
    if (!this.previewEnabled()) return [];
    const models = await this.readModelCatalog(options?.signal);
    return models
      .slice(0, options?.maxEntries ?? models.length)
      .map((model) => ({
        id: model.id,
        name: model.name,
        originalId: model.id,
      }));
  }

  private async readModelCatalog(signal?: AbortSignal): Promise<ModelInfo[]> {
    const cached = this.modelCatalog;
    if (cached && this.now().getTime() - cached.at < MODEL_CATALOG_TTL_MS)
      return cached.models;
    // A live session's runtime answers without a new process.
    const live = this.sessions.values().next().value as
      | CopilotSessionRecord
      | undefined;
    let models: ModelInfo[];
    if (live) {
      models = await live.client.listModels();
    } else {
      assertEngineAllowedByManagedPolicy(PROVIDER_COPILOT_SDK);
      const cliPath = await this.resolveCliPath();
      if (!cliPath) return [];
      signal?.throwIfAborted();
      const cwd = homedir();
      // The same launch as a session's, with Station's shared engine TMPDIR.
      const client = await this.clientFactory(
        this.runtimeLaunch(cliPath, cwd, undefined),
      );
      try {
        models = await client.listModels();
      } finally {
        await client.stop();
      }
    }
    this.modelCatalog = { at: this.now().getTime(), models };
    return models;
  }

  async stopSession(threadId: string): Promise<void> {
    const record = this.sessions.get(threadId);
    if (!record) return;
    this.sessions.delete(threadId);
    record.ended = true;
    record.stopWatch();
    this.revokeStationTools(record);
    this.declineOpenRequests(record);
    const active = record.activeTurn;
    if (active) {
      await record.copilot.abort().catch(() => undefined);
      this.settleTurn(record, {
        method: 'turn.aborted',
        turnId: active.turnId,
        reason: 'The session stopped.',
      });
    }
    await record.copilot.disconnect().catch(() => undefined);
    const errors = await record.client.stop();
    if (errors.length > 0)
      this.options.logger?.warn('Copilot runtime did not stop cleanly', {
        threadId,
        errors: errors.map((error) => error.message),
      });
    this.publish(threadId, undefined, {
      method: 'session.exited',
      sessionId: record.copilot.sessionId,
      reason: 'stopped',
    });
  }

  /** #6067: an ended session's Station tools stop working at once. */
  private revokeStationTools(record: CopilotSessionRecord): void {
    if (!record.stationToolsCredential) return;
    record.stationToolsCredential = false;
    this.options.revokeStationControlMcpAuth?.(record.session.threadId);
  }

  async listSessions(): Promise<ProviderSession[]> {
    return [...this.sessions.values()].map((record) => record.session);
  }

  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }

  hasOpenEngineWork(threadId: string): boolean {
    const record = this.sessions.get(threadId);
    return (
      !!record &&
      (record.activeTurn !== undefined ||
        record.translator.openChildIds().length > 0)
    );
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
    options?: AsyncEventStreamOptions<ProviderRuntimeEvent>,
  ): AsyncIterable<ProviderRuntimeEvent> {
    return this.events.iterable(options);
  }
}
