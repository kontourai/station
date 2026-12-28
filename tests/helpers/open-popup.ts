/**
 * Page-side source for telling an open popup from a persistent surface with a
 * popup's role, shared by the Gallery's bar and overlap checks.
 *
 * A popup counts only while it is open. A native popover or non-modal
 * `<dialog>` carries its own open state. Otherwise the popup (by role, or
 * Station's anchored menu, which sets `data-surface="menu"` only while open)
 * needs a trigger outside it whose `aria-expanded` is true and that names it
 * by `aria-controls`, `aria-owns` or `aria-describedby`, or, when that
 * trigger controls nothing on the page, whose `aria-haspopup` is the popup's
 * kind. A listbox is also open while a field outside it points at one of its
 * options (`aria-activedescendant`): a plain text field that suggests people
 * or commands has no `aria-expanded` to set. A persistent dialog, tooltip or
 * listbox nobody opened is no popup.
 */
export const OPEN_POPUP_SOURCE = `
  const POPUP = ':popover-open, dialog[open], [role="menu"], [role="listbox"], [role="tooltip"], [role="dialog"], [role="alertdialog"], [data-surface="menu"]';
  // Its role names its kind; an anchored menu panel with no popup role of
  // its own (role="presentation") is a menu.
  const kindOf = (popup) =>
    popup.matches('[role="dialog"], [role="alertdialog"]') ? 'dialog'
      : popup.matches('[role="listbox"]') ? 'listbox'
      : popup.matches('[role="menu"], [data-surface="menu"]:not([role="tooltip"])') ? 'menu' : null;
  const named = (trigger, attributes) => attributes
    .flatMap((attribute) => (trigger.getAttribute(attribute) || '').split(/\\s+/))
    .filter(Boolean).map((id) => document.getElementById(id)).filter(Boolean);
  const triggers = Array.from(document.querySelectorAll('[aria-expanded="true"]'));
  const choosing = Array.from(document.querySelectorAll('[aria-activedescendant]'));
  const isOpenPopup = (popup) => {
    if (popup.matches(':popover-open, dialog[open]')) return true;
    const kind = kindOf(popup);
    if (kind === 'listbox' && choosing.some((field) => !popup.contains(field) &&
        named(field, ['aria-activedescendant']).some((option) => popup.contains(option)))) return true;
    return triggers.some((trigger) => {
      if (popup.contains(trigger)) return false;
      const controls = named(trigger, ['aria-controls', 'aria-owns']);
      const linked = [...controls, ...named(trigger, ['aria-describedby'])];
      if (linked.some((target) => target === popup || popup.contains(target) || target.contains(popup))) return true;
      const haspopup = trigger.getAttribute('aria-haspopup');
      return kind !== null && controls.length === 0 && haspopup !== null &&
        (haspopup === 'true' ? 'menu' : haspopup) === kind;
    });
  };
  // The innermost open popup around an element, of the given kind if any.
  const openPopupAround = (element, kind) => {
    for (let popup = element.closest(POPUP); popup; popup = popup.parentElement && popup.parentElement.closest(POPUP))
      if ((!kind || kindOf(popup) === kind) && isOpenPopup(popup)) return popup;
    return null;
  };
`;
