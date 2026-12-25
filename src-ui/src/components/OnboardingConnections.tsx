import {
  ConnectionManagerModal,
  type ConnectionManagerModalProps,
  useConnections,
} from '@kontourai/station-connect';
import type { ManagedPolicySummary } from '@kontourai/station-contracts/managed-policy-status';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { useEffect } from 'react';
import { navigationStore } from '../contexts/navigation-store';
import { useConnectionLabel } from '../hooks/useActiveStationName';
import { checkHostCompatibility } from '../lib/compatibilityLoader';
import { CONNECTIONS_MODAL_CLOSED_EVENT } from '../lib/connectionModalEvents';
import { checkServerHealthDetailed } from '../lib/serverHealth';
import { hasLocalStationForProfile } from '../platform/client-origin-surface';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { LazyBoundary } from './LazyBoundary';
import { ManagedRemoteClientsNote } from './managed/ManagedRemoteClientsNote';

/** Only a desktop Reconnect action needs the native provisioning command. */
async function reconnectLocalService() {
  const service = await import('../platform/native/localServiceReconnect');
  return service.reconnectLocalService();
}

const loadStationExtensionsAccess = () =>
  import('./registry/StationExtensionsAccess').then((module) => ({
    default: module.StationExtensionsAccess,
  }));

const loadNativeRelayRouteSetupFooter = () =>
  import('./first-run/NativeRelayRouteSetupFooter');

type Props = Pick<
  ConnectionManagerModalProps,
  | 'activeHealth'
  | 'focusRequestId'
  | 'initialPairingPayload'
  | 'initialPanel'
  | 'localStationOwnerId'
  | 'mismatchedRequestId'
  | 'onApprovalCancelled'
  | 'onApprovalPending'
  | 'onClose'
  | 'onConnectStation'
  | 'onPairingReviewDismissed'
  | 'onPairingSucceeded'
  | 'onRestartInjectedConnection'
  | 'pairingClientChannel'
  | 'pairingLinkError'
> & {
  setupActive: boolean;
  remoteClientsLimit?: ManagedPolicySummary;
};

export default function OnboardingConnections({
  setupActive,
  remoteClientsLimit,
  ...props
}: Props) {
  const { activeConnection } = useConnections();
  const profile = usePlatformProfile();
  const connectionLabel = useConnectionLabel();
  useEffect(
    () => () => {
      window.dispatchEvent(new Event(CONNECTIONS_MODAL_CLOSED_EVENT));
    },
    [],
  );
  return (
    <ConnectionManagerModal
      {...props}
      isOpen
      connectionLabel={connectionLabel}
      checkHealth={checkServerHealthDetailed}
      guardConnectionChange={(proceed) =>
        navigationStore.runNavigationGuards(proceed)
      }
      checkCompatibility={checkHostCompatibility}
      pairingRefusal={
        remoteClientsLimit ? (
          <ManagedRemoteClientsNote summary={remoteClientsLimit} />
        ) : undefined
      }
      renderConnectionDetails={(connection) =>
        connection.id === activeConnection?.id ? (
          <LazyBoundary
            load={loadStationExtensionsAccess}
            componentProps={{}}
            pending={null}
            surface={{ id: 'station-extensions', label: 'extension access' }}
          />
        ) : null
      }
      listFooterContent={
        profile.isTauri ? (
          <LazyBoundary
            load={loadNativeRelayRouteSetupFooter}
            componentProps={{}}
            pending={null}
          />
        ) : undefined
      }
      originIsStation={!profile.isTauri}
      hasLocalStation={!setupActive && hasLocalStationForProfile(profile)}
      hostAppName={
        profile.isTauri ? profile.productName || 'Station' : undefined
      }
      allowManualCredentials={!profile.isDesktop}
      authenticatedRequest={profile.isDesktop ? authenticatedFetch : undefined}
      onReconnectLocalService={
        profile.isDesktop ? reconnectLocalService : undefined
      }
    />
  );
}
