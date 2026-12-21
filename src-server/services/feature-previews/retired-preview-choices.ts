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

/**
 * Settles one retired preview's saved choice once per home (owner decision
 * 2026-12-21: retire every preview but `chat-workspace`). `apply` receives
 * the saved choice, or `undefined` when the home never saved one. The entry
 * is then marked `migratedTo: marker`, written as an off choice when there
 * was none, so a later start, or a later change to the setting that
 * replaced the switch, is never decided by the old choice again. `apply`
 * runs before the marker: a failure between the two repeats it at the next
 * start, so it must be safe to repeat.
 */
export async function settleRetiredPreviewChoice(
  homeDir: string,
  previewId: string,
  marker: string,
  apply: (saved: boolean | undefined) => Promise<void>,
): Promise<'settled' | 'already-settled'> {
  const store = featurePreviewStateStore(homeDir);
  const entry = store.read()[previewId];
  if (entry?.migratedTo === marker) return 'already-settled';
  await apply(entry?.enabled);
  await store.mutate(previewId, (current) => {
    current[previewId] = {
      enabled: current[previewId]?.enabled ?? false,
      migratedTo: marker,
    };
    return current;
  });
  return 'settled';
}

/**
 * Carries a retired preview's saved "on" into the boolean setting that
 * replaced it, as {@link liftChatServerLogApprovalChoice} does: the setting
 * is set only while it is unset. A saved "off", or no saved choice, leaves
 * it unset, which reads as its default (off).
 */
export function liftRetiredPreviewChoice(
  homeDir: string,
  configLoader: {
    mutateAppConfig(
      mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
    ): Promise<AppConfig>;
  },
  previewId: string,
  settingKey: RetiredPreviewSettingKey,
): Promise<'settled' | 'already-settled'> {
  return settleRetiredPreviewChoice(
    homeDir,
    previewId,
    settingKey,
    async (saved) => {
      if (saved === true)
        await configLoader.mutateAppConfig((current) =>
          current[settingKey] === undefined ? { [settingKey]: true } : {},
        );
    },
  );
}

/**
 * Wi-Fi connections (`lan-listener`) graduated into `lanListenerEnabled`.
 * The preview kept the listener closed while it was off, so a home without
 * a saved "on" turns a saved `lanListenerEnabled: true` off once: graduating
 * never opens a listener the preview kept closed. A saved "on" keeps the
 * setting as it is.
 */
export function settleRetiredLanListenerChoice(
  homeDir: string,
  configLoader: {
    mutateAppConfig(
      mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
    ): Promise<AppConfig>;
  },
): Promise<'settled' | 'already-settled'> {
  return settleRetiredPreviewChoice(
    homeDir,
    'lan-listener',
    'lanListenerEnabled',
    async (saved) => {
      if (saved !== true)
        await configLoader.mutateAppConfig((current) =>
          current.lanListenerEnabled === true
            ? { lanListenerEnabled: false }
            : {},
        );
    },
  );
}

/** Boolean app settings that replaced a retired Feature Preview. */
export type RetiredPreviewSettingKey = {
  [K in keyof AppConfig]-?: NonNullable<AppConfig[K]> extends boolean
    ? K
    : never;
}[keyof AppConfig];
