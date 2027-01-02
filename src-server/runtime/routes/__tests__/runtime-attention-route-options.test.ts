import { join } from 'node:path';
import type {
  AttentionProjection,
  ReviewPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_ORCHESTRATION_READ,
} from '@kontourai/station-contracts/environment-security';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Context, Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createAttentionRoutes } from '../../../routes/orchestration/attention.js';
import {
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { AttentionProjectionService } from '../../../services/projects/attention-projection.js';
import { STATION_CONTROL_OPERATOR_PRINCIPAL_ID } from '../../../tools/station-control-policy.js';
import type { StationControlCallerAssurance } from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
} from '../../../utils/internal-api-token.js';
import { runtimeAttentionRouteOptions } from '../runtime-attention-route-options.js';

interface StationControlCallerSetup {
  assurance: StationControlCallerAssurance;
}

/**
 * The runtime's `/api/attention` composition decides whether a paired-Station
 * item offers Allow/Deny (`viewerCanRespond`). Driven through the real
 * `createAttentionRoutes` + `runtimeAttentionRouteOptions` + projection over a
 * real peer record whose paired Station reported an open approval, with the
 * request principal set the way the HTTP boundary sets it.
 */
const OPERATOR = 'operator-secret';
const OPERATE_DEVICE = 'operate-device';
const READ_DEVICE = 'read-device';

const security = {
  authorizeCredential: () => true,
  verifyOperatorCredential: (credential: string) => credential === OPERATOR,
  credentialMayDecidePairingRequests: () => false,
  resolveGrantedScope: (credential: string) =>
    credential === READ_DEVICE
      ? PAIRING_SCOPE_ORCHESTRATION_READ
      : `${PAIRING_SCOPE_ORCHESTRATION_READ} ${PAIRING_SCOPE_ORCHESTRATION_OPERATE}`,
};

function principalFor(
  credential: string,
): RuntimeAuthenticatedRequestPrincipal {
  return credential === OPERATOR
    ? {
        kind: 'credential',
        credential,
        authority: 'operator-credential',
        source: 'bearer',
      }
    : {
        kind: 'credential',
        credential,
        authority: 'device-credential',
        deviceId: `device-${credential}`,
        deviceKind: 'device',
        source: 'bearer',
      };
}

// Created before the cleanup hook below, so it removes the directories
// after the stores in them have closed (after-hooks run in reverse order).
const makeTempDir = trackTempDirs();
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function projectionWithPeerApproval(
  requestType: 'approval' | 'input' = 'approval',
  legacy = false,
) {
  const home = makeTempDir('station-attention-options-');
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  cleanups.push(() => {
    store.close();
  });
  const service = new OrchestrationService({
    eventStore: store,
    adoptionLedger: store.createAdoptionLedger(),
    eventBus: new EventBus(),
    adapterRegistry: {
      register() {},
      get: (provider: string) =>
        provider === 'station-agent' ? ({ provider } as never) : undefined,
      list: () => [],
    } as never,
    logger: { debug() {}, warn() {} },
  });
  cleanups.push(() => service.shutdown());
  const threadId = service.recordPeerDelegationActivityDispatch({
    taskId: 'task-peer',
    conversationId: 'task-peer',
    prompt: 'Run it there',
    userId: 'default',
    environment: { id: 'environment-peer', name: 'Station B', kind: 'peer' },
    target: { kind: 'agent', id: 'codex' },
  });
  service.recordPeerDelegationActivityOutcome({
    taskId: 'task-peer',
    environmentId: 'environment-peer',
    status: requestType === 'input' ? 'needs_input' : 'review_pending',
  });
  const record = (
    pendingRequest: Parameters<
      OrchestrationService['recordPeerDelegationPendingRequest']
    >[0]['pendingRequest'],
  ) =>
    service.recordPeerDelegationPendingRequest({
      taskId: 'task-peer',
      environmentId: 'environment-peer',
      pendingRequest,
    });
  const pending = { id: 'req-1', type: requestType, title: 'Allow bash' };
  if (legacy) {
    store.appendEvent({
      eventId: 'legacy-observation',
      method: 'session.configured',
      threadId,
      sessionId: threadId,
      provider: 'station-agent',
      createdAt: '2026-11-16T09:00:00.000Z',
      metadata: {
        peerPendingRequest: {
          ...pending,
          observedAt: '2026-11-16T09:00:00.000Z',
        },
      },
    });
  } else record(pending);
  const projection = new AttentionProjectionService(
    { list: () => [] } as never,
    service,
    {
      getRunConsole: async () => ({ gates: [] }),
    } as never,
  );
  return { projection, record, pending };
}

async function peerItemAs(
  credential: string | StationControlCallerSetup,
  options: Parameters<typeof createAttentionRoutes>[1] | 'runtime' = 'runtime',
  requestType: 'approval' | 'input' = 'approval',
): Promise<ReviewPendingAttentionItem | undefined> {
  const { projection } = projectionWithPeerApproval(requestType);
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (typeof credential === 'string') {
      setRuntimeAuthenticatedRequestPrincipal(
        c.req.raw,
        principalFor(credential),
      );
    } else {
      // A station-control call: Station's own internal principal (which
      // passes the HTTP gate) carrying the guard's caller authority.
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'internal',
        credential: 'internal',
        authority: undefined,
        source: 'bearer',
      });
      bindStationControlRequestAuthority(c.req.raw, {
        kind: 'caller',
        caller: {
          sessionId: 'agent-session',
          assurance: credential.assurance,
          principal: {
            id: STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
            source: 'session-owner',
            elevationEligible: true,
          } as never,
        },
        boundOperator: credential.assurance === 'bound',
      });
    }
    await next();
  });
  app.route(
    '/api/attention',
    createAttentionRoutes(
      projection,
      options === 'runtime'
        ? runtimeAttentionRouteOptions({
            readableProjectSlugs: async () => new Set(),
            isProjectMemberCaller: async () => false,
            readAuthorityForRequest: () =>
              sessionReadAuthorityFromRequest('default', undefined, undefined),
            resolvePrincipal: () => ({ id: LOCAL_OPERATOR_PRINCIPAL_ID }),
            security,
            stationControlDispatchScope: undefined,
          })
        : options,
    ),
  );
  const response = await app.request('/api/attention', {
    headers: { [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken() },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { data: AttentionProjection };
  return body.data.items.find(
    (item): item is ReviewPendingAttentionItem =>
      (item.kind === 'review_pending' || item.kind === 'needs_input') &&
      item.environmentKind === 'peer',
  ) as ReviewPendingAttentionItem | undefined;
}

test('the operator, whose credential can POST the respond route, may respond', async () => {
  expect(await peerItemAs(OPERATOR)).toMatchObject({
    peerRequestReference: { requestId: 'req-1' },
    viewerCanRespond: true,
  });
});

test('a device granted orchestration operate may respond', async () => {
  expect((await peerItemAs(OPERATE_DEVICE))?.viewerCanRespond).toBe(true);
});

test('a device whose pairing scope cannot POST /respond may not', async () => {
  expect((await peerItemAs(READ_DEVICE))?.viewerCanRespond).toBe(false);
});

test('a route composed without the predicate claims nothing', async () => {
  const item = await peerItemAs(OPERATOR, {
    readAuthorityForRequest: () =>
      sessionReadAuthorityFromRequest('default', undefined, undefined),
  });
  expect(item).toHaveProperty('peerRequestReference');
  expect(item).not.toHaveProperty('viewerCanRespond');
});

test('an input question is judged on the continue route: operate may answer, read may not', async () => {
  expect(
    (await peerItemAs(OPERATE_DEVICE, 'runtime', 'input'))?.viewerCanRespond,
  ).toBe(true);
  expect(
    (await peerItemAs(READ_DEVICE, 'runtime', 'input'))?.viewerCanRespond,
  ).toBe(false);
});

/**
 * The second gate: a station-control caller (an agent's tool call) passes the
 * HTTP boundary as Station's own internal principal, and the dispatch scope
 * then decides. Deciding a request on another Station needs a bound
 * operator; a bearer-exposed caller is refused, so the inbox it reads must
 * not offer the decision.
 */
test('a station-control caller the dispatch scope refuses on a remote task may not respond', async () => {
  expect(
    (await peerItemAs({ assurance: 'bearer-exposed' }))?.viewerCanRespond,
  ).toBe(false);
});

test('a bound operator station-control caller may respond (control)', async () => {
  expect((await peerItemAs({ assurance: 'bound' }))?.viewerCanRespond).toBe(
    true,
  );
});

/**
 * Accepting an exception lets work past a failed check, so the Inbox offers it
 * to a person who may post it and to nobody else.
 */
test('a Task question reaches a person and never an agent', async () => {
  const options = runtimeAttentionRouteOptions({
    readAuthorityForRequest: () =>
      sessionReadAuthorityFromRequest('default', undefined, undefined),
    readableProjectSlugs: async () => new Set(),
    isProjectMemberCaller: async () => false,
    resolvePrincipal: () => ({ id: LOCAL_OPERATOR_PRINCIPAL_ID }),
    security,
    stationControlDispatchScope: undefined,
    taskQuestions: async () => [
      {
        task: { id: 'task-1', title: 'Ferry times', createdAt: 'created' },
        record: { key: 'pier', version: 1, text: 'Which?', createdAt: 'asked' },
      },
    ],
  });
  const asked = (principal: RuntimeAuthenticatedRequestPrincipal) => {
    const request = new Request('http://station.test/api/attention');
    setRuntimeAuthenticatedRequestPrincipal(request, principal);
    return options.viewerTaskQuestions!(new Context(request));
  };

  expect(await asked(principalFor(OPERATOR))).toHaveLength(1);
  expect(
    await asked({
      kind: 'internal',
      credential: 'internal',
      authority: undefined,
      source: 'bearer',
    }),
  ).toEqual([]);
});

test('a person is told of their own unsent messages, and an agent of none', () => {
  const read = vi.fn(() => [
    {
      conversationId: 'chat',
      clientTurnIds: ['turn'],
      firstAt: 'first',
      lastAt: 'last',
    },
  ]);
  const options = runtimeAttentionRouteOptions({
    readAuthorityForRequest: () =>
      sessionReadAuthorityFromRequest('default', undefined, undefined),
    readableProjectSlugs: async () => new Set(),
    isProjectMemberCaller: async () => false,
    resolvePrincipal: () => ({ id: LOCAL_OPERATOR_PRINCIPAL_ID }),
    security,
    stationControlDispatchScope: undefined,
    notSentMessages: read,
  });
  const told = (principal: RuntimeAuthenticatedRequestPrincipal) => {
    const request = new Request('http://station.test/api/attention');
    setRuntimeAuthenticatedRequestPrincipal(request, principal);
    return options.viewerNotSentMessages!(new Context(request));
  };

  expect(told(principalFor(OPERATOR))).toHaveLength(1);
  read.mockClear();
  expect(
    told({
      kind: 'internal',
      credential: 'internal',
      authority: undefined,
      source: 'bearer',
    }),
  ).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

test('only a person who may post a Flow exception is offered it', async () => {
  const mayAccept = async (
    principal: RuntimeAuthenticatedRequestPrincipal,
    member = false,
  ) => {
    const request = new Request('http://station.test/api/attention', {
      headers: { [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken() },
    });
    setRuntimeAuthenticatedRequestPrincipal(request, principal);
    return runtimeAttentionRouteOptions({
      readableProjectSlugs: async () => new Set(),
      isProjectMemberCaller: async () => member,
      readAuthorityForRequest: () =>
        sessionReadAuthorityFromRequest('default', undefined, undefined),
      resolvePrincipal: () => ({ id: LOCAL_OPERATOR_PRINCIPAL_ID }),
      security,
      stationControlDispatchScope: undefined,
    }).viewerMayAcceptFlowException?.(new Context(request), 'billing', 'run-1');
  };
  expect(await mayAccept(principalFor(OPERATOR))).toBe(true);
  expect(await mayAccept(principalFor(OPERATE_DEVICE))).toBe(true);
  expect(await mayAccept(principalFor(READ_DEVICE))).toBe(false);
  // The Project guard refuses a member, whatever their device may do.
  expect(await mayAccept(principalFor(OPERATE_DEVICE), true)).toBe(false);
  // The same grant held by another Station, and an agent's own tool call.
  expect(
    await mayAccept({
      ...principalFor(OPERATE_DEVICE),
      deviceKind: 'delegation',
    }),
  ).toBe(false);
  expect(
    await mayAccept({
      kind: 'internal',
      credential: 'internal',
      authority: undefined,
      source: 'bearer',
    }),
  ).toBe(false);
});

test('peer request instance survives enrichment and changes only at a new opening', async () => {
  const { projection, record, pending } = projectionWithPeerApproval();
  const read = async () =>
    (await projection.list()).items.find(
      (item) => item.kind === 'review_pending',
    );
  const before = await read();
  expect(before?.requestInstanceId).toMatch(
    /^peer:environment-peer:task-peer:req-1:/,
  );
  expect(record(pending)).toBe(false);

  const enriched = {
    ...pending,
    threadId: 'remote-session',
    eventId: 'first-event',
  };
  expect(record(enriched)).toBe(true);
  expect(await read()).toMatchObject({
    requestInstanceId: before?.requestInstanceId,
    peerRequestReference: {
      instanceId: before?.requestInstanceId,
      requestEventId: 'first-event',
    },
  });

  expect(record({ ...pending, title: 'Still waiting' })).toBe(true);
  const sparse = await read();
  expect(sparse?.requestInstanceId).toBe(before?.requestInstanceId);
  expect(sparse?.peerRequestReference?.requestEventId).toBeUndefined();

  expect(record({ ...enriched, eventId: 'second-event' })).toBe(true);
  const second = await read();
  expect(second?.peerRequestReference?.requestEventId).toBe('second-event');
  expect(second?.requestInstanceId).toMatch(
    /^peer:environment-peer:task-peer:req-1:/,
  );
  expect(second?.requestInstanceId).not.toBe(before?.requestInstanceId);

  expect(record(null)).toBe(true);
  expect(record({ ...enriched, eventId: 'second-event' })).toBe(true);
  expect((await read())?.requestInstanceId).not.toBe(second?.requestInstanceId);
  const another = { ...pending, id: 'another-request' };
  expect(record(another)).toBe(true);
  const anotherId = (await read())?.requestInstanceId;
  expect(anotherId).toMatch(
    /^peer:environment-peer:task-peer:another-request:/,
  );

  expect(record(null)).toBe(true);
  expect((await read())?.requestInstanceId).toBeUndefined();
  expect(record(another)).toBe(true);
  const reopened = (await read())?.requestInstanceId;
  expect(reopened).toMatch(/^peer:environment-peer:task-peer:another-request:/);
  expect(reopened).not.toBe(anotherId);
});

test('a pre-change peer observation adopts its already projected fallback on enrichment', async () => {
  const { projection, record, pending } = projectionWithPeerApproval(
    'approval',
    true,
  );
  const read = async () =>
    (await projection.list()).items.find(
      (item) => item.kind === 'review_pending',
    );
  expect((await read())?.requestInstanceId).toBe(
    'peer:environment-peer:task-peer:req-1',
  );
  expect(
    record({ ...pending, threadId: 'remote-session', eventId: 'first-event' }),
  ).toBe(true);
  expect(await read()).toMatchObject({
    requestInstanceId: 'peer:environment-peer:task-peer:req-1',
    peerRequestReference: {
      instanceId: 'peer:environment-peer:task-peer:req-1',
      requestEventId: 'first-event',
    },
  });
});

test('only the operator is told that automations stand still', () => {
  const since = '2026-12-27T08:00:00.000Z';
  const told = (person: string) => {
    const options = runtimeAttentionRouteOptions({
      resolvePrincipal: () => ({ id: person }),
      automationsStandStillSince: () => since,
    } as unknown as Parameters<typeof runtimeAttentionRouteOptions>[0]);
    return options.viewerAutomationsStandStillSince?.(
      new Context(new Request('http://station.test/api/attention')),
    );
  };
  expect(told(LOCAL_OPERATOR_PRINCIPAL_ID)).toBe(since);
  expect(told('human:local:maya')).toBeUndefined();
});
