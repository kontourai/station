/**
 * "Reset Station settings" used to send `updateConfig({})` — an empty body
 * that the route sanitizes to an empty accepted set, so the confirm dialog
 * promised a factory reset and nothing was written. These assertions are
 * about the delta the button now sends: it must clear what is stored, and it
 * must never name a key the write path would refuse or misread.
 */

import {
  DEVICE_SETTINGS_REGISTRY,
  DIRECT_MANIPULATION_DEVICE_KEYS,
} from '@kontourai/station-contracts/device-settings';
import type { SettingProvenanceEntry } from '@kontourai/station-contracts/settings-registry';
import { describe, expect, test } from 'vitest';
import {
  buildDeviceResetPlan,
  buildStationResetPlan,
  RESETTABLE_STATION_SETTING_KEYS,
} from '../views/settings/station-reset';

function fileProvenance(
  ...keys: string[]
): Record<string, SettingProvenanceEntry> {
  return Object.fromEntries(keys.map((key) => [key, { source: 'file' }]));
}

describe('buildStationResetPlan', () => {
  test('clears a rendered, non-required key that holds a stored value', () => {
    const plan = buildStationResetPlan(
      fileProvenance('terminalShell', 'systemPrompt'),
    );

    expect(plan.delta).toEqual({ terminalShell: null, systemPrompt: null });
    expect(plan.keys).toEqual(['terminalShell', 'systemPrompt']);
    // The dialog names LABELS, not keys — a person reading the confirm has to
    // recognise the rows they are about to lose.
    expect(plan.labels).toEqual([
      'Terminal shell',
      "Instructions for Station's own agents",
    ]);
  });

  test('never names a key the write path would refuse or misread', () => {
    // Every excluded key claimed as stored: an inclusion bug would surface
    // here rather than as a 400 (required), a silent re-store (nullable), or
    // a route refusal (logLevel, firstRun).
    const plan = buildStationResetPlan(
      fileProvenance(
        'defaultModel',
        'invokeModel',
        'structureModel',
        'builtinAgentEngineConnectionId',
        'firstRun',
        'logLevel',
        'runtime',
        'terminalShell',
      ),
    );

    expect(Object.keys(plan.delta)).toEqual(['terminalShell']);
    for (const excluded of [
      'defaultModel',
      'invokeModel',
      'structureModel',
      'builtinAgentEngineConnectionId',
      'firstRun',
      'logLevel',
    ]) {
      expect(RESETTABLE_STATION_SETTING_KEYS).not.toContain(excluded);
      expect(plan.delta).not.toHaveProperty(excluded);
    }
  });

  test('withdraws outside permission without undoing an earlier opt-out', () => {
    const plan = buildStationResetPlan(
      fileProvenance('knowledgeStores', 'pastChatSearchDestination'),
    );
    expect(plan.delta).toEqual({ pastChatSearchDestination: null });
  });

  test('never clears usage telemetry, whose default is the permissive state', () => {
    // A stored `telemetryEnabled` is almost always `false` — the artifact of
    // someone opting out — and the registry default is `true`. Clearing it
    // would turn telemetry back on under the word "reset".
    const plan = buildStationResetPlan(
      fileProvenance('telemetryEnabled', 'telemetryTier', 'registryUrl'),
    );

    expect(plan.delta).toEqual({ registryUrl: null });
    expect(plan.delta).not.toHaveProperty('telemetryEnabled');
    expect(plan.delta).not.toHaveProperty('telemetryTier');
    const saved = {
      telemetryTier: { operator: 'off', kontour: 'off' },
      registryUrl: 'https://registry.test',
    };
    expect({ ...saved, ...plan.delta }.telemetryTier).toEqual({
      operator: 'off',
      kontour: 'off',
    });
    expect(RESETTABLE_STATION_SETTING_KEYS).not.toContain('telemetryEnabled');
    expect(plan.labels).not.toContain('Usage telemetry');
  });

  test('a default- or env-sourced value is not stored, so it is not cleared', () => {
    const plan = buildStationResetPlan({
      mcpUiHost: { source: 'default' },
      region: { source: 'env', envVar: 'AWS_REGION' },
    });

    expect(plan.keys).toEqual([]);
    expect(plan.delta).toEqual({});
    expect(plan.labels).toEqual([]);
  });

  test('a seeded system prompt, which the server reports as "default", is not cleared', () => {
    // Same predicate as the case above — this names the key the server-side
    // seed comparison exists for (src-server/domain/app-config-seed.ts).
    // `loadAppConfigFile` writes the factory prompt into app.json itself, so
    // before that comparison it arrived here as `source: 'file'`, was listed
    // in every reset plan, was cleared, and came straight back on the next
    // read — a plan that could never reach empty.
    const plan = buildStationResetPlan({
      systemPrompt: { source: 'default' },
      templateVariables: { source: 'default' },
      terminalShell: { source: 'file' },
    });

    expect(plan.delta).toEqual({ terminalShell: null });
    expect(plan.keys).not.toContain('systemPrompt');
    expect(plan.keys).not.toContain('templateVariables');
  });

  test('missing provenance yields an empty plan rather than a blanket clear', () => {
    expect(buildStationResetPlan(undefined).delta).toEqual({});
  });

  test('the candidate list covers the rows the page actually renders', () => {
    // Pinned literally, and this is the assertion #2182 turns on. The list is
    // derived from the settings CATALOG, which spans every card the page
    // draws; it used to be derived from one card's own key list, so moving a
    // row to a different card would have dropped it from the reset with
    // nothing red — the dialog names only the keys that are currently stored,
    // so a shorter list still reads as plausible. A literal expectation is
    // the only thing that can see that, because "derived" keeps reading as
    // derived while the thing it derives from shrinks.
    //
    // Order is catalog order, which moved when #2182 redistributed the rows
    // across six sections. That it is ALSO the order the page renders these
    // rows in is a separate claim, checked against the DOM in
    // `settings-catalog-completeness.test.tsx` — it is not something this
    // file can see. The ordered literal fixes the SET too, and the set is
    // what a reset depends on.
    expect([...RESETTABLE_STATION_SETTING_KEYS]).toEqual([
      // System. The Station name: clearing it (`null`) puts back the
      // computer's name, which is what every device shows when none is saved.
      'stationName',
      // System. #3851: the Automatic server download select SystemSection
      // renders; clearing it (`null`) restores `after-24h`.
      'serverUpdateDownloadPolicy',
      // Your own monitoring: destinations and credential references are Station settings.
      'otelTelemetryEndpoint',
      'otelTelemetryKeyRef',
      'productTelemetryEndpoint',
      'productTelemetryKeyRef',
      // Station host
      'terminalShell',
      // #3994: terminal history retention. A reset clears each to its
      // default: history on, <home>/terminal-journals (ended journals move
      // back there), 30 days, 16 MiB per terminal and 1024 MiB in total.
      'terminalHistoryEnabled',
      'terminalHistoryDirectory',
      'terminalHistoryMaxAgeDays',
      'terminalHistoryMaxTerminalMiB',
      'terminalHistoryMaxTotalMiB',
      'mcpUiHost',
      'pinnedLocalHost',
      'surfaceTrustFromVeritasEvidence',
      // #3386: conversations outside projects in Activity.
      'attachedSessionsOutsideProjects',
      'conversationRetention',
      'desktopNearbyDiscovery',
      'mobileDeviceHubUrl',
      // Clearing it falls back to ANDROID_HOME, then the default location.
      'androidSdkPath',
      // Clearing it falls back to JAVA_HOME, PATH, then Android Studio's Java.
      'javaHomePath',
      // Replaced retired Feature Previews; each off by default.
      'dynamicRoutePublications',
      'localV1Gateway',
      'memberPasskeys',
      'storageSizeSamples',
      // Sources
      'registryUrl',
      'disableDefaultSkillRegistries',
      'distributionProfile',
      // Permissions
      'defaultApprovalMode',
      'approvalGuardian',
      'chatServerLogApproval',
      'stationDefaultTools',
      // Agent runs, which opens with this one.
      'keepAwakeWhileAgentsWork',
      'region',
      'systemPrompt',
      'templateVariables',
      'defaultWorkspaceIsolation',
      // #4389: where chats without a project run (private folder or home).
      'noProjectChatFolder',
      'workspaceCheckpoints',
      // #3188: resume a usage-limit stop at the provider's reset.
      'usageLimitAutoResume',
      'claudeArtifactsEnabled',
      'chatHostImages',
      // Replaced retired Feature Previews; each off by default.
      'continueUnattendedAfterRestart',
      'coordinatorChat',
      'projectSchedules',
      'githubAutomationObservations',
      'githubAutomationTasks',
      'isolatedGitHubRepairs',
      'pullRequestAgentFeedback',
      'taskTrackerFollowUps',
      'reviewGuidesEnabled',
      'reviewGuideModel',
      'reviewGuideInstructions',
      'codexBoundTools',
      'durableStationAgent',
      'peerDelegationRecovery',
      'fleetConsumerProbes',
      'pluginToolGateway',
      // Chat
      'defaultChatFontSize',
      'titleModel',
      'promptSuggestions',
      // Pairing: restore the Station's default-off LAN publication choice.
      'lanDiscoveryEnabled',
      'trustedConsentOrigin',
      // Reset withdraws permission to send chats to an outside provider.
      'pastChatSearchDestination',
      // Private memory: clearing it stops collecting and the brief; saved
      // memories stay on disk.
      'privateMemory',
    ]);
  });
});

/**
 * Epic #2144 slice 6 item F. "Restore device defaults" must name exactly
 * what it will change: a plan that over-reports would promise to undo
 * choices nobody made, and one that includes a direct-manipulation key
 * would rearrange the window out from under the person who pressed it.
 */
describe('buildDeviceResetPlan', () => {
  /** The resolved snapshot a pristine device store hands out. */
  function pristine(): Record<string, unknown> {
    return Object.fromEntries(
      DEVICE_SETTINGS_REGISTRY.map((definition) => [
        definition.key as string,
        definition.defaultValue,
      ]),
    );
  }

  /** Some value this key cannot already hold, whatever its shape. */
  function nonDefaultValue(value: unknown): unknown {
    if (typeof value === 'boolean') return !value;
    if (typeof value === 'number') return value + 7;
    if (typeof value === 'string') return `${value}-moved`;
    if (Array.isArray(value)) return [...value, 'moved'];
    if (value && typeof value === 'object')
      return { ...(value as object), movedByTheUser: true };
    return 'moved';
  }

  test('a pristine device has nothing to restore', () => {
    const plan = buildDeviceResetPlan(pristine() as never);
    expect(plan.keys).toEqual([]);
    expect(plan.labels).toEqual([]);
  });

  test('lists exactly the changed preferences, by their registry labels', () => {
    const plan = buildDeviceResetPlan({
      ...pristine(),
      theme: 'light',
      chatFontSize: 20,
    } as never);
    expect(plan.keys).toEqual(['theme', 'chatFontSize']);
    expect(plan.labels).toEqual(['Theme', 'Chat font size']);
  });

  test('a composite counts as changed by value, not by identity', () => {
    // Every snapshot is a fresh object, so an identity comparison would
    // report `featureSettings` as changed on every device, always.
    const untouched = buildDeviceResetPlan({
      ...pristine(),
      featureSettings: { ...(pristine().featureSettings as object) },
    } as never);
    expect(untouched.keys).not.toContain('featureSettings');

    const changed = buildDeviceResetPlan({
      ...pristine(),
      featureSettings: {
        ...(pristine().featureSettings as object),
        smoothReveal: true,
      },
    } as never);
    expect(changed.keys).toContain('featureSettings');
  });

  test('a direct-manipulation key that differs is neither listed nor restored', () => {
    // EVERY excluded key differs here, derived from the list itself so a new
    // member is covered the day it is added. Hand-picking four left six
    // pristine, and a candidate list that had gained `firstRunProgress`
    // stayed green because the fixture never moved it (round 2 AC6(b),
    // round 3 F3).
    const touchedEverything: Record<string, unknown> = {
      ...pristine(),
      ...Object.fromEntries(
        DIRECT_MANIPULATION_DEVICE_KEYS.map((key) => [
          key as string,
          nonDefaultValue(pristine()[key as string]),
        ]),
      ),
      theme: 'light',
    };
    const plan = buildDeviceResetPlan(touchedEverything as never);

    // The fixture's own power: all ten genuinely differ, so admitting any
    // one of them reddens this equality.
    for (const key of DIRECT_MANIPULATION_DEVICE_KEYS) {
      expect(touchedEverything[key as string]).not.toEqual(
        pristine()[key as string],
      );
    }
    expect(plan.keys).toEqual(['theme']);
    expect(plan.labels).toEqual(['Theme']);
  });

  test('an absent key reads as its default rather than as a change', () => {
    // The live store folds defaults in, so `undefined` only appears for a
    // partial snapshot; reporting it as stored would promise to restore
    // something that was never set.
    expect(buildDeviceResetPlan({}).keys).toEqual([]);
    expect(buildDeviceResetPlan(undefined).keys).toEqual([]);
  });
});
