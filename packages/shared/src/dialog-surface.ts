import {
  captureReturnFocus,
  enterDismissLayer,
  FOCUSABLE_SELECTOR,
  handleSurfaceKey,
  restoreReturnFocus,
  wrapTabFocus,
} from '@kontourai/station-shared/return-focus';
import {
  responsiveVisualViewportStyle,
  visualViewportStore,
} from '@kontourai/station-shared/visual-viewport';

export const dialogBackdropClass = 'station-dialog-backdrop';

export function dialogPanelAttributes(titleId: string) {
  return {
    role: 'dialog',
    'aria-modal': true,
    'aria-labelledby': titleId,
    tabIndex: -1,
    className: 'station-dialog-panel',
  } as const;
}

type HiddenBranch = {
  count: number;
  inert: boolean;
  ariaHidden: string | null;
};
const hiddenBranches = new WeakMap<HTMLElement, HiddenBranch>();

function hideBranch(element: HTMLElement) {
  let hidden = hiddenBranches.get(element);
  if (!hidden) {
    hidden = {
      count: 0,
      inert: element.inert,
      ariaHidden: element.getAttribute('aria-hidden'),
    };
    hiddenBranches.set(element, hidden);
    element.inert = true;
    element.setAttribute('aria-hidden', 'true');
  }
  hidden.count++;
}

function revealBranch(element: HTMLElement) {
  const hidden = hiddenBranches.get(element);
  if (!hidden || --hidden.count > 0) return;
  hiddenBranches.delete(element);
  element.inert = hidden.inert;
  if (hidden.ariaHidden === null) element.removeAttribute('aria-hidden');
  else element.setAttribute('aria-hidden', hidden.ariaHidden);
}

function hideOutside(backdrop: HTMLElement, higherRoots: readonly Element[]) {
  const hidden: HTMLElement[] = [];
  for (
    let branch: HTMLElement | null = backdrop;
    branch && branch !== document.body;
    branch = branch.parentElement
  ) {
    for (const sibling of Array.from(branch.parentElement?.children ?? [])) {
      if (sibling === branch || !(sibling instanceof HTMLElement)) continue;
      if (higherRoots.some((root) => sibling.contains(root))) continue;
      hideBranch(sibling);
      hidden.push(sibling);
    }
  }
  return () => hidden.forEach(revealBranch);
}

interface DialogSurfaceOptions {
  backdrop: HTMLDivElement;
  panel: HTMLDivElement;
  onClose: () => void;
  returnFocusTarget?: HTMLElement | null;
}

/** One mount lifecycle for dialog frames rendered by the SDK and Connect. */
export function createDialogSurface() {
  let previousTarget: HTMLElement | null | undefined;
  let returnChain: HTMLElement[] = [];
  let restoreFrame: number | undefined;

  return function mount({
    backdrop,
    panel,
    onClose,
    returnFocusTarget,
  }: DialogSurfaceOptions) {
    const replaying =
      restoreFrame !== undefined && panel.contains(document.activeElement);
    if (restoreFrame !== undefined) cancelAnimationFrame(restoreFrame);
    const layer = enterDismissLayer(() => backdrop);
    const containsHigherLayer = (node: Node | null) =>
      node !== null && layer.above().some((root) => root.contains(node));
    if (!replaying || previousTarget !== returnFocusTarget) {
      returnChain =
        !returnFocusTarget && containsHigherLayer(document.activeElement)
          ? []
          : captureReturnFocus(returnFocusTarget);
      previousTarget = returnFocusTarget;
    }

    const controls = () =>
      Array.from(
        panel.querySelectorAll<HTMLElement>(
          `${FOCUSABLE_SELECTOR}, details > summary:first-of-type, [contenteditable="true"]`,
        ),
      ).filter(
        (element) =>
          element.tabIndex >= 0 &&
          element.getClientRects().length > 0 &&
          !element.closest('[inert], [hidden], [aria-hidden="true"]'),
      );
    if (
      !panel.contains(document.activeElement) &&
      !containsHigherLayer(document.activeElement)
    ) {
      for (const control of controls()) {
        control.focus();
        if (panel.contains(document.activeElement)) break;
      }
      if (!panel.contains(document.activeElement)) panel.focus();
    }
    const revealOutside = hideOutside(backdrop, layer.above());

    const viewport = visualViewportStore(window);
    const updateViewport = () => {
      for (const [property, value] of Object.entries(
        responsiveVisualViewportStyle(viewport.getSnapshot()),
      )) {
        backdrop.style.setProperty(property, value);
      }
    };
    const unsubscribe = viewport.subscribe(updateViewport);
    updateViewport();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        handleSurfaceKey(event, {
          container: panel,
          onEscape: onClose,
          canDismiss: layer.isTop,
        });
        return;
      }
      if (event.key !== 'Tab' || containsHigherLayer(document.activeElement))
        return;
      const stops = controls();
      if (wrapTabFocus(event, stops)) return;
      if (
        !stops.length ||
        document.activeElement === panel ||
        !panel.contains(document.activeElement)
      ) {
        event.preventDefault();
        (event.shiftKey
          ? (stops[stops.length - 1] ?? panel)
          : (stops[0] ?? panel)
        ).focus();
      }
    };
    const onBackdropClick = (event: MouseEvent) => {
      if (event.target === backdrop && layer.isTop()) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    backdrop.addEventListener('click', onBackdropClick);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      backdrop.removeEventListener('click', onBackdropClick);
      unsubscribe();
      layer.leave();
      revealOutside();
      // Restoration waits a frame for the browser to re-admit inert branches.
      restoreFrame = restoreReturnFocus(returnChain, backdrop);
    };
  };
}
