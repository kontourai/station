/**
 * What a person can do after an update failed and its earlier data was not
 * put back, against the REAL fixed launcher (service-launcher-harness.ts) and
 * the records it writes: an installed launcher is never replaced by an
 * update, so everything here has to work with the one that is there.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  describeKeptHomeData,
  readServiceRecovery,
  runServiceRecover,
} from '../../packages/cli/src/commands/service-recover.js';
import {
  claimHostOwner,
  readInstanceRegistry,
  removeOwnedInstance,
} from '../../packages/shared/src/instance-registry.js';
import { lookupProcessBirthFingerprint } from '../../packages/shared/src/process-identity.mjs';
import { writeServiceUpdateRequest } from '../../packages/shared/src/service-launcher-protocol.js';
import {
  keptHomeDataRoot,
  listKeptHomeData,
  pruneSettledKeptHomeData,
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

/** The launcher has given up: every restore failed, and it waits, alive. */
async function gaveUp(trial: FixtureBehavior = { trial: 'exit' }) {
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
  const env = { STATION_FIXTURE_RESTORE_FAIL: '1' };
  let launcher = launch(install, env);
  await waitFor('v1', () => fixtureLog(install).includes('1.0.0 ready'));
  writeServiceUpdateRequest(install.installRoot, '1.1.0');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await launcher.exited;
    launcher = launch(install, env);
  }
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

describe('settling a failed update', () => {
  it('puts the earlier data back, keeps the rest, and no launcher undoes it', async () => {
    const { install, launcher, hold } = await gaveUp();
    workInOlderApp(install);
    await stop(launcher);
    const { keptCopy } = settleStationHomeUpdate(hold, 'earlier');
    expect(existsSync(mine(install))).toBe(false);
    expect(readFileSync(join(keptCopy, 'config', 'mine.json'), 'utf8')).toBe(
      '"my afternoon"',
    );
    await serviceRunsAgain(install);
    expect(readState(install)?.update).toMatchObject({
      status: 'rolled-back',
      reason: 'earlier-data-chosen',
    });
    expect(existsSync(join(keptCopy, 'config', 'mine.json'))).toBe(true);
    // Once Station has run well the second copy of what is in the home goes;
    // what the person's choice replaced stays until they remove it.
    await pruneSettledKeptHomeData(install.home);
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
    const { keptCopy } = settleStationHomeUpdate(hold, 'current');
    await serviceRunsAgain(install);
    expect(readFileSync(mine(install), 'utf8')).toBe('"my afternoon"');
    expect(existsSync(join(keptCopy, 'home', 'config', 'app.json'))).toBe(true);
    expect(readState(install)?.update).toMatchObject({
      status: 'failed',
      reason: 'current-data-chosen',
    });
    expect(readStationHomeUpdateHold(install.home)).toBeNull();
    const [kept] = listKeptHomeData(install.home);
    expect(kept?.bytes).toBeGreaterThan(0);
    // The only other copy, until a Station has run well on this one.
    expect(() => removeKeptHomeData(install.home, kept?.id ?? '')).toThrow(
      'has to run for 10 minutes',
    );
    await pruneSettledKeptHomeData(install.home);
    removeKeptHomeData(install.home, kept?.id ?? '');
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

  it('settles a damaged record without losing it', async () => {
    const { install, launcher } = await gaveUp();
    await stop(launcher);
    writeFileSync(
      join(install.installRoot, 'runtime', 'service-state.json'),
      '{"protocol":1,"activeVer',
    );
    const hold = readStationHomeUpdateHold(install.home);
    expect(hold?.state).toBe('unreadable');
    if (!hold) return;
    settleStationHomeUpdate(hold, 'current');
    const [kept] = listKeptHomeData(install.home);
    expect(readdirSync(kept?.path ?? '')).toContain(
      'service-state.damaged.json',
    );
    await serviceRunsAgain(install);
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
    // Nothing is deleted until a Station has run well on the result.
    const [kept] = listKeptHomeData(install.home);
    expect(readdirSync(kept?.path ?? '').sort()).toEqual([
      'earlier',
      'record.json',
      'replaced-1',
    ]);
    await pruneSettledKeptHomeData(install.home);
    expect(listKeptHomeData(install.home)).toEqual([]);
  });
});

describe('station service recover', () => {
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
      provenAt: '2026-12-01T00:10:00.000Z',
    });
    mkdirSync(join(older, 'replaced-1'));
    const status = () =>
      describeKeptHomeData(readServiceRecovery(install.home).kept).join('\n');
    expect(status()).toContain('may be your only good copy');
    expect(status()).not.toContain('--remove-kept');
    await expect(
      runServiceRecover(
        ['--remove-kept=7c9e6679-7425-40de-944b-e07fc1f90ae7'],
        install.home,
        dependencies,
      ),
    ).rejects.toThrow('first choose which data Station uses');
    expect(existsSync(older)).toBe(true);

    await runServiceRecover(['--use=current'], install.home, dependencies);
    expect(process.exitCode).toBe(0);
    expect(calls).toEqual([`stop ${INSTANCE}`, `start ${INSTANCE}`]);
    expect(readStationHomeUpdateHold(install.home)).toBeNull();
    // Settled: the older, proven copy may go; the new one may not yet.
    expect(status().match(/--remove-kept=/g)).toHaveLength(1);
    expect(status()).toContain('has to run for 10 minutes');
  });
});
