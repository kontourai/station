import { flushSync } from 'react-dom';
import { prefersMotionTransitions } from '../lib/reduced-motion';
import { routeSurfaceIdentity } from './route-identity';
import { resolveViewFromPath } from './routing';

/**
 * Page transitions for the opt-in in Appearance (`motionTransitions`): one
 * seam that every committed route change passes through.
 *
 * A route change reaches React as a `navigationStore` notification (every
 * `useNavigation` reader, through `useSyncExternalStore`) plus a `popstate`
 * that App turns into its `currentView`. With the opt-in off — the default —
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
 * does without the opt-in: a cold page cross-fades to its skeleton, and the
 * skeleton gives way to the page through the ordinary `route-enter`.
 *
 * A browser without the View Transitions API (older WebKitGTK in the Linux
 * desktop shell) just navigates. A new hop while one animates starts a new
 * transition, which makes the browser skip the old one to its end state, so
 * rapid navigation never queues.
 */

export type RouteHopDirection = 'forward' | 'back';

export interface RouteHop {
  /** Path and query of the location being left. */
  from: string;
  /** Path and query of the location being entered. */
  to: string;
  direction: RouteHopDirection;
}

/**
 * Present on the root only while a route transition runs, valued with its
 * direction. `view-transitions.css` names the route outlet and the dock from
 * it, so neither carries a `view-transition-name` (and the stacking context
 * one creates) outside a transition.
 */
export const ROUTE_TRANSITION_ATTRIBUTE = 'data-route-transition';

/** Held work for a transition whose update callback has not run yet. */
let held: (() => void)[] | null = null;
/** The pathname of the page being left while work is held. */
let heldPathname: string | null = null;
let applying = 0;
let latest: ViewTransition | null = null;

/**
 * True while a route transition's update callback is rendering the arriving
 * page. The route surface reads it once, at mount, so a page that arrives
 * inside a transition skips the CSS `route-enter` the transition replaces.
 */
export function isApplyingRouteTransition(): boolean {
  return applying > 0;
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
  return heldPathname ?? window.location.pathname;
}

function parseHref(href: string): URL | null {
  try {
    return new URL(href, 'http://station.invalid');
  } catch {
    return null;
  }
}

function pathAndQuery(href: string): string {
  const url = parseHref(href);
  return url ? `${url.pathname}${url.search}` : href;
}

function changesPage(hop: RouteHop): boolean {
  return (
    routeSurfaceIdentity(resolveViewFromPath(pathAndQuery(hop.from))) !==
    routeSurfaceIdentity(resolveViewFromPath(pathAndQuery(hop.to)))
  );
}

function canAnimate(hop: RouteHop): boolean {
  if (typeof document === 'undefined') return false;
  if (typeof document.startViewTransition !== 'function') return false;
  if (document.visibilityState === 'hidden') return false;
  if (!prefersMotionTransitions()) return false;
  // The open phone drawer is modal and inerts the shell (ProjectSidebar). It
  // overlays the outlet, and a captured outlet paints above everything that
  // is not itself captured, so the closing drawer would vanish under it.
  if (document.querySelector('.app__main[inert]')) return false;
  return changesPage(hop);
}

function runHeld(work: (() => void)[]): void {
  applying += 1;
  try {
    flushSync(() => {
      for (const apply of work) apply();
    });
  } finally {
    applying -= 1;
  }
}

/**
 * Applies `apply` — a store notification, App's location read — now, or
 * with the route transition that is waiting to capture the outgoing page.
 * Given a `hop` to a different page while the opt-in is on, starts that
 * transition. A replaced entry passes no hop: a redirect to a canonical
 * address is not a page the person chose, and animating it would skip the
 * transition that brought them there.
 */
export function commitRouteChange(apply: () => void, hop?: RouteHop): void {
  if (applying > 0) {
    apply();
    return;
  }
  if (held) {
    if (!held.includes(apply)) held.push(apply);
    return;
  }
  if (!hop || !canAnimate(hop)) {
    apply();
    return;
  }
  const work = [apply];
  const release = () => {
    if (held !== work) return;
    held = null;
    heldPathname = null;
  };
  held = work;
  heldPathname = parseHref(hop.from)?.pathname ?? null;
  const root = document.documentElement;
  root.setAttribute(ROUTE_TRANSITION_ATTRIBUTE, hop.direction);
  let transition: ViewTransition;
  try {
    transition = document.startViewTransition(() => {
      release();
      runHeld(work);
    });
  } catch {
    release();
    root.removeAttribute(ROUTE_TRANSITION_ATTRIBUTE);
    runHeld(work);
    return;
  }
  latest = transition;
  // A skipped transition (a newer hop, a hidden document) rejects `ready`;
  // its update callback still runs, so nothing is lost.
  transition.ready.catch(() => {});
  transition.finished
    .catch(() => {})
    .finally(() => {
      if (latest !== transition) return;
      latest = null;
      root.removeAttribute(ROUTE_TRANSITION_ATTRIBUTE);
    });
}
