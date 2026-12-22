/**
 * The device proof a Station app enrolled through host enrollment (#6019,
 * `docs/design/local-host-trust.md`) attaches to a privileged request on the
 * pinned local listener.
 *
 * A bearer alone proves only that its holder copied it. A privileged request
 * from a `desktop-host` credential (approving or denying for the person,
 * changing device access, retiring the per-boot secret, rotating the host
 * identity) also needs a signature by the device key the app enrolled with,
 * over that exact request and a single-use nonce the host issued to that
 * device. Without one the credential is still a local operator, but it may
 * not decide anything for the person.
 *
 * This file holds what the host and its clients must agree on byte for
 * byte. The desktop app implements the same in Rust.
 */
import { createHash, type KeyObject, sign } from 'node:crypto';

/** Where a `desktop-host` credential asks for a nonce (POST, empty body). */
export const HOST_DEVICE_PROOF_NONCE_PATH =
  '/api/auth/device-proof/nonce' as const;
/** The request header carrying the proof. */
export const HOST_DEVICE_PROOF_HEADER = 'station-device-proof' as const;
export const HOST_DEVICE_PROOF_DOMAIN = 'station-host-device-proof/v1' as const;
/** How long an issued nonce may be used, once. */
export const HOST_DEVICE_PROOF_NONCE_LIFETIME_MS = 60_000;
/** A nonce is 32 random bytes, base64url without padding. */
export const HOST_DEVICE_PROOF_NONCE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** A signature is P-256 ECDSA over SHA-256, `r || s`, base64url. */
export const HOST_DEVICE_PROOF_SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;
/** The largest request body a proof may cover. */
export const HOST_DEVICE_PROOF_MAX_BODY_BYTES = 64 * 1024;

export interface HostDeviceProofRequest {
  /** The host identity pin the credential was issued under. */
  readonly pin: string;
  /** The paired-device id enrollment returned (`device.id`). */
  readonly deviceId: string;
  /** Upper case, as sent. */
  readonly method: string;
  /** Path and query exactly as sent, starting with `/`. */
  readonly target: string;
  /** The nonce the host issued to this device. */
  readonly nonce: string;
  /** The exact request body bytes; empty when there is none. */
  readonly body: Uint8Array;
}

function lengthPrefixed(field: string): Buffer {
  const bytes = Buffer.from(field, 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.byteLength);
  return Buffer.concat([length, bytes]);
}

/**
 * The bytes the device key signs: each field as a 4-byte big-endian length
 * and its UTF-8, in this order: domain, pin, device id, method, target,
 * nonce, then the lowercase hex SHA-256 of the body.
 */
export function hostDeviceProofMessage(
  request: HostDeviceProofRequest,
): Buffer {
  return Buffer.concat(
    [
      HOST_DEVICE_PROOF_DOMAIN,
      request.pin,
      request.deviceId,
      request.method,
      request.target,
      request.nonce,
      createHash('sha256').update(request.body).digest('hex'),
    ].map(lengthPrefixed),
  );
}

/** `v1.<nonce>.<signature>`: the header value. */
export function formatHostDeviceProof(
  nonce: string,
  signature: string,
): string {
  return `v1.${nonce}.${signature}`;
}

export function parseHostDeviceProof(
  value: string | undefined,
): { nonce: string; signature: string } | undefined {
  if (value === undefined) return undefined;
  const [version, nonce, signature, ...rest] = value.split('.');
  if (
    version !== 'v1' ||
    rest.length > 0 ||
    nonce === undefined ||
    signature === undefined ||
    !HOST_DEVICE_PROOF_NONCE_PATTERN.test(nonce) ||
    !HOST_DEVICE_PROOF_SIGNATURE_PATTERN.test(signature)
  ) {
    return undefined;
  }
  return { nonce, signature };
}

/** Signs a proof with the device's private key; for Node clients and tests. */
export function signHostDeviceProof(
  request: HostDeviceProofRequest,
  deviceKey: KeyObject,
): string {
  const signature = sign('sha256', hostDeviceProofMessage(request), {
    key: deviceKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return formatHostDeviceProof(request.nonce, signature);
}
