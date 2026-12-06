import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { MoreGlyph } from '../icons/Glyph';
import './RowMenu.css';

export interface RowMenuItem {
  id: string;
  label: string;
  /** `trigger` is the menu's ⋯ button, focused again as the menu closes. */
  onSelect: (trigger: HTMLButtonElement) => void;
  disabled?: boolean;
  /**
   * The item cannot run now, for the reason in the menu's `note`. Unlike
   * `disabled` it stays focusable (`aria-disabled`), so the reason can be
   * reached from the keyboard; pressing it does nothing and leaves the menu
   * open.
   */
  unavailable?: boolean;
  /** A destructive item, drawn in the danger colour. */
  danger?: boolean;
  /** Items sharing a group render under that group's heading. */
  group?: string;
  /** A secondary line under the label, e.g. the exact time a snooze ends. */
  hint?: string;
  /** A mark before the label. Decorative: the label names the item. */
  icon?: ReactNode;
}

/**
 * A row's secondary actions (snooze, dismiss) behind one ⋯ button beside its
 * time, so every row has the same quiet corner and its footer holds only the
 * row's real decisions.
 *
 * The menu renders INSIDE the row with fixed positioning: inside, so the
 * tray's click-outside handler sees a click in it as a click in the tray;
 * fixed, so the tray's scroll container cannot clip it. A WAI-ARIA menu:
 * arrow keys rove, Escape closes back to the trigger without closing the
 * tray around it.
 */
export function RowMenu({
  items,
  label = 'More actions',
  triggerClassName,
  triggerContent,
  onOpenChange,
  open: controlledOpen,
  onOpenRequest,
  placeBeside,
  note,
}: {
  items: readonly RowMenuItem[] | (() => readonly RowMenuItem[]);
  label?: string;
  /** Replaces the trigger's own class, for a host with its own action slot. */
  triggerClassName?: string;
  triggerContent?: ReactNode;
  /** Told when the menu opens and closes (a host hides its hover card). */
  onOpenChange?: (open: boolean) => void;
  /**
   * Set to let the host own whether the menu is open (a right-click or the
   * context-menu key on the row opens it as the ⋯ does). The menu then asks
   * for each change through `onOpenRequest` and does not tell `onOpenChange`.
   */
  open?: boolean;
  onOpenRequest?: (open: boolean) => void;
  /**
   * Open beside this element (to its right, level with its top) instead of
   * under the trigger. The menu is fixed, so it covers what is there and moves
   * nothing: a host whose rows the menu acts on needs them to stay put.
   */
  placeBeside?: () => HTMLElement | null;
  /** Why any `unavailable` item cannot run, shown above the items. */
  note?: string;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const controlled = controlledOpen !== undefined;
  const open = controlledOpen ?? innerOpen;
  const setOpen = (next: boolean | ((current: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(open) : next;
    if (controlled) onOpenRequest?.(value);
    else setInnerOpen(value);
  };
  const [position, setPosition] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);
  // Marks where the menu's fixed positioning starts. Inside a transformed
  // ancestor (the phone drawer slides in with a transform) `fixed` is relative
  // to that ancestor, not the viewport, so viewport coordinates are shifted by
  // this element's own position.
  const originRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const noteId = `${menuId}-note`;

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  /**
   * Place the fixed menu under its trigger (above, when the row is the last
   * one in view), and keep it there: a scroll of the list under it moves the
   * menu with its row rather than closing it — a tap that focuses the
   * trigger can itself scroll the tray a few pixels.
   */
  const place = () => {
    const trigger = triggerRef.current?.getBoundingClientRect();
    if (!trigger) return;
    if (trigger.bottom < 0 || trigger.top > window.innerHeight) {
      setOpen(false);
      return;
    }
    // Until it is placed the menu sits at the origin, where nothing narrows
    // it, so this is the width its content wants. The width is then fixed:
    // a menu placed near the right edge would otherwise shrink to the room
    // left of its anchor (a long pull request title once went from 600px to
    // 200px). It is capped to what the viewport can hold.
    const size = menuRef.current?.getBoundingClientRect();
    const height = size?.height ?? 0;
    const width = Math.min(size?.width ?? 0, window.innerWidth - 16);
    const origin = originRef.current?.getBoundingClientRect();
    const toLocal = (viewport: { top: number; left: number }) => ({
      top: viewport.top - (origin?.top ?? 0),
      left: viewport.left - (origin?.left ?? 0),
      width,
    });
    const beside = placeBeside?.()?.getBoundingClientRect();
    if (beside) {
      setPosition(
        toLocal({
          top: Math.max(
            8,
            Math.min(beside.top, window.innerHeight - 8 - height),
          ),
          left: Math.min(beside.right + 4, window.innerWidth - 8 - width),
        }),
      );
      return;
    }
    const below = trigger.bottom + 4;
    setPosition(
      toLocal({
        top:
          below + height > window.innerHeight - 8
            ? Math.max(8, trigger.top - 4 - height)
            : below,
        // Its right edge on the trigger's, and never past the viewport's edges.
        left: Math.max(
          8,
          Math.min(trigger.right - width, window.innerWidth - 8 - width),
        ),
      }),
    );
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `place` reads refs only
  useLayoutEffect(() => {
    if (open) place();
  }, [open]);

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const announced = useRef(false);
  useEffect(() => {
    if (controlled || open === announced.current) return;
    announced.current = open;
    onOpenChangeRef.current?.(open);
  }, [open, controlled]);

  // The first item takes focus once the menu is placed: until then it is
  // hidden (`visibility: hidden`), and focusing a hidden element does
  // nothing, which left focus on the trigger and ArrowDown dead.
  const placed = position !== null;
  useEffect(() => {
    if (!open || !placed) return;
    menuRef.current
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      // Without preventScroll the focus scrolls the tray, and the scroll
      // listener below would close the menu it just opened.
      ?.focus({ preventScroll: true });
  }, [open, placed]);
  useEffect(() => {
    if (!open) setPosition(null);
  }, [open]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `place` reads refs only
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        menuRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      )
        return;
      setOpen(false);
    };
    const onScrollOrResize = (event: Event) => {
      if (
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
      )
        return;
      place();
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onScrollOrResize);
    document.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onScrollOrResize);
      document.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open]);

  if (typeof items !== 'function' && items.length === 0) return null;

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const entries = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ) ?? [],
    );
    const index = entries.indexOf(document.activeElement as HTMLButtonElement);
    const move = (next: number) => {
      event.preventDefault();
      entries[(next + entries.length) % entries.length]?.focus();
    };
    if (event.key === 'Escape') {
      // Close this menu only — not the tray it sits in.
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'ArrowDown') move(index + 1);
    else if (event.key === 'ArrowUp') move(index - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(entries.length - 1);
    else if (event.key === 'Tab') setOpen(false);
  };

  const groups: { name?: string; items: RowMenuItem[] }[] = [];
  const visibleItems = open
    ? typeof items === 'function'
      ? items()
      : items
    : [];
  for (const item of visibleItems) {
    const last = groups.at(-1);
    if (last && last.name === item.group) last.items.push(item);
    else groups.push({ name: item.group, items: [item] });
  }

  return (
    <span className="row-menu">
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName ?? 'row-menu__trigger'}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {triggerContent ?? <MoreGlyph />}
      </button>
      {open ? (
        <span
          ref={originRef}
          aria-hidden="true"
          style={{ position: 'fixed', top: 0, left: 0, width: 0, height: 0 }}
        />
      ) : null}
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          className="row-menu__menu"
          style={
            position
              ? {
                  top: position.top,
                  left: position.left,
                  width: position.width,
                }
              : { visibility: 'hidden', top: 0, left: 0 }
          }
          onKeyDown={onMenuKeyDown}
        >
          {note ? (
            <p id={noteId} className="row-menu__note">
              {note}
            </p>
          ) : null}
          {groups.map((group, groupIndex) => {
            const headingId = group.name
              ? `${menuId}-group-${groupIndex}`
              : undefined;
            return (
              <Fragment key={group.items[0]?.id}>
                {groupIndex > 0 ? <hr className="row-menu__separator" /> : null}
                {group.name ? (
                  <div id={headingId} className="row-menu__heading">
                    {group.name}
                  </div>
                ) : null}
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    className="row-menu__item"
                    data-danger={item.danger || undefined}
                    aria-describedby={
                      [headingId, item.unavailable && note ? noteId : undefined]
                        .filter(Boolean)
                        .join(' ') || undefined
                    }
                    aria-disabled={item.unavailable || undefined}
                    disabled={item.disabled}
                    onClick={() => {
                      if (item.unavailable) return;
                      // Back to the trigger: if the action leaves the row in
                      // place (a failed snooze), focus must not fall to body.
                      close(true);
                      if (triggerRef.current) item.onSelect(triggerRef.current);
                    }}
                  >
                    {item.icon ? (
                      <span className="row-menu__glyph" aria-hidden="true">
                        {item.icon}
                      </span>
                    ) : null}
                    <span className="row-menu__label">{item.label}</span>
                    {item.hint ? (
                      <span className="row-menu__hint">
                        <span className="sr-only">, </span>
                        {item.hint}
                      </span>
                    ) : null}
                  </button>
                ))}
              </Fragment>
            );
          })}
        </div>
      ) : null}
    </span>
  );
}
