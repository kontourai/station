// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Copy names the device the person is holding from the platform the real
 * bootstrap resolves: the phone apps never say "this browser" or "this
 * computer", the desktop app says "this computer" and a browser tab says
 * "this browser". Copy about the Station's own machine says "this computer"
 * only where the person may be sitting at it.
 */

const host = vi.hoisted(() => ({ platform: 'web', target: 'ios' }));

vi.mock('../native', () => ({
  get nativePlatformPromise() {
    return Promise.resolve(
      host.platform === 'web'
        ? { platform: 'web' }
        : {
            platform: 'tauri',
            getCapabilityReport: async () => ({
              status: 'ok',
              value: { platform: host.target, capabilities: [] },
            }),
          },
    );
  },
}));

vi.mock('../native/connectionDiscovery', () => ({
  registerNativeConnectionDiscovery: vi.fn(() => () => {}),
}));

vi.mock('../native/bundledLocalProfileBootstrap', () => ({
  bootstrapBundledLocalProfile: vi.fn(async () => ({})),
}));

vi.mock('../native/notify', () => ({
  primeNativeNotifications: vi.fn(),
}));

vi.mock('../native/stationProfileStorage', () => ({
  nativeStationProfileStorage: () => ({
    hydrate: vi.fn(async () => {}),
    authorizeDefaultProfile: vi.fn(async () => true),
    authorizeRememberedProfile: vi.fn(async () => true),
    hasSavedProfiles: vi.fn(() => true),
    subscribeRelayRouteProfiles: vi.fn(() => () => {}),
  }),
}));

async function renderUnderBootstrap() {
  // The profile resolves once per module load, so each case boots fresh.
  vi.resetModules();
  const { PlatformBootstrap } = await import('../PlatformProfileContext');
  const { AccountIdentityConflict } = await import(
    '../../components/AccountIdentityConflict'
  );
  const { BrowserScreenshot } = await import(
    '../../workspace-panes/browser-pane/BrowserScreenshot'
  );
  const { IntegrationEnvironment } = await import(
    '../../views/integrations/IntegrationEnvironment'
  );
  const { StationHttpError } = await import('@kontourai/station-sdk/client');
  const elsewhere = new StationHttpError(403, 'refused', {
    code: 'account_identity_conflict',
    details: { connectedForSomeoneElse: true },
  });
  render(
    <PlatformBootstrap>
      <AccountIdentityConflict
        apiBase="https://station.example.test"
        cause={elsewhere}
        onRecovered={() => {}}
      />
      <BrowserScreenshot
        shot={{
          blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
          host: 'example.test',
          takenAt: new Date(2026, 0, 2, 3, 4, 5),
        }}
        onDismiss={() => {}}
      />
      <IntegrationEnvironment
        form={{ id: 'probe', kind: 'mcp', env: {}, secretEnvKeys: [] }}
        locked
        onUpdate={() => {}}
      />
    </PlatformBootstrap>,
  );
  await screen.findByText(/is connected for someone else/);
}

describe('current-device copy under each platform profile', () => {
  const { createObjectURL, revokeObjectURL } = URL;
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:screenshot');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  });

  it.each([
    [
      'the iOS app',
      'tauri',
      'ios',
      'This device',
      'on this device',
      'on the computer Station runs on',
    ],
    [
      'the Android app',
      'tauri',
      'android',
      'This device',
      'on this device',
      'on the computer Station runs on',
    ],
    [
      'the macOS desktop app',
      'tauri',
      'macos',
      'This computer',
      'on this computer',
      'on this computer',
    ],
    [
      'the Windows desktop app',
      'tauri',
      'windows',
      'This computer',
      'on this computer',
      'on this computer',
    ],
    [
      'a browser tab',
      'web',
      'web',
      'This browser',
      'in this browser',
      'on this computer',
    ],
  ])(
    '%s names its own device and the Station’s',
    async (_name, platform, target, sentenceStart, location, onStation) => {
      host.platform = platform;
      host.target = target;
      await renderUnderBootstrap();

      expect(
        screen.getByText(`${sentenceStart} is connected for someone else`),
      ).toBeTruthy();
      expect(
        screen.getByText(`Screenshot ready. Copy is unavailable ${location}.`),
      ).toBeTruthy();
      expect(
        screen.getByText(
          `Values are kept in Station’s secret store ${onStation}.`,
        ),
      ).toBeTruthy();
      if (platform === 'tauri' && sentenceStart === 'This device')
        expect(document.body.textContent).not.toMatch(
          /this (?:browser|computer)/i,
        );
    },
  );
});
