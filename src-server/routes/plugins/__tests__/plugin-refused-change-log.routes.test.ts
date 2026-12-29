import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConsentChannelService } from '../../../services/consent/consent-channel.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { createPluginRoutes } from '../plugins.js';
import { operatorPluginVisibility } from './plugin-visibility-test-support.js';

const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

test('an install refused by a Station that does not know when it began says so in the log', async () => {
  const home = makeTempDir('station-refused-change-');
  const store = new EventStore(join(home, 'events.sqlite'), undefined, {
    exact: () => null,
    probe: () => ({ state: 'unavailable' }),
  });
  stores.push(store);
  const channel = new ConsentChannelService();
  channel.markListening(4978);
  const source = join(home, 'source');
  mkdirSync(join(home, 'plugins'));
  mkdirSync(source);
  writeFileSync(
    join(source, 'plugin.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'reading-list',
      version: '1.0.0',
    }),
  );
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as any;
  const app = withOperatorPrincipal(
    createPluginRoutes(home, logger, undefined, {
      visibility: operatorPluginVisibility(home),
      packageMcpJournal: store.createPackageMcpAdmissionJournal(),
      consentChannel: channel,
      // The runtime's own owner is not the subject: run the change as it is.
      applyConfigurationMutation: async (operation) =>
        operation(async () => {}, { status: 'applied' } as never),
      settleProviderAdapterRetirements: async () => {},
      reconcileEngineConnections: async () => {},
      removeEngineConnections: async () => {},
      quiesceEventSubscriptions: async () => ({ release() {} }),
      reconcileEventSubscriptions: async () => ({ kind: 'applied' }),
    }),
  );
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const preview = (await (await post('/preview', { source })).json()) as any;
  const response = await post('/install', {
    source,
    skip: [],
    consent: {
      contentDigest: preview.contentDigest,
      grantRevision: preview.grantRevision,
      permissions: preview.permissions.required,
      dependencies: [],
    },
  });

  expect(response.status).toBe(500);
  expect(
    logger.warn.mock.calls.filter(
      ([message]: [string]) => message === 'Plugin change refused',
    ),
  ).toEqual([
    [
      'Plugin change refused',
      {
        change: 'install',
        reason: 'record-unavailable',
        ownStartTimeKnown: false,
        recordReadable: true,
      },
    ],
  ]);
});
