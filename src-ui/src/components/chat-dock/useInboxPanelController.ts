import { linkedPullRequestMatches } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { InboxStatusFilter } from '@kontourai/station-contracts/device-settings';
import {
  type RefObject,
  useCallback,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { migrateSnoozeKeys } from '../../utils/activity-snooze-store';
import { migrateInboxDismissals } from '../../utils/inbox-dismissal-store';
import { migrateInboxPins } from '../../utils/inbox-pin-store';
import {
  describeFailedAction,
  describeStationFailure,
} from '../../utils/stationFailure';
import { workItemPromotions } from '../../utils/work-item-promotion';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import {
  chatTaskSessionId,
  type HomeWorkItem,
} from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import {
  openWorkItem,
  type WorkItemOpenHandlers,
  workItemOpenFailureMessage,
} from '../../views/home/work-item-open-policy';
import { workStatus } from '../../views/home/work-status';
import type { InboxReviewTarget } from '../../views/task-workspace/review/review-types';
import { moveFocusBeforeRemovingInboxRow } from './ChatDockInboxRows';
import { useInboxScope } from './InboxScopeFilter';
import { useInboxDismissActions } from './inbox-dismissals';
import { useFilteredInboxGroups } from './useFilteredInboxGroups';
import { useChangeWorkSnooze } from './useWorkSnoozes';

export {
  INBOX_STATUSES,
  type InboxStatusFilter,
} from '@kontourai/station-contracts/device-settings';

export const INBOX_STATUS_LABELS = {
  'All statuses': 'All statuses',
  'Needs attention': WORK_STATUS_WORDS.needsYou,
  Running: WORK_STATUS_WORDS.working,
  Waiting: 'Waiting or scheduled',
  Open: WORK_STATUS_WORDS.idle,
  Finished: 'Finished work',
} satisfies Record<InboxStatusFilter, string>;

export interface InboxPanelControllerOptions extends WorkItemOpenHandlers {
  items: HomeWorkItem[];
  open: boolean;
  panelRef?: RefObject<HTMLElement | null>;
  status?: {
    statusFilter: InboxStatusFilter;
    setStatusFilter: (next: InboxStatusFilter) => void;
  };
  authority?: ReturnType<typeof useHostRequestAuthorityScope>;
  openChatSessionIds?: string[];
  workFacts?: WorkFactsById;
  now?: number;
  onOpenFailed?: (message: string) => void;
  onCloseChat?: (id: string) => void;
  onAcknowledgeConversation?: (item: HomeWorkItem) => void;
  onActivated?: () => void;
}

/** Both shells use the same selection lease, including the dock's before-focus seam. */
export function useInboxPanelController(options: InboxPanelControllerOptions) {
  const { items, open, authority, panelRef, workFacts, onCloseChat } = options;
  const { namespace } = useAuthorityPersistence();
  const changeSnooze = useChangeWorkSnooze();
  const now = useCoarseNow(options.now, { enabled: open });
  useLayoutEffect(() => {
    const pairs = workItemPromotions(items, workFacts);
    migrateSnoozeKeys(pairs, now, namespace);
    migrateInboxPins(pairs, namespace);
    migrateInboxDismissals(pairs, namespace);
  }, [items, workFacts, now, namespace]);
  const [query, setQuery] = useState('');
  // The field shows each key at once; the rows follow the deferred query, so
  // regrouping and redrawing the list never holds the typed character back.
  const filterQuery = useDeferredValue(query);
  const scope = useInboxScope(items, now, workFacts);
  const { groups: inboxGroups, rowFacts } = useFilteredInboxGroups(
    scope.items,
    now,
    workFacts,
    filterQuery,
  );
  const unfilteredGroups = useMemo(() => {
    if (scope.pullRequestFilter !== 'priority') return inboxGroups;
    const states = ['failing', 'awaiting-review', 'ready', 'merged'] as const;
    const ranks = new Map(
      scope.items.map((item) => {
        const links = workFacts?.get(item.id)?.pullRequests ?? [];
        const rank = states.findIndex((state) =>
          links.some(
            ({ status }) =>
              status.state === 'current' &&
              linkedPullRequestMatches(status, state),
          ),
        );
        return [item.id, rank < 0 ? states.length : rank];
      }),
    );
    const compare = (a: HomeWorkItem, b: HomeWorkItem) =>
      (ranks.get(a.id) ?? states.length) - (ranks.get(b.id) ?? states.length);
    return inboxGroups.map((group) =>
      group.id === 'pinned'
        ? group
        : {
            ...group,
            items: [...group.items].sort(compare),
            ...(group.older ? { older: [...group.older].sort(compare) } : {}),
          },
    );
  }, [inboxGroups, scope.items, scope.pullRequestFilter, workFacts]);
  const [localStatus, setLocalStatus] =
    useState<InboxStatusFilter>('All statuses');
  const statusFilter = options.status?.statusFilter ?? localStatus;
  const setStatusFilter = options.status?.setStatusFilter ?? setLocalStatus;
  const groups = useMemo(() => {
    if (statusFilter === 'All statuses') return unfilteredGroups;
    const matchesStatus = (item: HomeWorkItem) => {
      const status = workStatus(item, now, workFacts?.get(item.id));
      switch (statusFilter) {
        case 'Needs attention':
          return status.lane === 'needsYou';
        case 'Running':
          return status.lane === 'running' && status.rung !== 'scheduled';
        case 'Waiting':
          return status.rung === 'waiting' || status.rung === 'scheduled';
        case 'Open':
          return status.lane === 'idle';
        case 'Finished':
          return status.lane === 'finished';
        default:
          return true;
      }
    };
    return unfilteredGroups
      .map((group) => {
        const matches = (item: HomeWorkItem) =>
          matchesStatus(item) ||
          !!group.childrenById?.get(item.id)?.some(matchesStatus);
        return {
          ...group,
          childrenById:
            group.childrenById &&
            new Map(
              [...group.childrenById].map(([id, children]) => [
                id,
                children.filter(matchesStatus),
              ]),
            ),
          items: group.items.filter(matches),
          older: group.older?.filter(matches),
        };
      })
      .filter((group) => group.items.length || group.older?.length);
  }, [unfilteredGroups, statusFilter, now, workFacts]);
  const hiddenAttention =
    scope.hiddenAttention +
    (statusFilter === 'All statuses' || statusFilter === 'Needs attention'
      ? 0
      : scope.visibleAttention);
  const hasVisibleItems = groups.some(
    (group) => group.items.length || group.older?.length,
  );
  const openChatIds = useMemo(
    () =>
      new Set(
        options.openChatSessionIds ??
          items.filter((item) => item.kind === 'chat').map(chatTaskSessionId),
      ),
    [items, options.openChatSessionIds],
  );
  const dismissals = useInboxDismissActions(items, workFacts);
  const authorityKey = JSON.stringify([
    namespace,
    authority?.apiBase,
    authority?.authorityKey,
  ]);
  const selection = useRef<{ generation: number; abort?: AbortController }>({
    generation: 0,
  });
  const latest = useRef({
    open,
    authorityKey,
    filter: JSON.stringify([
      scope.effectiveValue,
      scope.pullRequestFilter,
      statusFilter,
    ]),
    query,
    items,
    workFacts,
  });
  latest.current = {
    open,
    authorityKey,
    filter: JSON.stringify([
      scope.effectiveValue,
      scope.pullRequestFilter,
      statusFilter,
    ]),
    query,
    items,
    workFacts,
  };
  const invalidate = useCallback(() => {
    selection.current.generation += 1;
    selection.current.abort?.abort();
  }, []);
  useLayoutEffect(() => {
    void open;
    void authorityKey;
    void scope.effectiveValue;
    void scope.pullRequestFilter;
    void statusFilter;
    void query;
    invalidate();
    return invalidate;
  }, [
    open,
    authorityKey,
    scope.effectiveValue,
    scope.pullRequestFilter,
    statusFilter,
    query,
    invalidate,
  ]);

  const activate = async (
    item: HomeWorkItem,
    taskView: 'overview' | 'plan' | 'review' = 'overview',
    callbacks: Pick<
      InboxPanelControllerOptions,
      'onOpenFailed' | 'onActivated'
    > &
      Partial<
        Pick<InboxPanelControllerOptions, 'onOpenConversation'>
      > = options,
    target?: { taskQuestion: string } | InboxReviewTarget,
  ) => {
    invalidate();
    if (!open || authority === null || authority?.isCurrent() === false) return;
    const generation = selection.current.generation;
    const abort = new AbortController();
    selection.current.abort = abort;
    // The row's stable identity: where it lives and which row it is. Not
    // `chatSessionId` or the chat binding, which the open itself writes when
    // it binds a dock chat to the row; keyed on those, the selection stopped
    // being current mid-open and the open was dropped without a word (#4814).
    const rowKey = (row: HomeWorkItem, facts = workFacts) =>
      JSON.stringify([
        authorityKey,
        row.environmentId,
        facts?.get(row.id)?.station?.id,
        row.id,
      ]);
    const selectedKey = rowKey(item);
    const current = () =>
      !abort.signal.aborted &&
      generation === selection.current.generation &&
      latest.current.open &&
      latest.current.authorityKey === authorityKey &&
      latest.current.filter ===
        JSON.stringify([
          scope.effectiveValue,
          scope.pullRequestFilter,
          statusFilter,
        ]) &&
      latest.current.query === query &&
      authority?.isCurrent() !== false &&
      latest.current.items.some(
        (candidate) =>
          rowKey(candidate, latest.current.workFacts) === selectedKey,
      );
    try {
      if (!current()) return;
      if (item.kind === 'task') {
        navigationStore.navigate(`/tasks/${encodeURIComponent(item.id)}`, {
          dock: null,
          chat: null,
          maximize: null,
          surface: null,
          taskView,
          taskQuestion: null,
          reviewKind: null,
          reviewItem: null,
          inboxReview: null,
          ...target,
        });
        if (current()) callbacks.onActivated?.();
        return;
      }
      const outcome = await openWorkItem(item, {
        agentsLoaded: options.agentsLoaded,
        onFocusChat: (id) => {
          if (current()) options.onFocusChat(id);
        },
        onOpenSession: (id) => {
          if (current()) options.onOpenSession(id);
        },
        onOpenConversation: (id, agent, project, name, model, updated) => {
          if (!current()) return 'cancelled';
          return (callbacks.onOpenConversation ?? options.onOpenConversation)(
            id,
            agent,
            project,
            name,
            model,
            updated,
            undefined,
            {
              conversationTitle: item.title,
              // A later selection retires focus, not history for this authority.
              isCurrent: () =>
                latest.current.authorityKey === authorityKey &&
                authority?.isCurrent() !== false,
              beforeFocus: current,
            },
          );
        },
      });
      if (!current() || outcome === 'cancelled') return;
      if (outcome === 'opened' || outcome === 'fallback') {
        options.onAcknowledgeConversation?.(item);
        if (current()) callbacks.onActivated?.();
      } else
        callbacks.onOpenFailed?.(workItemOpenFailureMessage(item, outcome));
    } catch (error) {
      if (current())
        callbacks.onOpenFailed?.(
          describeFailedAction(
            "Couldn't open this chat.",
            describeStationFailure(error),
          ),
        );
    }
  };
  const beforeRemoval = (action: HTMLButtonElement) => {
    invalidate();
    moveFocusBeforeRemovingInboxRow(panelRef?.current ?? null, action);
  };
  // The rows' event handlers, current as of this render. The list receives
  // stable delegates (below), so a render that changes no row (a search key,
  // a tick of an unrelated prop) does not redraw every row through fresh
  // callback props.
  const handlers = useRef(rowEventHandlers());
  handlers.current = rowEventHandlers();
  function rowEventHandlers() {
    return {
      onActivate: (item: HomeWorkItem) => {
        void activate(item);
      },
      onOpenTaskQuestions: (item: HomeWorkItem, question?: string) => {
        void activate(
          item,
          'plan',
          options,
          question ? { taskQuestion: question } : undefined,
        );
      },
      onOpenTaskReview: (item: HomeWorkItem, target?: InboxReviewTarget) => {
        void activate(item, 'review', options, target);
      },
      onReviewChecks: (
        item: HomeWorkItem,
        version: string,
        action: HTMLButtonElement,
      ) => {
        const fact = latest.current.workFacts?.get(item.id)?.taskAttention;
        if (
          !latest.current.open ||
          latest.current.authorityKey !== authorityKey ||
          authority === null ||
          authority?.isCurrent() === false ||
          fact?.kind !== 'failed-checks' ||
          fact.version !== version
        )
          return;
        beforeRemoval(action);
        dismissals.dismiss(item, version);
      },
      onSnoozeWake: (
        item: HomeWorkItem,
        wakeAt: number | null,
        action: HTMLButtonElement,
      ) => {
        beforeRemoval(action);
        changeSnooze(item, wakeAt, workFacts?.get(item.id));
      },
      onDismiss: (item: HomeWorkItem, action: HTMLButtonElement) => {
        beforeRemoval(action);
        dismissals.dismiss(item);
      },
      onRestore: (item: HomeWorkItem, action: HTMLButtonElement) => {
        beforeRemoval(action);
        dismissals.restore(item);
      },
      // A settled row stays listed (under Settled) and keeps its focus.
      onSettle: (conversationId: string, settled: boolean) =>
        dismissals.settle(conversationId, settled),
      onCloseChat: (item: HomeWorkItem, action: HTMLButtonElement) => {
        if (!item.chatSessionId || !openChatIds.has(item.chatSessionId)) return;
        beforeRemoval(action);
        onCloseChat?.(item.chatSessionId);
      },
      onDraftDiscarded: (item: HomeWorkItem, action: HTMLButtonElement) => {
        if (action.closest('.inbox-row')?.contains(document.activeElement))
          beforeRemoval(action);
        if (item.chatSessionId && openChatIds.has(item.chatSessionId))
          onCloseChat?.(item.chatSessionId);
      },
    };
  }
  const stableHandlers = useMemo(() => {
    type Handlers = ReturnType<typeof rowEventHandlers>;
    const latestHandlers = () => handlers.current;
    return {
      onActivate: (...args: Parameters<Handlers['onActivate']>) =>
        latestHandlers().onActivate(...args),
      onOpenTaskQuestions: (
        ...args: Parameters<Handlers['onOpenTaskQuestions']>
      ) => latestHandlers().onOpenTaskQuestions(...args),
      onOpenTaskReview: (...args: Parameters<Handlers['onOpenTaskReview']>) =>
        latestHandlers().onOpenTaskReview(...args),
      onReviewChecks: (...args: Parameters<Handlers['onReviewChecks']>) =>
        latestHandlers().onReviewChecks(...args),
      onSnoozeWake: (...args: Parameters<Handlers['onSnoozeWake']>) =>
        latestHandlers().onSnoozeWake(...args),
      onDismiss: (...args: Parameters<Handlers['onDismiss']>) =>
        latestHandlers().onDismiss(...args),
      onRestore: (...args: Parameters<Handlers['onRestore']>) =>
        latestHandlers().onRestore(...args),
      onSettle: (...args: Parameters<Handlers['onSettle']>) =>
        latestHandlers().onSettle(...args),
      onCloseChat: (...args: Parameters<Handlers['onCloseChat']>) =>
        latestHandlers().onCloseChat(...args),
      onDraftDiscarded: (...args: Parameters<Handlers['onDraftDiscarded']>) =>
        latestHandlers().onDraftDiscarded(...args),
    };
  }, []);
  // Read while rendering, so its identity follows what it answers.
  const canCloseChat = useCallback(
    (item: HomeWorkItem) =>
      Boolean(
        onCloseChat &&
          item.chatSessionId &&
          openChatIds.has(item.chatSessionId),
      ),
    [onCloseChat, openChatIds],
  );
  const hasCloseChat = Boolean(onCloseChat);
  const rowActions = useMemo(
    () => ({
      ...stableHandlers,
      canCloseChat,
      onCloseChat: hasCloseChat ? stableHandlers.onCloseChat : undefined,
    }),
    [stableHandlers, canCloseChat, hasCloseChat],
  );
  return {
    stateKey: JSON.stringify([namespace, authorityKey]),
    now,
    scope,
    query,
    setQuery,
    /** The rows below are what a search found. */
    searching: filterQuery.trim() !== '',
    groups,
    hasVisibleItems,
    hiddenAttention,
    statusFilter,
    setStatusFilter,
    activate,
    cancelActivation: invalidate,
    unfilteredGroups,
    rowFacts,
    notice: dismissals.notice,
    dismissSelected: dismissals.dismissSelected,
    restore: dismissals.restore,
    rowActions,
  };
}
