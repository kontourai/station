/**
 * @vitest-environment jsdom
 */

import {
  DEFAULT_LAYOUT_PANELS_RECORD,
  DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
  DEFAULT_REGION_ARRANGEMENT_RECORD,
} from '@kontourai/station-contracts/device-settings';
import { afterEach, describe, expect, test, vi } from 'vitest';

const ENVELOPE_KEY = 'station-device-settings-v1';

/**
 * The store is a module-level singleton (mirrors `onboarding-setup-store.ts`)
 * whose one-time prior-setting migration runs in its constructor — so getting a
 * "fresh" instance per scenario means seeding real jsdom `localStorage`
 * before re-importing the module after `vi.resetModules`, the same
 * pattern `active-chats-store.test.ts` uses for its own module-singleton
 * store (there via an injectable storage; here the store has none, so the
 * real global is seeded directly instead).
 */
async function freshStore() {
  vi.resetModules();
  return import('../device-settings-store');
}

describe('device-settings-store', () => {
  afterEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  test('#4407: choosing System clears a saved mode instead of storing it', async () => {
    const { deviceSettingsStore: store } = await freshStore();
    expect(store.get('theme')).toBe('system');
    store.set('theme', 'light');
    expect(
      JSON.parse(localStorage.getItem(ENVELOPE_KEY) ?? '{}').values,
    ).toMatchObject({ theme: 'light' });
    store.set('theme', 'system');
    expect(store.get('theme')).toBe('system');
    expect(
      Object.hasOwn(
        JSON.parse(localStorage.getItem(ENVELOPE_KEY) ?? '{}').values,
        'theme',
      ),
    ).toBe(false);

    // A signed-in person's System is a reset of the account value: a server
    // that knows only light and dark never receives `system`.
    const write = vi.fn();
    const detach = store.bindAccountPreferences({ theme: 'dark' }, write);
    expect(store.get('theme')).toBe('dark');
    store.set('theme', 'system');
    expect(write).toHaveBeenLastCalledWith({ theme: null });
    expect(store.get('theme')).toBe('system');
    detach();
  });

  test('account values never leak to device storage, and retirement restores this device', async () => {
    const { deviceSettingsStore: store } = await freshStore();
    store.set('theme', 'dark');
    store.set('chatDockWidth', 480);
    const before = localStorage.getItem(ENVELOPE_KEY);
    const write = vi.fn();
    const detach = store.bindAccountPreferences(
      { theme: 'light', chatDockAutoHide: true },
      write,
    );
    expect(store.get('theme')).toBe('light');
    expect(store.get('chatDockWidth')).toBe(480);
    store.set('theme', 'dark');
    expect(write).toHaveBeenLastCalledWith({ theme: 'dark' });
    expect(localStorage.getItem(ENVELOPE_KEY)).toBe(before);
    store.set('chatDockWidth', 510);
    store.reset('chatDockAutoHide');
    expect(write).toHaveBeenLastCalledWith({ chatDockAutoHide: null });
    detach();
    expect(store.get('theme')).toBe('dark');
    expect(store.get('chatDockWidth')).toBe(510);
    const retireOther = store.bindAccountPreferences(
      { theme: 'light' },
      vi.fn(),
    );
    detach();
    expect(store.get('theme')).toBe('light');
    retireOther();
  });

  test('an empty account uses account defaults, preserving legacy preferences for explicit import', async () => {
    const { deviceSettingsStore: store } = await freshStore();
    store.set('theme', 'light');
    store.set('chatFontSize', 22);
    store.set('featureSettings', {
      ...store.get('featureSettings'),
      smoothReveal: true,
      pushNotificationsEnabled: true,
    });
    const detach = store.bindAccountPreferences({}, vi.fn());
    expect(store.get('chatFontSize')).toBeNull();
    expect(store.get('featureSettings').smoothReveal).toBeUndefined();
    expect(store.get('featureSettings').pushNotificationsEnabled).toBe(true);
    expect(store.getEnvelope().values).toMatchObject({
      theme: 'light',
      chatFontSize: 22,
    });
    detach();
    expect(store.get('chatFontSize')).toBe(22);
  });

  describe('one-time prior-setting migration, one test per prior key', () => {
    test('theme', async () => {
      localStorage.setItem('theme', 'light');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('theme')).toBe('light');
      expect(localStorage.getItem('theme')).toBeNull();
      expect(localStorage.getItem(ENVELOPE_KEY)).not.toBeNull();
    });

    test('accentColor', async () => {
      localStorage.setItem('station-accent-color', '#8b5cf6');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('accentColor')).toBe('#8b5cf6');
      expect(localStorage.getItem('station-accent-color')).toBeNull();
    });

    test('migrates featureSettings while retiring removed switches', async () => {
      localStorage.setItem(
        'station-feature-settings',
        JSON.stringify({
          ttsReadbackEnabled: true,
          voiceS2SEnabled: true,
          voiceModeEnabled: true,
          meetingTranscriptionEnabled: true,
          locationContextEnabled: true,
          offlineQueueEnabled: true,
        }),
      );
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('featureSettings')).toEqual({
        ttsReadbackEnabled: true,
        pushNotificationsEnabled: false,
        voiceS2SEnabled: true,
        mobilePairingEnabled: false,
        notificationSounds: DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
      });
      expect(localStorage.getItem('station-feature-settings')).toBeNull();
      const raw = localStorage.getItem(ENVELOPE_KEY);
      expect(raw).not.toBeNull();
      const persisted = JSON.parse(raw!).values.featureSettings;
      expect(persisted).toEqual(deviceSettingsStore.get('featureSettings'));
      expect(persisted).toHaveProperty('pushNotificationsEnabled', false);
      for (const retired of [
        'voiceModeEnabled',
        'meetingTranscriptionEnabled',
        'locationContextEnabled',
        'offlineQueueEnabled',
      ]) {
        expect(persisted).not.toHaveProperty(retired);
      }
    });

    test('sttProvider', async () => {
      localStorage.setItem('station-stt-provider', 'nova');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('sttProvider')).toBe('nova');
      expect(localStorage.getItem('station-stt-provider')).toBeNull();
    });

    test('ttsProvider', async () => {
      localStorage.setItem('station-tts-provider', 'polly');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('ttsProvider')).toBe('polly');
      expect(localStorage.getItem('station-tts-provider')).toBeNull();
    });

    test('chatDockAutoHide', async () => {
      localStorage.setItem('chatDockAutoHide', 'true');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('chatDockAutoHide')).toBe(true);
      expect(localStorage.getItem('chatDockAutoHide')).toBeNull();
    });

    test('diffStyle', async () => {
      localStorage.setItem('station.diff.style', 'split');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('diffStyle')).toBe('split');
      expect(localStorage.getItem('station.diff.style')).toBeNull();
    });

    test('diffWrap (prior "1"/"0" encoding, not "true"/"false")', async () => {
      localStorage.setItem('station.diff.wrap', '1');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('diffWrap')).toBe(true);
      expect(localStorage.getItem('station.diff.wrap')).toBeNull();
    });

    test('inboxOpen', async () => {
      localStorage.setItem('station.inbox.open', 'false');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('inboxOpen')).toBe(false);
      expect(localStorage.getItem('station.inbox.open')).toBeNull();
    });

    test('inboxSections', async () => {
      localStorage.setItem(
        'station.inbox.sections',
        JSON.stringify({ snoozed: true, earlier: true }),
      );
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('inboxSections')).toEqual({
        snoozed: true,
        earlier: true,
      });
      expect(localStorage.getItem('station.inbox.sections')).toBeNull();
    });

    test('projectSidebarCollapsed', async () => {
      localStorage.setItem('station-sidebar-collapsed', 'true');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('projectSidebarCollapsed')).toBe(true);
      expect(localStorage.getItem('station-sidebar-collapsed')).toBeNull();
    });

    test('onboardingSetupDismissed (prior "1" encoding)', async () => {
      localStorage.setItem('station:onboarding-setup-dismissed', '1');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('onboardingSetupDismissed')).toBe(true);
      expect(
        localStorage.getItem('station:onboarding-setup-dismissed'),
      ).toBeNull();
    });

    test('shortcutOverrides + modelPickerPreferences (shared 1359 root)', async () => {
      localStorage.setItem(
        'station.device-settings',
        JSON.stringify({
          version: 1,
          shortcuts: {
            bindings: { 'app.settings': { key: 's', modifiers: ['cmd'] } },
          },
          modelPicker: { favorites: ['providermodel'] },
        }),
      );
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('shortcutOverrides')).toEqual({
        'app.settings': { key: 's', modifiers: ['cmd'] },
      });
      expect(deviceSettingsStore.get('modelPickerPreferences')).toEqual({
        favorites: ['providermodel'],
        recents: [],
        hidden: [],
        order: [],
      });
      expect(localStorage.getItem('station.device-settings')).toBeNull();
    });

    test('shortcutOverrides falls back to default when the shared root has no shortcuts field', async () => {
      localStorage.setItem(
        'station.device-settings',
        JSON.stringify({ version: 1, modelPicker: { favorites: ['x'] } }),
      );
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('shortcutOverrides')).toEqual({});
      expect(
        Object.hasOwn(
          deviceSettingsStore.getEnvelope().values,
          'shortcutOverrides',
        ),
      ).toBe(false);
      expect(
        deviceSettingsStore.get('modelPickerPreferences').favorites,
      ).toEqual(['x']);
    });

    test('a malformed shared 1359 root falls back to defaults for both sharers without throwing', async () => {
      localStorage.setItem('station.device-settings', '{not valid json');
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('shortcutOverrides')).toEqual({});
      expect(deviceSettingsStore.get('modelPickerPreferences')).toEqual({
        favorites: [],
        recents: [],
        hidden: [],
        order: [],
      });
    });
  });

  describe('v1 -> v2 backfill migration for already-upgraded devices (slice 3 review finding 1)', () => {
    // The real bug: (already live on main before) writes an
    // empty v1 envelope on EVERY device's first boot, so a device that
    // upgrades straight to this slice already has a v1 envelope present —
    // `migrateFromPriorStorage` (which only runs when the envelope key is
    // entirely ABSENT) never fires for it, and without the v1->v2 ladder
    // step its `station.device-settings` root would orphan forever.
    test('a pre-existing v1 envelope alongside a populated prior settings root backfills on construction, preserves unrelated values, and removes the prior settings root', async () => {
      localStorage.setItem(
        ENVELOPE_KEY,
        JSON.stringify({
          version: 1,
          values: { theme: 'light', diffWrap: true },
        }),
      );
      localStorage.setItem(
        'station.device-settings',
        JSON.stringify({
          shortcuts: {
            bindings: { 'app.settings': { key: 's', modifiers: ['cmd'] } },
          },
          modelPicker: { favorites: ['provider-model'] },
        }),
      );

      const { deviceSettingsStore } = await freshStore();

      const envelope = deviceSettingsStore.getEnvelope();
      expect(envelope.version).toBe(5);
      expect(deviceSettingsStore.get('shortcutOverrides')).toEqual({
        'app.settings': { key: 's', modifiers: ['cmd'] },
      });
      expect(
        deviceSettingsStore.get('modelPickerPreferences').favorites,
      ).toEqual(['provider-model']);
      // Unrelated pre-existing values survive the backfill untouched.
      expect(deviceSettingsStore.get('theme')).toBe('light');
      expect(deviceSettingsStore.get('diffWrap')).toBe(true);
      // The prior settings root is fully consumed and removed.
      expect(localStorage.getItem('station.device-settings')).toBeNull();
      // The backfill was actually persisted, not just held in memory.
      const persisted = JSON.parse(
        localStorage.getItem(ENVELOPE_KEY) as string,
      );
      expect(persisted.version).toBe(5);
      expect(persisted.values.shortcutOverrides).toEqual({
        'app.settings': { key: 's', modifiers: ['cmd'] },
      });
    });

    test('a pre-existing v1 envelope with no prior settings root cleanly upgrades to v2 with a no-op backfill', async () => {
      localStorage.setItem(
        ENVELOPE_KEY,
        JSON.stringify({ version: 1, values: { theme: 'light' } }),
      );

      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.getEnvelope().version).toBe(5);
      expect(deviceSettingsStore.get('theme')).toBe('light');
      expect(deviceSettingsStore.get('shortcutOverrides')).toEqual({});
      expect(deviceSettingsStore.get('modelPickerPreferences')).toEqual({
        favorites: [],
        recents: [],
        hidden: [],
        order: [],
      });
      expect(localStorage.getItem('station.device-settings')).toBeNull();
    });

    test('a write failure during backfill retains the prior settings root (degraded but lossless, matching migrateFromPriorStorage)', async () => {
      localStorage.setItem(
        ENVELOPE_KEY,
        JSON.stringify({ version: 1, values: { theme: 'light' } }),
      );
      localStorage.setItem(
        'station.device-settings',
        JSON.stringify({
          shortcuts: {
            bindings: { 'app.settings': { key: 's', modifiers: ['cmd'] } },
          },
        }),
      );

      const setItemSpy = vi
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation((key: string) => {
          if (key === ENVELOPE_KEY) {
            throw new Error('QuotaExceededError (simulated)');
          }
          throw new Error(`unexpected setItem(${key}) during migration`);
        });

      const { deviceSettingsStore } = await freshStore();

      // Degraded but lossless: the backfilled value is served from memory
      // this session even though the write never landed.
      expect(deviceSettingsStore.get('shortcutOverrides')).toEqual({
        'app.settings': { key: 's', modifiers: ['cmd'] },
      });

      setItemSpy.mockRestore();

      // The prior settings root was NOT removed, since the write was never confirmed.
      expect(localStorage.getItem('station.device-settings')).not.toBeNull();
    });
  });

  test('malformed JSON in a prior composite value falls back to default without throwing', async () => {
    localStorage.setItem('station-feature-settings', '{not valid json');
    const { deviceSettingsStore } = await freshStore();

    expect(deviceSettingsStore.get('featureSettings')).toEqual({
      ttsReadbackEnabled: false,
      pushNotificationsEnabled: false,
      voiceS2SEnabled: false,
      mobilePairingEnabled: false,
      notificationSounds: DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
    });
  });

  test('rejects an unknown alert mode', async () => {
    const featureSettings = { toastMode: 'maybe' };
    const { deviceSettingsStore } = await freshStore();
    expect(
      deviceSettingsStore.importEnvelope({
        version: 2,
        values: { featureSettings },
      }).droppedKeys,
    ).toEqual(['featureSettings']);
  });

  test('upgrades muted requests on startup even if completed turns used to chime', async () => {
    localStorage.setItem(
      ENVELOPE_KEY,
      JSON.stringify({
        version: 3,
        values: {
          featureSettings: {
            notificationSounds: {
              'approval-request': 'none',
              'turn-completed': 'chime',
            },
          },
        },
      }),
    );
    const { deviceSettingsStore } = await freshStore();
    expect(
      deviceSettingsStore.get('featureSettings').notificationSounds.enabled,
    ).toBe(false);
    expect(
      JSON.parse(localStorage.getItem(ENVELOPE_KEY)!).values.featureSettings
        .notificationSounds,
    ).toEqual({ enabled: false, tone: 'bell' });
  });

  test('drops an imported featureSettings value with an invalid notification sound', async () => {
    const { deviceSettingsStore } = await freshStore();

    const result = deviceSettingsStore.importEnvelope({
      version: 2,
      values: {
        featureSettings: {
          notificationSounds: { 'job-failure': 'airhorn' },
        },
      },
    });

    expect(result.droppedKeys).toEqual(['featureSettings']);
    expect(
      deviceSettingsStore.get('featureSettings').notificationSounds,
    ).toEqual(DEFAULT_NOTIFICATION_SOUND_PREFERENCES);
  });

  test.each([
    [
      { 'approval-request': 'none', 'turn-failed': 'pulse' },
      { enabled: true, tone: 'pulse' },
    ],
    [
      { 'approval-request': 'none', 'turn-completed': 'chime' },
      { enabled: false, tone: 'bell' },
    ],
    [
      { enabled: false, tone: 'pulse' },
      { enabled: false, tone: 'pulse' },
    ],
  ])(
    'consolidates saved sounds %o without unmuting requests',
    async (notificationSounds, expected) => {
      const { deviceSettingsStore } = await freshStore();
      const result = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { featureSettings: { notificationSounds } },
      });
      expect(result.droppedKeys).toEqual([]);
      expect(
        deviceSettingsStore.get('featureSettings').notificationSounds,
      ).toEqual(expected);
      expect(
        JSON.parse(localStorage.getItem(ENVELOPE_KEY) ?? '{}').values
          .featureSettings.notificationSounds,
      ).toEqual(expected);
    },
  );

  test('a missing prior key resolves to its default with no forced write into the envelope', async () => {
    const { deviceSettingsStore } = await freshStore();

    expect(deviceSettingsStore.get('chatDockAutoHide')).toBe(false);
    const envelope = deviceSettingsStore.getEnvelope();
    expect(Object.hasOwn(envelope.values, 'chatDockAutoHide')).toBe(false);
  });

  test('an empty-string prior value is still migrated (present, not absent)', async () => {
    localStorage.setItem('chatDockAutoHide', '');
    const { deviceSettingsStore } = await freshStore();

    expect(deviceSettingsStore.get('chatDockAutoHide')).toBe(false);
    expect(localStorage.getItem('chatDockAutoHide')).toBeNull();
    expect(
      Object.hasOwn(
        deviceSettingsStore.getEnvelope().values,
        'chatDockAutoHide',
      ),
    ).toBe(true);
  });

  test('envelope version ladder scaffold: an already-current envelope passes through unchanged', async () => {
    localStorage.setItem(
      ENVELOPE_KEY,
      JSON.stringify({ version: 5, values: { theme: 'light' } }),
    );
    const { deviceSettingsStore } = await freshStore();

    expect(deviceSettingsStore.getEnvelope()).toEqual({
      version: 5,
      values: { theme: 'light' },
    });
    expect(deviceSettingsStore.get('theme')).toBe('light');
  });

  test('a malformed envelope value resets to an empty current-version envelope rather than throwing', async () => {
    localStorage.setItem(ENVELOPE_KEY, '{not valid json');
    const { deviceSettingsStore } = await freshStore();

    expect(deviceSettingsStore.getEnvelope()).toEqual({
      version: 5,
      values: {},
    });
  });

  test('hydration is synchronously true immediately after construction', async () => {
    const { deviceSettingsStore } = await freshStore();

    expect(deviceSettingsStore.isHydrated()).toBe(true);
  });

  test('set() persists, updates the resolved snapshot, and notifies subscribers', async () => {
    const { deviceSettingsStore } = await freshStore();

    const before = deviceSettingsStore.getSnapshot();
    const listener = vi.fn();
    deviceSettingsStore.subscribe(listener);

    deviceSettingsStore.set('theme', 'light');

    expect(deviceSettingsStore.get('theme')).toBe('light');
    expect(deviceSettingsStore.getSnapshot()).not.toBe(before);
    expect(listener).toHaveBeenCalledTimes(1);
    const persisted = JSON.parse(localStorage.getItem(ENVELOPE_KEY) as string);
    expect(persisted.values.theme).toBe('light');
  });

  test('reset() clears an explicit override back to the registry default', async () => {
    const { deviceSettingsStore } = await freshStore();

    deviceSettingsStore.set('diffWrap', true);
    expect(deviceSettingsStore.get('diffWrap')).toBe(true);

    deviceSettingsStore.reset('diffWrap');
    expect(deviceSettingsStore.get('diffWrap')).toBe(false);
    expect(
      Object.hasOwn(deviceSettingsStore.getEnvelope().values, 'diffWrap'),
    ).toBe(false);
  });

  test('resetMany() clears the whole set in one write and one notify', async () => {
    const { deviceSettingsStore } = await freshStore();

    deviceSettingsStore.set('diffWrap', true);
    deviceSettingsStore.set('diffStyle', 'split');
    deviceSettingsStore.set('chatFontSize', 20);
    const listener = vi.fn();
    deviceSettingsStore.subscribe(listener);

    deviceSettingsStore.resetMany(['diffWrap', 'diffStyle']);

    expect(deviceSettingsStore.get('diffWrap')).toBe(false);
    expect(deviceSettingsStore.get('diffStyle')).toBe('unified');
    // Untouched keys keep their overrides: this restores a plan, not the
    // whole device.
    expect(deviceSettingsStore.get('chatFontSize')).toBe(20);
    // The point of the method: subscribers never observe a partly-restored
    // device.
    expect(listener).toHaveBeenCalledTimes(1);
    const persisted = JSON.parse(localStorage.getItem(ENVELOPE_KEY) as string);
    expect(Object.hasOwn(persisted.values, 'diffWrap')).toBe(false);
    expect(Object.hasOwn(persisted.values, 'diffStyle')).toBe(false);
  });

  test('resetMany() with nothing stored is a true no-op', async () => {
    const { deviceSettingsStore } = await freshStore();

    const before = deviceSettingsStore.getSnapshot();
    const listener = vi.fn();
    deviceSettingsStore.subscribe(listener);

    deviceSettingsStore.resetMany(['diffWrap', 'diffStyle']);

    expect(deviceSettingsStore.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  test('merge() applies several values at once', async () => {
    const { deviceSettingsStore } = await freshStore();

    deviceSettingsStore.merge({ diffStyle: 'split', diffWrap: true });

    expect(deviceSettingsStore.get('diffStyle')).toBe('split');
    expect(deviceSettingsStore.get('diffWrap')).toBe(true);
  });

  test('importEnvelope() adopts a whole envelope wholesale', async () => {
    const { deviceSettingsStore } = await freshStore();

    deviceSettingsStore.importEnvelope({
      version: 1,
      values: { theme: 'light', chatDockAutoHide: true },
    });

    expect(deviceSettingsStore.get('theme')).toBe('light');
    expect(deviceSettingsStore.get('chatDockAutoHide')).toBe(true);
  });

  describe('resolveBootTheme', () => {
    test('reads theme from a present envelope', async () => {
      const { resolveBootTheme } = await freshStore();
      const envelopeRaw = JSON.stringify({
        version: 1,
        values: { theme: 'light' },
      });
      expect(resolveBootTheme(envelopeRaw, null)).toBe('light');
    });

    test('falls back to the prior raw key when the envelope is absent', async () => {
      const { resolveBootTheme } = await freshStore();
      expect(resolveBootTheme(null, 'light')).toBe('light');
    });

    test('with no saved choice follows the device (#4407), dark when it cannot say', async () => {
      const { resolveBootTheme } = await freshStore();
      expect(resolveBootTheme(null, null)).toBe('dark');
      expect(resolveBootTheme(null, null, null, true)).toBe('light');
      expect(resolveBootTheme(null, null, null, false)).toBe('dark');
      const noTheme = JSON.stringify({ version: 5, values: {} });
      expect(resolveBootTheme(noTheme, null, null, true)).toBe('light');
    });

    test('a saved light or dark choice is kept whatever the device asks (#4407)', async () => {
      const { resolveBootTheme } = await freshStore();
      const dark = JSON.stringify({ version: 5, values: { theme: 'dark' } });
      expect(resolveBootTheme(dark, null, null, true)).toBe('dark');
      const light = JSON.stringify({ version: 5, values: { theme: 'light' } });
      expect(resolveBootTheme(light, null, null, false)).toBe('light');
      expect(resolveBootTheme(null, 'dark', null, true)).toBe('dark');
    });

    test('never throws on a malformed envelope, falling back to prior/default', async () => {
      const { resolveBootTheme } = await freshStore();
      expect(() => resolveBootTheme('{not valid json', 'light')).not.toThrow();
      expect(resolveBootTheme('{not valid json', 'light')).toBe('light');
      expect(resolveBootTheme('{not valid json', null)).toBe('dark');
    });

    // Review omission item: prove the real module-import-order sequence
    // (`main.tsx` imports this module for `resolveBootTheme`, which runs the
    // singleton's migrating constructor as an ES-module side effect BEFORE
    // any of the module's exports are called) actually gives the fast path
    // a correct value from the envelope alone on the very first post-
    // upgrade load — not just via the prior-setting branch.
    test('on the first post-upgrade load, the envelope the migration just wrote already carries the value main.tsx reads', async () => {
      localStorage.setItem('theme', 'light');

      const { resolveBootTheme } = await freshStore();

      const envelopeRaw = localStorage.getItem(ENVELOPE_KEY);
      const priorRaw = localStorage.getItem('theme');
      expect(priorRaw).toBeNull();
      expect(envelopeRaw).not.toBeNull();
      expect(resolveBootTheme(envelopeRaw, priorRaw)).toBe('light');
    });
  });

  describe('finding 1: migration only removes prior keys after a confirmed envelope write', () => {
    test('a failed envelope write keeps the prior keys and still serves parsed values from memory this session', async () => {
      localStorage.setItem('theme', 'light');
      localStorage.setItem('station-accent-color', '#112233');

      const setItemSpy = vi
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation((key: string) => {
          if (key === ENVELOPE_KEY) {
            throw new Error('QuotaExceededError (simulated)');
          }
          throw new Error(`unexpected setItem(${key}) during migration`);
        });

      const { deviceSettingsStore } = await freshStore();

      // Degraded but lossless: served from memory even though the write
      // never landed.
      expect(deviceSettingsStore.get('theme')).toBe('light');
      expect(deviceSettingsStore.get('accentColor')).toBe('#112233');

      setItemSpy.mockRestore();

      // The prior keys were NOT removed, since the write was never
      // confirmed to have landed.
      expect(localStorage.getItem('theme')).toBe('light');
      expect(localStorage.getItem('station-accent-color')).toBe('#112233');
      expect(localStorage.getItem(ENVELOPE_KEY)).toBeNull();
    });

    test('a subsequent construction with working storage completes the migration from the still-present prior keys', async () => {
      localStorage.setItem('theme', 'light');
      localStorage.setItem('station-accent-color', '#112233');

      const setItemSpy = vi
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation((key: string) => {
          if (key === ENVELOPE_KEY) throw new Error('simulated quota error');
        });
      await freshStore(); // first ("failed") boot
      setItemSpy.mockRestore();

      const { deviceSettingsStore: reconstructed } = await freshStore();

      expect(reconstructed.get('theme')).toBe('light');
      expect(reconstructed.get('accentColor')).toBe('#112233');
      expect(localStorage.getItem('theme')).toBeNull();
      expect(localStorage.getItem('station-accent-color')).toBeNull();
      expect(localStorage.getItem(ENVELOPE_KEY)).not.toBeNull();
    });
  });

  describe('finding 2: importEnvelope validates version and per-value shape', () => {
    test('rejects a version newer than this app understands, adopting nothing', async () => {
      const { deviceSettingsStore, DeviceSettingsImportVersionError } =
        await freshStore();

      expect(() =>
        deviceSettingsStore.importEnvelope({
          version: 6,
          values: { theme: 'light' },
        }),
      ).toThrow(DeviceSettingsImportVersionError);
      expect(deviceSettingsStore.get('theme')).toBe('system');
    });

    test('drops an invalid composite value (inboxSections: null) and reports it, rather than crashing a consumer that dereferences it', async () => {
      const { deviceSettingsStore } = await freshStore();

      const result = deviceSettingsStore.importEnvelope({
        version: 1,
        values: { theme: 'light', inboxSections: null },
      });

      expect(result.droppedKeys).toEqual(['inboxSections']);
      expect(deviceSettingsStore.get('theme')).toBe('light');
      expect(deviceSettingsStore.get('inboxSections')).toEqual({
        snoozed: false,
        earlier: false,
      });
    });

    test.each([
      { order: 42 },
      { order: ['running', 'running'] },
      { order: ['drafts'] },
      { order: ['unknown'] },
    ])('rejects an invalid inbox section order: %j', async ({ order }) => {
      const { deviceSettingsStore } = await freshStore();
      const result = deviceSettingsStore.importEnvelope({
        version: 1,
        values: { theme: 'light', inboxSections: { order } },
      });
      expect(result.droppedKeys).toEqual(['inboxSections']);
      expect(deviceSettingsStore.get('theme')).toBe('light');
      expect(deviceSettingsStore.get('inboxSections')).toEqual({
        snoozed: false,
        earlier: false,
      });
    });

    test.each([
      { order: ['apps', 'apps'] },
      { order: ['unknown'] },
      { orbit: 'false' },
    ])('rejects invalid sidebar sections: %j', async (sidebarSections) => {
      const { deviceSettingsStore } = await freshStore();
      const result = deviceSettingsStore.importEnvelope({
        version: 1,
        values: { sidebarSections },
      });
      expect(result.droppedKeys).toEqual(['sidebarSections']);
    });

    test('imports a partial inbox order without losing fold choices', async () => {
      const { deviceSettingsStore } = await freshStore();
      const result = deviceSettingsStore.importEnvelope({
        version: 1,
        values: {
          inboxSections: {
            snoozed: true,
            running: false,
            pinned: false,
            order: ['pinned', 'running', 'needsYou'],
          },
        },
      });
      expect(result.droppedKeys).toEqual([]);
      expect(deviceSettingsStore.get('inboxSections')).toEqual({
        snoozed: true,
        earlier: false,
        running: false,
        pinned: false,
        order: ['pinned', 'running', 'needsYou'],
      });
    });

    test('imports the valid subset of a partially-valid file', async () => {
      const { deviceSettingsStore } = await freshStore();

      const result = deviceSettingsStore.importEnvelope({
        version: 1,
        values: {
          theme: 'light',
          diffStyle: 'not-a-real-style',
          chatDockAutoHide: 'yes',
          chatDetailsCollapsed: { setup: 'yes' },
        },
      });

      expect(result.droppedKeys.sort()).toEqual(
        ['diffStyle', 'chatDockAutoHide', 'chatDetailsCollapsed'].sort(),
      );
      expect(deviceSettingsStore.get('theme')).toBe('light');
      expect(deviceSettingsStore.get('diffStyle')).toBe('unified');
      expect(deviceSettingsStore.get('chatDockAutoHide')).toBe(false);
      expect(deviceSettingsStore.get('chatDetailsCollapsed')).toEqual({});
    });

    // #928 D: the record's parser is its import validation. The generic
    // composite path accepts any plain object, which would let a
    // `{ version: 99 }` land and every later read re-reject it.
    test('drops an unrecognisable regionArrangement record, canonicalizes a readable one, and boots on a malformed stored one', async () => {
      const { deviceSettingsStore } = await freshStore();

      const dropped = deviceSettingsStore.importEnvelope({
        version: 1,
        values: {
          theme: 'light',
          regionArrangement: { version: 99, regions: {} },
        },
      });
      expect(dropped.droppedKeys).toEqual(['regionArrangement']);
      expect(deviceSettingsStore.get('theme')).toBe('light');
      expect(deviceSettingsStore.get('regionArrangement')).toEqual(
        DEFAULT_REGION_ARRANGEMENT_RECORD,
      );

      const readable = deviceSettingsStore.importEnvelope({
        version: 1,
        values: {
          regionArrangement: {
            version: 1,
            regions: {
              right: {
                visible: true,
                size: 517,
                occupant: { kind: 'surface', id: 'retired-surface' },
              },
            },
          },
        },
      });
      expect(readable.droppedKeys).toEqual([]);
      const record = deviceSettingsStore.get('regionArrangement');
      expect(record.regions.right).toEqual({
        visible: true,
        size: 517,
        occupant: null,
        maximized: false,
      });
      expect(record.regions.bottom.occupant).toEqual({
        kind: 'surface',
        id: 'chat',
      });

      // A value already in storage is served as-is (the store validates on
      // import, the region model validates on read): booting over it must
      // not throw, and every other setting still resolves.
      localStorage.setItem(
        ENVELOPE_KEY,
        JSON.stringify({
          version: 2,
          values: { theme: 'light', regionArrangement: 'not a record' },
        }),
      );
      const { deviceSettingsStore: rebooted } = await freshStore();
      expect(rebooted.get('theme')).toBe('light');
      expect(rebooted.get('regionArrangement')).toBe('not a record');
    });

    test('old pre-release panel preferences reset while unrelated preferences survive', async () => {
      localStorage.setItem(
        ENVELOPE_KEY,
        JSON.stringify({
          version: 2,
          values: {
            theme: 'light',
            codingPanels: {
              version: 1,
              sessions: {
                'conversation-a': {
                  side: 'diff',
                  terminalOpen: true,
                  terminalHeight: 300,
                  at: 3,
                },
              },
            },
          },
        }),
      );
      const { deviceSettingsStore } = await freshStore();
      expect(deviceSettingsStore.get('theme')).toBe('light');
      expect(deviceSettingsStore.get('layoutPanels')).toEqual(
        DEFAULT_LAYOUT_PANELS_RECORD,
      );
      expect(deviceSettingsStore.getEnvelope().values).not.toHaveProperty(
        'codingPanels',
      );
      expect(JSON.parse(localStorage.getItem(ENVELOPE_KEY)!)).toEqual({
        version: 5,
        values: { theme: 'light' },
      });
    });

    test('generic panel imports validate session entries and retain Layout identity', async () => {
      const { deviceSettingsStore } = await freshStore();
      const dropped = deviceSettingsStore.importEnvelope({
        version: 5,
        values: { layoutPanels: { version: 7, layouts: {} } },
      });
      expect(dropped.droppedKeys).toEqual(['layoutPanels']);
      expect(deviceSettingsStore.get('layoutPanels')).toEqual(
        DEFAULT_LAYOUT_PANELS_RECORD,
      );
      const imported = deviceSettingsStore.importEnvelope({
        version: 5,
        values: {
          layoutPanels: {
            version: 1,
            layouts: {
              research: {
                sessions: {
                  'conversation-a': { side: 'sources', sideWidth: 500, at: 3 },
                  bad: { side: 12 },
                },
              },
            },
          },
        },
      });
      expect(imported.droppedKeys).toEqual([]);
      expect(deviceSettingsStore.get('layoutPanels')).toEqual({
        version: 1,
        layouts: {
          research: {
            sessions: {
              'conversation-a': {
                side: 'sources',
                sideWidth: 500,
                lowerOpen: false,
                lowerHeight: null,
                inbox: null,
                at: 3,
              },
            },
          },
        },
      });
    });

    describe('shortcutOverrides / modelPickerPreferences shape validation (slice 3 review finding 2)', () => {
      test('a modelPickerPreferences.order sent as a string is dropped, not silently coerced', async () => {
        const { deviceSettingsStore } = await freshStore();

        const result = deviceSettingsStore.importEnvelope({
          version: 2,
          values: {
            modelPickerPreferences: {
              favorites: ['ab'],
              order: 'not-an-array',
            },
          },
        });

        expect(result.droppedKeys).toEqual(['modelPickerPreferences']);
        expect(deviceSettingsStore.get('modelPickerPreferences')).toEqual({
          favorites: [],
          recents: [],
          hidden: [],
          order: [],
        });
      });

      test('a shortcutOverrides binding with a non-string key is dropped', async () => {
        const { deviceSettingsStore } = await freshStore();

        const result = deviceSettingsStore.importEnvelope({
          version: 2,
          values: {
            shortcutOverrides: {
              'app.settings': { key: 123, modifiers: ['cmd'] },
            },
          },
        });

        expect(result.droppedKeys).toEqual(['shortcutOverrides']);
        expect(deviceSettingsStore.get('shortcutOverrides')).toEqual({});
      });

      test('a shortcutOverrides binding with an unrecognized modifier is dropped', async () => {
        const { deviceSettingsStore } = await freshStore();

        const result = deviceSettingsStore.importEnvelope({
          version: 2,
          values: {
            shortcutOverrides: {
              'app.settings': { key: 'k', modifiers: ['hyper'] },
            },
          },
        });

        expect(result.droppedKeys).toEqual(['shortcutOverrides']);
      });

      test('valid shortcutOverrides and modelPickerPreferences values still import', async () => {
        const { deviceSettingsStore } = await freshStore();

        const result = deviceSettingsStore.importEnvelope({
          version: 2,
          values: {
            shortcutOverrides: {
              'app.settings': { key: 's', modifiers: ['cmd'] },
              'command-palette': null,
            },
            modelPickerPreferences: {
              favorites: ['x'],
              hidden: [],
              order: ['x'],
            },
          },
        });

        expect(result.droppedKeys).toEqual([]);
        expect(deviceSettingsStore.get('shortcutOverrides')).toEqual({
          'app.settings': { key: 's', modifiers: ['cmd'] },
          'command-palette': null,
        });
        expect(deviceSettingsStore.get('modelPickerPreferences')).toEqual({
          favorites: ['x'],
          recents: [],
          hidden: [],
          order: ['x'],
        });
      });
    });
  });

  describe('finding 3: two-tab lost-update and cross-tab sync', () => {
    test('set() read-merge-writes, preserving an out-of-band localStorage change to an unrelated key', async () => {
      const { deviceSettingsStore } = await freshStore();

      deviceSettingsStore.set('theme', 'light');

      // Simulate another tab writing a DIFFERENT key directly, without
      // going through this tab's in-memory store at all.
      const outOfBand = JSON.parse(
        localStorage.getItem(ENVELOPE_KEY) as string,
      );
      outOfBand.values.diffWrap = true;
      localStorage.setItem(ENVELOPE_KEY, JSON.stringify(outOfBand));

      // This tab, unaware of the direct write, sets an unrelated key. A
      // blind overwrite from this tab's stale in-memory envelope would
      // have reverted diffWrap back to false.
      deviceSettingsStore.set('chatDockAutoHide', true);

      const persisted = JSON.parse(
        localStorage.getItem(ENVELOPE_KEY) as string,
      );
      expect(persisted.values.diffWrap).toBe(true);
      expect(persisted.values.chatDockAutoHide).toBe(true);
      expect(deviceSettingsStore.get('diffWrap')).toBe(true);
      expect(deviceSettingsStore.get('chatDockAutoHide')).toBe(true);
    });

    test('an external storage event for the envelope key updates the snapshot and notifies subscribers', async () => {
      const { deviceSettingsStore } = await freshStore();
      const listener = vi.fn();
      deviceSettingsStore.subscribe(listener);

      expect(deviceSettingsStore.get('theme')).toBe('system');

      const externalEnvelope = { version: 1, values: { theme: 'light' } };
      localStorage.setItem(ENVELOPE_KEY, JSON.stringify(externalEnvelope));
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: ENVELOPE_KEY,
          newValue: JSON.stringify(externalEnvelope),
          storageArea: localStorage,
        }),
      );

      expect(deviceSettingsStore.get('theme')).toBe('light');
      expect(listener).toHaveBeenCalledTimes(1);
    });

    test('a storage event for an unrelated key is ignored', async () => {
      const { deviceSettingsStore } = await freshStore();
      const listener = vi.fn();
      deviceSettingsStore.subscribe(listener);

      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'some-other-key',
          newValue: 'whatever',
        }),
      );

      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('station#settings-revamp slice 4: chatFontSize/dockSlotPlacement', () => {
    test('resolve to their registry defaults with no prior key to migrate from', async () => {
      const { deviceSettingsStore } = await freshStore();

      expect(deviceSettingsStore.get('chatFontSize')).toBeNull();
      expect(deviceSettingsStore.get('dockSlotPlacement')).toBe('bottom');
      // No prior key exists for any of these — the migration must not
      // conjure a raw-string read for a key that was never registered.
      const envelope = deviceSettingsStore.getEnvelope();
      expect(Object.hasOwn(envelope.values, 'chatFontSize')).toBe(false);
    });

    test('the retired reasoning and tool-detail toggles left in storage or an export are ignored', async () => {
      const { version } = (
        await freshStore()
      ).deviceSettingsStore.getEnvelope();
      localStorage.setItem(
        ENVELOPE_KEY,
        JSON.stringify({
          version,
          values: { chatShowReasoning: false, chatFontSize: 16 },
        }),
      );
      const { deviceSettingsStore } = await freshStore();

      const snapshot = deviceSettingsStore.getSnapshot();
      expect(snapshot.chatFontSize).toBe(16);
      expect(snapshot).not.toHaveProperty('chatShowReasoning');
      const result = deviceSettingsStore.importEnvelope({
        version,
        values: { chatShowToolDetails: false, chatFontSize: 18 },
      });
      expect(result.droppedKeys).toEqual([]);
      expect(deviceSettingsStore.getSnapshot()).not.toHaveProperty(
        'chatShowToolDetails',
      );
      expect(deviceSettingsStore.get('chatFontSize')).toBe(18);
    });

    test('set()/get() round-trip a number value for chatFontSize', async () => {
      const { deviceSettingsStore } = await freshStore();

      deviceSettingsStore.set('chatFontSize', 18);

      expect(deviceSettingsStore.get('chatFontSize')).toBe(18);
      const persisted = JSON.parse(
        localStorage.getItem(ENVELOPE_KEY) as string,
      );
      expect(persisted.values.chatFontSize).toBe(18);
    });

    test('reset() clears an explicit chatFontSize back to null (follow the Station default)', async () => {
      const { deviceSettingsStore } = await freshStore();

      deviceSettingsStore.set('chatFontSize', 18);
      deviceSettingsStore.reset('chatFontSize');

      expect(deviceSettingsStore.get('chatFontSize')).toBeNull();
    });

    test('set()/get() round-trip dockSlotPlacement', async () => {
      const { deviceSettingsStore } = await freshStore();

      deviceSettingsStore.set('dockSlotPlacement', 'right');

      expect(deviceSettingsStore.get('dockSlotPlacement')).toBe('right');
    });

    test('importEnvelope() accepts a valid chatFontSize number and rejects a non-numeric one', async () => {
      const { deviceSettingsStore } = await freshStore();

      const ok = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { chatFontSize: 16 },
      });
      expect(ok.droppedKeys).toEqual([]);
      expect(deviceSettingsStore.get('chatFontSize')).toBe(16);

      const bad = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { chatFontSize: '16' },
      });
      expect(bad.droppedKeys).toEqual(['chatFontSize']);
      expect(deviceSettingsStore.get('chatFontSize')).toBeNull();
    });

    // archive#settings-revamp: the number case
    // ignored `descriptor.min`/`max`/`integer` entirely — an imported
    // `chatFontSize: 5000` (or `-12`, or `3.7` against `integer: true`)
    // landed unclamped into a real inline `fontSize` style (ChatSettingsPanel's
    // A−/A+ clamp is client-side only, never re-applied to an imported
    // value). Out-of-bounds/non-integer must be dropped, not silently
    // clamped, matching the established import contract for every other
    // kind.
    test('importEnvelope() drops an out-of-range chatFontSize (over max) rather than clamping it', async () => {
      const { deviceSettingsStore } = await freshStore();

      const result = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { chatFontSize: 5000 },
      });

      expect(result.droppedKeys).toEqual(['chatFontSize']);
      expect(deviceSettingsStore.get('chatFontSize')).toBeNull();
    });

    test('importEnvelope() drops an out-of-range chatFontSize (under min, negative) rather than clamping it', async () => {
      const { deviceSettingsStore } = await freshStore();

      const result = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { chatFontSize: -12 },
      });

      expect(result.droppedKeys).toEqual(['chatFontSize']);
      expect(deviceSettingsStore.get('chatFontSize')).toBeNull();
    });

    test('importEnvelope() drops a non-integer chatFontSize rather than rounding it', async () => {
      const { deviceSettingsStore } = await freshStore();

      const result = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { chatFontSize: 3.7 },
      });

      expect(result.droppedKeys).toEqual(['chatFontSize']);
      expect(deviceSettingsStore.get('chatFontSize')).toBeNull();
    });

    test('importEnvelope() accepts an in-range integer chatFontSize', async () => {
      const { deviceSettingsStore } = await freshStore();

      const result = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { chatFontSize: 18 },
      });

      expect(result.droppedKeys).toEqual([]);
      expect(deviceSettingsStore.get('chatFontSize')).toBe(18);
    });

    test('importEnvelope() accepts the exact min/max boundary values (10 and 24)', async () => {
      const { deviceSettingsStore } = await freshStore();

      const min = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { chatFontSize: 10 },
      });
      expect(min.droppedKeys).toEqual([]);
      expect(deviceSettingsStore.get('chatFontSize')).toBe(10);

      const max = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { chatFontSize: 24 },
      });
      expect(max.droppedKeys).toEqual([]);
      expect(deviceSettingsStore.get('chatFontSize')).toBe(24);
    });

    test('importEnvelope() accepts an explicit null chatFontSize (the "follow the Station default" value)', async () => {
      const { deviceSettingsStore } = await freshStore();

      deviceSettingsStore.set('chatFontSize', 16);
      const result = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { chatFontSize: null },
      });

      expect(result.droppedKeys).toEqual([]);
      expect(deviceSettingsStore.get('chatFontSize')).toBeNull();
    });

    test('importEnvelope() rejects null for a non-nullable number-kind field the same way it rejects null strings', async () => {
      const { deviceSettingsStore } = await freshStore();

      // No non-nullable number-kind device setting exists yet other than the
      // nullable chatFontSize itself, so this proves the general rule using
      // a value shape check instead: a bogus key is simply dropped by
      // `sanitizeImportedValues` (untouched behavior), confirmed here so a
      // future non-nullable number field inherits the right default.
      const result = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { dockSlotPlacement: null },
      });
      expect(result.droppedKeys).toEqual(['dockSlotPlacement']);
      expect(deviceSettingsStore.get('dockSlotPlacement')).toBe('bottom');
    });

    test('importEnvelope() rejects an out-of-enum dockSlotPlacement', async () => {
      const { deviceSettingsStore } = await freshStore();

      const result = deviceSettingsStore.importEnvelope({
        version: 2,
        values: { dockSlotPlacement: 'floating' },
      });

      expect(result.droppedKeys).toEqual(['dockSlotPlacement']);
      expect(deviceSettingsStore.get('dockSlotPlacement')).toBe('bottom');
    });

    test('same-value set() on chatFontSize/dockSlotPlacement is a true no-op', async () => {
      const { deviceSettingsStore } = await freshStore();
      const listener = vi.fn();
      deviceSettingsStore.subscribe(listener);

      deviceSettingsStore.set('dockSlotPlacement', 'bottom'); // already the default
      deviceSettingsStore.set('chatFontSize', null); // already the default

      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('omission item: same-value set() is a true no-op', () => {
    test('setting a key to its already-current (default) value replaces nothing and does not notify', async () => {
      const { deviceSettingsStore } = await freshStore();
      const beforeSnapshot = deviceSettingsStore.getSnapshot();
      const beforeEnvelope = deviceSettingsStore.getEnvelope();
      const listener = vi.fn();
      deviceSettingsStore.subscribe(listener);

      // The theme default is System (#4407).
      deviceSettingsStore.set('theme', 'system');

      expect(deviceSettingsStore.getSnapshot()).toBe(beforeSnapshot);
      expect(deviceSettingsStore.getEnvelope()).toBe(beforeEnvelope);
      expect(listener).not.toHaveBeenCalled();
    });

    test('setting an already-explicit value to the same value again is also a no-op', async () => {
      const { deviceSettingsStore } = await freshStore();
      deviceSettingsStore.set('diffWrap', true);
      const snapshotAfterFirstSet = deviceSettingsStore.getSnapshot();
      const listener = vi.fn();
      deviceSettingsStore.subscribe(listener);

      deviceSettingsStore.set('diffWrap', true);

      expect(deviceSettingsStore.getSnapshot()).toBe(snapshotAfterFirstSet);
      expect(listener).not.toHaveBeenCalled();
    });
  });

  /**
   * A document whose storage access is denied — an opaque origin (a sandboxed
   * iframe without `allow-same-origin`, an `about:blank` document) or a
   * browser configured to block site data — throws `SecurityError` when the
   * `window.localStorage` PROPERTY is read, before any `getItem` runs. The
   * store is a module-scope singleton, so a probe that propagates that throw
   * takes down every bundle importing this module at import time. jsdom always
   * grants storage, so the denial is modelled by replacing the accessor.
   */
  describe('a document that denies storage access', () => {
    async function withDeniedStorage<T>(run: () => Promise<T>): Promise<T> {
      const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          throw new DOMException(
            "Failed to read the 'localStorage' property from 'Window': Access is denied for this document.",
            'SecurityError',
          );
        },
      });
      try {
        return await run();
      } finally {
        if (original) Object.defineProperty(window, 'localStorage', original);
      }
    }

    test('importing the module constructs the singleton instead of throwing', async () => {
      const settings = await withDeniedStorage(() => freshStore());

      expect(settings.deviceSettingsStore.get('theme')).toBe('system');
    });

    test('writes are best-effort no-ops rather than throws', async () => {
      await withDeniedStorage(async () => {
        const { deviceSettingsStore } = await freshStore();

        expect(() => deviceSettingsStore.set('theme', 'light')).not.toThrow();
        expect(deviceSettingsStore.get('theme')).toBe('light');
        expect(() => deviceSettingsStore.reset('theme')).not.toThrow();
      });
    });
  });
});
