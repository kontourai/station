import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type NotificationSource } from '@kontourai/station-contracts/notification';
import {
  defaultNotificationPreferences,
  type NotificationPreferencesV1,
} from '@kontourai/station-contracts/notification-preferences';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  applyNotificationPreferencesPatch,
  NOTIFICATION_PREFERENCES_FILE,
  NotificationPreferencesConflictError,
  NotificationPreferencesInvalidError,
  NotificationPreferencesStore,
  parseNotificationPreferences,
  preferencesRevision,
} from '../notification-preferences.js';

const makeTempDir = trackTempDirs();

const AGENT: NotificationSource = {
  kind: 'agent',
  sessionId: 'session-1',
  projectId: 'project-a',
  agent: 'builder',
  assurance: 'bound',
};

function valid(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    agentNotifications: 'attention-only',
    perProject: { 'project-a': 'off' },
    perAgent: { builder: 'all' },
    quietHours: { start: '22:00', end: '07:00', allowAttention: true },
    perSurface: {
      'device:phone': { minUrgency: 'failed', hideContent: true },
      'local:9f1c': { minUrgency: 'info', hideContent: false },
    },
    escalateAfterMs: 60_000,
    ...overrides,
  };
}

describe('parseNotificationPreferences', () => {
  test('accepts a complete document and returns a fresh copy', () => {
    const input = valid();
    const parsed = parseNotificationPreferences(input);
    expect(parsed).toEqual(input);
    expect(parsed).not.toBe(input);
  });

  test('defaults parse as themselves (no quiet hours, 3 min, all)', () => {
    const defaults = defaultNotificationPreferences();
    expect(defaults).toEqual({
      schemaVersion: 1,
      agentNotifications: 'all',
      perProject: {},
      perAgent: {},
      perSurface: {},
      escalateAfterMs: 180_000,
    });
    expect(parseNotificationPreferences(defaults)).toEqual(defaults);
  });

  test.each<[string, unknown]>([
    ['not an object', 'all'],
    ['an array', []],
    ['an unknown top-level key', valid({ extra: true })],
    ['another schema version', valid({ schemaVersion: 2 })],
    [
      'a missing required key',
      (() => {
        const v = valid();
        delete v.perSurface;
        return v;
      })(),
    ],
    ['an unknown level', valid({ agentNotifications: 'some' })],
    ['an unknown per-project level', valid({ perProject: { a: 'quiet' } })],
    ['a blank per-agent key', valid({ perAgent: { ' ': 'off' } })],
    ['a fractional escalation', valid({ escalateAfterMs: 1.5 })],
    ['a negative escalation', valid({ escalateAfterMs: -1 })],
    ['an escalation over a day', valid({ escalateAfterMs: 86_400_001 })],
    ['an escalation as a string', valid({ escalateAfterMs: '180000' })],
    [
      'quiet hours with a bad clock',
      valid({
        quietHours: { start: '24:00', end: '07:00', allowAttention: false },
      }),
    ],
    [
      'an empty quiet window',
      valid({
        quietHours: { start: '07:00', end: '07:00', allowAttention: false },
      }),
    ],
    [
      'quiet hours with an extra key',
      valid({
        quietHours: {
          start: '22:00',
          end: '07:00',
          allowAttention: false,
          tz: 'UTC',
        },
      }),
    ],
    [
      'quiet hours with an unknown time zone',
      valid({
        quietHours: {
          start: '22:00',
          end: '07:00',
          allowAttention: false,
          timeZone: 'Mars/Olympus',
        },
      }),
    ],
    [
      'quiet hours missing allowAttention',
      valid({ quietHours: { start: '22:00', end: '07:00' } }),
    ],
    [
      'a surface id of another shape',
      valid({
        perSurface: { phone: { minUrgency: 'info', hideContent: false } },
      }),
    ],
    [
      'a surface with an unknown urgency',
      valid({
        perSurface: {
          'device:x': { minUrgency: 'urgent', hideContent: false },
        },
      }),
    ],
    [
      'a surface with an extra key',
      valid({
        perSurface: {
          'device:x': { minUrgency: 'info', hideContent: false, sound: true },
        },
      }),
    ],
    [
      'a surface hideContent that is not boolean',
      valid({
        perSurface: { 'device:x': { minUrgency: 'info', hideContent: 'yes' } },
      }),
    ],
    [
      'too many surfaces',
      valid({
        perSurface: Object.fromEntries(
          Array.from({ length: 257 }, (_, i) => [
            `device:${i}`,
            { minUrgency: 'info', hideContent: false },
          ]),
        ),
      }),
    ],
  ])('refuses %s', (_label, value) => {
    expect(parseNotificationPreferences(value)).toBeUndefined();
  });

  test("quiet hours may carry the person's IANA zone", () => {
    const withZone = valid({
      quietHours: {
        start: '22:00',
        end: '07:00',
        allowAttention: false,
        timeZone: 'America/Denver',
      },
    });
    expect(parseNotificationPreferences(withZone)).toEqual(withZone);
  });

  test('a __proto__ key stays data and cannot change the prototype', () => {
    const parsed = parseNotificationPreferences(
      JSON.parse(
        JSON.stringify(valid()).replace(
          '"perAgent":{"builder":"all"}',
          '"perAgent":{"__proto__":"off"}',
        ),
      ),
    );
    expect(parsed).toBeDefined();
    expect(Object.getPrototypeOf(parsed!.perAgent)).toBe(Object.prototype);
    expect(Object.hasOwn(parsed!.perAgent, '__proto__')).toBe(true);
  });
});

describe('NotificationPreferencesStore', () => {
  let home: string;
  beforeEach(() => {
    home = makeTempDir('notification-preferences-');
  });

  test('a missing file reads as the defaults, not stored', () => {
    const store = new NotificationPreferencesStore(home);
    expect(store.read()).toEqual({
      ok: true,
      preferences: defaultNotificationPreferences(),
      stored: false,
    });
  });

  test('write persists 0600 JSON and serves it back', () => {
    const store = new NotificationPreferencesStore(home);
    const written = store.write(valid());
    const path = join(home, NOTIFICATION_PREFERENCES_FILE);
    if (process.platform !== 'win32')
      expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(written);
    // A second store (a restart) reads the same value from disk.
    expect(new NotificationPreferencesStore(home).read()).toEqual({
      ok: true,
      preferences: written,
      stored: true,
    });
  });

  test('an invalid write is refused and leaves the stored value alone', () => {
    const store = new NotificationPreferencesStore(home);
    store.write(valid());
    expect(() => store.write(valid({ agentNotifications: 'loud' }))).toThrow(
      NotificationPreferencesInvalidError,
    );
    expect(
      new NotificationPreferencesStore(home).current().agentNotifications,
    ).toBe('attention-only');
  });

  test.each([
    ['invalid JSON', '{not json', 0o600],
    [
      'a document that fails the strict parse',
      JSON.stringify(valid({ extra: 1 })),
      0o600,
    ],
    ['a file readable by others', JSON.stringify(valid()), 0o644],
  ])(
    '%s is reported unreadable, and delivery falls back to the defaults with one warning',
    (_label, contents, mode) => {
      if (process.platform === 'win32' && mode !== 0o600) return;
      const path = join(home, NOTIFICATION_PREFERENCES_FILE);
      writeFileSync(path, contents, { mode });
      chmodSync(path, mode);
      const logger = { warn: vi.fn() };
      const store = new NotificationPreferencesStore(home, logger);
      expect(store.read()).toEqual({ ok: false, error: 'unreadable' });
      expect(store.current()).toEqual(defaultNotificationPreferences());
      store.current();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      // Saving repairs it.
      store.write(valid());
      expect(store.read().ok).toBe(true);
    },
  );

  test('isMuted: agent sources only, most specific override wins', () => {
    const store = new NotificationPreferencesStore(home);
    const set = (value: Partial<NotificationPreferencesV1>) =>
      store.write({ ...defaultNotificationPreferences(), ...value });

    set({ agentNotifications: 'off' });
    expect(store.isMuted(AGENT)).toBe(true);
    expect(store.isMuted({ kind: 'system', subsystem: 'approvals' })).toBe(
      false,
    );
    expect(store.isMuted({ kind: 'provider', providerId: 'p' })).toBe(false);

    set({ agentNotifications: 'attention-only' });
    expect(store.isMuted(AGENT)).toBe(false);
    expect(store.isMuted(AGENT, 'attention')).toBe(false);
    expect(store.isMuted(AGENT, 'failed')).toBe(false);
    expect(store.isMuted(AGENT, 'done')).toBe(true);
    expect(store.isMuted(AGENT, 'info')).toBe(true);

    set({ perProject: { 'project-a': 'off' } });
    expect(store.isMuted(AGENT)).toBe(true);
    set({ perProject: { 'project-a': 'off' }, perAgent: { builder: 'all' } });
    expect(store.isMuted(AGENT)).toBe(false);
  });
});

describe('patch and compare-and-swap', () => {
  let home: string;
  beforeEach(() => {
    home = makeTempDir('notification-preferences-patch-');
  });

  test('a patch changes only its fields; null removes a map entry or the window', () => {
    const base = parseNotificationPreferences(valid())!;
    const { quietHours: _removed, ...withoutQuiet } = base;
    expect(
      applyNotificationPreferencesPatch(base, {
        perAgent: { reviewer: 'off', builder: null },
        quietHours: null,
      }),
    ).toEqual({ ...withoutQuiet, perAgent: { reviewer: 'off' } });
  });

  test.each<[string, unknown]>([
    ['an empty patch', {}],
    ['an empty device edit', { perSurface: { 'device:x': {} } }],
    ['a non-object device edit', { perSurface: { 'device:x': false } }],
    [
      'an unknown device field',
      { perSurface: { 'device:x': { muted: true } } },
    ],
    [
      'an invalid privacy choice',
      { perSurface: { 'device:x': { hideContent: 0 } } },
    ],
    ['an edit without a quiet window', { quietHours: { end: '09:00' } }],
    ['an unknown key', { schemaVersion: 2 }],
    ['an invalid level', { perAgent: { builder: 'loud' } }],
    ['a map that is not an object', { perProject: 'off' }],
    ['a result that fails the strict parse', { escalateAfterMs: -1 }],
  ])('refuses %s', (_label, value) => {
    expect(
      applyNotificationPreferencesPatch(
        defaultNotificationPreferences(),
        value,
      ),
    ).toBeUndefined();
  });

  test('patches to different fields from two readers both survive (no lost update)', () => {
    const store = new NotificationPreferencesStore(home);
    // Both "screens" read the same starting document...
    store.read();
    // ...and each patches its own field.
    store.patch({ perAgent: { builder: 'off' } });
    store.patch({
      quietHours: { start: '22:00', end: '07:00', allowAttention: true },
    });
    const stored = new NotificationPreferencesStore(home).current();
    expect(stored.perAgent).toEqual({ builder: 'off' });
    expect(stored.quietHours?.start).toBe('22:00');
  });

  test('quiet-hours edits keep concurrent changes and cannot restore a removed window', () => {
    const store = new NotificationPreferencesStore(home);
    const original = { start: '22:00', end: '07:00', allowAttention: true };
    store.patch({ quietHours: { ...original, timeZone: 'Europe/Berlin' } });
    store.patch({ quietHours: { allowAttention: false } });
    store.patch({ quietHours: { start: '23:00' } });
    store.patch({ quietHours: { end: '08:00' } });
    const reopen = () =>
      new NotificationPreferencesStore(home).current().quietHours;
    expect(reopen()).toEqual({
      start: '23:00',
      end: '08:00',
      allowAttention: false,
      timeZone: 'Europe/Berlin',
    });
    expect(() => store.patch({ quietHours: { start: '08:00' } })).toThrow(
      NotificationPreferencesInvalidError,
    );
    store.patch({ quietHours: original });
    expect(reopen()).toEqual(original);
    store.patch({ quietHours: null });
    expect(() => store.patch({ quietHours: { end: '09:00' } })).toThrow(
      NotificationPreferencesInvalidError,
    );
    expect(reopen()).toBeUndefined();
  });

  test('muting a second agent keeps the first one muted (a map entry merges)', () => {
    const store = new NotificationPreferencesStore(home);
    store.patch({ perAgent: { builder: 'off' } });
    store.patch({ perAgent: { reviewer: 'attention-only' } });
    expect(new NotificationPreferencesStore(home).current().perAgent).toEqual({
      builder: 'off',
      reviewer: 'attention-only',
    });
  });

  test('a patch is refused while the stored document is unreadable', () => {
    writeFileSync(join(home, NOTIFICATION_PREFERENCES_FILE), '{', {
      mode: 0o600,
    });
    expect(() =>
      new NotificationPreferencesStore(home).patch({
        agentNotifications: 'off',
      }),
    ).toThrow(NotificationPreferencesConflictError);
  });

  test('write with ifMatch is a compare-and-swap on the stored revision', () => {
    const store = new NotificationPreferencesStore(home);
    const first = store.current();
    const etag = preferencesRevision(first);
    // Someone else changes it in between.
    store.patch({ perAgent: { builder: 'off' } });
    expect(() =>
      store.write({ ...first, agentNotifications: 'off' }, { ifMatch: etag }),
    ).toThrow(NotificationPreferencesConflictError);
    expect(store.current().perAgent).toEqual({ builder: 'off' });
    const fresh = preferencesRevision(store.current());
    expect(
      store.write(
        { ...store.current(), agentNotifications: 'off' },
        { ifMatch: fresh },
      ).agentNotifications,
    ).toBe('off');
  });
});
