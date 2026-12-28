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
 * kind. A listbox is also open while a text field outside it is choosing from
 * it: a plain field that suggests people or commands has no `aria-expanded` to
 * set, so its `aria-activedescendant` says so. That counts only for an option
 * whose own list this is, from a field that is not marked closed and that
 * controls no other element instead. A persistent dialog, tooltip or listbox
 * nobody opened is no popup.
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
  // Text fields with a current choice; a tree or a grid also has one, but
  // that is a place in itself, not a list it opened. An input counts by the
  // types whose own role is textbox or searchbox, whatever role it was given.
  const TEXT_ROLES = ['combobox', 'textbox', 'searchbox'];
  const TEXT_TYPES = ['text', 'search', 'email', 'tel', 'url'];
  const choosing = Array.from(document.querySelectorAll('[aria-activedescendant]')).filter((field) =>
    (!field.matches('input') || TEXT_TYPES.includes(field.type)) &&
    (field.hasAttribute('role') ? TEXT_ROLES.includes(field.getAttribute('role')) : field.matches('input, textarea')) &&
    field.getAttribute('aria-expanded') !== 'false');
  const choosesFrom = (field, list) => {
    if (list.contains(field)) return false;
    const option = document.getElementById(field.getAttribute('aria-activedescendant'));
    if (!option || !option.matches('[role="option"]') || option.closest('[role="listbox"]') !== list) return false;
    // A field that names what it controls must name this list, or its frame.
    const names = ['aria-controls', 'aria-owns'].some((attribute) => (field.getAttribute(attribute) || '').trim() !== '');
    return !names || named(field, ['aria-controls', 'aria-owns']).some((target) => target.contains(list));
  };
  const isOpenPopup = (popup) => {
    if (popup.matches(':popover-open, dialog[open]')) return true;
    const kind = kindOf(popup);
    if (kind === 'listbox' && choosing.some((field) => choosesFrom(field, popup))) return true;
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
