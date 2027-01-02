import type { Notification } from '@kontourai/station-contracts/notification';
import {
  StationHttpError,
  useMarkPersonNotificationReadMutation,
  usePersonNotificationsQuery,
} from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { navigationStore } from '../../contexts/navigation-store';
import { CLIENT_DOCUMENT_SESSION_ID } from '../../hooks/clientDocumentSession';

/** The records this list shows, by their category: a room mention (#4799),
 * somebody who joined, or an agent this person is asked to maintain. */
const FOR_YOU_CATEGORIES: ReadonlySet<string> = new Set([
  'room-mention',
  'member-joined',
  'agent-offer',
]);

/** A member's Inbox while nothing is for them, on the page and in the bell. */
export const MENTIONS_EMPTY = {
  label: 'No mentions yet',
  description:
    'When someone mentions you in one of your Projects, it shows here.',
};

/** The same-origin path a record opens, or undefined. */
function targetPath(notification: Notification) {
  const target = readNotificationEnvelope(notification)?.target;
  return target?.kind === 'path' && target.path.startsWith('/projects/')
    ? target.path
    : undefined;
}

/**
 * What others sent this reader (#4799), from their private feed (#4140's
 * principal audience). Opening one marks it read and goes to the exact place.
 */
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
  // A try that failed takes back nothing that was read, a refusal does.
  const refused =
    feed.isError &&
    feed.error instanceof StationHttpError &&
    [403, 404].includes(feed.error.status);
  const mentions = (base && !refused ? (feed.data ?? []) : [])
    .filter(
      (item) =>
        FOR_YOU_CATEGORIES.has(item.category) &&
        item.status === 'delivered' &&
        !!targetPath(item),
    )
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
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
