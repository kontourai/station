import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { putProject } from '../../../domain/__tests__/file-storage-test-helpers.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { LanceDBProvider } from '../../../providers/lancedb-provider.js';
import { createKnowledgeRoutes } from '../../../routes/knowledge/knowledge.js';
import { KnowledgeService } from '../knowledge-service.js';

/**
 * With **Write files** off, the search store holds the only copy of a
 * document's text. A change must not cost it: the real store, which takes
 * nothing while `full` is set.
 */
const temp = trackTempDirs();
afterEach(() => vi.unstubAllEnvs());

class Store extends LanceDBProvider {
  full = false;
  override async addDocuments(
    ...input: Parameters<LanceDBProvider['addDocuments']>
  ) {
    if (this.full) throw new Error('ENOSPC: no space left on device');
    return super.addDocuments(...input);
  }
}

async function station() {
  const home = temp('station-change-');
  vi.stubEnv('STATION_HOME', home);
  const storage = new FileStorageAdapter(home);
  await putProject(storage, {
    id: 'pier-id',
    slug: 'pier',
    name: 'Pier',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    knowledgeNamespaces: [
      { id: 'field', label: 'Field notes', behavior: 'rag', writeFiles: false },
    ],
  });
  const store = new Store({ dataDir: join(home, 'vectordb') });
  const knowledge = new KnowledgeService(
    () => store,
    () =>
      ({
        embed: async (texts: string[]) => texts.map(() => [1, 0]),
      }) as never,
    home,
    storage,
  );
  const app = new Hono().route(
    '/projects/:slug/knowledge',
    createKnowledgeRoutes(knowledge),
  );
  const { id } = await knowledge.uploadDocument(
    'pier',
    'hours.md',
    'The harbour opens at six.',
    'upload',
    'field',
  );
  return {
    store,
    change: async (body: object) => {
      const answer = await app.request(
        `/projects/pier/knowledge/ns/field/${id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      return { status: answer.status, body: (await answer.json()) as unknown };
    },
    read: () => knowledge.getDocumentContent('pier', id, 'field'),
    listed: async () => (await knowledge.listDocuments('pier', 'field'))[0],
    found: async () =>
      (await knowledge.searchDocuments('pier', 'harbour', 5, 'field')).map(
        ({ text }) => text,
      ),
  };
}

test('a change that can not be stored says so and leaves the old text in place', async () => {
  const { store, change, read, found } = await station();
  store.full = true;
  expect(await change({ content: 'The harbour opens at seven.' })).toEqual({
    status: 503,
    body: {
      success: false,
      code: 'knowledge_text_not_stored',
      error: 'Couldn’t store this document’s text. Try again.',
    },
  });
  expect(await read()).toBe('The harbour opens at six.');
  expect(await found()).toEqual(['The harbour opens at six.']);
  store.full = false;
  expect(
    (await change({ content: 'The harbour opens at seven.' })).status,
  ).toBe(200);
  expect(await read()).toBe('The harbour opens at seven.');
});

test('a change of only what is said about a document keeps its text', async () => {
  const { change, read, listed, found } = await station();
  expect((await change({ metadata: { status: 'enhanced' } })).status).toBe(200);
  expect(await listed()).toMatchObject({
    metadata: { status: 'enhanced' },
    updatedAt: expect.any(String),
  });
  expect(await read()).toBe('The harbour opens at six.');
  expect(await found()).toEqual(['The harbour opens at six.']);
});

test('a shorter text leaves nothing of the longer one', async () => {
  const { change, read, found } = await station();
  const long = Array.from(
    { length: 400 },
    (_, line) => `Line ${line} says when the harbour opens.`,
  ).join('\n\n');
  await change({ content: long });
  expect((await found()).length).toBeGreaterThan(1);
  await change({ content: 'The harbour is closed.' });
  expect(await read()).toBe('The harbour is closed.');
  expect(await found()).toEqual(['The harbour is closed.']);
});
