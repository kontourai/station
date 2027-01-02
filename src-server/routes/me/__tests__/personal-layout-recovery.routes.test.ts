import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  LayoutConfig,
  LayoutReadView,
} from '@kontourai/station-contracts/layout';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { expect, test } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { layoutOwnerDirectory } from '../../../domain/layout-owner-storage.js';
import { ownedLayoutStore } from '../../../services/layouts/personal-layout-service.js';
import { createPersonalLayoutRoutes } from '../personal-layouts.js';

const makeTempDir = trackTempDirs();
const alice = humanPrincipal('oidc', 'alice', 'Alice');
const bob = humanPrincipal('oidc', 'bob', 'Bob');
const tasks = {
  id: 'work',
  kind: 'tasks',
  title: 'Review queue',
  width: 'full',
  limit: 8,
} as const;
const dashboard = {
  version: 1,
  name: 'Release review',
  description: '',
  sections: [
    tasks,
    {
      id: 'note',
      kind: 'note',
      title: 'Reminder',
      width: 'half',
      body: 'Check rollback privately',
    },
    {
      id: 'links',
      kind: 'links',
      title: 'References',
      width: 'half',
      links: [{ label: 'Release', href: '/projects/release' }],
    },
  ],
};

test('a fresh reader recovers a private dashboard and its separate draft after plugin visibility is lost', async () => {
  const home = makeTempDir('station-private-review-');
  const owner = { kind: 'principal', principal: alice } as const;
  const dashboardProposal = {
    ...dashboard,
    name: 'Pending review',
    sections: [{ ...tasks, projectSlug: 'mobile' }],
  };
  const tabs = [
    {
      id: 'timeline',
      label: 'Timeline',
      component: { kind: 'plugin-component', name: 'release-chart' },
    },
  ];
  const layout: LayoutConfig = {
    id: 'private-id',
    owner,
    slug: 'desk',
    type: 'custom',
    name: dashboard.name,
    config: { dashboard, dashboardProposal, tabs, plugin: 'charts' },
    createdAt: '2026-10-22T12:00:00Z',
    updatedAt: '2026-10-22T12:00:00Z',
  };
  // Seed the old file directly so future writers cannot normalize the fixture.
  const directory = layoutOwnerDirectory(home, owner);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, 'desk.json');
  const bytes = `${JSON.stringify(layout, null, 2)}\n`;
  writeFileSync(file, bytes);

  function routes(principal: typeof alice, visible: boolean) {
    return createPersonalLayoutRoutes(
      ownedLayoutStore(new FileStorageAdapter(home)),
      {
        resolvePrincipal: () => principal,
        canSeePlugin: (_context, id) => visible && id === 'charts',
        listAgents: async () => [],
      },
    );
  }

  function reader(visible: boolean) {
    const app = routes(alice, visible);
    return async <T>(path: string) => {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      return (await readJson<{ data: T }>(response)).data;
    };
  }

  const before = reader(true);
  const saved = await before<LayoutReadView>('/layouts/desk');
  expect(saved.config).toEqual(layout.config);
  expect(saved.paneReferences).toBeUndefined();

  const after = reader(false);
  const recovered = await after<LayoutReadView>('/layouts/desk');
  expect(recovered.id).toBe(layout.id);
  expect(recovered.config).toEqual(layout.config);
  expect(recovered.paneReferences).toEqual({ unavailableTabIds: ['timeline'] });
  const own = routes(alice, true);
  for (const [method, path] of [
    ['GET', '/boards/desk'],
    ['PUT', '/boards/desk'],
    ['POST', '/boards/desk/proposal'],
    ['DELETE', '/boards/desk/proposal'],
  ] as const)
    expect((await own.request(path, { method })).status).toBe(404);
  for (const config of [{ dashboard }, { dashboardProposal }]) {
    const result = await own.request('/layouts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'new', name: 'New', config }),
    });
    expect(result.status).toBe(400);
  }

  const other = routes(bob, true);
  const list = await other.request('/layouts');
  expect(list.status).toBe(200);
  expect(await readJson(list)).toMatchObject({ data: [] });
  const missing = await other.request('/layouts/absent');
  const response = await other.request('/layouts/desk');
  expect(missing.status).toBe(404);
  expect(response.status).toBe(404);
  expect(await response.text()).toBe(await missing.text());
  expect(readFileSync(file, 'utf8')).toBe(bytes);
});
