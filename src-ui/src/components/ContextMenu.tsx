import { Fragment, type ReactNode, useId, useState } from 'react';
import {
  type ContextMenuGestureHandlers,
  type ContextMenuPoint,
  useContextMenuGesture,
} from '../hooks/useContextMenuGesture';
import { rowButtons } from '../lib/native-context-menu';
import { FOCUSABLE_SELECTOR } from '../utils/focusable';
import { dangerLast } from './ActionOverflowMenu';
import { AnchoredMenu } from './AnchoredMenu';
import './header/HeaderMenu.css';
// The separator and danger-row rules are the overflow menu's; same family.
import './ActionOverflowMenu.css';
import './ContextMenu.css';

export interface ContextMenuAction {
  key: string;
  label: string;
  tone?: 'danger';
  /**
   * Neighbours that share one stand under its name, set apart by a line as in
   * the `⋯` menu. The name also describes each of them.
   */
  group?: string;
  /** Draw a line above this row: it starts another kind of command. */
  separatorBefore?: boolean;
  /** A secondary value at the row's end, such as the time a snooze ends. */
  hint?: string;
  /** The row's own control is disabled, so the row is too. */
  disabled?: boolean;
  disabledReason?: string;
  unavailable?: boolean;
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
  const id = useId();
  const groupId = (group: string) =>
    id + ordered.findIndex((action) => action.group === group);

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
          {index > 0 &&
            (action.separatorBefore ||
              dangerLast(action, ordered[index - 1]!) > 0 ||
              action.group !== ordered[index - 1]!.group) && (
              <hr className="action-overflow__separator" />
            )}
          {action.group && action.group !== ordered[index - 1]?.group && (
            <div
              id={groupId(action.group)}
              className="action-overflow__heading"
              role="presentation"
            >
              {action.group}
            </div>
          )}
          <button
            type="button"
            role="menuitem"
            className={`menu-row${action.tone === 'danger' ? ' action-overflow__row--danger' : ''}${action.disabledReason || action.unavailable ? ' action-overflow__row--explained' : ''}`}
            disabled={action.disabled && !action.disabledReason}
            aria-disabled={
              action.unavailable || !!action.disabledReason || undefined
            }
            aria-label={action.disabledReason ? action.label : undefined}
            aria-describedby={
              [
                action.group && groupId(action.group),
                action.disabledReason && `${id}-reason-${index}`,
              ]
                .filter(Boolean)
                .join(' ') || undefined
            }
            onClick={(event) => {
              event.stopPropagation();
              if (action.unavailable || action.disabled) return;
              onClose();
              action.onSelect();
            }}
          >
            {action.disabledReason ? (
              <span className="action-overflow__row-text">
                <span>{action.label}</span>
                <span
                  id={`${id}-reason-${index}`}
                  className="action-overflow__reason"
                >
                  {action.disabledReason}
                </span>
              </span>
            ) : (
              action.label
            )}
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
 * A menu for an item with no `⋯` handle. Spread `gesture` on the
 * item and render `menu` inside it. The keyboard opens it under what is
 * focused, and closing it puts focus back there.
 *
 * `actions` repeats what the item shows, never more; buttons the item marks with
 * `data-row-buttons` are listed above them. Pass none when the item
 * has only its own open action: the platform then keeps the gesture.
 */
export function useItemContextMenu({
  label,
  actions,
}: {
  /** The menu's accessible name ("Actions for Fix the dock"). */
  label: string;
  actions: readonly ContextMenuAction[];
}): { gesture: ContextMenuGestureHandlers; menu: ReactNode } {
  const [open, setOpen] = useState<{
    at: ContextMenuPoint;
    origin: HTMLElement;
    returnFocus: HTMLElement;
    lead: readonly ContextMenuAction[];
  } | null>(null);
  const enabled = actions.length > 0;
  const gesture = useContextMenuGesture({
    enabled,
    touchHold: false,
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
        lead: rowButtons(origin.querySelector('[data-row-buttons]')),
      });
      return true;
    },
  });
  return {
    gesture,
    menu: open && enabled && (
      <ContextMenu
        at={open.at}
        origin={open.origin}
        returnFocus={open.returnFocus}
        label={label}
        actions={[...open.lead, ...actions]}
        onClose={() => setOpen(null)}
      />
    ),
  };
}
