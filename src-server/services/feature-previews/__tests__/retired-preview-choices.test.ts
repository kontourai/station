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
  liftChatServerLogApprovalChoice,
  liftStationDefaultToolsChoice,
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

describe.each([
  {
    previewId: 'chat-server-log-approval',
    settingKey: 'chatServerLogApproval',
    lift: liftChatServerLogApprovalChoice,
  },
  {
    previewId: 'station-default-tools',
    settingKey: 'stationDefaultTools',
    lift: liftStationDefaultToolsChoice,
  },
] as const)(
  '$previewId becomes $settingKey',
  ({ previewId, settingKey, lift }) => {
    /** A home whose older build saved this choice through its own preview. */
    async function homeWithSavedPreview(enabled: boolean | undefined) {
      const home = makeTempDir('station-retired-preview-');
      if (enabled !== undefined) {
        const olderBuild = new FeaturePreviewRegistry(home, logger);
        olderBuild.bind({
          id: previewId,
          label: 'Retired preview',
          description: 'The preview an older build offered.',
        });
        await olderBuild.setEnabled(previewId, enabled);
      }
      const configLoader = new ConfigLoader({ projectHomeDir: home });
      loaders.push(configLoader);
      return { home, configLoader };
    }

    const storedSetting = (home: string) => {
      const path = join(home, 'config', 'app.json');
      return existsSync(path)
        ? JSON.parse(readFileSync(path, 'utf-8'))[settingKey]
        : undefined;
    };
    const savedPreview = (home: string) =>
      JSON.parse(readFileSync(featurePreviewStatePath(home), 'utf-8'))[
        previewId
      ];

    test('a saved "on" turns the setting on once, and clearing the setting later does not bring it back', async () => {
      const { home, configLoader } = await homeWithSavedPreview(true);

      expect(await lift(home, configLoader)).toBe('lifted');
      expect(storedSetting(home)).toBe(true);
      // The older build still reads its own choice from the same home.
      expect(savedPreview(home)).toEqual({
        enabled: true,
        migratedTo: settingKey,
      });

      // Reset Station settings clears the key; the next start keeps it off.
      await configLoader.updateAppConfig({ [settingKey]: undefined });
      expect(storedSetting(home)).toBeUndefined();
      expect(await lift(home, configLoader)).toBe('already-lifted');
      expect(storedSetting(home)).toBeUndefined();
    });

    test('a saved "off" leaves the setting at its default', async () => {
      const { home, configLoader } = await homeWithSavedPreview(false);

      expect(await lift(home, configLoader)).toBe('unset');
      expect(storedSetting(home)).toBeUndefined();
      expect(savedPreview(home)).toEqual({
        enabled: false,
        migratedTo: settingKey,
      });
    });

    test('no saved choice leaves the setting at its default and writes nothing', async () => {
      const { home, configLoader } = await homeWithSavedPreview(undefined);

      expect(await lift(home, configLoader)).toBe('unset');
      expect(storedSetting(home)).toBeUndefined();
      expect(existsSync(featurePreviewStatePath(home))).toBe(false);
    });

    test('a setting the operator already saved is kept when the marker write was interrupted', async () => {
      const { home, configLoader } = await homeWithSavedPreview(true);
      await configLoader.updateAppConfig({ [settingKey]: false });

      expect(await lift(home, configLoader)).toBe('lifted');
      expect(storedSetting(home)).toBe(false);
    });
  },
);
