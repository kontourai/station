import { Count } from './Count';

/**
 * The one number a bar carries: at the bell, and at a phone chat's way back
 * when the chat covers the bell. The same count looks the same in both: calm,
 * and red only when something that failed is among it. Two characters at most,
 * so it never takes the bar's room; the button around it says the exact count
 * and the failure in words.
 */
export function BarCount({
  count,
  failed = false,
  beat = 0,
}: {
  count: number;
  failed?: boolean;
  /** Goes up by one for something new: a new key draws the number's one pulse. */
  beat?: number;
}) {
  return (
    <Count
      key={beat}
      className={beat > 0 ? 'count-pill--new' : undefined}
      attention={!failed}
      tone={failed ? 'danger' : undefined}
      aria-hidden
      value={count > 9 ? '9+' : count}
    />
  );
}
