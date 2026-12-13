// @vitest-environment jsdom

/**
 * The device setup wizard (#1970) over a stubbed `fetch` and a real
 * QueryClient: every state it shows is a server status it was handed, and
 * every switch sends the consent its step describes — and nothing before.
 */
import type {
  DeviceToolchainStatus,
  DeviceToolState,
} from '@kontourai/station-contracts/device-toolchain';
import type { MobileDeviceInventory } from '@kontourai/station-contracts/mobile-device';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'authority-1',
  }),
}));
// The live Device pane reads the active Project (its `?projectSlug=`);
// the operator here has none.
vi.mock('../../../hooks/useActiveProject', () => ({
  useActiveProject: () => ({
    projectSlug: null,
    projectName: null,
    workingDirectory: null,
  }),
}));

import {
  ANDROID_DEVICE,
  authorizeScope,
  click,
  IOS_DEVICE,
  partialInventory,
  readyInventory,
  renderInQueryClient,
  STOPPED_AVD,
  unavailableInventory,
} from '../../__tests__/deviceWorkspacePaneHarness';
import { DeviceWorkspacePane } from '../../DeviceWorkspacePane';
import DeviceSetupWizard from '../DeviceSetupWizard';

const SCOPE = { apiBase: 'http://station.test', authorityKey: 'authority-1' };

function status(
  overrides: Partial<DeviceToolchainStatus> = {},
): DeviceToolchainStatus {
  return {
    managedBy: 'station',
    canManage: true,
    hub: {
      tool: 'expo-device-hub',
      state: 'needs-consent',
      requiredVersion: '0.10.1',
    },
    agentDevice: {
      tool: 'agent-device',
      state: 'needs-consent',
      requiredVersion: '0.21.12',
    },
    hubProcess: { state: 'stopped' },
    hubSource: 'none',
    hubEnabled: false,
    agentAccess: false,
    platforms: [
      { platform: 'ios', ready: true, reason: 'ready' },
      { platform: 'android', ready: false, reason: 'emulator-missing' },
    ],
    ...overrides,
  };
}

const INSTALLED_HUB: DeviceToolState = {
  tool: 'expo-device-hub',
  state: 'installed',
  version: '0.10.1',
};

interface Plan {
  status: () => DeviceToolchainStatus | { status: number };
  inventory?: MobileDeviceInventory;
  shares?: () => unknown[];
  avds?: Record<string, string>;
}

function stub(plan: Plan) {
  const posts: Array<{ path: string; body: unknown }> = [];
  const reads: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const json = (value: unknown, statusCode = 200) =>
        new Response(JSON.stringify(value), {
          status: statusCode,
          headers: { 'Content-Type': 'application/json' },
        });
      if (url.pathname === '/api/mobile-devices/hosts/local/devices')
        return json({ success: true, data: plan.inventory });
      if (url.pathname === '/api/mobile-devices/shares/avds')
        return json({
          success: true,
          data: Object.fromEntries(
            url.searchParams
              .getAll('serial')
              .map((serial) => [serial, plan.avds?.[serial] ?? null]),
          ),
        });
      if (url.pathname.startsWith('/api/mobile-devices/shares')) {
        const method = init?.method ?? 'GET';
        if (method === 'GET')
          return json({ success: true, data: plan.shares?.() ?? [] });
        posts.push({
          path: `${method} ${url.pathname.replace('/api/mobile-devices/', '')}`,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return json({ success: true, data: {} }, method === 'POST' ? 201 : 200);
      }
      if (url.pathname.startsWith('/api/mobile-devices/toolchain')) {
        if ((init?.method ?? 'GET') === 'POST') {
          posts.push({
            path: url.pathname.replace('/api/mobile-devices/', ''),
            body: JSON.parse(String(init?.body ?? '{}')),
          });
        } else reads.push(url.pathname + url.search);
        if (url.pathname.endsWith('/versions'))
          return json({
            success: true,
            data: {
              checkedAt: '2026-09-22T00:00:00.000Z',
              tools: [
                {
                  tool: 'expo-device-hub',
                  required: '0.10.1',
                  installed: ['0.9.0', '0.10.1'],
                  running: '0.10.1',
                },
                {
                  tool: 'agent-device',
                  required: '0.21.12',
                  installed: [],
                  running: null,
                },
              ],
            },
          });
        const current = plan.status();
        if ('status' in current && typeof current.status === 'number')
          return json(
            { success: false, code: 'access-denied' },
            current.status,
          );
        return json({ success: true, data: current });
      }
      throw new Error(`Unexpected request ${url}`);
    }),
  );
  return { posts, reads };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function mountWizard() {
  authorizeScope(SCOPE);
  const onClose = vi.fn();
  renderInQueryClient(
    <DeviceSetupWizard requestScope={SCOPE} onClose={onClose} />,
  );
  return { onClose };
}

describe('device setup wizard', () => {
  test('nothing is installed until the hub switch is turned on, which sends consent', async () => {
    const log = stub({ status: () => status() });
    mountWizard();
    const toggle = await screen.findByRole('switch', {
      name: 'Turn on device helper',
    });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/Turning this on is your consent/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(log.posts).toEqual([]);
    await click(toggle);
    await waitFor(() =>
      expect(log.posts).toEqual([
        { path: 'toolchain/hub', body: { enabled: true, consent: true } },
      ]),
    );
  });

  test('an install in progress names its step', async () => {
    stub({
      status: () =>
        status({
          hubEnabled: true,
          hub: {
            tool: 'expo-device-hub',
            state: 'installing',
            requiredVersion: '0.10.1',
            phase: 'downloading',
            step: 2,
            totalSteps: 4,
            startedAt: '2026-09-22T00:00:00.000Z',
          },
        }),
    });
    mountWizard();
    expect(
      await screen.findByText(
        'Installing the device helper… (step 2 of 4: downloading)',
      ),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole('switch', {
          name: 'Turn on device helper',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test('a failed install says why and Retry re-sends consent', async () => {
    const log = stub({
      status: () =>
        status({
          hubEnabled: true,
          hub: {
            tool: 'expo-device-hub',
            state: 'failed',
            requiredVersion: '0.10.1',
            reason: 'integrity-mismatch',
            detail: 'node_modules/ws was installed with the wrong integrity.',
            retryable: true,
          },
        }),
    });
    mountWizard();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'node_modules/ws was installed with the wrong integrity.',
    );
    await click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(log.posts).toEqual([
        { path: 'toolchain/hub', body: { enabled: true, consent: true } },
      ]),
    );
  });

  test('a helper that is turned on but not installed offers Install, which re-sends consent', async () => {
    const log = stub({
      status: () =>
        status({
          hubEnabled: true,
          hub: {
            tool: 'expo-device-hub',
            state: 'not-installed',
            requiredVersion: '0.10.1',
          },
        }),
    });
    mountWizard();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'Install the device helper 0.10.1 to finish setup.',
    );
    expect(
      (screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() =>
      expect(log.posts).toEqual([
        { path: 'toolchain/hub', body: { enabled: true, consent: true } },
      ]),
    );
  });

  test('agent access that is on but not installed offers Install for the agent tools', async () => {
    const log = stub({
      inventory: {
        hostId: 'local',
        state: 'ready',
        observedAt: '2026-09-22T00:00:00.000Z',
        devices: [],
      },
      status: () =>
        status({
          hubEnabled: true,
          hub: INSTALLED_HUB,
          hubSource: 'managed',
          hubProcess: {
            state: 'running',
            version: '0.10.1',
            startedAt: '2026-09-22T00:00:00.000Z',
          },
          agentAccess: true,
          agentDevice: {
            tool: 'agent-device',
            state: 'not-installed',
            requiredVersion: '0.21.12',
          },
        }),
    });
    mountWizard();
    await screen.findByText('The device helper is ready.');
    await click(screen.getByRole('button', { name: 'Continue' }));
    await click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      screen.getByText('Install agent tools 0.21.12 to finish setup.'),
    ).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() =>
      expect(log.posts).toEqual([
        {
          path: 'toolchain/agent-access',
          body: { enabled: true, consent: true },
        },
      ]),
    );
  });

  test('missing user Node/npm gives setup guidance and can be checked again', async () => {
    const log = stub({
      status: () =>
        status({
          hubEnabled: true,
          hub: INSTALLED_HUB,
          hubProcess: {
            state: 'blocked',
            detail:
              'Install Node.js 24 or later with npm and make node available on your PATH to use device tools.',
          },
        }),
    });
    mountWizard();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Install Node.js 24 or later with npm');
    expect(alert.textContent).not.toContain('missing binary');
    await click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() =>
      expect(log.posts).toEqual([{ path: 'toolchain/hub/start', body: {} }]),
    );
  });

  test('a crashed hub offers Start again', async () => {
    const log = stub({
      status: () =>
        status({
          hubEnabled: true,
          hub: INSTALLED_HUB,
          hubProcess: {
            state: 'crashed',
            attempts: 5,
            detail: 'The device helper exited (1).',
          },
        }),
    });
    mountWizard();
    await screen.findByText(/stopped after repeated failures/);
    await click(screen.getByRole('button', { name: 'Start again' }));
    await waitFor(() =>
      expect(log.posts).toEqual([{ path: 'toolchain/hub/start', body: {} }]),
    );
  });

  test('an older install offers Update with the required version', async () => {
    const log = stub({
      status: () =>
        status({
          hubEnabled: true,
          hub: {
            tool: 'expo-device-hub',
            state: 'update-available',
            installedVersion: '0.9.0',
            requiredVersion: '0.10.1',
          },
        }),
    });
    mountWizard();
    await screen.findByText(
      /0\.9\.0 is installed; Station now requires 0\.10\.1/,
    );
    await click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() =>
      expect(log.posts).toEqual([
        { path: 'toolchain/update', body: { tool: 'expo-device-hub' } },
      ]),
    );
  });

  test('a ready hub continues to platform readiness, then agent access (off by default)', async () => {
    const log = stub({
      inventory: {
        hostId: 'local',
        state: 'ready',
        observedAt: '2026-09-22T00:00:00.000Z',
        devices: [],
      },
      status: () =>
        status({
          hubEnabled: true,
          hub: INSTALLED_HUB,
          hubSource: 'managed',
          hubProcess: {
            state: 'running',
            version: '0.10.1',
            startedAt: '2026-09-22T00:00:00.000Z',
          },
        }),
    });
    mountWizard();
    await screen.findByText('The device helper is ready.');
    await click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByText(/Xcode › Settings › Components/),
    ).toBeTruthy();
    expect(screen.getByText(/The Android Emulator is missing/)).toBeTruthy();

    await click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() =>
      expect(log.reads).toContain('/api/mobile-devices/toolchain?recheck=1'),
    );
    await click(screen.getByRole('button', { name: 'Continue' }));
    const agent = screen.getByRole('switch', {
      name: 'Allow agents to control devices',
    });
    expect(agent.getAttribute('aria-checked')).toBe('false');
    expect(
      screen.getByText(
        'Leave this off to keep manual device controls without giving agents access.',
      ),
    ).toBeTruthy();
    expect(log.posts).toEqual([]);
    await click(agent);
    await waitFor(() =>
      expect(log.posts).toEqual([
        {
          path: 'toolchain/agent-access',
          body: { enabled: true, consent: true },
        },
      ]),
    );
  });

  const readyHub = {
    hubEnabled: true,
    hub: INSTALLED_HUB,
    hubSource: 'managed' as const,
    hubProcess: {
      state: 'running' as const,
      version: '0.10.1',
      startedAt: '2026-09-22T00:00:00.000Z',
    },
  };
  const noFfmpeg = [
    {
      platform: 'ios' as const,
      ready: false,
      reason: 'requires-macos' as const,
    },
    {
      platform: 'android' as const,
      ready: false,
      reason: 'ffmpeg-missing' as const,
    },
  ];

  test('Check again distinguishes incomplete discovery from missing devices and updates sharing', async () => {
    const plan: Plan = {
      status: () =>
        status({
          ...readyHub,
          platforms: [
            { platform: 'ios', ready: true, reason: 'ready' },
            { platform: 'android', ready: true, reason: 'ready' },
          ],
        }),
      inventory: partialInventory(),
    };
    stub(plan);
    mountWizard();
    await screen.findByText('The device helper is ready.');
    await click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText(/may be incomplete/);
    expect(screen.queryByText(/Create device/)).toBeNull();
    await screen.findByText(IOS_DEVICE.name);

    plan.inventory = readyInventory([IOS_DEVICE]);
    await click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText(/Create device/);

    plan.inventory = readyInventory([IOS_DEVICE, STOPPED_AVD]);
    await click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText(STOPPED_AVD.name);
    expect(screen.getByText(/1 stopped/i)).toBeTruthy();
    expect(screen.queryByText(/Create device/)).toBeNull();
  });

  test('missing ffmpeg offers Install ffmpeg, which says what it downloads and sends consent', async () => {
    const log = stub({
      status: () =>
        status({
          ...readyHub,
          platforms: noFfmpeg,
          ffmpeg: { state: 'installable', version: '8.0', bytes: 31_000_000 },
        }),
    });
    mountWizard();
    await screen.findByText('The device helper is ready.');
    await click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      screen.getByText(
        /By installing, you agree to download ffmpeg 8\.0 \(\s*31 MB\) into Station’s own folder\./,
      ),
    ).toBeTruthy();
    expect(log.posts).toEqual([]);
    await click(screen.getByRole('button', { name: 'Install ffmpeg' }));
    await waitFor(() =>
      expect(log.posts).toEqual([
        { path: 'toolchain/ffmpeg', body: { consent: true } },
      ]),
    );
  });

  test('an ffmpeg install shows progress, and a failure says why and offers Retry', async () => {
    let current: DeviceToolchainStatus['ffmpeg'] = {
      state: 'installing',
      receivedBytes: 12_000_000,
      totalBytes: 31_000_000,
    };
    const log = stub({
      status: () =>
        status({ ...readyHub, platforms: noFfmpeg, ffmpeg: current }),
    });
    mountWizard();
    await screen.findByText('The device helper is ready.');
    await click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText(/Installing ffmpeg… 12 MB of 31 MB/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Install/ })).toBeNull();
    current = {
      state: 'failed',
      version: '8.0',
      bytes: 31_000_000,
      detail: 'Download failed (503).',
    };
    await click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText(
      /ffmpeg did not install: Download failed \(503\)\./,
    );
    await click(screen.getByRole('button', { name: 'Retry install' }));
    await waitFor(() =>
      expect(log.posts).toEqual([
        { path: 'toolchain/ffmpeg', body: { consent: true } },
      ]),
    );
  });

  test('where Station cannot offer ffmpeg, setup keeps the install-it-yourself message', async () => {
    stub({
      status: () =>
        status({
          ...readyHub,
          platforms: noFfmpeg,
          ffmpeg: { state: 'unavailable' },
        }),
    });
    mountWizard();
    await screen.findByText('The device helper is ready.');
    await click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      screen.getByText(
        /ffmpeg was not found, so Android screens cannot be shown/,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Install ffmpeg/ })).toBeNull();
  });

  test('a caller who is not the operator is told so, with no switch to press', async () => {
    stub({ status: () => ({ status: 403 }) });
    mountWizard();
    expect(
      await screen.findByText('Ask the Station operator to set up devices.'),
    ).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  test('Versions shows running, required and installed, managed by Station', async () => {
    stub({ status: () => status() });
    mountWizard();
    await click(await screen.findByRole('button', { name: 'Versions' }));
    const panel = await screen.findByRole('region', {
      name: 'Device tool versions',
    });
    await waitFor(() => expect(panel.textContent).toContain('0.9.0, 0.10.1'));
    expect(panel.textContent).toContain('Managed by Station');
    expect(panel.textContent).toContain('Not running');
  });
});

describe('device sharing (D12)', () => {
  const readyStatus = () =>
    status({
      hubEnabled: true,
      hub: INSTALLED_HUB,
      hubSource: 'managed',
      hubProcess: {
        state: 'running',
        version: '0.10.1',
        startedAt: '2026-09-22T00:00:00.000Z',
      },
    });
  const IPHONE = '6E8C08FA-3A81-4347-90B9-AD41B7FAE876';

  test('the operator shares a device with a Project, and can stop sharing it', async () => {
    const log = stub({
      status: readyStatus,
      inventory: {
        hostId: 'local',
        state: 'ready',
        observedAt: '2026-09-22T00:00:00.000Z',
        devices: [
          {
            hostId: 'local',
            platform: 'ios',
            deviceId: IPHONE,
            name: 'iPhone 17 Pro',
            runtime: 'iOS 26.5',
            booted: true,
          },
        ],
      },
      shares: () => [
        { projectId: 'p-alpha', projectSlug: 'alpha', shares: [] },
        {
          projectId: 'p-beta',
          projectSlug: 'beta',
          shares: [{ platform: 'ios', deviceId: IPHONE, label: 'iPhone' }],
        },
      ],
    });
    mountWizard();
    await screen.findByText('The device helper is ready.');
    await click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Shared with beta.')).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Share with Project…' }));
    const select = screen.getByLabelText('Project') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'alpha' } });
    await click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() =>
      expect(log.posts).toEqual([
        {
          path: 'POST shares',
          body: {
            projectSlug: 'alpha',
            platform: 'ios',
            deviceId: IPHONE,
            label: 'iPhone 17 Pro',
          },
        },
      ]),
    );
    await click(screen.getByRole('button', { name: 'Stop sharing with beta' }));
    await waitFor(() =>
      expect(log.posts.at(-1)).toEqual({
        path: `DELETE shares/beta/ios/${IPHONE}`,
        body: undefined,
      }),
    );
  });

  test('a reused emulator port cannot retain the old device’s sharing controls after a refresh', async () => {
    const plan: Plan = {
      status: readyStatus,
      inventory: readyInventory([ANDROID_DEVICE]),
      avds: { [ANDROID_DEVICE.deviceId]: 'Pixel_A' },
      shares: () => [
        {
          projectId: 'p-beta',
          projectSlug: 'beta',
          shares: [
            { platform: 'android', deviceId: 'Pixel_A', label: 'Pixel' },
          ],
        },
      ],
    };
    const log = stub(plan);
    mountWizard();
    await screen.findByText('The device helper is ready.');
    await click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('button', { name: 'Stop sharing with beta' });

    plan.inventory = readyInventory([
      { ...ANDROID_DEVICE, name: 'Replacement' },
    ]);
    plan.avds = {};
    await click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText('Replacement');
    await screen.findByText(/Sharing status unknown/);
    expect(screen.queryByText('Not shared with any Project.')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Stop sharing|Share with Project/ }),
    ).toBeNull();

    plan.avds[ANDROID_DEVICE.deviceId] = 'Pixel_B';
    await click(screen.getByRole('button', { name: 'Check sharing' }));
    await click(
      await screen.findByRole('button', { name: 'Share with Project…' }),
    );
    fireEvent.change(screen.getByLabelText('Project'), {
      target: { value: 'beta' },
    });
    await click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() =>
      expect(log.posts.at(-1)).toMatchObject({
        path: 'POST shares',
        body: { deviceId: 'Pixel_B', projectSlug: 'beta' },
      }),
    );
  });

  test('a running emulator, listed by serial, shows the shares of the AVD running there', async () => {
    const log = stub({
      status: readyStatus,
      avds: { 'emulator-5554': 'Pixel_A' },
      inventory: {
        hostId: 'local',
        state: 'ready',
        observedAt: '2026-09-22T00:00:00.000Z',
        devices: [
          {
            hostId: 'local',
            platform: 'android',
            deviceId: 'emulator-5554',
            name: 'Pixel 9',
            runtime: 'Android 16',
            booted: true,
          },
        ],
      },
      shares: () => [
        {
          projectId: 'p-beta',
          projectSlug: 'beta',
          shares: [
            { platform: 'android', deviceId: 'Pixel_A', label: 'Pixel' },
          ],
        },
      ],
    });
    mountWizard();
    await screen.findByText('The device helper is ready.');
    await click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Shared with beta.')).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Stop sharing with beta' }));
    await waitFor(() =>
      expect(log.posts.at(-1)).toEqual({
        path: 'DELETE shares/beta/android/Pixel_A',
        body: undefined,
      }),
    );
  });

  test('a Project admin is told to ask the operator, with no switch to press', async () => {
    stub({ status: () => ({ ...readyStatus(), canManage: false }) });
    mountWizard();
    expect(
      await screen.findByText('Ask the Station operator to set up devices.'),
    ).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test('the hub step says what the guard actually guarantees', async () => {
    stub({ status: () => status() });
    mountWizard();
    expect(
      await screen.findByText(
        /Station runs the device helper locally and only answers requests from Station itself\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/where only Station can reach it/)).toBeNull();
  });
});

describe('Device pane entry', () => {
  test('setup stays open when enabling the helper replaces the first-run card with the picker', async () => {
    let enabled = false;
    const plan: Plan = {
      status: () =>
        enabled
          ? status({
              hubEnabled: true,
              hub: INSTALLED_HUB,
              hubSource: 'managed',
              hubProcess: {
                state: 'running',
                version: '0.10.1',
                startedAt: '2026-09-22T00:00:00.000Z',
              },
            })
          : status(),
      inventory: unavailableInventory('not-configured'),
    };
    const log = stub(plan);
    authorizeScope(SCOPE);
    renderInQueryClient(<DeviceWorkspacePane />);
    await click(await screen.findByRole('button', { name: 'Set up devices' }));
    const enable = await screen.findByRole('switch', {
      name: 'Turn on device helper',
    });
    enabled = true;
    plan.inventory = {
      ...readyInventory([IOS_DEVICE]),
      canManageDevices: true,
    };
    await click(enable);
    await screen.findByText('The device helper is ready.');
    await click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('list', { name: 'Device sharing' });
    expect(
      screen.getByText(/use devices locally without sharing/),
    ).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('switch', {
      name: 'Allow agents to control devices',
    });
    await click(screen.getByRole('button', { name: 'Done' }));
    await screen.findByRole('button', { name: 'Open iPhone 17 Pro' });
    expect(log.posts).toEqual([
      { path: 'toolchain/hub', body: { enabled: true, consent: true } },
    ]);
    await click(screen.getByRole('button', { name: 'Manage devices' }));
    await screen.findByRole('switch', { name: 'Turn on device helper' });
  });
});
