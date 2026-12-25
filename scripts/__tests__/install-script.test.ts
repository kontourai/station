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
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { canonicalJson } from '../lib/canonical-json.mjs';
import {
  buildPrebuiltArchive,
  hostTarget,
  type PrebuiltArchive,
  renameGuardedNode,
  signArchiveManifest,
} from './fixtures/prebuilt-archive.js';

const repoRoot = resolve(import.meta.dirname, '../..');
const installScript = join(repoRoot, 'install.sh');
const roots: string[] = [];

/** The bound on one installer run; a hung install fails here. */
const INSTALLER_RUN_TIMEOUT_MS = 15_000;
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

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function executable(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  chmodSync(path, 0o755);
}

function makeFixtureArchive(
  root: string,
  id = 'a',
  failStart = false,
  failStop = false,
  releaseChannel: 'stable' | 'preview' = 'stable',
  provenanceSchema: 2 | 3 = 2,
  releaseTag = releaseChannel === 'preview' ? 'v0.1.0-preview.1' : 'v0.1.0',
): {
  archive: string;
  checksum: string;
  log: string;
  fakeBin: string;
  manifest: string;
  ghLog: string;
} {
  const source = join(root, 'source', 'station');
  const fakeBin = join(root, 'fake-bin');
  const log = join(root, 'station.log');
  mkdirSync(source, { recursive: true });
  writeFileSync(
    join(source, 'package.json'),
    JSON.stringify({
      name: 'station-installer-fixture',
      version: '0.1.0',
      packageManager: 'pnpm@11.25.0',
      scripts: {
        'dependencies:ci': 'node scripts/dependency-lifecycle.mjs ci',
      },
    }),
  );
  writeFileSync(join(source, 'pnpm-lock.yaml'), '{}\n');
  writeFileSync(join(source, 'pnpm-workspace.yaml'), 'packages: []\n');
  writeFileSync(
    join(source, '.station-release.json'),
    `${JSON.stringify({
      schemaVersion: provenanceSchema,
      sha: id.repeat(40),
      ...(provenanceSchema === 3
        ? { version: releaseTag.slice(1).replace(/-rc\.[1-9][0-9]*$/, '') }
        : { ref: releaseTag }),
      createdAt: '2026-07-22T00:00:00.000Z',
      channel:
        provenanceSchema === 2 && releaseChannel === 'preview'
          ? 'beta'
          : releaseChannel,
      releaseChannel,
      prerelease: releaseChannel === 'preview',
    })}\n`,
  );
  executable(
    join(source, 'station'),
    `#!/bin/sh
if [ "\${STATION_TEST_REQUIRE_NO_GITHUB_TOKEN:-0}" = 1 ] &&
  [ -n "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}" ]; then exit 92; fi
if [ "\${STATION_TEST_REQUIRE_NO_GITHUB_TOKEN:-0}" = 1 ] &&
  gh auth token >/dev/null 2>&1; then exit 94; fi
if [ -n "\${STATION_TEST_AUTH_CONFIG_PATH:-}" ] &&
  [ -e "$(cat "$STATION_TEST_AUTH_CONFIG_PATH")" ]; then exit 93; fi
if [ -n "\${STATION_TEST_ENV_LOG:-}" ]; then
  printf '%s|%s|%s\\n' "\${STATION_ROOT:-}" "\${STATION_HOME:-}" "\${STATION_INSTALL_ROOT:-}" > "$STATION_TEST_ENV_LOG"
fi
if [ -n "\${STATION_TEST_IDENTITY_LOG:-}" ]; then
  # The real launcher runs the CLI from its physical directory (cd -P), and
  # that directory is part of the lifecycle instance id.
  printf '%s|%s\\n' "$(cd -P "$(dirname "$0")" && pwd)" "$*" >> "$STATION_TEST_IDENTITY_LOG"
fi
if [ "$1" = build ] && [ "\${STATION_TEST_BUILD_FAIL:-0}" = 1 ]; then exit 1; fi
if [ "$1" = start ] && [ -f "$STATION_TEST_RUNNING" ]; then exit 0; fi
printf "%s\\n" "$*" >> "$STATION_TEST_LOG"
${failStart ? 'if [ "$1" = start ]; then exit 1; fi' : ''}
${failStop ? 'if [ "$1" = stop ]; then exit 1; fi' : ''}
if [ "$1" = start ]; then touch "$STATION_TEST_RUNNING"; fi
if [ "$1" = stop ]; then rm -f "$STATION_TEST_RUNNING"; fi
`,
  );
  executable(
    join(fakeBin, 'npm'),
    `#!/bin/sh
if [ "\${STATION_TEST_REQUIRE_NO_GITHUB_TOKEN:-0}" = 1 ] &&
  [ -n "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}" ]; then exit 92; fi
if [ "\${STATION_TEST_REQUIRE_NO_GITHUB_TOKEN:-0}" = 1 ] &&
  gh auth token >/dev/null 2>&1; then exit 94; fi
if [ -n "\${STATION_TEST_AUTH_CONFIG_PATH:-}" ] &&
  [ -e "$(cat "$STATION_TEST_AUTH_CONFIG_PATH")" ]; then exit 93; fi
if [ "\${STATION_TEST_NPM_FAIL:-0}" = 1 ]; then exit 95; fi
touch "$PWD/.npm-ci-complete"
`,
  );
  const fakeNode = join(fakeBin, 'node');
  if (!existsSync(fakeNode)) {
    executable(
      fakeNode,
      `#!/bin/sh
if [ "$1" = -p ] && [ "$2" = 'process.versions.node.split(".")[0]' ]; then
  printf '24\n'
  exit 0
fi
exec "${process.execPath}" "$@"
`,
    );
  }

  const archive = join(root, 'station-portable.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', join(root, 'source'), 'station']);
  const digest = createHash('sha256')
    .update(readFileSync(archive))
    .digest('hex');
  const checksum = `${archive}.sha256`;
  writeFileSync(checksum, `${digest}  station-portable.tar.gz\n`);
  const manifest = join(root, `station-release-ring-${id}.json`);
  const ghLog = join(root, `gh-${id}.log`);
  writeFileSync(
    manifest,
    `${JSON.stringify({
      schemaVersion: 1,
      channel: releaseChannel,
      prerelease: releaseChannel === 'preview',
      ref: releaseTag,
      sha: id.repeat(40),
      createdAt: '2026-07-22T00:00:00.000Z',
      archive: { name: 'station-portable.tar.gz', sha256: digest },
      checksum: {
        name: 'station-portable.tar.gz.sha256',
        sha256: createHash('sha256')
          .update(readFileSync(checksum))
          .digest('hex'),
      },
    })}\n`,
  );
  executable(
    join(fakeBin, 'gh'),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$STATION_TEST_GH_LOG"
if [ "$1" = auth ] && [ "$2" = token ]; then
  [ -n "\${GH_TOKEN:-\${GITHUB_TOKEN:-}}" ] || exit 87
  printf '%s\\n' "\${GH_TOKEN:-$GITHUB_TOKEN}"
  exit 0
fi
if [ "$1" = auth ]; then
  [ -n "\${GH_TOKEN:-\${GITHUB_TOKEN:-}}" ] || exit 87
  exit 0
fi
if [ "$1" = attestation ]; then
  [ "$3" = --help ] && exit 0
  [ "\${STATION_TEST_GH_FAIL_ATTEST:-0}" = 1 ] && exit 88
  case "$3" in *station-release-promotion.json) [ "\${STATION_TEST_GH_FAIL_PROMOTION_ATTEST:-0}" != 1 ] || exit 88 ;; esac
  exit 0
fi
if [ "$1" = api ]; then
  endpoint="$2"
  for argument do endpoint="$argument"; done
  case "$endpoint" in
    *releases/assets/999001) cat "$STATION_TEST_PROMOTION_RECEIPT_FILE" ;;
    *compare/*...main) revision="\${endpoint##*/compare/}"; revision="\${revision%%...main}"; printf '{"status":"ahead","base_commit":{"sha":"%s"}}' "$revision" ;;
    *releases\\?*) printf '[%s]' "$STATION_TEST_RELEASE_METADATA" ;;
    *releases/tags/*) printf '%s' "$STATION_TEST_RELEASE_METADATA" ;;
    *git/ref/tags/*) printf '{"object":{"type":"commit","sha":"%s"}}' "$STATION_TEST_RELEASE_SHA" ;;
    *) exit 91 ;;
  esac
  exit 0
fi
exit 91
`,
  );
  return { archive, checksum, log, fakeBin, manifest, ghLog };
}

function refreshFixtureDigests(
  fixture: ReturnType<typeof makeFixtureArchive>,
): void {
  const archiveDigest = createHash('sha256')
    .update(readFileSync(fixture.archive))
    .digest('hex');
  writeFileSync(
    fixture.checksum,
    `${archiveDigest}  station-portable.tar.gz\n`,
  );
  const manifest = JSON.parse(readFileSync(fixture.manifest, 'utf8'));
  manifest.archive.sha256 = archiveDigest;
  manifest.checksum.sha256 = createHash('sha256')
    .update(readFileSync(fixture.checksum))
    .digest('hex');
  writeFileSync(fixture.manifest, `${JSON.stringify(manifest)}\n`);
}

function runInstaller(
  root: string,
  fixture: ReturnType<typeof makeFixtureArchive>,
  args: string[] = [],
  envOverrides: Record<string, string> = {},
) {
  const { STATION_TEST_CWD: cwd, ...installerOverrides } = envOverrides;
  const home = join(root, 'home');
  const stationRoot = installerOverrides.STATION_ROOT ?? join(home, '.station');
  const runtimeChannel = installerOverrides.STATION_CHANNEL ?? 'stable';
  const installRoot =
    installerOverrides.STATION_INSTALL_ROOT ??
    join(stationRoot, 'installs', runtimeChannel);
  const binDir = join(home, '.local', 'bin');
  const stationHome =
    installerOverrides.STATION_HOME ??
    join(stationRoot, 'instances', runtimeChannel);
  const useDefaultInstallRoot =
    installerOverrides.STATION_TEST_USE_DEFAULT_ROOT === '1';
  const useDefaultRuntimePaths =
    installerOverrides.STATION_TEST_USE_DEFAULT_PATHS === '1';
  mkdirSync(home, { recursive: true });
  const result = spawnSync('sh', [installScript, ...args], {
    encoding: 'utf8',
    timeout: INSTALLER_RUN_TIMEOUT_MS,
    windowsHide: true,
    ...(cwd ? { cwd } : {}),
    env: {
      ...process.env,
      HOME: home,
      GH_TOKEN: 'fixture-token',
      PATH: `${fixture.fakeBin}:${process.env.PATH ?? ''}`,
      STATION_BIN_DIR: binDir,
      ...(useDefaultRuntimePaths ? {} : { STATION_HOME: stationHome }),
      STATION_ROOT: stationRoot,
      STATION_INSTALL_ASSET_URL: `file://${fixture.archive}`,
      STATION_INSTALL_CHECKSUM_URL: `file://${fixture.checksum}`,
      STATION_INSTALL_MANIFEST_URL: `file://${fixture.manifest}`,
      ...(useDefaultInstallRoot || useDefaultRuntimePaths
        ? {}
        : { STATION_INSTALL_ROOT: installRoot }),
      STATION_TEST_RELEASE_SHA:
        readFileSync(
          join(root, 'source', 'station', '.station-release.json'),
          'utf8',
        ).match(/"sha":\s*"([0-9a-f]+)"/)?.[1] ?? '',
      STATION_TEST_GH_LOG: fixture.ghLog,
      STATION_TEST_RELEASE_METADATA: JSON.stringify({
        tag_name: JSON.parse(readFileSync(fixture.manifest, 'utf8')).ref,
        target_commitish: 'main',
        draft: false,
        prerelease: JSON.parse(
          readFileSync(fixture.manifest, 'utf8'),
        ).ref.includes('-'),
        assets: [],
      }),
      STATION_TEST_LOG: fixture.log,
      STATION_TEST_RUNNING: `${fixture.log}.running`,
      ...installerOverrides,
    },
  });
  return { result, home, stationRoot, installRoot, binDir, stationHome };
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

const privateCurlScript = `#!/bin/sh
output=
config=
url=
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) output="$2"; shift 2 ;;
    --config) config="$2"; shift 2 ;;
    -H) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  https://api.github.com/*)
    grep -q 'Authorization: Bearer test_private_token' "$config" || exit 90
    node -e 'if ((require("node:fs").statSync(process.argv[1]).mode & 0o077) !== 0) process.exit(1)' "$config" || exit 92
    printf '%s' "$config" > "$STATION_TEST_AUTH_CONFIG_PATH"
    auth=auth
    ;;
  *) auth=anonymous ;;
esac
printf '%s %s\n' "$auth" "$url" >> "$STATION_TEST_CURL_LOG"
case "$url" in
  */releases/latest|*/releases/tags/v0.1.0)
    printf '%s\n' '{"assets":[{"name":"station-portable.tar.gz","url":"https://api.github.com/repos/kontourai/station/releases/assets/1"},{"name":"station-portable.tar.gz.sha256","url":"https://api.github.com/repos/kontourai/station/releases/assets/2"}]}'
    ;;
  */assets/1) cp "$STATION_TEST_ARCHIVE" "$output" ;;
  */assets/2) cp "$STATION_TEST_CHECKSUM" "$output" ;;
  file://*) cp "\${url#file://}" "$output" ;;
  */station-portable.tar.gz) cp "$STATION_TEST_ARCHIVE" "$output" ;;
  */station-portable.tar.gz.sha256) cp "$STATION_TEST_CHECKSUM" "$output" ;;
  *) exit 91 ;;
esac
`;

function privateDownloadFixture(
  root: string,
  fixture: ReturnType<typeof makeFixtureArchive>,
) {
  const curlLog = join(root, 'curl-auth.log');
  executable(join(fixture.fakeBin, 'curl'), privateCurlScript);
  return {
    curlLog,
    env: {
      STATION_TEST_ARCHIVE: fixture.archive,
      STATION_TEST_CHECKSUM: fixture.checksum,
      STATION_TEST_CURL_LOG: curlLog,
      STATION_TEST_AUTH_CONFIG_PATH: join(root, 'auth-config-path'),
    },
  };
}

// These integration-style cases intentionally execute the real shell installer
// multiple times. Give each case enough headroom for loaded local/CI runners;
// product subprocesses still retain their own tighter failure boundaries.
describe('one-line Station installer', {
  timeout: MAX_INSTALLER_RUNS_PER_TEST * INSTALLER_RUN_TIMEOUT_MS,
}, () => {
  const tempDir = trackTempDirs();
  it.each([
    {
      name: 'missing pnpm lock with an npm fallback',
      remove: 'pnpm-lock.yaml',
      npmLock: true,
      error: 'missing pnpm-lock.yaml',
    },
    {
      name: 'missing pnpm workspace',
      remove: 'pnpm-workspace.yaml',
      error: 'missing pnpm-workspace.yaml',
    },
    {
      name: 'mixed dependency locks',
      npmLock: true,
      error: 'ambiguous dependency lockfiles',
    },
    {
      name: 'unpinned pnpm',
      manager: 'pnpm@11',
      error: 'must pin supported pnpm 11',
    },
    {
      name: 'unsupported pnpm major',
      manager: 'pnpm@10.0.0',
      error: 'must pin supported pnpm 11',
    },
    {
      name: 'unsupported manager',
      manager: 'yarn@4.0.0',
      error: 'must pin supported pnpm 11',
    },
    {
      name: 'undeclared pnpm configuration',
      manager: null,
      npmLock: true,
      error: 'undeclared pnpm dependency configuration',
    },
    {
      name: 'missing package metadata',
      remove: 'package.json',
      error: 'missing package.json',
    },
    {
      name: 'missing managed runner',
      missingRunner: true,
      error: 'missing its managed dependencies:ci runner',
    },
    {
      name: 'conflicting manager declarations',
      conflictingManager: true,
      error: 'conflicting package-manager declarations',
    },
  ])('refuses $name before dependency execution', (scenario) => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-contract-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    const source = join(root, 'source', 'station');
    const manifestPath = join(source, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if ('manager' in scenario) {
      if (scenario.manager === null) delete manifest.packageManager;
      else manifest.packageManager = scenario.manager;
    }
    if ('missingRunner' in scenario) manifest.scripts = {};
    if ('conflictingManager' in scenario)
      manifest.devEngines = {
        packageManager: { name: 'npm', version: '11.0.0' },
      };
    writeFileSync(manifestPath, JSON.stringify(manifest));
    if ('remove' in scenario && scenario.remove)
      rmSync(join(source, scenario.remove));
    if ('npmLock' in scenario)
      writeFileSync(join(source, 'package-lock.json'), '{}\n');
    execFileSync(
      'tar',
      ['-czf', fixture.archive, '-C', join(root, 'source'), 'station'],
      { windowsHide: true },
    );
    refreshFixtureDigests(fixture);
    const installed = runInstaller(root, fixture, [], {
      STATION_TEST_NPM_FAIL: '1',
    });
    expect(installed.result.status).not.toBe(0);
    expect(installed.result.status).not.toBe(95);
    expect(installed.result.stderr).toContain(scenario.error);
    expect(installed.result.stdout).not.toContain(
      'Installing Station dependencies',
    );
    expect(existsSync(join(installed.installRoot, 'current'))).toBe(false);
  });

  it('delegates an explicitly npm-pinned legacy release to its archived managed runner', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-npm-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    const source = join(root, 'source', 'station');
    const manifest = JSON.parse(
      readFileSync(join(source, 'package.json'), 'utf8'),
    );
    manifest.packageManager = 'npm@11.10.0';
    writeFileSync(join(source, 'package.json'), JSON.stringify(manifest));
    rmSync(join(source, 'pnpm-lock.yaml'));
    rmSync(join(source, 'pnpm-workspace.yaml'));
    writeFileSync(join(source, 'package-lock.json'), '{}\n');
    execFileSync(
      'tar',
      ['-czf', fixture.archive, '-C', join(root, 'source'), 'station'],
      { windowsHide: true },
    );
    refreshFixtureDigests(fixture);
    executable(
      join(fixture.fakeBin, 'npm'),
      '#!/bin/sh\n[ "$*" = "run dependencies:ci" ] || exit 96\n[ -f "$PWD/package-lock.json" ] || exit 97\ntouch "$PWD/.npm-ci-complete"\n',
    );
    const installed = runInstaller(root, fixture);
    expect(installed.result.status, installed.result.stderr).toBe(0);
    expect(
      existsSync(join(installed.installRoot, 'current', '.npm-ci-complete')),
    ).toBe(true);
  });

  it('installs, starts, and reuses the same checksum-addressed release', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);

    const first = runInstaller(root, fixture, [], {
      GH_TOKEN: 'test_private_token',
      STATION_TEST_REQUIRE_NO_GITHUB_TOKEN: '1',
    });
    expect(first.result.status, first.result.stderr).toBe(0);
    const current = join(first.installRoot, 'current');
    const launcher = join(first.binDir, 'station');
    expect(existsSync(join(current, '.npm-ci-complete'))).toBe(true);
    expect(readFileSync(launcher, 'utf8')).toContain(
      '# station-owned-launcher-v1',
    );
    expect(readFileSync(launcher, 'utf8')).toContain(
      `export STATION_CHANNEL=${posixShellLiteral('stable')}`,
    );
    expect(readFileSync(launcher, 'utf8')).toContain(
      `export STATION_HOME=${posixShellLiteral(realpathSync(first.stationHome))}`,
    );
    expect(readFileSync(launcher, 'utf8')).toContain(
      `exec ${posixShellLiteral(`${realpathSync(first.installRoot)}/current/station`)} "$@"`,
    );
    expect(readFileSync(fixture.log, 'utf8')).toContain('build');
    expect(readFileSync(fixture.log, 'utf8')).toContain('start --base=');
    expect(readFileSync(fixture.log, 'utf8')).toContain('--port=18141');
    expect(readFileSync(fixture.log, 'utf8')).toContain('--ui-port=18000');
    expect(first.result.stdout).toContain('http://localhost:18000');
    expect(first.result.stdout).not.toContain('test_private_token');
    expect(first.result.stderr).not.toContain('test_private_token');
    const attestationCalls = readFileSync(fixture.ghLog, 'utf8');
    expect(attestationCalls).toContain('verify --help');
    expect(attestationCalls).toContain('attestation verify ');
    expect(attestationCalls).toContain(
      '--repo kontourai/station --signer-workflow kontourai/station/.github/workflows/release.yml --source-ref refs/tags/v0.1.0',
    );
    expect(attestationCalls).toContain(
      '--cert-oidc-issuer https://token.actions.githubusercontent.com --deny-self-hosted-runners',
    );

    const second = runInstaller(root, fixture);
    expect(second.result.status, second.result.stderr).toBe(0);
    expect(second.result.stdout).toContain('already installed');
    const calls = readFileSync(fixture.log, 'utf8').trim().split('\n');
    expect(calls.filter((line) => line.startsWith('build '))).toHaveLength(1);
    // Reuse re-starts the release, and must stop the still-running instance
    // first — starting over a live instance races it for its own ports.
    const startIndices = calls.flatMap((line, index) =>
      line.startsWith('start ') ? [index] : [],
    );
    const stopIndices = calls.flatMap((line, index) =>
      line.startsWith('stop ') ? [index] : [],
    );
    expect(startIndices).toHaveLength(2);
    expect(stopIndices).toHaveLength(1);
    expect(stopIndices[0]).toBeGreaterThan(startIndices[0]);
    expect(stopIndices[0]).toBeLessThan(startIndices[1]);
    expect(readlinkSync(current)).toMatch(/\/releases\/[0-9a-f]{64}$/);
    const statePath = join(first.installRoot, '.station-release-state.json');
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual({
      // The authenticated GitHub-release path has no public manifest, so it
      // keeps the schema released installers and CLIs read.
      schemaVersion: 3,
      channel: 'stable',
      releaseChannel: 'stable',
      installRoot: realpathSync(first.installRoot),
      stationRoot: realpathSync(join(first.home, '.station')),
      stationHome: realpathSync(first.stationHome),
      serverPort: 18141,
      uiPort: 18000,
    });
    expect(statSync(statePath).mode & 0o777).toBe(0o600);
  });

  it('keeps hostile launcher paths literal through install, ownership, upgrade, rollback, and uninstall', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-hostile-'));
    roots.push(root);
    const substitutionMarker = join(root, 'command-substitution-ran');
    const backtickMarker = join(root, 'backtick-ran');
    const hostileSuffix =
      `space ' $(touch ${substitutionMarker}) ` +
      `\`touch ${backtickMarker}\` \\backslash\nnext-line`;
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
      `exec ${posixShellLiteral(`${realpathSync(installRoot)}/current/station`)} "$@"`,
    );

    const throughLauncher = spawnSync(launcher, ['doctor'], {
      encoding: 'utf8',
      env: { ...process.env, STATION_TEST_LOG: firstFixture.log },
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

    const brokenFixture = makeFixtureArchive(root, '3', true);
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
  }, 60_000);

  function promotedSourceFixture(root: string, schema: 2 | 3 = 3) {
    const fixture = makeFixtureArchive(
      root,
      'a',
      false,
      false,
      'stable',
      schema,
      'v0.1.0-rc.1',
    );
    const subjects = [fixture.archive, fixture.checksum, fixture.manifest]
      .map((path) => ({
        name:
          path === fixture.manifest
            ? 'station-release-ring-stable.json'
            : path.endsWith('.sha256')
              ? 'station-portable.tar.gz.sha256'
              : 'station-portable.tar.gz',
        sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
        size: statSync(path).size,
      }))
      .sort((left, right) => left.name.localeCompare(right.name));
    subjects.push({
      name: 'station-release-store-authority.json',
      sha256: 'd'.repeat(64),
      size: 1,
    });
    const transfer = {
      producerTag: 'v0.1.0-rc.1',
      publicationTag: 'v0.1.0',
      sourceSha: 'a'.repeat(40),
      version: '0.1.0',
      assets: subjects,
    };
    const receipt = {
      kind: 'station.release-promotion/v1',
      state: 'assets-verified',
      ...transfer,
      policySha: 'b'.repeat(40),
      workflowSha: 'c'.repeat(40),
      transferDigest: createHash('sha256')
        .update(canonicalJson(transfer))
        .digest('hex'),
      storeAuthoritySha256: 'd'.repeat(64),
    };
    const receiptPath = join(root, 'promotion.json');
    writeFileSync(receiptPath, JSON.stringify(receipt));
    const env = {
      STATION_TEST_PROMOTION_RECEIPT_FILE: receiptPath,
      STATION_VERSION: 'v0.1.0',
      STATION_TEST_RELEASE_METADATA: JSON.stringify({
        tag_name: 'v0.1.0',
        target_commitish: 'main',
        draft: false,
        prerelease: false,
        assets: [
          {
            name: 'station-release-promotion.json',
            url: 'https://api.github.com/repos/kontourai/station/releases/assets/999001',
          },
        ],
      }),
    };
    return { fixture, receipt, receiptPath, env };
  }

  it('installs a promoted source using authenticated main lineage and original RC attestations', () => {
    const root = tempDir('station-installer-promoted-');
    const f = promotedSourceFixture(root);
    const result = runInstaller(root, f.fixture, [], f.env);
    expect(result.result.status, result.result.stderr).toBe(0);
    const calls = readFileSync(f.fixture.ghLog, 'utf8');
    expect(calls).toContain(
      '--signer-workflow kontourai/station/.github/workflows/publish-release.yml --source-ref refs/heads/main --source-digest ' +
        'c'.repeat(40),
    );
    expect(calls).toContain(
      '--source-ref refs/tags/v0.1.0-rc.1 --source-digest ' + 'a'.repeat(40),
    );
    const installed = JSON.parse(
      readFileSync(
        join(
          realpathSync(join(result.installRoot, 'current')),
          '.station-release.json',
        ),
        'utf8',
      ),
    );
    expect(installed).toMatchObject({
      schemaVersion: 3,
      version: '0.1.0',
      sha: 'a'.repeat(40),
    });
    expect(installed).not.toHaveProperty('ref');
  });

  it.each([
    'another-source',
    'another-final',
    'bad-transfer',
    'unattested',
    'wrong-asset',
  ])('refuses promoted source with %s before installation', (fault) => {
    const root = tempDir('station-installer-bad-promotion-');
    const f = promotedSourceFixture(root);
    if (fault === 'another-source') f.receipt.sourceSha = 'e'.repeat(40);
    if (fault === 'another-final') f.receipt.publicationTag = 'v0.1.1';
    if (fault === 'bad-transfer') f.receipt.transferDigest = 'e'.repeat(64);
    if (fault === 'wrong-asset') {
      const subject = f.receipt.assets.find(
        (asset) => asset.name === 'station-portable.tar.gz',
      );
      if (!subject) throw new Error('missing archive fixture subject');
      subject.sha256 = 'e'.repeat(64);
      const { producerTag, publicationTag, sourceSha, version, assets } =
        f.receipt;
      f.receipt.transferDigest = createHash('sha256')
        .update(
          canonicalJson({
            producerTag,
            publicationTag,
            sourceSha,
            version,
            assets,
          }),
        )
        .digest('hex');
    }
    writeFileSync(f.receiptPath, JSON.stringify(f.receipt));
    const result = runInstaller(root, f.fixture, [], {
      ...f.env,
      ...(fault === 'unattested'
        ? { STATION_TEST_GH_FAIL_PROMOTION_ATTEST: '1' }
        : {}),
    });
    expect(result.result.status).not.toBe(0);
    expect(result.result.stderr).toContain(
      fault === 'unattested'
        ? 'promotion receipt attestation verification failed'
        : fault === 'wrong-asset'
          ? 'promoted asset bytes differ'
          : 'promotion receipt does not bind',
    );
    expect(existsSync(join(result.installRoot, 'current'))).toBe(false);
  });

  it('does not borrow legacy tag-bound source provenance into a final promotion', () => {
    const root = tempDir('station-installer-legacy-promotion-');
    const f = promotedSourceFixture(root, 2);
    const result = runInstaller(root, f.fixture, [], f.env);
    expect(result.result.status).not.toBe(0);
    expect(result.result.stderr).toContain('release provenance is invalid');
    expect(existsSync(join(result.installRoot, 'current'))).toBe(false);
  });

  it('installs an exact RC pin as Stable and verifies its producer tag and digest', () => {
    const root = tempDir('station-installer-rc-');
    const fixture = makeFixtureArchive(
      root,
      'a',
      false,
      false,
      'stable',
      2,
      'v0.1.0-rc.1',
    );
    const installed = runInstaller(root, fixture, [], {
      STATION_VERSION: 'v0.1.0-rc.1',
    });
    expect(installed.result.status, installed.result.stderr).toBe(0);
    expect(readFileSync(join(installed.binDir, 'station'), 'utf8')).toContain(
      "export STATION_CHANNEL='stable'",
    );
    expect(readFileSync(fixture.ghLog, 'utf8')).toContain(
      '--source-ref refs/tags/v0.1.0-rc.1 --source-digest ' + 'a'.repeat(40),
    );
    expect(existsSync(join(installed.binDir, 'station-beta'))).toBe(false);
  });

  it.each(['v0.1.0-rc.0', 'v0.1.0-rc.99'])(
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

  it.each(['beta', 'preview'])(
    'refuses the retired %s channel without installing its old signed source',
    (channel) => {
      const root = tempDir('station-installer-retired-');
      const fixture = makeFixtureArchive(root, 'b', false, false, 'preview', 2);
      const result = runInstaller(root, fixture, [], {
        STATION_CHANNEL: channel,
      });
      expect(result.result.status).not.toBe(0);
      expect(result.result.stderr).toContain('Beta/preview is retired');
      expect(existsSync(result.installRoot)).toBe(false);
      expect(existsSync(join(result.binDir, 'station-beta'))).toBe(false);
    },
  );

  it('leaves an obsolete unqualified install and its data untouched', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root, 'e');
    const { legacyHome, legacyRoot, launcher } =
      createLegacyStableInstall(root);

    const installed = runInstaller(root, fixture, [], {
      STATION_TEST_USE_DEFAULT_ROOT: '1',
      STATION_BIN_DIR: join(root, 'new-bin'),
    });
    expect(installed.result.status, installed.result.stderr).toBe(0);
    expect(existsSync(legacyRoot)).toBe(true);
    expect(readFileSync(join(legacyHome, 'legacy-data'), 'utf8')).toBe(
      'preserve me',
    );
    expect(readlinkSync(launcher)).toContain('/current/station');
    expect(installed.installRoot).toMatch(/\.station\/installs\/stable$/);
    expect(
      JSON.parse(
        readFileSync(
          join(installed.installRoot, '.station-release-state.json'),
          'utf8',
        ),
      ),
    ).toMatchObject({
      schemaVersion: 3,
      channel: 'stable',
      releaseChannel: 'stable',
      stationHome: realpathSync(installed.stationHome),
    });
  });

  it.each([
    ['build', { STATION_TEST_NPM_FAIL: '1' }],
    ['start', { STATION_TEST_FAIL_START: '1' }],
  ] as const)(
    'restores the untouched legacy stable root and launcher when adoption %s fails',
    (phase, overrides) => {
      const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
      roots.push(root);
      const fixture = makeFixtureArchive(
        root,
        phase === 'build' ? 'g' : 'h',
        phase === 'start',
      );
      const { legacyHome, legacyRoot, launcher } =
        createLegacyStableInstall(root);
      const originalState = readFileSync(
        join(legacyRoot, '.station-release-state.json'),
        'utf8',
      );

      const result = runInstaller(root, fixture, [], {
        STATION_TEST_USE_DEFAULT_ROOT: '1',
        ...overrides,
      });
      expect(result.result.status).not.toBe(0);
      expect(existsSync(legacyRoot)).toBe(true);
      expect(readlinkSync(join(legacyRoot, 'current'))).toBe('./releases/old');
      expect(readlinkSync(launcher)).toBe(
        join(legacyRoot, 'current', 'station'),
      );
      expect(
        readFileSync(join(legacyRoot, '.station-release-state.json'), 'utf8'),
      ).toBe(originalState);
      expect(readFileSync(join(legacyHome, 'legacy-data'), 'utf8')).toBe(
        'preserve me',
      );
    },
  );

  it('rejects the legacy unqualified preview runtime name with a remediation', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    const rejected = runInstaller(root, fixture, [], {
      STATION_CHANNEL: 'preview',
    });
    expect(rejected.result.status).not.toBe(0);
    expect(rejected.result.stderr).toContain('STATION_CHANNEL=stable');
  });

  it('does not inspect or mutate a legacy preview state outside the Station root', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root, 'c');
    const deferred = runInstaller(root, fixture, [], {
      STATION_CHANNEL: 'stable',
      STATION_INSTALL_NO_START: '1',
    });
    expect(deferred.result.status, deferred.result.stderr).toBe(0);
    expect(deferred.result.stdout).toContain(
      `Start it with: ${realpathSync(join(deferred.binDir, 'station'))} start`,
    );
    expect(existsSync(`${fixture.log}.running`)).toBe(false);
    expect(readFileSync(fixture.log, 'utf8')).toContain('--port=18141');
    expect(readFileSync(fixture.log, 'utf8')).toContain('--ui-port=18000');
  });

  it('builds the release under the lifecycle identity its start uses (#2703)', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const identityLog = join(root, 'identity.log');
    const installed = runInstaller(root, fixture, [], {
      STATION_TEST_IDENTITY_LOG: identityLog,
    });
    expect(installed.result.status, installed.result.stderr).toBe(0);
    // Without --instance, the lifecycle id hashes the CLI's code root with
    // the home and ports; a build under any other id is rebuilt at start.
    const identity = (verb: string) => {
      const lines = readFileSync(identityLog, 'utf8')
        .trim()
        .split('\n')
        .filter((line) => line.split('|')[1]?.startsWith(`${verb} `));
      expect(lines, verb).toHaveLength(1);
      const [codeRoot, argv] = lines[0].split('|');
      const flag = (name: string) =>
        argv.split(' ').find((arg) => arg.startsWith(`--${name}=`));
      return {
        codeRoot,
        instance: flag('instance'),
        home: flag('base'),
        port: flag('port'),
        uiPort: flag('ui-port'),
      };
    };
    const build = identity('build');
    expect(build).toEqual(identity('start'));
    expect(build.codeRoot).toBe(
      realpathSync(join(installed.installRoot, 'current')),
    );
  });

  it('discards a release whose build fails instead of leaving it half-built', () => {
    const root = tempDir('station-installer-');
    const fixture = makeFixtureArchive(root);
    const installed = runInstaller(root, fixture, [], {
      STATION_TEST_BUILD_FAIL: '1',
    });
    expect(installed.result.status).not.toBe(0);
    expect(installed.result.stderr).toContain('the release build failed');
    expect(existsSync(join(installed.installRoot, 'current'))).toBe(false);
    const releases = join(installed.installRoot, 'releases');
    expect(existsSync(releases) ? readdirSync(releases) : []).toEqual([]);
  });

  it('uses installer overrides ahead of lifecycle environment values for build and start', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root, 'f');
    const installed = runInstaller(root, fixture, [], {
      STATION_SERVER_PORT: '19001',
      STATION_UI_PORT: '19000',
      STATION_INSTALL_SERVER_PORT: '19101',
      STATION_INSTALL_UI_PORT: '19100',
    });
    expect(installed.result.status, installed.result.stderr).toBe(0);
    const calls = readFileSync(fixture.log, 'utf8');
    expect(calls).toContain('--port=19101');
    expect(calls).toContain('--ui-port=19100');
  });

  it('rejects an unsigned release source instead of using a private curl fallback', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    const download = privateDownloadFixture(root, fixture);

    const installed = runInstaller(root, fixture, [], {
      ...download.env,
      GH_TOKEN: 'test_private_token',
      GITHUB_TOKEN: '',
      STATION_INSTALL_ASSET_URL: '',
      STATION_INSTALL_CHECKSUM_URL: '',
      STATION_TEST_REQUIRE_NO_GITHUB_TOKEN: '1',
    });

    expect(installed.result.status).not.toBe(0);
    expect(installed.result.stderr).toContain('release is missing');
  });

  it('rejects an exact version whose release metadata cannot prove its ring', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    const download = privateDownloadFixture(root, fixture);

    const pinned = runInstaller(root, fixture, [], {
      ...download.env,
      GH_TOKEN: 'test_private_token',
      GITHUB_TOKEN: '',
      STATION_VERSION: 'v0.1.0',
      STATION_INSTALL_ASSET_URL: `file://${fixture.archive}`,
      STATION_INSTALL_CHECKSUM_URL: '',
      STATION_TEST_REQUIRE_NO_GITHUB_TOKEN: '1',
    });
    expect(pinned.result.status).not.toBe(0);
    expect(pinned.result.stderr).toContain('release is missing');
  });

  it('does not retain an anonymous public release fallback', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    const download = privateDownloadFixture(root, fixture);

    const anonymous = runInstaller(root, fixture, [], {
      ...download.env,
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      STATION_INSTALL_ASSET_URL: '',
      STATION_INSTALL_CHECKSUM_URL: '',
    });
    expect(anonymous.result.status).not.toBe(0);
    expect(anonymous.result.stderr).toContain(
      'GH_TOKEN or GITHUB_TOKEN is required',
    );
  });

  it('makes the documented private bootstrap fail when GitHub cannot fetch the script', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fakeBin = join(root, 'fake-bin');
    executable(
      join(fakeBin, 'gh'),
      '#!/bin/sh\nif [ "$1 $2" = "auth token" ]; then echo test_private_token; exit 0; fi\nexit 42\n',
    );
    executable(join(fakeBin, 'curl'), '#!/bin/sh\nexit 42\n');
    // Getting started owns the install steps; the README links to this section.
    const guide = readFileSync(
      join(repoRoot, 'docs/user/getting-started.md'),
      'utf8',
    );
    const command =
      /^## Install Or Upgrade[^\n]*\n[\s\S]*?```bash\n([^\n]+)\n```/m.exec(
        guide,
      )?.[1];
    expect(command).toBeTruthy();

    const result = spawnSync('sh', ['-c', command ?? 'exit 99'], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` },
    });
    expect(result.status).toBe(42);
  });

  it('rejects a checksum mismatch before creating the install root', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    writeFileSync(
      fixture.checksum,
      `${'0'.repeat(64)}  station-portable.tar.gz\n`,
    );

    const { result, installRoot } = runInstaller(root, fixture);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      'checksum bytes do not match signed manifest',
    );
    expect(existsSync(installRoot)).toBe(false);
  });

  it('fails attestation before parsing a manifest or claiming an install root', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    const { result, installRoot } = runInstaller(root, fixture, [], {
      STATION_TEST_GH_FAIL_ATTEST: '1',
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('attestation verification failed');
    expect(existsSync(installRoot)).toBe(false);
  });

  it('replaces an incomplete unpublished checksum cache before promotion', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    const digest = createHash('sha256')
      .update(readFileSync(fixture.archive))
      .digest('hex');
    const installRoot = join(root, 'home', '.station', 'installs', 'stable');
    const incomplete = join(installRoot, 'releases', digest);
    mkdirSync(incomplete, { recursive: true });
    writeFileSync(
      join(installRoot, '.station-portable-install-root'),
      'station-portable-install-root-v1\n',
    );
    chmodSync(join(installRoot, '.station-portable-install-root'), 0o600);
    writeFileSync(join(incomplete, 'partial'), 'interrupted copy');

    const installed = runInstaller(root, fixture);
    expect(installed.result.status, installed.result.stderr).toBe(0);
    expect(existsSync(join(incomplete, 'partial'))).toBe(false);
    expect(
      readFileSync(
        join(incomplete, '.station-install-complete'),
        'utf8',
      ).trim(),
    ).toBe(digest);
  });

  it('restores and restarts the previous release when an upgrade cannot start', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const firstFixture = makeFixtureArchive(root, 'a');
    const first = runInstaller(root, firstFixture);
    expect(first.result.status, first.result.stderr).toBe(0);
    const current = join(first.installRoot, 'current');
    const previousRelease = readlinkSync(current);

    const brokenFixture = makeFixtureArchive(root, 'b', true);
    expect(
      execFileSync('tar', ['-xOzf', brokenFixture.archive, 'station/station'], {
        encoding: 'utf8',
      }),
    ).toContain('then exit 1');
    const upgrade = runInstaller(root, brokenFixture);
    expect(
      upgrade.result.status,
      JSON.stringify({
        stdout: upgrade.result.stdout,
        stderr: upgrade.result.stderr,
        log: readFileSync(firstFixture.log, 'utf8'),
      }),
    ).not.toBe(0);
    expect(upgrade.result.stderr).toContain('previous release was restored');
    expect(readlinkSync(current)).toBe(previousRelease);
    const calls = readFileSync(firstFixture.log, 'utf8').trim().split('\n');
    expect(calls.filter((line) => line.startsWith('stop '))).toHaveLength(1);
    expect(calls.filter((line) => line.startsWith('start '))).toHaveLength(3);
  });

  it('restores and restarts the previous release when launcher publication fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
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
    const calls = readFileSync(firstFixture.log, 'utf8').trim().split('\n');
    expect(calls.filter((line) => line.startsWith('stop '))).toHaveLength(0);
    expect(calls.filter((line) => line.startsWith('start '))).toHaveLength(1);
  });

  it('rejects traversal entries before creating the install root', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    execFileSync('python3', [
      '-c',
      'import io,tarfile,sys; t=tarfile.open(sys.argv[1],"w:gz"); i=tarfile.TarInfo("station/../../escape"); b=b"bad"; i.size=len(b); t.addfile(i,io.BytesIO(b)); t.close()',
      fixture.archive,
    ]);
    refreshFixtureDigests(fixture);

    const { result, installRoot } = runInstaller(root, fixture);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('release archive contains an unsafe path');
    expect(existsSync(installRoot)).toBe(false);
  });

  it('rejects symlink entries before extracting release files', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    execFileSync('python3', [
      '-c',
      'import tarfile,sys; t=tarfile.open(sys.argv[1],"w:gz"); i=tarfile.TarInfo("station/link"); i.type=tarfile.SYMTYPE; i.linkname="/tmp/escape"; t.addfile(i); t.close()',
      fixture.archive,
    ]);
    refreshFixtureDigests(fixture);

    const { result, installRoot } = runInstaller(root, fixture);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      'release archive contains an unsupported entry type',
    );
    expect(existsSync(installRoot)).toBe(false);
  });

  it('uninstalls program files while preserving data unless purge is explicit', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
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
      const root = mkdtempSync(
        join(tmpdir(), 'station-installer-containment-'),
      );
      roots.push(root);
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
      const root = mkdtempSync(
        join(tmpdir(), 'station-installer-containment-'),
      );
      roots.push(root);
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
      const root = mkdtempSync(
        join(tmpdir(), 'station-installer-containment-'),
      );
      roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-root-alias-'));
    roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-root-alias-'));
    roots.push(root);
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
      const root = mkdtempSync(
        join(tmpdir(), 'station-installer-containment-'),
      );
      roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-relative-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root);
    const invoke = join(root, 'invoke');
    const launchFrom = join(root, 'launch-from');
    const stationRoot = join(root, 'station-root');
    const stationHome = join(stationRoot, 'instances', 'stable');
    const installRoot = join(stationRoot, 'installs', 'stable');
    const envLog = join(root, 'launcher-env.log');
    mkdirSync(invoke, { recursive: true });
    mkdirSync(launchFrom, { recursive: true });

    const installed = runInstaller(root, fixture, [], {
      STATION_TEST_CWD: invoke,
      STATION_ROOT: '../station-root',
      STATION_HOME: '../station-root/instances/stable',
      STATION_INSTALL_ROOT: '../station-root/installs/stable',
      STATION_TEST_ENV_LOG: envLog,
    });
    expect(installed.result.status, installed.result.stderr).toBe(0);

    const launched = spawnSync(join(installed.binDir, 'station'), ['start'], {
      cwd: launchFrom,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, STATION_TEST_ENV_LOG: envLog },
    });
    expect(launched.status, launched.stderr).toBe(0);
    expect(readFileSync(envLog, 'utf8')).toBe(
      `${realpathSync(stationRoot)}|${realpathSync(stationHome)}|${realpathSync(installRoot)}\n`,
    );
  });

  it.each([
    ['padded relative root', '  ../station-root  ', 'station-root'],
    ['whitespace-only root fallback', '   ', 'home/.station'],
  ])(
    'derives canonical default paths from a %s',
    (_label, rootInput, expectedRootSuffix) => {
      const root = mkdtempSync(join(tmpdir(), 'station-installer-root-input-'));
      roots.push(root);
      const fixture = makeFixtureArchive(root);
      const invoke = join(root, 'invoke');
      const expectedRoot = join(
        realpathSync(root),
        ...expectedRootSuffix.split('/'),
      );
      const envLog = join(root, 'launcher-env.log');
      mkdirSync(invoke, { recursive: true });

      const installed = runInstaller(root, fixture, [], {
        STATION_TEST_CWD: invoke,
        STATION_ROOT: rootInput,
        STATION_TEST_USE_DEFAULT_PATHS: '1',
        STATION_HOME: '',
        STATION_INSTALL_ROOT: '',
        STATION_TEST_ENV_LOG: envLog,
      });
      expect(installed.result.status, installed.result.stderr).toBe(0);
      const [canonicalRoot, canonicalHome, canonicalInstall] = readFileSync(
        envLog,
        'utf8',
      )
        .trim()
        .split('|');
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-containment-'));
    roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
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
    const root = mkdtempSync(join(tmpdir(), 'station-installer-'));
    roots.push(root);
    const fixture = makeFixtureArchive(root, 'a', false, true);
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
) {
  const { STATION_CHANNEL: _channel, ...inherited } = process.env;
  return spawnSync('sh', [script, ...args], {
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
      // A source release installed through the GitHub path logs here.
      STATION_TEST_LOG: join(harness.root, 'station.log'),
      STATION_TEST_RUNNING: join(harness.root, 'station.log.running'),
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
      error: 'release checksum did not match',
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
      error: `publishes no server archive for this host (${hostTarget().id})`,
    },
    {
      name: 'a launcher protocol this installer does not write',
      manifest: () => ({ payload: { launcherProtocol: { min: 2, max: 3 } } }),
      error: 'the release needs a newer installer',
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

  it('upgrades a source release to an archive, keeps it as the rollback target, and prunes it after the next upgrade', () => {
    const root = tempDir('station-archive-upgrade-');
    const fixture = makeFixtureArchive(root);
    const source = runInstaller(root, fixture);
    expect(source.result.status, source.result.stderr).toBe(0);
    const installRoot = realpathSync(source.installRoot);
    const sourceRelease = readlinkSync(join(installRoot, 'current'));
    expect(sourceRelease).toMatch(/\/releases\/[0-9a-f]{64}$/);
    expect(readFileSync(join(source.binDir, 'station'), 'utf8')).toContain(
      '# station-owned-launcher-v1\n',
    );

    const harness = archiveHarness(root);
    const first = buildPrebuiltArchive(root, '1.2.3');
    const upgraded = runArchiveInstaller(
      harness,
      archiveManifest(harness, first),
    );
    expect(upgraded.status, upgraded.stderr).toBe(0);
    const firstVersion = join(installRoot, 'versions', '1.2.3');
    expect(readlinkSync(join(installRoot, 'current'))).toBe(firstVersion);
    // The v1 launcher was this install's own, so it was replaced, not refused.
    expect(readFileSync(harness.launcher, 'utf8')).toContain(
      '# station-owned-launcher-v2\n',
    );
    // The source release was stopped before the switch and is kept.
    expect(readFileSync(fixture.log, 'utf8')).toContain(
      `stop --base=${realpathSync(harness.stationHome)}`,
    );
    expect(existsSync(sourceRelease)).toBe(true);

    const second = buildPrebuiltArchive(root, '1.2.4');
    const next = runArchiveInstaller(harness, archiveManifest(harness, second));
    expect(next.status, next.stderr).toBe(0);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(
      join(installRoot, 'versions', '1.2.4'),
    );
    // Active and previous are kept; the older source release is gone.
    expect(readdirSync(join(installRoot, 'versions')).sort()).toEqual([
      '1.2.3',
      '1.2.4',
    ]);
    expect(readdirSync(join(installRoot, 'releases'))).toEqual([]);
    // The stop before the switch ran the previous version's own CLI.
    expect(cliCalls(harness)).toContain(
      `${firstVersion}|stop --base=${realpathSync(harness.stationHome)}`,
    );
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

  it('restores the source release, its launcher and state when the archive does not start', () => {
    const root = tempDir('station-archive-rollback-');
    const fixture = makeFixtureArchive(root);
    const source = runInstaller(root, fixture);
    expect(source.result.status, source.result.stderr).toBe(0);
    const installRoot = realpathSync(source.installRoot);
    const sourceRelease = readlinkSync(join(installRoot, 'current'));
    const launcherBefore = readFileSync(join(source.binDir, 'station'), 'utf8');
    const statePath = join(installRoot, '.station-release-state.json');
    const stateBefore = readFileSync(statePath, 'utf8');

    const harness = archiveHarness(root);
    const archive = buildPrebuiltArchive(root, '1.2.3', { failStart: true });
    const failed = runArchiveInstaller(
      harness,
      archiveManifest(harness, archive),
    );
    expect(failed.stderr).toContain(
      'the new release did not start; the previous release was restored',
    );
    expect(failed.status).toBe(1);
    expect(readlinkSync(join(installRoot, 'current'))).toBe(sourceRelease);
    expect(readFileSync(harness.launcher, 'utf8')).toBe(launcherBefore);
    expect(readFileSync(statePath, 'utf8')).toBe(stateBefore);
    // The restored release was started again.
    expect(existsSync(`${fixture.log}.running`)).toBe(true);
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

  it('moves a source release to the archive of the same version without a replacement flag', () => {
    const root = tempDir('station-archive-same-version-');
    const fixture = makeFixtureArchive(root);
    const source = runInstaller(root, fixture);
    expect(source.result.status, source.result.stderr).toBe(0);
    const harness = archiveHarness(root);
    // The source fixture is v0.1.0 of commit a*40, as is this archive.
    const archive = buildPrebuiltArchive(root, '0.1.0');
    const moved = runArchiveInstaller(
      harness,
      archiveManifest(harness, archive),
    );
    expect(moved.status, moved.stderr).toBe(0);
    expect(moved.stdout).toContain(
      'Moving Station v0.1.0 from its source release to the prebuilt archive of the same version.',
    );
    expect(readlinkSync(join(harness.installRoot, 'current'))).toBe(
      join(realpathSync(harness.installRoot), 'versions', '0.1.0'),
    );
    // Reinstalling the same archive is then a no-op.
    const again = runArchiveInstaller(
      harness,
      archiveManifest(harness, archive),
    );
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain(
      'Station v0.1.0 is already installed; nothing to do.',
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
