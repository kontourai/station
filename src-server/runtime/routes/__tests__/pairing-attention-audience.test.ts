import type {
  AttentionProjection,
  DevicePairingAttentionItem,
} from '@kontourai/station-contracts/attention';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { DEVICE_WITHOUT_HOST_SHELL } from '../../../__test-utils__/owner-standing.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createAttentionRoutes } from '../../../routes/orchestration/attention.js';
import {
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { AttentionProjectionService } from '../../../services/projects/attention-projection.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
} from '../../../utils/internal-api-token.js';
import { runtimeAttentionRouteOptions } from '../runtime-attention-route-options.js';

/**
 * Who sees what a device asking for access is called (#5774, station-16.2).
 * Driven through the real `/api/attention` route, the real viewer predicate
 * and the real pairing service, with each viewer's credential set on the
 * request the way the HTTP boundary sets it. The Station page lists these
 * requests, so the audience is decided in the projection, not in the page.
 */
const ENDPOINT = 'https://station.example.test';
const REQUESTER = 'Casey’s iPhone';
const makeTempDir = trackTempDirs();

async function harness(kind: 'device' | 'delegation' = 'device') {
  const security = new EnvironmentSecurityService({
    homeDir: makeTempDir('station-pairing-attention-'),
  });
  const { credential: operatorCredential } = await security.initialize();
  const pairing = security.devicePairing;

  function pair(
    name: string,
    scope: string,
    requester?: { provider: 'tailscale-serve'; login: string },
  ) {
    const offer = pairing.createOffer({ endpoint: ENDPOINT, scope });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: name,
      ...(requester
        ? { source: 'tailnet' as const, requester }
        : { source: 'pairing-code' as const }),
      requesterPosition: requester
        ? ('off-box' as const)
        : ('unproven' as const),
    });
    const person = requester
      ? humanPrincipal(requester.provider, requester.login, name)
      : undefined;
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      person ? { principalId: person.id } : undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const granted = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    return { ...granted, person };
  }

  const approver = pair('Approver phone', DEVICE_WITHOUT_HOST_SHELL);
  pairing.setDeviceScope(
    approver.device.id,
    ['orchestration:read', 'orchestration:operate', 'access:approve'],
    { kind: 'presented-credential' },
  );
  const memberDevice = pair('Member laptop', DEVICE_WITHOUT_HOST_SHELL, {
    provider: 'tailscale-serve',
    login: 'member@example.test',
  });
  await security.assignGroup(memberDevice.person!.id, 'member');
  const viewers = {
    operator: { credential: operatorCredential, operator: true },
    approver: { credential: approver.credential, operator: false },
    pairedNonOperator: {
      credential: pair('Guest tablet', DEVICE_WITHOUT_HOST_SHELL).credential,
      operator: false,
    },
    member: { credential: memberDevice.credential, operator: false },
    limitedBrowser: {
      credential: pair('Read-only browser', 'orchestration:read').credential,
      operator: false,
    },
  };

  // The request every viewer is asked about: a device nobody has approved.
  const offer = pairing.createOffer({
    endpoint: ENDPOINT,
    scope: DEVICE_WITHOUT_HOST_SHELL,
    kind,
  });
  pairing.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: REQUESTER,
    source: 'pairing-code',
    requesterPosition: 'unproven',
  });

  const projection = new AttentionProjectionService(
    { list: () => [] } as never,
    { listSessionReadModel: async () => [] } as never,
    { getRunConsole: async () => ({ gates: [] }) } as never,
    undefined,
    undefined,
    undefined,
    () => pairing,
  );

  /** What `GET /api/attention` returns to the holder of `credential`. */
  async function readAs(credential: string, operatorSession = false) {
    const principal = security.verifyOperatorCredential(credential)
      ? ({
          kind: 'credential',
          credential,
          authority: 'operator-credential',
          source: 'bearer',
        } satisfies RuntimeAuthenticatedRequestPrincipal)
      : ({
          kind: 'credential',
          credential,
          authority: 'device-credential',
          deviceId: pairing.identifyDevice(credential)!.id,
          deviceKind: 'device',
          source: 'bearer',
        } satisfies RuntimeAuthenticatedRequestPrincipal);
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principal);
      await next();
    });
    app.route(
      '/api/attention',
      createAttentionRoutes(
        projection,
        runtimeAttentionRouteOptions({
          readableProjectSlugs: async () => new Set(),
          isProjectMemberCaller: async () => false,
          readAuthorityForRequest: () =>
            sessionReadAuthorityFromRequest('default', undefined, undefined),
          resolvePrincipal: () => ({ id: LOCAL_OPERATOR_PRINCIPAL_ID }),
          security,
          stationControlDispatchScope: undefined,
          operatorSessionCurrent: () => operatorSession,
        }),
      ),
    );
    const response = await app.request('/api/attention', {
      headers: { [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken() },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: AttentionProjection };
    return {
      raw: JSON.stringify(body),
      items: body.data.items.filter(
        (item): item is DevicePairingAttentionItem =>
          item.kind === 'device-pairing',
      ),
    };
  }

  return { viewers, readAs };
}

describe('device pairing requests on the attention read (#5774)', () => {
  test.each(['operator', 'approver'] as const)(
    '%s, who can decide the request, sees the device and what it asks for',
    async (who) => {
      const { viewers, readAs } = await harness();

      const { items } = await readAs(viewers[who].credential);

      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        deviceName: REQUESTER,
        viewerCanDecide: true,
        requestedScope: DEVICE_WITHOUT_HOST_SHELL,
      });
    },
  );

  /**
   * A client built before the delegation scope had its own field reads
   * `requestedScope` as a list the approver may untick, and the approve route
   * refuses a scope override for a delegation. So the field an old client edits
   * is never sent for a delegation, and the scope to describe travels in a field
   * that client does not know.
   */
  test('an ordinary request carries an editable scope and no delegation scope', async () => {
    const { viewers, readAs } = await harness('device');

    const { items } = await readAs(viewers.operator.credential);

    expect(items[0]).toMatchObject({
      requestKind: 'device',
      deviceOwner: 'operator',
      requestedScope: DEVICE_WITHOUT_HOST_SHELL,
    });
    expect(items[0]).not.toHaveProperty('requesterLogin');
    expect(items[0]).not.toHaveProperty('delegationScope');
  });

  test.each(['operator', 'approver'] as const)(
    'a delegation shown to %s carries its scope to describe, and no scope an older client could edit',
    async (who) => {
      const { viewers, readAs } = await harness('delegation');

      const { items } = await readAs(viewers[who].credential);

      expect(items[0]).toMatchObject({
        requestKind: 'delegation',
        viewerCanDecide: true,
        delegationScope: DEVICE_WITHOUT_HOST_SHELL,
      });
      expect(items[0]).not.toHaveProperty('requestedScope');
    },
  );

  test('a delegation is not described to a viewer who cannot decide it', async () => {
    const { viewers, readAs } = await harness('delegation');

    const { items, raw } = await readAs(viewers.pairedNonOperator.credential);

    expect(items[0]).toMatchObject({ viewerCanDecide: false });
    expect(items[0]).not.toHaveProperty('delegationScope');
    expect(items[0]).not.toHaveProperty('requestedScope');
    expect(raw).not.toContain(DEVICE_WITHOUT_HOST_SHELL);
  });

  test('a paired browser holding a current operator session decides through the passkey, so it sees the request', async () => {
    const { viewers, readAs } = await harness();

    const { items } = await readAs(viewers.pairedNonOperator.credential, true);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      deviceName: REQUESTER,
      viewerCanDecide: true,
    });
  });

  test.each(['pairedNonOperator', 'member', 'limitedBrowser'] as const)(
    '%s, who cannot decide it, is told one is waiting but never whose or what it asks for',
    async (who) => {
      const { viewers, readAs } = await harness();

      const { items, raw } = await readAs(viewers[who].credential);

      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        deviceName: 'A device',
        viewerCanDecide: false,
        body: 'A device is waiting for approval on this Station.',
      });
      expect(items[0]).not.toHaveProperty('requestedScope');
      expect(items[0]).not.toHaveProperty('deviceOwner');
      expect(raw).not.toContain('Casey');
      expect(raw).not.toContain('iPhone');
    },
  );
});
