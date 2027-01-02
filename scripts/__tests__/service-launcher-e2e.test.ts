import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type StageProgressReport,
  stageServiceUpdate,
  writeServiceUpdateRequest,
} from '../../packages/cli/src/commands/service-launcher-link.js';
import { upsertInstance } from '../../packages/shared/src/instance-registry.js';
import { readServiceUpdateProgress } from '../../packages/shared/src/service-launcher-protocol.js';
import { ensureStationHomeSchemaSync } from '../../packages/shared/src/station-home-schema.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  buildPrebuiltArchive,
  renameGuardedNode,
  signArchiveManifest,
} from './fixtures/prebuilt-archive.js';
import {
  bundleLauncherFixtureCli,
  fixtureLog,
  homeSchemaVersion,
  INSTANCE,
  type LauncherInstall,
  type RunningLauncher,
  readState,
  startLauncher,
  waitFor,
} from './fixtures/service-launcher-harness.js';

const installScript = resolve(import.meta.dirname, '../../install.sh');
const RELEASE_KEY_ID = 'station-portable-release-2026-09';
const makeTempDir = trackTempDirs();
let cli = '';
const running: RunningLauncher[] = [];

beforeAll(async () => {
  cli = await bundleLauncherFixtureCli();
}, 60_000);

afterEach(async () => {
  for (const launcher of running.splice(0)) {
    if (
      launcher.process.exitCode === null &&
      launcher.process.signalCode === null
    ) {
      launcher.process.kill('SIGTERM');
      await launcher.exited;
    }
  }
});

/**
 * Two real archives in the builder's layout, installed and updated the way a
 * host would: install.sh installs N from a signed manifest; the service's
 * launcher runs N; the rolling manifest then names N+1; a request makes N's
 * supervisor stage N+1 with N's own install.sh (stage-only), and the launcher
 * trials it. N+1 migrates the home schema (2 -> 3) on boot.
 */
async function twoArchiveInstall(
  nextTrial: 'prepare' | 'exit',
  // N+1's home schema. The fixture CLI's own store code knows only the
  // current schema, so an N+1 that migrated cannot back the home up for a
  // further update; a test that updates twice keeps it unmigrated.
  nextHomeSchema: number | null = 3,
  // The launcher that `service install` put there, when not N's own.
  installedLauncher?: string,
) {
  const root = makeTempDir('station-launcher-e2e-');
  const home = join(root, 'home');
  const stationRoot = join(home, '.station');
  const installRoot = join(stationRoot, 'installs', 'stable');
  const stationHome = join(stationRoot, 'instances', 'stable');
  mkdirSync(home, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const publicKeyPath = join(root, 'test-public.pem');
  writeFileSync(
    publicKeyPath,
    publicKey.export({ format: 'pem', type: 'spki' }),
  );
  const guard = join(root, 'rename-guard');
  mkdirSync(guard);
  writeFileSync(join(guard, 'node'), renameGuardedNode(), { mode: 0o755 });

  const current = buildPrebuiltArchive(root, '1.0.0', {
    cli,
    extraFiles: { 'fixture.json': JSON.stringify({ stage: 'real' }) },
  });
  const next = buildPrebuiltArchive(root, '1.1.0', {
    cli,
    extraFiles: {
      'fixture.json': JSON.stringify({
        trial: nextTrial,
        ...(nextHomeSchema === null
          ? {}
          : { homeSchemaVersion: nextHomeSchema }),
        // Once it is the active version it stages with its own install.sh,
        // as N does.
        stage: 'real',
      }),
    },
  });
  const rolling = 'rolling-manifest.json';
  const manifestPath = signArchiveManifest(
    root,
    current,
    privateKey,
    RELEASE_KEY_ID,
    { name: rolling },
  );
  const { STATION_CHANNEL: _channel, ...inherited } = process.env;
  const env = {
    ...inherited,
    PATH: `${guard}:${process.env.PATH ?? ''}`,
    HOME: home,
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
    STATION_ROOT: stationRoot,
    STATION_HOME: stationHome,
    STATION_INSTALL_ROOT: installRoot,
    STATION_BIN_DIR: join(home, '.local', 'bin'),
    STATION_VERSION: '',
    STATION_INSTALL_ALLOW_ROLLBACK: '',
    STATION_INSTALL_PUBLIC_MANIFEST_URL: pathToFileURL(manifestPath).href,
    STATION_INSTALL_MANIFEST_PUBLIC_KEY_URL: pathToFileURL(publicKeyPath).href,
    STATION_INSTALL_ALLOW_INSECURE_TEST_URLS: '1',
    STATION_INSTALL_SERVER_PORT: '',
    STATION_INSTALL_UI_PORT: '',
    STATION_SERVER_PORT: '',
    STATION_UI_PORT: '',
  };
  const installed = spawnSync('sh', [installScript], {
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
    env: { ...env, STATION_INSTALL_NO_START: '1' },
  });
  expect(installed.status, installed.stderr).toBe(0);

  // What `station service install` leaves: the service's registry entry and
  // the fixed launcher copied out of the active version.
  ensureStationHomeSchemaSync(stationHome);
  upsertInstance(
    INSTANCE,
    { port: 3999, uiPort: 3998, type: 'service' },
    stationHome,
  );
  mkdirSync(join(installRoot, 'runtime'), { recursive: true });
  const launcherPath = join(installRoot, 'runtime', 'station-launcher.mjs');
  copyFileSync(
    join(installRoot, 'current', 'bin', 'station-launcher.mjs'),
    launcherPath,
  );
  if (installedLauncher) {
    // The copy above is read-only, as in the archive.
    rmSync(launcherPath);
    writeFileSync(launcherPath, installedLauncher);
  }
  const install: LauncherInstall = {
    root,
    installRoot,
    home: stationHome,
    log: join(root, 'fixture.log'),
    launcher: launcherPath,
  };
  // The staging install.sh reads the manifest URL from the install state,
  // not from this environment.
  const {
    STATION_INSTALL_PUBLIC_MANIFEST_URL: _url,
    STATION_ROOT: _root,
    STATION_HOME: _home,
    STATION_INSTALL_ROOT: _installRoot,
    ...launcherEnv
  } = env;
  const launcher = startLauncher(
    install,
    launcherEnv as Record<string, string>,
  );
  running.push(launcher);
  await waitFor(
    'N ready',
    () => {
      if (launcher.process.exitCode !== null)
        throw new Error(`the launcher exited:\n${launcher.output()}`);
      return fixtureLog(install).includes('1.0.0 ready');
    },
    30_000,
  );
  // The rolling manifest moves on to N+1.
  signArchiveManifest(root, next, privateKey, RELEASE_KEY_ID, {
    name: rolling,
  });
  /** Publishes another release as the rolling manifest's newest. */
  const publish = (
    version: string,
    behavior: Record<string, unknown>,
    launcherText?: string,
  ) =>
    signArchiveManifest(
      root,
      buildPrebuiltArchive(root, version, {
        cli,
        extraFiles: {
          'fixture.json': JSON.stringify(behavior),
          ...(launcherText ? { 'bin/station-launcher.mjs': launcherText } : {}),
        },
      }),
      privateKey,
      RELEASE_KEY_ID,
      { name: rolling },
    );
  return { install, launcher, env, manifestPath, publish };
}

function finished(install: LauncherInstall) {
  const update = readState(install)?.update;
  return update && update.status !== 'pending' ? update : undefined;
}

describe('a service updates itself across two real archives (#2675 D)', {
  timeout: 180_000,
}, () => {
  it('stages N+1 with N’s own installer, trials it, and commits it with its schema bump', async () => {
    const { install, launcher } = await twoArchiveInstall('prepare');
    expect(homeSchemaVersion(install)).toBe(2);
    const request = writeServiceUpdateRequest(install.installRoot);
    const update = await waitFor(
      'the update to finish',
      () => finished(install),
      120_000,
      () => `${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    );
    expect(update).toMatchObject({
      status: 'committed',
      fromVersion: '1.0.0',
      targetVersion: '1.1.0',
      requestId: request.id,
    });
    // The record tells the whole way, in its order.
    const { startedAt, backedUpAt, trialStartedAt, finishedAt } =
      readServiceUpdateProgress(install.installRoot) as Record<string, string>;
    const way = [startedAt, backedUpAt, trialStartedAt, finishedAt];
    expect(way.every((at) => Number.isFinite(Date.parse(at as string)))).toBe(
      true,
    );
    expect(way).toEqual([...way].sort());
    const staged = join(install.installRoot, 'versions', '1.1.0');
    // install.sh staged it exactly as an install would: complete and sealed.
    expect(
      readFileSync(join(staged, '.station-install-complete'), 'utf8'),
    ).toMatch(/^[0-9a-f]{64}\n$/);
    expect(lstatSync(staged).mode & 0o222).toBe(0);
    await waitFor(
      'current to follow the commit',
      () =>
        realpathSync(join(install.installRoot, 'current')) ===
        realpathSync(staged),
    );
    expect(homeSchemaVersion(install)).toBe(3);
    expect(readState(install)?.activeVersion).toBe('1.1.0');
  });

  it('rolls N+1 back after it bumped the schema and crashed, and N serves the restored home', async () => {
    const { install, launcher } = await twoArchiveInstall('exit');
    writeServiceUpdateRequest(install.installRoot);
    const update = await waitFor(
      'the update to finish',
      () => finished(install),
      120_000,
      () => `${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    );
    expect(update).toMatchObject({
      status: 'rolled-back',
      reason: 'candidate-exited:3',
      lastStart: 'The last start ended by itself.',
    });
    // The page can say it once the version before serves again.
    expect(readServiceUpdateProgress(install.installRoot)).toMatchObject({
      state: 'rolled-back',
      lastStart: 'The last start ended by itself.',
      restored: 'yes',
    });
    expect(fixtureLog(install)).toContain('1.1.0 schema 3');
    await waitFor(
      'N serving again',
      () =>
        fixtureLog(install).filter((line) => line === '1.0.0 ready').length ===
        2,
    );
    expect(homeSchemaVersion(install)).toBe(2);
    expect(existsSync(join(install.home, 'config', 'trial-wrote.json'))).toBe(
      false,
    );
    expect(realpathSync(join(install.installRoot, 'current'))).toBe(
      realpathSync(join(install.installRoot, 'versions', '1.0.0')),
    );
  });

  it('install.sh (station upgrade) hands the switch to a running launcher service and reports its verdict', async () => {
    const { install, env, manifestPath } = await twoArchiveInstall('prepare');
    const installRoot = realpathSync(install.installRoot);
    // The manifest `service install` records for this unit (#2675 C).
    mkdirSync(join(install.home, 'service'), { recursive: true });
    writeFileSync(
      join(install.home, 'service', `${INSTANCE}.json`),
      JSON.stringify({
        platform: process.platform,
        kind: 'archive',
        installRoot,
        instanceId: INSTANCE,
        repoPath: join(installRoot, 'current'),
        serverPort: 3999,
        uiPort: 3998,
      }),
    );
    const upgraded = spawnSync('sh', [installScript], {
      encoding: 'utf8',
      timeout: 120_000,
      windowsHide: true,
      env: {
        ...env,
        STATION_INSTALL_PUBLIC_MANIFEST_URL: pathToFileURL(manifestPath).href,
      },
    });
    expect(upgraded.status, `${upgraded.stdout}\n${upgraded.stderr}`).toBe(0);
    expect(upgraded.stdout).toContain('The Station service now runs 1.1.0.');
    expect(readState(install)).toMatchObject({
      activeVersion: '1.1.0',
      update: { status: 'committed', targetVersion: '1.1.0' },
    });
    // The service's own supervisor did not stage it a second time.
    expect(fixtureLog(install)).toContain('1.1.0 ready');
    expect(realpathSync(join(install.installRoot, 'current'))).toBe(
      realpathSync(join(install.installRoot, 'versions', '1.1.0')),
    );
  });

  it('a stage request downloads N+1 with N’s own installer while N keeps serving; a later apply trials and commits it (#3851)', async () => {
    const { install, launcher } = await twoArchiveInstall('prepare');
    const stage = writeServiceUpdateRequest(install.installRoot, undefined, {
      mode: 'stage',
    });
    const staged = await waitFor(
      'the stage to finish',
      () => {
        const progress = readServiceUpdateProgress(install.installRoot);
        if (progress.state === 'staging-failed')
          throw new Error(`staging failed: ${progress.reason}`);
        return progress.state === 'staged' ? progress : undefined;
      },
      120_000,
      () => `${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    );
    expect(staged).toMatchObject({ requestId: stage.id, version: '1.1.0' });
    const version = join(install.installRoot, 'versions', '1.1.0');
    expect(
      readFileSync(join(version, '.station-install-complete'), 'utf8'),
    ).toMatch(/^[0-9a-f]{64}\n$/);
    // Nothing restarted: N was never stopped, no trial ran, the launcher
    // recorded no update, and `current` still names N.
    expect(launcher.process.exitCode).toBeNull();
    expect(fixtureLog(install)).not.toContain('1.0.0 term');
    expect(fixtureLog(install)).not.toContain('1.1.0 run trial');
    expect(
      fixtureLog(install).filter((line) => line === '1.0.0 ready'),
    ).toHaveLength(1);
    expect(readState(install)?.update).toBeUndefined();
    expect(realpathSync(join(install.installRoot, 'current'))).toBe(
      realpathSync(join(install.installRoot, 'versions', '1.0.0')),
    );

    const apply = writeServiceUpdateRequest(install.installRoot, '1.1.0', {
      mode: 'apply',
    });
    const update = await waitFor(
      'the apply to finish',
      () => finished(install),
      120_000,
      () => `${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    );
    expect(update).toMatchObject({
      status: 'committed',
      fromVersion: '1.0.0',
      targetVersion: '1.1.0',
      requestId: apply.id,
    });
    expect(homeSchemaVersion(install)).toBe(3);
  });

  it('updates through the file that picks the launcher: killed in the middle, finished, and once more', async () => {
    const source = readFileSync(
      resolve(
        import.meta.dirname,
        '../../packaging/portable-server/bin/station-launcher.mjs',
      ),
      'utf8',
    );
    const { install, launcher, env, publish } = await twoArchiveInstall(
      'prepare',
      null,
      // The service was set up by a Station whose launcher was another one.
      `// an earlier launcher\n${source}`,
    );
    const runtime = join(install.installRoot, 'runtime');
    const choice = () =>
      JSON.parse(readFileSync(join(runtime, 'station-launcher.json'), 'utf8'));
    const {
      STATION_ROOT: _root,
      STATION_HOME: _home,
      STATION_INSTALL_ROOT: _installRoot,
      ...serviceEnv
    } = env as Record<string, string>;
    const start = (more: Record<string, string> = {}) => {
      const next = startLauncher(install, { ...serviceEnv, ...more });
      running.push(next);
      return next;
    };
    // N serves already: it brought its launcher without any commit.
    await waitFor('N to bring its launcher', () =>
      existsSync(join(runtime, 'station-launcher.json')),
    );
    launcher.process.kill('SIGTERM');
    await launcher.exited;

    const killed = start({ STATION_LAUNCHER_TEST_CRASH_AFTER: 'backup' });
    await waitFor(
      'N to serve under its own launcher',
      () => choice().proven,
      30_000,
      () => killed.output(),
    );
    writeServiceUpdateRequest(install.installRoot);
    await killed.exited;
    expect(readState(install)?.update).toMatchObject({ status: 'pending' });

    const resumed = start();
    const why = () => `${fixtureLog(install).join('\n')}\n${resumed.output()}`;
    await waitFor(
      'the update to be finished',
      () => finished(install)?.status === 'committed',
      120_000,
      why,
    );
    await waitFor('N+1 serving', () =>
      fixtureLog(install).includes('1.1.0 ready'),
    );

    // The next one brings a launcher of its own again.
    publish(
      '1.2.0',
      { trial: 'prepare', stage: 'real' },
      `${source}// newer\n`,
    );
    const before = choice().current;
    writeServiceUpdateRequest(install.installRoot);
    await waitFor(
      'the next update to commit',
      () => {
        const update = finished(install);
        return (
          update?.targetVersion === '1.2.0' && update.status === 'committed'
        );
      },
      120_000,
      why,
    );
    await waitFor(
      'the next launcher',
      () => choice().current !== before,
      30_000,
      why,
    );
    expect(choice()).toMatchObject({ previous: before, proven: false });
    resumed.process.kill('SIGTERM');
    await resumed.exited;
    const last = start();
    await waitFor(
      'the next launcher to serve',
      () => choice().proven,
      30_000,
      () => last.output(),
    );
    expect(readState(install)?.activeVersion).toBe('1.2.0');
  });

  it('a stage after an earlier committed update reads staged, not the old commit, and applies (review F1)', async () => {
    const { install, launcher, publish } = await twoArchiveInstall(
      'prepare',
      null,
    );
    // The launcher's own committed record, from a real earlier update.
    writeServiceUpdateRequest(install.installRoot);
    await waitFor(
      'the first update to commit',
      () => finished(install)?.status === 'committed',
      120_000,
      () => `${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    );
    await waitFor('N+1 serving', () =>
      fixtureLog(install).includes('1.1.0 ready'),
    );
    publish('1.2.0', { trial: 'prepare', stage: 'real' });
    const stage = writeServiceUpdateRequest(install.installRoot, undefined, {
      mode: 'stage',
    });
    const staged = await waitFor(
      'the stage to read staged',
      () => {
        const progress = readServiceUpdateProgress(install.installRoot);
        if (progress.state === 'staging-failed')
          throw new Error(`staging failed: ${progress.reason}`);
        return progress.state === 'staged' ? progress : undefined;
      },
      120_000,
      () => `${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    );
    expect(staged).toMatchObject({ requestId: stage.id, version: '1.2.0' });
    expect(readState(install)?.update).toMatchObject({
      status: 'committed',
      targetVersion: '1.1.0',
    });
    const apply = writeServiceUpdateRequest(install.installRoot, '1.2.0', {
      mode: 'apply',
    });
    const update = await waitFor(
      'the apply to commit',
      () => {
        const record = finished(install);
        return record?.targetVersion === '1.2.0' ? record : undefined;
      },
      120_000,
      () => `${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    );
    expect(
      update?.status,
      `${JSON.stringify(update)}\n${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    ).toBe('committed');
    expect(update).toMatchObject({ requestId: apply.id });
    expect(readState(install)?.activeVersion).toBe('1.2.0');
  });

  it('an apply of a staged N+1 that crashes its trial is still rolled back, and N serves the restored home (#3851)', async () => {
    const { install, launcher } = await twoArchiveInstall('exit');
    writeServiceUpdateRequest(install.installRoot, undefined, {
      mode: 'stage',
    });
    await waitFor(
      'the stage to finish',
      () => readServiceUpdateProgress(install.installRoot).state === 'staged',
      120_000,
      () => `${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    );
    writeServiceUpdateRequest(install.installRoot, '1.1.0', { mode: 'apply' });
    const update = await waitFor(
      'the apply to finish',
      () => finished(install),
      120_000,
      () => `${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    );
    expect(update).toMatchObject({
      status: 'rolled-back',
      reason: 'candidate-exited:3',
    });
    await waitFor(
      'N serving again',
      () =>
        fixtureLog(install).filter((line) => line === '1.0.0 ready').length ===
        2,
    );
    expect(homeSchemaVersion(install)).toBe(2);
    expect(realpathSync(join(install.installRoot, 'current'))).toBe(
      realpathSync(join(install.installRoot, 'versions', '1.0.0')),
    );
  });

  it('install.sh stage-only reports its steps and the archive’s bytes on disk against its signed size (#3851)', async () => {
    const { install, launcher, env } = await twoArchiveInstall('prepare');
    // The service is not needed: staging only writes versions/<v>.
    launcher.process.kill('SIGTERM');
    await launcher.exited;
    const {
      STATION_INSTALL_PUBLIC_MANIFEST_URL: _url,
      STATION_ROOT: _root,
      STATION_HOME: _home,
      STATION_INSTALL_ROOT: _installRoot,
      ...stagingEnv
    } = env;
    const reports: StageProgressReport[] = [];
    await expect(
      stageServiceUpdate({
        installRoot: install.installRoot,
        version: '1.0.0',
        env: stagingEnv as NodeJS.ProcessEnv,
        onProgress: (report) => reports.push(report),
      }),
    ).resolves.toBe('1.1.0');
    const phases = reports.map((report) => report.phase);
    expect(phases[0]).toBe('downloading');
    expect([...new Set(phases)]).toEqual([
      'downloading',
      'verifying',
      'installing',
    ]);
    const downloads = reports.filter(
      (report) => report.phase === 'downloading',
    );
    // buildPrebuiltArchive's output for N+1, the file the manifest signs.
    const archives = join(install.root, 'archives', '1.1.0');
    const archive = readdirSync(archives)
      .filter((name) => name.endsWith('.tar.gz'))
      .map((name) => statSync(join(archives, name)).size);
    expect(archive).toHaveLength(1);
    for (const report of downloads) expect(report.totalBytes).toBe(archive[0]);
    // A local file:// download can finish before the first sample; the
    // sample after it always reads the whole archive.
    expect(downloads.at(-1)?.downloadedBytes).toBe(archive[0]);
  });

  it('an apply of a version that was never staged downloads nothing and N keeps serving (#3851)', async () => {
    const { install, launcher } = await twoArchiveInstall('prepare');
    const apply = writeServiceUpdateRequest(install.installRoot, '1.1.0', {
      mode: 'apply',
    });
    const outcome = await waitFor(
      'the apply to be refused',
      () => {
        const progress = readServiceUpdateProgress(install.installRoot);
        return progress.state === 'staging-failed' ? progress : undefined;
      },
      60_000,
      () => `${fixtureLog(install).join('\n')}\n${launcher.output()}`,
    );
    expect(outcome).toMatchObject({
      requestId: apply.id,
      reason: expect.stringContaining('not downloaded and verified'),
    });
    expect(existsSync(join(install.installRoot, 'versions', '1.1.0'))).toBe(
      false,
    );
    expect(readState(install)?.update).toBeUndefined();
    expect(launcher.process.exitCode).toBeNull();
    expect(fixtureLog(install)).not.toContain('1.0.0 term');
  });

  it.each(['pending', 'needs-operator'])(
    'install.sh switches nothing under a %s update, and names a command that can settle it',
    async (status) => {
      const { install, launcher, env, manifestPath } =
        await twoArchiveInstall('prepare');
      launcher.process.kill('SIGTERM');
      await launcher.exited;
      const state = join(install.installRoot, 'runtime', 'service-state.json');
      writeFileSync(
        state,
        JSON.stringify({
          protocol: 1,
          activeVersion: '1.0.0',
          update: {
            id: '00000000-0000-4000-8000-000000000000',
            fromVersion: '1.0.0',
            targetVersion: '1.1.0',
            status,
            ...(status === 'pending'
              ? { phase: 'restoring' }
              : { reason: 'candidate-exited:3', restoreAttempts: 3 }),
            attempts: 1,
          },
        }),
      );
      mkdirSync(
        join(
          install.installRoot,
          'runtime',
          'update-backups',
          '00000000-0000-4000-8000-000000000000',
        ),
        { recursive: true },
      );
      const before = readFileSync(state, 'utf8');
      const upgraded = spawnSync('sh', [installScript], {
        encoding: 'utf8',
        timeout: 120_000,
        windowsHide: true,
        env: {
          ...env,
          STATION_INSTALL_PUBLIC_MANIFEST_URL: pathToFileURL(manifestPath).href,
        },
      });
      expect(upgraded.status).not.toBe(0);
      // The installed version may be too old to offer the choice.
      const unpacked = join(install.installRoot, 'versions', '1.1.0');
      expect(upgraded.stderr).toContain(
        `${join(realpathSync(unpacked), 'bin', 'station')} service recover --base=`,
      );
      expect(existsSync(join(unpacked, '.station-install-complete'))).toBe(
        true,
      );
      expect(upgraded.stderr).toContain('Do not restart the service');
      expect(upgraded.stderr).not.toMatch(/service (stop|start) /);
      expect(readFileSync(state, 'utf8')).toBe(before);
      expect(realpathSync(join(install.installRoot, 'current'))).toBe(
        realpathSync(join(install.installRoot, 'versions', '1.0.0')),
      );
    },
  );

  it('install.sh leaves alone an update that a launcher is still finishing, and offers a damaged record for settling only with an earlier copy', async () => {
    const { install, launcher, env, manifestPath } =
      await twoArchiveInstall('prepare');
    launcher.process.kill('SIGTERM');
    await launcher.exited;
    const runtime = join(install.installRoot, 'runtime');
    const upgrade = () =>
      spawnSync('sh', [installScript], {
        encoding: 'utf8',
        timeout: 120_000,
        windowsHide: true,
        env: {
          ...env,
          STATION_INSTALL_PUBLIC_MANIFEST_URL: pathToFileURL(manifestPath).href,
        },
      }).stderr;
    const state = join(runtime, 'service-state.json');
    const lock = join(runtime, 'service-state.lock');
    const id = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    writeFileSync(
      state,
      JSON.stringify({ protocol: 1, update: { id, status: 'pending' } }),
    );
    writeFileSync(lock, JSON.stringify({ pid: process.pid }));
    expect(upgrade()).toContain('is still finishing its last update');
    // Taken long before the process that has this id now was started.
    utimesSync(lock, new Date(0), new Date(0));
    expect(upgrade()).toContain('left no earlier data to put back');
    writeFileSync(state, '{}');
    expect(upgrade()).toContain('launcher state is unreadable');
    mkdirSync(join(runtime, 'update-backups', id), { recursive: true });
    for (const damaged of ['{}', '{"protocol":1,"act']) {
      writeFileSync(state, damaged);
      expect(upgrade()).toContain('service recover --base=');
    }
    // The record is gone, but not the earlier copy.
    rmSync(state);
    expect(upgrade()).toContain('service recover --base=');
    // A choice that was cut off right before its last step.
    rmSync(join(runtime, 'update-backups', id), { recursive: true });
    writeFileSync(
      state,
      JSON.stringify({ protocol: 0, update: { id, status: 'needs-operator' } }),
    );
    expect(upgrade()).toContain('service recover --base=');
    expect(realpathSync(join(install.installRoot, 'current'))).toBe(
      realpathSync(join(install.installRoot, 'versions', '1.0.0')),
    );
  });

  it('install.sh records the version a stopped launcher service runs under the launcher lock (#2675 D review F9)', async () => {
    const { install, launcher, env, manifestPath } =
      await twoArchiveInstall('prepare');
    launcher.process.kill('SIGTERM');
    await launcher.exited;
    const upgrade = () =>
      spawnSync('sh', [installScript], {
        encoding: 'utf8',
        timeout: 120_000,
        windowsHide: true,
        env: {
          ...env,
          STATION_INSTALL_NO_START: '1',
          STATION_INSTALL_PUBLIC_MANIFEST_URL: pathToFileURL(manifestPath).href,
        },
      });
    // A launcher that started on its own meanwhile holds the lock: the
    // install does not write the state under it, and rolls its switch back.
    const again = startLauncher(install);
    running.push(again);
    await waitFor(
      'the launcher to serve',
      () =>
        fixtureLog(install).filter((line) => line === '1.0.0 ready').length ===
        2,
    );
    const refused = upgrade();
    expect(refused.status, refused.stdout).not.toBe(0);
    expect(refused.stderr).toContain('another Station launcher');
    expect(readState(install)?.activeVersion).toBe('1.0.0');
    expect(realpathSync(join(install.installRoot, 'current'))).toBe(
      realpathSync(join(install.installRoot, 'versions', '1.0.0')),
    );

    again.process.kill('SIGTERM');
    await again.exited;
    const upgraded = upgrade();
    expect(upgraded.status, `${upgraded.stdout}\n${upgraded.stderr}`).toBe(0);
    expect(readState(install)).toEqual({
      protocol: 1,
      activeVersion: '1.1.0',
    });
    expect(
      existsSync(join(install.installRoot, 'runtime', 'service-state.lock')),
    ).toBe(false);
  });
});
