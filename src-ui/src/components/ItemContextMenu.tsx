import { type ReactNode, useState } from 'react';
import {
  type ContextMenuGestureHandlers,
  type ContextMenuPoint,
  useContextMenuGesture,
} from '../hooks/useContextMenuGesture';
import { rowButtons } from '../lib/native-context-menu';
import { FOCUSABLE_SELECTOR } from '../utils/focusable';
import type { AnchoredMenuAction } from './AnchoredMenuActions';
import {
  ContextMenu,
  type ContextMenuAction,
  contextMenuAnchor,
} from './ContextMenu';

/** The items of a row's `⋯` (`AnchoredMenuActions`), as rows of its right-click `ContextMenu`. */
export function contextMenuActions(
  items: readonly AnchoredMenuAction[],
  trigger: () => HTMLButtonElement | null | undefined,
): ContextMenuAction[] {
  return items.map((item) => ({
    key: item.id,
    label: item.label,
    group: item.group,
    hint: item.hint,
    disabled: item.disabled,
    unavailable: item.unavailable,
    tone: item.danger ? 'danger' : undefined,
    onSelect: () => {
      const button = trigger();
      if (button) item.onSelect(button);
    },
  }));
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
