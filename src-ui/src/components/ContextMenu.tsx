import { Fragment, type ReactNode, useState } from 'react';
import {
  type ContextMenuGestureHandlers,
  type ContextMenuPoint,
  useContextMenuGesture,
} from '../hooks/useContextMenuGesture';
import { FOCUSABLE_SELECTOR } from '../utils/focusable';
import { dangerLast } from './ActionOverflowMenu';
import { AnchoredMenu } from './AnchoredMenu';
import type { AnchoredMenuAction } from './AnchoredMenuActions';
import './header/HeaderMenu.css';
// The separator and danger-row rules are the overflow menu's; same family.
import './ActionOverflowMenu.css';
import './ContextMenu.css';

export interface ContextMenuAction {
  key: string;
  label: string;
  tone?: 'danger';
  /** Names the run of rows that starts here ("Snooze until"). */
  heading?: string;
  /** A secondary value at the row's end, such as the time a snooze ends. */
  hint?: string;
  /** The row's own control is disabled, so the row is too. */
  disabled?: boolean;
  onSelect: () => void;
}

/**
 * Where a menu opened from `item` goes: the gesture's point when it had one,
 * otherwise (the keyboard's context-menu key) just under the item's start.
 */
export function contextMenuAnchor(
  item: HTMLElement,
  point: ContextMenuPoint | null,
): ContextMenuPoint {
  if (point) return point;
  const rect = item.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom };
}

/**
 * A menu opened AT A POINT — a right-click or a hold on something that has no
 * `⋯` of its own (a file in the tree, a link). An item that does have a `⋯`
 * opens that instead (`ActionOverflowMenu`'s `handleRef`), so the two never
 * show different rows for one thing.
 *
 */
export function ContextMenu({
  at,
  origin,
  returnFocus,
  label,
  actions,
  onClose,
}: {
  at: ContextMenuPoint;
  /** The element the menu was opened from; it decides the menu's layer. */
  origin: HTMLElement;
  /** What takes focus back on close, when that is not `origin` itself. */
  returnFocus?: HTMLElement;
  /** The menu's accessible name ("Actions for app.ts"). */
  label: string;
  actions: readonly ContextMenuAction[];
  onClose: () => void;
}) {
  // Destructive rows last, behind a rule, wherever the caller listed them.
  const ordered = [...actions].sort(dangerLast);

  return (
    <AnchoredMenu
      anchor={origin}
      returnFocusTarget={returnFocus}
      at={at}
      label={label}
      onClose={onClose}
      className="menu-surface context-menu"
      backdropLabel="Close menu"
      backdropClassName="context-menu__backdrop"
    >
      {ordered.map((action, index) => (
        <Fragment key={action.key}>
          {index > 0 && dangerLast(action, ordered[index - 1]!) > 0 && (
            <hr className="action-overflow__separator" />
          )}
          {action.heading && (
            <div className="action-overflow__heading" role="presentation">
              {action.heading}
            </div>
          )}
          <button
            type="button"
            role="menuitem"
            className={`menu-row${action.tone === 'danger' ? ' action-overflow__row--danger' : ''}`}
            disabled={action.disabled}
            onClick={(event) => {
              event.stopPropagation();
              onClose();
              action.onSelect();
            }}
          >
            {action.label}
            {action.hint && (
              <span className="action-overflow__hint">{action.hint}</span>
            )}
          </button>
        </Fragment>
      ))}
    </AnchoredMenu>
  );
}

/**
 * A menu at the pointer for an item with no `⋯` handle to open: a right-click,
 * a hold or the menu key lists the item's own actions. Spread `gesture` on the
 * item and render `menu` inside it. The keyboard opens it under what is
 * focused, and closing it puts focus back there.
 *
 * `actions` repeats what the item shows, never more. Pass none when the item
 * has only its own open action: the platform then keeps the gesture.
 */
export function useItemContextMenu({
  label,
  actions,
  touchHold,
}: {
  /** The menu's accessible name ("Actions for Fix the dock"). */
  label: string;
  actions: readonly ContextMenuAction[];
  /** Off where a held finger selects text (`useContextMenuGesture`). */
  touchHold?: boolean;
}): { gesture: ContextMenuGestureHandlers; menu: ReactNode } {
  const [open, setOpen] = useState<{
    at: ContextMenuPoint;
    origin: HTMLElement;
    returnFocus: HTMLElement;
  } | null>(null);
  const enabled = actions.length > 0;
  const gesture = useContextMenuGesture({
    enabled,
    touchHold,
    onOpen: (origin, point) => {
      const active = document.activeElement;
      const returnFocus =
        active instanceof HTMLElement && origin.contains(active)
          ? active
          : (origin.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? origin);
      setOpen({
        at: contextMenuAnchor(returnFocus, point),
        origin,
        returnFocus,
      });
      return true;
    },
  });
  return {
    gesture,
    menu: open && enabled && (
      <ContextMenu
        {...open}
        label={label}
        actions={actions}
        onClose={() => setOpen(null)}
      />
    ),
  };
}

/** The items of a row's `⋯` (`AnchoredMenuActions`), as rows of this menu. */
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
