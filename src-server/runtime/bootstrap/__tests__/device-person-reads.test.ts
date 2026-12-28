import { EventEmitter } from 'node:events';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  DEVICE_PERSON_CHECK_MS,
  endReadsOnPersonChange,
} from '../device-person-reads.js';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

class Outgoing extends EventEmitter {
  destroyed = false;
  destroy() {
    this.destroyed = true;
    this.emit('close');
  }
}

/** One quiet stream and one ordinary answer, on a device of somebody's. */
function station() {
  const state = { changed: false, watched: true, cancelled: false };
  const app = new Hono();
  app.use(
    '*',
    endReadsOnPersonChange(
      () => state.changed,
      () => state.watched,
    ),
  );
  const quiet = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(Buffer.from('hello')),
        cancel: () => {
          state.cancelled = true;
        },
      }),
    );
  app.get('/stream', quiet);
  app.post('/stream', quiet);
  app.get('/answer', (c) => c.json({ done: true }));
  return { app, state };
}

describe('a read that is open while somebody else signs in', () => {
  test('its connection is closed within one check, and not before', async () => {
    const { app, state } = station();
    const outgoing = new Outgoing();
    await app.request('/stream', {}, { outgoing });
    await vi.advanceTimersByTimeAsync(DEVICE_PERSON_CHECK_MS * 3);
    expect(outgoing.destroyed).toBe(false);
    state.changed = true;
    await vi.advanceTimersByTimeAsync(DEVICE_PERSON_CHECK_MS);
    expect(outgoing.destroyed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('over the relay, where there is no connection to close, its body ends', async () => {
    const { app, state } = station();
    const response = await app.request('/stream');
    const reader = response.body!.getReader();
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('hello');
    const rest = reader.read().then(
      () => 'more',
      () => 'ended',
    );
    state.changed = true;
    await vi.advanceTimersByTimeAsync(DEVICE_PERSON_CHECK_MS);
    expect(await rest).toBe('ended');
    expect(state.cancelled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('an answer that is complete leaves nothing behind, on either way', async () => {
    const { app } = station();
    const outgoing = new Outgoing();
    await app.request('/answer', {}, { outgoing });
    outgoing.emit('close');
    expect(await (await app.request('/answer')).json()).toEqual({ done: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a change that is still working, and a read nobody has to watch, are left alone', async () => {
    const { app, state } = station();
    state.changed = true;
    const working = new Outgoing();
    await app.request('/stream', { method: 'POST' }, { outgoing: working });
    state.watched = false;
    const other = new Outgoing();
    await app.request('/stream', {}, { outgoing: other });
    await vi.advanceTimersByTimeAsync(DEVICE_PERSON_CHECK_MS * 2);
    expect([working.destroyed, other.destroyed]).toEqual([false, false]);
  });
});
