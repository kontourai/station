import { expect, test } from 'vitest';
import {
  pastChatAgreement,
  searchDestination,
  searchDestinationLabel,
} from '../../../knowledge-index/search-destination.js';
import { createCrossProjectKnowledgeRoutes } from '../knowledge.js';
import { runsOnThisComputer } from '../knowledge-cross-project.js';

test('the old switch can refuse search but cannot allow an outside destination', () => {
  const saved = { pastChatSearchDestination: 'a'.repeat(64) };
  expect(pastChatAgreement(null)).toBeUndefined();
  expect(pastChatAgreement({ knowledgeStores: true })).toBeUndefined();
  expect(pastChatAgreement({ knowledgeStores: false })).toBe(false);
  expect(pastChatAgreement({ ...saved, knowledgeStores: false })).toBe(false);
  expect(pastChatAgreement(saved)).toBe(saved.pastChatSearchDestination);
});

const at = (type: string, baseUrl?: string) =>
  runsOnThisComputer({ type, config: baseUrl ? { baseUrl } : {} } as never);

test('only a model known to run here counts as here', () => {
  expect(at('ollama')).toBe(true);
  expect(at('ollama', 'http://127.0.0.1:11434')).toBe(true);
  expect(at('ollama', 'http://studio.local:11434')).toBe(false);
  expect(at('ollama', 'https://ollama.example.com')).toBe(false);
  expect(at('ollama', 'not an address')).toBe(false);
  // A server here that speaks OpenAI's language may pass the text on.
  expect(at('openai-compat', 'http://localhost:4000/v1')).toBe(false);
  expect(at('bedrock')).toBe(false);
});

test('a cloud model needs a choice even through loopback and changing the provider invalidates it', () => {
  const conn = {
    name: 'Work',
    id: 'first',
    type: 'ollama',
    config: { baseUrl: 'http://127.0.0.1:11434', model: 'embed:cloud' },
  };
  expect(runsOnThisComputer(conn)).toBe(false);
  expect(searchDestination(conn)).toMatch(/^[a-f0-9]{64}$/);
  expect(searchDestination({ ...conn, id: 'second' })).not.toEqual(
    searchDestination(conn),
  );
  expect(searchDestination({ ...conn, type: 'openai-compat' })).not.toEqual(
    searchDestination(conn),
  );
  expect(
    searchDestinationLabel({
      ...conn,
      config: {
        baseUrl: 'https://name:secret@somewhere.example:8080/path?key=abc',
      },
    }),
  ).toBe('Work (somewhere.example:8080)');
});

test('the route mounted by Station includes current search progress in status', async () => {
  const app = createCrossProjectKnowledgeRoutes(
    { listDocuments: async () => [] } as never,
    { listProjects: () => [] } as never,
    { listProviderConnections: () => [] } as never,
    () => ({ enabled: true, added: 17 }),
  );
  const response = await app.request('/status');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    data: { automaticSearch: { enabled: true, added: 17 } },
  });
});

test.each(['/status', '/search'])(
  '%s reads only the admitted Projects and rechecks their identity at delivery',
  async (path) => {
    const privateProject = { id: 'alpha', slug: 'alpha', name: 'Private' };
    const shared = { id: 'beta', slug: 'beta', name: 'Shared' };
    let readable = [shared];
    const reads: string[] = [];
    const documents = async (slug: string) => {
      reads.push(slug);
      return [{ chunkCount: 2, createdAt: '2026-10-01T00:00:00Z' }];
    };
    const app = createCrossProjectKnowledgeRoutes(
      { listDocuments: documents, searchDocuments: documents } as never,
      {
        listProjects: async (request) =>
          request.headers.get('x-test-person') === 'member'
            ? readable
            : [privateProject, shared],
      },
      { listProviderConnections: () => [] } as never,
    );
    const read = () =>
      app.request(path, {
        method: path === '/search' ? 'POST' : 'GET',
        headers: {
          'x-test-person': 'member',
          'Content-Type': 'application/json',
        },
        ...(path === '/search' && {
          body: JSON.stringify({ query: 'fixture' }),
        }),
      });
    const control = await read();
    expect(control.status).toBe(200);
    expect(await control.json()).toMatchObject({
      data:
        path === '/search'
          ? [{ projectSlug: shared.slug }]
          : { stats: { projectCount: 1, lastIndexedProjectName: shared.name } },
    });
    expect(reads).toEqual(['beta']);
    for (const changed of [
      [],
      [{ ...shared, id: 'replacement' }],
      [{ ...shared, slug: 'moved' }],
    ]) {
      readable = [shared];
      const pending = await read();
      expect(pending.status).toBe(200);
      readable = changed;
      await expect(pending.text()).rejects.toThrow('authorization ended');
    }
    readable = [];
    reads.length = 0;
    const empty = await read();
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({
      data:
        path === '/search'
          ? []
          : { stats: { projectCount: 0, lastIndexedProjectName: null } },
    });
    expect(reads).toEqual([]);
  },
);
