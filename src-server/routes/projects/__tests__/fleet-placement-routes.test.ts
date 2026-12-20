import {
  availableRunnerSlots,
  CONTRIBUTION_PROJECTION_SCHEMA_VERSION,
  type FleetPlacementRequest,
  type FleetPlacementResult,
  type RunnerCapacitySnapshot,
} from '@kontourai/station-contracts/contribution';
import { afterEach, expect, test, vi } from 'vitest';
import { createRemoteStationForwarder } from '../../../services/remote-stations/remote-station-forwarder.js';
import { createFleetPlacementRoutes } from '../fleet-placement-routes.js';

afterEach(() => vi.unstubAllGlobals());

async function placementResponse(response: Response) {
  expect(response.status).toBe(200);
  const result = (await response.json()) as {
    success: boolean;
    data: FleetPlacementResult;
  };
  expect(result.success).toBe(true);
  return result;
}

function harness() {
  const now = Date.now();
  const input: FleetPlacementRequest = {
    projectSlug: 'local-only',
    localProjectId: 'local-id',
    portableProjectId: 'shared',
    resourceId: 'repo',
    agentId: 'review',
    model: 'writer',
    destinations: ['one', 'two', 'three', 'four'].map((environmentId) => ({
      environmentId,
      updatedAt: 2,
    })),
  };
  const settings = {
    enabled: true,
    owner: true,
    project: true,
    credential: 'fixture',
    access: true,
    ssh: false,
    discoveryLag: false,
    online: true,
    compatible: true,
  };
  const peers = {
    get: (environmentId: string) => ({
      environmentId,
      apiBase: `https://${environmentId}.test`,
      label: null,
      createdAt: 1,
      updatedAt: 2,
      scope: settings.access ? 'orchestration:operate' : 'orchestration:read',
      credential: settings.credential,
    }),
  };
  const readiness = {
    probe: vi.fn(async () => ({
      status: settings.online ? ('online' as const) : ('unconfirmed' as const),
      checkedAt: now,
      software: settings.compatible
        ? {
            version: '1.0',
            portableExecutionOffers: true,
            delegationAttemptClaims: true,
          }
        : undefined,
    })),
  };
  const connect = vi.fn();
  const forwarder = createRemoteStationForwarder({
    peers,
    readiness,
    ssh: {
      list: () =>
        settings.ssh
          ? [
              {
                profile: {
                  schemaVersion: 1,
                  id: '48dc49ac-e4ea-467b-aead-4ead1ea73246',
                  hostAlias: 'box',
                  remoteProjectPath: '/srv/project',
                  remotePort: 48101,
                  launchMode: 'attach',
                  hostIdentity: null,
                  workerProtocolVersion: null,
                  createdAt: new Date(now).toISOString(),
                  updatedAt: new Date(now).toISOString(),
                  lastConnectedAt: null,
                  name: 'SSH Box',
                  environmentId: 'one',
                  verifiedProjectPath: '/srv/project',
                  remoteHome: '/home/box',
                },
                state: { phase: 'disconnected', reason: 'stopped' },
              },
            ]
          : [],
      connect,
    },
  });
  const app = createFleetPlacementRoutes({
    peers,
    readiness,
    forwarder,
    owner: () => settings.owner,
    enabled: () => settings.enabled,
    self: () => 'sender',
    matches: () => settings.project,
    hasSsh: () => settings.ssh && !settings.discoveryLag,
  });
  function offer(
    active: number,
    draining = false,
    observedAt = now,
    maxConcurrent: number | null = 3,
  ) {
    const runnerCapacity: RunnerCapacitySnapshot = {
      active,
      draining,
      maxConcurrent,
      observedAt,
      revision: 0,
      unresolved: 0,
      available: availableRunnerSlots({ draining, maxConcurrent }, active),
    };
    return {
      schemaVersion: CONTRIBUTION_PROJECTION_SCHEMA_VERSION,
      projectedAt: new Date(now).toISOString(),
      scope: { kind: 'project', projectId: 'shared' },
      participation: 'contributing',
      sourceObservedAt: new Date(now).toISOString(),
      execution: [{ repoId: 'repo', bound: true, verifiedAt: now }],
      runnerCapacity,
      agents: [],
      inference: [],
      diagnostics: [],
    };
  }
  const answers: Record<string, unknown> = {
    one: offer(2),
    two: offer(1),
    three: offer(3),
    four: offer(0, true),
  };
  const send = vi.fn(async (url: string, _init: RequestInit) => {
    const target = new URL(url);
    const id = target.hostname.split('.')[0];
    const data =
      target.pathname === '/api/project-contributions/query'
        ? answers[id]
        : {
            environment: { id, kind: 'current' },
            targets: [
              { id: 'review', ready: true, models: [{ id: 'writer' }] },
            ],
          };
    return Response.json({ success: true, data });
  });
  vi.stubGlobal('fetch', send);
  function request(body: unknown = input) {
    return app.request('/placement', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  return { request, send, settings, input, answers, offer, readiness, connect };
}

test('checks only the requested resource and returns ordered exclusions, with least busy eligible host selected', async () => {
  const { request, send } = harness();
  const response = await request();
  expect(response.headers.get('cache-control')).toBe('no-store');
  const result = await placementResponse(response);
  expect(result.data).toMatchObject({
    recommendedId: 'two',
    candidates: [
      { environmentId: 'one', outcome: 'available' },
      { environmentId: 'two', outcome: 'available' },
      { environmentId: 'three', outcome: 'full' },
      { environmentId: 'four', outcome: 'draining' },
    ],
  });
  expect(send).toHaveBeenCalledTimes(6);
  for (const [url, init] of send.mock.calls) {
    expect(init.redirect).toBe('error');
    expect(JSON.parse(String(init.body))).toEqual(
      url.endsWith('/query?includeRunnerCapacity=1')
        ? { portableProjectId: 'shared', resourceId: 'repo' }
        : {},
    );
    expect(new Headers(init.headers).get('Authorization')).toBe(
      'Bearer fixture',
    );
  }
  expect(JSON.stringify(result)).not.toMatch(/fixture|local-only|https:/);
});

test('denies unexpected fields, duplicate or excessive destinations, missing owner and replaced Project before any probe', async () => {
  const { request, send, settings, input, readiness } = harness();
  for (const body of [
    { ...input, prompt: 'private' },
    { ...input, destinations: [] },
    { ...input, destinations: [input.destinations[0], input.destinations[0]] },
    {
      ...input,
      destinations: [
        ...input.destinations,
        { environmentId: 'five', updatedAt: 2 },
      ],
    },
  ])
    expect((await request(body)).status).toBe(400);
  settings.enabled = false;
  expect((await request()).status).toBe(404);
  settings.enabled = true;
  settings.owner = false;
  expect((await request()).status).toBe(403);
  settings.owner = true;
  settings.project = false;
  expect((await request()).status).toBe(409);
  expect(readiness.probe).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('refuses stale, unverified, unsupported and out-of-scope answers without contacting the Agent catalog', async () => {
  const { request, answers, offer, send } = harness();
  answers.one = offer(0, false, Date.now() - 60_000);
  answers.two = { ...offer(0), scope: { kind: 'project', projectId: 'other' } };
  answers.three = { ...offer(0), runnerCapacity: undefined };
  answers.four = {
    ...offer(0),
    execution: [{ repoId: 'elsewhere', bound: true, verifiedAt: Date.now() }],
  };
  expect((await placementResponse(await request())).data).toMatchObject({
    recommendedId: null,
    candidates: [
      { outcome: 'stale' },
      { outcome: 'unavailable' },
      { outcome: 'capacity-unknown' },
      { outcome: 'folder-unavailable' },
    ],
  });
  expect(send).toHaveBeenCalledTimes(4);
});

test('never starts a tunnel when SSH appears after the peer inventory was checked', async () => {
  const { request, input, send, settings, connect } = harness();
  settings.discoveryLag = true;
  settings.ssh = true;
  const response = await placementResponse(
    await request({
      ...input,
      destinations: input.destinations.slice(0, 1),
    }),
  );
  expect(response.data.recommendedId).toBeNull();
  expect(connect).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('never recommends a different Agent or substitutes a model', async () => {
  const { request, input } = harness();
  for (const [edit, reason] of [
    [{ model: 'other' }, 'model-unavailable'],
    [{ expectedDefinitionFingerprint: 'different' }, 'agent-unavailable'],
    [{ executionAgentId: 'absent' }, 'agent-unavailable'],
  ] as const) {
    const result = await placementResponse(
      await request({ ...input, ...edit }),
    );
    expect(result.data.recommendedId).toBeNull();
    expect(result.data.candidates[0].outcome).toBe(reason);
  }
});

test('skips SSH conflicts, unverified handshakes and read-only peers before sharing identifiers', async () => {
  const { request, settings, send } = harness();
  settings.ssh = true;
  expect(
    (await placementResponse(await request())).data.candidates[0].outcome,
  ).toBe('connection-changed');
  settings.ssh = false;
  settings.online = false;
  expect(
    (await placementResponse(await request())).data.candidates[0].outcome,
  ).toBe('offline');
  settings.online = true;
  settings.access = false;
  expect(
    (await placementResponse(await request())).data.candidates[0].outcome,
  ).toBe('access-denied');
  expect(send).not.toHaveBeenCalled();
});

test.each(['owner', 'credential', 'project'] as const)(
  'drops results after a %s change in flight',
  async (key) => {
    const { request, settings, send } = harness();
    send.mockImplementationOnce(async () => {
      if (key === 'credential') settings.credential = 'replacement';
      else settings[key] = false;
      return Response.json({ success: false, error: 'private diagnostic' });
    });
    const response = await request();
    expect(response.status).toBe(404);
    expect(await response.text()).not.toMatch(/private|candidate|replacement/);
  },
);

test('uses a fresh live resolution for a compatibility checkout without inventing a binding observation', async () => {
  const { request, answers, offer, input } = harness();
  answers.one = {
    ...offer(0),
    sourceObservedAt: null,
    execution: [{ repoId: 'repo', bound: true, verifiedAt: null }],
  };
  const check = () =>
    request({ ...input, destinations: input.destinations.slice(0, 1) });
  expect((await placementResponse(await check())).data.recommendedId).toBe(
    'one',
  );
  answers.one = {
    ...offer(0),
    sourceObservedAt: null,
    execution: [{ repoId: 'repo', bound: false, verifiedAt: null }],
    runnerCapacity: undefined,
  };
  expect(
    (await placementResponse(await check())).data.recommendedId,
  ).toBeNull();
});

test('requires fresh, complete execution capabilities before sharing Project identifiers', async () => {
  const { settings, send, readiness, request } = harness();
  settings.compatible = false;
  const result = await placementResponse(await request());
  expect(readiness.probe).toHaveBeenCalledWith(expect.anything(), {
    refresh: true,
  });
  expect(send).not.toHaveBeenCalled();
  expect(result.data.recommendedId).toBeNull();
  expect(result.data.candidates.map((row) => row.outcome)).toEqual(
    Array(4).fill('unavailable'),
  );
});
