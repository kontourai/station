/**
 * docs/design/event-content-spill.md, through the real OrchestrationService
 * adapter loop, EventStore and event bus (the source of live SSE frames).
 * The adapter is a minimal queue-backed fake; everything after its stream is
 * production code.
 */

import { createDecipheriv } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serve } from '@hono/node-server';
import { engineId } from '@kontourai/station-contracts/agent-identity';
import { pairingScopePresetString } from '@kontourai/station-contracts/environment-security';
import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import { NATIVE_PUSH_NOTIFICATION_AAD_PREFIX } from '@kontourai/station-contracts/native-push';
import type { Notification } from '@kontourai/station-contracts/notification';
import { isRuntimeEventContentRef } from '@kontourai/station-contracts/runtime-event-content';
import type { RequestOpenedEvent } from '@kontourai/station-contracts/runtime-events';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import {
  computeViewedContentDigest,
  loadApprovalContent,
} from '@kontourai/station-sdk/runtime-event-content';
import type { ConversationMessage } from '@kontourai/station-shared/conversation-message';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runApprovalsCommand } from '../../../../packages/cli/src/commands/approvals.js';
import { runDelegateCommand } from '../../../../packages/cli/src/commands/delegate.js';
import { buildApprovalsRespondCommand } from '../../../../packages/cli/src/commands/session-client.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  ProviderTurnStartResult,
} from '../../../providers/adapter-shape.js';
import { mapServerRequestToEvent } from '../../../providers/adapters/codex-adapter-events.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { createOrchestrationRoutes } from '../../../routes/orchestration/orchestration.js';
import { setGrantedPairingScope } from '../../../security/pairing-route-scopes.js';
import {
  bindRuntimeLocalOperator,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import {
  observeDelegatedTask,
  respondToDelegatedTaskRequest,
} from '../../../tools/station-control-delegation.js';
import {
  ApprovalInboxNotificationProvider,
  wireApprovalInboxNotifications,
} from '../../approvals/approval-inbox.js';
import { ApprovalRegistry } from '../../approvals/approval-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { agentActivityRowsWithEntries } from '../../notifications/agent-activity-publisher.js';
import { composeApnsAlertPlaintext } from '../../notifications/delivery/apns-alert-channel.js';
import { deliveryEnvelopeFor } from '../../notifications/delivery/channel.js';
import { DesktopHostChannel } from '../../notifications/delivery/desktop-host-channel.js';
import { FcmAlertChannel } from '../../notifications/delivery/fcm-alert-channel.js';
import { createNativePushSendFloor } from '../../notifications/native-push-send-floor.js';
import { NotificationService } from '../../notifications/notification-service.js';
import { composeWebPushPayload } from '../../notifications/push-payload-composer.js';
import { PushSigningKeyStore } from '../../notifications/push-signing-key-store.js';
import { DELTA_SPLIT_MAX_BYTES } from '../delta-splitting.js';
import { EventBus } from '../event-bus.js';
import {
  EVENT_STORED_TARGET_BYTES,
  storedEventDigest,
} from '../event-content-spill.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const makeTempDir = trackTempDirs();

class QueueAdapter implements ProviderAdapterShape {
  readonly metadata: ProviderAdapterMetadata = {
    displayName: 'claude Runtime',
    description: 'claude adapter for tests',
    capabilities: ['agent-runtime'],
    engineId: engineId('claude'),
    builtin: true,
  };
  readonly provider = 'claude' as const;
  readonly sessions = new Map<string, ProviderSession>();
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>(64);
  readonly respondToRequest = vi.fn(async () => {});

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    const now = new Date().toISOString();
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready',
      model: input.modelId,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(input.threadId, session);
    return session;
  }
  async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    return { threadId: input.threadId, turnId: 'turn-1' };
  }
  async interruptTurn() {
    return { outcome: 'no-active-turn' } as const;
  }
  async stopSession(threadId: string) {
    this.sessions.delete(threadId);
  }
  async stopAll() {
    this.sessions.clear();
  }
  async listSessions() {
    return [...this.sessions.values()];
  }
  async hasSession(threadId: string) {
    return this.sessions.has(threadId);
  }
  streamEvents(options?: { signal?: AbortSignal }) {
    return this.events.iterable(options);
  }
  async getPrerequisites() {
    return [];
  }
}

function registry(adapter: ProviderAdapterShape): IProviderAdapterRegistry {
  return {
    register() {},
    get: (provider) => (provider === adapter.provider ? adapter : undefined),
    list: () => [adapter],
  };
}

const at = () => new Date().toISOString();

async function deliveredFcmChoices(home: string, notification: Notification) {
  mkdirSync(join(home, 'security'), { mode: 0o700 });
  const signingKey = new PushSigningKeyStore(home, () => 'fixture-station');
  const key = await signingKey.loadOrCreate();
  const payloadKey = Buffer.alloc(32, 7);
  const registration = {
    platform: 'android',
    packageName: 'io.kontourai.station',
    stationKey: key.thumbprint,
    registrationId: 'fixture-registration',
    token: 'fixture-notification-token',
    payloadKey: payloadKey.toString('base64url'),
    updatedAt: Date.now(),
  } as const;
  const receive = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
  const channel = new FcmAlertChannel({
    signingKey,
    devicePairing: {
      environmentId: () => 'fixture-station',
      clearNativePush: vi.fn(),
      listNativePushRegistrationsByPlatform: () => ({
        registrations: [{ deviceId: 'fixture-device', registration }],
        unreadable: [],
      }),
    },
    gateway: {
      sendUrl: 'https://push.fixture.test/send',
      audience: 'https://push.fixture.test',
    },
    sendFloor: createNativePushSendFloor(),
    logger: { warn: vi.fn() },
    fetchImpl: receive,
  });
  const targets = channel.registrations().map(({ ref, surface }) => ({
    ref,
    surface,
    hideContent: true,
  }));
  expect(
    await channel.deliver(
      notification,
      deliveryEnvelopeFor(notification).envelope,
      targets,
    ),
  ).toEqual([{ ref: 'fixture-device', result: 'sent' }]);
  const request = JSON.parse(String(receive.mock.calls[0][1]?.body));
  const sealed = Buffer.from(request.data.sealed, 'base64url');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    payloadKey,
    sealed.subarray(0, 12),
  );
  decipher.setAAD(
    Buffer.from(
      NATIVE_PUSH_NOTIFICATION_AAD_PREFIX + registration.registrationId,
    ),
  );
  decipher.setAuthTag(sealed.subarray(-16));
  const plaintext = JSON.parse(
    Buffer.concat([
      decipher.update(sealed.subarray(12, -16)),
      decipher.final(),
    ]).toString('utf8'),
  );
  return plaintext.allowedDecisions?.split(',');
}

describe('oversized event content through the live adapter loop', () => {
  let tmp: string;
  let store: EventStore;
  let bus: EventBus;
  let adapter: QueueAdapter;
  let service: OrchestrationService;
  let frames: CanonicalRuntimeEvent[];
  const threadId = 'thread-live';

  beforeEach(async () => {
    tmp = makeTempDir('oversized-content-');
    store = new EventStore(join(tmp, 'orchestration.sqlite'));
    bus = new EventBus();
    frames = [];
    bus.subscribe((message) => {
      if (message.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
      const event = (
        message.data as { event?: CanonicalRuntimeEvent } | undefined
      )?.event;
      if (event?.threadId === threadId) frames.push(event);
    });
    adapter = new QueueAdapter();
    service = new OrchestrationService({
      adapterRegistry: registry(adapter),
      eventBus: bus,
      eventStore: store,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    service.initialize();
    await service.dispatch(
      { type: 'startSession', input: { threadId, provider: 'claude' } },
      { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
    );
    // The session's recorded owner: the HTTP routes below read as it.
    adapter.events.push({
      eventId: 'configured',
      provider: 'claude',
      threadId,
      createdAt: at(),
      method: 'session.configured',
      sessionId: threadId,
      metadata: {
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        assignedAgentSlug: 'fixture-agent',
      },
    } as CanonicalRuntimeEvent);
    adapter.events.push({
      eventId: 'turn-start',
      provider: 'claude',
      threadId,
      turnId: 'turn-1',
      createdAt: at(),
      method: 'turn.started',
    });
  });

  afterEach(async () => {
    await service.shutdown();
    store.close();
  });

  const stored = () => store.listEvents(threadId);

  test('station delegate respond reports the current host refusal for an unknown choice list', async () => {
    adapter.events.push({
      method: 'session.configured',
      eventId: 'cli-delegate-binding',
      provider: 'claude',
      createdAt: at(),
      threadId,
      sessionId: threadId,
      metadata: {
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        environmentId: 'fixture-environment',
        taskId: threadId,
        targetKind: 'agent',
        targetId: 'fixture-agent',
      },
    });
    await vi.waitFor(() =>
      expect(stored().some(({ id }) => id === 'cli-delegate-binding')).toBe(
        true,
      ),
    );
    store.appendEvent({
      method: 'request.opened',
      eventId: 'old-spilled-approval',
      provider: 'claude',
      requestType: 'approval',
      requestId: 'older-request',
      threadId,
      createdAt: at(),
      title: 'Allow Bash',
      description: 'Historical request detail. '.repeat(8_000),
      payload: { toolName: 'Bash' },
    });
    const app = new Hono();
    app.get('/.well-known/station/v1', (c) =>
      c.json({ environmentId: 'fixture-environment' }),
    );
    app.route(
      '/api/orchestration',
      createOrchestrationRoutes(service, {
        eventBus: bus,
        logger: { debug: vi.fn() },
        getUserId: () => LOCAL_OPERATOR_PRINCIPAL_ID,
        isRequestPrincipalCurrent: () => true,
        respondToDelegatedTaskRequest: (input) =>
          respondToDelegatedTaskRequest(input, service),
      }),
    );
    const listener = serve({
      fetch: app.fetch,
      hostname: '127.0.0.1',
      port: 0,
    });
    await once(listener, 'listening');
    const { port } = listener.address() as { port: number };
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('STATION_API_BASE', `http://127.0.0.1:${port}`);
    try {
      await runDelegateCommand(`http://127.0.0.1:${port}`, {
        flags: {},
        positionals: ['respond', threadId, 'older-request', 'acceptForSession'],
        flagValues: {},
      } as never);
      expect(exit).toHaveBeenCalledWith(3);
      expect(stderr).toHaveBeenCalledWith(
        'Error:',
        'Open the request in Station to use its current choices.',
      );
      expect(adapter.respondToRequest).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      stderr.mockRestore();
      exit.mockRestore();
      await new Promise((resolve) => listener.close(resolve));
    }
  });

  test.each([
    {
      producer: 'live engine event',
      expected: ['accept', 'acceptForSession', 'decline', 'cancel'],
    },
    {
      producer: 'engine prompt with server log wording and a forged origin',
      expected: ['decline', 'cancel'],
    },
    {
      producer: 'restored out-of-line approval',
      expected: ['accept', 'acceptForSession', 'decline', 'cancel'],
    },
    {
      producer: 'restored canonical event',
      expected: ['accept', 'acceptForSession', 'decline', 'cancel'],
    },
    {
      producer: 'conversation-message replay',
      expected: ['accept', 'acceptForSession', 'decline', 'cancel'],
    },
    {
      producer: 'server log',
      expected: ['accept', 'acceptForSession', 'decline'],
    },
    // The inbox offers the session choices too; `cancel` is not a person's.
    {
      producer: 'exact inspector',
      expected: ['accept', 'acceptForSession', 'decline'],
    },
    {
      producer: 'delegated Claude edit',
      expected: ['accept', 'decline', 'cancel'],
    },
    {
      producer: 'paired Station observation',
      expected: ['accept', 'decline', 'cancel'],
    },
    { producer: 'registry opening', expected: ['accept', 'decline'] },
    { producer: 'registry form', expected: [] },
    {
      producer: 'relayed approval notification',
      expected: ['accept', 'acceptForSession', 'decline'],
    },
    {
      producer: 'Web Push',
      expected: ['accept', 'acceptForSession', 'decline'],
    },
    {
      producer: 'APNs alert',
      expected: ['accept', 'acceptForSession', 'decline'],
    },
    {
      producer: 'FCM alert',
      expected: ['accept', 'acceptForSession', 'decline'],
    },
    {
      producer: 'desktop notification feed',
      expected: ['accept', 'acceptForSession', 'decline'],
    },
    {
      producer: 'native activity entry',
      expected: ['accept', 'acceptForSession', 'decline', 'cancel'],
    },
  ])(
    'approval producer $producer publishes only executable choices',
    async ({ producer, expected }) => {
      const authority = sessionReadAuthorityFromRequest(
        LOCAL_OPERATOR_PRINCIPAL_ID,
        undefined,
        undefined,
      );
      const request: RequestOpenedEvent = {
        eventId: 'producer-opening',
        threadId,
        turnId: 'turn-1',
        provider: 'claude',
        createdAt: at(),
        method: 'request.opened',
        requestId: 'producer-request',
        requestType: 'approval',
        title: 'Allow Bash',
        payload: {
          toolName: 'Bash',
          toolCallId: 'producer-call',
          toolInput: { command: 'ls' },
        },
      };
      const reference = {
        threadId,
        requestId: request.requestId,
        requestEventId: request.eventId,
      };
      const openLive = async (opening = request) => {
        adapter.events.push(opening);
        await vi.waitFor(() =>
          expect(
            frames.some((event) => event.eventId === opening.eventId),
          ).toBe(true),
        );
        const published = frames.find(
          (event) => event.eventId === opening.eventId,
        );
        if (published?.method !== 'request.opened')
          throw new Error('Missing published request');
        return published;
      };
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
      const approvals = new ApprovalRegistry(logger, { eventBus: bus });
      const notifications = new NotificationService(bus, tmp, 999_999, {
        acquireMutationLock: async () => async () => {},
      });
      const inbox = new ApprovalInboxNotificationProvider({
        approvalRegistry: approvals,
        orchestrationService: service,
      });
      notifications.addProvider(inbox);
      const unwire = wireApprovalInboxNotifications(
        bus,
        inbox,
        notifications,
        logger,
      );
      const controller = new AbortController();
      const observedIds = (choices: AllowedApprovalDecision[] | undefined) =>
        choices?.map(({ decision }) => decision);
      await notifications.start();
      try {
        let published: unknown;
        switch (producer) {
          case 'live engine event':
            published = observedIds(
              (
                await openLive({
                  ...request,
                  allowedDecisions: approvalDecisions({ canAllow: false }),
                })
              ).allowedDecisions,
            );
            break;
          case 'engine prompt with server log wording and a forged origin': {
            const opening = await openLive({
              ...request,
              title: 'Allow this server log query?',
              approvalOrigin: 'server-log',
              payload: {
                ...request.payload,
                toolName: 'read_logs',
                approvalOnceUnavailable: true,
                singleCallApproval: true,
              },
            });
            expect(opening.approvalOrigin).toBeUndefined();
            published = observedIds(opening.allowedDecisions);
            break;
          }
          case 'restored out-of-line approval': {
            const description = 'Historical request detail. '.repeat(8_000);
            store.appendEvent({ ...request, description });
            const current = store.readCurrentRequestEvent(
              threadId,
              request.requestId,
            );
            if (
              current.state !== 'found' ||
              current.event.payload.method !== 'request.opened'
            )
              throw new Error('Stored approval was not found');
            const saved = current.event.payload;
            expect(saved.spilledContent).toBeDefined();
            expect(saved.allowedDecisions).toBeUndefined();
            const restored = store.resolveCanonicalEventContent(saved);
            expect(restored.description).toBe(description);
            published = observedIds(restored.allowedDecisions);
            break;
          }
          case 'restored canonical event':
            store.appendEvent(request);
            {
              const restored = stored().find(
                ({ id }) => id === request.eventId,
              )?.payload;
              published = observedIds(
                restored?.method === 'request.opened'
                  ? restored.allowedDecisions
                  : undefined,
              );
            }
            break;
          case 'conversation-message replay': {
            store.appendEvent({
              method: 'tool.started',
              eventId: 'producer-tool',
              provider: 'claude',
              createdAt: at(),
              threadId,
              turnId: 'turn-1',
              itemId: 'producer-call',
              toolCallId: 'producer-call',
              toolName: 'Bash',
              arguments: { command: 'ls' },
            });
            store.appendEvent(request);
            const part = service
              .readSessionMessages(threadId, authority)
              .flatMap((message) => message.parts)
              .find(
                (item) =>
                  item.type === 'tool-invocation' &&
                  item.approvalId === request.requestId,
              );
            if (part?.type !== 'tool-invocation')
              throw new Error('No pending transcript approval');
            published = observedIds(part.allowedDecisions);
            break;
          }
          case 'server log': {
            await vi.waitFor(() =>
              expect(
                frames.some(({ method }) => method === 'turn.started'),
              ).toBe(true),
            );
            const oldNotification = await notifications.schedule(
              'approval-inbox',
              {
                category: 'approval-request',
                title: 'Allow this server log query?',
                metadata: {
                  toolName: 'read_logs',
                  allowedDecisions: approvalDecisions({
                    sessionGrantLabel:
                      'Allow server log queries for this session',
                  }).map((choice) => ({ ...choice, requiresOwnerChat: true })),
                },
                actions: [
                  { id: 'accept', label: 'Allow once', variant: 'primary' },
                ],
              },
            );
            const historical = await notifications.get(oldNotification.id);
            expect(historical?.metadata?.allowedDecisions).toEqual([]);
            expect(historical?.actions).toEqual([]);
            expect(
              await notifications.action(oldNotification.id, 'accept'),
            ).toBe('not-actionable');
            adapter.events.push({
              eventId: 'fixture-log-tool-started',
              threadId,
              turnId: 'turn-1',
              provider: 'claude',
              createdAt: at(),
              method: 'tool.started',
              itemId: 'fixture-log-call',
              toolCallId: 'fixture-log-call',
              toolName: 'read_logs',
              arguments: {},
            });
            await vi.waitFor(() =>
              expect(
                frames.some(
                  (event) => event.eventId === 'fixture-log-tool-started',
                ),
              ).toBe(true),
            );
            const waiting = service.requestServerLogRead(
              threadId,
              'Fixture warnings',
              controller.signal,
            );
            const log = frames.find(
              (event) =>
                event.method === 'request.opened' &&
                event.title === 'Allow this server log query?',
            );
            if (log?.method !== 'request.opened')
              throw new Error('Log approval was not published');
            published = observedIds(log.allowedDecisions);
            expect(log.approvalOrigin).toBe('server-log');
            const app = new Hono();
            app.use('*', async (c, next) => {
              const preset = c.req.header('x-fixture-viewer');
              setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
                kind: 'credential',
                credential: 'fixture-device',
                authority: 'device-credential',
                deviceId: 'fixture-device',
                deviceKind: 'device',
                standing: 'owner-device',
                source: 'bearer',
              });
              bindRuntimeLocalOperator(c.req.raw);
              setGrantedPairingScope(
                c,
                preset === 'owner'
                  ? 'access:manage'
                  : pairingScopePresetString('standard'),
              );
              await next();
            });
            app.route(
              '/',
              createOrchestrationRoutes(service, {
                eventBus: bus,
                logger,
                getUserId: () => LOCAL_OPERATOR_PRINCIPAL_ID,
                isRequestPrincipalCurrent: () => true,
              }),
            );
            const viewerChoices = async (viewer: 'owner' | 'standard') => {
              const response = await app.request(
                `/sessions/${threadId}/events`,
                { headers: { 'x-fixture-viewer': viewer } },
              );
              expect(response.status).toBe(200);
              const body = (await response.json()) as {
                data: RequestOpenedEvent[];
              };
              const opening = body.data.find(
                ({ eventId }) => eventId === log.eventId,
              );
              expect(opening?.requestId).toBe(log.requestId);
              return observedIds(opening?.allowedDecisions);
            };
            await expect(viewerChoices('standard')).resolves.toBeUndefined();
            await expect(viewerChoices('owner')).resolves.toEqual(expected);
            const messageChoices = async (viewer: 'owner' | 'standard') => {
              const response = await app.request(
                `/sessions/${threadId}/messages`,
                { headers: { 'x-fixture-viewer': viewer } },
              );
              expect(response.status).toBe(200);
              const body = (await response.json()) as {
                data: ConversationMessage[];
              };
              const approval = body.data
                .flatMap(({ parts }) => parts)
                .find(
                  (part) =>
                    part.type === 'tool-invocation' &&
                    part.approvalId === log.requestId,
                );
              if (approval?.type !== 'tool-invocation')
                throw new Error('Session messages omitted the log request');
              return observedIds(approval.allowedDecisions);
            };
            await expect(messageChoices('owner')).resolves.toEqual(expected);
            await expect(messageChoices('standard')).resolves.toBeUndefined();
            const replay = await app.request(`/events?threadId=${threadId}`, {
              headers: {
                'x-fixture-viewer': 'standard',
                'last-event-id': String(
                  service.readEventGlobalSequence(log.eventId)! - 1,
                ),
              },
              signal: AbortSignal.timeout(5_000),
            });
            expect(replay.status).toBe(200);
            const reader = replay.body!.getReader();
            const decoder = new TextDecoder();
            let framesRead = '';
            try {
              while (!framesRead.includes(log.eventId)) {
                const next = await reader.read();
                if (next.done)
                  throw new Error('SSE ended before replaying the log opening');
                framesRead += decoder.decode(next.value, { stream: true });
              }
              const frame = framesRead
                .split('\n')
                .find(
                  (line) =>
                    line.startsWith('data:') && line.includes(log.eventId),
                );
              const event = JSON.parse(frame!.slice('data:'.length)).event;
              expect(event.requestId).toBe(log.requestId);
              expect(event).not.toHaveProperty('allowedDecisions');
            } finally {
              await reader.cancel();
            }
            const binding = await app.request(
              `/sessions/${threadId}/requests/${log.requestId}/content-binding`,
              { headers: { 'x-fixture-viewer': 'standard' } },
            );
            expect(binding.status).toBe(404);
            const rejected = await app.request('/commands', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-fixture-viewer': 'standard',
              },
              body: JSON.stringify({
                type: 'respondToRequest',
                threadId,
                requestId: log.requestId,
                expectedRequestEventId: log.eventId,
                decision: 'accept',
              }),
            });
            expect(rejected.status).not.toBe(200);
            expect(await rejected.text()).toContain(
              'The Station owner must answer the current log request in chat.',
            );
            // A stored marked opening may carry an older list with Cancel.
            store.appendEvent({
              ...log,
              eventId: 'legacy-log-open',
              requestId: 'legacy-log-request',
              allowedDecisions: approvalDecisions({ includeCancel: true }),
            });
            const legacy = store
              .listEventPayloads(threadId)
              .find(({ eventId }) => eventId === 'legacy-log-open');
            if (legacy?.method !== 'request.opened')
              throw new Error('No restored log approval');
            expect(observedIds(legacy.allowedDecisions)).toEqual(expected);
            expect(
              buildApprovalsRespondCommand(threadId, log.requestId, log),
            ).toBe('Open the request in Station.');
            await notifications.drainAsyncDispatch();
            const publishedNotification = (await notifications.list()).find(
              (record) => record.metadata?.requestId === log.requestId,
            );
            expect(publishedNotification?.metadata?.allowedDecisions).toEqual(
              [],
            );
            expect(
              await notifications.action(publishedNotification!.id, 'accept'),
            ).toBe('not-actionable');
            const answer = {
              type: 'respondToRequest',
              decision: 'accept',
              threadId,
              requestId: log.requestId,
              expectedRequestEventId: log.eventId,
            } as const;
            await service.dispatchWithReceipt(answer, {
              serverLogReadDecisionAuthorized: () => true,
            });
            await expect(waiting).resolves.toBe(true);
            break;
          }
          case 'exact inspector': {
            await openLive();
            const result = service.inspectAttentionRequest(
              reference,
              authority,
            );
            if (result?.state !== 'open')
              throw new Error('Expected an open inspection');
            published = observedIds(result.allowedDecisions);
            break;
          }
          case 'delegated Claude edit':
          case 'paired Station observation': {
            const delegateEnvironment = 'fixture-delegator';
            adapter.events.push({
              ...request,
              method: 'session.configured',
              eventId: 'delegate-binding',
              sessionId: threadId,
              metadata: {
                userId: LOCAL_OPERATOR_PRINCIPAL_ID,
                environmentId: delegateEnvironment,
                taskId: threadId,
                targetKind: 'agent',
                targetId: 'fixture-agent',
              },
            });
            const edit = await openLive({
              ...request,
              title: 'Allow Write',
              payload: {
                toolName: 'Write',
                toolInput: { file_path: 'fixture/output', content: 'hello' },
                suggestions: [
                  {
                    type: 'setMode',
                    mode: 'acceptEdits',
                    destination: 'session',
                  },
                ],
              },
            });
            expect(edit.allowedDecisions).toEqual(
              expect.arrayContaining([
                expect.objectContaining({
                  decision: 'acceptForSession',
                  requiresApprovalMode: true,
                }),
              ]),
            );
            const fetch = vi
              .spyOn(globalThis, 'fetch')
              .mockImplementation(async (input) => {
                expect(new URL(String(input)).pathname).toBe(
                  '/.well-known/station/v1',
                );
                return Response.json({ environmentId: delegateEnvironment });
              });
            try {
              const snapshot = await observeDelegatedTask(
                { taskId: threadId, readAuthority: authority },
                service,
              );
              if (!snapshot.pendingRequest)
                throw new Error('Expected a delegated request');
              if (producer === 'delegated Claude edit') {
                published = observedIds(
                  snapshot.pendingRequest.allowedDecisions,
                );
                await expect(
                  respondToDelegatedTaskRequest(
                    {
                      taskId: threadId,
                      requestId: request.requestId,
                      decision: 'acceptForSession',
                      readAuthority: authority,
                    },
                    service,
                  ),
                ).rejects.toThrow('Open the request in Station');
                expect(adapter.respondToRequest).not.toHaveBeenCalled();
              } else {
                const environment = {
                  id: 'fixture-peer',
                  name: 'Fixture peer',
                  kind: 'peer',
                } as const;
                service.recordPeerDelegationActivityDispatch({
                  taskId: threadId,
                  conversationId: threadId,
                  prompt: 'Review a fixture file',
                  userId: LOCAL_OPERATOR_PRINCIPAL_ID,
                  environment,
                  target: { kind: 'agent', id: 'fixture-agent' },
                });
                service.recordPeerDelegationPendingRequest({
                  taskId: threadId,
                  environmentId: environment.id,
                  pendingRequest: snapshot.pendingRequest,
                });
                const peer = (
                  await service.listSessionReadModel(authority, {
                    purpose: 'session-list',
                  })
                ).find(
                  (session) =>
                    session.delegation?.environmentId === environment.id,
                );
                published = observedIds(
                  peer?.delegation?.peerPendingRequest?.allowedDecisions,
                );
              }
            } finally {
              fetch.mockRestore();
            }
            break;
          }
          case 'registry opening':
          case 'registry form': {
            const registryEvent = vi.fn();
            const unsubscribe = bus.subscribe((message) => {
              if (message.event === SERVER_EVENTS.APPROVAL_OPENED)
                registryEvent(message.data);
            });
            const waiting = approvals.registerForAnswer(
              request.requestId,
              producer === 'registry form' ? { requiresAnswer: true } : {},
            );
            try {
              expect(registryEvent).toHaveBeenCalledOnce();
              published = observedIds(
                registryEvent.mock.calls[0][0].allowedDecisions,
              );
              await notifications.drainAsyncDispatch();
              expect(
                (await notifications.list())[0]?.metadata?.allowedDecisions,
              ).toEqual(registryEvent.mock.calls[0][0].allowedDecisions);
            } finally {
              unsubscribe();
              approvals.cancel(request.requestId);
              await waiting;
            }
            break;
          }
          case 'native activity entry': {
            await openLive();
            const [row] = agentActivityRowsWithEntries(
              [
                {
                  sessionId: threadId,
                  isLoaded: true,
                  lifecycleState: 'review_pending',
                  pendingReview: true,
                },
              ],
              () => new Map([[threadId, store.listEventPayloads(threadId)]]),
            );
            published = observedIds(row?.entry?.allowedDecisions);
            break;
          }
          case 'relayed approval notification':
          case 'Web Push':
          case 'APNs alert':
          case 'FCM alert':
          case 'desktop notification feed': {
            const waiting = approvals.registerForAnswer(request.requestId, {
              metadata: {
                agentName: 'Fixture agent',
                conversationId: threadId,
                orchestrationThreadId: threadId,
                source: 'runtime',
                title: request.title,
              },
            });
            try {
              await openLive(request);
              await notifications.drainAsyncDispatch();
              const [notification] = (await notifications.list()).filter(
                (row) => row.metadata?.requestKind === 'orchestration',
              );
              if (!notification)
                throw new Error('No relayed approval notification');
              if (producer === 'relayed approval notification') {
                published = observedIds(
                  notification.metadata?.allowedDecisions as
                    | AllowedApprovalDecision[]
                    | undefined,
                );
              } else if (producer === 'Web Push') {
                published =
                  composeWebPushPayload(notification)?.payload.allowedDecisions;
              } else if (producer === 'FCM alert') {
                published = await deliveredFcmChoices(tmp, notification);
              } else if (producer === 'desktop notification feed') {
                const channel = new DesktopHostChannel();
                const surface = 'local:desktop-fixture';
                channel.read(surface, 0);
                await channel.deliver(
                  notification,
                  deliveryEnvelopeFor(notification).envelope,
                  [{ surface, ref: surface, hideContent: true }],
                );
                const [entry] = channel.read(surface, 0).entries;
                published =
                  entry?.kind === 'alert' ? entry.allowedDecisions : undefined;
              } else {
                const payload = JSON.parse(
                  composeApnsAlertPlaintext({
                    stationId: 'fixture',
                    notification,
                    urgency: 'attention',
                    hideContent: true,
                    now: 1,
                  }),
                );
                published = payload.allowedDecisions?.split(',');
              }
            } finally {
              approvals.cancel(request.requestId);
              await waiting;
            }
            break;
          }
        }
        expect(published).toEqual(expected);
      } finally {
        controller.abort();
        unwire();
        await notifications.shutdown();
      }
    },
  );

  test('a huge single delta is split into plain-string chunks, never spilled', async () => {
    // Mixed scripts and escapes: CJK is 3 bytes per character, a quote or a
    // newline 2, a control character 6.
    const delta = '回答 "quoted"\n\u0001 text '.repeat(40_000);
    adapter.events.push({
      eventId: 'huge-delta',
      provider: 'claude',
      threadId,
      turnId: 'turn-1',
      itemId: 'item-1',
      createdAt: at(),
      method: 'content.text-delta',
      delta,
    } as CanonicalRuntimeEvent);
    adapter.events.push({
      eventId: 'turn-done',
      provider: 'claude',
      threadId,
      turnId: 'turn-1',
      createdAt: at(),
      method: 'turn.completed',
      status: 'completed',
    } as CanonicalRuntimeEvent);
    await vi.waitFor(() =>
      expect(stored().some((e) => e.payload.method === 'turn.completed')).toBe(
        true,
      ),
    );
    const deltas = stored().filter(
      (e) => e.payload.method === 'content.text-delta',
    );
    expect(deltas.length).toBeGreaterThan(1);
    for (const event of deltas) {
      const text = (event.payload as { delta?: unknown }).delta;
      expect(typeof text).toBe('string');
      expect(event.payload.spilledContent).toBeUndefined();
      expect(
        Buffer.byteLength(JSON.stringify(event.payload)),
      ).toBeLessThanOrEqual(EVENT_STORED_TARGET_BYTES);
      expect(Buffer.byteLength(JSON.stringify(text)) - 2).toBeLessThanOrEqual(
        DELTA_SPLIT_MAX_BYTES,
      );
    }
    expect(
      deltas.map((e) => (e.payload as { delta: string }).delta).join(''),
    ).toBe(delta);
    expect(deltas[0]!.id).toBe('huge-delta');
    expect(deltas[1]!.id).toBe('huge-delta:1');
    // The live frames carried the same plain strings.
    const liveDeltas = frames.filter((e) => e.method === 'content.text-delta');
    expect(
      liveDeltas.every(
        (e) => typeof (e as { delta?: unknown }).delta === 'string',
      ),
    ).toBe(true);
  });

  test('a large approval reaches the bus and the store as the same small form', async () => {
    const content = 'const x = 1;\n'.repeat(80_000);
    adapter.events.push({
      eventId: 'open-write',
      provider: 'claude',
      threadId,
      turnId: 'turn-1',
      createdAt: at(),
      requestId: 'req-write',
      method: 'request.opened',
      requestType: 'approval',
      title: 'Allow Write',
      payload: {
        toolName: 'Write',
        toolCallId: 'toolu_1',
        toolInput: { file_path: '/repo/big.ts', content },
        suggestions: [],
      },
    } as CanonicalRuntimeEvent);
    await vi.waitFor(() =>
      expect(stored().some((e) => e.payload.method === 'request.opened')).toBe(
        true,
      ),
    );
    const frame = frames.find((e) => e.method === 'request.opened')!;
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(
      EVENT_STORED_TARGET_BYTES,
    );
    const persisted = stored().find(
      (e) => e.payload.method === 'request.opened',
    )!;
    expect(persisted.payload).toEqual(frame);
    const toolInput =
      frame.method === 'request.opened' ? frame.payload?.toolInput : undefined;
    expect(
      isRuntimeEventContentRef(
        toolInput && typeof toolInput === 'object' && 'content' in toolInput
          ? toolInput.content
          : undefined,
      ),
    ).toBe(true);
    const [resolved] = store.resolveEventContent([persisted]);
    expect(
      (resolved!.payload as { payload: { toolInput: { content: string } } })
        .payload.toolInput.content,
    ).toBe(content);
  });

  test('a 100 KB tool result no longer interrupts the stream', async () => {
    adapter.events.push({
      eventId: 'big-result',
      provider: 'claude',
      threadId,
      turnId: 'turn-1',
      createdAt: at(),
      method: 'tool.completed',
      toolCallId: 'huge-tool',
      itemId: 'huge-tool',
      toolName: 'read_file',
      status: 'success',
      output: 'x'.repeat(100_000),
    } as CanonicalRuntimeEvent);
    adapter.events.push({
      eventId: 'after-result',
      provider: 'claude',
      threadId,
      turnId: 'turn-1',
      itemId: 'item-2',
      createdAt: at(),
      method: 'content.text-delta',
      delta: 'still streaming',
    } as CanonicalRuntimeEvent);
    await vi.waitFor(() =>
      expect(stored().some((e) => e.id === 'after-result')).toBe(true),
    );
    expect(stored().some((e) => e.id === 'big-result')).toBe(true);
    expect(
      stored().some(
        (e) =>
          e.payload.method === 'runtime.warning' &&
          (e.payload as { code?: string }).code ===
            'adapter-event-stream-interrupted',
      ),
    ).toBe(false);
  });

  describe('allowing a request whose content was stored out of line', () => {
    const openBigWrite = async () => {
      adapter.events.push({
        eventId: 'open-big',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: at(),
        requestId: 'req-big',
        method: 'request.opened',
        requestType: 'approval',
        title: 'Allow Write',
        payload: {
          toolName: 'Write',
          toolCallId: 'toolu_big',
          toolInput: { file_path: '/repo/x.ts', content: 'y'.repeat(200_000) },
          suggestions: [],
        },
      } as CanonicalRuntimeEvent);
      await vi.waitFor(() =>
        expect(stored().some((e) => e.id === 'open-big')).toBe(true),
      );
      return stored().find((e) => e.id === 'open-big')!.payload;
    };

    test.each(['blockedPath', 'decisionReason', 'matchedAskRule'])(
      'a spilled %s makes the request need loading before Allow',
      async (field) => {
        adapter.events.push({
          eventId: `open-${field}`,
          provider: 'claude',
          threadId,
          turnId: 'turn-1',
          createdAt: at(),
          requestId: `req-${field}`,
          method: 'request.opened',
          requestType: 'approval',
          title: 'Allow Bash',
          payload: {
            toolName: 'Bash',
            toolInput: { command: 'ls' },
            [field]: 'z'.repeat(30_000),
          },
        } as CanonicalRuntimeEvent);
        await vi.waitFor(() =>
          expect(stored().some((e) => e.id === `open-${field}`)).toBe(true),
        );
        await expect(
          service.dispatch({
            type: 'respondToRequest',
            threadId,
            requestId: `req-${field}`,
            expectedRequestEventId: `open-${field}`,
            decision: 'accept',
          }),
        ).rejects.toMatchObject({ code: 'request_content_not_loaded' });
      },
    );

    test('refuses an accept without the viewed-content digest', async () => {
      await openBigWrite();
      await expect(
        service.dispatch({
          type: 'respondToRequest',
          threadId,
          requestId: 'req-big',
          expectedRequestEventId: 'open-big',
          decision: 'accept',
        }),
      ).rejects.toMatchObject({ code: 'request_content_not_loaded' });
      expect(adapter.respondToRequest).not.toHaveBeenCalled();
    });

    test('refuses a digest of a different event', async () => {
      await openBigWrite();
      await expect(
        service.dispatch({
          type: 'respondToRequest',
          threadId,
          requestId: 'req-big',
          expectedRequestEventId: 'open-big',
          decision: 'acceptForSession',
          viewedContentDigest: `sha256-${'0'.repeat(64)}`,
        }),
      ).rejects.toMatchObject({ code: 'request_content_not_loaded' });
      expect(adapter.respondToRequest).not.toHaveBeenCalled();
    });

    test('accepts with the digest a client computes from the live frame', async () => {
      const stored = await openBigWrite();
      // The client hashes the event as it arrived (an SSE frame, parsed);
      // the server hashes its stored row. They must agree.
      const frame = JSON.parse(
        JSON.stringify(frames.find((e) => e.eventId === 'open-big')),
      );
      const clientDigest = await computeViewedContentDigest(frame);
      expect(clientDigest).toBe(storedEventDigest(stored));
      await service.dispatch({
        type: 'respondToRequest',
        threadId,
        requestId: 'req-big',
        expectedRequestEventId: 'open-big',
        decision: 'accept',
        viewedContentDigest: clientDigest,
      });
      expect(adapter.respondToRequest).toHaveBeenCalledWith(
        threadId,
        'req-big',
        'accept',
      );
    });

    test('a decline never needs the digest', async () => {
      await openBigWrite();
      await service.dispatch({
        type: 'respondToRequest',
        threadId,
        requestId: 'req-big',
        decision: 'decline',
      });
      expect(adapter.respondToRequest).toHaveBeenCalledWith(
        threadId,
        'req-big',
        'decline',
      );
    });
  });

  describe('residual refusal keeps the stream running', () => {
    const warnings = () =>
      stored()
        .map((e) => e.payload)
        .filter((e) => e.method === 'runtime.warning')
        .map((e) => (e as { code?: string }).code);
    const pushNext = () =>
      adapter.events.push({
        eventId: 'next-event',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        itemId: 'item-next',
        createdAt: at(),
        method: 'content.text-delta',
        delta: 'still here',
      } as CanonicalRuntimeEvent);

    test('an approval over the per-event ceiling is declined, not stranded', async () => {
      adapter.events.push({
        eventId: 'open-huge',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: at(),
        requestId: 'req-huge',
        method: 'request.opened',
        requestType: 'approval',
        title: 'Allow Write',
        payload: {
          toolName: 'Write',
          toolInput: { file_path: '/x', content: 'z'.repeat(17 * 1024 * 1024) },
        },
      } as CanonicalRuntimeEvent);
      pushNext();
      await vi.waitFor(() =>
        expect(stored().some((e) => e.id === 'next-event')).toBe(true),
      );
      expect(adapter.respondToRequest).toHaveBeenCalledWith(
        threadId,
        'req-huge',
        'decline',
      );
      expect(warnings()).toContain('request-too-large-to-show');
      expect(warnings()).not.toContain('adapter-event-stream-interrupted');
      expect(stored().some((e) => e.id === 'open-huge')).toBe(false);
    });

    test('a reply over the ceiling keeps its turn terminal, marked unavailable', async () => {
      adapter.events.push({
        eventId: 'done-huge',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: at(),
        method: 'turn.completed',
        status: 'completed',
        outputText: 'r'.repeat(17 * 1024 * 1024),
      } as CanonicalRuntimeEvent);
      await vi.waitFor(() =>
        expect(stored().some((e) => e.id === 'done-huge')).toBe(true),
      );
      const terminal = stored().find((e) => e.id === 'done-huge')!;
      expect((terminal.payload as { outputText?: unknown }).outputText).toEqual(
        {
          $stationContent: 1,
          unavailable: 'exceeds-ceiling',
        },
      );
      expect(warnings()).toContain('event-content-too-large');
    });

    test('a turn terminal too large outside its reply still persists', async () => {
      adapter.events.push({
        eventId: 'done-odd',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: at(),
        method: 'turn.completed',
        status: 'completed',
        finishReason: 'stop',
        outputText: 'short',
        metadata: { adapterNote: 'm'.repeat(100_000) },
      } as CanonicalRuntimeEvent);
      await vi.waitFor(() =>
        expect(stored().some((e) => e.id === 'done-odd')).toBe(true),
      );
      const terminal = stored().find((e) => e.id === 'done-odd')!.payload;
      expect(terminal).toMatchObject({
        method: 'turn.completed',
        turnId: 'turn-1',
        finishReason: 'stop',
        outputText: { $stationContent: 1, unavailable: 'exceeds-ceiling' },
      });
      expect((terminal as { metadata?: unknown }).metadata).toBeUndefined();
      expect(warnings()).toContain('event-content-too-large');
    });

    test('an adapter field over the backstop is skipped with a warning', async () => {
      // A field outside the contract: an adapter can still send one.
      const completed: CanonicalRuntimeEvent = {
        eventId: 'odd-event',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: at(),
        method: 'tool.completed',
        itemId: 'c1',
        toolCallId: 'c1',
        toolName: 'x',
        status: 'success',
        output: 'ok',
      };
      adapter.events.push(
        Object.assign(completed, { adapterNote: 'n'.repeat(100_000) }),
      );
      pushNext();
      await vi.waitFor(() =>
        expect(stored().some((e) => e.id === 'next-event')).toBe(true),
      );
      expect(warnings()).toContain('event-not-stored');
      expect(warnings()).not.toContain('adapter-event-stream-interrupted');
    });
  });

  describe('Codex command approvals in their real wire shape', () => {
    // CommandExecutionRequestApprovalParams from `codex app-server
    // generate-ts` (codex-cli 0.163.0): `commandActions` repeats the command.
    const approval = (size: number) => {
      const command = `printf '%s' ${'x'.repeat(size)}`;
      const event = mapServerRequestToEvent(
        threadId,
        `req-codex-${size}`,
        'item/commandExecution/requestApproval',
        {
          kind: 'command',
          threadId: 'codex-thread',
          turnId: 'turn-1',
          itemId: 'cmd-1',
          startedAtMs: 1_790_000_000_000,
          approvalId: null,
          environmentId: null,
          reason: null,
          command,
          cwd: '/repo',
          commandActions: [{ type: 'unknown', command }],
          proposedExecpolicyAmendment: null,
          proposedNetworkPolicyAmendments: null,
        },
        at(),
      )!;
      // The queue adapter here is the session's engine.
      return {
        ...event,
        provider: 'claude' as const,
        eventId: `open-codex-${size}`,
        turnId: 'turn-1',
      };
    };

    test.each([30 * 1024, 70 * 1024, 200 * 1024])(
      'a %i-byte command is stored, survives a reload whole, and is approvable with the digest',
      async (size) => {
        const event = approval(size);
        adapter.events.push(event as CanonicalRuntimeEvent);
        await vi.waitFor(() =>
          expect(stored().some((e) => e.id === event.eventId)).toBe(true),
        );
        const persisted = stored().find((e) => e.id === event.eventId)!;
        expect(
          Buffer.byteLength(JSON.stringify(persisted.payload)),
        ).toBeLessThanOrEqual(EVENT_STORED_TARGET_BYTES);
        const window = store.listEventWindowByTurn(threadId, { turnLimit: 1 });
        const reloaded = window.events.find((e) => e.id === event.eventId)!;
        expect(reloaded.elided).toBeUndefined();
        expect(reloaded.payload.spilledContent).toBeDefined();
        const [resolved] = store.resolveEventContent([persisted]);
        expect(
          (resolved!.payload as { payload: Record<string, unknown> }).payload,
        ).toEqual(event.payload);
        await service.dispatch({
          type: 'respondToRequest',
          threadId,
          requestId: event.requestId,
          expectedRequestEventId: event.eventId,
          decision: 'accept',
          viewedContentDigest: await computeViewedContentDigest(
            JSON.parse(JSON.stringify(reloaded.payload)),
          ),
        });
        expect(adapter.respondToRequest).toHaveBeenCalledWith(
          threadId,
          event.requestId,
          'accept',
        );
      },
    );
  });

  test('a spilled form is answered with its content, without a digest', async () => {
    // Claude AskUserQuestion: the form is inline; the duplicated toolInput
    // (three 1.5 KB options per question) is what spills.
    const option = (n: number) => ({
      label: `Option ${n}`,
      description: 'd'.repeat(1_500),
    });
    const questions = [0, 1, 2].map((q) => ({
      question: `Question ${q}?`,
      header: `Q${q}`,
      multiSelect: false,
      options: [option(1), option(2), option(3)],
    }));
    const inputRequest = {
      schema: 'station.input-request/v1',
      source: 'harness:claude',
      requester: 'Claude',
      message: 'Answer these',
      body: {
        kind: 'form',
        fields: questions.map((q, i) => ({
          name: `q${i}`,
          title: q.question,
          required: true,
          kind: 'choice',
          options: q.options.map((o) => ({ value: o.label, label: o.label })),
        })),
      },
    };
    adapter.events.push({
      eventId: 'open-form',
      provider: 'claude',
      threadId,
      turnId: 'turn-1',
      createdAt: at(),
      requestId: 'req-form',
      method: 'request.opened',
      requestType: 'approval',
      title: 'Answer these',
      payload: {
        inputRequest,
        toolName: 'AskUserQuestion',
        toolInput: { questions, padding: 'p'.repeat(20_000) },
      },
    } as CanonicalRuntimeEvent);
    await vi.waitFor(() =>
      expect(stored().some((e) => e.id === 'open-form')).toBe(true),
    );
    const persisted = stored().find((e) => e.id === 'open-form')!;
    expect(persisted.payload.spilledContent).toBeDefined();
    expect(
      (persisted.payload as { payload: { inputRequest: unknown } }).payload
        .inputRequest,
    ).toEqual(inputRequest);
    await service.dispatch({
      type: 'respondToRequest',
      threadId,
      requestId: 'req-form',
      expectedRequestEventId: 'open-form',
      decision: 'accept',
      content: { q0: 'Option 1', q1: 'Option 2', q2: 'Option 3' },
    });
    expect(adapter.respondToRequest).toHaveBeenCalledWith(
      threadId,
      'req-form',
      'accept',
      expect.objectContaining({ inputContent: expect.anything() }),
    );
  });

  test('an assistant turn read returns the exact spilled reply', async () => {
    const reply = 'Exact answer line.\n'.repeat(15_000);
    adapter.events.push({
      eventId: 'turn-done-big',
      provider: 'claude',
      threadId,
      turnId: 'turn-1',
      createdAt: at(),
      method: 'turn.completed',
      status: 'completed',
      outputText: reply,
    } as CanonicalRuntimeEvent);
    await vi.waitFor(() =>
      expect(stored().some((e) => e.id === 'turn-done-big')).toBe(true),
    );
    const turn = await service.sessionQueries.readAssistantTurn(
      { type: 'assistant-turn', threadId, turnId: 'turn-1' },
      sessionReadAuthorityFromRequest(
        LOCAL_OPERATOR_PRINCIPAL_ID,
        undefined,
        undefined,
      ),
    );
    expect(turn.status).toBe('found');
    const text = (
      turn as { message: { parts: Array<{ text?: string }> } }
    ).message.parts
      .map((part) => part.text ?? '')
      .join('');
    expect(text).toBe(reply);
  });

  describe('a Codex file change approved over its bound call', () => {
    // FileChangeRequestApprovalParams (codex-cli 0.163.0) carries only the
    // item id; the diff is the bound tool.started's arguments.
    const diff = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [
        `src/file-${i}.ts`,
        { kind: 'update', unified_diff: `+${'line\n'.repeat(5_000)}` },
      ]),
    );
    const openFileChange = async () => {
      adapter.events.push({
        eventId: 'start-fc',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        itemId: 'item-fc',
        createdAt: at(),
        method: 'tool.started',
        toolCallId: 'item-fc',
        toolName: 'apply_patch',
        arguments: { changes: diff },
      } as CanonicalRuntimeEvent);
      const opened = mapServerRequestToEvent(
        threadId,
        'req-fc',
        'item/fileChange/requestApproval',
        {
          threadId: 'codex-thread',
          turnId: 'turn-1',
          itemId: 'item-fc',
          reason: null,
        },
        at(),
      )!;
      adapter.events.push({
        ...opened,
        provider: 'claude',
        eventId: 'open-fc',
        turnId: 'turn-1',
      } as CanonicalRuntimeEvent);
      await vi.waitFor(() =>
        expect(stored().some((e) => e.id === 'open-fc')).toBe(true),
      );
      const request = stored().find((e) => e.id === 'open-fc')!.payload;
      expect(request.spilledContent).toBeUndefined();
      expect(
        stored().find((e) => e.id === 'start-fc')!.payload.spilledContent,
      ).toBeDefined();
      return request;
    };
    const withServer = async (run: (apiBase: string) => Promise<void>) => {
      const app = new Hono();
      app.route(
        '/api/orchestration',
        createOrchestrationRoutes(service, {
          eventBus: bus,
          logger: { debug: vi.fn() },
          getUserId: () => LOCAL_OPERATOR_PRINCIPAL_ID,
          isRequestPrincipalCurrent: () => true,
        }),
      );
      const listener = serve({
        fetch: app.fetch,
        hostname: '127.0.0.1',
        port: 0,
      });
      await once(listener, 'listening');
      const { port } = listener.address() as { port: number };
      try {
        await run(`http://127.0.0.1:${port}`);
      } finally {
        await new Promise((resolve) => listener.close(resolve));
      }
    };

    // The approval inbox reads the real service binding: a card built
    // before the spilled bound call arrives offers Allow, and is rewritten
    // to offer only Deny when that call is stored.
    test('the inbox card follows the real binding when a spilled bound call arrives late', async () => {
      const notifications = new NotificationService(
        bus,
        makeTempDir('inbox-binding-'),
        999_999,
        { acquireMutationLock: async () => async () => {} },
      );
      const provider = new ApprovalInboxNotificationProvider({
        approvalRegistry: { has: () => false, resolve: () => false },
        orchestrationService: service,
      });
      notifications.addProvider(provider);
      const unwire = wireApprovalInboxNotifications(
        bus,
        provider,
        notifications,
        { debug: vi.fn(), warn: vi.fn() },
      );
      await notifications.start();
      const labels = async () => {
        await notifications.drainAsyncDispatch();
        const [card] = await notifications.list();
        return card?.actions?.map((action) => action.label);
      };
      try {
        const opened = mapServerRequestToEvent(
          threadId,
          'req-inbox',
          'item/fileChange/requestApproval',
          {
            threadId: 'codex-thread',
            turnId: 'turn-1',
            itemId: 'item-inbox',
            reason: null,
          },
          at(),
        )!;
        adapter.events.push({
          ...opened,
          provider: 'claude',
          eventId: 'open-inbox',
          turnId: 'turn-1',
        } as CanonicalRuntimeEvent);
        await vi.waitFor(async () =>
          expect(await labels()).toContain('Allow once'),
        );
        adapter.events.push({
          eventId: 'start-inbox',
          provider: 'claude',
          threadId,
          turnId: 'turn-1',
          itemId: 'item-inbox',
          createdAt: at(),
          method: 'tool.started',
          toolCallId: 'item-inbox',
          toolName: 'apply_patch',
          arguments: { changes: diff },
        } as CanonicalRuntimeEvent);
        await vi.waitFor(async () => expect(await labels()).toEqual(['Deny']));
      } finally {
        unwire();
        await notifications.shutdown();
      }
    });

    test('exact inspection identifies the full bound tool content required for an allow', async () => {
      const request = await openFileChange();
      const authority = sessionReadAuthorityFromRequest(
        LOCAL_OPERATOR_PRINCIPAL_ID,
        undefined,
        undefined,
      );
      const reference = {
        threadId,
        requestId: 'req-fc',
        requestEventId: request.eventId,
      };
      const binding = service.readApprovalContentBinding(
        threadId,
        reference.requestId,
        authority,
      );
      expect(binding?.required).toBe(true);
      const inspection = service.inspectAttentionRequest(reference, authority);
      expect(inspection).toMatchObject({
        state: 'open',
        approvalContentDigest: binding!.viewedContentDigest,
        allowedDecisions: expect.arrayContaining([
          expect.objectContaining({ decision: 'accept' }),
        ]),
      });
    });

    test('the HTTP command route refuses an accept without the digest', async () => {
      await openFileChange();
      await withServer(async (apiBase) => {
        const response = await fetch(`${apiBase}/api/orchestration/commands`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'respondToRequest',
            threadId,
            requestId: 'req-fc',
            expectedRequestEventId: 'open-fc',
            decision: 'accept',
          }),
        });
        const body = await response.clone().text();
        expect(response.status, body).toBe(409);
        expect(await response.json()).toMatchObject({
          code: 'request_content_not_loaded',
        });
      });
      expect(adapter.respondToRequest).not.toHaveBeenCalled();
    });

    test('accepts with the digest covering the bound call', async () => {
      const request = await openFileChange();
      const bound = stored()
        .filter((e) => e.id === 'start-fc')
        .map((e) => e.payload);
      await service.dispatch({
        type: 'respondToRequest',
        threadId,
        requestId: 'req-fc',
        expectedRequestEventId: 'open-fc',
        decision: 'accept',
        viewedContentDigest: await computeViewedContentDigest(
          JSON.parse(JSON.stringify(request)),
          bound,
        ),
      });
      expect(adapter.respondToRequest).toHaveBeenCalledWith(
        threadId,
        'req-fc',
        'accept',
      );
    });

    const cliRespond = (apiBase: string) =>
      runApprovalsCommand(apiBase, {
        flags: { json: true },
        positionals: ['respond', threadId, 'req-fc', 'accept'],
        flagValues: {},
      } as never);

    test('the CLI loads the bound content and its accept is admitted', async () => {
      await openFileChange();
      const write = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      try {
        await withServer(cliRespond);
      } finally {
        write.mockRestore();
      }
      expect(adapter.respondToRequest).toHaveBeenCalledWith(
        threadId,
        'req-fc',
        'accept',
        expect.anything(),
      );
    });

    test('a CLI that could not load the content is refused by the server', async () => {
      await openFileChange();
      const db = new DatabaseSync(join(tmp, 'orchestration.sqlite'));
      db.prepare(
        'DELETE FROM orchestration_event_content WHERE thread_id = ?',
      ).run(threadId);
      db.close();
      await withServer(async (apiBase) => {
        await expect(cliRespond(apiBase)).rejects.toThrow();
      });
      expect(adapter.respondToRequest).not.toHaveBeenCalled();
    });
  });

  describe('the client loads and echoes the server-defined binding', () => {
    const serveRoutes = async <T>(run: (apiBase: string) => Promise<T>) => {
      const app = new Hono();
      app.route(
        '/api/orchestration',
        createOrchestrationRoutes(service, {
          eventBus: bus,
          logger: { debug: vi.fn() },
          getUserId: () => LOCAL_OPERATOR_PRINCIPAL_ID,
          isRequestPrincipalCurrent: () => true,
        }),
      );
      const listener = serve({
        fetch: app.fetch,
        hostname: '127.0.0.1',
        port: 0,
      });
      await once(listener, 'listening');
      const { port } = listener.address() as { port: number };
      try {
        return await run(`http://127.0.0.1:${port}`);
      } finally {
        await new Promise((resolve) => listener.close(resolve));
      }
    };
    const allowAsClient = (requestId: string, requestEventId: string) =>
      serveRoutes(async (apiBase) => {
        const loaded = await loadApprovalContent(apiBase, threadId, requestId);
        expect(loaded.binding.required).toBe(true);
        await service.dispatch({
          type: 'respondToRequest',
          threadId,
          requestId,
          expectedRequestEventId: requestEventId,
          decision: 'accept',
          viewedContentDigest: loaded.viewedContentDigest,
        });
      });
    const waitStored = (id: string) =>
      vi.waitFor(() => expect(stored().some((e) => e.id === id)).toBe(true));

    test('(a) a Codex command whose request spills but whose bound call does not', async () => {
      const command = `cat > f <<'EOF2'\n${'x'.repeat(10 * 1024)}\nEOF2`;
      adapter.events.push({
        eventId: 'start-a',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: at(),
        method: 'tool.started',
        toolCallId: 'cmd-a',
        toolName: 'shell_exec',
        arguments: { command, cwd: '/repo' },
      } as CanonicalRuntimeEvent);
      const opened = mapServerRequestToEvent(
        threadId,
        'req-a',
        'item/commandExecution/requestApproval',
        {
          kind: 'command',
          threadId: 'codex-thread',
          turnId: 'turn-1',
          itemId: 'cmd-a',
          startedAtMs: 1_790_000_000_000,
          command,
          cwd: '/repo',
          commandActions: [{ type: 'unknown', command }],
        },
        at(),
      )!;
      adapter.events.push({
        ...opened,
        provider: 'claude',
        eventId: 'open-a',
        turnId: 'turn-1',
      } as CanonicalRuntimeEvent);
      await waitStored('open-a');
      await allowAsClient('req-a', 'open-a');
      expect(adapter.respondToRequest).toHaveBeenCalledWith(
        threadId,
        'req-a',
        'accept',
      );
    });

    test('(b) a Claude Write with no tool.started yet', async () => {
      adapter.events.push({
        eventId: 'open-b',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: at(),
        requestId: 'req-b',
        method: 'request.opened',
        requestType: 'approval',
        title: 'Allow Write',
        payload: {
          toolCallId: 'call-b',
          toolName: 'Write',
          toolInput: { file_path: '/a', content: 'c'.repeat(40_000) },
          suggestions: [],
        },
      } as CanonicalRuntimeEvent);
      await waitStored('open-b');
      await allowAsClient('req-b', 'open-b');
      expect(adapter.respondToRequest).toHaveBeenCalledWith(
        threadId,
        'req-b',
        'accept',
      );
    });

    test('(c) two tool.started for one call id', async () => {
      for (const [id, fill] of [
        ['s1', 'a'],
        ['s2', 'b'],
      ] as const)
        adapter.events.push({
          eventId: id,
          provider: 'claude',
          threadId,
          turnId: 'turn-1',
          createdAt: at(),
          method: 'tool.started',
          toolCallId: 'call-c',
          toolName: 'edit',
          arguments: { rawInput: { content: fill.repeat(40_000) } },
        } as CanonicalRuntimeEvent);
      adapter.events.push({
        eventId: 'open-c',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: at(),
        requestId: 'req-c',
        method: 'request.opened',
        requestType: 'approval',
        title: 'Allow edit',
        payload: { toolCallId: 'call-c', toolName: 'edit', options: [] },
      } as CanonicalRuntimeEvent);
      await waitStored('open-c');
      await allowAsClient('req-c', 'open-c');
      expect(adapter.respondToRequest).toHaveBeenCalledWith(
        threadId,
        'req-c',
        'accept',
      );
    });

    test('a bound call that arrives after loading is refused, then admitted after reloading', async () => {
      adapter.events.push({
        eventId: 'open-late',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: at(),
        requestId: 'req-late',
        method: 'request.opened',
        requestType: 'approval',
        title: 'Allow Write',
        payload: {
          toolCallId: 'call-late',
          toolName: 'Write',
          toolInput: { file_path: '/a', content: 'c'.repeat(40_000) },
        },
      } as CanonicalRuntimeEvent);
      await waitStored('open-late');
      const early = await serveRoutes((apiBase) =>
        loadApprovalContent(apiBase, threadId, 'req-late'),
      );
      adapter.events.push({
        eventId: 'start-late',
        provider: 'claude',
        threadId,
        turnId: 'turn-1',
        createdAt: at(),
        method: 'tool.started',
        toolCallId: 'call-late',
        toolName: 'Write',
        arguments: { file_path: '/a', content: 'd'.repeat(40_000) },
      } as CanonicalRuntimeEvent);
      await waitStored('start-late');
      await expect(
        service.dispatch({
          type: 'respondToRequest',
          threadId,
          requestId: 'req-late',
          expectedRequestEventId: 'open-late',
          decision: 'accept',
          viewedContentDigest: early.viewedContentDigest,
        }),
      ).rejects.toMatchObject({ code: 'request_content_not_loaded' });
      await allowAsClient('req-late', 'open-late');
      expect(adapter.respondToRequest).toHaveBeenCalledWith(
        threadId,
        'req-late',
        'accept',
      );
    });
  });
});
