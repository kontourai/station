import { isNeedsYouAttentionItem } from '@kontourai/station-contracts/attention';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { type RefObject, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useAttentionInbox } from '../../hooks/useAttentionInbox';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import { isPlainLeftClick } from '../../utils/attentionOpen';
import { AttentionCard } from '../attention/AttentionCard';
import { UnavailableAttentionSources } from '../attention/AttentionSection';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  readFailureRetryable,
  SkeletonList,
} from '../state';
import { failedTurnPairs } from './failed-turn-pairs';
import { InboxDeliveryFlag } from './InboxDeliveryFlag';
import { InboxUpdateRows } from './InboxUpdateRows';
import { inboxUpdates, useInboxUpdateCompletion } from './inbox-updates';
import { useInboxContext } from './inboxContext';
import {
  isDeferredNotification,
  snoozeMenuItems,
  useInboxSnooze,
} from './snooze';
import './NotificationHistory.css';

const NEEDS_YOU_LIMIT = 3;
const UPDATES_LIMIT = 5;

interface NotificationHistoryProps {
  isOpen: boolean;
  onClose: () => void;
  onViewAll: () => void;
}

export function NotificationHistory({
  isOpen,
  onClose,
  onViewAll,
}: NotificationHistoryProps) {
  const dropdownRef = useRef<HTMLDivElement>(null);
  const inbox = useAttentionInbox();
  const contextFor = useInboxContext();
  const snooze = useInboxSnooze();
  const completion = useInboxUpdateCompletion(inbox);
  const sheet = useIsMobile();

  useClickOutside(isOpen && !sheet, dropdownRef, onClose);
  useMenuFocus(isOpen && !sheet, onClose, dropdownRef);
  if (!isOpen) return null;

  const holdFocus = () => dropdownRef.current?.focus({ preventScroll: true });
  const needsYou = inbox.items
    .filter(isNeedsYouAttentionItem)
    .slice(0, NEEDS_YOU_LIMIT);
  const paired = new Set(
    [...failedTurnPairs(inbox.items, inbox.notifications).values()].flat(),
  );
  const notifications = inbox.notifications.filter(
    (item) => !snooze.enabled || !isDeferredNotification(item),
  );
  const updates = inboxUpdates(inbox.items, notifications, paired).slice(
    0,
    UPDATES_LIMIT,
  );
  const openLink = (
    <a
      href={INBOX_PATH}
      className="notification-history__link"
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        onViewAll();
        onClose();
      }}
    >
      Open inbox
    </a>
  );
  const error = inbox.attentionQuery.error ?? inbox.notificationsQuery.error;
  const loading =
    inbox.attentionQuery.isLoading || inbox.notificationsQuery.isLoading;
  const authority = inbox.authority;
  const current = authority?.isCurrent();
  const title = inbox.needsYouCount
    ? `Needs you · ${inbox.needsYouCount}`
    : 'Inbox';
  const content = (
    <>
      <header className="notification-history__header">
        <h2
          id="notification-history-title"
          className="notification-history__title"
        >
          {title}
        </h2>
        <div className="notification-history__header-actions">
          {openLink}
          <ResponsiveDialogCloseButton label="Close inbox" onClick={onClose} />
        </div>
      </header>
      <div className="notification-history__content">
        {loading ? (
          <div className="notification-history__content--state">
            <SkeletonList count={3} label="Loading inbox" />
          </div>
        ) : (
          <>
            {(!current || error) && (
              <div className="notification-history__content--state">
                <ErrorState
                  variant="compact"
                  title="Couldn't load the inbox"
                  description={
                    current
                      ? describeReadFailure(error)
                      : 'Connect to this Station to see its inbox.'
                  }
                  onRetry={
                    current && readFailureRetryable(error)
                      ? () => void inbox.retry()
                      : undefined
                  }
                />
              </div>
            )}
            <UnavailableAttentionSources sources={inbox.unavailableSources} />
            {needsYou.map((item) => (
              <AttentionCard
                key={JSON.stringify([inbox.authority?.authorityKey, item.id])}
                item={item}
                context={contextFor.forAttention(item)}
                onOpen={onClose}
                menuItems={
                  snooze.enabled
                    ? snoozeMenuItems(
                        (until) => snooze.attention(item, until),
                        snooze.pending,
                      )
                    : []
                }
              />
            ))}
            {inbox.needsYouCount > needsYou.length && (
              <p className="notification-history__more">
                Showing {needsYou.length} of {inbox.needsYouCount} · {openLink}
              </p>
            )}
            {updates.length > 0 && (
              <>
                <div className="notification-history__updates-heading">
                  <h3>Updates</h3>
                  {updates.some(completion.eligible) && (
                    <button
                      className="notification-history__link"
                      type="button"
                      onClick={() => {
                        holdFocus();
                        completion.offer(updates, true);
                      }}
                    >
                      Mark updates done
                    </button>
                  )}
                </div>
                <InboxUpdateRows
                  rows={updates}
                  inbox={inbox}
                  completion={completion}
                  inlineUndo
                  onOpen={onClose}
                  onManagementStart={holdFocus}
                  deliveryFlag={
                    authority
                      ? (item) => (
                          <InboxDeliveryFlag
                            notification={item}
                            authority={authority}
                          />
                        )
                      : undefined
                  }
                />
              </>
            )}
            {current &&
              !error &&
              !inbox.unavailableSources.length &&
              !needsYou.length &&
              !updates.length && (
                <div className="notification-history__content--state">
                  <Empty
                    variant="compact"
                    label="Nothing needs you"
                    description="Approvals, questions, and finished or failed work land here."
                  />
                </div>
              )}
          </>
        )}
      </div>
    </>
  );

  if (sheet) {
    return (
      <ResponsiveDialogSurface
        onClose={onClose}
        ariaLabelledBy="notification-history-title"
        layer="dialog"
        overlayClassName="notification-history-overlay responsive-sheet"
        panelClassName="notification-history notification-history--sheet notification-history--with-handle"
      >
        <div
          className="notification-history__sheet-content"
          ref={dropdownRef}
          tabIndex={-1}
        >
          {content}
        </div>
      </ResponsiveDialogSurface>
    );
  }
  return createPortal(
    <div ref={dropdownRef} className="notification-history" tabIndex={-1}>
      {content}
    </div>,
    document.body,
  );
}

function useClickOutside(
  isOpen: boolean,
  dropdownRef: RefObject<HTMLDivElement | null>,
  onClose: () => void,
) {
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      )
        onClose();
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen, onClose, dropdownRef]);
}
