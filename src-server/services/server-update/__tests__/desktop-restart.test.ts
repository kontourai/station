import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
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
    const { coordinator, input, frames, drain } = connect(reserve, bus);
    const threadId = 'desktop-child';
    const send = () =>
      service.dispatch(
        { type: 'sendTurn', input: { threadId, input: 'work' } },
        { userId: 'owner' },
      );
    try {
      service.initialize();
      await service.whenSessionAttachmentSettled();
      const started = await service.sessionCommands.execute(
        {
          type: 'start-session',
          input: {
            threadId,
            provider: 'claude',
            metadata: { userId: 'owner' },
          },
        },
        { userId: 'owner' },
      );
      expect(started.status).toBe('accepted');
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
      adapter.events.push({
        ...event,
        eventId: randomUUID(),
        method: 'turn.completed',
        finishReason: 'stop',
      });
      await vi.waitFor(() =>
        expect(frames.at(-1)).toMatchObject({ state: 'reserved', id: 1 }),
      );
      expect(service.hasActiveTurn(threadId)).toBe(false);
      await expect(send()).rejects.toThrow(/restarting for an update/);
      expect(sends).toHaveBeenCalledTimes(1);
      input.write('cancel 1\ndrain 1\n');
      expect(frames.at(-1)).toMatchObject({ state: 'cancelled', id: 1 });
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
