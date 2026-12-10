/**
 * A desktop sidecar's own `runtime/active-local.json` (#6048).
 *
 * `station start` publishes that record for the process it launches, so a CLI
 * on the same machine (`station environment offer`, `station core`) finds the
 * Station serving a home. The desktop shell launches its sidecar directly and
 * never wrote one, so the CLI reported "No running local Station" while the
 * app was open. The shell asks the sidecar to publish for itself with
 * `STATION_PUBLISH_ACTIVE_LOCAL=1` rather than writing the file itself: only
 * this process knows when its loopback listener is bound and when it stops
 * serving, and the record format and its locking stay in one module.
 *
 * The record names this process's pid, and removal deletes only the record
 * this process wrote. Publishing replaces any record already there, without
 * asking whether its pid is alive: the desktop starts this server only after
 * winning the home-scoped registry claim, which no other live Station can
 * hold, so a record already present is left over from a Station that did not
 * shut down cleanly (a Windows force-kill or `kill -9` skips the removal).
 * Its pid may since belong to an unrelated process, so liveness proves
 * nothing about it, and keeping it would leave the CLI pointed at a dead
 * address. A Station `station start` launches on the same home later
 * replaces this record the same way.
 */

import {
  activeLocalApiBase,
  PUBLISH_ACTIVE_LOCAL_ENV,
  publishActiveLocalStation,
  removeOwnedActiveLocalStation,
} from '@kontourai/station-shared/active-local-station';

interface PublicationLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
}

export interface ActiveLocalPublication {
  /** Removes the record this process published. Idempotent; never throws. */
  remove(): void;
}

/**
 * Publishes this process's record when its launcher asked for it. Returns
 * `undefined` when not asked or when it cannot be written; discovery is a
 * convenience, so a failure is logged and never stops Station from serving.
 */
export function publishOwnActiveLocalStation(input: {
  env: NodeJS.ProcessEnv;
  homeDir: string;
  host: string;
  port: number;
  logger: PublicationLogger;
  pid?: number;
}): ActiveLocalPublication | undefined {
  if (input.env[PUBLISH_ACTIVE_LOCAL_ENV] !== '1') return undefined;
  const record = {
    apiBase: activeLocalApiBase(input.host, input.port),
    ownerPid: input.pid ?? process.pid,
  };
  try {
    publishActiveLocalStation(record, input.homeDir);
  } catch (error) {
    input.logger.warn('Could not publish the local discovery record', {
      err: error,
    });
    return undefined;
  }
  input.logger.info('Published the local discovery record', {
    apiBase: record.apiBase,
  });
  let removed = false;
  return {
    remove() {
      if (removed) return;
      removed = true;
      try {
        removeOwnedActiveLocalStation(record, input.homeDir);
      } catch (error) {
        input.logger.warn('Could not remove the local discovery record', {
          err: error,
        });
      }
    },
  };
}
