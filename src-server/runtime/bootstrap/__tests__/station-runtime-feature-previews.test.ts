import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { createFeaturePreviewRoutes } from '../../../routes/system/feature-previews.js';
import { pinnedHostListenerFor } from '../../../services/connections/pinned-host-listener.js';
import {
  FeaturePreviewRegistry,
  featurePreviewStatePath,
} from '../../../services/feature-previews/feature-preview-registry.js';
import { liftRetiredPreviewChoices } from '../../../services/feature-previews/retired-preview-choices.js';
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

const makeTempDir = trackTempDirs();
/** The startup lift as the runtime runs it; a failure fails the test. */
const failOnLift = (previewId: string, error: unknown) => {
  throw new Error(`${previewId} was not lifted: ${String(error)}`);
};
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
  return runtime;
}

/**
 * Fleet consumer probes became the default-off `fleetConsumerProbes` setting.
 * These run the runtime's own startup lift and its routing consumer over a
 * real registry and app config store in one Station home; the "older
 * Station" is the preview's former binding saving the operator's choice.
 */
describe('Fleet consumer probes as a setting', () => {
  async function olderStationSaved(home: string, enabled: boolean) {
    const older = new FeaturePreviewRegistry(home, logger);
    older.bind({
      id: 'fleet-consumer-probes',
      label: 'Fleet consumer probes',
      description: 'The binding a Station before the change offered.',
    });
    await older.setEnabled('fleet-consumer-probes', enabled);
  }

  function upgradedRuntime(home: string) {
    const configLoader = new ConfigLoader({ projectHomeDir: home });
    const runtime = runtimeFor(new FeaturePreviewRegistry(home, logger));
    runtime.configLoader = configLoader;
    runtime.composeFleetConsumerProbesSetting();
    return { runtime, configLoader };
  }

  test('is off by default, and turning it on and off follows at the next routing decision', async () => {
    const home = makeTempDir('station-fleet-probes-default-');
    const { runtime, configLoader } = upgradedRuntime(home);
    await liftRetiredPreviewChoices(home, runtime.configLoader, failOnLift);
    expect(runtime.fleetProbes()).toBeUndefined();
    await configLoader.updateAppConfig({ fleetConsumerProbes: true });
    // This invokes StationRuntime.fleetProbes itself: the observed service is
    // the production object passed to FleetCandidateService.
    expect(runtime.fleetProbes()).toBeDefined();
    await configLoader.updateAppConfig({ fleetConsumerProbes: false });
    expect(runtime.fleetProbes()).toBeUndefined();
    configLoader.dispose();
  });

  test('a saved preview choice of on turns the setting on once, and clearing it later keeps it off', async () => {
    const home = makeTempDir('station-fleet-probes-saved-on-');
    await olderStationSaved(home, true);
    const first = upgradedRuntime(home);
    // Before the lift runs, the setting decides and is still off.
    expect(first.runtime.fleetProbes()).toBeUndefined();
    await liftRetiredPreviewChoices(
      home,
      first.runtime.configLoader,
      failOnLift,
    );
    expect((await first.configLoader.loadAppConfig()).fleetConsumerProbes).toBe(
      true,
    );
    expect(first.runtime.fleetProbes()).toBeDefined();
    expect(first.runtime.featurePreviews.graduated()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'fleet-consumer-probes',
          enabled: true,
          graduated: true,
        }),
      ]),
    );

    // Reset Station settings clears the key; the next start keeps it off.
    await first.configLoader.updateAppConfig({
      fleetConsumerProbes: undefined,
    });
    first.configLoader.dispose();
    const restarted = upgradedRuntime(home);
    await liftRetiredPreviewChoices(
      home,
      restarted.runtime.configLoader,
      failOnLift,
    );
    expect(restarted.runtime.fleetProbes()).toBeUndefined();
    restarted.configLoader.dispose();
  });

  test('a saved preview choice of off leaves the setting off', async () => {
    const home = makeTempDir('station-fleet-probes-saved-off-');
    await olderStationSaved(home, false);
    const { runtime, configLoader } = upgradedRuntime(home);
    await liftRetiredPreviewChoices(home, runtime.configLoader, failOnLift);
    expect(
      (await configLoader.loadAppConfig()).fleetConsumerProbes,
    ).toBeUndefined();
    expect(runtime.fleetProbes()).toBeUndefined();
    configLoader.dispose();
  });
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

describe('Private connection for the Station app as a setting', () => {
  const loaders: ConfigLoader[] = [];
  afterEach(() => {
    for (const loader of loaders.splice(0)) loader.dispose();
  });

  /** One start of the upgraded Station over `home`, with its migration. */
  async function upgradedStart(home: string) {
    const registry = new FeaturePreviewRegistry(home, logger);
    const configLoader = new ConfigLoader({ projectHomeDir: home });
    loaders.push(configLoader);
    await liftRetiredPreviewChoices(home, configLoader, failOnLift);
    const runtime = runtimeFor(registry);
    runtime.configLoader = configLoader;
    runtime.composePinnedLocalHost();
    return {
      registry,
      configLoader,
      listener: pinnedHostListenerFor(configLoader),
    };
  }

  test('a new home leaves it off and offers no preview switch for it', async () => {
    const { registry, listener } = await upgradedStart(
      makeTempDir('station-pinned-setting-'),
    );
    expect(listener.switchedOn()).toBe(false);
    expect(listener.enrollment()).toBeUndefined();
    expect(registry.list().map(({ id }) => id)).not.toContain(
      'pinned-local-host',
    );
  });

  test('a saved preview choice of on carries over, and turning the setting off switches the listener off', async () => {
    const home = makeTempDir('station-pinned-setting-');
    const older = new FeaturePreviewRegistry(home, logger);
    older.bind({
      id: 'pinned-local-host',
      label: 'Private connection for the Station app',
      description: 'The binding a Station before the setting offered.',
    });
    await older.setEnabled('pinned-local-host', true);

    const { configLoader, listener } = await upgradedStart(home);
    expect((await configLoader.loadAppConfig()).pinnedLocalHost).toBe(true);
    expect(listener.switchedOn()).toBe(true);

    await configLoader.updateAppConfig({ pinnedLocalHost: false });
    expect(listener.switchedOn()).toBe(false);
    expect(listener.enrollment()).toBeUndefined();
  });

  test('a saved preview choice of off stays off', async () => {
    const home = makeTempDir('station-pinned-setting-');
    const older = new FeaturePreviewRegistry(home, logger);
    older.bind({
      id: 'pinned-local-host',
      label: 'Private connection for the Station app',
      description: 'The binding a Station before the setting offered.',
    });
    await older.setEnabled('pinned-local-host', false);

    const { configLoader, listener } = await upgradedStart(home);
    expect(
      (await configLoader.loadAppConfig()).pinnedLocalHost,
    ).toBeUndefined();
    expect(listener.switchedOn()).toBe(false);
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
    await liftRetiredPreviewChoices(home, configLoader, failOnLift);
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
