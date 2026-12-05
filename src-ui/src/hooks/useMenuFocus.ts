import {
  applyReturnFocus,
  captureReturnFocus,
} from '@kontourai/station-shared/return-focus';
import { type RefObject, useEffect, useRef } from 'react';
import { FOCUSABLE_SELECTOR } from '../utils/focusable';

/**
 * The menus that are open and can be dismissed, oldest first. Escape closes
 * only the newest, so a row menu inside the bell closes before the bell does.
 */
const dismissibleMenus: Array<{ close: () => void }> = [];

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
 * Attach the returned ref to the menu container, or pass one the caller
 * already holds. The container needs `tabIndex={-1}` so it can receive focus
 * when the menu has no focusable content of its own.
 *
 * Escape closes the menu (the newest open menu, when one is nested in
 * another) wherever focus sits, unless something nearer already handled the
 * key: a dialog opened over the menu, or a menu that marked it handled.
 *
 * Focus entry, focusout dismissal and focus return apply to every consumer.
 * Arrow-key roving focus applies only to a container that declares
 * `role="menu"` — see that effect for why the distinction is not optional.
 */
export function useMenuFocus<T extends HTMLElement>(
  isOpen: boolean,
  onClose?: () => void,
  externalRef?: RefObject<T | null>,
) {
  const ownRef = useRef<T>(null);
  const containerRef = externalRef ?? ownRef;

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
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dismissible = Boolean(onClose);
  useEffect(() => {
    if (!isOpen || !dismissible) return;
    const entry = { close: () => onCloseRef.current?.() };
    dismissibleMenus.push(entry);
    // Bubble phase: a surface nearer the key (a dialog opened from the menu)
    // or a menu that closes itself first has already marked the key handled.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (dismissibleMenus.at(-1) !== entry) return;
      event.preventDefault();
      entry.close();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const index = dismissibleMenus.indexOf(entry);
      if (index >= 0) dismissibleMenus.splice(index, 1);
    };
  }, [isOpen, dismissible]);

  useEffect(() => {
    if (!isOpen || !onClose) return;
    const container = containerRef.current;
    if (!container) return;

    const handleFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      // Moving between items inside the menu is not leaving it.
      if (next instanceof Node && container.contains(next)) return;
      onClose();
    };

    container.addEventListener('focusout', handleFocusOut);
    return () => container.removeEventListener('focusout', handleFocusOut);
  }, [isOpen, onClose, containerRef]);

  useEffect(() => {
    if (!isOpen) return;

    const container = containerRef.current;
    const returnFocus = captureReturnFocus();

    // Fall back to the container when the menu has nothing focusable in it —
    // an empty notification popover, or one whose items have not arrived yet.
    // Leaving focus on the trigger would let Tab move behind the open popover.
    let target =
      container?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? container;
    target?.focus();

    // An item that loads after the menu opened (a lazily loaded "Add to
    // Task" row) can arrive ABOVE the one focus entered on, which left focus
    // on the second row (#4406). Until the reader moves, entry follows the
    // first item; any key or press in the menu is the reader's own move.
    let settled = false;
    const settle = () => {
      settled = true;
      observer?.disconnect();
    };
    const observer =
      container && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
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
            first.focus();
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
      applyReturnFocus(returnFocus, container);
    };
    // Keyed on `isOpen`, not on mount: these menus stay mounted and merely
    // render null while closed, so a mount-only effect would fire once against
    // an empty ref and never run again when the menu actually opened.
  }, [isOpen, containerRef]);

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
      const current = items.indexOf(
        document.activeElement as unknown as HTMLElement,
      );
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? items.length - 1
            : current < 0
              ? // Nothing inside the menu holds focus yet (the container does):
                // Down enters at the top, Up enters at the bottom.
                event.key === 'ArrowDown'
                ? 0
                : items.length - 1
              : // Wraps, which is what a menu does: the last row's Down is the
                // first row, not a dead key.
                (current +
                  (event.key === 'ArrowDown' ? 1 : -1) +
                  items.length) %
                items.length;
      items[next]?.focus();
    };

    container.addEventListener('keydown', onKeyDown);
    return () => container.removeEventListener('keydown', onKeyDown);
  }, [isOpen, containerRef]);

  return containerRef;
}
