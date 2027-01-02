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
  randomUUID,
  sign,
  X509Certificate,
} from 'node:crypto';
import { rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { join } from 'node:path';
import { Readable } from 'node:stream';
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
 * The connection every pinned request uses: `127.0.0.1` on the published
 * port, the home's certificate as the only trust anchor, TLS 1.3, and a
 * fresh connection and handshake each time.
 */
function pinnedConnection(host: PinnedHost): RequestOptions {
  return {
    host: '127.0.0.1',
    port: host.tlsPort,
    ca: [host.certificatePem],
    rejectUnauthorized: true,
    minVersion: 'TLSv1.3',
    // A fresh connection and handshake for every request.
    agent: false,
  };
}

/**
 * What a failed connection means to the person, built only from the error's
 * code. The network error's own text is dropped on purpose: a peer controls
 * parts of it (the names in a certificate that failed to verify), and these
 * messages reach the person's terminal. The state says which of the two it
 * was. It never hands back the error it was given.
 */
function connectionFailure(error: NodeJS.ErrnoException): PinnedHostError {
  const unreachable = UNREACHABLE_CODES.has(error.code ?? '');
  return new PinnedHostError(
    unreachable
      ? 'unreachable'
      : // A certificate that does not chain to the pin, a wrong address, or
        // something that does not speak TLS 1.3 at all.
        'identity-mismatch',
    unreachable
      ? 'Station is not responding.'
      : 'Something other than this Station is answering on its port.',
  );
}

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
    // The error this request ended itself with. `destroy(error)` reports it
    // again as the socket's own error, so the handlers settle with this one
    // and never re-read what the socket said.
    let endedWith: PinnedHostError | undefined;
    const outgoing = httpsRequest(
      {
        ...pinnedConnection(host),
        method: request.method,
        path: request.path,
        headers: request.headers,
        timeout: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let received = 0;
        response.on('data', (chunk: Buffer) => {
          received += chunk.byteLength;
          if (received > maxResponseBytes) {
            endedWith = new PinnedHostError(
              'unreachable',
              'The response was too large.',
            );
            outgoing.destroy(endedWith);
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
        response.on('error', (error: NodeJS.ErrnoException) =>
          reject(endedWith ?? connectionFailure(error)),
        );
      },
    );
    outgoing.on('timeout', () => {
      endedWith = new PinnedHostError(
        'unreachable',
        'Station did not respond in time.',
      );
      outgoing.destroy(endedWith);
    });
    outgoing.on('error', (error: NodeJS.ErrnoException) =>
      reject(endedWith ?? connectionFailure(error)),
    );
    outgoing.end(request.body);
  });
}

/** Statuses whose response has no body, which `Response` refuses one for. */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function responseHeaders(incoming: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      headers.append(name, item);
    }
  }
  return headers;
}

function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ??
    new DOMException('This operation was aborted', 'AbortError')
  );
}

/**
 * `fetch` over a fresh pinned connection, for a client that speaks `fetch`
 * (the SDK's authenticated transport). It keeps every property of
 * {@link pinnedHostRequest}: nothing is written before the handshake has
 * verified the pinned key, no redirect is followed and no proxy is used.
 * The response body streams, so event streams work.
 *
 * `path` is the request target on the pinned listener; the caller decides
 * which of its URLs are sent here.
 */
export async function pinnedHostFetch(
  host: PinnedHost,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new TypeError('A pinned request needs a path on the listener.');
  }
  const signal = init.signal ?? undefined;
  if (signal?.aborted) throw abortReason(signal);
  const headers = new Headers(init.headers);
  let body: Buffer | undefined;
  if (init.body !== undefined && init.body !== null) {
    // `Response` reads every kind of body `fetch` accepts, and names the
    // content type of the ones that imply one.
    const encoded = new Response(init.body);
    body = Buffer.from(await encoded.arrayBuffer());
    const type = encoded.headers.get('content-type');
    if (type && !headers.has('content-type')) headers.set('content-type', type);
  }
  const outgoingHeaders: Record<string, string> = {};
  headers.forEach((value, name) => {
    // The connection decides these, never the caller.
    if (name === 'host' || name === 'connection') return;
    outgoingHeaders[name] = value;
  });
  if (body) outgoingHeaders['content-length'] = String(body.byteLength);
  return await new Promise<Response>((resolve, reject) => {
    const outgoing = httpsRequest(
      {
        ...pinnedConnection(host),
        method: (init.method ?? 'GET').toUpperCase(),
        path,
        headers: outgoingHeaders,
      },
      (incoming) => {
        const status = incoming.statusCode ?? 0;
        const stream = NULL_BODY_STATUSES.has(status)
          ? null
          : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>);
        if (!stream) incoming.resume();
        try {
          resolve(
            new Response(stream, {
              status,
              statusText: incoming.statusMessage ?? '',
              headers: responseHeaders(incoming),
            }),
          );
        } catch (error) {
          incoming.destroy();
          reject(error);
        }
      },
    );
    const onAbort = () => outgoing.destroy(abortReason(signal!) as Error);
    signal?.addEventListener('abort', onAbort, { once: true });
    outgoing.on('close', () => signal?.removeEventListener('abort', onAbort));
    outgoing.on('error', (error: NodeJS.ErrnoException) => {
      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }
      reject(connectionFailure(error));
    });
    outgoing.end(body);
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
  // The host's own code never enters a message. Messages reach the person's
  // terminal, and a refusal is named by one of our own states.
  const state = REFUSAL_STATES[code] ?? 'enrollment-refused';
  return new PinnedHostError(
    state,
    `Station refused the connection request (${state}).`,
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
 * One host enrollment exchange: writes a single-use request into the
 * owner-only home, proves its nonce over the pinned connection, and returns
 * what the host answered the completion with.
 */
async function runHostEnrollment(input: {
  home: string;
  purpose: HostEnrollmentPurpose;
  clientId: string;
  deviceName: string;
  deviceKey?: KeyObject;
  expectedPin?: string;
  now?: () => number;
}): Promise<{
  environmentId: string;
  pin: string;
  deviceKey: KeyObject;
  result: Record<string, unknown>;
}> {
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
  if (!result || result.environmentId !== environmentId) {
    throw new PinnedHostError(
      'enrollment-refused',
      'Station returned a malformed enrollment result.',
    );
  }
  return { environmentId, pin: host.pin, deviceKey, result };
}

/**
 * Enrolls with the Station serving `home`: writes a single-use request into
 * the owner-only home, proves its nonce over the pinned connection, and
 * returns the credential the host issued. Call it only when a person asked
 * to connect.
 */
export async function enrollWithPinnedHost(input: {
  home: string;
  purpose: Exclude<HostEnrollmentPurpose, 'browser' | 'api-docs'>;
  /** This client install's stable id. */
  clientId: string;
  deviceName: string;
  /** The client's device key; a new one is generated when absent. */
  deviceKey?: KeyObject;
  /** Refuse a home whose identity is not this one. */
  expectedPin?: string;
  now?: () => number;
}): Promise<HostEnrollmentResult> {
  const { environmentId, pin, deviceKey, result } =
    await runHostEnrollment(input);
  const device = result.device as
    | (Record<string, unknown> & { id?: unknown; name?: unknown })
    | undefined;
  if (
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
    pin,
    deviceKey,
  };
}

/** The single-use capability a browser link carries. */
const BROWSER_SIGN_IN_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Asks the Station serving `home` for a single-use browser sign-in link,
 * with the same proof of access to the home as enrollment. The host issues
 * no credential for it: the browser redeems the token for a session of its
 * own. A fresh link replaces any unspent one.
 */
export async function requestPinnedBrowserSignIn(input: {
  home: string;
  deviceName: string;
  /** Which link: the Station UI's (the default) or the API docs page's. */
  purpose?: Extract<HostEnrollmentPurpose, 'browser' | 'api-docs'>;
  now?: () => number;
}): Promise<{ environmentId: string; token: string }> {
  const { environmentId, result } = await runHostEnrollment({
    ...input,
    purpose: input.purpose ?? 'browser',
    // Nothing is recorded for this request, so nothing needs to recognize
    // it again: a fresh id and key each time.
    clientId: randomUUID(),
  });
  if (
    typeof result.token !== 'string' ||
    !BROWSER_SIGN_IN_TOKEN_PATTERN.test(result.token)
  ) {
    throw new PinnedHostError(
      'enrollment-refused',
      'Station returned a malformed sign-in link.',
    );
  }
  return { environmentId, token: result.token };
}
