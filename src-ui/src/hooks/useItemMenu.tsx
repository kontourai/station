import { type ReactNode, useRef, useState } from 'react';
import type { OverflowMenuHandle } from '../components/ActionOverflowMenu';
import type { AnchoredMenuAction } from '../components/AnchoredMenuActions';
import {
  ContextMenu,
  type ContextMenuAction,
  contextMenuAnchor,
} from '../components/ContextMenu';
import { FOCUSABLE_SELECTOR } from '../utils/focusable';
import {
  type ContextMenuGestureHandlers,
  type ContextMenuPoint,
  useContextMenuGesture,
} from './useContextMenuGesture';

interface ItemMenuGestureOptions {
  enabled?: boolean;
  touchHold?: boolean;
}

/**
 * `useContextMenuGesture` for a menu that opens at a point. `onOpen` always
 * gets one: the pointer's, or for the keyboard's menu key the spot under what
 * is focused, never the corner. `returnFocus` is what was focused inside the
 * item, so closing the menu puts the person back there.
 */
export function useItemMenuGesture({
  onOpen,
  ...options
}: ItemMenuGestureOptions & {
  /** An open, never a toggle; `false` when there is no menu to open. */
  onOpen: (
    point: ContextMenuPoint,
    returnFocus: HTMLElement | undefined,
    item: HTMLElement,
  ) => boolean;
}): ContextMenuGestureHandlers {
  return useContextMenuGesture({
    ...options,
    onOpen: (item, point) => {
      const active = document.activeElement;
      const focused =
        active instanceof HTMLElement && item.contains(active)
          ? active
          : undefined;
      return onOpen(contextMenuAnchor(focused ?? item, point), focused, item);
    },
  });
}

/**
 * The gesture for an item that already has a `⋯`. Give `menu` to the menu's
 * `handleRef` and spread `gesture` on the item: a right-click or a hold opens
 * that same menu at the pointer, and the menu key opens it under what is
 * focused. With no `⋯` drawn (no rows) the gesture is left to the platform.
 */
export function useRowMenuGesture(options?: ItemMenuGestureOptions) {
  const menu = useRef<OverflowMenuHandle>(null);
  const gesture = useItemMenuGesture({
    ...options,
    onOpen: (point) => menu.current?.open(point) ?? false,
  });
  return { menu, gesture };
}

/**
 * A menu at the pointer for an item with no `⋯` handle to open: a right-click,
 * a hold or the menu key lists the item's own actions. Spread
 * `gesture` on the item and render `menu` inside it.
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
    item: HTMLElement;
    returnFocus: HTMLElement;
  } | null>(null);
  const enabled = actions.length > 0;
  const gesture = useItemMenuGesture({
    enabled,
    touchHold,
    onOpen: (at, focused, item) => {
      setOpen({
        at,
        item,
        returnFocus:
          focused ??
          item.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ??
          item,
      });
      return true;
    },
  });
  return {
    gesture,
    menu: open && enabled && (
      <ContextMenu
        at={open.at}
        origin={open.item}
        returnFocus={open.returnFocus}
        label={label}
        actions={actions}
        onClose={() => setOpen(null)}
      />
    ),
  };
}

/** The items of a row's `⋯` (`AnchoredMenuActions`), as rows of its menu here. */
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
