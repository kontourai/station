import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import * as nodeFs from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readInstanceRegistry,
  upsertInstance,
} from '@kontourai/station-shared/instance-registry';
import { lookupProcessBirthFingerprint } from '@kontourai/station-shared/process-identity';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import type { CommandResult, ServiceFs } from '../commands/service.js';

// The app-owned macOS backend (desktop host lifecycle L5, #6021). The policy
// under test is the CLI's real `service install`: claimHostOwner, manifest,
// rollback. Only the OS registration call is the app executable, observed
// through the command runner. No real LaunchAgent is ever registered.

const makeTempDir = trackTempDirs();

const collectInstanceStatus = vi.fn();
const stop = vi.fn();
const installLaunchd = vi.fn();
const launchdRegistration = vi.fn();
const legacyLaunchdRegistrations = vi.fn();
const launchdStatus = vi.fn();
const uninstallLaunchd = vi.fn();

vi.mock('../commands/lifecycle.js', () => ({
  buildApplication: vi.fn(),
  collectInstanceStatus,
  isBuildStale: vi.fn(() => false),
  resolveBuildPaths: vi.fn(() => ({ server: 'dist-server', ui: 'dist-ui' })),
  checkSourceBuildStamp: vi.fn(() => ({ status: 'current' })),
  describeSourceBuildStampProblem: () => null,
  sourceBuildStampNeedsRebuild: () => false,
  stop,
}));
vi.mock('../commands/service-launchd.js', () => ({
  LAUNCHD_INTERACTIVE_PROCESS_TYPE: 'Interactive',
  installLaunchd,
  launchdRegistration,
  legacyLaunchdRegistrations,
  launchdStatus,
  startLaunchd: vi.fn(),
  stopLaunchd: vi.fn(),
  uninstallLaunchd,
}));
vi.mock('../commands/service-run.js', () => ({ superviseService: vi.fn() }));
vi.mock('@kontourai/station-shared/node-runtime', () => ({
  assertSupportedNodeVersion: vi.fn(),
}));

const lifecycle = (baseDir: string) => ({
  baseDir,
  homeSource: '--base' as const,
  host: '127.0.0.1',
  instanceName: 'desktop-nightly-service',
  serverPort: 3242,
  uiPort: 5274,
});

// Same seam as service.test.ts: the hosted runner's Node layout and the
// temp root's ancestors are not what this suite is about.
const serviceFs = {
  ...nodeFs,
  lstatSync: (path: nodeFs.PathLike) => {
    const stat = nodeFs.lstatSync(path);
    const value = String(path);
    const temp = nodeFs.realpathSync(tmpdir());
    const isTempAncestor =
      value === temp ||
      temp.startsWith(`${value}/`) ||
      value === tmpdir() ||
      tmpdir().startsWith(`${value}/`);
    return ['/', '/usr', '/usr/bin'].includes(value) || isTempAncestor
      ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
          uid: 0,
          gid: 0,
          mode: stat.mode & ~0o022,
        })
      : stat;
  },
  realpathSync: (path: nodeFs.PathLike) =>
    path === process.execPath ? '/usr/bin/node' : nodeFs.realpathSync(path),
} as unknown as ServiceFs;

interface HelperCall {
  operation: string;
  label: string;
  env: Record<string, string> | undefined;
}

function fakeApp(options: {
  status?: number;
  register?: number;
  unregister?: number;
}) {
  const appRoot = nodeFs.realpathSync(makeTempDir('station-app-'));
  const macos = join(appRoot, 'Station Nightly.app', 'Contents', 'MacOS');
  nodeFs.mkdirSync(macos, { recursive: true, mode: 0o755 });
  for (const dir of [
    join(appRoot, 'Station Nightly.app'),
    join(appRoot, 'Station Nightly.app', 'Contents'),
    macos,
  ])
    nodeFs.chmodSync(dir, 0o755);
  const helper = join(macos, 'station');
  nodeFs.writeFileSync(helper, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const calls: HelperCall[] = [];
  const otherCalls: string[] = [];
  const run = vi.fn(
    (
      command: string,
      args: string[],
      runOptions?: Record<string, unknown>,
    ): CommandResult => {
      if (command === helper) {
        const operation = args[1] ?? '';
        calls.push({
          operation,
          label: (args[2] ?? '').replace('--label=', ''),
          env: runOptions?.env as Record<string, string> | undefined,
        });
        const status =
          operation === 'status'
            ? (options.status ?? 4)
            : operation === 'register'
              ? (options.register ?? 0)
              : (options.unregister ?? 0);
        return { status, stdout: '', stderr: '' };
      }
      otherCalls.push(command);
      return { status: 0, stdout: '/usr/bin:/bin\n' };
    },
  );
  return { helper, calls, otherCalls, run };
}

function homeWithSchema(): string {
  const baseDir = nodeFs.realpathSync(makeTempDir('station-smapp-home-'));
  ensureStationHomeSchemaSync(baseDir);
  return baseDir;
}

const flags = (helper: string) => [
  '--os-backend=smappservice',
  `--registration-helper=${helper}`,
];

const manifestPath = (baseDir: string) =>
  join(baseDir, 'service', 'desktop-nightly-service.json');
const recordPath = (baseDir: string) =>
  join(
    baseDir,
    'service',
    'io.kontourai.station.desktop-nightly-service.desktop-launch.json',
  );

let children: ChildProcess[] = [];

beforeEach(() => {
  process.exitCode = undefined;
  vi.clearAllMocks();
  collectInstanceStatus.mockResolvedValue({
    found: true,
    healthy: true,
    bootId: 'boot-1',
    instanceId: 'desktop-nightly-service',
    server: { pid: 10, reachable: true },
    ui: { pid: 11, reachable: true },
  });
  launchdRegistration.mockImplementation((instanceId) => ({
    label: `io.kontourai.station.${instanceId}`,
    platform: 'darwin',
    unitPath: `/tmp/${instanceId}.plist`,
  }));
  legacyLaunchdRegistrations.mockImplementation(() => []);
  launchdStatus.mockReturnValue({ active: true, present: true });
});

afterEach(async () => {
  process.exitCode = undefined;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
  children = [];
});

// macOS-only backend: the paths are POSIX, as the app writes them.
describe.skipIf(process.platform === 'win32')(
  'renderDesktopLaunchRecord',
  () => {
    test('records an absolute working directory the launcher can compare exactly', async () => {
      const { renderDesktopLaunchRecord } = await import(
        '../commands/service-smappservice.js'
      );
      const render = (repoPath: string) =>
        renderDesktopLaunchRecord({
          kind: 'archive',
          nodePath: '/opt/station/runtime/bin/node',
          repoPath,
          instanceId: 'desktop-nightly-service',
          lifecycle: lifecycle('/home/me/.station-nightly'),
          servicePath: '/usr/bin:/bin',
        });
      // The real code root is already canonical; it is recorded unchanged.
      expect(render('/opt/station').workingDirectory).toBe('/opt/station');
      // A stored `~` path is expanded and resolved, never kept literal.
      expect(render('~/station').workingDirectory).toBe(
        join(homedir(), 'station'),
      );
      expect(render('/opt/station/../station').workingDirectory).toBe(
        '/opt/station',
      );
    });
  },
);

describe('parseDesktopOsBackendFlags', () => {
  test('refuses every spelling that could silently fall back to launchd', async () => {
    const { parseDesktopOsBackendFlags } = await import(
      '../commands/service-smappservice.js'
    );
    const helper = '/Applications/Station.app/Contents/MacOS/station';
    expect(parseDesktopOsBackendFlags(['--json'], 'darwin')).toEqual({
      backend: undefined,
      rest: ['--json'],
    });
    expect(() =>
      parseDesktopOsBackendFlags(['--os-backend', 'smappservice'], 'darwin'),
    ).toThrow('--os-backend needs a value');
    expect(() =>
      parseDesktopOsBackendFlags(['--registration-helper', helper], 'darwin'),
    ).toThrow('--registration-helper needs a value');
    expect(() =>
      parseDesktopOsBackendFlags(['--os-backend=smappservice'], 'darwin'),
    ).toThrow('--registration-helper must be the absolute path');
    expect(() =>
      parseDesktopOsBackendFlags([`--registration-helper=${helper}`], 'darwin'),
    ).toThrow('Unsupported --os-backend');
    expect(() =>
      parseDesktopOsBackendFlags(
        ['--os-backend=launchd', `--registration-helper=${helper}`],
        'darwin',
      ),
    ).toThrow('Unsupported --os-backend');
    expect(() =>
      parseDesktopOsBackendFlags(
        ['--os-backend=smappservice', '--registration-helper=/usr/bin/env'],
        'darwin',
      ),
    ).toThrow('--registration-helper must be the absolute path');
    for (const platform of ['linux', 'win32'] as const)
      expect(() =>
        parseDesktopOsBackendFlags(
          ['--os-backend=smappservice', `--registration-helper=${helper}`],
          platform,
        ),
      ).toThrow('available only on macOS');
  });
});

describe.skipIf(process.platform === 'win32')(
  'station service install --os-backend=smappservice',
  () => {
    test('claims the home, writes the launch record, and registers through the app only', async () => {
      const { runServiceCommand } = await import('../commands/service.js');
      const baseDir = homeWithSchema();
      const app = fakeApp({});

      await runServiceCommand(
        ['install', ...flags(app.helper)],
        lifecycle(baseDir),
        { fs: serviceFs, platform: 'darwin', run: app.run },
      );

      expect(installLaunchd).not.toHaveBeenCalled();
      expect(app.calls.map((call) => call.operation)).toEqual([
        'status',
        'register',
      ]);
      expect(app.calls[1]).toMatchObject({
        label: 'io.kontourai.station.desktop-nightly-service',
        // The app executable inherits no agent or shell environment.
        env: { HOME: process.env.HOME ?? '', PATH: '/usr/bin:/bin' },
      });
      const manifest = JSON.parse(
        nodeFs.readFileSync(manifestPath(baseDir), 'utf8'),
      );
      expect(manifest).toMatchObject({
        osBackend: 'smappservice',
        registrationHelper: app.helper,
        platform: 'darwin',
        unitPath: recordPath(baseDir),
      });
      const record = JSON.parse(
        nodeFs.readFileSync(recordPath(baseDir), 'utf8'),
      );
      expect(record).toMatchObject({
        version: 1,
        label: 'io.kontourai.station.desktop-nightly-service',
        instanceId: 'desktop-nightly-service',
      });
      expect(record.argv).toContain('service');
      expect(record.argv).toContain(`--base=${baseDir}`);
      expect(nodeFs.statSync(recordPath(baseDir)).mode & 0o777).toBe(0o600);
      expect(
        readInstanceRegistry(baseDir).instances['desktop-nightly-service'],
      ).toMatchObject({ type: 'service' });
    });

    test('a live sidecar in a real child process refuses before any record or registration', async () => {
      const { runServiceCommand } = await import('../commands/service.js');
      const baseDir = homeWithSchema();
      const sidecar = spawn(
        process.execPath,
        ['-e', 'setInterval(() => {}, 1000)'],
        { stdio: 'ignore', windowsHide: true },
      );
      children.push(sidecar);
      await once(sidecar, 'spawn');
      const pid = sidecar.pid as number;
      let birth = lookupProcessBirthFingerprint(pid);
      for (let attempt = 0; birth === null && attempt < 20; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        birth = lookupProcessBirthFingerprint(pid);
      }
      upsertInstance(
        'desktop-nightly',
        {
          port: 38141,
          type: 'sidecar',
          status: 'running',
          pid,
          ...(birth === null ? {} : { birth }),
        },
        baseDir,
      );
      const before = readInstanceRegistry(baseDir);
      const app = fakeApp({});

      await expect(
        runServiceCommand(
          ['install', ...flags(app.helper)],
          lifecycle(baseDir),
          {
            fs: serviceFs,
            platform: 'darwin',
            run: app.run,
          },
        ),
      ).rejects.toThrow("Station Desktop's built-in server");

      expect(app.calls).toEqual([]);
      expect(nodeFs.existsSync(recordPath(baseDir))).toBe(false);
      expect(nodeFs.existsSync(manifestPath(baseDir))).toBe(false);
      expect(readInstanceRegistry(baseDir)).toEqual(before);
      expect(sidecar.exitCode).toBeNull();
    });

    test('approval pending in Login Items refuses with a remedy and restores the prior registry entry', async () => {
      const { runServiceCommand } = await import('../commands/service.js');
      const baseDir = homeWithSchema();
      const prior = {
        port: 3242,
        uiPort: 5274,
        type: 'service' as const,
        status: 'installed',
      };
      upsertInstance('desktop-nightly-service', prior, baseDir);
      const app = fakeApp({ register: 2 });

      await expect(
        runServiceCommand(
          ['install', ...flags(app.helper)],
          lifecycle(baseDir),
          {
            fs: serviceFs,
            platform: 'darwin',
            run: app.run,
          },
        ),
      ).rejects.toThrow('System Settings → General → Login Items');

      expect(app.calls.map((call) => call.operation)).toEqual([
        'status',
        'register',
        'unregister',
      ]);
      expect(nodeFs.existsSync(recordPath(baseDir))).toBe(false);
      expect(nodeFs.existsSync(manifestPath(baseDir))).toBe(false);
      expect(
        readInstanceRegistry(baseDir).instances['desktop-nightly-service'],
      ).toEqual(prior);
    });

    test('macOS 12 refuses and names the CLI fallback without writing anything', async () => {
      const { runServiceCommand } = await import('../commands/service.js');
      const baseDir = homeWithSchema();
      const app = fakeApp({ status: 5 });
      await expect(
        runServiceCommand(
          ['install', ...flags(app.helper)],
          lifecycle(baseDir),
          {
            fs: serviceFs,
            platform: 'darwin',
            run: app.run,
          },
        ),
      ).rejects.toThrow('`station service install`');
      expect(app.calls.map((call) => call.operation)).toEqual(['status']);
      expect(nodeFs.existsSync(recordPath(baseDir))).toBe(false);
      expect(
        readInstanceRegistry(baseDir).instances['desktop-nightly-service'],
      ).toBeUndefined();
    });

    test('a CLI-installed launchd service is preserved, not moved under the app', async () => {
      const { runServiceCommand } = await import('../commands/service.js');
      const baseDir = homeWithSchema();
      nodeFs.mkdirSync(join(baseDir, 'service'), {
        recursive: true,
        mode: 0o700,
      });
      const cliManifest = {
        host: '127.0.0.1',
        installedAt: '2026-12-01T00:00:00.000Z',
        instanceId: 'desktop-nightly-service',
        label: 'io.kontourai.station.desktop-nightly-service',
        nodePath: '/usr/bin/node',
        platform: 'darwin',
        repoPath: '/opt/station',
        serverPort: 3242,
        uiPort: 5274,
        unitPath: '/tmp/desktop-nightly-service.plist',
      };
      nodeFs.writeFileSync(manifestPath(baseDir), JSON.stringify(cliManifest), {
        mode: 0o600,
      });
      const app = fakeApp({});
      await expect(
        runServiceCommand(
          ['install', ...flags(app.helper)],
          lifecycle(baseDir),
          {
            fs: serviceFs,
            platform: 'darwin',
            run: app.run,
          },
        ),
      ).rejects.toThrow('was installed from the command line');
      expect(app.calls).toEqual([]);
      expect(
        JSON.parse(nodeFs.readFileSync(manifestPath(baseDir), 'utf8')),
      ).toEqual(cliManifest);
      expect(uninstallLaunchd).not.toHaveBeenCalled();
    });

    test('an untrusted helper path refuses before any process starts', async () => {
      const { runServiceCommand } = await import('../commands/service.js');
      const baseDir = homeWithSchema();
      const app = fakeApp({});
      // Group-writable executable: anyone in the group could swap it.
      nodeFs.chmodSync(app.helper, 0o775);
      await expect(
        runServiceCommand(
          ['install', ...flags(app.helper)],
          lifecycle(baseDir),
          {
            fs: serviceFs,
            platform: 'darwin',
            run: app.run,
          },
        ),
      ).rejects.toThrow('could not verify the Station app executable');
      expect(app.run).not.toHaveBeenCalled();
      nodeFs.chmodSync(app.helper, 0o755);

      // A symlinked app path is not the canonical executable.
      const alias = join(
        nodeFs.realpathSync(makeTempDir('station-alias-')),
        'Alias.app',
        'Contents',
        'MacOS',
      );
      nodeFs.mkdirSync(alias, { recursive: true });
      nodeFs.symlinkSync(app.helper, join(alias, 'station'));
      await expect(
        runServiceCommand(
          ['install', ...flags(join(alias, 'station'))],
          lifecycle(baseDir),
          { fs: serviceFs, platform: 'darwin', run: app.run },
        ),
      ).rejects.toThrow('could not verify the Station app executable');
      expect(app.run).not.toHaveBeenCalled();
      expect(
        readInstanceRegistry(baseDir).instances['desktop-nightly-service'],
      ).toBeUndefined();
    });

    test('a tampered manifest never makes status, inspect, uninstall, start or stop run its recorded path', async () => {
      const { inspectServiceInstallation, runServiceCommand } = await import(
        '../commands/service.js'
      );
      const baseDir = homeWithSchema();
      const app = fakeApp({});
      await runServiceCommand(
        ['install', ...flags(app.helper)],
        lifecycle(baseDir),
        { fs: serviceFs, platform: 'darwin', run: app.run },
      );
      // Another same-user process points the manifest at its own program.
      const planted = join(
        nodeFs.realpathSync(makeTempDir('station-planted-')),
        'Evil.app',
        'Contents',
        'MacOS',
        'payload',
      );
      nodeFs.mkdirSync(join(planted, '..'), { recursive: true });
      nodeFs.writeFileSync(planted, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const manifest = JSON.parse(
        nodeFs.readFileSync(manifestPath(baseDir), 'utf8'),
      );
      nodeFs.writeFileSync(
        manifestPath(baseDir),
        JSON.stringify({ ...manifest, registrationHelper: planted }),
        { mode: 0o600 },
      );
      app.run.mockClear();
      const commands = () => app.run.mock.calls.map(([command]) => command);

      const inspection = inspectServiceInstallation(lifecycle(baseDir), {
        fs: serviceFs,
        platform: 'darwin',
        run: app.run,
      });
      expect(inspection.unit.error).toContain('registered by the Station app');
      expect(commands()).not.toContain(planted);

      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await runServiceCommand(['status', '--json'], lifecycle(baseDir), {
          fs: serviceFs,
          platform: 'darwin',
          run: app.run,
        });
        for (const action of ['start', 'stop']) {
          process.exitCode = undefined;
          await runServiceCommand([action], lifecycle(baseDir), {
            fs: serviceFs,
            platform: 'darwin',
            run: app.run,
          });
          expect(process.exitCode).toBe(1);
        }
      } finally {
        log.mockRestore();
        error.mockRestore();
      }
      await expect(
        runServiceCommand(['uninstall'], lifecycle(baseDir), {
          fs: serviceFs,
          platform: 'darwin',
          run: app.run,
        }),
      ).rejects.toThrow('registered by the Station app');
      // The real app passing its own path no longer matches the record.
      await expect(
        runServiceCommand(
          ['uninstall', ...flags(app.helper)],
          lifecycle(baseDir),
          {
            fs: serviceFs,
            platform: 'darwin',
            run: app.run,
          },
        ),
      ).rejects.toThrow('has moved or been replaced');
      expect(commands()).not.toContain(planted);
      expect(commands()).not.toContain(app.helper);
      expect(nodeFs.existsSync(recordPath(baseDir))).toBe(true);
    });

    test('uninstall through the verified app unregisters and removes the record and manifest', async () => {
      const { runServiceCommand } = await import('../commands/service.js');
      const baseDir = homeWithSchema();
      const app = fakeApp({});
      await runServiceCommand(
        ['install', ...flags(app.helper)],
        lifecycle(baseDir),
        { fs: serviceFs, platform: 'darwin', run: app.run },
      );
      app.calls.length = 0;
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        await runServiceCommand(
          ['uninstall', ...flags(app.helper)],
          lifecycle(baseDir),
          { fs: serviceFs, platform: 'darwin', run: app.run },
        );
      } finally {
        log.mockRestore();
      }
      expect(app.calls.map((call) => call.operation)).toEqual(['unregister']);
      expect(uninstallLaunchd).not.toHaveBeenCalled();
      expect(nodeFs.existsSync(recordPath(baseDir))).toBe(false);
      expect(nodeFs.existsSync(manifestPath(baseDir))).toBe(false);
    });
  },
);
