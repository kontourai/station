/**
 * A Claude engine that dies, end to end: the real OrchestrationService, the
 * real ClaudeAdapter and the repository's fake `claude` process (no real
 * process can start). At every point at most one engine runs for the
 * conversation, and the person's next message runs in one new Session.
 */
import { join } from 'node:path';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { mockQuery, mockFindCliBinaryAsync, mockRunCliCommand } = vi.hoisted(
  () => ({
    mockQuery: vi.fn(),
    mockFindCliBinaryAsync: vi.fn(),
    mockRunCliCommand: vi.fn(),
  }),
);

vi.mock('../../../providers/adapters/claude-code-spawn.js', async (orig) => {
  const { fakeEngineProcessModule } = await import(
    '../../../providers/__tests__/claude-engine-process-test-utils.js'
  );
  return fakeEngineProcessModule(await orig<any>());
});
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  deleteSession: vi.fn(),
  forkSession: vi.fn(),
  listSessions: vi.fn(),
  query: (args: unknown) => mockQuery(args),
}));
vi.mock('../../../providers/auth/cli-auth.js', () => ({
  buildCliRuntimePrerequisites: vi.fn().mockResolvedValue([]),
  augmentedSpawnEnv: vi.fn(),
  findCliBinaryAsync: mockFindCliBinaryAsync,
  runCliCommand: mockRunCliCommand,
}));

import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  FakeClaudeChild,
  startFakeClaudeEngine,
} from '../../../providers/__tests__/claude-engine-process-test-utils.js';
import { ClaudeAdapter } from '../../../providers/adapters/claude-adapter.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { PollSessionSnapshot } from '../attached-session-poll-snapshot.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

function endableQuery() {
  const pending: unknown[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  let failure: Error | undefined;
  const end = () => {
    ended = true;
    wake?.();
    wake = null;
  };
  return {
    push(m: unknown) {
      pending.push(m);
      wake?.();
      wake = null;
    },
    end,
    crash(e: Error) {
      failure = e;
      end();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (pending.length === 0) {
          if (failure) throw failure;
          if (ended) return;
          await new Promise<void>((r) => {
            wake = r;
          });
        }
        yield pending.shift();
      }
    },
    stopTask: vi.fn(),
    interrupt: vi.fn().mockResolvedValue(undefined),
    supportedModels: vi.fn().mockResolvedValue([]),
    close: vi.fn().mockImplementation(() => end()),
    setModel: vi.fn().mockResolvedValue(undefined),
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
    applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    mcpServerStatus: vi.fn().mockResolvedValue([]),
  };
}

const tempDir = trackTempDirs();
let dir: string;
let store: EventStore;
let service: OrchestrationService;
let adapter: ClaudeAdapter;
const warn = vi.fn();
/** Sessions whose launch configuration #5380's fingerprint found replaced. */
const replaced = new Set<string>();
const engines: FakeClaudeChild[] = [];

function startEngine() {
  const options = mockQuery.mock.calls.at(-1)?.[0]?.options;
  startFakeClaudeEngine(options);
  const child = FakeClaudeChild.newest!;
  engines.push(child);
  return child;
}
const alive = () =>
  engines.filter((c) => c.exitCode === null && c.signalCode === null);

/** Station over the current store and adapter; a second call is a restart. */
function newService() {
  const registry: IProviderAdapterRegistry = {
    register() {},
    get: (p: string) => (p === 'claude' ? (adapter as never) : undefined),
    list: () => [adapter as never],
  } as never;
  return new OrchestrationService({
    adapterRegistry: registry,
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn },
    preToolPolicyReplaced: async (threadId: string) => replaced.has(threadId),
  });
}

/** Tied to the store the way the Station's runtime ties it. */
const newAdapter = () =>
  new ClaudeAdapter({
    engineExitStreamGraceMs: 20,
    nativeSessionOwnership: {
      assertMutable: (id) => store.assertNativeSessionMutable(id),
      claim: (key, id, rebind, resumeCursor) =>
        store.claimNativeSessionIdentity(key, id, rebind, resumeCursor),
      retired: (id) => store.recordNativeSessionRetired(id),
    },
  });
beforeEach(() => {
  dir = tempDir('zz-verify-claude-');
  store = new EventStore(join(dir, 'o.sqlite'));
  mockFindCliBinaryAsync.mockResolvedValue(null);
  mockRunCliCommand.mockResolvedValue(null);
  adapter = newAdapter();
  warn.mockReset();
  service = newService();
  engines.length = 0;
  replaced.clear();
});
afterEach(async () => {
  await service.shutdown().catch(() => undefined);
  store.close();
  mockQuery.mockReset();
});

const T = 'conv-engine-exit';
const methods = (t = T) =>
  store.listEvents(t).map((e) => (e.payload as any).method as string);
const settle = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5));
};
async function start(threadId = T) {
  const q = endableQuery();
  mockQuery.mockReturnValue(q);
  await service.dispatch({
    type: 'startSession',
    input: { threadId, provider: 'claude' },
  } as never);
  const child = startEngine();
  return { q, child };
}
let key = 0;
const send = (threadId: string, extra: Record<string, unknown> = {}) =>
  service
    .dispatch({
      type: 'sendTurn',
      input: { threadId, input: 'hi', clientTurnId: `k${++key}`, ...extra },
    } as never)
    .then(
      (r: any) => ({ ok: true as const, turnId: r.turnId }),
      (e: any) => ({
        ok: false as const,
        code: e?.code,
        message: String(e?.message),
      }),
    );
async function snapshot(threadId = T) {
  const d = await service.readSession(threadId, INTERNAL_SESSION_READ_SCOPE);
  return {
    status: d?.session.status,
    lifecycle: d?.session.lifecycleState,
    hasActiveTurn: d?.session.hasActiveTurn,
  };
}

type Continuation = {
  sessionId: string;
  startRequired: boolean;
  resumeCursor?: unknown;
  transcriptSeed?: string;
  contextSeed?: { pinDigest: string; seedDigest: string };
};

/** What the foreground continue seam does: resolve, start if needed, send. */
async function continueConversation(message: string) {
  const cont = (await service.resolveConversationContinuation(
    T,
    INTERNAL_SESSION_READ_SCOPE as never,
    { provider: 'claude' } as never,
  )) as Continuation;
  if (!cont.startRequired) return { cont, sent: await send(cont.sessionId) };
  const ck = `succ-${++key}`;
  mockQuery.mockReturnValue(endableQuery());
  await service.dispatch({
    type: 'startSession',
    input: {
      threadId: cont.sessionId,
      provider: 'claude',
      ...(cont.resumeCursor !== undefined
        ? { resumeCursor: cont.resumeCursor }
        : {}),
      persistSession: true,
      metadata: {
        conversationId: T,
        ...(cont.contextSeed
          ? {
              conversationStartSeedCarrier: {
                pinDigest: cont.contextSeed.pinDigest,
                seedDigest: cont.contextSeed.seedDigest,
                clientTurnId: ck,
              },
            }
          : {}),
      },
    },
  } as never);
  startEngine();
  const sent = await service
    .dispatch({
      type: 'sendTurn',
      input: {
        threadId: cont.sessionId,
        input: message,
        clientTurnId: ck,
        ...(cont.transcriptSeed ? { ambientContext: cont.transcriptSeed } : {}),
      },
    } as never)
    .then(
      (r: any) => ({ ok: true as const, turnId: r.turnId }),
      (e: any) => ({
        ok: false as const,
        code: e?.code,
        message: String(e?.message),
      }),
    );
  return { cont, sent };
}

const count = (method: string, t = T) =>
  methods(t).filter((m) => m === method).length;

/** The engine dies the way SIGTERM does: its kill is answered by an exit. */
function killExits(child: FakeClaudeChild) {
  child.kill = (signal?: NodeJS.Signals) => {
    child.killed = true;
    child.exit(null, signal ?? 'SIGTERM');
    child.closeStderr();
    return true;
  };
}

describe('a Claude engine that dies, through the real service and adapter', () => {
  test('a failed stream with the engine alive: the engine is stopped first, then the conversation continues in one new engine', async () => {
    const { q, child } = await start();
    await settle();
    killExits(child);
    q.crash(new Error('Unexpected token in JSON at position 0'));
    await vi.waitFor(() => expect(methods()).toContain('session.exited'), {
      timeout: 5000,
    });
    expect(child.killed).toBe(true);
    expect(alive()).toHaveLength(0);
    expect(count('runtime.error')).toBe(1);
    expect(count('session.exited')).toBe(1);
    const { cont, sent } = await continueConversation('are you there');
    expect(cont).toMatchObject({ startRequired: true });
    expect(cont.sessionId).not.toBe(T);
    expect(sent).toMatchObject({ ok: true });
    expect(alive()).toHaveLength(1);
  });

  test('a failed stream whose engine will not die: no second engine is started', async () => {
    const { q, child } = await start();
    await settle();
    // Signals are ignored: the process never exits.
    child.kill = () => true;
    q.crash(new Error('Unexpected token in JSON at position 0'));
    await vi.waitFor(() => expect(methods()).toContain('runtime.error'));
    // Past the bounded termination (grace plus forced kill).
    await new Promise((r) => setTimeout(r, 1_500));
    expect(adapter.engineEnded(T)).toBe(false);
    const starts = mockQuery.mock.calls.length;
    const refused = await continueConversation('are you there').then(
      () => undefined,
      (error: unknown) => error as { code?: string; message?: string },
    );
    expect(refused).toMatchObject({
      code: 'conversation_predecessor_engine_live',
    });
    expect(refused?.message).toMatch(
      /did not start a new one beside it and nothing was sent/,
    );
    expect(mockQuery.mock.calls.length).toBe(starts);
    expect(engines).toHaveLength(1);
    expect(alive()).toHaveLength(1);
  });

  test('Continue with another Agent while the failed engine will not die: refused, nothing reserved', async () => {
    const { q, child } = await start();
    await settle();
    child.kill = () => true;
    q.crash(new Error('Unexpected token in JSON at position 0'));
    await vi.waitFor(() => expect(methods()).toContain('runtime.error'));
    await new Promise((r) => setTimeout(r, 1_500));
    expect(adapter.engineEnded(T)).toBe(false);
    const handoff = (n: number) =>
      service.prepareConversationHandoff(T, INTERNAL_SESSION_READ_SCOPE, {
        agentId: 'other-agent',
        environmentId: 'local',
        idempotencyKey: `handoff-${n}`,
        messageDigest: 'digest',
      });
    const refused = await handoff(1).then(
      () => undefined,
      (error: unknown) => error as { code?: string },
    );
    expect(refused).toMatchObject({
      code: 'conversation_predecessor_engine_live',
    });
    expect(store.conversationHandoffForPredecessor(T)).toBeFalsy();
    expect(engines).toHaveLength(1);
    // A fork is another conversation and starts no engine: not refused.
    await expect(
      service.readConversationForkSource(T, INTERNAL_SESSION_READ_SCOPE),
    ).resolves.not.toBeNull();
    // Once the process exits, the same Agent change is accepted.
    child.exit(null, 'SIGKILL');
    child.closeStderr();
    await vi.waitFor(() => expect(adapter.engineEnded(T)).toBe(true));
    await expect(handoff(2)).resolves.toMatchObject({
      marker: { predecessorSessionId: T },
    });
  });

  test('a message sent after the exit is seen but before the Session ends is never accepted into the dead engine', async () => {
    const childWorkload = await import(
      '@kontourai/station-shared/child-workload'
    );
    let release: (v: undefined) => void = () => {};
    const outcome = vi
      .spyOn(childWorkload, 'childWorkloadOutcome')
      .mockReturnValue(new Promise((r) => (release = r)) as never);
    try {
      const { q, child } = await start();
      await settle();
      q.setModel.mockImplementation(async () => {
        child.exit(null, 'SIGTERM');
        child.closeStderr();
        throw new Error('Claude Code process terminated by signal SIGTERM');
      });
      const first = await send(T, { modelId: 'claude-other-model' });
      expect(first).toMatchObject({
        ok: false,
        code: 'foreground_message_indeterminate',
      });
      await vi.waitFor(() => expect(adapter.engineEnded(T)).toBe(true));
      expect(methods()).not.toContain('session.exited');
      // Inside the window: the held start settles, and this send is refused
      // before anything is queued into the exited engine.
      const second = await send(T);
      expect(second).toMatchObject({ ok: false });
      expect(second.ok ? '' : second.message).toMatch(
        /engine has exited and Station is closing the Session, so nothing was sent/,
      );
      expect(count('turn.started')).toBe(0);
      release(undefined);
      await vi.waitFor(() => expect(methods()).toContain('session.exited'), {
        timeout: 5000,
      });
      // Sent again, it runs in a new Session.
      const { cont, sent } = await continueConversation('are you there');
      expect(cont.sessionId).not.toBe(T);
      expect(sent).toMatchObject({ ok: true });
      expect(alive()).toHaveLength(1);
    } finally {
      outcome.mockRestore();
    }
  });

  test('a failed turn whose engine exit is seen before the Session ends: the conversation continues in one new engine, not refused as still stopping', async () => {
    const childWorkload = await import(
      '@kontourai/station-shared/child-workload'
    );
    let release: (v: undefined) => void = () => {};
    const outcome = vi
      .spyOn(childWorkload, 'childWorkloadOutcome')
      .mockReturnValue(new Promise((r) => (release = r)) as never);
    try {
      const { q, child } = await start();
      await settle();
      expect(await send(T)).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(methods()).toContain('turn.started'));
      q.push({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        result: 'API Error: overloaded',
        stop_reason: 'end_turn',
        num_turns: 1,
        usage: { input_tokens: 1, output_tokens: 1 },
        uuid: 'result-failed',
        session_id: T,
      });
      await vi.waitFor(async () =>
        expect((await snapshot()).status).toBe('error'),
      );
      child.exit(null, 'SIGKILL');
      child.closeStderr();
      await vi.waitFor(() => expect(adapter.engineEnded(T)).toBe(true));
      // The window: the exit is seen, the Session's end is not yet published.
      expect(methods()).not.toContain('session.exited');
      const { cont, sent } = await continueConversation('are you there');
      expect(cont).toMatchObject({ startRequired: true });
      expect(cont.sessionId).not.toBe(T);
      expect(sent).toMatchObject({ ok: true });
      expect(engines).toHaveLength(2);
      expect(alive()).toEqual([engines[1]]);
      release(undefined);
    } finally {
      outcome.mockRestore();
    }
  });

  test('the engine dies inside the turn start: that message is recorded as interrupted, with its banner', async () => {
    const { q, child } = await start();
    await settle();
    q.setModel.mockImplementation(async () => {
      child.exit(null, 'SIGTERM');
      child.closeStderr();
      throw new Error('Claude Code process terminated by signal SIGTERM');
    });
    const first = await send(T, { modelId: 'claude-other-model' });
    expect(first).toMatchObject({
      ok: false,
      code: 'foreground_message_indeterminate',
    });
    // No further message is sent: the exit alone must not leave it silent.
    await vi.waitFor(() => expect(methods()).toContain('session.exited'), {
      timeout: 5000,
    });
    const events = store.listEvents(T);
    const banner = events.find((e) => e.id.startsWith('turn-interrupted:'));
    expect(banner?.payload).toMatchObject({
      method: 'session.state-changed',
      interruptedTurnBoundary: { priorState: 'indeterminate' },
    });
    // Recorded before the Session's end, which then has nothing to retire.
    expect(events.indexOf(banner!)).toBeLessThan(
      events.findIndex((e) => (e.payload as any).method === 'session.exited'),
    );
    expect(count('session.exited')).toBe(1);
    const { cont, sent } = await continueConversation('are you there');
    expect(cont.sessionId).not.toBe(T);
    expect(sent).toMatchObject({ ok: true });
    expect(alive()).toHaveLength(1);
  });

  test('the engine dies inside the turn start, then Continue with another Agent: the held start is settled and the change is accepted', async () => {
    const { q, child } = await start();
    await settle();
    q.setModel.mockImplementation(async () => {
      child.exit(null, 'SIGTERM');
      child.closeStderr();
      throw new Error('Claude Code process terminated by signal SIGTERM');
    });
    expect(await send(T, { modelId: 'claude-other-model' })).toMatchObject({
      ok: false,
      code: 'foreground_message_indeterminate',
    });
    await vi.waitFor(() => expect(methods()).toContain('session.exited'), {
      timeout: 5000,
    });
    await expect(
      service.prepareConversationHandoff(T, INTERNAL_SESSION_READ_SCOPE, {
        agentId: 'other-agent',
        environmentId: 'local',
        idempotencyKey: 'handoff-held',
        messageDigest: 'digest',
      }),
    ).resolves.toMatchObject({ marker: { predecessorSessionId: T } });
    expect(
      store.listEvents(T).some((e) => e.id.startsWith('turn-interrupted:')),
    ).toBe(true);
    expect(alive()).toHaveLength(0);
  });

  for (const during of ['a tool call', 'streaming'] as const) {
    test(`the engine dies during ${during}: one failure, one exit, then one new engine`, async () => {
      const { q, child } = await start();
      await settle();
      const turn = await send(T);
      expect(turn).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(methods()).toContain('turn.started'));
      if (during === 'a tool call') {
        q.push({
          type: 'assistant',
          parent_tool_use_id: null,
          message: {
            content: [
              { type: 'tool_use', id: 'toolu-open', name: 'Bash', input: {} },
            ],
          },
          uuid: 'assistant-1',
          session_id: T,
        });
        await vi.waitFor(() => expect(methods()).toContain('tool.started'));
      } else {
        q.push({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'half an ans' },
          },
          uuid: 'delta-1',
          session_id: T,
        });
        await vi.waitFor(() =>
          expect(methods()).toContain('content.text-delta'),
        );
      }
      // SIGKILL: the stream says nothing; the exit ends it.
      child.exit(null, 'SIGKILL');
      child.closeStderr();
      await vi.waitFor(() => expect(methods()).toContain('session.exited'), {
        timeout: 5000,
      });
      await settle();
      expect(count('runtime.error')).toBe(1);
      expect(count('session.exited')).toBe(1);
      const failure = store
        .listEvents(T)
        .find((e) => (e.payload as any).method === 'runtime.error')!
        .payload as any;
      expect(failure).toMatchObject({
        turnId: turn.ok ? turn.turnId : '',
        kind: 'engine_crashed',
      });
      if (during === 'a tool call')
        expect(
          store
            .listEvents(T)
            .map((e) => e.payload as any)
            .find((p) => p.method === 'tool.completed'),
        ).toMatchObject({ toolCallId: 'toolu-open' });
      expect((await snapshot()).hasActiveTurn).toBe(false);
      const { cont, sent } = await continueConversation('are you there');
      expect(cont.sessionId).not.toBe(T);
      expect(sent).toMatchObject({ ok: true });
      expect(alive()).toHaveLength(1);
    });
  }
});

describe('a Claude engine that dies after its launch configuration was replaced', () => {
  /** A resumable Session (a native cursor), as a restart in place needs. */
  async function startResumable() {
    const q = endableQuery();
    mockQuery.mockReturnValue(q);
    await service.dispatch({
      type: 'startSession',
      input: {
        threadId: T,
        provider: 'claude',
        persistSession: true,
        resumeCursor: 'native-original',
      },
    } as never);
    return { q, child: startEngine() };
  }
  /** The engine ignores signals until the test lets it exit. */
  function stubbornKill(child: FakeClaudeChild) {
    const kills: Array<NodeJS.Signals | undefined> = [];
    child.kill = (signal?: NodeJS.Signals) => {
      kills.push(signal);
      child.killed = true;
      return true;
    };
    return kills;
  }
  const refusalOf = (error: unknown) => {
    const e = error as { code?: string; message?: string };
    return { code: e?.code, message: e?.message };
  };

  test('a failed stream with the engine alive: the successor waits for the exit, and retiring the dead predecessor stops nothing again', async () => {
    const { q, child } = await start();
    await settle();
    replaced.add(T);
    const kills = stubbornKill(child);
    q.crash(new Error('Unexpected token in JSON at position 0'));
    await vi.waitFor(() => expect(methods()).toContain('runtime.error'));
    await vi.waitFor(() => expect(kills.length).toBeGreaterThan(0));
    const lineage = store.conversationSessions(T).length;
    const refused = await continueConversation('are you there').then(
      () => undefined,
      refusalOf,
    );
    expect(refused).toMatchObject({
      code: 'conversation_predecessor_engine_live',
    });
    // Nothing reserved, nothing started beside the live process.
    expect(store.conversationSessions(T)).toHaveLength(lineage);
    expect(mockQuery.mock.calls).toHaveLength(1);
    const killsBeforeExit = kills.length;
    child.exit(null, 'SIGTERM');
    child.closeStderr();
    await vi.waitFor(() => expect(methods()).toContain('session.exited'), {
      timeout: 5000,
    });
    const { cont, sent } = await continueConversation('are you there');
    expect(cont.sessionId).not.toBe(T);
    expect(sent).toMatchObject({ ok: true });
    // The successor's retirement of the replaced predecessor found its engine
    // gone: no further signal, and nothing it logged.
    expect(kills).toHaveLength(killsBeforeExit);
    expect(warn).not.toHaveBeenCalled();
    expect(engines).toHaveLength(2);
    expect(alive()).toHaveLength(1);
    expect(count('session.exited')).toBe(1);
  });

  test('a replaced Session whose engine exits while idle: the next message continues in a new Session, not held', async () => {
    const { child } = await start();
    await settle();
    replaced.add(T);
    child.exit(null, 'SIGKILL');
    child.closeStderr();
    await vi.waitFor(() => expect(methods()).toContain('session.exited'), {
      timeout: 5000,
    });
    const { cont, sent } = await continueConversation('are you there');
    expect(cont).toMatchObject({ startRequired: true });
    expect(cont.sessionId).not.toBe(T);
    expect(sent).toMatchObject({ ok: true });
    expect(engines).toHaveLength(2);
    expect(alive()).toHaveLength(1);
  });

  test('a held turn start on a Session replaced before its engine ends: the start settles, and a send in the window gets the exit notice', async () => {
    const childWorkload = await import(
      '@kontourai/station-shared/child-workload'
    );
    let release: (v: undefined) => void = () => {};
    const outcome = vi
      .spyOn(childWorkload, 'childWorkloadOutcome')
      .mockReturnValue(new Promise((r) => (release = r)) as never);
    try {
      const { q, child } = await start();
      await settle();
      q.setModel.mockImplementation(async () => {
        // The configuration changes while the start is in flight, then the
        // engine dies inside it.
        replaced.add(T);
        await new Promise((r) => setTimeout(r, 20));
        child.exit(null, 'SIGTERM');
        child.closeStderr();
        throw new Error('Claude Code process terminated by signal SIGTERM');
      });
      const first = await send(T, { modelId: 'claude-other-model' });
      expect(first).toMatchObject({
        ok: false,
        code: 'foreground_message_indeterminate',
      });
      await vi.waitFor(() => expect(adapter.engineEnded(T)).toBe(true));
      // Before the Session ends: the exited engine's own refusal, not a claim
      // that work is still running under the old settings.
      const window = await send(T);
      expect(window).toMatchObject({ ok: false });
      expect(window.ok ? undefined : window.code).not.toBe(
        'session_configuration_replaced',
      );
      expect(window.ok ? '' : window.message).toMatch(
        /engine has exited and Station is closing the Session, so nothing was sent/,
      );
      release(undefined);
      await vi.waitFor(() => expect(methods()).toContain('session.exited'), {
        timeout: 5000,
      });
      expect(
        store.listEvents(T).some((e) => e.id.startsWith('turn-interrupted:')),
      ).toBe(true);
      const { cont, sent } = await continueConversation('are you there');
      expect(cont.sessionId).not.toBe(T);
      expect(sent).toMatchObject({ ok: true });
      expect(alive()).toHaveLength(1);
    } finally {
      outcome.mockRestore();
    }
  });

  test('a send that arrives while a restart in place stops the old engine is never accepted into it', async () => {
    const { child: old } = await startResumable();
    await settle();
    replaced.add(T);
    let during: ReturnType<typeof send> | undefined;
    old.kill = (signal?: NodeJS.Signals) => {
      old.killed = true;
      // The second send lands while the park is stopping this engine.
      during ??= send(T);
      setTimeout(() => {
        old.exit(null, signal ?? 'SIGTERM');
        old.closeStderr();
      }, 30);
      return true;
    };
    // The restarted engine binds the current configuration.
    mockQuery.mockImplementation(() => {
      replaced.delete(T);
      const next = endableQuery();
      queueMicrotask(() => startEngine());
      return next;
    });
    const first = await send(T);
    const second = await during!;
    // Both sends wait for the park and either may reach the restarted engine
    // first: one runs there, and the other is refused because that turn is
    // running, which is true, and not with a claim about the old settings.
    const outcomes = [first, second];
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    const refused = outcomes.find((o) => !o.ok);
    expect(refused?.ok ? '' : refused?.message).toMatch(
      /already has an active turn/,
    );
    expect(refused?.ok ? undefined : refused?.code).not.toBe(
      'session_configuration_replaced',
    );
    expect(mockQuery.mock.calls).toHaveLength(2);
    expect(engines).toHaveLength(2);
    expect(alive()).toEqual([engines[1]]);
    expect(count('turn.started')).toBe(1);
  });

  test('a failed, replaced Session whose process is alive: the live-engine refusal is returned, and nothing restarts it in place', async () => {
    const { q, child } = await startResumable();
    await settle();
    replaced.add(T);
    const kills = stubbornKill(child);
    q.crash(new Error('Unexpected token in JSON at position 0'));
    await vi.waitFor(() => expect(methods()).toContain('runtime.error'));
    // The adapter's own bounded stop ends with SIGKILL; count after it, so
    // only a later kill (a restart in place) is caught.
    await vi.waitFor(() => expect(kills).toContain('SIGKILL'), {
      timeout: 5000,
    });
    const killsAfterFailure = kills.length;
    const continued = await continueConversation('are you there').then(
      () => undefined,
      refusalOf,
    );
    expect(continued).toMatchObject({
      code: 'conversation_predecessor_engine_live',
    });
    expect(continued?.message).toMatch(
      /process has not stopped yet, so Station did not start a new one beside it and nothing was sent/,
    );
    // A send naming the failed Session itself is the adapter's own refusal:
    // the settings notice would promise a restart this Session cannot take.
    const direct = await send(T);
    expect(direct).toMatchObject({ ok: false });
    expect(direct.ok ? undefined : direct.code).not.toBe(
      'session_configuration_replaced',
    );
    expect(direct.ok ? '' : direct.message).toMatch(/takes no more turns/);
    expect(kills).toHaveLength(killsAfterFailure);
    expect(mockQuery.mock.calls).toHaveLength(1);
    expect(alive()).toEqual([child]);
  });

  test('a first turn that ends at once keeps its Claude conversation over a restart', async () => {
    const { q } = await start();
    const sent = await send(T);
    expect(sent).toMatchObject({ ok: true });
    // The engine takes the message; only then can the turn end.
    const input = mockQuery.mock.calls[0]![0].prompt[Symbol.asyncIterator]();
    await input.next();
    await vi.waitFor(() => expect(methods()).toContain('turn.started'));
    // Named and finished in one go, before anything lists the live Sessions.
    q.push({
      type: 'system',
      subtype: 'init',
      session_id: 'claude-native-1',
      cwd: dir,
      model: 'claude-sonnet',
      tools: [],
      mcp_servers: [],
    });
    q.push({
      type: 'result',
      subtype: 'success',
      session_id: 'claude-native-1',
      is_error: false,
      result: 'done',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      uuid: 'result-1',
    });
    await vi.waitFor(() => expect(methods()).toContain('turn.completed'));

    const stored = store.readSessionByThread(T);
    expect(adapter.nativeSessionIdentity(stored?.resumeCursor)).toEqual({
      sessionId: 'claude-native-1',
    });
    // The transcript Claude Code wrote for this chat is Station's own, so it
    // is not offered again as one from outside.
    expect(
      new PollSessionSnapshot(store.readSessions()).ownsNativeSession(
        { provider: 'claude', sessionId: 'claude-native-1' } as never,
        adapter as never,
      ),
    ).toBe(true);

    // Station ends without a goodbye; the next one reads only the store.
    const before = service;
    const engineBefore = adapter;
    adapter = newAdapter();
    service = newService();
    try {
      mockQuery.mockClear();
      mockQuery.mockReturnValue(endableQuery());
      const { cont, sent: next } = await continueConversation('and tomorrow?');
      expect(next).toMatchObject({ ok: true });
      // The same Claude conversation goes on, not a new one with a copy.
      expect(cont.transcriptSeed).toBeUndefined();
      expect(mockQuery).toHaveBeenCalledOnce();
      expect(mockQuery.mock.calls[0]![0].options.resume).toBe(
        'claude-native-1',
      );
    } finally {
      await before.shutdown().catch(() => undefined);
      await engineBefore.stopAll().catch(() => undefined);
    }
  });
});
