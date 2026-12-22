import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { createFeaturePreviewRoutes } from '../../../routes/system/feature-previews.js';
import {
  FeaturePreviewRegistry,
  featurePreviewStatePath,
} from '../../../services/feature-previews/feature-preview-registry.js';
import { liftStationDefaultToolsChoice } from '../../../services/feature-previews/retired-preview-choices.js';
import {
  engineSessionTmpDir,
  installSessionTmpDirPolicy,
} from '../../../services/infra/session-tmpdir.js';
import type { ChatHostImagesSetting } from '../../../services/orchestration/chat-host-images-setting.js';
import { StationRuntime } from '../station-runtime.js';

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
          birthFingerprint: () => 'station-runtime-feature-preview-test',
        }),
    };
  },
);

const directories: string[] = [];
const makeTempDir = trackTempDirs();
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

function runtimeFor(registry: FeaturePreviewRegistry) {
  const runtime = Object.create(StationRuntime.prototype) as any;
  runtime.featurePreviews = registry;
  runtime.logger = logger;
  runtime.bindFleetConsumerProbesPreview();
  return runtime;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Fleet consumer probes toggle the actual runtime consuming path', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'station-runtime-previews-'));
  directories.push(directory);
  const registry = new FeaturePreviewRegistry(directory, logger);
  const runtime = runtimeFor(registry);

  expect(registry.list()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'fleet-consumer-probes', enabled: false }),
      expect.objectContaining({ id: 'task-review', enabled: false }),
      expect.objectContaining({ id: 'task-collaboration', enabled: false }),
    ]),
  );
  expect(runtime.fleetProbes()).toBeUndefined();
  await registry.setEnabled('fleet-consumer-probes', true);

  // This invokes StationRuntime.fleetProbes itself: the observed service is
  // the production object passed to FleetCandidateService, not fixture data.
  expect(runtime.fleetProbes()).toBeDefined();

  // Rebuild the runtime-owned registry from the same Station home, mirroring
  // the part of a server restart that owns preview state and consumption.
  const restartedRuntime = runtimeFor(
    new FeaturePreviewRegistry(directory, logger),
  );
  expect(restartedRuntime.fleetProbes()).toBeDefined();
});

/**
 * Chat images from the host graduated while it was on by default. These run
 * the runtime's own composition and startup migration over a real registry
 * and a real app config store in one Station home; the "older Station" is the
 * preview's former binding saving the operator's choice through the registry.
 */
describe('Chat images from the host after graduation', () => {
  const OLD_BINDING = {
    id: 'chat-host-images',
    label: 'Chat images from the host',
    defaultEnabled: true,
    description: 'The binding a Station before the graduation offered.',
  };

  afterEach(() => {
    // The composition installs the process-wide engine-start policy.
    installSessionTmpDirPolicy(() => false)();
  });

  /** One start of the upgraded Station over `home`. */
  async function upgradedStart(home: string) {
    const registry = new FeaturePreviewRegistry(home, logger);
    const configLoader = new ConfigLoader({ projectHomeDir: home });
    const runtime = runtimeFor(registry);
    runtime.configLoader = configLoader;
    runtime.composeChatHostImagesSetting();
    const setting = runtime.chatHostImages as ChatHostImagesSetting;
    const catalogEntry = async () => {
      const response = await createFeaturePreviewRoutes(
        registry,
        logger,
      ).request('/');
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as {
        data: {
          id: string;
          enabled: boolean;
          graduated?: boolean;
          transitional?: boolean;
        }[];
      };
      return data.filter((entry) => entry.id === 'chat-host-images');
    };
    return { registry, configLoader, setting, catalogEntry };
  }

  async function olderStationSaved(home: string, enabled: boolean) {
    const older = new FeaturePreviewRegistry(home, logger);
    older.bind(OLD_BINDING);
    await older.setEnabled('chat-host-images', enabled);
  }

  test('a saved off choice stays off after upgrade, is written to Settings once, and survives restarts', async () => {
    const home = makeTempDir('station-host-images-off-');
    await olderStationSaved(home, false);
    const first = await upgradedStart(home);
    // Before the migration has run, the saved choice already decides.
    expect(first.setting.enabled()).toBe(false);
    expect(engineSessionTmpDir('thread-opted-out')).toBeUndefined();

    expect(await first.setting.migrateSavedPreviewChoice()).toBe(
      'migrated-off',
    );
    expect((await first.configLoader.loadAppConfig()).chatHostImages).toBe(
      false,
    );
    // The saved entry is retired once the setting holds it.
    expect(first.registry.savedChoice('chat-host-images')).toBeUndefined();
    expect(first.setting.enabled()).toBe(false);
    expect(engineSessionTmpDir('thread-opted-out')).toBeUndefined();
    expect(await first.catalogEntry()).toEqual([
      expect.objectContaining({ enabled: false, graduated: true }),
    ]);

    const restarted = await upgradedStart(home);
    expect(await restarted.setting.migrateSavedPreviewChoice()).toBe(
      'nothing-to-migrate',
    );
    expect(restarted.setting.enabled()).toBe(false);

    // Restore Station defaults clears the key: the default, not the old choice.
    // (Settings sends `null` for each key it clears.)
    await restarted.configLoader.updateAppConfig({
      chatHostImages: null,
    } as unknown as Partial<AppConfig>);
    expect(
      Object.hasOwn(
        await restarted.configLoader.loadStoredAppConfig(),
        'chatHostImages',
      ),
    ).toBe(false);
    expect(restarted.setting.enabled()).toBe(true);
    const afterReset = await upgradedStart(home);
    await afterReset.setting.migrateSavedPreviewChoice();
    expect(afterReset.setting.enabled()).toBe(true);
  });

  test('no saved choice means on, and nothing is written', async () => {
    const home = makeTempDir('station-host-images-none-');
    const start = await upgradedStart(home);
    expect(start.setting.enabled()).toBe(true);
    expect(await start.setting.migrateSavedPreviewChoice()).toBe(
      'nothing-to-migrate',
    );
    expect(existsSync(join(home, 'config', 'app.json'))).toBe(false);
    expect(start.setting.enabled()).toBe(true);
    expect(await start.catalogEntry()).toEqual([
      expect.objectContaining({ enabled: true, graduated: true }),
    ]);
  });

  test('a saved on choice stays on and its entry is retired without a write', async () => {
    const home = makeTempDir('station-host-images-on-');
    await olderStationSaved(home, true);
    const start = await upgradedStart(home);
    expect(await start.setting.migrateSavedPreviewChoice()).toBe(
      'saved-on-removed',
    );
    expect(start.registry.savedChoice('chat-host-images')).toBeUndefined();
    expect(existsSync(join(home, 'config', 'app.json'))).toBe(false);
    expect(start.setting.enabled()).toBe(true);
  });

  test('an operator choice already in Settings is never replaced by the saved preview choice', async () => {
    const home = makeTempDir('station-host-images-set-');
    await olderStationSaved(home, false);
    const start = await upgradedStart(home);
    await start.configLoader.updateAppConfig({ chatHostImages: true });
    expect(await start.setting.migrateSavedPreviewChoice()).toBe('already-set');
    expect(start.setting.enabled()).toBe(true);
    expect(start.registry.savedChoice('chat-host-images')).toBeUndefined();
  });

  test('unreadable saved choices select off and write nothing until they can be read', async () => {
    const home = makeTempDir('station-host-images-broken-');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(featurePreviewStatePath(home), '{broken');
    const start = await upgradedStart(home);
    expect(start.setting.enabled()).toBe(false);
    expect(await start.setting.migrateSavedPreviewChoice()).toBe(
      'saved-choice-unreadable',
    );
    expect(existsSync(join(home, 'config', 'app.json'))).toBe(false);
    // The catalog route reports the unreadable store; the entry reads off.
    expect(
      start.registry
        .graduated()
        .filter((entry) => entry.id === 'chat-host-images'),
    ).toEqual([
      expect.objectContaining({ id: 'chat-host-images', enabled: false }),
    ]);
  });

  test('the graduated entry follows the setting and cannot be toggled as a preview', async () => {
    const home = makeTempDir('station-host-images-catalog-');
    const start = await upgradedStart(home);
    const entries = await start.catalogEntry();
    expect(entries).toEqual([
      expect.objectContaining({ enabled: true, graduated: true }),
    ]);
    // The SDK drops transitional entries; this one must reach older clients.
    expect(entries[0].transitional).toBeUndefined();
    await start.configLoader.updateAppConfig({ chatHostImages: false });
    expect(await start.catalogEntry()).toEqual([
      expect.objectContaining({ enabled: false, graduated: true }),
    ]);
    const toggled = await createFeaturePreviewRoutes(
      start.registry,
      logger,
    ).request('/chat-host-images', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(toggled.status).toBe(404);
    expect(start.setting.enabled()).toBe(false);
    expect(() => start.registry.bind(OLD_BINDING)).toThrow(
      /both offered and graduated/,
    );
  });
});

/**
 * Station tools in chats became the default-off `stationDefaultTools`
 * setting. These run the runtime's own composition and the startup lift over
 * a real registry and app config store in one Station home.
 */
describe('Station tools in chats after it became a setting', () => {
  async function start(home: string) {
    const registry = new FeaturePreviewRegistry(home, logger);
    const configLoader = new ConfigLoader({ projectHomeDir: home });
    const runtime = runtimeFor(registry);
    runtime.configLoader = configLoader;
    runtime.composeStationDefaultToolsSetting();
    await liftStationDefaultToolsChoice(home, configLoader);
    const enabled = runtime.stationDefaultToolsEnabled as () => boolean;
    const catalogEntry = async () => {
      const response = await createFeaturePreviewRoutes(
        registry,
        logger,
      ).request('/');
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as {
        data: { id: string; enabled: boolean; graduated?: boolean }[];
      };
      return data.filter((entry) => entry.id === 'station-default-tools');
    };
    return { registry, configLoader, enabled, catalogEntry };
  }

  test('a new home starts with it off and lists it for Settings as graduated', async () => {
    const home = makeTempDir('station-default-tools-new-');
    const first = await start(home);
    expect(first.enabled()).toBe(false);
    expect(await first.catalogEntry()).toEqual([
      expect.objectContaining({ enabled: false, graduated: true }),
    ]);
    expect(
      (await first.configLoader.loadAppConfig()).stationDefaultTools,
    ).toBeUndefined();
  });

  test('a saved on preview choice turns the setting on, and turning it off stops new chats from getting the tools', async () => {
    const home = makeTempDir('station-default-tools-saved-');
    const older = new FeaturePreviewRegistry(home, logger);
    older.bind({
      id: 'station-default-tools',
      label: 'Station tools in chats',
      description: 'The binding a Station before the retirement offered.',
    });
    await older.setEnabled('station-default-tools', true);
    const upgraded = await start(home);
    expect(upgraded.enabled()).toBe(true);
    expect(
      (await upgraded.configLoader.loadAppConfig()).stationDefaultTools,
    ).toBe(true);
    expect(await upgraded.catalogEntry()).toEqual([
      expect.objectContaining({ enabled: true, graduated: true }),
    ]);
    await upgraded.configLoader.updateAppConfig({ stationDefaultTools: false });
    // Read at each start: the next chat gets none, with no restart.
    expect(upgraded.enabled()).toBe(false);
    expect(await upgraded.catalogEntry()).toEqual([
      expect.objectContaining({ enabled: false }),
    ]);
    // The old switch is gone: a preview write is refused, nothing changes.
    const toggled = await createFeaturePreviewRoutes(
      upgraded.registry,
      logger,
    ).request('/station-default-tools', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(toggled.status).toBe(404);
    expect(upgraded.enabled()).toBe(false);
    // A later start does not lift the old choice again.
    const restarted = await start(home);
    expect(restarted.enabled()).toBe(false);
  });

  test('a saved off preview choice leaves it off', async () => {
    const home = makeTempDir('station-default-tools-off-');
    const older = new FeaturePreviewRegistry(home, logger);
    older.bind({
      id: 'station-default-tools',
      label: 'Station tools in chats',
      description: 'The binding a Station before the retirement offered.',
    });
    await older.setEnabled('station-default-tools', false);
    expect((await start(home)).enabled()).toBe(false);
  });
});
