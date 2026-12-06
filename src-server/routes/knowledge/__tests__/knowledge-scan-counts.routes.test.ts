import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { beforeEach, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { ProjectService } from '../../../services/projects/project-service.js';

vi.mock('../../../telemetry/metrics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../telemetry/metrics.js')>()),
  knowledgeOps: { add: vi.fn() },
}));

const { createKnowledgeRoutes } = await import('../knowledge.js');
const { KnowledgeService } = await import(
  '../../../services/knowledge/knowledge-service.js'
);

const makeTempDir = trackTempDirs();
let home: string;
beforeEach(() => {
  home = makeTempDir('knowledge-scan-counts-');
});

function vectorStore() {
  const namespaces = new Map<string, unknown[]>();
  return {
    namespaceExists: async (ns: string) => namespaces.has(ns),
    createNamespace: async (ns: string) => void namespaces.set(ns, []),
    addDocuments: async (ns: string, docs: unknown[]) =>
      void namespaces.set(ns, [...(namespaces.get(ns) ?? []), ...docs]),
    deleteDocuments: async () => {},
    search: async () => [],
    getByMetadata: async () => [],
  };
}

type ScanResult = {
  indexed: number;
  updated: number;
  alreadyIndexed: number;
  skipped: number;
  ignored: number;
  unreadableFolders: number;
  tooDeepFolders: number;
  limited: boolean;
};

/** A scan's counts, every one named: a count a scan leaves out is zero. */
function counts(partial: Partial<ScanResult>): ScanResult {
  return {
    indexed: 0,
    updated: 0,
    alreadyIndexed: 0,
    skipped: 0,
    ignored: 0,
    unreadableFolders: 0,
    tooDeepFolders: 0,
    limited: false,
    ...partial,
  };
}

// A Project created the way the app creates one, on the real file store (which
// refuses a stale revision), with the knowledge routes mounted where the
// runtime mounts them.
async function station(workingDirectory?: string) {
  const storage = new FileStorageAdapter(home);
  const projects = new ProjectService(
    storage,
    new ProjectManifestStore(home, storage),
  );
  await projects.createProject({
    name: 'Alpha',
    slug: 'alpha',
    ...(workingDirectory ? { workingDirectory } : {}),
  });
  const vectors = vectorStore();
  // Every text the embedding provider was asked to embed, a batch per call.
  const embedded: string[][] = [];
  const service = new KnowledgeService(
    () => vectors as never,
    () => ({
      id: 'test-embedding',
      displayName: 'Test embedding',
      dimensions: () => 3,
      embed: async (texts: string[]) => {
        embedded.push(texts);
        return texts.map(() => [0, 0, 0]);
      },
    }),
    home,
    storage,
  );
  const routes = new Hono().route(
    '/api/projects/:slug/knowledge',
    createKnowledgeRoutes(service),
  );
  const request = (path: string, init?: RequestInit) =>
    routes.request(`/api/projects/alpha/knowledge${path}`, init);
  const scan = async () => {
    const response = await request('/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    return {
      status: response.status,
      body: await readJson<{ data?: ScanResult; error?: unknown }>(response),
    };
  };
  const status = async () =>
    (
      await readJson<{
        data: { documentCount: number; totalChunks: number };
      }>(await request('/status'))
    ).data;
  const listed = async () =>
    (
      await readJson<{
        data: Array<{
          id: string;
          path: string;
          chunkCount: number;
          source: string;
          metadata?: Record<string, unknown>;
        }>;
      }>(await request(''))
    ).data;
  const upload = (filename: string, content: string) =>
    request('/ns/code/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, content }),
    });
  const namespaceIds = async () =>
    (
      await readJson<{ data: Array<{ id: string }> }>(
        await request('/namespaces'),
      )
    ).data.map((namespace) => namespace.id);
  const documentContent = async (docId: string) =>
    (
      await readJson<{ data: { content: string } }>(
        await request(`/${encodeURIComponent(docId)}/content`),
      )
    ).data.content;
  return {
    scan,
    status,
    listed,
    namespaceIds,
    documentContent,
    embedded,
    upload,
  };
}

function workspace() {
  const workingDirectory = join(home, 'workspace');
  mkdirSync(join(workingDirectory, 'src'), { recursive: true });
  writeFileSync(join(workingDirectory, 'README.md'), '# Alpha\n\nAbout.\n');
  writeFileSync(join(workingDirectory, 'notes.md'), '# Notes\n\nHello.\n');
  writeFileSync(join(workingDirectory, 'src', 'index.ts'), 'export {};\n');
  return workingDirectory;
}

// The Project knowledge page shows the scan's "Indexed N files" next to the
// status header and the document list, which it refetches after the scan.
// All three must count the same files.
test('Index directory reports the same files the status header and document list then read', async () => {
  const s = await station(workspace());
  const scanned = await s.scan();
  expect(scanned.status).toBe(200);
  expect(scanned.body.data).toEqual(counts({ indexed: 3 }));
  const status = await s.status();
  const listed = await s.listed();
  expect(status.documentCount).toBe(3);
  expect(listed.map((doc) => doc.path).sort()).toEqual([
    'README.md',
    'notes.md',
    join('src', 'index.ts'),
  ]);
  expect(status.totalChunks).toBe(
    listed.reduce((sum, doc) => sum + doc.chunkCount, 0),
  );
  expect(status.totalChunks).toBeGreaterThan(0);
});

test('indexing again reports the files as already indexed, not skipped', async () => {
  const s = await station(workspace());
  expect((await s.scan()).body.data?.indexed).toBe(3);
  const again = await s.scan();
  expect(again.status).toBe(200);
  expect(again.body.data).toEqual(counts({ alreadyIndexed: 3 }));
  expect((await s.status()).documentCount).toBe(3);
});

test('two first scans at once both succeed and register the namespace once', async () => {
  const s = await station(workspace());
  const [first, second] = await Promise.all([s.scan(), s.scan()]);
  expect([first.status, second.status]).toEqual([200, 200]);
  expect(
    (first.body.data?.indexed ?? 0) + (second.body.data?.indexed ?? 0),
  ).toBe(3);
  expect((await s.namespaceIds()).filter((id) => id === 'code')).toHaveLength(
    1,
  );
  expect((await s.status()).documentCount).toBe(3);
});

test('a scan with nothing to index registers no namespace', async () => {
  const s = await station(join(home, 'no-such-directory'));
  const scanned = await s.scan();
  expect(scanned.status).toBe(200);
  expect(scanned.body.data).toEqual(counts({}));
  expect(await s.namespaceIds()).not.toContain('code');
});

test('rescanning re-reads a file that changed and leaves the others as they were', async () => {
  const workingDirectory = workspace();
  const s = await station(workingDirectory);
  await s.scan();
  const before = await s.listed();
  const notes = before.find((doc) => doc.path === 'notes.md')!;

  writeFileSync(
    join(workingDirectory, 'notes.md'),
    '# Notes\n\nHello, and this was edited after it was indexed.\n',
  );
  const again = await s.scan();

  expect(again.body.data).toEqual(counts({ updated: 1, alreadyIndexed: 2 }));
  const after = await s.listed();
  // The same document, read again: its id does not change and nothing is added.
  expect(after.map((doc) => doc.id).sort()).toEqual(
    before.map((doc) => doc.id).sort(),
  );
  expect(await s.documentContent(notes.id)).toContain('this was edited');
  expect((await s.status()).documentCount).toBe(3);

  // Nothing changed since, so the next scan reads nothing again.
  expect((await s.scan()).body.data).toEqual(counts({ alreadyIndexed: 3 }));
});

test('a scan follows .gitignore, skips hidden files and folders and says how many it left out', async () => {
  const workingDirectory = workspace();
  // A folder and a file the project's own .gitignore names, a hidden folder
  // that holds configuration, and a nested .gitignore with its own rule that
  // a later `!` brings one file back from.
  mkdirSync(join(workingDirectory, 'generated'), { recursive: true });
  writeFileSync(join(workingDirectory, 'generated', 'out.md'), '# generated\n');
  writeFileSync(join(workingDirectory, 'scratch.md'), '# scratch\n');
  mkdirSync(join(workingDirectory, '.secrets'), { recursive: true });
  writeFileSync(join(workingDirectory, '.secrets', 'keys.md'), '# keys\n');
  // A hidden file of a kind the scan reads (`.json`), and one it never reads.
  writeFileSync(join(workingDirectory, '.env.json'), '{"token":"x"}\n');
  writeFileSync(join(workingDirectory, '.DS_Store'), 'binary');
  mkdirSync(join(workingDirectory, 'docs'), { recursive: true });
  writeFileSync(join(workingDirectory, 'docs', 'guide.md'), '# guide\n');
  writeFileSync(join(workingDirectory, 'docs', 'draft.md'), '# draft\n');
  writeFileSync(join(workingDirectory, 'docs', 'draft-keep.md'), '# keep\n');
  writeFileSync(
    join(workingDirectory, '.gitignore'),
    '# build output\ngenerated/\n/scratch.md\n',
  );
  writeFileSync(
    join(workingDirectory, 'docs', '.gitignore'),
    'draft*.md\n!draft-keep.md\n',
  );
  const s = await station(workingDirectory);

  const scanned = await s.scan();

  expect((await s.listed()).map((doc) => doc.path).sort()).toEqual(
    [
      'README.md',
      'notes.md',
      join('docs', 'draft-keep.md'),
      join('docs', 'guide.md'),
      join('src', 'index.ts'),
    ].sort(),
  );
  // generated/, scratch.md, .secrets/, .env.json and docs/draft.md. The
  // `.DS_Store` is not a file the scan would have read, so it is not counted.
  expect(scanned.body.data).toEqual(counts({ indexed: 5, ignored: 5 }));
});

test('a scan does not climb out of the folder to read a parent .gitignore', async () => {
  const outer = join(home, 'outer');
  mkdirSync(outer, { recursive: true });
  writeFileSync(join(outer, '.gitignore'), '*.md\n');
  const workingDirectory = join(outer, 'workspace');
  mkdirSync(workingDirectory, { recursive: true });
  writeFileSync(join(workingDirectory, 'a.md'), '# a\n');
  const s = await station(workingDirectory);

  expect((await s.scan()).body.data).toEqual(counts({ indexed: 1 }));
});

test('a .gitignore Station cannot trust leaves its folder out, and says so', async () => {
  const workingDirectory = workspace();
  mkdirSync(join(workingDirectory, 'docs'), { recursive: true });
  writeFileSync(join(workingDirectory, 'docs', 'guide.md'), '# guide\n');
  // Larger than the scan reads: Station would be guessing which files it names.
  writeFileSync(
    join(workingDirectory, 'docs', '.gitignore'),
    `${'*.log\n'.repeat(60_000)}`,
  );
  const s = await station(workingDirectory);

  const scanned = await s.scan();

  expect(scanned.body.data).toEqual(
    counts({ indexed: 3, unreadableFolders: 1 }),
  );
  expect((await s.listed()).map((doc) => doc.path)).not.toContain(
    join('docs', 'guide.md'),
  );
});

test('a scan does not overwrite a document uploaded at the same path', async () => {
  const workingDirectory = workspace();
  const s = await station(workingDirectory);
  const uploaded = await s.upload('notes.md', '# Mine\n\nUploaded by hand.\n');
  expect(uploaded.status).toBe(201);

  const scanned = await s.scan();

  // The file in the checkout has the same name and other text; the upload is
  // somebody's own document and is left exactly as it was.
  expect(scanned.body.data).toEqual(counts({ indexed: 2, alreadyIndexed: 1 }));
  const notes = (await s.listed()).find((doc) => doc.path === 'notes.md')!;
  expect(notes.source).toBe('upload');
  expect(await s.documentContent(notes.id)).toContain('Uploaded by hand');
  expect(await s.documentContent(notes.id)).not.toContain('Hello.');
});

const withTopic = (topic: string, body = 'Same body.') =>
  `---\ntopic: ${topic}\n---\n# Page\n\n${body}\n`;

test('an edit to a file’s front matter alone refreshes what is stored and embeds nothing again', async () => {
  const workingDirectory = workspace();
  writeFileSync(join(workingDirectory, 'page.md'), withTopic('first'));
  const s = await station(workingDirectory);
  await s.scan();
  const before = (await s.listed()).find((doc) => doc.path === 'page.md')!;
  expect(before.metadata).toMatchObject({ topic: 'first' });
  const embeddedBefore = s.embedded.length;

  writeFileSync(join(workingDirectory, 'page.md'), withTopic('second'));
  const again = await s.scan();

  expect(again.body.data).toEqual(counts({ updated: 1, alreadyIndexed: 3 }));
  const after = (await s.listed()).find((doc) => doc.path === 'page.md')!;
  expect(after.id).toBe(before.id);
  expect(after.metadata).toMatchObject({ topic: 'second' });
  // The body did not change, so its vectors are the ones already stored.
  expect(s.embedded.length).toBe(embeddedBefore);
  expect((await s.scan()).body.data).toEqual(counts({ alreadyIndexed: 4 }));
});

test('an edit to a file’s body embeds the new text', async () => {
  const workingDirectory = workspace();
  writeFileSync(join(workingDirectory, 'page.md'), withTopic('first'));
  const s = await station(workingDirectory);
  await s.scan();
  const embeddedBefore = s.embedded.length;

  writeFileSync(
    join(workingDirectory, 'page.md'),
    withTopic('first', 'A different body.'),
  );
  const again = await s.scan();

  expect(again.body.data).toEqual(counts({ updated: 1, alreadyIndexed: 3 }));
  expect(s.embedded.length).toBe(embeddedBefore + 1);
  expect(s.embedded.at(-1)?.join(' ')).toContain('A different body.');
});

test('a .gitignore Station cannot interpret leaves its folder out, and says so', async () => {
  const workingDirectory = workspace();
  mkdirSync(join(workingDirectory, 'docs'), { recursive: true });
  writeFileSync(join(workingDirectory, 'docs', 'guide1.md'), '# guide\n');
  // A character class: Git may leave guide1.md out, and Station cannot tell.
  writeFileSync(
    join(workingDirectory, 'docs', '.gitignore'),
    'guide[0-9].md\n',
  );
  const s = await station(workingDirectory);

  const scanned = await s.scan();

  expect(scanned.body.data).toEqual(
    counts({ indexed: 3, unreadableFolders: 1 }),
  );
  expect((await s.listed()).map((doc) => doc.path)).not.toContain(
    join('docs', 'guide1.md'),
  );
});

test('a folder nested deeper than the walk reads is counted and the scan says it stopped', async () => {
  const workingDirectory = workspace();
  const deep = join(workingDirectory, ...'abcdefghij'.split(''));
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, 'deep.md'), '# deep\n');
  const s = await station(workingDirectory);

  const scanned = await s.scan();

  expect(scanned.body.data).toEqual(
    counts({ indexed: 3, tooDeepFolders: 1, limited: true }),
  );
});

test('a scan folder Station refuses answers with its fixed sentence and names no path', async () => {
  const { KnowledgeScanFolderRefusedError } = await import(
    '../../../services/knowledge/knowledge-scan-utils.js'
  );
  const routes = new Hono().route(
    '/api/projects/:slug/knowledge',
    createKnowledgeRoutes({
      scanDirectories: async () => {
        throw new KnowledgeScanFolderRefusedError();
      },
    } as never),
  );

  const response = await routes.request('/api/projects/alpha/knowledge/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });

  expect(response.status).toBe(422);
  expect(await readJson<{ success: boolean; error: string }>(response)).toEqual(
    {
      success: false,
      error:
        "Station can't scan that folder: it is not inside the repository this knowledge namespace names. Nothing was scanned.",
    },
  );
});
