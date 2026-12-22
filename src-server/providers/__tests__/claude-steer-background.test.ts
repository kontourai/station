import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * #6859: a steer sent while a command or subagent runs in the foreground.
 * Drives the real `ClaudeAdapter`; frame shapes and their order come from a
 * live capture of claude 2.1.346 (SDK 0.3.346) moving such calls.
 */

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }));

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  deleteSession: vi.fn(),
  forkSession: vi.fn(),
  listSessions: vi.fn(),
  query: mockQuery,
}));

vi.mock('../auth/cli-auth.js', () => ({
  buildCliRuntimePrerequisites: vi.fn(),
  augmentedSpawnEnv: vi.fn(),
  findCliBinaryAsync: vi.fn().mockResolvedValue(null),
  runCliCommand: vi.fn().mockResolvedValue(null),
}));

import { ClaudeAdapter } from '../adapters/claude-adapter.js';

const THREAD = 'thread-steer-background';
const GRACE_MS = 3_000;

function createQuery() {
  const pending: unknown[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  return {
    push(message: unknown) {
      pending.push(message);
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      while (!closed) {
        if (pending.length > 0) yield pending.shift();
        else
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
      }
    },
    backgroundTasks: vi.fn<(toolUseId: string) => Promise<boolean>>(),
    interrupt: vi.fn().mockResolvedValue({ still_queued: [] }),
    supportedModels: vi.fn().mockResolvedValue([]),
    close: vi.fn(() => {
      closed = true;
      wake?.();
    }),
    setModel: vi.fn().mockResolvedValue(undefined),
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
    applyFlagSettings: vi.fn().mockResolvedValue(undefined),
  };
}

describe('steering Claude during a long foreground call (#6859)', () => {
  let query: ReturnType<typeof createQuery>;
  let adapter: ClaudeAdapter;
  let events: CanonicalRuntimeEvent[];
  let turnId: string;
  let prompts: AsyncIterator<{ uuid: string }>;
  const warn = vi.fn();

  const frame = async (message: Record<string, unknown>) => {
    query.push({ session_id: 'native', uuid: crypto.randomUUID(), ...message });
    await vi.advanceTimersByTimeAsync(0);
  };
  const lifecycle = (command_uuid: string, state: string) =>
    frame({ type: 'command_lifecycle', command_uuid, state });
  const stream = (type: string, id = 'msg-1') =>
    frame({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: type === 'message_start' ? { type, message: { id } } : { type },
    });
  const toolUse = (id: string, name = 'Bash', messageId = 'msg-1') =>
    frame({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        id: messageId,
        content: [{ type: 'tool_use', id, name, input: {} }],
      },
    });
  const taskStarted = (id: string, is_backgrounded = false) =>
    frame({
      type: 'system',
      subtype: 'task_started',
      task_id: `task-${id}`,
      tool_use_id: id,
      description: id,
      task_type: 'local_bash',
      is_backgrounded,
    });
  const toolResult = (id: string, content = 'ok') =>
    frame({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content }],
      },
    });
  const result = () =>
    frame({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'done',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  const runForeground = async (id: string, name = 'Bash') => {
    await toolUse(id, name);
    await taskStarted(id);
  };
  const steer = async (text = 'look at this first') => {
    await adapter.steerTurn(THREAD, text, turnId);
    return (await prompts.next()).value.uuid;
  };
  const moves = () => query.backgroundTasks.mock.calls.map(([id]) => id);
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(async () => {
    // Agent shells may set it; it must not decide which home this reads.
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
    warn.mockReset();
    query = createQuery();
    query.backgroundTasks.mockResolvedValue(true);
    mockQuery.mockReturnValue(query);
    adapter = new ClaudeAdapter({
      logger: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
    } as unknown as ConstructorParameters<typeof ClaudeAdapter>[0]);
    events = [];
    void (async () => {
      for await (const event of adapter.streamEvents()) events.push(event);
    })();
    await adapter.startSession({ provider: 'claude', threadId: THREAD });
    prompts = mockQuery.mock.calls.at(-1)![0].prompt[Symbol.asyncIterator]();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    ({ turnId } = await adapter.sendTurn({ threadId: THREAD, input: 'go' }));
    await prompts.next();
    await lifecycle(turnId, 'started');
    await frame({
      type: 'system',
      subtype: 'init',
      model: 'claude',
      capabilities: ['msg_lifecycle_v1'],
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await adapter.stopSession(THREAD);
    mockQuery.mockReset();
    vi.unstubAllEnvs();
  });

  test.each(['Bash', 'Agent'])(
    'moves a long %s aside after the grace; the turn stays open and its result still arrives',
    async (name) => {
      await runForeground('call', name);
      const uuid = await steer();
      await wait(GRACE_MS - 1);
      expect(moves()).toEqual([]);
      await wait(1);
      expect(moves()).toEqual(['call']);

      await frame({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'task-call',
        patch: { is_backgrounded: true },
      });
      await toolResult('call', 'Command was manually backgrounded');
      await lifecycle(uuid, 'started');
      const ended = () =>
        events.filter((event) => event.method === 'turn.completed');
      // Moving the call settles nothing by itself.
      expect(ended()).toEqual([]);
      await result();
      expect(ended()).toMatchObject([{ turnId }]);

      await frame({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'task-call',
        tool_use_id: 'call',
        status: 'completed',
        summary: 'the real output',
      });
      expect(
        events.filter((event) => event.method === 'tool.completed').at(-1),
      ).toMatchObject({
        toolCallId: 'call',
        turnId,
        status: 'success',
        output: 'the real output',
      });
      await wait(60_000);
      expect(moves()).toEqual(['call']);
    },
  );

  test('a call that already ran past the grace moves as soon as the steer is sent', async () => {
    await runForeground('call');
    await wait(60_000);
    expect(moves()).toEqual([]);
    await steer();
    expect(moves()).toEqual(['call']);
  });

  test('a long call that starts after the steer is moved too', async () => {
    await steer();
    await runForeground('call');
    await wait(GRACE_MS);
    expect(moves()).toEqual(['call']);
  });

  test('a command that finishes during the grace is left alone', async () => {
    await runForeground('call');
    await steer();
    await wait(GRACE_MS - 1);
    await toolResult('call');
    expect(vi.getTimerCount()).toBe(0);
    await wait(60_000);
    expect(moves()).toEqual([]);
  });

  test('a call the engine has not reported running is left alone', async () => {
    // It may be waiting for an approval, or be quick.
    await toolUse('call');
    await steer();
    await wait(60_000);
    expect(moves()).toEqual([]);
    await taskStarted('call');
    await wait(GRACE_MS);
    expect(moves()).toEqual(['call']);
  });

  test('a steer Claude already took moves nothing', async () => {
    await runForeground('call');
    const uuid = await steer();
    await lifecycle(uuid, 'started');
    expect(vi.getTimerCount()).toBe(0);
    await wait(60_000);
    expect(moves()).toEqual([]);
  });

  test('several steers share one move, and one still unread keeps it armed', async () => {
    await runForeground('call');
    const first = await steer('one');
    await wait(1_000);
    await steer('two');
    await lifecycle(first, 'started');
    await wait(GRACE_MS);
    expect(moves()).toEqual(['call']);
  });

  test('subagents running side by side are each moved', async () => {
    await runForeground('a', 'Agent');
    await runForeground('b', 'Agent');
    await steer();
    await wait(GRACE_MS);
    expect(moves()).toEqual(['a', 'b']);
  });

  test('a call that a later call of its message waits for stays in the foreground', async () => {
    await runForeground('make');
    await toolUse('make-test');
    await steer();
    await wait(60_000);
    expect(moves()).toEqual([]);
    await toolResult('make');
    await taskStarted('make-test');
    await wait(GRACE_MS);
    expect(moves()).toEqual(['make-test']);
  });

  test('nothing moves while the reply may still add calls to the batch', async () => {
    await stream('message_start');
    await runForeground('call');
    await steer();
    await wait(60_000);
    expect(moves()).toEqual([]);
    await stream('message_stop');
    expect(moves()).toEqual(['call']);
  });

  test('a refused or rejected move is retried a bounded number of times', async () => {
    query.backgroundTasks
      .mockReset()
      .mockResolvedValueOnce(false)
      .mockRejectedValue(new Error('background tasks are disabled'));
    await runForeground('call');
    await steer();
    await wait(GRACE_MS);
    expect(moves()).toHaveLength(1);
    await wait(1_000);
    expect(moves()).toHaveLength(2);
    await wait(60_000);
    expect(moves()).toHaveLength(5);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    // The turn goes on, and a new steer tries again.
    await steer('again');
    expect(moves()).toHaveLength(6);
  });

  test('a call that finishes while its move is refused is not retried', async () => {
    let answer!: (moved: boolean) => void;
    query.backgroundTasks.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await runForeground('call');
    await steer();
    await wait(GRACE_MS);
    await toolResult('call');
    answer(false);
    await wait(60_000);
    expect(moves()).toEqual(['call']);
    expect(warn).not.toHaveBeenCalled();
  });

  test('an interrupt during the grace moves nothing, even before the engine answers it', async () => {
    await runForeground('call');
    await steer();
    let answer!: (receipt: unknown) => void;
    query.interrupt.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const interrupted = adapter.interruptTurn(THREAD, turnId);
    expect(vi.getTimerCount()).toBe(0);
    await wait(60_000);
    expect(moves()).toEqual([]);
    answer({ still_queued: [] });
    await expect(interrupted).resolves.toMatchObject({ outcome: 'cancelled' });
  });

  test('a turn that ends during the grace moves nothing', async () => {
    await runForeground('call');
    await steer();
    await result();
    expect(vi.getTimerCount()).toBe(0);
    await wait(60_000);
    expect(moves()).toEqual([]);
  });

  test("a steer in the next turn leaves the ended turn's open call alone", async () => {
    await runForeground('call');
    await result();
    ({ turnId } = await adapter.sendTurn({ threadId: THREAD, input: 'next' }));
    await prompts.next();
    await lifecycle(turnId, 'started');
    await steer();
    await wait(60_000);
    expect(moves()).toEqual([]);
  });

  test('stopping the session during the grace clears its timer', async () => {
    await runForeground('call');
    await steer();
    expect(vi.getTimerCount()).toBe(1);
    await adapter.stopSession(THREAD);
    expect(vi.getTimerCount()).toBe(0);
    await wait(60_000);
    expect(moves()).toEqual([]);
  });

  test("work Claude backgrounded itself and a subagent's own command are not moved", async () => {
    await toolUse('own-background');
    await taskStarted('own-background', true);
    await taskStarted('inside-a-subagent');
    await steer();
    await wait(60_000);
    expect(moves()).toEqual([]);
  });
});
