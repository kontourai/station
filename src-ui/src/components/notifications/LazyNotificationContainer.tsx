import { LazyBoundary } from '../LazyBoundary';

// The toast stack and its approval choices draw only once something is in the
// store, and the store itself is eager (`ToastContext`), so nothing raised
// before this chunk arrives is lost. Keeping the stack out of the entry bundle
// holds the first-paint budget (`scripts/ui-bundle-budget.json`).
const loadNotificationContainer = () =>
  import('./NotificationContainer').then((module) => ({
    default: module.NotificationContainer,
  }));

export function LazyNotificationContainer() {
  return (
    <LazyBoundary
      load={loadNotificationContainer}
      pending={null}
      componentProps={{}}
    />
  );
}
