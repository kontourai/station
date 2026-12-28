import type { AttentionItem } from '@kontourai/station-contracts/attention';
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { InboxLists, KeyedRow } from './inbox-lists';

export interface HeldRow<T> extends KeyedRow<T> {
  /** The source no longer lists it; the row keeps its place until released. */
  gone: boolean;
}

/**
 * The rows to show, given those already on screen. A row on screen keeps its
 * place, with fresh content, even after its source drops it. A row that is new
 * is only counted: adding it would move the buttons below it while somebody is
 * reading or about to press one. `leavesAtOnce` names what is not kept.
 */
export function holdRows<T>(
  shown: readonly HeldRow<T>[],
  incoming: readonly KeyedRow<T>[],
  leavesAtOnce: (item: T) => boolean = () => false,
): { rows: HeldRow<T>[]; waiting: number } {
  const next = new Map(incoming.map((row) => [row.key, row]));
  const rows = shown.map((row) => {
    const fresh = next.get(row.key);
    next.delete(row.key);
    return fresh ? { ...fresh, gone: false } : { ...row, gone: true };
  });
  return {
    rows: rows.filter(({ gone, item }) => !(gone && leavesAtOnce(item))),
    waiting: next.size,
  };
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
 * ago, or an answer they typed is still in it. Someone who only waits at the
 * top is not.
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
      [...list.querySelectorAll('textarea')].some(({ value }) =>
        value.trim(),
      ) ||
      list.querySelector(':is(article, li, a, button):hover') !== null
    );
  }, [ref]);
}

/**
 * Holds a list still while the person is on it (`holdRows`). Until `settled`,
 * the first reads are still coming in and every row shows. After that a new
 * row waits, and one that is over stays, only while `onList` says so. The row
 * a link asked for never waits.
 */
export function useHeldRows<T>(
  incoming: readonly KeyedRow<T>[],
  settled: boolean,
  onList: () => boolean,
  linked?: string,
  leavesAtOnce?: (item: T) => boolean,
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
      ? holdRows(shown.current.rows, incoming, leavesAtOnce)
      : all;
  const stale = kept.waiting > 0 || kept.rows.some(({ gone }) => gone);
  const has = (rows: readonly { key: string }[]) =>
    rows.some(({ key }) => key === linked);
  const asked = linked !== undefined && has(incoming) && !has(kept.rows);
  const held = stale && (asked || !onList()) ? all : kept;

  useEffect(() => {
    shown.current = settled ? { rows: held.rows, release } : null;
  });
  const behind = held.waiting > 0 || held.rows.some(({ gone }) => gone);
  const latestOnList = useRef(onList);
  latestOnList.current = onList;
  useEffect(() => {
    if (!behind) return;
    const timer = window.setInterval(() => {
      if (!latestOnList.current()) recheck((count) => count + 1);
    }, RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [behind]);
  useEffect(() => {
    const onChange = () => {
      if (pageHidden()) showNew();
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, [showNew]);

  return { ...held, showNew };
}

/**
 * What needs the person leaves the page and the bell in the same step as their
 * number. Only a request stays under the person's hand, because its card then
 * says itself what became of it.
 */
export const leavesWithNumber = (
  entry: InboxLists['needsYou'][number]['item'],
): boolean => entry.kind !== 'request';

/**
 * What a held card says once nothing waits any more, instead of buttons that
 * can only be refused. A question or an approval reads its own exact state.
 */
export function overNotice(
  item: AttentionItem,
  gone: boolean,
): string | undefined {
  return gone &&
    item.kind !== 'approval' &&
    item.kind !== 'needs_input' &&
    item.kind !== 'review_pending'
    ? 'This no longer waits for you.'
    : undefined;
}
