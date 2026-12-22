import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import {
  FeaturePreviewRegistry,
  featurePreviewStatePath,
} from '../feature-preview-registry.js';
import {
  keepRetiredPreviewSetting,
  liftChatServerLogApprovalChoice,
  liftRetiredPreviewChoice,
  RETIRED_PREVIEW_SETTINGS,
  retiredPreviewSetting,
  settleRetiredFailoverChoice,
} from '../retired-preview-choices.js';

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
          birthFingerprint: () => 'retired-preview-choices-test',
        }),
    };
  },
);

const makeTempDir = trackTempDirs();
const loaders: ConfigLoader[] = [];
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

afterEach(() => {
  for (const loader of loaders.splice(0)) loader.dispose();
});

/** A home whose older build saved this choice through its own preview. */
async function homeWithSavedPreview(enabled: boolean | undefined) {
  const home = makeTempDir('station-retired-preview-');
  if (enabled !== undefined) {
    const olderBuild = new FeaturePreviewRegistry(home, logger);
    olderBuild.bind({
      id: 'chat-server-log-approval',
      label: 'Server log approvals in chat',
      description:
        'Let the Station owner approve redacted agent log reads from its chat.',
    });
    await olderBuild.setEnabled('chat-server-log-approval', enabled);
  }
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  loaders.push(configLoader);
  return { home, configLoader };
}

const storedSetting = (home: string) => {
  const path = join(home, 'config', 'app.json');
  return existsSync(path)
    ? JSON.parse(readFileSync(path, 'utf-8')).chatServerLogApproval
    : undefined;
};
const savedPreview = (home: string) =>
  JSON.parse(readFileSync(featurePreviewStatePath(home), 'utf-8'))[
    'chat-server-log-approval'
  ];

test('a saved "on" turns the setting on once, and clearing the setting later does not bring it back', async () => {
  const { home, configLoader } = await homeWithSavedPreview(true);

  expect(await liftChatServerLogApprovalChoice(home, configLoader)).toBe(
    'lifted',
  );
  expect(storedSetting(home)).toBe(true);
  // The older build still reads its own choice from the same home.
  expect(savedPreview(home)).toEqual({
    enabled: true,
    migratedTo: 'chatServerLogApproval',
  });

  // Reset Station settings clears the key; the next start keeps it off.
  await configLoader.updateAppConfig({ chatServerLogApproval: undefined });
  expect(storedSetting(home)).toBeUndefined();
  expect(await liftChatServerLogApprovalChoice(home, configLoader)).toBe(
    'already-lifted',
  );
  expect(storedSetting(home)).toBeUndefined();
});

test('a saved "off" leaves the setting at its default', async () => {
  const { home, configLoader } = await homeWithSavedPreview(false);

  expect(await liftChatServerLogApprovalChoice(home, configLoader)).toBe(
    'unset',
  );
  expect(storedSetting(home)).toBeUndefined();
  expect(savedPreview(home)).toEqual({
    enabled: false,
    migratedTo: 'chatServerLogApproval',
  });
});

test('no saved choice leaves the setting at its default and writes nothing', async () => {
  const { home, configLoader } = await homeWithSavedPreview(undefined);

  expect(await liftChatServerLogApprovalChoice(home, configLoader)).toBe(
    'unset',
  );
  expect(storedSetting(home)).toBeUndefined();
  expect(existsSync(featurePreviewStatePath(home))).toBe(false);
});

test('a setting the operator already saved is kept when the marker write was interrupted', async () => {
  const { home, configLoader } = await homeWithSavedPreview(true);
  await configLoader.updateAppConfig({ chatServerLogApproval: false });

  expect(await liftChatServerLogApprovalChoice(home, configLoader)).toBe(
    'lifted',
  );
  expect(storedSetting(home)).toBe(false);
});

/** A home where an older build saved `id` through its own preview. */
async function homeWithSavedChoice(id: string, enabled: boolean | undefined) {
  const home = makeTempDir('station-retired-preview-');
  if (enabled !== undefined) {
    const olderBuild = new FeaturePreviewRegistry(home, logger);
    olderBuild.bind({ id, label: id, description: `The ${id} preview.` });
    await olderBuild.setEnabled(id, enabled);
  }
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  loaders.push(configLoader);
  return { home, configLoader };
}

describe.each(RETIRED_PREVIEW_SETTINGS)(
  'the retired %s preview and its %s setting',
  (previewId, settingKey) => {
    const setting = (configLoader: ConfigLoader) =>
      retiredPreviewSetting(() => configLoader.readAppConfigSync(), settingKey);

    test('a new install reads the setting as off', async () => {
      const { home, configLoader } = await homeWithSavedChoice(
        previewId,
        undefined,
      );
      await liftRetiredPreviewChoice(home, configLoader, previewId, settingKey);
      expect(setting(configLoader)()).toBe(false);
    });

    test('a saved "off" leaves the setting off', async () => {
      const { home, configLoader } = await homeWithSavedChoice(
        previewId,
        false,
      );
      await liftRetiredPreviewChoice(home, configLoader, previewId, settingKey);
      expect(setting(configLoader)()).toBe(false);
    });

    test('a saved "on" turns the setting on once, and turning it off later sticks', async () => {
      const { home, configLoader } = await homeWithSavedChoice(previewId, true);
      expect(
        await liftRetiredPreviewChoice(
          home,
          configLoader,
          previewId,
          settingKey,
        ),
      ).toBe('settled');
      expect(setting(configLoader)()).toBe(true);

      await configLoader.updateAppConfig({ [settingKey]: false });
      expect(
        await liftRetiredPreviewChoice(
          home,
          configLoader,
          previewId,
          settingKey,
        ),
      ).toBe('already-settled');
      expect(setting(configLoader)()).toBe(false);

      // Reset Station settings clears the key; the old choice stays spent.
      await configLoader.updateAppConfig({ [settingKey]: undefined });
      await liftRetiredPreviewChoice(home, configLoader, previewId, settingKey);
      expect(setting(configLoader)()).toBe(false);
    });

    test('its catalog entry follows the setting and offers no switch', async () => {
      const { home, configLoader } = await homeWithSavedChoice(
        previewId,
        undefined,
      );
      const registry = new FeaturePreviewRegistry(home, logger);
      keepRetiredPreviewSetting(
        registry,
        { id: previewId, label: previewId, settingsPlace: 'Agent runs' },
        setting(configLoader),
      );
      expect(registry.graduated()).toEqual([
        expect.objectContaining({
          id: previewId,
          enabled: false,
          graduated: true,
        }),
      ]);
      await configLoader.updateAppConfig({ [settingKey]: true });
      expect(registry.graduated()[0]?.enabled).toBe(true);
      await expect(registry.setEnabled(previewId, false)).rejects.toThrow(
        'not currently offered',
      );
    });
  },
);

test.each([
  ['on', true, true],
  ['off', false, false],
  ['never saved', undefined, false],
] as const)(
  'Provider failover: a saved preview choice (%s) decides once whether saved fallbacks are kept',
  async (_state, enabled, kept) => {
    const { home, configLoader } = await homeWithSavedChoice(
      'provider-failover',
      enabled,
    );
    const fallbacks = { primary: ['alternate'] };
    await configLoader.updateAppConfig({ modelConnectionFallbacks: fallbacks });
    const stored = () =>
      configLoader.readAppConfigSync().modelConnectionFallbacks;

    expect(await settleRetiredFailoverChoice(home, configLoader)).toBe(
      'settled',
    );
    expect(stored()).toEqual(kept ? fallbacks : {});

    // Configured again after the upgrade, the list stays at the next start.
    await configLoader.updateAppConfig({ modelConnectionFallbacks: fallbacks });
    expect(await settleRetiredFailoverChoice(home, configLoader)).toBe(
      'already-settled',
    );
    expect(stored()).toEqual(fallbacks);
  },
);
