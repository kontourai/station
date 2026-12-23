/**
 * After a failed update was rolled back, the copies the restore kept
 * (`@kontourai/station-shared/station-home-kept-data`) are the way back until
 * a Station has run well on the result. This server doing so is that proof.
 */
import { pruneSettledKeptHomeData } from '@kontourai/station-shared/station-home-kept-data';
import type { Logger } from '../utils/logger.js';

/** The run the launcher itself counts as a good one (`relaunchResetMs`). */
const HEALTHY_AFTER_MS = 10 * 60_000;

/** Returns the cancel a shutdown calls: a server on its way out proves nothing. */
export function scheduleKeptHomeDataCleanup(
  homeDir: string,
  logger: Pick<Logger, 'info' | 'warn'>,
  delayMs = HEALTHY_AFTER_MS,
): () => void {
  const timer = setTimeout(() => {
    pruneSettledKeptHomeData(homeDir).then(
      (removed) => {
        if (removed.length > 0)
          logger.info('Removed the copies kept from a rolled-back update', {
            removed,
          });
      },
      (error) =>
        logger.warn('Could not remove the copies kept from an update', {
          err: error,
        }),
    );
  }, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
}
