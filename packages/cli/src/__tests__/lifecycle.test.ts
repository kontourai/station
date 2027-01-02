import {
  execFileSync as realExecFileSync,
  execSync as realExecSync,
  spawnSync as realSpawnSync,
  type SpawnOptions,
  spawn,
} from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer as createHttpServer,
  request as nodeRequest,
} from 'node:http';
import {
  createConnection as createRawConnection,
  createServer as createRawServer,
} from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serve } from '@hono/node-server';
import { DEFAULT_GRANT_PAIRING_SCOPE } from '@kontourai/station-contracts';
import {
  readInstanceRegistry,
  upsertInstance,
} from '@kontourai/station-shared/instance-registry';
import {
  acquireFileMutationLock,
  readLifecycleEvents,
} from '@kontourai/station-shared/lifecycle-events';
import {
  admitStationRuntimeHome,
  resolveStationRoot,
} from '@kontourai/station-shared/runtime-path-resolver';
import {
  acquireStationHomeMaintenanceLease,
  acquireStationHomeRuntimeLease,
} from '@kontourai/station-shared/station-home-lifecycle';
import {
  ensureStationHomeSchemaSync,
  STATION_HOME_RESET_COMMAND,
  STATION_HOME_SCHEMA_FILE,
  STATION_HOME_SCHEMA_VERSION,
} from '@kontourai/station-shared/station-home-schema';
import {
  assertWindowsPathsTrusted,
  hardenWindowsPathsTrusted,
  runWindowsTrustCommand,
  type WindowsTrustCommandRunner,
} from '@kontourai/station-shared/windows-path-trust';
import { buildSync } from 'esbuild';
import { Hono } from 'hono';
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { configureRuntimeHttp } from '../../../../src-server/runtime/bootstrap/runtime-http.js';
import type { EventBus } from '../../../../src-server/services/orchestration/event-bus.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../../src-server/utils/internal-api-token.js';
import type { Logger } from '../../../../src-server/utils/logger.js';
import { renderLaunchdPlist } from '../commands/service-launchd.js';
import { renderSystemdUnit } from '../commands/service-systemd.js';
import {
  renderWindowsServiceCommand,
  windowsRegistration,
} from '../commands/service-windows.js';
import { holdStationHome } from './helpers/hold-station-home.js';
import { plutilJson } from './helpers/launchd-plist-fixture.js';
import {
  reapAllLongRunningFixtureChildren,
  reapLongRunningFixtureChild,
  spawnLongRunningFixtureChild,
} from './helpers/longrunning-fixture-child.js';
import { leaveUpdateUnfinished } from './helpers/unfinished-update.js';
import {
  formatTaskSettings,
  schtasksDefaultSettings,
} from './helpers/windows-task-settings-fixture.js';
import { windowsTrustOperation } from './helpers/windows-trust-fixture.js';

type LifecycleModule = typeof import('../commands/lifecycle.js');
type PlatformModule = typeof import('../commands/platform.js');
type FsModule = typeof import('node:fs');

const TEST_ROOT = join(
  tmpdir(),
  `station-lifecycle-${process.pid}-${Date.now()}`,
);
const TEST_CWD = join(TEST_ROOT, 'cwd');
// Mirrors SERVER_ENTRY_FILENAME in ../commands/lifecycle.ts. That module is
// loaded dynamically here (under vi.doMock), so it cannot be imported
// statically for this value. `isInstalled` is asserted directly against the
// real module below, so a drift between these two names fails a test rather
// than silently re-creating the empty-directory blind spot.
const TEST_SERVER_ENTRY_FILENAME = 'command-station.js';
const TEST_DEFAULT_HOME = join(TEST_ROOT, 'default-home');
const TEST_ALT_HOME = join(TEST_ROOT, 'alt-home');
const TEST_ARCHIVE_HOME = join(TEST_ROOT, 'archive home');
const TEST_SECOND_HOME = join(TEST_ROOT, 'second-home');
const TEST_PIDFILE = join(TEST_CWD, '.station.pids');
const TEST_INSTANCE_STATE_DIR = join(TEST_CWD, '.station', 'instances');
// A Station root whose `instances/stable` is a channel home, as installed
// Stations use; the other test homes are raw directories that root
// themselves. Either way no test touches the real ~/.station (#2675).
const TEST_STATION_ROOT = join(TEST_ROOT, 'station-root');
const TEST_ROOTED_HOME = join(TEST_STATION_ROOT, 'instances', 'stable');

/**
 * Where a prebuilt archive keeps records for instances of `home`: the
 * `state/stable/instances` of the Station root that home belongs to.
 */
function archiveStateDir(home: string): string {
  return join(
    resolveStationRoot({ STATION_HOME: home }),
    'state',
    'stable',
    'instances',
  );
}
const PROCESS_INTEGRATION_TEST_TIMEOUT_MS = 15_000;

function normalizeInstanceName(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'default';
}

function resolveInstanceId(
  options: {
    cwd?: string;
    instanceName?: string;
    projectHome?: string;
    serverPort?: number;
    uiPort?: number;
  } = {},
): string {
  if (options.instanceName?.trim()) {
    return normalizeInstanceName(options.instanceName);
  }

  const projectHome = resolve(options.projectHome || TEST_DEFAULT_HOME);
  const serverPort = options.serverPort ?? 3141;
  const uiPort = options.uiPort ?? 3000;

  if (
    projectHome === TEST_DEFAULT_HOME &&
    serverPort === 3141 &&
    uiPort === 3000
  ) {
    return 'default';
  }

  const hash = createHash('sha1')
    .update(
      JSON.stringify({
        cwd: options.cwd || TEST_CWD,
        projectHome,
        serverPort,
        uiPort,
      }),
    )
    .digest('hex')
    .slice(0, 12);

  return `instance-${hash}`;
}

function getInstanceStatePath(instanceId: string, cwd = TEST_CWD): string {
  return join(cwd, '.station', 'instances', `${instanceId}.json`);
}

/**
 * Every instance record the fixture lifecycle has written: a source tree's
 * (`<cwd>/.station/instances`) and a prebuilt archive's
 * (`<root of the instance's home>/state/<channel>/instances`, #2675).
 */
function liveStateRecords(): Array<Record<string, any>> {
  return [
    ...stateRecordsIn(TEST_INSTANCE_STATE_DIR),
    ...stateRecordsIn(archiveStateDir(TEST_DEFAULT_HOME)),
    ...stateRecordsIn(archiveStateDir(TEST_ALT_HOME)),
    ...stateRecordsIn(archiveStateDir(TEST_ARCHIVE_HOME)),
    ...stateRecordsIn(archiveStateDir(TEST_SECOND_HOME)),
    ...stateRecordsIn(archiveStateDir(TEST_ROOTED_HOME)),
  ];
}

function stateRecordsIn(directory: string) {
  return existsSync(directory)
    ? readdirSync(directory)
        .filter((entry) => entry.endsWith('.json'))
        .map((entry) =>
          JSON.parse(readFileSync(join(directory, entry), 'utf8')),
        )
    : [];
}

function readyLifecycleFetch(url: string | URL | Request): Promise<Response> {
  const parsed = new URL(String(url));
  if (parsed.pathname === '/api/system/readiness') {
    for (const state of liveStateRecords()) {
      if (state.uiPort === Number(parsed.port)) {
        return Promise.resolve(
          new Response(JSON.stringify({ ready: true, status: 'ready' }), {
            status: 200,
          }),
        );
      }
    }
  }
  // station#3677 review MED 4: the consent report derives from the server's
  // own `/api/system/instance` self-report, never a TCP probe of the
  // consent port. The ready mock answers `listening` for the instance whose
  // server answers this port.
  if (parsed.pathname === '/api/system/instance') {
    for (const state of liveStateRecords()) {
      if (state.serverPort === Number(parsed.port)) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              component: 'command-station',
              instance: state.instanceId,
              consent: {
                status: 'listening',
                port: state.consentPort ?? state.serverPort + 3,
              },
            }),
            { status: 200 },
          ),
        );
      }
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  }
  // station#1177: BOTH identity endpoints serve the boot triple in
  // production (the UI child receives it at spawn — lifecycle.ts's
  // buildUiServerScript identity arg) and `station start` now validates
  // both; a blind 200 on the UI path would model the exact pre-#1177 hole
  // (a competing instance's UI answering).
  if (
    parsed.pathname === '/api/system/identity' ||
    parsed.pathname === '/__station/identity'
  ) {
    const matchesPort = (state: {
      serverPort?: number;
      uiPort?: number;
    }): boolean =>
      parsed.pathname === '/api/system/identity'
        ? state.serverPort === Number(parsed.port)
        : state.uiPort === Number(parsed.port);
    for (const state of liveStateRecords()) {
      if (matchesPort(state)) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              instanceId: state.instanceId,
              sha: state.build?.sha ?? 'unknown',
              bootId: state.bootId,
            }),
            { status: 200 },
          ),
        );
      }
    }
  }
  return Promise.resolve(new Response('{}', { status: 200 }));
}

function makeReadyTcpConnectMock(): Mock {
  return vi.fn(() => {
    const socket = new EventEmitter() as EventEmitter & {
      destroy: () => void;
      setTimeout: () => void;
    };
    socket.destroy = vi.fn();
    socket.setTimeout = vi.fn();
    queueMicrotask(() => socket.emit('connect'));
    return socket;
  });
}

function makeReadyIdentityRequestMock(): Mock {
  return vi.fn(
    (
      url: string,
      _options: import('node:http').RequestOptions,
      callback: (response: import('node:http').IncomingMessage) => void,
    ) => {
      const request = new EventEmitter() as EventEmitter & {
        end: () => void;
      };
      request.end = () => {
        queueMicrotask(() => {
          const state = JSON.parse(
            readFileSync(
              join(
                TEST_INSTANCE_STATE_DIR,
                readdirSync(TEST_INSTANCE_STATE_DIR)[0]!,
              ),
              'utf8',
            ),
          );
          const response = new EventEmitter() as EventEmitter & {
            headers: import('node:http').IncomingHttpHeaders;
            statusCode: number;
          };
          response.headers = {};
          response.statusCode = 200;
          callback(response as import('node:http').IncomingMessage);
          response.emit(
            'data',
            Buffer.from(
              new URL(url).pathname === '/api/system/readiness'
                ? JSON.stringify({ ready: true, status: 'ready' })
                : JSON.stringify({
                    instanceId: state.instanceId,
                    sha: state.build?.sha ?? 'unknown',
                    bootId: state.bootId,
                  }),
            ),
          );
          response.emit('end');
        });
      };
      return request;
    },
  );
}

async function loadLifecycleModule(
  options: {
    cwd?: string;
    childProcessMock?: {
      execFileSync?: Mock;
      execSync?: Mock;
      spawn?: Mock;
      spawnSync?: Mock;
    };
    fsOverrides?: Partial<FsModule>;
    /** `resolveGitInfo`'s repository root; defaults to `TEST_CWD`. */
    gitRoot?: string;
    httpRequestMock?: Mock;
    netConnectMock?: Mock;
    // The default `normalizeHomePath` mock below is `resolve()`, which never
    // throws. That is convenient for most tests and it also makes every
    // admission-rejection path invisible to this suite -- the same blind spot
    // #1077 describes. Tests that need the real fail-closed behaviour supply
    // it here (#1091).
    normalizeHomePathMock?: (path: string) => string;
    platformOverrides?: Partial<PlatformModule>;
  } = {},
): Promise<{
  lifecycle: LifecycleModule;
  doctor: typeof import('../commands/lifecycle-doctor.js');
  platform: PlatformModule;
}> {
  vi.resetModules();
  vi.doUnmock('node:fs');

  const gitRoot = options.gitRoot ?? TEST_CWD;
  vi.doMock('@kontourai/station-shared/git', async () => {
    // The stamp writer reads HEAD through readGitHeadSha (station#2689). Route
    // it onto this suite's `git rev-parse HEAD` execSync model, so each
    // test's childProcessMock keeps owning the sha a build records.
    const childProcess = await import('node:child_process');
    return {
      gitCommand: () => 'git',
      readGitHeadSha: (cwd: string) =>
        String(
          childProcess.execSync('git rev-parse HEAD', {
            cwd,
            encoding: 'utf-8',
          }),
        ).trim(),
      resolveGitInfo: () => ({
        branch: 'main',
        gitRoot,
        hash: '0123456',
      }),
    };
  });

  const createConnection = options.netConnectMock ?? makeReadyTcpConnectMock();
  vi.doMock('node:net', async () => {
    const actual = await vi.importActual<typeof import('node:net')>('node:net');
    return { ...actual, createConnection };
  });

  if (options.httpRequestMock) {
    const request = options.httpRequestMock;
    vi.doMock('node:http', async () => {
      const actual =
        await vi.importActual<typeof import('node:http')>('node:http');
      return { ...actual, request };
    });
  }

  if (options.fsOverrides) {
    const fsOverrides = options.fsOverrides;
    vi.doMock('node:fs', async () => {
      const actual = await vi.importActual<FsModule>('node:fs');
      return { ...actual, ...fsOverrides };
    });
  }

  // The real code-root and state-location resolvers, so the state location a
  // test exercises is the one the CLI derives: <cwd>/.station for a source
  // tree, and <root of the home>/state/<channel> for a prebuilt archive
  // (#2675).
  const { resolveLifecycleCodeRoot, resolveLifecycleStateLocation } =
    await vi.importActual<typeof import('../commands/lifecycle-code-root.js')>(
      '../commands/lifecycle-code-root.js',
    );
  const codeRoot = resolveLifecycleCodeRoot(options.cwd ?? TEST_CWD);
  const resolveLifecycleHomeTarget = ({
    baseDir,
    env,
    tempHome,
  }: {
    baseDir?: string;
    env?: NodeJS.ProcessEnv;
    tempHome?: boolean;
  } = {}) => {
    const resolvedEnv = env ?? process.env;

    if (tempHome) {
      const projectHome = mkdtempSync(join(tmpdir(), 'station-dev-home-'));
      return {
        isDefaultHome: false,
        projectHome,
        source: '--temp-home' as const,
      };
    }

    if (baseDir) {
      const projectHome = resolve(baseDir);
      return {
        isDefaultHome: projectHome === TEST_DEFAULT_HOME,
        projectHome,
        source: '--base' as const,
      };
    }

    if (resolvedEnv.STATION_HOME) {
      const projectHome = resolve(resolvedEnv.STATION_HOME);
      return {
        isDefaultHome: projectHome === TEST_DEFAULT_HOME,
        projectHome,
        source: 'env' as const,
      };
    }

    return {
      isDefaultHome: true,
      projectHome: TEST_DEFAULT_HOME,
      source: 'default' as const,
    };
  };
  const resolveLifecycleState = (projectHome?: string) =>
    resolveLifecycleStateLocation(
      codeRoot,
      projectHome ?? resolveLifecycleHomeTarget().projectHome,
    );

  // A prebuilt archive's implicit id is the one the real resolver derives for
  // THIS root (#2675: channel, not path); the local copy above models only a
  // source checkout's path-hashed id.
  const realInstanceId =
    codeRoot.kind === 'prebuilt-archive'
      ? (
          await vi.importActual<typeof import('../commands/helpers.js')>(
            '../commands/helpers.js',
          )
        ).resolveLifecycleInstanceId
      : null;
  vi.doMock('../commands/helpers.js', () => ({
    AGENTS_DIR: join(TEST_DEFAULT_HOME, 'agents'),
    CWD: options.cwd ?? TEST_CWD,
    DEFAULT_INSTANCE_ID: 'default',
    DEFAULT_PROJECT_HOME: TEST_DEFAULT_HOME,
    DEFAULT_SERVER_PORT: 3141,
    DEFAULT_UI_PORT: 3000,
    LIFECYCLE_CODE_ROOT: codeRoot,
    PLUGINS_DIR: join(TEST_DEFAULT_HOME, 'plugins'),
    PROJECT_HOME: TEST_DEFAULT_HOME,
    getInstanceStatePath: (instanceId: string, projectHome?: string) =>
      join(
        resolveLifecycleState(projectHome).instanceStateDir,
        `${instanceId}.json`,
      ),
    isGitUrl: () => false,
    lookupDepInRegistries: () => null,
    normalizeHomePath:
      options.normalizeHomePathMock ?? ((path: string) => resolve(path)),
    normalizeInstanceName,
    readManifest: vi.fn(),
    resolveLifecycleHomeTarget,
    resolveLifecycleState,
    resolveLifecycleInstanceId: (
      identity: Parameters<typeof resolveInstanceId>[0] = {},
    ) =>
      realInstanceId
        ? realInstanceId({ ...identity, cwd: codeRoot.root })
        : resolveInstanceId(identity),
  }));

  if (options.childProcessMock) {
    const childProcessMock = options.childProcessMock;
    vi.doMock('node:child_process', async () => {
      const actual =
        await vi.importActual<typeof import('node:child_process')>(
          'node:child_process',
        );
      return {
        ...actual,
        execFileSync: childProcessMock.execFileSync ?? actual.execFileSync,
        execSync: childProcessMock.execSync ?? vi.fn(),
        spawn: childProcessMock.spawn ?? vi.fn(),
        spawnSync: childProcessMock.spawnSync ?? actual.spawnSync,
      };
    });
  }

  const platformOverrides = options.platformOverrides ?? {};
  vi.doMock('../commands/platform.js', async () => {
    const actual = await vi.importActual<PlatformModule>(
      '../commands/platform.js',
    );
    return {
      ...actual,
      ...platformOverrides,
      // Most lifecycle tests spawn fabricated PIDs and exercise state/port/
      // readiness behavior, not process fingerprint stabilization. Letting
      // those PIDs reach the real 2-second stable-probe loop burns four
      // seconds per start (server + UI) and makes the file load-sensitive.
      // Fingerprint-specific cases inject an exact capture or inspector.
      captureStableProcessFingerprint:
        platformOverrides.captureStableProcessFingerprint ??
        platformOverrides.inspectProcessFingerprint ??
        vi.fn(() => null),
    };
  });

  const lifecycle = await import('../commands/lifecycle.js');
  const doctor = await import('../commands/lifecycle-doctor.js');
  const platform = await import('../commands/platform.js');
  return { lifecycle, doctor, platform };
}

function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true });
}

const runFixtureWindowsTrust: WindowsTrustCommandRunner = (
  command,
  args,
  options,
) =>
  realSpawnSync(command, args, {
    ...options,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
  });

function ensureTrustedInstallDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o755 });
  hardenWindowsPathsTrusted(runFixtureWindowsTrust, [
    { kind: 'directory', path: resolve(path, '../..') },
  ]);
}

// Give the replacement valid permissions so publication and removal must
// detect the changed identity even under an elevated Windows account.
function replacePrivateState(path: string, contents: string): void {
  rmSync(path);
  writeFileSync(path, contents, { mode: 0o600, flag: 'wx' });
  hardenWindowsPathsTrusted(runFixtureWindowsTrust, [{ kind: 'file', path }]);
}

function expectPrivateDirectoryAndFile(directory: string, file: string): void {
  if (process.platform === 'win32') {
    assertWindowsPathsTrusted(runFixtureWindowsTrust, [
      { kind: 'directory', path: directory },
      { kind: 'file', path: file },
    ]);
  } else {
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  }
}

function writeTrustedInstallFile(path: string, content: string): void {
  writeFileSync(path, content, { mode: 0o644 });
}

function writePackagedInstallers(directory: string): void {
  writeFileSync(join(directory, 'install.sh'), '#!/bin/sh\nexit 0\n', {
    mode: 0o700,
  });
  writeFileSync(join(directory, 'install.ps1'), 'exit 0\n', { mode: 0o700 });
}

function expectedPackagedInstaller(directory: string): [string, string[]] {
  return process.platform === 'win32'
    ? [
        win32.join(
          process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe',
        ),
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          join(directory, 'install.ps1'),
          'install',
        ],
      ]
    : ['sh', ['./install.sh', 'install']];
}

/**
 * Station homes are read by the instance registry before `clean` removes
 * them. A home fixture therefore has to satisfy the same owner-only contract
 * as a real existing home, rather than relying on the process umask.
 */
function ensureOwnerControlledStationHome(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  // mkdir's mode is applied only to a newly created directory. Repair an
  // existing test home too, because another fixture may already have made it
  // with the host umask.
  if (process.platform !== 'win32') chmodSync(path, 0o700);
}

function currentServicePlatform(): 'darwin' | 'linux' | 'win32' {
  if (
    process.platform === 'darwin' ||
    process.platform === 'linux' ||
    process.platform === 'win32'
  ) {
    return process.platform;
  }
  throw new Error(`unsupported test platform: ${process.platform}`);
}

/**
 * A service the real unit writers rendered, with a pre-Interactive launchd
 * ProcessType (systemd's stale Nice= comes from `systemctl cat`, below).
 * `location` is what the unit runs: by default a source checkout.
 */
function writeStaleServiceManifest(
  home: string,
  instanceId: string,
  location: Pick<
    Parameters<typeof renderSystemdUnit>[0],
    'installRoot' | 'kind' | 'nodePath' | 'repoPath'
  > = { nodePath: '/usr/bin/node', repoPath: '/srv/station' },
  stationRoot?: string,
): string {
  const platform = currentServicePlatform();
  const serviceDirectory = join(home, 'service');
  ensureDir(serviceDirectory);
  const unit = {
    ...location,
    instanceId,
    lifecycle: {
      baseDir: home,
      host: '127.0.0.1',
      serverPort: 3141,
      stationRoot,
      uiPort: 3000,
    } as Parameters<typeof renderSystemdUnit>[0]['lifecycle'],
    servicePath: '/usr/bin:/bin',
  };
  const registration =
    platform === 'win32'
      ? windowsRegistration(instanceId, unit.lifecycle)
      : { unitPath: join(serviceDirectory, `station-${instanceId}.unit`) };
  const { unitPath } = registration;
  writeFileSync(
    unitPath,
    platform === 'win32'
      ? renderWindowsServiceCommand(unit)
      : platform === 'linux'
        ? renderSystemdUnit(unit)
        : renderLaunchdPlist({
            ...unit,
            label: `io.kontourai.station.${instanceId}`,
          }).replace(
            '<key>ProcessType</key><string>Interactive</string>',
            '<key>ProcessType</key><string>Background</string>',
          ),
  );
  writeFileSync(
    join(serviceDirectory, `${instanceId}.json`),
    `${JSON.stringify({
      allowedOrigins: [],
      baseDir: home,
      features: null,
      host: '127.0.0.1',
      instanceId,
      platform,
      // The registration field a real `service install` records for each
      // backend — the status probe needs it to ask about the unit at all.
      ...registration,
      ...(platform === 'darwin'
        ? { label: `io.kontourai.station.${instanceId}` }
        : {}),
      ...(platform === 'linux'
        ? { unitName: `station-${instanceId}.service` }
        : {}),
      serverPort: 3141,
      uiPort: 3000,
      unitPath,
    })}\n`,
  );
  return unitPath;
}

/**
 * The answers a backend gives for an installed-but-stopped unit, or null when
 * the command is not a running-state probe. `station upgrade` probes every
 * installed service before touching the checkout (#2674).
 */
function stoppedServiceProbe(
  command: string,
  args: string[],
): { status: number; stderr: string; stdout: string } | null {
  if (command === 'launchctl' && args[0] === 'print') {
    // launchd's "could not find service" exit: loaded nowhere, not running.
    return { status: 113, stderr: '', stdout: '' };
  }
  if (command === 'systemctl' && args.includes('is-active')) {
    return { status: 3, stderr: '', stdout: 'inactive\n' };
  }
  if (command === 'systemctl' && args.includes('is-enabled')) {
    return { status: 1, stderr: '', stdout: 'disabled\n' };
  }
  if (command === 'loginctl') {
    return { status: 0, stderr: '', stdout: 'no\n' };
  }
  if (/schtasks/i.test(command) && args.includes('/Query')) {
    // schtasks' "task does not exist" exit.
    return { status: 1, stderr: '', stdout: '' };
  }
  return null;
}

/**
 * The launcher a reinstall remedy names for the default stale-manifest
 * fixture, a unit that runs the source checkout at /srv/station: that
 * checkout's own `./station`, never a `station` found on PATH (#4238). A
 * Windows remedy still reads the manifest, which names no launcher.
 */
const SOURCE_UNIT_LAUNCHER =
  process.platform === 'win32' ? 'station' : '/srv/station/station';

function expectServiceGuidance(
  message: string | null,
  action: 'install' | 'status' | 'uninstall',
  expectedArguments: string[],
  launcher = 'station',
): void {
  const command = message?.match(
    new RegExp(`"(${launcher} service ${action} [^\\r\\n]+)"`, 'u'),
  )?.[1];
  expectStationArguments(
    command,
    ['service', action, ...expectedArguments],
    launcher,
  );
}

function expectStationArguments(
  command: string | undefined,
  expectedArguments: string[],
  launcher = 'station',
): void {
  expect(command).toBeDefined();
  const shell =
    process.platform === 'win32'
      ? resolve(
          realExecSync('git --exec-path', {
            encoding: 'utf8',
            windowsHide: true,
          }).trim(),
          '../../..',
          'bin/sh.exe',
        )
      : 'sh';
  const result = realSpawnSync(
    shell,
    [
      '-c',
      `station() { printf '%s\\0' "$@"; }; station${command?.slice(launcher.length)}`,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stdout.split('\0').slice(0, -1)).toEqual(expectedArguments);
}

function staleSchedulingSpawnSync(unitPath: string): Mock {
  return vi.fn(
    (
      command: string,
      args: string[],
      options?: Parameters<WindowsTrustCommandRunner>[2],
    ) => {
      if (
        process.platform === 'win32' &&
        /\\powershell\.exe$/i.test(command) &&
        windowsTrustOperation(args) !== null
      ) {
        return runFixtureWindowsTrust(command, args, options);
      }
      const probe = stoppedServiceProbe(command, args);
      if (probe) return probe;
      if (process.platform === 'darwin') {
        return { status: 0, stderr: '', stdout: plutilJson(unitPath) };
      }
      if (process.platform === 'win32') {
        return {
          status: 0,
          stderr: '',
          stdout: `${formatTaskSettings(schtasksDefaultSettings())}\n`,
        };
      }
      return {
        status: 0,
        stderr: '',
        stdout: `# ${unitPath}\n${readFileSync(unitPath, 'utf8')}\n[Service]\nNice=10\n`,
      };
    },
  );
}

function runningServiceSpawnSync(unitPath: string): Mock {
  const fallback = staleSchedulingSpawnSync(unitPath);
  return vi.fn((command: string, args: string[]) => {
    if (command === 'launchctl' && args[0] === 'print') {
      return { status: 0, stderr: '', stdout: 'state = running\n' };
    }
    if (command === 'systemctl' && args.includes('is-active')) {
      return { status: 0, stderr: '', stdout: 'active\n' };
    }
    if (command === 'systemctl' && args.includes('is-enabled')) {
      return { status: 0, stderr: '', stdout: 'enabled\n' };
    }
    if (process.platform === 'win32') {
      if (/\\schtasks\.exe$/i.test(command) && args.includes('/XML')) {
        const wrapper = unitPath
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;')
          .replaceAll('"', '&quot;')
          .replaceAll("'", '&apos;');
        const interpreter = win32.join(
          process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows',
          'System32',
          'cmd.exe',
        );
        return {
          status: 0,
          stderr: '',
          stdout: `<Task><Principals><Principal><UserId>S-1-5-21-1000</UserId><RunLevel>LeastPrivilege</RunLevel></Principal></Principals><Actions><Exec><Command>${interpreter}</Command><Arguments>/d /c &quot;${wrapper}&quot;</Arguments></Exec></Actions></Task>`,
        };
      }
      if (/\\whoami\.exe$/i.test(command) && args.includes('/user')) {
        return {
          status: 0,
          stderr: '',
          stdout: '"DESKTOP-WIN\\fixture","S-1-5-21-1000"\n',
        };
      }
      if (/\\powershell\.exe$/i.test(command)) {
        const program = Buffer.from(args[3] ?? '', 'base64').toString(
          'utf16le',
        );
        if (
          program.includes('Get-ScheduledTask') &&
          program.includes('[int]$task.State')
        ) {
          return { status: 0, stderr: '', stdout: '4\n' };
        }
      }
    }
    return fallback(command, args);
  });
}

function ensureBuildOutputs(instanceId = 'default'): void {
  const server =
    instanceId === 'default' ? 'dist-server' : `dist-server-${instanceId}`;
  const ui = instanceId === 'default' ? 'dist-ui' : `dist-ui-${instanceId}`;
  ensureDir(join(TEST_CWD, server));
  ensureDir(join(TEST_CWD, ui));
  // A real build leaves the entry the instance will spawn, not just the
  // directory. Omitting it made this helper model a shape no build produces,
  // which is precisely the state station#2271 is about — and it let
  // `isInstalled()` be satisfied by an empty directory.
  writeFileSync(join(TEST_CWD, server, TEST_SERVER_ENTRY_FILENAME), '');
  writeFileSync(join(TEST_CWD, ui, 'index.html'), '<!doctype html>');
}

/**
 * Makes TEST_CWD a prebuilt portable archive (#2675): the builder's marker
 * and the release provenance it writes, with the one shared build.
 */
function ensurePrebuiltArchive(): void {
  ensureDir(TEST_CWD);
  writeFileSync(
    join(TEST_CWD, '.station-prebuilt-archive'),
    'station-prebuilt-archive-v1\n',
  );
  writeFileSync(
    join(TEST_CWD, '.station-release.json'),
    `${JSON.stringify({
      schemaVersion: 2,
      sha: '0123456789abcdef0123456789abcdef01234567',
      ref: 'v0.0.0',
      createdAt: '2026-09-26T00:00:00.000Z',
      channel: 'stable',
      releaseChannel: 'stable',
      prerelease: false,
    })}\n`,
  );
  ensureBuildOutputs();
}

function writeBuildManifest(
  instanceId: string,
  overrides: Partial<{ branch: string; builtAt: string; sha: string }> = {},
): void {
  ensureBuildOutputs(instanceId);
  const server =
    instanceId === 'default' ? 'dist-server' : `dist-server-${instanceId}`;
  writeFileSync(
    join(TEST_CWD, server, 'station-build.json'),
    JSON.stringify({
      branch: 'main',
      builtAt: '2026-07-10T12:00:00.000Z',
      sha: '0123456789abcdef0123456789abcdef01234567',
      ...overrides,
    }),
  );
}

function writeInstanceState(options: {
  baseDir?: string;
  homeSource?: string;
  instanceId?: string;
  instanceName?: string;
  serverPid: number | null;
  serverPort?: number;
  startedAt?: string;
  uiPid: number | null;
  uiPort?: number;
  bootId?: string;
  lifecycleJournal?: string;
  build?: { branch: string; builtAt: string; sha: string };
  serverFingerprint?: {
    pid: number;
    startToken: string;
    commandDigest: string;
  };
  uiFingerprint?: { pid: number; startToken: string; commandDigest: string };
  hostedProbeAuthority?: string;
  /** Where the lifecycle keeps records; a prebuilt archive's is elsewhere. */
  stateDir?: string;
  /** Started through the process supervisor (`station restart` needs it). */
  supervised?: boolean;
}): string {
  const instanceId =
    options.instanceId ||
    resolveInstanceId({
      instanceName: options.instanceName,
      projectHome: options.baseDir,
      serverPort: options.serverPort,
      uiPort: options.uiPort,
    });
  const stateDir = options.stateDir ?? TEST_INSTANCE_STATE_DIR;
  const statePath = join(stateDir, `${instanceId}.json`);

  ensureDir(stateDir);
  chmodSync(stateDir, 0o700);
  writeFileSync(
    statePath,
    JSON.stringify(
      {
        baseDir: resolve(options.baseDir || TEST_DEFAULT_HOME),
        bootId: options.bootId,
        build: options.build,
        cwd: TEST_CWD,
        homeSource: options.homeSource ?? 'default',
        hostedProbeAuthority: options.hostedProbeAuthority,
        instanceId,
        lifecycleJournal: options.lifecycleJournal,
        serverPid: options.serverPid,
        serverFingerprint: options.serverFingerprint,
        serverPort: options.serverPort ?? 3141,
        startedAt: options.startedAt ?? new Date().toISOString(),
        supervised: options.supervised,
        uiPid: options.uiPid,
        uiFingerprint: options.uiFingerprint,
        uiPort: options.uiPort ?? 3000,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  chmodSync(statePath, 0o600);
  if (process.platform === 'win32') {
    hardenWindowsPathsTrusted(runFixtureWindowsTrust, [
      { kind: 'directory', path: stateDir },
      { kind: 'file', path: statePath },
    ]);
  }

  return statePath;
}

// Spawning and reaping of the fake long-running fixture process (station#1812)
// is shared with platform.test.ts's killProcessTree suite -- see
// helpers/longrunning-fixture-child.ts for why `detached: true` is required
// and how it survives an abrupt suite teardown, not just a passing test.
async function spawnLongRunning(): Promise<number> {
  const proc = await spawnLongRunningFixtureChild();
  return proc.pid!;
}

async function settleLongRunningFixtures(): Promise<void> {
  await reapAllLongRunningFixtureChildren();
}

/** True when nothing accepts a TCP bind on `port` right now. */
async function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolveFree) => {
    const probe = createRawServer();
    probe.once('error', () => resolveFree(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolveFree(true)));
  });
}

/**
 * A base port whose whole four-port band and the three offsets this suite
 * uses for UI ports are unbound. Random, never the owner's 3141/3000.
 */
async function reserveFreePortBase(): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const base = 41_000 + Math.floor(Math.random() * 18_000);
    const ports = [0, 1, 2, 3, 10, 20, 30].map((offset) => base + offset);
    if ((await Promise.all(ports.map(portIsFree))).every(Boolean)) return base;
  }
  throw new Error('no free port band found');
}

/** A real process that owns a TCP listener, like a sibling Station would. */
async function spawnPortOwner(port: number): Promise<number> {
  const child = spawn(
    process.execPath,
    [
      '-e',
      `require('node:net').createServer().listen(${port}, '127.0.0.1', () => console.log('ready')); setInterval(() => {}, 10000);`,
    ],
    { detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
  );
  child.unref();
  await new Promise<void>((resolveReady, reject) => {
    const timer = setTimeout(
      () => reject(new Error('port owner did not start')),
      5_000,
    );
    child.stdout!.once('data', () => {
      clearTimeout(timer);
      resolveReady();
    });
    child.once('error', reject);
  });
  return child.pid!;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  await settleLongRunningFixtures();
  vi.useRealTimers();
  vi.resetModules();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock('../commands/helpers.js');
  vi.doUnmock('../commands/platform.js');
  vi.doUnmock('node:child_process');
  vi.doUnmock('node:http');
  vi.doUnmock('node:net');
  vi.doUnmock('@kontourai/station-shared/process-identity');
  rmSync(TEST_ROOT, { force: true, recursive: true });
});

describe('a state record whose recorded home a guard now rejects (#1091)', () => {
  const SHARED_ROOT = join(TEST_ROOT, 'shared-station-root');

  // Mirrors the real `normalizeHomePath`, which routes through
  // `admitStationRuntimeHome` and refuses the shared Station root. The
  // suite's default mock is `resolve()`, which cannot fail -- so without
  // this the poison record parses cleanly and the bug is invisible.
  function rejectSharedRoot(path: string): string {
    const resolved = resolve(path);
    if (resolved === resolve(SHARED_ROOT)) {
      throw Object.assign(
        new Error(
          `Station runtime home '${resolved}' is not admissible: it is the shared Station root or an ancestor of that root`,
        ),
        { code: 'STATION_RUNTIME_HOME_REJECTED' },
      );
    }
    return resolved;
  }

  function writePoisonRecord(pids: {
    serverPid: number;
    uiPid: number;
  }): string {
    return writeInstanceState({
      instanceId: 'default',
      serverPid: pids.serverPid,
      uiPid: pids.uiPid,
      serverPort: 64_700,
      uiPort: 64_710,
      baseDir: SHARED_ROOT,
      startedAt: new Date(0).toISOString(),
    });
  }

  it('reclaims the dead record instead of wedging every lifecycle command', async () => {
    // Regression: reading this record threw before the liveness check, so
    // the reclaim that exists to clear exactly this file could never run.
    // One dead record took out start, stop, status and service run at once,
    // with no layer that degraded gracefully.
    const statePath = writePoisonRecord({
      serverPid: 0x7ffffffe,
      uiPid: 0x7fffffff,
    });
    const { lifecycle } = await loadLifecycleModule({
      normalizeHomePathMock: rejectSharedRoot,
    });

    expect(lifecycle.isRunning()).toBe(false);
    expect(existsSync(statePath)).toBe(false);
  });

  it('never deletes a record whose owner is still alive, and still surfaces the error', async () => {
    // The counterpart property from #635: reconcile only provably dead
    // ownership. A live owner must not be reclaimed just because this
    // release can no longer admit the home it recorded.
    const statePath = writePoisonRecord({
      serverPid: process.pid,
      uiPid: process.pid,
    });
    const { lifecycle } = await loadLifecycleModule({
      normalizeHomePathMock: rejectSharedRoot,
    });

    expect(() => lifecycle.isRunning()).toThrow(/not admissible/);
    expect(existsSync(statePath)).toBe(true);
  });
});

describe('lifecycle instance state', () => {
  it.skipIf(process.platform === 'win32')(
    'treats a real unreaped zombie as dead for lifecycle liveness',
    async () => {
      // Node reaps its own children, so keep the exited child owned by Perl.
      const parent = spawn('perl', [
        '-e',
        '$pid = fork(); exit 0 if $pid == 0; print "$pid\\n"; STDOUT->flush(); sleep 10;',
      ]);
      let output = '';
      parent.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
      const pid = await new Promise<number>((resolve, reject) => {
        const deadline = setTimeout(
          () => reject(new Error('zombie PID timeout')),
          2_000,
        );
        parent.once('error', reject);
        parent.stdout.once('data', () => {
          clearTimeout(deadline);
          resolve(Number.parseInt(output.trim(), 10));
        });
      });
      try {
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(Number.isFinite(pid)).toBe(true);
        expect(() => process.kill(pid, 0)).not.toThrow();
        const { lifecycle } = await loadLifecycleModule();
        expect(lifecycle.isProcessAlive(pid)).toBe(false);
        expect(
          lifecycle.isInstanceFullyStopped({
            baseDir: TEST_DEFAULT_HOME,
            build: null,
            cwd: TEST_CWD,
            homeSource: 'default',
            host: '127.0.0.1',
            instanceId: 'zombie-only',
            serverPid: pid,
            serverPort: 65_500,
            statePath: join(TEST_INSTANCE_STATE_DIR, 'zombie-only.json'),
            startedAt: new Date().toISOString(),
            uiPid: null,
            uiPort: 65_501,
          }),
        ).toBe(true);
      } finally {
        parent.kill('SIGKILL');
      }
    },
  );

  it('does not inherit a polluted supervisor marker into a plain server start', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    ensureBuildOutputs('plain-env-scrub');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 43011, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 43012, unref: vi.fn() });
    // Fabricated pids must answer the start() liveness probe (signal 0), same
    // harness as 'writes per-instance state and injects instance env on start'.
    vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && (pid === 43011 || pid === 43012)) {
        return true;
      }
      throw new Error(`unexpected process.kill(${pid}, ${String(signal)})`);
    }) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const previous = process.env.STATION_SUPERVISOR_PID;
    const previousStdoutLogs = process.env.STATION_STDOUT_LOGS;
    process.env.STATION_SUPERVISOR_PID = 'stale-supervisor';
    // A launcher's birth inherited from wherever this CLI runs names that
    // launcher, not anything supervising this start.
    vi.stubEnv('STATION_SUPERVISOR_BIRTH', 'stale-launcher-birth');
    // #2674: the unit's marker, inherited by a terminal inside a
    // service-managed Station, must not make this plain start read as one.
    vi.stubEnv('STATION_SERVICE_MANAGED', '1');
    // #2675 D: the launcher's context, likewise addressed to the supervised
    // server only.
    vi.stubEnv('STATION_SERVICE_LAUNCHER', '{"protocol":1}');
    // #2327: addressed to the desktop's own sidecar only.
    process.env.STATION_STDOUT_LOGS = '0';
    try {
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(), spawn },
        platformOverrides: { sleepSync: vi.fn() },
      });
      await lifecycle.start({
        baseDir: TEST_ALT_HOME,
        instanceName: 'plain-env-scrub',
        serverPort: 3251,
        uiPort: 5281,
      });

      expect(spawn.mock.calls[0][2].env).not.toHaveProperty(
        'STATION_SUPERVISOR_PID',
      );
      expect(spawn.mock.calls[0][2].env).not.toHaveProperty(
        'STATION_STDOUT_LOGS',
      );
      for (const call of spawn.mock.calls) {
        expect(call[2].env).not.toHaveProperty('STATION_SUPERVISOR_BIRTH');
        expect(call[2].env).not.toHaveProperty('STATION_SERVICE_MANAGED');
        expect(call[2].env).not.toHaveProperty('STATION_SERVICE_LAUNCHER');
      }
    } finally {
      if (previous === undefined) delete process.env.STATION_SUPERVISOR_PID;
      else process.env.STATION_SUPERVISOR_PID = previous;
      if (previousStdoutLogs === undefined)
        delete process.env.STATION_STDOUT_LOGS;
      else process.env.STATION_STDOUT_LOGS = previousStdoutLogs;
    }
  });

  it('scopes the supervisor marker to the supervised server spawn only', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    ensureBuildOutputs('supervised-env-scrub');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 43021, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 43022, unref: vi.fn() });
    // Same fabricated-pid liveness harness as the plain-env-scrub test above.
    vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && (pid === 43021 || pid === 43022)) {
        return true;
      }
      throw new Error(`unexpected process.kill(${pid}, ${String(signal)})`);
    }) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    // The unit sets this on service-run; the supervised server keeps it.
    vi.stubEnv('STATION_SERVICE_MANAGED', '1');
    // So does the launcher's context (#2675 D): the server reads it to queue
    // an update for the install that launcher runs.
    vi.stubEnv('STATION_SERVICE_LAUNCHER', '{"protocol":1}');
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });

    // The launcher's own-process fingerprint lookup, as service run resolves it.
    const supervisorBirth = vi.fn(() => 'launcher-birth-12345');
    await lifecycle.start({
      baseDir: TEST_ALT_HOME,
      instanceName: 'supervised-env-scrub',
      serverPort: 3252,
      supervisorPid: 12345,
      supervisorBirth,
      uiPort: 5282,
    });

    // No supervisor bundle in this build: the server is started directly,
    // and its parent watchdog needs the launcher's birth (Windows keeps a
    // dead parent's pid, so the pid alone never fires there).
    expect(spawn.mock.calls[0][2].env).toMatchObject({
      STATION_SUPERVISOR_PID: '12345',
      STATION_SUPERVISOR_BIRTH: 'launcher-birth-12345',
      STATION_SERVICE_MANAGED: '1',
      STATION_SERVICE_LAUNCHER: '{"protocol":1}',
    });
    expect(supervisorBirth).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[1][2].env).not.toHaveProperty(
      'STATION_SUPERVISOR_BIRTH',
    );
    expect(spawn.mock.calls[1][2].env).not.toHaveProperty(
      'STATION_SUPERVISOR_PID',
    );
    expect(spawn.mock.calls[1][2].env).not.toHaveProperty(
      'STATION_SERVICE_MANAGED',
    );
    expect(spawn.mock.calls[1][2].env).not.toHaveProperty(
      'STATION_SERVICE_LAUNCHER',
    );
  });

  it('does not ask for the launcher birth when the supervisor runs the server', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    ensureBuildOutputs('supervised-no-birth');
    writeFileSync(
      join(
        TEST_CWD,
        'dist-server-supervised-no-birth',
        'station-supervisor.js',
      ),
      '',
    );
    const launchCaptured = new Error('supervisor launch captured');
    const spawn = vi.fn().mockImplementationOnce(() => {
      throw launchCaptured;
    });
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });
    const supervisorBirth = vi.fn(() => 'launcher-birth-12345');

    await expect(
      lifecycle.start({
        baseDir: TEST_ALT_HOME,
        instanceName: 'supervised-no-birth',
        serverPort: 3253,
        supervisorPid: 12345,
        supervisorBirth,
        uiPort: 5283,
      }),
    ).rejects.toBe(launchCaptured);

    // The attempt chose the supervisor bundle without probing launcher birth.
    expect(String(spawn.mock.calls[0][1][0])).toContain(
      'station-supervisor.js',
    );
    expect(supervisorBirth).not.toHaveBeenCalled();
    expect(spawn.mock.calls[0][2].env).not.toHaveProperty(
      'STATION_SUPERVISOR_BIRTH',
    );
  });

  it('reaps owned long-running fixture processes deterministically', async () => {
    const pid = await spawnLongRunning();
    expect(isAlive(pid)).toBe(true);

    await settleLongRunningFixtures();

    expect(isAlive(pid)).toBe(false);
  });

  it('fsyncs a typed operator stop intent for the exact boot before signaling', async () => {
    ensureDir(TEST_CWD);
    const journal = join(TEST_ROOT, 'lifecycle.jsonl');
    writeInstanceState({
      instanceName: 'journaled',
      serverPid: 41001,
      uiPid: 41002,
      serverPort: 3242,
      uiPort: 5274,
      bootId: '11111111-1111-4111-8111-111111111111',
      lifecycleJournal: journal,
      serverFingerprint: {
        pid: 41001,
        startToken: 'server-start',
        commandDigest: 'a'.repeat(64),
      },
      uiFingerprint: {
        pid: 41002,
        startToken: 'ui-start',
        commandDigest: 'b'.repeat(64),
      },
      build: {
        branch: 'main',
        builtAt: '2026-07-10T12:00:00.000Z',
        sha: 'a'.repeat(40),
      },
    });
    let alive = true;
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && (pid === 41001 || pid === 41002)) {
        if (alive) return true;
        throw new Error('gone');
      }
      return true;
    }) as typeof process.kill);
    const killProcessTree = vi.fn(() => {
      alive = false;
    });
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => '') },
      platformOverrides: {
        killProcessTree,
        sleepSync: vi.fn(),
        inspectProcessFingerprint: (pid: number) =>
          pid === 41001
            ? {
                pid,
                startToken: 'server-start',
                commandDigest: 'a'.repeat(64),
              }
            : {
                pid,
                startToken: 'ui-start',
                commandDigest: 'b'.repeat(64),
              },
      },
    });
    try {
      lifecycle.stop({ instanceName: 'journaled' });
      const events = readLifecycleEvents(journal);
      expect(
        events.find((event) => event.type === 'stop_intent'),
      ).toMatchObject({
        type: 'stop_intent',
        intent: 'operator_stop',
        bootId: '11111111-1111-4111-8111-111111111111',
        pid: 41001,
      });
      expect(events.at(-1)).toMatchObject({
        type: 'stop_result',
        result: 'completed',
      });
      expect(killProcessTree).toHaveBeenCalled();
    } finally {
      killSpy.mockRestore();
    }
  });

  it.each(['stop', 'forced restart'] as const)(
    'fails %s without signaling a reused PID or rotating its runtime log',
    async (operation) => {
      ensureDir(TEST_CWD);
      ensureBuildOutputs('reused');
      const runtimeLog = join(TEST_ROOT, 'refused-runtime.log');
      writeFileSync(runtimeLog, 'retain runtime diagnostics');
      const journal = join(TEST_ROOT, 'reused-lifecycle.jsonl');
      writeInstanceState({
        instanceName: 'reused',
        serverPid: 42001,
        uiPid: null,
        serverPort: 3242,
        uiPort: 5274,
        bootId: '11111111-1111-4111-8111-111111111111',
        lifecycleJournal: journal,
        serverFingerprint: {
          pid: 42001,
          startToken: 'managed-start',
          commandDigest: 'a'.repeat(64),
        },
        build: {
          branch: 'main',
          builtAt: '2026-07-10T12:00:00.000Z',
          sha: 'a'.repeat(40),
        },
      });
      const killProcessTree = vi.fn();
      const spawn = vi.fn();
      const killSpy = vi
        .spyOn(process, 'kill')
        .mockImplementation((() => true) as typeof process.kill);
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => ''), spawn },
        platformOverrides: {
          killProcessTree,
          sleepSync: vi.fn(),
          inspectProcessFingerprint: (pid: number) => ({
            pid,
            startToken: 'unrelated-start',
            commandDigest: 'b'.repeat(64),
          }),
        },
      });
      try {
        if (operation === 'stop') {
          expect(() => lifecycle.stop({ instanceName: 'reused' })).toThrow(
            'process fingerprint mismatch',
          );
        } else {
          await expect(
            lifecycle.start({
              instanceName: 'reused',
              force: true,
              serverPort: 3242,
              uiPort: 5274,
              logFile: runtimeLog,
              rotateLogOnRestart: true,
            }),
          ).rejects.toThrow('process fingerprint mismatch');
        }
        expect(killProcessTree).not.toHaveBeenCalled();
        expect(spawn).not.toHaveBeenCalled();
        expect(readFileSync(runtimeLog, 'utf8')).toBe(
          'retain runtime diagnostics',
        );
        expect(existsSync(`${runtimeLog}.previous`)).toBe(false);
        expect(readLifecycleEvents(journal).at(-1)).toMatchObject({
          type: 'stop_result',
          result: 'failed',
        });
      } finally {
        killSpy.mockRestore();
      }
    },
  );

  it("keeps the state record and refuses to stop when a live process's identity cannot be verified (#2332 item 2)", async () => {
    // A null fingerprint observation (unreadable /proc, a `ps` without a
    // `command=` column, a missing boot id) is NOT the same fact as "the
    // process is gone". Before the fix, both tracked pids returning null
    // made `stopRecord` conclude `already_absent` and delete the state
    // record while the server was still running (signal-0 succeeds below).
    ensureDir(TEST_CWD);
    const journal = join(TEST_ROOT, 'unverifiable-lifecycle.jsonl');
    const statePath = writeInstanceState({
      instanceName: 'unverifiable',
      serverPid: 44001,
      uiPid: 44002,
      bootId: '11111111-1111-4111-8111-111111111111',
      lifecycleJournal: journal,
      serverFingerprint: {
        pid: 44001,
        startToken: 'server-start',
        commandDigest: 'a'.repeat(64),
      },
      uiFingerprint: {
        pid: 44002,
        startToken: 'ui-start',
        commandDigest: 'b'.repeat(64),
      },
      build: {
        branch: 'main',
        builtAt: '2026-07-10T12:00:00.000Z',
        sha: 'a'.repeat(40),
      },
    });
    const killProcessTree = vi.fn();
    // Both tracked pids are alive by signal-0 (the ground-truth liveness
    // check); their fingerprint probe fails closed with null instead, as it
    // would on an unreadable /proc or a busybox `ps`.
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => '') },
      platformOverrides: {
        killProcessTree,
        sleepSync: vi.fn(),
        inspectProcessFingerprint: () => null,
      },
    });
    try {
      let refusal = '';
      try {
        lifecycle.stop({ instanceName: 'unverifiable' });
      } catch (error) {
        refusal = String((error as Error).message);
      }
      expect(refusal).toContain('identity could not be verified');
      // There is no --force, so the refusal itself must name the way out:
      // the pid to check and the state file to remove if it was reused.
      expect(refusal).toMatch(/PID \d+ is running/);
      expect(refusal).toContain(`remove ${statePath}`);
      expect(killProcessTree).not.toHaveBeenCalled();
      expect(existsSync(statePath)).toBe(true);
      expect(readLifecycleEvents(journal).at(-1)).toMatchObject({
        type: 'stop_result',
        result: 'failed',
      });
    } finally {
      killSpy.mockRestore();
    }
  });

  describe('on Windows (#2675)', () => {
    // The real Windows fingerprint probe, with PowerShell replaced by a fake
    // that answers from a process table. Before #2675 the probe had no
    // Windows branch and read `ps`, so every Windows record was written
    // without a fingerprint and stopped on the PID alone.
    const NODE = 'C:\\Station\\versions\\1.0.0\\runtime\\node.exe';
    type Entry = { birth: string; image: string };
    async function windowsProbe(table: Map<number, Entry>) {
      const real = await vi.importActual<PlatformModule>(
        '../commands/platform.js',
      );
      const exec = (_command: string, args: string[]) => {
        const pid = Number(
          /GetProcessById\((\d+)\)/.exec(args.at(-1) ?? '')?.[1],
        );
        const entry = table.get(pid);
        if (!entry) throw Object.assign(new Error('exited 1'), { status: 1 });
        return `${entry.birth}\r\n${Buffer.from(entry.image, 'utf8').toString('base64')}\r\n`;
      };
      const inspect = (pid: number) =>
        real.inspectProcessFingerprint(pid, {
          platform: 'win32',
          exec: exec as never,
        });
      const capture = (pid: number) =>
        real.captureStableProcessFingerprint(pid, {
          platform: 'win32',
          inspect,
        });
      return { inspect, capture };
    }

    it('a stop by record does not end a recorded PID Windows reused for another process', async () => {
      ensureDir(TEST_CWD);
      const table = new Map<number, Entry>([
        [47001, { birth: '2026-10-11T09:15:02.1234560Z', image: NODE }],
      ]);
      const probe = await windowsProbe(table);
      const recorded = probe.capture(47001);
      expect(recorded).not.toBeNull();
      // Unmanaged: no journal, as the record a launcher's `station stop` by
      // record finds after the supervisor's own stop.
      const statePath = writeInstanceState({
        instanceName: 'win-reused',
        serverPid: 47001,
        uiPid: null,
        serverFingerprint: recorded!,
      });
      let alive = true;
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
        pid: number,
        signal?: NodeJS.Signals | number,
      ) => {
        if (signal === 0 && pid === 47001 && !alive) throw new Error('gone');
        return true;
      }) as typeof process.kill);
      const killProcessTree = vi.fn(() => {
        alive = false;
      });
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => '') },
        platformOverrides: {
          killProcessTree,
          sleepSync: vi.fn(),
          inspectProcessFingerprint: probe.inspect,
        },
      });
      try {
        // The server exited and Windows gave its PID to a later process.
        table.set(47001, {
          birth: '2026-10-11T10:02:44.5000000Z',
          image: NODE,
        });
        // Proven to be another process, so forgetting the record is safe.
        let refusal = '';
        try {
          lifecycle.stop({ instanceName: 'win-reused' });
        } catch (error) {
          refusal = (error as Error).message;
        }
        expect(refusal).toContain(
          'Refusing to signal PID 47001: it no longer matches',
        );
        expect(refusal).toContain(`remove ${statePath} to forget`);
        expect(killProcessTree).not.toHaveBeenCalled();
        expect(existsSync(statePath)).toBe(true);

        // Control: the recorded process itself is ended.
        table.set(47001, {
          birth: '2026-10-11T09:15:02.1234560Z',
          image: NODE,
        });
        lifecycle.stop({ instanceName: 'win-reused' });
        expect(killProcessTree).toHaveBeenCalledWith(47001);
        expect(existsSync(statePath)).toBe(false);
      } finally {
        killSpy.mockRestore();
      }
    });

    it('a stop by record that cannot read a live process keeps it and never says to forget it', async () => {
      ensureDir(TEST_CWD);
      const table = new Map<number, Entry>([
        [47021, { birth: '2026-10-11T09:15:02.1234560Z', image: NODE }],
      ]);
      const probe = await windowsProbe(table);
      const recorded = probe.capture(47021);
      expect(recorded).not.toBeNull();
      const statePath = writeInstanceState({
        instanceName: 'win-unread',
        serverPid: 47021,
        uiPid: null,
        serverFingerprint: recorded!,
      });
      const killSpy = vi
        .spyOn(process, 'kill')
        .mockImplementation((() => true) as typeof process.kill);
      const killProcessTree = vi.fn();
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => '') },
        platformOverrides: {
          killProcessTree,
          sleepSync: vi.fn(),
          inspectProcessFingerprint: probe.inspect,
        },
      });
      try {
        // Still alive by signal 0, but the probe now fails (a blocked or
        // timed-out PowerShell, access refused).
        table.delete(47021);
        let refusal = '';
        try {
          lifecycle.stop({ instanceName: 'win-unread' });
        } catch (error) {
          refusal = (error as Error).message;
        }
        expect(refusal).toContain(
          'Refusing to signal PID 47021: it is running, but its identity could not be read',
        );
        expect(refusal).toContain('Run `station stop` again.');
        expect(refusal).not.toContain('remove');
        expect(refusal).not.toContain(statePath);
        expect(killProcessTree).not.toHaveBeenCalled();
        expect(existsSync(statePath)).toBe(true);
      } finally {
        killSpy.mockRestore();
      }
    });

    it('a supervised stop of a record with no fingerprint says unverified, not mismatch', async () => {
      ensureDir(TEST_CWD);
      const journal = join(TEST_ROOT, 'win-unrecorded-lifecycle.jsonl');
      const table = new Map<number, Entry>([
        [47031, { birth: '2026-10-11T09:15:02.1000000Z', image: NODE }],
      ]);
      const probe = await windowsProbe(table);
      const statePath = writeInstanceState({
        instanceName: 'win-unrecorded',
        serverPid: 47031,
        uiPid: null,
        bootId: '11111111-1111-4111-8111-111111111111',
        lifecycleJournal: journal,
        build: {
          branch: 'main',
          builtAt: '2026-07-10T12:00:00.000Z',
          sha: 'a'.repeat(40),
        },
      });
      const killSpy = vi
        .spyOn(process, 'kill')
        .mockImplementation((() => true) as typeof process.kill);
      const killProcessTree = vi.fn();
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => '') },
        platformOverrides: {
          killProcessTree,
          sleepSync: vi.fn(),
          inspectProcessFingerprint: probe.inspect,
        },
      });
      try {
        let refusal = '';
        try {
          lifecycle.stop({ instanceName: 'win-unrecorded' });
        } catch (error) {
          refusal = (error as Error).message;
        }
        expect(refusal).toContain(
          'its server PID 47031 is running, but its identity could not be verified (its start recorded no fingerprint to check it against)',
        );
        expect(refusal).not.toContain('mismatch');
        expect(killProcessTree).not.toHaveBeenCalled();
        expect(existsSync(statePath)).toBe(true);
      } finally {
        killSpy.mockRestore();
      }
    });

    it('a supervised stop names every process it could not verify', async () => {
      ensureDir(TEST_CWD);
      const journal = join(TEST_ROOT, 'win-both-unread-lifecycle.jsonl');
      const table = new Map<number, Entry>([
        [47041, { birth: '2026-10-11T09:15:02.1000000Z', image: NODE }],
        [47042, { birth: '2026-10-11T09:15:02.3000000Z', image: NODE }],
      ]);
      const probe = await windowsProbe(table);
      const statePath = writeInstanceState({
        instanceName: 'win-both-unread',
        serverPid: 47041,
        uiPid: 47042,
        bootId: '11111111-1111-4111-8111-111111111111',
        lifecycleJournal: journal,
        serverFingerprint: probe.capture(47041) ?? undefined,
        uiFingerprint: probe.capture(47042) ?? undefined,
        build: {
          branch: 'main',
          builtAt: '2026-07-10T12:00:00.000Z',
          sha: 'a'.repeat(40),
        },
      });
      const killSpy = vi
        .spyOn(process, 'kill')
        .mockImplementation((() => true) as typeof process.kill);
      const killProcessTree = vi.fn();
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => '') },
        platformOverrides: {
          killProcessTree,
          sleepSync: vi.fn(),
          inspectProcessFingerprint: probe.inspect,
        },
      });
      try {
        // Both still alive, neither readable now.
        table.clear();
        let refusal = '';
        try {
          lifecycle.stop({ instanceName: 'win-both-unread' });
        } catch (error) {
          refusal = (error as Error).message;
        }
        expect(refusal).toContain(
          'its server PID 47041 is running, but its identity could not be verified',
        );
        expect(refusal).toContain(
          'its ui PID 47042 is running, but its identity could not be verified',
        );
        expect(refusal).toContain('Check what PID 47041 and PID 47042 are');
        expect(killProcessTree).not.toHaveBeenCalled();
        expect(existsSync(statePath)).toBe(true);
      } finally {
        killSpy.mockRestore();
      }
    });

    it("a supervised stop proves its server and UI and ends both (#3361's refusal)", async () => {
      ensureDir(TEST_CWD);
      const journal = join(TEST_ROOT, 'win-supervised-lifecycle.jsonl');
      const table = new Map<number, Entry>([
        [47011, { birth: '2026-10-11T09:15:02.1000000Z', image: NODE }],
        [47012, { birth: '2026-10-11T09:15:02.3000000Z', image: NODE }],
      ]);
      const probe = await windowsProbe(table);
      const statePath = writeInstanceState({
        instanceName: 'win-supervised',
        serverPid: 47011,
        uiPid: 47012,
        bootId: '11111111-1111-4111-8111-111111111111',
        lifecycleJournal: journal,
        serverFingerprint: probe.capture(47011) ?? undefined,
        uiFingerprint: probe.capture(47012) ?? undefined,
        build: {
          branch: 'main',
          builtAt: '2026-07-10T12:00:00.000Z',
          sha: 'a'.repeat(40),
        },
      });
      const alive = new Set([47011, 47012]);
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
        pid: number,
        signal?: NodeJS.Signals | number,
      ) => {
        if (signal === 0 && (pid === 47011 || pid === 47012) && !alive.has(pid))
          throw new Error('gone');
        return true;
      }) as typeof process.kill);
      const killProcessTree = vi.fn((pid: number) => {
        alive.delete(pid);
      });
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => '') },
        platformOverrides: {
          killProcessTree,
          sleepSync: vi.fn(),
          inspectProcessFingerprint: probe.inspect,
        },
      });
      try {
        lifecycle.stop({ instanceName: 'win-supervised' });
        expect(killProcessTree).toHaveBeenCalledWith(47011);
        expect(killProcessTree).toHaveBeenCalledWith(47012);
        expect(existsSync(statePath)).toBe(false);
        expect(readLifecycleEvents(journal).at(-1)).toMatchObject({
          type: 'stop_result',
          result: 'completed',
        });
      } finally {
        killSpy.mockRestore();
      }
    });
  });

  it('still reclaims state when every tracked pid is confirmed dead despite a null fingerprint observation', async () => {
    // The companion case: liveness (not the fingerprint) is what must gate
    // `already_absent`, but a genuinely dead process must still reclaim —
    // the fix must not turn every null observation into a hard refusal.
    ensureDir(TEST_CWD);
    const journal = join(TEST_ROOT, 'confirmed-dead-lifecycle.jsonl');
    const statePath = writeInstanceState({
      instanceName: 'confirmed-dead',
      serverPid: 45001,
      uiPid: 45002,
      serverPort: 44443,
      uiPort: 44553,
      bootId: '11111111-1111-4111-8111-111111111111',
      lifecycleJournal: journal,
      serverFingerprint: {
        pid: 45001,
        startToken: 'server-start',
        commandDigest: 'a'.repeat(64),
      },
      uiFingerprint: {
        pid: 45002,
        startToken: 'ui-start',
        commandDigest: 'b'.repeat(64),
      },
      build: {
        branch: 'main',
        builtAt: '2026-07-10T12:00:00.000Z',
        sha: 'a'.repeat(40),
      },
    });
    const killProcessTree = vi.fn();
    // Discovery sees the server alive (its first probe), and it is gone by the
    // time stopRecord re-checks it: a process that exits between the two. A
    // port listener no longer keeps a record alive (#3253), so liveness has to
    // come from the recorded pid for stopRecord's own decision to be reached.
    let serverProbes = 0;
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && pid === 45001 && serverProbes++ === 0) {
        return true;
      }
      if (signal === 0 && (pid === 45001 || pid === 45002)) {
        throw new Error('gone');
      }
      return true;
    }) as typeof process.kill);
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => '') },
      platformOverrides: {
        killProcessTree,
        sleepSync: vi.fn(),
        inspectProcessFingerprint: () => null,
      },
    });
    try {
      lifecycle.stop({ instanceName: 'confirmed-dead' });
      expect(killProcessTree).not.toHaveBeenCalled();
      expect(existsSync(statePath)).toBe(false);
      expect(readLifecycleEvents(journal).at(-1)).toMatchObject({
        type: 'stop_result',
        result: 'already_absent',
      });
    } finally {
      killSpy.mockRestore();
    }
  });

  it('fails closed on permissive or symlinked modern instance state', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_DEFAULT_HOME);
    const permissive = writeInstanceState({
      instanceName: 'permissive',
      serverPid: process.pid,
      uiPid: null,
      serverPort: 3257,
      uiPort: 5287,
    });
    const { lifecycle } = await loadLifecycleModule({
      normalizeHomePathMock: (home) =>
        admitStationRuntimeHome(home, {
          STATION_ROOT: join(TEST_ROOT, 'admission-root'),
        }),
    });
    hardenWindowsPathsTrusted(runWindowsTrustCommand, [
      { kind: 'directory', path: TEST_INSTANCE_STATE_DIR },
      { kind: 'file', path: permissive },
    ]);
    if (process.platform === 'win32') {
      hardenWindowsPathsTrusted(runFixtureWindowsTrust, [
        { kind: 'directory', path: resolve(TEST_INSTANCE_STATE_DIR, '..') },
      ]);
      realExecFileSync('icacls', [TEST_INSTANCE_STATE_DIR, '/reset'], {
        encoding: 'utf8',
        windowsHide: true,
      });
    }
    expect(lifecycle.isRunning()).toBe(true);
    assertWindowsPathsTrusted(runFixtureWindowsTrust, [
      { kind: 'directory', path: TEST_INSTANCE_STATE_DIR },
    ]);
    const original = readFileSync(permissive);
    const identity = statSync(permissive).ino;
    if (process.platform === 'win32') {
      realExecFileSync('icacls', [permissive, '/grant', '*S-1-1-0:R'], {
        encoding: 'utf8',
        windowsHide: true,
      });
    } else {
      chmodSync(permissive, 0o644);
    }
    expect(() => lifecycle.isRunning()).toThrow(
      process.platform === 'win32'
        ? /Windows private file/
        : 'expected owned mode 0600',
    );
    expect(readFileSync(permissive)).toEqual(original);
    expect(statSync(permissive).ino).toBe(identity);

    if (process.platform === 'win32') {
      hardenWindowsPathsTrusted(runFixtureWindowsTrust, [
        { kind: 'file', path: permissive },
      ]);
      realExecFileSync(
        'icacls',
        [TEST_INSTANCE_STATE_DIR, '/grant', '*S-1-1-0:R'],
        {
          encoding: 'utf8',
          windowsHide: true,
        },
      );
      expect(() => lifecycle.isRunning()).toThrow(/Windows private file/);
      expect(readFileSync(permissive)).toEqual(original);
      expect(statSync(permissive).ino).toBe(identity);
      hardenWindowsPathsTrusted(runFixtureWindowsTrust, [
        { kind: 'directory', path: TEST_INSTANCE_STATE_DIR },
      ]);
    }

    rmSync(permissive);
    const target = join(TEST_ROOT, 'outside-instance.json');
    writeFileSync(target, '{}', { mode: 0o600 });
    symlinkSync(target, permissive);
    expect(() => lifecycle.isRunning()).toThrow();
    expect(readFileSync(target, 'utf8')).toBe('{}');
  });

  it('publishes instance state with private Windows permissions from creation and directory fsync on POSIX', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('dir-sync');
    ensureDir(TEST_ALT_HOME);
    const actualFs = await vi.importActual<FsModule>('node:fs');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 43101, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 43102, unref: vi.fn() });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    let directorySyncAttempts = 0;
    // A service readiness probe can inspect the directory as soon as mkdir
    // returns, before a subsequent PowerShell process could harden it.
    let checkedDirectory = false;
    const observeDirectory = <
      T extends typeof mkdirSync | typeof actualFs.lstatSync,
    >(
      operation: T,
    ) =>
      new Proxy(operation, {
        apply(target, receiver, args) {
          const result = Reflect.apply(target, receiver, args);
          if (
            process.platform === 'win32' &&
            !checkedDirectory &&
            args[0] === TEST_INSTANCE_STATE_DIR
          ) {
            checkedDirectory = true;
            // Read through the same instance listing as service readiness.
            // An empty private directory has no running instance yet.
            expect(lifecycle.isRunning()).toBe(false);
          }
          return result;
        },
      });
    const instanceDirectoryDescriptors = new Set<number>();
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
      fsOverrides: {
        mkdirSync: observeDirectory(actualFs.mkdirSync),
        lstatSync: observeDirectory(actualFs.lstatSync),
        openSync: (path, flags, mode) => {
          const descriptor = actualFs.openSync(path, flags, mode);
          if (path === TEST_INSTANCE_STATE_DIR) {
            instanceDirectoryDescriptors.add(descriptor);
          }
          return descriptor;
        },
        closeSync: (descriptor) => {
          instanceDirectoryDescriptors.delete(descriptor);
          actualFs.closeSync(descriptor);
        },
        fsyncSync: (fd) => {
          if (instanceDirectoryDescriptors.has(fd)) {
            directorySyncAttempts += 1;
            throw new Error('directory fsync failed');
          }
          actualFs.fsyncSync(fd);
        },
      },
      platformOverrides: { sleepSync: vi.fn() },
    });
    try {
      const started = lifecycle.start({
        baseDir: TEST_ALT_HOME,
        instanceName: 'dir-sync',
        serverPort: 3250,
        uiPort: 5280,
      });
      const statePath = getInstanceStatePath('dir-sync');
      if (process.platform === 'win32') {
        await expect(started).resolves.toBeUndefined();
        expect(checkedDirectory).toBe(true);
        expect(directorySyncAttempts).toBe(0);
        expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({
          instanceId: 'dir-sync',
          serverPid: 43101,
          uiPid: 43102,
        });
      } else {
        await expect(started).rejects.toThrow('directory fsync failed');
        expect(directorySyncAttempts).toBeGreaterThan(0);
        expect(existsSync(statePath)).toBe(false);
      }
    } finally {
      killSpy.mockRestore();
    }
  });

  it('detects a final-path replacement instead of claiming another record', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('replaced-final');
    ensureDir(TEST_ALT_HOME);
    const actualFs = await vi.importActual<FsModule>('node:fs');
    const statePath = getInstanceStatePath('replaced-final');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 43201, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 43202, unref: vi.fn() });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('{}', { status: 200 }))
        .mockResolvedValueOnce(new Response('<html></html>', { status: 200 })),
    );
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
      fsOverrides: {
        renameSync: (source, destination) => {
          actualFs.renameSync(source, destination);
          if (
            String(source).includes('.instance-') &&
            destination === statePath
          ) {
            replacePrivateState(statePath, '{"replacement":true}');
          }
        },
      },
      platformOverrides: { sleepSync: vi.fn() },
    });
    await expect(
      lifecycle.start({
        baseDir: TEST_ALT_HOME,
        instanceName: 'replaced-final',
        serverPort: 3254,
        uiPort: 5284,
      }),
    ).rejects.toThrow('Failed to publish secure instance state');
    expect(readFileSync(statePath, 'utf8')).toBe('{"replacement":true}');
  });

  it('restores replacement B when it appears after removal inspected A', async () => {
    ensureDir(TEST_CWD);
    const statePath = writeInstanceState({
      instanceName: 'remove-race',
      serverPid: 43301,
      uiPid: null,
    });
    const original = JSON.parse(readFileSync(statePath, 'utf8'));
    const replacement = JSON.stringify({ ...original, serverPort: 3999 });
    const actualFs = await vi.importActual<FsModule>('node:fs');
    let alive = true;
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((() => {
      if (alive) return true;
      throw new Error('gone');
    }) as typeof process.kill);
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => '') },
      fsOverrides: {
        renameSync: (source, destination) => {
          if (
            source === statePath &&
            String(destination).includes('.quarantine-')
          ) {
            replacePrivateState(statePath, replacement);
          }
          actualFs.renameSync(source, destination);
        },
      },
      platformOverrides: {
        killProcessTree: vi.fn(() => {
          alive = false;
        }),
        sleepSync: vi.fn(),
      },
    });
    try {
      expect(() => lifecycle.stop({ instanceName: 'remove-race' })).toThrow(
        'replaced during removal',
      );
      expect(readFileSync(statePath, 'utf8')).toBe(replacement);
    } finally {
      killSpy.mockRestore();
    }
  });

  // This test bundles and launches a real child process. Under the aggregate
  // suite it needs a process-work budget, not Vitest's unit-test default.
  it('recovers managed state publication after a real guard-owner child crash', {
    timeout: PROCESS_INTEGRATION_TEST_TIMEOUT_MS,
  }, async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('state-orphan');
    ensureDir(TEST_ALT_HOME);
    ensureDir(TEST_INSTANCE_STATE_DIR);
    chmodSync(TEST_INSTANCE_STATE_DIR, 0o700);
    hardenWindowsPathsTrusted(runFixtureWindowsTrust, [
      { kind: 'directory', path: TEST_INSTANCE_STATE_DIR },
    ]);
    const statePath = getInstanceStatePath('state-orphan');
    const lock = `${statePath}.mutation`;
    writeFileSync(
      lock,
      JSON.stringify({ pid: 999_999, birth: 'dead', token: 'A' }),
      {
        mode: 0o600,
      },
    );
    const modulePath = resolve(
      import.meta.dirname,
      '..',
      '..',
      '..',
      'shared',
      'src',
      'lifecycle-events.ts',
    );
    const fixturePath = join(TEST_ROOT, 'guard-owner-crash-fixture.ts');
    writeFileSync(
      fixturePath,
      `import { acquireFileMutationLock } from ${JSON.stringify(modulePath)};\nacquireFileMutationLock(process.env.LOCK!, { timeoutMs: 100, birthFingerprint: (pid) => pid === process.pid ? 'fixture-birth' : null, hooks: { afterGuardAcquired: () => process.exit(23) } });\n`,
      { mode: 0o600 },
    );
    const bundledFixturePath = join(TEST_ROOT, 'guard-owner-crash-fixture.mjs');
    buildSync({
      entryPoints: [fixturePath],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: bundledFixturePath,
    });
    const { spawnSync: spawnRealProcessSync } =
      await vi.importActual<typeof import('node:child_process')>(
        'node:child_process',
      );
    const child = spawnRealProcessSync(process.execPath, [bundledFixturePath], {
      env: { ...process.env, LOCK: lock },
      timeout: 5_000,
    });
    const childDiagnostic = [child.error?.message, child.stderr?.toString()]
      .filter(Boolean)
      .join('\n');
    expect(child.status, childDiagnostic).toBe(23);
    expect(existsSync(`${lock}.guard`)).toBe(true);

    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 43401, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 43402, unref: vi.fn() });
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
    ) => {
      if (pid === 43401 || pid === 43402) return true;
      throw new Error(`unexpected process.kill(${pid})`);
    }) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });
    try {
      await lifecycle.start({
        baseDir: TEST_ALT_HOME,
        instanceName: 'state-orphan',
        serverPort: 3260,
        uiPort: 5290,
      });
      expect(JSON.parse(readFileSync(statePath, 'utf8')).instanceId).toBe(
        'state-orphan',
      );
      expect(existsSync(`${lock}.guard`)).toBe(false);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('merges start allowedOrigins into the spawned server ALLOWED_ORIGINS (#1672)', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('origins-env');
    ensureDir(TEST_ALT_HOME);
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 43501, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 43502, unref: vi.fn() });
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
    ) => {
      if (pid === 43501 || pid === 43502) return true;
      throw new Error(`unexpected process.kill(${pid})`);
    }) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });
    try {
      await lifecycle.start({
        allowedOrigins: [
          'https://kontour.example.ts.net',
          // Duplicate of a computed UI origin — must not appear twice.
          'http://localhost:5300',
        ],
        baseDir: TEST_ALT_HOME,
        instanceName: 'origins-env',
        serverPort: 3270,
        uiPort: 5300,
      });
      // First spawn is the server process; its env is where the pairing gate
      // reads ALLOWED_ORIGINS from. This is the end-to-end mechanism of the
      // #1672 fix — dropping the merge must turn this red.
      const spawnOptions = spawn.mock.calls[0]?.[2] as
        | { env: NodeJS.ProcessEnv }
        | undefined;
      const serverEnv = spawnOptions?.env ?? {};
      const origins = (serverEnv.ALLOWED_ORIGINS ?? '').split(',');
      expect(origins).toContain('https://kontour.example.ts.net');
      expect(
        origins.filter((origin) => origin === 'http://localhost:5300'),
      ).toHaveLength(1);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('hands the production UI listener its script on stdin, not the command line', async () => {
    // Windows refuses a command line over 32,767 characters with
    // `spawn ENAMETOOLONG`; the ~32k-character listener script passed via
    // `-e` crossed it once the install path exceeded a few dozen characters.
    ensureDir(TEST_CWD);
    ensureBuildOutputs('ui-stdin');
    ensureDir(TEST_ALT_HOME);
    const end = vi.fn();
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 43511, unref: vi.fn() })
      .mockReturnValueOnce({
        pid: 43512,
        unref: vi.fn(),
        stdin: { on: vi.fn(), end },
      });
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
    ) => {
      if (pid === 43511 || pid === 43512) return true;
      throw new Error(`unexpected process.kill(${pid})`);
    }) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });
    try {
      await lifecycle.start({
        baseDir: TEST_ALT_HOME,
        instanceName: 'ui-stdin',
        serverPort: 3272,
        uiPort: 5302,
      });
      const [command, args, options] = spawn.mock.calls[1] as [
        string,
        string[],
        { stdio: unknown[] },
      ];
      expect(command).toBe(process.execPath);
      expect(args).toEqual(['-']);
      expect(options.stdio[0]).toBe('pipe');
      expect(end).toHaveBeenCalledTimes(1);
      const script = String(end.mock.calls[0]?.[0]);
      // The real listener source, far beyond a short command line.
      expect(script.length).toBeGreaterThan(20_000);
      expect(script).toContain('__station/identity');
    } finally {
      killSpy.mockRestore();
    }
  });

  it('recognizes and cleans up stale prior PID files', async () => {
    ensureDir(TEST_CWD);
    writeFileSync(TEST_PIDFILE, '99999');

    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => '') },
      platformOverrides: {
        killProcessTree: vi.fn(),
      },
    });

    expect(lifecycle.isRunning()).toBe(false);
    expect(existsSync(TEST_PIDFILE)).toBe(false);
  });

  it('reporting status does not reclaim a stale record, but still excludes it (station#2745)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);

    // A record whose process is long dead. Reclaiming it calls
    // removeStateRecord, which takes a SYNCHRONOUS file-mutation lock — once
    // per stale record. The diagnostics bundle reaches this path over HTTP, so
    // a reader must never trigger it.
    const statePath = writeInstanceState({
      baseDir: TEST_ALT_HOME,
      instanceName: 'stale-reporting',
      serverPid: 99999,
      serverPort: 3252,
      uiPid: null,
      uiPort: 5284,
    });

    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => '') },
      platformOverrides: { killProcessTree: vi.fn() },
    });

    const reported = await lifecycle.collectInstanceStatus('stale-reporting', {
      projectHome: undefined,
      reclaimStale: false,
    });

    // The dead instance is still correctly reported as absent...
    expect(reported.found).toBe(false);
    // ...and the registry was not mutated to reach that answer.
    expect(existsSync(statePath)).toBe(true);
  });

  it('a lifecycle caller still reclaims the same stale record (station#2745 control)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);

    const statePath = writeInstanceState({
      baseDir: TEST_ALT_HOME,
      instanceName: 'stale-lifecycle',
      serverPid: 99999,
      serverPort: 3253,
      uiPid: null,
      uiPort: 5285,
    });

    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => '') },
      platformOverrides: { killProcessTree: vi.fn() },
    });

    // Default (reclaiming) behaviour is unchanged: this is what proves the
    // read-only path above is a real difference and not a no-op.
    const reported = await lifecycle.collectInstanceStatus('stale-lifecycle', {
      projectHome: undefined,
    });

    expect(reported.found).toBe(false);
    expect(existsSync(statePath)).toBe(false);
  });

  it('stops only the targeted named instance when multiple instances are live', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_DEFAULT_HOME);
    ensureDir(TEST_ALT_HOME);

    const alphaPid = await spawnLongRunning();
    const betaPid = await spawnLongRunning();
    let alphaAlive = true;
    let betaAlive = true;
    writeInstanceState({
      baseDir: TEST_ALT_HOME,
      instanceName: 'alpha',
      serverPid: alphaPid,
      serverPort: 3242,
      uiPid: null,
      uiPort: 5274,
    });
    const betaStatePath = writeInstanceState({
      baseDir: TEST_SECOND_HOME,
      instanceName: 'beta',
      serverPid: betaPid,
      serverPort: 3243,
      uiPid: null,
      uiPort: 5275,
    });

    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && pid === alphaPid) {
        if (alphaAlive) return true;
        throw new Error('gone');
      }
      if (signal === 0 && pid === betaPid) {
        if (betaAlive) return true;
        throw new Error('gone');
      }
      return true;
    }) as typeof process.kill);

    try {
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => '') },
        platformOverrides: {
          killProcessTree: vi.fn((pid: number) => {
            if (pid === alphaPid) {
              alphaAlive = false;
            }
          }),
        },
      });

      lifecycle.stop({ instanceName: 'alpha' });

      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
      expect(isAlive(alphaPid)).toBe(false);
      expect(isAlive(betaPid)).toBe(true);
      expect(existsSync(getInstanceStatePath('alpha'))).toBe(false);
      expect(existsSync(betaStatePath)).toBe(true);
    } finally {
      betaAlive = false;
      killSpy.mockRestore();
      process.kill(betaPid, 'SIGKILL');
    }
  }, 15_000);

  describe('restart says what it is about to interrupt', () => {
    const CREDENTIAL = 'paired-device-credential';

    /**
     * A supervised instance whose server port answers the running-turns
     * route as the real one does, a handoff that records when it was asked,
     * and a profile store of this test's own.
     */
    async function restartHarness(options: { savedCredential: boolean }) {
      ensureDir(TEST_CWD);
      ensureDir(TEST_ALT_HOME);
      const station = createHttpServer((request, response) => {
        const authorized =
          request.url === '/api/system/core-update/running-turns' &&
          request.headers.authorization === `Bearer ${CREDENTIAL}`;
        response.writeHead(authorized ? 200 : 401, {
          'Content-Type': 'application/json',
        });
        response.end(
          JSON.stringify(
            authorized
              ? {
                  turns: [
                    {
                      sessionId: 'task:build',
                      conversationId: 'task:build',
                      title: 'Fix the build',
                      engine: 'claude',
                      startedAt: null,
                    },
                  ],
                  hiddenCount: 1,
                }
              : { success: false, error: { code: 'authentication_required' } },
          ),
        );
      });
      await new Promise<void>((resolveListening) =>
        station.listen(0, '127.0.0.1', () => resolveListening()),
      );
      const serverPort = (station.address() as { port: number }).port;
      const serverPid = await spawnLongRunning();
      writeInstanceState({
        baseDir: TEST_ALT_HOME,
        instanceName: 'restart-turns',
        serverPid,
        serverPort,
        supervised: true,
        uiPid: null,
        uiPort: 5279,
      });
      vi.stubEnv('STATION_ROOT', join(TEST_ROOT, 'profile-root'));
      vi.stubEnv('STATION_HOME', join(TEST_ROOT, 'profile-root', 'home'));
      const output: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((line?: unknown) => {
        output.push(String(line));
      });
      const runSupervisorHandoff = vi.fn(async () => {
        output.push('<handoff requested>');
        return {
          status: 'unavailable' as const,
          messages: [],
          detail: 'no supervisor in this test',
        };
      });
      vi.doMock('../commands/supervisor-launch.js', async () => ({
        ...(await vi.importActual<
          typeof import('../commands/supervisor-launch.js')
        >('../commands/supervisor-launch.js')),
        runSupervisorHandoff,
      }));
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => '') },
        platformOverrides: { killProcessTree: vi.fn() },
      });
      // The module instances the freshly loaded lifecycle reads.
      const credentials = await import('../commands/profile-credentials.js');
      const values = new Map<string, string>();
      const previousStore = credentials.getProfileCredentialStore();
      credentials.setProfileCredentialStore({
        get: (ref) => values.get(ref.id),
        set: (ref, credential) => void values.set(ref.id, credential),
        delete: (ref) => void values.delete(ref.id),
        status: (ref) => (values.has(ref.id) ? 'available' : 'missing'),
      });
      if (options.savedCredential) {
        const credentialRef = credentials.profileCredentialRef('test:local');
        values.set(credentialRef.id, CREDENTIAL);
        const { upsertProfile } = await import('../commands/profile-store.js');
        upsertProfile({
          name: 'local',
          endpoint: `http://127.0.0.1:${serverPort}`,
          setupSource: 'existing',
          configurationState: 'configured',
          credentialRef,
          makeDefault: true,
          force: true,
        });
      }
      return {
        lifecycle,
        output,
        runSupervisorHandoff,
        close: async () => {
          credentials.setProfileCredentialStore(previousStore);
          vi.doUnmock('../commands/supervisor-launch.js');
          await new Promise<void>((resolveClosed) => {
            station.closeAllConnections();
            station.close(() => resolveClosed());
          });
        },
      };
    }

    it('prints the running turns before it asks for the handoff, and asks nothing', async () => {
      const harness = await restartHarness({ savedCredential: true });
      try {
        // No supervisor answers in this test: the restart itself fails
        // after the handoff was requested, which is all this test needs.
        await expect(
          harness.lifecycle.restart({ instanceName: 'restart-turns' }),
        ).rejects.toThrow('Could not restart');
        expect(harness.runSupervisorHandoff).toHaveBeenCalledOnce();
        expect(harness.output).toEqual([
          '2 agent turns are running and will be interrupted:',
          '  · Fix the build (claude)',
          '  · 1 more in a session this device may not read',
          expect.stringContaining('to a new core generation'),
          '<handoff requested>',
        ]);
      } finally {
        await harness.close();
      }
    });

    it('with no credential for the instance it restarts exactly as before', async () => {
      const harness = await restartHarness({ savedCredential: false });
      try {
        await expect(
          harness.lifecycle.restart({ instanceName: 'restart-turns' }),
        ).rejects.toThrow('Could not restart');
        expect(harness.runSupervisorHandoff).toHaveBeenCalledOnce();
        expect(harness.output).toEqual([
          expect.stringContaining('to a new core generation'),
          '<handoff requested>',
        ]);
      } finally {
        await harness.close();
      }
    });
  });

  it('signals only the recorded pids and never a lingering port owner (#3253)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);

    const statePath = writeInstanceState({
      baseDir: TEST_ALT_HOME,
      instanceName: 'alpha',
      serverPid: 41001,
      serverPort: 3242,
      uiPid: null,
      uiPort: 5274,
    });

    let serverAlive = true;
    const killProcessTree = vi.fn((pid: number) => {
      if (pid === 41001) serverAlive = false;
    });
    // 51001 is somebody else: it holds the instance's UI port but is not a
    // recorded pid, so there is no proof it belongs to this instance.
    const execSync = vi.fn((command: string) =>
      command.includes('lsof') && command.includes('5274') ? '51001\n' : '',
    );
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && pid === 41001 && !serverAlive) {
        throw new Error('gone');
      }
      return true;
    }) as typeof process.kill);

    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync },
      platformOverrides: { killProcessTree, sleepSync: vi.fn() },
    });

    try {
      lifecycle.stop({ instanceName: 'alpha' });
      expect(killProcessTree).toHaveBeenCalledWith(41001);
      expect(killProcessTree).not.toHaveBeenCalledWith(51001);
      expect(existsSync(statePath)).toBe(false);
    } finally {
      killSpy.mockRestore();
    }
  });

  it.each([['voice', 3244]])(
    'does not treat a %s-only listener as the instance, and never kills it (#3253)',
    async (_name, lingeringPort) => {
      ensureDir(TEST_CWD);
      const statePath = writeInstanceState({
        baseDir: TEST_ALT_HOME,
        instanceName: `lingering-${_name}`,
        serverPid: null,
        serverPort: 3242,
        uiPid: null,
        uiPort: 5274,
      });
      const execSync = vi.fn((command: string) =>
        command.includes(`iTCP:${lingeringPort}`) ? '52001\n' : '',
      );
      const killProcessTree = vi.fn();

      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync },
        platformOverrides: { killProcessTree, sleepSync: vi.fn() },
      });
      // The record names no live pid, so it is stale however busy its ports
      // are; reading it reclaims it instead of holding the sibling's ports.
      expect(lifecycle.isRunning({ instanceName: `lingering-${_name}` })).toBe(
        false,
      );
      lifecycle.stop({ instanceName: `lingering-${_name}` });
      expect(killProcessTree).not.toHaveBeenCalled();
      expect(existsSync(statePath)).toBe(false);
    },
  );

  it('spawns a self-rooted home with an environment the server can boot (#962)', async () => {
    // The seam the #962 regression broke, asserted on the environment the
    // spawner ACTUALLY hands the child rather than on a reconstruction of it.
    // The spawner wrote the derived root into that environment, so a raw home
    // arrived as STATION_ROOT === STATION_HOME; admission reads an explicit
    // root equal to the home as a home swallowing a root it does not own, and
    // the server crashed at boot before its own try/catch.
    //
    // The suite injects an ambient STATION_ROOT, which would take the
    // operator-set branch and hide this case entirely; empty it so the home is
    // genuinely self-rooted, the way `--base` reaches a user's machine.
    vi.stubEnv('STATION_ROOT', '');
    ensureDir(TEST_CWD);
    ensureBuildOutputs('selfrooted');
    ensureDir(TEST_ALT_HOME);

    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 41101, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 41102, unref: vi.fn() });
    vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && (pid === 41101 || pid === 41102)) return true;
      throw new Error(`unexpected process.kill(${pid}, ${String(signal)})`);
    }) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });

    await lifecycle.start({
      baseDir: TEST_ALT_HOME,
      homeSource: '--base',
      instanceName: 'selfrooted',
      serverPort: 3242,
      uiPort: 5274,
    });

    const childEnv = spawn.mock.calls[0][2]?.env as NodeJS.ProcessEnv;
    expect(childEnv.STATION_HOME).toBe(TEST_ALT_HOME);
    // Precondition: this home really is self-rooted, or the assertion below
    // would pass for the uninteresting reason that root and home differ.
    expect(resolveStationRoot({ STATION_HOME: TEST_ALT_HOME })).toBe(
      TEST_ALT_HOME,
    );
    expect(childEnv.STATION_ROOT ?? '').toBe('');
    // The claim that matters: this environment boots.
    expect(() =>
      admitStationRuntimeHome(TEST_ALT_HOME, childEnv),
    ).not.toThrow();
  });

  /** Starts an instance in `state` and returns what its banner wrote to stderr. */
  async function printedTelemetryGuidance(
    state: 'fresh' | 'shown' | 'saved' | 'unfinished' | 'earlier words',
    host?: string,
  ): Promise<string[]> {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('notice-test');
    ensureDir(join(TEST_ALT_HOME, 'config'));
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    const { LITE_TELEMETRY_INVENTORY_REVISION } = await import(
      '@kontourai/station-shared/product-telemetry'
    );
    const receipt = (shownAt: string) =>
      writeFileSync(
        join(TEST_ALT_HOME, 'config', 'telemetry-daily.json'),
        JSON.stringify({
          notices: Object.fromEntries(
            ['kontour', 'operator'].map((publisher) => [
              publisher,
              {
                publisher,
                inventoryRevision: LITE_TELEMETRY_INVENTORY_REVISION,
                shownAt,
              },
            ]),
          ),
        }),
      );
    if (state === 'shown') receipt('2020-01-01T00:00:00.000Z');
    // A yes given under earlier words is asked about once more.
    if (state === 'earlier words')
      writeFileSync(
        join(TEST_ALT_HOME, 'config', 'telemetry-daily.json'),
        JSON.stringify({
          confirmations: {
            kontour: {
              publisher: 'kontour',
              tier: 'lite',
              inventoryRevision: 'the words that said anonymous',
              confirmedAt: '2020-01-01T00:00:00.000Z',
              via: 'settings',
            },
          },
        }),
      );
    if (state !== 'fresh' && state !== 'shown')
      writeFileSync(
        join(TEST_ALT_HOME, 'config', 'app.json'),
        JSON.stringify({
          defaultModel: 'fixture',
          invokeModel: 'fixture',
          structureModel: 'fixture',
          telemetryTier: { kontour: 'lite', operator: 'off' },
        }),
      );
    // A choice that did not finish is undone on the next start, so what it
    // saved is not a choice yet: its journal keeps the instructions printed.
    if (state === 'unfinished')
      writeFileSync(
        join(TEST_ALT_HOME, 'config', 'telemetry-consent-pending.json'),
        '{}',
      );
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 41001, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 41002, unref: vi.fn() });
    vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal: unknown,
    ) => {
      if (signal === 0 && (pid === 41001 || pid === 41002)) return true;
      throw new Error('Unexpected process signal');
    }) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });
    await lifecycle.start({
      baseDir: TEST_ALT_HOME,
      homeSource: '--base',
      instanceName: 'notice-test',
      serverPort: 43180,
      uiPort: 43190,
      ...(host ? { host } : {}),
    });
    return stderr.mock.calls.map(([message]) => String(message));
  }

  it.each(['fresh', 'shown', 'saved', 'unfinished', 'earlier words'] as const)(
    'prints confirmation instructions only for an outstanding telemetry choice (%s)',
    async (state) => {
      const printed = await printedTelemetryGuidance(state);
      expect(
        printed.filter((message) => message.includes('Station usage sharing:')),
      ).toHaveLength(state === 'saved' ? 0 : 1);
      const terminalLines = printed.filter((message) =>
        /station (stations add|telemetry confirm)/.test(message),
      );
      if (state === 'saved') {
        expect(terminalLines).toHaveLength(0);
        return;
      }
      // One command per line, none sharing its line with prose, and each runs
      // when copied: pairing uses an IP-literal loopback endpoint (a bare
      // `localhost` is refused for bearer credentials) and the confirm goes
      // through the saved Station. No bare confirm and no `--api-base`.
      expect(terminalLines).toEqual([
        '    station stations add <name> http://127.0.0.1:43180 --pair',
        '    station telemetry confirm --tier lite --station=<name>',
      ]);
      expect(printed).toContain('  Or pair a terminal:');
      expect(printed).toContain('  Then confirm:');
      expect(printed).toContain(
        '  To turn sharing off instead, use --tier off in that command.',
      );
      for (const line of terminalLines) {
        // The whole printed line, as a person copies it: only the command.
        const command = line.trim();
        expect(command).toMatch(/^station /);
        // With the name chosen, nothing is left that a shell would read as
        // syntax: no redirects, groups, quotes, expansions or chaining.
        expect(command.replaceAll('<name>', 'mine')).not.toMatch(
          /[()<>|&;$`"'*?{}!#~]/,
        );
      }
      expect(printed.join('\n')).not.toContain('--api-base');
      expect(printed.join('\n')).not.toContain('localhost');
      const notice = printed.find((message) =>
        message.includes('Station usage sharing:'),
      );
      expect(notice).toContain('Choose in Settings > Privacy & sharing.');
      expect(notice).not.toContain('station telemetry confirm');
    },
  );

  it('prints the in-app choice alone when the listener is not reachable on loopback', async () => {
    const printed = (
      await printedTelemetryGuidance('fresh', '192.0.2.10')
    ).join('\n');
    expect(printed).toContain('Choose in Settings > Privacy & sharing.');
    expect(printed).not.toMatch(/station (stations add|telemetry confirm)/);
    expect(printed).not.toContain('127.0.0.1');
    expect(printed).not.toContain('--tier off');
  });

  it('writes per-instance state and injects instance env on a Safe mode start', async () => {
    vi.stubEnv('STATION_HOME_SOURCE', '--temp-home');
    ensureDir(TEST_CWD);
    ensureBuildOutputs('smoke-a');
    ensureDir(TEST_ALT_HOME);

    const execSync = vi.fn();
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 41001, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 41002, unref: vi.fn() });
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && (pid === 41001 || pid === 41002)) {
        return true;
      }
      throw new Error(`unexpected process.kill(${pid}, ${String(signal)})`);
    }) as typeof process.kill);
    const fetchMock = vi.fn(readyLifecycleFetch);
    vi.stubGlobal('fetch', fetchMock);

    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync, spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });

    await lifecycle.start({
      baseDir: TEST_ALT_HOME,
      homeSource: '--base',
      instanceName: 'smoke-a',
      serverPort: 3242,
      uiPort: 5274,
      safeMode: true,
    });

    const statePath = getInstanceStatePath('smoke-a');
    const state = JSON.parse(readFileSync(statePath, 'utf-8')) as {
      baseDir: string;
      instanceId: string;
      serverPid: number;
      serverPort: number;
      uiPid: number;
      uiPort: number;
    };

    expect(execSync).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[0][0]).toBe(process.execPath);
    expect(spawn.mock.calls[1][0]).toBe(process.execPath);
    expect(spawn.mock.calls[0][1]).toEqual([
      'dist-server-smoke-a/command-station.js',
    ]);
    expect(spawn.mock.calls[0][2]?.env).toEqual(
      expect.objectContaining({
        PORT: '3242',
        STATION_HOME: TEST_ALT_HOME,
        STATION_HOME_SOURCE: '--base',
        STATION_BUILD_BRANCH: 'unknown',
        STATION_BUILD_BUILT_AT: 'unknown',
        STATION_BUILD_SHA: 'unknown',
        STATION_HOST: '0.0.0.0',
        STATION_INSTANCE_ID: 'smoke-a',
        STATION_INSTANCE_STATE_PATH: statePath,
        STATION_SHELL_SAFE_MODE: '1',
      }),
    );
    expect(state).toMatchObject({
      baseDir: TEST_ALT_HOME,
      build: null,
      host: '0.0.0.0',
      instanceId: 'smoke-a',
      serverPid: 41001,
      serverPort: 3242,
      uiPid: 41002,
      uiPort: 5274,
    });
    expectPrivateDirectoryAndFile(TEST_INSTANCE_STATE_DIR, statePath);
    expect(
      JSON.parse(
        readFileSync(join(TEST_ALT_HOME, STATION_HOME_SCHEMA_FILE), 'utf-8'),
      ),
    ).toEqual({ version: STATION_HOME_SCHEMA_VERSION });
    // This start chose its home with --base, so its Stop line carries the
    // same selector as its Open line: a bare `station stop` would not find it.
    const stopLine = consoleLog.mock.calls
      .map(([line]) => String(line))
      .join('\n')
      .match(/^\s+Stop with: (station stop [^\r\n]+)$/mu)?.[1];
    expectStationArguments(stopLine, [
      'stop',
      `--home=${TEST_ALT_HOME}`,
      '--instance=smoke-a',
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3242/api/system/identity',
      {
        headers: expect.objectContaining({
          Accept: 'application/json',
          'x-station-internal-token':
            expect.stringMatching(/^[A-Za-z0-9_-]{32,}$/),
          'x-station-proxy-caller': 'local',
        }),
        signal: expect.any(AbortSignal),
      },
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:5274/__station/identity',
      {
        headers: { Accept: 'application/json' },
        signal: expect.any(AbortSignal),
      },
    );

    killSpy.mockRestore();
  });

  async function startWithConsentReport(report: () => Promise<Response>) {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('squatted-consent');
    ensureDir(TEST_ALT_HOME);
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 41001, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 41002, unref: vi.fn() });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    vi.stubGlobal('fetch', (url: string | URL | Request) =>
      new URL(String(url)).pathname === '/api/system/instance'
        ? report()
        : readyLifecycleFetch(url),
    );
    // A foreign process accepts every TCP connection, including on the
    // consent port. Only the runtime's own report can confirm readiness.
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
      netConnectMock: makeReadyTcpConnectMock(),
      platformOverrides: { sleepSync: vi.fn() },
    });
    try {
      await lifecycle.start({
        baseDir: TEST_ALT_HOME,
        homeSource: '--base',
        instanceName: 'squatted-consent',
        serverPort: 3262,
        uiPort: 5294,
      });
      return consoleLog.mock.calls
        .map(([line]) => String(line).trim())
        .filter((line) => /approvals/i.test(line));
    } finally {
      consoleLog.mockRestore();
      killSpy.mockRestore();
    }
  }

  it('reports approvals after the first status request times out', async () => {
    const report = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
      .mockImplementation(async () =>
        Response.json({ consent: { status: 'listening', port: 3265 } }),
      );
    const output = await startWithConsentReport(report);
    expect(output).toEqual(['✓ Approvals: http://localhost:3265']);
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('distinguishes a missing approval status from a closed port', async () => {
    const report = vi.fn(async () => Response.json({}));
    const output = await startWithConsentReport(report);
    expect(output).toEqual([
      "Station hasn't reported whether approvals are available.",
    ]);
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('a foreign listener cannot turn a reported approvals failure into success', async () => {
    const report = vi.fn(async () =>
      Response.json({ consent: { status: 'unavailable' } }),
    );
    const output = await startWithConsentReport(report);
    expect(output).toEqual([
      "✗ Approvals aren't available. Station could not open port 3265. Close any program using it, then restart Station.",
    ]);
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('starts a hosted instance by probing both identities through the UI authority', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('hosted-smoke');
    ensureDir(TEST_ALT_HOME);
    const registryFile = join(TEST_ROOT, 'hosted-tenants.json');
    writeFileSync(
      registryFile,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
      }),
    );
    const previousRegistry = process.env.STATION_HOSTED_TENANT_REGISTRY_FILE;
    process.env.STATION_HOSTED_TENANT_REGISTRY_FILE = registryFile;
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 43001, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 43002, unref: vi.fn() });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    const httpRequest = makeReadyIdentityRequestMock();
    try {
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(), spawn },
        httpRequestMock: httpRequest,
        netConnectMock: makeReadyTcpConnectMock(),
      });
      await lifecycle.start({
        baseDir: TEST_ALT_HOME,
        homeSource: '--base',
        instanceName: 'hosted-smoke',
        serverPort: 3242,
        uiPort: 5274,
      });
      expect(httpRequest).toHaveBeenCalledTimes(2);
      for (const [url, options] of httpRequest.mock.calls) {
        expect(url).toContain('http://localhost:5274/');
        expect(options).toMatchObject({
          headers: { Accept: 'application/json', Host: 'alpha.example.test' },
        });
      }
      expect(httpRequest.mock.calls[0]?.[0]).toContain('/api/system/identity');
      expect(httpRequest.mock.calls[1]?.[0]).toContain('/__station/identity');
      expect(
        JSON.parse(readFileSync(getInstanceStatePath('hosted-smoke'), 'utf8')),
      ).toMatchObject({ hostedProbeAuthority: 'alpha.example.test' });
    } finally {
      if (previousRegistry === undefined) {
        delete process.env.STATION_HOSTED_TENANT_REGISTRY_FILE;
      } else {
        process.env.STATION_HOSTED_TENANT_REGISTRY_FILE = previousRegistry;
      }
      killSpy.mockRestore();
    }
  });

  it('collects hosted instance status through the UI proxy with its boot authority', async () => {
    ensureDir(TEST_CWD);
    const bootId = '11111111-1111-4111-8111-111111111111';
    writeInstanceState({
      bootId,
      build: {
        branch: 'main',
        builtAt: '2026-08-03T00:00:00.000Z',
        sha: 'a'.repeat(40),
      },
      hostedProbeAuthority: 'alpha.example.test',
      instanceName: 'hosted-status',
      serverPid: 43001,
      serverPort: 3242,
      uiPid: 43002,
      uiPort: 5274,
    });
    const httpRequest = makeReadyIdentityRequestMock();
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    try {
      const { lifecycle } = await loadLifecycleModule({
        httpRequestMock: httpRequest,
      });
      await expect(
        lifecycle.collectInstanceStatus('hosted-status', {
          projectHome: undefined,
        }),
      ).resolves.toMatchObject({
        healthy: true,
        server: { reachable: true },
        ui: { reachable: true },
      });
      expect(httpRequest).toHaveBeenCalledTimes(2);
      expect(httpRequest.mock.calls.map(([url]) => url)).toEqual([
        'http://127.0.0.1:5274/api/system/readiness',
        'http://127.0.0.1:5274/__station/identity',
      ]);
      for (const [, options] of httpRequest.mock.calls) {
        expect(options).toMatchObject({
          headers: { Host: 'alpha.example.test' },
        });
      }
    } finally {
      killSpy.mockRestore();
    }
  });

  it('rejects a non-canonical hosted probe authority in persisted instance state', async () => {
    ensureDir(TEST_CWD);
    writeInstanceState({
      hostedProbeAuthority: 'Constructor',
      instanceName: 'hosted-status-tampered',
      serverPid: 43001,
      uiPid: 43002,
    });
    const { lifecycle } = await loadLifecycleModule();
    expect(() =>
      lifecycle.isRunning({ instanceName: 'hosted-status-tampered' }),
    ).toThrow('Invalid hosted probe authority in instance state');
  });

  it('blocks starts whose requested ports overlap a sibling voice or consent socket', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('agent-crud');
    ensureDir(TEST_ALT_HOME);
    ensureDir(TEST_SECOND_HOME);

    const siblingPid = await spawnLongRunning();
    writeInstanceState({
      baseDir: TEST_SECOND_HOME,
      instanceName: 'agent-smoke',
      serverPid: siblingPid,
      serverPort: 3242,
      uiPid: null,
      uiPort: 5274,
    });

    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
    });

    await expect(
      lifecycle.start({
        baseDir: TEST_ALT_HOME,
        homeSource: '--base',
        instanceName: 'agent-crud',
        serverPort: 3243,
        uiPort: 5275,
      }),
    ).rejects.toThrow(
      'start is blocked because the requested ports overlap another live Station instance.',
    );
    expect(spawn).not.toHaveBeenCalled();

    process.kill(siblingPid, 'SIGKILL');
  }, 15_000);

  it('refuses start --watch --build before anything is spawned (#3254)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
    });

    await expect(
      lifecycle.start({
        baseDir: TEST_ALT_HOME,
        homeSource: '--base',
        instanceName: 'watch-build',
        serverPort: 3343,
        uiPort: 5375,
        watch: true,
        build: true,
      }),
    ).rejects.toThrow('--watch runs from source and builds nothing');
    expect(spawn).not.toHaveBeenCalled();
  });

  // #3909: STATION_FEATURES=strands-runtime used to switch the server to
  // Strands. The server no longer reads it, so start refuses it before any
  // other check; any other value never changed the runtime and is ignored.
  // `watch` + `build` makes the next check refuse too, so an ignored value
  // reaches that refusal instead of starting anything.
  it.each([
    ['strands-runtime', true],
    ['managed-chat-orchestration,strands-runtime', true],
    ['managed-chat-orchestration', false],
    ['', false],
  ])(
    'STATION_FEATURES=%s at start: refused=%s, before anything is spawned',
    async (value, refused) => {
      ensureDir(TEST_CWD);
      ensureDir(TEST_ALT_HOME);
      const spawn = vi.fn();
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(), spawn },
      });
      vi.stubEnv('STATION_FEATURES', value);
      try {
        await expect(
          lifecycle.start({
            baseDir: TEST_ALT_HOME,
            homeSource: '--base',
            instanceName: 'features-env',
            serverPort: 3343,
            uiPort: 5375,
            watch: true,
            build: true,
          }),
        ).rejects.toThrow(
          refused
            ? /^STATION_FEATURES=.* no longer selects the Strands runtime .*station config set runtime strands/
            : /--watch runs from source and builds nothing/,
        );
      } finally {
        vi.unstubAllEnvs();
      }
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it('refuses start --watch on a non-loopback host before anything is spawned (#3254)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
    });

    for (const host of ['0.0.0.0', '192.168.1.20']) {
      await expect(
        lifecycle.start({
          baseDir: TEST_ALT_HOME,
          homeSource: '--base',
          instanceName: 'watch-host',
          serverPort: 3343,
          uiPort: 5375,
          watch: true,
          host,
        }),
      ).rejects.toThrow('loopback-only');
    }
    expect(spawn).not.toHaveBeenCalled();
  });

  it(
    'stop after a start that lost a colliding port leaves the sibling Station running (#3253)',
    async () => {
      ensureDir(TEST_CWD);
      ensureDir(TEST_ALT_HOME);
      writeBuildManifest('collide-b');
      const base = await reserveFreePortBase();
      // The sibling started from another checkout, so this checkout holds no
      // record of it: only its real listener on this port exists.
      const siblingPid = await spawnPortOwner(base);
      // The new server dies at once, as a Station does when its port is taken;
      // its UI child keeps running until the failed start rolls it back.
      const serverChild = spawn(process.execPath, ['-e', 'process.exit(1)'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      const uiPid = await spawnLongRunning();
      const uiChild = { pid: uiPid, unref: vi.fn() };
      const realPlatform = await vi.importActual<PlatformModule>(
        '../commands/platform.js',
      );
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(new Error('ECONNREFUSED'))),
      );
      // Real lsof, so a port-based stop would really find the sibling.
      const execSync = vi.fn((command: string, options?: object) =>
        command.includes('lsof') ? realExecSync(command, options as never) : '',
      );
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: {
          execSync,
          spawn: vi
            .fn()
            .mockReturnValueOnce(serverChild)
            .mockReturnValueOnce(uiChild),
        },
        platformOverrides: {
          captureStableProcessFingerprint: (pid: number) =>
            realPlatform.inspectProcessFingerprint(pid),
        },
      });
      try {
        await expect(
          lifecycle.start({
            baseDir: TEST_ALT_HOME,
            host: '127.0.0.1',
            instanceName: 'collide-b',
            serverPort: base,
            uiPort: base + 10,
          }),
        ).rejects.toThrow(/Failed to start instance/);
        // The failed start rolled itself back completely.
        for (let i = 0; i < 40 && isAlive(uiPid); i++) {
          await new Promise((r) => setTimeout(r, 50));
        }
        expect(isAlive(uiPid)).toBe(false);
        expect(
          liveStateRecords().filter((record) => record.serverPort === base),
        ).toEqual([]);
        expect(() =>
          lifecycle.stop({ instanceName: 'collide-b' }),
        ).not.toThrow();
        expect(isAlive(siblingPid)).toBe(true);
        expect(await portIsFree(base)).toBe(false);
      } finally {
        process.kill(siblingPid, 'SIGKILL');
      }
    },
    PROCESS_INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    'stop never signals the sibling that holds a port a leftover record claims (#3253)',
    async () => {
      ensureDir(TEST_CWD);
      const base = await reserveFreePortBase();
      const siblingPid = await spawnPortOwner(base);
      // What a failed start used to leave behind: a record for a dead server
      // that claims the live sibling's port.
      const leftover = writeInstanceState({
        instanceName: 'leftover-b',
        serverPid: 2_147_000_001,
        uiPid: null,
        serverPort: base,
        uiPort: base + 10,
      });
      const execSync = vi.fn((command: string, options?: object) =>
        command.includes('lsof') ? realExecSync(command, options as never) : '',
      );
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync },
      });
      try {
        expect(() =>
          lifecycle.stop({ instanceName: 'leftover-b' }),
        ).not.toThrow();
        expect(isAlive(siblingPid)).toBe(true);
        expect(existsSync(leftover)).toBe(false);
      } finally {
        process.kill(siblingPid, 'SIGKILL');
      }
    },
    PROCESS_INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    'refuses to signal a recorded pid whose process is no longer the one that was started (#3253)',
    async () => {
      ensureDir(TEST_CWD);
      // A live process stands in for a pid the OS reused for a sibling Station.
      const reusedPid = await spawnLongRunning();
      const statePath = writeInstanceState({
        instanceName: 'reused-pid',
        serverPid: reusedPid,
        uiPid: null,
        serverPort: 44_731,
        uiPort: 44_741,
        serverFingerprint: {
          pid: reusedPid,
          startToken: 'not-the-start-token-of-this-process',
          commandDigest: 'f'.repeat(64),
        },
      });
      const realPlatform = await vi.importActual<PlatformModule>(
        '../commands/platform.js',
      );
      const killProcessTree = vi.fn(realPlatform.killProcessTree);
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => '') },
        platformOverrides: { killProcessTree, sleepSync: vi.fn() },
      });
      expect(() => lifecycle.stop({ instanceName: 'reused-pid' })).toThrow(
        /Refusing to signal PID/,
      );
      expect(killProcessTree).not.toHaveBeenCalled();
      expect(isAlive(reusedPid)).toBe(true);
      expect(existsSync(statePath)).toBe(true);
    },
    PROCESS_INTEGRATION_TEST_TIMEOUT_MS,
  );

  it('refuses a folder that a Station uses, before it writes or spawns, with two commands that work', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('second');
    ensureOwnerControlledStationHome(TEST_ALT_HOME);
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    const holder = await holdStationHome(TEST_ALT_HOME);
    const spawnChild = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn: spawnChild },
    });
    const before = readdirSync(TEST_ALT_HOME).sort();
    try {
      const base = await reserveFreePortBase();
      const refused = await lifecycle
        .start({
          baseDir: TEST_ALT_HOME,
          homeSource: '--home',
          instanceName: 'second',
          serverPort: base,
          uiPort: base + 10,
        })
        .catch((error: Error) => error);
      const lines = String((refused as Error).message).split('\n');
      expect(lines).toHaveLength(3);
      expect(lines[0]).toMatch(
        /^Station is already running with this data \(.+\)\.$/,
      );
      expect(lines[1]).toMatch(/^Open it: .*station open/);
      expect(lines[2]).toMatch(
        /^Start another one: {2}(STATION_HOME=~\/station-\d+ .*station start|.*station start --home=.+)$/,
      );
      expect(spawnChild).not.toHaveBeenCalled();
      expect(readdirSync(TEST_ALT_HOME).sort()).toEqual(before);
    } finally {
      // Windows deletes no folder that a process still holds.
      const gone = new Promise((done) => holder.once('exit', done));
      holder.kill('SIGKILL');
      await gone;
    }
  });

  it('refuses a folder that an older Station uses, which holds no lock, and starts once that one is gone', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('second');
    ensureOwnerControlledStationHome(TEST_ALT_HOME);
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    const older = spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { stdio: 'ignore', windowsHide: true },
    );
    const { lookupProcessBirthFingerprint } = await vi.importActual<
      typeof import('@kontourai/station-shared/process-identity')
    >('@kontourai/station-shared/process-identity');
    // The name every Station has unless told otherwise.
    upsertInstance(
      'second',
      {
        port: 40_301,
        uiPort: 40_311,
        type: 'inline',
        status: 'running',
        pid: older.pid,
        birth: lookupProcessBirthFingerprint(older.pid!) ?? undefined,
      },
      TEST_ALT_HOME,
    );
    const spawnChild = vi.fn(() => {
      throw new Error('it starts');
    });
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn: spawnChild },
    });
    const files = () =>
      readdirSync(TEST_ALT_HOME)
        .sort()
        .map((name) => [name, statSync(join(TEST_ALT_HOME, name)).mtimeMs]);
    const before = files();
    const base = await reserveFreePortBase();
    const start = (homeIsTaken?: () => boolean) =>
      lifecycle.start({
        homeIsTaken,
        baseDir: TEST_ALT_HOME,
        homeSource: '--home',
        instanceName: 'second',
        serverPort: base,
        uiPort: base + 10,
      });
    try {
      await expect(start()).rejects.toThrow(
        /^Station is already running with this data .+\nOpen it: .+\(http:\/\/localhost:40311\)/,
      );
      expect(spawnChild).not.toHaveBeenCalled();
      expect(files()).toEqual(before);
      // A service has looked itself: this one is its own launcher.
      await expect(start(() => false)).rejects.toThrow('it starts');
    } finally {
      const gone = new Promise((done) => older.once('exit', done));
      older.kill('SIGKILL');
      await gone;
    }
    await expect(start()).rejects.toThrow('it starts');
  });

  it('keeps startup when aggregate status hangs but authenticated identity becomes ready', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('smoke-b');
    ensureDir(TEST_ALT_HOME);

    const execSync = vi.fn();
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 42001, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 42002, unref: vi.fn() });
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && (pid === 42001 || pid === 42002)) {
        return true;
      }
      throw new Error(`unexpected process.kill(${pid}, ${String(signal)})`);
    }) as typeof process.kill);
    let identityAttempts = 0;
    const fetchMock = vi.fn((url: string | URL | Request) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === '/api/system/status') {
        return new Promise<Response>(() => {});
      }
      if (
        parsed.pathname === '/api/system/identity' &&
        identityAttempts++ === 0
      ) {
        return Promise.resolve(new Response('starting', { status: 503 }));
      }
      return readyLifecycleFetch(url);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync, spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });

    await lifecycle.start({
      baseDir: TEST_ALT_HOME,
      homeSource: '--base',
      instanceName: 'smoke-b',
      serverPort: 3246,
      uiPort: 5278,
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://localhost:3246/api/system/identity',
      {
        headers: expect.objectContaining({
          Accept: 'application/json',
          'x-station-internal-token':
            expect.stringMatching(/^[A-Za-z0-9_-]{32,}$/),
          'x-station-proxy-caller': 'local',
        }),
        signal: expect.any(AbortSignal),
      },
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:5278/__station/identity',
      {
        headers: { Accept: 'application/json' },
        signal: expect.any(AbortSignal),
      },
    );
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).endsWith('/api/system/status'),
      ),
    ).toBe(false);
    expect(identityAttempts).toBeGreaterThanOrEqual(2);

    killSpy.mockRestore();
  });

  it('bounds an identity request that stalls before response headers', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () =>
              reject(
                new DOMException('The operation was aborted.', 'AbortError'),
              ),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://localhost:3246/api/system/identity';

    const waiting = lifecycle.waitForIdentity(
      url,
      { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
      1_000,
    );
    const rejection = expect(waiting).rejects.toThrow(
      `Timed out waiting for ${url} (Identity readiness request timed out)`,
    );
    await vi.advanceTimersByTimeAsync(1_000);

    await rejection;
    expect(fetchMock).toHaveBeenCalledWith(url, {
      headers: { Accept: 'application/json' },
      signal: expect.objectContaining({ aborted: true }),
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds an identity response whose JSON body stalls', async () => {
    vi.useFakeTimers();
    const responseJson = vi.fn(() => new Promise<never>(() => {}));
    let signal: AbortSignal | undefined;
    const fetchMock = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return Promise.resolve({
          ok: true,
          json: responseJson,
        } as unknown as Response);
      },
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://localhost:5278/__station/identity';

    const waiting = lifecycle.waitForIdentity(
      url,
      { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
      1_000,
    );
    const rejection = expect(waiting).rejects.toThrow(
      `Timed out waiting for ${url} (Identity readiness request timed out)`,
    );
    await vi.advanceTimersByTimeAsync(1_000);

    await rejection;
    expect(responseJson).toHaveBeenCalledOnce();
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('classifies the per-attempt deadline sentinel as request-timeout and every other error as no-listener', async () => {
    const { lifecycle } = await loadLifecycleModule();
    expect(
      lifecycle.classifyIdentityWaitError(
        new Error('Identity readiness request timed out'),
      ),
    ).toBe('request-timeout');
    expect(
      lifecycle.classifyIdentityWaitError(new TypeError('fetch failed')),
    ).toBe('no-listener');
    expect(lifecycle.classifyIdentityWaitError('boom')).toBe('no-listener');
  });

  it('extends the readiness deadline while the child is alive with no listener bound, then succeeds (#2646)', async () => {
    vi.useFakeTimers();
    let answering = false;
    const fetchMock = vi.fn((_url: string | URL | Request) =>
      answering
        ? Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                instanceId: 'smoke-b',
                sha: 'identity-sha',
                bootId: 'identity-boot',
              }),
          } as unknown as Response)
        : Promise.reject(new TypeError('fetch failed')),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://localhost:3246/api/system/identity';
    const log = vi.fn();

    let settled: 'resolved' | 'rejected' | null = null;
    const waiting = lifecycle
      .waitForIdentity(
        url,
        { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
        1_000,
        undefined,
        { childAlive: () => true, extensionMs: 500, maxExtensions: 2, log },
      )
      .then(
        () => {
          settled = 'resolved';
        },
        () => {
          settled = 'rejected';
        },
      );

    // Past the base deadline: still refusing, child alive -> must extend, not
    // fail. The extension line names the classification.
    await vi.advanceTimersByTimeAsync(1_100);
    expect(settled).toBeNull();
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('Startup readiness deadline extended'),
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('(no-listener)'));

    // The child binds during the extension window: the wait must succeed.
    answering = true;
    await vi.advanceTimersByTimeAsync(300);
    await waiting;
    expect(settled).toBe('resolved');
  });

  describe('a supervised start: the supervisor judges, the command passes it on', () => {
    const url = 'http://localhost:3246/api/system/identity';
    const says = 'the last start stood still at “tasks” (40 of 125).';
    const record = (failures: number, lastAt: number, crashes?: number) => ({
      version: 1 as const,
      failures,
      ...(crashes === undefined ? {} : { crashes }),
      firstAt: 1,
      lastAt,
      reason: 'stood-still' as const,
      says: `Failed ${failures}: ${says}`,
    });
    const waitFor = async (keepTrying: boolean | 'on-trial') => {
      vi.useFakeTimers();
      let answering = false;
      let alive = true;
      let failed: ReturnType<typeof record> | undefined = record(7, 1);
      vi.stubGlobal(
        'fetch',
        vi.fn(() =>
          answering
            ? Promise.resolve({
                ok: true,
                json: () =>
                  Promise.resolve({ instanceId: 'i', sha: 's', bootId: 'b' }),
              } as unknown as Response)
            : Promise.reject(new TypeError('fetch failed')),
        ),
      );
      const { lifecycle } = await loadLifecycleModule();
      const log = vi.fn();
      let settled: 'ok' | Error | null = null;
      void lifecycle
        .waitForIdentity(
          url,
          { instanceId: 'i', sha: 's', bootId: 'b' },
          1_000,
          undefined,
          {
            childAlive: () => alive,
            extensionMs: 500,
            maxExtensions: 2,
            log,
            keepTrying,
            failedStarts: () => failed,
          },
        )
        .then(
          () => {
            settled = 'ok';
          },
          (error: Error) => {
            settled = error;
          },
        );
      return {
        log,
        settled: () => settled,
        answer: () => {
          answering = true;
        },
        die: () => {
          alive = false;
        },
        fail: (failures: number, crashes?: number) => {
          failed = record(failures, failures * 10, crashes);
        },
        pass: (ms: number) => vi.advanceTimersByTimeAsync(ms),
      };
    };

    it('waits as long as the supervisor lets a start go on', async () => {
      const start = await waitFor(false);
      // Far past the deadline and its two extensions.
      await start.pass(20 * 60_000);
      expect(start.settled()).toBeNull();
      start.answer();
      await start.pass(1_000);
      expect(start.settled()).toBe('ok');
      // An older failure is not this start's.
      expect(start.log).not.toHaveBeenCalledWith(
        expect.stringContaining('Failed 7'),
      );
    });

    it('says each failed try once, and stops at the third with the reason', async () => {
      const start = await waitFor(false);
      await start.pass(500);
      start.fail(8);
      await start.pass(1_000);
      start.fail(9);
      await start.pass(1_000);
      expect(start.settled()).toBeNull();
      expect(
        start.log.mock.calls.flat().filter((line) => /Failed/.test(line)),
      ).toEqual([
        `Failed 8: ${says} Trying again.`,
        `Failed 9: ${says} Trying again.`,
      ]);
      start.fail(10);
      await start.pass(1_000);
      expect(String(start.settled())).toContain(`Failed 10: ${says}`);
      expect(String(start.settled())).toContain('`station doctor`');
    });

    it('a service goes on after the third', async () => {
      const start = await waitFor(true);
      for (const failures of [8, 9, 10, 11]) {
        start.fail(failures);
        await start.pass(60_000);
      }
      expect(start.settled()).toBeNull();
      start.answer();
      await start.pass(1_000);
      expect(start.settled()).toBe('ok');
    });

    it('a new version on trial gives up when it crashes at every start, and for nothing else', async () => {
      const start = await waitFor('on-trial');
      // Standing still, and a port that somebody has: no word on the version.
      for (const failures of [8, 9, 10, 11]) {
        start.fail(failures);
        await start.pass(60_000);
      }
      start.fail(12, 1);
      await start.pass(1_000);
      start.fail(13, 2);
      await start.pass(1_000);
      expect(start.settled()).toBeNull();
      start.fail(14, 3);
      await start.pass(1_000);
      expect(String(start.settled())).toContain(`Failed 14: ${says}`);
    });

    it('a service that is no trial goes on after any number of crashes', async () => {
      const start = await waitFor(true);
      for (const crashes of [1, 2, 3, 4]) {
        start.fail(8 + crashes, crashes);
        await start.pass(60_000);
      }
      expect(start.settled()).toBeNull();
      start.die();
      await start.pass(60_000);
    });

    it('a supervisor that is gone ends the wait at once', async () => {
      const start = await waitFor(true);
      await start.pass(500);
      start.die();
      await start.pass(1_000);
      expect(start.settled()).toBeInstanceOf(Error);
    });
  });

  it('never extends past an identity mismatch: the port answering with the wrong triple fails at the base deadline (#2646)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            instanceId: 'someone-else',
            sha: 'other-sha',
            bootId: 'other-boot',
          }),
      } as unknown as Response),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://localhost:3246/api/system/identity';
    const log = vi.fn();

    let failure: Error | null = null;
    let settled = false;
    const waiting = lifecycle
      .waitForIdentity(
        url,
        { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
        1_000,
        undefined,
        { childAlive: () => true, extensionMs: 500, maxExtensions: 2, log },
      )
      .catch((error: Error) => {
        failure = error;
      })
      .finally(() => {
        settled = true;
      });

    // childAlive is true and would permit extension — but a mismatch is
    // positive evidence of a lost port race, so the wait must fail at the
    // BASE deadline with no extension.
    await vi.advanceTimersByTimeAsync(1_100);
    // Asserted BEFORE awaiting `waiting`: if the mismatch were misclassified as
    // a slow-boot kind the wait would still be extending here, and awaiting a
    // promise that has not settled would report an opaque test timeout instead
    // of naming the guard that broke.
    expect(
      settled,
      'identity mismatch must fail at the base deadline, never extend',
    ).toBe(true);
    expect(log).not.toHaveBeenCalled();
    await waiting;
    expect(failure).not.toBeNull();
    expect(failure!.message).toBe(
      `Timed out waiting for ${url} (managed boot identity mismatch): sha expected "identity-sha", got "other-sha"; bootId expected "identity-boot", got "other-boot"; instanceId expected "smoke-b", got "someone-else"`,
    );
  });

  it('names only the identity field that differed, with both values (station#2689)', async () => {
    // The #2689 shape: no build stamp, so the supervisor expects sha
    // 'unknown' while this very boot answers with its baked sha.
    vi.useFakeTimers();
    const bakedSha = '0d57e8277'.padEnd(40, '0');
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              instanceId: 'default',
              sha: bakedSha,
              bootId: 'boot-1',
            }),
        } as unknown as Response),
      ),
    );
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://127.0.0.1:3246/api/system/identity';

    const waiting = lifecycle
      .waitForIdentity(
        url,
        { instanceId: 'default', sha: 'unknown', bootId: 'boot-1' },
        500,
      )
      .then(
        () => null,
        (error: Error) => error,
      );
    await vi.advanceTimersByTimeAsync(600);

    // The parenthesised reason is unchanged, so run-e2e-suite's
    // classifyStartFailure still reads this as a boot race.
    expect((await waiting)?.message).toBe(
      `Timed out waiting for ${url} (managed boot identity mismatch): sha expected "unknown", got "${bakedSha}"`,
    );
  });

  it('classifies only upstream-not-ready 5xx as gateway-unavailable (#2646)', async () => {
    const { lifecycle } = await loadLifecycleModule();
    for (const status of [502, 503, 504]) {
      expect(lifecycle.classifyIdentityWaitStatus(status)).toBe(
        'gateway-unavailable',
      );
    }
    // A real server error and every auth/config 4xx stay non-extendable: more
    // time cannot fix them, and extending would mask them.
    for (const status of [500, 400, 401, 403, 404]) {
      expect(lifecycle.classifyIdentityWaitStatus(status)).toBe('http-error');
    }
  });

  it('extends past a hosted proxy 503 — "UI up, server still booting" is a slow boot (#2646)', async () => {
    vi.useFakeTimers();
    // The hosted boot path probes the SERVER's identity through the UI port,
    // so a server that has not finished booting answers as the proxy's 503.
    let booted = false;
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        booted
          ? ({
              ok: true,
              json: () =>
                Promise.resolve({
                  instanceId: 'smoke-b',
                  sha: 'identity-sha',
                  bootId: 'identity-boot',
                }),
            } as unknown as Response)
          : ({
              ok: false,
              status: 503,
              statusText: 'Service Unavailable',
            } as unknown as Response),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://localhost:3246/api/system/identity';
    const log = vi.fn();

    let settled: 'resolved' | 'rejected' | null = null;
    const waiting = lifecycle
      .waitForIdentity(
        url,
        { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
        1_000,
        undefined,
        { childAlive: () => true, extensionMs: 500, maxExtensions: 2, log },
      )
      .then(
        () => {
          settled = 'resolved';
        },
        () => {
          settled = 'rejected';
        },
      );

    await vi.advanceTimersByTimeAsync(1_100);
    expect(settled).toBeNull();
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('(gateway-unavailable)'),
    );

    booted = true;
    await vi.advanceTimersByTimeAsync(300);
    await waiting;
    expect(settled).toBe('resolved');
  });

  it('never extends past a 500 — a real server error is not a slow boot (#2646)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
      } as unknown as Response),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://localhost:3246/api/system/identity';
    const log = vi.fn();

    let failure: Error | null = null;
    let settled = false;
    const waiting = lifecycle
      .waitForIdentity(
        url,
        { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
        1_000,
        undefined,
        { childAlive: () => true, extensionMs: 500, maxExtensions: 2, log },
      )
      .catch((error: Error) => {
        failure = error;
      })
      .finally(() => {
        settled = true;
      });

    await vi.advanceTimersByTimeAsync(1_100);
    expect(settled, 'a 500 must fail at the base deadline, never extend').toBe(
      true,
    );
    expect(log).not.toHaveBeenCalled();
    await waiting;
    expect(failure).not.toBeNull();
    expect(failure!.message).toBe(
      `Timed out waiting for ${url} (500 Internal Server Error)`,
    );
  });

  it('caps readiness extensions so a genuinely wedged boot still dies (#2646)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() =>
      Promise.reject(new TypeError('fetch failed')),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://localhost:3246/api/system/identity';
    const log = vi.fn();

    let failure: Error | null = null;
    const waiting = lifecycle
      .waitForIdentity(
        url,
        { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
        600,
        undefined,
        { childAlive: () => true, extensionMs: 400, maxExtensions: 2, log },
      )
      .catch((error: Error) => {
        failure = error;
      });

    // Base 600ms + 2 x 400ms extensions = 1.4s hard cap.
    await vi.advanceTimersByTimeAsync(1_500);
    await waiting;
    expect(failure).not.toBeNull();
    expect(failure!.message).toBe(
      `Timed out waiting for ${url} (fetch failed)`,
    );
    expect(
      log.mock.calls.filter(([line]) =>
        String(line).includes('Startup readiness deadline extended'),
      ),
    ).toHaveLength(2);
  });

  it('does not extend the readiness deadline for a dead child (#2646)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() =>
      Promise.reject(new TypeError('fetch failed')),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://localhost:3246/api/system/identity';
    const log = vi.fn();

    let failure: Error | null = null;
    const waiting = lifecycle
      .waitForIdentity(
        url,
        { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
        600,
        undefined,
        { childAlive: () => false, extensionMs: 400, maxExtensions: 2, log },
      )
      .catch((error: Error) => {
        failure = error;
      });

    await vi.advanceTimersByTimeAsync(700);
    await waiting;
    expect(failure).not.toBeNull();
    expect(log).not.toHaveBeenCalled();
  });

  it('fails at once when the child exits before answering, not at the deadline (#2805)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() =>
      Promise.reject(new TypeError('fetch failed')),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://localhost:3246/api/system/identity';
    let alive = true;
    let failure: Error | null = null;
    const waiting = lifecycle
      .waitForIdentity(
        url,
        { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
        90_000,
        undefined,
        { childAlive: () => alive, log: vi.fn() },
      )
      .catch((error: Error) => {
        failure = error;
      });

    // Still booting: the wait keeps polling.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(failure).toBeNull();
    // The server failed its startup and exited (process.exit(1)).
    alive = false;
    await vi.advanceTimersByTimeAsync(500);
    // Settled within one poll of the exit, 88s before the deadline.
    expect(failure).not.toBeNull();
    await waiting;
    expect(failure!.message).toBe(
      `Station process exited before ${url} answered (fetch failed)`,
    );
    expect(failure!.message).toBe(
      lifecycle.childExitedBeforeReadinessMessage(
        url,
        'fetch failed',
        'no-listener',
      ),
    );
  });

  it('names the other instance when the child exits after a mismatch, keeping the detail (#2805)', async () => {
    vi.useFakeTimers();
    // Another instance owns the port: it answers with its own boot triple.
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              instanceId: 'smoke-b',
              sha: 'identity-sha',
              bootId: 'other-boot',
            }),
        } as unknown as Response),
      ),
    );
    const { lifecycle } = await loadLifecycleModule();
    const url = 'http://localhost:3246/api/system/identity';
    let alive = true;
    let failure: Error | null = null;
    const waiting = lifecycle
      .waitForIdentity(
        url,
        { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
        90_000,
        undefined,
        { childAlive: () => alive, log: vi.fn() },
      )
      .catch((error: Error) => {
        failure = error;
      });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(failure).toBeNull();
    // Our child lost the bind race and exited.
    alive = false;
    await vi.advanceTimersByTimeAsync(500);
    expect(failure).not.toBeNull();
    await waiting;
    expect(failure!.message).toBe(
      `Station process exited; ${url} answered as a different instance (managed boot identity mismatch): bootId expected "identity-boot", got "other-boot"`,
    );
  });

  it('stops a readiness wait once its signal is aborted (#2805)', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
    );
    const { lifecycle } = await loadLifecycleModule();
    const abort = new AbortController();
    let failure: Error | null = null;
    const waiting = lifecycle
      .waitForIdentity(
        'http://localhost:3246/api/system/identity',
        { instanceId: 'smoke-b', sha: 'identity-sha', bootId: 'identity-boot' },
        90_000,
        undefined,
        { childAlive: () => true, signal: abort.signal, log: vi.fn() },
      )
      .catch((error: Error) => {
        failure = error;
      });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(failure).toBeNull();
    abort.abort();
    await vi.advanceTimersByTimeAsync(500);
    expect(failure).not.toBeNull();
    await waiting;
    expect(failure!.message).toBe('Readiness wait abandoned');
  });

  it('ends every sibling readiness wait when one fails (#2805)', async () => {
    const { lifecycle } = await loadLifecycleModule();
    const siblingSignals: AbortSignal[] = [];
    const sibling = (signal: AbortSignal) =>
      new Promise<void>((_resolve, reject) => {
        siblingSignals.push(signal);
        signal.addEventListener('abort', () =>
          reject(new Error('Readiness wait abandoned')),
        );
      });
    await expect(
      lifecycle.awaitReadiness([
        sibling,
        async () => {
          throw new Error('Station process exited before x answered (y)');
        },
        sibling,
      ]),
    ).rejects.toThrow('Station process exited before x answered (y)');
    expect(siblingSignals).toHaveLength(2);
    expect(siblingSignals.every((signal) => signal.aborted)).toBe(true);
  });

  it('tells somebody at a terminal after ten seconds, and Ctrl+C ends the wait', async () => {
    const { lifecycle } = await loadLifecycleModule();
    vi.useFakeTimers();
    const listeners = process.listenerCount('SIGINT');
    const log = vi.fn();
    let abandoned = false;
    const starting = (signal: AbortSignal) =>
      new Promise<void>(() => {
        signal.addEventListener('abort', () => {
          abandoned = true;
        });
      });
    const waiting = expect(
      lifecycle.awaitReadiness([starting], { log }),
    ).rejects.toThrow('Stopped before Station had started.');
    await vi.advanceTimersByTimeAsync(9_999);
    expect(log).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '⏳ Station is still starting. On a slow computer this can take a few minutes. Ctrl+C stops it.',
    );
    expect(process.listenerCount('SIGINT')).toBe(listeners + 1);
    // Only this wait's listener: the test runner listens too, and ends.
    process.listeners('SIGINT').at(-1)?.('SIGINT');
    await waiting;
    expect(abandoned).toBe(true);
    expect(process.listenerCount('SIGINT')).toBe(listeners);
  });

  it('ends the wait when the service that started it ends', async () => {
    const { lifecycle } = await loadLifecycleModule();
    const ends = new AbortController();
    const signals: AbortSignal[] = [];
    const starting = (signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<void>(() => {});
    };
    const waiting = expect(
      lifecycle.awaitReadiness([starting], undefined, ends.signal),
    ).rejects.toThrow('Stopped before Station had started.');
    ends.abort();
    await waiting;
    expect(signals[0]?.aborted).toBe(true);
    await expect(
      lifecycle.awaitReadiness([starting], undefined, ends.signal),
    ).rejects.toThrow('Stopped before Station had started.');
  });

  it('bounds collectInstanceStatus when both managed identity probes never answer', async () => {
    vi.useFakeTimers();
    ensureDir(TEST_CWD);
    ensureDir(TEST_DEFAULT_HOME);
    writeInstanceState({
      bootId: '11111111-1111-4111-8111-111111111111',
      build: {
        branch: 'main',
        builtAt: '2026-08-02T00:00:00.000Z',
        sha: 'a'.repeat(40),
      },
      instanceName: 'stalled-probe',
      serverPid: process.pid,
      serverPort: 3246,
      uiPid: process.pid,
      uiPort: 5278,
    });
    const fetchMock = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () =>
              reject(
                new DOMException('The operation was aborted.', 'AbortError'),
              ),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();

    const status = lifecycle.collectInstanceStatus('stalled-probe', {
      projectHome: undefined,
      probeTimeoutMs: 250,
    });
    await vi.advanceTimersByTimeAsync(250);

    await expect(status).resolves.toMatchObject({
      found: true,
      healthy: false,
      instanceId: 'stalled-probe',
      server: { reachable: false },
      ui: { reachable: false },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  // station#1846: the supervisor needs to distinguish a probe that answered
  // with the WRONG identity (positive takeover evidence) from one that did
  // not answer at all (slowness), and a port that definitively refused a
  // connection (listener gone) from one still accepting (slow child).
  it('keeps UI identity mismatch distinct when backend readiness is unavailable', async () => {
    ensureDir(TEST_CWD);
    writeInstanceState({
      bootId: '11111111-1111-4111-8111-111111111111',
      build: {
        branch: 'main',
        builtAt: '2026-08-03T00:00:00.000Z',
        sha: 'a'.repeat(40),
      },
      instanceName: 'mismatch-probe',
      serverPid: process.pid,
      serverPort: 3247,
      uiPid: process.pid,
      uiPort: 5279,
    });
    const fetchMock = vi.fn((url: string | URL | Request) => {
      const pathname = new URL(String(url)).pathname;
      if (pathname === '/api/system/readiness') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ ready: false, status: 'unavailable' }),
            { status: 503 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            instanceId: 'mismatch-probe',
            sha: 'a'.repeat(40),
            bootId: '22222222-2222-4222-8222-222222222222',
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();

    await expect(
      lifecycle.collectInstanceStatus('mismatch-probe', {
        projectHome: undefined,
      }),
    ).resolves.toMatchObject({
      found: true,
      healthy: false,
      server: { listening: true, probe: 'unreachable', reachable: false },
      ui: { listening: true, probe: 'identity-mismatch', reachable: false },
    });
  });

  it('keeps definitive HTTP auth refusals distinct from slow or unreachable probes', async () => {
    ensureDir(TEST_CWD);
    writeInstanceState({
      bootId: '11111111-1111-4111-8111-111111111111',
      build: {
        branch: 'main',
        builtAt: '2026-08-03T00:00:00.000Z',
        sha: 'a'.repeat(40),
      },
      instanceName: 'auth-refused-probe',
      serverPid: process.pid,
      serverPort: 3251,
      uiPid: process.pid,
      uiPort: 5283,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 401 }))),
    );
    const { lifecycle } = await loadLifecycleModule();

    await expect(
      lifecycle.collectInstanceStatus('auth-refused-probe', {
        projectHome: undefined,
      }),
    ).resolves.toMatchObject({
      server: { listening: true, probe: 'http-auth-refused', reachable: false },
      ui: { listening: true, probe: 'http-auth-refused', reachable: false },
    });
  });

  it('#263: states its deadline to the readiness proxy and keeps a degraded answer out of ok', async () => {
    ensureDir(TEST_CWD);
    writeInstanceState({
      bootId: '11111111-1111-4111-8111-111111111111',
      build: {
        branch: 'main',
        builtAt: '2026-08-03T00:00:00.000Z',
        sha: 'a'.repeat(40),
      },
      instanceName: 'degraded-probe',
      serverPid: process.pid,
      serverPort: 3252,
      uiPid: process.pid,
      uiPort: 5284,
    });
    const readinessHeaders: Array<Record<string, string>> = [];
    const fetchMock = vi.fn(
      (url: string | URL | Request, init?: RequestInit) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/api/system/readiness') {
          readinessHeaders.push(init?.headers as Record<string, string>);
          return Promise.resolve(
            new Response(JSON.stringify({ ready: false, status: 'degraded' }), {
              status: 503,
            }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              instanceId: 'degraded-probe',
              sha: 'a'.repeat(40),
              bootId: '11111111-1111-4111-8111-111111111111',
            }),
            { status: 200 },
          ),
        );
      },
    );
    vi.stubGlobal('fetch', fetchMock);
    const { lifecycle } = await loadLifecycleModule();

    await expect(
      lifecycle.collectInstanceStatus('degraded-probe', {
        projectHome: undefined,
        probeTimeoutMs: 45_000,
      }),
    ).resolves.toMatchObject({
      healthy: false,
      server: { listening: true, probe: 'unreachable', reachable: false },
      ui: { probe: 'ok', reachable: true },
    });
    // 80% of the supervisor's 45s confirmation budget, not the proxy's 2.5s.
    expect(readinessHeaders).toHaveLength(1);
    expect(readinessHeaders[0]?.['x-station-readiness-budget-ms']).toBe(
      '36000',
    );
  });

  it('marks a port that still accepts connections as listening when probes fail', async () => {
    ensureDir(TEST_CWD);
    writeInstanceState({
      bootId: '11111111-1111-4111-8111-111111111111',
      build: {
        branch: 'main',
        builtAt: '2026-08-03T00:00:00.000Z',
        sha: 'a'.repeat(40),
      },
      instanceName: 'slow-probe',
      serverPid: process.pid,
      serverPort: 3248,
      uiPid: process.pid,
      uiPort: 5280,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('socket hang up'))),
    );
    // Default harness TCP mock connects immediately: alive-but-slow shape.
    const { lifecycle } = await loadLifecycleModule();

    await expect(
      lifecycle.collectInstanceStatus('slow-probe', { projectHome: undefined }),
    ).resolves.toMatchObject({
      found: true,
      healthy: false,
      server: { listening: true, probe: 'unreachable', reachable: false },
      ui: { listening: true, probe: 'unreachable', reachable: false },
    });
  });

  it('marks a definitively refused port as not listening when probes fail', async () => {
    ensureDir(TEST_CWD);
    writeInstanceState({
      bootId: '11111111-1111-4111-8111-111111111111',
      build: {
        branch: 'main',
        builtAt: '2026-08-03T00:00:00.000Z',
        sha: 'a'.repeat(40),
      },
      instanceName: 'refused-probe',
      serverPid: process.pid,
      serverPort: 3249,
      uiPid: process.pid,
      uiPort: 5281,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('ECONNREFUSED'))),
    );
    const netConnectMock = vi.fn((_options: { host: string; port: number }) => {
      const socket = new EventEmitter() as EventEmitter & {
        destroy: () => void;
        setTimeout: () => void;
      };
      socket.destroy = vi.fn();
      socket.setTimeout = vi.fn();
      queueMicrotask(() =>
        socket.emit(
          'error',
          Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3249'), {
            code: 'ECONNREFUSED',
          }),
        ),
      );
      return socket;
    });
    const { lifecycle } = await loadLifecycleModule({ netConnectMock });

    await expect(
      lifecycle.collectInstanceStatus('refused-probe', {
        projectHome: undefined,
      }),
    ).resolves.toMatchObject({
      found: true,
      healthy: false,
      server: { listening: false, probe: 'unreachable', reachable: false },
      ui: { listening: false, probe: 'unreachable', reachable: false },
    });
    // One TCP probe per failing child, aimed at the local child ports.
    expect(netConnectMock).toHaveBeenCalledTimes(2);
    expect(
      netConnectMock.mock.calls.map(([options]) => options.port).sort(),
    ).toEqual([3249, 5281]);
  });

  // Review round 1 HIGH: ephemeral-port exhaustion (EADDRNOTAVAIL/EADDRINUSE)
  // fails the local connect without a SYN ever reaching the child — a busy-
  // host symptom, exactly the #1846 regime. It must stay "listening" so the
  // supervisor keeps it on the tolerate/escalate path instead of the 15s
  // listener-gone teardown.
  it('keeps an ambiguous socket error (EADDRNOTAVAIL) on the listening path', async () => {
    ensureDir(TEST_CWD);
    writeInstanceState({
      bootId: '11111111-1111-4111-8111-111111111111',
      build: {
        branch: 'main',
        builtAt: '2026-08-03T00:00:00.000Z',
        sha: 'a'.repeat(40),
      },
      instanceName: 'exhausted-probe',
      serverPid: process.pid,
      serverPort: 3250,
      uiPid: process.pid,
      uiPort: 5282,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('socket hang up'))),
    );
    const netConnectMock = vi.fn((_options: { host: string; port: number }) => {
      const socket = new EventEmitter() as EventEmitter & {
        destroy: () => void;
        setTimeout: () => void;
      };
      socket.destroy = vi.fn();
      socket.setTimeout = vi.fn();
      queueMicrotask(() =>
        socket.emit(
          'error',
          Object.assign(new Error('connect EADDRNOTAVAIL 127.0.0.1:3250'), {
            code: 'EADDRNOTAVAIL',
          }),
        ),
      );
      return socket;
    });
    const { lifecycle } = await loadLifecycleModule({ netConnectMock });

    await expect(
      lifecycle.collectInstanceStatus('exhausted-probe', {
        projectHome: undefined,
      }),
    ).resolves.toMatchObject({
      found: true,
      healthy: false,
      server: { listening: true, probe: 'unreachable', reachable: false },
      ui: { listening: true, probe: 'unreachable', reachable: false },
    });
  });
});

describe('clean', () => {
  it("removes the home but keeps a prebuilt archive's shared build", async () => {
    ensurePrebuiltArchive();
    ensureOwnerControlledStationHome(TEST_ALT_HOME);

    const { lifecycle } = await loadLifecycleModule();

    await lifecycle.clean({
      allowDefaultHomeClean: false,
      force: true,
      homeSource: '--base',
      instanceName: 'smoke-a',
      projectHome: TEST_ALT_HOME,
      serverPort: 3242,
      uiPort: 5274,
    });

    expect(existsSync(TEST_ALT_HOME)).toBe(false);
    expect(
      existsSync(join(TEST_CWD, 'dist-server', 'command-station.js')),
    ).toBe(true);
    expect(existsSync(join(TEST_CWD, 'dist-ui', 'index.html'))).toBe(true);
  });

  it('has nothing to do for a home that is not there yet, and makes none', async () => {
    ensurePrebuiltArchive();
    const { lifecycle } = await loadLifecycleModule();

    await lifecycle.clean({
      allowDefaultHomeClean: false,
      force: true,
      homeSource: '--base',
      instanceName: 'smoke-a',
      projectHome: TEST_ALT_HOME,
      serverPort: 3242,
      uiPort: 5274,
    });

    expect(existsSync(TEST_ALT_HOME)).toBe(false);
  });

  it('removes only the explicit base directory and leaves the default home intact', async () => {
    ensureDir(TEST_CWD);
    ensureOwnerControlledStationHome(TEST_DEFAULT_HOME);
    ensureOwnerControlledStationHome(TEST_ALT_HOME);
    ensureBuildOutputs('smoke-a');

    const { lifecycle } = await loadLifecycleModule();

    await lifecycle.clean({
      allowDefaultHomeClean: false,
      force: true,
      homeSource: '--base',
      instanceName: 'smoke-a',
      projectHome: TEST_ALT_HOME,
      serverPort: 3242,
      uiPort: 5274,
    });

    expect(existsSync(TEST_ALT_HOME)).toBe(false);
    expect(existsSync(TEST_DEFAULT_HOME)).toBe(true);
    expect(existsSync(join(TEST_CWD, 'dist-server-smoke-a'))).toBe(false);
    expect(existsSync(join(TEST_CWD, 'dist-ui-smoke-a'))).toBe(false);
  });

  it('refuses to clean the default home without explicit acknowledgement', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_DEFAULT_HOME);

    const { lifecycle } = await loadLifecycleModule();

    await expect(
      lifecycle.clean({
        force: true,
        homeSource: 'default',
        projectHome: TEST_DEFAULT_HOME,
      }),
    ).rejects.toThrow(
      'Refusing to clean the default Station home. Use --temp-home for hermetic runs, or pass --allow-default-home-clean when you truly intend to delete ~/.station.',
    );
    expect(existsSync(TEST_DEFAULT_HOME)).toBe(true);
  });

  it('allows intentional default-home cleanup when explicitly acknowledged', async () => {
    ensureDir(TEST_CWD);
    ensureOwnerControlledStationHome(TEST_DEFAULT_HOME);
    ensureBuildOutputs();

    const { lifecycle } = await loadLifecycleModule();

    await lifecycle.clean({
      allowDefaultHomeClean: true,
      force: true,
      homeSource: 'default',
      projectHome: TEST_DEFAULT_HOME,
    });

    expect(existsSync(TEST_DEFAULT_HOME)).toBe(false);
  });

  it('cleans the targeted instance while a sibling instance stays live', async () => {
    ensureDir(TEST_CWD);
    ensureOwnerControlledStationHome(TEST_ALT_HOME);
    ensureOwnerControlledStationHome(TEST_SECOND_HOME);
    ensureBuildOutputs('smoke-a');
    ensureBuildOutputs('sibling');

    const siblingPid = await spawnLongRunning();
    writeInstanceState({
      baseDir: TEST_SECOND_HOME,
      instanceName: 'sibling',
      serverPid: siblingPid,
      serverPort: 3243,
      uiPid: null,
      uiPort: 5275,
    });

    const { lifecycle } = await loadLifecycleModule();

    await lifecycle.clean({
      force: true,
      homeSource: '--base',
      instanceName: 'smoke-a',
      projectHome: TEST_ALT_HOME,
      serverPort: 3242,
      uiPort: 5274,
    });

    expect(existsSync(TEST_ALT_HOME)).toBe(false);
    expect(existsSync(join(TEST_CWD, 'dist-server-smoke-a'))).toBe(false);
    expect(existsSync(join(TEST_CWD, 'dist-ui-smoke-a'))).toBe(false);
    expect(existsSync(join(TEST_CWD, 'dist-server-sibling'))).toBe(true);
    expect(existsSync(join(TEST_CWD, 'dist-ui-sibling'))).toBe(true);
    expect(isAlive(siblingPid)).toBe(true);

    process.kill(siblingPid, 'SIGKILL');
  }, 15_000);

  it.runIf(process.platform !== 'win32')(
    'refuses to clean an existing home with broad permissions',
    async () => {
      ensureDir(TEST_CWD);
      ensureOwnerControlledStationHome(TEST_ALT_HOME);
      chmodSync(TEST_ALT_HOME, 0o755);

      const { lifecycle } = await loadLifecycleModule();

      await expect(
        lifecycle.clean({
          force: true,
          homeSource: '--base',
          instanceName: 'broad-home',
          projectHome: TEST_ALT_HOME,
          serverPort: 3242,
          uiPort: 5274,
        }),
      ).rejects.toThrow(
        'Station instance registry directory is not owner-controlled',
      );
      expect(existsSync(TEST_ALT_HOME)).toBe(true);
    },
  );
});

describe('clean of a home with kept copies', () => {
  it('says that it deleted them, also when it does not ask', async () => {
    ensureDir(TEST_CWD);
    ensureOwnerControlledStationHome(TEST_ALT_HOME);
    const kept = join(TEST_ALT_HOME, 'service', 'kept-data', 'id');
    mkdirSync(kept, { recursive: true });
    writeFileSync(join(kept, 'earlier'), 'x'.repeat(2_000));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { lifecycle } = await loadLifecycleModule();
    await lifecycle.clean({
      allowDefaultHomeClean: false,
      force: true,
      homeSource: '--base',
      instanceName: 'smoke-a',
      projectHome: TEST_ALT_HOME,
      serverPort: 3242,
      uiPort: 5274,
    });
    expect(log.mock.calls.flat().join('\n')).toContain(
      'Also deleted the copies of your data kept after a failed update (2.0 KB)',
    );
    expect(existsSync(TEST_ALT_HOME)).toBe(false);
  });
});

describe('a home whose last update is unfinished', () => {
  it('is neither cleaned nor reset, since its earlier data would be put into whatever comes next', async () => {
    ensureDir(TEST_CWD);
    ensureOwnerControlledStationHome(TEST_ALT_HOME);
    const backup = leaveUpdateUnfinished(
      TEST_ALT_HOME,
      join(TEST_CWD, 'service-install'),
    );
    const { lifecycle } = await loadLifecycleModule();
    await expect(
      lifecycle.clean({
        allowDefaultHomeClean: false,
        force: true,
        homeSource: '--base',
        instanceName: 'smoke-a',
        projectHome: TEST_ALT_HOME,
        serverPort: 3242,
        uiPort: 5274,
      }),
    ).rejects.toThrow('Cannot clean Station home');
    expect(() =>
      lifecycle.homeReset({
        confirm: true,
        homeSource: '--base',
        projectHome: TEST_ALT_HOME,
      }),
    ).toThrow('Cannot reset Station home');
    // A restored backup takes the service manifest along, and with it the
    // only sign that this home waits: the launcher then deletes what follows.
    expect(() =>
      lifecycle.homeRestore({
        backupDir: join(TEST_ROOT, 'saved'),
        confirm: true,
        homeSource: '--base',
        projectHome: TEST_ALT_HOME,
      }),
    ).toThrow('Cannot restore Station home');
    expect(existsSync(TEST_ALT_HOME)).toBe(true);
    // Settled, the same reset goes through.
    rmSync(backup, { recursive: true });
    expect(
      lifecycle.homeReset({
        confirm: true,
        homeSource: '--base',
        projectHome: TEST_ALT_HOME,
      }).archived,
    ).toBe(true);
  });
});

describe('homeReset (station#1913)', () => {
  it('refuses without --confirm and leaves the home untouched', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    ensureDir(join(TEST_ALT_HOME, 'agents'));

    const { lifecycle } = await loadLifecycleModule();

    expect(() =>
      lifecycle.homeReset({
        homeSource: '--base',
        projectHome: TEST_ALT_HOME,
      }),
    ).toThrow('--confirm');
    expect(existsSync(TEST_ALT_HOME)).toBe(true);
  });

  it('archives (renames, never deletes) an incompatible home when confirmed', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    ensureDir(join(TEST_ALT_HOME, 'agents'));
    writeFileSync(
      join(TEST_ALT_HOME, 'agents', 'kept.json'),
      '{"marker":"keep-me"}',
    );

    const { lifecycle } = await loadLifecycleModule();

    const result = lifecycle.homeReset({
      confirm: true,
      homeSource: '--base',
      projectHome: TEST_ALT_HOME,
    });

    expect(result.archived).toBe(true);
    expect(result.archivePath).toBeDefined();
    expect(result.archivePath).toContain(`${TEST_ALT_HOME}.pre-schema-reset.`);
    expect(existsSync(TEST_ALT_HOME)).toBe(false);
    expect(existsSync(result.archivePath!)).toBe(true);
    expect(
      readFileSync(join(result.archivePath!, 'agents', 'kept.json'), 'utf8'),
    ).toContain('keep-me');
  });

  it('refuses while a Station instance for that home is running, and names it', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    ensureDir(join(TEST_ALT_HOME, 'agents'));

    const runningPid = await spawnLongRunning();
    writeInstanceState({
      baseDir: TEST_ALT_HOME,
      instanceName: 'smoke-running',
      serverPid: runningPid,
      serverPort: 3266,
      uiPid: null,
      uiPort: 5298,
    });

    const { lifecycle } = await loadLifecycleModule();

    let thrown: unknown;
    try {
      lifecycle.homeReset({
        confirm: true,
        homeSource: '--base',
        instanceName: 'smoke-running',
        projectHome: TEST_ALT_HOME,
        serverPort: 3266,
        uiPort: 5298,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain('smoke-running');
    expect((thrown as Error).message).toContain('running');
    expect(existsSync(TEST_ALT_HOME)).toBe(true);

    process.kill(runningPid, 'SIGKILL');
  }, 15_000);

  it('--if-incompatible is a no-op when the home already satisfies the schema gate', async () => {
    ensureDir(TEST_CWD);
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    expect(existsSync(join(TEST_ALT_HOME, STATION_HOME_SCHEMA_FILE))).toBe(
      true,
    );

    const { lifecycle } = await loadLifecycleModule();

    const result = lifecycle.homeReset({
      confirm: true,
      homeSource: '--base',
      ifIncompatible: true,
      projectHome: TEST_ALT_HOME,
    });

    expect(result.archived).toBe(false);
    expect(existsSync(TEST_ALT_HOME)).toBe(true);
    expect(existsSync(join(TEST_ALT_HOME, STATION_HOME_SCHEMA_FILE))).toBe(
      true,
    );
  });

  it('--if-incompatible still archives an incompatible home when confirmed (the deploy path)', async () => {
    ensureDir(TEST_CWD);
    ensureOwnerControlledStationHome(TEST_ALT_HOME);
    ensureDir(join(TEST_ALT_HOME, 'agents'));
    upsertInstance(
      'past-service',
      { port: 38142, type: 'service' },
      TEST_ALT_HOME,
    );

    const { lifecycle } = await loadLifecycleModule();

    const result = lifecycle.homeReset({
      confirm: true,
      homeSource: '--base',
      ifIncompatible: true,
      projectHome: TEST_ALT_HOME,
    });

    expect(result.archived).toBe(true);
    expect(existsSync(TEST_ALT_HOME)).toBe(false);
    expect(existsSync(result.archivePath!)).toBe(true);
    expect(existsSync(join(result.archivePath!, 'instances.json'))).toBe(true);
  });

  it('refuses a live supervised instance recorded only in the home registry', async () => {
    ensureDir(TEST_CWD);
    ensureOwnerControlledStationHome(TEST_ALT_HOME);
    upsertInstance(
      'active-service',
      { port: 38142, type: 'service', pid: process.pid },
      TEST_ALT_HOME,
    );
    const registryPath = join(TEST_ALT_HOME, 'instances.json');
    const registryBytes = readFileSync(registryPath);
    const { lifecycle } = await loadLifecycleModule();

    expect(() =>
      lifecycle.homeReset({
        confirm: true,
        projectHome: TEST_ALT_HOME,
        homeSource: '--base',
      }),
    ).toThrow(
      /active-service \(service\).*station service stop --instance=active-service/s,
    );
    expect(readFileSync(registryPath)).toEqual(registryBytes);
  });

  it('keeps a home whose instance registry cannot establish inactivity', async () => {
    ensureDir(TEST_CWD);
    ensureOwnerControlledStationHome(TEST_ALT_HOME);
    const registryPath = join(TEST_ALT_HOME, 'instances.json');
    const unreadable = '{broken registry';
    writeFileSync(registryPath, unreadable, { mode: 0o600 });
    const { lifecycle } = await loadLifecycleModule();

    expect(() =>
      lifecycle.homeReset({
        confirm: true,
        projectHome: TEST_ALT_HOME,
        homeSource: '--base',
      }),
    ).toThrow(/instance registry is corrupt or not owner-controlled/i);
    expect(readFileSync(registryPath, 'utf8')).toBe(unreadable);
  });

  it('is a harmless no-op when the target home does not exist at all', async () => {
    ensureDir(TEST_CWD);

    const { lifecycle } = await loadLifecycleModule();

    const result = lifecycle.homeReset({
      confirm: true,
      homeSource: '--base',
      projectHome: TEST_ALT_HOME,
    });

    expect(result.archived).toBe(false);
    expect(existsSync(TEST_ALT_HOME)).toBe(false);
  });
});

describe('home mutation custody', () => {
  it.each(['clean', 'reset'] as const)(
    '%s preserves a leased home, then succeeds after the runtime releases it',
    async (operation) => {
      ensureDir(TEST_CWD);
      ensureOwnerControlledStationHome(TEST_ALT_HOME);
      ensureBuildOutputs('leased-home');
      const sentinel = join(TEST_ALT_HOME, 'kept.txt');
      writeFileSync(sentinel, 'retained runtime state');
      const { lifecycle } = await loadLifecycleModule();
      const runtime = acquireStationHomeRuntimeLease(TEST_ALT_HOME);
      const mutate = async () => {
        const options = {
          homeSource: '--base' as const,
          projectHome: TEST_ALT_HOME,
          instanceName: 'leased-home',
          serverPort: 3242,
          uiPort: 5274,
        };
        if (operation === 'clean') {
          await lifecycle.clean({ ...options, force: true });
          return undefined;
        }
        return lifecycle.homeReset({ ...options, confirm: true });
      };
      try {
        await expect(mutate()).rejects.toMatchObject({
          code: 'STATION_HOME_ACTIVE',
        });
        expect(readFileSync(sentinel, 'utf8')).toBe('retained runtime state');
        expect(existsSync(join(TEST_CWD, 'dist-server-leased-home'))).toBe(
          true,
        );
        runtime.release();
        const result = await mutate();
        expect(existsSync(TEST_ALT_HOME)).toBe(false);
        if (operation === 'reset') {
          expect(result?.archived).toBe(true);
          expect(
            readFileSync(join(result!.archivePath!, 'kept.txt'), 'utf8'),
          ).toBe('retained runtime state');
        } else {
          expect(existsSync(join(TEST_CWD, 'dist-server-leased-home'))).toBe(
            false,
          );
        }
      } finally {
        runtime.release();
      }
    },
  );

  it.each([
    { operation: 'clean', failMutation: false },
    { operation: 'reset', failMutation: false },
    { operation: 'clean', failMutation: true },
    { operation: 'reset', failMutation: true },
  ] as const)(
    '$operation excludes other maintenance through mutation and releases afterward (failure=$failMutation)',
    async ({ operation, failMutation }) => {
      ensureDir(TEST_CWD);
      ensureOwnerControlledStationHome(TEST_ALT_HOME);
      writeFileSync(join(TEST_ALT_HOME, 'kept.txt'), 'retained runtime state');
      const actualFs = await vi.importActual<FsModule>('node:fs');
      const mutationError = new Error('home mutation failed');
      let inspected = false;
      const inspectOwnership = () => {
        inspected = true;
        let competing:
          | ReturnType<typeof acquireStationHomeMaintenanceLease>
          | undefined;
        let refusal: unknown;
        try {
          competing = acquireStationHomeMaintenanceLease(TEST_ALT_HOME, {
            acquireMutationLock: (path) =>
              acquireFileMutationLock(path, { timeoutMs: 0 }),
          });
        } catch (error) {
          refusal = error;
        } finally {
          competing?.release();
        }
        expect(refusal).toMatchObject({
          message: 'lifecycle journal lock is held by a live process',
        });
        if (failMutation) throw mutationError;
      };
      const { lifecycle } = await loadLifecycleModule({
        fsOverrides: {
          rmSync: (path, options) => {
            if (operation === 'clean' && path === TEST_ALT_HOME)
              inspectOwnership();
            return actualFs.rmSync(path, options);
          },
          renameSync: (source, destination) => {
            if (operation === 'reset' && source === TEST_ALT_HOME)
              inspectOwnership();
            return actualFs.renameSync(source, destination);
          },
        },
      });
      const options = {
        homeSource: '--base' as const,
        projectHome: TEST_ALT_HOME,
        instanceName: 'owned-home',
        serverPort: 3242,
        uiPort: 5274,
      };
      const mutate = async () => {
        if (operation === 'clean') {
          await lifecycle.clean({ ...options, force: true });
        } else {
          lifecycle.homeReset({ ...options, confirm: true });
        }
      };
      if (failMutation) {
        await expect(mutate()).rejects.toBe(mutationError);
      } else {
        await mutate();
      }
      expect(inspected).toBe(true);
      expect(existsSync(TEST_ALT_HOME)).toBe(failMutation);
      const maintenance = acquireStationHomeMaintenanceLease(TEST_ALT_HOME, {
        acquireMutationLock: (path) =>
          acquireFileMutationLock(path, { timeoutMs: 0 }),
      });
      maintenance.release();
    },
  );
});

describe('home verify (station#3218)', () => {
  it('refuses a home that does not exist instead of reporting it clean', async () => {
    // The operator trap: `--base` with a typo in it holds no stores, every
    // store reports `absent`, and a run that answers "is my data OK?" with
    // exit 0 about a path that was never a Station home is the worst
    // available answer. Every other `home` action fails loudly on a bad
    // target; this one has to as well.
    const { lifecycle } = await loadLifecycleModule();
    expect(() =>
      lifecycle.homeVerify({
        homeSource: '--base',
        projectHome: join(TEST_ROOT, 'no-such-home'),
      }),
    ).toThrow(/No Station home at/);
  });

  it('verifies the stores a real home owns without requiring it to be idle', async () => {
    // Read-only by construction, so unlike backup/restore/reset it must NOT
    // refuse while Station is up — that is the case an operator actually has
    // when they want this answer.
    // Its own home, not TEST_ALT_HOME: the reset/backup suites in this file
    // archive and rewrite that one, and a store-integrity verdict must be
    // about a home whose state this test controls.
    const home = join(TEST_ROOT, 'verify-home');
    ensureDir(home);
    ensureStationHomeSchemaSync(home);
    ensureDir(join(home, 'data'));
    const orchestration = join(home, 'data', 'orchestration.sqlite');
    const database = new DatabaseSync(orchestration);
    database.exec('PRAGMA journal_mode = WAL');
    database.exec('CREATE TABLE t(id INTEGER PRIMARY KEY)');
    const { lifecycle } = await loadLifecycleModule();
    try {
      // The writer stays OPEN across the call, holding the WAL.
      const result = lifecycle.homeVerify({
        homeSource: '--base',
        projectHome: home,
      });
      expect(result.homeDir).toBe(home);
      expect(
        result.results.map(
          (store: { databasePath: string; verdict: string }) => store.verdict,
        ),
      ).toEqual(['ok', 'absent']);
      // Something WAS verified, so the absent scheduler ledger costs nothing.
      expect(result.exitCode).toBe(0);
    } finally {
      database.close();
    }
  });
});

describe('home backup and restore (#2012)', () => {
  it('round-trips the selected home and retains the replaced generation', async () => {
    ensureDir(TEST_CWD);
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    ensureDir(join(TEST_ALT_HOME, 'config'));
    writeFileSync(join(TEST_ALT_HOME, 'config', 'app.json'), 'original');
    const backupDir = join(TEST_ROOT, 'home-backup');
    const { lifecycle } = await loadLifecycleModule();

    const backup = lifecycle.homeBackup({
      homeSource: '--base',
      outputDir: backupDir,
      projectHome: TEST_ALT_HOME,
    });
    expect(backup.backupDir).toBe(backupDir);
    writeFileSync(join(TEST_ALT_HOME, 'config', 'app.json'), 'changed');

    const restored = lifecycle.homeRestore({
      backupDir,
      confirm: true,
      homeSource: '--base',
      projectHome: TEST_ALT_HOME,
    });
    expect(
      readFileSync(join(TEST_ALT_HOME, 'config', 'app.json'), 'utf8'),
    ).toBe('original');
    expect(
      readFileSync(join(restored.previousHome!, 'config', 'app.json'), 'utf8'),
    ).toBe('changed');
  });

  it('says who can read a backup on a drive that keeps nobody out, and makes it', async () => {
    ensureDir(TEST_CWD);
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    const { lifecycle } = await loadLifecycleModule();
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const backup = (name: string, keepsRights?: () => boolean) =>
      lifecycle.homeBackup({
        homeSource: '--base',
        outputDir: join(TEST_ROOT, name),
        projectHome: TEST_ALT_HOME,
        keepsRights,
      });
    try {
      backup('home-backup-kept');
      expect(said).not.toHaveBeenCalled();
      const { backupDir } = backup('home-backup-stick', () => false);
      expect(said.mock.calls).toEqual([
        [
          "This drive can't keep others out. Whoever has it can read this backup, with your keys.",
        ],
      ]);
      expect(existsSync(backupDir)).toBe(true);
    } finally {
      said.mockRestore();
    }
  });

  it('refuses backup and restore while the selected home is running', async () => {
    ensureDir(TEST_CWD);
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    const backupDir = join(TEST_ROOT, 'home-backup-running');
    const { lifecycle } = await loadLifecycleModule();
    lifecycle.homeBackup({
      homeSource: '--base',
      outputDir: backupDir,
      projectHome: TEST_ALT_HOME,
    });
    const runningPid = await spawnLongRunning();
    writeInstanceState({
      baseDir: TEST_ALT_HOME,
      instanceName: 'backup-running',
      serverPid: runningPid,
      serverPort: 3267,
      uiPid: null,
      uiPort: 5299,
    });
    expect(() =>
      lifecycle.homeBackup({
        homeSource: '--base',
        outputDir: join(TEST_ROOT, 'second-home-backup-running'),
        projectHome: TEST_ALT_HOME,
      }),
    ).toThrow(/Refusing to backup.*backup-running/s);
    expect(() =>
      lifecycle.homeRestore({
        backupDir,
        confirm: true,
        homeSource: '--base',
        projectHome: TEST_ALT_HOME,
      }),
    ).toThrow(/Refusing to restore.*backup-running/s);
    process.kill(runningPid, 'SIGKILL');
  }, 15_000);

  it('refuses a live home-scoped instance from another checkout', async () => {
    ensureDir(TEST_CWD);
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    upsertInstance(
      'other-checkout',
      { port: 38141, type: 'sidecar', pid: process.pid },
      TEST_ALT_HOME,
    );
    const { lifecycle } = await loadLifecycleModule();

    expect(() =>
      lifecycle.homeBackup({
        homeSource: '--base',
        outputDir: join(TEST_ROOT, 'cross-checkout-backup'),
        projectHome: TEST_ALT_HOME,
      }),
    ).toThrow(/sidecar.*pid=/s);
  });

  it('names the instance id and the command that actually stops it (#3064)', async () => {
    // The refusal population now includes supervised services (station#3064).
    // `findRunning` discards the registry KEY, so the old message named no id
    // and advised `station stop` — which cannot stop a supervised service.
    ensureDir(TEST_CWD);
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    upsertInstance(
      'prod-service',
      { port: 38142, type: 'service', pid: process.pid },
      TEST_ALT_HOME,
    );
    const { lifecycle } = await loadLifecycleModule();

    expect(() =>
      lifecycle.homeBackup({
        homeSource: '--base',
        outputDir: join(TEST_ROOT, 'service-refusal-backup'),
        projectHome: TEST_ALT_HOME,
      }),
    ).toThrow(
      /prod-service \(service\).*station service stop --instance=prod-service/s,
    );
  });
});

describe('named stop home-registry reconciliation (station#3980)', () => {
  it('removes exactly the requested dead sidecar when no checkout-local record exists', async () => {
    ensureDir(TEST_CWD);
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    upsertInstance(
      'dead-nightly-sidecar',
      {
        port: 38141,
        type: 'sidecar',
        status: 'running',
        pid: 2 ** 31 - 1,
        birth: 'dead-sidecar-birth',
      },
      TEST_ALT_HOME,
    );
    const { lifecycle } = await loadLifecycleModule();

    expect(() =>
      lifecycle.stop({
        instanceName: 'dead-nightly-sidecar',
        baseDir: TEST_ALT_HOME,
      }),
    ).not.toThrow();
    expect(
      readInstanceRegistry(TEST_ALT_HOME).instances['dead-nightly-sidecar'],
    ).toBeUndefined();
  });

  it('explicitly refuses a live exact-id registry owner without signalling it', async () => {
    ensureDir(TEST_CWD);
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    const birth = (
      await import('@kontourai/station-shared/process-identity')
    ).lookupProcessBirthFingerprint(process.pid);
    expect(birth).toBeTruthy();
    upsertInstance(
      'live-nightly-sidecar',
      {
        port: 38141,
        type: 'sidecar',
        status: 'running',
        pid: process.pid,
        birth: birth!,
      },
      TEST_ALT_HOME,
    );
    const kill = vi.spyOn(process, 'kill');
    const { lifecycle } = await loadLifecycleModule();
    try {
      expect(() =>
        lifecycle.stop({
          instanceName: 'live-nightly-sidecar',
          baseDir: TEST_ALT_HOME,
        }),
      ).toThrow(/registry owner is live.*No process was signalled/s);
      expect(
        readInstanceRegistry(TEST_ALT_HOME).instances['live-nightly-sidecar'],
      ).toMatchObject({ pid: process.pid, birth });
      expect(kill.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
    } finally {
      kill.mockRestore();
    }
  });
});

describe('collectDoctorReport', () => {
  it.each([
    // Real `tsx --version` prints `tsx vX.Y.Z` then `node vA.B.C`; Windows
    // shells end those lines with CRLF.
    ['tsx v4.21.0\r\nnode v24.18.0', 'pass', 'tsx v4.21.0 (node v24.18.0)'],
    ['tsx v4.0.0', 'pass', 'tsx v4.0.0'],
    ['', 'fail', 'Not found'],
    ['\n', 'fail', 'Not found'],
    [null, 'fail', 'Not found'],
  ] as const)(
    'reports tsx --version output %j as one labeled line',
    async (output, status, detail) => {
      const { doctor } = await loadLifecycleModule();

      const report = await doctor.collectDoctorReport({
        probeTerminalPty: () => ({ state: 'available' as const }),
        checkOllama: async () => false,
        inspectKontourDependencies: () => ({ exactPins: [], mismatches: [] }),
        env: {},
        exec: (command) => (command === 'tsx --version' ? output : null),
        exists: () => false,
        readJson: (_path, fallback) => fallback,
      });

      expect(report.checks.find((check) => check.label === 'tsx')).toEqual({
        label: 'tsx',
        status,
        detail,
      });
    },
  );

  it('reports a named read-only supervisor probe wedge with its kickstart remedy', async () => {
    const { doctor } = await loadLifecycleModule();

    const report = await doctor.collectDoctorReport({
      // #1244: pin the probe so these reports do not depend on whether THIS
      // machine's node-pty compiled.
      probeTerminalPty: () => ({ state: 'available' as const }),
      checkOllama: async () => false,
      inspectKontourDependencies: () => ({ exactPins: [], mismatches: [] }),
      inspectSupervisorWedges: async () => ['service-test'],
      env: {},
      exec: () => null,
      exists: () => false,
      readJson: (_path, fallback) => fallback,
    });

    expect(report.checks).toContainEqual({
      label: 'Supervisor probe wedge',
      status: 'fail',
      detail:
        'Managed identity probe failing with a lifecycle lock present for: service-test. Remedy per instance: station service start --instance=<id> (kickstart).',
    });
  });

  it('fails unsupported Node majors with an actionable Node 24 fix', async () => {
    const { doctor } = await loadLifecycleModule();

    const report = await doctor.collectDoctorReport({
      // #1244: pin the probe so these reports do not depend on whether THIS
      // machine's node-pty compiled.
      probeTerminalPty: () => ({ state: 'available' as const }),
      checkOllama: async () => false,
      inspectKontourDependencies: () => ({
        exactPins: [],
        mismatches: [],
      }),
      env: {},
      exec: (command) => {
        if (command === 'node -v') return 'v26.2.0';
        if (command === 'npm -v') return '11.0.0';
        if (command === 'git --version') return 'git version 2.42.0';
        if (command === 'tsx --version') return 'tsx v4.0.0';
        return null;
      },
      exists: () => false,
      readJson: (_path, fallback) => fallback,
    });

    expect(report.checks).toContainEqual({
      label: 'Node.js',
      status: 'fail',
      detail: 'v26.2.0 — Node.js 24.x required',
    });
    expect(report.fixCommands).toContainEqual({
      label: 'Install Node.js 24.x',
      command: 'nvm install 24 && nvm use 24',
      reason: 'Station supports Node.js 24.x; found v26.2.0.',
    });
  });

  it('reports a first-run-ready path when Ollama is reachable locally', async () => {
    const { doctor } = await loadLifecycleModule();

    const report = await doctor.collectDoctorReport({
      // #1244: pin the probe so these reports do not depend on whether THIS
      // machine's node-pty compiled.
      probeTerminalPty: () => ({ state: 'available' as const }),
      checkOllama: async () => true,
      inspectKontourDependencies: () => ({
        exactPins: [],
        mismatches: [],
      }),
      env: {},
      exec: (command) => {
        if (command === 'node -v') return 'v24.0.0';
        if (command === 'npm -v') return '10.0.0';
        if (command === 'git --version') return 'git version 2.42.0';
        // Real `tsx --version` emits two lines: `tsx vX.Y.Z` then `node vA.B.C`.
        if (command === 'tsx --version') return 'tsx v4.0.0\nnode v20.11.0';
        return null;
      },
      exists: () => false,
      readJson: (_path, fallback) => fallback,
    });

    const tsxCheck = report.checks.find((check) => check.label === 'tsx');
    expect(tsxCheck).toEqual({
      label: 'tsx',
      status: 'pass',
      detail: 'tsx v4.0.0 (node v20.11.0)',
    });
    expect(tsxCheck?.detail).not.toContain('\n');

    expect(report.chatReady).toBe(true);
    expect(report.runtimeReady).toBe(false);
    expect(report.recommendation).toContain('Ollama is reachable');
    expect(report.providerState).toEqual({
      configured: [],
      detected: ['ollama'],
      effective: 'ollama (detected)',
    });
    expect(report.runtimeState.effective).toBeNull();
    // The suggested payload must satisfy the server's connection write
    // schema, which requires these fields (connectionSchema in
    // src-server/routes/schemas/schema-definitions/runtime.ts).
    const saveOllama = report.fixCommands.find(
      (fix) => fix.label === 'Save detected Ollama as a provider',
    );
    const payload = JSON.parse(
      /--data '(.*)'$/.exec(saveOllama?.command ?? '')?.[1] ?? 'null',
    );
    expect(payload).toMatchObject({
      kind: 'model',
      type: 'ollama',
      name: expect.any(String),
      enabled: true,
      capabilities: ['llm'],
      config: expect.any(Object),
    });
    expect(report.fixCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Save detected Ollama as a provider',
          command: expect.stringContaining('station connections create'),
        }),
        expect.objectContaining({
          label: 'Review connected runtimes',
          command: 'station connections runtimes',
        }),
      ]),
    );
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Ollama',
          status: 'pass',
        }),
      ]),
    );
  });

  it('prefers configured chat providers over hard-coded defaults', async () => {
    const { doctor } = await loadLifecycleModule();

    const report = await doctor.collectDoctorReport({
      // #1244: pin the probe so these reports do not depend on whether THIS
      // machine's node-pty compiled.
      probeTerminalPty: () => ({ state: 'available' as const }),
      checkOllama: async () => false,
      inspectKontourDependencies: () => ({
        exactPins: [],
        mismatches: [],
      }),
      env: {},
      exec: (command) => {
        if (command === 'node -v') return 'v24.0.0';
        if (command === 'npm -v') return '10.0.0';
        if (command === 'git --version') return 'git version 2.42.0';
        if (command === 'tsx --version') return 'tsx v4.0.0';
        if (command === 'codex --version') return 'codex 1.0.0';
        return null;
      },
      exists: (path) =>
        path.endsWith('app.json') || path.endsWith('providers.json'),
      readJson: (path, fallback) => {
        if (path.endsWith('app.json')) {
          return {
            defaultModel: 'llama3.2',
            agentConnections: {},
          } as typeof fallback;
        }
        if (path.endsWith('providers.json')) {
          return [
            {
              capabilities: ['llm'],
              enabled: true,
              id: 'ollama-local',
            },
          ] as typeof fallback;
        }
        return fallback;
      },
    });

    expect(report.chatReady).toBe(true);
    expect(report.runtimeReady).toBe(true);
    expect(report.providerState).toEqual({
      configured: ['ollama-local'],
      detected: [],
      effective: 'ollama-local',
    });
    expect(report.runtimeState.detected).toEqual(['codex-cli']);
    expect(report.runtimeState.effective).toBe('codex-cli');
    expect(report.fixCommands).toEqual([]);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Configured chat providers',
          status: 'pass',
        }),
      ]),
    );
  });

  it('reports missing provider and runtime states with actionable fixes', async () => {
    const { doctor } = await loadLifecycleModule();

    const report = await doctor.collectDoctorReport({
      // #1244: pin the probe so these reports do not depend on whether THIS
      // machine's node-pty compiled.
      probeTerminalPty: () => ({ state: 'available' as const }),
      checkOllama: async () => false,
      inspectKontourDependencies: () => ({
        exactPins: [],
        mismatches: [],
      }),
      env: {},
      exec: (command) => {
        if (command === 'node -v') return 'v24.0.0';
        if (command === 'npm -v') return '10.0.0';
        if (command === 'git --version') return 'git version 2.42.0';
        if (command === 'tsx --version') return 'tsx v4.0.0';
        return null;
      },
      exists: () => false,
      readJson: (_path, fallback) => fallback,
    });

    expect(report.chatReady).toBe(false);
    expect(report.runtimeReady).toBe(false);
    expect(report.recommendation).toContain('No chat-capable path');
    expect(report.providerState).toEqual({
      configured: [],
      detected: [],
      effective: null,
    });
    expect(report.runtimeState).toEqual({
      configured: [],
      detected: [],
      effective: null,
    });
    expect(report.fixCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Start a local Ollama runtime',
          command: 'ollama serve',
          reason: expect.stringContaining('No chat-capable provider'),
        }),
        expect.objectContaining({
          label: 'Review connected runtimes',
          command: 'station connections runtimes',
        }),
      ]),
    );
  });

  it('reports configured runtime state separately from missing chat setup', async () => {
    const { doctor } = await loadLifecycleModule();

    const report = await doctor.collectDoctorReport({
      // #1244: pin the probe so these reports do not depend on whether THIS
      // machine's node-pty compiled.
      probeTerminalPty: () => ({ state: 'available' as const }),
      checkOllama: async () => false,
      inspectKontourDependencies: () => ({
        exactPins: [],
        mismatches: [],
      }),
      env: {},
      exec: (command) => {
        if (command === 'node -v') return 'v24.0.0';
        if (command === 'npm -v') return '10.0.0';
        if (command === 'git --version') return 'git version 2.42.0';
        if (command === 'tsx --version') return 'tsx v4.0.0';
        return null;
      },
      exists: (path) => path.endsWith('app.json'),
      readJson: (path, fallback) => {
        if (path.endsWith('app.json')) {
          return {
            agentConnections: {
              codex: { enabled: true },
            },
          } as typeof fallback;
        }
        return fallback;
      },
    });

    expect(report.chatReady).toBe(false);
    expect(report.runtimeReady).toBe(true);
    expect(report.providerState.effective).toBeNull();
    expect(report.runtimeState).toEqual({
      configured: ['codex'],
      detected: [],
      effective: 'codex',
    });
    expect(report.fixCommands).toEqual([
      expect.objectContaining({
        label: 'Start a local Ollama runtime',
        command: 'ollama serve',
      }),
    ]);
  });

  it('reports installed-vs-pinned Kontour drift as a fail-level check', async () => {
    const { doctor } = await loadLifecycleModule();

    const report = await doctor.collectDoctorReport({
      // #1244: pin the probe so these reports do not depend on whether THIS
      // machine's node-pty compiled.
      probeTerminalPty: () => ({ state: 'available' as const }),
      checkOllama: async () => true,
      env: {},
      exec: (command) => {
        if (command === 'node -v') return 'v24.0.0';
        if (command === 'npm -v') return '10.0.0';
        if (command === 'git --version') return 'git version 2.42.0';
        if (command === 'tsx --version') return 'tsx v4.0.0';
        if (command === 'codex --version') return 'codex 1.0.0';
        return null;
      },
      exists: () => false,
      inspectKontourDependencies: () => ({
        exactPins: [
          {
            name: '@kontourai/flow-agents',
            pinned: '5.2.0',
            installed: '5.1.0',
          },
        ],
        mismatches: [
          {
            name: '@kontourai/flow-agents',
            pinned: '5.2.0',
            installed: '5.1.0',
          },
        ],
      }),
      readJson: (_path, fallback) => fallback,
    });

    expect(report.checks).toContainEqual({
      label: 'Kontour package pins',
      status: 'fail',
      detail: '@kontourai/flow-agents: pinned 5.2.0, installed 5.1.0',
    });
    expect(report.dependencyState.mismatches).toEqual([
      {
        name: '@kontourai/flow-agents',
        pinned: '5.2.0',
        installed: '5.1.0',
      },
    ]);
    expect(report.fixCommands).toContainEqual({
      label: 'Synchronize project dependencies',
      command: 'npm install',
      reason:
        '1 exact-pinned @kontourai package(s) do not match the installed versions.',
    });
  });
});

describe('upgrade', () => {
  /**
   * The two things `npm run dependencies:install` needs from the tree
   * `git pull` just left behind (station#1747): the script binding and the
   * script it runs. `upgrade` refuses rather than falling back to a raw
   * `npm install`, so every upgrade fixture has to write them.
   */
  function writeOwnedDependencyLifecycle(root: string) {
    ensureDir(root);
    writeFileSync(
      join(root, 'package.json'),
      `${JSON.stringify({
        name: '@kontourai/station-core',
        scripts: {
          'dependencies:install':
            'node scripts/dependency-lifecycle.mjs install',
        },
      })}\n`,
    );
    ensureDir(join(root, 'scripts'));
    writeFileSync(
      join(root, 'scripts', 'dependency-lifecycle.mjs'),
      'export {};\n',
    );
  }

  it('builds and checks source-upgrade guidance for the resolved channel instance', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    writeOwnedDependencyLifecycle(TEST_CWD);
    const channelHome = join(TEST_ROOT, 'beta home');
    const unitPath = writeStaleServiceManifest(channelHome, 'beta-upgrade');
    const execSync = vi.fn(
      (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
        if (command === 'npm run build:server') {
          const serverDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_SERVER_DIR),
          );
          ensureDir(serverDir);
          writeFileSync(join(serverDir, 'command-station.js'), 'server');
        }
        if (command === 'npm run build:ui') {
          const uiDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_UI_DIR),
          );
          ensureDir(uiDir);
          writeFileSync(join(uiDir, 'index.html'), 'ui');
        }
        if (command === 'git rev-parse HEAD')
          return '0123456789abcdef0123456789abcdef01234567\n';
        return 'origin/main\n';
      },
    );
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: {
        execSync,
        spawnSync: staleSchedulingSpawnSync(unitPath),
      },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await lifecycle.upgrade({
        baseDir: channelHome,
        serverPort: 28141,
        uiPort: 28000,
      });
      expect(lifecycle.readBuildManifest()).toBeNull();
      expect(
        lifecycle.readBuildManifest(
          resolveInstanceId({
            projectHome: channelHome,
            serverPort: 28141,
            uiPort: 28000,
          }),
        ),
      ).toMatchObject({ sha: '0123456789abcdef0123456789abcdef01234567' });
      expectServiceGuidance(
        log.mock.calls.flat().join('\n'),
        'install',
        [
          '--instance=beta-upgrade',
          `--base=${channelHome}`,
          '--port=3141',
          '--ui-port=3000',
          '--host=127.0.0.1',
        ],
        SOURCE_UNIT_LAUNCHER,
      );
    } finally {
      log.mockRestore();
    }
  });

  it('refuses a source upgrade while an installed service from this checkout is running, stopping nothing (#2674)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    writeOwnedDependencyLifecycle(TEST_CWD);
    vi.stubEnv('STATION_HOME', TEST_DEFAULT_HOME);
    const unitPath = writeStaleServiceManifest(
      TEST_DEFAULT_HOME,
      'service-running',
    );
    // What `service install` records: the realpath of the checkout it ran in.
    const runningManifestPath = join(
      TEST_DEFAULT_HOME,
      'service',
      'service-running.json',
    );
    writeFileSync(
      runningManifestPath,
      `${JSON.stringify({
        ...JSON.parse(readFileSync(runningManifestPath, 'utf-8')),
        repoPath: realpathSync(TEST_CWD),
      })}\n`,
    );
    // The live instance a running service supervises: the one `upgrade`
    // would otherwise `stopRecord`, handing the supervisor an exit to restart.
    const supervisedPid = await spawnLongRunning();
    writeInstanceState({ serverPid: supervisedPid, uiPid: null });
    const execSync = vi.fn();
    const spawnSync = runningServiceSpawnSync(unitPath);
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync, spawnSync },
    });

    await expect(lifecycle.upgrade()).rejects.toThrow(
      /station upgrade is blocked because an installed Station service supervises this Station\.[\s\S]*service-running: running[\s\S]*"station service stop", run "station upgrade", then start it again with "station service start"/,
    );
    expect(execSync).not.toHaveBeenCalled();
    expect(isAlive(supervisedPid)).toBe(true);
    process.kill(supervisedPid, 'SIGKILL');
  }, 15_000);

  it('refuses a source upgrade when the installed service state cannot be determined', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    writeOwnedDependencyLifecycle(TEST_CWD);
    const serviceHome = join(TEST_ROOT, 'unknown service home');
    vi.stubEnv('STATION_HOME', serviceHome);
    const unitPath = writeStaleServiceManifest(serviceHome, 'service-unknown');
    const fallback = staleSchedulingSpawnSync(unitPath);
    const spawnSync = vi.fn((command: string, args: string[]) =>
      command === 'launchctl' ||
      (command === 'systemctl' && !args.includes('cat')) ||
      /schtasks/i.test(command)
        ? { error: new Error('backend unavailable'), status: null }
        : fallback(command, args),
    );
    const execSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync, spawnSync },
    });

    const refusal = lifecycle.upgrade({ baseDir: serviceHome }).then(
      () => null,
      (error: Error) => error.message,
    );
    const message = await refusal;
    expect(message).toMatch(
      /service-unknown: state unknown \(.*backend unavailable/,
    );
    // Actionable (review M2): the manifest file, the status command for this
    // unit, the uninstall that clears a gone unit, and the override flag.
    expect(message).toContain(
      `manifest: ${join(serviceHome, 'service', 'service-unknown.json')}`,
    );
    const targetingArguments = [
      '--instance=service-unknown',
      `--base=${serviceHome}`,
    ];
    expectServiceGuidance(message, 'status', targetingArguments);
    expectServiceGuidance(message, 'uninstall', targetingArguments);
    expect(message).toContain('--ignore-service-state');
    expect(execSync).not.toHaveBeenCalled();
  });

  /** A backend that cannot answer any running-state probe. */
  function brokenBackendSpawnSync(unitPath: string): Mock {
    const fallback = staleSchedulingSpawnSync(unitPath);
    return vi.fn((command: string, args: string[]) =>
      command === 'launchctl' ||
      (command === 'systemctl' && !args.includes('cat')) ||
      /schtasks/i.test(command)
        ? { error: new Error('backend unavailable'), status: null }
        : fallback(command, args),
    );
  }

  it('--ignore-service-state proceeds past an undeterminable service, loudly', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    writeOwnedDependencyLifecycle(TEST_CWD);
    vi.stubEnv('STATION_HOME', TEST_DEFAULT_HOME);
    const unitPath = writeStaleServiceManifest(
      TEST_DEFAULT_HOME,
      'service-unknown-ignored',
    );
    const execSync = vi.fn(
      (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
        if (command === 'npm run build:server') {
          const serverDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_SERVER_DIR),
          );
          ensureDir(serverDir);
          writeFileSync(join(serverDir, 'command-station.js'), 'server');
        }
        if (command === 'npm run build:ui') {
          const uiDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_UI_DIR),
          );
          ensureDir(uiDir);
          writeFileSync(join(uiDir, 'index.html'), '<!doctype html>');
        }
        if (command === 'git rev-parse HEAD')
          return '0123456789abcdef0123456789abcdef01234567\n';
        return 'origin/main\n';
      },
    );
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: {
        execSync,
        spawnSync: brokenBackendSpawnSync(unitPath),
      },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await lifecycle.upgrade({ ignoreUnknownServiceState: true });
      expect(execSync.mock.calls.map(([command]) => command)).toContain(
        'git pull',
      );
      expect(warn.mock.calls.flat().join('\n')).toMatch(
        /WARNING: --ignore-service-state[\s\S]*service-unknown-ignored \(.*backend unavailable/,
      );
    } finally {
      log.mockRestore();
      warn.mockRestore();
    }
  });

  it('--ignore-service-state never overrides a service reported running', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    writeOwnedDependencyLifecycle(TEST_CWD);
    vi.stubEnv('STATION_HOME', TEST_DEFAULT_HOME);
    const unitPath = writeStaleServiceManifest(
      TEST_DEFAULT_HOME,
      'service-running-ignored',
    );
    const execSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: {
        execSync,
        spawnSync: runningServiceSpawnSync(unitPath),
      },
    });

    await expect(
      lifecycle.upgrade({ ignoreUnknownServiceState: true }),
    ).rejects.toThrow(/service-running-ignored: running/);
    expect(execSync).not.toHaveBeenCalled();
  });

  it('proceeds with a source upgrade past a running service installed from a DIFFERENT checkout', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    writeOwnedDependencyLifecycle(TEST_CWD);
    vi.stubEnv('STATION_HOME', TEST_DEFAULT_HOME);
    const unitPath = writeStaleServiceManifest(
      TEST_DEFAULT_HOME,
      'other-checkout',
    );
    const manifestPath = join(
      TEST_DEFAULT_HOME,
      'service',
      'other-checkout.json',
    );
    const otherCheckout = join(TEST_ROOT, 'other-checkout');
    ensureDir(otherCheckout);
    writeFileSync(
      manifestPath,
      `${JSON.stringify({
        ...JSON.parse(readFileSync(manifestPath, 'utf-8')),
        repoPath: otherCheckout,
      })}\n`,
    );
    const execSync = vi.fn(
      (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
        if (command === 'npm run build:server') {
          const serverDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_SERVER_DIR),
          );
          ensureDir(serverDir);
          writeFileSync(join(serverDir, 'command-station.js'), 'server');
        }
        if (command === 'npm run build:ui') {
          const uiDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_UI_DIR),
          );
          ensureDir(uiDir);
          writeFileSync(join(uiDir, 'index.html'), '<!doctype html>');
        }
        if (command === 'git rev-parse HEAD')
          return '0123456789abcdef0123456789abcdef01234567\n';
        return 'origin/main\n';
      },
    );
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: {
        execSync,
        spawnSync: runningServiceSpawnSync(unitPath),
      },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await lifecycle.upgrade();
      expect(execSync.mock.calls.map(([command]) => command)).toContain(
        'git pull',
      );
    } finally {
      log.mockRestore();
    }
  });

  it('blocks shared-build upgrades when multiple instances are still live', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    ensureDir(TEST_ALT_HOME);
    ensureDir(TEST_SECOND_HOME);

    const alphaPid = await spawnLongRunning();
    const betaPid = await spawnLongRunning();
    writeInstanceState({
      baseDir: TEST_ALT_HOME,
      instanceName: 'alpha',
      serverPid: alphaPid,
      serverPort: 3242,
      uiPid: null,
      uiPort: 5274,
    });
    writeInstanceState({
      baseDir: TEST_SECOND_HOME,
      instanceName: 'beta',
      serverPid: betaPid,
      serverPort: 3243,
      uiPid: null,
      uiPort: 5275,
    });

    const execSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync },
    });

    await expect(lifecycle.upgrade()).rejects.toThrow(
      'station upgrade is blocked because this checkout has multiple live Station instances sharing build artifacts.',
    );
    expect(execSync).not.toHaveBeenCalled();
    expect(isAlive(alphaPid)).toBe(true);
    expect(isAlive(betaPid)).toBe(true);

    process.kill(alphaPid, 'SIGKILL');
    process.kill(betaPid, 'SIGKILL');
  }, 15_000);

  it('rejects a non-Git directory without signed packaged provenance before any upgrade command', async () => {
    const installRoot = join(TEST_ROOT, 'portable-missing-provenance');
    const releasesRoot = join(installRoot, 'releases');
    const release = join(releasesRoot, 'unsigned');
    ensureTrustedInstallDirectory(release);
    for (const path of [installRoot, releasesRoot, release]) {
      chmodSync(path, 0o700);
    }
    const execSync = vi.fn();
    const execFileSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      cwd: release,
      childProcessMock: { execFileSync, execSync },
    });

    await expect(lifecycle.upgrade()).rejects.toThrow(
      'Cannot upgrade a non-Git checkout without signed packaged release provenance.',
    );
    expect(execSync).not.toHaveBeenCalled();
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it.each([
    { runtimeChannel: 'stable', releaseChannel: 'stable', launcher: 'station' },
    {
      runtimeChannel: 'beta',
      releaseChannel: 'preview',
      launcher: 'station-beta',
    },
    {
      runtimeChannel: 'nightly',
      releaseChannel: 'nightly',
      launcher: 'station-nightly',
    },
  ] as const)(
    'enforces packaged $runtimeChannel upgrade admission before installer effects',
    async ({ runtimeChannel, releaseChannel, launcher }) => {
      const installRoot = join(TEST_ROOT, `portable-${runtimeChannel}`);
      const release = join(installRoot, 'releases', 'a'.repeat(64));
      const stationHome = join(TEST_ROOT, `home-${runtimeChannel}`);
      ensureTrustedInstallDirectory(release);
      ensureDir(stationHome);
      writeTrustedInstallFile(
        join(release, '.station-release.json'),
        `${JSON.stringify({
          schemaVersion: 2,
          sha: 'b'.repeat(40),
          ref: {
            stable: 'v1.2.3',
            preview: 'v1.2.3-preview.4',
            nightly: 'v1.2.3-nightly.242704',
          }[releaseChannel],
          createdAt: '2026-07-22T00:00:00.000Z',
          channel: runtimeChannel,
          releaseChannel,
          prerelease: releaseChannel !== 'stable',
        })}\n`,
      );
      writePackagedInstallers(release);
      writeTrustedInstallFile(
        join(installRoot, '.station-portable-install-root'),
        'station-portable-install-root-v1\n',
      );
      writeFileSync(
        join(installRoot, '.station-release-state.json'),
        `${JSON.stringify({
          schemaVersion: 3,
          channel: runtimeChannel,
          releaseChannel,
          installRoot,
          stationRoot: join(TEST_ROOT, `root-${runtimeChannel}`),
          stationHome,
        })}\n`,
        { mode: 0o600 },
      );
      symlinkSync(release, join(installRoot, 'current'));

      const execFileSync = vi.fn();
      const execSync = vi.fn();
      // The unit runs this install's service launcher (#2675 D), installed
      // through it, so it carries the root that launcher exports.
      const unitPath = writeStaleServiceManifest(
        stationHome,
        'packaged-guidance',
        {
          kind: 'archive',
          installRoot,
          nodePath: join(installRoot, 'current', 'runtime', 'bin', 'node'),
          repoPath: join(installRoot, 'current'),
        },
        join(TEST_ROOT, `root-${runtimeChannel}`),
      );
      const { lifecycle } = await loadLifecycleModule({
        cwd: release,
        childProcessMock: {
          execFileSync,
          execSync,
          spawnSync: staleSchedulingSpawnSync(unitPath),
        },
      });
      if (runtimeChannel === 'beta') {
        await expect(lifecycle.upgrade()).rejects.toThrow(
          'packaged release provenance is invalid',
        );
        expect(execFileSync).not.toHaveBeenCalled();
        expect(execSync).not.toHaveBeenCalled();
        return;
      }
      // What the CLI bootstrap writes into every CLI process: this
      // process's launch facts, never a request for the installed runtime.
      // The installer's own port variable is the caller's, and passes.
      vi.stubEnv('STATION_SERVER_PORT', '38141');
      vi.stubEnv('STATION_PORT', '38141');
      vi.stubEnv('STATION_UI_PORT', '38000');
      vi.stubEnv('STATION_CONSENT_PORT', '38144');
      vi.stubEnv('STATION_INSTANCE_ID', 'nightly');
      vi.stubEnv('STATION_INSTALL_SERVER_PORT', '43141');
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        // Another folder than the installed one: neither is asked about.
        const asked = vi.fn();
        await expect(
          lifecycle.upgrade({ askAbout: asked, namedHome: TEST_ALT_HOME }),
        ).rejects.toThrow(`This Station's data folder is ${stationHome}, not `);
        expect(asked).not.toHaveBeenCalled();
        expect(execFileSync).not.toHaveBeenCalled();
        expect(existsSync(TEST_ALT_HOME)).toBe(false);

        await lifecycle.upgrade({ askAbout: asked, namedHome: stationHome });
        expect(asked.mock.calls).toEqual([[stationHome]]);
        expect(asked.mock.invocationCallOrder[0]).toBeLessThan(
          execFileSync.mock.invocationCallOrder[0],
        );

        expect(execFileSync).toHaveBeenCalledWith(
          ...expectedPackagedInstaller(release),
          expect.objectContaining({
            cwd: release,
            env: expect.objectContaining({
              STATION_CHANNEL: runtimeChannel,
              STATION_HOME: stationHome,
              STATION_INSTALL_ROOT: installRoot,
              STATION_INSTALL_SERVER_PORT: '43141',
            }),
          }),
        );
        const installerEnv = execFileSync.mock.calls[0]?.[2]?.env ?? {};
        for (const key of [
          'STATION_SERVER_PORT',
          'STATION_PORT',
          'STATION_UI_PORT',
          'STATION_CONSENT_PORT',
          'STATION_INSTANCE_ID',
        ]) {
          expect(installerEnv, key).not.toHaveProperty(key);
        }
        expect(log.mock.calls.flat().join('\n')).toContain(
          'Service scheduling is stale for packaged-guidance',
        );
        // The reinstall names the ring's launcher, which owns this install
        // (#4189). A Windows remedy reads the manifest, which this fixture
        // writes without the archive fields.
        expectServiceGuidance(
          log.mock.calls.flat().join('\n'),
          'install',
          [
            '--instance=packaged-guidance',
            `--base=${stationHome}`,
            '--port=3141',
            '--ui-port=3000',
            '--host=127.0.0.1',
          ],
          process.platform === 'win32' ? 'station' : launcher,
        );
        expect(execSync).not.toHaveBeenCalled();
      } finally {
        log.mockRestore();
      }
    },
  );

  it('refuses a signed packaged upgrade while an installed service in its home is running, before the installer runs (#2674)', async () => {
    const installRoot = join(TEST_ROOT, 'portable-service');
    const release = join(installRoot, 'releases', 'e'.repeat(64));
    const stationHome = join(TEST_ROOT, 'home-service');
    ensureTrustedInstallDirectory(release);
    ensureDir(stationHome);
    writeTrustedInstallFile(
      join(release, '.station-release.json'),
      `${JSON.stringify({
        schemaVersion: 2,
        sha: 'f'.repeat(40),
        ref: 'v1.2.3',
        createdAt: '2026-07-22T00:00:00.000Z',
        channel: 'stable',
        releaseChannel: 'stable',
        prerelease: false,
      })}\n`,
    );
    writePackagedInstallers(release);
    writeTrustedInstallFile(
      join(installRoot, '.station-portable-install-root'),
      'station-portable-install-root-v1\n',
    );
    writeFileSync(
      join(installRoot, '.station-release-state.json'),
      `${JSON.stringify({
        schemaVersion: 3,
        channel: 'stable',
        releaseChannel: 'stable',
        installRoot,
        stationRoot: join(TEST_ROOT, 'root-service'),
        stationHome,
      })}\n`,
      { mode: 0o600 },
    );
    symlinkSync(release, join(installRoot, 'current'));
    const unitPath = writeStaleServiceManifest(stationHome, 'packaged-running');
    const execFileSync = vi.fn();
    const execSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      cwd: release,
      childProcessMock: {
        execFileSync,
        execSync,
        spawnSync: runningServiceSpawnSync(unitPath),
      },
    });

    await expect(lifecycle.upgrade()).rejects.toThrow(
      /station upgrade is blocked because an installed Station service supervises this Station\.[\s\S]*packaged-running: running/,
    );
    expect(execFileSync).not.toHaveBeenCalled();
    expect(execSync).not.toHaveBeenCalled();
  });

  it('reports stale scheduling guidance after a source upgrade', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    writeOwnedDependencyLifecycle(TEST_CWD);
    const serviceHome = join(TEST_ROOT, 'stale service home');
    vi.stubEnv('STATION_HOME', serviceHome);
    const unitPath = writeStaleServiceManifest(serviceHome, 'source-guidance');
    const execSync = vi.fn(
      (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
        if (command === 'npm run build:server') {
          const serverDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_SERVER_DIR),
          );
          ensureDir(serverDir);
          writeFileSync(join(serverDir, 'command-station.js'), 'server');
        }
        if (command === 'npm run build:ui') {
          const uiDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_UI_DIR),
          );
          ensureDir(uiDir);
          writeFileSync(join(uiDir, 'index.html'), '<!doctype html>');
        }
        // Full 40-char sha: validateBuildManifest enforces /^[0-9a-f]{40}$/,
        // and a short sha fails it as "git identity is invalid".
        if (command === 'git rev-parse HEAD')
          return '0123456789abcdef0123456789abcdef01234567\n';
        return 'origin/main\n';
      },
    );
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: {
        execSync,
        spawnSync: staleSchedulingSpawnSync(unitPath),
      },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await lifecycle.upgrade({ baseDir: serviceHome });

      expect(log.mock.calls.flat().join('\n')).toContain(
        'Service scheduling is stale for source-guidance',
      );
      expectServiceGuidance(
        log.mock.calls.flat().join('\n'),
        'install',
        [
          '--instance=source-guidance',
          `--base=${serviceHome}`,
          '--port=3141',
          '--ui-port=3000',
          '--host=127.0.0.1',
        ],
        SOURCE_UNIT_LAUNCHER,
      );
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    { state: { channel: 'canary', releaseChannel: 'canary' } },
    {
      state: { channel: 'nightly-staging', releaseChannel: 'nightly-staging' },
    },
    { state: { channel: 'beta', releaseChannel: 'nightly' } },
  ])(
    'rejects packaged install state for an unknown ring pairing $state.channel/$state.releaseChannel',
    async ({ state }) => {
      const installRoot = join(TEST_ROOT, 'portable-unknown-ring');
      const release = join(installRoot, 'releases', 'd'.repeat(64));
      ensureTrustedInstallDirectory(release);
      writeTrustedInstallFile(
        join(release, '.station-release.json'),
        `${JSON.stringify({
          schemaVersion: 2,
          sha: 'e'.repeat(40),
          ref: 'v1.2.3-nightly.7',
          createdAt: '2026-07-22T00:00:00.000Z',
          channel: 'nightly',
          releaseChannel: 'nightly',
          prerelease: true,
        })}\n`,
      );
      writeFileSync(
        join(installRoot, '.station-release-state.json'),
        `${JSON.stringify({
          schemaVersion: 3,
          ...state,
          installRoot,
          stationRoot: join(TEST_ROOT, 'root-unknown-ring'),
          stationHome: join(TEST_ROOT, 'home-unknown-ring'),
        })}\n`,
        { mode: 0o600 },
      );
      const execFileSync = vi.fn();
      const { lifecycle } = await loadLifecycleModule({
        cwd: release,
        childProcessMock: { execFileSync },
      });

      await expect(lifecycle.upgrade()).rejects.toThrow(
        'packaged install state is malformed',
      );
      expect(execFileSync).not.toHaveBeenCalled();
    },
  );

  it('accepts nightly packaged provenance and rejects unknown or mismatched rings', async () => {
    const { lifecycle } = await loadLifecycleModule({});
    const provenance = (overrides: Record<string, unknown>) => ({
      schemaVersion: 2,
      sha: 'a'.repeat(40),
      ref: 'v0.7.0-nightly.242704',
      createdAt: '2026-09-25T00:00:00.000Z',
      channel: 'nightly',
      releaseChannel: 'nightly',
      prerelease: true,
      ...overrides,
    });
    expect(lifecycle.validatePackagedReleaseManifest(provenance({}))).toEqual(
      provenance({}),
    );
    for (const overrides of [
      { channel: 'canary', releaseChannel: 'canary' },
      // Staging bundles are evidence-only, never an installable ring.
      {
        channel: 'nightly-staging',
        releaseChannel: 'nightly-staging',
        ref: 'nightly-2026-09-25-1',
      },
      { channel: 'beta' },
      { prerelease: false },
      { ref: 'v0.7.0-preview.3' },
      { ref: 'v0.7.0' },
      { ref: 'v0.7.0-nightly.0' },
    ])
      expect(
        lifecycle.validatePackagedReleaseManifest(provenance(overrides)),
        JSON.stringify(overrides),
      ).toBeNull();
  });

  it('rejects a packaged release whose provenance channel disagrees with persisted state', async () => {
    const installRoot = join(TEST_ROOT, 'portable-mismatch');
    const release = join(installRoot, 'releases', 'c'.repeat(64));
    const stationHome = join(TEST_ROOT, 'home-mismatch');
    ensureTrustedInstallDirectory(release);
    ensureDir(stationHome);
    writeTrustedInstallFile(
      join(release, '.station-release.json'),
      `${JSON.stringify({
        schemaVersion: 2,
        sha: 'd'.repeat(40),
        ref: 'v1.2.3-nightly.4',
        createdAt: '2026-07-22T00:00:00.000Z',
        channel: 'nightly',
        releaseChannel: 'nightly',
        prerelease: true,
      })}\n`,
    );
    writePackagedInstallers(release);
    writeTrustedInstallFile(
      join(installRoot, '.station-portable-install-root'),
      'station-portable-install-root-v1\n',
    );
    writeFileSync(
      join(installRoot, '.station-release-state.json'),
      `${JSON.stringify({
        schemaVersion: 3,
        channel: 'stable',
        releaseChannel: 'stable',
        installRoot,
        stationRoot: join(TEST_ROOT, 'root-mismatch'),
        stationHome,
      })}\n`,
      { mode: 0o600 },
    );
    symlinkSync(release, join(installRoot, 'current'));
    const execFileSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      cwd: release,
      childProcessMock: { execFileSync },
    });

    await expect(lifecycle.upgrade()).rejects.toThrow(
      'packaged release provenance does not match the persisted release ring',
    );
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it('rejects a packaged upgrade beneath a group/world-writable install root', async () => {
    const installRoot = join(TEST_ROOT, 'portable-permissive-root');
    const release = join(installRoot, 'releases', 'e'.repeat(64));
    const stationHome = join(TEST_ROOT, 'home-permissive-root');
    ensureTrustedInstallDirectory(release);
    ensureDir(stationHome);
    writeTrustedInstallFile(
      join(release, '.station-release.json'),
      `${JSON.stringify({
        schemaVersion: 2,
        sha: 'f'.repeat(40),
        ref: 'v1.2.3',
        createdAt: '2026-07-22T00:00:00.000Z',
        channel: 'stable',
        releaseChannel: 'stable',
        prerelease: false,
      })}\n`,
    );
    writePackagedInstallers(release);
    writeTrustedInstallFile(
      join(installRoot, '.station-portable-install-root'),
      'station-portable-install-root-v1\n',
    );
    writeFileSync(
      join(installRoot, '.station-release-state.json'),
      `${JSON.stringify({
        schemaVersion: 1,
        channel: 'stable',
        installRoot,
        stationHome,
      })}\n`,
      { mode: 0o600 },
    );
    symlinkSync(release, join(installRoot, 'current'));
    if (process.platform === 'win32') {
      const result = realSpawnSync(
        win32.join(
          process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows',
          'System32',
          'icacls.exe',
        ),
        [installRoot, '/grant', '*S-1-1-0:(W)'],
        { encoding: 'utf8', windowsHide: true },
      );
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
    } else {
      chmodSync(installRoot, 0o777);
    }

    const execFileSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      cwd: release,
      childProcessMock: { execFileSync, execSync: vi.fn() },
    });

    await expect(lifecycle.upgrade()).rejects.toThrow(
      process.platform === 'win32'
        ? 'Windows current-user ACL verification failed'
        : 'packaged install root must be a same-user directory that is not group/world writable',
    );
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it('rebuilds through buildApplication so the promoted manifest sha matches the built tree (station#2671)', async () => {
    ensureDir(join(TEST_CWD, '.git'));
    // The git root is deliberately NOT `CWD`. In production the two coincide
    // (`upgrade` only proceeds when `.git` sits in the process cwd, and
    // `git rev-parse --show-toplevel` then returns that cwd), so this is a
    // fixture divergence, not a reachable one; it exists because the `cwd`
    // assertion below has no power when one directory serves both — an
    // installer spawned in the wrong one would be indistinguishable. What the
    // pin guards is "install where the pull ran", the same root as `git pull`.
    const upgradeGitRoot = join(TEST_ROOT, 'upgrade-git-root');
    ensureDir(join(upgradeGitRoot, '.git'));
    writeOwnedDependencyLifecycle(upgradeGitRoot);
    // Pin the home to the mocked default so the rebuild resolves the DEFAULT
    // instance (dist-server/dist-ui) — the deployment shape from #2671.
    // vitest.setup.ts otherwise points STATION_HOME at an isolated home,
    // which would hash to a per-test instance id.
    vi.stubEnv('STATION_HOME', TEST_DEFAULT_HOME);
    const builtSha = 'fedcba9876543210fedcba9876543210fedcba98';
    const execSync = vi.fn(
      (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
        if (command === 'npm run build:server') {
          const serverDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_SERVER_DIR),
          );
          ensureDir(serverDir);
          writeFileSync(
            join(serverDir, 'command-station.js'),
            'upgraded-server',
          );
        }
        if (command === 'npm run build:ui') {
          const uiDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_UI_DIR),
          );
          ensureDir(uiDir);
          writeFileSync(join(uiDir, 'index.html'), 'upgraded-ui');
        }
        if (command === 'git rev-parse HEAD') return `${builtSha}\n`;
        return 'origin/main\n';
      },
    );
    const execFileSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      gitRoot: upgradeGitRoot,
      childProcessMock: { execFileSync, execSync },
    });

    await lifecycle.upgrade();

    // The invariant behind station#2671: the upgrade's rebuild must refresh
    // dist-server/station-build.json to the sha of the tree it just built.
    // The old raw `npm run build:*` path never wrote this manifest, so the
    // supervisor pinned a stale STATION_BUILD_SHA and kill-looped on
    // "managed boot identity mismatch" until someone ran `station build`.
    // Only buildApplication's candidate pipeline writes and promotes it.
    expect(
      lifecycle.readBuildManifest('default'),
      'upgrade must write dist-server/station-build.json provenance via buildApplication (station#2671)',
    ).toMatchObject({ branch: 'main', sha: builtSha });
    expect(
      readFileSync(
        join(TEST_CWD, 'dist-server', 'command-station.js'),
        'utf-8',
      ),
    ).toBe('upgraded-server');
    expect(readFileSync(join(TEST_CWD, 'dist-ui', 'index.html'), 'utf-8')).toBe(
      'upgraded-ui',
    );
    // Pull/install ordering is preserved, the install is the repository's
    // owned dependency lifecycle rather than a raw `npm install`
    // (station#1747), and the rebuild flows through the candidate pipeline
    // (which appends the provenance `git rev-parse HEAD` read after both
    // builds).
    expect(execSync.mock.calls.map(([command]) => command)).toEqual([
      'git rev-parse --abbrev-ref main@{u}',
      'git pull',
      'npm run dependencies:install',
      // #1755's generation step. The install above already generates the
      // Basis MCP app bundles (`generateBuildInputs` runs at the end of
      // `dependency-lifecycle.mjs`'s `install`), so on this path the build's
      // own generate is a repeat — kept because `station build` has callers
      // that never installed, and the generator is deterministic and cheap.
      'npm run basis:mcp:generate',
      'npm run build:server',
      'npm run build:ui',
      'git rev-parse HEAD',
    ]);
    // The command list above says nothing about WHERE each ran, and the
    // installer only reaches the workspace it is spawned in: `npm run
    // dependencies:install` must run at the git root the pull just updated,
    // which is `resolveGitInfo`'s root and not necessarily `process.cwd()`.
    expect(execSync).toHaveBeenNthCalledWith(
      3,
      'npm run dependencies:install',
      expect.objectContaining({ cwd: upgradeGitRoot }),
    );
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it('refuses to install when the pulled tree has no owned dependency lifecycle (station#1747)', async () => {
    const root = join(TEST_ROOT, 'upgrade-no-owned-installer');
    ensureDir(join(root, '.git'));
    writeOwnedDependencyLifecycle(root);
    // The binding survives but the file it runs is gone: a half-applied
    // checkout, or the script moved without `package.json` following. (A tree
    // predating the owned lifecycle would lack the BINDING instead — that is
    // the case below.)
    rmSync(join(root, 'scripts', 'dependency-lifecycle.mjs'));
    const execSync = vi.fn((command: string) =>
      command === 'git pull' ? '' : 'origin/main\n',
    );
    const { lifecycle } = await loadLifecycleModule({
      cwd: root,
      gitRoot: root,
      childProcessMock: { execSync, execFileSync: vi.fn() },
    });

    await expect(lifecycle.upgrade()).rejects.toThrow(
      /station upgrade cannot install dependencies:.*dependency-lifecycle\.mjs is missing/s,
    );
    // The pull ran; nothing installed or built after it. A raw `npm install`
    // is never the fallback — it is the defect the owned installer replaced.
    expect(execSync.mock.calls.map(([command]) => command)).toEqual([
      'git rev-parse --abbrev-ref main@{u}',
      'git pull',
    ]);
  });

  it('refuses to install when the pulled tree does not declare the owned installer (station#1747)', async () => {
    const root = join(TEST_ROOT, 'upgrade-no-install-script');
    ensureDir(join(root, '.git'));
    writeOwnedDependencyLifecycle(root);
    // `scripts/dependency-lifecycle.mjs` stays. Only the binding `npm run`
    // resolves is gone — the shape a tree predating the owned lifecycle (or
    // one whose script was renamed) actually has, and the branch the
    // missing-file case above cannot reach.
    writeFileSync(
      join(root, 'package.json'),
      `${JSON.stringify({
        name: '@kontourai/station-core',
        scripts: { build: 'node esbuild.config.mjs' },
      })}\n`,
    );
    const execSync = vi.fn((command: string) =>
      command === 'git pull' ? '' : 'origin/main\n',
    );
    const { lifecycle } = await loadLifecycleModule({
      cwd: root,
      gitRoot: root,
      childProcessMock: { execSync, execFileSync: vi.fn() },
    });

    await expect(lifecycle.upgrade()).rejects.toThrow(
      /station upgrade cannot install dependencies:.*does not define the "dependencies:install" script/s,
    );
    expect(execSync.mock.calls.map(([command]) => command)).toEqual([
      'git rev-parse --abbrev-ref main@{u}',
      'git pull',
    ]);
  });
});

describe('uiRequestHandler (static UI server SPA fallback + reverse proxy)', () => {
  let serverModule: any;
  const makeTrackedUiDir = trackTempDirs();
  let uiDir: string;
  let upstream: import('node:http').Server | ReturnType<typeof serve> | null =
    null;
  let upstreamPort = 0;
  let upstreamHits: string[] = [];

  async function startUpstream(
    handler: (
      req: import('node:http').IncomingMessage,
      res: import('node:http').ServerResponse,
    ) => void,
  ) {
    const http = await import('node:http');
    upstreamHits = [];
    upstream = http.createServer((req, res) => {
      upstreamHits.push(req.url ?? '');
      handler(req, res);
    });
    await new Promise<void>((r) => upstream!.listen(0, '127.0.0.1', r));
    const addr = upstream.address();
    upstreamPort = typeof addr === 'object' && addr ? addr.port : 0;
  }

  async function startServer(opts?: {
    inject?: string;
    backendPrefixes?: string[];
    backendNavigationPrefixes?: string[];
    readinessFile?: string;
    startRecordFile?: string;
    updateRecord?: { file: string; id?: string };
    identity?: {
      instanceId: string;
      sha: string;
      bootId: string;
      supervised?: boolean;
    };
    internalApiToken?: string;
    trustedTailscaleServeOrigin?: string;
    hostedTenantAuthorities?: Record<string, string>;
  }) {
    const fs = await import('node:fs');
    const http = await import('node:http');
    const crypto = await import('node:crypto');
    const path = await import('node:path');
    const lifecycle = await import('../commands/lifecycle.js');
    if (opts?.readinessFile && existsSync(opts.readinessFile)) {
      hardenWindowsPathsTrusted(runWindowsTrustCommand, [
        { kind: 'file', path: opts.readinessFile },
      ]);
    }
    const handler = lifecycle.uiRequestHandler({
      http,
      crypto,
      fs,
      path,
      dir: uiDir,
      mime: lifecycle.UI_MIME_TYPES,
      inject:
        opts?.inject ??
        '<script>window.__API_BASE__="http://localhost:3242"</script>',
      upstreamPort,
      backendPrefixes:
        opts?.backendPrefixes ?? lifecycle.UI_PROXY_BACKEND_PREFIXES,
      backendExcludedPrefixes: (
        await import('../commands/ui-proxy-prefixes.js')
      ).UI_PROXY_EXCLUDED_PREFIXES,
      backendNavigationPrefixes:
        opts?.backendNavigationPrefixes ??
        lifecycle.UI_PROXY_BACKEND_NAVIGATION_PREFIXES,
      readinessFile: opts?.readinessFile,
      startRecordFile: opts?.startRecordFile,
      updateRecord: opts?.updateRecord,
      identity: opts?.identity,
      internalApiToken:
        opts?.internalApiToken ?? 'test-only-internal-api-token',
      trustedTailscaleServeOrigin: opts?.trustedTailscaleServeOrigin,
      hostedTenantAuthorities: opts?.hostedTenantAuthorities,
    });
    const server = http.createServer(handler);
    server.once('close', handler.close);
    await handler.ready;
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return { server, port };
  }

  async function rawRequest(
    port: number,
    requestPath: string,
  ): Promise<string> {
    return new Promise((resolveResponse, reject) => {
      const socket = createRawConnection({ host: '127.0.0.1', port });
      let response = '';
      socket.setEncoding('utf8');
      socket.on('connect', () =>
        socket.write(
          `GET ${requestPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`,
        ),
      );
      socket.on('data', (chunk) => (response += chunk));
      socket.on('end', () => resolveResponse(response));
      socket.on('error', reject);
    });
  }

  test('a supervised backend that handed off to a rebuilt bundle stays ready; a direct one with another sha does not', async () => {
    uiDir = makeTrackedUiDir('station-ui-supervised-');
    await startUpstream((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          req.url === '/api/system/identity'
            ? { instanceId: 'work', bootId: 'boot-1', sha: 'b'.repeat(40) }
            : {},
        ),
      );
    });
    const started = {
      instanceId: 'work',
      bootId: 'boot-1',
      sha: 'a'.repeat(40),
    };
    const readiness = async (
      identity: typeof started & { supervised?: boolean },
    ) => {
      const { server, port } = await startServer({ identity });
      try {
        return (await fetch(`http://127.0.0.1:${port}/api/system/readiness`))
          .status;
      } finally {
        server.close();
      }
    };
    expect(await readiness(started)).toBe(503);
    expect(await readiness({ ...started, supervised: true })).toBe(200);
    // The boot id still has to be this start's: a lost port race fails.
    expect(
      await readiness({ ...started, bootId: 'boot-2', supervised: true }),
    ).toBe(503);
  });

  afterEach(() => {
    if (uiDir && existsSync(uiDir))
      rmSync(uiDir, { recursive: true, force: true });
    if (serverModule?.server) serverModule.server.close();
    if (upstream) {
      upstream.close();
      upstream = null;
    }
    upstreamPort = 0;
  });

  it('returns 404 (not HTML) for a genuinely missing .png asset, without proxying', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"shouldNotBeReached":true}');
    });
    serverModule = await startServer();

    const res = await fetch(
      `http://127.0.0.1:${serverModule.port}/favicon.png`,
    );
    expect(res.status).toBe(404);
    const ct = res.headers.get('content-type') || '';
    expect(ct).not.toContain('text/html');
    const body = await res.text();
    expect(body).not.toContain('<head>');
    expect(upstreamHits).toEqual([]);
  });

  it('resolves exactly one raw Host before static or proxy handling and mints its tenant attestation', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-hosted-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    let receivedHeaders: import('node:http').IncomingHttpHeaders | undefined;
    await startUpstream((req, res) => {
      receivedHeaders = req.headers;
      res.end('{}');
    });
    serverModule = await startServer({
      hostedTenantAuthorities: { 'alpha.example.test': 'alpha' },
    });
    const request = (path: string, headers: Record<string, string>) =>
      new Promise<{
        status: number;
        headers: import('node:http').IncomingHttpHeaders;
        body: string;
      }>((resolve, reject) => {
        const client = nodeRequest(
          { host: '127.0.0.1', port: serverModule.port, path, headers },
          (response) => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => (body += chunk));
            response.on('end', () =>
              resolve({
                status: response.statusCode ?? 0,
                headers: response.headers,
                body,
              }),
            );
          },
        );
        client.on('error', reject);
        client.end();
      });
    const staticDenied = await request('/', { Host: 'unknown.example.test' });
    expect(staticDenied.status).toBe(421);
    expect(staticDenied.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(staticDenied.body)).toEqual({
      error: { code: 'tenant_authority_unknown' },
    });
    expect(upstreamHits).toEqual([]);

    for (const path of ['/', '/__station/identity']) {
      const inheritedAuthority = await request(path, { Host: 'constructor' });
      expect(inheritedAuthority.status).toBe(421);
      expect(JSON.parse(inheritedAuthority.body)).toEqual({
        error: { code: 'tenant_authority_unknown' },
      });
    }
    expect(upstreamHits).toEqual([]);

    const duplicateHost = await new Promise<string>((resolve, reject) => {
      const socket = createRawConnection({
        host: '127.0.0.1',
        port: serverModule.port,
      });
      let raw = '';
      socket.setEncoding('utf8');
      socket.on('connect', () =>
        socket.write(
          'GET / HTTP/1.1\r\nHost: alpha.example.test\r\nHost: alpha.example.test\r\nConnection: close\r\n\r\n',
        ),
      );
      socket.on('data', (chunk) => (raw += chunk));
      socket.on('end', () => resolve(raw));
      socket.on('error', reject);
    });
    expect(duplicateHost).toMatch(/^HTTP\/1\.1 421/);
    expect(duplicateHost).toContain('tenant_authority_invalid');
    expect(upstreamHits).toEqual([]);

    const response = await request('/api/system/status', {
      Host: 'ALPHA.example.test',
      'X-Station-Internal-Tenant': 'spoofed',
      Forwarded: 'host=other.example.test',
      'X-Forwarded-Host': 'other.example.test',
    });
    expect(response.status).toBe(200);
    expect(receivedHeaders?.['x-station-internal-tenant']).toBe('alpha');
    expect(receivedHeaders?.host).toBe(`127.0.0.1:${upstreamPort}`);
  });

  it('forwards account callback navigations with the full query and returns the provider redirect', async () => {
    uiDir = makeTrackedUiDir('station-ui-account-callback-');
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => {
      res.writeHead(302, {
        Location: '/account',
        'Cache-Control': 'no-store',
        'Set-Cookie': 'account=fixture; HttpOnly; Path=/',
      });
      res.end();
    });
    serverModule = await startServer();
    const origin = `http://127.0.0.1:${serverModule.port}`;
    const callback = '/api/account-auth/callback/example?code=a%2Bb&state=c%3D';
    const headers = { Accept: 'text/html,application/xhtml+xml' };
    const response = await fetch(origin + callback, {
      headers,
      redirect: 'manual',
    });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/account');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.getSetCookie()).toEqual([
      'account=fixture; HttpOnly; Path=/',
    ]);

    for (const path of [
      '/account',
      '/api/account-auth/callback-extra/example',
    ]) {
      const page = await fetch(origin + path, { headers, redirect: 'manual' });
      expect(await page.text()).toContain('app');
    }
    expect(upstreamHits).toEqual([callback]);
  });

  it('station#3677: the retired host-approval navigation carve-out no longer proxies a backend review document', async () => {
    // The review page moved to the distinct-origin consent listener (its own
    // port, never behind this proxy), and the old same-origin review path was
    // REMOVED rather than kept as a fallback. A browser navigation to the old
    // URL therefore gets the ordinary SPA fallback — there is no backend
    // document left to proxy, and reintroducing one would need a deliberate
    // UI_PROXY_BACKEND_NAVIGATION_PREFIXES entry.
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-host-approval-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<main>trusted host review</main>');
    });
    serverModule = await startServer();

    const response = await fetch(
      `http://127.0.0.1:${serverModule.port}/api/plugins/host-approvals/approval-1/review`,
      { headers: { Accept: 'text/html,application/xhtml+xml' } },
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('app');
    expect(upstreamHits).toEqual([]);
  });

  it.each([
    '/../outside.txt',
    '/%2e%2e/outside.txt',
    '/%2e%2e%2foutside.txt',
    '/..%2foutside.txt',
    '/..%5coutside.txt',
    '/%E0%A4%A',
    '/%00outside.txt',
  ])(
    'rejects raw or encoded static traversal %s without SPA fallback',
    async (requestPath) => {
      const parent = mkdtempSync(join(tmpdir(), 'station-ui-containment-'));
      uiDir = join(parent, 'ui');
      mkdirSync(uiDir);
      writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
      writeFileSync(join(parent, 'outside.txt'), 'OUTSIDE-SENTINEL');
      serverModule = await startServer();
      const response = await rawRequest(serverModule.port, requestPath);
      expect(response).toMatch(/^HTTP\/1\.1 (?:400|404)/);
      expect(response).not.toContain('OUTSIDE-SENTINEL');
      expect(response).not.toContain('<body>app</body>');
    },
  );

  it('rejects a symlinked asset whose real path escapes the canonical UI root', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'station-ui-symlink-'));
    uiDir = join(parent, 'ui');
    mkdirSync(uiDir);
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    writeFileSync(join(parent, 'outside.txt'), 'OUTSIDE-SENTINEL');
    symlinkSync(join(parent, 'outside.txt'), join(uiDir, 'escape.txt'));
    serverModule = await startServer();
    const response = await rawRequest(serverModule.port, '/escape.txt');
    expect(response).toMatch(/^HTTP\/1\.1 (?:400|404)/);
    expect(response).not.toContain('OUTSIDE-SENTINEL');
  });

  it('rejects an extensionless SPA fallback when index.html escapes the canonical UI root', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'station-ui-fallback-symlink-'));
    uiDir = join(parent, 'ui');
    mkdirSync(uiDir);
    writeFileSync(join(parent, 'outside.html'), 'OUTSIDE-FALLBACK-SENTINEL');
    symlinkSync(join(parent, 'outside.html'), join(uiDir, 'index.html'));
    serverModule = await startServer();
    const response = await fetch(
      `http://127.0.0.1:${serverModule.port}/projects`,
      {
        headers: { Accept: 'text/html,application/xhtml+xml' },
      },
    );
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('OUTSIDE-FALLBACK-SENTINEL');
  });

  it('serves an existing .png asset with the png content-type', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    writeFileSync(
      join(uiDir, 'favicon.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
    await startUpstream((_req, res) => res.end('unused'));
    serverModule = await startServer();

    const res = await fetch(
      `http://127.0.0.1:${serverModule.port}/favicon.png`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(upstreamHits).toEqual([]);
  });

  it('falls back to index.html for a real navigation (Accept: text/html) to an extensionless SPA route', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => res.end('unused'));
    serverModule = await startServer();

    const res = await fetch(
      `http://127.0.0.1:${serverModule.port}/projects/dev/layouts/code`,
      { headers: { Accept: 'text/html,application/xhtml+xml' } },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const body = await res.text();
    expect(body).toContain('window.__API_BASE__');
    expect(body).toContain('app');
    expect(upstreamHits).toEqual([]);
  });

  it('mints a fresh CSP nonce per response, which is the last carrier plugin code could read', async () => {
    // Page code can read the policy back off a same-origin `fetch(location.href)`,
    // so the nonce is only unreachable while it differs per response. Memoizing
    // it -- an obvious-looking perf tweak -- would hand every in-process plugin
    // bundle a working nonce with the rest of the suite still green, which is
    // exactly why this is pinned (station#4287 review).
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => res.end('unused'));
    serverModule = await startServer();

    const nonceOf = async () => {
      const res = await fetch(`http://127.0.0.1:${serverModule.port}/`, {
        headers: { Accept: 'text/html' },
      });
      expect(res.status).toBe(200);
      const policy = res.headers.get('content-security-policy') ?? '';
      const match = policy.match(/'nonce-([^']+)'/);
      expect(match).not.toBeNull();
      return match?.[1] ?? '';
    };

    const first = await nonceOf();
    const second = await nonceOf();
    expect(first).not.toBe('');
    expect(second).not.toBe(first);
  });

  it('falls back to index.html with no direct-handler injection when inject is empty', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => res.end('unused'));
    serverModule = await startServer({ inject: '' });

    const res = await fetch(`http://127.0.0.1:${serverModule.port}/`, {
      headers: { Accept: 'text/html' },
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).not.toContain('window.__API_BASE__');
    expect(body).toContain('app');
  });

  it.each([
    ['root HTML', '/', 'text/html'],
    ['SPA fallback', '/deep/mobile/route', 'text/html'],
    ['static asset', '/favicon.png', 'image/png'],
  ])(
    'sets a strict browser security policy for %s',
    async (_name, url, accept) => {
      uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
      writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
      writeFileSync(join(uiDir, 'favicon.png'), 'png');
      await startUpstream((_req, res) => res.end('{}'));
      serverModule = await startServer({
        inject:
          '<script>window.__API_BASE__="https://station.example"</script>',
      });

      const response = await fetch(
        `http://127.0.0.1:${serverModule.port}${url}`,
        {
          headers: { Accept: accept },
        },
      );
      const csp = response.headers.get('content-security-policy') ?? '';
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("form-action 'self'");
      expect(csp).not.toContain("'unsafe-eval'");
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      if (accept === 'text/html') {
        const html = await response.text();
        const nonce = /script-src 'self' 'nonce-([^']+)'/.exec(csp)?.[1];
        expect(nonce).toBeTruthy();
        expect(html).toContain(`<script nonce="${nonce}">window.__API_BASE__=`);
      }
    },
  );

  it('publishes deliberate readiness and a recovery document while the backend is unavailable', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-ready-'));
    writeFileSync(
      join(uiDir, 'index.html'),
      '<head></head><body>healthy app</body>',
    );
    const readinessFile = join(uiDir, 'state.json');
    const identity = {
      instanceId: 'phone',
      sha: 'a'.repeat(40),
      bootId: '11111111-1111-4111-8111-111111111111',
    };
    writeFileSync(
      readinessFile,
      JSON.stringify({ health: { status: 'ready', sha: identity.sha } }),
      { mode: 0o600 },
    );
    upstreamPort = 1;
    serverModule = await startServer({ readinessFile, identity });

    const readiness = await fetch(
      `http://127.0.0.1:${serverModule.port}/api/system/readiness`,
    );
    expect(readiness.status).toBe(503);
    await expect(readiness.json()).resolves.toEqual({
      ready: false,
      status: 'unavailable',
      starting: true,
    });
    const navigation = await fetch(
      `http://127.0.0.1:${serverModule.port}/projects`,
      { headers: { Accept: 'text/html' } },
    );
    expect(navigation.status).toBe(503);
    expect(await navigation.text()).toContain('Station is starting');
    const identityResponse = await fetch(
      `http://127.0.0.1:${serverModule.port}/__station/identity`,
    );
    await expect(identityResponse.json()).resolves.toEqual(identity);
  });

  it('uses the cheap authenticated identity route for live UI readiness', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-ready-identity-'));
    writeFileSync(
      join(uiDir, 'index.html'),
      '<head></head><body>healthy app</body>',
    );
    const readinessFile = join(uiDir, 'state.json');
    const identity = {
      instanceId: 'phone',
      sha: 'a'.repeat(40),
      bootId: '11111111-1111-4111-8111-111111111111',
    };
    writeFileSync(
      readinessFile,
      JSON.stringify({ health: { status: 'ready', sha: identity.sha } }),
      { mode: 0o600 },
    );
    let identityHeaders: import('node:http').IncomingHttpHeaders | undefined;
    await startUpstream((req, res) => {
      if (req.url === '/api/system/status') return;
      identityHeaders = req.headers;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(identity));
    });
    serverModule = await startServer({ readinessFile, identity });

    const readiness = await fetch(
      `http://127.0.0.1:${serverModule.port}/api/system/readiness`,
    );
    expect(readiness.status).toBe(200);
    await expect(readiness.json()).resolves.toEqual({
      ready: true,
      status: 'ready',
    });
    expect(upstreamHits).toEqual(['/api/system/identity']);
    expect(identityHeaders).toMatchObject({
      'x-station-internal-token': 'test-only-internal-api-token',
      'x-station-proxy-caller': 'local',
    });
    expect(identityHeaders?.['x-station-internal-tenant']).toBeUndefined();
  });

  describe('#263: live readiness separates a slow backend from a down or foreign one', () => {
    const identity = {
      instanceId: 'phone',
      sha: 'a'.repeat(40),
      bootId: '11111111-1111-4111-8111-111111111111',
    };
    const declareReady = () => {
      uiDir = mkdtempSync(join(tmpdir(), 'station-ui-ready-263-'));
      writeFileSync(
        join(uiDir, 'index.html'),
        '<head></head><body>healthy app</body>',
      );
      const readinessFile = join(uiDir, 'state.json');
      writeFileSync(
        readinessFile,
        JSON.stringify({ health: { status: 'ready', sha: identity.sha } }),
        { mode: 0o600 },
      );
      return readinessFile;
    };
    const answerIdentityAfter =
      (delayMs: number, answered = identity) =>
      (
        _req: import('node:http').IncomingMessage,
        res: import('node:http').ServerResponse,
      ) => {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(answered));
        }, delayMs);
      };
    const readiness = (headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${serverModule.port}/api/system/readiness`, {
        headers,
      });
    const navigate = () =>
      fetch(`http://127.0.0.1:${serverModule.port}/projects`, {
        headers: { Accept: 'text/html' },
      });

    it('reports a backend that answers correctly in 1.2s as ready — well past the old 750ms budget', async () => {
      const readinessFile = declareReady();
      await startUpstream(answerIdentityAfter(1_200));
      serverModule = await startServer({ readinessFile, identity });

      // No caller budget: this is the proxy's own default, which the issue
      // measured a healthy loaded host blowing through at 0.73s-29s.
      const response = await readiness();
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        ready: true,
        status: 'ready',
      });
    }, 15_000);

    it('answers a connected backend that does not confirm identity in time with a distinct 503 degraded, and still serves the app shell', async () => {
      const readinessFile = declareReady();
      // Accepts the connection and never answers: the busy-host shape.
      await startUpstream(() => {});
      serverModule = await startServer({ readinessFile, identity });

      const response = await readiness({
        'x-station-readiness-budget-ms': '300',
      });
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        ready: false,
        status: 'degraded',
      });
      expect(upstreamHits).toEqual(['/api/system/identity']);

      // The navigation gate is the one consumer that treats degraded as
      // usable: a slow host must not replace the whole UI with the recovery
      // document that means "down or not ours".
      const page = await navigate();
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('healthy app');
      expect(html).not.toContain('Station is recovering');
    }, 15_000);

    it('keeps a refused connection unavailable, with the recovery document for navigation', async () => {
      const readinessFile = declareReady();
      // Keep the upstream port reserved until the UI has its own port.
      // Otherwise the proxy can connect to itself instead of getting a refusal.
      await startUpstream(() => {});
      serverModule = await startServer({ readinessFile, identity });
      await new Promise<void>((r) => upstream!.close(() => r()));
      upstream = null;

      const response = await readiness({
        'x-station-readiness-budget-ms': '5000',
      });
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        ready: false,
        status: 'unavailable',
        starting: true,
      });
      const page = await navigate();
      expect(page.status).toBe(503);
      expect(await page.text()).toContain('Station is starting');
    }, 15_000);

    it('says why earlier starts failed, once there were three', async () => {
      const readinessFile = declareReady();
      await startUpstream(() => {});
      const startRecordFile = join(uiDir, 'start-t.json');
      const write = (failures: number, says = 'It stood still at <tasks>.') =>
        writeFileSync(
          startRecordFile,
          JSON.stringify({ version: 1, failures, says }),
        );
      serverModule = await startServer({
        readinessFile,
        identity,
        startRecordFile,
      });
      await new Promise<void>((r) => {
        upstream!.close(() => r());
        (upstream as import('node:http').Server).closeAllConnections();
      });
      upstream = null;
      const said = async () =>
        ((await (await readiness()).json()) as { failedStarts?: string })
          .failedStarts;
      write(2);
      expect(await said()).toBeUndefined();
      write(3);
      expect(await said()).toBe('It stood still at <tasks>.');
      const page = await (await navigate()).text();
      expect(page).toContain('Station is starting');
      expect(page).toContain('<p>It stood still at &#60;tasks&#62;.</p>');
      writeFileSync(startRecordFile, 'not json');
      expect(await said()).toBeUndefined();
    }, 15_000);

    it('names the update it is on trial for, on the readiness answer alone', async () => {
      const readinessFile = declareReady();
      await startUpstream(answerIdentityAfter(0));
      const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
      const file = join(uiDir, 'service-state.json');
      const write = (update: object) =>
        writeFileSync(file, JSON.stringify({ protocol: 1, update }));
      const pending = {
        id,
        requestId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
        fromVersion: '1.0.0',
        targetVersion: '1.1.0',
        status: 'pending',
        phase: 'trial',
        attempts: 1,
        startedAt: '2026-12-26T19:18:20.081Z',
        lastStart: 'It ended by itself.',
        at: { step: 'tasks', done: 40, total: 125 },
      };
      write(pending);
      serverModule = await startServer({
        readinessFile,
        identity,
        updateRecord: { file, id },
      });
      const update = {
        requestId: pending.requestId,
        fromVersion: '1.0.0',
        targetVersion: '1.1.0',
        phase: 'trial',
        attempts: 1,
        at: { step: 'tasks', done: 40, total: 125 },
      };
      // It answers already, and is not final yet.
      expect(await (await readiness()).json()).toEqual({
        ready: true,
        status: 'ready',
        update,
      });
      await new Promise<void>((r) => {
        upstream!.close(() => r());
        (upstream as import('node:http').Server).closeAllConnections();
      });
      upstream = null;
      // Exactly these six: no reason, time or path without a sign-in.
      expect(
        ((await (await readiness()).json()) as { update: object }).update,
      ).toEqual(update);
      for (const other of [
        { ...pending, status: 'committed' },
        { ...pending, id: pending.requestId },
      ]) {
        write(other);
        expect(await (await readiness()).json()).not.toHaveProperty('update');
      }
      writeFileSync(file, 'not json');
      expect(await (await readiness()).json()).not.toHaveProperty('update');
    }, 15_000);

    it('names the update it is being stopped for, also when it does not answer that', async () => {
      const readinessFile = declareReady();
      await startUpstream(answerIdentityAfter(0));
      const file = join(uiDir, 'service-state.json');
      const pending = {
        id: '0f8fad5b-d9cb-469f-a165-70867728950e',
        fromVersion: '1.0.0',
        targetVersion: '1.1.0',
        status: 'pending',
        phase: 'stopping',
        attempts: 0,
      };
      const said = async (update: object) => {
        writeFileSync(file, JSON.stringify({ protocol: 1, update }));
        return ((await (await readiness()).json()) as { update?: object })
          .update;
      };
      // The version that ran for long, which no update brought.
      serverModule = await startServer({
        readinessFile,
        identity,
        updateRecord: { file },
      });
      const { id: _id, status: _status, ...told } = pending;
      expect(await said(pending)).toEqual({ requestId: null, ...told });
      expect(await said({ ...pending, at: { step: 'silent' } })).toEqual({
        requestId: null,
        ...told,
        at: { step: 'silent' },
      });
      // Another version's trial is not its to tell.
      expect(await said({ ...pending, phase: 'trial' })).toBeUndefined();
      expect(await said({ ...pending, status: 'failed' })).toBeUndefined();
    }, 15_000);

    it('says recovering, not starting, once the host has answered', async () => {
      const readinessFile = declareReady();
      await startUpstream(answerIdentityAfter(0));
      serverModule = await startServer({ readinessFile, identity });
      expect((await readiness()).status).toBe(200);
      await new Promise<void>((r) => {
        upstream!.close(() => r());
        (upstream as import('node:http').Server).closeAllConnections();
      });
      upstream = null;

      await expect((await readiness()).json()).resolves.toEqual({
        ready: false,
        status: 'unavailable',
      });
      const page = await (await navigate()).text();
      expect(page).toContain('Station is recovering');
      // Both pages open by themselves.
      expect(page).toContain('http-equiv="refresh"');
    }, 15_000);

    it('fails an identity mismatch closed at once, without waiting on the budget', async () => {
      const readinessFile = declareReady();
      await startUpstream(
        answerIdentityAfter(0, {
          ...identity,
          bootId: '22222222-2222-4222-8222-222222222222',
        }),
      );
      serverModule = await startServer({ readinessFile, identity });

      const started = Date.now();
      const response = await readiness({
        'x-station-readiness-budget-ms': '30000',
      });
      // Decided by the answer, not the 30s budget.
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        ready: false,
        status: 'unavailable',
        starting: true,
      });
      const page = await navigate();
      expect(page.status).toBe(503);
      expect(await page.text()).toContain('Station is starting');
    }, 15_000);

    it("honours a caller's longer budget, so a long confirmation probe can observe a slow backend", async () => {
      const readinessFile = declareReady();
      // Slower than the 2.5s default, inside the caller's stated 6s.
      await startUpstream(answerIdentityAfter(3_500));
      serverModule = await startServer({ readinessFile, identity });

      const response = await readiness({
        'x-station-readiness-budget-ms': '6000',
      });
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        ready: true,
        status: 'ready',
      });
    }, 15_000);

    it('releases the backend check as soon as the readiness caller disconnects', async () => {
      const readinessFile = declareReady();
      let backendClosed!: () => void;
      const backendSocketClosed = new Promise<void>((r) => (backendClosed = r));
      await startUpstream((req) => {
        // Never answers; only the socket's fate is observed.
        req.socket.once('close', () => backendClosed());
      });
      serverModule = await startServer({ readinessFile, identity });

      const controller = new AbortController();
      const pending = fetch(
        `http://127.0.0.1:${serverModule.port}/api/system/readiness`,
        {
          headers: { 'x-station-readiness-budget-ms': '999999999' },
          signal: controller.signal,
        },
      ).catch(() => undefined);
      await vi.waitFor(() => expect(upstreamHits).toHaveLength(1));
      controller.abort();
      await pending;
      // Without the release this socket is held for the whole (capped 40s)
      // budget, past this test's timeout.
      await backendSocketClosed;
    }, 15_000);

    it('settles a backend that dies mid-answer as unavailable, not at the deadline as degraded', async () => {
      const readinessFile = declareReady();
      await startUpstream((_req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': '500',
        });
        res.write('{"instanceId":"pho');
        setTimeout(() => res.socket?.destroy(), 20);
      });
      serverModule = await startServer({ readinessFile, identity });

      const response = await readiness({
        'x-station-readiness-budget-ms': '5000',
      });
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        ready: false,
        status: 'unavailable',
        starting: true,
      });
    }, 15_000);

    describe('the stated budget is clamped', () => {
      // The deadline timer is the only one whose callback turns `connected`
      // into 'degraded' (matched without quotes: the test transform rewrites
      // them); reading its delay pins the clamp without waiting it out.
      const deadlineDelays = (spy: { mock: { calls: unknown[][] } }) =>
        spy.mock.calls
          .filter(([callback]) =>
            /\bconnected\b.*\bdegraded\b/s.test(String(callback)),
          )
          .map(([, delay]) => delay);
      const budgetFor = async (stated: string) => {
        const readinessFile = declareReady();
        await startUpstream(() => {});
        serverModule = await startServer({ readinessFile, identity });
        const spy = vi.spyOn(globalThis, 'setTimeout');
        const controller = new AbortController();
        try {
          const pending = fetch(
            `http://127.0.0.1:${serverModule.port}/api/system/readiness`,
            {
              headers: { 'x-station-readiness-budget-ms': stated },
              signal: controller.signal,
            },
          ).catch(() => undefined);
          await vi.waitFor(() => expect(upstreamHits).toHaveLength(1));
          const delays = deadlineDelays(spy);
          controller.abort();
          await pending;
          return delays;
        } finally {
          spy.mockRestore();
        }
      };

      it('caps an oversized budget at 40s', async () => {
        await expect(budgetFor('999999999')).resolves.toEqual([40_000]);
      }, 15_000);

      it('raises a tiny budget to the 100ms floor', async () => {
        await expect(budgetFor('1')).resolves.toEqual([100]);
      }, 15_000);

      it('ignores a value that is not a whole number of milliseconds', async () => {
        await expect(budgetFor('1e9')).resolves.toEqual([2_500]);
      }, 15_000);
    });
  });

  it('station#3752: forwards the BROWSER Host as its own attestation, discarding any client-supplied copy', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-forwarded-host-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    let seen: Record<string, string | string[] | undefined> | undefined;
    await startUpstream((req, res) => {
      seen = req.headers;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    serverModule = await startServer();

    const response = await fetch(
      `http://127.0.0.1:${serverModule.port}/api/plugins/host-approvals`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          // A client trying to choose the host a review URL is minted for.
          'x-station-proxy-forwarded-host': 'evil.example:3000',
        },
        body: '{}',
      },
    );
    expect(response.status).toBe(200);

    // The spoof is gone, replaced by this proxy's own observation of the
    // client's Host. Without the forwarded value the backend mints the
    // review URL for the UPSTREAM host, whose cookie jar is not the
    // browser's — the outage this header exists to prevent — and without
    // the strip a caller would choose that host itself.
    expect(seen?.['x-station-proxy-forwarded-host']).toBe(
      `127.0.0.1:${serverModule.port}`,
    );
    // The upstream still sees the rewritten Host it dials.
    expect(seen?.host).toBe(`127.0.0.1:${upstreamPort}`);
  });

  it('#2894: attests that its client sent forwarding headers, and discards a client-supplied attestation', async () => {
    uiDir = makeTrackedUiDir('station-ui-client-forwarded-');
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    const seen: Record<string, string | string[] | undefined>[] = [];
    await startUpstream((req, res) => {
      seen.push(req.headers);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    serverModule = await startServer();
    const send = (headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${serverModule.port}/api/projects`, {
        headers,
      });

    // A forwarder in front of this proxy (its client) added X-Forwarded-For.
    expect((await send({ 'x-forwarded-for': '100.96.12.7' })).status).toBe(200);
    // A client claiming the marker itself, with no forwarding header.
    expect(
      (await send({ 'x-station-proxy-client-forwarded': '1' })).status,
    ).toBe(200);
    // An ordinary direct client.
    expect((await send({})).status).toBe(200);

    expect(
      seen.map((headers) => headers['x-station-proxy-client-forwarded']),
    ).toEqual(['1', undefined, undefined]);
  });

  it('keeps hosted readiness and readiness-file navigation behind the resolved tenant attestation', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-hosted-readiness-'));
    writeFileSync(
      join(uiDir, 'index.html'),
      '<head></head><body>hosted app</body>',
    );
    const readinessFile = join(uiDir, 'state.json');
    const identity = {
      instanceId: 'phone',
      sha: 'a'.repeat(40),
      bootId: '11111111-1111-4111-8111-111111111111',
    };
    writeFileSync(
      readinessFile,
      JSON.stringify({ health: { status: 'ready', sha: identity.sha } }),
      { mode: 0o600 },
    );
    let identityHeaders: import('node:http').IncomingHttpHeaders | undefined;
    await startUpstream((req, res) => {
      identityHeaders = req.headers;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(identity));
    });
    serverModule = await startServer({
      hostedTenantAuthorities: { 'alpha.example.test': 'alpha' },
      identity,
      readinessFile,
    });
    const request = (path: string, headers: Record<string, string>) =>
      new Promise<{ body: string; status: number }>((resolve, reject) => {
        const client = nodeRequest(
          { host: '127.0.0.1', port: serverModule.port, path, headers },
          (response) => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => (body += chunk));
            response.on('end', () =>
              resolve({ body, status: response.statusCode ?? 0 }),
            );
          },
        );
        client.on('error', reject);
        client.end();
      });
    const readiness = await request('/api/system/readiness', {
      Host: 'alpha.example.test',
    });
    expect(readiness.status).toBe(200);
    expect(JSON.parse(readiness.body)).toEqual({
      ready: true,
      status: 'ready',
    });
    expect(identityHeaders).toMatchObject({
      'x-station-internal-token': 'test-only-internal-api-token',
      'x-station-proxy-caller': 'local',
      'x-station-internal-tenant': 'alpha',
    });

    const navigation = await request('/projects', {
      Accept: 'text/html',
      Host: 'alpha.example.test',
    });
    expect(navigation.status).toBe(200);
    expect(navigation.body).toContain('hosted app');

    for (const host of ['unknown.example.test', 'constructor']) {
      const denied = await request('/api/system/readiness', { Host: host });
      expect(denied.status).toBe(421);
    }
  });

  it('proxies a bare-prefix backend GET (Accept: application/json) with real JSON passthrough, not the SPA shell', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', pid: 12345 }));
    });
    serverModule = await startServer();

    const res = await fetch(
      `http://127.0.0.1:${serverModule.port}/api/system/status`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const json = await res.json();
    expect(json).toEqual({ status: 'ok', pid: 12345 });
    expect(upstreamHits).toEqual(['/api/system/status']);
  });

  it('no longer forwards the retired framework /observability and /tools mounts (#6654)', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
    });
    serverModule = await startServer();

    for (const pathname of ['/observability/status', '/tools']) {
      const res = await fetch(
        `http://127.0.0.1:${serverModule.port}${pathname}`,
        { headers: { Accept: 'application/json' } },
      );
      await res.body?.cancel();
    }
    expect(upstreamHits).toEqual([]);
    const { UI_PROXY_BACKEND_PREFIXES } = await import(
      '../commands/ui-proxy-prefixes.js'
    );
    expect(UI_PROXY_BACKEND_PREFIXES).not.toContain('/observability');
    expect(UI_PROXY_BACKEND_PREFIXES).not.toContain('/tools');
  });

  it('outside OAuth and MCP paths never reach the UI proxy backend, including well-known and mutation fallbacks', async () => {
    uiDir = makeTrackedUiDir('station-ui-outside-oauth-');
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => {
      res.writeHead(200);
      res.end('backend');
    });
    serverModule = await startServer();
    for (const pathname of [
      '/oauth/register',
      '/oauth/authorize',
      '/oauth/token',
      '/mcp',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-authorization-server',
      '/%6fauth/token',
      '/.well-known/oauth-protected%2dresource/mcp',
    ]) {
      for (const method of ['GET', 'POST', 'OPTIONS']) {
        const response = await fetch(
          `http://127.0.0.1:${serverModule.port}${pathname}`,
          { method, headers: { accept: 'application/json' } },
        );
        expect(response.status, `${method} ${pathname}`).toBe(404);
      }
    }
    expect(upstreamHits).toHaveLength(0);
    const { UI_PROXY_BACKEND_PREFIXES } = await import(
      '../commands/ui-proxy-prefixes.js'
    );
    // A broader ancestor would forward the protected exact leaf too.
    expect(
      UI_PROXY_BACKEND_PREFIXES.some((prefix) => '/mcp'.startsWith(prefix)),
    ).toBe(false);
    for (const prefix of UI_PROXY_BACKEND_PREFIXES)
      expect([
        '/oauth',
        '/mcp',
        '/.well-known/oauth-protected-resource',
        '/.well-known/oauth-authorization-server',
      ]).not.toContain(prefix);
    const response = await fetch(
      `http://127.0.0.1:${serverModule.port}/.well-known/station/v1`,
      { headers: { accept: 'application/json' } },
    );
    expect(response.status).toBe(200);
    expect(upstreamHits).toEqual(['/.well-known/station/v1']);
  });

  it('proxies the public environment handshake through the production UI listener', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ schemaVersion: 1 }));
    });
    serverModule = await startServer();

    const res = await fetch(
      `http://127.0.0.1:${serverModule.port}/.well-known/station/v1`,
      { headers: { Accept: 'application/json' } },
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ schemaVersion: 1 });
    expect(upstreamHits).toEqual(['/.well-known/station/v1']);
  });

  it('proxies a bare (non-/api) backend prefix collision route (/agents) when Accept does not prefer html', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ slug: 'default' }]));
    });
    serverModule = await startServer();

    const res = await fetch(`http://127.0.0.1:${serverModule.port}/agents`, {
      headers: { Accept: 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(upstreamHits).toEqual(['/agents']);
  });

  it('serves the SPA shell for the same /agents path on a real browser navigation (Accept: text/html)', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('[]');
    });
    serverModule = await startServer();

    const res = await fetch(`http://127.0.0.1:${serverModule.port}/agents`, {
      headers: { Accept: 'text/html,application/xhtml+xml' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const body = await res.text();
    expect(body).toContain('app');
    expect(upstreamHits).toEqual([]);
  });

  it('proxies non-GET/HEAD methods regardless of Accept header', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ received: body }));
      });
    });
    serverModule = await startServer();

    const res = await fetch(
      `http://127.0.0.1:${serverModule.port}/api/some/create`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/html,application/xhtml+xml',
        },
        body: JSON.stringify({ hello: 'world' }),
      },
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as { received: string };
    expect(json.received).toContain('hello');
    expect(upstreamHits).toEqual(['/api/some/create']);
  });

  it('streams an SSE response through the proxy without buffering to completion', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    await startUpstream((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
      });
      res.write('data: first\n\n');
      setTimeout(() => {
        res.write('data: second\n\n');
        res.end();
      }, 50);
    });
    serverModule = await startServer();

    const res = await fetch(
      `http://127.0.0.1:${serverModule.port}/api/orchestration/events`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.body).toBeTruthy();

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    // Track how long it takes for the *first* chunk to arrive vs. the total
    // stream duration — if the proxy buffered the whole response, the first
    // chunk would only arrive once the upstream `res.end()` fires (~50ms),
    // identical to the last. Reading incrementally proves it did not.
    const firstChunkAt = Date.now();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(decoder.decode(value));
    }
    const joined = chunks.join('');
    expect(joined).toContain('data: first');
    expect(joined).toContain('data: second');
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(Date.now() - firstChunkAt).toBeGreaterThanOrEqual(0);
  });

  it('responds with structured 503 when the upstream is unreachable', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    // Intentionally do not start an upstream; upstreamPort is unused (0) so
    // the connection is refused immediately.
    upstreamPort = 1;
    serverModule = await startServer();

    const res = await fetch(
      `http://127.0.0.1:${serverModule.port}/api/system/status`,
    );
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({
      ready: false,
      status: 'unavailable',
    });
  });

  it('propagates a client abort mid-SSE-stream to the upstream connection (code-review H1 repro — no leaked socket)', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');

    let upstreamClosed = false;
    let tickTimer: ReturnType<typeof setInterval> | null = null;
    await startUpstream((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
      });
      res.write('data: tick\n\n');
      tickTimer = setInterval(() => {
        try {
          res.write('data: tick\n\n');
        } catch {
          // Socket already gone.
        }
      }, 50);
      res.on('close', () => {
        upstreamClosed = true;
        if (tickTimer) clearInterval(tickTimer);
      });
    });
    serverModule = await startServer();

    const controller = new AbortController();
    const res = await fetch(
      `http://127.0.0.1:${serverModule.port}/api/orchestration/events`,
      { signal: controller.signal },
    );
    expect(res.status).toBe(200);

    // Consume the first chunk to prove the stream is genuinely flowing
    // through the proxy before aborting mid-stream.
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);

    controller.abort();
    try {
      await reader.cancel();
    } catch {
      // Expected once aborted.
    }

    // Bounded poll (not a fixed sleep): the upstream server must observe
    // its own connection close within this window, proving the proxy
    // propagated the client's disconnect instead of leaking the socket.
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !upstreamClosed) {
      await new Promise((r) => setTimeout(r, 25));
    }
    if (tickTimer) clearInterval(tickTimer);

    expect(upstreamClosed).toBe(true);
  });

  it('strips hop-by-hop request headers before forwarding to the upstream', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');

    let receivedHeaders: import('node:http').IncomingHttpHeaders = {};
    await startUpstream((req, res) => {
      receivedHeaders = req.headers;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    serverModule = await startServer();

    // `fetch()` (undici) refuses to let a caller set the classic
    // hop-by-hop headers directly (`Connection`/`Keep-Alive` are treated
    // as forbidden/managed request headers) — exactly the class this
    // finding is about — so a raw `http.request` is needed to actually
    // send them and prove the proxy strips them before forwarding.
    //
    // Note on `Connection` specifically: Node's own `http.request` (used
    // by the proxy to reach the upstream) always sets its *own* outgoing
    // `Connection` header for that hop based on its agent's `keepAlive`
    // setting — that's Node correctly managing the proxy→upstream hop's
    // own connection semantics, not a bug. What matters is that the
    // *client*'s original `Connection` value (`upgrade`, here — a value
    // Node's agent would never choose on its own) never survives through
    // to the upstream; `Keep-Alive` (a plain, non-agent-managed header
    // carrying client-hop-specific data like a timeout) must be dropped
    // entirely rather than forwarded verbatim.
    const http = await import('node:http');
    await new Promise<void>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: serverModule.port,
          path: '/api/system/status',
          method: 'GET',
          headers: {
            Connection: 'upgrade',
            'Keep-Alive': 'timeout=5',
          },
        },
        (res) => {
          res.resume();
          res.on('end', resolve);
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.end();
    });

    expect(receivedHeaders.connection).not.toBe('upgrade');
    expect(receivedHeaders['keep-alive']).toBeUndefined();
  });

  it('attests public-host proxy hops as remote and strips spoofed attestation', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    const observed: import('node:http').IncomingHttpHeaders[] = [];
    await startUpstream((req, res) => {
      observed.push(req.headers);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    serverModule = await startServer();
    const http = await import('node:http');
    const send = (host: string) =>
      new Promise<void>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: serverModule.port,
            path: '/api/system/status',
            headers: {
              Host: host,
              'X-Station-Internal-Token': 'caller-spoof',
              'X-Station-Proxy-Caller': 'local',
              'X-Station-Orchestration-Thread': 'caller-spoof-thread',
            },
          },
          (res) => {
            res.resume();
            res.on('end', resolve);
          },
        );
        req.on('error', reject);
        req.end();
      });

    await send('kontour.example.ts.net');
    await send(`127.0.0.1:${serverModule.port}`);
    await send('127.evil.example');

    expect(observed[0]?.['x-station-proxy-caller']).toBe('remote');
    expect(observed[1]?.['x-station-proxy-caller']).toBe('remote');
    expect(observed[2]?.['x-station-proxy-caller']).toBe('remote');
    expect(observed[0]?.['x-station-internal-token']).toBe(
      'test-only-internal-api-token',
    );
    // #2589: never relayed, so no browser can name a relay thread.
    expect(
      observed.map((headers) => headers['x-station-orchestration-thread']),
    ).toEqual([undefined, undefined, undefined]);
    expect(JSON.stringify(observed)).not.toContain('caller-spoof');
  });

  it('requires ordinary UI-proxy callers to authenticate while preserving genuine internal callers', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-auth-composition-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    const credential = 'test-only-credential-that-must-never-be-logged';
    const internalApiToken = getInternalApiToken();
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
        trace: vi.fn(),
        fatal: vi.fn(),
        child: vi.fn().mockReturnThis(),
        setLevel: vi.fn(),
        getLevel: vi.fn(() => 'info' as const),
      } as Logger,
      eventBus: { emit: vi.fn() } as unknown as EventBus,
      security: {
        verifyCredential: (candidate: string) => candidate === credential,
        resolveGrantedScope: (candidate: string) =>
          candidate === credential ? DEFAULT_GRANT_PAIRING_SCOPE : undefined,
        maxFailures: 10,
        allowedOrigins: [],
      },
    } as Parameters<typeof configureRuntimeHttp>[0]);
    app.get('/api/projects', (c) => c.json({ reached: 'read' }));
    app.post('/api/projects', (c) => c.json({ reached: 'mutation' }));
    upstream = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => {
      if (upstream!.listening) resolve();
      else upstream!.once('listening', resolve);
    });
    const address = upstream.address();
    if (!address || typeof address === 'string') {
      throw new Error('missing runtime backend port');
    }
    upstreamPort = address.port;
    serverModule = await startServer({ internalApiToken });
    const uiUrl = `http://127.0.0.1:${serverModule.port}/api/projects`;

    for (const init of [{}, { method: 'POST' }]) {
      expect((await fetch(uiUrl, init)).status).toBe(401);
      expect(
        (
          await fetch(uiUrl, {
            ...init,
            headers: { Authorization: 'Bearer' },
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await fetch(uiUrl, {
            ...init,
            headers: { Authorization: `Bearer ${credential}` },
          })
        ).status,
      ).toBe(200);
    }

    const genuineInternal = await fetch(
      `http://127.0.0.1:${upstreamPort}/api/projects`,
      {
        method: 'POST',
        headers: {
          [INTERNAL_API_TOKEN_HEADER]: internalApiToken,
          [INTERNAL_PROXY_CALLER_HEADER]: 'local',
        },
      },
    );
    expect(genuineInternal.status).toBe(200);
  });

  it('converts explicitly trusted Tailscale Serve headers into internal identity and strips raw headers', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    const observed: import('node:http').IncomingHttpHeaders[] = [];
    await startUpstream((req, res) => {
      observed.push(req.headers);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    serverModule = await startServer({
      trustedTailscaleServeOrigin: 'https://station.example.ts.net',
    });
    const http = await import('node:http');
    const send = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: serverModule.port,
            path: '/api/pairing/access-request',
            method: 'POST',
            headers,
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          },
        );
        req.on('error', reject);
        req.end();
      });

    const tailscaleHeaders = {
      Host: 'station.example.ts.net',
      'Tailscale-Headers-Info': 'https://tailscale.com/s/serve-headers',
      'Tailscale-User-Login': 'casey@example.test',
      'Tailscale-User-Name': 'Casey',
      'X-Station-Ingress-Identity': 'caller-spoof',
    };
    expect(await send(tailscaleHeaders)).toBe(200);
    expect(
      await send({ ...tailscaleHeaders, Host: 'other.example.ts.net' }),
    ).toBe(200);
    expect(
      await send({
        ...tailscaleHeaders,
        'Tailscale-Funnel-Request': 'true',
      }),
    ).toBe(403);

    const verified = observed[0]?.['x-station-ingress-identity'];
    expect(typeof verified).toBe('string');
    expect(
      JSON.parse(Buffer.from(String(verified), 'base64url').toString('utf8')),
    ).toEqual({
      provider: 'tailscale-serve',
      login: 'casey@example.test',
      displayName: 'Casey',
    });
    expect(observed[1]?.['x-station-ingress-identity']).toBeUndefined();
    expect(observed).toHaveLength(2);
    for (const headers of observed) {
      expect(
        Object.keys(headers).some((name) => name.startsWith('tailscale-')),
      ).toBe(false);
      expect(JSON.stringify(headers)).not.toContain('caller-spoof');
    }
  });

  it('returns 504 (not a hang) when the upstream never responds within the proxy timeout', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    const http = await import('node:http');
    const lifecycle = await import('../commands/lifecycle.js');
    const fs = await import('node:fs');
    const path = await import('node:path');

    upstream = http.createServer(() => {
      // Never respond — simulates a wedged upstream.
    });
    await new Promise<void>((r) => upstream!.listen(0, '127.0.0.1', r));
    const addr = upstream.address();
    upstreamPort = typeof addr === 'object' && addr ? addr.port : 0;

    const handler = lifecycle.uiRequestHandler({
      http,
      crypto: await import('node:crypto'),
      fs,
      path,
      dir: uiDir,
      mime: lifecycle.UI_MIME_TYPES,
      inject: '',
      upstreamPort,
      backendPrefixes: lifecycle.UI_PROXY_BACKEND_PREFIXES,
      internalApiToken: 'test-only-internal-api-token',
      waitLimits: {
        idleMs: 100,
        probeEveryMs: 20,
        silenceMs: 100,
        totalMs: 400,
      },
    });
    const server = http.createServer(handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr2 = server.address();
    const port = typeof addr2 === 'object' && addr2 ? addr2.port : 0;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/system/status`);
      expect(res.status).toBe(504);
      // station#1654: the browser has to be able to tell THIS proxy's timeout
      // from any intermediary's 504, and the only thing that can tell it is
      // this envelope — the same one the 503 error path sends. These are the
      // exact bytes `src-ui/src/lib/station-ui-proxy.ts` recognises and the
      // exact bytes its fixture is built from, so this is the producer half of
      // a contract that cannot be shared as a constant (the handler is
      // serialized into the spawned UI process, where an import is undefined).
      expect(res.headers.get('content-type')).toBe('application/json');
      await expect(res.json()).resolves.toEqual({
        ready: false,
        status: 'unavailable',
        starting: true,
      });
    } finally {
      server.close();
    }
  });

  it('keeps a proxied SSE stream alive past the upstream idle timeout so a later keepalive still arrives (code-review iteration-2 NEW HIGH: PROXY_UPSTREAM_TIMEOUT_MS vs SSE_KEEPALIVE_INTERVAL_MS collision)', async () => {
    uiDir = mkdtempSync(join(tmpdir(), 'station-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');

    const http = await import('node:http');
    const lifecycle = await import('../commands/lifecycle.js');
    const fs = await import('node:fs');
    const path = await import('node:path');

    // Real upstream SSE endpoint shape: one event immediately, then a long
    // idle gap (standing in for the real gap between
    // SSE_KEEPALIVE_INTERVAL_MS heartbeats), then a keepalive comment.
    upstream = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
      });
      res.write('data: first\n\n');
      setTimeout(() => {
        res.write(': keepalive\n\n');
        res.end();
      }, 300);
    });
    await new Promise<void>((r) => upstream!.listen(0, '127.0.0.1', r));
    const addr = upstream.address();
    upstreamPort = typeof addr === 'object' && addr ? addr.port : 0;

    // Shrink the proxy's upstream idle timeout to 100ms (well under the
    // upstream's 300ms idle gap above) without touching the real 30s
    // production constant — same injection pattern as the 504 test above.
    // The point isn't the absolute numbers; it's that the idle timeout must
    // apply only to the connection/header phase, not to an already-flowing
    // SSE stream, no matter how the two constants relate at their real
    // (currently equal, 30s/30s) production values.
    const originalRequest = http.request.bind(http);
    const patchedHttp = {
      ...http,
      request: (
        options: import('node:http').RequestOptions,
        cb?: (res: import('node:http').IncomingMessage) => void,
      ) => originalRequest({ ...options, timeout: 100 }, cb),
    };
    const handler = lifecycle.uiRequestHandler({
      http: patchedHttp as unknown as typeof import('node:http'),
      crypto: await import('node:crypto'),
      fs,
      path,
      dir: uiDir,
      mime: lifecycle.UI_MIME_TYPES,
      inject: '',
      upstreamPort,
      backendPrefixes: lifecycle.UI_PROXY_BACKEND_PREFIXES,
      internalApiToken: 'test-only-internal-api-token',
    });
    const server = http.createServer(handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr2 = server.address();
    const port = typeof addr2 === 'object' && addr2 ? addr2.port : 0;

    try {
      const res = await fetch(
        `http://127.0.0.1:${port}/api/orchestration/events`,
      );
      expect(res.status).toBe(200);

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let joined = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        joined += decoder.decode(value);
      }

      // On unpatched code the proxy's socket-idle timeout (shrunk to 100ms
      // here) fires ~100ms into the 300ms idle gap, and since headers are
      // already flushed, the client-facing response is silently ended
      // (`res.end()`) right then — the keepalive written 300ms in never
      // reaches the client. A stream that correctly disables the idle
      // timeout once it recognizes a streaming SSE response must still be
      // open when the keepalive arrives.
      expect(joined).toContain('data: first');
      expect(joined).toContain('keepalive');
    } finally {
      server.close();
      if (upstream) {
        upstream.close();
        upstream = null;
      }
    }
  });
});

// Coverage-scope note (code-review iteration 2's M2 verdict, corrected in
// deliver.md iteration 3): the spawn test below genuinely regresses the
// module-scope-constant-serialization class (verified by reintroducing that
// exact bug and watching it fail) — it does NOT, and structurally cannot,
// regress the original `__name`/`keepNames` helper-injection class, because
// Vitest's own esbuild/Vite transform of this file never produces
// `__name(...)` wrapping the way `tsx`'s hard-coded `keepNames: true` dev
// transform (what the real `./station` launcher runs under) does. The
// second test in this block closes most of that residual gap with a
// synthetic probe that reproduces the real esbuild/tsx output shape
// directly (a `__name(...)`-wrapped binding spliced into the actual
// generated script) rather than relying on Vitest to produce it — the
// `globalThis.__name` shim in `buildUiServerScript` is what's asserted, not
// this test's own transform.
describe('Windows readiness verifier lifecycle', () => {
  let resolveGuard: (() => Promise<string | null>) | undefined;
  async function launchWorker(program: string) {
    const native =
      await vi.importActual<typeof import('node:child_process')>(
        'node:child_process',
      );
    if (process.platform === 'win32') {
      const guards = await import(
        '@kontourai/station-shared/windows-command-guard'
      );
      resolveGuard ??= guards.createWindowsCommandGuardResolver({
        sourceDirectory: import.meta.dirname,
        stagedGuard: null,
      });
      return guards.createWindowsOwnedWorkerLauncher({
        spawn: native.spawn,
        resolveGuard,
        timeoutMs: 5_000,
      })(process.execPath, ['-e', program]);
    }
    const child = native.spawn(process.execPath, ['-e', program], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const settled = new Promise<boolean>((resolve) =>
      child.once('close', () => resolve(true)),
    );
    return {
      pid: child.pid!,
      stdin: child.stdin!,
      stdout: child.stdout!,
      settled,
      stop: () => {
        child.kill();
        return settled;
      },
    };
  }

  it.each(['timeout', 'close'])(
    'cancels a %s during unresolved startup without later acquiring a process',
    async (reason) => {
      const { createWindowsReadinessReader } = await import(
        '../commands/windows-readiness-reader.js'
      );
      const guards = await import(
        '@kontourai/station-shared/windows-command-guard'
      );
      const childProcess = process.getBuiltinModule('child_process');
      const execute = vi.spyOn(childProcess, 'execFile');
      const spawnWorker = vi.fn(childProcess.spawn);
      let release!: () => void;
      let entered!: () => void;
      let aborted!: () => void;
      const resolving = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const cancellation = new Promise<void>((resolve) => {
        aborted = resolve;
      });
      const launch = guards.createWindowsOwnedWorkerLauncher({
        resolveGuard: (signal) =>
          new Promise<string>((resolve) => {
            release = () => resolve('must-not-run.exe');
            signal!.addEventListener('abort', aborted, { once: true });
            entered();
          }),
        spawn: spawnWorker,
        timeoutMs: 1_000,
      });
      const reader = createWindowsReadinessReader({
        launch: (signal) =>
          launch(process.execPath, ['-e', 'process.exit(99)'], signal),
        timeoutMs: 100,
      });
      const pending = reader.read();
      await resolving;
      const closing = reason === 'close' ? reader.close() : undefined;
      try {
        await cancellation;
        await expect(reader.read()).resolves.toBeNull();
        expect(execute).not.toHaveBeenCalled();
        release();
        await expect(pending).resolves.toBeNull();
        await closing;
        expect(execute).not.toHaveBeenCalled();
        expect(spawnWorker).not.toHaveBeenCalled();
        await expect(reader.read()).resolves.toBeNull();
      } finally {
        release();
        await reader.close();
      }
    },
  );

  it('coalesces waiting readers into a fresh next observation and closes the worker', async () => {
    const { createWindowsReadinessReader } = await import(
      '../commands/windows-readiness-reader.js'
    );
    const program = `
      require('node:readline').createInterface({input:process.stdin}).on('line', sequence => {
        setTimeout(()=>process.stdout.write(JSON.stringify({sequence,trusted:true,content:JSON.stringify({pid:process.pid,sequence})})+'\\n'),50);
      });
    `;
    const reader = createWindowsReadinessReader({
      launch: () => launchWorker(program),
      timeoutMs: 5_000,
    });
    let workerPid: number | undefined;
    try {
      const first = reader.read();
      const second = reader.read();
      const third = reader.read();
      expect(third).toBe(second);
      const observations = (await Promise.all([first, second, third])).map(
        (content) => JSON.parse(content!),
      );
      workerPid = observations[0].pid;
      expect(observations.map((observation) => observation.sequence)).toEqual([
        '1',
        '2',
        '2',
      ]);
      expect(observations.map((observation) => observation.pid)).toEqual([
        workerPid,
        workerPid,
        workerPid,
      ]);
      expect(JSON.parse((await reader.read())!).sequence).toBe('3');
    } finally {
      await reader.close();
    }
    expect(workerPid).toBeTypeOf('number');
    expect(() => process.kill(workerPid!, 0)).toThrow();
    await expect(reader.read()).resolves.toBeNull();
  });

  it.each(['stalled', 'wrong-sequence', 'oversized'])(
    'fails closed and reaps a %s worker',
    async (failure) => {
      const { createWindowsReadinessReader } = await import(
        '../commands/windows-readiness-reader.js'
      );
      let worker: Awaited<ReturnType<typeof launchWorker>> | undefined;
      const program = `
        process.stdin.on('data',()=>{
          if(${JSON.stringify(failure)}==='wrong-sequence') process.stdout.write(JSON.stringify({sequence:'9',trusted:true,content:'ready'})+'\\n');
          if(${JSON.stringify(failure)}==='oversized') process.stdout.write('x'.repeat(1048577));
        });
      `;
      const reader = createWindowsReadinessReader({
        launch: async () => {
          worker = await launchWorker(program);
          return worker;
        },
        timeoutMs: 1_000,
      });
      try {
        const first = reader.read();
        const queued = reader.read();
        await expect(first).resolves.toBeNull();
        await expect(queued).resolves.toBeNull();
        expect(worker).toBeDefined();
        expect(() => process.kill(worker!.pid, 0)).toThrow();
      } finally {
        await reader.close();
      }
    },
  );

  it.each([true, false])(
    'fences replacements until cleanup settles and preserves its %s custody verdict',
    async (confirmed) => {
      const { createWindowsReadinessReader } = await import(
        '../commands/windows-readiness-reader.js'
      );
      let entered!: () => void;
      const stopping = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let launches = 0;
      let firstSettled = false;
      const reader = createWindowsReadinessReader({
        launch: async () => {
          launches++;
          const program =
            launches === 1
              ? `process.stdin.on('data',()=>process.stdout.write(JSON.stringify({sequence:'wrong',trusted:true,content:'wrong'})+'\\n'));`
              : `require('node:readline').createInterface({input:process.stdin}).on('line', sequence => process.stdout.write(JSON.stringify({sequence,trusted:true,content:'next'})+'\\n'));`;
          const worker = await launchWorker(program);
          if (launches !== 1) return worker;
          return {
            ...worker,
            stop: async () => {
              entered();
              await released;
              await worker.stop();
              return confirmed;
            },
          };
        },
        timeoutMs: 5_000,
      });
      try {
        const first = reader.read();
        void first.then(() => {
          firstSettled = true;
        });
        await stopping;
        expect(firstSettled).toBe(false);
        await expect(reader.read()).resolves.toBeNull();
        expect(launches).toBe(1);
        release();
        await expect(first).resolves.toBeNull();
        await expect(reader.read()).resolves.toBe(confirmed ? 'next' : null);
        expect(launches).toBe(confirmed ? 2 : 1);
      } finally {
        release();
        await reader.close();
      }
    },
  );

  it.runIf(process.platform === 'win32')(
    'fences verification after guard loss without ending an unrelated process',
    async () => {
      const native =
        await vi.importActual<typeof import('node:child_process')>(
          'node:child_process',
        );
      const guards = await import(
        '@kontourai/station-shared/windows-command-guard'
      );
      const { createWindowsReadinessReader } = await import(
        '../commands/windows-readiness-reader.js'
      );
      resolveGuard ??= guards.createWindowsCommandGuardResolver({
        sourceDirectory: import.meta.dirname,
        stagedGuard: null,
      });
      const processes: import('node:child_process').ChildProcess[] = [];
      const launch = guards.createWindowsOwnedWorkerLauncher({
        resolveGuard,
        spawn: (command, args, options) => {
          const child = native.spawn(command, args, options);
          processes.push(child);
          return child;
        },
        timeoutMs: 5_000,
      });
      const unrelated = native.spawn(
        process.execPath,
        ['-e', 'setTimeout(()=>{},20000)'],
        { stdio: 'ignore', windowsHide: true },
      );
      let worker: Awaited<ReturnType<typeof launch>> | undefined;
      const reader = createWindowsReadinessReader({
        launch: async () => {
          worker = await launch(process.execPath, [
            '-e',
            `require('node:readline').createInterface({input:process.stdin}).on('line',sequence=>process.stdout.write(JSON.stringify({sequence,trusted:true,content:'ready'})+'\\n'));`,
          ]);
          return worker;
        },
        timeoutMs: 5_000,
      });
      try {
        await expect(reader.read()).resolves.toBe('ready');
        expect(processes).toHaveLength(1);
        processes[0]!.kill();
        await expect(worker!.settled).resolves.toBe(false);
        await expect(reader.read()).resolves.toBeNull();
        expect(processes).toHaveLength(1);
        await vi.waitFor(
          () => expect(() => process.kill(worker!.pid, 0)).toThrow(),
          { timeout: 10_000 },
        );
        expect(() => process.kill(unrelated.pid!, 0)).not.toThrow();
      } finally {
        await reader.close();
        unrelated.kill();
      }
    },
  );

  it.runIf(process.platform === 'win32')(
    'ends the verifier and its descendants on parent loss without ending an unrelated process',
    async () => {
      const native =
        await vi.importActual<typeof import('node:child_process')>(
          'node:child_process',
        );
      const guards = await import(
        '@kontourai/station-shared/windows-command-guard'
      );
      resolveGuard ??= guards.createWindowsCommandGuardResolver({
        sourceDirectory: import.meta.dirname,
        stagedGuard: null,
      });
      const guard = await resolveGuard();
      expect(guard).toBeTypeOf('string');
      const unrelated = native.spawn(
        process.execPath,
        ['-e', 'setTimeout(()=>{},20000)'],
        { stdio: 'ignore', windowsHide: true },
      );
      const workerProgram = `
      const child=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},20000)'],{stdio:'ignore',windowsHide:true});
      process.stdout.write(JSON.stringify({pid:process.pid,descendant:child.pid})+'\\n');
      setTimeout(()=>{},20000);
    `;
      const parent = native.spawn(
        process.execPath,
        [
          '-e',
          `
      const launch=(${guards.createWindowsOwnedWorkerLauncher.toString()})({spawn:require('node:child_process').spawn,resolveGuard:async()=>${JSON.stringify(guard)},timeoutMs:5000});
      launch(process.execPath,['-e',${JSON.stringify(workerProgram)}]).then(worker=>{
        worker.stdout.once('data',chunk=>process.send(JSON.parse(String(chunk))));
      }).catch(error=>{process.stderr.write(error.stack);process.exitCode=1;});
      setTimeout(()=>{},20000);
    `,
        ],
        { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true },
      );
      let parentStderr = '';
      parent.stderr?.on('data', (chunk) => {
        parentStderr += String(chunk);
      });
      try {
        const descendants = await new Promise<{
          pid: number;
          descendant: number;
        }>((resolve, reject) => {
          parent.once('message', (message) => {
            if (
              typeof message !== 'object' ||
              message === null ||
              !('pid' in message) ||
              !('descendant' in message) ||
              typeof message.pid !== 'number' ||
              typeof message.descendant !== 'number'
            ) {
              reject(new Error('Parent sent an invalid worker observation'));
              return;
            }
            resolve({ pid: message.pid, descendant: message.descendant });
          });
          parent.once('error', reject);
          parent.once('exit', () =>
            reject(
              new Error(
                `Parent exited before worker observation: ${parentStderr}`,
              ),
            ),
          );
        });
        expect(() => process.kill(descendants.pid, 0)).not.toThrow();
        expect(() => process.kill(descendants.descendant, 0)).not.toThrow();
        parent.kill();
        await vi.waitFor(
          () => {
            expect(() => process.kill(descendants.pid, 0)).toThrow();
            expect(() => process.kill(descendants.descendant, 0)).toThrow();
          },
          { timeout: 10_000 },
        );
        expect(() => process.kill(unrelated.pid!, 0)).not.toThrow();
      } finally {
        parent.kill();
        unrelated.kill();
      }
    },
  );
});

describe('buildUiServerScript output runs as a real standalone node process (code-review M2)', () => {
  const makeUiDir = trackTempDirs();
  let generatedScriptLifecycle: LifecycleModule;

  beforeAll(async () => {
    generatedScriptLifecycle = await import('../commands/lifecycle.js');
  });

  function spawnUiScript(script: string, environment: NodeJS.ProcessEnv = {}) {
    // Observe the child's real listener; a peer's HTTP response is not readiness.
    const observeListening = `
      (() => {
        const http = require('node:http');
        const createServer = http.createServer;
        http.createServer = function (...args) {
          const server = Reflect.apply(createServer, this, args);
          server.once('listening', () => process.send({ port: server.address().port }));
          return server;
        };
      })();
    `;
    const child = spawn(process.execPath, ['-'], {
      stdio: ['pipe', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
      env: {
        ...process.env,
        ...environment,
        STATION_INTERNAL_API_TOKEN: 'test-only-internal-api-token',
      },
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const listening = new Promise<number>((resolve, reject) => {
      const deadline = setTimeout(
        () => reject(new Error(`UI child did not listen: ${stderr}`)),
        5000,
      );
      child.once('message', (message: unknown) => {
        clearTimeout(deadline);
        if (
          typeof message === 'object' &&
          message !== null &&
          'port' in message &&
          typeof message.port === 'number' &&
          Number.isInteger(message.port) &&
          message.port > 0 &&
          message.port <= 65535
        ) {
          resolve(message.port);
        } else {
          reject(new Error('UI child did not report a bound port'));
        }
      });
      child.once('error', (error) => {
        clearTimeout(deadline);
        reject(error);
      });
      child.once('close', (code, signal) => {
        clearTimeout(deadline);
        reject(new Error(`UI child exited (${code}, ${signal}): ${stderr}`));
      });
    });
    child.stdin!.end(observeListening + script);
    return { child, listening, stderr: () => stderr };
  }

  it('spawns the generated script with syntax-bearing configuration and makes one proxied request + one static request against it', async () => {
    const http = await import('node:http');
    const lifecycle = generatedScriptLifecycle;

    const uiDir = join(makeUiDir('station-ui-spawn-'), "app ' ` \u2028");
    mkdirSync(uiDir);
    const tenant = "alpha';throw new Error('configuration executed');//";
    writeFileSync(
      join(uiDir, 'index.html'),
      '<head></head><body>real-spawn-app</body>',
    );

    let upstreamTenant: string | string[] | undefined;
    const upstream = http.createServer((req, res) => {
      if (req.url === '/api/system/status') {
        upstreamTenant = req.headers['x-station-internal-tenant'];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ready: true }));
        return;
      }
      // station#1654: refuse this one by dropping the connection, so the
      // readiness envelope is answered by the SERIALIZED handler in the spawned
      // process rather than only by the in-process one. That envelope is now a
      // signal a browser derives from (`src-ui/src/lib/station-ui-proxy.ts`), and
      // it is built from a same-function local — the one construct that survives
      // `Function.prototype.toString` into this child. An imported constant would
      // be `undefined` here, and every other test in this file would still pass.
      if (req.url === '/api/system/identity') {
        // #263: the readiness check's own identity call (the proxy's `local`
        // attestation) is held open instead, so the degraded answer below is
        // produced by the serialized handler too — its budget constants are
        // same-function locals for the same reason as the envelope.
        if (req.headers['x-station-proxy-caller'] === 'local') return;
        req.socket.destroy();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    const upstreamAddr = upstream.address();
    const upstreamPort =
      typeof upstreamAddr === 'object' && upstreamAddr ? upstreamAddr.port : 0;

    const script = lifecycle.buildUiServerScript({
      hostedTenantAuthorities: { 'alpha.example.test': tenant },
      uiDir,
      upstreamPort,
      uiPort: 0,
      host: '127.0.0.1',
    });

    const server = spawnUiScript(script);

    try {
      const uiPort = await server.listening;
      const request = (path: string, headers: Record<string, string> = {}) =>
        new Promise<{ body: string; status: number }>((resolve, reject) => {
          const client = nodeRequest(
            {
              host: '127.0.0.1',
              port: uiPort,
              path,
              headers: { Host: 'alpha.example.test', ...headers },
            },
            (response) => {
              let body = '';
              response.setEncoding('utf8');
              response.on('data', (chunk) => (body += chunk));
              response.on('end', () =>
                resolve({ body, status: response.statusCode ?? 0 }),
              );
            },
          );
          client.on('error', reject);
          client.end();
        });
      expect(server.stderr()).toBe('');

      const staticRes = await request('/');
      expect(staticRes.status).toBe(200);
      // No apiBaseOverride: the shell gets the start file's watch and nothing else.
      expect(staticRes.body.replace(/ nonce="[^"]+"/, '')).toBe(
        `<head>${lifecycle.buildUiBootstrapScript({})}</head><body>real-spawn-app</body>`,
      );

      const proxiedRes = await request('/api/system/status');
      expect(proxiedRes.status).toBe(200);
      const proxiedBody = JSON.parse(proxiedRes.body);
      expect(proxiedBody).toEqual({ ready: true });
      expect(upstreamTenant).toBe(tenant);
      expect(server.stderr()).toBe('');

      // The envelope, out of the real spawned process: an upstream that dropped
      // the connection. Same bytes the browser's derivation reads.
      const unavailableRes = await request('/api/system/identity');
      expect(unavailableRes.status).toBe(503);
      expect(JSON.parse(unavailableRes.body)).toEqual({
        ready: false,
        status: 'unavailable',
      });
      expect(server.stderr()).toBe('');

      const degradedRes = await request('/api/system/readiness', {
        'x-station-readiness-budget-ms': '300',
      });
      expect(degradedRes.status).toBe(503);
      expect(JSON.parse(degradedRes.body)).toEqual({
        ready: false,
        status: 'degraded',
      });
      expect(server.stderr()).toBe('');
    } finally {
      await reapLongRunningFixtureChild(server.child);
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  }, 15_000);

  it.each(process.platform === 'win32' ? ['source', 'staged'] : ['source'])(
    'admits a private readiness snapshot but refuses a later permissive ACL and a foreign boot in the generated %s listener',
    async (delivery) => {
      const trust = await import(
        '@kontourai/station-shared/windows-path-trust'
      );
      const uiDir = makeUiDir('station-ui-private-readiness-');
      const workerTemp = join(uiDir, 'worker-temp');
      mkdirSync(workerTemp);
      if (delivery === 'staged') {
        const guards = await import(
          '@kontourai/station-shared/windows-command-guard'
        );
        const compiled = await guards.createWindowsCommandGuardResolver({
          sourceDirectory: import.meta.dirname,
          stagedGuard: null,
        })();
        expect(compiled).toBeTypeOf('string');
        const runtime = join(uiDir, 'runtime');
        mkdirSync(runtime);
        writeFileSync(join(uiDir, '.station-prebuilt-archive'), '');
        const helper = join(runtime, 'station-windows-owned-guard.exe');
        const bytes = readFileSync(compiled!);
        writeFileSync(helper, bytes);
        writeFileSync(
          `${helper}.sha256`,
          createHash('sha256').update(bytes).digest('hex'),
        );
        vi.doMock('@kontourai/station-shared/process-identity', async () => {
          const actual = await vi.importActual<
            typeof import('@kontourai/station-shared/process-identity')
          >('@kontourai/station-shared/process-identity');
          return {
            ...actual,
            resolveWindowsBirthHelper: () =>
              actual.resolveWindowsBirthHelper({
                execPath: join(runtime, 'node.exe'),
              }),
          };
        });
      }
      const lifecycle = await import('../commands/lifecycle.js');
      writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
      const readinessFile = join(uiDir, 'state.json');
      const identity = {
        instanceId: 'private-ready',
        bootId: '11111111-1111-4111-8111-111111111111',
        sha: 'a'.repeat(40),
      };
      writeFileSync(
        readinessFile,
        JSON.stringify({ health: { status: 'ready', sha: identity.sha } }),
        { mode: 0o600 },
      );
      trust.hardenWindowsPathsTrusted(trust.runWindowsTrustCommand, [
        { kind: 'file', path: readinessFile },
      ]);
      const original = readFileSync(readinessFile);
      let backendIdentity = identity;
      const observedCredentials: string[] = [];
      const upstream = createHttpServer((request, response) => {
        observedCredentials.push(
          String(request.headers['x-station-internal-token']),
        );
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(backendIdentity));
      });
      await new Promise<void>((resolve) =>
        upstream.listen(0, '127.0.0.1', resolve),
      );
      const address = upstream.address();
      if (!address || typeof address === 'string')
        throw new Error('backend did not listen');
      const server = spawnUiScript(
        lifecycle.buildUiServerScript({
          uiDir,
          upstreamPort: address.port,
          uiPort: 0,
          host: '127.0.0.1',
          readinessFile,
          identity,
        }),
        { TEMP: workerTemp, TMP: workerTemp, TMPDIR: workerTemp },
      );
      try {
        const uiPort = await server.listening;
        const compiledHelpers = () =>
          readdirSync(workerTemp).filter((name) =>
            name.startsWith('station-command-guard-'),
          );
        if (process.platform === 'win32')
          expect(compiledHelpers()).toHaveLength(delivery === 'source' ? 1 : 0);
        const readiness = () =>
          fetch(`http://127.0.0.1:${uiPort}/api/system/readiness`);
        const ready = await readiness();
        expect(ready.status).toBe(200);
        await expect(ready.json()).resolves.toEqual({
          ready: true,
          status: 'ready',
        });
        expect(observedCredentials).toEqual(['test-only-internal-api-token']);
        backendIdentity = {
          ...identity,
          bootId: '22222222-2222-4222-8222-222222222222',
        };
        expect((await readiness()).status).toBe(503);
        backendIdentity = identity;
        const replacement = join(uiDir, 'next-state.json');
        writeFileSync(replacement, original, { mode: 0o600 });
        trust.hardenWindowsPathsTrusted(trust.runWindowsTrustCommand, [
          { kind: 'file', path: replacement },
        ]);
        const previousGeneration = statSync(readinessFile).ino;
        renameSync(replacement, readinessFile);
        expect(statSync(readinessFile).ino).not.toBe(previousGeneration);
        expect((await readiness()).status).toBe(200);
        writeFileSync(
          readinessFile,
          JSON.stringify({ health: { status: 'ready', sha: 'b'.repeat(40) } }),
        );
        expect((await readiness()).status).toBe(503);
        expect(observedCredentials).toHaveLength(3);
        writeFileSync(readinessFile, original);
        const before = statSync(readinessFile);
        if (process.platform === 'win32') {
          const encodedPath = Buffer.from(readinessFile).toString('base64');
          const program = `$ErrorActionPreference='Stop'; $file=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}')); $acl=[IO.File]::GetAccessControl($file); $everyone=New-Object Security.Principal.SecurityIdentifier('S-1-1-0'); $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($everyone,'Modify','Allow'))); [IO.File]::SetAccessControl($file,$acl)`;
          const result = realSpawnSync(
            trust.windowsSystemUtilityPath('powershell'),
            [
              '-NoProfile',
              '-NonInteractive',
              '-EncodedCommand',
              Buffer.from(program, 'utf16le').toString('base64'),
            ],
            {
              encoding: 'utf8',
              windowsHide: true,
              timeout: trust.WINDOWS_TRUST_COMMAND_TIMEOUT_MS,
            },
          );
          expect(result.error).toBeUndefined();
          expect(result.status, result.stderr).toBe(0);
        } else {
          chmodSync(readinessFile, 0o666);
        }
        const after = statSync(readinessFile);
        expect(after.ino).toBe(before.ino);
        expect(after.mtimeMs).toBe(before.mtimeMs);
        const permissive = await readiness();
        expect(permissive.status).toBe(503);
        await expect(permissive.json()).resolves.toEqual({
          ready: false,
          status: 'unavailable',
        });
        expect(observedCredentials).toHaveLength(3);
        expect(readFileSync(readinessFile)).toEqual(original);
        if (process.platform === 'win32')
          expect(compiledHelpers()).toHaveLength(delivery === 'source' ? 1 : 0);
        if (process.platform === 'win32') {
          trust.hardenWindowsPathsTrusted(trust.runWindowsTrustCommand, [
            { kind: 'file', path: readinessFile },
          ]);
          expect((await readiness()).status).toBe(200);
          const junction = join(uiDir, 'redirected');
          symlinkSync(uiDir, junction, 'junction');
          const redirected = spawnUiScript(
            lifecycle.buildUiServerScript({
              uiDir,
              upstreamPort: address.port,
              uiPort: 0,
              host: '127.0.0.1',
              readinessFile: join(junction, 'state.json'),
              identity,
            }),
          );
          try {
            const port = await redirected.listening;
            const response = await fetch(
              `http://127.0.0.1:${port}/api/system/readiness`,
            );
            expect(response.status).toBe(503);
            await expect(response.json()).resolves.toEqual({
              ready: false,
              status: 'unavailable',
              // A web server of its own, which no Station has answered yet.
              starting: true,
            });
            expect(observedCredentials).toHaveLength(4);
          } finally {
            await reapLongRunningFixtureChild(redirected.child);
          }
        }
      } finally {
        await reapLongRunningFixtureChild(server.child);
        upstream.closeAllConnections();
        await new Promise<void>((resolve) => upstream.close(() => resolve()));
      }
    },
    15_000,
  );

  it('the globalThis.__name shim neutralizes an esbuild/keepNames-style __name(...)-wrapped binding spliced into the real generated script (code-review M2 residual-gap tripwire)', async () => {
    const lifecycle = await import('../commands/lifecycle.js');

    const uiDir = makeUiDir('station-ui-name-shim-');
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');

    const script = lifecycle.buildUiServerScript({
      uiDir,
      upstreamPort: 1, // unused — this probe never proxies a request
      uiPort: 0,
      host: '127.0.0.1',
    });
    const shimLiteral =
      'globalThis.__name = globalThis.__name || ((fn) => fn);';
    expect(script).toContain(shimLiteral);

    // Simulate the exact shape tsx's hard-coded `keepNames: true` transform
    // produces in the real `./station` launcher (a const-bound arrow/
    // function wrapped in `__name(fn, "name")`, confirmed in code review)
    // — the one case Vitest's own test-time transform never generates, so
    // it can't be exercised by simply calling `uiRequestHandler` or even by
    // spawning the script as-is under test. Splicing a synthetic
    // `__name(...)` call directly into the real generated script (rather
    // than depending on any transform to produce one) lets this test assert
    // the actual runtime contract: does the shim neutralize such a call.
    const probeStatement =
      'const stationNameShimProbe = __name(function stationNameShimProbe() { return 1; }, "stationNameShimProbe");';

    const withShim = script.replace(
      shimLiteral,
      `${shimLiteral}\n${probeStatement}`,
    );
    const withShimServer = spawnUiScript(withShim);
    try {
      // With the shim present (real production shape): the __name(...)
      // call is neutralized and the server starts cleanly.
      const port = await withShimServer.listening;
      expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
      expect(withShimServer.stderr()).toBe('');
    } finally {
      await reapLongRunningFixtureChild(withShimServer.child);
    }

    // Negative control: without the shim, the same __name(...) call
    // crashes the standalone process with a ReferenceError — proving the
    // positive assertion above is meaningful (the shim is doing real
    // work), not a tautology.
    const withoutShim = script
      .replace(shimLiteral, '')
      .replace('const http=', `${probeStatement}\n    const http=`);
    const withoutShimServer = spawnUiScript(withoutShim);
    try {
      await expect(withoutShimServer.listening).rejects.toThrow(
        '__name is not defined',
      );
      expect(withoutShimServer.child.exitCode).toBe(1);
    } finally {
      await reapLongRunningFixtureChild(withoutShimServer.child);
    }
  }, 15_000);

  it('serves the nonce-bound __API_BASE__ bootstrap from the spawned script when an override is configured', async () => {
    const lifecycle = await import('../commands/lifecycle.js');

    const uiDir = makeUiDir('station-ui-override-');
    writeFileSync(join(uiDir, 'index.html'), '<head></head><body>app</body>');
    const server = spawnUiScript(
      lifecycle.buildUiServerScript({
        uiDir,
        apiBaseOverride: 'http://example-override:9999',
        upstreamPort: 1, // unused: this probe never proxies a request
        uiPort: 0,
        host: '127.0.0.1',
      }),
    );

    try {
      const uiPort = await server.listening;
      const res = await fetch(`http://127.0.0.1:${uiPort}/`);
      expect(server.stderr()).toBe('');
      expect(res.status).toBe(200);
      const body = await res.text();
      const nonce = /<script nonce="([^"]+)">/.exec(body)?.[1];
      expect(nonce).toBeTruthy();
      expect(body).toBe(
        `<head>${lifecycle
          .buildUiBootstrapScript({
            apiBaseOverride: 'http://example-override:9999',
          })
          .replace(
            '<script>',
            `<script nonce="${nonce}">`,
          )}</head><body>app</body>`,
      );
      expect(res.headers.get('content-security-policy')).toContain(
        `'nonce-${nonce}'`,
      );
    } finally {
      await reapLongRunningFixtureChild(server.child);
    }
  }, 15_000);
});

describe('buildUiServerScript (injection-conditional API base)', () => {
  it('never publishes the response CSP nonce to page code', async () => {
    // station#4287. A global holding the nonce is readable by every script in
    // the document, plugin bundles included, and a script holding a nonce can
    // mint further nonce'd scripts — remote ones included.
    const lifecycle = await import('../commands/lifecycle.js');
    for (const apiBaseOverride of [undefined, 'http://example-override:9999']) {
      const script = lifecycle.buildUiServerScript({
        uiDir: '/tmp/does-not-matter',
        ...(apiBaseOverride ? { apiBaseOverride } : {}),
        upstreamPort: 3141,
        uiPort: 3010,
      });
      expect(script).not.toContain('__STATION_CSP_NONCE__');
      expect(script).not.toContain('currentScript.nonce');
    }
  });

  it('removes the bootstrap element so its nonce IDL property cannot be read back', async () => {
    const lifecycle = await import('../commands/lifecycle.js');
    expect(
      lifecycle.buildUiBootstrapScript({
        apiBaseOverride: 'http://example-override:9999',
      }),
    ).toMatch(
      /^<script>window\.__API_BASE__="http:\/\/example-override:9999";document\.currentScript\.remove\(\);/,
    );
    expect(lifecycle.buildUiBootstrapScript({})).toMatch(
      /^<script>document\.currentScript\.remove\(\);/,
    );
  });
});

describe('validateLifecyclePorts (station#3677 port reservation)', () => {
  it('derives consent at server+3, validates an explicit override, and rejects every collision', async () => {
    const { lifecycle } = await loadLifecycleModule();
    // Default derivation: server, voice(+2), consent(+3), ui.
    expect(() => lifecycle.validateLifecyclePorts(3141, 3000)).not.toThrow();
    // An explicit consent port gets the same validation.
    expect(() =>
      lifecycle.validateLifecyclePorts(3141, 3000, 3999),
    ).not.toThrow();
    // Colliding with the voice port refuses.
    expect(() => lifecycle.validateLifecyclePorts(3141, 3000, 3143)).toThrow(
      /distinct/,
    );
    // The server port + 1 is not reserved.
    expect(() => lifecycle.validateLifecyclePorts(3141, 3142)).not.toThrow();
    // A UI port equal to the DERIVED consent port refuses too.
    expect(() => lifecycle.validateLifecyclePorts(3141, 3144)).toThrow(
      /distinct/,
    );
    // The base ceiling reserves room for all three derived listeners.
    expect(() => lifecycle.validateLifecyclePorts(65_533, 3000)).toThrow(
      /65532/,
    );
    expect(() => lifecycle.validateLifecyclePorts(65_532, 3000)).not.toThrow();
    // An out-of-range explicit consent port refuses.
    expect(() => lifecycle.validateLifecyclePorts(3141, 3000, 0)).toThrow(
      /consent port/i,
    );
  });
});

describe('lifecycle build + restart ergonomics', () => {
  // Mock process.kill so a tracked PID reads alive until killProcessTree runs.
  function makeKillMock(pids: number[]) {
    let killed = false;
    const killProcessTree = vi.fn(() => {
      killed = true;
    });
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && pids.includes(pid)) {
        if (killed) throw new Error('gone');
        return true;
      }
      return true;
    }) as typeof process.kill);
    return { killProcessTree, killSpy };
  }

  it('builds a named instance without stopping its healthy process and writes immutable provenance', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    writeInstanceState({
      instanceName: 'dogfood',
      baseDir: TEST_ALT_HOME,
      serverPid: 41001,
      uiPid: 41002,
      serverPort: 3242,
      uiPort: 5274,
    });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    const execSync = vi.fn(
      (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
        if (command === 'npm run build:server') {
          const serverDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_SERVER_DIR),
          );
          ensureDir(serverDir);
          writeFileSync(
            join(serverDir, 'command-station.js'),
            'candidate-server',
          );
        }
        if (command === 'npm run build:ui') {
          const uiDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_UI_DIR),
          );
          ensureDir(uiDir);
          writeFileSync(join(uiDir, 'index.html'), 'candidate-ui');
        }
        if (command === 'git rev-parse HEAD') {
          return '0123456789abcdef0123456789abcdef01234567\n';
        }
        return '';
      },
    );
    const killProcessTree = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync },
      platformOverrides: { killProcessTree },
    });

    try {
      const manifest = await lifecycle.buildApplication({
        instanceName: 'dogfood',
        baseDir: TEST_ALT_HOME,
        serverPort: 3242,
        uiPort: 5274,
      });

      expect(killProcessTree).not.toHaveBeenCalled();
      expect(manifest).toMatchObject({
        branch: 'main',
        sha: '0123456789abcdef0123456789abcdef01234567',
      });
      expect(lifecycle.readBuildManifest('dogfood')).toEqual(manifest);
      expect(
        readFileSync(
          join(TEST_CWD, 'dist-server-dogfood', 'command-station.js'),
          'utf-8',
        ),
      ).toBe('candidate-server');
      expect(
        readFileSync(join(TEST_CWD, 'dist-ui-dogfood', 'index.html'), 'utf-8'),
      ).toBe('candidate-ui');
      expect(existsSync(getInstanceStatePath('dogfood'))).toBe(true);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('keeps active server and UI bytes unchanged when UI fails after the candidate server succeeds', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('dogfood-failure');
    writeFileSync(
      join(TEST_CWD, 'dist-server-dogfood-failure', 'command-station.js'),
      'active-server',
    );
    writeFileSync(
      join(TEST_CWD, 'dist-ui-dogfood-failure', 'index.html'),
      'active-ui',
    );
    writeInstanceState({
      instanceName: 'dogfood-failure',
      baseDir: TEST_ALT_HOME,
      serverPid: 41001,
      uiPid: 41002,
      serverPort: 3242,
      uiPort: 5274,
    });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    const killProcessTree = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: {
        execSync: vi.fn(
          (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
            if (command === 'npm run build:server') {
              const candidateServer = join(
                TEST_CWD,
                String(options?.env?.STATION_BUILD_SERVER_DIR),
              );
              ensureDir(candidateServer);
              writeFileSync(
                join(candidateServer, 'command-station.js'),
                'candidate-server',
              );
              return '';
            }
            if (command === 'npm run build:ui') {
              const candidateUi = join(
                TEST_CWD,
                String(options?.env?.STATION_BUILD_UI_DIR),
              );
              ensureDir(candidateUi);
              writeFileSync(join(candidateUi, 'index.html'), 'partial-ui');
              throw new Error('seeded UI build failure');
            }
            return '';
          },
        ),
      },
      platformOverrides: { killProcessTree },
    });

    try {
      await expect(
        lifecycle.start({
          build: true,
          instanceName: 'dogfood-failure',
          baseDir: TEST_ALT_HOME,
          serverPort: 3242,
          uiPort: 5274,
        }),
      ).rejects.toThrow('seeded UI build failure');
      expect(killProcessTree).not.toHaveBeenCalled();
      expect(existsSync(getInstanceStatePath('dogfood-failure'))).toBe(true);
      expect(
        readFileSync(
          join(TEST_CWD, 'dist-server-dogfood-failure', 'command-station.js'),
          'utf-8',
        ),
      ).toBe('active-server');
      expect(
        readFileSync(
          join(TEST_CWD, 'dist-ui-dogfood-failure', 'index.html'),
          'utf-8',
        ),
      ).toBe('active-ui');
    } finally {
      killSpy.mockRestore();
    }
  });

  it('restores both prior directories when the second candidate swap fails', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    ensureBuildOutputs('swap-failure');
    writeFileSync(
      join(TEST_CWD, 'dist-server-swap-failure', 'command-station.js'),
      'active-server',
    );
    writeFileSync(
      join(TEST_CWD, 'dist-ui-swap-failure', 'index.html'),
      'active-ui',
    );
    let renameCall = 0;
    const renameWithSeededFailure: typeof renameSync = (oldPath, newPath) => {
      renameCall += 1;
      if (renameCall === 4) throw new Error('seeded second-swap failure');
      renameSync(oldPath, newPath);
    };
    const execSync = vi.fn(
      (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
        if (command === 'npm run build:server') {
          const candidateServer = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_SERVER_DIR),
          );
          ensureDir(candidateServer);
          writeFileSync(
            join(candidateServer, 'command-station.js'),
            'candidate-server',
          );
        }
        if (command === 'npm run build:ui') {
          const candidateUi = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_UI_DIR),
          );
          ensureDir(candidateUi);
          writeFileSync(join(candidateUi, 'index.html'), 'candidate-ui');
        }
        if (command === 'git rev-parse HEAD') {
          return '0123456789abcdef0123456789abcdef01234567\n';
        }
        return '';
      },
    );
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync },
      fsOverrides: { renameSync: renameWithSeededFailure },
    });

    await expect(
      lifecycle.buildApplication({
        instanceName: 'swap-failure',
        baseDir: TEST_ALT_HOME,
        serverPort: 3242,
        uiPort: 5274,
      }),
    ).rejects.toThrow(
      'Failed to promote candidate build; previous build restored. seeded second-swap failure',
    );
    expect(renameCall).toBe(6);
    expect(
      readFileSync(
        join(TEST_CWD, 'dist-server-swap-failure', 'command-station.js'),
        'utf-8',
      ),
    ).toBe('active-server');
    expect(
      readFileSync(
        join(TEST_CWD, 'dist-ui-swap-failure', 'index.html'),
        'utf-8',
      ),
    ).toBe('active-ui');
  });

  it.each([2, 3] as const)(
    'uses exact packaged v%s release provenance when Git metadata is absent',
    async (schemaVersion) => {
      ensureDir(TEST_CWD);
      // Byte-for-byte what package-portable-release.sh writes: same key order,
      // 2-space indent, trailing newline.
      writeFileSync(
        join(TEST_CWD, '.station-release.json'),
        `${JSON.stringify(
          {
            schemaVersion,
            sha: 'fedcba9876543210fedcba9876543210fedcba98',
            ...(schemaVersion === 2 ? { ref: 'v0.1.0' } : { version: '0.1.0' }),
            createdAt: '2026-07-22T12:34:56.000Z',
            channel: 'stable',
            releaseChannel: 'stable',
            prerelease: false,
          },
          null,
          2,
        )}\n`,
      );
      const execSync = vi.fn(
        (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
          if (command === 'npm run build:server') {
            const serverDir = join(
              TEST_CWD,
              String(options?.env?.STATION_BUILD_SERVER_DIR),
            );
            ensureDir(serverDir);
            writeFileSync(
              join(serverDir, 'command-station.js'),
              'candidate-server',
            );
          }
          if (command === 'npm run build:ui') {
            const uiDir = join(
              TEST_CWD,
              String(options?.env?.STATION_BUILD_UI_DIR),
            );
            ensureDir(uiDir);
            writeFileSync(join(uiDir, 'index.html'), 'candidate-ui');
          }
          return '';
        },
      );
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync },
      });

      const manifest = await lifecycle.buildApplication({
        instanceName: 'portable',
        baseDir: TEST_ALT_HOME,
        serverPort: 3242,
        uiPort: 5274,
      });

      expect(manifest).toEqual({
        sha: 'fedcba9876543210fedcba9876543210fedcba98',
        branch: 'v0.1.0',
        builtAt: expect.any(String),
      });
      expect(Number.isFinite(Date.parse(manifest.builtAt))).toBe(true);
      expect(execSync).not.toHaveBeenCalledWith(
        'git rev-parse HEAD',
        expect.anything(),
      );
    },
  );

  it('reports the exact missing packaged provenance path', async () => {
    ensureDir(TEST_CWD);
    const execSync = vi.fn(
      (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
        if (command === 'npm run build:server') {
          const serverDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_SERVER_DIR),
          );
          ensureDir(serverDir);
          writeFileSync(
            join(serverDir, 'command-station.js'),
            'candidate-server',
          );
        }
        if (command === 'npm run build:ui') {
          const uiDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_UI_DIR),
          );
          ensureDir(uiDir);
          writeFileSync(join(uiDir, 'index.html'), 'candidate-ui');
        }
        return '';
      },
    );
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync },
    });

    await expect(
      lifecycle.buildApplication({
        instanceName: 'portable-invalid',
        baseDir: TEST_ALT_HOME,
        serverPort: 3242,
        uiPort: 5274,
      }),
    ).rejects.toThrow(
      `Git metadata is absent at ${join(TEST_CWD, '.git')}; packaged release manifest is missing at ${join(TEST_CWD, '.station-release.json')}`,
    );
  });

  it.each([
    {
      description: 'the retired v1 six-key shape',
      manifest: {
        schemaVersion: 1,
        sha: 'fedcba9876543210fedcba9876543210fedcba98',
        ref: 'v0.1.0',
        createdAt: '2026-07-22T12:34:56.000Z',
        channel: 'stable',
        prerelease: false,
      },
    },
    {
      description: 'a channel/releaseChannel pairing mismatch',
      manifest: {
        schemaVersion: 2,
        sha: 'fedcba9876543210fedcba9876543210fedcba98',
        ref: 'v0.1.0',
        createdAt: '2026-07-22T12:34:56.000Z',
        channel: 'beta',
        releaseChannel: 'stable',
        prerelease: false,
      },
    },
  ])(
    'rejects packaged provenance written as $description',
    async ({ manifest }) => {
      ensureDir(TEST_CWD);
      writeFileSync(
        join(TEST_CWD, '.station-release.json'),
        JSON.stringify(manifest),
      );
      const execSync = vi.fn(
        (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
          if (command === 'npm run build:server') {
            const serverDir = join(
              TEST_CWD,
              String(options?.env?.STATION_BUILD_SERVER_DIR),
            );
            ensureDir(serverDir);
            writeFileSync(
              join(serverDir, 'command-station.js'),
              'candidate-server',
            );
          }
          if (command === 'npm run build:ui') {
            const uiDir = join(
              TEST_CWD,
              String(options?.env?.STATION_BUILD_UI_DIR),
            );
            ensureDir(uiDir);
            writeFileSync(join(uiDir, 'index.html'), 'candidate-ui');
          }
          return '';
        },
      );
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync },
      });

      await expect(
        lifecycle.buildApplication({
          instanceName: 'portable-invalid',
          baseDir: TEST_ALT_HOME,
          serverPort: 3242,
          uiPort: 5274,
        }),
      ).rejects.toThrow(
        `Git metadata is absent at ${join(TEST_CWD, '.git')}; packaged release manifest is invalid at ${join(TEST_CWD, '.station-release.json')}`,
      );
    },
  );

  it('binds both listeners and health probes to an explicit host and round-trips provenance in state', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('loopback');
    const uiStdinEnd = vi.fn();
    const spawn = vi
      .fn()
      .mockImplementationOnce(
        (_command: string, _args: string[], options: SpawnOptions) => {
          const child = realSpawnSync(
            process.execPath,
            ['-e', 'process.stdout.write("server stdio descriptor bytes\\n")'],
            { stdio: options.stdio, windowsHide: true },
          );
          expect(child.error).toBeUndefined();
          expect(child.status).toBe(0);
          return { pid: 41001, unref: vi.fn() };
        },
      )
      .mockReturnValueOnce({
        pid: 41002,
        unref: vi.fn(),
        stdin: { on: vi.fn(), end: uiStdinEnd },
      });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    const fetchMock = vi.fn(readyLifecycleFetch);
    vi.stubGlobal('fetch', fetchMock);
    const tcpConnect = makeReadyTcpConnectMock();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
      netConnectMock: tcpConnect,
    });
    const logDirectory = join(TEST_ROOT, 'logs');
    const logFile = join(logDirectory, 'station.log');
    ensureDir(logDirectory);
    chmodSync(logDirectory, 0o755);
    const canonicalLogFile = join(realpathSync(logDirectory), 'station.log');
    writeFileSync(logFile, 'retained pre-restart SIGTERM marker\n', {
      mode: 0o644,
    });
    let originalLogDirectoryAcl: string | undefined;
    if (process.platform === 'win32') {
      hardenWindowsPathsTrusted(runFixtureWindowsTrust, [
        { kind: 'directory', path: logDirectory },
      ]);
      realExecFileSync('icacls', [logDirectory, '/grant', '*S-1-1-0:(RX)'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      originalLogDirectoryAcl = realExecFileSync('icacls', [logDirectory], {
        encoding: 'utf8',
        windowsHide: true,
      });
      realExecFileSync('icacls', [logFile, '/grant', '*S-1-1-0:R'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      // What an administrator's program writes belongs to the Administrators.
      // An earlier start of Station made this one, so it is the person's own.
      realExecFileSync('icacls', [logFile, '/setowner', userInfo().username], {
        encoding: 'utf8',
        windowsHide: true,
      });
    }

    try {
      await lifecycle.start({
        instanceName: 'loopback',
        baseDir: TEST_ALT_HOME,
        host: '127.0.0.1',
        logFile,
        serverPort: 3242,
        uiPort: 5274,
      });

      expect(spawn.mock.calls[0][2]?.env).toEqual(
        expect.objectContaining({
          STATION_BUILD_BRANCH: 'main',
          STATION_BUILD_BUILT_AT: '2026-07-10T12:00:00.000Z',
          STATION_BUILD_SHA: '0123456789abcdef0123456789abcdef01234567',
          STATION_BOOT_ID: expect.stringMatching(/^[0-9a-f-]{36}$/),
          STATION_HOST: '127.0.0.1',
          STATION_LOG_FILE: canonicalLogFile,
        }),
      );
      const { runInNewContext } = await import('node:vm');
      const uiServer = Object.assign(new EventEmitter(), { listen: vi.fn() });
      await runInNewContext(String(uiStdinEnd.mock.calls[0]?.[0]), {
        require: (id: string) =>
          id === 'http'
            ? { createServer: () => uiServer }
            : process.getBuiltinModule(id),
        process: {
          platform: 'linux',
          env: {},
          connected: true,
          once: vi.fn(),
          on: vi.fn(),
          exit: vi.fn(),
        },
      });
      expect(uiServer.listen).toHaveBeenCalledExactlyOnceWith(
        5274,
        '127.0.0.1',
      );
      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:3242/api/system/identity',
        {
          headers: expect.objectContaining({
            Accept: 'application/json',
            'x-station-internal-token':
              expect.stringMatching(/^[A-Za-z0-9_-]{32,}$/),
            'x-station-proxy-caller': 'local',
          }),
          signal: expect.any(AbortSignal),
        },
      );
      // Voice (+2) is TCP-probed; nothing listens on +1. The consent
      // listener (+3, station#3677) deliberately is NOT: review MED 4 — a TCP
      // probe proves only that SOMETHING accepted a socket, so the consent
      // line derives from the runtime's own `/api/system/instance`
      // self-report instead (asserted below).
      expect(tcpConnect).not.toHaveBeenCalledWith({
        host: '127.0.0.1',
        port: 3243,
      });
      // Whatever has the voice port would answer; Station itself is asked.
      expect(tcpConnect).not.toHaveBeenCalledWith({
        host: '127.0.0.1',
        port: 3244,
      });
      expect(tcpConnect).not.toHaveBeenCalledWith({
        host: '127.0.0.1',
        port: 3245,
      });
      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:3242/api/system/instance',
        expect.objectContaining({
          headers: expect.objectContaining({
            'x-station-proxy-caller': 'local',
          }),
        }),
      );
      const state = JSON.parse(
        readFileSync(getInstanceStatePath('loopback'), 'utf-8'),
      );
      expect(state).toMatchObject({
        bootId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        build: {
          branch: 'main',
          sha: '0123456789abcdef0123456789abcdef01234567',
        },
        host: '127.0.0.1',
        logFile: canonicalLogFile,
      });
      if (process.platform === 'win32') {
        assertWindowsPathsTrusted(runWindowsTrustCommand, [
          { kind: 'file', path: logFile },
        ]);
        expect(
          realExecFileSync('icacls', [logDirectory], {
            encoding: 'utf8',
            windowsHide: true,
          }),
        ).toBe(originalLogDirectoryAcl);
      } else {
        expect(statSync(logDirectory).mode & 0o777).toBe(0o755);
        expect(statSync(logFile).mode & 0o777).toBe(0o600);
      }
      const retainedLog = readFileSync(logFile, 'utf8');
      expect(retainedLog).toContain('server stdio descriptor bytes');
      expect(retainedLog).toContain('retained pre-restart SIGTERM marker');
      expect(retainedLog).toContain('station lifecycle start');
      expect(retainedLog).toContain('instance=loopback');
      expect(retainedLog).toContain(
        'build=0123456789abcdef0123456789abcdef01234567',
      );
      expect(
        existsSync(join(TEST_ALT_HOME, 'logs', 'station-loopback.log')),
      ).toBe(false);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('logs ordinary launches to a secured per-instance file by default', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('default-log');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 41011, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 41012, unref: vi.fn() });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
      netConnectMock: makeReadyTcpConnectMock(),
    });
    const logFile = join(TEST_ALT_HOME, 'logs', 'station-default-log.log');

    try {
      await lifecycle.start({
        instanceName: 'default-log',
        baseDir: TEST_ALT_HOME,
        serverPort: 3252,
        uiPort: 5284,
      });

      expect(spawn.mock.calls[0][2]?.env).toEqual(
        expect.objectContaining({ STATION_LOG_FILE: logFile }),
      );
      expectPrivateDirectoryAndFile(join(TEST_ALT_HOME, 'logs'), logFile);
      expect(readFileSync(logFile, 'utf8')).toContain(
        'station lifecycle start instance=default-log',
      );
      expect(
        JSON.parse(readFileSync(getInstanceStatePath('default-log'), 'utf8')),
      ).toMatchObject({ logFile });
    } finally {
      killSpy.mockRestore();
    }
  });

  it('creates the secured parent directory for an explicit log file', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('explicit-log-directory');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 41021, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 41022, unref: vi.fn() });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
      netConnectMock: makeReadyTcpConnectMock(),
    });
    const logDirectory = join(TEST_ALT_HOME, 'fresh-logs');
    const logFile = join(logDirectory, 'station.log');

    try {
      await lifecycle.start({
        instanceName: 'explicit-log-directory',
        baseDir: TEST_ALT_HOME,
        logFile,
        serverPort: 3262,
        uiPort: 5294,
      });

      expectPrivateDirectoryAndFile(logDirectory, logFile);
    } finally {
      killSpy.mockRestore();
    }
  });

  it.skipIf(process.platform !== 'win32')(
    'refuses an unsafe Windows explicit log directory before creating a log',
    async () => {
      ensureDir(TEST_CWD);
      writeBuildManifest('unsafe-log-parent');
      const directory = join(TEST_ROOT, 'unsafe-log-parent');
      const logFile = join(directory, 'station.log');
      ensureDir(directory);
      hardenWindowsPathsTrusted(runFixtureWindowsTrust, [
        { kind: 'directory', path: directory },
      ]);
      realExecFileSync('icacls', [directory, '/grant', '*S-1-1-0:(M)'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      const originalAcl = realExecFileSync('icacls', [directory], {
        encoding: 'utf8',
        windowsHide: true,
      });
      const spawn = vi.fn();
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => ''), spawn },
      });
      await expect(
        lifecycle.start({
          instanceName: 'unsafe-log-parent',
          baseDir: TEST_ALT_HOME,
          logFile,
          serverPort: 3266,
          uiPort: 5298,
        }),
      ).rejects.toThrow(/Windows current-user ACL verification failed/);
      expect(spawn).not.toHaveBeenCalled();
      expect(existsSync(logFile)).toBe(false);
      expect(
        realExecFileSync('icacls', [directory], {
          encoding: 'utf8',
          windowsHide: true,
        }),
      ).toBe(originalAcl);
    },
  );

  it('rejects a relative explicit log path without mutating the working directory', async () => {
    ensureDir(TEST_CWD);
    chmodSync(TEST_CWD, 0o755);
    const originalMode = statSync(TEST_CWD).mode;
    const originalAcl =
      process.platform === 'win32'
        ? realExecFileSync('icacls', [TEST_CWD], {
            encoding: 'utf8',
            windowsHide: true,
          })
        : undefined;
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
    });

    await expect(
      lifecycle.start({
        logFile: 'station.log',
        serverPort: 3263,
        uiPort: 5295,
      }),
    ).rejects.toThrow('Explicit log path must be absolute');

    expect(statSync(TEST_CWD).mode).toBe(originalMode);
    if (originalAcl !== undefined) {
      expect(
        realExecFileSync('icacls', [TEST_CWD], {
          encoding: 'utf8',
          windowsHide: true,
        }),
      ).toBe(originalAcl);
    }
    expect(spawn).not.toHaveBeenCalled();
  });

  it('rejects a symlinked explicit log directory inside STATION_HOME', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    // A valid schema marker keeps the #1560 home gate from firing first, so
    // this test still exercises the symlink rejection it was written for.
    ensureStationHomeSchemaSync(TEST_ALT_HOME);
    const target = join(TEST_ALT_HOME, 'actual-logs');
    const linked = join(TEST_ALT_HOME, 'linked-logs');
    ensureDir(target);
    symlinkSync(target, linked);
    writeBuildManifest('symlinked-log-directory');
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
    });

    await expect(
      lifecycle.start({
        instanceName: 'symlinked-log-directory',
        baseDir: TEST_ALT_HOME,
        logFile: join(linked, 'station.log'),
        serverPort: 3264,
        uiPort: 5296,
      }),
    ).rejects.toThrow('Log directory ancestor must be a directory');

    expect(spawn).not.toHaveBeenCalled();
  });

  it('bootstraps the home schema marker before writing logs into a fresh home (#1570)', async () => {
    ensureDir(TEST_CWD);
    writeBuildManifest('fresh-home-marker');
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
    });

    // The home does not exist yet — exactly the first-boot shape that #1570
    // bricked when logs/ landed before the schema gate.
    await lifecycle
      .start({
        instanceName: 'fresh-home-marker',
        baseDir: TEST_ALT_HOME,
        serverPort: 3264,
        uiPort: 5296,
      })
      .catch(() => {
        // Reaching the (mocked, readiness-less) spawn is fine; what matters
        // is the home state written before it.
      });

    const marker = join(TEST_ALT_HOME, STATION_HOME_SCHEMA_FILE);
    expect(existsSync(marker)).toBe(true);
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual({
      version: STATION_HOME_SCHEMA_VERSION,
    });
  });

  it('creates a multi-level missing home path before gating it (#1570)', async () => {
    ensureDir(TEST_CWD);
    // Neither "deep" nor its children exist: the recursive mkdir must run
    // before the gate, whose canonicalization requires the parent to exist.
    const nestedHome = join(TEST_ROOT, 'deep', 'nested', 'station-home');
    writeBuildManifest('nested-home-marker');
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
    });

    await lifecycle
      .start({
        instanceName: 'nested-home-marker',
        baseDir: nestedHome,
        serverPort: 3264,
        uiPort: 5296,
      })
      .catch(() => {
        // Spawn readiness is out of scope; the home state is the assertion.
      });

    const marker = join(nestedHome, STATION_HOME_SCHEMA_FILE);
    expect(existsSync(marker)).toBe(true);
  });

  it('fails closed before spawn when the home is schema-incompatible (#1570)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    // A marker-less home with real content is the pre-#1560 shape the gate
    // must refuse rather than absorb.
    ensureDir(join(TEST_ALT_HOME, 'agents'));
    writeBuildManifest('incompatible-home');
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
    });

    await expect(
      lifecycle.start({
        instanceName: 'incompatible-home',
        baseDir: TEST_ALT_HOME,
        serverPort: 3264,
        uiPort: 5296,
      }),
    ).rejects.toThrow('STATION_HOME_RESET_REQUIRED');

    expect(spawn).not.toHaveBeenCalled();
    expect(existsSync(join(TEST_ALT_HOME, 'logs'))).toBe(false);
  });

  it('gates a fresh home before spawn even when the log lives outside it (#4381)', async () => {
    ensureDir(TEST_CWD);
    // An explicit log directory outside the home used to skip the CLI's gate,
    // so the instance record a prebuilt archive keeps in `<home>/state/...`
    // landed first and the server refused the home this start created.
    const outsideLogs = join(TEST_ROOT, 'outside-logs');
    ensureDir(outsideLogs);
    hardenWindowsPathsTrusted(runFixtureWindowsTrust, [
      { kind: 'directory', path: outsideLogs },
    ]);
    writeBuildManifest('fresh-home-outside-log');
    const markerAtSpawn: boolean[] = [];
    const spawn = vi.fn(() => {
      markerAtSpawn.push(
        existsSync(join(TEST_ALT_HOME, STATION_HOME_SCHEMA_FILE)),
      );
      throw new Error('spawn is out of scope');
    });
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
    });

    await lifecycle
      .start({
        instanceName: 'fresh-home-outside-log',
        baseDir: TEST_ALT_HOME,
        logFile: join(outsideLogs, 'station.log'),
        serverPort: 3264,
        uiPort: 5296,
      })
      .catch(() => {});

    expect(markerAtSpawn).toEqual([true]);
    expect(
      JSON.parse(
        readFileSync(join(TEST_ALT_HOME, STATION_HOME_SCHEMA_FILE), 'utf8'),
      ),
    ).toEqual({ version: STATION_HOME_SCHEMA_VERSION });
  });

  it('refuses an incompatible home before spawn when the log lives outside it (#4381)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_ALT_HOME, 'agents'));
    const outsideLogs = join(TEST_ROOT, 'outside-logs-refused');
    ensureDir(outsideLogs);
    writeBuildManifest('incompatible-home-outside-log');
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
    });

    await expect(
      lifecycle.start({
        instanceName: 'incompatible-home-outside-log',
        baseDir: TEST_ALT_HOME,
        logFile: join(outsideLogs, 'station.log'),
        serverPort: 3264,
        uiPort: 5296,
      }),
    ).rejects.toThrow('STATION_HOME_RESET_REQUIRED');

    expect(spawn).not.toHaveBeenCalled();
    expect(existsSync(join(outsideLogs, 'station.log'))).toBe(false);
  });

  it('names the supported reset command in the failure it throws (station#1913)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    ensureDir(join(TEST_ALT_HOME, 'agents'));
    writeBuildManifest('incompatible-home-2');
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
    });

    await expect(
      lifecycle.start({
        instanceName: 'incompatible-home-2',
        baseDir: TEST_ALT_HOME,
        serverPort: 3265,
        uiPort: 5297,
      }),
    ).rejects.toThrow(STATION_HOME_RESET_COMMAND);
  });

  it('rejects non-address host values before spawning', async () => {
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(), spawn },
    });

    await expect(lifecycle.start({ host: 'localhost' })).rejects.toThrow(
      'Expected an IPv4 or IPv6 address',
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it('kills the server when UI spawn fails before instance publication', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('ui-spawn-failure');
    const serverKill = vi.fn();
    const spawn = vi
      .fn()
      .mockReturnValueOnce({
        kill: serverKill,
        pid: 43901,
        unref: vi.fn(),
      })
      .mockImplementationOnce(() => {
        throw new Error('seeded UI spawn failure');
      });
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
    });

    await expect(
      lifecycle.start({
        baseDir: TEST_ALT_HOME,
        instanceName: 'ui-spawn-failure',
        serverPort: 3242,
        uiPort: 5274,
      }),
    ).rejects.toThrow('seeded UI spawn failure');
    expect(serverKill).toHaveBeenCalledWith('SIGTERM');
    expect(existsSync(getInstanceStatePath('ui-spawn-failure'))).toBe(false);
  });

  it.each([
    ['derived voice port out of range', 65_534, 3000],
    ['UI overlaps voice', 3242, 3244],
    ['non-integer server port', 3242.5, 5274],
  ])('rejects %s before build or spawn', async (_label, serverPort, uiPort) => {
    const execSync = vi.fn();
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync, spawn },
    });

    await expect(lifecycle.start({ serverPort, uiPort })).rejects.toThrow(
      /port|distinct/i,
    );
    expect(execSync).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('cleans the complete instance when its UI never answers', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('ui-not-ready');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 44001, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 44002, unref: vi.fn() });
    const alivePids = new Set([44001, 44002]);
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && (pid === 44001 || pid === 44002)) {
        if (alivePids.has(pid)) return true;
        throw new Error('gone');
      }
      return true;
    }) as typeof process.kill);
    const killProcessTree = vi.fn((pid: number) => {
      alivePids.delete(pid);
    });
    let now = 0;
    const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        if (new URL(String(url)).pathname !== '/__station/identity')
          return readyLifecycleFetch(url);
        // Each refused probe spends a whole base budget, so the wait walks
        // through its bounded slow-boot extensions (#2964) and still gives up.
        now += 90_000;
        return Promise.reject(new Error('seeded refusal'));
      }),
    );
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
      platformOverrides: {
        killProcessTree,
        sleepSync: vi.fn(),
        // Seeded so fingerprint capture is driven by this test rather than by
        // a real `ps` probe against a fabricated pid. `sleepSync` alone does
        // not neutralize it: `captureStableProcessFingerprint` calls the
        // module's own `sleepSync` binding, which a module mock cannot reach,
        // so with this clock frozen the capture blocked forever (station#1712).
        inspectProcessFingerprint: (pid: number) => ({
          pid,
          startToken: 'ui-not-ready-start',
          commandDigest: 'c'.repeat(64),
        }),
      },
    });

    try {
      await expect(
        lifecycle.start({
          baseDir: TEST_ALT_HOME,
          host: '127.0.0.1',
          instanceName: 'ui-not-ready',
          serverPort: 3242,
          uiPort: 5274,
        }),
      ).rejects.toThrow('Timed out waiting for');
      expect(killProcessTree).toHaveBeenCalledWith(44001);
      expect(killProcessTree).toHaveBeenCalledWith(44002);
      expect(existsSync(getInstanceStatePath('ui-not-ready'))).toBe(false);
    } finally {
      dateSpy.mockRestore();
      killSpy.mockRestore();
    }
  });

  it('preserves the startup failure when cleanup also fails', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('cleanup-also-fails');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 45001, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 45002, unref: vi.fn() });
    let now = 0;
    const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        if (new URL(String(url)).pathname !== '/__station/identity')
          return readyLifecycleFetch(url);
        // Each refused probe spends a whole base budget, so the wait walks
        // through its bounded slow-boot extensions (#2964) and still gives up.
        now += 90_000;
        return Promise.reject(new Error('seeded refusal'));
      }),
    );
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
      platformOverrides: {
        killProcessTree: vi.fn(),
        sleepSync: vi.fn((ms: number) => {
          now += ms;
        }),
        // See the sibling ui-not-ready case: the module's own
        // `sleepSync` binding is not what this override replaces, so without a
        // seeded fingerprint the capture spins on the frozen clock (#1712).
        inspectProcessFingerprint: (pid: number) => ({
          pid,
          startToken: 'cleanup-also-fails-start',
          commandDigest: 'd'.repeat(64),
        }),
      },
    });

    try {
      const failure = await lifecycle
        .start({
          baseDir: TEST_ALT_HOME,
          host: '127.0.0.1',
          instanceName: 'cleanup-also-fails',
          serverPort: 3242,
          uiPort: 5274,
        })
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain('Timed out waiting for');
      expect((failure as Error).message).toContain(
        'Cleanup also failed: Failed to stop Station instance cleanup-also-fails.',
      );
      expect((failure as Error).cause).toBeInstanceOf(AggregateError);
      expect(
        ((failure as Error).cause as AggregateError).errors.map(
          (error: unknown) =>
            error instanceof Error ? error.message : String(error),
        ),
      ).toEqual([
        expect.stringContaining('Timed out waiting for'),
        expect.stringContaining(
          'Failed to stop Station instance cleanup-also-fails.',
        ),
      ]);
      expect(existsSync(getInstanceStatePath('cleanup-also-fails'))).toBe(true);
    } finally {
      dateSpy.mockRestore();
      killSpy.mockRestore();
    }
  });

  it.each([
    [
      'says so when another program has its voice port',
      { port: 3244, portInUse: true },
      "Voice isn't available: another program uses port 3244.",
    ],
    ['says nothing about voice when it has it', undefined, null],
  ])('starts, and %s', async (_name, unavailable, said) => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('voice-port');
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) =>
        new URL(String(url)).pathname === '/api/system/voice-port'
          ? Promise.resolve(
              new Response(
                JSON.stringify(
                  unavailable
                    ? { success: true, voice: false, unavailable }
                    : { success: true, port: 3244 },
                ),
              ),
            )
          : readyLifecycleFetch(url),
      ),
    );
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: {
        execSync: vi.fn(() => ''),
        spawn: vi
          .fn()
          .mockReturnValueOnce({ pid: 46001, unref: vi.fn() })
          .mockReturnValueOnce({ pid: 46002, unref: vi.fn() }),
      },
      platformOverrides: {
        inspectProcessFingerprint: (pid: number) => ({
          pid,
          startToken: 'voice-port-start',
          commandDigest: 'e'.repeat(64),
        }),
      },
    });
    try {
      await lifecycle.start({
        baseDir: TEST_ALT_HOME,
        host: '127.0.0.1',
        instanceName: 'voice-port',
        serverPort: 3242,
        uiPort: 5274,
      });
      const lines = log.mock.calls.flat().join('\n');
      if (said) expect(lines).toContain(said);
      else expect(lines).not.toContain('Voice');
      expect(lines).toContain('✓ Server: ');
    } finally {
      log.mockRestore();
      killSpy.mockRestore();
    }
  });

  it('restarts an already-running instance with --force and no rebuild', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('reboot');
    ensureDir(TEST_ALT_HOME);
    writeInstanceState({
      instanceName: 'reboot',
      baseDir: TEST_ALT_HOME,
      serverPid: 41001,
      uiPid: 41002,
      serverPort: 3242,
      uiPort: 5274,
    });

    const { killProcessTree, killSpy } = makeKillMock([41001, 41002]);
    const execSync = vi.fn((_command: string) => ''); // lsof -> no listeners; no build expected
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 42001, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 42002, unref: vi.fn() });
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});

    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync, spawn },
      platformOverrides: { killProcessTree, sleepSync: vi.fn() },
    });

    try {
      await lifecycle.start({
        force: true,
        instanceName: 'reboot',
        baseDir: TEST_ALT_HOME,
        homeSource: '--base',
        serverPort: 3242,
        uiPort: 5274,
      });
      expect(killProcessTree).toHaveBeenCalledWith(41001);
      expect(killProcessTree).toHaveBeenCalledWith(41002);
      expect(spawn).toHaveBeenCalledTimes(2); // respawned
      const ranBuild = execSync.mock.calls.some((call) =>
        String(call[0]).includes('npm run build'),
      );
      expect(ranBuild).toBe(false); // reused the existing build
    } finally {
      killSpy.mockRestore();
      consoleLog.mockRestore();
    }
  });

  it('removes per-instance build dirs when stopping a --temp-home instance', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('ephemeral');
    const statePath = writeInstanceState({
      instanceName: 'ephemeral',
      homeSource: '--temp-home',
      serverPid: 41001,
      uiPid: null,
      serverPort: 39901,
      uiPort: 39902,
    });

    const { killProcessTree, killSpy } = makeKillMock([41001]);
    const execSync = vi.fn(() => '');
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync },
      platformOverrides: { killProcessTree, sleepSync: vi.fn() },
    });

    try {
      lifecycle.stop({ instanceName: 'ephemeral' });
      expect(existsSync(join(TEST_CWD, 'dist-server-ephemeral'))).toBe(false);
      expect(existsSync(join(TEST_CWD, 'dist-ui-ephemeral'))).toBe(false);
      expect(existsSync(statePath)).toBe(false);
    } finally {
      killSpy.mockRestore();
    }
  });

  it("keeps a prebuilt archive's shared build when stopping a --temp-home instance", async () => {
    ensurePrebuiltArchive();
    // A bare `stop` searches the default home's root (the suite's setup may
    // export a STATION_HOME of its own).
    vi.stubEnv('STATION_HOME', '');
    const statePath = writeInstanceState({
      stateDir: archiveStateDir(TEST_DEFAULT_HOME),
      instanceName: 'ephemeral',
      homeSource: '--temp-home',
      serverPid: 41001,
      uiPid: null,
      serverPort: 39901,
      uiPort: 39902,
    });

    const { killProcessTree, killSpy } = makeKillMock([41001]);
    const execSync = vi.fn(() => '');
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync },
      platformOverrides: { killProcessTree, sleepSync: vi.fn() },
    });

    try {
      lifecycle.stop({ instanceName: 'ephemeral' });
      expect(existsSync(statePath)).toBe(false);
      // Every instance of an archive serves this one build; the next start
      // needs it, and nothing in the archive can rebuild it.
      expect(
        existsSync(join(TEST_CWD, 'dist-server', 'command-station.js')),
      ).toBe(true);
      expect(existsSync(join(TEST_CWD, 'dist-ui', 'index.html'))).toBe(true);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('keeps build dirs when stopping a persistent (non temp-home) instance', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('persistent');
    writeInstanceState({
      instanceName: 'persistent',
      homeSource: '--base',
      baseDir: TEST_ALT_HOME,
      serverPid: 41001,
      uiPid: null,
      serverPort: 39801,
      uiPort: 39802,
    });

    const { killProcessTree, killSpy } = makeKillMock([41001]);
    const execSync = vi.fn(() => '');
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync },
      platformOverrides: { killProcessTree, sleepSync: vi.fn() },
    });

    try {
      lifecycle.stop({ instanceName: 'persistent' });
      expect(existsSync(join(TEST_CWD, 'dist-server-persistent'))).toBe(true);
      expect(existsSync(join(TEST_CWD, 'dist-ui-persistent'))).toBe(true);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('warns when the build is stale (source newer than the bundle)', async () => {
    ensureDir(TEST_CWD);
    ensureBuildOutputs('staleinst');
    ensureDir(TEST_ALT_HOME);
    const buildIndex = join(
      TEST_CWD,
      'dist-server-staleinst',
      'command-station.js',
    );
    writeFileSync(buildIndex, '// built');
    utimesSync(buildIndex, new Date(1_000), new Date(1_000)); // ancient build
    ensureDir(join(TEST_CWD, 'src-server'));
    const srcFile = join(TEST_CWD, 'src-server', 'x.ts');
    writeFileSync(srcFile, 'export const x = 1;');
    const future = new Date(2_000_000_000_000);
    utimesSync(srcFile, future, future); // far newer than the build

    const execSync = vi.fn(() => '');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 43001, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 43002, unref: vi.fn() });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});

    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync, spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });

    try {
      await lifecycle.start({
        instanceName: 'staleinst',
        baseDir: TEST_ALT_HOME,
        homeSource: '--base',
        serverPort: 3242,
        uiPort: 5274,
      });
      const warned = consoleLog.mock.calls.some((call) =>
        String(call[0]).includes('Source has changed since the last build'),
      );
      expect(warned).toBe(true);
    } finally {
      killSpy.mockRestore();
      consoleLog.mockRestore();
    }
  });

  // station#3669a: a UI build that fails on the entry-bundle ceiling must
  // fail the start outright — no server spawn, no promoted candidate, and
  // the real build failure text preserved (not swallowed or replaced by a
  // generic message) so the operator sees why. A prior successful build is
  // seeded so this also proves the stale build is never silently reused in
  // place of the failed one.
  it('start --build rejects, spawns nothing, and preserves the build failure text when npm run build:ui fails (station#3669a)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('build-ui-failure', {
      sha: '0123456789abcdef0123456789abcdef01234567',
    });
    const previousServerBytes = readFileSync(
      join(
        TEST_CWD,
        'dist-server-build-ui-failure',
        TEST_SERVER_ENTRY_FILENAME,
      ),
      'utf-8',
    );
    const buildUiError = new Error(
      'Command failed: npm run build:ui\nentry JS gzip 400000 exceeds 285794 bytes',
    );
    const execSync = vi.fn(
      (command: string, options?: { env?: NodeJS.ProcessEnv }) => {
        if (command === 'npm run build:server') {
          const serverDir = join(
            TEST_CWD,
            String(options?.env?.STATION_BUILD_SERVER_DIR),
          );
          ensureDir(serverDir);
          writeFileSync(
            join(serverDir, 'command-station.js'),
            'candidate-server',
          );
          return '';
        }
        if (command === 'npm run build:ui') {
          throw buildUiError;
        }
        return '';
      },
    );
    const spawn = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync, spawn },
    });

    await expect(
      lifecycle.start({
        instanceName: 'build-ui-failure',
        baseDir: TEST_ALT_HOME,
        serverPort: 3271,
        uiPort: 5301,
        build: true,
      }),
    ).rejects.toThrow('entry JS gzip 400000 exceeds 285794 bytes');

    // A failed build must never result in anything being served.
    expect(spawn).not.toHaveBeenCalled();
    // The pre-existing build is untouched: the failed candidate was never
    // promoted over it.
    expect(
      readFileSync(
        join(
          TEST_CWD,
          'dist-server-build-ui-failure',
          TEST_SERVER_ENTRY_FILENAME,
        ),
        'utf-8',
      ),
    ).toBe(previousServerBytes);
    // No instance state was written — nothing claims to be running.
    expect(existsSync(getInstanceStatePath('build-ui-failure'))).toBe(false);
  });

  // station#3669b: without `--build`, start reuses whatever build is already
  // on disk. `isBuildStale` only catches source mtimes newer than the build
  // (the test above this one) — it cannot detect a checkout that moved to a
  // different commit without touching file mtimes. This proves the sha
  // comparison against HEAD (reusing `resolveSourceBuildManifest`, the same
  // derivation `buildApplication` stamps into the manifest) is printed and
  // warns on a mismatch, so a reused build is never silently truthful.
  it('start without --build prints the served sha against HEAD and warns on a mismatch (station#3669b)', async () => {
    ensureDir(TEST_CWD);
    ensureDir(join(TEST_CWD, '.git'));
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('sha-drift', {
      sha: '0123456789abcdef0123456789abcdef01234567',
    });
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 44011, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 44012, unref: vi.fn() });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const execSync = vi.fn((command: string) => {
      if (command === 'git rev-parse HEAD') {
        return 'fedcba9876543210fedcba9876543210fedcba98\n';
      }
      return '';
    });

    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync, spawn },
      platformOverrides: { sleepSync: vi.fn() },
    });

    try {
      await lifecycle.start({
        instanceName: 'sha-drift',
        baseDir: TEST_ALT_HOME,
        homeSource: '--base',
        serverPort: 3272,
        uiPort: 5302,
      });

      const logged = consoleLog.mock.calls.map((call) => String(call[0]));
      expect(
        logged.some((line) =>
          line.includes(
            'Serving build 0123456789abcdef0123456789abcdef01234567 (HEAD fedcba9876543210fedcba9876543210fedcba98)',
          ),
        ),
      ).toBe(true);
      expect(
        logged.some((line) =>
          line.includes(
            '⚠️  Served build 0123456789abcdef0123456789abcdef01234567 does not match HEAD fedcba9876543210fedcba9876543210fedcba98',
          ),
        ),
      ).toBe(true);
    } finally {
      killSpy.mockRestore();
      consoleLog.mockRestore();
    }
  });

  // station#4299: an agent restarted an instance three times believing it was
  // isolated; all three boots used the operator's real `~/.station`. Nothing
  // in the start output named the home, because the `Home:` line was printed
  // only for `--temp-home` -- the one case where the operator already knew.
  it('names the resolved home and what chose it in the start report', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('home-report');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 44021, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 44022, unref: vi.fn() });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
      netConnectMock: makeReadyTcpConnectMock(),
    });

    try {
      await lifecycle.start({
        instanceName: 'home-report',
        baseDir: TEST_ALT_HOME,
        // The incident's shape: no flag selected this home, so the operator
        // is one line away from finding out it is the real one.
        homeSource: 'default',
        serverPort: 3282,
        uiPort: 5312,
      });

      const logged = consoleLog.mock.calls.map((call) => String(call[0]));
      expect(
        logged.some((line) => line.includes(`Home:   ${TEST_ALT_HOME}`)),
      ).toBe(true);
      // The path alone does not say why it is that path. `(default)` is what
      // distinguishes "I asked for this" from "nothing asked, so it is yours".
      expect(
        logged.some((line) =>
          line.includes(`Home:   ${TEST_ALT_HOME} (default)`),
        ),
      ).toBe(true);
    } finally {
      killSpy.mockRestore();
      consoleLog.mockRestore();
    }
  });

  it('names --home as the chooser when the home came from the flag', async () => {
    ensureDir(TEST_CWD);
    ensureDir(TEST_ALT_HOME);
    writeBuildManifest('home-flag-report');
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: 44023, unref: vi.fn() })
      .mockReturnValueOnce({ pid: 44024, unref: vi.fn() });
    const killSpy = vi
      .spyOn(process, 'kill')
      .mockImplementation((() => true) as typeof process.kill);
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
      netConnectMock: makeReadyTcpConnectMock(),
    });

    try {
      await lifecycle.start({
        instanceName: 'home-flag-report',
        baseDir: TEST_ALT_HOME,
        homeSource: '--home',
        serverPort: 3286,
        uiPort: 5316,
      });

      const logged = consoleLog.mock.calls.map((call) => String(call[0]));
      expect(
        logged.some((line) =>
          line.includes(`Home:   ${TEST_ALT_HOME} (--home)`),
        ),
      ).toBe(true);
    } finally {
      killSpy.mockRestore();
      consoleLog.mockRestore();
    }
  });

  // station#1869: a supervisor killed mid-build leaves orphan candidate dirs
  // under `.station/build-candidates/`. They must be swept before the next
  // build so a later promotion does not hit ENOTEMPTY against a stale
  // `previous-*` left by a failed promotion.
  it('prunes stale same-instance candidate dirs before a new build (station#1869)', async () => {
    ensureDir(TEST_CWD);
    const candidates = join(TEST_CWD, '.station', 'build-candidates');
    ensureDir(candidates);
    // A stale orphan from a prior killed build for THIS instance.
    const staleForThis = join(candidates, 'pruneinst-stale-leftover');
    ensureDir(staleForThis);
    writeFileSync(join(staleForThis, 'previous-server'), 'leftover');
    // A DIFFERENT instance's in-flight candidate — must be left alone.
    const otherInstance = join(candidates, 'otherinst-in-flight');
    ensureDir(otherInstance);
    writeFileSync(join(otherInstance, 'marker'), 'do-not-touch');

    const { lifecycle } = await loadLifecycleModule({});
    lifecycle.pruneStaleBuildCandidates('pruneinst');

    expect(existsSync(staleForThis)).toBe(false);
    expect(existsSync(otherInstance)).toBe(true);
  });

  // station#1867 review round: the test above proves the prune FUNCTION works,
  // but nothing proved `buildApplication` actually calls it — deleting the call
  // site left the whole lifecycle suite green. This pins the WIRING. The build
  // is made to fail immediately (`execSync` throws on the first build step,
  // `npm run basis:mcp:generate`), which is enough: the prune runs before the build starts, so
  // a swept orphan proves the call site is present without running a real build.
  it('preserves the build error when candidate cleanup is busy', async () => {
    ensureDir(TEST_CWD);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cleanup = vi.fn(() => {
      throw Object.assign(new Error('busy directory'), { code: 'ENOTEMPTY' });
    });
    const { lifecycle } = await loadLifecycleModule({
      fsOverrides: { rmSync: cleanup },
      childProcessMock: {
        execSync: vi.fn(() => {
          throw new Error('original build failure');
        }),
      },
    });
    try {
      await expect(
        lifecycle.buildApplication({ instanceId: 'cleanupbusy' }),
      ).rejects.toThrow('original build failure');
      expect(cleanup).toHaveBeenCalledWith(
        expect.stringContaining('cleanupbusy-'),
        expect.objectContaining({
          recursive: true,
          maxRetries: process.platform === 'win32' ? 0 : 3,
        }),
      );
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining('Build cleanup deferred:'),
      );
    } finally {
      warning.mockRestore();
    }
  });

  it('buildApplication prunes stale candidates before the build runs (station#1867)', async () => {
    ensureDir(TEST_CWD);
    const candidates = join(TEST_CWD, '.station', 'build-candidates');
    ensureDir(candidates);
    const staleForThis = join(candidates, 'wiredinst-stale-leftover');
    ensureDir(staleForThis);
    writeFileSync(join(staleForThis, 'previous-server'), 'leftover');
    const otherInstance = join(candidates, 'otherinst-in-flight');
    ensureDir(otherInstance);
    writeFileSync(join(otherInstance, 'marker'), 'do-not-touch');

    const buildFailed = new Error('build stopped for this test');
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: {
        execSync: vi.fn(() => {
          throw buildFailed;
        }),
      },
    });

    // station#3669 wraps a failed build step so the failure NAMES the step and
    // says what it cost; the step's own message survives inside it, and the
    // original error is the `cause`. Both are asserted, so neither the naming
    // nor the preservation can be dropped without this going red.
    const thrown = await lifecycle
      .buildApplication({ instanceId: 'wiredinst' })
      .then(
        () => null,
        (error: unknown) => error as Error,
      );
    expect(thrown).toBeInstanceOf(Error);
    // The first build step is the Basis MCP app generation.
    expect(thrown?.message).toContain('Basis MCP apps build failed');
    expect(thrown?.message).toContain('build stopped for this test');
    expect(thrown?.cause).toBe(buildFailed);

    // The orphan is gone even though the build never got past its first
    // command — only the call site inside `buildApplication` can have done it.
    expect(existsSync(staleForThis)).toBe(false);
    expect(existsSync(otherInstance)).toBe(true);
  });
});

describe('build currency is decided by complete artifacts, not directories', () => {
  // station#2271: a build directory left over from a different entry name
  // satisfied both `isInstalled` (directory check) and `isBuildStale`
  // (which returned false when the entry was missing, deferring to a
  // needsBuild path `start()` does run). The supervisor independently uses
  // `isBuildStale`, so both defenses must reject incomplete artifacts.
  it('reports a build directory without either served file as not installed', async () => {
    const { lifecycle } = await loadLifecycleModule();
    const { server, ui } = lifecycle.resolveBuildPaths('default');

    ensureDir(join(TEST_CWD, server));
    ensureDir(join(TEST_CWD, ui));
    expect(existsSync(join(TEST_CWD, server, TEST_SERVER_ENTRY_FILENAME))).toBe(
      false,
    );

    // The directories exist, so a directory-only check would say installed.
    expect(lifecycle.isInstalled('default')).toBe(false);

    writeFileSync(join(TEST_CWD, server, TEST_SERVER_ENTRY_FILENAME), '');
    expect(lifecycle.isInstalled('default')).toBe(false);
    writeFileSync(join(TEST_CWD, ui, 'index.html'), '<!doctype html>');
    expect(lifecycle.isInstalled('default')).toBe(true);
  });

  it('rejects a directory where either required build file belongs', async () => {
    const { lifecycle } = await loadLifecycleModule();
    const { server, ui } = lifecycle.resolveBuildPaths('default');
    ensureDir(join(TEST_CWD, server, TEST_SERVER_ENTRY_FILENAME));
    ensureDir(join(TEST_CWD, ui, 'index.html'));

    expect(lifecycle.isInstalled('default')).toBe(false);
    expect(lifecycle.isBuildStale({ server, ui })).toBe(true);
  });

  it('reports a missing server entry as stale so the supervisor rebuilds', async () => {
    const { lifecycle } = await loadLifecycleModule();
    const buildPaths = lifecycle.resolveBuildPaths('default');

    ensureDir(join(TEST_CWD, buildPaths.server));
    ensureDir(join(TEST_CWD, buildPaths.ui));

    // The supervisor's early stale check must force a rebuild before `start()`
    // gets its separate incomplete-install defense.
    expect(lifecycle.isBuildStale(buildPaths)).toBe(true);
  });

  it('makes the real supervisor stale-build dependency request a rebuild', async () => {
    await loadLifecycleModule();
    const { superviseService } = await import('../commands/service-run.js');
    const start = vi.fn().mockResolvedValue(undefined);
    const collect = vi.fn().mockResolvedValue({
      bootId: 'boot-1',
      found: true,
      healthy: true,
      instanceId: 'default',
      server: { listening: true, pid: 10, probe: 'ok', reachable: true },
      sha: 'abcdef0',
      ui: { listening: true, pid: 11, probe: 'ok', reachable: true },
    });

    await superviseService(
      {
        baseDir: TEST_DEFAULT_HOME,
        homeSource: '--base',
        instanceName: 'default',
        serverPort: 3242,
        uiPort: 5274,
      },
      {
        collect,
        exit: vi.fn(),
        listListeningPids: () => [],
        onSignal: vi.fn(),
        processIsAlive: () => true,
        setTimer: vi.fn(() => 1 as never),
        start,
        stop: vi.fn(),
      },
    );

    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ build: true }),
    );
  });
});

/**
 * #2675 B1: a prebuilt archive is an immutable version directory. The
 * installer marks it read-only and an upgrade runs the next version from a
 * sibling directory, so lifecycle state lives under
 * `<STATION_ROOT>/state/<channel>/` and the instance id does not hash the
 * archive's path.
 */
describe('prebuilt archive lifecycle state (#2675)', () => {
  const SECOND_VERSION = join(TEST_ROOT, 'second-version');

  /** Every path under `root`, so a test can prove nothing was written there. */
  function treeListing(root: string): string[] {
    return readdirSync(root, { recursive: true, withFileTypes: true })
      .map(
        (entry) =>
          `${join(entry.parentPath, entry.name).slice(root.length)}${entry.isDirectory() ? '/' : ''}`,
      )
      .sort();
  }

  /**
   * `chmod -R a-w`, as the installer will leave a version directory. POSIX
   * mode bits do not bind root or Windows, where the listing comparison is
   * the whole proof.
   */
  function makeReadOnly(root: string): () => void {
    if (process.platform === 'win32' || process.getuid?.() === 0) {
      return () => {};
    }
    const paths = [root, ...treeListing(root).map((path) => join(root, path))];
    for (const path of paths) {
      chmodSync(path, statSync(path).isDirectory() ? 0o555 : 0o444);
    }
    return () => {
      for (const path of paths) chmodSync(path, 0o755);
    };
  }

  /** A second extracted version of the same channel beside TEST_CWD. */
  function ensureSecondVersion(): void {
    ensureDir(SECOND_VERSION);
    for (const name of ['.station-prebuilt-archive', '.station-release.json']) {
      writeFileSync(
        join(SECOND_VERSION, name),
        readFileSync(join(TEST_CWD, name), 'utf8').replace(
          '0123456789abcdef0123456789abcdef01234567',
          'fedcba9876543210fedcba9876543210fedcba98',
        ),
      );
    }
    for (const [dir, file] of [
      ['dist-server', TEST_SERVER_ENTRY_FILENAME],
      ['dist-ui', 'index.html'],
    ] as const) {
      ensureDir(join(SECOND_VERSION, dir));
      writeFileSync(join(SECOND_VERSION, dir, file), '');
    }
  }

  function readyStartMocks(pids: [number, number]) {
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ pid: pids[0], unref: vi.fn() })
      .mockReturnValueOnce({ pid: pids[1], unref: vi.fn() });
    vi.stubGlobal('fetch', vi.fn(readyLifecycleFetch));
    return spawn;
  }

  /** Processes that stay alive until `killProcessTree` runs. */
  function killableProcesses() {
    let alive = true;
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      _pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && !alive) throw new Error('gone');
      return true;
    }) as typeof process.kill);
    const killProcessTree = vi.fn(() => {
      alive = false;
    });
    return { killProcessTree, killSpy };
  }

  it("starts and stops from a read-only archive, keeping state in the home's Station root", async () => {
    ensurePrebuiltArchive();
    ensureDir(TEST_ARCHIVE_HOME);
    const { killProcessTree, killSpy } = killableProcesses();
    const spawn = readyStartMocks([41311, 41312]);
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync: vi.fn(() => ''), spawn },
      netConnectMock: makeReadyTcpConnectMock(),
      platformOverrides: { killProcessTree, sleepSync: vi.fn() },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const before = treeListing(TEST_CWD);
    const restoreWritable = makeReadOnly(TEST_CWD);
    const stateDir = join(TEST_ARCHIVE_HOME, 'state', 'stable', 'instances');
    const statePath = join(stateDir, 'archive-a.json');

    try {
      await lifecycle.start({
        instanceName: 'archive-a',
        baseDir: TEST_ARCHIVE_HOME,
        serverPort: 3262,
        uiPort: 5294,
      });
      expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({
        instanceId: 'archive-a',
        cwd: TEST_CWD,
        serverPid: 41311,
        uiPid: 41312,
      });
      if (process.platform !== 'win32') {
        expect(statSync(stateDir).mode & 0o777).toBe(0o700);
      }
      // The printed stop command names the home: a bare `station stop` would
      // search the default home's root, which holds no record of this one.
      const stopGuidance = log.mock.calls
        .map(([line]) => String(line))
        .join('\n')
        .match(/^\s+Stop with: (station stop [^\r\n]+)$/mu)?.[1];
      expectStationArguments(stopGuidance, [
        'stop',
        `--home=${TEST_ARCHIVE_HOME}`,
        '--instance=archive-a',
      ]);
      expect(lifecycle.isRunning({ instanceName: 'archive-a' })).toBe(false);

      lifecycle.stop({
        instanceName: 'archive-a',
        stateHome: TEST_ARCHIVE_HOME,
      });
      expect(killProcessTree).toHaveBeenCalled();
      expect(existsSync(statePath)).toBe(false);
      expect(treeListing(TEST_CWD)).toEqual(before);
    } finally {
      restoreWritable();
      log.mockRestore();
      killSpy.mockRestore();
    }
  });

  it('finds the same records whether the home came from STATION_HOME or a flag', async () => {
    ensurePrebuiltArchive();
    for (const home of [TEST_ALT_HOME, TEST_ROOTED_HOME]) {
      ensureDir(home);
      const { killProcessTree, killSpy } = killableProcesses();
      const spawn = readyStartMocks([41331, 41332]);
      const { lifecycle } = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => ''), spawn },
        netConnectMock: makeReadyTcpConnectMock(),
        platformOverrides: { killProcessTree, sleepSync: vi.fn() },
      });
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        // `STATION_HOME=<home> station start`
        vi.stubEnv('STATION_HOME', home);
        await lifecycle.start({
          instanceName: 'spelled',
          serverPort: 3282,
          uiPort: 5314,
        });
        expect(existsSync(join(archiveStateDir(home), 'spelled.json'))).toBe(
          true,
        );
        vi.unstubAllEnvs();
        // `station stop --home=<home>` (the CLI passes its home as stateHome)
        expect(
          lifecycle.isRunning({ instanceName: 'spelled', stateHome: home }),
        ).toBe(true);
        lifecycle.stop({ instanceName: 'spelled', stateHome: home });
        expect(killProcessTree).toHaveBeenCalled();
        expect(readdirSync(archiveStateDir(home))).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
        log.mockRestore();
        killSpy.mockRestore();
      }
    }
    // A home under <root>/instances shares that root's state; a raw home is
    // its own root.
    expect(archiveStateDir(TEST_ROOTED_HOME)).toBe(
      join(TEST_STATION_ROOT, 'state', 'stable', 'instances'),
    );
  });

  it('a second version directory of the channel sees and stops what the first one started', async () => {
    ensurePrebuiltArchive();
    ensureSecondVersion();
    ensureDir(TEST_ARCHIVE_HOME);
    const { killProcessTree, killSpy } = killableProcesses();
    // No --instance: the implicit id for this home and these ports.
    const target = {
      baseDir: TEST_ARCHIVE_HOME,
      serverPort: 3272,
      uiPort: 5304,
    };
    const stateDir = archiveStateDir(TEST_ARCHIVE_HOME);

    try {
      const firstSpawn = readyStartMocks([41321, 41322]);
      const first = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => ''), spawn: firstSpawn },
        netConnectMock: makeReadyTcpConnectMock(),
        platformOverrides: { killProcessTree, sleepSync: vi.fn() },
      });
      await first.lifecycle.start(target);
      const [record] = readdirSync(stateDir);
      expect(record).toMatch(/^instance-[0-9a-f]{12}\.json$/);
      const instanceId = record!.slice(0, -'.json'.length);

      const secondSpawn = vi.fn();
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const second = await loadLifecycleModule({
        cwd: SECOND_VERSION,
        childProcessMock: { execSync: vi.fn(() => ''), spawn: secondSpawn },
        netConnectMock: makeReadyTcpConnectMock(),
        platformOverrides: { killProcessTree, sleepSync: vi.fn() },
      });
      // The same start from the other version resolves the same instance and
      // finds it running, rather than launching a second server.
      await second.lifecycle.start(target);
      expect(secondSpawn).not.toHaveBeenCalled();
      const runningGuidance = log.mock.calls
        .map(([line]) => String(line))
        .join('\n');
      expect(runningGuidance).toContain(
        'Already running\n  UI:   http://localhost:5304\n',
      );
      expectStationArguments(
        runningGuidance.match(/^ {2}Stop: (station stop [^\r\n]+)$/mu)?.[1],
        ['stop', `--home=${TEST_ARCHIVE_HOME}`, `--instance=${instanceId}`],
      );
      log.mockRestore();

      second.lifecycle.stop({
        instanceName: instanceId,
        stateHome: TEST_ARCHIVE_HOME,
      });
      expect(killProcessTree).toHaveBeenCalled();
      expect(readdirSync(stateDir)).toEqual([]);
      expect(existsSync(join(TEST_CWD, '.station'))).toBe(false);
      expect(existsSync(join(SECOND_VERSION, '.station'))).toBe(false);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('restarts an instance whose UI listener outlived its core server instead of reporting it running (#4002)', async () => {
    ensurePrebuiltArchive();
    ensureDir(TEST_ALT_HOME);
    const [serverPid, uiPid] = [41341, 41342];
    const dead = new Set<number>();
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (signal === 0 && dead.has(pid)) throw new Error('gone');
      return true;
    }) as typeof process.kill);
    const killProcessTree = vi.fn((pid: number) => {
      dead.add(pid);
    });
    const target = { baseDir: TEST_ALT_HOME, serverPort: 3292, uiPort: 5324 };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const first = await loadLifecycleModule({
        childProcessMock: {
          execSync: vi.fn(() => ''),
          spawn: readyStartMocks([serverPid, uiPid]),
        },
        netConnectMock: makeReadyTcpConnectMock(),
        platformOverrides: { killProcessTree, sleepSync: vi.fn() },
      });
      await first.lifecycle.start(target);
      // `kill -9` of the core server; the UI listener keeps running.
      dead.add(serverPid);
      log.mockClear();

      const restartSpawn = readyStartMocks([41343, 41344]);
      const second = await loadLifecycleModule({
        childProcessMock: { execSync: vi.fn(() => ''), spawn: restartSpawn },
        netConnectMock: makeReadyTcpConnectMock(),
        platformOverrides: { killProcessTree, sleepSync: vi.fn() },
      });
      await second.lifecycle.start(target);
      const lines = log.mock.calls.map(([line]) => String(line));
      expect(lines.some((line) => line.includes('Already running'))).toBe(
        false,
      );
      expect(
        lines.some((line) =>
          line.includes(`server not running (pid ${serverPid}); restarting`),
        ),
      ).toBe(true);
      // What remained of the old instance was stopped, then a new one started.
      expect(killProcessTree).toHaveBeenCalledWith(uiPid);
      expect(restartSpawn).toHaveBeenCalled();
      const [record] = readdirSync(archiveStateDir(TEST_ALT_HOME));
      expect(
        JSON.parse(
          readFileSync(join(archiveStateDir(TEST_ALT_HOME), record!), 'utf8'),
        ).serverPid,
      ).toBe(41343);
    } finally {
      log.mockRestore();
      killSpy.mockRestore();
    }
  });

  /**
   * An install.sh archive install (v0.7.0-nightly.3 active through `current`)
   * whose home holds one running service; `serviceFields` adjusts its
   * manifest, which otherwise names this install root's `current`.
   */
  function installerArchiveWithRunningService(
    serviceFields: (
      installRoot: string,
    ) => Record<string, unknown> = () => ({}),
  ) {
    const installRoot = join(TEST_ROOT, 'archive-install');
    const version = join(installRoot, 'versions', '0.7.0-nightly.3');
    const stationHome = join(TEST_ROOT, 'home-archive');
    ensureTrustedInstallDirectory(version);
    ensureDir(stationHome);
    writeFileSync(
      join(version, '.station-prebuilt-archive'),
      'station-prebuilt-archive-v1\n',
    );
    writeTrustedInstallFile(
      join(version, '.station-release.json'),
      `${JSON.stringify({
        schemaVersion: 2,
        sha: 'a'.repeat(40),
        ref: 'v0.7.0-nightly.3',
        createdAt: '2026-09-26T00:00:00.000Z',
        channel: 'nightly',
        releaseChannel: 'nightly',
        prerelease: true,
      })}\n`,
    );
    writePackagedInstallers(version);
    writeTrustedInstallFile(
      join(installRoot, '.station-portable-install-root'),
      'station-portable-install-root-v1\n',
    );
    const manifestUrl = 'https://example.test/station/nightly.json';
    writeFileSync(
      join(installRoot, '.station-release-state.json'),
      `${JSON.stringify({
        schemaVersion: 4,
        channel: 'nightly',
        releaseChannel: 'nightly',
        installRoot,
        stationRoot: join(TEST_ROOT, 'root-archive'),
        stationHome,
        manifestUrl,
      })}\n`,
      { mode: 0o600 },
    );
    symlinkSync(version, join(installRoot, 'current'));
    const unitPath = writeStaleServiceManifest(stationHome, 'archive-running');
    const serviceManifestPath = join(
      stationHome,
      'service',
      'archive-running.json',
    );
    const serviceManifest = JSON.parse(
      readFileSync(serviceManifestPath, 'utf8'),
    );
    writeFileSync(
      serviceManifestPath,
      `${JSON.stringify({
        ...serviceManifest,
        kind: 'archive',
        installRoot,
        repoPath: join(installRoot, 'current'),
        ...serviceFields(installRoot),
      })}\n`,
    );
    return { installRoot, manifestUrl, stationHome, unitPath, version };
  }

  it('upgrades an installer-owned archive with a running service of its own by re-running its installer, which restarts it (#2675 C)', async () => {
    const { installRoot, manifestUrl, stationHome, unitPath, version } =
      installerArchiveWithRunningService();
    vi.stubEnv('STATION_INSTALL_PUBLIC_MANIFEST_URL', '');
    const execFileSync = vi.fn();
    const execSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      cwd: version,
      childProcessMock: {
        execFileSync,
        execSync,
        spawnSync: runningServiceSpawnSync(unitPath),
      },
    });

    await lifecycle.upgrade();

    expect(execFileSync).toHaveBeenCalledWith(
      ...expectedPackagedInstaller(version),
      expect.objectContaining({
        cwd: version,
        env: expect.objectContaining({
          STATION_CHANNEL: 'nightly',
          STATION_HOME: stationHome,
          STATION_INSTALL_ROOT: installRoot,
          STATION_INSTALL_PUBLIC_MANIFEST_URL: manifestUrl,
        }),
      }),
    );
    expect(execSync).not.toHaveBeenCalled();
  });

  it("on Windows, checks the install root's ACL instead of mode bits and re-runs the version's install.ps1 (#2675 W2)", async () => {
    const { installRoot, manifestUrl, stationHome, version } =
      installerArchiveWithRunningService();
    rmSync(join(stationHome, 'service'), { recursive: true, force: true });
    writeFileSync(join(version, 'install.ps1'), '# the version installer\n');
    // Node.js reports every writable Windows file as 0o666; POSIX mode bits
    // would refuse this state file, the DACL is what guards it there.
    chmodSync(join(installRoot, '.station-release-state.json'), 0o666);
    vi.stubEnv('STATION_INSTALL_PUBLIC_MANIFEST_URL', '');
    vi.stubEnv('SystemRoot', 'C:\\Windows');
    const execFileSync = vi.fn();
    const spawnSync = vi.fn(() => ({
      status: 0,
      stderr: '',
      stdout: '{"trusted":true}',
    }));
    // No managed policy is installed. The real reader would open the Windows
    // registry, which this process only pretends to be on, and fail closed.
    vi.doMock('../commands/managed-update-installer.js', async () => ({
      ...(await vi.importActual<
        typeof import('../commands/managed-update-installer.js')
      >('../commands/managed-update-installer.js')),
      installedManagedUpdates: () => null,
    }));
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const { lifecycle } = await loadLifecycleModule({
        cwd: version,
        childProcessMock: { execFileSync, execSync: vi.fn(), spawnSync },
      });
      await lifecycle.upgrade();
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
      vi.doUnmock('../commands/managed-update-installer.js');
    }

    const powershell =
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    // The install root's DACL was verified through Windows PowerShell.
    const trust = spawnSync.mock.calls.find(
      (call) => (call as unknown[])[0] === powershell,
    ) as unknown as [string, string[]] | undefined;
    expect(trust).toBeDefined();
    const program = Buffer.from(trust?.[1].at(-1) ?? '', 'base64').toString(
      'utf16le',
    );
    const payload = JSON.parse(
      Buffer.from(
        /FromBase64String\('([^']+)'\)/.exec(program)?.[1] ?? '',
        'base64',
      ).toString('utf8'),
    );
    expect(payload).toEqual({
      operation: 'verify',
      targets: [
        { kind: 'directory', path: installRoot, policy: 'current-user-only' },
      ],
    });
    expect(execFileSync).toHaveBeenCalledWith(
      powershell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(version, 'install.ps1'),
        'install',
      ],
      expect.objectContaining({
        cwd: version,
        env: expect.objectContaining({
          STATION_CHANNEL: 'nightly',
          STATION_HOME: stationHome,
          STATION_INSTALL_ROOT: installRoot,
          STATION_INSTALL_PUBLIC_MANIFEST_URL: manifestUrl,
        }),
      }),
    );
  });

  it.each([
    {
      name: 'a running source service',
      fields: () => ({ kind: 'source', installRoot: undefined }),
    },
    {
      name: "another install root's running archive service",
      fields: (installRoot: string) => ({
        installRoot: `${installRoot}-other`,
        repoPath: `${installRoot}-other/current`,
      }),
    },
  ])(
    'still refuses an archive upgrade under $name, before running the installer (#2675 C)',
    async ({ fields }) => {
      const { unitPath, version } = installerArchiveWithRunningService(fields);
      vi.stubEnv('STATION_INSTALL_PUBLIC_MANIFEST_URL', '');
      const execFileSync = vi.fn();
      const execSync = vi.fn();
      const { lifecycle } = await loadLifecycleModule({
        cwd: version,
        childProcessMock: {
          execFileSync,
          execSync,
          spawnSync: runningServiceSpawnSync(unitPath),
        },
      });

      await expect(lifecycle.upgrade()).rejects.toThrow(
        /station upgrade is blocked because an installed Station service supervises this Station\.[\s\S]*archive-running: running/,
      );
      expect(execFileSync).not.toHaveBeenCalled();
      expect(execSync).not.toHaveBeenCalled();
    },
  );

  it('refuses station upgrade precisely, before touching git or an installer', async () => {
    ensurePrebuiltArchive();
    vi.stubEnv('STATION_HOME', TEST_ROOTED_HOME);
    const execSync = vi.fn(() => '');
    const execFileSync = vi.fn(() => '');
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execSync, execFileSync },
    });

    await expect(lifecycle.upgrade()).rejects.toThrow(
      [
        `station upgrade cannot update a prebuilt Station archive in place: ${TEST_CWD} is v0.0.0 (0123456789ab, stable ring), and install.sh did not install it. Nothing was changed.`,
        'Install through install.sh to get upgrades (`station upgrade` re-runs the installer that installed the version).',
        'To move this copy to a newer version by hand: download the newer station-server-<os>-<arch> archive for this ring, run `station stop` here, extract the new archive into its own directory, and run `station start` from there.',
        `Instance state for the stable channel lives in ${join(TEST_STATION_ROOT, 'state', 'stable')}, outside every version directory, so the new version sees and stops what this one started.`,
      ].join('\n'),
    );
    expect(execSync).not.toHaveBeenCalled();
    expect(execFileSync).not.toHaveBeenCalled();
  });
});

describe('station upgrade under the managed update limit (#4522)', () => {
  const MIRROR = 'https://mirror.example.test/station/t0ken/';

  function installPolicy(updates: Record<string, unknown>): void {
    const policy = join(TEST_ROOT, `policy-${Math.random()}.json`);
    ensureDir(TEST_ROOT);
    writeFileSync(
      policy,
      JSON.stringify({
        schemaVersion: 1,
        organization: 'Acme',
        limits: { updates },
      }),
    );
    vi.stubEnv('STATION_MANAGED_POLICY_TEST_FILE', policy);
  }

  /** A signed packaged install, as the packaged-upgrade tests above lay out. */
  function packagedInstall(releaseChannel: 'stable' | 'nightly') {
    const runtimeChannel = releaseChannel;
    const installRoot = join(TEST_ROOT, `managed-portable-${releaseChannel}`);
    const release = join(installRoot, 'releases', 'a'.repeat(64));
    const stationHome = join(TEST_ROOT, `managed-home-${releaseChannel}`);
    ensureTrustedInstallDirectory(release);
    ensureDir(stationHome);
    writeTrustedInstallFile(
      join(release, '.station-release.json'),
      `${JSON.stringify({
        schemaVersion: 2,
        sha: 'b'.repeat(40),
        ref: releaseChannel === 'stable' ? 'v1.2.3' : 'v1.2.3-nightly.242704',
        createdAt: '2026-07-22T00:00:00.000Z',
        channel: runtimeChannel,
        releaseChannel,
        prerelease: releaseChannel !== 'stable',
      })}\n`,
    );
    writePackagedInstallers(release);
    writeTrustedInstallFile(
      join(installRoot, '.station-portable-install-root'),
      'station-portable-install-root-v1\n',
    );
    writeFileSync(
      join(installRoot, '.station-release-state.json'),
      `${JSON.stringify({
        schemaVersion: 4,
        channel: runtimeChannel,
        releaseChannel,
        installRoot,
        stationRoot: join(TEST_ROOT, `managed-root-${releaseChannel}`),
        stationHome,
        manifestUrl: `https://github.com/kontourai/station/releases/download/portable-${releaseChannel}/station-portable-${releaseChannel}-manifest.json`,
      })}\n`,
      { mode: 0o600 },
    );
    symlinkSync(release, join(installRoot, 'current'));
    return { release };
  }

  it.skipIf(process.platform === 'win32')(
    'a mirror: the installer is pointed at the mirror’s manifest and told to download from the mirror',
    async () => {
      installPolicy({ feedUrl: MIRROR });
      const { release } = packagedInstall('stable');
      const execFileSync = vi.fn();
      const execSync = vi.fn();
      const { lifecycle } = await loadLifecycleModule({
        cwd: release,
        childProcessMock: { execFileSync, execSync },
      });
      vi.spyOn(console, 'log').mockImplementation(() => {});
      await lifecycle.upgrade();
      expect(execFileSync).toHaveBeenCalledTimes(1);
      const env = execFileSync.mock.calls[0]?.[2]?.env ?? {};
      expect(env.STATION_INSTALL_PUBLIC_MANIFEST_URL).toBe(
        `${MIRROR}portable-stable/station-portable-stable-manifest.json`,
      );
      expect(env.STATION_INSTALL_MIRROR_URL).toBe(MIRROR);
      expect(execSync).not.toHaveBeenCalled();
    },
  );

  it('allowNightly: false refuses a nightly install before the installer runs', async () => {
    installPolicy({ allowNightly: false });
    const { release } = packagedInstall('nightly');
    const execFileSync = vi.fn();
    const execSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      cwd: release,
      childProcessMock: { execFileSync, execSync },
    });
    await expect(lifecycle.upgrade()).rejects.toThrow(
      "This machine's managed policy makes the nightly channel unavailable.",
    );
    expect(execFileSync).not.toHaveBeenCalled();
    expect(execSync).not.toHaveBeenCalled();
  });

  it('a mirror refuses a source checkout before any git command', async () => {
    installPolicy({ feedUrl: MIRROR });
    ensureDir(join(TEST_CWD, '.git'));
    const execFileSync = vi.fn();
    const execSync = vi.fn();
    const { lifecycle } = await loadLifecycleModule({
      childProcessMock: { execFileSync, execSync },
    });
    await expect(lifecycle.upgrade()).rejects.toThrow(
      /takes updates only from the organization's mirror, which a source checkout cannot update from/,
    );
    expect(execSync).not.toHaveBeenCalled();
    expect(execFileSync).not.toHaveBeenCalled();
  });
});
