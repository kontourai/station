import {
  attemptLocalSelfProvisionOnce,
  retryLocalSelfProvisionAfterRejection,
  useConnections,
} from '@kontourai/station-connect';
import { useForceRefetchSystemStatus } from '@kontourai/station-sdk';
import { useEffect, useState } from 'react';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { hasRealSavedConnection } from '../../lib/saved-connections';
import {
  type DesktopSetupState,
  useDesktopSetup,
} from '../../platform/native/desktopSetup';
import {
  connectLocalService,
  useLocalServiceOffer,
} from '../../platform/native/localServiceOffer';
import { invokeTauri } from '../../platform/native/tauriInvoke';
import { nativeProfileRepository } from '../../platform/PlatformProfileContext';
import { LazyBoundary } from '../LazyBoundary';

const loadDesktopSetup = () =>
  import('./DesktopSetup').then((module) => ({
    default: module.DesktopSetup,
  }));

export default function DesktopConnectionStartup({
  requested,
  covered,
  onClose,
  onStatus,
  onLocalService,
}: {
  requested: boolean;
  covered: boolean;
  onClose: () => void;
  onStatus: (state: DesktopSetupState | null) => void;
  /** Whether a Station already running on this computer can be used. */
  onLocalService?: (offered: boolean) => void;
}) {
  const { apiBase, activeConnection, connections, setActiveConnection } =
    useConnections();
  const forceRefetch = useForceRefetchSystemStatus(apiBase);
  const [setup, setSetup] = useDesktopSetup(true);
  const [localService, refreshLocalService] = useLocalServiceOffer(true);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (setup !== undefined) onStatus(setup);
  }, [setup, onStatus]);
  const serviceOffered =
    localService?.state === 'available' || localService?.state === 'connected';
  useEffect(() => {
    onLocalService?.(serviceOffered);
  }, [serviceOffered, onLocalService]);
  // Opening the dialog reads the offer again: the service may have started
  // or stopped since launch.
  useEffect(() => {
    if (requested) void refreshLocalService();
  }, [requested, refreshLocalService]);

  // Native code resolves local ownership and grant eligibility; the renderer
  // cannot infer either from saved credential metadata (archive#1715/#1818).
  // The module latch bounds boot attempts. After native success, refresh the
  // saved profile and status so onboarding observes the new authorization.
  useEffect(() => {
    if (setup !== null) return;
    let cancelled = false;
    const pendingProfileName =
      nativeProfileRepository().pendingLocalSelfProvisionProfileName();
    if (!pendingProfileName) return;
    void attemptLocalSelfProvisionOnce({
      invoke: invokeTauri,
      profileName: pendingProfileName,
    }).then(async (provisioned) => {
      if (!provisioned || cancelled) return;
      await nativeProfileRepository().refresh();
      if (!cancelled) void forceRefetch();
    });
    return () => {
      cancelled = true;
    };
  }, [setup, forceRefetch]);

  // A readable credential may be rejected after a server restart. Auth
  // failure gets one additional native check, independent of the boot latch
  // (archive#1866). Native eligibility still decides whether to replace it;
  // the transport failure alone is not mint authority.
  const observedAuthFailure =
    activeConnection?.lastError?.reason === 'authentication-failed';
  useEffect(() => {
    if (setup !== null || !observedAuthFailure) return;
    let cancelled = false;
    const pendingProfileName =
      nativeProfileRepository().pendingLocalSelfProvisionProfileName();
    if (!pendingProfileName) return;
    void retryLocalSelfProvisionAfterRejection({
      invoke: invokeTauri,
      profileName: pendingProfileName,
    }).then(async (reprovisioned) => {
      if (!reprovisioned || cancelled) return;
      await nativeProfileRepository().refresh();
      if (!cancelled) void forceRefetch();
    });
    return () => {
      cancelled = true;
    };
  }, [setup, observedAuthFailure, forceRefetch]);

  const welcome =
    !dismissed &&
    (setup === 'welcome' ||
      setup === 'ready' ||
      (setup === null && localService?.state === 'available')) &&
    !hasRealSavedConnection(connections);
  // An app that cannot install a local host still offers a running one.
  const state = setup ?? (serviceOffered ? 'welcome' : undefined);
  if (!state || covered || (!requested && !welcome)) return null;
  const close = () => {
    setDismissed(true);
    onClose();
  };
  return (
    <LazyBoundary
      load={loadDesktopSetup}
      opens={{
        title: requested ? 'Add a Station' : 'Welcome to Station',
        closeLabel: 'Close',
      }}
      componentProps={{
        state,
        firstRun: !requested,
        localSetup: setup != null,
        localService,
        onUseLocalService: async () => {
          const name = await connectLocalService();
          await nativeProfileRepository().refresh();
          await setActiveConnection(`station-profile:${name.toLowerCase()}`);
          void forceRefetch();
          void refreshLocalService();
          close();
        },
        onChange: setSetup,
        onClose: close,
        onConnect: () => openConnectionsModal({ mode: 'connect-station' }),
      }}
    />
  );
}
