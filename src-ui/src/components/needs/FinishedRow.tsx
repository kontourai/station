import type { Notification } from '@kontourai/station-contracts/notification';
import { type ReactNode, useState } from 'react';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import { isPlainLeftClick } from '../../utils/attentionOpen';
import {
  formatNotificationTime,
  notificationSessionTitle,
} from '../../utils/notifications';
import { CheckGlyph, PauseGlyph } from '../icons/Glyph';
import { DecisionError } from '../notifications/DecisionError';
import type { InboxContextPart } from '../notifications/inboxContext';
import { RowMenu, type RowMenuItem } from '../notifications/RowMenu';
import { useNotificationOpen } from '../notifications/useNotificationOpen';
import { finishedAt, finishedResult } from './finished-result';
import { ListRow } from './ListRow';
import './needs.css';
import './FinishedRow.css';

/** The words of a finished row, the same wherever one is listed. */
export function FinishedLine({
  mark,
  title,
  detail,
  at,
  unread,
  stopped = false,
}: {
  /** In place of the dot or the ✓, where everything listed is new. */
  mark?: ReactNode;
  title: string;
  detail?: string;
  /** When the work finished. */
  at: string;
  unread: boolean;
  /** Ended before it was done. */
  stopped?: boolean;
}) {
  return (
    <>
      {mark ?? (
        <span
          className="finished-row__mark"
          data-unread={unread || undefined}
          aria-hidden="true"
        >
          {!unread && (stopped ? <PauseGlyph /> : <CheckGlyph />)}
        </span>
      )}
      <span className="need-row__text">
        <span className="need-row__title">
          {unread && <span className="sr-only">New: </span>}
          {title}
        </span>
        {detail && <span className="need-row__detail">{detail}</span>}
      </span>
      <time className="need-row__time" dateTime={at}>
        {formatNotificationTime(at)}
      </time>
    </>
  );
}

/**
 * One piece of finished work on one line: what it was, where it belongs and
 * what came of it. The whole row opens it. Its menu is the "..." that appears
 * on hover and focus, and the same menu on a right-click, a hold or the
 * menu key.
 */
export function FinishedRow({
  notification,
  authority,
  context,
  unread,
  menuItems = [],
  onOpen,
  selected,
  onSelect,
  children,
}: {
  notification: Notification;
  authority: NonNullable<AttentionInboxController['authority']>;
  context: readonly InboxContextPart[];
  unread: boolean;
  menuItems?: readonly RowMenuItem[];
  onOpen?: () => void;
  /** Set where the page shows an entry beside the list. */
  selected?: boolean;
  /** Shows the entry beside the list instead of opening it. */
  onSelect?: () => void;
  /** A notice about this row, such as a message whose delivery is unknown. */
  children?: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const gesture = useContextMenuGesture({
    enabled: menuItems.length > 0,
    onOpen: () => {
      setMenuOpen(true);
      return true;
    },
  });
  const { href, open, error } = useNotificationOpen(
    notification,
    authority,
    onOpen,
  );
  const title = notificationSessionTitle(notification) ?? notification.title;
  const where = context
    .filter(
      (part) =>
        part.kind === 'project' || (part.kind === 'station' && part.remote),
    )
    .map((part) => part.value);
  const detail = [
    notification.source === 'scheduler' ? 'Automation' : undefined,
    ...where,
    finishedResult(notification),
  ]
    .filter(Boolean)
    .join(' · ');
  const content = (
    <FinishedLine
      title={title}
      detail={detail}
      at={finishedAt(notification)}
      unread={unread}
      stopped={notification.category === 'turn-stopped'}
    />
  );
  const act = onSelect ?? open;
  return (
    <ListRow
      className="finished-row"
      selected={selected}
      menuItems={menuItems}
      onSnoozeMenu={() => setMenuOpen(true)}
      gesture={gesture}
    >
      {href && !onSelect ? (
        <a
          className="finished-row__open"
          href={href}
          onClick={(event) => {
            if (!isPlainLeftClick(event)) return;
            event.preventDefault();
            open?.();
          }}
        >
          {content}
        </a>
      ) : act ? (
        <button
          type="button"
          className="finished-row__open"
          aria-current={selected || undefined}
          onClick={act}
        >
          {content}
        </button>
      ) : (
        <div className="finished-row__open">{content}</div>
      )}
      {menuItems.length > 0 && (
        <span className="finished-row__menu">
          <RowMenu
            items={menuItems}
            label={`Actions for ${title}`}
            open={menuOpen}
            onOpenRequest={setMenuOpen}
          />
        </span>
      )}
      {children}
      {error ? <DecisionError error={error} /> : null}
    </ListRow>
  );
}
