import {
  INBOX_SECTION_IDS,
  type InboxSectionId,
} from '@kontourai/station-contracts/device-settings';
import type { GitReadLocation } from '@kontourai/station-sdk';
import { type ComponentProps, memo, useEffect, useState } from 'react';
import { isCurrentInboxItem } from '../../views/home/conversation-read-state';
import { workAttentionCount } from '../../views/home/home-lane-model';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import type { InboxReviewTarget } from '../../views/task-workspace/review/review-types';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { useChatRowDetails } from '../inbox-row/ChatRowDetails';
import { RowArrivalScope } from '../inbox-row/RowArrival';
import { rowProjectMarks } from '../inbox-row/row-project-marks';
import { WorkGroupLabel } from '../inbox-row/WorkGroupLabel';
import { WorkItemFamily } from '../inbox-row/WorkItemFamily';
import { ErrorState } from '../state';
import { InboxRow } from './ChatDockInboxRows';
import { InboxTaskRow } from './InboxTaskRow';
import type { MobileActivityGroup } from './mobile-activity-groups';
import { inboxResolutionId } from './mobile-inbox-selection';
import {
  TaskInboxAttention,
  TaskQuestionsUnavailable,
} from './TaskInboxAttention';
import { useConversationWorkState } from './useConversationWorkState';

type InboxRowProps = ComponentProps<typeof InboxRow>;
const SETTLED_PAGE_SIZE = 20;

/**
 * What a row's Mark done does, decided once: the person's settlement where
 * it reaches the row (synced across their devices), otherwise this device's
 * dismissal (or, for a third-party Session, hiding it on the host). A row
 * already done offers Reopen, which undoes whichever it was.
 */
function inboxRowDone(
  groupId: MobileActivityGroup['id'],
  item: HomeWorkItem,
  conversationId: string | undefined,
  {
    settled,
    pending,
    onSettle,
    onDismiss,
    onRestore,
  }: {
    settled: Readonly<Record<string, string>>;
    pending: boolean;
    onSettle: NonNullable<InboxGroupListProps['onSettle']>;
    onDismiss?: InboxGroupListProps['onDismiss'];
    onRestore?: InboxGroupListProps['onRestore'];
  },
): InboxRowProps['done'] {
  if (groupId === 'dismissed')
    return onRestore
      ? {
          done: true,
          onSelect: (action) => onRestore(item, action),
        }
      : undefined;
  if (conversationId) {
    const isSettled = Object.hasOwn(settled, conversationId);
    return {
      done: isSettled,
      pending,
      onSelect: (action) => onSettle(conversationId, !isSettled, action),
    };
  }
  return onDismiss
    ? {
        done: false,
        onSelect: (action) => onDismiss(item, action),
      }
    : undefined;
}

export type CollapsibleInboxSectionId = InboxSectionId;

export interface InboxGroupListProps {
  requestedDetails?: string | null;
  onConsumeDetails?: () => void;
  groups: MobileActivityGroup[];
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
  /** A search is on: every section is open, so that nothing found is hidden. */
  searching?: boolean;
  /** Sheet chrome: each group label says how many ("Needs you · 2"). */
  showGroupCounts?: boolean;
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
}

/** Snoozed and settled ("Earlier") work renders as the slim one-line row. */
const SLIM_GROUPS: ReadonlySet<MobileActivityGroup['id']> = new Set([
  'snoozed',
  'earlier',
]);

/**
 * Memoized: its host re-renders for the search field on every key, while the
 * rows follow the deferred query, so a render with the same groups and stable
 * row actions skips the whole list.
 */
export const InboxGroupList = memo(function InboxGroupList({
  groups,
  idPrefix,
  activeChatSessionId,
  now,
  collapsible,
  searching = false,
  showGroupCounts = false,
  onActivate,
  onOpenTaskQuestions,
  onOpenTaskReview,
  onReviewChecks,
  actionsOnHold = false,
  onSelectRow,
  onHoldRow,
  selectedIds,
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
  agents,
  gitLocationByThreadId,
  projectNames,
  projectAccentBySlug,
  projectIconBySlug,
  chrome,
  actionsInDetails,
  workFacts,
}: InboxGroupListProps) {
  const rowDetails = useChatRowDetails();
  const [expandedFamilies, setExpandedFamilies] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const resolutionState = useConversationWorkState();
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
  /**
   * The rows a group actually renders, including the current row beyond page
   * one. A collapsed section still shows the open chat's row under its
   * header, so the chat on screen is never hidden from the list.
   */
  const reachableItems = (group: MobileActivityGroup): HomeWorkItem[] =>
    group.older?.length
      ? olderShown.has(group.id)
        ? [...group.items, ...group.older]
        : [
            ...group.items,
            ...group.older.filter((item) => holdsCurrent(group, item)),
          ]
      : group.items;
  const folds = searching ? undefined : collapsible;
  const renderedItems = (group: MobileActivityGroup): HomeWorkItem[] => {
    const collapsed =
      folds && group.id !== 'dismissed' && folds.sections[group.id] === false;
    const reachable = reachableItems(group);
    if (collapsed) return reachable.filter((item) => holdsCurrent(group, item));
    if (group.id === 'earlier' || group.id === 'settled')
      return reachable.filter(
        (item, index) =>
          index < settledVisibleCount || holdsCurrent(group, item),
      );
    return reachable;
  };
  // A sheet belongs to a row that is on screen. Once its row is gone
  // (collapsed, folded away, discarded, snoozed) the open state is cleared,
  // so the sheet cannot reopen unprompted when the row comes back.
  const rowRendered = (rowId: string | null) =>
    rowId !== null &&
    groups.some((group) =>
      renderedItems(group).some(
        (item) =>
          item.id === rowId ||
          group.childrenById?.get(item.id)?.some((child) => child.id === rowId),
      ),
    );
  const detailsRowRendered = rowRendered(detailsFor);
  const swipedRowRendered = rowRendered(swipedFor);
  useEffect(() => {
    if (detailsFor !== null && !detailsRowRendered) setDetailsFor(null);
  }, [detailsFor, detailsRowRendered]);
  useEffect(() => {
    if (swipedFor !== null && !swipedRowRendered) setSwipedFor(null);
  }, [swipedFor, swipedRowRendered]);
  const renderItem = (group: MobileActivityGroup, item: HomeWorkItem) => {
    const facts = workFacts?.get(item.id);
    const conversationId = inboxResolutionId(
      item,
      facts,
      resolutionState.supported,
    );
    const done = inboxRowDone(group.id, item, conversationId, {
      settled: resolutionState.settled,
      pending: resolutionState.change.isPending,
      // A host without its own (and its Undo) settles directly.
      onSettle:
        onSettle ??
        ((id, settledNow) =>
          resolutionState.change.mutate({
            conversationId: id,
            settled: settledNow,
          })),
      onDismiss,
      onRestore,
    });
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
    if (item.kind === 'task') {
      const pending =
        resolutionState.taskInboxScope &&
        item.lifecycleLabel === 'Needs attention';
      const row = {
        ...project,
        chrome,
        onHoldRow,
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
        pending &&
        local &&
        facts?.taskAttention &&
        !selectedIds &&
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
          preview={Boolean(resolutionState.taskInboxScope)}
          onOpenTaskQuestions={
            (group.id === 'needsYou' || group.id === 'pinned') &&
            local &&
            !selectedIds
              ? onOpenTaskQuestions
              : undefined
          }
        />
      );
    }
    return (
      <InboxRow
        key={item.id}
        {...project}
        rowDetails={rowDetails}
        compact
        onCloseChat={canCloseChat?.(item) ? onCloseChat : undefined}
        actionsOnHold={actionsOnHold}
        onSelectRow={onSelectRow}
        onHoldRow={onHoldRow}
        selectedIds={selectedIds}
        inlineApproval={group.id === 'needsYou' || group.id === 'pinned'}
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
        agents={agents}
        chrome={chrome}
        actionsInDetails={actionsInDetails}
        facts={facts}
        detailsOpen={detailsFor === item.id}
        onDetailsOpenChange={(open) => setDetailsFor(open ? item.id : null)}
        size={
          !rowDetails && !actionsOnHold && SLIM_GROUPS.has(group.id)
            ? 'slim'
            : 'card'
        }
        gitLocation={
          gitLocationByThreadId?.get(
            item.orchestrationThreadId ?? item.chatSessionId ?? '',
          ) ?? undefined
        }
      />
    );
  };
  const renderRow = (group: MobileActivityGroup, item: HomeWorkItem) => (
    <WorkItemFamily
      key={item.id}
      root={item}
      members={group.childrenById?.get(item.id)}
      now={now}
      forceExpanded={group.childrenById?.get(item.id)?.some(isCurrent)}
      expanded={expandedFamilies.has(item.id)}
      onExpandedChange={(open) =>
        setExpandedFamilies((previous) => {
          const next = new Set(previous);
          if (open) next.add(item.id);
          else next.delete(item.id);
          return next;
        })
      }
      onMembersHidden={() => {
        if (
          group.childrenById
            ?.get(item.id)
            ?.some((child) => child.id === detailsFor)
        )
          setDetailsFor(null);
      }}
      renderRow={(member) => renderItem(group, member)}
    />
  );
  const isGroupExpanded = (group: MobileActivityGroup) =>
    group.id === 'dismissed' || folds?.sections[group.id] !== false;
  const savedOrder = collapsible?.order ?? [];
  const orderWithPin: readonly InboxSectionId[] = savedOrder.includes('pinned')
    ? savedOrder
    : ['pinned', ...savedOrder];
  const sectionOrder = [
    ...new Set([
      ...orderWithPin,
      ...groups.flatMap((group) =>
        group.id === 'dismissed' ? [] : [group.id],
      ),
      ...INBOX_SECTION_IDS,
    ]),
  ];
  const shelfRank = (group: MobileActivityGroup) =>
    group.id === 'pinned'
      ? -1
      : !collapsible?.order?.length &&
          (group.id === 'earlier' ||
            (group.id === 'settled' && resolutionState.supported))
        ? 2
        : isGroupExpanded(group)
          ? 0
          : 1;
  const visibleGroups = groups
    .filter((group) => group.items.length > 0 || Boolean(group.older?.length))
    .sort(
      (left, right) =>
        shelfRank(left) - shelfRank(right) ||
        (left.id === 'dismissed'
          ? sectionOrder.length
          : sectionOrder.indexOf(left.id)) -
          (right.id === 'dismissed'
            ? sectionOrder.length
            : sectionOrder.indexOf(right.id)),
    );
  const peersOf = (group: MobileActivityGroup) =>
    visibleGroups.filter(
      (peer) =>
        peer.id !== 'dismissed' &&
        peer.id !== 'pinned' &&
        isGroupExpanded(peer) === isGroupExpanded(group),
    );
  const moveSection = (group: MobileActivityGroup, offset: -1 | 1) => {
    if (group.id === 'dismissed') return;
    const peers = peersOf(group);
    const adjacent = peers[peers.indexOf(group) + offset];
    if (!adjacent || adjacent.id === 'dismissed') return;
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
      {visibleGroups.map((group) => {
        const collapsibleId: CollapsibleInboxSectionId | null =
          folds && group.id !== 'dismissed' ? group.id : null;
        const isExpanded = isGroupExpanded(group);
        // Whether a count shows is this host's choice (`showGroupCounts`, and
        // a collapsed Snoozed always says how many it hides); how it reads is
        // the shared label's: "Snoozed · 2", visible text, never a badge.
        const count =
          !isExpanded ||
          group.id === 'dismissed' ||
          resolutionState.supported ||
          (collapsible && group.id === 'snoozed') ||
          showGroupCounts
            ? group.id === 'needsYou'
              ? workAttentionCount(
                  group.items,
                  now,
                  group.childrenById,
                  workFacts,
                )
              : group.items.length + (group.older?.length ?? 0)
            : undefined;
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
              <h3 id={labelId} className="chat-dock-inbox__group-label">
                {label}
              </h3>
            )}

            {renderedItems(group).map((item) => renderRow(group, item))}
            {isExpanded &&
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
            {isExpanded &&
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
                        Math.max(count, group.items.length + SETTLED_PAGE_SIZE),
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
      })}
    </RowArrivalScope>
  );
});
