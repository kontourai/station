import { Fragment, useId } from 'react';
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
  /** Neighbours that share one stand under it, as in the ⋯ menu. */
  group?: string;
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
  label,
  actions,
  onClose,
}: {
  at: ContextMenuPoint;
  /** The element the menu was opened from; it decides the menu's layer. */
  origin: HTMLElement;
  /** The menu's accessible name ("Actions for app.ts"). */
  label: string;
  actions: readonly ContextMenuAction[];
  onClose: () => void;
}) {
  const safe = actions.filter((action) => action.tone !== 'danger');
  const ordered = [
    ...safe,
    ...actions.filter((action) => action.tone === 'danger'),
  ];
  const headingId = useId();

  return (
    <AnchoredMenu
      anchor={origin}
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
            (index === safe.length ||
              action.group !== ordered[index - 1]?.group) && (
              <hr className="action-overflow__separator" />
            )}
          {action.group && action.group !== ordered[index - 1]?.group && (
            <div
              className="action-overflow__heading"
              id={`${headingId}-${index}`}
            >
              {action.group}
            </div>
          )}
          <button
            type="button"
            role="menuitem"
            aria-describedby={
              action.group
                ? `${headingId}-${ordered.findIndex(({ group }) => group === action.group)}`
                : undefined
            }
            className={`menu-row${action.tone === 'danger' ? ' action-overflow__row--danger' : ''}`}
            onClick={(event) => {
              event.stopPropagation();
              onClose();
              action.onSelect();
            }}
          >
            {action.label}
          </button>
        </Fragment>
      ))}
    </AnchoredMenu>
  );
}
