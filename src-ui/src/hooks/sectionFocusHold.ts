/**
 * A route-backed dialog (New project) closes by travelling back to the page it
 * was opened from. When that page is a settings section, its view mounts anew
 * and moves focus to the section, which takes focus from the visible control the
 * dialog is returning it to. The dialog holds section focus for a moment, so the
 * page it returns to leaves focus on the opener.
 *
 * Time-bound, and cleared by a person choosing a section: ordinary navigation
 * keeps its section focus, and a hold nothing needed lapses on its own.
 */
let holdUntil = 0;

export function holdSectionFocus(forMs = 1500): void {
  holdUntil = Date.now() + forMs;
}

export function releaseSectionFocusHold(): void {
  holdUntil = 0;
}

export function sectionFocusHeld(): boolean {
  return Date.now() < holdUntil;
}
