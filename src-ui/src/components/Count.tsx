import './Count.css';

/**
 * A number beside a label ("Chats 3"). Three looks:
 * - the pill (default) for a count beside a section label;
 * - `attention` for a count that needs the person, such as what is waiting on
 *   them;
 * - `quiet` for a row's own count in a list or nav: a plain faint numeral with
 *   no fill, so a column of rows is not a column of pills.
 */
export function Count({
  value,
  attention = false,
  quiet = false,
  tone,
  className,
  'aria-hidden': ariaHidden,
}: {
  value: number | string;
  attention?: boolean;
  quiet?: boolean;
  tone?: 'danger' | 'warning';
  className?: string;
  'aria-hidden'?: boolean;
}) {
  return (
    <span
      aria-hidden={ariaHidden}
      className={[
        'count-pill',
        attention && 'count-pill--attention',
        quiet && !attention && 'count-pill--quiet',
        tone && `count-pill--${tone}`,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {value}
    </span>
  );
}
