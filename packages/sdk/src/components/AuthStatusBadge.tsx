import { MS_PER_HOUR, MS_PER_MINUTE } from '@kontourai/station-contracts/time';
import { useCallback, useState } from 'react';
import { useAuth } from '../hooks';
import { ActionControl } from './ActionControl';
import './AuthStatusBadge.css';
import { PackageDialog } from './PackageDialog';

export function AuthStatusBadge({
  inline,
  expanded,
}: {
  inline?: boolean;
  expanded?: boolean;
}) {
  const { status, expiresAt, renew, isRenewing, provider } = useAuth();
  const [showConfirm, setShowConfirm] = useState(false);
  const closeConfirm = useCallback(() => setShowConfirm(false), []);
  if (status === 'loading') return null;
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
  const label =
    status === 'valid' || status === 'expiring' ? timeLeft() : status;

  const handleRenew = () => {
    setShowConfirm(false);
    renew();
  };

  const confirmModal = showConfirm && (
    <PackageDialog
      title="Renew Authentication"
      className="auth-renewal-dialog"
      onClose={closeConfirm}
      footer={
        <>
          <ActionControl
            type="button"
            onClick={() => setShowConfirm(false)}
            variant="secondary"
          >
            Cancel
          </ActionControl>
          <ActionControl
            type="button"
            onClick={handleRenew}
            disabled={isRenewing}
            variant="primary"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <title>Open terminal</title>
              <polyline points="4 17 10 11 4 5" />
              <line x1="12" y1="19" x2="20" y2="19" />
            </svg>
            Open Terminal
          </ActionControl>
        </>
      }
    >
      <p className="auth-renewal-description">
        This will attempt to renew your authentication.
        {provider ? ` Provider: ${provider}` : ''}
      </p>
    </PackageDialog>
  );

  if (expanded) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowConfirm(true)}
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
          🔐 {provider} —{' '}
          {isRenewing
            ? 'Renewing...'
            : status === 'valid' || status === 'expiring'
              ? `expires ${expiresAt?.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
              : status || 'click to renew'}
        </button>
        {confirmModal}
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
          onClick={(e) => {
            e.stopPropagation();
            setShowConfirm(true);
          }}
          title={
            status === 'valid'
              ? `Auth valid — ${timeLeft()} remaining`
              : 'Click to renew'
          }
        >
          {dot}
          <span>{label}</span>
        </button>
        {confirmModal}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowConfirm(true)}
        disabled={isRenewing}
        title={
          status === 'valid'
            ? `Auth valid — ${timeLeft()} remaining`
            : 'Click to renew authentication'
        }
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
      {confirmModal}
    </>
  );
}
