/**
 * #6000 — `POST /api/me/layouts/from-plugin-pane`: a pane-only plugin becomes
 * the caller's own app.
 *
 * Drives the real Hono handlers over a real `FileStorageAdapter` and a real
 * `DistributionProfileService` reading plugin manifests from a temporary
 * Station home, the same reader production wires
 * (`runtime-routes.ts`'s `layoutCatalog`).
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LayoutConfig } from '@kontourai/station-contracts/layout';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ownedLayoutStore } from '../../../services/layouts/personal-layout-service.js';
import { DistributionProfileService } from '../../../services/plugins/distribution-profile-service.js';
import { createPersonalLayoutRoutes } from '../personal-layouts.js';

const makeTempDir = trackTempDirs();

const PLUGIN = 'drops';
const PANE_ID = 'pane:plugin%3Adrops:drops:workspace';

function pane(overrides: Record<string, unknown> = {}) {
  return {
    version: '1.0',
    id: PANE_ID,
    name: 'Drops',
    icon: '💧',
    description: 'Watch limited releases.',
    rendererId: 'renderer:plugin%3Adrops:plugin-component:drops-workspace',
    renderer: { kind: 'plugin-component', name: 'drops-workspace' },
    placement: { supportedRegions: ['primary'], preferredRegion: 'primary' },
    modes: [{ id: 'default' }],
    provenance: { origin: 'plugin', pluginId: PLUGIN },
    lifecycle: { stage: 'stable' },
    ...overrides,
  };
}

function writePlugin(home: string, name: string, panes: unknown[]) {
  const dir = join(home, 'plugins', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({
      name,
      displayName: name,
      version: '0.1.0',
      workspacePanes: panes,
    }),
  );
}

function harness(
  options: {
    previewOn?: boolean;
    canSeePlugin?: (pluginId: string) => boolean;
    panes?: unknown[];
  } = {},
) {
  const home = makeTempDir('station-pane-apps-');
  writePlugin(home, PLUGIN, options.panes ?? [pane()]);
  const catalog = new DistributionProfileService(home, undefined, undefined);
  let preview = options.previewOn ?? true;
  let nextId = 0;
  const app = createPersonalLayoutRoutes(
    ownedLayoutStore(new FileStorageAdapter(home)),
    {
      resolvePrincipal: () => humanPrincipal('test', 'alice', 'Alice'),
      listAgents: async () => [],
      newId: () => `board-${++nextId}`,
      listPluginPanes: () => catalog.listPluginWorkspacePaneContributions(),
      paneAppsEnabled: () => preview,
      ...(options.canSeePlugin
        ? {
            canSeePlugin: (_c: unknown, id: string) =>
              options.canSeePlugin!(id),
          }
        : {}),
    },
  );
  const add = (
    body: Record<string, unknown> = { plugin: PLUGIN, paneId: PANE_ID },
  ) =>
    app.request('/layouts/from-plugin-pane', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const list = async () =>
    (
      (await (await app.request('/layouts')).json()) as {
        data: { slug: string; plugin?: string; name: string }[];
      }
    ).data;
  return {
    app,
    home,
    add,
    list,
    setPreview: (on: boolean) => {
      preview = on;
    },
  };
}

describe('POST /layouts/from-plugin-pane', () => {
  test('adds a pane that needs no project as a Board with one plugin tab', async () => {
    const { add, list, app } = harness();
    const response = await add();
    expect(response.status).toBe(201);
    const created = ((await response.json()) as { data: LayoutConfig }).data;
    expect(created).toMatchObject({
      slug: 'drops',
      name: 'Drops',
      icon: '💧',
      description: 'Watch limited releases.',
      config: {
        plugin: PLUGIN,
        tabs: [
          {
            id: 'main',
            label: 'Drops',
            component: { kind: 'plugin-component', name: 'drops-workspace' },
          },
        ],
      },
    });
    expect(created.subject).toBeUndefined();
    expect(await list()).toEqual([
      expect.objectContaining({ slug: 'drops', name: 'Drops', plugin: PLUGIN }),
    ]);
    const read = await app.request('/layouts/drops');
    expect(read.status).toBe(200);
  });

  test('adding the same pane twice answers the Board it already made', async () => {
    const { add, list, app } = harness();
    expect((await add()).status).toBe(201);
    // Renamed by the person: still the same app, matched by what it renders.
    await app.request('/layouts/drops', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'My drops' }),
    });
    const again = await add();
    expect(again.status).toBe(200);
    expect(((await again.json()) as { data: LayoutConfig }).data).toMatchObject(
      { slug: 'drops', name: 'My drops' },
    );
    expect(await list()).toHaveLength(1);
  });

  test('concurrent adds make one Board', async () => {
    const { add, list } = harness();
    const statuses = (await Promise.all([add(), add(), add()])).map(
      (response) => response.status,
    );
    expect(statuses.sort()).toEqual([200, 200, 201]);
    expect(await list()).toHaveLength(1);
  });

  test('a slug another Board uses is numbered past, not overwritten', async () => {
    const { add, app, list } = harness();
    await app.request('/layouts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'drops', name: 'Shoe drops' }),
    });
    const response = await add();
    expect(response.status).toBe(201);
    expect(((await response.json()) as { data: LayoutConfig }).data.slug).toBe(
      'drops-2',
    );
    expect((await list()).map((board) => board.slug).sort()).toEqual([
      'drops',
      'drops-2',
    ]);
  });

  test.each([
    ['project', { project: true }],
    ['task', { task: true }],
    ['session', { session: true }],
  ])(
    'refuses a pane whose only mode needs a %s',
    async (_label, requirement) => {
      const { add, list } = harness({
        panes: [
          pane({ modes: [{ id: 'default', contextRequirement: requirement }] }),
        ],
      });
      const response = await add();
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        success: false,
        code: 'pane_needs_context',
      });
      expect(await list()).toEqual([]);
    },
  );

  test('refuses a pane that only docks beside other work', async () => {
    const { add, list } = harness({
      panes: [pane({ placement: { supportedRegions: ['secondary'] } })],
    });
    expect((await add()).status).toBe(400);
    expect(await list()).toEqual([]);
  });

  test('a plugin the caller cannot see answers like one that is not installed', async () => {
    const hidden = harness({ canSeePlugin: () => false });
    const hiddenResponse = await hidden.add();
    const missing = harness();
    const missingResponse = await missing.add({
      plugin: 'not-installed',
      paneId: PANE_ID,
    });
    expect(hiddenResponse.status).toBe(404);
    expect(missingResponse.status).toBe(404);
    expect(await hiddenResponse.json()).toEqual(await missingResponse.json());
    expect(await hidden.list()).toEqual([]);
  });

  test('an unknown pane of an installed plugin is not found', async () => {
    const { add } = harness();
    expect((await add({ plugin: PLUGIN, paneId: 'pane:other' })).status).toBe(
      404,
    );
  });

  test('refuses with the typed preview answer while Plugin apps is off, and writes nothing', async () => {
    const { add, list, setPreview } = harness({ previewOn: false });
    const response = await add();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      success: false,
      code: 'feature_preview_disabled',
      previewId: 'pane-apps',
    });
    expect(await list()).toEqual([]);
    // The choice is read per request, not at composition.
    setPreview(true);
    expect((await add()).status).toBe(201);
  });

  test('refuses a body with fields it does not take', async () => {
    const { add } = harness();
    expect(
      (await add({ plugin: PLUGIN, paneId: PANE_ID, slug: 'mine' })).status,
    ).toBe(400);
  });
});

/**
 * #6086 — removing a plugin also takes away the apps Add to my apps made
 * from its panes, unless the person has changed them since.
 */
describe('the app Boards removing a plugin takes away', () => {
  const json = (body: unknown) => ({
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  type Listed = {
    plugin: string;
    remove: { slug: string; name: string }[];
    keep: { slug: string; name: string }[];
  };
  const boardsOf = async (
    app: ReturnType<typeof harness>['app'],
    plugin = PLUGIN,
  ) => {
    const response = await app.request(
      `/layouts/from-plugin-pane/boards?plugin=${encodeURIComponent(plugin)}`,
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { data: Listed }).data;
  };
  const removeApps = (
    app: ReturnType<typeof harness>['app'],
    slugs: string[],
    plugin = PLUGIN,
  ) =>
    app.request('/layouts/from-plugin-pane/remove', {
      method: 'POST',
      ...json({ plugin, slugs }),
    });

  test('the Board it made records how it was made', async () => {
    const { add } = harness();
    const created = ((await (await add()).json()) as { data: LayoutConfig })
      .data;
    expect(created.config.paneApp).toEqual({
      plugin: PLUGIN,
      paneId: PANE_ID,
      component: 'drops-workspace',
      name: 'Drops',
    });
  });

  test('names unchanged apps to remove and changed ones to keep', async () => {
    const { add, app } = harness({
      panes: [
        pane(),
        pane({
          id: 'pane:plugin%3Adrops:drops:history',
          name: 'History',
          rendererId: 'renderer:drops-history',
          renderer: { kind: 'plugin-component', name: 'drops-history' },
        }),
        pane({
          id: 'pane:plugin%3Adrops:drops:calendar',
          name: 'Calendar',
          rendererId: 'renderer:drops-calendar',
          renderer: { kind: 'plugin-component', name: 'drops-calendar' },
        }),
      ],
    });
    expect((await add()).status).toBe(201);
    const history = (await (
      await add({ plugin: PLUGIN, paneId: 'pane:plugin%3Adrops:drops:history' })
    ).json()) as { data: LayoutConfig };
    const calendar = (await (
      await add({
        plugin: PLUGIN,
        paneId: 'pane:plugin%3Adrops:drops:calendar',
      })
    ).json()) as { data: LayoutConfig };
    const writes: Response[] = [];
    // Renamed.
    writes.push(
      await app.request(`/layouts/${history.data.slug}`, {
        method: 'PUT',
        ...json({ name: 'Past drops' }),
      }),
    );
    // Given a second tab.
    writes.push(
      await app.request(`/layouts/${calendar.data.slug}`, {
        method: 'PUT',
        ...json({
          config: {
            ...calendar.data.config,
            tabs: [
              ...(calendar.data.config.tabs as unknown[]),
              { id: 'notes', label: 'Notes', component: 'notes' },
            ],
          },
        }),
      }),
    );
    // A copy of the app, and a Board the person made naming the same plugin.
    writes.push(
      await app.request('/layouts/drops/clone', {
        method: 'POST',
        ...json({ slug: 'drops-copy', name: 'Drops' }),
      }),
    );
    writes.push(
      await app.request('/layouts', {
        method: 'POST',
        ...json({
          slug: 'hand-made',
          name: 'Drops',
          config: {
            plugin: PLUGIN,
            tabs: [
              {
                id: 'main',
                label: 'Drops',
                component: {
                  kind: 'plugin-component',
                  name: 'drops-workspace',
                },
              },
            ],
          },
        }),
      }),
    );
    expect(writes.map((response) => response.status)).toEqual([
      200, 200, 201, 201,
    ]);

    const listed = await boardsOf(app);
    expect(listed.remove).toEqual([{ slug: 'drops', name: 'Drops' }]);
    expect(listed.keep.map((board) => board.name).sort()).toEqual([
      'Calendar',
      'Past drops',
    ]);
    expect(await boardsOf(app, 'other-plugin')).toEqual({
      plugin: 'other-plugin',
      remove: [],
      keep: [],
    });
  });

  test('removes only the unchanged Boards the question named, after the plugin is gone', async () => {
    const { add, app, home, list } = harness({
      panes: [
        pane(),
        pane({
          id: 'pane:plugin%3Adrops:drops:history',
          name: 'History',
          rendererId: 'renderer:drops-history',
          renderer: { kind: 'plugin-component', name: 'drops-history' },
        }),
      ],
    });
    await add();
    await add({ plugin: PLUGIN, paneId: 'pane:plugin%3Adrops:drops:history' });
    const named = (await boardsOf(app)).remove.map((board) => board.slug);
    expect(named.sort()).toEqual(['drops', 'drops-2']);
    // Renamed after the question was asked: kept.
    await app.request('/layouts/drops-2', {
      method: 'PUT',
      ...json({ name: 'Past drops' }),
    });
    await app.request('/layouts', {
      method: 'POST',
      ...json({ slug: 'notes', name: 'Notes' }),
    });
    rmSync(join(home, 'plugins', PLUGIN), { recursive: true, force: true });

    const response = await removeApps(app, [...named, 'notes', 'missing']);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { plugin: PLUGIN, removed: ['drops'], kept: ['drops-2'] },
    });
    expect((await list()).map((board) => board.slug).sort()).toEqual([
      'drops-2',
      'notes',
    ]);
  });

  test('a Board the question did not name is not removed', async () => {
    const { add, app, list } = harness();
    await add();
    const response = await removeApps(app, []);
    expect(await response.json()).toMatchObject({
      data: { removed: [], kept: [] },
    });
    expect(await list()).toHaveLength(1);
  });

  test('reinstalling and adding again makes the app again', async () => {
    const { add, app, home } = harness();
    await add();
    rmSync(join(home, 'plugins', PLUGIN), { recursive: true, force: true });
    await removeApps(app, ['drops']);
    writePlugin(home, PLUGIN, [pane()]);
    const again = await add();
    expect(again.status).toBe(201);
    expect(((await again.json()) as { data: LayoutConfig }).data.slug).toBe(
      'drops',
    );
  });

  test('both answer the typed preview refusal while Plugin apps is off, and remove nothing', async () => {
    const { add, app, list, setPreview } = harness();
    await add();
    setPreview(false);
    const read = await app.request(
      `/layouts/from-plugin-pane/boards?plugin=${PLUGIN}`,
    );
    const removal = await removeApps(app, ['drops']);
    for (const response of [read, removal]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        code: 'feature_preview_disabled',
        previewId: 'pane-apps',
      });
    }
    expect(await list()).toHaveLength(1);
  });

  test('a Board named from-plugin-pane is still readable', async () => {
    const { app } = harness();
    await app.request('/layouts', {
      method: 'POST',
      ...json({ slug: 'from-plugin-pane', name: 'Odd name' }),
    });
    expect((await app.request('/layouts/from-plugin-pane')).status).toBe(200);
  });
});
