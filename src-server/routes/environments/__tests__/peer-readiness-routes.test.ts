import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  isLeafScopeDeclared,
  requiredPairingScope,
} from '../../../security/pairing-route-scopes.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { PeerCredentialStore } from '../../../services/peers/peer-credential-store.js';
import { PeerReadinessService } from '../../../services/peers/peer-readiness-service.js';
import { createLogger } from '../../../utils/logger.js';
import { createPeerCredentialRoutes } from '../peer-credential-routes.js';
import { createPeerReadinessRoutes } from '../peer-readiness-routes.js';

const temp = trackTempDirs();

async function setup() {
  const home = temp('station-fleet-check-');
  const store = new PeerCredentialStore(home);
  const previews = new FeaturePreviewRegistry(
    home,
    createLogger({ name: 'fleet-check-test', level: 'error' }),
  );
  const enable = (on = true) =>
    previews.setEnabled('station-fleet-dashboard', on);
  const peer = await store.upsert({
    apiBase: 'https://studio.test',
    environmentId: 'studio',
    label: 'Studio',
    scope: 'orchestration:read',
    credential: 'saved-studio-peer-credential-12345',
  });
  const state = { current: true, identity: peer.environmentId };
  const fetch = vi.fn(
    async (_url: Parameters<typeof globalThis.fetch>[0], _init?: RequestInit) =>
      Response.json({ schemaVersion: 1, environmentId: state.identity }),
  );
  const readiness = new PeerReadinessService({
    fetch,
    concurrency: 1,
    now: () => 123,
  });
  const app = createPeerReadinessRoutes({
    store,
    readiness,
    current: () => state.current,
    preview: previews.stationFleet,
  });
  const list = createPeerCredentialRoutes(
    store,
    undefined,
    undefined,
    undefined,
    readiness,
  );
  const query = new URLSearchParams({
    environmentId: peer.environmentId,
    updatedAt: String(peer.updatedAt),
  });
  const check = () =>
    app.request(`/readiness?${query}`, {
      headers: {
        Authorization: 'Bearer source-device',
        Cookie: 'source-cookie=secret',
      },
    });
  return { store, peer, fetch, state, enable, query, check, list, readiness };
}

test('Fleet uses the existing peer inventory permission and refuses a disabled preview before probing', async () => {
  const path = '/api/environments/peers/readiness';
  expect(isLeafScopeDeclared('GET', path)).toBe(true);
  expect(requiredPairingScope('GET', path)).toBe('access:manage');
  const f = await setup();
  const disabled = await f.check();
  expect(disabled.status).toBe(404);
  expect(await disabled.json()).toMatchObject({
    code: 'feature_preview_disabled',
    previewId: 'station-fleet-dashboard',
  });
  await f.enable();
  f.state.current = false;
  expect((await f.check()).status).toBe(403);
  expect(f.fetch).not.toHaveBeenCalled();
});

test('Check connection bypasses a warm positive answer and corrects the inventory without sending credentials', async () => {
  const f = await setup();
  await f.enable();
  expect((await f.readiness.probe(f.peer)).status).toBe('online');
  f.state.identity = 'other';
  const response = await f.check();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const readiness = {
    status: 'unconfirmed',
    reason: 'identity-mismatch',
    checkedAt: 123,
  };
  expect(await response.json()).toEqual({
    success: true,
    data: {
      environmentId: 'studio',
      updatedAt: f.peer.updatedAt,
      apiBase: f.peer.apiBase,
      readiness,
    },
  });
  expect(await (await f.list.request('/')).json()).toEqual({
    success: true,
    data: [{ ...f.peer, readiness }],
  });
  expect(f.fetch).toHaveBeenCalledTimes(2);
  for (const [url, init] of f.fetch.mock.calls) {
    expect(url).toBe('https://studio.test/.well-known/station/v1');
    expect(init?.redirect).toBe('error');
    const headers = new Headers(init?.headers);
    expect(headers.has('authorization')).toBe(false);
    expect(headers.has('cookie')).toBe(false);
  }
});

test('checks only the observed, saved peer and accepts no caller address', async () => {
  const f = await setup();
  await f.enable();
  f.query.append('apiBase', 'https://caller.example');
  expect((await f.check()).status).toBe(400);
  f.query.delete('apiBase');
  f.query.set('updatedAt', '0');
  expect((await f.check()).status).toBe(409);
  f.query.set('environmentId', 'unknown');
  expect((await f.check()).status).toBe(409);
  expect(f.fetch).not.toHaveBeenCalled();
});

test.each([
  ['removed', 409],
  ['disabled', 404],
  ['revoked', 403],
] as const)(
  'a peer answer is withheld after the connection or access is %s',
  async (change, status) => {
    const f = await setup();
    await f.enable();
    f.fetch.mockImplementationOnce(async () => {
      if (change === 'removed') await f.store.remove(f.peer.environmentId);
      if (change === 'revoked') f.state.current = false;
      if (change === 'disabled') await f.enable(false);
      return Response.json({ schemaVersion: 1, environmentId: 'studio' });
    });
    const response = await f.check();
    expect(f.fetch).toHaveBeenCalledOnce();
    expect(response.status).toBe(status);
    expect(await response.json()).not.toHaveProperty('data');
  },
);

test('a busy sender distinguishes a saturated probe pool from an offline peer', async () => {
  const f = await setup();
  await f.enable();
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.fetch.mockImplementationOnce(async () => {
    await hold;
    return Response.json({ schemaVersion: 1, environmentId: 'other' });
  });
  const running = f.readiness.probe({
    apiBase: 'https://other.test',
    environmentId: 'other',
  });
  try {
    const response = await f.check();
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('3');
    expect(f.fetch).toHaveBeenCalledOnce();
  } finally {
    release();
    await running;
  }
  expect((await f.check()).status).toBe(200);
});
