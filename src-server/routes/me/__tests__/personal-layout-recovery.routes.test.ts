import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  LayoutConfig,
  LayoutReadView,
} from '@kontourai/station-contracts/layout';
import type {
  PersonalBoardDefinition,
  PersonalBoardDocument,
} from '@kontourai/station-contracts/personal-board';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { personalBoardDefinitionSchema } from '@kontourai/station-sdk/personal-board';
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
const dashboard: PersonalBoardDefinition = {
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

test('the v1 Task section accepts one Project but cannot express the combined review', () => {
  const accepts = (fields: Record<string, unknown>) =>
    personalBoardDefinitionSchema.safeParse({
      ...dashboard,
      sections: [{ ...tasks, ...fields }],
    }).success;
  expect(accepts({ projectSlug: 'release' })).toBe(true);
  expect(accepts({ projectSlugs: ['release', 'mobile'] })).toBe(false);
  expect(accepts({ status: 'blocked' })).toBe(false);
  expect(accepts({ orderBy: 'downstreamCount' })).toBe(false);
  expect(accepts({ kind: 'plugin-pane' })).toBe(false);
});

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
  const saved = await before<PersonalBoardDocument>('/boards/desk');
  expect(saved.definition).toEqual(dashboard);
  expect(saved.proposal).toEqual(dashboardProposal);
  expect(saved.revision).toBeTruthy();
  expect(
    (await before<LayoutReadView>('/layouts/desk')).paneReferences,
  ).toBeUndefined();

  const after = reader(false);
  const recovered = await after<LayoutReadView>('/layouts/desk');
  expect(recovered.id).toBe(layout.id);
  expect(recovered.config).toEqual(layout.config);
  expect(recovered.paneReferences).toEqual({ unavailableTabIds: ['timeline'] });
  expect(await after<PersonalBoardDocument>('/boards/desk')).toEqual(saved);

  const other = routes(bob, true);
  const list = await other.request('/layouts');
  expect(list.status).toBe(200);
  expect(await readJson(list)).toMatchObject({ data: [] });
  for (const family of ['boards', 'layouts']) {
    const missing = await other.request(`/${family}/absent`);
    const response = await other.request(`/${family}/desk`);
    expect(missing.status).toBe(404);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(await missing.text());
  }
  expect(readFileSync(file, 'utf8')).toBe(bytes);
});
