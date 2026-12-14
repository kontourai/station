/**
 * The toolchain service's setup choices (#1970): the hub starts only after
 * the operator enabled it and it is installed; an explicitly configured hub
 * wins; agent access off keeps agent-device absent.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  DeviceHubSupervisor,
  type SupervisedChild,
} from '../device-hub-supervisor.js';
import {
  DeviceToolConsentRequiredError,
  DeviceToolchain,
} from '../device-toolchain.js';
import {
  DeviceActionRefusedError,
  DeviceFfmpegUnavailableError,
  DeviceToolchainService,
  type DeviceToolchainServiceOptions,
  DeviceToolNotConsentedError,
} from '../device-toolchain-service.js';
import {
  syntheticPins,
  syntheticTool,
  writeFakeInstall,
} from './fake-tool-install.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});

function setup(
  options: Partial<
    Pick<
      DeviceToolchainServiceOptions,
      | 'configuredHubUrl'
      | 'resolveFfmpeg'
      | 'ffmpegDownloads'
      | 'probePlatforms'
    >
  > = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'station-device-service-'));
  homes.push(home);
  const installs: string[] = [];
  const synthetic = {
    'expo-device-hub': syntheticTool('expo-device-hub'),
    'agent-device': syntheticTool('agent-device'),
  };
  const toolchain = new DeviceToolchain({
    stationHome: home,
    pins: syntheticPins(),
    installer: {
      run: async ({ dir }) => {
        const manifest = JSON.parse(
          readFileSync(join(dir, 'package.json'), 'utf8'),
        );
        const tool = Object.keys(
          manifest.dependencies,
        )[0] as keyof typeof synthetic;
        installs.push(tool);
        writeFakeInstall(dir, synthetic[tool]);
      },
    },
  });
  const spawned: string[][] = [];
  const ffmpegAtLaunch: (string | undefined)[] = [];
  const supervisor = new DeviceHubSupervisor({
    resolveRuntime: async () => ({ nodePath: '/usr/bin/node' }),
    resolveLaunch: () => {
      const entry = toolchain.installedEntry('expo-device-hub');
      return entry
        ? {
            entry,
            cwd: toolchain.installDir('expo-device-hub'),
            // The guard is verified for the real pinned hub version.
            version: '0.10.1',
            runDir: join(home, 'devices', 'run'),
          }
        : undefined;
    },
    resolveFfmpeg: options.resolveFfmpeg,
    mayRestartForSdkChange: () => true,
    spawn: (_command, args, options) => {
      spawned.push(args);
      ffmpegAtLaunch.push(options.env.SERVE_EMU_FFMPEG);
      const stdout = new PassThrough();
      let exit:
        | ((code: number | null, signal: string | null) => void)
        | undefined;
      queueMicrotask(() => stdout.write('  Local:   http://localhost:51234\n'));
      const child: SupervisedChild = {
        pid: 1,
        stdout,
        onExit: (listener) => {
          exit = listener;
        },
        onError: () => {},
        terminate: () => exit?.(null, 'SIGTERM'),
        release: () => {},
      };
      return child;
    },
    probeReady: async () => true,
  });
  const service = new DeviceToolchainService({
    stationHome: home,
    toolchain,
    supervisor,
    probePlatforms: async () => [],
    ...options,
  });
  return { home, service, installs, spawned, ffmpegAtLaunch };
}

describe('device toolchain service', () => {
  test('an explicit platform check replaces cached results without making every status poll probe the host', async () => {
    let installed = false;
    const { service } = setup({
      probePlatforms: async () => [
        installed
          ? { platform: 'ios', ready: true, reason: 'ready' }
          : { platform: 'ios', ready: false, reason: 'xcode-missing' },
      ],
    });
    expect((await service.status()).platforms[0]?.reason).toBe('xcode-missing');
    installed = true;
    expect((await service.status()).platforms[0]?.reason).toBe('xcode-missing');
    expect((await service.status({ recheck: true })).platforms[0]?.ready).toBe(
      true,
    );
    expect((await service.status()).platforms[0]?.ready).toBe(true);
  });

  test('nothing installs or starts until the operator enables the hub with consent', async () => {
    const s = setup();
    expect(await s.service.ensureHub()).toBeUndefined();
    expect(() => s.service.enableHub({} as { consent: true })).toThrow(
      DeviceToolConsentRequiredError,
    );
    expect(s.installs).toEqual([]);
    expect(s.spawned).toEqual([]);
    const status = await s.service.status();
    expect(status).toMatchObject({
      managedBy: 'station',
      hubEnabled: false,
      hubSource: 'none',
      hub: { state: 'needs-consent' },
      hubProcess: { state: 'stopped' },
    });
  });

  test('enabling installs the pinned hub, starts it, and routes use it', async () => {
    const s = setup();
    await s.service.enableHub({ consent: true }).completion;
    expect(s.installs).toEqual(['expo-device-hub']);
    expect(s.spawned).toHaveLength(1);
    expect(s.service.hubConnection()?.baseUrl).toBe('http://127.0.0.1:51234');
    expect(await s.service.status()).toMatchObject({
      hubEnabled: true,
      hubSource: 'managed',
      hub: { state: 'installed', version: '9.9.9' },
      hubProcess: { state: 'running' },
      agentDevice: { state: 'needs-consent' },
    });
    expect(s.service.versions().tools[0]).toEqual({
      tool: 'expo-device-hub',
      required: '9.9.9',
      installed: ['9.9.9'],
      running: '0.10.1',
    });
    await s.service.disableHub();
    expect(s.service.hubConnection()).toBeUndefined();
    expect(await s.service.ensureHub()).toBeUndefined();
  });

  test('an explicitly configured hub URL takes precedence over the managed one', async () => {
    const s = setup({ configuredHubUrl: 'http://127.0.0.1:43871' });
    await s.service.enableHub({ consent: true }).completion;
    expect(await s.service.ensureHub()).toBeUndefined();
    expect(s.spawned).toEqual([]);
    expect((await s.service.status()).hubSource).toBe('configured');
  });

  test('agent access off installs nothing; on requires consent and installs agent-device', async () => {
    const s = setup();
    await s.service.setAgentAccess(false).completion;
    expect(s.service.agentAccessEnabled()).toBe(false);
    expect(s.installs).toEqual([]);
    expect(() => s.service.setAgentAccess(true)).toThrow(
      DeviceToolConsentRequiredError,
    );
    await s.service.setAgentAccess(true, { consent: true }).completion;
    expect(s.installs).toEqual(['agent-device']);
    expect((await s.service.status()).agentAccess).toBe(true);
    expect(s.service.agentAccessEnabled()).toBe(true);
    await s.service.setAgentAccess(false).completion;
    expect(s.service.agentAccessEnabled()).toBe(false);
  });

  test('an update needs a tool that was set up', () => {
    const s = setup();
    expect(() => s.service.update('agent-device')).toThrow(
      DeviceToolNotConsentedError,
    );
  });

  describe('stream helper attach/detach (server-side, D12)', () => {
    const UDID = '6E8C08FA-3A81-4347-90B9-AD41B7FAE876';
    const OTHER = 'D0EF88EE-6F52-4669-A407-936B76F63C90';
    const admin = {
      kind: 'project-admin' as const,
      projectId: 'p-alpha',
      principalId: 'admin-alpha',
      shares: [
        {
          hostId: 'local',
          platform: 'ios' as const,
          deviceId: UDID,
          label: 'iPhone',
          addedBy: 'operator',
          addedAt: '2026-09-22T00:00:00.000Z',
        },
      ],
    };

    async function running() {
      const s = setup();
      await s.service.enableHub({ consent: true }).completion;
      const hub = s.service.hubConnection();
      if (!hub) throw new Error('hub not running');
      const request = vi
        .spyOn(hub, 'request')
        .mockResolvedValue(new Response('{"ok":true}'));
      return { ...s, request };
    }

    test('an admin attaches a helper to a shared simulator through the connection', async () => {
      const s = await running();
      const response = await s.service.attachStreamHelper(admin, UDID);
      expect(response.ok).toBe(true);
      expect(s.request).toHaveBeenCalledWith(
        'POST',
        '/vendor/serve-sim/grid/api/start',
        {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ udid: UDID }),
        },
      );
    });

    test('an unshared simulator, or a grid shutdown (power off), is refused for an admin', async () => {
      const s = await running();
      await expect(s.service.attachStreamHelper(admin, OTHER)).rejects.toThrow(
        DeviceActionRefusedError,
      );
      await expect(s.service.detachStreamHelper(admin, UDID)).rejects.toThrow(
        'access-denied',
      );
      expect(s.request).not.toHaveBeenCalled();
      await s.service.detachStreamHelper({ kind: 'operator' }, UDID);
      expect(s.request).toHaveBeenCalledWith(
        'POST',
        '/vendor/serve-sim/grid/api/shutdown',
        expect.anything(),
      );
    });

    test('nothing starts a hub the operator has not enabled', async () => {
      const s = setup();
      await expect(s.service.attachStreamHelper(admin, UDID)).rejects.toThrow(
        'hub-unavailable',
      );
      expect(s.spawned).toEqual([]);
    });
  });
});

describe('ffmpeg for Android screens', () => {
  type Row = Awaited<
    ReturnType<
      NonNullable<DeviceToolchainServiceOptions['ffmpegDownloads']>['status']
    >
  >['components'][number];
  function downloads(row: Partial<Row>) {
    const current: Row = {
      component: 'ffmpeg',
      version: '8.0',
      bytes: 31_000_000,
      resolution: { status: 'needs-consent', downloads: [] },
      ...row,
    } as Row;
    let finish: () => void = () => {};
    const startDownload = vi.fn(
      async (_request: { consent: true; components?: readonly string[] }) => ({
        status: { components: [current] },
        completion: new Promise<void>((resolve) => {
          finish = resolve;
        }),
      }),
    );
    return {
      current,
      finish: () => finish(),
      api: {
        status: async () => ({ components: [current] }),
        startDownload,
      } as unknown as NonNullable<
        DeviceToolchainServiceOptions['ffmpegDownloads']
      > & {
        startDownload: typeof startDownload;
      },
    };
  }

  test('a host ffmpeg is ready, and status reports it', async () => {
    const s = setup({ resolveFfmpeg: async () => '/usr/bin/ffmpeg' });
    expect((await s.service.status()).ffmpeg).toEqual({ state: 'ready' });
  });

  test('without a pinned build or download side, setup cannot offer one', async () => {
    expect(
      await setup({ resolveFfmpeg: async () => null }).service.ffmpegState(),
    ).toEqual({ state: 'unavailable' });
    const unsupported = downloads({
      resolution: { status: 'unsupported-platform', platform: 'freebsd-x64' },
    });
    const s = setup({
      resolveFfmpeg: async () => null,
      ffmpegDownloads: unsupported.api,
    });
    expect(await s.service.ffmpegState()).toEqual({ state: 'unavailable' });
    await expect(
      s.service.installFfmpeg({ consent: true }),
    ).rejects.toBeInstanceOf(DeviceFfmpegUnavailableError);
    expect(unsupported.api.startDownload).not.toHaveBeenCalled();
  });

  test('installing needs the literal consent and downloads only ffmpeg', async () => {
    const d = downloads({});
    const s = setup({
      resolveFfmpeg: async () => null,
      ffmpegDownloads: d.api,
    });
    expect(await s.service.ffmpegState()).toEqual({
      state: 'installable',
      version: '8.0',
      bytes: 31_000_000,
    });
    await expect(
      s.service.installFfmpeg({} as { consent: true }),
    ).rejects.toBeInstanceOf(DeviceToolConsentRequiredError);
    expect(d.api.startDownload).not.toHaveBeenCalled();
    const { completion } = await s.service.installFfmpeg({ consent: true });
    expect(d.api.startDownload).toHaveBeenCalledWith({
      consent: true,
      components: ['ffmpeg'],
    });
    d.finish();
    await completion;
  });

  test('progress and a failure are reported as they are', async () => {
    const installing = downloads({
      progress: { receivedBytes: 5, totalBytes: 31_000_000 },
    });
    expect(
      await setup({
        resolveFfmpeg: async () => null,
        ffmpegDownloads: installing.api,
      }).service.ffmpegState(),
    ).toEqual({
      state: 'installing',
      receivedBytes: 5,
      totalBytes: 31_000_000,
    });
    const failed = downloads({
      progress: { receivedBytes: 5, totalBytes: 31_000_000 },
      failure: 'Download failed (503).',
    });
    expect(
      await setup({
        resolveFfmpeg: async () => null,
        ffmpegDownloads: failed.api,
      }).service.ffmpegState(),
    ).toEqual({
      state: 'failed',
      version: '8.0',
      bytes: 31_000_000,
      detail: 'Download failed (503).',
    });
  });

  test('the next device request uses ffmpeg after a consented install', async () => {
    let ffmpeg: string | null = null;
    const download = downloads({});
    const { service, ffmpegAtLaunch } = setup({
      resolveFfmpeg: async () => ffmpeg,
      ffmpegDownloads: download.api,
    });
    service.setHubIdleCheck(() => true);
    try {
      await service.enableHub({ consent: true }).completion;
      expect(ffmpegAtLaunch).toEqual([undefined]);

      const { completion } = await service.installFfmpeg({ consent: true });
      ffmpeg = '/opt/station/ffmpeg';
      download.finish();
      await completion;
      expect((await service.ensureHub())?.ready).toBe(true);
      expect(ffmpegAtLaunch).toEqual([undefined, ffmpeg]);
    } finally {
      await service.disableHub();
    }
  });

  test('an ffmpeg already present is not downloaded again', async () => {
    const d = downloads({});
    const s = setup({
      resolveFfmpeg: async () => '/usr/bin/ffmpeg',
      ffmpegDownloads: d.api,
    });
    await (await s.service.installFfmpeg({ consent: true })).completion;
    expect(d.api.startDownload).not.toHaveBeenCalled();
  });
});
