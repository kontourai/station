import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import {
  FeaturePreviewRegistry,
  featurePreviewStatePath,
} from '../feature-preview-registry.js';
import {
  liftChatServerLogApprovalChoice,
  liftDecember21PreviewChoices,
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

/** A home whose older build saved these choices through its own previews. */
async function homeWithSavedChoices(choices: Record<string, boolean>) {
  const home = makeTempDir('station-retired-preview-');
  const olderBuild = new FeaturePreviewRegistry(home, logger);
  for (const [id, enabled] of Object.entries(choices)) {
    olderBuild.bind({ id, label: id, description: 'Older build.' });
    await olderBuild.setEnabled(id, enabled);
  }
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  loaders.push(configLoader);
  return { home, configLoader };
}
const storedConfig = (home: string): Record<string, unknown> => {
  const path = join(home, 'config', 'app.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf-8')) : {};
};
const savedChoices = (home: string): Record<string, unknown> =>
  existsSync(featurePreviewStatePath(home))
    ? JSON.parse(readFileSync(featurePreviewStatePath(home), 'utf-8'))
    : {};

test.each([
  ['conversation-retention', 'conversationRetention'],
  ['desktop-nearby', 'desktopNearbyDiscovery'],
] as const)(
  'a saved "on" for %s turns %s on once, and clearing it later keeps it off',
  async (previewId, key) => {
    const { home, configLoader } = await homeWithSavedChoices({
      [previewId]: true,
    });
    const warn = vi.fn();
    await liftDecember21PreviewChoices(home, configLoader, warn);
    expect(storedConfig(home)[key]).toBe(true);
    expect(savedChoices(home)[previewId]).toEqual({
      enabled: true,
      migratedTo: key,
    });
    await configLoader.updateAppConfig({ [key]: undefined });
    await liftDecember21PreviewChoices(home, configLoader, warn);
    expect(storedConfig(home)[key]).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  },
);

test('a saved "off", or no saved choice, leaves both new settings at their default (off)', async () => {
  const { home, configLoader } = await homeWithSavedChoices({
    'conversation-retention': false,
  });
  await liftDecember21PreviewChoices(home, configLoader, vi.fn());
  expect(storedConfig(home).conversationRetention).toBeUndefined();
  expect(storedConfig(home).desktopNearbyDiscovery).toBeUndefined();
  expect(savedChoices(home)['conversation-retention']).toEqual({
    enabled: false,
    migratedTo: 'conversationRetention',
  });
  expect(savedChoices(home)['desktop-nearby']).toBeUndefined();
});

test('a setting saved before the first start keeps its value over a saved preview "on"', async () => {
  const { home, configLoader } = await homeWithSavedChoices({
    'desktop-nearby': true,
  });
  await configLoader.updateAppConfig({ desktopNearbyDiscovery: false });
  await liftDecember21PreviewChoices(home, configLoader, vi.fn());
  expect(storedConfig(home).desktopNearbyDiscovery).toBe(false);
});
