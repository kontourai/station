import { type RefObject, useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Keeps the phone's Chats list still while a selection starts or ends.
 *
 * A hold starts it with the finger still on the row, so a row that moves is a
 * row the person can miss. The styles keep each chat's height and the list's
 * room; this keeps the rest. A Task that asks something loses its buttons
 * while choosing, so its row keeps the height it had; and the row the person
 * holds (or else the first in view) stays where it was whatever else changed.
 *
 * Call what it returns just before the change, with the held row's id.
 */
export function useSelectionHoldsStill(
  listRef: RefObject<HTMLElement | null>,
  selecting: boolean,
) {
  const before = useRef<{
    held: string | undefined;
    rows: Map<string, { top: number; height: number }>;
  } | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    const from = before.current;
    before.current = null;
    if (!list || !from) return;
    const after = rowsOf(list).map((row) => ({
      row,
      height: row.getBoundingClientRect().height,
      was: from.rows.get(row.dataset.rowKey ?? ''),
    }));
    for (const { row, height, was } of after)
      row.style.minHeight =
        selecting && was && height < was.height ? `${was.height}px` : '';
    const held = after.find(({ row }) => row.dataset.rowKey === from.held);
    if (held?.was)
      list.scrollTop += held.row.getBoundingClientRect().top - held.was.top;
  }, [selecting, listRef]);
  useLayoutEffect(() => {
    if (selecting && listRef.current) keepTitleLines(listRef.current);
  });
  return useCallback(
    (heldId?: string) => {
      const list = listRef.current;
      if (!list) return;
      const listTop = list.getBoundingClientRect().top;
      const rows = new Map(
        rowsOf(list).map((row) => {
          const { top, height } = row.getBoundingClientRect();
          return [row.dataset.rowKey ?? '', { top, height }] as const;
        }),
      );
      const firstInView = [...rows].find(
        ([, { top, height }]) => top + height > listTop,
      );
      before.current = { held: heldId ?? firstInView?.[0], rows };
    },
    [listRef],
  );
}

const rowsOf = (list: HTMLElement) => [
  ...list.querySelectorAll<HTMLElement>('[data-row-key]'),
];

/**
 * A title beside its selection box keeps the lines it had without one, and
 * ends in an ellipsis where it no longer fits. Its room is the stylesheet's;
 * only the count of lines, which an ellipsis needs, has to be read.
 */
function keepTitleLines(list: HTMLElement) {
  const titles = [
    ...list.querySelectorAll<HTMLElement>('.inbox-row__title[data-title]'),
  ].map((title) => ({
    title,
    lines: Math.round(
      title.clientHeight /
        Number.parseFloat(getComputedStyle(title).lineHeight),
    ),
  }));
  for (const { title, lines } of titles)
    title.style.setProperty('--inbox-row-title-lines', String(lines || 1));
}
