/**
 * The one startup lift for retired Feature Previews, over real saved choices
 * (written by an older build's own registry binding) and a real app config
 * store in one Station home. Every setting in the table is checked for a new
 * home, a saved "on", a saved "off" and Reset Station settings.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import {
  FeaturePreviewRegistry,
  featurePreviewStatePath,
} from '../feature-preview-registry.js';
import {
  booleanSettingSwitch,
  keepRetiredPreviewSetting,
  liftRetiredPreviewChoices,
  observeSavedSettings,
  RETIRED_PREVIEW_SETTINGS,
  SettingDisabledError,
  settingDisabledRefusal,
  settleRetiredFailoverChoice,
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

/** A home where an older build saved these choices through its own previews. */
async function home(saved: Record<string, boolean> = {}) {
  const dir = makeTempDir('station-retired-preview-');
  const olderBuild = new FeaturePreviewRegistry(dir, logger);
  for (const [id, enabled] of Object.entries(saved)) {
    olderBuild.bind({ id, label: id, description: `The ${id} preview.` });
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
const savedChoice = (dir: string, id: string) =>
  existsSync(featurePreviewStatePath(dir))
    ? JSON.parse(readFileSync(featurePreviewStatePath(dir), 'utf-8'))[id]
    : undefined;
const lift = (dir: string, configLoader: ConfigLoader) =>
  liftRetiredPreviewChoices(dir, configLoader, (previewId, error) => {
    throw new Error(`${previewId} was not lifted: ${String(error)}`);
  });
/** Settings sends `null` for each key it clears (Reset Station settings). */
const reset = (configLoader: ConfigLoader, key: string) =>
  configLoader.updateAppConfig({
    [key]: null,
  } as unknown as Partial<AppConfig>);

const defaultOff = RETIRED_PREVIEW_SETTINGS;

describe.each(defaultOff)(
  'the retired $previewId preview and its $settingKey setting',
  ({ previewId, settingKey }) => {
    const on = (configLoader: ConfigLoader) =>
      booleanSettingSwitch(configLoader, settingKey).enabled();

    test('is off on a new home, and startup writes nothing', async () => {
      const { dir, configLoader } = await home();
      expect((await lift(dir, configLoader))[previewId]).toBe('unset');
      expect(stored(dir)).toEqual({});
      expect(savedChoice(dir, previewId)).toBeUndefined();
      expect(on(configLoader)).toBe(false);
    });

    test('a saved "on" turns it on once and marks the choice', async () => {
      const { dir, configLoader } = await home({ [previewId]: true });
      expect((await lift(dir, configLoader))[previewId]).toBe('lifted');
      expect(stored(dir)[settingKey]).toBe(true);
      expect(on(configLoader)).toBe(true);
      // An older build reading the same home still finds its own choice.
      expect(savedChoice(dir, previewId)).toEqual({
        enabled: true,
        migratedTo: settingKey,
      });
      expect((await lift(dir, configLoader))[previewId]).toBe('already-lifted');
    });

    test('a saved "off" leaves it off', async () => {
      const { dir, configLoader } = await home({ [previewId]: false });
      expect((await lift(dir, configLoader))[previewId]).toBe('unset');
      expect(stored(dir)[settingKey]).toBeUndefined();
      expect(on(configLoader)).toBe(false);
      expect(savedChoice(dir, previewId)?.migratedTo).toBe(settingKey);
    });

    test('Reset Station settings after the lift does not bring the old "on" back', async () => {
      const { dir, configLoader } = await home({ [previewId]: true });
      await lift(dir, configLoader);
      await reset(configLoader, settingKey);
      await lift(dir, configLoader);
      expect(Object.hasOwn(stored(dir), settingKey)).toBe(false);
      expect(on(configLoader)).toBe(false);
    });
  },
);

/**
 * The one compatibility requirement (owner rule, 2026-12-24): the owner's own
 * home opens with its settings intact. A saved preview "on" stays on, a saved
 * "off" stays off, saved settings are never replaced, and a second start
 * changes nothing.
 */
test("the owner's home, with an old preview file and saved settings, opens with every choice kept", async () => {
  const { dir, configLoader } = await home({
    'coordinator-session': true,
    'task-tracker-follow-ups': true,
    'peer-delegation-recovery': true,
    'continue-unattended-after-restart': false,
    'private-memory': false,
    'isolated-github-repairs': true,
  });
  await configLoader.updateAppConfig({
    defaultApprovalMode: 'ask',
    durableStationAgent: true,
    isolatedGitHubRepairs: false,
  });
  const choices = () =>
    Object.fromEntries(
      (
        [
          'coordinatorChat',
          'taskTrackerFollowUps',
          'peerDelegationRecovery',
          'continueUnattendedAfterRestart',
          'privateMemory',
          'isolatedGitHubRepairs',
          'durableStationAgent',
        ] as const
      ).map((key) => [key, booleanSettingSwitch(configLoader, key).enabled()]),
    );
  const expected = {
    coordinatorChat: true,
    taskTrackerFollowUps: true,
    peerDelegationRecovery: true,
    continueUnattendedAfterRestart: false,
    privateMemory: false,
    // The saved setting wins over the preview's old "on".
    isolatedGitHubRepairs: false,
    durableStationAgent: true,
  };

  await lift(dir, configLoader);
  expect(choices()).toEqual(expected);
  expect(stored(dir).defaultApprovalMode).toBe('ask');

  // The next start finds everything settled and changes nothing.
  const before = stored(dir);
  await lift(dir, configLoader);
  expect(stored(dir)).toEqual(before);
  expect(choices()).toEqual(expected);
});

describe('one lift over the whole table', () => {
  test('a saved "off" for an absorbed preview holds the setting off, and marks both', async () => {
    const { dir, configLoader } = await home({
      'coordinator-session': true,
      'project-supervision': false,
      'pull-request-agent-feedback': true,
      'pull-request-head-review': false,
    });
    const outcomes = await lift(dir, configLoader);
    expect(outcomes['coordinator-session']).toBe('held');
    expect(outcomes['pull-request-agent-feedback']).toBe('held');
    expect(stored(dir)).toEqual({});
    expect(savedChoice(dir, 'project-supervision')).toEqual({
      enabled: false,
      migratedTo: 'coordinatorChat',
    });
    // The operator turns it on in Settings; a later start leaves that alone.
    await configLoader.updateAppConfig({ coordinatorChat: true });
    await lift(dir, configLoader);
    expect(stored(dir).coordinatorChat).toBe(true);
  });

  test('an absorbed preview saved "on" alone did nothing, so it lifts nothing', async () => {
    const { dir, configLoader } = await home({
      'github-automation-new-items': true,
      'automation-steps': true,
    });
    await lift(dir, configLoader);
    expect(stored(dir)).toEqual({});
  });

  test('GitHub automation webhooks, watches and chat posts stay off for a home that never turned their previews on', async () => {
    const homes: Record<string, boolean>[] = [
      {},
      { 'coordinator-session': true, 'github-automation-actions': false },
    ];
    for (const saved of homes) {
      const { dir, configLoader } = await home(saved);
      await lift(dir, configLoader);
      expect(
        booleanSettingSwitch(
          configLoader,
          'githubAutomationObservations',
        ).enabled(),
      ).toBe(false);
      expect(
        booleanSettingSwitch(configLoader, 'githubAutomationTasks').enabled(),
      ).toBe(false);
    }
  });

  test("an operator's own value is never replaced", async () => {
    const { dir, configLoader } = await home({
      'project-schedules': true,
    });
    await configLoader.updateAppConfig({ projectSchedules: false });
    await lift(dir, configLoader);
    expect(stored(dir).projectSchedules).toBe(false);
  });

  test('one entry that fails is reported, and the rest still run', async () => {
    const { dir, configLoader } = await home({
      'chat-server-log-approval': true,
      'task-tracker-follow-ups': true,
    });
    const failures: string[] = [];
    let writes = 0;
    const flaky = {
      mutateAppConfig: (
        mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
      ) => {
        writes += 1;
        if (writes === 1) return Promise.reject(new Error('disk full'));
        return configLoader.mutateAppConfig(mutate);
      },
    };
    const step = vi.fn(async () => {});
    await liftRetiredPreviewChoices(
      dir,
      flaky,
      (previewId) => failures.push(previewId),
      [{ previewId: 'chat-host-images', run: step }],
    );
    expect(failures).toEqual(['chat-server-log-approval']);
    expect(stored(dir).taskTrackerFollowUps).toBe(true);
    expect(step).toHaveBeenCalledOnce();
    // Unmarked, the failed entry is carried at the next start.
    expect(savedChoice(dir, 'chat-server-log-approval')).toEqual({
      enabled: true,
    });
    await lift(dir, configLoader);
    expect(stored(dir).chatServerLogApproval).toBe(true);
  });

  test('a failing graduation step is reported without stopping the next', async () => {
    const { dir, configLoader } = await home();
    const failures: string[] = [];
    const next = vi.fn(async () => {});
    await liftRetiredPreviewChoices(
      dir,
      configLoader,
      (previewId) => failures.push(previewId),
      [
        {
          previewId: 'chat-host-images',
          run: () => Promise.reject(new Error('unreadable')),
        },
        { previewId: 'provider-failover', run: next },
      ],
    );
    expect(failures).toEqual(['chat-host-images']);
    expect(next).toHaveBeenCalledOnce();
  });
});

test.each([
  ['on', true],
  ['off', false],
  ['never saved', undefined],
] as const)(
  'a graduation (%s) is settled once and marked, so a later start never decides again',
  async (_state, enabled) => {
    const { dir } = await home(
      enabled === undefined ? {} : { 'installation-analytics': enabled },
    );
    const apply = vi.fn(async () => {});
    expect(
      await settleRetiredPreviewChoice(
        dir,
        'installation-analytics',
        'graduated',
        apply,
      ),
    ).toBe('settled');
    expect(apply).toHaveBeenCalledExactlyOnceWith(enabled);
    expect(savedChoice(dir, 'installation-analytics')).toEqual({
      enabled: enabled ?? false,
      migratedTo: 'graduated',
    });
    expect(
      await settleRetiredPreviewChoice(
        dir,
        'installation-analytics',
        'graduated',
        apply,
      ),
    ).toBe('already-settled');
    expect(apply).toHaveBeenCalledOnce();
  },
);

test('a failed graduation leaves the choice unmarked so the next start repeats it', async () => {
  const { dir } = await home({ 'installation-analytics': false });
  await expect(
    settleRetiredPreviewChoice(
      dir,
      'installation-analytics',
      'graduated',
      async () => {
        throw new Error('withdrawal failed');
      },
    ),
  ).rejects.toThrow('withdrawal failed');
  expect(savedChoice(dir, 'installation-analytics')).toEqual({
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
    const { dir, configLoader } = await home(
      enabled === undefined ? {} : { 'lan-listener': enabled },
    );
    await configLoader.updateAppConfig({ lanListenerEnabled: true });
    expect(await settleRetiredLanListenerChoice(dir, configLoader)).toBe(
      'settled',
    );
    expect(stored(dir).lanListenerEnabled).toBe(staysOn);
    await configLoader.updateAppConfig({ lanListenerEnabled: true });
    expect(await settleRetiredLanListenerChoice(dir, configLoader)).toBe(
      'already-settled',
    );
    expect(stored(dir).lanListenerEnabled).toBe(true);
  },
);

test.each([
  ['on', true, true],
  ['off', false, false],
  ['never saved', undefined, false],
] as const)(
  'Provider failover: a saved preview choice (%s) decides once whether saved fallbacks are kept',
  async (_state, enabled, kept) => {
    const { dir, configLoader } = await home(
      enabled === undefined ? {} : { 'provider-failover': enabled },
    );
    const fallbacks = { primary: ['alternate'] };
    await configLoader.updateAppConfig({ modelConnectionFallbacks: fallbacks });
    const current = () =>
      configLoader.readAppConfigSync().modelConnectionFallbacks;
    expect(await settleRetiredFailoverChoice(dir, configLoader)).toBe(
      'settled',
    );
    expect(current()).toEqual(kept ? fallbacks : {});
    await configLoader.updateAppConfig({ modelConnectionFallbacks: fallbacks });
    expect(await settleRetiredFailoverChoice(dir, configLoader)).toBe(
      'already-settled',
    );
    expect(current()).toEqual(fallbacks);
  },
);

describe('BooleanSettingSwitch', () => {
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

test('a catalog entry follows its setting and offers no switch', async () => {
  const { dir, configLoader } = await home();
  const registry = new FeaturePreviewRegistry(dir, logger);
  keepRetiredPreviewSetting(
    registry,
    { id: 'local-v1-gateway', label: 'Local API gateway', settingsPlace: 'X' },
    () => booleanSettingSwitch(configLoader, 'localV1Gateway').enabled(),
  );
  expect(registry.graduated()).toEqual([
    expect.objectContaining({
      id: 'local-v1-gateway',
      enabled: false,
      graduated: true,
    }),
  ]);
  await configLoader.updateAppConfig({ localV1Gateway: true });
  expect(registry.graduated()[0]?.enabled).toBe(true);
  await expect(registry.setEnabled('local-v1-gateway', false)).rejects.toThrow(
    'not currently offered',
  );
});

test('a refusal names the setting, where it lives and, with a highlight, a link to it', () => {
  expect(
    settingDisabledRefusal('projectSchedules', 'Project schedules', {
      section: 'Agent runs',
      view: 'agent-runs',
      highlight: 'project-schedules',
    }),
  ).toEqual({
    success: false,
    error: 'Turn on Project schedules in Settings → Agent runs.',
    code: 'setting_disabled',
    setting: 'projectSchedules',
    settingsPath: '/settings?view=agent-runs&highlight=project-schedules',
  });
  expect(
    new SettingDisabledError('memberPasskeys', 'Member passkeys', {
      section: 'Advanced → Host options',
    }).refusal,
  ).toEqual({
    success: false,
    error: 'Turn on Member passkeys in Settings → Advanced → Host options.',
    code: 'setting_disabled',
    setting: 'memberPasskeys',
  });
});
