import type {
  HostResourceSnapshot,
  MachineLoad,
} from '@kontourai/station-contracts/system-status';
import { describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import {
  bindRuntimeLocalOperator,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { createStationStorageProbe } from '../../../services/infra/station-storage.js';
import { createResourcePostureRoutes } from '../resource-posture-routes.js';

// archive#3089: proves the route half of "route -> query -> rendered state"
// — the SDK-side half (`packages/sdk/src/__tests__/resourcePosture.test.ts`)
// and the UI-side half
// (`src-ui/src/__tests__/SystemTab.test.tsx`) both consume
// this exact response envelope, so a change to this shape that isn't
// reflected there is the seam these three tests together are meant to catch.
describe('GET /resource-posture', () => {
  test('reads the exact posture object the shared probe observed, unmodified', async () => {
    const posture = {
      kind: 'critical' as const,
      busyPercent: 97,
      cpuCount: 8,
      sampledAt: 12345,
      sampleMs: 500,
      thresholdPercent: 95,
      criticalThresholdPercent: 95,
      source: 'test-probe',
    };
    const app = createResourcePostureRoutes({
      resourcePosture: { observe: async () => posture },
    });

    const response = await app.request('/resource-posture');
    expect(response.status).toBe(200);
    const body = await readJson<{ success: boolean; data: typeof posture }>(
      response,
    );
    expect(body).toMatchObject({ success: true, data: posture });
  });

  test('reports healthy posture the same way — the route never filters by kind', async () => {
    const posture = {
      kind: 'healthy' as const,
      busyPercent: 12,
      cpuCount: 8,
      sampledAt: 12345,
      sampleMs: 500,
      thresholdPercent: 85,
      criticalThresholdPercent: 95,
      source: 'test-probe',
    };
    const app = createResourcePostureRoutes({
      resourcePosture: { observe: async () => posture },
    });

    const body = await readJson<{ success: boolean; data: typeof posture }>(
      await app.request('/resource-posture'),
    );
    expect(body).toMatchObject({ success: true, data: posture });
  });

  test('degrades to 503 rather than fabricating a healthy reading when no probe is wired', async () => {
    const app = createResourcePostureRoutes({});

    const response = await app.request('/resource-posture');
    expect(response.status).toBe(503);
    const body = await readJson<{ success: boolean; error: string }>(response);
    expect(body.success).toBe(false);
  });
});

function diagnostics(
  stationStorage?: ReturnType<typeof createStationStorageProbe>,
) {
  return createResourcePostureRoutes({
    stationStorage,
    resourcePosture: {
      observe: async () => ({
        kind: 'unavailable',
        cpuCount: 0,
        sampledAt: null,
        sampleMs: null,
        thresholdPercent: 85,
        criticalThresholdPercent: 95,
        source: 'test',
      }),
    },
  });
}

test('resource diagnostics describe the answering process and host memory', async () => {
  const app = diagnostics();
  const response = await app.request('/resource-posture');
  const body = await readJson<{
    success: boolean;
    data: { busyPercent?: number; resources: HostResourceSnapshot };
  }>(response);
  expect(body.data.busyPercent).toBeUndefined();
  expect(body.data.resources.process.pid).toBe(process.pid);
  expect(body.data.resources.process.rssBytes).toBeGreaterThan(0);
  expect(body.data.resources.process.heapTotalBytes).toBeGreaterThanOrEqual(
    body.data.resources.process.heapUsedBytes,
  );
  expect(body.data.resources.memory.totalBytes).toBeGreaterThan(0);
  expect(body.data.resources.memory.freeBytes).toBeGreaterThanOrEqual(0);
});

async function readResources(
  app: ReturnType<typeof diagnostics>,
  owner = true,
) {
  const request = new Request('http://station.test/resource-posture');
  setRuntimeAuthenticatedRequestPrincipal(request, {
    credential: 'test',
    authority: owner ? 'operator-credential' : 'device-credential',
    source: 'bearer',
  });
  const response = await app.fetch(request);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return (
    await readJson<{ data: { resources: HostResourceSnapshot } }>(response)
  ).data.resources;
}

test('only the personal operator with Fleet enabled reads available blocks on the Station volume', async () => {
  let enabled = false;
  const read = vi.fn(async () => ({ blocks: 128, bavail: 32, bsize: 4096 }));
  const app = diagnostics(
    createStationStorageProbe(
      '/private/station',
      {
        select: (branches) =>
          enabled ? branches.enabled() : branches.disabled(),
      },
      read,
    ),
  );
  expect((await readResources(app)).storage).toBeUndefined();
  enabled = true;
  expect((await readResources(app, false)).storage).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  const resources = await readResources(app);
  expect(read).toHaveBeenCalledWith('/private/station');
  expect(resources.storage).toEqual({
    totalBytes: 524288,
    availableBytes: 131072,
  });
  expect(JSON.stringify(resources)).not.toContain('/private/station');
});

test('a missing volume or invalid reading leaves the other diagnostics intact', async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error('/private/home'))
    .mockResolvedValueOnce({ blocks: 0, bavail: 1, bsize: 4096 });
  const app = diagnostics(
    createStationStorageProbe(
      '/private/home',
      {
        select: (branches) => branches.enabled(),
      },
      read,
    ),
  );
  for (const _ of [1, 2]) {
    const resources = await readResources(app);
    expect(resources.storage).toBeUndefined();
    expect(resources.memory.totalBytes).toBeGreaterThan(0);
  }
  expect(read).toHaveBeenCalledTimes(2);
});

test('a stalled mount cannot accumulate probes or hold up diagnostics', async () => {
  const read = vi.fn(() => new Promise<never>(() => {}));
  const app = diagnostics(
    createStationStorageProbe(
      '/private/home',
      {
        select: (branches) => branches.enabled(),
      },
      read,
    ),
  );
  const results = await Promise.all([readResources(app), readResources(app)]);
  for (const resources of results) expect(resources.storage).toBeUndefined();
  expect(read).toHaveBeenCalledOnce();
});

test('the production sampler reads the actual volume containing the requested home', async () => {
  const app = diagnostics(
    createStationStorageProbe(import.meta.dirname, {
      select: (branches) => branches.enabled(),
    }),
  );
  const resources = await readResources(app);
  expect(resources.storage?.totalBytes).toBeGreaterThan(0);
  expect(resources.storage?.availableBytes).toBeGreaterThanOrEqual(0);
});

const load: MachineLoad = {
  sampledAt: 5,
  cpu: { level: 'fine', busyPercent: 12, cpuCount: 8 },
  storage: { level: 'elevated', totalBytes: 1_000, availableBytes: 100 },
};

test('a connected Station reads the load only while its owner shares it, and no diagnostics', async () => {
  const connection = { sharesMachineLoad: false };
  let connected = true;
  const observe = vi.fn(async () => load);
  const app = createResourcePostureRoutes({
    machineLoad: { observe },
    connectedStation: () => (connected ? connection : undefined),
    resourcePosture: {
      observe: async () => {
        throw new Error('A connected Station must not reach the diagnostics');
      },
    },
  });
  const refused = await app.request('/machine-load');
  expect(refused.status).toBe(403);
  expect(refused.headers.get('cache-control')).toBe('no-store');
  expect(await refused.json()).toMatchObject({
    code: 'machine_load_not_shared',
  });
  expect(observe).not.toHaveBeenCalled();

  connection.sharesMachineLoad = true;
  expect(await (await app.request('/machine-load')).json()).toEqual({
    success: true,
    data: load,
  });

  // Turned off while the machine was being read.
  observe.mockImplementationOnce(async () => {
    connection.sharesMachineLoad = false;
    return load;
  });
  expect((await app.request('/machine-load')).status).toBe(403);
  connection.sharesMachineLoad = true;
  expect((await app.request('/resource-posture')).status).toBe(403);

  // The route is for connected Stations. People read the diagnostics.
  connected = false;
  expect((await app.request('/machine-load')).status).toBe(403);
});

test.each([
  ['the owner', true],
  ['another person', false],
])('%s sees disk space in the load: %s', async (_who, owner) => {
  const app = createResourcePostureRoutes({
    machineLoad: { observe: async () => load },
    resourcePosture: {
      observe: async () => ({
        kind: 'unavailable',
        cpuCount: 0,
        sampledAt: null,
        sampleMs: null,
        thresholdPercent: 85,
        criticalThresholdPercent: 95,
        source: 'test',
      }),
    },
  });
  const request = new Request('http://station.test/resource-posture');
  setRuntimeAuthenticatedRequestPrincipal(request, {
    credential: 'phone',
    authority: 'device-credential',
    source: 'bearer',
    ...(owner ? { standing: 'owner-device' as const } : {}),
  });
  bindRuntimeLocalOperator(request);
  const { data } = await readJson<{
    data: { resources: HostResourceSnapshot };
  }>(await app.fetch(request));
  expect(data.resources.load?.cpu).toEqual(load.cpu);
  expect(data.resources.load?.storage).toEqual(
    owner ? load.storage : undefined,
  );
});
