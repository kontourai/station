import { useEffect, useState } from 'react';
import { useNotificationHistory } from '../../contexts/ToastContext';
import { useOwnFailure } from '../../hooks/useOwnFailure';
import { retryableUiChunk } from '../../lib/retryableUiChunk';
import { LazyBoundary, LazyBoundaryError } from '../LazyBoundary';
import { OPEN_APPROVAL_QUEUE_EVENT } from '../status/approvalReveal';
import './LazyNotificationContainer.css';

// The toast stack and its approval choices draw only once something is in the
// store, and the store itself is eager (`ToastContext`), so nothing raised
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
  // A chat can ask for the queue while the stack is loading or awaiting Retry.
  const [openRequest, setOpenRequest] = useState(0);
  useEffect(() => {
    const open = () => setOpenRequest((request) => request + 1);
    window.addEventListener(OPEN_APPROVAL_QUEUE_EVENT, open);
    return () => window.removeEventListener(OPEN_APPROVAL_QUEUE_EVENT, open);
  }, []);
  // Stay mounted after the first notice so the last dismissal can animate
  // and return keyboard focus even when the store is empty.
  const [started, setStarted] = useState(false);
  if (!started) {
    if (!history.some((item) => !item.dismissed)) return null;
    setStarted(true);
  }
  return (
    <LazyBoundary
      load={loadNotificationContainer}
      pending={null}
      componentProps={{ openRequest }}
      unavailable={(onRetry) => (
        <NotificationsUnavailable request={openRequest} onRetry={onRetry} />
      )}
    />
  );
}

/** Close lasts until the next ask for the queue. */
function NotificationsUnavailable({
  request,
  onRetry,
}: {
  request: number;
  onRetry: () => void;
}) {
  const [closedAt, setClosedAt] = useState<number>();
  const own = useOwnFailure(true);
  if (closedAt === request || !own) return null;
  return (
    <LazyBoundaryError
      onRetry={onRetry}
      onClose={() => setClosedAt(request)}
      surface={{ id: 'notifications', label: 'notifications' }}
    />
  );
}
