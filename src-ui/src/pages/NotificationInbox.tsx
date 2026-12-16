import type { Notification } from '@kontourai/station-contracts/notification';
import type { AttentionItem } from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { type ReactNode, useState } from 'react';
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
  SettingsGlyph,
} from '../components/icons/Glyph';
import { useInboxContext } from '../components/notifications/inboxContext';
import {
  attentionKindMark,
  InboxMarkTile,
  notificationMark,
} from '../components/notifications/inboxPresentation';
import { NotificationCard } from '../components/notifications/NotificationCard';
import { usePersonMentions } from '../components/notifications/PersonMentionsSection';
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
import { useNotificationAnswerability } from '../hooks/useNotificationAnswerability';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { attentionCountLabel, countPendingAttention } from '../utils/attention';
import {
  filterNotificationHistory,
  hasNotificationHistoryFilters,
  type NotificationHistoryFilters,
} from './notificationHistoryFilters';
import {
  type NotificationRow,
  notificationList,
  notificationRows,
} from './notificationRows';
import './NotificationInbox.css';

const VIEWS = 'notification-views';
const emptyLabels: Record<string, string> = {
  attention: 'Nothing needs your attention',
  mentions: 'No mentions yet',
  activity: 'No activity yet',
  all: 'No notifications',
};

function rowIcon(row: NotificationRow) {
  const mark =
    row.kind === 'attention'
      ? attentionKindMark(row.item.kind)
      : row.kind === 'mentions'
        ? { Glyph: MessageGlyph, tone: 'active' as const }
        : notificationMark(row.item);
  return <InboxMarkTile mark={mark} />;
}

export function NotificationInbox({
  inbox,
  attention,
  activity,
  pendingTotal,
  filters,
  onChange,
  filterBar,
  bulkAction,
  onMarkDone,
  onDismiss,
  onOpenSettings,
  linked,
  missing,
  pendingPairingCount,
}: {
  inbox: AttentionInboxController;
  attention: AttentionItem[];
  activity: Notification[];
  pendingTotal: number;
  filters: NotificationHistoryFilters;
  onChange: (filters: NotificationHistoryFilters) => void;
  filterBar: (
    change: (filters: NotificationHistoryFilters) => void,
    mentions: Notification[],
  ) => ReactNode;
  bulkAction: ReactNode;
  onMarkDone: (item: AttentionItem) => void;
  onDismiss: (id: string) => void;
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
  const answerability = useNotificationAnswerability();
  const snooze = useInboxSnooze();
  const { available, feed, mentions, open } = usePersonMentions();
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
      return (
        <AttentionCard
          item={item}
          context={row.context}
          pendingPairingCount={pendingPairingCount}
          focused={row.key === linked}
          onMarkDone={(request) => change(() => onMarkDone(request))}
          markDoneAvailable={
            item.kind !== 'session-failed' ||
            (!notificationsQuery.isLoading && !notificationsQuery.error)
          }
          menuItems={
            snooze.enabled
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
            Open in room
          </Button>
        </article>
      );
    return (
      <NotificationCard
        notification={item}
        context={row.context}
        onDismiss={onDismiss}
        focused={row.key === linked}
        answerability={answerability(item)}
        menuItems={
          snooze.enabled &&
          item.status !== 'dismissed' &&
          item.status !== 'actioned'
            ? snoozeMenuItems(
                (until) => snooze.notification(item, until),
                snooze.pending,
              )
            : []
        }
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
                    label: 'Mentions',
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
      {expanded && filterBar(changeFilters, mentions)}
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
          label="Notifications"
          title="Notifications"
          subtitle=""
          compact
          items={items}
          selectedId={selected?.key ?? null}
          onSelect={(key) => {
            if (key !== selected?.key)
              change(() => setView({ tab, selection: key }));
          }}
          onDeselect={() => change(() => setView({ tab, selection: null }))}
          searchPlaceholder="Search notifications…"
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
            tab === 'attention' && attention.length > 0 && edit === 'clean'
              ? bulkAction
              : undefined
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
