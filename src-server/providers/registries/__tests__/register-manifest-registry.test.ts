import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { readRegistryPluginAvailability } from '../../../services/plugins/plugin-install-transaction.js';
import { JsonManifestRegistryProvider } from '../json-manifest-registry.js';
import { registerManifestRegistryProvider } from '../register-manifest-registry.js';
import {
  clearAll,
  getAgentRegistryProvider,
  getIntegrationRegistryProvider,
  getPluginRegistryProviders,
} from '../registry.js';
import { RegistrySourceManager } from '../registry-source-manager.js';

const temporary = trackTempDirs();
describe('registerManifestRegistryProvider', () => {
  test('the shipped catalogs can be browsed offline and disabled independently across restarts', async () => {
    const home = temporary('catalog-');
    const provider = new JsonManifestRegistryProvider(
      join(process.cwd(), 'examples/registry/default.json'),
      home,
      undefined,
      undefined,
      { bundled: true },
    );
    registerManifestRegistryProvider(provider);
    const manager = new RegistrySourceManager(home);
    const source = manager
      .list()
      .find((row) => row.displayName === 'Kontour AI');
    expect(source).toMatchObject({
      kind: 'plugins',
      origin: 'configured',
      enabled: true,
    });
    const items = await manager.catalog('plugins');
    expect(items.map((item) => item.catalog?.itemId)).toEqual(
      expect.arrayContaining([
        'minimal-layout',
        'meeting-notes',
        'drops',
        'project-board',
      ]),
    );
    expect(
      items.find((item) => item.catalog?.itemId === 'meeting-notes')?.source,
    ).toBe(
      'https://github.com/kontourai/station-plugins.git#meeting-notes-v1.2.0',
    );
    expect(items.find((item) => item.catalog?.itemId === 'drops')?.source).toBe(
      'https://github.com/kontourai/drops.git#v0.2.0',
    );
    expect(
      items.find((item) => item.catalog?.itemId === 'project-board'),
    ).toMatchObject({
      source:
        'https://github.com/kontourai/station-plugins.git#project-board-v1.0.0',
      installed: false,
      showcase: {
        steps: expect.arrayContaining([
          expect.objectContaining({ title: 'Find a blocker' }),
        ]),
      },
    });
    expect(
      items.find((item) => item.catalog?.itemId === 'ci-guardian'),
    ).toMatchObject({
      source:
        'https://github.com/kontourai/station-plugins.git#ci-guardian-v1.2.0',
      installed: false,
      showcase: {
        steps: expect.arrayContaining([
          expect.objectContaining({ title: 'See what broke' }),
        ]),
      },
    });
    manager.setEnabled(source!.id, false);
    const reopened = new RegistrySourceManager(home);
    const ids = (await reopened.catalog('plugins')).map(
      (item) => item.catalog?.itemId,
    );
    expect(ids).toContain('minimal-layout');
    expect(ids).not.toContain('meeting-notes');
    expect(ids).not.toContain('drops');
    expect(ids).not.toContain('project-board');
    expect(ids).not.toContain('ci-guardian');
    expect(ids).not.toContain('product-workshop');
    expect(ids).not.toContain('knowledge-library');
    expect(ids).not.toContain('matt-pocock-engineering');
    reopened.setEnabled(source!.id, true);
    expect(
      (await reopened.catalog('plugins')).map((item) => item.catalog?.itemId),
    ).toContain('meeting-notes');
  });
  test('a third-party catalog can illustrate a workflow without supplying install authority', async () => {
    const home = temporary('showcase-');
    const path = join(home, 'manifest.json');
    const { showcase } = JSON.parse(
      readFileSync('examples/registry/kontour.json', 'utf8'),
    ).plugins[0];
    const source = 'https://example.org/report.git#v1';
    const invalid = [
      { cover: 'https://example.org/pixel' },
      { cover: Buffer.from('<svg/>').toString('base64') },
      { cover: 'a'.repeat(65540) },
      { steps: [] },
      { setup: 'a'.repeat(241) },
    ];
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: 'report',
            source,
            showcase: {
              ...showcase,
              setup: 'Connect your calendar.',
              permissions: ['plugin.server'],
            },
          },
          ...invalid.map((fields, index) => ({
            id: 'other-' + index,
            source,
            showcase: { ...showcase, ...fields },
          })),
        ],
      }),
    );
    registerManifestRegistryProvider(
      new JsonManifestRegistryProvider(path, home),
    );
    const results = await new RegistrySourceManager(home).catalog('plugins');
    expect(results).toHaveLength(1 + invalid.length);
    expect(results[0]).toMatchObject({
      source,
      installed: false,
      showcase: { setup: 'Connect your calendar.' },
    });
    expect(results[0]?.app).toBeUndefined();
    expect(results[0]?.showcase).not.toHaveProperty('permissions');
    for (const item of results.slice(1)) expect(item.showcase).toBeUndefined();
    const persisted = JSON.parse(
      readFileSync(join(home, 'config/registry-sources.json'), 'utf8'),
    );
    const first = persisted.snapshots[results[0]!.catalog!.sourceId].data[0];
    expect(first.showcase.setup).toBe('Connect your calendar.');
  });

  test('operator configuration wins even when it points to the starter path', () => {
    const provider = new JsonManifestRegistryProvider(
      join(process.cwd(), 'examples/registry/default.json'),
      temporary('custom-catalog-'),
    );
    registerManifestRegistryProvider(provider);
    expect(getPluginRegistryProviders()).toHaveLength(1);
    expect(getPluginRegistryProviders()[0]?.source).toBe('Configured registry');
  });
  afterEach(() => clearAll());

  test.each([
    ['bundled', 'Bundled examples'],
    ['configured', 'Configured registry'],
  ] as const)(
    'exposes a %s manifest through every registry surface with the truthful plugin source',
    async (origin, source) => {
      const provider = new JsonManifestRegistryProvider(
        join(process.cwd(), 'examples', 'registry', 'manifest.json'),
        process.cwd(),
        undefined,
        undefined,
        { bundled: origin === 'bundled' },
      );

      registerManifestRegistryProvider(provider);

      // The agent surface gets the manifest's AGENT view, not the provider:
      // the bundled catalog declares no agent kind, so browsing Agents is
      // honestly empty rather than a list of layout plugins (#1536 D2).
      expect(getAgentRegistryProvider()).not.toBe(provider);
      expect(await getAgentRegistryProvider().listAvailable()).toEqual([]);
      expect(await getAgentRegistryProvider().listInstalled()).toEqual([]);
      expect(
        await getIntegrationRegistryProvider().listAvailable(),
      ).not.toBeNull();
      expect(getPluginRegistryProviders()).toEqual([
        expect.objectContaining({ provider, source }),
      ]);

      await expect(
        readRegistryPluginAvailability(process.cwd()),
      ).resolves.toContainEqual(
        expect.objectContaining({ id: 'minimal-layout', source }),
      );
    },
  );
});
