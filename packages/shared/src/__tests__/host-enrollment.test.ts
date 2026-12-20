import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  type HostEnrollmentTranscript,
  hostEnrollmentCompleteMessage,
  hostEnrollmentMac,
  hostEnrollmentRequestMessage,
  parseHostTlsEndpoint,
} from '../host-enrollment';

/**
 * The same inputs and answers as `pinned_host::tests::known_answers` in the
 * desktop app (`src-desktop/src/pinned_host.rs`). The two implementations
 * must produce these bytes; change one only together with the other.
 */
const TRANSCRIPT: HostEnrollmentTranscript = {
  id: 'ab'.repeat(32),
  clientId: '0f8fad5b-d9cb-469f-a165-70867728950e',
  environmentId: 'env-1',
  purpose: 'desktop',
  deviceKey: `BA${'k'.repeat(85)}`,
  deviceName: 'Café Mac — Station',
  pin: 'p'.repeat(43),
};
const NONCE = Buffer.from(Array.from({ length: 32 }, (_, index) => index));
const CHALLENGE = 'cd'.repeat(32);

const sha256 = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');

describe('host enrollment proofs', () => {
  it('encodes the request transcript as length-prefixed UTF-8 fields under its domain', () => {
    const message = hostEnrollmentRequestMessage(TRANSCRIPT);

    expect(message.byteLength).toBe(329);
    expect(sha256(message)).toBe(
      'c5ccb08f6b5094176e27078e97af1a12eea7c1a44958a07d02659797184e2c97',
    );
    expect(hostEnrollmentMac(NONCE, message).toString('base64url')).toBe(
      'zb9hV83ppJChVkWFRcSO4kPqdWcGBDJLYn6Tkeq9fps',
    );
    // The domain comes first, with its length in four big-endian bytes.
    expect(message.subarray(0, 4)).toEqual(Buffer.from([0, 0, 0, 34]));
    expect(message.subarray(4, 38).toString()).toBe(
      'station-host-enrollment/v1/request',
    );
  });

  it('encodes the completion transcript under its own domain with the challenge last', () => {
    const message = hostEnrollmentCompleteMessage(TRANSCRIPT, CHALLENGE);

    expect(message.byteLength).toBe(398);
    expect(sha256(message)).toBe(
      'e00900678989f65ea44fa73585bc45675364a6a138379f886a64abd238a0b855',
    );
    expect(hostEnrollmentMac(NONCE, message).toString('base64url')).toBe(
      'A8NKs5RNuspopjzt8LHCDo9EmoLY1kyfa5ggQlrSf58',
    );
    expect(message.subarray(-64).toString()).toBe(CHALLENGE);
  });

  it('gives every field its own boundary, so moving a character between two fields changes the proof', () => {
    expect(
      hostEnrollmentRequestMessage({
        ...TRANSCRIPT,
        environmentId: 'ab',
        deviceName: 'c',
      }).equals(
        hostEnrollmentRequestMessage({
          ...TRANSCRIPT,
          environmentId: 'a',
          deviceName: 'bc',
        }),
      ),
    ).toBe(false);
  });
});

describe('published pinned-listener endpoint', () => {
  it('accepts exactly a version, a port and the owning process', () => {
    expect(
      parseHostTlsEndpoint({ schemaVersion: 1, tlsPort: 41000, ownerPid: 77 }),
    ).toEqual({ schemaVersion: 1, tlsPort: 41000, ownerPid: 77 });
  });

  it('rejects anything that is not a usable port', () => {
    for (const value of [
      null,
      'text',
      { schemaVersion: 2, tlsPort: 41000, ownerPid: 77 },
      { schemaVersion: 1, tlsPort: 0, ownerPid: 77 },
      { schemaVersion: 1, tlsPort: 70000, ownerPid: 77 },
      { schemaVersion: 1, tlsPort: 41000.5, ownerPid: 77 },
      { schemaVersion: 1, tlsPort: '41000', ownerPid: 77 },
      { schemaVersion: 1, tlsPort: 41000, ownerPid: 0 },
      { schemaVersion: 1, tlsPort: 41000 },
    ]) {
      expect(parseHostTlsEndpoint(value)).toBeNull();
    }
  });
});
