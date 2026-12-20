import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  conversationSettleAdmission,
  createConversationWorkStateRoutes,
} from '../../../routes/chat/conversation-work-state.js';
import { ConversationWorkStateStore } from '../conversation-work-state-store.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

/**
 * #6677: who may settle a conversation, and when a settle is refused. The
 * real settle route over the real admission (`conversationSettleAdmission`)
 * and a real OrchestrationService and event store, so each case reads the
 * conversation the way a running Station does. The same admission is wired
 * through `configureRuntimeRoutes` in
 * `runtime-routes-station-control-session-search-rename.test.ts`.
 */

const OWNER = 'owner';
const OTHER = 'someone-else';
const AT = '2026-11-01T00:00:00Z';

// Registered before the shutdown hook, so it runs after it (hooks unwind).
const makeTempDir = trackTempDirs();
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});

async function station() {
  const home = makeTempDir('station-settle-admission-');
  const events = new EventStore(join(home, 'events.sqlite'));
  // The registered engine is `claude`; any other provider has no adapter.
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
    eventBus: new EventBus(),
    eventStore: events,
    readCurrentEnvironmentId: async () => 'current-environment',
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  cleanup.push(async () => {
    await service.shutdown();
    events.close();
  });
  service.initialize();
  // Before this settles, attachment is unknown and every request reads as
  // answerable; the cases below are about what is known.
  await awaitSessionAttachmentSettled(service);
  const app = new Hono().route(
    '/',
    createConversationWorkStateRoutes({
      store: new ConversationWorkStateStore(home),
      preview: { select: (branches) => branches.enabled() },
      authorityFor: (request) =>
        sessionReadAuthorityFromRequest(
          request.headers.get('x-person') ?? OWNER,
          undefined,
          undefined,
        ),
      isOwnerDevice: () => false,
      ...conversationSettleAdmission(service),
      canReadSession: (id, authority) =>
        service.canUserReadSession(id, authority),
      current: () => true,
    }),
  );
  const put = async (id: string, settled: boolean, person = OWNER) => {
    const response = await app.request(`/${id}/work-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-person': person },
      body: JSON.stringify({ settled }),
    });
    return { status: response.status, body: await response.json() };
  };
  /** What the person's own inbox read says is settled. */
  const settledFor = async (person = OWNER) => {
    const response = await app.request('/work-state', {
      headers: { 'x-person': person },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { settled: Record<string, string> };
    };
    return Object.keys(body.data.settled);
  };
  return { events, service, put, settledFor };
}

type Station = Awaited<ReturnType<typeof station>>;

function session(
  { events }: Station,
  threadId: string,
  options: {
    provider?: string;
    agentSlug?: string;
    status?: 'ready' | 'closed';
    userId?: string;
  } = {},
) {
  const provider = options.provider ?? 'claude';
  events.upsertSession({
    threadId,
    provider,
    status: options.status ?? 'ready',
    createdAt: AT,
    updatedAt: AT,
  });
  events.appendEvent({
    eventId: `${threadId}:started`,
    threadId,
    sessionId: threadId,
    provider,
    method: 'session.started',
    createdAt: AT,
    metadata: {
      userId: options.userId ?? OWNER,
      ...(options.agentSlug ? { agentSlug: options.agentSlug } : {}),
    },
  });
}

/** A turn that opened an approval request and has not ended. */
function openApproval(
  { events }: Station,
  threadId: string,
  provider = 'claude',
) {
  events.appendEvent({
    eventId: `${threadId}:turn`,
    threadId,
    turnId: `${threadId}:turn`,
    provider,
    method: 'turn.started',
    createdAt: AT,
    prompt: 'Deploy it',
  });
  events.appendEvent({
    eventId: `${threadId}:request`,
    threadId,
    turnId: `${threadId}:turn`,
    provider,
    method: 'request.opened',
    createdAt: AT,
    requestId: `${threadId}:approval`,
    requestType: 'approval',
    title: 'Run deploy',
  });
}

const owner = sessionReadAuthorityFromRequest(OWNER, undefined, undefined);

describe('a listed conversation that does not open', () => {
  test('is settled and reopened by the person who can read it', async () => {
    const h = await station();
    // No Agent was recorded for it and its engine has no adapter here.
    session(h, 'orphan', { provider: 'removed-engine', status: 'closed' });

    // The defect's two halves, on this revision: the inbox lists it, and
    // the open point read does not resolve it.
    const listed = await h.service.listConversationHistoryPage(owner, {
      limit: 10,
    });
    expect(listed.items.map((item) => item.id)).toEqual(['orphan']);
    expect(await h.service.resolveConversationOpen('orphan', owner)).toBeNull();

    expect(await h.put('orphan', true)).toEqual({
      status: 200,
      body: { success: true },
    });
    expect(await h.settledFor()).toEqual(['orphan']);
    expect((await h.put('orphan', false)).status).toBe(200);
    expect(await h.settledFor()).toEqual([]);
  });

  test('stays not found for another person, and for an id nobody owns', async () => {
    const h = await station();
    session(h, 'orphan', { provider: 'removed-engine', status: 'closed' });

    for (const [id, person] of [
      ['orphan', OTHER],
      ['never-existed', OWNER],
    ] as const) {
      expect(await h.put(id, true, person)).toEqual({
        status: 404,
        body: { success: false, error: 'Conversation not found' },
      });
    }
    expect(await h.settledFor()).toEqual([]);
    expect(await h.settledFor(OTHER)).toEqual([]);
  });

  test('a conversation that opens is still settled through the open resolution', async () => {
    const h = await station();
    session(h, 'bound', { agentSlug: 'claude-agent' });
    expect(
      await h.service.resolveConversationOpen('bound', owner),
    ).toMatchObject({ status: 'resolved' });
    expect((await h.put('bound', true)).status).toBe(200);
    expect(await h.settledFor()).toEqual(['bound']);
  });
});

describe('a conversation that waits on the person', () => {
  test('is not settled while its approval is open, and nothing answers the approval', async () => {
    const h = await station();
    session(h, 'waiting', { agentSlug: 'claude-agent' });
    openApproval(h, 'waiting');
    const before = h.events.listEvents('waiting').length;

    expect(await h.put('waiting', true)).toEqual({
      status: 409,
      body: {
        success: false,
        code: 'conversation_needs_you',
        error:
          'This conversation is waiting on you. Answer or decline its open request, or stop it, then mark it done.',
      },
    });
    expect(await h.settledFor()).toEqual([]);
    // The refusal decided nothing: no event was written, so the request is
    // exactly as open as it was.
    const after = h.events.listEvents('waiting');
    expect(after).toHaveLength(before);
    expect(after.some((event) => event.method === 'request.resolved')).toBe(
      false,
    );
  });

  test('is settled once the person has answered', async () => {
    const h = await station();
    session(h, 'waiting', { agentSlug: 'claude-agent' });
    openApproval(h, 'waiting');
    expect((await h.put('waiting', true)).status).toBe(409);

    // The person's own decision, recorded the way a response is.
    h.events.appendEvent({
      eventId: 'waiting:resolved',
      threadId: 'waiting',
      turnId: 'waiting:turn',
      provider: 'claude',
      method: 'request.resolved',
      createdAt: AT,
      requestId: 'waiting:approval',
      status: 'denied',
    });

    expect((await h.put('waiting', true)).status).toBe(200);
    expect(await h.settledFor()).toEqual(['waiting']);
  });

  test('reopening is never refused', async () => {
    const h = await station();
    session(h, 'waiting', { agentSlug: 'claude-agent' });
    openApproval(h, 'waiting');
    expect(await h.put('waiting', false)).toEqual({
      status: 200,
      body: { success: true },
    });
  });

  test('a request nothing here can answer does not hold the conversation open', async () => {
    const h = await station();
    // The same open approval, on an engine this Station has no adapter for.
    session(h, 'stranded', {
      provider: 'removed-engine',
      agentSlug: 'removed-agent',
    });
    openApproval(h, 'stranded', 'removed-engine');
    const current = await h.service.readCurrentConversationSession(
      'stranded',
      owner,
    );
    // The control: it is the same waiting shape, and only answerability differs.
    expect(current?.session.pendingReview).toBe(true);
    expect(current?.session.answerability).toMatchObject({
      answerable: false,
      qualification: 'provider_absent',
    });

    expect((await h.put('stranded', true)).status).toBe(200);
    expect(await h.settledFor()).toEqual(['stranded']);
  });
});
