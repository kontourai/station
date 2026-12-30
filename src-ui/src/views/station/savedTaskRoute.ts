import type { SavedConnection } from '@kontourai/station-connect';
import type {
  ApiRequestScope,
  PeerCredentialSummary,
} from '@kontourai/station-sdk';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { selectedAccessIsDirectHttp } from '../../lib/saved-connections';

type SenderScope =
  | (ApiRequestScope & { isCurrent(): boolean })
  | null
  | undefined;

interface Sender {
  activeConnection: SavedConnection | null | undefined;
  scope: SenderScope;
  environmentId?: string | null;
  peers: readonly PeerCredentialSummary[] | undefined;
  canEnroll: boolean;
}

export function openTaskSetup(scope: SenderScope) {
  if (scope?.isCurrent())
    openConnectionsModal({ mode: 'connect-station', peerOnly: true });
}

/** Only a verified direct address can be handed from this device to the sender.
 * The dialog rechecks both identities before asking for consent. */
export function savedTaskRoute(
  connection: SavedConnection,
  {
    activeConnection,
    scope,
    environmentId: senderId,
    peers,
    canEnroll,
  }: Sender,
): 'review' | undefined | (() => void) {
  const { environmentId, url, name } = connection;
  if (
    !canEnroll ||
    !scope?.isCurrent() ||
    !activeConnection ||
    connection.id === activeConnection.id ||
    !peers ||
    !environmentId ||
    environmentId === senderId ||
    environmentId === activeConnection.environmentId ||
    url === scope.apiBase ||
    connection.injected ||
    connection.sshForward ||
    connection.brokerRoute ||
    connection.nativeBrokerRoute ||
    connection.endpointCandidate ||
    !selectedAccessIsDirectHttp(connection) ||
    !['saved', 'device-session'].includes(connection.credentialState)
  )
    return undefined;

  if (
    peers.some(
      (peer) => peer.environmentId === environmentId || peer.apiBase === url,
    )
  )
    return 'review';

  return () => {
    if (!scope.isCurrent()) return;
    openConnectionsModal({
      mode: 'connect-station',
      address: url,
      name: name || undefined,
      peerOnly: true,
      savedTaskRoute: {
        environmentId,
        senderAuthorityKey: scope.authorityKey,
      },
    });
  };
}
