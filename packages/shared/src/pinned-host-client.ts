/**
 * The Node client of the pinned local listener (#6019,
 * `docs/design/local-host-trust.md`), for the CLI and for tests. The desktop
 * app implements the same in Rust.
 *
 * It trusts one thing: the identity certificate in the owner-only Station
 * home. A request is sent only on a TLS 1.3 connection to `127.0.0.1` whose
 * certificate chains to that key. Anything else holding the port (another
 * Station's key, plain HTTP, nothing at all) gets a refused handshake and
 * not one byte of the request.
 */
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
  X509Certificate,
} from 'node:crypto';
import { rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';
import {
  PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
} from '@kontourai/station-contracts/environment-security';
import {
  HOST_ENROLLMENT_CHALLENGE_PATTERN,
  HOST_ENROLLMENT_NONCE_BYTES,
  HOST_ENROLLMENT_REQUEST_LIFETIME_MS,
  type HostEnrollmentPurpose,
  type HostEnrollmentRequestFile,
  type HostEnrollmentTranscript,
  hostEnrollmentCompleteMessage,
  hostEnrollmentMac,
  hostEnrollmentRequestMessage,
  hostEnrollmentRequestsDirectory,
  hostTlsEndpointPath,
  parseHostTlsEndpoint,
} from './host-enrollment.js';
import {
  assertOwnerOnlyDirectorySync,
  OwnerOnlyFileError,
  readOwnerOnlyFileSync,
  writeOwnerOnlyFileSync,
} from './owner-only-file.js';

const MAX_CERTIFICATE_FILE_BYTES = 8192;
const MAX_ENDPOINT_FILE_BYTES = 256;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;

/**
 * Why a local Station could not be reached safely. Each is a state the
 * person can act on; none of them falls back to an unpinned connection.
 */
export type PinnedHostFailure =
  /** The home has no identity certificate: the Station predates this. */
  | 'host-too-old'
  /** The identity or request files are not private to this user. */
  | 'home-unsafe'
  /** The home's identity key is not the one this client pinned. */
  | 'identity-changed'
  /** Something answered on the port that could not prove the pinned key. */
  | 'identity-mismatch'
  /** No pinned listener is published, or nothing answered on its port. */
  | 'unreachable'
  | 'enrollment-expired'
  | 'enrollment-limited'
  | 'enrollment-refused'
  /** The pinned listener is off: its Feature Preview is not enabled. */
  | 'preview-disabled';

export class PinnedHostError extends Error {
  constructor(
    readonly state: PinnedHostFailure,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'PinnedHostError';
  }
}

export interface PinnedHost {
  /** PEM of the home's identity certificate: the only trust anchor. */
  readonly certificatePem: string;
  /** Base64url SHA-256 of the identity key's SubjectPublicKeyInfo. */
  readonly pin: string;
  /** Where the home's Station said its pinned listener is. A hint. */
  readonly tlsPort: number;
}

/**
 * Reads the home's identity certificate and the published listener port.
 * With `expectedPin`, refuses a home whose key is not that one: a client
 * that already holds a credential never adopts a new identity on its own.
 */
export function resolvePinnedHost(
  home: string,
  expectedPin?: string,
): PinnedHost {
  const securityDirectory = join(home, 'security');
  let pem: string;
  try {
    assertOwnerOnlyDirectorySync(securityDirectory, home);
    pem = readOwnerOnlyFileSync(
      join(securityDirectory, 'host-identity.crt'),
      MAX_CERTIFICATE_FILE_BYTES,
    ).toString('utf8');
  } catch (error) {
    if (error instanceof OwnerOnlyFileError && error.reason === 'missing') {
      throw new PinnedHostError(
        'host-too-old',
        'This Station home has no identity certificate.',
      );
    }
    throw new PinnedHostError(
      'home-unsafe',
      error instanceof Error ? error.message : 'Unsafe Station home.',
      { cause: error },
    );
  }
  // Exactly one anchor: a file with a second certificate is not ours.
  if ((pem.match(/-----BEGIN CERTIFICATE-----/g) ?? []).length !== 1) {
    throw new PinnedHostError(
      'home-unsafe',
      'The Station identity certificate file is malformed.',
    );
  }
  let pin: string;
  try {
    pin = createHash('sha256')
      .update(
        new X509Certificate(pem).publicKey.export({
          type: 'spki',
          format: 'der',
        }),
      )
      .digest('base64url');
  } catch (error) {
    throw new PinnedHostError(
      'home-unsafe',
      'The Station identity certificate could not be read.',
      { cause: error },
    );
  }
  if (expectedPin !== undefined && expectedPin !== pin) {
    throw new PinnedHostError(
      'identity-changed',
      'The identity of the Station in this home has changed.',
    );
  }
  let tlsPort: number | undefined;
  try {
    tlsPort = parseHostTlsEndpoint(
      JSON.parse(
        readOwnerOnlyFileSync(
          hostTlsEndpointPath(home),
          MAX_ENDPOINT_FILE_BYTES,
        ).toString('utf8'),
      ),
    )?.tlsPort;
  } catch {
    tlsPort = undefined;
  }
  if (tlsPort === undefined) {
    throw new PinnedHostError(
      'unreachable',
      'No Station is serving a private connection for this home.',
    );
  }
  return Object.freeze({ certificatePem: pem, pin, tlsPort });
}

export interface PinnedHostResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** Errors that mean the connection never reached a listener. */
const UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

/**
 * One request over a fresh pinned connection. No connection is reused, no
 * redirect is followed, no proxy is used and no session is resumed; the
 * method, path, headers and body are written only after the handshake has
 * verified the pinned key.
 */
export function pinnedHostRequest(
  host: PinnedHost,
  request: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: Uint8Array | string;
    timeoutMs?: number;
    maxResponseBytes?: number;
  },
): Promise<PinnedHostResponse> {
  const maxResponseBytes =
    request.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  return new Promise((resolve, reject) => {
    const outgoing = httpsRequest(
      {
        host: '127.0.0.1',
        port: host.tlsPort,
        method: request.method,
        path: request.path,
        headers: request.headers,
        ca: [host.certificatePem],
        rejectUnauthorized: true,
        minVersion: 'TLSv1.3',
        // A fresh connection and handshake for every request.
        agent: false,
        timeout: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let received = 0;
        response.on('data', (chunk: Buffer) => {
          received += chunk.byteLength;
          if (received > maxResponseBytes) {
            outgoing.destroy(
              new PinnedHostError('unreachable', 'The response was too large.'),
            );
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
        response.on('error', reject);
      },
    );
    outgoing.on('timeout', () =>
      outgoing.destroy(
        new PinnedHostError('unreachable', 'Station did not respond in time.'),
      ),
    );
    outgoing.on('error', (error: NodeJS.ErrnoException) => {
      if (error instanceof PinnedHostError) {
        reject(error);
        return;
      }
      reject(
        new PinnedHostError(
          UNREACHABLE_CODES.has(error.code ?? '')
            ? 'unreachable'
            : // A certificate that does not chain to the pin, a wrong
              // address, or something that does not speak TLS 1.3 at all.
              'identity-mismatch',
          UNREACHABLE_CODES.has(error.code ?? '')
            ? 'Station is not responding.'
            : 'Something other than this Station is answering on its port.',
          { cause: error },
        ),
      );
    });
    outgoing.end(request.body);
  });
}

function devicePoint(publicKey: KeyObject): string {
  const jwk = publicKey.export({ format: 'jwk' });
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? '', 'base64url'),
    Buffer.from(jwk.y ?? '', 'base64url'),
  ]).toString('base64url');
}

const REFUSAL_STATES: Record<string, PinnedHostFailure> = {
  enrollment_expired: 'enrollment-expired',
  enrollment_limited: 'enrollment-limited',
  enrollment_refused: 'enrollment-refused',
  home_unsafe: 'home-unsafe',
  feature_preview_disabled: 'preview-disabled',
};

function parseJson(body: Buffer): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(body.toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function refusal(response: PinnedHostResponse): PinnedHostError {
  const body = parseJson(response.body);
  const nested = body?.error as { code?: unknown } | undefined;
  const code =
    typeof body?.code === 'string'
      ? body.code
      : typeof body?.error === 'string'
        ? body.error
        : typeof nested?.code === 'string'
          ? nested.code
          : '';
  return new PinnedHostError(
    REFUSAL_STATES[code] ?? 'enrollment-refused',
    `Station refused the connection request (${code || response.status}).`,
  );
}

export interface HostEnrollmentResult {
  environmentId: string;
  /** The paired-device record, as the Devices list shows it. */
  device: Record<string, unknown> & { id: string; name: string };
  /** The credential. Present it only through {@link pinnedHostRequest}. */
  credential: string;
  /** The identity pin to store beside the credential. */
  pin: string;
  /** The device key this enrollment registered. */
  deviceKey: KeyObject;
}

/**
 * Enrolls with the Station serving `home`: writes a single-use request into
 * the owner-only home, proves its nonce over the pinned connection, and
 * returns the credential the host issued. Call it only when a person asked
 * to connect.
 */
export async function enrollWithPinnedHost(input: {
  home: string;
  purpose: HostEnrollmentPurpose;
  /** This client install's stable id. */
  clientId: string;
  deviceName: string;
  /** The client's device key; a new one is generated when absent. */
  deviceKey?: KeyObject;
  /** Refuse a home whose identity is not this one. */
  expectedPin?: string;
  now?: () => number;
}): Promise<HostEnrollmentResult> {
  const now = input.now ?? Date.now;
  const host = resolvePinnedHost(input.home, input.expectedPin);
  const handshake = await pinnedHostRequest(host, {
    method: 'GET',
    path: PUBLIC_STATION_HANDSHAKE_PATH,
  });
  const environmentId = parseJson(handshake.body)?.environmentId;
  if (handshake.status !== 200 || typeof environmentId !== 'string') {
    throw handshake.status === 404
      ? refusal(handshake)
      : new PinnedHostError(
          'unreachable',
          'Station did not describe itself on its private connection.',
        );
  }

  const deviceKey =
    input.deviceKey ??
    generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  const id = randomBytes(32).toString('hex');
  const nonce = randomBytes(HOST_ENROLLMENT_NONCE_BYTES);
  const directory = hostEnrollmentRequestsDirectory(input.home);
  const requestPath = join(directory, id);
  const file: HostEnrollmentRequestFile = {
    schemaVersion: 1,
    nonce: nonce.toString('base64url'),
    expiresAt: now() + HOST_ENROLLMENT_REQUEST_LIFETIME_MS,
  };
  try {
    assertOwnerOnlyDirectorySync(directory, input.home);
    writeOwnerOnlyFileSync(requestPath, Buffer.from(JSON.stringify(file)), {
      exclusive: true,
    });
  } catch (error) {
    if (error instanceof OwnerOnlyFileError && error.reason === 'missing') {
      throw new PinnedHostError(
        'unreachable',
        'This Station is not accepting connection requests.',
      );
    }
    throw new PinnedHostError(
      'home-unsafe',
      error instanceof Error ? error.message : 'Unsafe Station home.',
      { cause: error },
    );
  }

  const transcript: HostEnrollmentTranscript = {
    id,
    clientId: input.clientId,
    environmentId,
    purpose: input.purpose,
    deviceKey: devicePoint(createPublicKey(deviceKey)),
    deviceName: input.deviceName,
    pin: host.pin,
  };
  const { pin: _pin, ...fields } = transcript;
  let challenge: unknown;
  try {
    const reserved = await pinnedHostRequest(host, {
      method: 'POST',
      path: PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...fields,
        mac: hostEnrollmentMac(
          nonce,
          hostEnrollmentRequestMessage(transcript),
        ).toString('base64url'),
      }),
    });
    if (reserved.status !== 200) throw refusal(reserved);
    challenge = parseJson(reserved.body)?.challenge;
  } finally {
    // The host deletes the file when it takes it; this covers a request
    // that never arrived.
    rmSync(requestPath, { force: true });
  }
  if (
    typeof challenge !== 'string' ||
    !HOST_ENROLLMENT_CHALLENGE_PATTERN.test(challenge)
  ) {
    throw new PinnedHostError(
      'enrollment-refused',
      'Station returned a malformed challenge.',
    );
  }

  const message = hostEnrollmentCompleteMessage(transcript, challenge);
  const completed = await pinnedHostRequest(host, {
    method: 'POST',
    path: `${PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH}/${id}/complete`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mac: hostEnrollmentMac(nonce, message).toString('base64url'),
      signature: sign('sha256', message, {
        key: deviceKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url'),
    }),
  });
  if (completed.status !== 200) throw refusal(completed);
  const result = parseJson(completed.body);
  const device = result?.device as
    | (Record<string, unknown> & { id?: unknown; name?: unknown })
    | undefined;
  if (
    !result ||
    result.environmentId !== environmentId ||
    typeof result.credential !== 'string' ||
    result.credential.length === 0 ||
    !device ||
    typeof device.id !== 'string' ||
    typeof device.name !== 'string'
  ) {
    throw new PinnedHostError(
      'enrollment-refused',
      'Station returned a malformed enrollment result.',
    );
  }
  return {
    environmentId,
    device: device as HostEnrollmentResult['device'],
    credential: result.credential,
    pin: host.pin,
    deviceKey,
  };
}
