/**
 * Host enrollment (#6019, `docs/design/local-host-trust.md`): how a program
 * on this computer, running as the user who owns a Station home, obtains a
 * credential for the Station serving that home.
 *
 * The client proves it can write to the owner-only home. It places a random
 * nonce in a private request file, then proves possession of that nonce
 * twice over the pinned TLS listener: once to reserve the request, and once
 * more, bound to a challenge the host returns, to complete it. Each file is
 * good for one attempt and at most {@link HOST_ENROLLMENT_REQUEST_LIFETIME_MS}.
 *
 * This file holds what the host and its clients must agree on byte for
 * byte: where the files live and how the proofs are computed. The desktop
 * app implements the same in Rust (`src-desktop/src/host_enrollment.rs`).
 */
import { createHmac } from 'node:crypto';
import { join } from 'node:path';

/** How long a request file, and the challenge reserved from it, may be used. */
export const HOST_ENROLLMENT_REQUEST_LIFETIME_MS = 60_000;
/** A request is named by 256 random bits in lowercase hex. */
export const HOST_ENROLLMENT_ID_PATTERN = /^[0-9a-f]{64}$/;
/** A challenge is 32 random bytes in lowercase hex. */
export const HOST_ENROLLMENT_CHALLENGE_PATTERN = /^[0-9a-f]{64}$/;
export const HOST_ENROLLMENT_NONCE_BYTES = 32;
/** A request file is a few short JSON fields. */
export const HOST_ENROLLMENT_REQUEST_FILE_MAX_BYTES = 512;
export const HOST_ENROLLMENT_REQUEST_DOMAIN =
  'station-host-enrollment/v1/request';
export const HOST_ENROLLMENT_COMPLETE_DOMAIN =
  'station-host-enrollment/v1/complete';

/**
 * What the request asks for. `desktop` is the Station app's credential,
 * which may approve on the person's behalf; `cli` is the CLI's, which may
 * not. `browser` asks for no credential at all: it is how `station open`
 * gets a single-use browser sign-in link, the pinned replacement for the
 * per-boot secret's `pairing/mint-ui-bootstrap` exchange. `api-docs` is the
 * same for the API docs launcher page, in a slot of its own so neither link
 * spends the other (#1259).
 */
export type HostEnrollmentPurpose = 'desktop' | 'cli' | 'browser' | 'api-docs';

export const HOST_ENROLLMENT_PURPOSES: readonly HostEnrollmentPurpose[] = [
  'desktop',
  'cli',
  'browser',
  'api-docs',
];

/** What both proofs cover, in this order. */
export interface HostEnrollmentTranscript {
  /** The request file's name. */
  id: string;
  /** The client install's stable id (its `clientInstanceId`). */
  clientId: string;
  /** The Station the client believes it is enrolling with. */
  environmentId: string;
  purpose: HostEnrollmentPurpose;
  /** The client's P-256 public key: base64url of the uncompressed point. */
  deviceKey: string;
  /** Shown in the Devices list. Supplied by the client, so untrusted. */
  deviceName: string;
  /** The host identity pin the client connected under. */
  pin: string;
}

/** The content of a request file. */
export interface HostEnrollmentRequestFile {
  schemaVersion: 1;
  /** Base64url of {@link HOST_ENROLLMENT_NONCE_BYTES} random bytes. */
  nonce: string;
  /** Milliseconds since the epoch; at most the lifetime ahead of creation. */
  expiresAt: number;
}

/** `<home>/runtime/host-enrollment/requests`: where clients place requests. */
export function hostEnrollmentRequestsDirectory(home: string): string {
  return join(home, 'runtime', 'host-enrollment', 'requests');
}

/**
 * `<home>/runtime/host-tls.json`: the port of the pinned listener, written
 * by the host serving the home. It is a hint and nothing more: a client
 * trusts a listener only when its TLS handshake chains to the pinned key.
 */
export function hostTlsEndpointPath(home: string): string {
  return join(home, 'runtime', 'host-tls.json');
}

export interface HostTlsEndpoint {
  schemaVersion: 1;
  tlsPort: number;
  /** The host process that wrote the record, so it removes only its own. */
  ownerPid: number;
}

export function parseHostTlsEndpoint(value: unknown): HostTlsEndpoint | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const { schemaVersion, tlsPort, ownerPid } = record;
  if (
    schemaVersion !== 1 ||
    typeof tlsPort !== 'number' ||
    !Number.isInteger(tlsPort) ||
    tlsPort < 1 ||
    tlsPort > 65_535 ||
    typeof ownerPid !== 'number' ||
    !Number.isInteger(ownerPid) ||
    ownerPid < 1
  ) {
    return null;
  }
  return { schemaVersion: 1, tlsPort, ownerPid };
}

function lengthPrefixed(field: string): Buffer {
  const bytes = Buffer.from(field, 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.byteLength);
  return Buffer.concat([length, bytes]);
}

function transcriptFields(
  domain: string,
  transcript: HostEnrollmentTranscript,
): Buffer[] {
  return [
    domain,
    transcript.id,
    transcript.clientId,
    transcript.environmentId,
    transcript.purpose,
    transcript.deviceKey,
    transcript.deviceName,
    transcript.pin,
  ].map(lengthPrefixed);
}

/** The bytes the first proof covers. */
export function hostEnrollmentRequestMessage(
  transcript: HostEnrollmentTranscript,
): Buffer {
  return Buffer.concat(
    transcriptFields(HOST_ENROLLMENT_REQUEST_DOMAIN, transcript),
  );
}

/**
 * The bytes the second proof covers: the same fields under the completion
 * domain, then the host's challenge. The client's device key signs these
 * bytes too, which proves it holds the key it asked the host to record.
 */
export function hostEnrollmentCompleteMessage(
  transcript: HostEnrollmentTranscript,
  challenge: string,
): Buffer {
  return Buffer.concat([
    ...transcriptFields(HOST_ENROLLMENT_COMPLETE_DOMAIN, transcript),
    lengthPrefixed(challenge),
  ]);
}

/** HMAC-SHA256 keyed by the request file's nonce. */
export function hostEnrollmentMac(nonce: Uint8Array, message: Buffer): Buffer {
  return createHmac('sha256', nonce).update(message).digest();
}
