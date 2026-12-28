import { useCallback, useEffect, useRef } from 'react';
import {
  isTouchContextMenu,
  onInnerLink,
  wantsNativeContextMenu,
} from '../lib/native-context-menu';

/** The hold that opens an item's menu on touch; `useLongPress`'s number. */
const HOLD_MS = 500;

/** How far a held finger may wander before the hold becomes a scroll. */
const MOVE_TOLERANCE_PX = 8;

/**
 * How long after a hold's finger lifts its click is still swallowed. A bound,
 * because iOS and Android disagree about whether a completed hold produces a
 * click at all.
 */
const SUPPRESS_CLICK_MS = 700;

/** Ends the guard of the hold before, if one still stands. */
let endHoldGuard = () => {};

/**
 * Lets the finger that completed a hold do nothing else until it has lifted.
 *
 * What the hold opened can move the page under the finger: a list starts a
 * selection, a sheet or a bar arrives. The platform hit-tests its own long
 * press and the click of the lift afresh, so either can land on ANOTHER item
 * and act there (a held chat selected its neighbour too). They are this hold's
 * wherever they land, so they are taken at the document. It ends with the
 * click, with the person's next press or key, or shortly after the lift.
 *
 * `reopen` runs for the platform's long press: it can move focus onto the
 * backdrop of the menu that just opened, which closes the menu. `false` leaves
 * the event to the platform.
 */
function guardHold(pointerId: number, reopen: () => boolean | undefined) {
  endHoldGuard();
  const listening = new AbortController();
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(expiry);
    listening.abort();
  };
  endHoldGuard = stop;
  const listen = <Type extends keyof DocumentEventMap>(
    type: Type,
    listener: (event: DocumentEventMap[Type]) => void,
  ) =>
    document.addEventListener(type, listener, {
      capture: true,
      signal: listening.signal,
    });
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  let lifted = false;
  let pendingMouseDown = false;
  const lift = (event: PointerEvent) => {
    if (event.pointerId !== pointerId || lifted) return;
    lifted = true;
    pendingMouseDown = event.type === 'pointerup';
    expiry = setTimeout(stop, SUPPRESS_CLICK_MS);
  };
  listen('contextmenu', (event) => {
    if (reopen() !== false) swallow(event);
  });
  // Chromium can send a compatibility mousedown to the new backdrop before
  // the click. Its default focus change dismisses the menu. A real mouse
  // press sends a new pointerdown first, ending this guard.
  listen('mousedown', (event) => {
    if (!pendingMouseDown || event.button !== 0) return;
    pendingMouseDown = false;
    swallow(event);
  });
  listen('click', (event) => {
    swallow(event);
    stop();
  });
  listen('pointerup', lift);
  listen('pointercancel', lift);
  // A second finger beside the one still holding is not a new press.
  listen('pointerdown', (event) => {
    if (lifted || event.isPrimary) stop();
  });
  listen('keydown', stop);
}

export interface ContextMenuPoint {
  x: number;
  y: number;
}

/** The props an item spreads onto the element that owns its menu. */
export interface ContextMenuGestureHandlers {
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: React.PointerEvent<HTMLElement>) => void;
  onDragStartCapture: (event: React.DragEvent<HTMLElement>) => void;
}

/**
 * Whether the event happened in the item's own DOM. React delivers a portal's
 * events through the component tree, so a menu or sheet the item opened (body
 * portals) bubbles its presses through the item too; those are the menu's,
 * never a new hold on the item.
 */
function inItem(event: React.SyntheticEvent<HTMLElement>): boolean {
  return (
    event.target instanceof Node && event.currentTarget.contains(event.target)
  );
}

/**
 * An item's menu behind a right-click or a touch hold: a list row, a message,
 * a file in the tree.
 *
 * Not `useLongPress`, which is a single control whose CLICK it owns and whose
 * hold any pointer (a mouse too) can complete. An item here keeps its own
 * click handlers untouched (`guardHold` takes the click a hold ends in), and
 * only a finger or pen holds, because a mouse already has a right button and a
 * 500ms mouse hold on a row is the start of a drag.
 *
 * `onOpen` gets the item and, where there is one, the point the gesture
 * happened at. Engines report the keyboard's context-menu key either at (0, 0)
 * or at the focused element; (0, 0) arrives as `null` so a point-anchored menu
 * can fall back to the item instead of opening in the corner. `onOpen` must be
 * an OPEN, not a toggle: one hold can reach it twice (see `guardHold`).
 *
 * The native menu still wins where it is the useful one
 * (`wantsNativeContextMenu`): selected text, an editable field, Shift. So does
 * a link inside the item that leads somewhere else (`onInnerLink`).
 */
export function useContextMenuGesture({
  onOpen,
  enabled = true,
  touchHold = true,
}: {
  /**
   * Opens the menu. `false` means there was none to open (a lazy menu not yet
   * loaded): the gesture is then left to the platform and the app-wide guard
   * rather than swallowed with nothing shown.
   */
  onOpen: (
    item: HTMLElement,
    point: ContextMenuPoint | null,
    held: boolean,
  ) => boolean | undefined;
  /** Off leaves every gesture to the platform (and to the app-wide guard). */
  enabled?: boolean;
  /**
   * Off for an item that is mostly selectable text (a chat message), where a
   * held finger means "select", not "menu". That covers the platform's own
   * long-press `contextmenu` (Android) as well as the hold timer.
   */
  touchHold?: boolean;
}): ContextMenuGestureHandlers {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef<(ContextMenuPoint & { pointerId: number }) | null>(
    null,
  );
  /** A finger is down on the item (for `touchHold: false`). */
  const touchDown = useRef(false);
  /**
   * The item under a finger, its text unselectable until the finger lifts. iOS
   * and Android otherwise select the text under a hold and show their Copy menu
   * over the item's own; iOS raises no `selectstart` that could be refused.
   */
  const held = useRef<HTMLElement | null>(null);

  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const end = useCallback(() => {
    cancel();
    held.current?.style.removeProperty('-webkit-user-select');
    touchDown.current = false;
  }, [cancel]);

  return {
    onContextMenu: (event) => {
      if (!enabled) return;
      // The platform's own long-press on a text item: selection, not a menu.
      const heldPress =
        touchDown.current || isTouchContextMenu(event.nativeEvent);
      if (!touchHold && heldPress) return;
      if (wantsNativeContextMenu(event)) return;
      const point =
        event.clientX === 0 && event.clientY === 0
          ? null
          : { x: event.clientX, y: event.clientY };
      // A right-click inside something the item opened (its menu, its sheet, a
      // dialog from a menu row) is that surface's business.
      if (!inItem(event)) return;
      // A finger's hold is the item's wherever it lands, as it always was.
      if (!heldPress && onInnerLink(event.target, event.currentTarget)) return;
      const item = event.currentTarget;
      const start = origin.current;
      cancel();
      if (onOpen(item, point, !!start || heldPress) === false) return;
      // The platform's long press came before the timer below.
      if (start) guardHold(start.pointerId, () => onOpen(item, point, true));
      event.preventDefault();
      // Stopped so a nested item (a row inside a pane) opens ITS menu and not
      // every ancestor's as well.
      event.stopPropagation();
    },
    onPointerDown: (event) => {
      if (!inItem(event)) return;
      touchDown.current = event.pointerType === 'touch';
      if (!enabled || !touchHold) return;
      if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
      if (event.button !== 0) return;
      cancel();
      const item = event.currentTarget;
      if (touchDown.current && !wantsNativeContextMenu(event)) {
        held.current = item;
        item.style.webkitUserSelect = 'none';
      }
      const point = { x: event.clientX, y: event.clientY };
      const { pointerId } = event;
      origin.current = { ...point, pointerId };
      timer.current = setTimeout(() => {
        timer.current = null;
        // First, so what `onOpen` moves is already out of the finger's reach.
        guardHold(pointerId, () => onOpen(item, point, true));
        if (onOpen(item, point, true) === false) endHoldGuard();
      }, HOLD_MS);
    },
    onPointerMove: (event) => {
      const start = origin.current;
      if (!start || timer.current === null || !inItem(event)) return;
      if (
        Math.hypot(event.clientX - start.x, event.clientY - start.y) >
        MOVE_TOLERANCE_PX
      )
        cancel();
    },
    onPointerUp: (event) => {
      if (inItem(event)) end();
    },
    // A hold that turns into a scroll ends here, not in a menu.
    onPointerCancel: (event) => {
      if (inItem(event)) end();
    },
    // Android starts a draggable item's drag from the same long-press, just
    // before the hold completes, and cancels the touch. The finger's hold is
    // the menu's; a mouse on the same device still drags, and so does a finger
    // where no hold is wired. Captured, so the item's own drag never begins.
    onDragStartCapture: (event) => {
      if (!enabled || !touchHold || !touchDown.current) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
