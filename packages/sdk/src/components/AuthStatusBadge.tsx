import { appSignInWait } from '@kontourai/station-contracts/auth';
import { MS_PER_HOUR, MS_PER_MINUTE } from '@kontourai/station-contracts/time';
import { type MouseEvent, useState } from 'react';
import { useAuth } from '../hooks/context';
import type { AuthRenewalDialog } from './AuthRenewalDialog';
import './AuthStatusBadge.css';

export function AuthStatusBadge({
  inline,
  expanded,
}: {
  inline?: boolean;
  expanded?: boolean;
}) {
  const { status, expiresAt, renew, isRenewing, provider, checkAgain } =
    useAuth();
  const [confirmation, setConfirmation] = useState<{
    Dialog: typeof AuthRenewalDialog;
    trigger: HTMLButtonElement;
  } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const openConfirmation = (event: MouseEvent<HTMLButtonElement>) => {
    if (inline && !expanded) event.stopPropagation();
    const trigger = event.currentTarget;
    setLoadFailed(false);
    void import('./AuthRenewalDialog').then(
      ({ AuthRenewalDialog: Dialog }) => setConfirmation({ Dialog, trigger }),
      () => setLoadFailed(true),
    );
  };
  const closeConfirmation = () => setConfirmation(null);
  if (status === 'loading') return null;
  const waiting = appSignInWait({ status, provider });
  if (waiting)
    return (
      <span
        className={`auth-badge auth-badge--waiting auth-badge--${expanded ? 'expanded' : inline ? 'inline' : 'compact'}`}
      >
        <span role="status" className="auth-badge__waiting" title={waiting}>
          {waiting}
        </span>
        {status === 'no-answer' && checkAgain && (
          <button
            type="button"
            className="auth-badge__again"
            onClick={checkAgain}
          >
            Try again
          </button>
        )}
      </span>
    );
  if (!provider || provider === 'none') return null;

  const color =
    status === 'valid'
      ? '#22c55e'
      : status === 'expiring'
        ? '#f59e0b'
        : '#ef4444';

  const timeLeft = () => {
    if (!expiresAt) return '';
    const diff = expiresAt.getTime() - Date.now();
    if (diff <= 0) return 'expired';
    const h = Math.floor(diff / MS_PER_HOUR);
    const m = Math.floor((diff % MS_PER_HOUR) / MS_PER_MINUTE);
    return h > 0 ? `${h}h${m}m` : `${m}m`;
  };

  const dot = (
    <span className="auth-badge__dot" style={{ background: color }} />
  );
  const signedIn = status === 'valid' || status === 'expiring';
  const label = signedIn
    ? timeLeft() || 'Signed in'
    : status === 'expired'
      ? 'Sign-in expired'
      : 'Not signed in';
  const title =
    status === 'valid'
      ? `Signed in with ${provider}${expiresAt ? `, ${timeLeft()} left` : ''}`
      : `Renew the sign-in with ${provider}`;

  const dialog = confirmation && (
    <confirmation.Dialog
      provider={provider}
      isRenewing={isRenewing}
      onClose={closeConfirmation}
      onRenew={renew}
      returnFocusTarget={confirmation.trigger}
    />
  );
  const loadError = loadFailed && (
    <span role="status">
      Could not open authentication renewal. Reload and try again.
    </span>
  );

  if (expanded) {
    return (
      <>
        <button
          type="button"
          onClick={openConfirmation}
          disabled={isRenewing}
          className="auth-badge auth-badge--expanded"
          style={{
            background: `${color}15`,
            border: `1px solid ${color}30`,
            color,
            cursor: isRenewing ? 'wait' : 'pointer',
          }}
        >
          {isRenewing ? (
            <span
              className="auth-badge__spinner auth-badge__spinner--expanded"
              style={{ borderTopColor: color }}
            />
          ) : (
            dot
          )}
          {provider} ·{' '}
          {isRenewing
            ? 'Renewing…'
            : signedIn && expiresAt
              ? `Signed in until ${expiresAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
              : label}
        </button>
        {dialog}
        {loadError}
      </>
    );
  }

  if (inline) {
    return (
      <>
        <button
          type="button"
          className="auth-badge auth-badge--inline"
          style={{ color }}
          onClick={openConfirmation}
          title={title}
        >
          {dot}
          <span>{label}</span>
        </button>
        {dialog}
        {loadError}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={openConfirmation}
        disabled={isRenewing}
        title={title}
        className="auth-badge auth-badge--compact"
        style={{
          border: `1px solid ${color}30`,
          background: `${color}15`,
          cursor: isRenewing ? 'wait' : 'pointer',
        }}
      >
        {isRenewing ? (
          <span
            className="auth-badge__spinner auth-badge__spinner--compact"
            style={{ borderTopColor: color }}
          />
        ) : (
          dot
        )}
        <span style={{ color }}>{label}</span>
      </button>
      {dialog}
      {loadError}
    </>
  );
}
