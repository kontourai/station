import type { EngineAccountUsageWindow } from '@kontourai/station-contracts/engine-accounts';
import { allowancePercent, percentLeft } from '../lib/accountAllowance';
import { formatDateTime, formatDuration } from '../utils/relativeTime';
import { AllowanceMeter } from './AllowanceMeter';
import { TimeGlyph } from './icons/Glyph';
import './AccountWindows.css';

function resetIn(ms: number) {
  if (ms < 60_000) return 'under a minute';
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 24) return formatDuration(ms, 'compact');
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

/** Keep each provider window separate, including limits specific to a model. */
export function AccountWindows({
  windows,
  now,
}: {
  windows: readonly EngineAccountUsageWindow[];
  now: number;
}) {
  return (
    <ul className="account-windows">
      {windows.map((window) => {
        const left = percentLeft(window.usedPercent);
        const leftText = `${allowancePercent(left)} left`;
        const reset = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
        return (
          <li key={window.id}>
            <div className="account-windows__summary">
              <span className="account-windows__label">{window.label}</span>
              <strong className="account-windows__left">{leftText}</strong>
            </div>
            <div className="account-windows__allowance">
              <AllowanceMeter
                left={left}
                leftText={leftText}
                label={window.label}
              />
              <span className="account-windows__reset">
                {reset > now ? (
                  <time
                    dateTime={window.resetsAt}
                    title={formatDateTime(reset)}
                  >
                    <TimeGlyph />
                    Resets in {resetIn(reset - now)}
                  </time>
                ) : Number.isFinite(reset) ? (
                  'Reset time passed'
                ) : (
                  'No reset time reported'
                )}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
