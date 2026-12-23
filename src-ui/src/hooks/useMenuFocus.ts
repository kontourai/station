import {
  applyReturnFocus,
  captureReturnFocus,
  enterDismissLayer,
  nextTabStopAfter,
  tabStops,
} from '@kontourai/station-shared/return-focus';
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';
import { FOCUSABLE_SELECTOR } from '../utils/focusable';

interface MenuFocusOptions {
  returnFocusTarget?: HTMLElement | null;
  /** Focus moving to, or a press on, this target does not dismiss. */
  retainFocus?: (target: Node) => boolean;
  anchorRef?: RefObject<HTMLElement | null>;
  retainAnchorFocus?: boolean;
  dismissOnOutsidePress?: boolean;
  focusOnOpen?: boolean;
  onEscape?: () => void;
}

type EscapeEvent = Pick<
  KeyboardEvent,
  'key' | 'defaultPrevented' | 'preventDefault' | 'stopPropagation'
>;

export function dismissOnEscape(event: EscapeEvent, dismiss: () => void) {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  event.preventDefault();
  event.stopPropagation();
  dismiss();
  return true;
}

function menuTargetIndex(key: string, current: number, count: number) {
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') return (current + 1) % count;
  return current <= 0 ? count - 1 : current - 1;
}

export function useMenuFocus<T extends HTMLElement>(
  isOpen: boolean,
  onClose?: () => void,
  externalRef?: RefObject<T | null>,
  options?: MenuFocusOptions,
) {
  return useMenuFocusHandlers(isOpen, onClose, externalRef, options)
    .containerRef;
}

/**
 * Keeps a portalled menu reachable from the keyboard.
 *
 * These menus render into `document.body` so they can escape the toolbar's
 * stacking context and its `overflow: hidden`. That fixes the pointer bug but
 * breaks sequential focus: the trigger stays in the toolbar while the menu
 * items sit at the end of the document, so Tab walks past the open menu into
 * the rest of the app instead of into it.
 *
 * Moving focus to the first item on open restores the expected order, and
 * returning it to whatever was focused before means dismissing the menu does
 * not strand the user at the top of the page.
 *
 * Attach `containerRef` to the menu container, or pass one the caller
 * already holds. The container needs `tabIndex={-1}` so it can receive focus
 * when the menu has no focusable content of its own.
 *
 * Escape closes the menu (the newest open menu, when one is nested in
 * another) wherever focus sits, unless something nearer already handled the
 * key: a dialog opened over the menu, or a menu that marked it handled.
 * Use `dismissOnEscape` on the React panel to consume the key before it
 * reaches an ancestor of the portal.
 *
 * Focus entry, focusout dismissal and focus return apply to every consumer.
 * Arrow-key roving focus applies only to a container that declares
 * `role="menu"` — see that effect for why the distinction is not optional.
 */
export function useMenuFocusHandlers<T extends HTMLElement>(
  isOpen: boolean,
  onClose?: () => void,
  externalRef?: RefObject<T | null>,
  options?: MenuFocusOptions,
) {
  const ownRef = useRef<T>(null);
  const containerRef = externalRef ?? ownRef;
  const retainFocus = options?.retainFocus;
  const anchorRef = options?.anchorRef;
  const retainAnchorFocus = options?.retainAnchorFocus ?? true;
  const dismissOnOutsidePress = options?.dismissOnOutsidePress ?? false;
  const focusOnOpen = options?.focusOnOpen ?? true;
  const dismissLayer = useRef<ReturnType<typeof enterDismissLayer> | null>(
    null,
  );

  // DECLARED FIRST, ahead of focus entry and return. React runs a
  // component's effect cleanups in declaration order, so this listener is
  // gone before the return below moves focus back to the trigger. Declared
  // after it, a cleanup that is not a dismissal — StrictMode replaying the
  // effects of a menu that MOUNTS open, as a lazily loaded menu does — moved
  // focus out of the container while this still listened, and the menu
  // dismissed itself in the task it opened.
  // Dismiss when focus leaves. `tabIndex={-1}` makes the container focusable
  // programmatically but does not put it in tab order, and the portal sits at
  // the end of the document — so without this, Tab walks out of an open menu
  // and into the app behind it, leaving a popover open over content the user
  // is now interacting with.
  const callbacks = useRef({ onClose, onEscape: options?.onEscape });
  callbacks.current = { onClose, onEscape: options?.onEscape };
  const dismissible = Boolean(onClose);
  // A close requested by Escape, Tab, or an outside press can move focus, and
  // the focus leaving must not ask a second time. Only that follow-on is held
  // back, for a moment: a later Escape, or a close the parent declined, is
  // always honoured.
  const dismissedAt = useRef(0);
  const askClose = useCallback((by: 'dismiss' | 'focus') => {
    if (by === 'focus' && Date.now() - dismissedAt.current < 100) return;
    if (by === 'dismiss') dismissedAt.current = Date.now();
    callbacks.current.onClose?.();
  }, []);
  // Set while an open, dismissible menu listens for Escape. Until its
  // dismiss layer is entered (a passive effect) the menu is the newest.
  const escapeArmed = useRef(false);
  const dismissMenuOnEscape = useCallback(
    (event: EscapeEvent) => {
      if (!escapeArmed.current) return false;
      if (dismissLayer.current && !dismissLayer.current.isTop()) return false;
      return dismissOnEscape(event, () => {
        askClose('dismiss');
        callbacks.current.onEscape?.();
      });
    },
    [askClose],
  );
  // The dismiss layer stays a passive effect: a menu that mounts open in the
  // same commit as a dialog must enter its layer after the dialog's, so the
  // menu, not the dialog, takes the first Escape.
  useEffect(() => {
    if (!isOpen || !dismissible) return;
    const container = containerRef.current;
    const layer = enterDismissLayer(() => container);
    dismissLayer.current = layer;
    return () => {
      layer.leave();
      dismissLayer.current = null;
    };
  }, [isOpen, dismissible, containerRef]);

  // The Escape listener is a layout effect, armed with the outside-press
  // dismissal below: a lazily loaded menu can paint before passive effects
  // run, and an Escape pressed in that moment must close it too (#6215).
  useLayoutEffect(() => {
    if (!isOpen || !dismissible) return;
    dismissedAt.current = 0;
    escapeArmed.current = true;
    // The document listener also covers Escape from outside the panel.
    const onKeyDown = (event: KeyboardEvent) => {
      if (dismissMenuOnEscape(event) && !focusOnOpen)
        event.stopImmediatePropagation();
    };
    document.addEventListener('keydown', onKeyDown, !focusOnOpen);
    return () => {
      document.removeEventListener('keydown', onKeyDown, !focusOnOpen);
      escapeArmed.current = false;
    };
  }, [isOpen, dismissible, dismissMenuOnEscape, focusOnOpen]);

  // A layout effect: a lazily loaded menu can paint before passive effects
  // run, and the first outside press after that paint must still dismiss it.
  // Its layer is registered in a passive effect, so until then it is newest.
  useLayoutEffect(() => {
    if (!isOpen || !dismissible || !dismissOnOutsidePress) return;
    const onOutsidePress = (event: PointerEvent) => {
      const target = event.target;
      if (
        (dismissLayer.current && !dismissLayer.current.isTop()) ||
        !(target instanceof Node) ||
        containerRef.current?.contains(target) ||
        anchorRef?.current?.contains(target) ||
        retainFocus?.(target)
      )
        return;
      askClose('dismiss');
    };
    document.addEventListener('pointerdown', onOutsidePress, true);
    return () =>
      document.removeEventListener('pointerdown', onOutsidePress, true);
  }, [
    isOpen,
    dismissible,
    dismissOnOutsidePress,
    containerRef,
    anchorRef,
    askClose,
    retainFocus,
  ]);

  useEffect(() => {
    if (!isOpen || !onClose || !focusOnOpen) return;
    const container = containerRef.current;
    if (!container) return;

    const handleFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      // Moving between items inside the menu is not leaving it.
      if (
        next instanceof Node &&
        (container.contains(next) ||
          (retainAnchorFocus && anchorRef?.current?.contains(next)) ||
          retainFocus?.(next) ||
          dismissLayer.current
            ?.above()
            .some((surface) => surface.contains(next)))
      )
        return;
      // Focus going nowhere can also be Chromium taking the focused item out of
      // the open menu. That is not the reader leaving, so look again after it.
      if (next) askClose('focus');
      else
        queueMicrotask(() => {
          if ((event.target as Node).isConnected) askClose('focus');
        });
    };

    container.addEventListener('focusout', handleFocusOut);
    return () => container.removeEventListener('focusout', handleFocusOut);
  }, [
    isOpen,
    onClose,
    focusOnOpen,
    containerRef,
    anchorRef,
    askClose,
    retainFocus,
    retainAnchorFocus,
  ]);

  useEffect(() => {
    if (!isOpen || !focusOnOpen) return;

    const container = containerRef.current;
    const returnFocus = captureReturnFocus(
      options?.returnFocusTarget ?? anchorRef?.current,
    );
    // Where focus goes when Tab closes the menu: a non-modal popover is a
    // menu button's popup, so Tab moves on from the button that opened it,
    // to the next control in page order (Shift+Tab goes to the button). The
    // portal sits at the end of the document, so left to the browser Tab
    // would leave the page.
    let tabDestination: HTMLElement | null = null;
    const onTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || !container) return;
      const opener = returnFocus[0];
      if (!opener?.isConnected || !callbacks.current.onClose) return;
      const stops = tabStops(container);
      const first = stops[0];
      const last = stops[stops.length - 1];
      const active = document.activeElement;
      const single = container.getAttribute('role') === 'menu';
      const leaving =
        single ||
        stops.length === 0 ||
        (event.shiftKey
          ? active === first || active === container
          : active === last);
      if (!leaving) return;
      event.preventDefault();
      tabDestination = event.shiftKey
        ? opener
        : (nextTabStopAfter(opener, container) ?? opener);
      askClose('dismiss');
    };
    container?.addEventListener('keydown', onTab);

    // Fall back to the container when the menu has nothing focusable in it —
    // an empty notification popover, or one whose items have not arrived yet.
    // Leaving focus on the trigger would let Tab move behind the open popover.
    let target =
      container?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? container;
    target?.focus({ preventScroll: true });

    // An item that loads after the menu opened (a lazily loaded "Add to
    // Task" row) can arrive ABOVE the one focus entered on, which left focus
    // on the second row (#4406). Until the reader moves, entry follows the
    // first item; any key or press in the menu is the reader's own move.
    let settled = false;
    const settle = () => {
      settled = true;
    };
    const observer =
      container && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            // The focused item was removed: keep the keyboard in the menu.
            if (document.activeElement === document.body)
              container.focus({ preventScroll: true });
            if (settled) return;
            const first =
              container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
            if (!first || first === target) return;
            if (
              document.activeElement !== target &&
              document.activeElement !== container
            ) {
              settle();
              return;
            }
            target = first;
            first.focus({ preventScroll: true });
          })
        : null;
    if (container && observer) {
      observer.observe(container, { childList: true, subtree: true });
      container.addEventListener('keydown', settle, true);
      container.addEventListener('pointerdown', settle, true);
    }

    return () => {
      observer?.disconnect();
      container?.removeEventListener('keydown', settle, true);
      container?.removeEventListener('pointerdown', settle, true);
      // Restore through the shared module (archive#1245). Its own copy was
      // `if (previouslyFocused?.isConnected) previouslyFocused.focus`, which
      // carried both #1126 gaps: a connected-but-unfocusable trigger swallows
      // the restore, and a trigger the menu's own action removed gets nothing
      // at all. That case is real for these menus — a notification popover's
      // trigger is a per-notification button the popover can dismiss.
      //
      // Synchronous, not `restoreReturnFocus`'s next frame: these menus stay
      // mounted and merely render null, so a deferred restore could land after
      // the next menu has already opened and focused itself. The dialog tier
      // defers because its surface has to finish tearing down first; nothing
      // here does.
      //
      // A MENU IS NOT A MODAL, and the fit was checked rather than assumed
      // (archive#1245). The one behaviour that changes is dismissal by
      // focusout, which these menus do by design: tabbing out used to fire
      // `onClose`, unmount the menu, and then yank focus back to the trigger,
      // so Tab appeared to do nothing. The shared module's gap-1 guard leaves
      // an already-claimed focus alone, so Tab now lands where the user aimed.
      // Escape and select-item dismissals are unchanged: the focused item is
      // removed with the menu, focus is on `<body>`, and the trigger wins.
      container?.removeEventListener('keydown', onTab);
      applyReturnFocus(
        tabDestination ? [tabDestination, ...returnFocus] : returnFocus,
        container,
      );
    };
    // Keyed on `isOpen`, not on mount: these menus stay mounted and merely
    // render null while closed, so a mount-only effect would fire once against
    // an empty ref and never run again when the menu actually opened.
  }, [
    isOpen,
    focusOnOpen,
    containerRef,
    options?.returnFocusTarget,
    anchorRef,
    askClose,
  ]);

  /**
   * Roving focus, for a `role="menu"` container ONLY.
   *
   * A menu is a single tab stop whose items are reached with the arrow keys — a
   * menu whose only navigation is Tab is not a menu, it is a list of buttons
   * wearing the role. Home/End because a seven-row menu is exactly where "back
   * to the top" is worth a key.
   *
   * The role gate is DERIVED from the container, not an opt-in flag a caller
   * could forget or claim wrongly, and it is the load-bearing part: this hook's
   * other three effects serve every portalled popover, and two of its consumers
   * are not menus. `NotificationHistory` is a SCROLLING list of headings and
   * per-card Allow/Deny buttons, so swallowing Arrow keys killed keyboard
   * scrolling outright and made focus wrap between two destructive actions;
   * `OverflowMenu` deliberately never claimed the role (see its own comment on
   * `menuitemcheckbox` ownership). Arrow keys belong to whoever declares the
   * pattern that owns them.
   *
   * Two further guards, inside: a text field in a menu (the command palette's
   * shape) keeps its caret keys, and a key arriving with nothing focusable in
   * the container is nobody's business.
   */
  useEffect(() => {
    if (!isOpen) return;
    const container = containerRef.current;
    if (!container) return;
    // A popover whose direct child is the menu (a filter field beside it, as
    // the Station switcher has) owns the same pattern.
    if (
      container.getAttribute('role') !== 'menu' &&
      !container.querySelector(':scope > [role="menu"]')
    )
      return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          /^(input|textarea|select)$/i.test(target.tagName))
      )
        return;
      // `data-roving-skip` marks a secondary control beside a row (a remove
      // button) that the row's own keys reach, so arrows step row to row.
      const items = [
        ...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ].filter((item) => !item.hasAttribute('data-roving-skip'));
      if (items.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const active = document.activeElement;
      const current =
        active instanceof HTMLElement ? items.indexOf(active) : -1;
      const next = menuTargetIndex(event.key, current, items.length);
      items[next]?.focus();
    };

    container.addEventListener('keydown', onKeyDown);
    return () => container.removeEventListener('keydown', onKeyDown);
  }, [isOpen, containerRef]);

  return { containerRef, dismissOnEscape: dismissMenuOnEscape };
}
