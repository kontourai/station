import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CLIENT_ORIGIN_HEADER } from '@kontourai/station-contracts/client-origin';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { forgetChatsInIndex } from '../../../knowledge-index/forget-chats.js';
import { SqliteVecIndexProvider } from '../../../knowledge-index/sqlite-vec-index-provider.js';
import { CONVERSATION_ROOT_ID } from '../../../knowledge-store/adapters/conversation-store.js';
import type { ProviderAdapterShape } from '../../../providers/adapter-shape.js';
import type { AttachedSessionSource } from '../../../providers/sessions/attached-session-source.js';
import {
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { AttachedSessionFollowService } from '../../../services/orchestration/attached-session-follow-service.js';
import { ChatsLeftInIndex } from '../../../services/orchestration/chats-left-in-index.js';
import type { ConversationDeletionServices } from '../../../services/orchestration/conversation-deletion-ports.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const makeTempDir = trackTempDirs();
const CHAT = 'claude:1790099828990';
const SECOND = `${CHAT}:session:2`;
const OTHER_CHAT = 'claude:1790099829000';
const OWNER = 'human:local:operator';
const SOMEBODY = 'human:local:somebody-else';
const PHONE = 'device:phone-1';
/** Nobody has said yet whose this device is. */
const ASKED = 'human:device:asked';
const AT = '2026-12-23T10:00:00.000Z';
const WORDS = 'the harbour invoice is late';

const surface = (name: string) => ({
  [CLIENT_ORIGIN_HEADER]: `1;${name};9.9.9+abcdef0`,
});
const OPERATOR: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'operator',
  authority: 'operator-credential',
  source: 'bearer',
};
const PEER: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'peer',
  authority: 'device-credential',
  deviceId: 'peer-1',
  deviceKind: 'delegation',
  source: 'bearer',
};
const INTERNAL: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'internal',
  credential: 'internal',
  authority: undefined,
  source: 'bearer',
};

let home: string;
let bus: EventBus;
let store: EventStore;
let service: OrchestrationService;
let app: Hono;
let principal: RuntimeAuthenticatedRequestPrincipal | undefined;
let actor: string;
let operatorStanding: boolean;
let services: ConversationDeletionServices;
let cleared: string[][];
let monitored: string[][];
/** Whether chats from folders in no Project are copied. */
let copying: boolean;
/** Where copies of older data from a failed update would be told of. */
let olderData: 'in-updates' | 'somewhere' | false;
/** Claude Code, only as far as its own copies go. None is connected at first. */
let claude: Partial<ProviderAdapterShape> | undefined;
const foreground = vi.fn();

function seed(
  threadId: string,
  conversationId: string,
  owner = OWNER,
  at = AT,
): void {
  store.upsertSession({
    provider: 'claude',
    threadId,
    status: 'closed',
    createdAt: at,
    updatedAt: at,
    resumeCursor: { claudeSessionId: `engine-${threadId}` },
  });
  store.appendEvent({
    eventId: `${threadId}-start`,
    provider: 'claude',
    threadId,
    method: 'session.started',
    sessionId: threadId,
    createdAt: at,
    metadata: { userId: owner, conversationId },
  });
  store.appendEvent({
    eventId: `${threadId}-turn`,
    provider: 'claude',
    threadId,
    method: 'turn.started',
    turnId: `${threadId}-t1`,
    createdAt: at,
    prompt: `${WORDS} (${threadId})`,
  });
  store.appendEvent({
    eventId: `${threadId}-done`,
    provider: 'claude',
    threadId,
    method: 'turn.completed',
    turnId: `${threadId}-t1`,
    createdAt: at,
  });
}

/** Takes away the row of a Session and its place in the chat list. */
function withoutRow(...threadIds: string[]): void {
  const db = new DatabaseSync(join(home, 'orchestration.sqlite'), {
    enableForeignKeyConstraints: false,
  });
  for (const table of [
    'provider_session_state',
    'orchestration_conversation_history',
  ])
    for (const threadId of threadIds)
      db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(threadId);
  db.close();
  for (const threadId of threadIds) {
    expect(store.readSessionByThread(threadId)).toBeUndefined();
    expect(store.listedOwnerOf(threadId)).toBeUndefined();
  }
}

/** Another part of a chat, which somebody else began. */
function partOfSomebody(chat: string, before: string, at: string): string {
  const part = `${chat}:session:3`;
  store.reserveNextConversationSession({
    conversationId: chat,
    predecessorSessionId: before,
    proposedSessionId: part,
    createdAt: at,
  });
  seed(part, chat, SOMEBODY, at);
  return part;
}

/** Whoever asks, the chat stays, and both answers say why. */
async function staysAsNotYours(chat: string): Promise<void> {
  expect(await ask(chat)).toMatchObject({
    status: 200,
    body: { data: { refusal: { code: 'chat_not_yours' } } },
  });
  expect(await remove(chat)).toMatchObject({
    status: 409,
    body: { code: 'chat_not_yours' },
  });
  expect(store.conversationDeletions.read(chat)).toBeUndefined();
}

beforeEach(async () => {
  home = makeTempDir('conversation-delete-routes-');
  store = new EventStore(join(home, 'orchestration.sqlite'));
  principal = OPERATOR;
  actor = OWNER;
  operatorStanding = true;
  cleared = [];
  monitored = [];
  claude = undefined;
  foreground.mockReset();
  bus = new EventBus();
  services = {
    tasks: () => ({ listTasks: () => [] }),
    orbit: () => ({ livesIn: () => undefined }),
    scheduler: () => ({
      listBuiltinJobs: async () => [],
      listRunningRuns: async () => [],
      enableJob: async () => {},
      disableJob: async () => {},
    }),
    notifications: () => ({
      clearForSessions: async (ids) => {
        cleared.push([...ids].sort());
      },
    }),
    workElsewhere: () => () => [],
    marks: () => [],
    sharedAnswers: () => 0,
    separateCopies: async () => [],
    monitoringLog: () => ({
      forget: async (ids) => {
        monitored.push([...ids].sort());
      },
    }),
    conversationOf: (id) =>
      store.conversationForSession(id)?.conversationId ?? id,
    copyingChats: () => copying,
    homeDir: home,
  };
  copying = false;
  olderData = false;
  seed(CHAT, CHAT);
  store.reserveNextConversationSession({
    conversationId: CHAT,
    predecessorSessionId: CHAT,
    proposedSessionId: SECOND,
    createdAt: AT,
  });
  seed(SECOND, CHAT);
  seed(OTHER_CHAT, OTHER_CHAT);
  service = new OrchestrationService({
    adapterRegistry: {
      register() {},
      get: () => claude as ProviderAdapterShape | undefined,
      list: () => [],
    },
    eventBus: bus,
    eventStore: store,
    logger: { debug() {}, warn() {} },
    personalConversationAccess: {
      // Everybody here may read the chats of everybody else.
      canRead: () => true,
      ownerIds: () => undefined,
      ownedByOperator: (owner) => owner === OWNER || owner === PHONE,
      ownerIsAsked: (owner) => owner === ASKED,
    },
  });
  service.initialize();
  await awaitSessionAttachmentSettled(service);
  app = new Hono();
  app.use('*', async (c, next) => {
    if (principal)
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principal);
    await next();
  });
  app.route(
    '/',
    createOrchestrationRoutes(service, {
      eventBus: bus,
      logger: { debug() {} },
      getUserId: () => actor,
      actsAsOperator: () => operatorStanding,
      isConversationDeleted: (id, userId) => service.isDeletedFor(id, userId),
      executeForegroundMessage: foreground,
      olderDataCopies: async () => olderData,
    }),
  );
});
afterEach(async () => {
  await service.shutdown();
  store.close();
});

async function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = surface('web'),
) {
  const response = await app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as {
      data: { outcome: string };
      code?: string;
      error?: string;
    },
  };
}
const remove = (threadId = CHAT, headers?: Record<string, string>) =>
  post('/commands', { type: 'deleteConversation', threadId }, headers);
const listed = async () =>
  (
    await service.listSessionReadModel(
      sessionReadAuthorityFromRequest(OWNER, undefined, undefined),
      { purpose: 'session-list' },
    )
  )
    .map((session) => session.threadId)
    .sort();
const kept = () => {
  expect(store.conversationDeletions.read(CHAT)).toBeUndefined();
  expect(store.conversationSessionIds(CHAT)).toHaveLength(2);
  expect(store.listEvents(CHAT).length).toBeGreaterThan(0);
};

describe('a person deletes a chat in the app', () => {
  test('the whole chat goes, its words leave every file, and the other one stays', async () => {
    service.bindConversationDeletion(services);
    const answer = await remove();
    expect(answer).toMatchObject({
      status: 200,
      body: {
        success: true,
        data: { threadId: CHAT, outcome: 'deleted' },
        receipt: { commandType: 'deleteConversation', status: 'accepted' },
      },
    });
    expect(await listed()).toEqual([OTHER_CHAT]);
    expect(store.listEvents(CHAT)).toEqual([]);
    expect(store.listEvents(SECOND)).toEqual([]);
    expect(cleared).toEqual([[CHAT, SECOND].sort()]);
    expect(monitored).toEqual([[CHAT, SECOND].sort()]);
    const files = readdirSync(home, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(home, entry.name)));
    expect(files.length).toBeGreaterThan(0);
    for (const thread of [CHAT, SECOND])
      expect(
        files.some((file) => file.includes(`${WORDS} (${thread})`)),
        thread,
      ).toBe(false);
    expect(files.some((file) => file.includes(WORDS))).toBe(true);
  });

  test('named by any Session of the chat, and asked for twice, the answer is the same', async () => {
    service.bindConversationDeletion(services);
    expect((await remove(SECOND)).body.data.outcome).toBe('deleted');
    expect(await listed()).toEqual([OTHER_CHAT]);
    expect(await remove(SECOND)).toMatchObject({
      status: 200,
      body: { data: { outcome: 'deleted' } },
    });
    expect((await remove()).body.data.outcome).toBe('deleted');
  });

  test('while its rows still go, no list, search or page shows half of it, and the open devices know', async () => {
    service.bindConversationDeletion(services);
    const devices = new AbortController();
    const stream = await app.request('/events', { signal: devices.signal });
    const reader = stream.body!.getReader();
    let wire = '';
    const until = async (marker: string) => {
      const late = setTimeout(() => devices.abort(), 5_000);
      try {
        while (!wire.includes(marker)) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error(`Never sent: ${marker}`);
          wire += new TextDecoder().decode(chunk.value);
        }
      } finally {
        clearTimeout(late);
      }
    };
    await until('orchestration:caughtUp');
    let goOn = () => {};
    const slices = vi
      .spyOn(store, 'removeConversationInSlices')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            goOn = resolve;
          }),
      );
    const scope = sessionReadAuthorityFromRequest(OWNER, undefined, undefined);
    expect((await app.request(`/sessions/${CHAT}`)).status).toBe(200);

    const answer = remove();
    await until(`event: ${SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED}`);
    await vi.waitFor(() => expect(slices).toHaveBeenCalled());

    // Everything is still in the database, and nobody gets any of it.
    expect(store.listEvents(CHAT).length).toBeGreaterThan(0);
    expect(store.listEvents(SECOND).length).toBeGreaterThan(0);
    expect(await listed()).toEqual([OTHER_CHAT]);
    for (const thread of [CHAT, SECOND]) {
      expect((await app.request(`/sessions/${thread}`)).status).toBe(404);
      expect(service.canUserReadSession(thread, scope)).toBe(false);
    }
    goOn();
    expect((await answer).body.data.outcome).toBe('deleted');
    expect(store.listEvents(CHAT)).toEqual([]);
    devices.abort();
    await reader.cancel().catch(() => {});
  });

  test('asked for from the phone and the computer at once, it goes once and completely', async () => {
    service.bindConversationDeletion(services);
    const answers = await Promise.all([remove(), remove(SECOND)]);
    // The second may hear that it is being deleted already, never a failure.
    for (const { status, body } of answers)
      expect(
        status === 200 ? body.data.outcome : body.code,
        JSON.stringify(body),
      ).toMatch(/^(deleted|finishing|chat_busy)$/);
    expect(answers.map(({ status }) => status)).toContain(200);
    expect(store.conversationDeletions.read(CHAT)).toMatchObject({
      state: 'complete',
      stepsLeft: [],
    });
    expect(cleared).toEqual([[CHAT, SECOND].sort()]);
    expect(store.listEvents(CHAT)).toEqual([]);
    expect(await listed()).toEqual([OTHER_CHAT]);
    // Asked for once more, it is simply gone.
    expect((await remove()).body.data.outcome).toBe('deleted');
  });

  test('a message that arrives for it later is refused for good and starts nothing', async () => {
    service.bindConversationDeletion(services);
    await remove();
    const send = await post('/chat', {
      message: 'Written on the train',
      conversationId: CHAT,
      clientTurnId: 'offline-turn-1',
      target: {
        environment: { kind: 'current' },
        agent: 'claude',
        workspace: { kind: 'project', projectSlug: 'example' },
      },
    });
    expect(send).toMatchObject({
      status: 410,
      body: { code: 'chat_deleted', retryable: false },
    });
    expect(foreground).not.toHaveBeenCalled();
    const turn = await post('/commands', {
      type: 'steerTurn',
      threadId: SECOND,
      input: 'Written on the train',
      clientInputId: 'offline-input-1',
    });
    expect(turn).toMatchObject({
      status: 410,
      body: { code: 'chat_deleted', retryable: false },
    });
    expect(await listed()).toEqual([OTHER_CHAT]);
  });
});

test('with the last chat gone, what is no chat is still in the database', async () => {
  service.bindConversationDeletion(services);
  const inDatabase = <T>(read: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(join(home, 'orchestration.sqlite'));
    try {
      return read(db);
    } finally {
      db.close();
    }
  };
  // A Task's record, which its own store keeps in the same file.
  const record = {
    task_id: 'task-1',
    task_created_at: AT,
    record_key: 'question',
    run_id: 'a'.repeat(64),
    wait_id: 'b'.repeat(32),
  };
  const columns = Object.keys(record).join(',');
  inDatabase((db) => {
    db.exec(
      `CREATE TABLE IF NOT EXISTS task_record_automation_marks (${columns})`,
    );
    db.prepare(
      `INSERT INTO task_record_automation_marks (${columns}) VALUES (?,?,?,?,?)`,
    ).run(...Object.values(record));
  });
  const tables = () =>
    inDatabase((db) =>
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map(({ name }) => String(name)),
    );
  const before = tables();
  for (const chat of [CHAT, OTHER_CHAT])
    expect((await remove(chat)).body.data.outcome).toBe('deleted');
  expect(await listed()).toEqual([]);
  expect(
    inDatabase((db) => ({
      ...db.prepare('SELECT * FROM task_record_automation_marks').get(),
    })),
  ).toEqual(record);
  expect(tables()).toEqual(expect.arrayContaining(before));
});

describe('who may ask', () => {
  test.each<
    [
      string,
      RuntimeAuthenticatedRequestPrincipal | undefined,
      Record<string, string>,
    ]
  >([
    ['the CLI under the operator’s credential', OPERATOR, surface('cli')],
    ['an MCP client', OPERATOR, surface('mcp')],
    ['a request that names no app', OPERATOR, {}],
    [
      'an agent’s tool',
      OPERATOR,
      { ...surface('web'), 'x-station-control-origin': 'agent-tool' },
    ],
    ['Station itself', INTERNAL, surface('web')],
    ['another Station', PEER, surface('web')],
    ['nobody known', undefined, surface('web')],
  ])('not %s', async (_who, as, headers) => {
    service.bindConversationDeletion(services);
    principal = as;
    expect(await remove(CHAT, headers)).toMatchObject({
      status: 403,
      body: { success: false, code: 'person_only' },
    });
    kept();
  });

  test('somebody who only reads the chat does not delete it', async () => {
    service.bindConversationDeletion(services);
    actor = SOMEBODY;
    operatorStanding = false;
    expect(await remove()).toMatchObject({
      status: 409,
      body: { code: 'chat_not_yours' },
    });
    kept();
  });

  test('a chat from the operator’s own phone goes for the operator, and only with the operator’s standing', async () => {
    service.bindConversationDeletion(services);
    const fromPhone = 'claude:1790099829777';
    seed(fromPhone, fromPhone, PHONE);
    operatorStanding = false;
    expect((await remove(fromPhone)).body.code).toBe('chat_not_yours');
    // The operator's name alone, as a device paired for less has it.
    expect((await remove(CHAT)).body).toMatchObject({
      code: 'chat_not_yours',
      error: 'This device can’t delete chats. Use one with full access.',
    });
    kept();
    operatorStanding = true;
    expect((await remove(fromPhone)).body.data.outcome).toBe('deleted');
  });

  test.each([
    ['the device itself', ASKED, false],
    ['the operator', OWNER, true],
  ])(
    'a chat goes for nobody while nobody has said whose device it is: %s',
    async (_who, as, standing) => {
      service.bindConversationDeletion(services);
      const fromAsked = 'claude:1790099829778';
      seed(fromAsked, fromAsked, ASKED);
      actor = as;
      operatorStanding = standing;
      expect(await remove(fromAsked)).toMatchObject({
        status: 409,
        body: {
          code: 'chat_not_yours',
          error:
            'First this Station’s owner has to say whose device this chat was started on.',
        },
      });
      expect(store.readSessionByThread(fromAsked)).toBeDefined();
    },
  );
});

const ask = async (id = CHAT, headers = surface('web')) => {
  const response = await app.request(`/conversations/${id}/deletion`, {
    headers,
  });
  return { status: response.status, body: await response.json() };
};

describe('an id somebody asks about', () => {
  const NEVER = 'claude:1790099820000';
  /** The same words for every id, and without what differs each time. */
  const plain = (answer: unknown, id: string) =>
    JSON.parse(
      JSON.stringify(answer)
        .replaceAll(id, 'the-id')
        .replace(/"commandId":"[^"]+"/, '')
        .replace(/,"createdAt":"[^"]+"|"createdAt":"[^"]+",/, '')
        .replace('{,', '{'),
    );
  const send = (conversationId: string) =>
    post('/chat', {
      message: 'Hello',
      conversationId,
      clientTurnId: 'turn-1',
      target: {
        environment: { kind: 'current' },
        agent: 'claude',
        workspace: { kind: 'project', projectSlug: 'example' },
      },
    });
  const answers = async (id: string) => {
    const every = [
      await ask(id),
      await remove(id),
      await post('/commands', {
        type: 'steerTurn',
        threadId: id,
        input: 'Hello',
        clientInputId: `input-${id}`,
      }),
      await post('/commands', { type: 'stopSession', threadId: id }),
    ].map((answer) => plain(answer, id));
    foreground.mockClear();
    foreground.mockResolvedValue({ kind: 'refused' });
    await send(id);
    return [...every, foreground.mock.calls.length];
  };

  test('is answered alike whether its chat was deleted or never was, unless it was theirs', async () => {
    service.bindConversationDeletion(services);
    expect((await remove()).body.data.outcome).toBe('deleted');
    actor = SOMEBODY;
    operatorStanding = false;
    const never = await answers(NEVER);
    expect(never[0]).toMatchObject({ status: 404 });
    expect(never.at(-1)).toBe(1);
    expect(await answers(CHAT)).toEqual(never);
    // The chat's own person, also from their phone that was offline, hears it.
    for (const who of [OWNER, PHONE]) {
      actor = who;
      expect(await ask(), who).toMatchObject({
        status: 410,
        body: { code: 'chat_deleted' },
      });
      expect((await remove()).body.data.outcome, who).toBe('deleted');
      expect(await send(CHAT), who).toMatchObject({
        status: 410,
        body: { code: 'chat_deleted', retryable: false },
      });
    }
  });

  test('can’t start another chat under it, whoever asks', async () => {
    service.bindConversationDeletion(services);
    await remove();
    const start = (userId: string) =>
      service.dispatchWithReceipt(
        {
          type: 'startSession',
          input: { threadId: CHAT, provider: 'claude' },
        } as never,
        { userId },
      );
    await expect(start(OWNER)).rejects.toMatchObject({ code: 'chat_deleted' });
    await expect(start(SOMEBODY)).rejects.toThrow('Session not found');
    expect(await listed()).toEqual([OTHER_CHAT]);
  });
});

describe('a part without a stored row', () => {
  beforeEach(() => service.bindConversationDeletion(services));

  test('keeps the chat when its events name somebody else', async () => {
    const part = partOfSomebody(CHAT, SECOND, AT);
    withoutRow(part);
    await staysAsNotYours(CHAT);
    expect(store.listEvents(part).length).toBeGreaterThan(0);
  });

  test('a chat of only such parts goes for its owner, not for a reader', async () => {
    withoutRow(CHAT, SECOND);
    actor = SOMEBODY;
    operatorStanding = false;
    await staysAsNotYours(CHAT);
    expect(store.listEvents(CHAT).length).toBeGreaterThan(0);
    actor = OWNER;
    operatorStanding = true;
    expect((await remove()).body.data.outcome).toBe('deleted');
    expect(store.listEvents(CHAT)).toEqual([]);
  });
});

describe('an old chat in the archive', () => {
  const OLD = '2025-01-01T00:00:00.000Z';
  const old = 'claude:1735689600000';
  const damage = () =>
    writeFileSync(
      join(home, 'orchestration.sqlite.archive.sqlite'),
      'This is no database. '.repeat(400),
    );

  /** Which chats went there. */
  const archive = (...threadIds: string[]) => {
    // It goes by when Station heard of something, not only by its date.
    const db = new DatabaseSync(join(home, 'orchestration.sqlite'));
    for (const threadId of threadIds)
      db.prepare(
        'UPDATE orchestration_events SET observed_at = ? WHERE thread_id = ?',
      ).run(OLD, threadId);
    db.close();
    return store
      .runConversationRetention({
        days: 30,
        now: Date.now(),
        runtimeBlocked: (id) => !threadIds.includes(id),
      })
      .moved.map(({ conversationId }) => conversationId);
  };

  beforeEach(() => {
    service.bindConversationDeletion(services);
    seed(old, old, OWNER, OLD);
    expect(archive(old)).toEqual([old]);
    // A start of Station later: nothing of the chat is remembered.
    vi.spyOn(
      (
        service as unknown as {
          sessionAuthz: { sessionOwnerCache: Map<string, string> };
        }
      ).sessionAuthz.sessionOwnerCache,
      'get',
    ).mockReturnValue(undefined);
  });

  test('without damage the old chat goes like any other', async () => {
    expect(await ask(old)).toMatchObject({ status: 200 });
    expect((await remove(old)).body.data.outcome).toBe('deleted');
  });

  test('keeps its chat, says why and what helps, and only to whom it belongs', async () => {
    damage();
    const reason = expect.stringContaining(
      '“orchestration.sqlite.archive.sqlite” in Station’s own folder, is damaged. Put that file back from a backup',
    );
    expect(await ask(old)).toMatchObject({
      status: 200,
      body: { data: { refusal: { code: 'chat_unreadable', message: reason } } },
    });
    expect(await remove(old)).toMatchObject({
      status: 409,
      body: { code: 'chat_unreadable', error: reason },
    });
    expect(store.conversationDeletions.read(old)).toBeUndefined();
    actor = SOMEBODY;
    operatorStanding = false;
    expect((await ask(old)).status).toBe(404);
    const refused = await remove(old);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('Session not found');
  });

  test('the question leaves it there, and so does a chat that stays', async () => {
    expect(await ask(old)).toMatchObject({
      status: 200,
      body: { data: { conversationId: old } },
    });
    expect(store.isSessionArchived(old)).toBe(true);
    service.bindConversationDeletion({
      ...services,
      tasks: () => ({
        listTasks: () => [
          { title: 'Export', status: 'in_progress', sessionId: old },
        ],
      }),
    });
    expect(await ask(old)).toMatchObject({
      body: { data: { refusal: { code: 'chat_leads_task' } } },
    });
    expect((await remove(old)).status).toBe(409);
    expect(store.isSessionArchived(old)).toBe(true);
  });

  test('says when the file is missing, not only that it should be tried again', async () => {
    rmSync(join(home, 'orchestration.sqlite.archive.sqlite'));
    const reason = expect.stringContaining(
      'is missing. Put that file back from a backup',
    );
    expect(await ask(old)).toMatchObject({
      body: { data: { refusal: { code: 'chat_unreadable', message: reason } } },
    });
    expect(await remove(old)).toMatchObject({
      status: 409,
      body: { code: 'chat_unreadable', error: reason },
    });
  });

  test('opened again before the damage, it goes and says what may be left', async () => {
    expect((await app.request(`/sessions/${old}`)).status).toBe(200);
    expect(store.isSessionArchived(old)).toBe(false);
    damage();
    for (let asked = 0; asked < 2; asked++)
      expect(await remove(old)).toMatchObject({
        status: 200,
        body: {
          data: {
            outcome: 'finishing',
            left: expect.stringContaining(
              'is damaged, so words of what you deleted may still be in it',
            ),
          },
        },
      });
    expect(await listed()).not.toContain(old);
  });

  test('a part of it that never got an engine does not keep it, unless it is somebody else’s', async () => {
    const part = `${old}:session:2`;
    store.reserveNextConversationSession({
      conversationId: old,
      predecessorSessionId: old,
      proposedSessionId: part,
      createdAt: OLD,
    });
    expect(store.readSessionByThread(part)).toBeUndefined();
    expect(store.conversationSessionIds(old)).toContain(part);
    const owner = vi
      .spyOn(store, 'listedOwnerOf')
      .mockImplementation((id) => (id === part ? SOMEBODY : OWNER));
    expect(await ask(old)).toMatchObject({
      body: { data: { refusal: { code: 'chat_not_yours' } } },
    });
    expect(await remove(old)).toMatchObject({
      status: 409,
      body: { code: 'chat_not_yours' },
    });
    owner.mockRestore();
    expect(await ask(old)).not.toHaveProperty('body.data.refusal');
    expect((await remove(old)).body.data.outcome).toBe('deleted');
  });

  test('a part of it without a row stays somebody else’s by its archived events', async () => {
    const part = partOfSomebody(old, old, OLD);
    archive(old, part);
    expect(store.isSessionArchived(part)).toBe(true);
    withoutRow(part);
    await staysAsNotYours(old);
    expect(store.isSessionArchived(part)).toBe(true);
  });

  test('does not hold another chat at "finishing"', async () => {
    damage();
    expect(await remove(OTHER_CHAT)).toMatchObject({
      status: 200,
      body: { data: { outcome: 'deleted' } },
    });
  });
});

describe('the question before it', () => {
  test('names what goes and what stays, and changes nothing', async () => {
    service.bindConversationDeletion({
      ...services,
      tasks: () => ({
        listTasks: () => [
          { title: 'Shipped work', status: 'done', sessionId: SECOND },
          { title: 'Another’s', status: 'done', sessionId: OTHER_CHAT },
        ],
      }),
      scheduler: () => ({
        ...services.scheduler()!,
        listBuiltinJobs: async () =>
          [
            { name: 'digest', displayName: 'Daily digest', enabled: true },
            { name: 'paused', displayName: 'Paused one', enabled: false },
          ].map((job) => ({
            ...job,
            target: { kind: 'conversation', conversationId: CHAT },
          })) as never,
      }),
      sharedAnswers: () => 2,
      separateCopies: async () => [
        { path: '/work/copy', uncommittedChanges: true },
      ],
      workElsewhere: () => () => [
        { station: 'Office', isWorking: async () => false },
      ],
    });
    for (const id of [CHAT, SECOND])
      expect(await ask(id)).toEqual({
        status: 200,
        body: {
          success: true,
          data: {
            conversationId: CHAT,
            // No engine is connected here, so nothing is promised.
            engineCopy: 'stays',
            engineCopyStays: 'unreadable',
            subagentChats: 0,
            waitingMessages: 0,
            automations: ['Daily digest'],
            closedTasks: ['Shipped work'],
            sharedAnswers: 2,
            separateCopies: [{ path: '/work/copy', uncommittedChanges: true }],
            otherStations: [{ station: 'Office', state: 'ended' }],
          },
        },
      });
    kept();
  });

  test('promises that Claude Code’s copy goes only when all of it is found, and then it does', async () => {
    service.bindConversationDeletion(services);
    const found = new Set([`engine-${CHAT}`]);
    const gone: string[] = [];
    claude = {
      provider: 'claude',
      hasSession: async () => false,
      nativeSessionIdentity: (cursor) => ({
        sessionId: (cursor as { claudeSessionId: string }).claudeSessionId,
      }),
      nativeSessionStays: async (id) =>
        found.has(id) ? undefined : 'other-messages',
      deleteNativeSession: async (id) => {
        gone.push(id);
        return 'deleted';
      },
    };
    expect((await ask()).body).toMatchObject({
      data: { engineCopy: 'stays', engineCopyStays: 'other-messages' },
    });
    found.add(`engine-${SECOND}`);
    expect((await ask()).body).toMatchObject({
      data: { engineCopy: 'deleted' },
    });
    expect((await remove()).body.data.outcome).toBe('deleted');
    expect(gone.sort()).toEqual([`engine-${CHAT}`, `engine-${SECOND}`].sort());
  });

  test('gives the same reason the delete would', async () => {
    service.bindConversationDeletion({
      ...services,
      workElsewhere: () => () => [
        { station: 'Office', isWorking: async () => true },
      ],
    });
    const { body } = await ask();
    expect(body).toMatchObject({
      data: { refusal: { code: 'chat_remote_work' } },
    });
    const refused = (await remove()).body;
    expect(refused).toMatchObject({
      code: 'chat_remote_work',
      error: (body as { data: { refusal: { message: string } } }).data.refusal
        .message,
    });
    kept();
  });

  test('tells somebody who only reads the chat nothing of what hangs on it', async () => {
    const tasks = vi.fn(services.tasks);
    service.bindConversationDeletion({ ...services, tasks });
    actor = SOMEBODY;
    operatorStanding = false;
    expect((await ask()).body).toMatchObject({
      data: {
        refusal: { code: 'chat_not_yours' },
        closedTasks: [],
        automations: [],
      },
    });
    expect(tasks).not.toHaveBeenCalled();
  });

  test('says that older data from a failed update can still hold it, only to whom may delete it', async () => {
    service.bindConversationDeletion(services);
    const told = async () =>
      ((await ask()).body as { data: Record<string, unknown> }).data;
    expect(await told()).not.toHaveProperty('olderDataCopies');
    olderData = 'in-updates';
    expect(await told()).toMatchObject({ olderDataCopies: 'in-updates' });
    actor = SOMEBODY;
    operatorStanding = false;
    expect(await told()).not.toHaveProperty('olderDataCopies');
  });

  test('is for a person in the app, and says when the chat is gone already', async () => {
    service.bindConversationDeletion(services);
    expect((await ask(CHAT, surface('cli'))).status).toBe(403);
    expect((await ask('claude:never')).status).toBe(404);
    await remove();
    expect(await ask()).toMatchObject({
      status: 410,
      body: { code: 'chat_deleted' },
    });
  });
});

describe('a chat copied from another tool', () => {
  const COPY = 'external:claude:lighthouse';
  const ORIGINAL = '11111111-1111-4111-8111-111111111111';
  let gone: string[];
  let source: AttachedSessionSource;
  let follower: AttachedSessionFollowService;

  beforeEach(async () => {
    service.bindConversationDeletion(services);
    gone = [];
    claude = {
      provider: 'claude',
      hasSession: async () => false,
      nativeSessionIdentity: (cursor) =>
        cursor && typeof cursor === 'object' && 'claudeSessionId' in cursor
          ? { sessionId: String(cursor.claudeSessionId) }
          : undefined,
      nativeSessionStays: async () => undefined,
      deleteNativeSession: async (id) => {
        gone.push(id);
        return 'deleted';
      },
    };
    const event = { provider: 'claude' as const, threadId: COPY };
    source = {
      provider: 'claude',
      kind: 'claude-transcript',
      discover: async () => ({
        outcome: 'ok',
        sessions: [
          {
            ...event,
            sessionId: ORIGINAL,
            cwd: home,
            createdAt: AT,
            sourceHandle: 'handle',
          },
        ],
      }),
      // Its last turn has no end, as while the other tool works or after it
      // was closed in the middle.
      read: async (_session, cursor) => ({
        outcome: 'ok',
        cursor: 1,
        events: cursor
          ? []
          : [
              {
                ...event,
                eventId: 'copied-turn',
                method: 'turn.started',
                turnId: 'copied-t1',
                createdAt: AT,
                prompt: `${WORDS} (${COPY})`,
              },
            ],
      }),
    };
    follower = new AttachedSessionFollowService({
      sources: [source],
      eventStore: store,
      eventBus: new EventBus(),
      listProjects: () => [],
      resolveProjectRoots: async () => [],
    });
    await follower.pollNow();
    expect(store.readSessionByThread(COPY)?.controlMode).toBe(
      'read-only-attached',
    );
  });
  afterEach(() => follower.stop());

  test('goes from every file and from the search, and the next rounds do not copy it again', async () => {
    expect(await listed()).toContain(COPY);
    const find = () =>
      store.searchConversationMessages({
        query: 'lighthouse',
        ownerUserId: OWNER,
        limit: 5,
      });
    expect(find()).toHaveLength(1);
    expect((await remove(COPY)).body).toMatchObject({
      data: { outcome: 'deleted' },
    });
    for (let round = 0; round < 2; round++) {
      expect(await listed()).not.toContain(COPY);
      expect(store.listEvents(COPY)).toEqual([]);
      expect(find()).toEqual([]);
      for (const entry of readdirSync(home, { withFileTypes: true }))
        if (entry.isFile())
          expect(
            readFileSync(join(home, entry.name)).includes(`${WORDS} (${COPY})`),
            entry.name,
          ).toBe(false);
      // A new round, and one after a restart, which remembers nothing itself.
      await follower.pollNow();
      follower = new AttachedSessionFollowService({
        sources: [source],
        eventStore: store,
        eventBus: new EventBus(),
        listProjects: () => [],
        resolveProjectRoots: async () => [],
      });
      await follower.pollNow();
    }
    const history = await follower.listArchive(
      { offset: 0, search: '' },
      () => {},
    );
    expect(history.sessions).toEqual([]);
  });

  const all = async (
    method: 'GET' | 'DELETE',
    headers: Record<string, string> = surface('web'),
    query = '',
  ) => {
    const response = await app.request(`/copied-chats${query}`, {
      method,
      headers,
    });
    return { status: response.status, body: await response.json() };
  };

  test('goes with all others, and is copied again from its beginning once copying is on', async () => {
    expect(await all('GET')).toMatchObject({
      status: 200,
      body: { data: { deletable: 1, continued: 0, needed: 0, shared: 0 } },
    });
    const events = () =>
      store.listEvents(COPY).map(({ payload }) => payload.eventId);
    const before = events();
    expect((await all('DELETE')).body).toMatchObject({
      data: { deletion: { total: 1 } },
    });
    await vi.waitFor(async () =>
      expect((await all('GET')).body).toMatchObject({
        data: { deletable: 0, deletion: { state: 'done', deleted: 1 } },
      }),
    );
    expect(store.readSessionByThread(COPY)).toBeUndefined();
    expect(gone).toEqual([]);
    // The same follower still remembers how far it had read the first copy.
    await follower.pollNow();
    expect(events().sort()).toEqual(before.sort());
  });

  test('stays with all others while copying is on, and for whoever is not the operator in the app', async () => {
    copying = true;
    expect(await all('DELETE')).toMatchObject({
      status: 409,
      body: { code: 'copying_is_on' },
    });
    copying = false;
    expect((await all('DELETE', surface('cli'))).status).toBe(403);
    expect((await all('GET', surface('mcp'))).status).toBe(403);
    operatorStanding = false;
    expect((await all('DELETE')).status).toBe(403);
    expect(store.readSessionByThread(COPY)).toBeDefined();
  });

  test('is counted for its own Project only, and named apart when its folder belongs to several', async () => {
    const belongsTo = (metadata: Record<string, unknown>, at: number) =>
      store.appendEvent({
        eventId: `belongs-${at}`,
        provider: 'claude',
        threadId: COPY,
        createdAt: AT,
        method: 'session.configured',
        sessionId: COPY,
        metadata: { controlMode: 'read-only-attached', ...metadata },
      } as never);
    const counts = async (project?: string) => {
      const { data } = (
        await all('GET', surface('web'), project ? `?project=${project}` : '')
      ).body as { data: { deletable: number; shared: number } };
      return [data.deletable, data.shared];
    };
    belongsTo({ projectSlug: 'acme-web' }, 1);
    expect(await counts('acme-web')).toEqual([1, 0]);
    expect(await counts('billing')).toEqual([0, 0]);
    expect(await counts()).toEqual([0, 0]);
    belongsTo(
      {
        projectAttribution: 'ambiguous',
        projectCandidates: ['acme-web', 'billing'],
      },
      2,
    );
    expect(await counts('acme-web')).toEqual([0, 1]);
    expect(await counts('billing')).toEqual([0, 1]);
    expect(await counts('docs-site')).toEqual([0, 0]);
    expect(await counts()).toEqual([0, 0]);
    await all('DELETE', surface('web'), '?project=acme-web');
    expect(store.readSessionByThread(COPY)).toBeDefined();
  });

  test('is left out when somebody continued it in Station', async () => {
    seed('claude:continued', 'claude:continued');
    store.upsertSession({
      ...store.readSessionByThread('claude:continued')!,
      continuationSourceThreadId: COPY,
    });
    expect((await all('GET')).body).toMatchObject({
      data: { deletable: 0, continued: 1 },
    });
  });

  test('never touches the original, and the question says so', async () => {
    const answer = await app.request(`/conversations/${COPY}/deletion`, {
      headers: surface('web'),
    });
    expect(await answer.json()).toMatchObject({
      data: { copiedFrom: 'claude', engineCopy: 'stays' },
    });
    await remove(COPY);
    expect(gone).toEqual([]);
  });

  test('Station’s own chat that it copied by mistake goes with the chat, and Claude Code’s copy too', async () => {
    // After its first turn only the running Session knows the engine's id, so
    // the follower takes the chat for one from outside.
    const own = 'claude:first-turn';
    seed(own, own);
    store.upsertSession({
      ...store.readSessionByThread(own)!,
      createdAt: AT,
      resumeCursor: undefined,
    });
    const known = {
      ...store.readSessionByThread(own)!,
      resumeCursor: { claudeSessionId: ORIGINAL },
    };
    Reflect.get(service, 'sessionAdapters').set(own, {
      ...claude,
      listSessions: async () => [known],
    });
    const question = await app.request(`/conversations/${own}/deletion`, {
      headers: surface('web'),
    });
    expect(await question.json()).toMatchObject({
      data: { engineCopy: 'deleted' },
    });
    // Once nothing knows the id any more, nothing is promised.
    Reflect.get(service, 'sessionAdapters').delete(own);
    const later = await app.request(`/conversations/${own}/deletion`, {
      headers: surface('web'),
    });
    expect(await later.json()).toMatchObject({ data: { engineCopy: 'stays' } });
    // Running, as after a real first turn: the engine has it until its stop.
    let running = true;
    claude = {
      ...claude,
      hasSession: async (id) => running && id === own,
      listSessions: async () => [known],
      stopSession: async () => {
        running = false;
      },
    };
    Reflect.get(service, 'sessionAdapters').set(own, claude);
    Reflect.get(service, 'threadProviders').set(own, 'claude');
    expect((await remove(own)).body.data.outcome).toBe('deleted');
    expect(running).toBe(false);
    expect(gone).toEqual([ORIGINAL]);
    expect(store.readSessionByThread(COPY)).toBeUndefined();
    expect(store.listEvents(COPY)).toEqual([]);
    await follower.pollNow();
    expect(await listed()).not.toContain(COPY);
  });

  test('taken over as Station’s own chat, it leaves the Knowledge index too', async () => {
    const folder = join(home, 'knowledge-index');
    const index = new SqliteVecIndexProvider({
      dbPath: join(folder, 'index.db'),
    });
    const entry = (recordId: string, text: string) => ({
      rootId: CONVERSATION_ROOT_ID,
      recordId,
      chunkOrdinal: 0,
      text,
      vector: [1, 0],
      metadata: {},
    });
    await index.upsert([
      entry(COPY, `${WORDS} (${COPY})`),
      entry(OTHER_CHAT, 'another chat'),
    ]);
    const inIndex = (words: string) =>
      readdirSync(folder).some((name) =>
        readFileSync(join(folder, name)).includes(words),
      );
    expect(inIndex(`(${COPY})`)).toBe(true);
    const left = new ChatsLeftInIndex({
      store: store.chatsLeftInIndex,
      forget: (ids) => forgetChatsInIndex(index, ids),
      logger: { warn: () => {} },
    });
    const stop = store.observeCommits({ threadDeleted: () => left.soon() });
    try {
      // Station's own chat turns out to be this conversation.
      const own = 'claude:taken-over';
      seed(own, own);
      store.upsertSession({
        ...store.readSessionByThread(own)!,
        resumeCursor: { claudeSessionId: ORIGINAL },
      });
      follower = new AttachedSessionFollowService({
        sources: [source],
        eventStore: store,
        eventBus: new EventBus(),
        listProjects: () => [],
        resolveProjectRoots: async () => [],
        adapterRegistry: { get: () => claude as ProviderAdapterShape },
      });
      await follower.pollNow();
      expect(store.readSessionByThread(COPY)).toBeUndefined();
      await vi.waitFor(() => expect(store.chatsLeftInIndex.all()).toEqual([]));
      expect((await remove(own)).body.data.outcome).toBe('deleted');
      expect(inIndex(`(${COPY})`)).toBe(false);
      expect(inIndex('another chat')).toBe(true);
    } finally {
      stop();
      left.stop();
      index.close();
    }
  });

  test('continued in Station, neither the chat nor any later part of it takes the original along', async () => {
    const child = 'claude:continued';
    const later = `${child}:session:2`;
    seed(child, child);
    store.upsertSession({
      ...store.readSessionByThread(child)!,
      continuationSourceThreadId: COPY,
    });
    store.reserveNextConversationSession({
      conversationId: child,
      predecessorSessionId: child,
      proposedSessionId: later,
      createdAt: AT,
    });
    seed(later, child);
    // The worst case: it goes on in the original itself.
    store.upsertSession({
      ...store.readSessionByThread(later)!,
      resumeCursor: { claudeSessionId: ORIGINAL },
    });
    // The question about the original says that this one stays, by its name.
    expect(await ask(COPY)).toMatchObject({
      body: {
        data: {
          copiedFrom: 'claude',
          continuedChats: [expect.stringContaining(WORDS)],
        },
      },
    });
    expect((await remove(child)).body.data.outcome).toBe('deleted');
    expect(gone).toEqual([]);
    expect(await ask(COPY)).not.toHaveProperty('body.data.continuedChats');
  });
});

test('Claude Code is told when the whole chat began and which messages Station sent, not only its last part', async () => {
  service.bindConversationDeletion(services);
  const asked: unknown[] = [];
  claude = {
    provider: 'claude',
    hasSession: async () => false,
    nativeSessionIdentity: (cursor) => ({
      sessionId: (cursor as { claudeSessionId: string }).claudeSessionId,
    }),
    deleteNativeSession: async (_id, own) => {
      asked.push([own.startedAt, own.sentMessageIds]);
      return 'not-ours';
    },
  };
  // What is older than the chat stays, and does not hold the delete up.
  expect((await remove()).body.data.outcome).toBe('deleted');
  const sent = expect.arrayContaining([`${CHAT}-t1`, `${SECOND}-t1`]);
  expect(asked).toEqual([
    [AT, sent],
    [AT, sent],
  ]);
  // The ids go with the folder once the copy is dealt with.
  for (const session of store.conversationDeletions.read(CHAT)!.sessions)
    expect(session).not.toHaveProperty('sentMessageIds');
});

describe('a chat that stays', () => {
  test('until Station’s other records can be asked', async () => {
    expect(await remove()).toMatchObject({
      status: 409,
      body: { code: 'chat_unreadable' },
    });
    kept();
  });

  test('while a Task depends on it, with the Task’s name and what to do', async () => {
    service.bindConversationDeletion({
      ...services,
      tasks: () => ({
        listTasks: () => [
          {
            title: 'Invoice migration',
            status: 'in_progress',
            sessionId: SECOND,
          },
        ],
      }),
    });
    const answer = await remove();
    expect(answer).toMatchObject({
      status: 409,
      body: { code: 'chat_leads_task' },
    });
    expect(answer.body.error).toContain('“Invoice migration”');
    kept();
  });
});
