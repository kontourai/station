import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { AnchoredMenu } from './AnchoredMenu';
import type { ContextMenuAction } from './ContextMenu';
import { MoreGlyph } from './icons/Glyph';
import './notifications/RowMenu.css';

export interface AnchoredMenuAction {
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

/** The items of a row's `⋯` (`AnchoredMenuActions`), as rows of its right-click `ContextMenu`. */
export function contextMenuActions(
  items: readonly AnchoredMenuAction[],
  trigger: () => HTMLButtonElement | null | undefined,
): ContextMenuAction[] {
  return items.map((item, index) => ({
    key: item.id,
    label: item.label,
    heading: item.group === items[index - 1]?.group ? undefined : item.group,
    hint: item.hint,
    disabled: item.disabled,
    tone: item.danger ? 'danger' : undefined,
    onSelect: () => {
      const button = trigger();
      if (button) item.onSelect(button);
    },
  }));
}

export function AnchoredMenuActions({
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
  items: readonly AnchoredMenuAction[] | (() => readonly AnchoredMenuAction[]);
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
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const noteId = `${menuId}-note`;

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const announced = useRef(false);
  useEffect(() => {
    if (controlled || open === announced.current) return;
    announced.current = open;
    onOpenChangeRef.current?.(open);
  }, [open, controlled]);

  if (typeof items !== 'function' && items.length === 0) return null;

  const groups: { name?: string; items: AnchoredMenuAction[] }[] = [];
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

  const beside = open ? placeBeside?.() : null;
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
      <AnchoredMenu
        open={open}
        anchorRef={triggerRef}
        anchor={beside}
        id={menuId}
        label={label}
        className="row-menu__menu"
        placement={beside ? 'beside' : 'end'}
        gap={4}
        layer="--layer-dialog"
        onClose={() => setOpen(false)}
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
                  onClick={(event) => {
                    event.stopPropagation();
                    if (item.unavailable) return;
                    setOpen(false);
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
      </AnchoredMenu>
    </span>
  );
}
