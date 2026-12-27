import { createHmac } from 'node:crypto';
import fs, {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pairingScopePresetString } from '@kontourai/station-contracts';
import {
  ensureStationHomeSchemaSync,
  STATION_HOME_SCHEMA_FILE,
  STATION_HOME_SCHEMA_VERSION,
} from '@kontourai/station-shared/station-home-schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DEVICE_WITHOUT_HOST_SHELL } from '../../../__test-utils__/owner-standing.js';
import { createLogger } from '../../../utils/logger.js';
import type { DevicePairingService } from '../device-pairing-service.js';

const ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH = 'security/environment.json';

function revisionEvidenceKeyPath(
  homeDir: string,
  environmentId: string,
): string {
  return join(homeDir, 'security', `revision-evidence-${environmentId}.key`);
}

interface EnvironmentSecuritySnapshot {
  schemaVersion: 1;
  environmentId: string;
  credential: string;
}

interface EnvironmentSecurityServiceInstance {
  initialize(): Promise<EnvironmentSecuritySnapshot>;
  readExistingRecord(): Promise<EnvironmentSecuritySnapshot>;
  rotateCredential(): Promise<EnvironmentSecuritySnapshot>;
  resetEnvironment(): Promise<EnvironmentSecuritySnapshot>;
  verifyCredential(candidate: string): boolean;
  pseudonymizePairingAuditSource(source: string): string;
  signRevisionEvidenceAuthorityBinding(binding: string): string;
  identifyDevice(candidate: string): { id: string; name: string } | null;
  credentialHasOwnerStanding(candidate: string): boolean;
  authorizeCredential(
    candidate: string,
    request: {
      method: string;
      path: string;
      activity?: { lastSeenFrom?: 'loopback' | 'lan' | 'tailnet' };
    },
  ): boolean;
  readonly devicePairing: Pick<
    DevicePairingService,
    | 'setDeviceApprovalAuthority'
    | 'createOffer'
    | 'requestPairing'
    | 'confirmRequest'
    | 'exchange'
    | 'identifyDevice'
    | 'revokeDevice'
  >;
}

interface EnvironmentSecurityServiceConstructor {
  new (options: {
    homeDir: string;
    hostname?: string;
    port?: number;
    lockRetryMs?: number;
    lockTimeoutMs?: number;
    staleLockAgeMs?: number;
    isProcessAlive?: (pid: number) => boolean;
    hostIdentity?: string;
    soleStation?: boolean;
  }): EnvironmentSecurityServiceInstance;
}

async function loadEnvironmentSecurityService(): Promise<EnvironmentSecurityServiceConstructor> {
  const modulePath = '../environment-security-service.js';
  try {
    const module = (await import(/* @vite-ignore */ modulePath)) as {
      EnvironmentSecurityService?: EnvironmentSecurityServiceConstructor;
    };
    if (module.EnvironmentSecurityService)
      return module.EnvironmentSecurityService;
  } catch {
    // The RED suite deliberately executes before the service exists.
  }
  throw new Error(
    'EnvironmentSecurityService is not implemented; identity persistence behavior is RED',
  );
}

const testHomes: string[] = [];

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'station-environment-security-'));
  testHomes.push(home);
  return home;
}

const EXISTING_RECORD: EnvironmentSecuritySnapshot = {
  schemaVersion: 1,
  environmentId: '33333333-3333-4333-8333-333333333333',
  credential: Buffer.alloc(32, 7).toString('base64url'),
};

function seedExistingRecord(
  homeDir: string,
  record: unknown = EXISTING_RECORD,
): void {
  ensureStationHomeSchemaSync(homeDir);
  const securityDir = join(homeDir, 'security');
  mkdirSync(securityDir, { mode: 0o700 });
  chmodSync(securityDir, 0o700);
  const recordPath = join(securityDir, 'environment.json');
  writeFileSync(recordPath, `${JSON.stringify(record)}\n`);
  chmodSync(recordPath, 0o600);
}

function securityInventory(homeDir: string): string[] {
  return readdirSync(join(homeDir, 'security')).sort();
}

function writeLock(
  homeDir: string,
  overrides: Partial<{
    pid: number;
    nonce: string;
    createdAt: number;
    host: string;
  }> = {},
): string {
  const lockPath = join(homeDir, 'security/.environment.lock');
  const old = Date.now() - 10_000;
  writeFileSync(
    lockPath,
    JSON.stringify({
      pid: 999_999,
      nonce: '661e12df-a948-4adb-9b44-c993d616c5a5',
      createdAt: old,
      host: 'test-host',
      ...overrides,
    }),
  );
  chmodSync(lockPath, 0o600);
  utimesSync(lockPath, old / 1_000, old / 1_000);
  return lockPath;
}

afterEach(() => {
  for (const home of testHomes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

describe('EnvironmentSecurityService', () => {
  test('reads an admitted existing record without creating a lock, revision key, or pairing state', async () => {
    const homeDir = makeHome();
    seedExistingRecord(homeDir);
    const beforeHome = readdirSync(homeDir).sort();
    const beforeSecurity = readdirSync(join(homeDir, 'security')).sort();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();

    await expect(
      new EnvironmentSecurityService({ homeDir }).readExistingRecord(),
    ).resolves.toEqual(EXISTING_RECORD);

    expect(readdirSync(homeDir).sort()).toEqual(beforeHome);
    expect(readdirSync(join(homeDir, 'security')).sort()).toEqual(
      beforeSecurity,
    );
    expect(readdirSync(join(homeDir, 'security'))).toEqual([
      'environment.json',
    ]);
    expect(statSync(join(homeDir, 'security')).mode & 0o777).toBe(0o700);
    expect(
      statSync(join(homeDir, ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH)).mode &
        0o777,
    ).toBe(0o600);
  });

  test('refuses a missing saved home without bootstrapping it', async () => {
    const parent = makeHome();
    const homeDir = join(parent, 'missing-station-home');
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();

    await expect(
      new EnvironmentSecurityService({ homeDir }).readExistingRecord(),
    ).rejects.toThrow('STATION_HOME_RESET_REQUIRED');

    expect(existsSync(homeDir)).toBe(false);
  });

  test.each([
    [
      'malformed',
      { schemaVersion: 1, environmentId: EXISTING_RECORD.environmentId },
    ],
    ['unsupported version', { ...EXISTING_RECORD, schemaVersion: 2 }],
  ])(
    'refuses a %s existing record without changing its home',
    async (_, record) => {
      const homeDir = makeHome();
      seedExistingRecord(homeDir, record);
      const recordPath = join(
        homeDir,
        ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH,
      );
      const before = readFileSync(recordPath, 'utf8');
      const EnvironmentSecurityService = await loadEnvironmentSecurityService();

      await expect(
        new EnvironmentSecurityService({ homeDir }).readExistingRecord(),
      ).rejects.toThrow(
        /Invalid environment security record|Unsupported environment security record version/,
      );

      expect(readFileSync(recordPath, 'utf8')).toBe(before);
      expect(readdirSync(join(homeDir, 'security')).sort()).toEqual([
        'environment.json',
      ]);
    },
  );

  test.each([
    ['older', STATION_HOME_SCHEMA_VERSION - 1],
    ['newer', STATION_HOME_SCHEMA_VERSION + 1],
  ])(
    'refuses an %s Station home schema without changing its record or inventory',
    async (_, schemaVersion) => {
      const homeDir = makeHome();
      seedExistingRecord(homeDir);
      const markerPath = join(homeDir, STATION_HOME_SCHEMA_FILE);
      const recordPath = join(
        homeDir,
        ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH,
      );
      writeFileSync(
        markerPath,
        `${JSON.stringify({ version: schemaVersion })}\n`,
      );
      const beforeMarker = readFileSync(markerPath, 'utf8');
      const beforeRecord = readFileSync(recordPath, 'utf8');
      const beforeInventory = securityInventory(homeDir);
      const EnvironmentSecurityService = await loadEnvironmentSecurityService();

      await expect(
        new EnvironmentSecurityService({ homeDir }).readExistingRecord(),
      ).rejects.toThrow(
        `Unsupported Station home schema version ${schemaVersion}; expected ${STATION_HOME_SCHEMA_VERSION}`,
      );

      expect(readFileSync(markerPath, 'utf8')).toBe(beforeMarker);
      expect(readFileSync(recordPath, 'utf8')).toBe(beforeRecord);
      expect(securityInventory(homeDir)).toEqual(beforeInventory);
    },
  );

  test.each([
    [
      'security directory',
      'security',
      0o755,
      'Unsafe environment security directory permissions',
    ],
    [
      'environment record',
      ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH,
      0o644,
      'Unsafe environment security record permissions',
    ],
  ])(
    'refuses a %s with non-private mode %o without repairing it',
    async (_, relativePath, mode, expectedError) => {
      const homeDir = makeHome();
      seedExistingRecord(homeDir);
      const target = join(homeDir, relativePath);
      chmodSync(target, mode);
      const beforeRecord = readFileSync(
        join(homeDir, ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH),
        'utf8',
      );
      const beforeInventory = securityInventory(homeDir);
      const EnvironmentSecurityService = await loadEnvironmentSecurityService();

      await expect(
        new EnvironmentSecurityService({ homeDir }).readExistingRecord(),
      ).rejects.toThrow(expectedError);

      expect(statSync(target).mode & 0o777).toBe(mode);
      expect(
        readFileSync(
          join(homeDir, ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH),
          'utf8',
        ),
      ).toBe(beforeRecord);
      expect(securityInventory(homeDir)).toEqual(beforeInventory);
    },
  );

  test('refuses a symlinked security directory without following or repairing it', async () => {
    const homeDir = makeHome();
    ensureStationHomeSchemaSync(homeDir);
    const target = join(homeDir, 'security-target');
    mkdirSync(target, { mode: 0o700 });
    symlinkSync(target, join(homeDir, 'security'));
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();

    await expect(
      new EnvironmentSecurityService({ homeDir }).readExistingRecord(),
    ).rejects.toThrow('Invalid environment security directory');

    expect(readdirSync(homeDir).sort()).toEqual([
      '.station-home-schema.json',
      'security',
      'security-target',
    ]);
  });

  test('atomically creates one high-entropy identity and credential record', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const service = new EnvironmentSecurityService({ homeDir });

    const snapshot = await service.initialize();
    const stored = JSON.parse(
      readFileSync(
        join(homeDir, ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH),
        'utf8',
      ),
    );

    expect(snapshot.environmentId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(snapshot.credential).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(Buffer.from(snapshot.credential, 'base64url')).toHaveLength(32);
    expect(stored).toEqual(snapshot);
    expect(Object.keys(stored).sort()).toEqual([
      'credential',
      'environmentId',
      'schemaVersion',
    ]);
  });

  test('reload is stable across endpoint and process-lifetime inputs', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const first = await new EnvironmentSecurityService({
      homeDir,
      hostname: '127.0.0.1',
      port: 3000,
    }).initialize();
    const reloaded = await new EnvironmentSecurityService({
      homeDir,
      hostname: 'station.example.test',
      port: 9443,
    }).initialize();

    expect(reloaded).toEqual(first);
  });

  test('derives stable keyed pairing-audit source pseudonyms without persisting a new secret', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const first = new EnvironmentSecurityService({ homeDir });
    await first.initialize();
    const source = '198.51.100.44';
    const firstId = first.pseudonymizePairingAuditSource(source);
    const reloadedId = new EnvironmentSecurityService({
      homeDir,
    }).pseudonymizePairingAuditSource(source);

    expect(firstId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(reloadedId).toBe(firstId);
    expect(firstId).not.toContain(source);
    expect(
      Object.keys(
        JSON.parse(
          readFileSync(
            join(homeDir, ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH),
            'utf8',
          ),
        ),
      ).sort(),
    ).toEqual(['credential', 'environmentId', 'schemaVersion']);
  });

  test('keeps revision authority signatures stable across credential rotation and restart while separating forged content', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const first = new EnvironmentSecurityService({ homeDir });
    const initial = await first.initialize();
    const binding = '{"revisionId":"revision-1","scope":"task-1"}';
    const signature = first.signRevisionEvidenceAuthorityBinding(binding);
    const credentialForgery = createHmac(
      'sha256',
      Buffer.from(initial.credential, 'base64url'),
    )
      .update('station.revision-evidence.authority.v1\0')
      .update(binding)
      .digest('base64url');
    const keyPath = revisionEvidenceKeyPath(homeDir, initial.environmentId);
    const keyBeforeRotation = readFileSync(keyPath, 'utf8');

    expect(credentialForgery).not.toBe(signature);

    const rotated = await first.rotateCredential();
    expect(rotated.environmentId).toBe(initial.environmentId);
    expect(rotated.credential).not.toBe(initial.credential);
    expect(readFileSync(keyPath, 'utf8')).toBe(keyBeforeRotation);
    expect(first.signRevisionEvidenceAuthorityBinding(binding)).toBe(signature);

    const restarted = new EnvironmentSecurityService({ homeDir });
    await restarted.initialize();
    expect(restarted.signRevisionEvidenceAuthorityBinding(binding)).toBe(
      signature,
    );
    expect(
      restarted.signRevisionEvidenceAuthorityBinding(`${binding} forged`),
    ).not.toBe(signature);
    expect(signature).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  test('restricts its owned directory and record to operator-only modes', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const snapshot = await new EnvironmentSecurityService({
      homeDir,
    }).initialize();
    const recordPath = join(homeDir, ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH);
    const revisionKeyPath = revisionEvidenceKeyPath(
      homeDir,
      snapshot.environmentId,
    );

    expect(statSync(recordPath).mode & 0o777).toBe(0o600);
    expect(statSync(join(recordPath, '..')).mode & 0o777).toBe(0o700);
    expect(statSync(revisionKeyPath).mode & 0o777).toBe(0o600);
    const revisionKey = readFileSync(revisionKeyPath, 'utf8');
    expect(revisionKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(revisionKey, 'base64url')).toHaveLength(32);
  });

  test('fails closed without replacing a corrupt or unsafe revision authority key', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const service = new EnvironmentSecurityService({ homeDir });
    const snapshot = await service.initialize();
    const keyPath = revisionEvidenceKeyPath(homeDir, snapshot.environmentId);

    writeFileSync(keyPath, 'corrupt');
    expect(() =>
      service.signRevisionEvidenceAuthorityBinding('binding'),
    ).toThrow(/invalid.*revision.*key/i);
    expect(readFileSync(keyPath, 'utf8')).toBe('corrupt');
    await expect(
      new EnvironmentSecurityService({ homeDir }).initialize(),
    ).rejects.toThrow(/invalid.*revision.*key/i);
    expect(readFileSync(keyPath, 'utf8')).toBe('corrupt');

    writeFileSync(keyPath, Buffer.alloc(32, 7).toString('base64url'));
    chmodSync(keyPath, 0o644);
    expect(() =>
      service.signRevisionEvidenceAuthorityBinding('binding'),
    ).toThrow(/unsafe.*revision.*key/i);
    expect(statSync(keyPath).mode & 0o777).toBe(0o644);
  });

  test('fails closed on a corrupt existing record without replacing it', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    await new EnvironmentSecurityService({ homeDir }).initialize();
    const recordPath = join(homeDir, ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH);
    writeFileSync(recordPath, '{"schemaVersion":1,"environmentId":"leaked"}');

    await expect(
      new EnvironmentSecurityService({ homeDir }).initialize(),
    ).rejects.toThrow(/invalid|corrupt|credential/i);
    expect(readFileSync(recordPath, 'utf8')).toBe(
      '{"schemaVersion":1,"environmentId":"leaked"}',
    );
  });

  test('credential rotation preserves identity while reset rotates identity and revision authority', async () => {
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const homeDir = makeHome();
    const service = new EnvironmentSecurityService({ homeDir });
    const initial = await service.initialize();
    const binding = '{"revisionId":"revision-1"}';
    const initialSignature =
      service.signRevisionEvidenceAuthorityBinding(binding);
    const initialKeyPath = revisionEvidenceKeyPath(
      homeDir,
      initial.environmentId,
    );
    const initialKey = readFileSync(initialKeyPath, 'utf8');
    const rotated = await service.rotateCredential();

    expect(rotated.environmentId).toBe(initial.environmentId);
    expect(rotated.credential).not.toBe(initial.credential);
    expect(readFileSync(initialKeyPath, 'utf8')).toBe(initialKey);
    expect(service.signRevisionEvidenceAuthorityBinding(binding)).toBe(
      initialSignature,
    );

    const reset = await service.resetEnvironment();
    expect(reset.environmentId).not.toBe(initial.environmentId);
    expect(reset.credential).not.toBe(rotated.credential);
    expect(() => statSync(initialKeyPath)).toThrow();
    const resetKeyPath = revisionEvidenceKeyPath(homeDir, reset.environmentId);
    expect(readFileSync(resetKeyPath, 'utf8')).not.toBe(initialKey);
    const resetSignature =
      service.signRevisionEvidenceAuthorityBinding(binding);
    expect(resetSignature).not.toBe(initialSignature);

    const restarted = new EnvironmentSecurityService({ homeDir });
    await restarted.initialize();
    expect(restarted.signRevisionEvidenceAuthorityBinding(binding)).toBe(
      resetSignature,
    );
  });

  test('verifies the complete credential without ordinary string equality semantics', async () => {
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const service = new EnvironmentSecurityService({ homeDir: makeHome() });
    const snapshot = await service.initialize();

    expect(service.verifyCredential(snapshot.credential)).toBe(true);
    expect(service.verifyCredential(`${snapshot.credential}x`)).toBe(false);
    expect(service.verifyCredential('')).toBe(false);
  });

  test('identifyDevice passes through to the paired-device registry and never resolves the operator credential', async () => {
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const service = new EnvironmentSecurityService({ homeDir: makeHome() });
    const snapshot = await service.initialize();

    // The operator credential verifies (loopback/master auth), but it is
    // never a device — this is exactly the distinction Web Push subscribe
    // routes rely on to reject operator-only callers.
    expect(service.verifyCredential(snapshot.credential)).toBe(true);
    expect(service.identifyDevice(snapshot.credential)).toBeNull();
    expect(service.identifyDevice('unknown-credential')).toBeNull();

    const offer = service.devicePairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = service.devicePairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Casey phone',
      requesterPosition: 'unproven',
    });
    service.devicePairing.confirmRequest(
      request.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const exchanged = service.devicePairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });

    expect(service.identifyDevice(exchanged.credential)).toMatchObject({
      id: exchanged.device.id,
      name: 'Casey phone',
    });

    // Runtime authentication supplies a coarse server-derived peer class;
    // the service records it only for a paired credential, never for the
    // operator credential that is deliberately not a device record.
    expect(
      service.authorizeCredential(exchanged.credential, {
        method: 'GET',
        path: '/api/projects',
        activity: { lastSeenFrom: 'lan' },
      }),
    ).toBe(true);
    expect(service.identifyDevice(exchanged.credential)).toMatchObject({
      usageCount: 1,
      lastSeenFrom: 'lan',
      lastActiveDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect(
      service.authorizeCredential(snapshot.credential, {
        method: 'GET',
        path: '/api/projects',
        activity: { lastSeenFrom: 'tailnet' },
      }),
    ).toBe(true);
    expect(service.identifyDevice(snapshot.credential)).toBeNull();

    service.devicePairing.revokeDevice(
      exchanged.device.id,
      'operator-credential',
    );
    expect(service.identifyDevice(exchanged.credential)).toBeNull();
  });

  test('keeps exact peer-credential mutations operator-only while preserving scoped metadata reads and prefix boundaries', async () => {
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const service = new EnvironmentSecurityService({ homeDir: makeHome() });
    const operator = await service.initialize();
    const offer = service.devicePairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = service.devicePairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Default paired device',
      requesterPosition: 'unproven',
    });
    service.devicePairing.confirmRequest(
      request.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const paired = service.devicePairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });

    for (const path of [
      '/api/environments/peers',
      '/api/environments/peers/environment-b',
      '/api/environments/peers/environment-b/credential',
    ]) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        expect(
          service.authorizeCredential(operator.credential, { method, path }),
        ).toBe(true);
        expect(
          service.authorizeCredential(paired.credential, { method, path }),
        ).toBe(false);
      }
    }

    for (const method of ['GET', 'HEAD']) {
      expect(
        service.authorizeCredential(paired.credential, {
          method,
          path: '/api/environments/peers',
        }),
      ).toBe(true);
    }

    for (const path of [
      '/api/environments/peersuffix',
      '/api/environments/peers-archive/environment-b',
    ]) {
      expect(
        service.authorizeCredential(paired.credential, {
          method: 'POST',
          path,
        }),
      ).toBe(true);
    }
  });

  test("admits the owner's own device to the paired-Station chat writes and nothing else in the peer family", async () => {
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const service = new EnvironmentSecurityService({ homeDir: makeHome() });
    await service.initialize();
    const pair = (scope: string) => {
      const offer = service.devicePairing.createOffer({
        endpoint: 'https://station.example.test',
        scope,
      });
      const request = service.devicePairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Phone',
        requesterPosition: 'unproven',
      });
      service.devicePairing.confirmRequest(
        request.requestId,
        {
          kind: 'presented-credential',
        },
        undefined,
        { matchNumber: request.matchNumber, mayDeny: true },
      );
      return service.devicePairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      }).credential;
    };
    const owner = pair(pairingScopePresetString('standard'));
    const device = pair(DEVICE_WITHOUT_HOST_SHELL);
    expect(service.credentialHasOwnerStanding(owner)).toBe(true);

    const chat = [
      '/api/environments/peers/environment-b/chat-api/api/orchestration/chat',
      '/api/environments/peers/environment-b/chat-api/api/orchestration/commands',
      // Continuing one of the owner's conversations on that Station.
      '/api/environments/peers/environment-b/conversation-handoffs',
    ];
    for (const path of chat) {
      expect(service.authorizeCredential(owner, { method: 'POST', path })).toBe(
        true,
      );
      expect(
        service.authorizeCredential(device, { method: 'POST', path }),
      ).toBe(false);
      for (const method of ['PUT', 'PATCH', 'DELETE'])
        expect(service.authorizeCredential(owner, { method, path })).toBe(
          false,
        );
    }
    for (const path of [
      '/api/environments/peers',
      '/api/environments/peers/environment-b',
      '/api/environments/peers/environment-b/credential',
      '/api/environments/peers/environment-b/chat-api/api/orchestration/chat/extra',
      '/api/environments/peers/environment-b/chat-api/api/orchestration/delegations',
      '/api/environments/peers/environment-b/nested/chat-api/api/orchestration/chat',
      '/api/environments/peers/environment-b/conversation-handoffs/extra',
      '/api/environments/peers/environment-b/nested/conversation-handoffs',
    ])
      expect(service.authorizeCredential(owner, { method: 'POST', path })).toBe(
        false,
      );
  });

  test('rejects a valid-looking record with unexpected schema keys', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const service = new EnvironmentSecurityService({ homeDir });
    const snapshot = await service.initialize();
    const recordPath = join(homeDir, ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH);
    writeFileSync(
      recordPath,
      JSON.stringify({ ...snapshot, endpoint: 'https://secret-host.test' }),
    );

    await expect(service.initialize()).rejects.toThrow(/schema|invalid/i);
    expect(JSON.parse(readFileSync(recordPath, 'utf8'))).toHaveProperty(
      'endpoint',
    );
  });

  test('concurrent first use converges on one complete record', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const lockPath = join(homeDir, 'security/.environment.lock');
    const observations: Record<string, unknown>[] = [];
    const identities = new Map<string, string>();
    let total = 0;
    const record = (entry: Record<string, unknown>) => {
      total++;
      if (observations.length === 128) observations.shift();
      observations.push({ order: total, ...entry });
    };
    const lstat = fs.lstatSync;
    const spy = vi.spyOn(fs, 'lstatSync').mockImplementation(function (
      this: typeof fs,
      ...args
    ) {
      try {
        const status = lstat.apply(this, args);
        if (args[0] === lockPath && status) {
          const identity = `${status.dev}:${status.ino}`;
          if (!identities.has(identity) && identities.size < 32)
            identities.set(identity, `opaque-${identities.size + 1}`);
          record({
            event: 'canonical-lock-stat',
            identity: identities.get(identity) ?? 'overflow',
            regular: status.isFile(),
            symbolic: status.isSymbolicLink(),
            nlink: Number(status.nlink),
            privateMode: (Number(status.mode) & 0o077) === 0,
          });
        }
        return status;
      } catch (error) {
        if (args[0] === lockPath)
          record({
            event: 'canonical-lock-stat-rejected',
            code:
              error &&
              typeof error === 'object' &&
              'code' in error &&
              ['ENOENT', 'EEXIST', 'EPERM', 'EACCES'].includes(
                String(error.code),
              )
                ? String(error.code)
                : 'other',
          });
        throw error;
      }
    });
    syncBuiltinESMExports();
    try {
      const snapshots = await Promise.all(
        Array.from({ length: 12 }, () =>
          new EnvironmentSecurityService({ homeDir }).initialize(),
        ),
      );

      expect(
        new Set(snapshots.map(({ environmentId }) => environmentId)),
      ).toEqual(new Set([snapshots[0].environmentId]));
      expect(new Set(snapshots.map(({ credential }) => credential))).toEqual(
        new Set([snapshots[0].credential]),
      );
      expect(() =>
        JSON.parse(
          readFileSync(
            join(homeDir, ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH),
            'utf8',
          ),
        ),
      ).not.toThrow();
      expect(
        observations.length,
        'the observer must reach actual lock stats',
      ).toBeGreaterThan(0);
    } catch (error) {
      const receipt = { observations, total, truncated: total > 128 };
      createLogger({ name: 'environment-lock-observation' }).info(
        'Environment lock failure observation',
        { environmentLockObservation: receipt },
      );
      if (error && typeof error === 'object' && Object.isExtensible(error))
        Object.defineProperty(error, 'environmentLockObservation', {
          value: JSON.stringify(receipt),
          enumerable: true,
          configurable: true,
        });
      throw error;
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
  });

  test('recovers an aged crash lock only after proving its owner is dead', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const initial = await new EnvironmentSecurityService({
      homeDir,
    }).initialize();
    writeLock(homeDir);

    const recovered = await new EnvironmentSecurityService({
      homeDir,
      staleLockAgeMs: 1,
      hostIdentity: 'test-host',
      isProcessAlive: () => false,
    }).initialize();

    expect(recovered).toEqual(initial);
    expect(() =>
      statSync(join(homeDir, 'security/.environment.lock')),
    ).toThrow();
  });

  test('normalizes a complete lock whose atomic publication was interrupted', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const initial = await new EnvironmentSecurityService({
      homeDir,
    }).initialize();
    const nonce = '661e12df-a948-4adb-9b44-c993d616c5a5';
    const lockPath = writeLock(homeDir, { nonce });
    linkSync(
      lockPath,
      join(homeDir, `security/.environment.lock.candidate.${nonce}`),
    );

    const recovered = await new EnvironmentSecurityService({
      homeDir,
      staleLockAgeMs: 1,
      hostIdentity: 'test-host',
      isProcessAlive: () => false,
    }).initialize();

    expect(recovered).toEqual(initial);
    expect(() => statSync(lockPath)).toThrow();
  });

  test('never steals an aged lock from a live or PID-reused owner', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const initial = await new EnvironmentSecurityService({
      homeDir,
    }).initialize();
    const lockPath = writeLock(homeDir, { pid: process.ppid });
    const originalLock = readFileSync(lockPath, 'utf8');

    await expect(
      new EnvironmentSecurityService({
        homeDir,
        lockRetryMs: 2,
        lockTimeoutMs: 15,
        staleLockAgeMs: 1,
        hostIdentity: 'test-host',
        isProcessAlive: () => true,
      }).initialize(),
    ).rejects.toThrow(/timed out/i);

    expect(readFileSync(lockPath, 'utf8')).toBe(originalLock);
    expect(
      JSON.parse(
        readFileSync(
          join(homeDir, ENVIRONMENT_SECURITY_RECORD_RELATIVE_PATH),
          'utf8',
        ),
      ),
    ).toEqual(initial);
  });

  test('recovers a lock left by a former process that had this one’s pid', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const initial = await new EnvironmentSecurityService({
      homeDir,
    }).initialize();
    const lockPath = writeLock(homeDir, { pid: process.pid });

    const recovered = await new EnvironmentSecurityService({
      homeDir,
      staleLockAgeMs: 1,
      hostIdentity: 'test-host',
    }).initialize();

    expect(recovered).toEqual(initial);
    expect(() => statSync(lockPath)).toThrow();
  });

  test.each([
    ['another container', { host: 'former-container' }],
    ['a process number that is used again', { pid: process.ppid }],
    ['nobody it names', undefined],
  ])(
    'the running Station clears a leftover lock of %s; a command on the same home does not',
    async (_, owner) => {
      const homeDir = makeHome();
      const EnvironmentSecurityService = await loadEnvironmentSecurityService();
      const initial = await new EnvironmentSecurityService({
        homeDir,
      }).initialize();
      const lockPath = writeLock(homeDir, owner);
      if (!owner) writeFileSync(lockPath, '', { mode: 0o600 });
      const options = {
        homeDir,
        hostIdentity: 'test-host',
        staleLockAgeMs: 30,
      };
      // What else lies there stays, however much it looks like a lock.
      for (const name of ['.environment.lock.mine', 'other.lock', 'notes.txt'])
        writeFileSync(join(homeDir, 'security', name), name, { mode: 0o600 });
      const files = () => readdirSync(join(homeDir, 'security')).sort();
      const before = files();
      await expect(
        new EnvironmentSecurityService({
          ...options,
          lockTimeoutMs: 60,
        }).initialize(),
      ).rejects.toThrow(/lock/i);
      expect(existsSync(lockPath)).toBe(true);

      expect(
        await new EnvironmentSecurityService({
          ...options,
          soleStation: true,
        }).initialize(),
      ).toEqual(initial);
      expect(files()).toEqual(
        before.filter((name) => name !== '.environment.lock'),
      );
    },
  );

  test('the running Station waits for a command that holds the lock now', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    await new EnvironmentSecurityService({ homeDir }).initialize();
    const lockPath = writeLock(homeDir, { host: 'a-command' });
    let kept = true;
    setTimeout(() => {
      kept = existsSync(lockPath);
      rmSync(lockPath, { force: true });
    }, 150);
    await new EnvironmentSecurityService({
      homeDir,
      soleStation: true,
      staleLockAgeMs: 1_000,
    }).initialize();
    expect(kept).toBe(true);
  });

  test('rejects a symlink lock instead of following or stealing it', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    await new EnvironmentSecurityService({ homeDir }).initialize();
    const target = join(homeDir, 'lock-target');
    writeFileSync(target, 'not a lock');
    symlinkSync(target, join(homeDir, 'security/.environment.lock'));

    await expect(
      new EnvironmentSecurityService({
        homeDir,
        lockTimeoutMs: 15,
      }).initialize(),
    ).rejects.toThrow(/unsafe.*lock/i);
  });

  test('rejects a non-regular lock artifact', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    await new EnvironmentSecurityService({ homeDir }).initialize();
    const lockPath = join(homeDir, 'security/.environment.lock');
    mkdirSync(lockPath);

    await expect(
      new EnvironmentSecurityService({ homeDir }).initialize(),
    ).rejects.toThrow(/unsafe.*lock/i);
  });

  test('rejects an aged malformed regular lock without replacing it', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    await new EnvironmentSecurityService({ homeDir }).initialize();
    const lockPath = join(homeDir, 'security/.environment.lock');
    const old = Date.now() - 10_000;
    writeFileSync(lockPath, '{bad-json', { mode: 0o600 });
    utimesSync(lockPath, old / 1_000, old / 1_000);

    await expect(
      new EnvironmentSecurityService({
        homeDir,
        staleLockAgeMs: 1,
      }).initialize(),
    ).rejects.toThrow(/invalid.*lock/i);
    expect(readFileSync(lockPath, 'utf8')).toBe('{bad-json');
  });

  test('fails closed for an aged legacy zero-byte lock', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const initial = await new EnvironmentSecurityService({
      homeDir,
    }).initialize();
    const lockPath = join(homeDir, 'security/.environment.lock');
    const old = Date.now() - 10_000;
    writeFileSync(lockPath, '', { mode: 0o600 });
    utimesSync(lockPath, old / 1_000, old / 1_000);

    await expect(
      new EnvironmentSecurityService({
        homeDir,
        staleLockAgeMs: 1,
      }).initialize(),
    ).rejects.toThrow(/invalid.*lock/i);
    expect(initial.environmentId).toBeTruthy();
    expect(statSync(lockPath).size).toBe(0);
  });

  // archive#1887: the /api/pairing family stays operator-only, with exactly
  // one narrow exception. These are the security boundary — the deny cases
  // matter more than the allow case.
  test('a promoted device reaches only the three pending-request leaves, and nothing else under /api/pairing', async () => {
    const homeDir = makeHome();
    const EnvironmentSecurityService = await loadEnvironmentSecurityService();
    const service = new EnvironmentSecurityService({ homeDir });
    await service.initialize();

    // Only the explicit access:approve promotion below opens /api/pairing.
    const offer = service.devicePairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: DEVICE_WITHOUT_HOST_SHELL,
    });
    const request = service.devicePairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Casey phone',
      requesterPosition: 'unproven',
    });
    service.devicePairing.confirmRequest(
      request.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const exchanged = service.devicePairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    const cred = exchanged.credential;

    // Before promotion the whole family is refused, exactly as before archive#1887.
    expect(
      service.authorizeCredential(cred, {
        method: 'GET',
        path: '/api/pairing/requests',
      }),
    ).toBe(false);

    service.devicePairing.setDeviceApprovalAuthority(
      exchanged.device.id,
      true,
      { kind: 'presented-credential' },
    );

    // ALLOWED: exactly the three leaves.
    expect(
      service.authorizeCredential(cred, {
        method: 'GET',
        path: '/api/pairing/requests',
        activity: { lastSeenFrom: 'tailnet' },
      }),
    ).toBe(true);
    expect(service.devicePairing.identifyDevice(cred)).toMatchObject({
      usageCount: 1,
      lastSeenFrom: 'tailnet',
    });
    expect(
      service.authorizeCredential(cred, {
        method: 'POST',
        path: `/api/pairing/requests/${request.requestId}/confirm`,
      }),
    ).toBe(true);
    expect(
      service.authorizeCredential(cred, {
        method: 'DELETE',
        path: `/api/pairing/requests/${request.requestId}`,
      }),
    ).toBe(true);

    // REFUSED: everything else in the family. Minting offers and revoking
    // devices are the authority-to-mint-authority routes and must stay
    // operator-only; the device inventory is not readable either.
    for (const denied of [
      { method: 'POST', path: '/api/pairing/offers' },
      { method: 'DELETE', path: '/api/pairing/offers/abc' },
      // #6048: a promoted approver neither reads reachability nor changes it.
      { method: 'GET', path: '/api/pairing/reachability' },
      { method: 'POST', path: '/api/pairing/reachability/tailnet' },
      // Nor checks the address a code would carry: it cannot make one.
      { method: 'POST', path: '/api/pairing/endpoint-check' },
      { method: 'GET', path: '/api/pairing/devices' },
      { method: 'DELETE', path: `/api/pairing/devices/${exchanged.device.id}` },
      // Wrong verb on an allowed path.
      { method: 'DELETE', path: '/api/pairing/requests' },
      {
        method: 'GET',
        path: `/api/pairing/requests/${request.requestId}/confirm`,
      },
      // A future route under the same prefix is denied by default.
      { method: 'POST', path: '/api/pairing/requests/x/escalate' },
      // A query string must never widen the match.
      { method: 'GET', path: '/api/pairing/devices?x=/api/pairing/requests' },
    ]) {
      expect(
        service.authorizeCredential(cred, denied),
        `${denied.method} ${denied.path} must be refused`,
      ).toBe(false);
    }

    // And a NON-promoted device still gets nothing, even on the leaves.
    const second = service.devicePairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: DEVICE_WITHOUT_HOST_SHELL,
    });
    const secondRequest = service.devicePairing.requestPairing({
      offerId: second.offerId,
      proof: second.challenge,
      deviceName: 'Laptop',
      requesterPosition: 'unproven',
    });
    service.devicePairing.confirmRequest(
      secondRequest.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: secondRequest.matchNumber, mayDeny: true },
    );
    const plain = service.devicePairing.exchange({
      offerId: second.offerId,
      proof: second.challenge,
      requestId: secondRequest.requestId,
    });
    expect(
      service.authorizeCredential(plain.credential, {
        method: 'GET',
        path: '/api/pairing/requests',
      }),
    ).toBe(false);

    // Revoking a promoted device drops the authority with it.
    service.devicePairing.revokeDevice(
      exchanged.device.id,
      'operator-credential',
    );
    expect(
      service.authorizeCredential(cred, {
        method: 'GET',
        path: '/api/pairing/requests',
      }),
    ).toBe(false);
  });
});
