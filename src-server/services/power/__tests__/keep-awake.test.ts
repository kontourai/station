import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AwakeCommand } from '../awake-hold.js';
import type { Battery } from '../battery.js';
import { KeepAwake } from '../keep-awake.js';

const command: AwakeCommand = { file: 'awake', args: [], announces: false };

function station(battery: Battery | undefined = undefined) {
  const host = { battery, running: 0, holds: 0, open: 0, warnings: 0 };
  let handlers: { onHeld(): void; onEnd(detail: string): void } | undefined;
  const keepAwake = new KeepAwake({
    command,
    platform: 'darwin',
    battery: async () => host.battery,
    logger: { info: () => {}, warn: () => void (host.warnings += 1) },
    hold: (_command, next) => {
      host.holds += 1;
      host.open += 1;
      handlers = next;
      next.onHeld();
      return { release: () => void (host.open -= 1) };
    },
  });
  keepAwake.watch('chats', () => host.running);
  keepAwake.start();
  return {
    host,
    keepAwake,
    die: () => {
      host.open -= 1;
      handlers?.onEnd('killed');
    },
  };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('keeping the computer awake', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test('holds while work runs, across a short pause, and lets go after it', async () => {
    const { host, keepAwake } = station();
    await pass(60_000);
    expect(host.holds).toBe(0);
    expect(keepAwake.status().state).toBe('idle');

    host.running = 2;
    await pass(5_000);
    expect(host.open).toBe(1);
    expect(keepAwake.status()).toMatchObject({
      state: 'awake',
      work: { chats: 2, automations: 0, jobs: 0 },
    });

    host.running = 0;
    await pass(20_000);
    host.running = 1;
    await pass(5_000);
    host.running = 0;
    await pass(25_000);
    expect(host).toMatchObject({ open: 1, holds: 1 });
    await pass(10_000);
    expect(host.open).toBe(0);
    keepAwake.stop();
  });

  test('turning the setting off, or stopping Station, lets go at once', async () => {
    const { host, keepAwake } = station();
    host.running = 1;
    await pass(5_000);
    keepAwake.configure({ keepAwakeWhileAgentsWork: false });
    expect(host.open).toBe(0);
    expect(keepAwake.status().state).toBe('off');
    keepAwake.configure({});
    expect(host.open).toBe(1);
    keepAwake.stop();
    expect(host.open).toBe(0);
    await pass(60_000);
    expect(host.open).toBe(0);
  });

  test('on battery it works above 20%, lets go at 20% and returns with power', async () => {
    const { host, keepAwake } = station({ discharging: true, percent: 21 });
    host.running = 1;
    await pass(5_000);
    expect(host.open).toBe(1);
    host.battery = { discharging: true, percent: 20 };
    await pass(35_000);
    expect(host.open).toBe(0);
    expect(keepAwake.status()).toMatchObject({
      state: 'battery',
      battery: { percent: 20 },
    });
    host.battery = { discharging: false, percent: 20 };
    await pass(35_000);
    expect(keepAwake.status().state).toBe('awake');
    keepAwake.stop();
  });

  test('a program that ends is started again, less and less often, and warned about once until it works', async () => {
    const { host, keepAwake, die } = station();
    host.running = 1;
    await pass(5_000);
    die();
    expect(keepAwake.status().state).toBe('unavailable');
    for (let minute = 0; minute < 10; minute += 1) {
      await pass(60_000);
      if (host.open > 0 && minute < 1) die();
    }
    expect(host.open).toBe(1);
    // It had worked in between, so its second end is news.
    expect(host.warnings).toBe(2);

    const flapping = station();
    flapping.host.running = 1;
    for (let second = 0; second < 600; second += 5) {
      await pass(5_000);
      if (flapping.host.open > 0) flapping.die();
    }
    // Every five seconds would be 120 tries in these ten minutes.
    expect(flapping.host.holds).toBeLessThan(10);
    expect(flapping.host.warnings).toBe(1);
    keepAwake.stop();
    flapping.keepAwake.stop();
  });

  test('one count that fails does not hide the others', async () => {
    const { host, keepAwake } = station();
    keepAwake.watch('jobs', () => {
      throw new Error('unreadable');
    });
    host.running = 1;
    await pass(5_000);
    expect(keepAwake.status()).toMatchObject({
      state: 'awake',
      work: { chats: 1, jobs: 0 },
    });
    keepAwake.stop();
  });
});
