import './Count.css';

/**
 * A number beside a label ("Chats 3"). `attention` is for a count that needs
 * the person, such as what is waiting on them; every other count is quiet.
 */
export function Count({
  value,
  attention = false,
  className,
}: {
  value: number | string;
  attention?: boolean;
  className?: string;
}) {
  return (
    <span
      className={['count-pill', attention && 'count-pill--attention', className]
        .filter(Boolean)
        .join(' ')}
    >
      {value}
    </span>
  );
}
