import type { DeviceSettings } from './device-settings.js';
import type { InterruptionChoice } from './interruptions.js';
import type { ApprovalMode } from './provider.js';

/** Portable choices; device capabilities, grants and geometry are deliberately absent. */
export const ACCOUNT_PREFERENCE_KEYS = [
  'theme',
  'accentColor',
  'colorTheme',
  'colorThemeFlavor',
  'colorThemeAccent',
  'density',
  'motion',
  'diffStyle',
  'diffWrap',
  'chatShowReasoning',
  'chatShowToolDetails',
  'chatFontSize',
  'chatAnswerWidth',
  'chatDockAutoHide',
  'confirmConversationDelete',
  'developerToolsEnabled',
  'modelPickerPreferences',
  'interruptions',
  'snoozeShortcuts',
] as const satisfies readonly (keyof DeviceSettings)[];

export type PortableSettingKey = (typeof ACCOUNT_PREFERENCE_KEYS)[number];
export function isInterruptionPreferenceKey(
  key: string,
): key is 'interruptions' | 'snoozeShortcuts' {
  return key === 'interruptions' || key === 'snoozeShortcuts';
}

export type ChatSendMode = 'queue' | 'steer';
export const LEGACY_INTERACTIVE_APPROVAL_ENGINES = [
  'codex',
  'claude',
  'muse',
] as const;
export const ADDITIONAL_INTERACTIVE_APPROVAL_ENGINES = [
  'opencode',
  'acp',
  'antigravity',
] as const;
export const INTERACTIVE_APPROVAL_ENGINES = [
  ...LEGACY_INTERACTIVE_APPROVAL_ENGINES,
  ...ADDITIONAL_INTERACTIVE_APPROVAL_ENGINES,
] as const;
export type InteractiveApprovalEngine =
  (typeof INTERACTIVE_APPROVAL_ENGINES)[number];
export type InteractiveApprovalDefaults = Partial<
  Record<InteractiveApprovalEngine, Exclude<ApprovalMode, 'connection-default'>>
>;

export type AccountPreferences = Partial<
  Pick<DeviceSettings, Exclude<PortableSettingKey, 'colorTheme' | 'theme'>>
> & {
  /**
   * Only an explicit light or dark choice is stored. `system` (the default)
   * is the absence of one, so a server that knows only light and dark never
   * sees a value it would refuse (#4407).
   */
  theme?: 'light' | 'dark';
  /**
   * Stored as a parsed id rather than today's family list: a client newer
   * than the server may name a family this server does not know, and the UI
   * resolves any unknown id to `station`.
   */
  colorTheme?: string;
  chatDefaultSendMode?: ChatSendMode;
  /**
   * The Customize items this person pinned to the sidebar, in the order the
   * sidebar lists them. Stored as ids, not checked against today's items: the
   * items live in the UI, and a client newer than this server may name one this
   * server has never heard of. The UI skips an id it does not know and keeps it
   * in the list.
   *
   * A server that stores pins always answers with this field (an empty list for
   * no pins), so a Station that leaves it out cannot store them. The list is
   * never written whole: see {@link CustomizePinOp}.
   */
  customizePins?: string[];
  smoothReveal?: boolean;
  bufferedDelivery?: boolean;
  interactiveApprovalDefault?: Exclude<ApprovalMode, 'connection-default'>;
  interactiveApprovalModes?: InteractiveApprovalDefaults;
};

/** Null resets a setting; omitted fields remain untouched. */
export type AccountPreferencesPatch = {
  [K in Exclude<
    keyof AccountPreferences,
    'interactiveApprovalModes' | 'customizePins' | 'interruptions'
  >]?: AccountPreferences[K] | null;
} & {
  interruptions?: Record<string, InterruptionChoice | null> | null;
  interactiveApprovalModes?: Partial<
    Record<InteractiveApprovalEngine, 'ask' | 'auto' | 'never' | null>
  > | null;
  /**
   * One change to the pinned list, applied by the server to the list it holds
   * at that moment. A device that last read an older list therefore changes
   * only the item it names and cannot erase another device's pins.
   */
  customizePinOp?: CustomizePinOp;
};

export interface AccountPreferencesView {
  schemaVersion: 1;
  values: AccountPreferences;
  /** This Station accepts interruption and snooze patches, including when no values are saved. */
  supportsInterruptionPreferences?: true;
  /** Opaque compare-and-set revision for composite replacements. */
  revision?: string;
}

export interface AccountPreferencesUpdate {
  patch: AccountPreferencesPatch;
  /** Migration imports fill gaps against current server state. */
  onlyMissing?: boolean;
}

/** The most Customize items one person can pin. */
export const CUSTOMIZE_PINS_MAX = 32;

/**
 * One person action on the pinned list: pin an item (it goes last), unpin it,
 * or place it immediately before or after another pinned item.
 *
 * A move states the order the person meant ("Tools before Agents"), not a
 * position, so a device that is behind and repeats a move another device
 * already made changes nothing, instead of undoing it. An operation whose
 * items are missing from the list it meets changes nothing, so a stale reorder
 * never brings back an item another device unpinned.
 */
export type CustomizePinOp =
  | { op: 'pin'; id: string }
  | { op: 'unpin'; id: string }
  | { op: 'move'; id: string; place: 'before' | 'after'; over: string };

/**
 * Apply one operation to a pinned list. Answers `null` for a pin the list has
 * no room for ({@link CUSTOMIZE_PINS_MAX}); every other case answers the new
 * list. The server applies it under the pins file's lock and the UI applies it
 * to the list it shows, so both reach the same list from the same one.
 */
export function applyCustomizePinOp(
  list: readonly string[],
  change: CustomizePinOp,
): string[] | null {
  if (change.op === 'pin') {
    if (list.includes(change.id)) return [...list];
    return list.length >= CUSTOMIZE_PINS_MAX ? null : [...list, change.id];
  }
  if (change.op === 'unpin') return list.filter((id) => id !== change.id);
  if (
    change.id === change.over ||
    !list.includes(change.id) ||
    !list.includes(change.over)
  )
    return [...list];
  const without = list.filter((id) => id !== change.id);
  const at = without.indexOf(change.over);
  without.splice(change.place === 'before' ? at : at + 1, 0, change.id);
  return without;
}
