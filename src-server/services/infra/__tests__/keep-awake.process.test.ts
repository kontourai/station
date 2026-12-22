/** #6864: when Station holds the computer awake, and every way it lets go. */
import { type ChildProcess, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { KeepAwake, keepAwakeSupported } from '../keep-awake.js';

const children: ChildProcess[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

function setup(supported = true) {
  const state = {
    config: {} as { keepComputerAwake?: boolean; keepScreenAwake?: boolean },
    working: false,
  };
  const held: Array<{ args: string[]; child: EventEmitter; killed: boolean }> =
    [];
  const keepAwake = new KeepAwake({
    readAppConfig: () => state.config,
    working: () => state.working,
    logger: { info: vi.fn(), warn: vi.fn() },
    supported,
    pid: 4242,
    start: (args) => {
      const entry = { args, child: new EventEmitter(), killed: false };
      held.push(entry);
      return Object.assign(entry.child, {
        kill: () => (entry.killed = true),
      }) as never;
    },
  });
  const holding = () => held.filter((entry) => !entry.killed);
  return { state, held, holding, keepAwake };
}

describe('KeepAwake', () => {
  test('off by default, even while an agent works', () => {
    const { state, held, keepAwake } = setup();
    state.working = true;
    keepAwake.check();
    expect(held).toEqual([]);
  });

  test.each([
    [{ keepComputerAwake: true }, ['-i', '-w', '4242']],
    [{ keepScreenAwake: true }, ['-d', '-w', '4242']],
    [
      { keepComputerAwake: true, keepScreenAwake: true },
      ['-i', '-d', '-w', '4242'],
    ],
  ])('%o holds only while work is active', (config, args) => {
    vi.useFakeTimers();
    const { state, held, holding, keepAwake } = setup();
    state.config = config;
    keepAwake.start();
    expect(held).toEqual([]);
    state.working = true;
    vi.advanceTimersByTime(5_000);
    expect(holding().map((entry) => entry.args)).toEqual([args]);
    vi.advanceTimersByTime(60_000);
    expect(held).toHaveLength(1);
    state.working = false;
    vi.advanceTimersByTime(5_000);
    expect(holding()).toEqual([]);
    keepAwake.stop();
  });

  test('a changed setting applies to running work, and stop releases it', () => {
    const { state, holding, keepAwake } = setup();
    state.config = { keepComputerAwake: true };
    state.working = true;
    keepAwake.check();
    state.config = { keepScreenAwake: true };
    keepAwake.check();
    expect(holding().map((entry) => entry.args[0])).toEqual(['-d']);
    keepAwake.stop();
    expect(holding()).toEqual([]);
  });

  test('a holder that dies is started again while work goes on', () => {
    const { state, held, keepAwake } = setup();
    state.config = { keepComputerAwake: true };
    state.working = true;
    keepAwake.check();
    held[0]!.child.emit('exit', 1);
    keepAwake.check();
    expect(held).toHaveLength(2);
  });

  test('an unsupported host never starts one', () => {
    const { state, held, keepAwake } = setup(false);
    state.config = { keepComputerAwake: true };
    state.working = true;
    keepAwake.start();
    expect(held).toEqual([]);
    expect(keepAwakeSupported('linux', () => true)).toBe(false);
    expect(keepAwakeSupported('win32', () => true)).toBe(false);
    expect(keepAwakeSupported('darwin', () => false)).toBe(false);
  });
});

/** The real program, tied to a disposable process standing in for Station. */
test.skipIf(process.platform !== 'darwin')(
  'macOS releases it when Station is killed without cleaning up',
  async () => {
    const station = spawn('/bin/sleep', ['60'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    children.push(station);
    await once(station, 'spawn');
    let holder: ChildProcess | undefined;
    const keepAwake = new KeepAwake({
      readAppConfig: () => ({ keepComputerAwake: true }),
      working: () => true,
      logger: { info: vi.fn(), warn: vi.fn() },
      pid: station.pid!,
      start: (args) => {
        holder = spawn('/usr/bin/caffeinate', args, {
          stdio: 'ignore',
          windowsHide: true,
        });
        children.push(holder);
        return holder;
      },
    });
    keepAwake.check();
    await once(holder!, 'spawn');
    const exited = once(holder!, 'exit');
    station.kill('SIGKILL');
    await exited;
  },
  10_000,
);
