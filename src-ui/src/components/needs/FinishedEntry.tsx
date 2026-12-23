import type { Notification } from '@kontourai/station-contracts/notification';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { Button } from '../Button';
import { InboxDeliveryFlag } from '../notifications/InboxDeliveryFlag';
import type {
  InboxUpdate,
  useInboxUpdateCompletion,
} from '../notifications/inbox-updates';
import type { InboxContextPart } from '../notifications/inboxContext';
import { useNotificationMuteActions } from '../notifications/NotificationEnvelopeControls';
import { snoozeMenuItems, type useInboxSnooze } from '../notifications/snooze';
import { undoPendingAction } from '../undo/undoable-actions';
import { FinishedRow } from './FinishedRow';

export const finishedUpdate = (item: Notification): InboxUpdate => ({
  kind: 'notification',
  id: item.id,
  item,
});

/** A finished row with everything the Inbox and the bell can do with it. */
export function FinishedEntry({
  notification,
  authority,
  completion,
  snooze,
  context,
  unread,
  selected,
  onSelect,
  onOpen,
  inlineUndo = false,
}: {
  notification: Notification;
  authority: NonNullable<AttentionInboxController['authority']>;
  completion: ReturnType<typeof useInboxUpdateCompletion>;
  snooze: ReturnType<typeof useInboxSnooze>;
  context: readonly InboxContextPart[];
  unread: boolean;
  selected?: boolean;
  onSelect?: () => void;
  onOpen?: () => void;
  /** Offers Undo in the row's place, where a pop-up would hide the list. */
  inlineUndo?: boolean;
}) {
  const mute = useNotificationMuteActions(
    readNotificationEnvelope(notification),
    authority,
  );
  const update = finishedUpdate(notification);
  const phase = completion.phase(update);
  if (phase)
    return inlineUndo ? (
      <li className="finished-row finished-row__undone">
        <span role="status">
          {phase === 'pending' ? 'Marked done' : 'Saving…'}
        </span>
        {phase === 'pending' && (
          <Button
            variant="ghost"
            tone="link"
            size="sm"
            onClick={() => undoPendingAction(completion.key(update))}
          >
            Undo
          </Button>
        )}
      </li>
    ) : null;
  return (
    <FinishedRow
      notification={notification}
      authority={authority}
      context={context}
      unread={unread}
      selected={selected}
      onSelect={onSelect}
      onOpen={onOpen}
      menuItems={[
        ...(completion.eligible(update)
          ? [
              {
                id: 'dismiss',
                label: 'Mark done',
                onSelect: () => completion.offer([update]),
              },
            ]
          : []),
        ...(snooze.enabled &&
        (notification.status === 'delivered' ||
          notification.status === 'pending')
          ? snoozeMenuItems(
              (until) => snooze.notification(notification, until),
              snooze.pending,
            )
          : []),
        ...mute.items,
      ]}
    >
      <InboxDeliveryFlag notification={notification} authority={authority} />
      {mute.status && <span role="status">{mute.status}</span>}
    </FinishedRow>
  );
}
