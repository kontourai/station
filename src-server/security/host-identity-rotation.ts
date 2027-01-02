/**
 * Replacing a home's host identity key (#6019, `docs/design/local-host-trust.md`,
 * Lifecycle events: "Compromise or reset").
 *
 * A new key is a new identity: every client pinned to the old one refuses
 * the Station until a person reconnects it. So a replacement is an operator
 * decision, never a side effect, and it leaves nothing the old identity
 * authorized usable:
 *
 * - the key file is replaced in one rename and the certificate is derived
 *   from the new key, so the home holds either the old identity or the new
 *   key, never a key beside a certificate for another (a certificate that
 *   does not match is reissued on the next read);
 * - every enrollment request file is removed, so no request written for the
 *   old identity is taken afterwards (a transcript also names the pin, so a
 *   late one would fail its proof anyway);
 * - every host-enrolled device record bound to a pin other than the current
 *   one is revoked, so the Devices list shows them ended rather than
 *   merely unusable. They are unusable from the moment the listener serves
 *   the new pin, because a host-enrolled credential is honoured only under
 *   the pin it was issued for.
 *
 * The listener's own part, closing connections and discarding the leaf key,
 * pending challenges and device-proof nonces, is
 * `PinnedHostListener.replaceIdentity`, which runs {@link replaceHostIdentityKey}
 * inside its queue.
 *
 * Nothing here returns or logs key material: callers get pins, which are
 * public, and counts.
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import {
  HOST_ENROLLMENT_ID_PATTERN,
  hostEnrollmentRequestsDirectory,
} from '@kontourai/station-shared/host-enrollment';
import {
  assertOwnerOnlyDirectorySync,
  readOwnerOnlyFileSync,
  writeOwnerOnlyFileSync,
} from '@kontourai/station-shared/owner-only-file';
import {
  hardenWindowsPathsTrusted,
  runWindowsTrustCommand,
} from '@kontourai/station-shared/windows-path-trust';
import {
  HOST_ENROLLED_DEVICES_FILE,
  readHostEnrolledDevices,
} from '../services/ssh/host-enrolled-devices.js';
import {
  hostIdentityPaths,
  loadOrCreateHostIdentity,
} from './host-identity.js';
import { hostIdentityPin } from './host-identity-certificate.js';

/** As `host-identity.ts` bounds it. */
const MAX_KEY_FILE_BYTES = 4096;

export type HostIdentityRotationFailure =
  /** The home has no identity key to replace. */
  | 'no-identity'
  /** The old identity is unchanged: the new key was not written. */
  | 'key-not-replaced'
  /**
   * The new key is in place but its certificate was not written. The next
   * read of the home writes it; the old identity is gone either way.
   */
  | 'certificate-not-written';

export class HostIdentityRotationError extends Error {
  constructor(
    readonly reason: HostIdentityRotationFailure,
    options?: {
      cause?: unknown;
      /** With `certificate-not-written`: the pin of the key now in place. */
      pin?: string;
    },
  ) {
    super(
      reason === 'no-identity'
        ? 'This Station home has no identity key to replace.'
        : reason === 'key-not-replaced'
          ? 'The Station identity key could not be replaced; the old identity is unchanged.'
          : 'The Station identity key was replaced, but its certificate could not be written yet.',
      options,
    );
    this.name = 'HostIdentityRotationError';
    this.pin = options?.pin;
  }

  readonly pin?: string;
}

export interface HostIdentityReplacement {
  readonly previousPin: string;
  readonly pin: string;
}

export interface ReplaceHostIdentityOptions {
  now?: () => Date;
  /** Test seam: writes the new key's PKCS#8 PEM in place of the old one. */
  writeKey?: (keyPath: string, pem: Buffer) => void;
}

function writeKeyInPlace(keyPath: string, pem: Buffer): void {
  // A temporary file, protected before it holds anything, then one rename
  // over the old key (`writeOwnerOnlyFileSync`).
  writeOwnerOnlyFileSync(keyPath, pem, {
    protect: (temporaryPath) =>
      hardenWindowsPathsTrusted(runWindowsTrustCommand, [
        { kind: 'file', path: temporaryPath },
      ]),
  });
}

/**
 * Replaces the home's identity key with a new one and writes its
 * certificate. Refuses a home with no key (a first start creates one; this
 * never does) and a key that is unsafe or unreadable, which
 * `loadOrCreateHostIdentity` reports.
 */
export function replaceHostIdentityKey(
  homeDir: string,
  options: ReplaceHostIdentityOptions = {},
): HostIdentityReplacement {
  const now = options.now ?? (() => new Date());
  const { keyPath, certificatePath } = hostIdentityPaths(homeDir);
  if (!existsSync(keyPath)) throw new HostIdentityRotationError('no-identity');
  // Proves the current key and directory are this user's before anything
  // changes, and names the identity being retired.
  const previousPin = loadOrCreateHostIdentity(homeDir, { now }).pin;

  const next: KeyObject = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  }).privateKey;
  const pem = Buffer.from(next.export({ type: 'pkcs8', format: 'pem' }));
  try {
    (options.writeKey ?? writeKeyInPlace)(keyPath, pem);
  } catch (error) {
    throw new HostIdentityRotationError('key-not-replaced', { cause: error });
  }
  let pin: string;
  try {
    // The old certificate names the old key; without it a client reading
    // the home in this moment finds no identity rather than the retired one.
    rmSync(certificatePath, { force: true });
    pin = loadOrCreateHostIdentity(homeDir, { now }).pin;
  } catch (error) {
    throw new HostIdentityRotationError('certificate-not-written', {
      cause: error,
      pin: hostIdentityPin(createPublicKey(next)),
    });
  }
  return { previousPin, pin };
}

/**
 * The pin of the key on disk now, read without writing anything; undefined
 * when there is none or it cannot be read safely.
 */
export function hostIdentityPinOnDisk(homeDir: string): string | undefined {
  try {
    const key = createPrivateKey({
      key: readOwnerOnlyFileSync(
        hostIdentityPaths(homeDir).keyPath,
        MAX_KEY_FILE_BYTES,
      ),
      format: 'pem',
    });
    return hostIdentityPin(createPublicKey(key));
  } catch {
    return undefined;
  }
}

/**
 * Removes every enrollment request file. Returns how many it removed; a
 * directory that is not private to this user is left alone and reported as
 * none removed, and its files will not be taken either (`reserve` checks
 * the directory first).
 */
export function discardHostEnrollmentRequests(homeDir: string): number {
  const directory = hostEnrollmentRequestsDirectory(homeDir);
  let names: string[];
  try {
    assertOwnerOnlyDirectorySync(directory, homeDir);
    names = readdirSync(directory);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!HOST_ENROLLMENT_ID_PATTERN.test(name)) continue;
    rmSync(join(directory, name), { force: true });
    removed += 1;
  }
  return removed;
}

/** The part of the pairing store this needs; the store decides authority. */
export interface HostIdentityRotationPairing {
  listDevices(): Pick<PairedDevice, 'id' | 'revokedAt'>[];
  revokeDevice(deviceId: string, actor: 'operator-credential'): unknown;
}

/** Unrevoked host-enrolled device ids whose pin is not `pin`. */
export function hostEnrolledDevicesNotUnderPin(
  homeDir: string,
  pairing: Pick<HostIdentityRotationPairing, 'listDevices'>,
  pin: string | undefined,
): string[] {
  const bindings = readHostEnrolledDevices(
    join(homeDir, 'security', HOST_ENROLLED_DEVICES_FILE),
  );
  return pairing
    .listDevices()
    .filter(
      (device) =>
        device.revokedAt === null &&
        bindings.has(device.id) &&
        bindings.get(device.id)?.pin !== pin,
    )
    .map((device) => device.id);
}

/**
 * Revokes, as the operator, every unrevoked host-enrolled record bound to a
 * pin other than `pin`: the identity just retired, and any an earlier,
 * interrupted replacement left behind. Each record is attempted even when
 * one fails.
 */
export function revokeHostEnrolledDevicesNotUnderPin(
  homeDir: string,
  pairing: HostIdentityRotationPairing,
  pin: string,
): { revoked: string[]; failed: string[] } {
  const revoked: string[] = [];
  const failed: string[] = [];
  for (const id of hostEnrolledDevicesNotUnderPin(homeDir, pairing, pin)) {
    try {
      pairing.revokeDevice(id, 'operator-credential');
      revoked.push(id);
    } catch {
      failed.push(id);
    }
  }
  return { revoked, failed };
}
