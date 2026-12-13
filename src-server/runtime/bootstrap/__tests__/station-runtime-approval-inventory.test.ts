import { ENGINE_APPROVAL_DECISIONS } from '@kontourai/station-contracts/provider';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { StationRuntime } from '../station-runtime.js';
import { installListenerLink } from '../supervisor-link.js';

vi.mock('../engine-prerequisite-priming.js', () => ({
  primeEnginePrerequisites: async () => {},
}));

const makeTempDir = trackTempDirs();

test('every adapter registered by Station boot declares its approval decisions', async () => {
  // Compose the real routes and registries without binding any listener.
  installListenerLink({
    supervised: false,
    listen: async (_name, _server, { port }) => ({ port }),
    upgraded() {},
  });
  const runtime = new StationRuntime({
    projectHomeDir: makeTempDir('station-approval-inventory-'),
    port: 0,
    host: '127.0.0.1',
    logLevel: 'error',
  });
  try {
    await runtime.initialize();
    const orchestration = runtime['orchestrationService'];
    if (!orchestration) throw new Error('Orchestration did not initialize.');
    const registered = orchestration['options'].adapterRegistry.list();
    const { kiro: _negotiatedByAcp, ...declaredAdapters } =
      ENGINE_APPROVAL_DECISIONS;
    const declarations = new Map<string, unknown>(
      Object.entries(declaredAdapters),
    );
    expect(registered.map(({ provider }) => provider).sort()).toEqual(
      [...declarations.keys()].sort(),
    );
    for (const { provider, metadata } of registered) {
      expect(metadata.approvalDecisions, provider).toEqual(
        declarations.get(provider),
      );
    }
  } finally {
    try {
      await runtime.shutdown();
    } finally {
      installListenerLink(null);
    }
  }
}, 30_000);
