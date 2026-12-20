/**
 * #5463 — `POST /api/me/layouts/reorder`: Move up / Move down on an Apps row
 * stores the person's order, and the list answers in it.
 *
 * Drives the real Hono handlers over a real `FileStorageAdapter` in a
 * temporary Station home, so the order is read back from what was written.
 */
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ownedLayoutStore } from '../../../services/layouts/personal-layout-service.js';
import { createPersonalLayoutRoutes } from '../personal-layouts.js';

const makeTempDir = trackTempDirs();

function harness(options: { previewOn?: boolean; home?: string } = {}) {
  const home = options.home ?? makeTempDir('station-app-order-');
  let preview = options.previewOn ?? true;
  let nextId = 0;
  const routes = (who: string) =>
    createPersonalLayoutRoutes(ownedLayoutStore(new FileStorageAdapter(home)), {
      resolvePrincipal: () => humanPrincipal('test', who, who),
      listAgents: async () => [],
      newId: () => `board-${who}-${++nextId}`,
      paneAppsEnabled: () => preview,
    });
  const app = routes('alice');
  const json = (body: unknown) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return {
    home,
    app,
    routes,
    setPreview: (on: boolean) => {
      preview = on;
    },
    create: async (slug: string, target = app) =>
      (await target.request('/layouts', json({ slug, name: slug }))).status,
    reorder: (slugs: unknown, target = app) =>
      target.request('/layouts/reorder', json({ slugs })),
    list: async (target = app) =>
      (
        (await (await target.request('/layouts')).json()) as {
          data: Array<{ slug: string }>;
        }
      ).data.map((item) => item.slug),
  };
}

describe('POST /layouts/reorder', () => {
  test('stores the order, and a fresh read lists the apps in it', async () => {
    const { create, reorder, list, home } = harness();
    for (const slug of ['alpha', 'bravo', 'charlie'])
      expect(await create(slug)).toBe(201);
    expect(await list()).toEqual(['alpha', 'bravo', 'charlie']);

    const response = await reorder(['charlie', 'alpha', 'bravo']);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: ['charlie', 'alpha', 'bravo'],
    });
    // A new adapter over the same home: the order was stored, not cached.
    expect(await harness({ home }).list()).toEqual([
      'charlie',
      'alpha',
      'bravo',
    ]);
  });

  test('an app added after the order was stored comes after the ordered ones', async () => {
    const { create, reorder, list } = harness();
    await create('alpha');
    await create('bravo');
    await reorder(['bravo', 'alpha']);
    await create('aardvark');
    expect(await list()).toEqual(['bravo', 'alpha', 'aardvark']);
  });

  test('a deleted app drops out of the order', async () => {
    const { app, create, reorder, list } = harness();
    await create('alpha');
    await create('bravo');
    await reorder(['bravo', 'alpha']);
    expect(
      (await app.request('/layouts/bravo', { method: 'DELETE' })).status,
    ).toBe(200);
    expect(await list()).toEqual(['alpha']);
  });

  test('refuses an app named twice or one the person does not hold, and keeps the stored order', async () => {
    const { create, reorder, list } = harness();
    await create('alpha');
    await create('bravo');
    await reorder(['bravo', 'alpha']);
    for (const slugs of [
      ['alpha', 'alpha'],
      ['alpha', 'zulu'],
    ]) {
      const response = await reorder(slugs);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'invalid_order' });
    }
    expect(await list()).toEqual(['bravo', 'alpha']);
  });

  test('one person’s order does not reach another’s list', async () => {
    const { routes, create, reorder, list } = harness();
    const bob = routes('bob');
    await create('alpha');
    await create('bravo');
    await create('alpha', bob);
    await create('bravo', bob);
    await reorder(['bravo', 'alpha']);
    expect(await list(bob)).toEqual(['alpha', 'bravo']);
    // Bob cannot order Alice's apps into his list either.
    expect((await reorder(['charlie'], bob)).status).toBe(400);
  });

  test('answers the typed preview refusal while Plugin apps is off, and writes nothing', async () => {
    const { create, reorder, list, setPreview } = harness({ previewOn: false });
    await create('alpha');
    await create('bravo');
    const off = await reorder(['bravo', 'alpha']);
    expect(off.status).toBe(404);
    expect(await off.json()).toMatchObject({
      code: 'feature_preview_disabled',
    });
    expect(await list()).toEqual(['alpha', 'bravo']);
    setPreview(true);
    expect((await reorder(['bravo', 'alpha'])).status).toBe(200);
  });

  test('refuses a body with other fields', async () => {
    const { app } = harness();
    const response = await app.request('/layouts/reorder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slugs: [], extra: true }),
    });
    expect(response.status).toBe(400);
  });

  test('a Board named "reorder" is still addressable', async () => {
    const { app, create } = harness();
    expect(await create('reorder')).toBe(201);
    expect((await app.request('/layouts/reorder')).status).toBe(200);
  });
});
