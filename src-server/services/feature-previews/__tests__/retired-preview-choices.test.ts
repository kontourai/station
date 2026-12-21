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
  settleRetiredLanListenerChoice,
  settleRetiredPreviewChoice,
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
  return home;
}
const savedChoice = (home: string, id: string) =>
  JSON.parse(readFileSync(featurePreviewStatePath(home), 'utf-8'))[id];

test.each([
  ['on', true],
  ['off', false],
  ['never saved', undefined],
] as const)(
  'a retired choice (%s) is settled once and marked, so a later start never decides again',
  async (_state, enabled) => {
    const home = await homeWithSavedChoice('installation-analytics', enabled);
    const apply = vi.fn(async () => {});

    expect(
      await settleRetiredPreviewChoice(
        home,
        'installation-analytics',
        'graduated',
        apply,
      ),
    ).toBe('settled');
    expect(apply).toHaveBeenCalledExactlyOnceWith(enabled);
    // An older build still reads its own choice; one never saved reads off.
    expect(savedChoice(home, 'installation-analytics')).toEqual({
      enabled: enabled ?? false,
      migratedTo: 'graduated',
    });

    expect(
      await settleRetiredPreviewChoice(
        home,
        'installation-analytics',
        'graduated',
        apply,
      ),
    ).toBe('already-settled');
    expect(apply).toHaveBeenCalledOnce();
  },
);

test('a failed settlement leaves the choice unmarked so the next start repeats it', async () => {
  const home = await homeWithSavedChoice('installation-analytics', false);
  await expect(
    settleRetiredPreviewChoice(
      home,
      'installation-analytics',
      'graduated',
      async () => {
        throw new Error('withdrawal failed');
      },
    ),
  ).rejects.toThrow('withdrawal failed');
  expect(savedChoice(home, 'installation-analytics')).toEqual({
    enabled: false,
  });
});

test.each([
  ['on', true, true],
  ['off', false, false],
  ['never saved', undefined, false],
] as const)(
  'Wi-Fi connections: a saved preview choice (%s) decides once whether a saved listener setting stays on',
  async (_state, enabled, staysOn) => {
    const home = await homeWithSavedChoice('lan-listener', enabled);
    const configLoader = new ConfigLoader({ projectHomeDir: home });
    loaders.push(configLoader);
    await configLoader.updateAppConfig({ lanListenerEnabled: true });
    const stored = () =>
      JSON.parse(readFileSync(join(home, 'config', 'app.json'), 'utf-8'))
        .lanListenerEnabled;

    expect(await settleRetiredLanListenerChoice(home, configLoader)).toBe(
      'settled',
    );
    expect(stored()).toBe(staysOn);

    // Turned on again after the upgrade, it stays on at the next start.
    await configLoader.updateAppConfig({ lanListenerEnabled: true });
    expect(await settleRetiredLanListenerChoice(home, configLoader)).toBe(
      'already-settled',
    );
    expect(stored()).toBe(true);
  },
);
