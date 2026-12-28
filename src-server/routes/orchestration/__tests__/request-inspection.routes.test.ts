import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { ATTENTION_REQUEST_MAX_BYTES } from '@kontourai/station-contracts/attention';
import type { RequestOpenedEvent } from '@kontourai/station-contracts/runtime-events';
import {
  parseHostedTenantRegistry,
  parseTenantExecutionContext,
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { testUsesOwnerIds } from '../../../__test-utils__/station-owner.js';
import type { ProviderAdapterShape } from '../../../providers/adapter-shape.js';
import { executeForegroundMessage } from '../../../services/execution-target/execution-target-execution.js';
import { computeAllowedApprovalDecisions } from '../../../services/orchestration/approval-choices';
import { EventBus } from '../../../services/orchestration/event-bus';
import { EventStore } from '../../../services/orchestration/event-store';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service';
import {
  createManualSessionTransitionEvent,
  projectSessionLifecycle,
} from '../../../services/orchestration/session-lifecycle-service';
import { createOrchestrationRoutes } from '../orchestration';

const NOW = '2026-09-04T00:00:00.000Z';
// The test's user stands for the Station's owner.
testUsesOwnerIds('owner');
const REFERENCE = {
  threadId: 'session-a',
  requestId: 'request-a',
  requestEventId: 'opened-a',
};
function opened(eventId = 'opened-a'): RequestOpenedEvent {
  return {
    eventId,
    threadId: 'session-a',
    provider: 'claude',
    requestId: 'request-a',
    method: 'request.opened',
    requestType: 'permission',
    title: 'Run fixture tool',
    createdAt: NOW,
    payload: {
      toolName: 'fixture',
      toolInput: { apiKey: 'secret-value-must-not-appear', query: 'fixture' },
    },
  };
}
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture(
  hosted = false,
  initialRequestType: 'permission' | 'input' = 'permission',
) {
  const directory = mkdtempSync(join(tmpdir(), 'station-exact-request-'));
  const store = new EventStore(join(directory, 'events.sqlite'));
  const adapter = new GateTestAdapter();
  const respond = vi
    .spyOn(adapter, 'respondToRequest')
    .mockResolvedValue(undefined);
  const hasSession = vi.spyOn(adapter, 'hasSession').mockResolvedValue(true);
  let providerAvailable = true;
  const registry = createGateTestRegistry(adapter);
  const service = new OrchestrationService({
    adapterRegistry: {
      ...registry,
      get: (provider) =>
        providerAvailable ? registry.get(provider) : undefined,
      list: () => (providerAvailable ? [adapter] : []),
    },
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
    ...(hosted
      ? {
          requireTenantExecutionContext: () => true,
          validateRecoveredTenantExecutionContext: (value: unknown) => {
            const parsed = parseTenantExecutionContext(value);
            return parsed && ['alpha', 'bravo'].includes(parsed.tenantId)
              ? parsed
              : undefined;
          },
        }
      : {}),
  });
  service.initialize();
  await awaitSessionAttachmentSettled(service);
  store.upsertSession({
    provider: 'claude',
    threadId: 'session-a',
    status: 'ready',
    createdAt: NOW,
    updatedAt: NOW,
    ...(hosted
      ? {
          tenantExecutionContext: {
            tenantId: tenantId('alpha'),
            source: 'session' as const,
          },
        }
      : {}),
  });
  store.appendEvent({
    eventId: 'configured-a',
    provider: 'claude',
    threadId: 'session-a',
    method: 'session.configured',
    sessionId: 'session-a',
    createdAt: NOW,
    metadata: { userId: 'owner' },
  });
  store.appendEvent({ ...opened(), requestType: initialRequestType });
  let user = 'owner';
  let principalCurrent = true;
  const app = createOrchestrationRoutes(service, {
    eventBus: new EventBus(),
    logger: { debug: vi.fn() },
    getUserId: () => user,
    isRequestPrincipalCurrent: () => principalCurrent,
  });
  cleanups.push(async () => {
    await service.shutdown();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    store,
    service,
    adapter,
    respond,
    hasSession,
    app,
    setUser: (value: string) => {
      user = value;
    },
    revoke: () => {
      principalCurrent = false;
    },
    removeProvider: () => {
      providerAvailable = false;
    },
  };
}
function respondRequest(
  app: Awaited<ReturnType<typeof fixture>>['app'],
  expected = 'opened-a',
) {
  return app.request('/commands', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'respondToRequest',
      threadId: 'session-a',
      requestId: 'request-a',
      expectedRequestEventId: expected,
      decision: 'accept',
    }),
  });
}
const READ = '/sessions/session-a/requests/request-a?eventId=opened-a';

describe('exact attention request route and immediate response guard', () => {
  test('input reply context binds the current question and declared transport capabilities', async () => {
    const f = await fixture();
    f.adapter.metadata.capabilities = [
      'agent-runtime',
      'file-input',
      'image-input',
    ];
    f.store.appendEvent({
      eventId: 'input-config',
      provider: 'claude',
      threadId: 'session-a',
      method: 'session.configured',
      sessionId: 'session-a',
      createdAt: NOW,
      metadata: {
        userId: 'owner',
        agentSlug: 'agent-a',
        conversationId: 'conversation-a',
        environmentId: 'environment-a',
      },
    });
    f.store.appendEvent({
      ...opened('input-a'),
      requestType: 'input',
      title: 'Attach the result',
    });
    const path = '/sessions/session-a/input-requests/request-a?eventId=input-a';
    const response = await f.app.request(path);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: {
        state: 'open',
        agentId: 'agent-a',
        conversationId: 'conversation-a',
        capabilities: ['file-input', 'image-input'],
        reference: { ...REFERENCE, requestEventId: 'input-a' },
      },
    });
    f.setUser('another-owner');
    expect(await (await f.app.request(path)).json()).toMatchObject({
      data: { state: 'unavailable' },
    });
    f.setUser('owner');
    f.store.appendEvent({ ...opened('input-b'), requestType: 'input' });
    expect(await (await f.app.request(path)).json()).toMatchObject({
      data: { state: 'unavailable' },
    });
    f.revoke();
    expect((await f.app.request(path)).status).toBe(404);
  });

  test.each([false, true])(
    'input reply retains its persisted execution override and rejects retargeting (explicit=%s)',
    async (explicit) => {
      const f = await fixture(false, 'input');
      const fingerprint = `sha256:${'a'.repeat(64)}`;
      f.store.appendEvent({
        eventId: 'override-started',
        provider: 'claude',
        threadId: 'session-a',
        sessionId: 'session-a',
        method: 'session.started',
        createdAt: NOW,
        metadata: {
          userId: 'owner',
          agentId: 'agent-a',
          agentSlug: 'agent-a',
          conversationId: 'session-a',
          environmentId: 'environment-a',
          connectionId: 'claude-override',
          executionAgentId: 'claude-override',
          expectedDefinitionFingerprint: fingerprint,
        },
      });
      f.store.appendEvent({ ...opened('input-a'), requestType: 'input' });
      const authority = sessionReadAuthorityFromRequest(
        'owner',
        undefined,
        undefined,
      );
      const sendTurn = vi.spyOn(f.adapter, 'sendTurn');
      const startSession = vi.fn(async () => {
        throw new Error('Input reply must not start a new session');
      });
      const app = createOrchestrationRoutes(f.service, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => 'owner',
        isRequestPrincipalCurrent: () => true,
        executeForegroundMessage: (input) =>
          executeForegroundMessage(input, {
            resolveEnvironmentAccess: async () => ({
              apiBase: 'http://current.station',
              environmentId: 'environment-a',
              environmentName: 'Current',
              kind: 'current',
            }),
            getAgent: async (_access, id) => ({
              slug: id,
              available: true,
              definitionFingerprint: fingerprint,
              executionDefault: id === 'claude-override',
              execution: {
                agentConnectionId: engineConnectionId(
                  id === 'agent-a' ? 'profile-default' : id,
                ),
              },
            }),
            getConnection: async (_access, id) => ({
              id,
              name: id,
              kind: 'agent',
              type: 'claude',
              enabled: true,
              status: 'ready',
              capabilities: ['agent-runtime'],
              prerequisites: [],
              config: { provider: 'claude' },
            }),
            getProject: async () => undefined,
            getProviderAdapter: (provider) =>
              f.service.getProviderAdapter(provider),
            readInitialConversationContext: async () => undefined,
            readSessionBinding: async () => {
              const event = f.store.latestEventByMethod(
                'session-a',
                'session.started',
              )?.payload;
              if (event?.method !== 'session.started')
                throw new Error('Missing persisted start');
              const metadata = event.metadata;
              if (
                typeof metadata?.agentId !== 'string' ||
                typeof metadata.environmentId !== 'string' ||
                typeof metadata.connectionId !== 'string' ||
                typeof metadata.executionAgentId !== 'string'
              )
                throw new Error('Missing execution binding');
              return {
                agentId: metadata.agentId,
                environmentId: metadata.environmentId,
                connectionId: metadata.connectionId,
                executionAgentId: metadata.executionAgentId,
                userId: 'owner',
              };
            },
            resolveConversationSession: async (
              _access,
              conversationId,
              requested,
            ) =>
              f.service.resolveConversationContinuation(
                conversationId,
                authority,
                requested,
              ),
            startSession,
            sendTurn: async (_access, turn) => {
              const result = await f.service.dispatchWithReceipt(
                { type: 'sendTurn', input: turn },
                { userId: 'owner' },
              );
              if (!result.result || !('turnId' in result.result))
                throw new Error('Missing turn acceptance');
              return { turnId: result.result.turnId };
            },
          }),
      });
      const target = {
        kind: 'agent-execution-override',
        agent: 'agent-a',
        executionAgent: 'claude-override',
        expectedDefinitionFingerprint: fingerprint,
      };
      const body = {
        message: 'The requested answer',
        conversationId: 'session-a',
        clientTurnId: 'input-answer',
        expectedInputRequest: { ...REFERENCE, requestEventId: 'input-a' },
        target: {
          environment: { kind: 'current' },
          agent: explicit ? target : 'agent-a',
        },
      };
      const post = (value: unknown) =>
        app.request('/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(value),
        });
      expect(
        (
          await post({
            ...body,
            target: {
              ...body.target,
              agent: { ...target, executionAgent: 'different-engine' },
            },
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await post({
            ...body,
            target: { ...body.target, model: { override: 'different-model' } },
          })
        ).status,
      ).toBe(409);
      expect(sendTurn).not.toHaveBeenCalled();
      const response = await post(body);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toMatchObject({
        data: {
          sessionId: 'session-a',
          resolution: {
            agentId: 'agent-a',
            executionAgentId: 'claude-override',
          },
        },
      });
      expect(sendTurn).toHaveBeenCalledOnce();
      expect(sendTurn.mock.calls[0][0]).toMatchObject({
        threadId: 'session-a',
        input: 'The requested answer',
      });
      expect(sendTurn.mock.calls[0][0]).not.toHaveProperty(
        'expectedInputRequest',
      );
      expect(startSession).not.toHaveBeenCalled();
    },
  );

  test.each([false, true])(
    'retained input-request preparation keeps its owned guard when caller removal=%s',
    async (removeCallerGuard) => {
      const f = await fixture(false, 'input');
      let reached!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const adapter: ProviderAdapterShape = f.adapter;
      adapter.whenSessionReady = () => {
        reached();
        return held;
      };
      const send = vi.spyOn(f.adapter, 'sendTurn');
      const input = {
        threadId: 'session-a',
        input: 'The requested answer',
        clientTurnId: 'owned-request-guard',
        expectedInputRequest: { ...REFERENCE },
      };
      const pending = f.service.dispatch(
        { type: 'sendTurn', input },
        { userId: 'owner' },
      );
      try {
        await entered;
        if (removeCallerGuard)
          Reflect.deleteProperty(input, 'expectedInputRequest');
      } finally {
        release();
      }
      await expect(pending).resolves.toMatchObject({ threadId: 'session-a' });
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0][0]).not.toHaveProperty('expectedInputRequest');
      const retained = f.store['db']
        .prepare(
          'SELECT envelope_json FROM orchestration_prepared_turns WHERE client_turn_id = ?',
        )
        .get(input.clientTurnId);
      expect(
        retained,
        'the actual preparation must commit its retrievable envelope',
      ).toBeDefined();
      if (
        typeof retained !== 'object' ||
        retained === null ||
        !('envelope_json' in retained) ||
        typeof retained.envelope_json !== 'string'
      )
        throw new Error('Expected the actual retained prepared envelope.');
      const envelope = JSON.parse(retained.envelope_json);
      expect(envelope.resumeGuard.requiresFreshCompanions).toBe(true);
    },
  );

  test('sendTurn carries files for the exact open input and strips the guard from provider input', async () => {
    const f = await fixture();
    f.adapter.metadata.capabilities = ['agent-runtime', 'file-input'];
    f.store.appendEvent({ ...opened('input-a'), requestType: 'input' });
    const send = vi.spyOn(f.adapter, 'sendTurn');
    await f.service.dispatch(
      {
        type: 'sendTurn',
        input: {
          threadId: 'session-a',
          input: '',
          expectedInputRequest: { ...REFERENCE, requestEventId: 'input-a' },
          attachments: [
            {
              kind: 'file',
              name: 'answer.txt',
              mimeType: 'text/plain',
              size: 2,
              dataUrl: 'data:text/plain;base64,aGk=',
            },
          ],
        },
      },
      { userId: 'owner' },
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].attachments?.[0].name).toBe('answer.txt');
    expect(send.mock.calls[0][0]).not.toHaveProperty('expectedInputRequest');
  });

  test('sendTurn refuses a resolved input reference before the adapter receives files', async () => {
    const f = await fixture();
    f.adapter.metadata.capabilities = ['agent-runtime', 'file-input'];
    f.store.appendEvent({ ...opened('input-a'), requestType: 'input' });
    const send = vi.spyOn(f.adapter, 'sendTurn');
    f.store.appendEvent({
      eventId: 'input-resolved',
      provider: 'claude',
      threadId: 'session-a',
      method: 'request.resolved',
      requestId: 'request-a',
      status: 'approved',
      createdAt: NOW,
    });
    await expect(
      f.service.dispatch(
        {
          type: 'sendTurn',
          input: {
            threadId: 'session-a',
            input: 'Use this file',
            expectedInputRequest: { ...REFERENCE, requestEventId: 'input-a' },
            attachments: [
              {
                kind: 'file',
                name: 'answer.txt',
                mimeType: 'text/plain',
                size: 2,
                dataUrl: 'data:text/plain;base64,aGk=',
              },
            ],
          },
        },
        { userId: 'owner' },
      ),
    ).rejects.toMatchObject({ code: 'request_event_changed' });
    expect(send).not.toHaveBeenCalled();
  });

  test('reads one exact authorized request, redacts values, and accepts one receipt-backed decision', async () => {
    const f = await fixture();
    const response = await f.app.request(READ);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = (await response.json()) as any;
    expect(body.data).toMatchObject({
      state: 'open',
      reference: REFERENCE,
      canRespond: true,
      requestType: 'permission',
    });
    expect(JSON.stringify(body)).not.toContain('secret-value-must-not-appear');
    expect(body.data).not.toHaveProperty('decisionBody');
    const decision = await respondRequest(f.app);
    expect(decision.status).toBe(200);
    const result = (await decision.json()) as any;
    expect(f.respond).toHaveBeenCalledTimes(1);
    expect(f.store.readCommandReceipt(result.receipt.commandId)?.status).toBe(
      'accepted',
    );
  });
  test('offers the session choices the engine published, previews the call, and answers a session grant under the same guard', async () => {
    const f = await fixture();
    const sessionRequest: RequestOpenedEvent = {
      ...opened('opened-session'),
      title: 'Allow Bash',
      payload: {
        toolName: 'Bash',
        toolInput: {
          command: 'git status',
          description: 'Show status',
        },
        sessionGrantAll: true,
      },
    };
    const allowedDecisions = computeAllowedApprovalDecisions(sessionRequest);
    f.store.appendEvent({ ...sessionRequest, allowedDecisions });
    const response = await f.app.request(
      '/sessions/session-a/requests/request-a?eventId=opened-session',
    );
    const data = ((await response.json()) as any).data;
    expect(data).toMatchObject({
      state: 'open',
      toolName: 'Bash',
      preview: 'git status',
      body: 'git status',
    });
    // Every person's choice the engine published, with the standard label;
    // `cancel` is not one of them.
    expect(
      data.allowedDecisions.map(
        (choice: { id: string; label: string; sessionGrantScope?: string }) => [
          choice.id,
          choice.label,
          choice.sessionGrantScope ?? null,
        ],
      ),
    ).toEqual([
      ['allow-once', 'Allow once', null],
      ['allow-session', 'Allow all Bash commands for this session', null],
      ['allow-all-session', 'Allow everything for this session', 'all'],
      ['deny', 'Deny', null],
    ]);
    const answer = (expectedRequestEventId: string) =>
      f.app.request('/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'respondToRequest',
          threadId: 'session-a',
          requestId: 'request-a',
          expectedRequestEventId,
          decision: 'acceptForSession',
          sessionGrantScope: 'all',
        }),
      });
    // A session grant against a superseded opening is refused like an allow.
    const stale = await answer('opened-a');
    expect(stale.status).toBeGreaterThanOrEqual(400);
    expect(f.respond).not.toHaveBeenCalled();
    const current = await answer('opened-session');
    expect(current.status).toBe(200);
    expect(f.respond).toHaveBeenCalledOnce();
    expect(f.respond.mock.calls[0]?.slice(0, 3)).toEqual([
      'session-a',
      'request-a',
      'acceptForSession',
    ]);
  });

  test('an inspected exact request publishes complete tool scope when it can be displayed', async () => {
    const f = await fixture();
    f.store.appendEvent({
      eventId: 'resolved-a',
      provider: 'claude',
      threadId: 'session-a',
      requestId: 'request-a',
      method: 'request.resolved',
      status: 'approved',
      createdAt: NOW,
    });
    const replacement = {
      ...opened('opened-b'),
      payload: { toolName: 'fixture', toolInput: { query: 'Read the report' } },
    };
    f.store.appendEvent(replacement);
    const response = await f.app.request(READ.replace('opened-a', 'opened-b'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      data: {
        state: 'open',
        decisionBody: 'fixture\n{\n  "query": "Read the report"\n}',
      },
    });
    expect((await respondRequest(f.app)).status).toBe(409);
    expect(f.respond).not.toHaveBeenCalled();
  });

  test('denies a different user and an expired request principal without revealing content', async () => {
    const f = await fixture();
    f.setUser('other');
    expect((await f.app.request(READ)).status).toBe(404);
    f.setUser('owner');
    f.revoke();
    const response = await f.app.request(READ);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('fixture');
  });
  test('same user in another tenant cannot inspect the request', async () => {
    const f = await fixture(true);
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [
        { id: 'alpha', authority: 'alpha.test' },
        { id: 'bravo', authority: 'bravo.test' },
      ],
    });
    const alpha = sessionReadAuthorityFromRequest(
      'owner',
      { tenantId: tenantId('alpha') },
      registry,
    );
    const bravo = sessionReadAuthorityFromRequest(
      'owner',
      { tenantId: tenantId('bravo') },
      registry,
    );
    expect(f.service.inspectAttentionRequest(REFERENCE, alpha)?.state).toBe(
      'open',
    );
    expect(f.service.inspectAttentionRequest(REFERENCE, bravo)).toBeNull();
  });
  test.each(['before dispatch', 'while adapter resolves'] as const)(
    'rejects same-ID reopening %s',
    async (timing) => {
      const f = await fixture();
      const reopen = () => {
        f.store.appendEvent({
          eventId: 'resolved-a',
          provider: 'claude',
          threadId: 'session-a',
          requestId: 'request-a',
          method: 'request.resolved',
          status: 'approved',
          createdAt: NOW,
        });
        f.store.appendEvent(opened('opened-b'));
      };
      if (timing === 'before dispatch') reopen();
      else
        f.hasSession.mockImplementationOnce(async () => {
          reopen();
          return true;
        });
      const response = await respondRequest(f.app);
      expect(response.status).toBe(409);
      const result = (await response.json()) as any;
      expect(result.code).toBe('request_event_changed');
      expect(f.respond).not.toHaveBeenCalled();
      expect(f.store.readCommandReceipt(result.receipt.commandId)?.status).toBe(
        'rejected',
      );
    },
  );
  test('rechecks request principal after the adapter await', async () => {
    const f = await fixture();
    f.hasSession.mockImplementationOnce(async () => {
      f.revoke();
      return true;
    });
    const response = await respondRequest(f.app);
    expect(response.status).toBe(409);
    expect(f.respond).not.toHaveBeenCalled();
  });
  test('an unreadable or oversized current event is not actionable', async () => {
    const f = await fixture();
    f.store.appendEvent(opened('opened-large'));
    // Legacy/corrupt persisted content can predate the current ingress cap.
    // Inject it only in this owned test DB; the read must withhold its bytes.
    (f.store as unknown as { db: DatabaseSync }).db
      .prepare('UPDATE orchestration_events SET payload = ? WHERE id = ?')
      .run(
        JSON.stringify({
          ...opened('opened-large'),
          payload: { data: 'x'.repeat(ATTENTION_REQUEST_MAX_BYTES) },
        }),
        'opened-large',
      );
    expect(
      (
        (await (
          await f.app.request(
            '/sessions/session-a/requests/request-a?eventId=opened-large',
          )
        ).json()) as any
      ).data.state,
    ).toBe('unavailable');
    expect((await respondRequest(f.app, 'opened-large')).status).toBe(409);
    expect(f.respond).not.toHaveBeenCalled();
    vi.spyOn(f.store, 'readCurrentRequestEvent').mockImplementation(() => {
      throw new Error('database locked');
    });
    expect(((await (await f.app.request(READ)).json()) as any).data.state).toBe(
      'unavailable',
    );
  });
  test('reads one mapped event regardless of unrelated history and reopenings', async () => {
    const f = await fixture();
    const mapped = vi.spyOn(f.store as any, 'mapEventRow');
    await f.app.request(READ);
    const baselineMapped = mapped.mock.calls.length;
    mapped.mockClear();
    for (let index = 0; index < 1000; index++) {
      f.store.appendEvent({
        ...opened(`old-${index}`),
        requestId: `unrelated-${index}`,
      });
    }
    for (let index = 0; index < 100; index++)
      f.store.appendEvent(opened(`reopen-${index}`));
    f.store.appendEvent(opened('current-final'));
    vi.spyOn(f.store, 'listEvents').mockImplementation(() => {
      throw new Error('full history forbidden');
    });
    vi.spyOn(f.store, 'listEventsForRequest').mockImplementation(() => {
      throw new Error('request replay forbidden');
    });
    const response = await f.app.request(
      '/sessions/session-a/requests/request-a?eventId=current-final',
    );
    expect(((await response.json()) as any).data.state).toBe('open');
    expect(mapped).toHaveBeenCalledTimes(baselineMapped);
  });
  test('provider absence preserves inspectability without response affordance', async () => {
    const f = await fixture();
    await Promise.resolve();
    f.removeProvider();
    const result = (await (await f.app.request(READ)).json()) as any;
    expect(result.data.state).toBe('open');
    expect(result.data.canRespond).toBe(false);
  });
});

test.each([
  'index',
  'thread',
  'request',
  'event',
  'method',
  'provider',
] as const)(
  'misbound %s identity is unavailable and cannot cause an effect',
  async (kind) => {
    const f = await fixture();
    const db = (f.store as unknown as { db: DatabaseSync }).db;
    if (kind === 'index') {
      f.store.appendEvent({
        ...opened('foreign-event'),
        threadId: 'foreign-thread',
        requestId: 'foreign-request',
        title: 'CROSS_SCOPE_CANARY',
      });
      db.prepare(
        'UPDATE orchestration_request_state SET event_id = ? WHERE thread_id = ? AND request_id = ?',
      ).run('foreign-event', 'session-a', 'request-a');
    } else {
      const bad: Record<string, unknown> = {
        ...opened(),
        title: 'CROSS_SCOPE_CANARY',
      };
      if (kind === 'thread') bad.threadId = 'foreign-thread';
      if (kind === 'request') bad.requestId = 'foreign-request';
      if (kind === 'event') bad.eventId = 'foreign-event';
      if (kind === 'method') bad.method = 'request.resolved';
      if (kind === 'provider') bad.provider = 'codex';
      db.prepare(
        'UPDATE orchestration_events SET payload = ? WHERE id = ?',
      ).run(JSON.stringify(bad), 'opened-a');
    }
    const read = await f.app.request(READ);
    const text = await read.text();
    expect(JSON.parse(text).data.state).toBe('unavailable');
    expect(text).not.toContain('CROSS_SCOPE_CANARY');
    const write = await respondRequest(f.app);
    expect(write.status).toBe(409);
    expect(((await write.json()) as any).code).toBe(
      'request_verification_unavailable',
    );
    expect(f.respond).not.toHaveBeenCalled();
  },
);

test.each([
  ['completed', false],
  ['canceled', false],
  ['failed', true],
] as const)(
  'canonical %s lifecycle controls answerability without hiding request history',
  async (state, canRespond) => {
    const f = await fixture();
    f.store.appendEvent(
      createManualSessionTransitionEvent({
        provider: 'claude',
        threadId: 'session-a',
        from: 'review_pending',
        to: state,
        reason: 'manual_update',
        source: 'system_recovery',
        message: 'fixture lifecycle',
      }),
    );
    const response = await f.app.request(READ);
    const result = (await response.json()) as any;
    expect(result.data.state).toBe('open');
    expect(result.data.canRespond).toBe(canRespond);
    if (!canRespond) {
      expect((await respondRequest(f.app)).status).toBe(409);
      expect(f.respond).not.toHaveBeenCalled();
    }
  },
);

test('another oversized lifecycle fact fails closed before payload mapping', async () => {
  const f = await fixture();
  f.store.appendEvent({ ...opened('other-open'), requestId: 'other-request' });
  (f.store as unknown as { db: DatabaseSync }).db
    .prepare('UPDATE orchestration_events SET payload = ? WHERE id = ?')
    .run(
      JSON.stringify({
        ...opened('other-open'),
        requestId: 'other-request',
        payload: { data: 'x'.repeat(ATTENTION_REQUEST_MAX_BYTES) },
      }),
      'other-open',
    );
  const mapper = vi.spyOn(f.store as any, 'mapEventRow');
  expect(((await (await f.app.request(READ)).json()) as any).data.state).toBe(
    'unavailable',
  );
  expect(
    mapper.mock.calls.every(
      ([row]: any[]) =>
        row.payload === null ||
        Buffer.byteLength(row.payload) <= ATTENTION_REQUEST_MAX_BYTES,
    ),
  ).toBe(true);
  expect((await respondRequest(f.app)).status).toBe(409);
  expect(f.respond).not.toHaveBeenCalled();
});

test('selected pending request survives another request opening and resolving', async () => {
  const f = await fixture();
  f.store.appendEvent({ ...opened('other-open'), requestId: 'other-request' });
  f.store.appendEvent({
    eventId: 'other-resolved',
    threadId: 'session-a',
    provider: 'claude',
    method: 'request.resolved',
    requestId: 'other-request',
    status: 'approved',
    response: { decision: 'accept' },
    createdAt: NOW,
  });
  const session = f.store.readSessionByThread('session-a')!;
  const canonical = projectSessionLifecycle({
    session,
    events: f.store
      .listSessionProjectionEvents('session-a')
      .map((event) => event.payload),
  });
  const bounded = projectSessionLifecycle({
    session,
    events: f.store
      .listSessionProjectionEvents('session-a', { requestId: 'request-a' })
      .map((event) => event.payload),
  });
  expect(canonical.lifecycleState).toBe('review_pending');
  expect(bounded.lifecycleState).toBe(canonical.lifecycleState);
  expect(
    ((await (await f.app.request(READ)).json()) as any).data.canRespond,
  ).toBe(true);
});

test('the command route retains structured question answers and refuses a bare approval before adapter dispatch', async () => {
  const f = await fixture();
  f.store.appendEvent({
    ...opened('question-event'),
    requestType: 'approval',
    payload: {
      questionnaire: {
        questions: [
          {
            id: 'choice',
            header: 'Choice',
            prompt: 'Which choice?',
            options: [{ id: 'a', label: 'Option A', description: 'First' }],
            multiple: false,
            allowCustom: true,
            secret: false,
          },
        ],
      },
    },
  });
  const inspection = await f.app.request(
    '/sessions/session-a/requests/request-a?eventId=question-event',
  );
  expect(await inspection.json()).toMatchObject({
    success: true,
    data: { state: 'open', requiresAnswers: true },
  });
  const command = {
    type: 'respondToRequest',
    threadId: 'session-a',
    requestId: 'request-a',
    expectedRequestEventId: 'question-event',
    decision: 'accept',
  };
  const post = (body: unknown) =>
    f.app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect((await post(command)).status).toBeGreaterThanOrEqual(400);
  expect(f.respond).not.toHaveBeenCalled();
  // #3071: what the CLI sends for a question. It binds a decision to the
  // listed event only for a plain approval, so a question still arrives
  // unbound and this guard still refuses to close it unseen.
  for (const decision of ['decline', 'cancel']) {
    const { expectedRequestEventId: _unbound, ...unbound } = command;
    const refused = await post({ ...unbound, decision });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await refused.json())).toContain(
      'Inspect the current request before answering it.',
    );
  }
  expect(f.respond).not.toHaveBeenCalled();
  // #3390: a pre-#3390 client's `answers`, on a pre-#3390 stored question,
  // reach the adapter as validated content.
  const answers = { choice: { optionIds: ['a'] } };
  expect((await post({ ...command, answers })).status).toBe(200);
  expect(f.respond).toHaveBeenCalledWith(
    'session-a',
    'request-a',
    'accept',
    expect.objectContaining({
      inputContent: { choice: 'a' },
      expectedRequestEventId: 'question-event',
    }),
  );
});

test('#3390: the server refuses content that fails the opened form even when the client check is bypassed', async () => {
  const f = await fixture();
  f.store.appendEvent({
    ...opened('form-event'),
    requestType: 'approval',
    payload: {
      inputRequest: {
        schema: 'station.input-request/v1',
        source: 'mcp:fixture',
        requester: 'fixture',
        message: 'Who should the report go to?',
        body: {
          kind: 'form',
          fields: [
            { name: 'name', title: 'Name', required: true, kind: 'string' },
            {
              name: 'color',
              title: 'Color',
              required: false,
              kind: 'choice',
              options: [{ value: 'red', label: 'Red' }],
            },
          ],
        },
      },
    },
  });
  const post = (body: unknown) =>
    f.app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const accept = {
    type: 'respondToRequest',
    threadId: 'session-a',
    requestId: 'request-a',
    expectedRequestEventId: 'form-event',
    decision: 'accept',
  };
  // Shapes the route admits, each wrong for this form: posted straight to
  // the command route, with no browser in front of it.
  for (const [content, reason] of [
    [{ color: 'red' }, 'Name is required.'],
    [{ name: 'Ada', color: 'green' }, 'Color must be one of the offered'],
    [{ name: 'Ada', color: { custom: 'green' } }, 'Color must be one of the'],
    [{ name: 'Ada', extra: 'x' }, 'The form has no field named extra.'],
    [{ name: '   ' }, 'Name is required.'],
  ] as const) {
    const refused = await post({ ...accept, content });
    expect(refused.status, JSON.stringify(content)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await refused.json())).toContain(reason);
  }
  // A decline cannot smuggle content, and a form never takes a session grant.
  expect(
    (await post({ ...accept, decision: 'decline', content: { name: 'x' } }))
      .status,
  ).toBeGreaterThanOrEqual(400);
  expect(
    (
      await post({
        ...accept,
        decision: 'acceptForSession',
        content: { name: 'Ada' },
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  expect(f.respond).not.toHaveBeenCalled();
  expect((await post({ ...accept, content: { name: 'Ada' } })).status).toBe(
    200,
  );
  expect(f.respond).toHaveBeenCalledExactlyOnceWith(
    'session-a',
    'request-a',
    'accept',
    expect.objectContaining({
      inputContent: { name: 'Ada' },
      expectedRequestEventId: 'form-event',
    }),
  );
});

test('#3410: fields named constructor, toString and hasOwnProperty answer through the route by their own names', async () => {
  const f = await fixture();
  f.store.appendEvent({
    ...opened('proto-event'),
    requestType: 'approval',
    payload: {
      inputRequest: {
        schema: 'station.input-request/v1',
        source: 'mcp:fixture',
        requester: 'fixture',
        message: 'Prototype-named fields',
        body: {
          kind: 'form',
          fields: [
            {
              name: 'constructor',
              title: 'Builder',
              required: true,
              kind: 'string',
            },
            {
              name: 'toString',
              title: 'Format',
              required: true,
              kind: 'choice',
              options: [{ value: 'pdf', label: 'PDF' }],
              allowCustom: true,
            },
            {
              name: 'hasOwnProperty',
              title: 'Tags',
              required: true,
              kind: 'multi-choice',
              options: [{ value: 'a', label: 'A' }],
            },
          ],
        },
      },
    },
  });
  const post = (body: unknown) =>
    f.app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const accept = {
    type: 'respondToRequest',
    threadId: 'session-a',
    requestId: 'request-a',
    expectedRequestEventId: 'proto-event',
    decision: 'accept',
  };
  // Missing: refused for exactly that field, not read as inherited.
  const missing = await post({
    ...accept,
    content: { toString: 'pdf', hasOwnProperty: ['a'] },
  });
  expect(missing.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(await missing.json())).toContain(
    'Builder is required.',
  );
  expect(f.respond).not.toHaveBeenCalled();
  const content = {
    constructor: 'Ada',
    toString: { custom: 'Markdown' },
    hasOwnProperty: ['a'],
  };
  expect((await post({ ...accept, content })).status).toBe(200);
  expect(f.respond).toHaveBeenCalledOnce();
  const context = (f.respond.mock.calls[0] as unknown[])[3] as {
    inputContent: unknown;
  };
  expect(Object.keys(context.inputContent as object)).toEqual([
    'constructor',
    'toString',
    'hasOwnProperty',
  ]);
  expect(JSON.parse(JSON.stringify(context.inputContent))).toEqual(content);
});
