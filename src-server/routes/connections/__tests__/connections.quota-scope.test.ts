import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { ConnectionQuotaResult } from '@kontourai/station-contracts/connection-quota';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  PAIRING_SCOPE_PRESETS,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import { expect, test, vi } from 'vitest';
import { peerChatRuntime } from '../../../__test-utils__/peer-chat-runtime.js';
import { installAccountBoundDeviceGate } from '../../../runtime/bootstrap/account-bound-device-gate.js';
import { isRuntimeRequestPrincipalCurrent } from '../../../security/runtime-request-security.js';
import { createConnectionServiceForTest } from '../../../services/connections/__tests__/connection-service-test-helper.js';
import { deploymentAccountPrincipal } from '../../../services/identity/deployment-authentication-service.js';
import { createConnectionRoutes } from '../connections.js';

const quotaPath = '/api/connections/codex/quota';
const when = '2026-09-04T00:00:00.000Z';
const snapshot: ConnectionQuotaResult = {
  kind: 'snapshot',
  snapshot: {
    connectionId: 'codex',
    provider: 'codex',
    accountScope: 'profile',
    observedAt: when,
    source: 'provider-reported',
    plan: { observedAt: when, value: { type: 'fixture-plan' } },
    windows: [{ id: 'primary', usedPercent: 42, observedAt: when }],
    credits: {
      observedAt: when,
      value: { hasCredits: true, unlimited: false, balance: '10' },
    },
  },
};

async function fixture() {
  const runtime = await peerChatRuntime();
  const { app, security } = runtime;
  const manager = runtime.pair(DEFAULT_GRANT_PAIRING_SCOPE);
  const reader = runtime.pair(pairingScopePresetString('read-only'));
  const accountDevice = runtime.pair(DEFAULT_GRANT_PAIRING_SCOPE);
  const identify = security.identifyDevice.bind(security);
  const accountBinding = {
    kind: 'account' as const,
    issuer: 'https://accounts.example.test',
    subject: 'fixture-member',
    displayName: 'Fixture member',
    approvedAt: Date.parse(when),
    approvalId: 'fixture-approval',
    approvedBy: 'fixture-owner',
  };
  const account = deploymentAccountPrincipal(
    accountBinding.issuer,
    accountBinding.subject,
    accountBinding.displayName,
  );
  vi.spyOn(security, 'identifyDevice').mockImplementation((credential) => {
    const device = identify(credential);
    return credential === accountDevice.credential && device
      ? { ...device, principalBinding: accountBinding }
      : device;
  });
  const isAccountRequest = (request: Request) =>
    request.headers.get('Authorization') ===
    `Bearer ${accountDevice.credential}`;
  installAccountBoundDeviceGate(app, {
    identifyDevice: (credential) => security.identifyDevice(credential),
    identifyIngress: () => null,
    deploymentAuthentication: {
      service: {
        hasCredential: isAccountRequest,
        current: (request) =>
          isAccountRequest(request)
            ? { kind: 'authenticated', principal: account }
            : { kind: 'absent' },
        resolvePrincipal: (request) =>
          isAccountRequest(request) ? account : undefined,
      },
    },
  });
  const readQuotaSnapshot = vi.fn(async () => snapshot);
  const service = createConnectionServiceForTest(
    { listProviderConnections: () => [] },
    () => [
      {
        provider: 'codex',
        metadata: {
          engineId: 'codex',
          displayName: 'Fixture engine',
          capabilities: ['agent-runtime'],
          builtin: true,
        },
        getPrerequisites: async () => [],
        readQuotaSnapshot,
      },
    ],
    async () => [],
    () => ({ connections: [] }),
    async (): Promise<Partial<AppConfig>> => ({
      agentConnections: { codex: { enabled: true } },
    }),
    vi.fn(),
    undefined,
    undefined,
    [],
    undefined,
    {
      load: async () => ({
        version: 2,
        revision: 0,
        engineConnections: [{ id: engineConnectionId('codex') }],
        defaultAgents: [{ id: agentId('station'), kind: 'station' }],
      }),
    },
  );
  app.route(
    '/api/connections',
    createConnectionRoutes(service, {
      requestCurrent: (request) =>
        isRuntimeRequestPrincipalCurrent(request, security),
    }),
  );
  return {
    ...runtime,
    manager,
    reader,
    accountDevice,
    readQuotaSnapshot,
    service,
  };
}

test('read-only scope receives a refusal before the quota adapter is called', async () => {
  const f = await fixture();
  const response = await f.call(quotaPath, f.reader.credential);
  expect({
    status: response.status,
    reads: f.readQuotaSnapshot.mock.calls.length,
    body: await response.json(),
  }).toMatchObject({
    status: 403,
    reads: 0,
    body: { error: { code: 'insufficient_scope' } },
  });
});

test('the quota handler rechecks authority before calling the adapter', async () => {
  const { service, readQuotaSnapshot } = await fixture();
  const routes = createConnectionRoutes(service, {
    requestCurrent: () => false,
  });
  const response = await routes.request('/codex/quota');
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    error: { code: 'insufficient_scope' },
  });
  expect(readQuotaSnapshot).not.toHaveBeenCalled();
});

test('a current access manager receives the quota snapshot', async () => {
  const f = await fixture();
  const response = await f.call(quotaPath, f.manager.credential);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(snapshot);
  expect(f.readQuotaSnapshot).toHaveBeenCalledOnce();
});

test('a scope downgrade during the quota read withholds the result', async () => {
  const f = await fixture();
  f.readQuotaSnapshot.mockImplementationOnce(async () => {
    f.security.devicePairing.setDeviceScope(
      f.manager.device.id,
      PAIRING_SCOPE_PRESETS['read-only'],
      { kind: 'presented-credential' },
    );
    return snapshot;
  });
  const response = await f.call(quotaPath, f.manager.credential);
  expect(f.readQuotaSnapshot).toHaveBeenCalledOnce();
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    error: { code: 'insufficient_scope' },
  });
});

test('the account-bound device gate still refuses the quota route', async () => {
  const f = await fixture();
  const response = await f.call(quotaPath, f.accountDevice.credential);
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    error: { code: 'account_bound_device_route_forbidden' },
  });
  expect(f.readQuotaSnapshot).not.toHaveBeenCalled();
});
