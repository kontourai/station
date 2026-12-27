/**
 * What a person can do after an update failed and its earlier data was not
 * put back, against the REAL fixed launcher (service-launcher-harness.ts) and
 * the records it writes: an installed launcher is never replaced by an
 * update, so everything here has to work with the one that is there.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  readServiceRecovery,
  runServiceRecover,
} from '../../packages/cli/src/commands/service-recover.js';
import {
  claimHostOwner,
  readInstanceRegistry,
  removeOwnedInstance,
} from '../../packages/shared/src/instance-registry.js';
import { lookupProcessBirthFingerprint } from '../../packages/shared/src/process-identity.mjs';
import {
  serviceUpdatePaths,
  writeServiceUpdateRequest,
} from '../../packages/shared/src/service-launcher-protocol.js';
import {
  keptHomeDataRoot,
  listKeptHomeData,
  removeKeptHomeData,
  writeKeptHomeDataRecord,
} from '../../packages/shared/src/station-home-kept-data.js';
import { readStationHomeUpdateHold } from '../../packages/shared/src/station-home-update-hold.js';
import {
  readStationHomeUpdateChoices,
  settleStationHomeUpdate,
} from '../../packages/shared/src/station-home-update-settle.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  addVersion,
  bundleLauncherFixtureCli,
  type FixtureBehavior,
  fixtureLog,
  homeSchemaVersion,
  INSTANCE,
  type LauncherInstall,
  makeLauncherInstall,
  pointCurrent,
  type RunningLauncher,
  readState,
  startLauncher,
  TEST_TIMINGS,
  waitFor,
} from './fixtures/service-launcher-harness.js';

const makeTempDir = trackTempDirs();
const running: RunningLauncher[] = [];
let cli = '';

beforeAll(async () => {
  cli = await bundleLauncherFixtureCli();
}, 60_000);

async function stop(launcher: RunningLauncher): Promise<void> {
  if (
    launcher.process.exitCode === null &&
    launcher.process.signalCode === null
  )
    launcher.process.kill('SIGTERM');
  await launcher.exited;
}

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const launcher of running.splice(0)) await stop(launcher);
});

function launch(install: LauncherInstall, env = {}): RunningLauncher {
  const launcher = startLauncher(install, env);
  running.push(launcher);
  return launcher;
}

const settleModule = pathToFileURL(
  resolve(
    import.meta.dirname,
    '../../packages/shared/src/station-home-update-settle.ts',
  ),
).href;

/** 1.0.0 installed as a service, and 1.1.0 beside it. */
function updateInstall(trial: FixtureBehavior): LauncherInstall {
  const install = makeLauncherInstall(
    realpathSync(makeTempDir('station-update-recovery-')),
  );
  mkdirSync(join(install.home, 'service'), { recursive: true });
  writeFileSync(
    join(install.home, 'service', `${INSTANCE}.json`),
    JSON.stringify({
      platform: process.platform,
      instanceId: INSTANCE,
      kind: 'archive',
      baseDir: install.home,
      installRoot: install.installRoot,
    }),
  );
  addVersion(install, cli, '1.0.0');
  addVersion(install, cli, '1.1.0', trial);
  pointCurrent(install, '1.0.0');
  return install;
}

/** An update is requested whose trial fails; each launcher exit is restarted. */
async function updating(
  env: Record<string, string>,
  trial: FixtureBehavior = { trial: 'exit' },
) {
  const install = updateInstall(trial);
  let launcher = launch(install, env);
  await waitFor('v1', () => fixtureLog(install).includes('1.0.0 ready'));
  writeServiceUpdateRequest(install.installRoot, '1.1.0');
  // As a service manager does, until the update is finished or given up.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const ended = await Promise.race([
      launcher.exited,
      waitFor(
        'the update',
        () => {
          const status = readState(install)?.update?.status;
          return status !== undefined && status !== 'pending';
        },
        60_000,
      ).then(() => null),
    ]);
    if (!ended) break;
    launcher = launch(install, env);
  }
  return { install, launcher };
}

/** The launcher has given up: every restore failed, and it waits, alive. */
async function gaveUp(trial?: FixtureBehavior) {
  const { install, launcher } = await updating(
    { STATION_FIXTURE_RESTORE_FAIL: '1' },
    trial,
  );
  await waitFor(
    'needs-operator',
    () => readState(install)?.update?.status === 'needs-operator',
  );
  const hold = readStationHomeUpdateHold(install.home);
  if (!hold) throw new Error('the home is not held');
  return { install, launcher, hold };
}

const mine = (install: LauncherInstall) =>
  join(install.home, 'config', 'mine.json');
/** Someone opened the home with an app from before this check existed. */
const workInOlderApp = (install: LauncherInstall) =>
  writeFileSync(mine(install), '"my afternoon"');

async function serviceRunsAgain(install: LauncherInstall) {
  const launcher = launch(install);
  await waitFor(
    'v1 serving again',
    () => fixtureLog(install).at(-1) === '1.0.0 ready',
    30_000,
    launcher.output,
  );
}

/** Settles it; the copy that was not chosen has to be kept. */
function settleAndKeep(
  ...args: Parameters<typeof settleStationHomeUpdate>
): string {
  const { keptCopy } = settleStationHomeUpdate(...args);
  if (keptCopy === null) throw new Error('nothing was kept');
  return keptCopy;
}

describe('settling a failed update', () => {
  it('puts the earlier data back, keeps the rest, and no launcher undoes it', async () => {
    const { install, launcher, hold } = await gaveUp();
    workInOlderApp(install);
    await stop(launcher);
    const keptCopy = settleAndKeep(hold, 'earlier');
    expect(existsSync(mine(install))).toBe(false);
    expect(readFileSync(join(keptCopy, 'config', 'mine.json'), 'utf8')).toBe(
      '"my afternoon"',
    );
    await serviceRunsAgain(install);
    expect(readState(install)?.update).toMatchObject({
      status: 'rolled-back',
      reason: 'earlier-data-chosen',
      restored: 'yes',
    });
    expect(existsSync(join(keptCopy, 'config', 'mine.json'))).toBe(true);
    // The earlier copy is all in the home again; the other is kept for good.
    const [kept] = listKeptHomeData(install.home);
    expect(readdirSync(kept?.path ?? '').sort()).toEqual([
      'record.json',
      'replaced-1',
    ]);
  });

  it('uses the current data, and no launcher restores over it or deletes the earlier copy', async () => {
    const { install, launcher, hold } = await gaveUp();
    workInOlderApp(install);
    await stop(launcher);
    const keptCopy = settleAndKeep(hold, 'current');
    await serviceRunsAgain(install);
    expect(readFileSync(mine(install), 'utf8')).toBe('"my afternoon"');
    expect(existsSync(join(keptCopy, 'home', 'config', 'app.json'))).toBe(true);
    expect(readState(install)?.update).toMatchObject({
      status: 'failed',
      reason: 'current-data-chosen',
      restored: 'no',
    });
    expect(readStationHomeUpdateHold(install.home)).toBeNull();
    const [kept] = listKeptHomeData(install.home);
    expect(kept?.bytes).toBeGreaterThan(0);
    if (kept) removeKeptHomeData(kept);
    expect(listKeptHomeData(install.home)).toEqual([]);
  });

  it('acts only once, and never while the launcher runs or restarts', async () => {
    const { install, launcher, hold } = await gaveUp();
    workInOlderApp(install);
    const busy = expect.objectContaining({
      code: 'STATION_UPDATE_LAUNCHER_BUSY',
    });
    expect(() => settleStationHomeUpdate(hold, 'earlier')).toThrow(busy);
    expect(existsSync(mine(install))).toBe(true);
    // Killed rather than stopped, its lock is stale and may be taken; a
    // launcher that starts afterwards finds the update settled.
    launcher.process.kill('SIGKILL');
    await launcher.exited;
    settleStationHomeUpdate(hold, 'current');
    expect(() => settleStationHomeUpdate(hold, 'earlier')).toThrow(
      expect.objectContaining({
        code: 'STATION_HOME_UPDATE_ALREADY_SETTLED',
      }),
    );
    await serviceRunsAgain(install);
    expect(existsSync(mine(install))).toBe(true);
  });

  it('settles a damaged record without losing it, or any backup', async () => {
    const { install, launcher, hold: named } = await gaveUp();
    await stop(launcher);
    // A second backup: the record cannot say which one the update made.
    cpSync(
      named.backupDir,
      join(named.backupDir, '..', '7c9e6679-7425-40de-944b-e07fc1f90ae7'),
      { recursive: true },
    );
    writeFileSync(
      join(install.installRoot, 'runtime', 'service-state.json'),
      '{"protocol":1,"activeVer',
    );
    const hold = readStationHomeUpdateHold(install.home);
    expect(hold?.state).toBe('unreadable');
    if (!hold) return;
    settleStationHomeUpdate(hold, 'current');
    const kept = listKeptHomeData(install.home);
    const names = kept.map(({ copies }) => copies.map(({ name }) => name));
    expect(names).toHaveLength(2);
    expect(names).toContainEqual(['earlier']);
    expect(names).toContainEqual(['earlier', 'service-state.damaged.json']);
    await serviceRunsAgain(install);
    expect(listKeptHomeData(install.home)).toHaveLength(2);
  });

  it('offers only what can work', async () => {
    const { install, hold } = await gaveUp({
      trial: 'exit',
      homeSchemaVersion: 99,
    });
    expect(readStationHomeUpdateChoices(hold, 'service').problems).toEqual({
      current: 'current-too-new',
    });
    // A restore by an installed launcher that stopped partway.
    writeFileSync(join(install.home, '.station-home-schema.json'), '');
    expect(readStationHomeUpdateChoices(hold, 'this-station').problems).toEqual(
      { current: 'current-incomplete' },
    );
    writeFileSync(join(hold.backupDir, 'station-home-backup.json'), '{');
    expect(
      readStationHomeUpdateChoices(hold, 'this-station').problems.earlier,
    ).toBe('earlier-unreadable');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'changes nothing when the chosen earlier copy cannot be read',
    async () => {
      const { install, launcher, hold } = await gaveUp();
      workInOlderApp(install);
      await stop(launcher);
      const file = join(hold.backupDir, 'home', 'config', 'app.json');
      chmodSync(file, 0o000);
      try {
        expect(() => settleStationHomeUpdate(hold, 'earlier')).toThrow();
      } finally {
        chmodSync(file, 0o600);
      }
      expect(existsSync(mine(install))).toBe(true);
      expect(readStationHomeUpdateHold(install.home)).not.toBeNull();
    },
  );
});

describe('a home that takes long to restore', () => {
  it.each([
    ['is not cut off while it progresses', 'progress', 'rolled-back'],
    ['is ended when it makes no progress', 'quiet', 'needs-operator'],
  ])('%s', async (_, slow, status) => {
    const { install } = await updating({
      STATION_FIXTURE_RESTORE_SLOW: `${slow}:2500`,
      STATION_LAUNCHER_TEST_TIMINGS: JSON.stringify({
        ...TEST_TIMINGS,
        homeSnapshotTimeoutMs: 1_000,
      }),
    });
    await waitFor(
      'the outcome',
      () => readState(install)?.update?.status !== 'pending',
      60_000,
    );
    expect(readState(install)?.update?.status).toBe(status);
  });
});

describe('a choice that a power cut stops halfway', () => {
  it('leaves nothing for a launcher to act on, and can be finished', async () => {
    const { install, launcher, hold } = await gaveUp();
    workInOlderApp(install);
    await stop(launcher);
    // Ends the way a power cut does, between two of the moves.
    const cut = spawnSync(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        '--input-type=module',
        '--eval',
        `import fs from 'node:fs';
         import { syncBuiltinESMExports } from 'node:module';
         const rename = fs.renameSync;
         let moved = 0;
         fs.renameSync = (from, to) => {
           if (String(to).includes('replaced-1') && (moved += 1) === 2)
             process.kill(process.pid, 'SIGKILL');
           return rename(from, to);
         };
         syncBuiltinESMExports();
         const { settleStationHomeUpdate } = await import(${JSON.stringify(settleModule)});
         settleStationHomeUpdate(${JSON.stringify(hold)}, 'earlier');`,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(cut.signal, cut.stderr).toBe('SIGKILL');
    const [kept] = listKeptHomeData(install.home);
    expect(kept?.inUse).toBe(true);

    const restores = () =>
      fixtureLog(install).filter((line) => line.endsWith('update-home restore'))
        .length;
    const before = restores();
    const next = launch(install);
    expect((await next.exited).code).toBe(1);
    expect(next.output()).toContain('is invalid or unsupported');
    expect(restores()).toBe(before);
    // Still held, and either choice still has everything.
    expect(readStationHomeUpdateHold(install.home)).toMatchObject({
      updateId: hold.updateId,
      state: 'needs-operator',
    });
    settleStationHomeUpdate(hold, 'current');
    expect(readFileSync(mine(install), 'utf8')).toBe('"my afternoon"');
    await serviceRunsAgain(install);
  });
});

describe('a choice cut off before its last step', () => {
  /** As a stop right before the record is closed leaves it. */
  async function cutOff() {
    const { install, launcher, hold } = await gaveUp();
    workInOlderApp(install);
    await stop(launcher);
    const { state: path } = serviceUpdatePaths(install.installRoot);
    const { update } = JSON.parse(readFileSync(path, 'utf8'));
    settleStationHomeUpdate(hold, 'current');
    writeFileSync(
      path,
      JSON.stringify({
        protocol: 0,
        settling: 'current',
        activeVersion: '1.0.0',
        update,
      }),
    );
    expect(readStationHomeUpdateHold(install.home)?.state).toBe('settling');
    const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const calls: string[] = [];
    const recover = (...args: string[]) =>
      runServiceRecover(args, install.home, {
        stopService: async () => void calls.push('stop'),
        startService: async () => void calls.push('start'),
      });
    const output = () => said.mock.calls.flat().join('\n');
    const earlier = join(
      keptHomeDataRoot(install.home),
      hold.updateId,
      'earlier',
    );
    return { install, recover, calls, output, earlier };
  }

  it('is finished by service recover, and the service starts', async () => {
    const { install, recover, calls, output } = await cutOff();
    await recover();
    expect(output()).toContain('Finished what you chose before');
    expect(calls).toEqual(['start']);
    expect(process.exitCode).toBeUndefined();
    expect(readState(install)?.update).toMatchObject({
      status: 'failed',
      reason: 'current-data-chosen',
      restored: 'no',
    });
    await serviceRunsAgain(install);
    expect(readFileSync(mine(install), 'utf8')).toBe('"my afternoon"');
  });

  it('says so when the other data is asked for afterwards', async () => {
    const { install, recover } = await cutOff();
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await recover('--use=earlier');
    expect(process.exitCode).toBe(1);
    expect(said.mock.calls.flat().join()).toContain('was not applied');
    expect(existsSync(mine(install))).toBe(true);
  });

  it.each(['damaged', 'gone'])(
    'is left to a person when the earlier copy is %s',
    async (what) => {
      const { install, recover, calls, output, earlier } = await cutOff();
      if (what === 'gone') rmSync(earlier, { recursive: true });
      else writeFileSync(join(earlier, 'home', 'config', 'app.json'), 'x');
      const { state: path } = serviceUpdatePaths(install.installRoot);
      const record = readFileSync(path, 'utf8');
      await recover();
      expect(process.exitCode).toBe(1);
      expect(output()).toContain('it is damaged or gone');
      expect(output()).toContain('--use=current');
      expect(output()).not.toContain('--use=earlier');
      expect(readFileSync(path, 'utf8')).toBe(record);
      expect(readStationHomeUpdateHold(install.home)).not.toBeNull();
      await expect(recover('--use=earlier')).rejects.toThrow('cannot be read');
      expect(calls).toEqual([]);
      await recover('--use=current');
      expect(calls).toEqual(['stop', 'start']);
      await serviceRunsAgain(install);
      expect(readFileSync(mine(install), 'utf8')).toBe('"my afternoon"');
    },
  );
});

describe('a launcher that starts again while its update is unfinished', () => {
  const sidecar = 'desktop-sidecar-1';
  const openApp = (install: LauncherInstall) =>
    claimHostOwner(sidecar, {
      home: install.home,
      type: 'sidecar',
      ownerPids: [process.pid],
      publish: () => ({
        port: 1,
        type: 'sidecar',
        pid: process.pid,
        birth: lookupProcessBirthFingerprint(process.pid) ?? undefined,
      }),
    });

  it('holds the home while it waits for a decision', async () => {
    const { install, launcher } = await gaveUp();
    expect(openApp(install)).toMatchObject({
      won: false,
      reason: 'host-owned',
    });
    expect(readInstanceRegistry(install.home).instances[INSTANCE]?.pid).toBe(
      launcher.process.pid,
    );
  });

  it('restores nothing while an app has the home, and finishes once it is closed', async () => {
    const { install, launcher } = await gaveUp();
    await stop(launcher);
    // An app from before the check opens the home with no launcher running.
    expect(openApp(install).won).toBe(true);
    const restores = () =>
      fixtureLog(install).filter((line) => line.endsWith('update-home restore'))
        .length;
    const before = restores();
    const next = launch(install, {
      STATION_LAUNCHER_TEST_TIMINGS: JSON.stringify({
        ...TEST_TIMINGS,
        homeInUseRetryMs: 200,
      }),
    });
    await waitFor(
      'the launcher waiting',
      () => next.output().includes('is in use; waiting'),
      30_000,
      next.output,
    );
    expect(restores()).toBe(before);
    removeOwnedInstance(sidecar, {
      home: install.home,
      pid: process.pid,
      ownTypes: ['sidecar'],
    });
    await waitFor(
      'v1 serving again',
      () => fixtureLog(install).at(-1) === '1.0.0 ready',
      30_000,
      next.output,
    );
    const [kept] = listKeptHomeData(install.home);
    expect(readdirSync(kept?.path ?? '').sort()).toEqual([
      'record.json',
      'replaced-1',
    ]);
  });
});

describe('station service recover', () => {
  it('lists a backup that stayed with the install in service status', async () => {
    const { install } = await gaveUp();
    const aside = join(
      install.installRoot,
      'runtime',
      'kept-update-backups',
      'id',
    );
    mkdirSync(aside, { recursive: true });
    writeFileSync(join(aside, 'x'), '12345');
    const kept = readServiceRecovery(install.home, install.installRoot).kept;
    expect(kept.join('\n')).toContain(`5 bytes in ${aside}`);
  });

  it('ends an update that still runs only when told to go back, and Station serves the earlier data', async () => {
    const install = updateInstall({ trial: 'hang', homeSchemaVersion: 99 });
    const env = {
      STATION_LAUNCHER_TEST_TIMINGS: JSON.stringify({
        ...TEST_TIMINGS,
        preparedTimeoutMs: 60_000,
      }),
    };
    let launcher = launch(install, env);
    await waitFor('v1', () => fixtureLog(install).includes('1.0.0 ready'));
    const schemaBefore = homeSchemaVersion(install);
    writeServiceUpdateRequest(install.installRoot, '1.1.0');
    await waitFor(
      'the trial',
      () => fixtureLog(install).includes('1.1.0 trial-hang'),
      30_000,
    );
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line) => {
      lines.push(String(line));
    });
    const calls: string[] = [];
    const dependencies = {
      stopService: async () => {
        calls.push('stop');
        await stop(launcher);
      },
      startService: async () => {
        calls.push('start');
        launcher = launch(install, env);
      },
    };
    for (const other of [[], ['--use=current']]) {
      await runServiceRecover(other, install.home, dependencies);
      expect(process.exitCode).toBe(1);
    }
    expect(calls).toEqual([]);
    expect(lines.join('\n')).toContain('--use=earlier');
    await runServiceRecover(['--use=earlier'], install.home, dependencies);
    expect(process.exitCode).toBe(0);
    expect(calls).toEqual(['stop', 'start']);
    await waitFor(
      'v1 again',
      () =>
        fixtureLog(install).filter((line) => line === '1.0.0 ready').length ===
        2,
      30_000,
    );
    expect(homeSchemaVersion(install)).toBe(schemaBefore);
    expect(readState(install)).toMatchObject({
      activeVersion: '1.0.0',
      update: { status: 'rolled-back', reason: 'earlier-data-chosen' },
    });
  });

  it('shows both copies and changes nothing until told which to use', async () => {
    const { install, launcher } = await gaveUp();
    workInOlderApp(install);
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line) => {
      lines.push(String(line));
    });
    const calls: string[] = [];
    const dependencies = {
      stopService: async (instance: string) => {
        calls.push(`stop ${instance}`);
        await stop(launcher);
      },
      startService: async (instance: string) => {
        calls.push(`start ${instance}`);
      },
    };
    await runServiceRecover([], install.home, dependencies);
    expect(process.exitCode).toBe(1);
    expect(calls).toEqual([]);
    expect(lines.join('\n')).toContain('--use=earlier');
    expect(lines.join('\n')).toContain('--use=current');
    expect(existsSync(mine(install))).toBe(true);

    // Status offers no removal while a decision is open, whatever was kept
    // from an earlier update, and the command refuses one.
    const older = join(
      keptHomeDataRoot(install.home),
      '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    );
    writeKeptHomeDataRecord(older, {
      schemaVersion: 'station.kept-home-data/v1',
      phase: 'replaced',
      fingerprint: '',
      newerData: false,
      replaced: 'replaced-1',
      earlierDataFrom: '',
      startedAt: '2026-12-01T00:00:00.000Z',
    });
    mkdirSync(join(older, 'replaced-1'));
    writeFileSync(join(older, 'replaced-1', 'old.json'), '"old"');
    const status = () => readServiceRecovery(install.home).kept.join('\n');
    const removeOlder = ['--remove-kept=7c9e6679-7425-40de-944b-e07fc1f90ae7'];
    expect(status()).toContain('may be your only good copy');
    expect(status()).not.toContain('--remove-kept');
    await expect(
      runServiceRecover(
        [...removeOlder, '--confirm'],
        install.home,
        dependencies,
      ),
    ).rejects.toThrow('First choose which data Station uses');
    expect(existsSync(older)).toBe(true);

    // The wrong service was named: another Station may be meant.
    await expect(
      runServiceRecover(['--use=current'], install.home, {
        ...dependencies,
        instance: 'other',
      }),
    ).rejects.toThrow(`belongs to the service ${INSTANCE}, not to other`);
    expect(calls).toEqual([]);

    await runServiceRecover(['--use=current'], install.home, {
      ...dependencies,
      instance: INSTANCE,
    });
    expect(process.exitCode).toBe(0);
    expect(calls).toEqual([`stop ${INSTANCE}`, `start ${INSTANCE}`]);
    expect(readStationHomeUpdateHold(install.home)).toBeNull();
    expect(status().match(/--remove-kept=/g)).toHaveLength(2);

    // It first shows what would go and what stays, and deletes on --confirm.
    lines.length = 0;
    await runServiceRecover(removeOlder, install.home, dependencies);
    expect(process.exitCode).toBe(1);
    expect(lines.join('\n')).toMatch(
      /cannot be undone:\n- the data the restore replaced, from .+ \(5 bytes\)\nStation keeps using its current data, last changed .+ \(.+\)\./,
    );
    expect(existsSync(older)).toBe(true);
    process.exitCode = undefined;
    await runServiceRecover(
      [...removeOlder, '--confirm'],
      install.home,
      dependencies,
    );
    expect(process.exitCode).toBeUndefined();
    expect(existsSync(older)).toBe(false);
    expect(status().match(/--remove-kept=/g)).toHaveLength(1);
  });
});
