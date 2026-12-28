import {
  Client,
  InMemoryTransport,
  SdkErrorCode,
} from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { afterEach, expect, test, vi } from 'vitest';
import { callAgentTool, callAgentToolWithForm } from '../tool-call-deadline.js';

const minute = 60_000;

afterEach(() => {
  vi.useRealTimers();
});

async function runningTool() {
  const client = new Client({ name: 'test', version: '1' });
  const server = new McpServer({ name: 'local', version: '1' });
  const [caller, remote] = InMemoryTransport.createLinkedPair();
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  let finish!: () => void;
  const work = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let token: string | number | undefined;
  const run = vi.fn();
  server.registerTool('slow', { inputSchema: {} }, async (_input, ctx) => {
    run();
    token = ctx.mcpReq._meta?.progressToken;
    started();
    await work;
    return { content: [{ type: 'text', text: 'done' }] };
  });
  await server.connect(remote);
  await client.connect(caller);
  await client.listTools();
  vi.useFakeTimers();
  const controller = new AbortController();
  const settled = vi.fn();
  const outcome = callAgentTool(client, 'slow', {}, controller.signal);
  void outcome.then(settled, settled);
  await ready;
  return {
    run,
    settled,
    outcome,
    finish,
    controller,
    async progress(value: number) {
      if (token === undefined) throw new Error('No progress token');
      await remote.send({
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: { progressToken: token, progress: value },
      });
      await vi.advanceTimersByTimeAsync(0);
    },
    disconnect: () => server.close(),
    async close() {
      finish();
      await client.close();
      await server.close();
    },
  };
}

test('a silent call can outlast a minute and expires after 65 minutes of silence', async () => {
  const tool = await runningTool();
  try {
    await vi.advanceTimersByTimeAsync(65 * minute - 1);
    expect(tool.settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(tool.outcome).rejects.toMatchObject({
      code: SdkErrorCode.RequestTimeout,
    });
    expect(tool.run).toHaveBeenCalledOnce();
  } finally {
    await tool.close();
  }
});

test('progress renews the wait and the original answer comes back', async () => {
  const tool = await runningTool();
  try {
    await vi.advanceTimersByTimeAsync(60 * minute);
    await tool.progress(1);
    await vi.advanceTimersByTimeAsync(60 * minute);
    expect(tool.settled).not.toHaveBeenCalled();
    tool.finish();
    await expect(tool.outcome).resolves.toMatchObject({
      content: [{ type: 'text', text: 'done' }],
    });
    expect(tool.run).toHaveBeenCalledOnce();
  } finally {
    await tool.close();
  }
});

test('progress cannot extend a call past twelve hours', async () => {
  const tool = await runningTool();
  try {
    for (let h = 1; h < 12; h++) {
      await vi.advanceTimersByTimeAsync(60 * minute);
      await tool.progress(h);
    }
    await vi.advanceTimersByTimeAsync(60 * minute - 1);
    expect(tool.settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(tool.outcome).rejects.toMatchObject({
      code: SdkErrorCode.RequestTimeout,
    });
  } finally {
    await tool.close();
  }
});

test.each(['stop', 'disconnect'])(
  '%s ends the wait immediately',
  async (reason) => {
    const tool = await runningTool();
    try {
      await vi.advanceTimersByTimeAsync(75_000);
      expect(tool.settled).not.toHaveBeenCalled();
      if (reason === 'stop') tool.controller.abort();
      else await tool.disconnect();
      await vi.advanceTimersByTimeAsync(0);
      expect(tool.settled).toHaveBeenCalledOnce();
      if (reason === 'disconnect')
        await expect(tool.outcome).rejects.toMatchObject({
          code: SdkErrorCode.ConnectionClosed,
        });
      else await expect(tool.outcome).rejects.toThrow();
      expect(tool.run).toHaveBeenCalledOnce();
    } finally {
      await tool.close();
    }
  },
);

test('Stop while a form is open bounds the time for the cancel to leave', async () => {
  vi.useFakeTimers();
  const turn = new AbortController();
  let wire!: AbortSignal;
  const call = callAgentToolWithForm(
    () =>
      new Promise<{ action: 'cancel' }>((resolve) => {
        turn.signal.addEventListener(
          'abort',
          () => resolve({ action: 'cancel' }),
          { once: true },
        );
      }),
    turn.signal,
    async (answer, signal) => {
      wire = signal;
      await answer({ serverId: 'fixture', params: {}, signal });
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        }),
      );
    },
  );
  turn.abort();
  await expect(call).rejects.toMatchObject({ name: 'AbortError' });
  expect(wire.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(wire.aborted).toBe(true);
});
