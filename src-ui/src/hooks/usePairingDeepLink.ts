import type { PairingDeepLinkChannel } from '@kontourai/station-connect/pairing-deep-link';
import { useEffect, useRef } from 'react';
import { nativePlatformPromise } from '../platform/native';

interface UsePairingDeepLinkOptions {
  enabled: boolean;
  clientChannel?: PairingDeepLinkChannel;
  devScheme?: string;
  onPairingPayload: (payload: string) => void;
  onError: (message: string) => void;
}

const loadPairingLinks = () =>
  import('@kontourai/station-connect/pairing-deep-link');

/** Only a browser invitation or an enabled native association needs the parser. */
export function usePairingDeepLink({
  enabled,
  clientChannel,
  devScheme,
  onPairingPayload,
  onError,
}: UsePairingDeepLinkOptions): void {
  // Strip the proof before loading code. Keep it across Strict Mode's effect replay.
  const invitation = useRef<string | undefined>(undefined);
  useEffect(() => {
    const url = new URL(window.location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    if (hash.has('station-pairing')) {
      invitation.current = url.href;
      hash.delete('station-pairing');
      url.hash = hash.toString();
      window.history.replaceState(null, '', url);
    }
    const href = invitation.current;
    if (!href) return;
    let disposed = false;
    void loadPairingLinks().then(
      ({ parseBrowserPairingLink }) => {
        if (disposed) return;
        invitation.current = undefined;
        const parsed = parseBrowserPairingLink(href);
        if (parsed?.status === 'ok') onPairingPayload(parsed.payload);
        else if (parsed) onError(parsed.message);
      },
      () => {
        if (disposed) return;
        invitation.current = undefined;
        onError(
          'Station could not open this pairing link. Open the link again.',
        );
      },
    );
    return () => {
      disposed = true;
    };
  }, [onPairingPayload, onError]);

  useEffect(() => {
    if (!enabled || !clientChannel) return;
    let disposed = false;
    let disposeSubscription: (() => void) | undefined;
    void Promise.all([nativePlatformPromise, loadPairingLinks()])
      .then(([platform, { parsePairingDeepLink }]) => {
        if (
          disposed ||
          platform.capability('pairing-deep-link').state !== 'enabled'
        ) {
          return;
        }
        const subscription = platform.subscribeToPairingDeepLinks(
          ({ url }) => {
            const parsed = parsePairingDeepLink(url, {
              clientChannel,
              devScheme,
            });
            if (parsed.status === 'ok') onPairingPayload(parsed.payload);
            else onError(parsed.message);
          },
          (error) => onError(error.message),
        );
        disposeSubscription = () => subscription.dispose();
      })
      .catch(() => {
        if (!disposed) onError('Station could not initialize pairing links.');
      });
    return () => {
      disposed = true;
      disposeSubscription?.();
    };
  }, [clientChannel, devScheme, enabled, onError, onPairingPayload]);
}
