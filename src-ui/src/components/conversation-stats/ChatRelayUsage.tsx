import { useConnections } from '@kontourai/station-connect';
import { isNotificationStationId } from '@kontourai/station-contracts/notification';
import type { StationConnection } from '../../connections/station-connection';
import { resolveNotificationStation } from '../../lib/notification-open-runtime';
import { requestNotificationOpen } from '../../lib/notificationStationOpen';
import { usagePathForChat } from '../../slashCommands/usage';
import { Button } from '../Button';

export function ChatRelayUsage({
  station,
  conversationId,
}: {
  station: StationConnection;
  conversationId: string;
}) {
  const { connections, activeConnection } = useConnections();
  const { environmentId: stationId, stationName } = station;
  const canOpen =
    isNotificationStationId(stationId) &&
    resolveNotificationStation({ stationId }, connections, activeConnection)
      .kind === 'switch';
  return (
    <section className="conversation-usage">
      <h4>Usage on {stationName}</h4>
      <p>It runs on {stationName}. Usage stays there.</p>
      {canOpen && (
        <Button
          variant="secondary"
          onClick={() =>
            requestNotificationOpen({
              stationId,
              pathname: usagePathForChat(conversationId),
              params: {},
            })
          }
        >
          Open on {stationName}
        </Button>
      )}
    </section>
  );
}
