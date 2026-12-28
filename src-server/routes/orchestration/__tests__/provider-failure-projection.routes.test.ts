import { join } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { turnPatchCommentContext } from '@kontourai/station-contracts/diff-comment';
import { environmentId } from '@kontourai/station-contracts/execution-target';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ProviderSessionStartingError } from '../../../providers/adapter-shape.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { TurnPatchComments } from '../../../services/checkpoints/turn-patch-comments.js';
import { AdoptionEngineNotReadyError } from '../../../services/orchestration/attached-session-adoption.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import {
  OrchestrationCommandDispatchError,
  OrchestrationService,
} from '../../../services/orchestration/orchestration-service.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const services: OrchestrationService[] = [];
const eventStores: EventStore[] = [];
// First, so that its folders go after the stores below are closed.
const makeTempDir = trackTempDirs();
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.shutdown()));
  await Promise.all(eventStores.splice(0).map((store) => store.close()));
  vi.restoreAllMocks();
});

const routes = [
  [
    'foreground',
    '/chat',
    {
      clientTurnId: 'projection-key',
      conversationId: 'conversation:failure',
      message: 'Continue',
      target: { environment: { kind: 'current' }, agent: 'codex' },
    },
  ],
  [
    'handoff',
    '/conversations/conversation%3Afailure/handoff',
    {
      message: 'Continue',
      idempotencyKey: 'handoff-failure-key',
      target: { environment: { kind: 'current' }, agent: 'codex' },
    },
  ],
  [
    'continue',
    '/chat/conversation%3Afailure/continue',
    { message: 'Continue', clientTurnId: 'projection-key' },
  ],
  [
    'receipt',
    '/commands',
    { type: 'interruptTurn', threadId: 'conversation:failure' },
  ],
] as const;

describe('failure classification HTTP projections', () => {
  it('projects an engine-not-ready refusal from adoption dispatch', async () => {
    const eventBus = new EventBus();
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
      eventBus,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    services.push(service);
    const failure = new AdoptionEngineNotReadyError(
      'codex',
      'credentials missing',
    );
    const dispatch = vi
      .spyOn(service, 'dispatchWithReceipt')
      .mockRejectedValue(failure);
    const app = createOrchestrationRoutes(service, {
      eventBus,
      logger: { debug: vi.fn() },
      getUserId: () => 'failure-owner',
    });
    const response = await app.request('/commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'adoptSession',
        sourceThreadId: 'external:codex:source',
        idempotencyKey: '77777777-7777-4777-8777-777777777777',
      }),
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      success: false,
      code: 'continuation_engine_not_ready',
      kind: 'unavailable',
      retryable: true,
      failurePhase: 'refused',
    });
  });

  it.each(routes)(
    '%s preserves a computed pre-effect refusal',
    async (name, path, body) => {
      const eventBus = new EventBus();
      const service = new OrchestrationService({
        adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
        eventBus,
        logger: { debug: vi.fn(), warn: vi.fn() },
      });
      services.push(service);
      const receipt = {
        commandId: 'refusal-command',
        threadId: 'conversation:failure',
        commandType: 'sendTurn' as const,
        status: 'rejected' as const,
        createdAt: '2026-10-18T00:00:00.000Z',
      };
      const refusal = new ProviderSessionStartingError();
      const failure = new OrchestrationCommandDispatchError(
        refusal.message,
        receipt,
        undefined,
        'persisted',
        false,
        refusal.code,
        refusal,
      );
      const dispatch = vi
        .spyOn(service, 'dispatchWithReceipt')
        .mockRejectedValue(failure);
      const foreground = vi.fn(async () => {
        throw failure;
      });
      const handoff = vi.fn(async () => {
        throw failure;
      });
      const continuation = vi.fn(async () => {
        throw failure;
      });
      const app = createOrchestrationRoutes(service, {
        eventBus,
        logger: { debug: vi.fn() },
        getUserId: () => 'failure-owner',
        executeForegroundMessage: foreground,
        handoffConversation: handoff,
        continueForegroundMessage: continuation,
      });
      const response = await app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(
        name === 'foreground'
          ? foreground
          : name === 'handoff'
            ? handoff
            : name === 'continue'
              ? continuation
              : dispatch,
      ).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(name === 'handoff' ? 409 : 400);
      const envelope = await response.json();
      expect(envelope).toMatchObject({
        success: false,
        code: 'provider_session_starting',
        kind: 'busy',
        retryable: true,
        failurePhase: 'refused',
      });
      if (name === 'receipt')
        expect(envelope).toMatchObject({ receipt, receiptStatus: 'persisted' });
    },
  );

  it.each(routes)(
    '%s preserves invocation uncertainty as a separate phase',
    async (name, path, body) => {
      const eventBus = new EventBus();
      const service = new OrchestrationService({
        adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
        eventBus,
        logger: { debug: vi.fn(), warn: vi.fn() },
      });
      services.push(service);
      const knownSession = {
        threadId: 'conversation:failure',
        provider: 'claude' as const,
        status: 'ready' as const,
        createdAt: '2026-10-18T00:00:00.000Z',
        updatedAt: '2026-10-18T00:00:00.000Z',
      };
      const failure = new OrchestrationCommandDispatchError(
        name === 'receipt'
          ? 'Session started; receipt persistence is unavailable.'
          : 'PRIVATE_PROVIDER_DETAIL',
        {
          commandId: 'uncertain-command',
          threadId: 'conversation:failure',
          commandType: 'sendTurn',
          status: 'failed',
          createdAt: '2026-10-18T00:00:00.000Z',
        },
        name === 'receipt' ? knownSession : undefined,
        'persisted',
        name !== 'receipt',
      );
      const dispatch = vi
        .spyOn(service, 'dispatchWithReceipt')
        .mockRejectedValue(failure);
      const foreground = vi.fn(async () => {
        throw failure;
      });
      const handoff = vi.fn(async () => {
        throw failure;
      });
      const continuation = vi.fn(async () => {
        throw failure;
      });
      const app = createOrchestrationRoutes(service, {
        eventBus,
        logger: { debug: vi.fn() },
        getUserId: () => 'failure-owner',
        executeForegroundMessage: foreground,
        handoffConversation: handoff,
        continueForegroundMessage: continuation,
      });
      const response = await app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(
        name === 'foreground'
          ? foreground
          : name === 'handoff'
            ? handoff
            : name === 'continue'
              ? continuation
              : dispatch,
      ).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(name === 'receipt' ? 400 : 409);
      const envelope = await response.json();
      expect(envelope).toMatchObject({
        ...(name === 'receipt'
          ? {}
          : { code: 'foreground_message_indeterminate' }),
        outcome: 'indeterminate',
        kind: 'indeterminate',
        retryable: false,
        failurePhase: 'indeterminate',
      });
      expect(JSON.stringify(envelope)).not.toContain('PRIVATE_PROVIDER_DETAIL');
      if (name === 'receipt')
        expect(envelope).toMatchObject({ session: knownSession });
    },
  );
});

describe('foreground patch comment delivery', () => {
  it.each([
    'accepted',
    'same-send handoff',
    'refused',
    'removed',
    'partial',
    'refused lineage member',
    'accepting Session outside lineage',
    'member leaves lineage while waiting',
    'member loses authority while waiting',
  ] as const)(
    'records sentWith only after acceptance of an intact comment block (%s)',
    async (outcome) => {
      const home = makeTempDir('patch-comment-send-');
      const eventStore = new EventStore(join(home, 'orchestration.sqlite'));
      eventStores.push(eventStore);
      const eventBus = new EventBus();
      const service = new OrchestrationService({
        adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
        eventBus,
        eventStore,
        logger: { debug: vi.fn(), warn: vi.fn() },
      });
      services.push(service);
      const [, path, body] = routes[0];
      const owner = 'patch-review-owner';
      const executionSessionId = `${body.conversationId}:handoff`;
      service.seedSessionRecord({
        threadId: body.conversationId,
        provider: 'claude',
        ownerUserId: owner,
      });
      expect(
        service.canUserMutateSession(
          body.conversationId,
          owner,
          undefined,
          false,
        ),
      ).toBe(true);
      const refusedSessionId = `${body.conversationId}:refused`;
      const reserve = (
        predecessorSessionId: string,
        proposedSessionId: string,
        ownerUserId: string,
      ) => {
        eventStore.reserveNextConversationSession({
          conversationId: body.conversationId,
          predecessorSessionId,
          proposedSessionId,
          createdAt: '2026-12-11T00:00:00.000Z',
        });
        service.seedSessionRecord({
          threadId: proposedSessionId,
          provider: 'claude',
          ownerUserId,
        });
      };
      const reserveHandoff = () =>
        reserve(
          outcome === 'refused lineage member'
            ? refusedSessionId
            : body.conversationId,
          executionSessionId,
          owner,
        );
      if (outcome === 'refused lineage member') {
        reserve(body.conversationId, refusedSessionId, 'other-owner');
        expect(
          service.canUserMutateSession(
            refusedSessionId,
            owner,
            undefined,
            false,
          ),
        ).toBe(false);
      }
      if (outcome === 'accepting Session outside lineage') {
        service.seedSessionRecord({
          threadId: executionSessionId,
          provider: 'claude',
          ownerUserId: owner,
        });
      } else if (outcome !== 'same-send handoff') {
        reserveHandoff();
      }
      const scope = {
        tenantId: null,
        threadId: body.conversationId,
        turnId: 'reviewed-turn',
      };
      const observation = {
        patch:
          'diff --git a/readme.md b/readme.md\n--- a/readme.md\n+++ b/readme.md\n@@ -1 +1 @@\n-old\n+new\n',
        revision: 'a'.repeat(64),
      };
      const store = new TurnPatchComments(home);
      const createComment = async (threadId: string, body: string) => {
        const comment = await store.create(
          { ...scope, threadId },
          observation,
          {
            revision: observation.revision,
            filePath: 'readme.md',
            side: 'additions',
            lineNumber: 1,
            body,
          },
          owner,
          () => true,
        );
        if (!comment) throw new Error('Patch comment fixture was not stored');
        return comment;
      };
      const comment = await createComment(
        scope.threadId,
        'Review the new wording.',
      );
      const refusedComment =
        outcome === 'refused lineage member'
          ? await createComment(
              refusedSessionId,
              'Review the intermediate wording.',
            )
          : undefined;
      const acceptingComment = refusedComment
        ? await createComment(executionSessionId, 'Review the final wording.')
        : undefined;
      const readComment = (threadId: string = scope.threadId) =>
        store.list({ ...scope, threadId }, observation.revision)[0];
      if (
        outcome === 'member leaves lineage while waiting' ||
        outcome === 'member loses authority while waiting'
      ) {
        const markSent = store.markSent.bind(store);
        const members = service.conversationSessionIds.bind(service);
        const canMutate = service.canUserMutateSession.bind(service);
        vi.spyOn(store, 'markSent').mockImplementationOnce((...args) => {
          expect(args[0].threadId).toBe(scope.threadId);
          const pending = markSent(...args);
          // The route passed its initial gate. The writer is awaiting the
          // actual file lock when the new authorization facts become visible.
          if (outcome === 'member leaves lineage while waiting') {
            vi.spyOn(service, 'conversationSessionIds').mockImplementation(
              (id) =>
                members(id).filter((threadId) => threadId !== scope.threadId),
            );
          } else {
            vi.spyOn(service, 'canUserMutateSession').mockImplementation(
              (threadId, ...args) =>
                threadId !== scope.threadId && canMutate(threadId, ...args),
            );
          }
          return pending;
        });
      }
      let signalDispatch!: () => void;
      const dispatched = new Promise<void>((resolve) => {
        signalDispatch = resolve;
      });
      let releaseDispatch!: () => void;
      const dispatchReleased = new Promise<void>((resolve) => {
        releaseDispatch = resolve;
      });
      const app = new Hono();
      app.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
          kind: 'credential',
          authority: 'operator-credential',
          credential: 'operator-credential',
          source: 'bearer',
        });
        await next();
      });
      app.route(
        '/',
        createOrchestrationRoutes(service, {
          eventBus,
          logger: { debug: vi.fn() },
          getUserId: () => owner,
          isRequestPrincipalCurrent: () => true,
          turnPatchComments: {
            store,
            readPatch: async () => observation,
            requirePreview: () => {},
          },
          executeForegroundMessage: async (request) => {
            expect(request.personAuthored).toBe(true);
            signalDispatch();
            await dispatchReleased;
            if (outcome === 'refused') throw new ProviderSessionStartingError();
            if (outcome === 'same-send handoff') reserveHandoff();
            return {
              conversationId: body.conversationId,
              sessionId: executionSessionId,
              providerTurnId: 'accepted-turn',
              target: { kind: 'agent', id: agentId('codex') },
              resolution: {
                schemaVersion: 'station.execution-resolution/v1',
                resolvedAt: '2026-12-11T00:00:00.000Z',
                environmentId: environmentId('station-test'),
                agentId: agentId('codex'),
                engine: { kind: 'station' },
                provider: 'claude',
                modelLaunchPlan: {
                  kind: 'engine-selected',
                  evidence: 'adapter-declared',
                },
              },
            };
          },
        }),
      );
      const context = [comment, refusedComment, acceptingComment]
        .flatMap((entry) => (entry ? [turnPatchCommentContext(entry)] : []))
        .join('\n\n');
      const message =
        outcome === 'removed'
          ? 'Send without context.'
          : `Please review.\n\n${context}${outcome === 'partial' ? ' Extra text.' : ''}`;
      const response = app.request(path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-station-client-origin': '1;web',
        },
        body: JSON.stringify({ ...body, message }),
      });
      try {
        expect(
          await Promise.race([
            dispatched.then(() => 'dispatched'),
            Promise.resolve(response).then(
              async (early) => `HTTP ${early.status}: ${await early.text()}`,
            ),
          ]),
        ).toBe('dispatched');
        expect(readComment()).toEqual(comment);
      } finally {
        releaseDispatch();
      }
      expect((await response).status).toBe(outcome === 'refused' ? 400 : 200);
      expect(readComment()).toEqual(
        outcome === 'accepted' ||
          outcome === 'same-send handoff' ||
          refusedComment
          ? { ...comment, sentWith: body.clientTurnId }
          : comment,
      );
      if (refusedComment) {
        expect(service.conversationSessionIds(body.conversationId)).toContain(
          refusedSessionId,
        );
        expect(readComment(refusedSessionId)).toEqual(refusedComment);
        expect(readComment(executionSessionId)).toEqual({
          ...acceptingComment,
          sentWith: body.clientTurnId,
        });
      }
    },
  );
});
