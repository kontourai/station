import {
  isNeedsYouAttentionItem,
  isPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import type { AttentionItem } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useEffect, useRef, useState } from 'react';
import type { InboxCardConfirmation } from '../components/attention/AttentionCard';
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
import { Tabs, tabElementId, tabPanelElementId } from '../components/Tabs';
import { useNavigation } from '../contexts/NavigationContext';
import { useProjects } from '../contexts/ProjectsContext';
import { toastStore, useNotificationHistory } from '../contexts/ToastContext';
import { useAttentionInbox } from '../hooks/useAttentionInbox';
import { useIsMobile } from '../hooks/useIsMobile';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../lib/startup-presentation';
import { attentionKindLabel } from '../utils/attention';
import { notificationCategoryLabel } from '../utils/notificationLabels';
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

export function NotificationsPage() {
  const { navigate } = useNavigation();
  const { projects } = useProjects();
  const mobile = useIsMobile();
  const inbox = useAttentionInbox();
  const current = inbox.authority?.isCurrent();
  const [confirmed, setConfirmed] = useState<
    {
      item: AttentionItem;
      decision: InboxCardConfirmation;
      index: number;
      scope: typeof inbox.authority;
      linkedFrom?: string;
    }[]
  >([]);
  const snooze = useInboxSnooze();
  const completion = useInboxUpdateCompletion(inbox);
  const [params, setParams] = useState(
    () => new URLSearchParams(window.location.search),
  );
  const [linkSelection, setLinkSelection] = useState<{
    key: string;
    tab: NotificationHistoryFilters['tab'];
  }>();
  useEffect(() => {
    const sync = () => setParams(new URLSearchParams(window.location.search));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const filters = readNotificationHistoryFilters(params);
  const updateFilters = (next: NotificationHistoryFilters) => {
    const url = new URL(window.location.href);
    const search = writeNotificationHistoryFilters(url.searchParams, next);
    url.search = search.toString();
    window.history.replaceState(window.history.state, '', url);
    if (next.query) search.set('q', next.query);
    setParams(search);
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
  const linkedRequest = linkKey ? inbox.requests.get(linkKey) : undefined;
  const focused =
    linkedRequest?.state === 'live' ? linkedRequest.item : undefined;
  const focusedSnoozed =
    snooze.enabled && linkedRequest?.state === 'snoozed'
      ? linkedRequest.item
      : undefined;
  const storedFocus =
    approval &&
    linkedRequest?.state === 'stored' &&
    linkedRequest.notification.source === 'approval-inbox' &&
    linkedRequest.notification.category === 'approval-request'
      ? linkedRequest.notification
      : undefined;
  const { error, loading } = inbox;
  const hasGaps = inbox.unavailableSources.length > 0 || !!error;
  const missingTarget =
    !!current &&
    !!linkKey &&
    (linkedRequest?.state === 'settled' ||
      (!loading &&
        !hasGaps &&
        linkedRequest?.state !== 'live' &&
        linkedRequest?.state !== 'snoozed' &&
        !storedFocus));
  const selectedLink =
    linkSelection?.key === linkKey ? linkSelection : undefined;
  if (!selectedLink) {
    const initialTab =
      linkedRequest?.state === 'snoozed'
        ? 'snoozed'
        : focused || storedFocus
          ? 'all'
          : filters.tab;
    if (linkKey && current && !loading) {
      setLinkSelection({ key: linkKey, tab: initialTab });
    } else if (linkSelection) {
      setLinkSelection(undefined);
    }
  }
  const tab = selectedLink?.tab ?? filters.tab;
  const activeTab = tab === 'snoozed' && !snooze.enabled ? 'all' : tab;
  const wakeItem = (item: AttentionItem) => {
    if (inbox.isSettled(item)) return;
    const onLinkedWake =
      selectedLink && item === focusedSnoozed
        ? () => {
            if (!inbox.authority?.isCurrent() || inbox.isSettled(item)) return;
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
    (item) =>
      (item === storedFocus || item.status !== 'dismissed') &&
      !paired.has(item.id),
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
  const livePending =
    focused && !needsYou.includes(focused) ? [focused, ...needsYou] : needsYou;
  const retained = confirmed.filter(
    ({ item, scope, linkedFrom }) =>
      scope?.isCurrent() &&
      inbox.hasProjection(item) &&
      inbox.isSettled(item) &&
      ((linkedFrom !== undefined && linkedFrom === linkKey) ||
        filterNotificationHistory([item], [], filters).items.length > 0),
  );
  const confirmations = new Map(
    retained.map(({ item, decision }) => [item.id, decision]),
  );
  const pending = livePending.filter((item) => !confirmations.has(item.id));
  for (const { item, index } of retained) pending.splice(index, 0, item);
  const history = filtered.notifications.filter(
    (item) => !snooze.enabled || !isDeferredNotification(item),
  );
  if (storedFocus && !history.includes(storedFocus))
    history.unshift(storedFocus);
  const updates = inboxUpdates(
    filtered.items,
    history,
    paired,
    storedFocus?.id,
  ).filter((row) => !completion.phase(row));
  const snoozedItems = filtered.items.filter((item) => item.snoozedUntil);
  if (focusedSnoozed && !snoozedItems.includes(focusedSnoozed))
    snoozedItems.unshift(focusedSnoozed);
  const snoozedNotifications = filtered.notifications.filter((item) =>
    isDeferredNotification(item),
  );
  const hasSnoozed = snoozedItems.length > 0 || snoozedNotifications.length > 0;
  const empty =
    pending.length === 0 && (activeTab !== 'all' || updates.length === 0);
  const showEmpty = empty && !hasGaps && !missingTarget;
  const showNeedsYou =
    pending.length > 0 ||
    (!hasGaps && (!showEmpty || activeTab === 'needs-you'));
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
            const url = new URL(window.location.href);
            for (const selector of ['approval', 'pairing', 'toolRequest'])
              url.searchParams.delete(selector);
            const search = writeNotificationHistoryFilters(url.searchParams, {
              ...filters,
              tab: key as NotificationHistoryFilters['tab'],
            });
            url.search = search.toString();
            window.history.replaceState(window.history.state, '', url);
            setParams(search);
          }}
          items={[
            { key: 'all', label: 'All' },
            {
              key: 'needs-you',
              label: 'Needs you',
              count: hasGaps ? undefined : inbox.needsYouCount,
            },
            ...(snooze.enabled
              ? [
                  {
                    key: 'snoozed',
                    label: 'Snoozed',
                    count: hasGaps ? undefined : snoozedCount,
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
                updateFilters({ ...filters, query: event.target.value })
              }
            />
          </label>
        </div>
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
        ) : loading ? (
          <SkeletonList label="Loading inbox" count={4} />
        ) : (
          <>
            {error && (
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
              !hasGaps && narrowed && !hasSnoozed ? (
                filteredEmpty
              ) : (
                (hasSnoozed || !hasGaps) && (
                  <SnoozedSection
                    items={snoozedItems}
                    notifications={snoozedNotifications}
                    focusedItemId={focusedSnoozed?.id}
                    onUnsnooze={wakeItem}
                    isUnsnoozing={snooze.unsnoozePending}
                    unsnoozingItemId={snooze.unsnoozingItemId}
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
                          label="Nothing needs you"
                          description={INBOX_EMPTY_DESCRIPTION}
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
                        pendingVisible={livePending.length}
                        filtered={narrowed}
                        focusedItemId={focused?.id}
                        confirmations={confirmations}
                        onDecisionConfirmed={(item, decision) => {
                          setConfirmed((previous) => [
                            ...previous.filter(
                              (row) =>
                                row.item.id !== item.id &&
                                row.scope?.isCurrent() &&
                                inbox.hasProjection(row.item),
                            ),
                            {
                              item,
                              decision,
                              index: pending.indexOf(item),
                              scope: inbox.authority,
                              linkedFrom:
                                focused === item ? linkKey : undefined,
                            },
                          ]);
                          inbox.settle(item);
                        }}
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
                        focusedNotificationId={storedFocus?.id}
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
  focusedItemId,
  onUnsnooze,
  isUnsnoozing,
  unsnoozingItemId,
}: {
  items: AttentionItem[];
  notifications: Notification[];
  focusedItemId?: string;
  onUnsnooze: (item: AttentionItem) => void;
  isUnsnoozing: boolean;
  unsnoozingItemId?: string;
}) {
  const focusedRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!focusedItemId) return;
    const focusRow = () => focusedRow.current?.focus();
    if (initialStartupIsActive()) return afterInitialStartup(focusRow);
    focusRow();
  }, [focusedItemId]);
  return (
    <PageSection
      region
      title={`Snoozed · ${items.length + notifications.length}`}
    >
      <ul className="notifications-page__snoozed">
        {items.map((item) => (
          <li
            key={item.id}
            ref={item.id === focusedItemId ? focusedRow : undefined}
            className="notifications-page__snoozed-row"
            tabIndex={item.id === focusedItemId ? -1 : undefined}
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

function RecentAppMessages() {
  const history = useNotificationHistory();
  const messages = history.filter((item) =>
    ['info', 'success', 'warning', 'error'].includes(item.type ?? 'info'),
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
          onClick={() => toastStore.clearRecentMessages()}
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
            <p>{item.message}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
