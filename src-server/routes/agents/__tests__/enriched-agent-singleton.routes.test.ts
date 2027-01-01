import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  loadOrCreateAgentRegistry,
  registerEngineConnection,
} from '../../../domain/agent-registry.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { createLogger } from '../../../utils/logger.js';
import {
  agentCatalogReadSeam,
  createEnrichedAgentRoutes,
} from '../enriched-agents.js';

const makeTempDir = trackTempDirs();
const reads = vi.hoisted(() => [] as string[]);
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    readFile: (...args: Parameters<typeof fs.readFile>) => {
      if (String(args[0]).endsWith('agent.json')) reads.push(String(args[0]));
      return fs.readFile(...args);
    },
  };
});

async function fixture() {
  const home = makeTempDir('station-single-agent-');
  const loader = new ConfigLoader({
    projectHomeDir: home,
    pluginAgentAdmission: (_, generation) => generation === 'active',
  });
  await registerEngineConnection(loader, 'codex');
  const registry = () => loadOrCreateAgentRegistry(loader);
  const id = engineConnectionId('codex');
  const metadata = new Map([
    [
      'default',
      {
        slug: 'default',
        name: 'Station',
        execution: { agentConnectionId: id },
      },
    ],
  ]);
  const logger = createLogger({ name: 'single-agent-test' });
  const service = new AgentService(
    loader,
    new FileStorageAdapter(home),
    new Map(),
    metadata,
    new Map(),
    logger,
    registry,
  );
  const getDefaultAgentIds = vi.fn(
    async () =>
      new Set<string>(
        (await registry()).defaultAgents.map((agent) => agent.id),
      ),
  );
  const app = createEnrichedAgentRoutes({
    ...agentCatalogReadSeam(service),
    agentMetadataMap: metadata,
    activeAgents: new Map(),
    getDefaultAgentIds,
    getRuntimeConnections: async () => [],
    getEngineConnectionIdentities: async () => [
      { id, type: 'codex', engineId: engineId('codex') },
    ],
    defaultModel: 'test',
    defaultTools: { mcpServers: [], autoApprove: [] },
    logger,
  });
  function write(slug: string, connection?: string) {
    const dir = join(home, 'agents', slug);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'agent.json');
    writeFileSync(
      path,
      JSON.stringify({
        name: slug,
        prompt: 'Help.',
        execution: connection ? { agentConnectionId: connection } : undefined,
      }),
    );
    return path;
  }
  async function request(url: string, status = 200) {
    reads.length = 0;
    const response = await app.request(url);
    expect(response.status).toBe(status);
    const body = await response.json();
    if (status === 404)
      expect(body).toEqual({ success: false, error: 'Agent not found' });
    return body;
  }
  return { home, write, request, getDefaultAgentIds };
}

test('detail and binding read just the selected definition and observe replacement and deletion', async () => {
  const { write, request } = await fixture();
  const path = write('writer', 'codex');
  write('editor');
  expect(await request('/writer')).toMatchObject({
    data: { slug: 'writer', execution: { agentConnectionId: 'codex' } },
  });
  expect(reads).toEqual([path, path]);
  write('writer', 'claude');
  expect(await request('/writer/binding')).toEqual({
    success: true,
    data: { agentConnectionId: 'claude' },
  });
  expect(reads).toEqual([path, path]);
  expect(await request('/')).toMatchObject({
    data: expect.arrayContaining([
      expect.objectContaining({ slug: 'writer' }),
      expect.objectContaining({ slug: 'editor' }),
    ]),
  });
  rmSync(path);
  await request('/writer', 404);
  expect(reads).toEqual([]);
});

test('both runtime-bound Station and registry engine aliases respect other persisted bindings', async () => {
  const { write, request, getDefaultAgentIds } = await fixture();
  for (const slug of ['station', 'codex']) {
    expect(await request(`/${slug}/binding`)).toMatchObject({
      data: { agentConnectionId: 'codex' },
    });
  }
  const path = write('worker', 'codex');
  async function expectAliasesSuppressed() {
    for (const slug of ['station', 'codex']) {
      for (const url of [`/${slug}`, `/${slug}/binding`]) {
        await request(url, 404);
        expect(reads).toEqual([path]);
      }
    }
  }
  await expectAliasesSuppressed();
  // The route's separately read defaults may lag behind the service snapshot.
  getDefaultAgentIds.mockResolvedValue(new Set());
  await expectAliasesSuppressed();
});

test('exact directory selection preserves plugin admission, invalid file omission and symlink exclusion', async () => {
  const { home, write, request } = await fixture();
  const path = write('writer');
  const dir = join(home, 'agents', 'writer');
  symlinkSync(dir, join(home, 'agents', 'linked'), 'junction');
  for (const slug of [
    'linked',
    'Writer',
    '..%2Fagents%2Fwriter',
    'writer%2Fother',
  ]) {
    await request(`/${slug}`, 404);
    expect(reads).toEqual([]);
  }
  const owner = join(dir, '.station-plugin-owner.json');
  writeFileSync(
    owner,
    JSON.stringify({ plugin: 'tools', generation: 'inactive' }),
  );
  await request('/writer/binding', 404);
  writeFileSync(
    owner,
    JSON.stringify({ plugin: 'tools', generation: 'active' }),
  );
  expect(await request('/writer')).toMatchObject({ data: { slug: 'writer' } });
  writeFileSync(path, '{');
  await request('/writer', 404);
  expect(reads).toEqual([path]);
});
