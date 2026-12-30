import {
  type Notification,
  TURN_COMPLETION_NOTIFICATION_SOURCE,
} from '@kontourai/station-contracts/notification';
import { useSyncExternalStore } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../../contexts/active-chats-store';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { useOutboundQueueSnapshot } from '../../hooks/useOutboundQueueSnapshot';
import {
  checkInboxDeliveries,
  recheckOutboundTurn,
} from '../../lib/deliveryLookup';
import { rowBelongsToStation } from '../../lib/outboundQueue';

export function InboxDeliveryFlag({
  notification,
  authority,
}: {
  notification: Notification;
  authority: AttentionInboxController['authority'];
}) {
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
    <SettlingDelivery
      key={authority.authorityKey}
      turns={matching}
      checkTurn={(turn) =>
        authority.isCurrent()
          ? recheckOutboundTurn(
              turn.clientTurnId,
              {
                station,
                requestScope: authority,
                conversationId: thread,
              },
              // Nobody pressed anything.
              true,
            )
          : Promise.resolve(undefined)
      }
    />
  );
}

/** Growing pauses, up to two minutes; also at once when the page comes back. */
const LOOK_AGAIN_MS = [
  4_000,
  8_000,
  15_000,
  30_000,
  60_000,
  ...Array<number>(60).fill(120_000),
];

/**
 * Station finds out by itself whether the message arrived. The line leaves
 * once every message it stands for is settled, so nobody has to press
 * anything; it only ever asks, and never sends again.
 */
function SettlingDelivery<Turn extends { clientTurnId: string }>({
  turns,
  checkTurn,
}: {
  turns: readonly Turn[];
  checkTurn: (turn: Turn) => ReturnType<typeof recheckOutboundTurn>;
}) {
  const { exhausted } = useBackgroundStatusReconciliation({
    active: true,
    resetKey: turns.map((turn) => turn.clientTurnId).join(','),
    initialDelayMs: 1_000,
    intervalsMs: LOOK_AGAIN_MS,
    check: async () =>
      (await checkInboxDeliveries(turns, checkTurn)).settled
        ? 'settled'
        : 'pending',
  });
  return (
    <p className="need-row__settling" role="status">
      {exhausted
        ? "Station couldn't find out whether your last message arrived."
        : 'Making sure your last message arrived…'}
    </p>
  );
}
