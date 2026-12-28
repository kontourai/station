/**
 * #4003, end to end: an engine's `task_summary_update` and `task_record`
 * calls reach its Task's memory, a person's Task workspace routes read and
 * edit it under the same rules, `get_task_brief` composes the brief from it
 * and the Sessions' recorded facts, and an open question reaches the Tasks
 * list that Home and the inbox derive "Needs you" from.
 *
 * Real between the engine and the log: the engine's own station-control MCP
 * connection (`/mcp/station-control` with the URL token a Codex session is
 * given), the tools, the production runtime composition
 * (`configureRuntimeRoutes`: credential pipeline, authority guard, caller and
 * scope derivation, the task-memory, task-brief and tasks routes), the real
 * `OrchestrationService` over a real SQLite event store (its Task memory),
 * the real `TaskGraphService` and Task dispatcher, the real room runtime, and
 * the person's own room memory and document routes.
 *
 * One stand-in: the dispatch uses the seeded `task-dispatch` provider, which
 * starts no engine, so the room execution binding a provider start writes
 * (`OrchestrationService` start admission -> `bindProjectTaskRoomExecution`)
 * is written here with that same store method.
 */

import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { restartContinuationEntry } from '../../../services/orchestration/restart-continuation.js';
import { UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION } from '../../../services/orchestration/session-owner-attribution.js';
import { taskQuestionWakeKey } from '../../../services/orchestration/task-question-wake.js';
import { AttentionProjectionService } from '../../../services/projects/attention-projection.js';
import { composeTaskDispatcher } from '../../../services/projects/task-dispatch-composition.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
} from '../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

const support = vi.hoisted(() => ({
  notificationService: undefined as unknown,
  /** What the production composition hands the support services. */
  options: undefined as
    | {
        threadInbox?: () =>
          | {
              submit(input: unknown): { outcome: string };
              list(conversationId: string): {
                clientTurnId: string;
                state: string;
                reasonCode?: string;
              }[];
            }
          | undefined;
      }
    | undefined,
  /** The bell's own projection, over this test's stores. */
  attentionProjection: undefined as unknown,
  /** The follow-up wake the support services would compose (#4508). */
  taskFollowUpWake: undefined as unknown,
}));

vi.mock('../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: (
      _context: unknown,
      _flowRunService: unknown,
      options: typeof support.options,
    ) => {
      support.options = options;
      return {
        schedulerService: stub,
        notificationService: support.notificationService,
        attentionProjection: support.attentionProjection ?? stub,
        webPushService: stub,
        webPushEnabled: false,
        taskFollowUpWake: support.taskFollowUpWake,
      };
    },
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

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-task-memory-engine';
const PROJECT = 'project-alpha';
const AT = '2026-10-04T00:00:00.000Z';
const makeTempDir = trackTempDirs();

describe('an engine keeps Task memory through its own MCP connection', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    __resetStationControlMcpTokensForTests();
    const failures: unknown[] = [];
    for (const close of closers.splice(0)) {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length)
      throw new AggregateError(failures, 'Task memory teardown failed');
  });

  async function setup() {
    const homeDir = makeTempDir('station-task-memory-engine-');
    const eventBus = new EventBus();
    const notifications = new NotificationService(eventBus, homeDir, 999_999);
    closers.push(() => notifications.shutdown());
    support.notificationService = notifications;
    __resetStationServerSelfAttestationForTests();

    const store = new EventStore(join(homeDir, 'orchestration.sqlite'));
    closers.push(async () => {
      await store.close();
    });
    const orchestration = new OrchestrationService({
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
    support.attentionProjection = new AttentionProjectionService(
      notifications,
      orchestration,
      {} as never,
    );
    const projectService = {
      listProjects: () => [{ id: PROJECT, slug: PROJECT }],
      getProject: (slug: string) => {
        if (slug !== PROJECT) throw new Error('missing project');
        return {
          id: PROJECT,
          slug: PROJECT,
          name: 'Project alpha',
          createdAt: AT,
          updatedAt: AT,
        };
      },
    };
    const taskGraph = new TaskGraphService(homeDir, {
      projectService: projectService as never,
    });

    // The room's revision evidence is signed by the real security service;
    // without it every edit after the first waits on an undrained publication.
    const security = new EnvironmentSecurityService({
      homeDir: join(homeDir, 'security-home'),
    });
    await security.initialize();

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
    const enabledPreviews = new Set(['pull-request-agent-feedback']);
    const bindPreview = (definition: { id: string }) => ({
      select: <T>(branches: { enabled: () => T; disabled: () => T }) =>
        enabledPreviews.has(definition.id)
          ? branches.enabled()
          : branches.disabled(),
    });
    const context = deepStub({
      eventBus,
      featurePreviews: {
        // configureRuntimeRoutes subscribes to preview changes at setup.
        subscribe: () => () => {},
        generation: () => 0,
        bind: bindPreview,
        taskInboxActions: bindPreview({ id: 'task-inbox-actions' }),
      },
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port,
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: () => ({}),
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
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
      storageAdapter: deepStub({
        getProject: (slug: string) => {
          if (slug !== PROJECT) throw new Error('no project');
          return { id: PROJECT };
        },
      }),
      projectMembership: undefined,
      taskGraphService: taskGraph,
      projectService,
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        authorizeCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        verifyOperatorCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        resolveGrantedScope: (credential: string) =>
          credential === OPERATOR_CREDENTIAL
            ? 'orchestration:read orchestration:operate'
            : undefined,
        identifyDevice: () => undefined,
        signRevisionEvidenceAuthorityBinding: (
          ...args: Parameters<
            EnvironmentSecurityService['signRevisionEvidenceAuthorityBinding']
          >
        ) => security.signRevisionEvidenceAuthorityBinding(...args),
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    const configured = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    closers.unshift(() => configured.projectRoomRuntime.close());
    closers.unshift(async () => {
      // The room workers share the orchestration SQLite file.
      const closed = await configured.projectTaskRoomRuntime?.close();
      expect(closed?.kind).toBe('closed');
    });
    await configured.kitLifecycleReady;
    const base = `http://127.0.0.1:${port}`;

    const asOperator = async (
      method: string,
      path: string,
      body?: unknown,
    ): Promise<{ status: number; json: any }> => {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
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

    /** The session's own station-control MCP connection (URL token). */
    const connect = async (sessionId: string) => {
      const token = mintStationControlMcpToken(sessionId, 'url-token').token;
      let id = 0;
      const mcp = async (method: string, params: object) => {
        id += 1;
        const response = await fetch(
          `${base}/mcp/station-control?token=${token}`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
          },
        );
        const text = await response.text();
        const data = text
          .split('\n')
          .find((line) => line.startsWith('data: '))
          ?.slice('data: '.length);
        return JSON.parse(data ?? text);
      };
      await mcp('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'codex', version: '0' },
      });
      return async (
        name: string,
        args: Record<string, unknown> = {},
      ): Promise<{ isError: boolean; body: any }> => {
        const reply = await mcp('tools/call', { name, arguments: args });
        const text = reply.result?.content?.[0]?.text;
        let body: unknown = reply;
        try {
          body = text ? JSON.parse(text) : reply;
        } catch {
          body = text;
        }
        return {
          isError: reply.result?.isError === true || reply.error !== undefined,
          body,
        };
      };
    };

    /** A Task dispatched to an agent: the lead Session, bound to the room. */
    const dispatchedTask = async (options: { unattributed?: boolean } = {}) => {
      const task = await taskGraph.createTask({
        projectId: PROJECT,
        title: 'Ship the fix',
      });
      const dispatcher = composeTaskDispatcher(taskGraph, {
        orchestrationService: orchestration,
      });
      const dispatched = await dispatcher.dispatch(task.id, {
        agentId: 'agent-lead',
        provider: 'task-dispatch',
        sourceSurface: 'task-memory-engine-test',
        fullAccessGrant: null,
        ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
        // As an automation rule starts its Task: it acts for no person.
        ...(options.unattributed
          ? { ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION }
          : {}),
      } as never);
      if (dispatched.kind !== 'dispatched')
        throw new Error(`dispatch was ${dispatched.kind}`);
      const sessionId = dispatched.result.session.threadId;
      expect(
        await store.bindProjectTaskRoomExecution({
          projectId: PROJECT,
          taskId: task.id,
          sessionId,
        }),
      ).toEqual({ kind: 'bound' });
      return { taskId: task.id, sessionId };
    };

    const documentText = async (taskId: string) => {
      const read = await asOperator(
        'GET',
        `/api/tasks/${taskId}/room/document`,
      );
      expect(read.status, JSON.stringify(read.json)).toBe(200);
      return read.json.data.text as string;
    };

    /** Task memory as the person's Task workspace reads it. */
    const memory = async (taskId: string) => {
      const read = await asOperator('GET', `/api/tasks/${taskId}/room/memory`);
      expect(read.status, JSON.stringify(read.json)).toBe(200);
      expect(read.json.data).toMatchObject({
        version: 'station.task-memory/v1',
        taskId,
      });
      return read.json.data as {
        summary?: Record<string, any>;
        records: Array<Record<string, any>>;
      };
    };

    /** Task memory as the store itself holds it. */
    const stored = (taskId: string) => {
      const task = taskGraph.readTask(taskId)!;
      const incarnation = { taskId, taskCreatedAt: task.createdAt };
      return {
        summary: store.taskMemoryStore().readSummary(incarnation),
        records: store.taskMemoryStore().listRecords(incarnation),
      };
    };

    let tick = 0;
    /** One recorded turn, as an engine's events record it. */
    const recordTurn = (threadId: string, prompt: string) => {
      tick += 1;
      const turnId = `${threadId}-turn-${tick}`;
      const at = new Date(Date.UTC(2026, 9, 21, 0, 0, tick)).toISOString();
      const base = { threadId, turnId, provider: 'codex' } as const;
      store.appendEvent({
        ...base,
        eventId: `${turnId}:start`,
        method: 'turn.started',
        createdAt: at,
        prompt,
      } as never);
      store.appendEvent({
        ...base,
        eventId: `${turnId}:done`,
        method: 'turn.completed',
        createdAt: at,
        finishReason: 'stop',
        outputText: 'done',
      } as never);
    };

    /** A second Session bound to the Task's room that is not its lead. */
    const strangerOf = async (taskId: string) => {
      const stranger = 'codex-stranger-session';
      orchestration.seedSessionRecord({
        threadId: stranger,
        provider: 'task-dispatch',
        status: 'ready',
        ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
      } as never);
      expect(
        await store.bindProjectTaskRoomExecution({
          projectId: PROJECT,
          taskId,
          sessionId: stranger,
        }),
      ).toEqual({ kind: 'bound' });
      return stranger;
    };

    return {
      base,
      homeDir,
      store,
      orchestration,
      taskGraph,
      asOperator,
      enabledPreviews,
      connect,
      dispatchedTask,
      documentText,
      memory,
      stored,
      recordTurn,
      strangerOf,
    };
  }

  test('the summary: write, stale-base refusal with the current text, over-cap refusal, and a person edit', async () => {
    const e = await setup();
    const { taskId, sessionId } = await e.dispatchedTask();
    const statusBefore = e.taskGraph.readTask(taskId)?.status;
    const call = await e.connect(sessionId);

    const first = await call('task_summary_update', {
      text: 'Now: parser fixed.\nNext: tests.',
      baseRevision: 0,
    });
    expect(first.isError, JSON.stringify(first.body)).toBe(false);
    expect(first.body).toMatchObject({
      status: 'updated',
      taskId,
      summary: {
        revision: 1,
        text: 'Now: parser fixed.\nNext: tests.',
        author: { kind: 'session', sessionId },
      },
    });

    // A person edits from the Task workspace on revision 1.
    const person = await e.asOperator(
      'PUT',
      `/api/tasks/${taskId}/room/memory/summary`,
      { text: 'Person: ship Friday.', baseRevision: 1 },
    );
    expect(person.status, JSON.stringify(person.json)).toBe(200);
    expect(person.json.data).toMatchObject({
      revision: 2,
      author: { kind: 'person', principalId: LOCAL_OPERATOR_PRINCIPAL_ID },
    });

    // The agent still holds revision 1: refused, handed the current text.
    const stale = await call('task_summary_update', {
      text: 'Agent: my older view.',
      baseRevision: 1,
    });
    expect(stale.isError).toBe(true);
    expect(stale.body).toMatchObject({
      success: false,
      code: 'task_summary_stale_base',
      current: { revision: 2, text: 'Person: ship Friday.' },
    });
    expect(stale.body.error).toContain('baseRevision 2');

    const tooLong = await call('task_summary_update', {
      text: 'x'.repeat(4001),
      baseRevision: 2,
    });
    expect(tooLong).toMatchObject({
      isError: true,
      body: { success: false, code: 'task_summary_too_long' },
    });
    expect(tooLong.body.error).toContain('prune it');

    // A person's over-cap write is the same refusal.
    const personTooLong = await e.asOperator(
      'PUT',
      `/api/tasks/${taskId}/room/memory/summary`,
      { text: 'p'.repeat(4001), baseRevision: 2 },
    );
    expect(personTooLong.status).toBe(400);
    expect(personTooLong.json.code).toBe('task_summary_too_long');

    // Read back through the person's route and the store: revision 2 stands.
    expect((await e.memory(taskId)).summary).toMatchObject({
      revision: 2,
      text: 'Person: ship Friday.',
    });
    expect(e.stored(taskId).summary?.revision).toBe(2);
    const history = await e.asOperator(
      'GET',
      `/api/tasks/${taskId}/room/memory/summary/revisions?limit=5`,
    );
    expect(
      history.json.data.revisions.map((revision: any) => revision.revision),
    ).toEqual([2, 1]);
    // Memory never writes the document or the Task status.
    expect(await e.documentText(taskId)).toBe('');
    expect(e.taskGraph.readTask(taskId)?.status).toBe(statusBefore);
  });

  test('records: set, supersede, answer, retire, cap refusal and invalid-key refusal', async () => {
    const e = await setup();
    const { taskId, sessionId } = await e.dispatchedTask();
    const statusBefore = e.taskGraph.readTask(taskId)?.status;
    const call = await e.connect(sessionId);
    const record = (args: Record<string, unknown>) => call('task_record', args);

    expect(
      (await record({ kind: 'decision', key: 'storage', text: 'Use JSON.' }))
        .body,
    ).toMatchObject({
      status: 'recorded',
      record: { key: 'storage', version: 1, importance: 'standing' },
    });
    expect(
      (await record({ kind: 'decision', key: 'storage', text: 'Use SQLite.' }))
        .body,
    ).toMatchObject({ record: { version: 2, text: 'Use SQLite.' } });
    await record({ kind: 'question', key: 'scope', text: 'CLI too?' });
    expect(
      (
        await record({
          kind: 'question',
          key: 'scope',
          action: 'answer',
          text: 'No.',
        })
      ).body,
    ).toMatchObject({ record: { state: 'answered', answer: 'No.' } });
    await record({ kind: 'dead_end', key: 'regex', text: 'Cannot nest.' });
    expect(
      (
        await record({
          kind: 'dead_end',
          key: 'regex',
          action: 'retire',
          reason: 'Nesting dropped.',
        })
      ).body,
    ).toMatchObject({
      record: { state: 'retired', reason: 'Nesting dropped.' },
    });

    const invalid = await record({
      kind: 'decision',
      key: 'Not A Slug',
      text: 'x',
    });
    expect(invalid).toMatchObject({
      isError: true,
      body: { success: false, code: 'task_record_key_invalid' },
    });

    // Fill the decision cap: 1 live already, 38 through the store, 1 by the
    // engine, and the next new key is refused.
    const task = e.taskGraph.readTask(taskId)!;
    for (let i = 0; i < 38; i += 1)
      e.store.taskMemoryStore().writeRecord({
        projectId: PROJECT,
        taskId,
        taskCreatedAt: task.createdAt,
        author: { kind: 'person', principalId: LOCAL_OPERATOR_PRINCIPAL_ID },
        write: { kind: 'decision', key: `filler-${i}`, text: 'Filler.' },
      });
    expect(
      (await record({ kind: 'decision', key: 'last', text: 'The 40th.' })).body,
    ).toMatchObject({ status: 'recorded' });
    const full = await record({ kind: 'decision', key: 'one-more', text: 'x' });
    expect(full).toMatchObject({
      isError: true,
      body: { success: false, code: 'task_record_cap_reached' },
    });
    expect(full.body.error).toContain('supersede or retire one');
    // Superseding at the cap still works.
    expect(
      (await record({ kind: 'decision', key: 'last', text: 'Revised.' })).body,
    ).toMatchObject({ record: { version: 2 } });

    // Read back through the person's route and the store.
    const read = await e.memory(taskId);
    const byKey = new Map(read.records.map((r) => [`${r.kind}:${r.key}`, r]));
    expect(byKey.get('decision:storage')).toMatchObject({
      version: 2,
      state: 'active',
    });
    expect(byKey.get('question:scope')).toMatchObject({ state: 'answered' });
    expect(byKey.get('dead_end:regex')).toMatchObject({ state: 'retired' });
    expect(byKey.has('decision:one-more')).toBe(false);
    expect(byKey.has('decision:not-a-slug')).toBe(false);
    expect(e.stored(taskId).records).toEqual(read.records);
    expect(e.taskGraph.readTask(taskId)?.status).toBe(statusBefore);
  });

  test('a session without a Task binding, or bound but not the lead, is refused as a tool error and writes nothing', async () => {
    const e = await setup();
    const { taskId } = await e.dispatchedTask();
    // A session Station knows, owned by the operator, that no Task started.
    const loose = 'codex-loose-session';
    e.orchestration.seedSessionRecord({
      threadId: loose,
      provider: 'task-dispatch',
      status: 'ready',
      ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
    } as never);
    expect(e.store.readProjectTaskRoomExecutionBinding(loose)).toBeUndefined();
    const stranger = await e.strangerOf(taskId);
    for (const sessionId of [loose, stranger]) {
      const call = await e.connect(sessionId);
      for (const [name, args] of [
        ['task_summary_update', { text: 'Mine.', baseRevision: 0 }],
        ['task_record', { kind: 'decision', key: 'mine', text: 'Mine.' }],
      ] as const)
        expect(await call(name, args)).toEqual({
          isError: true,
          body: {
            success: false,
            code: 'no_task_binding',
            error:
              'This session is not working on a Task, so there is no Task memory to write.',
          },
        });
    }
    expect(e.stored(taskId)).toEqual({ summary: undefined, records: [] });
  });

  test('get_task_brief composes Task, summary, tiers, Session digests and omissions; include lists the rest', async () => {
    const e = await setup();
    const { taskId, sessionId } = await e.dispatchedTask();
    const call = await e.connect(sessionId);
    await call('task_summary_update', { text: 'First.', baseRevision: 0 });
    await call('task_summary_update', {
      text: 'Now: tests pass.',
      baseRevision: 1,
    });
    await call('task_record', {
      kind: 'decision',
      key: 'storage',
      text: 'Use SQLite.',
    });
    await call('task_record', {
      kind: 'decision',
      key: 'narrow',
      text: 'Only for the CLI.',
      importance: 'on_topic',
    });
    await call('task_record', {
      kind: 'question',
      key: 'scope',
      text: 'CLI too?',
    });
    await call('task_record', {
      kind: 'dead_end',
      key: 'regex',
      text: 'Cannot nest.',
    });
    e.recordTurn(sessionId, 'Fix the parser\nwith detail');

    const brief = await call('get_task_brief');
    expect(brief.isError, JSON.stringify(brief.body)).toBe(false);
    const text = brief.body as string;
    // Agent-written text is quoted under who wrote it (#4003 review F2, F3).
    expect(text).toMatch(
      /## Task summary \(revision 2, by session [^)]+\)\nQuoted, written by agents and people on this Task:\n> Now: tests pass\.\n/,
    );
    expect(text).toMatch(
      /## Standing decisions \(newest first\)\n- `storage` \(by [^)]+\):\n> Use SQLite\.\n/,
    );
    expect(text).toContain(
      `## Open questions for a person (newest first)\n- \`scope\` (asked by session ${sessionId}):\n> CLI too?\n`,
    );
    expect(text).toMatch(
      /## Recent dead ends \(newest first\)\n- `regex` \(by [^)]+\):\n> Cannot nest\.\n/,
    );
    expect(text).not.toContain('Only for the CLI.');
    expect(text).toContain('- On-topic records, counted only: 1 decision;');
    expect(text).toContain(
      '- 1 earlier summary revision; call `get_task_brief` with `include: "summary_history"`.',
    );
    // The Session line is the digest of its recorded turn.
    expect(text).toContain(`- ${sessionId} (task-dispatch, this session): `);
    expect(text).toContain(
      '1 turn; last turn completed\n> last request: Fix the parser',
    );

    const records = await call('get_task_brief', { include: 'all_records' });
    expect(records.isError).toBe(false);
    expect(records.body as string).toContain(
      '- `narrow` (on_topic, version 1, active',
    );
    const history = await call('get_task_brief', {
      include: 'summary_history',
    });
    expect(history.body as string).toContain('The newest 2 of 2 revisions');
    expect(history.body as string).toContain('First.');
    expect(taskId).toBeTruthy();
  });

  test("an open question puts the Task's openQuestionCount on the Tasks list until it is answered", async () => {
    const e = await setup();
    const { taskId, sessionId } = await e.dispatchedTask();
    const listed = async () =>
      (
        (await e.asOperator('GET', `/api/tasks?projectId=${PROJECT}`)).json
          .data as Array<Record<string, any>>
      ).find((task) => task.id === taskId);
    expect((await listed())?.openQuestionCount).toBeUndefined();
    const call = await e.connect(sessionId);
    await call('task_record', {
      kind: 'question',
      key: 'scope',
      text: 'CLI too?',
    });
    expect(await listed()).not.toHaveProperty('openAutomationWaitIds');
    e.enabledPreviews.add('task-inbox-actions');
    expect(await listed()).toMatchObject({
      openQuestionCount: 1,
      openAutomationWaitIds: [],
    });
    const memory = await e.asOperator(
      'GET',
      `/api/tasks/${taskId}/room/memory`,
    );
    expect(memory.json.data.supportsAnswerVersionCheck).toBe(true);
    const keptAnswer = {
      kind: 'question',
      key: 'scope',
      action: 'answer',
      text: 'No.',
      keepInBrief: true,
    };
    const refused = await e.asOperator(
      'POST',
      `/api/tasks/${taskId}/room/memory/records`,
      keptAnswer,
    );
    expect(refused.json).toMatchObject({
      code: 'feature_preview_disabled',
      previewId: 'task-answer-handoff',
    });
    expect((await listed())?.openQuestionCount).toBe(1);
    e.enabledPreviews.add('task-answer-handoff');
    await call('task_record', {
      kind: 'question',
      key: 'scope',
      text: 'Include the desktop app?',
    });
    const stale = await e.asOperator(
      'POST',
      `/api/tasks/${taskId}/room/memory/records`,
      {
        ...keptAnswer,
        expectedVersion: 1,
      },
    );
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe('task_question_version_changed');
    expect((await listed())?.openQuestionCount).toBe(1);
    // A person answers from the Task workspace.
    const answered = await e.asOperator(
      'POST',
      `/api/tasks/${taskId}/room/memory/records`,
      { ...keptAnswer, expectedVersion: 2 },
    );
    expect(answered.status, JSON.stringify(answered.json)).toBe(200);
    expect(answered.json.data).toMatchObject({
      keepInBrief: true,
      state: 'answered',
      author: { kind: 'person', principalId: LOCAL_OPERATOR_PRINCIPAL_ID },
    });
    expect((await listed())?.openQuestionCount).toBeUndefined();
  });

  test("an agent's question rings the bell of the person who may answer, until they do", async () => {
    const e = await setup();
    const { taskId, sessionId } = await e.dispatchedTask();
    const bell = async () =>
      (await e.asOperator('GET', '/api/attention')).json.data;
    expect((await bell()).needsYouCount).toBe(0);
    const call = await e.connect(sessionId);
    await call('task_record', {
      kind: 'question',
      key: 'scope',
      text: 'CLI too?',
    });
    expect(await bell()).toMatchObject({
      needsYouCount: 1,
      items: [
        {
          kind: 'task-question',
          body: 'CLI too?',
          source: { taskId, key: 'scope', version: 1 },
        },
      ],
    });
    const answered = await e.asOperator(
      'POST',
      `/api/tasks/${taskId}/room/memory/records`,
      { kind: 'question', key: 'scope', action: 'answer', text: 'No.' },
    );
    expect(answered.status, JSON.stringify(answered.json)).toBe(200);
    expect(await bell()).toMatchObject({ needsYouCount: 0, items: [] });
  });

  test("the production composition wakes the lead's conversation inbox with a person's answer, once", async () => {
    const e = await setup();
    const { taskId, sessionId } = await e.dispatchedTask();
    const call = await e.connect(sessionId);
    await call('task_record', {
      kind: 'question',
      key: 'scope',
      text: 'CLI too?',
    });
    const conversation =
      e.store.conversationForSession(sessionId)?.conversationId ?? sessionId;
    const inbox = () => e.store.threadInboxStore().list(conversation);
    // The lead's own question wakes no one.
    expect(inbox()).toEqual([]);
    const answer = () =>
      e.asOperator('POST', `/api/tasks/${taskId}/room/memory/records`, {
        kind: 'question',
        key: 'scope',
        action: 'answer',
        text: 'No, only the server.',
      });
    expect((await answer()).status).toBe(200);
    const task = e.taskGraph.readTask(taskId)!;
    const key = taskQuestionWakeKey(
      { taskId, taskCreatedAt: task.createdAt },
      { key: 'scope', version: 2, action: 'answer' },
    );
    expect(inbox().map((entry) => entry.key)).toEqual([key]);
    expect(inbox()[0]!.payload).toContain('No, only the server.');
    // A second answer is refused (the question is no longer open): no wake.
    expect((await answer()).status).not.toBe(200);
    expect(inbox().map((entry) => entry.key)).toEqual([key]);
    expect(e.stored(taskId).records).toMatchObject([
      { key: 'scope', version: 2, state: 'answered' },
    ]);
  });

  test("an operator reads a chat's pull request feedback through the production routes", async () => {
    const e = await setup();
    const { sessionId } = await e.dispatchedTask();
    const conversation =
      e.store.conversationForSession(sessionId)?.conversationId ?? sessionId;
    // The route decides with the principal orchestration owns the chat
    // under; without its authority binding the read failed (500).
    const read = await e.asOperator(
      'GET',
      `/api/pull-request-feedback/conversations/${encodeURIComponent(conversation)}`,
    );
    expect(read.status, JSON.stringify(read.json)).toBe(200);
    expect(read.json.data).toEqual({
      conversationId: conversation,
      pullRequests: [],
      viewerMayChange: true,
    });
  });

  test("Station's internal principal cannot turn a chat's pull request feedback on, with or without an agent's tool token", async () => {
    const e = await setup();
    const { sessionId } = await e.dispatchedTask();
    const conversation =
      e.store.conversationForSession(sessionId)?.conversationId ?? sessionId;
    const path = `/api/pull-request-feedback/conversations/${encodeURIComponent(conversation)}`;
    const body = JSON.stringify({
      identity: {
        provider: 'github',
        host: 'github.com',
        repository: { owner: 'acme', name: 'widgets' },
        ref: '42',
      },
      settings: { fixFailingChecks: true, addressReviewComments: true },
    });
    const internal = {
      'content-type': 'application/json',
      [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
      [INTERNAL_PROXY_CALLER_HEADER]: 'local',
    };
    // As an agent's tool call: the authority guard maps no tool to it.
    const asTool = await fetch(`${e.base}${path}`, {
      method: 'PUT',
      headers: {
        ...internal,
        'x-station-control-caller-token': mintStationControlMcpToken(
          sessionId,
          'sdk-in-process',
        ).token,
      },
      body,
    });
    expect(asTool.status).toBe(403);
    expect(await asTool.json()).toMatchObject({
      code: 'station_control_route_unmapped',
    });
    // As Station's own internal principal with no tool caller: the guard
    // refuses every internal caller on a route no tool maps (the route's
    // own person check is a second line behind it).
    const asInternal = await fetch(`${e.base}${path}`, {
      method: 'PUT',
      headers: internal,
      body,
    });
    expect(asInternal.status).toBe(403);
    expect(await asInternal.json()).toMatchObject({
      code: 'station_control_route_unmapped',
    });
    // Nothing was claimed: no store was even created.
    expect(
      existsSync(
        join(
          e.homeDir,
          'pull-request-feedback',
          'pull-request-feedback.sqlite',
        ),
      ),
    ).toBe(false);
  });

  test('the production inbox refuses automatic continuation without a current interruption', async () => {
    const e = await setup();
    e.enabledPreviews.add('continue-unattended-after-restart');
    const { sessionId } = await e.dispatchedTask();
    const conversationId =
      e.store.conversationForSession(sessionId)?.conversationId ?? sessionId;
    const entry = restartContinuationEntry({
      conversationId,
      threadId: sessionId,
      owner: LOCAL_OPERATOR_PRINCIPAL_ID,
      boundaryId: 'turn-boundary:stale',
      origin: 'task-dispatch',
    });
    const inbox = support.options?.threadInbox?.();
    expect(inbox?.submit(entry).outcome).toBe('queued');
    const read = () =>
      e.store.threadInboxStore().read(conversationId, entry.clientTurnId);
    await vi.waitFor(() => expect(read()?.state).toBe('refused'));
    expect(JSON.parse(String(read()?.outcome))).toMatchObject({
      reasonCode: 'restart_continuation_stale',
    });
  });

  test("the production inbox asks pull request feedback's placement re-check before placing a queued prf- message", async () => {
    const e = await setup();
    const { sessionId } = await e.dispatchedTask();
    const conversation =
      e.store.conversationForSession(sessionId)?.conversationId ?? sessionId;
    const inbox = support.options?.threadInbox?.();
    expect(inbox).toBeDefined();
    const submit = (clientTurnId: string) =>
      inbox!.submit({
        conversationId: conversation,
        clientTurnId,
        payload: {
          message: 'Pull request feedback.',
          actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
        },
      });
    const entry = (key: string) =>
      e.store
        .threadInboxStore()
        .list(conversation)
        .find((stored) => stored.key === key);
    // A prf- key the feedback store never wrote: its re-check refuses it.
    const key = `prf-${'0'.repeat(40)}`;
    expect(submit(key).outcome).toBe('queued');
    await vi.waitFor(() => expect(entry(key)?.state).toBe('refused'), {
      timeout: 10_000,
    });
    expect(JSON.parse(String(entry(key)?.outcome))).toMatchObject({
      reasonCode: 'pr_feedback_stale',
    });
    // The re-check passes over every other key.
    const other = `tf-${'2'.repeat(40)}`;
    expect(submit(other).outcome).toBe('queued');
    // It was tried: sent, or kept for the next try with the reason beside it.
    const tried = () =>
      inbox!
        .list(conversation)
        .find(({ clientTurnId }) => clientTurnId === other);
    await vi.waitFor(
      () => {
        const now = tried();
        expect(
          now?.state !== 'queued' || now.reasonCode !== undefined,
          JSON.stringify(now),
        ).toBe(true);
      },
      { timeout: 10_000 },
    );
    expect(tried()?.state).not.toBe('refused');
  });

  test("the production inbox asks the Task follow-up wake's placement re-check before placing a queued tf- wake (#4508)", async () => {
    const asked: unknown[] = [];
    let refuse = true;
    support.taskFollowUpWake = {
      placementRefusal: (input: { clientTurnId: string }) => {
        asked.push(input);
        return refuse && input.clientTurnId.startsWith('tf-')
          ? {
              reasonCode: 'task_follow_up_source_changed',
              reason: 'test refusal',
            }
          : undefined;
      },
    };
    try {
      const e = await setup();
      const { sessionId } = await e.dispatchedTask();
      const conversation =
        e.store.conversationForSession(sessionId)?.conversationId ?? sessionId;
      const inbox = support.options?.threadInbox?.();
      expect(inbox).toBeDefined();
      const submit = (clientTurnId: string) =>
        inbox!.submit({
          conversationId: conversation,
          clientTurnId,
          payload: {
            message: 'New activity on the followed items.',
            actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
          },
        });
      const entry = (key: string) =>
        e.store
          .threadInboxStore()
          .list(conversation)
          .find((stored) => stored.key === key);
      const key = `tf-${'0'.repeat(40)}`;
      expect(submit(key).outcome).toBe('queued');
      // At placement the inbox asks the follow-up wake, which refuses: the
      // entry settles refused and no turn is started.
      await vi.waitFor(() => expect(entry(key)?.state).toBe('refused'), {
        timeout: 10_000,
      });
      // Refused by the follow-up wake, not by any other placement rule.
      expect(JSON.parse(String(entry(key)?.outcome))).toMatchObject({
        reasonCode: 'task_follow_up_source_changed',
      });
      expect(asked).toContainEqual(
        expect.objectContaining({
          clientTurnId: key,
          conversationId: conversation,
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        }),
      );
      // The control: a wake the re-check passes is not refused by it.
      refuse = false;
      const passing = `tf-${'1'.repeat(40)}`;
      expect(submit(passing).outcome).toBe('queued');
      await vi.waitFor(
        () =>
          expect(asked).toContainEqual(
            expect.objectContaining({ clientTurnId: passing }),
          ),
        { timeout: 10_000 },
      );
      expect(entry(passing)?.state).not.toBe('refused');
    } finally {
      support.taskFollowUpWake = undefined;
    }
  });
  test("a person's own turn in a taken-over automation Session may write its own Task and nothing else; no other turn may (#4511)", async () => {
    const e = await setup();
    const { taskId, sessionId } = await e.dispatchedTask({
      unattributed: true,
    });
    const call = await e.connect(sessionId);
    const roleRequired = 'station_control_role_required';
    const calls = async () => ({
      summary: await call('task_summary_update', {
        text: 'Concluded: nothing to change.',
        baseRevision: 0,
      }),
      record: await call('task_record', {
        kind: 'decision',
        key: 'outcome',
        text: 'An open fix already exists.',
      }),
      reply: await call('task_thread_reply', {
        threadId: 'no-thread',
        deliveryKey: 'no-delivery',
        body: 'Seen.',
      }),
      brief: await call('get_task_brief'),
      // Closing a person's review thread is not in the grant (#4511).
      resolve: await call('task_thread_resolve', {
        threadId: 'no-thread',
        reason: 'Addressed.',
      }),
    });
    const refusedEverywhere = async () => {
      for (const [name, result] of Object.entries(await calls()))
        expect(result.body?.code, name).toBe(roleRequired);
    };
    let tick = 0;
    const turn = (fields: Record<string, unknown>) => {
      tick += 1;
      const turnId = `${sessionId}-automation-turn-${tick}`;
      e.store.appendEvent({
        threadId: sessionId,
        turnId,
        provider: 'codex',
        eventId: `${turnId}:start`,
        method: 'turn.started',
        createdAt: new Date(Date.UTC(2026, 10, 22, 0, 0, tick)).toISOString(),
        prompt: 'Continue',
        ...fields,
      } as never);
      return turnId;
    };
    const end = (turnId: string) =>
      e.store.appendEvent({
        threadId: sessionId,
        turnId,
        provider: 'codex',
        eventId: `${turnId}:done`,
        method: 'turn.completed',
        createdAt: new Date(Date.UTC(2026, 10, 22, 0, 1, tick)).toISOString(),
        finishReason: 'stop',
      } as never);

    // The automation's own turn, before any takeover: refused.
    const automationTurn = turn({});
    await refusedEverywhere();
    end(automationTurn);

    // A person typed a turn but nobody took the Session over: refused.
    const untaken = turn({ authoredBy: 'person' });
    await refusedEverywhere();
    end(untaken);
    expect(e.stored(taskId).summary).toBeUndefined();

    // A takeover recorded for a different Task grants nothing here.
    const otherTask = await e.taskGraph.createTask({
      projectId: PROJECT,
      title: 'Another Task',
    });
    e.orchestration.recordPersonTakeover(sessionId, otherTask.id);
    const misbound = turn({ authoredBy: 'person' });
    await refusedEverywhere();
    end(misbound);

    // The automation runtime records the takeover at the person's admission.
    e.orchestration.recordPersonTakeover(sessionId, taskId);
    const personTurn = turn({ authoredBy: 'person' });
    const allowed = await calls();
    expect(allowed.summary.body).toMatchObject({
      status: 'updated',
      taskId,
      summary: {
        revision: 1,
        text: 'Concluded: nothing to change.',
        author: { kind: 'session', sessionId },
      },
    });
    expect(allowed.record.body).toMatchObject({ status: 'recorded' });
    expect(allowed.reply.body?.code).not.toBe(roleRequired);
    // Replying is allowed; resolving a thread is refused exactly as before
    // the takeover, so a person still closes their own review threads.
    expect(allowed.resolve.body?.code).toBe(roleRequired);
    expect(allowed.brief.isError, JSON.stringify(allowed.brief.body)).toBe(
      false,
    );
    expect(e.stored(otherTask.id).summary).toBeUndefined();
    // Nothing else the person could do: no automation proposal, no new
    // Project note, and the Session still acts for no one.
    expect(
      (
        await call('propose_automation_source', {
          kind: 'github-poll',
          name: 'watch-it',
          repository: 'kontourai/station',
        })
      ).body?.code,
    ).toBe(roleRequired);
    expect(
      (
        await call('remember_project_note', {
          title: 'From the failed run',
          body: 'Remember this.',
        })
      ).body?.code,
    ).toBe(roleRequired);
    expect(
      e.orchestration.resolveSessionActingPrincipal(sessionId),
    ).toBeUndefined();

    // Between turns, and in a later turn no person typed: refused again.
    end(personTurn);
    await refusedEverywhere();
    turn({});
    await refusedEverywhere();
    expect(e.stored(taskId).summary?.revision).toBe(1);
  });
});
