import {
  captureReturnFocus,
  enterDismissLayer,
  handleSurfaceKey,
  restoreReturnFocus,
  tabStops,
} from '@kontourai/station-shared/return-focus';
import {
  responsiveVisualViewportStyle,
  visualViewportStore,
} from '@kontourai/station-shared/visual-viewport';

export const dialogBackdropClass = 'station-dialog-backdrop';

export const dialogPanelClass = 'station-dialog-panel';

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

  let isolateBackground = () => {};

  function mount({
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

    const surface = {
      container: panel,
      onEscape: onClose,
      canDismiss: layer.isTop,
      requireLayout: true,
    };
    if (
      !panel.contains(document.activeElement) &&
      !containsHigherLayer(document.activeElement)
    ) {
      for (const control of tabStops(panel, surface)) {
        control.focus();
        if (panel.contains(document.activeElement)) break;
      }
      if (!panel.contains(document.activeElement)) panel.focus();
    }

    let revealOutside: (() => void) | undefined;
    isolateBackground = () => {
      revealOutside ??= hideOutside(backdrop, layer.above());
    };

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
      if (event.key === 'Tab' && containsHigherLayer(document.activeElement))
        return;
      handleSurfaceKey(event, surface);
    };
    const onBackdropPress = (event: MouseEvent) => {
      if (event.target !== backdrop || !layer.isTop()) return;
      // A nested backdrop sits inside the outer focusable panel. Keep the
      // press from focusing that panel before the inner dialog closes.
      if (event.type === 'pointerdown') event.preventDefault();
      else onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    backdrop.addEventListener('pointerdown', onBackdropPress);
    backdrop.addEventListener('click', onBackdropPress);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      backdrop.removeEventListener('pointerdown', onBackdropPress);
      backdrop.removeEventListener('click', onBackdropPress);
      unsubscribe();
      layer.leave();
      isolateBackground = () => {};
      revealOutside?.();
      // Restoration waits a frame for the browser to re-admit inert branches.
      restoreFrame = restoreReturnFocus(returnChain, backdrop);
    };
  }

  // Consumers isolate in a passive effect, after child menus have registered
  // their portals. The layout effect still captures focus and enters the layer.
  return { mount, isolateBackground: () => isolateBackground() };
}
