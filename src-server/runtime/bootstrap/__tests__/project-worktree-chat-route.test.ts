/**
 * #5957: an ordinary chat in a Project whose mode is worktree, through the
 * real chat route, the real foreground execution, the real provisioning
 * service and a real repository. Two chats get two worktrees; a reply and a
 * restart stay in the first chat's worktree, a stopped chat keeps it, and a
 * person discards it (#5990) through any Session of the chat.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  CLIENT_ORIGIN_HEADER,
  serializeClientReportedOrigin,
} from '@kontourai/station-contracts/client-origin';
import { summarizeManagedPolicy } from '@kontourai/station-contracts/managed-policy';
import { APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE } from '@kontourai/station-contracts/orchestration';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import type {
  ProjectWorktreesRead,
  WorkspaceIsolationMode,
} from '@kontourai/station-contracts/workspace-isolation';
import {
  decodeManagedPolicy,
  managedPolicyDigest,
} from '@kontourai/station-shared/managed-policy';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  continuityRegistry,
  TerminalHandoffAdapter,
} from '../../../__test-utils__/scripted-continuity-adapter.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { installManagedAppSettings } from '../../../domain/managed-settings.js';
import { createOrchestrationRoutes } from '../../../routes/orchestration/orchestration.js';
import { createWorktreeOutputSettlementRoutes } from '../../../routes/orchestration/worktree-output-settlement.js';
import { createProjectWorktreeRoutes } from '../../../routes/projects/project-worktree-routes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { runAsStationServer } from '../../../security/station-server-scope.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import { createProjectKeptWorktreeReader } from '../../../services/projects/project-kept-worktrees.js';
import { createProjectWorktreeSizer } from '../../../services/projects/project-worktree-sizes.js';
import { executeExecutionTargetMessage } from '../../../tools/station-control-delegation.js';
import { createWorktreeFilesystemBudget } from '../../../utils/worktree-fs-budget.js';
import { StationRuntime } from '../station-runtime.js';

const makeTempDir = trackTempDirs();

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

describe('Project worktrees through the chat route', () => {
  const stationOrigin = 'http://worktree-chat.test';
  const owner = LOCAL_OPERATOR_PRINCIPAL_ID;
  const agent = agentId('example-agent');
  const provider = 'scripted';
  const runtimes: StationRuntime[] = [];

  afterEach(async () => {
    try {
      for (const runtime of runtimes.splice(0).reverse())
        await runtime.shutdown();
    } finally {
      installManagedAppSettings(null);
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  function projectFixture() {
    const root = realpathSync(makeTempDir('station-chat-worktree-'));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    git(repo, 'init', '--quiet', '--initial-branch=main');
    writeFileSync(join(repo, 'README.md'), 'project\n');
    git(repo, 'add', 'README.md');
    git(repo, 'commit', '--quiet', '--no-gpg-sign', '-m', 'initial');
    const home = join(root, 'station');
    mkdirSync(home);
    return { repo, home };
  }

  function chatStation(
    project: ReturnType<typeof projectFixture>,
    turnOrdinalOffset = 0,
    preview = { enabled: false },
    defaultWorkspaceIsolation: WorkspaceIsolationMode = 'worktree',
    caller: 'operator' | 'station' = 'operator',
  ) {
    const runtime = new StationRuntime({
      projectHomeDir: project.home,
      port: 0,
      logLevel: 'error',
    });
    runtimes.push(runtime);
    const store = runtime['orchestrationEventStore'];
    const bus = runtime.eventBus;
    const adapter = new TerminalHandoffAdapter(
      provider,
      false,
      undefined,
      turnOrdinalOffset,
    );
    const logger = { debug: vi.fn(), warn: vi.fn() };
    const service = new OrchestrationService({
      adapterRegistry: continuityRegistry([adapter]),
      eventBus: bus,
      eventStore: store,
      listProjects: () => [
        {
          id: 'project-example',
          slug: 'example',
          workingDirectory: project.repo,
          defaultWorkspaceIsolation,
        },
      ],
      resolveProjectSessionDirectory: async () => project.repo,
      loadAgentExecutionConfig: async () => ({}),
      resolveSessionAgent: createSessionAgentResolver({
        loadAgentSpec: async (slug) => ({
          name: slug,
          prompt: 'Fixture instructions',
          skills: [],
          tools: { mcpServers: [] },
        }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      }),
      logger,
    });
    runtime['orchestrationService'] = service;
    vi.stubEnv('STATION_API_BASE', stationOrigin);
    vi.stubEnv('STATION_INTERNAL_API_TOKEN', 'fixture-credential');
    vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0]) => {
      switch (String(input)) {
        case stationOrigin + '/.well-known/station/v1':
          return Response.json({ environmentId: 'worktree-station' });
        case stationOrigin + '/api/agents/' + agent:
          return Response.json({
            success: true,
            data: {
              slug: agent,
              available: true,
              executionDefault: true,
              execution: { agentConnectionId: provider },
            },
          });
        case stationOrigin + '/api/connections/' + provider:
          return Response.json({
            success: true,
            data: {
              id: provider,
              name: 'Scripted engine',
              type: 'agent-runtime',
              kind: 'agent',
              enabled: true,
              status: 'ready',
              capabilities: ['agent-runtime'],
              prerequisites: [],
              config: { provider },
            },
          });
        case stationOrigin + '/api/projects/example':
          return Response.json({
            success: true,
            data: {
              workingDirectory: project.repo,
              defaultWorkspaceIsolation,
            },
          });
        default:
          throw new Error('Unexpected Station read: ' + String(input));
      }
    });
    const initializeChatMemory = vi.fn();
    const app = new Hono();
    app.use('*', async (context, next) => {
      setRuntimeAuthenticatedRequestPrincipal(
        context.req.raw,
        caller === 'station'
          ? {
              kind: 'credential',
              credential: 'office',
              authority: 'device-credential',
              deviceId: 'office',
              deviceKind: 'delegation',
              source: 'bearer',
            }
          : {
              kind: 'credential',
              credential: 'operator',
              authority: 'operator-credential',
              source: 'bearer',
            },
      );
      await next();
    });
    app.route(
      '/api/orchestration',
      createOrchestrationRoutes(service, {
        eventBus: bus,
        logger,
        getUserId: () => owner,
        isRequestPrincipalCurrent: () => true,
        resolveInboundDeviceKind: () =>
          caller === 'station' ? 'delegation' : undefined,
        initializeChatMemory,
        startWorkspaceChoice: {
          select: ({ enabled, disabled }) =>
            preview.enabled ? enabled() : disabled(),
        },
        executeForegroundMessage: (input) =>
          runAsStationServer(() =>
            executeExecutionTargetMessage(
              {
                ...input,
                readAuthority: sessionReadAuthorityFromRequest(
                  input.userId,
                  undefined,
                  undefined,
                ),
              },
              service,
            ),
          ),
      }),
    );
    app.route(
      '/api/orchestration',
      createWorktreeOutputSettlementRoutes({
        orchestration: service,
        settlements: () => runtime['worktreeOutputSettlements'],
        authority: () =>
          sessionReadAuthorityFromRequest(owner, undefined, undefined),
        current: () => true,
      }),
    );
    const filesystemBudget = createWorktreeFilesystemBudget();
    app.route(
      '/api/projects',
      createProjectWorktreeRoutes({
        project: (slug) =>
          slug === 'example'
            ? {
                id: 'project-example',
                slug,
                repositoryDirectory: project.repo,
              }
            : undefined,
        current: () => true,
        authority: () =>
          sessionReadAuthorityFromRequest(owner, undefined, undefined),
        canReadUnrecorded: () => true,
        canReachDiscard: () => true,
        sizesPreview: { select: ({ disabled }) => disabled() },
        worktreeSizes: createProjectWorktreeSizer(
          filesystemBudget,
          () => false,
        ),
        readWorktrees: createProjectKeptWorktreeReader({
          filesystemBudget,
          orchestrationService: service,
          eventStore: store!,
          settlements: runtime['worktreeOutputSettlements']!,
          taskCheckoutDirectories: () => [],
          otherProjectDirectories: () => [],
          stationDirectories: [],
          reviewWorkspaceDirectory: join(project.repo, '..', 'reviews'),
        }),
      }),
    );
    const settlement = (sessionId: string, body?: object) =>
      app.request(
        `/api/orchestration/sessions/${sessionId}/worktree-settlement${body ? '' : '?inspect=1'}`,
        body
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : undefined,
      );
    const send = (
      conversationId: string,
      clientTurnId: string,
      startWorkspaceMode?: WorkspaceIsolationMode,
      initialChatMemoryMode?: 'temporary' | 'read-only',
      more: { cwd?: string; [field: string]: unknown } = {},
    ) =>
      app.request(
        initialChatMemoryMode
          ? '/api/orchestration/chat/with-private-memory'
          : '/api/orchestration/chat',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            [CLIENT_ORIGIN_HEADER]: serializeClientReportedOrigin({
              version: 1,
              surface: 'web',
              build: null,
            })!,
          },
          body: JSON.stringify({
            ...(({ cwd: _cwd, ...fields }) => fields)(more),
            message: 'Read the project.',
            conversationId,
            clientTurnId,
            startWorkspaceMode,
            initialChatMemoryMode,
            target: {
              environment: { kind: 'current' },
              agent,
              workspace: {
                kind: 'project',
                projectSlug: 'example',
                cwd: more.cwd,
              },
            },
          }),
        },
      );
    const command = (body: { type: 'stopSession'; threadId: string }) =>
      app.request('/api/orchestration/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    return {
      runtime,
      service,
      adapter,
      store,
      send,
      command,
      settlement,
      app,
      initializeChatMemory,
    };
  }

  async function sendAndFinish(
    station: ReturnType<typeof chatStation>,
    conversationId: string,
    turnId: string,
    turnCount: number,
  ) {
    const response = await station.send(conversationId, turnId);
    expect(response.status, await response.clone().text()).toBe(200);
    const { data } = (await response.json()) as {
      data: { sessionId: string; providerTurnId: string };
    };
    expect(station.adapter.turns).toHaveLength(turnCount);
    expect(station.adapter.turns.at(-1)?.threadId).toBe(data.sessionId);
    await expect
      .poll(
        () =>
          station.store.latestEventByMethod(data.sessionId, 'turn.completed')
            ?.payload,
        { timeout: 10_000 },
      )
      .toMatchObject({ turnId: data.providerTurnId });
    return data.sessionId;
  }

  function lockWorkspaceToCurrentCheckout() {
    const location = '/test/workspace-policy.json';
    const document = decodeManagedPolicy(location, {
      kind: 'value',
      value: {
        schemaVersion: 1,
        organization: 'Acme',
        settings: {
          defaultWorkspaceIsolation: { value: 'shared', locked: true },
        },
      },
    });
    installManagedAppSettings({
      source: { kind: 'test-override', location },
      document,
      digest: managedPolicyDigest(document),
      summary: summarizeManagedPolicy(document),
    });
  }

  test('another Station starts a chat in a Project, and chooses neither its checkout, its folder nor full access', async () => {
    const project = projectFixture();
    const station = chatStation(
      project,
      0,
      { enabled: true },
      'shared',
      'station',
    );
    const refused = async (
      mode: WorkspaceIsolationMode | undefined,
      more: { cwd?: string; [field: string]: unknown },
    ) => {
      const answer = await station.send('c', 'refused', mode, undefined, more);
      expect(station.adapter.starts).toHaveLength(0);
      return [answer.status, await answer.json()];
    };
    expect(await refused('worktree', {})).toEqual([
      400,
      expect.objectContaining({
        error: expect.stringContaining('Workspace choices require a personal'),
      }),
    ]);
    expect(
      await refused(undefined, {
        setApprovalMode: 'never',
        setApprovalModeBasedOn: null,
      }),
    ).toEqual([
      403,
      expect.objectContaining({ code: APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE }),
    ]);
    const outside = join(project.repo, '..', 'outside');
    mkdirSync(outside);
    expect(await refused(undefined, { cwd: outside })).toEqual([
      expect.any(Number),
      expect.objectContaining({ code: 'execution_workspace_outside_project' }),
    ]);

    // Without them the same chat starts.
    const started = await station.send('c', 'started');
    expect(started.status, await started.clone().text()).toBe(200);
    expect(station.adapter.starts).toHaveLength(1);
  });

  test('refuses a forced new worktree under a managed current-checkout lock', async () => {
    const station = chatStation(
      projectFixture(),
      0,
      { enabled: true },
      'shared',
    );
    lockWorkspaceToCurrentCheckout();

    const response = await station.send('managed-chat', 'start', 'worktree');
    expect(response.status, await response.clone().text()).toBe(403);
    expect(await response.json()).toMatchObject({
      success: false,
      code: 'managed_setting_locked',
      key: 'defaultWorkspaceIsolation',
    });
    expect(station.adapter.starts).toHaveLength(0);
  });

  test.each([
    { worktreeBase: 'not-git', locked: false },
    { worktreeBase: 'jj', locked: false },
    { worktreeBase: 'jj', locked: false, standalone: true },
    { worktreeBase: 'commit', locked: false },
    { worktreeBase: 'commit', locked: true },
  ] as const)(
    'reports $worktreeBase availability and lock $locked through chat-defaults (case %#)',
    async (scenario) => {
      const { worktreeBase, locked } = scenario;
      const fixture = projectFixture();
      const workingDirectory =
        worktreeBase === 'not-git' || 'standalone' in scenario
          ? join(fixture.repo, '..', 'folder')
          : fixture.repo;
      if (worktreeBase === 'jj')
        mkdirSync(join(workingDirectory, '.jj'), { recursive: true });
      if (worktreeBase === 'not-git') mkdirSync(workingDirectory);
      const runtime = new StationRuntime({
        projectHomeDir: fixture.home,
        port: 0,
        logLevel: 'error',
      });
      runtimes.push(runtime);
      await runtime.initialize();
      const { credential } =
        await runtime['environmentSecurityService'].initialize();
      const { slug } = await runtime['projectService'].createProject({
        name: 'Shared checkout Project',
        slug: 'shared-checkout',
        workingDirectory,
        defaultWorkspaceIsolation: locked ? 'worktree' : 'shared',
      });
      if (locked) {
        lockWorkspaceToCurrentCheckout();
        const storage = runtime['storageAdapter'];
        // Exercise the route's precedence when storage supplies the saved override.
        vi.spyOn(storage, 'getProject').mockImplementation(
          (slug) => storage.projectRevision(slug).value,
        );
      }

      async function readDefaults() {
        const response = await runtime['codexToolDispatch']!(
          new Request(`http://127.0.0.1/api/projects/${slug}/chat-defaults`, {
            headers: { Authorization: `Bearer ${credential}` },
          }),
        );
        expect(response.status, await response.clone().text()).toBe(200);
        return response.json();
      }

      expect(await readDefaults()).not.toHaveProperty('data.workspaceChoice');
      await runtime['featurePreviews'].setEnabled(
        'start-workspace-choice',
        true,
      );
      expect(await readDefaults()).toHaveProperty('data.workspaceChoice', {
        defaultMode: 'shared',
        locked,
        worktreeBase,
      });
    },
  );

  test('refuses a workspace override while off and starts in the current checkout when enabled', async () => {
    const project = projectFixture();
    const preview = { enabled: false };
    const station = chatStation(project, 0, preview);

    const refused = await station.send('shared-chat', 'start', 'shared');
    expect(refused.status, await refused.clone().text()).toBe(404);
    expect(station.adapter.starts).toHaveLength(0);

    preview.enabled = true;
    const started = await station.send('shared-chat', 'start', 'shared');
    expect(started.status, await started.clone().text()).toBe(200);
    expect(station.adapter.starts).toHaveLength(1);
    expect(station.adapter.starts[0]?.cwd).toBe(project.repo);
  });

  test('a Temporary Project chat honors the workspace preview and starts in its chosen worktree', async () => {
    const project = projectFixture();
    const preview = { enabled: false };
    const station = chatStation(project, 0, preview, 'shared');
    const start = () =>
      station.send('temporary-chat', 'start', 'worktree', 'temporary');
    const refused = await start();
    expect(refused.status, await refused.clone().text()).toBe(404);
    expect(station.initializeChatMemory).not.toHaveBeenCalled();
    expect(station.adapter.starts).toHaveLength(0);

    preview.enabled = true;
    const started = await start();
    expect(started.status, await started.clone().text()).toBe(200);
    expect(station.initializeChatMemory).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      owner,
      'temporary-chat',
      'temporary',
    );
    expect(station.adapter.starts).toHaveLength(1);
    const cwd = station.adapter.starts[0]?.cwd;
    if (!cwd) throw new Error('Missing worktree folder');
    expect(cwd).not.toBe(project.repo);
    expect(git(cwd, 'rev-parse', 'HEAD')).toBe(
      git(project.repo, 'rev-parse', 'HEAD'),
    );
  });

  test('provisions an explicit worktree on a shared-default Project', async () => {
    const project = projectFixture();
    const station = chatStation(project, 0, { enabled: true }, 'shared');
    const started = await station.send('worktree-chat', 'start', 'worktree');
    expect(started.status, await started.clone().text()).toBe(200);
    expect(station.adapter.starts).toHaveLength(1);
    const cwd = station.adapter.starts[0]?.cwd;
    if (!cwd) throw new Error('Missing worktree folder');
    expect(cwd).not.toBe(project.repo);
    expect(git(cwd, 'rev-parse', 'HEAD')).toBe(
      git(project.repo, 'rev-parse', 'HEAD'),
    );
  });

  test('two new chats get separate worktrees and the first reuses its worktree after a reply and a restart', async () => {
    const project = projectFixture();
    const station = chatStation(project);
    const first = await sendAndFinish(station, 'first-chat', 'first', 1);
    const second = await sendAndFinish(station, 'second-chat', 'second', 2);
    expect(first).not.toBe(second);
    expect(station.adapter.starts).toHaveLength(2);
    const [firstStart, secondStart] = station.adapter.starts;
    const firstCwd = firstStart?.cwd;
    const secondCwd = secondStart?.cwd;
    if (!firstCwd || !secondCwd) throw new Error('Missing engine folder');
    expect(firstCwd).not.toBe(secondCwd);
    const firstBranch = git(firstCwd, 'symbolic-ref', '--short', 'HEAD');
    const secondBranch = git(secondCwd, 'symbolic-ref', '--short', 'HEAD');
    expect(firstBranch).not.toBe(secondBranch);
    const registered = git(project.repo, 'worktree', 'list', '--porcelain');
    for (const [cwd, branch, threadId] of [
      [firstCwd, firstBranch, first],
      [secondCwd, secondBranch, second],
    ] as const) {
      expect(realpathSync(cwd)).not.toBe(project.repo);
      const checkout = registered
        .split(/\r?\n\r?\n/)
        .map((entry) => entry.split(/\r?\n/))
        .find(([path]) => path === 'worktree ' + cwd.replaceAll('\\', '/'));
      expect(checkout).toContain('branch refs/heads/' + branch);
      expect(
        station.store.latestEventByMethod(threadId, 'session.started')?.payload,
      ).toMatchObject({ metadata: { worktree: { path: cwd, branch } } });
    }

    const same = await sendAndFinish(station, 'first-chat', 'reply', 3);
    expect(same).toBe(first);
    expect(station.adapter.starts).toHaveLength(2);

    await station.runtime.shutdown();
    const restarted = chatStation(project, 3);
    await sendAndFinish(restarted, 'first-chat', 'after-restart', 1);
    expect(restarted.adapter.starts).toHaveLength(1);
    expect(restarted.adapter.starts[0]?.cwd).toBe(firstCwd);
    expect(git(project.repo, 'worktree', 'list', '--porcelain')).toBe(
      registered,
    );
  });

  test('a chat whose Session is stopped keeps its worktree, its branch and work that was not committed', async () => {
    const project = projectFixture();
    const station = chatStation(project);
    const sessionId = await sendAndFinish(station, 'exit-chat', 'first', 1);
    const cwd = station.adapter.starts[0]?.cwd;
    if (!cwd) throw new Error('Missing engine folder');
    const branch = git(cwd, 'symbolic-ref', '--short', 'HEAD');
    writeFileSync(join(cwd, 'notes.txt'), 'not committed\n');
    writeFileSync(join(cwd, 'kept.txt'), 'committed on the chat branch\n');
    git(cwd, 'add', 'kept.txt');
    git(cwd, 'commit', '--quiet', '--no-gpg-sign', '-m', 'work in the chat');
    const head = git(cwd, 'rev-parse', 'HEAD');

    // The Stop a person presses: the service stops the engine, the engine
    // reports its exit, and the runtime's own exit handler decides what
    // happens to the worktree.
    const settlementService = station.runtime['worktreeOutputSettlements'];
    if (!settlementService) throw new Error('Missing settlement service');
    const finalized = vi.spyOn(settlementService, 'finalizeSessionExit');
    const stopped = await station.command({
      type: 'stopSession',
      threadId: sessionId,
    });
    expect(stopped.status, await stopped.clone().text()).toBe(200);
    await vi.waitFor(() => expect(finalized).toHaveBeenCalledTimes(1), {
      timeout: 10_000,
    });
    expect(finalized.mock.calls[0]?.[0]).toMatchObject({
      sessionId,
      terminalState: 'cancelled',
      metadata: { path: cwd, branch, cleanupPolicy: 'preserve' },
    });
    await finalized.mock.results[0]?.value;

    expect(
      station.store.worktreeOutputSettlementStore().read(sessionId),
    ).toBeUndefined();
    expect(existsSync(cwd)).toBe(true);
    expect(readFileSync(join(cwd, 'notes.txt'), 'utf8')).toBe(
      'not committed\n',
    );
    expect(git(project.repo, 'rev-parse', 'refs/heads/' + branch)).toBe(head);

    // The chat goes on where it was: a new engine start, in that folder.
    await sendAndFinish(station, 'exit-chat', 'after-exit', 2);
    expect(station.adapter.starts).toHaveLength(2);
    expect(station.adapter.starts[1]?.cwd).toBe(cwd);
    expect(existsSync(join(cwd, 'notes.txt'))).toBe(true);
  });

  test('lists kept chat worktrees across Stop and discard and shows only linked, unrecorded checkouts', async () => {
    const project = projectFixture();
    const station = chatStation(project);
    const first = await sendAndFinish(station, 'first-chat', 'first', 1);
    await sendAndFinish(station, 'second-chat', 'second', 2);
    const [firstStart, secondStart] = station.adapter.starts;
    const firstPath = firstStart!.cwd!;
    const secondPath = secondStart!.cwd!;
    const firstBranch = git(firstPath, 'branch', '--show-current');
    const secondBranch = git(secondPath, 'branch', '--show-current');
    const manualPath = join(project.repo, '..', 'manual worktree');
    git(project.repo, 'worktree', 'add', '-b', 'manual', manualPath);
    const list = async () => {
      const response = await station.app.request(
        '/api/projects/example/worktrees',
      );
      expect(response.status, await response.clone().text()).toBe(200);
      const body = (await response.json()) as { data: ProjectWorktreesRead };
      return body.data;
    };
    station.store
      .worktreeOutputSettlementStore()
      .recordCleanupPreservation('first-chat', { reason: 'submodules' });
    const firstRow = expect.objectContaining({
      conversationId: 'first-chat',
      cleanupPreservedReason: 'submodules',
      path: firstPath,
      branch: firstBranch,
      title: expect.any(String),
      lastActivityAt: expect.any(String),
      turnRunning: false,
      folderState: 'present',
      discardPending: false,
    });
    const secondRow = expect.objectContaining({
      conversationId: 'second-chat',
      path: secondPath,
      branch: secondBranch,
      folderState: 'present',
    });
    expect(await list()).toEqual({
      kept: [secondRow, firstRow],
      unrecorded: [
        expect.objectContaining({ path: manualPath, branch: 'manual' }),
      ],
      repositories: [{ path: project.repo, truncated: false, unread: false }],
      inventoryLimited: false,
    });

    const stopped = await station.command({
      type: 'stopSession',
      threadId: first,
    });
    expect(stopped.status, await stopped.clone().text()).toBe(200);
    expect((await list()).kept).toEqual(
      expect.arrayContaining([firstRow, secondRow]),
    );

    const request = {
      requestKey: 'project-list-discard',
      outcome: 'discarded',
      expectedHead: git(firstPath, 'rev-parse', 'HEAD'),
    };
    git(project.repo, 'worktree', 'lock', firstPath);
    const unfinished = await station.settlement(first, request);
    expect(unfinished.status, await unfinished.clone().text()).toBe(409);
    expect(await unfinished.json()).toMatchObject({
      code: 'removal-failed',
      error: expect.stringContaining('locked in Git'),
    });
    expect((await list()).kept).toContainEqual(
      expect.objectContaining({
        conversationId: 'first-chat',
        discardPending: true,
      }),
    );

    git(project.repo, 'worktree', 'unlock', firstPath);
    const discarded = await station.settlement(first, request);
    expect(discarded.status, await discarded.clone().text()).toBe(201);
    expect((await list()).kept).toEqual([secondRow]);

    rmSync(secondPath, { recursive: true });
    expect((await list()).kept).toEqual([
      expect.objectContaining({
        conversationId: 'second-chat',
        folderState: 'missing',
      }),
    ]);
  });

  // #5990: the worktree belongs to the chat's first Session. A person names
  // it through the Session the chat is on now, sees what a discard would
  // lose, and discards it.
  test("a person discards a chat's kept worktree through a later Session, seeing what is lost first", async () => {
    const project = projectFixture();
    const station = chatStation(project);
    const first = await sendAndFinish(station, 'discard-chat', 'first', 1);
    const cwd = station.adapter.starts[0]?.cwd;
    if (!cwd) throw new Error('Missing engine folder');
    const branch = git(cwd, 'symbolic-ref', '--short', 'HEAD');
    const base = git(cwd, 'rev-parse', 'HEAD');
    writeFileSync(join(cwd, 'notes.txt'), 'not committed\n');
    writeFileSync(join(cwd, 'kept.txt'), 'committed on the chat branch\n');
    writeFileSync(join(cwd, '.gitignore'), 'local.env\n');
    git(cwd, 'add', 'kept.txt', '.gitignore');
    git(cwd, 'commit', '--quiet', '--no-gpg-sign', '-m', 'work in the chat');
    const head = git(cwd, 'rev-parse', 'HEAD');
    // Ignored, so Git never calls it a change, and removed with the folder.
    writeFileSync(join(cwd, 'local.env'), 'KEY=value\n');

    const stop = async (threadId: string) => {
      const stopped = await station.command({ type: 'stopSession', threadId });
      expect(stopped.status, await stopped.clone().text()).toBe(200);
      await vi.waitFor(
        () =>
          expect(
            station.store.latestEventByMethod(threadId, 'session.exited'),
          ).toBeTruthy(),
        { timeout: 10_000 },
      );
      await Promise.all(station.runtime['sessionExitFinalizations']);
    };
    await stop(first);
    // The chat goes on in a later Session, in the same folder.
    const later = await sendAndFinish(station, 'discard-chat', 'second', 2);
    expect(later).not.toBe(first);
    expect(station.adapter.starts[1]?.cwd).toBe(cwd);

    // That Session's exit is not a decision about the worktree, and not a
    // fault: nothing is finalized and nothing is logged.
    const settlementService = station.runtime['worktreeOutputSettlements'];
    if (!settlementService) throw new Error('Missing settlement service');
    const finalized = vi.spyOn(settlementService, 'finalizeSessionExit');
    const warned = vi.spyOn(station.runtime['logger'], 'warn');
    // The exit handler's own read of the Session: proof it ran for this exit
    // before anything is said about what it did not do.
    const exitRead = vi.spyOn(station.store, 'listEventPayloads');
    await stop(later);
    await vi.waitFor(() =>
      expect(exitRead).toHaveBeenCalledWith(
        later,
        expect.arrayContaining(['session.stop-settled']),
        false,
        true,
      ),
    );
    await Promise.all(station.runtime['sessionExitFinalizations']);
    expect(finalized).not.toHaveBeenCalled();
    expect(warned).not.toHaveBeenCalledWith(
      'Failed to finalize worktree on session exit',
      expect.anything(),
    );
    expect(existsSync(cwd)).toBe(true);

    const read = await station.settlement(later);
    expect(read.status, await read.clone().text()).toBe(200);
    expect(await read.json()).toHaveProperty('data', {
      settlement: null,
      worktree: expect.objectContaining({ path: cwd, branch }),
      inspection: {
        state: 'present',
        head,
        uncommittedChanges: true,
        ignoredFiles: 1,
        containsSubmodules: false,
        commitsNotOnBase: true,
        baseBranch: 'main',
        turnRunning: false,
        branchCheckedOutElsewhere: false,
        unsaved: {
          commits: 1,
          files: 2,
          ignored: 1,
          names: ['local.env', 'notes.txt'],
        },
      },
    });

    // Not without accepting the loss of what is not committed.
    const refused = await station.settlement(later, {
      requestKey: 'discard-1',
      outcome: 'discarded',
      expectedHead: head,
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'uncommitted-changes' });
    // Not on a head the person was not shown.
    const moved = await station.settlement(later, {
      requestKey: 'discard-2',
      outcome: 'discarded',
      acceptUncommittedLoss: true,
      expectedHead: base,
    });
    expect(moved.status).toBe(409);
    expect(await moved.json()).toMatchObject({ code: 'branch-moved' });
    expect(readFileSync(join(cwd, 'notes.txt'), 'utf8')).toBe(
      'not committed\n',
    );
    expect(git(project.repo, 'rev-parse', 'refs/heads/' + branch)).toBe(head);

    const discarded = await station.settlement(later, {
      requestKey: 'discard-3',
      outcome: 'discarded',
      acceptUncommittedLoss: true,
      expectedHead: head,
    });
    expect(discarded.status, await discarded.clone().text()).toBe(201);
    expect(existsSync(cwd)).toBe(false);
    expect(git(project.repo, 'branch', '--list', branch)).toBe('');
    // Recorded under the Session that owns the worktree.
    expect(
      station.store.worktreeOutputSettlementStore().read(first)?.record,
    ).toMatchObject({
      state: 'settled',
      outcome: 'discarded',
      headCommit: head,
    });
    const after = await station.settlement(later);
    expect(await after.json()).toMatchObject({
      data: { settlement: { outcome: 'discarded' }, worktree: { branch } },
    });

    // The chat cannot go on in a folder that is gone, and says so.
    const next = await station.send('discard-chat', 'after-discard');
    expect(next.status).not.toBe(200);
    expect(await next.text()).toContain('continuation_workspace_worktree_gone');
  });
});
