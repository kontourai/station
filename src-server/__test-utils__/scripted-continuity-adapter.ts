import type {
  ProviderSendTurnInput,
  ProviderSessionStartInput,
} from '@kontourai/station-contracts/provider';
import { MODEL_NOT_ADVERTISED_CODE } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSession,
} from '../providers/adapter-shape.js';
import { SessionStartRefusedError } from '../providers/adapter-shape.js';
import {
  NATIVE_TURN_IDENTITY_METADATA_KEY,
  nativeSessionIdentityKey,
} from '../providers/adapters/native-resume-binding.js';
import type { IProviderAdapterRegistry } from '../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../providers/sessions/async-event-queue.js';
import type { ExecutionSessionBinding } from '../services/execution-target/execution-target-execution.js';
import type { EventStore } from '../services/orchestration/event-store.js';
import type { NativeSessionOwnership } from '../services/orchestration/native-session-ownership.js';

export class TerminalHandoffAdapter implements ProviderAdapterShape {
  readonly metadata: ProviderAdapterMetadata;
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  readonly starts: ProviderSessionStartInput[] = [];
  readonly turns: ProviderSendTurnInput[] = [];
  readonly stopped = new Set<string>();
  failNextNativeReturn = false;
  failNextTranscriptSeed = false;
  /** How a scripted seed failure ends its turn: an engine error, or a stop. */
  seedFailureMethod: 'runtime.error' | 'turn.aborted' = 'runtime.error';
  announceNativeIdentityDuringTurn = false;
  /**
   * A tool-heavy, streamed answer: each turn writes this many tool calls
   * (started and completed, each with `toolOutputBytes` of output) and text
   * deltas before it completes, as a real engine's turn does.
   */
  turnShape: { toolCalls: number; toolOutputBytes: number; deltas: number } = {
    toolCalls: 0,
    toolOutputBytes: 0,
    deltas: 0,
  };
  private readonly nativeIds = new Map<string, string>();
  private readonly sessions = new Map<string, ProviderSession>();

  constructor(
    /** Any engine id; `claude` and `codex` keep their display names. */
    readonly provider: string,
    readonly nativeReturn = false,
    private readonly ownership?: NativeSessionOwnership,
    private readonly turnOrdinalOffset = 0,
  ) {
    this.metadata = {
      displayName:
        provider === 'claude'
          ? 'Claude Code'
          : provider === 'codex'
            ? 'Codex'
            : provider,
      description: 'Terminal cross-Agent qualification adapter',
      capabilities: ['agent-runtime'],
      ...(nativeReturn
        ? {
            continuity: {
              resume: 'same-session' as const,
              fork: 'none' as const,
              rewind: 'none' as const,
              resumeIdentity: 'require-match' as const,
              nativeReturn: 'same-binding' as const,
            },
          }
        : {}),
      modelLaunch: {
        defaultAtStart: 'engine-selected',
        omissionAtResume: 'engine-selected',
        omissionPerTurn: 'engine-selected',
        overrideAtStart: true,
        overrideAtResume: true,
        overridePerTurn: true,
      },
    };
  }

  /** Refuse the next start as the ACP adapter does a model it cannot offer. */
  refuseNextStart = false;

  private refuseStart(input: ProviderSessionStartInput): never {
    const refused = new SessionStartRefusedError(
      'The engine does not offer that model.',
      MODEL_NOT_ADVERTISED_CODE,
    );
    const event = {
      provider: this.provider,
      threadId: input.threadId,
      createdAt: new Date().toISOString(),
    };
    this.events.push({
      ...event,
      eventId: `${input.threadId}:started`,
      method: 'session.started',
      sessionId: input.threadId,
      metadata: input.metadata,
    });
    this.events.push({
      ...event,
      eventId: `${input.threadId}:refused`,
      method: 'runtime.error',
      kind: refused.kind,
      retryable: refused.retryable,
      failurePhase: refused.failurePhase,
      severity: 'error',
      code: refused.code,
      message: refused.message,
    });
    this.events.push({
      ...event,
      eventId: `${input.threadId}:exited`,
      method: 'session.exited',
      sessionId: input.threadId,
      reason: 'start-refused',
    });
    throw refused;
  }

  async startSession(input: ProviderSessionStartInput) {
    this.starts.push(input);
    if (this.refuseNextStart) {
      this.refuseNextStart = false;
      this.refuseStart(input);
    }
    const cursor = input.resumeCursor;
    const nativeId =
      cursor &&
      typeof cursor === 'object' &&
      'nativeSessionId' in cursor &&
      typeof cursor.nativeSessionId === 'string'
        ? cursor.nativeSessionId
        : `${this.provider}:native:${input.threadId}`;
    this.nativeIds.set(input.threadId, nativeId);
    if (this.nativeReturn && !this.announceNativeIdentityDuringTurn)
      this.ownership?.claim(
        nativeSessionIdentityKey(this.provider, 'a'.repeat(64), nativeId),
        input.threadId,
        false,
        { nativeSessionId: nativeId },
      );
    const now = new Date().toISOString();
    this.events.push({
      eventId: `${input.threadId}:started`,
      method: 'session.started',
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      createdAt: now,
      initialState: 'created',
      metadata: input.metadata,
    });
    this.events.push({
      eventId: `${input.threadId}:configured`,
      method: 'session.configured',
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      createdAt: now,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      metadata: {
        ...input.metadata,
        ...(this.nativeReturn
          ? {
              nativeResumeBindingKey: 'a'.repeat(64),
              ...(input.resumeCursor
                ? { nativeResumeIdentity: 'matched' }
                : {}),
            }
          : {}),
      },
    } as CanonicalRuntimeEvent);
    this.events.push({
      eventId: `${input.threadId}:started`,
      method: 'session.started',
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      createdAt: now,
      metadata: { ...input.metadata },
    });
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready' as const,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      createdAt: now,
      updatedAt: now,
      ...(this.nativeReturn
        ? {
            ...(!this.announceNativeIdentityDuringTurn
              ? { resumeCursor: { nativeSessionId: nativeId } }
              : {}),
            persistSession: input.persistSession ?? true,
          }
        : {}),
    };
    this.sessions.set(input.threadId, session);
    return session;
  }

  /** A live engine session keeps its own context across turns (#2540). */
  private readonly memory = new Map<string, string>();

  async sendTurn(input: ProviderSendTurnInput) {
    this.turns.push(input);
    const session = this.sessions.get(input.threadId);
    const nativeId = this.nativeIds.get(input.threadId);
    if (
      this.nativeReturn &&
      this.announceNativeIdentityDuringTurn &&
      session &&
      session.resumeCursor === undefined &&
      nativeId
    ) {
      this.ownership?.claim(
        nativeSessionIdentityKey(this.provider, 'a'.repeat(64), nativeId),
        input.threadId,
        false,
        { nativeSessionId: nativeId },
      );
      session.resumeCursor = { nativeSessionId: nativeId };
    }
    const ordinal = this.turns.length + this.turnOrdinalOffset;
    const turnId = `${this.provider}-handoff-turn-${ordinal}`;
    const base = {
      provider: this.provider,
      threadId: input.threadId,
      turnId,
      invocationId: input.invocationId,
      createdAt: new Date().toISOString(),
    } as const;
    this.events.push({
      ...base,
      eventId: `${turnId}:started`,
      method: 'turn.started',
      prompt: input.displayInput ?? input.input,
    });
    if (
      (this.failNextNativeReturn &&
        input.ambientContext?.includes(
          'Conversation while this engine was away',
        )) ||
      (this.failNextTranscriptSeed && input.ambientContext)
    ) {
      this.failNextNativeReturn = false;
      this.failNextTranscriptSeed = false;
      this.events.push(
        this.seedFailureMethod === 'turn.aborted'
          ? {
              ...base,
              eventId: `${turnId}:failed`,
              method: 'turn.aborted',
              reason: 'interrupted',
            }
          : {
              ...base,
              eventId: `${turnId}:failed`,
              method: 'runtime.error',
              severity: 'error',
              message:
                'Scripted failure before processing the transcript seed.',
            },
      );
      return { threadId: input.threadId, turnId };
    }
    for (let call = 0; call < this.turnShape.toolCalls; call++) {
      const tool = {
        ...base,
        itemId: `${turnId}:tool-${call}`,
        toolCallId: `${turnId}:call-${call}`,
        toolName: 'read_file',
      };
      this.events.push({
        ...tool,
        eventId: `${turnId}:tool-${call}:started`,
        method: 'tool.started',
        arguments: { path: `src/file-${call}.ts` },
      });
      this.events.push({
        ...tool,
        eventId: `${turnId}:tool-${call}:completed`,
        method: 'tool.completed',
        status: 'success',
        output: `${call}:`.padEnd(this.turnShape.toolOutputBytes, 'o'),
      });
    }
    for (let delta = 0; delta < this.turnShape.deltas; delta++)
      this.events.push({
        ...base,
        eventId: `${turnId}:delta-${delta}`,
        method: 'content.text-delta',
        itemId: `${turnId}:text`,
        delta: `chunk ${delta} `,
      });
    const token =
      /HANDOFF-CARRY-[0-9]+/.exec(
        `${input.ambientContext ?? ''}\n${input.input}`,
      )?.[0] ??
      this.memory.get(this.nativeIds.get(input.threadId) ?? input.threadId);
    if (token)
      this.memory.set(
        this.nativeIds.get(input.threadId) ?? input.threadId,
        token,
      );
    this.events.push({
      ...base,
      eventId: `${turnId}:completed`,
      method: 'turn.completed',
      ...(this.announceNativeIdentityDuringTurn && nativeId
        ? {
            metadata: {
              [NATIVE_TURN_IDENTITY_METADATA_KEY]: nativeSessionIdentityKey(
                this.provider,
                'a'.repeat(64),
                nativeId,
              ),
            },
          }
        : {}),
      outputText: token
        ? `${this.provider} retained ${token}`
        : `${this.provider} CONTEXT_MISSING`,
    });
    return { threadId: input.threadId, turnId };
  }

  async interruptTurn() {
    return { outcome: 'no-active-turn' } as const;
  }
  async respondToRequest(): Promise<void> {}
  async stopSession(threadId: string): Promise<void> {
    this.stopped.add(threadId);
    if (!this.sessions.delete(threadId)) return;
    this.events.push({
      eventId: `${threadId}:exited`,
      provider: this.provider,
      threadId,
      sessionId: threadId,
      createdAt: new Date().toISOString(),
      method: 'session.exited',
      reason: 'stopped',
    });
    this.ownership?.retired(threadId);
  }
  async retireSession(threadId: string) {
    await this.stopSession(threadId);
    return { status: 'retired' as const };
  }
  async listSessions(): Promise<ProviderSession[]> {
    return [...this.sessions.values()].map((session) => {
      if (!this.nativeReturn) return session;
      const { resumeCursor: _cursor, ...snapshot } = session;
      return snapshot;
    });
  }
  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }
  async stopAll(): Promise<void> {
    for (const threadId of this.sessions.keys())
      await this.stopSession(threadId);
  }
  streamEvents(options?: { signal?: AbortSignal }) {
    return this.events.iterable(options);
  }
}

export function continuityRegistry(
  adapters: readonly TerminalHandoffAdapter[],
): IProviderAdapterRegistry {
  return {
    register() {},
    get(provider) {
      return adapters.find((adapter) => adapter.provider === provider);
    },
    list() {
      return [...adapters];
    },
  };
}

export function continuityBinding(
  store: EventStore,
  conversationId: string,
): ExecutionSessionBinding | null {
  const current = store.conversationSessions(conversationId).at(-1);
  if (!current) return null;
  const materialized = store.readSessionByThread(current.sessionId);
  const reservation = materialized
    ? undefined
    : store.conversationHandoffForSession(current.sessionId);
  const bindingSessionId = materialized
    ? current.sessionId
    : (current.predecessorSessionId ?? current.sessionId);
  // A Session its engine refused was announced and never configured; its
  // start still names the binding, as production's read has it.
  const bound = (
    store.latestEventByMethod(bindingSessionId, 'session.configured') ??
    store.latestEventByMethod(bindingSessionId, 'session.started')
  )?.payload;
  const metadata =
    bound?.method === 'session.configured' ||
    bound?.method === 'session.started'
      ? bound.metadata
      : undefined;
  const boundAgent =
    reservation?.targetAgentId ??
    (typeof metadata?.agentId === 'string'
      ? metadata.agentId
      : typeof metadata?.targetId === 'string'
        ? metadata.targetId
        : undefined);
  if (!metadata || typeof metadata.environmentId !== 'string' || !boundAgent)
    return null;
  const session = store.readSessionByThread(bindingSessionId);
  const executionAgentId = reservation
    ? reservation.targetExecutionAgentId
    : metadata.executionAgentId;
  const connectionId = reservation
    ? reservation.targetConnectionId
    : metadata.connectionId;
  return {
    environmentId: reservation?.targetEnvironmentId ?? metadata.environmentId,
    agentId: boundAgent,
    ...(typeof executionAgentId === 'string' ? { executionAgentId } : {}),
    ...(typeof connectionId === 'string' ? { connectionId } : {}),
    ...(typeof metadata.userId === 'string' ? { userId: metadata.userId } : {}),
    ...(typeof session?.cwd === 'string' ? { cwd: session.cwd } : {}),
  };
}
