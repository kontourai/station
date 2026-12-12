import { useConnections } from '@kontourai/station-connect';
import { isNotificationStationId } from '@kontourai/station-contracts/notification';
import type { StationConnection } from '../../connections/station-connection';
import {
  requestNotificationOpen,
  resolveNotificationStation,
} from '../../lib/notificationStationOpen';
import { usagePathForChat } from '../../slashCommands/usage';
import { Button } from '../Button';
import { Empty } from '../state';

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
      <Empty
        label="No usage for this chat."
        description={`It runs on ${stationName}. Usage stays there.`}
        action={
          canOpen && (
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
          )
        }
      />
    </section>
  );
}
