import { isPendingAttentionItem } from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { Notification } from '@kontourai/station-contracts/notification';
import type { AttentionItem } from '@kontourai/station-sdk';
import { useEffect, useRef, useState } from 'react';
import { AttentionDecisionReceipt } from '../components/attention/AttentionCard';
import { Button } from '../components/Button';
import { IconButton } from '../components/IconButton';
import { SettingsGlyph } from '../components/icons/Glyph';
import { failedTurnPairs } from '../components/notifications/failed-turn-pairs';
import { inboxNotices } from '../components/notifications/inbox-requests';
import { useInboxUpdateCompletion } from '../components/notifications/inbox-updates';
import {
  attentionKindMark,
  InboxMarkTile,
  notificationMark,
} from '../components/notifications/inboxPresentation';
import {
  formatSnoozeUntil,
  isDeferredNotification,
  useInboxSnooze,
} from '../components/notifications/snooze';
import { reviewAppMessage } from '../components/notifications/ToastActivity';
import { PageSection } from '../components/PageSection';
import { PageFrameActions } from '../components/page-frame';
import { ErrorState } from '../components/state';
import { useNavigation } from '../contexts/NavigationContext';
import { toastStore, useNotificationHistory } from '../contexts/ToastContext';
import { useAttentionInbox } from '../hooks/useAttentionInbox';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../lib/startup-presentation';
import { isPendingPairingRequest } from '../utils/attention';
import {
  attentionKindLabel,
  notificationCategoryLabel,
} from '../utils/notificationLabels';
import { LazyWorkMap } from '../views/work-follow-up/LazyWorkMap';
import { NotificationInbox } from './NotificationInbox';
import '../views/page-layout.css';
import './NotificationsPage.css';

export function NotificationsPage() {
  const { navigate } = useNavigation();
  const inbox = useAttentionInbox();
  const flags = useSurfaceVisibilityFlags();
  const workMap = flags.has('work-follow-up');
  const current = inbox.authority?.isCurrent();
  const snooze = useInboxSnooze();
  const completion = useInboxUpdateCompletion(inbox);
  const [params, setParams] = useState(
    () => new URLSearchParams(window.location.search),
  );
  useEffect(() => {
    // The entry navigated to carries its own exact request link.
    const sync = () => setParams(new URLSearchParams(window.location.search));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const openSettings = () => navigate('/settings', { view: 'notifications' });
  const approval = params.has('station')
    ? undefined
    : (params.get('approval') ?? undefined);
  const pairing = params.has('station')
    ? undefined
    : (params.get('pairing') ?? undefined);
  const toolRequest = params.has('station')
    ? undefined
    : (params.get('toolRequest') ?? undefined);
  const linkKey = approval
    ? `approval:${approval}`
    : pairing
      ? `device-pairing:${pairing}`
      : toolRequest
        ? `tool-request:${toolRequest}`
        : undefined;
  const linkedRequest = linkKey
    ? inbox.items.find(
        (item) =>
          (item.kind === 'approval' &&
            approval === item.source.notificationId) ||
          (item.kind === 'device-pairing' &&
            pairing === item.source.requestId) ||
          (item.kind === 'tool-request' &&
            toolRequest === item.source.requestId),
      )
    : undefined;
  const focused =
    linkedRequest && isPendingAttentionItem(linkedRequest)
      ? linkedRequest
      : undefined;
  const focusedSnoozed =
    snooze.enabled && linkedRequest?.snoozedUntil ? linkedRequest : undefined;
  const missingTarget =
    !!current && !!linkKey && inbox.attentionComplete && !linkedRequest;
  const pairs = failedTurnPairs(inbox.items, inbox.notifications);
  const paired = new Set([...pairs.values()].flat());
  const notifications = inbox.notifications.filter(
    (item) => !paired.has(item.id),
  );
  const listedItems = inbox.items.filter(
    (item) =>
      isPendingAttentionItem(item) || (snooze.enabled && item.snoozedUntil),
  );
  const snoozedItems = listedItems.filter((item) => item.snoozedUntil);
  const snoozedNotifications = snooze.enabled
    ? notifications.filter(isDeferredNotification)
    : [];

  if (!current) {
    return (
      <div className="notifications-page">
        <PageFrameActions>
          <IconButton aria-label="Notification settings" onClick={openSettings}>
            <SettingsGlyph />
          </IconButton>
        </PageFrameActions>
        <ErrorState
          title="Couldn't load the inbox"
          description="Connect to this Station to see its inbox."
        />
      </div>
    );
  }

  return (
    <div className="notifications-page">
      {workMap && <LazyWorkMap />}
      <NotificationInbox
        key={JSON.stringify([
          inbox.authority?.apiBase,
          inbox.authority?.authorityKey,
          linkKey,
        ])}
        inbox={inbox}
        completion={completion}
        attention={listedItems.filter(isPendingAttentionItem)}
        // Requests come from attention: a stored copy of one is never listed.
        activity={inboxNotices(notifications).filter(
          (item) => !snooze.enabled || !isDeferredNotification(item),
        )}
        onOpenSettings={openSettings}
        linked={
          focused
            ? `attention:${requestInstanceKey(focused)}`
            : linkKey
              ? null
              : undefined
        }
        missing={
          missingTarget
            ? approval
              ? 'That approval request is no longer available.'
              : pairing
                ? 'That pairing request is no longer available.'
                : 'That tool request is no longer available.'
            : undefined
        }
        pendingPairingCount={inbox.items.filter(isPendingPairingRequest).length}
      />
      {snoozedItems.length + snoozedNotifications.length > 0 && (
        <SnoozedSection
          items={snoozedItems}
          notifications={snoozedNotifications}
          focusedInstanceKey={
            focusedSnoozed && requestInstanceKey(focusedSnoozed)
          }
          receiptFor={inbox.receiptFor}
          onUnsnooze={(item) => snooze.unsnooze(item)}
          isUnsnoozing={snooze.unsnoozePending}
          unsnoozingInstanceKey={snooze.unsnoozingInstanceKey}
        />
      )}
      <RecentAppMessages />
    </div>
  );
}

function SnoozedSection({
  items,
  notifications,
  focusedInstanceKey,
  receiptFor,
  onUnsnooze,
  isUnsnoozing,
  unsnoozingInstanceKey,
}: {
  items: AttentionItem[];
  notifications: Notification[];
  focusedInstanceKey?: string;
  receiptFor: (item: AttentionItem) => string | undefined;
  onUnsnooze: (item: AttentionItem) => void;
  isUnsnoozing: boolean;
  unsnoozingInstanceKey?: string;
}) {
  const focusedRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!focusedInstanceKey) return;
    const focusRow = () => focusedRow.current?.focus();
    if (initialStartupIsActive()) return afterInitialStartup(focusRow);
    focusRow();
  }, [focusedInstanceKey]);
  return (
    <PageSection
      region
      title={`Snoozed · ${items.length + notifications.length}`}
    >
      <ul className="notifications-page__snoozed">
        {items.map((item) => {
          const key = requestInstanceKey(item);
          const receipt = receiptFor(item);
          return (
            <li
              key={key}
              ref={key === focusedInstanceKey ? focusedRow : undefined}
              className="notifications-page__snoozed-row"
              tabIndex={key === focusedInstanceKey ? -1 : undefined}
            >
              <InboxMarkTile mark={attentionKindMark(item.kind)} />
              <div className="notifications-page__snoozed-text">
                <span className="notifications-page__snoozed-title">
                  {item.title}
                </span>
                <span className="notifications-page__snoozed-when">
                  {attentionKindLabel(item.kind)} · back{' '}
                  {formatSnoozeUntil(item.snoozedUntil ?? '')}
                </span>
              </div>
              {receipt ? (
                <AttentionDecisionReceipt item={item} label={receipt} />
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onUnsnooze(item)}
                  pending={key === unsnoozingInstanceKey}
                  disabled={isUnsnoozing}
                  pendingLabel="Waking…"
                >
                  Wake now
                </Button>
              )}
            </li>
          );
        })}
        {notifications.map((notification) => (
          <li key={notification.id} className="notifications-page__snoozed-row">
            <InboxMarkTile mark={notificationMark(notification)} />
            <div className="notifications-page__snoozed-text">
              <span className="notifications-page__snoozed-title">
                {notification.title}
              </span>
              <span className="notifications-page__snoozed-when">
                {notificationCategoryLabel(notification.category)} · back{' '}
                {formatSnoozeUntil(notification.scheduledAt ?? '')}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </PageSection>
  );
}

function RecentAppMessages() {
  const history = useNotificationHistory();
  const messages = history.filter(
    (item) => (item.dismissed || !item.undo) && item.type !== 'tool-approval',
  );
  if (!messages.length) return null;
  return (
    <section
      className="notifications-page__app-messages"
      aria-label="Recent app messages"
    >
      <div className="notifications-page__section-heading">
        <h2 className="notifications-page__section-title">
          Recent app messages
        </h2>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => toastStore.clearRecentMessages(true)}
        >
          Clear recent messages
        </Button>
      </div>
      <p className="notifications-page__section-note">
        Recent messages for this Station, including dismissed messages. Safe
        summaries are kept for up to seven days; actions are never saved.
      </p>
      <ol>
        {messages.map((item) => (
          <li key={item.id}>
            <div className="notifications-page__app-message-meta">
              <span
                className={`notifications-page__app-message-tone is-${item.type ?? 'info'}`}
              >
                {item.type === 'error'
                  ? 'Error'
                  : item.type === 'warning'
                    ? 'Warning'
                    : item.type === 'success'
                      ? 'Success'
                      : 'Message'}
              </span>
              <time dateTime={new Date(item.timestamp).toISOString()}>
                {new Date(item.timestamp).toLocaleTimeString([], {
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </time>
            </div>
            <p>
              {item.message}
              {(item.occurrences ?? 1) > 1 && ` ×${item.occurrences}`}
            </p>
            {item.conversationTitle && <span>{item.conversationTitle}</span>}
            {!item.dismissed && item.presentation === 'quiet' && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => reviewAppMessage(item.id)}
              >
                Review
              </Button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
