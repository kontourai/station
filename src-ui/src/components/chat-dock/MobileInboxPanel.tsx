import {
  applyReturnFocus,
  captureReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useOnline } from '../../hooks/useOnline';
import { useRowFocusPreservation } from '../../hooks/useRowFocusPreservation';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { StationAway } from '../attention/station-away';
import { useStillBeforeAllow } from '../attention/still-before-allow';
import { Button } from '../Button';
import { CloseGlyph } from '../icons/Glyph';
import { ReadStatusNote } from '../inbox-row/ReadStatusNote';
import { NewChatAction } from '../NewChatAction';
import { HideableHeldReadNote } from '../notifications/HideableHeldReadNote';
import {
  type ListRefresh,
  ListRefreshPull,
  ListRefreshStatus,
} from '../refresh/ListRefresh';
import type { UpdatingSource } from '../refresh/updatingSource';
import { ErrorState, SkeletonList } from '../state';
import { ChatRowDialogHost } from './ChatRowDialogHost';
import type { ChatMapSource } from './chatMapModel';
import { dockMayClaimPageFocus } from './dockFocus';
import { InboxEmpty, InboxSearchEmpty } from './InboxEmpty';
import { InboxGroupList, type InboxGroupListProps } from './InboxGroupList';
import {
  INBOX_REFRESH_WARNING,
  type InboxFailedRead,
  inboxRefreshFingerprint,
} from './inboxRetry';
import { useSelectionHoldsStill } from './inboxSelectionStill';
import { MobileInboxSelection } from './MobileInboxSelection';
import { MobileInboxTools } from './MobileInboxTools';
import { useChatListSources } from './useChatListSources';
import { useChatMap } from './useChatMap';

import {
  INBOX_STATUS_LABELS,
  type InboxPanelControllerOptions,
  useInboxPanelController,
} from './useInboxPanelController';

import './MobileInboxPanel.css';

function MobileInboxPanelImpl({
  open,
  toolsHost,
  backInHeader = false,
  onNewChat,
  tasks,
  openChatSessionIds,
  activeChatSessionId,
  triggerRef,
  onClose,
  onFocusChat,
  onOpenConversation,
  onOpenSession,
  agentsLoaded,
  authority,
  status,
  mapSource,
  onOpenSearchPalette,
  searchPaletteOpen,
  onOpenFailed,
  onCloseChat,
  onAcknowledgeConversation,
  now: suppliedNow,
  agents,
  workFacts,
  needs,
  gitLocationByThreadId,
  projectAccentBySlug,
  projectIconBySlug,
  pending = false,
  loadError = false,
  failedReads,
  heldSince,
  retryable = true,
  updating,
  refresh,
}: {
  open: boolean;
  /**
   * The header's place for the list's tools: `null` until the header is there,
   * absent where it has none and the list draws them itself. A list that drew
   * them while it waited slid down and up again on every way back.
   */
  toolsHost?: HTMLDivElement | null;
  backInHeader?: boolean;
  onNewChat?: () => void;
  tasks: HomeWorkItem[];
  openChatSessionIds?: string[];
  activeChatSessionId: string | null;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onFocusChat: (id: string) => void;
  /** station#1297: rehydrates a session with no live tab into the chat
   *  overlay — mirrors `useChatDockActions`' `openConversation`. */
  authority?: InboxPanelControllerOptions['authority'];
  status?: InboxPanelControllerOptions['status'];
  mapSource?: ChatMapSource;
  onOpenSearchPalette?: (trigger: HTMLElement) => void;
  searchPaletteOpen?: boolean;
  onOpenConversation: InboxPanelControllerOptions['onOpenConversation'];
  onOpenSession: (threadId: string) => void;
  /** See WorkItemOpenHandlers.agentsLoaded (station#3687). */
  agentsLoaded?: boolean;
  /** A click that opened nothing reports why; the host owns the toast. */
  onOpenFailed?: (message: string) => void;
  /** kontourai/station#3312: closes an open chat's tab from its shared-row
   *  close action. Optional — a host with no tab teardown hides the action. */
  onCloseChat?: (id: string) => void;
  /** Marks the rendered conversation version as seen before opening it. */
  onAcknowledgeConversation?: (item: HomeWorkItem) => void;
  /** Injectable clock for the recency boundary; defaults to wall time. */
  now?: number;
  /**
   * Live agent catalog for shared row icons. Omitted renders no icons.
   */
  agents?: InboxGroupListProps['agents'];
  /** Status facts by item id; see `InboxGroupListProps.workFacts`. */
  workFacts?: InboxGroupListProps['workFacts'];
  needs?: InboxGroupListProps['needs'];
  gitLocationByThreadId?: InboxGroupListProps['gitLocationByThreadId'];
  projectAccentBySlug?: InboxGroupListProps['projectAccentBySlug'];
  projectIconBySlug?: InboxGroupListProps['projectIconBySlug'];
  /** True until every read contributing rows has settled. */
  pending?: boolean;
  loadError?: boolean;
  /** The reads that failed, which key the hidden warning (`inboxFailedReads`). */
  failedReads?: readonly InboxFailedRead[];
  /** When the held list last answered, for "From 4:52 PM". */
  heldSince?: number;
  /** Whether Retry is an honest offer for the failure. */
  retryable?: boolean;
  updating?: boolean | UpdatingSource;
  refresh?: ListRefresh;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useStillBeforeAllow(panelRef);
  const listRef = useRef<HTMLDivElement>(null);
  const showLoadError = loadError || refresh?.recovering;
  // Offline, an empty list is the last one this browser saw, not "No chats yet".
  const online = useOnline();
  const [selected, writeSelected] = useState<Set<string> | null>(null);
  const [requestedDetails, setRequestedDetails] = useState<string | null>(null);
  const selecting = selected !== null;
  const holdStill = useSelectionHoldsStill(listRef, selecting);
  const setSelected = useCallback(
    (next: Set<string> | null) => {
      holdStill();
      writeSelected(next);
    },
    [holdStill],
  );
  const choose = (item: HomeWorkItem) =>
    writeSelected((prior) => {
      const next = new Set(prior);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  const [arranging, setArranging] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const { inboxSections } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const { enabled: swipeActions } = useChatWorkspacePreview();
  useRowFocusPreservation(panelRef, '.chat-dock-inbox__item');
  const returnFocusRef = useRef<HTMLElement[]>([]);

  const map = useChatMap(selecting || arranging ? undefined : mapSource);
  const controller = useInboxPanelController({
    items: tasks,
    open,
    listRef,
    unanswered: {
      waiting: Boolean(pending),
      failed: Boolean(loadError) || !online,
    },
    authority,
    status,
    panelRef,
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
    onActivated: onClose,
  });
  const {
    now,
    scope,
    query,
    setQuery,
    groups,
    statusFilter,
    setStatusFilter,
    hiddenAttention,
    hasVisibleItems,
  } = controller;

  const showMap = open && map.showing;
  const sources = useChatListSources({ open, onOpenSession });

  const selectionKey = JSON.stringify([
    controller.stateKey,
    open,
    scope.effectiveValue,
    statusFilter,
    query,
  ]);
  const [previousKey, setPreviousKey] = useState(selectionKey);
  if (previousKey !== selectionKey) {
    setPreviousKey(selectionKey);
    writeSelected(null);
    setRequestedDetails(null);
    setArranging(false);
  }
  const toggleSearch = () => {
    setSearchOpen(!searchOpen);
    if (searchOpen) setQuery('');
  };
  const tools = selecting ? (
    <div className="mobile-inbox__selection-heading">
      <Button
        variant="ghost"
        className="app-toolbar__icon-btn"
        aria-label="Exit selection"
        onClick={() => setSelected(null)}
      >
        <CloseGlyph />
      </Button>
      <strong>{selected.size} selected</strong>
    </div>
  ) : (
    <MobileInboxTools
      viewChoice={map.choice}
      scope={scope}
      sources={sources.actions}
      status={statusFilter}
      onStatus={setStatusFilter}
      searchOpen={searchPaletteOpen ?? searchOpen}
      searchHasPopup={onOpenSearchPalette ? 'dialog' : undefined}
      onSearch={onOpenSearchPalette ?? toggleSearch}
      onSelect={() => {
        setArranging(false);
        setSelected(new Set());
      }}
      onArrange={() => {
        setSelected(null);
        setArranging(!arranging);
      }}
      onRefresh={
        refresh && retryable ? () => void refresh.run(true) : undefined
      }
      onBack={!backInHeader && activeChatSessionId ? onClose : undefined}
      activity={
        open &&
        refresh && (
          <ListRefreshStatus
            compact
            activity="Refreshing chats…"
            phase={refresh.phase}
            updating={hasVisibleItems || !pending ? updating : false}
          />
        )
      }
    />
  );
  useLayoutEffect(() => {
    // Opening a reader can close Inbox before its activation lease settles.
    // Restore from the committed close, including a replacement header trigger.
    if (!open) {
      if (returnFocusRef.current.length === 0) return;
      const previous = returnFocusRef.current;
      returnFocusRef.current = [];
      const panel = panelRef.current;
      const committedTrigger = triggerRef.current;
      if (committedTrigger && panel?.contains(document.activeElement)) {
        applyReturnFocus([committedTrigger], panel);
      }
      const frame = requestAnimationFrame(() => {
        const trigger = triggerRef.current;
        // Closing Inbox also removes its portalled menu trigger. Its own focus
        // fallback may already have landed on the dock's surviving header.
        const header = trigger?.closest<HTMLElement>(
          '.chat-dock__mobile-header',
        );
        const active = document.activeElement;
        const menuFallback =
          header &&
          (active === header ||
            active === header.querySelector('.chat-dock__mobile-actions'));
        applyReturnFocus(
          trigger ? [...captureReturnFocus(trigger), ...previous] : previous,
          menuFallback ? header : panel,
        );
      });
      return () => cancelAnimationFrame(frame);
    }
    // Capture before moving focus into the panel, while the trigger and every
    // ancestor are still attached.
    returnFocusRef.current = captureReturnFocus(
      triggerRef.current ?? panelRef.current,
    );
    if (
      document.activeElement === triggerRef.current ||
      (document.activeElement === document.body && dockMayClaimPageFocus())
    )
      panelRef.current?.focus({ preventScroll: true });
  }, [open, triggerRef]);

  useLayoutEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.target instanceof Node &&
        !panelRef.current?.contains(event.target) &&
        !toolsHost?.contains(event.target)
      )
        return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (selecting) setSelected(null);
        else onClose();
        return;
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, open, selecting, setSelected, toolsHost]);

  return (
    <section
      ref={panelRef}
      className="mobile-inbox"
      aria-label="Chats"
      hidden={!open}
      tabIndex={-1}
      data-no-dock-drag=""
    >
      {open &&
        (toolsHost === undefined ? (
          <div className="mobile-inbox__toolbar">{tools}</div>
        ) : (
          toolsHost && createPortal(tools, toolsHost)
        ))}
      {(scope.effectiveValue !== 'all' || statusFilter !== 'All statuses') && (
        <div className="mobile-inbox__filter-summary">
          <span>
            {[
              scope.effectiveValue === 'all'
                ? null
                : scope.options.get(scope.effectiveValue),
              statusFilter === 'All statuses'
                ? null
                : INBOX_STATUS_LABELS[statusFilter],
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              scope.onChange('all');
              setStatusFilter('All statuses');
            }}
          >
            Clear filters
          </Button>
        </div>
      )}
      {hiddenAttention > 0 && (
        <Button
          variant="ghost"
          onClick={() => {
            scope.onChange('all');
            setStatusFilter('All statuses');
          }}
        >
          {hiddenAttention} {hiddenAttention === 1 ? 'needs' : 'need'} you
          outside this filter · Show all
        </Button>
      )}
      {arranging && (
        <div className="mobile-inbox__filter-summary">
          Arrange sections
          <Button variant="ghost" onClick={() => setArranging(false)}>
            Done
          </Button>
        </div>
      )}
      {searchOpen && (
        <input
          ref={searchRef}
          className="control control--input mobile-inbox__search"
          type="search"
          aria-label="Search chats and tasks"
          placeholder="Search…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {open && <StationAway />}
      <div className="mobile-inbox__list" ref={listRef}>
        <ListRefreshPull
          surfaceRef={listRef}
          refresh={retryable ? refresh : undefined}
          enabled={open}
        >
          {online && showLoadError && !hasVisibleItems ? (
            <ErrorState
              variant="compact"
              title="Couldn't load your chats"
              onRetry={
                refresh && retryable ? () => void refresh.run(true) : undefined
              }
              retrying={
                refresh?.phase === 'refreshing' || Boolean(refresh?.recovering)
              }
            />
          ) : !online && !hasVisibleItems ? null : pending &&
            !hasVisibleItems ? (
            <div
              role="status"
              aria-busy="true"
              aria-label="Loading chats and tasks"
            >
              <SkeletonList count={3} />
            </div>
          ) : showMap &&
            mapSource?.inventory?.data?.unavailable.some(
              (item) => item.offline,
            ) ? null : !hasVisibleItems && query.trim() ? (
            <InboxSearchEmpty query={query} scope={scope} setQuery={setQuery} />
          ) : !hasVisibleItems ? (
            <InboxEmpty
              filtered={
                scope.effectiveValue !== 'all' ||
                statusFilter !== 'All statuses'
              }
              onShowAll={() => {
                scope.onChange('all');
                setStatusFilter('All statuses');
              }}
            />
          ) : null}
          {(hasVisibleItems || !showLoadError || !online) && (
            // The rows stay; this says how old they are, and "Offline" while
            // the connection is down. With no rows, a failure is the error
            // row above, so only the offline form shows here.
            <HideableHeldReadNote
              // A time is for rows on screen; an empty answer has none to date.
              since={hasVisibleItems ? (heldSince ?? 0) : 0}
              failed={hasVisibleItems && Boolean(showLoadError)}
              warning={{
                ...INBOX_REFRESH_WARNING,
                facts: failedReads ?? [],
                fingerprint: inboxRefreshFingerprint(failedReads ?? []),
              }}
              settling={pending || (!loadError && Boolean(refresh?.recovering))}
              retrying={refresh?.phase === 'refreshing'}
              onRefresh={
                refresh && retryable ? () => void refresh.run(true) : undefined
              }
            />
          )}
          <ReadStatusNote items={tasks} />
          <InboxGroupList
            key={controller.stateKey}
            map={
              showMap && mapSource
                ? {
                    ...mapSource,
                    phone: true,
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
                    reveal: onClose,
                  }
                : undefined
            }
            swipeActions={!showMap && swipeActions}
            groups={groups}
            actionsOnHold
            searching={Boolean(controller.query.trim())}
            onSelectRow={choose}
            onHoldRow={
              showMap
                ? undefined
                : (item) => {
                    holdStill(item.id);
                    writeSelected((previous) => new Set(previous).add(item.id));
                  }
            }
            selectedIds={selected}
            requestedDetails={requestedDetails}
            onConsumeDetails={() => setRequestedDetails(null)}
            idPrefix="mobile-task-switcher"
            activeChatSessionId={activeChatSessionId}
            now={now}
            agents={agents}
            workFacts={controller.rowFacts}
            needs={needs}
            gitLocationByThreadId={gitLocationByThreadId}
            projectAccentBySlug={projectAccentBySlug}
            projectNames={scope.projectNames}
            projectIconBySlug={projectIconBySlug}
            collapsible={{
              sections: inboxSections,
              order: inboxSections.order,
              onReorder: !arranging
                ? undefined
                : (order) =>
                    setDeviceSetting('inboxSections', {
                      ...inboxSections,
                      order,
                    }),
              onToggle: (id) =>
                setDeviceSetting('inboxSections', {
                  ...inboxSections,
                  [id]: inboxSections[id] === false,
                }),
            }}
            chrome="touch"
            actionsInDetails
            more={controller.more}
            {...controller.rowActions}
          />
        </ListRefreshPull>
      </div>
      {open && selected && (
        <MobileInboxSelection
          key={controller.stateKey}
          selected={selected}
          groups={groups}
          facts={workFacts}
          onChange={setSelected}
          isCurrent={() =>
            open && authority !== null && authority?.isCurrent() !== false
          }
          snooze={controller.rowActions.onSnoozeWake}
          dismiss={controller.dismissSelected}
          cutOff={controller.cutOff}
          restore={controller.restore}
          deletable={controller.deletable}
          details={(item) => {
            setRequestedDetails(item.id);
            setSelected(null);
          }}
        />
      )}
      {open && onNewChat && !selecting && !arranging && (
        <NewChatAction className="mobile-inbox__new-chat" onClick={onNewChat} />
      )}
      {controller.notice}
      <ChatRowDialogHost controller={controller} />
      {sources.dialog}
    </section>
  );
}

export const MobileInboxPanel = memo(MobileInboxPanelImpl);
