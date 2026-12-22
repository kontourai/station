/**
 * Device proof for privileged requests from the Station app on this
 * computer (#6019, `docs/design/local-host-trust.md`). The wire format is in
 * `@kontourai/station-shared/host-device-proof`.
 *
 * A `desktop-host` credential is a bearer: anything that copies it from the
 * keychain can present it to the pinned listener. So it decides nothing for
 * the person on its own. The app's authority to approve, deny, manage device
 * access or retire legacy access is bound to a request only when that
 * request also carries a signature by the device key the app enrolled with,
 * over the exact request and a single-use nonce the host issued to that
 * device. A device key proves continuity with the enrollment, nothing more.
 *
 * Verification runs once, at the authentication boundary, before the
 * credential is admitted. A proof that does not hold refuses the request;
 * a request with no proof is admitted as a local operator that may not
 * decide.
 */
import {
  createPublicKey,
  type KeyObject,
  randomBytes,
  verify as verifySignature,
} from 'node:crypto';
import {
  HOST_DEVICE_PROOF_NONCE_LIFETIME_MS,
  hostDeviceProofMessage,
  parseHostDeviceProof,
} from '@kontourai/station-shared/host-device-proof';
import { pinnedHostScopePin } from './pinned-host-scope.js';

const MAX_PER_DEVICE = 8;
const MAX_OUTSTANDING = 256;

interface IssuedNonce {
  readonly deviceId: string;
  readonly expiresAt: number;
}

/**
 * Nonces issued to host-enrolled devices. Held by the pinned listener and
 * discarded with it, so a restart or a new identity invalidates every one.
 */
export class HostDeviceProofNonces {
  readonly #issued = new Map<string, IssuedNonce>();
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  /** A fresh nonce for `deviceId`, or undefined while it holds its limit. */
  issue(deviceId: string): { nonce: string; expiresAt: number } | undefined {
    this.#sweep();
    let held = 0;
    for (const entry of this.#issued.values())
      if (entry.deviceId === deviceId) held += 1;
    if (held >= MAX_PER_DEVICE || this.#issued.size >= MAX_OUTSTANDING)
      return undefined;
    const nonce = randomBytes(32).toString('base64url');
    const expiresAt = this.#now() + HOST_DEVICE_PROOF_NONCE_LIFETIME_MS;
    this.#issued.set(nonce, { deviceId, expiresAt });
    return { nonce, expiresAt };
  }

  /**
   * Spends `nonce` and says whether it was live and issued to `deviceId`.
   * Spent by its first presentation, whatever the outcome.
   */
  take(deviceId: string, nonce: string): boolean {
    const entry = this.#issued.get(nonce);
    this.#issued.delete(nonce);
    return (
      entry !== undefined &&
      entry.deviceId === deviceId &&
      entry.expiresAt > this.#now()
    );
  }

  clear(): void {
    this.#issued.clear();
  }

  #sweep(): void {
    const now = this.#now();
    for (const [nonce, entry] of this.#issued)
      if (entry.expiresAt <= now) this.#issued.delete(nonce);
  }
}

/** What the pairing store holds for a live host-enrolled credential. */
export interface HostDeviceBinding {
  readonly deviceId: string;
  readonly mintKind: 'desktop-host' | 'cli-host';
  readonly pin: string;
  /** base64url of the uncompressed P-256 point. */
  readonly deviceKey: string;
}

export interface HostDeviceProofInput {
  /** The proof header as received. */
  readonly header: string;
  readonly method: string;
  /** Path and query as received. */
  readonly target: string;
  readonly body: Uint8Array;
}

function publicKeyFromPoint(point: string): KeyObject | undefined {
  const bytes = Buffer.from(point, 'base64url');
  if (bytes.byteLength !== 65 || bytes[0] !== 0x04) return undefined;
  try {
    return createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: bytes.subarray(1, 33).toString('base64url'),
        y: bytes.subarray(33).toString('base64url'),
      },
    });
  } catch {
    return undefined;
  }
}

/**
 * The authentication boundary's check: whether `proof` holds for
 * `credential` on this request. True only for a live `desktop-host`
 * credential on the pinned listener under its own pin, a nonce issued to
 * that device and not yet spent, and a signature by its enrolled key over
 * this method, target, nonce and body.
 */
export function hostDeviceProofVerifier(deps: {
  binding(credential: string): HostDeviceBinding | undefined;
  nonces(): HostDeviceProofNonces | undefined;
}): (credential: string, proof: HostDeviceProofInput) => boolean {
  return (credential, proof) => {
    const parsed = parseHostDeviceProof(proof.header);
    const binding = deps.binding(credential);
    const pin = pinnedHostScopePin();
    const nonces = deps.nonces();
    if (
      !parsed ||
      !binding ||
      binding.mintKind !== 'desktop-host' ||
      pin === undefined ||
      pin !== binding.pin ||
      !nonces
    ) {
      return false;
    }
    // Spent before the signature is checked: a nonce is good for one try.
    if (!nonces.take(binding.deviceId, parsed.nonce)) return false;
    const key = publicKeyFromPoint(binding.deviceKey);
    if (!key) return false;
    try {
      return verifySignature(
        'sha256',
        hostDeviceProofMessage({
          pin: binding.pin,
          deviceId: binding.deviceId,
          method: proof.method.toUpperCase(),
          target: proof.target,
          nonce: parsed.nonce,
          body: proof.body,
        }),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(parsed.signature, 'base64url'),
      );
    } catch {
      return false;
    }
  };
}

const provenRequests = new WeakMap<Request, string>();

/** Records that `request` carried a proof that held for `credential`. */
export function markHostDeviceProven(
  request: Request,
  credential: string,
): void {
  provenRequests.set(request, credential);
}

/** Whether `request` carried a proof that held for exactly `credential`. */
export function isHostDeviceProven(
  request: Request,
  credential: string,
): boolean {
  return provenRequests.get(request) === credential;
}

/** Carries the proof to the request that replaces `from` (a rewrapped body). */
export function transferHostDeviceProof(from: Request, to: Request): void {
  const credential = provenRequests.get(from);
  if (credential !== undefined) provenRequests.set(to, credential);
}
