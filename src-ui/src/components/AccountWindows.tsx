import type { EngineAccountUsageWindow } from '@kontourai/station-contracts/engine-accounts';
import { resetWords } from '../views/providers/provider-rows';
import { AllowanceMeter } from './AllowanceMeter';
import './AccountWindows.css';

/** "38" left in a window, as the provider reported it. */
function leftOf(usedPercent: number): number {
  return Math.min(100, Math.max(0, Math.round(100 - usedPercent)));
}

/**
 * Every window an account reports ("5-hour limit", "Weekly limit"), each as its
 * label, how much is left, one bar and when it resets. Two to a row while they
 * fit, one on a phone. It states each window and never a total, so the account
 * card on an engine's page and an account on a subscription's page read alike.
 */
export function AccountWindows({
  windows,
  now,
}: {
  windows: readonly EngineAccountUsageWindow[];
  /** The coarse clock the reset times are read against. */
  now: number;
}) {
  return (
    <ul className="account-windows">
      {windows.map((window) => {
        const left = leftOf(window.usedPercent);
        const reset = resetWords(window.resetsAt, now);
        return (
          <li key={window.id}>
            <span className="account-windows__label">{window.label}</span>
            <span className="account-windows__left">{left}% left</span>
            <AllowanceMeter left={left} label={window.label} />
            <span className="account-windows__reset">
              {reset
                ? reset.charAt(0).toUpperCase() + reset.slice(1)
                : 'No reset time reported'}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
