import {
  DEVICE_SETTINGS_REGISTRY,
  type DeviceSettingDefinition,
  type DeviceSettings,
  INBOX_SECTION_IDS,
  NOTIFICATION_SOUND_CATEGORIES,
  NOTIFICATION_SOUND_VALUES,
  type NotificationSound,
  normalizePriorShortcutBinding,
  priorStringList,
} from '@kontourai/station-contracts/device-settings';
import {
  isInterruptionChoices,
  isSnoozeShortcuts,
} from '@kontourai/station-contracts/interruptions';
import {
  parseRegionArrangementRecord,
  toRegionArrangementRecord,
} from '../regions/region-arrangement-record';
import { isRecord } from '../utils/isRecord';
import { deviceSettingsStore } from './device-settings-store';
import { parseLayoutPanelsRecord } from './layout-panels-record';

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
  sidebarSections: [
    'openChatsCollapsed',
    'openChatsHidden',
    'draftsCollapsed',
    'draftsHidden',
  ],
};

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

  const sounds = candidate.notificationSounds;
  if (sounds !== undefined) {
    if (!isRecord(sounds)) return { valid: false };
    for (const category of NOTIFICATION_SOUND_CATEGORIES) {
      if (
        Object.hasOwn(sounds, category) &&
        !NOTIFICATION_SOUND_VALUES.includes(
          sounds[category] as NotificationSound,
        )
      ) {
        return { valid: false };
      }
    }
  }

  // These switches were retired; migration/import must not keep resurrecting
  // them in the canonical envelope. Preserve unknown future fields otherwise.
  const value = { ...candidate };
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
      if (definition.key === 'snoozeShortcuts') {
        return isSnoozeShortcuts(candidate)
          ? { valid: true, value: candidate as DeviceSettings[K] }
          : { valid: false };
      }
      if (definition.key === 'interruptions') {
        return isInterruptionChoices(candidate)
          ? { valid: true, value: candidate as DeviceSettings[K] }
          : { valid: false };
      }
      if (!isRecord(candidate)) return { valid: false };

      if (definition.key === 'featureSettings') {
        const outcome = validateFeatureSettings(candidate);
        return outcome.valid
          ? {
              valid: true,
              value: {
                ...(definition.defaultValue as object),
                ...outcome.value,
                notificationSounds: {
                  ...(
                    definition.defaultValue as DeviceSettings['featureSettings']
                  ).notificationSounds,
                  ...(outcome.value.notificationSounds as object | undefined),
                },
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

      if (
        definition.key === 'inboxSections' &&
        Object.hasOwn(candidate, 'order')
      ) {
        const order = candidate.order;
        if (
          !Array.isArray(order) ||
          order.length > INBOX_SECTION_IDS.length ||
          new Set(order).size !== order.length ||
          order.some((id) => !INBOX_SECTION_IDS.some((known) => known === id))
        )
          return { valid: false };
      }
      const fields = COMPOSITE_BOOLEAN_FIELDS[definition.key as string];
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

export function importDeviceSettingsEnvelope(input: unknown) {
  return deviceSettingsStore.importEnvelope(input, sanitizeImportedValues);
}
