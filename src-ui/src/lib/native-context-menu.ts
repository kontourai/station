const NON_TEXT_INPUTS = [
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]
  .map((type) => `:not([type="${type}"])`)
  .join('');

const NATIVE_MENU_TARGETS = [
  `input${NON_TEXT_INPUTS}`,
  'textarea',
  '[contenteditable]:not([contenteditable="false"])',
].join(', ');

interface PlatformMenuEvent {
  shiftKey: boolean;
  button: number;
  target: EventTarget | null;
  clientX: number;
  clientY: number;
}

export function isTouchContextMenu(event: MouseEvent) {
  const { pointerType } = event as Partial<PointerEvent>;
  return pointerType === 'touch' || pointerType === 'pen';
}

/**
 * Whether the press is on a link inside an item that leads somewhere else, so
 * the link's own menu (open in a new tab, copy the address) is the one meant.
 * The link that opens the item itself carries `data-item-link`: it is the item.
 */
export function onInnerLink(
  target: EventTarget | null,
  item: Element,
): boolean {
  const link = target instanceof Element ? target.closest('a[href]') : null;
  return (
    link !== null &&
    link !== item &&
    item.contains(link) &&
    !link.hasAttribute('data-item-link')
  );
}

/**
 * Whether a `contextmenu` belongs to the platform rather than to Station.
 *
 * One rule, read by the app-wide guard (`NativeContextMenuGuard`) and by every
 * control that opens its own menu (`useContextMenuGesture`), so a right-click
 * on selected text never opens a row's menu in one place and the system Copy
 * menu in another.
 *
 * - Shift held on a right-click: the deliberate escape hatch. It is how a
 *   nightly or dev build, which ships the WebView inspector, still reaches
 *   Inspect Element once the guard swallows the ordinary right-click. Only the
 *   mouse's right button (`button === 2`): Shift+F10 is the keyboard's own
 *   context-menu key on Windows and Linux, and must open Station's menu.
 * - A text-entry target: Cut, Copy, Paste, spelling and the input method live
 *   in the native menu, and Station has no replacement for them. A checkbox,
 *   radio, range or button input has none of those, so it is not one.
 * - A press ON the selected text: the user selected it and asked for the menu
 *   that acts on it (Copy, Look Up, Share). A menu with no pointer or no
 *   button (the keyboard's menu key, or Android re-showing its selection
 *   toolbar after a handle drag) acts on a selection inside its target.
 */
export function wantsNativeContextMenu(event: PlatformMenuEvent): boolean {
  if (event.shiftKey && event.button === 2) return true;
  const target = event.target;
  if (!(target instanceof Element)) return false;
  if (target.closest(NATIVE_MENU_TARGETS)) return true;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return false;
  // The keyboard's menu key has no pointer (engines report 0, 0): it acts on
  // the focus, so a selection anywhere in the target is the selection meant.
  // No button at all (-1) is the platform raising its own selection menu:
  // Android's WebView sends one when a selection-handle drag ends, at a point
  // just outside the selected text, and cancelling it hides the toolbar
  // (Copy, Share, Cite) until the next long-press.
  const pointless =
    event.button === -1 || (event.clientX === 0 && event.clientY === 0);
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index);
    if (pointless) {
      if (range.intersectsNode(target)) return true;
      continue;
    }
    // Geometry, not the DOM: a right-click on empty space in a container that
    // also holds a selection is not a request to copy it, and the native menu
    // there would bring Reload with it.
    for (const rect of Array.from(range.getClientRects())) {
      if (
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom
      )
        return true;
    }
  }
  return false;
}

/**
 * The controls an item already draws beside its `⋯` (`data-row-buttons`), as
 * menu rows: the same words, and choosing one presses the control. A right-click
 * lists them first, so the menu starts with what the row is for and never holds
 * only what the `⋯` folds away, such as Remove. `last` puts the primary, drawn
 * last, first. A control marked `data-danger` goes to the end with the others.
 */
export function rowButtons(group?: Element | null) {
  const controls = Array.from(
    group?.querySelectorAll<HTMLElement>(
      'button:not([aria-haspopup="menu"]), a[href], input[type="checkbox"]',
    ) ?? [],
  );
  if (group?.getAttribute('data-row-buttons') === 'last') controls.reverse();
  return controls.map((control, index) => {
    const box = control instanceof HTMLInputElement ? control : undefined;
    const disabled = control.matches(':disabled, [aria-disabled="true"]');
    const description = control.getAttribute('aria-describedby');
    const disabledReason = disabled
      ? description
          ?.split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent)
          .join(' ')
          .trim() ||
        control.title ||
        undefined
      : undefined;
    return {
      key: `row-${index}`,
      label:
        (box?.closest('label') ?? control).textContent?.trim() ||
        (control.getAttribute('aria-label') ?? ''),
      disabled,
      disabledReason,
      checked: box?.checked,
      tone: control.hasAttribute('data-danger')
        ? ('danger' as const)
        : undefined,
      onSelect: () => {
        if (
          control.isConnected &&
          !control.matches(':disabled, [aria-disabled="true"]')
        )
          control.click();
      },
    };
  });
}
