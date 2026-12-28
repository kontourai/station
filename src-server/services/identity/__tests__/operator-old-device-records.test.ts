/**
 * Records the owner made from one of their own paired devices are stored
 * under that device's id. The owner now asks as the operator, and every place
 * that compares a stored owner with the person asking must still find those
 * records theirs. Another person's records stay refused, exactly as a record
 * that does not exist.
 *
 * Each row reaches one place through its own entry: the route, the service
 * or the exported function that holds the comparison.
 */
import { DatabaseSync } from 'node:sqlite';
import { PAIRING_SCOPES } from '@kontourai/station-contracts/environment-security';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { prepareChatMemoryCapture } from '../../../knowledge-store/chat-memory-capture.js';
import { createMemoryBriefProvider } from '../../../knowledge-store/memory-brief-provider.js';
import { createAgentConversationTitleRoutes } from '../../../routes/chat/agent-conversation-title.js';
import { createConversationMessageReader } from '../../../routes/chat/conversation-message-reader.js';
import {
  createAgentConversationVersionSource,
  createConversationRoutes,
} from '../../../routes/chat/conversations.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { SessionAuthorization } from '../../orchestration/session-authorization.js';
import {
  createSqliteThreadInboxStore,
  ThreadInboxDelivery,
  type ThreadInboxDeliveryPorts,
} from '../../orchestration/thread-inbox.js';
import { registerOperatorOwnerSource } from '../operator-owner.js';
import { mayUseStoredConversation } from '../principal-kinds.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../principal-resolver.js';

const OPERATOR = LOCAL_OPERATOR_PRINCIPAL_ID;
const OLD_PHONE = 'human:device:old-phone';
const PERSON = 'human:account:alice';

const makeTempDir = trackTempDirs();
const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as never;
const authorityOf = (userId: string) =>
  sessionReadAuthorityFromRequest(userId, undefined, undefined);

beforeEach(() =>
  registerOperatorOwnerSource({
    isOperatorOwned: (id) => id === OLD_PHONE,
    operatorOwnedIds: () => [OPERATOR, OLD_PHONE],
  }),
);
afterEach(() => {
  registerOperatorOwnerSource(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

/**
 * One Agent's chat files: the owner's from an old device, the owner's own
 * newer one, and another person's.
 */
async function chatFiles() {
  const adapter = new FileMemoryAdapter({
    projectHomeDir: makeTempDir('station-old-device-chats-'),
  });
  for (const [id, userId, text] of [
    ['old-conv', OLD_PHONE, 'OLD-PHONE-TRANSCRIPT'],
    ['person-conv', PERSON, 'PERSON-TRANSCRIPT'],
    ['new-conv', OPERATOR, 'OPERATOR-TRANSCRIPT'],
  ] as const) {
    await adapter.createConversation({
      id,
      resourceId: 'default',
      userId,
      title: `${id} title`,
      metadata: {},
    });
    await adapter.addMessage(
      { id: `${id}-m1`, role: 'user', parts: [{ type: 'text', text }] },
      'agent:default',
      id,
    );
    await pause();
  }
  return adapter;
}

/** The conversation routes as runtime wiring builds them, asked by `who`. */
function conversationRoutes(adapter: FileMemoryAdapter, who: () => string) {
  const args: unknown[] = [];
  args[0] = new Map([['default', adapter]]);
  args[1] = logger;
  args[9] = who;
  // Summaries are kept away from the working directory.
  args[17] = {
    read: vi.fn(async () => null),
    write: vi.fn(),
    dismiss: vi.fn(),
    delete: vi.fn(),
  };
  // The owned-conversation routes are open to every caller here.
  args[24] = () => true;
  return createConversationRoutes(
    ...(args as unknown as Parameters<typeof createConversationRoutes>),
  );
}

async function bodyOf(response: Response) {
  return { status: response.status, body: await response.json() };
}

/** A station-control agent of `principal`'s session renames `id`. */
function agentRename(id: string, principal: string) {
  const request = new Request(`http://station.test/${id}/agent-title`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Renamed by the agent' }),
  });
  bindStationControlRequestAuthority(request, {
    kind: 'caller',
    caller: {
      sessionId: 'agent-session',
      assurance: 'delegated-custody',
      principal: {
        id: principal,
        source: 'session-owner',
        elevationEligible: true,
      },
    },
    boundOperator: false,
  });
  return request;
}

function titleRoutes(adapter: FileMemoryAdapter, userId: string) {
  return createAgentConversationTitleRoutes({
    memoryAdapters: new Map([['default', adapter]]),
    authorityFor: () => authorityOf(userId),
    logger,
  });
}

function messageReader(adapter: FileMemoryAdapter, userId: string) {
  return createConversationMessageReader({
    getAdapter: () => adapter,
    authorityFor: () => authorityOf(userId),
    // A runtime-known conversation: only its stored owner reads the store.
    sessionMessageReader: {
      resolveConversationOpen: async () => ({
        conversation: { agentSlug: 'station' },
      }),
      isRuntimeConversation: () => true,
      readSessionMessages: () => [],
    },
    logger,
  });
}

function versionSource(adapter: FileMemoryAdapter, userId: string) {
  // A full first inventory page of newer runtime chats, so a file chat is
  // answered by the point read past the window.
  const runtimeItems = Array.from({ length: 100 }, (_, index) => ({
    id: `runtime-${index}`,
    source: 'runtime' as const,
    agentSlug: 'station',
    title: `Runtime ${index}`,
    createdAt: '2099-01-01T00:00:00.000Z',
    updatedAt: '2099-01-01T00:00:00.000Z',
    messageCount: 1,
    mutable: false,
    answerability: { answerable: true as const },
  }));
  return createAgentConversationVersionSource({
    memoryAdapters: new Map([['default', adapter]]),
    sessionConversationReader: {
      listConversationHistoryPage: async () => ({
        items: runtimeItems as never,
        hasMore: true,
      }),
      readSessionConversation: async () => null,
    } as never,
    authorityFor: () => authorityOf(userId),
    conversationContent: {
      readConversationContentVersions: () => new Map(),
    },
  });
}

function sessionAuthorization(owner: string | undefined) {
  return new SessionAuthorization({
    eventStore: { findSessionOwnerUserId: () => owner } as never,
  });
}

/** The owner at the host, in person, as the auth boundary records them. */
function operatorAtHost() {
  const request = new Request('http://station.test/api/orchestration/chat', {
    method: 'POST',
  });
  setRuntimeAuthenticatedRequestPrincipal(request, {
    kind: 'credential',
    credential: 'operator-credential',
    authority: 'operator-credential',
    source: 'bearer',
  });
  return request;
}

/** A chat-memory capture for the session `chat-1`, whose recorded owner is `owner`. */
function captureFor(owner: string | undefined) {
  const proposeDraft = vi.fn(async () => 'proposal-1');
  const onPending = vi.fn();
  const turn = {
    message: 'Remember: release day = Friday',
    conversationId: 'chat-1',
    onPending,
  };
  const capture = prepareChatMemoryCapture(
    {
      enabled: () => true,
      security: {
        verifyOperatorCredential: () => true,
        authorizeCredential: () => true,
        resolveGrantedScope: () => PAIRING_SCOPES.join(' '),
      },
      chatMemory: { read: () => ({ mode: 'normal' }) } as never,
      manager: {
        ensureRoot: async () => ({ id: 'root' }),
        findRoot: async () => ({ id: 'root' }),
      } as never,
      review: {
        proposeDraft,
        queue: async () => ({
          items: [
            { proposed: { proposalId: 'proposal-1' }, status: 'pending' },
          ],
        }),
      } as never,
      store: {
        conversationForSession: () => undefined,
        readConversationProjectScope: () => ({ projectSlug: null }),
      } as never,
      service: {
        sessionRecordedOwnerId: () => owner,
        sessionDispatchFacts: () => ({
          delegatedChild: false,
          taskBound: false,
        }),
        isCoordinatorForPerson: () => false,
      } as never,
      ownsConversation: () => true,
      standingHome: () => false,
    },
    operatorAtHost(),
    authorityOf(OPERATOR),
    turn,
  );
  return { capture, proposeDraft, onPending, turn };
}

async function runCapture(owner: string | undefined) {
  const { capture, proposeDraft, turn } = captureFor(owner);
  capture?.sending('chat-1', OPERATOR, turn.message);
  await capture?.accepted({
    sessionId: 'chat-1',
    conversationId: 'chat-1',
    providerTurnId: 'turn-1',
  });
  return proposeDraft.mock.calls.length;
}

const PROJECT = { projectId: 'project-1', projectSlug: 'project-one' };

function briefProvider(userId: string) {
  const brief = vi.fn(async () => ({ text: null, entries: [] }));
  const sessionProject = vi.fn(() => PROJECT);
  const provider = createMemoryBriefProvider({
    manager: {
      findRoot: async () => ({
        id: 'root',
        scope: { kind: 'personal' },
        adapterId: 'adapter',
        storeRoot: '/store',
        displayName: 'Personal',
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    } as never,
    review: { brief } as never,
    enabled: () => true,
    authority: () => authorityOf(userId),
    isRequestCurrent: () => true,
    sessionProject,
    mayReadRoot: async () => true,
    guardReadResponse: async (_request, _roots, response) => response,
  });
  return { provider, brief, sessionProject };
}

function inboxDelivery() {
  const db = new DatabaseSync(':memory:');
  const store = createSqliteThreadInboxStore(db);
  const ports = {
    store,
    conversationOf: (id: string) => id,
    currentSessionId: () => 'session-1',
    mayContinue: () => true,
    foldEvents: () => [
      {
        sequence: 1,
        event: {
          eventId: 'turn-1-started',
          threadId: 'session-1',
          provider: 'claude',
          createdAt: '2026-01-01T00:00:00.000Z',
          method: 'turn.started',
          turnId: 'turn-1',
        },
      },
    ],
    headSequence: () => 1,
    coordinatorBusy: () => true,
    steerFidelity: () => 'native' as const,
    inspectDelivery: () => ({ outcome: 'not-received' }),
    start: vi.fn(async () => {
      throw new Error('nothing is placed here');
    }),
    subscribe: () => () => {},
    logger: { warn: vi.fn() },
  } as unknown as ThreadInboxDeliveryPorts;
  const delivery = new ThreadInboxDelivery(ports);
  // Accepted entries are not placed: only the admission is under test.
  delivery.stop();
  return { db, store, delivery };
}

function queue(
  store: ReturnType<typeof createSqliteThreadInboxStore>,
  key: string,
  userId: string,
  extra: { expectedInboxSessionId?: string } = {},
) {
  const result = store.submit({
    conversationId: 'chat-1',
    clientTurnId: key,
    payload: { actor: { userId }, message: 'and then summarize it', ...extra },
    now: 1,
  });
  expect(result.kind).toBe('accepted');
}

/** Promote a queued follow-up `source` to a steer of the running turn. */
function promoteInStore(
  store: ReturnType<typeof createSqliteThreadInboxStore>,
  source: string,
  userId: string,
) {
  return store.submit({
    conversationId: 'chat-1',
    clientTurnId: `promoted-${source}`,
    payload: { actor: { userId }, message: 'and then summarize it' },
    kind: 'steer',
    now: 2,
    expectedHead: 'head',
    readHead: () => 'head',
    promoteKey: source,
  }).kind;
}

function promoteQueued(
  delivery: ThreadInboxDelivery,
  source: string,
  userId: string,
) {
  return delivery
    .promoteQueued(
      {
        conversationId: 'chat-1',
        clientTurnId: `promoted-${source}`,
        payload: { actor: { userId }, message: 'and then summarize it' },
        expectedTurn: delivery.currentSteerTarget('chat-1')!,
      },
      source,
    )
    .then((result) => result.outcome);
}

const TASK = 'task-alpha';

/** This Station's orchestration service, holding one delegated task bound to `boundUserId`. */
function delegatedTaskService(boundUserId: string, exists = true) {
  const delegation = {
    taskId: TASK,
    environmentId: 'environment-current',
    environmentName: 'Current environment',
    targetKind: 'agent',
    targetId: 'reviewer',
  };
  const session = {
    threadId: TASK,
    lifecycleState: 'running',
    eventCount: 2,
    delegation,
  };
  const events = [
    {
      method: 'session.configured',
      metadata: { ...delegation, userId: boundUserId },
    },
    {
      method: 'request.opened',
      requestId: 'request-alpha',
      requestType: 'approval',
      allowedDecisions: approvalDecisions({ includeCancel: true }),
    },
  ];
  const detail = { session, events };
  return {
    listSessionReadModel: vi.fn(async () => (exists ? [session] : [])),
    listPeerDelegationActivity: vi.fn(async () => []),
    readSession: vi.fn(async () => (exists ? detail : null)),
    readCurrentConversationSession: vi.fn(async () => (exists ? detail : null)),
    readSessionEventPage: vi.fn(async () =>
      exists
        ? {
            session,
            events: events.map((event, index) => ({
              sequence: index + 1,
              event,
            })),
            nextSequence: 2,
            hasMore: false,
          }
        : null,
    ),
  };
}

async function delegation() {
  vi.stubEnv('STATION_API_BASE', 'http://station-control.test');
  vi.stubEnv('STATION_INTERNAL_API_TOKEN', 'internal-test-token');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      if (String(input).endsWith('/.well-known/station/v1'))
        return new Response(
          JSON.stringify({ environmentId: 'environment-current' }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      throw new Error(`Unexpected request: ${String(input)}`);
    }),
  );
  return import('../../../tools/station-control-delegation.js');
}

interface Row {
  /** The place the row reaches, as `file: function`. */
  readonly place: string;
  /** A record under the owner's old device id, asked by the operator. */
  readonly ownersOldRecord: () => Promise<void>;
  /** Another person's record: refused like one that does not exist. */
  readonly anotherPersonsRecord: () => Promise<void>;
}

const rows: readonly Row[] = [
  {
    place: 'session-authorization.ts: canChangeSessionForCommand',
    async ownersOldRecord() {
      const authz = sessionAuthorization(OLD_PHONE);
      // The owner's phone with limited access, and the owner in full.
      expect(
        authz.canChangeSessionForCommand('chat-1', OPERATOR, undefined, true),
      ).toBe(true);
      expect(
        authz.canChangeSessionForCommand('chat-1', OPERATOR, undefined, false),
      ).toBe(true);
    },
    async anotherPersonsRecord() {
      const missing = sessionAuthorization(undefined);
      expect(
        missing.canChangeSessionForCommand('chat-1', OPERATOR, undefined, true),
      ).toBe(false);
      // The owner's limited phone never changes another person's chat.
      expect(
        sessionAuthorization(PERSON).canChangeSessionForCommand(
          'chat-1',
          OPERATOR,
          undefined,
          true,
        ),
      ).toBe(false);
      // Another person never changes the owner's old chat.
      expect(
        sessionAuthorization(OLD_PHONE).canChangeSessionForCommand(
          'chat-1',
          PERSON,
          undefined,
          false,
        ),
      ).toBe(false);
      expect(
        missing.canChangeSessionForCommand('chat-1', PERSON, undefined, false),
      ).toBe(false);
    },
  },
  {
    place: 'conversations.ts: ownsStoredConversation',
    async ownersOldRecord() {
      const adapter = await chatFiles();
      const app = conversationRoutes(adapter, () => OPERATOR);
      const deleted = await app.request(
        '/station/conversations/old-conv/owned',
        { method: 'DELETE' },
      );
      expect(await bodyOf(deleted)).toEqual({
        status: 200,
        body: { success: true },
      });
      expect(await adapter.getConversation('old-conv')).toBeNull();
    },
    async anotherPersonsRecord() {
      const adapter = await chatFiles();
      let who = OPERATOR;
      const app = conversationRoutes(adapter, () => who);
      const remove = async (id: string) =>
        bodyOf(
          await app.request(`/station/conversations/${id}/owned`, {
            method: 'DELETE',
          }),
        );
      const missing = await remove('missing-conv');
      expect(missing.status).toBe(404);
      expect(await remove('person-conv')).toEqual(missing);
      who = PERSON;
      const missingForPerson = await remove('missing-conv');
      expect(missingForPerson.status).toBe(404);
      expect(await remove('old-conv')).toEqual(missingForPerson);
      expect(await adapter.getConversation('person-conv')).not.toBeNull();
      expect(await adapter.getConversation('old-conv')).not.toBeNull();
    },
  },
  {
    place: 'conversation-message-reader.ts: stored owner of a runtime chat',
    async ownersOldRecord() {
      const adapter = await chatFiles();
      const read = await messageReader(
        adapter,
        OPERATOR,
      ).readAddressedConversationMessages(
        new Request('http://station.test/'),
        'station',
        'old-conv',
      );
      expect(read?.source).toBe('store');
      expect(JSON.stringify(read?.messages)).toContain('OLD-PHONE-TRANSCRIPT');
    },
    async anotherPersonsRecord() {
      const adapter = await chatFiles();
      const read = (userId: string, id: string) =>
        messageReader(adapter, userId).readAddressedConversationMessages(
          new Request('http://station.test/'),
          'station',
          id,
        );
      const missing = await read(OPERATOR, 'missing-conv');
      expect(missing).toMatchObject({ messages: [], source: 'empty' });
      expect(await read(OPERATOR, 'person-conv')).toEqual(missing);
      expect(await read(PERSON, 'old-conv')).toEqual(
        await read(PERSON, 'missing-conv'),
      );
    },
  },
  {
    place: 'conversations.ts: _listPersonalFileConversationItems',
    async ownersOldRecord() {
      const adapter = await chatFiles();
      const app = conversationRoutes(adapter, () => OPERATOR);
      const page = async (path: string) =>
        (await (await app.request(path)).json()) as {
          data: {
            items: { id: string; source?: string }[];
            hasMore: boolean;
            nextCursor?: string;
          };
        };
      // The file history, a page at a time, newest first.
      const first = await page('/station/conversations?source=store&limit=1');
      expect(first.data).toMatchObject({
        items: [{ id: 'new-conv', source: 'store' }],
        hasMore: true,
      });
      const second = await page(
        `/station/conversations?source=store&limit=1&cursor=${first.data.nextCursor}`,
      );
      expect(second.data).toEqual({
        items: [expect.objectContaining({ id: 'old-conv', source: 'store' })],
        hasMore: false,
      });
      // The combined list.
      const all = await page('/station/conversations');
      expect(all.data.items.map((item) => item.id)).toEqual([
        'new-conv',
        'old-conv',
      ]);
    },
    async anotherPersonsRecord() {
      const adapter = await chatFiles();
      let who = OPERATOR;
      const app = conversationRoutes(adapter, () => who);
      const ids = async (path: string) =>
        (
          (await (await app.request(path)).json()) as {
            data: { items: { id: string }[] };
          }
        ).data.items.map((item) => item.id);
      for (const path of [
        '/station/conversations?source=store',
        '/station/conversations',
      ]) {
        who = OPERATOR;
        expect(await ids(path)).not.toContain('person-conv');
        who = PERSON;
        expect(await ids(path)).toEqual(['person-conv']);
      }
    },
  },
  {
    place: 'conversations.ts: ownedFileConversationVersion',
    async ownersOldRecord() {
      const adapter = await chatFiles();
      const versions = await versionSource(adapter, OPERATOR).latestVersions(
        ['old-conv'],
        new Request('http://station.test/'),
      );
      expect(versions.get('old-conv')).toMatchObject({ space: 'time' });
    },
    async anotherPersonsRecord() {
      const adapter = await chatFiles();
      const request = new Request('http://station.test/');
      const versions = await versionSource(adapter, OPERATOR).latestVersions(
        ['person-conv', 'missing-conv'],
        request,
      );
      expect([...versions.keys()]).toEqual([]);
      const forPerson = await versionSource(adapter, PERSON).latestVersions(
        ['old-conv', 'missing-conv'],
        request,
      );
      expect([...forPerson.keys()]).toEqual([]);
    },
  },
  {
    place: 'chat-memory-capture.ts: recorded session owner',
    async ownersOldRecord() {
      expect(await runCapture(OLD_PHONE)).toBe(1);
    },
    async anotherPersonsRecord() {
      // The harness captures the owner's own chat.
      expect(await runCapture(OPERATOR)).toBe(1);
      expect(await runCapture(PERSON)).toBe(0);
      expect(await runCapture(undefined)).toBe(0);
    },
  },
  {
    place: 'principal-kinds.ts: mayUseStoredConversation',
    async ownersOldRecord() {
      // An agent of the owner's acts only on its owner's conversations.
      expect(mayUseStoredConversation(OLD_PHONE, OPERATOR, true)).toBe(true);
    },
    async anotherPersonsRecord() {
      expect(mayUseStoredConversation(PERSON, OPERATOR, true)).toBe(false);
      expect(mayUseStoredConversation(undefined, OPERATOR, true)).toBe(false);
      expect(mayUseStoredConversation(OLD_PHONE, PERSON, false)).toBe(false);
      expect(mayUseStoredConversation(OLD_PHONE, PERSON, true)).toBe(false);
      expect(mayUseStoredConversation(undefined, PERSON, false)).toBe(false);
    },
  },
  {
    place: 'agent-conversation-title.ts: stored owner of a renamed chat',
    async ownersOldRecord() {
      const adapter = await chatFiles();
      const renamed = await titleRoutes(adapter, OPERATOR).fetch(
        agentRename('old-conv', OPERATOR),
      );
      expect(await bodyOf(renamed)).toMatchObject({
        status: 200,
        body: { data: { title: 'Renamed by the agent' } },
      });
      expect((await adapter.getConversation('old-conv'))?.title).toBe(
        'Renamed by the agent',
      );
    },
    async anotherPersonsRecord() {
      const adapter = await chatFiles();
      const rename = async (id: string, principal: string) =>
        bodyOf(
          await titleRoutes(adapter, principal).fetch(
            agentRename(id, principal),
          ),
        );
      const missing = await rename('missing-conv', OPERATOR);
      expect(missing.status).toBe(404);
      expect(await rename('person-conv', OPERATOR)).toEqual(missing);
      expect(await rename('old-conv', PERSON)).toEqual(
        await rename('missing-conv', PERSON),
      );
      expect((await adapter.getConversation('person-conv'))?.title).toBe(
        'person-conv title',
      );
      expect((await adapter.getConversation('old-conv'))?.title).toBe(
        'old-conv title',
      );
    },
  },
  {
    place: 'memory-brief-provider.ts: readProject',
    async ownersOldRecord() {
      const { provider, brief } = briefProvider(OPERATOR);
      await provider(new Request('http://station.test/chat'), {
        relayOwner: OLD_PHONE,
        conversationId: 'chat-1',
      });
      expect(brief).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.any(Function),
        expect.objectContaining({ sessionProject: PROJECT }),
      );
    },
    async anotherPersonsRecord() {
      const request = new Request('http://station.test/chat');
      const owner = briefProvider(OPERATOR);
      // The relay of the owner's current chat names its Project.
      await owner.provider(request, {
        relayOwner: OPERATOR,
        conversationId: 'chat-1',
      });
      expect(owner.brief).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.any(Function),
        expect.objectContaining({ sessionProject: PROJECT }),
      );
      for (const [userId, relayOwner] of [
        [OPERATOR, PERSON],
        [PERSON, OLD_PHONE],
      ] as const) {
        const asked = briefProvider(userId);
        const unknown = briefProvider(userId);
        const session = { relayOwner, conversationId: 'chat-2' };
        expect(await asked.provider(request, session)).toBeNull();
        expect(
          await unknown.provider(request, { ...session, relayOwner: null }),
        ).toBeNull();
        expect(asked.sessionProject).not.toHaveBeenCalled();
        expect(asked.brief).not.toHaveBeenCalled();
      }
    },
  },
  {
    place: 'thread-inbox.ts: promoting a queued entry in the store',
    async ownersOldRecord() {
      const { db, store } = inboxDelivery();
      try {
        queue(store, 'source', OLD_PHONE);
        expect(promoteInStore(store, 'source', OPERATOR)).toBe('accepted');
      } finally {
        db.close();
      }
    },
    async anotherPersonsRecord() {
      const { db, store } = inboxDelivery();
      try {
        queue(store, 'own', OPERATOR);
        queue(store, 'person', PERSON);
        queue(store, 'old', OLD_PHONE);
        expect(promoteInStore(store, 'own', OPERATOR)).toBe('accepted');
        expect(promoteInStore(store, 'missing', OPERATOR)).toBe('conflict');
        expect(promoteInStore(store, 'person', OPERATOR)).toBe('conflict');
        expect(promoteInStore(store, 'old', PERSON)).toBe('conflict');
      } finally {
        db.close();
      }
    },
  },
  {
    place: 'thread-inbox.ts: promoteQueued',
    async ownersOldRecord() {
      const { db, store, delivery } = inboxDelivery();
      try {
        queue(store, 'source', OLD_PHONE);
        expect(await promoteQueued(delivery, 'source', OPERATOR)).toBe(
          'queued',
        );
      } finally {
        db.close();
      }
    },
    async anotherPersonsRecord() {
      const { db, store, delivery } = inboxDelivery();
      try {
        queue(store, 'own', OPERATOR);
        queue(store, 'person', PERSON);
        queue(store, 'old', OLD_PHONE);
        expect(await promoteQueued(delivery, 'own', OPERATOR)).toBe('queued');
        expect(await promoteQueued(delivery, 'missing', OPERATOR)).toBe(
          'conflict',
        );
        expect(await promoteQueued(delivery, 'person', OPERATOR)).toBe(
          'conflict',
        );
        expect(await promoteQueued(delivery, 'old', PERSON)).toBe('conflict');
      } finally {
        db.close();
      }
    },
  },
  {
    place: 'thread-inbox.ts: keyBindingChanged',
    async ownersOldRecord() {
      const { db, store, delivery } = inboxDelivery();
      try {
        queue(store, 'retry', OLD_PHONE, {
          expectedInboxSessionId: 'session-0',
        });
        expect(delivery.keyBindingChanged('chat-1', 'retry', OPERATOR)).toBe(
          true,
        );
      } finally {
        db.close();
      }
    },
    async anotherPersonsRecord() {
      const { db, store, delivery } = inboxDelivery();
      try {
        for (const [key, userId] of [
          ['own', OPERATOR],
          ['person', PERSON],
          ['old', OLD_PHONE],
        ] as const)
          queue(store, key, userId, { expectedInboxSessionId: 'session-0' });
        expect(delivery.keyBindingChanged('chat-1', 'own', OPERATOR)).toBe(
          true,
        );
        expect(delivery.keyBindingChanged('chat-1', 'missing', OPERATOR)).toBe(
          false,
        );
        expect(delivery.keyBindingChanged('chat-1', 'person', OPERATOR)).toBe(
          false,
        );
        expect(delivery.keyBindingChanged('chat-1', 'old', PERSON)).toBe(false);
      } finally {
        db.close();
      }
    },
  },
  {
    place: 'station-control-delegation.ts: verifyDelegatedTaskListItem',
    async ownersOldRecord() {
      const { listDelegatedTasks } = await delegation();
      const list = await listDelegatedTasks(
        { readAuthority: authorityOf(OPERATOR) },
        delegatedTaskService(OLD_PHONE) as never,
      );
      expect(list.tasks).toMatchObject([{ taskId: TASK }]);
    },
    async anotherPersonsRecord() {
      const { listDelegatedTasks } = await delegation();
      const list = async (userId: string, service: unknown) =>
        (
          await listDelegatedTasks(
            { readAuthority: authorityOf(userId) },
            service as never,
          )
        ).tasks;
      expect(await list(OPERATOR, delegatedTaskService(OPERATOR))).toHaveLength(
        1,
      );
      const missing = await list(OPERATOR, delegatedTaskService(PERSON, false));
      expect(missing).toEqual([]);
      expect(await list(OPERATOR, delegatedTaskService(PERSON))).toEqual(
        missing,
      );
      expect(await list(PERSON, delegatedTaskService(OLD_PHONE))).toEqual(
        missing,
      );
    },
  },
  {
    place: 'station-control-delegation.ts: loadDelegatedTask',
    async ownersOldRecord() {
      const { observeDelegatedTaskEvents } = await delegation();
      const page = await observeDelegatedTaskEvents(
        { taskId: TASK, readAuthority: authorityOf(OPERATOR) },
        delegatedTaskService(OLD_PHONE) as never,
      );
      expect(page.events).toHaveLength(2);
    },
    async anotherPersonsRecord() {
      const { observeDelegatedTaskEvents } = await delegation();
      const events = (userId: string, service: unknown) =>
        observeDelegatedTaskEvents(
          { taskId: TASK, readAuthority: authorityOf(userId) },
          service as never,
        );
      expect(
        (await events(OPERATOR, delegatedTaskService(OPERATOR))).events,
      ).toHaveLength(2);
      await expect(
        events(OPERATOR, delegatedTaskService(PERSON, false)),
      ).rejects.toThrow('Delegated task not found');
      // Refused by the task's binding (a task the service would not even
      // show reads as not found, above).
      await expect(
        events(OPERATOR, delegatedTaskService(PERSON)),
      ).rejects.toThrow('does not match a delegated-task binding');
      await expect(
        events(PERSON, delegatedTaskService(OLD_PHONE)),
      ).rejects.toThrow('does not match a delegated-task binding');
    },
  },
];

describe('the owner’s records made from an old device of theirs', () => {
  const table = rows.map((row) => [row.place, row] as const);

  test.each(table)(
    '%s: a record under the owner’s old device id is the owner’s',
    async (_place, row) => {
      await row.ownersOldRecord();
    },
  );

  test.each(table)(
    '%s: another person’s record stays refused, as one that does not exist',
    async (_place, row) => {
      await row.anotherPersonsRecord();
    },
  );
});
