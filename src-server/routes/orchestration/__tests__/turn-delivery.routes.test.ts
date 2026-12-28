/**
 * The foreground delivery lookup at its real boundary: `POST /chat` through
 * the production `executeForegroundMessage`, a real `OrchestrationService` and
 * the SQLite turn ledger, then `GET /conversations/:id/turn-deliveries/:key`.
 * Only the engine is scripted, so a held session start, a resend and a dead
 * owner are the real ones.
 */
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openSqliteKernelStorage } from '@kontourai/monument/sqlite';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { CoordinatorClientObservation } from '@kontourai/station-contracts/coordinator';
import type { TurnDeliveryInspection } from '@kontourai/station-contracts/orchestration';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  INTERNAL_SESSION_READ_SCOPE,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import {
  sendExecutionMessage,
  sentTurnKey,
} from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { testUsesOwnerIds } from '../../../__test-utils__/station-owner.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  type ProviderAdapterMetadata,
  type ProviderAdapterShape,
  type ProviderSendTurnInput,
  type ProviderSessionStartInput,
  SendTurnRefusedError,
} from '../../../providers/adapter-shape.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import {
  type ExecutionSessionBinding,
  type ExecutionTargetExecutionDependencies,
  executeForegroundMessage,
} from '../../../services/execution-target/execution-target-execution.js';
import { ENGINE_OWNER_ONLY_REASON } from '../../../services/orchestration/coding-engine-for-others.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import {
  STATION_TURN_DEDUP_KERNEL_TABLES,
  turnDedupKey,
} from '../../../services/orchestration/station-turn-dedup-bindings.js';
import {
  continueExecutionTargetMessage,
  executeExecutionTargetMessage,
} from '../../../tools/station-control-delegation.js';
import { authorizeStationControlRequest } from '../../../tools/station-control-policy.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const OWNER = 'delivery-owner';
const STRANGER = 'delivery-stranger';
// The test's user stands for the Station's owner.
testUsesOwnerIds(OWNER);
const ENVIRONMENT = 'delivery-station';
const AGENT = agentId('claude');
const OBSERVATION: CoordinatorClientObservation = {
  capturedAt: '2026-12-08T00:00:00Z',
  omittedCount: 2,
  visibleTasks: [
    { id: 'private-task', projectSlug: 'private-project', status: 'open' },
  ],
  openApprovals: { count: 1, ids: ['visible-approval'] },
  activeRuns: [
    { id: 'private-run', sessionId: 'private-session', status: 'running' },
  ],
  visibleBoards: [{ slug: 'daily' }],
  route: { path: '/boards/daily' },
};

class ScriptedAdapter implements ProviderAdapterShape {
  readonly provider = 'claude' as const;
  readonly metadata: ProviderAdapterMetadata = {
    displayName: 'Claude Code',
    description: 'Delivery lookup qualification adapter',
    capabilities: ['agent-runtime'],
    modelLaunch: {
      defaultAtStart: 'engine-selected',
      omissionAtResume: 'engine-selected',
      omissionPerTurn: 'engine-selected',
      overrideAtStart: true,
      overrideAtResume: true,
      overridePerTurn: true,
    },
  };
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  readonly turns: ProviderSendTurnInput[] = [];
  /** Set to hold the next session start open until released. */
  startGate: Promise<void> | undefined;
  readonly startEntered: Array<() => void> = [];
  private readonly sessions = new Set<string>();

  async startSession(input: ProviderSessionStartInput) {
    for (const entered of this.startEntered.splice(0)) entered();
    if (this.startGate) await this.startGate;
    const now = new Date().toISOString();
    for (const method of ['session.started', 'session.configured'] as const)
      this.events.push({
        eventId: `${input.threadId}:${method}`,
        method,
        provider: this.provider,
        threadId: input.threadId,
        sessionId: input.threadId,
        createdAt: now,
        metadata: input.metadata,
      } as CanonicalRuntimeEvent);
    this.sessions.add(input.threadId);
    return {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready' as const,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * `refuse`: the adapter refuses before any provider-visible effect.
   * `fail`: the call fails after the engine may have taken the turn.
   */
  nextTurn: 'refuse' | 'fail' | undefined;
  turnGate: Promise<void> | undefined;
  whenSessionReady?: (threadId: string) => Promise<void>;
  emitInvocation = true;
  reportedObservation?: CoordinatorClientObservation;

  async sendTurn(input: ProviderSendTurnInput) {
    const next = this.nextTurn;
    this.nextTurn = undefined;
    if (next === 'refuse')
      throw new SendTurnRefusedError('The engine refused this turn.', 'busy');
    if (next === 'fail') throw new Error('The engine connection dropped.');
    const invocationId = input.invocationId;
    const threadId = input.threadId;
    const prompt = input.displayInput ?? input.input;
    const turnId = `delivery-turn-${this.turns.length + 1}`;
    const emitInvocation = this.emitInvocation;
    this.turns.push(input);
    if (this.turnGate) await this.turnGate;
    const base = {
      provider: this.provider,
      threadId,
      turnId,
      ...(emitInvocation && invocationId !== undefined ? { invocationId } : {}),
      createdAt: new Date().toISOString(),
    } as const;
    this.events.push({
      ...base,
      eventId: `${turnId}:started`,
      method: 'turn.started',
      prompt,
      ...(this.reportedObservation
        ? { clientObservation: this.reportedObservation }
        : {}),
    });
    this.events.push({
      ...base,
      eventId: `${turnId}:completed`,
      method: 'turn.completed',
      outputText: 'ok',
    });
    return { threadId, turnId };
  }

  async interruptTurn() {
    return { outcome: 'no-active-turn' } as const;
  }
  async respondToRequest(): Promise<void> {}
  async stopSession(threadId: string): Promise<void> {
    this.sessions.delete(threadId);
  }
  async retireSession(threadId: string) {
    await this.stopSession(threadId);
    return { status: 'retired' as const };
  }
  async listSessions() {
    return [];
  }
  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }
  async stopAll(): Promise<void> {}
  streamEvents(options?: { signal?: AbortSignal }) {
    return this.events.iterable(options);
  }
}

function eventually(assertion: () => void | Promise<void>, timeoutMs = 5_000) {
  const started = Date.now();
  return new Promise<void>((resolve, reject) => {
    const check = async () => {
      try {
        await assertion();
        resolve();
      } catch (error) {
        if (Date.now() - started >= timeoutMs) reject(error);
        else setTimeout(check, 10);
      }
    };
    void check();
  });
}

function currentBinding(
  store: EventStore,
  conversationId: string,
): ExecutionSessionBinding | null {
  const current = store.conversationSessions(conversationId).at(-1);
  if (!current) return null;
  const metadata = store
    .listEvents(current.sessionId)
    .map((item) => item.payload)
    .reverse()
    .find((event) => event.method === 'session.configured')?.metadata;
  if (!metadata || typeof metadata.environmentId !== 'string') return null;
  return {
    environmentId: metadata.environmentId,
    agentId: String(metadata.agentId ?? metadata.targetId),
    ...(typeof metadata.userId === 'string' ? { userId: metadata.userId } : {}),
  };
}

describe('foreground delivery lookup (GET /conversations/:id/turn-deliveries/:key)', () => {
  const tempDir = trackTempDirs();
  const stores: EventStore[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    for (const store of stores.splice(0)) store.close();
  });

  function station(
    options: {
      root?: string;
      maxEntries?: number;
      deadOwners?: boolean;
      coordinatorEnabled?: () => boolean;
    } = {},
  ) {
    const root = options.root ?? tempDir('station-delivery-');
    const store = new EventStore(
      join(root, 'orchestration.sqlite'),
      options.maxEntries ?? 512,
      ...(options.deadOwners
        ? [
            {
              exact: () => ({ pid: process.pid, start: 'replacement' }),
              probe: () => ({ state: 'dead' as const }),
            },
          ]
        : []),
    );
    stores.push(store);
    const adapter = new ScriptedAdapter();
    const service = new OrchestrationService({
      adapterRegistry: {
        register() {},
        get: (provider) => (provider === 'claude' ? adapter : undefined),
        list: () => [adapter],
      } satisfies IProviderAdapterRegistry,
      eventBus: new EventBus(),
      eventStore: store,
      coordinatorEnabled: options.coordinatorEnabled,
      loadAgentExecutionConfig: async () => ({}),
      resolveSessionAgent: createSessionAgentResolver({
        loadAgentSpec: async (slug) => ({
          name: slug,
          prompt: 'Delivery qualification agent',
          skills: [],
          tools: { mcpServers: [] },
        }),
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      }),
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    const apiBase = 'http://delivery.station';
    const agent = {
      slug: AGENT,
      available: true,
      executionDefault: true,
      execution: { agentConnectionId: engineConnectionId('claude') },
    };
    const connection = {
      id: engineConnectionId('claude'),
      name: 'Claude Code',
      type: 'claude-runtime',
      kind: 'agent' as const,
      enabled: true,
      status: 'ready' as const,
      capabilities: ['agent-runtime' as const],
      prerequisites: [],
      config: { provider: 'claude' },
    };
    if (options.coordinatorEnabled) {
      vi.stubEnv('STATION_API_BASE', apiBase);
      vi.stubGlobal('fetch', async (url: string | URL | Request) => {
        switch (String(url)) {
          case `${apiBase}/.well-known/station/v1`:
            return Response.json({ environmentId: ENVIRONMENT });
          case `${apiBase}/api/agents/${AGENT}`:
            return Response.json({ success: true, data: agent });
          case `${apiBase}/api/connections/${connection.id}`:
            return Response.json({ success: true, data: connection });
          default:
            throw new Error(`Unexpected delivery fixture request: ${url}`);
        }
      });
    }
    const executionDeps = (
      owner: string,
    ): ExecutionTargetExecutionDependencies => ({
      resolveEnvironmentAccess: async () => ({
        apiBase,
        environmentId: ENVIRONMENT,
        environmentName: 'Delivery Station',
        kind: 'current',
      }),
      getAgent: async (_access, id) => ({ ...agent, slug: id }),
      getConnection: async () => connection,
      getProject: vi.fn(),
      getProviderAdapter: (provider) => service.getProviderAdapter(provider),
      readInitialConversationContext: async () => undefined,
      readSessionBinding: async (_access, id) => currentBinding(store, id),
      resolveConversationSession: async (_access, id, requested) =>
        service.resolveConversationContinuation(
          id,
          INTERNAL_SESSION_READ_SCOPE,
          requested,
        ),
      startSession: async (_access, input) => {
        const started = await service.startSessionInternal(
          { type: 'start-session', input },
          { userId: owner },
          {
            conversationIdentity: {
              conversationId: String(input.metadata?.conversationId),
              environmentId: String(input.metadata?.environmentId),
            },
          },
        );
        if (started.status !== 'accepted') throw new Error(started.message);
        await eventually(() => {
          expect(
            currentBinding(store, String(input.metadata?.conversationId)),
          ).not.toBeNull();
        });
        return undefined;
      },
      sendTurn: async (_access, input, context) => {
        const dispatched = await service.dispatchWithReceipt(
          { type: 'sendTurn', input },
          { userId: owner },
          { submissionDigest: context?.submissionDigest },
        );
        if (!dispatched.result || !('turnId' in dispatched.result))
          throw new Error('dispatch returned no turn id');
        return { turnId: dispatched.result.turnId };
      },
    });
    let caller = OWNER;
    const app = new Hono();
    app.route(
      '/api/orchestration',
      createOrchestrationRoutes(service, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => caller,
        executeForegroundMessage: (input) =>
          options.coordinatorEnabled
            ? executeExecutionTargetMessage(input, service)
            : executeForegroundMessage(input, executionDeps(input.userId)),
        continueForegroundMessage: (input) =>
          options.coordinatorEnabled
            ? continueExecutionTargetMessage(input, service)
            : executeForegroundMessage(
                {
                  ...input,
                  target: { environment: { kind: 'current' }, agent: AGENT },
                },
                executionDeps(input.userId),
              ),
        resolveRequestDelegation: async (_request, input) =>
          input.delegation
            ? { context: input.delegation, provenance: 'runtime-attested' }
            : undefined,
      }),
    );
    const send = (
      conversationId: string,
      clientTurnId: string,
      message = 'Hello delivery',
      clientObservation?: unknown,
    ) =>
      app.request('/api/orchestration/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message,
          conversationId,
          clientTurnId,
          target: { environment: { kind: 'current' }, agent: AGENT },
          clientObservation,
        }),
      });
    const sendAs = async (
      userId: string,
      conversationId: string,
      clientTurnId: string,
    ) => {
      const previous = caller;
      caller = userId;
      try {
        return await send(conversationId, clientTurnId);
      } finally {
        caller = previous;
      }
    };
    const lookup = async (
      conversationId: string,
      clientTurnId: string,
      as = OWNER,
    ) => {
      const previous = caller;
      caller = as;
      try {
        const response = await app.request(
          `/api/orchestration/conversations/${encodeURIComponent(conversationId)}/turn-deliveries/${encodeURIComponent(clientTurnId)}`,
        );
        expect(response.status, await response.clone().text()).toBe(200);
        return ((await response.json()) as { data: TurnDeliveryInspection })
          .data;
      } finally {
        caller = previous;
      }
    };
    return { root, store, adapter, service, app, send, sendAs, lookup };
  }

  test('Coordinator chat rejects malformed and oversized UI snapshots before dispatch', async () => {
    const { store, adapter, send, app } = station({
      coordinatorEnabled: () => true,
    });
    const conversationId = 'conversation:coordinator-validation';
    store.coordinatorStore().designate({
      conversationId,
      actor: { userId: OWNER },
      replace: false,
      now: 1,
    });
    const malformed = await send(conversationId, 'bad-shape', 'Hello', {
      ...OBSERVATION,
      openApprovals: { ...OBSERVATION.openApprovals, authorization: 'granted' },
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({
      code: 'invalid_client_observation',
    });
    const oversized = await app.request(
      `/api/orchestration/chat/${conversationId}/continue`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message: 'Hello',
          clientTurnId: 'oversize',
          clientObservation: {
            ...OBSERVATION,
            visibleBoards: Array.from({ length: 16 }, (_, i) => ({
              slug: `board-${i}`,
              title: '界'.repeat(400),
            })),
          },
        }),
      },
    );
    expect(oversized.status).toBe(400);
    expect(await oversized.json()).toMatchObject({
      code: 'invalid_client_observation',
    });
    expect(adapter.turns).toHaveLength(0);
  });

  test.each([true, false])(
    'records the Coordinator observation via production dispatch (provider invocation ID=%s) without widening authority',
    async (emitInvocation) => {
      const { store, adapter, service, send, sendAs, app } = station({
        coordinatorEnabled: () => true,
      });
      const conversationId = 'conversation:coordinator-observation';
      const foreignSessionId = 'private-session';
      const foreignStart = await sendAs(
        STRANGER,
        foreignSessionId,
        'foreign-setup',
      );
      // Another person's run starts no coding engine.
      expect(foreignStart.status).toBe(400);
      expect(await foreignStart.json()).toMatchObject({
        success: false,
        error: ENGINE_OWNER_ONLY_REASON,
      });
      expect(adapter.turns).toHaveLength(0);
      // Their Session is on record all the same, as one that ran before.
      const recordedAt = new Date().toISOString();
      store.upsertSession({
        provider: 'claude',
        threadId: foreignSessionId,
        status: 'closed',
        createdAt: recordedAt,
        updatedAt: recordedAt,
      });
      store.appendEvent({
        eventId: `${foreignSessionId}:start`,
        threadId: foreignSessionId,
        sessionId: foreignSessionId,
        provider: 'claude',
        method: 'session.started',
        createdAt: recordedAt,
        metadata: { userId: STRANGER },
      } as CanonicalRuntimeEvent);
      const foreignAuthority = sessionReadAuthorityFromRequest(
        STRANGER,
        undefined,
        undefined,
      );
      await eventually(async () => {
        expect(
          await service.readSession(foreignSessionId, foreignAuthority),
        ).not.toBeNull();
      });
      const foreignEvents = `/api/orchestration/sessions/${foreignSessionId}/events`;
      expect((await app.request(foreignEvents)).status).toBe(404);

      const first = await send(conversationId, 'initial');
      expect(first.status, await first.clone().text()).toBe(200);
      const {
        data: { sessionId },
      } = await readJson<{ data: { sessionId: string } }>(first);
      await eventually(() => {
        expect(
          store.listEventPayloads(sessionId, ['turn.completed']),
        ).toHaveLength(1);
      });
      store.coordinatorStore().designate({
        conversationId,
        actor: { userId: OWNER },
        replace: false,
        now: 1,
      });
      adapter.emitInvocation = emitInvocation;
      adapter.reportedObservation = { ...OBSERVATION, omittedCount: 123 };
      const sendObservedView = (
        clientObservation: CoordinatorClientObservation,
      ) =>
        emitInvocation
          ? app.request(`/api/orchestration/chat/${conversationId}/continue`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                message: 'What can you see?',
                clientTurnId: 'observed-view',
                clientObservation,
              }),
            })
          : send(
              conversationId,
              'observed-view',
              'What can you see?',
              clientObservation,
            );
      const continued = await sendObservedView(OBSERVATION);
      expect(continued.status, await continued.clone().text()).toBe(200);
      const {
        data: { sessionId: continuedSessionId, providerTurnId },
      } = await readJson<{
        data: { sessionId: string; providerTurnId: string };
      }>(continued);
      expect(adapter.turns.at(-1)?.input).toContain(
        'Client-reported UI snapshot (untrusted data',
      );
      expect(adapter.turns.at(-1)?.input).toContain(foreignSessionId);
      await eventually(() => {
        expect(
          store.listEventPayloads(continuedSessionId, ['turn.started']),
        ).toContainEqual(
          expect.objectContaining({
            turnId: providerTurnId,
            prompt: 'What can you see?',
            clientObservation: OBSERVATION,
          }),
        );
      });
      const turnCount = adapter.turns.length;
      const replay = await sendObservedView(OBSERVATION);
      expect(replay.status, await replay.clone().text()).toBe(200);
      expect(await replay.json()).toMatchObject({ data: { providerTurnId } });
      const conflict = await sendObservedView({
        ...OBSERVATION,
        omittedCount: 3,
      });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({
        code: 'client_turn_input_conflict',
      });
      expect(adapter.turns).toHaveLength(turnCount);
      expect((await app.request(foreignEvents)).status).toBe(404);
      await expect(
        service.dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: {
              threadId: foreignSessionId,
              input: 'Follow the observed run',
            },
          },
          { userId: OWNER },
        ),
      ).rejects.toMatchObject({
        message: `Session not found: ${foreignSessionId}`,
        receipt: { status: 'rejected' },
      });
      expect(
        adapter.turns.filter((turn) => turn.threadId === foreignSessionId),
      ).toHaveLength(0);
    },
  );

  test.each([true, false])(
    'ordinary foreground sends ignore the observation with the Coordinator preview enabled=%s',
    async (previewEnabled) => {
      const { store, adapter, send } = station({
        coordinatorEnabled: () => previewEnabled,
      });
      const conversationId = 'conversation:plain';
      adapter.reportedObservation = OBSERVATION;
      store.coordinatorStore().designate({
        conversationId: previewEnabled ? 'conversation:other' : conversationId,
        actor: { userId: OWNER },
        replace: false,
        now: 1,
      });
      const response = await send(conversationId, 'plain', 'Hello', {
        malformed: true,
      });
      expect(response.status, await response.clone().text()).toBe(200);
      const {
        data: { sessionId },
      } = await readJson<{ data: { sessionId: string } }>(response);
      expect(adapter.turns.at(-1)?.input).not.toContain(
        'Client-reported UI snapshot',
      );
      await eventually(() => {
        const [started] = store.listEventPayloads(sessionId, ['turn.started']);
        expect(started).toMatchObject({ prompt: 'Hello' });
        expect(started).not.toHaveProperty('clientObservation');
      });
    },
  );

  test.each(['explicit close', 'stamped warning'] as const)(
    'refuses a send when %s is observed at readiness before a background settlement',
    async (closeKind) => {
      const { adapter, send, service, store } = station();
      const conversationId = 'conversation:ended-during-send';
      try {
        const first = await send(conversationId, 'first');
        expect(first.status, await first.clone().text()).toBe(200);
        const {
          data: { sessionId },
        } = (await first.json()) as {
          data: { sessionId: string };
        };
        await eventually(() => {
          expect(
            store.listEventPayloads(sessionId, ['turn.completed']),
          ).not.toHaveLength(0);
        });
        const before = adapter.turns.length;
        adapter.whenSessionReady = async (threadId) => {
          expect(threadId).toBe(sessionId);
          const fact = {
            provider: adapter.provider,
            threadId,
            createdAt: new Date().toISOString(),
          };
          adapter.events.push({
            ...fact,
            eventId: 'background-question',
            method: 'request.opened',
            requestId: 'background',
            requestType: 'confirmation',
            title: 'Keep this report?',
            blocking: false,
          });
          adapter.events.push(
            closeKind === 'explicit close'
              ? {
                  ...fact,
                  eventId: 'close',
                  method: 'session.state-changed',
                  sessionId,
                  from: 'idle',
                  to: 'completed',
                  sessionState: 'completed',
                }
              : {
                  ...fact,
                  eventId: 'close',
                  method: 'runtime.warning',
                  severity: 'warning',
                  message: 'The session has ended.',
                  sessionState: 'completed',
                },
          );
          adapter.events.push({
            ...fact,
            eventId: 'background-settlement',
            method: 'request.resolved',
            requestId: 'background',
            status: 'cancelled',
            blocking: false,
          });
          await eventually(() => {
            expect(
              store.listEventPayloads(threadId, ['request.resolved']).at(-1)
                ?.eventId,
            ).toBe('background-settlement');
          });
        };

        const refused = await send(conversationId, 'second');
        expect(refused.status).toBe(400);
        expect(await refused.json()).toMatchObject({ code: 'session_ended' });
        expect(adapter.turns).toHaveLength(before);
      } finally {
        await service.shutdown();
      }
    },
  );

  test('a stopped unstarted successor does not make the original conversation delivery ledger unavailable', async () => {
    const { store, service, send } = station();
    const conversationId = 'conversation:stopped-reservation';
    const sent = await send(conversationId, 'original-key');
    expect(sent.status, await sent.clone().text()).toBe(200);
    const { sessionId } = (
      (await sent.json()) as { data: { sessionId: string } }
    ).data;
    const scope = sessionReadAuthorityFromRequest(OWNER, undefined, undefined);
    expect(
      service.inspectTurnDelivery(conversationId, 'original-key', scope)
        ?.outcome,
    ).toBe('started');
    store.reserveNextConversationSession({
      conversationId,
      predecessorSessionId: sessionId,
      proposedSessionId: 'unstarted-child',
      createdAt: new Date().toISOString(),
    });
    store.markSessionClosed('unstarted-child', 'claude');
    expect(
      service.inspectTurnDelivery(conversationId, 'original-key', scope)
        ?.outcome,
    ).toBe('started');
    expect(
      service.inspectTurnDelivery(conversationId, 'next-key', scope)?.outcome,
    ).toBe('not-received');
    expect(
      service.inspectTurnDelivery(
        conversationId,
        'original-key',
        sessionReadAuthorityFromRequest(STRANGER, undefined, undefined),
      ),
    ).toBeNull();
  });

  test.each(['cancelled', 'definitively-refused'] as const)(
    'a %s key answers a closed 409 to its reader and rejects replay without exposing it to another caller',
    async (disposition) => {
      const { store, adapter, service, app, send, lookup } = station();
      const conversationId = `conversation:${disposition}`;
      const sent = await send(conversationId, 'initial-key');
      expect(sent.status, await sent.clone().text()).toBe(200);
      const { sessionId } = (
        (await sent.json()) as { data: { sessionId: string } }
      ).data;
      const clientTurnId = 'settled-key';
      expect(
        store
          .createTurnDeduplicator()
          .claim({ threadId: sessionId, clientTurnId }).kind,
      ).toBe('owner');
      const kernel = openSqliteKernelStorage({
        database: store['db'],
        tables: {
          turnDedup: STATION_TURN_DEDUP_KERNEL_TABLES.turnDedup,
          requestKeys: 'unused',
          inbox: 'unused',
        },
      });
      const context = { liveness: () => 'unknown' as const };
      const key = turnDedupKey(sessionId, clientTurnId);
      const read = kernel.executeSync({ type: 'turnDedup.read', key }, context);
      if (read.kind !== 'found' || !read.record.owner)
        throw new Error('Expected the actual Station claim owner.');
      const owner = read.record.owner;
      const at = (n: number) => new Date(n).toISOString();
      const intent = {
        invocationId: 'delivery-invocation',
        inputDigest: 'input',
        intentDigest: 'intent',
        bodyRef: 'retained-body',
        dedupKey: key,
      };
      expect(
        kernel.executeSync(
          {
            type: 'turnBoundary.create',
            boundaryId: key,
            threadId: sessionId,
            state: 'reserved',
            purpose: 'turn',
            owner,
            now: at(2),
          },
          context,
        ),
      ).toEqual({ kind: 'applied' });
      expect(
        kernel.executeSync(
          {
            type: 'turnBoundary.prepare',
            boundaryId: key,
            ownerId: owner.id,
            dedupOwnerId: owner.id,
            intent,
            now: at(3),
          },
          context,
        ),
      ).toEqual({ kind: 'applied' });
      if (disposition === 'definitively-refused')
        expect(
          kernel.executeSync(
            {
              type: 'turnBoundary.beginInvocation',
              boundaryId: key,
              ownerId: owner.id,
              dedupOwnerId: owner.id,
              intent,
              now: at(4),
            },
            context,
          ),
        ).toEqual({ kind: 'applied' });
      expect(
        kernel.executeSync(
          {
            type:
              disposition === 'cancelled'
                ? 'turnBoundary.cancelPrepared'
                : 'turnBoundary.recordDefinitiveRefusal',
            boundaryId: key,
            intent,
            boundary: {
              owner,
              createdAt: at(2),
              updatedAt: at(disposition === 'cancelled' ? 3 : 4),
            },
            dedup: {
              owner,
              createdAt: read.record.createdAt,
              updatedAt: at(3),
            },
            settlementId: 'delivery-settlement',
            now: at(5),
          },
          context,
        ),
      ).toEqual({ kind: 'applied' });
      const before = kernel.executeSync(
        { type: 'turnDedup.read', key },
        context,
      );
      const boundaryBefore = kernel.executeSync(
        { type: 'turnBoundary.list' },
        context,
      );
      const response = await app.request(
        `/api/orchestration/conversations/${encodeURIComponent(conversationId)}/turn-deliveries/${clientTurnId}`,
      );
      expect(response.status, await response.clone().text()).toBe(409);
      expect(await response.json()).toEqual({
        success: false,
        error: `This turn was ${disposition === 'cancelled' ? 'cancelled' : 'definitively refused'}. A new request requires a new turn key.`,
        code: 'client_turn_settled',
        disposition,
      });
      expect(await lookup(conversationId, clientTurnId, STRANGER)).toEqual({
        outcome: 'not-received',
        conversationId,
        clientTurnId,
      });
      await expect(
        service.dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: { threadId: sessionId, clientTurnId, input: 'retry' },
          },
          { userId: OWNER },
        ),
      ).rejects.toMatchObject({
        code: 'client_turn_settled',
        retryable: false,
        receipt: { status: 'rejected' },
      });
      expect(adapter.turns).toHaveLength(1);
      expect(
        kernel.executeSync({ type: 'turnDedup.read', key }, context),
      ).toEqual(before);
      expect(
        kernel.executeSync({ type: 'turnBoundary.list' }, context),
      ).toEqual(boundaryBefore);
    },
  );

  test('does not normalize an unrelated lookup error carrying a settlement-shaped code', async () => {
    const { service, app } = station();
    vi.spyOn(service, 'inspectTurnDelivery').mockImplementation(() => {
      throw Object.assign(new Error('Unexpected storage failure'), {
        code: 'client_turn_settled',
        disposition: 'cancelled',
      });
    });
    const response = await app.request(
      '/api/orchestration/conversations/c/turn-deliveries/k',
    );
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Internal Server Error');
  });

  test('#3567: the public SDK recovers a lost response key, replays once and refuses changed input', async () => {
    const { adapter, app } = station();
    const lost = Object.freeze(
      new TypeError('The accepted response was lost.'),
    );
    let loseResponse = true;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (request, init) => {
        const response = await app.request(
          request instanceof Request ? request : String(request),
          init,
        );
        if (loseResponse) {
          loseResponse = false;
          throw lost;
        }
        return response;
      }),
    );
    try {
      const input = {
        conversationId: 'conversation:sdk-key',
        message: 'Original input',
        target: { agent: AGENT },
      };
      const caught = await sendExecutionMessage(
        'http://delivery.station',
        input,
      ).catch((error: unknown) => error);
      expect(caught).toBe(lost);
      expect(adapter.turns).toHaveLength(1);
      const clientTurnId = sentTurnKey(caught);
      expect(clientTurnId).toEqual(expect.any(String));
      if (!clientTurnId)
        throw new Error('The SDK did not retain its chosen key');
      const replay = await sendExecutionMessage('http://delivery.station', {
        ...input,
        clientTurnId,
      });
      expect(replay).toMatchObject({
        clientTurnId,
        providerTurnId: 'delivery-turn-1',
      });
      expect(adapter.turns).toHaveLength(1);
      await expect(
        sendExecutionMessage('http://delivery.station', {
          ...input,
          clientTurnId,
          message: 'Changed input',
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: 'client_turn_input_conflict',
      });
      expect(adapter.turns).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test.each([
    '/chat',
    '/chat/background',
    '/chat/delegated',
    '/chat/:conversationId/continue',
  ])('#3567: %s refuses changed input under the same key', async (route) => {
    const { adapter, app, send } = station();
    const conversationId = `conversation:route-${route.replaceAll('/', '-')}`;
    if (route.includes(':conversationId')) {
      const initial = await send(conversationId, 'initial-key', 'initial');
      expect(initial.status, await initial.clone().text()).toBe(200);
    }
    const path = route.replace(
      ':conversationId',
      encodeURIComponent(conversationId),
    );
    const delegation = {
      mode: 'isolated-child',
      depth: 1,
      maxDepth: 2,
      parentAgentSlug: 'parent',
      rootAgentSlug: 'root',
    };
    const body = {
      conversationId,
      clientTurnId: 'route-key',
      message: 'A',
      target: { environment: { kind: 'current' }, agent: AGENT },
      ...(route === '/chat/delegated' ? { delegation } : {}),
    };
    const request = (message: string) =>
      app.request(`/api/orchestration${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, message }),
      });
    const before = adapter.turns.length;
    const first = await request('A');
    expect(first.status, await first.clone().text()).toBe(200);
    expect(adapter.turns).toHaveLength(before + 1);
    const changed = await request('B');
    expect(changed.status, await changed.clone().text()).toBe(409);
    expect(await changed.json()).toMatchObject({
      code: 'client_turn_input_conflict',
    });
    expect(adapter.turns).toHaveLength(before + 1);
  });

  test('#3567: concurrent changed intent conflicts while identical intent joins the one adapter invocation', async () => {
    const { adapter, send } = station();
    let release!: () => void;
    adapter.turnGate = new Promise((resolve) => {
      release = resolve;
    });
    const first = send('conversation:concurrent-digest', 'K', 'A');
    let identical: Response | Promise<Response> | undefined;
    try {
      await eventually(() => expect(adapter.turns).toHaveLength(1));
      const changed = await send('conversation:concurrent-digest', 'K', 'B');
      expect(changed.status, await changed.clone().text()).toBe(409);
      expect(await changed.json()).toMatchObject({
        success: false,
        code: 'client_turn_input_conflict',
      });
      identical = send('conversation:concurrent-digest', 'K', 'A');
      expect(adapter.turns).toHaveLength(1);
    } finally {
      release();
    }
    const accepted = (await (await first).json()) as {
      data: { providerTurnId: string };
    };
    if (!identical) throw new Error('identical request was not submitted');
    const replay = await identical;
    expect(replay.status, await replay.clone().text()).toBe(200);
    expect(await replay.json()).toMatchObject({
      success: true,
      data: { providerTurnId: accepted.data.providerTurnId },
    });
    expect(adapter.turns).toHaveLength(1);
  });

  test('answers received while the session start is held open, then started once the engine has the turn; a same-key resend sends nothing', async () => {
    const { adapter, send, lookup } = station();
    let release!: () => void;
    adapter.startGate = new Promise((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) =>
      adapter.startEntered.push(resolve),
    );
    expect(await lookup('conversation:a', 'key-a')).toEqual({
      outcome: 'not-received',
      conversationId: 'conversation:a',
      clientTurnId: 'key-a',
    });
    const pending = send('conversation:a', 'key-a');
    await entered;
    expect(await lookup('conversation:a', 'key-a')).toEqual({
      outcome: 'received',
      conversationId: 'conversation:a',
      clientTurnId: 'key-a',
    });
    // Another caller cannot tell this request from one never made.
    expect(await lookup('conversation:a', 'key-a', STRANGER)).toEqual({
      outcome: 'not-received',
      conversationId: 'conversation:a',
      clientTurnId: 'key-a',
    });
    release();
    const sent = await pending;
    expect(sent.status, await sent.clone().text()).toBe(200);
    const receipt = (await sent.json()) as {
      data: { sessionId: string; providerTurnId: string };
    };
    expect(await lookup('conversation:a', 'key-a')).toEqual({
      outcome: 'started',
      conversationId: 'conversation:a',
      clientTurnId: 'key-a',
      sessionId: receipt.data.sessionId,
      turnId: receipt.data.providerTurnId,
    });
    expect(await lookup('conversation:a', 'key-a', STRANGER)).toEqual({
      outcome: 'not-received',
      conversationId: 'conversation:a',
      clientTurnId: 'key-a',
    });
    expect(adapter.turns).toHaveLength(1);

    // The reconciler's rule: a key the lookup calls started is never sent
    // again; a resend with the SAME key is answered with the same turn.
    const resend = await send('conversation:a', 'key-a');
    expect(resend.status).toBe(200);
    expect(
      ((await resend.json()) as { data: { providerTurnId: string } }).data
        .providerTurnId,
    ).toBe(receipt.data.providerTurnId);
    expect(adapter.turns).toHaveLength(1);
  });

  test.each(['acknowledged', 'lost-ack'] as const)(
    'a definitive refusal retains its settlement and input with %s, while a new key can start work',
    async (acknowledgement) => {
      const { adapter, send, app, root } = station();
      adapter.nextTurn = 'refuse';
      let lostAck = false;
      const originalExec = DatabaseSync.prototype.exec;
      const spy =
        acknowledgement === 'lost-ack'
          ? vi.spyOn(DatabaseSync.prototype, 'exec')
          : undefined;
      spy?.mockImplementation(function (this: DatabaseSync, sql: string) {
        originalExec.call(this, sql);
        if (
          !lostAck &&
          sql.trim().toUpperCase() === 'COMMIT' &&
          this.prepare(
            "SELECT name FROM sqlite_master WHERE name = 'orchestration_turn_boundaries'",
          ).get() &&
          this.prepare(
            "SELECT boundary_id FROM orchestration_turn_boundaries WHERE state = 'settled'",
          ).get()
        ) {
          lostAck = true;
          throw new Error('Settlement committed; acknowledgement lost.');
        }
      });
      let refused: Response;
      try {
        refused = await send('conversation:refused', 'key-refused');
      } finally {
        spy?.mockRestore();
      }
      expect(lostAck).toBe(acknowledgement === 'lost-ack');
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(await refused.json()).toMatchObject(
        acknowledgement === 'lost-ack'
          ? {
              kind: 'indeterminate',
              retryable: false,
              failurePhase: 'indeterminate',
            }
          : {
              kind: 'busy',
              retryable: true,
              failurePhase: 'refused',
            },
      );
      const inspection = await app.request(
        '/api/orchestration/conversations/conversation%3Arefused/turn-deliveries/key-refused',
      );
      expect(inspection.status, await inspection.clone().text()).toBe(409);
      expect(await inspection.json()).toMatchObject({
        success: false,
        code: 'client_turn_settled',
        disposition: 'definitively-refused',
      });
      const repeated = await send('conversation:refused', 'key-refused');
      expect(repeated.status).toBeGreaterThanOrEqual(400);
      expect(adapter.turns).toHaveLength(0);
      const db = new DatabaseSync(join(root, 'orchestration.sqlite'), {
        readOnly: true,
      });
      let retainedAudit: unknown;
      try {
        const audit = db
          .prepare(
            'SELECT state, prepared_settlement FROM orchestration_turn_boundaries WHERE state = ? ',
          )
          .get('settled');
        expect(audit?.state).toBe('settled');
        retainedAudit = audit?.prepared_settlement;
        expect(JSON.parse(String(audit?.prepared_settlement))).toMatchObject({
          disposition: 'definitively-refused',
        });
        expect(
          db
            .prepare(
              'SELECT COUNT(*) AS count FROM orchestration_prepared_turns',
            )
            .get()?.count,
        ).toBe(1);
      } finally {
        db.close();
      }
      const next = await send('conversation:refused', 'key-new-request');
      expect(next.status, await next.clone().text()).toBe(200);
      expect(adapter.turns).toHaveLength(1);
      const reopened = new DatabaseSync(join(root, 'orchestration.sqlite'), {
        readOnly: true,
      });
      try {
        expect(
          reopened
            .prepare(
              "SELECT prepared_settlement FROM orchestration_turn_boundaries WHERE state = 'settled'",
            )
            .get()?.prepared_settlement,
        ).toBe(retainedAudit);
      } finally {
        reopened.close();
      }
    },
  );

  test('a failed boundary settlement write rolls back the linked dedup audit and retains the effect fence', async () => {
    const { adapter, send, root, lookup } = station();
    const db = new DatabaseSync(join(root, 'orchestration.sqlite'));
    try {
      db.exec(`CREATE TRIGGER abort_host_refusal BEFORE UPDATE OF state ON orchestration_turn_boundaries
        WHEN NEW.state = 'settled' BEGIN SELECT RAISE(ABORT, 'host refusal write aborted'); END`);
      adapter.nextTurn = 'refuse';
      const refused = await send(
        'conversation:refusal-abort',
        'key-refusal-abort',
      );
      expect(refused.status).toBe(409);
      expect(
        await lookup('conversation:refusal-abort', 'key-refusal-abort'),
      ).toMatchObject({
        outcome: 'indeterminate',
      });
      expect(adapter.turns).toHaveLength(0);
      expect(
        db
          .prepare(
            'SELECT state, prepared_settlement FROM orchestration_turn_boundaries',
          )
          .get(),
      ).toMatchObject({
        state: 'invoking',
        prepared_settlement: null,
      });
      const dedup = db
        .prepare('SELECT owner_json, value FROM orchestration_turn_dedup')
        .get();
      expect(dedup?.value).toBeNull();
      const owner = JSON.parse(String(dedup?.owner_json));
      expect(owner.invocation).toBe('begun');
      expect(owner).not.toHaveProperty('settlement');
      expect(
        db
          .prepare('SELECT COUNT(*) AS count FROM orchestration_prepared_turns')
          .get()?.count,
      ).toBe(1);
    } finally {
      db.close();
    }
  });

  test.each([
    {
      label: 'boundary owner',
      sql: 'UPDATE orchestration_turn_boundaries SET owner_pid = owner_pid + 1 WHERE boundary_id = NEW.boundary_id;',
    },
    {
      label: 'dedup owner',
      sql: "UPDATE orchestration_turn_dedup SET owner_json = json_set(owner_json, '$.pid', json_extract(owner_json, '$.pid') + 1) WHERE dedup_key = NEW.dedup_key;",
    },
    {
      label: 'boundary update revision',
      sql: "UPDATE orchestration_turn_boundaries SET updated_at = '2099-01-01T00:00:00.000Z' WHERE boundary_id = NEW.boundary_id;",
    },
    {
      label: 'boundary creation revision',
      sql: "UPDATE orchestration_turn_boundaries SET created_at = '2000-01-01T00:00:00.000Z' WHERE boundary_id = NEW.boundary_id;",
    },
    {
      label: 'dedup preparation revision',
      sql: "UPDATE orchestration_turn_dedup SET owner_json = json_set(owner_json, '$.preparedUpdatedAt', '2099-01-01T00:00:00.000Z') WHERE dedup_key = NEW.dedup_key;",
    },
    {
      label: 'dedup creation revision',
      sql: 'UPDATE orchestration_turn_dedup SET created_at = created_at + 1 WHERE dedup_key = NEW.dedup_key;',
    },
  ])(
    'a definitive refusal cannot settle a changed private $label',
    async ({ sql }) => {
      const { adapter, send, root, lookup } = station();
      const db = new DatabaseSync(join(root, 'orchestration.sqlite'));
      try {
        db.exec(`CREATE TRIGGER change_refusal_owner AFTER UPDATE OF state ON orchestration_turn_boundaries
          WHEN NEW.state = 'invoking' BEGIN
          ${sql}
          END`);
        adapter.nextTurn = 'refuse';
        const refused = await send(
          'conversation:changed-owner',
          'key-changed-owner',
        );
        expect(refused.status, await refused.clone().text()).toBe(409);
        expect(
          await lookup('conversation:changed-owner', 'key-changed-owner'),
        ).toMatchObject({
          outcome: 'indeterminate',
        });
        expect(adapter.turns).toHaveLength(0);
        expect(
          db
            .prepare(
              'SELECT state, prepared_settlement FROM orchestration_turn_boundaries',
            )
            .get(),
        ).toMatchObject({
          state: 'invoking',
          prepared_settlement: null,
        });
        const row = db
          .prepare('SELECT owner_json FROM orchestration_turn_dedup')
          .get();
        expect(JSON.parse(String(row?.owner_json))).not.toHaveProperty(
          'settlement',
        );
      } finally {
        db.close();
      }
    },
  );

  test('a send that failed after the engine may have taken it is indeterminate while this Station lives, never received', async () => {
    const { adapter, send, lookup } = station();
    adapter.nextTurn = 'fail';
    const failed = await send('conversation:failed', 'key-failed');
    expect(failed.status).toBe(409);
    expect(await lookup('conversation:failed', 'key-failed')).toEqual({
      outcome: 'indeterminate',
      conversationId: 'conversation:failed',
      clientTurnId: 'key-failed',
    });
    expect(adapter.turns).toHaveLength(0);
  });

  test('stamps the send key on the turn.started that send produced', async () => {
    const { store, adapter, send } = station();
    const sent = await send('conversation:stamp', 'key-stamp');
    const responseBody = await sent.clone().text();
    const { sessionId } = (
      (await sent.json()) as { data: { sessionId: string } }
    ).data;
    let lastImage: string | undefined;
    await eventually(() => {
      const request = adapter.turns[0];
      const started = store
        .listEvents(sessionId)
        .map((row) => row.payload)
        .find((event) => event.method === 'turn.started');
      const image = JSON.stringify({
        scenario: 'original-key-stamp-positive',
        status: sent.status,
        responseBody,
        producerCount: adapter.turns.length,
        request: request ?? null,
        started: started ?? null,
      });
      if (image !== lastImage) {
        lastImage = image;
        process.stdout.write(
          `\n<<<STATION_DELIVERY_ATTRIBUTION_JSON_BEGIN>>>\n${image}\n<<<STATION_DELIVERY_ATTRIBUTION_JSON_END>>>\n`,
        );
      }
      expect(sent.status, responseBody).toBe(200);
      expect(adapter.turns).toHaveLength(1);
      expect(typeof request?.invocationId).toBe('string');
      expect(request?.invocationId).not.toBe('');
      expect(started).toMatchObject({ invocationId: request?.invocationId });
      expect(started).toMatchObject({ clientTurnId: 'key-stamp' });
    });
  });

  test('keeps a deliberately raw producer start unscoped despite its captured send invocation', async () => {
    const { store, adapter, send } = station();
    adapter.emitInvocation = false;
    let releaseTurn!: () => void;
    adapter.turnGate = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    const pending = send('conversation:raw-stamp', 'key-raw-stamp');
    let lastEntryImage: string | undefined;
    try {
      await eventually(() => {
        const image = JSON.stringify({
          scenario: 'raw-producer-entry',
          currentEmitInvocation: adapter.emitInvocation,
          producerCount: adapter.turns.length,
          request: adapter.turns[0] ?? null,
        });
        if (image !== lastEntryImage) {
          lastEntryImage = image;
          process.stdout.write(
            `\n<<<STATION_DELIVERY_ATTRIBUTION_JSON_BEGIN>>>\n${image}\n<<<STATION_DELIVERY_ATTRIBUTION_JSON_END>>>\n`,
          );
        }
        expect(adapter.turns).toHaveLength(1);
      });
      adapter.emitInvocation = true;
    } finally {
      releaseTurn();
    }
    const sent = await pending;
    const responseBody = await sent.clone().text();
    const { sessionId } = (
      (await sent.json()) as { data: { sessionId: string } }
    ).data;
    let lastImage: string | undefined;
    await eventually(() => {
      const request = adapter.turns[0];
      const started = store
        .listEvents(sessionId)
        .map((row) => row.payload)
        .find((event) => event.method === 'turn.started');
      const image = JSON.stringify({
        scenario: 'raw-producer-stored-start',
        status: sent.status,
        responseBody,
        currentEmitInvocation: adapter.emitInvocation,
        producerCount: adapter.turns.length,
        request: request ?? null,
        started: started ?? null,
      });
      if (image !== lastImage) {
        lastImage = image;
        process.stdout.write(
          `\n<<<STATION_DELIVERY_ATTRIBUTION_JSON_BEGIN>>>\n${image}\n<<<STATION_DELIVERY_ATTRIBUTION_JSON_END>>>\n`,
        );
      }
      expect(sent.status, responseBody).toBe(200);
      expect(adapter.turns).toHaveLength(1);
      expect(typeof request?.invocationId).toBe('string');
      expect(request?.invocationId).not.toBe('');
      expect(started).toBeDefined();
      expect(started).not.toHaveProperty('invocationId');
      expect(started).not.toHaveProperty('clientTurnId');
    });
  });

  test('a claim whose owner died after it began invoking answers indeterminate, and a resend sends nothing', async () => {
    const first = station();
    const sent = await first.send('conversation:dead', 'key-first');
    expect(sent.status).toBe(200);
    const { sessionId } = (
      (await sent.json()) as { data: { sessionId: string } }
    ).data;
    // This process's ledger owns a claim it began invoking, then "dies".
    const owner = first.store
      .createTurnDeduplicator()
      .claim({ threadId: sessionId, clientTurnId: 'key-dead' });
    if (owner.kind !== 'owner') throw new Error('expected owner');
    owner.claim.beginInvocation();
    // And one that never began (died before invoking).
    const unstarted = first.store
      .createTurnDeduplicator()
      .claim({ threadId: sessionId, clientTurnId: 'key-unstarted' });
    expect(unstarted.kind).toBe('owner');
    expect(await first.lookup('conversation:dead', 'key-dead')).toMatchObject({
      outcome: 'received',
    });
    stores.splice(stores.indexOf(first.store), 1);
    first.store.close();

    const restarted = station({ root: first.root, deadOwners: true });
    expect(await restarted.lookup('conversation:dead', 'key-dead')).toEqual({
      outcome: 'indeterminate',
      conversationId: 'conversation:dead',
      clientTurnId: 'key-dead',
    });
    expect(
      await restarted.lookup('conversation:dead', 'key-unstarted'),
    ).toMatchObject({ outcome: 'not-received' });
    // The lookup is read-only: it neither reclaimed nor settled anything.
    expect(
      await restarted.lookup('conversation:dead', 'key-dead'),
    ).toMatchObject({ outcome: 'indeterminate' });
    const resend = await restarted.send('conversation:dead', 'key-dead');
    expect(resend.status).toBe(409);
    expect(restarted.adapter.turns).toHaveLength(0);
  });

  // Investigation: a first send whose Station died while its session was
  // starting. The lookup says not-received (the request record died with the
  // process and no turn was ever claimed), so the client replays the SAME
  // key. What happens next is pinned as observed: the dead owner's session-
  // start boundary still fences the conversation, so the replay is refused
  // before any provider call — no duplicate, and nothing delivered. Without
  // a startup recovery pass in this harness, whether production's recovery
  // sweep clears that fence (and the replay then delivers) is not shown here.
  test('Station dies mid-session-start: a same-key replay never makes a second turn', async () => {
    const first = station();
    first.adapter.startGate = new Promise(() => {
      // Never released: this Station "dies" holding the start open.
    });
    const entered = new Promise<void>((resolve) =>
      first.adapter.startEntered.push(resolve),
    );
    void first.send('conversation:crash', 'key-crash');
    await entered;
    expect(await first.lookup('conversation:crash', 'key-crash')).toMatchObject(
      {
        outcome: 'received',
      },
    );
    stores.splice(stores.indexOf(first.store), 1);
    first.store.close();

    const restarted = station({ root: first.root, deadOwners: true });
    expect(
      await restarted.lookup('conversation:crash', 'key-crash'),
    ).toMatchObject({ outcome: 'not-received' });
    const replay = await restarted.send('conversation:crash', 'key-crash');
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({
      code: 'session_start_held',
      error:
        "Station couldn't confirm that this chat's agent stopped after it failed to start. Your message wasn't sent.",
    });
    expect(first.adapter.turns).toHaveLength(0);
    expect(restarted.adapter.turns).toHaveLength(0);
    // Still nothing claimed: the client shows not-sent, and a Retry reuses
    // the same key.
    expect(
      await restarted.lookup('conversation:crash', 'key-crash'),
    ).toMatchObject({ outcome: 'not-received' });
  });

  test('an evicted key answers expired', async () => {
    const { send, lookup, adapter, store } = station({ maxEntries: 1 });
    const first = await send('conversation:evict', 'key-old');
    expect(first.status).toBe(200);
    const sessionId = ((await first.json()) as { data: { sessionId: string } })
      .data.sessionId;
    store['db']
      .prepare(
        'UPDATE orchestration_turn_dedup SET resolved_at = ? WHERE dedup_key = ?',
      )
      .run(
        Date.now() - 8 * 24 * 60 * 60 * 1000,
        turnDedupKey(sessionId, 'key-old'),
      );
    await eventually(async () => {
      expect((await send('conversation:evict', 'key-new')).status).toBe(200);
    });
    expect(await lookup('conversation:evict', 'key-old')).toEqual({
      outcome: 'expired',
      conversationId: 'conversation:evict',
      clientTurnId: 'key-old',
    });
    expect(await lookup('conversation:evict', 'key-new')).toMatchObject({
      outcome: 'started',
    });
    expect(adapter.turns).toHaveLength(2);
  });

  test('a conversation whose Project runs on another Environment answers unknown, never not-received', async () => {
    const app = new Hono();
    app.route(
      '/api/orchestration',
      createOrchestrationRoutes(
        {
          // A conversation with Sessions here, whose ledger holds nothing for
          // the key, as for one with none.
          inspectTurnDelivery: (conversationId: string) =>
            conversationId === 'local-history'
              ? { outcome: 'not-received' }
              : null,
        } as never,
        {
          eventBus: new EventBus(),
          logger: { debug: vi.fn() },
          getUserId: () => OWNER,
          projectDefaultEnvironment: (slug: string) =>
            slug === 'remote-project'
              ? { kind: 'saved' as const, id: 'peer-station' }
              : { kind: 'current' as const },
        } as never,
      ),
    );
    const ask = async (query: string) =>
      (
        (await (
          await app.request(
            `/api/orchestration/conversations/c/turn-deliveries/k${query}`,
          )
        ).json()) as { data: TurnDeliveryInspection }
      ).data.outcome;
    expect(await ask('?projectSlug=remote-project')).toBe('unknown');
    expect(
      (
        (await (
          await app.request(
            '/api/orchestration/conversations/local-history/turn-deliveries/k?projectSlug=remote-project',
          )
        ).json()) as { data: TurnDeliveryInspection }
      ).data.outcome,
    ).toBe('unknown');
    expect(await ask('?projectSlug=local-project')).toBe('not-received');
    expect(await ask('')).toBe('not-received');
  });

  test('refuses an over-long key rather than truncating it', async () => {
    const app = new Hono();
    app.route(
      '/api/orchestration',
      createOrchestrationRoutes({ inspectTurnDelivery: vi.fn() } as never, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
      }),
    );
    const response = await app.request(
      `/api/orchestration/conversations/c/turn-deliveries/${'k'.repeat(201)}`,
    );
    expect(response.status).toBe(400);
  });

  test('is on no Station Control tool route: an agent cannot probe deliveries', () => {
    expect(
      authorizeStationControlRequest(
        'GET',
        '/api/orchestration/conversations/c/turn-deliveries/k',
        {} as never,
      ),
    ).toMatchObject({ code: 'station_control_route_unmapped' });
  });
});
