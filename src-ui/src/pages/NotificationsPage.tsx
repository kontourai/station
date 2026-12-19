import type { Notification } from '@kontourai/station-contracts/notification';
import {
  type AttentionItem,
  acknowledgeAttentionItem,
  dismissNotification,
  useQueryClient,
} from '@kontourai/station-sdk';
import { useMutation } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AttentionSection } from '../components/attention/AttentionSection';
import {
  attentionDoneKey,
  offerAttentionMarkedDone,
} from '../components/attention/markAttentionDone';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { NotificationSection } from '../components/notifications/NotificationSection';
import { PersonMentionsSection } from '../components/notifications/PersonMentionsSection';
import { reviewAppMessage } from '../components/notifications/ToastActivity';
import { PageSection } from '../components/PageSection';
import { PageFrameActions } from '../components/page-frame';
import {
  describeReadFailureDetail,
  Empty,
  ErrorState,
  readFailureRetryable,
  SkeletonList,
} from '../components/state';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import { useNavigation } from '../contexts/NavigationContext';
import { toastStore, useNotificationHistory } from '../contexts/ToastContext';
import { useAttentionInbox } from '../hooks/useAttentionInbox';
import { useAttentionPendingTotal } from '../hooks/useAttentionPendingTotal';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import {
  countPendingAttention,
  isAcknowledgeableAttentionItem,
  pendingAttentionItems,
} from '../utils/attention';
import { errorText } from '../utils/errorText';
import {
  attentionKindLabel,
  notificationCategoryLabel,
} from '../utils/notificationLabels';
import { StationUiError } from '../utils/StationUiError';
import { LazyWorkMap } from '../views/work-follow-up/LazyWorkMap';
import '../views/page-layout.css';
import './NotificationsPage.css';
import { Button } from '../components/Button';
import { SearchGlyph } from '../components/icons/Glyph';
import { failedTurnPairs } from '../components/notifications/failed-turn-pairs';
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
import {
  offerUndoableAction,
  usePendingUndoKeys,
} from '../components/undo/undoable-actions';
import { NotificationInbox } from './NotificationInbox';
import {
  EMPTY_NOTIFICATION_HISTORY_FILTERS,
  filterNotificationHistory,
  hasNotificationHistoryFilters,
  isNotificationHistoryDateRangeValid,
  type NotificationHistoryFilters,
  notificationHistoryCategories,
  readNotificationHistoryFilters,
  writeNotificationHistoryFilters,
} from './notificationHistoryFilters';

/**
 * The bulk acknowledgement keeps its own word: it acts on every eligible
 * attention row at once, behind a confirmation, not on one row.
 */
const BULK_ACKNOWLEDGE_LABEL = 'Dismiss';

const notificationDoneKey = (id: string) => `inbox-notification:${id}`;

/**
 * The URL mirrors the filters for links and Back. WebKit (Tauri on macOS and
 * iOS) rate-limits `history.replaceState` and throws a SecurityError past its
 * budget, so a typed query is written once typing pauses; any other filter
 * change, and leaving the page, writes at once.
 */
const QUERY_URL_WRITE_DELAY_MS = 300;

function sameFiltersBesidesQuery(
  left: NotificationHistoryFilters,
  right: NotificationHistoryFilters,
) {
  return (
    left.from === right.from &&
    left.to === right.to &&
    left.categories.join('\n') === right.categories.join('\n')
  );
}

/** Writes `filters` to the page's own entry; a page already left keeps none. */
function writeFiltersToUrl(
  filters: NotificationHistoryFilters,
  pathname: string,
) {
  if (window.location.pathname !== pathname) return;
  const url = new URL(window.location.href);
  url.search = writeNotificationHistoryFilters(
    url.searchParams,
    filters,
  ).toString();
  if (url.href === window.location.href) return;
  try {
    window.history.replaceState(window.history.state, '', url);
  } catch {
    // Rate-limited. The page keeps its filters; the next write carries them.
  }
}

export function NotificationsPage() {
  const { navigate } = useNavigation();
  const { apiBase } = useApiBase();
  const inbox = useAttentionInbox();
  const flags = useSurfaceVisibilityFlags();
  const authority = useHostRequestAuthorityScope();
  const workMap = flags.has('work-follow-up');
  const split = flags.has('notification-inbox');
  const [showDismissConfirm, setShowDismissConfirm] = useState(false);
  const [filters, setFilters] = useState(() =>
    readNotificationHistoryFilters(new URLSearchParams(window.location.search)),
  );
  const [approvalTarget, setApprovalTarget] = useState(
    () => new URLSearchParams(window.location.search).get('approval') ?? '',
  );
  const [pairingTarget, setPairingTarget] = useState(
    () => new URLSearchParams(window.location.search).get('pairing') ?? '',
  );
  const loadError =
    inbox.attentionQuery.error ?? inbox.notificationsQuery.error;
  const filtered = useMemo(
    () => filterNotificationHistory(inbox.items, inbox.notifications, filters),
    [filters, inbox.items, inbox.notifications],
  );
  // One failed run is one row: the failed-Session item stands for its
  // thread's failed-turn notification whether it is still pending or was
  // already marked done, so the notification never comes back on its own.
  const pairs = useMemo(
    () => failedTurnPairs(inbox.items, inbox.notifications),
    [inbox.items, inbox.notifications],
  );
  const paired = useMemo(() => new Set([...pairs.values()].flat()), [pairs]);
  // A chip is offered only for rows the page lists. A failed run's
  // notification is folded into its Session row, so a chip for it would lead
  // to a filter that matches nothing ("0 of 1").
  const categories = useMemo(
    () =>
      notificationHistoryCategories(
        inbox.items,
        inbox.notifications.filter(
          (notification) => !paired.has(notification.id),
        ),
        filters.categories,
      ),
    [filters.categories, inbox.items, inbox.notifications, paired],
  );
  const filtersActive = hasNotificationHistoryFilters(filters);
  const exactApproval = useMemo(
    () =>
      approvalTarget
        ? (inbox.items.find(
            (item) =>
              item.kind === 'approval' &&
              item.source.notificationId === approvalTarget,
          ) ?? null)
        : null,
    [approvalTarget, inbox.items],
  );
  const exactApprovalNotification = useMemo(
    () =>
      approvalTarget
        ? (inbox.notifications.find(
            (notification) =>
              notification.id === approvalTarget &&
              notification.source === 'approval-inbox' &&
              notification.category === 'approval-request',
          ) ?? null)
        : null,
    [approvalTarget, inbox.notifications],
  );
  const exactPairing = useMemo(
    () =>
      pairingTarget
        ? (inbox.items.find(
            (item) =>
              item.kind === 'device-pairing' &&
              item.source.requestId === pairingTarget,
          ) ?? null)
        : null,
    [pairingTarget, inbox.items],
  );
  // Rows marked done whose write still waits behind its Undo read as gone.
  const markingDone = usePendingUndoKeys();
  const attentionItems = useMemo(() => {
    const pending = pendingAttentionItems(filtered.items);
    const targets = [exactApproval, exactPairing].flatMap((item) =>
      item && !pending.some((pendingItem) => pendingItem.id === item.id)
        ? [item]
        : [],
    );
    return [...targets, ...pending].filter(
      (item) => !markingDone.has(attentionDoneKey(item.id)),
    );
  }, [exactApproval, exactPairing, filtered.items, markingDone]);
  // The heading's count leaves out rows hidden behind a pending Undo, so it
  // never counts a row the list no longer shows. It is the bell badge's number
  // too: both read `useAttentionPendingTotal`.
  const pendingTotal = useAttentionPendingTotal(inbox);
  const dismissibleItems = attentionItems.filter(
    isAcknowledgeableAttentionItem,
  );
  const snooze = useInboxSnooze();
  // Snoozed rows leave their lists until they come back, and are listed
  // together below with the time each returns. Off while the preview is.
  const snoozedItems = useMemo(
    () =>
      snooze.enabled ? filtered.items.filter((item) => item.snoozedUntil) : [],
    [filtered.items, snooze.enabled],
  );
  const deferredNotifications = useMemo(
    () =>
      snooze.enabled
        ? filtered.notifications.filter((notification) =>
            isDeferredNotification(notification),
          )
        : [],
    [filtered.notifications, snooze.enabled],
  );
  const activityTotal = inbox.notifications.filter(
    (notification) =>
      !paired.has(notification.id) &&
      !(snooze.enabled && isDeferredNotification(notification)),
  ).length;
  const activityNotifications = useMemo(() => {
    const current = filtered.notifications.filter(
      (notification) =>
        !deferredNotifications.includes(notification) &&
        !paired.has(notification.id) &&
        !markingDone.has(notificationDoneKey(notification.id)),
    );
    return exactApprovalNotification &&
      !current.some(
        (notification) => notification.id === exactApprovalNotification.id,
      )
      ? [exactApprovalNotification, ...current]
      : current;
  }, [
    deferredNotifications,
    exactApprovalNotification,
    filtered.notifications,
    paired,
    markingDone,
  ]);
  const queryClient = useQueryClient();
  const currentApiBase = useRef(apiBase);
  currentApiBase.current = apiBase;
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['attention'] }),
      queryClient.invalidateQueries({ queryKey: ['notifications'] }),
    ]);
  const markAttentionDone = (item: AttentionItem) => {
    const base = apiBase;
    offerAttentionMarkedDone({
      item,
      pairedIds: pairs.get(item.id) ?? [],
      apiBase: base,
      isCurrent: () => currentApiBase.current === base,
      refresh,
    });
  };
  const markNotificationDone = (id: string) => {
    const base = apiBase;
    offerUndoableAction({
      key: notificationDoneKey(id),
      message: 'Notification dismissed',
      restoredMessage: 'Notification restored',
      failureMessage: "Couldn't dismiss the notification.",
      isCurrent: () => currentApiBase.current === base,
      commit: async () => {
        await dismissNotification(id);
        await refresh();
      },
    });
  };
  const dismissAllAttention = useMutation({
    // `allSettled`, not `all`: these acknowledgements are independent and
    // already persisted server-side one by one, so there is nothing to roll
    // back. Rejecting the batch on the first failure (#890 review) discarded
    // the outcome of every other item — a single failure reported the whole
    // dismissal as failed while most of it had in fact happened. Settle them
    // all, then report only what actually failed, with a count so the user
    // knows the batch was partial rather than lost.
    mutationFn: async () => {
      // #1536 D8 review M1: a standing notice is not one of these. It is
      // still true after the dismissal, the server refuses its
      // acknowledgement, and posting one anyway would report a failure for
      // every batch that contained it.
      const outcomes = await Promise.allSettled(
        dismissibleItems.map((item) =>
          acknowledgeAttentionItem(item.id, apiBase),
        ),
      );
      // A failed run's notification goes with its row, as one row's Mark
      // done takes it too.
      await Promise.allSettled(
        dismissibleItems.flatMap((item) =>
          (pairs.get(item.id) ?? []).map((id) => dismissNotification(id)),
        ),
      );
      const failures = outcomes.filter(
        (outcome) => outcome.status === 'rejected',
      );
      if (failures.length === 0) return;
      throw new StationUiError(
        `${failures.length} of ${outcomes.length} could not be dismissed: ${errorText(failures[0].reason)}`,
      );
    },
    // Settled, not success: a partial batch still dismissed some items, and
    // the rows that did clear must leave the inbox even though the mutation
    // reports failure. The refetch is the source of truth for what remains.
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ['attention'] });
    },
    onSuccess: () => {
      // The confirm is answered; leaving it open re-rendered it against the
      // now-empty queue as "Dismiss 0 items needing attention?" over a page
      // that had already dismissed them — a live confirmation for an action
      // with nothing left to act on. On failure it stays open, carrying the
      // error.
      setShowDismissConfirm(false);
    },
  });

  const latestFilters = useRef(filters);
  const pendingUrlWrite = useRef<{
    filters: NotificationHistoryFilters;
    pathname: string;
    timer: number;
  } | null>(null);
  const cancelUrlWrite = useCallback(() => {
    const pending = pendingUrlWrite.current;
    pendingUrlWrite.current = null;
    if (pending) window.clearTimeout(pending.timer);
    return pending;
  }, []);
  const flushUrlWrite = useCallback(() => {
    const pending = cancelUrlWrite();
    if (pending) writeFiltersToUrl(pending.filters, pending.pathname);
  }, [cancelUrlWrite]);
  const updateFilters = useCallback(
    (next: NotificationHistoryFilters) => {
      const typing = sameFiltersBesidesQuery(next, latestFilters.current);
      latestFilters.current = next;
      setFilters(next);
      cancelUrlWrite();
      const pathname = window.location.pathname;
      if (!typing) {
        writeFiltersToUrl(next, pathname);
        return;
      }
      pendingUrlWrite.current = {
        filters: next,
        pathname,
        timer: window.setTimeout(flushUrlWrite, QUERY_URL_WRITE_DELAY_MS),
      };
    },
    [cancelUrlWrite, flushUrlWrite],
  );
  useEffect(() => flushUrlWrite, [flushUrlWrite]);

  useEffect(() => {
    const syncFromLocation = () => {
      // The entry navigated to carries its own filters.
      cancelUrlWrite();
      const params = new URLSearchParams(window.location.search);
      latestFilters.current = readNotificationHistoryFilters(params);
      setFilters(latestFilters.current);
      setApprovalTarget(params.get('approval') ?? '');
      setPairingTarget(params.get('pairing') ?? '');
    };
    window.addEventListener('popstate', syncFromLocation);
    return () => window.removeEventListener('popstate', syncFromLocation);
  }, [cancelUrlWrite]);

  const pendingPairingCount = inbox.items.filter(
    (item) => item.kind === 'device-pairing' && item.viewerCanDecide,
  ).length;
  const linked = exactApproval ?? exactPairing;
  const canCheckLink =
    !inbox.attentionQuery.isLoading &&
    !inbox.attentionQuery.error &&
    !inbox.unavailableSources.length &&
    (!approvalTarget ||
      (!inbox.notificationsQuery.isLoading && !inbox.notificationsQuery.error));
  const missing =
    canCheckLink &&
    approvalTarget &&
    !exactApproval &&
    !exactApprovalNotification
      ? 'That approval request is no longer available.'
      : canCheckLink && pairingTarget && !exactPairing
        ? 'That pairing request is no longer available.'
        : undefined;
  const filterBar = (
    change: typeof updateFilters,
    mentions: Notification[] = [],
  ) => (
    <NotificationHistoryFilterBar
      filters={filters}
      categories={
        mentions.length
          ? notificationHistoryCategories([], mentions, categories)
          : categories
      }
      onChange={change}
      showSearch={!split}
    />
  );
  const dismiss = (
    <DismissButton
      dismissibleCount={
        loadError ||
        inbox.attentionQuery.isLoading ||
        inbox.notificationsQuery.isLoading
          ? 0
          : dismissibleItems.length
      }
      filtered={filtersActive}
      onDismissAll={() => setShowDismissConfirm(true)}
      isDismissing={dismissAllAttention.isPending}
    />
  );
  const openSettings = () => navigate('/settings', { view: 'notifications' });
  const header = (
    <PageFrameActions>
      {dismiss}
      <button
        type="button"
        className="notifications-page__settings"
        onClick={openSettings}
      >
        Notification settings
      </button>
    </PageFrameActions>
  );
  if (
    !split &&
    (inbox.attentionQuery.isLoading ||
      inbox.notificationsQuery.isLoading ||
      loadError)
  ) {
    return (
      <div className="notifications-page">
        {header}
        <PersonMentionsSection />
        {loadError ? (
          <ErrorState
            title="Couldn't load notifications"
            description={describeReadFailureDetail(loadError)}
            onRetry={
              readFailureRetryable(loadError)
                ? () => void inbox.retry()
                : undefined
            }
          />
        ) : (
          <SkeletonList count={4} label="Loading notifications" />
        )}
        <RecentAppMessages />
      </div>
    );
  }
  return (
    <>
      <div className="notifications-page">
        {split ? (
          <NotificationInbox
            key={JSON.stringify([
              apiBase,
              authority?.authorityKey,
              approvalTarget,
              pairingTarget,
            ])}
            inbox={inbox}
            attention={attentionItems}
            activity={activityNotifications}
            pendingTotal={pendingTotal}
            filters={filters}
            onChange={updateFilters}
            filterBar={filterBar}
            bulkAction={dismiss}
            onOpenSettings={openSettings}
            pendingPairingCount={pendingPairingCount}
            onMarkDone={markAttentionDone}
            onDismiss={markNotificationDone}
            missing={missing}
            linked={
              linked
                ? `attention:${linked.id}`
                : exactApprovalNotification
                  ? `activity:${exactApprovalNotification.id}`
                  : approvalTarget || pairingTarget
                    ? null
                    : undefined
            }
          />
        ) : (
          <>
            {header}
            {workMap && <LazyWorkMap />}
            {inbox.pendingCount === 0 &&
            inbox.notifications.length === 0 &&
            // A snoozed item still has a row to lift its snooze from.
            !(
              snooze.enabled && inbox.items.some((item) => item.snoozedUntil)
            ) &&
            inbox.unavailableSources.length === 0 &&
            !approvalTarget &&
            !pairingTarget ? (
              /* when BOTH regions are empty they collapse into one PROMINENT
             empty, not a paragraph floating at the top of an empty page.
             #2064 review (c): NOT when a source could not be read. This
             branch does not mount AttentionSection at all, so a partial read
             skipped the gap notice entirely and answered with the most
             confident sentence on the page — "Nothing needs your attention
             right now" on evidence that does not support it. An unreadable
             source keeps the sectioned layout, which says what it could not
             read. */
              // The person's own mentions decide whether this is truly empty.
              <PersonMentionsSection
                loading={
                  <SkeletonList count={4} label="Loading notifications" />
                }
                empty={
                  <Empty
                    variant="prominent"
                    label={workMap ? 'No notifications' : 'All caught up'}
                    description={
                      workMap
                        ? 'No pending notifications or requests.'
                        : 'Nothing needs your attention right now.'
                    }
                  />
                }
              />
            ) : (
              <>
                {/* The reader's own mentions (#4799), above their inbox. */}
                <PersonMentionsSection />
                {filterBar(updateFilters)}
                <AttentionSection
                  items={attentionItems}
                  pendingTotal={pendingTotal}
                  pendingVisible={countPendingAttention(attentionItems)}
                  pendingPairingCount={pendingPairingCount}
                  filtered={filtersActive}
                  focusedApprovalId={approvalTarget || undefined}
                  focusedPairingRequestId={pairingTarget || undefined}
                  unavailableSources={inbox.unavailableSources}
                  onMarkDone={markAttentionDone}
                />
                {missing && <p role="status">{missing}</p>}
                <NotificationSection
                  notifications={activityNotifications}
                  onDismiss={markNotificationDone}
                  filtered={filtersActive}
                  focusedNotificationId={
                    exactApproval ? undefined : approvalTarget || undefined
                  }
                  summary={
                    <span
                      className="notifications-page__result-summary"
                      aria-live="polite"
                    >
                      Showing {activityNotifications.length} of {activityTotal}{' '}
                      activity items
                    </span>
                  }
                />
              </>
            )}
          </>
        )}
        {split && workMap && <LazyWorkMap />}
        {snoozedItems.length + deferredNotifications.length > 0 && (
          <SnoozedSection
            items={snoozedItems}
            notifications={deferredNotifications}
            onUnsnooze={snooze.unsnooze}
            isUnsnoozing={snooze.unsnoozePending}
            unsnoozingItemId={snooze.unsnoozingItemId}
          />
        )}
        <RecentAppMessages includeActivity={split} />
      </div>
      {/*
       * archive#3779: the bulk action ACKNOWLEDGES, so it keeps the word
       * "Dismiss" — read from the shared action model, which is now the only
       * place either verb is chosen. This confirm exists because the action
       * is bulk (N rows at once), not because the word was ambiguous; the
       * destructive row action has its own confirm and its own word.
       */}
      <ConfirmModal
        isOpen={showDismissConfirm}
        title={`${BULK_ACKNOWLEDGE_LABEL} eligible attention items`}
        message={`${BULK_ACKNOWLEDGE_LABEL} ${
          dismissibleItems.length
        } eligible item${
          dismissibleItems.length === 1 ? '' : 's'
        }${filtersActive ? ' in this view' : ''}? Activity stays.`}
        confirmLabel={`${BULK_ACKNOWLEDGE_LABEL} eligible items`}
        variant="warning"
        onConfirm={() => {
          dismissAllAttention.mutate();
        }}
        onCancel={() => setShowDismissConfirm(false)}
        pending={dismissAllAttention.isPending}
        error={
          dismissAllAttention.error
            ? errorText(dismissAllAttention.error)
            : null
        }
      />
    </>
  );
}

function NotificationHistoryFilterBar({
  showSearch,
  categories,
  filters,
  onChange,
}: {
  showSearch: boolean;
  categories: string[];
  filters: NotificationHistoryFilters;
  onChange: (filters: NotificationHistoryFilters) => void;
}) {
  const active = hasNotificationHistoryFilters(filters);
  const validRange = isNotificationHistoryDateRangeValid(filters);

  return (
    <section
      className="notifications-page__filters"
      aria-label="Filter notifications"
    >
      <div className="notifications-page__filter-row">
        {showSearch && (
          <label className="notifications-page__search">
            <span className="sr-only">Search</span>
            <SearchGlyph className="notifications-page__search-glyph" />
            <input
              type="search"
              className="notifications-page__search-input"
              placeholder="Search titles, details, sources…"
              value={filters.query}
              onChange={(event) =>
                onChange({ ...filters, query: event.currentTarget.value })
              }
            />
          </label>
        )}
        <div className="notifications-page__date-filter">
          <label className="notifications-page__date-field">
            <span>From</span>
            <input
              type="date"
              className="notifications-page__date-input"
              value={filters.from}
              max={filters.to || undefined}
              aria-invalid={!validRange}
              onChange={(event) =>
                onChange({ ...filters, from: event.currentTarget.value })
              }
            />
          </label>
          <label className="notifications-page__date-field">
            <span>To</span>
            <input
              type="date"
              className="notifications-page__date-input"
              value={filters.to}
              min={filters.from || undefined}
              aria-invalid={!validRange}
              onChange={(event) =>
                onChange({ ...filters, to: event.currentTarget.value })
              }
            />
          </label>
        </div>
      </div>
      {(categories.length > 0 || active) && (
        <div className="notifications-page__chip-row">
          {categories.length > 0 && (
            <fieldset className="notifications-page__category-filter">
              <legend className="sr-only">Categories</legend>
              <div className="notifications-page__category-chips">
                {categories.map((category) => {
                  const selected = filters.categories.includes(category);
                  return (
                    <button
                      key={category}
                      type="button"
                      className="notifications-page__category-chip"
                      aria-pressed={selected}
                      onClick={() =>
                        onChange({
                          ...filters,
                          categories: selected
                            ? filters.categories.filter(
                                (value) => value !== category,
                              )
                            : [...filters.categories, category],
                        })
                      }
                    >
                      {notificationCategoryLabel(category)}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}
          {active && (
            <button
              type="button"
              className="notifications-page__reset-filters"
              onClick={() => onChange(EMPTY_NOTIFICATION_HISTORY_FILTERS)}
            >
              Clear filters
            </button>
          )}
        </div>
      )}
      {!validRange && (
        <p className="notifications-page__filter-error" role="alert">
          From date must be on or before To date.
        </p>
      )}
    </section>
  );
}

/**
 * Everything snoozed, with when it comes back. An attention snooze can be
 * lifted here; a stored notification's snooze is a new delivery time, which
 * has no "lift" on the server, so it says when it returns and nothing more.
 */
function SnoozedSection({
  items,
  notifications,
  onUnsnooze,
  isUnsnoozing,
  unsnoozingItemId,
}: {
  items: AttentionItem[];
  notifications: Notification[];
  onUnsnooze: (item: AttentionItem) => void;
  isUnsnoozing: boolean;
  unsnoozingItemId?: string;
}) {
  return (
    <PageSection
      region
      title={`Snoozed (${items.length + notifications.length})`}
    >
      <ul className="notifications-page__snoozed">
        {items.map((item) => (
          <li key={item.id} className="notifications-page__snoozed-row">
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
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onUnsnooze(item)}
              pending={item.id === unsnoozingItemId}
              disabled={isUnsnoozing}
              pendingLabel="Waking…"
            >
              Wake now
            </Button>
          </li>
        ))}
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

function RecentAppMessages({
  includeActivity = false,
}: {
  includeActivity?: boolean;
}) {
  const history = useNotificationHistory();
  const messages = history.filter(
    (item) =>
      (item.dismissed || !item.undo) &&
      (includeActivity
        ? item.type !== 'tool-approval'
        : ['info', 'success', 'warning', 'error'].includes(
            item.type ?? 'info',
          )),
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
          onClick={() => toastStore.clearRecentMessages(includeActivity)}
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
              {includeActivity &&
                (item.occurrences ?? 1) > 1 &&
                ` ×${item.occurrences}`}
            </p>
            {includeActivity && item.conversationTitle && (
              <span>{item.conversationTitle}</span>
            )}
            {includeActivity &&
              !item.dismissed &&
              item.presentation === 'quiet' && (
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

function DismissButton({
  dismissibleCount,
  filtered,
  onDismissAll,
  isDismissing = false,
}: {
  dismissibleCount: number;
  filtered: boolean;
  onDismissAll: () => void;
  isDismissing?: boolean;
}) {
  /**
   * The bulk action acknowledges the eligible subset of the rows this view
   * shows — never "everything outstanding". Two narrowings are invisible in
   * the row list: an active filter, and the kinds the server refuses to
   * acknowledge (standing notices, undecided reviews and gates). Naming the
   * eligible scope keeps the control from promising rows it will not touch;
   * the count stays on the confirmation, where the rows it names are visible.
   */
  const bulkLabel = `${BULK_ACKNOWLEDGE_LABEL} eligible items${
    filtered ? ' in this view' : ''
  }`;
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={onDismissAll}
      disabled={dismissibleCount === 0}
      pending={isDismissing}
      pendingLabel="Dismissing…"
    >
      {bulkLabel}
    </Button>
  );
}
