import { expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  addSignedInEngine,
  loadOrCreateAgentRegistry,
  signedInEngineIsAdded,
} from '../agent-registry.js';
import { ConfigLoader } from '../config-loader.js';

const makeTempDir = trackTempDirs();

test('signing in adds the engine with one Agent, however often it happens', async () => {
  const loader = new ConfigLoader({
    projectHomeDir: makeTempDir('signed-in-engine-'),
  });
  expect(await signedInEngineIsAdded(loader, 'claude', 'Claude Code')).toBe(
    false,
  );
  const [first, second] = await Promise.all([
    addSignedInEngine(loader, 'claude', 'Claude Code'),
    addSignedInEngine(loader, 'claude', 'Claude Code'),
  ]);
  expect([first.slug, second.slug]).toEqual(['claude', 'claude']);
  expect([first.created, second.created].filter(Boolean)).toHaveLength(1);
  expect(
    (await loadOrCreateAgentRegistry(loader)).engineConnections.filter(
      ({ id }) => id === 'claude',
    ),
  ).toHaveLength(1);
  expect((await loader.listAgents()).map(({ slug }) => slug)).toEqual([
    'claude',
  ]);
  expect(await signedInEngineIsAdded(loader, 'claude', 'Claude Code')).toBe(
    true,
  );
});
