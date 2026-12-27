import type { Notification } from '@kontourai/station-contracts/notification';
import type { AttentionItem } from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { useState } from 'react';
import { AttentionCard } from '../components/attention/AttentionCard';
import { unavailableSourcesNotice } from '../components/attention/AttentionSection';
import {
  AttentionDraftContext,
  type AttentionEditState,
} from '../components/attention/useAttentionDraft';
import { Button } from '../components/Button';
import { IconButton } from '../components/IconButton';
import {
  FolderGlyph,
  MessageGlyph,
  PeopleGlyph,
  SettingsGlyph,
} from '../components/icons/Glyph';
import { InboxUpdateRows } from '../components/notifications/InboxUpdateRows';
import { type useInboxUpdateCompletion } from '../components/notifications/inbox-updates';
import { useInboxContext } from '../components/notifications/inboxContext';
import {
  attentionKindMark,
  InboxMarkTile,
  notificationMark,
} from '../components/notifications/inboxPresentation';
import {
  isMemberJoined,
  usePersonMentions,
} from '../components/notifications/PersonMentionsSection';
import {
  snoozeMenuItems,
  useInboxSnooze,
} from '../components/notifications/snooze';
import { PageFrameActions } from '../components/page-frame';
import { SplitPaneLayout } from '../components/SplitPaneLayout';
import {
  describeReadFailureDetail,
  ErrorState,
  readFailureRetryable,
  SkeletonList,
} from '../components/state';
import { Tabs, tabElementId, tabPanelElementId } from '../components/Tabs';
import type { AttentionInboxController } from '../hooks/useAttentionInbox';
import { useStackedListDetail } from '../hooks/useIsMobile';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { attentionCountLabel, countPendingAttention } from '../utils/attention';
import {
  type NotificationRow,
  notificationList,
  notificationRows,
} from './notificationRows';
import { PreviewFilters } from './PreviewFilters';
import {
  filterNotificationHistory,
  hasNotificationHistoryFilters,
  type NotificationHistoryFilters,
  notificationHistoryCategories,
  readNotificationHistoryFilters,
  writeNotificationHistoryFilters,
} from './previewHistoryFilters';
import './NotificationInbox.css';

const VIEWS = 'notification-views';
const emptyLabels: Record<string, string> = {
  attention: 'Nothing needs your attention',
  mentions: 'Nothing for you yet',
  activity: 'No activity yet',
  all: 'No notifications',
};

function rowIcon(row: NotificationRow) {
  const mark =
    row.kind === 'attention'
      ? attentionKindMark(row.item)
      : row.kind === 'mentions'
        ? {
            Glyph: isMemberJoined(row.item) ? PeopleGlyph : MessageGlyph,
            tone: 'active' as const,
          }
        : notificationMark(row.item);
  return <InboxMarkTile mark={mark} />;
}

export function NotificationInbox({
  inbox,
  attention: requests,
  activity: notices,
  completion,
  onOpenSettings,
  linked,
  missing,
  pendingPairingCount,
}: {
  inbox: AttentionInboxController;
  attention: AttentionItem[];
  activity: Notification[];
  completion: ReturnType<typeof useInboxUpdateCompletion>;
  onOpenSettings: () => void;
  linked?: string | null;
  missing?: string;
  pendingPairingCount: number;
}) {
  const [view, setView] = useState<{
    tab: string;
    selection?: string | null;
  }>();
  const tab =
    view?.tab ?? (linked?.startsWith('activity:') ? 'activity' : 'attention');
  const selection = view ? view.selection : linked;
  const [grouped, setGrouped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [edit, setEdit] = useState<AttentionEditState>('clean');
  const { guard, DiscardModal } = useUnsavedGuard(edit === 'dirty');
  const change = (action: () => void) => {
    if (edit !== 'sending') guard(action);
  };
  const stacked = useStackedListDetail();
  const context = useInboxContext();

  const snooze = useInboxSnooze();
  const { available, feed, mentions, open } = usePersonMentions();
  const [filters, setFilters] = useState(() =>
    readNotificationHistoryFilters(new URLSearchParams(window.location.search)),
  );
  function onChange(next: NotificationHistoryFilters) {
    const url = new URL(window.location.href);
    url.search = writeNotificationHistoryFilters(
      url.searchParams,
      next,
    ).toString();
    window.history.replaceState(window.history.state, '', url);
    setFilters(next);
  }
  const update = (item: AttentionItem) => ({
    kind: 'attention' as const,
    id: item.id,
    item,
  });
  const pendingRequests = requests.filter(
    (item) => !completion.phase(update(item)),
  );
  const pendingTotal = countPendingAttention(pendingRequests);
  const { items: attention, notifications: activity } =
    filterNotificationHistory(
      pendingRequests,
      notices.filter(
        (item) =>
          !completion.phase({ kind: 'notification', id: item.id, item }),
      ),
      filters,
    );
  const eligible = (item: AttentionItem) =>
    completion.eligible(update(item)) &&
    (item.kind !== 'session-failed' || inbox.notificationsComplete);
  const bulk = attention.filter(eligible).map(update);
  const filtered = hasNotificationHistoryFilters(filters);
  const advanced = Boolean(
    filters.categories.length || filters.from || filters.to,
  );
  const rows = notificationRows(
    tab === 'attention' || tab === 'all' ? attention : [],
    tab === 'activity' || tab === 'all' ? activity : [],
    tab === 'mentions' || tab === 'all'
      ? filterNotificationHistory([], mentions, filters).notifications
      : [],
    context,
  );
  const items = notificationList(rows, grouped, rowIcon);
  // Keep a decision pinned while new rows arrive. A missing link must never
  // fall through to the next approval, even on a wide screen.
  const selected =
    selection === undefined && !stacked && !missing
      ? rows[0]
      : rows.find((row) => row.key === selection);
  if (selected && selection === undefined)
    setView({ tab, selection: selected.key });
  const count = attentionCountLabel({
    narrowed: filtered,
    pendingTotal,
    pendingVisible: countPendingAttention(attention),
  });
  const { attentionQuery, notificationsQuery, unavailableSources } = inbox;
  const errors = [
    { name: 'requests', query: attentionQuery },
    { name: 'activity', query: notificationsQuery },
    ...(available ? [{ name: 'mentions', query: feed }] : []),
  ].filter(({ query }) => query.error);
  const reportGaps =
    unavailableSources.length > 0 && (tab === 'attention' || tab === 'all');
  const pending =
    (tab !== 'mentions' && tab !== 'activity' && attentionQuery.isLoading) ||
    (tab !== 'mentions' &&
      tab !== 'attention' &&
      notificationsQuery.isLoading) ||
    (available &&
      (tab === 'all' || tab === 'mentions') &&
      !feed.isSuccess &&
      !feed.isError);
  const failed = errors.some(
    ({ name }) =>
      tab === 'all' || name === (tab === 'attention' ? 'requests' : tab),
  );
  const initialSelection = linked === undefined ? undefined : null;
  const changeFilters = (next: NotificationHistoryFilters) =>
    change(() => {
      onChange(next);
      setView({ tab, selection: initialSelection });
    });
  function detail(row: NotificationRow) {
    if (row.kind === 'attention') {
      const item = row.item;
      const receipt = inbox.receiptFor(item);
      return (
        <AttentionCard
          item={item}
          context={row.context}
          pendingPairingCount={pendingPairingCount}
          focused={row.key === linked}
          confirmedDecision={receipt}
          onMarkDone={(request) =>
            change(() => completion.offer([update(request)]))
          }
          markDoneAvailable={eligible(item)}
          menuItems={
            snooze.enabled && !receipt
              ? snoozeMenuItems(
                  (until) => change(() => snooze.attention(item, until)),
                  snooze.pending,
                )
              : []
          }
        />
      );
    }
    const item = row.item;
    if (row.kind === 'mentions')
      return (
        <article className="content-stack notification-inbox__mention">
          <h3>{item.title}</h3>
          {item.body && <p>{item.body}</p>}
          <Button variant="primary" onClick={() => open(item)}>
            {isMemberJoined(item) ? 'Open people and access' : 'Open in room'}
          </Button>
        </article>
      );
    return (
      <InboxUpdateRows
        inbox={inbox}
        completion={completion}
        rows={[{ kind: 'notification', id: item.id, item }]}
      />
    );
  }
  return (
    <div className="notification-inbox content-stack">
      <PageFrameActions>
        <IconButton aria-label="Notification settings" onClick={onOpenSettings}>
          <SettingsGlyph />
        </IconButton>
      </PageFrameActions>
      <div className="notification-inbox__tools">
        <Tabs
          id={VIEWS}
          aria-label="Notification views"
          activeKey={tab}
          activation="automatic"
          onSelect={(key) => {
            if (key === tab) return;
            change(() => setView({ tab: key, selection: initialSelection }));
          }}
          items={[
            {
              key: 'attention',
              label: 'Needs attention',
              count: count ?? undefined,
            },
            { key: 'all', label: 'All' },
            ...(available
              ? [
                  {
                    key: 'mentions',
                    label: 'For you',
                    attention: mentions.some(
                      (item) => !readNotificationEnvelope(item)?.readAt,
                    ),
                  },
                ]
              : []),
            { key: 'activity', label: 'Activity' },
          ]}
        />
        <div className="notification-inbox__actions">
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={grouped}
            onClick={() => setGrouped(!grouped)}
          >
            <FolderGlyph />
            Group by Project
          </Button>
          <Button
            variant="secondary"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {advanced ? 'Filters applied' : 'Filters'}
          </Button>
        </div>
      </div>
      <DiscardModal />
      {expanded && (
        <PreviewFilters
          filters={filters}
          onChange={changeFilters}
          categories={notificationHistoryCategories(
            requests,
            [...notices, ...mentions],
            filters.categories,
          )}
        />
      )}
      {edit === 'sending' && (
        <p role="status">Waiting for Station to confirm your response…</p>
      )}
      {errors.map(({ name, query }) => (
        <ErrorState
          variant="compact"
          key={name}
          title={`Couldn't load ${name}`}
          description={describeReadFailureDetail(query.error)}
          retrying={query.isFetching}
          onRetry={
            readFailureRetryable(query.error)
              ? () => void query.refetch()
              : undefined
          }
        />
      ))}
      {reportGaps && (
        <ErrorState
          variant="compact"
          title="Some requests are unavailable"
          description={unavailableSourcesNotice(unavailableSources)}
          onRetry={() => void inbox.retry()}
        />
      )}
      {missing && <p role="status">{missing}</p>}
      <div
        role="tabpanel"
        id={tabPanelElementId(VIEWS, tab)}
        aria-labelledby={tabElementId(VIEWS, tab)}
        className="notification-inbox__panel"
      >
        <SplitPaneLayout
          label="Inbox"
          title="Inbox"
          subtitle=""
          compact
          items={items}
          selectedId={selected?.key ?? null}
          onSelect={(key) => {
            if (key !== selected?.key)
              change(() => setView({ tab, selection: key }));
          }}
          onDeselect={() => change(() => setView({ tab, selection: null }))}
          searchPlaceholder="Search the inbox…"
          searchValue={filters.query}
          onSearch={(query) => changeFilters({ ...filters, query })}
          listEmptyTitle={
            failed || reportGaps
              ? 'No notifications to show from available sources'
              : filtered
                ? 'No matching notifications'
                : missing
                  ? 'No other requests'
                  : emptyLabels[tab]
          }
          listFilteredEmptyNoun="notifications"
          emptyTitle="Select a notification"
          emptyDescription=""
          loading={!rows.length && pending}
          listIntro={
            rows.length && pending ? (
              <SkeletonList count={1} label="Loading notifications" />
            ) : undefined
          }
          sidebarActions={
            tab === 'attention' && bulk.length > 0 && edit === 'clean' ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => completion.offer(bulk, true)}
              >
                Mark all done
              </Button>
            ) : undefined
          }
        >
          {selected && (
            <section
              key={selected.key}
              className="notification-inbox__detail"
              aria-label="Notification details"
            >
              <AttentionDraftContext.Provider value={setEdit}>
                {detail(selected)}
              </AttentionDraftContext.Provider>
            </section>
          )}
        </SplitPaneLayout>
      </div>
    </div>
  );
}
