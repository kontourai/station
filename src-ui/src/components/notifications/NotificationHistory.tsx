import {
  type AttentionItem,
  isNeedsYouAttentionItem,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { type RefObject, useEffect, useRef } from 'react';
import {
  type AttentionInboxController,
  useAttentionInbox,
} from '../../hooks/useAttentionInbox';
import { useIsMobile } from '../../hooks/useIsMobile';
import { isPendingPairingRequest } from '../../utils/attention';
import { isPlainLeftClick } from '../../utils/attentionOpen';
import { AnchoredMenu } from '../AnchoredMenu';
import { AttentionCard } from '../attention/AttentionCard';
import { UnavailableAttentionSources } from '../attention/AttentionSection';
import { exactDecisionReceipt } from '../attention/RequestInspectionDialog';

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
import { InboxUpdateRows } from './InboxUpdateRows';
import {
  INBOX_EMPTY_DESCRIPTION,
  inboxUpdates,
  useInboxUpdateCompletion,
} from './inbox-updates';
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
  /** The bell: focus returns to it, and a press on it is its own toggle. */
  anchorRef?: RefObject<HTMLElement | null>;
}

export default function NotificationHistory({
  isOpen,
  onClose,
  onViewAll,
  anchorRef,
}: NotificationHistoryProps) {
  const inbox = useAttentionInbox();
  if (!isOpen) return null;
  return (
    <NotificationHistoryPanel
      key={JSON.stringify([
        inbox.authority?.apiBase,
        inbox.authority?.authorityKey,
      ])}
      inbox={inbox}
      onClose={onClose}
      onViewAll={onViewAll}
      anchorRef={anchorRef}
    />
  );
}

function NotificationHistoryPanel({
  inbox,
  onClose,
  onViewAll,
  anchorRef,
}: Omit<NotificationHistoryProps, 'isOpen'> & {
  inbox: AttentionInboxController;
}) {
  const dropdownRef = useRef<HTMLDivElement>(null);
  const slots = useRef(
    new Map<string, { item: AttentionItem; receipt?: string }>(),
  );
  const contextFor = useInboxContext();
  const snooze = useInboxSnooze();
  const completion = useInboxUpdateCompletion(inbox);
  const sheet = useIsMobile();

  const holdFocus = () => dropdownRef.current?.focus({ preventScroll: true });
  const needsYou = inbox.items.filter(isNeedsYouAttentionItem);
  const pendingPairingCount = inbox.items.filter(
    isPendingPairingRequest,
  ).length;
  const selected = needsYou.slice(0, NEEDS_YOU_LIMIT);
  const current = inbox.authority?.isCurrent();
  const projected = new Map(
    inbox.items.map((item) => [requestInstanceKey(item), item]),
  );
  const reserved = current
    ? [...slots.current].flatMap(([key, previous], index) => {
        const item = projected.get(key);
        if (item && !isNeedsYouAttentionItem(item)) return [];
        const receipt =
          inbox.receiptFor(item ?? previous.item) ??
          (!item ? previous.receipt : undefined);
        return receipt
          ? [{ key, item: item ?? previous.item, receipt, index }]
          : [];
      })
    : [];
  const requestRows = selected
    .map((item) => ({
      key: requestInstanceKey(item),
      item,
      receipt: inbox.receiptFor(item),
    }))
    .filter(({ key }) => !reserved.some((row) => row.key === key));
  for (const row of reserved) requestRows.splice(row.index, 0, row);
  useEffect(() => {
    slots.current = new Map(
      requestRows.map(({ key, item, receipt }) => [key, { item, receipt }]),
    );
  });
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
      className="exact-request__link"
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
  const { error, loading } = inbox;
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
        {loading && !inbox.attentionComplete && !inbox.notificationsComplete ? (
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
            {requestRows.map(({ key, item, receipt }) => (
              <AttentionCard
                key={key}
                item={item}
                pendingPairingCount={pendingPairingCount}
                context={contextFor.forAttention(item)}
                onOpen={onClose}
                confirmedDecision={receipt}
                onDecisionConfirmed={(decision, hadFocus) => {
                  const slot = slots.current.get(key);
                  if (slot)
                    slot.receipt =
                      decision === 'answered'
                        ? 'Answer sent.'
                        : exactDecisionReceipt(decision);
                  if (hadFocus) holdFocus();
                }}
                menuItems={
                  snooze.enabled && !receipt
                    ? snoozeMenuItems(
                        (until) => snooze.attention(item, until),
                        snooze.pending,
                      )
                    : []
                }
              />
            ))}
            {inbox.needsYouCount > selected.length && (
              <p className="notification-history__more">
                Showing {selected.length} of {inbox.needsYouCount} · {openLink}
              </p>
            )}
            {inbox.notificationsLoading && (
              <div className="notification-history__content--state">
                <SkeletonList
                  count={requestRows.length ? 1 : 3}
                  label="Loading inbox"
                />
              </div>
            )}
            {updates.length > 0 && (
              <>
                <div className="notification-history__updates-heading">
                  <h3>Updates</h3>
                  {updates.some(completion.eligible) && (
                    <button
                      className="exact-request__link"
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
                />
              </>
            )}
            {current &&
              inbox.attentionComplete &&
              inbox.notificationsComplete &&
              !error &&
              !inbox.unavailableSources.length &&
              !requestRows.length &&
              !updates.length && (
                <div className="notification-history__content--state">
                  <Empty
                    variant="compact"
                    label="Nothing needs you"
                    description={INBOX_EMPTY_DESCRIPTION}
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
  // Positioned by its stylesheet, under the toolbar at the window's edge. A
  // named group, not a dialog: it is a non-modal popover over the page.
  return (
    <AnchoredMenu
      role="group"
      aria-labelledby="notification-history-title"
      className="notification-history"
      panelRef={dropdownRef}
      anchorRef={anchorRef}
      layer="--layer-dialog"
      onClose={onClose}
      retainFocus={isDialogTarget}
    >
      {content}
    </AnchoredMenu>
  );
}

/** A dialog the tray opened (a row's details) sits outside it and keeps it open. */
function isDialogTarget(target: Node): boolean {
  return (
    target instanceof Element &&
    target.closest('.responsive-surface-overlay') !== null
  );
}
