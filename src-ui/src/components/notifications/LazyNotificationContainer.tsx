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
  () => import('./NotificationContainer'),
  () => true,
);

function loadNotificationContainer() {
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
      unavailable={(onRetry, gone) => (
        <NotificationsUnavailable
          request={openRequest}
          onRetry={onRetry}
          gone={gone}
        />
      )}
    />
  );
}

/**
 * Notices and approvals wait behind this, so it is never silent for long; it
 * goes by itself when the stack is here. Close lasts until the next ask for
 * the queue.
 */
function NotificationsUnavailable({
  request,
  onRetry,
  gone,
}: {
  request: number;
  onRetry: () => void;
  gone: boolean;
}) {
  const [closedAt, setClosedAt] = useState<number>();
  const own = useOwnFailure(true);
  if (closedAt === request || !own) return null;
  return (
    <LazyBoundaryError
      onRetry={onRetry}
      gone={gone}
      onClose={() => setClosedAt(request)}
      surface={{ id: 'notifications', label: 'notifications' }}
    />
  );
}
