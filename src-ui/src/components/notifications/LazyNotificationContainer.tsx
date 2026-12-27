import { useState } from 'react';
import { useNotificationHistory } from '../../contexts/ToastContext';
import { useOwnFailure } from '../../hooks/useOwnFailure';
import { retryableUiChunk } from '../../lib/retryableUiChunk';
import { LazyBoundary, LazyBoundaryError } from '../LazyBoundary';
import './LazyNotificationContainer.css';

// The toast stack draws only once something it shows is in the store, and the store itself is eager (`ToastContext`), so nothing raised
// before this chunk arrives is lost. Keeping the stack out of the entry bundle
// holds the first-paint budget (`scripts/ui-bundle-budget.json`).
const stack = retryableUiChunk(
  'NotificationContainer',
  () => import('./NotificationContainer'),
  () => true,
);

function loadNotificationContainer() {
  // LazyBoundary retries React's load. The browser may still remember the
  // failed module URL after the Station comes back.
  stack.resetFailure();
  return stack.load();
}

export function LazyNotificationContainer() {
  const history = useNotificationHistory();
  // Stay mounted after the first notice so the last dismissal can animate
  // and return keyboard focus even when the store is empty.
  const [started, setStarted] = useState(false);
  const newest = history
    .filter((item) => !item.dismissed && item.type !== 'tool-approval')
    .at(-1)?.id;
  if (!started) {
    if (!newest) return null;
    setStarted(true);
  }
  return (
    <LazyBoundary
      load={loadNotificationContainer}
      pending={null}
      componentProps={{}}
      unavailable={(onRetry) => (
        <NotificationsUnavailable newest={newest} onRetry={onRetry} />
      )}
    />
  );
}

/** Close lasts until there is another notice to show. */
function NotificationsUnavailable({
  newest = '',
  onRetry,
}: {
  newest?: string;
  onRetry: () => void;
}) {
  const [closedAt, setClosedAt] = useState<string>();
  const own = useOwnFailure(true);
  if (closedAt === newest || !own) return null;
  return (
    <LazyBoundaryError
      onRetry={onRetry}
      onClose={() => setClosedAt(newest)}
      surface={{ id: 'notifications', label: 'notifications' }}
    />
  );
}
