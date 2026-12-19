import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { StationProfileCredentialRef } from '@kontourai/station-contracts';

/**
 * Platform-keyring boundary for profile credentials. Metadata stores only the
 * ref; implementations must never substitute an ordinary file-backed store.
 * The production adapter is installed by the runtime packaging layer, while
 * tests supply this explicit in-memory seam.
 */
export interface ProfileCredentialStore {
  get(ref: StationProfileCredentialRef): string | undefined;
  set(ref: StationProfileCredentialRef, credential: string): void;
  delete(ref: StationProfileCredentialRef): void;
  status(
    ref: StationProfileCredentialRef,
  ): 'available' | 'missing' | 'unavailable';
}

const unavailableStore: ProfileCredentialStore = {
  get: () => undefined,
  set: () => {
    throw new Error(
      'The OS credential store is unavailable. Station refused to write a bearer credential to saved Station metadata.',
    );
  },
  delete: () => {
    throw new Error('The OS credential store is unavailable.');
  },
  status: () => 'unavailable',
};

let credentialStore: ProfileCredentialStore = unavailableStore;

/**
 * Host-enrolled credentials (#6019) may be sent only over a TLS connection
 * pinned to the Station home's identity key. Every reference in this
 * namespace is refused by every path that does not pin the listener, in this
 * CLI and in the Station app (`REFERENCE_PREFIX` in
 * `src-desktop/src/pinned_local_service.rs`, matched without regard to case).
 *
 * The CLI's own enrollments live in a sub-namespace,
 * {@link CLI_HOST_ENROLLED_PREFIX}, so an app build that predates the CLI's
 * pinned client still refuses them. Even those are never returned by
 * {@link getProfileCredentialStore}: only the pinned transport reads them,
 * through {@link readCliHostCredential}. The app's own are never read here
 * at all; the CLI may still delete one.
 */
const HOST_ENROLLED_PREFIX = 'host-enrolled:';
export const CLI_HOST_ENROLLED_PREFIX = 'host-enrolled:cli:';
const CLI_HOST_ENROLLED_ID =
  /^host-enrolled:cli:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isHostEnrolledCredentialRef(
  ref: StationProfileCredentialRef,
): boolean {
  return ref.id.toLowerCase().startsWith(HOST_ENROLLED_PREFIX);
}

/** A reference this CLI minted when it enrolled with a pinned host. */
export function isCliHostCredentialRef(
  ref: StationProfileCredentialRef,
): boolean {
  return ref.kind === 'station-bearer' && CLI_HOST_ENROLLED_ID.test(ref.id);
}

function refuseHostEnrolled(ref: StationProfileCredentialRef): void {
  if (isCliHostCredentialRef(ref))
    throw new Error(
      'This saved Station’s credential is sent only over its private connection to this computer, never by this command.',
    );
  if (isHostEnrolledCredentialRef(ref))
    throw new Error(
      'This saved Station is the Station app’s private connection to this computer. The CLI cannot use it; pair the CLI with `station stations pair` instead.',
    );
}

export function getProfileCredentialStore(): ProfileCredentialStore {
  const store = credentialStore;
  return {
    get(ref) {
      refuseHostEnrolled(ref);
      return store.get(ref);
    },
    set(ref, credential) {
      refuseHostEnrolled(ref);
      store.set(ref, credential);
    },
    delete: (ref) => store.delete(ref),
    status: (ref) =>
      isCliHostCredentialRef(ref)
        ? store.status(ref)
        : isHostEnrolledCredentialRef(ref)
          ? 'unavailable'
          : store.status(ref),
  };
}

/**
 * What the keychain holds for a CLI host enrollment: the credential and,
 * beside it, what binds it to one listener. Saved Station metadata is
 * shared with the Station app and older readers refuse unknown fields, so
 * none of this is in `profiles.json`; a profile edit cannot change it.
 */
export interface CliHostCredential {
  credential: string;
  /** Base64url SHA-256 of the home identity key's SubjectPublicKeyInfo. */
  pin: string;
  /** The Station home whose identity and published port are used. */
  home: string;
  /** PKCS#8 of the device key, base64url, so a re-enrollment replaces. */
  deviceKey: string;
}

const CLI_HOST_CREDENTIAL_SCHEMA = 'station-cli-host-credential/v1';
const PIN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

function parseCliHostCredential(value: string): CliHostCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = undefined;
  }
  const record = parsed as Record<string, unknown> | undefined;
  if (
    !record ||
    typeof record !== 'object' ||
    record.schema !== CLI_HOST_CREDENTIAL_SCHEMA ||
    typeof record.credential !== 'string' ||
    record.credential.length === 0 ||
    record.credential.length > 16 * 1024 ||
    typeof record.pin !== 'string' ||
    !PIN_PATTERN.test(record.pin) ||
    typeof record.home !== 'string' ||
    !isAbsolute(record.home) ||
    typeof record.deviceKey !== 'string' ||
    !BASE64URL_PATTERN.test(record.deviceKey)
  ) {
    throw new Error(
      'This saved Station’s private-connection credential is unreadable. Run `station mcp-clients authorize --station=<name>` to connect again.',
    );
  }
  return {
    credential: record.credential,
    pin: record.pin,
    home: record.home,
    deviceKey: record.deviceKey,
  };
}

/**
 * The pinned transport's read of a CLI host enrollment. `undefined` when
 * the keychain has no entry; a throw when the entry is not one this CLI
 * wrote, so a credential is never sent without its binding.
 */
export function readCliHostCredential(
  ref: StationProfileCredentialRef,
  store: ProfileCredentialStore = credentialStore,
): CliHostCredential | undefined {
  if (!isCliHostCredentialRef(ref))
    throw new Error('Not a CLI host-enrolled credential reference.');
  const value = store.get(ref);
  return value === undefined ? undefined : parseCliHostCredential(value);
}

export function writeCliHostCredential(
  ref: StationProfileCredentialRef,
  value: CliHostCredential,
  store: ProfileCredentialStore = credentialStore,
): void {
  if (!isCliHostCredentialRef(ref))
    throw new Error('Not a CLI host-enrolled credential reference.');
  store.set(
    ref,
    JSON.stringify({ schema: CLI_HOST_CREDENTIAL_SCHEMA, ...value }),
  );
}

/** One CLI host enrollment owns one immutable keyring account. */
export function newCliHostCredentialRef(
  transactionId: string = randomUUID(),
): StationProfileCredentialRef {
  return profileCredentialRef(`${CLI_HOST_ENROLLED_PREFIX}${transactionId}`);
}

/** Test/runtime bootstrap seam; callers must install an OS-keyring adapter. */
export function setProfileCredentialStore(store: ProfileCredentialStore): void {
  credentialStore = store;
}

export function profileCredentialRef(id: string): StationProfileCredentialRef {
  if (!id || id.trim().length === 0)
    throw new Error('A credential reference id cannot be empty.');
  return { kind: 'station-bearer', id };
}

/** A bearer may cross HTTPS, or an IP-literal loopback HTTP transport only. */
export function isCredentialTransportAllowed(endpoint: string): boolean {
  const url = new URL(endpoint);
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  return (
    url.hostname === '127.0.0.1' ||
    url.hostname === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
  );
}

export function assertCredentialTransportAllowed(endpoint: string): void {
  if (!isCredentialTransportAllowed(endpoint)) {
    throw new Error(
      `Station bearer credentials require HTTPS or IP-literal loopback HTTP (refusing ${new URL(endpoint).origin}).`,
    );
  }
}

/**
 * One local self-authorization owns one immutable keyring account, in the
 * exact id shape the desktop's self-provision mints
 * (`src-desktop/src/lib.rs`: `local-grant:<uuid>`), so a shared
 * `profiles.json` never carries two spellings for the same mint kind.
 */
export function newLocalGrantCredentialRef(
  transactionId: string = randomUUID(),
): StationProfileCredentialRef {
  if (!transactionId || transactionId.trim().length === 0)
    throw new Error('A local-grant credential transaction id cannot be empty.');
  return profileCredentialRef(`local-grant:${transactionId}`);
}

/** One pairing attempt owns one immutable keyring account. */
export function newPairingCredentialRef(
  environmentId: string,
  transactionId: string = randomUUID(),
): StationProfileCredentialRef {
  if (!environmentId || environmentId.trim().length === 0)
    throw new Error('A pairing environment id cannot be empty.');
  if (!transactionId || transactionId.trim().length === 0)
    throw new Error('A pairing credential transaction id cannot be empty.');
  return profileCredentialRef(`pairing:${environmentId}:${transactionId}`);
}
