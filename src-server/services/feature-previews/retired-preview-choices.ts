/**
 * Saved choices of retired Feature Previews that became ordinary settings.
 *
 * A retired preview's choice stays in `<home>/config/feature-previews.json`
 * and is otherwise ignored (docs/guides/feature-previews.md). When a preview
 * becomes a setting, its saved choice is carried into that setting once per
 * home, at startup.
 */

import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  type FeaturePreviewRegistry,
  featurePreviewStateStore,
} from './feature-preview-registry.js';
import { RETIRED_PREVIEW_SETTINGS as SETTING_SWITCH_PREVIEWS } from './retired-preview-settings.js';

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
        await configLoader.mutateAppConfig((current) => {
          const update: Partial<AppConfig> = {};
          if (current[settingKey] === undefined) update[settingKey] = true;
          return update;
        });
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

/**
 * Provider failover (`provider-failover`) graduated on 2026-12-21: the
 * operator's own `modelConnectionFallbacks` list is now its opt-in. The
 * preview kept that list unused while it was off, so a home without a saved
 * "on" clears a saved list once: graduating never starts sending requests
 * to a fallback the preview kept idle. A saved "on" keeps the list.
 */
export function settleRetiredFailoverChoice(
  homeDir: string,
  configLoader: {
    mutateAppConfig(
      mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
    ): Promise<AppConfig>;
  },
): Promise<'settled' | 'already-settled'> {
  return settleRetiredPreviewChoice(
    homeDir,
    'provider-failover',
    'graduated',
    async (saved) => {
      if (saved !== true)
        await configLoader.mutateAppConfig((current) =>
          current.modelConnectionFallbacks &&
          Object.keys(current.modelConnectionFallbacks).length > 0
            ? { modelConnectionFallbacks: {} }
            : {},
        );
    },
  );
}

/**
 * Previews retired into default-off settings on 2026-12-21, each with the
 * setting that carries its saved choice ({@link liftRetiredPreviewChoice}).
 */
export const RETIRED_PREVIEW_SETTINGS = [
  ['codex-bound-browser-device-tools', 'codexBoundTools'],
  ['durable-station-agent', 'durableStationAgent'],
  ['peer-delegation-recovery', 'peerDelegationRecovery'],
  ['fleet-consumer-probes', 'fleetConsumerProbes'],
  ['dynamic-route-publications', 'dynamicRoutePublications'],
  ['local-v1-gateway', 'localV1Gateway'],
  ['member-passkeys', 'memberPasskeys'],
  ['plugin-tool-gateway', 'pluginToolGateway'],
  ['storage-report', 'storageSizeSamples'],
  ['station-default-tools', 'stationDefaultTools'],
  ['pull-request-agent-feedback', 'pullRequestAgentFeedback'],
  ['task-tracker-follow-ups', 'taskTrackerFollowUps'],
] as const satisfies readonly (readonly [string, RetiredPreviewSettingKey])[];

/** Boolean app settings that replaced a retired Feature Preview. */
export type RetiredPreviewSettingKey = {
  [K in keyof AppConfig]-?: NonNullable<AppConfig[K]> extends boolean
    ? K
    : never;
}[keyof AppConfig];

/**
 * A retired preview's setting, read now from `readAppConfig` (the effective
 * config, read synchronously). Unreadable configuration reads as off.
 */
export function retiredPreviewSetting(
  readAppConfig: () => Readonly<AppConfig>,
  settingKey: RetiredPreviewSettingKey,
): () => boolean {
  return () => {
    try {
      return readAppConfig()[settingKey] === true;
    } catch {
      return false;
    }
  };
}

/**
 * Keeps a retired preview in the catalog, read from the setting that replaced
 * it, on a Station that serves the feature: clients released before the
 * setting show the feature only while the catalog lists the preview as on,
 * and current Settings shows the setting only where the entry appears.
 */
export function keepRetiredPreviewSetting(
  registry: Pick<FeaturePreviewRegistry, 'keepGraduated'>,
  entry: { id: string; label: string; settingsPlace: string },
  enabled: () => boolean,
): void {
  registry.keepGraduated({
    id: entry.id,
    label: entry.label,
    description: `Now a setting in Settings → ${entry.settingsPlace}. This switch can no longer be changed.`,
    enabled,
  });
}

/**
 * The refusal body for an operation whose retired-preview setting is off:
 * answered with 404, as the preview's own refusal was, and naming where the
 * operator turns it on.
 */
export function retiredPreviewSettingRefusal(
  settingKey: RetiredPreviewSettingKey,
  label: string,
  settingsPlace: string,
) {
  return {
    success: false as const,
    error: `Turn on ${label} in Settings → ${settingsPlace}.`,
    code: 'setting_disabled' as const,
    settingKey,
  };
}

/** Thrown at a route boundary for {@link retiredPreviewSettingRefusal}. */
export class RetiredPreviewSettingDisabledError extends Error {
  readonly refusal: ReturnType<typeof retiredPreviewSettingRefusal>;
  constructor(
    settingKey: RetiredPreviewSettingKey,
    label: string,
    settingsPlace: string,
  ) {
    const refusal = retiredPreviewSettingRefusal(
      settingKey,
      label,
      settingsPlace,
    );
    super(refusal.error);
    this.name = 'RetiredPreviewSettingDisabledError';
    this.refusal = refusal;
  }
}

/**
 * Carries the previews retired on 2026-12-21 whose settings consumers read
 * through a `BooleanSettingSwitch` (`retired-preview-settings.ts`). One that
 * fails is reported and the rest still run; it repeats at the next start.
 */
export async function liftRetiredPreviewChoices(
  homeDir: string,
  configLoader: {
    mutateAppConfig(
      mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
    ): Promise<AppConfig>;
  },
  onFailure: (previewId: string, error: unknown) => void,
): Promise<void> {
  for (const { previewId, settingKey } of SETTING_SWITCH_PREVIEWS)
    await liftRetiredPreviewChoice(
      homeDir,
      configLoader,
      previewId,
      settingKey,
    ).catch((error: unknown) => onFailure(previewId, error));
}
