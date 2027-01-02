import {
  type AttentionItem,
  isAttentionRequest,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { useSchedulerJobs } from '@kontourai/station-sdk';
import { type RefObject, useEffect, useRef } from 'react';
import { useProjects } from '../../contexts/ProjectsContext';
import { toastStore } from '../../contexts/ToastContext';
import {
  type AttentionInboxController,
  useAttentionInbox,
} from '../../hooks/useAttentionInbox';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useOwnFailure } from '../../hooks/useOwnFailure';
import { isPendingPairingRequest } from '../../utils/attention';
import { isPlainLeftClick } from '../../utils/attentionOpen';
import { AnchoredMenu } from '../AnchoredMenu';
import { AttentionCard } from '../attention/AttentionCard';
import { PluginProposalAttentionActions } from '../attention/PluginProposalAttentionActions';
import { exactDecisionReceipt } from '../attention/RequestInspectionDialog';
import { RequestsTogether } from '../attention/requests-together';
import {
  AwayContext,
  StationAway,
  useAwayFor,
} from '../attention/station-away';
import { useStillBeforeAllow } from '../attention/still-before-allow';
import { UnavailableAttentionSources } from '../attention/UnavailableAttentionSources';
import { ChatNeeds } from '../needs/ChatNeeds';
import { FinishedEntry, finishedUpdate } from '../needs/FinishedEntry';
import { isUnreadUpdate } from '../needs/finished-result';
import { TroubleEntries } from '../needs/TroubleEntries';
import { UnsentRow } from '../needs/UnsentRow';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  readFailureRetryable,
  SkeletonList,
} from '../state';
import { chatOf } from './chat-of';
import { ForYouRow } from './ForYouRow';
import { useForYouSeen } from './for-you-seen';
import {
  leavesWithNumber,
  overNotice,
  useHeldRows,
  useOnList,
} from './held-rows';
import {
  groupByChat,
  inboxLists,
  type KeyedRow,
  type NeedsYouEntry,
} from './inbox-lists';
import {
  INBOX_EMPTY_DESCRIPTION,
  useInboxUpdateCompletion,
} from './inbox-updates';
import { useInboxContext } from './inboxContext';
import { MENTIONS_EMPTY, usePersonMentions } from './person-mentions';
import { snoozeMenuItems, useInboxSnooze } from './snooze';
import { needsYouHere, useUnsentHere } from './unsent-here';
import { useMarkChatOpened, useUnreadChats } from './useUnreadChats';
import './NotificationHistory.css';

const NEEDS_YOU_LIMIT = 3;
const TROUBLE_LIMIT = 3;
const FOR_YOU_LIMIT = 3;
const FINISHED_LIMIT = 5;

interface NotificationHistoryProps {
  isOpen: boolean;
  onClose: () => void;
  onViewAll: () => void;
  /** The person has more than one Station, so a row names its own. */
  severalStations?: boolean;
  /** The bell: focus returns to it, and a press on it is its own toggle. */
  anchorRef?: RefObject<HTMLElement | null>;
}

/** What draws one row below the cards: a restart for all its chats, or a chat. */
const restartOrKey = ({
  key,
  rows: [first],
}: {
  key: string;
  rows: readonly KeyedRow<NeedsYouEntry>[];
}): string =>
  (first?.item.kind === 'update' && first.item.update.item.restart) || key;

export default function NotificationHistory({
  isOpen,
  onClose,
  onViewAll,
  severalStations,
  anchorRef,
}: NotificationHistoryProps) {
  const inbox = useAttentionInbox();
  if (!isOpen) return null;
  return (
    <NotificationHistoryPanel
      key={JSON.stringify([
        inbox.authority?.apiBase,
        inbox.authority?.authorityKey,
      ])}
      inbox={inbox}
      onClose={onClose}
      onViewAll={onViewAll}
      severalStations={severalStations}
      anchorRef={anchorRef}
    />
  );
}

function NotificationHistoryPanel({
  inbox,
  onClose,
  onViewAll,
  severalStations = false,
  anchorRef,
}: Omit<NotificationHistoryProps, 'isOpen'> & {
  inbox: AttentionInboxController;
}) {
  // What this list shows has been seen, so no notice repeats it.
  useEffect(() => {
    toastStore.settleTurns(() => true);
    return () => toastStore.settleTurns(() => true);
  }, []);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useStillBeforeAllow(contentRef);
  const away = useAwayFor(inbox.attentionQuery);
  const ownFailure = useOwnFailure(Boolean(inbox.error));
  const slots = useRef(
    new Map<string, { item: AttentionItem; receipt?: string }>(),
  );
  const contextFor = useInboxContext();
  const snooze = useInboxSnooze();
  const completion = useInboxUpdateCompletion(inbox, useMarkChatOpened());
  const sheet = useIsMobile();
  // RD-7: automations are the owner's. No scope means the app doesn't ask.
  const jobs = useSchedulerJobs(
    undefined,
    undefined,
    inbox.member ? { apiBase: '' } : undefined,
  );
  const now = useCoarseNow();
  const unreadChats = useUnreadChats();
  const { projects } = useProjects();
  const projectNames = new Map(
    projects.map(({ slug, name }) => [slug, name || slug]),
  );
  const unsent = useUnsentHere();

  const holdFocus = () => dropdownRef.current?.focus({ preventScroll: true });
  const lists = inboxLists(
    inbox.items,
    inbox.notifications,
    snooze.enabled,
    jobs.data,
    unsent,
  );
  // Requests and automations stand above what finished. Until both are read
  // the panel says it is loading: a list shown early would look like nothing
  // needs the person, and then move down under their finger.
  const asking = inbox.attentionQuery.isLoading;
  // A read that fails holds nothing back: it goes on trying by itself.
  const forYou = usePersonMentions();
  const { feed } = forYou;
  const forYouLoading =
    forYou.available && feed.isLoading && feed.failureCount === 0;
  const aboveLoading =
    asking || forYouLoading || (jobs.isLoading && jobs.failureCount === 0);
  // As on the page: while the person is in here, no row comes, goes or moves.
  // A phone's sheet covers everything else, so an open one is being read.
  const onPanel = useOnList(dropdownRef);
  const inPanel = () => sheet || onPanel();
  const needs = useHeldRows(
    lists.needsYou,
    inbox.member || (inbox.attentionComplete && !jobs.isPending),
    inPanel,
    undefined,
    // One marked done here says so in its place: a phone's sheet stands on its
    // lower edge, so a row that goes moves every row above it.
    (entry) =>
      leavesWithNumber(entry) &&
      !(entry.kind === 'update' && completion.phase(entry.update)),
  );
  const sent = useHeldRows(
    forYou.mentions.map((item) => ({ key: item.id, item })),
    !forYouLoading,
    inPanel,
  ).rows;
  const newestForYou = sent.slice(0, FOR_YOU_LIMIT).map(({ item }) => item);
  const forYouList = useForYouSeen(newestForYou);
  const done = useHeldRows(
    lists.finished,
    inbox.notificationsComplete && !aboveLoading,
    inPanel,
  );
  // Requests first, each with its own controls; then what failed or stopped.
  // A chat that asks something, or needs the person for several things, is one
  // card, as on the page.
  const groups = groupByChat(needs.rows);
  const asks = groups.filter(
    ({ rows }) =>
      rows.length > 1 || rows.some(({ item }) => item.kind === 'request'),
  );
  const cards = asks.slice(0, NEEDS_YOU_LIMIT);
  const rest = groups.filter((group) => !asks.includes(group));
  // Chats one restart cut off are one row, so the limit takes all or none.
  const lines = [...new Set(rest.map(restartOrKey))].slice(0, TROUBLE_LIMIT);
  const shownGroups = rest.filter((group) =>
    lines.includes(restartOrKey(group)),
  );
  const shownRest = shownGroups.flatMap(({ rows }) => rows);
  const trouble = shownRest.flatMap(({ item }) =>
    item.kind === 'update' ? [item.update] : [],
  );
  const failingJobs = shownRest.flatMap(({ item }) =>
    item.kind === 'automation' ? [item.job] : [],
  );
  const unsentAlone = shownRest.flatMap(({ item, gone }) =>
    item.kind === 'unsent' && !gone ? [item.message] : [],
  );
  const total = needsYouHere(
    { items: inbox.items, needsYouCount: inbox.needsYouCount },
    unsent,
  );
  const pendingPairingCount = inbox.items.filter(
    isPendingPairingRequest,
  ).length;
  const inCards = cards.flatMap(({ rows }) => rows);
  const selected = inCards.flatMap(({ item, gone }) =>
    item.kind === 'request' ? [{ item: item.item, gone }] : [],
  );
  const shown = cards.length + shownGroups.length;
  const listed = groups.length;
  const current = inbox.authority?.isCurrent();
  const projected = new Map(
    inbox.items.map((item) => [requestInstanceKey(item), item]),
  );
  const reserved = current
    ? [...slots.current].flatMap(([key, previous], index) => {
        const item = projected.get(key);
        if (item && !isAttentionRequest(item)) return [];
        const receipt =
          inbox.receiptFor(item ?? previous.item) ??
          (!item ? previous.receipt : undefined);
        return receipt
          ? [{ key, item: item ?? previous.item, receipt, index }]
          : [];
      })
    : [];
  const requestRows = selected
    .map(({ item, gone }) => ({
      key: requestInstanceKey(item),
      item,
      receipt: inbox.receiptFor(item) ?? overNotice(item, gone),
    }))
    .filter(({ key }) => !reserved.some((row) => row.key === key));
  for (const row of reserved) requestRows.splice(row.index, 0, row);
  useEffect(() => {
    slots.current = new Map(
      requestRows.map(({ key, item, receipt }) => [key, { item, receipt }]),
    );
  });
  // Grouped only now, so a request answered here keeps its place in its card.
  const receipts = new Map(requestRows.map((row) => [row.key, row.receipt]));
  const goneKeys = new Set(
    selected
      .filter(({ gone }) => gone)
      .map(({ item }) => requestInstanceKey(item)),
  );
  const chatCards = groupByChat([
    ...requestRows.map(({ key, item }) => ({
      key,
      item: { kind: 'request' as const, item },
    })),
    ...inCards.filter(({ item }) => item.kind !== 'request'),
  ]);
  const finished = done.rows.slice(0, FINISHED_LIMIT).map(({ item }) => item);
  const completable = finished.map(finishedUpdate).filter(completion.eligible);
  const openLink = (
    <a
      href={INBOX_PATH}
      className="exact-request__link"
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        onViewAll();
        onClose();
      }}
    >
      Open inbox
    </a>
  );
  const { error, authority } = inbox;
  const title = total ? `Needs you · ${total}` : 'Inbox';
  const content = (
    <>
      <header className="notification-history__header">
        <h2
          id="notification-history-title"
          className="notification-history__title"
        >
          {title}
        </h2>
        <div className="notification-history__header-actions">
          {/* Leftmost, so nothing beside it moves when something arrives. */}
          {needs.waiting > 0 && (
            <button
              type="button"
              className="exact-request__link"
              onClick={needs.showNew}
            >
              Show {needs.waiting} new
            </button>
          )}
          {openLink}
          <ResponsiveDialogCloseButton label="Close inbox" onClick={onClose} />
        </div>
      </header>
      <div className="notification-history__content" ref={contentRef}>
        <StationAway />
        {asking ? (
          <div className="notification-history__content--state">
            <SkeletonList count={3} label="Loading inbox" />
          </div>
        ) : (
          <>
            {(!current ||
              (error && (chatCards.length === 0 || ownFailure))) && (
              <div className="notification-history__content--state">
                <ErrorState
                  variant="compact"
                  title="Couldn't load the inbox"
                  description={
                    current
                      ? describeReadFailure(error)
                      : 'Connect to this Station to see its inbox.'
                  }
                  onRetry={
                    current && readFailureRetryable(error)
                      ? () => void inbox.retry()
                      : undefined
                  }
                />
              </div>
            )}
            <AwayContext.Provider value={away}>
              <RequestsTogether>
                {chatCards.map(({ key: chat, rows }) => {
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
                      onOpen={onClose}
                      context={context}
                      compactContext={severalStations ? 'with-station' : true}
                      several={several}
                    >
                      {rows.map(({ key, item: entry }) => {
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
                              onOpen={onClose}
                              inlineUndo
                              within={several}
                            />
                          );
                        if (entry.kind === 'unsent')
                          return (
                            <ul key={key} className="needs-list">
                              <UnsentRow
                                message={entry.message}
                                onOpen={onClose}
                              />
                            </ul>
                          );
                        if (entry.kind !== 'request') return null;
                        const { item } = entry;
                        const receipt = receipts.get(key);
                        return (
                          <AttentionCard
                            key={key}
                            item={item}
                            within={name}
                            chatLinked={Boolean(name && href)}
                            gone={goneKeys.has(key)}
                            pendingPairingCount={pendingPairingCount}
                            proposalActions={PluginProposalAttentionActions}
                            context={contextFor.forAttention(item)}
                            compactContext={
                              severalStations ? 'with-station' : true
                            }
                            onOpen={onClose}
                            confirmedDecision={receipt}
                            onDecisionConfirmed={(decision, hadFocus) => {
                              const slot = slots.current.get(key);
                              if (slot)
                                slot.receipt =
                                  decision === 'answered'
                                    ? 'Answer sent.'
                                    : exactDecisionReceipt(decision);
                              if (hadFocus) holdFocus();
                            }}
                            menuItems={
                              snooze.enabled && !receipt
                                ? snoozeMenuItems(
                                    (until) => snooze.attention(item, until),
                                    snooze.pending,
                                  )
                                : []
                            }
                          />
                        );
                      })}
                    </ChatNeeds>
                  );
                })}
              </RequestsTogether>
            </AwayContext.Provider>
            {trouble.length + failingJobs.length > 0 && (
              <TroubleEntries
                rows={trouble}
                jobs={failingJobs}
                now={now}
                inbox={inbox}
                completion={completion}
                snooze={snooze}
                projectNames={projectNames}
                onOpen={onClose}
                inlineUndo
              />
            )}
            {unsentAlone.length > 0 && (
              <ul className="needs-list">
                {unsentAlone.map((message) => (
                  <UnsentRow
                    key={message.id}
                    message={message}
                    onOpen={onClose}
                  />
                ))}
              </ul>
            )}
            {/* After the requests that did come, so it moves none of them. */}
            <div className="notification-history__unavailable">
              <UnavailableAttentionSources
                sources={inbox.unavailableSources}
                onRetry={() => void inbox.retry()}
              />
            </div>
            {listed > shown && (
              <p className="notification-history__more">
                Showing {shown} of {listed} · {openLink}
              </p>
            )}
            {authority && !aboveLoading && newestForYou.length > 0 && (
              <section aria-labelledby="notification-history-for-you">
                <div className="notification-history__updates-heading">
                  <h3 id="notification-history-for-you">For you</h3>
                </div>
                <ul className="needs-list" ref={forYouList}>
                  {newestForYou.map((item) => (
                    <ForYouRow
                      key={item.id}
                      item={item}
                      onOpen={(opened) => {
                        forYou.open(opened);
                        onClose();
                      }}
                    />
                  ))}
                </ul>
              </section>
            )}
            {(inbox.notificationsLoading || aboveLoading) && (
              <div className="notification-history__content--state">
                <SkeletonList
                  count={chatCards.length ? 1 : 3}
                  label="Loading inbox"
                />
              </div>
            )}
            {authority && !aboveLoading && finished.length > 0 && (
              <>
                <div className="notification-history__updates-heading">
                  <h3>Finished</h3>
                  {completable.length > 0 && (
                    <button
                      className="exact-request__link"
                      type="button"
                      onClick={() => {
                        holdFocus();
                        completion.offer(completable, true);
                      }}
                    >
                      Mark these done
                    </button>
                  )}
                </div>
                <ul className="needs-list">
                  {finished.map((item) => (
                    <FinishedEntry
                      key={item.id}
                      notification={item}
                      authority={authority}
                      completion={completion}
                      snooze={snooze}
                      context={contextFor.forNotification(item)}
                      unread={isUnreadUpdate(item, unreadChats)}
                      onOpen={onClose}
                      inlineUndo
                    />
                  ))}
                </ul>
              </>
            )}
            {current &&
              // A member reads neither list; theirs is what is for them.
              (inbox.member
                ? !feed.isError
                : inbox.attentionComplete && inbox.notificationsComplete) &&
              !aboveLoading &&
              !error &&
              !inbox.unavailableSources.length &&
              !chatCards.length &&
              !rest.length &&
              !finished.length &&
              !newestForYou.length && (
                <div className="notification-history__content--state">
                  <Empty
                    variant="compact"
                    label={
                      inbox.member ? MENTIONS_EMPTY.label : 'Nothing needs you'
                    }
                    description={
                      inbox.member
                        ? MENTIONS_EMPTY.description
                        : INBOX_EMPTY_DESCRIPTION
                    }
                  />
                </div>
              )}
          </>
        )}
      </div>
    </>
  );

  if (sheet) {
    return (
      <ResponsiveDialogSurface
        onClose={onClose}
        ariaLabelledBy="notification-history-title"
        layer="dialog"
        overlayClassName="notification-history-overlay responsive-sheet"
        panelClassName="notification-history notification-history--sheet notification-history--with-handle"
      >
        <div
          className="notification-history__sheet-content"
          ref={dropdownRef}
          tabIndex={-1}
        >
          {content}
        </div>
      </ResponsiveDialogSurface>
    );
  }
  // Positioned by its stylesheet, under the toolbar at the window's edge. A
  // named group, not a dialog: it is a non-modal popover over the page.
  return (
    <AnchoredMenu
      role="group"
      aria-labelledby="notification-history-title"
      className="notification-history"
      panelRef={dropdownRef}
      anchorRef={anchorRef}
      layer="--layer-dialog"
      onClose={onClose}
      retainFocus={isDialogTarget}
    >
      {content}
    </AnchoredMenu>
  );
}

/** A dialog the tray opened (a row's details) sits outside it and keeps it open. */
function isDialogTarget(target: Node): boolean {
  return (
    target instanceof Element &&
    target.closest('.responsive-surface-overlay') !== null
  );
}
