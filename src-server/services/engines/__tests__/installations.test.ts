import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InstallationRecord } from '@kontourai/station-contracts/acp';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  Installations,
  type InstallationsDeps,
  type Launch,
} from '../installations.js';

const temp = trackTempDirs();
const GOOSE = { id: 'goose', name: 'Goose' };
const GIT = { id: 'git', name: 'Git' };
type Terminal = Awaited<
  ReturnType<
    NonNullable<ReturnType<InstallationsDeps['terminals']>>['listInternal']
  >
>[number];

/** The terminal service as far as an installation needs it. */
function computer() {
  const terminals = new Map<string, Terminal>();
  const state = {
    terminals,
    /** What an attempt to end a process leaves. */
    ends: 'gone' as 'gone' | 'unclear',
    /** What a new look finds. */
    gone: false,
    /** The service doesn't answer. */
    silent: false,
    closed: [] as string[],
    begin(number: string) {
      const terminalId = `terminal-${terminals.size + 1}`;
      terminals.set(terminalId, {
        projectId: '.engine-install',
        bindingKey: 'install:goose',
        terminalId,
        operationId: number,
        status: 'running',
        live: true,
        active: true,
      });
      return { terminalId };
    },
    exit(exitCode: number | null, active = false) {
      const [last] = [...terminals.values()].slice(-1);
      if (last)
        terminals.set(last.terminalId, {
          ...last,
          status: 'exited',
          exitCode,
          live: false,
          active,
        });
    },
  };
  const service = {
    isDisposed: false,
    listInternal: async () => {
      if (state.silent) throw new Error('no answer');
      return [...terminals.values()];
    },
    closeInternal: async (_scope: unknown, terminalId: string) => {
      state.closed.push(terminalId);
      state.exit(null, state.ends === 'unclear');
      if (state.ends === 'unclear') throw new Error('did not settle');
    },
    isGoneInternal: async () => {
      if (state.gone) state.exit(null);
      return state.gone;
    },
  };
  return Object.assign(state, { service });
}

function station(
  pc: ReturnType<typeof computer>,
  more: Partial<InstallationsDeps> = {},
) {
  const installations = new Installations({
    home: temp('station-home-'),
    projectId: '.engine-install',
    terminals: () => pc.service,
    describe: async (id) => ({
      exitCode: pc.terminals.get(id)?.exitCode ?? null,
    }),
    serverStart: 'one',
    bootedAt: () => 1_000,
    followMs: 5,
    settleMs: 40,
    ...more,
  });
  const launch: Launch = async ({ number, assertWanted }) => {
    assertWanted();
    return pc.begin(number);
  };
  return Object.assign(installations, {
    press: async (tool = GOOSE, how: Launch = launch, number?: string) =>
      installations.start(number ?? (await installations.read()).number, {
        tool,
        launch: how,
        allowed: () => true,
      }),
    until: (state: InstallationRecord['state'], more = {}) =>
      vi.waitFor(async () =>
        expect(await installations.read()).toMatchObject({ state, ...more }),
      ),
  });
}
/** A search that takes as long as the test wants. */
function heldSearch(pc: ReturnType<typeof computer>) {
  let found = () => {};
  const held = new Promise<void>((resolve) => {
    found = resolve;
  });
  const launch: Launch = async ({ number, assertWanted }) => {
    await held;
    assertWanted();
    return pc.begin(number);
  };
  return { launch, found };
}

test('from the press to the end', async () => {
  const pc = computer();
  const one = station(pc);
  expect(await one.read()).toEqual({ state: 'none', number: 'one.1' });
  expect(await one.press()).toBe(true);
  await one.until('running', { number: 'one.2', tool: GOOSE });
  expect(one.isActive()).toBe(true);
  pc.exit(0);
  await one.until('ended', { result: { exitCode: 0 } });
  expect(one.isActive()).toBe(false);
});

test('two presses for two things during a slow search: one is installed, and after Stop none', async () => {
  const pc = computer();
  const one = station(pc);
  const { number } = await one.read();
  const slow = heldSearch(pc);
  expect(await one.press(GOOSE, slow.launch, number)).toBe(true);
  // The other device has read the same record.
  expect(await one.press(GIT, slow.launch, number)).toBe(false);
  expect(await one.read()).toMatchObject({ state: 'preparing', tool: GOOSE });
  const shown = (await one.read()).number;
  expect(await one.stop(shown)).toBe(true);
  slow.found();
  await one.until('ended', { result: { stopped: true } });
  expect(pc.terminals.size).toBe(0);
  // The refused one once more: still nothing.
  expect(await one.press(GIT, slow.launch, number)).toBe(false);
  expect(pc.terminals.size).toBe(0);
});

test('Stop while its process begins ends that process', async () => {
  const pc = computer();
  const one = station(pc);
  let begun = () => {};
  const beginning = new Promise<void>((resolve) => {
    begun = resolve;
  });
  await one.press(GOOSE, async ({ number, assertWanted }) => {
    assertWanted();
    const terminal = pc.begin(number);
    await beginning;
    return terminal;
  });
  expect(await one.stop((await one.read()).number)).toBe(true);
  expect(await one.read()).toMatchObject({ state: 'ending' });
  begun();
  await one.until('ended', { result: { stopped: true } });
  expect(pc.closed).toEqual(['terminal-1']);
});

test('Stop of nothing: a start that was sent before it comes too late', async () => {
  const pc = computer();
  const one = station(pc);
  const { number } = await one.read();
  expect(await one.stop(number)).toBe(true);
  expect(await one.press(GOOSE, undefined, number)).toBe(false);
  expect(pc.terminals.size).toBe(0);
  // A new press, for what is there now, does it.
  expect(await one.press()).toBe(true);
  await one.until('running');
});

test('another number stops nothing and is told so', async () => {
  const pc = computer();
  const one = station(pc);
  await one.press();
  await one.until('running');
  for (const number of ['one.1', 'one.3', 'two.2'])
    expect(await one.stop(number)).toBe(false);
  expect(pc.closed).toEqual([]);
  expect(await one.read()).toMatchObject({ state: 'running' });
});

test('rights are asked right before the record changes', async () => {
  const pc = computer();
  const one = station(pc);
  const { number } = await one.read();
  expect(
    await one.start(number, {
      tool: GOOSE,
      launch: async () => pc.begin(number),
      allowed: () => false,
    }),
  ).toBe(false);
  expect(await one.stop(number, () => false)).toBe(false);
  expect(await one.read()).toEqual({ state: 'none', number });
});

test('what it needs isn’t there: it says why, and nothing has begun', async () => {
  const one = station(computer());
  await one.press(GOOSE, async () => ({ reason: 'No App Installer.' }));
  await one.until('ended', {
    result: { exitCode: null, reason: 'No App Installer.' },
  });
});

test('Station can’t tell: Check again looks anew, and otherwise a person says that it’s over', async () => {
  const pc = computer();
  const one = station(pc);
  pc.ends = 'unclear';
  await one.press();
  await one.until('running');
  const { number } = await one.read();
  await one.stop(number);
  await one.until('ending', { unclear: true });
  expect(one.isActive()).toBe(true);
  expect(await one.press()).toBe(false);
  await one.checkAgain(number);
  expect(await one.read()).toMatchObject({ state: 'ending', unclear: true });
  pc.gone = true;
  await one.checkAgain(number);
  expect(await one.read()).toMatchObject({
    state: 'ended',
    result: { stopped: true },
  });
  pc.gone = false;
  await one.press();
  await one.until('running');
  await one.stop((await one.read()).number);
  await one.until('ending', { unclear: true });
  expect(await one.clear((await one.read()).number)).toBe(true);
  expect(await one.read()).toMatchObject({
    state: 'ended',
    result: { cleared: true },
  });
});

test('its shell ended by itself and something of it stays: that isn’t called over', async () => {
  const pc = computer();
  const one = station(pc);
  await one.press();
  await one.until('running');
  pc.exit(0, true);
  await one.until('ending', { unclear: true });
});

test('a service that doesn’t answer is no news', async () => {
  const pc = computer();
  const one = station(pc);
  await one.press();
  await one.until('running');
  pc.silent = true;
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(await one.read()).toMatchObject({ state: 'running' });
  pc.silent = false;
  pc.exit(0);
  await one.until('ended');
});

test('an update of Station waits for it, and nothing begins while that is on its way', async () => {
  const pc = computer();
  const one = station(pc);
  const slow = heldSearch(pc);
  await one.press(GOOSE, slow.launch);
  expect(await one.reserveRestart()).toBeNull();
  await one.stop((await one.read()).number);
  slow.found();
  await one.until('ended');
  const reserved = await one.reserveRestart();
  expect(reserved).not.toBeNull();
  expect(await one.press()).toBe(false);
  reserved?.release();
  expect(await one.press()).toBe(true);
});

test('an update of Station doesn’t wait for what nobody can tell about', async () => {
  const pc = computer();
  const one = station(pc);
  pc.ends = 'unclear';
  await one.press();
  await one.until('running');
  await one.stop((await one.read()).number);
  await one.until('ending', { unclear: true });
  expect(await one.reserveRestart()).not.toBeNull();
});

test.each([true, false])(
  'stopped, and Station restarted before that was done: it is still stopped (its process there: %s)',
  async (there) => {
    const pc = computer();
    const home = temp('station-home-');
    const before = station(pc, { home });
    await before.press();
    await before.until('running');
    // The service takes the order and never answers this Station.
    pc.service.closeInternal = () => new Promise(() => {});
    await before.stop((await before.read()).number);
    if (!there) pc.exit(null);
    pc.service.closeInternal = async () => pc.exit(null);
    const again = station(pc, { home, serverStart: 'two' });
    await again.until('ended', { result: { stopped: true } });
    expect([...pc.terminals.values()][0]?.active).toBe(false);
  },
);

test('an old exit report cannot overwrite the replacement core’s record', async () => {
  const home = temp('station-home-');
  const pc = computer();
  let finish = () => {};
  const result = new Promise<{ exitCode: number }>((resolve) => {
    finish = () => resolve({ exitCode: 4 });
  });
  const describe = vi.fn(() => result);
  const before = station(pc, { home, describe });
  await before.press();
  await before.until('running');
  pc.exit(4);
  await vi.waitFor(() => expect(describe).toHaveBeenCalledWith('terminal-1'));
  pc.service.isDisposed = true;
  const next = computer();
  const again = station(next, { home, serverStart: 'two' });
  const rebuilt = await again.read();
  expect(rebuilt).toMatchObject({ state: 'ended', number: 'two.1' });
  finish();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const saved = JSON.parse(
    readFileSync(join(home, 'installation.json'), 'utf8'),
  );
  expect(saved.record).toEqual(rebuilt);
});

test('after a restart of Station the installer is found again, under a new number', async () => {
  const pc = computer();
  const home = temp('station-home-');
  const before = station(pc, { home });
  await before.press();
  await before.until('running');
  const old = (await before.read()).number;
  const again = station(pc, { home, serverStart: 'two' });
  expect(await again.read()).toMatchObject({
    state: 'running',
    number: 'two.1',
    tool: GOOSE,
    terminalId: 'terminal-1',
  });
  expect(await again.stop(old)).toBe(false);
  expect(await again.stop('two.1')).toBe(true);
  await again.until('ended', { result: { stopped: true } });
  expect(pc.closed).toContain('terminal-1');
});

test.each([
  ['while it was prepared', false, { reason: expect.any(String) }],
  ['after its process had ended', true, { exitCode: 4 }],
])('Station restarted %s: it is over', async (_case, began, result) => {
  const pc = computer();
  const home = temp('station-home-');
  const before = station(pc, { home, followMs: 60_000 });
  const slow = heldSearch(pc);
  await before.press(GOOSE, began ? undefined : slow.launch);
  await before.until(began ? 'running' : 'preparing');
  if (began) pc.exit(4);
  const again = station(pc, { home, serverStart: 'two' });
  expect(await again.read()).toMatchObject({
    state: 'ended',
    number: 'two.1',
    result,
  });
});

test('“can’t tell” stays over a restart of Station, and ends with one of the computer', async () => {
  const pc = computer();
  const home = temp('station-home-');
  const before = station(pc, { home });
  pc.ends = 'unclear';
  await before.press();
  await before.until('running');
  await before.stop((await before.read()).number);
  await before.until('ending', { unclear: true });
  // The service has forgotten it, too.
  pc.terminals.clear();
  expect(await station(pc, { home, serverStart: 'two' }).read()).toMatchObject({
    state: 'ending',
    unclear: true,
    number: 'two.1',
  });
  const rebooted = station(pc, {
    home,
    serverStart: 'three',
    bootedAt: () => 10_000_000,
  });
  const record = await rebooted.read();
  expect(record).toMatchObject({ state: 'ended', number: 'three.1' });
  expect(record).not.toHaveProperty('unclear');
});

test('a download of Station’s own ends when it is stopped', async () => {
  const one = station(computer());
  await one.download((await one.read()).number, {
    tool: GOOSE,
    allowed: () => true,
    run: (signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ exitCode: null }));
      }),
  });
  await one.until('running', { download: true });
  expect(await one.stop((await one.read()).number)).toBe(true);
  await one.until('ended', { result: { exitCode: null, stopped: true } });
  expect(await one.read()).not.toHaveProperty('download');
  expect(await one.press()).toBe(true);
});

test('Station’s own download has the same place, can’t be stopped, and gives it back', async () => {
  const pc = computer();
  const home = temp('station-home-');
  const one = station(pc, { home });
  let end = (_result: { exitCode: number | null; reason?: string }) => {};
  const download = async (number: string) =>
    one.download(number, {
      tool: GOOSE,
      cannotStop: true,
      allowed: () => true,
      run: () =>
        new Promise((resolve) => {
          end = resolve;
        }),
    });
  const { number } = await one.read();
  expect(await download(number)).toBe(true);
  expect(await one.read()).toMatchObject({
    state: 'running',
    cannotStop: true,
  });
  expect(await one.reserveRestart()).toBeNull();
  expect(await one.press(GIT)).toBe(false);
  expect(await download(number)).toBe(false);
  expect(await one.stop((await one.read()).number)).toBe(false);
  // Another start of Station knows of no download, so it is over.
  const again = await station(pc, { home, serverStart: 'two' }).read();
  expect(again).toMatchObject({
    state: 'ended',
    result: { exitCode: null, reason: expect.stringContaining('again') },
  });
  end({ exitCode: null, reason: 'The download did not finish.' });
  await one.until('ended', {
    result: { exitCode: null, reason: 'The download did not finish.' },
  });
  expect(await one.press(GIT)).toBe(true);
  await one.until('running');
});

test('a download that fails to begin holds no place', async () => {
  const one = station(computer());
  expect(
    await one.download((await one.read()).number, {
      tool: GOOSE,
      allowed: () => true,
      run: async () => {
        throw new Error('no such installer');
      },
    }),
  ).toBe(true);
  await one.until('ended', { result: { exitCode: null } });
});

test('the file in the home holds no more than that', async () => {
  const pc = computer();
  const home = temp('station-home-');
  const one = station(pc, { home });
  await one.press();
  await one.until('running');
  expect(
    Object.keys(
      JSON.parse(readFileSync(join(home, 'installation.json'), 'utf8')),
    ),
  ).toEqual(['bootedAt', 'operation', 'record']);
});
