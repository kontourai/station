/**
 * The host's half of host enrollment (#6019, `docs/design/local-host-trust.md`).
 *
 * A request is authorized by one thing: a nonce in a file only the owner of
 * the Station home can write. This file takes that request file exactly
 * once, checks the client's first proof, and holds a challenge in memory
 * until the client proves the nonce again. Nothing here mints a credential;
 * the route does that with what {@link HostEnrollmentRequests.complete}
 * returns.
 *
 * What is deliberately absent: no standing secret (a home with no pending
 * request holds nothing that mints), no second attempt on a file (a wrong
 * proof uses it up), and no state on disk beyond the client's own file.
 */
import {
  createPublicKey,
  type KeyObject,
  randomBytes,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  HOST_ENROLLMENT_ID_PATTERN,
  HOST_ENROLLMENT_NONCE_BYTES,
  HOST_ENROLLMENT_PURPOSES,
  HOST_ENROLLMENT_REQUEST_FILE_MAX_BYTES,
  HOST_ENROLLMENT_REQUEST_LIFETIME_MS,
  type HostEnrollmentPurpose,
  type HostEnrollmentTranscript,
  hostEnrollmentCompleteMessage,
  hostEnrollmentMac,
  hostEnrollmentRequestMessage,
  hostEnrollmentRequestsDirectory,
} from '@kontourai/station-shared/host-enrollment';
import {
  assertOwnerOnlyDirectorySync,
  claimOwnerOnlyFileSync,
  ensureOwnerOnlyDirectorySync,
  OwnerOnlyFileError,
} from '@kontourai/station-shared/owner-only-file';
import {
  ensureWindowsDirectoriesTrusted,
  runWindowsTrustCommand,
} from '@kontourai/station-shared/windows-path-trust';
import { BoundedAttemptBudget } from './bounded-attempt-budget.js';

/** At most this many requests wait for completion at once. */
const MAX_PENDING = 3;
/** At most this many requests are reserved per minute. */
const RESERVATIONS_PER_MINUTE = 5;
/** A file nobody claimed is removed once it is this old. */
const ABANDONED_FILE_AGE_MS = 2 * HOST_ENROLLMENT_REQUEST_LIFETIME_MS;
const CLIENT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAC_BYTES = 32;
const DEVICE_KEY_BYTES = 65;
const SIGNATURE_BYTES = 64;
const MAX_DEVICE_NAME_LENGTH = 64;
const MAX_ENVIRONMENT_ID_LENGTH = 512;

export type HostEnrollmentRefusal =
  /** The body is not a well-formed request. */
  | 'invalid_request'
  /** No usable request: absent, already used, or past its 60 seconds. */
  | 'enrollment_expired'
  /** A proof was wrong, or the request names another Station or identity. */
  | 'enrollment_refused'
  /** Too many requests are waiting or were reserved this minute. */
  | 'enrollment_limited'
  /** The request directory or file is not private to this user. */
  | 'home_unsafe';

export type HostEnrollmentReservation =
  | { kind: 'reserved'; challenge: string; expiresAt: number }
  | {
      kind: 'refused';
      reason: HostEnrollmentRefusal;
      retryAfterSeconds?: number;
    };

export type HostEnrollmentCompletion =
  | { kind: 'completed'; transcript: HostEnrollmentTranscript }
  | { kind: 'refused'; reason: HostEnrollmentRefusal };

interface PendingEnrollment {
  transcript: HostEnrollmentTranscript;
  nonce: Buffer;
  challenge: string;
  expiresAt: number;
  deviceKey: KeyObject;
}

function decodeExact(value: unknown, bytes: number): Buffer | undefined {
  if (typeof value !== 'string' || !BASE64URL_PATTERN.test(value)) {
    return undefined;
  }
  const decoded = Buffer.from(value, 'base64url');
  // Reject a second spelling of the same bytes.
  return decoded.byteLength === bytes && decoded.toString('base64url') === value
    ? decoded
    : undefined;
}

/** A P-256 public key from the base64url of its uncompressed point. */
function parseDeviceKey(value: unknown): KeyObject | undefined {
  const point = decodeExact(value, DEVICE_KEY_BYTES);
  if (!point || point[0] !== 0x04) return undefined;
  try {
    return createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    });
  } catch {
    // Not a point on the curve.
    return undefined;
  }
}

function validDeviceName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_DEVICE_NAME_LENGTH &&
    value === value.trim() &&
    // No control characters, including line breaks.
    !/\p{Cc}/u.test(value)
  );
}

export interface HostEnrollmentRequestInput {
  id: unknown;
  clientId: unknown;
  environmentId: unknown;
  purpose: unknown;
  deviceKey: unknown;
  deviceName: unknown;
  mac: unknown;
}

export interface HostEnrollmentRequestsOptions {
  homeDir: string;
  /** The current identity pin; read at every use, so a rotation is seen. */
  pin: () => string;
  /** This Station's environment id. */
  environmentId: () => string;
  now?: () => number;
}

export class HostEnrollmentRequests {
  readonly #directory: string;
  readonly #pending = new Map<string, PendingEnrollment>();
  readonly #budget = new BoundedAttemptBudget({ maxTrackedEntries: 1 });
  readonly #now: () => number;

  constructor(private readonly options: HostEnrollmentRequestsOptions) {
    this.#directory = hostEnrollmentRequestsDirectory(options.homeDir);
    this.#now = options.now ?? Date.now;
  }

  /**
   * Creates and protects the request directory, and removes what an earlier
   * run left behind. Called when the host starts, never in response to a
   * request: on Windows protecting the directory launches a helper.
   */
  prepare(): void {
    ensureOwnerOnlyDirectorySync(this.#directory, this.options.homeDir);
    ensureWindowsDirectoriesTrusted(runWindowsTrustCommand, [this.#directory]);
    this.sweep();
  }

  /** How many requests are waiting for completion. */
  get pendingCount(): number {
    return this.#pending.size;
  }

  /**
   * The first step: takes the request file and, if its proof holds, returns
   * a challenge. The file is used up whether or not the proof holds.
   */
  reserve(input: HostEnrollmentRequestInput): HostEnrollmentReservation {
    const invalid = { kind: 'refused', reason: 'invalid_request' } as const;
    if (
      typeof input.id !== 'string' ||
      !HOST_ENROLLMENT_ID_PATTERN.test(input.id) ||
      typeof input.clientId !== 'string' ||
      !CLIENT_ID_PATTERN.test(input.clientId) ||
      typeof input.environmentId !== 'string' ||
      input.environmentId.length === 0 ||
      input.environmentId.length > MAX_ENVIRONMENT_ID_LENGTH ||
      typeof input.purpose !== 'string' ||
      !(HOST_ENROLLMENT_PURPOSES as readonly string[]).includes(
        input.purpose,
      ) ||
      typeof input.deviceKey !== 'string' ||
      !validDeviceName(input.deviceName)
    ) {
      return invalid;
    }
    const mac = decodeExact(input.mac, MAC_BYTES);
    const deviceKey = parseDeviceKey(input.deviceKey);
    if (!mac || !deviceKey) return invalid;
    const purpose = input.purpose as HostEnrollmentPurpose;
    const pin = this.options.pin();
    const transcript: HostEnrollmentTranscript = {
      id: input.id,
      clientId: input.clientId,
      environmentId: input.environmentId,
      purpose,
      deviceKey: input.deviceKey,
      deviceName: input.deviceName,
      pin,
    };
    // A request for another Station leaves its file alone.
    if (input.environmentId !== this.options.environmentId()) {
      return { kind: 'refused', reason: 'enrollment_refused' };
    }

    let content: Buffer;
    try {
      assertOwnerOnlyDirectorySync(this.#directory, this.options.homeDir);
      content = claimOwnerOnlyFileSync(
        join(this.#directory, input.id),
        HOST_ENROLLMENT_REQUEST_FILE_MAX_BYTES,
      );
    } catch (error) {
      return {
        kind: 'refused',
        reason:
          error instanceof OwnerOnlyFileError && error.reason !== 'missing'
            ? 'home_unsafe'
            : 'enrollment_expired',
      };
    }
    // From here the file is gone: every failure below has used it up.
    const now = this.#now();
    const file = parseRequestFile(content);
    if (
      !file ||
      file.expiresAt <= now ||
      file.expiresAt > now + HOST_ENROLLMENT_REQUEST_LIFETIME_MS
    ) {
      return { kind: 'refused', reason: 'enrollment_expired' };
    }
    const expected = hostEnrollmentMac(
      file.nonce,
      hostEnrollmentRequestMessage(transcript),
    );
    if (!timingSafeEqual(mac, expected)) {
      return { kind: 'refused', reason: 'enrollment_refused' };
    }

    // Only a proven request counts against the limits.
    this.#dropExpired(now);
    const reservation = this.#budget.reserve(
      'host-enrollment',
      'all',
      RESERVATIONS_PER_MINUTE,
      60_000,
      now,
    );
    if (reservation.kind === 'rate-limited') {
      return {
        kind: 'refused',
        reason: 'enrollment_limited',
        ...(reservation.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: reservation.retryAfterSeconds }),
      };
    }
    // One pending request per client: a newer one replaces the older.
    for (const [id, pending] of this.#pending) {
      if (pending.transcript.clientId === input.clientId) {
        this.#pending.delete(id);
      }
    }
    if (this.#pending.size >= MAX_PENDING) {
      return { kind: 'refused', reason: 'enrollment_limited' };
    }
    const challenge = randomBytes(32).toString('hex');
    this.#pending.set(input.id, {
      transcript,
      nonce: file.nonce,
      challenge,
      expiresAt: file.expiresAt,
      deviceKey,
    });
    return { kind: 'reserved', challenge, expiresAt: file.expiresAt };
  }

  /**
   * The second step. The pending request is removed before anything is
   * compared, so of several completions only one can ever be checked, and a
   * wrong proof ends the request. Synchronous throughout: nothing can run
   * between taking the request and deciding it.
   */
  complete(
    id: unknown,
    input: { mac: unknown; signature: unknown },
  ): HostEnrollmentCompletion {
    if (typeof id !== 'string' || !HOST_ENROLLMENT_ID_PATTERN.test(id)) {
      return { kind: 'refused', reason: 'invalid_request' };
    }
    const pending = this.#pending.get(id);
    this.#pending.delete(id);
    const mac = decodeExact(input.mac, MAC_BYTES);
    const signature = decodeExact(input.signature, SIGNATURE_BYTES);
    if (!pending) return { kind: 'refused', reason: 'enrollment_expired' };
    if (!mac || !signature) {
      return { kind: 'refused', reason: 'invalid_request' };
    }
    if (pending.expiresAt <= this.#now()) {
      return { kind: 'refused', reason: 'enrollment_expired' };
    }
    const message = hostEnrollmentCompleteMessage(
      pending.transcript,
      pending.challenge,
    );
    const macHolds = timingSafeEqual(
      mac,
      hostEnrollmentMac(pending.nonce, message),
    );
    // The client holds the device key it asked the host to record.
    let signatureHolds = false;
    try {
      signatureHolds = verifySignature(
        'sha256',
        message,
        { key: pending.deviceKey, dsaEncoding: 'ieee-p1363' },
        signature,
      );
    } catch {
      signatureHolds = false;
    }
    // The identity the client connected under is still this host's.
    const pinHolds = pending.transcript.pin === this.options.pin();
    if (!macHolds || !signatureHolds || !pinHolds) {
      return { kind: 'refused', reason: 'enrollment_refused' };
    }
    return { kind: 'completed', transcript: pending.transcript };
  }

  /**
   * Forgets expired requests and deletes files nobody claimed. Called at
   * start and on a timer.
   */
  sweep(): void {
    const now = this.#now();
    this.#dropExpired(now);
    let names: string[];
    try {
      assertOwnerOnlyDirectorySync(this.#directory, this.options.homeDir);
      names = readdirSync(this.#directory);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(this.#directory, name);
      try {
        if (now - statSync(path).mtimeMs > ABANDONED_FILE_AGE_MS) {
          rmSync(path, { force: true, recursive: true });
        }
      } catch {
        // Claimed or removed meanwhile.
      }
    }
  }

  /** Ends every pending request, as when the identity changes or the host stops. */
  clear(): void {
    this.#pending.clear();
  }

  #dropExpired(now: number): void {
    for (const [id, pending] of this.#pending) {
      if (pending.expiresAt <= now) this.#pending.delete(id);
    }
  }
}

function parseRequestFile(
  content: Buffer,
): { nonce: Buffer; expiresAt: number } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(content.toString('utf8'));
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { schemaVersion, nonce, expiresAt } = value as Record<string, unknown>;
  const decoded = decodeExact(nonce, HOST_ENROLLMENT_NONCE_BYTES);
  if (
    schemaVersion !== 1 ||
    !decoded ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt)
  ) {
    return undefined;
  }
  return { nonce: decoded, expiresAt };
}
