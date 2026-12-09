/**
 * #5462 — `POST /api/me/layouts/from-plugin-layout`: an installed plugin's
 * layout becomes the caller's own app, an Apps row in the sidebar.
 *
 * Drives the real Hono handlers over a real `FileStorageAdapter` and a real
 * `DistributionProfileService` reading the real Enterprise example
 * (`examples/enterprise-layout`) from a temporary Station home, resolved the
 * way `runtime-routes.ts` resolves it.
 */
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { LayoutConfig } from '@kontourai/station-contracts/layout';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ownedLayoutStore } from '../../../services/layouts/personal-layout-service.js';
import { DistributionProfileService } from '../../../services/plugins/distribution-profile-service.js';
import { createPersonalLayoutRoutes } from '../personal-layouts.js';

const makeTempDir = trackTempDirs();

const ENTERPRISE = 'enterprise-layout';
const EXAMPLE = resolve(__dirname, '../../../../examples/enterprise-layout');

function installEnterprise(home: string) {
  const dir = join(home, 'plugins', ENTERPRISE);
  mkdirSync(dir, { recursive: true });
  for (const entry of ['plugin.json', 'layout.json', 'agents', 'prompts'])
    cpSync(join(EXAMPLE, entry), join(dir, entry), { recursive: true });
}

/** A plugin whose only layout works on a project's files. */
function installCodingLayout(home: string) {
  const dir = join(home, 'plugins', 'repo-desk');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({
      name: 'repo-desk',
      displayName: 'Repo desk',
      version: '0.1.0',
      layout: { slug: 'repo-desk', source: './layout.json' },
    }),
  );
  writeFileSync(
    join(dir, 'layout.json'),
    JSON.stringify({
      name: 'Repo desk',
      slug: 'repo-desk',
      workspaceBinding: 'repository',
      tabs: [{ id: 'main', label: 'Main', component: 'repo-desk-main' }],
    }),
  );
}

function harness(
  options: {
    previewOn?: boolean;
    canSeePlugin?: (pluginId: string) => boolean;
  } = {},
) {
  const home = makeTempDir('station-layout-apps-');
  installEnterprise(home);
  installCodingLayout(home);
  const catalog = new DistributionProfileService(home, undefined, undefined);
  let preview = options.previewOn ?? true;
  let nextId = 0;
  const app = createPersonalLayoutRoutes(
    ownedLayoutStore(new FileStorageAdapter(home)),
    {
      resolvePrincipal: () => humanPrincipal('test', 'alice', 'Alice'),
      listAgents: async () => [],
      newId: () => `board-${++nextId}`,
      paneAppsEnabled: () => preview,
      resolvePluginLayout: (plugin, layoutSlug) => {
        const item = catalog
          .listLayouts()
          .find(
            (candidate) =>
              candidate.source === 'plugin' &&
              candidate.plugin === plugin &&
              (layoutSlug === undefined || candidate.slug === layoutSlug),
          );
        return item ? catalog.resolveForApply(item.id) : undefined;
      },
      ...(options.canSeePlugin
        ? {
            canSeePlugin: (_c: unknown, id: string) =>
              options.canSeePlugin!(id),
          }
        : {}),
    },
  );
  const add = (body: Record<string, unknown> = { plugin: ENTERPRISE }) =>
    app.request('/layouts/from-plugin-layout', {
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
    add,
    list,
    setPreview: (on: boolean) => {
      preview = on;
    },
  };
}

describe('POST /layouts/from-plugin-layout', () => {
  test('adds Enterprise as a Board with its four real tabs and its agent', async () => {
    const { add, list, app } = harness();
    const response = await add();
    expect(response.status).toBe(201);
    const created = ((await response.json()) as { data: LayoutConfig }).data;
    expect(created).toMatchObject({
      slug: 'enterprise',
      name: 'Enterprise',
      config: { plugin: ENTERPRISE, pluginLayout: 'enterprise' },
    });
    expect(created.subject).toBeUndefined();
    const tabs = created.config.tabs as { label: string; component: string }[];
    expect(tabs.map((tab) => tab.label)).toEqual([
      'Dashboard',
      'Calendar',
      'CRM',
      'Notes',
    ]);
    expect(tabs.map((tab) => tab.component)).toEqual([
      'enterprise-portfolio',
      'enterprise-calendar',
      'enterprise-crm',
      'enterprise-notes',
    ]);
    expect(await list()).toEqual([
      expect.objectContaining({
        slug: 'enterprise',
        name: 'Enterprise',
        plugin: ENTERPRISE,
      }),
    ]);
    expect((await app.request('/layouts/enterprise')).status).toBe(200);
  });

  test('adding the same layout twice answers the Board it already made, even renamed', async () => {
    const { add, list, app } = harness();
    expect((await add()).status).toBe(201);
    await app.request('/layouts/enterprise', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Accounts' }),
    });
    const again = await add({ plugin: ENTERPRISE, layoutSlug: 'enterprise' });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { data: LayoutConfig }).data).toMatchObject(
      { slug: 'enterprise', name: 'Accounts' },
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
    const { add, app } = harness();
    await app.request('/layouts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'enterprise', name: 'My own' }),
    });
    const response = await add();
    expect(response.status).toBe(201);
    expect(((await response.json()) as { data: LayoutConfig }).data.slug).toBe(
      'enterprise-2',
    );
  });

  test('refuses a layout that works on a project’s files', async () => {
    const { add, list } = harness();
    const response = await add({ plugin: 'repo-desk' });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      success: false,
      code: 'layout_needs_project',
    });
    expect(await list()).toEqual([]);
  });

  test('a plugin the caller cannot see answers like one that is not installed', async () => {
    const hidden = harness({ canSeePlugin: () => false });
    const hiddenResponse = await hidden.add();
    const missing = harness();
    const missingResponse = await missing.add({ plugin: 'not-installed' });
    expect(hiddenResponse.status).toBe(404);
    expect(missingResponse.status).toBe(404);
    expect(await hiddenResponse.json()).toEqual(await missingResponse.json());
    expect(await hidden.list()).toEqual([]);
  });

  test('an unknown layout of an installed plugin is not found', async () => {
    const { add } = harness();
    expect(
      (await add({ plugin: ENTERPRISE, layoutSlug: 'other' })).status,
    ).toBe(404);
  });

  test('refuses with the typed preview answer while Plugin apps is off, and writes nothing', async () => {
    const { add, list, setPreview } = harness({ previewOn: false });
    const response = await add();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: 'feature_preview_disabled',
      previewId: 'pane-apps',
    });
    expect(await list()).toEqual([]);
    setPreview(true);
    expect((await add()).status).toBe(201);
  });

  test('refuses a body with fields it does not take', async () => {
    const { add } = harness();
    expect((await add({ plugin: ENTERPRISE, slug: 'mine' })).status).toBe(
      400,
    );
  });
});
