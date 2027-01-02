import type { EnvironmentSecurityRecord } from '@kontourai/station-contracts';
import {
  EnvironmentSecurityRecordError,
  EnvironmentSecurityRecordReplacedError,
} from '@kontourai/station-shared/environment-security-record';
import { RouteError } from '../../utils/route-error.js';
import { sleep } from '../../utils/sleep.js';
import { pairedDevicesIdentity } from './device-pairing-service.js';

const READ_ATTEMPTS = 6;
const READ_RETRY_MS = 20;
/**
 * How opening the record can fail on Windows while another process replaces it.
 * Off Windows its name always leads to a file, so there ENOENT is a record that
 * is really gone. On any platform, repeated replacements can outlast the
 * synchronous reader's quick checks. Both cases share one retry budget.
 */
const REPLACING = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOENT']);

function refusalCode(error: unknown): string | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error
    ? (cause as NodeJS.ErrnoException).code
    : undefined;
}

/**
 * The record as it is now, without the exclusive lock its writers take. A
 * writer replaces the whole file, so a read gets the old record or the new one
 * and never waits for other readers. Nothing is kept between reads: a change
 * made by the command line counts at the next one.
 */
export async function readCurrentRecord(
  read: () => EnvironmentSecurityRecord,
): Promise<EnvironmentSecurityRecord> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return read();
    } catch (error) {
      const code = refusalCode(error);
      if (
        !(error instanceof EnvironmentSecurityRecordReplacedError) &&
        (code === undefined || !REPLACING.has(code))
      ) {
        throw error;
      }
      if (attempt < READ_ATTEMPTS) {
        await sleep(READ_RETRY_MS);
        continue;
      }
      if (code !== 'ENOENT') throw error;
      throw new RouteError(
        503,
        'Station can’t find its identity file. Restart Station to create it again. Paired devices keep their access.',
        { code: 'station_identity_missing', cause: error },
      );
    }
  }
}

/**
 * The identity a missing record is created again with. It has to be the one the
 * paired devices belong to: with any other, Station would refuse its own device
 * file and not start. When that file can't say, nothing is created, so putting
 * the files back still helps.
 */
export function identityToRestore(homeDir: string): string | undefined {
  try {
    return pairedDevicesIdentity(homeDir);
  } catch (error) {
    throw new EnvironmentSecurityRecordError(
      'Station’s identity file (security/environment.json) is missing, and its list of paired devices (security/paired-devices.json) is damaged, so Station can’t tell which identity it had. Put the whole security folder back from the same backup, then check Devices with access: devices removed since then are back. To start over without paired devices, move security/paired-devices.json away and start Station again.',
      { cause: error },
    );
  }
}
