import { useEffect, useRef, useState } from 'react';

export interface IncomingRow<T> {
  key: string;
  item: T;
}

export interface HeldRow<T> extends IncomingRow<T> {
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
  incoming: readonly IncomingRow<T>[],
): { rows: HeldRow<T>[]; waiting: number } {
  const next = new Map(incoming.map((row) => [row.key, row]));
  const rows = shown.map((row) => {
    const fresh = next.get(row.key);
    next.delete(row.key);
    return fresh ? { ...fresh, gone: false } : { ...row, gone: true };
  });
  return { rows, waiting: next.size };
}

const pageHidden = () => document.visibilityState === 'hidden';

/**
 * Holds a list still while the person is on the page (`holdRows`). Until
 * `settled`, the first reads are still coming in and every row shows. After
 * that a new row waits for `showNew`, or for the page to be out of sight.
 */
export function useHeldRows<T>(
  incoming: readonly IncomingRow<T>[],
  settled: boolean,
) {
  const shown = useRef<{ rows: HeldRow<T>[]; release: number } | null>(null);
  const [release, setRelease] = useState(0);
  const showNew = () => setRelease((count) => count + 1);

  const held =
    shown.current?.release === release && !pageHidden()
      ? holdRows(shown.current.rows, incoming)
      : {
          rows: incoming.map((row) => ({ ...row, gone: false })),
          waiting: 0,
        };

  useEffect(() => {
    shown.current = settled ? { rows: held.rows, release } : null;
  });
  useEffect(() => {
    const onChange = () => {
      if (pageHidden()) setRelease((count) => count + 1);
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  return { ...held, showNew };
}
