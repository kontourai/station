/**
 * The six default-off settings that replaced Feature Previews retired on
 * 2026-12-21: each is off on a new home, a saved preview "on" carries into
 * it once at startup, and the switch consumers read follows the saved
 * setting at each use, with a generation that fences work admitted before
 * a change.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FeaturePreviewRegistry } from '../feature-preview-registry.js';
import { liftRetiredPreviewChoices } from '../retired-preview-choices.js';
import {
  booleanSettingSwitch,
  observeSavedSettings,
  RETIRED_PREVIEW_SETTINGS,
} from '../retired-preview-settings.js';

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
          birthFingerprint: () => 'retired-preview-settings-test',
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

/** A home where an older build saved these preview choices. */
async function home(saved: Record<string, boolean> = {}) {
  const dir = makeTempDir('station-retired-preview-settings-');
  const olderBuild = new FeaturePreviewRegistry(dir, logger);
  for (const [id, enabled] of Object.entries(saved)) {
    olderBuild.bind({ id, label: id, description: 'An older build.' });
    await olderBuild.setEnabled(id, enabled);
  }
  const configLoader = new ConfigLoader({ projectHomeDir: dir });
  loaders.push(configLoader);
  return { dir, configLoader };
}

const stored = (dir: string) => {
  const path = join(dir, 'config', 'app.json');
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>)
    : {};
};
const lift = (dir: string, configLoader: ConfigLoader) =>
  liftRetiredPreviewChoices(dir, configLoader, (previewId, error) => {
    throw new Error(`${previewId} was not lifted: ${String(error)}`);
  });

describe('the settings that replaced retired previews', () => {
  test('are off on a new home, and startup writes nothing there', async () => {
    const { dir, configLoader } = await home();
    await lift(dir, configLoader);
    expect(stored(dir)).toEqual({});
    for (const { settingKey } of RETIRED_PREVIEW_SETTINGS)
      expect(booleanSettingSwitch(configLoader, settingKey).enabled()).toBe(
        false,
      );
  });

  test('a saved preview "on" turns each setting on once; clearing it later keeps it off', async () => {
    const { dir, configLoader } = await home(
      Object.fromEntries(
        RETIRED_PREVIEW_SETTINGS.map(({ previewId }) => [previewId, true]),
      ),
    );
    await lift(dir, configLoader);
    for (const { settingKey } of RETIRED_PREVIEW_SETTINGS) {
      expect(stored(dir)[settingKey]).toBe(true);
      expect(booleanSettingSwitch(configLoader, settingKey).enabled()).toBe(
        true,
      );
    }
    // Reset Station settings clears a key; the next start does not restore it.
    await configLoader.updateAppConfig({ projectSchedules: undefined });
    await lift(dir, configLoader);
    expect(stored(dir).projectSchedules).toBeUndefined();
    expect(
      booleanSettingSwitch(configLoader, 'projectSchedules').enabled(),
    ).toBe(false);
  });

  test('a saved "off", or a preview the setting only absorbed, leaves the setting off', async () => {
    const { dir, configLoader } = await home({
      'coordinator-session': false,
      // These needed the preview their setting carries; alone they did nothing.
      'project-supervision': true,
      'github-automation-new-items': true,
      'automation-steps': true,
    });
    await lift(dir, configLoader);
    expect(stored(dir)).toEqual({});
    for (const key of [
      'coordinatorChat',
      'githubAutomationObservations',
      'githubAutomationTasks',
    ] as const)
      expect(booleanSettingSwitch(configLoader, key).enabled()).toBe(false);
  });

  test('a setting the operator already saved is kept', async () => {
    const { dir, configLoader } = await home({ 'project-schedules': true });
    await configLoader.updateAppConfig({ projectSchedules: false });
    await lift(dir, configLoader);
    expect(stored(dir).projectSchedules).toBe(false);
  });

  test('one switch per setting follows each save, and its generation fences an off-and-on change', async () => {
    const { configLoader } = await home();
    const repairs = booleanSettingSwitch(configLoader, 'isolatedGitHubRepairs');
    expect(booleanSettingSwitch(configLoader, 'isolatedGitHubRepairs')).toBe(
      repairs,
    );
    expect(
      repairs.select({ enabled: () => 'run', disabled: () => 'held' }),
    ).toBe('held');
    await configLoader.updateAppConfig({ isolatedGitHubRepairs: true });
    expect(
      repairs.select({ enabled: () => 'run', disabled: () => 'held' }),
    ).toBe('run');
    const admitted = repairs.generation();
    // Turned off and on through Settings with no read in between.
    observeSavedSettings(configLoader, { isolatedGitHubRepairs: false });
    observeSavedSettings(configLoader, { isolatedGitHubRepairs: true });
    expect(repairs.enabled()).toBe(true);
    expect(repairs.generation()).not.toBe(admitted);
  });

  test('a config that cannot be read selects off', () => {
    const unreadable = {
      readAppConfigSync: () => {
        throw new Error('unreadable');
      },
    };
    expect(
      booleanSettingSwitch(unreadable, 'githubAutomationTasks').enabled(),
    ).toBe(false);
  });
});
