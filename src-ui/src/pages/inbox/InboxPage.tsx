import { type AttentionItem } from '@kontourai/station-contracts/attention';
import { useSchedulerJobs } from '@kontourai/station-sdk';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AttentionCard } from '../../components/attention/AttentionCard';
import { PluginProposalAttentionActions } from '../../components/attention/PluginProposalAttentionActions';
import { RequestsTogether } from '../../components/attention/requests-together';
import {
  AwayContext,
  StationAway,
  useAwayFor,
} from '../../components/attention/station-away';
import { useStillBeforeAllow } from '../../components/attention/still-before-allow';
import { UnavailableAttentionSources } from '../../components/attention/UnavailableAttentionSources';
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
import { ChatNeeds } from '../../components/needs/ChatNeeds';
import {
  FinishedEntry,
  finishedUpdate,
} from '../../components/needs/FinishedEntry';
import { isUnreadUpdate } from '../../components/needs/finished-result';
import { NeedRow } from '../../components/needs/NeedRow';
import { attentionNeeds } from '../../components/needs/needs-model';
import { TroubleEntries } from '../../components/needs/TroubleEntries';
import { UnsentRow } from '../../components/needs/UnsentRow';
import { useOpenNeed } from '../../components/needs/useOpenNeed';
import { chatOf } from '../../components/notifications/chat-of';
import {
  leavesWithNumber,
  overNotice,
  useHeldRows,
  useOnList,
} from '../../components/notifications/held-rows';
import { InboxUpdateRows } from '../../components/notifications/InboxUpdateRows';
import {
  countNeeds,
  entryProject,
  finishedProject,
  groupByChat,
  inboxLists,
} from '../../components/notifications/inbox-lists';
import { useInboxUpdateCompletion } from '../../components/notifications/inbox-updates';
import { useInboxContext } from '../../components/notifications/inboxContext';
import { MENTIONS_EMPTY } from '../../components/notifications/person-mentions';
import {
  snoozeMenuItems,
  useInboxSnooze,
} from '../../components/notifications/snooze';
import {
  needsYouHere,
  useUnsentHere,
} from '../../components/notifications/unsent-here';
import { unsentMessages } from '../../components/notifications/unsent-messages';
import {
  useMarkChatOpened,
  useUnreadChats,
} from '../../components/notifications/useUnreadChats';
import {
  describeReadFailureDetail,
  Empty,
  ErrorState,
  FilteredEmpty,
  LastingState,
  readFailureRetryable,
  SkeletonList,
} from '../../components/state';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { toastStore } from '../../contexts/ToastContext';
import {
  type AttentionInboxController,
  useAttentionInbox,
} from '../../hooks/useAttentionInbox';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useKeepTrying } from '../../hooks/useKeepTrying';
import { useOutboundQueueSnapshot } from '../../hooks/useOutboundQueueSnapshot';
import { useOwnFailure } from '../../hooks/useOwnFailure';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { rowBelongsToStation } from '../../lib/outboundQueue';
import type { NavigationView } from '../../types';
import { isPendingPairingRequest } from '../../utils/attention';
import { useHomeViewModel } from '../../views/home/useHomeViewModel';
import { type DetailEntry, InboxDetail } from './InboxDetail';
import { EarlierFailures, ForYou, SnoozedEntries } from './InboxExtras';
import { readRememberedProject, rememberProject } from './remembered-project';
import { useInboxColumns } from './useInboxColumns';
import { useLinkedRequest } from './useLinkedRequest';
import { WorkingNow } from './WorkingNow';
import './InboxPage.css';

type Authority = NonNullable<AttentionInboxController['authority']>;

const ALL_PROJECTS = '';
const NO_PROJECT = 'none';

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
  if (inbox.member) return <MemberInbox authority={authority} />;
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

/**
 * RD-7: a Project member's Inbox is what is for them. Requests and the
 * Station's activity go to its owner, so the page says so rather than showing
 * lists it cannot read. What this device could not send is theirs, and the
 * bell counts it.
 */
function MemberInbox({ authority }: { authority: Authority }) {
  const unsent = useUnsentHere();
  const { namespace, observation } = useAuthorityPersistence();
  const station =
    namespace && observation
      ? {
          authorityNamespace: namespace,
          environmentId: observation.environmentId,
          apiBase: authority.apiBase,
        }
      : undefined;
  return (
    <div className="inbox-page" data-columns="1">
      <div className="inbox-page__column">
        <p className="inbox-page__member-note">
          Requests and Station activity go to this Station's owner. Mentions of
          you in your Projects are here.
        </p>
        {unsent.length > 0 && (
          <section
            className="inbox-page__section"
            aria-labelledby="inbox-needs"
          >
            <div className="inbox-page__heading">
              <h2 id="inbox-needs">
                Needs you <span>{needsYouHere(undefined, unsent)}</span>
              </h2>
            </div>
            <div className="inbox-page__card inbox-page__card--needs">
              <ul className="needs-list">
                {unsent.map((message) => (
                  <UnsentRow
                    key={message.id}
                    message={message}
                    station={station}
                  />
                ))}
              </ul>
            </div>
          </section>
        )}
        <ForYou empty={<Empty variant="prominent" {...MENTIONS_EMPTY} />} />
      </div>
    </div>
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
  const snooze = useInboxSnooze();
  const completion = useInboxUpdateCompletion(inbox, useMarkChatOpened());
  const { ref, columns } = useInboxColumns();
  const [choice, setChoice] = useState<string>();
  const [edit, setEdit] = useState<AttentionEditState>('clean');
  const { guard, DiscardModal } = useUnsavedGuard(edit === 'dirty');
  const openNeed = useOpenNeed(() => {});
  // In one column the page scrolls as a whole; side by side each part does.
  const needsColumn = useRef<HTMLDivElement>(null);
  const finishedColumn = useRef<HTMLDivElement>(null);
  const middle = useRef<HTMLDivElement>(null);
  useStillBeforeAllow(ref);
  const away = useAwayFor(inbox.attentionQuery);
  const ownFailure = useOwnFailure(Boolean(inbox.error));
  const { namespace, observation } = useAuthorityPersistence();
  const [params, setParams] = useState(readParams);
  useEffect(() => toastStore.settleTurns(() => true), []);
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
  const unreadChats = useUnreadChats();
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
  const link = useLinkedRequest(inbox, params);
  const linked = link.row;
  const lists = inboxLists(
    link.items,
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
  // Reading the entry in the middle: it must not be swapped for another.
  const onMiddle = useOnList(middle);
  const nothingShown = useRef(true);
  const needs = useHeldRows(
    lists.needsYou,
    inbox.attentionComplete && !jobs.isPending,
    // An empty column of its own has nothing below it that could move.
    () => !(columns > 1 && nothingShown.current) && (onNeeds() || onMiddle()),
    linked,
    leavesWithNumber,
  );
  useEffect(() => {
    nothingShown.current = needs.rows.length === 0;
  });
  // In one column what finished stands below what needs the person, so it
  // comes after it and never moves down.
  const aboveLoading =
    columns === 1 &&
    (inbox.attentionQuery.isLoading ||
      (jobs.isLoading && jobs.failureCount === 0));
  const done = useHeldRows(
    lists.finished,
    inbox.notificationsComplete && !aboveLoading,
    () => onFinished() || onMiddle(),
  );

  const slugs = new Set([
    ...lists.needsYou.map(({ item }) => entryProject(item) ?? NO_PROJECT),
    ...lists.finished.map(({ item }) => finishedProject(item) ?? NO_PROJECT),
  ]);
  const inProject = (slug: string | undefined) =>
    !project || (slug ?? NO_PROJECT) === project;
  const listed = (row: (typeof lists.needsYou)[number]) =>
    // An exact link shows its request whatever the filter hides.
    (row.key === linked || inProject(entryProject(row.item))) &&
    // Mark done is the person's own press, so that row leaves at once.
    !(row.item.kind === 'update' && completion.phase(row.item.update));
  const needsRows = needs.rows.filter(listed);
  // A chat that asks something, or needs the person for several things, is one
  // card. What else there is stands below as rows.
  const groups = groupByChat(needsRows);
  const cards = groups.filter(
    ({ rows }) =>
      rows.length > 1 || rows.some(({ item }) => item.kind === 'request'),
  );
  const single = groups
    .filter((group) => !cards.includes(group))
    .flatMap(({ rows }) => rows);
  const trouble = single.flatMap(({ item }) =>
    item.kind === 'update' ? [item.update] : [],
  );
  // Sent or discarded here, so it leaves at once.
  const unsent = single.flatMap(({ item, gone }) =>
    item.kind === 'unsent' && !gone ? [item.message] : [],
  );
  const failingJobs = single.flatMap(({ item }) =>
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

  // Three columns: the middle one shows an entry whole, first the first that
  // needs the person. A choice stays while its row does, whatever arrives.
  const beside = columns === 3;
  const selectable = new Map<string, DetailEntry>([
    ...cards.map(({ key }) => [key, { kind: 'card' }] as const),
    ...single.flatMap(({ key, item }) =>
      item.kind === 'request' ? [] : [[key, item] as const],
    ),
    ...finishedRows.map(
      ({ key, item }) => [key, { kind: 'finished', item }] as const,
    ),
  ]);
  const selected = !beside
    ? undefined
    : choice && selectable.has(choice)
      ? choice
      : (cards.find(({ rows }) => rows.some(({ key }) => key === linked))
          ?.key ?? [...selectable.keys()][0]);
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

  /** A chat's card: in the list, or whole in the middle. */
  const chatCard = ({ key: chat, rows }: (typeof cards)[number]) => {
    const several = rows.length > 1;
    const {
      name = several ? 'Chat' : undefined,
      href,
      context,
    } = chatOf(rows, contextFor);
    return (
      <ChatNeeds
        key={chat}
        title={name}
        href={href}
        context={context}
        several={several}
      >
        {rows.map(({ key, item: entry, gone }) => {
          if (entry.kind === 'automation') return null;
          if (entry.kind === 'unsent')
            return (
              station &&
              !gone && (
                <ul key={key} className="needs-list">
                  <UnsentRow message={entry.message} station={station} />
                </ul>
              )
            );
          if (entry.kind === 'update')
            return (
              <TroubleEntries
                key={key}
                rows={[entry.update]}
                jobs={[]}
                now={now}
                inbox={inbox}
                completion={completion}
                snooze={snooze}
                projectNames={projectNames}
                within={several}
              />
            );
          const { item } = entry;
          return (
            <AttentionCard
              key={key}
              item={item}
              context={contextFor.forAttention(item)}
              within={name}
              chatLinked={Boolean(name && href)}
              gone={gone}
              pendingPairingCount={pendingPairingCount}
              proposalActions={PluginProposalAttentionActions}
              focused={key === linked}
              markDoneAvailable={!(key === linked && link.revived)}
              confirmedDecision={
                inbox.receiptFor(item) ?? overNotice(item, gone)
              }
              menuItems={[
                ...(select && chat !== selected
                  ? [
                      {
                        id: 'beside',
                        label: 'Show beside the list',
                        onSelect: () => select(chat),
                      },
                    ]
                  : []),
                ...requestMenu(item),
              ]}
            />
          );
        })}
      </ChatNeeds>
    );
  };
  /** The one line that stands in the list for the card in the middle. */
  const chatLine = ({ key, rows }: (typeof cards)[number]) => {
    const items = rows.flatMap(({ item }) =>
      item.kind === 'request'
        ? [item.item]
        : item.kind === 'update'
          ? [item.update.item]
          : [],
    );
    const [need] = attentionNeeds(items, projectNames, now);
    if (!need) return null;
    return (
      <ul key={key} className="needs-list">
        <NeedRow
          need={{
            ...need,
            title:
              chatOf(rows, contextFor).name ??
              (rows.length > 1 ? 'Chat' : need.title),
            ...(rows.length > 1 ? { what: `${rows.length} things wait` } : {}),
          }}
          now={now}
          selected
          onSelect={() => {}}
          onOpen={openNeed}
        />
      </ul>
    );
  };

  const needsYou = (
    <Section
      name="needs"
      title="Needs you"
      count={
        // The bell's number, with what waits behind "Show new" in it.
        countNeeds(
          lists.needsYou.filter(
            (row) => listed(row) && !(link.revived && row.key === linked),
          ),
        ) || undefined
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
      <StationAway />
      {/* Beside cards it waits until it is sure: nothing comes and goes above them. */}
      {(cards.length === 0 || !inbox.error || ownFailure) && (
        <ReadProblem inbox={inbox} />
      )}
      {/* A link that is over stays over while this page is open. */}
      <LastingState>
        {link.missing && (
          <p className="inbox-page__missing" role="status">
            {link.missing}
          </p>
        )}
      </LastingState>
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
          {cards.map((group) =>
            // Its card is in the middle; one chat never has two of them.
            group.key === selected ? chatLine(group) : chatCard(group),
          )}
          {station && unsent.length > 0 && (
            <ul className="needs-list">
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
      ) : !inbox.attentionComplete ||
        inbox.unavailableSources.length > 0 ? null : project &&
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
        linked={link.snoozed}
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
      {finishedRows.length > 0 && !aboveLoading ? (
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
      ) : inbox.notificationsLoading || aboveLoading ? (
        <SkeletonList label="Loading finished work" count={4} />
      ) : inbox.notificationsComplete ? (
        <Empty variant="compact" label="Finished work lands here." />
      ) : null}
    </Section>
  );

  return (
    <AwayContext.Provider value={away}>
      <RequestsTogether>
        <div className="inbox-page" ref={ref} data-columns={columns}>
          <div className="inbox-page__column" ref={needsColumn}>
            {needsYou}
            <WorkingNow
              authority={authority}
              folded={columns === 1}
              model={work}
            />
            <ForYou />
          </div>
          {selected && chosen && (
            <div className="inbox-page__middle" ref={middle}>
              <AttentionDraftContext.Provider value={setEdit}>
                <InboxDetail
                  entryKey={selected}
                  entry={chosen}
                  authority={authority}
                  completion={completion}
                  context={
                    chosen.kind === 'finished'
                      ? contextFor.forNotification(chosen.item)
                      : chosen.kind === 'update'
                        ? contextFor.forAttention(chosen.update.item)
                        : []
                  }
                  card={cards
                    .filter(({ key }) => key === selected)
                    .map(chatCard)}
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
          </div>
        </div>
      </RequestsTogether>
    </AwayContext.Provider>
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
      <div className="inbox-page__heading">
        <h2 id={id}>
          {title} {count !== undefined && <span>{count}</span>}
          {/* In the heading's own line, like the count. */}
          <LastingState>{note && <span>{note}</span>}</LastingState>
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
      </div>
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
  return (
    <UnavailableAttentionSources
      sources={unavailableSources}
      onRetry={() => void inbox.retry()}
    />
  );
}
