import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WORKSPACE_BASIS_PANE_DESCRIPTOR } from '@kontourai/station-basis-pane/workspace-basis-pane';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import { agentOwnershipFinding } from '@kontourai/station-contracts/project-reference-integrity';
import { WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-browser-preview';
import { WORKSPACE_CHAT_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-chat-pane';
import {
  WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID,
} from '@kontourai/station-contracts/workspace-coding-panels';
import { WORKSPACE_DEVICE_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-device-pane';
import {
  WORKSPACE_PLAN_PANE_DESCRIPTOR,
  WORKSPACE_PLAN_PANE_INSTANCE_ID,
  WORKSPACE_PLAN_PANE_SOURCE_ID,
  WORKSPACE_READINESS_PANE_DESCRIPTOR,
  WORKSPACE_READINESS_PANE_INSTANCE_ID,
  WORKSPACE_READINESS_PANE_SOURCE_ID,
  WORKSPACE_TRUST_PANE_DESCRIPTOR,
  WORKSPACE_TRUST_PANE_INSTANCE_ID,
  WORKSPACE_TRUST_PANE_SOURCE_ID,
} from '@kontourai/station-contracts/workspace-evidence-panels';
import { resolveWorkspacePaneAvailability } from '@kontourai/station-contracts/workspace-pane-availability';
import { WORKSPACE_PLUGIN_DRAFT_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-plugin-draft-pane';
import { WORKSPACE_SPATIAL_BOARD_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-spatial-board';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import {
  loadAgentConfig,
  saveAgentConfig,
} from '../../../domain/config-loader-agents.js';
import { installManagedApprovalCeiling } from '../../../security/managed-approval-ceiling.js';
import { setGrantedPairingScope } from '../../../security/pairing-route-scopes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';

const projectOps = { add: vi.fn() };
const projectPaneCatalogDuration = { record: vi.fn() };
const workspacePaneAvailabilityResolutions = { add: vi.fn() };
const routesLogger = { error: vi.fn() };
/** Fixed Project panes that are auto-INSTANTIATED into every layout. */
const FIXED_PROJECT_PANE_DESCRIPTOR_IDS = [
  WORKSPACE_CHAT_PANE_DESCRIPTOR_ID,
  WORKSPACE_SPATIAL_BOARD_PANE_DESCRIPTOR_ID,
  // #1969: Device is a fixed pane the route both declares and issues an
  // occurrence for, so it belongs in both populations — but its occurrence
  // binds NO project (see the projectless assertion below), which is why it
  // is named here rather than folded into a count.
  WORKSPACE_DEVICE_PANE_DESCRIPTOR_ID,
  // Epic #2323 S3: the Plugin preview pane is offered in every Project, so
  // the route declares it and issues its one Project-bound occurrence.
  WORKSPACE_PLUGIN_DRAFT_PANE_DESCRIPTOR_ID,
];

/**
 * #90 wave 2: the Browser pane's descriptor was already declared; what is
 * new is its per-Project OCCURRENCE (the Add-pane grid's Open path).
 */
const FIXED_PROJECT_PANE_INSTANCE_DESCRIPTOR_IDS = [
  ...FIXED_PROJECT_PANE_DESCRIPTOR_IDS,
  WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR_ID,
];

/**
 * Fixed Project panes the route DECLARES. The Basis pane joined these
 * (`pane:builtin:basis`) but is not auto-instantiated, so the descriptor and
 * instance populations genuinely differ — a single shared constant made the
 * descriptor count right and the instance count wrong (archive#4292). Named
 * by identity rather than folded into a bare count, so each assertion still
 * says WHICH panes it expects.
 */
const FIXED_PROJECT_PANE_DESCRIPTOR_IDS_DECLARED = [
  ...FIXED_PROJECT_PANE_DESCRIPTOR_IDS,
  WORKSPACE_BASIS_PANE_DESCRIPTOR.id,
];

vi.mock('../../../utils/logger.js', async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    createLogger: (options: { name?: string }) =>
      options?.name === 'projects-routes'
        ? routesLogger
        : (actual as { createLogger: (o: unknown) => unknown }).createLogger(
            options,
          ),
  };
});

// Passes through to the real filesystem unless a test arms one rejection. Only
// EACCES needs it: a chmod-000 directory does not deny a root test runner, and
// the other icon-candidate failures are drivable for real.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});

vi.mock('../../../telemetry/metrics.js', () => ({
  projectOps,
  projectPaneCatalogDuration,
  workspacePaneAvailabilityResolutions,
  // archive#1502 — an instrument missing from this factory is
  // `undefined` at call time, so the route throws inside its own try/catch and
  // every assertion below reads a 500 instead of the behavior under test.
  projectBindingOperations: { add: vi.fn() },
  projectResolutionRouteRequests: { add: vi.fn() },
  // Reached transitively: the resolver instruments its own outcomes, and the
  // resolution route is the first thing in this file to call it.
  projectResourceResolutions: { add: vi.fn() },
  projectManifestBackfills: { add: vi.fn() },
  knowledgeStoreTransactionOps: { add: vi.fn() },
}));

const { realpath } = await import('node:fs/promises');
const { createProjectRoutes } = await import('../projects.js');
const { ProjectService } = await import(
  '../../../services/projects/project-service.js'
);
const { FileStorageAdapter } = await import(
  '../../../domain/file-storage-adapter.js'
);
const { defaultKnowledgeStorageDir, saveKnowledgeMeta } = await import(
  '../../../services/knowledge/knowledge-storage.js'
);
const {
  FileStorageAlreadyExistsError,
  FileStorageConflictError,
  FileStorageNotFoundError,
  FileStorageUnavailableError,
} = await import('../../../domain/project-file-transactions.js');
const { putProject } = await import(
  '../../../domain/__tests__/file-storage-test-helpers.js'
);
const { ProjectBindingsStore } = await import(
  '../../../services/projects/project-binding-store.js'
);
const { ProjectManifestStore, projectManifestPath } = await import(
  '../../../services/projects/project-manifest-store.js'
);
const { ProjectResourceResolver } = await import(
  '../../../services/projects/project-resource-resolver.js'
);

function createMockProjectService() {
  const projects = new Map<string, any>();
  return {
    listProjects: vi.fn(async () =>
      [...projects.values()].map((p) => ({
        id: p.id,
        slug: p.slug,
        name: p.name,
      })),
    ),
    getProject: vi.fn(async (slug: string) => {
      const p = projects.get(slug);
      if (!p) throw new FileStorageNotFoundError(`Project '${slug}' not found`);
      return p;
    }),
    createProject: vi.fn(async (body: any) => {
      const p = {
        id: 'id-1',
        slug: body.slug || 'test',
        ...body,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      projects.set(p.slug, p);
      return p;
    }),
    updateProject: vi.fn(async (slug: string, updates: any) => {
      const p = projects.get(slug);
      if (!p) throw new Error('Not found');
      Object.assign(p, updates);
      return p;
    }),
    deleteProject: vi.fn(async (slug: string) => {
      projects.delete(slug);
    }),
    reorderProjects: vi.fn(async (order: string[]) => {
      const unknown = order.find((slug) => !projects.has(slug));
      if (unknown) throw new Error(`Unknown project slug '${unknown}'`);
      return order.map((slug) => projects.get(slug));
    }),
  };
}

function createMockStorageAdapter(projectSlugs: string[] = ['test']) {
  const layouts = new Map<string, any>();
  const createLayout = vi.fn((_projectSlug: string, layout: any) => {
    if (layouts.has(layout.slug)) {
      throw new FileStorageConflictError(
        `Layout '${layout.slug}' already exists`,
      );
    }
    layouts.set(layout.slug, layout);
  });
  const getProject = vi.fn((_slug?: string) => ({
    id: 'test',
    slug: 'test',
    name: 'Test',
    workingDirectory: '/tmp',
    agents: ['alpha'],
  }));
  return {
    listLayouts: vi.fn((_slug: string) => [...layouts.values()]),
    getLayout: vi.fn(
      (_slug: string, layoutSlug: string) =>
        layouts.get(layoutSlug) || {
          slug: layoutSlug,
          type: 'chat',
          config: {},
        },
    ),
    saveLayout: vi.fn((_slug: string, layout: any) =>
      layouts.set(layout.slug, layout),
    ),
    layoutRevision: vi.fn((_projectSlug: string, layoutSlug: string) => {
      const value =
        layouts.get(layoutSlug) ||
        ({ slug: layoutSlug, type: 'chat', config: {} } as any);
      return {
        value,
        replace: vi.fn((next: any) => {
          layouts.set(next.slug, next);
          return next;
        }),
        remove: vi.fn(() => {
          layouts.delete(layoutSlug);
        }),
        createLayout: vi.fn((nextLayoutSlug: string, layout: any) => {
          if (nextLayoutSlug !== layout.slug) {
            throw new Error('layout identity mismatch');
          }
          return createLayout(_projectSlug, layout);
        }),
      };
    }),
    createLayout,
    deleteLayout: vi.fn((_slug: string, layoutSlug: string) =>
      layouts.delete(layoutSlug),
    ),
    getProject,
    listProjects: vi.fn(() => [...projectSlugs].map((slug) => ({ slug }))),
    projectRevision: vi.fn((projectSlug: string) => ({
      value: getProject(projectSlug),
      replace: vi.fn(),
      remove: vi.fn(),
      createLayout: vi.fn((layoutSlug: string, layout: any) => {
        if (layoutSlug !== layout.slug)
          throw new Error('layout identity mismatch');
        return createLayout(projectSlug, layout);
      }),
    })),
  };
}

function nestedInitialArguments(depth: number): Record<string, unknown> {
  let initialArguments: Record<string, unknown> = { value: 'leaf' };
  for (let index = 0; index < depth; index += 1) {
    initialArguments = { nested: initialArguments };
  }
  return initialArguments;
}

function expectProjectEvidencePaneInstances(
  instances: readonly Record<string, any>[],
  projectId: string,
) {
  expect(instances).toEqual(
    expect.arrayContaining([
      {
        version: '1.0',
        descriptorId: WORKSPACE_PLAN_PANE_DESCRIPTOR.id,
        instanceId: WORKSPACE_PLAN_PANE_INSTANCE_ID,
        stateKey: WORKSPACE_PLAN_PANE_INSTANCE_ID,
        boundContext: {
          projectId,
          workspaceId: projectId,
          sourceId: WORKSPACE_PLAN_PANE_SOURCE_ID,
        },
      },
      {
        version: '1.0',
        descriptorId: WORKSPACE_READINESS_PANE_DESCRIPTOR.id,
        instanceId: WORKSPACE_READINESS_PANE_INSTANCE_ID,
        stateKey: WORKSPACE_READINESS_PANE_INSTANCE_ID,
        boundContext: {
          projectId,
          workspaceId: projectId,
          sourceId: WORKSPACE_READINESS_PANE_SOURCE_ID,
        },
      },
      {
        version: '1.0',
        descriptorId: WORKSPACE_TRUST_PANE_DESCRIPTOR.id,
        instanceId: WORKSPACE_TRUST_PANE_INSTANCE_ID,
        stateKey: WORKSPACE_TRUST_PANE_INSTANCE_ID,
        boundContext: {
          projectId,
          workspaceId: projectId,
          sourceId: WORKSPACE_TRUST_PANE_SOURCE_ID,
        },
      },
    ]),
  );
}

describe('Project Routes', () => {
  test('GET / projects returns only the authenticated member projection', async () => {
    const service = createMockProjectService();
    await service.createProject({ slug: 'shared', name: 'Shared' });
    await service.createProject({ slug: 'private', name: 'Private marker' });
    const memberProjectAdmissions = vi.fn(async () => [
      {
        scope: {
          stationId: 'station',
          localProjectId: 'id-1',
          portableProjectId: 'portable-shared',
          localProjectSlug: 'shared',
        },
        actions: ['view' as const],
      },
    ]);
    const app = createProjectRoutes(
      service as any,
      createMockStorageAdapter(['shared', 'private']) as any,
      '/tmp',
      {
        memberProjectAdmissions,
        projectCatalogueCurrent: async () => true,
      },
    );

    const response = await app.request('/');

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await json(response)).toEqual({
      success: true,
      data: [
        {
          version: 'station.member-project/v1',
          kind: 'member-project',
          id: 'id-1',
          slug: 'shared',
          name: 'Shared',
          actions: ['view'],
        },
      ],
    });
    expect(memberProjectAdmissions).toHaveBeenCalledTimes(2);
  });

  test('GET /:slug cannot fall back to full config when member admission changes after the read', async () => {
    const service = createMockProjectService();
    await service.createProject({
      slug: 'shared',
      name: 'Replacement',
      workingDirectory: '/private/marker',
      defaultProviderId: 'private-provider',
    });
    const app = createProjectRoutes(
      service as any,
      createMockStorageAdapter(['shared']) as any,
      '/tmp',
      { memberProjectAdmission: async () => null },
    );

    const response = await app.request('/shared');

    expect(response.status).toBe(404);
    expect(await response.text()).not.toMatch(/private|workingDirectory/);
  });

  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createTempProjectHome(base = tmpdir()) {
    const dir = mkdtempSync(join(base, 'station-project-routes-'));
    tempDirs.push(dir);
    return dir;
  }

  function writePluginLayout(
    projectHomeDir: string,
    pluginName: string,
    layout: Record<string, unknown>,
  ) {
    const pluginDir = join(projectHomeDir, 'plugins', pluginName);
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'plugin.json'),
      JSON.stringify({
        name: pluginName,
        version: '1.2.3',
        displayName: 'Mixed Layout Plugin',
        layout: { slug: layout.slug, source: 'layout.json' },
      }),
      'utf-8',
    );
    writeFileSync(
      join(pluginDir, 'layout.json'),
      JSON.stringify(layout),
      'utf-8',
    );
  }

  test('GET / answers the operator every project, unprojected and without no-store', async () => {
    // No `memberProjectAdmissions`: the operator path. The member projection
    // (above) filters, projects and marks the response no-store; this one
    // must do none of that. Real storage, so the list carries the owner's
    // full public metadata (working directory, layout count, knowledge,
    // provider, position) that a projection would drop.
    const projectHomeDir = createTempProjectHome();
    const storage = new FileStorageAdapter(projectHomeDir);
    const app = createProjectRoutes(
      new ProjectService(storage) as any,
      storage as any,
      projectHomeDir,
      { listAgents: async () => [] },
    );
    const workingDirectory = createTempProjectHome();
    await putProject(storage, {
      id: 'project-shared',
      slug: 'shared',
      name: 'Shared',
      icon: '🧭',
      description: 'Shared workspace',
      workingDirectory,
      defaultProviderId: 'provider-a',
      defaultApprovalMode: 'auto',
      defaultApprovalModeSelection: 'last-used',
      // #5873: the saved default Agent travels with the other new-chat
      // defaults, so an engine's Default for row can name this Project.
      defaultAgent: agentId('writer'),
      position: 0,
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
    });
    await putProject(storage, {
      id: 'project-private',
      slug: 'private',
      name: 'Private',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
    });
    const layout = await app.request('/shared/layouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'main', name: 'Main', type: 'chat' }),
    });
    expect(layout.status).toBe(201);
    const namespace = 'policy';
    await saveKnowledgeMeta(
      {
        dataDir: projectHomeDir,
        projectSlug: 'shared',
        storageDir: defaultKnowledgeStorageDir(
          projectHomeDir,
          'shared',
          namespace,
        ),
      },
      [
        {
          id: 'rollout-policy',
          filename: 'policy.md',
          path: 'policy.md',
          namespace,
          source: 'upload',
          chunkCount: 0,
          createdAt: '2026-08-01T00:00:00.000Z',
        },
      ],
    );

    const response = await app.request('/');

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBeNull();
    expect(await json(response)).toEqual({
      success: true,
      data: [
        {
          id: 'project-shared',
          slug: 'shared',
          name: 'Shared',
          icon: '🧭',
          description: 'Shared workspace',
          hasWorkingDirectory: true,
          workingDirectory,
          layoutCount: 1,
          hasKnowledge: true,
          defaultProviderId: 'provider-a',
          defaultApprovalMode: 'auto',
          defaultApprovalModeSelection: 'last-used',
          defaultAgent: 'writer',
          position: 0,
        },
        {
          id: 'project-private',
          slug: 'private',
          name: 'Private',
          hasWorkingDirectory: false,
          layoutCount: 0,
          hasKnowledge: false,
        },
      ],
    });
  });

  test('Project listing observes current and legacy knowledge files without crossing replaced roots', async () => {
    const home = createTempProjectHome();
    const storage = new FileStorageAdapter(home);
    const project = {
      id: 'project-shared',
      slug: 'shared',
      name: 'Shared',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
    };
    await putProject(storage, project);
    await putProject(storage, {
      ...project,
      id: 'project-private',
      slug: 'private',
      name: 'Private',
    });
    const projectService = new ProjectService(storage);
    const operator = createProjectRoutes(projectService, storage, home, {
      listAgents: async () => [],
    });

    const sharedRoot = join(home, 'projects', 'shared');
    const sharedKnowledge = join(sharedRoot, 'knowledge');
    const sharedDocuments = join(sharedRoot, 'documents');
    const privateNamespace = defaultKnowledgeStorageDir(
      home,
      'private',
      'default',
    );
    await saveKnowledgeMeta(
      { dataDir: home, projectSlug: 'private', storageDir: privateNamespace },
      [],
    );

    const assertListing = async (expected: boolean) => {
      const response = await operator.request('/');
      expect(response.status).toBe(200);
      expect(await json(response)).toMatchObject({
        data: expect.arrayContaining([
          expect.objectContaining({
            id: 'project-shared',
            hasKnowledge: expected,
          }),
          expect.objectContaining({
            id: 'project-private',
            hasKnowledge: true,
          }),
        ]),
      });
    };

    mkdirSync(join(sharedKnowledge, 'empty'), { recursive: true });
    await assertListing(false);
    await saveKnowledgeMeta(
      {
        dataDir: home,
        projectSlug: 'shared',
        storageDir: defaultKnowledgeStorageDir(home, 'shared', 'empty'),
      },
      [],
    );
    await assertListing(true);
    rmSync(sharedKnowledge, { recursive: true });
    await assertListing(false);

    writeFileSync(sharedKnowledge, 'not a directory');
    await assertListing(false);
    rmSync(sharedKnowledge);
    symlinkSync(
      join(home, 'projects', 'private', 'knowledge'),
      sharedKnowledge,
      'junction',
    );
    await assertListing(false);
    rmSync(sharedKnowledge);

    mkdirSync(join(sharedDocuments, 'metadata.json'), { recursive: true });
    await assertListing(false);
    rmSync(join(sharedDocuments, 'metadata.json'), { recursive: true });
    writeFileSync(join(sharedDocuments, 'metadata-reports.json'), '[]\n');
    await assertListing(true);
    rmSync(join(sharedDocuments, 'metadata-reports.json'));
    writeFileSync(join(sharedDocuments, 'metadata.json'), '[]\n');
    await assertListing(true);

    const member = createProjectRoutes(projectService, storage, home, {
      listAgents: async () => [],
      projectCatalogueCurrent: async () => true,
      memberProjectAdmissions: async () => [
        {
          scope: {
            stationId: 'station',
            localProjectId: 'project-shared',
            portableProjectId: 'portable-shared',
            localProjectSlug: 'shared',
          },
          actions: ['view'],
        },
      ],
    });
    const response = await member.request('/');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const result = await json(response);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({ slug: 'shared' });
    expect(result.data[0]).not.toHaveProperty('hasKnowledge');

    await storage.deleteProject('shared');
    const afterDelete = await operator.request('/');
    expect(afterDelete.status).toBe(200);
    expect(await json(afterDelete)).toMatchObject({
      data: [
        expect.objectContaining({ id: 'project-private', hasKnowledge: true }),
      ],
    });
    await putProject(storage, { ...project, id: 'project-shared-replacement' });
    const afterReplacement = await operator.request('/');
    expect(afterReplacement.status).toBe(200);
    expect(await json(afterReplacement)).toMatchObject({
      data: expect.arrayContaining([
        expect.objectContaining({
          id: 'project-shared-replacement',
          hasKnowledge: false,
        }),
      ]),
    });
    const staleAdmission = await member.request('/');
    expect(staleAdmission.status).toBe(200);
    expect(await json(staleAdmission)).toMatchObject({ data: [] });
  });

  test('GET /icon-candidates returns only bounded artwork from the selected workspace', async () => {
    const projectHome = createTempProjectHome();
    const workspace = createTempProjectHome();
    mkdirSync(join(workspace, 'public'), { recursive: true });
    writeFileSync(
      join(workspace, 'public', 'favicon.png'),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]),
    );
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      projectHome,
    );

    const response = await app.request(
      `/icon-candidates?path=${encodeURIComponent(workspace)}`,
    );
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body.data).toEqual([
      expect.objectContaining({
        relativePath: 'public/favicon.png',
        source: 'favicon',
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain(workspace);
  });

  // archive#3158 — these three shared one 404 reading "Workspace is
  // unavailable or inaccessible", from a `catch {}` that did not even bind the
  // error. The path stays masked; the reason no longer is.
  test('GET /icon-candidates reports a missing workspace as missing, without its path', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      createTempProjectHome(),
    );
    const secretPath = join(
      createTempProjectHome(),
      'missing-secret-directory',
    );

    const response = await app.request(
      `/icon-candidates?path=${encodeURIComponent(secretPath)}`,
    );
    const body = await json(response);

    expect(response.status).toBe(404);
    expect(body.error).toBe('Workspace not found');
    expect(JSON.stringify(body)).not.toContain(secretPath);
  });

  test('GET /icon-candidates reports an unreadable workspace as permission denied, without its path', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      createTempProjectHome(),
    );
    const secretPath = createTempProjectHome();
    vi.mocked(realpath).mockRejectedValueOnce(
      Object.assign(new Error(`EACCES: permission denied, '${secretPath}'`), {
        code: 'EACCES',
      }),
    );

    const response = await app.request(
      `/icon-candidates?path=${encodeURIComponent(secretPath)}`,
    );
    const body = await json(response);

    expect(response.status).toBe(403);
    expect(body.error).toBe('Permission denied reading this workspace');
    expect(JSON.stringify(body)).not.toContain(secretPath);
  });

  test('GET /icon-candidates reports a file path as a file, not as missing', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      createTempProjectHome(),
    );
    const filePath = join(createTempProjectHome(), 'README.md');
    writeFileSync(filePath, '# not a workspace');

    const response = await app.request(
      `/icon-candidates?path=${encodeURIComponent(filePath)}`,
    );
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(body.error).toBe('That path is a file, not a directory');
  });

  describe('PUT /:slug settings overrides (#2144 slice 2)', () => {
    async function seeded() {
      const service = createMockProjectService();
      const app = createProjectRoutes(
        service as any,
        createMockStorageAdapter() as any,
        '/tmp',
      );
      await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Atlas', slug: 'atlas' }),
      });
      return { service, app };
    }

    /** Mounts the routes behind a middleware that presents `scope`. */
    function withPresentedScope(
      app: Awaited<ReturnType<typeof seeded>>['app'],
      scope: string,
    ) {
      const outer = new Hono();
      outer.use('*', async (c, next) => {
        setGrantedPairingScope(c, scope);
        await next();
      });
      outer.route('/', app);
      return outer;
    }

    const put = async (
      app: {
        request: (
          path: string,
          init: RequestInit,
        ) => Response | Promise<Response>;
      },
      body: unknown,
    ) =>
      await app.request('/atlas', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    test('Project defaults refuse Station Control before writing and accept ordinary sources', async () => {
      const { service, app } = await seeded();
      const reserved = await put(app, {
        toolDefaults: { mcpServers: ['station-control'] },
      });
      expect(reserved.status).toBe(400);
      expect(await reserved.text()).toMatch(
        /Station Control is provided by Station/,
      );
      expect(service.updateProject).not.toHaveBeenCalled();
      expect(
        (await put(app, { toolDefaults: { mcpServers: ['reports'] } })).status,
      ).toBe(200);
      expect(service.updateProject).toHaveBeenLastCalledWith(
        'atlas',
        { toolDefaults: { mcpServers: ['reports'] } },
        expect.anything(),
      );
    });

    test('default Agent IDs are validated before writing; null explicitly clears the preference', async () => {
      const { service, app } = await seeded();
      expect((await put(app, { defaultAgent: 'bad/agent' })).status).toBe(400);
      expect(service.updateProject).not.toHaveBeenCalled();
      expect((await put(app, { defaultAgent: 'codex' })).status).toBe(200);
      expect(service.updateProject).toHaveBeenLastCalledWith(
        'atlas',
        expect.objectContaining({ defaultAgent: 'codex' }),
        expect.anything(),
      );
      expect((await put(app, { defaultAgent: null })).status).toBe(200);
      expect(service.updateProject).toHaveBeenLastCalledWith(
        'atlas',
        expect.objectContaining({ defaultAgent: null }),
        expect.anything(),
      );
    });

    test('the model pair is accepted', async () => {
      const { service, app } = await seeded();
      const res = await put(app, {
        defaultModel: 'claude-sonnet',
        defaultProviderId: 'anthropic-local',
      });
      expect(res.status).toBe(200);
      expect(service.updateProject).toHaveBeenCalledWith(
        'atlas',
        expect.objectContaining({
          defaultModel: 'claude-sonnet',
          defaultProviderId: 'anthropic-local',
        }),
        expect.anything(),
      );
    });

    test('null reaches the service as null, which is its drop signal', async () => {
      const { service, app } = await seeded();
      const res = await put(app, {
        defaultModel: null,
        defaultProviderId: null,
      });
      expect(res.status).toBe(200);
      expect(service.updateProject).toHaveBeenCalledWith(
        'atlas',
        expect.objectContaining({
          defaultModel: null,
          defaultProviderId: null,
        }),
        expect.anything(),
      );
    });

    describe('new-chat selections and approval mode', () => {
      /** Mounts the routes behind the operator's own credential (in person). */
      function asOperator(app: Awaited<ReturnType<typeof seeded>>['app']) {
        const outer = new Hono();
        outer.use('*', async (c, next) => {
          setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
            credential: 'operator-credential-fixture',
            authority: 'operator-credential',
            source: 'bearer',
          });
          await next();
        });
        outer.route('/', app);
        return outer;
      }

      test('selections and a posture are validated, and null drops each', async () => {
        const { service, app } = await seeded();
        expect(
          (await put(app, { defaultModelSelection: 'sometimes' })).status,
        ).toBe(400);
        expect(
          (await put(app, { defaultApprovalMode: 'connection-default' }))
            .status,
        ).toBe(400);
        expect(service.updateProject).not.toHaveBeenCalled();
        const res = await put(app, {
          defaultModelSelection: 'last-used',
          defaultApprovalModeSelection: 'last-used',
          defaultApprovalMode: 'auto',
        });
        expect(res.status).toBe(200);
        expect(service.updateProject).toHaveBeenLastCalledWith(
          'atlas',
          expect.objectContaining({
            defaultModelSelection: 'last-used',
            defaultApprovalModeSelection: 'last-used',
            defaultApprovalMode: 'auto',
          }),
          expect.anything(),
        );
        expect(
          (
            await put(app, {
              defaultModelSelection: null,
              defaultApprovalModeSelection: null,
              defaultApprovalMode: null,
            })
          ).status,
        ).toBe(200);
        expect(service.updateProject).toHaveBeenLastCalledWith(
          'atlas',
          expect.objectContaining({
            defaultModelSelection: null,
            defaultApprovalModeSelection: null,
            defaultApprovalMode: null,
          }),
          expect.anything(),
        );
      });

      test('an update hands the service the caller’s full-access grant, and its refusal is a 403', async () => {
        const { service, app } = await seeded();
        // No authenticated principal: no grant.
        expect((await put(app, { defaultApprovalMode: 'ask' })).status).toBe(
          200,
        );
        expect(service.updateProject).toHaveBeenLastCalledWith(
          'atlas',
          expect.objectContaining({ defaultApprovalMode: 'ask' }),
          expect.objectContaining({ mayRaiseFullAccessDefault: false }),
        );
        // The operator in person holds it.
        await put(asOperator(app), { defaultApprovalMode: 'never' });
        expect(service.updateProject).toHaveBeenLastCalledWith(
          'atlas',
          expect.objectContaining({ defaultApprovalMode: 'never' }),
          expect.objectContaining({ mayRaiseFullAccessDefault: true }),
        );
        // The service decides against the revision it replaces (see
        // project-service.test); the route reports its refusal as 403.
        const { ProjectFullAccessDefaultRefusal } = await import(
          '../../../services/projects/project-service.js'
        );
        service.updateProject.mockRejectedValueOnce(
          new ProjectFullAccessDefaultRefusal(),
        );
        const refused = await put(app, { defaultApprovalMode: 'never' });
        expect(refused.status).toBe(403);
        expect(await json(refused)).toMatchObject({
          success: false,
          persisted: false,
          error: expect.stringContaining('full-access'),
        });
      });

      test('POST / refuses a full-access new-chat mode without the grant', async () => {
        const service = createMockProjectService();
        const app = createProjectRoutes(
          service as any,
          createMockStorageAdapter() as any,
          '/tmp',
        );
        const refused = await app.request('/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Atlas',
            slug: 'atlas',
            defaultApprovalMode: 'never',
          }),
        });
        expect(refused.status).toBe(403);
        expect(service.createProject).not.toHaveBeenCalled();
      });

      // #4518: under a managed ceiling below full access no grant could
      // help, so the operator in person is refused with the managed message.
      test('POST / refuses a full-access new-chat mode under a managed ceiling with the managed message', async () => {
        installManagedApprovalCeiling({
          summary: {
            organization: 'Acme',
            supportUrl: null,
            lockedSettings: [],
            limits: { maxApprovalMode: 'auto' },
          },
        });
        try {
          const service = createMockProjectService();
          const app = new Hono();
          app.use('*', async (c, next) => {
            setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
              credential: 'operator-credential',
              authority: 'operator-credential',
              source: 'bearer',
            });
            await next();
          });
          app.route(
            '/',
            createProjectRoutes(
              service as any,
              createMockStorageAdapter() as any,
              '/tmp',
            ),
          );
          const refused = await app.request('/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'Atlas',
              slug: 'atlas',
              defaultApprovalMode: 'never',
            }),
          });
          expect(refused.status).toBe(403);
          expect(await json(refused)).toEqual({
            success: false,
            code: 'managed-policy-approval-ceiling',
            persisted: false,
            error:
              "Acme's policy manages approval modes: the broadest allowed is Auto. Contact your administrator for help.",
          });
          expect(service.createProject).not.toHaveBeenCalled();
        } finally {
          installManagedApprovalCeiling(null);
        }
      });

      test('GET /:slug/chat-defaults answers the composed view for the caller', async () => {
        const service = createMockProjectService();
        const view: ProjectChatDefaultsView = {
          version: 'station.project-chat-defaults/v1',
          projectSlug: 'atlas',
          model: { selection: 'last-used', lastUsed: [] },
          approvalMode: { selection: 'fixed', resolved: { source: 'none' } },
        };
        const chatDefaults = vi.fn(() => view);
        const app = createProjectRoutes(
          service as any,
          createMockStorageAdapter() as any,
          '/tmp',
          { chatDefaults },
        );
        await app.request('/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Atlas', slug: 'atlas' }),
        });
        const res = await app.request('/atlas/chat-defaults');
        expect(res.status).toBe(200);
        expect((await json(res)).data).toEqual(view);
        // The route decides the caller's full-access proof (no principal
        // here, so none) and hands it to the composed view.
        expect(chatDefaults).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ slug: 'atlas' }),
          { mayGrantFullAccess: false, includeWorktreeBase: true },
        );
        expect((await app.request('/missing/chat-defaults')).status).toBe(404);
      });

      test('GET /:slug/chat-defaults answers an admitted member, not a refused one, and is 501 when not composed', async () => {
        const service = createMockProjectService();
        const chatDefaults = vi.fn(
          (
            _c: unknown,
            _project: unknown,
            options: { includeWorktreeBase: boolean },
          ) =>
            ({
              version: 'station.project-chat-defaults/v1',
              ...(options.includeWorktreeBase
                ? { worktreeBase: 'no-commits' }
                : {}),
            }) as any,
        );
        const member = createProjectRoutes(
          service as any,
          createMockStorageAdapter() as any,
          '/tmp',
          {
            chatDefaults,
            memberProjectAdmission: async () => ({
              scope: { localProjectId: 'id-1' } as any,
              actions: ['view'],
            }),
          },
        );
        await member.request('/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Atlas', slug: 'atlas' }),
        });
        // The start applies the Project layer to a member's chat too, so the
        // member reads what will apply.
        const memberAnswer = await member.request('/atlas/chat-defaults');
        expect(memberAnswer.status).toBe(200);
        expect((await json(memberAnswer)).data).not.toHaveProperty(
          'worktreeBase',
        );
        expect(chatDefaults).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ slug: 'atlas' }),
          { mayGrantFullAccess: false, includeWorktreeBase: false },
        );
        const refusedMember = createProjectRoutes(
          service as any,
          createMockStorageAdapter() as any,
          '/tmp',
          { chatDefaults: vi.fn(), memberProjectAdmission: async () => null },
        );
        expect(
          (await refusedMember.request('/atlas/chat-defaults')).status,
        ).toBe(404);
        const bare = createProjectRoutes(
          service as any,
          createMockStorageAdapter() as any,
          '/tmp',
        );
        expect((await bare.request('/atlas/chat-defaults')).status).toBe(501);
      });
    });

    test('a workspace mode outside the enum is refused before the file layer', async () => {
      const { service, app } = await seeded();
      const res = await put(app, { defaultWorkspaceIsolation: 'sandbox' });
      expect(res.status).toBe(400);
      expect(service.updateProject).not.toHaveBeenCalled();
    });

    /**
     * The guard's rejection path, executed. `PUT /api/projects/:slug` already
     * requires `orchestration:operate` at the auth boundary, so a caller
     * presenting less never reaches this handler in production — which is
     * exactly why the path needs a test that drives the handler directly. A
     * guard whose refusal has never run is a guard nobody has seen work.
     */
    test('a presented scope below the Station config write scope cannot change the workspace mode', async () => {
      const { service, app } = await seeded();
      const scoped = withPresentedScope(app, 'orchestration:read');
      const res = await put(scoped, {
        defaultWorkspaceIsolation: 'worktree',
      });
      expect(res.status).toBe(403);
      expect((await json(res)).error).toContain('Station setting');
      expect(service.updateProject).not.toHaveBeenCalled();
    });

    test('the same caller may still change the model pair', async () => {
      const { service, app } = await seeded();
      const scoped = withPresentedScope(app, 'orchestration:read');
      const res = await put(scoped, { defaultModel: 'claude-sonnet' });
      expect(res.status).toBe(200);
      expect(service.updateProject).toHaveBeenCalledOnce();
    });

    test('a caller holding the Station config write scope may change it', async () => {
      const { service, app } = await seeded();
      const scoped = withPresentedScope(app, 'orchestration:operate');
      const res = await put(scoped, {
        defaultWorkspaceIsolation: 'worktree',
      });
      expect(res.status).toBe(200);
      expect(service.updateProject).toHaveBeenCalledWith(
        'atlas',
        expect.objectContaining({ defaultWorkspaceIsolation: 'worktree' }),
        expect.anything(),
      );
    });

    /**
     * M3: naming the workspace mode at CREATE pins it exactly as durably as
     * naming it on update, so the two entry points must not disagree about
     * what authority that field takes. The refusal path is executed here for
     * the same reason it is on the update path — in production the auth
     * boundary gets there first, which is precisely why nothing else would
     * ever run it.
     */
    test('POST / refuses a workspace mode from a caller below the Station config write scope', async () => {
      const service = createMockProjectService();
      const app = createProjectRoutes(
        service as any,
        createMockStorageAdapter() as any,
        '/tmp',
      );
      const outer = new Hono();
      outer.use('*', async (c, next) => {
        setGrantedPairingScope(c, 'orchestration:read');
        await next();
      });
      outer.route('/', app);

      const refused = await outer.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Atlas',
          slug: 'atlas',
          defaultWorkspaceIsolation: 'worktree',
        }),
      });
      expect(refused.status).toBe(403);
      expect(service.createProject).not.toHaveBeenCalled();

      const allowed = await outer.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Atlas', slug: 'atlas' }),
      });
      expect(allowed.status).toBe(201);
      expect(service.createProject).toHaveBeenCalledOnce();
    });

    test("Station's own internal attestation presents no scope and is not refused", async () => {
      const { service, app } = await seeded();
      const res = await put(app, { defaultWorkspaceIsolation: 'worktree' });
      expect(res.status).toBe(200);
      expect(service.updateProject).toHaveBeenCalledOnce();
    });
  });

  // archive#3315: the static /order segment must reach the reorder handler,
  // never be captured as a project slug by the parameterized routes.
  test('PUT /order persists the sidebar order and refuses an unknown slug', async () => {
    const service = createMockProjectService();
    const app = createProjectRoutes(
      service as any,
      createMockStorageAdapter() as any,
      '/tmp',
    );
    await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Alpha', slug: 'alpha' }),
    });
    await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Beta', slug: 'beta' }),
    });

    const ok = await app.request('/order', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: ['beta', 'alpha'] }),
    });
    expect(ok.status).toBe(200);
    expect(service.reorderProjects).toHaveBeenCalledWith(['beta', 'alpha']);
    expect(service.updateProject).not.toHaveBeenCalled();

    const unknown = await app.request('/order', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: ['ghost'] }),
    });
    expect(unknown.status).toBe(400);
    const invalid = await app.request('/order', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: [] }),
    });
    expect(invalid.status).toBe(400);
  });

  test('POST / rejects unknown scoped project agents when agent catalog is available', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      '/tmp',
      { listAgents: async () => [{ slug: agentId('alpha') }] },
    );
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Test',
        slug: 'test',
        agents: ['alpha', 'missing'],
      }),
    });
    const body = await json(res);
    expect(res.status).toBe(400);
    expect(body.diagnostics?.[0]?.code).toBe('unknown_project_agent');
  });

  test('POST / preserves an explicit empty project agent scope', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      '/tmp',
      { listAgents: async () => [{ slug: agentId('alpha') }] },
    );
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Test',
        slug: 'test',
        agents: [],
      }),
    });
    const body = await json(res);
    expect(res.status).toBe(201);
    expect(body.data.agents).toEqual([]);
  });

  test('POST / preserves unscoped, scoped, and explicitly empty agent scopes', async () => {
    const service = createMockProjectService();
    const app = createProjectRoutes(
      service as any,
      createMockStorageAdapter() as any,
      '/tmp',
      { listAgents: async () => [{ slug: agentId('alpha') }] },
    );

    const scopes = [
      { slug: 'unscoped', expected: undefined },
      { slug: 'scoped', agents: ['alpha'], expected: ['alpha'] },
      { slug: 'empty', agents: [], expected: [] },
    ];

    for (const scope of scopes) {
      const response = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: scope.slug,
          slug: scope.slug,
          ...(scope.agents === undefined ? {} : { agents: scope.agents }),
        }),
      });
      const body = await json(response);

      expect(response.status).toBe(201);
      expect(body.data.agents).toEqual(scope.expected);
    }
  });

  test('POST / rejects a filter entry naming an agent owned by another project (station#1004 §3.3)', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      '/tmp',
      {
        listAgents: async () => [
          { slug: agentId('alpha') },
          { slug: agentId('owned-elsewhere'), project: 'other-project' },
        ],
      },
    );
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Test',
        slug: 'test',
        agents: ['alpha', 'owned-elsewhere'],
      }),
    });
    const body = await json(res);
    expect(res.status).toBe(400);
    expect(body.diagnostics?.[0]?.code).toBe('agent_owned_by_other_project');
  });

  test('POST / accepts omitting owned agents from the filter — they are implicitly available (station#1004 §3.3)', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      '/tmp',
      {
        listAgents: async () => [
          { slug: agentId('alpha') },
          { slug: agentId('owned-by-test'), project: 'test' },
        ],
      },
    );
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Test',
        slug: 'test',
        agents: ['alpha'],
      }),
    });
    const body = await json(res);
    expect(res.status).toBe(201);
    expect(body.data.agents).toEqual(['alpha']);
  });

  test('GET /:slug surfaces stale agent diagnostics without rewriting project scope', async () => {
    const svc = createMockProjectService();
    await svc.createProject({
      name: 'Test',
      slug: 'test',
      agents: ['alpha', 'missing'],
    });
    const app = createProjectRoutes(
      svc as any,
      createMockStorageAdapter() as any,
      '/tmp',
      { listAgents: async () => [{ slug: agentId('alpha') }] },
    );

    const res = await app.request('/test');
    const body = await json(res);

    expect(res.status).toBe(200);
    expect(body.data.agents).toEqual(['alpha', 'missing']);
    expect(body.data._integrityDiagnostics).toEqual([
      expect.objectContaining({
        code: 'unknown_project_agent',
        severity: 'warning',
        refId: 'missing',
      }),
    ]);
    expect((await svc.getProject('test')).agents).toEqual(['alpha', 'missing']);
  });

  test('PUT /:slug accepts null agents to clear an existing project scope', async () => {
    const svc = createMockProjectService();
    await svc.createProject({
      name: 'Test',
      slug: 'test',
      agents: ['alpha'],
    });
    const app = createProjectRoutes(
      svc as any,
      createMockStorageAdapter() as any,
      '/tmp',
      { listAgents: async () => [{ slug: agentId('alpha') }] },
    );
    const res = await app.request('/test', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agents: null }),
    });
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.data.agents).toBeUndefined();
  });

  /**
   * 4-HOME-007. The storage layer distinguishes "this project path is already
   * taken" from "someone else committed first"; the route used to flatten both
   * into the CAS sentence, so a user creating a second 'Audit Alpha' was told
   * "Project storage changed before the operation could commit".
   */
  test('POST / answers a slug collision by name, with the first free slug', async () => {
    const service = createMockProjectService();
    service.createProject.mockRejectedValueOnce(
      new FileStorageAlreadyExistsError(
        "Project 'audit-alpha' already exists",
        'audit-alpha',
      ),
    );
    const app = createProjectRoutes(
      service as any,
      createMockStorageAdapter(['audit-alpha', 'audit-alpha-2']) as any,
      '/tmp',
    );

    const response = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Audit Alpha', slug: 'audit-alpha' }),
    });

    expect(response.status).toBe(409);
    const body = await json(response);
    expect(body.error).toBe("A project called 'Audit Alpha' already exists.");
    expect(body.error).not.toContain('slug');
    expect(body.error).not.toContain('storage changed');
    expect(body.data).toEqual({
      takenSlug: 'audit-alpha',
      suggestedSlug: 'audit-alpha-3',
    });
  });

  test('POST / still reports a genuine write conflict as a storage conflict', async () => {
    const service = createMockProjectService();
    service.createProject.mockRejectedValueOnce(
      new FileStorageConflictError('Project changed before create'),
    );
    const app = createProjectRoutes(
      service as any,
      createMockStorageAdapter() as any,
      '/tmp',
    );

    const response = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Audit Alpha', slug: 'audit-alpha' }),
    });

    expect(response.status).toBe(409);
    expect((await json(response)).error).toBe(
      'Project storage changed before the operation could commit',
    );
  });

  test('PUT /:slug projects an exact revision conflict as 409', async () => {
    const service = createMockProjectService();
    service.updateProject.mockRejectedValueOnce(
      new FileStorageConflictError('Project changed before update'),
    );
    const app = createProjectRoutes(
      service as any,
      createMockStorageAdapter() as any,
      '/tmp',
    );

    const response = await app.request('/test', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Changed' }),
    });

    expect(response.status).toBe(409);
    expect(await json(response)).toEqual({
      success: false,
      error: 'Project storage changed before the operation could commit',
      // Nothing was stored: the page may say so without asking again.
      persisted: false,
    });
  });

  test('GET /:slug returns 404 for missing', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      '/tmp',
    );
    const res = await app.request('/missing');
    expect(res.status).toBe(404);
  });

  test('GET /:slug projects corrupt or unavailable storage as stable 500', async () => {
    const service = createMockProjectService();
    service.getProject.mockRejectedValueOnce(
      new FileStorageUnavailableError(
        'private path: /station/projects/test/project.json',
      ),
    );
    const app = createProjectRoutes(
      service as any,
      createMockStorageAdapter() as any,
      '/tmp',
    );

    const response = await app.request('/test');
    expect(response.status).toBe(500);
    expect(await json(response)).toEqual({
      success: false,
      error: 'Project storage is unavailable',
    });
  });

  test('GET Layout projects corrupt or unavailable storage as stable 500', async () => {
    const storage = createMockStorageAdapter();
    storage.getLayout.mockImplementationOnce(() => {
      throw new FileStorageUnavailableError(
        'private path: /station/projects/test/layouts/coding.json',
      );
    });
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      '/tmp',
    );

    const response = await app.request('/test/layouts/coding');
    expect(response.status).toBe(500);
    expect(await json(response)).toEqual({
      success: false,
      error: 'Layout storage is unavailable',
    });
  });

  // A plugin layout still on a retired key is refused BY NAME rather than read
  // past. Reading `globalSkills` off a layout that declares `globalPrompts`
  // yields `undefined`, and this route SPREADS the result over the stored
  // config — so before the refusal a resolved layout came back looking healthy
  // with its global actions gone (review M1).
  test.each([
    [
      'globalPrompts',
      { globalPrompts: [{ id: 'g1', label: 'Stand up', prompt: 'x' }] },
      "retired layout key 'globalPrompts'",
    ],
    [
      'tabs[].prompts',
      {
        tabs: [
          {
            id: 'main',
            label: 'Main',
            prompts: [{ type: 'prompt', label: 'Summarise', data: 'x' }],
          },
        ],
      },
      "retired layout key 'prompts'",
    ],
  ])(
    'GET /:slug/layouts/:layoutSlug refuses a plugin layout carrying %s',
    async (_label, extra, expected) => {
      const projectHome = createTempProjectHome();
      writePluginLayout(projectHome, 'retired-plugin', {
        slug: 'retired',
        name: 'Retired',
        tabs: [],
        ...extra,
      });
      const storage = createMockStorageAdapter();
      storage.getLayout.mockImplementation(() => ({
        slug: 'retired',
        type: 'chat',
        config: { plugin: 'retired-plugin' },
      }));
      const app = createProjectRoutes(
        createMockProjectService() as any,
        storage as any,
        projectHome,
      );

      const response = await app.request('/test/layouts/retired');
      const body = await json(response);

      expect(response.status).not.toBe(200);
      expect(body.success).toBe(false);
      expect(body.error).toContain(expected);
      expect(body.error).toContain('ADR-0016');
    },
  );

  test('GET /:slug/layouts/:layoutSlug resolves a plugin layout on the current keys', async () => {
    const projectHome = createTempProjectHome();
    writePluginLayout(projectHome, 'current-plugin', {
      slug: 'current',
      name: 'Current',
      globalSkills: [{ id: 'g1', label: 'Stand up', prompt: 'x' }],
      tabs: [
        {
          id: 'main',
          label: 'Main',
          skills: [{ type: 'prompt', label: 'Summarise', data: 'x' }],
        },
      ],
    });
    const storage = createMockStorageAdapter();
    storage.getLayout.mockImplementation(() => ({
      slug: 'current',
      type: 'chat',
      config: { plugin: 'current-plugin' },
    }));
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      projectHome,
    );

    const body = await json(await app.request('/test/layouts/current'));

    expect(body.success).toBe(true);
    expect(body.data.config.globalSkills).toEqual([
      { id: 'g1', label: 'Stand up', prompt: 'x' },
    ]);
    expect(body.data.config.tabs[0].skills).toEqual([
      { type: 'prompt', label: 'Summarise', data: 'x' },
    ]);
  });

  test('GET /:slug/panes derives Browser pane availability from the server deployment fact (#90)', async () => {
    const browserEntry = async (
      browserPaneDeployment?: 'supported' | 'unsupported',
    ) => {
      const app = createProjectRoutes(
        createMockProjectService() as any,
        createMockStorageAdapter() as any,
        createTempProjectHome(),
        browserPaneDeployment ? { browserPaneDeployment } : {},
      );
      const body = await json(await app.request('/test/panes'));
      return body.data.availability.find(
        (entry: any) =>
          entry.descriptorId === WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR_ID,
      );
    };
    // A hosted deployment: refused for the deployment, with that reason.
    const hosted = await browserEntry('unsupported');
    expect(hosted.input.deployment).toEqual({
      state: 'supported',
      capabilities: { 'browser-pane': 'unsupported' },
    });
    expect(hosted.availability).toMatchObject({
      state: 'unsupported',
      reason: { source: 'deployment' },
    });
    // A personal host: the deployment gate passes; what remains is the
    // renderer proof the client supplies.
    const personal = await browserEntry('supported');
    expect(personal.input.deployment.capabilities).toEqual({
      'browser-pane': 'supported',
    });
    expect(personal.availability.reason.source).toBe('renderer');
    // No fact at all fails closed.
    const unknown = await browserEntry();
    expect(unknown.input.deployment.capabilities).toEqual({
      'browser-pane': 'unknown',
    });
    expect(unknown.availability.reason.source).toBe('deployment');
  });

  test('GET /:slug/panes exposes the current data-only built-in Pane catalog', async () => {
    projectOps.add.mockClear();
    projectPaneCatalogDuration.record.mockClear();
    workspacePaneAvailabilityResolutions.add.mockClear();
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      createTempProjectHome(),
    );
    const response = await app.request('/test/panes');
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, data: { version: '1.0' } });
    expect(body.data.descriptors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          renderer: { kind: 'builtin-component', name: 'coding' },
          provenance: { origin: 'builtin' },
          placement: expect.objectContaining({ supportedRegions: ['primary'] }),
        }),
        expect.objectContaining({
          id: 'pane:builtin:workspace-preview:file-preview',
          renderer: {
            kind: 'builtin-component',
            name: 'workspace-file-preview',
          },
        }),
        expect.objectContaining({
          id: 'pane:builtin:workspace-preview:browser-preview',
          renderer: {
            kind: 'builtin-component',
            name: 'workspace-browser-preview',
          },
        }),
      ]),
    );
    // #1969: every issued occurrence binds this Project EXCEPT Device's,
    // which binds nothing at all — a device list is a fact about the
    // Station's host, not about a checkout, so an occurrence claiming a
    // Project would be a binding nothing reads. Asserted as an exact split
    // rather than by relaxing the rule, so a SECOND projectless pane
    // arriving unnoticed still reds this.
    expect(
      body.data.instances
        .filter(
          (pane: any) =>
            pane.descriptorId !== WORKSPACE_DEVICE_PANE_DESCRIPTOR_ID,
        )
        .every((pane: any) => pane.boundContext.projectId === 'test'),
    ).toBe(true);
    const devicePane = body.data.instances.find(
      (pane: any) => pane.descriptorId === WORKSPACE_DEVICE_PANE_DESCRIPTOR_ID,
    );
    expect(devicePane).toBeDefined();
    expect(devicePane.boundContext.projectId).toBeUndefined();
    const descriptor = body.data.descriptors.find(
      (pane: any) => pane.provenance.origin === 'builtin',
    );
    const availability = body.data.availability.find(
      (entry: any) => entry.descriptorId === descriptor.id,
    );
    expect(availability.input).toEqual({
      rollout: 'available',
      distribution: 'enabled',
      renderer: 'unknown',
      context: { project: 'present' },
    });
    expect(
      resolveWorkspacePaneAvailability(
        { ...availability.input, renderer: 'present' },
        descriptor.modes[0].contextRequirement,
      ),
    ).toMatchObject({ state: 'available', reason: { code: 'ready' } });
    expect(body.data.availability).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          descriptorId: 'pane:builtin:workspace-preview:file-preview',
          input: expect.objectContaining({
            rollout: 'available',
            distribution: 'enabled',
            renderer: 'unknown',
            context: { project: 'present' },
          }),
          availability: expect.objectContaining({
            state: 'unsupported',
            reason: expect.objectContaining({ code: 'renderer-unknown' }),
          }),
        }),
      ]),
    );
    expect(
      body.data.availability.find(
        (entry: any) =>
          entry.descriptorId === 'pane:builtin:workspace-preview:file-preview',
      ),
    ).not.toHaveProperty('instanceId');
    expect(projectOps.add).toHaveBeenCalledWith(1, {
      op: 'list_panes',
      outcome: 'success',
    });
    expect(projectPaneCatalogDuration.record).toHaveBeenCalledWith(
      expect.any(Number),
      { outcome: 'success' },
    );
    expect(workspacePaneAvailabilityResolutions.add).toHaveBeenCalledWith(1, {
      descriptor: 'pane:builtin:workspace-preview:file-preview',
      state: 'unsupported',
      reason_code: 'renderer-unknown',
    });
  });

  test('GET /:slug/panes derives Files and Diff context from the configured Project workspace', async () => {
    // The runner may set TMPDIR inside the checkout. The non-Git workspace
    // must live outside it, so the probe cannot find the worktree's .git.
    const scratch = process.platform === 'win32' ? tmpdir() : '/tmp';
    const workspace = createTempProjectHome(scratch);
    const gitWorkspace = createTempProjectHome(scratch);
    mkdirSync(join(gitWorkspace, '.git'));
    const project = (workingDirectory?: string) => ({
      id: 'project-internal-id',
      slug: 'test',
      name: 'Test',
      ...(workingDirectory ? { workingDirectory } : {}),
    });
    const requestCatalog = async (workingDirectory?: string) => {
      const storage = createMockStorageAdapter();
      storage.getProject.mockReturnValue(project(workingDirectory) as any);
      const app = createProjectRoutes(
        createMockProjectService() as any,
        storage as any,
        createTempProjectHome(),
      );
      return await json(await app.request('/test/panes'));
    };
    const paneAvailability = (body: any, descriptorId: string) => {
      const descriptor = body.data.descriptors.find(
        (candidate: any) => candidate.id === descriptorId,
      );
      const projection = body.data.availability.find(
        (candidate: any) => candidate.descriptorId === descriptorId,
      );
      return resolveWorkspacePaneAvailability(
        { ...projection.input, renderer: 'present' },
        descriptor.modes[0].contextRequirement,
      );
    };

    const gitProject = await requestCatalog(gitWorkspace);
    expect(
      paneAvailability(
        gitProject,
        WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
      ),
    ).toMatchObject({ state: 'available', reason: { code: 'ready' } });
    expect(
      paneAvailability(gitProject, WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR_ID),
    ).toMatchObject({ state: 'available', reason: { code: 'ready' } });
    expect(
      paneAvailability(
        gitProject,
        WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID,
      ),
    ).toMatchObject({ state: 'available', reason: { code: 'ready' } });

    const nonGitProject = await requestCatalog(workspace);
    expect(
      paneAvailability(
        nonGitProject,
        WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
      ),
    ).toMatchObject({ state: 'available', reason: { code: 'ready' } });
    expect(
      paneAvailability(nonGitProject, WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR_ID),
    ).toMatchObject({
      state: 'not-configured',
      reason: { code: 'missing-git-repository', source: 'context' },
    });

    const withoutWorkspace = await requestCatalog();
    expect(
      paneAvailability(
        withoutWorkspace,
        WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
      ),
    ).toMatchObject({
      state: 'not-configured',
      reason: { code: 'missing-workspace', source: 'context' },
    });
    expect(
      paneAvailability(
        withoutWorkspace,
        WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID,
      ),
    ).toMatchObject({
      state: 'not-configured',
      reason: { code: 'missing-workspace', source: 'context' },
    });
  });

  test('DELETE /:slug/terminals/:terminalId closes only the route-bound Project terminal', async () => {
    const storage = createMockStorageAdapter();
    storage.getProject.mockImplementation(((slug: string) => {
      if (slug === 'test') return { id: 'project-test', slug };
      if (slug === 'other') return { id: 'project-other', slug };
      throw new Error(`Project '${slug}' not found`);
    }) as any);
    const closeScopedTerminal = vi.fn(
      async (_request: Request, projectId: string, terminalId: string) =>
        projectId === 'project-test' && terminalId === 'term-1',
    );
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      createTempProjectHome(),
      { closeScopedTerminal },
    );

    const accepted = await app.request('/test/terminals/term-1', {
      method: 'DELETE',
    });
    expect(accepted.status).toBe(200);
    expect(await json(accepted)).toEqual({
      success: true,
      data: {
        sessionId: 'term-1',
        projectSlug: 'test',
        terminalId: 'term-1',
      },
    });

    const wrongProject = await app.request('/other/terminals/term-1', {
      method: 'DELETE',
    });
    expect(wrongProject.status).toBe(404);
    expect(closeScopedTerminal).toHaveBeenCalledTimes(2);
    expect(closeScopedTerminal).toHaveBeenLastCalledWith(
      expect.any(Request),
      'project-other',
      'term-1',
    );
  });

  test("DELETE /:slug ends the deleted Project's terminal sessions by its id", async () => {
    const storage = createMockStorageAdapter();
    storage.getProject.mockImplementation(((slug: string) => {
      if (slug === 'test') return { id: 'project-test', slug };
      throw new Error(`Project '${slug}' not found`);
    }) as any);
    const projectService = createMockProjectService();
    const endProjectTerminals = vi.fn(async (_projectId: string) => {
      throw new Error('a shell would not end');
    });
    const app = createProjectRoutes(
      projectService as any,
      storage as any,
      createTempProjectHome(),
      { endProjectTerminals },
    );

    const deleted = await app.request('/test', { method: 'DELETE' });
    // A shell that will not end never turns the finished delete into a failure.
    expect(deleted.status).toBe(200);
    expect(projectService.deleteProject).toHaveBeenCalledWith(
      expect.objectContaining({ value: { id: 'project-test', slug: 'test' } }),
    );
    expect(endProjectTerminals).toHaveBeenCalledExactlyOnceWith('project-test');
  });

  test('DELETE /:slug/terminals/:terminalId answers 503 without terminal sessions', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      createTempProjectHome(),
      {},
    );
    const response = await app.request('/test/terminals/term-1', {
      method: 'DELETE',
    });
    expect(response.status).toBe(503);
  });

  test('GET /:slug/panes binds the canonical Project id rather than its route slug', async () => {
    const storage = createMockStorageAdapter();
    storage.getProject.mockReturnValue({
      id: 'project-internal-id',
      slug: 'test',
      name: 'Test',
      workingDirectory: '/tmp',
      agents: ['alpha'],
    });
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      createTempProjectHome(),
    );

    const body = await json(await app.request('/test/panes'));
    // Select the layout-derived instance by IDENTITY, never by array position:
    // the catalog also carries built-in panes (archive#2201 added the chat
    // pane), and a positional pick silently retargets this assertion at
    // whichever pane happens to sort first.
    const instance = body.data.instances.find((candidate: any) =>
      decodeURIComponent(candidate.instanceId).includes(
        'project:project-internal-id:source:',
      ),
    );
    expect(instance).toBeDefined();

    expect(body.data.descriptors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provenance: { origin: 'builtin' } }),
      ]),
    );
    expect(instance.boundContext.projectId).toBe('project-internal-id');
    expect(body.data.projectSlug).toBe('test');
    expect(decodeURIComponent(instance.instanceId)).toContain(
      'project:project-internal-id:source:',
    );
    expect(decodeURIComponent(instance.stateKey)).toContain(
      'project:project-internal-id:source:',
    );
  });

  test('GET /:slug/panes keeps same-tab built-in renderers from separate plugin contributors independent', async () => {
    const first = {
      id: 'plugin:one:shared-layout',
      source: 'plugin',
      plugin: 'one',
      name: 'One',
      slug: 'shared-layout',
      type: 'review',
      sourceIdentity: { id: 'one', kind: 'local', source: 'plugins/one' },
      contribution: {
        id: 'plugin:one:shared-layout',
        version: '1.0.0',
        sourceIdentity: { id: 'one', kind: 'local', source: 'plugins/one' },
        provenance: { origin: 'plugin', pluginId: 'one' },
      },
      lifecycle: {
        itemId: 'plugin:one:shared-layout',
        state: 'installed',
        source: 'one',
      },
      visible: true,
      installable: false,
      enabled: true,
      policy: {},
    } as const;
    const second = {
      ...first,
      id: 'plugin:two:shared-layout',
      plugin: 'two',
      sourceIdentity: { id: 'two', kind: 'local', source: 'plugins/two' },
      contribution: {
        id: 'plugin:two:shared-layout',
        version: '2.0.0',
        sourceIdentity: { id: 'two', kind: 'local', source: 'plugins/two' },
        provenance: { origin: 'plugin', pluginId: 'two' },
      },
      lifecycle: {
        itemId: 'plugin:two:shared-layout',
        state: 'installed',
        source: 'two',
      },
    } as const;
    const definitions = new Map<string, any>([
      [
        first.id,
        {
          item: first,
          pluginName: 'one',
          definition: {
            name: 'One',
            slug: 'shared-layout',
            type: 'review',
            tabs: [
              {
                id: 'shared',
                label: 'Shared',
                component: { kind: 'builtin-component', name: 'file-tree' },
              },
            ],
          },
        },
      ],
      [
        second.id,
        {
          item: second,
          pluginName: 'two',
          definition: {
            name: 'Two',
            slug: 'shared-layout',
            type: 'review',
            tabs: [
              {
                id: 'shared',
                label: 'Different shared label',
                component: { kind: 'builtin-component', name: 'file-tree' },
              },
            ],
          },
        },
      ],
    ]);
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      createTempProjectHome(),
      {
        layoutCatalog: {
          listLayouts: () => [first, second],
          resolveForCatalog: (id: string) => definitions.get(id),
        } as any,
      },
    );

    const response = await app.request('/test/panes');
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body.data.descriptors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'pane:plugin%3Aone:shared-layout:shared',
          name: 'Shared',
          renderer: { kind: 'builtin-component', name: 'file-tree' },
          provenance: { origin: 'plugin', pluginId: 'one' },
        }),
        expect.objectContaining({
          id: 'pane:plugin%3Atwo:shared-layout:shared',
          name: 'Different shared label',
          renderer: { kind: 'builtin-component', name: 'file-tree' },
          provenance: { origin: 'plugin', pluginId: 'two' },
        }),
      ]),
    );
    // The 8 layout/plugin-derived instances this case builds, plus Chat and
    // Work Board, which are fixed Project panes.
    expect(body.data.instances).toHaveLength(
      8 + FIXED_PROJECT_PANE_INSTANCE_DESCRIPTOR_IDS.length,
    );
    expect(
      body.data.instances.map((instance: any) => instance.descriptorId),
    ).toEqual(
      expect.arrayContaining(FIXED_PROJECT_PANE_INSTANCE_DESCRIPTOR_IDS),
    );
    expectProjectEvidencePaneInstances(body.data.instances, 'test');
    expect(
      body.data.instances
        .filter((instance: any) =>
          instance.descriptorId.includes('shared-layout'),
        )
        .map((instance: any) => instance.descriptorId)
        .sort(),
    ).toEqual([
      'pane:plugin%3Aone:shared-layout:shared',
      'pane:plugin%3Atwo:shared-layout:shared',
    ]);
  });

  test('GET /:slug/panes accepts depth-32 MCP arguments and bounds depth 33', async () => {
    const depthPlugin = {
      id: 'plugin:depth:boundary',
      source: 'plugin',
      plugin: 'depth',
      name: 'Depth boundary',
      slug: 'depth-boundary',
      type: 'review',
      sourceIdentity: { id: 'depth', kind: 'local', source: 'plugins/depth' },
      contribution: {
        id: 'plugin:depth:boundary',
        version: '1.0.0',
        sourceIdentity: {
          id: 'depth',
          kind: 'local',
          source: 'plugins/depth',
        },
        provenance: { origin: 'plugin', pluginId: 'depth' },
      },
      lifecycle: {
        itemId: 'plugin:depth:boundary',
        state: 'installed',
        source: 'depth',
      },
      visible: true,
      installable: false,
      enabled: true,
      policy: {},
    } as const;
    const appAtDepth = (depth: number) =>
      createProjectRoutes(
        createMockProjectService() as any,
        createMockStorageAdapter() as any,
        createTempProjectHome(),
        {
          layoutCatalog: {
            listLayouts: () => [depthPlugin],
            resolveForCatalog: () => ({
              item: depthPlugin,
              pluginName: 'depth',
              definition: {
                name: 'Depth boundary',
                slug: 'depth-boundary',
                type: 'review',
                tabs: [
                  {
                    id: 'mcp-depth',
                    label: 'MCP depth',
                    component: {
                      kind: 'mcp-tool-ui',
                      ref: 'depth-mcp/arguments',
                      initialArguments: nestedInitialArguments(depth),
                    },
                  },
                ],
              },
            }),
          } as any,
        },
      );

    const accepted = await appAtDepth(32).request('/test/panes');
    expect(accepted.status).toBe(200);
    const acceptedBody = await json(accepted);
    expect(acceptedBody.data.descriptors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          renderer: {
            kind: 'mcp-tool-ui',
            ref: 'depth-mcp/arguments',
            initialArguments: nestedInitialArguments(32),
          },
          provenance: {
            origin: 'plugin',
            pluginId: 'depth',
            mcpServerId: 'depth-mcp',
          },
        }),
      ]),
    );
    expect(
      acceptedBody.data.descriptors.map((descriptor: any) => descriptor.id),
    ).toEqual(
      expect.arrayContaining(FIXED_PROJECT_PANE_DESCRIPTOR_IDS_DECLARED),
    );
    expectProjectEvidencePaneInstances(acceptedBody.data.instances, 'test');

    const rejected = await appAtDepth(33).request('/test/panes');
    expect(rejected.status).toBe(500);
    expect(await json(rejected)).toEqual({
      success: false,
      error: 'Workspace Pane catalog is unavailable',
    });
  });

  test('GET /:slug/panes returns 404 for an unknown project', async () => {
    const storage = createMockStorageAdapter();
    storage.getProject.mockImplementation(() => {
      throw new Error('not found');
    });
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      createTempProjectHome(),
    );

    const response = await app.request('/missing/panes');
    expect(response.status).toBe(404);
    expect(await json(response)).toEqual({
      success: false,
      error: 'Project not found',
    });
  });

  test('GET /:slug/panes returns 400 for invalid client input', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      createTempProjectHome(),
    );

    const response = await app.request('/bad%2Fslug/panes');
    expect(response.status).toBe(400);
    expect(await json(response)).toEqual({
      success: false,
      error: 'Invalid project slug',
    });
  });

  test('GET /:slug/panes returns bounded 5xx errors for catalog failures', async () => {
    projectOps.add.mockClear();
    projectPaneCatalogDuration.record.mockClear();
    routesLogger.error.mockClear();
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      createTempProjectHome(),
      {
        layoutCatalog: {
          listLayouts: () => {
            throw new Error('secret path /private/station-layout.json');
          },
        } as any,
      },
    );

    const response = await app.request('/test/panes');
    const body = await json(response);
    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false,
      error: 'Workspace Pane catalog is unavailable',
    });
    expect(JSON.stringify(body)).not.toContain('private');
    // The cause stays out of the response but must reach the server log with
    // the project identity (archive#2549).
    expect(routesLogger.error).toHaveBeenCalledWith(
      'Workspace Pane catalog read failed',
      {
        projectSlug: 'test',
        error: 'secret path /private/station-layout.json',
      },
    );
    expect(projectOps.add).toHaveBeenCalledWith(1, {
      op: 'list_panes',
      outcome: 'failure',
    });
    expect(projectPaneCatalogDuration.record).toHaveBeenCalledWith(
      expect.any(Number),
      { outcome: 'failure' },
    );
  });

  test('GET /layouts/available offers Tasks and Session Board and omits the retired starters', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      createTempProjectHome(),
    );

    const response = await app.request('/layouts/available');
    const body = await json(response);

    expect(response.status).toBe(200);
    const ids = body.data.map((layout: { id: string }) => layout.id);
    expect(ids).not.toContain('builtin:coding');
    expect(ids).not.toContain('builtin:review');
    expect(
      body.data.find((layout: any) => layout.id === 'builtin:tasks'),
    ).toMatchObject({
      source: 'builtin',
      name: 'Tasks',
      slug: 'tasks',
      type: 'tasks',
      lifecycle: { state: 'installed' },
    });
    expect(
      body.data.find((layout: any) => layout.id === 'builtin:session-board'),
    ).toMatchObject({
      source: 'builtin',
      name: 'Session Board',
      slug: 'session-board',
      type: 'session-board',
      lifecycle: { state: 'installed' },
    });
  });

  test('POST /:slug/layouts/apply applies an enabled built-in catalog item', async () => {
    const storage = createMockStorageAdapter();
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      createTempProjectHome(),
    );
    const response = await app.request('/test/layouts/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layoutId: 'builtin:coding' }),
    });
    const body = await json(response);
    expect(response.status).toBe(201);
    expect(body.data).toMatchObject({
      slug: 'coding',
      type: 'coding',
      catalogContribution: {
        id: 'builtin:coding',
        version: '1.0.0',
        provenance: { origin: 'builtin' },
      },
      config: { workingDirectory: '/tmp' },
    });
    expect(storage.createLayout).toHaveBeenCalledWith(
      'test',
      expect.objectContaining({ slug: 'coding' }),
    );

    const duplicateResponse = await app.request('/test/layouts/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layoutId: 'builtin:coding' }),
    });
    const duplicateBody = await json(duplicateResponse);
    expect(duplicateResponse.status).toBe(201);
    expect(duplicateBody.data.slug).toBe('coding-2');
  });

  test('POST /:slug/layouts/apply applies the Session Board catalog item', async () => {
    const storage = createMockStorageAdapter();
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      createTempProjectHome(),
    );
    const response = await app.request('/test/layouts/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layoutId: 'builtin:session-board' }),
    });
    const body = await json(response);
    expect(response.status).toBe(201);
    expect(body.data).toMatchObject({
      slug: 'session-board',
      type: 'session-board',
      config: {},
    });
    expect(storage.createLayout).toHaveBeenCalledWith(
      'test',
      expect.objectContaining({ slug: 'session-board', type: 'session-board' }),
    );
  });

  test('POST /:slug/layouts/apply keeps a concurrent catalog create from overwriting', async () => {
    const storage = createMockStorageAdapter();
    const created = new Set<string>();
    storage.listLayouts.mockReturnValue([]);
    storage.createLayout.mockImplementation((_slug: string, layout: any) => {
      if (created.has(layout.slug)) {
        throw new FileStorageConflictError(
          `Layout '${layout.slug}' already exists`,
        );
      }
      created.add(layout.slug);
    });
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      createTempProjectHome(),
    );
    const request = () =>
      app.request('/test/layouts/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layoutId: 'builtin:session-board' }),
      });

    const [first, second] = await Promise.all([request(), request()]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    expect(created).toEqual(new Set(['session-board']));
  });

  test('plugin namespace conflict occurs before any catalog Layout effect', async () => {
    const storage = createMockStorageAdapter();
    storage.projectRevision.mockReturnValueOnce({
      value: storage.getProject('test'),
      replace: vi
        .fn()
        .mockRejectedValue(
          new FileStorageConflictError('concurrent Project update'),
        ),
      remove: vi.fn(),
      createLayout: vi.fn(),
    });
    const layoutCatalog = {
      resolveForApply: () => ({
        item: { source: 'plugin' },
        pluginName: 'docs-plugin',
        definition: {
          type: 'coding',
          name: 'Docs',
          slug: 'docs',
          tabs: [],
        },
      }),
      getPluginManifest: () => ({
        name: 'docs-plugin',
        knowledge: {
          namespaces: [
            { id: 'plugin-docs', label: 'Plugin docs', behavior: 'rag' },
          ],
        },
      }),
      listLayouts: () => [],
    };
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      '/tmp',
      { layoutCatalog: layoutCatalog as any, listAgents: async () => [] },
    );

    const response = await app.request('/test/layouts/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layoutId: 'plugin:docs-plugin' }),
    });

    expect(response.status).toBe(409);
    expect(storage.createLayout).not.toHaveBeenCalled();
  });

  test('POST /:slug/layouts/apply rejects a traversal-shaped project slug before storage', async () => {
    const storage = createMockStorageAdapter();
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      createTempProjectHome(),
    );

    const response = await app.request('/..evil/layouts/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layoutId: 'builtin:coding' }),
    });
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(body.error).toContain('Invalid project slug');
    expect(storage.listLayouts).not.toHaveBeenCalled();
    expect(storage.getProject).not.toHaveBeenCalled();
    expect(storage.saveLayout).not.toHaveBeenCalled();
    expect(storage.createLayout).not.toHaveBeenCalled();
  });

  test('POST /:slug/layouts rejects a traversal layout slug before storage', async () => {
    const storage = createMockStorageAdapter();
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      '/tmp',
    );
    const res = await app.request('/test/layouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: '../outside',
        name: 'Unsafe',
        type: 'chat',
      }),
    });
    expect(res.status).toBe(400);
    expect(storage.createLayout).not.toHaveBeenCalled();
  });

  test('POST /:slug/layouts strips a client-supplied catalog contribution', async () => {
    const storage = createMockStorageAdapter();
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      '/tmp',
    );
    const forgedContribution = {
      id: 'plugin:forged:review',
      version: '999.0.0',
      sourceIdentity: {
        id: 'forged',
        kind: 'local',
        source: 'plugins/forged',
      },
      provenance: { origin: 'plugin', pluginId: 'forged' },
    };

    const res = await app.request('/test/layouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'manual-layout',
        name: 'Manual',
        type: 'chat',
        catalogContribution: forgedContribution,
      }),
    });
    const body = await json(res);

    expect(res.status).toBe(201);
    expect(body.data).not.toHaveProperty('catalogContribution');
    expect(storage.getLayout('test', 'manual-layout')).not.toHaveProperty(
      'catalogContribution',
    );
  });

  test('POST /:slug/layouts is create-only and never overwrites a deterministic layout slug', async () => {
    const storage = createMockStorageAdapter();
    await storage.saveLayout('test', {
      slug: 'kit-knowledge-2',
      name: 'Existing Kit layout',
      type: 'kit-observability',
      config: { kit: { contributionRef: 'knowledge', incarnation: 2 } },
    });
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      '/tmp',
    );

    const res = await app.request('/test/layouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'kit-knowledge-2',
        name: 'Replacement attempt',
        type: 'kit-observability',
      }),
    });

    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({
      success: false,
      error: 'Project storage changed before the operation could commit',
    });
    expect(storage.getLayout('test', 'kit-knowledge-2').name).toBe(
      'Existing Kit layout',
    );
  });

  test('POST /:slug/layouts preserves mixed layout tab component refs', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      '/tmp',
    );
    const tabs = [
      { id: 'legacy', label: 'Legacy', component: 'legacy-panel' },
      {
        id: 'plugin',
        label: 'Plugin',
        component: { kind: 'plugin-component', name: 'plugin-panel' },
      },
      {
        id: 'builtin',
        label: 'Builtin',
        component: { kind: 'builtin-component', name: 'default' },
      },
      {
        id: 'mcp',
        label: 'MCP',
        component: {
          kind: 'mcp-tool-ui',
          ref: 'station-control/list_project_layouts',
          displayMode: 'fullscreen',
          fallbackComponent: 'mcp-fallback',
          initialArguments: { projectSlug: 'test' },
          approvalPolicy: 'read-only',
        },
      },
    ];

    const res = await app.request('/test/layouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'mixed-layout',
        name: 'Mixed',
        type: 'chat',
        config: { tabs },
      }),
    });
    const body = await json(res);

    expect(res.status).toBe(201);
    expect(body.data.config.tabs).toEqual(tabs);
  });

  test('PUT /:slug/layouts/:layoutSlug preserves structured component refs', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      '/tmp',
    );
    const tabs = [
      { id: 'legacy', label: 'Legacy', component: 'legacy-panel' },
      {
        id: 'plugin',
        label: 'Plugin',
        component: { kind: 'plugin-component', name: 'plugin-panel' },
      },
      {
        id: 'builtin',
        label: 'Builtin',
        component: { kind: 'builtin-component', name: 'default' },
      },
      {
        id: 'mcp',
        label: 'MCP',
        component: {
          kind: 'mcp-tool-ui',
          ref: 'station-control/list_project_layouts',
        },
      },
    ];

    const res = await app.request('/test/layouts/mixed-layout', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'mixed-layout',
        name: 'Mixed',
        type: 'chat',
        config: { tabs },
      }),
    });
    const body = await json(res);

    expect(res.status).toBe(200);
    expect(body.data.config.tabs).toEqual(tabs);
  });

  test('PUT /:slug/layouts/:layoutSlug retains a server-issued catalog contribution', async () => {
    const storage = createMockStorageAdapter();
    const contribution = {
      id: 'plugin:installed:review',
      version: '1.2.3',
      sourceIdentity: {
        id: 'installed',
        kind: 'local',
        source: 'plugins/installed',
      },
      provenance: { origin: 'plugin', pluginId: 'installed' },
    };
    await storage.saveLayout('test', {
      id: 'layout-1',
      projectSlug: 'test',
      slug: 'review',
      name: 'Review',
      type: 'chat',
      config: {},
      createdAt: '2026-08-09T00:00:00.000Z',
      updatedAt: '2026-08-09T00:00:00.000Z',
      catalogContribution: contribution,
    });
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      '/tmp',
    );

    const res = await app.request('/test/layouts/review', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Renamed review',
        catalogContribution: {
          ...contribution,
          version: '999.0.0',
        },
      }),
    });
    const body = await json(res);

    expect(res.status).toBe(200);
    expect(body.data.catalogContribution).toEqual(contribution);
    expect(storage.getLayout('test', 'review').catalogContribution).toEqual(
      contribution,
    );
  });

  test('layout GET and DELETE reject decoded and double-encoded traversal before storage', async () => {
    const storage = createMockStorageAdapter();
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      '/tmp',
    );
    // URL normalizes a single-encoded dot segment before Hono can route it;
    // the double-encoded form reaches the handler and is rejected after decode.
    for (const path of [
      '/test/layouts/%252e%252e',
      '/test/layouts/safe%252fsecret',
    ]) {
      const get = await app.request(path);
      expect(get.status).toBe(400);
      const deleted = await app.request(path, { method: 'DELETE' });
      expect(deleted.status).toBe(400);
    }
    expect(storage.getLayout).not.toHaveBeenCalled();
    expect(storage.deleteLayout).not.toHaveBeenCalled();
  });

  test('PUT layout path identity wins over the body slug', async () => {
    const storage = createMockStorageAdapter();
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      '/tmp',
    );
    const mismatch = await app.request('/test/layouts/safe-layout', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'config', name: 'Attempt', type: 'chat' }),
    });
    expect(mismatch.status).toBe(409);
    expect(storage.saveLayout).not.toHaveBeenCalled();

    const normal = await app.request('/test/layouts/safe-layout', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Safe', type: 'chat' }),
    });
    expect(normal.status).toBe(200);
    expect(storage.layoutRevision).toHaveBeenCalledWith('test', 'safe-layout');
    expect(storage.getLayout('test', 'safe-layout')).toEqual(
      expect.objectContaining({ slug: 'safe-layout' }),
    );
  });

  test('POST /:slug/layouts rejects malformed structured component refs', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      '/tmp',
    );

    const res = await app.request('/test/layouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'bad-layout',
        name: 'Bad',
        type: 'chat',
        config: {
          tabs: [
            {
              id: 'mcp',
              label: 'MCP',
              component: { kind: 'mcp-tool-ui', ref: 'not-slash-form' },
            },
          ],
        },
      }),
    });
    const body = await json(res);

    expect(res.status).toBe(400);
    expect(JSON.stringify(body.details)).toContain('<serverId>/<toolName>');
  });

  test('POST /:slug/layouts rejects layout agents outside the project scope', async () => {
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      '/tmp',
      {
        listAgents: async () => [
          { slug: agentId('alpha') },
          { slug: agentId('beta') },
        ],
      },
    );
    const res = await app.request('/test/layouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'new-layout',
        name: 'New',
        type: 'chat',
        config: { availableAgents: ['beta'] },
      }),
    });
    const body = await json(res);
    expect(res.status).toBe(400);
    expect(body.diagnostics?.[0]?.code).toBe(
      'layout_agent_outside_project_scope',
    );
  });

  test('POST /:slug/layouts/from-plugin preserves mixed plugin layout component refs', async () => {
    const projectHomeDir = createTempProjectHome();
    const tabs = [
      { id: 'legacy', label: 'Legacy', component: 'legacy-panel' },
      {
        id: 'plugin',
        label: 'Plugin',
        component: { kind: 'plugin-component', name: 'plugin-panel' },
      },
      {
        id: 'builtin',
        label: 'Builtin',
        component: { kind: 'builtin-component', name: 'default' },
      },
      {
        id: 'mcp',
        label: 'MCP',
        component: {
          kind: 'mcp-tool-ui',
          ref: 'station-control/list_project_layouts',
          displayMode: 'inline',
          approvalPolicy: 'inherit',
        },
      },
    ];
    writePluginLayout(projectHomeDir, 'mixed-plugin', {
      name: 'Mixed Plugin',
      slug: 'mixed-plugin-layout',
      icon: 'M',
      description: 'Mixed component refs',
      tabs,
    });
    const app = createProjectRoutes(
      createMockProjectService() as any,
      createMockStorageAdapter() as any,
      projectHomeDir,
    );

    const res = await app.request('/test/layouts/from-plugin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plugin: 'mixed-plugin' }),
    });
    const body = await json(res);

    expect(res.status).toBe(201);
    expect(body.data.config.tabs).toEqual(tabs);
    expect(body.data.catalogContribution).toEqual({
      id: 'plugin:mixed-plugin:mixed-plugin-layout',
      version: '1.2.3',
      sourceIdentity: {
        id: 'mixed-plugin',
        kind: 'local',
        source: 'plugins/mixed-plugin',
      },
      provenance: { origin: 'plugin', pluginId: 'mixed-plugin' },
    });
  });

  test('GET /:slug/layouts/:layoutSlug preserves fresh structured refs from plugin layouts', async () => {
    const projectHomeDir = createTempProjectHome();
    const tabs = [
      { id: 'legacy', label: 'Legacy', component: 'legacy-panel' },
      {
        id: 'plugin',
        label: 'Plugin',
        component: { kind: 'plugin-component', name: 'plugin-panel' },
      },
      {
        id: 'builtin',
        label: 'Builtin',
        component: { kind: 'builtin-component', name: 'default' },
      },
      {
        id: 'mcp',
        label: 'MCP',
        component: {
          kind: 'mcp-tool-ui',
          ref: 'station-control/list_project_layouts',
        },
      },
    ];
    writePluginLayout(projectHomeDir, 'mixed-plugin', {
      name: 'Mixed Plugin',
      slug: 'mixed-plugin-layout',
      tabs,
    });
    const storage = createMockStorageAdapter();
    await storage.saveLayout('test', {
      slug: 'mixed-plugin-layout',
      name: 'Mixed Plugin',
      type: 'chat',
      config: { plugin: 'mixed-plugin' },
    });
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      projectHomeDir,
    );

    const res = await app.request('/test/layouts/mixed-plugin-layout');
    const body = await json(res);

    expect(res.status).toBe(200);
    expect(body.data.config.tabs).toEqual(tabs);
  });

  test('GET /:slug/layouts/:layoutSlug synthesizes plugin provenance for legacy persisted layouts without replacing stored provenance', async () => {
    const projectHomeDir = createTempProjectHome();
    writePluginLayout(projectHomeDir, 'knowledge-docs-starter', {
      name: 'Knowledge Docs',
      slug: 'knowledge-docs',
      type: 'chat',
      tabs: [{ id: 'library', component: 'library' }],
    });
    const storage = createMockStorageAdapter();
    await storage.saveLayout('test', {
      id: 'legacy-layout',
      projectSlug: 'test',
      slug: 'knowledge-docs',
      name: 'Knowledge Docs',
      type: 'chat',
      config: { plugin: 'knowledge-docs-starter' },
      createdAt: '2026-08-12T00:00:00.000Z',
      updatedAt: '2026-08-12T00:00:00.000Z',
    });
    const storedContribution = {
      id: 'plugin:knowledge-docs-starter:stored-layout',
      version: '0.9.0',
      sourceIdentity: {
        id: 'knowledge-docs-starter',
        kind: 'local',
        source: 'plugins/knowledge-docs-starter',
      },
      provenance: {
        origin: 'plugin',
        pluginId: 'knowledge-docs-starter',
      },
    };
    await storage.saveLayout('test', {
      id: 'stored-layout',
      projectSlug: 'test',
      slug: 'stored',
      name: 'Stored',
      type: 'chat',
      config: { plugin: 'knowledge-docs-starter' },
      catalogContribution: storedContribution,
      createdAt: '2026-08-12T00:00:00.000Z',
      updatedAt: '2026-08-12T00:00:00.000Z',
    });
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      projectHomeDir,
    );

    const legacyResponse = await app.request('/test/layouts/knowledge-docs');
    const legacyBody = await json(legacyResponse);
    const storedResponse = await app.request('/test/layouts/stored');
    const storedBody = await json(storedResponse);

    expect(legacyResponse.status).toBe(200);
    expect(legacyBody.data.catalogContribution).toEqual({
      id: 'plugin:knowledge-docs-starter:knowledge-docs',
      version: '1.2.3',
      sourceIdentity: {
        id: 'knowledge-docs-starter',
        kind: 'local',
        source: 'plugins/knowledge-docs-starter',
      },
      provenance: {
        origin: 'plugin',
        pluginId: 'knowledge-docs-starter',
      },
    });
    expect(storage.getLayout('test', 'knowledge-docs')).not.toHaveProperty(
      'catalogContribution',
    );
    expect(storedResponse.status).toBe(200);
    expect(storedBody.data.catalogContribution).toEqual(storedContribution);
  });

  test('GET /:slug/layouts/:layoutSlug does not synthesize provenance for an uninstalled legacy plugin', async () => {
    const storage = createMockStorageAdapter();
    await storage.saveLayout('test', {
      id: 'uninstalled-layout',
      projectSlug: 'test',
      slug: 'uninstalled',
      name: 'Uninstalled plugin layout',
      type: 'chat',
      config: { plugin: 'uninstalled-plugin' },
      createdAt: '2026-08-12T00:00:00.000Z',
      updatedAt: '2026-08-12T00:00:00.000Z',
    });
    const app = createProjectRoutes(
      createMockProjectService() as any,
      storage as any,
      createTempProjectHome(),
    );

    const response = await app.request('/test/layouts/uninstalled');
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body.data).not.toHaveProperty('catalogContribution');
  });

  test('DELETE /:slug/layouts/:layoutSlug deletes layout', async () => {
    // The positive control for the traversal refusal in 'layout GET and
    // DELETE reject decoded and double-encoded traversal', over real
    // storage: the named layout is gone and its sibling is not.
    const projectHomeDir = createTempProjectHome();
    const storage = new FileStorageAdapter(projectHomeDir);
    const app = createProjectRoutes(
      new ProjectService(storage) as any,
      storage as any,
      projectHomeDir,
      { listAgents: async () => [] },
    );
    await putProject(storage, {
      id: 'project-1',
      slug: 'demo',
      name: 'Demo',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
    } as any);
    for (const slug of ['old', 'kept']) {
      const created = await app.request('/demo/layouts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, name: slug, type: 'chat' }),
      });
      expect(created.status).toBe(201);
    }

    const res = await app.request('/demo/layouts/old', { method: 'DELETE' });

    expect(res.status).toBe(200);
    expect(storage.listLayouts('demo').map(({ slug }) => slug)).toEqual([
      'kept',
    ]);
  });

  // archive#597 — projectCreateSchema allows an omitted slug, but the real
  // FileStorageAdapter previously threw `ERR_INVALID_ARG_TYPE` building the
  // on-disk path from `config.slug`, surfacing as a bare 500. Wire the real
  // ProjectService + FileStorageAdapter (not the route-level mocks above) so
  // this exercises the exact failing request shape end to end.
  describe('POST / with a real ProjectService + FileStorageAdapter (#597)', () => {
    function createRealApp() {
      const projectHomeDir = createTempProjectHome();
      const storage = new FileStorageAdapter(projectHomeDir);
      const projectService = new ProjectService(storage);
      const app = createProjectRoutes(
        projectService as any,
        storage as any,
        projectHomeDir,
      );
      return { app, storage };
    }

    test('creating a project without a slug derives one instead of 500ing', async () => {
      const { app, storage } = createRealApp();
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'My Cool Project' }),
      });
      const body = await json(res);

      expect(res.status).toBe(201);
      expect(body.success).toBe(true);
      expect(body.data.slug).toBe('my-cool-project');
      expect(() => storage.getProject('my-cool-project')).not.toThrow();
    });

    test('creating a project with a blank slug derives one instead of 500ing', async () => {
      const { app } = createRealApp();
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Blank Slug', slug: '' }),
      });
      const body = await json(res);

      expect(res.status).toBe(201);
      expect(body.data.slug).toBe('blank-slug');
    });

    test('rejects an empty saved default environment id', async () => {
      const { app } = createRealApp();
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Invalid Environment',
          defaultEnvironment: { kind: 'saved', id: '' },
        }),
      });

      expect(res.status).toBe(400);
    });

    test('round-trips a saved default environment without filling current defaults', async () => {
      const { app, storage } = createRealApp();
      const createResponse = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Remote Project',
          defaultEnvironment: { kind: 'saved', id: 'env-remote' },
        }),
      });
      const created = await json(createResponse);
      const readResponse = await app.request(`/${created.data.slug}`);
      const read = await json(readResponse);

      expect(createResponse.status).toBe(201);
      expect(read.data.defaultEnvironment).toEqual({
        kind: 'saved',
        id: 'env-remote',
      });
      expect(storage.getProject(created.data.slug).defaultEnvironment).toEqual({
        kind: 'saved',
        id: 'env-remote',
      });

      const localResponse = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Local Project' }),
      });
      const local = await json(localResponse);
      expect(local.data).not.toHaveProperty('defaultEnvironment');

      const clearResponse = await app.request(`/${created.data.slug}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultEnvironment: { kind: 'current' } }),
      });
      const cleared = await json(clearResponse);
      expect(clearResponse.status).toBe(200);
      expect(cleared.data).not.toHaveProperty('defaultEnvironment');
      expect(storage.getProject(created.data.slug)).not.toHaveProperty(
        'defaultEnvironment',
      );
    });

    test('partial layout rename preserves the stored definition and keeps it readable', async () => {
      const { app, storage } = createRealApp();
      const now = '2026-08-01T00:00:00.000Z';
      await putProject(storage, {
        id: 'project-1',
        slug: 'real-project',
        name: 'Real Project',
        createdAt: now,
        updatedAt: now,
      });
      await storage.createLayout('real-project', {
        id: 'layout-1',
        projectSlug: 'real-project',
        slug: 'coding',
        name: 'Original',
        type: 'coding',
        description: 'Preserved description',
        config: { workingDirectory: '/workspace', tabs: [] },
        createdAt: now,
        updatedAt: now,
      });

      const renamed = await app.request('/real-project/layouts/coding', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed' }),
      });
      expect(renamed.status).toBe(200);
      expect(storage.getLayout('real-project', 'coding')).toMatchObject({
        id: 'layout-1',
        slug: 'coding',
        projectSlug: 'real-project',
        name: 'Renamed',
        type: 'coding',
        description: 'Preserved description',
        // archive#1497 — the rename still preserves the stored definition
        // (`tabs` survives, which is what this test is about), but a coding
        // layout's `workingDirectory` is no longer persisted: the seeded
        // pre-fix copy is cleared by this write and the value is derived from
        // the owning project on read. See
        // `__tests__/layout-working-directory.test.ts`.
        config: { tabs: [] },
        createdAt: now,
      });
      // `toMatchObject` above is recursive-partial and would also pass with the
      // stale copy still present, so the clearing needs its own exact
      // assertion. (The on-disk proof lives in
      // `layout-working-directory.test.ts`; this keeps the claim in the
      // comment above true of this test too.)
      expect(storage.getLayout('real-project', 'coding').config).toEqual({
        tabs: [],
      });
      expect(await app.request('/real-project/layouts/coding')).toHaveProperty(
        'status',
        200,
      );
      expect(await app.request('/real-project/layouts')).toHaveProperty(
        'status',
        200,
      );

      const identityMismatch = await app.request(
        '/real-project/layouts/coding',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'other-layout', name: 'Rejected' }),
        },
      );
      expect(identityMismatch.status).toBe(409);
      expect(storage.getLayout('real-project', 'coding').name).toBe('Renamed');

      const missing = await app.request('/real-project/layouts/missing', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Missing' }),
      });
      expect(missing.status).toBe(404);
      const malformed = await app.request('/real-project/layouts/coding', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '' }),
      });
      expect(malformed.status).toBe(400);
    });
  });

  // archive#1004 §3.3 / §6: deleting a project is a passive `rmSync` of the
  // project's own directory only — no agent cascade exists, so an agent
  // owned by the deleted project is orphaned VISIBLY (survives on disk,
  // ownership intact, flagged by `agentOwnershipFinding` once the project
  // is gone from the catalog) rather than silently deleted. This is the
  // tripwire against any future cascade being added.
  describe('project deletion leaves owned agents intact (station#1004 §3.3/§6)', () => {
    test('deleting a project leaves its owned agents on disk with ownership intact', async () => {
      const projectHomeDir = createTempProjectHome();
      const storage = new FileStorageAdapter(projectHomeDir);
      const projectService = new ProjectService(storage);
      const app = createProjectRoutes(
        projectService as any,
        storage as any,
        projectHomeDir,
      );

      await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Doomed Project',
          slug: 'doomed-project',
        }),
      });
      await saveAgentConfig(projectHomeDir, 'owned-agent', {
        name: 'Owned Agent',
        prompt: 'You are owned by doomed-project.',
        project: 'doomed-project',
      });

      const deleteRes = await app.request('/doomed-project', {
        method: 'DELETE',
      });
      expect(deleteRes.status).toBe(200);
      // The project itself is gone.
      expect((await app.request('/doomed-project')).status).toBe(404);

      // Never silently deleted: the agent record survives with its
      // ownership untouched.
      const spec = await loadAgentConfig(projectHomeDir, 'owned-agent');
      expect(spec.project).toBe('doomed-project');

      // Orphaned VISIBLY: with the project gone from the catalog, the same
      // finding helper the API/editor/list use now flags it.
      const finding = agentOwnershipFinding(spec.project, new Set());
      expect(finding).toEqual({
        code: 'unknown_owner_project',
        project: 'doomed-project',
        message:
          "This agent's owning project 'doomed-project' no longer exists.",
      });
    });
  });
  // ── archive#1502: the resolution surface ────────────────────────
  //
  // Built over REAL stores on a temp home. The states under test are produced
  // by the resolver from on-disk facts rather than handed in by a fake, so a
  // test cannot pass by asserting what it already stubbed.
  describe('the resolution surface (station#1502, §3.6/§4.1)', () => {
    type RemoteReader = (absolutePath: string) => Promise<
      | { ok: true; remotes: { name: string; url: string }[] }
      | {
          ok: false;
          reason: string;
        }
    >;

    function remotesOk(urls: string[]): RemoteReader {
      return async () => ({
        ok: true,
        remotes: urls.map((url, index) => ({
          name: index === 0 ? 'origin' : `remote-${index}`,
          url,
        })),
      });
    }

    const remotesUnreadable: RemoteReader = async () => ({
      ok: false,
      reason: 'git is not installed on this host',
    });

    function createResolutionApp(
      readRemotes: RemoteReader = remotesOk([]),
      // archive#1502 fix round, MEDIUM-3: lets a test make the POST-write
      // RE-DERIVATION fail while the write itself succeeds.
      overrideResolver?: { resolveProjectResource: (...args: any[]) => any },
    ) {
      const projectHomeDir = createTempProjectHome();
      const storage = new FileStorageAdapter(projectHomeDir);
      const projectService = new ProjectService(storage);
      const bindings = new ProjectBindingsStore(projectHomeDir);
      const manifests = new ProjectManifestStore(projectHomeDir, storage, {
        bindings,
        readRemotes: readRemotes as any,
      });
      const resolver =
        overrideResolver ??
        new ProjectResourceResolver({
          homeDir: projectHomeDir,
          source: storage,
          bindings,
          manifests,
          readRemotes: readRemotes as any,
        });
      const app = createProjectRoutes(
        projectService as any,
        storage as any,
        projectHomeDir,
        {
          resolution: {
            resolver: resolver as any,
            manifests,
            bindings,
            readRemotes: readRemotes as any,
          },
        },
      );
      return { app, projectHomeDir, storage, bindings, manifests };
    }

    async function saveProject(
      storage: any,
      slug: string,
      workingDirectory?: string,
    ) {
      const now = new Date().toISOString();
      await putProject(storage, {
        id: `id-${slug}`,
        slug,
        name: slug,
        createdAt: now,
        updatedAt: now,
        ...(workingDirectory === undefined ? {} : { workingDirectory }),
      });
    }

    function writeManifest(
      projectHomeDir: string,
      slug: string,
      id: string,
      repos: unknown[],
    ) {
      mkdirSync(join(projectHomeDir, 'projects', slug), { recursive: true });
      writeFileSync(
        projectManifestPath(projectHomeDir, slug),
        JSON.stringify({
          schemaVersion: 1,
          id,
          repos,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
        'utf-8',
      );
    }

    function writeRawManifest(
      projectHomeDir: string,
      slug: string,
      contents: string,
    ) {
      mkdirSync(join(projectHomeDir, 'projects', slug), { recursive: true });
      writeFileSync(
        projectManifestPath(projectHomeDir, slug),
        contents,
        'utf-8',
      );
    }

    const gitRepo = (
      canonicalRemote: string,
      role?: 'primary' | 'secondary',
    ) => ({
      kind: 'git',
      id: canonicalRemote,
      canonicalRemote,
      ...(role ? { role } : {}),
    });

    test('GET /run-locations names where each project runs, including a folderless project bound through its manifest (#3370)', async () => {
      const { app, storage, projectHomeDir } = createResolutionApp(
        remotesOk(['git@github.com:acme/mono.git']),
      );
      const checkout = createTempProjectHome();
      mkdirSync(join(checkout, 'packages', 'app'), { recursive: true });
      await saveProject(storage, 'acme');
      writeRawManifest(
        projectHomeDir,
        'acme',
        JSON.stringify({
          schemaVersion: 1,
          id: 'prj_acme',
          repos: [gitRepo('github.com/acme/mono')],
          executionRoot: {
            repoId: 'github.com/acme/mono',
            path: 'packages/app',
          },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
      );
      // Bound through the route that really writes bindings.
      const bind = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });
      expect(bind.status).toBe(200);
      const folder = createTempProjectHome();
      await saveProject(storage, 'plain', folder);
      await saveProject(storage, 'notes');

      const list = await json(await app.request('/'));
      const body = await json(await app.request('/run-locations'));

      // The list itself never carries them (#3391).
      expect(list.data.filter((project: any) => 'runsAt' in project)).toEqual(
        [],
      );
      expect(body.data).toEqual({
        acme: {
          kind: 'execution-root',
          path: realpathSync(join(checkout, 'packages', 'app')),
        },
        plain: { kind: 'folder', path: folder },
        notes: { kind: 'none' },
      });
    });

    test('GET / answers without waiting on any project folder (#3391)', async () => {
      const describeProjectRunLocations = vi.fn(
        () => new Promise<never>(() => {}),
      );
      const { app, storage } = createResolutionApp(remotesOk([]), {
        resolveProjectResource: async () => {
          throw new Error('the list must not resolve resources');
        },
        describeProjectRunLocations,
      } as any);
      await saveProject(storage, 'plain', '/mnt/not-responding');

      const response = await Promise.race([
        app.request('/'),
        new Promise<'held'>((resolve) =>
          setTimeout(() => resolve('held'), 2_000),
        ),
      ]);

      expect(response).not.toBe('held');
      const body = await json(response as Response);
      expect(body.data.map((project: any) => project.slug)).toEqual(['plain']);
      expect(body.data[0]).not.toHaveProperty('runsAt');
      expect(describeProjectRunLocations).not.toHaveBeenCalled();
    });

    test('a member gets no run locations: none on GET /, and an empty map from GET /run-locations', async () => {
      const { storage, projectHomeDir, bindings, manifests } =
        createResolutionApp();
      await saveProject(storage, 'shared', createTempProjectHome());
      const app = createProjectRoutes(
        new ProjectService(storage) as any,
        storage as any,
        projectHomeDir,
        {
          resolution: {
            resolver: new ProjectResourceResolver({
              homeDir: projectHomeDir,
              source: storage,
              bindings,
              manifests,
              readRemotes: remotesOk([]) as any,
            }) as any,
            manifests,
            bindings,
            readRemotes: remotesOk([]) as any,
          },
          memberProjectAdmissions: async () => [
            {
              scope: {
                stationId: 'station',
                localProjectId: 'id-shared',
                portableProjectId: 'portable-shared',
                localProjectSlug: 'shared',
              },
              actions: ['view' as const],
            },
          ],
          projectCatalogueCurrent: async () => true,
        },
      );

      const body = await json(await app.request('/'));
      const locations = await app.request('/run-locations');

      expect(body.data).toHaveLength(1);
      expect(body.data[0]).not.toHaveProperty('runsAt');
      expect(locations.status).toBe(200);
      expect(await json(locations)).toEqual({ success: true, data: {} });
    });

    test('GET /:slug/resolution reports `not-backing` for a project that declares nothing and realizes nothing', async () => {
      const { app, storage } = createResolutionApp();
      await saveProject(storage, 'plain');

      const body = await json(await app.request('/plain/resolution'));

      expect(body).toEqual({ success: true, data: { posture: 'not-backing' } });
    });

    test('GET /:slug/resolution reports `bound` when the working directory verifies as the declared resource', async () => {
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir } = createResolutionApp(
        remotesOk(['git@github.com:acme/api.git']),
      );
      await saveProject(storage, 'acme', checkout);
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const body = await json(await app.request('/acme/resolution'));

      expect(body.success).toBe(true);
      expect(body.data).toEqual({
        posture: 'backing',
        resources: [
          {
            state: 'bound',
            resourceId: 'github.com/acme/api',
            path: checkout,
          },
        ],
        primary: { named: true, resourceId: 'github.com/acme/api' },
      });
    });

    test('GET /:slug/resolution reports `unbound` when a resource is declared and nothing here realizes it', async () => {
      const { app, storage, projectHomeDir } = createResolutionApp();
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const body = await json(await app.request('/acme/resolution'));

      expect(body.data.posture).toBe('backing');
      expect(body.data.resources[0].state).toBe('unbound');
      // `unbound` names no path of any kind — there is nothing recorded to
      // name. That is the whole difference from `missing` below.
      expect('declaredPath' in body.data.resources[0]).toBe(false);
      expect('path' in body.data.resources[0]).toBe(false);
      expect('unverifiedPath' in body.data.resources[0]).toBe(false);
    });

    test('GET /:slug/resolution reports `missing` — with the record and the declared path — when a declared directory is gone', async () => {
      const { app, storage, projectHomeDir } = createResolutionApp();
      await saveProject(storage, 'acme', '/definitely/not/here');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const body = await json(await app.request('/acme/resolution'));

      expect(body.data.posture).toBe('backing');
      expect(body.data.resources[0].state).toBe('missing');
      expect(body.data.resources[0].record).toBe('working-directory');
      expect(body.data.resources[0].declaredPath).toBe('/definitely/not/here');
    });

    test('GET /:slug/resolution reports `drifted` — carrying the observation — when the checkout is a different repository', async () => {
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir } = createResolutionApp(
        remotesOk(['git@github.com:someone/else.git']),
      );
      await saveProject(storage, 'acme', checkout);
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const body = await json(await app.request('/acme/resolution'));

      expect(body.data.resources[0].state).toBe('drifted');
      expect(body.data.resources[0].unverifiedPath).toBe(checkout);
      // The ANSWER slot stays empty: a directory was observed, not verified.
      expect('path' in body.data.resources[0]).toBe(false);
    });

    test('GET /:slug/resolution reports `stale` when the verification could not be run', async () => {
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir } =
        createResolutionApp(remotesUnreadable);
      await saveProject(storage, 'acme', checkout);
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const body = await json(await app.request('/acme/resolution'));

      expect(body.data.resources[0].state).toBe('stale');
      expect(body.data.resources[0].unverifiedPath).toBe(checkout);
      expect('path' in body.data.resources[0]).toBe(false);
    });

    test('GET /:slug/resolution reports `ambiguous` — naming no resource, exposing no repos — for a manifest with two primaries', async () => {
      const { app, storage, projectHomeDir } = createResolutionApp();
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
        gitRepo('github.com/acme/web', 'primary'),
      ]);

      const response = await app.request('/acme/resolution');
      const raw = await response.clone().text();
      const body = await json(response);

      expect(body.data.posture).toBe('backing');
      // archive#1503: each declared resource still resolves BY ID; the
      // ambiguity is the PRIMARY selection's, and it is what a no-`resourceId`
      // consumer would hit.
      expect(
        body.data.resources.map(
          (entry: { resourceId: string }) => entry.resourceId,
        ),
      ).toEqual(['github.com/acme/api', 'github.com/acme/web']);
      expect(body.data.primary.named).toBe(false);
      expect(body.data.primary.reason).toContain('github.com/acme/api');
      // Trap 2 on the wire: `composeManifest` hands the route a populated
      // `repos` for this INVALID manifest, and none of it crosses the boundary.
      expect(raw).not.toContain('canonicalRemote');
      expect(body.data.repos).toBeUndefined();
    });

    test.each([
      [
        'an unknown schemaVersion',
        JSON.stringify({
          schemaVersion: 99,
          id: 'prj_future',
          repos: [],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
      ],
      ['corrupt content', '{ not json'],
      ['a zero-length sidecar', ''],
    ])(
      'GET /:slug/resolution reports `unreadable` (never `not-backing`) for %s',
      async (_label, contents) => {
        const { app, storage, projectHomeDir } = createResolutionApp();
        await saveProject(storage, 'acme');
        writeRawManifest(projectHomeDir, 'acme', contents);

        const response = await app.request('/acme/resolution');
        const body = await json(response);

        expect(response.status).toBe(200);
        expect(body.data.posture).toBe('unreadable');
        expect(typeof body.data.reason).toBe('string');
        expect(body.data.reason.length).toBeGreaterThan(0);
      },
    );

    test('GET /:slug/resolution 404s an unknown project', async () => {
      const { app } = createResolutionApp();

      const response = await app.request('/ghost/resolution');
      const body = await json(response);

      expect(response.status).toBe(404);
      expect(body.success).toBe(false);
      expect(body.error).toContain('not found');
    });

    test('POST /:slug/bind records the binding when the candidate verifies, and answers with the re-derived view', async () => {
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir, bindings } = createResolutionApp(
        remotesOk(['git@github.com:acme/api.git']),
      );
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });
      const body = await json(response);

      expect(response.status).toBe(200);
      expect(body.data).toEqual({
        recorded: true,
        view: {
          posture: 'backing',
          resources: [
            {
              state: 'bound',
              resourceId: 'github.com/acme/api',
              path: checkout,
            },
          ],
          primary: { named: true, resourceId: 'github.com/acme/api' },
        },
      });
      const written = bindings.findBinding('prj_acme', 'github.com/acme/api');
      expect(written?.path).toBe(checkout);
      expect(written?.remotes).toEqual(['github.com/acme/api']);
      expect(written?.state).toBe('bound');
    });

    test('POST /:slug/bind refuses a Project changed before revision admission without recording a binding', async () => {
      const checkout = createTempProjectHome();
      const reader = vi.fn(remotesOk(['git@github.com:acme/api.git']));
      const { app, storage, projectHomeDir, bindings } =
        createResolutionApp(reader);
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);
      const concurrentStorage = new FileStorageAdapter(projectHomeDir);
      const captureRevision = storage.projectRevision.bind(storage);
      vi.spyOn(storage, 'projectRevision').mockImplementation((slug) => {
        const captured = captureRevision(slug);
        return {
          ...captured,
          withCurrentRead: async (operation) => {
            const changed = concurrentStorage.projectRevision(slug);
            await changed.replace({
              ...changed.value,
              name: 'Changed Project',
            });
            return captured.withCurrentRead!(operation);
          },
        };
      });

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });

      expect(response.status).toBe(409);
      expect(reader).not.toHaveBeenCalled();
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/api'),
      ).toBeUndefined();
      expect(storage.getProject('acme').name).toBe('Changed Project');
    });

    test('POST /:slug/bind refuses an adapter without current revision admission', async () => {
      const checkout = createTempProjectHome();
      const reader = vi.fn(remotesOk(['git@github.com:acme/api.git']));
      const { app, storage, projectHomeDir, bindings } =
        createResolutionApp(reader);
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);
      const captureRevision = storage.projectRevision.bind(storage);
      vi.spyOn(storage, 'projectRevision').mockImplementation((slug) => ({
        ...captureRevision(slug),
        withCurrentRead: undefined,
      }));

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });

      expect(response.status).toBe(503);
      expect(reader).not.toHaveBeenCalled();
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/api'),
      ).toBeUndefined();
    });

    // ── archive#1503 review H2 — a PLUGIN may not anchor to a project repo ─

    test('applying a plugin layout REFUSES a repo-anchored namespace, before any write', async () => {
      // A plugin cannot know a project's declared resources — those are
      // canonical remotes specific to that project — so any `repoRoot` it
      // declares is a guess, and a wrong guess makes the manifest UNREADABLE
      // and fails every seam closed until someone hand-edits storage.
      const projectHomeDir = createTempProjectHome();
      const storage = new FileStorageAdapter(projectHomeDir);
      const projectService = new ProjectService(storage);
      await saveProject(storage, 'acme');
      const layoutCatalog = {
        resolveForApply: () => ({
          item: { source: 'plugin' },
          pluginName: 'docs-plugin',
          definition: {
            type: 'coding',
            name: 'Docs',
            slug: 'docs',
            tabs: [],
          },
        }),
        getPluginManifest: () => ({
          name: 'docs-plugin',
          knowledge: {
            namespaces: [
              {
                id: 'plugin-docs',
                label: 'Plugin docs',
                behavior: 'rag',
                repoRoot: { repoId: 'github.com/acme/api', path: 'docs' },
              },
            ],
          },
        }),
        listLayouts: () => [],
      };
      const app = createProjectRoutes(
        projectService as any,
        storage as any,
        projectHomeDir,
        { layoutCatalog: layoutCatalog as any, listAgents: async () => [] },
      );

      const response = await app.request('/acme/layouts/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layoutId: 'plugin:docs-plugin' }),
      });
      const body = await json(response);

      expect(response.status).toBe(400);
      expect(body.error).toContain('docs-plugin');
      expect(body.error).toContain('plugin-docs');
      // Refused before namespace convergence or Layout creation.
      expect(storage.listLayouts('acme')).toHaveLength(0);
      expect(storage.getProject('acme').knowledgeNamespaces).toBeUndefined();
    });

    test('applying a plugin layout with an UNANCHORED namespace still works', async () => {
      // The negative control: the guard refuses the anchor, not the feature.
      const projectHomeDir = createTempProjectHome();
      const storage = new FileStorageAdapter(projectHomeDir);
      const projectService = new ProjectService(storage);
      await saveProject(storage, 'acme');
      const layoutCatalog = {
        resolveForApply: () => ({
          item: { source: 'plugin' },
          pluginName: 'docs-plugin',
          definition: {
            type: 'coding',
            name: 'Docs',
            slug: 'docs',
            tabs: [],
          },
        }),
        getPluginManifest: () => ({
          name: 'docs-plugin',
          knowledge: {
            namespaces: [
              { id: 'plugin-docs', label: 'Plugin docs', behavior: 'rag' },
            ],
          },
        }),
        listLayouts: () => [],
      };
      const app = createProjectRoutes(
        projectService as any,
        storage as any,
        projectHomeDir,
        { layoutCatalog: layoutCatalog as any, listAgents: async () => [] },
      );

      const response = await app.request('/acme/layouts/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layoutId: 'plugin:docs-plugin' }),
      });

      expect(response.status).toBe(201);
      expect(
        storage.getProject('acme').knowledgeNamespaces?.map((n: any) => n.id),
      ).toEqual(['plugin-docs']);
    });

    // ── archive#1503 review H2 — repo anchors are refused at the WRITE ────

    test('PUT /:slug refuses a knowledge anchor naming an UNDECLARED repo', async () => {
      // The read side already fails such a project closed as `unreadable`,
      // which is the right outcome in a terrible place: it takes out the
      // session cwd, the knowledge scan, the task workspace and the resolution
      // surface at once, long after whoever caused it has gone.
      const { app, storage, projectHomeDir } = createResolutionApp();
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const response = await app.request('/acme', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          knowledgeNamespaces: [
            {
              id: 'api-docs',
              label: 'API docs',
              behavior: 'rag',
              repoRoot: { repoId: 'github.com/acme/ghost', path: 'docs' },
            },
          ],
        }),
      });
      const body = await json(response);

      expect(response.status).toBe(400);
      expect(body.error).toContain('github.com/acme/ghost');
      // Names what IS declared, so the refusal is actionable.
      expect(body.error).toContain('github.com/acme/api');
      // And the project is untouched: the manifest still reads.
      expect(storage.getProject('acme').knowledgeNamespaces).toBeUndefined();
    });

    test.each([
      ['an absolute path', '/etc'],
      ['a parent escape', '../../etc'],
      ['an empty path', ''],
    ])(
      'PUT /:slug refuses a knowledge anchor with %s even for a DECLARED repo',
      async (_label, path) => {
        const { app, storage, projectHomeDir } = createResolutionApp();
        await saveProject(storage, 'acme');
        writeManifest(projectHomeDir, 'acme', 'prj_acme', [
          gitRepo('github.com/acme/api', 'primary'),
        ]);

        const response = await app.request('/acme', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            knowledgeNamespaces: [
              {
                id: 'api-docs',
                label: 'API docs',
                behavior: 'rag',
                repoRoot: { repoId: 'github.com/acme/api', path },
              },
            ],
          }),
        });

        expect(response.status).toBe(400);
        expect((await json(response)).error).toContain('repo-relative');
      },
    );

    test('PUT /:slug ACCEPTS an anchor naming a declared repo', async () => {
      // The negative control: the guard refuses what is wrong and nothing else.
      const { app, storage, projectHomeDir } = createResolutionApp();
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const response = await app.request('/acme', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          knowledgeNamespaces: [
            {
              id: 'api-docs',
              label: 'API docs',
              behavior: 'rag',
              repoRoot: { repoId: 'github.com/acme/api', path: 'docs' },
            },
          ],
        }),
      });

      expect(response.status).toBe(200);
      expect(
        storage.getProject('acme').knowledgeNamespaces?.[0]?.repoRoot,
      ).toEqual({ repoId: 'github.com/acme/api', path: 'docs' });
    });

    test('PUT /:slug runs SHAPE checks even when nothing declares repos', async () => {
      // No manifest record: the declared-id check is skipped (with no record
      // `composeManifest` never runs, so the unreadable failure is unreachable)
      // but a traversal-shaped path is wrong regardless — it is about to be
      // joined onto a resolved checkout.
      const { app, storage } = createResolutionApp();
      await saveProject(storage, 'acme');

      const response = await app.request('/acme', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          knowledgeNamespaces: [
            {
              id: 'api-docs',
              label: 'API docs',
              behavior: 'rag',
              repoRoot: { repoId: 'anything', path: '../../etc' },
            },
          ],
        }),
      });

      expect(response.status).toBe(400);
      expect((await json(response)).error).toContain('repo-relative');
    });

    // ── archive#1503 — the repair action names ITS resource ────────

    test('POST /:slug/bind records the NAMED resource, not the primary', async () => {
      // A multi-repo project renders one repair form per row. A bind that
      // ignored `resourceId` would write the primary's binding whichever row
      // the operator used — the "the copy names one thing while the button
      // writes another" defect, one resource over.
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir, bindings } = createResolutionApp(
        remotesOk(['git@github.com:acme/web.git']),
      );
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
        gitRepo('github.com/acme/web', 'secondary'),
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: checkout,
          resourceId: 'github.com/acme/web',
        }),
      });

      expect(response.status).toBe(200);
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/web')?.path,
      ).toBe(checkout);
      // And nothing was written for the primary.
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/api'),
      ).toBeUndefined();
    });

    test('POST /:slug/bind REFUSES an UNKNOWN resourceId rather than binding the primary', async () => {
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir, bindings } = createResolutionApp(
        remotesOk(['git@github.com:acme/api.git']),
      );
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: checkout,
          resourceId: 'github.com/acme/ghost',
        }),
      });
      const body = await json(response);

      expect(response.status).toBe(400);
      expect(body.error).toContain('github.com/acme/ghost');
      // Names what IS declared, so the refusal is actionable.
      expect(body.error).toContain('github.com/acme/api');
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/api'),
      ).toBeUndefined();
    });

    test('POST /:slug/bind WITHOUT a resourceId still binds the primary (slice 4 behaviour)', async () => {
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir, bindings } = createResolutionApp(
        remotesOk(['git@github.com:acme/api.git']),
      );
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
        gitRepo('github.com/acme/web', 'secondary'),
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });

      expect(response.status).toBe(200);
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/api')?.path,
      ).toBe(checkout);
    });

    test('POST /:slug/bind REFUSES a path that does not exist, and writes no binding', async () => {
      const { app, storage, projectHomeDir, bindings } = createResolutionApp(
        remotesOk(['git@github.com:acme/api.git']),
      );
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: '/definitely/not/here' }),
      });
      const body = await json(response);

      expect(response.status).toBe(400);
      expect(body.success).toBe(false);
      expect(body.error).toContain('/definitely/not/here');
      expect(body.error).toContain('does not exist');
      // §3.6: never silently re-bind. A refusal records NOTHING.
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/api'),
      ).toBeUndefined();
    });

    test('POST /:slug/bind REFUSES a checkout whose remotes do not intersect, and writes no binding', async () => {
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir, bindings } = createResolutionApp(
        remotesOk(['git@github.com:someone/else.git']),
      );
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });
      const body = await json(response);

      expect(response.status).toBe(409);
      expect(body.success).toBe(false);
      expect(body.error).toContain('github.com/someone/else');
      expect(body.error).toContain('different repository');
      // The one that matters: a verified-elsewhere checkout is NOT recorded.
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/api'),
      ).toBeUndefined();
    });

    test('POST /:slug/bind refuses a body with no path before it touches any store', async () => {
      const { app, storage } = createResolutionApp();
      await saveProject(storage, 'acme');

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: '' }),
      });

      expect(response.status).toBe(400);
    });

    test('POST /:slug/bind 404s an unknown project', async () => {
      const checkout = createTempProjectHome();
      const { app } = createResolutionApp();

      const response = await app.request('/ghost/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });

      expect(response.status).toBe(404);
    });

    // ── archive#1502 fix round ─────────────────────────────────────────────

    test('POST /:slug/bind REFUSES a remote-less directory WITHOUT claiming it is a different repository (HIGH-4)', async () => {
      // `readCheckoutRemotes` answers `{ok: true, remotes: []}` for BOTH "not a
      // git repository at all" (exit 128, no `.git` above it) and "a real repo
      // with no remote configured yet". Neither establishes an identity, so
      // neither supports the sentence "It is a different repository" — nor the
      // action "bind it to the resource it actually is", which names nothing
      // for a directory that is no repository.
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir, bindings } = createResolutionApp(
        remotesOk([]),
      );
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });
      const body = await json(response);

      expect(response.status).toBe(409);
      expect(body.success).toBe(false);
      // `describeCheckoutRemotes`'s words, reused rather than re-implemented.
      expect(body.error).toContain('advertises no remotes');
      // The three claims the input does not support.
      expect(body.error).not.toContain('[]');
      expect(body.error).not.toContain('different repository');
      expect(body.error).not.toContain('the resource it actually is');
      // What it says instead.
      expect(body.error).toContain('could not establish which repository');
      expect(body.error).toContain('Nothing was recorded');
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/api'),
      ).toBeUndefined();
    });

    test('POST /:slug/bind still says "different repository" when an identity WAS established', async () => {
      // The negative control for the branch above: a checkout that really does
      // advertise a remote set keeps the positive identity claim, because here
      // the input supports it.
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir } = createResolutionApp(
        remotesOk(['git@github.com:someone/else.git']),
      );
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const body = await json(
        await app.request('/acme/bind', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: checkout }),
        }),
      );

      expect(body.error).toContain('different repository');
      expect(body.error).toContain('github.com/someone/else');
    });

    test('POST /:slug/bind records a DIRECTORY on the local-only branch (MEDIUM-2)', async () => {
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir, bindings } = createResolutionApp();
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        { kind: 'local-only', id: 'local:acme' },
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });

      expect(response.status).toBe(200);
      const written = bindings.findBinding('prj_acme', 'local:acme');
      expect(written?.path).toBe(checkout);
      expect(written?.kind).toBe('local-directory');
      expect(written?.state).toBe('bound');
    });

    test('POST /:slug/bind REFUSES a regular FILE on the local-only branch, and writes no binding (MEDIUM-2)', async () => {
      // `existsSync` is true for a regular file and for a symlink to one. A
      // recorded binding is handed to seams as a WORKSPACE DIRECTORY and shown
      // under the `bound` ANSWER slot, so a file recorded as `bound` is a
      // verified-just-now claim about a check that only asked for an inode.
      const dir = createTempProjectHome();
      const file = join(dir, 'not-a-directory.txt');
      writeFileSync(file, 'i am a file', 'utf-8');
      const { app, storage, projectHomeDir, bindings } = createResolutionApp();
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        { kind: 'local-only', id: 'local:acme' },
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: file }),
      });
      const body = await json(response);

      expect(response.status).toBe(400);
      expect(body.error).toContain('is not a directory');
      expect(bindings.findBinding('prj_acme', 'local:acme')).toBeUndefined();
    });

    test('POST /:slug/bind REFUSES a RELATIVE path outright (MEDIUM-2)', async () => {
      // `resolve()` would base it on the server process's cwd — a directory
      // the operator never chose and cannot see.
      const { app, storage, projectHomeDir, bindings } = createResolutionApp();
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        { kind: 'local-only', id: 'local:acme' },
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'station' }),
      });
      const body = await json(response);

      expect(response.status).toBe(400);
      expect(body.error).toContain('relative path');
      expect(bindings.findBinding('prj_acme', 'local:acme')).toBeUndefined();
    });

    test('POST /:slug/bind REFUSES `no-resources-declared` for a manifest-less project (HIGH-3, at the route)', async () => {
      // The refusal the `missing` + `working-directory` repair form would have
      // hit EVERY time: there is no manifest, so there is no key to bind
      // against. `ensureProjectManifest` has one caller (`createProject`), so
      // every pre-slice-2 project is permanently in this state.
      const checkout = createTempProjectHome();
      const { app, storage } = createResolutionApp();
      await saveProject(storage, 'acme');

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });
      const body = await json(response);

      expect(response.status).toBe(409);
      expect(body.error).toContain('has no manifest yet');
      expect(body.error).toContain('working directory');
    });

    test('POST /:slug/bind REFUSES `ambiguous` when no single resource can be named', async () => {
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir } = createResolutionApp();
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api'),
        gitRepo('github.com/acme/web'),
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });
      const body = await json(response);

      expect(response.status).toBe(409);
      expect(body.error).toContain('no single resource to bind');
      expect(body.error).toContain('github.com/acme/api');
    });

    test('POST /:slug/bind REFUSES `unverifiable` when the checkout could not be read', async () => {
      const checkout = createTempProjectHome();
      const { app, storage, projectHomeDir, bindings } =
        createResolutionApp(remotesUnreadable);
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });
      const body = await json(response);

      expect(response.status).toBe(409);
      expect(body.error).toContain('git is not installed on this host');
      expect(body.error).toContain('Nothing was recorded');
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/api'),
      ).toBeUndefined();
    });

    test('a bind whose RE-DERIVATION throws still reports the write as recorded (MEDIUM-3)', async () => {
      // The write is durable the instant it returns. Answering the follow-up
      // read's failure with `success: false` titles a completed repair "That
      // checkout was not recorded" and sends the operator to redo it.
      const checkout = createTempProjectHome();
      const boom = new Error('the disk caught fire');
      const { app, storage, projectHomeDir, bindings } = createResolutionApp(
        remotesOk(['git@github.com:acme/api.git']),
        {
          resolveProjectResource: async () => {
            throw boom;
          },
        },
      );
      await saveProject(storage, 'acme');
      writeManifest(projectHomeDir, 'acme', 'prj_acme', [
        gitRepo('github.com/acme/api', 'primary'),
      ]);

      const response = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: checkout }),
      });
      const body = await json(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data.recorded).toBe(true);
      expect(body.data.view).toBeUndefined();
      expect(body.data.gap).toContain('The binding was recorded');
      expect(body.data.gap).toContain('the disk caught fire');
      // The claim the envelope makes, checked against the store.
      expect(
        bindings.findBinding('prj_acme', 'github.com/acme/api')?.path,
      ).toBe(checkout);
    });

    test('both resolution routes answer 501 when the runtime did not configure them', async () => {
      const projectHomeDir = createTempProjectHome();
      const storage = new FileStorageAdapter(projectHomeDir);
      const app = createProjectRoutes(
        new ProjectService(storage) as any,
        storage as any,
        projectHomeDir,
        {},
      );

      const read = await app.request('/acme/resolution');
      expect(read.status).toBe(501);
      expect((await json(read)).error).toContain('not configured');

      const write = await app.request('/acme/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: '/tmp' }),
      });
      expect(write.status).toBe(501);
      expect((await json(write)).error).toContain('not configured');
    });
  });
});
