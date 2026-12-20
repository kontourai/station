import { Skeleton, SkeletonList } from '../components/state';

/**
 * Layout-shaped placeholder rendered in place of `AppViewContent` at `/`
 * while `resolveHomeSurface` is still `pending` (#223) — never a bare
 * spinner, and never `AppViewContent` with a guessed `currentView`, so
 * `NewProjectModal` cannot flash on-screen while restore is still in flight.
 * This is an inline content state, not shell chrome.
 *
 * It takes Home's own column (`.home-view`) and leads with the composer's
 * place, so Home replaces it without the page jumping sideways or down.
 */
export function HomeRoutePendingSkeleton() {
  return (
    <div
      className="home-route-skeleton"
      role="status"
      aria-busy="true"
      aria-label="Loading your workspace"
    >
      <div className="home-route-skeleton__start">
        <Skeleton variant="line" className="home-route-skeleton__title" />
        <Skeleton variant="block" className="home-route-skeleton__composer" />
      </div>
      <SkeletonList count={4} announce={false} />
    </div>
  );
}
