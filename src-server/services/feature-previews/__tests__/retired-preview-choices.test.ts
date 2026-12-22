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

/** A home whose older build saved these choices through their previews. */
async function homeWithSavedDecemberPreviews(choices: Record<string, boolean>) {
  const home = makeTempDir('station-retired-december-');
  const olderBuild = new FeaturePreviewRegistry(home, logger);
  for (const [id, enabled] of Object.entries(choices)) {
    olderBuild.bind({ id, label: id, description: id });
    await olderBuild.setEnabled(id, enabled);
  }
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  loaders.push(configLoader);
  return { home, configLoader };
}

const storedSettings = (home: string) => {
  const path = join(home, 'config', 'app.json');
  if (!existsSync(path)) return {};
  const { pullRequestAgentFeedback, taskTrackerFollowUps } = JSON.parse(
    readFileSync(path, 'utf-8'),
  );
  return { pullRequestAgentFeedback, taskTrackerFollowUps };
};

test('December 21: a saved "on" turns each setting on once, and Reset Station settings does not bring it back', async () => {
  const { home, configLoader } = await homeWithSavedDecemberPreviews({
    'pull-request-agent-feedback': true,
    'task-tracker-follow-ups': true,
  });

  expect(await liftDecember21PreviewChoices(home, configLoader)).toEqual({
    'pull-request-agent-feedback': 'lifted',
    'task-tracker-follow-ups': 'lifted',
  });
  expect(storedSettings(home)).toEqual({
    pullRequestAgentFeedback: true,
    taskTrackerFollowUps: true,
  });
  const saved = JSON.parse(
    readFileSync(featurePreviewStatePath(home), 'utf-8'),
  );
  expect(saved['pull-request-agent-feedback']).toEqual({
    enabled: true,
    migratedTo: 'pullRequestAgentFeedback',
  });

  await configLoader.updateAppConfig({
    pullRequestAgentFeedback: undefined,
    taskTrackerFollowUps: undefined,
  });
  expect(await liftDecember21PreviewChoices(home, configLoader)).toEqual({
    'pull-request-agent-feedback': 'already-lifted',
    'task-tracker-follow-ups': 'already-lifted',
  });
  expect(storedSettings(home)).toEqual({
    pullRequestAgentFeedback: undefined,
    taskTrackerFollowUps: undefined,
  });
});

test('December 21: a saved "off", or no saved choice, leaves each setting off', async () => {
  const { home, configLoader } = await homeWithSavedDecemberPreviews({
    'pull-request-agent-feedback': false,
  });

  expect(await liftDecember21PreviewChoices(home, configLoader)).toEqual({
    'pull-request-agent-feedback': 'unset',
    'task-tracker-follow-ups': 'unset',
  });
  expect(storedSettings(home)).toEqual({});
});

test('December 21: a setting the operator already chose is never changed', async () => {
  const { home, configLoader } = await homeWithSavedDecemberPreviews({
    'task-tracker-follow-ups': true,
  });
  await configLoader.updateAppConfig({ taskTrackerFollowUps: false });

  expect(
    (await liftDecember21PreviewChoices(home, configLoader))[
      'task-tracker-follow-ups'
    ],
  ).toBe('lifted');
  expect(storedSettings(home).taskTrackerFollowUps).toBe(false);
});
