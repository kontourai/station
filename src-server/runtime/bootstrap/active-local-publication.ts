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
 * The record names this process's pid. A record owned by a different live
 * process is left alone, and removal deletes only the record this process
 * wrote. A sidecar that dies without shutting down leaves a record whose
 * owner is gone, which every reader already ignores.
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
 * `undefined` when not asked, when another live Station owns the record, or
 * when it cannot be written; discovery is a convenience, so a failure is
 * logged and never stops Station from serving.
 */
export function publishOwnActiveLocalStation(input: {
  env: NodeJS.ProcessEnv;
  homeDir: string;
  host: string;
  port: number;
  logger: PublicationLogger;
  pid?: number;
  isProcessAlive?: (pid: number) => boolean;
}): ActiveLocalPublication | undefined {
  if (input.env[PUBLISH_ACTIVE_LOCAL_ENV] !== '1') return undefined;
  const record = {
    apiBase: activeLocalApiBase(input.host, input.port),
    ownerPid: input.pid ?? process.pid,
  };
  try {
    const outcome = publishActiveLocalStation(record, input.homeDir, {
      preserveLiveOwner: true,
      ...(input.isProcessAlive ? { isProcessAlive: input.isProcessAlive } : {}),
    });
    if (outcome === 'preserved') {
      input.logger.warn(
        'Another running Station owns this home’s local discovery record; leaving it in place',
        { apiBase: record.apiBase },
      );
      return undefined;
    }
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
