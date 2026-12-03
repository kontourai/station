import {
  ConnectionManagerPage,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { ManagedRemoteClientsNote } from '../../components/managed/ManagedRemoteClientsNote';
import { PairingEndpointSuggestions } from '../../components/PairingEndpointSuggestions';
import { StationExtensionsAccess } from '../../components/registry/StationExtensionsAccess';
import { navigationStore } from '../../contexts/navigation-store';
import { useConnectionLabel } from '../../hooks/useActiveStationName';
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
  return (
    <div className="station-section station-saved">
      <ConnectionManagerPage
        connectionLabel={connectionLabel}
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
        renderPairingEndpointSuggestions={(input) => (
          <PairingEndpointSuggestions {...input} />
        )}
      />
    </div>
  );
}
