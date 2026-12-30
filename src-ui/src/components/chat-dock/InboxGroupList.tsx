import type { NeedsYou } from '@kontourai/station-contracts/attention';
import {
  INBOX_SECTION_IDS,
  type InboxSectionId,
} from '@kontourai/station-contracts/device-settings';
import type { GitReadLocation } from '@kontourai/station-sdk';
import {
  type ComponentProps,
  memo,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { chatDraftsStore } from '../../contexts/chat-drafts-store';
import { isCurrentInboxItem } from '../../views/home/conversation-read-state';
import { workAttentionCount } from '../../views/home/home-lane-model';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { workRequestIds } from '../../views/home/work-needs-you';
import { openQuestions } from '../../views/home/work-status';
import type { InboxReviewTarget } from '../../views/task-workspace/review/review-types';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { useChatRowDetails } from '../inbox-row/ChatRowDetails';
import { RowArrivalScope } from '../inbox-row/RowArrival';
import { rowProjectMarks } from '../inbox-row/row-project-marks';
import { WorkGroupLabel } from '../inbox-row/WorkGroupLabel';
import { WorkItemFamily } from '../inbox-row/WorkItemFamily';
import { LazyBoundary } from '../LazyBoundary';
import { ErrorState, SkeletonList } from '../state';
import { InboxRow } from './ChatDockInboxRows';
import type { ChatMapOptions } from './chatMapModel';
import { InboxTaskRow } from './InboxTaskRow';
import {
  keepOpenRowInPlace,
  type MobileActivityGroup,
} from './mobile-activity-groups';
import {
  TaskInboxAttention,
  TaskQuestionsUnavailable,
} from './TaskInboxAttention';
import { useConversationWorkState } from './useConversationWorkState';
import { useInboxRowDone } from './useInboxRowDone';

const loadChatMap = () => import('./ChatMap');

type InboxRowProps = ComponentProps<typeof InboxRow>;
const SETTLED_PAGE_SIZE = 20;

export type CollapsibleInboxSectionId = InboxSectionId;

/** A section of the person's own order, which can be folded and moved. */
const isSection = (
  group: MobileActivityGroup,
): group is MobileActivityGroup & { id: InboxSectionId } =>
  group.id !== 'dismissed' && group.id !== 'unsorted';

export interface InboxGroupListProps {
  requestedDetails?: string | null;
  onConsumeDetails?: () => void;
  groups: MobileActivityGroup[];
  map?: ChatMapOptions;
  /** Namespace for the group-label element ids (two hosts, one document). */
  idPrefix: string;
  activeChatSessionId: string | null;
  now: number;
  /**
   * Desktop chrome: the snoozed/earlier sections toggle collapsed, persisted
   * by the host. Absent (sheet chrome) renders plain labeled groups.
   */
  collapsible?: {
    sections: Partial<Record<CollapsibleInboxSectionId, boolean>>;
    onToggle: (id: CollapsibleInboxSectionId) => void;
    order?: readonly InboxSectionId[];
    onReorder?: (order: InboxSectionId[]) => void;
  };
  onCloseChat?: InboxRowProps['onCloseChat'];
  canCloseChat?: (item: HomeWorkItem) => boolean;
  onActivate: (item: HomeWorkItem) => void;
  onOpenTaskQuestions?: (item: HomeWorkItem, question?: string) => void;
  onOpenTaskReview?: (item: HomeWorkItem, target?: InboxReviewTarget) => void;
  onReviewChecks?: (
    item: HomeWorkItem,
    version: string,
    action: HTMLButtonElement,
  ) => void;
  actionsOnHold?: boolean;
  onSelectRow?: (item: HomeWorkItem) => void;
  onHoldRow?: (item: HomeWorkItem) => void;
  selectedIds?: ReadonlySet<string> | null;
  onSelectionPruned?: (remaining: Set<string>) => void;
  onSnoozeWake: InboxRowProps['onSnoozeWake'];
  /**
   * Mark done on this device (a dismissal, or hiding a third-party Session
   * on the host): the row's Mark done where the person's settlement does not
   * reach it. Absent, such rows offer no Mark done.
   */
  onDismiss?: (item: HomeWorkItem, action: HTMLButtonElement) => void;
  /** Reopen a row marked done that way. */
  onRestore?: (item: HomeWorkItem, action: HTMLButtonElement) => void;
  /** Mark done (or Reopen) through the person's settlement. */
  onSettle?: (
    conversationId: string,
    settled: boolean,
    action: HTMLButtonElement,
  ) => void;
  swipeActions?: boolean;
  onDraftDiscarded?: InboxRowProps['onDraftDiscarded'];
  onRename?: InboxRowProps['onRename'];
  canRename?: (item: HomeWorkItem) => boolean;
  canDelete?: (item: HomeWorkItem) => boolean;
  onDelete?: InboxRowProps['onDelete'];
  /** Live agent catalog for the rows' leading icons — see `InboxRowProps`. */
  agents?: InboxRowProps['agents'];
  /**
   * Local session git locations by thread id — the host's session
   * records, passed once. Rows resolve their own `gitLocation` from their
   * `orchestrationThreadId`; a row that resolves nothing gets no git
   * section (see `InboxRowProps.gitLocation`). Must be referentially stable
   * across renders for the same reason `agents` is.
   */
  gitLocationByThreadId?: ReadonlyMap<string, GitReadLocation>;
  /**
   * Project accents by slug (`useProjectAccents`). Rows resolve their own
   * `projectAccent` through `rowProjectMarks`. Referentially stable, like
   * the other shared props.
   */
  projectNames?: ReadonlyMap<string, string>;
  projectAccentBySlug?: ReadonlyMap<string, string>;
  /** Project icons by slug (`useProjectIcons`), resolved like the accents. */
  projectIconBySlug?: ReadonlyMap<string, string>;
  /** See `InboxRowProps.chrome`. */
  chrome?: InboxRowProps['chrome'];
  actionsInDetails?: InboxRowProps['actionsInDetails'];
  /**
   * Status facts by item id (`buildWorkFacts`), the host's session and chat
   * records read once. Referentially stable, like the other shared props.
   */
  workFacts?: WorkFactsById;
  /** What needs the person, by the bell: the heading's number. */
  needs?: NeedsYou;
  /**
   * The desktop list's rows: one line each in a low dock, two where there is
   * room. Absent, the phone's rows.
   */
  /** Search results: a row is met without its section's heading. */
  searching?: boolean;
  /**
   * Once in the first heading: what a filter hides and the age of saved rows.
   * Referentially stable, like the other shared props.
   */
  headNote?: ReactNode;
  /** The next page of chats from the host, while there is one. */
  more?: { loaded: number; load: () => void };
}

/**
 * The end of a section that has more: reaching it by scrolling (or by moving
 * the focus down) shows the next rows. Keyed by how many show, so a page that
 * leaves the end in view asks for the next one.
 */
function SectionContinues({ onReached }: { onReached: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  const reached = useRef(onReached);
  reached.current = onReached;
  useEffect(() => {
    if (!end.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) reached.current();
      },
      {
        root: end.current.closest(
          '.chat-dock-inbox__scroll, .mobile-inbox__list',
        ),
        rootMargin: '0px 0px 240px',
      },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, []);
  return <div ref={end} className="chat-dock-inbox__continues" />;
}

/** The chats with unsent composer text here, as one value that is the same until one joins or leaves. */
const unsentTextKeys = () =>
  JSON.stringify(
    Object.keys(chatDraftsStore.getSnapshot())
      .filter((key) => chatDraftsStore.hasDraft(key))
      .sort(),
  );

/**
 * Memoized: its host re-renders for the search field on every key, while the
 * rows follow the deferred query, so a render with the same groups and stable
 * row actions skips the whole list.
 */
export const InboxGroupList = memo(function InboxGroupList({
  groups: currentGroups,
  map,
  idPrefix,
  activeChatSessionId,
  now,
  collapsible,
  onActivate,
  onOpenTaskQuestions,
  onOpenTaskReview,
  onReviewChecks,
  actionsOnHold = false,
  onSelectRow,
  onHoldRow,
  selectedIds,
  onSelectionPruned,
  requestedDetails,
  onConsumeDetails,
  onSnoozeWake,
  onDismiss,
  onRestore,
  onSettle,
  onCloseChat,
  canCloseChat,
  swipeActions,
  onDraftDiscarded,
  onRename,
  canRename,
  canDelete,
  onDelete,
  agents,
  gitLocationByThreadId,
  projectNames,
  projectAccentBySlug,
  projectIconBySlug,
  chrome,
  actionsInDetails,
  workFacts,
  needs,
  searching = false,
  headNote,
  more,
}: InboxGroupListProps) {
  const rowDetails = useChatRowDetails();
  const [expandedFamilies, setExpandedFamilies] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const resolutionState = useConversationWorkState();
  const rowDone = useInboxRowDone({ onSettle, onDismiss, onRestore });
  const [settledVisibleCount, setSettledVisibleCount] =
    useState(SETTLED_PAGE_SIZE);
  // Shelves whose rows past the recency window the person asked to see.
  const [olderShown, setOlderShown] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Owned here, by item id, so the sheet outlives the row's remount when
  // the item moves to another lane.
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  useEffect(() => {
    if (requestedDetails) {
      setDetailsFor(requestedDetails);
      onConsumeDetails?.();
    }
  }, [requestedDetails, onConsumeDetails]);
  const [swipedFor, setSwipedFor] = useState<string | null>(null);
  const isCurrent = (item: HomeWorkItem) =>
    isCurrentInboxItem(item, activeChatSessionId);
  /** The row holds the open chat itself or, folded under it, as a member. */
  const holdsCurrent = (group: MobileActivityGroup, item: HomeWorkItem) =>
    isCurrent(item) ||
    Boolean(group.childrenById?.get(item.id)?.some(isCurrent));
  const justFinished = useRef(new Set<string>());
  const groups = keepOpenRowInPlace(
    currentGroups,
    justFinished.current,
    holdsCurrent,
  );
  const withUnsentText = useSyncExternalStore(
    chatDraftsStore.subscribe,
    unsentTextKeys,
    () => '',
  );
  const unsent = useMemo(
    () => new Set<string>(JSON.parse(withUnsentText || '[]')),
    [withUnsentText],
  );
  /** Text waits in this begun chat's composer: the row's "Unsent draft" mark. */
  const hasUnsentText = (item: HomeWorkItem) =>
    item.lifecycleLabel !== 'Draft' &&
    item.chatSessionId !== undefined &&
    unsent.has(item.chatSessionId);
  /**
   * Rows that folding never hides: the open chat, and a begun chat with
   * unsent text. A snoozed chat was put away on purpose, text and all.
   */
  const staysInView = (group: MobileActivityGroup, item: HomeWorkItem) =>
    holdsCurrent(group, item) ||
    (group.id !== 'snoozed' &&
      (hasUnsentText(item) ||
        Boolean(group.childrenById?.get(item.id)?.some(hasUnsentText))));
  /**
   * The rows a group actually renders. Those that stay in view are there
   * beyond page one too, and under a collapsed section's header.
   */
  const reachableItems = (group: MobileActivityGroup): HomeWorkItem[] =>
    group.older?.length
      ? olderShown.has(group.id)
        ? [...group.items, ...group.older]
        : [
            ...group.items,
            ...group.older.filter((item) => staysInView(group, item)),
          ]
      : group.items;
  const folds = searching ? undefined : collapsible;
  const renderedItems = (group: MobileActivityGroup): HomeWorkItem[] => {
    if (map) return [...group.items, ...(group.older ?? [])];
    const collapsed =
      folds && isSection(group) && folds.sections[group.id] === false;
    const reachable = reachableItems(group);
    if (collapsed) return reachable.filter((item) => staysInView(group, item));
    if (group.id === 'earlier' || group.id === 'settled')
      return reachable.filter(
        (item, index) =>
          index < settledVisibleCount || staysInView(group, item),
      );
    return reachable;
  };
  // The same rows drive the disclosures, selection, swipe and Details.
  const visibleIds = new Set<string>();
  const autoOpened: string[] = [];
  const rows = new Map(
    groups.map((group) => {
      const families = renderedItems(group).map((root) => {
        const members = group.childrenById?.get(root.id) ?? [];
        const needsYou = workAttentionCount(members, now, undefined, workFacts);
        const required =
          needsYou > 0 ||
          members.some(
            (member) =>
              isCurrent(member) ||
              (group.id !== 'snoozed' && hasUnsentText(member)),
          );
        const expanded = expandedFamilies.has(root.id);
        const open = Boolean(map) || required || expanded;
        if (!map && required && !expanded) autoOpened.push(root.id);
        visibleIds.add(root.id);
        if (open) for (const member of members) visibleIds.add(member.id);
        return { root, members, needsYou, open, required };
      });
      return [group, families] as const;
    }),
  );
  // An automatically opened family stays open after the request is answered.
  useEffect(() => {
    if (autoOpened.length)
      setExpandedFamilies((prior) => new Set([...prior, ...autoOpened]));
  }, [autoOpened]);
  // Forget hidden choices before the tray can act, even if the rows return.
  useLayoutEffect(() => {
    if (!selectedIds?.size || !onSelectionPruned) return;
    const remaining = new Set(
      [...selectedIds].filter((id) => visibleIds.has(id)),
    );
    if (remaining.size !== selectedIds.size) onSelectionPruned(remaining);
  }, [selectedIds, visibleIds, onSelectionPruned]);
  const detailsRowRendered = detailsFor !== null && visibleIds.has(detailsFor);
  const swipedRowRendered = swipedFor !== null && visibleIds.has(swipedFor);
  useEffect(() => {
    if (detailsFor !== null && !detailsRowRendered) setDetailsFor(null);
  }, [detailsFor, detailsRowRendered]);
  useEffect(() => {
    if (swipedFor !== null && !swipedRowRendered) setSwipedFor(null);
  }, [swipedFor, swipedRowRendered]);
  const renderItem = (
    group: MobileActivityGroup,
    item: HomeWorkItem,
    mapNode?: InboxRowProps['mapNode'],
  ) => {
    const facts = workFacts?.get(item.id);
    const done = rowDone(group.id, item, facts);
    const local =
      !item.environmentId &&
      !facts?.station &&
      facts?.hostDetails !== false &&
      item.delegationEnvironmentKind !== 'peer';
    const project = !local
      ? {}
      : {
          ...rowProjectMarks(item, projectAccentBySlug, projectIconBySlug),
          projectName: item.projectSlug
            ? projectNames?.get(item.projectSlug)
            : undefined,
        };
    const swipe = {
      swipeOpen: swipedFor === item.id,
      onSwipeOpenChange: (open: boolean) =>
        setSwipedFor((current) =>
          open ? item.id : current === item.id ? null : current,
        ),
    };
    // The section's name, where the person reads it with the row.
    const heading =
      searching || group.id === 'pinned' ? undefined : group.label;
    // A chat and the chats folded into it can each ask something.
    const questions = [
      item,
      ...(group.childrenById?.get(item.id) ?? []),
    ].reduce((sum, { id }) => sum + openQuestions(workFacts?.get(id)), 0);
    const snoozedUntil = group.until?.get(item.id);
    if (item.kind === 'task') {
      const pending =
        resolutionState.taskInboxScope &&
        item.lifecycleLabel === 'Needs attention';
      const row = {
        ...project,
        mapNode,
        chrome,
        agents,
        heading,
        questions,
        snoozedUntil,
        onHoldRow:
          mapNode && chrome === 'touch'
            ? () => setDetailsFor(item.id)
            : onHoldRow,
        onSelectRow,
        selectedIds,
        detailsOpen: detailsFor === item.id,
        onDetailsOpenChange: (open: boolean) =>
          setDetailsFor(open ? item.id : null),
        item,
        now,
        facts,
        onActivate,
        onSnoozeWake: group.id === 'dismissed' ? undefined : onSnoozeWake,
        isSnoozed: group.id === 'snoozed',
        done: pending && group.id !== 'dismissed' ? undefined : done,
      };
      if (
        !mapNode &&
        pending &&
        local &&
        facts?.taskAttention &&
        group.id !== 'dismissed'
      ) {
        return (
          <TaskInboxAttention
            key={JSON.stringify([
              resolutionState.taskInboxScope,
              item.id,
              'createdAt' in facts.taskAttention
                ? facts.taskAttention.createdAt
                : facts.taskAttention.version,
              facts.taskAttention.kind,
            ])}
            row={row}
            attention={facts.taskAttention}
            onOpenTaskQuestions={onOpenTaskQuestions}
            onOpenTaskReview={onOpenTaskReview}
            onReviewChecks={onReviewChecks}
            {...swipe}
          />
        );
      }
      return (
        <InboxTaskRow
          {...row}
          onOpenTaskQuestions={
            (group.id === 'needsYou' || group.id === 'pinned') && local
              ? onOpenTaskQuestions
              : undefined
          }
        />
      );
    }
    return (
      <InboxRow
        key={item.id}
        mapNode={mapNode}
        {...project}
        rowDetails={rowDetails}
        heading={heading}
        questions={questions}
        snoozedUntil={snoozedUntil}
        compact
        onCloseChat={canCloseChat?.(item) ? onCloseChat : undefined}
        actionsOnHold={actionsOnHold}
        onSelectRow={onSelectRow}
        onHoldRow={onHoldRow}
        selectedIds={selectedIds}
        inlineApproval={
          !mapNode && (group.id === 'needsYou' || group.id === 'pinned')
        }
        item={item}
        isCurrent={isCurrent(item)}
        isSnoozed={group.id === 'snoozed'}
        now={now}
        onActivate={onActivate}
        onSnoozeWake={group.id === 'dismissed' ? undefined : onSnoozeWake}
        done={done}
        swipeActions={swipeActions}
        {...swipe}
        onDraftDiscarded={onDraftDiscarded}
        onRename={canRename?.(item) ? onRename : undefined}
        onDelete={canDelete?.(item) ? onDelete : undefined}
        agents={agents}
        chrome={chrome}
        actionsInDetails={actionsInDetails}
        facts={facts}
        detailsOpen={detailsFor === item.id}
        onDetailsOpenChange={(open) => setDetailsFor(open ? item.id : null)}
        gitLocation={
          gitLocationByThreadId?.get(
            item.orchestrationThreadId ?? item.chatSessionId ?? '',
          ) ?? undefined
        }
      />
    );
  };
  const toggleFamily = (id: string) =>
    setExpandedFamilies((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const isGroupExpanded = (group: MobileActivityGroup) =>
    !isSection(group) || folds?.sections[group.id] !== false;
  const savedOrder = collapsible?.order ?? [];
  const orderWithPin: readonly InboxSectionId[] = savedOrder.includes('pinned')
    ? savedOrder
    : ['pinned', ...savedOrder];
  const sectionOrder = [
    ...new Set([
      ...orderWithPin,
      ...groups.flatMap((group) => (isSection(group) ? [group.id] : [])),
      ...INBOX_SECTION_IDS,
    ]),
  ];
  const shelfRank = (group: MobileActivityGroup) =>
    group.id === 'pinned' || group.id === 'unsorted'
      ? -1
      : !collapsible?.order?.length &&
          (group.id === 'earlier' ||
            (group.id === 'settled' && resolutionState.supported))
        ? 2
        : isGroupExpanded(group)
          ? 0
          : 1;
  const place = (group: MobileActivityGroup) =>
    isSection(group)
      ? sectionOrder.indexOf(group.id)
      : group.id === 'unsorted'
        ? -1
        : sectionOrder.length;
  const visibleGroups = groups
    .filter((group) => group.items.length > 0 || Boolean(group.older?.length))
    .sort(
      (left, right) =>
        shelfRank(left) - shelfRank(right) || place(left) - place(right),
    );
  const peersOf = (group: MobileActivityGroup) =>
    visibleGroups.filter(
      (peer) =>
        isSection(peer) &&
        peer.id !== 'pinned' &&
        isGroupExpanded(peer) === isGroupExpanded(group),
    );
  const moveSection = (group: MobileActivityGroup, offset: -1 | 1) => {
    if (!isSection(group)) return;
    const peers = peersOf(group);
    const adjacent = peers[peers.indexOf(group) + offset];
    if (!adjacent || !isSection(adjacent)) return;
    const order = [...sectionOrder];
    const from = order.indexOf(group.id);
    const to = order.indexOf(adjacent.id);
    [order[from], order[to]] = [order[to], order[from]];
    collapsible?.onReorder?.(order);
  };
  // Collapsed shelves dock at the bottom below expanded work. With nothing
  // expanded there is nothing to dock below, so they stack from the top
  // rather than leaving the list empty above them.
  const firstCollapsed = visibleGroups.some(isGroupExpanded)
    ? visibleGroups.find((group) => !isGroupExpanded(group))
    : undefined;
  // The list goes on by itself at the end of a section, and says when that is
  // all. Without an observer (an old engine) the buttons below are the way on.
  const continues = typeof IntersectionObserver !== 'undefined';
  const total = (group: MobileActivityGroup) =>
    group.items.length + (group.older?.length ?? 0);
  const remaining = (group: MobileActivityGroup) =>
    total(group) - rows.get(group)!.length;
  const continueSection = (group: MobileActivityGroup) => {
    if (group.id === 'earlier' || group.id === 'settled')
      setSettledVisibleCount((count) => count + SETTLED_PAGE_SIZE);
    if (group.older?.length && settledVisibleCount >= group.items.length)
      setOlderShown((shown) => new Set(shown).add(group.id));
  };
  const hasTasks = visibleGroups.some((group) =>
    [...group.items, ...(group.older ?? [])].some(
      (item) => item.kind === 'task',
    ),
  );
  const everything = visibleGroups.reduce(
    (sum, group) => sum + total(group),
    0,
  );
  return (
    <RowArrivalScope>
      {resolutionState.taskInboxScope &&
        workFacts &&
        Array.from(workFacts.values()).some(
          (facts) => facts.taskQuestionsUnavailable,
        ) && <TaskQuestionsUnavailable />}
      {resolutionState.query.isError && (
        <ErrorState
          variant="compact"
          title="Conversation resolution unavailable"
          action={
            <Button
              variant="secondary"
              onClick={() => void resolutionState.query.refetch()}
            >
              Retry
            </Button>
          }
        />
      )}
      {map && headNote}
      {map ? (
        <LazyBoundary
          load={loadChatMap}
          shareAcrossMounts
          surface={{ id: 'chat-map', label: 'Chats map' }}
          pending={<SkeletonList label="Loading map" count={3} />}
          componentProps={{
            options: map,
            groups,
            workFacts,
            projectNames,
            now,
            renderItem,
            onActivate,
          }}
        />
      ) : (
        visibleGroups.map((group) => {
          const collapsibleId: CollapsibleInboxSectionId | null =
            folds && isSection(group) ? group.id : null;
          const isExpanded = isGroupExpanded(group);
          // The bell's number for these chats, so that this heading, the bell and
          // the button that opens the list never disagree.
          const count =
            group.id !== 'needsYou'
              ? group.items.length + (group.older?.length ?? 0)
              : needs?.known
                ? needs.chatsOf(
                    group.items
                      .flatMap((item) => [
                        item,
                        ...(group.childrenById?.get(item.id) ?? []),
                      ])
                      .flatMap((item) =>
                        workRequestIds(item, workFacts?.get(item.id)),
                      ),
                  ) || undefined
                : workAttentionCount(
                    group.items,
                    now,
                    group.childrenById,
                    workFacts,
                  );
          const label = <WorkGroupLabel label={group.label} count={count} />;
          const labelId = `${idPrefix}-${group.id}`;

          return (
            <section
              key={group.id}
              className={`chat-dock-inbox__group${!isExpanded ? ' chat-dock-inbox__group--collapsed' : ''}${group === firstCollapsed ? ' chat-dock-inbox__group--shelf-start' : ''}`}
              aria-labelledby={labelId}
            >
              {collapsibleId ? (
                <div className="chat-dock-inbox__section-header">
                  <DisclosureToggle
                    id={labelId}
                    className="chat-dock-inbox__section-toggle"
                    expanded={isExpanded}
                    onToggle={() => collapsible!.onToggle(collapsibleId)}
                  >
                    {label}
                  </DisclosureToggle>
                  {group === visibleGroups[0] && headNote}
                  {group.id !== 'pinned' &&
                    collapsible?.onReorder &&
                    peersOf(group).length > 1 && (
                      <ActionOverflowMenu
                        label={`Arrange ${group.label} section`}
                        actions={[
                          {
                            key: 'up',
                            label: 'Move up',
                            disabled: peersOf(group).indexOf(group) === 0,
                            onSelect: () => moveSection(group, -1),
                          },
                          {
                            key: 'down',
                            label: 'Move down',
                            disabled: peersOf(group).at(-1) === group,
                            onSelect: () => moveSection(group, 1),
                          },
                        ]}
                      />
                    )}
                </div>
              ) : (
                <div className="chat-dock-inbox__section-header">
                  <h3
                    id={labelId}
                    className={
                      group.id === 'unsorted'
                        ? 'sr-only'
                        : 'chat-dock-inbox__group-label'
                    }
                  >
                    {label}
                  </h3>
                  {group === visibleGroups[0] && headNote}
                </div>
              )}

              {rows
                .get(group)!
                .map(({ root, members, needsYou, open, required }) => (
                  <WorkItemFamily
                    key={root.id}
                    root={root}
                    members={members}
                    needsYou={needsYou}
                    open={open}
                    onToggle={
                      required ? undefined : () => toggleFamily(root.id)
                    }
                    renderRow={(member) => renderItem(group, member)}
                  />
                ))}
              {continues && isExpanded && remaining(group) > 0 && (
                <SectionContinues
                  key={`${settledVisibleCount}:${olderShown.has(group.id)}`}
                  onReached={() => continueSection(group)}
                />
              )}
              {!continues &&
                isExpanded &&
                (group.id === 'earlier' || group.id === 'settled') &&
                settledVisibleCount < reachableItems(group).length && (
                  <Button
                    variant="ghost"
                    className="chat-dock-inbox__show-more"
                    aria-label="Show more earlier chats and tasks"
                    onClick={(event) => {
                      const container = event.currentTarget.closest('section');
                      const previous = new Set(
                        container?.querySelectorAll('.chat-dock-inbox__item'),
                      );
                      const lastPage =
                        settledVisibleCount + SETTLED_PAGE_SIZE >=
                        group.items.length;
                      const restoreFocus =
                        document.activeElement === event.currentTarget;
                      setSettledVisibleCount(
                        (count) => count + SETTLED_PAGE_SIZE,
                      );
                      if (lastPage && restoreFocus)
                        requestAnimationFrame(() => {
                          Array.from(
                            container?.querySelectorAll<HTMLButtonElement>(
                              '.chat-dock-inbox__item',
                            ) ?? [],
                          )
                            .find((row) => !previous.has(row))
                            ?.focus();
                        });
                    }}
                  >
                    Show more
                  </Button>
                )}
              {!continues &&
                isExpanded &&
                Boolean(group.older?.length) &&
                !olderShown.has(group.id) &&
                (group.id !== 'settled' ||
                  settledVisibleCount >= group.items.length) && (
                  <Button
                    variant="ghost"
                    className="chat-dock-inbox__show-more"
                    aria-label={`Show ${group.older!.length} older ${group.label} ${group.older!.length === 1 ? 'item' : 'items'}`}
                    onClick={(event) => {
                      const container = event.currentTarget.closest('section');
                      const previous = new Set(
                        container?.querySelectorAll('.chat-dock-inbox__item'),
                      );
                      const restoreFocus =
                        document.activeElement === event.currentTarget;
                      setOlderShown((shown) => new Set(shown).add(group.id));
                      // The first page of older rows shows at once.
                      if (group.id === 'settled')
                        setSettledVisibleCount((count) =>
                          Math.max(
                            count,
                            group.items.length + SETTLED_PAGE_SIZE,
                          ),
                        );
                      if (restoreFocus)
                        requestAnimationFrame(() => {
                          Array.from(
                            container?.querySelectorAll<HTMLButtonElement>(
                              '.chat-dock-inbox__item',
                            ) ?? [],
                          )
                            .find((row) => !previous.has(row))
                            ?.focus();
                        });
                    }}
                  >
                    Show older
                  </Button>
                )}
            </section>
          );
        })
      )}
      {more && typeof IntersectionObserver !== 'undefined' && (
        <SectionContinues key={more.loaded} onReached={more.load} />
      )}
      {continues &&
        !more &&
        everything > SETTLED_PAGE_SIZE &&
        visibleGroups.every(
          (group) => isGroupExpanded(group) && remaining(group) === 0,
        ) && (
          <p className="chat-list-note" data-end="">
            That's all {everything} {hasTasks ? 'chats and Tasks' : 'chats'}.
          </p>
        )}
    </RowArrivalScope>
  );
});
