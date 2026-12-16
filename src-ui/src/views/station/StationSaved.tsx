import {
  ConnectionManagerPage,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { DesktopSetupAction } from '../../components/first-run/DesktopSetupAction';
import { ManagedRemoteClientsNote } from '../../components/managed/ManagedRemoteClientsNote';
import { StationExtensionsAccess } from '../../components/registry/StationExtensionsAccess';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { navigationStore } from '../../contexts/navigation-store';
import {
  useConnectionLabel,
  useThisStationName,
} from '../../hooks/useActiveStationName';
import { useManagedRemoteClientsLimit } from '../../hooks/useManagedRemoteClientsRefusal';
import { taskConnectionAccess } from '../../hooks/useTaskConnectionAccess';
import { checkHostCompatibility } from '../../lib/compatibilityLoader';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import {
  checkServerHealth,
  checkServerHealthDetailed,
  probeServerConnection,
} from '../../lib/serverHealth';
import { hasLocalStationForProfile } from '../../platform/client-origin-surface';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';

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
  // device can set it up: the sending Station recognizes an operator.
  const thisStation = useThisStationName();
  const requestScope = useHostRequestAuthorityScope();
  const { observation } = useAuthorityPersistence();
  const peerSetup =
    requestScope?.isCurrent() &&
    thisStation &&
    taskConnectionAccess(observation).operator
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
        renderConnectionDetails={(connection) =>
          connection.id === activeConnection?.id ? (
            <StationExtensionsAccess />
          ) : null
        }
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
