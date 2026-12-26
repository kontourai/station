/**
 * Reads Tauri updater keys and checks the signatures they made. Node only: the
 * publish workflow uses it before any dependency is installed.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function fail(message) {
  throw new Error(`Invalid release artifact inventory: ${message}`);
}

function decodeBase64(value, label) {
  const normalized = value.trim();
  if (
    normalized.length === 0 ||
    normalized.length % 4 !== 0 ||
    !BASE64.test(normalized)
  )
    fail(`${label} is not canonical base64`);
  const decoded = Buffer.from(normalized, 'base64');
  if (decoded.toString('base64') !== normalized)
    fail(`${label} is not canonical base64`);
  return decoded;
}

export function readPublicKeyInput(input) {
  if (typeof input !== 'string' || input.trim() === '')
    fail('an updater public key is required');
  return existsSync(input) ? readFileSync(input, 'utf8') : input;
}

export function parseTauriPublicKey(input) {
  const encodedFile = readPublicKeyInput(input).trim();
  const decodedFile = decodeBase64(encodedFile, 'updater public key').toString(
    'utf8',
  );
  const lines = decodedFile.trimEnd().split('\n');
  if (
    lines.length !== 2 ||
    !lines[0].startsWith('untrusted comment: minisign public key: ')
  )
    fail('updater public key has an invalid minisign envelope');
  const packet = decodeBase64(lines[1], 'updater public key packet');
  if (
    packet.length !== 42 ||
    (packet.subarray(0, 2).toString('ascii') !== 'Ed' &&
      packet.subarray(0, 2).toString('ascii') !== 'ED')
  )
    fail('updater public key packet is invalid');
  return {
    keyId: packet.subarray(2, 10),
    key: createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, packet.subarray(10)]),
      format: 'der',
      type: 'spki',
    }),
  };
}

function parseTauriSignature(file) {
  const encodedFile = readFileSync(file, 'utf8').trim();
  const decodedFile = decodeBase64(
    encodedFile,
    `updater signature ${basename(file)}`,
  ).toString('utf8');
  const lines = decodedFile.trimEnd().split('\n');
  if (
    lines.length !== 4 ||
    !lines[0].startsWith('untrusted comment: ') ||
    !lines[2].startsWith('trusted comment: ')
  )
    fail(`${basename(file)} has an invalid minisign envelope`);
  const packet = decodeBase64(lines[1], `${basename(file)} signature packet`);
  const globalSignature = decodeBase64(
    lines[3],
    `${basename(file)} global signature`,
  );
  if (
    packet.length !== 74 ||
    packet.subarray(0, 2).toString('ascii') !== 'ED' ||
    globalSignature.length !== 64
  )
    fail(`${basename(file)} is not a prehashed minisign signature`);
  return {
    keyId: packet.subarray(2, 10),
    signature: packet.subarray(10),
    trustedComment: lines[2].slice('trusted comment: '.length),
    globalSignature,
  };
}

export function verifyTauriUpdaterSignature({
  updater,
  signature,
  updaterPublicKey,
}) {
  const publicKey = parseTauriPublicKey(updaterPublicKey);
  const parsed = parseTauriSignature(signature);
  if (!publicKey.keyId.equals(parsed.keyId))
    fail(`${basename(signature)} was signed by an unexpected updater key`);
  const digest = createHash('blake2b512')
    .update(readFileSync(updater))
    .digest();
  if (!verify(null, digest, publicKey.key, parsed.signature))
    fail(`${basename(signature)} does not verify for ${basename(updater)}`);
  const globalMessage = Buffer.concat([
    parsed.signature,
    Buffer.from(parsed.trustedComment, 'utf8'),
  ]);
  if (!verify(null, globalMessage, publicKey.key, parsed.globalSignature))
    fail(`${basename(signature)} has an invalid trusted-comment signature`);
}
