import { SSE_PLANNED_RECONNECT_EVENT } from '@kontourai/station-contracts/http';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  installPlannedStreamEnd,
  PLANNED_STREAM_LIFETIME_MS,
  plannedReconnectFrame,
  plannedStreamEndInMs,
  withPlannedEnd,
} from '../planned-stream-end.js';

afterEach(() => {
  vi.useRealTimers();
});

async function readAll(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
  }
}

describe('a bounded stream ends itself, announced', () => {
  test('frames pass whole until the end, then the reconnect frame, then the source is stopped', async () => {
    vi.useFakeTimers();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller;
      },
      cancel() {
        cancelled = true;
      },
    });
    const bounded = withPlannedEnd(body, 1_000, 'event: last\ndata: {}\n\n');
    const text = readAll(bounded);
    source.enqueue(new TextEncoder().encode('data: one\n\n'));
    await vi.advanceTimersByTimeAsync(500);
    source.enqueue(new TextEncoder().encode('data: two\n\n'));
    await vi.advanceTimersByTimeAsync(500);
    expect(await text).toBe(
      'data: one\n\ndata: two\n\nevent: last\ndata: {}\n\n',
    );
    expect(cancelled).toBe(true);
  });

  test('a source that ends first ends the stream without the frame', async () => {
    vi.useFakeTimers();
    const bounded = withPlannedEnd(
      new Response('data: only\n\n').body!,
      1_000,
      'event: last\n\n',
    );
    expect(await readAll(bounded)).toBe('data: only\n\n');
  });

  test('ends are spread within thirty seconds before the lifetime, and so are reconnects', () => {
    expect(plannedStreamEndInMs(() => 0)).toBe(PLANNED_STREAM_LIFETIME_MS);
    expect(plannedStreamEndInMs(() => 0.999)).toBe(
      PLANNED_STREAM_LIFETIME_MS - 29_970,
    );
    expect(plannedReconnectFrame(() => 0.5)).toBe(
      `event: ${SSE_PLANNED_RECONNECT_EVENT}\ndata: {"afterMs":1000}\n\n`,
    );
  });

  test('mounted before the routes, it bounds only the streams of the requests it is told to', async () => {
    vi.useFakeTimers();
    const app = new Hono();
    installPlannedStreamEnd(app, {
      bounded: (request) => request.headers.get('x-bounded') === '1',
      lifetimeMs: 1_000,
      random: () => 0,
    });
    let aborted = 0;
    app.get('/stream', (c) =>
      streamSSE(c, async (stream) => {
        stream.onAbort(() => {
          aborted += 1;
        });
        await stream.writeSSE({ data: 'hello' });
        await new Promise<void>((resolve) => stream.onAbort(resolve));
      }),
    );
    app.get('/plain', (c) => c.json({ ok: true }));

    const bounded = await app.request('/stream', {
      headers: { 'x-bounded': '1' },
    });
    const boundedText = readAll(bounded.body!);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await boundedText).toBe(
      `data: hello\n\nevent: ${SSE_PLANNED_RECONNECT_EVENT}\ndata: {"afterMs":0}\n\n`,
    );
    await vi.waitFor(() => expect(aborted).toBe(1));

    // Control: an unbounded stream is still open after the same time.
    const open = await app.request('/stream');
    const reader = open.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(
      'data: hello\n\n',
    );
    await vi.advanceTimersByTimeAsync(5_000);
    const pending = await Promise.race([
      reader.read().then(() => 'ended'),
      new Promise<string>((resolve) => queueMicrotask(() => resolve('open'))),
    ]);
    expect(pending).toBe('open');
    await reader.cancel();
    expect(await (await app.request('/plain')).json()).toEqual({ ok: true });
  });
});
