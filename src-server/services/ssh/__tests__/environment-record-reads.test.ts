import { createHmac } from 'node:crypto';
import fs, {
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { hostname } from 'node:os';
import { join } from 'node:path';
import {
  buildStationProofMessage,
  pairingScopePresetString,
} from '@kontourai/station-contracts';
import { PUBLIC_STATION_HANDSHAKE_PATH } from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import {
  createStationProofNonce,
  verifyStationEnvironmentProof,
} from '../../../../packages/connect/src/core/environmentProof.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { configureRuntimePublicRoutes } from '../../../runtime/routes/runtime-routes.js';
import { createLogger } from '../../../utils/logger.js';
import type { EventBus } from '../../orchestration/event-bus.js';
import { readCurrentRecord } from '../environment-record-reads.js';
import {
  EnvironmentSecurityRecordError,
  EnvironmentSecurityService,
} from '../environment-security-service.js';

const ORIGIN = 'https://station.example.test';
const makeHome = trackTempDirs();

async function station(options: { lockTimeoutMs?: number } = {}) {
  const homeDir = makeHome('station-identity-reads-');
  const service = new EnvironmentSecurityService({ homeDir, ...options });
  const record = await service.initialize();
  return {
    homeDir,
    service,
    record,
    recordPath: join(homeDir, 'security/environment.json'),
    lockPath: join(homeDir, 'security/.environment.lock'),
  };
}

/** A lock its owner, this very process, never gives back. */
function holdLock(lockPath: string) {
  writeFileSync(
    lockPath,
    JSON.stringify({
      pid: process.pid,
      nonce: '661e12df-a948-4adb-9b44-c993d616c5a5',
      createdAt: Date.now(),
      host: hostname(),
    }),
    { mode: 0o600 },
  );
}

/** A protected read through the real request gate. */
function protectedRead(service: EnvironmentSecurityService) {
  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: createLogger({ name: 'identity-restart', level: 'error' }),
    eventBus: { emit: () => {} } as unknown as EventBus,
    security: {
      verifyCredential: (credential) => service.verifyCredential(credential),
      resolveGrantedScope: (credential) =>
        service.resolveGrantedScope(credential),
      allowedOrigins: [ORIGIN],
    },
  });
  app.get('/api/projects', (c) => c.json({ projects: [] }));
  return (credential: string) =>
    app.request(`${ORIGIN}/api/projects`, {
      headers: { Authorization: `Bearer ${credential}` },
    });
}

function pairDevice(
  service: EnvironmentSecurityService,
  kind: 'device' | 'delegation' = 'device',
) {
  const pairing = service.devicePairing;
  const offer = pairing.createOffer({
    endpoint: ORIGIN,
    kind,
    ...(kind === 'delegation'
      ? { scope: pairingScopePresetString('delegation') }
      : {}),
  });
  const pending = pairing.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: kind === 'device' ? 'phone' : 'other Station',
    requesterPosition: 'unproven',
    source: 'same-origin',
  });
  pairing.confirmRequest(
    pending.requestId,
    { kind: 'presented-credential' },
    undefined,
    { matchNumber: pending.matchNumber, mayDeny: true },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: pending.requestId,
  });
}

const signedWith = (credential: string, environmentId: string) =>
  createHmac('sha256', Buffer.from(credential, 'base64url'))
    .update(buildStationProofMessage(environmentId, 'nonce'))
    .digest('base64url');

describe('reading the identity record while Station runs', () => {
  test('many windows opening together are answered while the lock is held', async () => {
    const { service, record, lockPath } = await station({ lockTimeoutMs: 50 });
    holdLock(lockPath);
    const held = readFileSync(lockPath, 'utf8');
    // 23 windows, and what each asks for as it opens.
    const answers = await Promise.all(
      Array.from({ length: 23 * 40 }, (_, index) =>
        index % 2
          ? service.getPublicHandshake()
          : service.createPublicProof('nonce'),
      ),
    );
    expect(new Set(answers.map((answer) => answer.environmentId))).toEqual(
      new Set([record.environmentId]),
    );
    expect(readFileSync(lockPath, 'utf8')).toBe(held);
    // A writer still waits for the lock.
    await expect(service.rotateCredential()).rejects.toThrow(
      'Timed out acquiring environment security record lock',
    );
  });

  test('a change by the command line counts at the next read', async () => {
    const { homeDir, service, record } = await station();
    const commandLine = new EnvironmentSecurityService({ homeDir });
    const rotated = await commandLine.rotateCredential();
    expect(await service.createPublicProof('nonce')).toMatchObject({
      environmentId: record.environmentId,
      signature: signedWith(rotated.credential, record.environmentId),
    });
    const reset = await commandLine.resetEnvironment();
    expect((await service.getPublicHandshake()).environmentId).toBe(
      reset.environmentId,
    );
  });

  test('a revoked device is refused at once', async () => {
    const { service } = await station();
    const { device, credential } = pairDevice(service);
    expect(service.verifyCredential(credential)).toBe(true);
    await service.getPublicHandshake();
    service.devicePairing.revokeDevice(device.id, 'operator-credential');
    expect(service.verifyCredential(credential)).toBe(false);
  });

  test('a changed or damaged record is refused, not waited for', async () => {
    const { service, recordPath } = await station();
    writeFileSync(recordPath, 'not json', { mode: 0o600 });
    await expect(service.getPublicHandshake()).rejects.toThrow(
      'Corrupt environment security record',
    );
  });
});

describe('a record that is missing while Station runs', () => {
  test('says what is wrong and what helps, and creates nothing', async () => {
    const { service, recordPath } = await station();
    rmSync(recordPath);
    const app = new Hono();
    configureRuntimeHttp({
      app: app as never,
      logger: createLogger({ name: 'identity-missing', level: 'error' }),
      eventBus: { emit: () => {} } as unknown as EventBus,
      security: {
        verifyCredential: (credential) => service.verifyCredential(credential),
        resolveGrantedScope: (credential) =>
          service.resolveGrantedScope(credential),
        allowedOrigins: [ORIGIN],
      },
    });
    configureRuntimePublicRoutes(app as never, service);
    const answer = await app.request(
      `${ORIGIN}${PUBLIC_STATION_HANDSHAKE_PATH}`,
    );
    expect(answer.status).toBe(503);
    expect(await answer.json()).toMatchObject({
      success: false,
      code: 'station_identity_missing',
      error:
        'Station can’t find its identity file. Restart Station to create it again. Paired devices keep their access.',
    });
    expect(existsSync(recordPath)).toBe(false);
  });

  test('a restart creates it again', async () => {
    const { homeDir, recordPath, record } = await station();
    rmSync(recordPath);
    const restarted = new EnvironmentSecurityService({ homeDir });
    const created = await restarted.initialize();
    expect(JSON.parse(readFileSync(recordPath, 'utf8'))).toEqual(created);
    expect(created.credential).not.toBe(record.credential);
    expect((await restarted.getPublicHandshake()).environmentId).toBe(
      created.environmentId,
    );
  });

  test('a restart keeps the identity, and every paired device and Station keeps its access', async () => {
    const { homeDir, service, recordPath, record } = await station();
    const phone = pairDevice(service);
    const other = pairDevice(service, 'delegation');
    rmSync(recordPath);

    const restarted = new EnvironmentSecurityService({ homeDir });
    const created = await restarted.initialize();
    expect(created.environmentId).toBe(record.environmentId);
    const read = protectedRead(restarted);
    expect((await read(phone.credential)).status).toBe(200);
    expect((await read(other.credential)).status).toBe(200);
    expect((await read(created.credential)).status).toBe(200);
    if (process.platform !== 'win32')
      expect(statSync(recordPath).mode & 0o777).toBe(0o600);
  });

  test('whoever kept the old operator credential is refused, and the old one proves nothing', async () => {
    const { homeDir, service, recordPath, record } = await station();
    pairDevice(service);
    rmSync(recordPath);
    const restarted = new EnvironmentSecurityService({ homeDir });
    const created = await restarted.initialize();

    const refused = await protectedRead(restarted)(record.credential);
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({
      error: { code: 'authentication_required' },
    });
    const nonce = createStationProofNonce();
    const response = await restarted.createPublicProof(nonce);
    const proves = (credential: string) =>
      verifyStationEnvironmentProof({
        credential,
        environmentId: record.environmentId,
        nonce,
        response,
      });
    expect(await proves(record.credential)).toBe(false);
    expect(await proves(created.credential)).toBe(true);
  });

  test.each([
    ['is not readable', () => '{'],
    ['names no identity', () => '{}'],
    [
      'has a damaged device',
      (intact: string) => {
        const registry = JSON.parse(intact);
        registry.devices[0].credentialHash = 'cut off';
        return JSON.stringify(registry);
      },
    ],
  ])(
    'a device file that %s: the start says what is wrong and writes nothing',
    async (_name, damage) => {
      const { homeDir, service, recordPath } = await station();
      const { credential } = pairDevice(service);
      rmSync(recordPath);
      const registryPath = join(homeDir, 'security/paired-devices.json');
      const intact = readFileSync(registryPath, 'utf8');
      writeFileSync(registryPath, damage(intact), { mode: 0o600 });
      await expect(
        new EnvironmentSecurityService({ homeDir }).initialize(),
      ).rejects.toThrow(/identity file .* is missing, .* is damaged/);
      expect(existsSync(recordPath)).toBe(false);
      // Nothing was guessed, so putting the device file back still helps.
      writeFileSync(registryPath, intact, { mode: 0o600 });
      const repaired = new EnvironmentSecurityService({ homeDir });
      await repaired.initialize();
      expect(repaired.verifyCredential(credential)).toBe(true);
    },
  );
});

describe('a read that meets a replacement', () => {
  const refusal = (code: string) =>
    new EnvironmentSecurityRecordError('Corrupt environment security record', {
      cause: Object.assign(new Error(code), { code }),
    });
  const record = {
    schemaVersion: 1 as const,
    environmentId: '33333333-3333-4333-8333-333333333333',
    credential: Buffer.alloc(32, 7).toString('base64url'),
  };

  test.each([0, 2])(
    'a handshake sees %i links until the reader yields',
    async (links) => {
      const { service, recordPath, record } = await station();
      const lstat = fs.lstatSync;
      const observed = new Set<number>();
      let replacing = true;
      const spy = vi.spyOn(fs, 'lstatSync').mockImplementation(function (
        this: typeof fs,
        ...args
      ) {
        const status = lstat.apply(this, args);
        if (args[0] === recordPath && status) {
          if (!observed.size) {
            queueMicrotask(() => {
              replacing = false;
            });
          }
          if (replacing) Object.assign(status, { nlink: links });
          observed.add(Number(status.nlink));
        }
        return status;
      });
      syncBuiltinESMExports();
      try {
        const handshake = service.getPublicHandshake();
        if (links === 0) {
          await expect(handshake).resolves.toMatchObject({
            environmentId: record.environmentId,
          });
        } else {
          await expect(handshake).rejects.toThrow(
            'Unsafe environment security record type',
          );
        }
        expect([...observed]).toEqual(links === 0 ? [0, 1] : [2]);
      } finally {
        spy.mockRestore();
        syncBuiltinESMExports();
      }
    },
  );

  test.each(['EPERM', 'EACCES', 'EBUSY', 'ENOENT'])(
    'tries again after %s',
    async (code) => {
      const read = vi
        .fn()
        .mockImplementationOnce(() => {
          throw refusal(code);
        })
        .mockReturnValue(record);
      await expect(readCurrentRecord(read)).resolves.toBe(record);
      expect(read).toHaveBeenCalledTimes(2);
    },
  );

  test('a file that stays unreadable is reported as that, not as missing', async () => {
    const read = vi.fn(() => {
      throw refusal('EACCES');
    });
    await expect(readCurrentRecord(read)).rejects.toThrow(
      'Corrupt environment security record',
    );
    expect(read).toHaveBeenCalledTimes(6);
  });
});
