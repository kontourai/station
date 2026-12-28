import {
  memo,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { useOnline } from '../../hooks/useOnline';
import { useRowFocusPreservation } from '../../hooks/useRowFocusPreservation';
import { useSheetGesturesPreview } from '../../hooks/useSheetGesturesPreview';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { StationAway } from '../attention/station-away';
import { useStillBeforeAllow } from '../attention/still-before-allow';
import { Button } from '../Button';
import { ReadStatusNote } from '../inbox-row/ReadStatusNote';
import { useWarningVisibility } from '../notifications/hidden-warnings';
import { ResizeEdge } from '../ResizeEdge';
import type { ListRefresh } from '../refresh/ListRefresh';
import type { UpdatingSource } from '../refresh/updatingSource';
import { ErrorState, HeldReadNote, SkeletonList } from '../state';
import {
  chatDockInboxSizeStyle,
  chatDockInboxWidth,
} from './ChatDockInboxSlot';
import {
  ChatListBar,
  ChatListHiddenNote,
  type ChatListStatus,
  clearChatListFilters,
} from './ChatListBar';
import {
  ChatListSearchMore,
  useChatListSearchMore,
} from './ChatListSearchMore';
import { ChatRowDialogHost } from './ChatRowDialogHost';
import type { ChatMapSource } from './chatMapModel';
import { InboxEmpty, InboxSearchEmpty } from './InboxEmpty';
import { InboxGroupList, type InboxGroupListProps } from './InboxGroupList';
import {
  INBOX_REFRESH_WARNING,
  type InboxFailedRead,
  inboxRefreshFingerprint,
} from './inboxRetry';
import { useChatListSources } from './useChatListSources';
import { useChatMap } from './useChatMap';
import {
  type InboxPanelControllerOptions,
  useInboxPanelController,
} from './useInboxPanelController';

export interface ChatDockInboxPanelProps {
  items: HomeWorkItem[];
  activeChatSessionId: string | null;
  openChatSessionIds: string[];
  onFocusChat: (id: string) => void;
  /** station#1297: rehydrates a session with no live tab into the chat
   *  overlay — mirrors `useChatDockActions`' `openConversation`. */
  authority?: InboxPanelControllerOptions['authority'];
  /** The saved status filter, offered on the Chats page. The dock's list omits it. */
  status?: InboxPanelControllerOptions['status'];
  mapSource?: ChatMapSource;
  onMapCovered?: (covered: boolean) => void;
  onOpenConversation: InboxPanelControllerOptions['onOpenConversation'];
  onOpenSession: (threadId: string) => void;
  /** See WorkItemOpenHandlers.agentsLoaded (station#3687). */
  agentsLoaded?: boolean;
  /**
   * station#3687 seams 3/5: a click that opened nothing must say so. Called
   * with a user-presentable reason; the host owns the toast.
   */
  onOpenFailed?: (message: string) => void;
  onCloseChat: (id: string) => void;
  /** Marks the rendered conversation version as seen before opening it. */
  onAcknowledgeConversation?: (item: HomeWorkItem) => void;
  onNewChat?: (opener: HTMLButtonElement) => void;
  /** ⌘O asked for the search field; `onSearchFocused` answers it. */
  searchRequested?: boolean;
  onSearchFocused?: () => void;
  sync?: {
    failed: boolean;
    pending: boolean;
    /** A source keeps background-read churn inside the status leaf. */
    updating: boolean | UpdatingSource;
    refresh?: ListRefresh;
    /** When the held list last answered (`dataUpdatedAt`), for "From 4:52 PM". */
    heldSince?: number;
    /** Whether Retry is an honest offer for the failure (`readFailureRetryable`). */
    retryable?: boolean;
    /** The reads that failed, which key the hidden warning (`inboxFailedReads`). */
    failedReads?: readonly InboxFailedRead[];
  };
  /**
   * station#3309: mounted only to play its exit. The panel is still on screen,
   * but the user's decision to collapse it is already complete, so it is inert
   * for the whole exit — out of the tab order and out of the accessibility
   * tree rather than a landmark that answers to a name it is in the middle of
   * abandoning.
   */
  exiting?: boolean;
  maxWidth?: number;
  now?: number;
  /**
   * Live agent catalog for the rows' leading agent icons
   * (`inboxRowIconAgent`). Omitted renders no icons — see the `memo()` note
   * below for why it has to be the caller's stable reference.
   */
  agents?: InboxGroupListProps['agents'];
  /**
   * Local session git locations by thread id, for the rows' hover cards'
   * git section (see `InboxGroupListProps.gitLocationByThreadId`). Absent
   * renders cards without a git section. Referentially stable, like the
   * other shared props — the `memo()` wrap compares shallowly.
   */
  gitLocationByThreadId?: InboxGroupListProps['gitLocationByThreadId'];
  /** Project accents by slug; see `InboxGroupListProps.projectAccentBySlug`. */
  projectAccentBySlug?: InboxGroupListProps['projectAccentBySlug'];
  /** Project icons by slug; see `InboxGroupListProps.projectIconBySlug`. */
  projectIconBySlug?: InboxGroupListProps['projectIconBySlug'];
  /** Status facts by item id; see `InboxGroupListProps.workFacts`. */
  workFacts?: InboxGroupListProps['workFacts'];
  needs?: InboxGroupListProps['needs'];
}

/** Tells the bar above how wide the list is, so "Chats" stands over the list
 *  and the chat's title over the chat. */
function useListWidth(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel || typeof ResizeObserver === 'undefined') return;
    const frame = panel.closest<HTMLElement>('.chat-dock');
    const measure = () => {
      const { height, width } = panel.getBoundingClientRect();
      // Nothing laid out: hidden, or no layout engine.
      if (height <= 0 || panel.hasAttribute('data-chat-map')) return;
      frame?.style.setProperty('--chat-list-width', `${Math.round(width)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => {
      observer.disconnect();
      frame?.style.removeProperty('--chat-list-width');
    };
  }, [ref]);
}

/**
 * Desktop chrome for the shared inbox rows (kontourai/station#3312): the
 * dock's side panel — scroll container, persisted collapsible sections, and
 * the inbox toolbar. Row/group anatomy lives in `ChatDockInboxRows.tsx`,
 * shared with the embedded `MobileInboxPanel`.
 */
function ChatDockInboxPanelImpl({
  items,
  activeChatSessionId,
  openChatSessionIds,
  onFocusChat,
  onOpenConversation,
  onOpenSession,
  agentsLoaded,
  authority,
  status,
  mapSource,
  onMapCovered,
  onOpenFailed,
  onCloseChat,
  onAcknowledgeConversation,
  onNewChat,
  searchRequested,
  onSearchFocused,
  sync,
  exiting = false,
  maxWidth,
  now: suppliedNow,
  agents,
  gitLocationByThreadId,
  projectAccentBySlug,
  projectIconBySlug,
  workFacts,
  needs,
}: ChatDockInboxPanelProps) {
  // One coarse tick for the whole list's relative times, rather than a new
  // `now` on every render of the dock around it.

  // A pointer that cannot hover gets the always-visible 44px chrome, the
  // same one the mobile sheet uses, rather than hover-revealed controls.
  const coarsePointer = useCoarsePointer();
  const swipeActions = useSheetGesturesPreview();
  const panelRef = useRef<HTMLElement>(null);
  // A row that changes lane remounts in another section; keep focus on it.
  useRowFocusPreservation(panelRef, '.chat-dock-inbox__item');
  useStillBeforeAllow(panelRef);
  // Set on the element rather than passed as a JSX prop so the behaviour does
  // not depend on the renderer's attribute support, matching
  // WorkspacePaneFrame's own `element.inert` seam.
  useEffect(() => {
    const panel = panelRef.current;
    if (panel) panel.inert = exiting;
  }, [exiting]);
  // Leaving, the panel lifts out of the row at the box it had, so the
  // conversation takes the column back in one step and the panel fades over
  // it, instead of the transcript re-wrapping on every frame of a shrinking
  // column. Measured before paint, while the panel is still in the row.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (!exiting) {
      delete panel.dataset.leaving;
      return;
    }
    const box = panel.getBoundingClientRect();
    const parent = panel.parentElement?.getBoundingClientRect();
    panel.style.setProperty(
      '--chat-dock-inbox-leaving-width',
      `${box.width}px`,
    );
    panel.style.setProperty(
      '--chat-dock-inbox-leaving-left',
      `${parent ? box.left - parent.left : 0}px`,
    );
    panel.dataset.leaving = '';
  }, [exiting]);
  useListWidth(panelRef);
  const { chatInboxWidth, inboxSections: sections } = useDeviceSettings();
  const [dragWidth, setDragWidth] = useState<number>();
  const width = chatDockInboxWidth(maxWidth, dragWidth ?? chatInboxWidth);
  const { setDeviceSetting } = useDeviceSettingsActions();
  // Offline, an empty list is not "Nothing here yet": it is the last one this
  // browser saw, and the held-read note above already says so.
  const online = useOnline();
  const listRef = useRef<HTMLDivElement>(null);
  const map = useChatMap(mapSource);
  useLayoutEffect(() => {
    if (!map.showing || !onMapCovered) return;
    onMapCovered(true);
    return () => onMapCovered(false);
  }, [map.showing, onMapCovered]);
  const controller = useInboxPanelController({
    items,
    open: !exiting,
    onActivated: map.showing ? map.reveal : undefined,
    unanswered: sync && {
      waiting: sync.pending,
      failed: sync.failed || !online,
    },
    authority,
    status,
    panelRef,
    listRef,
    openChatSessionIds,
    workFacts,
    now: suppliedNow,
    onFocusChat,
    onOpenConversation,
    onOpenSession,
    agents,
    agentsLoaded,
    onOpenFailed,
    onCloseChat,
    onAcknowledgeConversation,
  });
  const { now, scope, groups, query, setQuery } = controller;
  const sources = useChatListSources({ open: !exiting, onOpenSession });
  const more = useChatListSearchMore(
    query,
    controller.items,
    scope,
    workFacts,
    agents,
  );
  const { statusFilter, setStatusFilter } = controller;
  const hasStatus = status !== undefined;
  const listStatus = useMemo<ChatListStatus | undefined>(
    () =>
      hasStatus
        ? { value: statusFilter, onChange: setStatusFilter }
        : undefined,
    [hasStatus, statusFilter, setStatusFilter],
  );
  const inProject = scope.projectChoices.has(scope.effectiveValue);
  const { hiddenAttention } = controller;
  const hiddenNote = useMemo(
    () =>
      hiddenAttention > 0 ? (
        <ChatListHiddenNote
          count={hiddenAttention}
          onShow={() => clearChatListFilters(scope, listStatus)}
        />
      ) : undefined,
    [hiddenAttention, scope, listStatus],
  );

  // Stable while the sections do not change, so a search key leaves the
  // memoized list alone.
  const collapsible = useMemo<InboxGroupListProps['collapsible']>(
    () => ({
      sections,
      onToggle: (id) =>
        setDeviceSetting('inboxSections', {
          ...sections,
          [id]: sections[id] === false,
        }),
      order: sections.order,
      onReorder: (order) =>
        setDeviceSetting('inboxSections', { ...sections, order }),
    }),
    [sections, setDeviceSetting],
  );

  const showMap = map.showing;
  const hasAnyItems =
    controller.hasVisibleItems ||
    (showMap &&
      mapSource?.inventory?.data?.unavailable.some((item) => item.offline));

  return (
    <aside
      ref={panelRef}
      data-chat-map={map.showing || undefined}
      data-coarse-pointer={coarsePointer || undefined}
      className={`chat-dock-inbox${exiting ? ' chat-dock-inbox--exiting' : ''}`}
      style={chatDockInboxSizeStyle(width)}
      aria-label="Chats"
      tabIndex={-1}
    >
      <ChatListBar
        viewChoice={map.choice}
        scope={scope}
        status={listStatus}
        query={query}
        onQuery={setQuery}
        focusRequest={searchRequested}
        onFocused={onSearchFocused}
        onEnterList={() =>
          panelRef.current
            ?.querySelector<HTMLElement>('.chat-dock-inbox__item')
            ?.focus()
        }
        onNewChat={
          map.showing && onNewChat
            ? (opener) => {
                map.reveal();
                onNewChat(opener);
              }
            : onNewChat
        }
        sources={sources.actions}
        refresh={sync?.refresh}
        updating={
          sync && (hasAnyItems || !sync.pending) ? sync.updating : false
        }
      />
      <StationAway />
      <div className="chat-dock-inbox__scroll" ref={listRef}>
        {sync &&
          (online ? (
            <InboxReadFailure
              sync={sync}
              held={Boolean(items.length || sync.heldSince)}
            />
          ) : (
            // Offline takes precedence over an earlier failure: the list is the
            // one this browser last saw, and the note says so ("Offline · from
            // 4:52 PM"), or just "Offline" when no rows are held. Back online,
            // a failure that is still there shows again.
            <HeldReadNote since={hasAnyItems ? (sync.heldSince ?? 0) : 0} />
          ))}
        <ReadStatusNote items={items} />
        {!hasAnyItems && sync?.pending && !sync.failed && online ? (
          <SkeletonList count={3} label="Loading chats and tasks" />
        ) : !hasAnyItems && (sync?.failed || !online) ? null : !hasAnyItems &&
          query.trim() ? (
          // Words inside a chat matched, or may still: never "nothing" then.
          more.messages.length === 0 &&
          !more.searching && (
            <InboxSearchEmpty
              query={query}
              scope={scope}
              setQuery={setQuery}
              elsewhere={more.outside}
            />
          )
        ) : (
          !hasAnyItems && (
            <InboxEmpty
              filtered={
                scope.effectiveValue !== 'all' ||
                Boolean(scope.pullRequestFilter) ||
                statusFilter !== 'All statuses'
              }
              onShowAll={() => clearChatListFilters(scope, listStatus)}
            />
          )
        )}
        {(hasAnyItems || showMap) && (
          <InboxGroupList
            key={controller.stateKey}
            map={
              showMap && mapSource
                ? {
                    ...mapSource,
                    phone: false,
                    filter: JSON.stringify([
                      scope.effectiveValue,
                      scope.pullRequestFilter,
                      statusFilter,
                      query,
                    ]),
                    allStations:
                      scope.effectiveValue === 'all' &&
                      !query &&
                      statusFilter === 'All statuses' &&
                      !scope.pullRequestFilter,
                    reveal: map.reveal,
                  }
                : undefined
            }
            swipeActions={!showMap && swipeActions}
            groups={groups}
            idPrefix="chat-dock-inbox"
            activeChatSessionId={activeChatSessionId}
            now={now}
            agents={agents}
            gitLocationByThreadId={gitLocationByThreadId}
            projectAccentBySlug={projectAccentBySlug}
            projectNames={scope.projectNames}
            projectIconBySlug={projectIconBySlug}
            workFacts={controller.rowFacts}
            needs={needs}
            chrome={coarsePointer ? 'touch' : 'hover'}
            actionsInDetails={coarsePointer}
            collapsible={collapsible}
            searching={controller.searching}
            headNote={hiddenNote}
            more={controller.more}
            {...controller.rowActions}
          />
        )}
        <ChatListSearchMore
          // An empty search in one Project already offers the others.
          more={
            inProject &&
            !hasAnyItems &&
            !more.searching &&
            more.messages.length === 0
              ? { ...more, outside: 0 }
              : more
          }
          inProject={inProject}
          onShowAll={() => clearChatListFilters(scope, listStatus)}
        />
      </div>
      {controller.notice}
      <ChatRowDialogHost controller={controller} />
      {sources.dialog}
      {width !== undefined && maxWidth !== undefined && !exiting && (
        <ResizeEdge
          label="Resize chats column"
          className="chat-dock-inbox__resize"
          edge="end"
          size={width}
          min={240}
          max={maxWidth}
          defaultSize={300}
          onResize={setDragWidth}
          onCommit={(size) => {
            setDeviceSetting('chatInboxWidth', Math.round(size));
            setDragWidth(undefined);
          }}
        />
      )}
    </aside>
  );
}

/**
 * Memoized (review r1 correction — state precisely what this achieves,
 * nothing more): the surrounding dock re-renders every animation frame
 * while the bottom/side resize handle is dragged (`liveDragHeight`/width
 * state). station#1797: the parent (`ChatDock.tsx`) now mounts this
 * component only while the inbox is expanded — collapsed means unmounted,
 * with the header's own toggle as the single expand/collapse
 * control — so every render this component sees is the full group/row work,
 * and the `memo()` wrap is what keeps that work from re-running on a drag
 * frame it has no reason to care about. It only helps to the extent the
 * parent passes referentially stable props — which it does for the
 * function/array props here (`openChatSessionIds`, `onOpenSession`
 * are `useMemo`/`useCallback`-stabilized at the call site).
 * A future prop added here without the same stabilization silently defeats
 * this. `agents` (station#2802) satisfies it once the catalog has answered:
 * `useAgents()` returns react-query's own cached array, whose identity
 * changes only when the catalog does. Before a successful catalog response
 * (including a persistent error), `useAgents()` supplies a shared empty
 * array, so it does not defeat the wrap.
 */
/**
 * The list's failed read. Over held rows it can be hidden until a different
 * read fails or the held rows change; a first load that failed has nothing
 * else to show, so it keeps its Retry and no Hide.
 */
function InboxReadFailure({
  sync,
  held,
}: {
  sync: NonNullable<ChatDockInboxPanelProps['sync']>;
  held: boolean;
}) {
  const recovering = Boolean(sync.refresh?.recovering);
  // A read that has not answered yet (a retry in flight, or a refetch that
  // reset it to pending) is neither the same failure nor a recovery: the
  // choice is neither forgotten nor shown again until the answer arrives.
  const settling = sync.pending || (recovering && !sync.failed);
  const { hidden, stored, onHide } = useWarningVisibility(
    INBOX_REFRESH_WARNING.id,
    !held || settling
      ? undefined
      : sync.failed
        ? {
            label: INBOX_REFRESH_WARNING.label,
            fingerprint: inboxRefreshFingerprint(sync.failedReads ?? []),
          }
        : null,
  );
  if (!sync.failed && !recovering) return null;
  if (held && (hidden || (settling && stored))) return null;
  const retrying = sync.refresh?.phase === 'refreshing' || recovering;
  const retry =
    sync.refresh && sync.retryable !== false
      ? () => sync.refresh?.run(true)
      : undefined;
  const hide = held ? onHide : undefined;
  return (
    <ErrorState
      variant="compact"
      title={held ? "Couldn't refresh your chats" : "Couldn't load your chats"}
      // Under the title, so the one Retry keeps its place beside it and a
      // narrow list does not wrap the title around two actions.
      description={
        hide && (
          <Button variant="ghost" tone="link" size="sm" onClick={hide}>
            Hide until it changes
          </Button>
        )
      }
      onRetry={retry}
      retryingLabel="Retrying…"
      retrying={retrying}
    />
  );
}

export const ChatDockInboxPanel = memo(ChatDockInboxPanelImpl);
