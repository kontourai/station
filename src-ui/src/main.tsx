import { useConnections } from '@kontourai/station-connect';
import { ANSWER_SHARE_PERMALINK_PATH } from '@kontourai/station-contracts/answer-share';
import { setClientOriginResolver } from '@kontourai/station-sdk/client-origin';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { buildInfo } from './build-info';
import { AccessDoubtGate } from './components/AccessDoubtGate';
import { BrandingThemeBridge } from './components/BrandingThemeBridge';
import { LazyBoundary } from './components/LazyBoundary';
import { BrowserAccessRecovery } from './components/LocalUiSessionGate';
import { SkeletonBlock } from './components/state';
import { AccountPreferencesProvider } from './contexts/AccountPreferencesProvider';
import { ManagedPolicyProvider } from './contexts/ManagedPolicyContext';
import { installPluginSharedRuntime } from './core/pluginSharedRuntime';
import { installVisualViewportInset } from './hooks/useMobileVisualViewport';
import { installHiddenTabStreamRelease } from './lib/hiddenTabStreams';
import { installAndroidSafeArea } from './platform/androidSafeArea';
import { clientOriginSurfaceForProfile } from './platform/client-origin-surface';
import { hasTauriRuntime } from './platform/native';
import { DesktopWindowShortcuts } from './platform/native/DesktopWindowShortcuts';
import { NativeRelayEntryBoundary } from './platform/native/NativeRelayEntryBoundary';
import { NativeRelayLinkIntake } from './platform/native/NativeRelayLinkIntake';
import { NativeRendererMountCommit } from './platform/native/rendererLiveness';
import {
  WindowsCaption,
  WindowsDesktopCaption,
} from './platform/native/WindowsCaption';
import { SharedAnswerBoundary } from './views/share/SharedAnswerBoundary';

// Expose shared modules globally for dynamically loaded plugin bundles. This
// publishes only what first paint already ships (React, React Query, debug);
// the rest — the SDK barrel, UserDetailModal, the SDK client, voice SDK, zod,
// dompurify — resolve on demand from the same module, and `PluginRegistry`
// awaits them before the first bundle is injected.
installPluginSharedRuntime();

// Android WebView never populates env(safe-area-inset-*) for system bars —
// project the native WindowInsets onto --safe-* before first paint (archive#2617).
installAndroidSafeArea();
// The visible-viewport bottom inset, on the document element, so every fixed
// surface reads one value instead of the one its own subtree happens to carry.
installVisualViewportInset();
installHiddenTabStreamRelease();
// A flat browser can acquire a second segment without resizing. Load the
// platform readers once, when the shell or a segmented window needs them.
function startFoldReader() {
  const viewport = (window as Window & { viewport?: { segments?: DOMRect[] } })
    .viewport;
  if (!hasTauriRuntime() && viewport?.segments?.length !== 2) return;
  document.removeEventListener('DOMContentLoaded', startFoldReader);
  window.removeEventListener('resize', startFoldReader);
  document.removeEventListener('visibilitychange', startFoldReader);
  folded.removeEventListener('change', startFoldReader);
  void import('./platform/fold/foldSources')
    .then(({ installFoldGeometry }) => installFoldGeometry())
    .catch((error) => console.warn('Fold geometry unavailable', error));
}
const folded = window.matchMedia(
  '(device-posture: folded), (horizontal-viewport-segments: 2), (vertical-viewport-segments: 2)',
);
document.addEventListener('DOMContentLoaded', startFoldReader, { once: true });
window.addEventListener('resize', startFoldReader);
document.addEventListener('visibilitychange', startFoldReader);
folded.addEventListener('change', startFoldReader);
startFoldReader();

import App from './App';
import {
  loadBuiltinChat,
  loadBuiltinHome,
  preloadDirectDestination,
} from './app-shell/builtinViewLoaders';
import { SAFE_MODE_PATH } from './app-shell/shellBootAdmission';
import { NativeConnectionStartup } from './components/NativeConnectionStartup';
import { OfflineReadingBoundary } from './components/OfflineReadingBoundary';
import { ReloadQuestion } from './components/ReloadQuestion';
import { WebOfflineShell } from './components/WebOfflineShell';
import './components/editor-controls.css';
import './components/NewChatAction.css';
import './index.css';
import './tailwind.css';
import {
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { InboxDismissUndo } from './components/chat-dock/inbox-dismissals';
import { ConversationWorkStateProvider } from './components/chat-dock/useConversationWorkState';
import { DeferredCapabilityBoundary } from './components/DeferredCapabilityBoundary';
import { LazyNotificationContainer } from './components/notifications/LazyNotificationContainer';
import { StartupHandoff } from './components/StartupHandoff';
import { StartupScreen } from './components/StartupScreen';
import { UndoableActionShortcut } from './components/undo/UndoableActionShortcut';
import { ActiveChatsProvider } from './contexts/ActiveChatsContext';
import { AnalyticsProvider } from './contexts/AnalyticsContext';
import { ApiBaseProvider } from './contexts/ApiBaseContext';
import { AuthProvider } from './contexts/AuthContext';
import { useAuthorityPersistence } from './contexts/AuthorityPersistenceContext';
import { AuthorityQueryProvider } from './contexts/AuthorityQueryContext';
import { useBrowserAccessRequired } from './contexts/BrowserSessionContext';
import { ConversationsProvider } from './contexts/ConversationsContext';
import { KeyboardShortcutsProvider } from './contexts/KeyboardShortcutsContext';
import { MessageContextContext } from './contexts/MessageContextContext';
import {
  NavigationProvider,
  navigationStore,
} from './contexts/NavigationContext';
import { PaneRelationsProvider } from './contexts/PaneRelationsContext';
import { PreviewProvider } from './contexts/PreviewContext';
import { RecoveryQueryBoundary } from './contexts/RecoveryQueryBoundary';
import { RegionModelProvider } from './contexts/RegionModelContext';
import { SyntaxHighlighterProvider } from './contexts/SyntaxHighlighterContext';
import { ToastProvider } from './contexts/ToastContext';
import { TranscriptAppWorkspaceProvider } from './contexts/TranscriptAppWorkspaceProvider';
import { VoiceProviderContext } from './contexts/VoiceProviderContext';
import { WorkClaimsProvider } from './contexts/WorkClaimsContext';
import { PermissionManager } from './core/PermissionManager';
import { EXTENSIONS_UNAVAILABLE_LABEL } from './core/pluginRegistryCopy';
import { LocaleProvider, resolveDevelopmentLocale } from './i18n/LocaleContext';
import { applyAccentColor } from './lib/accent-contrast';
import { readAppearanceCache } from './lib/appearance-cache';
import {
  applyBrandingTheme,
  BRANDING_THEME_STORAGE_KEY,
  resolveCachedBrandingTheme,
} from './lib/branding-theme';
import { finishTidyingUp } from './lib/clearAfterRefusal';
import {
  bindColorThemeToSettings,
  renderWhenColorThemeSettled,
} from './lib/color-theme-apply';
import { shouldLoadCustomAppearanceBeforeRender } from './lib/custom-appearance/cache';
import {
  deviceSettingsStore,
  resolveBootAccentColor,
  resolveBootTheme,
} from './lib/device-settings-store';
import {
  holdColdNotificationLink,
  installNavigationPosition,
} from './lib/notificationStationOpen';
import {
  stationMutationDefaults,
  stationQueryDefaults,
} from './lib/queryDefaults';
import { untilHere } from './lib/startup-wait';
import { followStationOnline } from './lib/stationOnline';
import {
  PlatformBootstrap,
  usePlatformProfile,
} from './platform/PlatformProfileContext';
import { PlatformSessionGate } from './platform/PlatformSessionGate';
import './providers/context/index';

const loadCustomAppearanceBridge = () =>
  import('./components/CustomAppearanceBridge').then((module) => ({
    default: module.CustomAppearanceBridge,
  }));

// Connection onboarding is mounted after the provider shell has booted. Keep
// its recovery/pairing machinery out of the first-paint graph; the gate itself
// preserves the shell once it resolves.
const loadConnectionOwner = () => import('./components/OnboardingGate');
const loadOnboardingGate = () =>
  loadConnectionOwner().then((module) => ({
    default: () => <module.OnboardingGate>{null}</module.OnboardingGate>,
  }));

const loadMobileConnectionStartup = async () => {
  const [{ OnboardingGate }, { MobileWelcomeBoundary }] = await Promise.all([
    loadConnectionOwner(),
    import('./components/MobileWelcomeBoundary'),
  ]);
  return {
    default: ({ children }: { children: React.ReactNode }) => (
      <>
        <RecoveryQueryBoundary>
          <OnboardingGate>{null}</OnboardingGate>
        </RecoveryQueryBoundary>
        <MobileWelcomeBoundary>{children}</MobileWelcomeBoundary>
      </>
    ),
  };
};

// The recovery boundary mounts this bootstrap under the authority query
// client only after plugin admission. Keep its client bundle off first paint.
const loadPluginRegistryBootstrap = () =>
  import('./components/registry/PluginRegistryGate').then((module) => ({
    default: module.PluginRegistryBootstrap,
  }));

const loadShellBootBoundary = () => {
  // The page asks for these next. Only somebody who was let in gets here, so no
  // sign-in or account page loads them, and Safe mode does without.
  const path = window.location.pathname;
  if (path !== SAFE_MODE_PATH)
    for (const load of [
      () => preloadDirectDestination(path),
      loadBuiltinHome,
      loadBuiltinChat,
    ])
      load().catch(() => {});
  return untilHere(() =>
    import('./app-shell/ShellBootBoundary').then((module) => ({
      default: module.ShellBootBoundary,
    })),
  );
};

function ShellRecovery({ children }: { children: React.ReactNode }) {
  return (
    <LazyBoundary
      load={loadShellBootBoundary}
      componentProps={{
        children,
        pluginBootstrap: (
          <DeferredCapabilityBoundary
            id="extension-registry"
            failurePresentation="notification"
            load={loadPluginRegistryBootstrap}
            copy={{
              failureTitle: EXTENSIONS_UNAVAILABLE_LABEL,
              failure:
                'Station could not start the extension registry. Plugin-provided panes and capabilities remain unavailable until Station is reloaded.',
            }}
          />
        ),
      }}
      // A step of opening Station: at launch the splash covers it.
      pending={<StartupScreen message="Loading Station" />}
    />
  );
}

// Account entry and shared answers both open outside operator recovery and
// the persisted query cache. The reader keeps the answer in page memory and
// checks access again when another share link opens in the same tab.
const isAccountPath = ['/account', '/account/join', '/account/reset'].includes(
  window.location.pathname.replace(/\/$/, ''),
);
const loadAccountEntry = () =>
  import('./views/account/AccountEntryView').then((module) => ({
    default: module.AccountEntryPage,
  }));
const isSharedAnswerPath =
  window.location.pathname === ANSWER_SHARE_PERMALINK_PATH ||
  window.location.pathname === `${ANSWER_SHARE_PERMALINK_PATH}/`;
const localUiApiBase =
  (window as Window & { __API_BASE__?: string }).__API_BASE__ ||
  import.meta.env.VITE_API_BASE ||
  window.location.origin;

// A development harness may use `?locale=en-XA` to exercise expansion. The
// resolver rejects that URL in production, and LocaleProvider independently
// keeps its dynamically imported catalog behind its own DEV boundary.
const developmentLocale = resolveDevelopmentLocale(
  window.location.search,
  import.meta.env.DEV,
);

function ScopedToastProvider({ children }: { children: React.ReactNode }) {
  const { activeConnection, apiBase } = useConnections();
  return (
    <ToastProvider
      stationScope={JSON.stringify([activeConnection?.id, apiBase])}
    >
      {children}
    </ToastProvider>
  );
}

function WorkspaceAccess({ children }: { children: React.ReactNode }) {
  const accessRequired = useBrowserAccessRequired();
  const { refused } = useAuthorityPersistence();
  // The recovery shell above us owns the saved Station and its request flow.
  // After a confirmed refusal, remounting workspace providers would issue a
  // fresh set of protected requests with the same refused credential.
  if (accessRequired && refused) {
    return <BrowserAccessRecovery />;
  }
  return (
    <AccessDoubtGate>
      <ManagedPolicyProvider>{children}</ManagedPolicyProvider>
    </AccessDoubtGate>
  );
}

function ClientOriginProfileBridge() {
  const profile = usePlatformProfile();
  const surface = clientOriginSurfaceForProfile(profile);
  React.useEffect(() => {
    setClientOriginResolver(() => ({
      version: 1,
      surface,
      build:
        buildInfo.version === '0.0.0' && buildInfo.commit === 'dev'
          ? null
          : `${buildInfo.version}+${buildInfo.commit}`,
    }));
    return () => setClientOriginResolver(undefined);
  }, [surface]);
  return null;
}

// #481 client authority — the NONPERSISTED bootstrap client. It carries
// exactly one query family: the credential-bound authority observation
// (`AuthorityQueryProvider` below). Protected data lives one layer down, in
// a per-verified-authority client with its own namespaced persister, so the
// observation that decides the namespace can never itself be served from a
// stale persisted snapshot of another authority's cache.
const bootstrapQueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      if (import.meta.env.DEV)
        console.error(`[query:${query.queryKey}]`, error);
    },
  }),
  defaultOptions: {
    queries: stationQueryDefaults(),
    mutations: stationMutationDefaults(),
  },
});

// Base resolution is the connect store's job: ApiBaseProvider seeds the
// origin default (web) and folds any CLI `--base` / `window.__API_BASE__`
// override into the store as an injected connection. StationCredentialBridge
// calls `_setApiBase` synchronously in render, so no pre-render bootstrap is
// needed here. Host detection and the macOS overlay-title-bar tagging now live
// in PlatformBootstrap, the single native-adapter resolution path.

// archive#1223 gcTime flooring and the whitelisted-query persist options now
// live per-authority inside <AuthorityQueryProvider> (each verified client
// applies `applyPersistedQueryGcTimeDefaults` at creation and persists
// under its own namespaced key). The boot-payload seed moved there too, so
// it seeds the verified authority's client only while its captured scope is
// still current — see that provider's `_getApiBase` audit.

// Boot-time device-settings fast path: apply theme and accent color
// synchronously, before the first React render, so neither one flashes to
// its default and back (archive#settings-revamp). Reads the new
// envelope key first (post-migration browsers), then reads
// each prior raw key, since this runs before `deviceSettingsStore`'s own
// constructor has had a chance to migrate a pre-migration browser's prior setting
// keys — `resolveBootTheme`/`resolveBootAccentColor` are pure and unit
// tested (`lib/__tests__/device-settings-store.test.ts`) precisely because
// this boot-only prior-key read happens before the settings store exists.
const _envelopeRaw = localStorage.getItem('station-device-settings-v1');
const _bootTheme = resolveBootTheme(
  _envelopeRaw,
  localStorage.getItem('theme'),
  readAppearanceCache(),
);
document.documentElement.setAttribute('data-theme', _bootTheme);
const _bootAccent = resolveBootAccentColor(
  _envelopeRaw,
  localStorage.getItem('station-accent-color'),
);
// Accent and its contrast partner are applied together — see accent-contrast.ts.
if (_bootAccent) applyAccentColor(document.documentElement, _bootAccent);
// The branding provider's white-label theme, from the last validated copy so it
// does not flash the default until `/api/branding` answers; BrandingThemeBridge
// then applies the server's current answer. Applied after `data-theme` is set,
// because the overrides are per mode. See lib/branding-theme.ts.
const _bootBrandingTheme = resolveCachedBrandingTheme(
  localStorage.getItem(BRANDING_THEME_STORAGE_KEY),
);
if (_bootBrandingTheme)
  applyBrandingTheme(document.documentElement, _bootBrandingTheme);
// The color theme follows the resolved settings for the page's lifetime:
// device settings now (startup-theme.js already stamped them before first
// paint), account preferences once they bind. See lib/color-theme-apply.ts.
bindColorThemeToSettings(document.documentElement, deviceSettingsStore);
// The person's custom appearance (palette and sanitized CSS), from the copy
// this browser last applied, so a reload does not flash Station's look first.
// CustomAppearanceBridge replaces it with the server's answer. Skipped in a
// tab opened with ?appearance=safe. See lib/custom-appearance/controller.ts.
// A query can request safe mode even when this device has no cached appearance.
const cachedCustomAppearanceReady = shouldLoadCustomAppearanceBeforeRender()
  ? import('./lib/custom-appearance/controller').then(
      (module) => module.applyCachedCustomAppearance(),
      () => {},
    )
  : null;

function renderApp(): void {
  if (
    hasTauriRuntime() &&
    window.location.search === '?station-browser-preview-chrome'
  ) {
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <header className="windows-preview-titlebar" data-tauri-drag-region>
        Station Browser Preview
        <WindowsCaption />
      </header>,
    );
    return;
  }
  // Hold cold alert targets back from the URL until the opener verifies
  // their Station. A
  // navigation before then supersedes it.
  if (!isAccountPath && !isSharedAnswerPath) {
    followStationOnline();
    installNavigationPosition(() => navigationStore.getHistoryIndex());
    holdColdNotificationLink(window.location, (params) =>
      navigationStore.updateParams(params),
    );
  } else {
    // The workspace's own access screen does this for every other page.
    finishTidyingUp();
  }
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <StartupHandoff />
      <NativeRendererMountCommit />
      {isAccountPath ? (
        <LazyBoundary
          load={loadAccountEntry}
          componentProps={{ apiBase: window.location.origin }}
          pending={<SkeletonBlock label="Loading sign-in" />}
        />
      ) : isSharedAnswerPath ? (
        <SharedAnswerBoundary />
      ) : (
        <PlatformBootstrap>
          <KeyboardShortcutsProvider>
            <WebOfflineShell />
            {/* Here from the first file on: the part that is missing may be the
                one that would have asked. */}
            <ReloadQuestion />
            <NativeRelayLinkIntake>
              <ClientOriginProfileBridge />
              <ApiBaseProvider>
                <NativeRelayEntryBoundary>
                  <OfflineReadingBoundary>
                    <PlatformSessionGate apiBase={localUiApiBase}>
                      <QueryClientProvider client={bootstrapQueryClient}>
                        {/* COMPOSITION BOUNDARY (hosted connect-modal regression):
                  navigation, toasts, and the connection recovery shell are
                  STABLE across authority activation transitions.
                  `AuthorityQueryProvider` below replaces its entire
                  protected subtree (skeleton while pending, fresh keyed
                  client per verified namespace), which used to unmount an
                  open access-request flow mid-transition. The recovery
                  shell keeps component/flow state in `RecoveryQueryBoundary`
                  (own nonpersisted client, switch-scoped cache drop) while
                  protected data stays fully quarantined per authority.
                  ScopedToastProvider clears live notices and callbacks when
                  the selected Station changes. */}
                        <NavigationProvider>
                          <ScopedToastProvider>
                            <NativeConnectionStartup
                              load={loadMobileConnectionStartup}
                              nonMobileRecovery={
                                <RecoveryQueryBoundary>
                                  <DeferredCapabilityBoundary
                                    id="connection-recovery"
                                    load={loadOnboardingGate}
                                    copy={{
                                      // The title renders as the banner's badge, which
                                      // is uppercased and sits beside two-word badges —
                                      // a sentence here reads as shouting. The full
                                      // statement is the message below.
                                      failureTitle: 'Recovery unavailable',
                                      failure:
                                        'Saved-Station recovery did not start. The workspace stays usable; reload to verify or restore saved Stations.',
                                    }}
                                  />
                                </RecoveryQueryBoundary>
                              }
                            >
                              <AuthorityQueryProvider
                                localUiApiBase={localUiApiBase}
                              >
                                <TranscriptAppWorkspaceProvider>
                                  <AccountPreferencesProvider>
                                    <WorkspaceAccess>
                                      <SyntaxHighlighterProvider>
                                        <AuthProvider>
                                          <ShellRecovery>
                                            <PermissionManager>
                                              <ConversationsProvider>
                                                <ActiveChatsProvider>
                                                  <VoiceProviderContext>
                                                    <MessageContextContext>
                                                      <AnalyticsProvider>
                                                        <PreviewProvider>
                                                          <LocaleProvider
                                                            developmentLocale={
                                                              developmentLocale
                                                            }
                                                          >
                                                            <RegionModelProvider>
                                                              <PaneRelationsProvider>
                                                                <BrandingThemeBridge />
                                                                <LazyBoundary
                                                                  load={
                                                                    loadCustomAppearanceBridge
                                                                  }
                                                                  componentProps={{}}
                                                                  pending={null}
                                                                  unavailable={() =>
                                                                    null
                                                                  }
                                                                />
                                                                <WorkClaimsProvider>
                                                                  <ConversationWorkStateProvider>
                                                                    <InboxDismissUndo>
                                                                      <UndoableActionShortcut>
                                                                        <App />
                                                                      </UndoableActionShortcut>
                                                                    </InboxDismissUndo>
                                                                  </ConversationWorkStateProvider>
                                                                </WorkClaimsProvider>
                                                              </PaneRelationsProvider>
                                                            </RegionModelProvider>
                                                            <LazyNotificationContainer />
                                                          </LocaleProvider>
                                                        </PreviewProvider>
                                                      </AnalyticsProvider>
                                                    </MessageContextContext>
                                                  </VoiceProviderContext>
                                                </ActiveChatsProvider>
                                              </ConversationsProvider>
                                            </PermissionManager>
                                          </ShellRecovery>
                                        </AuthProvider>
                                      </SyntaxHighlighterProvider>
                                    </WorkspaceAccess>
                                  </AccountPreferencesProvider>
                                </TranscriptAppWorkspaceProvider>
                              </AuthorityQueryProvider>
                            </NativeConnectionStartup>
                          </ScopedToastProvider>
                        </NavigationProvider>
                      </QueryClientProvider>
                    </PlatformSessionGate>
                  </OfflineReadingBoundary>
                </NativeRelayEntryBoundary>
              </ApiBaseProvider>
            </NativeRelayLinkIntake>
            <DesktopWindowShortcuts />
          </KeyboardShortcutsProvider>
          <WindowsDesktopCaption />
        </PlatformBootstrap>
      )}
    </React.StrictMode>,
  );
}

// A themed person's family sheet was requested by startup-theme.js; the first
// render waits for it (at most a few seconds) so the app never appears in
// Station's colours after a themed splash. Without a theme this renders
// synchronously, as before. boot.ts awaits `rendered`, so a deferred render
// that throws reaches the same "could not finish loading" recovery as a
// failed module load (see renderWhenColorThemeSettled for what counts).
export const rendered: Promise<void> = cachedCustomAppearanceReady
  ? cachedCustomAppearanceReady.then(() =>
      renderWhenColorThemeSettled(document, renderApp),
    )
  : renderWhenColorThemeSettled(document, renderApp);
