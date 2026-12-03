import './Count.css';

/**
 * A number beside a label ("Chats 3"). `attention` is for a count that needs
 * the person, such as what is waiting on them; every other count is quiet.
 */
export function Count({
  value,
  attention = false,
}: {
  value: number | string;
  attention?: boolean;
}) {
  return (
    <span
      className={attention ? 'count-pill count-pill--attention' : 'count-pill'}
    >
      {value}
    </span>
  );
}
