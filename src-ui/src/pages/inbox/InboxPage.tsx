import {
  type AttentionItem,
  isPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { Notification } from '@kontourai/station-contracts/notification';
import { useSchedulerJobs } from '@kontourai/station-sdk';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AttentionCard } from '../../components/attention/AttentionCard';
import { unavailableSourcesNotice } from '../../components/attention/AttentionSection';
import {
  AttentionDraftContext,
  type AttentionEditState,
} from '../../components/attention/useAttentionDraft';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { IconButton } from '../../components/IconButton';
import {
  BellGlyph,
  CheckGlyph,
  SettingsGlyph,
} from '../../components/icons/Glyph';
import { FinishedRow } from '../../components/needs/FinishedRow';
import { isUnreadUpdate } from '../../components/needs/finished-result';
import { NeedRow } from '../../components/needs/NeedRow';
import { attentionNeeds } from '../../components/needs/needs-model';
import { useOpenNeed } from '../../components/needs/useOpenNeed';
import { InboxDeliveryFlag } from '../../components/notifications/InboxDeliveryFlag';
import { InboxUpdateRows } from '../../components/notifications/InboxUpdateRows';
import { useInboxUpdateCompletion } from '../../components/notifications/inbox-updates';
import { useInboxContext } from '../../components/notifications/inboxContext';
import { useNotificationMuteActions } from '../../components/notifications/NotificationEnvelopeControls';
import {
  snoozeMenuItems,
  useInboxSnooze,
} from '../../components/notifications/snooze';
import { unsentMessages } from '../../components/notifications/unsent-messages';
import {
  describeReadFailureDetail,
  ErrorState,
  FilteredEmpty,
  readFailureRetryable,
  SkeletonList,
} from '../../components/state';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useProjects } from '../../contexts/ProjectsContext';
import {
  type AttentionInboxController,
  useAttentionInbox,
} from '../../hooks/useAttentionInbox';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useKeepTrying } from '../../hooks/useKeepTrying';
import { useOutboundQueueSnapshot } from '../../hooks/useOutboundQueueSnapshot';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { rowBelongsToStation } from '../../lib/outboundQueue';
import type { NavigationView } from '../../types';
import { isPendingPairingRequest } from '../../utils/attention';
import { useHomeViewModel } from '../../views/home/useHomeViewModel';
import { LazyWorkMap } from '../../views/work-follow-up/LazyWorkMap';
import { type HeldRow, useHeldRows, useOnList } from './held-rows';
import { type DetailEntry, InboxDetail } from './InboxDetail';
import {
  AppMessages,
  EarlierFailures,
  Mentions,
  SnoozedEntries,
} from './InboxExtras';
import {
  entryProject,
  finishedProject,
  inboxLists,
  linkedRequest,
} from './inbox-page-model';
import { readRememberedProject, rememberProject } from './remembered-project';
import { TroubleEntries } from './TroubleEntries';
import { UnsentRow } from './UnsentRow';
import { useInboxColumns } from './useInboxColumns';
import { WorkingNow } from './WorkingNow';
import './InboxPage.css';

type Authority = NonNullable<AttentionInboxController['authority']>;

const ALL_PROJECTS = '';
const NO_PROJECT = 'none';
const NOBODY = new Set<string>();

const readParams = () => new URLSearchParams(window.location.search);

/** Replaces the page's own entry, so Back leaves the page. */
function writeProject(project: string) {
  const url = new URL(window.location.href);
  if (project) url.searchParams.set('project', project);
  else url.searchParams.delete('project');
  try {
    window.history.replaceState(window.history.state, '', url);
  } catch {
    // WebKit rate-limits this. The page keeps its filter without the address.
  }
}

export function InboxPage({
  onNavigate,
}: {
  onNavigate: (view: NavigationView) => void;
}) {
  const inbox = useAttentionInbox();
  const { authority } = inbox;
  if (!authority?.isCurrent())
    return (
      <div className="inbox-page">
        <ErrorState
          title="Couldn't load the inbox"
          description="Connect to this Station to see its inbox."
        />
      </div>
    );
  return (
    <Inbox
      // Another Station, or another person on it, starts with an empty page.
      key={JSON.stringify([authority.apiBase, authority.authorityKey])}
      inbox={inbox}
      authority={authority}
      onNavigate={onNavigate}
    />
  );
}

function Inbox({
  inbox,
  authority,
  onNavigate,
}: {
  inbox: AttentionInboxController;
  authority: Authority;
  onNavigate: (view: NavigationView) => void;
}) {
  const { navigate } = useNavigation();
  const { projects } = useProjects();
  const mobile = useIsMobile();
  const contextFor = useInboxContext();
  const flags = useSurfaceVisibilityFlags();
  const snooze = useInboxSnooze();
  const completion = useInboxUpdateCompletion(inbox);
  const { ref, columns } = useInboxColumns();
  const [choice, setChoice] = useState<string>();
  const [edit, setEdit] = useState<AttentionEditState>('clean');
  const { guard, DiscardModal } = useUnsavedGuard(edit === 'dirty');
  const openNeed = useOpenNeed(() => {});
  // In one column the page scrolls as a whole; side by side each part does.
  const needsColumn = useRef<HTMLDivElement>(null);
  const finishedColumn = useRef<HTMLDivElement>(null);
  const { namespace, observation } = useAuthorityPersistence();
  const [params, setParams] = useState(readParams);
  useEffect(() => {
    const sync = () => setParams(readParams());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const remembered = readRememberedProject(namespace ?? undefined);
  // The address wins: a link shows what it names. A Project that is gone must
  // not keep the page empty for good.
  const project =
    params.get('project') ??
    (remembered === NO_PROJECT ||
    projects.some(({ slug }) => slug === remembered)
      ? remembered
      : ALL_PROJECTS);
  const showProject = (next: string) => {
    rememberProject(namespace ?? undefined, next);
    writeProject(next);
    setParams(readParams());
  };

  const work = useHomeViewModel(onNavigate);
  const unreadChats = new Map(
    work.workItems.flatMap((item) => {
      if (item.unread === undefined) return [];
      // Home's rule as well: nobody waits for each run of an automation.
      const isNew = item.unread && !item.startedByAutomation;
      return [
        item.id,
        item.orchestrationThreadId,
        ...(item.orchestrationThreadIds ?? []),
      ].flatMap((id) => (id ? [[id, isNew] as const] : []));
    }),
  );
  const { turns } = useOutboundQueueSnapshot();
  const station =
    namespace && observation
      ? {
          authorityNamespace: namespace,
          environmentId: observation.environmentId,
          apiBase: authority.apiBase,
        }
      : undefined;
  const jobs = useSchedulerJobs();
  useKeepTrying(jobs.isError, () => void jobs.refetch());
  const now = useCoarseNow();
  const lists = inboxLists(
    inbox.items,
    inbox.notifications,
    snooze.enabled,
    jobs.data,
    station
      ? unsentMessages(
          turns.filter((turn) => rowBelongsToStation(turn, station)),
        )
      : [],
  );
  const onNeeds = useOnList(columns === 1 ? ref : needsColumn);
  const onFinished = useOnList(columns === 1 ? ref : finishedColumn);
  const nothingShown = useRef(true);
  const needs = useHeldRows(
    lists.needsYou,
    inbox.attentionComplete && !jobs.isPending,
    // An empty column of its own has nothing below it that could move.
    () => !(columns > 1 && nothingShown.current) && onNeeds(),
  );
  useEffect(() => {
    nothingShown.current = needs.rows.length === 0;
  });
  const done = useHeldRows(
    lists.finished,
    inbox.notificationsComplete,
    onFinished,
  );

  const slugs = new Set([
    ...lists.needsYou.map(({ item }) => entryProject(item) ?? NO_PROJECT),
    ...lists.finished.map(({ item }) => finishedProject(item) ?? NO_PROJECT),
  ]);
  const inProject = (slug: string | undefined) =>
    !project || (slug ?? NO_PROJECT) === project;
  const link = linkedRequest(inbox.items, params);
  const linked =
    link.item && isPendingAttentionItem(link.item)
      ? `request:${requestInstanceKey(link.item)}`
      : undefined;
  const needsRows = needs.rows.filter(
    // An exact link shows its request whatever the filter hides.
    (row) => row.key === linked || inProject(entryProject(row.item)),
  );
  const trouble = needsRows.flatMap(({ item }) =>
    item.kind === 'update' && !completion.phase(item.update)
      ? [item.update]
      : [],
  );
  // Sent or discarded here, so it leaves at once.
  const unsent = needsRows.flatMap(({ item, gone }) =>
    item.kind === 'unsent' && !gone ? [item.message] : [],
  );
  const failingJobs = needsRows.flatMap(({ item }) =>
    item.kind === 'automation' ? [item.job] : [],
  );
  const projectNames = new Map(
    projects.map(({ slug, name }) => [slug, name || slug]),
  );
  // Mark done is the person's own press, so that row leaves at once.
  const finishedRows = done.rows.filter(
    (row) =>
      !row.gone &&
      inProject(finishedProject(row.item)) &&
      !completion.phase(finishedUpdate(row.item)),
  );
  const unread = finishedRows.filter(({ item }) =>
    isUnreadUpdate(item, unreadChats),
  ).length;
  const completable = finishedRows
    .map(({ item }) => finishedUpdate(item))
    .filter(completion.eligible);
  const pendingPairingCount = inbox.items.filter(
    isPendingPairingRequest,
  ).length;
  const missing = link.named && inbox.attentionComplete && !link.item;

  // Three columns: the middle one shows an entry whole, first the first that
  // needs the person. A choice stays while its row does, whatever arrives.
  const beside = columns === 3;
  const selectable = new Map<string, DetailEntry>([
    ...needsRows
      .filter(
        ({ item }) => item.kind !== 'update' || !completion.phase(item.update),
      )
      .map(({ key, item }) => [key, item] as const),
    ...finishedRows.map(
      ({ key, item }) => [key, { kind: 'finished', item }] as const,
    ),
  ]);
  const selected = !beside
    ? undefined
    : choice && selectable.has(choice)
      ? choice
      : linked && selectable.has(linked)
        ? linked
        : [...selectable.keys()][0];
  useEffect(() => {
    if (selected && selected !== choice) setChoice(selected);
  }, [selected, choice]);
  const select = beside
    ? (key: string) => {
        if (key === selected || edit === 'sending') return;
        guard(() => setChoice(key));
      }
    : undefined;
  const chosen = selected ? selectable.get(selected) : undefined;
  const requestMenu = (item: AttentionItem) =>
    snooze.enabled && !inbox.receiptFor(item)
      ? snoozeMenuItems(
          (until) => snooze.attention(item, until),
          snooze.pending,
        )
      : [];

  const needsYou = (
    <Section
      name="needs"
      title="Needs you"
      count={
        needsRows.filter(({ gone }) => !gone).length + needs.waiting ||
        undefined
      }
      waiting={needs.waiting}
      onShowNew={needs.showNew}
      actions={
        <>
          {slugs.size > 1 || project ? (
            <ChoiceMenu
              label="Project"
              value={project}
              options={[
                { id: ALL_PROJECTS, label: 'All projects' },
                ...[...new Set([...slugs, ...(project ? [project] : [])])]
                  .filter((slug) => slug !== NO_PROJECT)
                  .sort()
                  .map((slug) => ({
                    id: slug,
                    label:
                      projects.find((candidate) => candidate.slug === slug)
                        ?.name ?? slug,
                  })),
                ...(slugs.has(NO_PROJECT)
                  ? [{ id: NO_PROJECT, label: 'No project' }]
                  : []),
              ]}
              onChange={showProject}
            />
          ) : null}
          {/* A phone has it in the top bar's "..." menu. */}
          {!mobile && (
            <IconButton
              aria-label="Notification settings"
              onClick={() => navigate('/settings', { view: 'notifications' })}
            >
              <SettingsGlyph />
            </IconButton>
          )}
        </>
      }
    >
      <ReadProblem inbox={inbox} />
      {missing && (
        <p className="inbox-page__missing" role="status">
          {link.missing}
        </p>
      )}
      {lists.standing.length > 0 && (
        <div className="inbox-page__card inbox-page__standing">
          <InboxUpdateRows
            rows={lists.standing}
            inbox={inbox}
            completion={completion}
          />
        </div>
      )}
      {needsRows.length > 0 ? (
        <div className="inbox-page__card inbox-page__card--needs">
          {needsRows.map(({ key, item: entry }) => {
            if (entry.kind !== 'request') return null;
            const { item } = entry;
            const receipt = inbox.receiptFor(item);
            // Its card is in the middle; one request never has two of them.
            if (key === selected)
              return (
                <ul key={key} className="inbox-page__trouble">
                  {attentionNeeds([item], NOBODY, projectNames).map((need) => (
                    <NeedRow
                      key={need.key}
                      need={need}
                      now={now}
                      selected
                      onSelect={() => {}}
                      onOpen={openNeed}
                    />
                  ))}
                </ul>
              );
            return (
              <AttentionCard
                key={key}
                item={item}
                context={contextFor.forAttention(item)}
                pendingPairingCount={pendingPairingCount}
                focused={key === linked}
                confirmedDecision={receipt}
                menuItems={[
                  ...(select
                    ? [
                        {
                          id: 'beside',
                          label: 'Show beside the list',
                          onSelect: () => select(key),
                        },
                      ]
                    : []),
                  ...requestMenu(item),
                ]}
              />
            );
          })}
          {station && unsent.length > 0 && (
            <ul className="inbox-page__trouble">
              {unsent.map((message) => (
                <UnsentRow
                  key={message.id}
                  message={message}
                  station={station}
                />
              ))}
            </ul>
          )}
          {trouble.length + failingJobs.length > 0 && (
            <TroubleEntries
              rows={trouble}
              jobs={failingJobs}
              now={now}
              inbox={inbox}
              completion={completion}
              snooze={snooze}
              projectNames={projectNames}
              selected={selected}
              onSelect={select}
            />
          )}
        </div>
      ) : inbox.attentionQuery.isLoading ? (
        <SkeletonList label="Loading requests" count={3} />
      ) : !inbox.attentionComplete ? null : project &&
        lists.needsYou.length > 0 ? (
        <FilteredEmpty
          title="Nothing in this project needs you"
          clearLabel="Show all"
          onClear={() => showProject(ALL_PROJECTS)}
        />
      ) : (
        <NothingNeedsYou waiting={needs.waiting} onShow={needs.showNew} />
      )}
      <SnoozedEntries
        items={lists.snoozedItems}
        notifications={lists.snoozedNotifications}
        linked={
          link.item?.snoozedUntil ? requestInstanceKey(link.item) : undefined
        }
        receiptFor={inbox.receiptFor}
        snooze={snooze}
      />
      <EarlierFailures
        rows={lists.earlier.filter((row) => !completion.phase(row))}
        inbox={inbox}
        completion={completion}
      />
    </Section>
  );

  const finished = (
    <Section
      name="finished"
      title="Finished"
      note={unread > 0 ? `${unread} new` : undefined}
      waiting={done.waiting}
      onShowNew={done.showNew}
      actions={
        completable.length > 0 && (
          <Button
            variant="ghost"
            tone="link"
            size="sm"
            onClick={() => completion.offer(completable, true)}
          >
            Mark all done
          </Button>
        )
      }
    >
      {finishedRows.length > 0 ? (
        <ul className="inbox-page__card">
          {finishedRows.map(({ key, item }) => (
            <FinishedEntry
              key={key}
              notification={item}
              authority={authority}
              completion={completion}
              snooze={snooze}
              context={contextFor.forNotification(item)}
              unread={isUnreadUpdate(item, unreadChats)}
              selected={key === selected}
              onSelect={select && (() => select(key))}
            />
          ))}
        </ul>
      ) : inbox.notificationsLoading ? (
        <SkeletonList label="Loading finished work" count={4} />
      ) : inbox.notificationsComplete ? (
        <p className="inbox-page__empty">Finished work lands here.</p>
      ) : null}
    </Section>
  );

  return (
    <div className="inbox-page" ref={ref} data-columns={columns}>
      <div className="inbox-page__column" ref={needsColumn}>
        {needsYou}
        <WorkingNow authority={authority} folded={columns === 1} model={work} />
        <Mentions />
      </div>
      {selected && chosen && (
        <div className="inbox-page__middle">
          <AttentionDraftContext.Provider value={setEdit}>
            <InboxDetail
              entryKey={selected}
              entry={chosen}
              inbox={inbox}
              authority={authority}
              completion={completion}
              context={
                chosen.kind === 'request'
                  ? contextFor.forAttention(chosen.item)
                  : chosen.kind === 'finished'
                    ? contextFor.forNotification(chosen.item)
                    : chosen.kind === 'update' &&
                        chosen.update.kind === 'attention'
                      ? contextFor.forAttention(chosen.update.item)
                      : []
              }
              pendingPairingCount={pendingPairingCount}
              focused={selected === linked}
              requestMenu={
                chosen.kind === 'request' ? requestMenu(chosen.item) : []
              }
              unsentRow={
                chosen.kind === 'unsent' && station ? (
                  <UnsentRow message={chosen.message} station={station} />
                ) : null
              }
              ownStepRow={
                chosen.kind === 'update' ? (
                  <InboxUpdateRows
                    rows={[chosen.update]}
                    inbox={inbox}
                    completion={completion}
                  />
                ) : null
              }
            />
          </AttentionDraftContext.Provider>
        </div>
      )}
      <DiscardModal />
      <div className="inbox-page__column" ref={finishedColumn}>
        {finished}
        <AppMessages />
        {/* Until "All work" has a page of its own, the map stays reachable. */}
        {flags.has('work-follow-up') && <LazyWorkMap />}
      </div>
    </div>
  );
}

const finishedUpdate = (item: Notification) => ({
  kind: 'notification' as const,
  id: item.id,
  item,
});

function FinishedEntry({
  notification,
  authority,
  completion,
  snooze,
  context,
  unread,
  selected,
  onSelect,
}: {
  notification: HeldRow<Notification>['item'];
  authority: Authority;
  completion: ReturnType<typeof useInboxUpdateCompletion>;
  snooze: ReturnType<typeof useInboxSnooze>;
  context: ReturnType<ReturnType<typeof useInboxContext>['forNotification']>;
  unread: boolean;
  selected: boolean;
  onSelect?: () => void;
}) {
  const mute = useNotificationMuteActions(
    readNotificationEnvelope(notification),
    authority,
  );
  const update = finishedUpdate(notification);
  return (
    <FinishedRow
      notification={notification}
      authority={authority}
      context={context}
      unread={unread}
      selected={selected}
      onSelect={onSelect}
      menuItems={[
        ...(completion.eligible(update)
          ? [
              {
                id: 'dismiss',
                label: 'Mark done',
                onSelect: () => completion.offer([update]),
              },
            ]
          : []),
        ...(snooze.enabled &&
        (notification.status === 'delivered' ||
          notification.status === 'pending')
          ? snoozeMenuItems(
              (until) => snooze.notification(notification, until),
              snooze.pending,
            )
          : []),
        ...mute.items,
      ]}
    >
      <InboxDeliveryFlag notification={notification} authority={authority} />
      {mute.status && <span role="status">{mute.status}</span>}
    </FinishedRow>
  );
}

function Section({
  name,
  title,
  count,
  note,
  waiting,
  onShowNew,
  actions,
  children,
}: {
  name: string;
  title: string;
  count?: number;
  note?: string;
  waiting: number;
  onShowNew: () => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  const id = `inbox-${name}`;
  return (
    <section className="inbox-page__section" aria-labelledby={id}>
      <header className="inbox-page__heading">
        <h2 id={id}>
          {title}
          {count !== undefined && <span> {count}</span>}
          {note && <span> {note}</span>}
        </h2>
        {/* In the heading's own line, so its arrival moves no row. */}
        <span className="inbox-page__waiting" role="status">
          {waiting > 0 && (
            <Button
              className="inbox-page__show-new"
              variant="secondary"
              size="sm"
              onClick={onShowNew}
            >
              <BellGlyph /> Show {waiting} new
            </Button>
          )}
        </span>
        <span className="inbox-page__actions">{actions}</span>
      </header>
      <div className="inbox-page__body">{children}</div>
    </section>
  );
}

/** Keeps its size when a request arrives, and stops saying nothing waits. */
function NothingNeedsYou({
  waiting,
  onShow,
}: {
  waiting: number;
  onShow: () => void;
}) {
  return (
    <div
      className="inbox-page__card inbox-page__calm"
      data-waiting={waiting > 0 || undefined}
    >
      <span className="finished-row__mark" aria-hidden="true">
        {waiting === 0 ? <CheckGlyph /> : <BellGlyph />}
      </span>
      <span className="need-row__text">
        <span className="need-row__title">
          {waiting === 0
            ? 'Nothing needs you'
            : `${waiting} ${waiting === 1 ? 'request is' : 'requests are'} waiting`}
        </span>
        <span className="need-row__detail">
          {waiting === 0
            ? 'Approvals and questions land here.'
            : 'It arrived while you were here.'}
        </span>
      </span>
      {waiting > 0 && (
        <Button variant="primary" size="sm" onClick={onShow}>
          Show
        </Button>
      )}
    </div>
  );
}

function ReadProblem({ inbox }: { inbox: AttentionInboxController }) {
  const { error, unavailableSources } = inbox;
  if (error)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load the inbox"
        description={describeReadFailureDetail(error)}
        onRetry={
          readFailureRetryable(error) ? () => void inbox.retry() : undefined
        }
      />
    );
  if (unavailableSources.length > 0)
    return (
      <ErrorState
        variant="compact"
        title="Some requests are unavailable"
        description={unavailableSourcesNotice(unavailableSources)}
        onRetry={() => void inbox.retry()}
      />
    );
  return null;
}
