import { flushSync } from 'react-dom';
import { prefersExpressiveMotion } from '../lib/reduced-motion';
import { routeSurfaceIdentity } from './route-identity';
import type { RouteHop, RouteTransitions } from './route-view-transition';
import { resolveViewFromPath } from './routing';

/**
 * Page transitions for Expressive motion: the held state and the view
 * transition behind `commitRouteChange` (route-view-transition.ts, which
 * explains the design). Fetched only once someone chooses Expressive, by
 * `loadComponentMotion` (lib/component-motion.ts), which installs
 * `routeTransitions` in the seam.
 */

/**
 * Present on the root only while a route transition runs, valued with its
 * direction. `view-transitions.css` names the route outlet and the dock from
 * it, so neither carries a `view-transition-name` (and the stacking context
 * one creates) outside a transition.
 */
const ROUTE_TRANSITION_ATTRIBUTE = 'data-route-transition';

/** Held work for a transition whose update callback has not run yet. */
let held: (() => void)[] | null = null;
/** The pathname of the page being left while work is held. */
let heldPathname: string | null = null;
let applying = 0;
let latest: ViewTransition | null = null;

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
    routeSurfaceIdentity(
      resolveViewFromPath(
        `${window.location.pathname}${window.location.search}`,
      ),
    )
  );
}

function canAnimate(hop: RouteHop): boolean {
  if (typeof document === 'undefined') return false;
  if (typeof document.startViewTransition !== 'function') return false;
  if (document.visibilityState === 'hidden') return false;
  if (!prefersExpressiveMotion()) return false;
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

/** `commitRouteChange` (route-view-transition.ts) once Expressive has loaded. */
function commit(apply: () => void, hop?: RouteHop): void {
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

export const routeTransitions: RouteTransitions = {
  commit,
  heldPathname: () => heldPathname,
  applying: () => applying > 0,
};
