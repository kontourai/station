import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IEmbeddingProvider } from '@kontourai/station-contracts/knowledge-index';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import { getLoadablePath } from 'sqlite-vec';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { SqliteVecIndexProvider } from '../../../knowledge-index/sqlite-vec-index-provider.js';
import {
  createMarkdownFolderDescriptor,
  markdownFolderIdentity,
} from '../../../knowledge-store/adapters/markdown-folder.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { guardProjectResponse } from '../../../services/projects/project-response-guard.js';
import { createKnowledgeIndexRoutes } from '../knowledge-index-routes.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (
    path: string,
    options?: { allowExtension?: boolean },
  ) => {
    exec(sql: string): void;
    prepare(sql: string): { run: (...args: unknown[]) => unknown };
    loadExtension(path: string): void;
    close(): void;
  };
};

/** In-memory fake mirroring the FileStorageAdapter root-persistence methods —
 * same fixture shape used by `knowledge-store-provider.test.ts` and
 * `sqlite-vec-index-provider.test.ts`. */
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

/** A pure, deterministic function of the input text — no network, no
 * randomness. Copied from `sqlite-vec-index-provider.test.ts`'s own fixture. */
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

  /** `model` changes only the declared identity, never the vectors: a
   * same-width model swap must be caught by identity, not by vector drift. */
  constructor(
    private readonly dim: number = 4,
    private readonly model: string = 'stub-v1',
  ) {}

  dimensions(): number {
    return this.dim;
  }

  embeddingIdentity(): string {
    return `stub-embedder:model=${this.model}`;
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => deterministicVector(t, this.dim));
  }
}

describe('knowledge-index routes', () => {
  let storeDir: string;
  let dataDir: string;
  let indexDbPath: string;
  let persistence: FakeRootPersistence;
  let store: KnowledgeStoreProvider;
  let indexProvider: SqliteVecIndexProvider;
  let embedder: StubEmbedder;

  beforeEach(() => {
    storeDir = mkdtempSync(join(tmpdir(), 'knowledge-index-routes-store-'));
    dataDir = mkdtempSync(join(tmpdir(), 'knowledge-index-routes-data-'));
    indexDbPath = join(
      mkdtempSync(join(tmpdir(), 'knowledge-index-routes-db-')),
      'index.db',
    );
    persistence = new FakeRootPersistence();
    store = new KnowledgeStoreProvider(persistence);
    indexProvider = new SqliteVecIndexProvider({ dbPath: indexDbPath });
    embedder = new StubEmbedder(4);
  });

  afterEach(() => {
    indexProvider.close();
    rmSync(storeDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  function routesApp(overrideEmbedder: IEmbeddingProvider | null = embedder) {
    return createKnowledgeIndexRoutes({
      store,
      indexProvider,
      dataDir,
      getEmbedder: () => overrideEmbedder,
    });
  }

  test.each([
    ['/index/rebuild', { rootId: `root:memory:${'a'.repeat(64)}` }],
    [
      '/index/search',
      { query: 'memory', rootIds: [`root:memory:${'a'.repeat(64)}`] },
    ],
  ])(
    'disabled memory request to %s refuses before resolving an embedder',
    async (path, body) => {
      const getEmbedder = vi.fn(() => embedder);
      const app = createKnowledgeIndexRoutes({
        store,
        indexProvider,
        dataDir,
        getEmbedder,
        previewDisabledForRoot: (id) => id.startsWith('root:memory:'),
      });
      const response = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        code: 'feature_preview_disabled',
        previewId: 'private-memory',
      });
      expect(getEmbedder).not.toHaveBeenCalled();
    },
  );

  test('direct search pins the registration, ranks current records and bypasses the embedding connection', async () => {
    const actual = new KnowledgeStoreProvider(new FileStorageAdapter(dataDir));
    const root = await actual.createRoot({
      scope: { kind: 'personal' },
      storeRoot: storeDir,
      displayName: 'Notes',
      adapterId: 'kit-default-store',
    });
    const adapter = await actual.adapterFor(root.id);
    const note = {
      type: 'raw' as const,
      category: 'notes',
      provenance: { agent: 'writer' },
      title: 'Other',
      body: 'Release-check',
    };
    await adapter.create({
      ...note,
      id: 'prior',
      expires_at: '2020-01-01T00:00:00Z',
    });
    await adapter.create({ ...note, id: 'related' });
    await adapter.create({
      ...note,
      id: 'release-check',
      body: 'A different string',
    });
    let enabled = false;
    const getEmbedder = vi.fn(() => embedder);
    const app = createKnowledgeIndexRoutes({
      store: actual,
      indexProvider,
      dataDir,
      getEmbedder,
      scopedRecallEnabled: () => enabled,
    });
    const search = (registrationId = root.registrationId) =>
      app.request('/index/search', {
        method: 'POST',
        body: JSON.stringify({
          rootIds: [root.id],
          query: 'RELEASE-CHECK',
          localRegistrationId: registrationId,
        }),
      });
    expect((await search()).status).toBe(404);
    enabled = true;
    expect((await search('changed')).status).toBe(409);
    const result = await search();
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      index: { mode: 'local' },
      data: [{ recordId: 'release-check' }, { recordId: 'related' }],
    });
    // Keep one slot in the actual store's batch. The exact ID sorts last.
    const read = adapter.readRecordBatch!.bind(adapter);
    adapter.readRecordBatch = (_limit, ...args) => read(1, ...args);
    const bounded = await search();
    expect(bounded.status).toBe(200);
    expect(await bounded.json()).toMatchObject({
      index: { mode: 'local', scanLimitReached: true },
      data: [{ recordId: 'release-check' }],
    });
    expect(getEmbedder).not.toHaveBeenCalled();
  });

  test('a scoped question ranks complete evidence, dates and same-source links and quotes the matching passage', async () => {
    const actual = new KnowledgeStoreProvider(new FileStorageAdapter(dataDir));
    const root = await actual.createRoot({
      scope: { kind: 'personal' },
      storeRoot: storeDir,
      displayName: 'Notes',
      adapterId: 'kit-default-store',
    });
    const adapter = await actual.adapterFor(root.id);
    const add = (id: string, body: string, target?: string) =>
      adapter.create({
        id,
        type: 'raw',
        category: 'notes',
        provenance: { agent: 'writer' },
        title: id,
        body,
        ...(target && { links: [{ target_id: target, kind: 'references' }] }),
      });
    await add('a-unrelated', 'Who is the owner of this?');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));
      await add('a-budget', 'Apollo budget from PR #2345');
    } finally {
      vi.useRealTimers();
    }
    await add('z-budget', 'Apollo budget from PR #234');
    await add('ledger', 'Apollo archive', 'z-budget');
    await add('receipts', 'Invoices follow the supplier rules.');
    await add('terms', 'Invoices are retained for seven years.');
    await add('transit', 'The ferry travels 18 miles per crossing.');
    await add('unrelated', "I received my brother's letter.");
    await add('tablet', 'Sign in to Orion before syncing.');
    await add('a-misc', 'The Orion parking permits are blue.');
    await add('orion', 'Staff directory.');
    await add('db', 'PostgreSQLの更新日を記録する。');
    await add('minutes', 'Our meetings are recorded for the design review.');
    await add('schedules', '毎週火曜日の読書会は公園の東口で集合します。');
    await add(
      'hotfix',
      'PR#321 shipped in v1.7.2. See reçu_03.txt for details.',
    );
    await add('stock', 'Telescope 40 CAD.');
    await add('catalog', 'Telescope and tripod sizes.');
    await add('tram', 'The hill tram leaves by the lake. It has 14 seats.');
    await add('ferry', 'The river ferry leaves from the pier at 9:30 am.');
    await add('workshop', 'The kiln workshop has room for twelve guests.');
    await add('rental', 'The kayak rental price will be confirmed by email.');
    await add('launch', 'Launch window for ZZ-221 is awaiting approval.');
    await add('meeting', 'Attend the meeting on day 16.');
    await add('billing', 'billing.started deliveries use the first gateway.');
    await add(
      'other-version',
      'Release v3.10.21 uses the same gateway as v2.10.1.',
    );
    await add('handbook', 'The barcode scanner uses a rechargeable battery.');
    await add(
      'a-summary',
      'Team meeting notes on status, next actions, weekly updates and plans.',
    );
    await add(
      'z-instruments',
      'Team meeting: calibrate the anemometer every autumn.',
    );
    await add('a-rotation', 'Team meeting status.');
    await add('wrong-ticket', 'ENG-874 root cause and INC-8740');
    await add(
      'right-ticket',
      `INC-8740 root cause. ${'background '.repeat(80)}Review inc-874 in the dashboard.`,
    );
    await add(
      'runbook',
      `Apollo. ${'background '.repeat(80)}Apollo uses the staging gateway.`,
    );
    const app = createKnowledgeIndexRoutes({
      store: actual,
      indexProvider,
      dataDir,
      scopedRecallEnabled: () => true,
      getEmbedder: () => null,
    });
    const search = async (query: string) => {
      const result = await app.request('/index/search', {
        method: 'POST',
        body: JSON.stringify({ query, rootIds: [root.id] }),
      });
      expect(result.status).toBe(200);
      return (
        await readJson<{ data: { recordId: string; excerpt: string }[] }>(
          result,
        )
      ).data;
    };
    const matches = await search('What is the staging gateway for Apollo?');
    expect(matches[0]).toMatchObject({
      recordId: 'runbook',
      excerpt: expect.stringContaining('Apollo uses the staging gateway.'),
    });
    expect(matches.some((hit) => hit.recordId === 'a-unrelated')).toBe(false);
    expect(
      (await search('Orion signin instructions'))
        .map((hit) => hit.recordId)
        .sort(),
    ).toEqual(['orion', 'tablet']);
    expect(await search('INC-874 root cause')).toMatchObject([
      {
        recordId: 'right-ticket',
        excerpt: expect.stringContaining('Review inc-874 in the dashboard.'),
      },
    ]);
    expect(await search('OPS-874')).toEqual([]);
    expect(await search('読書会はどこに集合する？')).toMatchObject([
      { recordId: 'schedules', excerpt: expect.stringContaining('公園の東口') },
    ]);
    expect(await search('PostgreSQLの更新はいつ？')).toMatchObject([
      { recordId: 'db' },
    ]);
    expect((await search('recorded meetings'))[0].recordId).toBe('minutes');
    expect(
      await search('How do I recharge the barcode scanners?'),
    ).toMatchObject([{ recordId: 'handbook' }]);
    expect((await search('team meeting status anemometer'))[0].recordId).toBe(
      'z-instruments',
    );
    expect(await search('billing.cancelled deliveries')).toEqual([]);
    expect(await search('gateway v3.10.1')).toEqual([]);
    expect(await search('Attend the meeting on day 15')).toEqual([]);
    expect(await search('shipped in v1.2')).toEqual([]);
    expect(await search('How much does the telescope cost?')).toMatchObject([
      { recordId: 'stock', excerpt: expect.stringContaining('40 CAD') },
    ]);
    expect(await search('How much does kayak rental cost?')).toEqual([]);
    expect(await search('What date was ZZ-221 approved?')).toEqual([]);
    expect(await search('What time does the hill tram leave?')).toEqual([]);
    expect(
      (await search('What time does the river ferry leave?'))[0],
    ).toMatchObject({ recordId: 'ferry' });
    expect(
      (await search('How many guests fit in the kiln workshop?'))[0],
    ).toMatchObject({ recordId: 'workshop' });
    expect((await search('hill tram'))[0]).toMatchObject({ recordId: 'tram' });
    for (const query of ['#321', 'PR#321', 'reçu_03.txt', 'v1.7.2']) {
      expect(await search(query)).toMatchObject([{ recordId: 'hotfix' }]);
    }
    expect((await search('gateway v3.10.21'))[0].recordId).toBe(
      'other-version',
    );
    expect(await search('How long should I keep my invoices?')).toMatchObject([
      { recordId: 'terms', excerpt: expect.stringContaining('seven years') },
    ]);
    expect(await search("How far is my ferry's journey?")).toMatchObject([
      { recordId: 'transit' },
    ]);
    expect(await search("Where is my uncle's camera?")).toEqual([]);
    const question =
      'Analyze deployment rollout restart outage details root cause timeline impact severity owner notifications restart history review priority resolution on';
    expect(await search(`${question} INC-874`)).toMatchObject([
      { recordId: 'right-ticket' },
    ]);
    expect(await search(`${question} OPS-874`)).toEqual([]);
    expect(await search(`${question} #235`)).toEqual([]);
    expect((await search('PR #234')).map((hit) => hit.recordId)).toEqual([
      'z-budget',
    ]);
    expect((await search('Apollo budget'))[0]?.recordId).toBe('z-budget');
    expect((await search('earliest Apollo budget'))[0]?.recordId).toBe(
      'a-budget',
    );
    expect((await search('latest Apollo budget'))[0]?.recordId).toBe(
      'z-budget',
    );
    expect((await search('Which supplier invoice?'))[0]?.recordId).toBe(
      'receipts',
    );
    expect(
      (await search('Who could be handling suppliers?'))[0]?.recordId,
    ).toBe('receipts');
  });

  test('a pinned batch validates every registration before model work and fuses records across sources', async () => {
    const actual = new KnowledgeStoreProvider(new FileStorageAdapter(dataDir));
    const create = async (name: string) => {
      const root = await actual.createRoot({
        scope: { kind: 'personal' },
        storeRoot: join(storeDir, name),
        displayName: name,
        adapterId: 'kit-default-store',
      });
      const adapter = await actual.adapterFor(root.id);
      await adapter.create({
        id: 'release',
        type: 'raw',
        category: 'notes',
        provenance: { agent: 'writer' },
        title: name,
        body: `Release guide for ${name}`,
      });
      return root;
    };
    const first = await create('Mac');
    const second = await create('Windows');
    const rootIds = [second.id, first.id];
    const pins = [second.registrationId, first.registrationId];
    const embed = vi.spyOn(embedder, 'embed');
    let allowed = true;
    let currentModel = embedder;
    const app = createKnowledgeIndexRoutes({
      store: actual,
      indexProvider,
      dataDir,
      getEmbedder: () => currentModel,
      scopedRecallEnabled: () => true,
      mayReadHitRoot: (_, root) => allowed || root.id !== second.id,
      guardReadResponse: (_, roots, response) =>
        guardProjectResponse(
          response,
          async () => allowed || !roots.some((root) => root.id === second.id),
        ),
    });
    const search = (options: object) =>
      app.request('/index/search', {
        method: 'POST',
        body: JSON.stringify({ query: 'release', rootIds, ...options }),
      });
    expect((await search({ localRegistrationId: [pins[0]] })).status).toBe(400);
    expect(
      (await search({ localRegistrationId: pins, indexedRegistrationId: pins }))
        .status,
    ).toBe(400);
    expect(
      (await search({ indexedRegistrationId: pins, filter: { type: 'raw' } }))
        .status,
    ).toBe(400);
    expect(
      (await search({ indexedRegistrationId: pins, query: 'x'.repeat(1025) }))
        .status,
    ).toBe(400);
    expect(
      (
        await search({
          localRegistrationId: pins,
          rootIds: [first.id, first.id],
        })
      ).status,
    ).toBe(400);
    expect(
      (await search({ indexedRegistrationId: [...pins].reverse() })).status,
    ).toBe(409);
    allowed = false;
    expect((await search({ indexedRegistrationId: pins })).status).toBe(409);
    allowed = true;
    expect(
      await (await search({ localRegistrationId: pins })).json(),
    ).toMatchObject({
      data: [{ rootId: first.id }, { rootId: second.id }],
      index: { mode: 'local' },
    });
    expect(
      await (await search({ indexedRegistrationId: pins })).json(),
    ).toMatchObject({
      data: [{ recordId: 'release' }, { recordId: 'release' }],
      index: { mode: 'local', emptyIndex: true },
    });
    expect(embed).not.toHaveBeenCalled();
    const rebuilt = await app.request('/index/rebuild', {
      method: 'POST',
      body: '{}',
    });
    expect(rebuilt.status).toBe(200);
    embed.mockClear();
    const combined = await search({ indexedRegistrationId: pins });
    const body = await readJson<{
      data: { rootId: string; recordId: string }[];
    }>(combined);
    expect(body).toMatchObject({ index: { mode: 'hybrid' } });
    expect(body.data.map((hit) => hit.rootId).sort()).toEqual(
      [...rootIds].sort(),
    );
    expect(embed.mock.calls).toEqual([[['release']]]);
    // New text must be available to agents and the selected-source UI
    // before another rebuild. The exact ID outranks the vector neighbor.
    await (await actual.adapterFor(first.id)).create({
      id: 'latest-plan',
      type: 'raw',
      category: 'notes',
      title: 'Recent',
      provenance: { agent: 'writer' },
      body: 'Plan after the rebuild',
    });
    for (const indexedRegistrationId of [undefined, [first.registrationId]]) {
      // Supply a known neighbor above sqlite-vec's cosine threshold.
      embed.mockResolvedValueOnce([
        deterministicVector('Release guide for Mac', 4),
      ]);
      expect(
        await (
          await search({
            query: 'latest-plan',
            rootIds: [first.id],
            indexedRegistrationId,
          })
        ).json(),
      ).toMatchObject({
        data: [{ recordId: 'latest-plan' }, { recordId: 'release' }],
        index: { mode: 'hybrid' },
      });
    }
    for (const query of [
      'INC-874',
      'release #235',
      'release v3.10.1',
      'What time is the Mac release?',
      'What is the Solaris release schedule?',
      'How much does the Mac release cost?',
      'billing.cancelled',
    ]) {
      embed.mockResolvedValueOnce([
        deterministicVector('Release guide for Mac', 4),
      ]);
      expect(
        await (await search({ query, indexedRegistrationId: pins })).json(),
      ).toMatchObject({
        data: [],
        index: { mode: 'hybrid' },
      });
    }
    embed.mockRejectedValueOnce(new Error('provider offline'));
    expect(
      await (await search({ indexedRegistrationId: pins })).json(),
    ).toMatchObject({
      data: [{ recordId: 'release' }, { recordId: 'release' }],
      index: { mode: 'local', semanticUnavailable: true },
    });
    currentModel = new StubEmbedder(8, 'wide');
    const wide = vi.spyOn(currentModel, 'embed');
    expect(
      await (await search({ indexedRegistrationId: pins })).json(),
    ).toMatchObject({
      data: [{ recordId: 'release' }, { recordId: 'release' }],
      index: {
        mode: 'local',
        staleRoots: expect.arrayContaining(
          rootIds.map((rootId) => ({ rootId, reason: 'embedding-changed' })),
        ),
      },
    });
    expect(wide).not.toHaveBeenCalled();
    currentModel = embedder;
    const held = await search({ indexedRegistrationId: pins });
    allowed = false;
    await expect(held.text()).rejects.toThrow(/authorization/);
  });

  test('live folder search stays local, combines with authorized indexed hits and reports unreadable files', async () => {
    const actual = new KnowledgeStoreProvider(new FileStorageAdapter(dataDir));
    let enabled = true;
    actual.registerAdapter(
      createMarkdownFolderDescriptor(dataDir, () => enabled),
    );
    const path = join(storeDir, 'manuals');
    mkdirSync(path);
    writeFileSync(join(path, 'Guide.md'), 'Private copy of release steps');
    writeFileSync(join(path, 'Binary.md'), Buffer.from([0xff]));
    const folder = await actual.createRoot({
      scope: { kind: 'personal' },
      adapterId: 'markdown-folder',
      storeRoot: path,
      displayName: 'Guides',
      folderIdentity: await markdownFolderIdentity(path),
    });
    const kit = await actual.createRoot({
      scope: { kind: 'personal' },
      adapterId: 'kit-default-store',
      storeRoot: join(storeDir, 'kit'),
      displayName: 'Kit',
    });
    await (await actual.adapterFor(kit.id)).create({
      type: 'raw',
      title: 'Checklist',
      body: 'release steps',
      category: 'notes',
      provenance: { agent: 'fixture' },
    });
    let allowed = true;
    let connected = true;
    const embed = vi.spyOn(embedder, 'embed');
    const app = createKnowledgeIndexRoutes({
      store: actual,
      indexProvider,
      dataDir,
      scopedRecallEnabled: () => enabled,
      mayReadHitRoot: (_, root) => allowed || root.id !== folder.id,
      guardReadResponse: (_, roots, response) =>
        guardProjectResponse(
          response,
          async () => allowed || !roots.some((root) => root.id === folder.id),
        ),
      getEmbedder: () => (connected ? embedder : null),
    });
    const post = (path: string, body: object) =>
      app.request(path, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    const search = (options = {}) =>
      post('/index/search', { query: 'release steps', ...options });
    const only = { rootIds: [folder.id] };
    expect((await post('/index/rebuild', { rootId: folder.id })).status).toBe(
      400,
    );
    expect(
      (await search({ ...only, indexedRegistrationId: folder.registrationId }))
        .status,
    ).toBe(400);
    expect(
      await (
        await search({
          ...only,
          indexedRegistrationId: [folder.registrationId],
        })
      ).json(),
    ).toMatchObject({
      data: [{ rootId: folder.id, title: 'Guide.md' }],
      index: { mode: 'local', incompleteRoots: [folder.id] },
    });
    expect(await (await search(only)).json()).toMatchObject({
      data: [{ rootId: folder.id, title: 'Guide.md' }],
      index: { mode: 'local', incompleteRoots: [folder.id] },
    });
    enabled = false;
    expect(await (await search(only)).json()).toMatchObject({
      success: true,
      data: [],
    });
    expect(
      (await search({ ...only, localRegistrationId: folder.registrationId }))
        .status,
    ).toBe(404);
    expect(embed).not.toHaveBeenCalled();
    enabled = true;
    expect(await (await post('/index/rebuild', {})).json()).toMatchObject({
      data: { roots: [{ rootId: kit.id, status: 'ok' }] },
    });
    expect(embed.mock.calls).toEqual([[['release steps']]]);
    const selections = {
      rootIds: [folder.id, kit.id],
      indexedRegistrationId: [folder.registrationId, kit.registrationId],
    };
    embed.mockClear();
    expect(await (await search(selections)).json()).toMatchObject({
      data: [{ rootId: kit.id }, { rootId: folder.id }],
      index: { mode: 'hybrid', incompleteRoots: [folder.id] },
    });
    expect(embed.mock.calls).toEqual([[['release steps']]]);
    connected = false;
    expect(await (await search(selections)).json()).toMatchObject({
      data: [{ rootId: folder.id }, { rootId: kit.id }],
      index: { mode: 'local', semanticUnavailable: true },
    });
    connected = true;
    // Agent search also fuses current Kit records with the index. The note
    // found by both rankings leads; folder contents never go to the model.
    const mixed = await search();
    expect(await mixed.json()).toMatchObject({
      data: [{ rootId: kit.id }, { rootId: folder.id }],
      index: { mode: 'hybrid', incompleteRoots: [folder.id] },
    });
    expect(
      await (await search({ topK: 1, query: 'Guide.md' })).json(),
    ).toMatchObject({
      data: [{ rootId: folder.id }],
    });
    expect(
      await (await search({ filter: { type: 'raw' } })).json(),
    ).toMatchObject({
      data: [{ rootId: kit.id }],
      index: { skippedRoots: [folder.id] },
    });
    const held = await search();
    allowed = false;
    await expect(held.text()).rejects.toThrow(/authorization/);
    expect(await (await search()).json()).toEqual({
      success: true,
      data: [expect.objectContaining({ rootId: kit.id })],
      index: {
        mode: 'hybrid',
        skippedRoots: [],
        staleRoots: [],
        staleRecords: 0,
        scanLimitReached: false,
      },
    });
    allowed = true;
    rmSync(path, { recursive: true });
    expect((await search(only)).status).toBe(503);
    for (const withModel of [true, false]) {
      connected = withModel;
      expect(await (await search()).json()).toMatchObject({
        data: [{ rootId: kit.id }],
        index: { skippedRoots: [folder.id] },
      });
    }
  });

  test('a pinned index query checks the selected source before embedding and returns the same current hits as agent search', async () => {
    const root = await store.createRoot({
      scope: { kind: 'personal' },
      storeRoot: storeDir,
      displayName: 'Manuals',
      adapterId: 'kit-default-store',
    });
    const adapter = await store.adapterFor(root.id);
    const note = {
      type: 'raw' as const,
      category: 'notes',
      provenance: { agent: 'writer' },
      title: 'Rollback',
      body: 'Verify staging',
    };
    await adapter.create({ ...note, id: 'checklist' });
    await adapter.create({
      ...note,
      id: 'expired',
      expires_at: '2020-01-01T00:00:00Z',
    });
    let permitted = true;
    let enabled = false;
    let connected = true;
    const app = createKnowledgeIndexRoutes({
      store,
      indexProvider,
      dataDir,
      getEmbedder: () => (connected ? embedder : null),
      mayReadHitRoot: () => permitted,
      scopedRecallEnabled: () => enabled,
      guardReadResponse: async (_, roots, response) => {
        expect(roots).toMatchObject([
          { id: root.id, registrationId: root.registrationId },
        ]);
        return permitted ? response : new Response(null, { status: 403 });
      },
    });
    const search = (options: Record<string, unknown> = {}) =>
      app.request('/index/search', {
        method: 'POST',
        body: JSON.stringify({
          query: note.body,
          rootIds: [root.id],
          indexedRegistrationId: root.registrationId,
          ...options,
        }),
      });
    const embed = vi.spyOn(embedder, 'embed');
    expect((await search()).status).toBe(404);
    enabled = true;
    expect((await search({ rootIds: [] })).status).toBe(400);
    expect(
      (await search({ localRegistrationId: root.registrationId })).status,
    ).toBe(400);
    expect((await search({ indexedRegistrationId: 'obsolete' })).status).toBe(
      409,
    );
    permitted = false;
    expect((await search()).status).toBe(409);
    permitted = true;
    connected = false;
    expect((await search()).status).toBe(503);
    connected = true;
    expect(await (await search()).json()).toMatchObject({
      data: [],
      index: { mode: 'indexed', emptyIndex: true },
    });
    expect(embed).not.toHaveBeenCalled();
    const built = await app.request('/index/rebuild', {
      method: 'POST',
      body: JSON.stringify({ rootId: root.id }),
    });
    expect(built.status).toBe(200);
    const pinned = await readJson<{ data: unknown[] }>(await search());
    expect(pinned).toMatchObject({
      data: [{ rootId: root.id, recordId: 'checklist', excerpt: note.body }],
      index: { mode: 'indexed' },
    });
    expect(
      await (await search({ indexedRegistrationId: undefined })).json(),
    ).toMatchObject({ data: pinned.data });
    embed.mockImplementationOnce(async () => {
      permitted = false;
      return [deterministicVector(note.body, 4)];
    });
    const revoked = await search();
    expect(revoked.status).toBe(403);
    expect(await revoked.text()).not.toContain(note.body);
  });

  describe('POST /index/rebuild', () => {
    const makeAdditionalStoreDir = trackTempDirs();
    test('private rebuild refuses when the registry cannot pin a revision', async () => {
      const root = await store.createRoot({
        scope: { kind: 'personal' },
        readPolicy: { kind: 'author-private', ownerId: 'human:owner' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Private',
      });
      const app = createKnowledgeIndexRoutes({
        store,
        indexProvider,
        dataDir,
        getEmbedder: () => embedder,
        mayBuildSessionBackedRoot: () => true,
        mayBuildPrivateRoot: () => true,
      });
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: root.id }),
      });
      expect(res.status).toBe(503);
      expect((await indexProvider.stats(root.id)).chunks).toBe(0);
    });
    test.each([true, false])(
      'rebuild refuses an index provider without revision support (private=%s)',
      async (isPrivate) => {
        const actualStore = new KnowledgeStoreProvider(
          new FileStorageAdapter(dataDir),
        );
        const root = await actualStore.createRoot({
          scope: { kind: 'personal' },
          ...(isPrivate
            ? {
                readPolicy: {
                  kind: 'author-private' as const,
                  ownerId: 'human:owner',
                },
              }
            : {}),
          adapterId: 'kit-default-store',
          storeRoot: storeDir,
          displayName: 'Test root',
        });
        await (await actualStore.adapterFor(root.id)).create({
          type: 'raw',
          title: 'Record',
          body: 'private text',
          category: 'test',
          provenance: { agent: 'fixture' },
        });
        const legacyProvider = Object.assign(Object.create(indexProvider), {
          supportsRootRevision: false,
          rebuildRoot: (
            id: string,
            deps: Parameters<typeof indexProvider.rebuildRoot>[1],
          ) =>
            indexProvider.rebuildRoot(id, {
              store: deps.store,
              embedder: deps.embedder,
            }),
        });
        const embed = vi.spyOn(embedder, 'embed');
        const app = createKnowledgeIndexRoutes({
          store: actualStore,
          indexProvider: legacyProvider,
          dataDir,
          getEmbedder: () => embedder,
          mayBuildSessionBackedRoot: () => true,
          mayBuildPrivateRoot: () => true,
        });
        const res = await app.request('/index/rebuild', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rootId: root.id }),
        });
        expect(embed).not.toHaveBeenCalled();
        expect(res.status).toBe(503);
        expect((await indexProvider.stats(root.id)).chunks).toBe(0);
      },
    );
    test('a private registration changed during embedding is not published', async () => {
      const persistence = new FileStorageAdapter(dataDir);
      const actualStore = new KnowledgeStoreProvider(persistence);
      const root = await actualStore.createRoot({
        scope: { kind: 'personal' },
        readPolicy: { kind: 'author-private', ownerId: 'human:owner' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Private',
      });
      await (await actualStore.adapterFor(root.id)).create({
        type: 'raw',
        title: 'Record',
        body: 'private content',
        category: 'test',
        provenance: { agent: 'fixture' },
      });
      let release!: () => void;
      let entered!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const originalEmbed = embedder.embed.bind(embedder);
      vi.spyOn(embedder, 'embed').mockImplementation(async (texts) => {
        entered();
        await blocked;
        return originalEmbed(texts);
      });
      const app = createKnowledgeIndexRoutes({
        store: actualStore,
        indexProvider,
        dataDir,
        getEmbedder: () => embedder,
        mayBuildSessionBackedRoot: () => true,
        mayBuildPrivateRoot: () => true,
      });
      const run = app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: root.id }),
      });
      await started;
      try {
        await persistence.saveKnowledgeStoreRoot({
          ...root,
          displayName: 'Replacement',
        });
      } finally {
        release();
      }
      expect((await run).status).toBe(403);
      expect((await indexProvider.stats(root.id)).chunks).toBe(0);
    }, 30000);
    test('private rebuild rechecks authority after reading records and before embedding', async () => {
      const actualStore = new KnowledgeStoreProvider(
        new FileStorageAdapter(dataDir),
      );
      const root = await actualStore.createRoot({
        scope: { kind: 'personal' },
        readPolicy: { kind: 'author-private', ownerId: 'human:owner' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Private',
      });
      const adapter = await actualStore.adapterFor(root.id);
      await adapter.create({
        type: 'raw',
        title: 'Record',
        body: 'private text',
        category: 'test',
        provenance: { agent: 'fixture' },
      });
      let allowed = true;
      const list = adapter.listByType.bind(adapter);
      vi.spyOn(adapter, 'listByType').mockImplementation(
        async (type, options) => {
          const records = await list(type, options);
          if (type === 'raw') allowed = false;
          return records;
        },
      );
      const embed = vi.spyOn(embedder, 'embed');
      const app = createKnowledgeIndexRoutes({
        store: actualStore,
        indexProvider,
        dataDir,
        getEmbedder: () => embedder,
        mayBuildSessionBackedRoot: () => true,
        mayBuildPrivateRoot: () => allowed,
      });
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: root.id }),
      });
      expect(embed).not.toHaveBeenCalled();
      expect(res.status).toBe(403);
    });
    test('real-registry concurrent shared rebuilds fail fast and do not lock registry while embedding', async () => {
      const persistence = new FileStorageAdapter(dataDir);
      const actualStore = new KnowledgeStoreProvider(persistence);
      const root = await actualStore.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Shared',
      });
      await (await actualStore.adapterFor(root.id)).create({
        type: 'raw',
        title: 'Record',
        body: 'shared content',
        category: 'test',
        provenance: { agent: 'fixture' },
      });
      let release!: () => void;
      let entered!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const originalEmbed = embedder.embed.bind(embedder);
      vi.spyOn(embedder, 'embed').mockImplementation(async (texts) => {
        entered();
        await blocked;
        return originalEmbed(texts);
      });
      const app = createKnowledgeIndexRoutes({
        store: actualStore,
        indexProvider,
        dataDir,
        getEmbedder: () => embedder,
      });
      const request = () =>
        app.request('/index/rebuild', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rootId: root.id }),
        });
      const first = request();
      await started;
      try {
        const second = await request();
        expect(second.status).toBe(409);
        const added = await actualStore.createRoot({
          scope: { kind: 'personal' },
          adapterId: 'kit-default-store',
          storeRoot: makeAdditionalStoreDir('knowledge-concurrent-'),
          displayName: 'Concurrent',
        });
        expect(added.id).not.toBe(root.id);
      } finally {
        release();
      }
      expect((await first).status).toBe(200);
    }, 30000);
    test('a registration swapped at the revision boundary never reaches the embedder', async () => {
      const persistence = new FileStorageAdapter(dataDir);
      const actualStore = new KnowledgeStoreProvider(persistence);
      const root = await actualStore.createRoot({
        scope: { kind: 'personal' },
        readPolicy: { kind: 'author-private', ownerId: 'human:owner' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Private',
      });
      await (await actualStore.adapterFor(root.id)).create({
        type: 'raw',
        title: 'Record',
        body: 'private text',
        category: 'test',
        provenance: { agent: 'fixture' },
      });
      let checks = 0;
      const embed = vi.spyOn(embedder, 'embed');
      const app = createKnowledgeIndexRoutes({
        store: actualStore,
        indexProvider,
        dataDir,
        getEmbedder: () => embedder,
        mayBuildSessionBackedRoot: () => true,
        mayBuildPrivateRoot: async () => {
          checks += 1;
          if (checks === 2)
            await persistence.saveKnowledgeStoreRoot({
              ...root,
              displayName: 'Replacement',
            });
          return true;
        },
      });
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: root.id }),
      });
      expect(embed).not.toHaveBeenCalled();
      expect(res.status).toBe(403);
    });

    test('whole-Station rebuild keeps completed reports and skips a root made private mid-batch', async () => {
      const first = await store.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'First',
      });
      const second = await store.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: makeAdditionalStoreDir('knowledge-index-second-'),
        displayName: 'Second',
      });
      for (const [root, body] of [
        [first, 'first body'],
        [second, 'second body'],
      ] as const)
        await (await store.adapterFor(root.id)).create({
          type: 'raw',
          title: 'Record',
          body,
          category: 'test',
          provenance: { agent: 'fixture' },
        });
      const originalEmbed = embedder.embed.bind(embedder);
      const embed = vi
        .spyOn(embedder, 'embed')
        .mockImplementation(async (texts) => {
          if (texts.includes('first body'))
            persistence.saveKnowledgeStoreRoot({
              ...second,
              readPolicy: { kind: 'author-private', ownerId: 'human:other' },
            });
          return originalEmbed(texts);
        });
      const app = createKnowledgeIndexRoutes({
        store,
        indexProvider,
        dataDir,
        getEmbedder: () => embedder,
        mayBuildSessionBackedRoot: () => true,
        mayBuildPrivateRoot: () => false,
      });
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(res.status).toBe(200);
      const body = await readJson<{
        data: { roots: Array<{ rootId: string; status: string }> };
      }>(res);
      expect(body.data.roots).toEqual([
        expect.objectContaining({ rootId: first.id, status: 'ok' }),
      ]);
      expect(embed.mock.calls.flat(2)).toEqual(['first body']);
    });

    test('a changed private registration is refused before embedding', async () => {
      const persistence = new FileStorageAdapter(dataDir);
      const actualStore = new KnowledgeStoreProvider(persistence);
      const root = await actualStore.createRoot({
        scope: { kind: 'personal' },
        readPolicy: { kind: 'author-private', ownerId: 'human:owner' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Private',
      });
      await (await actualStore.adapterFor(root.id)).create({
        type: 'raw',
        title: 'Record',
        body: 'private text',
        category: 'test',
        provenance: { agent: 'fixture' },
      });
      const embed = vi.spyOn(embedder, 'embed');
      let observed = false;
      const app = createKnowledgeIndexRoutes({
        store: actualStore,
        indexProvider,
        dataDir,
        getEmbedder: () => embedder,
        mayBuildSessionBackedRoot: () => true,
        mayBuildPrivateRoot: async () => {
          if (!observed) {
            observed = true;
            await persistence.saveKnowledgeStoreRoot({
              ...root,
              displayName: 'Replacement',
            });
          }
          return true;
        },
      });
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: root.id }),
      });
      expect(res.status).toBe(403);
      expect(embed).not.toHaveBeenCalled();
    });

    test('private rebuild response is withheld when authority ends before delivery', async () => {
      const actualStore = new KnowledgeStoreProvider(
        new FileStorageAdapter(dataDir),
      );
      const root = await actualStore.createRoot({
        scope: { kind: 'personal' },
        readPolicy: { kind: 'author-private', ownerId: 'human:owner' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Private',
      });
      await (await actualStore.adapterFor(root.id)).create({
        type: 'raw',
        title: 'Record',
        body: 'private text',
        category: 'test',
        provenance: { agent: 'fixture' },
      });
      let allowed = true;
      const app = createKnowledgeIndexRoutes({
        store: actualStore,
        indexProvider,
        dataDir,
        getEmbedder: () => embedder,
        mayBuildSessionBackedRoot: () => true,
        mayBuildPrivateRoot: () => allowed,
        guardReadResponse: (_request, roots, response) =>
          guardProjectResponse(
            response,
            async () => allowed && roots.some((entry) => entry.id === root.id),
          ),
      });
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: root.id }),
      });
      expect(res.status).toBe(200);
      allowed = false;
      await expect(res.text()).rejects.toThrow('authorization ended');
    });
    test('whole-Station rebuild omits unreadable private roots without embedding or naming them', async () => {
      const actualStore = new KnowledgeStoreProvider(
        new FileStorageAdapter(dataDir),
      );
      const shared = await actualStore.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Shared',
      });
      const privateDir = makeAdditionalStoreDir('knowledge-index-private-');
      const privateRoot = await actualStore.createRoot({
        scope: { kind: 'personal' },
        readPolicy: { kind: 'author-private', ownerId: 'human:other' },
        adapterId: 'kit-default-store',
        storeRoot: privateDir,
        displayName: 'Private',
      });
      for (const [root, body] of [
        [shared, 'shared evidence'],
        [privateRoot, 'private secret'],
      ] as const) {
        await (await actualStore.adapterFor(root.id)).create({
          type: 'raw',
          title: 'Record',
          body,
          category: 'test',
          provenance: { agent: 'fixture' },
        });
      }
      const embed = vi.spyOn(embedder, 'embed');
      const app = createKnowledgeIndexRoutes({
        store: actualStore,
        indexProvider,
        dataDir,
        getEmbedder: () => embedder,
        mayBuildSessionBackedRoot: () => true,
        mayBuildPrivateRoot: (_request, root) => root.id === shared.id,
      });
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(res.status).toBe(200);
      expect(embed.mock.calls.flat(2)).toEqual(['shared evidence']);
      const body = await readJson<{
        data: { roots: Array<{ rootId: string }> };
      }>(res);
      expect(body.data.roots.map((entry) => entry.rootId)).toEqual([shared.id]);
    });
    test('non-operator rebuild refuses an author-private root before indexing', async () => {
      const root = await store.createRoot({
        scope: { kind: 'personal' },
        readPolicy: { kind: 'author-private', ownerId: 'human:owner' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Private',
      });
      const app = routesApp();
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: root.id }),
      });
      expect(res.status).toBe(403);
      expect((await indexProvider.stats(root.id)).chunks).toBe(0);
    });
    test('rebuilds a single named root and reports real record/chunk counts', async () => {
      const root = await store.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Personal knowledge',
      });
      const adapter = await store.adapterFor(root.id);
      await adapter.create({
        type: 'raw',
        title: 'Note one',
        body: 'first note body',
        category: 'personal',
        provenance: { agent: 'test' },
      });
      await adapter.create({
        type: 'raw',
        title: 'Note two',
        body: 'second note body',
        category: 'personal',
        provenance: { agent: 'test' },
      });

      const app = routesApp();
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: root.id }),
      });
      const body = await readJson<{
        success: boolean;
        data: {
          roots: Array<{
            rootId: string;
            status: string;
            records: number;
            chunks: number;
          }>;
        };
      }>(res);

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data.roots).toEqual([
        { rootId: root.id, status: 'ok', records: 2, chunks: 2 },
      ]);

      const stats = await indexProvider.stats(root.id);
      expect(stats.chunks).toBe(2);
    });

    test('omitted rootId rebuilds every registered root', async () => {
      const rootA = await store.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Personal knowledge',
      });
      const projectDir = mkdtempSync(
        join(tmpdir(), 'knowledge-index-routes-project-'),
      );
      const rootB = await store.createRoot({
        scope: { kind: 'project', projectSlug: 'acme' },
        adapterId: 'kit-default-store',
        storeRoot: projectDir,
        displayName: 'Acme knowledge',
      });

      const adapterA = await store.adapterFor(rootA.id);
      await adapterA.create({
        type: 'raw',
        title: 'A note',
        body: 'a note body',
        category: 'personal',
        provenance: { agent: 'test' },
      });
      const adapterB = await store.adapterFor(rootB.id);
      await adapterB.create({
        type: 'raw',
        title: 'B note',
        body: 'b note body',
        category: 'project',
        provenance: { agent: 'test' },
      });

      const app = routesApp();
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const body = await readJson<{
        success: boolean;
        data: {
          roots: Array<{
            rootId: string;
            status: string;
            records: number;
            chunks: number;
          }>;
        };
      }>(res);

      expect(body.success).toBe(true);
      expect(
        body.data.roots.sort((a, b) => a.rootId.localeCompare(b.rootId)),
      ).toEqual(
        [
          { rootId: rootA.id, status: 'ok', records: 1, chunks: 1 },
          { rootId: rootB.id, status: 'ok', records: 1, chunks: 1 },
        ].sort((a, b) => a.rootId.localeCompare(b.rootId)),
      );

      rmSync(projectDir, { recursive: true, force: true });
    });

    test('returns 400 with no embedder configured', async () => {
      const app = routesApp(null);
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const body = await readJson<{
        success: boolean;
        code: string;
        error: string;
      }>(res);
      expect(res.status).toBe(400);
      expect(body.success).toBe(false);
      // #5915: callers branch on the stable code; the sentence may change.
      expect(body.code).toBe('no_embedding_provider');
      expect(body.error).toMatch(/embedding provider/i);
    });

    test('returns 400 for an invalid rootId', async () => {
      const app = routesApp();
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: 'bad\u0000id' }),
      });
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/rootId/i);
    });

    test('a per-root failure is reported alongside roots that succeed, not discarded (code-review MED-3)', async () => {
      const root = await store.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Personal knowledge',
      });
      const adapter = await store.adapterFor(root.id);
      await adapter.create({
        type: 'raw',
        title: 'Note one',
        body: 'first note body',
        category: 'personal',
        provenance: { agent: 'test' },
      });

      const app = routesApp();
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: 'root:does-not-exist' }),
      });
      const body = await readJson<{
        success: boolean;
        data?: {
          roots: Array<{
            rootId: string;
            status: string;
            error?: string;
          }>;
        };
      }>(res);

      // A single-root request targeting a nonexistent root is a wholly-failed
      // request (every targeted root errored) — a genuine 500, but the failure
      // is still reported per-root rather than as a bare, structureless message.
      expect(res.status).toBe(500);
      expect(body.success).toBe(false);
      expect(body.data?.roots).toEqual([
        {
          rootId: 'root:does-not-exist',
          status: 'error',
          error: expect.any(String),
        },
      ]);
    });

    test('two concurrent rebuilds for the same root: one succeeds, the other gets 409 (SEC-2)', async () => {
      const root = await store.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Personal knowledge',
      });
      const adapter = await store.adapterFor(root.id);
      await adapter.create({
        type: 'raw',
        title: 'Note one',
        body: 'first note body',
        category: 'personal',
        provenance: { agent: 'test' },
      });

      const app = routesApp();
      const request = () =>
        app.request('/index/rebuild', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rootId: root.id }),
        });

      const [resA, resB] = await Promise.all([request(), request()]);
      const statuses = [resA.status, resB.status].sort();

      // Deterministic by design: `rebuildRoot`'s per-root lock is a fail-fast
      // Set-based guard (no queueing), so exactly one of the two concurrent calls
      // observes the key already taken.
      expect(statuses).toEqual([200, 409]);

      const failed = resA.status === 409 ? resA : resB;
      const failedBody = await readJson<{ success: boolean; error: string }>(
        failed,
      );
      expect(failedBody.success).toBe(false);
      expect(failedBody.error).toMatch(/already in progress/i);
    });
  });

  describe('POST /migrate', () => {
    function seedPreIndexNamespace(
      projectSlug: string,
      namespace: string,
      doc: { id: string; filename: string; body: string },
    ) {
      const knowledgeDir = join(
        dataDir,
        'projects',
        projectSlug,
        'knowledge',
        namespace,
      );
      mkdirSync(join(knowledgeDir, 'files'), { recursive: true });
      // An old Station has the Project's record beside its documents. Without
      // one the Project was deleted, and nothing of it is moved.
      writeFileSync(
        join(dataDir, 'projects', projectSlug, 'project.json'),
        JSON.stringify({ id: `id-${projectSlug}`, slug: projectSlug }),
      );
      writeFileSync(
        join(knowledgeDir, 'metadata.json'),
        JSON.stringify([
          {
            id: doc.id,
            filename: doc.filename,
            namespace,
            path: doc.filename,
            source: 'upload',
            chunkCount: 1,
            createdAt: new Date().toISOString(),
          },
        ]),
      );
      writeFileSync(join(knowledgeDir, 'files', doc.filename), doc.body);
    }

    test('migrates a synthesized minimal pre-index namespace and reports real counts', async () => {
      seedPreIndexNamespace('acme', 'default', {
        id: 'pre-index-doc-1',
        filename: 'pre-index.md',
        body: 'pre-index migrated content',
      });

      const app = routesApp();
      const res = await app.request('/migrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectSlug: 'acme' }),
      });
      const body = await readJson<{
        success: boolean;
        data: {
          documentsMigrated: number;
          chunksIndexed: number;
          namespacesProcessed: string[];
          namespaceResults: Array<{
            projectSlug: string;
            namespace: string;
            status: string;
            documentsMigrated?: number;
            chunksIndexed?: number;
          }>;
        };
      }>(res);

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data.documentsMigrated).toBe(1);
      expect(body.data.chunksIndexed).toBeGreaterThan(0);
      expect(body.data.namespacesProcessed).toEqual(['project-acme']);
      expect(body.data.namespaceResults).toEqual([
        {
          projectSlug: 'acme',
          namespace: 'default',
          status: 'ok',
          documentsMigrated: 1,
          chunksIndexed: body.data.chunksIndexed,
        },
      ]);

      // Non-destructive: the pre-index tree must still exist, untouched.
      expect(
        existsSync(
          join(
            dataDir,
            'projects',
            'acme',
            'knowledge',
            'default',
            'metadata.json',
          ),
        ),
      ).toBe(true);
    });

    test('a deleted Project is not found by name, and does not stop the others', async () => {
      for (const slug of ['acme', 'gone'])
        seedPreIndexNamespace(slug, 'default', {
          id: 'pre-index-doc-1',
          filename: 'pre-index.md',
          body: 'pre-index migrated content',
        });
      const left = join(dataDir, 'projects', 'gone');
      rmSync(join(left, 'project.json'));
      const app = routesApp();
      const migrate = async (body: object) => {
        const res = await app.request('/migrate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: await readJson<unknown>(res) };
      };

      expect(await migrate({ projectSlug: 'gone' })).toEqual({
        status: 404,
        body: { success: false, error: 'Project not found' },
      });
      expect(await migrate({})).toMatchObject({
        status: 200,
        body: {
          data: {
            documentsMigrated: 1,
            namespaceResults: [
              { projectSlug: 'acme', status: 'ok' },
              { projectSlug: 'gone', status: 'error' },
            ],
          },
        },
      });
      // What is left of it stays as it was.
      expect(
        existsSync(join(left, 'knowledge', 'default', 'metadata.json')),
      ).toBe(true);
    });

    test('no pre-index data is a zero-count no-op, not an error', async () => {
      const app = routesApp();
      const res = await app.request('/migrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const body = await readJson<{
        success: boolean;
        data: {
          documentsMigrated: number;
          chunksIndexed: number;
          namespacesProcessed: string[];
          namespaceResults: unknown[];
        };
      }>(res);

      expect(body.success).toBe(true);
      expect(body.data).toEqual({
        documentsMigrated: 0,
        chunksIndexed: 0,
        namespacesProcessed: [],
        namespaceResults: [],
      });
    });

    test('returns 400 with no embedder configured', async () => {
      const app = routesApp(null);
      const res = await app.request('/migrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const body = await readJson<{
        success: boolean;
        code: string;
        error: string;
      }>(res);
      expect(res.status).toBe(400);
      expect(body.success).toBe(false);
      // #5915: callers branch on the stable code; the sentence may change.
      expect(body.code).toBe('no_embedding_provider');
      expect(body.error).toMatch(/embedding provider/i);
    });

    test('does not expose internal migration diagnostics', async () => {
      seedPreIndexNamespace('acme', 'default', {
        id: 'pre-index-doc-1',
        filename: 'pre-index.md',
        body: 'pre-index migrated content',
      });
      const app = routesApp({
        id: 'fault',
        displayName: 'Fault',
        dimensions: () => 4,
        embed: async () => {
          throw new Error('/private/station/knowledge/metadata.json');
        },
      });

      const res = await app.request('/migrate', { method: 'POST' });
      expect(res.status).toBe(500);
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(body).toEqual(
        expect.objectContaining({
          success: false,
          error: 'Pre-index knowledge migration failed',
        }),
      );
      expect(JSON.stringify(body)).not.toContain('/private/');
    });

    test('returns 400 for an invalid projectSlug', async () => {
      const app = routesApp();
      const res = await app.request('/migrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectSlug: '../../../evil' }),
      });
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.success).toBe(false);
      expect(body.error).toMatch(/projectSlug/i);
    });

    test('two concurrent migrate calls: one succeeds, the other gets 409 (SEC-2)', async () => {
      seedPreIndexNamespace('acme', 'default', {
        id: 'pre-index-doc-1',
        filename: 'pre-index.md',
        body: 'pre-index migrated content',
      });

      const app = routesApp();
      const request = () =>
        app.request('/migrate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectSlug: 'acme' }),
        });

      const [resA, resB] = await Promise.all([request(), request()]);
      const statuses = [resA.status, resB.status].sort();

      expect(statuses).toEqual([200, 409]);

      const failed = resA.status === 409 ? resA : resB;
      const failedBody = await readJson<{ success: boolean; error: string }>(
        failed,
      );
      expect(failedBody.success).toBe(false);
      expect(failedBody.error).toMatch(/already in progress/i);
    });
  });

  describe('POST /index/search', () => {
    test('embeds the query, searches the index, and re-resolves each hit into its record fields', async () => {
      const root = await store.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Personal knowledge',
      });
      const adapter = await store.adapterFor(root.id);
      await adapter.create({
        type: 'raw',
        title: 'Q3 roadmap notes',
        body: 'roadmap discussion body',
        category: 'personal',
        provenance: { agent: 'test' },
      });

      const app = routesApp();
      await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: root.id }),
      });

      const res = await app.request('/index/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'roadmap discussion body', topK: 5 }),
      });
      const body = await readJson<{
        success: boolean;
        data: Array<{
          recordId: string;
          rootId: string;
          score: number;
          title: string;
          excerpt: string;
          category: string;
        }>;
      }>(res);

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data.length).toBeGreaterThan(0);
      expect(body.data[0]).toEqual(
        expect.objectContaining({
          rootId: root.id,
          title: 'Q3 roadmap notes',
          category: 'personal',
          excerpt: expect.any(String),
          score: expect.any(Number),
        }),
      );
    });

    test('returns 400 with no embedder configured (honest NO_EMBEDDER_ERROR, same as rebuild/migrate)', async () => {
      const app = routesApp(null);
      const res = await app.request('/index/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'anything' }),
      });
      const body = await readJson<{
        success: boolean;
        code: string;
        error: string;
      }>(res);
      expect(res.status).toBe(400);
      expect(body.success).toBe(false);
      // #5915: callers branch on the stable code; the sentence may change.
      expect(body.code).toBe('no_embedding_provider');
      expect(body.error).toMatch(/embedding provider/i);
    });

    test('returns 400 for a missing/empty query', async () => {
      const app = routesApp();
      const res = await app.request('/index/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: '' }),
      });
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.error).toMatch(/query/i);
    });

    test('returns 400 for an out-of-range topK', async () => {
      const app = routesApp();
      const res = await app.request('/index/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'roadmap', topK: 0 }),
      });
      const body = await readJson<{ success: boolean; error: string }>(res);
      expect(res.status).toBe(400);
      expect(body.error).toMatch(/topK/i);
    });

    test('an empty index (no rebuild yet) returns an empty result list, not an error', async () => {
      await store.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Personal knowledge',
      });

      const app = routesApp();
      const res = await app.request('/index/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'anything at all' }),
      });
      const body = await readJson<{ success: boolean; data: unknown[] }>(res);
      expect(res.status).toBe(200);
      expect(body.data).toEqual([]);
    });

    test('rootIds scopes the search to only the named roots', async () => {
      const rootA = await store.createRoot({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: storeDir,
        displayName: 'Personal knowledge',
      });
      const projectDir = mkdtempSync(
        join(tmpdir(), 'knowledge-index-routes-search-project-'),
      );
      const rootB = await store.createRoot({
        scope: { kind: 'project', projectSlug: 'acme' },
        adapterId: 'kit-default-store',
        storeRoot: projectDir,
        displayName: 'Acme knowledge',
      });

      const adapterA = await store.adapterFor(rootA.id);
      await adapterA.create({
        type: 'raw',
        title: 'Personal note',
        body: 'shared search text',
        category: 'personal',
        provenance: { agent: 'test' },
      });
      const adapterB = await store.adapterFor(rootB.id);
      await adapterB.create({
        type: 'raw',
        title: 'Acme note',
        body: 'shared search text',
        category: 'project',
        provenance: { agent: 'test' },
      });

      const app = routesApp();
      await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      const res = await app.request('/index/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: 'shared search text',
          topK: 10,
          rootIds: [rootA.id],
        }),
      });
      const body = await readJson<{
        success: boolean;
        data: Array<{ rootId: string }>;
      }>(res);

      expect(res.status).toBe(200);
      expect(body.data.length).toBeGreaterThan(0);
      expect(body.data.every((hit) => hit.rootId === rootA.id)).toBe(true);

      rmSync(projectDir, { recursive: true, force: true });
    });
  });

  describe('POST /index/search currency (#2727, #2728) and refill', () => {
    test('withholds a selected search result if root authority ends before body delivery', async () => {
      const root = await createRoot('Private');
      const id = await addRecord(root.id, 'Private title', 'Private text');
      await rebuild(appWith(embedder), root.id);
      let allowed = true;
      const app = createKnowledgeIndexRoutes({
        store,
        indexProvider,
        dataDir,
        getEmbedder: () => embedder,
        mayReadHitRoot: () => allowed,
        guardReadResponse: (_request, roots, response) =>
          guardProjectResponse(
            response,
            async () => allowed && roots.some((entry) => entry.id === root.id),
          ),
      });
      const control = await app.request('/index/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'Private text' }),
      });
      expect(
        (await readJson<SearchBody>(control)).data.some(
          (hit) => hit.recordId === id,
        ),
      ).toBe(true);
      const pending = await app.request('/index/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'Private text' }),
      });
      expect(pending.status).toBe(200);
      allowed = false;
      await expect(pending.text()).rejects.toThrow('authorization ended');
    });
    interface SearchBody {
      success: boolean;
      data: Array<{
        recordId: string;
        rootId: string;
        title: string;
        excerpt: string;
      }>;
      index: {
        staleRoots: Array<{ rootId: string; reason: string }>;
        staleRecords: number;
        scanLimitReached: boolean;
      };
    }

    const makeRootDirectory = trackTempDirs();

    async function createRoot(displayName: string, projectSlug?: string) {
      const dir = makeRootDirectory('knowledge-index-currency-');
      return store.createRoot({
        scope: projectSlug
          ? { kind: 'project', projectSlug }
          : { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: dir,
        displayName,
      });
    }

    async function addRecord(rootId: string, title: string, body: string) {
      const adapter = await store.adapterFor(rootId);
      return adapter.create({
        type: 'raw',
        title,
        body,
        category: 'personal',
        provenance: { agent: 'test' },
      });
    }

    function appWith(
      activeEmbedder: IEmbeddingProvider,
      mayReadHitRoot?: (request: Request, root: KnowledgeStoreRoot) => boolean,
    ) {
      return createKnowledgeIndexRoutes({
        store,
        indexProvider,
        dataDir,
        getEmbedder: () => activeEmbedder,
        ...(mayReadHitRoot ? { mayReadHitRoot } : {}),
      });
    }

    async function rebuild(
      app: ReturnType<typeof appWith>,
      rootId?: string,
    ): Promise<void> {
      const res = await app.request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rootId ? { rootId } : {}),
      });
      expect(res.status).toBe(200);
    }

    async function search(
      app: ReturnType<typeof appWith>,
      query: string,
      topK = 10,
    ): Promise<SearchBody> {
      const res = await app.request('/index/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, topK }),
      });
      expect(res.status).toBe(200);
      return readJson<SearchBody>(res);
    }

    test('an explicit empty source selection never widens to the whole index or sends the query to a model', async () => {
      const root = await createRoot('Personal knowledge');
      const query = 'Personal roadmap';
      await addRecord(root.id, 'Roadmap', query);
      const getEmbedder = vi.fn(() => embedder);
      let scoped = false;
      const app = createKnowledgeIndexRoutes({
        store,
        indexProvider,
        dataDir,
        getEmbedder,
        scopedRecallEnabled: () => scoped,
      });
      await rebuild(app, root.id);
      expect((await search(app, query)).data).toHaveLength(1);
      getEmbedder.mockClear();
      const request = (options = {}) =>
        app.request('/index/search', {
          method: 'POST',
          body: JSON.stringify({ query, rootIds: [], ...options }),
        });
      for (const enabled of [false, true]) {
        scoped = enabled;
        expect(await (await request()).json()).toMatchObject({
          success: true,
          data: [],
        });
        expect(
          (await request({ indexedRegistrationId: root.registrationId }))
            .status,
        ).toBe(enabled ? 400 : 404);
      }
      expect(getEmbedder).not.toHaveBeenCalled();
    });

    test('a same-width model change withholds the old generation and reports the root; the same identity still answers', async () => {
      const root = await createRoot('Personal knowledge');
      await addRecord(root.id, 'Roadmap', 'roadmap discussion body');
      const v1 = new StubEmbedder(4, 'model-a');
      const v2 = new StubEmbedder(4, 'model-b');
      await rebuild(appWith(v1), root.id);

      // Control: the generation that built the index still answers.
      const control = await search(appWith(v1), 'roadmap discussion body');
      expect(control.data.map((r) => r.title)).toEqual(['Roadmap']);
      expect(control.index.staleRoots).toEqual([]);

      // Same width, different model: the vectors are byte-identical here,
      // so only the identity can keep them out.
      const swapped = await search(appWith(v2), 'roadmap discussion body');
      expect(swapped.data).toEqual([]);
      expect(swapped.index.staleRoots).toEqual([
        { rootId: root.id, reason: 'embedding-changed' },
      ]);

      await rebuild(appWith(v2), root.id);
      const recovered = await search(appWith(v2), 'roadmap discussion body');
      expect(recovered.data.map((r) => r.title)).toEqual(['Roadmap']);
      expect(recovered.index.staleRoots).toEqual([]);
    });

    test('a partial rebuild never mixes generations, and the split survives a restart', async () => {
      const rootA = await createRoot('Personal knowledge');
      const rootB = await createRoot('Acme knowledge', 'acme');
      await addRecord(rootA.id, 'A note', 'shared search text');
      await addRecord(rootB.id, 'B note', 'shared search text');
      const v1 = new StubEmbedder(4, 'model-a');
      const v2 = new StubEmbedder(4, 'model-b');
      await rebuild(appWith(v1));
      await rebuild(appWith(v2), rootA.id);

      const assertSplit = async () => {
        const result = await search(appWith(v2), 'shared search text');
        expect(result.data.map((r) => r.rootId)).toEqual([rootA.id]);
        expect(result.index.staleRoots).toEqual([
          { rootId: rootB.id, reason: 'embedding-changed' },
        ]);
      };
      await assertSplit();

      indexProvider.close();
      indexProvider = new SqliteVecIndexProvider({ dbPath: indexDbPath });
      await assertSplit();
    });

    test('an index file from before embedding generations is reported unknown and replaced by the next rebuild', async () => {
      const root = await createRoot('Personal knowledge');
      await addRecord(root.id, 'Legacy', 'legacy indexed body');
      indexProvider.close();
      // The exact table and metadata the previous index format wrote.
      const legacy = new DatabaseSync(indexDbPath, { allowExtension: true });
      legacy.loadExtension(getLoadablePath());
      legacy.exec(
        'CREATE TABLE IF NOT EXISTS index_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
      );
      legacy.exec(`CREATE VIRTUAL TABLE vec_items USING vec0(
        store TEXT partition key,
        embedding float[4] distance_metric=cosine,
        +recordId TEXT,
        +chunkOrdinal INTEGER,
        +text TEXT,
        +metadata TEXT
      )`);
      legacy
        .prepare("INSERT INTO index_meta(key, value) VALUES ('dimension', '4')")
        .run();
      const [vector] = await embedder.embed(['legacy indexed body']);
      const record = (
        await (await store.adapterFor(root.id)).listByType('raw')
      )[0];
      legacy
        .prepare(
          'INSERT INTO vec_items(rowid, store, embedding, recordId, chunkOrdinal, text, metadata) VALUES (null, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          root.id,
          new Uint8Array(new Float32Array(vector).buffer),
          record.id,
          0n,
          'legacy indexed body',
          '{}',
        );
      legacy.close();
      indexProvider = new SqliteVecIndexProvider({ dbPath: indexDbPath });

      const before = await search(appWith(embedder), 'legacy indexed body');
      expect(before.data).toEqual([]);
      expect(before.index.staleRoots).toEqual([
        { rootId: root.id, reason: 'unknown-generation' },
      ]);

      await rebuild(appWith(embedder), root.id);
      const after = await search(appWith(embedder), 'legacy indexed body');
      expect(after.data.map((r) => r.title)).toEqual(['Legacy']);
      expect(after.index.staleRoots).toEqual([]);
    });

    test('an edited body withholds the old excerpt until rebuild; a title edit stays current', async () => {
      const root = await createRoot('Personal knowledge');
      const id = await addRecord(root.id, 'Plan', 'original plan body');
      const app = appWith(embedder);
      await rebuild(app, root.id);
      const adapter = await store.adapterFor(root.id);

      await adapter.update(id, { title: 'Plan, renamed' }, { agent: 'test' });
      const renamed = await search(app, 'original plan body');
      expect(renamed.data).toEqual([
        expect.objectContaining({
          recordId: id,
          title: 'Plan, renamed',
          excerpt: 'original plan body',
        }),
      ]);
      expect(renamed.index.staleRecords).toBe(0);

      await adapter.update(
        id,
        { body: 'rewritten plan body' },
        { agent: 'test' },
      );
      const edited = await search(app, 'original plan body');
      expect(edited.data).toEqual([]);
      expect(edited.index.staleRecords).toBe(1);

      await rebuild(app, root.id);
      const rebuilt = await search(app, 'rewritten plan body');
      expect(rebuilt.data).toEqual([
        expect.objectContaining({
          recordId: id,
          excerpt: 'rewritten plan body',
        }),
      ]);
      expect(rebuilt.index.staleRecords).toBe(0);
    });

    test('unreadable hits ranked above readable ones are refilled: topK returns min(topK, readable)', async () => {
      const readable = await createRoot('Personal knowledge');
      const hidden = await createRoot('Hidden knowledge', 'hidden');
      // Five hidden records match the query exactly, so they hold the top
      // five ranks; the three readable ones rank below all of them.
      for (let i = 0; i < 5; i += 1) {
        await addRecord(hidden.id, `Hidden ${i}`, 'quarterly revenue forecast');
      }
      for (let i = 0; i < 3; i += 1) {
        await addRecord(readable.id, `Readable ${i}`, `readable note ${i}`);
      }
      // Explicit vectors: every readable note is similar to the query, but
      // less similar than the exact hidden matches.
      const ranked: IEmbeddingProvider = {
        id: 'ranked-stub',
        displayName: 'Ranked stub',
        dimensions: () => 4,
        embed: async (texts) =>
          texts.map((text) => {
            const match = /^readable note (\d)$/.exec(text);
            return match
              ? [1, 0.2 * (Number(match[1]) + 1), 0, 0]
              : [1, 0, 0, 0];
          }),
      };
      const app = appWith(ranked, (_request, root) => root.id !== hidden.id);
      await rebuild(app);

      const two = await search(app, 'quarterly revenue forecast', 2);
      expect(two.data).toHaveLength(2);
      expect(two.data.every((r) => r.rootId === readable.id)).toBe(true);

      const all = await search(app, 'quarterly revenue forecast', 10);
      expect(all.data).toHaveLength(3);
      expect(all.data.every((r) => r.rootId === readable.id)).toBe(true);
      expect(all.index.scanLimitReached).toBe(false);
      // Roots the caller cannot read are never named, stale or not.
      expect(JSON.stringify(all)).not.toContain(hidden.id);
    });
  });
});
