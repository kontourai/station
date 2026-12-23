import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { KeyedRow } from '../../components/notifications/inbox-lists';

export interface HeldRow<T> extends KeyedRow<T> {
  /** The source no longer lists it; the row keeps its place until released. */
  gone: boolean;
}

/**
 * The rows to show, given those already on screen. A row on screen keeps its
 * place, with fresh content, even after its source drops it. A row that is new
 * is only counted: adding it would move the buttons below it while somebody is
 * reading or about to press one.
 */
export function holdRows<T>(
  shown: readonly HeldRow<T>[],
  incoming: readonly KeyedRow<T>[],
): { rows: HeldRow<T>[]; waiting: number } {
  const next = new Map(incoming.map((row) => [row.key, row]));
  const rows = shown.map((row) => {
    const fresh = next.get(row.key);
    next.delete(row.key);
    return fresh ? { ...fresh, gone: false } : { ...row, gone: true };
  });
  return { rows, waiting: next.size };
}

/**
 * The same rows with the new ones in their places. A row its source dropped,
 * such as an answered request, still follows the row it stood under.
 */
export function admitRows<T>(
  shown: readonly HeldRow<T>[],
  incoming: readonly KeyedRow<T>[],
): HeldRow<T>[] {
  const rows: HeldRow<T>[] = incoming.map((row) => ({ ...row, gone: false }));
  const listed = new Set(incoming.map(({ key }) => key));
  shown.forEach((row, index) => {
    if (listed.has(row.key)) return;
    const above = shown[index - 1]?.key;
    const at = rows.findIndex(({ key }) => key === above) + 1;
    rows.splice(at, 0, { ...row, gone: true });
  });
  return rows;
}

const pageHidden = () => document.visibilityState === 'hidden';

/** How long after a touch or a scroll a finger is still likely to come back. */
const RECENT_TOUCH_MS = 5_000;
/** How often a waiting row asks whether the person has left the list. */
const RECHECK_MS = 1_000;

/**
 * Whether somebody is on the list right now, so that moving a row could put
 * another button under their finger or lose their place: they press, point at
 * or have focus in one of its rows, have scrolled down, or touched it a moment
 * ago. Someone who only waits at the top is not.
 */
export function useOnList(ref: RefObject<HTMLElement | null>) {
  const touched = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    const list = ref.current;
    if (!list) return;
    const onTouch = () => {
      touched.current = performance.now();
    };
    const events = ['pointerdown', 'touchmove', 'wheel', 'keydown'] as const;
    for (const event of events)
      list.addEventListener(event, onTouch, { passive: true });
    return () => {
      for (const event of events) list.removeEventListener(event, onTouch);
    };
  }, [ref]);
  return useCallback(() => {
    const list = ref.current;
    if (!list) return false;
    return (
      list.scrollTop > 0 ||
      performance.now() - touched.current < RECENT_TOUCH_MS ||
      list.contains(document.activeElement) ||
      list.querySelector(':is(article, li, a, button):hover') !== null
    );
  }, [ref]);
}

/**
 * Holds a list still while the person is on it (`holdRows`). Until `settled`,
 * the first reads are still coming in and every row shows. After that a new
 * row waits only while `onList` says so, and comes in once they have left.
 */
export function useHeldRows<T>(
  incoming: readonly KeyedRow<T>[],
  settled: boolean,
  onList: () => boolean,
) {
  const shown = useRef<{ rows: HeldRow<T>[]; release: number } | null>(null);
  const [release, setRelease] = useState(0);
  const [, recheck] = useState(0);
  const showNew = useCallback(() => setRelease((count) => count + 1), []);

  const all = {
    rows: incoming.map((row) => ({ ...row, gone: false })),
    waiting: 0,
  };
  const kept =
    shown.current?.release === release && !pageHidden()
      ? holdRows(shown.current.rows, incoming)
      : all;
  // Asked only when something new is there: a row that merely left its source
  // keeps its place either way.
  const held =
    kept.waiting > 0 && shown.current && !onList()
      ? { rows: admitRows(shown.current.rows, incoming), waiting: 0 }
      : kept;

  useEffect(() => {
    shown.current = settled ? { rows: held.rows, release } : null;
  });
  const waiting = held.waiting > 0;
  const latestOnList = useRef(onList);
  latestOnList.current = onList;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      if (!latestOnList.current()) recheck((count) => count + 1);
    }, RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [waiting]);
  useEffect(() => {
    const onChange = () => {
      if (pageHidden()) showNew();
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, [showNew]);

  return { ...held, showNew };
}
