import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';

/** Rows that can leave a list while the keyboard is on one of them. */
const ROWS =
  '.notification-history__row, .attention-item, .need-row, .finished-row';
const ROW_CONTROL = '.row-menu__trigger, button:not(:disabled), a[href]';

/** Its menu is open: the focus is in the menu, which stands elsewhere. */
const OPEN_MENU = '.row-menu__trigger[aria-expanded="true"]';

/**
 * Called while `row` is being removed. When it holds keyboard focus, focus
 * moves to the row that takes its place, or the one before it, so the person
 * carries on from there. With no row left it goes to what held the list.
 */
export function keepFocusAfterRemoval(row: HTMLElement | null): void {
  if (!row) return;
  const menu = row.querySelector(OPEN_MENU) !== null;
  if (!menu && !row.contains(document.activeElement)) return;
  const list =
    row.closest<HTMLElement>('[role="dialog"], main') ?? document.body;
  const rows = [...list.querySelectorAll<HTMLElement>(ROWS)];
  const at = rows.indexOf(row);
  const neighbours = [
    ...rows.slice(at + 1),
    ...rows.slice(0, Math.max(at, 0)).reverse(),
  ].flatMap(
    (candidate) => candidate.querySelector<HTMLElement>(ROW_CONTROL) ?? [],
  );
  // A menu that closes with its row leaves the focus on the list.
  restoreReturnFocus(
    [...neighbours, ...captureReturnFocus(row).slice(1)],
    menu ? row.parentElement : row,
  );
}
