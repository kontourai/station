/**
 * Saved choices of retired Feature Previews that became ordinary settings.
 *
 * A retired preview's choice stays in `<home>/config/feature-previews.json`
 * and is otherwise ignored (docs/guides/feature-previews.md). When a preview
 * becomes a setting, its saved choice is carried into that setting once per
 * home, at startup.
 */

import type { AppConfig } from '@kontourai/station-contracts/config';
import { featurePreviewStateStore } from './feature-preview-registry.js';

/**
 * Carries the retired `chat-server-log-approval` preview (owner decision
 * 2026-12-18) into `chatServerLogApproval`. A saved "on" sets the setting
 * when it is unset. A saved "off", or no saved choice, leaves it unset,
 * which reads as its default (off). The preview entry is then marked with
 * `migratedTo`, so clearing the setting later (Reset Station settings) does
 * not bring the old choice back. Its `enabled` value stays: an older build
 * reading the same home still finds its own choice.
 */
export async function liftChatServerLogApprovalChoice(
  homeDir: string,
  configLoader: {
    mutateAppConfig(
      mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
    ): Promise<AppConfig>;
  },
): Promise<'lifted' | 'unset' | 'already-lifted'> {
  const previewId = 'chat-server-log-approval';
  const settingKey = 'chatServerLogApproval';
  const store = featurePreviewStateStore(homeDir);
  const entry = store.read()[previewId];
  if (!entry) return 'unset';
  if (entry.migratedTo === settingKey) return 'already-lifted';
  // Written before the marker: a failure between the two writes repeats
  // this step at the next start, which finds the setting already set.
  if (entry.enabled)
    await configLoader.mutateAppConfig((current) =>
      current.chatServerLogApproval === undefined
        ? { chatServerLogApproval: true }
        : {},
    );
  await store.mutate(previewId, (current) => {
    const saved = current[previewId];
    if (saved) current[previewId] = { ...saved, migratedTo: settingKey };
    return current;
  });
  return entry.enabled ? 'lifted' : 'unset';
}

/** An `AppConfig` key holding a plain on/off choice. */
type BooleanSettingKey = {
  [K in keyof AppConfig]-?: NonNullable<AppConfig[K]> extends boolean
    ? K
    : never;
}[keyof AppConfig];

/**
 * The previews retired on 2026-12-21 (owner decision) whose behavior became
 * an off-by-default setting. Head review and Settle when merged rode on agent
 * feedback, so they need no choice of their own.
 */
const DECEMBER_21_PREVIEW_SETTINGS: readonly {
  previewId: string;
  settingKey: BooleanSettingKey;
}[] = [
  {
    previewId: 'pull-request-agent-feedback',
    settingKey: 'pullRequestAgentFeedback',
  },
  { previewId: 'task-tracker-follow-ups', settingKey: 'taskTrackerFollowUps' },
];

/**
 * Carries each retired preview's saved choice into its setting, as
 * {@link liftChatServerLogApprovalChoice} does for one: a saved "on" sets an
 * unset key to `true`, then the entry is marked `migratedTo`, so clearing
 * the setting later (Reset Station settings) does not bring it back. A saved
 * "off", or no saved choice, leaves the key unset (off). Returns the
 * outcome per preview.
 */
export async function liftDecember21PreviewChoices(
  homeDir: string,
  configLoader: {
    mutateAppConfig(
      mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
    ): Promise<AppConfig>;
  },
  lifts = DECEMBER_21_PREVIEW_SETTINGS,
): Promise<Record<string, 'lifted' | 'unset' | 'already-lifted'>> {
  const store = featurePreviewStateStore(homeDir);
  const outcomes: Record<string, 'lifted' | 'unset' | 'already-lifted'> = {};
  for (const { previewId, settingKey } of lifts) {
    const entry = store.read()[previewId];
    if (!entry) {
      outcomes[previewId] = 'unset';
      continue;
    }
    if (entry.migratedTo === settingKey) {
      outcomes[previewId] = 'already-lifted';
      continue;
    }
    // Written before the marker: a failure between the two writes repeats
    // this step at the next start, which finds the setting already set.
    if (entry.enabled)
      await configLoader.mutateAppConfig(
        (current): Partial<AppConfig> =>
          current[settingKey] === undefined ? { [settingKey]: true } : {},
      );
    await store.mutate(previewId, (current) => {
      const saved = current[previewId];
      if (saved) current[previewId] = { ...saved, migratedTo: settingKey };
      return current;
    });
    outcomes[previewId] = entry.enabled ? 'lifted' : 'unset';
  }
  return outcomes;
}
