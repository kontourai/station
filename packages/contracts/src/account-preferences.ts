import type { DeviceSettings } from './device-settings.js';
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
] as const satisfies readonly (keyof DeviceSettings)[];

export type PortableSettingKey = (typeof ACCOUNT_PREFERENCE_KEYS)[number];
export type ChatSendMode = 'queue' | 'steer';
export type InteractiveApprovalEngine = 'codex' | 'claude' | 'muse';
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
   * in the list. A list is replaced whole; an empty list is no pins.
   */
  customizePins?: string[];
  smoothReveal?: boolean;
  bufferedDelivery?: boolean;
  interactiveApprovalModes?: InteractiveApprovalDefaults;
};

/** Null resets a setting; omitted fields remain untouched. */
export type AccountPreferencesPatch = {
  [K in Exclude<keyof AccountPreferences, 'interactiveApprovalModes'>]?:
    | AccountPreferences[K]
    | null;
} & {
  interactiveApprovalModes?: Partial<
    Record<InteractiveApprovalEngine, 'ask' | 'auto' | 'never' | null>
  > | null;
};

export interface AccountPreferencesView {
  schemaVersion: 1;
  values: AccountPreferences;
  /** Opaque compare-and-set revision for composite replacements. */
  revision?: string;
}

export interface AccountPreferencesUpdate {
  patch: AccountPreferencesPatch;
  /** Migration imports fill gaps against current server state. */
  onlyMissing?: boolean;
}
