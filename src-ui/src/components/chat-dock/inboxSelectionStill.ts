import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';

/**
 * Keeps the phone's Chats list still while a selection starts or ends.
 *
 * A hold starts it with the finger still on the row, so a row that moves is a
 * row the person can miss. The styles keep each chat's height and the list's
 * room, and what a row asks rests in its place; this keeps the rest. A row
 * that would still get lower keeps the height it had; and the row the person
 * holds (or else the first in view) stays where it was whatever else changed.
 *
 * One thing may move, once nothing can be pressed by it: the selection bar can
 * arrive over the very row that is held, down in New chat's strip. When the
 * finger has lifted, the list scrolls just far enough to show that row. The
 * lift itself presses nothing in the bar: `guardHold` takes its click.
 *
 * Call what it returns just before the change, with the held row's id.
 */
export function useSelectionHoldsStill(
  listRef: RefObject<HTMLElement | null>,
  selecting: boolean,
) {
  const before = useRef<{
    held: string | undefined;
    /** Only a row a person holds; not one that merely stays in place. */
    pressed: string | undefined;
    rows: Map<string, { top: number; height: number }>;
  } | null>(null);
  const showOnceLifted = useOnceLifted();
  const stillSelecting = useRef(selecting);
  stillSelecting.current = selecting;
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
    if (selecting && from.pressed) {
      showOnceLifted(() => {
        // Ended before the lift, there is no bar and nothing to show.
        if (stillSelecting.current) showWhole(list, from.pressed);
      });
    }
  }, [selecting, listRef, showOnceLifted]);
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
      before.current = {
        held: heldId ?? firstInView?.[0],
        pressed: heldId,
        rows,
      };
    },
    [listRef],
  );
}

/** After the lift, the click it may still make has come and gone. */
const AFTER_LIFT_MS = 60;

/**
 * Runs what it is given once no finger or button is down, or at once when
 * none is (a selection begun from the keyboard). A finger's pointer events end
 * when the platform takes its press over, so a finger is followed by its
 * touches. Those end at the element it went down on, also when that has left
 * the page, so they are listened for there and not only at the window.
 */
function useOnceLifted() {
  const down = useRef(false);
  const waiting = useRef<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const options = { capture: true, passive: true };
    const touchEnds = ['touchend', 'touchcancel'];
    const press = (event: Event) => {
      if (event instanceof PointerEvent && event.pointerType === 'touch')
        return;
      down.current = true;
      if (event.type === 'touchstart')
        for (const type of touchEnds)
          event.target?.addEventListener(type, lift, options);
    };
    const lift = (event: Event) => {
      if (event instanceof PointerEvent && event.pointerType === 'touch')
        return;
      if (event.currentTarget !== window)
        for (const type of touchEnds)
          event.currentTarget?.removeEventListener(type, lift, options);
      if ('touches' in event && (event as TouchEvent).touches.length > 0)
        return;
      down.current = false;
      const run = waiting.current;
      waiting.current = null;
      if (run) timer.current = setTimeout(run, AFTER_LIFT_MS);
    };
    for (const type of ['pointerdown', 'touchstart'])
      window.addEventListener(type, press, options);
    const ends = ['pointerup', 'pointercancel', ...touchEnds];
    for (const type of ends) window.addEventListener(type, lift, options);
    return () => {
      clearTimeout(timer.current);
      waiting.current = null;
      for (const type of ['pointerdown', 'touchstart'])
        window.removeEventListener(type, press, options);
      for (const type of ends) window.removeEventListener(type, lift, options);
    };
  }, []);
  return useCallback((run: () => void) => {
    if (down.current) waiting.current = run;
    else run();
  }, []);
}

/** Scrolls only by what the list's end, now above the bar, cuts off the row. */
function showWhole(list: HTMLElement, id: string | undefined) {
  const row = rowsOf(list).find(({ dataset }) => dataset.rowKey === id);
  if (!row) return;
  const covered =
    row.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
  if (covered > 0) list.scrollTop += Math.ceil(covered);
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
