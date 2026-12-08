/**
 * #5957: an ordinary chat in a Project whose mode is worktree, through the
 * real chat route, the real foreground execution, the real provisioning
 * service and a real repository. Two chats get two worktrees; a reply and a
 * restart stay in the first chat's worktree, and a stopped chat keeps it.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  CLIENT_ORIGIN_HEADER,
  serializeClientReportedOrigin,
} from '@kontourai/station-contracts/client-origin';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  continuityRegistry,
  TerminalHandoffAdapter,
} from '../../../__test-utils__/scripted-continuity-adapter.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createOrchestrationRoutes } from '../../../routes/orchestration/orchestration.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { runAsStationServer } from '../../../security/station-server-scope.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import { executeExecutionTargetMessage } from '../../../tools/station-control-delegation.js';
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
  const owner = 'chat-owner';
  const agent = agentId('example-agent');
  const provider = 'scripted';
  const runtimes: StationRuntime[] = [];

  afterEach(async () => {
    try {
      for (const runtime of runtimes.splice(0).reverse())
        await runtime.shutdown();
    } finally {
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
          defaultWorkspaceIsolation: 'worktree',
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
              defaultWorkspaceIsolation: 'worktree',
            },
          });
        default:
          throw new Error('Unexpected Station read: ' + String(input));
      }
    });
    const app = new Hono();
    app.use('*', async (context, next) => {
      setRuntimeAuthenticatedRequestPrincipal(context.req.raw, {
        kind: 'credential',
        credential: 'operator',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    app.route(
      '/api/orchestration',
      createOrchestrationRoutes(service, {
        eventBus: bus,
        logger,
        getUserId: () => owner,
        isRequestPrincipalCurrent: () => true,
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
    const send = (conversationId: string, clientTurnId: string) =>
      app.request('/api/orchestration/chat', {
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
          message: 'Read the project.',
          conversationId,
          clientTurnId,
          target: {
            environment: { kind: 'current' },
            agent,
            workspace: { kind: 'project', projectSlug: 'example' },
          },
        }),
      });
    const command = (body: { type: 'stopSession'; threadId: string }) =>
      app.request('/api/orchestration/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    return { runtime, service, adapter, store, send, command };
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
});
