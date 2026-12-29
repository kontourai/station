import { isWellFormedContributionProjection } from '@kontourai/station-contracts/contribution';
import { describe, expect, test, vi } from 'vitest';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import {
  createProjectContributionRoutes,
  delegationContributionQueryAuthorized,
} from '../project-contribution-routes.js';

const QUERY_BODY = { portableProjectId: 'prj_shared', resourceId: 'repo' };

function postQuery(body: unknown = QUERY_BODY) {
  return {
    method: 'POST' as const,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

describe('project contribution routes', () => {
  const body = QUERY_BODY;
  test('a stale runner revision is refused before the update, but a lost receipt is uncertain', async () => {
    const store = new EventStore(':memory:');
    try {
      const capacity = store.runnerCapacity;
      const app = createProjectContributionRoutes({} as never, {
        canManage: () => true,
        canQuery: () => false,
        capacity: () => capacity,
      });
      const put = (expectedRevision: number) =>
        app.request('/capacity', {
          method: 'PUT',
          body: JSON.stringify({
            expectedRevision,
            maxConcurrent: 2,
            draining: false,
          }),
        });
      const before = capacity.read();
      const stale = await put(before.revision + 1);
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ persisted: false });
      expect(capacity.read().revision).toBe(before.revision);
      const update = capacity.update.bind(capacity);
      vi.spyOn(capacity, 'update').mockImplementationOnce((input, current) => {
        update(input, current);
        throw new Error('lost receipt');
      });
      const lost = await put(before.revision);
      expect(lost.status).toBe(503);
      expect(await lost.json()).not.toHaveProperty('persisted');
      expect(capacity.read().revision).toBe(before.revision + 1);
    } finally {
      store.close();
    }
  });

  test('owner offer discovery checks preview and live authority without mutating a Project', async () => {
    const key = { localProjectId: 'local', portableProjectId: 'prj_demo' };
    const endpoint = `/offer?${new URLSearchParams(key)}`;
    let enabled = false;
    let owner = false;
    const service = {
      reviewExecutionOffer: vi.fn(async () => ({ ...key, expected: null })),
      setExecutionOffer: vi.fn(),
    };
    const app = createProjectContributionRoutes(service as never, {
      canManage: () => owner,
      reviewEnabled: () => enabled,
      canQuery: () => true,
    });
    expect((await app.request(endpoint)).status).toBe(404);
    enabled = true;
    expect((await app.request(endpoint)).status).toBe(403);
    expect(service.reviewExecutionOffer).not.toHaveBeenCalled();
    owner = true;
    expect((await app.request('/offer?localProjectId=local')).status).toBe(400);
    expect(await (await app.request('/offer')).json()).toEqual({
      success: true,
      data: { canManage: true },
    });
    const reviewed = await app.request(endpoint);
    expect(reviewed.headers.get('cache-control')).toContain('no-store');
    expect(await reviewed.json()).toEqual({
      success: true,
      data: { ...key, expected: null },
    });
    const queued = await app.request(endpoint);
    owner = false;
    await expect(queued.text()).rejects.toThrow();
    const put = (expectedFolder?: string) =>
      app.request('/offer?reviewed=1', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...key,
          enabled: true,
          expected: null,
          resourceId: 'repo',
          expectedFolder,
        }),
      });
    enabled = false;
    owner = true;
    expect((await put()).status).toBe(404);
    enabled = true;
    expect((await put()).status).toBe(400);
    expect(service.setExecutionOffer).not.toHaveBeenCalled();
    expect((await put('/reviewed-folder')).status).toBe(200);
    expect(service.setExecutionOffer).toHaveBeenCalledWith(
      expect.objectContaining({ expectedFolder: '/reviewed-folder' }),
      expect.any(Function),
    );
  });
  test('query and mutation use separate receiver and local-operator authorities', async () => {
    const service = {
      query: vi.fn(async () => ({ ok: true })),
      setExecutionOffer: vi.fn(async () => ({ enabled: true })),
    };
    const denied = createProjectContributionRoutes(service as never, {
      canManage: () => false,
      canQuery: () => false,
    });
    expect(
      (
        await denied.request('/query', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await denied.request('/offer', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...body,
            localProjectId: 'local',
            expected: null,
            enabled: true,
          }),
        })
      ).status,
    ).toBe(403);
    expect(service.query).not.toHaveBeenCalled();
    const allowed = createProjectContributionRoutes(service as never, {
      canManage: () => true,
      canQuery: () => true,
    });
    expect(
      (
        await allowed.request('/query', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(200);
  });

  test.each([
    ['delegation', true, true],
    ['device', true, false],
    ['delegation', false, false],
  ] as const)(
    'query authority requires current delegation transport (%s, current=%s)',
    (kind, current, expected) => {
      const request = new Request(
        'https://station.example/api/project-contributions/query',
        { method: 'POST' },
      );
      setRuntimeAuthenticatedRequestPrincipal(request, {
        credential: 'receiver-bearer',
        authority: 'device-credential',
        deviceId: 'device-1',
        source: 'bearer',
      });
      expect(
        delegationContributionQueryAuthorized(request, {
          current: () => current,
          identify: () => ({ id: 'device-1', kind }),
        }),
      ).toBe(expected);
    },
  );
});

describe('project contribution query release boundary', () => {
  const PROJECTION = {
    schemaVersion: 'station.contribution/v1' as const,
    scope: { kind: 'project' as const, projectId: 'prj_shared' },
    projectedAt: '2026-09-20T12:00:00.000Z',
    sourceObservedAt: null,
    participation: 'contributed-unavailable' as const,
    execution: [{ repoId: 'repo', bound: false, verifiedAt: null }],
    agents: [],
    inference: [],
    diagnostics: [
      {
        axis: 'execution' as const,
        resourceId: 'repo',
        code: 'contribution-unavailable-resource' as const,
        message: 'The offered Project resource is unavailable.',
      },
    ],
  };

  test('the projection body is the contract shape (validator, not invention)', () => {
    expect(isWellFormedContributionProjection(PROJECTION)).toBe(true);
  });

  test('withholds capacity on a mismatched resource and when Fleet is disabled before release', async () => {
    const store = new EventStore(':memory:');
    try {
      const projection = {
        ...PROJECTION,
        participation: 'contributing',
        execution: [{ repoId: 'repo', bound: true, verifiedAt: null }],
        diagnostics: [],
      };
      let enabled = true;
      const app = createProjectContributionRoutes(
        { query: async () => projection } as never,
        {
          canManage: () => false,
          canQuery: () => true,
          capacity: () => (enabled ? store.runnerCapacity : undefined),
        },
      );
      const endpoint = '/query?includeRunnerCapacity=1';
      const mismatched = await app.request(
        endpoint,
        postQuery({ ...QUERY_BODY, resourceId: 'different' }),
      );
      expect(mismatched.status).toBe(200);
      expect(await mismatched.json()).toEqual({
        success: true,
        data: projection,
      });
      const offered = await app.request(endpoint, postQuery());
      expect(offered.status).toBe(200);
      expect(await offered.json()).toMatchObject({
        data: { runnerCapacity: { active: 0 } },
      });
      const queued = await app.request(endpoint, postQuery());
      expect(queued.status).toBe(200);
      enabled = false;
      await expect(queued.text()).rejects.toThrow(
        'Project authorization ended before response delivery.',
      );
    } finally {
      store.close();
    }
  });

  test('a credential revoked while the ready projection is queued is refused BEFORE body release', async () => {
    let release!: (value: unknown) => void;
    const service = {
      query: vi.fn(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      ),
      setExecutionOffer: vi.fn(),
    };
    let current = true;
    const app = createProjectContributionRoutes(service as never, {
      canManage: () => false,
      canQuery: () => current,
    });
    const pending = app.request('/query', postQuery());
    await vi.waitFor(() => expect(service.query).toHaveBeenCalledTimes(1));
    current = false;
    release(PROJECTION);
    const response = await pending;
    // The release guard re-checked the CURRENT credential after the service
    // resolved and refused the whole response — the 200 the service built
    // never becomes observable.
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toMatchObject({
      success: false,
    });
  });

  test('a credential revoked after the guard admits but before body consumption fails the stream', async () => {
    const service = {
      query: vi.fn(async () => PROJECTION),
      setExecutionOffer: vi.fn(),
    };
    let current = true;
    const app = createProjectContributionRoutes(service as never, {
      canManage: () => false,
      canQuery: () => current,
    });
    const response = await app.request('/query', postQuery());
    // Admitted at release entry — the projection is on its way out.
    expect(response.status).toBe(200);
    // Revoked before the body is CONSUMED: the guard's per-chunk recheck
    // fails the stream instead of delivering a projection to a credential
    // that no longer exists.
    current = false;
    await expect(response.text()).rejects.toThrow(
      'Project authorization ended before response delivery.',
    );
  });
});
