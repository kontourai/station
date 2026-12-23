import {
  isNeedsYouAttentionItem,
  isPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { Notification } from '@kontourai/station-contracts/notification';
import type { AttentionItem } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useEffect, useRef, useState } from 'react';
import { AttentionDecisionReceipt } from '../components/attention/AttentionCard';
import {
  AttentionSection,
  UnavailableAttentionSources,
} from '../components/attention/AttentionSection';
import { Button } from '../components/Button';
import { IconButton } from '../components/IconButton';
import { SearchGlyph, SettingsGlyph } from '../components/icons/Glyph';
import { failedTurnPairs } from '../components/notifications/failed-turn-pairs';
import { InboxUpdateRows } from '../components/notifications/InboxUpdateRows';
import {
  INBOX_EMPTY_DESCRIPTION,
  inboxUpdates,
  useInboxUpdateCompletion,
} from '../components/notifications/inbox-updates';
import {
  attentionKindMark,
  InboxMarkTile,
  notificationMark,
} from '../components/notifications/inboxPresentation';
import { PersonMentionsSection } from '../components/notifications/PersonMentionsSection';
import {
  formatSnoozeUntil,
  isDeferredNotification,
  useInboxSnooze,
} from '../components/notifications/snooze';
import { reviewAppMessage } from '../components/notifications/ToastActivity';
import { PageSection } from '../components/PageSection';
import { PageFrameActions } from '../components/page-frame';
import {
  describeReadFailureDetail,
  Empty,
  ErrorState,
  FilteredEmpty,
  readFailureRetryable,
  SkeletonList,
} from '../components/state';
import { AttachedNotice } from '../components/state/AttachedNotice';
import { Tabs, tabElementId, tabPanelElementId } from '../components/Tabs';
import { useNavigation } from '../contexts/NavigationContext';
import { useProjects } from '../contexts/ProjectsContext';
import { toastStore, useNotificationHistory } from '../contexts/ToastContext';
import { useAttentionInbox } from '../hooks/useAttentionInbox';
import { useIsMobile } from '../hooks/useIsMobile';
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
import {
  EMPTY_NOTIFICATION_HISTORY_FILTERS,
  filterNotificationHistory,
  type NotificationHistoryFilters,
  notificationProjectSlug,
  readNotificationHistoryFilters,
  writeNotificationHistoryFilters,
} from './notificationHistoryFilters';
import '../views/page-layout.css';
import './NotificationsPage.css';

const INBOX_TABS_ID = 'station-inbox';

/**
 * The URL mirrors the filters for links and Back. WebKit (Tauri on macOS and
 * iOS) rate-limits `history.replaceState` and throws a SecurityError past its
 * budget, so a typed query is written once typing pauses; any other filter
 * change, and leaving the page, writes at once.
 */
const QUERY_URL_WRITE_DELAY_MS = 300;

/** Replaces the page's own entry; a page already left keeps none. */
function replacePageUrl(url: URL, pathname: string) {
  if (window.location.pathname !== pathname) return;
  if (url.href === window.location.href) return;
  try {
    window.history.replaceState(window.history.state, '', url);
  } catch {
    // Rate-limited. The page keeps its filters; the next write carries them.
  }
}

function writeFiltersToUrl(
  filters: NotificationHistoryFilters,
  pathname: string,
) {
  const url = new URL(window.location.href);
  url.search = writeNotificationHistoryFilters(
    url.searchParams,
    filters,
  ).toString();
  replacePageUrl(url, pathname);
}

export function NotificationsPage() {
  const { navigate } = useNavigation();
  const { projects } = useProjects();
  const mobile = useIsMobile();
  const inbox = useAttentionInbox();
  const flags = useSurfaceVisibilityFlags();
  const workMap = flags.has('work-follow-up');
  const current = inbox.authority?.isCurrent();
  const snooze = useInboxSnooze();
  const [retries, setRetries] = useState(0);
  const completion = useInboxUpdateCompletion(inbox);
  const [params, setParams] = useState(
    () => new URLSearchParams(window.location.search),
  );
  const [linkSelection, setLinkSelection] = useState<{
    key: string;
    tab: NotificationHistoryFilters['tab'];
  }>();
  const pendingUrlWrite = useRef<{
    filters: NotificationHistoryFilters;
    pathname: string;
    timer: number;
  } | null>(null);
  const cancelUrlWrite = () => {
    const pending = pendingUrlWrite.current;
    pendingUrlWrite.current = null;
    if (pending) window.clearTimeout(pending.timer);
    return pending;
  };
  const flushUrlWrite = () => {
    const pending = cancelUrlWrite();
    if (pending) writeFiltersToUrl(pending.filters, pending.pathname);
  };
  const flushUrlWriteRef = useRef(flushUrlWrite);
  flushUrlWriteRef.current = flushUrlWrite;
  // Leaving the page writes a typed query that is still waiting.
  useEffect(() => () => flushUrlWriteRef.current(), []);
  useEffect(() => {
    const sync = () => {
      // The entry navigated to carries its own filters.
      const pending = pendingUrlWrite.current;
      pendingUrlWrite.current = null;
      if (pending) window.clearTimeout(pending.timer);
      setParams(new URLSearchParams(window.location.search));
    };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const filters = readNotificationHistoryFilters(params);
  // Only the search box types; any other change writes the URL at once.
  const updateFilters = (next: NotificationHistoryFilters, typing = false) => {
    const url = new URL(window.location.href);
    const search = writeNotificationHistoryFilters(url.searchParams, next);
    if (next.query) search.set('q', next.query);
    setParams(search);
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
  };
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
  const { error, loading } = inbox;
  const attentionReady =
    inbox.attentionComplete && inbox.unavailableSources.length === 0;
  const allReady = attentionReady && inbox.notificationsComplete;
  const missingTarget =
    !!current && !!linkKey && inbox.attentionComplete && !linkedRequest;
  const selectedLink =
    linkSelection?.key === linkKey ? linkSelection : undefined;
  if (!selectedLink) {
    const initialTab = linkedRequest?.snoozedUntil
      ? 'snoozed'
      : focused
        ? 'all'
        : filters.tab;
    if (linkKey && current && inbox.attentionComplete) {
      setLinkSelection({ key: linkKey, tab: initialTab });
    } else if (linkSelection) {
      setLinkSelection(undefined);
    }
  }
  const tab = selectedLink?.tab ?? filters.tab;
  const activeTab = tab === 'snoozed' && !snooze.enabled ? 'all' : tab;
  const wakeItem = (item: AttentionItem) => {
    const onLinkedWake =
      selectedLink && item === focusedSnoozed
        ? () => {
            if (!inbox.authority?.isCurrent()) return;
            setLinkSelection((selection) =>
              selection === selectedLink
                ? { ...selection, tab: 'all' }
                : selection,
            );
          }
        : undefined;
    snooze.unsnooze(item, onLinkedWake);
  };
  const pairs = failedTurnPairs(inbox.items, inbox.notifications);
  const paired = new Set([...pairs.values()].flat());
  const notifications = inbox.notifications.filter(
    (item) => !paired.has(item.id),
  );
  const listedItems = inbox.items.filter(
    (item) =>
      isPendingAttentionItem(item) || (snooze.enabled && item.snoozedUntil),
  );
  const projectSlugs = new Set([
    ...listedItems.map((item) => item.projectSlug ?? 'none'),
    ...notifications.map((item) => notificationProjectSlug(item) ?? 'none'),
  ]);
  const snoozedCount = snooze.enabled
    ? listedItems.filter((item) => item.snoozedUntil).length +
      notifications.filter((item) => isDeferredNotification(item)).length
    : 0;
  const narrowed = Boolean(filters.query.trim() || filters.project);
  const filtered = filterNotificationHistory(
    listedItems,
    notifications,
    filters,
  );
  const needsYou = filtered.items.filter(isNeedsYouAttentionItem);
  const pending =
    focused && !needsYou.includes(focused) ? [focused, ...needsYou] : needsYou;
  const history = filtered.notifications.filter(
    (item) => !snooze.enabled || !isDeferredNotification(item),
  );
  const updates = inboxUpdates(filtered.items, history, paired).filter(
    (row) => !completion.phase(row),
  );
  const snoozedItems = filtered.items.filter((item) => item.snoozedUntil);
  if (focusedSnoozed && !snoozedItems.includes(focusedSnoozed))
    snoozedItems.unshift(focusedSnoozed);
  const snoozedNotifications = filtered.notifications.filter((item) =>
    isDeferredNotification(item),
  );
  const hasSnoozed = snoozedItems.length > 0 || snoozedNotifications.length > 0;
  const empty =
    pending.length === 0 && (activeTab !== 'all' || updates.length === 0);
  // Rows already read stay on screen when the next read fails.
  const showsRows =
    pending.length > 0 || (activeTab === 'all' && updates.length > 0);
  const showEmpty =
    empty &&
    (activeTab === 'all' ? allReady : attentionReady) &&
    !missingTarget;
  const showNeedsYou =
    pending.length > 0 ||
    (attentionReady &&
      !missingTarget &&
      (activeTab === 'needs-you' || (allReady && !showEmpty)));
  const filteredEmpty = (
    <FilteredEmpty
      query={filters.query}
      title="Nothing matches this filter"
      clearLabel="Show all"
      onClear={() =>
        updateFilters({ ...EMPTY_NOTIFICATION_HISTORY_FILTERS, tab: activeTab })
      }
    />
  );

  if (current && flags.has('notification-inbox')) {
    return (
      <>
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
          activity={notifications.filter(
            (item) => !snooze.enabled || !isDeferredNotification(item),
          )}
          onOpenSettings={() =>
            navigate('/settings', { view: 'notifications' })
          }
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
          pendingPairingCount={
            inbox.items.filter(isPendingPairingRequest).length
          }
        />
        {snoozedCount > 0 && (
          <SnoozedSection
            items={listedItems.filter((item) => item.snoozedUntil)}
            notifications={notifications.filter(isDeferredNotification)}
            focusedInstanceKey={
              focusedSnoozed && requestInstanceKey(focusedSnoozed)
            }
            receiptFor={inbox.receiptFor}
            onUnsnooze={wakeItem}
            isUnsnoozing={snooze.unsnoozePending}
            unsnoozingInstanceKey={snooze.unsnoozingInstanceKey}
          />
        )}
        <RecentAppMessages includeActivity />
      </>
    );
  }

  return (
    <div className="notifications-page">
      <PageFrameActions>
        <IconButton
          aria-label="Notification settings"
          onClick={() => navigate('/settings', { view: 'notifications' })}
        >
          <SettingsGlyph />
        </IconButton>
      </PageFrameActions>
      {workMap && <LazyWorkMap />}
      <div
        className={`notifications-page__filter-row${mobile ? ' notifications-page__filter-row--mobile' : ''}`}
      >
        <Tabs
          id={INBOX_TABS_ID}
          aria-label="Inbox views"
          fill={mobile}
          activation="automatic"
          activeKey={activeTab}
          onSelect={(key) => {
            cancelUrlWrite();
            const url = new URL(window.location.href);
            for (const selector of ['approval', 'pairing', 'toolRequest'])
              url.searchParams.delete(selector);
            const search = writeNotificationHistoryFilters(url.searchParams, {
              ...filters,
              tab: key as NotificationHistoryFilters['tab'],
            });
            url.search = search.toString();
            replacePageUrl(url, window.location.pathname);
            setParams(search);
          }}
          items={[
            { key: 'all', label: 'All' },
            {
              key: 'needs-you',
              label: 'Needs you',
              count: inbox.attentionComplete ? inbox.needsYouCount : undefined,
            },
            ...(snooze.enabled
              ? [
                  {
                    key: 'snoozed',
                    label: 'Snoozed',
                    count: allReady ? snoozedCount : undefined,
                  },
                ]
              : []),
          ]}
        />
        <div className="notifications-page__filter-controls">
          <Select
            aria-label="Project"
            value={filters.project}
            onChange={(event) =>
              updateFilters({ ...filters, project: event.target.value })
            }
          >
            <option value="">All projects</option>
            {[...projectSlugs]
              .filter((slug) => slug !== 'none')
              .sort()
              .map((slug) => (
                <option key={slug} value={slug}>
                  {projects.find((project) => project.slug === slug)?.name ??
                    slug}
                </option>
              ))}
            {projectSlugs.has('none') && (
              <option value="none">No project</option>
            )}
            {filters.project && !projectSlugs.has(filters.project) && (
              <option value={filters.project}>Selected project</option>
            )}
          </Select>
          <label className="notifications-page__search">
            <SearchGlyph className="notifications-page__search-glyph" />
            <input
              aria-label="Search the inbox"
              className="notifications-page__search-input"
              type="search"
              placeholder="Search the inbox…"
              value={filters.query}
              onChange={(event) =>
                updateFilters({ ...filters, query: event.target.value }, true)
              }
            />
          </label>
        </div>
        {/* Over the gap below the filters: the rows already here stay put. */}
        <AttachedNotice
          place="over"
          notice={
            error && showsRows
              ? {
                  tone: 'warning',
                  text: "Can't reach Station. This list updates by itself when it's back.",
                  ...(readFailureRetryable(error)
                    ? {
                        action: {
                          label: 'Try now',
                          onClick: () => {
                            setRetries((count) => count + 1);
                            void inbox.retry();
                          },
                        },
                      }
                    : {}),
                  ...(retries > 0 ? { attempt: retries } : {}),
                }
              : null
          }
        />
      </div>
      <div
        className="notifications-page__panel"
        role="tabpanel"
        id={tabPanelElementId(INBOX_TABS_ID, activeTab)}
        aria-labelledby={tabElementId(INBOX_TABS_ID, activeTab)}
      >
        {current && missingTarget && (
          <p role="status">
            {approval
              ? 'That approval request is no longer available.'
              : pairing
                ? 'That pairing request is no longer available.'
                : 'That tool request is no longer available.'}
          </p>
        )}
        {!current ? (
          <ErrorState
            title="Couldn't load the inbox"
            description="Connect to this Station to see its inbox."
          />
        ) : loading &&
          !inbox.attentionComplete &&
          !inbox.notificationsComplete ? (
          <SkeletonList label="Loading inbox" count={4} />
        ) : (
          <>
            {error && !showsRows && (
              <ErrorState
                title="Couldn't load the inbox"
                description={describeReadFailureDetail(error)}
                onRetry={
                  readFailureRetryable(error)
                    ? () => void inbox.retry()
                    : undefined
                }
              />
            )}
            <UnavailableAttentionSources sources={inbox.unavailableSources} />
            {activeTab === 'snoozed' ? (
              allReady && narrowed && !hasSnoozed ? (
                filteredEmpty
              ) : (
                (hasSnoozed || (allReady && !missingTarget)) && (
                  <SnoozedSection
                    items={snoozedItems}
                    notifications={snoozedNotifications}
                    focusedInstanceKey={
                      focusedSnoozed && requestInstanceKey(focusedSnoozed)
                    }
                    receiptFor={inbox.receiptFor}
                    onUnsnooze={wakeItem}
                    isUnsnoozing={snooze.unsnoozePending}
                    unsnoozingInstanceKey={snooze.unsnoozingInstanceKey}
                  />
                )
              )
            ) : (
              <>
                {activeTab === 'all' && (
                  <PersonMentionsSection
                    empty={
                      showEmpty && !narrowed && !snoozedCount ? (
                        <Empty
                          variant="prominent"
                          label={
                            workMap ? 'No notifications' : 'Nothing needs you'
                          }
                          description={
                            workMap
                              ? 'No pending notifications or requests.'
                              : INBOX_EMPTY_DESCRIPTION
                          }
                        />
                      ) : undefined
                    }
                  />
                )}
                {showEmpty && narrowed
                  ? filteredEmpty
                  : showNeedsYou && (
                      <AttentionSection
                        items={pending}
                        pendingTotal={inbox.needsYouCount}
                        pendingVisible={pending.length}
                        pendingPairingCount={
                          inbox.items.filter(isPendingPairingRequest).length
                        }
                        filtered={narrowed}
                        focusedInstanceKey={
                          focused && requestInstanceKey(focused)
                        }
                        receiptFor={inbox.receiptFor}
                      />
                    )}
                {activeTab === 'all' && inbox.notificationsLoading && (
                  <SkeletonList
                    label="Loading inbox"
                    count={pending.length ? 1 : 4}
                  />
                )}
                {activeTab === 'all' && updates.length > 0 && (
                  <PageSection
                    region
                    title={`Updates · ${updates.length}`}
                    actions={
                      updates.some(completion.eligible) ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => completion.offer(updates, true)}
                        >
                          Mark all done
                        </Button>
                      ) : undefined
                    }
                  >
                    <div className="notifications-page__list">
                      <InboxUpdateRows
                        rows={updates}
                        inbox={inbox}
                        completion={completion}
                      />
                    </div>
                  </PageSection>
                )}
                {activeTab === 'all' && <RecentAppMessages />}
              </>
            )}
          </>
        )}
      </div>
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
              <InboxMarkTile mark={attentionKindMark(item)} />
              <div className="notifications-page__snoozed-text">
                <span className="notifications-page__snoozed-title">
                  {item.title}
                </span>
                <span className="notifications-page__snoozed-when">
                  {attentionKindLabel(item)} · back{' '}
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

function RecentAppMessages({
  includeActivity = false,
}: {
  includeActivity?: boolean;
}) {
  const history = useNotificationHistory();
  const messages = history.filter(
    (item) =>
      (item.dismissed || !item.undo) &&
      !item.unlisted &&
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
        Short messages Station showed you in the last seven days, including ones
        you closed.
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
