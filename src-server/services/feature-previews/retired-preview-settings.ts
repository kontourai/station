/**
 * Station settings that replaced default-off Feature Previews retired on
 * 2026-12-21 (every preview but Chat workspace was retired). Each one starts
 * or polls work with nobody present, so each is off by default and only the
 * operator can change it (`STATION_SAFETY_KEYS` in routes/system/config.ts).
 *
 * A consumer that read a preview's selector reads a {@link BooleanSettingSwitch}
 * instead: the same `select` branch, read from the saved setting at each use,
 * and a `generation` that changes with each observed change, as the preview's
 * in-process generation did. Startup carries a saved preview on choice into
 * its setting once (`liftRetiredPreviewChoices` in retired-preview-choices.ts).
 */

import type { AppConfig } from '@kontourai/station-contracts/config';
import type { FeaturePreviewSelector } from './feature-preview-registry.js';

/** The settings, and the retired preview whose saved on choice each carries. */
export const RETIRED_PREVIEW_SETTINGS = [
  {
    settingKey: 'continueUnattendedAfterRestart',
    previewId: 'continue-unattended-after-restart',
  },
  // Also replaced `project-supervision`, which needed Coordinator chat.
  { settingKey: 'coordinatorChat', previewId: 'coordinator-session' },
  { settingKey: 'projectSchedules', previewId: 'project-schedules' },
  // Also replaced `github-automation-new-items`, which needed observations.
  {
    settingKey: 'githubAutomationObservations',
    previewId: 'github-automation-observations',
  },
  // Also replaced `automation-steps`, which needed GitHub automation Tasks.
  {
    settingKey: 'githubAutomationTasks',
    previewId: 'github-automation-actions',
  },
  {
    settingKey: 'isolatedGitHubRepairs',
    previewId: 'isolated-github-repairs',
  },
  { settingKey: 'pinnedLocalHost', previewId: 'pinned-local-host' },
  { settingKey: 'conversationRetention', previewId: 'conversation-retention' },
  { settingKey: 'desktopNearbyDiscovery', previewId: 'desktop-nearby' },
] as const;

export type RetiredPreviewSettingKey =
  (typeof RETIRED_PREVIEW_SETTINGS)[number]['settingKey'];

/** The part of the app config these settings read. */
type RetiredPreviewSettings = Partial<
  Pick<AppConfig, RetiredPreviewSettingKey>
>;

interface SyncAppConfigSource {
  readAppConfigSync?(): RetiredPreviewSettings;
}

/**
 * One boolean setting, read synchronously at each use. Absent, or a config
 * that cannot be read, selects off.
 */
export class BooleanSettingSwitch implements FeaturePreviewSelector {
  private known: boolean | undefined;
  private revision = 0;

  constructor(
    private readonly key: RetiredPreviewSettingKey,
    private readonly config: SyncAppConfigSource,
  ) {}

  enabled(): boolean {
    let value = false;
    try {
      value = this.config.readAppConfigSync?.()[this.key] === true;
    } catch {
      value = false;
    }
    this.observe(value);
    return value;
  }

  select<T>(branches: { enabled: () => T; disabled: () => T }): T {
    return this.enabled() ? branches.enabled() : branches.disabled();
  }

  /**
   * Changes each time Station observes the setting change: at a read, and
   * when Settings saves it. Work admitted under one generation can check it
   * is still current, so turning the setting off and on again ends it even
   * when nothing read the setting in between.
   */
  generation(): number {
    this.enabled();
    return this.revision;
  }

  /** Record a value Station saw, without reading the config again. */
  observe(enabled: boolean): void {
    if (this.known === enabled) return;
    const first = this.known === undefined;
    this.known = enabled;
    if (!first) this.revision += 1;
  }
}

const switches = new WeakMap<
  object,
  Map<RetiredPreviewSettingKey, BooleanSettingSwitch>
>();

/**
 * The one switch for `key` over this config source, so every consumer in a
 * runtime shares its generation, and a Settings save reaches all of them.
 */
export function booleanSettingSwitch(
  config: object & SyncAppConfigSource,
  key: RetiredPreviewSettingKey,
): BooleanSettingSwitch {
  let byKey = switches.get(config);
  if (!byKey) {
    byKey = new Map();
    switches.set(config, byKey);
  }
  let found = byKey.get(key);
  if (!found) {
    found = new BooleanSettingSwitch(key, config);
    byKey.set(key, found);
  }
  return found;
}

/** Tell every switch over this config source what a Settings save wrote. */
export function observeSavedSettings(
  config: object,
  saved: RetiredPreviewSettings,
): void {
  for (const [key, found] of switches.get(config) ?? [])
    found.observe(saved[key] === true);
}

/**
 * A route's refusal while its setting is off: `setting_disabled`, naming the
 * setting and where Settings shows it, in the shape `apiErrorMessage` reads.
 */
export function settingDisabledRefusal(
  settingKey: RetiredPreviewSettingKey,
  label: string,
  highlight: string,
) {
  return {
    success: false as const,
    error: `Turn on ${label} in Settings → Agent runs.`,
    code: 'setting_disabled' as const,
    setting: settingKey,
    settingsPath: `/settings?view=agent-runs&highlight=${highlight}`,
  };
}
