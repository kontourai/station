/**
 * A route-backed dialog (New project) closes by travelling back to the page it
 * was opened from. When that page is a settings section, its view mounts anew
 * and moves focus to the section, which takes focus from the visible control the
 * dialog is returning it to.
 *
 * The dialog records one intent for that one return: "the page at this location
 * is being returned to, leave focus where the dialog puts it". The settings view
 * consumes it on its first section-focus attempt at that location. It is not a
 * timer. Anything else that reaches a section (Back, Forward, a link, choosing a
 * section) finds no intent for its location and keeps its section focus, however
 * soon it comes.
 */
let intendedReturn: string | null = null;

/** The location a section view is shown at: its path and its section. */
export function sectionLocationKey(location: {
  pathname: string;
  search: string;
}): string {
  const section = new URLSearchParams(location.search).get('section') ?? '';
  return `${location.pathname}#${section}`;
}

/** The dialog is about to travel back to `target`. */
export function expectReturnTo(target: { pathname: string; search: string }) {
  intendedReturn = sectionLocationKey(target);
}

/**
 * A section view is about to take focus at `location`. True once, when that is
 * the return the dialog announced. Always spends the intent: a section attempt
 * anywhere else means the return is not what is happening.
 */
export function consumeReturnIntent(location: {
  pathname: string;
  search: string;
}): boolean {
  const intended = intendedReturn;
  intendedReturn = null;
  return intended !== null && intended === sectionLocationKey(location);
}

/** Navigation that is not that return ends the intent. */
export function dropReturnIntentUnlessAt(location: {
  pathname: string;
  search: string;
}): void {
  if (
    intendedReturn !== null &&
    intendedReturn !== sectionLocationKey(location)
  )
    intendedReturn = null;
}

export function dropReturnIntent(): void {
  intendedReturn = null;
}
