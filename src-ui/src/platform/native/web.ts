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

export class WebNativePlatformAdapter implements NativePlatformAdapter {
  readonly platform = 'web' as const;

  capability(id: NativeCapabilityId): NativeCapabilityStatus {
    return {
      id,
      state: id === 'share-intake' ? 'enabled' : 'unsupported',
      reason: WEB_REASONS[id],
    };
  }

  async getCapabilityReport(): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'capability-report',
      reason: WEB_REASONS['capability-report'],
    };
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

    return { dispose() {} };
  }

  subscribeToPairingDeepLinks(
    _listener: (event: NativePairingDeepLinkEvent) => void,
    _onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    return { dispose() {} };
  }

  subscribeToTrayNavigation(
    _listener: (event: NativeTrayNavigationEvent) => void,
    _onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    return { dispose() {} };
  }

  async getBundledServerStatus(): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'bundled-server-status',
      reason: 'The web adapter has no bundled Station server to supervise.',
    };
  }

  async openDesktopTrayMenu(): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'open-desktop-tray-menu',
      reason: 'The web adapter has no desktop tray menu.',
    };
  }

  subscribeToBundledServerStatus(
    _listener: (status: BundledServerStatus) => void,
    _onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    return { dispose() {} };
  }

  async restartBundledServer(): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'restart-bundled-server',
      reason: 'The web adapter has no bundled Station server to restart.',
    };
  }

  async isStartupWindowAdmitted(): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'startup-window-admitted',
      reason: 'The web adapter has no native startup readiness.',
    };
  }

  async commitRendererMount(): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'commit-renderer-mount',
      reason: 'The web adapter has no native main window to reveal.',
    };
  }

  async reviewConsentNatively(
    _requestId: string,
  ): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'review-consent-natively',
      reason: WEB_REASONS['native-consent-broker'],
    };
  }

  async openLocalBrowserPreview(
    _url: string,
  ): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'open-local-browser-preview',
      reason: WEB_REASONS['local-browser-preview'],
    };
  }

  async openExternalLink(_url: string): Promise<boolean> {
    // Web navigation is performed by the semantic host composition, not this
    // platform-blind adapter.
    return false;
  }

  async discoverLocalBrowserPreviewTarget(
    _url: string,
  ): Promise<NativeBrowserPreviewGrantResult> {
    return {
      status: 'unsupported',
      command: 'discover-local-browser-preview-target',
      reason:
        'Authoritative local-server discovery requires a supported desktop native host.',
    };
  }

  async openLocalBrowserPreviewWindow(
    _grantId: string,
  ): Promise<NativeBrowserPreviewWindowResult> {
    return {
      status: 'unsupported',
      command: 'open-local-browser-preview-window',
      reason:
        'Desktop Browser Preview is unavailable in the web host; use a supported desktop Station or open the target externally there.',
    };
  }

  async openWorkspacePanePopOut(
    _request: NativeWorkspacePanePopOutRequest,
  ): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'open-workspace-pane-pop-out',
      reason: WEB_REASONS['workspace-pane-pop-out'],
    };
  }

  async hapticFeedback(
    _kind: HapticFeedbackKind,
  ): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'haptic-feedback',
      reason: WEB_REASONS.haptics,
    };
  }

  async agentActivityStatus(): Promise<NativeCommandResult<never>> {
    return this.agentActivityUnsupported('agent-activity-status');
  }

  async agentActivityPushToken(): Promise<NativeCommandResult<never>> {
    return this.agentActivityUnsupported('agent-activity-push-token');
  }

  async agentActivityAlertToken(): Promise<NativeCommandResult<never>> {
    return this.agentActivityUnsupported('agent-activity-alert-token');
  }

  async configureAgentActivity(): Promise<NativeCommandResult<never>> {
    return this.agentActivityUnsupported('configure-agent-activity');
  }

  async clearAgentActivity(): Promise<NativeCommandResult<never>> {
    return this.agentActivityUnsupported('clear-agent-activity');
  }

  async openLiveUpdateSettings(): Promise<NativeCommandResult<never>> {
    return this.agentActivityUnsupported('open-live-update-settings');
  }

  async takeAgentActivityLaunchRoute(): Promise<NativeCommandResult<never>> {
    return this.agentActivityUnsupported('take-agent-activity-launch-route');
  }

  subscribeToAgentActivityLaunchRoutes(): NativeEventSubscription & {
    ready: Promise<void>;
  } {
    return { dispose() {}, ready: Promise.resolve() };
  }

  async readClipboardImages(): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'read-clipboard-images',
      reason: WEB_REASONS['clipboard-image'],
    };
  }

  async takeSharedImages(): Promise<NativeCommandResult<never>> {
    return {
      status: 'unsupported',
      command: 'take-shared-images',
      reason: WEB_REASONS['image-share-intake'],
    };
  }

  subscribeToSharedImages(): NativeEventSubscription & {
    ready: Promise<void>;
  } {
    return { dispose() {}, ready: Promise.resolve() };
  }

  private agentActivityUnsupported(
    command: NativeCommandName,
  ): NativeCommandResult<never> {
    return {
      status: 'unsupported',
      command,
      reason: WEB_REASONS['remote-push'],
    };
  }
}
