import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import type { ProviderSession } from '../../providers/adapter-shape.js';
import {
  EventStore,
  MAX_EVENT_STORE_INGRESS_BYTES,
} from '../../services/orchestration/event-store.js';
import { adapterTurnDuration } from '../../telemetry/metrics.js';
import { handleCodexNotification } from '../adapters/codex-adapter-notifications.js';
import type { CodexSessionRecord } from '../adapters/codex-adapter-types.js';

class FakeWritable extends Writable {
  _write(
    _chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    callback();
  }
}

function buildRecord(
  overrides: Partial<CodexSessionRecord> = {},
): CodexSessionRecord {
  const session: ProviderSession = {
    provider: 'codex',
    threadId: 'thread-1',
    status: 'ready',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  return {
    externalThreadId: 'thread-1',
    codexThreadId: 'codex-thread-1',
    process: {
      stdin: new FakeWritable(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null,
      signalCode: null,
      kill: () => true,
      on() {
        return this as any;
      },
      once() {
        return this as any;
      },
      removeListener() {
        return this as any;
      },
    },
    session,
    rpcRequestCounter: 0,
    pendingRpcRequests: new Map(),
    turnInvocationIds: new Map(),
    pendingApprovals: new Map(),
    approvedTools: new Set(),
    lastSessionState: 'idle',
    turnOutput: new Map(),
    toolNames: new Map(),
    openToolCalls: new Map(),
    stopped: false,
    ...overrides,
  };
}

describe('codex-adapter-notifications', () => {
  const temp = trackTempDirs();
  test('every file of a change is counted from what Codex sends', () => {
    const store = new EventStore(
      join(temp('codex-files-changed-'), 'events.sqlite'),
    );
    const record = buildRecord({ activeTurnId: 'turn-1' });
    const run = (id: string, item: Record<string, unknown>) => {
      for (const [method, status] of [
        ['item/started', 'inProgress'],
        ['item/completed', 'completed'],
      ])
        handleCodexNotification({
          record,
          notification: {
            method: method!,
            params: { turnId: 'turn-1', item: { id, status, ...item } },
          },
          nowIso: () => '2026-01-02T00:00:00.000Z',
          publish: (event) => void store.appendEvent(event),
        });
    };
    const change = (path: string) => ({
      path,
      kind: { type: 'update' },
      diff: '+',
    });
    try {
      run('call-1', { type: 'commandExecution', command: 'ls', cwd: '/repo' });
      expect(store.readTurnFilesChanged('thread-1', 'turn-1')).toBeUndefined();
      run('call-2', {
        type: 'fileChange',
        changes: [change('/repo/a.ts'), change('/repo/b.ts')],
      });
      run('call-3', { type: 'fileChange', changes: [change('/repo/a.ts')] });
      expect(store.readTurnFilesChanged('thread-1', 'turn-1')).toBe(2);
    } finally {
      store.close();
    }
  });

  test.each([
    {
      label: 'inline data in a short delta',
      delta: 'ok data:image/png;base64,QUJD',
      message: 'ok [inline image data omitted]',
      reason: 'unsupported',
      omittedBytesAtLeast: 0,
    },
    {
      label: 'lone surrogates requiring JSON escapes',
      delta: '\ud800'.repeat(1366),
      message: '\ud800'.repeat(1365),
      reason: 'bytes',
      omittedBytesAtLeast: 3,
    },
    {
      label: 'a leading pair with one byte to spare',
      delta: `😀${'x'.repeat(8185)}`,
      message: 'x'.repeat(8185),
      reason: 'bytes',
      omittedBytesAtLeast: 4,
    },
  ])(
    'publishes the progress tail and receipt for $label',
    ({ delta, message, reason, omittedBytesAtLeast }) => {
      const events: unknown[] = [];
      handleCodexNotification({
        record: buildRecord(),
        notification: {
          method: 'item/commandExecution/outputDelta',
          params: { turnId: 'turn-1', itemId: 'tool-1', delta },
        },
        nowIso: () => '2026-01-02T00:00:00.000Z',
        publish: (event) => events.push(event),
      });
      expect(events).toMatchObject([
        {
          method: 'tool.progress',
          message,
          outputReceipt: {
            reasons: [reason],
            retainedBytes: Buffer.byteLength(JSON.stringify(message)),
            omittedBytesAtLeast,
          },
        },
      ]);
    },
  );

  test.each([
    [
      'commandExecution',
      {
        aggregatedOutput: `${'\u0000😀'.repeat(40000)}command tail`,
        exitCode: 0,
        durationMs: 25,
      },
    ],
    [
      'mcpToolCall',
      {
        result: {
          // Escaping the summary consumes almost a third of the shared budget.
          summary: '\u0000'.repeat(1360),
          content: Array.from({ length: 1000 }, () => ({
            type: 'text',
            text: 'large result'.repeat(10000),
          })),
        },
      },
    ],
    [
      'fileChange',
      {
        changes: Array.from({ length: 1000 }, () => ({
          path: 'file.ts',
          diff: 'diff'.repeat(10000),
        })),
      },
    ],
  ])(
    'persists large %s output and the following terminal through the real ingress seam',
    (type, output) => {
      const directory = mkdtempSync(join(tmpdir(), 'codex-output-'));
      const store = new EventStore(join(directory, 'events.sqlite'));
      const record = buildRecord({ activeTurnId: 'turn-1' });
      const events: any[] = [];
      let publishedOutput: unknown;
      const publish = (event: any) => {
        if (event.method === 'tool.completed') publishedOutput = event.output;
        const projected = store.projectLiveEvent(event);
        store.appendEvent(projected);
        events.push(projected);
      };
      const notify = (method: string, params: unknown) =>
        handleCodexNotification({
          record,
          notification: { method, params },
          nowIso: () => '2026-01-02T00:00:00.000Z',
          publish,
        });
      try {
        notify('item/started', {
          turnId: 'turn-1',
          item: {
            id: 'tool-1',
            type,
            command: 'gh pr list',
            server: 'github',
            tool: 'list',
          },
        });
        notify('item/commandExecution/outputDelta', {
          turnId: 'turn-1',
          itemId: 'tool-1',
          delta: 'progress'.repeat(20000),
        });
        notify('item/completed', {
          turnId: 'turn-1',
          item: { id: 'tool-1', type, status: 'completed', ...output },
        });
        notify('turn/completed', {
          turn: { id: 'turn-1', status: 'completed' },
        });
        const completion = events.find(
          (event) => event.method === 'tool.completed',
        );
        expect(completion).toMatchObject({
          status: 'success',
          outputReceipt: { truncated: true, fullOutput: 'unavailable' },
        });
        if (type === 'commandExecution') {
          expect(completion.output.output).toMatch(/command tail$/);
          expect(completion.output.exitCode).toBe(0);
        } else if (type === 'mcpToolCall') {
          expect(publishedOutput).toMatchObject({
            summary: '\u0000'.repeat(1360),
            content: [{ type: 'text' }, { type: 'text' }],
          });
          expect(completion.outputReceipt.retainedBytes).toBeLessThanOrEqual(
            24 * 1024,
          );
        }
        expect(events.at(-1).method).toBe('turn.completed');
        for (const replay of [
          events,
          events.filter((event) => event.method !== 'tool.started'),
        ]) {
          const messages = projectRuntimeEventsToMessages(replay);
          expect(
            messages
              .flatMap((message) => message.parts)
              .find((part) => part.type === 'tool-invocation'),
          ).toMatchObject({ outputTruncated: true });
        }

        expect(store.listEvents('thread-1')).toHaveLength(4);
        expect(
          events.every(
            (event) =>
              Buffer.byteLength(JSON.stringify(event)) <
              MAX_EVENT_STORE_INGRESS_BYTES,
          ),
        ).toBe(true);
      } finally {
        store.close();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  test('drops malformed token figures at the Codex notification boundary', () => {
    const events: any[] = [];

    handleCodexNotification({
      record: buildRecord(),
      notification: {
        method: 'thread/tokenUsage/updated',
        params: {
          turnId: 'turn-1',
          tokenUsage: {
            total: {
              inputTokens: Number.POSITIVE_INFINITY,
              outputTokens: -1,
              totalTokens: 9,
              cachedInputTokens: 2,
            },
          },
        },
      },
      nowIso: () => '2026-01-02T00:00:00.000Z',
      publish: (event) => events.push(event),
    });

    expect(events).toEqual([
      expect.objectContaining({
        method: 'token-usage.updated',
        totalTokens: 9,
        cacheReadTokens: 2,
      }),
    ]);
    expect(events[0].promptTokens).toBeUndefined();
    expect(events[0].completionTokens).toBeUndefined();
  });

  test('updates session state and emits state change events', () => {
    const record = buildRecord();
    const events: any[] = [];

    handleCodexNotification({
      record,
      notification: {
        method: 'thread/status/changed',
        params: {
          threadId: 'codex-thread-1',
          status: { type: 'active', activeFlags: [] },
        },
      },
      nowIso: () => '2026-01-02T00:00:00.000Z',
      publish: (event) => events.push(event),
    });

    expect(record.lastSessionState).toBe('running');
    expect(record.session.status).toBe('running');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      method: 'session.state-changed',
      from: 'idle',
      to: 'running',
    });
  });

  test('separate agent messages in one turn read as separate paragraphs', () => {
    const record = buildRecord({
      activeTurnId: 'turn-1',
      activeTurnStartedAt: Date.now() - 10,
      turnOutput: new Map([['turn-1', '']]),
    });
    const events: any[] = [];
    const notify = (method: string, params: unknown) =>
      handleCodexNotification({
        record,
        notification: { method, params },
        nowIso: () => '2026-01-02T00:00:00.000Z',
        publish: (event) => events.push(event),
      });
    const delta = (itemId: string, text: string) =>
      notify('item/agentMessage/delta', {
        turnId: 'turn-1',
        itemId,
        delta: text,
      });

    delta('msg-1', 'I opened the ');
    delta('msg-1', 'PR.');
    delta('msg-2', 'The focused tests pass.');
    delta('msg-2', ' Waiting on CI.');
    notify('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });

    // Deltas of one item stay joined; only the item change adds the break.
    expect(
      events
        .filter((event) => event.method === 'content.text-delta')
        .map((event) => event.delta),
    ).toEqual([
      'I opened the ',
      'PR.',
      '\n\nThe focused tests pass.',
      ' Waiting on CI.',
    ]);
    const expected =
      'I opened the PR.\n\nThe focused tests pass. Waiting on CI.';
    expect(
      events.find((event) => event.method === 'turn.completed'),
    ).toMatchObject({ outputText: expected });
    // The replay fold reconciles `outputText` against the streamed text
    // verbatim; the two agreeing is what keeps a reload from duplicating it.
    const text = projectRuntimeEventsToMessages(events)
      .flatMap((message) => message.parts)
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('');
    expect(text).toBe(expected);
  });

  test('tracks tool lifecycle and turn completion output', () => {
    const record = buildRecord({
      activeTurnId: 'turn-1',
      activeTurnStartedAt: Date.now() - 10,
      turnOutput: new Map([['turn-1', 'Done.']]),
    });
    const events: any[] = [];

    handleCodexNotification({
      record,
      notification: {
        method: 'item/started',
        params: {
          turnId: 'turn-1',
          item: {
            id: 'tool-1',
            type: 'commandExecution',
            command: 'ls',
            cwd: '/tmp/project',
          },
        },
      },
      nowIso: () => '2026-01-02T00:00:00.000Z',
      publish: (event) => events.push(event),
    });

    handleCodexNotification({
      record,
      notification: {
        method: 'item/completed',
        params: {
          turnId: 'turn-1',
          item: {
            id: 'tool-1',
            type: 'commandExecution',
            command: 'ls',
            cwd: '/tmp/project',
            status: 'completed',
            aggregatedOutput: 'file-a\n',
            exitCode: 0,
            durationMs: 12,
          },
        },
      },
      nowIso: () => '2026-01-02T00:00:01.000Z',
      publish: (event) => events.push(event),
    });

    handleCodexNotification({
      record,
      notification: {
        method: 'turn/completed',
        params: {
          turn: {
            id: 'turn-1',
            status: 'completed',
          },
        },
      },
      nowIso: () => '2026-01-02T00:00:02.000Z',
      publish: (event) => events.push(event),
    });

    expect(record.openToolCalls.has('tool-1')).toBe(false);
    expect(record.activeTurnId).toBeUndefined();
    expect(record.session.status).toBe('ready');
    expect(record.session.resumeCursor).toEqual({
      codexThreadId: 'codex-thread-1',
      turnId: 'turn-1',
    });
    expect(events.map((event) => event.method)).toEqual([
      'tool.started',
      'tool.completed',
      'turn.completed',
    ]);
    expect(events[2]).toMatchObject({
      outputText: 'Done.',
      finishReason: 'stop',
    });
  });

  // archive#3442: the Codex app-server reports a genuinely failed turn (e.g.
  // hitting the usage limit mid-turn) through the SAME `turn/completed`
  // notification as a success — the real signal is `turn.status === 'failed'`
  // (protocol: completed | interrupted | failed | inProgress; confirmed via
  // `codex app-server generate-json-schema`'s `TurnStatus`/`Turn.error`
  // definitions), with `turn.error` populated only then. Before this fix, the
  // handler unconditionally published `turn.completed` (via
  // `mapTurnFinishReason` collapsing `failed` into `'other'`), which the
  // session-lifecycle projector folds to 'completed'.
  test('a failed turn publishes runtime.error, not turn.completed', () => {
    const record = buildRecord({
      activeTurnId: 'turn-1',
      activeTurnStartedAt: Date.now() - 10,
      turnOutput: new Map([['turn-1', '']]),
    });
    const events: any[] = [];

    handleCodexNotification({
      record,
      notification: {
        method: 'turn/completed',
        params: {
          turn: {
            id: 'turn-1',
            status: 'failed',
            error: {
              message: "You've hit your usage limit.",
              codexErrorInfo: 'usageLimitExceeded',
            },
          },
        },
      },
      nowIso: () => '2026-01-02T00:00:02.000Z',
      publish: (event) => events.push(event),
    });

    expect(record.activeTurnId).toBeUndefined();
    expect(events.map((event) => event.method)).toEqual(['runtime.error']);
    expect(events[0]).toMatchObject({
      method: 'runtime.error',
      severity: 'error',
      turnId: 'turn-1',
      message: "You've hit your usage limit.",
      details: { codexErrorInfo: 'usageLimitExceeded' },
    });
  });

  // archive#3451 finding 3: `retryEligible` disagreed between the board
  // (crude `lifecycleState === 'failed'`) and the run
  // (`classifyAgentRunFailure` reading `unknown` because this event carried
  // no `code`/`retriable`). `turn.status === 'failed'` is codex's own final
  // word on the turn — the opposite of `willRetry` — so `retriable: false`
  // is a real fact, and `code` is a plain passthrough of `codexErrorInfo`.
  test('a failed turn sets retriable: false and passes codexErrorInfo through as code', () => {
    const record = buildRecord({
      activeTurnId: 'turn-1',
      activeTurnStartedAt: Date.now() - 10,
      turnOutput: new Map([['turn-1', '']]),
    });
    const events: any[] = [];

    handleCodexNotification({
      record,
      notification: {
        method: 'turn/completed',
        params: {
          turn: {
            id: 'turn-1',
            status: 'failed',
            error: {
              message: "You've hit your usage limit.",
              codexErrorInfo: 'usageLimitExceeded',
            },
          },
        },
      },
      nowIso: () => '2026-01-02T00:00:02.000Z',
      publish: (event) => events.push(event),
    });

    expect(events[0]).toMatchObject({
      method: 'runtime.error',
      kind: 'quota_exhausted',
      retryable: false,
      failurePhase: 'failed',
      retriable: false,
      code: 'usageLimitExceeded',
    });
  });

  test('a login Codex can no longer refresh is a sign-in to repeat', () => {
    const events: any[] = [];
    const error = {
      message:
        'Your access token could not be refreshed. Please log out and sign in again.',
      codexErrorInfo: 'unauthorized',
    };
    for (const notification of [
      {
        method: 'turn/completed',
        params: { turn: { id: 'turn-1', status: 'failed', error } },
      },
      { method: 'error', params: { error, willRetry: false } },
      { method: 'error', params: { error, willRetry: true } },
    ])
      handleCodexNotification({
        record: buildRecord({
          activeTurnId: 'turn-1',
          activeTurnStartedAt: Date.now() - 10,
          turnOutput: new Map([['turn-1', '']]),
        }),
        notification: notification as any,
        nowIso: () => '2026-01-02T00:00:02.000Z',
        publish: (event) => events.push(event),
      });
    expect(events).toMatchObject([
      { kind: 'auth', code: 'engine-sign-in-required' },
      { kind: 'auth', code: 'engine-sign-in-required' },
      { kind: 'provider_error', retriable: true },
    ]);
  });

  // Negative control: a failure with no codexErrorInfo does not fabricate a
  // code — retriable: false is still set (a real fact from turn.status).
  test('a failed turn with no codexErrorInfo sets retriable: false and no code', () => {
    const record = buildRecord({
      activeTurnId: 'turn-1',
      activeTurnStartedAt: Date.now() - 10,
      turnOutput: new Map([['turn-1', '']]),
    });
    const events: any[] = [];

    handleCodexNotification({
      record,
      notification: {
        method: 'turn/completed',
        params: {
          turn: {
            id: 'turn-1',
            status: 'failed',
            error: { message: 'Something went wrong.' },
          },
        },
      },
      nowIso: () => '2026-01-02T00:00:02.000Z',
      publish: (event) => events.push(event),
    });

    expect(events[0]).toMatchObject({
      method: 'runtime.error',
      retriable: false,
    });
    expect(events[0]).not.toHaveProperty('code');
  });

  // Negative control: an interrupted (not failed) turn keeps publishing an
  // ordinary turn.completed — only `status: 'failed'` takes the new branch.
  test('an interrupted turn still publishes turn.completed with finishReason cancelled', () => {
    const record = buildRecord({
      activeTurnId: 'turn-1',
      activeTurnStartedAt: Date.now() - 10,
      turnOutput: new Map([['turn-1', '']]),
    });
    const events: any[] = [];

    handleCodexNotification({
      record,
      notification: {
        method: 'turn/completed',
        params: {
          turn: { id: 'turn-1', status: 'interrupted' },
        },
      },
      nowIso: () => '2026-01-02T00:00:02.000Z',
      publish: (event) => events.push(event),
    });

    expect(events.map((event) => event.method)).toEqual(['turn.completed']);
    expect(events[0]).toMatchObject({ finishReason: 'cancelled' });
  });

  // archive#3451 fix round D8: a LATE turn/completed for turn-1 arriving
  // while turn-2 is already the active turn must not wipe turn-2's
  // tracking. terminalPublishedForTurnId is still recorded (a true fact
  // about turn-1), but activeTurnId is untouched since it no longer names
  // turn-1.
  //
  // archive#3572(a) (widened, same test): D8 only gated the `activeTurnId`
  // clear. `activeTurnStartedAt` — turn-2's OWN in-flight start timestamp —
  // used to be cleared unconditionally by turn-1's stale completion two
  // lines below the old D8 guard, so when turn-2 genuinely completed later
  // this record would have no `activeTurnStartedAt` left to read and
  // silently skip recording ITS duration metric. Now gated on the same
  // identity check as the rest of this block.
  test('a late turn/completed for a superseded turn does not clear the CURRENT active turn (or its start timestamp)', () => {
    const activeTurnStartedAt = Date.now() - 10;
    const record = buildRecord({
      activeTurnId: 'turn-2', // turn-2 is now active, not turn-1
      activeTurnStartedAt,
      turnOutput: new Map([['turn-1', '']]),
    });

    handleCodexNotification({
      record,
      notification: {
        method: 'turn/completed',
        params: { turn: { id: 'turn-1', status: 'completed' } },
      },
      nowIso: () => '2026-01-02T00:00:02.000Z',
      publish: () => {},
    });

    expect(record.activeTurnId).toBe('turn-2');
    expect(record.activeTurnStartedAt).toBe(activeTurnStartedAt);
    expect(record.terminalPublishedForTurnId).toBe('turn-1');
  });

  // archive#3572(a): the metric-corruption half of the same defect. Before
  // the fix, the `adapterTurnDuration.record` call ran UNCONDITIONALLY
  // before the identity check even existed, so a stale turn-1 completion
  // recorded a duration sample computed from turn-2's (unrelated) start
  // timestamp — attributing a bogus datapoint to turn-1's stale completion
  // — and then (per the test above's old behavior) wiped
  // `activeTurnStartedAt`, so turn-2's OWN later legitimate completion found
  // nothing to record a duration for at all. One bogus sample, one real one
  // lost. Both must now come out the other way.
  test('station#3572(a): a stale turn/completed does not record a duration metric attributed to the wrong turn', () => {
    const recordSpy = vi
      .spyOn(adapterTurnDuration, 'record')
      .mockImplementation(() => {});
    try {
      const record = buildRecord({
        activeTurnId: 'turn-2',
        activeTurnStartedAt: Date.now() - 10,
        turnOutput: new Map([['turn-1', '']]),
      });

      handleCodexNotification({
        record,
        notification: {
          method: 'turn/completed',
          params: { turn: { id: 'turn-1', status: 'completed' } },
        },
        nowIso: () => '2026-01-02T00:00:02.000Z',
        publish: () => {},
      });
      expect(recordSpy).not.toHaveBeenCalled();

      // The genuine completion for the CURRENTLY active turn still records
      // its own duration normally — this is not a blanket suppression.
      handleCodexNotification({
        record,
        notification: {
          method: 'turn/completed',
          params: { turn: { id: 'turn-2', status: 'completed' } },
        },
        nowIso: () => '2026-01-02T00:00:03.000Z',
        publish: () => {},
      });
      expect(recordSpy).toHaveBeenCalledTimes(1);
      expect(recordSpy).toHaveBeenCalledWith(
        expect.any(Number),
        expect.objectContaining({ provider: 'codex' }),
      );
    } finally {
      recordSpy.mockRestore();
    }
  });
});

describe('codex-adapter-notifications — images a tool returned', () => {
  const PNG_1X1_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  const pipeline = () => {
    const directory = mkdtempSync(join(tmpdir(), 'codex-image-'));
    const workspace = join(directory, 'workspace');
    mkdirSync(workspace);
    const store = new EventStore(join(directory, 'events.sqlite'));
    const record = buildRecord({ activeTurnId: 'turn-1' });
    // The session's workspace is the only place a viewed image may be read.
    record.session = { ...record.session, cwd: workspace };
    const raw: any[] = [];
    const publish = (event: any) => {
      raw.push(event);
      store.appendEvent(store.projectLiveEvent(event));
    };
    const notify = (method: string, params: unknown) =>
      handleCodexNotification({
        record,
        notification: { method, params },
        nowIso: () => '2026-01-02T00:00:00.000Z',
        publish,
      });
    const persisted = () =>
      store.listEvents('thread-1').map((event) => event.payload as any);
    const close = () => {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    };
    return {
      directory,
      workspace,
      store,
      raw,
      notify,
      persisted,
      close,
      record,
    };
  };

  test('imageView reads the viewed workspace image and persists it as a blob reference', async () => {
    const { workspace, store, raw, notify, persisted, close } = pipeline();
    try {
      const path = join(workspace, 'diagram.png');
      writeFileSync(path, Buffer.from(PNG_1X1_BASE64, 'base64'));
      // The shape codex app-server v2 emits: `{type: 'imageView', id, path}`.
      await notify('item/completed', {
        turnId: 'turn-1',
        item: { type: 'imageView', id: 'view-1', path },
      });

      // A completion-only image item still gets its row.
      expect(raw.map((event) => event.method)).toEqual([
        'tool.started',
        'tool.completed',
      ]);
      expect(raw[1]).toMatchObject({
        toolName: 'view_image',
        status: 'success',
        output: '[image: diagram.png]',
        attachments: [{ name: 'diagram.png', mimeType: 'image/png' }],
      });
      const completed = persisted().find(
        (event) => event.method === 'tool.completed',
      );
      expect(completed.attachments[0].blobRef).toMatch(/^sha256-/);
      expect(completed.attachments[0]).not.toHaveProperty('dataUrl');
      expect(
        store.listAttachmentThreads(completed.attachments[0].blobRef),
      ).toEqual(['thread-1']);

      const parts = projectRuntimeEventsToMessages(persisted()).flatMap(
        (message) => message.parts,
      );
      expect(parts.map((part) => part.type)).toEqual([
        'tool-invocation',
        'file',
      ]);
    } finally {
      close();
    }
  });

  test('imageView of a non-image file yields a marker, never its contents', async () => {
    const { workspace, raw, notify, close } = pipeline();
    try {
      const path = join(workspace, 'notes.png');
      writeFileSync(path, 'TOKEN=secret');
      await notify('item/completed', {
        turnId: 'turn-1',
        item: { type: 'imageView', id: 'view-2', path },
      });
      expect(raw[1]).not.toHaveProperty('attachments');
      expect(raw[1].output).toBe(
        '[image not shown: the file is not a supported image type]',
      );
      expect(JSON.stringify(raw)).not.toContain('secret');
    } finally {
      close();
    }
  });

  test('MCP image content becomes an attachment and leaves a marker in the output', () => {
    const { raw, notify, persisted, close } = pipeline();
    try {
      notify('item/started', {
        turnId: 'turn-1',
        item: {
          id: 'mcp-1',
          type: 'mcpToolCall',
          server: 'playwright',
          tool: 'browser_take_screenshot',
          arguments: {},
        },
      });
      notify('item/completed', {
        turnId: 'turn-1',
        item: {
          id: 'mcp-1',
          type: 'mcpToolCall',
          server: 'playwright',
          tool: 'browser_take_screenshot',
          status: 'completed',
          result: {
            content: [
              { type: 'text', text: 'Took the screenshot' },
              { type: 'image', data: PNG_1X1_BASE64, mimeType: 'image/png' },
            ],
            structuredContent: null,
            _meta: null,
          },
          error: null,
        },
      });
      expect(raw[1]).toMatchObject({
        output: {
          content: [
            { type: 'text', text: 'Took the screenshot' },
            { type: 'text', text: '[image: image-1.png]' },
          ],
        },
        attachments: [{ name: 'image-1.png', mimeType: 'image/png' }],
      });
      const completed = persisted().find(
        (event) => event.method === 'tool.completed',
      );
      expect(JSON.stringify(completed)).not.toContain(PNG_1X1_BASE64);
      expect(completed.attachments[0].blobRef).toMatch(/^sha256-/);
    } finally {
      close();
    }
  });

  test('a generated image is typed from its bytes and attached', () => {
    const { raw, notify, close } = pipeline();
    try {
      notify('item/completed', {
        turnId: 'turn-1',
        item: {
          type: 'imageGeneration',
          id: 'gen-1',
          status: 'completed',
          revisedPrompt: 'a single red pixel',
          result: PNG_1X1_BASE64,
          failure: null,
        },
      });
      expect(raw[1]).toMatchObject({
        toolName: 'image_generation',
        status: 'success',
        output: 'a single red pixel\n[image: image-1.png]',
        attachments: [{ mimeType: 'image/png' }],
      });
    } finally {
      close();
    }
  });

  test('imageView outside the session workspace is refused with a marker', async () => {
    const { directory, raw, notify, close } = pipeline();
    try {
      const path = join(directory, 'private.png');
      writeFileSync(path, Buffer.from(PNG_1X1_BASE64, 'base64'));
      await notify('item/completed', {
        turnId: 'turn-1',
        item: { type: 'imageView', id: 'view-out', path },
      });
      expect(raw[1]).toMatchObject({
        status: 'success',
        output:
          '[image not shown: the viewed file is outside the session workspace]',
      });
      expect(raw[1]).not.toHaveProperty('attachments');
    } finally {
      close();
    }
  });

  test('imageView with no known session workspace reads nothing', async () => {
    const { workspace, record, raw, notify, close } = pipeline();
    try {
      record.session = { ...record.session, cwd: undefined };
      const path = join(workspace, 'diagram.png');
      writeFileSync(path, Buffer.from(PNG_1X1_BASE64, 'base64'));
      await notify('item/completed', {
        turnId: 'turn-1',
        item: { type: 'imageView', id: 'view-none', path },
      });
      expect(raw[1].output).toBe(
        '[image not shown: the session has no known workspace to read images from]',
      );
      expect(raw[1]).not.toHaveProperty('attachments');
    } finally {
      close();
    }
  });

  test('image data repeated elsewhere in an MCP result never reaches the output', async () => {
    const { raw, notify, persisted, close } = pipeline();
    try {
      notify('item/started', {
        turnId: 'turn-1',
        item: {
          id: 'mcp-dup',
          type: 'mcpToolCall',
          server: 'playwright',
          tool: 'browser_take_screenshot',
          arguments: {},
        },
      });
      notify('item/completed', {
        turnId: 'turn-1',
        item: {
          id: 'mcp-dup',
          type: 'mcpToolCall',
          server: 'playwright',
          tool: 'browser_take_screenshot',
          status: 'completed',
          result: {
            content: [
              { type: 'image', data: PNG_1X1_BASE64, mimeType: 'image/png' },
            ],
            structuredContent: {
              screenshot: `data:image/png;base64,${PNG_1X1_BASE64}`,
              nested: {
                image: {
                  type: 'image',
                  data: PNG_1X1_BASE64,
                  mimeType: 'image/png',
                },
              },
            },
            _meta: { preview: `data:image/png;base64,${PNG_1X1_BASE64}` },
          },
          error: null,
        },
      });
      expect(raw[1].output.structuredContent).toEqual({
        screenshot: '[inline image data omitted]',
        nested: {
          image: {
            type: 'image',
            data: '[inline image data omitted]',
            mimeType: 'image/png',
          },
        },
      });
      expect(raw[1].output._meta).toEqual({
        preview: '[inline image data omitted]',
      });
      // No slice of the base64 anywhere: live form or persisted row.
      const probe = PNG_1X1_BASE64.slice(20, 44);
      expect(JSON.stringify(raw[1].output)).not.toContain(probe);
      expect(JSON.stringify(persisted())).not.toContain(probe);
    } finally {
      close();
    }
  });
});

describe('codex-adapter-notifications: model reroutes and MCP startup', () => {
  // Shapes from `codex app-server generate-json-schema` (codex-cli 0.167.0):
  // v2/ModelReroutedNotification.json, v2/McpServerStatusUpdatedNotification.json.
  const notify = (method: string, params: unknown) => {
    const record = buildRecord();
    const events: any[] = [];
    handleCodexNotification({
      record,
      notification: { method, params },
      nowIso: () => '2026-01-02T00:00:00.000Z',
      publish: (event) => events.push(event),
    });
    return { events, record };
  };

  test('model/rerouted on the session thread is a turn-scope reroute', () => {
    const { events, record } = notify('model/rerouted', {
      threadId: 'codex-thread-1',
      turnId: 'turn-7',
      fromModel: 'gpt-5.3-codex',
      toModel: 'gpt-5.2',
      reason: 'highRiskCyberActivity',
    });
    expect(events).toEqual([
      expect.objectContaining({
        provider: 'codex',
        threadId: 'thread-1',
        method: 'model.rerouted',
        turnId: 'turn-7',
        fromModel: 'gpt-5.3-codex',
        toModel: 'gpt-5.2',
        trigger: 'other',
        scope: 'turn',
      }),
    ]);
    expect(events[0]).not.toHaveProperty('childWorkId');
    expect(record.session.model).toBeUndefined();
  });

  test("a subagent thread's reroute is attributed to that child", () => {
    const { events } = notify('model/rerouted', {
      threadId: 'child-thread-9',
      turnId: 'child-turn',
      fromModel: 'gpt-5.3-codex',
      toModel: 'gpt-5.2',
      reason: 'highRiskCyberActivity',
    });
    expect(events).toEqual([
      expect.objectContaining({ childWorkId: 'child-thread-9' }),
    ]);
    expect(events[0]).not.toHaveProperty('turnId', 'child-turn');
  });

  test.each([
    [{ fromModel: 'gpt-5', threadId: 'codex-thread-1', turnId: 't' }],
    [
      {
        fromModel: 'gpt 5 <b>',
        toModel: 'gpt-5.2',
        threadId: 'codex-thread-1',
      },
    ],
    [null],
  ])('an unreadable reroute %j publishes nothing', (params) => {
    expect(notify('model/rerouted', params).events).toEqual([]);
  });

  test.each([
    ['starting', undefined, undefined, { state: 'starting' }],
    ['ready', undefined, undefined, { state: 'ready' }],
    [
      'failed',
      'connect refused',
      null,
      { state: 'failed', error: 'connect refused' },
    ],
    [
      'failed',
      'token expired',
      'reauthenticationRequired',
      { state: 'needs-auth', error: 'token expired' },
    ],
    ['cancelled', null, null, { state: 'failed', error: 'Startup cancelled' }],
  ])(
    'mcpServer/startupStatus/updated %s maps to one server, incomplete',
    (status, error, failureReason, expected) => {
      const { events } = notify('mcpServer/startupStatus/updated', {
        name: 'github',
        status,
        error,
        failureReason,
        threadId: 'codex-thread-1',
      });
      expect(events).toEqual([
        expect.objectContaining({
          method: 'engine-mcp.status',
          complete: false,
          servers: [{ name: 'github', scope: 'engine-config', ...expected }],
        }),
      ]);
    },
  );

  test("another thread's MCP status, or an unknown state, publishes nothing", () => {
    expect(
      notify('mcpServer/startupStatus/updated', {
        name: 'github',
        status: 'ready',
        threadId: 'child-thread-9',
      }).events,
    ).toEqual([]);
    expect(
      notify('mcpServer/startupStatus/updated', {
        name: 'github',
        status: 'exploded',
      }).events,
    ).toEqual([]);
  });
});
