/**
 * #4771: the worktree settlement route through the production runtime
 * composition (`configureRuntimeRoutes`: the credential pipeline, the
 * pairing scope table, the conversation authority binding and the mount),
 * over a real orchestration SQLite store, a real repository and the real
 * settlement service. Stand-ins: the support services, and an operator
 * credential whose granted scope the test chooses.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { gitPath } from '../../../__test-utils__/git-path.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createProjectWorktreeRoutes } from '../../../routes/projects/project-worktree-routes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { CheckpointIndexStore } from '../../../services/checkpoints/checkpoint-index-store.js';
import { CheckpointRefStore } from '../../../services/checkpoints/checkpoint-ref-store.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { deploymentAccountPrincipal } from '../../../services/identity/deployment-authentication-service.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { worktreeRemoveCommand } from '../../../services/projects/project-kept-worktrees.js';
import { createProjectWorktreeSizer } from '../../../services/projects/project-worktree-sizes.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import * as verifiedWorktrees from '../../../services/projects/verified-worktrees.js';
import { WorktreeOutputSettlementService } from '../../../services/projects/worktree-output-settlement-service.js';
import { WorktreeProvisioningService } from '../../../services/projects/worktree-provisioning-service.js';
import * as gitRunner from '../../../utils/git-exec.js';
import { createLogger } from '../../../utils/logger.js';
import { createWorktreeFilesystemBudget } from '../../../utils/worktree-fs-budget.js';
import { installAccountBoundDeviceGate } from '../../bootstrap/account-bound-device-gate.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

/**
 * Another Station is stopped at the gate, before these routes. Opened here to
 * show that they refuse it by themselves too.
 */
const stationGate = vi.hoisted(() => ({ open: false }));
vi.mock('../../../security/station-connection-calls.js', async (original) => {
  const actual =
    await original<
      typeof import('../../../security/station-connection-calls.js')
    >();
  return {
    ...actual,
    stationMayCall: (call: Parameters<typeof actual.stationMayCall>[0]) =>
      stationGate.open || actual.stationMayCall(call),
  };
});
afterEach(() => {
  stationGate.open = false;
});

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof fsPromises>()),
}));

vi.mock('../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: stub,
      notificationService: stub,
      attentionProjection: stub,
      webPushService: stub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => stub,
  };
});

/** Answers every unlisted member with an inert, non-thenable proxy. */
function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      const proxy: unknown = new Proxy(() => undefined, {
        get: (_target, property) => (property === 'then' ? undefined : proxy),
      });
      return proxy;
    },
  }) as T;
}

const OPERATE = 'test-only-worktree-settlement-operate';
const READ_ONLY = 'test-only-worktree-settlement-read';
const DELEGATION = 'test-only-worktree-settlement-delegation';
const HOSTED_PROXY = 'test-only-hosted-proxy-worktree-token';
const makeTempDir = trackTempDirs({ lifetime: 'file' });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Station Test',
      GIT_AUTHOR_EMAIL: 'test@station.invalid',
      GIT_COMMITTER_NAME: 'Station Test',
      GIT_COMMITTER_EMAIL: 'test@station.invalid',
    },
    windowsHide: true,
  }).trim();
}

function createRepository({ commit = true } = {}) {
  const repo = join(
    realpathSync(makeTempDir('runtime-worktree-repo-')),
    'repo',
  );
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '--initial-branch=main');
  if (commit) commitRepository(repo);
  return repo;
}

function commitRepository(repo: string) {
  writeFileSync(join(repo, 'README.md'), 'project\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '--quiet', '--no-gpg-sign', '-m', 'initial');
}

test('quotes removal commands for POSIX and Windows paths', () => {
  expect(worktreeRemoveCommand('/repo with spaces', '/checkout', false)).toBe(
    "git -C '/repo with spaces' worktree remove -- '/checkout'",
  );
  expect(worktreeRemoveCommand('C:\\', 'D:\\kept checkout', true)).toBe(
    'git -C "C:\\." worktree remove -- "D:\\kept checkout"',
  );
  expect(worktreeRemoveCommand('C:\\repo', 'D:\\', true)).toBe(
    'git -C "C:\\repo" worktree remove -- "D:\\."',
  );
  expect(
    worktreeRemoveCommand('C:\\repo', '\\\\server\\share\\checkout', true),
  ).toBeNull();
  expect(
    worktreeRemoveCommand('//server/share', 'C:\\checkout', true),
  ).toBeNull();
  expect(worktreeRemoveCommand('C:\\repo', 'D:\\%unsafe%', true)).toBeNull();
});

test('the account-bound size leaf admits a signed-in person and refuses device-only and token requests', async () => {
  const app = new Hono();
  const principal = deploymentAccountPrincipal(
    'accounts.example.test',
    'person-1',
    'Test Person',
  );
  const sizes = createProjectWorktreeSizer(
    createWorktreeFilesystemBudget(),
    () => false,
  );
  app.use('*', (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: 'credential',
      source: 'bearer',
      authority: 'device-credential',
      credential: c.req.header('authorization') ?? '',
      deviceKind: 'device',
    });
    return next();
  });
  installAccountBoundDeviceGate(app, {
    identifyDevice: (credential) => ({
      principalBinding: {
        kind: 'account',
        issuer: 'accounts.example.test',
        subject: 'person-1',
        displayName: 'Test Person',
        approvedAt: 1,
        approvalId: 'test-approval',
        approvedBy: 'test-operator',
      },
      credentialKind:
        credential === 'Bearer token' ? 'personal-token' : undefined,
    }),
    identifyIngress: () => null,
    deploymentAuthentication: {
      service: {
        current: (request) =>
          request.headers.has('cookie')
            ? { kind: 'authenticated', principal }
            : { kind: 'absent' },
        hasCredential: (request) => request.headers.has('cookie'),
        resolvePrincipal: () => principal,
      },
    },
  });
  const readWorktrees = vi.fn(async () => ({
    inventory: {
      kept: [],
      unrecorded: [],
      repositories: [],
      inventoryLimited: false,
    },
    present: [],
  }));
  app.route(
    '/api/projects',
    createProjectWorktreeRoutes({
      project: (slug) => ({ id: 'project-one', slug }),
      current: () => true,
      authority: () =>
        sessionReadAuthorityFromRequest('test-person', undefined, undefined),
      canReadUnrecorded: () => false,
      canReachDiscard: () => false,
      sizesPreview: { select: ({ enabled }) => enabled() },
      worktreeSizes: sizes,
      readWorktrees,
    }),
  );
  const route = '/api/projects/one/worktrees/sizes';
  try {
    expect(
      (
        await app.request(route, {
          headers: { authorization: 'Bearer device' },
        })
      ).status,
    ).toBe(401);
    expect(
      (await app.request(route, { headers: { authorization: 'Bearer token' } }))
        .status,
    ).toBe(403);
    expect(readWorktrees).not.toHaveBeenCalled();
    expect(
      (
        await app.request(route, {
          headers: {
            authorization: 'Bearer device',
            cookie: 'account-session=test',
          },
        })
      ).status,
    ).toBe(200);
    expect(readWorktrees).toHaveBeenCalledTimes(1);
  } finally {
    sizes.stop();
  }
});

test.skipIf(process.platform !== 'win32')(
  'passes the removal paths through cmd and Windows PowerShell',
  () => {
    const cwd = makeTempDir('worktree-command-');
    const echo = join(cwd, 'echo.cjs');
    writeFileSync(
      echo,
      'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n',
    );
    writeFileSync(
      join(cwd, 'git.cmd'),
      `@"${process.execPath}" "${echo}" %*\r\n`,
    );
    const command = worktreeRemoveCommand('C:\\', 'D:\\kept checkout', true);
    expect(command).not.toBeNull();
    const args = [
      '-C',
      'C:\\.',
      'worktree',
      'remove',
      '--',
      'D:\\kept checkout',
    ];
    for (const [shell, flags] of [
      ['cmd.exe', ['/d', '/c']],
      ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command']],
    ] as const) {
      const result = spawnSync(shell, [...flags, command!], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${cwd};${process.env.PATH ?? ''}` },
        windowsHide: true,
        windowsVerbatimArguments: shell === 'cmd.exe',
      });
      expect(result.status, result.error?.message ?? result.stderr).toBe(0);
      expect(JSON.parse(result.stdout.trim())).toEqual(args);
    }
  },
);

describe('worktree settlement through the runtime route composition (#4771)', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    vi.useRealTimers();
    for (const close of closers.splice(0)) await close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function setup({
    hosted = false,
    stationPaths,
    stationDefault,
  }: {
    hosted?: boolean;
    stationPaths?: { home: string; cwd: string };
    stationDefault?: ProjectConfig['defaultWorkspaceIsolation'];
  } = {}) {
    const homeDir =
      stationPaths?.home ?? makeTempDir('runtime-worktree-settlement-');
    if (hosted) {
      const registry = join(homeDir, 'tenants.json');
      writeFileSync(
        registry,
        JSON.stringify({
          schemaVersion: 1,
          tenants: [{ id: 'test-tenant', authority: 'tenant.example.test' }],
        }),
      );
      vi.stubEnv('STATION_HOSTED_TENANT_REGISTRY_FILE', registry);
      vi.stubEnv('STATION_INTERNAL_API_TOKEN', HOSTED_PROXY);
    }
    const previews = new FeaturePreviewRegistry(
      homeDir,
      createLogger({ name: 'worktree-route-test' }),
    );
    __resetStationServerSelfAttestationForTests();
    const store = new EventStore(join(homeDir, 'orchestration.sqlite'));
    closers.push(async () => {
      await store.close();
    });
    const eventBus = new EventBus();
    const orchestration = new OrchestrationService({
      resolveStationDefaultWorkspaceIsolation: async () => stationDefault,
      adapterRegistry: {
        register() {},
        get: () => undefined,
        list: () => [],
      } as never,
      eventBus,
      eventStore: store,
      logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn() } as never,
    });
    closers.unshift(async () => {
      await orchestration.shutdown();
    });
    const settlements = new WorktreeOutputSettlementService({
      store: store.worktreeOutputSettlementStore(),
      worktrees: new WorktreeProvisioningService(),
      pullRequestProviders: () => [],
    });

    const app = new Hono();
    let resolvePort!: (port: number) => void;
    const listening = new Promise<number>((resolve) => {
      resolvePort = resolve;
    });
    const server = serve(
      { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
      (info) => resolvePort((info as AddressInfo).port),
    );
    closers.unshift(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const port = await listening;
    const projects = new Map<
      string,
      Pick<ProjectConfig, 'id' | 'slug'> & Partial<ProjectConfig>
    >();
    const projectService = {
      listProjects: () => [...projects.values()],
      getProject: (slug: string) => {
        const project = projects.get(slug);
        if (!project) throw new Error('no project');
        return project;
      },
    };
    const scopes: Record<string, string> = {
      [OPERATE]: 'orchestration:read orchestration:operate',
      [READ_ONLY]: 'orchestration:read',
      [DELEGATION]: 'orchestration:read orchestration:operate',
    };
    stationGate.open = true;
    const identifyDevice = (credential: string) =>
      credential === DELEGATION
        ? {
            id: 'review-agent-device',
            kind: 'delegation',
            name: 'Review agent',
          }
        : undefined;
    const logger = { debug() {}, info() {}, warn: vi.fn(), error: vi.fn() };
    const context = deepStub({
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port,
      appConfig: {},
      featurePreviews: previews,
      eventBus,
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: () => ({}),
      },
      logger,
      activeAgents: new Map(),
      agentService: { listAgents: () => [] },
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map(),
      metricsLog: [],
      monitoringEvents: [],
      orchestrationEventStore: store,
      orchestrationService: orchestration,
      projectMembership: undefined,
      projectService,
      taskGraphService: new TaskGraphService(homeDir, {
        projectService: projectService as never,
      }),
      storageAdapter: deepStub(projectService),
      worktreeOutputSettlements: () => settlements,
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) => credential in scopes,
        authorizeCredential: (credential: string) => credential in scopes,
        verifyOperatorCredential: (credential: string) =>
          credential === OPERATE || credential === READ_ONLY,
        resolveGrantedScope: (credential: string) => scopes[credential],
        credentialLocality: (credential: string) =>
          credential === OPERATE ? 'home-possession' : undefined,
        identifyDevice,
        devicePairing: deepStub({
          identifyDevice,
          credentialAliasId: () => undefined,
        }),
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    const cwd =
      stationPaths &&
      vi.spyOn(process, 'cwd').mockReturnValue(stationPaths.cwd);
    const configured = (() => {
      try {
        return configureRuntimeRoutes(
          context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
        );
      } finally {
        cwd?.mockRestore();
      }
    })();
    closers.unshift(async () => {
      configured.serverUpdate.stop();
      await configured.projectRoomRuntime.close();
      await configured.projectTaskRoomRuntime?.close();
    });
    await configured.kitLifecycleReady;

    const call = async (
      credential: string,
      method: string,
      path: string,
      body?: unknown,
    ) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${credential}`,
          ...(hosted
            ? {
                'x-station-internal-token': HOSTED_PROXY,
                'x-station-internal-tenant': 'test-tenant',
              }
            : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
      return { status: response.status, json };
    };
    return { store, orchestration, call, homeDir, previews, projects, logger };
  }

  function recordWorktree(
    store: EventStore,
    id: string,
    repo: string,
    path: string,
    createdAt = new Date().toISOString(),
    projectSlug = 'one',
  ) {
    store.upsertSession({
      threadId: id,
      provider: 'station-agent',
      cwd: path,
      status: 'ready',
      createdAt,
      updatedAt: createdAt,
    });
    store.appendEvent({
      eventId: `${id}:started`,
      threadId: id,
      sessionId: id,
      provider: 'station-agent',
      method: 'session.started',
      initialState: 'created',
      createdAt,
      metadata: {
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        localProjectId: `project-${projectSlug}`,
        projectSlug,
        worktree: { mode: 'worktree', path, branch: id, repoPath: repo },
      },
    });
  }

  test('list and sizes share a Git scan until worktree activity changes', async () => {
    const { call, projects, store, previews, orchestration } = await setup();
    const repo = createRepository();
    const checkout = join(repo, '..', 'kept');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'kept', checkout);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    recordWorktree(store, 'kept', repo, checkout);
    await previews.setEnabled('kept-worktree-sizes', true);
    const scan = vi.spyOn(verifiedWorktrees, 'readVerifiedWorktrees');
    const route = '/api/projects/one/worktrees';
    const list = async () => {
      expect(await call(OPERATE, 'GET', route)).toMatchObject({
        status: 200,
        json: {
          data: { kept: [{ conversationId: 'kept', folderState: 'present' }] },
        },
      });
    };
    await list();
    expect(await call(OPERATE, 'GET', `${route}/sizes`)).toMatchObject({
      status: 200,
      json: {
        data: {
          sizes: [
            {
              conversationId: 'kept',
              size: { state: 'not-measured', reason: 'queued' },
            },
          ],
        },
      },
    });
    expect(scan).toHaveBeenCalledTimes(1);

    await list();
    expect(scan).toHaveBeenCalledTimes(2);
    expect(
      orchestration.publishDurableStationEvent({
        eventId: 'kept:turn-started',
        threadId: 'kept',
        provider: 'station-agent',
        method: 'turn.started',
        createdAt: new Date().toISOString(),
        turnId: 'kept-turn',
        prompt: 'Fixture only',
      }),
    ).toBe(true);
    expect(await call(OPERATE, 'GET', `${route}/sizes`)).toMatchObject({
      status: 200,
      json: {
        data: {
          sizes: [
            {
              conversationId: 'kept',
              size: { state: 'not-measured', reason: 'turn-running' },
            },
          ],
        },
      },
    });
    expect(scan).toHaveBeenCalledTimes(3);
  });

  test('checks the Git registration again before measuring a previously listed checkout', async () => {
    const { call, projects, store, previews } = await setup();
    const repo = createRepository();
    const checkout = join(repo, '..', 'kept');
    const replacement = join(repo, '..', 'replacement');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'kept', checkout);
    const registration = git(checkout, 'rev-parse', '--absolute-git-dir');
    mkdirSync(replacement);
    writeFileSync(join(replacement, '.git'), `gitdir: ${registration}\n`);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    recordWorktree(store, 'kept', repo, checkout);
    await previews.setEnabled('kept-worktree-sizes', true);
    const route = '/api/projects/one/worktrees';
    const scan = vi.spyOn(verifiedWorktrees, 'readVerifiedWorktrees');
    expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
      status: 200,
      json: {
        data: { kept: [{ conversationId: 'kept', folderState: 'present' }] },
      },
    });
    writeFileSync(
      join(registration, 'gitdir'),
      `${join(replacement, '.git')}\n`,
    );
    expect(gitPath(git(repo, 'worktree', 'list', '--porcelain'))).toContain(
      '/replacement',
    );
    expect(await call(READ_ONLY, 'GET', `${route}/sizes`)).toMatchObject({
      status: 200,
      json: { data: { sizes: [], complete: true } },
    });
    expect(scan).toHaveBeenCalledTimes(1);
  });

  test('refuses sizes with the preview off before any worktree filesystem call', async () => {
    const { call, projects, store, previews } = await setup();
    const repo = createRepository();
    const checkout = join(repo, '..', 'kept');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'kept', checkout);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    recordWorktree(store, 'kept', repo, checkout);
    const realpath = vi.spyOn(fsPromises, 'realpath');
    const lstat = vi.spyOn(fsPromises, 'lstat');
    const opendir = vi.spyOn(fsPromises, 'opendir');
    const route = '/api/projects/one/worktrees/sizes';
    expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
      status: 404,
      json: {
        code: 'feature_preview_disabled',
        previewId: 'kept-worktree-sizes',
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
      },
    });
    expect(realpath).not.toHaveBeenCalled();
    expect(lstat).not.toHaveBeenCalled();
    expect(opendir).not.toHaveBeenCalled();
    await previews.setEnabled('kept-worktree-sizes', true);
    expect(await call(DELEGATION, 'GET', route)).toMatchObject({ status: 404 });
    expect(opendir).not.toHaveBeenCalled();
    expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
      status: 200,
      json: {
        data: {
          complete: false,
          sizes: [
            {
              conversationId: 'kept',
              size: { state: 'not-measured', reason: 'queued' },
            },
          ],
        },
      },
    });
    await vi.waitFor(() =>
      expect(opendir).toHaveBeenCalledWith(checkout, expect.any(Object)),
    );
  });

  test('answers queued before walking a large real folder and later returns its size', async () => {
    const { call, projects, store, previews } = await setup();
    const repo = createRepository();
    const checkout = join(repo, '..', 'large');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'large', checkout);
    for (let index = 0; index < 3_000; index++) {
      writeFileSync(join(checkout, `data-${index}`), 'size fixture');
    }
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    recordWorktree(store, 'large', repo, checkout);
    const entered = deferred();
    const resume = deferred();
    const opendir = fsPromises.opendir;
    vi.spyOn(fsPromises, 'opendir').mockImplementation(async (...args) => {
      if (args[0] === checkout) {
        entered.resolve();
        await resume.promise;
      }
      return opendir(...args);
    });
    await previews.setEnabled('kept-worktree-sizes', true);
    const route = '/api/projects/one/worktrees/sizes';
    try {
      // The walk cannot finish until resume is released below. The route
      // must answer while that gate is still closed, even on a busy host.
      expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
        status: 200,
        json: {
          data: {
            complete: false,
            sizes: [
              {
                conversationId: 'large',
                size: { state: 'not-measured', reason: 'queued' },
              },
            ],
          },
        },
      });
      await entered.promise;
      expect(
        await call(READ_ONLY, 'GET', '/api/projects/one/worktrees'),
      ).toMatchObject({
        status: 200,
        json: { data: { kept: [{ folderState: 'present' }] } },
      });
    } finally {
      resume.resolve();
    }
    const bytes = (
      await Promise.all(
        [
          checkout,
          ...readdirSync(checkout).map((name) => join(checkout, name)),
        ].map((path) => fsPromises.lstat(path)),
      )
    ).reduce(
      (sum, stats) =>
        sum + (process.platform === 'win32' ? stats.size : stats.blocks * 512),
      0,
    );
    await vi.waitFor(
      async () => {
        expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
          status: 200,
          json: {
            data: {
              complete: true,
              sizes: [
                { conversationId: 'large', size: { state: 'measured', bytes } },
              ],
            },
          },
        });
      },
      { timeout: 5_000 },
    );
  }, 15_000);

  test('answers busy when a previously listed folder has one timed-out verification probe', async () => {
    const { call, projects, store, previews } = await setup();
    const repo = createRepository();
    const checkout = join(repo, '..', 'kept');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'kept', checkout);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    recordWorktree(store, 'kept', repo, checkout);
    await previews.setEnabled('kept-worktree-sizes', true);
    const route = '/api/projects/one/worktrees';
    expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
      status: 200,
      json: {
        data: { kept: [{ conversationId: 'kept', folderState: 'present' }] },
      },
    });
    const probing = deferred();
    const release = deferred();
    const realpath = fsPromises.realpath;
    vi.spyOn(fsPromises, 'realpath').mockImplementation(async (...args) => {
      if (args[0] === checkout) {
        probing.resolve();
        await release.promise;
      }
      return realpath(...args);
    });
    const open = vi.spyOn(fsPromises, 'opendir');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const reading = call(READ_ONLY, 'GET', `${route}/sizes`);
      await probing.promise;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await reading).toMatchObject({
        status: 200,
        json: {
          data: {
            complete: true,
            sizes: [
              {
                conversationId: 'kept',
                size: { state: 'not-measured', reason: 'busy' },
              },
            ],
          },
        },
      });
      expect(open.mock.calls.some(([path]) => path === checkout)).toBe(false);
    } finally {
      release.resolve();
    }
  });

  test('shares two hung filesystem slots between sizes and the list without starting another probe', async () => {
    const { call, projects, store, previews } = await setup();
    const repo = createRepository();
    const checkout = join(repo, '..', 'kept');
    const otherRepo = createRepository();
    const other = join(otherRepo, '..', 'other');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'kept', checkout);
    git(otherRepo, 'worktree', 'add', '--quiet', '-b', 'other', other);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    recordWorktree(store, 'kept', repo, checkout);
    const walking = deferred();
    const probing = deferred();
    const release = deferred();
    const opendir = fsPromises.opendir;
    const realpath = fsPromises.realpath;
    const open = vi
      .spyOn(fsPromises, 'opendir')
      .mockImplementation(async (...args) => {
        if (args[0] === checkout) {
          walking.resolve();
          await release.promise;
        }
        return opendir(...args);
      });
    const probe = vi
      .spyOn(fsPromises, 'realpath')
      .mockImplementation(async (...args) => {
        if (args[0] === otherRepo) {
          probing.resolve();
          await release.promise;
        }
        return realpath(...args);
      });
    const stat = vi.spyOn(fsPromises, 'lstat');
    const listRoute = '/api/projects/one/worktrees';
    const sizesRoute = `${listRoute}/sizes`;
    await previews.setEnabled('kept-worktree-sizes', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      expect(await call(READ_ONLY, 'GET', sizesRoute)).toMatchObject({
        status: 200,
      });
      await walking.promise;
      recordWorktree(store, 'other', otherRepo, other);
      const list = call(READ_ONLY, 'GET', listRoute);
      await probing.promise;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await list).toMatchObject({ status: 200 });
      open.mockClear();
      probe.mockClear();
      stat.mockClear();
      expect(await call(READ_ONLY, 'GET', sizesRoute)).toMatchObject({
        status: 200,
        json: {
          data: {
            sizes: expect.arrayContaining([
              {
                conversationId: 'kept',
                size: { state: 'not-measured', reason: 'queued' },
              },
              {
                conversationId: 'other',
                size: { state: 'not-measured', reason: 'busy' },
              },
            ]),
          },
        },
      });
      expect(await call(READ_ONLY, 'GET', listRoute)).toMatchObject({
        status: 200,
        json: {
          data: {
            kept: expect.arrayContaining([
              expect.objectContaining({
                conversationId: 'kept',
                folderState: 'unread',
              }),
              expect.objectContaining({
                conversationId: 'other',
                folderState: 'unread',
              }),
            ]),
          },
        },
      });
      expect(open).not.toHaveBeenCalled();
      expect(stat).not.toHaveBeenCalled();
      expect(probe).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await previews.setEnabled('kept-worktree-sizes', false);
    }
  });

  test('returns the list refusal without logging a rejected size inventory read', async () => {
    const { call, projects, store, previews, orchestration, logger } =
      await setup();
    const repo = createRepository();
    const checkout = join(repo, '..', 'kept');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'kept', checkout);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    recordWorktree(store, 'kept', repo, checkout);
    await previews.setEnabled('kept-worktree-sizes', true);
    vi.spyOn(orchestration, 'listSessionReadModel').mockRejectedValueOnce(
      new Error(`Cannot read ${checkout}`),
    );
    expect(
      await call(READ_ONLY, 'GET', '/api/projects/one/worktrees/sizes'),
    ).toEqual({
      status: 503,
      json: { success: false, error: 'Could not list worktrees.' },
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  test.each(['preview off', 'turn started'] as const)(
    '%s cancels the worker before its next filesystem read',
    async (action) => {
      const { call, projects, store, previews, orchestration } = await setup();
      const repo = createRepository();
      const checkout = join(repo, '..', 'kept');
      git(repo, 'worktree', 'add', '--quiet', '-b', 'kept', checkout);
      projects.set('one', {
        id: 'project-one',
        slug: 'one',
        workingDirectory: repo,
      });
      recordWorktree(store, 'kept', repo, checkout);
      const entered = deferred();
      const resume = deferred();
      const closed = deferred();
      const opendir = fsPromises.opendir;
      const probe = vi.spyOn(fsPromises, 'realpath');
      const stat = vi.spyOn(fsPromises, 'lstat');
      const open = vi
        .spyOn(fsPromises, 'opendir')
        .mockImplementation(async (...args) => {
          const dir = await opendir(...args);
          if (args[0] === checkout) {
            const close = dir.close.bind(dir);
            vi.spyOn(dir, 'close').mockImplementationOnce(async () => {
              await close();
              closed.resolve();
            });
            entered.resolve();
            await resume.promise;
          }
          return dir;
        });
      await previews.setEnabled('kept-worktree-sizes', true);
      const route = '/api/projects/one/worktrees/sizes';
      try {
        expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
          status: 200,
        });
        await entered.promise;
        if (action === 'preview off')
          await previews.setEnabled('kept-worktree-sizes', false);
        else
          expect(
            orchestration.publishDurableStationEvent({
              eventId: 'kept:turn-started',
              threadId: 'kept',
              provider: 'station-agent',
              method: 'turn.started',
              createdAt: new Date().toISOString(),
              turnId: 'kept-turn',
              prompt: 'Fixture only',
            }),
          ).toBe(true);
        open.mockClear();
        probe.mockClear();
        stat.mockClear();
      } finally {
        resume.resolve();
      }
      await closed.promise;
      expect(open).not.toHaveBeenCalled();
      expect(probe).not.toHaveBeenCalled();
      expect(stat).not.toHaveBeenCalled();
      if (action === 'preview off') {
        expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
          status: 404,
        });
        expect(probe).not.toHaveBeenCalled();
      } else {
        expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
          status: 200,
          json: {
            data: {
              sizes: [
                {
                  conversationId: 'kept',
                  size: { state: 'not-measured', reason: 'turn-running' },
                },
              ],
            },
          },
        });
      }
    },
  );

  test.skipIf(process.platform === 'win32')(
    'refuses a verified root swapped for a link during the open',
    async () => {
      const { call, projects, store, previews } = await setup();
      const repo = createRepository();
      const checkout = join(repo, '..', 'kept');
      const original = join(repo, '..', 'saved');
      const target = join(repo, '..', 'elsewhere');
      mkdirSync(target);
      writeFileSync(join(target, 'private'), 'not part of the worktree');
      git(repo, 'worktree', 'add', '--quiet', '-b', 'kept', checkout);
      projects.set('one', {
        id: 'project-one',
        slug: 'one',
        workingDirectory: repo,
      });
      recordWorktree(store, 'kept', repo, checkout);
      const observed = deferred();
      const opendir = fsPromises.opendir;
      const realpath = fsPromises.realpath;
      const stat = vi.spyOn(fsPromises, 'lstat');
      let swapped = false;
      vi.spyOn(fsPromises, 'opendir').mockImplementation((...args) => {
        if (args[0] === checkout && !swapped) {
          renameSync(checkout, original);
          symlinkSync(target, checkout);
          swapped = true;
        }
        return opendir(...args);
      });
      vi.spyOn(fsPromises, 'realpath').mockImplementation(async (...args) => {
        const resolved = await realpath(...args);
        if (args[0] === checkout && resolved === target) {
          unlinkSync(checkout);
          renameSync(original, checkout);
          observed.resolve();
        }
        return resolved;
      });
      await previews.setEnabled('kept-worktree-sizes', true);
      const route = '/api/projects/one/worktrees/sizes';
      try {
        expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
          status: 200,
        });
        await observed.promise;
        await vi.waitFor(async () => {
          expect(await call(READ_ONLY, 'GET', route)).toMatchObject({
            status: 200,
            json: {
              data: {
                sizes: [
                  { conversationId: 'kept', size: { state: 'unreadable' } },
                ],
              },
            },
          });
        });
        expect(
          stat.mock.calls.some(([path]) => path === join(checkout, 'private')),
        ).toBe(false);
      } finally {
        if (existsSync(original)) {
          unlinkSync(checkout);
          renameSync(original, checkout);
        }
      }
    },
  );

  test('bounds each list caller and reuses a never-returning path probe in the next scan', async () => {
    const { call, projects, orchestration, store } = await setup();
    const repo = createRepository();
    const checkout = join(repo, '..', 'kept');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'kept', checkout);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    recordWorktree(store, 'kept', repo, checkout);
    const entered = deferred();
    const resume = deferred();
    const probing = deferred();
    const nextListing = deferred();
    const model = orchestration.listSessionReadModel.bind(orchestration);
    vi.spyOn(orchestration, 'listSessionReadModel').mockImplementationOnce(
      async (...args) => {
        entered.resolve();
        await resume.promise;
        return model(...args);
      },
    );
    const realpath = fsPromises.realpath;
    let hungProbes = 0;
    vi.spyOn(fsPromises, 'realpath').mockImplementation((...args) => {
      if (
        String(args[0]).replaceAll('\\', '/') !== checkout.replaceAll('\\', '/')
      )
        return realpath(...args);
      hungProbes++;
      probing.resolve();
      return new Promise(() => {});
    });
    const readVerified = verifiedWorktrees.readVerifiedWorktrees;
    vi.spyOn(verifiedWorktrees, 'readVerifiedWorktrees')
      .mockImplementationOnce(readVerified)
      .mockImplementationOnce((...args) => {
        nextListing.resolve();
        return readVerified(...args);
      });
    const route = '/api/projects/one/worktrees';
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = call(READ_ONLY, 'GET', route);
    try {
      await entered.promise;
      // The path's two seconds extend past the caller's remaining second.
      await vi.advanceTimersByTimeAsync(7_000);
      resume.resolve();
      await probing.promise;
      const later = call(READ_ONLY, 'GET', route);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(
        await Promise.race([first, wait(300, 'still waiting')]),
      ).toMatchObject({
        status: 503,
        json: {
          error:
            "Station could not check this Project's worktrees in time. Try again in a moment.",
        },
      });
      await nextListing.promise;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await later).toMatchObject({
        status: 200,
        json: {
          data: { kept: [{ conversationId: 'kept', folderState: 'unread' }] },
        },
      });
      expect(hungProbes).toBe(1);
    } finally {
      resume.resolve();
      await vi.advanceTimersByTimeAsync(10_000);
    }
  });

  test('shows a registered worktree as unread when its Git pointer cannot be checked', async () => {
    const { call, projects, store } = await setup();
    const repo = createRepository();
    const checkout = join(repo, '..', 'kept');
    const other = join(repo, '..', 'other');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'kept', checkout);
    git(repo, 'worktree', 'add', '--quiet', '--detach', other);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    recordWorktree(store, 'kept', repo, checkout);
    const lstat = fsPromises.lstat;
    vi.spyOn(fsPromises, 'lstat').mockImplementation((...args) => {
      if (args[0] === join(checkout, '.git') || args[0] === join(other, '.git'))
        return Promise.reject(
          Object.assign(new Error('permission denied'), { code: 'EACCES' }),
        );
      return lstat(...args);
    });
    expect(
      await call(OPERATE, 'GET', '/api/projects/one/worktrees'),
    ).toMatchObject({
      status: 200,
      json: {
        data: {
          kept: [{ conversationId: 'kept', folderState: 'unread' }],
          unrecorded: [],
        },
      },
    });
  });

  async function chatDefaultsFixture(
    folder: string,
    mode: ProjectConfig['defaultWorkspaceIsolation'],
  ) {
    const createdAt = new Date(0).toISOString();
    const { call, projects } = await setup({ stationDefault: 'worktree' });
    projects.set('example', {
      id: 'project-example',
      slug: 'example',
      name: 'Example',
      workingDirectory: folder,
      defaultWorkspaceIsolation: mode,
      createdAt,
      updatedAt: createdAt,
    });
    return async () => {
      const result = await call(
        READ_ONLY,
        'GET',
        '/api/projects/example/chat-defaults',
      );
      expect(result).toMatchObject({ status: 200, json: { success: true } });
      return result.json.data;
    };
  }

  test('chat defaults detect the first commit in the same worktree Project repository', async () => {
    const repo = createRepository({ commit: false });
    const read = await chatDefaultsFixture(repo, undefined);
    expect(await read()).toHaveProperty('worktreeBase', 'no-commits');
    const probe = vi.spyOn(gitRunner, 'execGit');
    try {
      expect(await read()).toHaveProperty('worktreeBase', 'no-commits');
      expect(
        probe.mock.calls.some(([args]) => args.at(-1) === 'HEAD^{commit}'),
      ).toBe(false);
      commitRepository(repo);
      await expect
        .poll(read, { timeout: 1_350 })
        .toHaveProperty('worktreeBase', 'commit');
    } finally {
      probe.mockRestore();
    }
  });

  test('chat defaults read a Project folder reached through a symlink', async ({
    skip,
  }) => {
    const repo = createRepository({ commit: false });
    const alias = join(makeTempDir('project-alias-'), 'repository');
    try {
      symlinkSync(repo, alias, 'dir');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') {
        skip(`Directory symlinks are unavailable (${code})`);
        return;
      }
      throw error;
    }
    const read = await chatDefaultsFixture(alias, 'worktree');
    expect(await read()).toHaveProperty('worktreeBase', 'no-commits');
  });

  test('chat defaults detect an orphan branch even when another branch has commits', async () => {
    const repo = createRepository();
    git(repo, 'checkout', '--orphan', 'new-branch');
    const read = await chatDefaultsFixture(repo, 'worktree');
    expect(await read()).toHaveProperty('worktreeBase', 'no-commits');
  });

  test('chat defaults share a repository read and return unchecked at its deadline', async () => {
    const repo = createRepository();
    const read = await chatDefaultsFixture(repo, 'worktree');
    const execGit = gitRunner.execGit;
    let releaseGit = () => {};
    const heldGit = new Promise<void>((resolve) => {
      releaseGit = resolve;
    });
    let enterGit = () => {};
    const enteredGit = new Promise<void>((resolve) => {
      enterGit = resolve;
    });
    const check = vi
      .spyOn(gitRunner, 'execGit')
      .mockImplementation(async (args, options) => {
        if (args.at(-1) === 'HEAD^{commit}') {
          enterGit();
          await heldGit;
        }
        return execGit(args, options);
      });
    const reading = read();
    const callers = [reading];
    let guard: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        enteredGit,
        reading.then(() => {
          throw new Error('The route returned before checking HEAD');
        }),
      ]);
      callers.push(read());
      const result = await Promise.race([
        Promise.all(callers),
        new Promise<'still reading'>((resolve) => {
          guard = setTimeout(() => resolve('still reading'), 2_500);
        }),
      ]);
      expect(result).toEqual([
        expect.objectContaining({ worktreeBase: 'unchecked' }),
        expect.objectContaining({ worktreeBase: 'unchecked' }),
      ]);
      expect(
        check.mock.calls.filter(([args]) => args.at(-1) === 'HEAD^{commit}'),
      ).toHaveLength(1);
    } finally {
      clearTimeout(guard);
      releaseGit();
      await Promise.allSettled(callers);
      check.mockRestore();
    }
  });

  test('a later chat defaults caller can finish after the first caller times out', async () => {
    const read = await chatDefaultsFixture(createRepository(), 'worktree');
    const execGit = gitRunner.execGit;
    let releaseGit = () => {};
    const heldGit = new Promise<void>((resolve) => {
      releaseGit = resolve;
    });
    let enterGit = () => {};
    const enteredGit = new Promise<void>((resolve) => {
      enterGit = resolve;
    });
    const check = vi
      .spyOn(gitRunner, 'execGit')
      .mockImplementation(async (args, options) => {
        if (args.at(-1) === 'HEAD^{commit}') {
          enterGit();
          await heldGit;
        }
        return execGit(args, options);
      });
    const first = read();
    const callers = [first];
    try {
      await Promise.race([
        enteredGit,
        first.then(() => {
          throw new Error('The route returned before checking HEAD');
        }),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const second = read();
      callers.push(second);
      expect(await first).toHaveProperty('worktreeBase', 'unchecked');
      releaseGit();
      expect(await second).toHaveProperty('worktreeBase', 'commit');
      expect(
        check.mock.calls.filter(([args]) => args.at(-1) === 'HEAD^{commit}'),
      ).toHaveLength(1);
    } finally {
      releaseGit();
      await Promise.allSettled(callers);
      check.mockRestore();
    }
  });

  test('chat defaults omit the worktree base for a shared Project', async () => {
    const read = await chatDefaultsFixture(
      createRepository({ commit: false }),
      'shared',
    );
    expect(await read()).not.toHaveProperty('worktreeBase');
  });

  test('chat defaults leave a worktree base unchecked outside a repository', async () => {
    const read = await chatDefaultsFixture(
      makeTempDir('not-a-repository-'),
      'worktree',
    );
    expect(await read()).toHaveProperty('worktreeBase', 'unchecked');
  });

  test.each([
    ['times out', { killed: true, signal: 'SIGTERM', code: 1, stderr: '' }],
    ['fails', { code: 128, stderr: 'fatal: unable to read HEAD' }],
  ])(
    'chat defaults leave a worktree base unchecked when Git %s',
    async (_, failure) => {
      const read = await chatDefaultsFixture(createRepository(), 'worktree');
      const execGit = gitRunner.execGit;
      const check = vi
        .spyOn(gitRunner, 'execGit')
        .mockImplementation((args, options) => {
          if (args.at(-1) === 'HEAD^{commit}')
            return Promise.reject(
              Object.assign(new Error('Git failed'), failure),
            );
          return execGit(args, options);
        });
      try {
        expect(await read()).toHaveProperty('worktreeBase', 'unchecked');
        expect(
          check.mock.calls.filter(([args]) => args.at(-1) === 'HEAD^{commit}'),
        ).toHaveLength(1);
      } finally {
        check.mockRestore();
      }
    },
  );

  test('keeps Project and review checkouts out of the removal suggestions', async () => {
    const { call, homeDir, projects } = await setup();
    const repo = createRepository();
    const own = join(repo, '..', 'linked project');
    const other = join(repo, '..', 'second project');
    const otherLink = join(repo, '..', 'second project alias');
    const review = join(
      homeDir,
      '.review-evidence-workspaces',
      'review-active',
    );
    const manual = join(repo, '..', '-café checkout');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'own', own);
    git(repo, 'worktree', 'add', '--quiet', '-b', 'other', other);
    symlinkSync(other, otherLink, 'junction');
    mkdirSync(join(review, '..'), { recursive: true });
    git(repo, 'worktree', 'add', '--quiet', '--detach', review);
    git(repo, 'worktree', 'add', '--quiet', '-b', 'manual', manual);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: own,
    });
    projects.set('two', {
      id: 'project-two',
      slug: 'two',
      workingDirectory: otherLink,
    });

    const result = await call(OPERATE, 'GET', '/api/projects/one/worktrees');
    expect(result.status, JSON.stringify(result.json)).toBe(200);
    const paths = result.json.data.unrecorded.map(
      (row: { path: string }) => row.path,
    );
    expect(paths).not.toContain(realpathSync(own));
    expect(paths).not.toContain(realpathSync(other));
    expect(paths).not.toContain(realpathSync(review));
    expect(paths).toEqual([realpathSync(manual)]);
    expect(result.json.data.unrecorded[0]).toMatchObject({
      folderName: basename(realpathSync(manual)),
      removeCommand:
        process.platform === 'win32'
          ? `git -C "${realpathSync(own)}" worktree remove -- "${realpathSync(manual)}"`
          : `git -C '${realpathSync(own)}' worktree remove -- '${realpathSync(manual)}'`,
    });
    if (process.platform !== 'win32') {
      execFileSync('sh', ['-c', result.json.data.unrecorded[0].removeCommand], {
        cwd: homeDir,
        windowsHide: true,
      });
      expect(existsSync(manual)).toBe(false);
      const control = join(repo, '..', 'worktree\twith a tab');
      git(repo, 'worktree', 'add', '--quiet', '--detach', control);
      expect(
        await call(OPERATE, 'GET', '/api/projects/one/worktrees'),
      ).toMatchObject({
        status: 200,
        json: {
          data: {
            unrecorded: expect.arrayContaining([
              {
                path: realpathSync(control),
                branch: null,
                folderName: 'worktree\twith a tab',
                removeCommand: null,
              },
            ]),
          },
        },
      });
    }
    expect(
      await call(DELEGATION, 'GET', '/api/projects/one/worktrees'),
    ).toMatchObject({ status: 404 });
  });

  test('withholds suggestions for checkouts used by directory chats and other Projects or reviews', async () => {
    const { call, projects, store, homeDir } = await setup();
    const repo = createRepository();
    const direct = join(repo, '..', 'direct checkout');
    const nested = join(repo, '..', 'nested checkout');
    const parent = join(repo, '..', 'registered parent');
    const insideProject = join(parent, 'inside checkout');
    const review = join(
      homeDir,
      'other-review-home',
      'review-12345678-1234-1234-1234-123456789abc',
    );
    const manual = join(repo, '..', 'unused checkout');
    for (const path of [direct, nested, insideProject, review, manual]) {
      git(repo, 'worktree', 'add', '--quiet', '--detach', path);
    }
    const subfolder = join(nested, 'src');
    mkdirSync(subfolder);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    projects.set('parent', {
      id: 'project-parent',
      slug: 'parent',
      workingDirectory: parent,
    });
    for (const [index, cwd] of [direct, subfolder].entries()) {
      const threadId = `directory-chat-${index}`;
      const createdAt = new Date().toISOString();
      store.upsertSession({
        threadId,
        provider: 'station-agent',
        status: 'ready',
        cwd,
        createdAt,
        updatedAt: createdAt,
      });
      store.appendEvent({
        eventId: `${threadId}:started`,
        threadId,
        sessionId: threadId,
        provider: 'station-agent',
        method: 'session.started',
        initialState: 'created',
        createdAt,
        metadata: { cwd, userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      });
    }
    const result = await call(OPERATE, 'GET', '/api/projects/one/worktrees');
    expect(result.status).toBe(200);
    const paths = result.json.data.unrecorded.map(
      (row: { path: string }) => row.path,
    );
    expect(paths).not.toContain(realpathSync(direct));
    expect(paths).not.toContain(realpathSync(nested));
    expect(paths).not.toContain(realpathSync(insideProject));
    expect(paths).not.toContain(realpathSync(review));
    expect(paths).toEqual([realpathSync(manual)]);
    rmdirSync(subfolder);
    const afterRemoval = await call(
      OPERATE,
      'GET',
      '/api/projects/one/worktrees',
    );
    expect(afterRemoval.status).toBe(200);
    expect(afterRemoval.json.data.unrecorded).toEqual([
      expect.objectContaining({ path: realpathSync(manual) }),
    ]);
  });

  test('withholds checkouts containing the Station home or working folder', async () => {
    const repo = createRepository();
    const homeCheckout = join(repo, '..', 'home checkout');
    const processCheckout = join(repo, '..', 'working checkout');
    const manual = join(repo, '..', 'unused checkout');
    for (const path of [homeCheckout, processCheckout, manual])
      git(repo, 'worktree', 'add', '--quiet', '--detach', path);
    const home = join(homeCheckout, 'station home');
    const cwd = join(processCheckout, 'station process');
    mkdirSync(home);
    mkdirSync(cwd);
    const { call, projects } = await setup({ stationPaths: { home, cwd } });
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    const response = await call(OPERATE, 'GET', '/api/projects/one/worktrees');
    expect(response.status).toBe(200);
    expect(response.json.data.unrecorded).toEqual([
      expect.objectContaining({ path: realpathSync(manual) }),
    ]);
  });

  test('withholds a checkout bound to an unstarted Task while listing an unrelated checkout', async () => {
    const { call, projects, homeDir, store } = await setup();
    const repo = createRepository();
    const taskCheckout = join(repo, '..', 'task checkout');
    const unrelated = join(repo, '..', 'unrelated checkout');
    for (const path of [taskCheckout, unrelated])
      git(repo, 'worktree', 'add', '--quiet', '--detach', path);
    const taskDirectory = join(taskCheckout, 'task folder');
    mkdirSync(taskDirectory);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });

    const route = '/api/projects/one/worktrees';
    expect(await call(OPERATE, 'GET', route)).toMatchObject({
      status: 200,
      json: {
        data: {
          unrecorded: expect.arrayContaining([
            expect.objectContaining({ path: realpathSync(taskCheckout) }),
            expect.objectContaining({ path: realpathSync(unrelated) }),
          ]),
        },
      },
    });
    const task = await new TaskGraphService(homeDir, {
      resolveProjectWorkspace: () => taskDirectory,
    }).createTask({ projectId: 'project-one', title: 'Unstarted Task' });
    expect(task.workspaceBinding?.workingDirectory).toBe(
      realpathSync(taskDirectory),
    );
    expect(task.sessionId).toBeUndefined();
    expect(store.listWorktreeCheckoutDirectories()).toEqual([]);
    const result = await call(OPERATE, 'GET', route);
    expect(result.status).toBe(200);
    expect(result.json.data.unrecorded).toEqual([
      expect.objectContaining({ path: realpathSync(unrelated) }),
    ]);
  });

  test.skipIf(process.platform === 'win32')(
    'shows paths with shell punctuation without a copyable command',
    async () => {
      const { call, projects } = await setup();
      const repo = createRepository();
      const paths = [
        '\\',
        '&',
        '|',
        '^',
        ';',
        '`',
        '$',
        "'",
        '"',
        '%',
        '\u2019',
        '\u200b',
      ].map((char, index) => join(repo, '..', `checkout ${index}${char} name`));
      for (const path of paths)
        git(repo, 'worktree', 'add', '--quiet', '--detach', path);
      projects.set('one', {
        id: 'project-one',
        slug: 'one',
        workingDirectory: repo,
      });
      const result = await call(OPERATE, 'GET', '/api/projects/one/worktrees');
      expect(result.status).toBe(200);
      expect(result.json.data.unrecorded).toHaveLength(paths.length);
      for (const path of paths) {
        expect(result.json.data.unrecorded).toContainEqual(
          expect.objectContaining({
            path: realpathSync(path),
            removeCommand: null,
          }),
        );
      }
    },
  );

  test('counts live working folders toward the cap and skips removed ones', async () => {
    const { call, projects, homeDir } = await setup();
    const repo = createRepository();
    const manual = join(repo, '..', 'unused checkout');
    git(repo, 'worktree', 'add', '--quiet', '--detach', manual);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    const db = new DatabaseSync(join(homeDir, 'orchestration.sqlite'));
    try {
      db.exec(`
        BEGIN;
        WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM ids WHERE n < 8194)
        INSERT INTO provider_session_state (thread_id, provider, status, cwd, created_at, updated_at)
        SELECT 'removed-' || n, 'station-agent', 'closed',
          '/removed/checkout-' || n, '2026-08-01T00:00:00Z', '2026-08-01T00:00:00Z' FROM ids;
        INSERT INTO worktree_output_settlements (
          session_id, state, outcome, actor_kind, actor_id, request_key, request_digest,
          repo_path, worktree_path, branch, base_ref, evidence_json, requested_at, settled_at)
        SELECT thread_id, 'settled',
          CASE WHEN substr(thread_id, -1) % 2 = 0 THEN 'cleaned-up-without-decision' ELSE 'discarded' END,
          CASE WHEN substr(thread_id, -1) % 2 = 0 THEN 'station' ELSE 'person' END,
          'test-actor', thread_id, thread_id,
          '/recorded/repo', cwd, thread_id, 'main', '{}', created_at, updated_at
        FROM provider_session_state WHERE thread_id LIKE 'removed-%';
        COMMIT;`);
      const route = '/api/projects/one/worktrees';
      expect(await call(OPERATE, 'GET', route)).toMatchObject({
        status: 200,
        json: {
          data: {
            inventoryLimited: false,
            unrecorded: [
              expect.objectContaining({ path: realpathSync(manual) }),
            ],
          },
        },
      });
      db.exec(`
        INSERT INTO provider_session_state (thread_id, provider, status, cwd, created_at, updated_at)
        SELECT 'live-' || thread_id, provider, 'ready', '/live' || cwd, created_at, updated_at
        FROM provider_session_state WHERE thread_id LIKE 'removed-%' LIMIT 4097;`);
      expect(await call(OPERATE, 'GET', route)).toMatchObject({
        status: 200,
        json: {
          data: {
            inventoryLimited: false,
            unrecordedLimited: true,
            unrecorded: [],
          },
        },
      });
    } finally {
      db.close();
    }
  });

  test('deduplicates starts, ignores settled chats for the cap, and withholds suggestions when open chats overflow', async () => {
    const { call, projects, store } = await setup();
    const repo = createRepository();
    const manual = join(repo, '..', 'manual checkout');
    git(repo, 'worktree', 'add', '--quiet', '--detach', manual);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    const createdAt = '2026-08-01T00:00:00.000Z';
    const settlements = store.worktreeOutputSettlementStore();
    const start = (
      id: string,
      path: string,
      ordinal = 0,
      activity = createdAt,
    ) =>
      store.appendEvent({
        eventId: `${id}:start:${ordinal}`,
        threadId: id,
        sessionId: id,
        provider: 'station-agent',
        method: 'session.started',
        initialState: 'created',
        createdAt: activity,
        metadata: {
          localProjectId: 'project-one',
          projectSlug: 'one',
          worktree: { mode: 'worktree', path, branch: id, repoPath: repo },
        },
      });
    for (let index = 0; index < 1025; index++) {
      const id = `settled-${index}`;
      const path = join(repo, '..', id);
      start(id, path);
      settlements.insert({
        requestDigest: id,
        record: {
          sessionId: id,
          state: 'settled',
          outcome: 'discarded',
          actor: { kind: 'person', id: LOCAL_OPERATOR_PRINCIPAL_ID },
          requestKey: id,
          repoPath: repo,
          worktreePath: path,
          branch: id,
          baseRef: 'main',
          evidence: {},
          requestedAt: createdAt,
          settledAt: createdAt,
        },
      });
      start('repeated', join(repo, '..', 'repeated'), index);
    }
    const route = '/api/projects/one/worktrees';
    expect(await call(OPERATE, 'GET', route)).toMatchObject({
      status: 200,
      json: {
        data: {
          inventoryLimited: false,
          unrecorded: [expect.objectContaining({ path: realpathSync(manual) })],
        },
      },
    });
    for (let index = 0; index < 1024; index++)
      start(`open-${index}`, join(repo, '..', `open-${index}`));
    start('newest', join(repo, '..', 'newest'), 0, '2026-08-02T00:00:00.000Z');
    expect(await call(OPERATE, 'GET', route)).toMatchObject({
      status: 200,
      json: { data: { inventoryLimited: true, unrecorded: [] } },
    });
    expect(
      store.listWorktreeStartRecords('project-one').records[0]?.threadId,
    ).toBe('newest');
  });

  test('a reassigned chat cannot take a slot from the Project that did not start its worktree', async () => {
    const { call, projects, store } = await setup();
    const repo = createRepository();
    const otherRepo = createRepository();
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    projects.set('two', {
      id: 'project-two',
      slug: 'two',
      workingDirectory: otherRepo,
    });
    const oldestPath = join(repo, '..', 'oldest');
    const reassignedPath = join(otherRepo, '..', 'reassigned');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'oldest', oldestPath);
    git(
      otherRepo,
      'worktree',
      'add',
      '--quiet',
      '-b',
      'reassigned',
      reassignedPath,
    );
    recordWorktree(store, 'oldest', repo, oldestPath, '2026-08-01T00:00:00Z');
    for (let index = 0; index < 1023; index++)
      recordWorktree(
        store,
        `filler-${index}`,
        repo,
        join(repo, '..', 'missing'),
        '2026-08-02T00:00:00Z',
      );
    recordWorktree(
      store,
      'reassigned',
      otherRepo,
      reassignedPath,
      '2026-08-03T00:00:00Z',
      'two',
    );
    store.appendEvent({
      eventId: 'reassigned:configured',
      threadId: 'reassigned',
      sessionId: 'reassigned',
      provider: 'station-agent',
      method: 'session.configured',
      createdAt: '2026-08-04T00:00:00Z',
      metadata: {
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        localProjectId: 'project-one',
        projectSlug: 'one',
        worktree: {
          mode: 'worktree',
          path: reassignedPath,
          branch: 'reassigned',
          repoPath: otherRepo,
        },
      },
    });

    const target = await call(READ_ONLY, 'GET', '/api/projects/one/worktrees');
    expect(target.status).toBe(200);
    expect(target.json.data.inventoryLimited).toBe(false);
    const kept = target.json.data.kept;
    expect(kept).toHaveLength(1024);
    expect(kept).toContainEqual(
      expect.objectContaining({
        conversationId: 'oldest',
        folderState: 'present',
      }),
    );
    expect(kept).not.toContainEqual(
      expect.objectContaining({ conversationId: 'reassigned' }),
    );
    expect(
      await call(READ_ONLY, 'GET', '/api/projects/two/worktrees'),
    ).toMatchObject({
      status: 200,
      json: {
        data: {
          kept: [{ conversationId: 'reassigned', folderState: 'present' }],
          inventoryLimited: false,
        },
      },
    });
  }, 20_000);

  test('a request arriving during a Git read receives the next snapshot', async () => {
    const { call, projects } = await setup();
    const repo = createRepository();
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    const inProgress = deferred();
    const newerRequest = deferred();
    const release = deferred();
    const readVerified = verifiedWorktrees.readVerifiedWorktrees;
    const read = vi
      .spyOn(verifiedWorktrees, 'readVerifiedWorktrees')
      .mockImplementationOnce(async (...args) => {
        const listing = await readVerified(...args);
        inProgress.resolve();
        await release.promise;
        return listing;
      });
    const route = '/api/projects/one/worktrees';
    const first = call(OPERATE, 'GET', route);
    try {
      await inProgress.promise;
      const checkout = join(repo, '..', 'new checkout');
      git(repo, 'worktree', 'add', '--quiet', '--detach', checkout);
      const get = projects.get.bind(projects);
      vi.spyOn(projects, 'get').mockImplementationOnce((slug) => {
        newerRequest.resolve();
        return get(slug);
      });
      const second = call(OPERATE, 'GET', route);
      await newerRequest.promise;
      release.resolve();
      expect(await first).toMatchObject({
        status: 200,
        json: { data: { unrecorded: [] } },
      });
      expect(await second).toMatchObject({
        status: 200,
        json: {
          data: {
            unrecorded: [
              expect.objectContaining({ path: realpathSync(checkout) }),
            ],
          },
        },
      });
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      release.resolve();
      await first;
    }
  });

  test('a hosted Station does not list unrecorded checkouts even for a home credential', async () => {
    const { call, projects } = await setup({ hosted: true });
    const repo = createRepository();
    const manual = join(repo, '..', 'hosted-manual');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'manual', manual);
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    const result = await call(OPERATE, 'GET', '/api/projects/one/worktrees');
    expect(result.status, JSON.stringify(result.json)).toBe(200);
    expect(result.json.data.unrecorded).toEqual([]);
  });

  test('reads only visible chat worktrees in the Project and degrades one repository at a time', async () => {
    const { call, projects, store } = await setup();
    const repo = createRepository();
    const originalRepo = createRepository();
    projects.set('one', {
      id: 'project-one',
      slug: 'one',
      workingDirectory: repo,
    });
    const start = (input: {
      id: string;
      directory?: string;
      private?: boolean;
      project?: string;
      task?: boolean;
      alias?: boolean;
      writer?: boolean;
    }) => {
      const { id, directory = repo, project = 'one' } = input;
      const path = join(directory, '..', id);
      git(directory, 'worktree', 'add', '--quiet', '-b', id, path);
      const recordedPath = input.alias ? `${path} alias` : path;
      if (input.alias) symlinkSync(path, recordedPath, 'junction');
      const owner = input.private
        ? 'another-owner'
        : LOCAL_OPERATOR_PRINCIPAL_ID;
      const createdAt = new Date().toISOString();
      store.upsertSession({
        threadId: id,
        provider: 'station-agent',
        status: 'ready',
        cwd: path,
        createdAt,
        updatedAt: createdAt,
      });
      store.appendEvent({
        eventId: `${id}:started`,
        threadId: id,
        sessionId: id,
        provider: 'station-agent',
        method: 'session.started',
        createdAt,
        initialState: 'created',
        metadata: {
          userId: owner,
          projectSlug: project,
          localProjectId: `project-${project}`,
          worktree: {
            mode: 'worktree',
            path: recordedPath,
            branch: id,
            repoPath: directory,
            ...(input.task
              ? { owner: { kind: 'task', taskId: 'task-1' } }
              : {}),
          },
          ...(input.writer
            ? { parallelWriterDecision: { policy: 'isolate' } }
            : {}),
        },
      });
    };
    start({ id: 'visible', alias: true });
    start({ id: 'private', private: true });
    start({ id: 'task', task: true });
    start({ id: 'writer', writer: true });
    start({ id: 'other-project', project: 'two' });
    start({ id: 'historical', directory: originalRepo });
    const readVerified = verifiedWorktrees.readVerifiedWorktrees;
    let reads = 0;
    let cap = false;
    vi.spyOn(verifiedWorktrees, 'readVerifiedWorktrees').mockImplementation(
      async (...args) => {
        const [repository] = args;
        if (repository.top === originalRepo)
          throw new Error('simulated timed-out Git read');
        if (++reads === 1)
          throw new verifiedWorktrees.WorktreeListingChangedError(
            'repository changed',
          );
        const listing = await readVerified(...args);
        return cap
          ? {
              ...listing,
              entries: listing.entries.filter((entry) => entry.main),
              truncated: true,
            }
          : listing;
      },
    );
    const route = '/api/projects/one/worktrees';
    const result = await call(OPERATE, 'GET', route);
    expect(result.status, JSON.stringify(result.json)).toBe(200);
    expect(reads).toBe(2);
    expect(result.json.data.kept).toHaveLength(3);
    expect(result.json.data.kept).toEqual(
      expect.arrayContaining([
        // A busy folder gave this one its own copy: its work is found here too.
        expect.objectContaining({
          conversationId: 'writer',
          folderState: 'present',
          canDiscard: true,
        }),
        expect.objectContaining({
          conversationId: 'visible',
          folderState: 'present',
          canDiscard: true,
        }),
        expect.objectContaining({
          conversationId: 'historical',
          folderState: 'unread',
          canDiscard: true,
        }),
      ]),
    );
    expect(result.json.data.unrecorded).toEqual([]);
    expect(result.json.data.repositories).toContainEqual({
      path: originalRepo,
      truncated: false,
      unread: true,
    });

    cap = true;
    const limited = await call(READ_ONLY, 'GET', route);
    expect(limited.status).toBe(200);
    expect(limited.json.data.kept).toContainEqual(
      expect.objectContaining({
        conversationId: 'visible',
        folderState: 'not-checked',
        canDiscard: false,
      }),
    );
    expect(limited.json.data.unrecorded).toEqual([]);
    expect(limited.json.data.repositories).toContainEqual({
      path: repo,
      truncated: true,
      unread: false,
    });
    renameSync(originalRepo, `${originalRepo}-moved`);
    for (const restoreEmptyDirectory of [false, true]) {
      if (restoreEmptyDirectory) mkdirSync(originalRepo);
      const moved = await call(READ_ONLY, 'GET', route);
      expect(moved.json.data.kept).toContainEqual(
        expect.objectContaining({
          conversationId: 'historical',
          folderState: 'not-checked',
        }),
      );
    }
  });

  test('the operator settles their Session; the read scope reads but cannot settle', async () => {
    const { store, orchestration, call } = await setup();
    const repo = createRepository();
    const sessionId = 'route-session';
    const metadata = await new WorktreeProvisioningService().provision({
      repoPath: repo,
      threadId: sessionId,
      providerKind: 'codex',
      isolation: { mode: 'worktree', policy: { cleanupOnCompletion: false } },
    });
    if (!metadata) throw new Error('no worktree');
    orchestration.seedSessionRecord({
      threadId: sessionId,
      provider: 'codex',
      ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
    });
    store.appendEvent({
      eventId: 'route-session-worktree',
      threadId: sessionId,
      sessionId,
      provider: 'codex',
      method: 'session.started',
      createdAt: new Date().toISOString(),
      metadata: { worktree: metadata },
    } as never);
    const path = `/api/orchestration/sessions/${sessionId}/worktree-settlement`;
    const discard = { requestKey: 'discard-1', outcome: 'discarded' };

    expect(await call(READ_ONLY, 'GET', path)).toMatchObject({
      status: 200,
      json: { success: true, data: { settlement: null } },
    });
    const refused = await call(READ_ONLY, 'POST', path, discard);
    expect(refused.status).toBe(403);
    expect(existsSync(metadata.path)).toBe(true);

    expect(
      await call(OPERATE, 'POST', path, {
        ...discard,
        actor: { kind: 'person', id: 'someone-else' },
      }),
    ).toMatchObject({ status: 400 });
    const recorded = await call(OPERATE, 'POST', path, discard);
    expect(recorded).toMatchObject({
      status: 201,
      json: {
        data: {
          status: 'recorded',
          settlement: {
            outcome: 'discarded',
            actor: { kind: 'person', id: LOCAL_OPERATOR_PRINCIPAL_ID },
          },
        },
      },
    });
    expect(existsSync(metadata.path)).toBe(false);
    expect(await call(READ_ONLY, 'GET', path)).toMatchObject({
      status: 200,
      json: { data: { settlement: { outcome: 'discarded' } } },
    });
  });

  test('collision reads require the preview and show only readable active worktrees in the same Project', async () => {
    const { store, orchestration, call, previews } = await setup();
    const repo = createRepository();
    const now = new Date().toISOString();
    const startWriter = (
      threadId: string,
      cwd: string,
      owner: string,
      projectSlug: string,
    ) => {
      store.upsertSession({
        threadId,
        cwd,
        provider: 'station-agent',
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      });
      store.appendEvent({
        eventId: `${threadId}:started`,
        threadId,
        sessionId: threadId,
        provider: 'station-agent',
        method: 'session.started',
        createdAt: now,
        initialState: 'created',
        metadata: { userId: owner, projectSlug },
      });
      expect(
        orchestration.publishDurableStationEvent({
          eventId: `${threadId}:turn`,
          threadId,
          provider: 'station-agent',
          method: 'turn.started',
          createdAt: now,
          turnId: `${threadId}-turn`,
          prompt: 'Edit the file',
        }),
      ).toBe(true);
    };
    for (const [id, owner, project, file] of [
      ['visible', LOCAL_OPERATOR_PRINCIPAL_ID, 'one', 'visible.txt'],
      ['private', 'another-owner', 'one', 'private.txt'],
      ['other-project', LOCAL_OPERATOR_PRINCIPAL_ID, 'two', 'other.txt'],
    ]) {
      const cwd = join(repo, '..', id);
      git(repo, 'worktree', 'add', '--quiet', '-b', id, cwd);
      writeFileSync(join(repo, file), 'subject edit');
      writeFileSync(join(cwd, file), 'other edit');
      startWriter(id, cwd, owner, project);
    }
    startWriter('subject', repo, LOCAL_OPERATOR_PRINCIPAL_ID, 'one');
    expect(orchestration.listActiveTurnThreadIds().sort()).toEqual([
      'other-project',
      'private',
      'subject',
      'visible',
    ]);
    const view = (id: string) =>
      `/api/orchestration/sessions/${id}?view=workspace-collisions-v1`;
    expect(await call(OPERATE, 'GET', view('subject'))).toMatchObject({
      status: 404,
      json: { code: 'feature_preview_disabled' },
    });
    await previews.setEnabled('parallel-worktree', true);
    expect(await call(OPERATE, 'GET', view('private'))).toEqual({
      status: 404,
      json: { success: false, error: 'Session not found' },
    });
    expect(await call(OPERATE, 'GET', view('subject'))).toEqual({
      status: 200,
      json: {
        success: true,
        data: {
          workspaceFileCollisions: [
            { otherSessionId: 'visible', paths: ['visible.txt'] },
          ],
        },
      },
    });
  });

  test('checkpoint patches and line comments require mutation authority and Undo rechecks the preview and caller', async () => {
    const { orchestration, call, homeDir, previews } = await setup();
    const repo = createRepository();
    const threadId = 'checkpoint-session';
    const turnId = 'checkpoint-turn';
    const file = join(repo, 'README.md');
    const refs = new CheckpointRefStore();
    const index = new CheckpointIndexStore(homeDir);
    orchestration.seedSessionRecord({
      threadId,
      provider: 'station-agent',
      ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
    });
    for (const phase of ['baseline', 'settle'] as const) {
      writeFileSync(file, `${phase}\n`);
      const captured = await refs.capture({
        repoDir: repo,
        threadId,
        turnId,
        checkpointId: `cp-${phase}`,
        kind: phase,
      });
      if (captured.status !== 'captured')
        throw new Error(`Failed to capture ${phase}`);
      index.recordTurnPhase(threadId, turnId, () => ({
        [phase]: { status: 'captured', ...captured.checkpoint },
      }));
    }
    git(repo, 'config', 'color.diff', 'always');
    git(repo, 'config', 'diff.noprefix', 'true');
    const checkpoints = `/api/orchestration/sessions/${threadId}/checkpoints`;
    const diff = `${checkpoints}?diff=${turnId}`;
    expect(await call(OPERATE, 'GET', diff)).toMatchObject({
      status: 404,
      json: { code: 'feature_preview_disabled' },
    });
    await previews.setEnabled('parallel-worktree', true);
    const mutation = vi.spyOn(orchestration, 'canUserEndSession');
    mutation.mockReturnValueOnce(false);
    expect(await call(OPERATE, 'GET', checkpoints)).toMatchObject({
      status: 200,
    });
    expect(await call(OPERATE, 'GET', diff)).toEqual({
      status: 404,
      json: { success: false, error: 'Session not found' },
    });
    mutation.mockRestore();
    const patch = await call(OPERATE, 'GET', diff);
    expect(patch).toMatchObject({
      status: 200,
      json: {
        data: {
          patch: expect.stringContaining('diff --git a/README.md b/README.md'),
        },
      },
    });
    expect(patch.json.data.patch).not.toContain('\u001b');
    expect(patch.json.data.patch).toContain('+settle');

    const review = `${diff}&review=1`;
    const comments = `${checkpoints}/${turnId}/comments`;
    expect(await call(OPERATE, 'GET', review)).toMatchObject({
      status: 404,
      json: { code: 'feature_preview_disabled', previewId: 'chat-workspace' },
    });
    await previews.setEnabled('chat-workspace', true);
    const observed = await call(OPERATE, 'GET', review);
    expect(observed).toMatchObject({
      status: 200,
      json: {
        data: {
          revision: expect.stringMatching(/^[a-f0-9]{64}$/),
          comments: [],
        },
      },
    });
    const input = {
      revision: observed.json.data.revision,
      filePath: 'README.md',
      side: 'additions',
      lineNumber: 1,
      body: 'Preserve the original wording.',
      authorId: 'untrusted-author',
    };
    await previews.setEnabled('chat-workspace', false);
    expect(await call(OPERATE, 'POST', comments, input)).toMatchObject({
      status: 404,
      json: { code: 'feature_preview_disabled', previewId: 'chat-workspace' },
    });
    expect(existsSync(join(homeDir, 'turn-patch-comments'))).toBe(false);
    await previews.setEnabled('chat-workspace', true);
    expect(
      await call(OPERATE, 'POST', comments, { ...input, lineNumber: 2 }),
    ).toMatchObject({ status: 409 });
    expect(
      await call(OPERATE, 'POST', comments, {
        ...input,
        revision: '0'.repeat(64),
      }),
    ).toMatchObject({ status: 409 });
    const created = await call(OPERATE, 'POST', comments, input);
    expect(created).toMatchObject({
      status: 201,
      json: {
        data: { authorId: LOCAL_OPERATOR_PRINCIPAL_ID, body: input.body },
      },
    });
    expect(await call(OPERATE, 'GET', review)).toMatchObject({
      status: 200,
      json: { data: { comments: [created.json.data] } },
    });
    const denyComment = vi
      .spyOn(orchestration, 'canUserMutateSession')
      .mockReturnValue(false);
    try {
      expect(await call(OPERATE, 'POST', comments, input)).toMatchObject({
        status: 404,
      });
    } finally {
      denyComment.mockRestore();
    }

    const previewPath = `${checkpoints}/${turnId}/restore-preview`;
    const restorePath = `${checkpoints}/${turnId}/restore`;
    expect(
      await call(READ_ONLY, 'POST', previewPath, { phase: 'undo' }),
    ).toMatchObject({
      status: 403,
    });
    const denied = vi
      .spyOn(orchestration, 'canUserMutateSession')
      .mockReturnValue(false);
    try {
      expect(
        await call(OPERATE, 'POST', previewPath, { phase: 'undo' }),
      ).toMatchObject({
        status: 404,
      });
      expect(await call(OPERATE, 'POST', restorePath, {})).toMatchObject({
        status: 404,
      });
    } finally {
      denied.mockRestore();
    }
    const preview = await call(
      OPERATE,
      'POST',
      `${checkpoints}/${turnId}/restore-preview`,
      { phase: 'undo' },
    );
    expect(preview).toMatchObject({
      status: 200,
      json: { data: { undoTurn: true } },
    });
    const confirm = () =>
      call(OPERATE, 'POST', `${checkpoints}/${turnId}/restore`, {
        confirmed: true,
        previewId: preview.json.data.previewId,
        expectedCurrentTreeSha: preview.json.data.currentTreeSha,
      });
    await previews.setEnabled('parallel-worktree', false);
    expect(await confirm()).toMatchObject({
      status: 404,
      json: { code: 'feature_preview_disabled' },
    });
    expect(readFileSync(file, 'utf8')).toBe('settle\n');
    await previews.setEnabled('parallel-worktree', true);
    const recheck = vi
      .spyOn(orchestration, 'canUserMutateSession')
      .mockReturnValueOnce(true)
      .mockReturnValue(false);
    expect(await confirm()).toMatchObject({
      status: 409,
      json: { reason: 'authorization_changed' },
    });
    recheck.mockRestore();
    expect(readFileSync(file, 'utf8')).toBe('settle\n');
    expect(
      await call(
        OPERATE,
        'GET',
        `/api/orchestration/sessions/${threadId}/checkpoint-restores`,
      ),
    ).toMatchObject({ status: 200, json: { data: [] } });
  });
});
