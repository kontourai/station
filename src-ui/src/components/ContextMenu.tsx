import { Fragment, type ReactNode, useLayoutEffect } from 'react';
import type { ContextMenuPoint } from '../hooks/useContextMenuGesture';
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

/** Sorts destructive rows to the end; see `OverflowAction.tone`. */
export const dangerLast = (
  a: Pick<ContextMenuAction, 'tone'>,
  b: Pick<ContextMenuAction, 'tone'>,
) => Number(a.tone === 'danger') - Number(b.tone === 'danger');

interface MenuRow extends ContextMenuAction {
  heading?: ReactNode;
  content?: ReactNode;
  description?: string;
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
  actions = [],
  children,
  onClose,
}: {
  at?: ContextMenuPoint;
  /** The element the menu was opened from; it decides the menu's layer. */
  origin: HTMLElement;
  /** What takes focus back on close, when that is not `origin` itself. */
  returnFocus?: HTMLElement;
  /** The menu's accessible name ("Actions for app.ts"). */
  label: string;
  actions?: readonly MenuRow[];
  /** A loading notice or Retry while a row's commands are in flight. */
  children?: ReactNode;
  onClose: () => void;
}) {
  // The menu takes focus in a portal. Its row still needs to show which
  // item the commands affect, even after a touch ends or the pointer moves.
  useLayoutEffect(() => {
    origin.setAttribute('data-context-menu-open', '');
    return () => origin.removeAttribute('data-context-menu-open');
  }, [origin]);

  // Destructive rows last, behind a rule, wherever the caller listed them.
  const ordered = [...actions].sort(dangerLast);
  return (
    <AnchoredMenu
      anchor={origin}
      returnFocusTarget={returnFocus}
      at={at}
      placement={at ? undefined : 'end'}
      label={label}
      onClose={onClose}
      className="menu-surface context-menu"
      backdropLabel="Close menu"
      backdropClassName="context-menu__backdrop"
    >
      {children}
      {ordered.map((action, index) => (
        <Fragment key={action.key}>
          {index > 0 &&
            (action.separatorBefore ||
              dangerLast(action, ordered[index - 1]!) > 0) && (
              <hr className="action-overflow__separator" />
            )}
          {action.heading}
          <button
            type="button"
            role="menuitem"
            className={`menu-row${action.tone === 'danger' ? ' action-overflow__row--danger' : ''}${action.disabledReason || action.unavailable ? ' action-overflow__row--explained' : ''}`}
            disabled={action.disabled && !action.disabledReason}
            aria-disabled={
              action.unavailable || !!action.disabledReason || undefined
            }
            aria-label={action.disabledReason ? action.label : undefined}
            aria-describedby={action.description}
            onClick={(event) => {
              event.stopPropagation();
              if (action.unavailable || action.disabled) return;
              onClose();
              action.onSelect();
            }}
          >
            {action.content ?? action.label}
          </button>
        </Fragment>
      ))}
    </AnchoredMenu>
  );
}
