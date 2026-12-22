import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  type ClaudeMessageState,
  mapClaudeSdkMessage,
} from '../adapters/claude-adapter-events.js';
import {
  recordClaudeSteer,
  recordClaudeTurnDispatched,
  recordClaudeTurnStopRequested,
} from '../adapters/claude-sdk-turns.js';
import {
  type ClaudeSteerBackgroundState,
  moveWorkForUnreadClaudeSteer,
  stopWorkMovedForSteer,
} from '../adapters/claude-steer-background.js';

/** #6859: a steer reaches Claude while a command or subagent is running. */
const SESSION = '11111111-1111-4111-8111-111111111111';
const TURN = '22222222-2222-4222-8222-222222222222';
const STEER = '33333333-3333-4333-8333-333333333333';

function harness(backgroundTasks = vi.fn(async (_toolUseId: string) => true)) {
  const record = {
    session: {
      provider: 'claude',
      threadId: 'thread-1',
      status: 'running',
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: '2026-12-22T00:00:00.000Z',
    },
    lastSessionState: 'running',
  } as ClaudeMessageState & ClaudeSteerBackgroundState;
  const onUnavailable = vi.fn();
  const stopTask = vi.fn(async (_taskId: string) => undefined);
  const ports = {
    backgroundTasks,
    stopTask,
    onUnavailable,
    onStopFailed: vi.fn(),
  };
  const move = () => moveWorkForUnreadClaudeSteer(record, ports);
  /** One engine message, handled as the adapter handles it. */
  const receive = (message: Record<string, unknown>) => {
    mapClaudeSdkMessage({
      provider: 'claude',
      record,
      message: { session_id: SESSION, ...message } as unknown as SDKMessage,
      publish: () => undefined,
    });
    move();
  };
  recordClaudeTurnDispatched(record, TURN);
  receive({
    type: 'system',
    subtype: 'init',
    capabilities: ['msg_lifecycle_v1'],
    tools: [],
    mcp_servers: [],
  });
  receive({ type: 'command_lifecycle', command_uuid: TURN, state: 'started' });
  return {
    record,
    backgroundTasks,
    onUnavailable,
    stopTask,
    receive,
    registered: (toolCallId: string) =>
      receive({
        type: 'system',
        subtype: 'task_started',
        task_id: `task-${toolCallId}`,
        tool_use_id: toolCallId,
        task_type: 'local_bash',
        description: 'Tests',
        is_backgrounded: false,
      }),
    /** What the adapter does once the engine confirmed its interrupt. */
    stop: () => {
      recordClaudeTurnStopRequested(record, TURN);
      stopWorkMovedForSteer(record, ports);
    },
    call: (id: string, name = 'Bash', input: Record<string, unknown> = {}) =>
      receive({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'tool_use', id, name, input }] },
      }),
    result: (id: string) =>
      receive({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }],
        },
      }),
    steer: () => {
      recordClaudeSteer(record, STEER, TURN);
      move();
    },
    steerRead: () =>
      receive({
        type: 'command_lifecycle',
        command_uuid: STEER,
        state: 'started',
      }),
  };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('#6859 moving work for an unread Claude steer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test.each(['Bash', 'PowerShell', 'Task', 'Agent'])(
    'a %s call already past the grace is moved at once, and only once',
    async (name) => {
      const h = harness();
      h.call('long', name);
      await pass(10_000);
      expect(h.backgroundTasks).not.toHaveBeenCalled();
      h.steer();
      await pass(0);
      expect(h.backgroundTasks.mock.calls).toEqual([['long']]);
      await pass(60_000);
      expect(h.backgroundTasks).toHaveBeenCalledTimes(1);
    },
  );

  test('a command that finishes within the grace is left alone', async () => {
    const h = harness();
    h.call('short');
    h.steer();
    await pass(2_900);
    h.result('short');
    await pass(60_000);
    expect(h.backgroundTasks).not.toHaveBeenCalled();
  });

  test('a call that starts while the steer is unread is moved too', async () => {
    const h = harness();
    h.steer();
    h.call('later');
    await pass(2_900);
    expect(h.backgroundTasks).not.toHaveBeenCalled();
    await pass(200);
    expect(h.backgroundTasks.mock.calls).toEqual([['later']]);
  });

  test('once Claude has read the steer, nothing more is moved', async () => {
    const h = harness();
    h.steer();
    h.steerRead();
    h.call('after');
    await pass(60_000);
    expect(h.backgroundTasks).not.toHaveBeenCalled();
  });

  test('a call Claude has not registered yet is retried, within a bound', async () => {
    const later = harness(
      vi
        .fn(async (_toolUseId: string) => true)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false),
    );
    later.call('slow-to-register');
    later.steer();
    await pass(5_100);
    expect(later.backgroundTasks).toHaveBeenCalledTimes(3);
    await pass(60_000);
    expect(later.backgroundTasks).toHaveBeenCalledTimes(3);

    const never = harness(vi.fn(async (_toolUseId: string) => false));
    never.call('never-registers');
    never.steer();
    await pass(120_000);
    expect(never.backgroundTasks).toHaveBeenCalledTimes(15);
    // Later messages do not start the count again.
    for (let index = 0; index < 5; index += 1) {
      never.call(`read-${index}`, 'Read');
      await pass(30_000);
    }
    expect(never.backgroundTasks).toHaveBeenCalledTimes(15);
    // Being registered as a task is new evidence: one more bounded round.
    never.registered('never-registers');
    await pass(120_000);
    expect(never.backgroundTasks).toHaveBeenCalledTimes(30);
  });

  test('Stop ends work that was moved, or is being moved, for a steer', async () => {
    const moved = harness();
    moved.call('tests');
    moved.registered('tests');
    moved.steer();
    await pass(3_100);
    expect(moved.stopTask).not.toHaveBeenCalled();
    moved.stop();
    expect(moved.stopTask.mock.calls).toEqual([['task-tests']]);

    let answer = (_moved: boolean) => {};
    const racing = harness(
      vi.fn(
        (_toolUseId: string) =>
          new Promise<boolean>((resolve) => {
            answer = resolve;
          }),
      ),
    );
    racing.call('tests');
    racing.steer();
    await pass(3_100);
    racing.stop();
    answer(true);
    await pass(0);
    // Its task id arrives last of all.
    racing.registered('tests');
    expect(racing.stopTask.mock.calls).toEqual([['task-tests']]);
  });

  test('one request per call is out at a time, so a second answer cannot disown a move', async () => {
    const answers: Array<(moved: boolean) => void> = [];
    const h = harness(
      vi.fn(
        (_toolUseId: string) =>
          new Promise<boolean>((resolve) => answers.push(resolve)),
      ),
    );
    h.call('tests');
    h.steer();
    await pass(3_100);
    // Registration opens a second round while the first request is out.
    h.registered('tests');
    await pass(5_000);
    expect(h.backgroundTasks).toHaveBeenCalledTimes(1);
    answers[0]!(true);
    await pass(5_000);
    expect(h.backgroundTasks).toHaveBeenCalledTimes(1);
    h.stop();
    expect(h.stopTask.mock.calls).toEqual([['task-tests']]);
  });

  test('Stop spares a call that someone else moved while Station was asking', async () => {
    let answer = (_moved: boolean) => {};
    const h = harness(
      vi.fn(
        (_toolUseId: string) =>
          new Promise<boolean>((resolve) => {
            answer = resolve;
          }),
      ),
    );
    h.call('server');
    h.registered('server');
    h.steer();
    await pass(3_100);
    h.receive({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'task-server',
      patch: { is_backgrounded: true },
    });
    h.stop();
    answer(false);
    await pass(5_000);
    expect(h.stopTask).not.toHaveBeenCalled();
  });

  test('stopping a later turn leaves the earlier turn’s moved work alone', async () => {
    const h = harness();
    h.call('tests');
    h.registered('tests');
    h.steer();
    await pass(3_100);
    recordClaudeTurnStopRequested(h.record, 'another-turn');
    h.call('read', 'Read');
    expect(h.stopTask).not.toHaveBeenCalled();
  });

  test('without lifecycle messages, a late result of an earlier turn does not mark the steer read', async () => {
    const h = harness();
    h.record.sdkTurns!.lifecycleMessages = false;
    h.call('earlier');
    h.record.activeToolCalls!.get('earlier')!.turnId = 'earlier-turn';
    h.call('slow');
    h.steer();
    h.result('earlier');
    await pass(3_100);
    expect(h.backgroundTasks.mock.calls).toEqual([['slow']]);
  });

  test('Stop leaves work Claude or the person put in the background', async () => {
    const h = harness();
    h.call('server', 'Bash', { run_in_background: true });
    h.registered('server');
    h.steer();
    await pass(10_000);
    h.stop();
    expect(h.stopTask).not.toHaveBeenCalled();
  });

  test('without lifecycle messages, a steer stays unread until the last parallel call reports', async () => {
    const h = harness();
    h.record.sdkTurns!.lifecycleMessages = false;
    h.call('quick');
    h.call('slow');
    h.steer();
    h.result('quick');
    await pass(3_100);
    expect(h.backgroundTasks.mock.calls).toEqual([['slow']]);
    h.result('slow');
    h.call('next');
    await pass(60_000);
    expect(h.backgroundTasks).toHaveBeenCalledTimes(1);
  });

  test('a stopped turn, an ended turn and a closing session move nothing', async () => {
    const stopped = harness();
    stopped.call('long');
    stopped.steer();
    recordClaudeTurnStopRequested(stopped.record, TURN);
    const ended = harness();
    ended.call('long');
    ended.steer();
    ended.receive({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'done',
      stop_reason: 'end_turn',
      num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      user_message_uuid: TURN,
    });
    const closing = harness();
    closing.call('long');
    closing.steer();
    closing.record.stopping = true;
    await pass(60_000);
    for (const h of [stopped, ended, closing])
      expect(h.backgroundTasks).not.toHaveBeenCalled();
  });

  test('work already in the background, and tools that cannot move, are left alone', async () => {
    const h = harness();
    h.call('asked', 'Bash', { run_in_background: true });
    h.call('read', 'Read');
    h.call('subagent', 'Agent');
    h.receive({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task-1',
      tool_use_id: 'subagent',
      task_type: 'local_agent',
      description: 'Review',
      is_backgrounded: false,
    });
    h.receive({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'task-1',
      patch: { is_backgrounded: true },
    });
    h.steer();
    await pass(60_000);
    expect(h.backgroundTasks).not.toHaveBeenCalled();
  });

  test('a session with background work disabled is asked once and reported once', async () => {
    const h = harness(
      vi.fn(async (_toolUseId: string): Promise<boolean> => {
        throw new Error('Background tasks are disabled');
      }),
    );
    h.call('first');
    h.steer();
    await pass(4_000);
    h.call('second');
    await pass(60_000);
    expect(h.backgroundTasks).toHaveBeenCalledTimes(1);
    expect(h.onUnavailable.mock.calls).toEqual([
      ['Background tasks are disabled'],
    ]);
  });
});
