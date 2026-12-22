/**
 * Retired Feature Previews and the settings that replaced them.
 *
 * A retired preview's choice stays in `<home>/config/feature-previews.json`
 * and is otherwise ignored (docs/guides/feature-previews.md). Where a preview
 * became a setting, or where graduating would quietly reverse a saved "off",
 * startup settles its saved choice once per home. This module owns that
 * startup lift, the one table it reads, the marker it writes, the switch
 * consumers read a replacement setting through, and the refusal a route
 * answers while that setting is off.
 *
 * Owner decisions: `chat-server-log-approval` and `chat-host-images` on
 * 2026-12-18; every preview but `chat-workspace` on 2026-12-21.
 */

import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  type FeaturePreviewRegistry,
  type FeaturePreviewSelector,
  featurePreviewStateStore,
} from './feature-preview-registry.js';

/** An `AppConfig` key holding a plain on/off choice. */
export type BooleanSettingKey = {
  [K in keyof AppConfig]-?: NonNullable<AppConfig[K]> extends boolean
    ? K
    : never;
}[keyof AppConfig];

interface RetiredPreviewSetting {
  /** The retired preview whose saved choice the setting carries. */
  readonly previewId: string;
  readonly settingKey: BooleanSettingKey;
  /**
   * Previews folded into the same setting that only worked beside the main
   * one. A saved "off" for any of them holds the lift: turning the setting on
   * would also turn on what that preview kept off, so it stays off until the
   * operator turns it on. Each is marked with the setting too.
   */
  readonly absorbs?: readonly string[];
  /**
   * The saved choice the setting takes over. A default-off setting takes a
   * saved "on" (the default); a default-on setting takes a saved "off", so
   * graduating never turns back on what the operator had turned off.
   */
  readonly carries?: boolean;
}

/**
 * The one list of retired previews that became settings. A saved choice equal
 * to `carries` (default `true`) is written into an unset key once at startup
 * ({@link liftRetiredPreviewChoices}); any other saved choice, or none, leaves
 * the key unset, which reads as its default.
 */
export const RETIRED_PREVIEW_SETTINGS: readonly RetiredPreviewSetting[] = [
  // 2026-12-18 (#6685).
  {
    previewId: 'chat-server-log-approval',
    settingKey: 'chatServerLogApproval',
  },
  // 2026-12-21: Projects, GitHub automation and coordination.
  {
    previewId: 'continue-unattended-after-restart',
    settingKey: 'continueUnattendedAfterRestart',
  },
  {
    previewId: 'coordinator-session',
    settingKey: 'coordinatorChat',
    absorbs: ['project-supervision'],
  },
  { previewId: 'project-schedules', settingKey: 'projectSchedules' },
  {
    previewId: 'github-automation-observations',
    settingKey: 'githubAutomationObservations',
    absorbs: ['github-automation-new-items'],
  },
  {
    previewId: 'github-automation-actions',
    settingKey: 'githubAutomationTasks',
    absorbs: ['automation-steps'],
  },
  {
    previewId: 'isolated-github-repairs',
    settingKey: 'isolatedGitHubRepairs',
  },
  {
    previewId: 'pull-request-agent-feedback',
    settingKey: 'pullRequestAgentFeedback',
    absorbs: ['pull-request-head-review', 'settle-when-done'],
  },
  { previewId: 'task-tracker-follow-ups', settingKey: 'taskTrackerFollowUps' },
  // 2026-12-21: chat, connections and hosting.
  { previewId: 'pinned-local-host', settingKey: 'pinnedLocalHost' },
  { previewId: 'conversation-retention', settingKey: 'conversationRetention' },
  { previewId: 'desktop-nearby', settingKey: 'desktopNearbyDiscovery' },
  { previewId: 'station-default-tools', settingKey: 'stationDefaultTools' },
  // 2026-12-21: engines and runtime.
  {
    previewId: 'codex-bound-browser-device-tools',
    settingKey: 'codexBoundTools',
  },
  { previewId: 'durable-station-agent', settingKey: 'durableStationAgent' },
  {
    previewId: 'peer-delegation-recovery',
    settingKey: 'peerDelegationRecovery',
  },
  { previewId: 'fleet-consumer-probes', settingKey: 'fleetConsumerProbes' },
  {
    previewId: 'dynamic-route-publications',
    settingKey: 'dynamicRoutePublications',
  },
  { previewId: 'local-v1-gateway', settingKey: 'localV1Gateway' },
  { previewId: 'member-passkeys', settingKey: 'memberPasskeys' },
  { previewId: 'plugin-tool-gateway', settingKey: 'pluginToolGateway' },
  { previewId: 'storage-report', settingKey: 'storageSizeSamples' },
  // Private memory graduated on, but its brief reaches the model provider: a
  // saved "off" keeps the brief out of new chats until the owner turns it on.
  {
    previewId: 'private-memory',
    settingKey: 'privateMemoryBrief',
    carries: false,
  },
];

interface AppConfigWriter {
  mutateAppConfig(
    mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
  ): Promise<AppConfig>;
}

type LiftOutcome = 'lifted' | 'unset' | 'held' | 'already-lifted';

/**
 * Carries one table entry's saved choice into its setting: written only while
 * the key is unset, so an operator's own value is never replaced. The main
 * entry and each absorbed one are then marked `migratedTo: <setting>`, so
 * clearing the setting later (Reset Station settings) does not bring the old
 * choice back. Each entry keeps its `enabled` value, which an older build
 * reading the same home still finds. The setting is written before the
 * marker: a failure between the two repeats this at the next start, which
 * finds the setting already set.
 */
async function liftRetiredPreviewChoice(
  homeDir: string,
  configLoader: AppConfigWriter,
  {
    previewId,
    settingKey,
    absorbs = [],
    carries = true,
  }: RetiredPreviewSetting,
): Promise<LiftOutcome> {
  const store = featurePreviewStateStore(homeDir);
  const saved = store.read();
  const entry = saved[previewId];
  if (!entry) return 'unset';
  if (entry.migratedTo === settingKey) return 'already-lifted';
  const held = absorbs.some(
    (id) =>
      saved[id]?.enabled === false && saved[id]?.migratedTo !== settingKey,
  );
  const lift = entry.enabled === carries && !held;
  if (lift)
    await configLoader.mutateAppConfig((current) => {
      const update: Partial<AppConfig> = {};
      if (current[settingKey] === undefined) update[settingKey] = carries;
      return update;
    });
  for (const id of [previewId, ...absorbs])
    await store.mutate(id, (current) => {
      const found = current[id];
      if (found) current[id] = { ...found, migratedTo: settingKey };
      return current;
    });
  if (lift) return 'lifted';
  return entry.enabled === carries ? 'held' : 'unset';
}

/**
 * Settles one retired preview's saved choice once per home, for a graduation
 * that must not reverse a saved "off" (Wi-Fi connections, Installation
 * analytics, Provider failover, Orbit, Context compaction, Plugin updates).
 * `apply` receives the saved choice, or `undefined` when the home never saved
 * one. The entry is then marked `migratedTo: marker`, written as an off choice
 * when there was none, so a later start is never decided by the old choice
 * again. `apply` runs before the marker: a failure between the two repeats it
 * at the next start, so it must be safe to repeat.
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

/** A startup step beside the table: a graduation's own settle. */
interface RetiredPreviewStep {
  readonly previewId: string;
  run(): Promise<unknown>;
}

/**
 * The one startup lift: every {@link RETIRED_PREVIEW_SETTINGS} entry, then each
 * graduation step the runtime composes (Chat images from the host, Provider
 * failover). One that fails is reported and the rest still run; it repeats at
 * the next start. Returns each table entry's outcome.
 */
export async function liftRetiredPreviewChoices(
  homeDir: string,
  configLoader: AppConfigWriter,
  onFailure: (previewId: string, error: unknown) => void,
  steps: readonly RetiredPreviewStep[] = [],
): Promise<Record<string, LiftOutcome>> {
  const outcomes: Record<string, LiftOutcome> = {};
  for (const setting of RETIRED_PREVIEW_SETTINGS)
    await liftRetiredPreviewChoice(homeDir, configLoader, setting).then(
      (outcome) => {
        outcomes[setting.previewId] = outcome;
      },
      (error: unknown) => onFailure(setting.previewId, error),
    );
  for (const step of steps)
    await step
      .run()
      .catch((error: unknown) => onFailure(step.previewId, error));
  return outcomes;
}

/**
 * Provider failover graduated on 2026-12-21: the operator's own
 * `modelConnectionFallbacks` list is now its opt-in. The preview kept that
 * list unused while it was off, so a home without a saved "on" clears a saved
 * list once: graduating never starts sending requests to a fallback the
 * preview kept idle. A saved "on" keeps the list.
 */
export function settleRetiredFailoverChoice(
  homeDir: string,
  configLoader: AppConfigWriter,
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
 * Wi-Fi connections (`lan-listener`) graduated into `lanListenerEnabled`.
 * The preview kept the listener closed while it was off, so a home without a
 * saved "on" turns a saved `lanListenerEnabled: true` off once: graduating
 * never opens a listener the preview kept closed. A saved "on" keeps the
 * setting as it is. The runtime runs this before the listener may open.
 */
export function settleRetiredLanListenerChoice(
  homeDir: string,
  configLoader: AppConfigWriter,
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

/** The part of the app config a switch reads. */
type BooleanSettings = Partial<Pick<AppConfig, BooleanSettingKey>>;

interface SyncAppConfigSource {
  readAppConfigSync?(): BooleanSettings;
}

/**
 * One boolean setting that replaced a retired preview, read synchronously at
 * each use: the same `select` branch a consumer read from the preview's
 * selector. A key that is absent reads as its default (off unless `defaultOn`),
 * and a config that cannot be read selects off.
 */
export class BooleanSettingSwitch implements FeaturePreviewSelector {
  private known: boolean | undefined;
  private revision = 0;

  constructor(
    private readonly key: BooleanSettingKey,
    private readonly config: SyncAppConfigSource,
    private readonly defaultOn = false,
  ) {}

  enabled(): boolean {
    let value = false;
    try {
      value = this.read(this.config.readAppConfigSync?.());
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

  /** Record what a Settings save wrote, without reading the config again. */
  observeSaved(saved: BooleanSettings): void {
    this.observe(this.read(saved));
  }

  private read(config: BooleanSettings | undefined): boolean {
    const value = config?.[this.key];
    return this.defaultOn ? value !== false : value === true;
  }

  private observe(enabled: boolean): void {
    if (this.known === enabled) return;
    const first = this.known === undefined;
    this.known = enabled;
    if (!first) this.revision += 1;
  }
}

const switches = new WeakMap<
  object,
  Map<BooleanSettingKey, BooleanSettingSwitch>
>();

/** Settings that read as on while their key is absent. */
const DEFAULT_ON: ReadonlySet<BooleanSettingKey> = new Set(
  RETIRED_PREVIEW_SETTINGS.filter(({ carries }) => carries === false).map(
    ({ settingKey }) => settingKey,
  ),
);

/**
 * The one switch for `key` over this config source, so every consumer in a
 * runtime shares its generation, and a Settings save reaches all of them.
 */
export function booleanSettingSwitch(
  config: object & SyncAppConfigSource,
  key: BooleanSettingKey,
): BooleanSettingSwitch {
  let byKey = switches.get(config);
  if (!byKey) {
    byKey = new Map();
    switches.set(config, byKey);
  }
  let found = byKey.get(key);
  if (!found) {
    found = new BooleanSettingSwitch(key, config, DEFAULT_ON.has(key));
    byKey.set(key, found);
  }
  return found;
}

/** Tell every switch over this config source what a Settings save wrote. */
export function observeSavedSettings(
  config: object,
  saved: BooleanSettings,
): void {
  for (const found of switches.get(config)?.values() ?? [])
    found.observeSaved(saved);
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
 * The refusal a route answers (with 404, as the preview's own refusal was)
 * while the setting that replaced a retired preview is off: `setting_disabled`,
 * naming the setting and where the operator turns it on, in the shape
 * `apiErrorMessage` reads. `highlight` adds a Settings link that opens it.
 */
export function settingDisabledRefusal(
  settingKey: BooleanSettingKey,
  label: string,
  place: { section: string; view?: string; highlight?: string } = {
    section: 'Agent runs',
  },
) {
  return {
    success: false as const,
    error: `Turn on ${label} in Settings → ${place.section}.`,
    code: 'setting_disabled' as const,
    setting: settingKey,
    ...(place.view && place.highlight
      ? {
          settingsPath: `/settings?view=${place.view}&highlight=${place.highlight}`,
        }
      : {}),
  };
}

/** Thrown at a route boundary for {@link settingDisabledRefusal}. */
export class SettingDisabledError extends Error {
  readonly refusal: ReturnType<typeof settingDisabledRefusal>;
  constructor(...args: Parameters<typeof settingDisabledRefusal>) {
    const refusal = settingDisabledRefusal(...args);
    super(refusal.error);
    this.name = 'SettingDisabledError';
    this.refusal = refusal;
  }
}
