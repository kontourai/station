import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type { DeviceLabAccount } from '@kontourai/station-contracts/mobile-device';
import type { LocalMobileDeviceHost } from '../mobile-device/mobile-device-host.js';
import { createAndroidAvdResolver } from './android-avd.js';
import type { Allocation, LabDriver } from './device-lab.js';
import { remoteLab } from './device-lab-providers.js';
import type { DeviceSessionService } from './device-session-service.js';
import { deviceHubEnvironment } from './toolchain/device-hub-supervisor.js';

function run(file: string, args: string[], input = '') {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        windowsHide: true,
        timeout: 45_000,
        maxBuffer: 2_097_152,
        env: deviceHubEnvironment(),
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    );
    child.stdin?.on('error', () => {
      /* The tool may exit without a prompt. */
    });
    child.stdin?.end(input);
  });
}
function ownedName(lease: Allocation) {
  if (!/^[a-f0-9-]{36}$/.test(lease.id)) throw new Error('Invalid reservation');
  return `station_lab_${lease.id.replaceAll('-', '').slice(0, 12)}`;
}
async function simulators() {
  const data = JSON.parse(
    await run('xcrun', ['simctl', 'list', 'devices', 'available', '--json']),
  ) as {
    devices: Record<
      string,
      Array<{
        udid: string;
        name: string;
        deviceTypeIdentifier: string;
        state: string;
      }>
    >;
  };
  return Object.entries(data.devices)
    .filter(([runtime]) => runtime.includes('.iOS-'))
    .flatMap(([runtime, rows]) => rows.map((row) => ({ ...row, runtime })));
}
function android() {
  const env = deviceHubEnvironment();
  const sdk = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT;
  if (!sdk || process.platform === 'win32')
    throw new Error('Android SDK required');
  const manager = join(sdk, 'cmdline-tools', 'latest', 'bin', 'avdmanager');
  const names = async () =>
    (await run(join(sdk, 'emulator', 'emulator'), ['-list-avds'])).split(
      /\r?\n/,
    );
  return { sdk, manager, names };
}
function image(sdk: string) {
  const root = join(sdk, 'system-images');
  const arch = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';
  const versions = readdirSync(root)
    .filter((v) => /^android-[\d.]+$/.test(v))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  for (const version of versions) {
    for (const flavor of ['google_apis', 'google_apis_playstore', 'default']) {
      if (existsSync(join(root, version, flavor, arch, 'system.img')))
        return ['system-images', version, flavor, arch].join(';');
    }
  }
  throw new Error('Install a matching Android system image');
}

async function createLocal(account: DeviceLabAccount, lease: Allocation) {
  const name = ownedName(lease);
  lease.deviceName = name;
  if (account.platform === 'ios') {
    const device = (await simulators()).find(
      (d) =>
        d.udid === account.model &&
        /^com\.apple\.CoreSimulator\.SimDeviceType\./.test(
          d.deviceTypeIdentifier,
        ),
    );
    if (!device) throw new Error('Choose an installed simulator');
    // Create empty storage for the same model. Cloning a personal phone would copy its data.
    return run('xcrun', [
      'simctl',
      'create',
      name,
      device.deviceTypeIdentifier,
      device.runtime,
    ]);
  }
  const { manager, sdk } = android();
  await run(
    manager,
    ['create', 'avd', '--name', name, '--package', image(sdk)],
    'no\n',
  );
  return name;
}

export function labDriver(
  host: LocalMobileDeviceHost,
  sessions: DeviceSessionService,
  managed: boolean,
): LabDriver {
  const resolveAvd = createAndroidAvdResolver({ cacheMs: 0 });
  const matches = async (lease: Allocation, platform: string, id: string) =>
    platform === 'ios'
      ? lease.resource === id
      : id === ownedName(lease) || (await resolveAvd(id)) === ownedName(lease);
  return {
    create: async (account, lease, gateway) => {
      if (account.provider !== 'local')
        return remoteLab.create(account, lease, gateway);
      if (!managed || (await host.inventory()).state === 'unavailable')
        throw new Error('Enable the local hub');
      return createLocal(account, lease);
    },
    async inspect(a, lease, gateway) {
      await remoteLab.inspect?.(a, lease, gateway);
    },
    async watching(account, lease) {
      for (const session of sessions.list()) {
        if (
          sessions.inUse(session.sessionId) &&
          session.platform === account.platform &&
          (await matches(lease, account.platform, session.deviceId))
        )
          return true;
      }
      return sessions.isStarting(account.platform, lease.resource ?? '');
    },
    async release(account, lease, gateway) {
      if (account.provider !== 'local')
        return remoteLab.release(account, lease, gateway);
      const name = ownedName(lease);
      const { platform } = account;
      if (sessions.isStarting(platform, lease.resource ?? name))
        throw new Error('Boot in progress');
      for (const session of sessions.list()) {
        if (
          session.platform === platform &&
          (await matches(lease, platform, session.deviceId))
        )
          await sessions.close(session.sessionId);
      }
      if (platform === 'ios') {
        const devices = await simulators();
        const target = devices.find((row) => row.name === name);
        if (!target) {
          if (devices.some((row) => row.udid === lease.resource))
            throw new Error('Device renamed');
          return;
        }
        if (lease.resource && lease.resource !== target.udid)
          throw new Error('Device changed');
        if (target.state !== 'Shutdown')
          await run('xcrun', ['simctl', 'shutdown', target.udid]);
        await run('xcrun', ['simctl', 'delete', target.udid]);
        if ((await simulators()).some((d) => d.udid === target.udid))
          throw new Error('Still present');
        return;
      }
      const { manager, names } = android();
      if (!(await names()).includes(name)) return;
      if (!managed) throw new Error('Local hub required');
      for (let attempt = 0; attempt < 10; attempt++) {
        const inventory = await host.inventory();
        if (inventory.state !== 'ready')
          throw new Error('Incomplete inventory');
        const running = inventory.devices.find(
          (d) => d.platform === 'android' && d.name === name && d.booted,
        );
        if (!running) {
          if (
            !inventory.devices.some(
              (d) =>
                d.platform === 'android' && d.deviceId === name && !d.booted,
            )
          ) {
            await pause(1000);
            continue;
          }
          await run(manager, ['delete', 'avd', '--name', name]);
          if ((await names()).includes(name)) throw new Error('Still present');
          return;
        }
        if ((await resolveAvd(running.deviceId)) !== name)
          throw new Error('Identity changed');
        if (!attempt) await host.shutdown(running);
        await pause(1000);
      }
      throw new Error('Still running');
    },
  };
}
