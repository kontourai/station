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

type RetiredBooleanSetting = 'chatServerLogApproval' | 'stationDefaultTools';

interface AppConfigWriter {
  mutateAppConfig(
    mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
  ): Promise<AppConfig>;
}

/**
 * Carries a retired default-off preview's saved choice into the boolean
 * setting that replaced it. A saved "on" sets the setting when it is unset.
 * A saved "off", or no saved choice, leaves it unset, which reads as its
 * default (off). The preview entry is then marked with `migratedTo`, so
 * clearing the setting later (Reset Station settings) does not bring the old
 * choice back. Its `enabled` value stays: an older build reading the same
 * home still finds its own choice.
 */
async function liftRetiredPreviewChoice(
  homeDir: string,
  configLoader: AppConfigWriter,
  previewId: string,
  settingKey: RetiredBooleanSetting,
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

/**
 * Carries the retired `chat-server-log-approval` preview (owner decision
 * 2026-12-18) into `chatServerLogApproval`.
 */
export function liftChatServerLogApprovalChoice(
  homeDir: string,
  configLoader: AppConfigWriter,
) {
  return liftRetiredPreviewChoice(
    homeDir,
    configLoader,
    'chat-server-log-approval',
    'chatServerLogApproval',
  );
}

/**
 * Carries the retired `station-default-tools` preview (owner decision
 * 2026-12-21) into `stationDefaultTools`.
 */
export function liftStationDefaultToolsChoice(
  homeDir: string,
  configLoader: AppConfigWriter,
) {
  return liftRetiredPreviewChoice(
    homeDir,
    configLoader,
    'station-default-tools',
    'stationDefaultTools',
  );
}
