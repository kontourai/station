import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { freeTestPort } from '../../../../src-server/__test-utils__/no-running-station.js';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.ts';
import { supervisorRunDir } from '../protocol.ts';
import {
  lastFailedStart,
  readStartRecord,
  recordFailedStart,
} from '../start-record.ts';
import {
  FAKE_CORE,
  SUPERVISOR_MAIN,
  startLoad,
  startSupervisor,
  trackHome,
  writeCoreVariant,
} from './harness.ts';

const makeTempDir = trackTempDirs();

describe('supervisor crash restart (real processes)', () => {
  it('restarts a killed generation after the backoff while connections queue', async () => {
    const home = makeTempDir('sup-crash-');
    // A long enough backoff that the load client certainly connects during the gap.
    const supervisor = await startSupervisor({
      home,
      args: ['--restart-backoff-ms', '750'],
    });
    const before = await supervisor.status();
    const pid = before.active?.pid;
    expect(pid).toBeTypeOf('number');
    const load = startLoad(supervisor.port);
    try {
      await vi.waitFor(() => expect(load.stats.ok).toBeGreaterThan(20));
      const connectionsBefore = load.stats.connections;
      process.kill(pid as number, 'SIGKILL');

      await vi.waitFor(
        async () => {
          const status = await supervisor.status();
          expect(status.state).toBe('serving');
          expect(status.active?.generation).toBe(2);
        },
        { timeout: 20_000, interval: 50 },
      );
      const after = await supervisor.status();
      expect(after.restarts).toEqual({
        consecutiveFailures: 1,
        lastBackoffMs: 750,
      });
      // The load client needs its turn too; the default is one second.
      await vi.waitFor(
        () => expect(load.stats.bootIds.at(-1)).toBe(after.active?.bootId),
        { timeout: 20_000 },
      );

      const stats = await load.stop();
      // SIGKILL resets the connections the dead generation had accepted; those
      // are not refusals. Every connection opened after it died queued.
      expect(stats.errors.ECONNREFUSED).toBeUndefined();
      expect(
        Object.keys(stats.errors).filter((code) => code !== 'ECONNRESET'),
      ).toEqual([]);
      expect(stats.errors.ECONNRESET ?? 0).toBeLessThanOrEqual(8);
      expect(stats.connections).toBeGreaterThan(connectionsBefore);
      // Checked after the client's view: the held listener is the reason.
      expect(after.listeners).toEqual([{ name: 'api', port: supervisor.port }]);
      expect(stats.bootIds).toEqual([
        before.active?.bootId,
        after.active?.bootId,
      ]);
      expect(supervisor.output()).toContain('restarting in 750ms (failure 1)');
    } finally {
      await load.stop();
    }
  }, 60_000);

  it.each(['STATION_MANAGED_POLICY_INVALID', 'STATION_HOME_RESET_REQUIRED'])(
    'stops after one %s startup refusal and retains its diagnostic',
    async (marker) => {
      const entry = join(makeTempDir('sup-refused-entry-'), 'core.mjs');
      writeFileSync(
        entry,
        `console.error('${marker}: repair required'); process.exit(78);`,
      );
      const supervisor = await startSupervisor({
        home: makeTempDir('sup-refused-'),
        entry,
        args: ['--restart-backoff-ms', '20', '--restart-max-failures', '3'],
        waitForServing: false,
      });
      expect(await supervisor.exited).toEqual({ code: 1, signal: null });
      const output = supervisor.output();
      expect(output).toContain(`${marker}: repair required`);
      expect(output.match(/generation \d+ started/g)).toHaveLength(1);
      expect(output).toContain('refused startup; not retrying');
      expect(output).not.toContain('restarting in');
      expect(existsSync(supervisor.endpoint.tokenPath)).toBe(false);
    },
    60_000,
  );

  it('gives a first boot the boot park deadline, not the handoff one', async () => {
    const home = makeTempDir('sup-slow-park-');
    const entry = writeCoreVariant(makeTempDir('sup-entry-'), 'slow-park', {
      FAKE_CORE_PARK_DELAY_MS: '1500',
    });
    const supervisor = await startSupervisor({
      home,
      entry,
      args: ['--park-timeout-ms', '500', '--boot-park-timeout-ms', '20000'],
    });
    const status = await supervisor.status();
    expect(status.active?.generation, supervisor.output()).toBe(1);
    expect(status.restarts.consecutiveFailures).toBe(0);
    expect(supervisor.output()).not.toContain('park deadline');
  }, 60_000);

  it('names a missed park deadline and gives up on a core that never parks', async () => {
    const home = makeTempDir('sup-never-park-');
    const entry = writeCoreVariant(makeTempDir('sup-entry-'), 'never-park', {
      FAKE_CORE_NEVER_PARK: '1',
    });
    // A 1ms window never holds three failures: only the run of failures with
    // nothing serving between them can give up.
    const supervisor = await startSupervisor({
      home,
      entry,
      args: [
        '--boot-park-timeout-ms',
        '300',
        '--restart-backoff-ms',
        '20',
        '--restart-max-failures',
        '3',
        '--restart-window-ms',
        '1',
      ],
      waitForServing: false,
    });
    const exit = await supervisor.exited;
    const output = supervisor.output();
    expect(exit, output).toEqual({ code: 1, signal: null });
    expect(output).toContain(
      'generation 1 did not park within 300ms (park deadline); ending it',
    );
    expect(output).toContain('restarting in 20ms (failure 1)');
    expect(output).toContain('giving up after 3 failures');
  }, 60_000);

  // Real processes, in the shape of a start with many Tasks: the server
  // listens and answers long before it is ready.
  it('lets a slow start through while it counts, far past the limit for one step', async () => {
    const home = makeTempDir('sup-counts-');
    const entry = writeCoreVariant(makeTempDir('sup-entry-'), 'counting', {
      FAKE_CORE_BOOT_COUNT: '40',
    });
    const runDir = supervisorRunDir(home);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    recordFailedStart(runDir, 'test', { reason: 'exited' }, Date.now());
    const supervisor = await startSupervisor({
      home,
      entry,
      args: ['--readiness-timeout-ms', '1500'],
    });
    const status = await supervisor.status();
    expect(status.active?.generation, supervisor.output()).toBe(1);
    expect(status.restarts.consecutiveFailures).toBe(0);
    // It took more than twice the limit, and what failed before is forgotten.
    expect(readStartRecord(runDir, 'test')).toBeUndefined();
  }, 60_000);

  it('ends a start that stands still, names its step, and still knows it after a restart', async () => {
    const home = makeTempDir('sup-stands-');
    const dir = makeTempDir('sup-entry-');
    const stands = writeCoreVariant(dir, 'standing', {
      FAKE_CORE_BOOT_COUNT: '40',
      FAKE_CORE_BOOT_STANDS_AT: '3',
    });
    const runDir = supervisorRunDir(home);
    const start = (entry: string, waitForServing: boolean) =>
      startSupervisor({
        home,
        entry,
        args: [
          '--readiness-timeout-ms',
          '1000',
          '--restart-backoff-ms',
          '20',
          '--restart-max-failures',
          '2',
        ],
        waitForServing,
      });
    const says = (failures: number) =>
      `Station failed to start ${failures} times in a row: the last start stood still at “tasks” (3 of 40).`;

    const first = await start(stands, false);
    expect(await first.exited, first.output()).toMatchObject({ code: 1 });
    expect(first.output()).toContain('stood still at tasks, 3 of 40');
    expect(readStartRecord(runDir, 'test')).toMatchObject({
      failures: 2,
      reason: 'stood-still',
      step: 'tasks',
      says: says(2),
    });

    // A container or a service starts it again: a new supervisor goes on
    // counting where the last one ended.
    const second = await start(stands, false);
    expect(await second.exited, second.output()).toMatchObject({ code: 1 });
    expect(lastFailedStart(home)).toMatchObject({ failures: 4, says: says(4) });

    const good = await start(FAKE_CORE, true);
    expect((await good.status()).state).toBe('serving');
    expect(lastFailedStart(home)).toBeUndefined();
  }, 60_000);

  it('tells whoever started it that the start moves on, also in one try with more time, and then no more', async () => {
    const home = makeTempDir('sup-tells-');
    const entry = writeCoreVariant(makeTempDir('sup-entry-'), 'tells', {
      FAKE_CORE_BOOT_COUNT: '40',
      FAKE_CORE_BOOT_STANDS_AT: '3',
    });
    trackHome(home);
    const heard: unknown[] = [];
    let output = '';
    const child = spawn(
      process.execPath,
      [
        SUPERVISOR_MAIN,
        ...['--entry', entry, '--home', home, '--instance', 'test'],
        ...['--exit-with-parent', '--readiness-timeout-ms', '800'],
        ...['--restart-backoff-ms', '20'],
      ],
      {
        env: { ...process.env, FAKE_CORE_PORT: String(await freeTestPort()) },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      },
    );
    child.on('message', (message) => heard.push(message));
    for (const stream of [child.stdout, child.stderr])
      stream?.on('data', (chunk) => {
        output += chunk;
      });
    try {
      // It never gives up, so it starts over and over.
      await vi.waitFor(() => expect(output).toContain('3 times in a row'), {
        timeout: 30_000,
      });
    } finally {
      child.kill('SIGKILL');
      await once(child, 'exit');
    }
    // One step with its counts 1 to 3 from the first start. The second names
    // its longer times, to load and to be ready, and moves as far. The third
    // is not told, so an update that never starts goes back.
    const moves = [1, 2, 3].map((done) => ({
      type: 'start.progress',
      at: { step: 'tasks', done, total: 40 },
    }));
    expect(heard).toEqual([
      ...moves,
      { type: 'start.progress', limitMs: 240_000 },
      { type: 'start.progress', limitMs: 1_600 },
      ...moves,
    ]);
  }, 60_000);

  it('the failed starts of another version are not this one’s', async () => {
    const home = makeTempDir('sup-versions-');
    const dir = makeTempDir('sup-entry-');
    const runDir = supervisorRunDir(home);
    const start = (name: string) =>
      startSupervisor({
        home,
        entry: writeCoreVariant(dir, name, { FAKE_CORE_EXIT_ON_BOOT: '1' }),
        args: ['--restart-backoff-ms', '20', '--restart-max-failures', '2'],
        waitForServing: false,
      });
    await (await start('new')).exited;
    await (await start('new')).exited;
    expect(readStartRecord(runDir, 'test')?.failures).toBe(4);
    // An update that didn't start put the old one back.
    await (await start('old')).exited;
    expect(readStartRecord(runDir, 'test')?.failures).toBe(2);
  }, 60_000);

  it('gives up and exits nonzero after repeated failures', async () => {
    const home = makeTempDir('sup-giveup-');
    const entry = writeCoreVariant(makeTempDir('sup-entry-'), 'crashing', {
      FAKE_CORE_EXIT_ON_BOOT: '1',
    });
    const supervisor = await startSupervisor({
      home,
      entry,
      args: ['--restart-backoff-ms', '20', '--restart-max-failures', '3'],
      waitForServing: false,
    });
    const exit = await supervisor.exited;
    expect(exit, supervisor.output()).toEqual({ code: 1, signal: null });
    expect(supervisor.output()).toContain('giving up after 3 failures');
    expect(existsSync(supervisor.endpoint.tokenPath)).toBe(false);
    expect(existsSync(supervisor.endpoint.path)).toBe(false);
  }, 60_000);
});
