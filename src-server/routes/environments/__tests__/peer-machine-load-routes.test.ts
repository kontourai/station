import { STATION_COMPAT_PROTOCOL_VERSION } from '@kontourai/station-contracts/environment-security';
import type { MachineLoad } from '@kontourai/station-contracts/system-status';
import { expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  isLeafScopeDeclared,
  requiredPairingScope,
} from '../../../security/pairing-route-scopes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { PeerCredentialStore } from '../../../services/peers/peer-credential-store.js';
import { PeerMachineLoadService } from '../../../services/peers/peer-machine-load-service.js';
import { PeerReadinessService } from '../../../services/peers/peer-readiness-service.js';
import { createLogger } from '../../../utils/logger.js';
import { createPeerMachineLoadRoutes } from '../peer-machine-load-routes.js';

const temp = trackTempDirs();
const CREDENTIAL = 'saved-studio-peer-credential-12345';
const load: MachineLoad = {
  sampledAt: 5,
  cpu: { level: 'fine', busyPercent: 12, cpuCount: 8 },
  storage: { level: 'elevated', totalBytes: 1_000, availableBytes: 100 },
};

async function setup() {
  const home = temp('station-peer-load-');
  const store = new PeerCredentialStore(home);
  const previews = new FeaturePreviewRegistry(
    home,
    createLogger({ name: 'peer-load-test', level: 'error' }),
  );
  const enable = (on = true) =>
    previews.setEnabled('station-fleet-dashboard', on);
  await enable();
  const peer = await store.upsert({
    apiBase: 'https://studio.test',
    environmentId: 'studio',
    label: 'Studio',
    scope: 'orchestration:read',
    credential: CREDENTIAL,
  });
  const state = { current: true, identity: 'studio', capable: true };
  let now = 1_000;
  const answer = vi.fn(
    async (): Promise<Response> => Response.json({ success: true, data: load }),
  );
  const fetch = vi.fn(
    async (url: Parameters<typeof globalThis.fetch>[0], _init?: RequestInit) =>
      String(url).endsWith('/.well-known/station/v1')
        ? Response.json({
            schemaVersion: 1,
            environmentId: state.identity,
            authentication: { scheme: 'bearer', protocolVersion: 1 },
            transports: { http: 1, sse: 1, websocket: 1 },
            compatibility: {
              serverVersion: '1.2.3',
              protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
              minClientProtocol: 1,
            },
            capabilities: { machineLoad: state.capable },
          })
        : answer(),
  );
  const readiness = new PeerReadinessService({ fetch, now: () => now });
  const app = createPeerMachineLoadRoutes({
    store,
    load: new PeerMachineLoadService({ readiness, fetch, now: () => now }),
    current: () => state.current,
    preview: previews.stationFleet,
  });
  const query = new URLSearchParams({
    environmentId: peer.environmentId,
    updatedAt: String(peer.updatedAt),
  });
  const read = () => {
    const request = new Request(
      `http://station.test/machine-load?${query.toString()}`,
      { headers: { Cookie: 'viewer-cookie=secret' } },
    );
    setRuntimeAuthenticatedRequestPrincipal(request, {
      credential: 'viewer',
      authority: 'operator-credential',
      source: 'bearer',
    });
    return app.fetch(request);
  };
  const data = async () =>
    (await readJson<{ data: unknown }>(await read())).data;
  const loadCalls = () =>
    fetch.mock.calls.filter(([url]) =>
      String(url).endsWith('/api/system/machine-load'),
    );
  return {
    store,
    peer,
    fetch,
    answer,
    state,
    enable,
    query,
    read,
    data,
    loadCalls,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

test('reads a shared load with the saved credential only, and shares it between viewers', async () => {
  const path = '/api/environments/peers/machine-load';
  expect(isLeafScopeDeclared('GET', path)).toBe(true);
  expect(requiredPairingScope('GET', path)).toBe('access:manage');
  const f = await setup();
  const response = await f.read();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const text = await response.text();
  expect(JSON.parse(text)).toEqual({
    success: true,
    data: { state: 'shared', load },
  });
  expect(text).not.toContain(CREDENTIAL);
  await f.read();
  expect(f.loadCalls()).toHaveLength(1);
  const [url, init] = f.loadCalls()[0]!;
  expect(url).toBe('https://studio.test/api/system/machine-load');
  expect(init?.redirect).toBe('error');
  const headers = new Headers(init?.headers);
  expect(headers.get('authorization')).toBe(`Bearer ${CREDENTIAL}`);
  expect(headers.has('cookie')).toBe(false);
  f.tick(5_001);
  await f.read();
  expect(f.loadCalls()).toHaveLength(2);
});

test('says when the owner has not shared it, and when that Station is too old', async () => {
  const f = await setup();
  f.answer.mockResolvedValueOnce(
    Response.json({ success: false }, { status: 403 }),
  );
  expect(await f.data()).toEqual({ state: 'not-shared' });
  // Turned on a moment later, it shows at once.
  expect(await f.data()).toEqual({ state: 'shared', load });
  const older = await setup();
  older.state.capable = false;
  expect(await older.data()).toEqual({ state: 'unsupported' });
  expect(older.loadCalls()).toHaveLength(0);
});

test('never presents the credential to a different Station at the saved address', async () => {
  const f = await setup();
  f.state.identity = 'someone-else';
  expect(await f.data()).toEqual({ state: 'unavailable' });
  expect(f.loadCalls()).toHaveLength(0);
});

test.each([
  ['a server error', () => Response.json({}, { status: 500 })],
  ['no readable resource', () => Response.json({ success: true, data: {} })],
  ['something that is not JSON', () => new Response('<html>')],
  ['an oversized answer', () => new Response('x'.repeat(5_000))],
])('%s is unavailable, not a reading', async (_label, answer) => {
  const f = await setup();
  f.answer.mockResolvedValueOnce(answer());
  expect(await f.data()).toEqual({ state: 'unavailable' });
});

test('a caller names a saved connection, never an address', async () => {
  const f = await setup();
  f.query.append('apiBase', 'https://caller.example');
  expect((await f.read()).status).toBe(400);
  f.query.delete('apiBase');
  f.query.set('updatedAt', '0');
  expect((await f.read()).status).toBe(409);
  expect(f.fetch).not.toHaveBeenCalled();
});

test.each([
  ['removed', 409],
  ['disabled', 404],
  ['revoked', 403],
] as const)(
  'an answer is withheld after the connection or access is %s',
  async (change, status) => {
    const f = await setup();
    f.answer.mockImplementationOnce(async () => {
      if (change === 'removed') await f.store.remove(f.peer.environmentId);
      if (change === 'revoked') f.state.current = false;
      if (change === 'disabled') await f.enable(false);
      return Response.json({ success: true, data: load });
    });
    const response = await f.read();
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain('busyPercent');
  },
);
