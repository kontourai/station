import type { PermissionTier } from '@kontourai/station-contracts/plugin';
import {
  describePermission,
  type ReviewedPermission,
  TIER_LABEL,
} from '../../core/permission-vocabulary';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { Button } from '../Button';
import { Dialog } from '../Dialog';

const TIER_STYLES: Record<
  PermissionTier,
  { color: string; bg: string; border: string }
> = {
  passive: {
    color: 'var(--success-text)',
    bg: 'var(--success-bg)',
    border: 'var(--success-border)',
  },
  active: {
    color: 'var(--warning-text)',
    bg: 'var(--warning-bg)',
    border: 'var(--warning-border)',
  },
  trusted: {
    color: 'var(--error-text)',
    bg: 'var(--error-bg)',
    border: 'var(--error-border)',
  },
};

export function PermissionRequestModal({
  request,
  onApprove,
  onDeny,
}: {
  request: {
    pluginName: string;
    displayName?: string;
    permissions: ReviewedPermission[];
    decisionOnly?: boolean;
    recovery?: boolean;
  };
  onApprove: () => void | Promise<void>;
  onDeny: () => void;
}) {
  useDecisionSurface('permission-request-modal');
  return (
    <Dialog
      title={
        request.recovery
          ? 'Recover this plugin?'
          : request.decisionOnly
            ? 'Install this plugin?'
            : 'Permission Request'
      }
      onClose={onDeny}
      closeLabel="Close permission request"
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onDeny}>
            Deny
          </Button>
          <Button onClick={onApprove}>
            {request.decisionOnly
              ? request.recovery
                ? 'Recover plugin'
                : 'Install'
              : request.permissions.some((p) => p.tier === 'trusted')
                ? 'Review trusted access'
                : 'Approve'}
          </Button>
        </>
      }
    >
      <p
        style={{
          margin: '0 0 1rem',
          fontSize: 'var(--st-body)',
          color: 'var(--text-secondary)',
        }}
      >
        <strong>{request.displayName || request.pluginName}</strong>
        {request.decisionOnly
          ? request.recovery
            ? ' has retained files awaiting activation. Recovery requires:'
            : ' has not been installed yet. Installing it requires:'
          : ' is requesting the following permissions:'}
      </p>

      <ul
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          listStyle: 'none',
          margin: '0 0 1.25rem',
          padding: 0,
        }}
      >
        {request.permissions.map((p) => {
          const style = TIER_STYLES[p.tier];
          return (
            <li
              key={`${p.dependency ?? ''}:${p.permission}`}
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border-primary)',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
              }}
            >
              <span
                style={{
                  fontSize: 'var(--st-label)',
                  fontWeight: 600,
                  padding: '2px 6px',
                  borderRadius: 4,
                  background: style.bg,
                  color: style.color,
                  border: `1px solid ${style.border}`,
                  // The widest tier sets the column, so the names line up.
                  minWidth: '4.75rem',
                  boxSizing: 'border-box',
                  textAlign: 'center',
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                }}
              >
                {TIER_LABEL[p.tier]}
              </span>
              <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <div style={{ fontSize: 'var(--st-body)', fontWeight: 500 }}>
                  {describePermission(p.permission)}
                </div>
                <div
                  style={{
                    fontSize: 'var(--st-label)',
                    color: 'var(--text-muted)',
                  }}
                >
                  {p.dependency && `Dependency ${p.dependency}: `}
                  <code style={{ fontFamily: 'var(--font-mono)' }}>
                    {p.permission}
                  </code>
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {request.permissions.some((p) => p.tier === 'trusted') && (
        <div
          style={{
            padding: '10px 12px',
            marginBottom: '1rem',
            borderRadius: 8,
            background: 'var(--error-bg)',
            border: '1px solid var(--error-border)',
            fontSize: 'var(--st-meta)',
            color: 'var(--error-text)',
          }}
        >
          Trusted permissions can run server-side code or modify Station
          behavior.{' '}
          {request.decisionOnly
            ? request.recovery
              ? 'This decision does not grant them; a separate host-owned review does, and plugin code can’t approve them.'
              : 'Installing does not grant them; they’re reviewed separately after install, and plugin code can’t approve them.'
            : 'Approval opens a separate, host-owned review page; plugin code can’t approve them.'}
        </div>
      )}
    </Dialog>
  );
}
