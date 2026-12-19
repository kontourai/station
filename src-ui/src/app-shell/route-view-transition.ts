/**
 * Page transitions for Expressive motion in Appearance (`motion`): one
 * seam that every committed route change passes through.
 *
 * A route change reaches React as a `navigationStore` notification (every
 * `useNavigation` reader, through `useSyncExternalStore`) plus a `popstate`
 * that App turns into its `currentView`. Unless the person chose Expressive —
 * `commitRouteChange` runs both at once, exactly as before. With it on, a hop
 * to a different page surface starts `document.startViewTransition`, and the
 * notification, the `popstate` and every other store notification until the
 * browser has captured the outgoing page are held and then applied in ONE
 * `flushSync` inside the transition's update callback. The store's own state
 * and the URL still change synchronously; only the render waits, for the
 * one frame the browser needs to capture the old page.
 *
 * Why not React's `<ViewTransition>`: it animates only updates inside
 * `startTransition`, and a transition keeps an already-revealed Suspense
 * boundary on screen instead of showing its fallback. The route outlet's
 * boundary is one such boundary, so a cold chunk would leave the departing
 * page up — interactive, under the new URL — with no `RoutePendingSkeleton`
 * and no sidebar pending state, because both are published by the fallback
 * mounting. `useSyncExternalStore` updates also cannot be transitions, so
 * the sidebar, the header and App's own location reads would change ahead of
 * the page. The synchronous commit here keeps Suspense behaving exactly as it
 * does without Expressive: a cold page cross-fades to its skeleton, and the
 * skeleton gives way to the page through the ordinary `route-enter`.
 *
 * A browser without the View Transitions API (older WebKitGTK in the Linux
 * desktop shell) just navigates. A new hop while one animates starts a new
 * transition, which makes the browser skip the old one to its end state, so
 * rapid navigation never queues.
 *
 * This file is the seam, on the startup path. The held state and the
 * transition itself are `route-view-transition-start.ts`, which
 * `loadComponentMotion` (lib/component-motion.ts) fetches and installs here
 * once someone chooses Expressive; until then every change applies at once.
 */

export type RouteHopDirection = 'forward' | 'back';

/** A committed hop; the location being entered is the live one. */
export interface RouteHop {
  /** Path and query of the location being left. */
  from: string;
  direction: RouteHopDirection;
}

/** What `route-view-transition-start.ts` installs once Expressive loads. */
export interface RouteTransitions {
  commit(apply: () => void, hop?: RouteHop): void;
  /** The departing pathname while a hop is held for capture, else null. */
  heldPathname(): string | null;
  applying(): boolean;
}

let transitions: RouteTransitions | undefined;

export function setRouteTransitions(next: RouteTransitions): void {
  transitions = next;
}

/**
 * True while a route transition's update callback is rendering the arriving
 * page. The route surface reads it once, at mount, so a page that arrives
 * inside a transition skips the CSS `route-enter` the transition replaces.
 */
export function isApplyingRouteTransition(): boolean {
  return transitions?.applying() ?? false;
}

/**
 * The pathname the shell renders its route from. The URL changes the moment a
 * hop commits, but while the hop is held for capture the outgoing page is
 * still the one on screen, and App's `/` check must keep agreeing with it: a
 * region change made in the same press (Home placing itself in `main`) would
 * otherwise re-render App onto the arriving page before the browser captured
 * the departing one. Outside a held hop this is the live pathname.
 */
export function renderedLocationPathname(): string {
  return transitions?.heldPathname() ?? window.location.pathname;
}

/**
 * Applies `apply` — a store notification, App's location read — now, or
 * with the route transition that is waiting to capture the outgoing page.
 * Given a `hop` to a different page under Expressive motion, starts that
 * transition. A replaced entry passes no hop: a redirect to a canonical
 * address is not a page the person chose, and animating it would skip the
 * transition that brought them there.
 */
export function commitRouteChange(apply: () => void, hop?: RouteHop): void {
  if (transitions) transitions.commit(apply, hop);
  else apply();
}
