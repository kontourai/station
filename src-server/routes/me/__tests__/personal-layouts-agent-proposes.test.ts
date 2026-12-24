/**
 * Authority model v2, E-10 (S3 SQ-1): an agent proposes changes to a
 * person's apps and never writes them. Station's internal token is never the
 * operator here: it resolves as the operator to the principal resolver, so
 * without this refusal an agent could add, reorder or remove the operator's
 * apps, and the remove route deletes Boards.
 */
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { ownedLayoutStore } from '../../../services/layouts/personal-layout-service.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import { createPersonalLayoutRoutes } from '../personal-layouts.js';

const makeTempDir = trackTempDirs();

function harness() {
  const home = makeTempDir('station-agent-proposes-');
  let nextId = 0;
  // Every caller resolves to the same person: the refusal is about agents.
  const app = createPersonalLayoutRoutes(
    ownedLayoutStore(new FileStorageAdapter(home)),
    {
      resolvePrincipal: () => humanPrincipal('test', 'alice', 'Alice'),
      listAgents: async () => [],
      newId: () => `board-${++nextId}`,
      paneAppsEnabled: () => true,
    },
  );
  const send = (
    as: 'person' | 'internal' | 'agent-tool',
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const request = new Request(`http://station.test${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(as === 'agent-tool'
          ? {
              [STATION_CONTROL_ORIGIN_HEADER]:
                STATION_CONTROL_ORIGIN_AGENT_TOOL,
            }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (as === 'internal')
      setRuntimeAuthenticatedRequestPrincipal(request, {
        kind: 'internal',
        credential: 'fixture-internal',
        authority: undefined,
        source: 'bearer',
      });
    return app.request(request);
  };
  const list = async () =>
    (
      (await (await send('person', 'GET', '/layouts')).json()) as {
        data: Array<{ slug: string; name: string }>;
      }
    ).data.map((item) => `${item.slug}:${item.name}`);
  return { send, list };
}

/** Every write in the personal `/layouts` family. */
const WRITES = [
  ['POST', '/layouts', { slug: 'agent-app', name: 'Agent app' }],
  ['POST', '/layouts/reorder', { slugs: ['beta', 'alpha'] }],
  [
    'POST',
    '/layouts/from-plugin-pane',
    { plugin: 'some-plugin', workspacePaneId: 'some-plugin.pane' },
  ],
  [
    'POST',
    '/layouts/from-plugin-layout',
    { plugin: 'some-plugin', layoutSlug: 'main' },
  ],
  ['POST', '/layouts/from-plugin-pane/remove', { plugin: 'some-plugin' }],
  ['PUT', '/layouts/alpha', { name: 'Renamed by an agent' }],
  ['POST', '/layouts/alpha/clone', { slug: 'alpha-copy', name: 'Copy' }],
  ['POST', '/layouts/alpha/promote', { projectSlug: 'demo' }],
  ['POST', '/layouts/clone-project', { projectSlug: 'demo' }],
  ['DELETE', '/layouts/alpha', undefined],
] as const;

describe('E-10: agents never write a person’s apps', () => {
  test.each(['internal', 'agent-tool'] as const)(
    '%s is refused on every app write, and nothing changes',
    async (as) => {
      const { send, list } = harness();
      for (const slug of ['alpha', 'beta'])
        expect(
          (await send('person', 'POST', '/layouts', { slug, name: slug }))
            .status,
        ).toBe(201);
      const before = await list();
      for (const [method, path, body] of WRITES) {
        const response = await send(as, method, path, body);
        expect({ method, path, status: response.status }).toEqual({
          method,
          path,
          status: 403,
        });
        expect(((await response.json()) as { code: string }).code).toBe(
          'agent_proposes_only',
        );
      }
      expect(await list()).toEqual(before);
    },
  );

  test('an agent still reads the apps and proposes a Board', async () => {
    const { send } = harness();
    expect(
      (await send('person', 'POST', '/layouts', { slug: 'daily', name: 'D' }))
        .status,
    ).toBe(201);
    expect((await send('internal', 'GET', '/layouts')).status).toBe(200);
    const proposal = await send('internal', 'POST', '/boards/daily/proposal', {
      revision: 'stale',
      definition: {},
    });
    // Refused or not on its own merits, but never as an app write.
    const body = (await proposal.json()) as { code?: string };
    expect(body.code).not.toBe('agent_proposes_only');
  });

  test('single-user mode: the operator adds, reorders, renames and removes apps as before', async () => {
    const { send, list } = harness();
    for (const slug of ['alpha', 'beta'])
      expect(
        (await send('person', 'POST', '/layouts', { slug, name: slug })).status,
      ).toBe(201);
    expect(
      (
        await send('person', 'POST', '/layouts/reorder', {
          slugs: ['beta', 'alpha'],
        })
      ).status,
    ).toBe(200);
    expect(
      (await send('person', 'PUT', '/layouts/alpha', { name: 'Renamed' }))
        .status,
    ).toBe(200);
    expect(await list()).toEqual(['beta:beta', 'alpha:Renamed']);
    expect((await send('person', 'DELETE', '/layouts/alpha')).status).toBe(200);
    expect(await list()).toEqual(['beta:beta']);
  });
});
