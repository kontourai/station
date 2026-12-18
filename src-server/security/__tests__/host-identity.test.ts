import {
  createHash,
  constants as cryptoConstants,
  X509Certificate,
} from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HOST_LISTENER_CERTIFICATE_LIFETIME_MS,
  HostIdentityError,
  hostIdentityPaths,
  loadOrCreateHostIdentity,
} from '../host-identity';

const posixIt = process.platform === 'win32' ? it.skip : it;

let home: string;
let otherHome: string;
const servers: Server[] = [];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'station-host-identity-')));
  otherHome = realpathSync(
    mkdtempSync(join(tmpdir(), 'station-host-identity-other-')),
  );
});
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
  rmSync(home, { recursive: true, force: true });
  rmSync(otherHome, { recursive: true, force: true });
});

/** A real TLS server presenting a listener certificate of `identityHome`. */
async function serve(identityHome: string): Promise<{
  port: number;
  requests: string[];
}> {
  const listener =
    loadOrCreateHostIdentity(identityHome).issueListenerCertificate();
  const requests: string[] = [];
  const server = createServer(
    {
      key: listener.key,
      cert: listener.cert,
      minVersion: 'TLSv1.3',
      secureOptions: cryptoConstants.SSL_OP_NO_TICKET,
    },
    (incoming, response) => {
      requests.push(`${incoming.method} ${incoming.url}`);
      response.end('ok');
    },
  );
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, requests };
}

function get(
  port: number,
  options: { ca: string; host?: string; maxVersion?: 'TLSv1.2' },
): Promise<{ status: number } | { error: string }> {
  return new Promise((resolve) => {
    const outgoing = request(
      {
        host: options.host ?? '127.0.0.1',
        port,
        path: '/probe',
        method: 'GET',
        ca: [options.ca],
        rejectUnauthorized: true,
        agent: false,
        ...(options.maxVersion ? { maxVersion: options.maxVersion } : {}),
      },
      (response) => {
        response.resume();
        response.on('end', () => resolve({ status: response.statusCode ?? 0 }));
      },
    );
    outgoing.on('error', (error: NodeJS.ErrnoException) =>
      resolve({ error: error.code ?? error.message }),
    );
    outgoing.end();
  });
}

describe('host identity', () => {
  it('creates a private P-256 key once and keeps the same pin on every later start', () => {
    const first = loadOrCreateHostIdentity(home);
    const { directory, keyPath, certificatePath } = hostIdentityPaths(home);
    const keyBytes = readFileSync(keyPath);

    const second = loadOrCreateHostIdentity(home);

    expect(second.pin).toBe(first.pin);
    expect(second.certificatePem).toBe(first.certificatePem);
    expect(readFileSync(keyPath).equals(keyBytes)).toBe(true);
    expect(readFileSync(certificatePath, 'utf8')).toBe(first.certificatePem);
    if (process.platform !== 'win32') {
      expect(statSync(directory).mode & 0o777).toBe(0o700);
      expect(statSync(keyPath).mode & 0o777).toBe(0o600);
      expect(statSync(keyPath).nlink).toBe(1);
      expect(statSync(certificatePath).mode & 0o777).toBe(0o600);
    }
  });

  it('pins the SHA-256 of the public key and names no user, instance or home', () => {
    const identity = loadOrCreateHostIdentity(home);
    const parsed = new X509Certificate(identity.certificatePem);

    expect(identity.pin).toBe(
      createHash('sha256')
        .update(parsed.publicKey.export({ type: 'spki', format: 'der' }))
        .digest('base64url'),
    );
    expect(parsed.ca).toBe(true);
    expect(parsed.subject).toBe('CN=Station host identity');
    expect(parsed.issuer).toBe(parsed.subject);
    expect(parsed.verify(parsed.publicKey)).toBe(true);
    const text = `${parsed.subject}\n${parsed.subjectAltName ?? ''}`;
    expect(text).not.toContain(userInfo().username);
    expect(text).not.toContain(home);
  });

  it('issues a seven-day listener certificate for 127.0.0.1 server authentication only', () => {
    const identity = loadOrCreateHostIdentity(home);
    const at = new Date('2026-12-18T12:00:00Z');
    const listener = identity.issueListenerCertificate(at);
    const authority = new X509Certificate(identity.certificatePem);
    const parsed = new X509Certificate(listener.cert);

    expect(parsed.checkIssued(authority)).toBe(true);
    expect(parsed.verify(authority.publicKey)).toBe(true);
    expect(parsed.ca).toBe(false);
    expect(parsed.subjectAltName).toBe('IP Address:127.0.0.1');
    expect(parsed.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']);
    expect(parsed.subject).toBe('CN=Station local listener');
    expect(Date.parse(parsed.validTo)).toBe(
      at.getTime() + HOST_LISTENER_CERTIFICATE_LIFETIME_MS,
    );
    expect(listener.notAfter.getTime()).toBe(Date.parse(parsed.validTo));
    // A fresh key for every certificate, never the identity key.
    expect(parsed.publicKey.equals(authority.publicKey)).toBe(false);
    expect(
      new X509Certificate(
        identity.issueListenerCertificate(at).cert,
      ).publicKey.equals(parsed.publicKey),
    ).toBe(false);
  });

  it('writes the certificate again for the same key when it is missing or belongs to another key', () => {
    const identity = loadOrCreateHostIdentity(home);
    const { certificatePath } = hostIdentityPaths(home);

    rmSync(certificatePath);
    const afterLoss = loadOrCreateHostIdentity(home);
    expect(afterLoss.pin).toBe(identity.pin);
    expect(readFileSync(certificatePath, 'utf8')).toBe(
      afterLoss.certificatePem,
    );

    const foreign = loadOrCreateHostIdentity(otherHome);
    writeFileSync(certificatePath, foreign.certificatePem, { mode: 0o600 });
    const afterSwap = loadOrCreateHostIdentity(home);
    expect(afterSwap.pin).toBe(identity.pin);
    expect(afterSwap.certificatePem).not.toBe(foreign.certificatePem);
  });

  it('writes the certificate again, with the same pin, within a year of its end', () => {
    const issued = new Date('2026-12-18T12:00:00Z');
    const first = loadOrCreateHostIdentity(home, { now: () => issued });
    const nearEnd = new Date(
      Date.parse(new X509Certificate(first.certificatePem).validTo) -
        200 * 24 * 60 * 60 * 1000,
    );

    const later = loadOrCreateHostIdentity(home, { now: () => nearEnd });

    expect(later.pin).toBe(first.pin);
    expect(later.certificatePem).not.toBe(first.certificatePem);
    // 2056 and later need GeneralizedTime; the parser must still read it.
    expect(
      new Date(
        new X509Certificate(later.certificatePem).validTo,
      ).getUTCFullYear(),
    ).toBeGreaterThan(2050);
  });

  posixIt(
    'refuses a key that other users can read and does not replace it',
    () => {
      loadOrCreateHostIdentity(home);
      const { keyPath } = hostIdentityPaths(home);
      const before = readFileSync(keyPath);
      chmodSync(keyPath, 0o640);

      expect(() => loadOrCreateHostIdentity(home)).toThrow(HostIdentityError);
      expect(readFileSync(keyPath).equals(before)).toBe(true);
    },
  );

  posixIt('refuses a key reached through a link', () => {
    const real = loadOrCreateHostIdentity(otherHome);
    const { directory, keyPath } = hostIdentityPaths(home);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    symlinkSync(hostIdentityPaths(otherHome).keyPath, keyPath);

    expect(() => loadOrCreateHostIdentity(home)).toThrow(HostIdentityError);
    expect(real.pin).toBe(loadOrCreateHostIdentity(otherHome).pin);
  });

  it('refuses a key file that is not a P-256 key without quoting it', () => {
    const { directory, keyPath } = hostIdentityPaths(home);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(keyPath, 'canary-not-a-key', { mode: 0o600 });

    let message = '';
    try {
      loadOrCreateHostIdentity(home);
    } catch (error) {
      expect(error).toBeInstanceOf(HostIdentityError);
      message = String((error as Error).message);
    }
    expect(message).toContain(keyPath);
    expect(message).not.toContain('canary-not-a-key');
  });

  posixIt(
    'narrows a security directory an older home left open, then uses it',
    () => {
      const { directory } = hostIdentityPaths(home);
      mkdirSync(directory, { recursive: true });
      chmodSync(directory, 0o755);

      loadOrCreateHostIdentity(home);

      expect(statSync(directory).mode & 0o777).toBe(0o700);
    },
  );
});

describe('a TLS listener holding the identity', () => {
  it('serves a client that trusts only this home’s certificate', async () => {
    const { port, requests } = await serve(home);
    const identity = loadOrCreateHostIdentity(home);

    expect(await get(port, { ca: identity.certificatePem })).toEqual({
      status: 200,
    });
    expect(requests).toEqual(['GET /probe']);
  });

  it('receives no request from a client pinned to another home’s key', async () => {
    const { port, requests } = await serve(home);
    const other = loadOrCreateHostIdentity(otherHome);

    const result = await get(port, { ca: other.certificatePem });

    expect(result).toHaveProperty('error');
    expect(requests).toEqual([]);
  });

  it('receives no request from a client that addresses it by name', async () => {
    const { port, requests } = await serve(home);
    const identity = loadOrCreateHostIdentity(home);

    const result = await get(port, {
      ca: identity.certificatePem,
      host: 'localhost',
    });

    expect(result).toEqual({ error: 'ERR_TLS_CERT_ALTNAME_INVALID' });
    expect(requests).toEqual([]);
  });

  it('refuses TLS 1.2', async () => {
    const { port, requests } = await serve(home);
    const identity = loadOrCreateHostIdentity(home);

    const result = await get(port, {
      ca: identity.certificatePem,
      maxVersion: 'TLSv1.2',
    });

    expect(result).toHaveProperty('error');
    expect(requests).toEqual([]);
  });
});
