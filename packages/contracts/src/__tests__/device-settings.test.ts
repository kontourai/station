import { ACCOUNT_PREFERENCE_KEYS } from '../account-preferences.js';
/**
 * Registry-completeness tests for `device-settings.ts`
 * (docs/design/settings-architecture.md §3 "S3. Device", §6 slice 2). The
 * module itself carries a compile-time completeness assertion
 * (`_assertRegistryCoversDeviceSettings`) — these are the runtime
 * companions, mirroring `settings-registry.test.ts`'s shape for
 * `APP_SETTINGS_REGISTRY`.
 */

import { describe, expect, test } from 'vitest';
import {
  DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
  DEFAULT_REGION_ARRANGEMENT_RECORD,
  DEVICE_SETTINGS_PRIOR_KEYS,
  DEVICE_SETTINGS_REGISTRY,
  DIRECT_MANIPULATION_DEVICE_KEYS,
  extractPriorDeviceSettingsRoot,
  FONT_CHOICE_PATTERN,
  INBOX_SECTION_IDS,
  PREFERENCE_DEVICE_KEYS,
  TEXT_SIZE_DEFAULT,
  TEXT_SIZE_MAX,
  TEXT_SIZE_MIN,
  TEXT_SIZE_STEPS,
} from '../device-settings.js';

describe('DEVICE_SETTINGS_REGISTRY completeness', () => {
  test('the pin shelf precedes work shelves in the default Inbox order', () => {
    expect(INBOX_SECTION_IDS[0]).toBe('pinned');
  });

  test('registry keys are unique', () => {
    const keys = DEVICE_SETTINGS_REGISTRY.map((definition) => definition.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('portable choices declare account scope and hardware/geometry stay device scoped', () => {
    for (const definition of DEVICE_SETTINGS_REGISTRY) {
      expect(definition.scope).toBe(
        ACCOUNT_PREFERENCE_KEYS.some((key) => key === definition.key)
          ? 'account'
          : 'device',
      );
    }
  });

  test('text size and the two fonts are per device, never portable to an account', () => {
    for (const key of ['textSize', 'interfaceFont', 'codeFont'] as const) {
      expect(ACCOUNT_PREFERENCE_KEYS).not.toContain(key);
      expect(
        DEVICE_SETTINGS_REGISTRY.find((definition) => definition.key === key)
          ?.scope,
      ).toBe('device');
      // Chosen in a form, so "Restore device defaults" restores them.
      expect(PREFERENCE_DEVICE_KEYS).toContain(key);
    }
  });

  test('text size is a whole percent in range and every step the page offers is valid', () => {
    const size = DEVICE_SETTINGS_REGISTRY.find(
      (definition) => definition.key === 'textSize',
    );
    expect(size?.descriptor).toEqual({
      kind: 'number',
      integer: true,
      min: TEXT_SIZE_MIN,
      max: TEXT_SIZE_MAX,
    });
    expect(TEXT_SIZE_MIN).toBeLessThan(TEXT_SIZE_DEFAULT);
    expect(TEXT_SIZE_MAX).toBeGreaterThan(TEXT_SIZE_DEFAULT);
    for (const step of TEXT_SIZE_STEPS) {
      expect(Number.isInteger(step)).toBe(true);
      expect(step).toBeGreaterThanOrEqual(TEXT_SIZE_MIN);
      expect(step).toBeLessThanOrEqual(TEXT_SIZE_MAX);
    }
  });

  test('a font choice is a preset id or custom: and a bounded name', () => {
    const pattern = new RegExp(FONT_CHOICE_PATTERN);
    for (const ok of [
      'default',
      'system',
      'serif',
      'custom:Fira Code',
      `custom:${'A'.repeat(64)}`,
    ])
      expect(pattern.test(ok), ok).toBe(true);
    for (const bad of [
      '',
      'custom:',
      `custom:${'A'.repeat(65)}`,
      'custom:a\nb',
      'Fira Code',
      'x',
    ])
      expect(pattern.test(bad), JSON.stringify(bad)).toBe(false);
    for (const key of ['interfaceFont', 'codeFont']) {
      const definition = DEVICE_SETTINGS_REGISTRY.find(
        (entry) => entry.key === key,
      );
      expect(definition?.descriptor).toEqual({
        kind: 'string',
        pattern: FONT_CHOICE_PATTERN,
      });
      expect(definition?.defaultValue).toBe('default');
    }
  });

  test('priorStorageKey values are non-empty, and unique unless every sharer declares priorRead', () => {
    for (const key of DEVICE_SETTINGS_PRIOR_KEYS) {
      expect(typeof key).toBe('string');
      expect(key.length).toBeGreaterThan(0);
    }
    const byKey = new Map<
      string,
      (typeof DEVICE_SETTINGS_REGISTRY)[number][]
    >();
    for (const definition of DEVICE_SETTINGS_REGISTRY) {
      // station#settings-revamp slice 4: entries with no prior key at all
      // (never persisted pre-unification) have nothing to check here — see
      // the dedicated 'entries with no priorStorageKey' describe block
      // below.
      const priorKey = definition.priorStorageKey;
      if (priorKey === undefined) continue;
      const group = byKey.get(priorKey) ?? [];
      group.push(definition);
      byKey.set(priorKey, group);
    }
    for (const [key, group] of byKey) {
      if (group.length === 1) continue;
      // station#settings-revamp slice 3 (#1359 convergence): a shared
      // prior key is only legitimate when every sharer declares an
      // explicit `priorRead` extractor.
      for (const definition of group) {
        expect(
          definition.priorRead,
          `${String(definition.key)} shares prior key "${key}" without a priorRead hook`,
        ).toBeTypeOf('function');
      }
    }
  });

  describe('entries with no priorStorageKey (station#settings-revamp slice 4: priorStorageKey is optional for a setting that was never persisted pre-unification)', () => {
    test('settings without pre-unification keys declare neither priorStorageKey nor priorRead', () => {
      const byKey = new Map(
        DEVICE_SETTINGS_REGISTRY.map((definition) => [
          definition.key,
          definition,
        ]),
      );
      for (const key of [
        'chatShowReasoning',
        'chatShowToolDetails',
        'chatFontSize',
        'dockSlotPlacement',
        'hapticsEnabled',
        // station#3314 — new sections state; never persisted pre-unification.
        'sidebarSections',
        // station#4525 — the chat dock's remembered project binding; never
        // persisted pre-unification (it did not previously exist).
        'chatDockProjectSlug',
        // #928 D — the per-device region arrangement; no record existed
        // before it.
        'regionArrangement',
      ] as const) {
        const definition = byKey.get(key);
        expect(definition, `${key} must be registered`).toBeDefined();
        expect(definition!.priorStorageKey).toBeUndefined();
        expect(definition!.priorRead).toBeUndefined();
      }
    });

    test('DEVICE_SETTINGS_PRIOR_KEYS omits no-prior-key entries rather than contributing undefined', () => {
      expect(DEVICE_SETTINGS_PRIOR_KEYS).not.toContain(undefined);
      expect(DEVICE_SETTINGS_PRIOR_KEYS.length).toBe(
        DEVICE_SETTINGS_REGISTRY.filter(
          (definition) => definition.priorStorageKey !== undefined,
        ).length,
      );
    });
  });

  // Pins the exact pre-unification localStorage keys this registry
  // replaces (docs/design/settings-architecture.md §6 slice 2) — a drift
  // here would silently break the store's one-time migration for real
  // users' existing browsers.
  test('priorStorageKey values match the documented pre-unification keys exactly', () => {
    const byKey = new Map(
      DEVICE_SETTINGS_REGISTRY.map((definition) => [
        definition.key,
        definition.priorStorageKey,
      ]),
    );
    expect(byKey.get('theme')).toBe('theme');
    expect(byKey.get('accentColor')).toBe('station-accent-color');
    expect(byKey.get('featureSettings')).toBe('station-feature-settings');
    expect(byKey.get('sttProvider')).toBe('station-stt-provider');
    expect(byKey.get('ttsProvider')).toBe('station-tts-provider');
    expect(byKey.get('chatDockAutoHide')).toBe('chatDockAutoHide');
    expect(byKey.get('diffStyle')).toBe('station.diff.style');
    expect(byKey.get('diffWrap')).toBe('station.diff.wrap');
    expect(byKey.get('inboxOpen')).toBe('station.inbox.open');
    expect(byKey.get('inboxSections')).toBe('station.inbox.sections');
    expect(byKey.get('projectSidebarCollapsed')).toBe(
      'station-sidebar-collapsed',
    );
    expect(byKey.get('onboardingSetupDismissed')).toBe(
      'station:onboarding-setup-dismissed',
    );
    // #1359 convergence (station#settings-revamp slice 3): both share the
    // single root #1359 shipped for keyboard-shortcut/model-picker prefs.
    expect(byKey.get('shortcutOverrides')).toBe('station.device-settings');
    expect(byKey.get('modelPickerPreferences')).toBe('station.device-settings');
  });

  test('registers the documented DeviceSettings fields', () => {
    const keys = DEVICE_SETTINGS_REGISTRY.map(
      (definition) => definition.key as string,
    ).sort();
    expect(keys).toEqual(
      [
        'theme',
        'accentColor',
        'featureSettings',
        'sttProvider',
        'ttsProvider',
        'chatDockAutoHide',
        'chatDockHeight',
        'chatDockWidth',
        'chatInboxWidth',

        'diffStyle',
        'diffWrap',
        'inboxScope',
        'inboxStatus',
        'inboxOpen',
        'inboxSections',
        'chatRowDetails',
        'chatDetailsCollapsed',
        'projectSidebarCollapsed',
        'projectSidebarWidth',
        'deviceFoldBentView',
        'deviceFoldTurnToFit',
        'onboardingSetupDismissed',
        'skillShortcuts',
        'shortcutOverrides',
        'modelPickerPreferences',
        // station#settings-revamp slice 4:
        'chatShowReasoning',
        'chatShowToolDetails',
        'showEstimatedCosts',
        'replySignature',
        'chatFontSize',
        'dockSlotPlacement',
        // station#1954:
        'hapticsEnabled',
        'showReleaseNotesAfterUpdate',
        'openLastStationOnLaunch',
        // station#2652 — guided first-run progress on this device.
        'firstRunProgress',
        // station#3314 — sidebar Open chats/Drafts collapse + removal.
        'sidebarSections',
        // station#3313 — Developer tools are enabled per device; the
        // surface-visibility flags read this to decide whether the
        // Developer and Monitoring surfaces are advertised at all.
        'developerToolsEnabled',
        'experimentalFlowEnabled',
        'accountDisplay',
        'experimentalAccountEnabled',
        'experimentalReadinessEnabled',
        'experimentalTrustEnabled',
        // Station routes preview (docs/design/station-routes.md).
        'experimentalStationRoutesEnabled',
        'experimentalStationUpdatesEnabled',
        'experimentalSheetGesturesEnabled',
        'experimentalInboxRowActionsEnabled',
        'experimentalLinkedPullRequestsEnabled',
        // station#4525 — the chat dock's remembered project binding.
        'chatDockProjectSlug',
        // #928 D — which surface occupies which region on this device.
        'regionArrangement',
        // #2144 slice 6 — whether deleting a conversation asks first.
        'confirmConversationDelete',
        // #3051 — the Coding layout's panels, per session.
        'layoutPanels',
        'chatReturnBehavior',
        // #4377 — assistant answer width, synced per account.
        'chatAnswerWidth',
        // Named color themes (docs/decisions/user-color-themes.md).
        'colorTheme',
        'colorThemeFlavor',
        'colorThemeAccent',
        // #4692 — density and motion, synced per account.
        'density',
        'motion',
        // Opt-in page and component transitions, synced per account.
        'motionTransitions',
        // Text size and the two fonts, per device only.
        'textSize',
        'interfaceFont',
        'codeFont',
        // #3994 — terminal screen reader mode, off by default.
        'terminalScreenReader',
      ].sort(),
    );
  });

  test('defaultValue matches the confirmed code-level absent-value behavior', () => {
    const byKey = new Map(
      DEVICE_SETTINGS_REGISTRY.map((definition) => [
        definition.key,
        definition.defaultValue,
      ]),
    );
    // #4407: no saved mode follows the device.
    expect(byKey.get('theme')).toBe('system');
    expect(byKey.get('accentColor')).toBeNull();
    // `station` is today's look: an absent selection changes nothing.
    expect(byKey.get('colorTheme')).toBe('station');
    expect(byKey.get('colorThemeFlavor')).toBeNull();
    expect(byKey.get('colorThemeAccent')).toBeNull();
    // #4692: Comfortable (13px) is the default; motion follows the device.
    expect(byKey.get('density')).toBe('comfortable');
    expect(byKey.get('motion')).toBe('system');
    // Transitions are opt-in: an existing install animates exactly as before.
    expect(byKey.get('motionTransitions')).toBe(false);
    // 100% and Station's own fonts change nothing about an existing install.
    expect(byKey.get('textSize')).toBe(100);
    expect(byKey.get('interfaceFont')).toBe('default');
    expect(byKey.get('codeFont')).toBe('default');
    expect(byKey.get('hapticsEnabled')).toBe(true);
    expect(byKey.get('terminalScreenReader')).toBe(false);
    expect(byKey.get('featureSettings')).toEqual({
      ttsReadbackEnabled: false,
      pushNotificationsEnabled: false,
      voiceS2SEnabled: false,
      mobilePairingEnabled: false,
      notificationSounds: DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
    });
    expect(byKey.get('sttProvider')).toBe('webspeech');
    expect(byKey.get('ttsProvider')).toBe('webspeech');
    expect(byKey.get('chatDockAutoHide')).toBe(false);
    expect(byKey.get('chatDockHeight')).toBe(320);
    expect(byKey.get('chatDockWidth')).toBe(400);
    expect(byKey.get('diffStyle')).toBe('unified');
    expect(byKey.get('diffWrap')).toBe(false);
    expect(byKey.get('inboxOpen')).toBe(true);
    expect(byKey.get('inboxSections')).toEqual({
      snoozed: false,
      earlier: false,
    });
    expect(byKey.get('sidebarSections')).toEqual({
      openChatsCollapsed: false,
      openChatsHidden: false,
      draftsCollapsed: false,
      draftsHidden: false,
    });
    expect(byKey.get('projectSidebarCollapsed')).toBe(false);
    expect(byKey.get('deviceFoldBentView')).toBe(false);
    expect(byKey.get('deviceFoldTurnToFit')).toBe(false);
    expect(byKey.get('onboardingSetupDismissed')).toBe(false);
    expect(byKey.get('shortcutOverrides')).toEqual({});
    expect(byKey.get('modelPickerPreferences')).toEqual({
      favorites: [],
      recents: [],
      hidden: [],
      order: [],
    });
    // station#settings-revamp slice 4 — confirmed against the pre-slice-4
    // useChatDockState.ts (`useState(true)` for both toggles) and
    // navigation-store.ts (`fontSize: null` absent, `dockMode: 'bottom'`
    // fallback).
    expect(byKey.get('chatShowReasoning')).toBe(true);
    expect(byKey.get('chatShowToolDetails')).toBe(true);
    expect(byKey.get('chatFontSize')).toBeNull();
    expect(byKey.get('dockSlotPlacement')).toBe('bottom');
    expect(byKey.get('chatDockProjectSlug')).toBeNull();
    // #928 D — the serialized twin of the UI's DEFAULT_DEVICE_REGION_ARRANGEMENT
    // (pinned equal in src-ui's region-arrangement-record.test.ts).
    expect(byKey.get('regionArrangement')).toBe(
      DEFAULT_REGION_ARRANGEMENT_RECORD,
    );
    expect(DEFAULT_REGION_ARRANGEMENT_RECORD).toEqual({
      version: 1,
      regions: {
        main: {
          visible: true,
          size: 0,
          occupant: { kind: 'surface', id: 'home' },
          maximized: false,
        },
        left: { visible: false, size: 400, occupant: null, maximized: false },
        right: { visible: false, size: 400, occupant: null, maximized: false },
        bottom: {
          visible: false,
          size: 320,
          occupant: { kind: 'surface', id: 'chat' },
          maximized: false,
        },
      },
    });
  });

  test('priorRead extracts shortcutOverrides and modelPickerPreferences from the shared #1359 root', () => {
    const root = {
      shortcuts: {
        bindings: { 'app.settings': { key: 's', modifiers: ['cmd'] } },
      },
      modelPicker: { favorites: ['provider\u001fmodel'] },
    };
    const values = extractPriorDeviceSettingsRoot(root);
    expect(values.shortcutOverrides).toEqual({
      'app.settings': { key: 's', modifiers: ['cmd'] },
    });
    expect(values.modelPickerPreferences).toEqual({
      favorites: ['provider\u001fmodel'],
      recents: [],
      hidden: [],
      order: [],
    });
  });

  test('priorRead is undefined for a field absent from the shared root, and extraction is total for a missing/malformed root', () => {
    expect(extractPriorDeviceSettingsRoot({})).toEqual({});
    expect(extractPriorDeviceSettingsRoot(null)).toEqual({});
    expect(extractPriorDeviceSettingsRoot('not an object')).toEqual({});
  });
});

/**
 * `help` shape (epic #2144 slice 2). The compiler already guarantees the
 * field EXISTS on every descriptor — `defineSetting`/`defineDeviceSetting`
 * are generic over the definition interface, so a registration without one
 * does not typecheck. These are the properties a type cannot state: that the
 * sentence is a sentence, that it is short enough to sit beside a control,
 * and that it is not the label wearing a period. The last one is the whole
 * point of the field: a "help" string that restates its label is the class of
 * copy this slice exists to replace, and nothing but an assertion catches it.
 */
describe('DEVICE_SETTINGS_REGISTRY help copy', () => {
  test('every help value is one trimmed sentence ending in a period', () => {
    for (const definition of DEVICE_SETTINGS_REGISTRY) {
      const help = definition.help;
      expect(help, definition.key as string).toBe(help.trim());
      expect(help.length, definition.key as string).toBeGreaterThan(0);
      expect(help.endsWith('.'), `${definition.key as string}: ${help}`).toBe(
        true,
      );
      // One sentence: no interior terminator, and no second sentence started
      // after one. `. ` also catches an abbreviation mid-string, which is
      // what we want here — this copy should not need one.
      expect(
        help.slice(0, -1),
        `${definition.key as string}: more than one sentence`,
      ).not.toMatch(/[.!?]/);
    }
  });

  test('every help value fits beside a control', () => {
    for (const definition of DEVICE_SETTINGS_REGISTRY) {
      expect(
        definition.help.length,
        `${definition.key as string}: ${definition.help}`,
      ).toBeLessThanOrEqual(160);
    }
  });

  test('no help value is its own label restated', () => {
    const flatten = (value: string) =>
      value
        .toLowerCase()
        .replace(/[.]+$/, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    for (const definition of DEVICE_SETTINGS_REGISTRY) {
      expect(flatten(definition.help), definition.key as string).not.toBe(
        flatten(definition.label),
      );
    }
  });
});

/**
 * Epic #2144 slice 6 item F. "Restore device defaults" restores the settings
 * somebody CHOSE and leaves the residue of using the app alone. That split
 * is only trustworthy if it is total: a device setting in neither list would
 * be silently un-restorable (or silently restored) with nothing saying so.
 */
describe('device setting classification', () => {
  const registered = DEVICE_SETTINGS_REGISTRY.map(
    (definition) => definition.key as string,
  );

  test('every registered device setting is classified exactly once', () => {
    const classified = [
      ...DIRECT_MANIPULATION_DEVICE_KEYS,
      ...PREFERENCE_DEVICE_KEYS,
    ] as readonly string[];
    const unclassified = registered.filter((key) => !classified.includes(key));
    expect(
      unclassified,
      `Unclassified device setting(s): ${unclassified.join(', ')}. Add each to DIRECT_MANIPULATION_DEVICE_KEYS (a record of direct manipulation) or PREFERENCE_DEVICE_KEYS (something somebody chose).`,
    ).toEqual([]);
    // The other direction: a list naming a key the registry no longer has.
    expect(classified.filter((key) => !registered.includes(key))).toEqual([]);
    // And no key in both, which would make "excluded" and "restored" true at
    // once for the same setting.
    expect(classified).toHaveLength(new Set(classified).size);
    expect(classified).toHaveLength(registered.length);
  });

  test('every preference key has a registry default to restore it to', () => {
    const byKey = new Map(
      DEVICE_SETTINGS_REGISTRY.map((definition) => [
        definition.key as string,
        definition,
      ]),
    );
    for (const key of PREFERENCE_DEVICE_KEYS) {
      expect(byKey.get(key), key).toBeDefined();
      // `undefined` would mean "no factory value" — a reset could not say
      // what it restored. `null` IS a value (accentColor, chatFontSize).
      expect(byKey.get(key)!.defaultValue, key).not.toBeUndefined();
    }
  });
});
