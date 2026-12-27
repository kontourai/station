import {
  type Notification,
  TURN_COMPLETION_NOTIFICATION_SOURCE,
} from '@kontourai/station-contracts/notification';
import { useId, useSyncExternalStore } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../../contexts/active-chats-store';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { useOutboundQueueSnapshot } from '../../hooks/useOutboundQueueSnapshot';
import { recheckOutboundTurn } from '../../lib/deliveryLookup';
import { rowBelongsToStation } from '../../lib/outboundQueue';
import { notificationSessionTitle } from '../../utils/notifications';
import UnconfirmedDeliveryFlag from '../inbox-row/UnconfirmedDeliveryFlag';

export function InboxDeliveryFlag({
  notification,
  authority,
}: {
  notification: Notification;
  authority: AttentionInboxController['authority'];
}) {
  const id = useId();
  const { namespace, observation } = useAuthorityPersistence();
  const metadata = notification.metadata;
  const thread = metadata?.threadId;
  const turnId = metadata?.turnId;

  const eligible =
    notification.source === TURN_COMPLETION_NOTIFICATION_SOURCE &&
    notification.category === 'turn-completed' &&
    typeof thread === 'string' &&
    typeof turnId === 'string' &&
    Boolean(namespace && observation && authority?.isCurrent());
  const { turns } = useOutboundQueueSnapshot(eligible);
  const chats = useSyncExternalStore(
    activeChatsStore.subscribe,
    activeChatsStore.getSnapshot,
    activeChatsStore.getSnapshot,
  );
  if (!eligible || !namespace || !observation || !authority?.isCurrent())
    return null;
  const station = {
    authorityNamespace: namespace,
    environmentId: observation.environmentId,
    apiBase: authority.apiBase,
  };
  const localKeys = new Set(
    Object.values(chats).flatMap((chat) =>
      chat.stationBinding?.environmentId === observation.environmentId &&
      chat.stationBinding.affinity.kind === 'host' &&
      (chat.currentSessionId ?? chat.conversationId) === thread
        ? (chat.messages ?? []).flatMap((message) =>
            message.role === 'user' &&
            message.turnId === turnId &&
            message.clientId
              ? [message.clientId]
              : [],
          )
        : [],
    ),
  );
  const matching = turns.filter(
    (turn) =>
      (turn.conversationId ?? turn.sessionId) === thread &&
      (turn.providerTurnId === turnId || localKeys.has(turn.clientTurnId)) &&
      rowBelongsToStation(turn, station) &&
      turn.station?.authorityNamespace === namespace &&
      (turn.status === 'may-have-started' ||
        (turn.status === 'invoking' && turn.awaitingLookup)),
  );
  if (!matching.length) return null;
  return (
    <UnconfirmedDeliveryFlag
      key={id + authority.authorityKey}
      id={id}
      turns={matching.map((turn) => ({
        clientTurnId: turn.clientTurnId,
        chatSessionId: turn.sessionId,
        createdAt: turn.createdAt,
      }))}
      title={notificationSessionTitle(notification) ?? notification.title}
      checkable
      checkTurn={(turn, byItself) =>
        authority.isCurrent()
          ? recheckOutboundTurn(
              turn.clientTurnId,
              {
                station,
                requestScope: authority,
                conversationId: thread,
              },
              byItself,
            )
          : Promise.resolve(undefined)
      }
    />
  );
}
