import { mkdtempSync, rmSync } from 'node:fs';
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
  test('admits desktop browsing only while the live setting is on, and refuses it unset or unreadable', async () => {
    const registry = registryWithConsumer();
    let setting: boolean | undefined | Error;
    const app = createFeaturePreviewRoutes(registry, logger, {
      desktopNearbyDiscovery: async () => {
        if (setting instanceof Error) throw setting;
        return setting === true;
      },
    });
    const admission = () => app.request('/desktop-nearby/admission');
    const refused = {
      success: false,
      code: 'desktop_nearby_off',
      error:
        'Turn on Desktop nearby discovery in Settings → Host options on this Station.',
    };
    // Default off: a new install never admits browsing.
    const unset = await admission();
    expect(unset.status).toBe(404);
    expect(await unset.json()).toEqual(refused);
    setting = true;
    const enabled = await admission();
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({
      success: true,
      data: { enabled: true },
    });
    setting = false;
    expect((await admission()).status).toBe(404);
    setting = new Error('unreadable app.json');
    expect((await admission()).status).toBe(404);
    // A composition that reads no setting refuses too.
    expect(
      (
        await createFeaturePreviewRoutes(registry, logger).request(
          '/desktop-nearby/admission',
        )
      ).status,
    ).toBe(404);
    // The retired preview is no longer a switch.
    await expect(registry.setEnabled('desktop-nearby', true)).rejects.toThrow(
      'is not currently offered',
    );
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

  test('older clients can find the budget editor and private memory only on hosts that offer them', async () => {
    const registry = registryWithConsumer();
    const app = createFeaturePreviewRoutes(registry, logger, {
      hostSettings: true,
    });
    type CatalogResponse = {
      data: {
        id: string;
        enabled: boolean;
        graduated?: boolean;
        transitional?: boolean;
      }[];
    };
    const personal = await app.request('/');
    expect(personal.status).toBe(200);
    const catalog = (await personal.json()) as CatalogResponse;
    const budget = catalog.data.find(
      (entry) => entry.id === 'workload-budget-settings',
    );
    expect(budget).toMatchObject({ enabled: true, graduated: true });
    expect(budget?.transitional).not.toBe(true);
    expect(
      catalog.data.find((entry) => entry.id === 'private-memory'),
    ).toMatchObject({ enabled: true, graduated: true });
    const hosted = createFeaturePreviewRoutes(registry, logger);
    const hostedResponse = await hosted.request('/');
    // An error body would also lack the entry, so prove this is a real catalog.
    expect(hostedResponse.status).toBe(200);
    const hostedCatalog = (await hostedResponse.json()) as CatalogResponse;
    expect(Array.isArray(hostedCatalog.data)).toBe(true);
    expect(hostedCatalog.data.length).toBeGreaterThan(0);
    expect(hostedCatalog.data).not.toContainEqual(
      expect.objectContaining({ id: 'workload-budget-settings' }),
    );
    expect(hostedCatalog.data).not.toContainEqual(
      expect.objectContaining({ id: 'private-memory' }),
    );
    const toggled = await app.request('/workload-budget-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggled.status).toBe(404);
  });

  test('a graduated entry kept for older clients reads its setting on every answer and is not a switch', async () => {
    const registry = registryWithConsumer();
    let setting = false;
    registry.keepGraduated({
      id: 'chat-host-images',
      label: 'Chat images from the host',
      description: 'Now a Station setting.',
      enabled: () => setting,
    });
    const app = createFeaturePreviewRoutes(registry, logger);
    const entry = async () => {
      const response = await app.request('/');
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as {
        data: { id: string; enabled: boolean; transitional?: boolean }[];
      };
      return data.filter((preview) => preview.id === 'chat-host-images');
    };
    expect(await entry()).toEqual([
      {
        id: 'chat-host-images',
        label: 'Chat images from the host',
        description: 'Now a Station setting.',
        enabled: false,
        graduated: true,
      },
    ]);
    setting = true;
    expect(await entry()).toEqual([
      expect.objectContaining({ enabled: true, graduated: true }),
    ]);
    const toggled = await app.request('/chat-host-images', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggled.status).toBe(404);
    expect(await toggled.json()).toMatchObject({ persisted: false });
    expect(await entry()).toEqual([expect.objectContaining({ enabled: true })]);
  });

  test('older clients find the coordinator notes on only where Station keeps them', async () => {
    const registry = registryWithConsumer();
    type CatalogResponse = {
      data: { id: string; enabled: boolean; graduated?: boolean }[];
    };
    const read = async (app: ReturnType<typeof createFeaturePreviewRoutes>) => {
      const response = await app.request('/');
      // An error body would also lack the entry, so prove this is a catalog.
      expect(response.status).toBe(200);
      const catalog = (await response.json()) as CatalogResponse;
      expect(catalog.data.length).toBeGreaterThan(0);
      return catalog.data.filter((entry) => entry.id === 'coordinator-picture');
    };
    const personal = createFeaturePreviewRoutes(registry, logger, {
      coordinatorNotes: true,
    });
    expect(await read(personal)).toEqual([
      expect.objectContaining({ enabled: true, graduated: true }),
    ]);
    expect(await read(createFeaturePreviewRoutes(registry, logger))).toEqual(
      [],
    );
    const toggled = await personal.request('/coordinator-picture', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggled.status).toBe(404);
    expect(await read(personal)).toEqual([
      expect.objectContaining({ enabled: true }),
    ]);
  });

  test('previews retired on 2026-12-21 read as on for older clients, cannot be changed, and Browser and Device entries appear only on a personal host', async () => {
    const registry = registryWithConsumer();
    const read = async (personalHost: boolean) =>
      (
        (await (
          await createFeaturePreviewRoutes(registry, logger, {
            personalHost,
          }).request('/')
        ).json()) as {
          data: { id: string; enabled: boolean; graduated?: boolean }[];
        }
      ).data;
    const everywhere = [
      'draft-references',
      'adaptive-skill-questions',
      'global-find',
      'conversation-mcp',
      'apps-library',
      'hidden-warnings',
      'attention-snooze',
      'conversation-resolution',
      'appearance-studio',
    ];
    const personal = [
      'browser-experience',
      'browser-artifacts',
      'device-developer-loop',
      'device-lab',
      'context-cache-inspector',
      'context-compaction',
    ];
    const hosted = await read(false);
    for (const id of everywhere)
      expect(hosted).toContainEqual(
        expect.objectContaining({ id, enabled: true, graduated: true }),
      );
    for (const id of personal)
      expect(hosted.some((entry) => entry.id === id)).toBe(false);
    const own = await read(true);
    for (const id of [...everywhere, ...personal]) {
      expect(own).toContainEqual(
        expect.objectContaining({ id, enabled: true, graduated: true }),
      );
      await expect(registry.setEnabled(id, false)).rejects.toThrow(
        'is not currently offered',
      );
    }
    const offered = registry.list().map((preview) => preview.id);
    for (const id of [...everywhere, ...personal])
      expect(offered).not.toContain(id);
  });

  test('older clients still find previews retired on 2026-12-21 on, and cannot change them', async () => {
    const registry = registryWithConsumer();
    const app = createFeaturePreviewRoutes(registry, logger);
    const retired = [
      'navigation-history',
      'send-and-start-another',
      'prompt-links',
      'native-attention-badge',
      'linux-tray-actions',
      'native-project-browser',
      'inline-browser-activity',
      'station-voice',
    ];
    const read = async () => {
      const response = await app.request('/');
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as {
        data: {
          id: string;
          enabled: boolean;
          graduated?: boolean;
          transitional?: boolean;
        }[];
      };
      return data.filter((entry) => retired.includes(entry.id));
    };
    const entries = await read();
    expect(entries.map((entry) => entry.id).sort()).toEqual(
      [...retired].sort(),
    );
    for (const entry of entries) {
      // `transitional` entries are dropped by clients from before these
      // previews retired, so these must read as graduated instead.
      expect(entry).toMatchObject({ enabled: true, graduated: true });
      expect(entry.transitional).toBeUndefined();
    }
    for (const id of retired) {
      const toggled = await app.request(`/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      expect(toggled.status).toBe(404);
      expect(await toggled.json()).toMatchObject({ persisted: false });
    }
    expect((await read()).every((entry) => entry.enabled)).toBe(true);
  });

  test('chat previews retired on 2026-12-21 read as on for older clients and cannot be changed', async () => {
    const registry = registryWithConsumer();
    const app = createFeaturePreviewRoutes(registry, logger);
    const catalog = (
      (await (await app.request('/')).json()) as {
        data: { id: string; enabled: boolean; graduated?: boolean }[];
      }
    ).data;
    const retired = ['settings-overview', 'notification-inbox', 'side-chats'];
    for (const id of retired) {
      expect(catalog).toContainEqual(
        expect.objectContaining({ id, enabled: true, graduated: true }),
      );
      const toggled = await app.request(`/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      expect(toggled.status).toBe(404);
    }
    const offered = registry.list().map((preview) => preview.id);
    for (const id of retired) expect(offered).not.toContain(id);
  });

  test('Paired Station chats reads as on, and cannot be changed, only where its routes are served', async () => {
    const registry = registryWithConsumer();
    const read = async (pairedStationChats: boolean) => {
      const app = createFeaturePreviewRoutes(registry, logger, {
        pairedStationChats,
      });
      const catalog = (
        (await (await app.request('/')).json()) as {
          data: { id: string; enabled: boolean; graduated?: boolean }[];
        }
      ).data;
      const toggled = await app.request('/paired-station-chats', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      expect(toggled.status).toBe(404);
      return catalog.filter((entry) => entry.id === 'paired-station-chats');
    };
    expect(await read(true)).toEqual([
      expect.objectContaining({ enabled: true, graduated: true }),
    ]);
    // A hosted Station serves no paired chats, so older clients keep hiding them.
    expect(await read(false)).toEqual([]);
  });

  test('serializes the bound catalog and persists a server-side toggle', async () => {
    const registry = registryWithConsumer();
    const app = createFeaturePreviewRoutes(registry, logger);
    // Registry tests own membership; this boundary must serialize it intact.
    const expectedCatalog = registry.list();

    const before = await app.request('/');
    const catalog = (await before.json()) as {
      data: {
        transitional?: boolean;
        graduated?: boolean;
        enabled: boolean;
        id: string;
      }[];
    };
    expect(catalog.data).toContainEqual({
      id: 'chat-workspace',
      label: 'Chat workspace',
      description:
        'Use four-corner chat rows and customize Row details. In wide docks, open Chats beside the conversation. Inline Inbox approvals also work with this preview off.',
      enabled: false,
    });
    // Everything the registry lists, then only the graduated previews kept
    // for clients from before they did.
    expect(catalog.data.filter((p) => !p.transitional && !p.graduated)).toEqual(
      expectedCatalog,
    );
    // Previews retired on 2026-12-21 that clients from December still gate
    // on; current clients keep graduated entries but offer no switch.
    expect(
      catalog.data
        .filter((p) => p.graduated)
        .map(({ id, enabled }) => [id, enabled]),
    ).toEqual(
      [
        'continue-in-project',
        'kept-worktree-sizes',
        'parallel-worktree',
        'project-pause-archive',
        'project-sharing-setting',
        'project-coordination',
        'ops-cockpit',
        'draft-references',
        'adaptive-skill-questions',
        'global-find',
        'conversation-mcp',
        'apps-library',
        'hidden-warnings',
        'attention-snooze',
        'conversation-resolution',
        'appearance-studio',
        'permissions-preview',
        'usage-views',
        'usage-by-agent',
        'usage-status-capsule',
        'session-goals',
        'scoped-recall',
        'station-fleet-dashboard',
        'pull-request-workspace',
        'repository-auth-details',
        'stale-project-checkout',
        'several-model-start',
        'start-workspace-choice',
        'staged-agent-changes',
        'task-capabilities',
        'task-collaboration',
        'task-inbox-actions',
        'citations',
        'integration-content-trust',
        'pull-request-references',
        'navigation-history',
        'send-and-start-another',
        'prompt-links',
        'native-attention-badge',
        'linux-tray-actions',
        'native-project-browser',
        'inline-browser-activity',
        'station-voice',
        'settings-overview',
        'notification-inbox',
        'side-chats',
      ].map((id) => [id, true]),
    );
    expect(
      catalog.data
        .filter((p: { transitional?: boolean }) => p.transitional)
        .map((p: { id: string }) => p.id),
    ).toEqual([
      'guided-engine-setup',
      'continue-interrupted-turn',
      'visual-skills',
      'inbox-task-questions',
      'project-library',
    ]);
    expect(catalog).toMatchObject({
      success: true,
      data: expect.arrayContaining([
        expect.objectContaining({ id: 'real-consumer', enabled: false }),
        expect.objectContaining({
          id: 'hidden-warnings',
          enabled: true,
          graduated: true,
        }),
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
