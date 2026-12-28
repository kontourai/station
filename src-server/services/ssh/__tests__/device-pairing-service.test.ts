import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  DEVICE_PAIRING_SCOPE,
  PAIRING_SCOPE_HOME_CONTROL,
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_ORCHESTRATION_READ,
  pairingScopeIncludes,
  pairingScopePresetString,
} from '@kontourai/station-contracts';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { runDeviceScopeCommand } from '../../../../packages/cli/src/commands/device-access.js';
import { execFileSyncBounded } from '../../../../scripts/lib/bounded-capture.mjs';
import { credentialAuthorizedForScope } from '../../../security/pairing-route-scopes.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import {
  DevicePairingError,
  DevicePairingService,
  deviceNameFromUserAgent,
  MANUAL_CODE_ENTROPY_BITS,
  manualCodeFromEntropy,
  type PairingApproval,
  type PairingRequesterPosition,
} from '../device-pairing-service.js';

// Exercise the Windows rename boundary with real files on every host.
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
vi.mock('@kontourai/station-shared/fs-windows-compat', async (original) => {
  const actual =
    await original<
      typeof import('@kontourai/station-shared/fs-windows-compat')
    >();
  return {
    ...actual,
    renameFileSyncRetrying: (source: string, destination: string) =>
      actual.renameFileSyncRetrying(source, destination, 'win32'),
  };
});
const actualRename = vi.mocked(renameSync).getMockImplementation()!;
afterEach(() => {
  vi.mocked(renameSync).mockImplementation(actualRename).mockClear();
});

const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const MAX_RELAY_ALIAS_TTL_MS = 30 * 24 * 60 * 60_000;
const MAX_RELAY_ALIASES_PER_DEVICE = 8;
/**
 * The operator approving from a session that presented a credential — what
 * every pre-archive#1490 `confirmRequest()` call implicitly assumed it was.
 */
const OPERATOR_APPROVAL: PairingApproval = { kind: 'presented-credential' };
const FLOOR_APPROVAL: PairingApproval = {
  kind: 'unauthenticated',
  stationAttested: true,
};

function confirmMatching(
  service: DevicePairingService,
  receipt: { requestId: string; matchNumber?: string },
  approval: PairingApproval,
  binding?: Parameters<DevicePairingService['confirmRequest']>[2],
  grant?: Parameters<DevicePairingService['confirmRequest']>[3],
) {
  return service.confirmRequest(receipt.requestId, approval, binding, {
    matchNumber: receipt.matchNumber,
    mayDeny: true,
    ...grant,
  });
}
const homes: string[] = [];

describe('manual pairing-code entropy (station#2060)', () => {
  test('rejects the modulo-biased byte tail while retaining accepted boundaries', () => {
    const bytes = Uint8Array.from([
      248,
      249,
      250,
      251,
      252,
      253,
      254,
      255,
      0,
      30,
      31,
      61,
      62,
      92,
      93,
      123,
      124,
      154,
      155,
      247,
      ...Array(12).fill(0),
    ]);

    const code = manualCodeFromEntropy(() => bytes);
    expect(code).toBe('2Z2Z2Z2Z2Z');
    expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}$/);
    expect(MANUAL_CODE_ENTROPY_BITS).toBeCloseTo(49.54, 2);
  });

  test('fails loudly after bounded all-rejected entropy batches', () => {
    const readBytes = vi.fn(() => new Uint8Array(32).fill(255));

    expect(() => manualCodeFromEntropy(readBytes)).toThrow(
      'Manual pairing-code entropy source yielded insufficient bytes',
    );
    expect(readBytes).toHaveBeenCalledTimes(4);
  });

  test('fails loudly when the entropy source returns a malformed batch', () => {
    expect(() => manualCodeFromEntropy(() => new Uint8Array(31))).toThrow(
      'Manual pairing-code entropy source returned wrong size',
    );
  });
});

describe('same-device relay credential aliases (station#2386)', () => {
  test('issues a read-only alias for the same Device without exposing it in inventory or local authority', async () => {
    const { service, homeDir } = harness();
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Owner browser',
    });
    confirmMatching(service, request, OPERATOR_APPROVAL);
    const parent = service.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
      locality: 'home-possession',
      mintKind: 'local-grant',
    });

    const alias = service.issueRelayCredentialAlias(
      parent.credential,
      parent.device.id,
    );
    expect(alias).toMatchObject({
      deviceId: parent.device.id,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      expiresAt: 1_000 + MAX_RELAY_ALIAS_TTL_MS,
    });
    expect(service.identifyDevice(alias.credential)).toMatchObject({
      id: parent.device.id,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    });
    expect(service.verifyCredential(alias.credential)).toBe(true);
    expect(service.verifyCredential(parent.credential)).toBe(true);
    expect(service.credentialAliasId(alias.credential)).toBe(alias.aliasId);
    expect(service.credentialAliasId(parent.credential)).toBeUndefined();
    expect(service.credentialLocality(parent.credential)).toBe(
      'home-possession',
    );
    expect(service.credentialMintKind(parent.credential)).toBe('local-grant');
    expect(service.credentialLocality(alias.credential)).toBeUndefined();
    expect(service.credentialMintKind(alias.credential)).toBeUndefined();
    expect(service.listDevices()).toHaveLength(1);
    expect(service.listDevices()[0]).not.toHaveProperty('credentialAliases');

    const websocketScopeOwner = {
      verifyCredential: (credential: string) =>
        service.verifyCredential(credential),
      resolveGrantedScope: (credential: string) =>
        service.identifyDevice(credential)?.scope,
      identifyDevice: (credential: string) =>
        service.identifyDevice(credential),
    };
    expect(
      await credentialAuthorizedForScope(
        websocketScopeOwner,
        PAIRING_SCOPE_ORCHESTRATION_READ,
        alias.credential,
      ),
    ).toBe(true);
    expect(
      await credentialAuthorizedForScope(
        websocketScopeOwner,
        PAIRING_SCOPE_ORCHESTRATION_OPERATE,
        alias.credential,
      ),
    ).toBe(false);

    const registry = readFileSync(
      join(homeDir, 'security', 'paired-devices.json'),
      'utf8',
    );
    expect(registry).not.toContain(alias.credential);
    expect(registry).toContain(alias.aliasId);
    const persisted = JSON.parse(registry);
    expect(persisted.devices[0].credentialAliases[0]).toMatchObject({
      id: alias.aliasId,
      credentialHash: expect.any(String),
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      expiresAt: alias.expiresAt,
      revokedAt: null,
    });
    expect(persisted.devices[0].credentialAliases[0].credentialHash).not.toBe(
      alias.credential,
    );
  });

  test('rejects wrong parent, nested aliases, broader parent scope, and unbounded lifetimes', () => {
    const { service } = harness();
    const parent = pair(service).result;
    expect(() =>
      service.issueRelayCredentialAlias(
        parent.credential,
        'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      ),
    ).toThrowError(new DevicePairingError('invalid_request'));
    expect(() =>
      service.issueRelayCredentialAlias('A'.repeat(43), parent.device.id),
    ).toThrowError(new DevicePairingError('invalid_request'));
    const alias = service.issueRelayCredentialAlias(
      parent.credential,
      parent.device.id,
    );
    expect(() =>
      service.issueRelayCredentialAlias(alias.credential, parent.device.id),
    ).toThrowError(new DevicePairingError('invalid_request'));
    expect(() =>
      service.issueRelayCredentialAlias(
        parent.credential,
        parent.device.id,
        MAX_RELAY_ALIAS_TTL_MS + 1,
      ),
    ).toThrowError(new DevicePairingError('invalid_request'));
    for (let index = 1; index < MAX_RELAY_ALIASES_PER_DEVICE; index += 1)
      service.issueRelayCredentialAlias(parent.credential, parent.device.id);
    expect(() =>
      service.issueRelayCredentialAlias(parent.credential, parent.device.id),
    ).toThrowError(new DevicePairingError('invalid_request'));

    const noReadOffer = service.createOffer({
      endpoint: 'https://station.example.test',
      scope: PAIRING_SCOPE_ORCHESTRATION_OPERATE,
    });
    const noReadRequest = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: noReadOffer.offerId,
      proof: noReadOffer.challenge,
      deviceName: 'Operate-only device',
    });
    confirmMatching(service, noReadRequest, OPERATOR_APPROVAL);
    const noRead = service.exchange({
      offerId: noReadOffer.offerId,
      proof: noReadOffer.challenge,
      requestId: noReadRequest.requestId,
    });
    expect(() =>
      service.issueRelayCredentialAlias(noRead.credential, noRead.device.id),
    ).toThrowError(new DevicePairingError('invalid_scope'));
  });

  test('an account-bound Device alias preserves the exact approved issuer and subject', () => {
    const { service } = harness();
    const issuer = 'https://accounts.example.test';
    const subject = 'stable-provider-subject-7';
    const candidate = {
      issuer,
      subject,
      displayName: 'Verified collaborator',
    };
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Bound browser',
      accountCandidate: candidate,
      accountCandidateSessionId: 'provider-session-opaque',
      requireAccountBinding: true,
    });
    confirmMatching(service, request, OPERATOR_APPROVAL, {
      principalId: 'human:deployment:operator',
      kind: 'account',
    });
    const parent = service.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    const alias = service.issueRelayCredentialAlias(
      parent.credential,
      parent.device.id,
    );

    expect(service.identifyDevice(alias.credential)).toMatchObject({
      id: parent.device.id,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      principalBinding: {
        kind: 'account',
        issuer,
        subject,
        displayName: candidate.displayName,
      },
    });
    expect(service.credentialAliasId(alias.credential)).toBe(alias.aliasId);
  });

  test('alias expiry and alias-only revocation preserve the parent, while parent scope/revocation cascades', () => {
    const { service, homeDir, advance } = harness();
    const parent = pair(service).result;
    const expiring = service.issueRelayCredentialAlias(
      parent.credential,
      parent.device.id,
      100,
    );
    const first = service.issueRelayCredentialAlias(
      parent.credential,
      parent.device.id,
    );
    const second = service.issueRelayCredentialAlias(
      parent.credential,
      parent.device.id,
    );

    expect(
      service.revokeRelayCredentialAlias(parent.device.id, first.aliasId),
    ).toBe(true);
    expect(service.verifyCredential(first.credential)).toBe(false);
    expect(service.verifyCredential(second.credential)).toBe(true);
    expect(service.verifyCredential(parent.credential)).toBe(true);
    expect(service.listDevices()).toHaveLength(1);
    expect(
      service.revokeRelayCredentialAlias(parent.device.id, first.aliasId),
    ).toBe(false);

    advance(101);
    expect(service.verifyCredential(expiring.credential)).toBe(false);
    expect(service.verifyCredential(parent.credential)).toBe(true);

    service.setDeviceScope(
      parent.device.id,
      [PAIRING_SCOPE_ORCHESTRATION_OPERATE],
      OPERATOR_APPROVAL,
    );
    expect(service.verifyCredential(second.credential)).toBe(false);
    const narrowed = JSON.parse(
      readFileSync(join(homeDir, 'security', 'paired-devices.json'), 'utf8'),
    ).devices[0].credentialAliases;
    expect(
      narrowed.find((item: { id: string }) => item.id === second.aliasId)
        ?.revokedAt,
    ).toBe(1_101);
    service.revokeDevice(parent.device.id, 'operator-credential');
    expect(service.verifyCredential(parent.credential)).toBe(false);
    const restarted = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
      now: () => 1_101,
    });
    expect(restarted.verifyCredential(expiring.credential)).toBe(false);
    expect(restarted.verifyCredential(first.credential)).toBe(false);
    expect(restarted.verifyCredential(second.credential)).toBe(false);
  });

  test('credential aliases survive restart and v2 registry migration without changing the approved Device', () => {
    const { service, homeDir } = harness();
    const parent = pair(service).result;
    const alias = service.issueRelayCredentialAlias(
      parent.credential,
      parent.device.id,
    );
    const restarted = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
      now: () => 1_000,
    });
    expect(restarted.verifyCredential(alias.credential)).toBe(true);
    expect(restarted.identifyDevice(alias.credential)).toMatchObject({
      id: parent.device.id,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
    });
    expect(restarted.listDevices()).toHaveLength(1);
    const meaningBeforeMigration = restarted.listDevices()[0];

    const registryPath = join(homeDir, 'security', 'paired-devices.json');
    const versionTwo = JSON.parse(readFileSync(registryPath, 'utf8'));
    versionTwo.schemaVersion = 2;
    delete versionTwo.devices[0].credentialAliases;
    writeFileSync(registryPath, `${JSON.stringify(versionTwo)}\n`, {
      mode: 0o600,
    });
    const migrated = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
      now: () => 1_000,
    });
    expect(migrated.listDevices()[0]).toEqual(meaningBeforeMigration);
    expect(migrated.verifyCredential(parent.credential)).toBe(true);
    expect(migrated.identifyDevice(parent.credential)).toMatchObject({
      id: parent.device.id,
      scope: parent.device.scope,
    });
    expect(JSON.parse(readFileSync(registryPath, 'utf8'))).toMatchObject({
      schemaVersion: 3,
    });
  });

  test('corrupt or broadened alias records fail closed on startup', () => {
    const { service, homeDir } = harness();
    const parent = pair(service).result;
    service.issueRelayCredentialAlias(parent.credential, parent.device.id);
    const registryPath = join(homeDir, 'security', 'paired-devices.json');
    const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
    registry.devices[0].credentialAliases[0].scope =
      'orchestration:read terminal:operate';
    writeFileSync(registryPath, `${JSON.stringify(registry)}\n`, {
      mode: 0o600,
    });
    expect(
      () =>
        new DevicePairingService({
          homeDir,
          environmentId: ENVIRONMENT_ID,
          now: () => 1_000,
        }),
    ).toThrow('Invalid paired-device record');
  });

  test('duplicate root or alias credential hashes fail closed on startup', () => {
    const { service, homeDir } = harness();
    pair(service, 'First approved Device');
    pair(service, 'Second approved Device');
    const registryPath = join(homeDir, 'security', 'paired-devices.json');
    const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
    registry.devices[1].credentialHash = registry.devices[0].credentialHash;
    writeFileSync(registryPath, `${JSON.stringify(registry)}\n`, {
      mode: 0o600,
    });
    expect(
      () =>
        new DevicePairingService({
          homeDir,
          environmentId: ENVIRONMENT_ID,
          now: () => 1_000,
        }),
    ).toThrow('Invalid paired-device credential');
  });
});

describe('naming a paired device (#5774)', () => {
  test('the operator renames a device, and the name survives a restart with its access untouched', () => {
    const { service, homeDir } = harness();
    const phone = pair(service, 'Windows · Chrome').result;

    const renamed = service.renameDevice(
      phone.device.id,
      '  Kitchen laptop ',
      OPERATOR_APPROVAL,
    );

    expect(renamed.name).toBe('Kitchen laptop');
    expect(service.listDevices()[0]?.name).toBe('Kitchen laptop');
    // A label only: the credential and what it may do are exactly as before.
    expect(service.verifyCredential(phone.credential)).toBe(true);
    expect(service.identifyDevice(phone.credential)?.scope).toBe(
      phone.device.scope,
    );
    const restarted = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
      now: () => 1_000,
    });
    expect(restarted.listDevices()[0]?.name).toBe('Kitchen laptop');
  });

  test('only the operator, a passkey session or a device granted access:devices may rename', () => {
    const { service } = harness();
    const phone = pair(service, 'Phone').result;
    const other = pair(service, 'Other phone').result;

    for (const approval of [
      FLOOR_APPROVAL,
      // An ordinary paired device holds no device-administration grant.
      { kind: 'device-access', credential: other.credential } as const,
    ]) {
      expect(() =>
        service.renameDevice(phone.device.id, 'Mine now', approval),
      ).toThrow(
        expect.objectContaining({ code: 'approval_requires_operator' }),
      );
    }
    expect(service.listDevices().map((device) => device.name)).toEqual([
      'Phone',
      'Other phone',
    ]);
    expect(
      service.renameDevice(phone.device.id, 'Phone (passkey)', {
        kind: 'operator-passkey',
        passkeyId: 'passkey',
        sessionId: 'session',
      }).name,
    ).toBe('Phone (passkey)');
  });

  test('refuses a name another live device or pending request holds, a revoked or unknown device, and unsafe text', () => {
    const { service } = harness();
    const phone = pair(service, 'Phone').result;
    const tablet = pair(service, 'Tablet').result;
    const pendingOffer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    service.requestPairing({
      requesterPosition: 'off-box',
      offerId: pendingOffer.offerId,
      proof: pendingOffer.challenge,
      deviceName: 'Waiting phone',
    });
    service.revokeDevice(tablet.device.id, 'operator-credential');

    const code = (id: string, name: string) => {
      try {
        service.renameDevice(id, name, OPERATOR_APPROVAL);
        return 'renamed';
      } catch (error) {
        return error instanceof DevicePairingError ? error.code : 'unexpected';
      }
    };

    expect(code(phone.device.id, 'Waiting phone')).toBe('device_name_taken');
    expect(code(phone.device.id, 'Tablet')).toBe('renamed');
    expect(code(tablet.device.id, 'Revived')).toBe('device_revoked');
    expect(code('missing-device-id', 'Ghost')).toBe('device_not_found');
    for (const unsafe of [
      '',
      '   ',
      'x'.repeat(65),
      'Line\nbreak',
      'Phone\u202Egpj.exe',
      'Zero\u200Bwidth',
    ])
      expect(code(phone.device.id, unsafe)).toBe('invalid_request');
    // Renaming a device to the name it already has is not a collision.
    expect(code(phone.device.id, 'Tablet')).toBe('renamed');
  });
});

describe('device names are shown as stored (#5774)', () => {
  test('a home the earlier release wrote lists a Browser and a Station local UI as stored, and the CLI resolves each exact name', async () => {
    const { homeDir } = harness();
    // Written by the real service of that release: two live devices, one named
    // `Browser` and one named by the sign-in link.
    const stored = installRegistryFixture(
      homeDir,
      'registry-7e6e3af1a7-browser-and-generated-name.json',
    );
    vi.mocked(renameSync).mockClear();

    for (let start = 0; start < 2; start += 1) {
      const reopened = reopen(homeDir);
      const listed = reopened.listDevices();
      expect(listed.map((device) => device.name)).toEqual([
        'Browser',
        'Station local UI',
      ]);
      // Every place that prints a device's name prints the stored one.
      expect(
        reopened.listKnownPrincipals().map((principal) => principal.display),
      ).toEqual(['Browser', 'Station local UI']);
      // Starting neither rewrote the file nor even wrote it again.
      expect(readFileSync(registryPathOf(homeDir), 'utf8')).toBe(stored);
      expect(
        vi
          .mocked(renameSync)
          .mock.calls.filter(([, to]) => String(to).endsWith(REGISTRY_FILE)),
      ).toEqual([]);

      const channel = {
        target: 'synthetic Station',
        request: async (path: string) => {
          expect(path).toBe('/api/pairing/devices');
          return { devices: reopened.listDevices() };
        },
      };
      for (const device of listed) {
        const printed: string[] = [];
        await runDeviceScopeCommand(
          channel,
          {
            selector: device.name,
            change: { add: ['orchestration:read'] },
            dryRun: true,
          },
          (line) => printed.push(line),
        );
        // The exact name picks that device and no other.
        expect(printed[0]).toBe(
          `Device "${device.name}" (${device.id.slice(0, 8)}) on synthetic Station`,
        );
      }
    }
  });

  test('a stored name that looks generated is taken and released like any other name', () => {
    const { homeDir } = harness();
    installRegistryFixture(
      homeDir,
      'registry-7e6e3af1a7-browser-and-generated-name.json',
    );
    const reopened = reopen(homeDir);
    const [browser, generated] = reopened.listDevices();

    // Nothing about the spelling is special: it is taken like any other name,
    // and free once its holder is renamed.
    expect(() =>
      reopened.renameDevice(browser!.id, 'Station local UI', OPERATOR_APPROVAL),
    ).toThrow(expect.objectContaining({ code: 'device_name_taken' }));
    expect(
      reopened.renameDevice(generated!.id, 'Kitchen tablet', OPERATOR_APPROVAL)
        .name,
    ).toBe('Kitchen tablet');
    expect(
      reopened.renameDevice(browser!.id, 'Station local UI', OPERATOR_APPROVAL)
        .name,
    ).toBe('Station local UI');
    expect(pair(reopened, 'Station local UI').result.device.name).toBe(
      'Station local UI (2)',
    );
  });

  test('a device that asked for a name with a control or invisible character is refused, like a rename', () => {
    const { service } = harness();
    for (const unsafe of [
      'Phone\u0085',
      'Phone\u00AD',
      'Pho\u200Dne',
      'Pho\u2028ne',
    ]) {
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
      });
      expect(() =>
        service.requestPairing({
          requesterPosition: 'off-box',
          offerId: offer.offerId,
          proof: offer.challenge,
          deviceName: unsafe,
        }),
      ).toThrow(expect.objectContaining({ code: 'invalid_request' }));
    }
  });
});

describe('naming a browser from its user agent (#5774)', () => {
  test('names the system and the browser, and never prints something unreadable or unsafe', async () => {
    expect(
      await deviceNameFromUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      ),
    ).toBe('Windows · Chrome');
    expect(
      await deviceNameFromUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
      ),
    ).toBe('Mac · Safari');
    expect(await deviceNameFromUserAgent(undefined)).toBe('Browser');
    expect(await deviceNameFromUserAgent('curl/8.0')).toBe('Browser');
    // A name the Station assigns is the platform and the browser only: the
    // device model is whatever the caller's header said, so it is never used.
    for (const model of ['Pixel 8', 'Pixel\\u202E 8', 'x'.repeat(200)])
      expect(
        await deviceNameFromUserAgent(
          `Mozilla/5.0 (Linux; Android 14; ${model}) Chrome/125.0.0.0 Mobile Safari/537.36`,
        ),
      ).toBe('Android \u00B7 Chrome');
  });
});

function harness(
  now = 1_000,
  options: {
    maxActiveOffers?: number;
    maxActiveCredentialsPerVerifiedIdentity?: number;
    maxActiveCredentialsWithoutVerifiedIdentity?: number;
  } = {},
) {
  const homeDir = mkdtempSync(join(tmpdir(), 'station-pairing-'));
  homes.push(homeDir);
  mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
  let current = now;
  const service = new DevicePairingService({
    homeDir,
    environmentId: ENVIRONMENT_ID,
    now: () => current,
    offerTtlMs: 1_000,
    maxActiveOffers: options.maxActiveOffers,
    maxActiveCredentialsPerVerifiedIdentity:
      options.maxActiveCredentialsPerVerifiedIdentity,
    maxActiveCredentialsWithoutVerifiedIdentity:
      options.maxActiveCredentialsWithoutVerifiedIdentity,
  });
  return { service, homeDir, advance: (ms: number) => (current += ms) };
}

const REGISTRY_FILE = 'paired-devices.json';
const registryPathOf = (homeDir: string) =>
  join(homeDir, 'security', REGISTRY_FILE);

function reopen(homeDir: string) {
  return new DevicePairingService({
    homeDir,
    environmentId: ENVIRONMENT_ID,
    now: () => 1_000,
  });
}

/**
 * A browser the Station's sign-in link paired (a same-origin record, with no
 * requester), optionally minted by this computer's own link.
 */
function sameOriginBrowser(
  service: DevicePairingService,
  name: string,
  hostIssued = false,
) {
  return service.mintDeviceSession({
    endpoint: 'https://station.example.test',
    deviceName: name,
    clientInstanceId: crypto.randomUUID(),
    ...(hostIssued
      ? { locality: 'home-possession', mintKind: 'ui-bootstrap' }
      : {}),
  }).device;
}

/**
 * Puts a registry file a real earlier service wrote (see the fixtures folder)
 * in a home, as that release left it. Returns the bytes.
 */
function installRegistryFixture(homeDir: string, fixture: string) {
  const text = readFileSync(resolve(__dirname, 'fixtures', fixture), 'utf8');
  writeFileSync(registryPathOf(homeDir), text, { mode: 0o600 });
  return text;
}

/**
 * The registry as a release before browser names left it: the file this
 * service wrote, with the name its sign-in link generated for one record.
 */
function storeNameAsEarlierBuildDid(
  homeDir: string,
  deviceId: string,
  name: string,
) {
  const registry = JSON.parse(readFileSync(registryPathOf(homeDir), 'utf8'));
  registry.devices.find(
    (device: { id: string }) => device.id === deviceId,
  ).name = name;
  writeFileSync(
    registryPathOf(homeDir),
    `${JSON.stringify(registry)}
`,
  );
}

function pair(
  service: DevicePairingService,
  name = 'Casey phone',
  clientInstanceId?: string,
) {
  const offer = service.createOffer({
    endpoint: 'https://station.example.test',
  });
  const request = service.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: name,
    clientInstanceId,
  });
  confirmMatching(service, request, OPERATOR_APPROVAL);
  return {
    offer,
    request,
    result: service.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
      clientInstanceId,
    }),
  };
}

function pairTailnet(
  service: DevicePairingService,
  {
    login,
    name = 'Tailnet device',
    clientInstanceId,
  }: {
    login: string;
    name?: string;
    clientInstanceId?: string;
  },
) {
  const offer = service.createOffer({
    endpoint: 'https://station.example.test',
  });
  const request = service.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: name,
    clientInstanceId,
    source: 'tailnet',
    requester: { provider: 'tailscale-serve', login },
  });
  confirmMatching(service, request, OPERATOR_APPROVAL);
  return {
    offer,
    request,
    exchange: () =>
      service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
        clientInstanceId,
      }),
  };
}

afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});

describe('DevicePairingService', () => {
  test('relay enrollment uses a private proof, account-only approval and an inadmissible reserved Device until activation', () => {
    const { service, homeDir } = harness();
    const enrollmentId = 'E'.repeat(43);
    const candidate = {
      issuer: 'https://identity.example.test',
      subject: 'provider-subject-123',
      displayName: 'Relay account',
    };
    const pending = service.requestRelayEnrollmentAccess({
      enrollmentId,
      endpoint: 'https://station.example.test',
      candidate,
      sessionId: 'provider-session-record-123',
    });
    const publicRequest = service
      .listRequests()
      .find((request) => request.requestId === pending.requestId)!;
    expect(publicRequest).toMatchObject({
      accountCandidate: candidate,
      requireAccountBinding: true,
      scope: PAIRING_SCOPE_ORCHESTRATION_READ,
      status: 'pending',
    });
    expect(publicRequest).not.toHaveProperty('relayEnrollmentId');
    expect(publicRequest).not.toHaveProperty('accountCandidateSessionId');
    expect(service.isRelayEnrollmentRequest(pending.requestId)).toBe(true);
    expect(service.relayEnrollmentForRequest(pending.requestId)).toMatchObject({
      enrollmentId,
      offerId: pending.offerId,
      proof: pending.proof,
      sessionId: 'provider-session-record-123',
      candidate,
    });

    expect(() =>
      confirmMatching(service, pending, OPERATOR_APPROVAL, {
        principalId: 'human:deployment:operator',
        kind: 'account',
      }),
    ).toThrowError(
      new DevicePairingError('relay_enrollment_finalize_required'),
    );
    expect(
      service
        .listRequests()
        .find((request) => request.requestId === pending.requestId)?.status,
    ).toBe('pending');

    service.confirmRelayEnrollmentRequest(
      pending.requestId,
      OPERATOR_APPROVAL,
      'human:deployment:operator',
      {
        enrollmentId,
        sessionId: 'provider-session-record-123',
        issuer: candidate.issuer,
        subject: candidate.subject,
      },
    );
    expect(() =>
      service.exchange({
        offerId: pending.offerId,
        proof: pending.proof,
        requestId: pending.requestId,
      }),
    ).toThrowError(
      new DevicePairingError('relay_enrollment_finalize_required'),
    );

    const deviceId = '11111111-2222-4333-8444-555555555555';
    const exchanged = service.exchangeRelayEnrollment({
      offerId: pending.offerId,
      proof: pending.proof,
      requestId: pending.requestId,
      enrollmentId,
      deviceId,
    });
    expect(exchanged.device.id).toBe(deviceId);
    expect(exchanged.device.scope).toBe(PAIRING_SCOPE_ORCHESTRATION_READ);
    expect(exchanged.device).not.toHaveProperty('relayEnrollmentId');
    expect(exchanged.device).not.toHaveProperty('pendingEnrollmentId');
    expect(service.identifyDevice(exchanged.credential)).toBeNull();
    expect(service.verifyCredential(exchanged.credential)).toBe(false);
    expect(service.listDevices()).toEqual([]);
    expect(service.listKnownPrincipals()).toEqual([]);
    const pendingBinding = exchanged.device.principalBinding;
    if (!pendingBinding || !('kind' in pendingBinding))
      throw new Error('relay exchange did not retain account approval');
    expect(service.resolvePendingRelayDevice(deviceId, enrollmentId)).toEqual({
      deviceId,
      enrollmentId,
      issuer: candidate.issuer,
      subject: candidate.subject,
      approvalId: pendingBinding.approvalId,
      approvedBy: pendingBinding.approvedBy,
      scope: [PAIRING_SCOPE_ORCHESTRATION_READ],
    });
    expect(
      service.resolvePendingRelayDevice(deviceId, 'F'.repeat(43)),
    ).toBeNull();

    const reopened = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    expect(reopened.identifyDevice(exchanged.credential)).toBeNull();
    expect(reopened.verifyCredential(exchanged.credential)).toBe(false);
    expect(reopened.listDevices()).toEqual([]);

    reopened.activateRelayEnrollmentDevice(deviceId, enrollmentId);
    expect(
      reopened.resolvePendingRelayDevice(deviceId, enrollmentId),
    ).toBeNull();
    expect(reopened.identifyDevice(exchanged.credential)).toMatchObject({
      id: deviceId,
      principalBinding: {
        kind: 'account',
        issuer: candidate.issuer,
        subject: candidate.subject,
      },
    });
    expect(reopened.listDevices()).toHaveLength(1);
    expect(reopened.discardRelayEnrollmentDevice(deviceId, enrollmentId)).toBe(
      true,
    );
    expect(reopened.identifyDevice(exchanged.credential)).toBeNull();
    expect(reopened.listDevices()).toEqual([]);
  });

  test('relay enrollment refuses a caller-selected or reused Device ID without consuming its offer', () => {
    const { service } = harness();
    const existing = pair(service, 'Existing device').result;
    const pending = service.requestRelayEnrollmentAccess({
      enrollmentId: 'R'.repeat(43),
      endpoint: 'https://station.example.test',
      candidate: {
        issuer: 'https://identity.example.test',
        subject: 'relay-person',
        displayName: 'Relay person',
      },
      sessionId: 'pending-session-record',
    });
    service.confirmRelayEnrollmentRequest(
      pending.requestId,
      OPERATOR_APPROVAL,
      'human:deployment:operator',
      {
        enrollmentId: 'R'.repeat(43),
        sessionId: 'pending-session-record',
        issuer: 'https://identity.example.test',
        subject: 'relay-person',
      },
    );
    expect(() =>
      service.exchangeRelayEnrollment({
        offerId: pending.offerId,
        proof: pending.proof,
        requestId: pending.requestId,
        enrollmentId: 'R'.repeat(43),
        deviceId: existing.device.id,
      }),
    ).toThrowError(new DevicePairingError('invalid_request'));
    expect(service.identifyDevice(existing.credential)?.id).toBe(
      existing.device.id,
    );
    expect(service.isRelayEnrollmentRequest(pending.requestId)).toBe(true);
  });

  test('approved personal devices share conversation owners without merging device identities', () => {
    const { service } = harness();
    const first = pair(service, 'Phone').result;
    const second = pair(service, 'Desktop').result;
    const phone = humanPrincipal('device', first.device.id, 'Phone').id;
    const desktop = humanPrincipal('device', second.device.id, 'Desktop').id;
    expect(phone).not.toBe(desktop);
    expect(service.canSharePersonalConversation(phone, desktop)).toBe(true);
    expect(service.canSharePersonalConversation(desktop, phone)).toBe(true);
    expect(
      service.canSharePersonalConversation(LOCAL_OPERATOR_PRINCIPAL_ID, phone),
    ).toBe(true);
    expect(
      service.canSharePersonalConversation(
        'human:device:unknown-device',
        phone,
      ),
    ).toBe(false);
    expect(
      service.canSharePersonalConversation(
        phone,
        'human:device:foreign-device',
      ),
    ).toBe(false);
    service.revokeDevice(first.device.id, 'operator-credential');
    expect(service.canSharePersonalConversation(phone, desktop)).toBe(false);
    expect(service.personalConversationOwnerIds(phone)).toBeUndefined();
    // Revoking a device revokes its access, not the operator's historical conversation.
    expect(service.canSharePersonalConversation(desktop, phone)).toBe(true);
    expect(service.personalConversationOwnerIds(desktop)).toContain(phone);
    expect(service.verifyCredential(first.credential)).toBe(false);
  });

  test('delegation credentials do not inherit the personal conversation account', () => {
    const { service } = harness();
    const phone = pair(service).result;
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('delegation'),
      kind: 'delegation',
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Delegate',
    });
    confirmMatching(service, request, OPERATOR_APPROVAL);
    const delegate = service.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    expect(
      service.canSharePersonalConversation(
        humanPrincipal('device', delegate.device.id, 'Delegate').id,
        humanPrincipal('device', phone.device.id, 'Phone').id,
      ),
    ).toBe(false);
  });

  test('records durable usage shape and only a server-derived coarse peer class', () => {
    const { service, advance } = harness();
    const paired = pair(service).result;

    expect(paired.device).toMatchObject({
      activityTracking: 'tracked-since-issued',
      usageCount: 0,
      lastSeenFrom: null,
      lastActiveDay: null,
    });

    expect(service.recordCredentialActivity(paired.credential, 'lan')).toBe(
      true,
    );
    advance(24 * 60 * 60_000);
    expect(service.recordCredentialActivity(paired.credential)).toBe(true);

    expect(service.identifyDevice(paired.credential)).toMatchObject({
      usageCount: 2,
      lastSeenFrom: null,
      lastActiveDay: '1970-01-02',
    });
    expect(
      service.recordCredentialActivity('not-a-credential', 'tailnet'),
    ).toBe(false);
  });

  test('tracks a successful credential use at the established minutely cadence', () => {
    const { service, advance, homeDir } = harness();
    const paired = pair(service).result;
    const registryPath = join(homeDir, 'security', 'paired-devices.json');

    expect(service.verifyCredential(paired.credential)).toBe(true);
    expect(service.listDevices()[0]).toMatchObject({
      issuedAt: 1_000,
      lastUsedAt: 1_000,
    });
    const firstWrite = readFileSync(registryPath, 'utf8');

    advance(59_000);
    expect(service.verifyCredential(paired.credential)).toBe(true);
    expect(readFileSync(registryPath, 'utf8')).toBe(firstWrite);

    advance(1_000);
    expect(service.verifyCredential(paired.credential)).toBe(true);
    expect(service.listDevices()[0].lastUsedAt).toBe(1_000 + 60_000);
  });

  test('surfaces legacy records with no issue or use timestamp as unavailable', () => {
    const { service, homeDir } = harness();
    const paired = pair(service).result;
    const registryPath = join(homeDir, 'security', 'paired-devices.json');
    const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
    delete raw.devices[0].issuedAt;
    // The genuine historical on-disk spelling for never-used was an explicit
    // null, not an absent key — normalization must strip it, never expose it.
    raw.devices[0].lastUsedAt = null;
    writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, { mode: 0o600 });

    const reloaded = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    expect(reloaded.listDevices()[0]).not.toHaveProperty('issuedAt');
    expect(reloaded.listDevices()[0]).not.toHaveProperty('lastUsedAt');
    expect(reloaded.verifyCredential(paired.credential)).toBe(true);
  });

  test('a missing legacy key also reads as never used after reload', () => {
    const { service, homeDir } = harness();
    const paired = pair(service).result;
    const registryPath = join(homeDir, 'security', 'paired-devices.json');
    const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
    delete raw.devices[0].issuedAt;
    delete raw.devices[0].lastUsedAt;
    writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, { mode: 0o600 });

    const reloaded = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    expect(reloaded.listDevices()[0]).not.toHaveProperty('lastUsedAt');
    expect(reloaded.verifyCredential(paired.credential)).toBe(true);
  });

  test('upgrades the concrete v1 registry to explicit unobserved activity state', () => {
    const { service, homeDir } = harness();
    const paired = pair(service).result;
    const registryPath = join(homeDir, 'security', 'paired-devices.json');
    const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
    raw.schemaVersion = 1;
    delete raw.devices[0].activityTracking;
    delete raw.devices[0].lastSeenFrom;
    delete raw.devices[0].usageCount;
    delete raw.devices[0].lastActiveDay;
    delete raw.devices[0].revocation;
    writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, { mode: 0o600 });

    const upgraded = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    expect(upgraded.identifyDevice(paired.credential)).toMatchObject({
      activityTracking: 'unobserved-before-activity-tracking',
      usageCount: null,
      lastSeenFrom: null,
      lastActiveDay: null,
      revocation: { state: 'not-revoked' },
    });
    expect(JSON.parse(readFileSync(registryPath, 'utf8'))).toMatchObject({
      schemaVersion: 3,
    });
  });

  test('rejects v2-only and unknown nested fields instead of projecting corrupted registry state', () => {
    const { service, homeDir } = harness();
    const paired = pair(service).result;
    const registryPath = join(homeDir, 'security', 'paired-devices.json');
    const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
    raw.schemaVersion = 1;
    delete raw.devices[0].activityTracking;
    delete raw.devices[0].lastSeenFrom;
    delete raw.devices[0].usageCount;
    delete raw.devices[0].lastActiveDay;
    raw.devices[0].revocation = { state: 'not-revoked' };
    writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, { mode: 0o600 });
    expect(
      () =>
        new DevicePairingService({ homeDir, environmentId: ENVIRONMENT_ID }),
    ).toThrow(/Invalid paired-device/);

    raw.schemaVersion = 2;
    raw.devices[0].activityTracking = 'tracked-since-issued';
    raw.devices[0].lastSeenFrom = null;
    raw.devices[0].usageCount = 0;
    raw.devices[0].lastActiveDay = null;
    raw.devices[0].requester = {
      provider: 'tailscale-serve',
      login: 'a',
      extra: true,
    };
    raw.devices[0].source = 'tailnet';
    raw.devices[0].revocation = { state: 'not-revoked', extra: true };
    writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, { mode: 0o600 });
    expect(
      () =>
        new DevicePairingService({ homeDir, environmentId: ENVIRONMENT_ID }),
    ).toThrow(/Invalid paired-device/);
    expect(service.verifyCredential(paired.credential)).toBe(true);
  });

  test('rejects contradictory recorded revocation actor and reason combinations', () => {
    const { service, homeDir } = harness();
    const paired = pair(service).result;
    const registryPath = join(homeDir, 'security', 'paired-devices.json');
    const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
    raw.devices[0].revokedAt = 1_000;

    for (const revocation of [
      {
        state: 'recorded',
        actor: 'operator-credential',
        reason: 'same-client-replacement',
      },
      {
        state: 'recorded',
        actor: 'same-client-replacement',
        reason: 'owner-request',
      },
    ]) {
      raw.devices[0].revocation = revocation;
      writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, { mode: 0o600 });
      expect(
        () =>
          new DevicePairingService({ homeDir, environmentId: ENVIRONMENT_ID }),
      ).toThrow(/Invalid paired-device/);
    }
    expect(service.verifyCredential(paired.credential)).toBe(true);
  });

  test('records bounded revocation provenance and refuses to erase a live credential', () => {
    const { service } = harness();
    const paired = pair(service).result;

    expect(() =>
      service.removeRevokedDevice(paired.device.id, 'operator-credential'),
    ).toThrowError(new DevicePairingError('device_active'));
    expect(service.verifyCredential(paired.credential)).toBe(true);

    expect(
      service.revokeDevice(paired.device.id, 'operator-credential'),
    ).toMatchObject({
      revokedAt: 1_000,
      revocation: {
        state: 'recorded',
        actor: 'operator-credential',
        reason: 'owner-request',
      },
    });
    expect(service.verifyCredential(paired.credential)).toBe(false);
    expect(
      service.removeRevokedDevice(paired.device.id, 'operator-credential'),
    ).toMatchObject({
      id: paired.device.id,
    });
    expect(service.listDevices()).toEqual([]);
  });

  test('bounds active credentials per verified requester without blocking replacement or re-pair', () => {
    const { service } = harness(1_000, {
      maxActiveCredentialsPerVerifiedIdentity: 1,
    });
    const requester = 'owner@example.test';
    const clientInstanceId = '11111111-1111-4111-8111-111111111111';
    const original = pairTailnet(service, {
      login: requester,
      name: 'Original',
      clientInstanceId,
    }).exchange();

    // A replacement is one atomic change: the older credential is revoked
    // in the snapshot before the per-identity capacity check runs.
    const replacement = pairTailnet(service, {
      login: requester,
      name: 'Replacement',
      clientInstanceId,
    }).exchange();
    expect(replacement.replacement).toBe('superseded');
    expect(service.verifyCredential(original.credential)).toBe(false);
    expect(service.verifyCredential(replacement.credential)).toBe(true);

    const blocked = pairTailnet(service, {
      login: requester,
      name: 'Overflow',
      clientInstanceId: '22222222-2222-4222-8222-222222222222',
    });
    expect(blocked.exchange).toThrowError(
      new DevicePairingError('identity_credential_quota_reached'),
    );
    expect(
      service.listDevices().filter((device) => device.revokedAt === null),
    ).toHaveLength(1);

    // A deliberate revocation frees the identity's one active credential;
    // retrying the still-confirmed exchange is safe because the failed quota
    // admission did not mutate the registry or consume its offer.
    service.revokeDevice(replacement.device.id, 'operator-credential');
    const repaired = blocked.exchange();
    expect(repaired.device.requester).toEqual({
      provider: 'tailscale-serve',
      login: requester,
    });
    expect(service.verifyCredential(repaired.credential)).toBe(true);
  });

  test('records home-possession locality only when exchange is told to, and omits it from the public device', () => {
    const { service } = harness();
    const ordinary = pair(service, 'Ordinary pairing').result;
    expect(service.credentialLocality(ordinary.credential)).toBeUndefined();
    expect(ordinary.device).not.toHaveProperty('locality');

    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = service.requestPairing({
      requesterPosition: 'unproven',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Home possession',
      source: 'same-origin',
    });
    confirmMatching(service, request, OPERATOR_APPROVAL);
    const minted = service.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
      locality: 'home-possession',
    });
    expect(service.credentialLocality(minted.credential)).toBe(
      'home-possession',
    );
    expect(minted.device).not.toHaveProperty('locality');
  });

  test('records the mint KIND only alongside a possession proof, resolves it privately, and omits it from the public device (station#3677 PR 3)', () => {
    const { service, homeDir } = harness();

    // Ordinary pairing: no locality, no kind.
    const ordinary = pair(service, 'Ordinary pairing').result;
    expect(service.credentialMintKind(ordinary.credential)).toBeUndefined();
    expect(ordinary.device).not.toHaveProperty('mintKind');

    const mint = (
      input: {
        locality?: 'home-possession';
        mintKind?: 'local-grant' | 'ui-bootstrap';
      },
      name: string,
    ) => {
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
      });
      const request = service.requestPairing({
        requesterPosition: 'unproven',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: name,
        source: 'same-origin',
      });
      confirmMatching(service, request, OPERATOR_APPROVAL);
      return service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
        ...input,
      });
    };

    // The two real mint paths resolve their own kinds.
    const localGrant = mint(
      { locality: 'home-possession', mintKind: 'local-grant' },
      'Desktop app',
    );
    expect(service.credentialMintKind(localGrant.credential)).toBe(
      'local-grant',
    );
    expect(localGrant.device).not.toHaveProperty('mintKind');

    const uiBootstrap = mint(
      { locality: 'home-possession', mintKind: 'ui-bootstrap' },
      'Host browser',
    );
    expect(service.credentialMintKind(uiBootstrap.credential)).toBe(
      'ui-bootstrap',
    );

    // A kind WITHOUT the possession proof is never recorded — it would be a
    // mint-path label with no derivation behind it. The resolver ALSO checks
    // locality, so the write-side guard is invisible through the public API
    // (fault-injection round: removing it alone changed nothing observable);
    // assert on the PERSISTED record so each layer is pinned independently —
    // the stored registry must never carry the underived label a future raw
    // reader would otherwise trust.
    const kindOnly = mint({ mintKind: 'local-grant' }, 'No possession');
    expect(service.credentialMintKind(kindOnly.credential)).toBeUndefined();
    const persisted = JSON.parse(
      readFileSync(join(homeDir, 'security', 'paired-devices.json'), 'utf8'),
    ) as { devices: Array<{ name: string; mintKind?: string }> };
    expect(
      persisted.devices.find((device) => device.name === 'No possession')
        ?.mintKind,
    ).toBeUndefined();
    expect(
      persisted.devices.find((device) => device.name === 'Desktop app')
        ?.mintKind,
    ).toBe('local-grant');

    // A pre-#3677 record: possession with no recorded kind reads undefined,
    // which the native broker treats as "not local-grant" (fail closed).
    const preExisting = mint({ locality: 'home-possession' }, 'Pre-#3677');
    expect(service.credentialMintKind(preExisting.credential)).toBeUndefined();
    expect(service.credentialLocality(preExisting.credential)).toBe(
      'home-possession',
    );

    // The registry must still LOAD with the new field present (review
    // round 1, HIGH): the strict key check rejects any unknown key, so a
    // persisted field the reader does not know makes the whole registry
    // unreadable at the next boot — every paired device lost.
    const reloaded = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    expect(reloaded.credentialMintKind(localGrant.credential)).toBe(
      'local-grant',
    );
    expect(reloaded.credentialMintKind(uiBootstrap.credential)).toBe(
      'ui-bootstrap',
    );
    expect(reloaded.verifyCredential(localGrant.credential)).toBe(true);
  });

  test('refuses a hand-written mint kind that no possession proof backs, and an unknown kind (station#3677 PR 3)', () => {
    const { service, homeDir } = harness();
    const paired = pair(service).result;
    const registryPath = join(homeDir, 'security', 'paired-devices.json');

    for (const injected of [
      // A kind with no locality: the underived label a raw editor could add.
      { mintKind: 'local-grant' },
      // A locality-backed but unknown kind.
      { locality: 'home-possession', mintKind: 'operator-said-so' },
    ]) {
      const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
      Object.assign(raw.devices[0], injected);
      writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, { mode: 0o600 });
      expect(
        () =>
          new DevicePairingService({
            homeDir,
            environmentId: ENVIRONMENT_ID,
          }),
      ).toThrowError('Invalid paired-device record');
    }
    expect(service.verifyCredential(paired.credential)).toBe(true);
  });

  test('station#3816: an operator can NARROW a paired device without unpairing it', () => {
    const { service, homeDir } = harness();
    const paired = pair(service, 'Phone').result;
    // Whatever it paired with, the operator can set it to read-only — the
    // point of the change: narrowing used to mean unpairing and starting
    // over, which pushes people to over-grant at pairing time.
    const narrowed = service.setDeviceScope(
      paired.device.id,
      ['orchestration:read'],
      OPERATOR_APPROVAL,
    );
    expect(narrowed.scope).toBe('orchestration:read');
    // The device keeps its identity and its credential keeps working.
    expect(narrowed.id).toBe(paired.device.id);
    expect(service.verifyCredential(paired.credential)).toBe(true);

    // Persisted before it is exposed: a restart must not restore what the
    // operator just took away.
    const reloaded = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    expect(
      reloaded.listDevices().find((d) => d.id === paired.device.id)?.scope,
    ).toBe('orchestration:read');
  });

  test('station#3816: operator promotion is the mechanism consent:decide always declared and never had', () => {
    const { service } = harness();
    const paired = pair(service, 'Phone').result;
    const promoted = service.setDeviceScope(
      paired.device.id,
      ['orchestration:read', 'orchestration:operate', 'consent:decide'],
      OPERATOR_APPROVAL,
    );
    // Serialised in vocabulary order, not the caller's spelling.
    expect(promoted.scope).toBe(
      'orchestration:read orchestration:operate consent:decide',
    );
  });

  test('home control cannot be granted at pairing time and requires operator promotion', () => {
    const { service } = harness();
    expect(() =>
      service.createOffer({
        endpoint: 'https://station.example.test',
        scope: PAIRING_SCOPE_HOME_CONTROL,
      }),
    ).toThrowError(new DevicePairingError('invalid_request'));
    const paired = pair(service, 'Home').result;
    const promoted = service.setDeviceScope(
      paired.device.id,
      ['orchestration:read', PAIRING_SCOPE_HOME_CONTROL],
      OPERATOR_APPROVAL,
    );
    expect(promoted.scope).toBe('orchestration:read home:control');
    expect(promoted).not.toHaveProperty('homeControlGrantRevision');
    expect(service.homeControlGrantRevision(paired.device.id)).toBe(1);
    service.setDeviceScope(
      paired.device.id,
      ['orchestration:read'],
      OPERATOR_APPROVAL,
    );
    expect(service.homeControlGrantRevision(paired.device.id)).toBeUndefined();
    service.setDeviceScope(
      paired.device.id,
      ['orchestration:read', PAIRING_SCOPE_HOME_CONTROL],
      OPERATOR_APPROVAL,
    );
    expect(service.homeControlGrantRevision(paired.device.id)).toBe(3);
  });

  test('station#3816: a token with no legitimate promotion path is refused', () => {
    const { service } = harness();
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
      scope: 'orchestration:read orchestration:operate',
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Phone',
    });
    confirmMatching(service, request, OPERATOR_APPROVAL);
    const paired = service.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    expect(paired.device.scope).not.toContain('access:manage');
    // access:manage is inherited by migrated, scope-omitting and
    // continuity-flow credentials — a permanently ambiguous population the
    // contracts say must not grow. There is deliberately no promotion path
    // to it, so offering one here would widen exactly that set.
    expect(() =>
      service.setDeviceScope(
        paired.device.id,
        ['orchestration:read', 'access:manage'],
        OPERATOR_APPROVAL,
      ),
    ).toThrowError(new DevicePairingError('scope_not_grantable'));
    // Unchanged: a refused change changes nothing.
    expect(
      service.listDevices().find((d) => d.id === paired.device.id)?.scope,
    ).toBe(paired.device.scope);
  });

  test('a device that already holds access:manage keeps it through an edit of its base level, and the token is never added to another', () => {
    const { service } = harness();
    // The default grant a launcher-minted or migrated browser carries.
    const holder = pair(service, 'Browser').result;
    expect(holder.device.scope).toContain('access:manage');

    const narrowed = service.setDeviceScope(
      holder.device.id,
      ['orchestration:read', 'access:manage'],
      OPERATOR_APPROVAL,
      holder.device.scope,
    );

    expect(narrowed.scope).toBe('orchestration:read access:manage');
    // Dropping it stays possible: the operator may remove, never add.
    expect(
      service.setDeviceScope(
        holder.device.id,
        ['orchestration:read'],
        OPERATOR_APPROVAL,
      ).scope,
    ).toBe('orchestration:read');
    expect(() =>
      service.setDeviceScope(
        holder.device.id,
        ['orchestration:read', 'access:manage'],
        OPERATOR_APPROVAL,
      ),
    ).toThrowError(new DevicePairingError('scope_not_grantable'));
  });

  test('station#3816: an unknown token, an empty scope, a revoked device, and a non-operator are all refused', () => {
    const { service } = harness();
    const paired = pair(service, 'Phone').result;

    expect(() =>
      service.setDeviceScope(
        paired.device.id,
        ['orchestration:invent' as never],
        OPERATOR_APPROVAL,
      ),
    ).toThrowError(new DevicePairingError('invalid_scope'));
    expect(() =>
      service.setDeviceScope(paired.device.id, [], OPERATOR_APPROVAL),
    ).toThrowError(new DevicePairingError('invalid_scope'));
    // Only an operator-shaped approval reaches this at all.
    expect(() =>
      service.setDeviceScope(paired.device.id, ['orchestration:read'], {
        kind: 'pairing-code',
      } as never),
    ).toThrowError(new DevicePairingError('approval_requires_operator'));

    service.revokeDevice(paired.device.id, 'operator-credential');
    expect(() =>
      service.setDeviceScope(
        paired.device.id,
        ['orchestration:read'],
        OPERATOR_APPROVAL,
      ),
    ).toThrowError(new DevicePairingError('device_revoked'));
  });

  test('never lets a shared client instance revoke another verified identity', () => {
    const { service } = harness();
    const clientInstanceId = '11111111-1111-4111-8111-111111111111';
    const owner = pairTailnet(service, {
      login: 'owner@example.test',
      clientInstanceId,
    }).exchange();
    const other = pairTailnet(service, {
      login: 'other@example.test',
      clientInstanceId,
    }).exchange();

    expect(other.replacement).toBe('none');
    expect(service.verifyCredential(owner.credential)).toBe(true);
    expect(service.verifyCredential(other.credential)).toBe(true);
  });

  test('account replacement distinguishes issuers even when subject and WhoIs match', () => {
    const { service } = harness();
    const clientInstanceId = '11111111-1111-4111-8111-111111111111';
    const exchangeAccount = (issuer: string) => {
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
      });
      const request = service.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Account browser',
        clientInstanceId,
        source: 'tailnet',
        requester: {
          provider: 'tailscale-serve',
          login: 'shared@example.test',
        },
        accountCandidate: {
          issuer,
          subject: 'same-subject',
          displayName: 'Person',
        },
        accountCandidateSessionId: 'verified-session',
        requireAccountBinding: true,
      });
      confirmMatching(service, request, OPERATOR_APPROVAL, {
        kind: 'account',
        principalId: 'human:deployment:operator',
      });
      return service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
        clientInstanceId,
      });
    };
    const first = exchangeAccount('https://first.example.test');
    const other = exchangeAccount('https://second.example.test');
    expect(other.replacement).toBe('none');
    expect(service.verifyCredential(first.credential)).toBe(true);
    const replacement = exchangeAccount('https://first.example.test');
    expect(replacement.replacement).toBe('superseded');
    expect(service.verifyCredential(first.credential)).toBe(false);
    expect(service.verifyCredential(other.credential)).toBe(true);
    expect(service.verifyCredential(replacement.credential)).toBe(true);
  });

  test('never lets one identityless source replace another by client instance', () => {
    const { service } = harness();
    const clientInstanceId = '11111111-1111-4111-8111-111111111111';
    const first = pair(service, 'Pairing code', clientInstanceId).result;
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Same app from same origin',
      clientInstanceId,
      source: 'same-origin',
    });
    confirmMatching(service, request, OPERATOR_APPROVAL);
    const second = service.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
      clientInstanceId,
    });

    expect(second.replacement).toBe('none');
    expect(service.verifyCredential(first.credential)).toBe(true);
    expect(service.verifyCredential(second.credential)).toBe(true);
  });

  test('does not merge distinct server-verified requester identities into one quota', () => {
    const { service } = harness(1_000, {
      maxActiveCredentialsPerVerifiedIdentity: 1,
    });

    expect(
      pairTailnet(service, { login: 'first@example.test' }).exchange(),
    ).toMatchObject({ device: { revokedAt: null } });
    expect(
      pairTailnet(service, { login: 'second@example.test' }).exchange(),
    ).toMatchObject({ device: { revokedAt: null } });
  });

  test('bounds identityless issuance globally without treating a client instance as an identity', () => {
    const { service } = harness(1_000, {
      maxActiveCredentialsWithoutVerifiedIdentity: 1,
    });
    const first = pair(
      service,
      'First browser',
      '11111111-1111-4111-8111-111111111111',
    ).result;
    const blockedOffer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const blockedRequest = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: blockedOffer.offerId,
      proof: blockedOffer.challenge,
      deviceName: 'Rotated client instance',
      clientInstanceId: '22222222-2222-4222-8222-222222222222',
    });
    confirmMatching(service, blockedRequest, OPERATOR_APPROVAL);

    expect(() =>
      service.exchange({
        offerId: blockedOffer.offerId,
        proof: blockedOffer.challenge,
        requestId: blockedRequest.requestId,
        clientInstanceId: '22222222-2222-4222-8222-222222222222',
      }),
    ).toThrowError(
      new DevicePairingError('unattributed_credential_quota_reached'),
    );
    expect(() =>
      service.exchange({
        offerId: blockedOffer.offerId,
        proof: blockedOffer.challenge,
        requestId: blockedRequest.requestId,
        clientInstanceId: '22222222-2222-4222-8222-222222222222',
      }),
    ).toThrow(
      'This Station has already granted as many devices as it allows. Remove one in Manage Station › Devices with access, then try again.',
    );
    expect(service.verifyCredential(first.credential)).toBe(true);

    service.revokeDevice(first.device.id, 'operator-credential');
    expect(() =>
      service.exchange({
        offerId: blockedOffer.offerId,
        proof: blockedOffer.challenge,
        requestId: blockedRequest.requestId,
        clientInstanceId: '22222222-2222-4222-8222-222222222222',
      }),
    ).not.toThrow();
  });

  test('accepts cleartext http for loopback, LAN, and tailnet endpoints but not public hosts', () => {
    const { service } = harness();
    for (const endpoint of [
      'http://localhost:3141',
      'http://127.0.0.1:3141',
      'http://192.168.1.20:3141',
      'http://10.0.0.5:3141',
      'http://172.16.4.2:3141',
      'http://100.77.142.114:3151', // tailnet CGNAT
      'http://tauri.localhost',
    ]) {
      expect(() => service.createOffer({ endpoint })).not.toThrow();
    }
    // A public host over cleartext is still rejected.
    expect(() =>
      service.createOffer({ endpoint: 'http://station.example.test' }),
    ).toThrowError(new DevicePairingError('invalid_request'));
    // Public https remains valid.
    expect(() =>
      service.createOffer({ endpoint: 'https://station.example.test' }),
    ).not.toThrow();
  });

  test('requires verified requester provenance for every tailnet request', () => {
    const { service } = harness();
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const base = {
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Tailnet browser',
    };

    expect(() =>
      service.requestPairing({ ...base, source: 'tailnet' } as never),
    ).toThrowError(new DevicePairingError('invalid_request'));
    expect(() =>
      service.requestPairing({
        requesterPosition: 'off-box',
        ...base,
        source: 'same-origin',
        requester: {
          provider: 'tailscale-serve',
          login: 'casey@example.test',
        },
      } as never),
    ).toThrowError(new DevicePairingError('invalid_request'));

    expect(
      service.requestPairing({
        requesterPosition: 'off-box',
        ...base,
        source: 'tailnet',
        requester: {
          provider: 'tailscale-serve',
          login: 'casey@example.test',
        },
      }),
    ).toMatchObject({
      source: 'tailnet',
      requester: { login: 'casey@example.test' },
    });
  });

  test('exchanges a host-confirmed offer once and persists only a credential hash', () => {
    const { service, homeDir } = harness();
    const { offer, request, result } = pair(service);

    expect(result.environmentId).toBe(ENVIRONMENT_ID);
    expect(service.verifyCredential(result.credential)).toBe(true);
    expect(service.listDevices()).toEqual([
      expect.objectContaining({ name: 'Casey phone', revokedAt: null }),
    ]);
    // A replayed exchange is definitive — the offer was consumed, and no
    // amount of retrying revives it (#2228: the joiner's completion loop
    // settles offer_unavailable instead of polling it as "waiting for
    // approval" forever).
    expect(() =>
      service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      }),
    ).toThrowError(new DevicePairingError('offer_unavailable'));

    const persisted = readFileSync(
      join(homeDir, 'security', 'paired-devices.json'),
      'utf8',
    );
    expect(persisted).not.toContain(result.credential);
    expect(persisted).not.toContain(offer.challenge);
    expect(persisted).not.toContain(offer.manualCode);
    if (process.platform !== 'win32') {
      expect(
        statSync(join(homeDir, 'security', 'paired-devices.json')).mode & 0o777,
      ).toBe(0o600);
    }
  });

  test('confirmation and expiry mint no credential before a successful exchange', () => {
    const { service, advance } = harness();
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Pending phone',
    });

    confirmMatching(service, request, OPERATOR_APPROVAL);
    expect(service.listDevices()).toEqual([]);

    advance(1_001);
    expect(() =>
      service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
        clientInstanceId: '11111111-1111-4111-8111-111111111111',
      }),
    ).toThrowError(new DevicePairingError('offer_expired'));
    expect(service.listDevices()).toEqual([]);
  });

  test('atomically supersedes only older active grants from the same client instance', () => {
    const { service } = harness();
    const clientInstanceId = '11111111-1111-4111-8111-111111111111';
    const original = pair(
      service,
      'Original display name',
      clientInstanceId,
    ).result;
    const replacement = pair(
      service,
      'Renamed display name',
      clientInstanceId,
    ).result;

    expect(replacement.replacement).toBe('superseded');
    expect(service.verifyCredential(original.credential)).toBe(false);
    expect(service.verifyCredential(replacement.credential)).toBe(true);
    expect(service.listDevices()).toEqual([
      expect.objectContaining({
        id: original.device.id,
        name: 'Original display name',
        revokedAt: 1_000,
        revocation: {
          state: 'recorded',
          actor: 'same-client-replacement',
          reason: 'same-client-replacement',
        },
      }),
      expect.objectContaining({
        id: replacement.device.id,
        name: 'Renamed display name',
        revokedAt: null,
      }),
    ]);
    for (const device of service.listDevices()) {
      expect(device).not.toHaveProperty('clientInstanceId');
    }
  });

  test('reuses the unsuffixed display name only for the same client instance', () => {
    const { service } = harness();
    const clientInstanceId = '11111111-1111-4111-8111-111111111111';
    const first = pair(service, 'Same display name', clientInstanceId).result;
    const replacement = pair(
      service,
      'Same display name',
      clientInstanceId,
    ).result;

    expect(first.device.name).toBe('Same display name');
    expect(replacement.device.name).toBe('Same display name');
    expect(replacement.replacement).toBe('superseded');
    expect(service.verifyCredential(first.credential)).toBe(false);
  });

  test('account-bound re-pair names distinguish the pending and issued person', () => {
    const { service } = harness();
    const clientInstanceId = '11111111-1111-4111-8111-111111111111';
    const requestFor = (subject?: string) => {
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
      });
      const request = service.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Shared browser',
        clientInstanceId,
        source: 'tailnet',
        requester: {
          provider: 'tailscale-serve',
          login: 'shared@example.test',
        },
        ...(subject
          ? {
              accountCandidate: {
                issuer: 'https://accounts.example.test',
                subject,
                displayName: subject,
              },
              accountCandidateSessionId: 'verified-session',
              requireAccountBinding: true as const,
            }
          : {}),
      });
      return { offer, request };
    };
    const original = requestFor('alice');
    confirmMatching(service, original.request, OPERATOR_APPROVAL, {
      kind: 'account',
      principalId: 'human:deployment:operator',
    });
    service.exchange({
      offerId: original.offer.offerId,
      proof: original.offer.challenge,
      requestId: original.request.requestId,
      clientInstanceId,
    });

    const alice = requestFor('alice');
    expect(alice.request.deviceName).toBe('Shared browser');
    confirmMatching(service, alice.request, OPERATOR_APPROVAL, {
      kind: 'account',
      principalId: 'human:deployment:operator',
    });
    const bob = requestFor('bob');
    expect(bob.request.deviceName).toBe('Shared browser (2)');
    const bobRetry = requestFor('bob');
    expect(bobRetry.request.deviceName).toBe('Shared browser (2)');
    const unbound = requestFor();
    expect(unbound.request.deviceName).toBe('Shared browser (3)');
  });

  test.each(['personal', 'verified-ingress'] as const)(
    'optional account candidate reserves a distinct name when approved as %s',
    (mode) => {
      const { service } = harness();
      const clientInstanceId = '11111111-1111-4111-8111-111111111111';
      const request = (required: boolean) => {
        const offer = service.createOffer({
          endpoint: 'https://station.example.test',
        });
        const pending = service.requestPairing({
          offerId: offer.offerId,
          proof: offer.challenge,
          deviceName: 'Shared browser',
          clientInstanceId,
          requesterPosition: 'off-box',
          source: 'tailnet',
          requester: {
            provider: 'tailscale-serve',
            login: 'shared@example.test',
          },
          accountCandidate: {
            issuer: 'https://accounts.example.test',
            subject: 'alice',
            displayName: 'Alice',
          },
          accountCandidateSessionId: 'verified-alice',
          ...(required ? { requireAccountBinding: true as const } : {}),
        });
        return { offer, pending };
      };
      const first = request(true);
      confirmMatching(service, first.pending, OPERATOR_APPROVAL, {
        kind: 'account',
        principalId: 'human:deployment:operator',
      });
      const alice = service.exchange({
        offerId: first.offer.offerId,
        proof: first.offer.challenge,
        requestId: first.pending.requestId,
        clientInstanceId,
      });
      const second = request(false);
      expect(second.pending.deviceName).toBe('Shared browser (2)');
      confirmMatching(
        service,
        second.pending,
        OPERATOR_APPROVAL,
        mode === 'personal'
          ? undefined
          : {
              kind: 'verified-ingress',
              principalId: 'human:tailscale-serve:shared@example.test',
            },
      );
      const issued = service.exchange({
        offerId: second.offer.offerId,
        proof: second.offer.challenge,
        requestId: second.pending.requestId,
        clientInstanceId,
      });
      expect(service.verifyCredential(alice.credential)).toBe(true);
      expect(service.verifyCredential(issued.credential)).toBe(true);
      expect(issued.device.name).not.toBe(alice.device.name);
    },
  );

  test('an optional candidate does not reserve an account-bound pending name', () => {
    const { service } = harness();
    const clientInstanceId = '11111111-1111-4111-8111-111111111111';
    const request = (required: boolean) => {
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
      });
      return service.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Pending browser',
        clientInstanceId,
        requesterPosition: 'off-box',
        source: 'tailnet',
        requester: {
          provider: 'tailscale-serve',
          login: 'shared@example.test',
        },
        accountCandidate: {
          issuer: 'https://accounts.example.test',
          subject: 'alice',
          displayName: 'Alice',
        },
        accountCandidateSessionId: 'verified-alice',
        ...(required ? { requireAccountBinding: true as const } : {}),
      });
    };
    expect(request(false).deviceName).toBe('Pending browser');
    expect(request(true).deviceName).toBe('Pending browser (2)');
    expect(request(false).deviceName).toBe('Pending browser');
  });

  test('exchange rechecks the name when pending requests receive different approval bindings', () => {
    const { service } = harness();
    const clientInstanceId = '11111111-1111-4111-8111-111111111111';
    const request = () => {
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
      });
      const pending = service.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Shared browser',
        clientInstanceId,
        requesterPosition: 'off-box',
        source: 'pairing-code',
        accountCandidate: {
          issuer: 'https://accounts.example.test',
          subject: 'alice',
          displayName: 'Alice',
        },
        accountCandidateSessionId: 'verified-alice',
      });
      return { offer, pending };
    };
    const personal = request();
    const account = request();
    expect(personal.pending.deviceName).toBe('Shared browser');
    expect(account.pending.deviceName).toBe('Shared browser');
    confirmMatching(service, personal.pending, OPERATOR_APPROVAL);
    confirmMatching(service, account.pending, OPERATOR_APPROVAL, {
      kind: 'account',
      principalId: 'human:deployment:operator',
    });
    const first = service.exchange({
      offerId: personal.offer.offerId,
      proof: personal.offer.challenge,
      requestId: personal.pending.requestId,
      clientInstanceId,
    });
    const second = service.exchange({
      offerId: account.offer.offerId,
      proof: account.offer.challenge,
      requestId: account.pending.requestId,
      clientInstanceId,
    });
    expect(service.verifyCredential(first.credential)).toBe(true);
    expect(service.verifyCredential(second.credential)).toBe(true);
    expect([first.device.name, second.device.name].sort()).toEqual([
      'Shared browser',
      'Shared browser (2)',
    ]);
  });

  test('rejects an exchange whose client identity differs from the approved request', () => {
    const { service } = harness();
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Casey phone',
      clientInstanceId: '11111111-1111-4111-8111-111111111111',
    });
    confirmMatching(service, request, OPERATOR_APPROVAL);

    expect(() =>
      service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
        clientInstanceId: '22222222-2222-4222-8222-222222222222',
      }),
    ).toThrowError(new DevicePairingError('invalid_request'));
    expect(service.listDevices()).toEqual([]);
  });

  test('does not add a client identity only after an identity-less request was approved', () => {
    const { service } = harness();
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Legacy phone',
    });
    confirmMatching(service, request, OPERATOR_APPROVAL);

    expect(() =>
      service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
        clientInstanceId: '11111111-1111-4111-8111-111111111111',
      }),
    ).toThrowError(new DevicePairingError('invalid_request'));
    expect(service.listDevices()).toEqual([]);
  });

  test('does not infer a client instance from display name or supersede another device', () => {
    const { service } = harness();
    const first = pair(
      service,
      'Same display name',
      '11111111-1111-4111-8111-111111111111',
    ).result;
    const second = pair(
      service,
      'Same display name',
      '22222222-2222-4222-8222-222222222222',
    ).result;

    expect(first.replacement).toBe('none');
    expect(second.replacement).toBe('none');
    expect(service.verifyCredential(first.credential)).toBe(true);
    expect(service.verifyCredential(second.credential)).toBe(true);
    expect(service.listDevices()).toEqual([
      expect.objectContaining({ name: 'Same display name', revokedAt: null }),
      expect.objectContaining({
        name: 'Same display name (2)',
        revokedAt: null,
      }),
    ]);
  });

  test('transient Windows rename locks preserve exactly one durable activity increment', () => {
    const { service, homeDir } = harness();
    const paired = pair(service).result;
    vi.mocked(renameSync)
      .mockClear()
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
      });
    expect(service.recordCredentialActivity(paired.credential, 'lan')).toBe(
      true,
    );
    expect(renameSync).toHaveBeenCalledTimes(2);
    const restarted = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    expect(restarted.identifyDevice(paired.credential)?.usageCount).toBe(1);
  });

  test('persistent Windows rename locks remain failures without advancing memory or disk', () => {
    const { service, homeDir } = harness();
    const paired = pair(service).result;
    vi.mocked(renameSync)
      .mockClear()
      .mockImplementation(() => {
        throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
      });
    expect(() =>
      service.recordCredentialActivity(paired.credential, 'lan'),
    ).toThrow('sharing violation');
    expect(renameSync).toHaveBeenCalledTimes(5);
    vi.mocked(renameSync).mockImplementation(actualRename);
    expect(service.identifyDevice(paired.credential)?.usageCount).toBe(0);
    const restarted = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    expect(restarted.identifyDevice(paired.credential)?.usageCount).toBe(0);
  });

  test('recorded activity survives restart', () => {
    const { service, homeDir } = harness();
    const paired = pair(service).result;
    expect(service.recordCredentialActivity(paired.credential, 'lan')).toBe(
      true,
    );
    const restarted = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    expect(restarted.identifyDevice(paired.credential)).toMatchObject({
      usageCount: 1,
      lastSeenFrom: 'lan',
    });
  });

  test('suffixes a device name that collides with an existing active paired device', () => {
    const { service } = harness();
    pair(service, 'Mac · Chrome');

    const { request, result } = pair(service, 'Mac · Chrome');
    expect(request.deviceName).toBe('Mac · Chrome (2)');
    expect(result.device.name).toBe('Mac · Chrome (2)');

    const { request: third } = pair(service, 'Mac · Chrome');
    expect(third.deviceName).toBe('Mac · Chrome (3)');

    expect(service.listDevices().map((device) => device.name)).toEqual([
      'Mac · Chrome',
      'Mac · Chrome (2)',
      'Mac · Chrome (3)',
    ]);
  });

  test('does not suffix a name that only collides with a revoked device', () => {
    const { service } = harness();
    const first = pair(service, 'Mac · Chrome');
    service.revokeDevice(first.result.device.id, 'operator-credential');

    const { request } = pair(service, 'Mac · Chrome');
    expect(request.deviceName).toBe('Mac · Chrome');
  });

  test('truncates a long colliding device name so its suffix stays within the length limit', () => {
    const { service } = harness();
    const longName = 'X'.repeat(64);
    pair(service, longName);

    const { request } = pair(service, longName);
    expect(request.deviceName).toBe(`${'X'.repeat(60)} (2)`);
    expect(request.deviceName.length).toBe(64);
  });

  test('suffixes a device name that collides with another still-pending request', () => {
    const { service } = harness();
    const offerA = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const requestA = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offerA.offerId,
      proof: offerA.challenge,
      deviceName: 'Mac · Chrome',
    });
    expect(requestA.deviceName).toBe('Mac · Chrome');

    const offerB = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const requestB = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offerB.offerId,
      proof: offerB.challenge,
      deviceName: 'Mac · Chrome',
    });
    expect(requestB.deviceName).toBe('Mac · Chrome (2)');

    const offerC = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const requestC = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offerC.offerId,
      proof: offerC.challenge,
      deviceName: 'Mac · Chrome',
    });
    expect(requestC.deviceName).toBe('Mac · Chrome (3)');
  });

  test('suffixes a device name that collides with a confirmed-but-not-yet-exchanged request', () => {
    const { service } = harness();
    const offerA = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const requestA = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offerA.offerId,
      proof: offerA.challenge,
      deviceName: 'Mac · Chrome',
    });
    confirmMatching(service, requestA, OPERATOR_APPROVAL);

    const offerB = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const requestB = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offerB.offerId,
      proof: offerB.challenge,
      deviceName: 'Mac · Chrome',
    });
    expect(requestB.deviceName).toBe('Mac · Chrome (2)');
  });

  test('does not reserve a name from an expired pending request', () => {
    const { service, advance } = harness();
    const offerA = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offerA.offerId,
      proof: offerA.challenge,
      deviceName: 'Mac · Chrome',
    });

    advance(2_000); // harness offerTtlMs is 1_000

    const offerB = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const requestB = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offerB.offerId,
      proof: offerB.challenge,
      deviceName: 'Mac · Chrome',
    });
    expect(requestB.deviceName).toBe('Mac · Chrome');
  });

  test('does not reserve a name from a denied (cancelled) request', () => {
    const { service } = harness();
    const offerA = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const requestA = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offerA.offerId,
      proof: offerA.challenge,
      deviceName: 'Mac · Chrome',
    });
    service.denyRequest(requestA.requestId);

    const offerB = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const requestB = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offerB.offerId,
      proof: offerB.challenge,
      deviceName: 'Mac · Chrome',
    });
    expect(requestB.deviceName).toBe('Mac · Chrome');
  });

  test('truncates a colliding emoji-heavy name without splitting a surrogate pair, even at a double-digit suffix', () => {
    const { service } = harness();
    const emojiName = '😀'.repeat(32);
    expect(emojiName.length).toBe(64);

    for (let index = 0; index < 9; index += 1) {
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
      });
      service.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: emojiName,
      });
    }

    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: emojiName,
    });

    expect(request.deviceName.endsWith(' (10)')).toBe(true);
    expect(request.deviceName.length).toBeLessThanOrEqual(64);
    // Lone surrogates would round-trip as U+FFFD through UTF-8 persistence.
    expect(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
        request.deviceName,
      ),
    ).toBe(false);
  });

  test('rejects expired, cancelled, altered, and unconfirmed offers', () => {
    const { service, advance } = harness();
    const expired = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    advance(1_001);
    expect(() =>
      service.requestPairing({
        requesterPosition: 'off-box',
        offerId: expired.offerId,
        proof: expired.challenge,
        deviceName: 'Phone',
      }),
    ).toThrowError(new DevicePairingError('offer_expired'));

    const cancelled = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    service.cancelOffer(cancelled.offerId);
    expect(() =>
      service.requestPairing({
        requesterPosition: 'off-box',
        offerId: cancelled.offerId,
        proof: cancelled.challenge,
        deviceName: 'Phone',
      }),
    ).toThrowError(new DevicePairingError('offer_unavailable'));

    const altered = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    expect(() =>
      service.requestPairing({
        requesterPosition: 'off-box',
        offerId: altered.offerId,
        proof: `${altered.challenge}x`,
        deviceName: 'Phone',
      }),
    ).toThrowError(new DevicePairingError('invalid_request'));

    const requested = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: altered.offerId,
      proof: altered.manualCode.toLowerCase(),
      deviceName: 'Phone',
    });
    expect(() =>
      service.exchange({
        offerId: altered.offerId,
        proof: altered.challenge,
        requestId: requested.requestId,
      }),
    ).toThrowError(new DevicePairingError('request_not_confirmed'));
  });

  test('bounds active offers and prunes expired offers before allocating', () => {
    const { service, advance } = harness(1_000, { maxActiveOffers: 2 });
    const requestAccess = (deviceName: string) =>
      service.requestAccess({
        requesterPosition: 'off-box',
        endpoint: 'https://station.example.test',
        deviceName,
      });

    requestAccess('First browser');
    requestAccess('Second browser');
    expect(() => requestAccess('Third browser')).toThrowError(
      new DevicePairingError('offer_capacity_reached'),
    );

    advance(1_001);
    expect(requestAccess('Third browser')).toEqual(
      expect.objectContaining({ environmentId: ENVIRONMENT_ID }),
    );
    expect(service.listRequests()).toEqual([
      expect.objectContaining({ deviceName: 'Third browser' }),
    ]);
  });

  test('an access request answers with the name it was accepted under when the asked name is taken', () => {
    const { service } = harness();
    const requestAccess = () =>
      service.requestAccess({
        requesterPosition: 'off-box',
        endpoint: 'https://station.example.test',
        deviceName: 'Station local UI',
      });

    const first = requestAccess();
    const second = requestAccess();

    expect(first.deviceName).toBe('Station local UI');
    expect(second.deviceName).toBe('Station local UI (2)');
    expect(
      service.listRequests().find((item) => item.requestId === second.requestId)
        ?.deviceName,
    ).toBe(second.deviceName);
  });

  test('denies a pending request and makes that decision final for exchange', () => {
    const { service } = harness();
    const access = service.requestAccess({
      requesterPosition: 'off-box',
      endpoint: 'https://station.example.test',
      deviceName: 'Unknown browser',
    });

    expect(service.denyRequest(access.requestId)).toMatchObject({
      requestId: access.requestId,
      expiresAt: access.expiresAt,
      status: 'denied',
    });
    expect(service.listRequests()).toEqual([]);
    expect(() =>
      service.exchange({
        offerId: access.offerId,
        proof: access.proof,
        requestId: access.requestId,
      }),
    ).toThrowError(new DevicePairingError('request_denied'));
  });

  test('revokes one device immediately without disrupting another', () => {
    const { service } = harness();
    const first = pair(service, 'First phone').result;
    const second = pair(service, 'Second phone').result;

    service.revokeDevice(first.device.id, 'operator-credential');

    expect(service.verifyCredential(first.credential)).toBe(false);
    expect(service.verifyCredential(second.credential)).toBe(true);
    expect(service.listDevices()).toEqual([
      expect.objectContaining({ name: 'First phone', revokedAt: 1_000 }),
      expect.objectContaining({ name: 'Second phone', revokedAt: null }),
    ]);
  });

  test('allows only one winner when confirmed exchange attempts race', async () => {
    const { service } = harness();
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Racing phone',
    });
    confirmMatching(service, request, OPERATOR_APPROVAL);
    const exchange = () =>
      service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      });

    const results = await Promise.allSettled([
      Promise.resolve().then(exchange),
      Promise.resolve().then(exchange),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    expect(service.listDevices()).toHaveLength(1);
  });

  test('rejects a registry from another environment instead of credential confusion', () => {
    const { homeDir, service } = harness();
    pair(service);
    expect(
      () =>
        new DevicePairingService({
          homeDir,
          environmentId: '22222222-2222-4222-8222-222222222222',
        }),
    ).toThrow(/environment/);
  });

  test('recognizes a revoked Device, delegation or relay credential until the environment resets', () => {
    const { homeDir, service } = harness();
    const phone = pair(service, 'Phone').result;
    const kept = pair(service, 'Kept tablet').result;
    const alias = service.issueRelayCredentialAlias(
      kept.credential,
      kept.device.id,
    );
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('delegation'),
      kind: 'delegation',
    });
    const request = service.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Delegate',
    });
    confirmMatching(service, request, OPERATOR_APPROVAL);
    const delegate = service.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    const revoked = [phone.credential, delegate.credential, alias.credential];
    for (const credential of [...revoked, kept.credential, 'never issued'])
      expect(service.recognizesRevokedCredential(credential)).toBe(false);

    service.revokeDevice(phone.device.id, 'operator-credential');
    service.revokeDevice(delegate.device.id, 'operator-credential');
    service.revokeRelayCredentialAlias(kept.device.id, alias.aliasId);

    for (const current of [service, reopen(homeDir)]) {
      for (const credential of revoked) {
        expect(current.recognizesRevokedCredential(credential)).toBe(true);
        // Recognition is never admission.
        expect(current.verifyCredential(credential)).toBe(false);
        expect(current.identifyDevice(credential)).toBeNull();
      }
      expect(current.recognizesRevokedCredential(kept.credential)).toBe(false);
      expect(current.recognizesRevokedCredential('never issued')).toBe(false);
    }

    service.resetEnvironment('22222222-2222-4222-8222-222222222222');
    for (const credential of revoked)
      expect(service.recognizesRevokedCredential(credential)).toBe(false);
  });

  test('recognizes an expired relay alias and a Device signed out by managed policy', () => {
    const { homeDir, service, advance } = harness();
    const phone = pair(service, 'Phone').result;
    const alias = service.issueRelayCredentialAlias(
      phone.credential,
      phone.device.id,
      60_000,
    );
    expect(service.recognizesRevokedCredential(alias.credential)).toBe(false);
    advance(60_001);
    expect(service.recognizesRevokedCredential(alias.credential)).toBe(true);
    expect(service.verifyCredential(alias.credential)).toBe(false);
    expect(service.recognizesRevokedCredential(phone.credential)).toBe(false);

    const limited = new DevicePairingService({
      homeDir,
      environmentId: ENVIRONMENT_ID,
      now: () => 100_000,
      localClientsOnly: true,
    });
    expect(limited.verifyCredential(phone.credential)).toBe(false);
    expect(limited.recognizesRevokedCredential(phone.credential)).toBe(true);
    expect(limited.recognizesRevokedCredential('never issued')).toBe(false);
  });

  test('a revoked personal token is forgotten, so it reads as unknown', async () => {
    const { service } = harness();
    const { secret, token } = await service.mintPersonalToken({
      name: 'script',
      binding: {
        provider: 'tailscale-serve',
        subject: 'casey',
        approvedAt: 1_000,
        approvalId: 'approval-1',
        approvedBy: 'operator',
      },
      ownerPrincipalId: 'human:tailscale-serve:casey',
      scope: 'orchestration:read',
      expiresAt: null,
    });
    expect(service.verifyCredential(secret)).toBe(true);
    await service.revokePersonalToken(token.id);
    expect(service.verifyCredential(secret)).toBe(false);
    expect(service.recognizesRevokedCredential(secret)).toBe(false);
  });

  test('clears offers and every device credential when the environment resets', () => {
    const { service } = harness();
    const paired = pair(service).result;
    const pendingOffer = service.createOffer({
      endpoint: 'https://station.example.test',
    });

    service.resetEnvironment('22222222-2222-4222-8222-222222222222');

    expect(service.verifyCredential(paired.credential)).toBe(false);
    expect(service.listDevices()).toEqual([]);
    expect(() =>
      service.requestPairing({
        requesterPosition: 'off-box',
        offerId: pendingOffer.offerId,
        proof: pendingOffer.challenge,
        deviceName: 'Old offer',
      }),
    ).toThrowError(new DevicePairingError('invalid_offer'));
  });

  describe('Web Push subscriptions', () => {
    const subscription = () => ({
      endpoint: 'https://push.example.test/subscription/abc',
      keys: { p256dh: 'p256dh-key-value', auth: 'auth-key-value' },
    });

    test('identifies a paired device by credential, sharing the timing-safe lookup with verifyCredential', () => {
      const { service } = harness();
      const paired = pair(service, 'Casey phone').result;

      expect(service.identifyDevice(paired.credential)).toMatchObject({
        id: paired.device.id,
        name: 'Casey phone',
      });
      expect(service.identifyDevice('unknown-credential')).toBeNull();
    });

    test('never surfaces a push subscription through publicDevice/identifyDevice/listDevices', () => {
      const { service } = harness();
      const paired = pair(service, 'Casey phone').result;
      service.setPushSubscription(paired.device.id, subscription());

      for (const device of [
        service.identifyDevice(paired.credential),
        service.listDevices()[0],
      ]) {
        expect(device).not.toHaveProperty('pushSubscription');
      }
    });

    test('subscribes, lists for fan-out, and clears idempotently', () => {
      const { service } = harness();
      const paired = pair(service, 'Casey phone').result;

      expect(service.listPushSubscriptions()).toEqual([]);

      service.setPushSubscription(paired.device.id, subscription());
      expect(service.listPushSubscriptions()).toMatchObject([
        { deviceId: paired.device.id, subscription: subscription() },
      ]);

      // Idempotent: clearing twice is a no-op the second time, not an error.
      service.clearPushSubscription(paired.device.id);
      service.clearPushSubscription(paired.device.id);
      expect(service.listPushSubscriptions()).toEqual([]);
    });

    test('throws device_not_found for an unknown device id on set/clear', () => {
      const { service } = harness();
      expect(() =>
        service.setPushSubscription('unknown-device-id', subscription()),
      ).toThrowError(new DevicePairingError('device_not_found'));
      expect(() =>
        service.clearPushSubscription('unknown-device-id'),
      ).toThrowError(new DevicePairingError('device_not_found'));
    });

    test('revoking a device explicitly nulls its push subscription and excludes it from fan-out', () => {
      const { homeDir, service } = harness();
      const paired = pair(service, 'Casey phone').result;
      service.setPushSubscription(paired.device.id, subscription());
      expect(service.listPushSubscriptions()).toHaveLength(1);

      service.revokeDevice(paired.device.id, 'operator-credential');

      expect(service.listPushSubscriptions()).toEqual([]);
      expect(service.identifyDevice(paired.credential)).toBeNull();

      // The AC is "revocation removes them" — assert against the persisted
      // registry itself, not just this instance's memory: the on-disk record
      // must carry a nulled subscription so a restart cannot resurrect it.
      const raw = JSON.parse(
        readFileSync(join(homeDir, 'security', 'paired-devices.json'), 'utf8'),
      );
      const stored = raw.devices.find(
        (device: { id: string }) => device.id === paired.device.id,
      );
      expect(stored.pushSubscription).toBeNull();
      expect(stored.revokedAt).not.toBeNull();
    });

    test('rejects an invalid subscription shape from a corrupt registry load', () => {
      const { service, homeDir } = harness();
      pair(service, 'Casey phone');
      const registryPath = join(homeDir, 'security', 'paired-devices.json');
      const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
      raw.devices[0].pushSubscription = { endpoint: 'not-https', keys: {} };
      writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, {
        mode: 0o600,
      });

      expect(
        () =>
          new DevicePairingService({
            homeDir,
            environmentId: ENVIRONMENT_ID,
          }),
      ).toThrow(/push subscription/);
    });

    test('rejects unknown registry and device-record fields instead of surfacing hand-edited state', () => {
      const { service, homeDir } = harness();
      pair(service, 'Casey phone');
      const registryPath = join(homeDir, 'security', 'paired-devices.json');
      const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
      raw.devices[0].untrustedAttribution = 'invented';
      writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, {
        mode: 0o600,
      });

      expect(
        () =>
          new DevicePairingService({
            homeDir,
            environmentId: ENVIRONMENT_ID,
          }),
      ).toThrowError('Invalid paired-device record');

      delete raw.devices[0].untrustedAttribution;
      raw.unknownRegistryField = true;
      writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, {
        mode: 0o600,
      });
      expect(
        () =>
          new DevicePairingService({
            homeDir,
            environmentId: ENVIRONMENT_ID,
          }),
      ).toThrowError('Invalid paired-device registry schema or environment');
    });

    test('treats a missing pushSubscription field on an older registry record as null (additive)', () => {
      const { service, homeDir } = harness();
      pair(service, 'Casey phone');
      const registryPath = join(homeDir, 'security', 'paired-devices.json');
      const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
      delete raw.devices[0].pushSubscription;
      writeFileSync(registryPath, `${JSON.stringify(raw)}\n`, {
        mode: 0o600,
      });

      const reloaded = new DevicePairingService({
        homeDir,
        environmentId: ENVIRONMENT_ID,
      });
      expect(reloaded.listPushSubscriptions()).toEqual([]);
    });
  });

  describe('scoped pairing (station#1098)', () => {
    test('an offer created without an explicit scope defaults to full access', () => {
      const { service } = harness();
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
      });
      expect(offer.scope).toBe(DEFAULT_GRANT_PAIRING_SCOPE);
      const { result } = pair(service);
      expect(result.device.scope).toBe(DEFAULT_GRANT_PAIRING_SCOPE);
    });

    test('an offer created with a preset scope carries it through request and exchange (AC2)', () => {
      const { service } = harness();
      const readOnlyScope = pairingScopePresetString('read-only');
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
        scope: readOnlyScope,
      });
      expect(offer.scope).toBe(readOnlyScope);

      const request = service.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Read-only phone',
      });
      expect(request.scope).toBe(readOnlyScope);

      confirmMatching(service, request, OPERATOR_APPROVAL);
      const result = service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      });
      expect(result.device.scope).toBe(readOnlyScope);
      expect(
        pairingScopeIncludes(result.device.scope, 'orchestration:read'),
      ).toBe(true);
      expect(
        pairingScopeIncludes(result.device.scope, 'orchestration:operate'),
      ).toBe(false);
    });

    test('rejects a wider issued session scope and leaves the confirmed offer usable', () => {
      const { service } = harness();
      const readOnlyScope = pairingScopePresetString('read-only');
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
        scope: readOnlyScope,
      });
      const request = service.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Read-only phone',
      });
      confirmMatching(service, request, OPERATOR_APPROVAL);

      expect(() =>
        service.exchange({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: request.requestId,
          sessionScope: DEFAULT_GRANT_PAIRING_SCOPE,
        }),
      ).toThrowError(new DevicePairingError('invalid_request'));

      const result = service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      });
      expect(result.device.scope).toBe(readOnlyScope);
    });

    test('the standard preset excludes access:manage even though it grants terminal:operate', () => {
      const { service } = harness();
      const standardScope = pairingScopePresetString('standard');
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
        scope: standardScope,
      });
      expect(pairingScopeIncludes(offer.scope, 'terminal:operate')).toBe(true);
      expect(pairingScopeIncludes(offer.scope, 'access:manage')).toBe(false);
    });

    test('rejects an unknown or malformed scope string', () => {
      const { service } = harness();
      for (const scope of [
        '',
        'not-a-real-scope',
        'orchestration:read,extra',
      ]) {
        expect(() =>
          service.createOffer({
            endpoint: 'https://station.example.test',
            scope,
          }),
        ).toThrowError(new DevicePairingError('invalid_request'));
      }
    });

    test('migrates a pre-scoping (station:interactive) device to full access with no forced re-pair (R4/AC3)', () => {
      const { homeDir } = harness();
      const registryPath = join(homeDir, 'security', 'paired-devices.json');

      // A registry exactly as it would have looked before scoped pairing
      // shipped: the fixed legacy scope marker, and a credential this test
      // can still present in plaintext (only its hash is ever persisted).
      const legacyCredential = 'legacy-plaintext-credential-not-yet-scoped-01';
      const credentialHash = createHash('sha256')
        .update(legacyCredential)
        .digest('base64url');
      writeFileSync(
        registryPath,
        `${JSON.stringify({
          schemaVersion: 1,
          environmentId: ENVIRONMENT_ID,
          devices: [
            {
              id: 'legacy-device',
              name: 'Old phone',
              scope: DEVICE_PAIRING_SCOPE,
              createdAt: 1,
              lastUsedAt: null,
              revokedAt: null,
              credentialHash,
            },
          ],
        })}\n`,
        { mode: 0o600 },
      );

      const migrated = new DevicePairingService({
        homeDir,
        environmentId: ENVIRONMENT_ID,
      });

      // AC3: the exact same credential still authenticates post-upgrade.
      expect(migrated.verifyCredential(legacyCredential)).toBe(true);
      const device = migrated.identifyDevice(legacyCredential);
      expect(device?.scope).toBe(DEFAULT_GRANT_PAIRING_SCOPE);
      expect(pairingScopeIncludes(device!.scope, 'access:manage')).toBe(true);

      // The migration is durable on disk, not just in this instance's
      // memory: a fresh load (no intervening mutation) already sees the
      // migrated shape.
      const onDisk = JSON.parse(readFileSync(registryPath, 'utf8'));
      expect(onDisk.devices[0].scope).toBe(DEFAULT_GRANT_PAIRING_SCOPE);
    });

    test('leaves an already-scoped registry record untouched on load', () => {
      const { service, homeDir } = harness();
      const readOnlyScope = pairingScopePresetString('read-only');
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
        scope: readOnlyScope,
      });
      const request = service.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Read-only phone',
      });
      confirmMatching(service, request, OPERATOR_APPROVAL);
      service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      });

      const reloaded = new DevicePairingService({
        homeDir,
        environmentId: ENVIRONMENT_ID,
      });
      expect(reloaded.listDevices()).toEqual([
        expect.objectContaining({ scope: readOnlyScope }),
      ]);
    });
  });

  describe('delegation preset + PairedDevice.kind (station#1123 slice 1)', () => {
    test('an offer created without an explicit kind exchanges to kind "device"', () => {
      const { service } = harness();
      const { result } = pair(service);
      expect(result.device.kind).toBe('device');
    });

    test('an offer created with kind "delegation" exchanges to a delegation-kind device carrying the delegation preset scope', () => {
      const { service } = harness();
      const delegationScope = pairingScopePresetString('delegation');
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
        scope: delegationScope,
        kind: 'delegation',
      });
      const request = service.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Peer: box-b',
      });
      confirmMatching(service, request, OPERATOR_APPROVAL);
      const result = service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      });

      expect(result.device.kind).toBe('delegation');
      expect(result.device.scope).toBe(delegationScope);
      expect(
        pairingScopeIncludes(result.device.scope, 'orchestration:read'),
      ).toBe(true);
      expect(
        pairingScopeIncludes(result.device.scope, 'orchestration:operate'),
      ).toBe(true);
      // The whole point of the dedicated preset: no terminal, unlike standard.
      expect(
        pairingScopeIncludes(result.device.scope, 'terminal:operate'),
      ).toBe(false);

      // Listed and revocable from the very same registry/API a device uses.
      expect(service.listDevices()).toEqual([
        expect.objectContaining({ id: result.device.id, kind: 'delegation' }),
      ]);
      const revoked = service.revokeDevice(
        result.device.id,
        'operator-credential',
      );
      expect(revoked.kind).toBe('delegation');
      expect(revoked.revokedAt).not.toBeNull();
      expect(service.verifyCredential(result.credential)).toBe(false);
    });

    test('rejects an unknown kind', () => {
      const { service } = harness();
      const invalidKind = 'operator' as unknown as 'device' | 'delegation';
      expect(() =>
        service.createOffer({
          endpoint: 'https://station.example.test',
          kind: invalidKind,
        }),
      ).toThrowError(new DevicePairingError('invalid_request'));
    });

    test('a device paired before "kind" existed reads back as "device" with no forced re-pair', () => {
      const { homeDir } = harness();
      const registryPath = join(homeDir, 'security', 'paired-devices.json');
      const legacyCredential = 'legacy-plaintext-credential-no-kind-field-01';
      const credentialHash = createHash('sha256')
        .update(legacyCredential)
        .digest('base64url');
      // A registry exactly as archive#1098-shipped scoped pairing wrote it —
      // scope present, `kind` not yet invented, so no such key at all.
      writeFileSync(
        registryPath,
        `${JSON.stringify({
          schemaVersion: 1,
          environmentId: ENVIRONMENT_ID,
          devices: [
            {
              id: 'pre-kind-device',
              name: 'Old phone',
              scope: DEFAULT_GRANT_PAIRING_SCOPE,
              createdAt: 1,
              lastUsedAt: null,
              revokedAt: null,
              credentialHash,
            },
          ],
        })}\n`,
        { mode: 0o600 },
      );

      const migrated = new DevicePairingService({
        homeDir,
        environmentId: ENVIRONMENT_ID,
      });

      expect(migrated.identifyDevice(legacyCredential)?.kind).toBe('device');
      expect(migrated.listDevices()).toEqual([
        expect.objectContaining({ id: 'pre-kind-device', kind: 'device' }),
      ]);
    });
  });

  /**
   * archive#1878 — the pairing request already carries `source` and
   * (for a tailnet request) a verified `requester`; `confirmRequest` weighs
   * both before approval and `exchange()` used to drop them on the floor.
   * These prove the exact record `exchange()` writes, not an imagined shape.
   */
  describe('device provenance (station#1878 slice 1)', () => {
    test('a same-origin request exchanges to a device record carrying source "same-origin" and no requester', () => {
      const { service } = harness();
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
      });
      const request = service.requestPairing({
        requesterPosition: 'unproven',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Same-origin browser',
        source: 'same-origin',
      });
      confirmMatching(service, request, OPERATOR_APPROVAL);
      const result = service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      });

      expect(result.device.source).toBe('same-origin');
      expect(result.device).not.toHaveProperty('requester');
      expect(service.listDevices()).toEqual([
        expect.objectContaining({
          id: result.device.id,
          source: 'same-origin',
        }),
      ]);
    });

    test('a pairing-code request (the default provenance requestPairing/pair() exercises) exchanges to a device record carrying source "pairing-code"', () => {
      const { service } = harness();
      const { result } = pair(service);

      expect(result.device.source).toBe('pairing-code');
      expect(result.device).not.toHaveProperty('requester');
    });

    test('a tailnet request exchanges to a device record carrying source "tailnet" and the verified requester', () => {
      const { service } = harness();
      const offer = service.createOffer({
        endpoint: 'https://station.example.test',
      });
      const request = service.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Tailnet laptop',
        source: 'tailnet',
        requester: {
          provider: 'tailscale-serve',
          login: 'casey@example.test',
          displayName: 'Casey',
        },
      });
      confirmMatching(service, request, OPERATOR_APPROVAL);
      const result = service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      });

      expect(result.device.source).toBe('tailnet');
      expect(result.device.requester).toEqual({
        provider: 'tailscale-serve',
        login: 'casey@example.test',
        displayName: 'Casey',
      });
      // Listed and revocable the same way as any other device — the new
      // fields ride the same registry, not a side channel.
      expect(service.listDevices()).toEqual([
        expect.objectContaining({
          id: result.device.id,
          source: 'tailnet',
          requester: {
            provider: 'tailscale-serve',
            login: 'casey@example.test',
            displayName: 'Casey',
          },
        }),
      ]);
      const revoked = service.revokeDevice(
        result.device.id,
        'operator-credential',
      );
      expect(revoked.source).toBe('tailnet');
      expect(revoked.requester).toEqual({
        provider: 'tailscale-serve',
        login: 'casey@example.test',
        displayName: 'Casey',
      });
    });

    test('a device paired before "source"/"requester" existed reads back with neither key, not a guessed default', () => {
      const { homeDir } = harness();
      const registryPath = join(homeDir, 'security', 'paired-devices.json');
      const legacyCredential = 'legacy-plaintext-credential-no-provenance-01';
      const credentialHash = createHash('sha256')
        .update(legacyCredential)
        .digest('base64url');
      // A registry exactly as archive#1123 shipped it — `kind`
      // present, `source`/`requester` not yet invented, so no such keys at
      // all.
      writeFileSync(
        registryPath,
        `${JSON.stringify({
          schemaVersion: 1,
          environmentId: ENVIRONMENT_ID,
          devices: [
            {
              id: 'pre-provenance-device',
              name: 'Old phone',
              scope: DEFAULT_GRANT_PAIRING_SCOPE,
              kind: 'device',
              createdAt: 1,
              lastUsedAt: null,
              revokedAt: null,
              credentialHash,
            },
          ],
        })}\n`,
        { mode: 0o600 },
      );

      const migrated = new DevicePairingService({
        homeDir,
        environmentId: ENVIRONMENT_ID,
      });

      expect(migrated.identifyDevice(legacyCredential)?.id).toBe(
        'pre-provenance-device',
      );
      const [device] = migrated.listDevices();
      expect(device).not.toHaveProperty('source');
      expect(device).not.toHaveProperty('requester');
    });

    test('rejects a persisted requester that is not paired with a tailnet source', () => {
      const { homeDir } = harness();
      const registryPath = join(homeDir, 'security', 'paired-devices.json');
      writeFileSync(
        registryPath,
        `${JSON.stringify({
          schemaVersion: 1,
          environmentId: ENVIRONMENT_ID,
          devices: [
            {
              id: 'corrupted-device',
              name: 'Old phone',
              scope: DEFAULT_GRANT_PAIRING_SCOPE,
              kind: 'device',
              createdAt: 1,
              lastUsedAt: null,
              revokedAt: null,
              credentialHash: createHash('sha256')
                .update('x')
                .digest('base64url'),
              source: 'same-origin',
              requester: {
                provider: 'tailscale-serve',
                login: 'attacker@example.test',
              },
            },
          ],
        })}\n`,
        { mode: 0o600 },
      );

      expect(
        () =>
          new DevicePairingService({
            homeDir,
            environmentId: ENVIRONMENT_ID,
          }),
      ).toThrowError('Invalid paired-device record');
    });
  });
});

/**
 * archive#1490 — approval is the step that converts a position into durable
 * authority, so `confirmRequest` (not the HTTP boundary alone) decides what a
 * caller who presented no credential may approve. The rule it enforces: such a
 * caller may approve only a request this host could PROVE came from another
 * network stack (`isDefinitelyOffBox`, applied at the boundary and carried
 * here as `requesterPosition`).
 */
describe('confirmRequest approval guard (station#1490)', () => {
  test('account-bound access request is read-only at approval and exchange', () => {
    const { service } = harness();
    const access = service.requestAccess({
      endpoint: 'https://station.example.test',
      deviceName: 'Member browser',
      requesterPosition: 'unproven',
      scope: 'orchestration:read orchestration:operate terminal:operate',
      requireAccountBinding: true,
      accountCandidate: {
        issuer: 'urn:station:test',
        subject: 'member',
        displayName: 'Member',
      },
      accountCandidateSessionId: 'session-member',
    });
    expect(
      service.listRequests().find((item) => item.requestId === access.requestId)
        ?.scope,
    ).toBe('orchestration:read');
    expect(() =>
      confirmMatching(
        service,
        access,
        OPERATOR_APPROVAL,
        { principalId: LOCAL_OPERATOR_PRINCIPAL_ID, kind: 'account' },
        { scope: 'orchestration:read orchestration:operate' },
      ),
    ).toThrow();
    confirmMatching(service, access, OPERATOR_APPROVAL, {
      principalId: LOCAL_OPERATOR_PRINCIPAL_ID,
      kind: 'account',
    });
    expect(() =>
      service.exchange({
        offerId: access.offerId,
        proof: access.proof,
        requestId: access.requestId,
        sessionScope: 'orchestration:read orchestration:operate',
      }),
    ).toThrow();
    const device = service.exchange({
      offerId: access.offerId,
      proof: access.proof,
      requestId: access.requestId,
    });
    expect(device.device.scope).toBe('orchestration:read');
  });
  function accessRequest(
    service: DevicePairingService,
    requesterPosition: PairingRequesterPosition,
    name = 'Tunnel probe',
    scope?: string,
  ) {
    return service.requestAccess({
      endpoint: 'https://station.example.test',
      deviceName: name,
      requesterPosition,
      ...(scope ? { scope } : {}),
    });
  }

  test('an unauthenticated approval may not keep an elevated grant a device asked for, only approve without it', () => {
    const { service } = harness();
    const access = accessRequest(
      service,
      'off-box',
      'Casey phone',
      'orchestration:read orchestration:operate terminal:operate approval:full-access',
    );

    expect(() => confirmMatching(service, access, FLOOR_APPROVAL)).toThrowError(
      expect.objectContaining({ code: 'approval_requires_operator' }),
    );
    expect(
      confirmMatching(service, access, FLOOR_APPROVAL, undefined, {
        scope: 'orchestration:read orchestration:operate terminal:operate',
      }).status,
    ).toBe('confirmed');
    expect(
      service.exchange({
        offerId: access.offerId,
        proof: access.proof,
        requestId: access.requestId,
      }).device.scope,
    ).toBe('orchestration:read orchestration:operate terminal:operate');
  });

  test('an approval that names no scope leaves the elevated grants out, and one that names them keeps them', () => {
    const { service } = harness();
    const standard =
      'orchestration:read orchestration:operate terminal:operate';
    const asked = `${standard} coding:exec approval:full-access`;
    const granted = (scope?: string) => {
      const access = accessRequest(service, 'off-box', 'Casey phone', asked);
      confirmMatching(
        service,
        access,
        { kind: 'presented-credential' },
        undefined,
        scope ? { scope } : undefined,
      );
      return service.exchange({
        offerId: access.offerId,
        proof: access.proof,
        requestId: access.requestId,
      }).device.scope;
    };
    expect(granted()).toBe(standard);
    expect(granted(asked)).toBe(asked);
  });

  test('an approval keeps a non-empty part of the request, never more, and never trims a delegation', () => {
    const { service } = harness();
    const access = accessRequest(
      service,
      'off-box',
      'Casey phone',
      'orchestration:read',
    );
    for (const scope of ['orchestration:read coding:exec', '', 'nonsense'])
      expect(() =>
        confirmMatching(
          service,
          access,
          { kind: 'presented-credential' },
          undefined,
          { scope },
        ),
      ).toThrowError(expect.objectContaining({ code: 'invalid_request' }));
    const delegation = service.requestAccess({
      endpoint: 'https://station.example.test',
      deviceName: 'Peer Station',
      requesterPosition: 'off-box',
      kind: 'delegation',
      scope: 'orchestration:read orchestration:operate',
    });
    expect(() =>
      confirmMatching(
        service,
        delegation,
        { kind: 'presented-credential' },
        undefined,
        { scope: 'orchestration:read' },
      ),
    ).toThrowError(expect.objectContaining({ code: 'invalid_request' }));
  });

  test('refuses an unauthenticated approval of a request whose origin is unproven', () => {
    const { service } = harness();
    const access = accessRequest(service, 'unproven');

    expect(() => confirmMatching(service, access, FLOOR_APPROVAL)).toThrowError(
      expect.objectContaining({ code: 'approval_requires_operator' }),
    );
    // The refusal must leave the request approvable by someone else, not
    // consume it: a denial that also destroyed the request would be a way to
    // grief the operator's own pending pairings.
    expect(service.listRequests()).toEqual([
      expect.objectContaining({
        requestId: access.requestId,
        status: 'pending',
      }),
    ]);
    // And no credential is mintable, which is the property that actually
    // matters — a refusal that still left the request confirmable would be
    // cosmetic.
    expect(() =>
      service.exchange({
        offerId: access.offerId,
        proof: access.proof,
        requestId: access.requestId,
      }),
    ).toThrowError(expect.objectContaining({ code: 'request_not_confirmed' }));
  });

  test('the same request is approvable by a caller that presented a credential', () => {
    const { service } = harness();
    const access = accessRequest(service, 'unproven');

    expect(confirmMatching(service, access, OPERATOR_APPROVAL).status).toBe(
      'confirmed',
    );
    expect(
      service.exchange({
        offerId: access.offerId,
        proof: access.proof,
        requestId: access.requestId,
      }).device.name,
    ).toBe('Tunnel probe');
  });

  test('an attested caller can approve a device that reached this Station from off-box', () => {
    const { service } = harness();
    const access = accessRequest(service, 'off-box', 'Casey phone');

    expect(confirmMatching(service, access, FLOOR_APPROVAL).status).toBe(
      'confirmed',
    );
    expect(
      service.exchange({
        offerId: access.offerId,
        proof: access.proof,
        requestId: access.requestId,
      }).device.scope,
    ).toBe(DEFAULT_GRANT_PAIRING_SCOPE);
  });

  test('an attested caller can approve a scanned pairing-code request from off-box', () => {
    const { service } = harness();
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('standard'),
    });
    const request = service.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Casey phone',
      source: 'pairing-code',
      requesterPosition: 'off-box',
    });

    expect(confirmMatching(service, request, FLOOR_APPROVAL).status).toBe(
      'confirmed',
    );
  });

  test('refuses an unauthenticated approval of a pairing-code request of unproven origin', () => {
    const { service } = harness();
    // The recombination that request provenance alone cannot distinguish: an
    // offer minted on the floor, its challenge read straight out of the
    // response, and a "pairing code" request submitted from the same position.
    const offer = service.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('standard'),
    });
    const request = service.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Recombined probe',
      source: 'pairing-code',
      requesterPosition: 'unproven',
    });

    expect(() =>
      confirmMatching(service, request, FLOOR_APPROVAL),
    ).toThrowError(
      expect.objectContaining({ code: 'approval_requires_operator' }),
    );
  });

  test('an unrecognized approval kind fails closed rather than inheriting the floor', () => {
    const { service } = harness();
    const access = accessRequest(service, 'unproven', 'Future caller');

    // The guard must not read "not the unauthenticated literal" as
    // "credentialed": a third kind added later has to be classified
    // deliberately, not admitted by falling off the end of a comparison.
    const unknownApproval = {
      kind: 'operator-was-here',
    } as unknown as PairingApproval;
    expect(() =>
      confirmMatching(service, access, unknownApproval),
    ).toThrowError(
      expect.objectContaining({ code: 'approval_requires_operator' }),
    );
  });

  // archive#1887: `access:approve` is grantable ONLY by an operator promoting
  // an already-paired device. These pin both directions — that the promotion
  // works, and that the authority it confers cannot be self-granted from the
  // historical loopback compatibility floor, which archive#2051 retired for
  // ordinary callers; the service-level guard remains defense in depth.
  describe('device approval authority (station#1887)', () => {
    test('an operator can promote a paired device, and the token is not granted at pairing time', () => {
      const { service } = harness();
      const { result } = pair(service);
      const deviceId = service.listDevices()[0]!.id;

      // Pairing itself never confers it, whatever preset was used.
      expect(service.credentialMayApprovePairing(result.credential)).toBe(
        false,
      );

      const promoted = service.setDeviceApprovalAuthority(
        deviceId,
        true,
        OPERATOR_APPROVAL,
      );
      expect(promoted.scope.split(' ')).toContain('access:approve');
      expect(service.credentialMayApprovePairing(result.credential)).toBe(true);

      // Demotion removes exactly that token and leaves the rest intact.
      const demoted = service.setDeviceApprovalAuthority(
        deviceId,
        false,
        OPERATOR_APPROVAL,
      );
      expect(demoted.scope.split(' ')).not.toContain('access:approve');
      expect(demoted.scope.split(' ')).toContain('orchestration:read');
      expect(service.credentialMayApprovePairing(result.credential)).toBe(
        false,
      );
    });

    test('an unauthenticated caller cannot promote — no off-box exception', () => {
      const { service } = harness();
      const { result } = pair(service);
      const deviceId = service.listDevices()[0]!.id;

      // Unlike approving a REQUEST, promotion has no "the subject is provably
      // elsewhere" mitigating fact, so there is no position that earns it.
      expect(() =>
        service.setDeviceApprovalAuthority(deviceId, true, {
          kind: 'unauthenticated',
        }),
      ).toThrow(/approval_requires_operator/);
      expect(service.credentialMayApprovePairing(result.credential)).toBe(
        false,
      );
    });

    test('the local-grant (desktop shell) path may promote', () => {
      const { service } = harness();
      const { result } = pair(service);
      const deviceId = service.listDevices()[0]!.id;
      service.setDeviceApprovalAuthority(deviceId, true, {
        kind: 'local-grant',
      });
      expect(service.credentialMayApprovePairing(result.credential)).toBe(true);
    });

    test('a revoked device cannot be promoted — a tombstone is not re-armed', () => {
      const { service } = harness();
      const { result } = pair(service);
      const deviceId = service.listDevices()[0]!.id;
      service.revokeDevice(deviceId, 'operator-credential');

      expect(() =>
        service.setDeviceApprovalAuthority(deviceId, true, OPERATOR_APPROVAL),
      ).toThrow(/device_revoked/);
      expect(service.credentialMayApprovePairing(result.credential)).toBe(
        false,
      );
    });

    test('promotion is idempotent and keeps the stored scope canonical', () => {
      const { service } = harness();
      pair(service);
      const deviceId = service.listDevices()[0]!.id;
      const first = service.setDeviceApprovalAuthority(
        deviceId,
        true,
        OPERATOR_APPROVAL,
      );
      const second = service.setDeviceApprovalAuthority(
        deviceId,
        true,
        OPERATOR_APPROVAL,
      );
      expect(second.scope).toBe(first.scope);
      // Vocabulary order, not append order — the stored string must not drift
      // by how it was assembled.
      const tokens = first.scope.split(' ');
      expect([...tokens].sort()).toEqual(tokens.slice().sort());
      expect(tokens.at(-1)).toBe('access:approve');
    });
  });
});

describe('a stored device name is never rewritten, so a rollback and a return lose nothing (#5774)', () => {
  const READER = resolve(__dirname, 'previous-release-registry-reader.cjs');
  const namesSidecarOf = (homeDir: string) =>
    join(homeDir, 'security', 'paired-device-names.json');
  /** The release before browser names, in its own process, on this home. */
  const previousReleaseReads = (homeDir: string) => {
    try {
      return JSON.parse(
        execFileSyncBounded(
          process.execPath,
          [READER, registryPathOf(homeDir), ENVIRONMENT_ID],
          { encoding: 'utf8', windowsHide: true },
        ),
      ) as { ok: true; devices: Array<{ id: string; name: string }> };
    } catch (error) {
      return JSON.parse((error as { stdout: string }).stdout) as {
        ok: false;
        error: string;
      };
    }
  };

  test('the previous release reads the registry after a rename', () => {
    const { service, homeDir } = harness();
    const phone = pair(service, 'Casey phone').result.device;
    service.renameDevice(phone.id, 'Kitchen tablet', OPERATOR_APPROVAL);

    expect(previousReleaseReads(homeDir)).toEqual({
      ok: true,
      devices: [{ id: phone.id, name: 'Kitchen tablet' }],
    });
  });

  test('the previous release reads the registry of a home with a generated label, with that label as it was', () => {
    const { service, homeDir } = harness();
    const legacy = sameOriginBrowser(service, 'Windows · Chrome');
    storeNameAsEarlierBuildDid(homeDir, legacy.id, 'Station local UI');

    expect(reopen(homeDir).listDevices()[0]?.name).toBe('Station local UI');
    expect(previousReleaseReads(homeDir)).toEqual({
      ok: true,
      devices: [{ id: legacy.id, name: 'Station local UI' }],
    });
  });

  test('the reader is the one that refuses a record carrying a key it does not know (the fixture bites)', () => {
    const { service, homeDir } = harness();
    pair(service, 'Casey phone');
    const registry = JSON.parse(readFileSync(registryPathOf(homeDir), 'utf8'));
    registry.devices[0].aKeyOnlyALaterReleaseWrites = true;
    writeFileSync(registryPathOf(homeDir), JSON.stringify(registry));

    expect(previousReleaseReads(homeDir)).toEqual({
      ok: false,
      error: 'Invalid paired-device record',
    });
  });

  test('a rollback and a return never change a stored name, including one the earlier release added', () => {
    const { service, homeDir } = harness();
    const legacy = sameOriginBrowser(service, 'Windows · Chrome');
    pair(service, 'Kitchen tablet');
    storeNameAsEarlierBuildDid(homeDir, legacy.id, 'Station local UI');
    // The rollback: the earlier release starts on this home and issues a
    // browser of its own, named by its sign-in link as it always did.
    expect(previousReleaseReads(homeDir).ok).toBe(true);
    const registry = JSON.parse(readFileSync(registryPathOf(homeDir), 'utf8'));
    registry.devices.push({
      ...registry.devices[0],
      id: crypto.randomUUID(),
      name: 'Station local UI (2)',
      credentialHash: createHash('sha256')
        .update('another')
        .digest('base64url'),
    });
    writeFileSync(registryPathOf(homeDir), `${JSON.stringify(registry)}\n`);
    const written = readFileSync(registryPathOf(homeDir), 'utf8');

    // The return, and every start after it.
    for (let start = 0; start < 2; start += 1) {
      const returned = reopen(homeDir);
      expect(returned.listDevices().map((device) => device.name)).toEqual([
        'Station local UI',
        'Kitchen tablet',
        'Station local UI (2)',
      ]);
      expect(readFileSync(registryPathOf(homeDir), 'utf8')).toBe(written);
    }
    expect(
      JSON.parse(written).devices.map(
        (device: { name: string }) => device.name,
      ),
    ).toEqual(['Station local UI', 'Kitchen tablet', 'Station local UI (2)']);
    // And the earlier release still reads it.
    expect(previousReleaseReads(homeDir).ok).toBe(true);
  });

  test('a rename that fails to write leaves the list, the file and the next start on the name the device had', () => {
    const { service, homeDir } = harness();
    const phone = pair(service, 'Synthetic prior name').result.device;
    const registryBefore = readFileSync(registryPathOf(homeDir), 'utf8');
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (String(to).endsWith(REGISTRY_FILE))
        throw Object.assign(new Error('i/o error'), { code: 'EIO' });
      return actualRename(from, to);
    });

    expect(() =>
      service.renameDevice(phone.id, 'Kitchen tablet', OPERATOR_APPROVAL),
    ).toThrow('i/o error');

    vi.mocked(renameSync).mockImplementation(actualRename);
    expect(service.listDevices()[0]?.name).toBe('Synthetic prior name');
    expect(readFileSync(registryPathOf(homeDir), 'utf8')).toBe(registryBefore);
    expect(reopen(homeDir).listDevices()[0]?.name).toBe('Synthetic prior name');
    // There is no second file for the failure to split the two across.
    expect(existsSync(namesSidecarOf(homeDir))).toBe(false);
    expect(
      readdirSync(join(homeDir, 'security')).filter((entry) =>
        entry.endsWith('.tmp'),
      ),
    ).toEqual([]);
  });

  test('a first start on a home last written by an earlier release loses nothing, and writes nothing', () => {
    const { service, homeDir } = harness();
    const explicit = sameOriginBrowser(service, 'Windows · Chrome');
    // That release stored the name exactly as asked, whatever the person typed,
    // and kept no other file.
    storeNameAsEarlierBuildDid(homeDir, explicit.id, 'Station local UI');
    const registryBefore = readFileSync(registryPathOf(homeDir), 'utf8');
    expect(existsSync(namesSidecarOf(homeDir))).toBe(false);
    vi.mocked(renameSync).mockClear();

    const upgraded = reopen(homeDir);

    // Shown and stored as the person had it, so no name is gone.
    expect(upgraded.listDevices()[0]?.name).toBe('Station local UI');
    expect(readFileSync(registryPathOf(homeDir), 'utf8')).toBe(registryBefore);
    expect(existsSync(namesSidecarOf(homeDir))).toBe(false);
    expect(vi.mocked(renameSync)).not.toHaveBeenCalled();
  });

  test('a names file an earlier build of this change left behind is ignored and left where it is', () => {
    const { service, homeDir } = harness();
    const legacy = sameOriginBrowser(service, 'Windows · Chrome');
    storeNameAsEarlierBuildDid(homeDir, legacy.id, 'Station local UI');
    const leftover = `${JSON.stringify({
      schemaVersion: 2,
      settled: { [legacy.id]: 'Something else entirely' },
    })}\n`;
    writeFileSync(namesSidecarOf(homeDir), leftover);

    const reopened = reopen(homeDir);
    expect(reopened.listDevices()[0]?.name).toBe('Station local UI');
    pair(reopened, 'Phone');

    expect(readFileSync(namesSidecarOf(homeDir), 'utf8')).toBe(leftover);
    expect(
      JSON.parse(readFileSync(registryPathOf(homeDir), 'utf8')).devices[0].name,
    ).toBe('Station local UI');
  });

  describe('a registry a built pre-release revision wrote (`nameSettled`)', () => {
    // The real service of that revision renamed a device and wrote
    // `nameSettled: true` on the record, in a version 3 registry.
    const FIXTURE = 'registry-028c27ca13-name-settled.json';
    const storedNames = (text: string) =>
      (JSON.parse(text) as { devices: Array<{ name: string }> }).devices.map(
        (device) => device.name,
      );

    test('loads, lists every name byte for byte, and leaves the earlier release able to read the cleaned file', () => {
      const { homeDir } = harness();
      const written = installRegistryFixture(homeDir, FIXTURE);
      const before = storedNames(written);
      expect(before).toEqual([
        'Name written by the built revision',
        'Station local UI (2)',
      ]);
      // The fixture bites: the marker is what the earlier release refuses.
      expect(JSON.parse(written).devices[0].nameSettled).toBe(true);
      expect(previousReleaseReads(homeDir)).toEqual({
        ok: false,
        error: 'Invalid paired-device record',
      });

      const reopened = reopen(homeDir);
      expect(reopened.listDevices().map((device) => device.name)).toEqual(
        before,
      );

      // The cleaned shape is on disk now, without waiting for another write,
      // and no name moved.
      const cleaned = readFileSync(registryPathOf(homeDir), 'utf8');
      expect(cleaned).not.toContain('nameSettled');
      expect(storedNames(cleaned)).toEqual(before);
      expect(previousReleaseReads(homeDir)).toEqual({
        ok: true,
        devices: JSON.parse(written).devices.map(
          ({ id, name }: { id: string; name: string }) => ({ id, name }),
        ),
      });
      // And it stays that way across another start.
      reopen(homeDir);
      expect(readFileSync(registryPathOf(homeDir), 'utf8')).toBe(cleaned);
    });

    test('only the historical `true`, and only in the registry version that wrote it, is accepted', () => {
      const { homeDir } = harness();
      const registry = JSON.parse(installRegistryFixture(homeDir, FIXTURE));

      for (const value of [false, 'true', 1, null]) {
        registry.devices[0].nameSettled = value;
        writeFileSync(registryPathOf(homeDir), JSON.stringify(registry), {
          mode: 0o600,
        });
        expect(() => reopen(homeDir)).toThrow('Invalid paired-device record');
      }

      // An earlier registry version never carried the marker.
      registry.devices[0].nameSettled = true;
      registry.schemaVersion = 2;
      for (const device of registry.devices) delete device.credentialAliases;
      writeFileSync(registryPathOf(homeDir), JSON.stringify(registry), {
        mode: 0o600,
      });
      expect(() => reopen(homeDir)).toThrow('Invalid paired-device record');
    });
  });
});
