import {
  type ChildProcess,
  execFileSync,
  spawn,
  spawnSync,
} from 'node:child_process';
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { scaleLivenessMs } from '../lib/liveness-scale.mjs';
import {
  buildPrebuiltArchive,
  hostTarget,
  type PrebuiltArchive,
  renameGuardedNode,
  signArchiveManifest,
} from './fixtures/prebuilt-archive.js';

const repoRoot = resolve(import.meta.dirname, '../..');
const installScript = join(repoRoot, 'install.sh');

/**
 * The bound on one installer run; a hung install fails here. It guards against
 * a hang and is no performance budget, so it stretches on a busy host.
 */
const INSTALLER_RUN_TIMEOUT_MS = scaleLivenessMs(15_000);
/**
 * The most installer runs any one test makes ("keeps hostile launcher paths
 * literal ..." makes six). The describe's budget covers that many runs on a
 * loaded host; it used to be one run's worth (15s), so tests making two or
 * more timed out under load while every run succeeded. Hangs are still caught
 * by each run's own INSTALLER_RUN_TIMEOUT_MS.
 */
const MAX_INSTALLER_RUNS_PER_TEST = 6;

function posixShellLiteral(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function executable(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  chmodSync(path, 0o755);
}

type InstallerFixture = {
  harness: ArchiveHarness;
  manifest: string;
  version: string;
};

/** A signed Stable archive; a later `id` is a newer version. */
function makeFixtureArchive(
  root: string,
  id = 'a',
  options: { failStart?: boolean; failStop?: boolean } = {},
): InstallerFixture {
  const harness = archiveHarness(root);
  const version = `0.1.${id.charCodeAt(0)}`;
  const archive = buildPrebuiltArchive(root, version, options);
  return { harness, manifest: archiveManifest(harness, archive), version };
}

/** Publishes other bytes as the fixture's archive, validly signed. */
function resignFixture(fixture: InstallerFixture, archive: string): void {
  const bytes = readFileSync(archive);
  fixture.manifest = archiveManifest(fixture.harness, {
    archive,
    name: `station-server-${hostTarget().id}.tar.gz`,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    version: fixture.version,
  });
}

/** The fixture CLI's calls, without the version directory that made them. */
function fixtureCalls(fixture: InstallerFixture): string[] {
  return cliCalls(fixture.harness).map((call) =>
    call.slice(call.lastIndexOf('|') + 1),
  );
}

function runInstaller(
  root: string,
  fixture: InstallerFixture,
  args: string[] = [],
  envOverrides: Record<string, string> = {},
) {
  const { STATION_TEST_CWD: cwd, ...env } = envOverrides;
  const home = join(root, 'home');
  const stationRoot = env.STATION_ROOT ?? join(home, '.station');
  const runtimeChannel = env.STATION_CHANNEL ?? 'stable';
  const installRoot =
    env.STATION_INSTALL_ROOT ?? join(stationRoot, 'installs', runtimeChannel);
  const stationHome =
    env.STATION_HOME ?? join(stationRoot, 'instances', runtimeChannel);
  const result = runArchiveInstaller(
    fixture.harness,
    fixture.manifest,
    args,
    {
      STATION_ROOT: stationRoot,
      STATION_HOME: stationHome,
      STATION_INSTALL_ROOT: installRoot,
      ...env,
    },
    installScript,
    cwd,
  );
  return {
    result,
    home,
    stationRoot,
    installRoot,
    binDir: env.STATION_BIN_DIR ?? join(home, '.local', 'bin'),
    stationHome,
  };
}

function createLegacyStableInstall(root: string) {
  const home = join(root, 'home');
  const legacyRoot = join(home, '.local', 'share', 'station');
  const legacyHome = join(home, '.station-legacy');
  const legacyRelease = join(legacyRoot, 'releases', 'old');
  const launcher = join(home, '.local', 'bin', 'station');
  executable(join(legacyRelease, 'station'), '#!/bin/sh\nexit 0\n');
  mkdirSync(legacyHome, { recursive: true });
  writeFileSync(join(legacyHome, 'legacy-data'), 'preserve me');
  writeFileSync(
    join(legacyRoot, '.station-portable-install-root'),
    'station-portable-install-root-v1\n',
    { mode: 0o600 },
  );
  writeFileSync(
    join(legacyRoot, '.station-release-state.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      channel: 'stable',
      installRoot: legacyRoot,
      stationHome: legacyHome,
    })}\n`,
    { mode: 0o600 },
  );
  symlinkSync('./releases/old', join(legacyRoot, 'current'));
  mkdirSync(dirname(launcher), { recursive: true });
  symlinkSync(join(legacyRoot, 'current', 'station'), launcher);
  return { legacyHome, legacyRoot, launcher };
}

// These integration-style cases intentionally execute the real shell installer
// multiple times. Give each case enough headroom for loaded local/CI runners;
// product subprocesses still retain their own tighter failure boundaries.
describe('one-line Station installer', {
  timeout: MAX_INSTALLER_RUNS_PER_TEST * INSTALLER_RUN_TIMEOUT_MS,
}, () => {
  const tempDir = trackTempDirs();
  it('installs and starts Stable without GitHub’s tool, an account or a build, and then has nothing to do', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    // Neither may run: Stable needs only curl and tar.
    const forbidden = join(root, 'forbidden');
    const forbiddenLog = join(root, 'forbidden.log');
    for (const tool of ['gh', 'npm', 'pnpm', 'git'])
      executable(
        join(forbidden, tool),
        `#!/bin/sh\necho "${tool} $*" >>'${forbiddenLog}'\nexit 99\n`,
      );
    fixture.harness.guardedPath = `${forbidden}:${fixture.harness.guardedPath}`;
    const envFile = join(root, 'start-env.json');

    const first = runInstaller(root, fixture, [], {
      GH_CONFIG_DIR: join(root, 'my-gh'),
      STATION_FIXTURE_ENV_FILE: envFile,
    });
    expect(first.result.status, first.result.stderr).toBe(0);
    expect(existsSync(forbiddenLog)).toBe(false);
    // The Station it starts keeps the person's own GitHub configuration.
    expect(JSON.parse(readFileSync(envFile, 'utf8')).GH_CONFIG_DIR).toBe(
      join(root, 'my-gh'),
    );
    const launcher = readFileSync(join(first.binDir, 'station'), 'utf8');
    expect(launcher).toContain(
      `export STATION_CHANNEL=${posixShellLiteral('stable')}`,
    );
    expect(launcher).toContain(
      `export STATION_HOME=${posixShellLiteral(realpathSync(first.stationHome))}`,
    );
    expect(launcher).toContain(
      `exec ${posixShellLiteral(`${realpathSync(first.installRoot)}/current/bin/station`)} "$@"`,
    );
    const started = [
      `start --base=${realpathSync(first.stationHome)} --port=18141 --ui-port=18000`,
    ];
    expect(fixtureCalls(fixture)).toEqual(started);
    expect(first.result.stdout).toContain('http://localhost:18000');
    const statePath = join(first.installRoot, '.station-release-state.json');
    expect(statSync(statePath).mode & 0o777).toBe(0o600);

    const second = runInstaller(root, fixture);
    expect(second.result.status, second.result.stderr).toBe(0);
    expect(second.result.stdout).toContain(
      `Station v${fixture.version} is already installed; nothing to do.`,
    );
    expect(fixtureCalls(fixture)).toEqual(started);
  });

  it('keeps hostile launcher paths literal through install, ownership, upgrade, rollback, and uninstall', () => {
    const root = tempDir('station-installer-hostile-');
    const substitutionMarker = join(root, 'command-substitution-ran');
    const backtickMarker = join(root, 'backtick-ran');
    const hostileSuffix =
      `space ' $(touch ${substitutionMarker}) ` +
      `\`touch ${backtickMarker}\`\nnext-line`;
    const installRoot = join(root, `install-${hostileSuffix}`);
    const stationHome = join(root, `home-${hostileSuffix}`);
    const overrides = {
      STATION_INSTALL_ROOT: installRoot,
      STATION_HOME: stationHome,
    };
    const markersRemainAbsent = () => {
      expect(existsSync(substitutionMarker)).toBe(false);
      expect(existsSync(backtickMarker)).toBe(false);
    };

    const firstFixture = makeFixtureArchive(root, '1');
    const first = runInstaller(root, firstFixture, [], overrides);
    expect(first.result.status, first.result.stderr).toBe(0);
    markersRemainAbsent();
    const launcher = join(first.binDir, 'station');
    const current = join(installRoot, 'current');
    expect(readFileSync(launcher, 'utf8')).toContain(
      `export STATION_HOME=${posixShellLiteral(realpathSync(stationHome))}`,
    );
    expect(readFileSync(launcher, 'utf8')).toContain(
      `export STATION_INSTALL_ROOT=${posixShellLiteral(realpathSync(installRoot))}`,
    );
    expect(readFileSync(launcher, 'utf8')).toContain(
      `exec ${posixShellLiteral(`${realpathSync(installRoot)}/current/bin/station`)} "$@"`,
    );

    const throughLauncher = spawnSync(launcher, ['doctor'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        STATION_FIXTURE_CLI_LOG: firstFixture.harness.cliLog,
      },
    });
    expect(throughLauncher.status, throughLauncher.stderr).toBe(0);
    markersRemainAbsent();

    const ownershipCheck = runInstaller(root, firstFixture, [], overrides);
    expect(ownershipCheck.result.status, ownershipCheck.result.stderr).toBe(0);
    expect(ownershipCheck.result.stdout).toContain('already installed');
    markersRemainAbsent();

    const upgradeFixture = makeFixtureArchive(root, '2');
    const upgraded = runInstaller(root, upgradeFixture, [], overrides);
    expect(upgraded.result.status, upgraded.result.stderr).toBe(0);
    const upgradedRelease = readlinkSync(current);
    markersRemainAbsent();

    const brokenFixture = makeFixtureArchive(root, '3', { failStart: true });
    const rollback = runInstaller(root, brokenFixture, [], overrides);
    expect(rollback.result.status).not.toBe(0);
    expect(rollback.result.stderr).toContain('previous release was restored');
    expect(readlinkSync(current)).toBe(upgradedRelease);
    markersRemainAbsent();

    const removed = runInstaller(
      root,
      upgradeFixture,
      ['uninstall'],
      overrides,
    );
    expect(removed.result.status, removed.result.stderr).toBe(0);
    expect(existsSync(installRoot)).toBe(false);
    expect(existsSync(stationHome)).toBe(true);
    expect(existsSync(launcher)).toBe(false);
    markersRemainAbsent();
  });

  /** A curl that records what it is asked for and fails as told. */
  function failingCurl(
    fixture: InstallerFixture,
    exit: number,
    httpStatus: string,
    /** Where the page of the latest release leads; 000 is no answer. */
    latest = '000',
  ): () => string[] {
    const bin = join(fixture.harness.root, 'failing-curl');
    const log = join(fixture.harness.root, 'curl.log');
    executable(
      join(bin, 'curl'),
      `#!/bin/sh\nfor argument do url="$argument"; done\necho "$url" >>'${log}'\ncase "$url" in */releases/latest) printf '${latest}'; [ '${latest}' != 000 ]; exit;; esac\nprintf '${httpStatus}'\nexit ${exit}\n`,
    );
    fixture.harness.guardedPath = `${bin}:${fixture.harness.guardedPath}`;
    return () =>
      existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  }
  const releases = 'https://github.com/kontourai/station/releases';
  const releaseTree = `${releases}/download`;

  it.each([
    {
      name: 'no Stable release yet',
      exit: 22,
      http: '404',
      url: `${releaseTree}/portable-stable/station-portable-stable-manifest.json`,
      says: 'there is no Stable release of Station yet, so nothing was installed; watch https://github.com/kontourai/station/releases for it, or install the Nightly now with: curl -fsSL https://raw.githubusercontent.com/kontourai/station/main/install.sh | STATION_CHANNEL=nightly sh',
      latest:
        '200 https://github.com/kontourai/station/releases/tag/@kontourai/station-sdk@0.8.0',
    },
    {
      name: 'a Stable release whose file is missing for a moment',
      exit: 22,
      http: '404',
      latest: '200 https://github.com/kontourai/station/releases/tag/v1.0.0',
      url: `${releaseTree}/portable-stable/station-portable-stable-manifest.json`,
      says: 'the Stable release of Station could not be reached right now, so nothing was installed; wait a few minutes and run this command again',
    },
    {
      name: 'a Stable release that GitHub says nothing about',
      exit: 22,
      http: '404',
      latest: '000',
      url: `${releaseTree}/portable-stable/station-portable-stable-manifest.json`,
      says: 'the Stable release of Station could not be reached right now',
    },
    {
      name: 'no Nightly release right now',
      env: { STATION_CHANNEL: 'nightly' },
      exit: 22,
      http: '404',
      url: `${releaseTree}/portable-nightly/station-portable-nightly-manifest.json`,
      says: 'there is no signed Station release for STATION_CHANNEL=nightly right now; look at https://github.com/kontourai/station/releases and run this command again later',
    },
    {
      name: 'an exact version that does not exist',
      env: { STATION_VERSION: 'v9.9.9' },
      exit: 22,
      http: '404',
      url: `${releaseTree}/v9.9.9/station-portable-stable-manifest.json`,
      says: 'there is no signed Station release v9.9.9; look up the version at https://github.com/kontourai/station/releases and run this command again',
    },
    {
      name: 'a candidate that does not exist',
      env: { STATION_VERSION: 'v9.9.9-rc.2' },
      exit: 22,
      http: '404',
      url: `${releaseTree}/v9.9.9-rc.2/station-portable-stable-manifest.json`,
      says: 'there is no signed Station release v9.9.9-rc.2; look up',
    },
    {
      name: 'no network',
      exit: 6,
      http: '000',
      url: `${releaseTree}/portable-stable/station-portable-stable-manifest.json`,
      says: "Station's signed release manifest could not be downloaded because the connection failed; check your internet connection and run this command again",
    },
    {
      name: 'an untrusted certificate',
      exit: 60,
      http: '000',
      url: `${releaseTree}/portable-stable/station-portable-stable-manifest.json`,
      says: "could not be downloaded because this computer does not trust the server's certificate; check the computer's clock",
    },
    {
      name: 'a server fault',
      exit: 22,
      http: '503',
      url: `${releaseTree}/portable-stable/station-portable-stable-manifest.json`,
      says: 'could not be downloaded (curl exit 22, HTTP status 503); wait a few minutes and run this command again',
    },
  ])(
    'says in one sentence what to do about $name, and asks for nothing else',
    ({ env, exit, http, latest, url, says }) => {
      const root = tempDir('station-installer-says-');
      const fixture = makeFixtureArchive(root);
      const asked = failingCurl(fixture, exit, http, latest);
      const { result, installRoot, stationHome } = runInstaller(
        root,
        fixture,
        [],
        {
          STATION_INSTALL_PUBLIC_MANIFEST_URL: '',
          STATION_INSTALL_MANIFEST_PUBLIC_KEY_URL: '',
          STATION_INSTALL_ALLOW_INSECURE_TEST_URLS: '',
          ...(env as Record<string, string> | undefined),
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(says);
      expect(result.stderr.trim().split('\n')).toHaveLength(1);
      // One address, of the channel asked for: never another one instead. Only
      // for a missing Stable, whether there ever was one.
      expect(asked()).toEqual(latest ? [url, `${releases}/latest`] : [url]);
      expect(existsSync(installRoot)).toBe(false);
      expect(existsSync(stationHome)).toBe(false);
    },
  );

  it.each([
    ['FreeBSD', 'amd64', 'Station does not run on FreeBSD; install it on a'],
    ['MINGW64_NT-10.0', 'x86_64', 'install Station from PowerShell instead'],
    ['Linux', 'riscv64', 'Station does not run on this processor (riscv64)'],
  ])(
    'refuses %s on %s in one sentence before downloading anything',
    (system, machine, says) => {
      const root = tempDir('station-installer-system-');
      const fixture = makeFixtureArchive(root);
      const asked = failingCurl(fixture, 6, '000');
      const bin = join(root, 'other-system');
      executable(
        join(bin, 'uname'),
        `#!/bin/sh\n[ "$1" = -m ] && echo '${machine}' || echo '${system}'\n`,
      );
      fixture.harness.guardedPath = `${bin}:${fixture.harness.guardedPath}`;
      const { result, installRoot } = runInstaller(root, fixture);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(says);
      expect(result.stderr.trim().split('\n')).toHaveLength(1);
      expect(asked()).toEqual([]);
      expect(existsSync(installRoot)).toBe(false);
    },
  );

  it('installs an exact version or candidate from its own signed manifest, and later moves on with the channel', () => {
    const root = tempDir('station-installer-pin-');
    const harness = archiveHarness(root);
    const name = 'station-portable-stable-manifest.json';
    const publish = (tag: string, version: string) => {
      const archive = buildPrebuiltArchive(root, version, {
        provenance: { schemaVersion: 3, ref: undefined, version },
      });
      mkdirSync(join(root, 'tree', tag), { recursive: true });
      return archiveManifest(harness, archive, {
        name: join('tree', tag, name),
      });
    };
    publish('v1.2.3-rc.1', '1.2.3');
    publish('v1.2.4', '1.2.4');
    const rolling = publish('portable-stable', '1.2.5');
    const installed = () =>
      readlinkSync(join(harness.installRoot, 'current')).split('/').at(-1);
    const recorded = () =>
      JSON.parse(
        readFileSync(
          join(harness.installRoot, '.station-release-state.json'),
          'utf8',
        ),
      ).manifestUrl;

    for (const [env, version] of [
      [{ STATION_VERSION: 'v1.2.3-rc.1' }, '1.2.3'],
      [{ STATION_VERSION: 'v1.2.4' }, '1.2.4'],
      [{}, '1.2.5'],
      [
        { STATION_VERSION: 'v1.2.4', STATION_INSTALL_ALLOW_ROLLBACK: '1' },
        '1.2.4',
      ],
    ] as const) {
      const result = runArchiveInstaller(harness, rolling, [], env);
      expect(result.status, result.stderr).toBe(0);
      expect(installed()).toBe(version);
      expect(recorded()).toBe(pathToFileURL(rolling).href);
    }
    // Without the explicit wish, an exact older version stays refused.
    const refused = runArchiveInstaller(harness, rolling, [], {
      STATION_VERSION: 'v1.2.3-rc.1',
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('refusing to downgrade Station');
    expect(installed()).toBe('1.2.4');
  });

  it.each(['v0.1.0-rc.0', 'v0.1.0-rc.99', 'v1/../../x'])(
    'refuses invalid candidate pin %s before installation',
    (tag) => {
      const root = tempDir('station-installer-invalid-rc-');
      const fixture = makeFixtureArchive(root);
      const result = runInstaller(root, fixture, [], { STATION_VERSION: tag });
      expect(result.result.status).not.toBe(0);
      expect(result.result.stderr).toContain('invalid STATION_VERSION');
      expect(existsSync(join(result.installRoot, 'current'))).toBe(false);
    },
  );

  it.each(['beta', 'preview'])('refuses the retired %s channel', (channel) => {
    const root = tempDir('station-installer-retired-');
    const fixture = makeFixtureArchive(root, 'b');
    const result = runInstaller(root, fixture, [], {
      STATION_CHANNEL: channel,
    });
    expect(result.result.status).not.toBe(0);
    expect(result.result.stderr).toContain('Beta/preview is retired');
    expect(existsSync(result.installRoot)).toBe(false);
    expect(existsSync(join(result.binDir, 'station-beta'))).toBe(false);
  });

  it('leaves an obsolete unqualified install and its data untouched', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root, 'e');
    const { legacyHome, legacyRoot, launcher } =
      createLegacyStableInstall(root);

    const installed = runInstaller(root, fixture, [], {
      STATION_INSTALL_ROOT: '',
      STATION_BIN_DIR: join(root, 'new-bin'),
    });
    expect(installed.result.status, installed.result.stderr).toBe(0);
    expect(existsSync(legacyRoot)).toBe(true);
    expect(readFileSync(join(legacyHome, 'legacy-data'), 'utf8')).toBe(
      'preserve me',
    );
    expect(readlinkSync(launcher)).toContain('/current/station');
    expect(
      JSON.parse(
        readFileSync(
          join(
            installed.stationRoot,
            'installs/stable/.station-release-state.json',
          ),
          'utf8',
        ),
      ),
    ).toMatchObject({
      schemaVersion: 4,
      channel: 'stable',
      releaseChannel: 'stable',
      stationHome: realpathSync(installed.stationHome),
    });
  });

  it('leaves an unrelated launcher and its install untouched when it is in the way', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root, 'h');
    const { legacyHome, legacyRoot, launcher } =
      createLegacyStableInstall(root);
    const originalState = readFileSync(
      join(legacyRoot, '.station-release-state.json'),
      'utf8',
    );

    const result = runInstaller(root, fixture, [], {
      STATION_INSTALL_ROOT: '',
    });
    expect(result.result.status).not.toBe(0);
    expect(result.result.stderr).toContain('refusing to replace a launcher');
    expect(existsSync(legacyRoot)).toBe(true);
    expect(readlinkSync(join(legacyRoot, 'current'))).toBe('./releases/old');
    expect(readlinkSync(launcher)).toBe(join(legacyRoot, 'current', 'station'));
    expect(
      readFileSync(join(legacyRoot, '.station-release-state.json'), 'utf8'),
    ).toBe(originalState);
    expect(readFileSync(join(legacyHome, 'legacy-data'), 'utf8')).toBe(
      'preserve me',
    );
  });

  it('rejects the legacy unqualified preview runtime name with a remediation', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const rejected = runInstaller(root, fixture, [], {
      STATION_CHANNEL: 'preview',
    });
    expect(rejected.result.status).not.toBe(0);
    expect(rejected.result.stderr).toContain('STATION_CHANNEL=stable');
  });

  it('does not inspect or mutate a legacy preview state outside the Station root', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const legacyRoot = join(root, 'home', '.local', 'share', 'station');
    mkdirSync(legacyRoot, { recursive: true });
    writeFileSync(
      join(legacyRoot, '.station-release-state.json'),
      `${JSON.stringify({ schemaVersion: 1, channel: 'preview' })}\n`,
    );
    const installed = runInstaller(root, fixture);
    expect(installed.result.status, installed.result.stderr).toBe(0);
    expect(
      readFileSync(join(legacyRoot, '.station-release-state.json'), 'utf8'),
    ).toContain('preview');
  });

  it('prints the channel launcher, rather than a stale generic command, when start is deferred', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root, 'c');
    const deferred = runInstaller(root, fixture, [], {
      STATION_CHANNEL: 'stable',
      STATION_INSTALL_NO_START: '1',
    });
    expect(deferred.result.status, deferred.result.stderr).toBe(0);
    expect(deferred.result.stdout).toContain(
      `Start it with: ${realpathSync(join(deferred.binDir, 'station'))} start`,
    );
    expect(fixtureCalls(fixture)).toEqual([]);
  });

  it('uses installer overrides ahead of lifecycle environment values for the start', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root, 'f');
    const installed = runInstaller(root, fixture, [], {
      STATION_SERVER_PORT: '19001',
      STATION_UI_PORT: '19000',
      STATION_INSTALL_SERVER_PORT: '19101',
      STATION_INSTALL_UI_PORT: '19100',
    });
    expect(installed.result.status, installed.result.stderr).toBe(0);
    expect(fixtureCalls(fixture).join('\n')).toContain(
      '--port=19101 --ui-port=19100',
    );
  });

  it('restores and restarts the previous release when an upgrade cannot start', () => {
    const root = tempDir('station-installer-');
    const firstFixture = makeFixtureArchive(root, 'a');
    const first = runInstaller(root, firstFixture);
    expect(first.result.status, first.result.stderr).toBe(0);
    const current = join(first.installRoot, 'current');
    const previousRelease = readlinkSync(current);

    const brokenFixture = makeFixtureArchive(root, 'b', { failStart: true });
    const upgrade = runInstaller(root, brokenFixture);
    expect(
      upgrade.result.status,
      JSON.stringify({
        stdout: upgrade.result.stdout,
        stderr: upgrade.result.stderr,
        calls: fixtureCalls(firstFixture),
      }),
    ).not.toBe(0);
    expect(upgrade.result.stderr).toContain('previous release was restored');
    expect(readlinkSync(current)).toBe(previousRelease);
    const calls = fixtureCalls(firstFixture);
    expect(calls.filter((line) => line.startsWith('stop '))).toHaveLength(1);
    expect(calls.filter((line) => line.startsWith('start '))).toHaveLength(3);
  });

  it('restores and restarts the previous release when launcher publication fails', () => {
    const root = tempDir('station-installer-');
    const firstFixture = makeFixtureArchive(root, 'a');
    const first = runInstaller(root, firstFixture);
    expect(first.result.status, first.result.stderr).toBe(0);
    const current = join(first.installRoot, 'current');
    const previousRelease = readlinkSync(current);

    const upgradeFixture = makeFixtureArchive(root, 'b');
    chmodSync(first.binDir, 0o555);
    const upgrade = runInstaller(root, upgradeFixture);
    chmodSync(first.binDir, 0o755);

    expect(upgrade.result.status).not.toBe(0);
    expect(upgrade.result.stderr).toContain(
      'could not stage the channel launcher',
    );
    expect(readlinkSync(current)).toBe(previousRelease);
    const calls = fixtureCalls(firstFixture);
    expect(calls.filter((line) => line.startsWith('stop '))).toHaveLength(0);
    expect(calls.filter((line) => line.startsWith('start '))).toHaveLength(1);
  });

  it('rejects traversal entries before creating the install root', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const unsafe = join(root, 'unsafe.tar.gz');
    execFileSync('python3', [
      '-c',
      'import io,tarfile,sys; t=tarfile.open(sys.argv[1],"w:gz"); i=tarfile.TarInfo("station/../../escape"); b=b"bad"; i.size=len(b); t.addfile(i,io.BytesIO(b)); t.close()',
      unsafe,
    ]);
    resignFixture(fixture, unsafe);

    const { result, installRoot } = runInstaller(root, fixture);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('release archive contains an unsafe path');
    expect(existsSync(installRoot)).toBe(false);
  });

  it('rejects symlink entries before extracting release files', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const unsafe = join(root, 'unsafe.tar.gz');
    execFileSync('python3', [
      '-c',
      'import tarfile,sys; t=tarfile.open(sys.argv[1],"w:gz"); i=tarfile.TarInfo("station/link"); i.type=tarfile.SYMTYPE; i.linkname="/tmp/escape"; t.addfile(i); t.close()',
      unsafe,
    ]);
    resignFixture(fixture, unsafe);

    const { result, installRoot } = runInstaller(root, fixture);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      'release archive contains an unsupported entry type',
    );
    expect(existsSync(installRoot)).toBe(false);
  });

  it('uninstalls program files while preserving data unless purge is explicit', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const installed = runInstaller(root, fixture);
    expect(installed.result.status, installed.result.stderr).toBe(0);
    mkdirSync(installed.stationHome, { recursive: true });
    writeFileSync(join(installed.stationHome, 'keep-me'), 'data');

    const removed = runInstaller(root, fixture, ['uninstall']);
    expect(removed.result.status, removed.result.stderr).toBe(0);
    expect(existsSync(removed.installRoot)).toBe(false);
    expect(existsSync(join(removed.stationHome, 'keep-me'))).toBe(true);

    const reinstalled = runInstaller(root, fixture);
    expect(reinstalled.result.status, reinstalled.result.stderr).toBe(0);
    // Copies kept after a failed update may be the only good ones.
    const kept = join(removed.stationHome, 'service', 'kept-data', 'id');
    mkdirSync(kept, { recursive: true });
    const refused = runInstaller(root, fixture, ['uninstall', '--purge-data']);
    expect(refused.result.status).not.toBe(0);
    expect(refused.result.stderr).toContain('--include-kept-data');
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(refused.installRoot)).toBe(true);
    // And those that stayed with the install go with it.
    const aside = join(refused.installRoot, 'runtime/kept-update-backups/id');
    mkdirSync(aside, { recursive: true });
    const plain = runInstaller(root, fixture, ['uninstall']);
    expect(plain.result.status).not.toBe(0);
    expect(plain.result.stderr).toContain('add --include-kept-data');
    expect(existsSync(aside)).toBe(true);
    const purged = runInstaller(root, fixture, [
      'uninstall',
      '--purge-data',
      '--include-kept-data',
    ]);
    expect(purged.result.status, purged.result.stderr).toBe(0);
    expect(existsSync(purged.stationHome)).toBe(false);
  });

  it('reads the whole script before an early exit when piped, as `curl | sh -s uninstall` runs it', () => {
    // A shell reading the script from a pipe used to run `uninstall` and exit
    // with the rest unread; past the pipe buffer, the writer's write failed
    // (curl exits 23) and a pipefail caller saw the uninstall as a failure.
    const root = tempDir('station-installer-');
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    // A copy padded just before its last line, so whatever a shell leaves
    // unread at an early exit is far past any pipe buffer. Without it the
    // margin is the script's own length after the uninstall case, which is a
    // few KiB over 64 KiB and was swallowed by read-ahead on Linux.
    const script = readFileSync(installScript, 'utf8');
    expect(script).toContain(
      'uninstall_station "${1:-}" "${2:-}"\n    exit 0\n',
    );
    const lastLine = script.lastIndexOf('\n', script.length - 2) + 1;
    const padded = join(root, 'install-padded.sh');
    writeFileSync(
      padded,
      `${script.slice(0, lastLine)}${'# padding\n'.repeat(128 * 1024)}${script.slice(lastLine)}`,
    );
    const writerStatus = join(root, 'writer-status');
    const result = spawnSync(
      'sh',
      [
        '-c',
        '{ cat "$1"; echo $? >"$2"; } | sh -s uninstall',
        'pipe',
        padded,
        writerStatus,
      ],
      {
        encoding: 'utf8',
        timeout: INSTALLER_RUN_TIMEOUT_MS,
        windowsHide: true,
        env: { ...process.env, HOME: home, STATION_CHANNEL: 'stable' },
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(writerStatus, 'utf8').trim()).toBe('0');
  });

  it('refuses an unrelated launcher during uninstall', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const installed = runInstaller(root, fixture);
    expect(installed.result.status, installed.result.stderr).toBe(0);

    const launcher = join(installed.binDir, 'station');
    rmSync(launcher);
    symlinkSync(
      `${installed.installRoot.replace('/home/', '//home/')}/current/station`,
      launcher,
    );

    const removed = runInstaller(root, fixture, ['uninstall']);
    expect(removed.result.status).not.toBe(0);
    expect(removed.result.stderr).toContain('not owned by the stable install');
    expect(existsSync(removed.installRoot)).toBe(true);
  });

  it('rejects canonical aliases of HOME before uninstall mutates files', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const installed = runInstaller(root, fixture);
    expect(installed.result.status, installed.result.stderr).toBe(0);

    const homeName = installed.home.split('/').at(-1);
    const aliasedHome = `${installed.home}/../${homeName}`;
    const rejected = runInstaller(
      root,
      fixture,
      ['uninstall', '--purge-data'],
      {
        STATION_HOME: aliasedHome,
      },
    );
    expect(rejected.result.status).not.toBe(0);
    expect(rejected.result.stderr).toContain(
      'Station runtime paths are invalid',
    );
    expect(existsSync(installed.installRoot)).toBe(true);
    expect(existsSync(installed.home)).toBe(true);
  });

  it('rejects a data root nested inside the program root', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const installRoot = join(root, 'home', '.station', 'installs', 'stable');
    const nestedData = join(installRoot, 'data');

    const rejected = runInstaller(root, fixture, [], {
      STATION_HOME: nestedData,
    });
    expect(rejected.result.status).not.toBe(0);
    expect(rejected.result.stderr).toContain(
      'Station runtime paths are invalid',
    );
    expect(existsSync(installRoot)).toBe(false);
  });

  it.each([
    [
      'lexical config alias',
      (stationRoot: string) => `${stationRoot}/./config/../config/new`,
    ],
    [
      'lexical cache alias',
      (stationRoot: string) => `${stationRoot}/./cache/../cache/new`,
    ],
    [
      'install container alias',
      (stationRoot: string) => `${stationRoot}/./installs/stable/..`,
    ],
  ])(
    'rejects protected runtime aliases without creating roots: %s',
    (_label, target) => {
      const root = tempDir('station-installer-containment-');
      const fixture = makeFixtureArchive(root);
      const stationRoot = join(root, 'home', '.station');
      const rejected = runInstaller(root, fixture, [], {
        STATION_ROOT: stationRoot,
        STATION_HOME: target(stationRoot),
      });
      expect(rejected.result.status).not.toBe(0);
      expect(existsSync(stationRoot)).toBe(false);
    },
  );

  it.each([
    ['config', 'file'],
    ['cache', 'file'],
    ['installs', 'file'],
    ['instances', 'file'],
    ['instances/dev', 'file'],
  ])(
    'rejects an existing non-directory root container before external paths mutate: %s',
    (container) => {
      const root = tempDir('station-installer-containment-');
      const fixture = makeFixtureArchive(root);
      const stationRoot = join(root, 'home', '.station');
      const outsideHome = join(root, 'outside-home');
      const outsideInstall = join(root, 'outside-install');
      const blocked = join(stationRoot, container);
      mkdirSync(dirname(blocked), { recursive: true });
      writeFileSync(blocked, 'not a directory');

      const rejected = runInstaller(root, fixture, [], {
        STATION_ROOT: stationRoot,
        STATION_HOME: outsideHome,
        STATION_INSTALL_ROOT: outsideInstall,
      });
      expect(rejected.result.status).not.toBe(0);
      expect(existsSync(outsideHome)).toBe(false);
      expect(existsSync(outsideInstall)).toBe(false);
    },
  );

  it.each(['STATION_HOME', 'STATION_INSTALL_ROOT'] as const)(
    'rejects a selected %s symlink before canonicalizing or creating roots',
    (selected) => {
      const root = tempDir('station-installer-containment-');
      const fixture = makeFixtureArchive(root);
      const stationRoot = join(root, 'home', '.station');
      const outside = join(root, 'outside');
      const canary = join(outside, 'keep-me');
      const selectedPath =
        selected === 'STATION_HOME'
          ? join(stationRoot, 'instances', 'stable')
          : join(stationRoot, 'installs', 'stable');
      mkdirSync(dirname(selectedPath), { recursive: true });
      mkdirSync(outside, { recursive: true });
      writeFileSync(canary, 'existing outside data');
      symlinkSync(outside, selectedPath);

      const rejected = runInstaller(root, fixture, [], {
        STATION_ROOT: stationRoot,
        [selected]: selectedPath,
      });
      expect(rejected.result.status).not.toBe(0);
      expect(readFileSync(canary, 'utf8')).toBe('existing outside data');
      expect(
        existsSync(
          join(
            stationRoot,
            'installs',
            'stable',
            '.station-portable-install-root',
          ),
        ),
      ).toBe(false);
      expect(existsSync(join(root, 'home', '.local', 'bin', 'station'))).toBe(
        false,
      );
    },
  );

  it('accepts a whole-root alias and persists canonical runtime paths', () => {
    const root = tempDir('station-installer-root-alias-');
    const fixture = makeFixtureArchive(root);
    const actualRoot = join(root, 'actual-root');
    const rootAlias = join(root, 'root-alias');
    mkdirSync(actualRoot, { recursive: true });
    symlinkSync(actualRoot, rootAlias);

    const installed = runInstaller(root, fixture, [], {
      STATION_ROOT: rootAlias,
      STATION_HOME: `${rootAlias}/instances/stable`,
      STATION_INSTALL_ROOT: `${rootAlias}/installs/stable`,
    });
    expect(installed.result.status, installed.result.stderr).toBe(0);
    expect(
      JSON.parse(
        readFileSync(
          join(actualRoot, 'installs', 'stable', '.station-release-state.json'),
          'utf8',
        ),
      ),
    ).toMatchObject({
      stationRoot: realpathSync(actualRoot),
      stationHome: realpathSync(join(actualRoot, 'instances', 'stable')),
      installRoot: realpathSync(join(actualRoot, 'installs', 'stable')),
    });
  });

  it('rejects an ancestor alias into a protected runtime subtree before mutation', () => {
    const root = tempDir('station-installer-root-alias-');
    const fixture = makeFixtureArchive(root);
    const stationRoot = join(root, 'station-root');
    const ancestorAlias = join(root, 'root-alias');
    mkdirSync(stationRoot, { recursive: true });
    symlinkSync(stationRoot, ancestorAlias);

    const rejected = runInstaller(root, fixture, [], {
      STATION_ROOT: stationRoot,
      STATION_HOME: `${ancestorAlias}/config/runtime`,
      STATION_INSTALL_ROOT: join(root, 'outside-install'),
    });
    expect(rejected.result.status).not.toBe(0);
    expect(existsSync(join(stationRoot, 'config', 'runtime'))).toBe(false);
    expect(existsSync(join(root, 'outside-install'))).toBe(false);
  });

  it.each([
    ['redirected protected subtree', false],
    ['dangling protected subtree', true],
  ])(
    'fails closed for %s without creating data or install roots',
    (_label, dangling) => {
      const root = tempDir('station-installer-containment-');
      const fixture = makeFixtureArchive(root);
      const stationRoot = join(root, 'home', '.station');
      const outside = join(root, dangling ? 'missing-outside' : 'outside');
      mkdirSync(stationRoot, { recursive: true });
      if (!dangling) mkdirSync(outside, { recursive: true });
      symlinkSync(outside, join(stationRoot, 'config'));

      const rejected = runInstaller(root, fixture, [], {
        STATION_ROOT: stationRoot,
        STATION_HOME: join(stationRoot, 'config', 'new'),
      });
      expect(rejected.result.status).not.toBe(0);
      expect(existsSync(join(outside, 'new'))).toBe(false);
      expect(existsSync(join(stationRoot, 'installs', 'stable'))).toBe(false);
    },
  );

  it('freezes relative root, home, and install inputs into one absolute launcher contract', () => {
    const root = tempDir('station-installer-relative-');
    const fixture = makeFixtureArchive(root);
    const invoke = join(root, 'invoke');
    const launchFrom = join(root, 'launch-from');
    const stationRoot = join(root, 'station-root');
    const stationHome = join(stationRoot, 'instances', 'stable');
    const installRoot = join(stationRoot, 'installs', 'stable');
    const envLog = join(root, 'launcher-env.json');
    mkdirSync(invoke, { recursive: true });
    mkdirSync(launchFrom, { recursive: true });

    const installed = runInstaller(root, fixture, [], {
      STATION_TEST_CWD: invoke,
      STATION_ROOT: '../station-root',
      STATION_HOME: '../station-root/instances/stable',
      STATION_INSTALL_ROOT: '../station-root/installs/stable',
      STATION_FIXTURE_ENV_FILE: envLog,
    });
    expect(installed.result.status, installed.result.stderr).toBe(0);

    const launched = spawnSync(join(installed.binDir, 'station'), ['start'], {
      cwd: launchFrom,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, STATION_FIXTURE_ENV_FILE: envLog },
    });
    expect(launched.status, launched.stderr).toBe(0);
    expect(JSON.parse(readFileSync(envLog, 'utf8'))).toMatchObject({
      STATION_ROOT: realpathSync(stationRoot),
      STATION_HOME: realpathSync(stationHome),
      STATION_INSTALL_ROOT: realpathSync(installRoot),
    });
  });

  it.each([
    ['padded relative root', '  ../station-root  ', 'station-root'],
    ['whitespace-only root fallback', '   ', 'home/.station'],
  ])(
    'derives canonical default paths from a %s',
    (_label, rootInput, expectedRootSuffix) => {
      const root = tempDir('station-installer-root-input-');
      const fixture = makeFixtureArchive(root);
      const invoke = join(root, 'invoke');
      const expectedRoot = join(
        realpathSync(root),
        ...expectedRootSuffix.split('/'),
      );
      const envLog = join(root, 'launcher-env.json');
      mkdirSync(invoke, { recursive: true });

      const installed = runInstaller(root, fixture, [], {
        STATION_TEST_CWD: invoke,
        STATION_ROOT: rootInput,
        STATION_HOME: '',
        STATION_INSTALL_ROOT: '',
        STATION_FIXTURE_ENV_FILE: envLog,
      });
      expect(installed.result.status, installed.result.stderr).toBe(0);
      const {
        STATION_ROOT: canonicalRoot,
        STATION_HOME: canonicalHome,
        STATION_INSTALL_ROOT: canonicalInstall,
      } = JSON.parse(readFileSync(envLog, 'utf8'));
      expect(canonicalRoot).toBe(expectedRoot);
      expect(canonicalHome).toBe(join(expectedRoot, 'instances', 'stable'));
      expect(canonicalInstall).toBe(join(expectedRoot, 'installs', 'stable'));
      expect(
        JSON.parse(
          readFileSync(
            join(canonicalInstall, '.station-release-state.json'),
            'utf8',
          ),
        ),
      ).toMatchObject({
        stationRoot: canonicalRoot,
        stationHome: canonicalHome,
        installRoot: canonicalInstall,
      });
    },
  );

  it.each([
    ['root', ''],
    ['config container', 'config'],
    ['config descendant', 'config/profiles'],
    ['instances container', 'instances'],
    ['instances descendant', 'instances/beta'],
    ['cache container', 'cache'],
    ['cache descendant', 'cache/artifacts'],
    ['installs container', 'installs'],
    ['other channel leaf', 'installs/beta'],
  ])('refuses protected shared-root install target: %s', (_label, suffix) => {
    const root = tempDir('station-installer-containment-');
    const fixture = makeFixtureArchive(root);
    const stationRoot = join(root, 'home', '.station');
    const installRoot = suffix ? join(stationRoot, suffix) : stationRoot;
    const rejected = runInstaller(root, fixture, [], {
      STATION_ROOT: stationRoot,
      STATION_HOME: join(root, 'outside-runtime'),
      STATION_INSTALL_ROOT: installRoot,
    });
    expect(rejected.result.status).not.toBe(0);
    expect(existsSync(installRoot)).toBe(false);
    expect(existsSync(join(root, 'outside-runtime'))).toBe(false);
  });

  it('rejects a program root nested inside the data root', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const stationHome = join(root, 'home', '.station');
    const nestedInstall = join(stationHome, 'program');

    const rejected = runInstaller(root, fixture, [], {
      STATION_HOME: stationHome,
      STATION_INSTALL_ROOT: nestedInstall,
    });
    expect(rejected.result.status).not.toBe(0);
    expect(rejected.result.stderr).toContain(
      'Station runtime paths are invalid',
    );
    expect(existsSync(stationHome)).toBe(false);
  });

  it('refuses to claim or delete an unrelated non-empty install root', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const unrelated = join(root, 'home', 'dev');
    mkdirSync(unrelated, { recursive: true });
    writeFileSync(join(unrelated, 'keep-me'), 'user data');

    const rejected = runInstaller(root, fixture, [], {
      STATION_INSTALL_ROOT: unrelated,
    });
    expect(rejected.result.status).not.toBe(0);
    expect(rejected.result.stderr).toContain('not an empty or installer-owned');
    expect(readFileSync(join(unrelated, 'keep-me'), 'utf8')).toBe('user data');
  });

  it('refuses purge for a pre-existing unmarked data directory', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const existingData = join(root, 'home', 'existing-station-data');
    mkdirSync(existingData, { recursive: true });
    writeFileSync(join(existingData, 'keep-me'), 'existing data');
    const installed = runInstaller(root, fixture, [], {
      STATION_HOME: existingData,
    });
    expect(installed.result.status, installed.result.stderr).toBe(0);

    const rejected = runInstaller(
      root,
      fixture,
      ['uninstall', '--purge-data'],
      {
        STATION_HOME: existingData,
      },
    );
    expect(rejected.result.status).not.toBe(0);
    expect(rejected.result.stderr).toContain('not owned by this installer');
    expect(readFileSync(join(existingData, 'keep-me'), 'utf8')).toBe(
      'existing data',
    );
    expect(existsSync(installed.installRoot)).toBe(true);
  });

  it('fails closed when the installed Station cannot be stopped', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root, 'a', { failStop: true });
    const installed = runInstaller(root, fixture);
    expect(installed.result.status, installed.result.stderr).toBe(0);

    const rejected = runInstaller(root, fixture, ['uninstall']);
    expect(rejected.result.status).not.toBe(0);
    expect(rejected.result.stderr).toContain('no files were removed');
    expect(existsSync(installed.installRoot)).toBe(true);
    expect(existsSync(join(installed.binDir, 'station'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Prebuilt server archives (#2675 slice B2): the public-manifest path
// installs a verified per-platform archive into
// <install root>/versions/<version>, with no build and no host Node.js.

const RELEASE_KEY_ID = 'station-portable-release-2026-09';

type ArchiveHarness = {
  root: string;
  home: string;
  stationRoot: string;
  installRoot: string;
  stationHome: string;
  binDir: string;
  launcher: string;
  cliLog: string;
  privateKey: KeyObject;
  publicKeyPath: string;
  /** A PATH whose `node` refuses to rename a read-only directory. */
  guardedPath: string;
};

function archiveHarness(root: string): ArchiveHarness {
  const home = join(root, 'home');
  const stationRoot = join(home, '.station');
  mkdirSync(home, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const publicKeyPath = join(root, 'test-public.pem');
  writeFileSync(
    publicKeyPath,
    publicKey.export({ format: 'pem', type: 'spki' }),
  );
  const guard = join(root, 'rename-guard');
  executable(join(guard, 'node'), renameGuardedNode());
  return {
    guardedPath: `${guard}:${process.env.PATH ?? ''}`,
    root,
    home,
    stationRoot,
    installRoot: join(stationRoot, 'installs', 'stable'),
    stationHome: join(stationRoot, 'instances', 'stable'),
    binDir: join(home, '.local', 'bin'),
    launcher: join(home, '.local', 'bin', 'station'),
    cliLog: join(root, 'cli.log'),
    privateKey,
    publicKeyPath,
  };
}

/** Runs install.sh against a signed archive manifest, stable ring. */
function runArchiveInstaller(
  harness: ArchiveHarness,
  manifestPath: string,
  args: string[] = [],
  env: Record<string, string> = {},
  script = installScript,
  cwd?: string,
) {
  const { STATION_CHANNEL: _channel, ...inherited } = process.env;
  return spawnSync('sh', [script, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: INSTALLER_RUN_TIMEOUT_MS,
    windowsHide: true,
    env: {
      ...inherited,
      PATH: harness.guardedPath,
      HOME: harness.home,
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      STATION_ROOT: harness.stationRoot,
      STATION_HOME: harness.stationHome,
      STATION_INSTALL_ROOT: harness.installRoot,
      STATION_BIN_DIR: harness.binDir,
      STATION_VERSION: '',
      STATION_INSTALL_ALLOW_ROLLBACK: '',
      STATION_INSTALL_PUBLIC_MANIFEST_URL: pathToFileURL(manifestPath).href,
      STATION_INSTALL_MANIFEST_PUBLIC_KEY_URL: pathToFileURL(
        harness.publicKeyPath,
      ).href,
      STATION_INSTALL_ALLOW_INSECURE_TEST_URLS: '1',
      STATION_FIXTURE_CLI_LOG: harness.cliLog,
      // Only a test that names ports explicitly has any.
      STATION_INSTALL_SERVER_PORT: '',
      STATION_INSTALL_UI_PORT: '',
      STATION_SERVER_PORT: '',
      STATION_UI_PORT: '',
      ...env,
    },
  });
}

function archiveManifest(
  harness: ArchiveHarness,
  archive: PrebuiltArchive,
  overrides: Parameters<typeof signArchiveManifest>[4] = {},
): string {
  return signArchiveManifest(
    harness.root,
    archive,
    harness.privateKey,
    RELEASE_KEY_ID,
    overrides,
  );
}

function cliCalls(harness: ArchiveHarness): string[] {
  return existsSync(harness.cliLog)
    ? readFileSync(harness.cliLog, 'utf8').trim().split('\n').filter(Boolean)
    : [];
}

/** Every regular file and directory under `root` with a write bit set. */
function writableEntries(root: string): string[] {
  const writable: string[] = [];
  const visit = (path: string) => {
    const info = lstatSync(path);
    if ((info.mode & 0o222) !== 0) writable.push(path);
    if (info.isDirectory())
      for (const entry of readdirSync(path)) visit(join(path, entry));
  };
  visit(root);
  return writable;
}

/**
 * A PATH with the base OS tools and no Node.js: a directory that holds node
 * is replaced by a farm of links to everything else in it.
 */
function pathWithoutNode(root: string): string {
  const entries: string[] = [];
  for (const dir of ['/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
    if (!existsSync(dir)) continue;
    if (!existsSync(join(dir, 'node'))) {
      entries.push(dir);
      continue;
    }
    const farm = join(root, `no-node${dir.replaceAll('/', '-')}`);
    mkdirSync(farm, { recursive: true });
    for (const name of readdirSync(dir))
      if (!['node', 'npm', 'npx', 'corepack'].includes(name))
        symlinkSync(join(dir, name), join(farm, name));
    entries.push(farm);
  }
  const path = entries.join(':');
  expect(
    spawnSync('/bin/sh', ['-c', 'command -v node'], { env: { PATH: path } })
      .status,
  ).not.toBe(0);
  return path;
}

describe('prebuilt archive installs (#2675 B2)', {
  timeout: MAX_INSTALLER_RUNS_PER_TEST * INSTALLER_RUN_TIMEOUT_MS,
}, () => {
  const tempDir = trackTempDirs();

  it('installs identical version-bound bytes from candidate and final publication locations', () => {
    const harness = archiveHarness(tempDir('station-archive-promote-'));
    const archive = buildPrebuiltArchive(harness.root, '1.2.3', {
      provenance: { schemaVersion: 3, ref: undefined, version: '1.2.3' },
    });
    for (const tag of ['v1.2.3-rc.1', 'v1.2.3']) {
      const location = join(harness.root, 'releases', tag, archive.name);
      mkdirSync(dirname(location), { recursive: true });
      copyFileSync(archive.archive, location);
      expect(
        createHash('sha256').update(readFileSync(location)).digest('hex'),
      ).toBe(archive.sha256);
      const manifest = archiveManifest(harness, {
        ...archive,
        archive: location,
      });
      const result = runArchiveInstaller(harness, manifest);
      expect(result.status, result.stderr).toBe(0);
    }
    const provenance = JSON.parse(
      readFileSync(
        join(harness.installRoot, 'current/.station-release.json'),
        'utf8',
      ),
    );
    expect(provenance).toMatchObject({
      schemaVersion: 3,
      version: '1.2.3',
      sha: 'a'.repeat(40),
    });
    expect(provenance).not.toHaveProperty('ref');
  });

  it.each([
    ['wrong version', { version: '1.2.4' }],
    ['wrong source', { sha: 'b'.repeat(40) }],
    ['invented field', { unexpected: true }],
  ])('refuses version-bound provenance with %s', (_label, invalid) => {
    const harness = archiveHarness(tempDir('station-archive-neutral-refuse-'));
    const archive = buildPrebuiltArchive(harness.root, '1.2.3', {
      provenance: {
        schemaVersion: 3,
        ref: undefined,
        version: '1.2.3',
        ...invalid,
      },
    });
    const result = runArchiveInstaller(
      harness,
      archiveManifest(harness, archive),
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('release provenance is invalid');
    expect(existsSync(join(harness.installRoot, 'current'))).toBe(false);
  });

  it('finishes a signed install when macOS leaves Finder metadata in the extraction stage', () => {
    const harness = archiveHarness(tempDir('station-archive-finder-'));
    const archive = buildPrebuiltArchive(harness.root, '1.2.3');
    const manifest = archiveManifest(harness, archive);
    const bin = join(harness.root, 'finder-tar');
    executable(
      join(bin, 'tar'),
      `#!/bin/sh
/usr/bin/tar "$@" || exit "$?"
case "$1:$4" in
  -xzf:*/versions/.stage.*) printf 'Finder metadata' >"$4/.DS_Store" ;;
esac
`,
    );
    harness.guardedPath = `${bin}:${harness.guardedPath}`;
    const result = runArchiveInstaller(harness, manifest);
    expect(result.status, result.stderr).toBe(0);
    expect(
      existsSync(
        join(harness.installRoot, 'current', '.station-install-complete'),
      ),
    ).toBe(true);
    expect(cliCalls(harness).some((call) => call.includes('|start '))).toBe(
      true,
    );
    expect(
      readdirSync(join(harness.installRoot, 'versions')).some((name) =>
        name.startsWith('.stage.'),
      ),
    ).toBe(false);
  });

  it('installs the host archive as a read-only version with a sentinel, current, launcher v2 and state schema 4, and never builds', () => {
    const harness = archiveHarness(tempDir('station-archive-install-'));
    const archive = buildPrebuiltArchive(harness.root, '1.2.3');
    const manifest = archiveManifest(harness, archive);
    const result = runArchiveInstaller(harness, manifest);
    expect(result.status, result.stderr).toBe(0);

    const installRoot = realpathSync(harness.installRoot);
    const version = join(installRoot, 'versions', '1.2.3');
    expect(readlinkSync(join(installRoot, 'current'))).toBe(version);
    expect(
      readFileSync(join(version, '.station-signed-release-manifest.json')),
    ).toEqual(readFileSync(manifest));
    expect(
      readFileSync(join(version, '.station-install-complete'), 'utf8'),
    ).toBe(`${archive.sha256}\n`);
    expect(existsSync(join(installRoot, 'releases'))).toBe(false);
    // The version tree is immutable once installed.
    expect(writableEntries(version)).toEqual([]);
    expect(readFileSync(harness.launcher, 'utf8')).toBe(
      [
        '#!/bin/sh',
        '# station-owned-launcher-v2',
        `export STATION_CHANNEL='stable'`,
        `export STATION_ROOT='${realpathSync(harness.stationRoot)}'`,
        `export STATION_HOME='${realpathSync(harness.stationHome)}'`,
        `export STATION_INSTALL_ROOT='${installRoot}'`,
        `exec '${installRoot}/current/bin/station' "$@"`,
        '',
      ].join('\n'),
    );
    expect(
      JSON.parse(
        readFileSync(join(installRoot, '.station-release-state.json'), 'utf8'),
      ),
    ).toEqual({
      schemaVersion: 4,
      channel: 'stable',
      releaseChannel: 'stable',
      installRoot,
      stationRoot: realpathSync(harness.stationRoot),
      stationHome: realpathSync(harness.stationHome),
      manifestUrl: pathToFileURL(manifest).href,
      serverPort: 18141,
      uiPort: 18000,
    });
    // Started through the launcher, from the version, and nothing built.
    expect(cliCalls(harness)).toEqual([
      `${version}|start --base=${realpathSync(harness.stationHome)} --port=18141 --ui-port=18000`,
    ]);
    expect(result.stdout).not.toMatch(
      /Building|Installing Station dependencies/,
    );
  });

  it('bootstraps the pinned Node.js when none is on PATH, and uninstalls with the installed one', () => {
    const harness = archiveHarness(tempDir('station-archive-no-node-'));
    const archive = buildPrebuiltArchive(harness.root, '1.2.3');
    const manifest = archiveManifest(harness, archive);
    // A stand-in for the official distribution: bin/node runs this Node.js
    // and records that it was the one used.
    const { id } = hostTarget();
    const file = `node-v24.21.0-${id}.tar.gz`;
    const distRoot = join(harness.root, 'node-dist');
    const nodeUses = join(harness.root, 'pinned-node-uses');
    executable(
      join(distRoot, 'src', `node-v24.21.0-${id}`, 'bin', 'node'),
      `#!/bin/sh\nprintf 'x' >> '${nodeUses}'\nexec '${process.execPath}' "$@"\n`,
    );
    execFileSync('tar', [
      '-czf',
      join(distRoot, file),
      '-C',
      join(distRoot, 'src'),
      `node-v24.21.0-${id}`,
    ]);
    const digest = createHash('sha256')
      .update(readFileSync(join(distRoot, file)))
      .digest('hex');
    const pristine = readFileSync(installScript, 'utf8');
    const pinLine = new RegExp(
      `(    ${id}\\)\\n      pinned_node_file='${file.replaceAll('.', '\\.')}'\\n      pinned_node_sha256=)[0-9a-f]{64}`,
    );
    expect(pristine).toMatch(pinLine);
    const withPins = (sha256: string) =>
      pristine
        .replace(
          "PINNED_NODE_ORIGIN='https://nodejs.org/dist/v24.21.0/'",
          `PINNED_NODE_ORIGIN='${pathToFileURL(distRoot).href}/'`,
        )
        .replace(pinLine, `$1${sha256}`);
    const script = join(harness.root, 'install-pinned-node.sh');
    const noNode = { PATH: pathWithoutNode(harness.root) };

    // A distribution that does not match its pin is refused before use.
    writeFileSync(script, withPins('0'.repeat(64)));
    const refused = runArchiveInstaller(harness, manifest, [], noNode, script);
    expect(refused.stderr).toContain(
      `${file} does not match its pinned sha256`,
    );
    expect(refused.status).toBe(1);
    expect(existsSync(nodeUses)).toBe(false);
    expect(existsSync(harness.installRoot)).toBe(false);

    writeFileSync(script, withPins(digest));
    const installed = runArchiveInstaller(
      harness,
      manifest,
      [],
      noNode,
      script,
    );
    expect(installed.status, installed.stderr).toBe(0);
    expect(installed.stdout).toContain(
      'Downloading Node.js 24.21.0 to verify this install',
    );
    expect(readFileSync(nodeUses, 'utf8').length).toBeGreaterThan(0);
    expect(cliCalls(harness)[0]).toContain('|start ');

    // Uninstall finds the installed archive's own Node.js: no download.
    rmSync(nodeUses);
    const removed = runArchiveInstaller(
      harness,
      manifest,
      ['uninstall'],
      noNode,
      script,
    );
    expect(removed.status, removed.stderr).toBe(0);
    expect(removed.stdout).not.toContain('Downloading Node.js');
    expect(existsSync(nodeUses)).toBe(false);
    expect(existsSync(harness.installRoot)).toBe(false);
    expect(existsSync(harness.launcher)).toBe(false);
    expect(existsSync(harness.stationHome)).toBe(true);
  });

  it.each([
    {
      name: 'a size the manifest does not sign',
      manifest: (archive: PrebuiltArchive) => ({
        artifact: { size: archive.size + 1 },
      }),
      error: 'bytes; the signed manifest says',
    },
    {
      // curl stops at the signed size instead of downloading the rest.
      name: 'an archive larger than the signed size',
      manifest: (archive: PrebuiltArchive) => ({
        artifact: { size: archive.size - 1 },
      }),
      error: 'is larger than the',
    },
    {
      name: 'a digest the manifest does not sign',
      manifest: () => ({ artifact: { sha256: '0'.repeat(64) } }),
      error: 'the download does not match the signed release',
    },
    {
      name: 'no archive for this host',
      manifest: () => ({
        artifact:
          hostTarget().os === 'darwin'
            ? {
                os: 'linux',
                arch: 'x64',
                name: 'station-server-linux-x64.tar.gz',
              }
            : {
                os: 'darwin',
                arch: 'arm64',
                name: 'station-server-darwin-arm64.tar.gz',
              },
      }),
      error: `this release has no download for this computer (${hostTarget().id})`,
    },
    {
      name: 'a launcher protocol this installer does not write',
      manifest: () => ({ payload: { launcherProtocol: { min: 2, max: 3 } } }),
      error: 'this release needs a newer installer',
    },
    {
      name: 'a missing marker',
      archive: { marker: null },
      error: 'is not a prebuilt Station archive',
    },
    {
      name: 'a wrong marker',
      archive: { marker: 'station-prebuilt-archive-v2\n' },
      error: 'release archive marker is invalid',
    },
    {
      name: 'provenance for another commit',
      archive: { provenance: { sha: 'b'.repeat(40) } },
      error: 'release provenance is invalid',
    },
    {
      name: 'provenance for another ring',
      archive: {
        provenance: {
          channel: 'beta',
          releaseChannel: 'preview',
          prerelease: true,
        },
      },
      error: 'release provenance is invalid',
    },
    {
      name: 'a launcher that misreports its Node.js',
      archive: {
        launcher: `#!/bin/sh\nexec "$(dirname "$0")/../runtime/bin/node" -e 'process.stdout.write(JSON.stringify({ref:"v1.2.3",sha:"${'a'.repeat(40)}",channel:"stable",releaseChannel:"stable",node:"v1.0.0"}))'\n`,
      },
      error: 'did not report itself as Station v1.2.3',
    },
    {
      name: 'a launcher that does not run',
      archive: { launcher: '#!/bin/sh\nexit 3\n' },
      error: 'did not report itself as Station v1.2.3',
    },
  ])('refuses $name and leaves nothing installed', (scenario) => {
    const harness = archiveHarness(tempDir('station-archive-refuse-'));
    const archive = buildPrebuiltArchive(
      harness.root,
      '1.2.3',
      scenario.archive ?? {},
    );
    const result = runArchiveInstaller(
      harness,
      archiveManifest(harness, archive, scenario.manifest?.(archive) ?? {}),
    );
    expect(result.stderr).toContain(scenario.error);
    expect(result.status).toBe(1);
    expect(existsSync(join(harness.installRoot, 'current'))).toBe(false);
    expect(existsSync(join(harness.installRoot, 'versions', '1.2.3'))).toBe(
      false,
    );
    expect(existsSync(harness.launcher)).toBe(false);
    expect(cliCalls(harness)).toEqual([]);
  });

  it('keeps the accepted release raised when its install fails, and a retry of that release is allowed (#187)', () => {
    const harness = archiveHarness(tempDir('station-archive-accepted-fail-'));
    const mark = join(harness.installRoot, '.station-release-accepted.json');
    const first = buildPrebuiltArchive(harness.root, '1.2.3');
    expect(
      runArchiveInstaller(harness, archiveManifest(harness, first)).status,
    ).toBe(0);
    const version = (name: string) =>
      join(realpathSync(harness.installRoot), 'versions', name);

    // 1.2.4 verifies, raises the mark, then does not start: rolled back.
    const failing = buildPrebuiltArchive(harness.root, '1.2.4', {
      failStart: true,
    });
    const failed = runArchiveInstaller(
      harness,
      archiveManifest(harness, failing),
    );
    expect(failed.stderr).toContain(
      'the new release did not start; the previous release was restored',
    );
    expect(failed.status).toBe(1);
    expect(readlinkSync(join(harness.installRoot, 'current'))).toBe(
      version('1.2.3'),
    );
    expect(readFileSync(mark, 'utf8')).toBe(
      `${JSON.stringify({ schemaVersion: 1, releaseChannel: 'stable', version: '1.2.4' })}\n`,
    );

    // A retry of 1.2.4 is not refused by the mark (equal is allowed): a
    // republished 1.2.4 installs without any flag.
    const fixed = buildPrebuiltArchive(harness.root, '1.2.4', {
      variant: 'fixed',
    });
    const retried = runArchiveInstaller(
      harness,
      archiveManifest(harness, fixed),
    );
    expect(retried.status, retried.stderr).toBe(0);
    expect(readlinkSync(join(harness.installRoot, 'current'))).toBe(
      version('1.2.4'),
    );
    expect(existsSync(join(version('1.2.4'), 'variant-fixed'))).toBe(true);
  });

  it('seeds the accepted release from the verified active one when an install predates it (#187)', () => {
    const harness = archiveHarness(tempDir('station-archive-accepted-seed-'));
    const mark = join(harness.installRoot, '.station-release-accepted.json');
    const archive = buildPrebuiltArchive(harness.root, '1.2.3');
    const manifest = archiveManifest(harness, archive);
    expect(runArchiveInstaller(harness, manifest).status).toBe(0);
    rmSync(mark);
    // Not into an install root that fails the owned-root checks (here, it
    // lost its installer marker): nothing to do, and nothing written.
    const marker = join(harness.installRoot, '.station-portable-install-root');
    const markerText = readFileSync(marker, 'utf8');
    chmodSync(marker, 0o600);
    rmSync(marker);
    const unowned = runArchiveInstaller(harness, manifest);
    expect(unowned.status, unowned.stderr).toBe(0);
    expect(unowned.stdout).toContain(
      'Station v1.2.3 is already installed; nothing to do.',
    );
    expect(existsSync(mark)).toBe(false);
    writeFileSync(marker, markerText, { mode: 0o600 });

    const again = runArchiveInstaller(harness, manifest);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain(
      'Station v1.2.3 is already installed; nothing to do.',
    );
    expect(JSON.parse(readFileSync(mark, 'utf8')).version).toBe('1.2.3');
  });

  it('puts the running version back when an explicit same-version replacement does not start', () => {
    const harness = archiveHarness(tempDir('station-archive-replace-'));
    const original = buildPrebuiltArchive(harness.root, '1.2.3', {
      variant: 'A',
    });
    expect(
      runArchiveInstaller(harness, archiveManifest(harness, original)).status,
    ).toBe(0);
    const version = join(
      realpathSync(harness.installRoot),
      'versions',
      '1.2.3',
    );
    const replacement = buildPrebuiltArchive(harness.root, '1.2.3', {
      variant: 'B',
      failStart: true,
    });
    const failed = runArchiveInstaller(
      harness,
      archiveManifest(harness, replacement),
      [],
      { STATION_VERSION: 'v1.2.3', STATION_INSTALL_ALLOW_ROLLBACK: '1' },
    );
    expect(failed.stderr).toContain(
      'the new release did not start; the previous release was restored',
    );
    expect(failed.status).toBe(1);
    // The original bytes are back under the version's own name, current
    // names it, and nothing moved aside is left behind.
    expect(readlinkSync(join(harness.installRoot, 'current'))).toBe(version);
    expect(existsSync(join(version, 'variant-A'))).toBe(true);
    expect(existsSync(join(version, 'variant-B'))).toBe(false);
    expect(readdirSync(dirname(version))).toEqual(['1.2.3']);
    expect(
      readFileSync(join(version, '.station-install-complete'), 'utf8'),
    ).toBe(`${original.sha256}\n`);
    // Stopped for the swap, then the restored original was started again.
    const calls = cliCalls(harness);
    expect(calls.at(-1)).toMatch(new RegExp(`^${version}\\|start `));
    expect(calls.filter((call) => call.includes('|stop '))).toHaveLength(1);
  });

  it('replaces the active version with no host Node.js, and restores it when the replacement does not start', () => {
    const harness = archiveHarness(tempDir('station-archive-replace-no-node-'));
    const original = buildPrebuiltArchive(harness.root, '1.2.3', {
      variant: 'A',
    });
    expect(
      runArchiveInstaller(harness, archiveManifest(harness, original)).status,
    ).toBe(0);
    const version = join(
      realpathSync(harness.installRoot),
      'versions',
      '1.2.3',
    );
    // `station upgrade` on a host without Node.js: the installed archive's
    // Node.js verifies, while the version it lives in is moved aside.
    const noNode = {
      PATH: pathWithoutNode(harness.root),
      STATION_VERSION: 'v1.2.3',
      STATION_INSTALL_ALLOW_ROLLBACK: '1',
    };
    const failing = buildPrebuiltArchive(harness.root, '1.2.3', {
      variant: 'B',
      failStart: true,
    });
    const failed = runArchiveInstaller(
      harness,
      archiveManifest(harness, failing),
      [],
      noNode,
    );
    expect(failed.stdout).not.toContain('Downloading Node.js');
    expect(failed.stderr).toContain(
      'the new release did not start; the previous release was restored',
    );
    expect(failed.status).toBe(1);
    expect(readlinkSync(join(harness.installRoot, 'current'))).toBe(version);
    expect(existsSync(join(version, 'variant-A'))).toBe(true);
    expect(writableEntries(version)).toEqual([]);
    expect(cliCalls(harness).at(-1)).toMatch(
      new RegExp(`^${version}\\|start `),
    );

    const replacement = buildPrebuiltArchive(harness.root, '1.2.3', {
      variant: 'C',
    });
    const replaced = runArchiveInstaller(
      harness,
      archiveManifest(harness, replacement),
      [],
      noNode,
    );
    expect(replaced.status, replaced.stderr).toBe(0);
    expect(readlinkSync(join(harness.installRoot, 'current'))).toBe(version);
    expect(existsSync(join(version, 'variant-C'))).toBe(true);
    expect(writableEntries(version)).toEqual([]);
    // The moved-aside original is the rollback target, and is sealed too.
    const aside = readdirSync(dirname(version)).filter((name) =>
      name.startsWith('1.2.3.replaced.'),
    );
    expect(aside).toHaveLength(1);
    expect(existsSync(join(dirname(version), aside[0], 'variant-A'))).toBe(
      true,
    );
    expect(writableEntries(join(dirname(version), aside[0]))).toEqual([]);
  });

  it('keeps a version it moved aside even when re-sealing it fails', () => {
    const harness = archiveHarness(tempDir('station-archive-reseal-'));
    const original = buildPrebuiltArchive(harness.root, '1.2.3', {
      variant: 'A',
    });
    expect(
      runArchiveInstaller(harness, archiveManifest(harness, original)).status,
    ).toBe(0);
    // A chmod that cannot re-seal a moved-aside version (and only that).
    const realChmod = spawnSync('sh', ['-c', 'command -v chmod'], {
      encoding: 'utf8',
    }).stdout.trim();
    const shim = join(harness.root, 'chmod-shim');
    executable(
      join(shim, 'chmod'),
      `#!/bin/sh\nif [ "$1" = a-w ]; then case "$2" in *.replaced.*) exit 1 ;; esac; fi\nexec '${realChmod}' "$@"\n`,
    );
    const replacement = buildPrebuiltArchive(harness.root, '1.2.3', {
      variant: 'B',
    });
    const replaced = runArchiveInstaller(
      harness,
      archiveManifest(harness, replacement),
      [],
      {
        PATH: `${shim}:${harness.guardedPath}`,
        STATION_VERSION: 'v1.2.3',
        STATION_INSTALL_ALLOW_ROLLBACK: '1',
      },
    );
    expect(replaced.status, replaced.stderr).toBe(0);
    expect(replaced.stderr).toContain('could not make');
    const version = join(
      realpathSync(harness.installRoot),
      'versions',
      '1.2.3',
    );
    expect(readlinkSync(join(harness.installRoot, 'current'))).toBe(version);
    expect(existsSync(join(version, 'variant-B'))).toBe(true);
    const aside = readdirSync(dirname(version)).filter((name) =>
      name.startsWith('1.2.3.replaced.'),
    );
    expect(aside).toHaveLength(1);
    expect(existsSync(join(dirname(version), aside[0], 'variant-A'))).toBe(
      true,
    );
  });

  it('stops downloading a manifest past 1 MiB', () => {
    const harness = archiveHarness(tempDir('station-archive-big-manifest-'));
    const archive = buildPrebuiltArchive(harness.root, '1.2.3');
    const manifest = archiveManifest(harness, archive);
    const control = runArchiveInstaller(harness, manifest, [], {
      STATION_INSTALL_NO_START: '1',
    });
    expect(control.status, control.stderr).toBe(0);
    // The same valid envelope, padded with whitespace past the cap.
    const padded = join(harness.root, 'padded.json');
    writeFileSync(
      padded,
      `${readFileSync(manifest, 'utf8')}${' '.repeat(1024 * 1024)}`,
    );
    const refused = runArchiveInstaller(harness, padded, [], {
      STATION_INSTALL_NO_START: '1',
    });
    expect(refused.stderr).toContain(
      'the public ecosystem manifest is larger than 1 MiB',
    );
    expect(refused.status).toBe(1);
  });

  it('uninstalls a read-only archive install and preserves data', () => {
    const harness = archiveHarness(tempDir('station-archive-uninstall-'));
    const archive = buildPrebuiltArchive(harness.root, '1.2.3');
    const manifest = archiveManifest(harness, archive);
    expect(runArchiveInstaller(harness, manifest).status).toBe(0);
    const version = join(
      realpathSync(harness.installRoot),
      'versions',
      '1.2.3',
    );
    // The documented uninstall runs the installed version's own install.sh.
    const removed = runArchiveInstaller(
      harness,
      manifest,
      ['uninstall'],
      {},
      join(harness.installRoot, 'current', 'install.sh'),
    );
    expect(removed.status, removed.stderr).toBe(0);
    expect(cliCalls(harness).at(-1)).toBe(
      `${version}|stop --base=${realpathSync(harness.stationHome)}`,
    );
    expect(existsSync(harness.installRoot)).toBe(false);
    expect(existsSync(harness.launcher)).toBe(false);
    expect(existsSync(harness.stationHome)).toBe(true);
  });
});

/**
 * #2675 slice C: a Station user service that `station service install` made
 * from this install's active archive runs `<installRoot>/current`, and its
 * manifest in `<home>/service/` records `kind: "archive"` and the install
 * root. The fixture CLI models the service backend (see FAKE_CLI).
 */
describe('archive installs with a Station user service (#2675 slice C)', {
  timeout: MAX_INSTALLER_RUNS_PER_TEST * INSTALLER_RUN_TIMEOUT_MS,
}, () => {
  const tempDir = trackTempDirs();
  const FIRST_SHA = 'a'.repeat(40);
  const NEXT_SHA = 'b'.repeat(40);

  /** v1.2.3 installed, with one service manifest in its home. */
  function installedWithService(
    prefix: string,
    manifest: Record<string, unknown> = {},
    unit: Record<string, unknown> | null = { active: true, sha: FIRST_SHA },
    installEnv: Record<string, string> = {},
  ) {
    const harness = archiveHarness(tempDir(prefix));
    const first = buildPrebuiltArchive(harness.root, '1.2.3');
    const installed = runArchiveInstaller(
      harness,
      archiveManifest(harness, first),
      [],
      installEnv,
    );
    expect(installed.status, installed.stderr).toBe(0);
    const installRoot = realpathSync(harness.installRoot);
    const serviceDir = join(harness.stationHome, 'service');
    mkdirSync(serviceDir, { recursive: true });
    writeFileSync(
      join(serviceDir, 'stable.json'),
      JSON.stringify({
        platform: process.platform,
        instanceId: 'stable',
        kind: 'archive',
        installRoot,
        nodePath: join(installRoot, 'current', 'runtime', 'bin', 'node'),
        repoPath: join(installRoot, 'current'),
        serverPort: 18141,
        uiPort: 18000,
        unitPath: join(harness.root, 'station-stable.unit'),
        ...manifest,
      }),
      { mode: 0o600 },
    );
    const unitFile = `${harness.cliLog}.service-stable`;
    if (unit) writeFileSync(unitFile, JSON.stringify(unit));
    // Only what the upgrade runs is asserted below.
    rmSync(harness.cliLog, { force: true });
    return {
      harness,
      installRoot,
      firstVersion: join(installRoot, 'versions', '1.2.3'),
      nextVersion: join(installRoot, 'versions', '1.2.4'),
      home: realpathSync(harness.stationHome),
      unit: () => JSON.parse(readFileSync(unitFile, 'utf8')),
    };
  }

  function upgradeTo(
    harness: ArchiveHarness,
    options: Parameters<typeof buildPrebuiltArchive>[2] = {},
    env: Record<string, string> = {},
  ) {
    const next = buildPrebuiltArchive(harness.root, '1.2.4', {
      sha: NEXT_SHA,
      ...options,
    });
    return runArchiveInstaller(
      harness,
      archiveManifest(harness, next, { payload: { sourceSha: NEXT_SHA } }),
      [],
      env,
    );
  }

  const service = (verb: string, home: string, extra = '') =>
    `service ${verb} --instance=stable --base=${home}${extra}`;

  it('stops the service with the old CLI, switches current, and starts it as the new release', () => {
    const { harness, installRoot, firstVersion, nextVersion, home, unit } =
      installedWithService('station-service-upgrade-');
    const result = upgradeTo(harness);
    expect(result.status, result.stderr).toBe(0);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(nextVersion);
    expect(cliCalls(harness)).toEqual([
      `${firstVersion}|${service('status', home, ' --json')}`,
      `${firstVersion}|${service('stop', home)}`,
      `${firstVersion}|stop --base=${home}`,
      `${nextVersion}|${service('start', home)}`,
      `${nextVersion}|${service('status', home, ' --json')}`,
    ]);
    // The service is running the new release, and no unsupervised Station
    // was started beside it.
    expect(unit()).toEqual({ active: true, sha: NEXT_SHA });
    expect(existsSync(`${harness.cliLog}.running`)).toBe(false);
    expect(result.stdout).toContain(
      `Station service stable is running v1.2.4; see it with: ${join(realpathSync(harness.binDir), 'station')} service status --instance=stable`,
    );
    expect(result.stdout).not.toContain('Open http://localhost:');
  });

  it('restarts a service on its own ports when the upgrade names none', () => {
    const { harness, installRoot, nextVersion, home, unit } =
      installedWithService('station-service-own-ports-', {
        serverPort: 19141,
        uiPort: 19000,
      });
    const result = upgradeTo(harness);
    expect(result.status, result.stderr).toBe(0);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(nextVersion);
    expect(cliCalls(harness).at(-2)).toBe(
      `${nextVersion}|${service('start', home)}`,
    );
    expect(unit()).toEqual({ active: true, sha: NEXT_SHA });
  });

  it.each([
    {
      name: 'does not start',
      options: { failStart: true },
    },
    {
      name: 'answers as another build',
      options: { serviceSha: 'c'.repeat(40) },
    },
  ])(
    'restores the previous release and restarts the service when the new one $name',
    ({ options }) => {
      const { harness, installRoot, firstVersion, nextVersion, home, unit } =
        installedWithService('station-service-rollback-');
      const statePath = join(installRoot, '.station-release-state.json');
      const stateBefore = readFileSync(statePath, 'utf8');
      const launcherBefore = readFileSync(harness.launcher, 'utf8');
      const result = upgradeTo(harness, options);
      expect(result.stderr).toContain(
        'Station service stable did not come back as v1.2.4; the previous release was restored',
      );
      expect(result.status).toBe(1);
      expect(readlinkSync(join(installRoot, 'current'))).toBe(firstVersion);
      expect(readFileSync(statePath, 'utf8')).toBe(stateBefore);
      expect(readFileSync(harness.launcher, 'utf8')).toBe(launcherBefore);
      // The half-started new generation was stopped by the restored CLI, which
      // then started the service as the previous release.
      expect(cliCalls(harness).slice(-2)).toEqual([
        `${firstVersion}|${service('stop', home)}`,
        `${firstVersion}|${service('start', home)}`,
      ]);
      expect(cliCalls(harness)).toContain(
        `${nextVersion}|${service('start', home)}`,
      );
      expect(unit()).toEqual({ active: true, sha: FIRST_SHA });
      expect(existsSync(`${harness.cliLog}.running`)).toBe(false);
    },
  );

  it('refuses before changing anything when the service backend cannot say whether it runs', () => {
    const { harness, installRoot, firstVersion, home } = installedWithService(
      'station-service-unknown-',
      {},
      { active: null },
    );
    const result = upgradeTo(harness);
    expect(result.stderr).toContain(
      'could not determine whether Station service stable is running; nothing was changed',
    );
    expect(result.status).toBe(1);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(firstVersion);
    expect(cliCalls(harness)).toEqual([
      `${firstVersion}|${service('status', home, ' --json')}`,
    ]);
  });

  it('refuses a port change that would leave the service unit on its recorded ports', () => {
    const { harness, installRoot, firstVersion } = installedWithService(
      'station-service-port-change-',
    );
    const result = upgradeTo(
      harness,
      {},
      { STATION_INSTALL_SERVER_PORT: '19141' },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Station service stable serves server port 18141, not the requested 19141; reinstall it with the intended ports',
    );
    expect(readlinkSync(join(installRoot, 'current'))).toBe(firstVersion);
    expect(cliCalls(harness)).toEqual([]);
  });

  /**
   * The real `station upgrade` (#2675 D), not install.sh alone: the CLI's
   * source bootstrap writes the channel's default ports into
   * STATION_SERVER_PORT/STATION_UI_PORT of every CLI process, and the
   * packaged upgrade re-runs the active version's install.sh from there.
   * Driven through scripts/station-cli.ts so that bootstrap runs, from the
   * active version directory as the installed launcher runs it.
   */
  function stationUpgrade(
    harness: ArchiveHarness,
    cwd: string,
    env: Record<string, string> = {},
  ) {
    const next = buildPrebuiltArchive(harness.root, '1.2.4', {
      sha: NEXT_SHA,
    });
    const manifest = archiveManifest(harness, next, {
      payload: { sourceSha: NEXT_SHA },
    });
    const {
      STATION_CHANNEL: _channel,
      STATION_SERVER_PORT: _serverPort,
      STATION_PORT: _port,
      STATION_UI_PORT: _uiPort,
      STATION_CONSENT_PORT: _consentPort,
      STATION_INSTANCE_ID: _instance,
      STATION_INSTALL_SERVER_PORT: _installServerPort,
      STATION_INSTALL_UI_PORT: _installUiPort,
      ...inherited
    } = process.env;
    return spawnSync(
      process.execPath,
      [
        join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
        join(repoRoot, 'scripts', 'station-cli.ts'),
        'upgrade',
      ],
      {
        cwd,
        encoding: 'utf8',
        timeout: 2 * INSTALLER_RUN_TIMEOUT_MS,
        windowsHide: true,
        env: {
          ...inherited,
          PATH: harness.guardedPath,
          HOME: harness.home,
          GH_TOKEN: '',
          GITHUB_TOKEN: '',
          // What the installed launcher exports on every command.
          STATION_CHANNEL: 'stable',
          STATION_ROOT: harness.stationRoot,
          STATION_HOME: harness.stationHome,
          STATION_INSTALL_ROOT: harness.installRoot,
          STATION_BIN_DIR: harness.binDir,
          STATION_VERSION: '',
          STATION_INSTALL_ALLOW_ROLLBACK: '',
          STATION_INSTALL_PUBLIC_MANIFEST_URL: pathToFileURL(manifest).href,
          STATION_INSTALL_MANIFEST_PUBLIC_KEY_URL: pathToFileURL(
            harness.publicKeyPath,
          ).href,
          STATION_INSTALL_ALLOW_INSECURE_TEST_URLS: '1',
          STATION_FIXTURE_CLI_LOG: harness.cliLog,
          ...env,
        },
      },
    );
  }

  const customPorts = {
    STATION_INSTALL_SERVER_PORT: '43141',
    STATION_INSTALL_UI_PORT: '43000',
  };

  it('station upgrade keeps a service on the recorded custom ports, not the bootstrap defaults', () => {
    const { harness, installRoot, firstVersion, nextVersion, home, unit } =
      installedWithService(
        'station-cli-upgrade-ports-',
        { serverPort: 43141, uiPort: 43000 },
        undefined,
        customPorts,
      );
    const statePath = join(installRoot, '.station-release-state.json');
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({
      schemaVersion: 4,
      serverPort: 43141,
      uiPort: 43000,
    });
    const result = stationUpgrade(harness, firstVersion);
    expect(result.stderr).not.toContain('not the requested');
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(nextVersion);
    expect(cliCalls(harness).at(-2)).toBe(
      `${nextVersion}|${service('start', home)}`,
    );
    expect(unit()).toEqual({ active: true, sha: NEXT_SHA });
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({
      serverPort: 43141,
      uiPort: 43000,
    });
  });

  it('station upgrade of an install with no service starts the new version on the recorded custom ports', () => {
    const harness = archiveHarness(tempDir('station-cli-upgrade-no-service-'));
    const first = buildPrebuiltArchive(harness.root, '1.2.3');
    const installed = runArchiveInstaller(
      harness,
      archiveManifest(harness, first),
      [],
      customPorts,
    );
    expect(installed.status, installed.stderr).toBe(0);
    const installRoot = realpathSync(harness.installRoot);
    const firstVersion = join(installRoot, 'versions', '1.2.3');
    const nextVersion = join(installRoot, 'versions', '1.2.4');
    const statePath = join(installRoot, '.station-release-state.json');
    rmSync(harness.cliLog, { force: true });

    const result = stationUpgrade(harness, firstVersion);
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(nextVersion);
    const home = realpathSync(harness.stationHome);
    expect(cliCalls(harness).at(-1)).toBe(
      `${nextVersion}|start --base=${home} --port=43141 --ui-port=43000`,
    );
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({
      serverPort: 43141,
      uiPort: 43000,
    });
    expect(result.stdout).toContain('Open http://localhost:43000');
  });

  it("station upgrade still hands the installer the caller's own install port", () => {
    const { harness, installRoot, firstVersion } = installedWithService(
      'station-cli-upgrade-port-change-',
      { serverPort: 43141, uiPort: 43000 },
      undefined,
      customPorts,
    );
    const result = stationUpgrade(harness, firstVersion, {
      STATION_INSTALL_SERVER_PORT: '19141',
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      'Station service stable serves server port 43141, not the requested 19141; reinstall it with the intended ports',
    );
    expect(readlinkSync(join(installRoot, 'current'))).toBe(firstVersion);
  });

  describe('while a service with another data folder runs from the installation', () => {
    /** Installed, and Station's launcher (`holder`) runs a service elsewhere. */
    function launcherElsewhere(prefix: string, holder: number) {
      const installed = installedWithService(prefix);
      rmSync(join(installed.harness.stationHome, 'service'), {
        recursive: true,
      });
      const runtime = join(installed.installRoot, 'runtime');
      mkdirSync(runtime, { recursive: true, mode: 0o700 });
      writeFileSync(
        join(runtime, 'service-state.json'),
        JSON.stringify({ protocol: 1, activeVersion: '1.2.3' }),
        { mode: 0o600 },
      );
      copyFileSync(
        join(installed.firstVersion, 'bin', 'station-launcher.mjs'),
        join(runtime, 'station-launcher.mjs'),
      );
      const lock = join(runtime, 'service-state.lock');
      writeFileSync(lock, JSON.stringify({ pid: holder }), { mode: 0o600 });
      return { ...installed, lock };
    }
    const processes: ChildProcess[] = [];
    afterEach(() => {
      for (const child of processes.splice(0)) child.kill('SIGKILL');
    });

    it.each(['upgrade', 'uninstall'])(
      '%s changes nothing, names the service and says what to do',
      (action) => {
        const other = join(tempDir('station-other-home-'), "Sam's data");
        const child = spawn(
          process.execPath,
          [
            '-e',
            'setInterval(() => {}, 1000)',
            '--',
            'service',
            'run',
            '--instance=stable',
            `--base=${other}`,
            '--port=43141',
          ],
          { stdio: 'ignore', windowsHide: true },
        );
        processes.push(child);
        const { harness, installRoot, firstVersion, unit } = launcherElsewhere(
          'station-service-elsewhere-',
          child.pid as number,
        );
        const result =
          action === 'upgrade'
            ? stationUpgrade(harness, firstVersion, { STATION_HOME: other })
            : runArchiveInstaller(harness, '', ['uninstall']);
        const told = `${result.stdout}${result.stderr}`;
        expect(result.status, told).toBe(1);
        expect(told).toContain('with another data folder than');
        expect(told).toContain(
          `--instance=stable --base=${posixShellLiteral(other).replaceAll(`'"'"'`, `'\\''`)}`,
        );
        expect(told).toContain(
          action === 'upgrade'
            ? 'choose Check for server updates in Settings > Advanced > System'
            : 'service uninstall --instance=stable',
        );
        // No Station stopped or started, and the running version still there.
        expect(cliCalls(harness)).toEqual([]);
        expect(readlinkSync(join(installRoot, 'current'))).toBe(firstVersion);
        expect(unit()).toEqual({ active: true, sha: FIRST_SHA });
      },
    );

    it.each([
      ['this data folder', true],
      ['no data folder that it tells', false],
    ])(
      'claims no other data folder when the launcher runs with %s',
      (_name, tells) => {
        const { harness, installRoot, firstVersion } = launcherElsewhere(
          'station-launcher-unlisted-',
          0,
        );
        const child = spawn(
          process.execPath,
          [
            '-e',
            'setInterval(() => {}, 1000)',
            '--',
            ...(tells
              ? [
                  'service',
                  'run',
                  '--instance=stable',
                  `--base=${harness.stationHome}`,
                  '--port=43141',
                ]
              : []),
          ],
          { stdio: 'ignore', windowsHide: true },
        );
        processes.push(child);
        writeFileSync(
          join(installRoot, 'runtime', 'service-state.lock'),
          JSON.stringify({ pid: child.pid }),
        );
        for (const [result, nothing, helps] of [
          [
            upgradeTo(harness),
            'Nothing was changed',
            'choose Check for server updates in Settings > Advanced > System',
          ],
          [
            runArchiveInstaller(harness, '', ['uninstall']),
            'Nothing was removed',
            'service uninstall --instance=<name> --base=<its data folder>',
          ],
        ] as const) {
          expect(result.status).toBe(1);
          expect(result.stderr).toMatch(
            new RegExp(
              `another Station launcher runs from this installation, and no service in .+ belongs to it\\. ${nothing}\\. Stop it and try again\\.`,
            ),
          );
          expect(result.stderr).toContain(helps);
          expect(result.stderr).not.toContain('with another data folder than');
        }
        expect(cliCalls(harness)).toEqual([]);
        expect(readlinkSync(join(installRoot, 'current'))).toBe(firstVersion);
      },
    );

    it.each([
      ['empty', ''],
      ['cut off', '{"pid":'],
      ['without a process', '{"pid":0}'],
      ['not readable', null],
    ])(
      'stops when the lock is there but tells nothing (%s), and goes on once it is gone',
      (_name, text) => {
        const { harness, installRoot, firstVersion, nextVersion, lock } =
          launcherElsewhere('station-service-damaged-lock-', process.pid);
        if (text === null) {
          // Also refused to an administrator, unlike a file without rights.
          rmSync(lock);
          mkdirSync(lock);
        } else writeFileSync(lock, text);
        for (const [result, nothing] of [
          [upgradeTo(harness), 'Nothing was changed'],
          [
            runArchiveInstaller(harness, '', ['uninstall']),
            'Nothing was removed',
          ],
        ] as const) {
          expect(result.status).toBe(1);
          expect(result.stderr).toContain(
            `${lock} can't be read or is damaged. ${nothing}. If no Station service is running, delete that file and try again`,
          );
        }
        expect(readlinkSync(join(installRoot, 'current'))).toBe(firstVersion);
        expect(cliCalls(harness)).toEqual([]);
        rmSync(lock, { recursive: true });
        const result = upgradeTo(harness);
        expect(result.status, result.stderr).toBe(0);
        expect(readlinkSync(join(installRoot, 'current'))).toBe(nextVersion);
      },
    );

    it('goes on when the lock was left by a process that is gone', () => {
      const { harness, installRoot, nextVersion, lock } = launcherElsewhere(
        'station-service-left-lock-',
        process.pid,
      );
      utimesSync(lock, new Date(0), new Date(0));
      const result = upgradeTo(harness);
      expect(result.status, result.stderr).toBe(0);
      expect(readlinkSync(join(installRoot, 'current'))).toBe(nextVersion);
    });
  });

  it('compares only the port that was named explicitly', () => {
    const { harness, installRoot, nextVersion, unit } = installedWithService(
      'station-service-one-port-',
      { uiPort: 19000 },
    );
    // The UI port resolves to the recorded 18000, which the unit does not
    // serve; it was not named, so it does not constrain the unit.
    const result = upgradeTo(
      harness,
      {},
      { STATION_INSTALL_SERVER_PORT: '18141' },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(nextVersion);
    expect(unit()).toEqual({ active: true, sha: NEXT_SHA });
  });

  it('refuses a service that records this install root but runs a version directory', () => {
    const { harness, installRoot, firstVersion } = installedWithService(
      'station-service-version-dir-',
    );
    const manifestPath = join(harness.stationHome, 'service', 'stable.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        ...JSON.parse(readFileSync(manifestPath, 'utf8')),
        repoPath: firstVersion,
      }),
    );
    const result = upgradeTo(harness);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `Station service stable records this install root but runs ${firstVersion}, not its current`,
    );
    expect(readlinkSync(join(installRoot, 'current'))).toBe(firstVersion);
    expect(cliCalls(harness)).toEqual([]);
  });

  // systemd reports a unit that was stopped, and one waiting out RestartSec
  // after a crash, alike: not active, but registered. Either may come up on
  // its own, so no separate Station may start beside it.
  it('stops a registered unit that is not running, switches, and starts no Station beside it', () => {
    const { harness, installRoot, nextVersion, firstVersion, home, unit } =
      installedWithService('station-service-inactive-', {}, { active: false });
    const result = upgradeTo(harness);
    expect(result.status, result.stderr).toBe(0);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(nextVersion);
    expect(cliCalls(harness)).toEqual([
      `${firstVersion}|${service('status', home, ' --json')}`,
      `${firstVersion}|${service('stop', home)}`,
      `${firstVersion}|stop --base=${home}`,
    ]);
    expect(unit().active).toBe(false);
    expect(existsSync(`${harness.cliLog}.running`)).toBe(false);
    expect(result.stdout).toContain(
      `Station service stable was not running and was left stopped; start it with: ${join(realpathSync(harness.binDir), 'station')} service start --instance=stable`,
    );
    expect(result.stdout).not.toContain('Open http://localhost:');
  });

  it('treats a manifest whose unit is gone as no service, and starts Station as before', () => {
    const { harness, nextVersion, firstVersion, home } = installedWithService(
      'station-service-gone-',
      {},
      { active: false, present: false },
    );
    const result = upgradeTo(harness);
    expect(result.status, result.stderr).toBe(0);
    expect(cliCalls(harness)).toEqual([
      `${firstVersion}|${service('status', home, ' --json')}`,
      `${firstVersion}|stop --base=${home}`,
      `${nextVersion}|start --base=${home} --port=18141 --ui-port=18000`,
    ]);
  });

  it('stops a running service and leaves it stopped under STATION_INSTALL_NO_START=1', () => {
    const { harness, installRoot, nextVersion, firstVersion, home, unit } =
      installedWithService('station-service-no-start-');
    const result = upgradeTo(harness, {}, { STATION_INSTALL_NO_START: '1' });
    expect(result.status, result.stderr).toBe(0);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(nextVersion);
    expect(result.stdout).toContain(
      `Station service stable was stopped for the switch; start it with: ${join(realpathSync(harness.binDir), 'station')} service start --instance=stable`,
    );
    expect(cliCalls(harness)).toEqual([
      `${firstVersion}|${service('status', home, ' --json')}`,
      `${firstVersion}|${service('stop', home)}`,
      `${firstVersion}|stop --base=${home}`,
    ]);
    expect(unit()).toEqual({ active: false });
  });

  it.each([
    {
      name: 'a source service',
      manifest: { kind: 'source', installRoot: undefined },
    },
    {
      name: "another install root's service",
      manifest: { installRoot: '/nonexistent/installs/stable' },
    },
    {
      name: "another platform's service",
      manifest: { platform: process.platform === 'linux' ? 'darwin' : 'linux' },
    },
  ])('treats $name as none of its own', ({ manifest }) => {
    const { harness, nextVersion, firstVersion, home, unit } =
      installedWithService('station-service-foreign-', manifest);
    const result = upgradeTo(harness);
    expect(result.status, result.stderr).toBe(0);
    expect(cliCalls(harness)).toEqual([
      `${firstVersion}|stop --base=${home}`,
      `${nextVersion}|start --base=${home} --port=18141 --ui-port=18000`,
    ]);
    expect(unit()).toEqual({ active: true, sha: FIRST_SHA });
  });

  it('refuses when a service manifest cannot be read', () => {
    const { harness, installRoot, firstVersion } = installedWithService(
      'station-service-corrupt-',
    );
    writeFileSync(join(harness.stationHome, 'service', 'other.json'), '{');
    const result = upgradeTo(harness);
    expect(result.stderr).toContain('unreadable Station service manifest');
    expect(result.status).toBe(1);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(firstVersion);
    expect(cliCalls(harness)).toEqual([]);
  });

  it('refuses to uninstall while a service runs the install, and removes nothing', () => {
    const { harness, installRoot } = installedWithService(
      'station-service-uninstall-',
    );
    const removed = runArchiveInstaller(
      harness,
      join(harness.root, 'unused-manifest.json'),
      ['uninstall'],
      {},
      join(installRoot, 'current', 'install.sh'),
    );
    expect(removed.stderr).toContain(
      `Station service(s) stable run this install; remove each first with: ${join(realpathSync(harness.binDir), 'station')} service uninstall --instance=<name>. Nothing was removed`,
    );
    expect(removed.status).toBe(1);
    expect(existsSync(join(installRoot, 'current'))).toBe(true);
    expect(existsSync(harness.launcher)).toBe(true);
    expect(cliCalls(harness)).toEqual([]);
  });
});

describe('install ports (#2675 slice C)', {
  timeout: MAX_INSTALLER_RUNS_PER_TEST * INSTALLER_RUN_TIMEOUT_MS,
}, () => {
  const tempDir = trackTempDirs();

  it('records the ports it started on, and an upgrade that names none keeps them', () => {
    const harness = archiveHarness(tempDir('station-install-ports-'));
    const first = buildPrebuiltArchive(harness.root, '1.2.3');
    const installed = runArchiveInstaller(
      harness,
      archiveManifest(harness, first),
      [],
      {
        STATION_INSTALL_SERVER_PORT: '19141',
        STATION_INSTALL_UI_PORT: '19000',
      },
    );
    expect(installed.status, installed.stderr).toBe(0);
    const installRoot = realpathSync(harness.installRoot);
    const state = () =>
      JSON.parse(
        readFileSync(join(installRoot, '.station-release-state.json'), 'utf8'),
      );
    expect(state()).toMatchObject({ serverPort: 19141, uiPort: 19000 });
    const home = realpathSync(harness.stationHome);

    const next = buildPrebuiltArchive(harness.root, '1.2.4');
    const upgraded = runArchiveInstaller(
      harness,
      archiveManifest(harness, next),
    );
    expect(upgraded.status, upgraded.stderr).toBe(0);
    expect(cliCalls(harness).at(-1)).toBe(
      `${join(installRoot, 'versions', '1.2.4')}|start --base=${home} --port=19141 --ui-port=19000`,
    );
    expect(state()).toMatchObject({ serverPort: 19141, uiPort: 19000 });

    // An explicit port still wins, and is what the next upgrade keeps.
    const third = buildPrebuiltArchive(harness.root, '1.2.5');
    const moved = runArchiveInstaller(
      harness,
      archiveManifest(harness, third),
      [],
      { STATION_INSTALL_SERVER_PORT: '20141' },
    );
    expect(moved.status, moved.stderr).toBe(0);
    expect(cliCalls(harness).at(-1)).toBe(
      `${join(installRoot, 'versions', '1.2.5')}|start --base=${home} --port=20141 --ui-port=19000`,
    );
    expect(state()).toMatchObject({ serverPort: 20141, uiPort: 19000 });
  });

  it.each(['0', '65536', 'abc', '08141'])(
    'refuses the port %s before installing anything',
    (port) => {
      const harness = archiveHarness(tempDir('station-install-bad-port-'));
      const archive = buildPrebuiltArchive(harness.root, '1.2.3');
      const result = runArchiveInstaller(
        harness,
        archiveManifest(harness, archive),
        [],
        { STATION_INSTALL_SERVER_PORT: port },
      );
      expect(result.stderr).toContain(`invalid Station port: ${port}`);
      expect(result.status).toBe(1);
      expect(existsSync(harness.installRoot)).toBe(false);
    },
  );
});

describe('installs from a managed mirror (#4522)', {
  timeout: MAX_INSTALLER_RUNS_PER_TEST * INSTALLER_RUN_TIMEOUT_MS,
}, () => {
  const tempDir = trackTempDirs();
  const DEFAULT_BASE =
    'https://github.com/kontourai/station/releases/download/';

  /** A mirror of the release download tree holding one signed release. */
  function mirrorFixture(
    prefix: string,
    artifactUrl?: (name: string) => string,
  ) {
    const harness = archiveHarness(tempDir(prefix));
    const archive = buildPrebuiltArchive(harness.root, '1.2.3');
    const mirror = join(harness.root, 'mirror');
    mkdirSync(join(mirror, 'v1.2.3'), { recursive: true });
    mkdirSync(join(mirror, 'portable-stable'), { recursive: true });
    copyFileSync(archive.archive, join(mirror, 'v1.2.3', archive.name));
    const signed = archiveManifest(harness, archive, {
      artifact: {
        url:
          artifactUrl?.(archive.name) ??
          `${DEFAULT_BASE}v1.2.3/${archive.name}`,
      },
    });
    const manifest = join(
      mirror,
      'portable-stable',
      'station-portable-stable-manifest.json',
    );
    copyFileSync(signed, manifest);
    // The default location never holds the archive here, so a download from
    // it could not succeed.
    rmSync(archive.archive);
    return {
      harness,
      manifest,
      mirrorUrl: pathToFileURL(mirror).href,
    };
  }

  it('downloads the signed archive from the mirror, by tag and file name', () => {
    const { harness, manifest, mirrorUrl } = mirrorFixture(
      'station-mirror-install-',
    );
    const result = runArchiveInstaller(harness, manifest, [], {
      STATION_INSTALL_MIRROR_URL: mirrorUrl,
    });
    expect(result.status, result.stderr).toBe(0);
    const installRoot = realpathSync(harness.installRoot);
    expect(
      existsSync(
        join(installRoot, 'versions', '1.2.3', '.station-install-complete'),
      ),
    ).toBe(true);
  });

  it('refuses an archive outside the release download tree, and a manifest from elsewhere', () => {
    const outside = mirrorFixture(
      'station-mirror-outside-',
      (name) => `https://downloads.example.invalid/v1.2.3/${name}`,
    );
    const refused = runArchiveInstaller(outside.harness, outside.manifest, [], {
      STATION_INSTALL_MIRROR_URL: outside.mirrorUrl,
    });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain(
      'the signed manifest names an archive outside the release download tree',
    );

    const elsewhere = mirrorFixture('station-mirror-manifest-');
    const result = runArchiveInstaller(
      elsewhere.harness,
      elsewhere.manifest,
      [],
      {
        STATION_INSTALL_MIRROR_URL: `${elsewhere.mirrorUrl}-other/`,
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      'the signed manifest must come from the mirror',
    );
    expect(existsSync(join(elsewhere.harness.installRoot, 'current'))).toBe(
      false,
    );
  });
  /**
   * The mirror over http on two loopback ports: `/m/` (the mirror) and `/n/`
   * both serve the mirror tree, and each path in `redirects` answers 302 to
   * `/n/<same path>` on the mirror's port (`same`) or the other port
   * (`other`), or to a Location template where `{a}` is the mirror's port,
   * `{b}` the other port and `{rest}` the path. `otherHits()` counts every
   * request the other port received. A separate process, because the
   * installer runs under spawnSync, which blocks this one.
   */
  const servers: ChildProcess[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.kill();
  });
  async function serveMirror(
    root: string,
    redirects: Record<string, string>,
  ): Promise<{
    mirrorUrl: string;
    manifestUrl: string;
    otherHits: () => Promise<number>;
  }> {
    const script = join(tempDir('station-mirror-server-'), 'server.cjs');
    writeFileSync(
      script,
      `const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const [root, redirectsJson] = process.argv.slice(2);
const redirects = JSON.parse(redirectsJson);
const ports = {};
let otherHits = 0;
const handler = (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.socket.localPort === ports.b) otherHits += 1;
  else if (url.pathname === '/other-hits') return res.end(String(otherHits));
  const rest = url.pathname.replace(/^\\/(m|n)\\//, '');
  if (url.pathname.startsWith('/m/') && redirects[rest]) {
    const template = redirects[rest] === 'same'
      ? 'http://127.0.0.1:{a}/n/{rest}'
      : redirects[rest] === 'other'
        ? 'http://127.0.0.1:{b}/n/{rest}'
        : redirects[rest];
    const location = template.replaceAll('{a}', ports.a).replaceAll('{b}', ports.b).replaceAll('{rest}', rest);
    res.writeHead(302, { location });
    return res.end();
  }
  const file = path.join(root, rest);
  if (!/^\\/(m|n)\\//.test(url.pathname) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-length': fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
};
const a = http.createServer(handler).listen(0, '127.0.0.1', () => {
  ports.a = a.address().port;
  const b = http.createServer(handler).listen(0, '127.0.0.1', () => {
    ports.b = b.address().port;
    process.stdout.write(JSON.stringify(ports) + '\\n');
  });
});
`,
    );
    const server = spawn(
      process.execPath,
      [script, root, JSON.stringify(redirects)],
      { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
    );
    servers.push(server);
    const ports = await new Promise<{ a: number }>((resolvePorts, reject) => {
      let out = '';
      server.stdout?.on('data', (chunk) => {
        out += chunk;
        if (out.includes('\n')) resolvePorts(JSON.parse(out));
      });
      server.once('exit', () => reject(new Error('mirror server exited')));
    });
    const mirrorUrl = `http://127.0.0.1:${ports.a}/m/`;
    return {
      mirrorUrl,
      manifestUrl: `${mirrorUrl}portable-stable/station-portable-stable-manifest.json`,
      otherHits: async () =>
        Number(
          await (await fetch(`http://127.0.0.1:${ports.a}/other-hits`)).text(),
        ),
    };
  }

  it('follows a redirect only within the mirror’s origin, for the manifest and the archive', async () => {
    const MANIFEST_PATH =
      'portable-stable/station-portable-stable-manifest.json';
    const archiveName = (root: string) =>
      readdirSync(join(root, 'mirror', 'v1.2.3'))[0] as string;

    // Same origin: both hops are followed and the release installs.
    const followed = mirrorFixture('station-mirror-redirect-same-');
    const sameServer = await serveMirror(
      join(followed.harness.root, 'mirror'),
      {
        [MANIFEST_PATH]: 'same',
        [`v1.2.3/${archiveName(followed.harness.root)}`]: 'same',
      },
    );
    const installed = runArchiveInstaller(
      followed.harness,
      followed.manifest,
      [],
      {
        STATION_INSTALL_MIRROR_URL: sameServer.mirrorUrl,
        STATION_INSTALL_PUBLIC_MANIFEST_URL: sameServer.manifestUrl,
      },
    );
    expect(installed.status, installed.stderr).toBe(0);
    expect(
      existsSync(
        join(
          realpathSync(followed.harness.installRoot),
          'versions',
          '1.2.3',
          '.station-install-complete',
        ),
      ),
    ).toBe(true);

    // Another port on the same host is another origin: refused, for the
    // archive and for the manifest, and nothing is installed.
    for (const escaping of ['archive', 'manifest'] as const) {
      const fixture = mirrorFixture(`station-mirror-redirect-${escaping}-`);
      const server = await serveMirror(join(fixture.harness.root, 'mirror'), {
        [escaping === 'manifest'
          ? MANIFEST_PATH
          : `v1.2.3/${archiveName(fixture.harness.root)}`]: 'other',
      });
      const refused = runArchiveInstaller(
        fixture.harness,
        fixture.manifest,
        [],
        {
          STATION_INSTALL_MIRROR_URL: server.mirrorUrl,
          STATION_INSTALL_PUBLIC_MANIFEST_URL: server.manifestUrl,
        },
      );
      expect(refused.status, escaping).not.toBe(0);
      expect(refused.stderr).toContain(
        "a download redirected outside the managed policy's mirror",
      );
      expect(refused.stderr).not.toContain(server.mirrorUrl);
      expect(existsSync(join(fixture.harness.installRoot, 'current'))).toBe(
        false,
      );
    }
  });

  // #4522 round 2: Node's URL parser and curl must never read one Location
  // two ways. `\` is a path separator to Node but part of a user name to
  // curl, so the first form below looked like the mirror to the check while
  // curl contacted the other port. Each form is refused for the manifest and
  // the archive, and the other port is never contacted.
  it.each([
    [
      'a backslash before @ (the reported repro)',
      'http://127.0.0.1:{a}\\@127.0.0.1:{b}/n/{rest}',
    ],
    ['a backslash in the path', 'http://127.0.0.1:{a}/n\\..\\{rest}'],
    ['a user name on the mirror origin', 'http://user@127.0.0.1:{a}/n/{rest}'],
    // curl decodes a percent-encoded host itself (`127.0.0.%31` reaches the
    // check as `127.0.0.1`), but passes `%40` through verbatim.
    [
      'a percent-encoded @ in the authority',
      'http://127.0.0.1:{b}%40127.0.0.1:{a}/n/{rest}',
    ],
    ['a space in the path', 'http://127.0.0.1:{a}/n/ {rest}'],
    ['a tab', 'http://127.0.0.1:{a}\t@127.0.0.1:{b}/n/{rest}'],
  ])(
    'refuses a redirect with %s, for the manifest and the archive',
    async (_name, location) => {
      const MANIFEST_PATH =
        'portable-stable/station-portable-stable-manifest.json';
      for (const escaping of ['manifest', 'archive'] as const) {
        const fixture = mirrorFixture(`station-mirror-ambiguous-${escaping}-`);
        const archive = readdirSync(
          join(fixture.harness.root, 'mirror', 'v1.2.3'),
        )[0] as string;
        const server = await serveMirror(join(fixture.harness.root, 'mirror'), {
          [escaping === 'manifest' ? MANIFEST_PATH : `v1.2.3/${archive}`]:
            location,
        });
        const refused = runArchiveInstaller(
          fixture.harness,
          fixture.manifest,
          [],
          {
            STATION_INSTALL_MIRROR_URL: server.mirrorUrl,
            STATION_INSTALL_PUBLIC_MANIFEST_URL: server.manifestUrl,
          },
        );
        expect(refused.status, `${escaping}: ${refused.stderr}`).not.toBe(0);
        expect(refused.stderr, escaping).toContain(
          "a download redirected outside the managed policy's mirror or to a URL that is not plain",
        );
        expect(await server.otherHits(), escaping).toBe(0);
        expect(existsSync(join(fixture.harness.installRoot, 'current'))).toBe(
          false,
        );
      }
    },
  );

  it('refuses a first download URL that is not plain, before contacting anything', async () => {
    const fixture = mirrorFixture('station-mirror-ambiguous-first-');
    const server = await serveMirror(join(fixture.harness.root, 'mirror'), {});
    const port = new URL(server.mirrorUrl).port;
    const refused = runArchiveInstaller(fixture.harness, fixture.manifest, [], {
      STATION_INSTALL_MIRROR_URL: server.mirrorUrl,
      // Starts with the mirror's text, so it passes the prefix check.
      STATION_INSTALL_PUBLIC_MANIFEST_URL: `${server.mirrorUrl}x\\@127.0.0.1:${port}/n/portable-stable/station-portable-stable-manifest.json`,
    });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain(
      "a download URL is outside the managed policy's mirror or is not a plain URL",
    );
  });
});
