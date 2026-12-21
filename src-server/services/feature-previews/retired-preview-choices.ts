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
import {
  RETIRED_PREVIEW_SETTINGS,
  type RetiredPreviewSettingKey,
} from './retired-preview-settings.js';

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
): Promise<RetiredChoiceLift> {
  return liftRetiredPreviewChoice(
    homeDir,
    configLoader,
    'chat-server-log-approval',
    'chatServerLogApproval',
  );
}

type RetiredChoiceLift = 'lifted' | 'unset' | 'already-lifted';
interface RetiredChoiceConfig {
  mutateAppConfig(
    mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
  ): Promise<AppConfig>;
}

/**
 * Carries the previews retired on 2026-12-21 that became default-off
 * settings (`RETIRED_PREVIEW_SETTINGS`), each as
 * {@link liftChatServerLogApprovalChoice} does. One that fails is reported
 * and the rest still run; it repeats at the next start.
 */
export async function liftRetiredPreviewChoices(
  homeDir: string,
  configLoader: RetiredChoiceConfig,
  onFailure: (previewId: string, error: unknown) => void,
): Promise<void> {
  for (const { previewId, settingKey } of RETIRED_PREVIEW_SETTINGS) {
    await liftRetiredPreviewChoice(
      homeDir,
      configLoader,
      previewId,
      settingKey,
    ).catch((error: unknown) => onFailure(previewId, error));
  }
}

async function liftRetiredPreviewChoice(
  homeDir: string,
  configLoader: RetiredChoiceConfig,
  previewId: string,
  settingKey: 'chatServerLogApproval' | RetiredPreviewSettingKey,
): Promise<RetiredChoiceLift> {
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
