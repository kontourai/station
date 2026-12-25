import {
  type KeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useChatWorkspacePreview } from '../app-shell/chat-workspace-preview';
import type { OverflowAction } from '../components/ActionOverflowMenu';
import { AnchoredMenu } from '../components/AnchoredMenu';
import { DockPlacementControl } from '../components/chat-dock/DockPlacementControl';
import { CloseGlyph } from '../components/icons/Glyph';
import { LazyBoundary } from '../components/LazyBoundary';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../contexts/DeviceSettingsContext';
import { withShortcutHint } from '../contexts/KeyboardShortcutsContext';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import type { DockShellChrome } from '../hooks/useDockShellChrome';
import { useShortcutDisplay } from '../hooks/useKeyboardShortcut';
import {
  type DockRegionId,
  type RegionId,
  regionLabel,
  surfaceMayOccupy,
} from '../regions/region-model';
import type { DockMode } from '../types';
import { nextTabIndex } from '../utils/tab-navigation';
import {
  type ClosedBarChoice,
  closedBarAction,
  moveToPanelLabel,
} from './panel-words';
import {
  type PanelHeaderSlot,
  type PanelTabMark,
  type RegionChromeSlots,
  RegionChromeSlotsContext,
} from './RegionChromeSlots';
import {
  workspacePaneHostPanelIdentity,
  workspacePaneHostTabIdentity,
} from './workspacePaneHostIdentity';

/** One tab of a region's strip: a surface the region holds, as a pane. */
export interface RegionChromeTab {
  surfaceId: string;
  /** The pane's instance id — what the `dock` host's panel is identified by. */
  instanceId: string;
  /** The surface's registered title. */
  title: string;
  /** The tab's tooltip, where the pane supplies one. */
  tooltip?: string;
  /** `RegisteredSurface.icon`, for the panel header's tab. */
  icon?: string;
}

// Loaded with the first panel that draws it: a phone and a window without Chat
// workspace never do.
const loadPanelHeader = () =>
  import('./PanelHeader').then((module) => ({ default: module.PanelHeader }));

/**
 * Whether this region is drawn with the panel header (`PanelHeader`): a mouse
 * on a window with more than one panel. A phone, a touch tablet and a pane
 * open over Chat keep the bar they have.
 */
export function useOwnsPanelHeader(
  chrome: DockShellChrome,
  overChat: boolean,
): boolean {
  const coarse = useCoarsePointer();
  return (
    useChatWorkspacePreview().enabled &&
    !coarse &&
    !chrome.isMobile &&
    !overChat &&
    chrome.availableDockSlotPlacements.length > 1
  );
}

/** The bottom panel's choice; the others leave no bar when they close. */
function useClosedBarChoice(
  chrome: DockShellChrome,
): ClosedBarChoice | undefined {
  const { closedPanelBar } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  if (chrome.effectiveDockSlotPlacement !== 'bottom') return undefined;
  return {
    shown: closedPanelBar,
    onChange: (shown) => {
      setDeviceSetting('closedPanelBar', shown);
      if (!shown)
        void import('../components/header/PanelBarNotice').then(
          (module) => module.announcePanelBarHidden(),
          () => undefined,
        );
    },
  };
}

/**
 * What a click on the bar's non-interactive surface must NOT reach through:
 * a real control, or the actions cluster, whose non-control text (a session
 * count, an unread badge) sits beside controls and reads as part of them.
 */
/** The gap between a tab and the move menu it opens, above or below. */
const GAP = 4;

/**
 * A side region narrower than its 400px default (CSS px) compacts its bar
 * (#4401): the full bar's spacing, the hover-only placement grab and the
 * agent avatar leave too little for the chat title, down to the 280px
 * minimum (`MIN_DOCK_WIDTH`), where it vanished under the ×.
 */
const COMPACT_SIDE_BAR_WIDTH = 400;

const TOGGLE_EXEMPT =
  'a, button, [role="button"], [role="link"], [role="tab"], input, select, textarea, [data-dock-toggle-shield]';

/**
 * Whether a click on the bar began on a control the bar's own toggle must
 * leave alone. Read from the event's dispatch path, not `target.closest`: a
 * control's own handler can re-render it before the click bubbles here, and
 * when that swaps the pressed glyph (Maximize becomes Restore size) the
 * target is detached and `closest` finds no button. The bar then took the
 * press as its own and collapsed the dock the control had just maximized.
 */
function startedOnToggleExemptControl(event: Event): boolean {
  return event
    .composedPath()
    .some((node) => node instanceof Element && node.matches(TOGGLE_EXEMPT));
}

function RegionAddGlyph() {
  return (
    <svg
      aria-hidden="true"
      className="chat-dock__extent-svg"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function RegionExtentGlyph({ expanded }: { expanded: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className="chat-dock__extent-svg"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      {expanded ? (
        <path d="M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6" />
      ) : (
        <path d="M3 9h6V3m12 6h-6V3M3 15h6v6m12-6h-6v6" />
      )}
    </svg>
  );
}

/** A pane leaving its box: the bar's Move button (#2160), one stroke family. */
function RegionMoveGlyph() {
  return (
    <svg
      aria-hidden="true"
      className="chat-dock__extent-svg"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path d="M14 4h6v6M20 4l-8 8M16 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h5" />
    </svg>
  );
}

/**
 * A pane's placement (#2143): a `menu` of the regions this pane may move to,
 * opened from the tab's context menu (right-click, or Shift+F10 / the Menu
 * key on a focused tab) and — for the SELECTED pane — from the bar's Move
 * button (#2160), which is the only route a LONE pane has, since a region
 * holding one pane renders no strip and so has no tab to press. One pane
 * moves — `placeSurface` into the chosen
 * region, which joins that region's panes and leaves this one (#2046 2a) —
 * where the bar's ⋮⋮ grab moves the whole region. `main` is offered to a
 * pane that declares it (Activity), and takes the primary area the way
 * `placeSurface` documents (the displaced surface is unplaced).
 *
 * This is where #1552 D2's placement picker went: a surface's placement is a
 * property of its tab, not of the app toolbar, so it is chosen on the tab.
 * The row set is the model's own `surfaceMayOccupy` over the regions this
 * device can use, so no row offers a move `placeSurface` would refuse.
 */
function RegionTabMoveMenu({
  tab,
  regions,
  anchor,
  onMove,
  onClose,
}: {
  tab: RegionChromeTab;
  regions: readonly RegionId[];
  /** `x`/`y`: where the menu opens (the trigger's left, bottom + gap); `top`: its top, for the flip. */
  anchor: { x: number; y: number; top: number };
  onMove: (region: RegionId) => void;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  // Anchored under its trigger (a tab, or the bar's Move button), then kept
  // inside the viewport. Sideways it is pulled back to the edge; vertically it
  // FLIPS ABOVE the trigger when there is no room below, never slides up over
  // it — a panel that is pulled up over its own trigger is the #2112 shape
  // the backdrop family forbids (a press on the trigger must reach the
  // backdrop). Measured after mount, the way the grab's own menu measures
  // before it picks a direction. `anchor.y` is the trigger's bottom edge;
  // `anchor.top` its top edge, for the flip.
  const [position, setPosition] = useState({ x: anchor.x, y: anchor.y });
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const box = menu.getBoundingClientRect();
    const left = Math.max(0, Math.min(anchor.x, window.innerWidth - box.width));
    const below = anchor.y;
    const top =
      below + box.height <= window.innerHeight
        ? below
        : Math.max(0, anchor.top - GAP - box.height);
    setPosition((current) =>
      current.x === left && current.y === top ? current : { x: left, y: top },
    );
  }, [anchor]);
  return (
    <AnchoredMenu
      panelRef={menuRef}
      className="menu-surface dock-placement-menu region-tabs__move-menu"
      label={`Move ${tab.title}`}
      style={{ left: position.x, top: position.y }}
      backdropLabel={`Close move menu for ${tab.title}`}
      backdropClassName="chat-dock__more-backdrop"
      onClose={onClose}
    >
      {regions.map((region) => (
        <button
          key={region}
          type="button"
          role="menuitem"
          className="menu-row"
          onClick={(event) => {
            event.stopPropagation();
            onClose();
            onMove(region);
          }}
        >
          <span className="menu-row__glyph" aria-hidden="true" />
          Move to {regionLabel(region)}
        </button>
      ))}
    </AnchoredMenu>
  );
}

/**
 * The one open move menu, and which trigger opened it (#2160). The state lives
 * in `RegionChromeBar` rather than in the strip so the strip's tabs and the
 * bar's Move button share ONE menu instance. The button reports
 * `aria-expanded` only when `from` is the bar AND the menu's pane is the pane
 * the button names — the selection can move while the menu is open, and the
 * button then names a different pane. Because the instance is shared, a
 * second trigger UPDATES the open menu's props rather than remounting it
 * (no `key`): the roving focus and the return-focus target stay with the
 * first open. That transition is not reachable by pointer (the backdrop
 * takes the press) and is pinned as state ownership, not as a gesture.
 */
interface RegionMoveState {
  tab: RegionChromeTab;
  anchor: { x: number; y: number; top: number };
  from: 'tab' | 'bar';
}

/**
 * The regions a pane may be moved to (#2143): every region this device can
 * use plus `main`, minus the one this shell RENDERS in on this device
 * (`effectiveDockSlotPlacement`: the region's own id where the device offers
 * it, else the device's fallback edge — on a coarse-wide device a `left`
 * shell renders at `bottom` and that is the edge excluded), filtered by the
 * model's own `surfaceMayOccupy` so no row offers a refused placement. ONE
 * derivation feeds every trigger — the strip's tabs, the bar's Move button
 * (#2160) and the region rows a pane folds into its own menu — so a lone
 * pane, whose region renders no strip, still reaches every region it
 * declares, `main` included.
 */
function regionMoveTargets(
  chrome: DockShellChrome,
  surfaceId: string,
): RegionId[] {
  const here: DockRegionId = chrome.effectiveDockSlotPlacement;
  return [
    ...(chrome.availableDockSlotPlacements as readonly DockMode[]),
    'main',
  ]
    .filter((region): region is RegionId => region !== here)
    .filter((region) => surfaceMayOccupy(surfaceId, region));
}

/** The maximize control's name, one wording for the button and the row. */
function regionMaximizeTip(isDockMaximized: boolean, region: string): string {
  return isDockMaximized
    ? `Restore the ${region} region's size`
    : `Expand the ${region} region to the workspace`;
}

function maximizeLabel(isDockMaximized: boolean): string {
  return isDockMaximized
    ? 'Restore dock region size'
    : 'Expand dock region to workspace';
}

/**
 * The region's commands as overflow rows, for a pane that folds them into
 * its own menu (`RegionMenu`). The same gates as the bar's buttons: move and
 * add only on a fine pointer, move only where the shown pane has somewhere
 * to go, and maximize where the shell offers it.
 */
function useRegionMenuActions({
  chrome,
  tabs,
  selectedSurfaceId,
  onMoveTab,
  onAddPane,
  previewChat,
  panel,
}: {
  chrome: DockShellChrome;
  tabs: readonly RegionChromeTab[];
  selectedSurfaceId: string | undefined;
  onMoveTab?: (surfaceId: string, region: RegionId) => void;
  onAddPane?: (trigger: HTMLButtonElement) => void;
  previewChat: boolean;
  /** The region has the panel header, whose tabs say where they go in full. */
  panel: boolean;
}): OverflowAction[] {
  const closedBar = useClosedBarChoice(chrome);
  const shortcut = useShortcutDisplay('dock.maximize');
  const selectedTab = tabs.find((tab) => tab.surfaceId === selectedSurfaceId);
  const targets =
    selectedTab && onMoveTab && !chrome.isMobile
      ? regionMoveTargets(chrome, selectedTab.surfaceId)
      : [];
  const rows: OverflowAction[] = [
    ...targets.map((region) => ({
      key: `region-move-${region}`,
      label: panel
        ? moveToPanelLabel(region)
        : `Move to ${regionLabel(region)}`,
      onSelect: () => {
        if (selectedTab && onMoveTab) onMoveTab(selectedTab.surfaceId, region);
      },
    })),
    ...(onAddPane && !chrome.isMobile
      ? [
          {
            key: 'region-add-pane',
            label: 'Add pane…',
            onSelect: (trigger: HTMLElement) =>
              onAddPane(trigger as HTMLButtonElement),
          },
        ]
      : []),
  ];
  if (panel && closedBar) rows.push(closedBarAction(closedBar));
  if (chrome.canMaximize && !previewChat) {
    rows.push({
      key: 'region-maximize',
      label: chrome.isDockMaximized ? 'Restore size' : 'Maximize',
      ...(chrome.ownsMaximizeShortcut && shortcut ? { shortcut } : {}),
      onSelect: chrome.toggleDockMaximize,
    });
  }
  return rows.map((row, index) =>
    index === 0 ? { ...row, separatorBefore: true } : row,
  );
}

/**
 * Publishes the bar's slots and the region's commands to the panes below
 * (`RegionChromeSlots`). Rendered by the region host inside the shell's
 * chrome render prop, which is where the chrome the commands read exists.
 */
export function RegionChromeSlotsProvider({
  slots,
  chrome,
  tabs,
  selectedSurfaceId,
  onMoveTab,
  onAddPane,
  absorb,
  panel: panelSlot,
  overChat = false,
  children,
}: {
  slots: Pick<RegionChromeSlots, 'start' | 'leading' | 'trailing'>;
  /** What the pane tells the panel header, where the region has one. */
  panel?: PanelHeaderSlot;
  overChat?: boolean;
  chrome: DockShellChrome;
  tabs: readonly RegionChromeTab[];
  selectedSurfaceId: string | undefined;
  onMoveTab?: (surfaceId: string, region: RegionId) => void;
  onAddPane?: (trigger: HTMLButtonElement) => void;
  absorb: () => () => void;
  children: ReactNode;
}) {
  const panel = useOwnsPanelHeader(chrome, overChat) ? panelSlot : undefined;
  const actions = useRegionMenuActions({
    chrome,
    tabs,
    selectedSurfaceId,
    onMoveTab,
    onAddPane,
    previewChat:
      useChatWorkspacePreview().enabled &&
      !chrome.isMobile &&
      selectedSurfaceId === 'chat',
    panel: panel !== undefined,
  });
  // Rows are rebuilt each render; the context changes only when what they
  // say does, so a pane reading it does not re-render on every drag frame.
  const signature = actions
    .map((row) => `${row.key}:${row.label}:${row.shortcut ?? ''}`)
    .join('|');
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `signature` is the change key for `actions`
  const value = useMemo<RegionChromeSlots>(
    () => ({
      start: slots.start,
      leading: slots.leading,
      trailing: slots.trailing,
      regionMenu: {
        actions: actionsRef.current.map((row) => ({
          ...row,
          // Read through the ref so a row always acts on the current chrome.
          onSelect: (trigger: HTMLElement) =>
            actionsRef.current
              .find((current) => current.key === row.key)
              ?.onSelect(trigger),
        })),
        absorb,
      },
      ...(panel ? { panel } : {}),
    }),
    [slots.start, slots.leading, slots.trailing, absorb, panel, signature],
  );
  return (
    <RegionChromeSlotsContext.Provider value={value}>
      {children}
    </RegionChromeSlotsContext.Provider>
  );
}

/** The anchor a trigger's box gives the menu: under it, its top kept for the flip. */
function moveAnchorFrom(rect: DOMRect): RegionMoveState['anchor'] {
  return { x: rect.left, y: rect.bottom + GAP, top: rect.top };
}

/**
 * The region's tab strip (#2046 2b): one tab per pane the region holds, in
 * `RegionState.panes` order, the selected one pressed. Driven by the REGION
 * MODEL, not the pane host's controller — a tab click is the model's
 * `selectPane` (the host then follows the arrangement, the way it already
 * followed a chord), close is `removePane`, and a reorder writes `panes`
 * — so the arrangement stays the one authority for what a region holds and
 * which pane shows, and the host's persisted document carries nothing the
 * arrangement does not.
 *
 * Keyboard: the arrow keys, Home and End move the selection (the same
 * contract as every other tablist in the app, `nextTabIndex`); Alt+Left /
 * Alt+Right move the focused tab one place. Pointer: a press selects, and a
 * drag over another tab reorders as it passes — the same pointer-capture
 * shape as the placement grab's drag (`DockPlacementControl`).
 *
 * Close renders only with two or more tabs: the last pane of a region is the
 * region, and the region has its own visibility control beside this strip.
 * No "+" here: the region's "+" (#2047) sits in the bar's actions cluster,
 * beside maximize, because a ONE-pane region — which renders no strip —
 * must be able to add a pane too.
 */
function RegionTabStrip({
  groupId,
  tabs,
  selectedSurfaceId,
  onSelect,
  onClose,
  onReorder,
  canMove,
  onOpenMove,
}: {
  groupId: string;
  tabs: readonly RegionChromeTab[];
  selectedSurfaceId: string | undefined;
  onSelect: (surfaceId: string) => void;
  onClose: ((surfaceId: string) => void) | undefined;
  onReorder: (surfaceId: string, toIndex: number) => void;
  /** Whether this pane has anywhere to go — false leaves the browser's own menu alone. */
  canMove: (surfaceId: string) => boolean;
  /** Opens the bar's one move menu for this tab; the menu itself is the bar's. */
  onOpenMove: (tab: RegionChromeTab, anchor: RegionMoveState['anchor']) => void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  // The strip scrolls when the bar is too narrow for every tab; it keeps the
  // selected tab in view, so the name of the pane on screen is never the one
  // cut off behind the bar's buttons ("Agen").
  const stripRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip || selectedSurfaceId === undefined || tabs.length === 0) return;
    const reveal = () => {
      const item = Array.from(
        strip.querySelectorAll<HTMLElement>('[data-region-tab]'),
      )
        .find((tab) => tab.dataset.regionTab === selectedSurfaceId)
        ?.closest('.region-tabs__item');
      if (!item) return;
      const bounds = strip.getBoundingClientRect();
      const box = item.getBoundingClientRect();
      // A tab wider than the strip (its name plus its close button, with
      // wide font metrics) shows from its start, so its name is the part in
      // view; otherwise the whole tab comes into view.
      if (box.width > bounds.width || box.left < bounds.left)
        strip.scrollLeft -= bounds.left - box.left;
      else if (box.right > bounds.right)
        strip.scrollLeft += box.right - bounds.right;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [selectedSurfaceId, tabs]);
  const tabAt = (x: number, y: number): number => {
    const element = document.elementFromPoint(x, y);
    const target =
      element?.closest<HTMLElement>('[data-region-tab]')?.dataset.regionTab;
    return target === undefined
      ? -1
      : tabs.findIndex((tab) => tab.surfaceId === target);
  };
  const onKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
    surfaceId: string,
  ) => {
    if (
      event.altKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    ) {
      // Keep Back and Forward from taking over at either end of the strip.
      event.preventDefault();
      const toIndex = index + (event.key === 'ArrowRight' ? 1 : -1);
      if (toIndex < 0 || toIndex >= tabs.length) return;
      onReorder(surfaceId, toIndex);
      return;
    }
    const next = nextTabIndex(index, tabs.length, event.key);
    if (next === null) return;
    event.preventDefault();
    const target = tabs[next];
    if (!target) return;
    onSelect(target.surfaceId);
    event.currentTarget
      .closest('[role="tablist"]')
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      [next]?.focus();
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragging === null) return;
    const from = tabs.findIndex((tab) => tab.surfaceId === dragging);
    const to = tabAt(event.clientX, event.clientY);
    if (from === -1 || to === -1 || to === from) return;
    onReorder(dragging, to);
  };
  const endDrag = () => setDragging(null);
  return (
    <div
      ref={stripRef}
      role="tablist"
      aria-label="Region panes"
      className="region-tabs"
      data-dock-toggle-shield=""
    >
      {tabs.map((tab, index) => {
        const isSelected = tab.surfaceId === selectedSurfaceId;
        return (
          <div className="region-tabs__item" key={tab.surfaceId}>
            <button
              type="button"
              role="tab"
              id={workspacePaneHostTabIdentity(groupId, tab.instanceId)}
              aria-selected={isSelected}
              // Only the selected pane is mounted (the dock host renders
              // one tabpanel), so only its tab names a panel that exists.
              aria-controls={
                isSelected
                  ? workspacePaneHostPanelIdentity(groupId, tab.instanceId)
                  : undefined
              }
              tabIndex={isSelected ? 0 : -1}
              data-region-tab={tab.surfaceId}
              title={tab.tooltip}
              className="region-tabs__tab"
              onClick={() => onSelect(tab.surfaceId)}
              onKeyDown={(event) => onKeyDown(event, index, tab.surfaceId)}
              // The tab's own menu (#2143), opened by `contextmenu` — a
              // right-click, or the keyboard's context-menu gesture. Anchored
              // BELOW THE TAB, never at the pointer: a panel at the pointer
              // sits over the tab that opened it, which is the #2112 shape
              // the backdrop family forbids (a press on the trigger must reach
              // the backdrop), and the keyboard has no pointer anyway.
              onContextMenu={(event) => {
                if (!canMove(tab.surfaceId)) return;
                event.preventDefault();
                onOpenMove(
                  tab,
                  moveAnchorFrom(event.currentTarget.getBoundingClientRect()),
                );
              }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture?.(event.pointerId);
                setDragging(tab.surfaceId);
              }}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onLostPointerCapture={endDrag}
            >
              {tab.title}
            </button>
            {onClose ? (
              <button
                type="button"
                className="region-tabs__close"
                aria-label={`Close ${tab.title}`}
                onClick={(event) => {
                  // The button under focus is about to unmount; keep focus
                  // in the bar. With two tabs the strip itself goes, so the
                  // bar's first control is the stable target; with more,
                  // the tab the model selects next (the neighbour).
                  const bar =
                    event.currentTarget.closest<HTMLElement>('.region-chrome');
                  onClose(tab.surfaceId);
                  queueMicrotask(() => {
                    if (document.activeElement !== document.body) return;
                    const target =
                      bar?.querySelector<HTMLElement>(
                        '[role="tab"][aria-selected="true"]',
                      ) ?? bar?.querySelector<HTMLElement>('button');
                    target?.focus();
                  });
                }}
              >
                <CloseGlyph />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * A dock region's chrome bar (#2046 2b): the one `.chat-dock__header` of a
 * region's shell, rendered by `RegionPaneHost` above the region's panes.
 * It carries what belongs to the REGION — the placement grab (moves every
 * pane, `commitDockPlacement`), the tab strip, the maximize control and the
 * visibility chevron, all read from and written through the shell's
 * `DockShellChrome` — and two slots the SELECTED pane's own toolbar renders
 * into (`RegionChromeSlots`; Chat's identity, context and More menu), so a
 * dock still has one bar. The bar's own surface collapses and expands the
 * region on click, as `ChatDockHeader`'s did before it (#1064: a convenience
 * mouse surface; the chevron is the keyboard path), and DRAGS the region's
 * height on its bare surface — the chrome's one header gesture
 * (`onHeaderDragPointerDown`, the pair `ChatDockMobileHeader` wears), so
 * every dock header resizes the way chat's does, chat-desktop's included.
 * Controls are not part of the gesture: tabs reorder, the grab moves the
 * region, and each keeps its own pointer capture.
 *
 * Collapsed (D1): the bar alone, at the `--chat-dock-header-height` the
 * collapsed shell is sized to; the strip hides with the body, and the
 * selected pane's toolbar keeps its collapsed-state affordances ("Start a
 * chat", #800). A coarse device (D2/6): no strip — the region's panes are
 * rows of the toolbar's `⋯` menu and of Chat's own overflow sheet — and,
 * while the selected pane is Chat, no bar at all: `ChatDockMobileHeader` is
 * Chat's bar there, with the drag surface and the dock toggle of its own.
 *
 * The "+" (#2047 D4, #2154): `onAddPane` opens the region's chooser — the
 * same rows an empty region shows in its body, as a menu anchored to the
 * button, so the trigger is passed for the anchor and the button claims the
 * popup (`aria-haspopup="menu"`, `aria-expanded` from `addPaneOpen`). Fine
 * pointer only (D2: the app gains no dock control on phones), and absent
 * only when the host has no region model to place with; since #2154 it is
 * offered without a project (the rows that need one list disabled with the
 * reason) and for an empty region. It renders for a one-pane region too,
 * the case the acceptance starts from.
 *
 * The Move button (#2160): opens the selected pane's move menu — the same
 * `RegionTabMoveMenu` a tab's context menu opens — so a lone pane, which
 * renders no strip, can reach any region it declares, Main included. Fine
 * pointer only and absent without `onMoveTab` or with nowhere to go. Like
 * the "+", it renders on a COLLAPSED bar too: a collapsed region is still
 * the region, and moving its pane is a bar action, not a body one.
 */
export function RegionChromeBar({
  chrome,
  groupId,
  tabs,
  selectedSurfaceId,
  onSelectTab,
  onCloseTab: onCloseLastTab,
  onReorderTab,
  onMoveTab,
  onAddPane,
  addPaneOpen = false,
  startSlotRef,
  leadingSlotRef,
  trailingSlotRef,
  onBackToChat,
  regionActionsAbsorbed = false,
  backLabel = 'Chat',
  chatTitle,
  chatHasMenu = false,
  marks,
}: {
  chrome: DockShellChrome;
  groupId: string;
  tabs: readonly RegionChromeTab[];
  selectedSurfaceId: string | undefined;
  onSelectTab: (surfaceId: string) => void;
  /** Absent without a region model, where no tab can close. */
  onCloseTab: ((surfaceId: string) => void) | undefined;
  onReorderTab: (surfaceId: string, toIndex: number) => void;
  /** A tab's move to another region (#2143); absent for the model-less mount. */
  onMoveTab?: (surfaceId: string, region: RegionId) => void;
  /** Opens the region's chooser under the "+"; absent for the model-less mount. */
  onAddPane?: (trigger: HTMLButtonElement) => void;
  /** Whether the chooser the "+" opens is open — the button's `aria-expanded`. */
  addPaneOpen?: boolean;
  startSlotRef?: (element: HTMLElement | null) => void;
  leadingSlotRef: (element: HTMLElement | null) => void;
  trailingSlotRef: (element: HTMLElement | null) => void;
  /**
   * Present while a pane is open OVER Chat in this region (the phone layer,
   * `RegionModelContext.phoneLayer`): the visible way back, because the iOS
   * app has no swipe-back and Android's Back is not discoverable. It does
   * what the device's Back does (`closePhoneLayer`).
   */
  onBackToChat?: () => void;
  /**
   * The shown pane folds the region's commands into its own menu
   * (`RegionMenu`): the bar then renders no Move, "+" or maximize button.
   */
  regionActionsAbsorbed?: boolean;
  /**
   * Null shows only “Back” when its destination differs from Up.
   */
  backLabel?: string | null;
  chatTitle?: string | null;
  chatHasMenu?: boolean;
  marks?: ReadonlyMap<string, PanelTabMark>;
}) {
  const panel = useOwnsPanelHeader(chrome, onBackToChat !== undefined);
  const closedBar = useClosedBarChoice(chrome);
  const onCloseTab = tabs.length > 1 ? onCloseLastTab : undefined;
  const barRef = useRef<HTMLDivElement | null>(null);
  // The panel header arrives after this bar has mounted, so its element is
  // state: the listener below has to see it come.
  const [panelBar, setPanelBar] = useState<HTMLDivElement | null>(null);
  const panelBarRef = useCallback((element: HTMLDivElement | null) => {
    barRef.current = element;
    setPanelBar(element);
  }, []);
  // ONE open move menu for the whole bar, whichever trigger opened it (#2160).
  const [moving, setMoving] = useState<RegionMoveState | null>(null);
  // The menu acts on ONE pane, and that pane can leave the region while the
  // menu is open — its tab closed by ⌘D or a chord, a route or an agent
  // unplacing it; the backdrop absorbs pointer presses but only Escape is
  // intercepted on the keyboard. Before #2160 the menu lived in the strip and
  // unmounted with it; at bar level it would outlive the pane and re-place
  // one that is no longer here. Derived from the same `tabs` the strip
  // renders, so the menu cannot outlive the state that justified it.
  const movingIsStale =
    moving !== null &&
    !tabs.some((tab) => tab.surfaceId === moving.tab.surfaceId);
  useEffect(() => {
    if (movingIsStale) setMoving(null);
  }, [movingIsStale]);
  const isDockOpen = chrome.isDockOpen;
  const isDockMaximized = chrome.isDockMaximized;
  const toggleShortcut = useShortcutDisplay(chrome.surfaceShortcutId);
  const registeredMaximizeShortcut = useShortcutDisplay('dock.maximize');
  const maximizeShortcut = chrome.ownsMaximizeShortcut
    ? registeredMaximizeShortcut
    : '';
  const visibilityLabel = `${isDockOpen ? 'Hide' : 'Show'} ${chrome.surfaceTitle}`;
  const side =
    chrome.effectiveDockSlotPlacement === 'bottom'
      ? null
      : chrome.effectiveDockSlotPlacement;
  const applyDockSnap = chrome.applyDockSnap;
  const toggleDockMaximize = chrome.toggleDockMaximize;
  const mobileChat = chrome.isMobile && selectedSurfaceId === 'chat';
  const previewChat =
    useChatWorkspacePreview().enabled &&
    !chrome.isMobile &&
    selectedSurfaceId === 'chat';
  const previewOwnsActions = previewChat && regionActionsAbsorbed;
  const addLabel = `Add pane to ${regionLabel(chrome.effectiveDockSlotPlacement)}`;
  const moveTargets = (surfaceId: string): RegionId[] =>
    regionMoveTargets(chrome, surfaceId);
  const canMove = (surfaceId: string): boolean =>
    Boolean(onMoveTab) && moveTargets(surfaceId).length > 0;
  const selectedTab = tabs.find((tab) => tab.surfaceId === selectedSurfaceId);
  // The bar's Move button acts on the pane the region SHOWS, so it is offered
  // only where that pane has somewhere to go, and — like the "+" — only on a
  // fine pointer (D2: the app gains no dock control on phones).
  const barMoveTab =
    !regionActionsAbsorbed &&
    selectedTab &&
    !chrome.isMobile &&
    canMove(selectedTab.surfaceId)
      ? selectedTab
      : undefined;
  const barMoveLabel = barMoveTab ? `Move ${barMoveTab.title}` : '';

  // The bar's bare surface is a dock drag surface, the same chrome gesture
  // `ChatDockMobileHeader` puts on its whole bar. Presses that land on a
  // control stay the control's: the tabs reorder, the ⋮⋮ grab moves the
  // region, and each owns its pointer capture, so the gesture is offered
  // only where no other gesture lives — the exact targets the click toggle
  // below already exempts. The DOM-containment bail keeps content a pane
  // portals OUT of the bar (its sheets and menus are React descendants of
  // this bar, so a React handler still sees their presses) from having the
  // gesture captured out from under it — the #1638 shape, bailed before the
  // capture rather than compensated after.
  const onDragPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!barRef.current?.contains(event.target as Node)) return;
    if (event.target instanceof Element && event.target.closest(TOGGLE_EXEMPT))
      return;
    chrome.onHeaderDragPointerDown(event);
  };

  // A NATIVE listener rather than `onClick`: the pane toolbar is portalled
  // into this bar, and a React handler on the bar never sees a click that
  // starts inside a portal (React bubbles along its own tree). The DOM
  // bubbles along the bar's, which is the surface the user sees. Interactive
  // descendants and the actions cluster are exempt, the same rule the
  // `ChatDockHeader` handler applied (#1064). A DRAG that began on this
  // surface releases as a click retargeted at the bar; the chrome's click
  // capture swallows exactly that one, so dragging never toggles.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `panelBar` is the arrival of the element `barRef` holds.
  useEffect(() => {
    const bar = barRef.current;
    if (!bar || mobileChat) return;
    // Pane menus stop bubbling at their portal trigger. Reveal the chat in
    // capture so mouse and keyboard activation still reach that control.
    const revealForChatAction = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('.chat-dock__pane-toolbar button') &&
        (!previewChat ||
          Boolean(
            event.target.closest(
              '[data-reveal-chat], .chat-workspace-header__more',
            ),
          ))
      ) {
        applyDockSnap('half');
      }
    };
    const onClick = (event: MouseEvent) => {
      if (startedOnToggleExemptControl(event)) return;
      applyDockSnap(isDockOpen ? 'collapsed' : 'half');
    };
    if (!isDockOpen && selectedSurfaceId === 'chat')
      bar.addEventListener('click', revealForChatAction, true);
    bar.addEventListener('click', onClick);
    return () => {
      bar.removeEventListener('click', revealForChatAction, true);
      bar.removeEventListener('click', onClick);
    };
  }, [
    applyDockSnap,
    isDockOpen,
    mobileChat,
    panelBar,
    previewChat,
    selectedSurfaceId,
  ]);

  if (mobileChat) return null;

  // While a pane is open over Chat (the phone layer), "‹ Chat" is the way
  // back to Chat; a Chat tab beside it would be a second control for the same
  // move under the same name. The strip keeps every other pane.
  const stripTabs = onBackToChat
    ? tabs.filter((tab) => tab.surfaceId !== 'chat')
    : tabs;
  const showStrip =
    stripTabs.length > 1 &&
    !chrome.isMobile &&
    (isDockOpen || chrome.isCollapsedDragPreview);
  // #4401: an open side region near its minimum width cannot fit the bar's
  // full spacing beside the pane's identity and the region's buttons; the
  // bar tightens instead of letting the title vanish under the ×.
  const isCompact =
    side !== null &&
    isDockOpen &&
    !isDockMaximized &&
    chrome.dockWidth < COMPACT_SIDE_BAR_WIDTH;

  if (panel)
    return (
      <LazyBoundary
        load={loadPanelHeader}
        shareAcrossMounts
        componentProps={{
          barRef: panelBarRef,
          chrome,
          groupId,
          tabs,
          selectedSurfaceId,
          marks,
          onSelect: onSelectTab,
          // Its last tab can close: the empty panel offers every tool.
          onClose: onCloseLastTab,
          onReorder: onReorderTab,
          onMove: onMoveTab,
          moveTargets,
          onAdd: onAddPane,
          addOpen: addPaneOpen,
          chatTitle,
          chatHasMenu,
          closedBar,
          startSlotRef,
          toolbarSlotRef: leadingSlotRef,
          onDragPointerDown,
        }}
        // The row's own height, so nothing below it moves when it arrives.
        pending={
          <div
            className="region-chrome panel-header-pending"
            style={{ blockSize: 48 }}
          />
        }
      />
    );

  return (
    <div
      ref={barRef}
      className={`chat-dock__header region-chrome ${isDockMaximized ? 'is-maximized' : ''} ${chrome.isDragging ? 'is-dragging' : ''}${isCompact ? ' is-compact' : ''}`}
      onPointerDown={onDragPointerDown}
      onClickCapture={chrome.onHeaderDragClickCapture}
      data-dock-drag-surface=""
      data-preview-chat={previewChat || undefined}
    >
      <div className="chat-dock__title">
        <span className="chat-dock__pane-toolbar" ref={startSlotRef} />
        {onBackToChat ? (
          <button
            type="button"
            className="region-chrome__back"
            onClick={onBackToChat}
            aria-label={backLabel ? `Back to ${backLabel}` : 'Back'}
          >
            <span aria-hidden="true" className="region-chrome__back-glyph">
              ‹
            </span>
            <span className="region-chrome__back-label">
              {backLabel ?? 'Back'}
            </span>
          </button>
        ) : null}
        <DockPlacementControl
          availablePlacements={chrome.availableDockSlotPlacements}
          effectivePlacement={chrome.effectiveDockSlotPlacement}
          onPlacementChange={chrome.commitDockPlacement}
        />
        {showStrip ? (
          <RegionTabStrip
            groupId={groupId}
            tabs={stripTabs}
            selectedSurfaceId={selectedSurfaceId}
            onSelect={onSelectTab}
            onClose={onCloseTab}
            // The strip counts positions among the tabs it shows; the region
            // orders all of them, Chat included.
            onReorder={(surfaceId, toIndex) => {
              const target = stripTabs[toIndex]?.surfaceId;
              const index = tabs.findIndex((tab) => tab.surfaceId === target);
              if (index >= 0) onReorderTab(surfaceId, index);
            }}
            canMove={canMove}
            onOpenMove={(tab, anchor) =>
              setMoving({ tab, anchor, from: 'tab' })
            }
          />
        ) : null}
        <span className="chat-dock__pane-toolbar" ref={leadingSlotRef} />
        <span className="chat-dock__title-spacer" />
      </div>
      <div className="chat-dock__header-actions" data-dock-toggle-shield="">
        <span className="chat-dock__pane-toolbar" ref={trailingSlotRef} />
        {barMoveTab ? (
          <button
            type="button"
            className="chat-dock__icon-btn"
            aria-haspopup="menu"
            aria-expanded={
              moving?.from === 'bar' &&
              moving.tab.surfaceId === barMoveTab.surfaceId
            }
            onClick={(event) =>
              setMoving({
                tab: barMoveTab,
                anchor: moveAnchorFrom(
                  event.currentTarget.getBoundingClientRect(),
                ),
                from: 'bar',
              })
            }
            title={barMoveLabel}
            aria-label={barMoveLabel}
          >
            <RegionMoveGlyph />
          </button>
        ) : null}
        {onAddPane && !chrome.isMobile && !regionActionsAbsorbed ? (
          <button
            type="button"
            className="chat-dock__icon-btn"
            onClick={(event) => onAddPane(event.currentTarget)}
            title={addLabel}
            aria-label={addLabel}
            aria-haspopup="menu"
            aria-expanded={addPaneOpen}
          >
            <RegionAddGlyph />
          </button>
        ) : null}
        {chrome.canMaximize && !regionActionsAbsorbed ? (
          <button
            type="button"
            className="chat-dock__maximize-btn"
            onClick={() => toggleDockMaximize()}
            // The side and bottom bars both carry this button; the tip
            // names which region it sizes.
            title={withShortcutHint(
              regionMaximizeTip(
                isDockMaximized,
                regionLabel(chrome.effectiveDockSlotPlacement),
              ),
              'dock.maximize',
              () => maximizeShortcut,
            )}
            aria-label={maximizeLabel(isDockMaximized)}
          >
            <RegionExtentGlyph expanded={isDockMaximized} />
          </button>
        ) : null}
        {!previewOwnsActions && (
          <button
            type="button"
            className="chat-dock__icon-btn"
            // `chrome.setRegionOpen`, not a snap expression written here:
            // since #2155 the toolbar's toggle for this region presses the SAME
            // derivation, so "hidden from the toolbar" and "hidden from the
            // chevron" cannot mean two different things. It reopens to the
            // shell's own snap (`chrome.dockSnap`): Chat's region seeds it from
            // the persisted `station.chatDock.snap` (archive#795, a Full-height
            // collapse reopens Full) and every other region keeps its own in
            // memory, so "Show Activity" can never maximize Activity because
            // Chat's key says `full` (#1385).
            onClick={() => chrome.setRegionOpen(!isDockOpen)}
            title={withShortcutHint(
              visibilityLabel,
              chrome.surfaceShortcutId,
              () => toggleShortcut,
            )}
            aria-label={visibilityLabel}
          >
            <svg
              aria-hidden="true"
              className={`chat-dock__chevron-svg ${side ? `is-${side}-${isDockOpen ? 'open' : 'closed'}` : isDockOpen ? 'is-open' : 'is-closed'}`}
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M19 9l-7 7-7-7"
              />
            </svg>
          </button>
        )}
      </div>
      {moving && !movingIsStale && onMoveTab ? (
        <RegionTabMoveMenu
          tab={moving.tab}
          regions={moveTargets(moving.tab.surfaceId)}
          anchor={moving.anchor}
          onMove={(region) => onMoveTab(moving.tab.surfaceId, region)}
          onClose={() => setMoving(null)}
        />
      ) : null}
    </div>
  );
}
