/**
 * `pairedDevicePrincipal` claims to be the principal a request on the
 * device's own credential resolves to. Background work (notification focus
 * and audience, the agent-activity reader) relies on that claim, so it is
 * pinned against the real request resolver for every personal device shape:
 * a local-grant (home-possession) desktop, an unbound pairing-code phone,
 * and a tailnet-bound person's phone.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { DevicePairingService } from '../../../services/ssh/device-pairing-service.js';
import {
  createOrchestrationRequestPrincipalResolver,
  pairedDevicePrincipal,
} from '../orchestration-request-principal.js';

const makeTempDir = trackTempDirs();

function pair(
  pairing: DevicePairingService,
  name: string,
  options: { localGrant?: boolean; tailnetLogin?: string } = {},
) {
  const offer = pairing.createOffer({
    endpoint: 'https://station.example.test',
    scope: DEFAULT_GRANT_PAIRING_SCOPE,
    kind: 'device',
  });
  const base = {
    requesterPosition: 'off-box' as const,
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: name,
  };
  const request = options.tailnetLogin
    ? pairing.requestPairing({
        ...base,
        source: 'tailnet',
        requester: { provider: 'tailscale-serve', login: options.tailnetLogin },
      })
    : pairing.requestPairing(base);
  pairing.confirmRequest(
    request.requestId,
    { kind: 'presented-credential' },
    options.tailnetLogin
      ? { principalId: LOCAL_OPERATOR_PRINCIPAL_ID, kind: 'verified-ingress' }
      : undefined,
    { matchNumber: request.matchNumber, mayDeny: true },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
    ...(options.localGrant
      ? {
          locality: 'home-possession' as const,
          mintKind: 'local-grant' as const,
        }
      : {}),
  });
}

describe('pairedDevicePrincipal matches the request resolver', () => {
  function setup() {
    const homeDir = makeTempDir('paired-device-principal-');
    mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
    const pairing = new DevicePairingService({
      homeDir,
      environmentId: '44444444-4444-4444-8444-444444444444',
    });
    const resolve = createOrchestrationRequestPrincipalResolver({
      environmentSecurityService: {
        identifyDevice: (credential) => pairing.identifyDevice(credential),
      },
    });
    /** A request on the credential, stamped the way the auth middleware does. */
    const requestPrincipal = (credential: string) => {
      const raw = new Request('http://station.test/api/orchestration/sessions');
      const device = pairing.identifyDevice(credential)!;
      const locality = pairing.credentialLocality(credential);
      setRuntimeAuthenticatedRequestPrincipal(raw, {
        kind: 'credential',
        credential,
        authority: 'device-credential',
        deviceId: device.id,
        deviceKind: 'device',
        source: 'bearer',
        ...(locality ? { locality } : {}),
      });
      return resolve({ env: {}, req: { raw, header: () => undefined } });
    };
    return { pairing, requestPrincipal };
  }

  test.each([
    [
      'a local-grant desktop',
      { localGrant: true },
      LOCAL_OPERATOR_PRINCIPAL_ID,
    ],
    // RD-2 (inverted): a phone the operator approved without naming a person
    // is the operator's, narrowed by its scope. It used to act as an
    // anonymous per-device principal, which no longer exists.
    ['an unbound pairing-code phone', {}, LOCAL_OPERATOR_PRINCIPAL_ID],
    [
      'a tailnet-bound phone',
      { tailnetLogin: 'housemate@github' },
      'human:tailscale-serve:housemate@github',
    ],
  ] as const)('%s', (label, options, expected) => {
    const { pairing, requestPrincipal } = setup();
    const paired = pair(pairing, label, options);
    const fromRequest = requestPrincipal(paired.credential);
    const background = pairedDevicePrincipal(
      paired.device,
      pairing.deviceLocality(paired.device.id),
    );
    expect(background.id).toBe(fromRequest.id);
    expect(background.id).toBe(expected);
  });

  // #5869: a request a paired Station forwards arrives on its delegation
  // Device's credential. That Device never holds owner standing and is never
  // tied to a person or minted with home possession, so its requests act as
  // the Device itself, never as the operator: the Session routes' owner read
  // keeps the operator's chats from it before any hold is asked.
  test("a peer Station's delegation Device acts as itself, never as the operator", () => {
    const { pairing } = setup();
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('delegation'),
      kind: 'delegation',
    });
    const request = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Source Station',
    });
    pairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const peer = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    expect(peer.device.kind).toBe('delegation');
    expect(pairing.credentialHasOwnerStanding(peer.credential)).toBe(false);
    expect(pairing.credentialLocality(peer.credential)).toBeUndefined();
    const resolve = createOrchestrationRequestPrincipalResolver({
      environmentSecurityService: {
        identifyDevice: (credential) => pairing.identifyDevice(credential),
      },
    });
    const raw = new Request('http://station.test/api/orchestration/sessions');
    setRuntimeAuthenticatedRequestPrincipal(raw, {
      kind: 'credential',
      credential: peer.credential,
      authority: 'device-credential',
      deviceId: peer.device.id,
      deviceKind: 'delegation',
      source: 'bearer',
    });
    const principal = resolve({
      env: {},
      req: { raw, header: () => undefined },
    });
    expect(principal.id).not.toBe(LOCAL_OPERATOR_PRINCIPAL_ID);
    // RD-10: a remote Station is never a person.
    expect(principal).toMatchObject({
      id: `station:${peer.device.id}`,
      kind: 'station',
    });
    expect(principal.id).toBe(pairedDevicePrincipal(peer.device, undefined).id);
  });

  // #5869 (K6): a forwarded request could only act for a person if its
  // delegation Device carried a person binding. Station refuses to approve
  // one, even for a request made over the tailnet, and the exchanged Device
  // carries none, so forwarded requests need no hold after the owner read.
  test('a delegation Device is never tied to a person, even when requested over the tailnet', () => {
    const { pairing } = setup();
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('delegation'),
      kind: 'delegation',
    });
    const request = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Source Station',
      source: 'tailnet',
      requester: { provider: 'tailscale-serve', login: 'housemate@github' },
    });
    expect(() =>
      pairing.confirmRequest(
        request.requestId,
        { kind: 'presented-credential' },
        { principalId: LOCAL_OPERATOR_PRINCIPAL_ID, kind: 'verified-ingress' },
        { matchNumber: request.matchNumber, mayDeny: true },
      ),
    ).toThrow(expect.objectContaining({ code: 'invalid_request' }));
    pairing.confirmRequest(
      request.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const peer = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    expect(peer.device.kind).toBe('delegation');
    expect(peer.device.principalBinding).toBeUndefined();
    expect(
      pairing.identifyDevice(peer.credential)?.principalBinding,
    ).toBeUndefined();
    expect(pairedDevicePrincipal(peer.device, undefined).id).not.toBe(
      LOCAL_OPERATOR_PRINCIPAL_ID,
    );
  });
});
