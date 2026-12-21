/**
 * The cutover from the per-boot secret to host enrollment (#6019, the
 * Migration section of `docs/design/local-host-trust.md`).
 *
 * Until cutover, a Station writes its per-boot secret and serves the five
 * exchanges that accept it, as it always has. Cutover is one explicit,
 * recorded step, taken only while the `pinned-local-host` preview is on, by
 * the operator or the enrolled Station app with a device proof. From then
 * on:
 *
 * - the secret is no longer written and the five exchanges refuse;
 * - every credential minted through the secret is refused on every request,
 *   including one a backup restores into the device registry later;
 * - every browser session minted before cutover is refused the same way,
 *   since nothing tells one minted through the secret from another;
 * - pending pairing requests are denied.
 *
 * The record is sticky. Turning the preview off does not undo it, and a
 * record this Station cannot read counts as a cutover after every session. There is no compatibility window: an older client must
 * update (owner decision, 2026-12-20). Ordinary paired devices, the operator
 * credential and host-enrolled credentials are unaffected.
 */
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import {
  readPrivateJsonFile,
  writePrivateJsonFileSync,
} from '../services/notifications/private-json-file.js';
import { isRecord } from '../utils/is-record.js';

export const LOCAL_HOST_CUTOVER_FILE = 'local-host-cutover.json';
const MAX_FILE_BYTES = 1024;
const LABEL = 'Local host cutover';

export function localHostCutoverPath(homeDir: string): string {
  return join(homeDir, 'security', LOCAL_HOST_CUTOVER_FILE);
}

/** What an unreadable record counts as: a cutover after every session. */
export const UNREADABLE_LOCAL_HOST_CUTOVER = Number.MAX_SAFE_INTEGER;

/**
 * When cutover happened, or undefined if it has not. Anything at the path
 * that is not a readable record still counts, as
 * {@link UNREADABLE_LOCAL_HOST_CUTOVER}: its real time is unknown, so every
 * browser session is refused until the cutover is taken again, which
 * rewrites the record with the current time.
 */
export function readLocalHostCutover(homeDir: string): number | undefined {
  const path = localHostCutoverPath(homeDir);
  try {
    lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return UNREADABLE_LOCAL_HOST_CUTOVER;
  }
  try {
    const record: unknown = readPrivateJsonFile(path, MAX_FILE_BYTES, LABEL);
    if (
      isRecord(record) &&
      record.schemaVersion === 1 &&
      typeof record.cutoverAt === 'number' &&
      Number.isSafeInteger(record.cutoverAt) &&
      record.cutoverAt > 0 &&
      record.cutoverAt < UNREADABLE_LOCAL_HOST_CUTOVER
    ) {
      return record.cutoverAt;
    }
  } catch {
    // Unreadable: counted below.
  }
  return UNREADABLE_LOCAL_HOST_CUTOVER;
}

export function writeLocalHostCutover(
  homeDir: string,
  cutoverAt: number,
): void {
  writePrivateJsonFileSync(
    localHostCutoverPath(homeDir),
    { schemaVersion: 1, cutoverAt },
    MAX_FILE_BYTES,
    LABEL,
  );
}
