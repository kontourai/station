/**
 * device-settings-store — the unified, versioned, device-scope client-
 * settings store (docs/design/settings-architecture.md §3 "S3. Device",
 * §6). Module-singleton pattern modeled on
 * `src-ui/src/contexts/onboarding-setup-store.ts` (subscribe/getSnapshot/
 * notify for `useSyncExternalStore`).
 *
 * Device values and legacy portable choices live in ONE localStorage key (`ENVELOPE_STORAGE_KEY`):
 * `{ version, values }`, where `values` is a PARTIAL `DeviceSettings` — only
 * keys that have ever been explicitly set are present; every other key
 * resolves through `DEVICE_SETTINGS_REGISTRY`'s `defaultValue`.
 *
 * An authority-bound account overlay supplies portable preferences while signed
 * in. Account reads and writes never enter this origin-wide envelope.
 *
 * On first construction (no envelope present yet), the store runs a
 * one-time migration: for every registered setting with a present prior
 * localStorage key, it parses that raw value per the setting's descriptor,
 * folds the result into the new envelope, writes the envelope, and removes
 * the prior key — but ONLY once the envelope write is confirmed to have
 * landed (archive#settings-revamp; see
 * `migrateFromPriorStorage` below). This is a single-writer-per-tab app, but two
 * tabs of the same origin ARE two independent writers of this one
 * localStorage key — every mutator does a read-merge-write against the
 * freshly-read persisted envelope, and a `storage` event
 * listener live-syncs an out-of-band change from another tab (or a second
 * concurrent migration) into this tab's snapshot.
 */

import {
  ACCOUNT_PREFERENCE_KEYS,
  type AccountPreferences,
  type AccountPreferencesPatch,
} from '@kontourai/station-contracts/account-preferences';
import {
  DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
  DEVICE_SETTINGS_REGISTRY,
  type DeviceSettingDefinition,
  type DeviceSettings,
  INBOX_SECTION_IDS,
  type NotificationSound,
  normalizePriorShortcutBinding,
  priorStringList,
  SIDEBAR_SECTION_IDS,
} from '@kontourai/station-contracts/device-settings';
import type { SettingValueDescriptor } from '@kontourai/station-contracts/settings-registry';
import {
  parseRegionArrangementRecord,
  toRegionArrangementRecord,
} from '../regions/region-arrangement-record';
import { isRecord } from '../utils/isRecord';
import { applyAccountPreferencePatch } from './account-preference-values';
import {
  APPEARANCE_KEYS,
  type Appearance,
  type AppearanceSource,
  bootAppearanceFrom,
  readAppearanceCache,
} from './appearance-cache';
import { parseLayoutPanelsRecord } from './layout-panels-record';
import { resolveThemeMode, systemPrefersLight } from './theme-mode';

const ENVELOPE_STORAGE_KEY = 'station-device-settings-v1';

/** See the doc comment on `notify` below. */
const PRIOR_DEVICE_SETTINGS_EVENT = 'station-device-settings-changed';

/**
 * The envelope's own schema version — bumped whenever the *shape* of
 * `values` changes in a way that needs an explicit migration step (a field
 * renamed, restructured, or split). `runMigrationLadder` below is the
 * scaffold that future slices extend.
 *
 * v1 -> v2 (archive#settings-revamp): backfills
 * any `priorRead`-bearing key (`shortcutOverrides`, `modelPickerPreferences`)
 * missing from an ALREADY-EXISTING v1 envelope from the shared archive#1359 root —
 * see `migrateEnvelopeV1ToV2` below. This closes a real reachability gap:
 * `migrateFromPriorStorage` (the store's other prior-setting import path) only runs when
 * the envelope key is entirely ABSENT, but slice 2 (already live on main
 * before this slice) writes an empty v1 envelope on every device's first
 * boot — so the exact devices with real archive#1359 customizations never hit that
 * path at all, and without this ladder step their `station.device-settings`
 * root would silently orphan and their customizations would read back as
 * registry defaults.
 * v2 -> v3 retires the pre-release global Coding panel preference; generic
 * Panel choices within a Layout start from their registered defaults.
 * v3 -> v4 consolidates notification sounds into one Needs you preference.
 * v4 -> v5 moves the estimate choice into the answer details.
 */
const CURRENT_ENVELOPE_VERSION = 5;

export interface DeviceSettingsEnvelope {
  version: number;
  values: Partial<DeviceSettings>;
}

export interface DeviceSettingsImportResult {
  /**
   * Registered keys present in the imported file whose value failed
   * descriptor validation (archive#settings-revamp) — dropped rather than merged. Every other present, valid key was
   * merged into the store.
   */
  droppedKeys: (keyof DeviceSettings)[];
}

/**
 * Thrown by `importEnvelope` when the file's envelope version is newer than
 * this app understands — surfaced by the import flow
 * (`views/settings/utils.ts` → `SettingsView.tsx`) as a specific message
 * instead of a generic "Invalid settings file".
 */
export class DeviceSettingsImportVersionError extends Error {
  readonly importedVersion: number;

  constructor(importedVersion: number) {
    super(
      `This settings file was exported by a newer version of Station (device settings v${importedVersion}; this app supports up to v${CURRENT_ENVELOPE_VERSION}) and can't be imported here.`,
    );
    this.name = 'DeviceSettingsImportVersionError';
    this.importedVersion = importedVersion;
  }
}

type Listener = () => void;

function hasLocalStorage(): boolean {
  // Defensive `typeof window` guard matching existing patterns
  // (onboarding-setup-store.ts, useFeatureSettings.ts) — this module runs in
  // test environments (Node, no DOM) as well as the browser, never SSR.
  //
  // Reading `window.localStorage` is itself a throwing operation in a document
  // whose storage access is denied — an opaque origin (a sandboxed iframe
  // without `allow-same-origin`, an `about:blank` document) or a browser
  // configured to block site data raises `SecurityError` on the PROPERTY, not
  // on the later `getItem`. A probe whose whole job is to answer "can I use
  // storage?" must answer it rather than propagate; the throw used to escape
  // the two call sites that are not already inside a try (the constructor's
  // `storage` listener, and the prior-settings event dispatch), which takes
  // down the module-scope `deviceSettingsStore` singleton — and with it every
  // bundle that imports it — at import time.
  try {
    return typeof window !== 'undefined' && !!window.localStorage;
  } catch {
    return false;
  }
}

function readRaw(key: string): string | null {
  try {
    return hasLocalStorage() ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

/** Returns whether the write actually landed — callers that must not act on an unconfirmed write (`migrateFromPriorStorage`) check this instead of assuming success. */
function writeRaw(key: string, value: string): boolean {
  try {
    if (!hasLocalStorage()) return false;
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    // Storage can be unavailable (privacy modes) or full (quota) — the
    // caller decides what "best-effort" means for it.
    return false;
  }
}

function removeRaw(key: string): void {
  try {
    if (!hasLocalStorage()) return;
    window.localStorage.removeItem(key);
  } catch {
    // Best-effort — see writeRaw.
  }
}

/**
 * Parses a raw prior shared-root string (archive#settings-revamp slice 3
 * archive#1359 convergence) into a plain object, or `null` when the raw value is
 * absent, malformed JSON, or not an object — the caller then just skips a
 * `null` root rather than crashing app boot on a corrupt prior value.
 */
function parsePriorSettingsRoot(
  raw: string | null,
): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Parses one prior raw localStorage string per its setting's descriptor.
 * Malformed values fall back to the setting's own default rather than
 * throwing — a corrupt prior value must never break app boot.
 */
export function parsePriorValue<K extends keyof DeviceSettings>(
  descriptor: SettingValueDescriptor,
  raw: string,
  defaultValue: DeviceSettings[K],
): DeviceSettings[K] {
  switch (descriptor.kind) {
    case 'boolean':
      // Earlier writers use two different truthy encodings across keys
      // ('true'/'false' for chatDockAutoHide/inboxOpen, '1'/'0' for
      // diffWrap) — both are accepted here since each field's real writer
      // only ever used one of them; this generic OR covers both losslessly.
      return (raw === 'true' || raw === '1') as DeviceSettings[K];
    case 'enum':
      return (
        (descriptor.values as readonly string[]).includes(raw)
          ? raw
          : defaultValue
      ) as DeviceSettings[K];
    case 'string':
      return raw as DeviceSettings[K];
    case 'composite': {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isRecord(parsed)) {
          return {
            ...(defaultValue as object),
            ...parsed,
          } as unknown as DeviceSettings[K];
        }
        return defaultValue;
      } catch {
        return defaultValue;
      }
    }
    default:
      // No number-kind setting declares a prior key (the prior keys are a
      // closed legacy set), so no prior raw value is ever parsed as a
      // number. One that did would need its own empty-string guard:
      // `Number('')` is 0, not NaN.
      return defaultValue;
  }
}

/**
 * The known boolean-field shape of each composite device setting — used
 * only to validate an IMPORTED composite value's structure (a
 * `{version:1, values:{inboxSections:null}}` file, or one with a non-
 * boolean field, must be dropped rather than accepted and later crash a
 * consumer that dereferences it). A field missing from the imported object
 * is tolerated (filled in from the registry default below); a field
 * present with the wrong type fails the whole value.
 *
 * `shortcutOverrides`/`modelPickerPreferences` are validated by their own
 * dedicated checks below (`validateShortcutOverrides`/
 * `validateModelPickerPreferences`) instead of this table — archive#settings-revamp: neither had a shape entry here
 * at all, so `structurallyValid` silently defaulted to `true` for ANY
 * plain object, letting a malformed import (e.g. `modelPickerPreferences.
 * order` as a string, or a `shortcutOverrides` binding with a non-string
 * `key`) persist and later crash a real consumer
 * (`SessionModelPicker.tsx`'s `preferences.order.map`,
 * `KeyboardShortcutsSection.tsx`'s `shortcut.key.toUpperCase`).
 */
const COMPOSITE_BOOLEAN_FIELDS: Readonly<Record<string, readonly string[]>> = {
  featureSettings: [
    'ttsReadbackEnabled',
    'pushNotificationsEnabled',
    'voiceS2SEnabled',
    'mobilePairingEnabled',
    'smoothReveal',
    'bufferedDelivery',
    'autoFloatAgentBrowserSessions',
  ],
  chatDetailsCollapsed: ['setup', 'usage', 'work'],
  chatRowDetails: [
    'subagents',
    'pullRequests',
    'issues',
    'browserTabs',
    'engine',
  ],
  sidebarSections: [
    ...SIDEBAR_SECTION_IDS,
    'openChatsCollapsed',
    'openChatsHidden',
    'draftsCollapsed',
    'draftsHidden',
  ],
  replySignature: ['model', 'cost', 'duration', 'tokens', 'time', 'estimates'],
  inboxSections: [
    'pinned',
    'snoozed',
    'earlier',
    'needsYou',
    'open',
    'running',
    'idle',
    'settled',
    'drafts',
    'external',
  ],
};

function isTone(value: unknown): value is NotificationSound {
  return value === 'chime' || value === 'bell' || value === 'pulse';
}

function readNotificationSounds(value: unknown) {
  if (value === undefined) return DEFAULT_NOTIFICATION_SOUND_PREFERENCES;
  if (!isRecord(value)) return;
  if ('enabled' in value || 'tone' in value) {
    if (typeof value.enabled !== 'boolean' || !isTone(value.tone)) return;
    return { enabled: value.enabled, tone: value.tone };
  }
  // Collapse saved category choices on import. Completion and stop no longer
  // interrupt, so their previous defaults must never undo a deliberate mute.
  const choices = [
    'approval-request',
    'pairing-request',
    'job-failure',
    'job-missed',
    'scheduler-unhealthy',
    'turn-failed',
  ]
    .map((key) => value[key])
    .filter((sound) => sound !== undefined);
  if (choices.some((sound) => sound !== 'none' && !isTone(sound))) return;
  const tone = choices.find(isTone);
  return {
    enabled: choices.length === 0 || tone !== undefined,
    tone: tone ?? DEFAULT_NOTIFICATION_SOUND_PREFERENCES.tone,
  };
}

function validateFeatureSettings(
  candidate: Record<string, unknown>,
): { valid: true; value: Record<string, unknown> } | { valid: false } {
  const booleanFields = COMPOSITE_BOOLEAN_FIELDS.featureSettings;
  if (
    booleanFields.some(
      (field) =>
        Object.hasOwn(candidate, field) &&
        typeof candidate[field] !== 'boolean',
    )
  ) {
    return { valid: false };
  }

  if (
    candidate.speechVoice !== undefined &&
    typeof candidate.speechVoice !== 'string'
  )
    return { valid: false };
  if (
    candidate.speechRate !== undefined &&
    (typeof candidate.speechRate !== 'number' ||
      ![0.75, 1, 1.25, 1.5, 2].includes(candidate.speechRate))
  )
    return { valid: false };
  if (
    candidate.agentVoices !== undefined &&
    (!isRecord(candidate.agentVoices) ||
      Object.values(candidate.agentVoices).some(
        (voice) => typeof voice !== 'string',
      ))
  )
    return { valid: false };
  if (
    candidate.toastMode !== undefined &&
    candidate.toastMode !== 'all' &&
    candidate.toastMode !== 'important' &&
    candidate.toastMode !== 'quiet'
  )
    return { valid: false };
  const sounds = readNotificationSounds(candidate.notificationSounds);
  if (!sounds) return { valid: false };

  // These switches were retired; migration/import must not keep resurrecting
  // them in the canonical envelope. Preserve unknown future fields otherwise.
  const value: Record<string, unknown> = {
    ...candidate,
    notificationSounds: sounds,
  };
  for (const key of [
    'voiceModeEnabled',
    'meetingTranscriptionEnabled',
    'locationContextEnabled',
    'offlineQueueEnabled',
  ]) {
    delete value[key];
  }
  return { valid: true, value };
}

/**
 * Validates an imported `shortcutOverrides` composite: EVERY entry must be
 * a valid binding or `null` (`normalizePriorShortcutBinding` — shared with
 * the prior-root migration reader, archive#settings-revamp) or the whole
 * value is rejected, matching the field-level
 * (not per-entry) drop granularity every other composite in this module
 * uses. Valid imports are re-normalized (modifier de-dup) rather than
 * passed through raw.
 */
function validateShortcutOverrides(
  candidate: Record<string, unknown>,
): { valid: true; value: Record<string, unknown> } | { valid: false } {
  const normalized: Record<string, unknown> = {};
  for (const [id, raw] of Object.entries(candidate)) {
    const binding = normalizePriorShortcutBinding(raw);
    if (binding === undefined) return { valid: false };
    normalized[id] = binding;
  }
  return { valid: true, value: normalized };
}

const MODEL_PICKER_LIST_FIELDS = [
  'favorites',
  'recents',
  'hidden',
  'order',
] as const;

/**
 * Validates an imported `modelPickerPreferences` composite. Each of the
 * four list fields must be ABSENT or a genuine array — a present
 * wrong-TYPE field (e.g. `order: "not-an-array"`) fails the whole value
 * rather than being silently coerced to `[]` by `priorStringList` (which
 * is a lenient coercer for a value already known to be an array — see its
 * own doc comment, archive#settings-revamp).
 * A structurally-valid array is then sanitized through `priorStringList`
 * (shared with the prior-root migration reader), matching
 * `updateModelPickerPreferences`'s own 20-item `recents` cap.
 */
function validateModelPickerPreferences(
  candidate: Record<string, unknown>,
): { valid: true; value: Record<string, unknown> } | { valid: false } {
  const structurallyValid = MODEL_PICKER_LIST_FIELDS.every(
    (field) =>
      !Object.hasOwn(candidate, field) || Array.isArray(candidate[field]),
  );
  if (!structurallyValid) return { valid: false };
  return {
    valid: true,
    value: {
      favorites: priorStringList(candidate.favorites),
      recents: priorStringList(candidate.recents).slice(0, 20),
      hidden: priorStringList(candidate.hidden),
      order: priorStringList(candidate.order),
    },
  };
}

type ImportValidationOutcome<K extends keyof DeviceSettings> =
  | { valid: true; value: DeviceSettings[K] }
  | { valid: false };

/** Validates (and, for composites, default-fills) one imported value against its registry descriptor. */
/**
 * Composite records whose own parser is their import validation, as
 * `regionArrangement`'s is above: the generic composite path would accept
 * any plain object. Keyed by setting so the parsed value is typed as that
 * setting's without a cast. The parser also drops entries past the record's
 * bound (#3051).
 */
const COMPOSITE_RECORD_PARSERS: {
  [K in keyof DeviceSettings]?: (
    candidate: unknown,
  ) => DeviceSettings[K] | null;
} = { layoutPanels: parseLayoutPanelsRecord };

function validateImportedValue<K extends keyof DeviceSettings>(
  definition: DeviceSettingDefinition<K>,
  candidate: unknown,
): ImportValidationOutcome<K> {
  const descriptor = definition.descriptor;
  switch (descriptor.kind) {
    case 'boolean':
      return typeof candidate === 'boolean'
        ? { valid: true, value: candidate as DeviceSettings[K] }
        : { valid: false };
    case 'enum':
      return typeof candidate === 'string' &&
        (descriptor.values as readonly string[]).includes(candidate)
        ? { valid: true, value: candidate as DeviceSettings[K] }
        : { valid: false };
    case 'string':
      if (candidate === null) {
        // A string-kind setting whose default is `null` is nullable, and
        // `null` is its legitimate unset value: `accentColor` ("no
        // override"), `chatDockProjectSlug` ("no project bound",
        // archive#4525), and the color-theme flavor and accent ("the
        // family default"). Derived from the registry rather than listed
        // here, so a new nullable setting cannot be forgotten.
        return definition.defaultValue === null
          ? { valid: true, value: null as DeviceSettings[K] }
          : { valid: false };
      }
      // The descriptor's bounds are part of what an import must satisfy;
      // the color-theme ids share the account server's pattern, so an
      // imported value is never one that fails the whole account patch.
      if (
        typeof candidate !== 'string' ||
        (descriptor.minLength !== undefined &&
          candidate.length < descriptor.minLength) ||
        (descriptor.maxLength !== undefined &&
          candidate.length > descriptor.maxLength) ||
        (descriptor.pattern !== undefined &&
          !new RegExp(descriptor.pattern).test(candidate))
      )
        return { valid: false };
      return { valid: true, value: candidate as DeviceSettings[K] };
    case 'number': {
      if (candidate === null) {
        return definition.defaultValue === null
          ? { valid: true, value: null as DeviceSettings[K] }
          : { valid: false };
      }
      if (typeof candidate !== 'number' || !Number.isFinite(candidate)) {
        return { valid: false };
      }
      // archive#settings-revamp: an in-bounds
      // check was missing entirely — an imported `chatFontSize: 5000` (or
      // `-12`, or `3.7` against an `integer: true` descriptor) landed
      // unclamped into an inline `fontSize` style (ChatSettingsPanel's A−/A+
      // clamp is client-side only, not re-applied to an imported value).
      // Out-of-bounds/non-integer is dropped into `droppedKeys` — the
      // established import contract (every other kind fails the whole value
      // rather than silently coercing it into range).
      if (descriptor.integer && !Number.isInteger(candidate)) {
        return { valid: false };
      }
      if (descriptor.min !== undefined && candidate < descriptor.min) {
        return { valid: false };
      }
      if (descriptor.max !== undefined && candidate > descriptor.max) {
        return { valid: false };
      }
      return { valid: true, value: candidate as DeviceSettings[K] };
    }
    case 'composite': {
      if (!isRecord(candidate)) return { valid: false };

      if (
        definition.key === 'accountDisplay' &&
        !Object.values(candidate).every((value) => typeof value === 'string')
      ) {
        return { valid: false };
      }
      if (definition.key === 'featureSettings') {
        const outcome = validateFeatureSettings(candidate);
        return outcome.valid
          ? {
              valid: true,
              value: {
                ...(definition.defaultValue as object),
                ...outcome.value,
              } as unknown as DeviceSettings[K],
            }
          : { valid: false };
      }

      if (
        definition.key === 'shortcutOverrides' ||
        definition.key === 'skillShortcuts'
      ) {
        const outcome = validateShortcutOverrides(candidate);
        return outcome.valid
          ? {
              valid: true,
              value: outcome.value as unknown as DeviceSettings[K],
            }
          : { valid: false };
      }
      if (definition.key === 'modelPickerPreferences') {
        const outcome = validateModelPickerPreferences(candidate);
        return outcome.valid
          ? {
              valid: true,
              value: outcome.value as unknown as DeviceSettings[K],
            }
          : { valid: false };
      }
      if (definition.key === 'regionArrangement') {
        // #928 D: the record's own parser is its only shape validation (the
        // generic composite path below would accept any plain object). An
        // unrecognisable record is dropped; a readable one is canonicalized,
        // so a retired surface or an undeclared placement lands as an empty
        // region rather than as bytes every later read has to re-reject.
        const parsed = parseRegionArrangementRecord(candidate);
        return parsed
          ? {
              valid: true,
              value: toRegionArrangementRecord(
                parsed,
              ) as unknown as DeviceSettings[K],
            }
          : { valid: false };
      }
      const recordParser = COMPOSITE_RECORD_PARSERS[definition.key];
      if (recordParser) {
        const parsed = recordParser(candidate);
        return parsed === null
          ? { valid: false }
          : { valid: true, value: parsed };
      }

      const sectionIds =
        definition.key === 'inboxSections'
          ? INBOX_SECTION_IDS
          : definition.key === 'sidebarSections'
            ? SIDEBAR_SECTION_IDS
            : undefined;
      if (sectionIds && Object.hasOwn(candidate, 'order')) {
        const order = candidate.order;
        if (
          !Array.isArray(order) ||
          order.length > sectionIds.length ||
          new Set(order).size !== order.length ||
          order.some((id) => !sectionIds.some((known) => known === id))
        )
          return { valid: false };
      }
      const fields = COMPOSITE_BOOLEAN_FIELDS[definition.key];
      const structurallyValid =
        !fields ||
        fields.every(
          (field) =>
            !Object.hasOwn(candidate, field) ||
            typeof candidate[field] === 'boolean',
        );
      if (!structurallyValid) return { valid: false };
      return {
        valid: true,
        value: {
          ...(definition.defaultValue as object),
          ...candidate,
        } as unknown as DeviceSettings[K],
      };
    }
    default:
      return { valid: false };
  }
}

/** Registry-driven filter for an imported `values` object: valid entries pass through (composites default-filled), invalid ones are dropped and reported. */
function sanitizeImportedValues(values: unknown): {
  values: Partial<DeviceSettings>;
  droppedKeys: (keyof DeviceSettings)[];
} {
  const result: Partial<DeviceSettings> = {};
  const droppedKeys: (keyof DeviceSettings)[] = [];
  if (!isRecord(values)) return { values: result, droppedKeys };

  for (const definition of DEVICE_SETTINGS_REGISTRY) {
    if (!Object.hasOwn(values, definition.key)) continue;
    const candidate = values[definition.key as string];
    const outcome = validateImportedValue(definition, candidate);
    if (outcome.valid) {
      (result as Record<string, unknown>)[definition.key] = outcome.value;
    } else {
      droppedKeys.push(definition.key);
    }
  }
  return { values: result, droppedKeys };
}

function isPlainEnvelopeShape(value: unknown): value is DeviceSettingsEnvelope {
  return (
    isRecord(value) &&
    typeof value.version === 'number' &&
    isRecord(value.values)
  );
}

/** Compares two resolved device-setting values (primitives or the small composite objects) for the same-value no-op check in `set`. */
function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    a !== null &&
    b !== null &&
    typeof a === 'object' &&
    typeof b === 'object'
  ) {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * v1 -> v2 (archive#settings-revamp): for every
 * `priorRead`-bearing registry entry MISSING from an existing v1 envelope,
 * read its shared prior settings root, extract the value, and fold it in — the
 * targeted backfill for devices that already have a (slice-2, pre-slice-3)
 * envelope and therefore never run `migrateFromPriorStorage` at all.
 *
 * Mirrors `migrateFromPriorStorage`'s own quota-lossless contract: the migrated
 * envelope (with backfilled values, in memory) is always returned so this
 * session serves correct values either way; the shared prior settings root is
 * removed ONLY once the write of the migrated envelope is CONFIRMED to have
 * landed. A write failure leaves the prior settings root in place so the next call
 * retries from scratch (same "degraded but lossless" shape as
 * `migrateFromPriorStorage`). When there is nothing to backfill (no missing key,
 * or a missing key with no prior settings root data to recover), this is a clean,
 * write-free version bump.
 */
function migrateEnvelopeV1ToV2(
  envelope: DeviceSettingsEnvelope,
): DeviceSettingsEnvelope {
  const missingPriorReadDefinitions = DEVICE_SETTINGS_REGISTRY.filter(
    (definition) =>
      definition.priorRead && !Object.hasOwn(envelope.values, definition.key),
  );
  if (missingPriorReadDefinitions.length === 0) {
    return { ...envelope, version: 2 };
  }

  const sharedRootCache = new Map<string, Record<string, unknown> | null>();
  const backfilled: Partial<DeviceSettings> = {};
  const consumedPriorKeys = new Set<string>();
  for (const definition of missingPriorReadDefinitions) {
    // Every `priorRead`-bearing entry declares its shared `priorStorageKey`
    // (see that field's doc comment) — this guard is only for the type
    // (archive#settings-revamp made the field optional for the
    // no-prior-key entries added that slice, none of which declare
    // `priorRead`).
    const priorStorageKey = definition.priorStorageKey;
    if (!priorStorageKey) continue;
    if (!sharedRootCache.has(priorStorageKey)) {
      sharedRootCache.set(
        priorStorageKey,
        parsePriorSettingsRoot(readRaw(priorStorageKey)),
      );
    }
    const root = sharedRootCache.get(priorStorageKey);
    if (!root) continue;
    const extracted = definition.priorRead!(root);
    if (extracted === undefined) continue;
    (backfilled as Record<string, unknown>)[definition.key] = extracted;
    consumedPriorKeys.add(priorStorageKey);
  }

  const migrated: DeviceSettingsEnvelope = {
    version: 2,
    values: { ...envelope.values, ...backfilled },
  };

  // Nothing recovered from a prior settings root — a clean version bump, no I/O.
  if (consumedPriorKeys.size === 0) {
    return migrated;
  }

  const persisted = writeRaw(ENVELOPE_STORAGE_KEY, JSON.stringify(migrated));
  if (persisted) {
    for (const priorKey of consumedPriorKeys) removeRaw(priorKey);
  }
  return migrated;
}

/**
 * Version-migration ladder. Any envelope at or above the current version,
 * or with an unrecognized/malformed shape, is treated conservatively rather
 * than thrown away wholesale: unrecognized shapes fall back to an empty,
 * current-version envelope. (`importEnvelope` rejects a genuinely-future
 * version with a thrown error BEFORE calling this — so by
 * the time a future version reaches this loop it is only ever from the
 * general boot-time load path, which must never throw.)
 */
/** Retire the pre-release, globally scoped panel preference without guessing a Layout. */
function migrateEnvelopeV2ToV3(
  envelope: DeviceSettingsEnvelope,
): DeviceSettingsEnvelope {
  const values: Record<string, unknown> = { ...envelope.values };
  delete values.codingPanels;
  return { version: 3, values };
}

function runMigrationLadder(raw: unknown): DeviceSettingsEnvelope {
  if (!isPlainEnvelopeShape(raw)) {
    return { version: CURRENT_ENVELOPE_VERSION, values: {} };
  }
  let envelope: DeviceSettingsEnvelope = raw;
  while (envelope.version < CURRENT_ENVELOPE_VERSION) {
    switch (envelope.version) {
      case 1:
        envelope = migrateEnvelopeV1ToV2(envelope);
        break;
      case 2:
        envelope = migrateEnvelopeV2ToV3(envelope);
        break;
      case 3: {
        const features = envelope.values.featureSettings;
        const notificationSounds = readNotificationSounds(
          features?.notificationSounds,
        );
        envelope = { ...envelope, version: 4 };
        if (features && notificationSounds) {
          envelope.values = {
            ...envelope.values,
            featureSettings: { ...features, notificationSounds },
          };
        }
        break;
      }
      case 4: {
        const { showEstimatedCosts, ...values } =
          envelope.values as Partial<DeviceSettings> & {
            showEstimatedCosts?: unknown;
          };
        if (typeof showEstimatedCosts === 'boolean')
          values.replySignature = {
            ...values.replySignature,
            estimates: showEstimatedCosts,
          };
        envelope = { version: 5, values };
        break;
      }
      default:
        envelope = { ...envelope, version: envelope.version + 1 };
    }
  }
  return envelope;
}

const DEFINITIONS_BY_KEY = new Map(
  DEVICE_SETTINGS_REGISTRY.map((definition) => [definition.key, definition]),
);

class DeviceSettingsStore {
  private persistenceFailed = false;
  private account:
    | {
        values: AccountPreferences | undefined;
        write: (patch: AccountPreferencesPatch) => void;
        writable: boolean;
        /** A definite no-person answer arrived while bound: hold nothing. */
        released: boolean;
      }
    | undefined;
  /**
   * The account whose binding ended released, for a re-bind in the same
   * microtask (the boundary's effect cleanup and re-run happen in one
   * synchronous React commit): it inherits the release. Cleared in a
   * microtask, so a later sign-in holds again.
   */
  private releasedRebind: { owner: string | undefined } | undefined;
  private envelope: DeviceSettingsEnvelope;
  private snapshot: DeviceSettings;
  private listeners = new Set<Listener>();
  private hydratedState: boolean;
  /**
   * The account appearance this device last rendered, in force until this
   * page knows whose appearance applies (lib/appearance-cache.ts).
   */
  private bootAppearance: Appearance | null = null;
  /**
   * Whose appearance `bootAppearance` holds when the account binding set it
   * (its authority namespace); `null` for the startup cache, which is per
   * origin. A binding for a different namespace releases a held appearance.
   */
  private bootAppearanceOwner: string | null = null;

  constructor() {
    // Hydration is synchronous in this environment (localStorage reads are
    // sync, there is no SSR boundary) — the flag still exists as its own
    // piece of state so consumers have an explicit "have we resolved
    // storage yet" signal rather than assuming it, and so a future
    // genuinely-async source (e.g. a native bridge) has somewhere to report
    // through without changing the public shape.
    this.hydratedState = false;
    this.envelope = this.loadOrMigrate();
    this.bootAppearance = bootAppearanceFrom(readAppearanceCache());
    this.snapshot = this.resolve();
    this.hydratedState = true;

    // Cross-tab live sync + migration self-heal. Per spec (and
    // MDN), the `storage` event never fires in the document that made the
    // write — only in OTHER same-origin tabs/windows/iframes — so this
    // cannot loop on our own writes; no self-write guard is needed.
    if (hasLocalStorage() && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', this.handleStorageEvent);
    }
  }

  private loadOrMigrate(): DeviceSettingsEnvelope {
    const raw = readRaw(ENVELOPE_STORAGE_KEY);
    if (raw !== null) {
      try {
        const decoded: unknown = JSON.parse(raw);
        const migrated = runMigrationLadder(decoded);
        if (
          isPlainEnvelopeShape(decoded) &&
          decoded.version < CURRENT_ENVELOPE_VERSION
        ) {
          writeRaw(ENVELOPE_STORAGE_KEY, JSON.stringify(migrated));
        }
        return migrated;
      } catch {
        return { version: CURRENT_ENVELOPE_VERSION, values: {} };
      }
    }
    return this.migrateFromPriorStorage();
  }

  /**
   * One-time: fold every present prior key into a new envelope. Prior
   * keys are removed ONLY once the envelope write is confirmed to have
   * landed (archive#settings-revamp) — `writeRaw`
   * used to be called and its result ignored, so a quota-full browser lost
   * every migrated setting permanently the moment this ran: the envelope
   * silently failed to persist, then the prior keys were deleted anyway.
   * On a failed write the prior keys stay in place (so the next boot's
   * migration retries from scratch) and this session still serves the
   * parsed values from memory via the returned envelope — degraded (every
   * write this session likely keeps failing for the same reason) but
   * lossless.
   */
  private migrateFromPriorStorage(): DeviceSettingsEnvelope {
    const values: Partial<DeviceSettings> = {};
    // A Set: entries sharing one priorStorageKey (archive#settings-revamp
    // slice 3 archive#1359 convergence — `shortcutOverrides`/`modelPickerPreferences`
    // both read `station.device-settings`) must only queue that key once.
    const migratedPriorKeys = new Set<string>();
    // Parsed-once cache for shared-root (`priorRead`) keys, keyed by
    // `priorStorageKey` — avoids re-reading/re-parsing the same raw value
    // once per sharer.
    const sharedRootCache = new Map<string, Record<string, unknown> | null>();

    for (const definition of DEVICE_SETTINGS_REGISTRY) {
      // archive#settings-revamp: a setting with neither `priorRead`
      // nor `priorStorageKey` was never persisted pre-unification (e.g.
      // `chatFontSize`) — nothing to migrate for it.
      if (!definition.priorRead && !definition.priorStorageKey) continue;

      if (definition.priorRead) {
        const priorStorageKey = definition.priorStorageKey;
        if (!priorStorageKey) continue;
        if (!sharedRootCache.has(priorStorageKey)) {
          sharedRootCache.set(
            priorStorageKey,
            parsePriorSettingsRoot(readRaw(priorStorageKey)),
          );
        }
        const root = sharedRootCache.get(priorStorageKey);
        if (!root) continue;
        const extracted = definition.priorRead(root);
        if (extracted === undefined) continue;
        (values as Record<string, unknown>)[definition.key] = extracted;
        migratedPriorKeys.add(priorStorageKey);
        continue;
      }

      const priorStorageKey = definition.priorStorageKey as string;
      const priorRaw = readRaw(priorStorageKey);
      if (priorRaw === null) continue;
      (values as Record<string, unknown>)[definition.key] = parsePriorValue(
        definition.descriptor,
        priorRaw,
        definition.defaultValue,
      );
      if (definition.key === 'featureSettings') {
        const normalized = validateImportedValue(
          definition,
          values.featureSettings,
        );
        values.featureSettings = normalized.valid
          ? (normalized.value as DeviceSettings['featureSettings'])
          : (definition.defaultValue as DeviceSettings['featureSettings']);
      }
      migratedPriorKeys.add(priorStorageKey);
    }

    const envelope: DeviceSettingsEnvelope = {
      version: CURRENT_ENVELOPE_VERSION,
      values,
    };
    const persisted = writeRaw(ENVELOPE_STORAGE_KEY, JSON.stringify(envelope));
    if (persisted) {
      for (const priorKey of migratedPriorKeys) removeRaw(priorKey);
    }
    return envelope;
  }

  /** Re-reads the persisted envelope fresh (this store's read-merge-write basis); falls back to the in-memory envelope when storage has nothing (or nothing readable) yet — e.g. a still-failing quota-full write from `migrateFromPriorStorage`. */
  private readPersistedEnvelope(): DeviceSettingsEnvelope {
    const raw = readRaw(ENVELOPE_STORAGE_KEY);
    if (raw === null) return this.envelope;
    try {
      return runMigrationLadder(JSON.parse(raw));
    } catch {
      return this.envelope;
    }
  }

  private resolveValue<K extends keyof DeviceSettings>(
    envelope: DeviceSettingsEnvelope,
    key: K,
  ): DeviceSettings[K] {
    return Object.hasOwn(envelope.values, key)
      ? ((envelope.values as Record<string, unknown>)[key] as DeviceSettings[K])
      : (DEFINITIONS_BY_KEY.get(key)!.defaultValue as DeviceSettings[K]);
  }

  private resolve(): DeviceSettings {
    const result = {} as Record<string, unknown>;
    for (const definition of DEVICE_SETTINGS_REGISTRY) {
      result[definition.key] = this.resolveValue(this.envelope, definition.key);
    }
    if (this.account?.values) {
      for (const key of ACCOUNT_PREFERENCE_KEYS) {
        result[key] = Object.hasOwn(this.account.values, key)
          ? this.account.values[key]
          : DEFINITIONS_BY_KEY.get(key)!.defaultValue;
      }
      const features = {
        ...this.resolveValue(this.envelope, 'featureSettings'),
      };
      for (const key of ['smoothReveal', 'bufferedDelivery'] as const) {
        features[key] =
          this.account.values[key] ??
          (
            DEFINITIONS_BY_KEY.get('featureSettings')!
              .defaultValue as DeviceSettings['featureSettings']
          )[key];
      }
      result.featureSettings = features;
    }
    if (!this.account?.values && this.bootAppearance)
      for (const key of APPEARANCE_KEYS) result[key] = this.bootAppearance[key];
    return result as unknown as DeviceSettings;
  }

  private persist(): void {
    this.persistenceFailed = !writeRaw(
      ENVELOPE_STORAGE_KEY,
      JSON.stringify(this.envelope),
    );
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener());
    // archive#settings-revamp (archive#1359 convergence): archive#1359's own
    // window-event name, kept as a generic "envelope changed" broadcast so
    // pre-convergence consumers that still listen for it directly
    // (`KeyboardShortcutsContext.tsx`, `modelPickerPreferences.ts`'s
    // `subscribe`) via
    // `shortcutPreferences.ts`/`modelPickerPreferences.ts` re-exports need
    // no changes.
    if (hasLocalStorage() && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event(PRIOR_DEVICE_SETTINGS_EVENT));
    }
  }

  /** Adopts a freshly-computed envelope: sets it as current, re-resolves the snapshot, persists, and notifies. The one mutation path every public writer funnels through. */
  private applyEnvelope(envelope: DeviceSettingsEnvelope): void {
    this.envelope = envelope;
    this.snapshot = this.resolve();
    this.persist();
    this.notify();
  }

  private handleStorageEvent = (event: StorageEvent): void => {
    if (event.key !== ENVELOPE_STORAGE_KEY) return;
    const raw = event.newValue;
    if (raw === null) {
      this.envelope = { version: CURRENT_ENVELOPE_VERSION, values: {} };
    } else {
      try {
        this.envelope = runMigrationLadder(JSON.parse(raw));
      } catch {
        return; // Malformed external write — ignore, keep current state.
      }
    }
    this.snapshot = this.resolve();
    this.notify();
  };

  /**
   * Re-read the envelope from localStorage (running migration if the
   * envelope is absent), replace the in-memory state, and notify. This is
   * the same refresh the cross-tab `storage` listener performs, exposed for
   * callers that mutate localStorage outside the store's own API — chiefly
   * consumer TESTS that isolate with `localStorage.clear` in beforeEach:
   * the old per-key readers re-read localStorage on every mount, so
   * `clear` alone reset them, but this module-singleton's in-memory state
   * survives across tests unless explicitly reloaded (found via
   * ChatDockInboxPanel.test.tsx after the archive#1311 snooze tests landed).
   */
  reloadFromStorage = (): void => {
    this.envelope = this.loadOrMigrate();
    this.bootAppearance = bootAppearanceFrom(readAppearanceCache());
    this.bootAppearanceOwner = null;
    this.snapshot = this.resolve();
    this.notify();
  };

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): DeviceSettings => this.snapshot;

  isHydrated = (): boolean => this.hydratedState;

  isPersistenceFailed = (): boolean => this.persistenceFailed;

  getEnvelope = (): DeviceSettingsEnvelope => this.envelope;

  /** Never clear a newer local edit while an account import was in flight. */
  finishAnswerImport = (choice: DeviceSettings['replySignature']): void => {
    const fresh = this.readPersistedEnvelope();
    if (!valuesEqual(fresh.values.replySignature, choice)) return;
    delete fresh.values.replySignature;
    this.applyEnvelope(fresh);
  };

  /** Where the resolved appearance comes from right now. */
  getAppearanceSource = (): AppearanceSource | 'cache' =>
    this.account?.values ? 'account' : this.bootAppearance ? 'cache' : 'device';

  /**
   * The account boundary found no person (or the device's own appearance was
   * chosen): stop showing the cached account appearance.
   */
  releaseBootAppearance = (): void => {
    // Signed out while the account boundary is still mounted (an in-app
    // sign-out): when it unmounts it must not hold this person's appearance.
    if (this.account) this.account.released = true;
    if (!this.bootAppearance) return;
    this.bootAppearance = null;
    this.bootAppearanceOwner = null;
    this.snapshot = this.resolve();
    this.notify();
  };

  /** A device write to an appearance key is a choice: the cache yields to it. */
  private yieldBootAppearance(keys: readonly string[]): void {
    if (
      this.bootAppearance &&
      keys.some((key) => (APPEARANCE_KEYS as readonly string[]).includes(key))
    ) {
      this.bootAppearance = null;
      this.bootAppearanceOwner = null;
    }
  }

  /** Account values never enter the origin-wide device envelope. */
  bindAccountPreferences = (
    values: AccountPreferences | undefined,
    write: (patch: AccountPreferencesPatch) => void,
    writable = true,
    owner?: string,
  ): (() => void) => {
    const binding = {
      values,
      write,
      writable,
      released:
        this.releasedRebind !== undefined &&
        this.releasedRebind.owner === owner,
    };
    this.account = binding;
    // An appearance held for one account never stands in for another.
    if (
      this.bootAppearanceOwner !== null &&
      owner !== this.bootAppearanceOwner
    ) {
      this.bootAppearance = null;
      this.bootAppearanceOwner = null;
    }
    // The account answered: its values, not the cache, are the appearance
    // from here on, including after this binding ends.
    if (values) {
      this.bootAppearance = null;
      this.bootAppearanceOwner = null;
    }
    this.snapshot = this.resolve();
    this.notify();
    return () => {
      if (this.account !== binding) return;
      // The binding ends whenever the account boundary unmounts: sign-out,
      // but also an authority re-check after a dropped connection, which
      // remounts it moments later. Neither is a definite "no person" by
      // itself, so the account's appearance is held, exactly like the boot
      // cache, until the account answers again, the device's own appearance
      // is chosen, or a definite no-person answer releases it.
      if (binding.released) {
        const marker = { owner };
        this.releasedRebind = marker;
        queueMicrotask(() => {
          if (this.releasedRebind === marker) this.releasedRebind = undefined;
        });
      } else if (binding.values) {
        const {
          theme,
          colorTheme,
          colorThemeFlavor,
          colorThemeAccent,
          density,
          motion,
        } = this.snapshot;
        this.bootAppearance = {
          theme,
          colorTheme,
          colorThemeFlavor,
          colorThemeAccent,
          density,
          motion,
        };
        this.bootAppearanceOwner = owner ?? null;
      }
      this.account = undefined;
      this.snapshot = this.resolve();
      this.notify();
    };
  };

  private writeAccountPatch(input: AccountPreferencesPatch): void {
    const account = this.account;
    if (!account) return;
    // System is the absence of a saved mode, never a stored value (#4407).
    const patch: AccountPreferencesPatch =
      (input.theme as string | null | undefined) === 'system'
        ? { ...input, theme: null }
        : input;
    if (account.writable && account.values) {
      account.values = applyAccountPreferencePatch(account.values, patch);
      this.snapshot = this.resolve();
      this.notify();
    }
    account.write(patch);
  }

  /**
   * Adopts an imported envelope wholesale: throws
   * `DeviceSettingsImportVersionError` for a version newer than this app
   * understands rather than importing it unchanged; every present,
   * registry-known value is validated against its descriptor — invalid
   * ones (wrong type, `null` for a non-nullable field, a malformed
   * composite) are dropped rather than merged, and returned in the result
   * so the caller can report them.
   */
  importEnvelope = (input: unknown): DeviceSettingsImportResult => {
    const candidateVersion = isRecord(input) ? input.version : undefined;
    if (
      typeof candidateVersion === 'number' &&
      candidateVersion > CURRENT_ENVELOPE_VERSION
    ) {
      throw new DeviceSettingsImportVersionError(candidateVersion);
    }
    const laddered = runMigrationLadder(input);
    const { values, droppedKeys } = sanitizeImportedValues(laddered.values);
    this.yieldBootAppearance(Object.keys(values));
    this.applyEnvelope({ version: CURRENT_ENVELOPE_VERSION, values });
    return { droppedKeys };
  };

  /** Shallow-merges a partial value set into the FRESHLY-read persisted envelope (read-merge-write, not a blind overwrite from this tab's stale snapshot). */
  merge = (partial: Partial<DeviceSettings>): void => {
    if (this.account) {
      const device = { ...partial };
      const patch: AccountPreferencesPatch = {};
      for (const key of ACCOUNT_PREFERENCE_KEYS) {
        if (!Object.hasOwn(device, key)) continue;
        Object.assign(patch, { [key]: device[key] });
        delete device[key];
      }
      if (Object.keys(patch).length > 0) this.writeAccountPatch(patch);
      if (Object.keys(device).length === 0) return;
      partial = device;
    }
    const fresh = this.readPersistedEnvelope();
    this.yieldBootAppearance(Object.keys(partial));
    this.applyEnvelope({
      ...fresh,
      values: { ...fresh.values, ...partial },
    });
  };

  get = <K extends keyof DeviceSettings>(key: K): DeviceSettings[K] =>
    this.snapshot[key];

  /** Transform one setting from its current persisted value, including unseen cross-tab changes. */
  update = <K extends keyof DeviceSettings>(
    key: K,
    transform: (current: DeviceSettings[K]) => DeviceSettings[K],
  ): void => {
    const fresh = this.readPersistedEnvelope();
    const current =
      this.account &&
      ACCOUNT_PREFERENCE_KEYS.some((candidate) => candidate === key)
        ? this.snapshot[key]
        : this.resolveValue(fresh, key);
    this.set(key, transform(current));
  };

  /** Read-merge-write; a value equal to the current FRESH value is a true no-op — no snapshot replacement, no persist, no notify. */
  set = <K extends keyof DeviceSettings>(
    key: K,
    value: DeviceSettings[K],
  ): void => {
    // Choosing System clears a saved light or dark choice rather than
    // storing `system`: an older client or server knows only light and dark
    // and reads the absence as "no choice" (#4407).
    if (key === 'theme' && value === 'system') {
      this.reset('theme');
      return;
    }
    if (
      this.account &&
      ACCOUNT_PREFERENCE_KEYS.some((candidate) => candidate === key)
    ) {
      if (!valuesEqual(this.snapshot[key], value))
        this.writeAccountPatch({ [key]: value });
      return;
    }
    if (this.account && key === 'featureSettings') {
      const features = value as DeviceSettings['featureSettings'];
      const patch: AccountPreferencesPatch = {};
      for (const field of ['smoothReveal', 'bufferedDelivery'] as const) {
        if (features[field] !== this.snapshot.featureSettings[field])
          patch[field] = features[field] ?? null;
      }
      if (Object.keys(patch).length > 0) this.writeAccountPatch(patch);
      value = {
        ...features,
        smoothReveal: this.resolveValue(this.envelope, 'featureSettings')
          .smoothReveal,
        bufferedDelivery: this.resolveValue(this.envelope, 'featureSettings')
          .bufferedDelivery,
      } as DeviceSettings[K];
    }
    const fresh = this.readPersistedEnvelope();
    const currentValue = this.resolveValue(fresh, key);
    if (this.bootAppearance && APPEARANCE_KEYS.some((k) => k === key)) {
      // Even an unchanged device value is chosen over the cached one.
      this.yieldBootAppearance([key]);
      if (valuesEqual(currentValue, value)) {
        this.snapshot = this.resolve();
        this.notify();
        return;
      }
    }
    if (valuesEqual(currentValue, value)) return;

    this.applyEnvelope({
      ...fresh,
      values: { ...fresh.values, [key]: value },
    });
  };

  /** Clears an explicit override, falling back to the registry default. Read-merge-write. */
  reset = <K extends keyof DeviceSettings>(key: K): void => {
    this.resetMany([key]);
  };

  /**
   * Clears several overrides in ONE read-merge-write: one persist, one
   * notify, one snapshot. "Restore device defaults" called `reset` per key,
   * which re-read and re-wrote the envelope N times and published N
   * intermediate snapshots — every subscriber re-rendered against a device
   * that was only partly restored (#2144 slice 6 fix round 1).
   *
   * Keys holding no explicit override are skipped, so an all-default set is
   * the same true no-op `reset` already was.
   */
  resetMany = (keys: readonly (keyof DeviceSettings)[]): void => {
    if (this.account) {
      const patch: AccountPreferencesPatch = {};
      for (const key of ACCOUNT_PREFERENCE_KEYS)
        if (keys.includes(key)) patch[key] = null;
      if (Object.keys(patch).length > 0) this.writeAccountPatch(patch);
      keys = keys.filter(
        (key) =>
          !ACCOUNT_PREFERENCE_KEYS.some((candidate) => candidate === key),
      );
    }
    const fresh = this.readPersistedEnvelope();
    if (
      this.bootAppearance &&
      keys.some((key) => APPEARANCE_KEYS.some((k) => k === key))
    ) {
      this.yieldBootAppearance(keys);
      this.snapshot = this.resolve();
      this.notify();
    }
    const stored = keys.filter((key) => Object.hasOwn(fresh.values, key));
    if (stored.length === 0) return;
    const nextValues = { ...fresh.values };
    for (const key of stored) delete nextValues[key];
    this.applyEnvelope({ ...fresh, values: nextValues });
  };
}

export const deviceSettingsStore = new DeviceSettingsStore();

/**
 * Pure, unit-testable boot-time theme resolution used by `main.tsx`'s
 * pre-render fast path (extracted so the fast path itself stays a couple of
 * lines). Reads the new envelope first (post-migration browsers); falls
 * back to the prior raw `theme` key for the one load where a pre-migration
 * browser hits this before the store singleton above has had a chance to
 * migrate it. Never throws on malformed input.
 */
export function resolveBootTheme(
  envelopeRaw: string | null,
  priorRaw: string | null,
  appearanceRaw: string | null = null,
  prefersLight: boolean = systemPrefersLight(),
): 'light' | 'dark' {
  // The account appearance this device last rendered wins, as in
  // startup-theme.js (lib/appearance-cache.ts).
  const cached = bootAppearanceFrom(appearanceRaw);
  if (cached) return resolveThemeMode(cached.theme, prefersLight);
  if (envelopeRaw !== null) {
    try {
      const parsed = JSON.parse(envelopeRaw);
      const theme = parsed?.values?.theme;
      if (theme === 'light' || theme === 'dark' || theme === 'system')
        return resolveThemeMode(theme, prefersLight);
    } catch {
      // Fall through to the prior/default path below.
    }
  }
  if (priorRaw === 'light' || priorRaw === 'dark') return priorRaw;
  // No saved choice: System, the default (#4407).
  return resolveThemeMode('system', prefersLight);
}

/**
 * Same envelope-then-prior-setting read order as `resolveBootTheme`, for the
 * accent-color pre-render fast path in `main.tsx`. Returns `null` (no
 * accent override) rather than throwing on malformed input.
 */
export function resolveBootAccentColor(
  envelopeRaw: string | null,
  priorRaw: string | null,
): string | null {
  if (envelopeRaw !== null) {
    try {
      const parsed = JSON.parse(envelopeRaw);
      const accentColor = parsed?.values?.accentColor;
      if (typeof accentColor === 'string' && accentColor) return accentColor;
      if (Object.hasOwn(parsed?.values ?? {}, 'accentColor')) return null;
    } catch {
      // Fall through to the prior/default path below.
    }
  }
  return priorRaw || null;
}
