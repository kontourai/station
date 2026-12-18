/**
 * The two X.509 certificates of the pinned local listener (#6019): the
 * self-signed certificate of a Station home's identity key, and the
 * short-lived listener certificate that key signs.
 *
 * Node can parse and verify certificates but cannot issue one, so this file
 * writes the DER itself rather than add a certificate library to the host.
 * It encodes one fixed shape per certificate and nothing else. Verification
 * is never done here: the clients' TLS stacks (`node:tls`, `rustls`) decide
 * whether a certificate is acceptable, so an encoding mistake can only make
 * a handshake fail.
 *
 * Neither certificate names a user, an instance or a home.
 */
import {
  createHash,
  type KeyObject,
  randomBytes,
  sign as signBytes,
} from 'node:crypto';

const TAG_BOOLEAN = 0x01;
const TAG_INTEGER = 0x02;
const TAG_BIT_STRING = 0x03;
const TAG_OCTET_STRING = 0x04;
const TAG_OID = 0x06;
const TAG_UTF8_STRING = 0x0c;
const TAG_UTC_TIME = 0x17;
const TAG_GENERALIZED_TIME = 0x18;
const TAG_SEQUENCE = 0x30;
const TAG_SET = 0x31;

const OID_ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2';
const OID_COMMON_NAME = '2.5.4.3';
const OID_SUBJECT_KEY_IDENTIFIER = '2.5.29.14';
const OID_KEY_USAGE = '2.5.29.15';
const OID_SUBJECT_ALT_NAME = '2.5.29.17';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_AUTHORITY_KEY_IDENTIFIER = '2.5.29.35';
const OID_EXTENDED_KEY_USAGE = '2.5.29.37';
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

/** Subject of every identity certificate. Deliberately says nothing. */
export const HOST_IDENTITY_SUBJECT = 'Station host identity';
/** Subject of every listener certificate. */
export const HOST_LISTENER_SUBJECT = 'Station local listener';
/** The only address a listener certificate is valid for. */
export const HOST_LISTENER_ADDRESS = '127.0.0.1';

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) {
    bytes.unshift(rest % 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

const sequence = (...content: Buffer[]) => tlv(TAG_SEQUENCE, ...content);

/** A non-negative INTEGER from big-endian magnitude bytes. */
function unsignedInteger(magnitude: Buffer): Buffer {
  let start = 0;
  while (start < magnitude.length - 1 && magnitude[start] === 0) start += 1;
  const trimmed = magnitude.subarray(start);
  return tlv(
    TAG_INTEGER,
    (trimmed[0] ?? 0) & 0x80 ? Buffer.from([0]) : Buffer.alloc(0),
    trimmed,
  );
}

function objectIdentifier(dotted: string): Buffer {
  const arcs = dotted.split('.').map(Number);
  const [first = 0, second = 0, ...rest] = arcs;
  const bytes: number[] = [first * 40 + second];
  for (const arc of rest) {
    const group = [arc & 0x7f];
    for (let value = arc >>> 7; value > 0; value >>>= 7) {
      group.unshift((value & 0x7f) | 0x80);
    }
    bytes.push(...group);
  }
  return tlv(TAG_OID, Buffer.from(bytes));
}

function bitString(bytes: Buffer, unusedBits = 0): Buffer {
  return tlv(TAG_BIT_STRING, Buffer.from([unusedBits]), bytes);
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/** RFC 5280 4.1.2.5: UTCTime through 2049, GeneralizedTime from 2050. */
function time(date: Date): Buffer {
  const year = date.getUTCFullYear();
  const rest =
    pad(date.getUTCMonth() + 1, 2) +
    pad(date.getUTCDate(), 2) +
    pad(date.getUTCHours(), 2) +
    pad(date.getUTCMinutes(), 2) +
    pad(date.getUTCSeconds(), 2) +
    'Z';
  return year < 2050
    ? tlv(TAG_UTC_TIME, Buffer.from(pad(year % 100, 2) + rest, 'ascii'))
    : tlv(TAG_GENERALIZED_TIME, Buffer.from(pad(year, 4) + rest, 'ascii'));
}

function name(commonName: string): Buffer {
  return sequence(
    tlv(
      TAG_SET,
      sequence(
        objectIdentifier(OID_COMMON_NAME),
        tlv(TAG_UTF8_STRING, Buffer.from(commonName, 'utf8')),
      ),
    ),
  );
}

function extension(oid: string, critical: boolean, value: Buffer): Buffer {
  return sequence(
    objectIdentifier(oid),
    ...(critical ? [tlv(TAG_BOOLEAN, Buffer.from([0xff]))] : []),
    tlv(TAG_OCTET_STRING, value),
  );
}

const SIGNATURE_ALGORITHM = sequence(objectIdentifier(OID_ECDSA_WITH_SHA256));

function subjectPublicKeyInfo(key: KeyObject): Buffer {
  return key.export({ type: 'spki', format: 'der' }) as Buffer;
}

function keyIdentifier(spki: Buffer): Buffer {
  return createHash('sha256').update(spki).digest().subarray(0, 20);
}

function serialNumber(): Buffer {
  const bytes = randomBytes(16);
  // Positive, and never shortened by a leading zero byte.
  bytes[0] = ((bytes[0] ?? 0) & 0x7f) | 0x40;
  return unsignedInteger(bytes);
}

interface CertificateInput {
  issuer: string;
  subject: string;
  subjectPublicKey: KeyObject;
  notBefore: Date;
  notAfter: Date;
  extensions: Buffer[];
  signingKey: KeyObject;
}

function certificate(input: CertificateInput): Buffer {
  const toBeSigned = sequence(
    // version [0] EXPLICIT INTEGER 2 (v3)
    tlv(0xa0, unsignedInteger(Buffer.from([2]))),
    serialNumber(),
    SIGNATURE_ALGORITHM,
    name(input.issuer),
    sequence(time(input.notBefore), time(input.notAfter)),
    name(input.subject),
    subjectPublicKeyInfo(input.subjectPublicKey),
    tlv(0xa3, sequence(...input.extensions)),
  );
  const signature = signBytes('sha256', toBeSigned, {
    key: input.signingKey,
    dsaEncoding: 'der',
  });
  return sequence(toBeSigned, SIGNATURE_ALGORITHM, bitString(signature));
}

/** SHA-256 of a public key's SubjectPublicKeyInfo, base64url: the pin. */
export function hostIdentityPin(publicKey: KeyObject): string {
  return createHash('sha256')
    .update(subjectPublicKeyInfo(publicKey))
    .digest('base64url');
}

/**
 * The self-signed certificate of a home's identity key. It may sign
 * listener certificates and nothing below them.
 */
export function encodeHostIdentityCertificate(input: {
  privateKey: KeyObject;
  publicKey: KeyObject;
  notBefore: Date;
  notAfter: Date;
}): Buffer {
  const spki = subjectPublicKeyInfo(input.publicKey);
  return certificate({
    issuer: HOST_IDENTITY_SUBJECT,
    subject: HOST_IDENTITY_SUBJECT,
    subjectPublicKey: input.publicKey,
    notBefore: input.notBefore,
    notAfter: input.notAfter,
    signingKey: input.privateKey,
    extensions: [
      // cA TRUE, pathLenConstraint 0
      extension(
        OID_BASIC_CONSTRAINTS,
        true,
        sequence(
          tlv(TAG_BOOLEAN, Buffer.from([0xff])),
          unsignedInteger(Buffer.from([0])),
        ),
      ),
      // keyCertSign (bit 5)
      extension(OID_KEY_USAGE, true, bitString(Buffer.from([0x04]), 2)),
      extension(
        OID_SUBJECT_KEY_IDENTIFIER,
        false,
        tlv(TAG_OCTET_STRING, keyIdentifier(spki)),
      ),
    ],
  });
}

/**
 * A listener certificate: server authentication for `127.0.0.1` only,
 * signed by the identity key.
 */
export function encodeHostListenerCertificate(input: {
  identityPrivateKey: KeyObject;
  identityPublicKey: KeyObject;
  listenerPublicKey: KeyObject;
  notBefore: Date;
  notAfter: Date;
}): Buffer {
  const address = Buffer.from(HOST_LISTENER_ADDRESS.split('.').map(Number));
  return certificate({
    issuer: HOST_IDENTITY_SUBJECT,
    subject: HOST_LISTENER_SUBJECT,
    subjectPublicKey: input.listenerPublicKey,
    notBefore: input.notBefore,
    notAfter: input.notAfter,
    signingKey: input.identityPrivateKey,
    extensions: [
      extension(OID_BASIC_CONSTRAINTS, true, sequence()),
      // digitalSignature (bit 0)
      extension(OID_KEY_USAGE, true, bitString(Buffer.from([0x80]), 7)),
      extension(
        OID_EXTENDED_KEY_USAGE,
        false,
        sequence(objectIdentifier(OID_SERVER_AUTH)),
      ),
      // GeneralName iPAddress [7]
      extension(OID_SUBJECT_ALT_NAME, false, sequence(tlv(0x87, address))),
      extension(
        OID_AUTHORITY_KEY_IDENTIFIER,
        false,
        sequence(
          tlv(
            0x80,
            keyIdentifier(subjectPublicKeyInfo(input.identityPublicKey)),
          ),
        ),
      ),
    ],
  });
}

export function certificatePem(der: Buffer): string {
  const body = der.toString('base64').replace(/(.{64})/g, '$1\n');
  return `-----BEGIN CERTIFICATE-----\n${body}${body.endsWith('\n') ? '' : '\n'}-----END CERTIFICATE-----\n`;
}
