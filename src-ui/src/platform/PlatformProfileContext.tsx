import { describeStationFailure } from '../utils/stationFailure';
/**
 * PlatformProfileContext — the single first-paint gate that resolves which host
 * Station is running on before the app shell (and its connection seeding) can
 * make platform-dependent decisions.
 *
 * The profile is derived exclusively from the native platform adapter
 * (`nativePlatformPromise`) plus, on Tauri, its capability report — never from a
 * user agent. Web resolves without awaiting a capability report so the browser
 * does not flash the neutral loader; desktop/mobile await one report so the gate
 * knows the compile target and whether the desktop tray supervises a bundled
 * server.
 */

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { NativeStartupRecovery } from '../components/NativeStartupRecovery';
import { StartupScreen } from '../components/StartupScreen';
import { nativePlatformPromise } from './native';
import { primeNativeNotifications } from './native/notify';
import {
  beforeNativeStartupDeadline,
  NativeStartupTimeout,
} from './native/startupDeadline';
import type { NativeStationProfileStorage } from './native/stationProfileStorage';
import type {
  NativeClientBuildProvenance,
  NativeCompileTarget,
} from './native/types';

export interface PlatformProfile {
  /** True when running inside the Tauri native shell (desktop or mobile). */
  isTauri: boolean;
  /** Compile target reported by the host; 'web' for the browser adapter. */
  target: NativeCompileTarget | 'web';
  /** Android or iOS native shell. */
  isMobile: boolean;
  /** macOS, Linux, or Windows native shell. */
  isDesktop: boolean;
  /**
   * The desktop tray reports the selected desktop-owned sidecar or attached
   * durable Station service. Only true on a desktop target with
   * `desktop-tray` enabled.
   */
  supervisesBundledServer: boolean;
  /**
   * A development build of the native shell. The dev app installs beside a
   * real one, so the whole UI is tinted to make which is which unmistakable.
   */
  isDevBuild: boolean;
  /** Configured local Tauri package identity, never remote Station branding. */
  productName?: string;
  channel?: 'stable' | 'dev' | 'nightly';
  /** Native scheme selected by this installed client, never a backend URL. */
  pairingDeepLinkScheme?: string;
  /** Build evidence for this native app, never the connected Station host. */
  clientBuild?: NativeClientBuildProvenance;
}

const WEB_PROFILE: PlatformProfile = {
  isTauri: false,
  target: 'web',
  isMobile: false,
  isDesktop: false,
  supervisesBundledServer: false,
  isDevBuild: false,
  productName: 'Station',
};

const DESKTOP_TARGETS: ReadonlySet<NativeCompileTarget> = new Set([
  'macos',
  'linux',
  'windows',
]);
const MOBILE_TARGETS: ReadonlySet<NativeCompileTarget> = new Set([
  'android',
  'ios',
]);
const DESKTOP_PROFILE_REFRESH_INTERVAL_MS = 5_000;
/** macOS keeps a denied Local Network choice until the user changes it here. */
const MACOS_LOCAL_NETWORK_REMEDY =
  'Turn on Station in System Settings › Privacy & Security › Local Network, then choose Check again.';

/**
 * Horizontal clearance for the macOS overlay-title-bar traffic lights
 * (archive#3316). `trafficLightPosition` in src-desktop/tauri.conf.json puts
 * the cluster at x=12 with ~52px of lights and spacing, so 80px clears it
 * with a normal gutter. Keep the two in sync when either moves.
 *
 * What `trafficLightPosition.y` is NOT: a centring instruction. tao's
 * `inset_traffic_lights` (platform_impl/macos/view.rs) resizes the titlebar
 * container to `closeButton.height + y` and rewrites only the buttons' `x`,
 * so the vertical result is `y` minus the buttons' pre-existing offset inside
 * that container — a value this seat cannot read. The delivery commit for
 * #3316 claimed `y: 17` "centers the lights against the 46px toolbar". The
 * toolbar measures 37.6px (Chromium, desktop width, `--safe-top: 0`), so the
 * 46px premise was wrong; on the measured height its midline is 18.8px, which
 * is why 17 is kept rather than raised.
 * NOT_VERIFIED: the vertical alignment itself. Nothing here has seen the
 * lights render — it needs a screenshot from the packaged macOS app, and any
 * adjustment should come from that measurement rather than from arithmetic.
 */
export const MACOS_TITLEBAR_INSET_LEFT = '80px';

/**
 * Defensive fallback when a Tauri host answers but its capability report cannot
 * be read (error/unsupported). The shell still knows it is native, but without a
 * trustworthy compile target it declines mobile/desktop branches and falls
 * through to the web-style connection flow.
 */
const TAURI_UNKNOWN_PROFILE: PlatformProfile = {
  isTauri: true,
  target: 'unknown',
  isMobile: false,
  isDesktop: false,
  supervisesBundledServer: false,
  // Unreadable report: claim release, so a real install is never mistinted.
  isDevBuild: false,
  productName: 'Station',
};

async function nativeProductName(): Promise<string> {
  const { configuredNativeProductName } = await import('./native/productName');
  return (await configuredNativeProductName()) ?? 'Station';
}

async function resolvePlatformProfile(): Promise<PlatformProfile> {
  const adapter = await nativePlatformPromise;
  // Web needs no capability report: skipping the second await keeps the browser
  // from lingering on the neutral loader beyond the adapter microtask.
  if (adapter.platform !== 'tauri') return WEB_PROFILE;

  const [report, productName] = await Promise.all([
    beforeNativeStartupDeadline(
      'device capabilities',
      adapter.getCapabilityReport(),
    ),
    beforeNativeStartupDeadline('this app’s name', nativeProductName()),
  ]);
  if (report.status !== 'ok') {
    return { ...TAURI_UNKNOWN_PROFILE, productName };
  }

  const target = report.value.platform;
  const isMobile = MOBILE_TARGETS.has(target);
  const isDesktop = DESKTOP_TARGETS.has(target);
  const trayEnabled = report.value.capabilities.some(
    (capability) =>
      capability.id === 'desktop-tray' && capability.state === 'enabled',
  );
  return {
    isTauri: true,
    target,
    isMobile,
    isDesktop,
    supervisesBundledServer: isDesktop && trayEnabled,
    isDevBuild: report.value.devBuild === true,
    productName,
    channel:
      report.value.channel ??
      (report.value.devBuild === true ? 'dev' : 'stable'),
    pairingDeepLinkScheme: report.value.pairingDeepLinkScheme,
    ...(report.value.clientBuild
      ? { clientBuild: report.value.clientBuild }
      : {}),
  };
}

// Kick off resolution eagerly at module load so a mount that happens after the
// adapter microtask settles can render the profile without a loader frame.
/**
 * Pairing credentials for the native shell, persisted by the host.
 *
 * Reads are synchronous, so this has to be hydrated before anything asks for a
 * credential — a read that lands early looks like "not paired" and sends the
 * user back through pairing. Bootstrap already blocks on the profile, so the
 * hydration rides along with it.
 */
let profileRepository: NativeStationProfileStorage | null = null;
let nativeBootstrapRecoveryError: string | undefined;

/** Safe copy for a mobile launch whose saved Station the host would not authorize. */
const LAUNCH_AUTHORIZATION_FAILURE =
  'Station couldn’t reconnect to your saved Station. Open the Station menu to connect this device again.';

export function nativeProfileRepository(): NativeStationProfileStorage {
  if (!profileRepository)
    throw new Error('The native Station list is not ready yet.');
  return profileRepository;
}

/** A one-boot, safe-to-display native credential recovery failure. */
export function nativeProfileBootstrapRecoveryError(): string | undefined {
  return nativeBootstrapRecoveryError;
}

/**
 * The shell's answer to "which platform am I", resolved once per page through
 * the adapter's document-ready boundary. The profile and the fold source share
 * this initial resolution, so fold adds no capability report of its own.
 */
const platformResolution: Promise<PlatformProfile> = resolvePlatformProfile();

/** The compile target this page resolved (`web` or `unknown` included). */
export function resolvedPlatformTarget(): Promise<PlatformProfile['target']> {
  return platformResolution.then((profile) => profile.target);
}

let cachedProfile: PlatformProfile | null = null;
const profileReady: Promise<PlatformProfile> = platformResolution.then(
  async (profile) => {
    if (profile.isTauri) {
      const profileStore = import('./native/stationProfileStorage');
      const { nativeStationProfileStorage } = await (profile.isDesktop
        ? profileStore
        : beforeNativeStartupDeadline('saved Station storage', profileStore));
      // Both desktop and mobile own their selection locally; neither changes
      // the shared CLI default when someone switches Stations in the app.
      const repository = nativeStationProfileStorage(true);
      if (profile.isDesktop) await repository.hydrate();
      else
        await beforeNativeStartupDeadline(
          'the saved Station list',
          repository.hydrate(),
        );
      profileRepository = repository;
      if (profile.isDesktop) {
        const [{ bootstrapBundledLocalProfile }, { invokeTauri }] =
          await Promise.all([
            import('./native/bundledLocalProfileBootstrap'),
            import('./native/tauriInvoke'),
          ]);
        const adapter = await nativePlatformPromise;
        const bootstrap = await bootstrapBundledLocalProfile({
          adapter,
          repository: profileRepository,
          invoke: invokeTauri,
        });
        nativeBootstrapRecoveryError = bootstrap.recoveryError;
      }
      // Rust's active-profile authority is process-local. Desktop bootstrap
      // already selected this runtime's owner (or the confirmed-unowned shared
      // default); mobile restores its own choice here before any health probe.
      // The OS credential never crosses this boundary.
      // A failed replacement write leaves the profile intentionally in its
      // requires-auth transition. Do not throw the shell back into its loader
      // by trying to authorize it; let OnboardingGate present the concrete
      // keychain remedy recorded above.
      if (!profile.isDesktop && !nativeBootstrapRecoveryError) {
        const { deviceSettingsStore } = await beforeNativeStartupDeadline(
          'device settings',
          import('../lib/device-settings-store'),
        );
        // The same holds on mobile: a re-pairing interrupted before its final
        // write leaves the launch Station requires-auth, and the host refuses
        // to authorize it on every later start. Record that instead of failing
        // the whole start, so the shell mounts and Connections is reachable.
        try {
          await beforeNativeStartupDeadline(
            'the selected Station',
            deviceSettingsStore.get('openLastStationOnLaunch')
              ? profileRepository.authorizeRememberedProfile()
              : profileRepository.authorizeDefaultProfile(true),
          );
        } catch (error) {
          if (error instanceof NativeStartupTimeout) throw error;
          console.warn(
            'The launch Station could not be authorized; starting without it.',
            error,
          );
          nativeBootstrapRecoveryError = LAUNCH_AUTHORIZATION_FAILURE;
        }
      }
      // Ask for notification permission here rather than when one arrives: a
      // permission dialog that appears because a stranger's device asked to
      // pair is confusing, and it nudges the user to tap through whatever is
      // behind it. Failure is not fatal — notifications degrade to in-app.
      //
      // But only when there is a Station to watch. On a fresh device with no
      // saved profile the prompt arrives before any in-app context and buys
      // nothing — there is no connection to watch yet. The pairing-success
      // paths (`OnboardingGate`'s modal success and pending-exchange
      // completion, `LocalUiSessionGate`'s session establishment) prime then,
      // so the dialog lands behind the primer of a completed connection
      // instead of in front of a first-run screen.
      if (profileRepository.hasSavedProfiles()) {
        void primeNativeNotifications();
      }
    }
    cachedProfile = profile;
    return profile;
  },
);
let cachedProfileBootstrapError: string | null = null;
const profileResolution = profileReady.then(
  (profile) => ({ status: 'ok' as const, profile }),
  (error) => {
    const message =
      error instanceof NativeStartupTimeout
        ? error.message
        : describeStationFailure(error).body;
    cachedProfileBootstrapError = message;
    return { status: 'error' as const, message };
  },
);

const PlatformProfileContext = createContext<PlatformProfile>(WEB_PROFILE);
const NativeProfileStoreEpochContext = createContext(0);
const NativeProfileSelectionContext = createContext<
  (connectionId: string) => Promise<void>
>(async () => {});

export function PlatformBootstrap({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<PlatformProfile | null>(
    () => cachedProfile,
  );
  const [profileBootstrapError, setProfileBootstrapError] = useState<
    string | null
  >(() => cachedProfileBootstrapError);
  const [profileStoreEpoch, setProfileStoreEpoch] = useState(0);
  const nativeSelectionTail = useRef<Promise<void>>(Promise.resolve());

  // Native credential access is serial: select the host-authorized profile,
  // then publish a new secret-free connection snapshot. Rust reads the keyring
  // for every request; no renderer hydration occurs.
  // This is intentionally separate from `makeDefault`, which is the only path
  // allowed to change the CLI-owned shared default.
  const prepareNativeActiveConnection = useCallback(
    (connectionId: string): Promise<void> => {
      const next = nativeSelectionTail.current
        .catch(() => undefined)
        .then(async () => {
          if (!profile?.isTauri) return;
          const repository = nativeProfileRepository();
          const authorized = await repository.authorizeActiveConnection(
            connectionId,
            true,
          );
          if (!authorized) return;
          setProfileStoreEpoch((epoch) => epoch + 1);
        });
      nativeSelectionTail.current = next;
      return next;
    },
    [profile?.isTauri],
  );

  useEffect(() => {
    if (profile || profileBootstrapError) return;
    let active = true;
    void profileResolution.then((resolved) => {
      if (!active) return;
      if (resolved.status === 'ok') setProfile(resolved.profile);
      else setProfileBootstrapError(resolved.message);
    });
    return () => {
      active = false;
    };
  }, [profile, profileBootstrapError]);

  // Repository refresh also publishes host-enrolled metadata on mobile;
  // reload the actual ConnectionStore without remounting the sign-in flow.
  useEffect(() => {
    if (!profile?.isTauri) return;
    return nativeProfileRepository().subscribeRelayRouteProfiles(() => {
      setProfileStoreEpoch((epoch) => epoch + 1);
    });
  }, [profile?.isTauri]);

  // `profiles.json` is shared with the CLI, so native Desktop cannot assume
  // its bootstrap snapshot remains current. Poll the secret-free metadata at a
  // deliberately modest cadence; a changed document remounts the connection
  // subtree so its initial projection and active default update together.
  //
  // A read failure is fail-closed: retain the last known-good projection rather
  // than presenting an empty list or attempting credential-vault recovery.
  // Refresh is single-flight and cleanup prevents an unmounted shell from
  // committing a late result.
  useEffect(() => {
    if (!profile?.isDesktop) return;
    let active = true;
    let refreshing = false;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        if ((await nativeProfileRepository().refresh()) && active) {
          setProfileStoreEpoch((epoch) => epoch + 1);
        }
      } catch (error) {
        console.warn(
          'Saved Station refresh failed; retaining the last known-good list.',
          error,
        );
      } finally {
        refreshing = false;
      }
    };
    const interval = window.setInterval(
      () => void refresh(),
      DESKTOP_PROFILE_REFRESH_INTERVAL_MS,
    );
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [profile?.isDesktop]);

  /**
   * Stamp the resolved platform on the root so CSS and copy can both branch on
   * it without re-deriving the answer.
   *
   * The distinction that matters is native-mobile: an APK/IPA build is the one
   * target that never has a local server, so language implying "the server on
   * this device" is simply wrong there. JS reads this through
   * `usePlatformProfile`; this attribute exists so stylesheets can too.
   * Toggled, not only added, for the same reason as the dev-build tint below —
   * the profile can resolve after a first render and a stale value would lie.
   */
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.platform = profile
      ? profile.isTauri
        ? `native-${profile.target}`
        : 'web'
      : 'unknown';
    root.dataset.platformClass = profile
      ? profile.isMobile
        ? 'mobile-native'
        : profile.isTauri
          ? 'desktop-native'
          : 'web'
      : 'unknown';
  }, [profile]);

  // Consolidated macOS overlay-title-bar tagging (moved out of main.tsx for DRY):
  // the native traffic lights float over web content, so tag the root and let
  // CSS inset the sidebar header around them. macOS-only, class name unchanged.
  //
  // `--titlebar-inset-left` (archive#3316) rides the same detection: the
  // toolbar consumes it via `max` where it spans the window's full width
  // (index.css), so its first control clears the traffic-light cluster.
  // Stamped as a root variable rather than hardcoded in CSS so non-mac shells
  // and the browser resolve to 0. Known accepted gap: macOS hides the lights
  // in native fullscreen and the inset does not collapse there — minor dead
  // space, not an overlap.
  //
  // Toggled, and unwound on teardown, for the same reason as the dev-build tint
  // below. `<html>` outlives this component, so an add-only effect can never
  // take the tag back off: a profile that resolves to macOS and then stops
  // being mounted leaves "this is a macOS desktop shell" asserted for whatever
  // renders next. That is what made archive#1079's two profile tests fail as an
  // inverted pair — one read the tag before its own effect stamped it, the next
  // read the leftover tag from the first.
  useEffect(() => {
    const root = document.documentElement;
    const isMacDesktopShell = profile?.target === 'macos';
    root.classList.toggle('is-desktop-mac', isMacDesktopShell);
    if (isMacDesktopShell) {
      root.style.setProperty(
        '--titlebar-inset-left',
        MACOS_TITLEBAR_INSET_LEFT,
      );
    } else {
      root.style.removeProperty('--titlebar-inset-left');
    }
    return () => {
      root.classList.remove('is-desktop-mac');
      root.style.removeProperty('--titlebar-inset-left');
    };
  }, [profile]);

  // The installed app (native mobile shell or a home-screen web app) does not
  // page-zoom; a browser tab keeps pinch zoom. See `installedAppZoom.ts`,
  // loaded lazily so the lock and its stylesheet stay out of the entry chunk.
  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    void import('./installedAppZoom').then((zoom) => {
      if (disposed) return;
      release = zoom.setInstalledAppZoomLock(
        Boolean(profile?.isMobile && profile.isTauri) ||
          zoom.isStandaloneDisplay(),
      );
    });
    return () => {
      disposed = true;
      release?.();
    };
  }, [profile]);

  // Native Nearby: mobile shells, plus Windows and macOS desktop. Desktop is
  // offered only while the selected Station admits `desktop-nearby` (asked
  // when a hosting surface opens), and its browser asks again before every
  // scan. Linux desktop keeps QR and address entry only.
  useEffect(() => {
    if (
      !profile?.isTauri ||
      (!profile.isMobile &&
        profile.target !== 'windows' &&
        profile.target !== 'macos')
    )
      return;
    let disposed = false;
    let unregister: (() => void) | undefined;
    void import('./native/connectionDiscovery').then((module) => {
      if (!disposed)
        unregister = module.registerNativeConnectionDiscovery({
          desktopAdmission: !profile.isMobile,
          ...(profile.target === 'macos'
            ? { permissionDeniedRemedy: MACOS_LOCAL_NETWORK_REMEDY }
            : {}),
        });
    });
    return () => {
      disposed = true;
      unregister?.();
    };
  }, [profile]);

  // A dev build sits next to a real install under a near-identical name, so
  // tint the whole app rather than relying on the launcher icon alone. Toggled
  // rather than only added: the profile can resolve after a release-build
  // render, and a stale tint would be a lie about which app is on screen.
  useEffect(() => {
    const root = document.documentElement;
    if (profile?.channel) root.dataset.appChannel = profile.channel;
    else delete root.dataset.appChannel;
    root.classList.toggle('is-dev-build', profile?.isDevBuild === true);
    // Remember which mark this install shows, so public/startup-theme.js can
    // put it on the next launch's splash before the host report arrives.
    if (profile) {
      const mark = profile.isDevBuild ? 'dev' : profile.channel;
      try {
        if (mark) {
          root.dataset.startupMark = mark;
          localStorage.setItem('station-startup-mark', mark);
        } else {
          delete root.dataset.startupMark;
          localStorage.removeItem('station-startup-mark');
        }
      } catch {
        // Storage can be unavailable in a WebView; the splash then shows
        // the stable mark until the report arrives, as on a first launch.
      }
    }
    return () => {
      delete root.dataset.appChannel;
      root.classList.remove('is-dev-build');
      delete root.dataset.startupMark;
    };
  }, [profile]);

  if (profileBootstrapError)
    return <NativeStartupRecovery detail={profileBootstrapError} />;
  if (!profile) return <StartupScreen message="Preparing this device" />;

  return (
    <PlatformProfileContext.Provider value={profile}>
      <NativeProfileSelectionContext.Provider
        value={prepareNativeActiveConnection}
      >
        <NativeProfileStoreEpochContext.Provider value={profileStoreEpoch}>
          {children}
        </NativeProfileStoreEpochContext.Provider>
      </NativeProfileSelectionContext.Provider>
    </PlatformProfileContext.Provider>
  );
}

export function usePlatformProfile(): PlatformProfile {
  return useContext(PlatformProfileContext);
}

/**
 * Changes only when Desktop has accepted a newer saved-Station-store snapshot.
 * Connection consumers use it to republish their projected connections without
 * remounting unrelated application state.
 */
export function useNativeProfileStoreEpoch(): number {
  return useContext(NativeProfileStoreEpochContext);
}

/**
 * Host-owned preparation for a transient native Station selection. Consumers
 * await it before starting a probe so the credential provider is current.
 */
export function useNativeProfileSelection(): (
  connectionId: string,
) => Promise<void> {
  return useContext(NativeProfileSelectionContext);
}
