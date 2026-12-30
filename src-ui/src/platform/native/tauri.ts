import commands from './nativeCommandContract.json';
import { readNativeCommandError } from './nativeCommandError';
import { validateNativeShareText } from './share';
import { parseNativeImageList } from './share-image';
import { invokeTauri, listenTauriPlugin } from './tauriInvoke';
import { activateDesktopPlugin } from './tauriPluginActivation';
import type {
  ActivatablePlugin,
  BundledServerOwnership,
  BundledServerPhase,
  BundledServerStatus,
  HapticFeedbackKind,
  NativeAgentActivityAlertToken,
  NativeAgentActivityLaunchRoute,
  NativeAgentActivityPhoneStatus,
  NativeAgentActivityPushToken,
  NativeAgentActivityRegistration,
  NativeBrowserPreviewGrantResult,
  NativeBrowserPreviewHostErrorCode,
  NativeBrowserPreviewObservation,
  NativeBrowserPreviewWindowResult,
  NativeCapabilityId,
  NativeCapabilityReport,
  NativeCapabilityStatus,
  NativeCommandName,
  NativeCommandResult,
  NativeConsentOutcome,
  NativeEventSubscription,
  NativeImageList,
  NativeIosAgentActivityStatus,
  NativePairingDeepLinkEvent,
  NativePlatformAdapter,
  NativePlatformError,
  NativeShareEvent,
  NativeTrayNavigationEvent,
  NativeWorkspacePanePopOutRequest,
} from './types';

export type TauriEventHandler<T> = (event: { payload: T }) => void;

export interface TauriEventBridge {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, handler: TauriEventHandler<T>): Promise<UnlistenFn>;
  /** A mobile plugin's own event (`Plugin.trigger` on Android). */
  addPluginListener?(
    plugin: string,
    event: string,
    handler: () => void,
  ): Promise<UnlistenFn>;
}

export interface TauriDeepLinkBridge {
  getCurrent(): Promise<string[]>;
  onOpenUrl(handler: (urls: string[]) => void): Promise<UnlistenFn>;
}

type UnlistenFn = () => void;

const TAURI_EVENT_BRIDGE: TauriEventBridge = {
  invoke: invokeTauri,
  async listen<T>(
    event: string,
    handler: TauriEventHandler<T>,
  ): Promise<UnlistenFn> {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<T>(event, handler);
  },
  addPluginListener: listenTauriPlugin,
};

const TAURI_DEEP_LINK_BRIDGE: TauriDeepLinkBridge = {
  async getCurrent() {
    const mode = await invokeTauri<unknown>(
      'station_native_link_delivery_mode',
    );
    if (mode === 'station-owned')
      return invokeTauri<string[]>('station_native_pairing_link_take');
    if (mode !== 'plugin')
      throw new Error('Native link delivery is unavailable.');
    const { getCurrent } = await import('@tauri-apps/plugin-deep-link');
    return (await getCurrent()) ?? [];
  },
  async onOpenUrl(handler) {
    const mode = await invokeTauri<unknown>(
      'station_native_link_delivery_mode',
    );
    if (mode === 'station-owned') {
      const { listen } = await import('@tauri-apps/api/event');
      return listen<string[]>('station://pairing-deep-link', (event) =>
        handler(event.payload),
      );
    }
    if (mode !== 'plugin')
      throw new Error('Native link delivery is unavailable.');
    const { onOpenUrl } = await import('@tauri-apps/plugin-deep-link');
    return onOpenUrl(handler);
  },
};

const INITIAL_TAURI_CAPABILITIES: Record<
  NativeCapabilityId,
  NativeCapabilityStatus
> = {
  'capability-report': {
    id: 'capability-report',
    state: 'enabled',
    reason: 'The native host exposes a compile-target capability report.',
  },
  'desktop-tray': {
    id: 'desktop-tray',
    state: 'disabled',
    reason:
      'Compile-target capability reports determine whether this desktop-only feature is enabled.',
  },
  haptics: {
    id: 'haptics',
    state: 'disabled',
    reason:
      'Compile-target capability reports determine whether mobile haptics are enabled.',
  },
  'host-event-bridge': {
    id: 'host-event-bridge',
    state: 'enabled',
    reason: 'The native host can deliver typed events through Tauri core.',
  },
  'audio-input-activity': {
    id: 'audio-input-activity',
    state: 'disabled',
    reason: 'Microphone activity requires a supported desktop host.',
  },
  'local-browser-preview': {
    id: 'local-browser-preview',
    state: 'disabled',
    reason:
      'The native host must report desktop browser-preview support before it can be used.',
  },
  'workspace-pane-pop-out': {
    id: 'workspace-pane-pop-out',
    state: 'disabled',
    reason:
      'The native host must report desktop pane pop-out support before it can be used.',
  },
  'pairing-deep-link': {
    id: 'pairing-deep-link',
    state: 'disabled',
    reason:
      'Compile-target capability reports determine whether the reviewed pairing link association is enabled.',
  },
  'host-credential-broker': {
    id: 'host-credential-broker',
    state: 'disabled',
    reason:
      'The native host must report device-bound credential and request-broker support.',
  },
  'native-consent-broker': {
    id: 'native-consent-broker',
    state: 'disabled',
    reason:
      'Compile-target capability reports determine whether native consent review is enabled.',
  },
  'remote-push': {
    id: 'remote-push',
    state: 'unsupported',
    reason:
      'The native host must report closed-app push support before it can be used.',
  },
  'share-intake': {
    id: 'share-intake',
    state: 'disabled',
    reason:
      'No reviewed native share-target or deep-link receiver is enabled yet.',
  },
  'image-share-intake': {
    id: 'image-share-intake',
    state: 'disabled',
    reason:
      'The native host must report its image share target before it is used.',
  },
  'clipboard-image': {
    id: 'clipboard-image',
    state: 'disabled',
    reason:
      'The native host must report clipboard image reads before they are used.',
  },
};

const CAPABILITY_IDS: NativeCapabilityId[] = [
  'capability-report',
  'desktop-tray',
  'haptics',
  'host-event-bridge',
  'audio-input-activity',
  'local-browser-preview',
  'workspace-pane-pop-out',
  'pairing-deep-link',
  'host-credential-broker',
  'native-consent-broker',
  'remote-push',
  'share-intake',
  'image-share-intake',
  'clipboard-image',
];
// `native-consent-broker`, `image-share-intake` and `clipboard-image` are
// deliberately NOT required: a UI served by a newer Station must still verify an older
// shell's report (archive#3677).
const REQUIRED_CAPABILITY_IDS: NativeCapabilityId[] = [
  'capability-report',
  'desktop-tray',
  'haptics',
  'host-event-bridge',
  'local-browser-preview',
  'pairing-deep-link',
  'host-credential-broker',
  'remote-push',
  'share-intake',
];

const HAPTIC_KINDS = new Set<HapticFeedbackKind>([
  'selection',
  'light',
  'medium',
  'success',
  'error',
]);
const CAPABILITY_STATES = new Set([
  'enabled',
  'disabled',
  'unsupported',
  'permission-required',
]);
const COMPILE_TARGETS = new Set([
  'android',
  'ios',
  'linux',
  'macos',
  'windows',
  'unknown',
]);
const BROWSER_PREVIEW_HOST_ERROR_CODES =
  new Set<NativeBrowserPreviewHostErrorCode>([
    'authority-unavailable',
    'grant-consumed',
    'grant-expired',
    'invalid-grant',
    'invalid-target',
    'renderer-unavailable',
    'target-refused',
    'target-dns-failed',
    'target-unreachable',
  ]);

const BROWSER_PREVIEW_REACHABILITY = new Set([
  'reachable',
  'refused',
  'dns-failed',
  'unreachable',
  'not-observed',
]);

function parseBrowserPreviewObservation(
  value: unknown,
): NativeBrowserPreviewObservation | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.reachability !== 'string' ||
    !BROWSER_PREVIEW_REACHABILITY.has(candidate.reachability) ||
    (candidate.tls !== 'not-applicable' && candidate.tls !== 'not-observed') ||
    (candidate.navigation !== 'not-observed' &&
      candidate.navigation !== 'policy-installed') ||
    candidate.frame !== 'not-applicable' ||
    (candidate.renderer !== 'not-created' &&
      candidate.renderer !== 'created-unverified') ||
    candidate.title !== 'not-observable' ||
    candidate.history !== 'not-observable'
  )
    return null;
  return candidate as unknown as NativeBrowserPreviewObservation;
}

const UNOBSERVED_BROWSER_PREVIEW: NativeBrowserPreviewObservation = {
  reachability: 'not-observed',
  tls: 'not-observed',
  navigation: 'not-observed',
  frame: 'not-applicable',
  renderer: 'not-created',
  title: 'not-observable',
  history: 'not-observable',
};

function parseBrowserPreviewWindowResponse(
  value: unknown,
): NativeBrowserPreviewWindowResult | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.status === 'opened' &&
    typeof candidate.sessionId === 'string' &&
    candidate.sessionId.length > 0 &&
    parseBrowserPreviewObservation(candidate.observation)
  ) {
    return {
      status: 'ok',
      value: {
        sessionId: candidate.sessionId,
        observation: parseBrowserPreviewObservation(candidate.observation)!,
      },
    };
  }
  if (
    candidate.status === 'rejected' &&
    typeof candidate.code === 'string' &&
    BROWSER_PREVIEW_HOST_ERROR_CODES.has(
      candidate.code as NativeBrowserPreviewHostErrorCode,
    ) &&
    typeof candidate.message === 'string' &&
    candidate.message.length > 0
  ) {
    return {
      status: 'error',
      command: 'open-local-browser-preview-window',
      code: candidate.code as NativeBrowserPreviewHostErrorCode,
      message: candidate.message,
    };
  }
  return null;
}

function parseBrowserPreviewGrantResponse(
  value: unknown,
  command: 'discover-local-browser-preview-target',
): NativeBrowserPreviewGrantResult | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.status === 'issued' &&
    typeof candidate.grantId === 'string' &&
    candidate.grantId.length > 0 &&
    typeof candidate.expiresAtMs === 'number' &&
    Number.isSafeInteger(candidate.expiresAtMs)
  ) {
    return {
      status: 'ok',
      value: {
        grantId: candidate.grantId,
        expiresAtMs: candidate.expiresAtMs,
        observation:
          parseBrowserPreviewObservation(candidate.observation) ??
          UNOBSERVED_BROWSER_PREVIEW,
      },
    };
  }
  if (
    candidate.status === 'rejected' &&
    typeof candidate.code === 'string' &&
    BROWSER_PREVIEW_HOST_ERROR_CODES.has(
      candidate.code as NativeBrowserPreviewHostErrorCode,
    ) &&
    typeof candidate.message === 'string' &&
    candidate.message.length > 0
  ) {
    return {
      status: 'error',
      command,
      code: candidate.code as NativeBrowserPreviewHostErrorCode,
      message: candidate.message,
      ...(parseBrowserPreviewObservation(candidate.observation)
        ? {
            observation: parseBrowserPreviewObservation(candidate.observation)!,
          }
        : {}),
    };
  }
  return null;
}

function parseCapabilityReport(value: unknown): NativeCapabilityReport | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.platform !== 'string' ||
    !COMPILE_TARGETS.has(candidate.platform) ||
    !Array.isArray(candidate.capabilities) ||
    (candidate.channel !== undefined &&
      (typeof candidate.channel !== 'string' ||
        !['stable', 'dev', 'nightly'].includes(candidate.channel)))
  ) {
    return null;
  }

  // Every entry must be an object with a string id, and ids must not repeat.
  // An id this UI does not know (a newer shell's capability) is skipped, not
  // fatal; an entry for a known id must be well formed.
  const entries = candidate.capabilities;
  const allIds: string[] = [];
  for (const entry of entries) {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      typeof (entry as { id?: unknown }).id !== 'string'
    )
      return null;
    allIds.push((entry as { id: string }).id);
  }
  if (new Set(allIds).size !== allIds.length) return null;
  const known = entries.filter((entry: { id: string }) =>
    CAPABILITY_IDS.includes(entry.id as NativeCapabilityId),
  );
  const capabilities = known.filter(
    (capability): capability is NativeCapabilityStatus =>
      typeof capability.state === 'string' &&
      CAPABILITY_STATES.has(capability.state) &&
      typeof capability.reason === 'string' &&
      capability.reason.length > 0,
  );
  const ids = capabilities.map(({ id }) => id);
  if (
    capabilities.length !== known.length ||
    !REQUIRED_CAPABILITY_IDS.every((id) => ids.includes(id))
  ) {
    return null;
  }

  const clientBuild = parseClientBuildProvenance(candidate.clientBuild);
  const pairingDeepLinkScheme =
    typeof candidate.pairingDeepLinkScheme === 'string' &&
    candidate.pairingDeepLinkScheme.length <= 128 &&
    /^station-(?:stable|nightly|dev-[a-z0-9]+(?:-[a-z0-9]+)*)$/.test(
      candidate.pairingDeepLinkScheme,
    )
      ? candidate.pairingDeepLinkScheme
      : undefined;
  return {
    platform: candidate.platform as NativeCapabilityReport['platform'],
    channel:
      typeof candidate.channel === 'string' &&
      ['stable', 'dev', 'nightly'].includes(candidate.channel)
        ? (candidate.channel as NativeCapabilityReport['channel'])
        : undefined,
    capabilities,
    // Older hosts omit this. Only a literal `true` marks a dev build, so an
    // absent or malformed value reads as release rather than tinting a real
    // install. Dropping it here silently disabled the dev tint entirely.
    devBuild: candidate.devBuild === true,
    ...(clientBuild ? { clientBuild } : {}),
    ...(pairingDeepLinkScheme ? { pairingDeepLinkScheme } : {}),
  };
}

/** Optional client artifact metadata: malformed input is omitted, never guessed. */
function parseClientBuildProvenance(
  value: unknown,
): NativeCapabilityReport['clientBuild'] | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.fullSha !== 'string' ||
    !/^[0-9a-f]{40}$/i.test(candidate.fullSha) ||
    typeof candidate.branch !== 'string' ||
    candidate.branch.trim().length === 0 ||
    typeof candidate.builtAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(
      candidate.builtAt,
    ) ||
    !Number.isFinite(Date.parse(candidate.builtAt))
  ) {
    return undefined;
  }
  const canonical = candidate.builtAt.includes('.')
    ? candidate.builtAt
    : candidate.builtAt.replace(/Z$/, '.000Z');
  if (new Date(candidate.builtAt).toISOString() !== canonical) return undefined;
  return {
    fullSha: candidate.fullSha.toLowerCase(),
    branch: candidate.branch,
    builtAt: new Date(candidate.builtAt).toISOString(),
  };
}

const BUNDLED_SERVER_PHASES = new Set<BundledServerPhase>([
  'starting',
  'running',
  'restarting',
  'failed',
  'stopped',
  'stopping',
]);

const BUNDLED_SERVER_OWNERSHIPS = new Set<BundledServerOwnership>([
  'sidecar',
  'service',
  'none',
]);

/**
 * The closed destination set the native replay may carry. It mirrors the
 * Rust `TrayNavigationDestination` enum: any other wire value — including an
 * arbitrary path — is refused before delivery, never turned into UI.
 */
const TRAY_NAVIGATION_DESTINATIONS = new Set([
  'desktopSetup',
  'connections',
  'stationOverview',
  'pairedDevices',
  'coreUpdates',
  'desktopUpdates',
  'serverUpdates',
]);

function isClosedTrayNavigationDestination(
  value: unknown,
): value is NativeTrayNavigationEvent['destination'] {
  return typeof value === 'string' && TRAY_NAVIGATION_DESTINATIONS.has(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableInteger(value: unknown): boolean {
  return (
    value === null || (typeof value === 'number' && Number.isInteger(value))
  );
}

function isNullableNumber(value: unknown): boolean {
  return (
    value === null || (typeof value === 'number' && Number.isFinite(value))
  );
}

/**
 * Defensive validator for the native host's bundled-server status payload,
 * mirroring parseCapabilityReport: an untrusted host must never inject an
 * arbitrary shape into React state.
 */
function parseBundledServerStatus(value: unknown): BundledServerStatus | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.phase !== 'string' ||
    !BUNDLED_SERVER_PHASES.has(candidate.phase as BundledServerPhase) ||
    !Number.isInteger(candidate.attempt) ||
    !Number.isInteger(candidate.maxAttempts) ||
    typeof candidate.ownership !== 'string' ||
    !BUNDLED_SERVER_OWNERSHIPS.has(
      candidate.ownership as BundledServerOwnership,
    ) ||
    typeof candidate.canRunInBackground !== 'boolean' ||
    !isNullableString(candidate.logPath) ||
    typeof candidate.message !== 'string' ||
    !isNullableString(candidate.apiBase) ||
    !isNullableInteger(candidate.port) ||
    !(
      candidate.generation === undefined ||
      isNullableInteger(candidate.generation)
    ) ||
    !isNullableString(candidate.instanceId ?? null) ||
    !isNullableString(candidate.bootId ?? null) ||
    !isNullableInteger(candidate.lastExitCode) ||
    !isNullableNumber(candidate.nextRetryInMs) ||
    !isNullableString(candidate.detail ?? null) ||
    !isNullableString(candidate.errorLogPath ?? null) ||
    !isNullableString(candidate.desktopLogPath ?? null) ||
    typeof candidate.failClosed !== 'boolean'
  ) {
    return null;
  }
  return {
    phase: candidate.phase as BundledServerPhase,
    attempt: candidate.attempt as number,
    maxAttempts: candidate.maxAttempts as number,
    apiBase: candidate.apiBase,
    port: candidate.port as number | null,
    ...(candidate.generation === undefined
      ? {}
      : { generation: candidate.generation as number | null }),
    ...(candidate.instanceId === undefined
      ? {}
      : { instanceId: candidate.instanceId as string | null }),
    ...(candidate.bootId === undefined
      ? {}
      : { bootId: candidate.bootId as string | null }),
    lastExitCode: candidate.lastExitCode as number | null,
    nextRetryInMs: candidate.nextRetryInMs as number | null,
    logPath: candidate.logPath,
    // Older hosts omit these; normalize so consumers see one stable shape.
    errorLogPath: (candidate.errorLogPath ?? null) as string | null,
    desktopLogPath: (candidate.desktopLogPath ?? null) as string | null,
    ownership: candidate.ownership as BundledServerOwnership,
    ...(candidate.managedHost === true ? { managedHost: true as const } : {}),
    canRunInBackground: candidate.canRunInBackground,
    failClosed: candidate.failClosed,
    message: candidate.message,
    detail: (candidate.detail ?? null) as string | null,
  };
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
}

/** Tauri plugin id of the agent-activity plugin (src-desktop/plugins/agent-activity). */
const AGENT_ACTIVITY_PLUGIN = 'plugin:station-agent-activity';
const MEDIA_INTAKE_PLUGIN = 'plugin:station-media-intake';

function isApnsEnvironment(value: unknown): value is 'production' | 'sandbox' {
  return value === 'production' || value === 'sandbox';
}

/** The iOS plugin's `status` reply (AgentActivityPlugin.swift). */
function parseIosAgentActivityStatus(
  candidate: Record<string, unknown>,
): NativeIosAgentActivityStatus | null {
  const booleans = [
    'liveActivitiesSupported',
    'liveActivitiesEnabled',
    'frequentPushesEnabled',
    'pushConfigured',
    'configured',
  ] as const;
  if (
    typeof candidate.osVersion !== 'string' ||
    typeof candidate.packageName !== 'string' ||
    candidate.packageName.length === 0 ||
    booleans.some((key) => typeof candidate[key] !== 'boolean') ||
    (candidate.apnsEnvironment !== undefined &&
      !isApnsEnvironment(candidate.apnsEnvironment))
  )
    return null;
  return {
    platform: 'ios',
    osVersion: candidate.osVersion,
    packageName: candidate.packageName,
    liveActivitiesSupported: candidate.liveActivitiesSupported as boolean,
    liveActivitiesEnabled: candidate.liveActivitiesEnabled as boolean,
    frequentPushesEnabled: candidate.frequentPushesEnabled as boolean,
    pushConfigured: candidate.pushConfigured as boolean,
    configured: candidate.configured as boolean,
    ...(isApnsEnvironment(candidate.apnsEnvironment)
      ? { apnsEnvironment: candidate.apnsEnvironment }
      : {}),
  };
}

function parseAgentActivityStatus(
  value: unknown,
): NativeAgentActivityPhoneStatus | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.platform === 'ios')
    return parseIosAgentActivityStatus(candidate);
  const booleans = [
    'notificationsEnabled',
    'liveUpdatesSupported',
    'promotionAllowed',
    'pushConfigured',
    'configured',
  ] as const;
  if (
    !Number.isSafeInteger(candidate.sdkInt) ||
    typeof candidate.packageName !== 'string' ||
    candidate.packageName.length === 0 ||
    booleans.some((key) => typeof candidate[key] !== 'boolean')
  )
    return null;
  return {
    sdkInt: candidate.sdkInt as number,
    packageName: candidate.packageName,
    notificationsEnabled: candidate.notificationsEnabled as boolean,
    liveUpdatesSupported: candidate.liveUpdatesSupported as boolean,
    promotionAllowed: candidate.promotionAllowed as boolean,
    pushConfigured: candidate.pushConfigured as boolean,
    configured: candidate.configured as boolean,
  };
}

function parseAgentActivityPushToken(
  value: unknown,
): NativeAgentActivityPushToken | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.state === 'unconfigured') return { state: 'unconfigured' };
  // Only the iOS plugin answers this, below iOS 18.
  if (candidate.state === 'unsupported') return { state: 'unsupported' };
  if (
    candidate.state === 'available' &&
    typeof candidate.token === 'string' &&
    candidate.token.length > 0
  ) {
    // Only an iOS reply names the APNs environment its token belongs to.
    if (candidate.apnsEnvironment === undefined)
      return { state: 'available', token: candidate.token };
    if (!isApnsEnvironment(candidate.apnsEnvironment)) return null;
    return {
      state: 'available',
      token: candidate.token,
      apnsEnvironment: candidate.apnsEnvironment,
    };
  }
  return null;
}

function parseAgentActivityAlertToken(
  value: unknown,
): NativeAgentActivityAlertToken | null {
  if (typeof value !== 'object' || value === null) return null;
  const { state, token, apnsEnvironment } = value as Record<string, unknown>;
  if (state === 'unconfigured' || state === 'denied') return { state };
  return state === 'available' &&
    typeof token === 'string' &&
    token.length > 0 &&
    isApnsEnvironment(apnsEnvironment)
    ? { state, token, apnsEnvironment }
    : null;
}

/**
 * The plugin's `take_launch_route` reply: `{ route: null }`, or a route of
 * non-empty strings. Only the shape is checked here; whether it may be
 * navigated to is `agentActivitySessionTarget`'s decision.
 */
function parseAgentActivityLaunchRoute(
  value: unknown,
): { route: NativeAgentActivityLaunchRoute | null } | null {
  if (typeof value !== 'object' || value === null) return null;
  const route = (value as { route?: unknown }).route;
  if (route === null || route === undefined) return { route: null };
  if (typeof route !== 'object') return null;
  const candidate = route as Record<string, unknown>;
  if (
    typeof candidate.stationId !== 'string' ||
    typeof candidate.sessionId !== 'string' ||
    (candidate.projectSlug !== undefined &&
      typeof candidate.projectSlug !== 'string')
  )
    return null;
  return {
    route: {
      stationId: candidate.stationId,
      sessionId: candidate.sessionId,
      ...(typeof candidate.projectSlug === 'string'
        ? { projectSlug: candidate.projectSlug }
        : {}),
      // Optional and never a reason to refuse the route: an odd value only
      // loses the read (`agentActivitySessionTarget` checks its grammar).
      ...(typeof candidate.notificationId === 'string'
        ? { notificationId: candidate.notificationId }
        : {}),
    },
  };
}

/** The sole Tauri SDK adapter for Station's React application. */
export class TauriNativePlatformAdapter implements NativePlatformAdapter {
  readonly platform = 'tauri' as const;
  private capabilityReportReadFailed = false;
  // The plugin retains its last URL across subscriptions. Remember only
  // whether launch discovery is over, never an offer or its payload.
  private pairingLaunchHandled = false;
  /** The compile target the host last reported; null until a report is read. */
  private reportedTarget: NativeCapabilityReport['platform'] | null = null;
  private capabilities = Object.fromEntries(
    Object.entries(INITIAL_TAURI_CAPABILITIES).map(([id, status]) => [
      id,
      { ...status },
    ]),
  ) as Record<NativeCapabilityId, NativeCapabilityStatus>;

  constructor(
    private readonly bridge: TauriEventBridge = TAURI_EVENT_BRIDGE,
    private readonly deepLinkBridge: TauriDeepLinkBridge = TAURI_DEEP_LINK_BRIDGE,
  ) {}

  capability(id: NativeCapabilityId): NativeCapabilityStatus {
    return {
      ...this.capabilities[id],
      ...(this.capabilityReportReadFailed ? { reportVerified: false } : {}),
    };
  }

  activatePlugin(
    plugin: ActivatablePlugin,
    apiBase: string,
    signal: AbortSignal,
  ) {
    return activateDesktopPlugin(
      plugin,
      apiBase,
      signal,
      this.capability('audio-input-activity'),
    );
  }

  private invalidateCapabilityReport(): void {
    this.capabilityReportReadFailed = true;
    this.reportedTarget = null;
    // A failed refresh cannot leave an earlier report as effect availability.
    for (const capability of Object.values(INITIAL_TAURI_CAPABILITIES)) {
      this.capabilities[capability.id] = { ...capability };
    }
  }

  async getCapabilityReport(): Promise<
    NativeCommandResult<NativeCapabilityReport>
  > {
    try {
      const report = parseCapabilityReport(
        await this.bridge.invoke<unknown>(commands.capabilities.name),
      );
      if (!report) {
        this.invalidateCapabilityReport();
        return {
          status: 'error',
          command: 'capability-report',
          message: 'The native host returned an invalid capability report.',
        };
      }
      this.capabilities = {
        ...INITIAL_TAURI_CAPABILITIES,
        ...Object.fromEntries(
          report.capabilities.map((capability) => [
            capability.id,
            { ...capability },
          ]),
        ),
      } as Record<NativeCapabilityId, NativeCapabilityStatus>;
      this.capabilityReportReadFailed = false;
      this.reportedTarget = report.platform;
      return {
        status: 'ok',
        value: report,
      };
    } catch (error) {
      this.invalidateCapabilityReport();
      return {
        status: 'error',
        command: 'capability-report',
        message: errorMessage(error),
      };
    }
  }

  subscribeToShare(
    listener: (event: NativeShareEvent) => void,
    onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;

    void this.bridge
      .listen<unknown>('station://share-received', ({ payload }) => {
        if (disposed) return;
        if (typeof payload !== 'object' || payload === null) return;
        const validated = validateNativeShareText(
          (payload as Record<string, unknown>).text,
        );
        if (validated.status === 'ok') {
          listener({
            type: 'share-received',
            source: 'host-event',
            text: validated.text,
          });
        } else if (validated.status === 'error') {
          onError?.(validated.error);
        }
      })
      .then((registeredUnlisten) => {
        unlisten = registeredUnlisten;
        if (disposed) unlisten();
      })
      .catch((error) => {
        if (disposed) return;
        const message = errorMessage(error);
        this.capabilities['host-event-bridge'] = {
          id: 'host-event-bridge',
          state: 'permission-required',
          reason: message,
        };
        onError?.({
          code: 'listener-registration-failed',
          message: `Station could not receive native share events: ${message}`,
        });
      });

    return {
      dispose() {
        disposed = true;
        unlisten?.();
      },
    };
  }

  subscribeToPairingDeepLinks(
    listener: (event: NativePairingDeepLinkEvent) => void,
    onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    const emit = (urls: string[]) => {
      if (disposed) return;
      this.pairingLaunchHandled = true;
      for (const url of urls) {
        try {
          if (new URL(url).hostname === 'open-browser') continue;
        } catch {
          /* Pairing parser reports malformed links. */
        }
        listener({ url });
      }
    };

    void this.deepLinkBridge
      .onOpenUrl(emit)
      .then((registeredUnlisten) => {
        if (disposed) {
          registeredUnlisten();
          return;
        }
        unlisten = registeredUnlisten;
        // Register the active listener first so a link cannot fall between
        // launch discovery and subscription. If launch discovery then fails,
        // the shared rejection path below tears this successful listener down.
        if (this.pairingLaunchHandled) return;
        return this.deepLinkBridge.getCurrent().then((urls) => {
          // A deliberate open while the read was pending takes precedence.
          if (!this.pairingLaunchHandled) emit(urls);
        });
      })
      .catch((error) => {
        if (disposed) return;
        unlisten?.();
        unlisten = undefined;
        const message = errorMessage(error);
        this.capabilities['pairing-deep-link'] = {
          id: 'pairing-deep-link',
          state: 'permission-required',
          reason: message,
        };
        onError?.({
          code: 'listener-registration-failed',
          message: `Station could not receive pairing links: ${message}`,
        });
      });

    return {
      dispose() {
        disposed = true;
        unlisten?.();
      },
    };
  }

  subscribeToTrayNavigation(
    listener: (event: NativeTrayNavigationEvent) => void,
    onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    if (this.reportedTarget === 'android' || this.reportedTarget === 'ios') {
      return { dispose() {} };
    }
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    let drainInFlight = false;
    let drainAgain = false;
    const reportReplayFailure = (message: string) => {
      const error: NativePlatformError = {
        code: 'listener-registration-failed',
        message,
      };
      if (onError) onError(error);
      else console.error(`station: ${message}`);
    };
    const drainPending = () => {
      if (disposed) return;
      if (drainInFlight) {
        drainAgain = true;
        return;
      }
      drainInFlight = true;
      void this.bridge
        .invoke<unknown>('take_pending_tray_navigation')
        .then(async (replay) => {
          if (typeof replay !== 'object' || replay === null) return;
          if (disposed) {
            reportReplayFailure(
              'Station deferred tray navigation because its renderer subscription was disposed before delivery.',
            );
            return;
          }
          const { id, destination } = replay as Record<string, unknown>;
          if (
            !Number.isSafeInteger(id) ||
            !isClosedTrayNavigationDestination(destination)
          ) {
            reportReplayFailure(
              'Station refused a malformed tray navigation replay; the native lease was left for renderer recovery.',
            );
            return;
          }
          // Native acknowledgement is also the freshness verdict: only the
          // renderer that still owns this exact destination may navigate.
          // Keep that authority ahead of delivery, and report every later
          // drop so the at-most-once trade never becomes a silent menu click.
          const acknowledged = await this.bridge.invoke<unknown>(
            'ack_pending_tray_navigation',
            {
              id,
            },
          );
          if (acknowledged !== true) {
            reportReplayFailure(
              'Station refused a stale tray navigation replay before delivery.',
            );
            return;
          }
          if (disposed) {
            reportReplayFailure(
              'Station consumed tray navigation but its renderer subscription was disposed before delivery.',
            );
            return;
          }
          listener({ destination });
        })
        .catch((error) => {
          reportReplayFailure(
            `Station could not replay tray navigation: ${errorMessage(error)}`,
          );
        })
        .finally(() => {
          drainInFlight = false;
          if (drainAgain && !disposed) {
            drainAgain = false;
            drainPending();
          }
        });
    };
    void this.bridge
      .listen('station://tray-navigation', () => {
        void drainPending();
      })
      .then((registered) => {
        unlisten = registered;
        if (disposed) {
          unlisten();
          return;
        }
        // Subscribe first, then drain. A click before subscription is retained
        // natively; a click after subscription wakes this same drain path.
        void drainPending();
      })
      .catch((error) => {
        if (!disposed)
          onError?.({
            code: 'listener-registration-failed',
            message: `Station could not receive tray navigation: ${errorMessage(error)}`,
          });
      });
    return {
      dispose() {
        if (disposed) return;
        disposed = true;
        unlisten?.();
      },
    };
  }

  async getBundledServerStatus(): Promise<
    NativeCommandResult<BundledServerStatus>
  > {
    try {
      const status = parseBundledServerStatus(
        await this.bridge.invoke<unknown>('bundled_server_status'),
      );
      if (!status) {
        return {
          status: 'error',
          command: 'bundled-server-status',
          message: 'The native host returned an invalid bundled-server status.',
        };
      }
      return { status: 'ok', value: status };
    } catch (error) {
      return {
        status: 'error',
        command: 'bundled-server-status',
        message: errorMessage(error),
      };
    }
  }

  async openDesktopTrayMenu(): Promise<NativeCommandResult<void>> {
    try {
      const opened = await this.bridge.invoke<unknown>(
        'open_desktop_tray_menu',
      );
      if (opened === true) return { status: 'ok', value: undefined };
      if (opened === false) {
        return {
          status: 'unsupported',
          command: 'open-desktop-tray-menu',
          reason:
            'This desktop environment opens the Station menu from its system tray indicator.',
        };
      }
      return {
        status: 'error',
        command: 'open-desktop-tray-menu',
        message: 'The native host returned an invalid tray-menu result.',
      };
    } catch (error) {
      return {
        status: 'error',
        command: 'open-desktop-tray-menu',
        message: errorMessage(error),
      };
    }
  }

  subscribeToBundledServerStatus(
    listener: (status: BundledServerStatus) => void,
    onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;

    void this.bridge
      .listen<unknown>('station://bundled-server-status', ({ payload }) => {
        if (disposed) return;
        const status = parseBundledServerStatus(payload);
        if (status) listener(status);
      })
      .then((registeredUnlisten) => {
        unlisten = registeredUnlisten;
        if (disposed) unlisten();
      })
      .catch((error) => {
        if (disposed) return;
        onError?.({
          code: 'listener-registration-failed',
          message: `Station could not receive bundled-server status: ${errorMessage(error)}`,
        });
      });

    return {
      dispose() {
        disposed = true;
        unlisten?.();
      },
    };
  }

  async restartBundledServer(): Promise<NativeCommandResult<void>> {
    try {
      await this.bridge.invoke<unknown>('restart_bundled_server');
      return { status: 'ok', value: undefined };
    } catch (error) {
      return {
        status: 'error',
        command: 'restart-bundled-server',
        message: errorMessage(error),
      };
    }
  }

  async isStartupWindowAdmitted(): Promise<NativeCommandResult<boolean>> {
    try {
      const admitted = await this.bridge.invoke<unknown>(
        'startup_window_admitted',
      );
      if (typeof admitted !== 'boolean') {
        return {
          status: 'error',
          command: 'startup-window-admitted',
          message: 'The native host returned an invalid window admission.',
        };
      }
      return { status: 'ok', value: admitted };
    } catch (error) {
      return {
        status: 'error',
        command: 'startup-window-admitted',
        message: errorMessage(error),
      };
    }
  }

  async commitRendererMount(): Promise<NativeCommandResult<void>> {
    try {
      await this.bridge.invoke<unknown>('commit_renderer_mount');
      return { status: 'ok', value: undefined };
    } catch (error) {
      return {
        status: 'error',
        command: 'commit-renderer-mount',
        message: errorMessage(error),
      };
    }
  }

  async openLocalBrowserPreview(
    url: string,
  ): Promise<NativeCommandResult<void>> {
    const capability = this.capabilities['local-browser-preview'];
    if (capability.state !== 'enabled') {
      return {
        status: 'unsupported',
        command: 'open-local-browser-preview',
        reason: capability.reason,
      };
    }
    try {
      await this.bridge.invoke<unknown>('open_local_browser_preview', { url });
      return { status: 'ok', value: undefined };
    } catch (error) {
      return {
        status: 'error',
        command: 'open-local-browser-preview',
        message: errorMessage(error),
      };
    }
  }

  async openExternalLink(url: string): Promise<boolean> {
    try {
      await this.bridge.invoke<unknown>(commands.externalLink.name, {
        [commands.externalLink.keys[0]]: url,
      });
      return true;
    } catch {
      return false;
    }
  }

  async discoverLocalBrowserPreviewTarget(
    url: string,
  ): Promise<NativeBrowserPreviewGrantResult> {
    const capability = this.capabilities['local-browser-preview'];
    if (capability.state !== 'enabled') {
      return {
        status: 'unsupported',
        command: 'discover-local-browser-preview-target',
        reason: capability.reason,
      };
    }
    try {
      const response = parseBrowserPreviewGrantResponse(
        await this.bridge.invoke<unknown>(
          'discover_local_browser_preview_target',
          { url },
        ),
        'discover-local-browser-preview-target',
      );
      if (response) return response;
      return {
        status: 'error',
        command: 'discover-local-browser-preview-target',
        code: 'renderer-unavailable',
        message:
          'The native host returned an invalid local Browser Preview discovery result.',
      };
    } catch (error) {
      return {
        status: 'error',
        command: 'discover-local-browser-preview-target',
        code: 'renderer-unavailable',
        message: errorMessage(error),
      };
    }
  }

  async openLocalBrowserPreviewWindow(
    grantId: string,
  ): Promise<NativeBrowserPreviewWindowResult> {
    const capability = this.capabilities['local-browser-preview'];
    if (capability.state !== 'enabled') {
      return {
        status: 'unsupported',
        command: 'open-local-browser-preview-window',
        reason: capability.reason,
      };
    }
    try {
      const response = parseBrowserPreviewWindowResponse(
        await this.bridge.invoke<unknown>('open_local_browser_preview_window', {
          grantId,
        }),
      );
      if (response) return response;
      return {
        status: 'error',
        command: 'open-local-browser-preview-window',
        code: 'renderer-unavailable',
        message:
          'The native host returned an invalid Browser Preview response.',
      };
    } catch (error) {
      return {
        status: 'error',
        command: 'open-local-browser-preview-window',
        code: 'renderer-unavailable',
        message: errorMessage(error),
      };
    }
  }

  async openWorkspacePanePopOut(
    request: NativeWorkspacePanePopOutRequest,
  ): Promise<NativeCommandResult<void>> {
    const capability = this.capabilities['workspace-pane-pop-out'];
    if (capability.state !== 'enabled') {
      return {
        status: 'unsupported',
        command: 'open-workspace-pane-pop-out',
        reason: capability.reason,
      };
    }
    try {
      await this.bridge.invoke<unknown>('open_workspace_pane_pop_out', {
        request,
      });
      return { status: 'ok', value: undefined };
    } catch (error) {
      return {
        status: 'error',
        command: 'open-workspace-pane-pop-out',
        message: errorMessage(error),
      };
    }
  }

  async hapticFeedback(
    kind: HapticFeedbackKind,
  ): Promise<NativeCommandResult<void>> {
    if (!HAPTIC_KINDS.has(kind)) {
      return {
        status: 'error',
        command: 'haptic-feedback',
        message: `Unknown haptic kind: ${String(kind)}`,
      };
    }
    if (this.capabilities.haptics.state !== 'enabled') {
      return {
        status: 'unsupported',
        command: 'haptic-feedback',
        reason: this.capabilities.haptics.reason,
      };
    }
    try {
      // Official Tauri mobile plugin (same class as notification). Kept inside
      // the platform adapter so feature code never imports Tauri directly.
      //
      // `ImpactFeedbackStyle`/`NotificationFeedbackType` used to be runtime
      // enum objects (`ImpactFeedbackStyle.Light`); the plugin now generates
      // them as plain string-literal TYPES only (`dist-js/bindings.d.ts`:
      // `export type ImpactFeedbackStyle = 'light' | 'medium' |...`), with
      // no matching runtime export in `dist-js/index.js` at all — so the old
      // `.Light`/`.Medium`/`.Success`/`.Error` member access threw at
      // runtime (caught by the try/catch below, silently returning a
      // `status: 'error'` result; haptics have been silently broken since
      // this plugin version). Station's own `HapticFeedbackKind` already
      // uses the same lowercase strings, so the fix is to pass them
      // directly — same style/type mapping as before, now actually callable.
      const { impactFeedback, notificationFeedback, selectionFeedback } =
        await import('@tauri-apps/plugin-haptics');
      switch (kind) {
        case 'selection':
          await selectionFeedback();
          break;
        case 'light':
          await impactFeedback('light');
          break;
        case 'medium':
          await impactFeedback('medium');
          break;
        case 'success':
          await notificationFeedback('success');
          break;
        case 'error':
          await notificationFeedback('error');
          break;
      }
      return { status: 'ok', value: undefined };
    } catch (error) {
      return {
        status: 'error',
        command: 'haptic-feedback',
        message: errorMessage(error),
      };
    }
  }

  async reviewConsentNatively(
    requestId: string,
    authority: 'operator' | 'requester-session' = 'operator',
  ): Promise<NativeCommandResult<NativeConsentOutcome>> {
    const capability = this.capabilities['native-consent-broker'];
    if (capability.state !== 'enabled') {
      return {
        status: 'unsupported',
        command: 'review-consent-natively',
        reason: capability.reason,
      };
    }
    try {
      const outcome = await this.bridge.invoke<unknown>(
        'station_native_consent_review',
        authority === 'requester-session'
          ? { requestId, requesterOnly: true }
          : { requestId },
      );
      const status =
        typeof outcome === 'object' &&
        outcome !== null &&
        typeof (outcome as { status?: unknown }).status === 'string'
          ? (outcome as { status: string }).status
          : null;
      if (status === null) {
        return {
          status: 'error',
          command: 'review-consent-natively',
          message: 'Unexpected native consent outcome',
        };
      }
      return { status: 'ok', value: { status } };
    } catch (error) {
      const { code, message } = readNativeCommandError(error);
      return {
        status: 'error',
        command: 'review-consent-natively',
        message: message.slice(0, 500),
        ...(code ? { code } : {}),
      };
    }
  }
  async agentActivityStatus(): Promise<
    NativeCommandResult<NativeAgentActivityPhoneStatus>
  > {
    return this.agentActivityCommand(
      'agent-activity-status',
      'status',
      undefined,
      parseAgentActivityStatus,
    );
  }

  async agentActivityPushToken(): Promise<
    NativeCommandResult<NativeAgentActivityPushToken>
  > {
    return this.agentActivityCommand(
      'agent-activity-push-token',
      'push_token',
      undefined,
      parseAgentActivityPushToken,
    );
  }

  async agentActivityAlertToken(): Promise<
    NativeCommandResult<NativeAgentActivityAlertToken>
  > {
    return this.agentActivityCommand(
      'agent-activity-alert-token',
      'alert_token',
      undefined,
      parseAgentActivityAlertToken,
    );
  }

  async configureAgentActivity(
    registration: NativeAgentActivityRegistration,
  ): Promise<NativeCommandResult<void>> {
    return this.agentActivityCommand(
      'configure-agent-activity',
      'configure',
      {
        registrationId: registration.registrationId,
        stationId: registration.stationId,
        stationKey: registration.stationKey,
        payloadKey: registration.payloadKey,
        ongoingEnabled: registration.ongoingEnabled,
      },
      () => undefined,
    );
  }

  async clearAgentActivity(
    registrationId: string,
  ): Promise<NativeCommandResult<void>> {
    return this.agentActivityCommand(
      'clear-agent-activity',
      'clear',
      { registrationId },
      () => undefined,
    );
  }

  async openLiveUpdateSettings(): Promise<
    NativeCommandResult<{ opened: boolean }>
  > {
    return this.agentActivityCommand(
      'open-live-update-settings',
      'open_live_update_settings',
      undefined,
      (value) =>
        typeof value === 'object' &&
        value !== null &&
        typeof (value as { opened?: unknown }).opened === 'boolean'
          ? { opened: (value as { opened: boolean }).opened }
          : null,
    );
  }

  async takeAgentActivityLaunchRoute(): Promise<
    NativeCommandResult<{ route: NativeAgentActivityLaunchRoute | null }>
  > {
    // The Android plugin records card and alert taps; the iOS plugin records
    // alert taps (a Live Activity tap opens the app where it was).
    if (this.reportedTarget !== 'android' && this.reportedTarget !== 'ios') {
      return {
        status: 'unsupported',
        command: 'take-agent-activity-launch-route',
        reason: 'Tap routes are recorded only by the phone apps.',
      };
    }
    return this.agentActivityCommand(
      'take-agent-activity-launch-route',
      'take_launch_route',
      undefined,
      parseAgentActivityLaunchRoute,
    );
  }

  subscribeToAgentActivityLaunchRoutes(
    listener: () => void,
  ): NativeEventSubscription & { ready: Promise<void> } {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    const addPluginListener = this.bridge.addPluginListener;
    if (
      this.capabilities['remote-push'].state !== 'enabled' ||
      (this.reportedTarget !== 'android' && this.reportedTarget !== 'ios') ||
      !addPluginListener
    )
      return { dispose() {}, ready: Promise.resolve() };
    const ready = addPluginListener
      .call(this.bridge, 'station-agent-activity', 'launchRoute', () => {
        if (!disposed) listener();
      })
      .then((registered) => {
        if (disposed) registered();
        else unlisten = registered;
      })
      .catch((error: unknown) => {
        // Without the nudge a tap while the app runs is picked up on the
        // next start instead; say so rather than failing silently.
        console.warn('station: agent activity launch listener failed', error);
      });
    return {
      ready,
      dispose() {
        disposed = true;
        unlisten?.();
      },
    };
  }

  readClipboardImages(): Promise<NativeCommandResult<NativeImageList>> {
    return this.mediaIntakeCommand(
      'read-clipboard-images',
      'clipboard-image',
      'read_clipboard_images',
    );
  }

  takeSharedImages(): Promise<NativeCommandResult<NativeImageList>> {
    return this.mediaIntakeCommand(
      'take-shared-images',
      'image-share-intake',
      'take_shared_images',
    );
  }

  subscribeToSharedImages(
    listener: () => void,
  ): NativeEventSubscription & { ready: Promise<void> } {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    const addPluginListener = this.bridge.addPluginListener;
    if (
      this.capabilities['image-share-intake'].state !== 'enabled' ||
      !addPluginListener
    )
      return { dispose() {}, ready: Promise.resolve() };
    const ready = addPluginListener
      .call(this.bridge, 'station-media-intake', 'sharedImages', () => {
        if (!disposed) listener();
      })
      .then((registered) => {
        if (disposed) registered();
        else unlisten = registered;
      })
      .catch((error: unknown) => {
        // Without the nudge a share while the app runs waits for the next
        // start's take; say so rather than failing silently.
        console.warn('station: shared image listener failed', error);
      });
    return {
      ready,
      dispose() {
        disposed = true;
        unlisten?.();
      },
    };
  }

  /** The host's own report decides whether the plugin is called at all. */
  private async mediaIntakeCommand(
    command: NativeCommandName,
    capabilityId: 'clipboard-image' | 'image-share-intake',
    pluginCommand: string,
  ): Promise<NativeCommandResult<NativeImageList>> {
    const capability = this.capabilities[capabilityId];
    if (capability.state !== 'enabled') {
      return { status: 'unsupported', command, reason: capability.reason };
    }
    try {
      const value = parseNativeImageList(
        await this.bridge.invoke<unknown>(
          `${MEDIA_INTAKE_PLUGIN}|${pluginCommand}`,
        ),
      );
      if (value === null) {
        return {
          status: 'error',
          command,
          message: 'Station could not read those images.',
        };
      }
      return { status: 'ok', value };
    } catch (error) {
      // The plugin rejects with a sentence for the person (too many, too
      // large, unsupported type); keep its words.
      return {
        status: 'error',
        command,
        message: readNativeCommandError(error).message.slice(0, 500),
      };
    }
  }

  /**
   * The plugin's native half exists only in Android builds and iOS builds
   * with the Live Activity half, so the host's `remote-push` report — not a
   * guess about the platform — decides whether a call is attempted at all.
   */
  private async agentActivityCommand<T>(
    command: NativeCommandName,
    pluginCommand: string,
    args: Record<string, unknown> | undefined,
    parse: (value: unknown) => T | null,
  ): Promise<NativeCommandResult<T>> {
    const capability = this.capabilities['remote-push'];
    if (capability.state !== 'enabled') {
      return { status: 'unsupported', command, reason: capability.reason };
    }
    try {
      const raw = await this.bridge.invoke<unknown>(
        `${AGENT_ACTIVITY_PLUGIN}|${pluginCommand}`,
        args,
      );
      const value = parse(raw);
      if (value === null) {
        return {
          status: 'error',
          command,
          message: `The agent-activity plugin returned an invalid ${pluginCommand} result.`,
        };
      }
      return { status: 'ok', value };
    } catch (error) {
      // Plugin rejections arrive as a plain string or `{ message }`, not an
      // Error; keep the plugin's own words rather than "[object Object]".
      return {
        status: 'error',
        command,
        message: readNativeCommandError(error).message.slice(0, 500),
      };
    }
  }
}
