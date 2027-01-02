import type { ACPConnectionInfo } from '../../hooks/useACPConnections';

export const ACP_SLOW_LABEL = 'Slow to answer';
export const ACP_SLOW_DETAIL = 'Station will check again automatically.';

type ACPConnectionReadiness =
  | 'Checking'
  | typeof ACP_SLOW_LABEL
  | 'Ready'
  | 'Setup required'
  | 'Unavailable'
  | 'Off';

type ACPConnectionStatusTone =
  | 'ready'
  | 'checking'
  | 'setup-needed'
  | 'unavailable'
  | 'off';

type RecommendedAction = 'Enable' | 'Reconnect' | 'Connect again' | null;

export function getACPConnectionStatusView(conn: ACPConnectionInfo) {
  const isConnected = conn.status === 'available';
  const isConnecting = conn.status === 'probing';
  const isSlow = conn.status === 'slow';
  const isUnavailable = conn.status === 'unavailable';
  const isError = conn.status === 'error';
  const isDisconnected = conn.status === 'disconnected';
  const isPlugin = conn.source === 'plugin';
  const statusLabel: ACPConnectionReadiness = !conn.enabled
    ? 'Off'
    : isConnecting
      ? 'Checking'
      : isConnected
        ? 'Ready'
        : isSlow
          ? ACP_SLOW_LABEL
          : isUnavailable
            ? 'Setup required'
            : 'Unavailable';
  const recommendedAction: RecommendedAction = isPlugin
    ? null
    : !conn.enabled
      ? 'Enable'
      : isUnavailable || isSlow
        ? 'Connect again'
        : isError || isDisconnected || (!isConnected && !isConnecting)
          ? 'Reconnect'
          : null;
  const statusTone: ACPConnectionStatusTone =
    statusLabel === 'Ready'
      ? 'ready'
      : statusLabel === 'Checking'
        ? 'checking'
        : statusLabel === 'Setup required' || statusLabel === ACP_SLOW_LABEL
          ? 'setup-needed'
          : statusLabel === 'Unavailable'
            ? 'unavailable'
            : 'off';

  return {
    isConnected,
    isConnecting,
    isUnavailable,
    isSlow,
    isError,
    isDisconnected,
    isPlugin,
    statusLabel,
    statusTone,
    recommendedAction,
    // Kept for the details dialog, which still owns its own presentation.
    statusColor:
      statusTone === 'ready'
        ? 'var(--success-text)'
        : statusTone === 'checking'
          ? 'var(--accent-primary)'
          : statusTone === 'setup-needed'
            ? 'var(--warning-text)'
            : statusTone === 'unavailable'
              ? 'var(--error-text)'
              : 'var(--text-muted)',
  };
}
