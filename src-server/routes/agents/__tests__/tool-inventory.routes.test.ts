/**
 * #6863: `GET /integrations` tells a tool server that is gone from one Station
 * could not read, over real saved definitions.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { saveIntegrationConfig } from '../../../domain/config-loader-storage.js';
import { MCPService } from '../../../services/plugins/mcp-service.js';
import { createToolRoutes } from '../tools.js';

const makeTempDir = trackTempDirs();

async function listing(source?: { incomplete: boolean }) {
  const home = makeTempDir('station-inventory-');
  for (const id of ['linear', 'broken'])
    await saveIntegrationConfig(home, id, {
      id,
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'https://tools.example.test/mcp',
    });
  writeFileSync(join(home, 'integrations', 'broken', 'integration.json'), '{');
  mkdirSync(join(home, 'integrations', 'empty'));
  const loader = new ConfigLoader({
    projectHomeDir: home,
    ...(source
      ? {
          integrationSources: [
            {
              loadIntegration: () => undefined,
              listIntegrations: () => [],
              integrationsIncomplete: () => source.incomplete,
            },
          ],
        }
      : {}),
  });
  const service = {
    listIntegrations: (gaps: never) =>
      MCPService.prototype.listIntegrations.call(
        { configLoader: loader } as never,
        gaps,
      ),
    installedInstanceId: (id: string) =>
      MCPService.prototype.installedInstanceId.call(
        { configLoader: loader } as never,
        id,
      ),
    getToolAgentMap: async () => ({}),
    getMCPToolCatalog: () => [],
    getConnectionStatus: () => undefined,
  };
  const response = await createToolRoutes(service as never, vi.fn()).request(
    '/',
  );
  expect(response.status).toBe(200);
  return (await response.json()) as {
    data: Array<{ id: string; instanceId?: string }>;
    inventory: unknown;
  };
}

test('a definition Station cannot read is named, not silently missing', async () => {
  const { data, inventory } = await listing();
  expect(data.map(({ id }) => id)).toEqual(['linear']);
  expect(inventory).toEqual({ unreadable: ['broken'], complete: true });
  // What an agent's reviewed server is compared with.
  expect(data[0]!.instanceId).toBeTypeOf('string');
});

test.each([true, false])(
  'a source that skipped a package (%s) makes the list incomplete',
  async (incomplete) => {
    expect((await listing({ incomplete })).inventory).toEqual({
      unreadable: ['broken'],
      complete: !incomplete,
    });
  },
);
