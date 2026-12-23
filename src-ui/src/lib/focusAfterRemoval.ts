/** Rows that can leave a list while the keyboard is on one of them. */
const ROWS = '.notification-history__row, .attention-item';
const ROW_CONTROL = '.row-menu__trigger, button:not(:disabled), a[href]';

/**
 * Called while `row` is being removed. When it holds keyboard focus, focus
 * moves to the row that takes its place (or the one before it, or the page),
 * so the person carries on from there instead of from the top.
 */
export function keepFocusAfterRemoval(row: HTMLElement | null): void {
  if (!row?.contains(document.activeElement)) return;
  const scope =
    row.closest<HTMLElement>('[role="dialog"], main') ?? document.body;
  const rows = [...scope.querySelectorAll<HTMLElement>(ROWS)];
  const at = rows.indexOf(row);
  const neighbours = [
    ...rows.slice(at + 1),
    ...rows.slice(0, Math.max(at, 0)).reverse(),
  ];
  queueMicrotask(() => {
    // Something else took focus on purpose, such as a dialog.
    if (document.activeElement !== document.body) return;
    const next = neighbours.find((candidate) => candidate.isConnected);
    (next?.querySelector<HTMLElement>(ROW_CONTROL) ?? scope).focus();
  });
}
