import type { Notification } from '@kontourai/station-contracts/notification';
import {
  useMarkPersonNotificationReadMutation,
  usePersonNotificationsQuery,
} from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { navigationStore } from '../../contexts/navigation-store';
import { CLIENT_DOCUMENT_SESSION_ID } from '../../hooks/clientDocumentSession';

/** What a person mention record is stored under (#4799). */
const ROOM_MENTION_CATEGORY = 'room-mention';

/** The same-origin path a record opens, or undefined. */
function targetPath(notification: Notification) {
  const target = readNotificationEnvelope(notification)?.target;
  return target?.kind === 'path' && target.path.startsWith('/projects/')
    ? target.path
    : undefined;
}

export function usePersonMentions() {
  const base = useHostRequestAuthorityScope();
  // A host scope is always current while this page shows it.
  const scope = base ?? {
    apiBase: '',
    authorityKey: '',
    isCurrent: () => false,
  };
  const feed = usePersonNotificationsQuery(scope);
  const markRead = useMarkPersonNotificationReadMutation(scope);
  const mentions = (base && !feed.isError ? (feed.data ?? []) : []).filter(
    (item) =>
      item.category === ROOM_MENTION_CATEGORY &&
      item.status === 'delivered' &&
      !!targetPath(item),
  );
  const open = (item: Notification) => {
    const path = targetPath(item);
    if (!path || !base?.isCurrent()) return;
    void markRead
      .mutateAsync({ id: item.id, clientSessionId: CLIENT_DOCUMENT_SESSION_ID })
      .catch(() => {});
    navigationStore.navigate(path);
  };
  return { available: Boolean(base), feed, mentions, open };
}
