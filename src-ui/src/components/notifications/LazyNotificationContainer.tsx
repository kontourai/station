import { LazyBoundary, LazyBoundaryError } from '../LazyBoundary';
import './LazyNotificationContainer.css';

// The toast stack and its approval choices draw only once something is in the
// store, and the store itself is eager (`ToastContext`), so nothing raised
// before this chunk arrives is lost. Keeping the stack out of the entry bundle
// holds the first-paint budget (`scripts/ui-bundle-budget.json`).
const loadNotificationContainer = () =>
  import('./NotificationContainer').then((module) => ({
    default: module.NotificationContainer,
  }));

const NOTIFICATIONS_SURFACE = { id: 'notifications', label: 'notifications' };

export function LazyNotificationContainer() {
  return (
    <LazyBoundary
      load={loadNotificationContainer}
      pending={null}
      componentProps={{}}
      surface={NOTIFICATIONS_SURFACE}
      // Where the stack would stand, named for what failed. Retry imports
      // again, and the notices that waited in the eager store draw once.
      unavailable={(retry) => (
        <div className="notification-container-unavailable">
          <LazyBoundaryError onRetry={retry} surface={NOTIFICATIONS_SURFACE} />
        </div>
      )}
    />
  );
}
