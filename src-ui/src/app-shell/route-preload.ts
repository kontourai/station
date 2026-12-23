import { ROUTE_PRELOADS } from './AppViewContent';
import { onIdle } from './after-home-paint';
import { resolveViewFromPath } from './routing';

/**
 * Starts a destination's code before the press that opens it, so the first
 * visit renders like a return visit instead of showing the route placeholder
 * while the chunk downloads and evaluates.
 *
 * Only the sidebar imports this module, and only after Home has painted or on
 * a pointer or focus moving onto a row: nothing here may load before the Home
 * composer paints (the cold Home first-paint budget).
 *
 * A loader here is the one the route outlet renders through, so a warmed
 * module is the module the route asks for. A failed warm is forgotten and the
 * route's own boundary owns any failure when the person actually navigates.
 */
type Loader = () => Promise<unknown>;

// A failed warm is dropped: the route's own render imports again.
function preload(loaders: readonly Loader[]): Promise<void> {
  return Promise.all(loaders.map((load) => load().catch(() => {}))).then(
    () => {},
  );
}

export function preloadRoute(path: string): Promise<void> {
  return preload(ROUTE_PRELOADS[resolveViewFromPath(path).type] ?? []);
}

let warming = false;

/**
 * Warms each destination in turn and then the chat, once per page: the first
 * now (the caller has waited for an idle period), each later one in its own
 * idle period, so the chunks' evaluation never lands as one long task in front
 * of the person's next press. Skipped offline and when the browser asks to save
 * data; a pointer or focus on a row still warms that one destination.
 */
export function warmDestinations(): void {
  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean } }
  ).connection;
  if (warming || !navigator.onLine || connection?.saveData) return;
  warming = true;
  // In the sidebar's order.
  const destinations = Object.values(ROUTE_PRELOADS);
  const warm = (index: number) => {
    if (index < destinations.length)
      void preload(destinations[index]).then(() =>
        onIdle(() => warm(index + 1)),
      );
    else
      void import('./chat-preload').then(
        (m) => m.warmChat(),
        () => {},
      );
  };
  warm(0);
}
