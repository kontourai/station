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

/** Why a browser cannot: the same for everything a native host adds. */
const ONLY_IN_THE_APP = 'Only the Station app can do this.';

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
) => ({ status: 'unsupported' as const, command, reason: ONLY_IN_THE_APP });

const noEvents = () => ({ dispose() {} });

export class WebNativePlatformAdapter implements NativePlatformAdapter {
  readonly platform = 'web' as const;

  /** A browser has one of these itself: what another app shares to it. */
  capability(id: NativeCapabilityId): NativeCapabilityStatus {
    return id === 'share-intake'
      ? {
          id,
          state: 'enabled',
          reason: 'Shared text arrives in the address of the page.',
        }
      : { id, state: 'unsupported', reason: ONLY_IN_THE_APP };
  }

  getCapabilityReport(): Promise<NativeCommandResult<never>> {
    return unsupported('capability-report');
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
    return unsupported('bundled-server-status');
  }

  openDesktopTrayMenu(): Promise<NativeCommandResult<never>> {
    return unsupported('open-desktop-tray-menu');
  }

  subscribeToBundledServerStatus(
    _listener: (status: BundledServerStatus) => void,
    _onError?: (error: NativePlatformError) => void,
  ): NativeEventSubscription {
    return noEvents();
  }

  restartBundledServer(): Promise<NativeCommandResult<never>> {
    return unsupported('restart-bundled-server');
  }

  isStartupWindowAdmitted(): Promise<NativeCommandResult<never>> {
    return unsupported('startup-window-admitted');
  }

  commitRendererMount(): Promise<NativeCommandResult<never>> {
    return unsupported('commit-renderer-mount');
  }

  reviewConsentNatively(
    _requestId: string,
  ): Promise<NativeCommandResult<never>> {
    return unsupported('review-consent-natively');
  }

  openLocalBrowserPreview(_url: string): Promise<NativeCommandResult<never>> {
    return unsupported('open-local-browser-preview');
  }

  async openExternalLink(_url: string): Promise<boolean> {
    // Web navigation is performed by the semantic host composition, not this
    // platform-blind adapter.
    return false;
  }

  discoverLocalBrowserPreviewTarget(
    _url: string,
  ): Promise<NativeBrowserPreviewGrantResult> {
    return unsupported('discover-local-browser-preview-target');
  }

  openLocalBrowserPreviewWindow(
    _grantId: string,
  ): Promise<NativeBrowserPreviewWindowResult> {
    return unsupported('open-local-browser-preview-window');
  }

  openWorkspacePanePopOut(
    _request: NativeWorkspacePanePopOutRequest,
  ): Promise<NativeCommandResult<never>> {
    return unsupported('open-workspace-pane-pop-out');
  }

  hapticFeedback(
    _kind: HapticFeedbackKind,
  ): Promise<NativeCommandResult<never>> {
    return unsupported('haptic-feedback');
  }

  agentActivityStatus(): Promise<NativeCommandResult<never>> {
    return unsupported('agent-activity-status');
  }

  agentActivityPushToken(): Promise<NativeCommandResult<never>> {
    return unsupported('agent-activity-push-token');
  }

  agentActivityAlertToken(): Promise<NativeCommandResult<never>> {
    return unsupported('agent-activity-alert-token');
  }

  configureAgentActivity(): Promise<NativeCommandResult<never>> {
    return unsupported('configure-agent-activity');
  }

  clearAgentActivity(): Promise<NativeCommandResult<never>> {
    return unsupported('clear-agent-activity');
  }

  openLiveUpdateSettings(): Promise<NativeCommandResult<never>> {
    return unsupported('open-live-update-settings');
  }

  takeAgentActivityLaunchRoute(): Promise<NativeCommandResult<never>> {
    return unsupported('take-agent-activity-launch-route');
  }

  subscribeToAgentActivityLaunchRoutes(): NativeEventSubscription & {
    ready: Promise<void>;
  } {
    return { dispose() {}, ready: Promise.resolve() };
  }

  readClipboardImages(): Promise<NativeCommandResult<never>> {
    return unsupported('read-clipboard-images');
  }

  takeSharedImages(): Promise<NativeCommandResult<never>> {
    return unsupported('take-shared-images');
  }

  subscribeToSharedImages(): NativeEventSubscription & {
    ready: Promise<void>;
  } {
    return { dispose() {}, ready: Promise.resolve() };
  }
}
