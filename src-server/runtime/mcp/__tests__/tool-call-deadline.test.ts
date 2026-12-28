import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { connectMCP } from '@kontourai/station-shared/mcp';
import {
  Client,
  InMemoryTransport,
  SdkErrorCode,
} from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { callAgentTool, callAgentToolWithForm } from '../tool-call-deadline.js';

const minute = 60_000;

afterEach(() => {
  vi.useRealTimers();
});

const makeTempDir = trackTempDirs();

test.each(['legacy', 'modern'])(
  '%s form gives the tool a fresh silence limit after the answer',
  async (era) => {
    const record = join(makeTempDir('form-time-'), 'form.log');
    writeFileSync(`${record}.hold`, '');
    const connection = await connectMCP({
      id: 'fixture',
      kind: 'mcp',
      transport: 'stdio',
      command: process.execPath,
      args: [
        fileURLToPath(
          new URL(
            '../../../../packages/shared/src/__tests__/fixtures/mcp-elicitation-server.mjs',
            import.meta.url,
          ),
        ),
        '--record-form',
        record,
      ],
      env: { STATION_MCP_FIXTURE_ERA: era },
    });
    try {
      if (!connection.withElicitationRoute) throw new Error('No form route');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const settled = vi.fn();
      const call = callAgentTool(
        connection.client,
        'ask_details',
        {},
        undefined,
        {
          withElicitationRoute: connection.withElicitationRoute,
          route: async () => {
            await vi.advanceTimersByTimeAsync(59 * minute);
            return { action: 'accept', content: { name: 'Ada' } };
          },
        },
      );
      void call.then(settled, settled);
      const until = Date.now() + 4000;
      while (
        !existsSync(record) ||
        !readFileSync(record, 'utf8').includes('details accept')
      ) {
        if (Date.now() > until || settled.mock.calls.length)
          throw new Error('Server did not receive the answer');
        await delay(10);
      }
      await vi.advanceTimersByTimeAsync(65 * minute - 1);
      expect(settled).not.toHaveBeenCalled();
      writeFileSync(`${record}.release`, '');
      await expect(call).resolves.toMatchObject({
        content: [{ type: 'text', text: expect.stringContaining('Ada') }],
      });
    } finally {
      vi.useRealTimers();
      writeFileSync(`${record}.release`, '');
      await connection.close();
    }
  },
  15000,
);

async function runningTool(bridge = false) {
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
  const outcome = callAgentTool(
    client,
    'slow',
    {},
    controller.signal,
    bridge
      ? {
          withElicitationRoute: (_answer, operation) => operation(),
          route: async () => {
            throw new Error('No form expected');
          },
        }
      : undefined,
  );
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

test('a call that can ask questions still times out after 65 quiet minutes from progress', async () => {
  const tool = await runningTool(true);
  try {
    await vi.advanceTimersByTimeAsync(60 * minute);
    await tool.progress(1);
    await vi.advanceTimersByTimeAsync(65 * minute - 1);
    expect(tool.settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(tool.outcome).rejects.toMatchObject({
      code: SdkErrorCode.RequestTimeout,
    });
  } finally {
    await tool.close();
  }
});

test.each([true, false])(
  'progress cannot extend a call past twelve hours (form route %s)',
  async (bridge) => {
    const tool = await runningTool(bridge);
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
  },
);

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
