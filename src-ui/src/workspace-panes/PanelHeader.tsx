import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { ActionOverflowMenu } from '../components/ActionOverflowMenu';
import { ContextMenu, contextMenuAnchor } from '../components/ContextMenu';
import {
  CloseGlyph,
  ExpandGlyph,
  PlusGlyph,
  RestoreGlyph,
} from '../components/icons/Glyph';
import { RegionSurfaceGlyph } from '../components/icons/RegionSurfaceGlyph';
import { withShortcutHint } from '../contexts/KeyboardShortcutsContext';
import type { DockShellChrome } from '../hooks/useDockShellChrome';
import { useShortcutDisplay } from '../hooks/useKeyboardShortcut';
import { type RegionId, regionLabel } from '../regions/region-model';
import { nextTabIndex } from '../utils/tab-navigation';
import type { ClosedBarChoice } from './panel-words';
import { panelTabActions } from './panelTabActions';
import type { RegionChromeTab } from './RegionChromeBar';
import type { PanelTabMark } from './RegionChromeSlots';
import {
  workspacePaneHostPanelIdentity,
  workspacePaneHostTabIdentity,
} from './workspacePaneHostIdentity';
import './PanelHeader.css';

const MARK_WORDS: Record<PanelTabMark, string> = {
  running: 'Running',
  'needs-you': 'Needs you',
};

/** The open tab at its shortest, and any other tab as an icon (CSS below). */
const TAB_ROOM = 88;
const ICON_ROOM = 30;
/** What a tab needs beside its name: padding, icon, gap, and its close. */
const TAB_REST = 40;
const TAB_CLOSE = 24;
const TAB_MAX = 224;
const OPEN_TAB_MAX = 352;

/**
 * A panel's one row, the same for every tool: what is open, a way to add, and
 * at its end the open tab's menu and full size. A tool's own buttons stay in
 * the tool. Showing and hiding is the top bar's (`RegionToolbarControls`), so
 * a hidden panel's row is only its tabs, and pressing one shows it again.
 */
export function PanelHeader({
  barRef,
  chrome,
  groupId,
  tabs,
  selectedSurfaceId,
  marks,
  onSelect,
  onClose,
  onReorder,
  onMove,
  moveTargets,
  onAdd,
  addOpen,
  chatTitle,
  chatHasMenu,
  closedBar,
  startSlotRef,
  toolbarSlotRef,
  onDragPointerDown,
}: {
  barRef: Ref<HTMLDivElement>;
  chrome: DockShellChrome;
  groupId: string;
  tabs: readonly RegionChromeTab[];
  selectedSurfaceId: string | undefined;
  marks?: ReadonlyMap<string, PanelTabMark>;
  onSelect: (surfaceId: string) => void;
  onClose?: (surfaceId: string) => void;
  onReorder: (surfaceId: string, toIndex: number) => void;
  onMove?: (surfaceId: string, region: RegionId) => void;
  moveTargets: (surfaceId: string) => RegionId[];
  onAdd?: (trigger: HTMLButtonElement) => void;
  addOpen: boolean;
  /** The open chat's own title, for its tab while it is the selected one. */
  chatTitle?: string | null;
  /** Chat's own menu is in the row now; without it the tab's stands there. */
  chatHasMenu: boolean;
  closedBar?: ClosedBarChoice;
  /** Before the tabs: the way back to the open tab's list. */
  startSlotRef?: (element: HTMLElement | null) => void;
  toolbarSlotRef: (element: HTMLElement | null) => void;
  onDragPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
}) {
  const open = chrome.isDockOpen;
  const maximized = chrome.isDockMaximized;
  const placement = chrome.effectiveDockSlotPlacement;
  const panelName = `${regionLabel(placement)} panel`;
  const maximizeShortcut = useShortcutDisplay('dock.maximize');
  const chatShown = selectedSurfaceId === 'chat';
  const [menu, setMenu] = useState<{
    /** Its own actions; absent, the list of every tab. */
    tab?: RegionChromeTab;
    origin: HTMLElement;
    at: { x: number; y: number };
  } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  // When the tabs do not all fit, the row keeps the open one and offers the
  // whole list: half a tab, or one scrolled away, is out of a mouse's reach.
  const [crowded, setCrowded] = useState(false);
  // Every tab has its name while all names fit; then the others are icons.
  const [tight, setTight] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  const behindNeedsYou = tabs.some(
    ({ surfaceId }) =>
      surfaceId !== selectedSurfaceId && marks?.get(surfaceId) === 'needs-you',
  );
  const allTabs = `All ${tabs.length} tabs${behindNeedsYou ? `, ${MARK_WORDS['needs-you']}` : ''}`;
  const selectedTab = tabs.find((tab) => tab.surfaceId === selectedSurfaceId);
  // The tab that is closing takes focus down with it: the tab now shown gets
  // it. With no tab left, the empty panel's first tool does
  // (`RegionEmptyChooser`).
  const closeTab =
    onClose &&
    ((surfaceId: string) => {
      onClose(surfaceId);
      queueMicrotask(() => {
        if (document.activeElement !== document.body) return;
        strip.current
          ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
          ?.focus();
      });
    });
  const actionsFor = (tab: RegionChromeTab) =>
    panelTabActions({
      tab,
      tabs,
      moveTargets: moveTargets(tab.surfaceId),
      onMove,
      onClose: closeTab,
      closedBar,
    });
  const choose = (surfaceId: string) => {
    onSelect(surfaceId);
    if (!open) chrome.setRegionOpen(true);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new selection or tab set is what can push the selected tab out of view.
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    const reveal = () =>
      element
        .querySelector('[aria-selected="true"]')
        ?.closest('.panel-tab')
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    const row = element.closest<HTMLElement>('.panel-header');
    const space = row?.querySelector('.panel-header__space');
    const measure = () => {
      const room = element.clientWidth + (space?.clientWidth ?? 0);
      if (row?.clientWidth) {
        const named = [...element.querySelectorAll('.panel-tab')].reduce(
          (sum, tab) =>
            sum +
            Math.min(
              tab.hasAttribute('data-selected') ? OPEN_TAB_MAX : TAB_MAX,
              TAB_REST +
                (tab.querySelector('.panel-tab__name')?.scrollWidth ?? 0) +
                (tab.hasAttribute('data-selected') ? TAB_CLOSE : 0),
            ),
          0,
        );
        setTight(named > room);
        setCrowded(
          (was) =>
            TAB_ROOM + (tabs.length - 1) * ICON_ROOM >
            room +
              // The list's own button gives its place back.
              (was ? ICON_ROOM : 0),
        );
      }
      reveal();
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    // The open item's own buttons arrive after the tabs and take room from
    // both without the row changing size.
    for (const watched of [element, space])
      if (watched) observer.observe(watched);
    return () => observer.disconnect();
  }, [selectedSurfaceId, tabs]);

  // Beside the tabs the row answers for the open one. Native, because the row
  // itself is no control; everything here has a button or a key as well.
  useEffect(() => {
    const row = strip.current?.closest<HTMLElement>('.panel-header');
    if (!row || !selectedTab) return;
    const open = (event: MouseEvent) => {
      // A tab answers for itself, and a button has no menu of its own.
      if ((event.target as Element).closest('button')) return;
      event.preventDefault();
      setMenu({
        tab: selectedTab,
        origin: row,
        at: { x: event.clientX, y: event.clientY },
      });
    };
    row.addEventListener('contextmenu', open);
    return () => row.removeEventListener('contextmenu', open);
  }, [selectedTab]);

  const onTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
    surfaceId: string,
  ) => {
    if (event.altKey && /^Arrow(Left|Right)$/.test(event.key)) {
      event.preventDefault();
      const to = index + (event.key === 'ArrowRight' ? 1 : -1);
      if (to >= 0 && to < tabs.length) onReorder(surfaceId, to);
      return;
    }
    if (event.key === 'Delete' && closeTab) {
      event.preventDefault();
      closeTab(surfaceId);
      return;
    }
    const next = nextTabIndex(index, tabs.length, event.key);
    const target = next === null ? undefined : tabs[next];
    if (!target) return;
    event.preventDefault();
    choose(target.surfaceId);
    const focus = () =>
      strip.current
        ?.querySelectorAll<HTMLElement>('[role="tab"]')
        [next as number]?.focus();
    focus();
    // A crowded row draws it only once it is the open one.
    queueMicrotask(focus);
  };

  return (
    <div
      ref={barRef}
      className={`chat-dock__header region-chrome panel-header${maximized ? ' is-maximized' : ''}${chrome.isDragging ? ' is-dragging' : ''}`}
      data-placement={placement}
      data-crowded={(crowded && tabs.length > 1) || undefined}
      data-tight={tight || undefined}
      data-dock-drag-surface=""
      onPointerDown={onDragPointerDown}
      onClickCapture={chrome.onHeaderDragClickCapture}
    >
      <span className="panel-header__start" ref={startSlotRef} />
      {tabs.length === 0 && (
        <span className="panel-header__name">{panelName}</span>
      )}
      <div
        ref={strip}
        role="tablist"
        aria-label="Region panes"
        className="panel-header__tabs"
        hidden={tabs.length === 0}
      >
        {tabs.map((tab, index) => {
          const selected = tab.surfaceId === selectedSurfaceId;
          const mark = marks?.get(tab.surfaceId);
          const own = selected && tab.surfaceId === 'chat' ? chatTitle : null;
          return (
            <div
              key={tab.surfaceId}
              className="panel-tab"
              data-selected={selected || undefined}
            >
              <button
                type="button"
                role="tab"
                id={workspacePaneHostTabIdentity(groupId, tab.instanceId)}
                aria-selected={selected}
                aria-controls={
                  selected && open
                    ? workspacePaneHostPanelIdentity(groupId, tab.instanceId)
                    : undefined
                }
                tabIndex={selected ? 0 : -1}
                data-region-tab={tab.surfaceId}
                title={own ?? tab.tooltip ?? tab.title}
                aria-label={
                  selected && tab.surfaceId === 'chat' ? undefined : tab.title
                }
                className="panel-tab__main"
                onClick={() => choose(tab.surfaceId)}
                onKeyDown={(event) => onTabKeyDown(event, index, tab.surfaceId)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({
                    tab,
                    origin: event.currentTarget,
                    at: contextMenuAnchor(event.currentTarget, null),
                  });
                }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                  setDragging(tab.surfaceId);
                }}
                onPointerMove={(event) => {
                  if (!dragging) return;
                  const over = document
                    .elementFromPoint(event.clientX, event.clientY)
                    ?.closest<HTMLElement>('[data-region-tab]')
                    ?.dataset.regionTab;
                  const to = tabs.findIndex((item) => item.surfaceId === over);
                  if (to >= 0 && over !== dragging) onReorder(dragging, to);
                }}
                onPointerUp={() => setDragging(null)}
                onLostPointerCapture={() => setDragging(null)}
              >
                <RegionSurfaceGlyph icon={tab.icon} />
                {mark && (
                  <span
                    className="panel-tab__mark"
                    data-mark={mark}
                    role="img"
                    aria-label={MARK_WORDS[mark]}
                    title={MARK_WORDS[mark]}
                  />
                )}
                <span className="panel-tab__name">
                  {own ? (
                    // The chat's title, as its own header marks it.
                    <span className="chat-workspace-header__title">
                      <span>{own}</span>
                    </span>
                  ) : (
                    tab.title
                  )}
                </span>
              </button>
              {closeTab && open && (
                <button
                  type="button"
                  className="panel-tab__close"
                  aria-label={`Close ${tab.title}`}
                  // Another tab's is for the pointer. From the keyboard, Delete
                  // and the menu close that tab, without a stop for each.
                  tabIndex={selected ? undefined : -1}
                  onClick={() => closeTab(tab.surfaceId)}
                >
                  <CloseGlyph />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {crowded && tabs.length > 1 && (
        <button
          type="button"
          className="panel-header__button panel-header__all"
          aria-label={allTabs}
          title={allTabs}
          aria-haspopup="menu"
          onClick={(event) =>
            setMenu({
              origin: event.currentTarget,
              at: contextMenuAnchor(event.currentTarget, null),
            })
          }
        >
          <span data-mark={behindNeedsYou ? 'needs-you' : undefined}>
            {tabs.length}
          </span>
        </button>
      )}
      {onAdd && open && tabs.length > 0 && (
        <button
          type="button"
          className="panel-header__button panel-header__add"
          aria-label={`Add to ${panelName.toLowerCase()}`}
          title={`Add to ${panelName.toLowerCase()}`}
          aria-haspopup="menu"
          aria-expanded={addOpen}
          onClick={(event) => onAdd(event.currentTarget)}
        >
          <PlusGlyph />
        </button>
      )}
      <span className="panel-header__space" />
      <span className="panel-header__item" ref={toolbarSlotRef} />
      {selectedTab && !(chatShown && chatHasMenu) && open && (
        <ActionOverflowMenu
          label={`More for ${selectedTab.title}`}
          actions={actionsFor(selectedTab)}
          triggerClassName="panel-header__button panel-header__more"
        />
      )}
      {chrome.canMaximize && open && tabs.length > 0 && (
        <button
          type="button"
          className="panel-header__button"
          aria-label={maximized ? 'Restore size' : 'Maximize'}
          title={withShortcutHint(
            maximized ? 'Restore size' : 'Maximize',
            'dock.maximize',
            () => (chrome.ownsMaximizeShortcut ? maximizeShortcut : ''),
          )}
          onClick={chrome.toggleDockMaximize}
        >
          {maximized ? <RestoreGlyph /> : <ExpandGlyph />}
        </button>
      )}
      {menu && (
        <ContextMenu
          at={menu.at}
          origin={menu.origin}
          label={menu.tab ? `Actions for ${menu.tab.title}` : 'All tabs'}
          actions={
            menu.tab
              ? actionsFor(menu.tab)
              : tabs.map((tab) => ({
                  key: tab.surfaceId,
                  label: tab.title,
                  onSelect: () => choose(tab.surfaceId),
                }))
          }
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
