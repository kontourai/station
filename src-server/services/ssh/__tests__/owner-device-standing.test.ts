/**
 * Owner-device standing (owner decision 2026-11-02): on a personal Station,
 * the owner's own paired devices that already have a host shell act as the
 * owner. These tests drive the real pairing store and environment security
 * service, so each case is a device minted the way production mints it.
 */
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  PAIRING_SCOPE_ACCESS_MANAGE,
  pairingScopeIncludes,
  pairingScopePresetString,
} from '@kontourai/station-contracts';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { HOSTED_TENANT_REGISTRY_FILE_ENV } from '../../../runtime/bootstrap/hosted-tenant-mode.js';
import { EnvironmentSecurityService } from '../environment-security-service.js';

const makeTempDir = trackTempDirs();

async function station(environment: NodeJS.ProcessEnv = {}) {
  const homeDir = makeTempDir('station-owner-standing-');
  const security = new EnvironmentSecurityService({ homeDir, environment });
  await security.initialize();
  const pairing = security.devicePairing;
  const pair = (
    scope: string,
    extra: {
      kind?: 'device' | 'delegation';
      locality?: 'home-possession';
      mintKind?: 'local-grant' | 'ui-bootstrap';
    } = {},
  ) => {
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope,
      ...(extra.kind ? { kind: extra.kind } : {}),
    });
    const request = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Phone',
    });
    pairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    return pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
      ...(extra.locality ? { locality: extra.locality } : {}),
      ...(extra.mintKind ? { mintKind: extra.mintKind } : {}),
    });
  };
  return { security, pairing, pair };
}

describe('owner-device standing', () => {
  test('a standard device the owner paired acts as the owner', async () => {
    const { security, pairing, pair } = await station();
    const phone = pair(pairingScopePresetString('standard'));

    expect(security.credentialHasOwnerStanding(phone.credential)).toBe(true);
    expect(security.deviceHasOwnerStanding(phone.device.id)).toBe(true);
    // Same standing as the host launcher browser: pairing management.
    expect(pairing.credentialMayManagePairing(phone.credential)).toBe(true);
    // The access:manage route tier is derived, never stored.
    const granted = security.resolveGrantedScope(phone.credential)!;
    expect(pairingScopeIncludes(granted, PAIRING_SCOPE_ACCESS_MANAGE)).toBe(
      true,
    );
    expect(
      pairing.listDevices().find((d) => d.id === phone.device.id)?.scope,
    ).toBe(pairingScopePresetString('standard'));
  });

  test('a device without a host shell never holds it', async () => {
    const { security, pairing, pair } = await station();
    for (const scope of [
      pairingScopePresetString('read-only'),
      pairingScopePresetString('inference'),
    ]) {
      const device = pair(scope);
      expect(
        security.credentialHasOwnerStanding(device.credential),
        scope,
      ).toBe(false);
      expect(pairing.credentialMayManagePairing(device.credential), scope).toBe(
        false,
      );
      expect(
        pairingScopeIncludes(
          security.resolveGrantedScope(device.credential)!,
          PAIRING_SCOPE_ACCESS_MANAGE,
        ),
        scope,
      ).toBe(false);
    }
  });

  test("a peer Station's delegation never holds it", async () => {
    const { security, pair } = await station();
    const peer = pair(pairingScopePresetString('delegation'), {
      kind: 'delegation',
    });
    expect(security.credentialHasOwnerStanding(peer.credential)).toBe(false);
  });

  test('a home-possession credential is the operator in person, not an owner device', async () => {
    const { security, pair } = await station();
    const desktop = pair(pairingScopePresetString('standard'), {
      locality: 'home-possession',
      mintKind: 'local-grant',
    });
    expect(security.credentialHasOwnerStanding(desktop.credential)).toBe(false);
  });

  test('revoking or narrowing the device removes it on the next check', async () => {
    const { security, pairing, pair } = await station();
    const revoked = pair(pairingScopePresetString('standard'));
    const narrowed = pair(pairingScopePresetString('standard'));
    expect(security.credentialHasOwnerStanding(revoked.credential)).toBe(true);
    expect(security.credentialHasOwnerStanding(narrowed.credential)).toBe(true);

    pairing.revokeDevice(revoked.device.id, 'operator-credential');
    pairing.setDeviceScope(narrowed.device.id, ['orchestration:read'], {
      kind: 'presented-credential',
    });

    expect(security.credentialHasOwnerStanding(revoked.credential)).toBe(false);
    expect(security.credentialHasOwnerStanding(narrowed.credential)).toBe(
      false,
    );
    expect(security.deviceHasOwnerStanding(narrowed.device.id)).toBe(false);
  });

  test('a hosted tenant never grants it', async () => {
    const { security, pairing, pair } = await station({
      [HOSTED_TENANT_REGISTRY_FILE_ENV]: '/nonexistent/tenants.json',
    });
    const phone = pair(pairingScopePresetString('standard'));
    expect(security.credentialHasOwnerStanding(phone.credential)).toBe(false);
    expect(pairing.credentialMayManagePairing(phone.credential)).toBe(false);
    expect(
      pairingScopeIncludes(
        security.resolveGrantedScope(phone.credential)!,
        PAIRING_SCOPE_ACCESS_MANAGE,
      ),
    ).toBe(false);
  });

  test('an owner device creates pre-approved phone offers but never a delegation or protected scope', async () => {
    const { pairing, pair } = await station();
    const phone = pair(pairingScopePresetString('standard'));
    expect(pairing.credentialMayManagePairing(phone.credential)).toBe(true);
    // The service refuses protected promotion on a pre-approved offer for
    // every caller; the route adds the host-browser refusals on top.
    expect(() =>
      pairing.createOffer({
        endpoint: 'https://station.example.test',
        scope: 'orchestration:read access:approve',
        approval: 'on-create',
      }),
    ).toThrow();
    expect(() =>
      pairing.createOffer({
        endpoint: 'https://station.example.test',
        kind: 'delegation',
        approval: 'on-create',
      }),
    ).toThrow();
  });
});

describe('reachability leaves (#6048)', () => {
  const LEAVES = [
    { method: 'GET', path: '/api/pairing/reachability' },
    { method: 'POST', path: '/api/pairing/reachability/tailnet' },
    { method: 'POST', path: '/api/pairing/reachability/tailnet/remove' },
  ];

  test('the host launcher browser reaches them; a read-only device does not', async () => {
    const { security, pairing, pair } = await station();
    const browser = pair(DEFAULT_GRANT_PAIRING_SCOPE, {
      locality: 'home-possession',
      mintKind: 'ui-bootstrap',
    });
    expect(pairing.isHostBrowserSessionCredential(browser.credential)).toBe(
      true,
    );
    const readOnly = pair(pairingScopePresetString('read-only'));
    for (const leaf of LEAVES) {
      expect(
        security.authorizeCredential(browser.credential, leaf),
        leaf.path,
      ).toBe(true);
      expect(
        security.authorizeCredential(readOnly.credential, leaf),
        leaf.path,
      ).toBe(false);
    }
    // A neighbouring path is not absorbed by the exact leaves.
    expect(
      security.authorizeCredential(browser.credential, {
        method: 'POST',
        path: '/api/pairing/reachability/tailnet/reset',
      }),
    ).toBe(false);
  });
});

describe('the endpoint check leaf (#6048)', () => {
  test('whoever may create a pairing code may check its address; a read-only device may not', async () => {
    const { security, pair } = await station();
    const leaf = { method: 'POST', path: '/api/pairing/endpoint-check' };
    const offer = { method: 'POST', path: '/api/pairing/offers' };
    const browser = pair(DEFAULT_GRANT_PAIRING_SCOPE, {
      locality: 'home-possession',
      mintKind: 'ui-bootstrap',
    });
    const readOnly = pair(pairingScopePresetString('read-only'));
    for (const credential of [browser.credential, readOnly.credential]) {
      // The same answer as making the code itself.
      expect(security.authorizeCredential(credential, leaf)).toBe(
        security.authorizeCredential(credential, offer),
      );
    }
    expect(security.authorizeCredential(browser.credential, leaf)).toBe(true);
    expect(security.authorizeCredential(readOnly.credential, leaf)).toBe(false);
    expect(
      security.authorizeCredential(browser.credential, {
        method: 'GET',
        path: '/api/pairing/endpoint-check',
      }),
    ).toBe(false);
  });
});
