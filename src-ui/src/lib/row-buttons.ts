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
    const label =
      (box?.closest('label') ?? control).textContent?.trim() ||
      (control.getAttribute('aria-label') ?? '');
    // A title or accessible description can describe the whole row.
    const reason = control.dataset.disabledReason?.trim();
    return {
      key: `row-${index}`,
      label,
      disabled,
      disabledReason:
        disabled && reason && reason !== label ? reason : undefined,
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
