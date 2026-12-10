import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { createFeaturePreviewRoutes } from '../feature-previews.js';

vi.mock(
  '@kontourai/station-shared/lifecycle-events',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/lifecycle-events')
      >();
    return {
      ...actual,
      acquireFileMutationLockAsync: (lock: string) =>
        actual.acquireFileMutationLockAsync(lock, {
          birthFingerprint: () => 'feature-preview-route-test',
        }),
    };
  },
);

const directories: string[] = [];
const logger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn(),
  setLevel: vi.fn(),
  getLevel: vi.fn(() => 'info' as const),
};

function registryWithConsumer() {
  const directory = mkdtempSync(
    join(tmpdir(), 'station-feature-preview-route-'),
  );
  directories.push(directory);
  const registry = new FeaturePreviewRegistry(directory, logger);
  registry.bind({
    id: 'real-consumer',
    label: 'Real consumer',
    description: 'A real branch.',
  });
  return registry;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('feature preview routes', () => {
  test('admits desktop browsing only for the live enabled preview and refuses unreadable state', async () => {
    const registry = registryWithConsumer();
    const app = createFeaturePreviewRoutes(registry, logger);
    const admission = () => app.request('/desktop-nearby/admission');
    const disabled = await admission();
    expect(disabled.status).toBe(404);
    expect(await disabled.json()).toMatchObject({
      code: 'feature_preview_disabled',
      previewId: 'desktop-nearby',
    });
    await registry.setEnabled('desktop-nearby', true);
    const enabled = await admission();
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({
      success: true,
      data: { enabled: true },
    });
    await registry.setEnabled('desktop-nearby', false);
    expect((await admission()).status).toBe(404);
    await registry.setEnabled('desktop-nearby', true);
    writeFileSync(
      join(directories.at(-1)!, 'config', 'feature-previews.json'),
      '{broken',
    );
    expect((await admission()).status).toBe(404);
  });

  test('a client from before Guided engine setup graduated still finds its preview on, and cannot change it', async () => {
    const registry = registryWithConsumer();
    const app = createFeaturePreviewRoutes(registry, logger);
    const { data } = (await (await app.request('/')).json()) as {
      data: {
        id: string;
        enabled: boolean;
        description?: string;
        label?: string;
      }[];
    };
    // The released client's own test for showing the installer and for
    // enabling the Station-tool read.
    const offered = data.some(
      (preview: { id: string; enabled: boolean }) =>
        preview.id === 'guided-engine-setup' && preview.enabled,
    );
    expect(offered).toBe(true);
    // The words an older Settings page shows beside the entry.
    expect(
      data.find((preview) => preview.id === 'guided-engine-setup'),
    ).toMatchObject({
      label: 'Guided engine setup',
      description:
        'Now part of Station, so it stays on. Install, sign in and choose Station tools on each engine’s page.',
    });
    // It has no bind in the registry, so it is not a choice anyone can change.
    const toggled = await app.request('/guided-engine-setup', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggled.status).toBe(404);
    const again = (
      (await (await app.request('/')).json()) as { data: { id: string }[] }
    ).data;
    expect(
      again.find((p: { id: string }) => p.id === 'guided-engine-setup'),
    ).toMatchObject({ enabled: true });
  });

  test('earlier clients can still see that Project Library is on, without a toggle', async () => {
    const registry = registryWithConsumer();
    const app = createFeaturePreviewRoutes(registry, logger);
    const catalog = await app.request('/');
    expect(catalog.status).toBe(200);
    expect(
      ((await catalog.json()) as { data: { id: string }[] }).data.filter(
        (entry: { id: string }) => entry.id === 'project-library',
      ),
    ).toEqual([expect.objectContaining({ enabled: true, transitional: true })]);
    const toggle = await app.request('/project-library', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggle.status).toBe(404);
    expect(await toggle.json()).toMatchObject({ persisted: false });
  });

  test('serializes the bound catalog and persists a server-side toggle', async () => {
    const registry = registryWithConsumer();
    const app = createFeaturePreviewRoutes(registry, logger);
    // Registry tests own membership; this boundary must serialize it intact.
    const expectedCatalog = registry.list();

    const before = await app.request('/');
    const catalog = (await before.json()) as {
      data: { transitional?: boolean; id: string }[];
    };
    // Everything the registry lists, then only the graduated previews kept
    // for clients from before they did.
    expect(
      catalog.data.filter((p: { transitional?: boolean }) => !p.transitional),
    ).toEqual(expectedCatalog);
    expect(
      catalog.data
        .filter((p: { transitional?: boolean }) => p.transitional)
        .map((p: { id: string }) => p.id),
    ).toEqual(['guided-engine-setup', 'project-library']);
    expect(catalog).toMatchObject({
      success: true,
      data: expect.arrayContaining([
        expect.objectContaining({ id: 'real-consumer', enabled: false }),
      ]),
    });
    expect(catalog).not.toMatchObject({
      data: expect.arrayContaining([
        expect.objectContaining({ id: 'invented' }),
      ]),
    });

    const update = await app.request('/real-consumer', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(await update.json()).toMatchObject({
      success: true,
      data: { id: 'real-consumer', enabled: true },
    });

    const missing = await app.request('/invented', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(missing.status).toBe(404);
    // Refused before anything was stored, and says so: a client may show
    // Not saved with Retry only on this marker.
    expect(await missing.json()).toMatchObject({
      success: false,
      persisted: false,
    });
  });
});
