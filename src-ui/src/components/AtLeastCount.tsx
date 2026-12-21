import { Count } from './Count';

/**
 * A count that is a lower bound: "≥ 12" to the eye, "at least 12" to a
 * screen reader. The one renderer for every count read from an `at-least`
 * group, a group with more to load, or a list with gaps.
 */
export function AtLeastCount({ value }: { value: number }) {
  return (
    <>
      <span aria-hidden="true">≥ </span>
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
