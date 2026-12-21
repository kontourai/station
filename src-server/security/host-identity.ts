/**
 * The identity key of a Station home (#6019, `docs/design/local-host-trust.md`).
 *
 * A P-256 key pair kept under `<home>/security`. The desktop app and the CLI
 * pin its public half and talk to a local Station only over TLS whose
 * certificate that key signed, so a process that merely holds the Station's
 * port can prove nothing.
 *
 * The key belongs to the home, not to a process or a supervisor: app-only
 * and background Stations on one home share it. The private key is read into
 * this process and goes nowhere else. It is never placed in the environment,
 * in arguments, in a log, or in any response.
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  X509Certificate,
} from 'node:crypto';
import { chmodSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import {
  ensureOwnerOnlyDirectorySync,
  OwnerOnlyFileError,
  readOwnerOnlyFileSync,
  writeOwnerOnlyFileSync,
} from '@kontourai/station-shared/owner-only-file';
import {
  ensureWindowsDirectoriesTrusted,
  hardenWindowsPathsTrusted,
  runWindowsTrustCommand,
} from '@kontourai/station-shared/windows-path-trust';
import {
  certificatePem,
  encodeHostIdentityCertificate,
  encodeHostListenerCertificate,
  hostIdentityPin,
} from './host-identity-certificate.js';

const KEY_FILE = 'host-identity.key';
const CERTIFICATE_FILE = 'host-identity.crt';
const MAX_KEY_FILE_BYTES = 4096;
const MAX_CERTIFICATE_FILE_BYTES = 8192;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Backdating absorbs a clock that was corrected after the file was written. */
const IDENTITY_BACKDATE_MS = DAY_MS;
const IDENTITY_LIFETIME_MS = 30 * 365 * DAY_MS;
/** The certificate is issued again, for the same key, this long before it ends. */
const IDENTITY_REISSUE_MARGIN_MS = 365 * DAY_MS;
const LISTENER_BACKDATE_MS = 5 * 60 * 1000;
/** How long one listener certificate is valid. */
export const HOST_LISTENER_CERTIFICATE_LIFETIME_MS = 7 * DAY_MS;

/** The identity exists but cannot be used. Carries no key material. */
export class HostIdentityError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'HostIdentityError';
  }
}

export interface HostListenerCertificate {
  /** PKCS#8 PEM of a key generated for this certificate alone. */
  key: string;
  /** PEM of the listener certificate. */
  cert: string;
  notAfter: Date;
}

export interface HostIdentity {
  /** Base64url SHA-256 of the identity key's SubjectPublicKeyInfo. */
  readonly pin: string;
  /** PEM of the identity certificate, as stored in the home. */
  readonly certificatePem: string;
  /** A new listener key and a certificate for it, signed by the identity key. */
  issueListenerCertificate(now?: Date): HostListenerCertificate;
}

export function hostIdentityPaths(homeDir: string): {
  directory: string;
  keyPath: string;
  certificatePath: string;
} {
  const directory = join(homeDir, 'security');
  return {
    directory,
    keyPath: join(directory, KEY_FILE),
    certificatePath: join(directory, CERTIFICATE_FILE),
  };
}

function protectOnWindows(temporaryPath: string): void {
  hardenWindowsPathsTrusted(runWindowsTrustCommand, [
    { kind: 'file', path: temporaryPath },
  ]);
}

/**
 * The host owns `<home>/security`. An older home may have created it with
 * access for the group or others; the host narrows its own directory before
 * the identity key is placed in it. A directory another user owns is left
 * alone and refused by the check that follows.
 */
function narrowOwnDirectory(directory: string): void {
  if (process.platform === 'win32') return;
  try {
    const info = lstatSync(directory);
    if (
      info.isDirectory() &&
      !info.isSymbolicLink() &&
      info.uid === process.getuid?.() &&
      (info.mode & 0o077) !== 0
    ) {
      chmodSync(directory, 0o700);
    }
  } catch {
    // Absent: created below with the right mode.
  }
}

function readPrivateKey(keyPath: string): KeyObject | undefined {
  let pem: Buffer;
  try {
    pem = readOwnerOnlyFileSync(keyPath, MAX_KEY_FILE_BYTES);
  } catch (error) {
    if (error instanceof OwnerOnlyFileError && error.reason === 'missing') {
      return undefined;
    }
    throw new HostIdentityError(
      `The Station identity key at ${keyPath} is not private to this user.`,
      { cause: error },
    );
  }
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: pem, format: 'pem' });
  } catch {
    // The parser's message could quote key material.
    throw new HostIdentityError(
      `The Station identity key at ${keyPath} could not be read.`,
    );
  }
  if (
    key.asymmetricKeyType !== 'ec' ||
    key.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
  ) {
    throw new HostIdentityError(
      `The Station identity key at ${keyPath} is not a P-256 key.`,
    );
  }
  return key;
}

function usableCertificate(
  certificatePath: string,
  privateKey: KeyObject,
  now: Date,
): string | undefined {
  let pem: string;
  try {
    pem = readOwnerOnlyFileSync(
      certificatePath,
      MAX_CERTIFICATE_FILE_BYTES,
    ).toString('utf8');
  } catch {
    return undefined;
  }
  try {
    const parsed = new X509Certificate(pem);
    if (!parsed.checkPrivateKey(privateKey)) return undefined;
    if (
      Date.parse(parsed.validTo) - now.getTime() <
      IDENTITY_REISSUE_MARGIN_MS
    ) {
      return undefined;
    }
    return pem;
  } catch {
    return undefined;
  }
}

/**
 * Reads the home's identity, creating the key the first time a host starts
 * with a home that has none. A key that is present but unsafe or unreadable
 * is an error and is never replaced: a new key is a new identity, which
 * every pinned client would refuse.
 *
 * The certificate is public and derived from the key. It is written again,
 * for the same key and so the same pin, when it is missing, does not match,
 * or is within a year of its end.
 */
export function loadOrCreateHostIdentity(
  homeDir: string,
  options: { now?: () => Date } = {},
): HostIdentity {
  const now = options.now ?? (() => new Date());
  const { directory, keyPath, certificatePath } = hostIdentityPaths(homeDir);
  narrowOwnDirectory(directory);
  try {
    ensureOwnerOnlyDirectorySync(directory, homeDir);
  } catch (error) {
    throw new HostIdentityError(
      `The Station security directory at ${directory} is not private to this user.`,
      { cause: error },
    );
  }
  // The directory is protected before the key file exists (#2805), so the
  // file is created under a protected inherited access list.
  ensureWindowsDirectoriesTrusted(runWindowsTrustCommand, [directory]);

  let privateKey = readPrivateKey(keyPath);
  if (!privateKey) {
    const generated = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    try {
      writeOwnerOnlyFileSync(
        keyPath,
        Buffer.from(
          generated.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        ),
        { exclusive: true, protect: protectOnWindows },
      );
      privateKey = generated.privateKey;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // Another start on this home created it first; use that one.
      privateKey = readPrivateKey(keyPath);
      if (!privateKey) {
        throw new HostIdentityError(
          `The Station identity key at ${keyPath} disappeared while starting.`,
        );
      }
    }
  }
  const identityPrivateKey = privateKey;
  const identityPublicKey = createPublicKey(identityPrivateKey);

  let pem = usableCertificate(certificatePath, identityPrivateKey, now());
  if (!pem) {
    const issuedAt = now().getTime();
    pem = certificatePem(
      encodeHostIdentityCertificate({
        privateKey: identityPrivateKey,
        publicKey: identityPublicKey,
        notBefore: new Date(issuedAt - IDENTITY_BACKDATE_MS),
        notAfter: new Date(issuedAt + IDENTITY_LIFETIME_MS),
      }),
    );
    writeOwnerOnlyFileSync(certificatePath, Buffer.from(pem, 'utf8'), {
      protect: protectOnWindows,
    });
  }

  return Object.freeze({
    pin: hostIdentityPin(identityPublicKey),
    certificatePem: pem,
    issueListenerCertificate(at: Date = now()): HostListenerCertificate {
      const listener = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const notAfter = new Date(
        at.getTime() + HOST_LISTENER_CERTIFICATE_LIFETIME_MS,
      );
      return {
        key: listener.privateKey.export({
          type: 'pkcs8',
          format: 'pem',
        }) as string,
        cert: certificatePem(
          encodeHostListenerCertificate({
            identityPrivateKey,
            identityPublicKey,
            listenerPublicKey: listener.publicKey,
            notBefore: new Date(at.getTime() - LISTENER_BACKDATE_MS),
            notAfter,
          }),
        ),
        notAfter,
      };
    },
  });
}
