import type { Notification } from '@kontourai/station-contracts/notification';
import {
  StationHttpError,
  useMarkPersonNotificationReadMutation,
  usePersonNotificationsQuery,
} from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import type { ReactNode } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { navigationStore } from '../../contexts/navigation-store';
import { CLIENT_DOCUMENT_SESSION_ID } from '../../hooks/clientDocumentSession';
import { roomShortTime } from '../room/groupRows';
import { ErrorState, readFailureRetryable } from '../state';
import './PersonMentionsSection.css';

/** The records this list shows, by their category: a room mention (#4799), or somebody who joined. */
const FOR_YOU_CATEGORIES: ReadonlySet<string> = new Set([
  'room-mention',
  'member-joined',
]);

/** Somebody joined with an invitation; every other record here is a mention. */
export const isMemberJoined = (item: Notification) =>
  item.category === 'member-joined';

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
  // A try that failed takes back nothing that was read, a refusal does.
  const refused =
    feed.isError &&
    feed.error instanceof StationHttpError &&
    [403, 404].includes(feed.error.status);
  const mentions = (base && !refused ? (feed.data ?? []) : []).filter(
    (item) =>
      FOR_YOU_CATEGORIES.has(item.category) &&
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

/**
 * "For you" (#4799): the reader's own mentions, from their private feed
 * (#4140's principal audience). Opening one marks it read and goes to the
 * exact message. Nothing renders until there is something to show; a failed
 * read says so with a retry, so it is never mistaken for "no mentions".
 */
export function PersonMentionsSection({
  empty,
  loading,
}: {
  /**
   * The page's "nothing here" state, shown only once the feed has answered
   * with no mentions, so it never stands beside an unread one.
   */
  empty?: ReactNode;
  /** Shown while the feed has not answered yet, in place of `empty`. */
  loading?: ReactNode;
} = {}) {
  const { available, feed, mentions, open } = usePersonMentions();
  if (!available) return null;
  if (feed.isError)
    return (
      <section className="person-mentions" aria-labelledby="person-mentions">
        <h2 id="person-mentions" className="person-mentions__title">
          For you
        </h2>
        <ErrorState
          variant="compact"
          title="Couldn't load what is for you"
          onRetry={
            readFailureRetryable(feed.error)
              ? () => void feed.refetch()
              : undefined
          }
          retrying={feed.isFetching}
        />
      </section>
    );
  if (!mentions.length)
    return feed.isSuccess ? (empty ?? null) : (loading ?? null);
  return (
    <section className="person-mentions" aria-labelledby="person-mentions">
      <h2 id="person-mentions" className="person-mentions__title">
        For you
      </h2>
      <ul className="person-mentions__list">
        {mentions.map((item) => {
          const unread = !readNotificationEnvelope(item)?.readAt;
          return (
            <li key={item.id}>
              <button
                type="button"
                className={`person-mentions__row${unread ? ' person-mentions__row--unread' : ''}`}
                onClick={() => open(item)}
              >
                <span className="person-mentions__mark" aria-hidden="true" />
                <span className="person-mentions__text">
                  <span className="person-mentions__headline">
                    {item.title}
                    {unread && <span className="sr-only">, unread</span>}
                  </span>
                  {item.body && (
                    <span className="person-mentions__excerpt">
                      {item.body}
                    </span>
                  )}
                </span>
                <time
                  className="person-mentions__time"
                  dateTime={item.createdAt}
                >
                  {roomShortTime(item.createdAt)}
                </time>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
