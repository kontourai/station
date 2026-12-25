import { validateNativeShareText } from './share';
import type {
  BundledServerStatus,
  HapticFeedbackKind,
  NativeBrowserPreviewGrantResult,
  NativeBrowserPreviewWindowResult,
  NativeCapabilityId,
  NativeCapabilityStatus,
  NativeCommandName,
  NativeCommandResult,
  NativeEventSubscription,
  NativePairingDeepLinkEvent,
  NativePlatformAdapter,
  NativePlatformError,
  NativeShareEvent,
  NativeTrayNavigationEvent,
  NativeWorkspacePanePopOutRequest,
} from './types';

const PWA_SHARE_PARAMETERS = ['share', 'text', 'url', 'title'] as const;

/** Every web capability is unsupported except PWA share intake. */
const WEB_REASONS: Record<NativeCapabilityId, string> = {
  'capability-report':
    'Compile-target reports are available only from a native host.',
  'desktop-tray': 'The web adapter has no desktop tray host.',
  haptics: 'Haptic feedback requires a native mobile host.',
  'host-event-bridge':
    'The web adapter does not expose a native host event bridge.',
  'audio-input-activity':
    'Microphone activity requires a supported desktop host.',
  'local-browser-preview':
    'Local browser previews require a reviewed native desktop host capability.',
  'workspace-pane-pop-out':
    'Pane pop-out requires a supported native desktop host.',
  'pairing-deep-link':
    'Station pairing deep links require a reviewed native host association.',
  'host-credential-broker':
    'Web sessions cannot invoke the native credential broker.',
  'native-consent-broker':
    'Browsers decide approvals on the distinct-origin consent page, not in native chrome.',
  'remote-push':
    'Closed-app native delivery is unavailable in the web adapter.',
  'share-intake':
    'PWA share-target URL parameters are handled by the web adapter.',
  'image-share-intake':
    'Shared images arrive only through the native Android app.',
  'clipboard-image':
    'Browsers read clipboard images through navigator.clipboard, not a native host.',
};

/**
 * Reads and consumes the existing PWA share-target URL shape. URLSearchParams
 * already decodes values, so this deliberately avoids a second decode step.
 */
export function consumePwaShareUrl(location: Location): string | null {
  const params = new URLSearchParams(location.search);
  const value = PWA_SHARE_PARAMETERS.map((name) => params.get(name)).find(
    (candidate): candidate is string => Boolean(candidate),
  );

  if (!value) return null;

  for (const name of PWA_SHARE_PARAMETERS) params.delete(name);
  const cleanUrl =
    location.pathname +
    (params.toString() ? `?${params.toString()}` : '') +
    location.hash;
  window.history.replaceState(null, '', cleanUrl);
  return value;
}

/** What every native command answers in a browser. */
const unsupported = async <Command extends NativeCommandName>(
  command: Command,
  reason: string,
) => ({ status: 'unsupported' as const, command, reason });

const noEvents = () => ({ dispose() {} });

export class WebNativePlatformAdapter implements NativePlatformAdapter {
  readonly platform = 'web' as const;

  capability(id: NativeCapabilityId): NativeCapabilityStatus {
    return {
      id,
      state: id === 'share-intake' ? 'enabled' : 'unsupported',
      reason: WEB_REASONS[id],
    };
  }

  getCapabilityReport(): Promise<NativeCommandResult<never>> {
    return unsupported('capability-report', WEB_REASONS['capability-report']);
  }

  subscribeToShare(
    listener: (event: NativeShareEvent) => void,
    onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    const pwaShare = consumePwaShareUrl(window.location);
    if (pwaShare) {
      const validated = validateNativeShareText(pwaShare);
      if (validated.status === 'ok') {
        listener({
          type: 'share-received',
          source: 'pwa-share-target',
          text: validated.text,
        });
      } else if (validated.status === 'error') {
        onError?.(validated.error);
      }
    }

    return noEvents();
  }

  subscribeToPairingDeepLinks(
    _listener: (event: NativePairingDeepLinkEvent) => void,
    _onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    return noEvents();
  }

  subscribeToTrayNavigation(
    _listener: (event: NativeTrayNavigationEvent) => void,
    _onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    return noEvents();
  }

  getBundledServerStatus(): Promise<NativeCommandResult<never>> {
    return unsupported(
      'bundled-server-status',
      'The web adapter has no bundled Station server to supervise.',
    );
  }

  openDesktopTrayMenu(): Promise<NativeCommandResult<never>> {
    return unsupported(
      'open-desktop-tray-menu',
      'The web adapter has no desktop tray menu.',
    );
  }

  subscribeToBundledServerStatus(
    _listener: (status: BundledServerStatus) => void,
    _onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    return noEvents();
  }

  restartBundledServer(): Promise<NativeCommandResult<never>> {
    return unsupported(
      'restart-bundled-server',
      'The web adapter has no bundled Station server to restart.',
    );
  }

  isStartupWindowAdmitted(): Promise<NativeCommandResult<never>> {
    return unsupported(
      'startup-window-admitted',
      'The web adapter has no native startup readiness.',
    );
  }

  commitRendererMount(): Promise<NativeCommandResult<never>> {
    return unsupported(
      'commit-renderer-mount',
      'The web adapter has no native main window to reveal.',
    );
  }

  reviewConsentNatively(
    _requestId: string,
  ): Promise<NativeCommandResult<never>> {
    return unsupported(
      'review-consent-natively',
      WEB_REASONS['native-consent-broker'],
    );
  }

  openLocalBrowserPreview(_url: string): Promise<NativeCommandResult<never>> {
    return unsupported(
      'open-local-browser-preview',
      WEB_REASONS['local-browser-preview'],
    );
  }

  async openExternalLink(_url: string): Promise<boolean> {
    // Web navigation is performed by the semantic host composition, not this
    // platform-blind adapter.
    return false;
  }

  discoverLocalBrowserPreviewTarget(
    _url: string,
  ): Promise<NativeBrowserPreviewGrantResult> {
    return unsupported(
      'discover-local-browser-preview-target',
      'Authoritative local-server discovery requires a supported desktop native host.',
    );
  }

  openLocalBrowserPreviewWindow(
    _grantId: string,
  ): Promise<NativeBrowserPreviewWindowResult> {
    return unsupported(
      'open-local-browser-preview-window',
      'Desktop Browser Preview is unavailable in the web host; use a supported desktop Station or open the target externally there.',
    );
  }

  openWorkspacePanePopOut(
    _request: NativeWorkspacePanePopOutRequest,
  ): Promise<NativeCommandResult<never>> {
    return unsupported(
      'open-workspace-pane-pop-out',
      WEB_REASONS['workspace-pane-pop-out'],
    );
  }

  hapticFeedback(
    _kind: HapticFeedbackKind,
  ): Promise<NativeCommandResult<never>> {
    return unsupported('haptic-feedback', WEB_REASONS.haptics);
  }

  agentActivityStatus(): Promise<NativeCommandResult<never>> {
    return unsupported('agent-activity-status', WEB_REASONS['remote-push']);
  }

  agentActivityPushToken(): Promise<NativeCommandResult<never>> {
    return unsupported('agent-activity-push-token', WEB_REASONS['remote-push']);
  }

  configureAgentActivity(): Promise<NativeCommandResult<never>> {
    return unsupported('configure-agent-activity', WEB_REASONS['remote-push']);
  }

  clearAgentActivity(): Promise<NativeCommandResult<never>> {
    return unsupported('clear-agent-activity', WEB_REASONS['remote-push']);
  }

  openLiveUpdateSettings(): Promise<NativeCommandResult<never>> {
    return unsupported('open-live-update-settings', WEB_REASONS['remote-push']);
  }

  takeAgentActivityLaunchRoute(): Promise<NativeCommandResult<never>> {
    return unsupported(
      'take-agent-activity-launch-route',
      WEB_REASONS['remote-push'],
    );
  }

  subscribeToAgentActivityLaunchRoutes(): NativeEventSubscription & {
    ready: Promise<void>;
  } {
    return { dispose() {}, ready: Promise.resolve() };
  }

  readClipboardImages(): Promise<NativeCommandResult<never>> {
    return unsupported('read-clipboard-images', WEB_REASONS['clipboard-image']);
  }

  takeSharedImages(): Promise<NativeCommandResult<never>> {
    return unsupported('take-shared-images', WEB_REASONS['image-share-intake']);
  }

  subscribeToSharedImages(): NativeEventSubscription & {
    ready: Promise<void>;
  } {
    return { dispose() {}, ready: Promise.resolve() };
  }
}
