import { useCallback, useEffect, useRef, useState } from 'react';
import { customizeItemForView } from '../../app-shell/destination-registry';
import { resolveViewFromPath } from '../../app-shell/routing';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import { useCustomizeGroups } from '../../views/customize/useCustomizeGroups';
import { useCustomizePins } from '../../views/customize/useCustomizePins';
import { QuietRow } from './QuietRow';
import './ProjectSidebarBoards.css';
import './PinnedRows.css';

interface PinnedRowsProps {
  collapsed: boolean;
  isMobile: boolean;
  navigate: (path: string) => void;
  activePath: string;
  onAfterNavigate?: () => void;
}

/** The last button above `container`, for focus when no pinned row is left. */
function buttonBefore(container: HTMLElement): HTMLElement | null {
  const body = container.closest('.sidebar__body');
  let found: HTMLElement | null = null;
  for (const button of body?.querySelectorAll<HTMLElement>('button') ?? []) {
    if (
      button.compareDocumentPosition(container) &
      Node.DOCUMENT_POSITION_FOLLOWING
    )
      found = button;
  }
  return found;
}

/**
 * The Customize items a person pinned (`navigation-09`), under the places and
 * above Projects. Each row is its item's own link with its own attention dot.
 * A row's `⋯` (or a right-click, or the keyboard's context-menu gesture) offers
 * Unpin from sidebar, Move up and Move down, so a pin is placed, moved and
 * removed without a mouse. It shows with the quiet sidebar and without it:
 * a Pin that did nothing on the sidebar a person actually has would be a
 * button that lies.
 */
export default function PinnedRows({
  collapsed,
  isMobile,
  navigate,
  activePath,
  onAfterNavigate,
}: PinnedRowsProps) {
  const { pinned, unpin, move } = useCustomizePins();
  const items = new Map(
    useCustomizeGroups().flatMap((group) =>
      group.items.map((item) => [item.id, item] as const),
    ),
  );
  const currentItem = customizeItemForView(resolveViewFromPath(activePath));
  const [openId, setOpenId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const openTriggerRef = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => setOpenId(null), []);
  const menuRef = useMenuFocus<HTMLDivElement>(openId !== null, close);

  // A press anywhere else closes the menu. `useMenuFocus` covers leaving by
  // keyboard and by a press on another focusable; a press on plain furniture
  // moves focus nowhere in some engines. The open row's own `⋯` is left to
  // toggle, or its press would close the menu and the click reopen it.
  useEffect(() => {
    if (openId === null) return;
    const onPointerDown = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (openTriggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpenId(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () =>
      document.removeEventListener('pointerdown', onPointerDown, true);
  }, [openId, menuRef]);

  // The rail draws no menu, so collapsing it closes one that was open.
  useEffect(() => {
    if (collapsed) setOpenId(null);
  }, [collapsed]);

  const unpinRow = (id: string, label: string, index: number) => {
    const container = containerRef.current;
    const neighbour = pinned[index + 1] ?? pinned[index - 1];
    const next =
      (neighbour &&
        container?.querySelector<HTMLElement>(
          `[data-pinned-id="${neighbour.id}"] .sidebar__project-btn`,
        )) ||
      (container ? buttonBefore(container) : null);
    setOpenId(null);
    unpin(id);
    setAnnouncement(`${label} unpinned`);
    // The row leaves the page, so focus goes to the row beside it, or to the
    // last control above the list. After the commit, so the menu's own focus
    // return has already run.
    requestAnimationFrame(() => next?.focus());
  };

  const moveRow = (
    id: string,
    label: string,
    index: number,
    direction: 'up' | 'down',
  ) => {
    setOpenId(null);
    move(id, direction);
    setAnnouncement(
      `${label} moved to position ${index + (direction === 'up' ? 0 : 2)} of ${pinned.length}`,
    );
  };

  return (
    <div className="sidebar__pinned" ref={containerRef}>
      {pinned.map((entry, index) => {
        const item = items.get(entry.id);
        const open = openId === entry.id;
        const needsAttention = item?.needsAttention ?? false;
        return (
          <div
            className="sidebar__board-row"
            data-pinned-id={entry.id}
            key={entry.id}
          >
            <div className="sidebar__board-row-main">
              <QuietRow
                label={entry.label}
                // The dot's meaning joins the name: a dot alone says nothing
                // to assistive technology.
                accessibleLabel={
                  needsAttention
                    ? `${entry.label}, needs attention`
                    : entry.label
                }
                icon={item?.icon ?? null}
                current={currentItem === entry.id}
                collapsed={collapsed}
                trailing={
                  needsAttention ? (
                    <span className="sidebar__pinned-dot" aria-hidden="true" />
                  ) : null
                }
                onSelect={() => {
                  navigate(entry.route);
                  if (isMobile) onAfterNavigate?.();
                }}
                onContextMenu={(event) => {
                  // The rail draws no menu to open.
                  if (collapsed) return;
                  event.preventDefault();
                  // Focus the row first, so Escape returns to the control the
                  // gesture was aimed at on every engine.
                  event.currentTarget.focus();
                  setOpenId(entry.id);
                }}
              />
              {!collapsed && (
                <button
                  type="button"
                  ref={open ? openTriggerRef : undefined}
                  className="sidebar__board-menu-trigger"
                  aria-label={`${entry.label} actions`}
                  aria-haspopup="menu"
                  aria-expanded={open}
                  onClick={() => setOpenId(open ? null : entry.id)}
                >
                  <span aria-hidden="true">⋯</span>
                </button>
              )}
            </div>
            {open && (
              <div
                ref={menuRef}
                className="menu-surface sidebar__board-menu"
                role="menu"
                aria-label={`${entry.label} actions`}
                tabIndex={-1}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return;
                  event.preventDefault();
                  // Closing the menu is not also a request to close whatever
                  // is behind it.
                  event.stopPropagation();
                  close();
                }}
              >
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  onClick={() => unpinRow(entry.id, entry.label, index)}
                >
                  Unpin from sidebar
                </button>
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  disabled={index === 0}
                  onClick={() => moveRow(entry.id, entry.label, index, 'up')}
                >
                  Move up
                </button>
                <button
                  type="button"
                  className="menu-row"
                  role="menuitem"
                  disabled={index === pinned.length - 1}
                  onClick={() => moveRow(entry.id, entry.label, index, 'down')}
                >
                  Move down
                </button>
              </div>
            )}
          </div>
        );
      })}
      {/* A move or an unpin changes the list with no other sign a screen
          reader can report. */}
      <span
        role="status"
        aria-live="polite"
        className="sidebar__reorder-status"
      >
        {announcement}
      </span>
    </div>
  );
}
