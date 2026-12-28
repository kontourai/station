import type { DockShellChrome } from '../../hooks/useDockShellChrome';

/**
 * Whether the dock is a button in the corner rather than a bar: closed, at the
 * bottom, off the phone, and not being dragged open.
 */
export function isClosedDockButton(
  chrome: Pick<
    DockShellChrome,
    | 'isMobile'
    | 'isDockOpen'
    | 'isCollapsedDragPreview'
    | 'effectiveDockSlotPlacement'
  >,
): boolean {
  return (
    !chrome.isMobile &&
    !chrome.isDockOpen &&
    !chrome.isCollapsedDragPreview &&
    chrome.effectiveDockSlotPlacement === 'bottom'
  );
}
