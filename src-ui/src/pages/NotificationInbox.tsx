import { isNeedsYouAttentionItem } from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { Notification } from '@kontourai/station-contracts/notification';
import type { AttentionItem } from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { useEffect, useRef, useState } from 'react';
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
import { InboxUpdateRows } from '../components/notifications/InboxUpdateRows';
import { type useInboxUpdateCompletion } from '../components/notifications/inbox-updates';
import { useInboxContext } from '../components/notifications/inboxContext';
import {
  attentionKindMark,
  InboxMarkTile,
  notificationMark,
} from '../components/notifications/inboxPresentation';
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
import { useProjects } from '../contexts/ProjectsContext';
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
  notificationProjectSlug,
  readNotificationHistoryFilters,
  writeNotificationHistoryFilters,
} from './previewHistoryFilters';
import './NotificationInbox.css';

const VIEWS = 'notification-views';

/**
 * The URL mirrors the filters for links and Back. WebKit (Tauri on macOS and
 * iOS) rate-limits `history.replaceState` and throws a SecurityError past its
 * budget, so a typed query is written once typing pauses; any other filter
 * change, and leaving the page, writes at once.
 */
const QUERY_URL_WRITE_DELAY_MS = 300;

/** Replaces the page's own entry; a page already left keeps none. */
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
    // Back and Forward: the entry navigated to carries its own filters.
    const sync = () => {
      const pending = pendingUrlWrite.current;
      pendingUrlWrite.current = null;
      if (pending) window.clearTimeout(pending.timer);
      setFilters(
        readNotificationHistoryFilters(
          new URLSearchParams(window.location.search),
        ),
      );
    };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  // Only the search box types; any other change writes the URL at once.
  function onChange(next: NotificationHistoryFilters, typing = false) {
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
  }
  const { projects: knownProjects } = useProjects();
  const update = (item: AttentionItem) => ({
    kind: 'attention' as const,
    id: item.id,
    item,
  });
  const pendingRequests = requests.filter(
    (item) => !completion.phase(update(item)),
  );
  const pendingTotal = countPendingAttention(pendingRequests);
  const { items: matching, notifications: activity } =
    filterNotificationHistory(
      pendingRequests,
      notices.filter(
        (item) =>
          !completion.phase({ kind: 'notification', id: item.id, item }),
      ),
      filters,
    );
  // An exact link keeps its request in view whatever the filters hide.
  const linkedRequest = linked
    ? pendingRequests.find(
        (item) => `attention:${requestInstanceKey(item)}` === linked,
      )
    : undefined;
  const attention =
    linkedRequest && !matching.includes(linkedRequest)
      ? [linkedRequest, ...matching]
      : matching;
  const eligible = (item: AttentionItem) =>
    completion.eligible(update(item)) &&
    (item.kind !== 'session-failed' || inbox.notificationsComplete);
  // Mark all done completes the updates this view shows; requests stay.
  const bulk = [
    ...(tab === 'attention' || tab === 'all'
      ? attention.filter(eligible).map(update)
      : []),
    ...(tab === 'activity' || tab === 'all'
      ? activity
          .map((item) => ({ kind: 'notification' as const, id: item.id, item }))
          .filter((row) => completion.eligible(row))
      : []),
  ];
  const filtered = hasNotificationHistoryFilters(filters);
  const advanced = Boolean(
    filters.project || filters.categories.length || filters.from || filters.to,
  );
  const projectSlugs = new Set([
    ...requests.map((item) => item.projectSlug ?? 'none'),
    ...[...notices, ...mentions].map(
      (item) => notificationProjectSlug(item) ?? 'none',
    ),
  ]);
  const projectOptions = [
    ...[...projectSlugs]
      .filter((slug) => slug !== 'none')
      .sort()
      .map((slug) => ({
        slug,
        name:
          knownProjects.find((project) => project.slug === slug)?.name ?? slug,
      })),
    ...(projectSlugs.has('none') ? [{ slug: 'none', name: 'No project' }] : []),
  ];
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
  const changeFilters = (next: NotificationHistoryFilters, typing = false) =>
    change(() => {
      onChange(next, typing);
      setView({ tab, selection: initialSelection });
    });
  // A failed chat is marked done only once its related notifications are read.
  const updateCompletion = {
    ...completion,
    eligible: (row: Parameters<typeof completion.eligible>[0]) =>
      row.kind === 'attention' ? eligible(row.item) : completion.eligible(row),
  };
  function detail(row: NotificationRow) {
    if (row.kind === 'attention' && !isNeedsYouAttentionItem(row.item))
      // An update, not a decision: the same row the bell shows, with its
      // recovery step (sign in, Send again) and Mark done in its menu.
      return (
        <InboxUpdateRows
          inbox={inbox}
          completion={updateCompletion}
          rows={[update(row.item)]}
        />
      );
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
            Open in room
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
      {expanded && (
        <PreviewFilters
          filters={filters}
          projects={projectOptions}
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
          onSearch={(query) => changeFilters({ ...filters, query }, true)}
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
            bulk.length > 0 && edit === 'clean' ? (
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
