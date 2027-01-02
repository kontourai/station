/**
 * End-to-end index integration for `root:conversations` (archive#1879, W4):
 * register the `conversation-store` adapter + boot-wire the root exactly like
 * production (`ensureConversationKnowledgeRoot`), `rebuildRoot` it through the
 * real K3 `SqliteVecIndexProvider` (stub embedder, real chunking, real
 * `listByType` walk — same shape as `sqlite-vec-index-provider.test.ts`'s own
 * `KnowledgeStoreProvider` end-to-end test), then prove the recall-parity
 * property this root must hold like any other: a search hit's `recordId`
 * re-resolves through `adapterFor(rootId).get(recordId)` to a real record
 * with the right title/category — K3's "never treat an index hit as the
 * record" rule (`knowledge-foundation.md`).
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IEmbeddingProvider } from '@kontourai/station-contracts/knowledge-index';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import {
  INTERNAL_SESSION_READ_SCOPE,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import type { ConversationMessage } from '@kontourai/station-shared/conversation-message';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type {
  ConversationFileStoreReader,
  ConversationSessionReader,
} from '../../knowledge-store/adapters/conversation-store.js';
import { CONVERSATION_ROOT_ID } from '../../knowledge-store/adapters/conversation-store.js';
import { ensureConversationKnowledgeRoot } from '../../knowledge-store/conversation-root-bootstrap.js';
import { KnowledgeStoreProvider } from '../../knowledge-store/knowledge-store-provider.js';
import { EmbeddingRequestError } from '../../providers/llm/embedding-http.js';
import {
  localModelAnswering,
  observeLocalAnswers,
} from '../../providers/llm/local-model-activity.js';
import { createKnowledgeIndexRoutes } from '../../routes/knowledge/knowledge-index-routes.js';
import {
  currentKnowledgeReadScope,
  runWithRequestReadAuthority,
} from '../../runtime/request-read-authority-context.js';
import { chunkKnowledgeText } from '../../services/knowledge/knowledge-storage.js';
import type { SessionQueryModule } from '../../services/orchestration/session-query-module.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import { AutomaticIndex } from '../automatic-index.js';
import { IndexBatch } from '../index-batch.js';
import { GraphCleanup } from '../index-cleanup.js';
import { linuxOnBattery } from '../index-power.js';
import { searchDestination } from '../search-destination.js';
import { SqliteVecIndexProvider } from '../sqlite-vec-index-provider.js';

/** In-memory fake mirroring the FileStorageAdapter root-persistence methods —
 * same fixture shape used by every other knowledge-store test suite. */
class FakeRootPersistence {
  private roots: KnowledgeStoreRoot[] = [];

  async withKnowledgeStoreRoot<T>(
    expected: KnowledgeStoreRoot,
    operation: (root: KnowledgeStoreRoot) => Promise<T>,
  ) {
    const current = this.roots.find((root) => root === expected);
    if (!current) throw new Error('Root changed');
    return operation(current);
  }
  listKnowledgeStoreRoots(): KnowledgeStoreRoot[] {
    return this.roots.slice();
  }

  saveKnowledgeStoreRoot(root: KnowledgeStoreRoot): void {
    const idx = this.roots.findIndex((r) => r.id === root.id);
    if (idx >= 0) this.roots[idx] = root;
    else this.roots.push(root);
  }

  removeKnowledgeStoreRoot(id: string): void {
    const index = this.roots.findIndex((r) => r.id === id);
    if (index < 0) throw new Error(`Knowledge store root '${id}' not found`);
    this.roots.splice(index, 1);
  }
}

/** A pure, deterministic function of the input text — copied from
 * `sqlite-vec-index-provider.test.ts`'s own fixture so index-vs-query
 * embeddings for the same string are guaranteed identical (distance 0). */
function deterministicVector(text: string, dim: number): number[] {
  let seed = 0;
  for (let i = 0; i < text.length; i += 1) {
    seed = (seed * 31 + text.charCodeAt(i)) >>> 0;
  }
  const vec: number[] = [];
  for (let i = 0; i < dim; i += 1) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    vec.push((seed / 0xffffffff) * 2 - 1);
  }
  return vec;
}

class StubEmbedder implements IEmbeddingProvider {
  readonly id = 'stub-embedder';
  readonly displayName = 'Deterministic stub embedder';

  constructor(private readonly dim: number) {}

  dimensions(): number {
    return this.dim;
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => deterministicVector(t, this.dim));
  }
}

function textMessage(
  id: string,
  role: ConversationMessage['role'],
  text: string,
): ConversationMessage {
  return { id, role, parts: [{ type: 'text', text }] };
}

interface FakeSession {
  threadId: string;
  agentSlug: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ConversationMessage[];
}

class FakeSessionReader implements ConversationSessionReader {
  constructor(private readonly sessions: FakeSession[]) {}

  readonly sessionQueries: SessionQueryModule = {
    read: async ({ threadId }) => {
      const session = this.sessions.find(
        (candidate) => candidate.threadId === threadId,
      );
      if (!session) return { status: 'not-found' };
      return {
        status: 'found',
        conversation: {
          id: session.threadId,
          agentSlug: session.agentSlug,
          title: session.title,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          messageCount: session.messages.length,
          mutable: false,
        },
        messages: session.messages,
      };
    },
    readUserInput: async () => ({ status: 'not-found' }),
    readAssistantTurn: async () => ({ status: 'not-found' }),
  };

  async listSessionReadModel() {
    return this.sessions.map((s) => ({
      threadId: s.threadId,
      assignedAgentSlug: s.agentSlug,
      updatedAt: s.updatedAt,
    }));
  }
}

describe('root:conversations — end-to-end K3 index integration (station#1879)', () => {
  let dbDir: string;
  let indexProvider: SqliteVecIndexProvider;

  beforeEach(() => {
    dbDir = mkdtempSync(join(tmpdir(), 'conversation-root-index-'));
    indexProvider = new SqliteVecIndexProvider({
      dbPath: join(dbDir, 'index.db'),
    });
  });

  afterEach(() => {
    indexProvider.close();
    rmSync(dbDir, { recursive: true, force: true });
  });

  const threadId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const local: ProviderConnectionConfig = {
    id: 'here',
    type: 'ollama',
    name: 'Here',
    enabled: true,
    config: {},
    capabilities: ['embedding'],
  };
  const outside = {
    ...local,
    id: 'office',
    name: 'Office',
    config: { baseUrl: 'https://office.example' },
  };
  async function fixture() {
    const persistence = new FakeRootPersistence();
    const store = new KnowledgeStoreProvider(persistence);
    const sessions = [
      {
        threadId,
        agentSlug: 'claude',
        title: 'Baking',
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:05:00.000Z',
        messages: [textMessage('m1', 'user', 'Where is my sourdough starter?')],
      },
    ];
    const sessionReader = new FakeSessionReader(sessions);
    const readOriginal = sessionReader.sessionQueries.read;
    const read = vi.spyOn(sessionReader.sessionQueries, 'read');
    let held = false;
    let mayReadRoot = true;
    const state: {
      connection?: ProviderConnectionConfig;
      agreement?: unknown;
      answering: boolean;
      battery: boolean;
      readable: boolean;
    } = { connection: local, answering: false, battery: false, readable: true };
    await ensureConversationKnowledgeRoot({
      provider: store,
      persistence,
      sessionReader: {
        sessionQueries: sessionReader.sessionQueries,
        listSessionReadModel: () => sessionReader.listSessionReadModel(),
        canReadConversation: (_id, scope) =>
          scope === INTERNAL_SESSION_READ_SCOPE || state.readable,
      },
      fileStores: new Map(),
      getUserId: () => 'user-1',
      getReadAuthority: currentKnowledgeReadScope,
      isHeldFromRequest: () => held,
      projectHomeDir: dbDir,
    });
    const model = new StubEmbedder(16);
    const sent = vi.spyOn(model, 'embed');
    const worker = new AutomaticIndex({
      store,
      index: indexProvider,
      graph: new GraphCleanup(dbDir),
      connection: () => state.connection,
      embedder: () => model,
      agreement: async () => state.agreement,
      clearAgreement: async (previous) => {
        if (previous === state.agreement) state.agreement = undefined;
      },
      chatIds: async () =>
        new Map(sessions.map((row) => [row.threadId, row.updatedAt])),
      activity: () => (state.answering ? 'same-model' : 'idle'),
      onBattery: async () => state.battery,
    });
    const routes = createKnowledgeIndexRoutes({
      store,
      indexProvider,
      dataDir: dbDir,
      getEmbedder: () => (state.connection ? model : null),
      automaticConversations: worker,
      guardReadResponse: async (_request, _roots, response, permission) =>
        permission
          ? guardProjectResponse(response, async () => permission())
          : response,
      mayReadHitRoot: () => mayReadRoot,
      mayBuildSessionBackedRoot: () => true,
    });
    const request = async (path: string, body: object) =>
      runWithRequestReadAuthority(
        sessionReadAuthorityFromRequest('reader', undefined, undefined),
        () =>
          routes.request(path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
      );
    const search = async () => {
      const response = await request('/index/search', {
        query: '### User\n\nWhere is my sourdough starter?',
        rootIds: [CONVERSATION_ROOT_ID],
      });
      expect(response.status).toBe(200);
      return (
        (await response.json()) as { data: { recordId: string }[] }
      ).data.map((hit) => hit.recordId);
    };
    const indexed = () => indexProvider.indexedIds(CONVERSATION_ROOT_ID);
    return {
      worker,
      state,
      store,
      sent,
      search,
      indexed,
      request,
      sessions,
      read,
      readOriginal,
      persistence,
      denyRoot: () => {
        mayReadRoot = false;
      },
      hold: () => {
        held = true;
      },
    };
  }

  test('an opt-out closes existing readers, including an outstanding direct read', async () => {
    const { worker, state, store, read, search, sent } = await fixture();
    state.connection = undefined;
    await worker.refresh();
    const adapter = await store.adapterFor(CONVERSATION_ROOT_ID);
    await runWithRequestReadAuthority(
      sessionReadAuthorityFromRequest('reader', undefined, undefined),
      async () => {
        expect((await adapter.get(threadId))?.title).toBe('Baking');
        const pending = adapter.get(threadId);
        expect(read).toHaveBeenCalledTimes(2);
        state.agreement = false;
        const refresh = worker.refresh();
        await expect(pending).rejects.toThrow('not found');
        await refresh;
        await expect(adapter.get(threadId)).rejects.toThrow('not found');
        await expect(adapter.listByType('raw')).rejects.toThrow('not found');
        await expect(adapter.listByCategory('conversation')).rejects.toThrow(
          'not found',
        );
        if (!adapter.readRecordBatch) throw new Error('Missing batch reader');
        await expect(adapter.readRecordBatch(10)).rejects.toThrow('not found');
        expect(read).toHaveBeenCalledTimes(2);
      },
    );
    state.connection = outside;
    await worker.refresh();
    expect(await search()).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
  });

  test('an outside model receives no chat query after a scope change during index lookup', async () => {
    const { worker, state, search, sent, denyRoot } = await fixture();
    state.connection = outside;
    state.agreement = searchDestination(outside);
    await worker.refresh();
    await worker.tick();
    expect(await search()).toEqual([threadId]);
    sent.mockClear();
    vi.spyOn(indexProvider, 'generations').mockImplementationOnce(async () => {
      denyRoot();
      return [];
    });
    expect(await search()).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
  });

  test('regranting the same destination does not release an earlier chat query', async () => {
    const { worker, state, search, sent } = await fixture();
    state.connection = outside;
    state.agreement = searchDestination(outside);
    await worker.refresh();
    vi.spyOn(indexProvider, 'generations').mockImplementationOnce(async () => {
      state.agreement = false;
      await worker.refresh();
      state.agreement = searchDestination(outside);
      await worker.refresh();
      return [];
    });
    expect(await search()).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
    expect(await search()).toEqual([]);
    expect(sent).toHaveBeenCalledOnce();
  });

  test('an opt-out while live recall reads the chat withholds the result', async () => {
    const { worker, state, search, read, readOriginal } = await fixture();
    state.connection = undefined;
    await worker.refresh();
    expect(await search()).toEqual([threadId]);
    read.mockImplementationOnce(async (...args) => {
      const result = await readOriginal(...args);
      state.agreement = false;
      await worker.refresh();
      return result;
    });
    expect(await search()).toEqual([]);
    expect(worker.status().enabled).toBe(false);
  });

  test('a renewed local grant does not release an already queued chat result', async () => {
    const { worker, state, request, search } = await fixture();
    state.connection = undefined;
    await worker.refresh();
    expect(await search()).toEqual([threadId]);
    const pending = await request('/index/search', {
      query: 'sourdough',
      rootIds: [CONVERSATION_ROOT_ID],
    });
    expect(pending.status).toBe(200);
    state.agreement = false;
    await worker.refresh();
    state.agreement = undefined;
    await worker.refresh();
    await expect(pending.text()).rejects.toThrow('authorization ended');
    expect(await search()).toEqual([threadId]);
  });

  test('chat lists respect the entire lineage, late holds and root replacement', async () => {
    const { worker, state, store, persistence, hold } = await fixture();
    await worker.refresh();
    const adapter = await store.adapterFor(CONVERSATION_ROOT_ID);
    await runWithRequestReadAuthority(
      sessionReadAuthorityFromRequest('reader', undefined, undefined),
      async () => {
        expect(await adapter.listByType('raw')).toHaveLength(1);
        state.readable = false;
        expect(await adapter.listByType('raw')).toEqual([]);
        expect(await adapter.listByCategory('conversation')).toEqual([]);
        state.readable = true;
        const pending = adapter.get(threadId);
        hold();
        expect(await pending).toBeNull();
        const root = await store.getRoot(CONVERSATION_ROOT_ID);
        if (!root) throw new Error('Missing conversation root');
        persistence.saveKnowledgeStoreRoot({
          ...root,
          registrationId: 'replacement',
        });
        await expect(adapter.get(threadId)).rejects.toThrow('not found');
      },
    );
  });

  test('a fresh opt-out does not create an index to remove it', async () => {
    const { worker, state, sent } = await fixture();
    state.agreement = false;
    await worker.refresh();
    await worker.tick();
    expect(worker.status().enabled).toBe(false);
    expect(sent).not.toHaveBeenCalled();
    expect(existsSync(join(dbDir, 'index.db'))).toBe(false);
  });

  test('a saved off choice suppresses direct reads and removes a previous local index', async () => {
    const { worker, state, sent, indexed, store, search } = await fixture();
    await worker.refresh();
    await worker.tick();
    expect(indexed()).toEqual([threadId]);
    state.agreement = false;
    await worker.refresh();
    expect(indexed()).toEqual([]);
    expect(await store.getRoot(CONVERSATION_ROOT_ID)).toBeNull();
    state.connection = undefined;
    await worker.refresh();
    expect(await search()).toEqual([]);
    state.connection = outside;
    await worker.refresh();
    await worker.tick();
    expect(sent).toHaveBeenCalledTimes(1);
  });

  test('local indexing needs no switch, sends only changed pieces, and never follows a switch to an outside model', async () => {
    const { worker, state, sent, indexed, store, request } = await fixture();
    await worker.refresh();
    await worker.tick();
    expect(indexed()).toEqual([threadId]);
    expect(sent).toHaveBeenCalledTimes(1);
    worker.invalidate();
    await worker.tick();
    expect(sent).toHaveBeenCalledTimes(1);
    state.connection = outside;
    state.agreement = true; // the former boolean is not an agreement
    expect(await store.getRoot(CONVERSATION_ROOT_ID)).toBeNull();
    await worker.refresh();
    expect(indexed()).toEqual([]);
    await worker.tick();
    expect(
      (await request('/index/rebuild', { rootId: CONVERSATION_ROOT_ID }))
        .status,
    ).toBe(409);
    expect(sent).toHaveBeenCalledTimes(1);
    state.agreement = searchDestination(outside);
    await worker.refresh();
    await worker.tick();
    expect(sent).toHaveBeenCalledTimes(2);
    expect(indexed()).toEqual([threadId]);
    state.connection = {
      ...outside,
      config: { ...outside.config, model: 'new' },
    };
    await worker.refresh();
    expect(await store.getRoot(CONVERSATION_ROOT_ID)).not.toBeNull();
    state.connection = {
      ...outside,
      config: { baseUrl: 'https://elsewhere.example' },
    };
    await worker.refresh();
    await worker.tick();
    expect(indexed()).toEqual([]);
    expect(state.agreement).toBeUndefined();
    state.connection = outside;
    await worker.refresh();
    await worker.tick();
    expect(sent).toHaveBeenCalledTimes(2);
  });

  test('taking permission back while a request is in flight removes the old chunks and prevents publication', async () => {
    const { worker, state, sent, indexed, sessions } = await fixture();
    state.connection = outside;
    state.agreement = searchDestination(outside);
    await worker.refresh();
    await worker.tick();
    expect(indexed()).toEqual([threadId]);
    sessions.push({
      ...sessions[0],
      threadId: 'bbbbbbbb-2222-4222-8222-222222222222',
    });
    worker.invalidate();
    sent.mockImplementationOnce(async (texts) => {
      state.agreement = undefined;
      await worker.refresh();
      expect(indexed()).toEqual([]);
      return texts.map((text) => deterministicVector(text, 16));
    });
    await worker.tick();
    await worker.tick();
    expect(sent).toHaveBeenCalledTimes(2);
    expect(indexed()).toEqual([]);
  });

  test('search checks who can open the chat, including without a model, and deletion removes its chunks immediately', async () => {
    const { worker, state, indexed, search, sessions } = await fixture();
    await worker.refresh();
    await worker.tick();
    expect(indexed()).toEqual([threadId]);
    expect(await search()).toEqual([threadId]);
    state.readable = false;
    expect(await search()).toEqual([]);
    state.connection = undefined;
    await worker.refresh();
    expect(await search()).toEqual([]);
    state.readable = true;
    expect(await search()).toEqual([threadId]);
    sessions.splice(0);
    worker.forget(threadId);
    expect(indexed()).toEqual([]);
    expect(await search()).toEqual([]);
  });

  test('an answer from a different model on the same Ollama server takes priority until its stream ends', async () => {
    const { worker, sent } = await fixture();
    let end!: () => void;
    const model = observeLocalAnswers(
      {
        specificationVersion: 'v3',
        modelId: 'chat',
        provider: 'ollama',
        supportedUrls: {},
        doGenerate: async () => {
          throw new Error('unexpected generation');
        },
        doStream: async () => ({
          stream: new ReadableStream<never>({
            start(c) {
              end = () => c.close();
            },
          }),
        }),
      },
      'http://127.0.0.1:11434/v1',
    );
    await worker.refresh();
    const answer = await model.doStream({ prompt: [] });
    expect(localModelAnswering('http://localhost:11435')).toBe(false);
    expect(localModelAnswering('http://localhost:11434')).toBe(true);
    await worker.tick();
    expect(sent).not.toHaveBeenCalled();
    end();
    await answer.stream.getReader().read();
    await vi.waitFor(() =>
      expect(localModelAnswering('http://localhost:11434')).toBe(false),
    );
    await worker.tick();
    expect(sent).toHaveBeenCalledTimes(1);
  });

  test('a model refusing every input pauses and then recovers without losing a chat', async () => {
    const { worker, sent, indexed } = await fixture();
    const clock = vi.spyOn(Date, 'now');
    try {
      const start = Date.now();
      clock.mockReturnValue(start);
      const failure = new EmbeddingRequestError(400, 'Wrong configuration');
      sent.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
      await worker.refresh();
      await worker.tick();
      await worker.tick();
      expect(worker.status().paused).toBe(true);
      expect(indexed()).toEqual([]);
      clock.mockReturnValue(start + 15_000);
      await worker.tick();
      await worker.tick();
      expect(indexed()).toEqual([threadId]);
      expect(worker.status().notice).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  test('an unchanged second round and an unrelated settings change read no transcripts', async () => {
    const { worker, read, sessions, sent } = await fixture();
    await worker.refresh();
    await worker.tick();
    expect(read).toHaveBeenCalled();
    read.mockClear();
    worker.invalidate();
    await worker.refresh();
    await worker.tick();
    expect(read).not.toHaveBeenCalled();
    sessions[0].updatedAt = '2026-08-02T00:00:00.000Z';
    sessions[0].messages.push(textMessage('new', 'user', 'New starter'));
    worker.invalidate();
    await worker.tick();
    expect(sent).toHaveBeenCalledTimes(2);
  });

  test('a long pasted line stays searchable only while its excerpt is current', async () => {
    const { worker, sessions, sent, request } = await fixture();
    sessions[0].messages = [
      textMessage('paste', 'user', 'x'.repeat(1100) + 'sourdough recipe'),
    ];
    await worker.refresh();
    await worker.tick();
    const passage = sent.mock.calls
      .flatMap(([texts]) => texts)
      .find((text) => text.endsWith('sourdough recipe'));
    expect(passage).toBeDefined();
    expect(passage!.length).toBeLessThanOrEqual(552);
    const search = async () => {
      const response = await request('/index/search', {
        query: passage,
        rootIds: [CONVERSATION_ROOT_ID],
        topK: 1,
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await search()).toMatchObject({
      data: [{ recordId: threadId, excerpt: passage }],
    });
    sessions[0].messages = [textMessage('paste', 'user', 'Edited')];
    expect(await search()).toMatchObject({
      data: [],
      index: { staleRecords: 1 },
    });
  });

  test('splits long lines safely and isolates a refused piece while indexing the rest', async () => {
    const { worker, sessions, sent, indexed } = await fixture();
    const text =
      'a'.repeat(499) + '🍞' + 'x'.repeat(730) + 'REFUSE' + 'z'.repeat(1800);
    sessions[0].messages = [textMessage('json', 'user', text)];
    sent.mockImplementation(async (texts) => {
      if (texts.some((t) => t.includes('REFUSE')))
        throw new EmbeddingRequestError(400, 'Too long');
      return texts.map((t) => deterministicVector(t, 16));
    });
    await worker.refresh();
    for (let i = 0; i < 15; i++) await worker.tick();
    expect(indexed()).toEqual([threadId]);
    const batches = sent.mock.calls.map(([texts]) => texts);
    expect(batches[0].length).toBeGreaterThan(3);
    expect(
      batches
        .flat()
        .every((t) => t.length <= 552 && t === Buffer.from(t).toString()),
    ).toBe(true);
    expect(
      batches.some(
        (batch) => batch.length === 1 && batch[0].includes('REFUSE'),
      ),
    ).toBe(true);
    expect(batches.at(-1)?.some((text) => /z{200}$/.test(text))).toBe(true);
    expect(worker.status().notice).toMatch(/declined/);
    const before = batches.length;
    worker.invalidate();
    await worker.tick();
    expect(sent).toHaveBeenCalledTimes(before);
  });

  test('a discharging mouse and an unreadable power source do not stop work', async () => {
    const mouse = join(dbDir, 'mouse');
    const laptop = join(dbDir, 'laptop');
    for (const dir of [mouse, laptop]) {
      mkdirSync(dir);
      writeFileSync(join(dir, 'type'), 'Battery');
    }
    writeFileSync(join(mouse, 'scope'), 'Device');
    writeFileSync(join(mouse, 'status'), 'Discharging');
    expect(await linuxOnBattery(dbDir)).toBe(false);
    writeFileSync(join(laptop, 'status'), 'Discharging');
    expect(await linuxOnBattery(dbDir)).toBe(true);
  });

  test('limits busy work to one request a minute and outside text to a rolling hour', async () => {
    const batch = new IndexBatch();
    const model = new StubEmbedder(2);
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(0);
      const texts = Array<string>(32).fill('x'.repeat(500));
      expect(await batch.send(model, true, 'busy', texts)).toHaveLength(32);
      clock.mockReturnValue(59999);
      expect(await batch.send(model, true, 'busy', texts)).toEqual([]);
      clock.mockReturnValue(60000);
      expect(await batch.send(model, true, 'busy', texts)).toHaveLength(32);
      for (let i = 2; i < 125; i++)
        await batch.send(model, true, 'idle', texts);
      expect(await batch.send(model, true, 'idle', texts)).toEqual([]);
      expect(await batch.send(model, false, 'idle', texts)).toHaveLength(32);
      clock.mockReturnValue(3600000);
      expect(await batch.send(model, true, 'idle', texts)).toHaveLength(32);
    } finally {
      clock.mockRestore();
    }
  });

  test('defers work on battery, while answering and after a provider refusal', async () => {
    const { worker, state, sent, indexed } = await fixture();
    await worker.refresh();
    state.battery = true;
    await worker.tick();
    state.battery = false;
    state.answering = true;
    await worker.tick();
    expect(sent).not.toHaveBeenCalled();
    state.answering = false;
    sent.mockRejectedValueOnce(new Error('Rate limited'));
    await worker.tick();
    await worker.tick();
    expect(worker.status().notice).toMatch(/try again/);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(indexed()).toEqual([]);
  });

  test('one outside refusal backs off without waiting for a manual retry', async () => {
    const { worker, state, sent, indexed } = await fixture();
    state.connection = outside;
    state.agreement = searchDestination(outside);
    const clock = vi.spyOn(Date, 'now');
    try {
      const started = Date.now();
      clock.mockReturnValue(started);
      sent
        .mockRejectedValueOnce(new Error('Busy'))
        .mockRejectedValueOnce(new Error('Still busy'));
      await worker.refresh();
      await worker.tick();
      clock.mockReturnValue(started + 15_000);
      await worker.tick();
      clock.mockReturnValue(started + 30_000);
      await worker.tick();
      expect(sent).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(started + 45_000);
      await worker.tick();
      expect(indexed()).toEqual([threadId]);
      expect(worker.status().notice).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  test('rebuildRoot indexes conversation records; search hits re-resolve through adapterFor(rootId).get(recordId)', async () => {
    const persistence = new FakeRootPersistence();
    const storeProvider = new KnowledgeStoreProvider(persistence);

    const sessionReader = new FakeSessionReader([
      {
        threadId: 'aaaaaaaa-1111-4111-8111-111111111111',
        agentSlug: 'claude',
        title: 'Sourdough starter troubleshooting',
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:05:00.000Z',
        messages: [
          textMessage(
            'm1',
            'user',
            'My starter has stopped rising, what should I check?',
          ),
          textMessage(
            'm2',
            'assistant',
            'Feed it daily with equal parts flour and water.',
          ),
        ],
      },
      {
        threadId: 'bbbbbbbb-2222-4222-8222-222222222222',
        agentSlug: 'codex',
        title: 'Vector index tradeoffs',
        createdAt: '2026-08-02T00:00:00.000Z',
        updatedAt: '2026-08-02T00:05:00.000Z',
        messages: [
          textMessage('m1', 'user', 'HNSW vs IVF for a small corpus?'),
          textMessage(
            'm2',
            'assistant',
            'HNSW trades memory for speed versus IVF partitioning.',
          ),
        ],
      },
    ]);
    const fileStores = new Map<string, ConversationFileStoreReader>();

    // Register the read-only root as at personal startup.
    await ensureConversationKnowledgeRoot({
      provider: storeProvider,
      persistence,
      sessionReader,
      fileStores,
      getUserId: () => 'user-1',
      projectHomeDir: dbDir,
    });

    const root = await storeProvider.getRoot(CONVERSATION_ROOT_ID);
    expect(root).not.toBeNull();

    const embedder = new StubEmbedder(16);
    const result = await indexProvider.rebuildRoot(CONVERSATION_ROOT_ID, {
      store: storeProvider,
      embedder,
    });

    expect(result.records).toBe(2);
    expect(result.chunks).toBeGreaterThanOrEqual(2);

    // Query with the exact embedding of the FIRST real chunk `rebuildRoot`
    // itself derived from the sourdough conversation's record body (same
    // `chunkKnowledgeText` call the rebuild path uses) — guaranteed distance
    // 0 against itself (deterministic embedder), so it must rank first.
    const adapter = await storeProvider.adapterFor(CONVERSATION_ROOT_ID);
    const sourdoughRecord = await adapter.get(
      'aaaaaaaa-1111-4111-8111-111111111111',
    );
    expect(sourdoughRecord).not.toBeNull();
    const [expectedFirstChunk] = chunkKnowledgeText(sourdoughRecord!.body);
    const [queryVector] = await embedder.embed([expectedFirstChunk]);
    const hits = await indexProvider.search(queryVector, {
      topK: 1,
      rootIds: [CONVERSATION_ROOT_ID],
      threshold: -1,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0].rootId).toBe(CONVERSATION_ROOT_ID);
    expect(hits[0].score).toBeCloseTo(1, 5);

    // Recall-parity: never trust the hit itself — re-resolve through the
    // adapter, exactly like `knowledge-index-routes.ts`'s search route does.
    const record = await adapter.get(hits[0].recordId);
    expect(record).not.toBeNull();
    expect(record?.id).toBe('aaaaaaaa-1111-4111-8111-111111111111');
    expect(record?.title).toBe('Sourdough starter troubleshooting');
    expect(record?.category).toBe('conversation');
  });
});
