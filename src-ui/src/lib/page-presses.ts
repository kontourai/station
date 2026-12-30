import { initialStartupIsActive } from './startup-presentation';

/**
 * How many times the person has pressed the pointer or a key on the page, and
 * which press count each `?run=` link arrived at.
 *
 * A deep link's run takes focus only if the person has not used the page since
 * the link arrived. "Arrived" is the moment the router commits the link's URL
 * (see `noteLocationCommitted`, called by the navigation store), not the
 * moment a React tree renders it: a lazy route can render long after the URL
 * changed, and a press in between is the person using the page. This module is
 * imported by the router, so it is loaded and counting before any route is.
 *
 * Presses while the launch intro covers the app are not the person using the
 * page.
 */
let presses = 0;
let arrival: { link: string | null; at: number } | undefined;
let traversed = false;

function currentLink(): string | null {
  return new URLSearchParams(window.location.search).get('run');
}

/** Note the committed location: a changed link starts a new arrival now. */
export function noteLocationCommitted(): void {
  traversed = false;
  const link = currentLink();
  if (arrival && arrival.link === link) return;
  arrival = { link, at: presses };
}

/** The browser's Back or Forward brought the person to this location. */
export function arrivedByTraversal(): boolean {
  return traversed;
}

/** The current press count. */
export function pagePresses(): number {
  return presses;
}

/**
 * The press count as `link` was committed. A link this module never saw
 * committed (a page loaded straight onto it, or a test) arrives now.
 */
export function pressesAtArrival(link: string | null | undefined): number {
  if (arrival && arrival.link === (link ?? null)) return arrival.at;
  return presses;
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const count = () => {
    if (!initialStartupIsActive()) presses += 1;
  };
  document.addEventListener('pointerdown', count, true);
  document.addEventListener('keydown', count, true);
  // Back and Forward commit a location too (the store's own pushes dispatch
  // this as well, after noting the commit itself).
  window.addEventListener(
    'popstate',
    (event) => {
      noteLocationCommitted();
      traversed = event.isTrusted;
    },
    true,
  );
  noteLocationCommitted();
}
