/** Escape then Tab skips the whole terminal, including its touch keys. */
export function moveFocus(root: HTMLElement, direction: 'next' | 'previous') {
  const doc = root.ownerDocument;
  const input = doc.activeElement;
  if (!(input instanceof HTMLElement) || !root.contains(input)) return;

  const scope = root.closest('dialog, [aria-modal="true"]') ?? doc;
  const controls = Array.from(
    scope.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, summary, [tabindex]',
    ),
  );
  if (direction === 'previous') controls.reverse();
  const start = controls.indexOf(input);
  // A docked terminal may be the last control in the document. Wrap once.
  for (let step = 1; step <= controls.length; step++) {
    const target = controls[(start + step) % controls.length];
    if (
      root.contains(target) ||
      target.tabIndex < 0 ||
      target.matches(':disabled') ||
      target.closest('[inert], [hidden], [aria-hidden="true"]')
    )
      continue;
    target.focus();
    // The browser may skip a hidden control or redirect focus into a dialog.
    if (doc.activeElement !== input) return;
  }
  input.blur();
}
