import {
  parseHostedTenantRegistry,
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';

const { createWorkItemRoutes } = await import('../work-items.js');

const LOCAL_RESULT = {
  identity: { kind: 'local', id: 'local', label: 'Station' },
  capabilities: {
    readOnly: false,
    supportsDispatch: true,
    supportsStatusWrite: false,
  },
  available: true,
  items: [
    {
      id: 'task-1',
      title: 'Existing task',
      status: 'todo',
      provider: { kind: 'local', id: 'local', label: 'Station' },
    },
  ],
};

function createMockService(response = { providers: [LOCAL_RESULT] }) {
  return { listWorkItems: vi.fn().mockResolvedValue(response) } as any;
}

const hostedRegistry = parseHostedTenantRegistry({
  schemaVersion: 1,
  tenants: [
    { id: 'alpha', authority: 'alpha.station.test' },
    { id: 'bravo', authority: 'bravo.station.test' },
  ],
});

function hostedAuthority(tenant?: 'alpha' | 'bravo') {
  return sessionReadAuthorityFromRequest(
    'shared-user',
    tenant ? { tenantId: tenantId(tenant) } : undefined,
    hostedRegistry,
  );
}

function createApp(
  service = createMockService(),
  authority?: ReturnType<typeof hostedAuthority>,
) {
  const getWorkspacePath = vi.fn().mockReturnValue('/workspace/demo');
  // Mount under the real parent path so `:slug` resolves the same way it
  // does when runtime-routes.ts mounts this at /api/projects/:slug/work-items.
  const parent = new Hono();
  parent.route(
    '/api/projects/:slug/work-items',
    createWorkItemRoutes(service, {
      getWorkspacePath,
      ...(authority ? { getSessionReadAuthority: () => authority } : {}),
    }),
  );
  return { app: parent, service, getWorkspacePath };
}

describe('work item provider routes', () => {
  test('issue search checks the live preview, operator and repository before any tracker read', async () => {
    const service = createMockService();
    const enabled = vi.fn(() => false);
    const operator = vi.fn(() => false);
    const repository = vi.fn(async () => ({ owner: 'Acme', name: 'Widgets' }));
    const searchOpenIssues = vi.fn(async () => ({
      repository: 'acme/widgets',
      items: [],
      hasMore: false,
      partial: false,
    }));
    const observeWorkItem = vi.fn();
    const app = new Hono();
    app.route(
      '/api/projects/:slug/work-items',
      createWorkItemRoutes(service, {
        getWorkspacePath: () => '/workspace/demo',
        githubIssueImport: {
          enabled,
          operator,
          repository,
          reader: { searchOpenIssues, observeWorkItem },
        },
      }),
    );
    const get = (query: string) =>
      app.request(
        '/api/projects/demo/work-items?githubIssues=' +
          encodeURIComponent(query) +
          '&page=2',
      );
    expect(await (await get('')).json()).toMatchObject({
      code: 'feature_preview_disabled',
    });
    enabled.mockReturnValue(true);
    expect((await get('')).status).toBe(403);
    expect(repository).not.toHaveBeenCalled();
    operator.mockReturnValue(true);
    for (const query of [
      'https://github.com/other/repo/issues/9',
      'repo:other/widgets',
      'https://github.com/acme/widgets/pull/42',
    ]) {
      expect((await get(query)).status).toBe(422);
    }
    expect(searchOpenIssues).not.toHaveBeenCalled();
    expect(observeWorkItem).not.toHaveBeenCalled();
    expect(await (await get('label:bug')).json()).toMatchObject({
      data: { githubIssues: { repository: 'acme/widgets' } },
    });
    expect(searchOpenIssues).toHaveBeenCalledWith(
      'acme/widgets',
      'label:bug',
      2,
      expect.anything(),
    );
    observeWorkItem.mockResolvedValue({
      status: 'observed',
      observation: {
        workItemRef: 'github:acme/widgets#42',
        url: 'https://github.com/acme/widgets/issues/42',
        state: 'open',
      },
    });
    expect((await get('#42')).status).toBe(200);
    expect(observeWorkItem).toHaveBeenCalledWith(
      'github:acme/widgets#42',
      expect.anything(),
    );
    expect(service.listWorkItems).not.toHaveBeenCalled();
    searchOpenIssues.mockRejectedValueOnce(new Error('private diagnostic'));
    const unavailable = await get('filter');
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({
      success: false,
      error:
        'GitHub search failed. Check the Station host’s GitHub CLI login and retry.',
    });
    enabled.mockReturnValue(false);
    expect((await get('')).status).toBe(404);
    expect(searchOpenIssues).toHaveBeenCalledTimes(2);
  });
  test('GET / aggregates provider results for the resolved workspace', async () => {
    const { app, service, getWorkspacePath } = createApp();
    const response = await app.request('/api/projects/demo/work-items');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { providers: [LOCAL_RESULT] },
    });
    expect(getWorkspacePath).toHaveBeenCalledWith('demo');
    expect(service.listWorkItems).toHaveBeenCalledWith({
      projectId: 'demo',
      workingDirectory: '/workspace/demo',
    });
  });

  test.each(['alpha', 'bravo'] as const)(
    'hosted %s receives an empty work-item aggregate before local providers run',
    async (tenant) => {
      const service = createMockService();
      const { app } = createApp(service, hostedAuthority(tenant));
      const response = await app.request('/api/projects/demo/work-items');

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        success: true,
        data: { providers: [] },
      });
      expect(service.listWorkItems).not.toHaveBeenCalled();
    },
  );

  test('unknown project workspace 404s before touching the service', async () => {
    const service = createMockService();
    const parent = new Hono();
    parent.route(
      '/api/projects/:slug/work-items',
      createWorkItemRoutes(service, { getWorkspacePath: () => undefined }),
    );
    const response = await parent.request('/api/projects/demo/work-items');
    expect(response.status).toBe(404);
    expect(service.listWorkItems).not.toHaveBeenCalled();
  });

  test('service failure maps to 500', async () => {
    const service = createMockService();
    service.listWorkItems.mockRejectedValue(new Error('boom'));
    const { app } = createApp(service);
    const response = await app.request('/api/projects/demo/work-items');
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      success: false,
      error: 'boom',
    });
  });

  // Roadmap archive#584, part of epic archive#580, S4.
  describe('GET /claim', () => {
    function createClaimApp(assignmentClaimService?: any) {
      const getWorkspacePath = vi.fn().mockReturnValue('/workspace/demo');
      const parent = new Hono();
      parent.route(
        '/api/projects/:slug/work-items',
        createWorkItemRoutes(createMockService(), {
          getWorkspacePath,
          assignmentClaimService,
        }),
      );
      return parent;
    }

    test('requires subjectId', async () => {
      const app = createClaimApp({ status: vi.fn() });
      const response = await app.request('/api/projects/demo/work-items/claim');
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        success: false,
        error: 'subjectId is required',
      });
    });

    test('reports unavailable when no assignmentClaimService is wired', async () => {
      const app = createClaimApp(undefined);
      const response = await app.request(
        '/api/projects/demo/work-items/claim?subjectId=github:kontourai/station%23584',
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        success: true,
        data: {
          subjectId: 'github:kontourai/station#584',
          state: 'unavailable',
          reason: 'assignment claim service not configured',
        },
      });
    });

    test('reports free when the service reports no active claim', async () => {
      const status = vi.fn().mockResolvedValue({ outcome: 'free' });
      const app = createClaimApp({ status });
      const response = await app.request(
        '/api/projects/demo/work-items/claim?subjectId=github:kontourai/station%23584',
      );
      expect(await response.json()).toEqual({
        success: true,
        data: { subjectId: 'github:kontourai/station#584', state: 'free' },
      });
      expect(status).toHaveBeenCalledWith({
        artifactRoot: '/workspace/demo/.kontourai/flow-agents',
        subjectId: 'github:kontourai/station#584',
      });
    });

    test('reports claimed with the actor when the service reports an active claim', async () => {
      const status = vi.fn().mockResolvedValue({
        outcome: 'claimed',
        actor: {
          runtime: 'station',
          session_id: 'task-alpha-1',
          host: 'test-host',
          human: null,
        },
      });
      const app = createClaimApp({ status });
      const response = await app.request(
        '/api/projects/demo/work-items/claim?subjectId=github:kontourai/station%23584',
      );
      expect(await response.json()).toEqual({
        success: true,
        data: {
          subjectId: 'github:kontourai/station#584',
          state: 'claimed',
          actor: {
            runtime: 'station',
            sessionId: 'task-alpha-1',
            host: 'test-host',
            human: null,
          },
        },
      });
    });
  });

  test('a hosted request with missing tenant context denies claim lookup before the sidecar store', async () => {
    const status = vi.fn();
    const parent = new Hono();
    parent.route(
      '/api/projects/:slug/work-items',
      createWorkItemRoutes(createMockService(), {
        getWorkspacePath: () => '/workspace/demo',
        assignmentClaimService: { status } as any,
        getSessionReadAuthority: () => hostedAuthority(),
      }),
    );

    const response = await parent.request(
      '/api/projects/demo/work-items/claim?subjectId=local-task',
    );
    expect(response.status).toBe(404);
    expect(status).not.toHaveBeenCalled();
  });
});
