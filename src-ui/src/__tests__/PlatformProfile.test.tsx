/**
 * @vitest-environment jsdom
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { completeNativeCapabilityReport } from '../platform/native/__tests__/completeNativeCapabilityReportFixture';
import type {
  NativeCapabilityReport,
  NativeCommandResult,
  NativeCompileTarget,
  NativePlatformAdapter,
} from '../platform/native/types';

type PlatformProfileAdapter = Pick<
  NativePlatformAdapter,
  'platform' | 'getCapabilityReport' | 'getBundledServerStatus'
>;

const state = vi.hoisted(() => ({
  adapter: null as PlatformProfileAdapter | null,
  profileHydrate: async () => {},
  profileRefresh: async () => false,
  relayProfileListeners: new Set<() => void>(),
  openLastStationOnLaunch: true,
  authorizeDefaultProfile: async (_forgetRememberedSelection?: boolean) =>
    false,
  authorizeRememberedProfile: async () => false,
  persistsClientSelection: false,
  authorizeActiveConnection: async (
    _connectionId: string,
    _explicit?: boolean,
  ) => false,
}));

vi.mock('../platform/native', () => ({
  get nativePlatformPromise() {
    return Promise.resolve(state.adapter);
  },
}));

vi.mock('../platform/native/stationProfileStorage', () => ({
  nativeStationProfileStorage: (persistSelection: boolean) => {
    state.persistsClientSelection = persistSelection;
    return {
      hydrate: () => state.profileHydrate(),
      refresh: () => state.profileRefresh(),
      subscribeRelayRouteProfiles: (listener: () => void) => {
        state.relayProfileListeners.add(listener);
        return () => {
          state.relayProfileListeners.delete(listener);
        };
      },
      get: () => null,
      set: () => {},
      remove: () => {},
      commitVerifiedPairing: async () => {},
      makeDefault: async () => {
        throw new Error('not used');
      },
      authorizeDefaultProfile: (forgetRememberedSelection?: boolean) =>
        state.authorizeDefaultProfile(forgetRememberedSelection),
      authorizeRememberedProfile: () => state.authorizeRememberedProfile(),
      hasSavedProfiles: () => true,
      authorizeActiveConnection: (connectionId: string, explicit?: boolean) =>
        state.authorizeActiveConnection(connectionId, explicit),
      credentialEntries: () => [],
    };
  },
}));

// Native discovery behavior belongs to native/__tests__/connectionDiscovery.test.ts.
vi.mock('../platform/native/connectionDiscovery', () => ({
  registerNativeConnectionDiscovery: () => () => {},
}));

vi.mock('../lib/device-settings-store', () => ({
  deviceSettingsStore: {
    get: () => state.openLastStationOnLaunch,
  },
}));

vi.mock('@kontourai/station-sdk', () => ({
  FullScreenLoader: ({
    label,
    message,
    action,
  }: {
    label?: string;
    message?: string;
    action?: ReactNode;
  }) => (
    <div>
      {label}
      {message}
      {action}
    </div>
  ),
}));

function platformProfileAdapter(
  overrides: Pick<PlatformProfileAdapter, 'platform' | 'getCapabilityReport'>,
) {
  return {
    ...overrides,
    // These profile-derivation tests do not own a real bundled service. Return
    // a terminal adapter error so the desktop bootstrap exits immediately
    // instead of polling a capability the fixture never intended to model.
    getBundledServerStatus: async () => ({
      status: 'error' as const,
      command: 'bundled-server-status' as const,
      message: 'not available in the platform-profile fixture',
    }),
  } satisfies PlatformProfileAdapter;
}

function tauriAdapter(
  target: NativeCompileTarget,
  trayState: 'enabled' | 'disabled',
) {
  return platformProfileAdapter({
    platform: 'tauri' as const,
    getCapabilityReport: async (): Promise<
      NativeCommandResult<NativeCapabilityReport>
    > => ({
      status: 'ok',
      value: {
        platform: target,
        capabilities: [
          {
            id: 'desktop-tray',
            state: trayState,
            reason: 'fixture',
          },
        ],
      },
    }),
  });
}

async function resolveProfile(adapter: typeof state.adapter) {
  state.adapter = adapter;
  vi.resetModules();
  const mod = await import('../platform/PlatformProfileContext');
  function Probe() {
    return (
      <span data-testid="profile">
        {JSON.stringify(mod.usePlatformProfile())}
      </span>
    );
  }
  render(
    <mod.PlatformBootstrap>
      <Probe />
    </mod.PlatformBootstrap>,
  );
  const node = await screen.findByTestId('profile');
  // `findByTestId` settles on the element being queryable — that is the commit,
  // not the passive-effect flush that stamps `<html>`. Treating it as "the
  // render is finished" is what let assertions about the root class read a
  // half-applied render (archive#1079). Flush the effects explicitly so every
  // caller gets a settled tree; this is an ordering fix, not a longer wait.
  await act(async () => {});
  return JSON.parse(node.textContent ?? '{}');
}

async function resolveProfileWithFakeTimers(adapter: typeof state.adapter) {
  state.adapter = adapter;
  vi.resetModules();
  const mod = await import('../platform/PlatformProfileContext');
  function Probe() {
    return (
      <>
        <span data-testid="profile">{mod.usePlatformProfile().target}</span>
        <span data-testid="profile-store-epoch">
          {mod.useNativeProfileStoreEpoch()}
        </span>
      </>
    );
  }
  render(
    <mod.PlatformBootstrap>
      <Probe />
    </mod.PlatformBootstrap>,
  );
  // Avoid `findBy*` here: its retry timer deliberately does not advance while
  // this test owns fake clock time. The native Platform Profile promise resolves in the
  // microtask queue, which `act` flushes directly.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(screen.getByTestId('profile')).toBeTruthy();
  return mod;
}

const readStartupTheme = () =>
  readFileSync(
    resolve(import.meta.dirname, '../../public/startup-theme.js'),
    'utf8',
  );

describe('PlatformProfile derivation', () => {
  // Unmount before asserting rather than scrubbing `is-desktop-mac` by hand.
  // This file used to remove the class between tests to compensate for
  // `PlatformBootstrap` adding it and never taking it back off; the context now
  // unwinds its own root tag, and dropping the compensation is what keeps the
  // "disabled tray" test below able to see a leak if that ever regresses.
  afterEach(() => {
    cleanup();
    state.profileHydrate = async () => {};
    state.profileRefresh = async () => false;
    state.openLastStationOnLaunch = true;
    state.persistsClientSelection = false;
    state.authorizeDefaultProfile = async () => false;
    state.authorizeRememberedProfile = async () => false;
    state.authorizeActiveConnection = async (
      _connectionId: string,
      _explicit?: boolean,
    ) => false;
    expect(document.documentElement.classList.contains('is-desktop-mac')).toBe(
      false,
    );
  });

  test('iOS can open its authorized Station when the app name stalls', async () => {
    vi.useFakeTimers();
    let resolveName!: (value: string) => void;
    const name = new Promise<string>((resolve) => {
      resolveName = resolve;
    });
    const getName = vi.fn(() => name);
    vi.doMock('@tauri-apps/api/app', () => ({ getName }));
    state.adapter = tauriAdapter('ios', 'disabled');
    const authorize = vi.fn(async () => true);
    state.authorizeRememberedProfile = authorize;
    vi.resetModules();
    try {
      const { PlatformBootstrap, usePlatformProfile } = await import(
        '../platform/PlatformProfileContext'
      );
      const { result } = renderHook(usePlatformProfile, {
        wrapper: PlatformBootstrap,
      });
      await act(async () => vi.dynamicImportSettled());
      expect(getName).toHaveBeenCalledOnce();
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      await act(async () => vi.dynamicImportSettled());
      expect(result.current).toMatchObject({
        target: 'ios',
        productName: 'Station',
      });
      expect(authorize).toHaveBeenCalledOnce();

      await act(async () => resolveName('Station Nightly'));
      expect(result.current.productName).toBe('Station');
      expect(authorize).toHaveBeenCalledOnce();
    } finally {
      await act(async () => {
        resolveName('Station Nightly');
        await vi.dynamicImportSettled();
      });
      vi.doUnmock('@tauri-apps/api/app');
      vi.useRealTimers();
    }
  });

  test('offers recovery when iOS never returns its saved Station list', async () => {
    vi.useFakeTimers();
    let resolveRead!: () => void;
    const read = new Promise<void>((resolve) => {
      resolveRead = resolve;
    });
    const profileRead = vi.fn(() => read);
    state.adapter = tauriAdapter('ios', 'disabled');
    state.profileHydrate = profileRead;
    const authorize = vi.fn(async () => true);
    state.authorizeRememberedProfile = authorize;
    vi.resetModules();
    try {
      const { PlatformBootstrap } = await import(
        '../platform/PlatformProfileContext'
      );
      render(
        <PlatformBootstrap>
          <div>Workspace</div>
        </PlatformBootstrap>,
      );
      await act(async () => vi.dynamicImportSettled());
      expect(profileRead).toHaveBeenCalledOnce();
      await act(async () => vi.advanceTimersByTimeAsync(29_999));
      expect(
        screen.queryByRole('button', { name: 'Reload Station' }),
      ).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(screen.getByRole('alert').textContent).toBe(
        'Station stopped waiting for the saved Station list.',
      );
      expect(
        screen.getByRole('button', { name: 'Reload Station' }),
      ).toBeTruthy();

      await act(async () => resolveRead());
      expect(screen.queryByText('Workspace')).toBeNull();
      expect(authorize).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  function wireAdapter(channel: unknown, includeChannel = true) {
    const payload = {
      ...completeNativeCapabilityReport('android'),
      ...(includeChannel ? { channel } : {}),
    };
    return import('../platform/native/tauri').then(
      ({ TauriNativePlatformAdapter }) =>
        new TauriNativePlatformAdapter({
          invoke: async () => payload as never,
          listen: async () => () => {},
        }),
    );
  }

  test('preserves an omitted legacy channel through the real native adapter', async () => {
    const profile = await resolveProfile(await wireAdapter(undefined, false));
    expect(profile).toMatchObject({ target: 'android', channel: 'stable' });
    expect(document.documentElement.dataset.appChannel).toBe('stable');
  });

  test.each(['beta', 'unreviewed', null])(
    'keeps explicit unsupported channel %s outside the active profile and startup mark',
    async (channel) => {
      localStorage.setItem('station-startup-mark', 'beta');
      const profile = await resolveProfile(await wireAdapter(channel));
      expect(profile).toMatchObject({
        target: 'unknown',
        isTauri: true,
        isMobile: false,
      });
      expect(profile.channel).toBeUndefined();
      expect(document.documentElement.dataset.appChannel).toBeUndefined();
      expect(localStorage.getItem('station-startup-mark')).toBeNull();
    },
  );

  test('web adapter resolves to a non-native web profile', async () => {
    const profile = await resolveProfile(
      platformProfileAdapter({
        platform: 'web',
        // getCapabilityReport must never be reached for web.
        getCapabilityReport: async () => {
          throw new Error('web must not request a capability report');
        },
      }),
    );
    expect(profile).toEqual({
      isTauri: false,
      target: 'web',
      isMobile: false,
      isDesktop: false,
      supervisesBundledServer: false,
      // The web app is never the dev-tinted native build.
      isDevBuild: false,
      productName: 'Station',
    });
  });

  test('mobile tauri target is mobile and never supervises a bundled server', async () => {
    const profile = await resolveProfile(tauriAdapter('android', 'enabled'));
    expect(profile).toMatchObject({
      isTauri: true,
      target: 'android',
      isMobile: true,
      isDesktop: false,
      supervisesBundledServer: false,
    });
  });

  test('mobile launch reauthorizes its remembered Station unless this device selects the default', async () => {
    const remembered = vi.fn(async () => true);
    const fallback = vi.fn(async () => true);
    state.authorizeRememberedProfile = remembered;
    state.authorizeDefaultProfile = fallback;
    await resolveProfile(tauriAdapter('android', 'disabled'));
    expect(state.persistsClientSelection).toBe(true);
    expect(remembered).toHaveBeenCalledOnce();
    expect(fallback).not.toHaveBeenCalled();

    cleanup();
    state.openLastStationOnLaunch = false;
    await resolveProfile(tauriAdapter('android', 'disabled'));
    expect(fallback).toHaveBeenCalledOnce();
    expect(fallback).toHaveBeenCalledWith(true);
    expect(remembered).toHaveBeenCalledOnce();
  });

  test.each([
    ['its remembered Station', true],
    ['the default Station', false],
  ])(
    'a mobile launch that cannot authorize %s still mounts the shell and records the recovery',
    async (_label, openLastStationOnLaunch) => {
      // An interrupted re-pairing leaves the launch Station `requires-auth`, and
      // the host refuses to authorize it on every later start.
      const refused = async () => {
        throw new Error('the saved Station is not configured');
      };
      state.openLastStationOnLaunch = openLastStationOnLaunch;
      state.authorizeRememberedProfile = refused;
      state.authorizeDefaultProfile = refused;
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
      state.adapter = tauriAdapter('ios', 'disabled');
      vi.resetModules();
      const mod = await import('../platform/PlatformProfileContext');

      render(
        <mod.PlatformBootstrap>
          <span data-testid="protected-shell">protected</span>
        </mod.PlatformBootstrap>,
      );

      try {
        expect(await screen.findByTestId('protected-shell')).toBeTruthy();
        expect(screen.queryByRole('alert')).toBeNull();
        const recovery = mod.nativeProfileBootstrapRecoveryError();
        expect(recovery).toContain(
          'Open the Station menu to connect this device again.',
        );
        expect(recovery).not.toContain('Connections');
        expect(recovery).not.toContain('not configured');
        expect(warned).toHaveBeenCalledOnce();
      } finally {
        warned.mockRestore();
      }
    },
  );

  test('desktop macOS with an enabled tray supervises and tags the root', async () => {
    const profile = await resolveProfile(tauriAdapter('macos', 'enabled'));
    expect(profile).toMatchObject({
      isTauri: true,
      target: 'macos',
      isDesktop: true,
      isMobile: false,
      supervisesBundledServer: true,
    });
    expect(document.documentElement.classList.contains('is-desktop-mac')).toBe(
      true,
    );
  });

  test('macOS shell stamps the traffic-light inset variable on the root (station#3316)', async () => {
    await resolveProfile(tauriAdapter('macos', 'enabled'));
    expect(
      document.documentElement.style.getPropertyValue('--titlebar-inset-left'),
    ).toBe('80px');
    // Unwound with the shell tag: a leftover inset would push the toolbar of
    // whatever renders next 80px right on a host with no traffic lights.
    cleanup();
    expect(
      document.documentElement.style.getPropertyValue('--titlebar-inset-left'),
    ).toBe('');
  });

  test('non-mac shells never carry the traffic-light inset variable', async () => {
    await resolveProfile(tauriAdapter('linux', 'disabled'));
    expect(
      document.documentElement.style.getPropertyValue('--titlebar-inset-left'),
    ).toBe('');
  });

  test('unmounting takes the macOS root tag back off', async () => {
    // `<html>` outlives the bootstrap, so a tag it only ever adds is a claim
    // about the host that nothing can retract — the next thing to render
    // inherits "this is a macOS desktop shell". archive#1079.
    await resolveProfile(tauriAdapter('macos', 'enabled'));
    expect(document.documentElement.classList.contains('is-desktop-mac')).toBe(
      true,
    );
    cleanup();
    expect(document.documentElement.classList.contains('is-desktop-mac')).toBe(
      false,
    );
  });

  test('desktop with a disabled tray does not supervise', async () => {
    const profile = await resolveProfile(tauriAdapter('linux', 'disabled'));
    expect(profile).toMatchObject({
      isTauri: true,
      target: 'linux',
      isDesktop: true,
      supervisesBundledServer: false,
    });
    expect(document.documentElement.classList.contains('is-desktop-mac')).toBe(
      false,
    );
  });

  test('desktop polls shared saved Station metadata and clears its observer on unmount', async () => {
    vi.useFakeTimers();
    let settleRefresh: ((changed: boolean) => void) | undefined;
    const refresh = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          settleRefresh = resolve;
        }),
    );
    state.profileRefresh = refresh;
    try {
      await resolveProfileWithFakeTimers(tauriAdapter('macos', 'enabled'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      // The second interval finds the first refresh in flight rather than
      // starting another native Platform Profile read.
      expect(refresh).toHaveBeenCalledTimes(1);

      cleanup();
      settleRefresh?.(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('republishes an external secret-free profile change', async () => {
    vi.useFakeTimers();
    const profileRefresh = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    state.profileRefresh = profileRefresh;
    try {
      await resolveProfileWithFakeTimers(tauriAdapter('macos', 'enabled'));
      expect(screen.getByTestId('profile-store-epoch').textContent).toBe('0');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(screen.getByTestId('profile-store-epoch').textContent).toBe('1');
      expect(state.relayProfileListeners.size).toBe(1);
      act(() => {
        for (const listener of state.relayProfileListeners) listener();
      });
      expect(screen.getByTestId('profile-store-epoch').textContent).toBe('2');
      cleanup();
      expect(state.relayProfileListeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('authorizes and republishes a selected native Station before its caller may probe', async () => {
    const events: string[] = [];
    state.adapter = tauriAdapter('macos', 'enabled');
    state.authorizeActiveConnection = async (
      connectionId: string,
      explicit,
    ) => {
      events.push(`authorize:${connectionId}:${explicit}`);
      return true;
    };
    vi.resetModules();
    const mod = await import('../platform/PlatformProfileContext');
    let selectNativeProfile: ((connectionId: string) => Promise<void>) | null =
      null;
    function Probe() {
      selectNativeProfile = mod.useNativeProfileSelection();
      return (
        <span data-testid="profile-store-epoch">
          {mod.useNativeProfileStoreEpoch()}
        </span>
      );
    }
    render(
      <mod.PlatformBootstrap>
        <Probe />
      </mod.PlatformBootstrap>,
    );
    await screen.findByTestId('profile-store-epoch');
    await act(async () => {});

    await act(async () => {
      await selectNativeProfile?.('station-profile:remote');
    });

    expect(events).toEqual(['authorize:station-profile:remote:true']);
    expect(screen.getByTestId('profile-store-epoch').textContent).toBe('1');
  });

  test('carries a dev build through from the host report', async () => {
    const profile = await resolveProfile(
      platformProfileAdapter({
        platform: 'tauri',
        getCapabilityReport: async () => ({
          status: 'ok',
          value: { platform: 'android', capabilities: [], devBuild: true },
        }),
      }),
    );
    expect(profile.isDevBuild).toBe(true);
  });

  test('treats a host that omits the dev flag as a release build', async () => {
    // Older hosts do not send the field. Guessing dev would tint a real
    // install, which misidentifies the app the user is actually running.
    const profile = await resolveProfile(
      platformProfileAdapter({
        platform: 'tauri',
        getCapabilityReport: async () => ({
          status: 'ok',
          value: { platform: 'android', capabilities: [] },
        }),
      }),
    );
    expect(profile.isDevBuild).toBe(false);
  });

  test('projects the host dev flag and channel onto the root, and takes them back off', async () => {
    // The same UI bundle ships in the debug and release apps, so the tint
    // follows the host report, never a bundle-time flag: Vitest itself runs
    // with import.meta.env.DEV true, and a release host must stay untinted.
    const root = document.documentElement;
    await resolveProfile(
      platformProfileAdapter({
        platform: 'tauri',
        getCapabilityReport: async () => ({
          status: 'ok',
          value: {
            platform: 'android',
            capabilities: [],
            devBuild: true,
            channel: 'dev',
          },
        }),
      }),
    );
    expect(root.classList.contains('is-dev-build')).toBe(true);
    expect(root.dataset.appChannel).toBe('dev');
    // Channel accents are stylesheet defaults; an inline brand would outrank
    // the user's persisted accent choice.
    expect(root.style.getPropertyValue('--k-brand')).toBe('');
    cleanup();
    expect(root.classList.contains('is-dev-build')).toBe(false);
    expect(root.dataset.appChannel).toBeUndefined();

    await resolveProfile(
      platformProfileAdapter({
        platform: 'tauri',
        getCapabilityReport: async () => ({
          status: 'ok',
          value: { platform: 'android', capabilities: [] },
        }),
      }),
    );
    expect(root.classList.contains('is-dev-build')).toBe(false);
    expect(root.dataset.appChannel).toBe('stable');
  });

  test('remembers the reported mark where the next launch reads it before first paint', async () => {
    // public/startup-theme.js runs before any module and cannot see the host
    // report; it reads what this profile wrote on the previous launch. Run
    // the real script against what the context stored, so a key or value
    // drift on either side fails here.
    const startupTheme = readStartupTheme();
    const root = document.documentElement;
    for (const [report, mark] of [
      [{ channel: 'nightly' }, 'nightly'],
      [{ channel: 'stable', devBuild: true }, 'dev'],
    ] as const) {
      localStorage.clear();
      await resolveProfile(
        platformProfileAdapter({
          platform: 'tauri',
          getCapabilityReport: async () => ({
            status: 'ok',
            value: { platform: 'macos', capabilities: [], ...report },
          }),
        }),
      );
      cleanup();
      delete root.dataset.startupMark;
      new Function(startupTheme)();
      expect(root.dataset.startupMark).toBe(mark);
    }
    delete root.dataset.startupMark;
    localStorage.clear();
  });

  test('a stable report replaces a remembered channel mark', async () => {
    // Without this, a stable install that once stored another mark (or a
    // writer that skips 'stable') would open on that mark forever.
    const root = document.documentElement;
    localStorage.setItem('station-startup-mark', 'nightly');
    await resolveProfile(
      platformProfileAdapter({
        platform: 'tauri',
        getCapabilityReport: async () => ({
          status: 'ok',
          value: { platform: 'macos', capabilities: [], channel: 'stable' },
        }),
      }),
    );
    expect(root.dataset.startupMark).toBe('stable');
    expect(localStorage.getItem('station-startup-mark')).toBe('stable');
    cleanup();
    expect(root.dataset.startupMark).toBeUndefined();
    new Function(readStartupTheme())();
    expect(root.dataset.startupMark).toBeUndefined();
    localStorage.clear();
  });

  test('the first-paint script ignores a stored mark it does not know', () => {
    const root = document.documentElement;
    for (const stored of ['violet', 'stable', '']) {
      localStorage.setItem('station-startup-mark', stored);
      delete root.dataset.startupMark;
      new Function(readStartupTheme())();
      expect(root.dataset.startupMark).toBeUndefined();
    }
    localStorage.clear();
  });

  test('tauri with an unreadable capability report degrades to unknown', async () => {
    const profile = await resolveProfile(
      platformProfileAdapter({
        platform: 'tauri',
        getCapabilityReport: async () => ({
          status: 'error',
          command: 'capability-report',
          message: 'report unavailable',
        }),
      }),
    );
    expect(profile).toEqual({
      isTauri: true,
      target: 'unknown',
      isMobile: false,
      isDesktop: false,
      supervisesBundledServer: false,
      // An unreadable report must not tint a real install as a dev build.
      isDevBuild: false,
      productName: 'Station',
    });
  });

  test('a native profile bootstrap failure replaces the unbounded loader with an actionable error', async () => {
    state.adapter = tauriAdapter('ios', 'disabled');
    state.profileHydrate = async () => {
      throw new Error(
        'saved Station directory must be current-user owned and owner-only',
      );
    };
    vi.resetModules();
    const mod = await import('../platform/PlatformProfileContext');

    render(
      <mod.PlatformBootstrap>
        <span data-testid="protected-shell">protected</span>
      </mod.PlatformBootstrap>,
    );

    const alert = await screen.findByRole('alert', {
      name: 'Station couldn’t finish starting',
    });
    expect(alert.textContent).toContain('Try again in a moment.');
    expect(alert.textContent).not.toContain('saved Station directory');
    expect(screen.getByRole('button', { name: 'Reload Station' })).toBeTruthy();
    expect(screen.queryByTestId('protected-shell')).toBeNull();
  });
});
