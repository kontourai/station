import { withinDeadline } from '../../utils/bounded-async.js';

/** A module that has not finished loading by then counts as failed. */
const PLUGIN_IMPORT_LIMIT_MS = 15_000;

/**
 * Imports a module of an app, and gives up on one that does not finish: the
 * start and a reload wait for this. An import can't be cancelled, so `onLate`
 * gets a module that finishes afterwards, to stop what it started.
 */
export function importPluginModule(
  url: string,
  onLate?: (mod: any) => void,
): Promise<any> {
  return withinDeadline(
    import(url),
    PLUGIN_IMPORT_LIMIT_MS,
    () => {
      throw new Error(
        `Its code did not finish loading within ${PLUGIN_IMPORT_LIMIT_MS / 1000} seconds`,
      );
    },
    onLate ? { onLate } : {},
  );
}
