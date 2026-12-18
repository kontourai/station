import {
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  randomUUID,
  sign,
} from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type HostEnrollmentTranscript,
  hostEnrollmentCompleteMessage,
  hostEnrollmentMac,
  hostEnrollmentRequestMessage,
  hostEnrollmentRequestsDirectory,
} from '@kontourai/station-shared/host-enrollment';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type HostEnrollmentRequestInput,
  HostEnrollmentRequests,
} from '../host-enrollment-requests';

const posixIt = process.platform === 'win32' ? it.skip : it;
const ENVIRONMENT = 'env-test';

let home: string;
let now: number;
let pin: string;
let requests: HostEnrollmentRequests;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'station-enrollment-')));
  now = Date.parse('2026-12-18T12:00:00Z');
  pin = 'pin-one';
  requests = new HostEnrollmentRequests({
    homeDir: home,
    pin: () => pin,
    environmentId: () => ENVIRONMENT,
    now: () => now,
  });
  requests.prepare();
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

interface Client {
  id: string;
  nonce: Buffer;
  privateKey: KeyObject;
  transcript: HostEnrollmentTranscript;
  input: HostEnrollmentRequestInput;
  path: string;
}

function devicePoint(key: KeyObject): string {
  const jwk = key.export({ format: 'jwk' });
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? '', 'base64url'),
    Buffer.from(jwk.y ?? '', 'base64url'),
  ]).toString('base64url');
}

/** What a real client does before its first request: write the file. */
function client(
  overrides: Partial<HostEnrollmentTranscript> & {
    expiresAt?: number;
    write?: boolean;
  } = {},
): Client {
  const id = overrides.id ?? randomBytes(32).toString('hex');
  const nonce = randomBytes(32);
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const transcript: HostEnrollmentTranscript = {
    id,
    clientId: overrides.clientId ?? randomUUID(),
    environmentId: overrides.environmentId ?? ENVIRONMENT,
    purpose: overrides.purpose ?? 'desktop',
    deviceKey: overrides.deviceKey ?? devicePoint(keys.publicKey),
    deviceName: overrides.deviceName ?? 'Station app',
    pin: overrides.pin ?? pin,
  };
  const path = join(hostEnrollmentRequestsDirectory(home), id);
  if (overrides.write !== false) {
    writeFileSync(
      path,
      JSON.stringify({
        schemaVersion: 1,
        nonce: nonce.toString('base64url'),
        expiresAt: overrides.expiresAt ?? now + 60_000,
      }),
      { mode: 0o600, flag: 'wx' },
    );
  }
  const { pin: _pin, ...fields } = transcript;
  return {
    id,
    nonce,
    privateKey: keys.privateKey,
    transcript,
    path,
    input: {
      ...fields,
      mac: hostEnrollmentMac(
        nonce,
        hostEnrollmentRequestMessage(transcript),
      ).toString('base64url'),
    },
  };
}

function completion(from: Client, challenge: string) {
  const message = hostEnrollmentCompleteMessage(from.transcript, challenge);
  return {
    mac: hostEnrollmentMac(from.nonce, message).toString('base64url'),
    signature: sign('sha256', message, {
      key: from.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url'),
  };
}

function reserved(from: Client): string {
  const result = requests.reserve(from.input);
  if (result.kind !== 'reserved') {
    throw new Error(`expected a reservation, got ${result.reason}`);
  }
  return result.challenge;
}

describe('host enrollment requests', () => {
  it('completes once for a client that proves the nonce twice and holds its device key', () => {
    const app = client();

    const reservation = requests.reserve(app.input);
    expect(reservation).toEqual({
      kind: 'reserved',
      challenge: expect.stringMatching(/^[0-9a-f]{64}$/),
      expiresAt: now + 60_000,
    });
    if (reservation.kind !== 'reserved') return;
    // The request file is gone before the host replies.
    expect(readdirSync(hostEnrollmentRequestsDirectory(home))).toEqual([]);

    expect(
      requests.complete(app.id, completion(app, reservation.challenge)),
    ).toEqual({ kind: 'completed', transcript: app.transcript });
    // The same proof a second time finds nothing.
    expect(
      requests.complete(app.id, completion(app, reservation.challenge)),
    ).toEqual({ kind: 'refused', reason: 'enrollment_expired' });
  });

  it('uses a request file for one reservation only', () => {
    const app = client();
    reserved(app);

    expect(requests.reserve(app.input)).toEqual({
      kind: 'refused',
      reason: 'enrollment_expired',
    });
  });

  it('uses the file up on a wrong first proof, so a retry needs a new write to the home', () => {
    const app = client();
    const wrong = {
      ...app.input,
      mac: randomBytes(32).toString('base64url'),
    };

    expect(requests.reserve(wrong)).toEqual({
      kind: 'refused',
      reason: 'enrollment_refused',
    });
    expect(existsSync(app.path)).toBe(false);
    // The right proof no longer has a file to stand on.
    expect(requests.reserve(app.input)).toEqual({
      kind: 'refused',
      reason: 'enrollment_expired',
    });
    expect(requests.pendingCount).toBe(0);
  });

  it('ends the request on a wrong second proof', () => {
    const app = client();
    const challenge = reserved(app);
    const right = completion(app, challenge);

    expect(
      requests.complete(app.id, {
        ...right,
        mac: randomBytes(32).toString('base64url'),
      }),
    ).toEqual({ kind: 'refused', reason: 'enrollment_refused' });
    expect(requests.complete(app.id, right)).toEqual({
      kind: 'refused',
      reason: 'enrollment_expired',
    });
  });

  it('refuses a completion signed by a key other than the one the request named', () => {
    const app = client();
    const challenge = reserved(app);
    const message = hostEnrollmentCompleteMessage(app.transcript, challenge);
    const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

    expect(
      requests.complete(app.id, {
        mac: hostEnrollmentMac(app.nonce, message).toString('base64url'),
        signature: sign('sha256', message, {
          key: other.privateKey,
          dsaEncoding: 'ieee-p1363',
        }).toString('base64url'),
      }),
    ).toEqual({ kind: 'refused', reason: 'enrollment_refused' });
  });

  it('binds both proofs to every field of the request', () => {
    for (const change of [
      { deviceName: 'Another name' },
      { clientId: randomUUID() },
      { purpose: 'cli' as const },
    ]) {
      const app = client();
      expect(requests.reserve({ ...app.input, ...change })).toEqual({
        kind: 'refused',
        reason: 'enrollment_refused',
      });
    }
    // The proof for the first step does not complete the second.
    const app = client();
    reserved(app);
    expect(
      requests.complete(app.id, {
        mac: String(app.input.mac),
        signature: randomBytes(64).toString('base64url'),
      }),
    ).toEqual({ kind: 'refused', reason: 'enrollment_refused' });
  });

  it('refuses a client that connected under another identity pin', () => {
    const app = client({ pin: 'pin-of-an-impostor' });

    expect(requests.reserve(app.input)).toEqual({
      kind: 'refused',
      reason: 'enrollment_refused',
    });
  });

  it('refuses completion after the identity changed', () => {
    const app = client();
    const challenge = reserved(app);
    pin = 'pin-two';

    expect(requests.complete(app.id, completion(app, challenge))).toEqual({
      kind: 'refused',
      reason: 'enrollment_refused',
    });
  });

  it('leaves the file of a request for another Station untouched', () => {
    const app = client({ environmentId: 'env-other' });

    expect(requests.reserve(app.input)).toEqual({
      kind: 'refused',
      reason: 'enrollment_refused',
    });
    expect(existsSync(app.path)).toBe(true);
  });

  it('expires a request 60 seconds after it was written, before and after reservation', () => {
    const late = client();
    now += 60_000;
    expect(requests.reserve(late.input)).toEqual({
      kind: 'refused',
      reason: 'enrollment_expired',
    });

    const app = client();
    const challenge = reserved(app);
    now += 60_000;
    expect(requests.complete(app.id, completion(app, challenge))).toEqual({
      kind: 'refused',
      reason: 'enrollment_expired',
    });
  });

  it('refuses a request file that claims more than 60 seconds', () => {
    const app = client({ expiresAt: now + 60_001 });

    expect(requests.reserve(app.input)).toEqual({
      kind: 'refused',
      reason: 'enrollment_expired',
    });
    expect(existsSync(app.path)).toBe(false);
  });

  it('charges nothing for a request with no file, however many arrive', () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      expect(requests.reserve(client({ write: false }).input)).toEqual({
        kind: 'refused',
        reason: 'enrollment_expired',
      });
    }
    // The limit of five a minute is still whole.
    const app = client();
    expect(requests.reserve(app.input).kind).toBe('reserved');
  });

  it('holds at most three pending requests and reserves at most five a minute', () => {
    for (let index = 0; index < 3; index += 1) reserved(client());
    expect(requests.pendingCount).toBe(3);
    expect(requests.reserve(client().input)).toEqual({
      kind: 'refused',
      reason: 'enrollment_limited',
    });

    // A fifth proven request this minute is still counted; a sixth is not.
    requests.clear();
    reserved(client());
    expect(requests.reserve(client().input)).toEqual({
      kind: 'refused',
      reason: 'enrollment_limited',
      retryAfterSeconds: expect.any(Number),
    });
    now += 60_000;
    expect(requests.reserve(client().input).kind).toBe('reserved');
  });

  it('keeps one pending request per client: a newer one replaces the older', () => {
    const clientId = randomUUID();
    const first = client({ clientId });
    const firstChallenge = reserved(first);
    const second = client({ clientId });
    const secondChallenge = reserved(second);

    expect(requests.pendingCount).toBe(1);
    expect(
      requests.complete(first.id, completion(first, firstChallenge)),
    ).toEqual({ kind: 'refused', reason: 'enrollment_expired' });
    expect(
      requests.complete(second.id, completion(second, secondChallenge)).kind,
    ).toBe('completed');
  });

  it('rejects a malformed request before touching the home', () => {
    const app = client();
    for (const change of [
      { id: `${app.id.slice(0, 63)}G` },
      { id: '../../security/host-identity.key' },
      { id: app.id.toUpperCase() },
      { clientId: 'not-a-uuid' },
      { purpose: 'browser' },
      { deviceName: '' },
      { deviceName: 'two\nlines' },
      { deviceName: 'x'.repeat(65) },
      { deviceKey: randomBytes(65).toString('base64url') },
      { deviceKey: 'short' },
      { mac: 'short' },
      { environmentId: '' },
    ]) {
      expect(requests.reserve({ ...app.input, ...change })).toEqual({
        kind: 'refused',
        reason: 'invalid_request',
      });
    }
    expect(existsSync(app.path)).toBe(true);
    expect(requests.complete('../x', { mac: '', signature: '' })).toEqual({
      kind: 'refused',
      reason: 'invalid_request',
    });
  });

  posixIt(
    'refuses a request file other users can read, a link, and a second name',
    () => {
      const open = client();
      chmodSync(open.path, 0o644);
      expect(requests.reserve(open.input)).toEqual({
        kind: 'refused',
        reason: 'home_unsafe',
      });

      const target = client();
      const linked = client({ write: false });
      symlinkSync(target.path, linked.path);
      expect(requests.reserve(linked.input)).toEqual({
        kind: 'refused',
        reason: 'home_unsafe',
      });

      const twice = client();
      linkSync(twice.path, join(home, 'second-name'));
      expect(requests.reserve(twice.input)).toEqual({
        kind: 'refused',
        reason: 'home_unsafe',
      });
    },
  );

  posixIt(
    'refuses every request while the request directory is open to other users',
    () => {
      const app = client();
      chmodSync(hostEnrollmentRequestsDirectory(home), 0o755);

      expect(requests.reserve(app.input)).toEqual({
        kind: 'refused',
        reason: 'home_unsafe',
      });
      expect(existsSync(app.path)).toBe(true);
    },
  );

  posixIt('refuses a request directory that was replaced by a link', () => {
    const directory = hostEnrollmentRequestsDirectory(home);
    const elsewhere = join(home, 'elsewhere');
    mkdirSync(elsewhere, { mode: 0o700 });
    rmSync(directory, { recursive: true });
    symlinkSync(elsewhere, directory);
    const app = client();

    expect(requests.reserve(app.input)).toEqual({
      kind: 'refused',
      reason: 'home_unsafe',
    });
  });

  it('removes abandoned request files when it sweeps, and keeps fresh ones', () => {
    const stale = client();
    const fresh = client();
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(stale.path, old, old);
    now = Date.now();

    requests.sweep();

    expect(existsSync(stale.path)).toBe(false);
    expect(existsSync(fresh.path)).toBe(true);
  });
});
