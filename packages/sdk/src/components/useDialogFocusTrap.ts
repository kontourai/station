import {
  captureReturnFocus,
  enterDismissLayer,
  handleSurfaceKey,
  restoreReturnFocus,
  tabStops,
} from '@kontourai/station-shared/return-focus';
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Focus management for the SDK's `aria-modal="true"` surfaces.
 *
 * `aria-modal` tells assistive technology to ignore everything outside the
 * dialog's subtree. A dialog that sets it without moving focus inside therefore
 * *removes* the trigger from the AT's reachable tree while leaving focus on it
 * — strictly worse than the plain `<div>` it replaced. This hook supplies the
 * three things the attribute promises: focus moves in on open, Tab is trapped,
 * and focus returns to the trigger on close.
 *
 * The keyboard contract (Escape dismisses, Tab wraps) and the focus-return walk
 * are `@kontourai/station-shared/return-focus`'s, the same code the shell's
 * `ResponsiveDialogSurface` runs: restore the trigger, and when the trigger did
 * not survive the dialog's own action, fall back to the nearest surviving
 * ancestor. `document.body` is excluded on purpose, and focus another actor has
 * already claimed is left alone.
 */

export interface DialogFocusTrapOptions {
  /** Whether the dialog is currently rendered. The trap is inert when false. */
  active: boolean;
  /**
   * Escape handler, installed on `document` so it fires wherever focus sits
   * inside the dialog. Omit it when the surface already owns a working Escape
   * path of its own — two handlers mean two `onClose` calls.
   */
  onEscape?: () => void;
}

export function useDialogFocusTrap<T extends HTMLElement = HTMLDivElement>({
  active,
  onEscape,
}: DialogFocusTrapOptions): RefObject<T | null> {
  // `T | null` is what `useRef<T>(null)` actually returns, and since React 19's
  // types it is what `RefObject` reports. The old `RefObject<T>` claimed the
  // element is always attached — it is null before mount and after unmount, and
  // every consumer already guards `.current`. Compatible with the React 18
  // types too, where `RefObject<T>` was itself `{ current: T | null }`.
  const dialogRef = useRef<T>(null);
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  // The layer registers in a layout effect, which runs before any passive
  // effect in the same commit. A menu that mounts open inside this dialog
  // registers its own layer in a passive effect, so the dialog is always the
  // older layer and Escape reaches the menu first.
  const layerRef = useRef<ReturnType<typeof enterDismissLayer> | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const layer = enterDismissLayer();
    layerRef.current = layer;
    return () => {
      layer.leave();
      layerRef.current = null;
    };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    // Surfaces opened above this dialog in the same commit, such as a menu that
    // mounts open inside it, belong to their own layers: they are neither hidden
    // from the page nor pulled out of by this trap.
    const higherRoots = layerRef.current?.above() ?? [];
    const isInHigherLayer = (node: Node | null) =>
      node !== null && higherRoots.some((root) => root.contains(node));

    // Captured now, while the trigger's ancestors are all still attached: a
    // dialog action can detach the row the trigger lived on. Focus a higher layer
    // already holds is not the trigger.
    const returnFocusChain = isInHigherLayer(document.activeElement)
      ? []
      : captureReturnFocus();

    // Hide every branch outside the dialog from AT and from the pointer, so
    // `aria-modal` describes what the DOM actually does. Prior values are kept
    // so an already-inert host tree is restored, not clobbered.
    const inertedBackground: Array<{
      element: HTMLElement;
      inert: boolean;
      ariaHidden: string | null;
    }> = [];
    let activeBranch: HTMLElement | null = dialog;
    while (activeBranch?.parentElement) {
      const parent: HTMLElement = activeBranch.parentElement;
      for (const sibling of Array.from(parent.children)) {
        if (sibling === activeBranch || !(sibling instanceof HTMLElement)) {
          continue;
        }
        // A branch that holds a higher layer stays reachable: hiding it would
        // take focus from, and so close, a menu that opened with this dialog.
        if (higherRoots.some((root) => sibling.contains(root))) continue;
        inertedBackground.push({
          element: sibling,
          inert: sibling.inert,
          ariaHidden: sibling.getAttribute('aria-hidden'),
        });
        sibling.inert = true;
        sibling.setAttribute('aria-hidden', 'true');
      }
      activeBranch = parent;
      if (parent === document.body) break;
    }

    const focusTimer = window.setTimeout(() => {
      // Entry focus goes to the dialog unless a higher layer already holds it.
      if (isInHigherLayer(document.activeElement)) return;
      tabStops(dialogRef.current, { requireLayout: true })[0]?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      handleSurfaceKey(event, {
        container: dialogRef.current,
        onEscape: onEscapeRef.current,
        canDismiss: () => layerRef.current?.isTop() ?? true,
        requireLayout: true,
      });
    };
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      for (const { element, inert, ariaHidden } of inertedBackground) {
        element.inert = inert;
        if (ariaHidden === null) element.removeAttribute('aria-hidden');
        else element.setAttribute('aria-hidden', ariaHidden);
      }
      // Deferred on purpose (station#1245): un-setting `inert` above is
      // synchronous in the DOM but a browser only re-admits those nodes to the
      // focus order on the next frame, so a synchronous restore walks a tree
      // that still refuses focus and runs out. `restoreReturnFocus` waits a
      // frame. Do not "simplify" this.
      restoreReturnFocus(returnFocusChain, dialog);
    };
  }, [active]);

  return dialogRef;
}
