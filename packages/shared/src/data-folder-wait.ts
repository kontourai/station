/**
 * Says when closing the data folder takes so long that somebody wonders. All
 * of it happens in one go, so nobody else can look at a clock meanwhile: the
 * walks through the folder report each entry here.
 */
import { writeSync } from 'node:fs';

export const DATA_FOLDER_WAIT =
  'Station is making your data folder private to your account. This is normal and can take a minute.';

/** Lines on stderr for the desktop app, which shows a notice between them. */
export const DATA_FOLDER_WAIT_LINE = 'station-data-folder-wait';
export const DATA_FOLDER_WAIT_OVER_LINE = 'station-data-folder-wait-over';

const WORTH_SAYING_MS = 3_000;
/**
 * Windows' own step reports nothing. From here on it is said before that step,
 * which then takes seconds too: about ten for 300,000 entries on a fast disk.
 */
const MANY_ENTRIES = 50_000;

type Listener = (state: 'long' | 'over') => void;

let listener: Listener | undefined;
interface Closing {
  at: number;
  entries: number;
  said: boolean;
}
let begun: Closing | undefined;

function say(state: 'long' | 'over'): void {
  try {
    listener?.(state);
  } catch {
    // Nobody reads it; that is no reason to stop closing.
  }
}

/** Tells `next` from here on; a process calls it once, at its start. */
export function onDataFolderWait(next: Listener | undefined): void {
  listener = next;
}

/** For the desktop app, which waits for this process. */
export function reportDataFolderWaitOnStderr(): void {
  onDataFolderWait((state) => {
    writeSync(
      2,
      `${state === 'long' ? DATA_FOLDER_WAIT_LINE : DATA_FOLDER_WAIT_OVER_LINE}\n`,
    );
  });
}

function sayOnce(): void {
  if (!begun || begun.said) return;
  begun.said = true;
  say('long');
}

export function whileClosingDataFolder<T>(close: () => T): T {
  const closing: Closing = { at: Date.now(), entries: 0, said: false };
  begun = closing;
  try {
    return close();
  } finally {
    begun = undefined;
    if (closing.said) say('over');
  }
}

/** One more entry was looked at. */
export function dataFolderEntrySeen(): void {
  if (!begun) return;
  begun.entries += 1;
  if (Date.now() - begun.at >= WORTH_SAYING_MS) sayOnce();
}

/** Now Windows goes through all of it, without a word until it is done. */
export function windowsGoesThroughDataFolder(): void {
  if (begun && begun.entries >= MANY_ENTRIES) sayOnce();
}
