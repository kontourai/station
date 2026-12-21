import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  KitRecord,
  KnowledgeAdapterDescriptor,
  KnowledgeStoreRoot,
} from '@kontourai/station-contracts/knowledge-store';
import { knowledgeRootIncarnationKey } from '@kontourai/station-shared/knowledge-root-identity';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import {
  createMarkdownFolderDescriptor,
  markdownFolderIdentity,
} from '../../../knowledge-store/adapters/markdown-folder.js';
import { ReadOnlyStoreError } from '../../../knowledge-store/errors.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { guardProjectResponse } from '../../../services/projects/project-response-guard.js';
import { createKnowledgeRecordRoutes } from '../knowledge-record-routes.js';

/** In-memory fake mirroring the FileStorageAdapter root-persistence methods -
 * same fixture shape used by knowledge-store.routes.test.ts and
 * knowledge-index.routes.test.ts. */
class FakeRootPersistence {
  private roots: KnowledgeStoreRoot[] = [];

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

describe('knowledge-record routes', () => {
  let storeDir: string;
  let persistence: FakeRootPersistence;
  let store: KnowledgeStoreProvider;
  let rootId: string;

  beforeEach(async () => {
    storeDir = mkdtempSync(join(tmpdir(), 'knowledge-record-routes-store-'));
    persistence = new FakeRootPersistence();
    store = new KnowledgeStoreProvider(persistence);
    const root = await store.createRoot({
      scope: { kind: 'personal' },
      adapterId: 'kit-default-store',
      storeRoot: storeDir,
      displayName: 'Personal knowledge',
    });
    rootId = root.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(storeDir, { recursive: true, force: true });
  });

  function routesApp() {
    return createKnowledgeRecordRoutes({ store });
  }

  async function createRecord(
    app: ReturnType<typeof routesApp>,
    overrides: Record<string, unknown> = {},
  ) {
    const res = await app.request(`/roots/${rootId}/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'raw',
        title: 'Meeting transcript',
        body: 'raw transcript body',
        category: 'meeting-notes',
        provenance: { agent: 'station.meeting-notes.capture' },
        ...overrides,
      }),
    });
    const body = await readJson<{ success: boolean; data: KitRecord }>(res);
    return { res, body };
  }

  test('a capture cannot follow a disconnected root into a new registration under the same ID', async () => {
    const actual = new KnowledgeStoreProvider(new FileStorageAdapter(storeDir));
    const options = {
      scope: { kind: 'personal' } as const,
      storeRoot: join(storeDir, 'notes'),
      adapterId: 'kit-default-store',
      displayName: 'Local notes',
    };
    const root = await actual.createRoot(options);
    expect(root.id).toBe(rootId);
    const stale = await createRecord(
      createKnowledgeRecordRoutes({ store: actual }),
      { expectedRegistrationId: 'old-registration' },
    );
    expect(stale.res.status).toBe(409);
    const app = createKnowledgeRecordRoutes({
      store: actual,
      mayUseRoot: async () => {
        await actual.removeRoot(root.id);
        await actual.createRoot(options);
        return true;
      },
    });
    const { res } = await createRecord(app);
    const next = await actual.getRoot(root.id);
    expect(next?.id).toBe(root.id);
    expect(next?.registrationId).not.toBe(root.registrationId);
    expect(res.status).toBe(409);
    expect(await (await actual.adapterFor(root.id)).listByType('raw')).toEqual(
      [],
    );
  });

  test('record authorization does not intercept sibling graph sync', async () => {
    const authorize = vi.fn(async () => false);
    const app = new Hono();
    app.route(
      '/',
      createKnowledgeRecordRoutes({ store, mayUseRoot: authorize }),
    );
    app.post('/roots/:rootId/graph/neo4j-sync', (c) =>
      c.json({ success: true }),
    );
    const response = await app.request(`/roots/${rootId}/graph/neo4j-sync`, {
      method: 'POST',
    });
    expect(response.status).toBe(200);
    expect(authorize).not.toHaveBeenCalled();
    const denied = await app.request(`/roots/${rootId}/graph`);
    expect(denied.status).toBe(403);
    expect(authorize).toHaveBeenCalledOnce();
  });

  test('guarded reads refuse a missing initial root before later registration can bypass delivery checks', async () => {
    const getRoot = vi.spyOn(store, 'getRoot');
    getRoot.mockResolvedValueOnce(null);
    const authorize = vi.fn(async () => true);
    const guard = vi.fn(
      async (
        _request: Request,
        _roots: readonly KnowledgeStoreRoot[],
        response: Response,
      ) => response,
    );
    const adapter = vi.spyOn(store, 'adapterFor');
    const app = createKnowledgeRecordRoutes({
      store,
      mayUseRoot: authorize,
      guardReadResponse: guard,
    });
    const response = await app.request(`/roots/${rootId}/graph`);
    expect(response.status).toBe(404);
    expect(authorize).not.toHaveBeenCalled();
    expect(adapter).not.toHaveBeenCalled();
    expect(guard).not.toHaveBeenCalled();
  });

  describe('create -> get -> link -> listByType round trip', () => {
    test('create writes a raw record, get resolves it, listByType lists it, link connects it to a compiled record', async () => {
      const app = routesApp();

      const { res: createRes, body: createBody } = await createRecord(app);
      expect(createRes.status).toBe(201);
      expect(createBody.success).toBe(true);
      expect(createBody.data.type).toBe('raw');
      expect(createBody.data.title).toBe('Meeting transcript');
      const rawId = createBody.data.id;

      // get
      const getRes = await app.request(`/roots/${rootId}/records/${rawId}`);
      const getBody = await readJson<{ success: boolean; data: KitRecord }>(
        getRes,
      );
      expect(getRes.status).toBe(200);
      expect(getBody.data.id).toBe(rawId);
      expect(getBody.data.body).toBe('raw transcript body');

      // listByType
      const listRes = await app.request(`/roots/${rootId}/records?type=raw`);
      const listBody = await readJson<{ success: boolean; data: KitRecord[] }>(
        listRes,
      );
      expect(listRes.status).toBe(200);
      expect(listBody.data).toHaveLength(1);
      expect(listBody.data[0].id).toBe(rawId);

      // create the compiled record with a provenance source link, then link it
      const { body: compiledBody } = await createRecord(app, {
        type: 'compiled',
        title: 'Meeting notes',
        body: 'compiled summary',
        category: 'meeting-notes',
        provenance: {
          agent: 'station.meeting-notes.compile',
          source_ids: [rawId],
        },
      });
      const compiledId = compiledBody.data.id;

      const linkRes = await app.request(
        `/roots/${rootId}/records/${compiledId}/links`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            links: [{ target_id: rawId, kind: 'source' }],
            evidence: { agent: 'station.meeting-notes.compile' },
          }),
        },
      );
      const linkBody = await readJson<{ success: boolean; data: KitRecord }>(
        linkRes,
      );
      expect(linkRes.status).toBe(200);
      expect(linkBody.data.links).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ target_id: rawId, kind: 'source' }),
        ]),
      );

      // listByType for compiled shows exactly the compiled record, with the link.
      const compiledListRes = await app.request(
        `/roots/${rootId}/records?type=compiled`,
      );
      const compiledListBody = await readJson<{
        success: boolean;
        data: KitRecord[];
      }>(compiledListRes);
      expect(compiledListBody.data).toHaveLength(1);
      expect(compiledListBody.data[0].links).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ target_id: rawId, kind: 'source' }),
        ]),
      );
    });
  });

  describe('POST /roots/:rootId/records validation', () => {
    test('missing required fields -> 400', async () => {
      const app = routesApp();
      const res = await app.request(`/roots/${rootId}/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'raw' }),
      });
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.success).toBe(false);
    });

    test('unknown type -> 400', async () => {
      const app = routesApp();
      const res = await app.request(`/roots/${rootId}/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'not-a-real-type',
          title: 't',
          body: 'b',
          category: 'meeting-notes',
          provenance: { agent: 'test' },
        }),
      });
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.error).toMatch(/type/i);
    });

    test('a traversal-shaped id in the body is rejected with 400, never reaching the adapter (SEC-1)', async () => {
      const app = routesApp();
      const res = await app.request(`/roots/${rootId}/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: '../../../evil',
          type: 'raw',
          title: 't',
          body: 'b',
          category: 'meeting-notes',
          provenance: { agent: 'test' },
        }),
      });
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/id/i);
    });

    test('a traversal-shaped links[].target_id in the body is rejected with 400 (SEC-1)', async () => {
      const app = routesApp();
      const res = await app.request(`/roots/${rootId}/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'raw',
          title: 't',
          body: 'b',
          category: 'meeting-notes',
          provenance: { agent: 'test' },
          links: [{ target_id: '../../etc/passwd', kind: 'source' }],
        }),
      });
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.error).toMatch(/target_id/i);
    });

    test('missing provenance.agent -> 400', async () => {
      const app = routesApp();
      const res = await app.request(`/roots/${rootId}/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'raw',
          title: 't',
          body: 'b',
          category: 'meeting-notes',
        }),
      });
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.error).toMatch(/provenance/i);
    });

    test('an invalid rootId shape -> 400', async () => {
      const app = routesApp();
      const res = await app.request(
        `/roots/${encodeURIComponent('bad\u0000id')}/records`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'raw',
            title: 't',
            body: 'b',
            category: 'meeting-notes',
            provenance: { agent: 'test' },
          }),
        },
      );
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.error).toMatch(/rootId/i);
    });
  });

  describe('GET /roots/:rootId/records/:id', () => {
    test('a traversal-shaped id path param is rejected with 400, never reaching the adapter (SEC-1)', async () => {
      const app = routesApp();
      const res = await app.request(
        `/roots/${rootId}/records/${encodeURIComponent('../../../etc/passwd')}`,
      );
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.error).toMatch(/id/i);
    });

    test('an unknown but safe-shaped id -> 404, not 500', async () => {
      const app = routesApp();
      const res = await app.request(
        `/roots/${rootId}/records/does-not-exist-00000000`,
      );
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(404);
      expect(body.success).toBe(false);
    });
  });

  describe('GET /roots/:rootId/records (listByType)', () => {
    test('missing type query param -> 400', async () => {
      const app = routesApp();
      const res = await app.request(`/roots/${rootId}/records`);
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.error).toMatch(/type/i);
    });

    test('empty root returns an empty list for a valid type, not an error', async () => {
      const app = routesApp();
      const res = await app.request(`/roots/${rootId}/records?type=raw`);
      const body = await readJson<{ success: boolean; data: KitRecord[] }>(res);
      expect(res.status).toBe(200);
      expect(body.data).toEqual([]);
    });
  });

  describe('POST /roots/:rootId/records/:id/links', () => {
    test('linking to a nonexistent target -> 404 (NOT_FOUND passthrough, not a generic 500)', async () => {
      const app = routesApp();
      const { body: createBody } = await createRecord(app);
      const sourceId = createBody.data.id;

      const res = await app.request(
        `/roots/${rootId}/records/${sourceId}/links`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            links: [{ target_id: 'does-not-exist-00000000', kind: 'source' }],
            evidence: { agent: 'test' },
          }),
        },
      );
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(404);
      expect(body.success).toBe(false);
    });

    test('missing evidence.agent -> 400', async () => {
      const app = routesApp();
      const { body: createBody } = await createRecord(app);
      const sourceId = createBody.data.id;

      const res = await app.request(
        `/roots/${rootId}/records/${sourceId}/links`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            links: [{ target_id: sourceId, kind: 'source' }],
          }),
        },
      );
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.error).toMatch(/evidence/i);
    });
  });

  describe('GET /roots/:rootId/graph', () => {
    test('pinned graphs use one bounded read and show only current sources, links and creation metadata', async () => {
      const actual = new KnowledgeStoreProvider(
        new FileStorageAdapter(storeDir),
      );
      const root = await actual.createRoot({
        scope: { kind: 'personal' },
        storeRoot: join(storeDir, 'notes'),
        adapterId: 'kit-default-store',
        displayName: 'Notes',
      });
      let enabled = true;
      const guard = vi.fn(
        async (
          _request: Request,
          _roots: readonly KnowledgeStoreRoot[],
          response: Response,
        ) => response,
      );
      const app = createKnowledgeRecordRoutes({
        store: actual,
        scopedRecallEnabled: () => enabled,
        guardReadResponse: guard,
      });
      const {
        body: { data: a },
      } = await createRecord(app, { title: 'Design' });
      const {
        body: { data: b },
      } = await createRecord(app, {
        title: 'Decision',
        links: [{ target_id: a.id, kind: 'related' }],
        provenance: { agent: 'station.personal-notes' },
        expectedRegistrationId: root.registrationId,
      });
      const {
        body: { data: c },
      } = await createRecord(app, {
        title: 'Summary',
        provenance: { agent: 'compiler', source_ids: [a.id, b.id] },
        links: [{ target_id: a.id, kind: 'source' }],
      });
      const expired = await createRecord(app, {
        title: 'Old',
        expires_at: '2001-01-01T00:00:00.000Z',
      });
      expect(expired.res.ok).toBe(true);
      const url = `/roots/${root.id}/graph?expectedRegistrationId=`;
      const read = vi.spyOn(
        await actual.adapterFor(root.id),
        'readRecordBatch',
      );
      expect((await app.request(`${url}stale`)).status).toBe(409);
      enabled = false;
      expect((await app.request(url + root.registrationId)).status).toBe(404);
      expect(read).not.toHaveBeenCalled();
      enabled = true;
      const response = await app.request(url + root.registrationId);
      expect(response.status).toBe(200);
      const { data } = await readJson<{
        data: { nodes: unknown[]; edges: unknown[] };
      }>(response);
      expect(data).toMatchObject({
        registrationId: root.registrationId,
        partial: false,
      });
      expect(data.nodes).toHaveLength(3);
      expect(data.nodes).toContainEqual(
        expect.objectContaining({
          title: 'Decision',
          agent: 'station.personal-notes',
          updatedAt: b.updated_at,
        }),
      );
      expect(JSON.stringify(data)).not.toContain('raw transcript body');
      expect(data.edges).toHaveLength(3);
      expect(data.edges).toEqual(
        expect.arrayContaining([
          { source: b.id, target: a.id, kind: 'related' },
          { source: c.id, target: a.id, kind: 'source' },
          { source: c.id, target: b.id, kind: 'source' },
        ]),
      );
      expect(read).toHaveBeenCalledExactlyOnceWith(
        1000,
        expect.any(AbortSignal),
      );
      expect(guard).toHaveBeenCalledExactlyOnceWith(
        expect.any(Request),
        [root],
        expect.any(Response),
      );
      guard.mockResolvedValueOnce(new Response(null, { status: 403 }));
      expect((await app.request(url + root.registrationId)).status).toBe(403);
    });

    test('a pinned Markdown graph rescans edits and suppresses ambiguous links when a file exceeds the read limit', async () => {
      const home = join(storeDir, 'home');
      const folder = join(storeDir, 'notes');
      mkdirSync(home);
      mkdirSync(folder);
      const index = join(folder, 'Index.md');
      writeFileSync(index, 'Private draft [[Plan]] [outside](../Plan.md)');
      writeFileSync(join(folder, 'Plan.md'), '[back](./Index.md)');
      writeFileSync(join(storeDir, 'Plan.md'), 'Off-root draft');
      const actual = new KnowledgeStoreProvider(new FileStorageAdapter(home));
      const enabled = () => true;
      actual.registerAdapter(createMarkdownFolderDescriptor(home, enabled));
      const root = await actual.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'markdown-folder',
        storeRoot: folder,
        displayName: 'Notes',
        folderIdentity: await markdownFolderIdentity(folder),
      });
      const app = new Hono();
      app.route(
        '/api/knowledge',
        createKnowledgeRecordRoutes({
          store: actual,
          scopedRecallEnabled: enabled,
          mayUseRoot: async (_, id, action) =>
            id === root.id && action === 'view',
          guardReadResponse: (_, [expected], response) =>
            guardProjectResponse(response, async () => {
              const current = await actual.getRoot(expected.id);
              return (
                !!current &&
                knowledgeRootIncarnationKey(current) ===
                  knowledgeRootIncarnationKey(expected)
              );
            }),
        }),
      );
      const url = `/api/knowledge/roots/${root.id}/graph?expectedRegistrationId=${root.registrationId}`;
      async function graph() {
        const response = await app.request(url);
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        const { data } = await readJson<{
          data: {
            registrationId: string;
            partial: boolean;
            nodes: { id: string; title: string }[];
            edges: unknown[];
          };
        }>(response);
        expect(data.registrationId).toBe(root.registrationId);
        expect(data.nodes.map((node) => node.title).sort()).toEqual([
          'Index.md',
          'Plan.md',
        ]);
        for (const node of data.nodes) expect(node).not.toHaveProperty('body');
        expect(JSON.stringify(data)).not.toMatch(
          /Private draft|Off-root draft|outside/,
        );
        return data;
      }

      const initial = await graph();
      expect(initial.partial).toBe(false);
      const ids = Object.fromEntries(
        initial.nodes.map((node) => [node.title, node.id]),
      );
      const back = {
        source: ids['Plan.md'],
        target: ids['Index.md'],
        kind: 'markdown',
      };
      expect(initial.edges).toHaveLength(2);
      expect(initial.edges).toEqual(
        expect.arrayContaining([
          { source: ids['Index.md'], target: ids['Plan.md'], kind: 'wikilink' },
          back,
        ]),
      );

      const large = join(folder, 'Large.md');
      writeFileSync(large, 'x'.repeat(64 * 1024 + 1));
      expect(await graph()).toMatchObject({ partial: true, edges: [back] });
      rmSync(large);
      expect(await graph()).toMatchObject({
        partial: false,
        edges: expect.arrayContaining(initial.edges),
      });
      writeFileSync(index, 'Private draft [[Gone]] [outside](../Plan.md)');
      expect(await graph()).toMatchObject({ partial: false, edges: [back] });

      const held = await app.request(url);
      expect(held.status).toBe(200);
      await actual.removeRoot(root.id, root);
      await expect(held.text()).rejects.toThrow(/authorization ended/);
    });

    test('a graph cannot follow a replacement registered during authorization', async () => {
      const actual = new KnowledgeStoreProvider(
        new FileStorageAdapter(storeDir),
      );
      const options = {
        scope: { kind: 'personal' as const },
        storeRoot: join(storeDir, 'notes'),
        adapterId: 'kit-default-store',
        displayName: 'Notes',
      };
      const root = await actual.createRoot(options);
      const app = createKnowledgeRecordRoutes({
        store: actual,
        scopedRecallEnabled: () => true,
        guardReadResponse: async (_req, _roots, res) => res,
        mayUseRoot: async () => {
          await actual.removeRoot(root.id);
          await actual.createRoot(options);
          return true;
        },
      });
      const response = await app.request(
        `/roots/${root.id}/graph?expectedRegistrationId=${root.registrationId}`,
      );
      expect(response.status).toBe(409);
    });

    test('a root with two linked records renders >=2 nodes and >=1 edge', async () => {
      const app = routesApp();
      const { body: rawBody } = await createRecord(app);
      const rawId = rawBody.data.id;
      const { body: compiledBody } = await createRecord(app, {
        type: 'compiled',
        title: 'Meeting notes',
        body: 'compiled summary',
        category: 'meeting-notes',
        links: [{ target_id: rawId, kind: 'source' }],
        provenance: {
          agent: 'station.meeting-notes.compile',
          source_ids: [rawId],
        },
      });
      const compiledId = compiledBody.data.id;

      const res = await app.request(`/roots/${rootId}/graph`);
      const body = await readJson<{
        success: boolean;
        data: {
          nodes: Array<{ id: string; type: string }>;
          edges: Array<{ source: string; target: string; kind: string }>;
        };
      }>(res);

      expect(res.status).toBe(200);
      expect(body.data.nodes.length).toBeGreaterThanOrEqual(2);
      expect(body.data.nodes.map((n) => n.id)).toEqual(
        expect.arrayContaining([rawId, compiledId]),
      );
      expect(body.data.edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: compiledId,
            target: rawId,
            kind: 'source',
          }),
        ]),
      );
    });

    test('an empty root returns an empty graph, not an error', async () => {
      const app = routesApp();
      const res = await app.request(`/roots/${rootId}/graph`);
      const body = await readJson<{
        success: boolean;
        data: { nodes: unknown[]; edges: unknown[] };
      }>(res);
      expect(res.status).toBe(200);
      expect(body.data).toEqual({ nodes: [], edges: [] });
    });
  });

  // archive#1879: a read-only projection adapter (e.g. the conversation-history
  // root landed in W2) throws `ReadOnlyStoreError` from every mutation verb. This
  // fake stands in for that adapter shape so the 405 mapping is proven here,
  // independent of the real conversation-store adapter's own test suite.
  describe('a read-only projection adapter -> 405, not a generic 500', () => {
    async function readOnlyRootId(): Promise<string> {
      const readOnlyDescriptor: KnowledgeAdapterDescriptor = {
        id: 'fake-read-only-store',
        displayName: 'Fake read-only store',
        create: async () => ({
          create: async () => {
            throw new ReadOnlyStoreError('create');
          },
          update: async () => {
            throw new ReadOnlyStoreError('update');
          },
          link: async () => {
            throw new ReadOnlyStoreError('link');
          },
          propose: async () => {
            throw new ReadOnlyStoreError('propose');
          },
          apply: async () => {
            throw new ReadOnlyStoreError('apply');
          },
          reject: async () => {
            throw new ReadOnlyStoreError('reject');
          },
          supersede: async () => {
            throw new ReadOnlyStoreError('supersede');
          },
          retire: async () => {
            throw new ReadOnlyStoreError('retire');
          },
          get: async () => null,
          getLinks: async () => ({ forward: [], reverse: [] }),
          listByCategory: async () => [],
          listByType: async () => [],
        }),
      };
      store.registerAdapter(readOnlyDescriptor);
      const readOnlyStoreDir = mkdtempSync(
        join(tmpdir(), 'knowledge-record-routes-readonly-'),
      );
      const root = await store.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'fake-read-only-store',
        storeRoot: readOnlyStoreDir,
        displayName: 'Fake read-only store',
      });
      return root.id;
    }

    test('POST /roots/:rootId/records -> 405', async () => {
      const app = routesApp();
      const readOnlyId = await readOnlyRootId();
      const res = await app.request(`/roots/${readOnlyId}/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'raw',
          title: 't',
          body: 'b',
          category: 'conversation',
          provenance: { agent: 'test' },
        }),
      });
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(405);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/read-only/i);
    });

    test('POST /roots/:rootId/records/:id/links -> 405', async () => {
      const app = routesApp();
      const readOnlyId = await readOnlyRootId();
      const res = await app.request(
        `/roots/${readOnlyId}/records/some-id-00000000/links`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            links: [{ target_id: 'some-id-00000000', kind: 'source' }],
            evidence: { agent: 'test' },
          }),
        },
      );
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(405);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/read-only/i);
    });
  });

  test('corrupt retained transaction authority fails closed with stable 503 copy', async () => {
    const app = routesApp();
    const { body: created } = await createRecord(app);
    writeFileSync(
      join(storeDir, '.station-knowledge-transaction.json'),
      '{operator detail that must not cross the route',
      'utf8',
    );

    const response = await app.request(
      `/roots/${rootId}/records/${created.data.id}`,
    );
    expect(response.status).toBe(503);
    expect(await readJson(response)).toEqual({
      success: false,
      error:
        'Knowledge store is unavailable until its persisted state is repaired.',
    });
  });
});
