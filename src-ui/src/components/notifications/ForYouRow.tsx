import type { Notification } from '@kontourai/station-contracts/notification';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { formatNotificationTime } from '../../utils/notifications';
import { MessageGlyph, PeopleGlyph } from '../icons/Glyph';
import '../needs/row-words.css';
import '../needs/FinishedLine.css';

/** What somebody sent this person. The whole row leads to its place. */
export function ForYouRow({
  item,
  onOpen,
}: {
  item: Notification;
  onOpen: (item: Notification) => void;
}) {
  const unread = !readNotificationEnvelope(item)?.readAt;
  return (
    <li className="finished-row">
      <button
        type="button"
        className="finished-row__open"
        onClick={() => onOpen(item)}
      >
        <span
          className="finished-row__mark"
          data-unread={unread || undefined}
          aria-hidden="true"
        >
          {!unread &&
            (item.category === 'member-joined' ? (
              <PeopleGlyph />
            ) : (
              <MessageGlyph />
            ))}
        </span>
        <span className="need-row__text">
          <span className="need-row__title">
            {unread && <span className="sr-only">New:</span>} {item.title}
          </span>
          {item.body && <span className="need-row__detail">{item.body}</span>}
        </span>
        <time className="need-row__time" dateTime={item.createdAt}>
          {formatNotificationTime(item.createdAt)}
        </time>
      </button>
    </li>
  );
}
