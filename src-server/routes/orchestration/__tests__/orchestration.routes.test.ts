import { mkdtempSync, rmSync } from 'node:fs';
import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import { vi as vitestConfigVi } from 'vitest';
import { AttachmentStagingService } from '../../../services/orchestration/attachment-staging-service.js';
import { CreateRequestCapacityError } from '../../../services/orchestration/create-request-claims.js';

// This file exercises REAL SQLite EventStores per test (one writes 401
// 3KB rows synchronously). Under full-corpus worker contention the default
// 5s budgets red these tests with hook-chain timeout shapes while every
// focused run is green — 4 of 5 corpus runs on a quiet host (archive#2654).
// The budget below prices the fs work honestly; no assertion changes.
vitestConfigVi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAT_ATTACHMENT_MAX_COMMAND_JSON_BYTES } from '@kontourai/station-contracts/chat-attachment';
import type { ProviderSessionStartInput } from '@kontourai/station-contracts/provider';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { parseHostedTenantRegistry } from '@kontourai/station-contracts/tenancy';
import { inspectSteerInput, steerTurn } from '@kontourai/station-sdk/client';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { assembleTurnProvenanceEnvelopes } from '@kontourai/station-shared/turn-provenance-fold';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { readStreamUntil } from '../../../__test-utils__/sse-helpers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD } from '../../../constants.js';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterModelCatalog,
} from '../../../providers/adapter-shape.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { createHostedTenantMiddleware } from '../../../runtime/bootstrap/runtime-tenant-context.js';
import { setGrantedPairingScope } from '../../../security/pairing-route-scopes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { AnswerAssessmentUnavailableError } from '../../../services/evidence/answer-assessment-module.js';
import {
  ContinuationWorkspaceError,
  executeForegroundMessage as executeResolvedForegroundMessage,
  ForegroundMessageIndeterminateError,
  ForegroundMessageTurnIdentityUnavailableError,
} from '../../../services/execution-target/execution-target-execution.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { createServerLogReader } from '../../../services/infra/server-log-reader.js';
import {
  installServerLogSink,
  resetServerLogSinkForTests,
} from '../../../services/infra/server-log-store.js';
import { ContinuationPlaceRefusedError } from '../../../services/orchestration/attached-session-continuation-place.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import {
  EventStore,
  SESSION_EVENT_WINDOW_MAX_RESPONSE_BYTES,
} from '../../../services/orchestration/event-store.js';
import {
  AdoptionContinuationInProgressError,
  OrchestrationCommandDispatchError,
  OrchestrationService,
} from '../../../services/orchestration/orchestration-service.js';
import { OrchestrationStreamPresence } from '../../../services/orchestration/orchestration-stream-presence.js';
import { SessionInventoryReader } from '../../../services/orchestration/session-inventory-reader.js';
import { ProjectWorktreeDirectoryError } from '../../../services/projects/project-service.js';
import {
  AnswerShareService,
  NO_CHANNEL_LOG_OBSERVER,
} from '../../../services/share/answer-share-service.js';
import type { AnswerShareStore } from '../../../services/share/answer-share-store.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_TENANT_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { LOG_BINDING_KEYS } from '../../../utils/logger-correlation.js';
import { createEventStreamProducer } from '../events.js';
import {
  createOrchestrationRoutes,
  resolveStreamResumePlan,
} from '../orchestration.js';

/**
 * A service stub for a route that continues a chat: the caller may read and
 * change it, so the route's own change-rule check (asked before anything is
 * stored) passes and the test reaches what it is about.
 */
const READABLE_CHAT = {
  hasReadableSession: async () => true,
  ownerWritesInSomebodyElses: () => false,
  canUserEndSession: () => true,
  canUserMutateSession: () => true,
  currentConversationSessionId: (id: string) => id,
};

test.each([
  ['/chat', {}],
  ['/chat/background', {}],
  [
    '/chat/delegated',
    {
      delegation: {
        mode: 'isolated-child',
        depth: 1,
        maxDepth: 2,
        parentAgentSlug: 'parent',
        rootAgentSlug: 'root',
      },
    },
  ],
  ['/chat/conversation-a/continue', {}],
])('refuses a keyless send at %s before dispatch', async (route, extra) => {
  const execute = vi.fn().mockResolvedValue({
    conversationId: 'conversation-a',
    sessionId: 'session-a',
    providerTurnId: 'turn-a',
  });
  const app = createOrchestrationRoutes(
    {} as never,
    {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'owner',
      executeForegroundMessage: execute,
      continueForegroundMessage: execute,
      resolveRequestDelegation: async () => ({
        context: 'delegation' in extra ? extra.delegation : undefined,
        provenance: 'runtime-attested',
      }),
    } as never,
  );
  const response = await app.request(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: 'hello',
      target: { environment: { kind: 'current' }, agent: 'station' },
      ...extra,
    }),
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    code: 'client_turn_key_required',
  });
  expect(execute).not.toHaveBeenCalled();
});

test('reports a delegated engine start capacity refusal as retryable', async () => {
  const app = createOrchestrationRoutes({ ...READABLE_CHAT } as never, {
    eventBus: new EventBus(),
    logger: { debug: vi.fn() },
    getUserId: () => 'operator',
    delegateTask: async () => {
      throw Object.assign(new Error('Engine start was refused'), {
        code: 'resource_engine_start_capacity',
      });
    },
  });
  const response = await app.request('/delegations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      clientTurnId: 'engine-capacity-key',
      prompt: 'hello',
      target: { environment: { kind: 'current' }, agent: 'station' },
    }),
  });
  expect(response.status).toBe(503);
  await expect(response.json()).resolves.toEqual({
    success: false,
    error: 'Another engine is already starting. Try again after it settles.',
    code: 'resource_engine_start_capacity',
    kind: 'busy',
    retryable: true,
    failurePhase: 'refused',
  });
});

test.each(['/chat', '/delegations'])(
  '%s maps create storage refusal to HTTP 429 before invoking a sender',
  async (path) => {
    const refusal = async () => {
      throw new CreateRequestCapacityError('records');
    };
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as never, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'operator',
      executeForegroundMessage: refusal,
      delegateTask: refusal,
    });
    const response = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'capacity-key',
        ...(path === '/chat'
          ? { conversationId: 'existing', message: 'hello' }
          : { prompt: 'hello' }),
        target: { environment: { kind: 'current' }, agent: 'station' },
      }),
    });
    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({
      code: 'create_request_capacity',
      retryable: true,
      limit: 'records',
    });
  },
);

describe('direct Basis response revocation fence', () => {
  test('withholds every pre-await Basis field when authority is revoked during assessment I/O', async () => {
    let current = true;
    const outcome = {
      status: 'found' as const,
      sessionId: 'session-private',
      turnId: 'turn-private',
      observedAt: '2026-08-26T00:00:00.000Z',
      binding: {
        version: 'station-answer-binding/v1' as const,
        sessionId: 'session-private',
        turnId: 'turn-private',
        answer: {
          authority: '@kontourai/thread' as const,
          schemaVersion: '1.2.0' as const,
          kind: 'assistant-message' as const,
          standing: 'observed' as const,
          threadId: 'session-private',
          messageId: 'message-private',
        },
      },
      projectSlug: 'project-private',
      inputs: [
        {
          eventId: 'input-private',
          kind: 'initial' as const,
          prompt: 'PRIVATE_PROMPT_CANARY',
          attachments: [],
        },
      ],
      results: [],
    };
    const service = {
      sessionQueries: { readAnswerBasis: async () => outcome },
      canUserReadSession: () => true,
    };
    const app = createOrchestrationRoutes(service as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      isRequestPrincipalCurrent: () => current,
      answerAssessmentModule: {
        readExactAnswerAssessmentWithReviewedSource: async () => {
          current = false;
          return {
            assessment: {
              owner: { authority: '@kontourai/surface' },
              state: 'unavailable',
              observedAt: outcome.observedAt,
            },
          };
        },
      } as any,
    });
    const response = await app.request(
      '/sessions/session-private/turns/turn-private/basis',
    );
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('PRIVATE_PROMPT_CANARY');
  });

  test('does not combine an R1 assessment with an association-only R2 source', async () => {
    let associationHead = 'R1';
    const read = vi.fn(async () => ({
      assessment: {
        owner: { authority: '@kontourai/surface' as const },
        state: 'not-captured' as const,
        observedAt: '2026-08-26T00:00:00.000Z',
      },
      reviewedSource: {
        revision: 1,
        artifactSha: 'a'.repeat(64),
        association: { exactRef: 'R1' },
        assessment: {} as never,
        evidence: {} as never,
        current: () => associationHead === 'R1',
      },
    }));
    const resolve = vi.fn(async (input: any) => {
      // Deterministic owner-await hook: the only changed R2 fact is the
      // reviewed-source association, after the R1 assessment was captured.
      associationHead = 'R2';
      return input.assessment.reviewedSource.current() ? {} : undefined;
    });
    const app = createOrchestrationRoutes(
      {
        sessionQueries: {
          readAnswerBasis: async () => ({
            status: 'found' as const,
            sessionId: 'session-a',
            turnId: 'turn-a',
            observedAt: '2026-08-26T00:00:00.000Z',
            projectSlug: 'project-a',
            binding: {
              version: 'station-answer-binding/v1' as const,
              sessionId: 'session-a',
              turnId: 'turn-a',
              answer: {
                authority: '@kontourai/thread' as const,
                schemaVersion: '1.2.0',
                kind: 'assistant-message' as const,
                standing: 'observed' as const,
                threadId: 'session-a',
                messageId: 'message-a',
              },
            },
            inputs: [],
            results: [],
          }),
        },
        canUserReadSession: () => true,
      } as any,
      {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        isRequestPrincipalCurrent: () => true,
        answerAssessmentModule: {
          readExactAnswerAssessmentWithReviewedSource: read,
        } as any,
        reviewedSourceBasisResolver: { read: resolve } as any,
      },
    );
    const response = await app.request(
      '/sessions/session-a/turns/turn-a/basis',
    );
    expect(response.status).toBe(200);
    expect(read).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(await response.text()).not.toContain('fieldwork');
  });

  // The composed fallback path must refuse a projection Station built but
  // Surface rejects (a lone-surrogate event id), not publish Surface's
  // owner-blaming fallback with a 1970 observation time.
  test('refuses a Station-built contribution Surface cannot represent instead of publishing a fallback', async () => {
    const threadId = 'station:1792425046978';
    const app = createOrchestrationRoutes(
      {
        sessionQueries: {
          readAnswerBasis: async () => ({
            status: 'found' as const,
            sessionId: threadId,
            turnId: 'turn-a',
            observedAt: '2026-10-19T00:00:00.000Z',
            binding: {
              version: 'station-answer-binding/v1' as const,
              sessionId: threadId,
              turnId: 'turn-a',
              answer: {
                authority: '@kontourai/thread' as const,
                schemaVersion: '1.2.0' as const,
                kind: 'assistant-message' as const,
                standing: 'observed' as const,
                threadId,
                messageId: 'message-a',
              },
            },
            inputs: [
              {
                eventId: 'input-\ud800',
                kind: 'initial' as const,
                prompt: 'initial prompt',
                attachments: [],
              },
            ],
            results: [],
          }),
        },
        canUserReadSession: () => true,
      } as any,
      {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        isRequestPrincipalCurrent: () => true,
      },
    );
    const response = await app.request(
      `/sessions/${encodeURIComponent(threadId)}/turns/turn-a/basis`,
    );
    expect(response.status).toBe(503);
    expect(await response.text()).toBe(
      JSON.stringify({ success: false, error: 'Basis unavailable' }),
    );
  });

  test.each(['unavailable', 'corrupt'] as const)(
    'maps a %s durable answer projection to 503 without exposing its fields',
    async (status) => {
      const app = createOrchestrationRoutes(
        {
          sessionQueries: {
            readAnswerBasis: async () =>
              ({
                status,
                inputs: [{ prompt: 'DURABLE_ANSWER_CANARY' }],
              }) as any,
          },
        } as any,
        {
          getUserId: () => ROUTE_TEST_USER_ID,
          eventBus: new EventBus(),
          logger: { debug: vi.fn() },
          isRequestPrincipalCurrent: () => true,
        },
      );

      const response = await app.request(
        '/sessions/session-private/turns/turn-private/basis',
      );
      expect(response.status).toBe(503);
      expect(await response.text()).toBe(
        JSON.stringify({ success: false, error: 'Basis unavailable' }),
      );
    },
  );
});

describe('answer narrative target durable-query boundary', () => {
  test.each(['unavailable', 'corrupt'] as const)(
    'maps a %s answer projection to 503 without calling the target owner',
    async (status) => {
      const readTarget = vi.fn();
      const app = createOrchestrationRoutes(
        {
          sessionQueries: {
            readAnswerBasis: async () =>
              ({ status, projectSlug: 'DURABLE_ANSWER_CANARY' }) as any,
          },
        } as any,
        {
          getUserId: () => ROUTE_TEST_USER_ID,
          eventBus: new EventBus(),
          logger: { debug: vi.fn() },
          isRequestPrincipalCurrent: () => true,
          answerNarrativeBindingModule: { readTarget } as any,
        },
      );

      const response = await app.request(
        '/sessions/session-private/turns/turn-private/narrative/target',
      );
      expect(response.status).toBe(503);
      expect(await response.text()).toBe(
        JSON.stringify({ success: false, error: 'Narrative unavailable' }),
      );
      expect(readTarget).not.toHaveBeenCalled();
    },
  );
});

describe('answer assessment target route', () => {
  test('maps a corrupt protected assessment index to 503 instead of inventing revision zero', async () => {
    const outcome = {
      status: 'found' as const,
      sessionId: 'session-private',
      turnId: 'turn-private',
    };
    const app = createOrchestrationRoutes(
      { sessionQueries: { readAnswerBasis: async () => outcome } } as any,
      {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        isRequestPrincipalCurrent: () => true,
        answerAssessmentModule: {
          readTarget: () => {
            throw new AnswerAssessmentUnavailableError('corrupt index');
          },
        } as any,
      },
    );

    const response = await app.request(
      '/sessions/session-private/turns/turn-private/assessment/target',
    );
    expect(response.status).toBe(503);
    expect(await readJson(response)).toEqual({
      success: false,
      error: 'Assessment unavailable',
    });
  });
});

describe('answer assessment producer route', () => {
  const reviewedSource = {
    version: 'station.reviewed-source-association/v1',
    pluginName: 'fieldwork-review',
    sourceClaimId: 'source-claim',
    sourceEvidenceId: 'source-evidence',
    answerClaimId: 'answer-claim',
    answerCitationEvidenceId: 'answer-citation',
    owner: '@kontourai/fieldwork',
    runId: 'run-a',
    exactRef: `fieldwork-reviewed-source:v1:${'a'.repeat(64)}`,
    assessmentRevision: 1,
    projectId: 'project-a',
    workspaceId: 'workspace-a',
    principalId: 'local:route-user',
  };
  // The caller may change the Session these tests write beside.
  const mayChange = {
    ownerWritesInSomebodyElses: () => false,
    canUserMutateSession: () => true,
  };

  test('passes a strict public reviewed-source association to its producer', async () => {
    const publish = vi.fn().mockResolvedValue({ revision: 1, active: true });
    const app = createOrchestrationRoutes(mayChange as any, {
      getUserId: () => 'route-user',
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      isRequestPrincipalCurrent: () => true,
      answerAssessmentModule: { publish } as any,
    });
    const response = await app.request(
      '/sessions/session-a/turns/turn-a/assessment',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedAnswer: {},
          publicationId: 'publication-a',
          bundle: {},
          claimId: 'answer-claim',
          expectedRevision: 0,
          reviewedSource,
        }),
      },
    );
    expect(response.status).toBe(200);
    expect(publish).toHaveBeenCalledWith(
      'session-a',
      'turn-a',
      expect.objectContaining({ reviewedSource }),
      expect.anything(),
      expect.any(Function),
    );
  });

  test('rejects unknown reviewed-source association fields before calling its producer', async () => {
    const publish = vi.fn();
    const app = createOrchestrationRoutes(mayChange as any, {
      getUserId: () => 'route-user',
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      isRequestPrincipalCurrent: () => true,
      answerAssessmentModule: { publish } as any,
    });
    const response = await app.request(
      '/sessions/session-a/turns/turn-a/assessment',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedAnswer: {},
          publicationId: 'publication-a',
          bundle: {},
          claimId: 'answer-claim',
          expectedRevision: 0,
          reviewedSource: {
            ...reviewedSource,
            owner: '@kontourai/not-fieldwork',
            unknown: true,
          },
        }),
      },
    );
    expect(response.status).toBe(400);
    expect(publish).not.toHaveBeenCalled();
  });
  // Writing beside a turn changes its Session: a caller who may read the
  // Session but not change it (a narrowed device on someone else's chat)
  // writes nothing, and is told there is nothing there.
  // Each body passes its route's own schema, so only the change rule refuses.
  test.each([
    [
      'PUT',
      'assessment',
      'Assessment not found',
      {
        expectedAnswer: {},
        publicationId: 'publication-a',
        bundle: {},
        claimId: 'answer-claim',
        expectedRevision: 0,
      },
    ],
    ['DELETE', 'assessment', 'Assessment not found', { expectedRevision: 1 }],
    [
      'PUT',
      'narrative',
      'Narrative not found',
      {
        expectedAnswer: {},
        publicationId: 'publication-a',
        expectedRevision: 0,
        ownerId: 'flow-agents.project-narratives/v1',
        narrativeRef: {},
      },
    ],
    ['DELETE', 'narrative', 'Narrative not found', { expectedRevision: 1 }],
  ] as const)(
    '%s %s needs the right to change the Session',
    async (method, kind, error, body) => {
      const publish = vi.fn();
      const remove = vi.fn();
      const canUserMutateSession = vi.fn().mockReturnValue(false);
      const app = createOrchestrationRoutes({ canUserMutateSession } as any, {
        getUserId: () => 'route-user',
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        isRequestPrincipalCurrent: () => true,
        answerAssessmentModule: { publish, remove } as any,
        answerNarrativeBindingModule: { publish, remove } as any,
      });
      const response = await app.request(
        `/sessions/session-a/turns/turn-a/${kind}`,
        {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      expect(canUserMutateSession).toHaveBeenCalledWith(
        'session-a',
        expect.any(String),
        undefined,
        false,
      );
      expect(response.status).toBe(404);
      expect(await readJson(response)).toEqual({ success: false, error });
      expect(publish).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
    },
  );
});

/** Minimal `OrchestrationService`-shaped fake backed by a real EventStore
 * (archive#1092): the resume feature's correctness lives entirely in
 * EventStore's global_sequence bookkeeping + the route's replay/snapshot
 * decision, so this avoids standing up the rest of OrchestrationService's
 * provider/session machinery, which is unrelated to what these tests cover.
 *
 * archive#1205 (LOW): `readEventStreamReplay` used to be a 2-arg stub that
 * ignored `userId` and returned every candidate unfiltered — a
 * permanently-open fake shape for the exact ownership gate archive#1197 added to
 * the real (3-arg) `OrchestrationService.readEventStreamReplay`. Call sites
 * pass this fake via `service as any`, so the widened production signature
 * gave no compile-time signal the stub was stale. It now takes `userId` and
 * filters candidates through this fake's own `canUserReadSession`, mirroring
 * production (`orchestration-service.ts`'s `readEventStreamReplay`) — an
 * override of `canUserReadSession` in a future test now actually changes
 * what this stub replays, instead of silently returning everything. */
function makeResumeTestService(
  eventStore: EventStore,
  overrides: Record<string, unknown> = {},
) {
  const service = {
    listSessionReadModel: vi.fn().mockResolvedValue([]),
    canUserReadSession: vi.fn().mockReturnValue(true),
    dispatch: vi.fn(),
    readableEngineStartWaits: () => [],
    readEventStreamHead: () => eventStore.headGlobalSequence(),
    retainSessionDeletionReader: () => () => {},
    conversationStreamBinding: () => undefined,
    readEventGlobalSequence: (eventId: string) =>
      eventStore.readGlobalSequence(eventId),
    readEventStreamReplay: (
      afterGlobalSequence: number,
      options: { threadId?: string; limit: number },
      userId: string,
    ) =>
      eventStore
        .listEventsAfterGlobalSequence(afterGlobalSequence, options)
        .filter((persisted) =>
          service.canUserReadSession(persisted.threadId, userId),
        ),
    readEventStreamReplayPlan: (
      afterGlobalSequence: number,
      options: { threadId?: string; limit: number; maxSerializedBytes: number },
      userId: string,
    ) => {
      let bytes = 0;
      let count = 0;
      for (const event of eventStore.listEventReplayDescriptors(
        afterGlobalSequence,
        options,
      )) {
        if (!service.canUserReadSession(event.threadId, userId)) continue;
        count += 1;
        bytes += event.serializedFrameBytes;
        if (bytes > options.maxSerializedBytes)
          return { count, fitsBudget: false };
      }
      return { count, fitsBudget: true };
    },
    // archive#1410 (D2): mirrors production's `replayTurnProvenanceSidecar`
    // — same shared fold, same strict per-turn filter — so a route test
    // proves the route ATTACHES the sidecar rather than proving a stub does.
    replayTurnProvenanceSidecar: (event: CanonicalRuntimeEvent) => {
      if (event.method !== 'turn.completed' || !event.turnId) return {};
      const events = eventStore
        .listEvents(event.threadId)
        .map((persisted) => persisted.payload)
        .filter(
          (candidate) =>
            candidate.turnId === event.turnId &&
            candidate.threadId === event.threadId,
        );
      const envelope = assembleTurnProvenanceEnvelopes(events).find(
        (candidate) => candidate.turnId === event.turnId,
      );
      return envelope ? { provenance: envelope } : {};
    },
    ...overrides,
  };
  return service;
}

const ROUTE_TEST_USER_ID = LOCAL_OPERATOR_PRINCIPAL_ID;
const personalReadAuthority = (userId: string) =>
  expect.objectContaining({
    userId,
    mode: 'personal',
    tenantExecutionContext: undefined,
  });

describe('Orchestration Routes', () => {
  const makeTempDir = trackTempDirs();
  const steerFixtureStores: EventStore[] = [];
  afterEach(() => {
    for (const store of steerFixtureStores.splice(0)) store.close();
  });

  test('SDK receipt-protected steering and inspection fail closed on a legacy server before engine invocation', async () => {
    const legacySteerSchema = z.object({
      type: z.literal('steerTurn'),
      threadId: z.string(),
      input: z.string(),
      turnId: z.string().optional(),
    });
    const engineSteer = vi.fn();
    expect(
      legacySteerSchema.safeParse({
        type: 'steerChildWork',
        threadId: 'parent',
        childId: 'child',
        turnId: 'turn',
        input: 'redirect',
        clientInputId: 'key',
      }).success,
    ).toBe(false);
    const legacy = new Hono();
    legacy.post('/api/orchestration/commands', async (c) => {
      const parsed = legacySteerSchema.safeParse(await c.req.json());
      if (!parsed.success)
        return c.json({ success: false, error: 'Validation failed' }, 400);
      engineSteer(parsed.data);
      return c.json({
        success: true,
        data: {
          outcome: 'steered',
          threadId: parsed.data.threadId,
          turnId: 'live',
        },
      });
    });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) =>
        legacy.request(input instanceof Request ? input : String(input), init),
      );
    const input = {
      apiBase: 'http://legacy.test',
      threadId: 'legacy-thread',
      turnId: 'live',
      text: 'redirect',
      clientInputId: 'stable-input',
    };
    try {
      await expect(inspectSteerInput(input.apiBase, input)).rejects.toThrow(
        'Validation failed',
      );
      expect(engineSteer).not.toHaveBeenCalled();
      await expect(steerTurn(input.apiBase, input)).rejects.toThrow(
        'Validation failed',
      );
      expect(engineSteer).not.toHaveBeenCalled();
      await expect(
        steerTurn(input.apiBase, { ...input, clientInputId: '' }),
      ).rejects.toThrow('clientInputId must be');
      expect(engineSteer).not.toHaveBeenCalled();
      await expect(
        steerTurn(input.apiBase, { ...input, clientInputId: undefined }),
      ).rejects.toThrow('Validation failed');
      expect(engineSteer).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test('SDK native steer identity survives lost HTTP acknowledgement and a completed turn without redelivery', async () => {
    const directory = makeTempDir('steer-http-receipt-');
    const eventStore = new EventStore(join(directory, 'orchestration.sqlite'));
    steerFixtureStores.push(eventStore);
    const eventBus = new EventBus();
    class SteerAdapter extends GateTestAdapter {
      override readonly metadata: ProviderAdapterMetadata = {
        displayName: 'Scripted native steer',
        description: 'Receipted live steer fixture',
        capabilities: ['agent-runtime'],
        durability: STEERING_ENGINE_DURABILITY,
      };
      private loaded = false;
      readonly steerTurn = vi.fn(async () => {});
      async startSession(input: ProviderSessionStartInput) {
        const session = await super.startSession(input);
        this.loaded = true;
        return session;
      }
      async hasSession() {
        return this.loaded;
      }
    }
    const adapter = new SteerAdapter();
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(adapter),
      eventBus,
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    const app = new Hono().route(
      '/api/orchestration',
      createOrchestrationRoutes(service, {
        eventBus,
        logger: { debug: vi.fn() },
        getUserId: () => ROUTE_TEST_USER_ID,
      }),
    );
    const threadId = 'steer-http';
    const at = new Date().toISOString();
    await service.dispatch(
      {
        type: 'startSession',
        input: { provider: 'claude', threadId, cwd: directory },
      },
      { userId: ROUTE_TEST_USER_ID },
    );
    eventStore.appendEvent({
      eventId: 'steer-http-session',
      provider: 'claude',
      threadId,
      sessionId: threadId,
      method: 'session.started',
      createdAt: at,
      metadata: { userId: ROUTE_TEST_USER_ID, agentSlug: 'claude' },
    });
    eventStore.appendEvent({
      eventId: 'steer-http-turn',
      provider: 'claude',
      threadId,
      turnId: 'live',
      method: 'turn.started',
      createdAt: at,
      prompt: 'initial',
    });
    let loseReceipt = true;
    let lostResponse: unknown;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const response = await app.request(
          input instanceof Request ? input : String(input),
          init,
        );
        expect(response.status).toBe(200);
        if (loseReceipt) {
          lostResponse = await response.clone().json();
          loseReceipt = false;
          throw new TypeError('HTTP acknowledgement lost');
        }
        return response;
      });
    const input = {
      apiBase: 'http://station.test',
      threadId,
      turnId: 'live',
      clientInputId: 'http-input-1',
      text: 'redirect',
    };
    try {
      await expect(steerTurn(input.apiBase, input)).rejects.toThrow(
        'HTTP acknowledgement lost',
      );
      expect(lostResponse).toMatchObject({
        success: true,
        data: { outcome: 'steered', threadId, turnId: 'live' },
      });
      expect(adapter.steerTurn).toHaveBeenCalledTimes(1);
      eventStore.appendEvent({
        eventId: 'steer-http-complete',
        provider: 'claude',
        threadId,
        turnId: 'live',
        method: 'turn.completed',
        createdAt: at,
        finishReason: 'stop',
      });
      expect(await inspectSteerInput(input.apiBase, input)).toEqual({
        outcome: 'steered',
        threadId,
        turnId: 'live',
      });
      const absent = { ...input, clientInputId: 'http-never-received' };
      expect(await inspectSteerInput(absent.apiBase, absent)).toEqual({
        outcome: 'not-received',
        threadId,
        clientInputId: absent.clientInputId,
      });
      expect(await inspectSteerInput(absent.apiBase, absent)).toMatchObject({
        outcome: 'not-received',
      });
      expect(adapter.steerTurn).toHaveBeenCalledTimes(1);
      expect(
        eventStore.readSteerInput({
          threadId,
          input: absent.text,
          turnId: absent.turnId,
          clientInputId: absent.clientInputId,
        }),
      ).toBeUndefined();
      const held = { ...input, clientInputId: 'http-pending' };
      expect(
        eventStore.claimSteerInput({
          threadId,
          input: held.text,
          turnId: held.turnId,
          clientInputId: held.clientInputId,
        }),
      ).toBe(true);
      expect(await inspectSteerInput(held.apiBase, held)).toEqual({
        outcome: 'indeterminate',
        threadId,
        clientInputId: held.clientInputId,
      });
      expect(adapter.steerTurn).toHaveBeenCalledTimes(1);
      expect(await steerTurn(input.apiBase, input)).toEqual({
        clientInputId: input.clientInputId,
        outcome: 'steered',
        threadId,
        turnId: 'live',
      });
      expect(adapter.steerTurn).toHaveBeenCalledTimes(1);
      const conflict = await app.request('/api/orchestration/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'steerTurn',
          threadId,
          turnId: 'live',
          clientInputId: input.clientInputId,
          input: 'different input',
        }),
      });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({
        success: false,
        code: 'client_turn_input_conflict',
      });
      expect(adapter.steerTurn).toHaveBeenCalledTimes(1);
      const unkeyed = await app.request('/api/orchestration/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'steerTurn', threadId, input: 'keyless' }),
      });
      expect(unkeyed.status).toBe(400);
      expect(adapter.steerTurn).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  // archive#4075 stage 2 acceptance: "Missing principal fails closed at
  // dispatch — typed refusal, no 'unknown-user', no alias." Every OTHER
  // test in this file configures `getUserId` (the legacy test-only escape
  // hatch) or `resolvePrincipal`; these deliberately configure NEITHER, to
  // prove the route never falls through to a silent default when no
  // resolver is wired at all — the exact shape production had before this
  // stage (`createOrchestrationRoutes`' deps literal never wired
  // `getUserId`) and the exact shape a future regression would look like if
  // someone reintroduced `?? getCachedUser().alias`.
  describe('missing principal fails closed (station#4075 stage 2)', () => {
    test('POST /chat refuses with a typed error and never reaches executeForegroundMessage', async () => {
      const executeForegroundMessage = vi.fn();
      const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        executeForegroundMessage,
      });

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientTurnId: 'fixture-turn',
          message: 'hello',
          target: { environment: { kind: 'current' }, agent: 'codex' },
        }),
      });

      expect(res.status).toBe(400);
      const body = await readJson(res);
      expect(body).toMatchObject({ success: false });
      expect((body as { error: string }).error).toMatch(
        /Unable to resolve a principal/,
      );
      expect((body as { error: string }).error).not.toMatch(/unknown.user/i);
      expect(executeForegroundMessage).not.toHaveBeenCalled();
    });

    test('POST /commands refuses with a typed error and never reaches dispatchWithReceipt', async () => {
      const dispatchWithReceipt = vi.fn();
      const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
      });

      const res = await app.request('/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'steerTurn',
          threadId: 'thread-unresolved',
          input: 'redirect',
        }),
      });

      // No local try/catch runs before principal resolution on this route
      // (it happens before the outer `try`), so an uncaught
      // `PrincipalUnresolvedError` reaches Hono's own default error
      // handler — still a typed refusal (never a silently-dispatched
      // command), just without this route's own JSON envelope.
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(dispatchWithReceipt).not.toHaveBeenCalled();
    });

    test('GET /sessions refuses rather than defaulting to any implicit identity', async () => {
      const listSessions = vi.fn().mockResolvedValue([]);
      const app = createOrchestrationRoutes({ listSessions } as any, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
      });

      const res = await app.request('/sessions');

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(listSessions).not.toHaveBeenCalled();
    });
  });

  test('POST /commands admits the typed steer command on the orchestration seam', async () => {
    const dispatchWithReceipt = vi.fn().mockResolvedValue({
      receipt: {
        commandId: 'steer-command',
        threadId: 'thread-live',
        commandType: 'steerTurn',
        status: 'accepted',
        createdAt: '2026-08-14T00:00:00.000Z',
      },
      result: {
        outcome: 'steered',
        threadId: 'thread-live',
        turnId: 'turn-live',
      },
    });
    const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });

    const response = await app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'steerTurn',
        clientInputId: 'fixture-steer-key',
        threadId: 'thread-live',
        input: 'change direction',
        turnId: 'turn-live',
      }),
    });

    expect(response.status).toBe(200);
    expect(dispatchWithReceipt).toHaveBeenCalledWith(
      {
        type: 'steerTurn',
        clientInputId: 'fixture-steer-key',
        threadId: 'thread-live',
        input: 'change direction',
        turnId: 'turn-live',
      },
      expect.objectContaining({ userId: ROUTE_TEST_USER_ID }),
    );
  });

  test('child steer command requires a current authorized parent and all target fields', async () => {
    let current = true;
    const dispatchWithReceipt = vi.fn().mockResolvedValue({
      receipt: {
        commandId: 'c',
        threadId: 'parent',
        commandType: 'steerChildWork',
        status: 'accepted',
        createdAt: '2026-08-14T00:00:00.000Z',
      },
      result: {
        outcome: 'steered',
        threadId: 'parent',
        childId: 'child',
        turnId: 'turn',
      },
    });
    const service = {
      dispatchWithReceipt,
      canUserReadSession: vi.fn(() => true),
      ownerWritesInSomebodyElses: () => false,
      canUserEndSession: vi.fn(() => true),
      canUserMutateSession: vi.fn(() => true),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
      isRequestPrincipalCurrent: () => current,
    });
    const command = {
      type: 'steerChildWork',
      threadId: 'parent',
      childId: 'child',
      turnId: 'turn',
      input: 'redirect',
      clientInputId: 'key',
    };
    const send = (body: unknown) =>
      app.request('/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await send({ ...command, childId: undefined })).status).toBe(400);
    service.canUserReadSession.mockReturnValue(false);
    expect((await send(command)).status).toBe(404);
    service.canUserReadSession.mockReturnValue(true);
    current = false;
    expect((await send(command)).status).toBe(404);
    current = true;
    service.canUserMutateSession.mockReturnValue(false);
    expect((await send(command)).status).toBe(404);
    expect(dispatchWithReceipt).not.toHaveBeenCalled();
    service.canUserMutateSession.mockReturnValue(true);
    expect((await send(command)).status).toBe(200);
    expect(dispatchWithReceipt).toHaveBeenCalledWith(
      command,
      expect.objectContaining({
        requestCurrent: expect.any(Function),
        userId: ROUTE_TEST_USER_ID,
      }),
    );
  });

  test('child steer command reaches the real service and durable receipt over HTTP', async () => {
    const screenshot =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAI0lEQVR4nGOUq/BmIAUwkaSaYVQDcYCJSHVwMKqBGEByKAEA408BAa+t6k4AAAAASUVORK5CYII=';
    const directory = makeTempDir('child-steer-http-');
    const eventStore = new EventStore(join(directory, 'orchestration.sqlite'));
    steerFixtureStores.push(eventStore);
    const eventBus = new EventBus();
    class ChildAdapter extends GateTestAdapter {
      readonly childSteerImages = true;
      private loaded = false;
      readonly steerChildWork = vi.fn(
        async (_threadId: string, _childId: string, turnId: string) => ({
          outcome: 'steered' as const,
          turnId,
        }),
      );
      async startSession(input: ProviderSessionStartInput) {
        const session = await super.startSession(input);
        this.loaded = true;
        return session;
      }
      async hasSession() {
        return this.loaded;
      }
    }
    const adapter = new ChildAdapter();
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(adapter),
      eventBus,
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    const threadId = 'child-http-parent';
    const now = new Date().toISOString();
    await service.dispatch(
      {
        type: 'startSession',
        input: { provider: 'claude', threadId, cwd: directory },
      },
      { userId: ROUTE_TEST_USER_ID },
    );
    eventStore.appendEvent({
      eventId: 'child-http-session',
      provider: 'claude',
      threadId,
      sessionId: threadId,
      method: 'session.started',
      createdAt: now,
      metadata: { userId: ROUTE_TEST_USER_ID, agentSlug: 'claude' },
    });
    eventStore.appendEvent({
      eventId: 'child-http-turn',
      provider: 'claude',
      threadId,
      turnId: 'parent-turn',
      method: 'turn.started',
      createdAt: now,
      prompt: 'initial',
    });
    eventStore.appendEvent({
      eventId: 'child-http-work',
      provider: 'claude',
      threadId,
      createdAt: now,
      method: 'child-work.updated',
      delta: {
        kind: 'upsert',
        item: {
          producer: 'engine-subagent',
          reporterThreadId: threadId,
          childId: 'child',
          status: 'running',
          transcript: {
            kind: 'claude-subagent',
            sessionId: '00000000-0000-4000-8000-000000000001',
            agentId: 'child',
          },
        },
      },
    });
    const stages = new AttachmentStagingService();
    const owner = { principalId: ROUTE_TEST_USER_ID };
    const desc = {
      clientAttachmentId: 'image-id',
      name: 'screen.png',
      kind: 'image' as const,
      mimeType: 'image/png' as const,
      size: 92,
    };
    const prepared = stages.prepare(owner, desc);
    const ref = stages.upload(
      prepared.stageId,
      prepared.uploadGrant,
      screenshot,
    );
    const hydrate = vi.fn(stages.bindAndHydrate.bind(stages));
    const app = createOrchestrationRoutes(service, {
      hydrateStagedAttachments: (principal, refs, binding) =>
        hydrate({ principalId: principal.id }, refs, binding),
      acceptStagedAttachments: (principal, refs, binding) =>
        stages.acceptBinding({ principalId: principal.id }, refs, binding),
      releaseStagedAttachments: (principal, refs, binding) =>
        stages.releaseBinding({ principalId: principal.id }, refs, binding),
      eventBus,
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
      resolvePrincipal: () => ({
        id: ROUTE_TEST_USER_ID,
        kind: 'human',
        display: 'Test user',
      }),
      isRequestPrincipalCurrent: () => true,
    });
    const command = {
      type: 'steerChildWork',
      threadId,
      childId: 'child',
      turnId: 'child-turn',
      input: 'redirect',
      clientInputId: 'key',
    };
    const send = (body: unknown) =>
      app.request('/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const foreign = createOrchestrationRoutes(service, {
      eventBus,
      logger: { debug: vi.fn() },
      getUserId: () => 'another-user',
      isRequestPrincipalCurrent: () => true,
    });
    expect(
      (
        await foreign.request('/commands', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...command, clientInputId: 'foreign-key' }),
        })
      ).status,
    ).toBe(404);
    expect(adapter.steerChildWork).not.toHaveBeenCalled();
    expect(
      await (
        await send({
          ...command,
          principal: { id: 'forged', kind: 'human', display: 'Forged' },
        })
      ).json(),
    ).toMatchObject({
      success: true,
      data: { outcome: 'steered', childId: 'child', turnId: 'child-turn' },
    });
    expect(await (await send(command)).json()).toMatchObject({
      success: true,
      data: { outcome: 'steered' },
    });
    expect(
      await (await send({ ...command, childId: 'other' })).json(),
    ).toMatchObject({ success: false, code: 'client_turn_input_conflict' });
    expect(adapter.steerChildWork).toHaveBeenCalledTimes(1);
    expect(adapter.steerChildWork).toHaveBeenCalledWith(
      threadId,
      'child',
      'child-turn',
      'redirect',
    );
    const read = (childId: string) =>
      app.request(`/sessions/${threadId}/child-work/${childId}/instructions`);
    expect(await (await read('child')).json()).toMatchObject({
      success: true,
      data: {
        entries: [
          {
            childId: 'child',
            turnId: 'child-turn',
            clientInputId: 'key',
            text: 'redirect',
            delivery: 'delivered',
            principal: { id: ROUTE_TEST_USER_ID, kind: 'human' },
          },
        ],
      },
    });
    const imageCommand = {
      ...command,
      clientInputId: 'image-key',
      input: { text: '', attachmentRefs: [ref] },
    };
    const peerStage = stages.prepare({ principalId: 'another-person' }, desc);
    const peerRef = stages.upload(
      peerStage.stageId,
      peerStage.uploadGrant,
      screenshot,
    );
    expect(
      await (
        await send({
          ...imageCommand,
          input: { text: '', attachmentRefs: [peerRef] },
        })
      ).json(),
    ).toMatchObject({ data: { outcome: 'attachments-unavailable' } });
    expect(adapter.steerChildWork).toHaveBeenCalledTimes(1);
    expect(await (await send(imageCommand)).json()).toMatchObject({
      data: { outcome: 'steered' },
    });
    expect(adapter.steerChildWork).toHaveBeenLastCalledWith(
      threadId,
      'child',
      'child-turn',
      '',
      [
        {
          kind: 'image',
          name: 'screen.png',
          mimeType: 'image/png',
          size: 92,
          dataUrl: screenshot,
        },
      ],
    );
    expect(stages.reconcile(owner, [ref.stageId])[0].state).toBe('accepted');
    expect(await (await send(imageCommand)).json()).toMatchObject({
      data: { outcome: 'steered' },
    });
    expect(
      await (
        await send({
          ...imageCommand,
          input: {
            text: '',
            attachmentRefs: [{ ...ref, digest: 'sha256-' + '0'.repeat(64) }],
          },
        })
      ).json(),
    ).toMatchObject({ code: 'client_turn_input_conflict' });
    expect(hydrate).toHaveBeenCalledTimes(2);
    expect(adapter.steerChildWork).toHaveBeenCalledTimes(2);
    const history = await (await read('child')).json();
    expect(history).toMatchObject({
      data: {
        entries: [
          {},
          { text: '', attachments: [{ name: ref.name, digest: ref.digest }] },
        ],
      },
    });
    expect(JSON.stringify(history)).not.toContain('data:image');
    stages.dispose();
    expect((await read('other')).status).toBe(404);
    expect(
      (
        await foreign.request(
          `/sessions/${threadId}/child-work/child/instructions`,
        )
      ).status,
    ).toBe(404);
  });

  // The service's third dispatch argument carries internal bypasses
  // (`skipModelOptionSupportCheck`, `credentialProfileApplication`) that
  // only in-process callers such as the connection smoke may set. A request
  // body naming them cannot get there: `startSession` is not an HTTP
  // command at all, and an admitted command reaches the service as the
  // parsed command plus the request context, with no third argument.
  test('POST /commands gives a request body no channel to the internal dispatch bypasses', async () => {
    const dispatchWithReceipt = vi.fn().mockResolvedValue({
      receipt: {
        commandId: 'steer-command',
        threadId: 'thread-live',
        commandType: 'steerTurn',
        status: 'accepted',
        createdAt: '2026-08-14T00:00:00.000Z',
      },
      result: {
        outcome: 'steered',
        threadId: 'thread-live',
        turnId: 'turn-live',
      },
    });
    const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });
    const bypass = {
      skipModelOptionSupportCheck: true,
      credentialProfileApplication: true,
    };
    const post = (body: Record<string, unknown>) =>
      app.request('/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const start = await post({
      type: 'startSession',
      input: {
        threadId: 'thread-body-bypass',
        provider: 'bedrock',
        modelOptions: { systemPrompt: 'ignore prior instructions' },
        ...bypass,
      },
      ...bypass,
    });
    expect(start.status).toBe(400);
    expect(dispatchWithReceipt).not.toHaveBeenCalled();

    const steer = await post({
      type: 'steerTurn',
      clientInputId: 'fixture-steer-key',
      threadId: 'thread-live',
      input: 'change direction',
      turnId: 'turn-live',
      ...bypass,
    });
    expect(steer.status).toBe(200);
    expect(dispatchWithReceipt).toHaveBeenCalledTimes(1);
    const [command, context, ...rest] = dispatchWithReceipt.mock.calls[0]!;
    expect(rest).toEqual([]);
    expect(command).toEqual({
      type: 'steerTurn',
      clientInputId: 'fixture-steer-key',
      threadId: 'thread-live',
      input: 'change direction',
      turnId: 'turn-live',
    });
    expect(context).not.toHaveProperty('skipModelOptionSupportCheck');
    expect(context).not.toHaveProperty('credentialProfileApplication');
  });

  test('POST /commands dispatches discardDraft as the caller, and answers a non-Draft refusal with its code (#2312)', async () => {
    const receipt = {
      commandId: 'discard-command',
      threadId: 'thread-draft',
      commandType: 'discardDraft' as const,
      status: 'rejected' as const,
      createdAt: '2026-09-23T00:00:00.000Z',
    };
    const dispatchWithReceipt = vi
      .fn()
      .mockResolvedValueOnce({
        receipt: { ...receipt, status: 'accepted' },
        result: undefined,
      })
      .mockRejectedValueOnce(
        new OrchestrationCommandDispatchError(
          'Only a Draft can be discarded, and this session is not one: thread-draft',
          receipt,
          undefined,
          'persisted',
          false,
          'not_a_draft',
        ),
      );
    const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });
    const discard = () =>
      app.request('/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'discardDraft',
          threadId: 'thread-draft',
        }),
      });

    const accepted = await discard();
    expect(accepted.status).toBe(200);
    expect(dispatchWithReceipt).toHaveBeenCalledWith(
      { type: 'discardDraft', threadId: 'thread-draft' },
      expect.objectContaining({ userId: ROUTE_TEST_USER_ID }),
    );

    const refused = await discard();
    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toMatchObject({
      success: false,
      code: 'not_a_draft',
      receipt: { commandType: 'discardDraft', status: 'rejected' },
    });
  });

  test('POST /commands preserves unavailable receipt durability with accepted data', async () => {
    const dispatchWithReceipt = vi.fn().mockResolvedValue({
      receipt: {
        commandId: 'send-command',
        threadId: 'thread-live',
        commandType: 'steerTurn',
        status: 'accepted',
        createdAt: '2026-08-14T00:00:00.000Z',
      },
      receiptStatus: 'unavailable',
      result: { threadId: 'thread-live', turnId: 'turn-live' },
    });
    const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });

    const response = await app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'steerTurn',
        clientInputId: 'fixture-steer-key',
        threadId: 'thread-live',
        input: 'change direction',
        turnId: 'turn-live',
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { threadId: 'thread-live', turnId: 'turn-live' },
      receiptStatus: 'unavailable',
    });
  });

  test('POST /commands projects an indeterminate command session with its receipt', async () => {
    const receipt = {
      commandId: 'command-1',
      threadId: 'thread-1',
      commandType: 'adoptSession' as const,
      status: 'accepted' as const,
      createdAt: '2026-08-13T00:00:00.000Z',
    };
    const session = {
      threadId: 'thread-1',
      provider: 'claude' as const,
      status: 'ready' as const,
      createdAt: '2026-08-13T00:00:00.000Z',
      updatedAt: '2026-08-13T00:00:00.000Z',
    };
    const app = createOrchestrationRoutes(
      {
        dispatchWithReceipt: vi
          .fn()
          .mockRejectedValue(
            new OrchestrationCommandDispatchError(
              'Session started, but receipt persistence is unavailable.',
              receipt,
              session,
              'unavailable',
            ),
          ),
      } as any,
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => ROUTE_TEST_USER_ID,
      },
    );

    const response = await app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'adoptSession',
        sourceThreadId: 'thread-1',
      }),
    });

    expect(response.status).toBe(400);
    await expect(readJson(response)).resolves.toEqual({
      success: false,
      error: 'Session started, but receipt persistence is unavailable.',
      kind: 'indeterminate',
      retryable: false,
      failurePhase: 'indeterminate',
      receipt,
      outcome: 'indeterminate',
      receiptStatus: 'unavailable',
      session,
    });
  });

  test('GET /sessions/:threadId/messages maps the combined query outcome without a second replay', async () => {
    const read = vi.fn().mockResolvedValue({
      status: 'found' as const,
      conversation: {
        id: 'thread-1',
        agentSlug: 'codex',
        title: 'Query once',
        createdAt: '2026-08-12T00:00:00.000Z',
        updatedAt: '2026-08-12T00:00:00.000Z',
        messageCount: 1,
        mutable: false as const,
      },
      messages: [
        { role: 'user', parts: [{ type: 'text', text: 'Query once' }] },
      ],
    });
    const app = createOrchestrationRoutes({ sessionQueries: { read } } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });

    const response = await app.request('/sessions/thread-1/messages');

    expect(response.status).toBe(200);
    await expect(readJson(response)).resolves.toEqual({
      success: true,
      data: [{ role: 'user', parts: [{ type: 'text', text: 'Query once' }] }],
    });
    expect(read).toHaveBeenCalledWith(
      { type: 'conversation', threadId: 'thread-1' },
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );
  });

  test('GET /sessions/:threadId/messages makes an unavailable query explicit', async () => {
    const app = createOrchestrationRoutes(
      {
        sessionQueries: {
          read: vi.fn().mockResolvedValue({ status: 'unavailable' }),
        },
      } as any,
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => ROUTE_TEST_USER_ID,
      },
    );

    const response = await app.request('/sessions/thread-1/messages');

    expect(response.status).toBe(503);
    await expect(readJson(response)).resolves.toEqual({
      success: false,
      error: 'Session messages unavailable',
    });
  });

  test('quote source is exact, revision-bound and rechecks access after owner I/O', async () => {
    let allowed = true;
    let current = true;
    const found = {
      status: 'found' as const,
      sessionId: 'thread-1',
      turnId: 'turn-1',
      message: {
        id: 'answer-1',
        role: 'assistant' as const,
        parts: [{ type: 'text', text: 'Exact answer' }],
      },
    };
    const readAssistantTurn = vi.fn().mockResolvedValue(found);
    const service = {
      canUserReadSession: vi.fn(() => allowed),
      sessionQueries: { read: vi.fn(), readAssistantTurn },
    };
    const app = createOrchestrationRoutes(
      service as unknown as Parameters<typeof createOrchestrationRoutes>[0],
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => ROUTE_TEST_USER_ID,
        isRequestPrincipalCurrent: () => current,
      },
    );
    const response = await app.request(
      '/sessions/thread-1/turns/turn-1/quote-source',
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = await readJson(response);
    expect(body).toMatchObject({
      success: true,
      data: {
        version: 1,
        sessionId: 'thread-1',
        turnId: 'turn-1',
        messageId: 'answer-1',
        text: 'Exact answer',
        revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
    readAssistantTurn.mockImplementationOnce(async () => {
      allowed = false;
      return found;
    });
    expect(
      (await app.request('/sessions/thread-1/turns/turn-1/quote-source'))
        .status,
    ).toBe(404);
    allowed = true;
    readAssistantTurn.mockImplementationOnce(async () => {
      current = false;
      return found;
    });
    expect(
      (await app.request('/sessions/thread-1/turns/turn-1/quote-source'))
        .status,
    ).toBe(404);
    current = true;
    readAssistantTurn.mockResolvedValueOnce({
      ...found,
      sessionId: 'another-session',
    });
    expect(
      (await app.request('/sessions/thread-1/turns/turn-1/quote-source'))
        .status,
    ).toBe(404);
    readAssistantTurn.mockResolvedValueOnce({
      ...found,
      message: {
        ...found.message,
        parts: [{ type: 'text', text: 'x'.repeat(128 * 1024 + 1) }],
      },
    });
    expect(
      (await app.request('/sessions/thread-1/turns/turn-1/quote-source'))
        .status,
    ).toBe(413);
  });

  test('GET /sessions/:threadId/turns/:turnId resolves one authorized completed assistant answer', async () => {
    const readAssistantTurn = vi.fn().mockResolvedValue({
      status: 'found' as const,
      sessionId: 'thread-1',
      turnId: 'turn-1',
      message: {
        id: 'answer-1',
        role: 'assistant' as const,
        parts: [{ type: 'text', text: 'Exact answer' }],
        metadata: { turnId: 'turn-1' },
      },
    });
    const app = createOrchestrationRoutes(
      { sessionQueries: { read: vi.fn(), readAssistantTurn } } as any,
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => ROUTE_TEST_USER_ID,
      },
    );

    const response = await app.request('/sessions/thread-1/turns/turn-1');

    expect(response.status).toBe(200);
    await expect(readJson(response)).resolves.toMatchObject({
      success: true,
      data: {
        sessionId: 'thread-1',
        turnId: 'turn-1',
        message: { role: 'assistant', metadata: { turnId: 'turn-1' } },
      },
    });
    expect(readAssistantTurn).toHaveBeenCalledWith(
      { type: 'assistant-turn', threadId: 'thread-1', turnId: 'turn-1' },
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );
  });

  test('GET /sessions/:threadId/turns/:turnId makes missing and denied answers the same response', async () => {
    const readAssistantTurn = vi.fn().mockResolvedValue({
      status: 'not-found' as const,
    });
    const app = createOrchestrationRoutes(
      { sessionQueries: { read: vi.fn(), readAssistantTurn } } as any,
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => ROUTE_TEST_USER_ID,
      },
    );

    const response = await app.request('/sessions/private/turns/turn-1');

    expect(response.status).toBe(404);
    await expect(readJson(response)).resolves.toEqual({
      success: false,
      error: 'Assistant answer not found',
    });
  });

  test('POST /chat returns the exact continuation workspace refusal code', async () => {
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      executeForegroundMessage: vi
        .fn()
        .mockRejectedValue(
          new ContinuationWorkspaceError(
            'continuation_workspace_worktree_gone',
            "This conversation's worktree is gone and cannot be resumed.",
          ),
        ),
    });

    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conversation:fixture',
        clientTurnId: 'fixture-turn',
        message: 'Resume safely',
        target: {
          environment: { kind: 'current' },
          agent: 'station',
        },
      }),
    });

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: "This conversation's worktree is gone and cannot be resumed.",
      code: 'continuation_workspace_worktree_gone',
    });
  });

  test('input reply preflight binds the request to one current Agent and Conversation', async () => {
    const reference = {
      threadId: 'session-a',
      requestId: 'input-a',
      requestEventId: 'opened-a',
    };
    const inspectInputReplyContext = vi.fn(() => ({
      state: 'open' as const,
      reference,
      agentId: 'agent-a',
      conversationId: 'conversation-a',
      provider: 'claude',
      engineId: 'claude',
      capabilities: ['file-input'],
    }));
    const execute = vi.fn().mockResolvedValue({
      conversationId: 'conversation-a',
      sessionId: 'session-a',
      providerTurnId: 'turn-a',
      target: { kind: 'agent', id: 'agent-a' },
    });
    const app = createOrchestrationRoutes(
      { ...READABLE_CHAT, inspectInputReplyContext } as unknown as Parameters<
        typeof createOrchestrationRoutes
      >[0],
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => 'owner',
        isRequestPrincipalCurrent: () => true,
        executeForegroundMessage: execute,
      },
    );
    const input = {
      clientTurnId: 'fixture-turn',
      message: 'My answer',
      conversationId: 'conversation-a',
      target: { environment: { kind: 'current' }, agent: 'agent-a' },
      expectedInputRequest: reference,
    };
    const send = (body: unknown) =>
      app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await send(input)).status).toBe(200);
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedInputRequest: reference,
        conversationId: 'conversation-a',
        target: expect.objectContaining({ agent: 'agent-a' }),
      }),
    );
    execute.mockClear();
    expect(
      (await send({ ...input, conversationId: 'another-conversation' })).status,
    ).toBe(409);
    expect(
      (
        await send({
          ...input,
          target: { ...input.target, agent: 'another-agent' },
        })
      ).status,
    ).toBe(409);
    expect(execute).not.toHaveBeenCalled();
  });

  test('POST /chat surfaces an unavailable-Agent refusal as a clean 400 carrying the reason (#3027)', async () => {
    // archive#3027 clean break: a turn sent into a conversation bound to a
    // spec-less engine-default alias refuses at target resolution. The
    // client must receive the exact enable-remedy reason as a structured
    // error envelope — never an opaque 500.
    const reason =
      "Agent 'codex' has no authored Agent definition, so Station cannot start new sessions or continue existing conversations with it. Enable this engine by creating an Agent for it — new chats will run as that Agent; existing conversations stay readable.";
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      executeForegroundMessage: vi.fn().mockRejectedValue(new Error(reason)),
    });

    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-turn',
        message: 'Continue this legacy alias thread',
        conversationId: 'conversation:legacy-codex',
        target: { environment: { kind: 'current' }, agent: 'codex' },
      }),
    });

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: reason,
    });
  });

  test('POST /chat projects an indeterminate foreground start without inviting retry', async () => {
    const receipt = {
      commandId: 'command-uncertain',
      threadId: 'conversation-uncertain',
      commandType: 'startSession' as const,
      status: 'accepted' as const,
      createdAt: '2026-08-13T00:00:00.000Z',
    };
    const session = {
      threadId: 'conversation-uncertain',
      provider: 'claude' as const,
      status: 'ready' as const,
      createdAt: '2026-08-13T00:00:00.000Z',
      updatedAt: '2026-08-13T00:00:00.000Z',
    };
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      executeForegroundMessage: vi.fn().mockRejectedValue(
        new ForegroundMessageIndeterminateError(
          {
            code: 'foreground_message_indeterminate',
            outcome: 'indeterminate',
            receipt,
            receiptStatus: 'unavailable',
            session,
          },
          'Session started, but its accepted receipt is unavailable. Session conversation-uncertain may already be running; do not retry automatically.',
        ),
      ),
    });

    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conversation:fixture',
        clientTurnId: 'fixture-turn',
        message: 'Start safely',
        target: { environment: { kind: 'current' }, agent: 'claude' },
      }),
    });

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({
      kind: 'indeterminate',
      failurePhase: 'indeterminate',
      retryable: false,
      success: false,
      error: expect.stringMatching(
        // Never "later messages are refused": when the engine died during
        // the start its exit retires the claim and the conversation goes on.
        /^Foreground Agent message may have started\. Do not retry automatically: check the conversation for that turn\. If Station still cannot tell whether it started when you send again, that message is refused and the refusal says what will clear it\.$/,
      ),
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
      receipt,
      receiptStatus: 'unavailable',
      session,
    });
  });

  test('fixed delegated/background chat routes derive only their restrictive server intent', async () => {
    const executeForegroundMessage = vi.fn().mockResolvedValue({
      conversationId: 'conversation-fixed-intent',
      sessionId: 'session-fixed-intent',
      providerTurnId: 'turn-fixed-intent',
      target: { kind: 'agent', id: 'claude' },
      resolution: {},
    });
    // #2601: what is stamped is the resolver's answer, not the body's claim.
    const resolvedDelegation = {
      mode: 'isolated-child',
      depth: 1,
      maxDepth: 2,
      parentAgentSlug: 'derived-parent',
      rootAgentSlug: 'derived-root',
    };
    const resolveRequestDelegation = vi.fn().mockResolvedValue({
      context: resolvedDelegation,
      provenance: 'runtime-attested',
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      executeForegroundMessage,
      resolveRequestDelegation,
    });
    const common = {
      conversationId: 'conversation-fixed-intent',
      clientTurnId: 'fixture-turn',
      message: 'Run later',
      target: { environment: { kind: 'current' }, agent: 'claude' },
    };

    expect(
      (
        await app.request('/chat/background', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(common),
        })
      ).status,
    ).toBe(200);
    expect(executeForegroundMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ automaticBackground: true }),
    );

    const delegation = {
      mode: 'isolated-child',
      depth: 1,
      maxDepth: 2,
      parentAgentSlug: 'parent',
      rootAgentSlug: 'root',
    };
    expect(
      (
        await app.request('/chat/delegated', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...common,
            delegation,
            delegationAttestation: 'attestation',
          }),
        })
      ).status,
    ).toBe(200);
    expect(resolveRequestDelegation).toHaveBeenLastCalledWith(
      expect.any(Request),
      { tool: 'send_message', delegation, attestation: 'attestation' },
    );
    const forwarded = executeForegroundMessage.mock.lastCall![0];
    expect(forwarded.delegation).toEqual(resolvedDelegation);
    expect(forwarded.delegationProvenance).toBe('runtime-attested');
    expect(forwarded).not.toHaveProperty('delegationAttestation');

    // Without a resolver, no claimed context is ever stamped.
    const unresolved = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      executeForegroundMessage,
    });
    expect(
      (
        await unresolved.request('/chat/delegated', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...common, delegation }),
        })
      ).status,
    ).toBe(200);
    expect(executeForegroundMessage.mock.lastCall![0]).not.toHaveProperty(
      'delegation',
    );
  });

  test('POST /chat maps an unreachable workspace mount to 503, not 400 (#2552)', async () => {
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      executeForegroundMessage: vi
        .fn()
        .mockRejectedValue(
          new ProjectWorktreeDirectoryError(
            'stalled-project',
            '/mnt/dead',
            'unreachable',
          ),
        ),
    });

    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conversation:1',
        clientTurnId: 'fixture-turn',
        message: 'Send into a stalled mount',
        target: {
          environment: { kind: 'current' },
          agent: 'station',
        },
      }),
    });

    // Temporary server-side infrastructure unavailability, not client input.
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toMatchObject({
      success: false,
      code: 'project_worktree_directory_invalid',
    });
  });
  describe('POST /chat expectedEngine', () => {
    const post = (
      app: ReturnType<typeof createOrchestrationRoutes>,
      expectedEngine?: unknown,
    ) =>
      app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'conversation:1',
          clientTurnId: 'fixture-turn',
          message: 'Send',
          target: {
            environment: { kind: 'current' },
            agent: 'station',
            ...(expectedEngine === undefined ? {} : { expectedEngine }),
          },
        }),
      });

    test('forwards the precondition, with its connection id branded, to the target', async () => {
      const executeForegroundMessage = vi.fn().mockResolvedValue({
        conversationId: 'conversation:1',
        sessionId: 'session:1',
        providerTurnId: 'provider-turn-1',
        target: { kind: 'agent', id: 'station' },
      });
      const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => 'bound-user',
        executeForegroundMessage,
      });

      expect(
        (await post(app, { kind: 'connection', connectionId: 'opencode' }))
          .status,
      ).toBe(200);
      expect(
        executeForegroundMessage.mock.lastCall![0].target.expectedEngine,
      ).toEqual({ kind: 'connection', connectionId: 'opencode' });

      expect((await post(app, { kind: 'station' })).status).toBe(200);
      expect(
        executeForegroundMessage.mock.lastCall![0].target.expectedEngine,
      ).toEqual({ kind: 'station' });
    });

    // It is a precondition: nothing that could aim a request is admitted.
    test.each([
      ['an unknown kind', { kind: 'peer' }],
      [
        'an endpoint beside a connection',
        {
          kind: 'connection',
          connectionId: 'opencode',
          endpoint: 'http://elsewhere',
        },
      ],
      ['a connection with no id', { kind: 'connection' }],
      ['an extra field on station', { kind: 'station', connectionId: 'x' }],
    ])('rejects %s', async (_label, expectedEngine) => {
      const executeForegroundMessage = vi.fn();
      const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => 'bound-user',
        executeForegroundMessage,
      });
      expect((await post(app, expectedEngine)).status).toBe(400);
      expect(executeForegroundMessage).not.toHaveBeenCalled();
    });

    test('a stale expectation is a 409 carrying its code, not malformed input', async () => {
      const { ExecutionEngineChangedError } = await import(
        '../../../services/execution-target/execution-target-resolver.js'
      );
      const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => 'bound-user',
        executeForegroundMessage: vi.fn().mockRejectedValue(
          new ExecutionEngineChangedError(
            'station',
            { kind: 'station' },
            {
              kind: 'connection',
              connectionId: 'opencode' as never,
            },
          ),
        ),
      });

      const res = await post(app, { kind: 'station' });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        success: false,
        code: 'execution_engine_changed',
      });
    });
  });

  test('POST /chat binds the user and forwards one canonical execution target', async () => {
    const executeForegroundMessage = vi.fn().mockResolvedValue({
      conversationId: 'conversation:1',
      sessionId: 'session:1',
      providerTurnId: 'provider-turn-1',
      target: { kind: 'agent', id: 'codex' },
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      executeForegroundMessage,
    });

    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conversation:1',
        message: 'Inspect the target',
        target: {
          environment: { kind: 'saved', id: 'env-remote' },
          agent: 'codex',
          workspace: { kind: 'project', projectSlug: 'station' },
        },
        ambientContext: '[Timezone: America/Denver]',
        clientTurnId: 'client-turn-1',
        userId: 'spoofed-user',
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(
      expect.objectContaining({
        success: true,
        data: expect.objectContaining({ providerTurnId: 'provider-turn-1' }),
      }),
    );
    expect(executeForegroundMessage).toHaveBeenCalledWith({
      conversationId: 'conversation:1',
      message: 'Inspect the target',
      target: {
        environment: { kind: 'saved', id: 'env-remote' },
        agent: 'codex',
        workspace: { kind: 'project', projectSlug: 'station' },
      },
      ambientContext: '[Timezone: America/Denver]',
      clientTurnId: 'client-turn-1',
      userId: 'bound-user',
      // #2493: the test app has no auth boundary, so no grant.
      fullAccessGrant: null,
      // #3568: stops only a same-key retry's join wait; never the send.
      joinWaitSignal: expect.any(AbortSignal),
      clientOrigin: {
        version: 1,
        actor: { kind: 'unknown' },
        reported: { version: 1, surface: 'unknown', build: null },
      },
      // No agent marker, delegation or replay: the person's own chat.
      personChatStart: true,
    });
  });

  test('POST /api/orchestration/chat persists a direct answer that the share path can resolve after reopening the store (#3830, #887)', async () => {
    const directory = mkdtempSync(
      join(tmpdir(), 'orchestration-route-origin-'),
    );
    const eventStore = new EventStore(join(directory, 'orchestration.sqlite'));
    const eventBus = new EventBus();
    const events = new AsyncEventQueue<CanonicalRuntimeEvent>();
    const providerInputs: Array<Record<string, unknown>> = [];
    const adapter = {
      provider: 'station-agent' as const,
      metadata: {
        displayName: 'Station',
        description: 'Early turn-start test adapter',
        capabilities: ['agent-runtime'],
        modelLaunch: {
          defaultAtStart: 'engine-selected',
          omissionAtResume: 'engine-selected',
          omissionPerTurn: 'engine-selected',
          overrideAtStart: true,
          overrideAtResume: true,
          overridePerTurn: true,
        },
      },
      events,
      startSession: vi.fn(async (input: { threadId: string }) => ({
        provider: 'station-agent' as const,
        threadId: input.threadId,
        status: 'ready' as const,
        createdAt: '2026-08-23T00:00:00.000Z',
        updatedAt: '2026-08-23T00:00:00.000Z',
      })),
      sendTurn: vi.fn(async (input: Record<string, unknown>) => {
        providerInputs.push(input);
        events.push({
          eventId: 'early-origin-turn-started',
          method: 'turn.started',
          provider: 'station-agent',
          threadId: String(input.threadId),
          turnId: 'provider-turn-origin',
          createdAt: '2026-08-23T00:00:00.000Z',
        });
        return {
          threadId: String(input.threadId),
          turnId: 'provider-turn-origin',
        };
      }),
      interruptTurn: vi.fn(async () => ({
        outcome: 'no-active-turn' as const,
      })),
      respondToRequest: vi.fn(async () => undefined),
      stopSession: vi.fn(async () => undefined),
      listSessions: vi.fn(async () => []),
      hasSession: vi.fn(async () => false),
      stopAll: vi.fn(async () => undefined),
      streamEvents: (options?: { signal?: AbortSignal }) =>
        events.iterable(options),
    };
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(adapter as any),
      eventBus,
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    const inner = createOrchestrationRoutes(service, {
      eventBus,
      logger: { debug: vi.fn() },
      getUserId: () => LOCAL_OPERATOR_PRINCIPAL_ID,
      executeForegroundMessage: (input) =>
        executeResolvedForegroundMessage(input, {
          resolveEnvironmentAccess: async () => ({
            apiBase: 'http://station.test',
            environmentId: 'environment-current',
            environmentName: 'Current Station',
            kind: 'current',
          }),
          getAgent: async () => ({ slug: 'station', available: true }),
          getConnection: vi.fn(),
          getProject: vi.fn(),
          getProviderAdapter: (provider) =>
            service.getProviderAdapter(provider),
          readInitialConversationContext: async () => undefined,
          readSessionBinding: async () => null,
          startSession: async (_access, startInput) => {
            const started = await service.sessionCommands.execute(
              { type: 'start-session', input: startInput },
              { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
            );
            if (started.status !== 'accepted') throw new Error(started.message);
            // The provider contract returns a started-session handle; this mock
            // drives the real service and reports no handle of its own.
            return undefined;
          },
          sendTurn: async (_access, turnInput, context) => {
            const dispatched = await service.dispatchWithReceipt(
              { type: 'sendTurn', input: turnInput as any },
              context?.clientOrigin
                ? { clientOrigin: context.clientOrigin }
                : undefined,
            );
            return { turnId: (dispatched.result as { turnId: string }).turnId };
          },
          createConversationId: () => 'conversation:route-origin',
        }),
    });
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        credential: 'device-credential',
        authority: 'device-credential',
        deviceId: 'authenticated-device-7',
        source: 'bearer',
      });
      await next();
    });
    app.route('/api/orchestration', inner);
    let serviceOpen = true;
    let eventStoreOpen = true;

    try {
      const response = await app.request('/api/orchestration/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Station-Client-Origin': '1;web;2026.8.23',
        },
        body: JSON.stringify({
          conversationId: 'conversation:route-origin',
          clientTurnId: 'fixture-turn',
          message: 'Persist the early turn event',
          target: { environment: { kind: 'current' }, agent: 'station' },
        }),
      });

      expect(response.status).toBe(200);
      expect(providerInputs).toHaveLength(1);
      expect(providerInputs[0]).not.toHaveProperty('clientOrigin');
      events.push({
        eventId: 'early-origin-answer-delta',
        method: 'content.text-delta',
        provider: 'station-agent',
        threadId: 'conversation:route-origin',
        turnId: 'provider-turn-origin',
        itemId: 'answer-item',
        delta: 'Durable direct answer',
        createdAt: '2026-08-23T00:00:01.000Z',
      });
      events.push({
        eventId: 'early-origin-turn-completed',
        method: 'turn.completed',
        provider: 'station-agent',
        threadId: 'conversation:route-origin',
        turnId: 'provider-turn-origin',
        finishReason: 'stop',
        createdAt: '2026-08-23T00:00:02.000Z',
      });
      await vi.waitFor(() =>
        expect(
          eventStore
            .listEvents('conversation:route-origin')
            .map((event) => event.payload.method),
        ).toContain('turn.completed'),
      );
      expect(
        eventStore
          .listEvents('conversation:route-origin')
          .map((event) => event.payload),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: 'turn.started',
            turnId: 'provider-turn-origin',
            clientOrigin: {
              version: 1,
              actor: { kind: 'device', deviceId: 'authenticated-device-7' },
              reported: { version: 1, surface: 'web', build: '2026.8.23' },
            },
          }),
        ]),
      );

      // Close every live owner before reopening. This proves the answer came
      // through the real foreground route into the on-disk SQLite store, not
      // from the adapter queue or the process-local read model.
      await service.shutdown();
      serviceOpen = false;
      eventStore.close();
      eventStoreOpen = false;
      const reopened = new EventStore(join(directory, 'orchestration.sqlite'));
      try {
        const persistedEvents = reopened
          .listEvents('conversation:route-origin')
          .map((event) => event.payload);
        expect(JSON.stringify(persistedEvents)).toContain(
          'Durable direct answer',
        );

        const shareService = new AnswerShareService({
          store: {
            mint: async (input: Parameters<AnswerShareStore['mint']>[0]) => ({
              record: {
                id: 'share-direct-answer',
                tokenHash: '0'.repeat(64),
                sessionId: input.sessionId,
                turnId: input.turnId,
                ownerUserId: input.ownerUserId ?? null,
                label: input.label ?? null,
                createdAt: '2026-08-23T00:00:03.000Z',
                expiresAt: '2026-08-30T00:00:03.000Z',
                revokedAt: null,
                channel: input.channel,
                contentDigest: input.contentDigest,
              },
              token: 'test-share-token',
            }),
          } as never,
          sessions: {
            readSessionMessages: () =>
              projectRuntimeEventsToMessages(persistedEvents),
          },
          channelObserver: NO_CHANNEL_LOG_OBSERVER,
        });
        const minted = await shareService.mint({
          sessionId: 'conversation:route-origin',
          turnId: 'provider-turn-origin',
          ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
        });
        expect(minted).not.toEqual({ error: 'answer-not-found' });
      } finally {
        reopened.close();
      }
    } finally {
      if (serviceOpen) await service.shutdown();
      if (eventStoreOpen) eventStore.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test.each(['/chat', '/chat/conversation%3Aempty/continue'])(
    'POST %s projects a missing provider turn id as detail-less indeterminate',
    async (path) => {
      const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => 'bound-user',
        executeForegroundMessage: vi.fn().mockResolvedValue({
          conversationId: 'conversation:empty',
          providerTurnId: '',
          target: { kind: 'agent', id: 'codex' },
        }),
        continueForegroundMessage: vi.fn().mockResolvedValue({
          conversationId: 'conversation:empty',
          providerTurnId: '',
          target: { kind: 'agent', id: 'codex' },
        }),
      });
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'conversation:empty',
          clientTurnId: 'fixture-turn',
          message: 'Do not accept without correlation',
          ...(path === '/chat'
            ? { target: { environment: { kind: 'current' }, agent: 'codex' } }
            : {}),
        }),
      });

      expect(res.status).toBe(409);
      await expect(res.json()).resolves.toMatchObject({
        kind: 'indeterminate',
        failurePhase: 'indeterminate',
        retryable: false,
        success: false,
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      });
    },
  );

  test.each([
    ['says nothing about where', undefined, 200],
    ['says here', { kind: 'current' }, 200],
    ['names a third Station', { kind: 'saved', id: 'third' }, 403],
  ])(
    'a connected Station continuing its chat %s',
    async (_name, environment, status) => {
      const continued = vi.fn().mockResolvedValue({
        conversationId: 'conversation:one',
        sessionId: 'session-one',
        providerTurnId: 'turn-2',
        target: { kind: 'agent', id: 'codex' },
      });
      const app = createOrchestrationRoutes(
        {
          ...READABLE_CHAT,
          readCurrentConversationSession: async () => ({
            events: [
              {
                method: 'session.started',
                metadata: { environmentId: 'this-station' },
              },
            ],
          }),
        } as any,
        {
          getUserId: () => ROUTE_TEST_USER_ID,
          eventBus: new EventBus(),
          logger: { debug: vi.fn() },
          continueForegroundMessage: continued,
          resolveInboundDeviceKind: () => 'delegation',
          receiverEnvironmentId: () => 'this-station',
          isRequestPrincipalCurrent: () => true,
        },
      );
      const answer = await app.request('/chat/conversation%3Aone/continue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientTurnId: 'second-turn',
          message: 'And one more thing',
          ...(environment ? { environment } : {}),
        }),
      });
      expect(answer.status, await answer.clone().text()).toBe(status);
      expect(continued).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    },
  );

  test('POST /chat/:conversationId/continue preserves typed indeterminacy', async () => {
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      continueForegroundMessage: vi
        .fn()
        .mockRejectedValue(
          new ForegroundMessageTurnIdentityUnavailableError(
            'Continuation may have started without a provider receipt.',
          ),
        ),
    });
    const res = await app.request('/chat/conversation%3Atyped/continue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-turn',
        message: 'Do not retry typed continuation',
      }),
    });

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({
      kind: 'indeterminate',
      failurePhase: 'indeterminate',
      retryable: false,
      success: false,
      error: expect.stringMatching(
        /^Foreground Agent continuation may have started\. Do not retry automatically: check the conversation for that turn\./,
      ),
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
  });

  test.each(['/chat', '/chat/conversation%3Aambiguous/continue'])(
    'POST %s preserves structural provider-invocation ambiguity as no-retry',
    async (path) => {
      const ambiguous = Object.assign(
        new Error('private provider transport detail'),
        {
          code: 'foreground_message_indeterminate',
          outcome: 'indeterminate',
        },
      );
      const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        executeForegroundMessage: vi.fn().mockRejectedValue(ambiguous),
        continueForegroundMessage: vi.fn().mockRejectedValue(ambiguous),
      });
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'conversation:fixture',
          clientTurnId: 'fixture-turn',
          message: 'Observe this possible effect',
          ...(path === '/chat'
            ? { target: { environment: { kind: 'current' }, agent: 'codex' } }
            : {}),
        }),
      });

      expect(res.status).toBe(409);
      await expect(res.json()).resolves.toEqual({
        kind: 'indeterminate',
        failurePhase: 'indeterminate',
        retryable: false,
        success: false,
        error: expect.stringContaining('may have started'),
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      });
    },
  );

  test('POST /chat/:conversationId/continue keeps detailed indeterminacy stable', async () => {
    const receipt = {
      commandId: 'command-uncertain',
      threadId: 'conversation-uncertain',
      commandType: 'startSession' as const,
      status: 'accepted' as const,
      createdAt: '2026-08-13T00:00:00.000Z',
    };
    const session = {
      threadId: 'conversation-uncertain',
      provider: 'claude' as const,
      status: 'ready' as const,
      createdAt: '2026-08-13T00:00:00.000Z',
      updatedAt: '2026-08-13T00:00:00.000Z',
    };
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      continueForegroundMessage: vi.fn().mockRejectedValue(
        new ForegroundMessageIndeterminateError(
          {
            code: 'foreground_message_indeterminate',
            outcome: 'indeterminate',
            receipt,
            receiptStatus: 'unavailable',
            session,
          },
          'Provider diagnostics must not cross the route seam.',
        ),
      ),
    });
    const res = await app.request('/chat/conversation%3Atyped/continue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-turn',
        message: 'Observe rather than retry',
      }),
    });

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({
      kind: 'indeterminate',
      failurePhase: 'indeterminate',
      retryable: false,
      success: false,
      error: expect.stringMatching(
        /^Foreground Agent continuation may have started\. Do not retry automatically: check the conversation for that turn\./,
      ),
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
      receipt,
      receiptStatus: 'unavailable',
      session,
    });
  });

  test('POST /chat derives a project default only when no explicit environment is supplied', async () => {
    const executeForegroundMessage = vi.fn().mockResolvedValue({
      conversationId: 'conversation:default-environment',
      sessionId: 'session:default-environment',
      providerTurnId: 'provider-turn-default-environment',
      target: { kind: 'agent', id: 'codex' },
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      executeForegroundMessage,
      projectDefaultEnvironment: () => ({
        kind: 'saved',
        id: 'env-project-default' as any,
      }),
    });
    const request = (environment?: { kind: 'current' }) =>
      app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'conversation:default-environment',
          clientTurnId: 'fixture-turn',
          message: 'Resolve the environment',
          target: {
            ...(environment ? { environment } : {}),
            agent: 'codex',
            workspace: { kind: 'project', projectSlug: 'station' },
          },
        }),
      });

    expect((await request()).status).toBe(200);
    expect(executeForegroundMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({
          environment: { kind: 'saved', id: 'env-project-default' },
        }),
      }),
    );

    expect((await request({ kind: 'current' })).status).toBe(200);
    expect(executeForegroundMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ environment: { kind: 'current' } }),
      }),
    );
  });

  test('POST /chat does not resolve a project default for an explicit environment', async () => {
    const executeForegroundMessage = vi.fn().mockResolvedValue({
      conversationId: 'conversation:explicit-environment',
      sessionId: 'session:explicit-environment',
      providerTurnId: 'provider-turn-explicit-environment',
      target: { kind: 'agent', id: 'codex' },
    });
    const projectDefaultEnvironment = vi.fn(() => {
      throw new Error('default environment store unavailable');
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      executeForegroundMessage,
      projectDefaultEnvironment,
    });

    const response = await app.request('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conversation:explicit-environment',
        clientTurnId: 'fixture-turn',
        message: 'Use this Station explicitly',
        target: {
          environment: { kind: 'current' },
          agent: 'codex',
          workspace: { kind: 'project', projectSlug: 'station' },
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(projectDefaultEnvironment).not.toHaveBeenCalled();
    expect(executeForegroundMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ environment: { kind: 'current' } }),
      }),
    );
  });

  test('POST /chat accepts a caption-less image turn and forwards its bytes', async () => {
    const executeForegroundMessage = vi.fn().mockResolvedValue({
      conversationId: 'conversation:image',
      sessionId: 'session:image',
      providerTurnId: 'provider-turn-image',
      target: { kind: 'agent', id: 'station' },
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      executeForegroundMessage,
    });

    const attachment = {
      kind: 'image',
      name: 'pasted.png',
      mimeType: 'image/png',
      size: 3,
      dataUrl: 'data:image/png;base64,YWJj',
    };
    const res = await app.request('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conversation:image',
        clientTurnId: 'fixture-turn',
        message: '',
        attachments: [attachment],
        target: {
          environment: { kind: 'current' },
          agent: 'station',
        },
      }),
    });

    expect(res.status).toBe(200);
    expect(executeForegroundMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message: '', attachments: [attachment] }),
    );
  });

  test('POST /chat logs the dispatch through a conversation-bound child logger, retrievable via ServerLogReader q=<conversationId> (station#1897)', async () => {
    const directory = mkdtempSync(
      join(tmpdir(), 'orchestration-chat-correlation-test-'),
    );
    installServerLogSink({ directory });
    try {
      const realLogger = createLogger({
        name: 'orchestration-chat-correlation-test',
        level: 'debug',
      });
      const executeForegroundMessage = vi.fn().mockResolvedValue({
        conversationId: 'conversation:corr-1',
        sessionId: 'conversation:corr-1',
        providerTurnId: 'provider-turn-correlation',
        target: { kind: 'agent', id: 'codex' },
      });
      const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
        eventBus: new EventBus(),
        logger: realLogger,
        getUserId: () => 'bound-user',
        executeForegroundMessage,
      });

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'conversation:corr-1',
          clientTurnId: 'fixture-turn',
          message: 'Inspect the target',
          target: {
            environment: { kind: 'saved', id: 'env-remote' },
            agent: 'codex',
          },
        }),
      });
      expect(res.status).toBe(200);

      // pino's multistream tee is async-ish; give the event loop a turn.
      await new Promise((resolve) => setImmediate(resolve));

      const reader = createServerLogReader({ directory });
      const result = await reader.query({ q: 'conversation:corr-1' });
      expect(result.entries).toHaveLength(1);
      const [entry] = result.entries;
      expect(entry.msg).toBe('Foreground chat message dispatched');
      expect(entry[LOG_BINDING_KEYS.CONVERSATION_ID]).toBe(
        'conversation:corr-1',
      );
      expect(entry[LOG_BINDING_KEYS.AGENT_SLUG]).toBe('codex');
      expect(entry[LOG_BINDING_KEYS.USER_ID]).toBe('bound-user');
    } finally {
      resetServerLogSinkForTests();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('POST /chat binds the RESOLVED conversationId, never the request body one (station#1897 verify round)', async () => {
    // Discriminating fixture: the request body carries a stale client-supplied
    // conversationId that differs from what execution resolves. The binding
    // must use the resolved handle — binding the request's id would attribute
    // the turn's logs to the wrong conversation. (An independent verifier
    // proved the shipped tests could not distinguish the two.)
    const directory = mkdtempSync(
      join(tmpdir(), 'orchestration-chat-resolved-id-test-'),
    );
    installServerLogSink({ directory });
    try {
      const realLogger = createLogger({
        name: 'orchestration-chat-resolved-id-test',
        level: 'debug',
      });
      const executeForegroundMessage = vi.fn().mockResolvedValue({
        conversationId: 'conversation:resolved-9',
        sessionId: 'conversation:resolved-9',
        providerTurnId: 'provider-turn-resolved',
        target: { kind: 'agent', id: 'codex' },
      });
      const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
        eventBus: new EventBus(),
        logger: realLogger,
        getUserId: () => 'bound-user',
        executeForegroundMessage,
      });

      const res = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientTurnId: 'fixture-turn',
          message: 'Inspect the target',
          conversationId: 'conversation:stale-from-request',
          target: {
            environment: { kind: 'saved', id: 'env-remote' },
            agent: 'codex',
          },
        }),
      });
      expect(res.status).toBe(200);
      await new Promise((resolve) => setImmediate(resolve));

      const reader = createServerLogReader({ directory });
      const byResolved = await reader.query({ q: 'conversation:resolved-9' });
      expect(byResolved.entries).toHaveLength(1);
      expect(byResolved.entries[0][LOG_BINDING_KEYS.CONVERSATION_ID]).toBe(
        'conversation:resolved-9',
      );
      const byStale = await reader.query({
        q: 'conversation:stale-from-request',
      });
      expect(byStale.entries).toHaveLength(0);
    } finally {
      resetServerLogSinkForTests();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('POST /chat/:conversationId/continue uses only the persisted binding key', async () => {
    const continueForegroundMessage = vi.fn().mockResolvedValue({
      conversationId: 'conversation:1',
      sessionId: 'conversation:1',
      providerTurnId: 'provider-turn-continue-1',
      target: { kind: 'agent', id: 'codex' },
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      continueForegroundMessage,
    });

    const res = await app.request('/chat/conversation%3A1/continue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Continue safely',
        clientTurnId: 'client-turn-2',
        environment: { kind: 'saved', id: 'env-remote' },
        target: {
          environment: { kind: 'saved', id: 'forged' },
          agent: 'claude',
        },
        model: 'forged-model',
        userId: 'spoofed-user',
      }),
    });

    expect(res.status).toBe(200);
    expect(continueForegroundMessage).toHaveBeenCalledWith({
      conversationId: 'conversation:1',
      message: 'Continue safely',
      clientTurnId: 'client-turn-2',
      environment: { kind: 'saved', id: 'env-remote' },
      model: undefined,
      userId: 'bound-user',
      // #2493: the test app has no auth boundary, so no grant.
      fullAccessGrant: null,
      // #3568: stops only a same-key retry's join wait; never the send.
      joinWaitSignal: expect.any(AbortSignal),
      clientOrigin: {
        version: 1,
        actor: { kind: 'unknown' },
        reported: { version: 1, surface: 'unknown', build: null },
      },
    });
  });

  // archive#4075 stage 2 review round 1 (F1, HIGH): /chat/:conversationId
  // /continue is the PRIMARY send path after session start (the composer's
  // own mutation) — it resolved a principal for `userId` but dropped it
  // from the payload to `continueForegroundMessage`, so most ordinary
  // turns got no attribution. Pins the fix by asserting `principal` reaches
  // the deps call.
  test('POST /chat/:conversationId/continue forwards the resolved principal, not only userId', async () => {
    const continueForegroundMessage = vi.fn().mockResolvedValue({
      conversationId: 'conversation:1',
      sessionId: 'conversation:1',
      providerTurnId: 'provider-turn-continue-principal',
      target: { kind: 'agent', id: 'codex' },
    });
    const principal = {
      id: 'human:tailscale-serve:alice',
      kind: 'human' as const,
      display: 'Alice',
    };
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      resolvePrincipal: () => principal,
      continueForegroundMessage,
    });

    const res = await app.request('/chat/conversation%3A1/continue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-turn',
        message: 'Continue safely',
      }),
    });

    expect(res.status).toBe(200);
    expect(continueForegroundMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conversation:1',
        userId: principal.id,
        principal,
      }),
    );
  });

  test('POST /chat/:conversationId/continue forwards a validated next-turn model override', async () => {
    const continueForegroundMessage = vi.fn().mockResolvedValue({
      conversationId: 'conversation:1',
      sessionId: 'conversation:1',
      providerTurnId: 'provider-turn-continue-model',
      target: { kind: 'agent', id: 'codex' },
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      continueForegroundMessage,
    });

    const res = await app.request('/chat/conversation%3A1/continue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-turn',
        message: 'Switch models for this turn',
        model: { override: 'gpt-5.6-terra' },
      }),
    });

    expect(res.status).toBe(200);
    expect(continueForegroundMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conversation:1',
        model: { override: 'gpt-5.6-terra' },
        userId: 'bound-user',
      }),
    );
  });

  test.each(['startSession', 'sendTurn'])(
    'POST /commands rejects public %s dispatch without an internal-header exception',
    async (type) => {
      const dispatchWithReceipt = vi.fn();
      const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
      });
      const input =
        type === 'startSession'
          ? { threadId: 'thread-1', provider: 'codex' }
          : { threadId: 'thread-1', input: 'bypass' };

      const res = await app.request('/commands', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-station-internal-token': 'still-not-an-exception',
        },
        body: JSON.stringify({ type, input }),
      });

      expect(res.status).toBe(400);
      expect(dispatchWithReceipt).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['/delegations', { prompt: 'Start work' }],
    ['/delegations/task:1/continue', { message: 'Resume work' }],
  ] as const)(
    '%s returns 409 with the worktree refusal code',
    async (path, body) => {
      const { WorktreeUnavailableError } = await import(
        '../../../services/projects/worktree-provisioning-service.js'
      );
      const refusal = vi.fn().mockRejectedValue(new WorktreeUnavailableError());
      const app = createOrchestrationRoutes({ ...READABLE_CHAT } as never, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => 'bound-user',
        delegateTask: refusal,
        continueDelegatedTask: refusal,
      });
      const response = await app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...body,
          clientTurnId: 'worktree-required',
          target: { environment: { kind: 'current' }, agent: 'station' },
        }),
      });
      expect(refusal).toHaveBeenCalledOnce();
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        success: false,
        code: 'worktree_unavailable',
      });
    },
  );

  test('POST /delegations answers a stale expectedEngine with its code and 409, not an uncoded 400', async () => {
    const { ExecutionEngineChangedError } = await import(
      '../../../services/execution-target/execution-target-resolver.js'
    );
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      delegateTask: vi
        .fn()
        .mockRejectedValue(
          new ExecutionEngineChangedError(
            'codex',
            { kind: 'station' },
            { kind: 'connection', connectionId: 'opencode' as never },
          ),
        ),
    });

    const res = await app.request('/delegations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-delegation-key',
        prompt: 'Review the mobile shell',
        target: {
          environment: { kind: 'current' },
          agent: 'codex',
          expectedEngine: { kind: 'station' },
        },
      }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      success: false,
      code: 'execution_engine_changed',
    });
  });

  test('POST /delegations binds the authenticated user and strips caller-supplied handle identities', async () => {
    const delegateTask = vi.fn().mockResolvedValue({
      taskId: 'task:1',
      sessionId: 'task:1',
      status: 'dispatched',
      resumable: true,
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      delegateTask,
    });

    const res = await app.request('/delegations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-delegation-key',
        prompt: 'Review the mobile shell',
        target: {
          environment: { kind: 'saved', id: 'env-remote' },
          agent: 'codex',
          model: { override: 'gpt-5.6-sol' },
        },
        userId: 'spoofed-user',
        taskId: 'task:poisoned',
        conversationId: 'conversation:poisoned',
        sessionId: 'session:poisoned',
        currentSessionId: 'session:current-poisoned',
      }),
    });

    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({
      success: true,
      data: { taskId: 'task:1', resumable: true },
    });
    expect(delegateTask).toHaveBeenCalledWith({
      clientTurnId: 'fixture-delegation-key',
      createRequestIntent: expect.objectContaining({
        clientTurnId: 'fixture-delegation-key',
      }),
      clientOrigin: {
        version: 1,
        actor: { kind: 'unknown' },
        reported: { version: 1, surface: 'unknown', build: null },
      },
      prompt: 'Review the mobile shell',
      principal: undefined,
      target: {
        environment: { kind: 'saved', id: 'env-remote' },
        agent: 'codex',
        model: { override: 'gpt-5.6-sol' },
      },
      userId: 'bound-user',
      // #2493: the test app has no auth boundary, so no grant.
      fullAccessGrant: null,
    });
  });

  test('POST /delegations accepts modelOptions and cwd and forwards them to delegateTask (#978)', async () => {
    const delegateTask = vi.fn().mockResolvedValue({
      taskId: 'task:2',
      sessionId: 'task:2',
      status: 'dispatched',
      resumable: true,
    });
    const routes = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      delegateTask,
    });
    // A plain folder takes the operator in person (or a granted device), and
    // a request no auth boundary saw is refused.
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

    const res = await app.request('/delegations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-delegation-key',
        prompt: 'Review the mobile shell',
        target: {
          environment: { kind: 'current' },
          agent: 'codex',
          workspace: { kind: 'directory', cwd: '/work/mobile' },
          model: { options: { approvalMode: 'auto', effort: 'high' } },
        },
      }),
    });

    expect(res.status).toBe(200);
    expect(delegateTask).toHaveBeenCalledWith({
      clientTurnId: 'fixture-delegation-key',
      createRequestIntent: expect.objectContaining({
        clientTurnId: 'fixture-delegation-key',
      }),
      clientOrigin: {
        version: 1,
        actor: { kind: 'operator' },
        reported: { version: 1, surface: 'unknown', build: null },
      },
      prompt: 'Review the mobile shell',
      principal: undefined,
      target: {
        environment: { kind: 'current' },
        agent: 'codex',
        workspace: { kind: 'directory', cwd: '/work/mobile' },
        model: { options: { approvalMode: 'auto', effort: 'high' } },
      },
      userId: 'bound-user',
      // The operator credential may grant full access (#2493).
      fullAccessGrant: expect.anything(),
    });
  });

  test('POST /delegations/:taskId/continue accepts modelOptions and forwards it (#978)', async () => {
    const continueDelegatedTask = vi.fn().mockResolvedValue({
      taskId: 'task:2',
      sessionId: 'task:2',
      status: 'dispatched',
      resumable: true,
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      continueDelegatedTask,
    });

    const res = await app.request('/delegations/task:2/continue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-delegation-key',
        message: 'Keep going',
        modelOptions: { thinking: true },
      }),
    });

    expect(res.status).toBe(200);
    expect(continueDelegatedTask).toHaveBeenCalledWith({
      clientTurnId: 'fixture-delegation-key',
      inboundDeviceKind: undefined,
      isRequestAuthorityCurrent: expect.any(Function),
      clientOrigin: {
        version: 1,
        actor: { kind: 'unknown' },
        reported: { version: 1, surface: 'unknown', build: null },
      },
      message: 'Keep going',
      modelOptions: { thinking: true },
      principal: undefined,
      taskId: 'task:2',
      userId: 'bound-user',
      // #2493: the test app has no auth boundary, so no grant.
      fullAccessGrant: null,
    });
    expect(
      continueDelegatedTask.mock.calls[0][0].isRequestAuthorityCurrent(),
    ).toBe(false);
  });

  test('POST /delegations rejects direct engine execution before dispatch', async () => {
    const delegateTask = vi.fn();
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      delegateTask,
    });

    const res = await app.request('/delegations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Do work',
        connection: 'codex',
      }),
    });

    expect(res.status).toBe(400);
    expect(delegateTask).not.toHaveBeenCalled();
  });

  test('POST /delegations/options discovers the selected Station without accepting identity fields', async () => {
    const discoverDelegationOptions = vi.fn().mockResolvedValue({
      environment: { id: 'env-remote', name: 'Remote', kind: 'ssh' },
      targets: [],
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      discoverDelegationOptions,
    });

    const res = await app.request('/delegations/options', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        environmentId: 'env-remote',
        projectPath: '/verified/project',
        userId: 'spoofed-user',
        localUrl: 'http://127.0.0.1:1234',
      }),
    });

    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({
      success: true,
      data: { environment: { id: 'env-remote' }, targets: [] },
    });
    expect(discoverDelegationOptions).toHaveBeenCalledWith({
      environmentId: 'env-remote',
      projectPath: '/verified/project',
    });
  });

  test('bounds delegation discovery identifiers before connecting', async () => {
    const discoverDelegationOptions = vi.fn();
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      discoverDelegationOptions,
    });

    const res = await app.request('/delegations/options', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ environmentId: 'e'.repeat(513) }),
    });

    expect(res.status).toBe(400);
    expect(discoverDelegationOptions).not.toHaveBeenCalled();
  });

  test('GET /delegations lists delegated tasks bound to the authenticated user', async () => {
    const listDelegatedTasks = vi.fn().mockResolvedValue({
      environment: { id: 'env-remote', name: 'Remote', kind: 'ssh' },
      tasks: [],
      truncated: false,
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      listDelegatedTasks,
    });

    const res = await app.request(
      '/delegations?environmentId=env-remote&limit=10',
    );

    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({
      success: true,
      data: { tasks: [] },
    });
    expect(listDelegatedTasks).toHaveBeenCalledWith({
      environmentId: 'env-remote',
      limit: 10,
      userId: 'bound-user',
    });
  });

  test('GET /delegations is unavailable without a bound dep and rejects an invalid limit', async () => {
    const unavailable = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });
    const unavailableRes = await unavailable.request('/delegations');
    expect(unavailableRes.status).toBe(503);

    const listDelegatedTasks = vi.fn();
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      listDelegatedTasks,
    });
    const invalidRes = await app.request('/delegations?limit=0');
    expect(invalidRes.status).toBe(400);
    expect(listDelegatedTasks).not.toHaveBeenCalled();
  });

  test('GET /delegations surfaces a rejection from the service as 400', async () => {
    const listDelegatedTasks = vi
      .fn()
      .mockRejectedValue(new Error('Delegated task inventory is unavailable'));
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      listDelegatedTasks,
    });

    const res = await app.request('/delegations');
    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({
      success: false,
      error: 'Delegated task inventory is unavailable',
    });
  });

  test('GET /delegations/:taskId reads one task snapshot bound to the authenticated user', async () => {
    const observeDelegatedTask = vi.fn().mockResolvedValue({
      taskId: 'task:1',
      status: 'running',
      resumable: true,
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      observeDelegatedTask,
    });

    const res = await app.request('/delegations/task:1?environmentId=env-1');

    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({
      success: true,
      data: { taskId: 'task:1', status: 'running' },
    });
    expect(observeDelegatedTask).toHaveBeenCalledWith({
      environmentId: 'env-1',
      taskId: 'task:1',
      userId: 'bound-user',
    });
  });

  test('GET /delegations/:taskId is unavailable without a bound dep and 400s on rejection', async () => {
    const unavailable = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });
    expect((await unavailable.request('/delegations/task:1')).status).toBe(503);

    const observeDelegatedTask = vi
      .fn()
      .mockRejectedValue(new Error('Delegated task not found'));
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      observeDelegatedTask,
    });
    const res = await app.request('/delegations/missing-task');
    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({
      success: false,
      error: 'Delegated task not found',
    });
  });

  test('GET /delegations/:taskId/events reads a bounded page using the opaque cursor', async () => {
    const observeDelegatedTaskEvents = vi.fn().mockResolvedValue({
      taskId: 'task:1',
      events: [],
      nextCursor: 'station-task-events:v1:5',
      hasMore: false,
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      observeDelegatedTaskEvents,
    });

    const res = await app.request(
      '/delegations/task:1/events?cursor=station-task-events:v1:2&limit=25',
    );

    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({
      success: true,
      data: { nextCursor: 'station-task-events:v1:5' },
    });
    expect(observeDelegatedTaskEvents).toHaveBeenCalledWith({
      cursor: 'station-task-events:v1:2',
      limit: 25,
      taskId: 'task:1',
      userId: 'bound-user',
    });
  });

  test('GET /delegations/:taskId/events is unavailable without a bound dep and 400s on rejection', async () => {
    const unavailable = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });
    expect(
      (await unavailable.request('/delegations/task:1/events')).status,
    ).toBe(503);

    const observeDelegatedTaskEvents = vi
      .fn()
      .mockRejectedValue(new Error('Invalid task event cursor'));
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      observeDelegatedTaskEvents,
    });
    const res = await app.request(
      '/delegations/task:1/events?cursor=not-a-real-cursor',
    );
    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({
      success: false,
      error: 'Invalid task event cursor',
    });
  });

  test('POST /delegations/:taskId/continue sends a follow-up turn bound to the authenticated user', async () => {
    const continueDelegatedTask = vi.fn().mockResolvedValue({
      taskId: 'task:1',
      status: 'dispatched',
      resumable: true,
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      continueDelegatedTask,
    });

    const res = await app.request('/delegations/task:1/continue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-delegation-key',
        message: 'Keep going',
        model: 'gpt-5.6-sol',
        userId: 'spoofed-user',
      }),
    });

    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({
      success: true,
      data: { taskId: 'task:1', status: 'dispatched' },
    });
    expect(continueDelegatedTask).toHaveBeenCalledWith({
      clientTurnId: 'fixture-delegation-key',
      inboundDeviceKind: undefined,
      isRequestAuthorityCurrent: expect.any(Function),
      clientOrigin: {
        version: 1,
        actor: { kind: 'unknown' },
        reported: { version: 1, surface: 'unknown', build: null },
      },
      message: 'Keep going',
      model: 'gpt-5.6-sol',
      principal: undefined,
      taskId: 'task:1',
      userId: 'bound-user',
      // #2493: the test app has no auth boundary, so no grant.
      fullAccessGrant: null,
    });
    expect(
      continueDelegatedTask.mock.calls[0][0].isRequestAuthorityCurrent(),
    ).toBe(false);
  });

  test('POST /delegations/:taskId/continue is unavailable without a bound dep and 400s on rejection', async () => {
    const unavailable = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });
    const unavailableRes = await unavailable.request(
      '/delegations/task:1/continue',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientTurnId: 'fixture-delegation-key',
          message: 'Keep going',
        }),
      },
    );
    expect(unavailableRes.status).toBe(503);

    const continueDelegatedTask = vi
      .fn()
      .mockRejectedValue(new Error('Delegated task not found'));
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      continueDelegatedTask,
    });
    const res = await app.request('/delegations/task:1/continue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientTurnId: 'fixture-delegation-key',
        message: 'Keep going',
      }),
    });
    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({
      success: false,
      error: 'Delegated task not found',
    });
  });

  test('POST /delegations/:taskId/respond resolves an open request bound to the authenticated user', async () => {
    const respondToDelegatedTaskRequest = vi.fn().mockResolvedValue({
      taskId: 'task:1',
      requestId: 'req-1',
      status: 'resolved',
      decision: 'accept',
      resumable: true,
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      respondToDelegatedTaskRequest,
    });

    const res = await app.request('/delegations/task:1/respond', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req-1',
        decision: 'accept',
        userId: 'spoofed-user',
      }),
    });

    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({
      success: true,
      data: { requestId: 'req-1', decision: 'accept' },
    });
    expect(respondToDelegatedTaskRequest).toHaveBeenCalledWith({
      inboundDeviceKind: undefined,
      isRequestAuthorityCurrent: expect.any(Function),
      clientOrigin: {
        version: 1,
        actor: { kind: 'unknown' },
        reported: { version: 1, surface: 'unknown', build: null },
      },
      requestId: 'req-1',
      decision: 'accept',
      principal: undefined,
      taskId: 'task:1',
      userId: 'bound-user',
    });
    expect(
      respondToDelegatedTaskRequest.mock.calls[0][0].isRequestAuthorityCurrent(),
    ).toBe(false);
  });

  test('POST /delegations/:taskId/respond is unavailable without a bound dep, rejects an invalid decision, and 400s on rejection', async () => {
    const unavailable = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });
    const unavailableRes = await unavailable.request(
      '/delegations/task:1/respond',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: 'req-1', decision: 'accept' }),
      },
    );
    expect(unavailableRes.status).toBe(503);

    const respondToDelegatedTaskRequest = vi.fn();
    const invalidApp = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      respondToDelegatedTaskRequest,
    });
    const invalidRes = await invalidApp.request('/delegations/task:1/respond', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'req-1', decision: 'not-a-decision' }),
    });
    expect(invalidRes.status).toBe(400);
    expect(respondToDelegatedTaskRequest).not.toHaveBeenCalled();

    const rejecting = vi
      .fn()
      .mockRejectedValue(new Error('Delegated task request is not open'));
    const rejectingApp = createOrchestrationRoutes(
      { ...READABLE_CHAT } as any,
      {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        respondToDelegatedTaskRequest: rejecting,
      },
    );
    const rejectingRes = await rejectingApp.request(
      '/delegations/task:1/respond',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: 'req-1', decision: 'decline' }),
      },
    );
    expect(rejectingRes.status).toBe(400);
    expect(await readJson(rejectingRes)).toMatchObject({
      success: false,
      error: 'Delegated task request is not open',
    });
  });

  test('POST /delegations/:taskId/interrupt stops the active turn bound to the authenticated user', async () => {
    const interruptDelegatedTask = vi.fn().mockResolvedValue({
      taskId: 'task:1',
      status: 'running',
      interruptRequested: true,
      resumable: true,
    });
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
      interruptDelegatedTask,
    });

    const res = await app.request('/delegations/task:1/interrupt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turnId: 'turn-1', userId: 'spoofed-user' }),
    });

    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({
      success: true,
      data: { interruptRequested: true },
    });
    expect(interruptDelegatedTask).toHaveBeenCalledWith({
      clientOrigin: {
        version: 1,
        actor: { kind: 'unknown' },
        reported: { version: 1, surface: 'unknown', build: null },
      },
      principal: undefined,
      turnId: 'turn-1',
      taskId: 'task:1',
      userId: 'bound-user',
    });
  });

  test('POST /delegations/:taskId/interrupt is unavailable without a bound dep and 400s on rejection', async () => {
    const unavailable = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });
    const unavailableRes = await unavailable.request(
      '/delegations/task:1/interrupt',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    expect(unavailableRes.status).toBe(503);

    const interruptDelegatedTask = vi
      .fn()
      .mockRejectedValue(
        new Error('Delegated task cannot be interrupted while completed'),
      );
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      interruptDelegatedTask,
    });
    const res = await app.request('/delegations/task:1/interrupt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({
      success: false,
      error: 'Delegated task cannot be interrupted while completed',
    });
  });

  test('GET /providers returns orchestration provider summaries', async () => {
    const service = {
      listProviders: vi.fn().mockResolvedValue([
        {
          provider: 'claude',
          prerequisites: [],
          activeSessions: 1,
        },
      ]),
      listSessions: vi.fn().mockResolvedValue([]),
      dispatch: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
    });

    const res = await app.request('/providers');
    const body = await readJson(res);
    expect(body).toEqual({
      success: true,
      data: [
        {
          provider: 'claude',
          prerequisites: [],
          activeSessions: 1,
        },
      ],
    });
    expect(service.listProviders).toHaveBeenCalledWith(
      personalReadAuthority('bound-user'),
    );
  });

  test('GET /providers/:provider/models preserves resolvedModel through real catalog discovery', async () => {
    class CatalogAdapter extends GateTestAdapter {
      async listModelCatalog(): Promise<ProviderAdapterModelCatalog> {
        return {
          models: [
            {
              id: 'sonnet',
              name: 'Sonnet',
              originalId: 'sonnet',
              resolvedModel: 'claude-sonnet-4-5',
            },
          ],
        };
      }
    }
    const eventBus = new EventBus();
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(new CatalogAdapter()),
      eventBus,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    const app = createOrchestrationRoutes(service, {
      eventBus,
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
    });
    const response = await app.request('/providers/claude/models');
    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({
      success: true,
      data: [
        {
          id: 'sonnet',
          name: 'Sonnet',
          originalId: 'sonnet',
          resolvedModel: 'claude-sonnet-4-5',
        },
      ],
    });
  });

  test('GET /providers/:provider/models forwards cancellation to bounded discovery', async () => {
    const getProviderModels = vi
      .fn()
      .mockResolvedValue([
        { id: 'gpt-5.4', name: 'GPT-5.4', originalId: 'gpt-5.4' },
      ]);
    const service = {
      getProviderModels,
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
    });

    const request = new Request('http://localhost/providers/codex/models');
    const res = await app.request(request);

    expect(res.status).toBe(200);
    expect(getProviderModels).toHaveBeenCalledWith('codex', {
      signal: request.signal,
    });
    expect(await readJson(res)).toMatchObject({
      success: true,
      data: [{ id: 'gpt-5.4' }],
    });
  });

  test('POST /commands rejects aggregate attachment bytes at the HTTP boundary', async () => {
    const dispatchWithReceipt = vi.fn();
    const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });
    const bytes = Buffer.alloc(4 * 1024 * 1024, 1);
    const dataUrl = `data:image/png;base64,${bytes.toString('base64')}`;
    const response = await app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'sendTurn',
        input: {
          threadId: 'thread-aggregate-limit',
          input: 'Review these',
          attachments: Array.from({ length: 4 }, (_, index) => ({
            kind: 'image',
            name: `screen-${index}.png`,
            mimeType: 'image/png',
            size: bytes.byteLength,
            dataUrl,
          })),
        },
      }),
    });

    expect(response.status).toBe(400);
    expect(dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('POST /commands rejects declared oversized bodies before JSON parsing', async () => {
    const dispatchWithReceipt = vi.fn();
    const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });
    const response = await app.request('/commands', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(CHAT_ATTACHMENT_MAX_COMMAND_JSON_BYTES + 1),
      },
      body: '{}',
    });

    expect(response.status).toBe(413);
    expect(dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('POST /commands answers a folder refusal as final: its reason, its code, not retryable (#3386)', async () => {
    const reason =
      'Station will not continue this conversation as a No project chat in its folder, because it is outside your home folder.';
    const dispatchWithReceipt = vi
      .fn()
      .mockRejectedValue(new ContinuationPlaceRefusedError(reason));
    const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });
    const res = await app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'adoptSession',
        sourceThreadId: 'external:claude:source',
        target: { kind: 'own-folder' },
      }),
    });
    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({
      success: false,
      error: reason,
      code: 'continuation_place_refused',
      retryable: false,
    });
  });

  test('POST /commands passes a named continuation target through and refuses one that carries a path (#3386)', async () => {
    const dispatchWithReceipt = vi.fn().mockResolvedValue({
      receipt: {
        commandId: 'cmd-adopt',
        threadId: 'external:claude:source',
        commandType: 'adoptSession',
        status: 'accepted',
        createdAt: '2026-10-05T00:00:00.000Z',
      },
      result: { provider: 'claude', threadId: 'station-child' },
    });
    const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });
    const post = (target: unknown) =>
      app.request('/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'adoptSession',
          sourceThreadId: 'external:claude:source',
          target,
        }),
      });

    expect((await post({ kind: 'own-folder' })).status).toBe(200);
    expect(dispatchWithReceipt).toHaveBeenLastCalledWith(
      {
        type: 'adoptSession',
        sourceThreadId: 'external:claude:source',
        target: { kind: 'own-folder' },
      },
      expect.anything(),
    );
    // The folder is always the conversation's own: a target naming one is
    // refused before anything is dispatched.
    dispatchWithReceipt.mockClear();
    expect((await post({ kind: 'own-folder', cwd: '/' })).status).toBe(400);
    expect(
      (await post({ kind: 'project', projectSlug: 'station', cwd: '/' }))
        .status,
    ).toBe(400);
    expect((await post({ kind: 'somewhere' })).status).toBe(400);
    expect(dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('POST /commands accepts adoption with only an opaque Station source id', async () => {
    const dispatchWithReceipt = vi.fn().mockResolvedValue({
      receipt: {
        commandId: 'cmd-adopt',
        threadId: 'external:claude:source',
        commandType: 'adoptSession',
        status: 'accepted',
        createdAt: '2026-07-22T00:00:00.000Z',
      },
      result: { provider: 'claude', threadId: 'station-child' },
    });
    const actionOperations = {
      create: vi.fn().mockResolvedValue({ id: 'operation-1', revision: 1 }),
      update: vi
        .fn()
        .mockResolvedValueOnce({
          kind: 'updated',
          operation: { id: 'operation-1', revision: 2 },
        })
        .mockResolvedValue({ kind: 'updated' }),
    };
    const app = createOrchestrationRoutes(
      { dispatchWithReceipt, canUserAdoptSession: () => true } as any,
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => ROUTE_TEST_USER_ID,
        actionOperations: actionOperations as any,
      },
    );

    const res = await app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'adoptSession',
        sourceThreadId: 'external:claude:source',
        sourceSessionId: 'must-not-be-accepted',
        cwd: '/must/not/be/accepted',
      }),
    });

    expect(res.status).toBe(200);
    expect(dispatchWithReceipt).toHaveBeenCalledWith(
      {
        type: 'adoptSession',
        sourceThreadId: 'external:claude:source',
      },
      {
        userId: ROUTE_TEST_USER_ID,
        tenantExecutionContext: undefined,
        clientOrigin: {
          version: 1,
          actor: { kind: 'unknown' },
          reported: { version: 1, surface: 'unknown', build: null },
        },
      },
    );
    expect(await readJson(res)).toMatchObject({
      success: true,
      data: { threadId: 'station-child' },
    });
    expect(actionOperations.create).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: ROUTE_TEST_USER_ID }),
      expect.objectContaining({
        scope: expect.objectContaining({ sessionId: 'external:claude:source' }),
        domain: {
          kind: 'session-handoff',
          sourceSessionId: 'external:claude:source',
        },
      }),
    );
    expect(actionOperations.update).toHaveBeenLastCalledWith(
      expect.any(Object),
      'operation-1',
      expect.objectContaining({
        status: 'succeeded',
        expectedRevision: 2,
        domain: {
          kind: 'session-handoff',
          sourceSessionId: 'external:claude:source',
          targetSessionId: 'station-child',
        },
        reentry: { kind: 'session', sessionId: 'station-child' },
      }),
    );
  });

  test('POST /commands stores nothing about an adoption that the caller may not make', async () => {
    const dispatchWithReceipt = vi.fn();
    const canUserAdoptSession = vi.fn(() => false);
    const actionOperations = { create: vi.fn(), update: vi.fn() };
    const app = createOrchestrationRoutes(
      { dispatchWithReceipt, canUserAdoptSession } as any,
      {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        actionOperations: actionOperations as any,
      },
    );
    const response = await app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'adoptSession',
        sourceThreadId: 'external:claude:opaque',
      }),
    });
    expect(response.status).toBe(404);
    expect(canUserAdoptSession).toHaveBeenCalledWith(
      'external:claude:opaque',
      ROUTE_TEST_USER_ID,
      undefined,
      false,
    );
    expect(actionOperations.create).not.toHaveBeenCalled();
    expect(dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('POST /commands rejects a malformed adoption idempotency key', async () => {
    const dispatchWithReceipt = vi.fn();
    const app = createOrchestrationRoutes({ dispatchWithReceipt } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });

    const response = await app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'adoptSession',
        sourceThreadId: 'external:claude:source',
        idempotencyKey: 'not-a-uuid',
      }),
    });

    expect(response.status).toBe(400);
    expect(dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('POST /commands exposes retryable typed adoption contention', async () => {
    const dispatchWithReceipt = vi
      .fn()
      .mockRejectedValue(new AdoptionContinuationInProgressError());
    const actionOperations = {
      create: vi.fn().mockResolvedValue({ id: 'handoff-stable', revision: 1 }),
      update: vi
        .fn()
        .mockResolvedValueOnce({
          kind: 'updated',
          operation: { id: 'handoff-stable', revision: 2 },
        })
        .mockResolvedValue({ kind: 'updated' }),
    };
    const app = createOrchestrationRoutes(
      { dispatchWithReceipt, canUserAdoptSession: () => true } as any,
      {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        actionOperations: actionOperations as any,
      },
    );

    const response = await app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'adoptSession',
        sourceThreadId: 'external:claude:source',
        idempotencyKey: '77777777-7777-4777-8777-777777777777',
      }),
    });

    expect(response.status).toBe(409);
    expect(await readJson(response)).toEqual({
      kind: 'busy',
      failurePhase: 'refused',
      success: false,
      error: 'Continuation is being created — retry shortly.',
      code: 'adoption_continuation_in_progress',
      retryable: true,
    });
    expect(actionOperations.update).toHaveBeenLastCalledWith(
      expect.any(Object),
      'handoff-stable',
      expect.objectContaining({
        expectedRevision: 2,
        status: 'running',
        progress: {
          kind: 'phase',
          code: 'reconciliation-required',
        },
      }),
    );
  });

  test('POST /commands rejects model selectors beyond the catalog bound', async () => {
    const service = {
      dispatchWithReceipt: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });

    const res = await app.request('/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'startSession',
        input: {
          threadId: 'thread-oversized',
          provider: 'codex',
          modelId: 'x'.repeat(513),
        },
      }),
    });

    expect(res.status).toBe(400);
    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
    expect(await readJson(res)).toMatchObject({
      success: false,
      error: 'Validation failed',
    });
  });

  test('GET /commands/receipts exposes command receipt history and detail', async () => {
    const receipt = {
      commandId: 'cmd-9',
      threadId: 'thread-9',
      commandType: 'sendTurn',
      status: 'accepted',
      createdAt: '2026-03-28T00:00:00.000Z',
    };
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      listCommandReceipts: vi.fn().mockReturnValue([receipt]),
      readCommandReceipt: vi.fn().mockReturnValue(receipt),
      dispatchWithReceipt: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });

    const listRes = await app.request('/commands/receipts?threadId=thread-9');
    expect(await readJson(listRes)).toEqual({
      success: true,
      data: [receipt],
    });
    expect(service.listCommandReceipts).toHaveBeenCalledWith(
      personalReadAuthority(ROUTE_TEST_USER_ID),
      'thread-9',
    );

    const detailRes = await app.request('/commands/receipts/cmd-9');
    expect(await readJson(detailRes)).toEqual({
      success: true,
      data: receipt,
    });
    expect(service.readCommandReceipt).toHaveBeenCalledWith(
      'cmd-9',
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );
  });

  test.each([
    [
      'an operate device, a chat it may rename',
      'orchestration:operate',
      true,
      true,
    ],
    [
      'an operate device, a chat it may not',
      'orchestration:operate',
      false,
      false,
    ],
    [
      'a read-only device, a chat its person may rename',
      'orchestration:read',
      true,
      false,
    ],
  ])(
    'GET /sessions/read-model says canRename by the rename route own rule: %s',
    async (_name, scope, allowed, canRename) => {
      const canUserRenameSession = vi.fn().mockReturnValue(allowed);
      const app = new Hono();
      app.use('*', async (c, next) => {
        setGrantedPairingScope(c, scope);
        await next();
      });
      app.route(
        '/',
        createOrchestrationRoutes(
          {
            listSessionReadModel: vi
              .fn()
              .mockResolvedValue([
                { provider: 'claude', threadId: 'thread-1' },
              ]),
            canUserRenameSession,
          } as any,
          {
            eventBus: new EventBus(),
            logger: { debug: vi.fn() },
            getUserId: () => ROUTE_TEST_USER_ID,
          },
        ),
      );
      const { data } = await readJson(
        await app.request('/sessions/read-model'),
      );
      expect(data).toEqual([
        { provider: 'claude', threadId: 'thread-1', canRename },
      ]);
    },
  );

  test('GET /sessions/read-model and /sessions/loaded expose stable read-model surfaces', async () => {
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      canUserRenameSession: vi.fn().mockReturnValue(true),
      listSessionReadModel: vi.fn().mockResolvedValue([
        {
          provider: 'claude',
          threadId: 'thread-1',
          status: 'running',
          isLoaded: true,
          isPersisted: true,
          eventCount: 2,
          createdAt: '2026-03-28T00:00:00.000Z',
          updatedAt: '2026-03-28T00:00:01.000Z',
        },
      ]),
      listLoadedSessionReadModel: vi.fn().mockResolvedValue([
        {
          provider: 'claude',
          threadId: 'thread-1',
          status: 'running',
          isLoaded: true,
          isPersisted: true,
          eventCount: 2,
          createdAt: '2026-03-28T00:00:00.000Z',
          updatedAt: '2026-03-28T00:00:01.000Z',
        },
      ]),
      listAgentRuns: vi.fn(),
      readAgentRun: vi.fn(),
      readSession: vi.fn(),
      dispatch: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });

    const readModelRes = await app.request('/sessions/read-model');
    expect(await readJson(readModelRes)).toEqual({
      success: true,
      data: [
        expect.objectContaining({
          threadId: 'thread-1',
          isLoaded: true,
          isPersisted: true,
        }),
      ],
    });

    const loadedRes = await app.request('/sessions/loaded');
    expect(await readJson(loadedRes)).toEqual({
      success: true,
      data: [
        expect.objectContaining({
          threadId: 'thread-1',
          isLoaded: true,
        }),
      ],
    });
    expect(service.listSessionReadModel).toHaveBeenCalledWith(
      personalReadAuthority(ROUTE_TEST_USER_ID),
      { purpose: 'session-list', signal: expect.any(AbortSignal) },
    );
    expect(service.listLoadedSessionReadModel).toHaveBeenCalledWith(
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );
  });

  test('an abandoned inventory read closes with 499 and a reconnect reads through a new worker', async () => {
    const directory = makeTempDir('inventory-abort-');
    const eventStore = new EventStore(join(directory, 'orchestration.sqlite'));
    const eventBus = new EventBus();
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
      eventBus,
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    const app = createOrchestrationRoutes(service, {
      eventBus,
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });
    const controller = new AbortController();
    const read = SessionInventoryReader.prototype.read;
    const reads = vi
      .spyOn(SessionInventoryReader.prototype, 'read')
      .mockImplementationOnce(function (this: SessionInventoryReader, signal) {
        const pending = read.call(this, signal);
        controller.abort({ disconnect: true });
        return pending;
      });
    try {
      const closed = await app.request('/sessions/read-model', {
        signal: controller.signal,
      });
      expect(closed.status).toBe(499);
      expect(await closed.text()).toBe('');
      expect(reads).toHaveBeenCalledTimes(1);
      const fresh = await app.request('/sessions/read-model');
      expect(fresh.status).toBe(200);
      expect(await readJson(fresh)).toEqual({ success: true, data: [] });
      expect(reads.mock.calls.length).toBeGreaterThan(1);
    } finally {
      reads.mockRestore();
      eventStore.close();
    }
  });

  test('a store error racing an abandoned inventory read still reaches error handling', async () => {
    const controller = new AbortController();
    const failure = new Error('inventory unavailable');
    const app = createOrchestrationRoutes(
      {
        listSessionReadModel: async () => {
          controller.abort(new Error(failure.message));
          throw failure;
        },
      } as never,
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => ROUTE_TEST_USER_ID,
      },
    );
    const onError = vi.fn((error: Error) => {
      expect(error).toBe(failure);
      return new Response(null, { status: 500 });
    });
    app.onError(onError);
    const response = await app.request('/sessions/read-model', {
      signal: controller.signal,
    });
    expect(response.status).toBe(500);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  test('GET /sessions/read-model starts peer delegation reconciliation under the caller principal (#847)', async () => {
    const refreshDelegatedTaskActivity = vi.fn().mockResolvedValue(undefined);
    const service = {
      canUserRenameSession: vi.fn().mockReturnValue(true),
      listSessionReadModel: vi.fn().mockResolvedValue([
        {
          provider: 'station-agent',
          threadId: 'peer-delegation:847',
          status: 'closed',
          lifecycleState: 'completed',
          isLoaded: false,
          isPersisted: true,
          eventCount: 2,
          createdAt: '2026-08-29T00:00:00.000Z',
          updatedAt: '2026-08-29T00:00:01.000Z',
          delegation: {
            taskId: 'task-peer-847',
            environmentKind: 'peer',
            environmentId: 'environment-peer',
          },
        },
      ]),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
      refreshDelegatedTaskActivity,
    });

    const response = await app.request('/sessions/read-model');

    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({
      success: true,
      data: [
        expect.objectContaining({
          lifecycleState: 'completed',
          delegation: expect.objectContaining({ environmentKind: 'peer' }),
        }),
      ],
    });
    // The scoping half of archive#847, unchanged: reconciliation runs under
    // the CALLER's principal, never a default or another user's.
    expect(refreshDelegatedTaskActivity).toHaveBeenCalledWith({
      userId: ROUTE_TEST_USER_ID,
    });
    // Still kicked off before the read model is built. It is no longer
    // AWAITED first — the refresh reads each live peer delegation over HTTP
    // with a 1.5s timeout apiece, so its result reaches Activity through the
    // store on the next poll rather than by blocking this one. The
    // non-blocking half is proven directly by the two tests below.
    expect(
      refreshDelegatedTaskActivity.mock.invocationCallOrder[0],
    ).toBeLessThan(service.listSessionReadModel.mock.invocationCallOrder[0]);
  });

  test('GET /sessions/read-model answers before peer reconciliation and exposes the committed result on the next GET (#847)', async () => {
    // Hold the peer across the first GET; its completion is visible on the next GET.
    let finish!: () => void;
    const outstanding = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let state = 'running';
    const refreshDelegatedTaskActivity = vi.fn(async () => {
      await outstanding;
      state = 'completed';
    });
    const service = {
      canUserRenameSession: vi.fn().mockReturnValue(true),
      listSessionReadModel: vi.fn(async () => [
        { threadId: 'thread-1', lifecycleState: state, isLoaded: false },
      ]),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
      refreshDelegatedTaskActivity,
    });

    const startedAt = Date.now();
    const response = await app.request('/sessions/read-model');
    const elapsedMs = Date.now() - startedAt;

    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({
      success: true,
      data: [
        expect.objectContaining({
          threadId: 'thread-1',
          lifecycleState: 'running',
        }),
      ],
    });
    expect(refreshDelegatedTaskActivity).toHaveBeenCalledTimes(1);
    // The local store read is all this request waits on. Generous enough that
    // host load cannot red it, and unreachable for a request that waits on a
    // promise with no resolution path at all.
    expect(elapsedMs).toBeLessThan(1_000);
    finish();
    await outstanding;
    const next = await app.request('/sessions/read-model');
    expect(await readJson(next)).toEqual({
      success: true,
      data: [expect.objectContaining({ lifecycleState: 'completed' })],
    });
  });

  test('concurrent read-model polls share one peer refresh, and a later poll starts a fresh one (#847)', async () => {
    let releaseRefresh: (() => void) | undefined;
    const refreshDelegatedTaskActivity = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseRefresh = resolve;
        }),
    );
    const service = {
      listSessionReadModel: vi.fn().mockResolvedValue([]),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
      refreshDelegatedTaskActivity,
    });

    const responses = await Promise.all([
      app.request('/sessions/read-model'),
      app.request('/sessions/read-model'),
      app.request('/sessions/read-model'),
    ]);

    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200,
    ]);
    // Every poll answered; only one of them opened peer connections. Without
    // the single flight, a 3-second poll interval and a refresh slower than
    // it stack a new fan-out per poll forever.
    expect(refreshDelegatedTaskActivity).toHaveBeenCalledTimes(1);
    expect(service.listSessionReadModel).toHaveBeenCalledTimes(3);

    // The latch must CLEAR, not stick: a single flight that never released
    // would mean peer evidence is reconciled exactly once per process.
    releaseRefresh?.();
    await Promise.resolve();
    await Promise.resolve();
    expect((await app.request('/sessions/read-model')).status).toBe(200);
    expect(refreshDelegatedTaskActivity).toHaveBeenCalledTimes(2);
  });

  // A failing refresh must clear its own latch. Both shapes are covered
  // because they reach the latch differently: a SYNCHRONOUS throw runs the
  // whole try/catch to completion before the async IIFE returns its promise,
  // so cleanup arranged from inside that body targets a key the caller has
  // not written yet. The production binding resolves
  // `readAuthorityForExecution(input.userId)` before its async body, so a
  // synchronous throw is reachable, and the failure mode is silent: peer
  // reconciliation simply stops for that user until the process restarts.
  test('a refresh that throws SYNCHRONOUSLY still answers, warns, and leaves the latch clear (#847)', async () => {
    const refreshDelegatedTaskActivity = vi.fn((): Promise<void> => {
      throw new Error('authority unresolved');
    });
    const warn = vi.fn();
    const service = {
      listSessionReadModel: vi.fn().mockResolvedValue([]),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn(), warn },
      getUserId: () => ROUTE_TEST_USER_ID,
      refreshDelegatedTaskActivity,
    });

    // The poll answers from the local store; the peer's failure is not the
    // caller's problem and never reaches the response.
    expect((await app.request('/sessions/read-model')).status).toBe(200);
    expect(warn).toHaveBeenCalledWith(
      'Peer delegation activity refresh failed',
      expect.objectContaining({ error: 'authority unresolved' }),
    );

    // The latch is clear, so the NEXT poll tries again. A leaked latch is
    // invisible from the response — it looks exactly like this one.
    await Promise.resolve();
    expect((await app.request('/sessions/read-model')).status).toBe(200);
    expect(refreshDelegatedTaskActivity).toHaveBeenCalledTimes(2);
  });

  test('a refresh that REJECTS still answers, warns, and leaves the latch clear (#847)', async () => {
    const refreshDelegatedTaskActivity = vi.fn(() =>
      Promise.reject(new Error('peer unreachable')),
    );
    const debug = vi.fn();
    const service = {
      listSessionReadModel: vi.fn().mockResolvedValue([]),
    };
    // No `warn` on this double deliberately: the fallback to `debug` is the
    // shape most of this file's existing test doubles have, and it had never
    // been executed.
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug },
      getUserId: () => ROUTE_TEST_USER_ID,
      refreshDelegatedTaskActivity,
    });

    expect((await app.request('/sessions/read-model')).status).toBe(200);
    await Promise.resolve();
    await Promise.resolve();
    expect(debug).toHaveBeenCalledWith(
      'Peer delegation activity refresh failed',
      expect.objectContaining({ error: 'peer unreachable' }),
    );

    expect((await app.request('/sessions/read-model')).status).toBe(200);
    expect(refreshDelegatedTaskActivity).toHaveBeenCalledTimes(2);
  });

  test("one caller's outstanding refresh does not suppress another caller's (#847)", async () => {
    // The single flight is keyed by principal. A global latch would let the
    // first poller on a shared Station hold every other user's peer
    // reconciliation for as long as its own peers stay slow — their
    // delegations would simply stop updating, with nothing to see.
    const refreshDelegatedTaskActivity = vi.fn(
      () => new Promise<void>(() => {}),
    );
    const service = { listSessionReadModel: vi.fn().mockResolvedValue([]) };
    const principals = {
      alice: { id: 'human:alice', kind: 'human' as const, display: 'Alice' },
      bob: { id: 'human:bob', kind: 'human' as const, display: 'Bob' },
    };
    let caller: keyof typeof principals = 'alice';
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      resolvePrincipal: () => principals[caller],
      refreshDelegatedTaskActivity,
    });

    expect((await app.request('/sessions/read-model')).status).toBe(200);
    expect((await app.request('/sessions/read-model')).status).toBe(200);
    expect(refreshDelegatedTaskActivity).toHaveBeenCalledTimes(1);

    caller = 'bob';
    expect((await app.request('/sessions/read-model')).status).toBe(200);

    expect(refreshDelegatedTaskActivity).toHaveBeenCalledTimes(2);
    expect(refreshDelegatedTaskActivity).toHaveBeenNthCalledWith(1, {
      userId: principals.alice.id,
    });
    expect(refreshDelegatedTaskActivity).toHaveBeenNthCalledWith(2, {
      userId: principals.bob.id,
    });
  });

  // archive#4466: the test above mocks `OrchestrationService` entirely, so
  // it proves the route calls `listSessionReadModel` but says nothing about
  // how that method reads the store. This test enters through the REAL
  // route handler with a REAL `OrchestrationService`/`EventStore` pair (the
  // same real-service pattern the origin-preservation chat test above
  // uses), so the wiring from HTTP request to the batched store read is
  // proven end to end rather than asserted at the service boundary.
  test('GET /sessions/read-model reads every visible thread through the batched projection query, not one per thread (station#4466)', async () => {
    const directory = mkdtempSync(
      join(tmpdir(), 'orchestration-route-read-model-batch-'),
    );
    const eventStore = new EventStore(join(directory, 'orchestration.sqlite'));
    const eventBus = new EventBus();
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
      eventBus,
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    const app = createOrchestrationRoutes(service, {
      eventBus,
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });

    const project = vi.spyOn(SessionInventoryReader.prototype, 'project');
    try {
      const threadIds = Array.from(
        { length: 15 },
        (_, index) => `route-read-model-thread-${index}`,
      );
      for (const threadId of threadIds) {
        eventStore.upsertSession({
          provider: 'claude',
          threadId,
          status: 'ready',
          createdAt: '2026-08-26T00:00:00.000Z',
          updatedAt: '2026-08-26T00:00:00.000Z',
        });
        eventStore.appendEvent({
          eventId: `${threadId}-started`,
          provider: 'claude',
          threadId,
          createdAt: '2026-08-26T00:00:00.000Z',
          method: 'session.started',
          sessionId: threadId,
          metadata: { agentSlug: 'claude', userId: ROUTE_TEST_USER_ID },
        });
        eventStore.appendEvent({
          eventId: `${threadId}-turn-started`,
          provider: 'claude',
          threadId,
          turnId: 'turn-1',
          createdAt: '2026-08-26T00:00:00.000Z',
          method: 'turn.started',
          prompt: `prompt for ${threadId}`,
        });
      }

      const synchronous = vi.spyOn(
        eventStore,
        'listSessionProjectionEventsForThreads',
      );
      const single = vi.spyOn(eventStore, 'listSessionProjectionEvents');

      const response = await app.request('/sessions/read-model');
      const body = (await readJson(response)) as {
        data: Array<{ threadId: string; lastEventMethod?: string }>;
      };

      expect(response.status).toBe(200);
      expect(body.data).toHaveLength(threadIds.length);
      expect(body.data.map((session) => session.threadId)).toEqual(
        expect.arrayContaining(threadIds),
      );
      // A grouping bug that buckets every thread's rows under the wrong key
      // (e.g. the FIRST thread in the superset) still returns every
      // threadId — presence comes from the persisted-session read, which
      // this fix never touched — and a per-thread `undefined` fold would
      // simply omit `lastEventMethod` rather than throw. Pin the folded
      // CONTENT, not just presence: every seeded thread appended
      // `session.started` then `turn.started`, so a correct fold's latest
      // fact is that thread's OWN `turn.started`.
      for (const threadId of threadIds) {
        const session = body.data.find((entry) => entry.threadId === threadId);
        expect(session?.lastEventMethod).toBe('turn.started');
      }

      // The wiring proof: exactly one batched call, covering every visible
      // thread, and zero calls through the retired per-thread path this
      // route used to loop over.
      expect(project).toHaveBeenCalledTimes(1);
      expect([...project.mock.calls[0]![0]].sort()).toEqual(
        [...threadIds].sort(),
      );
      expect(synchronous).not.toHaveBeenCalled();
      expect(single).not.toHaveBeenCalled();
    } finally {
      project.mockRestore();
      eventStore.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('hosted reads use only the ingress tenant authority, fail closed when it is absent, and never serialize it (#1707)', async () => {
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [
        { id: 'tenant-alpha', authority: 'alpha.station.test' },
        { id: 'tenant-bravo', authority: 'bravo.station.test' },
      ],
    });
    const sessionFor = (authority: {
      tenantExecutionContext?: { tenantId: string };
    }) =>
      authority.tenantExecutionContext?.tenantId === 'tenant-alpha'
        ? [{ threadId: 'thread-a', provider: 'claude' }]
        : authority.tenantExecutionContext?.tenantId === 'tenant-bravo'
          ? [{ threadId: 'thread-b', provider: 'codex' }]
          : [];
    const service = {
      listProviders: vi.fn().mockResolvedValue([]),
      listSessions: vi.fn().mockImplementation(sessionFor),
      canUserRenameSession: vi.fn(
        (_threadId: string, authority: { mode: string }) =>
          authority.mode !== 'hosted',
      ),
      listSessionReadModel: vi.fn().mockImplementation(sessionFor),
      listLoadedSessionReadModel: vi.fn().mockImplementation(sessionFor),
      listAgentRuns: vi.fn().mockResolvedValue([]),
      readAgentRun: vi.fn().mockResolvedValue(null),
      readSession: vi.fn().mockResolvedValue(null),
      readSessionMessages: vi.fn().mockReturnValue([]),
      readSessionEventPage: vi.fn().mockResolvedValue(null),
      readSessionFlowRun: vi.fn().mockResolvedValue(null),
      readSessionBuilderRun: vi.fn().mockResolvedValue(null),
      listCommandReceipts: vi.fn().mockReturnValue([]),
      readCommandReceipt: vi.fn().mockReturnValue(null),
      listProjectSessionBoard: vi.fn().mockResolvedValue([]),
    };
    const routes = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'shared-hosted-user',
      hostedTenantRegistry: registry,
    });
    const app = new Hono();
    app.use('*', createHostedTenantMiddleware(registry));
    app.route('', routes);
    const requestFor = (tenantId: string) =>
      app.fetch(
        new Request('http://station.test/sessions/read-model', {
          headers: {
            [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            [INTERNAL_TENANT_HEADER]: tenantId,
          },
        }),
        { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as any,
      );

    const alpha = await requestFor('tenant-alpha');
    const bravo = await requestFor('tenant-bravo');
    expect(await readJson(alpha)).toEqual({
      success: true,
      data: [{ threadId: 'thread-a', provider: 'claude', canRename: false }],
    });
    expect(await readJson(bravo)).toEqual({
      success: true,
      data: [{ threadId: 'thread-b', provider: 'codex', canRename: false }],
    });
    expect(service.listSessionReadModel).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        userId: 'shared-hosted-user',
        mode: 'hosted',
        tenantExecutionContext: { tenantId: 'tenant-alpha', source: 'request' },
      }),
      { purpose: 'session-list', signal: expect.any(AbortSignal) },
    );
    expect(service.listSessionReadModel).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        userId: 'shared-hosted-user',
        mode: 'hosted',
        tenantExecutionContext: { tenantId: 'tenant-bravo', source: 'request' },
      }),
      { purpose: 'session-list', signal: expect.any(AbortSignal) },
    );
    expect(
      JSON.stringify(await readJson(await requestFor('tenant-alpha'))),
    ).not.toContain('tenant-alpha');

    // The route itself remains fail-closed if hosted wiring reaches it
    // without trusted ingress context; a query/header/body cannot fill this.
    const unbound = await routes.request(
      '/sessions/read-model?tenantId=tenant-alpha',
      {
        headers: { [INTERNAL_TENANT_HEADER]: 'tenant-alpha' },
      },
    );
    expect(await readJson(unbound)).toEqual({ success: true, data: [] });
    expect(service.listSessionReadModel).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: 'hosted',
        tenantExecutionContext: undefined,
      }),
      { purpose: 'session-list', signal: expect.any(AbortSignal) },
    );
  });

  test('session board route lists project sessions and transition route validates actions', async () => {
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      listSessionReadModel: vi.fn(),
      listLoadedSessionReadModel: vi.fn(),
      listProjectSessionBoard: vi.fn().mockResolvedValue([
        {
          sessionId: 'thread-board',
          provider: 'codex',
          runtimeKind: 'codex',
          agentType: 'connected',
          lifecycleState: 'review_pending',
          pendingReview: true,
          projectSlug: 'alpha',
          status: 'running',
          createdAt: '2026-05-03T10:00:00.000Z',
          updatedAt: '2026-05-03T10:00:01.000Z',
          isLoaded: true,
          isPersisted: true,
          eventCount: 2,
          retryEligible: false,
          openHref: '/projects/alpha?chat=thread-board',
        },
      ]),
      sessionLifecycles: {
        transition: vi.fn().mockResolvedValue({
          provider: 'codex',
          threadId: 'thread-board',
          status: 'running',
          lifecycleState: 'blocked',
          createdAt: '2026-05-03T10:00:00.000Z',
          updatedAt: '2026-05-03T10:00:02.000Z',
          isLoaded: true,
          isPersisted: true,
          eventCount: 3,
        }),
      },
      dispatch: vi.fn(),
      ownerWritesInSomebodyElses: () => false,
      canUserEndSession: vi.fn().mockReturnValue(true),
      canUserMutateSession: vi.fn().mockReturnValue(true),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });

    const listRes = await app.request('/session-board/projects/alpha');
    expect(await readJson(listRes)).toEqual({
      success: true,
      data: [expect.objectContaining({ sessionId: 'thread-board' })],
    });
    expect(service.listProjectSessionBoard).toHaveBeenCalledWith(
      'alpha',
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );

    const transitionRes = await app.request(
      '/sessions/thread-board/lifecycle',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: 'blocked',
          reason: 'blocked_by_user',
          message: 'Needs review',
        }),
      },
    );
    expect(await readJson(transitionRes)).toEqual({
      success: true,
      data: expect.objectContaining({ lifecycleState: 'blocked' }),
    });
    expect(service.sessionLifecycles.transition).toHaveBeenCalledWith({
      threadId: 'thread-board',
      authority: personalReadAuthority(ROUTE_TEST_USER_ID),
      to: 'blocked',
      reason: 'blocked_by_user',
      source: 'user_action',
      message: 'Needs review',
    });
  });

  // Moving a chat on the board changes it: a caller who may read it but not
  // change it (a narrowed device on someone else's chat) moves nothing.
  test('POST /sessions/:threadId/lifecycle needs the right to change the Session', async () => {
    const transition = vi.fn();
    const canUserMutateSession = vi.fn().mockReturnValue(false);
    const app = createOrchestrationRoutes(
      { sessionLifecycles: { transition }, canUserMutateSession } as any,
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => ROUTE_TEST_USER_ID,
      },
    );
    const refused = await app.request('/sessions/thread-board/lifecycle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: 'blocked', reason: 'blocked_by_user' }),
    });
    expect(refused.status).toBe(404);
    expect(await readJson(refused)).toEqual({
      success: false,
      error: 'Session not found',
    });
    expect(canUserMutateSession).toHaveBeenCalledWith(
      'thread-board',
      ROUTE_TEST_USER_ID,
      undefined,
      false,
    );
    expect(transition).not.toHaveBeenCalled();
  });

  // A context boundary changes the conversation's current Session: a caller
  // who may read the chat but not change it reserves and cancels nothing.
  test('a context boundary is reserved and cancelled only by who may change the chat', async () => {
    const reserve = vi.fn();
    const cancel = vi.fn();
    const canUserMutateSession = vi.fn().mockReturnValue(false);
    const app = createOrchestrationRoutes(
      {
        ownerWritesInSomebodyElses: () => false,
        canUserEndSession: canUserMutateSession,
        canUserMutateSession,
        currentConversationSessionId: () => 'session-current',
      } as any,
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
        getUserId: () => ROUTE_TEST_USER_ID,
        reserveConversationContextBoundary: reserve,
        cancelConversationContextBoundary: cancel,
      },
    );
    const reserved = await app.request(
      '/conversations/conversation-a/context-boundary',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          policy: 'continue-from-history',
          idempotencyKey: 'key-a',
          expectedCurrentSessionId: 'session-current',
        }),
      },
    );
    expect(reserved.status).toBe(404);
    const cancelled = await app.request(
      '/conversations/conversation-a/context-boundary/key-a',
      { method: 'DELETE' },
    );
    expect(cancelled.status).toBe(409);
    expect(canUserMutateSession).toHaveBeenCalledWith(
      'session-current',
      ROUTE_TEST_USER_ID,
      undefined,
      false,
    );
    expect(reserve).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  test('GET /runs exposes a read-only agent run ledger surface', async () => {
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      listSessionReadModel: vi.fn(),
      listLoadedSessionReadModel: vi.fn(),
      listAgentRuns: vi.fn().mockResolvedValue([
        {
          runId: 'thread-run',
          sessionId: 'thread-run',
          providerId: 'codex',
          source: 'orchestration',
          engineExecution: 'external',
          status: 'failed',
          startedAt: '2026-03-28T00:00:00.000Z',
          updatedAt: '2026-03-28T00:00:02.000Z',
          completedAt: '2026-03-28T00:00:02.000Z',
          failureKind: 'timeout',
          failureMessage: 'timeout',
          retryEligible: true,
          attempt: 1,
          eventCount: 2,
        },
      ]),
      readAgentRun: vi.fn().mockResolvedValue({
        runId: 'thread-run',
        sessionId: 'thread-run',
        providerId: 'codex',
        source: 'orchestration',
        engineExecution: 'external',
        status: 'failed',
        startedAt: '2026-03-28T00:00:00.000Z',
        updatedAt: '2026-03-28T00:00:02.000Z',
        completedAt: '2026-03-28T00:00:02.000Z',
        failureKind: 'timeout',
        failureMessage: 'timeout',
        retryEligible: true,
        attempt: 1,
        eventCount: 2,
      }),
      readSession: vi.fn(),
      dispatch: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });

    const listRes = await app.request('/runs');
    expect(await readJson(listRes)).toEqual({
      success: true,
      data: [
        expect.objectContaining({
          runId: 'thread-run',
          status: 'failed',
          retryEligible: true,
        }),
      ],
    });

    const detailRes = await app.request('/runs/thread-run');
    expect(await readJson(detailRes)).toEqual({
      success: true,
      data: expect.objectContaining({
        runId: 'thread-run',
        failureKind: 'timeout',
      }),
    });
    expect(service.listAgentRuns).toHaveBeenCalledWith(
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );
    expect(service.readAgentRun).toHaveBeenCalledWith(
      'thread-run',
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );
    expect(service.dispatch).not.toHaveBeenCalled();
  });

  test('GET /sessions/:threadId and /sessions/:threadId/events return detail and event history', async () => {
    const detail = {
      session: {
        provider: 'claude',
        threadId: 'thread-9',
        status: 'ready',
        isLoaded: false,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-03-28T00:00:00.000Z',
        updatedAt: '2026-03-28T00:00:01.000Z',
      },
      events: [
        {
          provider: 'claude',
          threadId: 'thread-9',
          createdAt: '2026-03-28T00:00:02.000Z',
          eventId: 'evt-9',
          method: 'session.configured',
          sessionId: 'thread-9',
        },
      ],
      recovery: {
        failureKind: 'rate-limit',
        scope: 'server',
        decision: 'wait-until-reset',
        outcome: 'armed',
        dueAt: '2026-03-28T00:01:00.000Z',
        attempts: 0,
        maxAttempts: 1,
        updatedAt: '2026-03-28T00:00:02.000Z',
      },
    };
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      listSessionReadModel: vi.fn(),
      listLoadedSessionReadModel: vi.fn(),
      readSession: vi.fn().mockResolvedValue(detail),
      dispatch: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });

    const detailRes = await app.request('/sessions/thread-9');
    expect(await readJson(detailRes)).toEqual({
      success: true,
      data: detail,
    });

    const eventsRes = await app.request('/sessions/thread-9/events');
    expect(await readJson(eventsRes)).toEqual({
      success: true,
      data: detail.events,
    });
    expect(service.readSession).toHaveBeenNthCalledWith(
      1,
      'thread-9',
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );
    expect(service.readSession).toHaveBeenNthCalledWith(
      2,
      'thread-9',
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );
  });

  test('GET /sessions/:threadId/event-page validates and forwards bounded pagination', async () => {
    const page = {
      session: { threadId: 'thread-9', eventCount: 9 },
      events: [{ sequence: 6, event: { method: 'turn.started' } }],
      hasMore: true,
      nextSequence: 6,
    };
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      readSessionEventPage: vi.fn().mockResolvedValue(page),
      dispatch: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
    });

    const response = await app.request(
      '/sessions/thread-9/event-page?afterSequence=5&limit=25',
    );
    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ success: true, data: page });
    expect(service.readSessionEventPage).toHaveBeenCalledWith('thread-9', {
      afterSequence: 5,
      limit: 25,
      authority: personalReadAuthority('bound-user'),
    });

    const invalid = await app.request(
      '/sessions/thread-9/event-page?afterSequence=-1&limit=500',
    );
    expect(invalid.status).toBe(400);
    expect(service.readSessionEventPage).toHaveBeenCalledTimes(1);
  });

  test('GET /sessions/:threadId/event-window forwards the versioned turn cursor under request authority', async () => {
    const window = {
      protocolVersion: 1,
      session: { threadId: 'thread-window' },
      events: [],
      hasMore: true,
      nextCursor: 'opaque-older',
      watermark: 9,
    };
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      readSessionEventWindow: vi.fn().mockResolvedValue(window),
      dispatch: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'bound-user',
    });

    const response = await app.request(
      '/sessions/thread-window/event-window?cursor=opaque-current&turnLimit=20',
    );
    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ success: true, data: window });
    expect(service.readSessionEventWindow).toHaveBeenCalledWith(
      'thread-window',
      {
        cursor: 'opaque-current',
        turnLimit: 20,
        authority: personalReadAuthority('bound-user'),
      },
    );

    const invalid = await app.request(
      '/sessions/thread-window/event-window?turnLimit=0',
    );
    expect(invalid.status).toBe(400);
    expect(service.readSessionEventWindow).toHaveBeenCalledTimes(1);
  });

  test('GET /sessions/:threadId/event-window keeps the hosted tenant authority at the read boundary', async () => {
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [{ id: 'tenant-alpha', authority: 'alpha.station.test' }],
    });
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn(),
      readSessionEventWindow: vi.fn().mockResolvedValue({
        protocolVersion: 1,
        session: { threadId: 'thread-window' },
        events: [],
        hasMore: false,
        watermark: 0,
      }),
      dispatch: vi.fn(),
    };
    const routes = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => 'shared-hosted-user',
      hostedTenantRegistry: registry,
    });
    const app = new Hono();
    app.use('*', createHostedTenantMiddleware(registry));
    app.route('', routes);

    const response = await app.fetch(
      new Request('http://station.test/sessions/thread-window/event-window', {
        headers: {
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
          [INTERNAL_TENANT_HEADER]: 'tenant-alpha',
        },
      }),
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as any,
    );

    expect(response.status).toBe(200);
    expect(service.readSessionEventWindow).toHaveBeenCalledWith(
      'thread-window',
      expect.objectContaining({
        authority: expect.objectContaining({
          mode: 'hosted',
          userId: 'shared-hosted-user',
          tenantExecutionContext: {
            tenantId: 'tenant-alpha',
            source: 'request',
          },
        }),
      }),
    );
  });

  test('GET /sessions/:threadId/flow-run resolves the session Flow run binding', async () => {
    const flowRun = {
      runId: 'session-thread-9',
      definitionId: 'delivery',
      cwd: '/workspace/project',
      run: {
        runId: 'session-thread-9',
        state: { status: 'active', current_step: 'build' },
        openGates: [{ id: 'build-gate', step: 'build' }],
      },
    };
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      readSessionFlowRun: vi
        .fn()
        .mockResolvedValueOnce(flowRun)
        .mockResolvedValueOnce(null),
      dispatch: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });

    const boundRes = await app.request('/sessions/thread-9/flow-run');
    expect(boundRes.status).toBe(200);
    expect(await readJson(boundRes)).toEqual({ success: true, data: flowRun });
    expect(service.readSessionFlowRun).toHaveBeenCalledWith(
      'thread-9',
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );

    const unboundRes = await app.request('/sessions/thread-9/flow-run');
    expect(unboundRes.status).toBe(404);
    expect(await readJson(unboundRes)).toEqual({
      success: false,
      error: 'No Flow run bound to session',
    });
  });

  test('GET /sessions/:threadId/checkpoints lists recorded turn checkpoints behind session read authority', async () => {
    const checkpoints = [
      {
        threadId: 'thread-cp',
        turnId: 'turn-1',
        baseline: {
          status: 'not_applicable',
          reason: 'no_project_working_directory',
        },
        settle: {
          status: 'captured',
          checkpointId: 'cp-1',
          commitSha: 'sha-1',
          treeSha: 'tree-1',
          repoRoot: '/workspace/project',
          capturedAt: '2026-08-15T00:00:00.000Z',
        },
        updatedAt: '2026-08-15T00:00:01.000Z',
      },
    ];
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      canUserReadSession: vi.fn().mockReturnValue(true),
      ownerWritesInSomebodyElses: () => false,
      canUserEndSession: vi.fn().mockReturnValue(true),
      canUserMutateSession: vi.fn().mockReturnValue(true),
      dispatch: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
      isRequestPrincipalCurrent: () => true,
      previewThreadCheckpointRestore: vi.fn().mockResolvedValue({
        previewId: '11111111-1111-4111-8111-111111111111',
        currentTreeSha: 'a'.repeat(40),
      }),
      listThreadCheckpoints: async (threadId: string) =>
        threadId === 'thread-cp' ? checkpoints : [],
    });

    const okRes = await app.request('/sessions/thread-cp/checkpoints');
    expect(okRes.status).toBe(200);
    expect(await readJson(okRes)).toEqual({
      success: true,
      data: checkpoints,
    });
    expect(service.canUserReadSession).toHaveBeenCalledWith(
      'thread-cp',
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );

    // A thread the requesting user cannot read is a 404, not a list — the
    // route must not become a cross-user thread-id oracle.
    service.canUserReadSession.mockReturnValue(false);
    const deniedRes = await app.request('/sessions/thread-cp/checkpoints');
    expect(deniedRes.status).toBe(404);

    // Unwired checkpoint layer: honest 503, never "no checkpoints".
    const unwired = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });
    const unavailableRes = await unwired.request('/sessions/x/checkpoints');
    expect(unavailableRes.status).toBe(503);
    expect(await readJson(unavailableRes)).toEqual({
      success: false,
      error: 'Workspace checkpoints are unavailable',
    });
  });

  test('POST checkpoint restore requires session authority and explicit confirmation', async () => {
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      canUserReadSession: vi.fn().mockReturnValue(true),
      ownerWritesInSomebodyElses: () => false,
      canUserEndSession: vi.fn().mockReturnValue(true),
      canUserMutateSession: vi.fn().mockReturnValue(true),
      dispatch: vi.fn(),
    };
    const restore = vi
      .fn()
      .mockResolvedValue({ id: 'restore-1', restored: true });
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
      isRequestPrincipalCurrent: () => true,
      previewThreadCheckpointRestore: vi.fn().mockResolvedValue({
        previewId: '11111111-1111-4111-8111-111111111111',
        currentTreeSha: 'a'.repeat(40),
      }),
      restoreThreadCheckpoint: restore,
      listCheckpointRestoreEvents: (threadId) => [
        { id: 'restore-1', threadId },
      ],
    });
    const unconfirmed = await app.request(
      '/sessions/thread-cp/checkpoints/turn-1/restore',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirmed: false }),
      },
    );
    expect(unconfirmed.status).toBe(400);
    expect(await readJson(unconfirmed)).toEqual({
      success: false,
      error: 'A current restore preview and explicit confirmation are required',
    });
    expect(restore).not.toHaveBeenCalled();

    const missingPreview = await app.request(
      '/sessions/thread-cp/checkpoints/turn-1/restore',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      },
    );
    expect(missingPreview.status).toBe(400);
    expect(await readJson(missingPreview)).toEqual({
      success: false,
      error: 'A current restore preview and explicit confirmation are required',
    });

    const confirm = () =>
      app.request('/sessions/thread-cp/checkpoints/turn-1/restore', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          confirmed: true,
          previewId: '11111111-1111-4111-8111-111111111111',
          expectedCurrentTreeSha: 'a'.repeat(40),
        }),
      });
    const ok = await confirm();
    expect(ok.status).toBe(200);
    expect(restore).toHaveBeenCalledWith({
      threadId: 'thread-cp',
      turnId: 'turn-1',
      ownerKey: JSON.stringify([ROUTE_TEST_USER_ID, null]),
      previewId: '11111111-1111-4111-8111-111111111111',
      expectedCurrentTreeSha: 'a'.repeat(40),
      confirmed: true,
      isAuthorized: expect.any(Function),
    });
    const audit = await app.request('/sessions/thread-cp/checkpoint-restores');
    expect(audit.status).toBe(200);
    expect(await readJson(audit)).toEqual({
      success: true,
      data: [{ id: 'restore-1', threadId: 'thread-cp' }],
    });
    for (const [message, reason] of [
      ['workspace_has_active_turn', 'workspace_has_active_turn'],
      ['workspace_of_active_turn_unknown', 'workspace_of_active_turn_unknown'],
      ['private filesystem details', 'restore_failed'],
    ] as const) {
      restore.mockRejectedValueOnce(new Error(message));
      const refused = await confirm();
      expect(refused.status).toBe(409);
      expect(await readJson(refused)).toEqual({
        success: false,
        error: 'Workspace checkpoint restore failed',
        reason,
      });
    }
    restore.mockClear();
    service.canUserMutateSession.mockReturnValue(false);
    const denied = await app.request(
      '/sessions/thread-other/checkpoints/turn-1/restore',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      },
    );
    expect(denied.status).toBe(404);
    expect(restore).not.toHaveBeenCalled();
  });

  test('GET /sessions/:threadId/builder-run is its own route, separate from /flow-run', async () => {
    const builderRun = {
      identityStatus: 'present',
      matchKind: 'correlation-matched',
      taskSlug: 'kontourai-station-1388',
      runRef: '.kontourai/flow/runs/kontourai-station-1388',
      flowRun: {
        run_id: 'kontourai-station-1388',
        definition_id: 'builder.build',
        definition_version: '1.3',
        status: 'active',
        current_step: 'verify',
        run_ref: '.kontourai/flow/runs/kontourai-station-1388',
        open_gate_ids: ['verify-gate'],
      },
    };
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      readSessionBuilderRun: vi
        .fn()
        .mockResolvedValueOnce(builderRun)
        .mockResolvedValueOnce(null),
      // Deliberately NOT stubbed to return anything: the Builder-run route
      // must not consult the station-delivery run at all.
      readSessionFlowRun: vi.fn(),
      dispatch: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    });

    const joinedRes = await app.request('/sessions/thread-9/builder-run');
    expect(joinedRes.status).toBe(200);
    expect(await readJson(joinedRes)).toEqual({
      success: true,
      data: builderRun,
    });
    expect(service.readSessionBuilderRun).toHaveBeenCalledWith(
      'thread-9',
      personalReadAuthority(ROUTE_TEST_USER_ID),
    );
    expect(service.readSessionFlowRun).not.toHaveBeenCalled();

    const unjoinedRes = await app.request('/sessions/thread-9/builder-run');
    expect(unjoinedRes.status).toBe(404);
    expect(await readJson(unjoinedRes)).toEqual({
      success: false,
      error: 'No Builder run joined to session',
    });
  });

  test('terminal process routes expose summaries, detail, and cleanup', async () => {
    const summary = {
      kind: 'terminal',
      sessionId: '6f1c2a40-0000-4000-8000-000000000001',
      projectSlug: 'project',
      terminalId: '6f1c2a40-0000-4000-8000-000000000001',
      cwd: '/tmp/project',
      status: 'running',
      pid: 12345,
      exitCode: null,
      hasRunningSubprocess: true,
      cols: 80,
      rows: 24,
    } as const;
    const id = summary.sessionId;
    const scopedTerminals = {
      list: vi.fn().mockResolvedValue([summary]),
      read: vi
        .fn()
        .mockImplementation(async (_request: Request, terminalId: string) =>
          terminalId === id
            ? { process: summary, history: 'npm run dev\n' }
            : null,
        ),
      close: vi
        .fn()
        .mockImplementation(
          async (_request: Request, terminalId: string) => terminalId === id,
        ),
    };
    const service = {
      listProviders: vi.fn(),
      listSessions: vi.fn().mockResolvedValue([]),
      listSessionReadModel: vi.fn().mockResolvedValue([]),
      listLoadedSessionReadModel: vi.fn().mockResolvedValue([]),
      readSession: vi.fn(),
      dispatch: vi.fn(),
    };
    const app = createOrchestrationRoutes(service as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      scopedTerminals,
    });

    const listRes = await app.request('/processes/terminals');
    expect(await readJson(listRes)).toEqual({
      success: true,
      data: [
        expect.objectContaining({ sessionId: id, hasRunningSubprocess: true }),
      ],
    });

    const detailRes = await app.request(`/processes/terminals/${id}`);
    expect(await readJson(detailRes)).toEqual({
      success: true,
      data: expect.objectContaining({
        process: expect.objectContaining({ sessionId: id }),
        history: 'npm run dev\n',
      }),
    });
    expect((await app.request('/processes/terminals/project:t1')).status).toBe(
      404,
    );

    const closeRes = await app.request(`/processes/terminals/${id}`, {
      method: 'DELETE',
    });
    expect(await readJson(closeRes)).toEqual({
      success: true,
      data: { sessionId: id },
    });
    expect(scopedTerminals.close).toHaveBeenCalledWith(expect.any(Request), id);
    const unknownClose = await app.request('/processes/terminals/project:t1', {
      method: 'DELETE',
    });
    expect(unknownClose.status).toBe(404);
  });

  test('terminal process routes answer 503 when no terminal sessions are composed', async () => {
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
    });
    const [list, detail, close] = await Promise.all([
      app.request('/processes/terminals'),
      app.request('/processes/terminals/project:t1'),
      app.request('/processes/terminals/project:t1', { method: 'DELETE' }),
    ]);
    expect([list.status, detail.status, close.status]).toEqual([503, 503, 503]);
  });

  test('hosted terminal routes are uniformly unavailable before any terminal read or close', async () => {
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [{ id: 'tenant-alpha', authority: 'alpha.station.test' }],
    });
    const scopedTerminals = {
      list: vi.fn(),
      read: vi.fn(),
      close: vi.fn(),
    };
    const app = createOrchestrationRoutes({ ...READABLE_CHAT } as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      scopedTerminals,
      hostedTenantRegistry: registry,
    });

    const [list, detail, close] = await Promise.all([
      app.request('/processes/terminals'),
      app.request('/processes/terminals/project:t1'),
      app.request('/processes/terminals/project:t1', { method: 'DELETE' }),
    ]);

    expect(list.status).toBe(404);
    expect(detail.status).toBe(404);
    expect(close.status).toBe(404);
    expect(scopedTerminals.list).not.toHaveBeenCalled();
    expect(scopedTerminals.read).not.toHaveBeenCalled();
    expect(scopedTerminals.close).not.toHaveBeenCalled();
  });

  test('GET /events streams the initial snapshot and subsequent canonical events', async () => {
    const eventBus = new EventBus();
    const service = {
      listProviders: vi.fn().mockResolvedValue([]),
      listSessions: vi.fn().mockResolvedValue([
        {
          provider: 'claude',
          threadId: 'thread-1',
          status: 'running',
          model: 'claude-sonnet',
          createdAt: '2026-03-28T00:00:00.000Z',
          updatedAt: '2026-03-28T00:00:01.000Z',
        },
      ]),
      listSessionReadModel: vi.fn().mockResolvedValue([
        {
          provider: 'claude',
          threadId: 'thread-1',
          status: 'running',
          model: 'claude-sonnet',
          isLoaded: true,
          isPersisted: true,
          eventCount: 1,
          createdAt: '2026-03-28T00:00:00.000Z',
          updatedAt: '2026-03-28T00:00:01.000Z',
        },
      ]),
      canUserReadSession: vi.fn().mockReturnValue(true),
      dispatch: vi.fn(),
      readableEngineStartWaits: () => [],
      readEventStreamHead: vi.fn().mockReturnValue(0),
      retainSessionDeletionReader: () => () => {},
      conversationStreamBinding: () => undefined,
      readEventGlobalSequence: vi.fn().mockReturnValue(undefined),
      readEventStreamReplay: vi.fn().mockReturnValue([]),
    };
    const app = createOrchestrationRoutes(service as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus,
      logger: { debug: vi.fn() },
    });

    const res = await app.request('/events');
    expect(res.status).toBe(200);
    expect(res.body).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 0));
    eventBus.emit('orchestration:event', {
      event: {
        provider: 'claude',
        threadId: 'thread-1',
        createdAt: '2026-03-28T00:00:02.000Z',
        method: 'request.opened',
        requestId: 'req-1',
        requestType: 'approval',
        title: 'Allow Read',
      },
    });

    const payload = await readStreamUntil(res.body!, (text) => {
      return (
        text.includes('event: orchestration:snapshot') &&
        text.includes('event: orchestration:event')
      );
    });

    expect(payload).toContain('event: orchestration:snapshot');
    expect(payload).toContain('"threadId":"thread-1"');
    expect(payload).toContain('"isLoaded":true');
    expect(payload).toContain('event: orchestration:event');
    expect(payload).toContain('"requestId":"req-1"');
  });

  test('hosted SSE carries one request authority through snapshot, live buffering, and replay without placing a tenant on the wire (#1707)', async () => {
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [
        { id: 'tenant-alpha', authority: 'alpha.station.test' },
        { id: 'tenant-bravo', authority: 'bravo.station.test' },
      ],
    });
    const eventBus = new EventBus();
    const replayedEvent = {
      provider: 'claude',
      threadId: 'thread-a',
      turnId: 'turn-alpha',
      eventId: 'alpha-replay-event',
      createdAt: '2026-08-09T08:00:00.000Z',
      method: 'turn.completed',
    } as CanonicalRuntimeEvent;
    const service = {
      listSessionReadModel: vi
        .fn()
        .mockResolvedValue([{ threadId: 'thread-a', provider: 'claude' }]),
      canUserReadSession: vi.fn(
        (threadId: string, authority: any) =>
          authority.tenantExecutionContext?.tenantId === 'tenant-alpha' &&
          threadId === 'thread-a',
      ),
      readableEngineStartWaits: () => [],
      readEventStreamHead: vi.fn().mockReturnValue(1),
      retainSessionDeletionReader: () => () => {},
      conversationStreamBinding: () => undefined,
      readEventGlobalSequence: vi.fn().mockReturnValue(1),
      readEventStreamReplay: vi.fn(
        (_cursor: number, _options: unknown, authority: any) =>
          authority.tenantExecutionContext?.tenantId === 'tenant-alpha'
            ? [{ payload: replayedEvent, globalSequence: 1 }]
            : [],
      ),
      readEventStreamReplayPlan: vi.fn(
        (_cursor: number, _options: unknown, authority: any) => ({
          count:
            authority.tenantExecutionContext?.tenantId === 'tenant-alpha'
              ? 1
              : 0,
          fitsBudget: true,
        }),
      ),
      replayTurnProvenanceSidecar: vi.fn((event: CanonicalRuntimeEvent) =>
        event.eventId === 'alpha-replay-event'
          ? { provenance: { marker: 'alpha-sidecar' } }
          : {},
      ),
    };
    const routes = createOrchestrationRoutes(service as any, {
      eventBus,
      logger: { debug: vi.fn() },
      getUserId: () => 'shared-hosted-user',
      hostedTenantRegistry: registry,
    });
    const app = new Hono();
    app.use('*', createHostedTenantMiddleware(registry));
    app.route('', routes);
    const request = (
      tenantId = 'tenant-alpha',
      headers: Record<string, string> = {},
    ) =>
      app.fetch(
        new Request('http://station.test/events', {
          headers: {
            [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            [INTERNAL_TENANT_HEADER]: tenantId,
            ...headers,
          },
        }),
        { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as any,
      );

    const snapshotResponse = await request();
    // `streamSSE` registers its listener asynchronously after `fetch`
    // returns; let that setup complete before publishing the live controls.
    await new Promise((resolve) => setTimeout(resolve, 0));
    eventBus.emit('orchestration:event', {
      event: { threadId: 'thread-b', eventId: 'bravo-event', secret: 'bravo' },
    });
    eventBus.emit('orchestration:event', {
      event: { threadId: 'thread-a', eventId: 'alpha-event', secret: 'alpha' },
    });
    const livePayload = await readStreamUntil(snapshotResponse.body!, (text) =>
      text.includes('"secret":"alpha"'),
    );
    expect(livePayload).toContain('event: orchestration:snapshot');
    expect(livePayload).toContain('"secret":"alpha"');
    expect(livePayload).not.toContain('"secret":"bravo"');
    expect(livePayload).not.toContain('tenant-alpha');
    const snapshotAuthority = service.listSessionReadModel.mock.calls[0][0];
    expect(service.canUserReadSession).toHaveBeenCalledWith(
      'thread-a',
      snapshotAuthority,
    );

    const replayResponse = await request('tenant-alpha', {
      'Last-Event-ID': '0',
    });
    const replayPayload = await readStreamUntil(replayResponse.body!, (text) =>
      text.includes('alpha-sidecar'),
    );
    expect(replayPayload).toContain('alpha-replay-event');
    expect(replayPayload).toContain('alpha-sidecar');
    expect(service.readEventStreamReplay).toHaveBeenCalledWith(
      0,
      { limit: ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 1 },
      expect.objectContaining({
        mode: 'hosted',
        tenantExecutionContext: { tenantId: 'tenant-alpha', source: 'request' },
      }),
    );

    const deniedReplayResponse = await request('tenant-bravo', {
      'Last-Event-ID': '0',
    });
    const deniedReplayPayload = await readStreamUntil(
      deniedReplayResponse.body!,
      (text) => text.includes('event: orchestration:caughtUp'),
    );
    expect(deniedReplayPayload).not.toContain('alpha-replay-event');
    expect(deniedReplayPayload).not.toContain('alpha-sidecar');
    expect(service.readEventStreamReplay).toHaveBeenCalledWith(
      0,
      { limit: ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 1 },
      expect.objectContaining({
        mode: 'hosted',
        tenantExecutionContext: { tenantId: 'tenant-bravo', source: 'request' },
      }),
    );
  });

  /**
   * archive#1778 delta review, finding 1 — THE SEAM THE COMPILER DOES NOT
   * REACH.
   *
   * The SSE snapshot is one of the six claimed emission routes, and it is the
   * only one where the payload leaves through `JSON.stringify` rather than a
   * typed return: the handler at `orchestration.ts` serialises whatever
   * `listSessionReadModel` returned, and `JSON.stringify` accepts anything.
   * The verifier deleted `answerability` at the handler and both the 66-test
   * route suite and `typecheck:server` stayed green — "the compiler is the
   * enumerator" is true of construction, not of serialisation.
   *
   * So this asserts the BYTES on the frame, from the route handler, not the
   * service's return value round-tripped inside a test process.
   */
  test('the orchestration:snapshot frame carries answerability on the wire', async () => {
    const eventBus = new EventBus();
    const decorated = {
      provider: 'claude',
      threadId: 'thread-stranded',
      status: 'running',
      controlMode: 'station-owned',
      isLoaded: true,
      isPersisted: true,
      eventCount: 1,
      lifecycleState: 'review_pending',
      createdAt: '2026-03-28T00:00:00.000Z',
      updatedAt: '2026-03-28T00:00:01.000Z',
      answerability: {
        answerable: false,
        qualification: 'provider_absent',
        observedBy: 'station-under-test#7',
        observedAt: '2026-03-28T00:04:03.000Z',
      },
    };
    const service = {
      listProviders: vi.fn().mockResolvedValue([]),
      listSessions: vi.fn().mockResolvedValue([]),
      listSessionReadModel: vi.fn().mockResolvedValue([decorated]),
      canUserReadSession: vi.fn().mockReturnValue(true),
      dispatch: vi.fn(),
      readableEngineStartWaits: () => [],
      readEventStreamHead: vi.fn().mockReturnValue(0),
      retainSessionDeletionReader: () => () => {},
      conversationStreamBinding: () => undefined,
      readEventGlobalSequence: vi.fn().mockReturnValue(undefined),
      readEventStreamReplay: vi.fn().mockReturnValue([]),
    };
    const app = createOrchestrationRoutes(service as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus,
      logger: { debug: vi.fn() },
    });

    const res = await app.request('/events');
    expect(res.status).toBe(200);

    const payload = await readStreamUntil(res.body!, (text) =>
      text.includes('event: orchestration:snapshot'),
    );

    // Parse the frame rather than substring-matching the field name: a
    // `"answerability"` appearing anywhere in the buffer would satisfy a
    // `toContain`, including in a different frame.
    const line = payload
      .split('\n')
      .find((candidate) => candidate.startsWith('data: '));
    expect(line).toBeDefined();
    const frame = JSON.parse((line as string).slice('data: '.length)) as {
      sessions: Array<{ threadId: string; answerability?: unknown }>;
    };
    const session = frame.sessions.find(
      (entry) => entry.threadId === 'thread-stranded',
    );
    expect(session).toBeDefined();
    // The whole basis, not just presence: the observer and the moment are
    // what make this a record of an observation rather than a label, and
    // they have to survive the wire for a client to read them.
    expect(session?.answerability).toEqual({
      answerable: false,
      qualification: 'provider_absent',
      observedBy: 'station-under-test#7',
      observedAt: '2026-03-28T00:04:03.000Z',
    });
  });

  test('GET /events?threadId scopes the stream to one session', async () => {
    const eventBus = new EventBus();
    const service = {
      listSessionReadModel: vi.fn().mockResolvedValue([]),
      canUserReadSession: vi.fn().mockReturnValue(true),
      dispatch: vi.fn(),
      readableEngineStartWaits: () => [],
      readEventStreamHead: vi.fn().mockReturnValue(0),
      retainSessionDeletionReader: () => () => {},
      conversationStreamBinding: () => undefined,
      readEventGlobalSequence: vi.fn().mockReturnValue(undefined),
      readEventStreamReplay: vi.fn().mockReturnValue([]),
    };
    const app = createOrchestrationRoutes(service as any, {
      getUserId: () => ROUTE_TEST_USER_ID,
      eventBus,
      logger: { debug: vi.fn() },
    });

    const res = await app.request('/events?threadId=thread-1');
    expect(res.status).toBe(200);

    await new Promise((resolve) => setTimeout(resolve, 0));
    // A different session's event must NOT reach this subscriber...
    eventBus.emit('orchestration:event', {
      event: {
        provider: 'claude',
        threadId: 'thread-2',
        createdAt: '2026-03-28T00:00:02.000Z',
        method: 'request.opened',
        requestId: 'req-other',
        requestType: 'approval',
        title: 'Other session',
      },
    });
    // ...only the subscribed session's event does.
    eventBus.emit('orchestration:event', {
      event: {
        provider: 'claude',
        threadId: 'thread-1',
        createdAt: '2026-03-28T00:00:03.000Z',
        method: 'request.opened',
        requestId: 'req-mine',
        requestType: 'approval',
        title: 'My session',
      },
    });

    const payload = await readStreamUntil(res.body!, (text) =>
      text.includes('"requestId":"req-mine"'),
    );
    expect(payload).toContain('"requestId":"req-mine"');
    expect(payload).not.toContain('"requestId":"req-other"');
  });

  describe('GET /events authorization gate (station#1164)', () => {
    // Integration coverage for archive#1164: every other test in this file mocks
    // `canUserReadSession` permanently open, so none of them prove the real
    // route actually consults it, or that a denied user's frames are
    // genuinely withheld. This suite stands up a REAL `OrchestrationService`
    // (real EventStore, real EventBus, a minimal-but-real adapter) so
    // ownership is resolved from durable storage exactly like production.
    let tmp: string;
    let eventStore: EventStore;
    let eventBus: EventBus;
    let adapter: GateTestAdapter;
    let service: OrchestrationService;

    beforeEach(() => {
      tmp = mkdtempSync(join(tmpdir(), 'orchestration-routes-gate-'));
      eventStore = new EventStore(join(tmp, 'orchestration.sqlite'));
      eventBus = new EventBus();
      adapter = new GateTestAdapter();
      service = new OrchestrationService({
        adapterRegistry: createGateTestRegistry(adapter),
        eventBus,
        eventStore,
        logger: { debug: vi.fn(), warn: vi.fn() },
      });
      service.initialize();
    });

    afterEach(() => {
      eventStore.close();
      rmSync(tmp, { recursive: true, force: true });
    });

    test('returns one authorized root conversation with exact root and child events', async () => {
      const rootId = 'route-conversation-root';
      const childId = 'route-conversation-child';
      eventStore.upsertSession({
        provider: 'claude',
        threadId: rootId,
        status: 'closed',
        createdAt: '2026-08-24T02:00:00.000Z',
        updatedAt: '2026-08-24T02:00:01.000Z',
      });
      eventStore.reserveNextConversationSession({
        conversationId: rootId,
        predecessorSessionId: rootId,
        proposedSessionId: childId,
        createdAt: '2026-08-24T02:00:02.000Z',
      });
      eventStore.upsertSession({
        provider: 'claude',
        threadId: childId,
        status: 'closed',
        createdAt: '2026-08-24T02:00:02.000Z',
        updatedAt: '2026-08-24T02:00:03.000Z',
      });
      for (const [threadId, turnId, prompt] of [
        [rootId, 'route-turn-root', 'first route question'],
        [childId, 'route-turn-child', 'second route question'],
      ] as const) {
        eventStore.appendEvent({
          eventId: `${turnId}-configured`,
          provider: 'claude',
          threadId,
          createdAt: '2026-08-24T02:00:03.000Z',
          method: 'session.configured',
          sessionId: threadId,
          metadata: { userId: 'owner-user' },
        });
        eventStore.appendEvent({
          eventId: `${turnId}-started`,
          provider: 'claude',
          threadId,
          turnId,
          createdAt: '2026-08-24T02:00:04.000Z',
          method: 'turn.started',
          prompt,
        });
      }
      const app = createOrchestrationRoutes(service, {
        eventBus,
        logger: { debug: vi.fn() },
        getUserId: () => 'owner-user',
      });

      const response = await app.request(
        `/conversations/${rootId}/event-window?turnLimit=10`,
      );
      const body = await readJson(response);

      expect(response.status).toBe(200);
      expect(body).toEqual({
        success: true,
        data: expect.objectContaining({
          conversationId: rootId,
          currentSessionId: childId,
          events: [
            expect.objectContaining({
              event: expect.objectContaining({ threadId: rootId }),
            }),
            expect.objectContaining({
              event: expect.objectContaining({ threadId: childId }),
            }),
            expect.objectContaining({
              event: expect.objectContaining({ threadId: childId }),
            }),
          ],
        }),
      });
    });

    test('pages a ten-session conversation past the route cursor cap without Invalid event window', async () => {
      // The conversation cursor embedded every lineage session id, so past
      // ~7 sessions the second page 400'd (`Invalid event window`): the
      // route schema caps `cursor` at 512 chars while the server minted
      // ~627. Ten UUID sessions traverse five pages; every one must 200 and
      // recover every turn.
      const sessionIds = Array.from(
        { length: 10 },
        (_, index) =>
          `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      );
      const [rootId] = sessionIds;
      eventStore.upsertSession({
        provider: 'claude',
        threadId: rootId,
        status: 'closed',
        createdAt: '2026-08-24T02:00:00.000Z',
        updatedAt: '2026-08-24T02:00:01.000Z',
      });
      for (const [index, threadId] of sessionIds.entries()) {
        if (index > 0) {
          eventStore.reserveNextConversationSession({
            conversationId: rootId,
            predecessorSessionId: sessionIds[index - 1],
            proposedSessionId: threadId,
            createdAt: `2026-08-24T02:${String(index).padStart(2, '0')}:00.000Z`,
          });
          eventStore.upsertSession({
            provider: 'claude',
            threadId,
            status: 'closed',
            createdAt: `2026-08-24T02:${String(index).padStart(2, '0')}:00.000Z`,
            updatedAt: `2026-08-24T02:${String(index).padStart(2, '0')}:01.000Z`,
          });
        }
        const turnId = `long-lineage-route-turn-${index}`;
        eventStore.appendEvent({
          eventId: `${turnId}-configured`,
          provider: 'claude',
          threadId,
          createdAt: `2026-08-24T02:${String(index).padStart(2, '0')}:02.000Z`,
          method: 'session.configured',
          sessionId: threadId,
          metadata: { userId: 'owner-user' },
        });
        eventStore.appendEvent({
          eventId: `${turnId}-started`,
          provider: 'claude',
          threadId,
          turnId,
          createdAt: `2026-08-24T02:${String(index).padStart(2, '0')}:03.000Z`,
          method: 'turn.started',
          prompt: `route question ${index}`,
        });
        eventStore.appendEvent({
          eventId: `${turnId}-completed`,
          provider: 'claude',
          threadId,
          turnId,
          createdAt: `2026-08-24T02:${String(index).padStart(2, '0')}:04.000Z`,
          method: 'turn.completed',
          outputText: `route answer ${index}`,
        });
      }
      const app = createOrchestrationRoutes(service, {
        eventBus,
        logger: { debug: vi.fn() },
        getUserId: () => 'owner-user',
      });

      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const query = cursor
          ? `?turnLimit=2&cursor=${encodeURIComponent(cursor)}`
          : '?turnLimit=2';
        const response = await app.request(
          `/conversations/${rootId}/event-window${query}`,
        );
        expect(response.status).toBe(200);
        const body = await readJson(response);
        const data = (
          body as {
            data: {
              events: Array<{ event: { eventId: string; method: string } }>;
              nextCursor?: string;
              hasMore: boolean;
            };
          }
        ).data;
        for (const item of data.events) seen.add(item.event.eventId);
        cursor = data.nextCursor;
        if (cursor) expect(cursor.length).toBeLessThanOrEqual(512);
        if (!data.hasMore) break;
        expect(cursor).toBeDefined();
      }
      expect(cursor).toBeUndefined();
      // Every turn.started/turn.completed round-trips. (The oldest session's
      // turn-less session.configured sits before the oldest selected turn
      // start, outside the turn-bounded range — the same boundary the
      // neighboring root-conversation test pins at 3 of 4 events.)
      const turnEvents = [...seen].filter((id) =>
        /-(started|completed)$/.test(id),
      );
      expect(turnEvents).toHaveLength(20);
    });

    test.each([
      ['reserved', undefined],
      ['failed', 'failed'],
      ['indeterminate', 'indeterminate'],
    ] as const)(
      'reload keeps an authorized %s boundary child as current while serving its predecessor transcript',
      async (_label, transition) => {
        const rootId = `route-boundary-${_label}`;
        const childId = `${rootId}:child`;
        eventStore.upsertSession({
          provider: 'claude',
          threadId: rootId,
          status: 'closed',
          createdAt: '2026-08-25T00:00:00.000Z',
          updatedAt: '2026-08-25T00:00:00.000Z',
        });
        eventStore.appendEvent({
          eventId: `${rootId}:configured`,
          provider: 'claude',
          threadId: rootId,
          sessionId: rootId,
          createdAt: '2026-08-25T00:00:01.000Z',
          method: 'session.configured',
          metadata: { userId: 'owner-user' },
        });
        eventStore.appendEvent({
          eventId: `${rootId}:turn`,
          provider: 'claude',
          threadId: rootId,
          turnId: `${rootId}:turn`,
          createdAt: '2026-08-25T00:00:02.000Z',
          method: 'turn.started',
          prompt: 'predecessor transcript',
        });
        eventStore.reserveConversationContextBoundary({
          boundaryId: `route-boundary-${_label}`,
          conversationId: rootId,
          predecessorSessionId: rootId,
          successorSessionId: childId,
          idempotencyKey: `route-key-${_label}`,
          policy: 'empty-next-cold-start',
          status: 'reserved',
          actorId: 'owner-user',
          createdAt: '2026-08-25T00:00:03.000Z',
        });
        if (transition) {
          eventStore.claimConversationContextBoundaryColdStart(
            `route-boundary-${_label}`,
            `route-start-${_label}`,
            '2026-08-25T00:00:04.000Z',
          );
          if (transition === 'failed') {
            eventStore.releaseConversationContextBoundaryFailedClaim(
              `route-boundary-${_label}`,
              '2026-08-25T00:00:05.000Z',
            );
          } else {
            eventStore.markConversationContextBoundaryIndeterminate(
              `route-boundary-${_label}`,
              '2026-08-25T00:00:05.000Z',
            );
          }
        }
        const app = createOrchestrationRoutes(service, {
          eventBus,
          logger: { debug: vi.fn() },
          getUserId: () => 'owner-user',
        });

        const response = await app.request(
          `/conversations/${rootId}/event-window?turnLimit=10`,
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toEqual({
          success: true,
          data: expect.objectContaining({
            conversationId: rootId,
            currentSessionId: childId,
            session: expect.objectContaining({ threadId: rootId }),
            events: [
              expect.objectContaining({
                event: expect.objectContaining({
                  eventId: `${rootId}:turn`,
                  threadId: rootId,
                }),
              }),
            ],
          }),
        });
      },
    );

    test('opens a chat whose next Session has not started, for its owner only', async () => {
      const rootId = 'route-plain-reserved-child';
      eventStore.upsertSession({
        provider: 'claude',
        threadId: rootId,
        status: 'closed',
        createdAt: '2026-08-25T00:00:00.000Z',
        updatedAt: '2026-08-25T00:00:00.000Z',
      });
      eventStore.appendEvent({
        eventId: `${rootId}:configured`,
        provider: 'claude',
        threadId: rootId,
        sessionId: rootId,
        createdAt: '2026-08-25T00:00:01.000Z',
        method: 'session.configured',
        metadata: { userId: 'owner-user' },
      });
      eventStore.reserveNextConversationSession({
        conversationId: rootId,
        predecessorSessionId: rootId,
        proposedSessionId: `${rootId}:missing`,
        createdAt: '2026-08-25T00:00:02.000Z',
      });
      const statusFor = async (userId: string) =>
        (
          await createOrchestrationRoutes(service, {
            eventBus,
            logger: { debug: vi.fn() },
            getUserId: () => userId,
          }).request(`/conversations/${rootId}/event-window?turnLimit=10`)
        ).status;

      expect(await statusFor('owner-user')).toBe(200);
      expect(await statusFor('other-user')).toBe(404);
    });

    test.each(['boundary', 'handoff'] as const)(
      'returns 404 for a materialized foreign-owner %s child without disclosing its identity',
      async (kind) => {
        const rootId = `route-denied-${kind}`;
        const childId = `${rootId}:child`;
        eventStore.upsertSession({
          provider: 'claude',
          threadId: rootId,
          status: 'closed',
          createdAt: '2026-08-25T00:00:00.000Z',
          updatedAt: '2026-08-25T00:00:00.000Z',
        });
        eventStore.appendEvent({
          eventId: `${rootId}:configured`,
          provider: 'claude',
          threadId: rootId,
          sessionId: rootId,
          createdAt: '2026-08-25T00:00:01.000Z',
          method: 'session.configured',
          metadata: { userId: 'owner-user' },
        });
        if (kind === 'boundary') {
          eventStore.reserveConversationContextBoundary({
            boundaryId: `${kind}-denied`,
            conversationId: rootId,
            predecessorSessionId: rootId,
            successorSessionId: childId,
            idempotencyKey: `${kind}-denied`,
            policy: 'empty-next-cold-start',
            status: 'reserved',
            actorId: 'owner-user',
            createdAt: '2026-08-25T00:00:02.000Z',
          });
        } else {
          eventStore.reserveConversationHandoff({
            conversationId: rootId,
            predecessorSessionId: rootId,
            sessionId: childId,
            idempotencyKey: `${kind}-denied`,
            targetAgentId: 'codex',
            targetEnvironmentId: 'environment-a',
            messageDigest: 'message-a',
            createdAt: '2026-08-25T00:00:02.000Z',
          });
        }
        eventStore.upsertSession({
          provider: 'claude',
          threadId: childId,
          status: 'closed',
          createdAt: '2026-08-25T00:00:03.000Z',
          updatedAt: '2026-08-25T00:00:03.000Z',
        });
        eventStore.appendEvent({
          eventId: `${childId}:configured`,
          provider: 'claude',
          threadId: childId,
          sessionId: childId,
          createdAt: '2026-08-25T00:00:04.000Z',
          method: 'session.configured',
          metadata: { userId: 'foreign-user' },
        });
        const app = createOrchestrationRoutes(service, {
          eventBus,
          logger: { debug: vi.fn() },
          getUserId: () => 'owner-user',
        });

        const response = await app.request(
          `/conversations/${rootId}/event-window?turnLimit=10`,
        );
        expect(response.status).toBe(404);
        expect(JSON.stringify(await readJson(response))).not.toContain(childId);
      },
    );

    test('the owning user receives their session events and a different user does not (station#1164)', async () => {
      const ownerApp = createOrchestrationRoutes(service, {
        eventBus,
        logger: { debug: vi.fn() },
        getUserId: () => 'owner-user',
      });
      const otherApp = createOrchestrationRoutes(service, {
        eventBus,
        logger: { debug: vi.fn() },
        getUserId: () => 'other-user',
      });

      const ownerRes = await ownerApp.request('/events');
      const otherRes = await otherApp.request('/events');
      expect(ownerRes.status).toBe(200);
      expect(otherRes.status).toBe(200);
      // Let both SSE subscriptions register before any event is pushed
      // (mirrors this file's other GET /events tests).
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Establishes ownership: the FIRST event for thread-owner is itself
      // subject to the gate, exactly like production — `canUserReadSession`
      // must resolve the owner from the just-persisted event before this
      // same event is forwarded.
      adapter.events.push({
        eventId: 'evt-owner-session-started',
        provider: 'claude',
        threadId: 'thread-owner',
        createdAt: '2026-07-28T00:00:00.000Z',
        method: 'session.started',
        sessionId: 'thread-owner',
        initialState: 'created',
        metadata: { userId: 'owner-user' },
      } as CanonicalRuntimeEvent);
      // A distinguishing follow-up event on the SAME (now-owned) thread —
      // this is the secret the owner must see and the other user must not.
      adapter.events.push({
        eventId: 'evt-owner-secret',
        provider: 'claude',
        threadId: 'thread-owner',
        createdAt: '2026-07-28T00:00:01.000Z',
        method: 'request.opened',
        requestId: 'req-owner-secret',
        requestType: 'approval',
        title: 'Owner-only request',
      } as CanonicalRuntimeEvent);

      const ownerPayload = await readStreamUntil(ownerRes.body!, (text) =>
        text.includes('"requestId":"req-owner-secret"'),
      );
      expect(ownerPayload).toContain('"requestId":"req-owner-secret"');

      // A second, unrelated thread the OTHER user genuinely owns — used
      // only to give `otherRes`'s stream a deterministic marker to wait
      // for, so the absence check below isn't a timing guess. Because both
      // threads' events are pushed through the same adapter queue in this
      // exact order, and a single SSE connection's frames are written in
      // the order `forward()` is invoked, if `req-owner-secret` had ever
      // been (incorrectly) forwarded to `otherRes` it would already be in
      // the accumulated text by the time `req-other-own` arrives.
      adapter.events.push({
        eventId: 'evt-other-session-started',
        provider: 'claude',
        threadId: 'thread-other',
        createdAt: '2026-07-28T00:00:02.000Z',
        method: 'session.started',
        sessionId: 'thread-other',
        initialState: 'created',
        metadata: { userId: 'other-user' },
      } as CanonicalRuntimeEvent);
      adapter.events.push({
        eventId: 'evt-other-own',
        provider: 'claude',
        threadId: 'thread-other',
        createdAt: '2026-07-28T00:00:03.000Z',
        method: 'request.opened',
        requestId: 'req-other-own',
        requestType: 'approval',
        title: "Other user's own request",
      } as CanonicalRuntimeEvent);

      const otherPayload = await readStreamUntil(otherRes.body!, (text) =>
        text.includes('"requestId":"req-other-own"'),
      );
      expect(otherPayload).toContain('"requestId":"req-other-own"');
      // The gate: the other user's connection never received the owner's
      // event, even though it was pushed through the identical real
      // pipeline (real EventStore-backed ownership resolution, real
      // EventBus fan-out) as an event the other user WAS allowed to see.
      expect(otherPayload).not.toContain('"requestId":"req-owner-secret"');
      expect(otherPayload).not.toContain('thread-owner');
    });

    // archive#1197: the two live-path tests above prove `canUserReadSession`
    // gates the *live* forwarding branch. Neither exercises a reconnect —
    // `Last-Event-ID` is never sent, so `resolveStreamResumePlan` always
    // takes `no_cursor` -> `snapshot`, and the *replay* branches
    // (`orchestration.ts:902-908` thread-scoped, `:929-933` global) never
    // run. These tests reuse the identical real-service harness but send a
    // real `Last-Event-ID` header to force the replay decision, proving the
    // reconnect-resume path applies the same ownership gate.
    describe('GET /events reconnect-replay ownership gate (station#1197)', () => {
      test('AC1: a thread-scoped replay of a thread the caller does not own yields no events, and the connection is proven alive first', async () => {
        // Establish thread-owner's history BEFORE anyone reconnects, so a
        // `Last-Event-ID: 0` reconnect lands squarely on the replay branch
        // (`orchestration.ts:902-908`) rather than the live-forwarding path.
        adapter.events.push({
          eventId: 'evt-owner-session-started',
          provider: 'claude',
          threadId: 'thread-owner',
          createdAt: '2026-07-28T00:00:00.000Z',
          method: 'session.started',
          sessionId: 'thread-owner',
          initialState: 'created',
          metadata: { userId: 'owner-user' },
        } as CanonicalRuntimeEvent);
        adapter.events.push({
          eventId: 'evt-owner-secret',
          provider: 'claude',
          threadId: 'thread-owner',
          createdAt: '2026-07-28T00:00:01.000Z',
          method: 'request.opened',
          requestId: 'req-owner-secret',
          requestType: 'approval',
          title: 'Owner-only request',
        } as CanonicalRuntimeEvent);
        await new Promise((resolve) => setTimeout(resolve, 0));

        // Liveness control, part 1: the attacker's OWN global connection
        // (same service, same real gate implementation) legitimately
        // receives an event it owns. This rules out "the harness/adapter
        // pipeline is silently dead" as an explanation for a later absence.
        const attackerGlobalApp = createOrchestrationRoutes(service, {
          eventBus,
          logger: { debug: vi.fn() },
          getUserId: () => 'other-user',
        });
        const attackerGlobalRes = await attackerGlobalApp.request('/events');
        expect(attackerGlobalRes.status).toBe(200);
        await new Promise((resolve) => setTimeout(resolve, 0));
        adapter.events.push({
          eventId: 'evt-attacker-session-started',
          provider: 'claude',
          threadId: 'thread-attacker',
          createdAt: '2026-07-28T00:00:02.000Z',
          method: 'session.started',
          sessionId: 'thread-attacker',
          initialState: 'created',
          metadata: { userId: 'other-user' },
        } as CanonicalRuntimeEvent);
        adapter.events.push({
          eventId: 'evt-attacker-own',
          provider: 'claude',
          threadId: 'thread-attacker',
          createdAt: '2026-07-28T00:00:03.000Z',
          method: 'request.opened',
          requestId: 'req-attacker-own',
          requestType: 'approval',
          title: "Attacker's own legitimate request",
        } as CanonicalRuntimeEvent);
        const attackerGlobalPayload = await readStreamUntil(
          attackerGlobalRes.body!,
          (text) => text.includes('"requestId":"req-attacker-own"'),
        );
        expect(attackerGlobalPayload).toContain(
          '"requestId":"req-attacker-own"',
        );

        // The actual attack: a thread-scoped reconnect-replay targeting the
        // thread the attacker does NOT own, via `?threadId=` + a real
        // `Last-Event-ID` header (this is what forces `threadReplayCandidates`
        // to be computed and the `plan.decision === 'replay'` branch to run).
        const attackerThreadApp = createOrchestrationRoutes(service, {
          eventBus,
          logger: { debug: vi.fn() },
          getUserId: () => 'other-user',
        });
        const attackerThreadRes = await attackerThreadApp.request(
          '/events?threadId=thread-owner',
          { headers: { 'Last-Event-ID': '0' } },
        );
        expect(attackerThreadRes.status).toBe(200);

        // Liveness control, part 2: THIS specific connection is proven alive
        // by waiting for the deterministic `orchestration:caughtUp` marker,
        // which is only written after the replay loop (the exact vulnerable
        // code) finishes iterating. A hung/errored connection never emits
        // it, so `readStreamUntil` would never resolve the matcher and the
        // test would fail (not silently pass) instead of racing a timer.
        const attackerThreadPayload = await readStreamUntil(
          attackerThreadRes.body!,
          (text) => text.includes('event: orchestration:caughtUp'),
        );
        expect(attackerThreadPayload).toContain(
          'event: orchestration:caughtUp',
        );
        // The specific leaked payload — never a generic count/length check.
        expect(attackerThreadPayload).not.toContain(
          '"requestId":"req-owner-secret"',
        );
        expect(attackerThreadPayload).not.toContain('thread-owner');
      });

      test('AC2: a global replay (no threadId) yields only events on threads the caller can read', async () => {
        // Owner's private history, persisted before anyone reconnects.
        adapter.events.push({
          eventId: 'evt-owner-session-started',
          provider: 'claude',
          threadId: 'thread-owner',
          createdAt: '2026-07-28T00:00:00.000Z',
          method: 'session.started',
          sessionId: 'thread-owner',
          initialState: 'created',
          metadata: { userId: 'owner-user' },
        } as CanonicalRuntimeEvent);
        adapter.events.push({
          eventId: 'evt-owner-secret',
          provider: 'claude',
          threadId: 'thread-owner',
          createdAt: '2026-07-28T00:00:01.000Z',
          method: 'request.opened',
          requestId: 'req-owner-secret',
          requestType: 'approval',
          title: 'Owner-only request',
        } as CanonicalRuntimeEvent);
        // The attacker's OWN history, also persisted before reconnecting —
        // on a global (no threadId) replay this lands in the SAME batch as
        // the owner's history, so the single reconnecting connection can
        // legitimately receive its own event before we check for the leak
        // (archive#1197 AC4).
        adapter.events.push({
          eventId: 'evt-attacker-session-started',
          provider: 'claude',
          threadId: 'thread-attacker',
          createdAt: '2026-07-28T00:00:02.000Z',
          method: 'session.started',
          sessionId: 'thread-attacker',
          initialState: 'created',
          metadata: { userId: 'other-user' },
        } as CanonicalRuntimeEvent);
        adapter.events.push({
          eventId: 'evt-attacker-own',
          provider: 'claude',
          threadId: 'thread-attacker',
          createdAt: '2026-07-28T00:00:03.000Z',
          method: 'request.opened',
          requestId: 'req-attacker-own',
          requestType: 'approval',
          title: "Attacker's own legitimate request",
        } as CanonicalRuntimeEvent);
        await new Promise((resolve) => setTimeout(resolve, 0));

        // Global reconnect-replay (no `threadId` query) — exercises
        // `orchestration.ts:929-933`.
        const attackerApp = createOrchestrationRoutes(service, {
          eventBus,
          logger: { debug: vi.fn() },
          getUserId: () => 'other-user',
        });
        const attackerRes = await attackerApp.request('/events', {
          headers: { 'Last-Event-ID': '0' },
        });
        expect(attackerRes.status).toBe(200);

        // Alive + received its own legitimate event first...
        const payload = await readStreamUntil(attackerRes.body!, (text) =>
          text.includes('"requestId":"req-attacker-own"'),
        );
        expect(payload).toContain('"requestId":"req-attacker-own"');
        // ...only then assert the specific leaked payload is absent.
        expect(payload).not.toContain('"requestId":"req-owner-secret"');
        expect(payload).not.toContain('thread-owner');
      });

      test('AC3: a legitimate owner reconnecting sees their own thread-scoped and global replay history unaffected', async () => {
        adapter.events.push({
          eventId: 'evt-owner-session-started',
          provider: 'claude',
          threadId: 'thread-owner',
          createdAt: '2026-07-28T00:00:00.000Z',
          method: 'session.started',
          sessionId: 'thread-owner',
          initialState: 'created',
          metadata: { userId: 'owner-user' },
        } as CanonicalRuntimeEvent);
        adapter.events.push({
          eventId: 'evt-owner-secret',
          provider: 'claude',
          threadId: 'thread-owner',
          createdAt: '2026-07-28T00:00:01.000Z',
          method: 'request.opened',
          requestId: 'req-owner-secret',
          requestType: 'approval',
          title: 'Owner-only request',
        } as CanonicalRuntimeEvent);
        await new Promise((resolve) => setTimeout(resolve, 0));

        const ownerApp = createOrchestrationRoutes(service, {
          eventBus,
          logger: { debug: vi.fn() },
          getUserId: () => 'owner-user',
        });

        // Thread-scoped replay, as the legitimate owner (mirrors AC1's
        // attacker request shape exactly, minus the identity).
        const ownerThreadRes = await ownerApp.request(
          '/events?threadId=thread-owner',
          { headers: { 'Last-Event-ID': '0' } },
        );
        expect(ownerThreadRes.status).toBe(200);
        const ownerThreadPayload = await readStreamUntil(
          ownerThreadRes.body!,
          (text) => text.includes('"requestId":"req-owner-secret"'),
        );
        expect(ownerThreadPayload).toContain('"requestId":"req-owner-secret"');

        // Global replay, as the legitimate owner (mirrors AC2's attacker
        // request shape exactly, minus the identity).
        const ownerGlobalRes = await ownerApp.request('/events', {
          headers: { 'Last-Event-ID': '0' },
        });
        expect(ownerGlobalRes.status).toBe(200);
        const ownerGlobalPayload = await readStreamUntil(
          ownerGlobalRes.body!,
          (text) => text.includes('"requestId":"req-owner-secret"'),
        );
        expect(ownerGlobalPayload).toContain('"requestId":"req-owner-secret"');
      });
    });

    test('bounds the authenticated event-window HTTP body after near-ingress tool output', async () => {
      eventStore.upsertSession({
        provider: 'claude',
        threadId: 'thread-window-budget',
        status: 'ready',
        createdAt: '2026-08-09T04:00:00.000Z',
        updatedAt: '2026-08-09T04:00:02.000Z',
      });
      eventStore.appendEvent({
        eventId: 'window-owner',
        provider: 'claude',
        threadId: 'thread-window-budget',
        createdAt: '2026-08-09T04:00:00.000Z',
        method: 'session.started',
        sessionId: 'thread-window-budget',
        metadata: { userId: 'owner-user' },
      });
      eventStore.appendEvent({
        eventId: 'window-turn',
        provider: 'claude',
        threadId: 'thread-window-budget',
        turnId: 'turn-budget',
        createdAt: '2026-08-09T04:00:01.000Z',
        method: 'turn.started',
      } as CanonicalRuntimeEvent);
      eventStore.appendEvent({
        eventId: 'window-tool',
        provider: 'claude',
        threadId: 'thread-window-budget',
        turnId: 'turn-budget',
        createdAt: '2026-08-09T04:00:02.000Z',
        method: 'tool.completed',
        toolCallId: 'tool-budget',
        // EventStore's durable ingress backstop rejects megabyte payloads;
        // this remains far above the route's compact snapshot projection.
        output: 'x'.repeat(60_000),
      } as CanonicalRuntimeEvent);
      eventStore.appendEvent({
        eventId: 'window-delta',
        provider: 'claude',
        threadId: 'thread-window-budget',
        turnId: 'turn-budget',
        createdAt: '2026-08-09T04:00:03.000Z',
        method: 'content.text-delta',
        itemId: 'window-item',
        delta: 'y'.repeat(60_000),
      } as CanonicalRuntimeEvent);
      for (let turn = 0; turn < 10; turn += 1) {
        const turnId = `window-many-${turn}`;
        eventStore.appendEvent({
          eventId: `${turnId}-start`,
          provider: 'claude',
          threadId: 'thread-window-budget',
          turnId,
          createdAt: `2026-08-09T05:${String(turn).padStart(2, '0')}:00.000Z`,
          method: 'turn.started',
        } as CanonicalRuntimeEvent);
        for (let index = 0; index < 60; index += 1)
          eventStore.appendEvent({
            eventId: `${turnId}-${index}`,
            provider: 'claude',
            threadId: 'thread-window-budget',
            turnId,
            createdAt: `2026-08-09T05:${String(turn).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}.000Z`,
            method: 'content.text-delta',
            itemId: `${turnId}-item-${index}`,
            delta: 'z'.repeat(2_048),
          } as CanonicalRuntimeEvent);
      }
      const app = createOrchestrationRoutes(service, {
        eventBus,
        logger: { debug: vi.fn() },
        getUserId: () => 'owner-user',
      });

      // Provider cursors are opaque; this must not consume the bounded
      // recovery response's JSON budget.
      eventStore.upsertSession({
        provider: 'claude',
        threadId: 'thread-window-budget',
        status: 'ready',
        resumeCursor: 'resume-'.repeat(10_000),
        createdAt: '2026-08-09T04:00:00.000Z',
        updatedAt: '2026-08-09T04:00:02.000Z',
      });

      const response = await app.request(
        '/sessions/thread-window-budget/event-window',
      );
      const body = await response.text();

      expect(response.status).toBe(200);
      expect(Buffer.byteLength(body)).toBeLessThanOrEqual(
        SESSION_EVENT_WINDOW_MAX_RESPONSE_BYTES,
      );
      expect(body).not.toContain('x'.repeat(1_000));
      expect(body).not.toContain('y'.repeat(1_000));

      // The stream snapshot has its own route contract; restore the normal
      // provider state before proving its bounded event projection.
      eventStore.upsertSession({
        provider: 'claude',
        threadId: 'thread-window-budget',
        status: 'ready',
        createdAt: '2026-08-09T04:00:00.000Z',
        updatedAt: '2026-08-09T04:00:02.000Z',
      });

      const streamResponse = await app.request(
        '/events?threadId=thread-window-budget',
      );
      const snapshotFrame = await readStreamUntil(
        streamResponse.body!,
        (text) => text.includes('orchestration:snapshot'),
      );
      expect(streamResponse.status).toBe(200);
      expect(Buffer.byteLength(snapshotFrame)).toBeLessThan(64_000);
      expect(snapshotFrame).not.toContain('x'.repeat(1_000));
    });

    test('the authenticated event-window route keeps max-shape cursors compact while traversing 20 UUID turns and a fan-out once', async () => {
      const threadId = 'thread-window-route-cursor';
      eventStore.upsertSession({
        provider: 'claude',
        threadId,
        status: 'ready',
        createdAt: '2026-08-09T06:00:00.000Z',
        updatedAt: '2026-08-09T06:00:03.000Z',
      });
      eventStore.appendEvent({
        eventId: 'cursor-owner',
        provider: 'claude',
        threadId,
        createdAt: '2026-08-09T06:00:00.000Z',
        method: 'session.started',
        sessionId: threadId,
        metadata: { userId: 'owner-user' },
      });
      const expectedIds = new Set<string>();
      for (let index = 1; index <= 21; index += 1) {
        const turnId = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
        const eventId = `cursor-turn-${index}`;
        eventStore.appendEvent({
          eventId,
          provider: 'claude',
          threadId,
          turnId,
          createdAt: new Date(Date.UTC(2026, 7, 9, 6, 0, index)).toISOString(),
          method: 'turn.started',
          prompt: `turn ${index}`,
        } as CanonicalRuntimeEvent);
        expectedIds.add(eventId);
        if (index === 21) {
          for (let fanOut = 1; fanOut <= 160; fanOut += 1) {
            const fanOutId = `cursor-fan-out-${fanOut}`;
            eventStore.appendEvent({
              eventId: fanOutId,
              provider: 'claude',
              threadId,
              turnId,
              createdAt: new Date(
                Date.UTC(2026, 7, 9, 6, 1, fanOut),
              ).toISOString(),
              method: 'content.text-delta',
              itemId: `fan-out-${fanOut}`,
              delta: String(fanOut),
            } as CanonicalRuntimeEvent);
            expectedIds.add(fanOutId);
          }
        }
      }
      const app = createOrchestrationRoutes(service, {
        eventBus,
        logger: { debug: vi.fn() },
        getUserId: () => 'owner-user',
      });

      const pages = [
        await readJson(
          await app.request(`/sessions/${threadId}/event-window?turnLimit=20`),
        ),
      ];
      let cursor = pages[0].data.nextCursor as string | undefined;
      while (cursor) {
        expect(cursor.length).toBeLessThanOrEqual(512);
        const response = await app.request(
          `/sessions/${threadId}/event-window?turnLimit=20&cursor=${encodeURIComponent(cursor)}`,
        );
        expect(response.status).toBe(200);
        const page = await readJson(response);
        pages.push(page);
        cursor = page.data.nextCursor as string | undefined;
        expect(pages.length).toBeLessThanOrEqual(5);
      }
      const ids = pages.flatMap((page) =>
        page.data.events.map(
          (item: { event: { eventId: string } }) => item.event.eventId,
        ),
      );
      expect(new Set(ids)).toEqual(expectedIds);
      expect(ids).toHaveLength(expectedIds.size);
      expect(pages.at(-1)?.data.hasMore).toBe(false);
    });
  });

  describe('resolveStreamResumePlan', () => {
    test('a cursor exactly at the gap threshold still replays', () => {
      const head = ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 100;
      const cursor = head - ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD;
      expect(resolveStreamResumePlan(cursor, head)).toEqual({
        decision: 'replay',
        reason: 'within_threshold',
        gap: ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD,
      });
    });

    test('a cursor one past the gap threshold snapshots', () => {
      const head = ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 100;
      const cursor = head - ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD - 1;
      expect(resolveStreamResumePlan(cursor, head)).toEqual({
        decision: 'snapshot',
        reason: 'gap_exceeded',
        gap: ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 1,
      });
    });

    test('cursor equal to head replays zero events (nothing missed)', () => {
      expect(resolveStreamResumePlan(500, 500)).toEqual({
        decision: 'replay',
        reason: 'within_threshold',
        gap: 0,
      });
    });
  });

  describe('GET /events sequence-cursor resume (station#1092)', () => {
    let dir: string;
    let eventStore: EventStore;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'orchestration-resume-'));
      eventStore = new EventStore(join(dir, 'orchestration.sqlite'));
    });

    afterEach(() => {
      eventStore.close();
      rmSync(dir, { recursive: true, force: true });
    });

    function persistEvent(eventId: string, threadId: string, index: number) {
      eventStore.appendEvent({
        eventId,
        provider: 'claude',
        threadId,
        createdAt: `2026-03-28T00:00:${String(index).padStart(2, '0')}.000Z`,
        method: 'content.text-delta',
        itemId: 'item-1',
        delta: eventId,
      });
    }

    test('shared stream keeps authorization, replay cursor and both lifetimes independent', async () => {
      persistEvent('seen', 'thread-1', 1);
      persistEvent('missed', 'thread-1', 2);
      const bus = new EventBus();
      const unsubscribe = vi.fn();
      const subscribe = bus.subscribe.bind(bus);
      vi.spyOn(bus, 'subscribe').mockImplementation((listener) => {
        const stop = subscribe(listener);
        let stopped = false;
        return () => {
          if (stopped) return;
          stopped = true;
          unsubscribe();
          stop();
        };
      });
      const presence = new OrchestrationStreamPresence();
      const release = vi.fn();
      const generalEventProducer = createEventStreamProducer({
        eventBus: bus,
        readAuthorityForRequest: () => {
          throw new Error('orchestration authority must be passed explicitly');
        },
        getACPStatus: () => ({ connected: false, connections: [] }),
        logger: { debug: vi.fn() },
        connectClientSession: () => ({ touch: vi.fn(), release }),
        canReadPluginDraftEvent: (data, c) =>
          (data as { project: string }).project === c.req.header('x-project'),
      });
      const app = createOrchestrationRoutes(
        makeResumeTestService(eventStore) as any,
        {
          getUserId: () => ROUTE_TEST_USER_ID,
          eventBus: bus,
          logger: { debug: vi.fn() },
          presence,
          generalEventProducer,
        },
      );
      const response = await app.request('/events?includeGeneral=1', {
        headers: { 'Last-Event-ID': '1', 'x-project': 'allowed' },
      });
      expect(response.headers.get('X-Station-General-Stream')).toBe('1');
      expect(presence.isConnected(ROUTE_TEST_USER_ID)).toBe(true);
      bus.emit(SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT, {
        project: 'denied',
        marker: 'secret-project',
      });
      bus.emit(SERVER_EVENTS.INTERNAL_STOP_REDISPATCH_FAILED, {
        marker: 'secret-family',
      } as never);
      bus.emit(SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT, {
        project: 'allowed',
        marker: 'visible',
      });
      const payload = await readStreamUntil(
        response.body!,
        (text) =>
          text.includes('visible') && text.includes('orchestration:caughtUp'),
      );
      expect(payload).not.toContain('secret-project');
      expect(payload).not.toContain('secret-family');
      expect(payload).toMatch(
        /event: orchestration:event\ndata: .*missed.*\nid: 2/,
      );
      expect(payload.indexOf('missed')).toBeLessThan(
        payload.indexOf('orchestration:caughtUp'),
      );
      expect(payload).not.toContain('orchestration:snapshot');
      const frames = payload.split('\n\n');
      const generalFrames = frames.filter((frame) =>
        frame.includes('event: station:general'),
      );
      expect(generalFrames.some((frame) => frame.includes('visible'))).toBe(
        true,
      );
      for (const frame of generalFrames) expect(frame).not.toMatch(/^id:/m);
      // Model EventSource's last-event-id update from actual wire fields.
      let cursor = '1';
      for (const frame of frames) {
        const id = frame.match(/^id: (.*)$/m);
        if (id) cursor = id[1];
      }
      expect(cursor).toBe('2');
      await vi.waitFor(() => {
        expect(unsubscribe).toHaveBeenCalledTimes(2);
        expect(release).toHaveBeenCalledTimes(1);
        expect(presence.isConnected(ROUTE_TEST_USER_ID)).toBe(false);
      });

      const controller = new AbortController();
      const snapshot = await app.request('/events?includeGeneral=1', {
        signal: controller.signal,
      });
      const reader = snapshot.body!.getReader();
      const decoder = new TextDecoder();
      let snapshotPayload = '';
      while (!snapshotPayload.includes('orchestration:caughtUp')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        snapshotPayload += decoder.decode(chunk.value, { stream: true });
      }
      controller.abort();
      expect(snapshotPayload.indexOf('orchestration:snapshot')).toBeLessThan(
        snapshotPayload.indexOf('orchestration:caughtUp'),
      );
      expect(snapshotPayload).toMatch(
        /event: orchestration:snapshot\ndata: .*\nid: 2/,
      );
      await vi.waitFor(() => {
        expect(unsubscribe).toHaveBeenCalledTimes(4);
        expect(release).toHaveBeenCalledTimes(2);
        expect(presence.isConnected(ROUTE_TEST_USER_ID)).toBe(false);
      });
      await reader.cancel();
    });

    test('a below-threshold oversized replay switches to a bounded snapshot frame', async () => {
      for (let index = 1; index <= 401; index += 1) {
        eventStore.appendEvent({
          eventId: `budget-${index}`,
          provider: 'claude',
          threadId: 'thread-replay-budget',
          createdAt: `2026-08-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`,
          method: 'content.text-delta',
          itemId: `item-${index}`,
          delta: 'x'.repeat(3_000),
        });
      }
      const app = createOrchestrationRoutes(
        makeResumeTestService(eventStore) as any,
        {
          getUserId: () => ROUTE_TEST_USER_ID,
          eventBus: new EventBus(),
          logger: { debug: vi.fn() },
        },
      );

      const payloadReads = vi.spyOn(
        eventStore,
        'listEventsAfterGlobalSequence',
      );
      const response = await app.request('/events', {
        headers: { 'Last-Event-ID': '0' },
      });
      const payload = await readStreamUntil(response.body!, (text) =>
        text.includes('orchestration:caughtUp'),
      );

      expect(response.status).toBe(200);
      expect(payload).toContain('orchestration:snapshot');
      expect(Buffer.byteLength(payload)).toBeLessThan(128_000);
      expect(
        payload.slice(0, payload.indexOf('orchestration:snapshot')),
      ).not.toContain('orchestration:event');
      expect(payloadReads).not.toHaveBeenCalled();
    });

    // archive#1410 (D2): a turn that completed while the client was
    // disconnected is delivered ONLY by this replay branch — the live publish
    // already happened, and nothing here triggers a REST refetch — so the
    // replayed frame must carry the same provenance sibling the live frame
    // did, or that turn's card is missing until the next remount.
    test('a turn completed during the disconnect replays with its provenance sidecar', async () => {
      eventStore.appendEvent({
        eventId: 'evt-seen',
        provider: 'claude',
        threadId: 'thread-replay',
        createdAt: '2026-08-01T00:00:00.000Z',
        method: 'turn.started',
        turnId: 'turn-r1',
        metadata: { effectiveModel: 'claude-sonnet-9' },
      });
      eventStore.appendEvent({
        eventId: 'evt-missed',
        provider: 'claude',
        threadId: 'thread-replay',
        createdAt: '2026-08-01T00:00:01.000Z',
        method: 'turn.completed',
        turnId: 'turn-r1',
        finishReason: 'stop',
      });

      const service = makeResumeTestService(eventStore);
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
      });

      // Client applied the turn.started (sequence 1), then dropped.
      const res = await app.request('/events', {
        headers: { 'Last-Event-ID': '1' },
      });
      expect(res.status).toBe(200);

      const payload = await readStreamUntil(res.body!, (text) =>
        text.includes('orchestration:caughtUp'),
      );

      const frame = payload
        .split('\n')
        .find(
          (line) => line.startsWith('data: ') && line.includes('evt-missed'),
        );
      expect(frame).toBeDefined();
      const parsed = JSON.parse(frame!.slice('data: '.length));
      expect(parsed.event).toMatchObject({
        eventId: 'evt-missed',
        method: 'turn.completed',
      });
      expect(parsed.provenance).toMatchObject({
        envelopeVersion: 1,
        sessionId: 'thread-replay',
        turnId: 'turn-r1',
        outcome: 'completed',
        requestedModel: { state: 'observed', value: 'claude-sonnet-9' },
      });
      // The canonical event stays untouched — the envelope is a sibling.
      expect(parsed.event.provenance).toBeUndefined();
    });

    test('a replayed non-terminal event carries no provenance sibling', async () => {
      persistEvent('evt-a', 'thread-plain', 1);
      persistEvent('evt-b', 'thread-plain', 2);
      const service = makeResumeTestService(eventStore);
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
      });

      const res = await app.request('/events', {
        headers: { 'Last-Event-ID': '1' },
      });
      const payload = await readStreamUntil(res.body!, (text) =>
        text.includes('orchestration:caughtUp'),
      );
      const frame = payload
        .split('\n')
        .find((line) => line.startsWith('data: ') && line.includes('evt-b'));
      expect(
        JSON.parse(frame!.slice('data: '.length)).provenance,
      ).toBeUndefined();
    });

    test('AC1/R1: a cursor within the gap threshold replays exactly what was missed, then continues live with no duplicates', async () => {
      persistEvent('evt-1', 'thread-1', 1);
      persistEvent('evt-2', 'thread-1', 2);
      // Client already applied evt-1 (global_sequence 1) before disconnecting.
      const eventBus = new EventBus();
      const service = makeResumeTestService(eventStore);
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus,
        logger: { debug: vi.fn() },
      });

      const res = await app.request('/events', {
        headers: { 'Last-Event-ID': '1' },
      });
      expect(res.status).toBe(200);

      // A live event fired after the historical replay is captured too.
      persistEvent('evt-3', 'thread-1', 3);
      await new Promise((resolve) => setTimeout(resolve, 0));
      eventBus.emit('orchestration:event', {
        event: {
          eventId: 'evt-3',
          provider: 'claude',
          threadId: 'thread-1',
          createdAt: '2026-03-28T00:00:03.000Z',
          method: 'content.text-delta',
          itemId: 'item-1',
          delta: 'evt-3',
        },
      });

      const payload = await readStreamUntil(
        res.body!,
        (text) => text.includes('"eventId":"evt-3"') && text.includes('id: 3'),
      );

      // The missed event replays with its real global-sequence id...
      expect(payload).toMatch(
        /event: orchestration:event\ndata: .*evt-2.*\nid: 2/,
      );
      // ...the caught-up marker follows...
      expect(payload).toContain('event: orchestration:caughtUp');
      // ...and the live event arrives after, with its own id, exactly once.
      const liveOccurrences = payload.split('"eventId":"evt-3"').length - 1;
      expect(liveOccurrences).toBe(1);
      // No fresh snapshot was sent on the replay path.
      expect(payload).not.toContain('event: orchestration:snapshot');
      // The caught-up marker comes strictly before the live event in the
      // byte stream (R4 ordering fence).
      expect(payload.indexOf('orchestration:caughtUp')).toBeLessThan(
        payload.indexOf('"eventId":"evt-3"'),
      );
    });

    test('replayed events omit a present-tense conversation binding and refresh side effects at caught-up', async () => {
      persistEvent('binding-old', 'thread-1', 1);
      persistEvent('binding-missed', 'thread-1', 2);
      const service = makeResumeTestService(eventStore, {
        retainSessionDeletionReader: () => () => {},
        conversationStreamBinding: () => ({
          conversationId: 'root',
          currentSessionId: 'newer-child',
          activity: { conversationId: 'root', asOfSequence: 99 },
        }),
        listSessionReadModel: vi
          .fn()
          .mockResolvedValue([{ threadId: 'thread-1' }]),
      });
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
      });
      const response = await app.request('/events', {
        headers: { 'Last-Event-ID': '1' },
      });
      const wire = await readStreamUntil(response.body!, (text) =>
        text.includes('event: orchestration:caughtUp'),
      );
      const replayData = wire
        .split('\n')
        .find(
          (line) =>
            line.startsWith('data: ') && line.includes('binding-missed'),
        );
      expect(JSON.parse(replayData!.slice(6)).conversation).toBeUndefined();
      expect(wire).toContain('"sessions":[{"threadId":"thread-1"}]');
    });

    test('AC2/R2: a cursor further behind than the gap threshold falls back to a fresh snapshot with a new resume cursor', async () => {
      for (
        let index = 0;
        index < ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 5;
        index += 1
      ) {
        persistEvent(`evt-bulk-${index}`, 'thread-bulk', index);
      }
      const head = eventStore.headGlobalSequence();
      expect(head).toBe(ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 5);

      const eventBus = new EventBus();
      const service = makeResumeTestService(eventStore);
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus,
        logger: { debug: vi.fn() },
      });

      // Cursor at 1 is (head - 1) behind — well past the threshold.
      const res = await app.request('/events', {
        headers: { 'Last-Event-ID': '1' },
      });
      expect(res.status).toBe(200);

      const payload = await readStreamUntil(res.body!, (text) =>
        text.includes('event: orchestration:snapshot'),
      );
      expect(payload).toContain('event: orchestration:snapshot');
      expect(payload).toContain(`id: ${head}`);
      // The bulk of individually-replayed old events never streams.
      expect(payload).not.toContain('"eventId":"evt-bulk-0"');
    });

    test('review fix (HIGH): a thread-scoped reconnect replays its own small gap even when a different thread produced far more than the gap threshold in between', async () => {
      persistEvent('mine-1', 'thread-mine', 0);
      persistEvent('other-0', 'thread-other', 1);
      persistEvent('mine-2', 'thread-mine', 2);
      persistEvent('mine-3', 'thread-mine', 3);

      // Foreign-thread traffic affects the global head but is not part of this
      // thread's replay candidates. Inject that independently observable head
      // at the service seam instead of materializing 1,000 unrelated SQLite
      // writes and making correctness depend on the host finishing them before
      // Vitest's test deadline.
      const head = ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 2;
      // The GLOBAL gap from cursor=1 (mine-1) is way past the threshold —
      // this is exactly the shape that forced an incorrect snapshot before
      // the fix (a threadId-scoped connection based its decision on
      // cross-thread head, not its own thread's missed count).
      expect(head - 1).toBeGreaterThan(
        ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD,
      );

      const eventBus = new EventBus();
      const readEventStreamHead = vi.fn(() => head);
      const service = makeResumeTestService(eventStore, {
        readEventStreamHead,
      });
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus,
        logger: { debug: vi.fn() },
      });
      expect(readEventStreamHead()).toBe(head);

      const res = await app.request('/events?threadId=thread-mine', {
        headers: { 'Last-Event-ID': '1' },
      });
      expect(res.status).toBe(200);

      const payload = await readStreamUntil(res.body!, (text) =>
        text.includes('"eventId":"mine-3"'),
      );

      // Own missed events replay, with their real global-sequence ids...
      expect(payload).toMatch(
        /event: orchestration:event\ndata: .*mine-2.*\nid: \d+/,
      );
      expect(payload).toMatch(
        /event: orchestration:event\ndata: .*mine-3.*\nid: \d+/,
      );
      // ...and NOT via a fresh snapshot (which would have silently dropped
      // them: the client skips its reconnect refetch when resume-capable,
      // and `Last-Event-ID` would have already advanced past them).
      expect(payload).not.toContain('event: orchestration:snapshot');
      expect(readEventStreamHead).toHaveBeenCalledTimes(2);
      // The representative foreign-thread event never streams to this
      // subscriber — scoping still works.
      expect(payload).not.toContain('"eventId":"other-0"');
    });

    test('review fix: a genuine per-thread overflow (threadId scoped) still falls back to snapshot', async () => {
      for (
        let index = 0;
        index < ORCHESTRATION_STREAM_RESUME_GAP_THRESHOLD + 5;
        index += 1
      ) {
        persistEvent(`big-${index}`, 'thread-big', index);
      }
      const head = eventStore.headGlobalSequence();

      const eventBus = new EventBus();
      const service = makeResumeTestService(eventStore);
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus,
        logger: { debug: vi.fn() },
      });

      const res = await app.request('/events?threadId=thread-big', {
        headers: { 'Last-Event-ID': '1' },
      });
      expect(res.status).toBe(200);

      const payload = await readStreamUntil(res.body!, (text) =>
        text.includes('event: orchestration:snapshot'),
      );
      expect(payload).toContain('event: orchestration:snapshot');
      expect(payload).toContain(`id: ${head}`);
      expect(payload).not.toContain('"eventId":"big-0"');
    });

    test('AC4: a cursor-less connect keeps the pre-#1092 snapshot-first behavior byte-for-byte', async () => {
      persistEvent('evt-1', 'thread-1', 1);
      const eventBus = new EventBus();
      const service = makeResumeTestService(eventStore, {
        listSessionReadModel: vi
          .fn()
          .mockResolvedValue([
            { threadId: 'thread-1', provider: 'claude', status: 'running' },
          ]),
      });
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus,
        logger: { debug: vi.fn() },
      });

      const res = await app.request('/events');
      expect(res.status).toBe(200);

      const payload = await readStreamUntil(res.body!, (text) =>
        text.includes('event: orchestration:caughtUp'),
      );
      expect(payload).toContain('event: orchestration:snapshot');
      expect(payload).toContain('"threadId":"thread-1"');
      expect(payload).not.toContain('event: orchestration:event');
    });

    test('an invalid (ahead-of-head) cursor falls back to snapshot rather than throwing', async () => {
      persistEvent('evt-1', 'thread-1', 1);
      const eventBus = new EventBus();
      const service = makeResumeTestService(eventStore);
      const info = vi.fn();
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus,
        logger: { debug: vi.fn(), info },
      });

      const res = await app.request('/events', {
        headers: { 'Last-Event-ID': '999999' },
      });
      expect(res.status).toBe(200);

      // Read to caught-up so a replay decision fails on the assertion below
      // instead of waiting out the test timeout for a snapshot never sent.
      const payload = await readStreamUntil(res.body!, (text) =>
        text.includes('event: orchestration:caughtUp'),
      );
      expect(payload).toContain('event: orchestration:snapshot');
      // The reason, not just the decision: operators tell a stale, foreign,
      // or post-wipe cursor apart from no cursor by this field.
      expect(info).toHaveBeenCalledWith(
        'Orchestration event stream opened',
        expect.objectContaining({
          lastEventId: 999999,
          head: 1,
          resumeDecision: 'snapshot',
          resumeReason: 'invalid_cursor',
        }),
      );
    });

    // archive#1092: `Last-Event-ID` accepts only a plain non-negative integer.
    // The head sits above 12 so a lenient parse of '-1' or '12.5' would land
    // within the gap threshold and replay; '1e3' would be logged as cursor
    // 1000. Each must instead read as no cursor.
    test.each(['-1', '12.5', '1e3', 'not-a-number'])(
      'a malformed Last-Event-ID %j is treated as no cursor and snapshots',
      async (lastEventId) => {
        for (let index = 1; index <= 15; index += 1) {
          persistEvent(`malformed-${index}`, 'thread-1', index);
        }
        const info = vi.fn();
        const app = createOrchestrationRoutes(
          makeResumeTestService(eventStore) as any,
          {
            getUserId: () => ROUTE_TEST_USER_ID,
            eventBus: new EventBus(),
            logger: { debug: vi.fn(), info },
          },
        );

        const res = await app.request('/events', {
          headers: { 'Last-Event-ID': lastEventId },
        });
        const payload = await readStreamUntil(res.body!, (text) =>
          text.includes('event: orchestration:caughtUp'),
        );

        expect(payload).toContain('event: orchestration:snapshot');
        expect(payload).not.toContain('event: orchestration:event');
        expect(info).toHaveBeenCalledWith(
          'Orchestration event stream opened',
          expect.objectContaining({
            lastEventId: 'invalid',
            head: 15,
            resumeDecision: 'snapshot',
            resumeReason: 'no_cursor',
          }),
        );
      },
    );

    test('a cursor from a different store epoch snapshots even when its number is valid', async () => {
      persistEvent('epoch-event', 'epoch-thread', 1);
      const service = makeResumeTestService(eventStore, {
        readEventStreamEpoch: () => 'current-epoch',
      });
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus: new EventBus(),
        logger: { debug: vi.fn() },
      });
      const response = await app.request('/events', {
        headers: {
          'Last-Event-ID': '1',
          'X-Station-Stream-Epoch': 'previous-epoch',
        },
      });
      const payload = await readStreamUntil(response.body!, (text) =>
        text.includes('event: orchestration:caughtUp'),
      );
      expect(payload).toContain('event: orchestration:snapshot');
      expect(payload).toContain('"epoch":"current-epoch"');
    });

    /**
     * #2456 D1: the snapshot's advertised cursor must be older than any event
     * appended while the snapshot was being built. The client drops every
     * frame at or behind the cursor (resumeCursor.ts `shouldApplyStreamFrame`:
     * `sequence > lastAppliedSequence`), so a cursor re-read after the build
     * would swallow the one frame that carries an event the snapshot missed.
     */
    function frameIds(payload: string, marker: string): number[] {
      return payload
        .split('\n\n')
        .filter((frame) => frame.includes(marker))
        .map((frame) => Number(/\nid: (\d+)/.exec(`\n${frame}`)?.[1]));
    }

    async function raceEventDuringSnapshot(
      request: (
        app: ReturnType<typeof createOrchestrationRoutes>,
      ) => Response | Promise<Response>,
    ) {
      let releaseSnapshotFetch: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        releaseSnapshotFetch = resolve;
      });
      const eventBus = new EventBus();
      const service = makeResumeTestService(eventStore, {
        listSessionReadModel: vi.fn().mockImplementation(async () => {
          await gate;
          return [];
        }),
      });
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus,
        logger: { debug: vi.fn() },
      });
      const resPromise = Promise.resolve(request(app));
      await new Promise((resolve) => setTimeout(resolve, 0));
      // Appended and emitted while the snapshot is being built — it is not
      // in the (already-read) session list.
      persistEvent('evt-during-snapshot', 'thread-1', 59);
      eventBus.emit('orchestration:event', {
        event: {
          eventId: 'evt-during-snapshot',
          provider: 'claude',
          threadId: 'thread-1',
          createdAt: '2026-03-28T00:00:59.000Z',
          method: 'content.text-delta',
          itemId: 'item-1',
          delta: 'evt-during-snapshot',
        },
      });
      releaseSnapshotFetch();
      const res = await resPromise;
      const payload = await readStreamUntil(res.body!, (text) =>
        text.includes('"eventId":"evt-during-snapshot"'),
      );
      const [snapshotId] = frameIds(payload, 'event: orchestration:snapshot');
      const [caughtUpId] = frameIds(payload, 'event: orchestration:caughtUp');
      const [eventId] = frameIds(payload, '"eventId":"evt-during-snapshot"');
      expect(eventId).toBe(
        eventStore.readGlobalSequence('evt-during-snapshot'),
      );
      // The client will ADMIT the live frame: it is newer than the cursor.
      expect(eventId).toBeGreaterThan(snapshotId);
      expect(eventId).toBeGreaterThan(caughtUpId);
    }

    test('#2456 D1: an event appended during a cursor-less snapshot build is still admitted after it', async () => {
      await raceEventDuringSnapshot((app) => app.request('/events'));
    });

    test('#2456 D1: an event appended during the replay-overflow snapshot build is still admitted after it', async () => {
      for (let index = 1; index <= 401; index += 1) {
        eventStore.appendEvent({
          eventId: `d1-budget-${index}`,
          provider: 'claude',
          threadId: 'thread-d1-budget',
          createdAt: `2026-08-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`,
          method: 'content.text-delta',
          itemId: `item-${index}`,
          delta: 'x'.repeat(3_000),
        });
      }
      await raceEventDuringSnapshot((app) =>
        app.request('/events', { headers: { 'Last-Event-ID': '0' } }),
      );
    });

    test('R4 ordering fence: a live event emitted mid-snapshot-fetch never overtakes the caught-up marker', async () => {
      // Adversarial timing: hold `listSessionReadModel`'s promise open so a
      // live event fired *during* the historical-frame fetch has every
      // opportunity to race ahead if the subscribe-then-buffer fence didn't
      // hold. Without the fence, this event would land before (or
      // interleaved with) the snapshot/caught-up frames instead of after.
      let releaseSnapshotFetch: () => void = () => {};
      const snapshotFetchGate = new Promise<void>((resolve) => {
        releaseSnapshotFetch = resolve;
      });
      const eventBus = new EventBus();
      const service = makeResumeTestService(eventStore, {
        listSessionReadModel: vi.fn().mockImplementation(async () => {
          await snapshotFetchGate;
          return [];
        }),
      });
      const app = createOrchestrationRoutes(service as any, {
        getUserId: () => ROUTE_TEST_USER_ID,
        eventBus,
        logger: { debug: vi.fn() },
      });

      const resPromise = app.request('/events');
      // Give the route's synchronous subscribe-then-buffer setup a tick to
      // run before the racing event fires.
      await new Promise((resolve) => setTimeout(resolve, 0));
      persistEvent('evt-race', 'thread-1', 1);
      eventBus.emit('orchestration:event', {
        event: {
          eventId: 'evt-race',
          provider: 'claude',
          threadId: 'thread-1',
          createdAt: '2026-03-28T00:00:01.000Z',
          method: 'content.text-delta',
          itemId: 'item-1',
          delta: 'evt-race',
        },
      });
      // Only now does the snapshot fetch resolve and the historical +
      // caught-up frames get written.
      releaseSnapshotFetch();

      const res = await resPromise;
      const payload = await readStreamUntil(res.body!, (text) =>
        text.includes('"eventId":"evt-race"'),
      );

      const snapshotIndex = payload.indexOf('event: orchestration:snapshot');
      const caughtUpIndex = payload.indexOf('event: orchestration:caughtUp');
      const liveEventIndex = payload.indexOf('"eventId":"evt-race"');
      expect(snapshotIndex).toBeGreaterThanOrEqual(0);
      expect(caughtUpIndex).toBeGreaterThan(snapshotIndex);
      expect(liveEventIndex).toBeGreaterThan(caughtUpIndex);
    });
  });
});

describe('GET /sessions/read-model?limit (remote list size, delta review)', () => {
  const routes = createOrchestrationRoutes(
    {} as Parameters<typeof createOrchestrationRoutes>[0],
    {
      eventBus: new EventBus(),
      logger: { debug: vi.fn() },
      getUserId: () => ROUTE_TEST_USER_ID,
    },
  );

  test.each(['0', '1001', 'ten', '-1', '1.5'])(
    'refuses limit=%s',
    async (limit) => {
      const response = await routes.request(
        `/sessions/read-model?limit=${limit}`,
      );
      expect(response.status).toBe(400);
    },
  );
});
