import {
  ConnectionManagerPage,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { DesktopSetupAction } from '../../components/first-run/DesktopSetupAction';
import { InlineLink } from '../../components/InlineLink';
import { ManagedRemoteClientsNote } from '../../components/managed/ManagedRemoteClientsNote';
import { StationExtensionsAccess } from '../../components/registry/StationExtensionsAccess';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { navigationStore } from '../../contexts/navigation-store';
import {
  useConnectionLabel,
  useThisStationName,
} from '../../hooks/useActiveStationName';
import { useManagedRemoteClientsLimit } from '../../hooks/useManagedRemoteClientsRefusal';
import { checkHostCompatibility } from '../../lib/compatibilityLoader';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import {
  checkServerHealth,
  checkServerHealthDetailed,
  probeServerConnection,
} from '../../lib/serverHealth';
import { hasLocalStationForProfile } from '../../platform/client-origin-surface';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { savedTaskRoute } from './savedTaskRoute';
import { stationSectionPath } from './station-sections';
import { useStationPeers } from './useStationData';

/**
 * Stations you can open: the Stations this browser saved, with switch, edit,
 * make CLI default, forget and retry, and the inline form to open another.
 * It is the connect package's own manager panels on a page (the dialog keeps
 * first run and the unpaired screen), so the same rows and actions read the
 * same in both. Steps that hand off to a Station for approval (a code, a QR
 * scan) open in the connect dialog.
 */
export function StationSaved() {
  const profile = usePlatformProfile();
  const { activeConnection } = useConnections();
  const activeHealth = useConnectionStatus({
    checkHealth: checkServerHealth,
    probeEndpoint: probeServerConnection,
    pollInterval: 10_000,
  });
  const remoteClientsLimit = useManagedRemoteClientsLimit();
  const connectionLabel = useConnectionLabel();
  // Letting this Station send work to a Station being opened is a separate
  // consent the Connect a Station dialog owns. It is offered only where this
  // sign-in can set it up on the sending Station.
  const thisStation = useThisStationName();
  const { observation } = useAuthorityPersistence();
  const { canEnroll, peers, scope } = useStationPeers();
  const peerSetup =
    thisStation && canEnroll
      ? {
          controllerName: thisStation,
          onSetUp: (choices: {
            address: string;
            name: string;
            deviceSelected: boolean;
            peerSelected: boolean;
          }) =>
            openConnectionsModal({
              mode: 'connect-station',
              address: choices.address,
              name: choices.name || undefined,
              deviceSelected: choices.deviceSelected,
              peerSelected: choices.peerSelected,
            }),
        }
      : undefined;
  return (
    <div className="station-section station-saved">
      <DesktopSetupAction />
      <ConnectionManagerPage
        connectionLabel={connectionLabel}
        peerSetup={peerSetup}
        // The packaged app may ask any Station for access; a page may not.
        hostAppName={
          profile.isTauri ? profile.productName || 'Station' : undefined
        }
        checkHealth={checkServerHealthDetailed}
        activeHealth={
          activeConnection
            ? {
                connectionId: activeConnection.id,
                status: activeHealth.status,
                reason: activeHealth.reason,
              }
            : undefined
        }
        guardConnectionChange={(proceed) =>
          navigationStore.runNavigationGuards(proceed)
        }
        checkCompatibility={checkHostCompatibility}
        onOpenStep={(panel) =>
          openConnectionsModal({
            mode: panel === 'add' ? 'connect-station' : panel,
          })
        }
        pairingRefusal={
          remoteClientsLimit ? (
            <ManagedRemoteClientsNote summary={remoteClientsLimit} />
          ) : undefined
        }
        renderConnectionDetails={(connection) => {
          if (connection.id === activeConnection?.id)
            return <StationExtensionsAccess />;
          const action = savedTaskRoute(connection, {
            activeConnection,
            scope,
            environmentId: observation?.environmentId,
            peers: peers.isSuccess ? peers.data : undefined,
            canEnroll:
              Boolean(peerSetup) && activeHealth.status === 'connected',
          });
          if (!action) return null;
          if (action === 'review')
            return (
              <InlineLink to={stationSectionPath('stations')}>
                Review task access
              </InlineLink>
            );
          return (
            <Button
              className="station-connect-btn station-connect-btn--secondary"
              aria-label={`Connect for tasks from ${thisStation} to ${connection.name || connection.url}`}
              onClick={action}
            >
              Connect for tasks
            </Button>
          );
        }}
        originIsStation={!profile.isTauri}
        hasLocalStation={hasLocalStationForProfile(profile)}
        hostAppName={
          profile.isTauri ? profile.productName || 'Station' : undefined
        }
        allowManualCredentials={!profile.isDesktop}
        authenticatedRequest={
          profile.isDesktop ? authenticatedFetch : undefined
        }
      />
    </div>
  );
}
