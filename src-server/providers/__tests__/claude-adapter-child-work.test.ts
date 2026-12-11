/**
 * #2457: the Claude adapter's child work, replayed from REAL claude captures
 * (`claude-task-captures.ts`) through the adapter's own mapper and folded
 * with the contract reducer — the same fold every consumer runs.
 */
import {
  applyChildWorkDelta,
  CHILD_WORK_SUMMARY_MAX_CHARS,
  type ChildWorkDelta,
  type ChildWorkItem,
  type ChildWorkRegistryState,
  createEmptyChildWorkRegistry,
} from '@kontourai/station-contracts/child-work';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { describe, expect, test } from 'vitest';
import { resolveClaudeChildStop } from '../adapters/claude-adapter-child-work.js';
import {
  CLAUDE_TASK_CAPTURES,
  type ClaudeTaskCaptureLine,
  type ClaudeTaskCaptureName,
  loadClaudeTaskCapture,
  replayClaudeTaskCapture,
} from './claude-task-captures.js';

function deltasOf(events: CanonicalRuntimeEvent[]): ChildWorkDelta[] {
  return events.flatMap((event) =>
    event.method === 'child-work.updated' ? [event.delta] : [],
  );
}

function foldAll(deltas: ChildWorkDelta[]): ChildWorkRegistryState {
  return deltas.reduce(applyChildWorkDelta, createEmptyChildWorkRegistry());
}

function itemsOf(events: CanonicalRuntimeEvent[]): ChildWorkItem[] {
  return Object.values(foldAll(deltasOf(events)).items);
}

/** The `local_agent` task ids the capture started, in order. */
function agentTaskIds(name: ClaudeTaskCaptureName): string[] {
  const ids: string[] = [];
  for (const line of loadClaudeTaskCapture(name)) {
    const message = line.message as
      | {
          type?: string;
          subtype?: string;
          task_id?: string;
          task_type?: string;
        }
      | undefined;
    if (
      message?.type === 'system' &&
      message.subtype === 'task_started' &&
      message.task_type === 'local_agent' &&
      message.task_id &&
      !ids.includes(message.task_id)
    ) {
      ids.push(message.task_id);
    }
  }
  return ids;
}

/**
 * The child ids the capture's agents should be listed under: each
 * `local_agent` start, keyed by its `task_id` the first time and
 * `${task_id}:${tool_use_id}` when a settled id is started again (a resume).
 */
function expectedChildIds(name: ClaudeTaskCaptureName): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const line of loadClaudeTaskCapture(name)) {
    const message = line.message as
      | {
          type?: string;
          subtype?: string;
          task_id?: string;
          task_type?: string;
          tool_use_id?: string;
        }
      | undefined;
    if (
      message?.type !== 'system' ||
      message.subtype !== 'task_started' ||
      message.task_type !== 'local_agent' ||
      !message.task_id
    ) {
      continue;
    }
    ids.push(
      seen.has(message.task_id)
        ? `${message.task_id}:${message.tool_use_id}`
        : message.task_id,
    );
    seen.add(message.task_id);
  }
  return ids;
}

/** Each child's status after every delta, in order, collapsing repeats. */
function statusHistory(deltas: ChildWorkDelta[], childId: string): string[] {
  const history: string[] = [];
  let state = createEmptyChildWorkRegistry();
  for (const delta of deltas) {
    state = applyChildWorkDelta(state, delta);
    const item = Object.values(state.items).find(
      (candidate) => candidate.childId === childId,
    );
    if (item && history.at(-1) !== item.status) history.push(item.status);
  }
  return history;
}

describe('#2457 Claude child work, replayed from real captures', () => {
  for (const name of CLAUDE_TASK_CAPTURES) {
    describe(name, () => {
      const { events } = replayClaudeTaskCapture(name);
      const deltas = deltasOf(events);

      test('emits no pre-contract task tuple', () => {
        expect(
          events.filter(
            (event) =>
              event.method === 'extension.notification' &&
              (event.type === 'task/registry' || event.type === 'task/settled'),
          ),
        ).toEqual([]);
      });

      test('every emitted delta changes the fold (no emit on a no-op)', () => {
        let state = createEmptyChildWorkRegistry();
        for (const delta of deltas) {
          const next = applyChildWorkDelta(state, delta);
          expect(next).not.toBe(state);
          state = next;
        }
      });

      test('#1877: each agent is listed running before anything settles it', () => {
        const ids = expectedChildIds(name);
        expect(ids.length).toBeGreaterThan(0);
        for (const childId of ids) {
          expect(statusHistory(deltas, childId)[0]).toBe('running');
        }
      });

      test('owned_by_subagent shell calls are never child work', () => {
        const childIds = new Set(itemsOf(events).map((item) => item.childId));
        expect([...childIds].sort()).toEqual(
          [...expectedChildIds(name)].sort(),
        );
      });

      test('#1878: nothing is left running once the session ends', () => {
        expect(
          itemsOf(events).filter((item) => item.status === 'running'),
        ).toEqual([]);
      });

      test('every expected run settles exactly once in the fold', () => {
        for (const childId of expectedChildIds(name)) {
          const history = statusHistory(deltas, childId);
          expect(history[0]).toBe('running');
          expect(history.length).toBeGreaterThanOrEqual(2);
        }
      });

      test('every running child offers the per-task stop', () => {
        for (const delta of deltas) {
          if (delta.kind !== 'snapshot') continue;
          for (const item of delta.running) {
            expect(item.controls).toEqual({ stop: 'provider-task-stop' });
          }
        }
      });
    });
  }

  test.each([
    'background-agent',
    'stop-task',
    'close-kills',
    'progress-summary',
    'subagent-permission',
  ] as const)('%s: backgrounded comes from task_started', (name) => {
    const { events } = replayClaudeTaskCapture(name);
    const [first] = deltasOf(events);
    expect(first).toMatchObject({
      kind: 'snapshot',
      running: [{ backgrounded: true, depth: 1 }],
    });
  });

  test('task-subagents: the foreground agent is not backgrounded', () => {
    const items = itemsOf(replayClaudeTaskCapture('task-subagents').events);
    expect(items.map((item) => item.backgrounded)).toEqual([false, true]);
  });

  test('a child message_delta with max_tokens preserves the result and marks the child cut off', () => {
    const [childId, otherChildId] = agentTaskIds('task-subagents');
    const { events } = replayClaudeTaskCapture('task-subagents', {
      rewrite: (lines) => {
        const started = lines
          .map(({ message }) => message)
          .find(
            (message) =>
              message?.type === 'system' &&
              message.subtype === 'task_started' &&
              message.task_id === childId,
          );
        if (
          started?.type !== 'system' ||
          started.subtype !== 'task_started' ||
          !started.tool_use_id
        )
          throw new Error('The captured child has no spawning tool call.');
        const toolUseId = started.tool_use_id;
        return lines.flatMap((line): ClaudeTaskCaptureLine[] => {
          const message = line.message;
          if (
            message?.type !== 'system' ||
            message.subtype !== 'task_updated' ||
            message.task_id !== childId ||
            message.patch?.status !== 'completed'
          )
            return [line];
          return [
            {
              message: {
                type: 'stream_event',
                uuid: '5ce9c779-44e8-44f8-b3a8-2c371175c777',
                session_id: message.session_id,
                parent_tool_use_id: toolUseId,
                event: {
                  type: 'message_delta',
                  context_management: null,
                  delta: {
                    container: null,
                    stop_details: null,
                    stop_reason: 'max_tokens',
                    stop_sequence: null,
                  },
                  usage: {
                    cache_creation_input_tokens: null,
                    cache_read_input_tokens: null,
                    fallback_credit: null,
                    input_tokens: null,
                    iterations: null,
                    output_tokens: 1024,
                    output_tokens_details: null,
                    server_tool_use: null,
                  },
                },
              },
            },
            line,
          ];
        });
      },
    });
    const items = itemsOf(events);
    expect(items.find((item) => item.childId === childId)).toMatchObject({
      status: 'completed',
      cutOff: true,
      result: { summary: expect.any(String) },
    });
    expect(
      items.find((item) => item.childId === otherChildId)?.cutOff,
    ).toBeUndefined();
  });

  test('progress-summary: the model summary and running usage arrive as upserts', () => {
    const deltas = deltasOf(replayClaudeTaskCapture('progress-summary').events);
    const upserts = deltas.filter((delta) => delta.kind === 'upsert');
    expect(upserts.length).toBeGreaterThan(2);
    expect(upserts).toContainEqual(
      expect.objectContaining({
        item: expect.objectContaining({
          progress: 'Executing second sleep interval.',
          latestTool: 'Bash',
          usage: { totalTokens: 42345, toolUses: 4, durationMs: 68172 },
          // The title stays the child's name.
          title: 'Run four sleep commands sequentially',
        }),
      }),
    );
    // A description and a tool name remain separate without a summary too.
    const progressed = upserts.filter(
      (delta) => delta.kind === 'upsert' && delta.item.progress !== undefined,
    );
    expect(progressed[0]).toMatchObject({
      item: {
        progress: 'Running Sleep for 20 seconds (1 of 4)',
        latestTool: 'Bash',
      },
    });
  });

  test('task_progress maps summary and tool independently; missing names and terminals retain the last tool', () => {
    const { events } = replayClaudeTaskCapture('progress-summary', {
      rewrite: (lines) => {
        let progressSeen = false;
        return lines.map((line) => {
          const message = line.message;
          if (message?.type !== 'system' || message.subtype !== 'task_progress')
            return line;
          if (progressSeen) return line;
          progressSeen = true;
          return {
            message: {
              ...message,
              summary: 'Checking sources',
              last_tool_name: 'Read',
            },
          };
        });
      },
    });
    const deltas = deltasOf(events);
    expect(deltas).toContainEqual(
      expect.objectContaining({
        kind: 'upsert',
        item: expect.objectContaining({
          progress: 'Checking sources',
          latestTool: 'Read',
        }),
      }),
    );
    // The capture's later summary-only progress and terminal carry no tool name.
    expect(itemsOf(events)[0]).toMatchObject({
      status: 'completed',
      latestTool: 'Bash',
    });
    const settles = deltas.filter((delta) => delta.kind === 'settle');
    expect(settles).toHaveLength(2);
    for (const delta of settles)
      expect(delta).toMatchObject({ identity: { latestTool: 'Bash' } });
  });

  test('a child tool is visible from its own assistant frame before task_progress, and late progress cannot change a terminal', () => {
    const lines = loadClaudeTaskCapture('background-agent');
    const toolAt = lines.findIndex((line) => {
      const message = line.message;
      return (
        message?.type === 'assistant' &&
        message.parent_tool_use_id !== null &&
        message.message.content.some((block) => block.type === 'tool_use')
      );
    });
    expect(toolAt).toBeGreaterThan(0);
    const { events } = replayClaudeTaskCapture('background-agent', {
      stopAfterLine: toolAt,
    });
    expect(itemsOf(events)[0]).toMatchObject({
      status: 'running',
      latestTool: 'Bash',
    });
    const terminal = replayClaudeTaskCapture('background-agent', {
      rewrite: (captured) => {
        const progress = captured.find(
          (line) =>
            line.message?.type === 'system' &&
            line.message.subtype === 'task_progress',
        );
        expect(progress?.message?.type).toBe('system');
        if (
          progress?.message?.type !== 'system' ||
          progress.message.subtype !== 'task_progress'
        )
          throw new Error('capture has no task_progress');
        const taskId = progress.message.task_id;
        const terminalAt = captured.findIndex(
          (line) =>
            line.message?.type === 'system' &&
            line.message.subtype === 'task_notification' &&
            line.message.task_id === taskId,
        );
        expect(terminalAt).toBeGreaterThan(0);
        return [
          ...captured.slice(0, terminalAt + 1),
          { message: { ...progress.message, last_tool_name: 'Write' } },
          ...captured.slice(terminalAt + 1),
        ];
      },
    });
    expect(itemsOf(terminal.events)[0]).toMatchObject({
      status: 'completed',
      latestTool: 'Bash',
    });
  });

  test.each([
    'task-subagents',
    'background-agent',
    'progress-summary',
    'subagent-permission',
  ] as const)(
    '#1892 %s: terminal reports settle once and retain result provenance',
    (name) => {
      const { events } = replayClaudeTaskCapture(name);
      const deltas = deltasOf(events);
      for (const childId of agentTaskIds(name)) {
        const settles = deltas.filter(
          (delta) => delta.kind === 'settle' && delta.childId === childId,
        );
        // task_updated and task_notification; a foreground return adds a report.
        expect(settles.length).toBe(
          name === 'task-subagents' && childId === agentTaskIds(name)[0]
            ? 3
            : 2,
        );
        // …one terminal transition in the fold…
        expect(statusHistory(deltas, childId)).toEqual([
          'running',
          'completed',
        ]);
        // …and the notification's result and usage are on the final item.
        const item = itemsOf(events).find(
          (candidate) => candidate.childId === childId,
        );
        expect(item?.result?.summary).toBeTruthy();
        expect(item?.result?.source).toBe(
          name === 'task-subagents' && childId === agentTaskIds(name)[0]
            ? 'tool-return'
            : 'provider-summary',
        );
        expect(item?.result?.handle).toMatchObject({ kind: 'transcript-file' });
        expect(item?.usage?.totalTokens).toBeGreaterThan(0);
      }
    },
  );

  test('#3308 task-subagents: a child whose task_updated carried no usage ends with the notification figure, not its running one', () => {
    const { events } = replayClaudeTaskCapture('task-subagents');
    const [, background] = agentTaskIds('task-subagents');
    const deltas = deltasOf(events);
    // Premise: the running figure arrived first, and the first settle had none.
    expect(deltas).toContainEqual(
      expect.objectContaining({
        kind: 'upsert',
        item: expect.objectContaining({
          childId: background,
          usage: { totalTokens: 40141, toolUses: 1, durationMs: 1854 },
        }),
      }),
    );
    const settles = deltas.filter(
      (delta) => delta.kind === 'settle' && delta.childId === background,
    );
    expect(settles.map((delta) => 'usage' in delta && delta.usage)).toEqual([
      false,
      { totalTokens: 41833, toolUses: 1, durationMs: 3677 },
    ]);
    const item = itemsOf(events).find(
      (candidate) => candidate.childId === background,
    );
    expect(item?.usage).toEqual({
      totalTokens: 41833,
      toolUses: 1,
      durationMs: 3677,
    });
    expect(item?.usageProvisional).toBeUndefined();
  });

  test('native task_updated failure text retains provider-error provenance', () => {
    const { events } = replayClaudeTaskCapture('background-agent', {
      rewrite: (lines) =>
        lines.map((line) => {
          const message = line.message;
          if (message?.type !== 'system' || message.subtype !== 'task_updated')
            return line;
          return {
            message: {
              ...message,
              patch: {
                ...message.patch,
                status: 'failed' as const,
                error: 'Native task failure',
              },
            },
          };
        }),
    });
    const item = itemsOf(events).find(
      (candidate) => candidate.result?.summary === 'Native task failure',
    );
    expect(item?.result).toMatchObject({
      summary: 'Native task failure',
      source: 'provider-error',
    });
  });

  test('#1878 stop-task: Query.stopTask settles the child cancelled, never completed', () => {
    const { events } = replayClaudeTaskCapture('stop-task');
    const [childId] = agentTaskIds('stop-task');
    expect(statusHistory(deltasOf(events), childId)).toEqual([
      'running',
      'cancelled',
    ]);
    expect(itemsOf(events)).toEqual([
      expect.objectContaining({
        childId,
        status: 'cancelled',
        result: expect.objectContaining({
          handle: expect.objectContaining({ kind: 'transcript-file' }),
        }),
      }),
    ]);
  });

  test('#1878 close-kills: the engine sends no terminal, so session end settles the child unresolved', () => {
    const lines = loadClaudeTaskCapture('close-kills');
    // Premise, from the capture itself: no terminal frame for the agent.
    const [childId] = agentTaskIds('close-kills');
    expect(
      lines.filter((line) => {
        const message = line.message as
          | { subtype?: string; task_id?: string }
          | undefined;
        return (
          message?.task_id === childId &&
          (message.subtype === 'task_notification' ||
            message.subtype === 'task_updated')
        );
      }),
    ).toEqual([]);
    const { events } = replayClaudeTaskCapture('close-kills');
    expect(statusHistory(deltasOf(events), childId)).toEqual([
      'running',
      'unresolved',
    ]);
  });

  test('#1878 close-kills after a stop request: the session end reports stopped-unconfirmed', () => {
    const lines = loadClaudeTaskCapture('close-kills');
    const [childId] = agentTaskIds('close-kills');
    const closeAt = lines.findIndex((line) => line.probe === 'CLOSE INPUT');
    expect(closeAt).toBeGreaterThan(0);
    const { events } = replayClaudeTaskCapture('close-kills', {
      extraProbes: { [closeAt]: `STOP_TASK ${childId}` },
    });
    expect(statusHistory(deltasOf(events), childId)).toEqual([
      'running',
      'stopped-unconfirmed',
    ]);
  });

  test('#2457 R4 nested-agent: a resumed re-run of a settled task_id is its own child — listed running, with Stop, then settled', () => {
    const { events } = replayClaudeTaskCapture('nested-agent');
    const [outer, inner, rerun] = expectedChildIds('nested-agent');
    // Premise, from the capture: the inner task_id is started twice.
    expect(rerun.startsWith(`${inner}:toolu_`)).toBe(true);
    const deltas = deltasOf(events);
    // The first run keeps the bare task_id — the legacy (replay) key.
    expect(statusHistory(deltas, inner)).toEqual(['running', 'completed']);
    expect(statusHistory(deltas, rerun)).toEqual(['running', 'completed']);
    expect(
      deltas.some(
        (delta) =>
          delta.kind === 'snapshot' &&
          delta.running.some(
            (item) =>
              item.childId === rerun &&
              item.depth === 2 &&
              item.controls?.stop === 'provider-task-stop',
          ),
      ),
    ).toBe(true);
    const items = itemsOf(events);
    expect(items.map((item) => [item.childId, item.depth])).toEqual([
      [outer, 1],
      [inner, 2],
      [rerun, 2],
    ]);
    // Each run keeps its own spawning call.
    expect(items[1].parent?.toolCallId).not.toBe(items[2].parent?.toolCallId);
  });

  test('a backgrounded agent woken again under its ORIGINAL tool_use_id is a new running child each time', () => {
    // A backgrounded agent that ends its turn waiting on its own background
    // command settles; the command's notification then wakes it under the
    // tool_use_id that started it. The second such wake collided with the
    // first re-run's key and was dropped, so the agent worked on while
    // Station listed no running child (and an idle park stopped its engine).
    const lines = loadClaudeTaskCapture('nested-agent');
    const [, inner, rerun] = expectedChildIds('nested-agent');
    const rerunCall = rerun.slice(inner.length + 1);
    const taskFrame = (line: (typeof lines)[number]) =>
      line.message as
        | { subtype?: string; task_id?: string; tool_use_id?: string }
        | undefined;
    const restartAt = lines.findIndex(
      (line) =>
        taskFrame(line)?.subtype === 'task_started' &&
        taskFrame(line)?.tool_use_id === rerunCall,
    );
    const terminals = lines.filter(
      (line, index) =>
        index > restartAt &&
        taskFrame(line)?.task_id === inner &&
        (taskFrame(line)?.subtype === 'task_notification' ||
          taskFrame(line)?.subtype === 'task_updated'),
    );
    // Premise, from the capture: the re-run starts and settles.
    expect(restartAt).toBeGreaterThan(0);
    expect(terminals.length).toBeGreaterThan(0);
    const lastTerminal = lines.lastIndexOf(terminals.at(-1)!);
    const wake = lines[restartAt];
    const appendWakes = (captured: typeof lines) => [
      ...captured.slice(0, lastTerminal + 1),
      wake,
      ...terminals,
      wake,
      ...terminals,
      ...captured.slice(lastTerminal + 1),
    ];
    const { events } = replayClaudeTaskCapture('nested-agent', {
      rewrite: appendWakes,
    });
    const deltas = deltasOf(events);
    for (const woken of [`${rerun}:2`, `${rerun}:3`]) {
      expect(statusHistory(deltas, woken)).toEqual(['running', 'completed']);
    }
    // Mid-wake (before its terminal), the woken run is the running child,
    // and a stop addressed to it reaches the engine as the SDK task_id.
    const { events: midWake, record } = replayClaudeTaskCapture(
      'nested-agent',
      { rewrite: appendWakes, stopAfterLine: lastTerminal + 1 },
    );
    expect(
      itemsOf(midWake)
        .filter((item) => item.status === 'running')
        .map((item) => item.childId),
    ).toContain(`${rerun}:2`);
    expect(resolveClaudeChildStop(record, `${rerun}:2`)).toEqual({
      taskId: inner,
      childId: `${rerun}:2`,
    });
  });

  test('#2457 R4: a stop addressed to a re-run reaches the engine as its SDK task_id', () => {
    const lines = loadClaudeTaskCapture('nested-agent');
    const [, inner, rerun] = expectedChildIds('nested-agent');
    const restartAt = lines.findIndex(
      (line) =>
        (line.message as { subtype?: string; task_id?: string } | undefined)
          ?.subtype === 'task_started' &&
        (line.message as { tool_use_id?: string }).tool_use_id ===
          rerun.slice(inner.length + 1),
    );
    expect(restartAt).toBeGreaterThan(0);
    const { record } = replayClaudeTaskCapture('nested-agent', {
      stopAfterLine: restartAt,
    });
    expect(resolveClaudeChildStop(record, rerun)).toEqual({
      taskId: inner,
      childId: rerun,
    });
    // A bare task_id addresses the id's CURRENT run.
    expect(resolveClaudeChildStop(record, inner)).toEqual({
      taskId: inner,
      childId: rerun,
    });
  });

  test('#2457 V2: the captured canUseTool agentID IS the subagent task_id (the #2348 premise)', () => {
    const lines = loadClaudeTaskCapture('subagent-permission');
    const probes = lines.flatMap((line) =>
      line.probe?.startsWith('CAN_USE_TOOL ')
        ? [
            JSON.parse(line.probe.slice('CAN_USE_TOOL '.length)) as {
              toolName: string;
              agentID: string | null;
            },
          ]
        : [],
    );
    const [taskId] = expectedChildIds('subagent-permission');
    expect(probes.length).toBeGreaterThan(0);
    expect(probes).toContainEqual(
      expect.objectContaining({ toolName: 'Bash', agentID: taskId }),
    );
    expect(taskId).toMatch(/^a[0-9a-f]+$/);
  });

  test('#2457 R1 stop-task: a real stopped notification drained after the session end corrects stopped-unconfirmed to cancelled', () => {
    const lines = loadClaudeTaskCapture('stop-task');
    const stopAt = lines.findIndex((line) =>
      line.probe?.startsWith('STOP_TASK '),
    );
    const [childId] = expectedChildIds('stop-task');
    // The session ends right after the stop request, before the engine's
    // answer is read (stopSession's grace elapsing); the answer drains after.
    const { events } = replayClaudeTaskCapture('stop-task', {
      extraProbes: { [stopAt + 1]: 'ITERATOR END' },
    });
    expect(statusHistory(deltasOf(events), childId)).toEqual([
      'running',
      'stopped-unconfirmed',
      'cancelled',
    ]);
  });
});

/**
 * #3163: each subagent's OWN model, from the replies it produces itself
 * (`parent_tool_use_id` = its spawning tool call). Every capture ran the
 * session and its agents on one model, so the different-model cases rewrite
 * only the `message.model` of the subagent frames; every other line, and the
 * frames' shape, is exactly as captured.
 */
describe('#3163 Claude subagent model and transcript identity', () => {
  const SESSION_MODEL = 'claude-haiku-4-5-20251001';
  const OUTER_MODEL = 'claude-sonnet-4-5-20250929';
  const INNER_MODEL = 'claude-opus-4-1-20250805';

  type FrameView = {
    type?: string;
    parent_tool_use_id?: string | null;
    message?: { model?: string };
    subtype?: string;
    task_id?: string;
    tool_use_id?: string;
    session_id?: string;
  };
  const view = (line: { message?: unknown }) =>
    (line.message ?? {}) as FrameView;

  /** The spawning tool call of each local_agent task_started, in order. */
  function spawnCalls(): string[] {
    return loadClaudeTaskCapture('nested-agent').flatMap((line) => {
      const message = view(line);
      return message.subtype === 'task_started' && message.tool_use_id
        ? [message.tool_use_id]
        : [];
    });
  }

  /** Rewrites the model of every frame a given spawn's subagent produced. */
  function withSubagentModels(models: Record<string, string>) {
    return (lines: ReturnType<typeof loadClaudeTaskCapture>) =>
      lines.map((line) => {
        const message = view(line);
        const parent = message.parent_tool_use_id;
        if (message.type !== 'assistant' || !parent || !models[parent])
          return line;
        const raw = line.message as unknown as {
          message: Record<string, unknown>;
        };
        return {
          message: {
            ...raw,
            message: { ...raw.message, model: models[parent] },
          } as unknown as typeof line.message,
        } as typeof line;
      });
  }

  test('premise: the capture runs the session on one model and nests a resumed agent', () => {
    const lines = loadClaudeTaskCapture('nested-agent');
    const models = new Set(
      lines.flatMap((line) => {
        const message = view(line);
        return message.type === 'assistant' && message.message?.model
          ? [message.message.model]
          : [];
      }),
    );
    expect([...models]).toEqual([SESSION_MODEL]);
    const [outerCall, innerCall, rerunCall] = spawnCalls();
    expect([outerCall, innerCall, rerunCall].every(Boolean)).toBe(true);
    // The resumed inner agent replies under its ORIGINAL spawn's call.
    const rerunAt = lines.findIndex(
      (line) => view(line).tool_use_id === rerunCall,
    );
    expect(
      lines
        .slice(rerunAt + 1)
        .some((line) => view(line).parent_tool_use_id === innerCall),
    ).toBe(true);
    expect(
      lines.some((line) => view(line).parent_tool_use_id === rerunCall),
    ).toBe(false);
  });

  test('a subagent on a different model than its parent shows its own; a nested one shows ITS own; the session keeps its model', () => {
    const [outerCall, innerCall] = spawnCalls();
    const { events } = replayClaudeTaskCapture('nested-agent', {
      rewrite: withSubagentModels({
        [outerCall]: OUTER_MODEL,
        [innerCall]: INNER_MODEL,
      }),
    });
    const [outer, inner, rerun] = expectedChildIds('nested-agent');
    const byId = new Map(itemsOf(events).map((item) => [item.childId, item]));
    expect(byId.get(outer)?.model).toEqual({
      id: OUTER_MODEL,
      source: 'subagent-reply',
    });
    expect(byId.get(inner)?.model).toEqual({
      id: INNER_MODEL,
      source: 'subagent-reply',
    });
    // The resume's replies name the original spawn; they still reach the
    // re-run, which is that agent's current run.
    expect(byId.get(rerun)?.model).toEqual({
      id: INNER_MODEL,
      source: 'subagent-reply',
    });
    expect(byId.get(outer)?.latestTool).toBe('Agent');
    expect(byId.get(inner)?.latestTool).toBeUndefined();
    expect(byId.get(rerun)?.latestTool).toBeUndefined();
    // Nested replies never leak to the root session: no event but the
    // child-work deltas names a subagent's model, and every turn reports the
    // session's own.
    for (const event of events) {
      if (event.method === 'child-work.updated') continue;
      const text = JSON.stringify(event);
      expect(text).not.toContain(OUTER_MODEL);
      expect(text).not.toContain(INNER_MODEL);
    }
    const turnModels = events.flatMap((event) =>
      event.method === 'turn.completed' && event.metadata
        ? [JSON.stringify(event.metadata)]
        : [],
    );
    expect(turnModels.length).toBeGreaterThan(0);
    for (const metadata of turnModels)
      expect(metadata).toContain(SESSION_MODEL);
  });

  test('a model is never borrowed: before its first reply a child has no model, though the session model is on the wire', () => {
    const lines = loadClaudeTaskCapture('nested-agent');
    const [outerCall] = spawnCalls();
    const startedAt = lines.findIndex(
      (line) =>
        view(line).subtype === 'task_started' &&
        view(line).tool_use_id === outerCall,
    );
    const { events } = replayClaudeTaskCapture('nested-agent', {
      stopAfterLine: startedAt,
    });
    const [outer] = expectedChildIds('nested-agent');
    const item = itemsOf(events).find(
      (candidate) => candidate.childId === outer,
    );
    expect(item?.status).toBe('running');
    expect(item?.model).toBeUndefined();
    expect(item?.latestTool).toBeUndefined();
    for (const delta of deltasOf(events)) {
      expect(JSON.stringify(delta)).not.toContain(SESSION_MODEL);
    }
  });

  test('the session replying while a background child runs gives that child no model', () => {
    // Captured order: the agent starts in the background, the SESSION then
    // replies (on its own model), and only later does the agent reply.
    const lines = loadClaudeTaskCapture('background-agent');
    const startedAt = lines.findIndex(
      (line) =>
        view(line).subtype === 'task_started' &&
        (line.message as { task_type?: string }).task_type === 'local_agent',
    );
    const ownReplyAt = lines.findIndex(
      (line, index) =>
        index > startedAt &&
        view(line).type === 'assistant' &&
        Boolean(view(line).parent_tool_use_id),
    );
    const sessionReplies = lines
      .slice(startedAt + 1, ownReplyAt)
      .filter(
        (line) =>
          view(line).type === 'assistant' &&
          view(line).parent_tool_use_id === null &&
          view(line).message?.model === SESSION_MODEL,
      );
    expect(sessionReplies.length).toBeGreaterThan(0);
    const { events } = replayClaudeTaskCapture('background-agent', {
      stopAfterLine: ownReplyAt - 1,
    });
    const [childId] = expectedChildIds('background-agent');
    const item = itemsOf(events).find(
      (candidate) => candidate.childId === childId,
    );
    expect(item?.status).toBe('running');
    expect(item?.model).toBeUndefined();
    expect(item?.latestTool).toBeUndefined();
  });

  test('a reply that beats its task_started is held and applied when the task registers', () => {
    const [outerCall] = spawnCalls();
    const reorder = (lines: ReturnType<typeof loadClaudeTaskCapture>) => {
      const startedAt = lines.findIndex(
        (line) =>
          view(line).subtype === 'task_started' &&
          view(line).tool_use_id === outerCall,
      );
      const replyAt = lines.findIndex(
        (line) =>
          view(line).type === 'assistant' &&
          view(line).parent_tool_use_id === outerCall,
      );
      expect(replyAt).toBeGreaterThan(startedAt);
      const next = [...lines];
      const [reply] = next.splice(replyAt, 1);
      next.splice(startedAt, 0, reply);
      return withSubagentModels({ [outerCall]: OUTER_MODEL })(next);
    };
    const { events } = replayClaudeTaskCapture('nested-agent', {
      rewrite: reorder,
    });
    const [outer] = expectedChildIds('nested-agent');
    const firstListing = deltasOf(events)
      .flatMap((delta) => (delta.kind === 'snapshot' ? delta.running : []))
      .find((item) => item.childId === outer);
    expect(firstListing?.latestTool).toBe('Agent');
    expect(firstListing?.model).toEqual({
      id: OUTER_MODEL,
      source: 'subagent-reply',
    });
  });

  test.each([
    { ordering: 'before start', identity: 'matching', expectedTool: 'Write' },
    { ordering: 'after start', identity: 'matching', expectedTool: 'Write' },
    {
      ordering: 'no child reply',
      identity: 'matching',
      expectedTool: undefined,
    },
    {
      ordering: 'before resume',
      identity: 'matching',
      expectedTool: undefined,
    },
    {
      ordering: 'before start',
      identity: 'other recipient',
      expectedTool: undefined,
    },
    {
      ordering: 'before start',
      identity: 'subagent sender',
      expectedTool: undefined,
    },
    {
      ordering: 'before start',
      identity: 'other tool',
      expectedTool: undefined,
    },
    {
      ordering: 'before start',
      identity: 'other call',
      expectedTool: undefined,
    },
    { ordering: 'before start', identity: 'absent', expectedTool: undefined },
  ])(
    'resumed reply $ordering with $identity resume identity attributes only current-run tools',
    ({ ordering, identity, expectedTool }) => {
      const [, innerCall, rerunCall] = spawnCalls();
      const [outer, inner, rerun] = expectedChildIds('nested-agent');
      const { events, record } = replayClaudeTaskCapture('nested-agent', {
        rewrite: (lines) => {
          const resumeAt = lines.findIndex(
            (line) =>
              line.message?.type === 'assistant' &&
              line.message.parent_tool_use_id === null &&
              line.message.message.content.some(
                (block) => block.type === 'tool_use' && block.id === rerunCall,
              ),
          );
          const startAt = lines.findIndex(
            (line) => view(line).tool_use_id === rerunCall,
          );
          const reply = lines
            .slice(startAt + 1)
            .find(
              (line) =>
                line.message?.type === 'assistant' &&
                line.message.parent_tool_use_id === innerCall,
            );
          const resume = lines[resumeAt];
          if (
            resume?.message?.type !== 'assistant' ||
            reply?.message?.type !== 'assistant'
          )
            throw new Error('capture has no resume or resumed reply');
          expect(startAt).toBeGreaterThan(resumeAt);
          const toolReply = {
            message: {
              ...reply.message,
              message: {
                ...reply.message.message,
                model: INNER_MODEL,
                content: [
                  {
                    type: 'tool_use' as const,
                    id: 'resumed-write',
                    name: 'Write',
                    input: {},
                  },
                  {
                    type: 'text' as const,
                    text: 'Child-only reply',
                    citations: null,
                  },
                ],
              },
            },
          };
          const rewritten = lines.slice(0, startAt + 1);
          rewritten[resumeAt] = {
            message: {
              ...resume.message,
              parent_tool_use_id:
                identity === 'subagent sender' ? innerCall : null,
              message: {
                ...resume.message.message,
                content:
                  identity === 'absent'
                    ? []
                    : [
                        {
                          type: 'text',
                          text: 'Parent resume request',
                          citations: null,
                        },
                        ...resume.message.message.content.map((block) =>
                          block.type === 'tool_use'
                            ? {
                                ...block,
                                id:
                                  identity === 'other call'
                                    ? 'unrelated-resume'
                                    : block.id,
                                name:
                                  identity === 'other tool'
                                    ? 'Read'
                                    : block.name,
                                input: {
                                  recipient:
                                    identity === 'other recipient'
                                      ? outer
                                      : inner,
                                },
                              }
                            : block,
                        ),
                        {
                          type: 'tool_use',
                          id: 'parent-read',
                          name: 'Read',
                          input: {},
                        },
                      ],
              },
            },
          };
          const insertAt =
            ordering === 'before resume'
              ? resumeAt
              : ordering === 'before start'
                ? startAt
                : startAt + 1;
          if (ordering !== 'no child reply')
            rewritten.splice(insertAt, 0, toolReply);
          return rewritten;
        },
      });
      const items = itemsOf(events);
      expect(
        items.find((item) => item.childId === inner)?.latestTool,
      ).toBeUndefined();
      const resumed = items.find((item) => item.childId === rerun);
      expect(resumed?.latestTool).toBe(expectedTool);
      expect(record.lastReportedModel).toBe(SESSION_MODEL);
      const parentEvents = events.filter(
        (event) => event.method !== 'child-work.updated',
      );
      expect(JSON.stringify(parentEvents)).not.toContain(INNER_MODEL);
      expect(JSON.stringify(parentEvents)).not.toContain('resumed-write');
      expect(JSON.stringify(parentEvents)).not.toContain('Child-only reply');
      expect(
        parentEvents.some(
          (event) =>
            event.method === 'tool.started' &&
            event.toolCallId === 'parent-read',
        ),
      ).toBe(identity !== 'absent' && identity !== 'subagent sender');
      for (const delta of deltasOf(events)) {
        expect(JSON.stringify(delta)).not.toContain('Parent resume request');
        expect(JSON.stringify(delta)).not.toContain('parent-read');
      }
      expect(resumed?.model).toEqual(
        expectedTool
          ? { id: INNER_MODEL, source: 'subagent-reply' }
          : undefined,
      );
    },
  );

  test.each([
    'same SDK frame',
    'new SDK envelope',
    'model-only SDK frame',
  ] as const)(
    'an already observed first-run frame cannot seed a resumed child: %s',
    (replayIdentity) => {
      const [, innerCall, rerunCall] = spawnCalls();
      const [, inner, rerun] = expectedChildIds('nested-agent');
      const { events } = replayClaudeTaskCapture('nested-agent', {
        rewrite: (lines) => {
          const firstReplyAt = lines.findIndex(
            (line) =>
              line.message?.type === 'assistant' &&
              line.message.parent_tool_use_id === innerCall,
          );
          const startAt = lines.findIndex(
            (line) => view(line).tool_use_id === rerunCall,
          );
          const first = lines[firstReplyAt];
          if (first?.message?.type !== 'assistant')
            throw new Error('capture has no first-run reply');
          expect(startAt).toBeGreaterThan(firstReplyAt);
          const observed = {
            message: {
              ...first.message,
              message: {
                ...first.message.message,
                content:
                  replayIdentity === 'model-only SDK frame'
                    ? first.message.message.content
                    : [
                        {
                          type: 'tool_use' as const,
                          id: 'first-run-bash',
                          name: 'Bash',
                          input: {},
                        },
                      ],
              },
            },
          };
          const prefix = lines.slice(0, startAt);
          prefix[firstReplyAt] = observed;
          const replay =
            replayIdentity !== 'new SDK envelope'
              ? observed
              : {
                  message: {
                    ...observed.message,
                    uuid: '00000000-0000-4000-8000-0000000000ab' as const,
                  },
                };
          return [...prefix, replay, lines[startAt], replay];
        },
      });
      const items = itemsOf(events);
      expect(items.find((item) => item.childId === inner)?.latestTool).toBe(
        replayIdentity === 'model-only SDK frame' ? undefined : 'Bash',
      );
      const resumed = items.find((item) => item.childId === rerun);
      expect(resumed?.latestTool).toBeUndefined();
      expect(resumed?.model).toBeUndefined();
    },
  );

  test.each(['same SDK frame', 'new SDK envelope'] as const)(
    'replaying a superseded resume call cannot discard the current early tool reply: %s',
    (replayIdentity) => {
      const [, innerCall, rerunCall] = spawnCalls();
      const [, , rerun] = expectedChildIds('nested-agent');
      const { events } = replayClaudeTaskCapture('nested-agent', {
        rewrite: (lines) => {
          const resumeAt = lines.findIndex(
            (line) =>
              line.message?.type === 'assistant' &&
              line.message.message.content.some(
                (block) => block.type === 'tool_use' && block.id === rerunCall,
              ),
          );
          const startAt = lines.findIndex(
            (line) => view(line).tool_use_id === rerunCall,
          );
          const resume = lines[resumeAt];
          const reply = lines
            .slice(startAt + 1)
            .find(
              (line) =>
                line.message?.type === 'assistant' &&
                line.message.parent_tool_use_id === innerCall,
            );
          if (
            resume?.message?.type !== 'assistant' ||
            reply?.message?.type !== 'assistant'
          )
            throw new Error('capture has no resume or resumed reply');
          expect(startAt).toBeGreaterThan(resumeAt);
          const superseded = {
            message: {
              ...resume.message,
              uuid: '00000000-0000-4000-8000-0000000000aa' as const,
              message: {
                ...resume.message.message,
                content: resume.message.message.content.map((block) =>
                  block.type === 'tool_use'
                    ? { ...block, id: 'superseded-resume' }
                    : block,
                ),
              },
            },
          };
          const write = {
            message: {
              ...reply.message,
              message: {
                ...reply.message.message,
                model: INNER_MODEL,
                content: [
                  {
                    type: 'tool_use' as const,
                    id: 'current-run-write',
                    name: 'Write',
                    input: {},
                  },
                ],
              },
            },
          };
          const replay =
            replayIdentity === 'same SDK frame'
              ? superseded
              : {
                  message: {
                    ...superseded.message,
                    uuid: '00000000-0000-4000-8000-0000000000ac' as const,
                  },
                };
          return [
            ...lines.slice(0, resumeAt),
            superseded,
            resume,
            write,
            replay,
            ...lines.slice(resumeAt + 1, startAt + 1),
            replay,
          ];
        },
      });
      expect(
        itemsOf(events).find((item) => item.childId === rerun),
      ).toMatchObject({
        latestTool: 'Write',
        model: { id: INNER_MODEL, source: 'subagent-reply' },
      });
    },
  );

  test('pending resume facts and replay identities stay bounded and clear at session close', () => {
    const [, innerCall, rerunCall] = spawnCalls();
    const lines = loadClaudeTaskCapture('nested-agent');
    const resumeAt = lines.findIndex(
      (line) =>
        line.message?.type === 'assistant' &&
        line.message.message.content.some(
          (block) => block.type === 'tool_use' && block.id === rerunCall,
        ),
    );
    const resume = lines[resumeAt];
    const reply = lines.find(
      (line) =>
        line.message?.type === 'assistant' &&
        line.message.parent_tool_use_id === innerCall,
    );
    const terminal = lines.find(
      (line) =>
        line.message?.type === 'system' &&
        line.message.subtype === 'task_notification',
    );
    if (
      resume?.message?.type !== 'assistant' ||
      reply?.message?.type !== 'assistant' ||
      terminal?.message?.type !== 'system' ||
      terminal.message.subtype !== 'task_notification'
    )
      throw new Error('capture has no resume, reply or terminal');
    const scenario = lines.slice(0, resumeAt);
    for (let index = 0; index < 65; index++) {
      const taskId = `bounded-child-${index}`;
      scenario.push(
        {
          message: {
            ...terminal.message,
            task_id: taskId,
            tool_use_id: `spawn-${index}`,
          },
        },
        {
          message: {
            ...resume.message,
            message: {
              ...resume.message.message,
              content: [
                {
                  type: 'tool_use',
                  id: `resume-${index}`,
                  name: 'SendMessage',
                  input: { recipient: taskId },
                },
              ],
            },
          },
        },
        {
          message: {
            ...reply.message,
            uuid: `00000000-0000-4000-8000-${(index + 1000).toString().padStart(12, '0')}`,
            parent_tool_use_id: `spawn-${index}`,
            message: {
              ...reply.message.message,
              content: [
                {
                  type: 'tool_use',
                  id: `read-${index}`,
                  name: 'Read',
                  input: {},
                },
              ],
            },
          },
        },
      );
    }
    scenario.push({ probe: 'ITERATOR END' });
    const { record } = replayClaudeTaskCapture('nested-agent', {
      rewrite: () => scenario,
      stopAfterLine: scenario.length - 2,
    });
    const state = record.childWork;
    expect(state).toBeDefined();
    expect(state?.pendingResumes.size).toBe(64);
    expect(state?.pendingReplies.size).toBe(64);
    expect(state?.pendingResumes.has('bounded-child-0')).toBe(false);
    expect(state?.pendingReplies.get('resume-64')?.latestTool).toBe('Read');
    expect(state?.seenReplyFrames.size).toBe(64);
    expect(state?.seenReplyTools.size).toBe(64);
    expect(state?.seenResumeCalls.size).toBe(64);
    const closed = replayClaudeTaskCapture('nested-agent', {
      rewrite: () => scenario,
    }).record.childWork;
    expect(closed?.closed).toBe(true);
    expect(closed?.pendingResumes.size).toBe(0);
    expect(closed?.pendingReplies.size).toBe(0);
    expect(closed?.seenReplyFrames.size).toBe(0);
    expect(closed?.seenReplyTools.size).toBe(0);
    expect(closed?.seenResumeCalls.size).toBe(0);
  });

  test('early tool-only replies retain the last block name through a later model-only reply', () => {
    const [outerCall] = spawnCalls();
    const { events } = replayClaudeTaskCapture('nested-agent', {
      rewrite: (lines) => {
        const startedAt = lines.findIndex(
          (line) =>
            view(line).tool_use_id === outerCall &&
            view(line).subtype === 'task_started',
        );
        const reply = lines.find(
          (line) =>
            line.message?.type === 'assistant' &&
            line.message.parent_tool_use_id === outerCall,
        );
        if (reply?.message?.type !== 'assistant')
          throw new Error('capture has no child reply');
        const tool = reply.message.message.content.find(
          (block) => block.type === 'tool_use',
        );
        if (tool?.type !== 'tool_use')
          throw new Error('capture has no child tool');
        expect(startedAt).toBeGreaterThan(0);
        return [
          ...lines.slice(0, startedAt),
          {
            message: {
              ...reply.message,
              uuid: '00000000-0000-4000-8000-0000000000a1',
              message: {
                ...reply.message.message,
                model: '<synthetic>',
                content: [
                  { ...tool, id: 'early-agent' },
                  { ...tool, id: 'early-read', name: 'Read' },
                ],
              },
            },
          },
          {
            message: {
              ...reply.message,
              uuid: '00000000-0000-4000-8000-0000000000a2',
              message: {
                ...reply.message.message,
                model: OUTER_MODEL,
                content: [
                  {
                    type: 'text',
                    text: 'Bash is mentioned in prose only.',
                    citations: null,
                  },
                ],
              },
            },
          },
          ...lines.slice(startedAt),
        ];
      },
    });
    const [outer] = expectedChildIds('nested-agent');
    const firstListing = deltasOf(events)
      .flatMap((delta) => (delta.kind === 'snapshot' ? delta.running : []))
      .find((item) => item.childId === outer);
    expect(firstListing).toMatchObject({
      latestTool: 'Read',
      model: { id: OUTER_MODEL, source: 'subagent-reply' },
    });
    expect(
      itemsOf(events).find((item) => item.childId === outer)?.latestTool,
    ).toBe('Agent');
  });

  test('a later synthetic reply never erases the real model a subagent reported', () => {
    const [outerCall] = spawnCalls();
    // The outer agent replies on Sonnet, then a synthesized frame (an API
    // error, an interruption) arrives under the same spawn.
    const realThenSynthetic = (
      lines: ReturnType<typeof loadClaudeTaskCapture>,
    ) => {
      const rewritten = withSubagentModels({ [outerCall]: OUTER_MODEL })(lines);
      const ownReplies = rewritten.flatMap((line, index) =>
        view(line).type === 'assistant' &&
        view(line).parent_tool_use_id === outerCall
          ? [index]
          : [],
      );
      const lastOwnReply = ownReplies[ownReplies.length - 1];
      const own = rewritten[lastOwnReply].message as unknown as {
        message: Record<string, unknown>;
      };
      const synthetic = {
        message: {
          ...own,
          uuid: '00000000-0000-4000-8000-0000000000ff',
          message: { ...own.message, model: '<synthetic>' },
        },
      } as unknown as (typeof rewritten)[number];
      return [
        ...rewritten.slice(0, lastOwnReply + 1),
        synthetic,
        ...rewritten.slice(lastOwnReply + 1),
      ];
    };
    const { events } = replayClaudeTaskCapture('nested-agent', {
      rewrite: realThenSynthetic,
    });
    const [outer] = expectedChildIds('nested-agent');
    expect(
      itemsOf(events).find((item) => item.childId === outer)?.model,
    ).toEqual({ id: OUTER_MODEL, source: 'subagent-reply' });
    for (const delta of deltasOf(events))
      expect(JSON.stringify(delta)).not.toContain('<synthetic>');
  });

  test('a synthetic reply names no model', () => {
    const [outerCall] = spawnCalls();
    const { events } = replayClaudeTaskCapture('nested-agent', {
      rewrite: withSubagentModels({ [outerCall]: '<synthetic>' }),
    });
    const [outer] = expectedChildIds('nested-agent');
    expect(
      itemsOf(events).find((item) => item.childId === outer)?.model,
    ).toBeUndefined();
  });

  test('each agent names its transcript by Claude session and agent id, and the settle carries it with the model', () => {
    const lines = loadClaudeTaskCapture('nested-agent');
    const sessionId = lines
      .map((line) => view(line))
      .find((message) => message.subtype === 'task_started')?.session_id;
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    const [outerCall] = spawnCalls();
    const { events } = replayClaudeTaskCapture('nested-agent', {
      rewrite: withSubagentModels({ [outerCall]: OUTER_MODEL }),
    });
    const [outer, inner, rerun] = expectedChildIds('nested-agent');
    const byId = new Map(itemsOf(events).map((item) => [item.childId, item]));
    expect(byId.get(outer)?.transcript).toEqual({
      kind: 'claude-subagent',
      sessionId,
      agentId: outer,
    });
    // A re-run is the same agent: the same transcript.
    expect(byId.get(rerun)?.transcript).toEqual(byId.get(inner)?.transcript);
    const outerSettle = deltasOf(events).find(
      (delta) =>
        delta.kind === 'settle' &&
        delta.childId === outer &&
        delta.status === 'completed',
    );
    expect(outerSettle).toMatchObject({
      identity: {
        model: { id: OUTER_MODEL, source: 'subagent-reply' },
        transcript: { kind: 'claude-subagent', agentId: outer },
      },
    });
  });
});

test('#1879 the structured Agent return replaces a notification summary, not the last utterance', () => {
  const { events } = replayClaudeTaskCapture('task-subagents', {
    rewrite: (lines) =>
      lines.map((line) => {
        if (
          line.message?.type === 'system' &&
          line.message.subtype === 'task_notification'
        )
          return {
            message: {
              ...line.message,
              summary: 'Now I will inspect the logs.',
            },
          };
        return line;
      }),
  });
  const [foreground, background] = agentTaskIds('task-subagents');
  expect(
    itemsOf(events).find((item) => item.childId === foreground)?.result,
  ).toMatchObject({
    summary: 'FOREGROUND DONE',
    source: 'tool-return',
    handle: { kind: 'transcript-file' },
  });
  expect(
    itemsOf(events).find((item) => item.childId === background)?.result,
  ).toMatchObject({
    summary: 'Now I will inspect the logs.',
    source: 'provider-summary',
  });
});

test.each([
  'foreign-agent',
  'async-launch',
  'missing-content',
  'multiple-results',
  'tool-error',
  'missing-raw',
] as const)('#1879 %s cannot establish a returned child result', (defect) => {
  const { events } = replayClaudeTaskCapture('task-subagents', {
    rewrite: (lines) =>
      lines.map((line) => {
        const message = line.message;
        if (message?.type !== 'user' || message.parent_tool_use_id !== null)
          return line;
        const raw = message.tool_use_result;
        if (
          !raw ||
          typeof raw !== 'object' ||
          !('agentId' in raw) ||
          !('status' in raw) ||
          raw.status !== 'completed'
        )
          return line;
        const content = message.message.content;
        return {
          message: {
            ...message,
            ...((defect === 'multiple-results' || defect === 'tool-error') &&
            Array.isArray(content)
              ? {
                  message: {
                    ...message.message,
                    content:
                      defect === 'multiple-results'
                        ? [...content, ...content]
                        : content.map((block) => ({
                            ...block,
                            is_error: true,
                          })),
                  },
                }
              : {}),
            tool_use_result:
              defect === 'missing-raw'
                ? undefined
                : {
                    ...raw,
                    ...(defect === 'foreign-agent'
                      ? { agentId: 'foreign-child' }
                      : {}),
                    ...(defect === 'async-launch'
                      ? { status: 'async_launched' }
                      : {}),
                    ...(defect === 'missing-content' ? { content: [] } : {}),
                  },
          },
        };
      }),
  });
  const [foreground] = agentTaskIds('task-subagents');
  expect(
    itemsOf(events).find((item) => item.childId === foreground)?.result,
  ).toMatchObject({
    summary: 'FOREGROUND DONE',
    source: 'provider-summary',
  });
});

test('#1879 long structured text is bounded and flagged without copying the Agent trailer', () => {
  const { events } = replayClaudeTaskCapture('task-subagents', {
    rewrite: (lines) =>
      lines.map((line) => {
        const message = line.message;
        if (message?.type !== 'user') return line;
        const raw = message.tool_use_result;
        if (
          !raw ||
          typeof raw !== 'object' ||
          !('status' in raw) ||
          raw.status !== 'completed'
        )
          return line;
        return {
          message: {
            ...message,
            tool_use_result: {
              ...raw,
              content: [
                {
                  type: 'text',
                  text: 'x'.repeat(CHILD_WORK_SUMMARY_MAX_CHARS),
                },
                { type: 'text', text: 'tail' },
              ],
            },
          },
        };
      }),
  });
  const [foreground] = agentTaskIds('task-subagents');
  expect(
    itemsOf(events).find((item) => item.childId === foreground)?.result,
  ).toMatchObject({
    summary: 'x'.repeat(CHILD_WORK_SUMMARY_MAX_CHARS),
    source: 'tool-return',
    summaryTruncated: true,
  });
});

test('#1879 a late return cannot attach to a different known child', () => {
  const [foreground, background] = agentTaskIds('task-subagents');
  const { events } = replayClaudeTaskCapture('task-subagents', {
    rewrite: (lines) => {
      const late = lines.find(
        (line) =>
          line.message?.type === 'user' &&
          typeof line.message.tool_use_result === 'object' &&
          line.message.tool_use_result !== null &&
          'agentId' in line.message.tool_use_result &&
          line.message.tool_use_result.agentId === foreground &&
          'status' in line.message.tool_use_result &&
          line.message.tool_use_result.status === 'completed',
      );
      if (late?.message?.type !== 'user')
        throw new Error('missing captured return');
      const raw = late.message.tool_use_result;
      if (!raw || typeof raw !== 'object')
        throw new Error('missing structured output');
      return [
        ...lines.filter((line) => line !== late),
        {
          message: {
            ...late.message,
            tool_use_result: { ...raw, agentId: background },
          },
        },
      ];
    },
  });
  const children = itemsOf(events);
  expect(
    children.find((item) => item.childId === foreground)?.result?.source,
  ).toBe('provider-summary');
  expect(
    children.find((item) => item.childId === background)?.result,
  ).toMatchObject({
    summary: 'The output is:\n\n```\nbackground-ok\n```',
    source: 'provider-summary',
  });
});
