import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { loadOrCreateAgentRegistry } from '../../../domain/agent-registry.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { AgentService } from '../agent-service.js';

const makeTempDir = trackTempDirs();

function openService() {
  const loader = new ConfigLoader({
    projectHomeDir: makeTempDir('add-found-engine-'),
  });
  const service = new AgentService(
    loader,
    {} as ConstructorParameters<typeof AgentService>[1],
    new Map(),
    new Map(),
    new Map(),
    { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    () => loadOrCreateAgentRegistry(loader),
  );
  return { loader, service };
}

test('a found engine that was never added is added by one call, with its Agent', async () => {
  const { loader, service } = openService();
  await expect(service.materializeEngineAgent('claude')).rejects.toThrow();
  expect(
    await service.materializeEngineAgent('claude', { explicitAdd: true }),
  ).toMatchObject({ slug: 'claude', created: true });
  expect(
    await service.materializeEngineAgent('claude', { explicitAdd: true }),
  ).toMatchObject({ slug: 'claude', created: false });
  expect(
    (await loadOrCreateAgentRegistry(loader)).engineConnections.map(
      ({ id }) => id,
    ),
  ).toEqual(['claude']);
});

test('an engine Station does not know is still refused', async () => {
  const { service } = openService();
  await expect(
    service.materializeEngineAgent('somebody-elses', { explicitAdd: true }),
  ).rejects.toThrow();
});
