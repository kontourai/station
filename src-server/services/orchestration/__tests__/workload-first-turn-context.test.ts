/**
 * Station's own first-turn context for engines that run in a bounded workload
 * scope: the budget statement (only while enforcement is live, only for an
 * adapter that declares an engine-process scope), and the recovery note a
 * successor Session receives after its predecessor was killed for memory.
 * Asserted at the adapter's `sendTurn` input, through a real service and a
 * real event store.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { engineId } from '@kontourai/station-contracts/agent-identity';
import {
  ACP_SESSION_STARTED_FRESH_CODE,
  ENGINE_MEMORY_EXHAUSTED_CODE,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  ProviderTurnStartResult,
} from '../../../providers/adapter-shape.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const MIB = 1024 * 1024;
const LIMITS = {
  memoryMaxBytes: 4915 * MIB,
  swapMaxBytes: 256 * MIB,
  tasksMax: 512,
};

class FakeAdapter implements ProviderAdapterShape {
  readonly provider = 'codex' as const;
  readonly metadata: ProviderAdapterMetadata;
  readonly sessions = new Map<string, ProviderSession>();
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  readonly sendTurn = vi.fn(
    async (input: ProviderSendTurnInput): Promise<ProviderTurnStartResult> => {
      const turnId = `${input.threadId}-turn-${this.sendTurn.mock.calls.length}`;
      this.publish({
        method: 'turn.started',
        threadId: input.threadId,
        turnId,
        prompt: input.displayInput ?? input.input,
      });
      return { threadId: input.threadId, turnId };
    },
  );

  constructor(scoped: boolean) {
    this.metadata = {
      displayName: 'Codex',
      description: 'test',
      capabilities: ['agent-runtime'],
      engineId: engineId('codex'),
      builtin: true,
      ...(scoped ? { workloadScope: 'engine-process' as const } : {}),
    };
  }

  publish(event: Record<string, unknown>) {
    this.events.push({
      eventId: randomUUID(),
      provider: 'codex',
      createdAt: new Date().toISOString(),
      ...event,
    } as unknown as CanonicalRuntimeEvent);
  }

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    const now = new Date().toISOString();
    const session: ProviderSession = {
      provider: 'codex',
      threadId: input.threadId,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      status: 'ready',
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(input.threadId, session);
    return session;
  }
  async interruptTurn() {
    return { outcome: 'no-active-turn' } as const;
  }
  async respondToRequest(): Promise<void> {}
  async stopSession(threadId: string): Promise<void> {
    this.sessions.delete(threadId);
  }
  async stopAll(): Promise<void> {
    this.sessions.clear();
  }
  async listSessions(): Promise<ProviderSession[]> {
    return [...this.sessions.values()];
  }
  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }
  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }
  async getPrerequisites() {
    return [];
  }
}

function registry(adapter: ProviderAdapterShape): IProviderAdapterRegistry {
  return {
    register() {},
    get: (provider) => (provider === adapter.provider ? adapter : undefined),
    list: () => [adapter],
  };
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition not reached');
}

const makeTempDir = trackTempDirs();
/** The person at their own Station: a coding engine starts for its owner. */
const OWNER = { userId: LOCAL_OPERATOR_PRINCIPAL_ID };

describe('Station first-turn workload context', () => {
  let tmp: string;
  let eventStore: EventStore;
  let service: OrchestrationService | undefined;

  beforeEach(() => {
    tmp = makeTempDir('workload-first-turn-');
    eventStore = new EventStore(join(tmp, 'orchestration.sqlite'));
  });
  afterEach(async () => {
    await service?.shutdown();
    service = undefined;
    eventStore.close();
  });

  function start(
    adapter: FakeAdapter,
    limits: ((sessionId: string) => typeof LIMITS | undefined) | undefined,
  ) {
    service = new OrchestrationService({
      adapterRegistry: registry(adapter),
      eventBus: new EventBus(),
      eventStore,
      ...(limits ? { workloadEngineLimits: limits } : {}),
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    return service;
  }

  async function startSession(
    orchestration: OrchestrationService,
    threadId: string,
    cwd?: string,
  ) {
    await orchestration.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider: 'codex',
          ...(cwd ? { cwd } : {}),
          metadata: { ...OWNER },
        },
      },
      OWNER,
    );
  }

  async function send(
    orchestration: OrchestrationService,
    adapter: FakeAdapter,
    threadId: string,
    input: string,
  ) {
    const calls = adapter.sendTurn.mock.calls.length;
    await orchestration.dispatch(
      {
        type: 'sendTurn',
        input: { threadId, input },
      },
      OWNER,
    );
    await waitFor(() =>
      eventStore
        .listEvents(threadId)
        .some(
          (event) =>
            event.method === 'turn.started' &&
            event.turnId === `${threadId}-turn-${calls + 1}`,
        ),
    );
    return adapter.sendTurn.mock.calls.at(-1)?.[0];
  }

  test('an engine in an enforced scope is told its budget on its first turn only', async () => {
    const adapter = new FakeAdapter(true);
    const limits = vi.fn((_sessionId: string) => LIMITS);
    const orchestration = start(adapter, limits);
    await startSession(orchestration, 'thread-budget');
    const first = await send(orchestration, adapter, 'thread-budget', 'Hello');
    expect(first?.input).toContain('## Station workload budget');
    expect(first?.input).toContain('4915 MiB plus 256 MiB of swap');
    expect(first?.input.endsWith('\nHello')).toBe(true);
    expect(first?.displayInput).toBe('Hello');
    // Asked for this Session's own scope, whose limit may predate a change.
    expect(limits).toHaveBeenCalledWith('thread-budget');
    const second = await send(orchestration, adapter, 'thread-budget', 'Again');
    expect(second?.input).toBe('Again');
  });

  test('an engine that starts inside a jj repository is told so once, and one in a git repository is not', async () => {
    const adapter = new FakeAdapter(false);
    const orchestration = start(adapter, undefined);
    const jj = join(tmp, 'harbor');
    const git = join(jj, 'vendored');
    mkdirSync(join(jj, '.jj'), { recursive: true });
    mkdirSync(join(jj, '.git'));
    mkdirSync(join(jj, 'src'));
    mkdirSync(join(git, '.git'), { recursive: true });

    await startSession(orchestration, 'thread-jj', join(jj, 'src'));
    const first = await send(orchestration, adapter, 'thread-jj', 'Hello');
    expect(first?.input).toBe(
      'This repository uses jj. Use jj, not git, to commit, switch or push.\nHello',
    );
    expect(first?.displayInput).toBe('Hello');
    expect(
      (await send(orchestration, adapter, 'thread-jj', 'Again'))?.input,
    ).toBe('Again');

    await startSession(orchestration, 'thread-git', git);
    expect(
      (await send(orchestration, adapter, 'thread-git', 'Hello'))?.input,
    ).toBe('Hello');
  });

  test('an engine that started a new session (acp.session-started-fresh) is told its budget again, once', async () => {
    // The new engine session never received the first turn's budget line.
    const adapter = new FakeAdapter(true);
    const orchestration = start(adapter, () => LIMITS);
    await startSession(orchestration, 'thread-budget-fresh');
    const first = await send(
      orchestration,
      adapter,
      'thread-budget-fresh',
      'Hello',
    );
    expect(first?.input).toContain('## Station workload budget');
    adapter.publish({
      method: 'runtime.warning',
      threadId: 'thread-budget-fresh',
      severity: 'warning',
      code: ACP_SESSION_STARTED_FRESH_CODE,
      message: 'The engine started a new session.',
    });
    await waitFor(() =>
      eventStore
        .listEvents('thread-budget-fresh')
        .some(
          (event) =>
            (event.payload as { code?: string }).code ===
            ACP_SESSION_STARTED_FRESH_CODE,
        ),
    );
    const afterFresh = await send(
      orchestration,
      adapter,
      'thread-budget-fresh',
      'After',
    );
    expect(afterFresh?.input).toContain('## Station workload budget');
    expect(afterFresh?.displayInput).toBe('After');
    const next = await send(
      orchestration,
      adapter,
      'thread-budget-fresh',
      'Next',
    );
    expect(next?.input).toBe('Next');
  });

  test('a successor that resumed the native conversation is not told its budget again', async () => {
    const adapter = new FakeAdapter(true);
    const orchestration = start(adapter, () => LIMITS);
    const conversationId = 'conversation-resumed';
    await startSession(orchestration, conversationId);
    const first = await send(orchestration, adapter, conversationId, 'Hello');
    expect(first?.input).toContain('## Station workload budget');

    // The engine exits between turns; the next message starts a successor
    // Session that resumes the same native transcript, which already holds
    // the budget the first turn delivered.
    async function successorOf(resumed: boolean) {
      const successor = `${conversationId}:session:${randomUUID()}`;
      eventStore.reserveNextConversationSession({
        conversationId,
        predecessorSessionId: conversationId,
        proposedSessionId: successor,
        createdAt: new Date().toISOString(),
      });
      await startSession(orchestration, successor);
      adapter.publish({
        method: 'session.started',
        threadId: successor,
        sessionId: successor,
        initialState: 'created',
        // An engine reports the start's metadata back, its owner included.
        metadata: resumed
          ? { ...OWNER, nativeSessionResumed: true }
          : { ...OWNER },
      });
      await waitFor(() =>
        eventStore
          .listEvents(successor)
          .some((event) => event.method === 'session.started'),
      );
      return successor;
    }

    const resumed = await successorOf(true);
    const again = await send(orchestration, adapter, resumed, 'Continue');
    expect(again?.input).toBe('Continue');

    // A successor on a fresh native conversation has never been told.
    const fresh = await successorOf(false);
    const told = await send(orchestration, adapter, fresh, 'Restart');
    expect(told?.input).toContain('## Station workload budget');
    expect(told?.input.endsWith('\nRestart')).toBe(true);
  });

  test('no budget is claimed without enforcement or for an undeclared engine', async () => {
    const unenforced = new FakeAdapter(true);
    const orchestration = start(unenforced, () => undefined);
    await startSession(orchestration, 'thread-unenforced');
    expect(
      (await send(orchestration, unenforced, 'thread-unenforced', 'Hello'))
        ?.input,
    ).toBe('Hello');
    await orchestration.shutdown();

    const undeclared = new FakeAdapter(false);
    const second = start(undeclared, () => LIMITS);
    await startSession(second, 'thread-undeclared');
    expect(
      (await send(second, undeclared, 'thread-undeclared', 'Hello'))?.input,
    ).toBe('Hello');
  });

  test('a successor of a memory-killed Session receives the recovery note', async () => {
    const adapter = new FakeAdapter(false);
    const orchestration = start(adapter, undefined);
    const conversationId = 'conversation-oom';
    await startSession(orchestration, conversationId);
    await send(orchestration, adapter, conversationId, 'Regenerate icons');
    const turnId = `${conversationId}-turn-1`;
    for (const [callId, command] of [
      ['call-icons', 'npm run icons:generate'],
      ['call-lint', 'npx eslint .'],
      ['call-done', 'git status'],
    ])
      adapter.publish({
        method: 'tool.started',
        threadId: conversationId,
        turnId,
        itemId: callId,
        toolCallId: callId,
        toolName: 'shell_exec',
        arguments: { command, cwd: '/repo' },
      });
    adapter.publish({
      method: 'tool.completed',
      threadId: conversationId,
      turnId,
      itemId: 'call-done',
      toolCallId: 'call-done',
      toolName: 'shell_exec',
      status: 'completed',
      output: 'clean',
    });
    for (const callId of ['call-icons', 'call-lint'])
      adapter.publish({
        method: 'tool.completed',
        threadId: conversationId,
        turnId,
        itemId: callId,
        toolCallId: callId,
        toolName: 'shell_exec',
        status: 'unresolved',
        output: 'No result was reported before the session ended.',
      });
    adapter.publish({
      method: 'runtime.error',
      threadId: conversationId,
      turnId,
      severity: 'error',
      code: ENGINE_MEMORY_EXHAUSTED_CODE,
      message: 'Codex ran out of memory and was stopped.',
      details: {
        exitSignal: 'SIGKILL',
        workload: {
          result: 'oom-kill',
          memoryPeakBytes: 3072 * MIB,
          memoryMaxBytes: 3072 * MIB,
        },
      },
    });
    await waitFor(() =>
      eventStore
        .listEvents(conversationId)
        .some((event) => event.method === 'runtime.error'),
    );

    const successor = `${conversationId}:session:${randomUUID()}`;
    eventStore.reserveNextConversationSession({
      conversationId,
      predecessorSessionId: conversationId,
      proposedSessionId: successor,
      createdAt: new Date().toISOString(),
    });
    await startSession(orchestration, successor);
    const resumed = await send(orchestration, adapter, successor, 'Continue');
    expect(resumed?.displayInput).toBe('Continue');
    expect(resumed?.input).toContain('## Station recovery note');
    expect(resumed?.input).toContain('peak 3072 MiB against a 3072 MiB budget');
    expect(resumed?.input).toContain(
      '- `npm run icons:generate`\n- `npx eslint .`\n',
    );
    expect(resumed?.input).not.toContain('git status');
    expect(resumed?.input.endsWith('\nContinue')).toBe(true);

    const later = await send(orchestration, adapter, successor, 'Next');
    expect(later?.input).toBe('Next');
  });

  test('a successor of an ordinary failure receives no recovery note', async () => {
    const adapter = new FakeAdapter(false);
    const orchestration = start(adapter, undefined);
    const conversationId = 'conversation-crash';
    await startSession(orchestration, conversationId);
    await send(orchestration, adapter, conversationId, 'Work');
    adapter.publish({
      method: 'runtime.error',
      threadId: conversationId,
      turnId: `${conversationId}-turn-1`,
      severity: 'error',
      code: 'codex-turn-orphaned',
      message: 'Codex app-server exited before the turn finished.',
    });
    await waitFor(() =>
      eventStore
        .listEvents(conversationId)
        .some((event) => event.method === 'runtime.error'),
    );
    const successor = `${conversationId}:session:${randomUUID()}`;
    eventStore.reserveNextConversationSession({
      conversationId,
      predecessorSessionId: conversationId,
      proposedSessionId: successor,
      createdAt: new Date().toISOString(),
    });
    await startSession(orchestration, successor);
    expect(
      (await send(orchestration, adapter, successor, 'Again'))?.input,
    ).toBe('Again');
  });

  describe('the interrupted-work recovery note', () => {
    // A backgrounded subagent outlives its turn. When its engine ends (a
    // stop, a shutdown, a crash) the adapter settles its call `unresolved`,
    // but the next engine's conversation still shows the agent started, and
    // its completion notice can never arrive: without this note the agent
    // told the user the work was "still running" and waited on it forever.
    const publishInterruptedAgent = (
      adapter: FakeAdapter,
      threadId: string,
      turnId: string,
    ) => {
      adapter.publish({
        method: 'tool.started',
        threadId,
        turnId,
        itemId: 'toolu-lane-2',
        toolCallId: 'toolu-lane-2',
        toolName: 'Task (general-purpose)',
        arguments: {
          description: 'Lane 2: palette entry #4694',
          task_type: 'local_agent',
        },
      });
      adapter.publish({
        method: 'tool.started',
        threadId,
        turnId,
        itemId: 'toolu-quick',
        toolCallId: 'toolu-quick',
        toolName: 'Bash',
        arguments: { command: 'git status' },
      });
      adapter.publish({
        method: 'tool.completed',
        threadId,
        turnId,
        itemId: 'toolu-quick',
        toolCallId: 'toolu-quick',
        toolName: 'Bash',
        status: 'completed',
        output: 'clean',
      });
      // The engine ends after the turn: its open Task settles with no turn.
      adapter.publish({
        method: 'tool.completed',
        threadId,
        itemId: 'toolu-lane-2',
        toolCallId: 'toolu-lane-2',
        toolName: 'Task (general-purpose)',
        status: 'unresolved',
        output:
          'No result was reported before the session ended; whether the tool ran is unknown.',
      });
    };

    test('a successor Session is told which work its predecessor left running', async () => {
      const adapter = new FakeAdapter(false);
      const orchestration = start(adapter, undefined);
      const conversationId = 'conversation-interrupted';
      await startSession(orchestration, conversationId);
      await send(orchestration, adapter, conversationId, 'Drive the lanes');
      publishInterruptedAgent(
        adapter,
        conversationId,
        `${conversationId}-turn-1`,
      );
      await waitFor(() =>
        eventStore
          .listEvents(conversationId)
          .some(
            (event) =>
              event.method === 'tool.completed' &&
              (event.payload as { status?: string }).status === 'unresolved',
          ),
      );

      const successor = `${conversationId}:session:${randomUUID()}`;
      eventStore.reserveNextConversationSession({
        conversationId,
        predecessorSessionId: conversationId,
        proposedSessionId: successor,
        createdAt: new Date().toISOString(),
      });
      await startSession(orchestration, successor);
      const resumed = await send(orchestration, adapter, successor, 'Status?');
      expect(resumed?.displayInput).toBe('Status?');
      expect(resumed?.input).toContain('## Station recovery note');
      expect(resumed?.input).toContain(
        'no completion notice for it will arrive',
      );
      expect(resumed?.input).toContain('- `Lane 2: palette entry #4694`');
      expect(resumed?.input).not.toContain('git status');
      expect(resumed?.input.endsWith('\nStatus?')).toBe(true);
      // Told once: the next turn's window has nothing unresolved.
      expect(
        (await send(orchestration, adapter, successor, 'Next'))?.input,
      ).toBe('Next');
    });

    test('a Session whose own engine ended is told on its next turn, and only that turn', async () => {
      const adapter = new FakeAdapter(false);
      const orchestration = start(adapter, undefined);
      const threadId = 'thread-restarted-in-place';
      await startSession(orchestration, threadId);
      expect(
        (await send(orchestration, adapter, threadId, 'Work'))?.input,
      ).toBe('Work');
      publishInterruptedAgent(adapter, threadId, `${threadId}-turn-1`);
      await waitFor(() =>
        eventStore
          .listEvents(threadId)
          .some(
            (event) =>
              event.method === 'tool.completed' &&
              (event.payload as { status?: string }).status === 'unresolved',
          ),
      );
      const next = await send(orchestration, adapter, threadId, 'Status?');
      expect(next?.input).toContain('## Station recovery note');
      expect(next?.input).toContain('- `Lane 2: palette entry #4694`');
      expect(next?.input.endsWith('\nStatus?')).toBe(true);
      expect(
        (await send(orchestration, adapter, threadId, 'Again'))?.input,
      ).toBe('Again');
    });
  });
});
