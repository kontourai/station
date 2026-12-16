import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { runCli } from '../../packages/cli/src/cli.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../src-server/domain/file-storage-adapter.js';
import {
  createMarkdownFolderDescriptor,
  markdownFolderIdentity,
} from '../../src-server/knowledge-store/adapters/markdown-folder.js';
import { KnowledgeStoreProvider } from '../../src-server/knowledge-store/knowledge-store-provider.js';
import { localRecall } from '../../src-server/services/knowledge/local-recall.js';

const temp = trackTempDirs();
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test('an authenticated point copy becomes searchable only after connection and survives disconnect', async () => {
  const base = temp('station-source-copy-');
  const home = join(base, 'home');
  const folder = join(base, 'snapshot');
  await mkdir(home);
  vi.stubEnv('STATION_HOME', home);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const calls: string[] = [];
  const fixture = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    calls.push(`${req.method} ${req.url}`);
    if (req.url === '/api/feature-previews' && !req.headers['api-key'])
      return res.end(
        JSON.stringify({
          success: true,
          data: [{ id: 'scoped-recall', enabled: true }],
        }),
      );
    if (
      req.url === '/collections/manual/points/23' &&
      req.headers['api-key'] === 'test-point' &&
      !req.headers.authorization
    )
      return res.end(
        JSON.stringify({
          result: { id: 23, payload: { text: 'Code LIMESTONE-731 is ready.' } },
        }),
      );
    res.writeHead(403).end();
  });
  fixture.listen(0, '127.0.0.1');
  try {
    await once(fixture, 'listening');
    const url = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;
    vi.stubEnv('STATION_SNAPSHOT_QDRANT_URL', url);
    vi.stubEnv('QDRANT_API_KEY', 'test-point');
    await runCli([
      'knowledge',
      'snapshot',
      'qdrant',
      'manual/23',
      `--out=${folder}`,
      `--api-base=${url}`,
    ]);
    const provider = new KnowledgeStoreProvider(new FileStorageAdapter(home));
    provider.registerAdapter(createMarkdownFolderDescriptor(home, () => true));
    const search = async () =>
      localRecall(
        provider,
        await provider.listRoots(),
        'LIMESTONE-731',
        5,
        AbortSignal.timeout(10000),
      );
    expect((await search()).data).toHaveLength(0);
    const root = await provider.createRoot({
      scope: { kind: 'personal' },
      adapterId: 'markdown-folder',
      storeRoot: folder,
      displayName: 'Copy',
      folderIdentity: await markdownFolderIdentity(folder),
    });
    const results = await search();
    expect(results.data).toHaveLength(1);
    const match = results.data[0];
    expect(match.rootId).toBe(root.id);
    expect(match.excerpt).toContain('Qdrant point · manual/23');
    const file = await readFile(join(folder, 'qdrant.txt'), 'utf8');
    expect(file).toContain('Code LIMESTONE-731 is ready.');
    expect(
      (await (await provider.adapterFor(root.id)).get(match.recordId))?.body,
    ).toBe(file);
    await provider.removeRoot(root.id, root);
    expect((await search()).data).toHaveLength(0);
    expect(await readFile(join(folder, 'qdrant.txt'), 'utf8')).toBe(file);
    expect(calls).toEqual([
      'GET /api/feature-previews',
      'GET /collections/manual/points/23',
    ]);
  } finally {
    await new Promise<void>((resolve) => fixture.close(() => resolve()));
  }
});
