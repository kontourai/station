import { Count } from './Count';
import './AtLeastCount.css';

/**
 * A count that is a lower bound: "≥ 12" to the eye (the sign is drawn) and
 * "at least 12" to a screen reader. The one renderer for every count read
 * from an `at-least` group, a group with more to load, or a list with gaps.
 */
export function AtLeastCount({ value }: { value: number }) {
  return (
    <>
      {/* Drawn, not typed: no bundled font carries U+2265. */}
      <svg
        className="at-least-count__sign"
        aria-hidden="true"
        width="0.8em"
        height="0.8em"
        viewBox="0 0 12 12"
      >
        <path
          d="M3 1.5 9 5 3 8.5M3 10.5h6"
          stroke="currentColor"
          strokeWidth="1.25"
          fill="none"
        />
      </svg>{' '}
      <Count value={value} aria-hidden />
      <span className="sr-only">at least {value}</span>
    </>
  );
}

/** An inventory count, exact or a lower bound, through the one renderer. */
export function InventoryCount({
  count,
}: {
  count: { kind: 'exact' | 'at-least'; value: number };
}) {
  return count.kind === 'exact' ? (
    <Count value={count.value} />
  ) : (
    <AtLeastCount value={count.value} />
  );
}
