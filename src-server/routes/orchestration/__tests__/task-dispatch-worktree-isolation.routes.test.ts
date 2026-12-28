/**
 * #4507: a Task dispatched on a worktree-isolated Project runs in that
 * Task's own worktree.
 *
 * Drives the real dispatch route, the real Dispatcher and TaskGraph
 * adapters, the real `resolveTaskDispatchAgentStart` resolver, the real
 * `WorktreeProvisioningService` against a real git repository, and a real
 * OrchestrationService (with its Project list, so a directory outside the
 * Project must be admitted) over a real EventStore. Only the engine is a
 * fake; it records the directory it was started in. The Station's own HTTP
 * reads are answered in the shapes the real routes return.
 */
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { gitPath } from '../../../__test-utils__/git-path.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { TEST_AUTHOR } from '../../../__test-utils__/task-change-author.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSessionStartInput,
} from '../../../providers/adapter-shape.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { ENGINE_OWNER_ONLY_REASON } from '../../../services/orchestration/coding-engine-for-others.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { captureExecutionWorkspaceBinding } from '../../../services/orchestration/execution-workspace-binding.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import { composeTaskDispatcher } from '../../../services/projects/task-dispatch-composition.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import {
  TaskOutputModule,
  TaskOutputNotFoundError,
} from '../../../services/projects/task-output-module.js';
import {
  type GitCommandRunner,
  SpawnGitCommandRunner,
  WorktreeProvisioningService,
} from '../../../services/projects/worktree-provisioning-service.js';
import {
  assertTaskDispatchAgentExists,
  continueExecutionTargetMessage,
  resolveTaskDispatchAgentStart,
} from '../../../tools/station-control-delegation.js';
import { killGitProcessTree, spawnGit } from '../../../utils/git-exec.js';
import { createTaskRoutes } from '../tasks.js';

/** Finalization opens checked repository snapshots; slow on a loaded host. */
const FINALIZED = { timeout: 15_000, interval: 50 };

const CURRENT_API = 'http://task-dispatch-worktree.test';
const ENVIRONMENT_ID = 'environment-current';
// The Station's owner in person: the operator. Coding engines run only for
// them, so a made-up id would be refused (see the row near the end).
const OWNER = LOCAL_OPERATOR_PRINCIPAL_ID;

class FakeClaudeAdapter implements ProviderAdapterShape {
  readonly provider = 'claude' as const;
  private readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  private readonly sessions = new Map<string, { threadId: string }>();
  readonly startSession = vi.fn(async (input: ProviderSessionStartInput) => {
    const now = new Date().toISOString();
    const session = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready' as const,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(input.threadId, session);
    this.events.push({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      method: 'session.started',
      initialState: 'created',
      createdAt: now,
      metadata: { ...input.metadata, cwd: input.cwd },
    } as CanonicalRuntimeEvent);
    return session;
  });
  readonly sendTurn = vi.fn(async (input: ProviderSendTurnInput) => ({
    threadId: input.threadId,
    turnId: `turn-${this.sendTurn.mock.calls.length}`,
  }));
  readonly interruptTurn = vi.fn(async () => ({
    outcome: 'no-active-turn' as const,
  }));
  readonly steerTurn = vi.fn(async () => undefined);
  readonly respondToRequest = vi.fn(async () => undefined);
  async listSessions() {
    return [];
  }
  async hasSession(threadId: string) {
    return this.sessions.has(threadId);
  }
  async discardSession(threadId: string) {
    this.sessions.delete(threadId);
  }
  async stopSession(threadId: string) {
    this.sessions.delete(threadId);
  }
  async stopAll() {
    this.sessions.clear();
  }
  async getPrerequisites() {
    return [];
  }
  streamEvents(options?: { signal?: AbortSignal }) {
    return this.events.iterable(options);
  }
  readonly metadata: ProviderAdapterMetadata = {
    displayName: 'Claude Runtime',
    description: 'claude adapter for tests',
    capabilities: ['agent-runtime'],
    engineId: engineId('claude'),
    builtin: true,
    modelLaunch: {
      defaultAtStart: 'engine-selected',
      omissionAtResume: 'engine-selected',
      omissionPerTurn: 'engine-selected',
      overrideAtStart: true,
      overrideAtResume: true,
      overridePerTurn: true,
    },
  };
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function installCurrentStation(
  projectDirectory: string,
  isolation: 'shared' | 'worktree' | undefined,
) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`)
        return json({ environmentId: ENVIRONMENT_ID });
      if (url === `${CURRENT_API}/api/agents/task-lead`)
        return json({
          success: true,
          data: {
            slug: 'task-lead',
            name: 'Task lead',
            available: true,
            execution: { agentConnectionId: 'claude', modelId: 'haiku' },
          },
        });
      if (url === `${CURRENT_API}/api/connections/claude`)
        return json({
          success: true,
          data: {
            id: 'claude',
            kind: 'agent',
            type: 'claude',
            name: 'Claude Code',
            enabled: true,
            capabilities: ['agent-runtime'],
            config: { provider: 'claude' },
            status: 'ready',
            prerequisites: [],
          },
        });
      if (url === `${CURRENT_API}/api/projects/project-alpha`)
        return json({
          success: true,
          data: {
            id: 'project-alpha',
            slug: 'project-alpha',
            name: 'Project alpha',
            workingDirectory: projectDirectory,
            ...(isolation ? { defaultWorkspaceIsolation: isolation } : {}),
          },
        });
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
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
  });
}

/** The linked worktrees git has registered for `repo`, canonical paths. */
function linkedWorktrees(repo: string): { path: string; branch?: string }[] {
  const entries: { path: string; branch?: string }[] = [];
  for (const block of git(repo, 'worktree', 'list', '--porcelain')
    .trim()
    .split('\n\n')) {
    const lines = block.split('\n');
    const path = lines
      .find((line) => line.startsWith('worktree '))
      ?.slice('worktree '.length);
    const branch = lines
      .find((line) => line.startsWith('branch '))
      ?.slice('branch refs/heads/'.length);
    if (path && realpathSync(path) !== realpathSync(repo))
      entries.push({ path: realpathSync(path), ...(branch ? { branch } : {}) });
  }
  return entries;
}

describe('Task dispatch honours the Project worktree isolation (#4507)', () => {
  const makeTempDir = trackTempDirs();
  const services: OrchestrationService[] = [];
  const stores: EventStore[] = [];
  let home: string;
  let workspace: string;

  beforeEach(() => {
    process.env.STATION_API_BASE = CURRENT_API;
    process.env.STATION_INTERNAL_API_TOKEN = 'internal-test-token';
    home = makeTempDir('task-dispatch-wt-home-');
    // The repository sits inside its own temp parent, so the default
    // `<repo>-worktrees` sibling is cleaned up with it.
    const parent = realpathSync(makeTempDir('task-dispatch-wt-'));
    workspace = join(parent, 'repo');
    mkdirSync(workspace);
    git(workspace, 'init', '--quiet', '--initial-branch=main');
    git(workspace, 'config', 'core.autocrlf', 'false');
    writeFileSync(join(workspace, 'README.md'), 'project\n');
    git(workspace, 'add', 'README.md');
    git(workspace, 'commit', '--quiet', '-m', 'initial');
  });

  afterEach(async () => {
    try {
      for (const service of services.splice(0)) await service.shutdown();
    } finally {
      for (const store of stores.splice(0)) store.close();
      vi.unstubAllGlobals();
    }
  });

  function compose(
    worktreeProvisioning?: NonNullable<
      ConstructorParameters<typeof TaskGraphService>[1]
    >['worktreeProvisioning'],
    reader: string = OWNER,
  ) {
    const eventStore = new EventStore(join(home, 'orchestration.sqlite'));
    stores.push(eventStore);
    const claude = new FakeClaudeAdapter();
    const service = new OrchestrationService({
      adapterRegistry: {
        register() {},
        get: (provider: string) =>
          provider === claude.provider ? claude : undefined,
        list: () => [claude],
      },
      eventBus: new EventBus(),
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
      // Production lists Projects, so a start outside the Project folder is
      // refused unless the server admitted that exact directory.
      listProjects: () => [
        {
          slug: 'project-alpha',
          id: 'project-alpha',
          workingDirectory: workspace,
        },
      ],
      resolveSessionAgent: createSessionAgentResolver({
        loadAgentSpec: async (slug) =>
          slug === 'task-lead'
            ? {
                name: 'Task lead',
                prompt: 'You lead this Task.',
                execution: {
                  agentConnectionId: engineConnectionId('claude'),
                  modelId: 'haiku',
                },
              }
            : null,
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      }),
    });
    services.push(service);
    const graph = new TaskGraphService(home, {
      orchestrationService: service,
      projectService: {
        getProject: (slug: string) => {
          if (slug !== 'project-alpha') throw new Error('missing project');
          return {
            id: slug,
            slug,
            name: 'Project alpha',
            workingDirectory: workspace,
            createdAt: '2026-11-04T00:00:00.000Z',
            updatedAt: '2026-11-04T00:00:00.000Z',
          };
        },
      },
      ...(worktreeProvisioning ? { worktreeProvisioning } : {}),
    });
    const dispatcher = composeTaskDispatcher(graph, {
      resolveAgentStart: (input) =>
        resolveTaskDispatchAgentStart(input, service),
      assertAgentExists: (agentId) =>
        assertTaskDispatchAgentExists(agentId, service),
    });
    const routes = createTaskRoutes(graph, {
      taskDispatcher: dispatcher,
      readAuthorityForRequest: () =>
        sessionReadAuthorityFromRequest(reader, undefined, undefined),
      canReadSession: () => true,
      resolveProjectWorkspace: (projectId: string) =>
        projectId === 'project-alpha' ? workspace : undefined,
    });
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        credential: 'operator-credential',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    app.route('/', routes);
    return { app, graph, claude, dispatcher, service, eventStore };
  }

  async function createTask(app: Hono, title: string): Promise<string> {
    const created = await readJson(
      await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'project-alpha',
          title,
          agentId: 'task-lead',
        }),
      }),
    );
    expect(created.success).toBe(true);
    return created.data.id as string;
  }

  async function dispatch(app: Hono, taskId: string) {
    const response = await app.request(`/${taskId}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'task-lead',
        sourceSurface: 'project-page',
      }),
    });
    const body = await readJson(response);
    expect(body.error).toBeUndefined();
    expect(body.data.dispatch).toMatchObject({ outcome: 'started' });
    return body.data.dispatch.sessionId as string;
  }

  function startOf(
    claude: FakeClaudeAdapter,
    sessionId: string,
  ): ProviderSessionStartInput {
    const start = claude.startSession.mock.calls
      .map(([input]) => input)
      .find((input) => input.threadId === sessionId);
    if (!start) throw new Error(`No engine start for ${sessionId}`);
    return start;
  }

  test.skipIf(process.platform === 'win32').each([
    {
      name: 'Task dispatch recovers from git worktree add interrupted by SIGKILL',
      signal: 'SIGKILL',
      mode: 'unrecorded',
    },
    {
      name: 'Task dispatch recovers from git worktree add interrupted by SIGTERM',
      signal: 'SIGTERM',
      mode: 'unrecorded',
    },
    {
      name: 'Task dispatch refuses an interrupted replacement of its recorded checkout',
      signal: 'SIGKILL',
      mode: 'recorded',
    },
    {
      name: 'A chat cannot continue in an interrupted replacement of its recorded checkout',
      signal: 'SIGKILL',
      mode: 'chat',
    },
    {
      name: 'Task dispatch refuses an interrupted checkout whose .git points at an indexed checkout',
      signal: 'SIGKILL',
      mode: 'redirected',
    },
  ] as const)('$name', async ({ signal, mode }) => {
    installCurrentStation(workspace, 'worktree');
    writeFileSync(join(workspace, '.gitattributes'), '*.slow filter=stall\n');
    writeFileSync(join(workspace, 'unfinished.slow'), 'tracked content\n');
    git(workspace, 'add', '.gitattributes', 'unfinished.slow');
    git(workspace, 'commit', '--quiet', '-m', 'filter fixture');
    const marker = join(home, 'checkout-blocked');
    const smudge = join(home, 'pause-smudge');
    writeFileSync(
      smudge,
      '#!/bin/sh\n: > "$STATION_TEST_SMUDGE_MARKER"\nexec sleep 10\n',
      { mode: 0o700 },
    );
    const real = new SpawnGitCommandRunner();
    let armed = mode !== 'recorded' && mode !== 'chat';
    let interruptedPath: string | undefined;
    const run: GitCommandRunner['run'] = async (args, options) => {
      const add = args.findIndex(
        (arg, i) => arg === 'worktree' && args[i + 1] === 'add',
      );
      if (add < 0 || !armed) return real.run(args, options);
      armed = false;
      const path = args.at(-2);
      interruptedPath = path;
      const command = [
        ...args.slice(0, add),
        '-c',
        `filter.stall.smudge=${smudge}`,
        '-c',
        'filter.stall.required=true',
        ...args.slice(add),
      ];
      const env = { ...options?.env, STATION_TEST_SMUDGE_MARKER: marker };
      if (signal === 'SIGTERM')
        return real.run(command, { ...options, env, timeoutMs: 2_000 });
      const child = spawnGit(command, { env, stdio: 'ignore' });
      const closed = once(child, 'close');
      try {
        await vi.waitFor(
          () => expect(existsSync(marker)).toBe(true),
          FINALIZED,
        );
      } finally {
        killGitProcessTree(child, 'SIGKILL');
      }
      const [, endedBy] = await closed;
      expect(endedBy).toBe('SIGKILL');
      throw new Error('Git checkout was interrupted in the test');
    };
    const worktrees = new WorktreeProvisioningService({ run });
    if (mode === 'chat') {
      const threadId = 'chat-with-interrupted-replacement';
      const metadata = await worktrees.provision({
        repoPath: workspace,
        threadId,
        providerKind: 'claude',
        isolation: { mode: 'worktree' },
      });
      if (!metadata) throw new Error('Expected the chat to have a worktree');
      git(workspace, 'worktree', 'remove', metadata.path);
      armed = true;
      await expect(
        run([
          '-C',
          workspace,
          'worktree',
          'add',
          metadata.path,
          metadata.branch,
        ]),
      ).rejects.toThrow('Git checkout was interrupted in the test');
      expect(git(workspace, 'worktree', 'list', '--porcelain')).toContain(
        'locked initializing',
      );
      await expect(
        captureExecutionWorkspaceBinding({
          threadId,
          ownerThreadId: threadId,
          projectSlug: 'project-alpha',
          cwd: metadata.path,
          worktree: metadata,
        }),
      ).rejects.toThrow('Git did not finish creating this chat’s worktree.');
      return;
    }

    const { app, graph, claude } = compose(worktrees);
    const taskId = await createTask(app, 'Task with an interrupted worktree');
    let recordedPath: string | undefined;
    if (mode === 'recorded') {
      const session = await dispatch(app, taskId);
      recordedPath = startOf(claude, session).cwd;
      if (!recordedPath)
        throw new Error('Expected the first dispatch to own a worktree');
      expect(graph.readTaskWorktree(taskId)?.path).toBe(recordedPath);
      await graph.updateTaskStatus(taskId, 'blocked');
      rmSync(recordedPath, { recursive: true });
      claude.startSession.mockClear();
      armed = true;
    }
    const post = () =>
      app.request(`/${taskId}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: 'task-lead',
          sourceSurface: 'project-page',
        }),
      });
    const firstDispatch = await post();
    expect(firstDispatch.status).toBe(400);
    expect(existsSync(marker)).toBe(true);
    expect(interruptedPath).toEqual(expect.any(String));
    if (recordedPath) expect(interruptedPath).toBe(recordedPath);
    expect(claude.startSession).not.toHaveBeenCalled();

    if (signal === 'SIGTERM') {
      expect(existsSync(interruptedPath!)).toBe(false);
      expect(git(workspace, 'worktree', 'list', '--porcelain')).not.toContain(
        interruptedPath,
      );
      const started = await dispatch(app, taskId);
      expect(startOf(claude, started).cwd).toBe(interruptedPath);
      expect(
        readFileSync(join(interruptedPath!, 'unfinished.slow'), 'utf8'),
      ).toBe('tracked content\n');
      return;
    }

    const gitDir = git(
      interruptedPath!,
      'rev-parse',
      '--absolute-git-dir',
    ).trim();
    const lockPath = join(gitDir, 'locked');
    const lock = readFileSync(lockPath);
    const head = readFileSync(join(gitDir, 'HEAD'));
    expect(lock.toString().trim()).toBe('initializing');
    expect(existsSync(join(gitDir, 'index'))).toBe(false);
    if (mode === 'redirected') {
      const independent = makeTempDir('indexed-checkout-');
      git(workspace, 'worktree', 'add', '--detach', independent);
      const indexedGitDir = git(
        independent,
        'rev-parse',
        '--absolute-git-dir',
      ).trim();
      expect(existsSync(join(indexedGitDir, 'index'))).toBe(true);
      writeFileSync(
        join(interruptedPath!, '.git'),
        `gitdir: ${indexedGitDir}\n`,
      );
    }
    const recordBytes = () =>
      readdirSync(gitDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .sort()
        .map((file) => [file, readFileSync(file)]);
    const gitRecord = recordBytes();
    const before = git(workspace, 'worktree', 'list', '--porcelain', '-z');
    const taskRecord = join(home, 'task-worktrees.json');
    const priorTaskRecord = recordedPath ? readFileSync(taskRecord) : undefined;
    const second = await post();
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({
      code: 'task-worktree-create-unfinished',
      details: { worktreePath: interruptedPath },
    });
    expect(claude.startSession).not.toHaveBeenCalled();
    expect(git(workspace, 'worktree', 'list', '--porcelain', '-z')).toBe(
      before,
    );
    expect(readFileSync(lockPath)).toEqual(lock);
    expect(readFileSync(join(gitDir, 'HEAD'))).toEqual(head);
    expect(existsSync(join(gitDir, 'index'))).toBe(false);
    expect(recordBytes()).toEqual(gitRecord);
    if (priorTaskRecord)
      expect(readFileSync(taskRecord)).toEqual(priorTaskRecord);
  });

  test('a dirty Project refuses Task dispatch and reports three changed paths', async () => {
    installCurrentStation(workspace, 'worktree');
    const { app, claude } = compose();
    const taskId = await createTask(app, 'Task with a dirty Project');
    for (const path of ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'])
      writeFileSync(join(workspace, path), 'uncommitted fixture');
    const response = await app.request(`/${taskId}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'task-lead',
        sourceSurface: 'project-page',
      }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'task-worktree-project-dirty',
      details: {
        changedPaths: ['a.txt', 'b.txt', 'c.txt'],
        remainingChangedPathCount: 2,
      },
    });
    expect(claude.startSession).not.toHaveBeenCalled();
  });

  test('a Task dispatch reports the old worktree path when Git holds submodule data', async () => {
    installCurrentStation(workspace, 'worktree');
    const { app, claude } = compose();
    const taskId = await createTask(app, 'Task with previous submodule data');
    const source = makeTempDir('task-submodule-source-');
    git(source, 'init', '--quiet');
    git(source, 'commit', '--quiet', '--allow-empty', '-m', 'submodule');
    git(
      workspace,
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'add',
      source,
      'sub',
    );
    git(workspace, 'commit', '--quiet', '-m', 'add submodule');
    const { metadata } =
      await new WorktreeProvisioningService().provisionForTask({
        repoPath: workspace,
        taskId,
        providerKind: 'claude',
        isolation: {
          mode: 'worktree',
          policy: { worktreeBaseDir: makeTempDir('old-task-worktrees-') },
        },
      });
    git(
      metadata.path,
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'update',
      '--init',
      '--quiet',
    );
    const subGitDir = git(
      join(metadata.path, 'sub'),
      'rev-parse',
      '--absolute-git-dir',
    ).trim();
    const previousPath = realpathSync(metadata.path);
    rmSync(previousPath, { recursive: true });

    const response = await app.request(`/${taskId}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'task-lead',
        sourceSurface: 'project-page',
      }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'task-worktree-has-submodules',
      error: expect.stringContaining('Git still holds submodule data'),
      details: { worktreePath: previousPath },
    });
    expect(claude.startSession).not.toHaveBeenCalled();
    expect(existsSync(subGitDir)).toBe(true);
  });

  test('Task dispatch names the unavailable parent and gives distinct advice for an offline drive', async () => {
    installCurrentStation(workspace, 'worktree');
    const { app, claude } = compose();
    const taskId = await createTask(app, 'Task on a disconnected drive');
    const drive = realpathSync(makeTempDir('task-worktree-drive-'));
    const parent = join(drive, 'worktrees');
    const { metadata } =
      await new WorktreeProvisioningService().provisionForTask({
        repoPath: workspace,
        taskId,
        providerKind: 'claude',
        isolation: { mode: 'worktree', policy: { worktreeBaseDir: parent } },
      });
    renameSync(parent, join(drive, 'disconnected'));

    const response = await app.request(`/${taskId}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'task-lead',
        sourceSurface: 'project-page',
      }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'task-worktree-parent-unavailable',
      error:
        'If this folder is on a drive or network share, reconnect it. Create it again only if you deleted it, since Station will then forget the previous Task worktree.',
      details: { worktreeParentPath: parent, worktreePath: metadata.path },
    });
    expect(git(workspace, 'worktree', 'list', '--porcelain')).toContain(
      gitPath(metadata.path),
    );
    expect(claude.startSession).not.toHaveBeenCalled();
  });

  test('Task dispatch reports a locked previous checkout and never starts the agent', async () => {
    installCurrentStation(workspace, 'worktree');
    const { app, claude } = compose();
    const taskId = await createTask(app, 'Task with a locked checkout');
    const { metadata } =
      await new WorktreeProvisioningService().provisionForTask({
        repoPath: workspace,
        taskId,
        providerKind: 'claude',
        isolation: {
          mode: 'worktree',
          policy: { worktreeBaseDir: makeTempDir('locked-task-worktrees-') },
        },
      });
    const previousPath = realpathSync(metadata.path);
    const gitDir = git(previousPath, 'rev-parse', '--absolute-git-dir').trim();
    git(
      workspace,
      'worktree',
      'lock',
      '--reason',
      'Drive disconnected',
      previousPath,
    );
    rmSync(previousPath, { recursive: true });

    const response = await app.request(`/${taskId}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'task-lead',
        sourceSurface: 'project-page',
      }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'task-worktree-locked',
      error: expect.stringContaining('Reconnect its drive'),
      details: { worktreePath: previousPath },
    });
    expect(claude.startSession).not.toHaveBeenCalled();
    expect(existsSync(join(gitDir, 'locked'))).toBe(true);
  });

  test.each(['external drive', 'initializing'])(
    'Task dispatch adopts its intact checkout locked for %s',
    async (reason) => {
      installCurrentStation(workspace, 'worktree');
      const { app, claude } = compose();
      const taskId = await createTask(
        app,
        'Task retry using a locked checkout',
      );
      const { metadata } =
        await new WorktreeProvisioningService().provisionForTask({
          repoPath: workspace,
          taskId,
          providerKind: 'claude',
          isolation: { mode: 'worktree' },
        });
      const path = realpathSync(metadata.path);
      const record = git(path, 'rev-parse', '--absolute-git-dir').trim();
      git(workspace, 'worktree', 'lock', '--reason', reason, path);
      const lock = join(record, 'locked');
      const before = readFileSync(lock);

      const sessionId = await dispatch(app, taskId);
      expect(startOf(claude, sessionId).cwd).toBe(path);
      expect(readFileSync(lock)).toEqual(before);
      expect(git(path, 'status', '--porcelain')).toBe('');
    },
  );

  test.each([true, false])(
    'reviews the Task record at its own derived path before retrying (locked: %s)',
    async (locked) => {
      installCurrentStation(workspace, 'worktree');
      const real = new SpawnGitCommandRunner();
      const mutations: string[][] = [];
      const worktrees = new WorktreeProvisioningService({
        run(args, options) {
          if (
            args.includes('worktree') &&
            (args.includes('remove') || args.includes('add'))
          )
            mutations.push(args);
          return real.run(args, options);
        },
      });
      const { app, claude } = compose(worktrees);
      const taskId = await createTask(
        app,
        'Task retry at its own worktree path',
      );
      const { metadata } =
        await new WorktreeProvisioningService().provisionForTask({
          repoPath: workspace,
          taskId,
          providerKind: 'claude',
          isolation: { mode: 'worktree' },
        });
      const path = realpathSync(metadata.path);
      const record = git(path, 'rev-parse', '--absolute-git-dir').trim();
      git(
        path,
        'commit',
        '--allow-empty',
        '--quiet',
        '-m',
        'retained task commit',
      );
      const tip = git(path, 'rev-parse', 'HEAD').trim();
      if (locked)
        git(workspace, 'worktree', 'lock', '--reason', 'initializing', path);
      const files = [
        'HEAD',
        'index',
        'logs/HEAD',
        ...(locked ? ['locked'] : []),
      ];
      const before = files.map((file) => readFileSync(join(record, file)));
      rmSync(path, { recursive: true });

      const response = await app.request(`/${taskId}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: 'task-lead',
          sourceSurface: 'project-page',
        }),
      });
      if (locked) {
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          code: 'task-worktree-locked',
          details: { worktreePath: path },
        });
        expect(mutations).toHaveLength(0);
        expect(files.map((file) => readFileSync(join(record, file)))).toEqual(
          before,
        );
        expect(claude.startSession).not.toHaveBeenCalled();
        return;
      }

      expect(response.status).toBe(200);
      expect(
        mutations.map((args) => args[args.indexOf('worktree') + 1]),
      ).toEqual(['remove', 'add']);
      expect(mutations.some((args) => args.includes('--force'))).toBe(false);
      expect(claude.startSession.mock.calls[0]?.[0].cwd).toBe(path);
      expect(git(path, 'rev-parse', 'HEAD').trim()).toBe(tip);
    },
  );

  test('two concurrent dispatches of different Tasks get distinct checkouts', async () => {
    installCurrentStation(workspace, 'worktree');
    const { app, graph, claude } = compose();
    const first = await createTask(app, 'First Task');
    const second = await createTask(app, 'Second Task');

    const [firstSession, secondSession] = await Promise.all([
      dispatch(app, first),
      dispatch(app, second),
    ]);
    const firstCwd = startOf(claude, firstSession).cwd!;
    const secondCwd = startOf(claude, secondSession).cwd!;

    // Each Session runs in a checkout of its own, neither of them the
    // Project's shared checkout.
    expect(realpathSync(firstCwd)).not.toBe(workspace);
    expect(realpathSync(secondCwd)).not.toBe(workspace);
    expect(realpathSync(firstCwd)).not.toBe(realpathSync(secondCwd));
    const registered = linkedWorktrees(workspace);
    expect(registered.map((entry) => entry.path).sort()).toEqual(
      [realpathSync(firstCwd), realpathSync(secondCwd)].sort(),
    );

    // A file one Task writes is in its checkout only.
    writeFileSync(join(firstCwd, 'first-only.txt'), 'first\n');
    expect(existsSync(join(firstCwd, 'first-only.txt'))).toBe(true);
    expect(existsSync(join(secondCwd, 'first-only.txt'))).toBe(false);
    expect(existsSync(join(workspace, 'first-only.txt'))).toBe(false);
    expect(readFileSync(join(secondCwd, 'README.md'), 'utf8')).toBe(
      'project\n',
    );

    // The Task records its worktree, on a branch derived from the Task, and
    // the start records the real binding rather than `shared`.
    const firstWorktree = graph.readTaskWorktree(first);
    expect(firstWorktree).toMatchObject({
      mode: 'worktree',
      path: firstCwd,
      owner: { kind: 'task', taskId: first },
    });
    expect(firstWorktree!.branch).toMatch(
      new RegExp(`^station/task/task-${first}-[0-9a-f]{32}$`),
    );
    expect(
      registered.find((entry) => entry.path === realpathSync(firstCwd))?.branch,
    ).toBe(firstWorktree!.branch);
    // The record lives in its own file. The task store keeps only the
    // fields an older Station's reader accepts, so a downgrade can still
    // read every Task.
    const taskStore = JSON.parse(
      readFileSync(join(home, 'task-graph.json'), 'utf8'),
    ) as { tasks: Record<string, unknown>[] };
    expect(taskStore.tasks).toHaveLength(2);
    for (const task of taskStore.tasks)
      expect(Object.keys(task)).not.toContain('taskWorktree');
    expect(
      JSON.parse(readFileSync(join(home, 'task-worktrees.json'), 'utf8'))
        .entries[first].worktree,
    ).toEqual(firstWorktree);
    expect(startOf(claude, firstSession)).toMatchObject({
      workspaceIsolation: { mode: 'worktree' },
      metadata: expect.objectContaining({
        workspaceIsolation: { mode: 'worktree' },
        worktree: expect.objectContaining({ path: firstCwd }),
        projectSlug: 'project-alpha',
      }),
    });
    // The Project checkout binding is unchanged, so the Task view still
    // reads it as available.
    expect(
      (await graph.readTaskForOpen(first))?.workspaceBinding,
    ).toMatchObject({ availability: 'available', workingDirectory: workspace });
  });

  test('a second dispatch of the same Task reuses its worktree and branch; canceling preserves it', async () => {
    installCurrentStation(workspace, 'worktree');
    const { app, graph, claude } = compose();
    const taskId = await createTask(app, 'Reused Task');

    const firstSession = await dispatch(app, taskId);
    const firstCwd = startOf(claude, firstSession).cwd!;
    const recorded = graph.readTaskWorktree(taskId)!;
    writeFileSync(join(firstCwd, 'progress.txt'), 'work so far\n');

    // Re-dispatch: the Task leaves in_progress through blocked.
    await graph.updateTaskStatus(taskId, 'blocked');
    const secondSession = await dispatch(app, taskId);
    expect(secondSession).not.toBe(firstSession);
    const secondCwd = startOf(claude, secondSession).cwd!;

    expect(secondCwd).toBe(firstCwd);
    expect(readFileSync(join(secondCwd, 'progress.txt'), 'utf8')).toBe(
      'work so far\n',
    );
    expect(graph.readTaskWorktree(taskId)).toEqual(recorded);
    expect(linkedWorktrees(workspace)).toEqual([
      { path: realpathSync(firstCwd), branch: recorded.branch },
    ]);

    // A canceled Task did not complete: its worktree and branch are kept
    // (`preserveOnFailure` defaults to true), and so is the record.
    await graph.updateTaskStatus(taskId, 'canceled');
    await vi.waitFor(
      async () =>
        expect(
          (await graph.readTaskForOpen(taskId))?.taskWorktree?.kept?.reason,
        ).toBe('policy'),
      FINALIZED,
    );
    expect(existsSync(join(firstCwd, 'progress.txt'))).toBe(true);
    expect(graph.readTaskWorktree(taskId)).toEqual(recorded);
  });

  // `/chat/:id/continue` and the lead wake both enter here. After a Station
  // restart no process-local workspace capability survives, so the
  // continuation's new Session may run in the Task's worktree only because
  // the server-written room binding names that Task.
  test('a follow-up after a restart starts the Task Session again in the Task worktree', async () => {
    installCurrentStation(workspace, 'worktree');
    const before = compose();
    const taskId = await createTask(before.app, 'Follow-up Task');
    const sessionId = await dispatch(before.app, taskId);
    const worktree = before.graph.readTaskWorktree(taskId)!;
    // Station stops: the service shuts down and its store closes.
    await before.service.shutdown();
    services.splice(services.indexOf(before.service), 1);
    before.eventStore.close();
    stores.splice(stores.indexOf(before.eventStore), 1);

    const after = compose();
    await continueExecutionTargetMessage(
      {
        conversationId: sessionId,
        message: 'Carry on',
        userId: OWNER,
        readAuthority: sessionReadAuthorityFromRequest(
          OWNER,
          undefined,
          undefined,
        ),
      },
      after.service,
    );

    expect(after.claude.startSession).toHaveBeenCalledTimes(1);
    const restarted = after.claude.startSession.mock.calls[0]![0];
    expect(restarted.cwd).toBe(worktree.path);
    expect(restarted.metadata).toMatchObject({
      worktree: expect.objectContaining({
        path: worktree.path,
        owner: { kind: 'task', taskId },
      }),
    });
  });

  // A corrupt (or newer-version) worktree store must not make Tasks
  // unopenable: reads see no entries; writes still refuse to replace it.
  test('an unreadable worktree store leaves Tasks openable and refuses to be overwritten', async () => {
    installCurrentStation(workspace, 'worktree');
    const { app, graph } = compose();
    const taskId = await createTask(app, 'Task with a damaged store');
    await dispatch(app, taskId);
    const storePath = join(home, 'task-worktrees.json');
    writeFileSync(storePath, '{"version": 2, "entries": {');

    const opened = await app.request(`/${taskId}`);
    expect(opened.status).toBe(200);
    const body = await readJson(opened);
    expect(body.data).toMatchObject({ id: taskId });
    expect(body.data.taskWorktree).toBeUndefined();
    // Its worktree is on disk but unvouched for: the Task's working
    // directory is unknown, never the shared Project checkout.
    expect(body.data.taskWorktreeUnknown).toBe(true);
    expect(graph.taskWorkingDirectory(graph.readTask(taskId)!)).toBeUndefined();
    writeFileSync(join(workspace, 'shared-only.txt'), 'shared\n');
    const outputs = new TaskOutputModule({
      homeDir: join(home, 'output-check'),
      taskGraphService: graph,
    });
    await expect(
      outputs.create(taskId, {
        operationId: 'snapshot-while-unknown',
        relativePath: 'shared-only.txt',
        title: 'Shared checkout file',
      }),
    ).rejects.toBeInstanceOf(TaskOutputNotFoundError);

    // A new dispatch would record a worktree: it refuses instead of
    // replacing a file this Station cannot read.
    await graph.updateTaskStatus(taskId, 'blocked');
    const response = await app.request(`/${taskId}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'task-lead' }),
    });
    const refused = await readJson(response);
    expect(refused.success).not.toBe(true);
    expect(readFileSync(storePath, 'utf8')).toBe('{"version": 2, "entries": {');
  });

  test('the Tasks list carries the same worktree projection the Task view does', async () => {
    installCurrentStation(workspace, 'worktree');
    const { app } = compose();
    const isolated = await createTask(app, 'Isolated Task');
    const undispatched = await createTask(app, 'Not yet dispatched');
    await dispatch(app, isolated);
    const listed = async () =>
      (await readJson(await app.request('/?projectId=project-alpha')))
        .data as Array<Record<string, any>>;
    const row = (rows: Array<Record<string, any>>, id: string) =>
      rows.find((task) => task.id === id);

    const opened = (await readJson(await app.request(`/${isolated}`))).data;
    const rows = await listed();
    expect(row(rows, isolated)?.taskWorktree?.branch).toMatch(
      /^station\/task\/task-/,
    );
    expect(row(rows, isolated)?.taskWorktree).toEqual(opened.taskWorktree);
    expect(row(rows, undispatched)).not.toHaveProperty('taskWorktree');
    expect(row(rows, undispatched)).not.toHaveProperty('taskWorktreeUnknown');

    // A record for an earlier incarnation of the id is not this Task's.
    const storePath = join(home, 'task-worktrees.json');
    const store = JSON.parse(readFileSync(storePath, 'utf8'));
    const recorded = store.entries[isolated];
    store.entries[isolated] = {
      ...recorded,
      taskCreatedAt: '2020-01-01T00:00:00.000Z',
    };
    writeFileSync(storePath, JSON.stringify(store));
    expect(row(await listed(), isolated)).not.toHaveProperty('taskWorktree');

    // An unreadable record store with the worktree on disk: unknown.
    writeFileSync(storePath, '{"version": 2, "entries": {');
    const unknown = row(await listed(), isolated);
    expect(unknown?.taskWorktreeUnknown).toBe(true);
    expect(unknown).not.toHaveProperty('taskWorktree');
    expect(row(await listed(), undispatched)).not.toHaveProperty(
      'taskWorktreeUnknown',
    );
  });

  test('a shared Project dispatches in its shared checkout, unchanged', async () => {
    installCurrentStation(workspace, undefined);
    const { app, graph, claude } = compose();
    const taskId = await createTask(app, 'Shared Task');

    const sessionId = await dispatch(app, taskId);
    const start = startOf(claude, sessionId);

    expect(realpathSync(start.cwd!)).toBe(workspace);
    expect(start.workspaceIsolation).toEqual({ mode: 'shared' });
    expect(start.metadata).toMatchObject({
      workspaceIsolation: { mode: 'shared' },
    });
    expect(start.metadata?.worktree).toBeUndefined();
    expect(graph.readTaskWorktree(taskId)).toBeUndefined();
    expect(linkedWorktrees(workspace)).toEqual([]);
  });

  test.each([
    {
      name: 'somebody who is not the Station’s owner starts no Task engine, and is told why',
      claims: {},
    },
    {
      name: 'a Task dispatch body cannot name the Station’s owner for another caller',
      claims: {
        ownerUserId: OWNER,
        userId: OWNER,
        metadata: { userId: OWNER },
        runtimeConfig: { metadata: { userId: OWNER } },
      },
    },
  ])('$name', async ({ claims }) => {
    installCurrentStation(workspace, 'worktree');
    const { app, claude } = compose(undefined, 'someone-made-up');
    const taskId = await createTask(app, 'Not the owner’s Task');
    const response = await app.request(`/${taskId}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'task-lead',
        sourceSurface: 'project-page',
        ...claims,
      }),
    });
    const body = await readJson(response);
    expect(claude.startSession).not.toHaveBeenCalled();
    expect(body).toMatchObject({
      success: false,
      error: ENGINE_OWNER_ONLY_REASON,
    });
  });

  test('a dispatch that times out during provisioning leaves no unowned worktree', async () => {
    installCurrentStation(workspace, 'worktree');
    const real = new WorktreeProvisioningService();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let provisioning: Promise<unknown> | undefined;
    const { app, graph, claude, dispatcher } = compose({
      // The real provisioning, held until the dispatch has stopped waiting.
      provisionForTask: (request) => {
        const pending = gate.then(() => real.provisionForTask(request));
        provisioning ??= pending;
        return pending;
      },
      finalizeForTask: (request) => real.finalizeForTask(request),
    });
    const taskId = await createTask(app, 'Slow Task');
    const before = graph.readTaskView(taskId)!;

    const outcome = await dispatcher.dispatch(taskId, {
      agentId: 'task-lead',
      ownerUserId: OWNER,
      fullAccessGrant: null,
      author: TEST_AUTHOR,
      timeoutMs: 200,
    });

    // Nothing started and nothing about the dispatch was written.
    expect(outcome).toMatchObject({ kind: 'aborted', retryable: true });
    expect(claude.startSession).not.toHaveBeenCalled();
    expect(graph.readTaskView(taskId)).toMatchObject({
      status: before.status,
      updatedAt: before.updatedAt,
    });
    expect(graph.readTaskWorktree(taskId)).toBeUndefined();

    // The checkout finishes after the dispatch gave up. It is owned: the
    // Task records it, and it is the only worktree git has.
    release();
    await provisioning;
    await vi.waitFor(
      () => expect(graph.readTaskWorktree(taskId)).toBeDefined(),
      FINALIZED,
    );
    const late = graph.readTaskWorktree(taskId)!;
    expect(late.owner).toEqual({ kind: 'task', taskId });
    expect(linkedWorktrees(workspace)).toEqual([
      { path: realpathSync(late.path), branch: late.branch },
    ]);

    // The next dispatch runs in that same checkout.
    const sessionId = await dispatch(app, taskId);
    expect(startOf(claude, sessionId).cwd).toBe(late.path);
    expect(linkedWorktrees(workspace)).toHaveLength(1);

    // And the Task finishing removes it (`cleanupOnCompletion` defaults to
    // true) and forgets it.
    await graph.updateTaskStatus(taskId, 'done');
    await vi.waitFor(() => {
      expect(existsSync(late.path)).toBe(false);
      expect(graph.readTaskWorktree(taskId)).toBeUndefined();
    }, FINALIZED);
    expect(linkedWorktrees(workspace)).toEqual([]);
    expect(git(workspace, 'branch', '--list', late.branch).trim()).toBe('');
  });
});
