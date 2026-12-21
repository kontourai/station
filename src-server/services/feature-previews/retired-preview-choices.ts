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
  configLoader: RetiredChoiceConfig,
): Promise<'lifted' | 'unset' | 'already-lifted'> {
  return liftRetiredPreviewChoice(
    homeDir,
    configLoader,
    'chat-server-log-approval',
    'chatServerLogApproval',
  );
}

interface RetiredChoiceConfig {
  mutateAppConfig(
    mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
  ): Promise<AppConfig>;
}

/** A default-off boolean setting that replaced a retired preview. */
type RetiredChoiceSetting = {
  [K in keyof AppConfig]-?: NonNullable<AppConfig[K]> extends boolean
    ? K
    : never;
}[keyof AppConfig];

/**
 * Carries the previews retired on 2026-12-21 that became default-off
 * settings: `conversation-retention` into `conversationRetention` and
 * `desktop-nearby` into `desktopNearbyDiscovery`. Same rules as
 * {@link liftChatServerLogApprovalChoice}, one preview at a time, so one
 * failure leaves the others to carry.
 */
export async function liftDecember21PreviewChoices(
  homeDir: string,
  configLoader: RetiredChoiceConfig,
  warn: (message: string, error: unknown) => void,
): Promise<void> {
  for (const [previewId, settingKey] of [
    ['conversation-retention', 'conversationRetention'],
    ['desktop-nearby', 'desktopNearbyDiscovery'],
  ] as const)
    await liftRetiredPreviewChoice(
      homeDir,
      configLoader,
      previewId,
      settingKey,
    ).catch((error: unknown) =>
      warn(
        `Could not carry the ${previewId} preview choice into its setting.`,
        error,
      ),
    );
}

async function liftRetiredPreviewChoice(
  homeDir: string,
  configLoader: RetiredChoiceConfig,
  previewId: string,
  settingKey: RetiredChoiceSetting,
): Promise<'lifted' | 'unset' | 'already-lifted'> {
  const store = featurePreviewStateStore(homeDir);
  const entry = store.read()[previewId];
  if (!entry) return 'unset';
  if (entry.migratedTo === settingKey) return 'already-lifted';
  // Written before the marker: a failure between the two writes repeats
  // this step at the next start, which finds the setting already set.
  if (entry.enabled)
    await configLoader.mutateAppConfig((current) =>
      current[settingKey] === undefined ? { [settingKey]: true } : {},
    );
  await store.mutate(previewId, (current) => {
    const saved = current[previewId];
    if (saved) current[previewId] = { ...saved, migratedTo: settingKey };
    return current;
  });
  return entry.enabled ? 'lifted' : 'unset';
}
