/**
 * #4771: the worktree settlement route through the production runtime
 * composition (`configureRuntimeRoutes`: the credential pipeline, the
 * pairing scope table, the conversation authority binding and the mount),
 * over a real orchestration SQLite store, a real repository and the real
 * settlement service. Stand-ins: the support services, and an operator
 * credential whose granted scope the test chooses.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { CheckpointIndexStore } from '../../../services/checkpoints/checkpoint-index-store.js';
import { CheckpointRefStore } from '../../../services/checkpoints/checkpoint-ref-store.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { WorktreeOutputSettlementService } from '../../../services/projects/worktree-output-settlement-service.js';
import { WorktreeProvisioningService } from '../../../services/projects/worktree-provisioning-service.js';
import * as gitRunner from '../../../utils/git-exec.js';
import { createLogger } from '../../../utils/logger.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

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
const makeTempDir = trackTempDirs({ lifetime: 'file' });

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

describe('worktree settlement through the runtime route composition (#4771)', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  async function setup(
    projects: ProjectConfig[] = [],
    stationDefault?: ProjectConfig['defaultWorkspaceIsolation'],
  ) {
    const homeDir = makeTempDir('runtime-worktree-settlement-');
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
    const projectService = {
      listProjects: () => projects,
      getProject: (slug: string) => {
        const project = projects.find((project) => project.slug === slug);
        if (!project) throw new Error('no project');
        return project;
      },
    };
    const scopes: Record<string, string> = {
      [OPERATE]: 'orchestration:read orchestration:operate',
      [READ_ONLY]: 'orchestration:read',
    };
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
      logger: { debug() {}, info() {}, warn: vi.fn(), error() {} },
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
      storageAdapter: deepStub({}),
      worktreeOutputSettlements: () => settlements,
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) => credential in scopes,
        authorizeCredential: (credential: string) => credential in scopes,
        verifyOperatorCredential: (credential: string) => credential in scopes,
        resolveGrantedScope: (credential: string) => scopes[credential],
        identifyDevice: () => undefined,
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    const configured = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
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
    return { store, orchestration, call, homeDir, previews };
  }

  async function chatDefaultsFixture(
    folder: string,
    mode: ProjectConfig['defaultWorkspaceIsolation'],
  ) {
    const createdAt = new Date(0).toISOString();
    const { call } = await setup(
      [
        {
          id: 'project-example',
          slug: 'example',
          name: 'Example',
          workingDirectory: folder,
          defaultWorkspaceIsolation: mode,
          createdAt,
          updatedAt: createdAt,
        },
      ],
      'worktree',
    );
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

  test('checkpoint diffs require mutation authority and Undo rechecks both the preview and caller at confirmation', async () => {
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
    const mutation = vi.spyOn(orchestration, 'canUserMutateSession');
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
