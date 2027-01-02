import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AnchoredMenu } from '../components/AnchoredMenu';
import { CloseGlyph } from '../components/icons/Glyph';
import { type RegionId, regionLabel } from '../regions/region-model';
import { nextTabIndex } from '../utils/tab-navigation';
import type { RegionChromeTab } from './RegionChromeBar';
import {
  workspacePaneHostPanelIdentity,
  workspacePaneHostTabIdentity,
} from './workspacePaneHostIdentity';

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
export function RegionTabMoveMenu({
  tab,
  regions,
  anchor,
  onMove,
  onClose,
}: {
  tab: RegionChromeTab;
  regions: readonly RegionId[];
  /** `x`/`y`: where the menu opens (the trigger's left, bottom + gap); `top`: over the trigger, gap included, for the flip. */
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
  // `anchor.top` its top edge, for the flip; both with the gap.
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
        : Math.max(0, anchor.top - box.height);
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
export function RegionTabStrip({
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
  onOpenMove: (tab: RegionChromeTab, trigger: Element) => void;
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
      aria-label="Tabs of this panel"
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
                onOpenMove(tab, event.currentTarget);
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
