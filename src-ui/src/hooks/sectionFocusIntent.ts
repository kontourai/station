/**
 * A route-backed dialog (New project) closes by travelling back to the page it
 * was opened from. When that page is a settings section, its view mounts anew
 * and moves focus to the section, which takes focus from the visible control the
 * dialog is returning it to.
 *
 * The dialog records one intent for that one return: "the page at this location
 * is being returned to, leave focus where the dialog puts it". It is not a timer.
 * It holds for that location, however many times the view tries to focus its
 * section while it settles (its section list loading re-runs the mount effect),
 * and it ends the moment anything else happens: Back, Forward or a link to
 * another location, a person choosing a section, or the view unmounting. So any
 * other navigation reaches its section with its focus, however soon it comes.
 */
let intendedReturn: string | null = null;

type Where = { pathname: string; search: string };

/** The location a section view is shown at: its path and its section. */
export function sectionLocationKey(location: Where): string {
  const section = new URLSearchParams(location.search).get('section') ?? '';
  return `${location.pathname}#${section}`;
}

/** The dialog is about to travel back to `target`. */
export function expectReturnTo(target: Where) {
  intendedReturn = sectionLocationKey(target);
}

/** True while `location` is the return the dialog announced. */
export function returnIntentHolds(location: Where): boolean {
  return (
    intendedReturn !== null && intendedReturn === sectionLocationKey(location)
  );
}

/** Navigation that is not that return ends the intent. */
export function dropReturnIntentUnlessAt(location: Where): void {
  if (
    intendedReturn !== null &&
    intendedReturn !== sectionLocationKey(location)
  )
    intendedReturn = null;
}

export function dropReturnIntent(): void {
  intendedReturn = null;
}

/**
 * A launcher on a page that leaves with the route it opens (a card on Home)
 * names itself when it is pressed, because by the time the route's own
 * component renders (behind a suspended dialog) the card is already gone.
 * The route reads the name, and focus goes to the control carrying the same
 * `data-return-key` once the page is drawn again.
 */
let openerKey: string | null = null;

/**
 * The phone drawer's launchers leave with the drawer, so they name the header's
 * menu button, the one control that survives, as where focus comes back to.
 */
export const MOBILE_NAVIGATION_RETURN_KEY = 'mobile-navigation';

export function rememberOpener(key: string): void {
  openerKey = key;
}

export function peekOpener(): string | null {
  return openerKey;
}

export function forgetOpener(): void {
  openerKey = null;
}
