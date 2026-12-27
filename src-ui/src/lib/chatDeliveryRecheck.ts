import type { TurnDeliveryOutcome } from '@kontourai/station-contracts/orchestration';
import type { StationConnection } from '../connections/station-connection';
import { outboundStationIdentity } from '../connections/station-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import { recheckOutboundTurn } from './deliveryLookup';

/**
 * `useRecheckMessageDelivery`'s work for a caller that checks messages of
 * several chats at once (an inbox row whose conversation two chats hold).
 */
export async function recheckChatMessageDelivery(
  chatKey: string,
  clientTurnId: string,
  connection?: StationConnection,
  byItself?: boolean,
): Promise<TurnDeliveryOutcome | undefined> {
  const chatOwner = activeChatsStore.getSnapshot()[chatKey];
  if (connection && !connection.isCurrent()) return;
  const outcome = connection
    ? await recheckOutboundTurn(
        clientTurnId,
        {
          station: outboundStationIdentity(connection),
          requestScope: connection.requestScope,
          conversationId: chatOwner?.conversationId,
        },
        byItself,
      )
    : await recheckOutboundTurn(clientTurnId, undefined, byItself);
  if (connection && !connection.isCurrent()) return;
  if (outcome) {
    const chat = activeChatsStore.getSnapshot()[chatKey];
    activeChatsStore.updateChat(chatKey, {
      deliveryChecks: {
        ...(chat?.deliveryChecks ?? {}),
        [clientTurnId]: outcome,
      },
      ...(outcome === 'started'
        ? {
            localSendKeys: chat?.localSendKeys?.filter(
              (key) => key !== clientTurnId,
            ),
          }
        : {}),
    });
  }
  return outcome;
}
