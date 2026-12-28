import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { IEmbeddingProvider } from '@kontourai/station-contracts/knowledge-index';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  CONVERSATION_ROOT_ID,
  type ConversationSessionReader,
} from '../../knowledge-store/adapters/conversation-store.js';
import { ensureConversationKnowledgeRoot } from '../../knowledge-store/conversation-root-bootstrap.js';
import { KnowledgeStoreProvider } from '../../knowledge-store/knowledge-store-provider.js';
import { createKnowledgeIndexRoutes } from '../../routes/knowledge/knowledge-index-routes.js';
import { ChatsLeftInIndex } from '../../services/orchestration/chats-left-in-index.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { forgetChatsInIndex } from '../forget-chats.js';
import { SqliteVecIndexProvider } from '../sqlite-vec-index-provider.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const makeTempDir = trackTempDirs();
// Windows keeps a folder with an open file in it.
const opened: SqliteVecIndexProvider[] = [];
afterEach(() => {
  for (const index of opened.splice(0)) index.close();
});
const WORD = 'quokkalighthouse';
const TITLE = 'numbatferry';
const query = [0.1, 0.2, 0.3, 0.4];

/** Two chats, indexed as Station does it. */
async function setup() {
  const folder = join(makeTempDir('station-forget-chats-'), 'knowledge-index');
  const dbPath = join(folder, 'index.db');
  const chats = new Map([
    ['conversation:one', { title: TITLE, text: `The ${WORD} opens at six.` }],
    ['conversation:two', { title: 'Harbour', text: 'The wombatpier is shut.' }],
  ]);
  const at = '2026-12-24T10:00:00.000Z';
  const sessionReader: ConversationSessionReader = {
    listSessionReadModel: async () =>
      [...chats.keys()].map((id) => ({
        threadId: `session-of-${id}`,
        assignedAgentSlug: 'station',
      })),
    sessionQueries: {
      read: async ({ threadId }: { threadId: string }) => {
        const id = threadId.replace('session-of-', '');
        const chat = chats.get(id);
        if (!chat) return { status: 'not-found' };
        return {
          status: 'found',
          conversation: {
            id,
            agentSlug: 'station',
            title: chat.title,
            createdAt: at,
            updatedAt: at,
            messageCount: 1,
            mutable: false,
          },
          messages: [
            {
              id: 'm',
              role: 'user',
              parts: [{ type: 'text', text: chat.text }],
            },
          ],
        };
      },
    } as unknown as ConversationSessionReader['sessionQueries'],
  };
  const roots: KnowledgeStoreRoot[] = [];
  const persistence = {
    listKnowledgeStoreRoots: () => [...roots],
    saveKnowledgeStoreRoot: (root: KnowledgeStoreRoot) => {
      roots.push(root);
    },
    removeKnowledgeStoreRoot: () => {},
  };
  const store = new KnowledgeStoreProvider(persistence);
  await ensureConversationKnowledgeRoot({
    provider: store,
    persistence,
    sessionReader,
    fileStores: new Map(),
    getUserId: () => 'owner',
    projectHomeDir: folder,
    knowledgeStoresEnabled: true,
  });
  const index = new SqliteVecIndexProvider({ dbPath });
  opened.push(index);
  const embedder = (whileEmbedding = async () => {}): IEmbeddingProvider => ({
    id: 'test',
    displayName: 'Test',
    dimensions: () => 4,
    embed: async (texts) => {
      await whileEmbedding();
      return texts.map(() => query);
    },
  });
  const rebuild = (whileEmbedding?: () => Promise<void>) =>
    index.rebuildRoot(CONVERSATION_ROOT_ID, {
      store,
      embedder: embedder(whileEmbedding),
    });
  /** What a person sees who searches. */
  const searched = async () => {
    const app = createKnowledgeIndexRoutes({
      store,
      indexProvider: index,
      dataDir: folder,
      getEmbedder: () => embedder(),
    });
    const response = await app.request('/index/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'when does it open' }),
    });
    const { data } = (await response.json()) as {
      data: { recordId: string }[];
    };
    return data.map(({ recordId }) => recordId).sort();
  };
  const found = async () =>
    (await index.search(query, { topK: 10 })).map(({ recordId }) => recordId);
  /** The index's files, the write-ahead one included, that hold `word`. */
  const holding = (word: string) =>
    readdirSync(folder).filter((name) =>
      readFileSync(join(folder, name)).includes(word),
    );
  return { folder, dbPath, chats, index, rebuild, found, searched, holding };
}

test('nothing of a deleted chat stays in the index, and the others do', async () => {
  const f = await setup();
  await f.rebuild();
  f.chats.delete('conversation:one');
  expect(f.holding(WORD)).not.toEqual([]);
  expect(f.holding(TITLE)).not.toEqual([]);
  // As the deletion of a chat names it: its Sessions, and the chat itself.
  const ids = ['session-of-conversation:one', 'conversation:one'];
  await forgetChatsInIndex(f.index, ids);
  expect(f.holding(WORD)).toEqual([]);
  expect(f.holding(TITLE)).toEqual([]);
  expect(await f.found()).toEqual(['conversation:two']);
  // Repeated, for example after a restart.
  await forgetChatsInIndex(f.index, ids);
  expect(f.holding('wombatpier')).not.toEqual([]);
});

test('a rebuild that read the chat before does not bring it back', async () => {
  const f = await setup();
  await f.rebuild();
  // The chat is still in what this rebuild has read, twice.
  await f.rebuild(() => forgetChatsInIndex(f.index, ['conversation:one']));
  expect(f.holding(WORD)).toEqual([]);
  expect(await f.found()).toEqual(['conversation:two']);
});

test('says so while something else uses the index, and finishes the next time', async () => {
  const f = await setup();
  await f.rebuild();
  const reader = new DatabaseSync(f.dbPath);
  reader.exec('BEGIN');
  reader.prepare('SELECT * FROM index_meta').all();
  const forget = () => forgetChatsInIndex(f.index, ['conversation:one']);
  await expect(forget()).rejects.toThrow('in use');
  // Gone from every search all the same.
  expect(await f.found()).toEqual(['conversation:two']);
  reader.exec('ROLLBACK');
  reader.close();
  await forget();
  expect(f.holding(WORD)).toEqual([]);
});

test('makes no index where there is none', async () => {
  const f = await setup();
  await forgetChatsInIndex(f.index, ['conversation:one']);
  expect(existsSync(f.dbPath)).toBe(false);
});

test('a chat deleted while the index is locked is not found, and its words go after the next start', async () => {
  const f = await setup();
  await f.rebuild();
  expect(await f.searched()).toEqual(['conversation:one', 'conversation:two']);
  const events = () => new EventStore(join(f.folder, 'orchestration.sqlite'));
  /** One run of Station: its list and its own connection to the index. */
  const start = (store: EventStore, index: SqliteVecIndexProvider) =>
    new ChatsLeftInIndex({
      store: store.chatsLeftInIndex,
      forget: (ids) => forgetChatsInIndex(index, ids),
      logger: { warn: vi.fn() },
    });
  const writer = new DatabaseSync(f.dbPath);
  writer.exec('BEGIN IMMEDIATE');
  const before = events();
  const first = start(before, f.index);
  f.chats.delete('conversation:one');
  await expect(first.forget(['conversation:one'])).rejects.toThrow('locked');
  // The words are still there, and nobody finds them.
  expect(await f.found()).toContain('conversation:one');
  expect(await f.searched()).toEqual(['conversation:two']);
  first.stop();
  before.close();
  f.index.close();
  writer.exec('ROLLBACK');
  writer.close();
  expect(f.holding(WORD)).not.toEqual([]);

  const after = events();
  const index = new SqliteVecIndexProvider({ dbPath: f.dbPath });
  opened.push(index);
  const next = start(after, index);
  next.soon();
  await vi.waitFor(() => expect(after.chatsLeftInIndex.all()).toEqual([]));
  expect(f.holding(WORD)).toEqual([]);
  expect(f.holding(TITLE)).toEqual([]);
  expect(f.holding('wombatpier')).not.toEqual([]);
  next.stop();
  after.close();
  index.close();
  // The locked index is waited for once, five seconds.
}, 30_000);
