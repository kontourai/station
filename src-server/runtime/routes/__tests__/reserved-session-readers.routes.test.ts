/**
 * After "Start fresh" a chat ends in a Session that is only kept for the next
 * message. Its automations, its pull requests and the Work map ask whether the
 * reader may read the chat: its person still may, and a no stays a no.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import type {
  ProjectWorkFacts,
  WorkSnapshot,
} from '@kontourai/station-contracts/work-follow-up';
import { expect, onTestFinished, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createAgentScheduleRoutes } from '../../../routes/orchestration/agent-schedule.js';
import { createWorkFollowUpRoutes } from '../../../routes/orchestration/work-follow-up.js';
import { createConversationPullRequestLinkRoutes } from '../../../routes/pull-requests/conversation-pull-request-links.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { ConversationPullRequestLinkStore } from '../../../services/pull-requests/conversation-pull-request-link-store.js';
import { composeAgentSchedule } from '../agent-schedule-composition.js';
import { bindWorkFollowUp } from '../runtime-work-follow-up.js';

const tempDir = trackTempDirs();
const AT = '2026-12-28T00:00:00.000Z';
const ANNA = 'human:account:anna';
const BEN = 'human:account:ben';

const as = (userId: string) =>
  sessionReadAuthorityFromRequest(userId, undefined, undefined);

/** One chat, one Session for each of `people`, optionally followed by Start fresh. */
function startedChat(people: readonly string[], reserveFresh = true) {
  const home = tempDir('reserved-readers-');
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  onTestFinished(() => void store.close());
  const threads = people.map((_, index) => (index ? `chat:${index}` : 'chat'));
  for (const [index, threadId] of threads.entries()) {
    if (index)
      store.reserveNextConversationSession({
        conversationId: 'chat',
        predecessorSessionId: threads[index - 1]!,
        proposedSessionId: threadId,
        createdAt: AT,
      });
    store.upsertSession({
      provider: 'claude',
      threadId,
      status: 'ready',
      createdAt: AT,
      updatedAt: AT,
    });
    store.appendEvent({
      eventId: `${threadId}:start`,
      threadId,
      sessionId: threadId,
      provider: 'claude',
      method: 'session.started',
      createdAt: AT,
      metadata: { userId: people[index] },
    });
  }
  if (reserveFresh)
    store.reserveConversationContextBoundary({
      boundaryId: 'fresh',
      conversationId: 'chat',
      predecessorSessionId: threads.at(-1)!,
      successorSessionId: 'chat:fresh',
      idempotencyKey: 'fresh-key',
      policy: 'empty-next-cold-start',
      status: 'reserved',
      actorId: people.at(-1)!,
      createdAt: AT,
    });
  const orchestration = new OrchestrationService({
    eventStore: store,
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
  } as never);
  orchestration.initialize();
  return { home, store, orchestration, last: threads.at(-1)! };
}

/** What `reader` is answered in each of the three places. */
async function answers(people: readonly string[], reader: string) {
  const { home, store, orchestration, last } = startedChat(people);
  const automations = createAgentScheduleRoutes(
    composeAgentSchedule({
      store: undefined,
      threadInbox: undefined,
      scope: undefined,
      orchestration,
      hosted: false,
      isInternalRequest: () => false,
      isRequestPrincipalCurrent: () => true,
      requestUserId: () => reader,
      readAuthorityFor: (_c, userId) => as(userId),
      tenantFor: () => undefined,
      dispatchActor: () => ({}) as never,
      agentProject: async () => undefined,
      logger: { debug() {}, info() {}, warn() {}, error() {} } as never,
    }).routeDeps,
  );
  const pullRequests = createConversationPullRequestLinkRoutes(
    new ConversationPullRequestLinkStore(home),
    () => [],
    {
      current: () => true,
      operator: () => reader,
      canRead: (_request, id) =>
        orchestration.canUserReadConversation(id, as(reader)),
    },
  );
  const workMap = createWorkFollowUpRoutes(
    bindWorkFollowUp(
      {
        orchestrationEventStore: store,
        orchestrationService: orchestration,
        featurePreviews: {
          bind: () => ({
            select: (is: { enabled: () => boolean }) => is.enabled(),
          }),
        },
        configLoader: { getProjectHomeDir: () => home },
        projectService: { listProjects: () => [] },
        taskGraphService: {
          workMapCandidates: () => ({
            tasks: [],
            links: [],
            keeps: [],
            dispatches: [],
            chats: [],
          }),
        },
      } as never,
      {
        current: () => true,
        taskReadable: () => false,
        authority: () => as(reader),
        links: { candidates: () => [] } as never,
        resolutions: { read: () => ({}), readHidden: () => ({}) } as never,
      },
    )!,
  );
  const map = (init?: RequestInit) => {
    const request = new Request('http://station.test/', init);
    setRuntimeAuthenticatedRequestPrincipal(request, {
      kind: 'credential',
      credential: 'test-only',
      authority: 'operator-credential',
      source: 'bearer',
    });
    return workMap.request(request);
  };
  const saved = await map({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      kind: 'create',
      id: randomUUID(),
      source: { sessionId: last },
      fields: { next: 'Check the tide', owner: 'Me', resume: 'Tomorrow' },
    }),
  });
  const { data } = (await (await map()).json()) as { data: WorkSnapshot };
  return {
    automations: (await automations.request('/agent-schedule/chat')).status,
    'pull requests': (await pullRequests.request('/chat')).status,
    'save on the Work map': saved.status,
    'on the Work map': data.items.flatMap(({ chats }) =>
      chats.map(({ state }) => state),
    ),
  };
}

test.each([
  ['the person whose chat it is', [ANNA], ANNA, true],
  ['somebody else', [ANNA], BEN, false],
  ['who began it, when somebody else went on', [ANNA, BEN], ANNA, false],
  ['who went on with somebody else’s chat', [ANNA, BEN], BEN, false],
] as const)('%s', async (_who, people, reader, may) => {
  expect(await answers(people, reader)).toEqual(
    may
      ? {
          automations: 200,
          'pull requests': 200,
          'save on the Work map': 200,
          'on the Work map': ['idle'],
        }
      : {
          automations: 404,
          'pull requests': 404,
          'save on the Work map': 409,
          'on the Work map': [],
        },
  );
});

test('the private facts read checks current claim visibility and refuses a release during the liveness read', async () => {
  const { home, store, orchestration } = startedChat([ANNA], false);
  const claims = store.createWorkClaimStore({ maxActivePerClaimant: 10 });
  const claimant = { sessionId: 'chat' };
  const result = claims.claim({
    claimant,
    scope: { kind: 'project', id: 'p' },
    paths: ['private.txt'],
    note: 'unpublished',
    ttlSeconds: 600,
  });
  if (result.kind !== 'claimed') throw new Error('Expected active claim');
  let reader = ANNA;
  const work = bindWorkFollowUp(
    {
      orchestrationEventStore: store,
      orchestrationService: orchestration,
      environmentSecurityService: {
        authorizeCredential: () => true,
        resolveGrantedScope: () => 'orchestration:read orchestration:operate',
      },
      configLoader: { getProjectHomeDir: () => home },
      featurePreviews: {
        bind: () => ({
          select: (is: { enabled: () => boolean }) => is.enabled(),
        }),
      },
      projectService: { listProjects: () => [{ id: 'p', slug: 'demo' }] },
      taskGraphService: {
        workMapCandidates: () => ({
          tasks: [],
          links: [],
          keeps: [],
          dispatches: [],
          chats: [],
        }),
      },
    } as never,
    {
      current: () => true,
      taskReadable: () => true,
      authority: () => as(reader),
      links: { candidates: () => [] } as never,
      resolutions: { read: () => ({}), readHidden: () => ({}) } as never,
    },
  )!;
  const app = createWorkFollowUpRoutes(work);
  const get = () => {
    const request = new Request(
      'http://station.test/?projection=work-facts&projectId=p',
    );
    setRuntimeAuthenticatedRequestPrincipal(request, {
      kind: 'credential',
      credential: 'test-only',
      authority: 'operator-credential',
      source: 'bearer',
    });
    return app.request(request);
  };
  const read = async () => {
    const response = await get();
    expect(response.status).toBe(200);
    return ((await response.json()) as { data: ProjectWorkFacts }).data;
  };
  const own = await read();
  expect(own.claims).toMatchObject([{ claimId: result.claim.claimId }]);
  expect(JSON.stringify(own)).not.toMatch(/private.txt|unpublished/);
  reader = BEN;
  const other = await read();
  expect(other.claims).toEqual([]);
  reader = ANNA;
  const list = orchestration.listSessionReadModel.bind(orchestration);
  const spy = vi
    .spyOn(orchestration, 'listSessionReadModel')
    .mockImplementationOnce(async (...args) => {
      claims.release(result.claim.claimId, claimant);
      return list(...args);
    });
  expect((await get()).status).toBe(409);
  expect(spy).toHaveBeenCalledOnce();
  spy.mockRestore();
  expect((await read()).revision).toBe(other.revision);
});

test('the personal Work map binding reads the active profile without inspecting a Session or Project', async () => {
  const { home, store, orchestration } = startedChat([ANNA]);
  const read = async (distributionProfile?: 'minimal') => {
    const work = bindWorkFollowUp(
      {
        appConfig: { distributionProfile },
        orchestrationEventStore: store,
        orchestrationService: orchestration,
        configLoader: { getProjectHomeDir: () => home },
        featurePreviews: {
          bind: () => ({
            select: (is: { enabled: () => boolean }) => is.enabled(),
          }),
        },
      } as never,
      {
        current: () => true,
        taskReadable: () => false,
        authority: () => as(ANNA),
        links: new ConversationPullRequestLinkStore(home),
        resolutions: {} as never,
      },
    );
    if (!work) throw new Error('Missing personal Work map');
    const request = new Request(
      'http://station.test/?projection=review-selection',
    );
    setRuntimeAuthenticatedRequestPrincipal(request, {
      kind: 'credential',
      credential: 'test-only',
      authority: 'operator-credential',
      source: 'bearer',
    });
    const response = await createWorkFollowUpRoutes(work).request(request);
    expect(response.status).toBe(200);
    return response.json();
  };
  expect(await read()).toMatchObject({
    success: true,
    data: { question: 'What can I unblock?', order: 'downstream-impact' },
  });
  expect(await read('minimal')).toEqual({ success: true, data: null });
});
