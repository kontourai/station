import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useNavigationActions } from '../contexts/NavigationContext';
import { useFoldSplit } from '../hooks/useFoldSplit';
import { useIsMobile, useStackedListDetail } from '../hooks/useIsMobile';
import { useSwipeActions } from '../hooks/useSwipeActions';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../lib/startup-presentation';
import { activatable } from '../utils/activatable';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { DetailPaneContext } from './detail-pane-context';
import { DocumentGlyph } from './icons/Glyph';
import {
  useIsPageFramed,
  usePageFrameActionsSlot,
  usePageFrameMobileDetailSlot,
  usePageHeader,
  useRegisterPageFrameMobileDetailSheet,
} from './page-frame';
import {
  collapseSplitPaneState,
  expandSplitPaneState,
  foldSnappedListWidth,
  framedBreadcrumbSegments,
  parseSplitPaneState,
  resizePaneFromKeyboard,
  resizePaneFromPointer,
  SPLIT_PANE_MAX_WIDTH,
  SPLIT_PANE_MIN_WIDTH,
  serializeSplitPaneState,
  shouldShowMobileDetailSheet,
  splitPaneStorageKey,
  visibleBreadcrumbSegments,
} from './SplitPaneLayout.logic';
import { useSplitPaneExternalReturnFocus } from './split-pane-return-focus-context';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  FilteredEmpty,
  Skeleton,
  SkeletonBlock,
  SkeletonList,
} from './state';
import './SplitPaneLayout.css';

// Keep the server render free of a layout-effect warning while still moving a
// mobile sheet before the browser's first paint. The SSR shape is the inline
// fallback below; the one unmanaged portal root replaces it during hydration.
const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

type DetailPortalPlacement = 'bootstrap' | 'inline' | 'portaled' | 'detached';

function detailRootClassName(
  rightVisible: boolean,
  showMobileDetailSheet: boolean,
  placement: DetailPortalPlacement,
): string {
  return `split-pane__right${rightVisible ? ' split-pane__right--visible' : ''}${showMobileDetailSheet ? ' split-pane__right--sheet' : ''}${placement === 'portaled' ? ' split-pane__right--portaled' : ''}`;
}

export interface SplitPaneItem {
  id: string;
  name: string;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  /** Small inline marker rendered next to the name (e.g. an agent-type badge). */
  badge?: React.ReactNode;
  /**
   * Row-level content rendered OUTSIDE the row button, on its trailing edge.
   *
   * Outside, because `badge`/`icon` render inside a `<button>` and a button
   * may not contain interactive content — a control here (the Sessions list's
   * project-filter pill, archive#3027) has to be a sibling of the row button,
   * not a descendant. A row without this prop renders exactly the markup it
   * always did; the flex wrapper only appears when there is something to put
   * in it.
   */
  trailing?: React.ReactNode;
  swipeAction?: { label: string; onSelect: () => void };
  /**
   * Makes the row button a drag source (#3159: a conversation reference).
   * Absent renders the row exactly as before.
   */
  onDragStart?: (event: React.DragEvent<HTMLElement>) => void;
  onDragEnd?: () => void;
  /** The section this row sits in; a heading is emitted where it changes. */
  section?: string;
  /**
   * How that heading renders, when the host owns its words and face (the
   * Activity lanes render the shared work-group label). Defaults to the
   * `section` text in this layout's own section-header style.
   */
  sectionLabel?: React.ReactNode;
  /** Controls after the last row; a stable id preserves focus during paging. */
  sectionFooter?: { id: string; content: React.ReactNode };
  /**
   * Optional presentation-only collapsible group. A group is emitted by a
   * caller as contiguous items; rows outside a group retain the original
   * markup path exactly.
   */
  group?: {
    id: string;
    label: string;
    /**
     * Start collapsed (#2312's older Drafts) rather than expanded. Selecting
     * a member still reveals it.
     */
    collapsedByDefault?: boolean;
    /** Optional compact actions rendered beside the group toggle. */
    renderSummary?: (
      focusMember: (memberId: string) => void,
    ) => React.ReactNode;
  };
}

interface SplitPaneLayoutProps {
  /** Stable id for skeleton-owned resize/collapse persistence. */
  paneId?: string;
  // Left panel
  items: SplitPaneItem[];
  /**
   * Section labels that must remain visible even when they contain no items.
   * This is inventory chrome, not a placeholder item: empty sections never
   * become selectable rows.
   */
  emptySections?: readonly string[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onVisibleItemsChange?: (ids: readonly string[]) => void;
  onDeselect?: () => void;
  onSearch: (query: string) => void;
  searchValue?: string;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  searchPlaceholder?: string;
  onAdd?: () => void;
  addLabel?: string;
  /**
   * Extra actions rendered next to the Add button in the sidebar footer —
   * below the list, pinned outside its scroll region.
   *
   * Accepts a render function for the same reason `listIntro` does: a footer
   * that starts new work needs to select the row it just created, and going
   * through the skeleton's own `selectItem` keeps the mobile return-focus
   * capture (archive#1259) that a raw `onSelect` call would skip.
   */
  sidebarActions?:
    | React.ReactNode
    | ((selectItem: (id: string) => void) => React.ReactNode);
  /**
   * Page-level actions for this collection (a secondary "Browse Registry", a
   * "Run independent review"). They render beside the Add button in the page
   * header's action cell when the route is framed, and in the list footer
   * when it is not. Anything that is list chrome rather than a page action
   * belongs in `sidebarActions`.
   */
  headerActions?: React.ReactNode;
  /** Show loading spinner in list panel instead of items */
  loading?: boolean;
  /**
   * The list READ failed.
   *
   * Every split-pane route derives its list from a query, and a failed query
   * settles with no data — which `items.length === 0` cannot tell apart from
   * a genuinely empty collection. Guidance therefore asserted "No installed
   * skills yet" over a 500. Error is not empty: when this is
   * truthy AND `items` is empty, the list pane renders `ErrorState` with a
   * Retry instead of the empty branch below.
   *
   * archive#771: this used to outrank `items`
   * unconditionally, so a REFETCH failure with cached items still on hand
   * blanked a working list behind an error card — the exact regression archive#769
   * exists to prevent (`ProjectPage` renders cached data with no banner on a
   * refetch failure). A non-empty `items` now always wins: the list keeps
   * rendering, silently, exactly as it did before the query re-fired.
   *
   * Typed `unknown` because callers hand it React Query's `error` directly;
   * only its truthiness and (if it is an `Error`) its message are read.
   */
  error?: unknown;
  /** Retry handler for the list-read failure above (usually `refetch`). */
  onRetry?: () => void;
  /** Optional custom title for the list-read failure. */
  listErrorTitle?: string;
  /** Optional custom empty-state copy for the left list panel */
  listEmptyTitle?: string;
  listEmptyDescription?: string;
  listFilteredEmptyNoun?: string;
  /**
   * True when the caller's UNFILTERED collection is itself empty — not
   * merely that a search/filter currently matches nothing. When true, an
   * empty `items` always renders the plain list-empty state (never
   * `FilteredEmpty`), even while `searchValue` holds a typed query.
   *
   * Without this, a route whose collection is genuinely empty AND has a
   * stale/typed query attributed the emptiness to the query — "Nothing in
   * X matches your search" with a "Clear filter" action that fixes
   * nothing, because there is nothing regardless of the filter (archive#4463).
   * Defaults to `false`
   * (unset callers keep exactly their current behavior).
   */
  collectionEmpty?: boolean;
  /** Optional task-first guidance rendered before list items on every viewport. */
  listIntro?:
    | React.ReactNode
    | ((selectItem: (id: string) => void) => React.ReactNode);
  /**
   * Extra class on the list container (`.split-pane__list`) — for the
   * caller's own presentational opt-ins (e.g. `entrance-stagger`,
   * station#753 item 2) rather than a per-surface wrapper around a
   * component every split-pane route already shares.
   */
  listClassName?: string;
  /** Compact constrained-height regions; footer cards may mark secondary
   * copy with split-pane__secondary-copy and use split-pane__action-card. */
  heightResponsive?: boolean;
  /** Compact mobile header and consistent list gutters for dense pickers. */
  compact?: boolean;
  // Right panel
  children: React.ReactNode;
  emptyIcon?: React.ReactNode;
  emptyTitle?: string;
  emptyDescription?: string;
  /** Custom empty state content — replaces the default icon/title/desc */
  emptyContent?: React.ReactNode;
  /** Open custom emptyContent as the mobile detail sheet (for create flows). */
  unselectedDetailOpen?: boolean;
  // Header
  label: string;
  /** Map of breadcrumb segment text → click handler. Segments not in this map are plain text. */
  breadcrumbLinks?: Record<string, () => void>;
  title: string;
  subtitle?: string;
}

/** Hoisted so the provider's value is referentially stable across renders. */
const DETAIL_PANE_CONTEXT = { inDetailPane: true } as const;

// archive#4463: this used to hand-roll its own icon+2-line row
// placeholder — the exact shape `SkeletonList` already owns (its own doc
// comment names this layout as the reason it exists). One shared component,
// one CSS rhythm, for every split-pane list across the app.
function SplitPaneListSkeleton() {
  return <SkeletonList count={7} label="Loading list" />;
}

function SplitPaneDetailSkeleton() {
  return (
    // No role/aria-busy on this wrapper: the header lines below are each
    // already `aria-hidden` (Skeleton's own contract), and `SkeletonBlock`
    // below is itself a `role="status"` region. A second status landmark
    // here would double-announce the same wait to a screen reader.
    <div className="split-pane__detail-skeleton">
      <div className="split-pane__detail-skeleton-header">
        <Skeleton
          variant="line"
          className="split-pane__detail-skeleton-title"
        />
        <Skeleton variant="line" className="split-pane__detail-skeleton-meta" />
      </div>
      {/* The header above is item-specific chrome with no shared equivalent;
          the body is exactly the region-shaped wait `SkeletonBlock` already
          owns, so it delegates rather than repeating three hand-placed
          `<Skeleton variant="block">`s. */}
      <SkeletonBlock
        count={3}
        label="Loading detail"
        className="split-pane__detail-skeleton-blocks"
      />
    </div>
  );
}

/*
 * List keyboard model (roving tabindex).
 *
 * Every list LINE is a row button, or a group's toggle, plus whatever the
 * caller put beside it (`trailing`, a group's `renderSummary`). The list is
 * one composite: exactly one line is in the Tab sequence at a time.
 * - Up/Down move focus between line primaries (rows and group toggles, in
 *   DOM order); Home/End jump to the first/last. Focus moves; selection does
 *   not — Enter/Space on the row button select, as they always have.
 * - Right/Left walk from the line's primary into its own controls and back,
 *   the APG grid convention for a row with cells.
 * - Tab from the active line's primary reaches that line's controls; other
 *   lines' controls leave the Tab sequence, so a 40-row list costs two or
 *   three stops, not two per row.
 * The Tab stop is the line last focused; failing that, the selected row;
 * failing that, the first line.
 */
const NAV_ATTR = 'data-split-pane-nav';
const LINE_ATTR = 'data-split-pane-line';
/** Original `tabindex` of a demoted control (`''` when it had none). */
const DEMOTED_ATTR = 'data-split-pane-demoted';
const LINE_FOCUSABLE =
  'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';

function lineControls(line: Element): HTMLElement[] {
  return Array.from(line.querySelectorAll<HTMLElement>(LINE_FOCUSABLE)).filter(
    (element) => !element.hasAttribute(NAV_ATTR),
  );
}

/** A control Right/Left can actually land on: enabled, shown, laid out. */
function isReachable(element: HTMLElement): boolean {
  if (element.matches(':disabled')) return false;
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  // Chromium/WebKit/Gecko all ship checkVisibility; jsdom does not lay out,
  // so there it is simply absent and visibility is not judged.
  return typeof element.checkVisibility === 'function'
    ? element.checkVisibility()
    : true;
}

/**
 * Only the active line's own controls stay in the Tab sequence. Callers own
 * the markup of `trailing`/`renderSummary`, so their controls are demoted
 * here and later restored to the tabindex they carry at that point.
 */
function syncLineTabStops(list: HTMLElement, tabStopKey: string | null) {
  for (const line of list.querySelectorAll(`[${LINE_ATTR}]`)) {
    const active = line.getAttribute(LINE_ATTR) === tabStopKey;
    for (const control of lineControls(line)) {
      const demoted = control.getAttribute(DEMOTED_ATTR);
      if (active) {
        if (demoted === null) continue;
        if (demoted === '') control.removeAttribute('tabindex');
        else control.setAttribute('tabindex', demoted);
        control.removeAttribute(DEMOTED_ATTR);
      } else if (demoted === null) {
        control.setAttribute(
          DEMOTED_ATTR,
          control.getAttribute('tabindex') ?? '',
        );
        control.setAttribute('tabindex', '-1');
      }
    }
  }
}

/**
 * A caller that writes `tabindex` on a control we demoted (React re-applying
 * a changed `tabIndex` prop) has changed the value to restore. Record it, and
 * keep the control demoted. Our own writes never reach this: they are drained
 * with `takeRecords()` right after each sync.
 */
function absorbCallerTabindexWrites(records: MutationRecord[]) {
  for (const record of records) {
    if (record.type !== 'attributes' || record.attributeName !== 'tabindex')
      continue;
    const control = record.target as HTMLElement;
    if (!control.hasAttribute(DEMOTED_ATTR)) continue;
    control.setAttribute(DEMOTED_ATTR, control.getAttribute('tabindex') ?? '');
    control.setAttribute('tabindex', '-1');
  }
}

function linePrimary(line: Element): HTMLElement | null {
  return line.hasAttribute(NAV_ATTR)
    ? (line as HTMLElement)
    : line.querySelector<HTMLElement>(`[${NAV_ATTR}]`);
}

/**
 * Keys an owning control already needs: text entry, and every widget whose
 * APG pattern binds arrows (menus, listboxes, radio groups, tabs, sliders,
 * spin buttons, grids, trees, comboboxes) or that opens a dialog.
 */
const OWNS_ARROW_KEYS = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  ...[
    'menu',
    'menubar',
    'listbox',
    'dialog',
    'radiogroup',
    'tablist',
    'slider',
    'spinbutton',
    'grid',
    'treegrid',
    'tree',
    'combobox',
  ].map((role) => `[role="${role}"]`),
].join(', ');

function ownsArrowKeys(target: HTMLElement): boolean {
  return Boolean(target.closest(OWNS_ARROW_KEYS));
}

function SwipeableSplitPaneRow({
  action,
  itemKey,
  children,
}: {
  action: NonNullable<SplitPaneItem['swipeAction']>;
  itemKey: string;
  children: React.ReactNode;
}) {
  const mobile = useIsMobile();
  const { open, close, style, dragging, actionsVisible, ...gestures } =
    useSwipeActions(mobile, {
      triggerSelector: '.split-pane__item',
      actionWidth: 96,
    });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: touch gesture exposes a button, with the same action available in the detail menu.
    <div
      className="split-pane__swipe-row"
      data-split-pane-line={itemKey}
      data-dragging={dragging || undefined}
      style={style}
      {...gestures}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget
          .querySelector<HTMLButtonElement>('.split-pane__item')
          ?.focus();
        close();
      }}
    >
      <div
        className="split-pane__swipe-actions"
        hidden={!actionsVisible}
        inert={!open}
      >
        <Button
          variant="danger"
          onClick={() => {
            close();
            action.onSelect();
          }}
        >
          {action.label}
        </Button>
      </div>
      <div className="split-pane__swipe-content">{children}</div>
    </div>
  );
}

export function SplitPaneLayout({
  paneId,
  items,
  emptySections = [],
  selectedId,
  onSelect,
  onVisibleItemsChange,
  onDeselect,
  onSearch,
  searchValue,
  searchInputRef,
  searchPlaceholder = 'Search...',
  onAdd,
  addLabel = 'New item',
  sidebarActions,
  headerActions,
  loading,
  error,
  onRetry,
  listErrorTitle,
  listEmptyTitle = 'No items yet',
  listEmptyDescription,
  listFilteredEmptyNoun = 'items',
  collectionEmpty = false,
  listIntro,
  listClassName,
  heightResponsive = false,
  compact = false,
  children,
  emptyIcon = <DocumentGlyph />,
  emptyTitle = 'Nothing selected',
  emptyDescription = 'Select an item from the list',
  emptyContent,
  unselectedDetailOpen = false,
  label,
  breadcrumbLinks,
  title,
  subtitle,
}: SplitPaneLayoutProps) {
  // Stacking (list, then a detail sheet) is a room question, not a phone
  // one: a foldable open in portrait is a phone shell with room for both.
  const stacked = useStackedListDetail();
  const framed = useIsPageFramed();
  const actionsSlot = usePageFrameActionsSlot();
  const { navigate } = useNavigationActions();
  const paneRef = useRef<HTMLDivElement | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const collapseButtonRef = useRef<HTMLButtonElement | null>(null);
  const reopenButtonRef = useRef<HTMLButtonElement | null>(null);
  const mobileBackButtonRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const detailInlineHostRef = useRef<HTMLDivElement | null>(null);
  const detailPortalRootRef = useRef<HTMLDivElement | null>(null);
  const itemButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingDesktopFocusRef = useRef<'collapse' | 'reopen' | null>(null);
  const pendingMobileFocusRef = useRef<'dismiss' | 'return' | null>(null);
  const mobileReturnFocusFrameRef = useRef<number | null>(null);
  const returningFromMobileDetailRef = useRef(false);
  const mobileDetailWasShownRef = useRef(false);
  const mobileDetailWasLogicallyOpenRef = useRef(false);
  const externalMobileReturnFocus = useSplitPaneExternalReturnFocus();
  /**
   * archive#1259. Only the `'return'` half of the mobile effect below is
   * return-focus; the element it returns to is a list row, and the detail pane
   * the sheet opened is free to delete, rename or filter that row out while it
   * is on screen. A bare ref to the button was then a detached node, and
   * `.focus` on one is a silent no-op that leaves `<body>` focused — the
   * archive#1126 outcome. Capture the row *and its ancestors* while all of them
   * are still attached so the restore has somewhere to fall back to.
   */
  const mobileFocusReturnRef = useRef<HTMLElement[]>([]);
  const [paneState, setPaneState] = useState(() => {
    if (!paneId || typeof window === 'undefined') {
      return parseSplitPaneState(null);
    }
    return parseSplitPaneState(
      window.localStorage.getItem(splitPaneStorageKey(paneId)),
    );
  });
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // A `collapsedByDefault` group is expanded only once the reader opens it;
  // every other group is collapsed only once the reader closes it.
  const [openedGroups, setOpenedGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const expandGroup = (groupId: string) => {
    setCollapsedGroups((current) => {
      if (!current.has(groupId)) return current;
      const next = new Set(current);
      next.delete(groupId);
      return next;
    });
    setOpenedGroups((current) =>
      current.has(groupId) ? current : new Set(current).add(groupId),
    );
  };
  const [pendingGroupMemberFocus, setPendingGroupMemberFocus] = useState<
    string | null
  >(null);

  // A route can select a child before the reader opens its run. Selection is
  // an explicit request to reveal that row, so it wins over collapsed chrome.
  useEffect(() => {
    const selectedGroupId = items.find((item) => item.id === selectedId)?.group
      ?.id;
    if (!selectedGroupId) return;
    setCollapsedGroups((current) => {
      if (!current.has(selectedGroupId)) return current;
      const next = new Set(current);
      next.delete(selectedGroupId);
      return next;
    });
    setOpenedGroups((current) =>
      current.has(selectedGroupId)
        ? current
        : new Set(current).add(selectedGroupId),
    );
  }, [items, selectedId]);

  useEffect(() => {
    if (!pendingGroupMemberFocus) return;
    const target = itemButtonRefs.current.get(pendingGroupMemberFocus);
    if (!target) {
      // a missed target (member unmounted between activation and
      // commit) must clear the pending id — leaving it set makes the NEXT
      // activation of the same member a same-value setState that React bails
      // out on, so the effect never re-runs and focus silently dies forever.
      setPendingGroupMemberFocus(null);
      return;
    }
    target.focus();
    setPendingGroupMemberFocus(null);
  }, [pendingGroupMemberFocus]);

  const rowIdPrefix = useId();
  const [activeNavKey, setActiveNavKey] = useState<string | null>(null);
  // A new selection made from OUTSIDE the list (route, deep link) is where
  // the list resumes; a stale "last focused" line must not outrank it. While
  // focus is inside the list the reader's own line stays the Tab stop.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on selection change only.
  useEffect(() => {
    const list = listRef.current;
    if (list?.contains(list.ownerDocument.activeElement)) return;
    setActiveNavKey(null);
  }, [selectedId]);
  /** The line focus is on, kept past its removal so focus can be rehomed. */
  const focusedLineRef = useRef<string | null>(null);
  const tabStopKeyRef = useRef<string | null>(null);
  const tabStopObserverRef = useRef<MutationObserver | null>(null);

  const focusGroupMember = (groupId: string, memberId: string) => {
    expandGroup(groupId);
    setPendingGroupMemberFocus(memberId);
  };
  const storageKey = useMemo(
    () => (paneId ? splitPaneStorageKey(paneId) : null),
    [paneId],
  );
  const showMobileDetailSheet = shouldShowMobileDetailSheet(
    stacked,
    selectedId,
    unselectedDetailOpen,
  );
  const mobileDetailLogicallyOpen = Boolean(selectedId || unselectedDetailOpen);
  const leftVisible = !stacked ? !paneState.collapsed : !showMobileDetailSheet;
  const rightVisible = !stacked || showMobileDetailSheet;
  // On a folded display the split IS the crease: the list fills the side
  // before it and the detail starts after it (fold-layout rules in the CSS).
  const foldSplit = useFoldSplit(paneRef);
  const foldListWidth = foldSnappedListWidth(foldSplit, {
    stacked,
    collapsed: paneState.collapsed,
  });
  const mobileDetailSlot = usePageFrameMobileDetailSlot();
  const [detailPortalPlacement, setDetailPortalPlacement] =
    useState<DetailPortalPlacement>('bootstrap');
  const wantsMobilePortal = stacked && framed && showMobileDetailSheet;
  // Placement is state, rather than a parentNode read during render: an
  // imperative reparent in layout effect otherwise leaves inert/focus one
  // render behind the actual sheet.
  const mobileDetailPortaled =
    detailPortalPlacement === 'portaled' &&
    wantsMobilePortal &&
    Boolean(mobileDetailSlot);
  // Only a rendered portal makes its owning PageFrame inert. A framed route
  // whose slot has not mounted yet renders no inline fallback, so it cannot
  // briefly publish a transformed mobile sheet.
  useRegisterPageFrameMobileDetailSheet(mobileDetailPortaled);
  const mobileDetailRendered =
    showMobileDetailSheet &&
    (mobileDetailPortaled || (!framed && detailPortalPlacement === 'inline'));

  /*
   * Detail children have one React portal target for their entire lifetime.
   * We move that target rather than asking React to switch between an inline
   * subtree and a portal (or between portal targets), which would remount form
   * state whenever the browser crosses the mobile breakpoint.
   */
  useIsomorphicLayoutEffect(() => {
    const inlineHost = detailInlineHostRef.current;
    if (!inlineHost) return;
    let root = detailPortalRootRef.current;
    if (!root) {
      root = inlineHost.ownerDocument.createElement('div');
      detailPortalRootRef.current = root;
    }

    const target = wantsMobilePortal ? mobileDetailSlot : inlineHost;
    const placement: DetailPortalPlacement = target
      ? target === mobileDetailSlot
        ? 'portaled'
        : 'inline'
      : 'detached';
    root.className = detailRootClassName(
      rightVisible,
      showMobileDetailSheet,
      placement,
    );
    if (target && root.parentNode !== target) target.appendChild(root);
    if (!target && root.parentNode) root.remove();
    setDetailPortalPlacement((current) =>
      current === placement ? current : placement,
    );
  }, [
    mobileDetailSlot,
    rightVisible,
    showMobileDetailSheet,
    wantsMobilePortal,
  ]);

  // This is intentionally separate from the reconciliation effect above:
  // changing a slot/breakpoint only reparents; actual component unmount is the
  // one time the unmanaged root is removed. StrictMode reuses the same ref.
  useIsomorphicLayoutEffect(
    () => () => {
      detailPortalRootRef.current?.remove();
    },
    [],
  );

  useEffect(() => {
    if (!storageKey || typeof window === 'undefined') return;
    window.localStorage.setItem(storageKey, serializeSplitPaneState(paneState));
  }, [paneState, storageKey]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      if (mobileReturnFocusFrameRef.current !== null) {
        cancelAnimationFrame(mobileReturnFocusFrameRef.current);
        mobileReturnFocusFrameRef.current = null;
      }
      // A section can unmount while its routed mobile detail is still open.
      // That is navigation away, not a sheet close within this list, so it
      // must abandon its local return intent rather than restore into another
      // section (or leave the old opener available to a later mount).
      pendingMobileFocusRef.current = null;
      mobileFocusReturnRef.current = [];
      returningFromMobileDetailRef.current = false;
      mobileDetailWasShownRef.current = false;
      mobileDetailWasLogicallyOpenRef.current = false;
    };
  }, []);

  useEffect(() => {
    const pendingFocus = pendingDesktopFocusRef.current;
    if (pendingFocus === 'reopen' && paneState.collapsed) {
      reopenButtonRef.current?.focus();
      pendingDesktopFocusRef.current = null;
    } else if (pendingFocus === 'collapse' && !paneState.collapsed) {
      collapseButtonRef.current?.focus();
      pendingDesktopFocusRef.current = null;
    }
  }, [paneState.collapsed]);

  // Two different jobs share this effect. `'dismiss'` is a *control swap*:
  // the sheet just opened and focus moves forward onto its back button, the
  // same shape as the collapse/reopen pair above. `'return'` is the only
  // return-focus move in this file — the sheet closed and focus goes back to
  // whatever opened it. They must not be conflated: a control swap targets a
  // control that exists because the surface is open, so it can never have been
  // destroyed by the surface's own action.
  useEffect(() => {
    const wasMobileDetailShown = mobileDetailWasShownRef.current;
    const wasMobileDetailLogicallyOpen =
      mobileDetailWasLogicallyOpenRef.current;
    if (showMobileDetailSheet && !wasMobileDetailShown) {
      if (mobileReturnFocusFrameRef.current !== null) {
        cancelAnimationFrame(mobileReturnFocusFrameRef.current);
        mobileReturnFocusFrameRef.current = null;
      }
      if (mobileFocusReturnRef.current.length === 0) {
        mobileFocusReturnRef.current =
          externalMobileReturnFocus?.takeExternalReturnFocus() ?? [];
      }
      pendingMobileFocusRef.current ??= 'dismiss';
    }
    // Closing a routed detail (history, Cancel, or another owner changing the
    // route) removes the mobile sheet without invoking its Back handler. It
    // still closes this split pane's surface, so use the same one-shot return
    // path. A desktop breakpoint is only a reparenting transition and must not
    // consume or restore the mobile chain.
    if (
      stacked &&
      wasMobileDetailShown &&
      !showMobileDetailSheet &&
      pendingMobileFocusRef.current !== 'return'
    ) {
      returningFromMobileDetailRef.current = true;
      pendingMobileFocusRef.current = 'return';
    }
    // A breakpoint preserves an open detail and its prospective return chain,
    // but closing that detail while desktop owns it has no mobile sheet to
    // return from. Abandon the old intent before a later mobile deep link can
    // mistake it for this surface's opener.
    if (
      !stacked &&
      wasMobileDetailLogicallyOpen &&
      !mobileDetailLogicallyOpen
    ) {
      if (mobileReturnFocusFrameRef.current !== null) {
        cancelAnimationFrame(mobileReturnFocusFrameRef.current);
        mobileReturnFocusFrameRef.current = null;
      }
      pendingMobileFocusRef.current = null;
      mobileFocusReturnRef.current = [];
      returningFromMobileDetailRef.current = false;
    }
    mobileDetailWasShownRef.current = showMobileDetailSheet;
    mobileDetailWasLogicallyOpenRef.current = mobileDetailLogicallyOpen;
    const pendingFocus = pendingMobileFocusRef.current;
    if (pendingFocus === 'dismiss' && mobileDetailRendered) {
      // A framed sheet first waits for its page-level portal ref. Keep the
      // pending request until the Back control exists; otherwise a commit
      // would clear it before the portal's child has mounted.
      if (!mobileBackButtonRef.current) return;
      const focusBack = () => {
        mobileBackButtonRef.current?.focus();
        pendingMobileFocusRef.current = null;
      };
      if (initialStartupIsActive()) return afterInitialStartup(focusBack);
      focusBack();
    } else if (pendingFocus === 'return' && stacked && !showMobileDetailSheet) {
      const returnChain = mobileFocusReturnRef.current;
      // Removing the focused Back button can make the browser synchronously
      // rehome focus on `.content-view` before this passive effect. For this
      // explicit Back return, that is the preserved surface's teardown/route
      // fallback, not an unrelated actor claiming focus. Focus outside this
      // content view still retains applyReturnFocus's normal veto.
      const closingSurface =
        returnChain.length > 0 && returningFromMobileDetailRef.current
          ? (paneRef.current?.closest<HTMLElement>('.content-view') ??
            paneRef.current?.ownerDocument.querySelector<HTMLElement>(
              '.content-view',
            ) ??
            null)
          : detailPortalRootRef.current;
      // PageFrame removes inert in its own state transition. Wait one frame
      // so the row/list chain is focusable again rather than silently walking
      // it while inert and falling through to `.content-view`.
      mobileReturnFocusFrameRef.current =
        returnChain.length > 0
          ? restoreReturnFocus(returnChain, closingSurface)
          : requestAnimationFrame(() => listRef.current?.focus());
      mobileFocusReturnRef.current = [];
      returningFromMobileDetailRef.current = false;
      pendingMobileFocusRef.current = null;
    }
  }, [
    externalMobileReturnFocus,
    stacked,
    mobileDetailLogicallyOpen,
    showMobileDetailSheet,
    mobileDetailRendered,
  ]);

  function collapseListPane() {
    pendingDesktopFocusRef.current = 'reopen';
    setPaneState((current) => collapseSplitPaneState(current));
  }

  function expandListPane() {
    pendingDesktopFocusRef.current = 'collapse';
    setPaneState((current) => expandSplitPaneState(current));
  }

  function selectItem(id: string) {
    if (stacked) {
      // `listIntro` can call this for a row that has no button of its own; the
      // capture then falls back to whatever the user actually activated, which
      // is the control focus belongs on either way.
      mobileFocusReturnRef.current = captureReturnFocus(
        itemButtonRefs.current.get(id),
      );
      pendingMobileFocusRef.current = 'dismiss';
    }
    onSelect(id);
  }

  function activateAdd(event: React.MouseEvent<HTMLButtonElement>) {
    if (stacked) {
      mobileFocusReturnRef.current = captureReturnFocus(event.currentTarget);
      pendingMobileFocusRef.current = 'dismiss';
    }
    onAdd?.();
  }

  function dismissMobileDetail() {
    returningFromMobileDetailRef.current = true;
    pendingMobileFocusRef.current = 'return';
    onDeselect?.();
  }

  function startResize(event: React.PointerEvent<HTMLButtonElement>) {
    if (stacked || paneState.collapsed) return;
    event.preventDefault();
    const paneLeft = paneRef.current?.getBoundingClientRect().left ?? 0;
    const pointerId = event.pointerId;
    const divider = event.currentTarget;
    resizeCleanupRef.current?.();
    divider.setPointerCapture?.(pointerId);

    function onPointerMove(moveEvent: PointerEvent) {
      if (moveEvent.pointerId !== pointerId) return;
      setPaneState((current) => ({
        ...current,
        width: resizePaneFromPointer(moveEvent.clientX, paneLeft),
      }));
    }

    const cleanupResize = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishResize);
      window.removeEventListener('pointercancel', finishResize);
      divider.removeEventListener('lostpointercapture', cleanupResize);
      if (divider.hasPointerCapture?.(pointerId)) {
        divider.releasePointerCapture?.(pointerId);
      }
      if (resizeCleanupRef.current === cleanupResize) {
        resizeCleanupRef.current = null;
      }
    };

    function finishResize(finishEvent: PointerEvent) {
      if (finishEvent.pointerId !== pointerId) return;
      cleanupResize();
    }

    resizeCleanupRef.current = cleanupResize;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishResize);
    window.addEventListener('pointercancel', finishResize);
    divider.addEventListener('lostpointercapture', cleanupResize, {
      once: true,
    });
  }

  function resizeWithKeyboard(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (stacked || paneState.collapsed) return;
    const nextWidth = resizePaneFromKeyboard(paneState.width, event.key, {
      shiftKey: event.shiftKey,
    });
    if (nextWidth === null) return;
    event.preventDefault();
    setPaneState((current) => ({
      ...current,
      width:
        resizePaneFromKeyboard(current.width, event.key, {
          shiftKey: event.shiftKey,
        }) ?? current.width,
    }));
  }

  /**
   * Framed, the eyebrow is the page header's: `framedBreadcrumbSegments`
   * drops the trailing crumb that restates the frame's own `<h1>`
   * unconditionally (archive#4463 — the shell audit
   * retired the self-referential eyebrow this used to render, e.g.
   * `SCHEDULE` above `Schedule`), leaving only real ancestors — none for a
   * top-level route, the parent for a subpage. Unframed, the old dedup
   * stands — there the eyebrow sits directly above the same word at nearly
   * the same size, which is the case it exists to suppress.
   */
  const breadcrumbSegments = framed
    ? framedBreadcrumbSegments(label, title)
    : visibleBreadcrumbSegments(label, title, breadcrumbLinks);
  /**
   * Handlers are read through refs at click time, not captured, so the
   * memoised node below can stay referentially stable across renders while
   * still calling the current `breadcrumbLinks` entry. Capturing them would
   * make the node identity change every render, and `usePageHeader` settles
   * only on values that are `Object.is`-stable.
   */
  const breadcrumbLinksRef = useRef(breadcrumbLinks);
  breadcrumbLinksRef.current = breadcrumbLinks;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const segmentsKey = breadcrumbSegments.join(' / ');
  const linkedKey = breadcrumbSegments
    .map((seg) => (breadcrumbLinks?.[seg.toLowerCase()] ? '1' : '0'))
    .join('');
  const breadcrumb = useMemo(() => {
    const segs = segmentsKey ? segmentsKey.split(' / ') : [];
    return segs.map((seg, i, arr) => {
      const isLast = i === arr.length - 1;
      // The last segment of whatever trail actually gets rendered is
      // terminal and stays inert text unless the view wired an explicit
      // link to it. This is deliberately UNCONDITIONAL on `framed`.
      //
      // archive#4463: an earlier version of this made
      // every framed segment "an ancestor by construction" on the theory
      // that `framedBreadcrumbSegments` already drops the one naming the
      // current page — but that only holds when the trailing segment
      // literally restates the title. `framedBreadcrumbSegments` KEEPS the
      // last segment whenever it does NOT restate the title (a real
      // multi-level trail, e.g. an entity slug ahead of an editor tab), and
      // that kept segment is not necessarily a real top-level route —
      // auto-linking it fabricated live `/edit`, `/detail`, `/tools`
      // destinations on the first branch that unsuppressed one. A kept
      // terminal crumb is exactly as uncertain framed as it is unframed, so
      // it gets the same treatment: inert unless `breadcrumbLinks` says
      // otherwise.
      const isTerminal = isLast;
      const hasExplicit = linkedKey[i] === '1';
      const handler =
        hasExplicit || !isTerminal
          ? () => {
              const explicit = breadcrumbLinksRef.current?.[seg.toLowerCase()];
              if (explicit) explicit();
              else if (!isTerminal)
                navigateRef.current(`/${seg.toLowerCase()}`);
            }
          : undefined;
      return (
        <React.Fragment key={i}>
          {handler ? (
            <span
              className="split-pane__label-link"
              {...activatable(handler, { role: 'link' })}
            >
              {seg}
            </span>
          ) : (
            <span>{seg}</span>
          )}
          {!isLast && <span className="split-pane__label-sep"> / </span>}
        </React.Fragment>
      );
    });
  }, [segmentsKey, linkedKey]);
  /**
   * Framed, the collection's title belongs to the page header — the pane
   * keeps its search and its list and stops rendering a page-level heading
   * of its own. This is the whole of SHELL-11's split-pane fork: eight routes
   * substituted a 14.7px panel title for a page header, and no route can do
   * that any more because the layout that made it possible now publishes
   * upward instead.
   */
  const headerContent = useMemo(
    () =>
      framed
        ? {
            eyebrow: breadcrumb.length > 0 ? breadcrumb : undefined,
            title,
            subtitle,
          }
        : null,
    [framed, breadcrumb, title, subtitle],
  );
  usePageHeader(headerContent);

  const isGroupExpanded = (group: NonNullable<SplitPaneItem['group']>) =>
    group.collapsedByDefault
      ? openedGroups.has(group.id)
      : !collapsedGroups.has(group.id);
  // The rendered lines, in the order the list below emits them.
  const navKeys: string[] = [];
  const listRendersItems = !loading && items.length > 0;
  if (listRendersItems) {
    items.forEach((item, i) => {
      const group = item.group;
      if (group && group.id !== items[i - 1]?.group?.id) {
        navKeys.push(`group:${group.id}`);
      }
      if (!group || isGroupExpanded(group)) navKeys.push(`item:${item.id}`);
    });
  }
  const tabStopKey =
    activeNavKey && navKeys.includes(activeNavKey)
      ? activeNavKey
      : selectedId !== null && navKeys.includes(`item:${selectedId}`)
        ? `item:${selectedId}`
        : (navKeys[0] ?? null);

  const visibleItemsKey = JSON.stringify(
    navKeys.filter((key) => key.startsWith('item:')).map((key) => key.slice(5)),
  );
  useIsomorphicLayoutEffect(() => {
    onVisibleItemsChange?.(JSON.parse(visibleItemsKey));
  }, [onVisibleItemsChange, visibleItemsKey]);

  tabStopKeyRef.current = tabStopKey;

  // Children re-render on their own (a trailing cell revealing a Fix button,
  // a caller flipping a control's tabIndex), which never re-runs this
  // component's effects. The observer re-syncs on exactly those mutations.
  useIsomorphicLayoutEffect(() => {
    const list = listRef.current;
    if (!list || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver((records) => {
      absorbCallerTabindexWrites(records);
      syncLineTabStops(list, tabStopKeyRef.current);
      observer.takeRecords();
    });
    observer.observe(list, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['tabindex'],
    });
    tabStopObserverRef.current = observer;
    return () => {
      observer.disconnect();
      tabStopObserverRef.current = null;
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const observer = tabStopObserverRef.current;
    if (observer) absorbCallerTabindexWrites(observer.takeRecords());
    syncLineTabStops(list, tabStopKey);
    observer?.takeRecords();

    // The focused line was removed (Discard draft, a filter, a refetch): the
    // browser drops focus to <body>. Put it on the list's Tab stop instead.
    const focusedLine = focusedLineRef.current;
    if (!focusedLine) return;
    const doc = list.ownerDocument;
    const active = doc.activeElement;
    if (active && active !== doc.body) {
      if (!list.contains(active)) focusedLineRef.current = null;
      return;
    }
    if (navKeys.includes(focusedLine)) return;
    focusedLineRef.current = null;
    const target = tabStopKey
      ? Array.from(list.querySelectorAll<HTMLElement>(`[${NAV_ATTR}]`)).find(
          (element) => element.getAttribute(NAV_ATTR) === tabStopKey,
        )
      : undefined;
    target?.focus();
  });

  function trackActiveLine(event: React.FocusEvent<HTMLDivElement>) {
    const line = (event.target as HTMLElement).closest(`[${LINE_ATTR}]`);
    if (!line || !listRef.current?.contains(line)) {
      focusedLineRef.current = null;
      return;
    }
    const key = line.getAttribute(LINE_ATTR);
    focusedLineRef.current = key;
    if (key && key !== activeNavKey) setActiveNavKey(key);
  }

  function forgetLeftLine(event: React.FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget as Node | null;
    if (next) {
      if (!listRef.current?.contains(next)) focusedLineRef.current = null;
      return;
    }
    // A null relatedTarget is either a real blur to <body> (a click on blank
    // space) or the focused row being removed. Decide once the DOM settles:
    // an element that is still connected was blurred, not removed, so its
    // line is forgotten and a later removal does not pull focus back.
    const left = event.target as HTMLElement;
    const line = focusedLineRef.current;
    setTimeout(() => {
      if (left.isConnected && focusedLineRef.current === line) {
        const active = left.ownerDocument.activeElement;
        if (!active || !listRef.current?.contains(active))
          focusedLineRef.current = null;
      }
    }, 0);
  }

  function navigateList(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const list = listRef.current;
    const target = event.target as HTMLElement;
    if (!list || ownsArrowKeys(target)) return;
    const line = target.closest(`[${LINE_ATTR}]`);
    if (!line || !list.contains(line)) return;
    const primary = linePrimary(line);
    if (!primary) return;
    let next: HTMLElement | undefined;
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      const primaries = Array.from(
        list.querySelectorAll<HTMLElement>(`[${NAV_ATTR}]`),
      );
      const index = primaries.indexOf(primary);
      next =
        event.key === 'Home'
          ? primaries[0]
          : event.key === 'End'
            ? primaries[primaries.length - 1]
            : primaries[index + (event.key === 'ArrowDown' ? 1 : -1)];
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const sequence = [primary, ...lineControls(line).filter(isReachable)];
      const index = sequence.findIndex(
        (element) => element === target || element.contains(target),
      );
      next = sequence[index + (event.key === 'ArrowRight' ? 1 : -1)];
    } else {
      return;
    }
    // At an edge there is nowhere to go; leave the key to the browser rather
    // than swallowing it.
    if (!next || next === target) return;
    event.preventDefault();
    next.focus();
  }

  const collapseButton = (
    <button
      ref={collapseButtonRef}
      type="button"
      className="split-pane__collapse"
      onClick={collapseListPane}
      aria-label="Hide list pane"
      title="Hide list pane"
    >
      <span aria-hidden="true">‹</span>
    </button>
  );
  // Framed, this is the page's primary action and renders as the one shared
  // Button; unframed it keeps the list-pane treatment it has always had. The
  // page-scoped button family it used to reach for has been retired.
  const addButton = onAdd ? (
    framed ? (
      <Button variant="primary" size="sm" onClick={activateAdd}>
        {addLabel}
      </Button>
    ) : (
      <button
        type="button"
        className="split-pane__add-btn"
        onClick={activateAdd}
      >
        {addLabel}
      </button>
    )
  ) : null;
  /**
   * The collection's primary action. Framed, it renders in the page header's
   * action cell — the same place Schedule's `+ Add Job` has always been —
   * through a portal, so `activateAdd`'s mobile return-focus capture
   * (archive#1259) is the same code on the same element wherever it lands.
   * Unframed it stays in the list footer, exactly as before.
   *
   * `sidebarActions` deliberately does NOT travel with it: those are list
   * chrome (Activity's delegated-work card), not page actions, and a card in
   * a header cell is how the audit's five primary-button treatments happened.
   *
   * The inline branch below is keyed on `framed`, not on whether a cell is
   * available: inside a frame the action is the page header's, and the two
   * moments when there is no cell to portal into — before the header's ref
   * has published one, and after this view's route has been left — are both
   * moments when putting it back in the list footer would be wrong. The first
   * showed as a visible relocation on mount; the second would leave a
   * departed page's button on screen.
   */
  const framedActions = framed && actionsSlot;
  const headerActionBlock =
    addButton || headerActions ? (
      <>
        {headerActions}
        {addButton}
      </>
    ) : null;
  const detailContents = (
    <>
      {!stacked && selectedId && onDeselect && (
        <button
          type="button"
          className="split-pane__region-back"
          onClick={() => {
            onDeselect();
            listRef.current?.focus();
          }}
        >
          ← Back to list
        </button>
      )}
      {showMobileDetailSheet && (
        <button
          type="button"
          ref={mobileBackButtonRef}
          className="split-pane__back"
          onClick={dismissMobileDetail}
        >
          ← Back to list
        </button>
      )}
      {/*
       * Everything rendered in the detail slot is at ITEM level: the list
       * pane's page-level heading above already owns the collection title
       * (archive#2931, docs/design/shell-skeletons.md §2.1). `DetailHeader`
       * reads this and renders one level down, so a view cannot stack a
       * second page-level title on the collection's by forgetting the rule.
       */}
      <DetailPaneContext.Provider value={DETAIL_PANE_CONTEXT}>
        {loading ? (
          <SplitPaneDetailSkeleton />
        ) : selectedId ? (
          children
        ) : emptyContent ? (
          emptyContent
        ) : items.length === 0 && !unselectedDetailOpen ? /*
         * archive#4463 (the double-empty rule): the list pane just
         * above already rendered its own "nothing here" — either `Empty`
         * (truly empty) or `FilteredEmpty` (search matched nothing). An
         * empty list has no item to select, so "Select an item" here is not
         * a second fact, it is the same fact restated — Review's queue
         * showed both side by side (SHELL audit). The detail
         * pane defers to the list's message instead of repeating it.
         * `emptyContent` is a caller's own surface (an install/add flow, a
         * create-first-run card) and is trusted as-is; `unselectedDetailOpen`
         * is an explicit request to show it regardless of the list.
         */
        null : (
          <div className="split-pane__detail-empty">
            <Empty
              variant="prominent"
              icon={<span className="split-pane__empty-icon">{emptyIcon}</span>}
              label={emptyTitle}
              description={emptyDescription}
            />
          </div>
        )}
      </DetailPaneContext.Provider>
    </>
  );
  // Before the client has an unmanaged root, keep the server/hydration output
  // inline. This bootstrap-only wrapper is never used again after the layout
  // effect establishes the stable portal target.
  const bootstrapDetail = (
    <div
      className={detailRootClassName(
        rightVisible,
        showMobileDetailSheet,
        'inline',
      )}
    >
      {detailContents}
    </div>
  );

  return (
    <div
      className={`split-pane${compact ? ' split-pane--compact' : ''}${heightResponsive ? ' split-pane--height-responsive' : ''}${paneState.collapsed && !stacked ? ' split-pane--collapsed' : ''}${showMobileDetailSheet ? ' split-pane--mobile-sheet-open' : ''}${foldListWidth !== null ? ' split-pane--fold-snapped' : ''}`}
      ref={paneRef}
      // Places its own panes on each side of a crease, so the route outlet's
      // single-column treatment leaves it the full width.
      data-fold-aware=""
      data-has-detail={selectedId || unselectedDetailOpen ? '' : undefined}
    >
      {!stacked && paneState.collapsed && (
        <button
          ref={reopenButtonRef}
          type="button"
          className="split-pane__reopen"
          onClick={expandListPane}
          aria-label="Show list pane"
          title="Show list pane"
        >
          <span aria-hidden="true">›</span>
        </button>
      )}
      <div
        className={`split-pane__left${leftVisible ? ' split-pane__left--visible' : ''}`}
        style={
          !stacked && !paneState.collapsed
            ? { width: foldListWidth ?? paneState.width }
            : undefined
        }
      >
        <div className="split-pane__header">
          {!framed && (
            <div className="split-pane__heading">
              <div>
                {breadcrumbSegments.length > 0 && (
                  <div className="split-pane__label">{breadcrumb}</div>
                )}
                <h2
                  className={`split-pane__title ${selectedId && onDeselect ? 'split-pane__title--clickable' : ''}`}
                  // Only a control when there is a selection to clear — the
                  // same condition the --clickable class already keys on.
                  {...activatable(
                    selectedId && onDeselect ? onDeselect : undefined,
                  )}
                >
                  {title}
                </h2>
                {subtitle && <p className="split-pane__subtitle">{subtitle}</p>}
              </div>
              {!stacked && collapseButton}
            </div>
          )}
          <div className="split-pane__filter-row">
            <input
              ref={searchInputRef}
              className="list-filter-input"
              type="text"
              placeholder={searchPlaceholder}
              value={searchValue}
              onChange={(e) => onSearch(e.target.value)}
            />
            {framed && !stacked && collapseButton}
          </div>
        </div>

        {/* Key and focus events are delegated from the rows and controls
            inside (the roving model above); the container itself is only a
            programmatic focus target and gains no role of its own. */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: delegated from focusable descendants. */}
        <div
          className={`split-pane__list${listClassName ? ` ${listClassName}` : ''}`}
          ref={listRef}
          tabIndex={-1}
          onFocus={trackActiveLine}
          onBlur={forgetLeftLine}
          onKeyDown={navigateList}
        >
          {typeof listIntro === 'function' ? listIntro(selectItem) : listIntro}
          {loading ? (
            <SplitPaneListSkeleton />
          ) : error && items.length === 0 ? (
            <ErrorState
              variant="compact"
              title={listErrorTitle ?? `Unable to load ${label}`}
              description={describeReadFailure(error)}
              action={
                onRetry ? (
                  <Button size="sm" onClick={onRetry}>
                    Retry
                  </Button>
                ) : undefined
              }
            />
          ) : items.length === 0 && emptySections.length > 0 ? (
            emptySections.map((section) => (
              <div
                key={`empty-section:${section}`}
                className="split-pane__section-header split-pane__section-header--empty"
              >
                {section}
              </div>
            ))
          ) : items.length === 0 ? (
            // a typed query over an ALREADY-empty
            // collection is not what emptied it — `collectionEmpty` says so
            // explicitly, so this never misattributes "nothing here" to the
            // search (and never offers a "Clear filter" that fixes nothing).
            !collectionEmpty && searchValue?.trim() ? (
              <FilteredEmpty
                query={searchValue}
                noun={listFilteredEmptyNoun}
                icon={
                  <span className="split-pane__list-empty-icon">
                    {emptyIcon || <DocumentGlyph />}
                  </span>
                }
                onClear={() => onSearch('')}
              />
            ) : (
              <Empty
                variant="compact"
                icon={
                  <span className="split-pane__list-empty-icon">
                    {emptyIcon || <DocumentGlyph />}
                  </span>
                }
                label={listEmptyTitle}
                description={listEmptyDescription}
              />
            )
          ) : (
            <>
              {items.flatMap((item, i) => {
                const group = item.group;
                const previousGroupId = items[i - 1]?.group?.id;
                const groupStarts = group && group.id !== previousGroupId;
                const groupExpanded = group ? isGroupExpanded(group) : true;
                const itemKey = `item:${item.id}`;
                const selected = selectedId === item.id;
                // The row's name is its name. Icons (initials, brand marks),
                // badges and the subtitle used to concatenate into it
                // ("RPSLOW refactor… Delegated task · Running · 1m ago");
                // badge and subtitle are its description instead. Both are
                // aria-hidden so the row's own text is its name alone (axe's
                // label-in-name check reads visible text); aria-describedby
                // still reads hidden targets, so the description is unchanged.
                const nameId = `${rowIdPrefix}-${i}-name`;
                const badgeId = `${rowIdPrefix}-${i}-badge`;
                const subtitleId = `${rowIdPrefix}-${i}-subtitle`;
                const describedBy =
                  [
                    item.badge ? badgeId : null,
                    item.subtitle ? subtitleId : null,
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined;
                const row = (
                  <button
                    key={`row:${item.id}`}
                    ref={(node) => {
                      if (node) itemButtonRefs.current.set(item.id, node);
                      else itemButtonRefs.current.delete(item.id);
                    }}
                    type="button"
                    className={`split-pane__item${selected ? ' split-pane__item--selected' : ''}`}
                    onClick={() => selectItem(item.id)}
                    tabIndex={itemKey === tabStopKey ? 0 : -1}
                    aria-current={selected ? 'true' : undefined}
                    aria-labelledby={nameId}
                    aria-describedby={describedBy}
                    data-split-pane-nav={itemKey}
                    data-split-pane-line={
                      item.trailing || item.swipeAction ? undefined : itemKey
                    }
                    {...(item.onDragStart
                      ? {
                          draggable: true,
                          onDragStart: item.onDragStart,
                          onDragEnd: item.onDragEnd,
                        }
                      : {})}
                  >
                    {item.icon && (
                      <div className="split-pane__item-icon">{item.icon}</div>
                    )}
                    <div className="split-pane__item-text">
                      {/* #1582 D10: the name and the badge are separate boxes.
                          Rendered as one `text-overflow: ellipsis` run they
                          shared a single truncation, so a status pill's length
                          decided where the NAME was cut — the Agents rail
                          printed "Station…" at its default width. The badge
                          gives way first (see the shrink rule in the CSS), so
                          the name keeps the row's remaining width. */}
                      <div className="split-pane__item-name">
                        <span
                          id={nameId}
                          className="split-pane__item-name-text"
                        >
                          {item.name}
                        </span>
                        {item.badge ? (
                          <span
                            id={badgeId}
                            className="split-pane__item-name-badge"
                            aria-hidden="true"
                          >
                            {item.badge}
                          </span>
                        ) : null}
                      </div>
                      {item.subtitle && (
                        <div
                          id={subtitleId}
                          className="split-pane__item-subtitle"
                          aria-hidden="true"
                        >
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                  </button>
                );
                const rowContent = item.trailing ? (
                  <div
                    key={`row-content:${item.id}`}
                    className="split-pane__item-row"
                    data-split-pane-line={
                      item.swipeAction ? undefined : itemKey
                    }
                  >
                    {row}
                    <div className="split-pane__item-trailing">
                      {item.trailing}
                    </div>
                  </div>
                ) : (
                  row
                );
                const actionableRow = item.swipeAction ? (
                  <SwipeableSplitPaneRow
                    key={item.id}
                    action={item.swipeAction}
                    itemKey={itemKey}
                  >
                    {rowContent}
                  </SwipeableSplitPaneRow>
                ) : (
                  rowContent
                );
                const entry = (
                  <React.Fragment key={item.id}>
                    {item.section !== undefined &&
                      item.section !== items[i - 1]?.section && (
                        <div className="split-pane__section-header">
                          {item.sectionLabel ?? item.section}
                        </div>
                      )}
                    {groupStarts && group && (
                      <div
                        className="split-pane__group-header"
                        data-split-pane-line={`group:${group.id}`}
                      >
                        <button
                          type="button"
                          className="split-pane__group-toggle"
                          aria-expanded={groupExpanded}
                          // APG disclosure: a constant name (the label, without
                          // the glyph) and aria-expanded carries the state.
                          aria-label={group.label}
                          tabIndex={`group:${group.id}` === tabStopKey ? 0 : -1}
                          data-split-pane-nav={`group:${group.id}`}
                          onClick={() => {
                            const toggle = (current: ReadonlySet<string>) => {
                              const next = new Set(current);
                              if (next.has(group.id)) next.delete(group.id);
                              else next.add(group.id);
                              return next;
                            };
                            if (group.collapsedByDefault)
                              setOpenedGroups(toggle);
                            else setCollapsedGroups(toggle);
                          }}
                        >
                          <span aria-hidden="true">
                            {groupExpanded ? '⌄' : '›'}
                          </span>
                          {group.label}
                        </button>
                        {group.renderSummary?.((memberId) =>
                          focusGroupMember(group.id, memberId),
                        )}
                      </div>
                    )}
                    {group
                      ? groupExpanded && (
                          <div className="split-pane__group-member">
                            {actionableRow}
                          </div>
                        )
                      : actionableRow}
                  </React.Fragment>
                );
                return item.section &&
                  item.section !== items[i + 1]?.section &&
                  item.sectionFooter
                  ? [
                      entry,
                      <React.Fragment
                        key={`section-footer:${item.sectionFooter.id}`}
                      >
                        {item.sectionFooter.content}
                      </React.Fragment>,
                    ]
                  : [entry];
              })}
              {emptySections
                .filter(
                  (section) => !items.some((item) => item.section === section),
                )
                .map((section) => (
                  <div
                    key={`empty-section:${section}`}
                    className="split-pane__section-header split-pane__section-header--empty"
                  >
                    {section}
                  </div>
                ))}
            </>
          )}
        </div>

        {(headerActionBlock && !framedActions) || sidebarActions ? (
          <div className="split-pane__add">
            {typeof sidebarActions === 'function'
              ? sidebarActions(selectItem)
              : sidebarActions}
            {!framed && headerActionBlock}
          </div>
        ) : null}
      </div>
      {framedActions && headerActionBlock
        ? createPortal(headerActionBlock, actionsSlot)
        : null}

      {!stacked && !paneState.collapsed && foldListWidth === null && (
        // The suggested <hr> is a decorative rule: not focusable, not
        // operable, and unable to carry aria-valuenow. This is a window
        // splitter — a real button that resizes with the arrow keys
        // (resizeWithKeyboard) and reports its position.
        // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot be a focusable, operable splitter.
        <button
          type="button"
          className="split-pane__divider"
          onPointerDown={startResize}
          onKeyDown={resizeWithKeyboard}
          aria-label="Resize list pane"
          aria-orientation="vertical"
          aria-valuemax={SPLIT_PANE_MAX_WIDTH}
          aria-valuemin={SPLIT_PANE_MIN_WIDTH}
          aria-valuenow={paneState.width}
          role="separator"
          title="Drag to resize"
        />
      )}

      <div className="split-pane__detail-inline-host" ref={detailInlineHostRef}>
        {detailPortalPlacement === 'bootstrap'
          ? bootstrapDetail
          : detailPortalRootRef.current
            ? createPortal(detailContents, detailPortalRootRef.current)
            : null}
      </div>
    </div>
  );
}

/** A supporting rail on desktop, or a focused detail sheet on a phone. */
export function SplitPaneCompanion({
  children,
  companion,
  sheet,
  inspection,
  className,
}: {
  children?: React.ReactNode;
  companion?: React.ReactNode;
  /**
   * The companion on a phone. `page` fills the screen instead of rising as a
   * sheet (a room's thread, #4795); Back still closes it.
   */
  sheet?: {
    label: string;
    onDismiss(): void;
    page?: boolean;
    historyMode?: React.ComponentProps<typeof Dialog>['historyMode'];
  };
  className?: string;
  /** A local supporting inspection slot; its content marks itself with data-companion-content. */
  inspection?: {
    containerFit: boolean;
    rootRef?: React.Ref<HTMLDivElement>;
    supportRef?: React.Ref<HTMLDivElement>;
  };
}) {
  const mobile = useIsMobile();
  if (inspection)
    return (
      <div
        ref={inspection.rootRef}
        className={`split-pane-companion split-pane-companion--inspection${inspection.containerFit ? ' split-pane-companion--container-fit' : ''}${className ? ` ${className}` : ''}`}
      >
        <div
          className="split-pane-companion__support"
          ref={inspection.supportRef}
        >
          {companion}
        </div>
        <div className="split-pane-companion__main">{children}</div>
      </div>
    );
  return (
    <div
      className={`split-pane-companion${sheet ? ' split-pane-companion--detail' : ''}`}
    >
      <div className="split-pane-companion__main">{children}</div>
      {companion &&
        (mobile ? (
          sheet ? (
            <Dialog
              title={sheet.label}
              closeLabel={`Close ${sheet.label.toLowerCase()}`}
              onClose={sheet.onDismiss}
              historyMode={sheet.historyMode}
              size="lg"
              panelClassName={`split-pane-companion__sheet${sheet.page ? ' split-pane-companion__page' : ''}`}
              overlayClassName={
                sheet.page ? 'split-pane-companion__page-overlay' : undefined
              }
            >
              {companion}
            </Dialog>
          ) : null
        ) : (
          <div className="split-pane-companion__aside">{companion}</div>
        ))}
    </div>
  );
}
