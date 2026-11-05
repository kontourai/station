import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/Button';
import { IconButton } from '../components/IconButton';
import { ArrowLeftGlyph } from '../components/icons/Glyph';
import { useMenuFocus } from '../hooks/useMenuFocus';
import './PaneOverflowMenu.css';

/**
 * The `⋯` menu the Browser and Device panes keep their secondary actions in.
 * Rows are grouped under `heading` items; a row may carry a hint at its
 * right end (a shortcut, or a current value), and a `list` row opens its
 * choices in place, with a row to go back.
 *
 * Portalled and fixed to the trigger's rect so a toolbar that clips cannot
 * clip the menu; it opens below the trigger, or above it when there is no
 * room, and is bounded to the viewport above the chat dock.
 */

export interface PaneMenuRadio {
  id: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export type PaneMenuItem =
  | {
      kind: 'action';
      id: string;
      label: string;
      glyph?: ReactNode;
      /** Right-aligned hint: a shortcut ("⇧⌘S") or a value ("2 new"). */
      hint?: string;
      /** A shortcut hint's keys for `aria-keyshortcuts`, e.g. "Meta+Shift+S"; a hint without them is part of the row's name. */
      hintKeys?: string;
      disabled?: boolean;
      onSelect: () => void;
    }
  | {
      kind: 'list';
      id: string;
      label: string;
      glyph?: ReactNode;
      /** The current choice, shown at the row's right end. */
      hint?: string;
      disabled?: boolean;
      choices: PaneMenuRadio[];
    }
  | { kind: 'heading'; id: string; label: string }
  | {
      kind: 'danger';
      id: string;
      label: string;
      glyph?: ReactNode;
      disabled?: boolean;
      onSelect: () => void;
    };

type MenuRow = Exclude<PaneMenuItem, { kind: 'heading' }>;

/** Rows split at each heading; rows before the first heading form a group with no label. */
function groupsOf(items: PaneMenuItem[]) {
  const groups: { id: string; label: string; rows: MenuRow[] }[] = [];
  for (const item of items) {
    if (item.kind === 'heading')
      groups.push({ id: item.id, label: item.label, rows: [] });
    else {
      if (groups.length === 0) groups.push({ id: 'top', label: '', rows: [] });
      groups.at(-1)!.rows.push(item);
    }
  }
  return groups.filter((group) => group.rows.length > 0);
}

const GAP_PX = 4;
const FIRST_ENABLED_ROW = '[role^="menuitem"]:not(:disabled)';
const EDGE_PX = 8;

function Row({
  glyph,
  label,
  hint,
}: {
  glyph?: ReactNode;
  label: string;
  hint?: string;
}) {
  return (
    <>
      <span className="menu-row__glyph" aria-hidden="true">
        {glyph}
      </span>
      <span className="pane-menu__label">{label}</span>
      {hint ? (
        <span className="pane-menu__hint" aria-hidden="true">
          {hint}
        </span>
      ) : null}
    </>
  );
}

export function PaneOverflowMenu({
  label,
  items,
  children,
  triggerLabel,
  triggerRef: givenTriggerRef,
  triggerProps,
}: {
  /** The trigger's accessible name and tooltip, e.g. "More browser actions". */
  label: string;
  items: PaneMenuItem[];
  /** The trigger's glyph. */
  children: ReactNode;
  /** A visible action label, such as Capture, instead of an icon-only trigger. */
  triggerLabel?: string;
  /** The trigger, for a host that returns focus to it. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
  /** Extra trigger attributes, e.g. a toolbar's roving `tabIndex`. */
  triggerProps?: { tabIndex?: number };
}) {
  const [open, setOpen] = useState(false);
  /** A `list` row's id while its choices are shown in place. */
  const [listId, setListId] = useState<string | null>(null);
  const [style, setStyle] = useState<CSSProperties>({
    position: 'fixed',
    visibility: 'hidden',
  });
  const ownTriggerRef = useRef<HTMLButtonElement>(null);
  const triggerRef = givenTriggerRef ?? ownTriggerRef;
  const close = () => {
    setOpen(false);
    setListId(null);
  };
  const menuRef = useMenuFocus<HTMLDivElement>(open, close);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const shut = () => {
      setOpen(false);
      setListId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      shut();
    };
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', shut);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', shut);
    };
  }, [open]);

  // Entering or leaving a sub-list moves focus to its first row.
  // biome-ignore lint/correctness/useExhaustiveDependencies: listId is the change key.
  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>(FIRST_ENABLED_ROW)?.focus();
  }, [listId]);

  // Placed from the trigger's own rect once the menu has a size.
  // biome-ignore lint/correctness/useExhaustiveDependencies: listId changes the menu's height.
  useLayoutEffect(() => {
    if (!open) {
      setStyle({ position: 'fixed', visibility: 'hidden' });
      return;
    }
    const trigger = triggerRef.current?.getBoundingClientRect();
    const menuElement = menuRef.current;
    const menu = menuElement?.getBoundingClientRect();
    if (!trigger || !menuElement || !menu) return;
    // The chat dock overlays the bottom of the viewport, so for a pane
    // outside it the menu's floor is the dock's top edge: on a landscape
    // phone the last rows otherwise sit under it. A pane shown inside the
    // dock (the phone sheet, the right region) is already above that edge.
    const rootStyle = getComputedStyle(document.documentElement);
    const inset = (name: string) =>
      Number.parseFloat(rootStyle.getPropertyValue(name)) || 0;
    const insideDock = triggerRef.current?.closest('.chat-dock') != null;
    const viewportHeight =
      window.innerHeight -
      (insideDock ? 0 : inset('--dock-slot-size')) -
      inset('--visual-viewport-bottom-inset');
    const viewportTop = Math.max(
      EDGE_PX,
      document.querySelector('.app-toolbar')?.getBoundingClientRect().bottom ??
        0,
      document.querySelector('.banner-host')?.getBoundingClientRect().bottom ??
        0,
    );
    const below = viewportHeight - trigger.bottom - GAP_PX - EDGE_PX;
    const above = trigger.top - GAP_PX - viewportTop;
    const openUp = menu.height > below && above > below;
    const menuStyle = getComputedStyle(menuElement);
    const chromeHeight =
      (Number.parseFloat(menuStyle.paddingTop) || 0) +
      (Number.parseFloat(menuStyle.paddingBottom) || 0) +
      (Number.parseFloat(menuStyle.borderTopWidth) || 0) +
      (Number.parseFloat(menuStyle.borderBottomWidth) || 0);
    const maxHeight = Math.max(
      0,
      Math.min(
        viewportHeight - EDGE_PX - viewportTop,
        Math.max(above, below) < chromeHeight + 44
          ? viewportHeight - EDGE_PX - viewportTop
          : openUp
            ? above
            : below,
      ),
    );
    const height = Math.max(chromeHeight, Math.min(menu.height, maxHeight));
    setStyle({
      position: 'fixed',
      right: Math.max(
        EDGE_PX,
        Math.min(
          window.innerWidth - trigger.right,
          window.innerWidth - menu.width - EDGE_PX,
        ),
      ),
      top: Math.max(
        viewportTop,
        Math.min(
          openUp ? trigger.top - GAP_PX - height : trigger.bottom + GAP_PX,
          viewportHeight - EDGE_PX - height,
        ),
      ),
      maxHeight,
      maxWidth: `calc(100vw - ${EDGE_PX * 2}px)`,
    });
  }, [open, listId, menuRef, triggerRef]);

  useEffect(() => {
    if (!open || style.visibility === 'hidden') return;
    menuRef.current
      ?.querySelector<HTMLElement>(FIRST_ENABLED_ROW)
      ?.focus({ preventScroll: true });
  }, [open, style.visibility, menuRef]);

  const list = items.find(
    (item): item is Extract<PaneMenuItem, { kind: 'list' }> =>
      item.kind === 'list' && item.id === listId,
  );
  /**
   * Swap between the root list and a sub-list. Focus moves to the menu
   * itself first: the row that had it is about to unmount, and focus leaving
   * the menu is what closes it (`useMenuFocus`).
   */
  const showList = (id: string | null) => {
    menuRef.current?.focus();
    setListId(id);
  };
  const choose = (run: () => void) => {
    close();
    run();
  };
  const buttonProps = {
    ref: triggerRef,
    'aria-label': label,
    title: label,
    'aria-haspopup': 'menu' as const,
    'aria-expanded': open,
    tabIndex: triggerProps?.tabIndex,
    'aria-controls': open ? menuId : undefined,
    onClick: () => (open ? close() : setOpen(true)),
  };

  return (
    <>
      {triggerLabel ? (
        <Button
          {...buttonProps}
          className="pane-menu__trigger"
          size="sm"
          variant="ghost"
        >
          {children}
          {triggerLabel}
        </Button>
      ) : (
        <IconButton {...buttonProps}>{children}</IconButton>
      )}
      {open
        ? createPortal(
            <>
              {/* A pointer convenience, not a tab stop (see ToolbarMenuSurface). */}
              <button
                type="button"
                tabIndex={-1}
                className="pane-menu__backdrop"
                aria-label="Close menu"
                onPointerDown={(event) => event.preventDefault()}
                onPointerUp={close}
                onClick={close}
              />
              <div
                ref={menuRef}
                id={menuId}
                role="menu"
                aria-label={list ? list.label : label}
                tabIndex={-1}
                className="menu-surface pane-menu"
                style={style}
              >
                {list ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      aria-label={`Back from ${list.label}`}
                      className="menu-row pane-menu__row"
                      onClick={() => showList(null)}
                    >
                      <Row glyph={<ArrowLeftGlyph />} label={list.label} />
                    </button>
                    {list.choices.map((choice) => (
                      <button
                        key={choice.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={choice.checked}
                        disabled={choice.disabled}
                        className="menu-row pane-menu__row"
                        onClick={() => choose(choice.onSelect)}
                      >
                        <Row
                          glyph={choice.checked ? '✓' : undefined}
                          label={choice.label}
                        />
                      </button>
                    ))}
                  </>
                ) : (
                  groupsOf(items).map((group) => (
                    // biome-ignore lint/a11y/useSemanticElements: a fieldset is not a valid child of role="menu"; ARIA menus group with role="group".
                    <div
                      key={group.id}
                      role="group"
                      aria-label={group.label || undefined}
                      className="pane-menu__group"
                    >
                      {group.label ? (
                        <div className="pane-menu__heading" aria-hidden="true">
                          {group.label}
                        </div>
                      ) : null}
                      {group.rows.map((item) =>
                        item.kind === 'list' ? (
                          <button
                            key={item.id}
                            type="button"
                            role="menuitem"
                            aria-haspopup="menu"
                            aria-label={
                              item.hint
                                ? `${item.label}: ${item.hint}`
                                : item.label
                            }
                            disabled={item.disabled}
                            className="menu-row pane-menu__row"
                            onClick={() => showList(item.id)}
                          >
                            <Row
                              glyph={item.glyph}
                              label={item.label}
                              hint={item.hint}
                            />
                          </button>
                        ) : (
                          <button
                            key={item.id}
                            type="button"
                            role="menuitem"
                            aria-label={
                              item.kind === 'action' &&
                              item.hint &&
                              !item.hintKeys
                                ? `${item.label}: ${item.hint}`
                                : item.label
                            }
                            aria-keyshortcuts={
                              item.kind === 'action' ? item.hintKeys : undefined
                            }
                            disabled={item.disabled}
                            className={`menu-row pane-menu__row${item.kind === 'danger' ? ' pane-menu__row--danger' : ''}`}
                            onClick={() => choose(item.onSelect)}
                          >
                            <Row
                              glyph={item.glyph}
                              label={item.label}
                              hint={
                                item.kind === 'action' ? item.hint : undefined
                              }
                            />
                          </button>
                        ),
                      )}
                    </div>
                  ))
                )}
              </div>
            </>,
            document.body,
          )
        : null}
    </>
  );
}
