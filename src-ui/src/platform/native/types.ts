/**
 * Platform-neutral boundary for host capabilities used by the React app.
 *
 * React features depend on this contract rather than a host SDK. New native
 * integrations must extend this boundary and report their availability here
 * before UI code can use them.
 */

import type { SharedImageFile } from './share-image';

export type NativePlatform = 'web' | 'tauri';

export type NativeCapabilityState =
  | 'enabled'
  | 'disabled'
  | 'unsupported'
  | 'permission-required';

export type NativeCapabilityId =
  | 'capability-report'
  | 'desktop-tray'
  | 'haptics'
  | 'host-event-bridge'
  | 'audio-input-activity'
  | 'local-browser-preview'
  | 'workspace-pane-pop-out'
  | 'pairing-deep-link'
  | 'host-credential-broker'
  | 'native-consent-broker'
  | 'remote-push'
  | 'share-intake'
  | 'image-share-intake'
  | 'clipboard-image';

export interface NativeCapabilityStatus {
  id: NativeCapabilityId;
  state: NativeCapabilityState;
  reason: string;
  /** False when the Tauri host returned no usable capability report. */
  reportVerified?: boolean;
}

export type NativeCompileTarget =
  | 'android'
  | 'ios'
  | 'linux'
  | 'macos'
  | 'windows'
  | 'unknown';

export interface NativeCapabilityReport {
  platform: NativeCompileTarget;
  channel?: 'stable' | 'dev' | 'nightly';
  /** The one custom scheme registered by this native client channel. */
  pairingDeepLinkScheme?: string;
  capabilities: NativeCapabilityStatus[];
  /**
   * True for a development build. Absent from older hosts, so treat a missing
   * value as a release build rather than tinting a real install by accident.
   */
  devBuild?: boolean;
  /** Immutable provenance baked into this installed native client artifact. */
  clientBuild?: NativeClientBuildProvenance;
}

export interface NativeClientBuildProvenance {
  fullSha: string;
  branch: string;
  builtAt: string;
}

export type NativeCommandName =
  | 'capability-report'
  | 'bundled-server-status'
  | 'haptic-feedback'
  | 'open-local-browser-preview'
  | 'discover-local-browser-preview-target'
  | 'open-local-browser-preview-window'
  | 'open-workspace-pane-pop-out'
  | 'open-desktop-tray-menu'
  | 'restart-bundled-server'
  | 'commit-renderer-mount'
  | 'startup-window-admitted'
  | 'review-consent-natively'
  | 'agent-activity-status'
  | 'agent-activity-push-token'
  | 'agent-activity-alert-token'
  | 'configure-agent-activity'
  | 'clear-agent-activity'
  | 'open-live-update-settings'
  | 'take-agent-activity-launch-route'
  | 'read-clipboard-images'
  | 'take-shared-images';

/**
 * What the Android agent-activity plugin reports about this phone. Local facts
 * only: `configured` means this phone holds at least one registration, not
 * that any Station will send to it.
 */
export interface NativeAgentActivityStatus {
  /** Absent from the Android plugin's reply; only iOS names its platform. */
  platform?: 'android';
  sdkInt: number;
  /** This install's application id; it differs per channel. */
  packageName: string;
  /** Whether the OS will show Station's notifications at all. */
  notificationsEnabled: boolean;
  /** Android 16 or later, where a card can become a Live Update chip. */
  liveUpdatesSupported: boolean;
  /** Whether the person allows Station's cards to be promoted to Live Updates. */
  promotionAllowed: boolean;
  /** Whether this build carries a Firebase identity. */
  pushConfigured: boolean;
  configured: boolean;
}

/**
 * What the iOS agent-activity plugin reports about this phone (built only
 * with STATION_IOS_LIVE_ACTIVITY=1). Local facts only, as on Android.
 */
export interface NativeIosAgentActivityStatus {
  platform: 'ios';
  osVersion: string;
  /** This install's bundle id; it differs per channel. */
  packageName: string;
  /** iOS 18 or later, the floor for broadcast-channel Live Activities. */
  liveActivitiesSupported: boolean;
  /** Whether the person allows Station's Live Activities. */
  liveActivitiesEnabled: boolean;
  frequentPushesEnabled: boolean;
  /** Whether this build is signed for push (names an APNs environment). */
  pushConfigured: boolean;
  configured: boolean;
  /** Which APNs this build's tokens belong to; absent when not signed for push. */
  apnsEnvironment?: NativeApnsEnvironment;
}

export type NativeApnsEnvironment = 'production' | 'sandbox';

/** Either plugin's status; `platform === 'ios'` tells them apart. */
export type NativeAgentActivityPhoneStatus =
  | NativeAgentActivityStatus
  | NativeIosAgentActivityStatus;

/**
 * The phone's push token (FCM on Android; the ActivityKit push-to-start
 * token on iOS, with the APNs environment it belongs to), `unconfigured`
 * when the build has no push, or `unsupported` below iOS 18.
 */
export type NativeAgentActivityPushToken =
  | { state: 'unconfigured' }
  | { state: 'unsupported' }
  | {
      state: 'available';
      token: string;
      apnsEnvironment?: NativeApnsEnvironment;
    };

/**
 * iOS: the app's own APNs token, which alerts are sent to. `denied` when the
 * person does not allow Station's notifications.
 */
export type NativeAgentActivityAlertToken =
  | { state: 'unconfigured' }
  | { state: 'denied' }
  | {
      state: 'available';
      token: string;
      apnsEnvironment: NativeApnsEnvironment;
    };

/**
 * The session an agent-activity card or alert tap asked to open (#2515), as
 * the plugin holds it: `stationId` is the registration's verified Station,
 * the rest came from the sealed card. Untrusted until
 * `agentActivitySessionTarget` validates it against the connected Station.
 */
export interface NativeAgentActivityLaunchRoute {
  stationId: string;
  sessionId: string;
  projectSlug?: string;
  /** An alert tap's record (never a card's), so opening it reads it. */
  notificationId?: string;
}

/** Exactly what a Station returned from native-push registration. */
export interface NativeAgentActivityRegistration {
  registrationId: string;
  stationId: string;
  stationKey: string;
  /**
   * Per-registration AES-256 key (base64url) the Station encrypts card
   * payloads with. Secret: it goes to the plugin and nowhere else.
   */
  payloadKey: string;
  ongoingEnabled: boolean;
}

/** Exact workspace identity admitted by a desktop pane pop-out request. */
export interface NativeWorkspacePanePopOutRequest {
  projectId: string;
  projectSlug: string;
  layoutId: string;
  descriptorId: string;
  instanceId: string;
}

/**
 * Ephemeral request data for the desktop-only Browser Preview renderer. This
 * intentionally is not a Workspace Pane contract: the selected endpoint and
 * native session cease to exist when the host action ends.
 */
export interface NativeBrowserPreviewGrant {
  /** Opaque, short-lived native handle; never write it to Pane state. */
  grantId: string;
  /** UTC epoch milliseconds for display/retry policy only. */
  expiresAtMs: number;
  /** Native-only observation made while selecting this exact target. */
  observation: NativeBrowserPreviewObservation;
}

export type NativeBrowserPreviewReachability =
  | 'reachable'
  | 'refused'
  | 'dns-failed'
  | 'unreachable'
  | 'not-observed';

export type NativeBrowserPreviewTlsStatus = 'not-applicable' | 'not-observed';

/**
 * This is an observation, not a browser-health assertion. A separate native
 * window can report its creation and installed navigation policy, but cannot
 * read a cross-origin document's final location, title, history, or frame.
 */
export interface NativeBrowserPreviewObservation {
  reachability: NativeBrowserPreviewReachability;
  tls: NativeBrowserPreviewTlsStatus;
  navigation: 'not-observed' | 'policy-installed';
  frame: 'not-applicable';
  renderer: 'not-created' | 'created-unverified';
  title: 'not-observable';
  history: 'not-observable';
}

export type NativeBrowserPreviewHostErrorCode =
  | 'authority-unavailable'
  | 'grant-consumed'
  | 'grant-expired'
  | 'invalid-grant'
  | 'invalid-target'
  | 'renderer-unavailable'
  | 'target-refused'
  | 'target-dns-failed'
  | 'target-unreachable';

/**
 * Raw camel-cased payload emitted by Rust before the native adapter validates
 * and normalizes it. Keep this wire type separate from the public result so a
 * test fixture cannot fabricate a shape the host never serializes.
 */
export type NativeBrowserPreviewWindowResponse =
  | {
      status: 'opened';
      sessionId: string;
      observation: NativeBrowserPreviewObservation;
    }
  | {
      status: 'rejected';
      code: NativeBrowserPreviewHostErrorCode;
      message: string;
    };

/** Raw Rust discovery/grant payload before runtime validation. */
export type NativeBrowserPreviewGrantResponse =
  | {
      status: 'issued';
      grantId: string;
      expiresAtMs: number;
      observation: NativeBrowserPreviewObservation;
    }
  | {
      status: 'rejected';
      code: NativeBrowserPreviewHostErrorCode;
      message: string;
      observation?: NativeBrowserPreviewObservation;
    };

/**
 * A separate native window can prove only admission and renderer creation.
 * It does not claim that the preview server is reachable or that a page
 * finished loading; those remain a browser-runtime observation.
 */
export type NativeBrowserPreviewWindowResult =
  | {
      status: 'ok';
      value: {
        sessionId: string;
        observation: NativeBrowserPreviewObservation;
      };
    }
  | {
      status: 'unsupported';
      command: 'open-local-browser-preview-window';
      reason: string;
    }
  | {
      status: 'error';
      command: 'open-local-browser-preview-window';
      code: NativeBrowserPreviewHostErrorCode;
      message: string;
      observation?: NativeBrowserPreviewObservation;
    };

export type NativeBrowserPreviewGrantResult =
  | { status: 'ok'; value: NativeBrowserPreviewGrant }
  | {
      status: 'unsupported';
      command: 'discover-local-browser-preview-target';
      reason: string;
    }
  | {
      status: 'error';
      command: 'discover-local-browser-preview-target';
      code: NativeBrowserPreviewHostErrorCode;
      message: string;
      observation?: NativeBrowserPreviewObservation;
    };

export type NativeBrowserPreviewHostResult =
  | NativeBrowserPreviewGrantResult
  | NativeBrowserPreviewWindowResult;

/** Discrete haptic kinds the native host accepts (archive#1954). */
export type HapticFeedbackKind =
  | 'selection'
  | 'light'
  | 'medium'
  | 'success'
  | 'error';

export type NativeCommandResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'unsupported'; command: NativeCommandName; reason: string }
  | {
      status: 'error';
      command: NativeCommandName;
      message: string;
      /** The host's machine-readable refusal, when it supplied one. */
      code?: string;
    };

/** Lifecycle phase reported for the desktop-selected Station sidecar or service. */
export type BundledServerPhase =
  | 'starting'
  | 'running'
  | 'restarting'
  | 'failed'
  | 'stopped'
  | 'stopping';

/** The selected local owner for this desktop home. */
export type BundledServerOwnership = 'sidecar' | 'service' | 'none';

/**
 * Camel-cased mirror of the native host's `station://bundled-server-status`
 * payload. The native host is authoritative for liveness; the
 * browser never probes the loopback base directly.
 */
export interface BundledServerStatus {
  phase: BundledServerPhase;
  attempt: number;
  maxAttempts: number;
  apiBase: string | null;
  port: number | null;
  /** Exact sidecar child generation, absent outside a desktop-owned sidecar. */
  generation?: number | null;
  /** Stable server instance identity selected by the desktop host. */
  instanceId?: string | null;
  /** Per-child server boot identity; never fabricate one in the renderer. */
  bootId?: string | null;
  lastExitCode: number | null;
  nextRetryInMs: number | null;
  /**
   * The selected local owner's stdout (or combined) log file, when this
   * platform writes one to a known path. `null` — never an
   * empty string standing in for "unknown" — when no such file exists (e.g.
   * systemd/journald on Linux, which logs to the journal only) (archive#1899).
   */
  logPath: string | null;
  /**
   * The stderr log, where a crashing server's actual error lands, when this
   * platform's service manager writes stdout/stderr to separate files
   * (launchd only). `undefined` on an older host that predates this field
   * (archive#1571); `null` when the host resolved status but no separate stderr
   * file exists on this platform (archive#1899).
   */
  errorLogPath?: string | null;
  /**
   * The desktop shell's OWN log file (this process, not the supervised
   * per-user service) — present so a support flow can find it even when the
   * per-user service never got far enough to log anything (archive#1899).
   * `undefined` on an older host that predates this field.
   */
  desktopLogPath?: string | null;
  ownership: BundledServerOwnership;
  /** Only the desktop that verified and launched this installation owns its updates. */
  managedHost?: true;
  canRunInBackground: boolean;
  /**
   * True when the host classified the last exit as fail-closed (retrying
   * cannot succeed). Computed once in the supervisor; the UI must read it
   * rather than re-deriving from stderr text (archive#1571).
   */
  failClosed: boolean;
  message: string;
  detail?: string | null;
}

export interface NativeShareEvent {
  type: 'share-received';
  source: 'host-event' | 'pwa-share-target';
  text: string;
}

/** A validated URL delivered through the reviewed Station pairing association. */
export interface NativePairingDeepLinkEvent {
  url: string;
}
type NativeTrayNavigationDestination =
  | 'desktopSetup'
  | 'connections'
  | 'stationOverview'
  | 'pairedDevices'
  | 'coreUpdates'
  | 'desktopUpdates'
  | 'serverUpdates';
export interface NativeTrayNavigationEvent {
  destination: NativeTrayNavigationDestination;
}

export interface NativePlatformError {
  code: 'listener-registration-failed' | 'share-too-large';
  message: string;
}

export interface NativeEventSubscription {
  dispose(): void;
}

/** The part of an installed plugin bundle that desktop activation calls. */
export interface ActivatablePlugin {
  activate?: (
    context: import('@kontourai/station-sdk').PluginActivationContext,
  ) => void | (() => void);
}

export interface NativePlatformAdapter {
  readonly platform: NativePlatform;
  capability(id: NativeCapabilityId): NativeCapabilityStatus;
  /**
   * Desktop only: activate a locally installed bundle with the device ports
   * this host reports. Absent on web, where activation receives only apiBase.
   */
  activatePlugin?(
    plugin: ActivatablePlugin,
    apiBase: string,
    signal: AbortSignal,
  ): (() => void) | undefined;
  getCapabilityReport(): Promise<NativeCommandResult<NativeCapabilityReport>>;
  subscribeToShare(
    listener: (event: NativeShareEvent) => void,
    onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription;
  /** Receive URLs opened through this client's reviewed pairing association. */
  subscribeToPairingDeepLinks(
    listener: (event: NativePairingDeepLinkEvent) => void,
    onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription;
  subscribeToTrayNavigation(
    listener: (event: NativeTrayNavigationEvent) => void,
    onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription;
  /** One-shot snapshot of the configured local service state. */
  getBundledServerStatus(): Promise<NativeCommandResult<BundledServerStatus>>;
  /** Reveal the desktop tray menu when the native indicator host supports it. */
  openDesktopTrayMenu(): Promise<NativeCommandResult<void>>;
  /** Subscribe to local-service lifecycle transitions. */
  subscribeToBundledServerStatus(
    listener: (status: BundledServerStatus) => void,
    onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription;
  /** Ask the native host to start the configured durable service. */
  restartBundledServer(): Promise<NativeCommandResult<void>>;
  /** Commit one post-React-layout mount from the exact main WebView. */
  commitRendererMount(): Promise<NativeCommandResult<void>>;
  /**
   * Whether this WebView is already shown to the user: a non-main window, or
   * the main window after native startup readiness admitted it. On macOS this
   * also observes that the cover is gone and WebView opacity is restored.
   * Read-only; a readiness phase alone does not establish visible content.
   */
  isStartupWindowAdmitted(): Promise<NativeCommandResult<boolean>>;
  /**
   * Ask the desktop host to open one revalidated loopback URL in the system
   * browser. The host, not the webview, owns this boundary.
   */
  openLocalBrowserPreview(url: string): Promise<NativeCommandResult<void>>;
  /** Opens one host-validated external URL outside the WebView. */
  openExternalLink(url: string): Promise<boolean>;
  /**
   * Resolves and probes one loopback target from the native service boundary,
   * then returns the only one-time grant that a desktop preview can consume.
   */
  discoverLocalBrowserPreviewTarget(
    url: string,
  ): Promise<NativeBrowserPreviewGrantResult>;
  /**
   * Open an isolated renderer using a one-time native grant. The renderer
   * never receives a caller-supplied target or endpoint identity.
   */
  openLocalBrowserPreviewWindow(
    grantId: string,
  ): Promise<NativeBrowserPreviewWindowResult>;
  /** Open one Station-routed desktop window for a catalog-issued pane occurrence. */
  openWorkspacePanePopOut(
    request: NativeWorkspacePanePopOutRequest,
  ): Promise<NativeCommandResult<void>>;
  /**
   * Fire a one-shot haptic pulse. Web and desktop hosts return
   * `unsupported`; mobile hosts that report the `haptics` capability as
   * enabled return `ok` after requesting the OS feedback (archive#1954).
   */
  hapticFeedback(kind: HapticFeedbackKind): Promise<NativeCommandResult<void>>;
  /**
   * Review and decide one consent transaction in native OS chrome
   * (archive#3677). The native host fetches the server-authored
   * description with its own local-grant credential, shows an OS dialog the
   * webview cannot script, commits the decision server-side, and returns
   * only the settled status. Requester-session mode requires the matching
   * host-held session from the originating person request and never falls
   * back to operator authority. Web hosts return `unsupported` — they use the
   * distinct-origin consent page instead.
   */
  reviewConsentNatively(
    requestId: string,
    authority?: 'operator' | 'requester-session',
  ): Promise<NativeCommandResult<NativeConsentOutcome>>;
  /**
   * Agent activity on this phone (Android, and iOS builds with the Live
   * Activity half). Every call returns `unsupported` unless the host reports
   * `remote-push` as enabled.
   */
  agentActivityStatus(): Promise<
    NativeCommandResult<NativeAgentActivityPhoneStatus>
  >;
  agentActivityPushToken(): Promise<
    NativeCommandResult<NativeAgentActivityPushToken>
  >;
  /**
   * iOS only. Shows the system's permission prompt when the person was never
   * asked, so only a press may be the first to call it.
   */
  agentActivityAlertToken(): Promise<
    NativeCommandResult<NativeAgentActivityAlertToken>
  >;
  configureAgentActivity(
    registration: NativeAgentActivityRegistration,
  ): Promise<NativeCommandResult<void>>;
  /** Remove one registration; the host deletes the push token when none remain. */
  clearAgentActivity(
    registrationId: string,
  ): Promise<NativeCommandResult<void>>;
  /** Open the OS page where the person allows Live Updates (Android) or Live Activities (iOS: the app's Settings page) for Station. */
  openLiveUpdateSettings(): Promise<NativeCommandResult<{ opened: boolean }>>;
  /** Return and clear the route the last card tap carried; `route: null` when none. */
  takeAgentActivityLaunchRoute(): Promise<
    NativeCommandResult<{ route: NativeAgentActivityLaunchRoute | null }>
  >;
  /**
   * Called (with no route) when a card tap arrives while the app runs; the
   * listener then calls `takeAgentActivityLaunchRoute`. `ready` settles once
   * the listener is registered (or registration failed), so a caller can
   * take any pending route only after a new tap can no longer slip between
   * the take and the registration. A no-op subscription, already ready,
   * wherever the plugin is absent.
   */
  subscribeToAgentActivityLaunchRoutes(
    listener: () => void,
  ): NativeEventSubscription & { ready: Promise<void> };
  /**
   * Images on the system clipboard, read by the media-intake plugin where
   * `clipboard-image` is enabled. `files` is empty when the clipboard holds
   * no image; a set past the contract's bounds is an error, never truncated.
   */
  readClipboardImages(): Promise<NativeCommandResult<NativeImageList>>;
  /** Return and clear the images last shared into Station; empty when none. */
  takeSharedImages(): Promise<NativeCommandResult<NativeImageList>>;
  /**
   * Called (with no payload) when images are shared while the app runs; the
   * listener then calls `takeSharedImages`. Same `ready` contract as
   * {@link subscribeToAgentActivityLaunchRoutes}; a no-op subscription,
   * already ready, unless `image-share-intake` is enabled on this host.
   */
  subscribeToSharedImages(
    listener: () => void,
  ): NativeEventSubscription & { ready: Promise<void> };
}

/** Validated images from a native read; see `share-image.ts`. */
export interface NativeImageList {
  files: SharedImageFile[];
}

/** The settled transaction status the native consent broker returns. */
export interface NativeConsentOutcome {
  status: string;
}
