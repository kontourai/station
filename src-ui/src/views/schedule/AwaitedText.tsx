import './AwaitedText.css';

/**
 * Words that are on their way, in the place they will take: the likely text,
 * drawn as bars. So it wraps as the text will, and nothing below it moves when
 * the answer comes. It is drawn by the style alone, because it is no answer
 * yet: neither a screen reader nor a search in the page finds it.
 */
export function AwaitedText({
  label,
  likely,
}: {
  /** What a screen reader hears while it waits; none where another says it. */
  label?: string;
  likely: string;
}) {
  const bars = (
    <span className="awaited-text" aria-hidden="true" data-likely={likely} />
  );
  return label ? (
    <span role="status" aria-busy="true" aria-label={label}>
      {bars}
    </span>
  ) : (
    bars
  );
}
