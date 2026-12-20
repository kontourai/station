import { lstatSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Keep this installation default out of app.json. Older hosts validate that
// document strictly and must still be able to start after a rollback.
function marker(home: string) {
  return join(home, 'config', 'river-valley-default');
}

/** Only the winner of the initial app-config creation writes this marker. */
export async function seedValleyDefault(home: string) {
  try {
    await writeFile(marker(home), '', { flag: 'wx', mode: 0o600 });
  } catch {
    // Decoration is optional. An existing or unwritable marker must never
    // prevent an otherwise usable Station from starting.
  }
}

/** Checked once at store construction, never on a request. */
export function hasValleyDefault(home: string): boolean {
  try {
    return (
      lstatSync(marker(home), { throwIfNoEntry: false })?.isFile() === true
    );
  } catch {
    return false;
  }
}
