import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { OrchestrationService } from '../../orchestration/orchestration-service.js';
import {
  ServerUpdateCoordinator,
  type ServerUpdateCoordinatorDeps,
} from '../server-update-coordinator.js';

const temp = trackTempDirs();
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  vi.useRealTimers();
});

function connect(
  reserveIdleRestart: ServerUpdateCoordinatorDeps['reserveIdleRestart'],
  bus = new EventBus(),
  env: NodeJS.ProcessEnv = {},
  managedUpdates?: NonNullable<
    ServerUpdateCoordinatorDeps['options']
  >['managedUpdates'],
  reserveRestartReview?: ServerUpdateCoordinatorDeps['reserveRestartReview'],
) {
  const boot = randomUUID();
  const input = new PassThrough();
  const output = new PassThrough();
  const frames: Array<{ state: string; id: number; turns?: number }> = [];
  output.on('data', (chunk) => {
    const frame = JSON.parse(chunk.toString());
    expect(frame).toMatchObject({ event: 'desktop-restart', boot });
    frames.push(frame);
  });
  const drain = vi.fn();
  const coordinator = new ServerUpdateCoordinator({
    provenance: () => {
      throw new Error('must not enter service launcher');
    },
    options: {
      env: {
        STATION_BOOT_ID: boot,
        STATION_SUPERVISOR_PID: String(process.ppid),
        STATION_SUPERVISOR_BIRTH: 'birth',
        STATION_STDOUT_HANDSHAKE: '1',
        STATION_DESKTOP_UPDATE_BOOT: boot,
        STATION_DESKTOP_CHANNEL: 'nightly',
        ...env,
      },
      managedUpdates,
    },
    reserveIdleRestart,
    reserveRestartReview,
    readDownloadPolicy: async () => 'immediately',
    subscribe: (listener) => bus.subscribe(listener),
    publish: vi.fn(),
    logger: { info: vi.fn(), warn: vi.fn() },
    idleDebounceMs: 5,
  });
  coordinator.start();
  coordinator.connectDesktop(drain, { input, output });
  cleanups.push(() => coordinator.stop());
  return { coordinator, input, frames, drain };
}

describe('owned desktop child restart', () => {
  test('a real turn finishes before reservation, then new dispatch is refused until cancellation', async () => {
    const adapter = new GateTestAdapter();
    const sends = vi.spyOn(adapter, 'sendTurn');
    const bus = new EventBus();
    const eventStore = new EventStore(
      join(temp('desktop-restart-'), 'orchestration.sqlite'),
    );
    const service = new OrchestrationService({
      eventStore,
      adapterRegistry: createGateTestRegistry(adapter),
      eventBus: bus,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    const reserve = vi.fn(async () => service.reserveIdleRestart());
    const { coordinator, input, frames, drain } = connect(
      reserve,
      bus,
      {},
      undefined,
      async () => service.reserveRestartReview(),
    );
    const threadId = 'desktop-child';
    const send = (target = threadId) =>
      service.dispatch(
        { type: 'sendTurn', input: { threadId: target, input: 'work' } },
        { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      );
    try {
      service.initialize();
      await service.whenSessionAttachmentSettled();
      const start = (threadId: string) =>
        service.sessionCommands.execute(
          {
            type: 'start-session',
            input: {
              threadId,
              provider: 'claude',
              metadata: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
            },
          },
          { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
        );
      expect((await start(threadId)).status).toBe('accepted');
      expect((await start('second')).status).toBe('accepted');
      await send();
      // A terminal without this dispatch's invocation ID must not retire
      // the durable turn boundary, even when the provider reuses a turn ID.
      const invocationId = sends.mock.calls[0]?.[0].invocationId;
      expect(invocationId).toBeTruthy();
      const event = {
        invocationId,
        provider: 'claude' as const,
        threadId,
        turnId: 'turn-1',
        createdAt: new Date().toISOString(),
      };
      adapter.events.push({
        ...event,
        eventId: randomUUID(),
        method: 'turn.started',
        prompt: 'work',
      });
      await vi.waitFor(() =>
        expect(service.hasActiveTurn(threadId)).toBe(true),
      );
      expect(frames[0]).toMatchObject({ state: 'connected', review: true });
      input.write('res');
      input.write('erve 1\ndrain 1\n');
      await new Promise((resolve) => setImmediate(resolve));
      expect(reserve).not.toHaveBeenCalled();
      coordinator.markReady();
      await vi.waitFor(() =>
        expect(frames.at(-1)).toMatchObject({
          state: 'waiting',
          id: 1,
          turns: 1,
        }),
      );
      expect(drain).not.toHaveBeenCalled();
      input.write('cancel 1\nreview 2\nconfirm 2\n');
      await vi.waitFor(() =>
        expect(frames.at(-1)).toMatchObject({
          state: 'reviewing',
          id: 2,
          turns: 1,
        }),
      );
      input.write('drain 2\nconfirm 1\n');
      expect(drain).not.toHaveBeenCalled();
      expect(service.hasActiveTurn(threadId)).toBe(true);
      await expect(send('second')).rejects.toThrow(/restarting for an update/);
      expect(sends).toHaveBeenCalledTimes(1);
      input.write('cancel 2\nreserve 3\n');
      await vi.waitFor(() =>
        expect(frames.at(-1)).toMatchObject({
          state: 'waiting',
          id: 3,
          turns: 1,
        }),
      );
      adapter.events.push({
        ...event,
        eventId: randomUUID(),
        method: 'turn.completed',
        finishReason: 'stop',
      });
      await vi.waitFor(() =>
        expect(frames.at(-1)).toMatchObject({ state: 'reserved', id: 3 }),
      );
      expect(service.hasActiveTurn(threadId)).toBe(false);
      await expect(send()).rejects.toThrow(/restarting for an update/);
      expect(sends).toHaveBeenCalledTimes(1);
      input.write('cancel 3\ndrain 3\n');
      expect(frames.at(-1)).toMatchObject({ state: 'cancelled', id: 3 });
      await send();
      expect(sends).toHaveBeenCalledTimes(2);
      expect(drain).not.toHaveBeenCalled();
    } finally {
      coordinator.stop();
      try {
        await service.shutdown();
      } finally {
        eventStore.close();
      }
    }
  });

  test('only a matching confirmation after review can interrupt work, and an expired review releases admission', async () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const review = vi.fn(async () => ({ turns: 2, release }));
    const reserve = vi.fn();
    const { coordinator, input, frames, drain } = connect(
      reserve,
      undefined,
      {},
      undefined,
      review,
    );
    coordinator.markReady();
    input.write('review 1\nconfirm 1\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(frames.at(-1)).toMatchObject({
      id: 1,
      state: 'reviewing',
      turns: 2,
    });
    input.write('drain 1\nconfirm 2\n');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(frames.at(-1)).toMatchObject({ id: 1, state: 'declined' });
    expect(release).toHaveBeenCalledOnce();
    input.write('confirm 1\nreview 2\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(drain).not.toHaveBeenCalled();
    expect(frames.at(-1)).toMatchObject({
      id: 2,
      state: 'reviewing',
      turns: 2,
    });
    input.write('confirm 2\nconfirm 2\n');
    expect(drain).toHaveBeenCalledOnce();
    expect(frames.at(-1)).toMatchObject({ id: 2, state: 'draining' });
    expect(reserve).not.toHaveBeenCalled();
    coordinator.stop();
    expect(release).toHaveBeenCalledOnce();
  });

  test('a late confirmation after sleep is refused even before the timeout callback runs', async () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const { coordinator, input, frames, drain } = connect(
      vi.fn(),
      undefined,
      {},
      undefined,
      async () => ({ turns: 1, release }),
    );
    coordinator.markReady();
    input.write('review 1\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(frames.at(-1)?.state).toBe('reviewing');
    vi.setSystemTime(Date.now() + 31_000);
    input.write('confirm 1\nreview 1\n');
    expect(frames.at(-1)?.state).toBe('declined');
    expect(release).toHaveBeenCalledOnce();
    expect(drain).not.toHaveBeenCalled();
  });

  test('a review during preparation is declined without a delayed restart', async () => {
    vi.useFakeTimers();
    const review = vi.fn(async () => ({ turns: 0 }));
    const { coordinator, input, frames, drain } = connect(
      vi.fn(),
      undefined,
      {},
      undefined,
      review,
    );
    coordinator.markReady();
    input.write('review 1\n');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(frames.at(-1)).toMatchObject({ id: 1, state: 'declined' });
    input.write('confirm 1\n');
    expect(drain).not.toHaveBeenCalled();
    expect(review).toHaveBeenCalledOnce();
  });

  test('preparation without a turn event is rechecked and only the matching drain consumes the reservation', async () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const reserve = vi
      .fn<ServerUpdateCoordinatorDeps['reserveIdleRestart']>()
      .mockResolvedValueOnce({ turns: 0 })
      .mockResolvedValue({ release });
    const { coordinator, input, frames, drain } = connect(reserve);
    coordinator.markReady();
    input.write('reserve 3\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(frames.at(-1)).toMatchObject({ state: 'waiting', turns: 0 });
    await vi.advanceTimersByTimeAsync(5);
    expect(frames.at(-1)).toMatchObject({ state: 'reserved', id: 3 });
    input.write('cancel 2\ndrain 2\nreserve 4\n');
    expect(drain).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(frames.at(-1)).toMatchObject({ state: 'declined', id: 4 });
    input.write('drain 3\ncancel 3\ndrain 3\n');
    expect(drain).toHaveBeenCalledOnce();
    expect(frames.at(-1)).toMatchObject({ state: 'draining', id: 3 });
    coordinator.stop();
    expect(release).not.toHaveBeenCalled();
  });

  test('a stalled desktop loses its reservation and cannot drain after new work is admitted', async () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const { coordinator, input, frames, drain } = connect(async () => ({
      release,
    }));
    coordinator.markReady();
    input.write('reserve 1\n');
    await vi.advanceTimersByTimeAsync(1);
    expect(frames.at(-1)).toMatchObject({ state: 'reserved', id: 1 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(frames.at(-1)).toMatchObject({ state: 'declined', id: 1 });
    expect(release).toHaveBeenCalledOnce();
    input.write('reserve 1\ndrain 1\n');
    expect(drain).not.toHaveBeenCalled();
  });

  test.each(['cancel 1\n', 'x'.repeat(49), 'end'])(
    'releases a late reservation on %s',
    async (command) => {
      const release = vi.fn();
      let finish!: (value: { release: () => void }) => void;
      const pending = new Promise<{ release: () => void }>((resolve) => {
        finish = resolve;
      });
      const reserve = vi.fn(() => pending);
      const { coordinator, input, frames, drain } = connect(reserve);
      coordinator.markReady();
      input.write('reserve 1\n');
      await vi.waitFor(() => expect(reserve).toHaveBeenCalledOnce());
      if (command === 'end') input.end();
      else input.write(command);
      await new Promise((resolve) => setImmediate(resolve));
      finish({ release });
      await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
      expect(frames.some((frame) => frame.state === 'reserved')).toBe(false);
      expect(drain).not.toHaveBeenCalled();
    },
  );

  test.each([
    { STATION_DESKTOP_UPDATE_BOOT: undefined },
    { STATION_DESKTOP_UPDATE_BOOT: randomUUID() },
    { STATION_DESKTOP_CHANNEL: undefined },
    { STATION_SUPERVISOR_PID: '0' },
    { STATION_STDOUT_HANDSHAKE: undefined },
    { STATION_BOOT_ID: 'other' },
    { STATION_SUPERVISOR_BIRTH: undefined },
  ])('does not read stdin without the complete parental opt-in %j', (env) => {
    const { input, frames } = connect(vi.fn(), undefined, env);
    expect(input.listenerCount('data')).toBe(0);
    expect(frames).toEqual([]);
  });

  test('managed update policy can veto a desktop connection', () => {
    const { input, frames } = connect(vi.fn(), undefined, {}, { mode: 'off' });
    expect(input.listenerCount('data')).toBe(0);
    expect(frames).toEqual([]);
  });
});
