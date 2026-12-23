import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { Notification } from '@kontourai/station-contracts/notification';
import type { AttentionItem } from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AttentionDecisionReceipt } from '../../components/attention/AttentionCard';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InboxUpdateRows } from '../../components/notifications/InboxUpdateRows';
import type {
  InboxUpdate,
  useInboxUpdateCompletion,
} from '../../components/notifications/inbox-updates';
import { usePersonMentions } from '../../components/notifications/PersonMentionsSection';
import {
  formatSnoozeUntil,
  type useInboxSnooze,
} from '../../components/notifications/snooze';
import { reviewAppMessage } from '../../components/notifications/ToastActivity';
import { ErrorState, readFailureRetryable } from '../../components/state';
import {
  toastStore,
  useNotificationHistory,
} from '../../contexts/ToastContext';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../../lib/startup-presentation';
import {
  attentionKindLabel,
  notificationCategoryLabel,
} from '../../utils/notificationLabels';
import { formatNotificationTime } from '../../utils/notifications';

/** A list kept to one line until somebody asks for it. */
export function Folded({
  label,
  startOpen = false,
  children,
}: {
  label: string;
  startOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  return (
    <div className="inbox-page__folded">
      <DisclosureToggle expanded={open} onToggle={() => setOpen(!open)}>
        {label}
      </DisclosureToggle>
      {open && children}
    </div>
  );
}

function ExtraRow({
  title,
  detail,
  children,
}: {
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <>
      <span className="finished-row__mark" aria-hidden="true" />
      <span className="need-row__text">
        <span className="need-row__title">{title}</span>
        <span className="need-row__detail">{detail}</span>
      </span>
      {children}
    </>
  );
}

export function SnoozedEntries({
  items,
  notifications,
  linked,
  receiptFor,
  snooze,
}: {
  items: readonly AttentionItem[];
  notifications: readonly Notification[];
  /** The request an exact link names, when it is one of these. */
  linked?: string;
  receiptFor: (item: AttentionItem) => string | undefined;
  snooze: ReturnType<typeof useInboxSnooze>;
}) {
  const linkedRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!linked) return;
    const focusRow = () => linkedRow.current?.focus();
    if (initialStartupIsActive()) return afterInitialStartup(focusRow);
    focusRow();
  }, [linked]);
  const count = items.length + notifications.length;
  if (count === 0) return null;
  return (
    <Folded
      // A link that arrives later still opens the list it points into.
      key={linked ?? 'snoozed'}
      label={`${count} snoozed`}
      startOpen={linked !== undefined}
    >
      <ul className="inbox-page__card">
        {items.map((item) => {
          const key = requestInstanceKey(item);
          const receipt = receiptFor(item);
          return (
            <li
              key={key}
              ref={key === linked ? linkedRow : undefined}
              className="inbox-page__extra"
              tabIndex={key === linked ? -1 : undefined}
            >
              <ExtraRow
                title={item.title}
                detail={`${attentionKindLabel(item.kind)} · back ${formatSnoozeUntil(item.snoozedUntil ?? '')}`}
              >
                {receipt ? (
                  <AttentionDecisionReceipt item={item} label={receipt} />
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    pending={key === snooze.unsnoozingInstanceKey}
                    pendingLabel="Waking…"
                    disabled={snooze.unsnoozePending}
                    onClick={() => snooze.unsnooze(item)}
                  >
                    Wake now
                  </Button>
                )}
              </ExtraRow>
            </li>
          );
        })}
        {notifications.map((item) => (
          <li key={item.id} className="inbox-page__extra">
            <ExtraRow
              title={item.title}
              detail={`${notificationCategoryLabel(item.category)} · back ${formatSnoozeUntil(item.scheduledAt ?? '')}`}
            />
          </li>
        ))}
      </ul>
    </Folded>
  );
}

/** What failed before failures counted: one line, and one press to clear it. */
export function EarlierFailures({
  rows,
  inbox,
  completion,
}: {
  rows: readonly InboxUpdate[];
  inbox: AttentionInboxController;
  completion: ReturnType<typeof useInboxUpdateCompletion>;
}) {
  if (rows.length === 0) return null;
  return (
    <Folded label={`${rows.length} earlier, not counted`}>
      <div className="inbox-page__card inbox-page__card--updates">
        <InboxUpdateRows rows={rows} inbox={inbox} completion={completion} />
      </div>
      <Button
        variant="ghost"
        tone="link"
        size="sm"
        onClick={() => completion.offer(rows, true)}
      >
        Mark all done
      </Button>
    </Folded>
  );
}

/** Nothing at all until somebody else has mentioned the reader. */
export function Mentions() {
  const { available, feed, mentions, open } = usePersonMentions();
  if (!available || (!feed.isError && mentions.length === 0)) return null;
  return (
    <section className="inbox-page__section" aria-labelledby="inbox-mentions">
      <header className="inbox-page__heading">
        <h2 id="inbox-mentions">
          Mentions{mentions.length > 0 && <span> {mentions.length}</span>}
        </h2>
      </header>
      {feed.isError ? (
        <ErrorState
          variant="compact"
          title="Couldn't load mentions"
          retrying={feed.isFetching}
          onRetry={
            readFailureRetryable(feed.error)
              ? () => void feed.refetch()
              : undefined
          }
        />
      ) : (
        <ul className="inbox-page__card">
          {mentions.map((item) => {
            const unread = !readNotificationEnvelope(item)?.readAt;
            return (
              <li key={item.id} className="finished-row">
                <button
                  type="button"
                  className="finished-row__open"
                  onClick={() => open(item)}
                >
                  <span
                    className="finished-row__mark"
                    data-unread={unread || undefined}
                    aria-hidden="true"
                  />
                  <span className="need-row__text">
                    <span className="need-row__title">
                      {unread && <span className="sr-only">New: </span>}
                      {item.title}
                    </span>
                    {item.body && (
                      <span className="need-row__detail">{item.body}</span>
                    )}
                  </span>
                  <time className="need-row__time" dateTime={item.createdAt}>
                    {formatNotificationTime(item.createdAt)}
                  </time>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The short messages Station showed, for someone who missed one. */
export function AppMessages() {
  const messages = useNotificationHistory().filter(
    (item) => (item.dismissed || !item.undo) && item.type !== 'tool-approval',
  );
  if (messages.length === 0) return null;
  return (
    <Folded label={`Recent app messages · ${messages.length}`}>
      <ul className="inbox-page__card" aria-label="Recent app messages">
        {messages.map((item) => {
          const repeats = item.occurrences ?? 1;
          return (
            <li key={item.id} className="inbox-page__extra">
              <ExtraRow
                title={`${item.message}${repeats > 1 ? ` ×${repeats}` : ''}`}
                detail={[
                  item.type === 'error'
                    ? 'Error'
                    : item.type === 'warning'
                      ? 'Warning'
                      : undefined,
                  item.conversationTitle,
                  formatNotificationTime(
                    new Date(item.timestamp).toISOString(),
                  ),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              >
                {!item.dismissed && item.presentation === 'quiet' && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => reviewAppMessage(item.id)}
                  >
                    Review
                  </Button>
                )}
              </ExtraRow>
            </li>
          );
        })}
      </ul>
      <Button
        variant="ghost"
        tone="link"
        size="sm"
        onClick={() => toastStore.clearRecentMessages(true)}
      >
        Clear messages
      </Button>
    </Folded>
  );
}
