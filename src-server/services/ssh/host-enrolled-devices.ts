/**
 * What the pairing store records about a device issued by host enrollment
 * (#6019), kept beside the paired-device registry rather than in it.
 *
 * The registry's reader refuses any key or mint kind it does not know, so a
 * new field there would make the registry unreadable to an earlier Station
 * after a rollback. Instead the registry holds an ordinary device record and
 * this file holds the rest. Two properties make that safe in both
 * directions:
 *
 * - The registry stores a keyed hash of the credential
 *   ({@link hostEnrolledCredentialDigest}). An earlier Station hashes a
 *   presented credential the ordinary way, never matches, and so never
 *   accepts a host-enrolled credential on its plain listener.
 * - A record whose entry here is missing or unreadable has no identity pin
 *   to check, so this Station never matches it either.
 */
import { createHmac } from 'node:crypto';
import {
  type HostEnrolledMintKind,
  isHostEnrolledMintKind,
} from '../../security/pinned-host-scope.js';
import { isRecord } from '../../utils/is-record.js';
import {
  readPrivateJsonFile,
  writePrivateJsonFileSync,
} from '../notifications/private-json-file.js';

export const HOST_ENROLLED_DEVICES_FILE = 'host-enrolled-devices.json';
const MAX_FILE_BYTES = 256 * 1024;
const PIN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DEVICE_KEY_PATTERN = /^[A-Za-z0-9_-]{87}$/;
const CREDENTIAL_DOMAIN = 'station-host-enrolled-credential/v1';

/** A `desktop-host` record unused for this long no longer authenticates. */
export const HOST_ENROLLED_IDLE_EXPIRY_MS = 90 * 24 * 60 * 60 * 1000;

export interface HostEnrollmentBinding {
  readonly mintKind: HostEnrolledMintKind;
  /** The host identity pin the credential was issued under. */
  readonly pin: string;
  /** The client's P-256 public key: base64url of the uncompressed point. */
  readonly deviceKey: string;
}

/**
 * The registry's `credentialHash` for a host-enrolled credential: an HMAC
 * keyed by a fixed domain, not a hash of the credential with a prefix. A
 * prefixed hash would equal the ordinary hash of `prefix + credential`, a
 * string a caller could present wherever a record is read as ordinary. No
 * string hashes to this value.
 */
export function hostEnrolledCredentialDigest(credential: string): Buffer {
  return createHmac('sha256', CREDENTIAL_DOMAIN).update(credential).digest();
}

function parseBinding(value: unknown): HostEnrollmentBinding | undefined {
  if (!isRecord(value)) return undefined;
  const { mintKind, pin, deviceKey } = value;
  if (
    typeof mintKind !== 'string' ||
    !isHostEnrolledMintKind(mintKind) ||
    typeof pin !== 'string' ||
    !PIN_PATTERN.test(pin) ||
    typeof deviceKey !== 'string' ||
    !DEVICE_KEY_PATTERN.test(deviceKey)
  ) {
    return undefined;
  }
  return Object.freeze({ mintKind, pin, deviceKey });
}

/**
 * The bindings by device id. A missing, unsafe or malformed file reads as
 * no bindings, which leaves the affected credentials unusable rather than
 * usable without their checks.
 */
export function readHostEnrolledDevices(
  path: string,
): Map<string, HostEnrollmentBinding> {
  const bindings = new Map<string, HostEnrollmentBinding>();
  let parsed: unknown;
  try {
    parsed = readPrivateJsonFile(path, MAX_FILE_BYTES, 'Host-enrolled devices');
  } catch {
    return bindings;
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1) return bindings;
  if (!isRecord(parsed.devices)) return bindings;
  for (const [deviceId, value] of Object.entries(parsed.devices)) {
    const binding = parseBinding(value);
    if (binding) bindings.set(deviceId, binding);
  }
  return bindings;
}

export function serializeHostEnrolledDevices(
  bindings: ReadonlyMap<string, HostEnrollmentBinding>,
): string {
  return JSON.stringify({
    schemaVersion: 1,
    devices: Object.fromEntries(
      [...bindings].sort(([left], [right]) => left.localeCompare(right)),
    ),
  });
}

export function writeHostEnrolledDevices(
  path: string,
  bindings: ReadonlyMap<string, HostEnrollmentBinding>,
): void {
  writePrivateJsonFileSync(
    path,
    JSON.parse(serializeHostEnrolledDevices(bindings)),
    MAX_FILE_BYTES,
    'Host-enrolled devices',
  );
}
