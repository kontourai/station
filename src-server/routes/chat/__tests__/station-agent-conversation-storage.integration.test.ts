/**
 * #3112 — what a Station-agent conversation stores, and what its conversation
 * read serves, composed from the real pieces:
 *
 * - the REAL `OrchestrationService` over a real `EventStore`, so a failed
 *   turn's successor Session is reserved by the real lineage code;
 * - the REAL `StationAgentAdapter`, whose `/chat` relay is answered by the
 *   REAL `prepareChatRequest` + `streamPrimaryAgentChat` with a REAL
 *   VoltAgent agent writing to a REAL `FileMemoryAdapter`;
 * - the REAL conversation routes reading that same store.
 *
 * Only the language model is a fixture.
 */
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  INTERNAL_SESSION_READ_SCOPE,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { testUsesOwnerIds } from '../../../__test-utils__/station-owner.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { StationAgentAdapter } from '../../../providers/adapters/station-agent-adapter.js';
import { createAgentHooks } from '../../../runtime/agents/agent-hooks.js';
import { VoltAgentFramework } from '../../../runtime/frameworks/voltagent-adapter.js';
import { captureRuntimeConfigurationLease } from '../../../runtime/plugins/runtime-configuration-lease.js';
import type { IAgent } from '../../../runtime/types.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { ApprovalRegistry } from '../../../services/approvals/approval-registry.js';
import { mayGoByNumber } from '../../../services/identity/chat-of-number.js';
import { ACCESS_ENDED_REASON } from '../../../services/orchestration/coding-engine-for-others.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import type { AccessState } from '../../../services/ssh/environment-security-service.js';
import {
  type StationControlCaller,
  stationControlCallerPrincipal,
} from '../../../tools/station-control-shared.js';
import { createChatRoutes } from '../chat.js';
import { streamPrimaryAgentChat } from '../chat-primary-stream.js';
import { prepareChatRequest } from '../chat-request-preparation.js';
import {
  conversationReferenceReadDeps,
  createConversationReferenceReadRoutes,
} from '../conversation-reference-read.js';
import {
  CONVERSATION_READ_MAX_SESSIONS,
  createConversationRoutes,
  createGlobalConversationRoutes,
} from '../conversations.js';

// Created before the suite's hooks so the store closes before its directory goes.
const makeTempDir = trackTempDirs();

const SLUG = 'assistant';
const OWNER = 'owner-user';
// The chats here are the Station owner's, under the id 'owner-user'.
testUsesOwnerIds(OWNER);
const TIMEZONE = '[Timezone: Europe/Berlin]';
const PROJECT_RULES = 'Project rule: answer in one sentence.';

type StoredMessage = {
  role: string;
  parts?: Array<{ type: string; text?: string }>;
};

function textOf(message: StoredMessage): string {
  return (message.parts ?? [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('');
}

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** A model that answers, or fails every call the way an HTTP 500 does. */
function model(mode: { fail: boolean }) {
  return new MockLanguageModelV3({
    doStream: async () => {
      if (mode.fail) throw new Error('Internal Server Error');
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start' as const, id: 'a' },
            { type: 'text-delta' as const, id: 'a', delta: 'An answer.' },
            { type: 'text-end' as const, id: 'a' },
            {
              type: 'finish' as const,
              finishReason: { unified: 'stop' as const, raw: 'stop' },
              usage,
            },
          ] as any,
        }),
      };
    },
  });
}

function chatCtx(memoryAdapter: FileMemoryAdapter) {
  return {
    agentSpecs: new Map(),
    toolNameMapping: new Map(),
    approvalRegistry: {},
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    agentHooksMap: new Map(),
    memoryAdapters: new Map([[SLUG, memoryAdapter]]),
    feedbackService: {
      getRatings: () => [],
      getBehaviorGuidelinesDetailed: () => null,
    },
    knowledgeService: {
      getInjectContext: vi.fn(async () => PROJECT_RULES),
      getRAGContextDetailed: vi.fn(async () => null),
    },
    storageAdapter: { getProject: () => undefined },
    activeAgents: new Map(),
    providerService: {
      resolveProvider: vi.fn(),
      listProviderConnections: () => [],
      getLaunchabilityRevision: () => 0,
    },
    agentStatus: new Map(),
    agentStats: new Map(),
    agentTools: new Map(),
    monitoringEvents: undefined,
    monitoringEmitter: undefined,
    modelCatalog: undefined,
    metricsLog: [] as unknown[],
    getAgentConfigurationRevision: () => 0,
    configLoader: { getLaunchabilityRevision: () => 0 },
    commitAgentConfigurationRead: async (
      _expectedRevision: number,
      operation: () => Promise<unknown>,
    ) => operation(),
  } as any;
}

describe('Station-agent conversation storage (#3112)', () => {
  let tmp: string;
  let memoryAdapter: FileMemoryAdapter;
  let eventStore: EventStore;
  let adapter: StationAgentAdapter;
  let service: OrchestrationService;
  let startService: () => OrchestrationService;
  let accessState: ((personId: string) => AccessState | undefined) | undefined;
  let modelMode: { fail: boolean };
  let languageModel: MockLanguageModelV3;
  let agent: IAgent;

  /** The relay's `/chat`, answered by the real chat pipeline. */
  async function relayChat(init: RequestInit | undefined): Promise<Response> {
    const body = JSON.parse(String(init?.body));
    const ctx = chatCtx(memoryAdapter);
    const app = new Hono();
    app.post('/chat', async (c) => {
      const prepared = await prepareChatRequest({
        ctx,
        slug: SLUG,
        input: body.input,
        options: body.options ?? {},
        projectSlug: body.projectSlug ?? 'proj-1',
      });
      return streamPrimaryAgentChat({
        c,
        ctx,
        slug: SLUG,
        plugin: '',
        input: body.input,
        ...(body.ambientContext ? { ambientContext: body.ambientContext } : {}),
        restOptions: prepared.options,
        injectContext: prepared.injectContext,
        ragContext: prepared.ragContext,
        contextInjection: prepared.contextInjection,
        agent,
        // The relay's turn is its Session's, as `/chat` finds out.
        forSession: true,
        configurationLease: captureRuntimeConfigurationLease(ctx)!,
      } as any);
    });
    return app.request('/chat', { method: 'POST' });
  }

  async function waitForTurnEnd(threadId: string, turns: number) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const detail = await service.readSession(
        threadId,
        INTERNAL_SESSION_READ_SCOPE,
      );
      const ended = (detail?.events ?? []).filter(
        (event) =>
          event.method === 'turn.completed' || event.method === 'runtime.error',
      ).length;
      // The terminal event lands before the adapter's settled status does.
      if (
        ended >= turns &&
        detail?.session.hasActiveTurn !== true &&
        detail?.session.status !== 'running'
      )
        return detail!;
      if (Date.now() > deadline)
        throw new Error(`turn on ${threadId} never ended`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async function startSession(
    threadId: string,
    conversationId: string,
    owner = OWNER,
  ) {
    const started = await service.sessionCommands.execute(
      {
        type: 'start-session',
        input: {
          threadId,
          provider: 'station-agent',
          // The start metadata a foreground chat send records.
          metadata: {
            agentId: SLUG,
            agentSlug: SLUG,
            userId: owner,
            conversationId,
          },
        },
      },
      { userId: owner },
    );
    if (started.status !== 'accepted') throw new Error(started.message);
  }

  async function send(
    threadId: string,
    text: string,
    turns: number,
    owner = OWNER,
  ) {
    await service.dispatch(
      {
        type: 'sendTurn',
        input: { threadId, input: text, ambientContext: TIMEZONE },
      },
      { userId: owner },
    );
    return waitForTurnEnd(threadId, turns);
  }

  const quietLogger = () =>
    ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) as any;

  function agentRoutes() {
    return createConversationRoutes(
      new Map([[SLUG, memoryAdapter]]) as any,
      quietLogger(),
      new Map(),
      new Map(),
      { loadAgent: async () => ({ model: 'mock-model-id' }) } as any,
      { defaultModel: 'mock-model-id' } as any,
      undefined,
      undefined,
      service as any,
      () => OWNER,
    );
  }

  function globalRoutes() {
    return createGlobalConversationRoutes(
      new Map([[SLUG, memoryAdapter]]) as any,
      { getConversation: () => null },
      quietLogger(),
      undefined,
      service as any,
      () => OWNER,
    );
  }

  /**
   * The production composition of the referenced-conversation read. With a
   * `caller`, each request carries the station-control authority the guard
   * binds for a tool call, so its reads are scoped to that principal.
   */
  function referenceReadRoutes(caller?: StationControlCaller) {
    const routes = createConversationReferenceReadRoutes(
      conversationReferenceReadDeps({
        memoryAdapters: new Map([[SLUG, memoryAdapter]]) as any,
        sessions: service,
        eventStore,
        deviceKind: () => undefined,
        authorityFor: () =>
          sessionReadAuthorityFromRequest(OWNER, undefined, undefined),
        logger: quietLogger(),
      }),
    );
    if (!caller) return routes;
    const host = new Hono();
    host.use('*', async (c, next) => {
      bindStationControlRequestAuthority(c.req.raw, {
        kind: 'caller',
        caller,
        boundOperator: caller.assurance === 'bound',
      });
      await next();
    });
    host.route('/', routes);
    return host;
  }

  async function readJson<T>(app: Hono, path: string): Promise<T> {
    const response = await app.request(path);
    expect(response.status, path).toBe(200);
    return ((await response.json()) as { data: T }).data;
  }

  /** A conversation whose second turn ran in a successor Session. */
  async function failTwice(conversationId: string) {
    modelMode.fail = true;
    await startSession(conversationId, conversationId);
    const failed = await send(conversationId, 'First try', 1);
    expect(failed.session.status).toBe('error');
    // The follow-up resolves the way every conversation send does: the
    // failed binding cannot take another turn, so the real lineage code
    // reserves a successor Session beneath the same conversation.
    const continuation = await service.resolveConversationContinuation(
      conversationId,
      INTERNAL_SESSION_READ_SCOPE,
      { provider: 'station-agent' },
    );
    expect(continuation.startRequired).toBe(true);
    expect(continuation.sessionId).not.toBe(conversationId);
    expect(eventStore.conversationSessions(conversationId)).toHaveLength(2);
    await startSession(continuation.sessionId, conversationId);
    await send(continuation.sessionId, 'Second try', 1);
    return continuation.sessionId;
  }

  async function readMessages(conversationId: string) {
    const routes = createConversationRoutes(
      new Map([[SLUG, memoryAdapter]]) as any,
      { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      service as any,
      () => OWNER,
    );
    const response = await routes.request(
      `/${SLUG}/conversations/${encodeURIComponent(conversationId)}/messages`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: StoredMessage[] };
    return body.data;
  }

  beforeEach(async () => {
    tmp = makeTempDir('station-agent-storage-');
    memoryAdapter = new FileMemoryAdapter({ projectHomeDir: tmp });
    eventStore = new EventStore(join(tmp, 'orchestration.sqlite'));
    const eventBus = new EventBus();
    modelMode = { fail: false };
    languageModel = model(modelMode);
    agent = await new VoltAgentFramework().createTempAgent({
      purpose: 'agent-run',
      agentId: SLUG,
      name: SLUG,
      instructions: 'Answer briefly.',
      model: languageModel,
      memoryAdapter: memoryAdapter as any,
      // The real lifecycle hooks: they record each turn's usage on the
      // conversation record the turn ran under.
      hooks: createAgentHooks({
        spec: { name: SLUG, prompt: 'Answer briefly.' },
        appConfig: { defaultModel: 'mock-model-id' },
        configLoader: { loadAgent: async () => ({ model: 'mock-model-id' }) },
        agentFixedTokens: new Map(),
        memoryAdapters: new Map([[SLUG, memoryAdapter]]),
        toolNameMapping: new Map(),
        logger: quietLogger(),
      } as any),
    });
    adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:1',
      hasAgent: (id: string) => id === SLUG,
      fetch: vi.fn(async (_url: unknown, init?: RequestInit) =>
        relayChat(init),
      ) as unknown as typeof fetch,
      approvalRegistry: new ApprovalRegistry(
        { info: vi.fn(), warn: vi.fn() },
        { eventBus },
      ),
      eventBus,
    });
    accessState = undefined;
    startService = () =>
      new OrchestrationService({
        adapterRegistry: {
          register() {},
          get: (provider) =>
            provider === 'station-agent' ? adapter : undefined,
          list: () => [adapter],
        },
        eventBus,
        eventStore,
        logger: { debug: vi.fn(), warn: vi.fn() },
        accessState: (personId) => accessState?.(personId),
        // This Agent has no tools, so people other than the owner may use it.
        agentReachesComputer: () => false,
        chatOfNumber: (conversationId, personId) =>
          mayGoByNumber(memoryAdapter, conversationId, personId),
      });
    service = startService();
  });

  afterEach(async () => {
    await adapter.stopAll().catch(() => undefined);
    eventStore.close();
  });

  test('the stored user turn is the typed text while the model still receives its context', async () => {
    await startSession('conv-typed', 'conv-typed');
    await send('conv-typed', 'What is the plan?', 1);

    const stored = (await memoryAdapter.getMessages(
      OWNER,
      'conv-typed',
    )) as StoredMessage[];
    expect(stored.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(textOf(stored[0]!)).toBe('What is the plan?');

    // The context is not lost: the model-facing prompt still carries the
    // ambient line and the project rules ahead of the typed text.
    const prompt = JSON.stringify(languageModel.doStreamCalls[0]?.prompt);
    expect(prompt).toContain(TIMEZONE);
    expect(prompt).toContain(PROJECT_RULES);
    expect(prompt).toContain('What is the plan?');

    // The conversation title is drawn from the typed text, too.
    const conversation = await memoryAdapter.getConversation('conv-typed');
    expect(conversation?.title ?? '').not.toContain('[Timezone:');
  });

  test('a room delegation persists the human title while the model receives the brief', async () => {
    const title = 'How do we persist user preferences today?';
    const started = await service.sessionCommands.execute(
      {
        type: 'start-session',
        input: {
          threadId: 'conv-room-title',
          provider: 'station-agent',
          metadata: {
            agentId: SLUG,
            agentSlug: SLUG,
            userId: OWNER,
            conversationId: 'conv-room-title',
            delegationTitle: title,
          },
        },
      },
      { userId: OWNER },
    );
    expect(started.status).toBe('accepted');
    await send(
      'conv-room-title',
      `${title}\n\n---\n# Task brief: Settings\nPrivate plan details`,
      1,
    );
    expect(
      (await memoryAdapter.getConversation('conv-room-title'))?.title,
    ).toBe(title);
    expect(JSON.stringify(languageModel.doStreamCalls[0]?.prompt)).toContain(
      'Private plan details',
    );
  });

  test('a turn sent after a failed turn is in the conversation read, with its failure marker, in order', async () => {
    await failTwice('conv-failed');

    const messages = await readMessages('conv-failed');
    // Each failed turn reads as exactly its prompt and its failure marker,
    // the successor's after the root's: no second copy of the prompt, no
    // empty assistant reply, no context.
    const marker = expect.stringMatching(/^\[SYSTEM_EVENT\] \[CHAT_ERROR\] /);
    expect(
      messages.map((message) => ({
        role: message.role,
        text: textOf(message),
      })),
    ).toEqual([
      { role: 'user', text: 'First try' },
      { role: 'user', text: marker },
      { role: 'user', text: 'Second try' },
      { role: 'user', text: marker },
    ]);
  });

  test('the referenced-conversation read covers the lineage, addressed by either Session', async () => {
    const successor = await failTwice('conv-referenced');
    for (const id of ['conv-referenced', successor]) {
      const read = await readJson<{
        conversationId: string;
        messages: Array<{ text: string }>;
      }>(referenceReadRoutes(), `/${encodeURIComponent(id)}/read`);
      expect(read.conversationId, id).toBe('conv-referenced');
      expect(
        read.messages.map((message) => message.text),
        id,
      ).toEqual([
        'First try',
        expect.stringMatching(/^\[SYSTEM_EVENT\] \[CHAT_ERROR\] /),
        'Second try',
        expect.stringMatching(/^\[SYSTEM_EVENT\] \[CHAT_ERROR\] /),
      ]);
    }
  });

  test('a successor Session is not listed or found as a conversation of its own', async () => {
    const successor = await failTwice('conv-listed');
    // The successor's turn really is stored under its own id.
    expect(
      (await memoryAdapter.getMessages(OWNER, successor)).length,
    ).toBeGreaterThan(0);

    const agentList = await readJson<{ items: Array<{ id: string }> }>(
      agentRoutes(),
      `/${SLUG}/conversations`,
    );
    expect(agentList.items.map((item) => item.id)).toEqual(['conv-listed']);

    const inventory = await readJson<{ items: Array<{ id: string }> }>(
      globalRoutes(),
      '/',
    );
    expect(inventory.items.map((item) => item.id)).toEqual(['conv-listed']);

    const hits = await readJson<Array<{ conversationId: string }>>(
      globalRoutes(),
      '/search?query=Second%20try',
    );
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit.conversationId).toBe('conv-listed');
  });

  test('a conversation with a successor Session is read-only to the file-store delete, root and successor alike', async () => {
    const successor = await failTwice('conv-deleted');
    for (const id of ['conv-deleted', successor]) {
      const response = await agentRoutes().request(
        `/${SLUG}/conversations/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
      expect(response.status, id).toBe(409);
    }
    // Nothing was removed, so the conversation still reads whole.
    expect(await memoryAdapter.getConversation('conv-deleted')).not.toBeNull();
    expect(await memoryAdapter.getConversation(successor)).not.toBeNull();
    expect(await readMessages('conv-deleted')).toHaveLength(4);
  });

  test('the conversation stats count every Session in its lineage', async () => {
    await startSession('conv-stats', 'conv-stats');
    await send('conv-stats', 'Answered first', 1);
    modelMode.fail = true;
    const failed = await send('conv-stats', 'Fails', 2);
    expect(failed.session.status).toBe('error');
    modelMode.fail = false;
    const continuation = await service.resolveConversationContinuation(
      'conv-stats',
      INTERNAL_SESSION_READ_SCOPE,
      { provider: 'station-agent' },
    );
    expect(continuation.startRequired).toBe(true);
    await startSession(continuation.sessionId, 'conv-stats');
    await send(continuation.sessionId, 'Answered after', 1);

    // Each answered turn's usage is on the record its Session ran under.
    const recordTurns = async (id: string) =>
      (
        (await memoryAdapter.getConversation(id))?.metadata as
          | { stats?: { turns?: number } }
          | undefined
      )?.stats?.turns;
    expect(await recordTurns('conv-stats')).toBe(1);
    expect(await recordTurns(continuation.sessionId)).toBe(1);

    const stats = await readJson<{
      turns: number;
      inputTokens?: number;
      outputTokens?: number;
    }>(agentRoutes(), `/${SLUG}/conversations/conv-stats/stats`);
    expect(stats).toMatchObject({ turns: 2, inputTokens: 2, outputTokens: 2 });

    // An engine with no store record has its stats folded from runtime
    // events; that fold covers the lineage the same way.
    const perSession = [
      service.readSessionUsage('conv-stats', INTERNAL_SESSION_READ_SCOPE),
      service.readSessionUsage(
        continuation.sessionId,
        INTERNAL_SESSION_READ_SCOPE,
      ),
    ];
    expect(perSession[1]!.turns).toBeGreaterThan(0);
    expect(
      service.readConversationUsage('conv-stats', INTERNAL_SESSION_READ_SCOPE)
        .turns,
    ).toBe(perSession[0]!.turns + perSession[1]!.turns);
  });

  test('a conversation read refuses a lineage longer than its bound instead of truncating it', async () => {
    // Pinned beside the constant it bounds: a change to either is deliberate.
    expect(CONVERSATION_READ_MAX_SESSIONS).toBe(64);
    await startSession('conv-long', 'conv-long');
    let predecessor = 'conv-long';
    const reserveTo = (count: number) => {
      while (eventStore.conversationSessions('conv-long').length < count) {
        predecessor = eventStore.reserveNextConversationSession({
          conversationId: 'conv-long',
          predecessorSessionId: predecessor,
          proposedSessionId: `conv-long:session:${crypto.randomUUID()}`,
          createdAt: new Date().toISOString(),
        }).lineage.sessionId;
      }
    };
    const get = (path: string) =>
      agentRoutes().request(`/${SLUG}/conversations/conv-long/${path}`);

    reserveTo(CONVERSATION_READ_MAX_SESSIONS);
    expect((await get('messages')).status).toBe(200);
    // Within the bound the read proceeds; an empty conversation then reads
    // as not found to a person's request.
    expect(
      (await referenceReadRoutes().request('/conv-long/read')).status,
    ).toBe(404);
    expect((await get('stats')).status).toBe(200);

    reserveTo(CONVERSATION_READ_MAX_SESSIONS + 1);
    const referenced = await referenceReadRoutes().request('/conv-long/read');
    expect(referenced.status).toBe(422);
    expect(await referenced.json()).toMatchObject({
      code: 'conversation_lineage_too_long',
    });
    for (const path of ['messages', 'stats', 'export']) {
      const response = await get(path);
      expect(response.status, path).toBe(422);
      expect(await response.json(), path).toMatchObject({
        success: false,
        code: 'conversation_lineage_too_long',
      });
    }
  });

  test('the direct chat route stamps new file ownership without adopting legacy records', async () => {
    modelMode.fail = false;
    const ctx = chatCtx(memoryAdapter);
    ctx.activeAgents.set('default', agent);
    ctx.memoryAdapters.set('default', memoryAdapter);
    const app = createChatRoutes({
      ...ctx,
      fileConversationOwnerId: () => OWNER,
      orchestrationEventStore: eventStore,
    });
    const send = (conversationId?: string) =>
      app.request('/station/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          input: 'A direct chat with a canonical owner',
          options: { conversationId, userId: 'body-supplied-owner' },
        }),
      });

    const created = await send();
    const createdBody = await created.text();
    expect(created.status, createdBody).toBe(200);
    expect(createdBody).toContain('An answer.');
    const owned = await memoryAdapter.getConversationsByUserId(OWNER);
    expect(owned).toHaveLength(1);
    expect(owned[0]?.resourceId).toBe('default');
    expect(createdBody).toContain(
      `"conversationId":${JSON.stringify(owned[0]?.id)}`,
    );
    expect(
      await memoryAdapter.getConversationsByUserId('body-supplied-owner'),
    ).toEqual([]);

    await memoryAdapter.createConversation({
      id: 'legacy-owner-record',
      resourceId: SLUG,
      userId: 'old-os-alias',
      title: 'Existing chat',
      metadata: {},
    });
    const continued = await send('legacy-owner-record');
    expect(continued.status).toBe(200);
    expect(await continued.text()).toContain('An answer.');
    expect(
      await memoryAdapter.getConversation('legacy-owner-record'),
    ).toMatchObject({
      userId: 'old-os-alias',
    });
  });

  describe('a chat kept in files, which no Session is known of', () => {
    const MAYA = 'human:tailscale-serve:maya@example.test';
    const BOB = 'human:tailscale-serve:bob@example.test';
    const STATION = 'station:connected-1';
    const WORDS = 'Kingfisher is what was said before';
    const folderOf = (agentKey: string) =>
      join(tmp, 'agents', agentKey, 'memory');
    const recordOf = (agentKey = SLUG) =>
      join(folderOf(agentKey), 'conversations', 'stored-chat.json');
    /** As the released version writes one. */
    function storedChat(userId: string, agentKey = SLUG) {
      mkdirSync(join(folderOf(agentKey), 'conversations'), { recursive: true });
      mkdirSync(join(folderOf(agentKey), 'sessions'), { recursive: true });
      const at = '2026-12-01T10:00:00.000Z';
      writeFileSync(
        recordOf(agentKey),
        JSON.stringify(
          {
            id: 'stored-chat',
            resourceId: agentKey,
            userId,
            title: 'The plan',
            metadata: { titleSource: 'prompt' },
            createdAt: at,
            updatedAt: at,
          },
          null,
          2,
        ),
      );
      const message = {
        id: 'm1',
        role: 'user',
        parts: [{ type: 'text', text: WORDS }],
        metadata: { timestamp: 1 },
      };
      writeFileSync(
        join(folderOf(agentKey), 'sessions', 'stored-chat.ndjson'),
        `${JSON.stringify(message)}\n`,
      );
      memoryAdapter = new FileMemoryAdapter({ projectHomeDir: tmp });
    }
    const files = () =>
      Object.fromEntries(
        readdirSync(join(tmp, 'agents'), {
          recursive: true,
          withFileTypes: true,
        })
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name))
          .map((path) => [path, readFileSync(path, 'utf8')]),
      );
    const modelRead = () =>
      JSON.stringify(languageModel.doStreamCalls.map(({ prompt }) => prompt));

    const kinds: Array<[string, () => void]> = [
      ['whole', () => storedChat(MAYA)],
      ['whole, under another Agent', () => storedChat(MAYA, 'another-agent')],
      [
        'its record is gone',
        () => {
          storedChat(MAYA);
          rmSync(recordOf());
        },
      ],
      [
        'its record is cut off',
        () => {
          storedChat(MAYA);
          writeFileSync(recordOf(), '{"id":"stored-ch');
        },
      ],
    ];
    test.each(
      kinds.flatMap(([kind, make]) =>
        [BOB, STATION].map((who) => [kind, who, make] as const),
      ),
    )('%s: %s starts no Session under its number', async (_kind, who, make) => {
      make();
      const before = files();
      await expect(
        startSession('stored-chat', 'stored-chat', who),
      ).rejects.toThrow('The requested conversation is unavailable.');
      // Neither as the conversation a new Session belongs to.
      const another = await service.startSessionInternal(
        {
          type: 'start-session',
          input: {
            threadId: 'another-session',
            provider: 'station-agent',
            metadata: { agentId: SLUG, agentSlug: SLUG, userId: who },
          },
        },
        { userId: who },
        {
          commandId: 'another',
          conversationIdentity: {
            conversationId: 'stored-chat',
            environmentId: 'this-station',
          },
        },
      );
      expect(another).toMatchObject({
        status: 'rejected',
        message: 'The requested conversation is unavailable.',
      });
      expect(languageModel.doStreamCalls).toEqual([]);
      expect(files()).toEqual(before);
      // Nor is the number taken now, which would shut its person out.
      for (const id of ['stored-chat', 'another-session']) {
        expect(eventStore.readSessionByThread(id)).toBeUndefined();
        expect(eventStore.findSessionOwnerUserId(id)).toBeUndefined();
      }
      expect(eventStore.conversationSessions('stored-chat')).toEqual([]);
    });

    test('whoever’s access has ended hears that, and nothing about the number', async () => {
      storedChat(MAYA);
      const REMOVED = 'human:device:a-removed-phone';
      accessState = (personId) => (personId === REMOVED ? 'ended' : undefined);
      const asked = vi.spyOn(FileMemoryAdapter.prototype, 'chatsOfNumber');
      for (const number of ['stored-chat', 'a-free-number'])
        await expect(startSession(number, number, REMOVED)).rejects.toThrow(
          ACCESS_ENDED_REASON,
        );
      expect(asked).not.toHaveBeenCalled();
      asked.mockRestore();
    });

    test.each([MAYA, STATION])(
      '%s goes on in their own in a Session, also after a restart',
      async (who) => {
        storedChat(who);
        await startSession('stored-chat', 'stored-chat', who);
        await send('stored-chat', 'And now?', 1, who);
        expect(modelRead()).toContain(WORDS);
        service = startService();
        memoryAdapter = new FileMemoryAdapter({ projectHomeDir: tmp });
        await send('stored-chat', 'And then?', 2, who);
        expect(
          (await memoryAdapter.getConversation('stored-chat'))?.userId,
        ).toBe(who);
        expect(
          (await memoryAdapter.getMessages(who, 'stored-chat')).map((message) =>
            textOf(message as StoredMessage),
          ),
        ).toEqual([WORDS, 'And now?', 'An answer.', 'And then?', 'An answer.']);
      },
    );

    test.each(['host-account', 'agent:writer', OWNER])(
      'one stored for %s, before there were people, is the owner’s to go on in and nobody else’s',
      async (recorded) => {
        storedChat(recorded);
        for (const who of [MAYA, BOB, STATION])
          await expect(
            startSession('stored-chat', 'stored-chat', who),
          ).rejects.toThrow('The requested conversation is unavailable.');
        await startSession('stored-chat', 'stored-chat', OWNER);
        await send('stored-chat', 'And now?', 1);
        expect(modelRead()).toContain(WORDS);
        expect(
          (await memoryAdapter.getConversation('stored-chat'))?.userId,
        ).toBe(recorded);
      },
    );

    test('the owner goes on in a damaged one of nobody’s; the broken record is kept', async () => {
      storedChat('host-account');
      writeFileSync(recordOf(), '{"id":"stored-ch');
      await startSession('stored-chat', 'stored-chat', OWNER);
      await send('stored-chat', 'And now?', 1);
      expect(modelRead()).toContain(WORDS);
      expect(readFileSync(`${recordOf()}.unreadable`, 'utf8')).toBe(
        '{"id":"stored-ch',
      );
    });

    test('the owner goes on in no damaged one that names somebody else', async () => {
      storedChat(MAYA);
      writeFileSync(recordOf(), readFileSync(recordOf(), 'utf8').slice(0, -9));
      const before = files();
      await expect(
        startSession('stored-chat', 'stored-chat', OWNER),
      ).rejects.toThrow('The requested conversation is unavailable.');
      expect(files()).toEqual(before);
    });

    test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'while another Agent’s folder can’t be opened, the owner starts chats and nobody takes what lies in it',
      async () => {
        storedChat(MAYA, 'another-agent');
        const closed = join(tmp, 'agents', 'another-agent');
        chmodSync(closed, 0o000);
        try {
          await expect(
            startSession('stored-chat', 'stored-chat', BOB),
          ).rejects.toThrow('The requested conversation is unavailable.');
          for (const id of ['new-chat', 'a-number-they-chose']) {
            await startSession(id, id, OWNER);
            const turn = await send(id, 'Hello', 1);
            expect(turn.events.map(({ method }) => method)).toContain(
              'turn.completed',
            );
          }
        } finally {
          chmodSync(closed, 0o700);
        }
        // Put right, it is Maya's as before.
        await expect(
          startSession('stored-chat', 'stored-chat', BOB),
        ).rejects.toThrow('The requested conversation is unavailable.');
        await startSession('stored-chat', 'stored-chat', MAYA);
      },
    );

    test('a Session from before that rule gets none of the words, and adds none', async () => {
      // Its number was free as it started.
      await startSession('stored-chat', 'stored-chat', BOB);
      storedChat(MAYA);
      const before = files();
      const turn = await send('stored-chat', 'What was said?', 1, BOB);
      expect(turn.events.map(({ method }) => method)).toContain(
        'runtime.error',
      );
      expect(languageModel.doStreamCalls).toEqual([]);
      expect(files()).toEqual(before);
      expect(JSON.stringify(turn.events)).not.toMatch(/Kingfisher|maya|plan/);
    });

    test('a new chat under a number its person chose is theirs from the first message', async () => {
      const ctx = chatCtx(memoryAdapter);
      ctx.activeAgents.set(SLUG, agent);
      const app = createChatRoutes({
        ...ctx,
        orchestrationEventStore: eventStore,
        fileConversationOwnerId: () => MAYA,
      });
      const say = async (input: string) => {
        const response = await app.request(`/${SLUG}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            input,
            options: { conversationId: 'chosen-number' },
          }),
        });
        expect(response.status).toBe(200);
        await response.text();
      };
      await say('Hello');
      expect(
        (await memoryAdapter.getConversation('chosen-number'))?.userId,
      ).toBe(MAYA);
      await say('Still me');
      expect(
        (await memoryAdapter.getMessages(MAYA, 'chosen-number')).map(
          (message) => textOf(message as StoredMessage),
        ),
      ).toEqual(['Hello', 'An answer.', 'Still me', 'An answer.']);
    });
  });

  test('a page of conversations is not shortened by successor records it skips', async () => {
    // An older direct chat: a file-store conversation with no Session.
    modelMode.fail = false;
    const direct = await relayChat({
      body: JSON.stringify({
        input: 'A direct chat',
        options: { conversationId: 'conv-direct', userId: OWNER },
      }),
    });
    await direct.text();
    expect(await memoryAdapter.getConversation('conv-direct')).not.toBeNull();
    await failTwice('conv-paged');

    const page = await readJson<{
      items: Array<{ id: string }>;
      hasMore: boolean;
    }>(agentRoutes(), `/${SLUG}/conversations?limit=1`);
    expect(page.items.map((item) => item.id)).toEqual(['conv-paged']);
    // The direct chat is beyond this page, not lost from it.
    expect(page.hasMore).toBe(true);
    const all = await readJson<{ items: Array<{ id: string }> }>(
      agentRoutes(),
      `/${SLUG}/conversations?limit=2`,
    );
    expect(all.items.map((item) => item.id)).toEqual([
      'conv-paged',
      'conv-direct',
    ]);
  });

  test("a principal-scoped read serves only the Sessions its principal owns, a successor's included", async () => {
    // The root is the owner's; the successor ran for someone else, so both
    // its store record and its runtime events are another principal's.
    modelMode.fail = true;
    await startSession('conv-owned', 'conv-owned');
    await send('conv-owned', 'Owner turn', 1);
    const continuation = await service.resolveConversationContinuation(
      'conv-owned',
      INTERNAL_SESSION_READ_SCOPE,
      { provider: 'station-agent' },
    );
    // Stored as such a run leaves it: a coding engine no longer starts for
    // somebody who isn't the owner, so it is written here, not run.
    const successor = continuation.sessionId;
    const at = new Date().toISOString();
    for (const event of [
      {
        eventId: `${successor}:start`,
        method: 'session.started',
        metadata: {
          agentId: SLUG,
          agentSlug: SLUG,
          userId: 'other-user',
          conversationId: 'conv-owned',
        },
      },
      {
        eventId: `${successor}:turn`,
        method: 'turn.started',
        turnId: `${successor}-turn`,
        prompt: 'Other turn',
      },
      {
        eventId: `${successor}:done`,
        method: 'turn.completed',
        turnId: `${successor}-turn`,
      },
    ])
      eventStore.appendEvent({
        provider: 'station-agent',
        threadId: successor,
        sessionId: successor,
        createdAt: at,
        ...event,
      } as never);
    await memoryAdapter.createConversation({
      id: successor,
      resourceId: SLUG,
      userId: 'other-user',
      title: 'Other turn',
      metadata: {},
    });
    await memoryAdapter.addMessage(
      {
        id: `${successor}-message`,
        role: 'user',
        parts: [{ type: 'text', text: 'Other turn' }],
      } as never,
      'other-user',
      successor,
    );
    expect(
      (await memoryAdapter.getConversation(continuation.sessionId))?.userId,
    ).toBe('other-user');
    expect(
      service.readSessionMessages(
        continuation.sessionId,
        INTERNAL_SESSION_READ_SCOPE,
      ).length,
    ).toBeGreaterThan(0);

    // A station-control agent on the owner's own conversation, not a bound
    // operator: its reads are scoped to the owner.
    const caller: StationControlCaller = {
      sessionId: 'conv-owned',
      assurance: 'delegated-custody',
      principal: stationControlCallerPrincipal(OWNER, 'session-owner'),
      conversationId: 'conv-owned',
    };
    const read = await readJson<{
      access: string;
      messages: Array<{ text: string }>;
    }>(referenceReadRoutes(caller), '/conv-owned/read');
    expect(read.access).toBe('own');
    const texts = read.messages.map((message) => message.text);
    expect(texts).toEqual([
      'Owner turn',
      expect.stringMatching(/^\[SYSTEM_EVENT\] \[CHAT_ERROR\] /),
    ]);
    expect(texts.join('\n')).not.toContain('Other turn');
  });
});
