// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const profileStorage = vi.hoisted(() => ({
  hydrate: vi.fn(async () => {}),
  authorizeDefaultProfile: vi.fn(async () => true),
  authorizeRememberedProfile: vi.fn(async () => true),
  hasSavedProfiles: vi.fn(() => true),
  subscribeRelayRouteProfiles: vi.fn(() => () => {}),
}));

const nativeTarget = vi.hoisted(() => ({ platform: 'ios' }));
const unregisterDiscovery = vi.hoisted(() => vi.fn());

vi.mock('../native', () => ({
  nativePlatformPromise: Promise.resolve({
    platform: 'tauri',
    getCapabilityReport: async () => ({
      status: 'ok',
      value: {
        platform: nativeTarget.platform,
        capabilities: [],
        devBuild: true,
      },
    }),
  }),
}));

vi.mock('../native/connectionDiscovery', () => ({
  registerNativeConnectionDiscovery: vi.fn(() => unregisterDiscovery),
}));

vi.mock('../native/bundledLocalProfileBootstrap', () => ({
  bootstrapBundledLocalProfile: vi.fn(async () => ({})),
}));

vi.mock('../native/notify', () => ({
  primeNativeNotifications: vi.fn(),
}));

vi.mock('../native/stationProfileStorage', () => ({
  nativeStationProfileStorage: () => profileStorage,
}));

async function renderFreshBootstrap() {
  // The bootstrap runs once per module load (`profileReady`), so each case
  // needs a fresh module registry to observe its own boot.
  vi.resetModules();
  const { PlatformBootstrap } = await import('../PlatformProfileContext');
  const { primeNativeNotifications } = await import('../native/notify');
  const { registerNativeConnectionDiscovery } = await import(
    '../native/connectionDiscovery'
  );
  render(
    <PlatformBootstrap>
      <div>boot child</div>
    </PlatformBootstrap>,
  );
  await screen.findByText('boot child');
  await waitFor(() =>
    expect(registerNativeConnectionDiscovery).toHaveBeenCalledOnce(),
  );
  return vi.mocked(primeNativeNotifications);
}

describe('PlatformBootstrap notification priming', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    profileStorage.hasSavedProfiles.mockReturnValue(true);
    nativeTarget.platform = 'ios';
  });

  it('primes notifications at boot when a saved Station exists', async () => {
    const prime = await renderFreshBootstrap();
    const { registerNativeConnectionDiscovery } = await import(
      '../native/connectionDiscovery'
    );
    // Mobile Nearby keeps its unconditional provider.
    expect(registerNativeConnectionDiscovery).toHaveBeenCalledWith({
      desktopAdmission: false,
    });
    expect(profileStorage.hasSavedProfiles).toHaveBeenCalled();
    expect(prime).toHaveBeenCalledOnce();
  });

  it('skips the boot prime on a fresh device with no saved Station', async () => {
    profileStorage.hasSavedProfiles.mockReturnValue(false);
    const prime = await renderFreshBootstrap();
    expect(prime).not.toHaveBeenCalled();
  });

  it.each(['windows', 'macos'])(
    'registers Nearby in a trusted %s desktop shell and disposes its provider on unmount',
    async (platform) => {
      nativeTarget.platform = platform;
      await renderFreshBootstrap();
      const { registerNativeConnectionDiscovery } = await import(
        '../native/connectionDiscovery'
      );
      // Desktop is offered only once the selected Station admits the preview;
      // macOS also names where a denied Local Network choice is changed.
      expect(registerNativeConnectionDiscovery).toHaveBeenCalledWith({
        desktopAdmission: true,
        ...(platform === 'macos'
          ? {
              permissionDeniedRemedy: expect.stringContaining(
                'System Settings › Privacy & Security › Local Network',
              ),
            }
          : {}),
      });
      expect(unregisterDiscovery).not.toHaveBeenCalled();
      cleanup();
      expect(unregisterDiscovery).toHaveBeenCalledOnce();
    },
  );

  it('keeps Nearby unregistered in a Linux desktop shell', async () => {
    nativeTarget.platform = 'linux';
    document.documentElement.classList.remove('is-dev-build');
    vi.resetModules();
    const { PlatformBootstrap } = await import('../PlatformProfileContext');
    const { registerNativeConnectionDiscovery } = await import(
      '../native/connectionDiscovery'
    );
    render(
      <PlatformBootstrap>
        <div>boot child</div>
      </PlatformBootstrap>,
    );
    await screen.findByText('boot child');
    // The dev-build marker is applied by an effect declared after the
    // discovery effect, so once it appears for this resolved Linux profile the
    // discovery effect has already run and declined to register.
    await waitFor(() =>
      expect(document.documentElement.classList.contains('is-dev-build')).toBe(
        true,
      ),
    );
    expect(registerNativeConnectionDiscovery).not.toHaveBeenCalled();
  });
});
