import { useEffect, useRef, useState } from 'react';
import {
  BANNER_IDS,
  BANNER_PRIORITY,
  bannerStore,
} from '../contexts/banner-store';
import { useToast } from '../contexts/ToastContext';
import { reconnectPinnedStation } from '../platform/native/pinnedReconnect';
import { nativeProfileRepository } from '../platform/PlatformProfileContext';

/** Loaded only for a saved local Station that needs its access restored. */
export default function PinnedReconnectBanner({
  connectionId,
  serverLabel,
  connectionEvidence,
}: {
  connectionId: string;
  serverLabel: string;
  connectionEvidence: string;
}) {
  const { showToast } = useToast();
  const [reconnecting, setReconnecting] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => {
    async function reconnect() {
      if (inFlight.current) return;
      inFlight.current = true;
      setReconnecting(true);
      try {
        const outcome = await reconnectPinnedStation(connectionId);
        if (outcome === 'reconnected')
          await nativeProfileRepository().refresh();
      } catch (reason) {
        showToast(
          typeof reason === 'string'
            ? reason
            : 'Station could not reconnect. Try again.',
        );
      } finally {
        inFlight.current = false;
        setReconnecting(false);
      }
    }
    bannerStore.present({
      id: BANNER_IDS.credential,
      priority: BANNER_PRIORITY.connectionBlocking,
      tone: 'blocked',
      occurrence: connectionEvidence,
      message: `This app’s access to ${serverLabel} was removed.`,
      detail:
        'Reconnect to give this app access again. If the Station’s identity changed, Station asks you to confirm first.',
      dismissible: false,
      actions: [
        {
          label: reconnecting ? 'Reconnecting…' : 'Reconnect',
          closesDetails: true,
          onClick: () => void reconnect(),
          variant: 'secondary',
        },
      ],
    });
    return () => {
      bannerStore.dismiss(BANNER_IDS.credential);
    };
  }, [connectionEvidence, connectionId, reconnecting, serverLabel, showToast]);
  return null;
}
