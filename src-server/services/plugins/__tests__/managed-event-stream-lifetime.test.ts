import {
  type MCPConnection,
  prepareMCPConnection,
  setRemoteTransportFetchPolicy,
} from '@kontourai/station-shared/mcp';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { expect, onTestFinished, test, vi } from 'vitest';
import { z } from 'zod';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { MCPService } from '../mcp-service.js';

const makeTemp = trackTempDirs();

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

const definition = {
  id: 'events-fixture',
  kind: 'mcp' as const,
  transport: 'streamable-http' as const,
  endpoint: 'https://events.example.test/mcp',
};

function installEventSource(open: (id: number) => ReadableStream<Uint8Array>) {
  const handler = createMcpHandler(
    () =>
      new McpServer(
        { name: 'events-fixture', version: '1.0.0' },
        {
          capabilities: {
            extensions: { 'io.modelcontextprotocol/events': {} },
          },
        },
      ),
    { legacy: 'reject' },
  );
  const previousFetch = setRemoteTransportFetchPolicy(
    () => async (input, init) => {
      const request =
        input instanceof Request ? input : new Request(input, init);
      if (request.headers.get('mcp-method') !== 'events/stream')
        return handler.fetch(request);
      const { id } = z.object({ id: z.number() }).parse(await request.json());
      return new Response(open(id), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  );
  onTestFinished(() => {
    setRemoteTransportFetchPolicy(previousFetch);
  });
}

function activation(id: number, cursor: string) {
  return Buffer.from(
    `data: ${JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/events/active',
      params: {
        cursor,
        heartbeatMs: 5000,
        truncated: false,
        _meta: { 'io.modelcontextprotocol/subscriptionId': id },
      },
    })}\r\n\r\n`,
  );
}

function reply(id: number) {
  return `data: ${JSON.stringify({ jsonrpc: '2.0', id, result: { resultType: 'complete' } })}\r\n\r\n`;
}

async function readChunks(chunks: (id: number) => Uint8Array[]) {
  installEventSource(
    (id) =>
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks(id)) controller.enqueue(chunk);
          controller.close();
        },
      }),
  );
  const prepared = prepareMCPConnection(definition);
  try {
    const connection = await prepared.connect();
    const frames: unknown[] = [];
    await connection.readEventStream!(
      { name: 'work.settled', cursor: null },
      async (frame) => {
        frames.push(frame);
      },
      new AbortController().signal,
    );
    return frames;
  } finally {
    await prepared.close();
  }
}

test('a fragmented event stream preserves UTF-8 and resets its line budget at CRLF', async () => {
  const cursor = '測定🍀';
  const frames = await readChunks((id) => {
    const frame = activation(id, cursor);
    const split = frame.indexOf(cursor) + 1;
    return [
      frame.subarray(0, split),
      frame.subarray(split, -3),
      // The comment and its normalized newline exactly fill the next frame.
      Buffer.from(`\n\r\n:${'x'.repeat(256 * 1024 - 2)}`),
      Buffer.from(`\r\n\r\n${reply(id)}`),
    ];
  });
  expect(frames).toEqual([
    { type: 'active', cursor, heartbeatMs: 5000, truncated: false },
  ]);
});

test('the pending line limit counts UTF-8 bytes across reads', async () => {
  await expect(
    readChunks(() => [Buffer.alloc(256 * 1024 - 2, 'x'), Buffer.from('測')]),
  ).rejects.toThrow('MCP event stream line exceeds the read limit');
});

test('an oversized tail takes precedence over a reply in the same read', async () => {
  await expect(
    readChunks((id) => [Buffer.from(reply(id) + 'x'.repeat(256 * 1024 + 1))]),
  ).rejects.toThrow('MCP event stream line exceeds the read limit');
});

test('a pooled event stream retains admission until its source cancellation settles', async () => {
  const cancellationStarted = deferred();
  const releaseCancellation = deferred();
  const firstFrame = deferred();
  const secondSource = deferred();
  let streams = 0;
  installEventSource((id) => {
    streams += 1;
    if (streams === 2) secondSource.resolve();
    return new ReadableStream({
      start(controller) {
        controller.enqueue(activation(id, 'cursor'));
      },
      cancel() {
        cancellationStarted.resolve();
        return releaseCancellation.promise;
      },
    });
  });

  const prepared = prepareMCPConnection(definition);
  const controller = new AbortController();
  const nextController = new AbortController();
  let reading: Promise<void> | undefined;
  let attemptedWhileClosing: Promise<void> | undefined;
  let nextRead: Promise<void> | undefined;
  try {
    const active = new Map<string, MCPConnection>();
    const service = new MCPService(
      new ConfigLoader({ projectHomeDir: makeTemp('event-stream-owner-') }),
      active,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { warn: vi.fn() },
    );
    await service.saveIntegration(definition);
    active.set(definition.id, await prepared.connect());
    const input = { name: 'work.settled', cursor: null };
    reading = service.readMCPEventStream(
      definition.id,
      input,
      async () => firstFrame.resolve(),
      controller.signal,
    );
    void reading.catch(() => {});
    await firstFrame.promise;
    controller.abort();
    await cancellationStarted.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    attemptedWhileClosing = service.readMCPEventStream(
      definition.id,
      input,
      async () => {},
      nextController.signal,
    );
    const refusal = await Promise.race([
      attemptedWhileClosing.then(
        () => null,
        (error: unknown) => error,
      ),
      secondSource.promise.then(() => null),
    ]);
    expect(refusal).toMatchObject({
      message: 'There are too many open event streams.',
    });
    expect(streams).toBe(1);

    releaseCancellation.resolve();
    await expect(reading).rejects.toThrow();
    const nextFrame = deferred();
    nextRead = service.readMCPEventStream(
      definition.id,
      input,
      async () => nextFrame.resolve(),
      nextController.signal,
    );
    void nextRead.catch(() => {});
    await nextFrame.promise;
    expect(streams).toBe(2);
    nextController.abort();
    await expect(nextRead).rejects.toThrow();
  } finally {
    releaseCancellation.resolve();
    controller.abort();
    nextController.abort();
    await Promise.allSettled([reading, attemptedWhileClosing, nextRead]);
    await prepared.close();
  }
});
