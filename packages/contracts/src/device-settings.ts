/**
 * The device-scope client-settings
 * registry (docs/design/settings-architecture.md §3 "S3. Device") — the
 * device-scope companion to `settings-registry.ts`.
 *
 * One definition per setting persisted to the single versioned browser
 * store (`station-device-settings-v1`, `src-ui/src/lib/device-settings-store.ts`).
 * Account-portable keys are declared in `account-preferences.ts`; the active
 * account overlays their legacy device values. Other keys remain client-only. Each entry also
 * names the prior, pre-unification localStorage key it replaces so the
 * store can run a one-time migration and Export/Import can still read old
 * files.
 */

import { isObjectRecord } from './record-guard.js';
import type { SettingValueDescriptor } from './settings-registry.js';

export interface FeatureSettings {
  /** Text-to-speech readback of the latest agent response via the active TTS provider. */
  ttsReadbackEnabled: boolean;
  /** Subscribe to Web Push notifications for high-priority alerts. */
  pushNotificationsEnabled: boolean;
  /** Show the global voice pill for speech-to-speech (S2S) sessions. */
  voiceS2SEnabled: boolean;
  /** Voice URI on the current device. An empty string uses the system default. */
  speechVoice?: string;
  speechRate?: number;
  /** Browser voice URI by Station connection and agent slug on this device. */
  agentVoices?: Record<string, string>;
  /** Show mobile pairing QR code and network discovery in Settings. */
  mobilePairingEnabled: boolean;
  /** Reveal streamed assistant text at a steady paint cadence on this device. */
  smoothReveal?: boolean;
  /** Hold assistant deltas on this device until the next semantic boundary. */
  bufferedDelivery?: boolean;
  /**
   * Float a browser session an agent is driving over the chat (#90 D9) when
   * no pane shows it. Absent means ON: the default the owner chose.
   */
  autoFloatAgentBrowserSessions?: boolean;
  /** Per-category foreground notification sounds for this device. */
  notificationSounds: NotificationSoundPreferences;
}

/** A short synthesized sound; `none` keeps a category visually notified but quiet. */
export type NotificationSound = 'chime' | 'bell' | 'pulse' | 'none';

/**
 * Categories that Station currently delivers to the foreground notification
 * seam. New or third-party categories deliberately fall back to `chime`
 * rather than making an unconfigured notification silent.
 */
export const NOTIFICATION_SOUND_CATEGORIES = [
  'approval-request',
  'pairing-request',
  'job-failure',
  'job-missed',
  'scheduler-unhealthy',
  'turn-failed',
  'turn-completed',
  'turn-stopped',
] as const;

export type NotificationSoundCategory =
  (typeof NOTIFICATION_SOUND_CATEGORIES)[number];

export type NotificationSoundPreferences = Record<
  NotificationSoundCategory,
  NotificationSound
>;

export const NOTIFICATION_SOUND_VALUES = [
  'chime',
  'bell',
  'pulse',
  'none',
] as const satisfies readonly NotificationSound[];

/**
 * #4405 (A36): the inbox scope that follows the project page on screen, and
 * shows all work anywhere else.
 */
export const INBOX_SCOPE_CURRENT_PROJECT = 'current-project';

export const INBOX_STATUSES = [
  'All statuses',
  'Needs attention',
  'Running',
  'Waiting',
  'Open',
  'Finished',
] as const;
export type InboxStatusFilter = (typeof INBOX_STATUSES)[number];

export const INBOX_SECTION_IDS = [
  'pinned',
  'needsYou',
  'running',
  'open',
  'idle',
  'settled',
  'snoozed',
  'external',
  'earlier',
] as const;
export type InboxSectionId = (typeof INBOX_SECTION_IDS)[number];

export interface InboxSectionsState {
  order?: InboxSectionId[];
  pinned?: boolean;
  snoozed: boolean;
  earlier: boolean;
  needsYou?: boolean;
  open?: boolean;
  running?: boolean;
  idle?: boolean;
  settled?: boolean;
  drafts?: boolean;
  external?: boolean;
}

/**
 * kontourai/station-archive#3314: the project sidebar's "Open chats" and "Drafts"
 * sections — each independently collapsible AND removable from the sidebar
 * altogether. Boolean fields on purpose (not a tri-state enum), so the
 * device-settings store's shared composite boolean-field validator covers
 * imported values without a bespoke check.
 */
export interface SidebarSectionsState {
  openChatsCollapsed: boolean;
  openChatsHidden: boolean;
  draftsCollapsed: boolean;
  draftsHidden: boolean;
}

/**
 * The keyboard-shortcut override
 * shape, moved here from the app-side `shortcutPreferences.ts` so the
 * registry can declare it as a first-class device setting instead of a
 * field inside the parallel legacy `station.device-settings` JSON root.
 */
export type ShortcutModifier = 'cmd' | 'ctrl' | 'shift' | 'alt';

export interface ShortcutBinding {
  key: string;
  modifiers: ShortcutModifier[];
}

/** `null` means the shortcut is explicitly disabled (cleared), distinct from absent (uses its built-in default). */
export type ShortcutOverrides = Record<string, ShortcutBinding | null>;
export type SkillShortcuts = Record<string, ShortcutBinding | null>;

/**
 * The model-picker favorite/recent/hidden/order lists — moved here from
 * `modelPickerPreferences.ts` for the same #1359-convergence reason as
 * `ShortcutOverrides` above.
 */
export interface ModelPickerPreferences {
  favorites: string[];
  recents: string[];
  hidden: string[];
  order: string[];
}

/**
 * Chat dock placement
 * (docs/design/settings-architecture.md §3 S4 "Chat/session"). Mirrors
 * `DockMode` in `src-ui/src/types.ts` exactly (same literal union) — kept as
 * its own alias here rather than importing across the contracts/src-ui
 * boundary, matching this module's dependency-free contract.
 */
export type ChatDockMode = 'left' | 'bottom' | 'right';

/**
 * How far the person got through the three-chapter first run.
 *
 * Device-scope on purpose: "have I been shown the tour on this machine" is a
 * property of this browser/app install, exactly like
 * `onboardingSetupDismissed` beside it — not of the Station instance. The
 * ANSWERS the About-you chapter collects are a different thing and live
 * server-side in `AppConfig.userProfile`, because the model needs them.
 *
 * `chapter` is where a resume lands; `deferred` snoozes automatic presentation
 * without discarding that resume point; `tourStepId` is the tour step the user
 * had reached when they left, so a partial tour resumes where it stopped
 * rather than restarting. An unrecognised `tourStepId` (a step retired since
 * it was written) is treated as "start of the tour", never as a crash.
 */
export type FirstRunChapter =
  | 'connect'
  /**
   * archive#3027: "which agents do you use?" — the installed-engine
   * checklist, between Connect (which guarantees a reachable server) and
   * About you (so the tour lands on a picker with something in it).
   */
  | 'engines'
  | 'about-you'
  | 'tour'
  | 'done';

export interface FirstRunProgress {
  chapter: FirstRunChapter;
  /** "Not now" on this device: resumable and deliberately distinct from `done`. */
  deferred?: boolean;
  tourStepId?: string;
}

export const DEFAULT_FIRST_RUN_PROGRESS: FirstRunProgress = {
  chapter: 'connect',
};

/**
 * The persisted per-device region arrangement (#928 slice D).
 *
 * Mirrors `RegionId` in `src-ui/src/regions/region-model.ts` exactly (same
 * literal union), kept as its own alias here for the same reason as
 * `ChatDockMode` above: this module imports nothing from `src-ui`. The UI
 * pins the two in lockstep (`region-arrangement-record.test.ts`).
 */
export type RegionArrangementRecordRegionId =
  | 'main'
  | 'left'
  | 'right'
  | 'bottom';

/**
 * What a region holds. `kind` is the extension point: a region holding one
 * surface is `{ kind: 'surface', id }`; a region holding two or more is
 * `pane-host` (#2046 2a), carrying its surfaces inline in tab order plus the
 * selected one, so the arrangement is readable without the region's
 * localStorage pane-host document. It names no document: the host derives
 * the region's document id from the region, so a field naming it carried no
 * fact the region id does not (2a review; the field was dropped in 2b).
 * A single-pane region keeps writing `surface`, so a build that predates
 * `pane-host` (the same-device stale-tab window) still reads every
 * single-pane region; a reader that meets an unknown `kind` treats the
 * region as empty rather than failing the record.
 */
export type RegionOccupantRecord =
  | { kind: 'surface'; id: string }
  | {
      kind: 'pane-host';
      panes: { kind: 'surface'; id: string }[];
      selected?: string;
    };

export interface RegionArrangementRecordRegion {
  visible: boolean;
  size: number;
  occupant: RegionOccupantRecord | null;
  /**
   * Whether the region is expanded over the workspace (#928 slice iii).
   * Additive: absent in records written before it existed and read as
   * `false`; `version` stays 1. The UI parser also refuses it on `main`, on
   * an empty or hidden region, and on more than one region.
   */
  maximized?: boolean;
}

export interface RegionArrangementRecord {
  version: 1;
  regions: Record<
    RegionArrangementRecordRegionId,
    RegionArrangementRecordRegion
  >;
}

/**
 * Byte-for-byte the record of `DEFAULT_DEVICE_REGION_ARRANGEMENT`
 * (`src-ui/src/regions/region-model.ts`), which a UI test pins
 * (`region-arrangement-record.test.ts`): the arrangement's default lives in
 * the UI, this literal is its serialized form for a module that cannot
 * import it. A device holding exactly this value has never written the
 * record, and the region model reads it as "no record" so the legacy dock
 * keys keep governing first run.
 */
export const DEFAULT_REGION_ARRANGEMENT_RECORD: RegionArrangementRecord = {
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
};

/**
 * Named color-theme families (docs/decisions/user-color-themes.md). `station`
 * is today's look and sets nothing; every other id is a family in the UI's
 * catalog (`src-ui/src/lib/color-theme-catalog.ts`), which owns flavors,
 * accents and every color value.
 */
export const COLOR_THEME_IDS = [
  'station',
  'catppuccin',
  'rose-pine',
  'gruvbox',
  'nord',
  'tokyo-night',
] as const;

export type ColorThemeId = (typeof COLOR_THEME_IDS)[number];

/**
 * The shape every stored color-theme family, flavor and accent id must have.
 * The account server stores ids in this shape rather than today's list (a
 * newer client may name a family this server has not heard of), and the
 * device registry imports flavor and accent ids under the same pattern, so an
 * imported value can never be one the server refuses: a refused field fails
 * the whole account patch.
 */
export const COLOR_THEME_ID_PATTERN = '^[a-z][a-z0-9-]{0,47}$';

/**
 * The appearance mode a person chose. `system` follows the device's
 * `prefers-color-scheme` and is the default (#4407). It is never stored:
 * choosing it clears a saved light/dark choice, so an older client or server,
 * which knows only light and dark, reads it as "no choice".
 */
export type ThemePreference = 'light' | 'dark' | 'system';

/**
 * Interface density (#4692). `comfortable`, the default, reads at a 13px base;
 * `compact` reads at a 12.5px base with 12px detail text. Applied as
 * `data-density` on the document root (src-ui/src/lib/display-preferences.ts).
 */
export type DensityPreference = 'comfortable' | 'compact';
export const DENSITY_PREFERENCES = [
  'comfortable',
  'compact',
] as const satisfies readonly DensityPreference[];

/**
 * Interface text size, a percentage of the type scale. 100 is the scale as
 * designed; every `--st-*` size role multiplies by `percent / 100` (applied as
 * `--st-font-scale` on the document root, src-ui/src/lib/display-preferences.ts).
 * Per device: a size that suits one screen is not another's. The settings page
 * offers {@link TEXT_SIZE_STEPS}; the stored value may be any whole percent in
 * range, so an import or a later control is not refused for a step this
 * client does not list.
 */
export const TEXT_SIZE_DEFAULT = 100;
export const TEXT_SIZE_MIN = 85;
export const TEXT_SIZE_MAX = 130;
export const TEXT_SIZE_STEPS = [90, 100, 110, 125] as const;

/**
 * The shape of a stored interface-font or code-font choice: a preset id
 * (`default` follows Station's own font) or `custom:` and a family name of up
 * to 64 characters. Presets are ids rather than font stacks so a newer client
 * may name one this client does not know; the UI resolves any unknown id, and
 * any family name it will not quote safely, to the default
 * (src-ui/src/lib/font-preferences.ts). The pattern bounds shape and length;
 * the UI sanitizer is the authority on what reaches CSS.
 */
export const FONT_CHOICE_PATTERN =
  '^(?:[a-z][a-z-]{1,23}|custom:[^\\r\\n]{1,64})$';

/**
 * Interface motion (#4692). `system`, the default, follows the device's
 * `prefers-reduced-motion`; `reduce` reduces motion on this interface even
 * when the device does not ask for it.
 */
export type MotionPreference = 'system' | 'reduce';
export const MOTION_PREFERENCES = [
  'system',
  'reduce',
] as const satisfies readonly MotionPreference[];

export interface DeviceSettings {
  theme: ThemePreference;
  accentColor: string | null;
  /**
   * The color-theme family. Values arrive from storage, imports and the
   * account server, which may be newer or older than this client, so readers
   * resolve them through the UI's `resolveColorThemeSelection` rather than
   * trusting this type: an unknown family resolves to `station`.
   */
  colorTheme: ColorThemeId;
  /**
   * The family's DARK flavor (light mode always uses the family's single
   * light flavor). `null` is the family default; an id the family does not
   * have resolves to that default too.
   */
  colorThemeFlavor: string | null;
  /**
   * A named accent from the family's list. `null` is the family default.
   * A custom `accentColor` still wins over it on Station's accent.
   */
  colorThemeAccent: string | null;
  /** Text size and spacing density; see {@link DensityPreference}. */
  density: DensityPreference;
  /** Whether motion follows the device or is reduced; see {@link MotionPreference}. */
  motion: MotionPreference;
  /**
   * Opt-in page and component transitions: routes cross-fade and slide, and
   * dialogs, sheets, menus and panels animate in and out. Off by default, and
   * inert while motion is reduced by the device or by {@link motion}, so it
   * never overrides an accessibility setting. A separate key rather than a
   * third {@link MotionPreference} value: a server that knows `motion`
   * refuses a value it does not know, while it passes an unknown key through.
   */
  motionTransitions: boolean;
  /** Interface text size in percent of the type scale; see {@link TEXT_SIZE_DEFAULT}. */
  textSize: number;
  /**
   * Interface font: `default`, a preset id, or `custom:<family>`; see
   * {@link FONT_CHOICE_PATTERN}. Per device, because an installed font is.
   */
  interfaceFont: string;
  /** Code font, the same shape as {@link DeviceSettings.interfaceFont}. */
  codeFont: string;
  featureSettings: FeatureSettings;
  sttProvider: string;
  ttsProvider: string;
  chatDockAutoHide: boolean;
  chatDockHeight: number;
  chatDockWidth: number;
  chatInboxWidth: number;
  diffStyle: 'unified' | 'split';
  diffWrap: boolean;
  /**
   * `'all'` (the default), a Station or project key, or
   * `INBOX_SCOPE_CURRENT_PROJECT` (the project page on screen, else all work).
   */
  inboxScope: string;
  inboxStatus: InboxStatusFilter;
  inboxOpen: boolean;
  inboxSections: InboxSectionsState;
  chatRowDetails: {
    subagents: boolean;
    pullRequests: boolean;
    issues: boolean;
    browserTabs: boolean;
    engine: boolean;
  };
  chatDetailsCollapsed: Partial<Record<'setup' | 'usage' | 'work', boolean>>;
  /** archive#3314: sidebar "Open chats"/"Drafts" collapse + removal state. */
  sidebarSections: SidebarSectionsState;
  projectSidebarCollapsed: boolean;
  /** The expanded project sidebar's width in px; `null` keeps its default. */
  projectSidebarWidth: number | null;
  /** The Device pane draws a foldable's bent posture in 3D instead of flat. */
  deviceFoldBentView: boolean;
  /** The Device pane turns a landscape inner display to fill a portrait view. */
  deviceFoldTurnToFit: boolean;
  onboardingSetupDismissed: boolean;
  shortcutOverrides: ShortcutOverrides;
  skillShortcuts: SkillShortcuts;
  modelPickerPreferences: ModelPickerPreferences;
  /** Show model reasoning steps inline in chat messages. */
  chatShowReasoning: boolean;
  /** Allow expanding tool calls to view arguments/results. */
  chatShowToolDetails: boolean;
  showEstimatedCosts: boolean;
  replySignature: Partial<
    Record<'model' | 'cost' | 'duration' | 'tokens' | 'time', boolean>
  >;
  /**
   * Chat message font size in px. `null` means "follow the Station-configured
   * default" (`AppConfig.defaultChatFontSize`) — a number is stored only once
   * the user explicitly adjusts it in-chat.
   * Never had a prior key: font size previously lived only in a `?fontSize=`
   * URL param and was never persisted.
   */
  chatFontSize: number | null;
  chatAnswerWidth: 'comfortable' | 'wide' | 'full';
  /** Return behavior for every keyboard on this device; auto follows the pointer type. */
  chatReturnBehavior: 'auto' | 'send' | 'newline';
  /**
   * Remembered dock-slot preference. Device placement derives whether this
   * preference is available; a narrow or coarse device never applies an
   * unavailable edge preference and never clears it.
   */
  dockSlotPlacement: ChatDockMode;
  /**
   * Mobile haptic feedback for stream growth, copy, pairing success, and
   * destructive confirms (archive#1954). Desktop/web hosts ignore this;
   * default on so a fresh mobile install feels alive without a settings hunt.
   */
  hapticsEnabled: boolean;
  /** Reopen this phone's last explicitly selected Station on its next launch. */
  openLastStationOnLaunch: boolean;
  /** Show the installed app’s changelog once after each upgrade on this device. */
  showReleaseNotesAfterUpdate: boolean;
  /**
   * Terminals keep a navigable text mirror of their screen and announce new
   * output (#3994). Off by default: browsers report no screen reader, and the
   * mirror costs work on every frame.
   */
  terminalScreenReader: boolean;
  /**
   * archive#2652: chapter/step reached in the guided first run on this device.
   * Never had a prior key — the guided first run is new.
   */
  firstRunProgress: FirstRunProgress;
  /**
   * Whether deleting a conversation asks first on this device (epic #2144
   * slice 6 item E). Default true — the delete is not undoable, so the
   * confirm is the honest default and turning it off is an explicit choice.
   *
   * Consumer: `src-ui/src/components/chat/ConversationHistory.tsx` resolves
   * the pending delete immediately instead of parking it in the confirm
   * modal. It deliberately covers ONE action: "Clear all conversations" and
   * every other destructive confirm keep asking, because nothing here says
   * otherwise and a setting named for one action must not widen to others.
   * Never had a prior key: the confirm was unconditional.
   */
  confirmConversationDelete: boolean;
  /**
   * archive#3313: show the Developer surface (logs, system, telemetry,
   * memory, archive) in this device's sidebar and command palette. Gates
   * navigation advertisement and access to independently opted-in UI previews;
   * /developer deep links keep working when off. Never had a prior key: Developer was previously always visible.
   */
  developerToolsEnabled: boolean;
  accountDisplay?: Record<string, string>;
  /** Developer-only UI previews, independently opted in on this device. */
  experimentalAccountEnabled?: boolean;
  experimentalFlowEnabled?: boolean;
  experimentalReadinessEnabled?: boolean;
  experimentalTrustEnabled?: boolean;
  /** Station routes (docs/design/station-routes.md): learn and show every route to a saved Station. */
  experimentalStationRoutesEnabled?: boolean;
  experimentalStationUpdatesEnabled?: boolean;
  experimentalSheetGesturesEnabled?: boolean;
  experimentalInboxRowActionsEnabled?: boolean;
  experimentalLinkedPullRequestsEnabled?: boolean;
  /**
   * archive#4525: the chat dock's own remembered project binding. Owned by
   * the persistent `DockShell`/`useDockShellChrome` (archive#4484), not by
   * the Chat occupant that remounts on every occupant switch — persisting it
   * here (mirroring `chatDockHeight`/`chatDockWidth`) is what makes the
   * binding survive an occupant switch, a new unbound chat, and a reload,
   * instead of resetting to "No project" the moment the occupant that used
   * to derive it from the active session's own `projectSlug` unmounts.
   * `null` means no project is bound. Changes only via an explicit picker
   * selection, an explicit new-chat project choice, or the bound project's
   * deletion — never as a side effect of losing track of the active session.
   */
  chatDockProjectSlug: string | null;
  /**
   * #928 slice D: which surface occupies which region, with each region's
   * size and visibility, on this device. Per device on purpose — never per
   * project or layout (owner decision, docs/design/placement.md).
   * Precedence at load, highest first: a URL deep link for Chat
   * (`dockSlotPlacement` places Chat there, relocating an occupant;
   * `dock=open` shows it) > this record when it differs from the default
   * (every surface, size and visibility, Chat's included) > the legacy dock
   * seed (`chatDockHeight`/`chatDockWidth`, `dockSlotPlacement`). Sizes
   * render from the record. A mount never writes. Validated by
   * `src-ui/src/regions/region-arrangement-record.ts` on every read — a
   * malformed value falls back to the legacy dock seed, never a crash.
   * Never had a prior key: no arrangement record existed before it.
   */
  regionArrangement: RegionArrangementRecord;
  /**
   * Side/lower-panel choices per layout and conversation on this device.
   * Both layout and session retention are bounded; an unseen pair starts closed.
   * The UI record parser also validates imported settings.
   */
  layoutPanels: LayoutPanelsRecord;
}

/** One layout's side/lower-panel state for a conversation on this device. */
export interface LayoutSessionPanels {
  side: string | null;
  sideWidth: number | null;
  lowerOpen: boolean;
  lowerHeight: number | null;
  inbox: boolean | 'layout' | null;
  /** Last interaction time, used for bounded retention. */
  at: number;
}

export interface LayoutPanelsRecord {
  version: 1;
  layouts: Record<string, { sessions: Record<string, LayoutSessionPanels> }>;
}

export const LAYOUT_PANELS_SESSION_BOUND = 32;
export const LAYOUT_PANELS_LAYOUT_BOUND = 32;
export const DEFAULT_LAYOUT_PANELS_RECORD: LayoutPanelsRecord = {
  version: 1,
  layouts: {},
};

export interface DeviceSettingDefinition<
  K extends keyof DeviceSettings = keyof DeviceSettings,
> {
  key: K;
  scope: 'device' | 'account';
  descriptor: SettingValueDescriptor;
  label: string;
  /**
   * One sentence stating the CONSEQUENCE of this setting for the person
   * reading it — what is different about this device because the setting
   * holds the value it holds. It ends with a period, and it is not the label
   * restated as a noun phrase.
   *
   * That last part is a WRITING RULE, not a checked one: the shape test can
   * only reject a help string that is EXACTLY its label (normalized). Review
   * enforces the rule; the test is the floor.
   *
   * Required, and `defineDeviceSetting` is generic over this interface, so
   * the compiler is the completeness guard: a new device setting cannot be
   * registered without one. `description` stays the longer explanation and
   * remains what existing consumers render; `help` is the short consequence
   * sentence a later slice renders beside the control. Mirrors
   * `SettingDefinition.help` in `settings-registry.ts`.
   */
  help: string;
  description: string;
  /**
   * The pre-unification raw localStorage key this setting replaces. Used by
   * the store's one-time migration (read once, write the envelope, then
   * remove the prior key) and by earlier-format Export/Import files.
   *
   * Normally unique per setting — the migration reads this key's raw string
   * value and parses it per `descriptor` (`parsePriorValue`). Two settings
   * MAY share one `priorStorageKey` when both declare `priorRead` below
   * (archive#1359 store convergence: `shortcutOverrides`
   * and `modelPickerPreferences` both migrate from the single
   * legacy `station.device-settings` JSON root) — the shared key is
   * then read once, `JSON.parse`d, and each sharer extracts its own field
   * from the parsed root via `priorRead` instead of the generic
   * raw-string-at-its-own-key path.
   *
   * Optional: a setting that never had a
   * pre-unification localStorage key of its own (it was previously either
   * unpersisted, e.g. `chatShowReasoning`/`chatShowToolDetails`/
   * `chatFontSize`, or URL-param-only, e.g. `dockSlotPlacement`) omits this field
   * entirely rather than inventing a prior key that never existed. The
   * store's migration loops (`device-settings-store.ts`) skip any definition
   * with neither `priorStorageKey` nor `priorRead`.
   */
  priorStorageKey?: string;
  /**
   * Overrides the generic `priorStorageKey` migration path for a setting
   * whose prior source is one field inside a shared JSON root object
   * (rather than a raw string value at its own key) — see
   * `priorStorageKey`'s doc comment. Receives the root object already
   * `JSON.parse`d; returns `undefined` when the field isn't present in the
   * prior settings root (falls through to the registry default), or the correctly
   * shaped value otherwise. Absent for every setting with its own,
   * unshared prior key.
   */
  priorRead?: (root: Record<string, unknown>) => DeviceSettings[K] | undefined;
  /** The value this setting resolves to when absent from the envelope. */
  defaultValue: DeviceSettings[K];
}

function defineDeviceSetting<K extends keyof DeviceSettings>(
  definition: DeviceSettingDefinition<K>,
): DeviceSettingDefinition<K> {
  return definition;
}

export const DEFAULT_NOTIFICATION_SOUND_PREFERENCES: NotificationSoundPreferences =
  {
    'approval-request': 'bell',
    'pairing-request': 'bell',
    'job-failure': 'pulse',
    'job-missed': 'pulse',
    'scheduler-unhealthy': 'pulse',
    'turn-failed': 'pulse',
    'turn-completed': 'chime',
    'turn-stopped': 'chime',
  };

const DEFAULT_FEATURE_SETTINGS: FeatureSettings = {
  ttsReadbackEnabled: false,
  pushNotificationsEnabled: false,
  voiceS2SEnabled: false,
  mobilePairingEnabled: false,
  notificationSounds: DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
};

const DEFAULT_INBOX_SECTIONS: InboxSectionsState = {
  snoozed: false,
  earlier: false,
};

const DEFAULT_SIDEBAR_SECTIONS: SidebarSectionsState = {
  openChatsCollapsed: false,
  openChatsHidden: false,
  draftsCollapsed: false,
  draftsHidden: false,
};

const DEFAULT_SHORTCUT_OVERRIDES: ShortcutOverrides = {};
const DEFAULT_SKILL_SHORTCUTS: SkillShortcuts = {};

const DEFAULT_MODEL_PICKER_PREFERENCES: ModelPickerPreferences = {
  favorites: [],
  recents: [],
  hidden: [],
  order: [],
};

/** The shared prior settings root #1359 shipped for `shortcutOverrides`/`modelPickerPreferences`. */
const SHARED_PRIOR_DEVICE_SETTINGS_KEY = 'station.device-settings';

const SHORTCUT_MODIFIERS: readonly ShortcutModifier[] = [
  'cmd',
  'ctrl',
  'shift',
  'alt',
];

/**
 * Mirrors the validation `shortcutPreferences.ts` (pre-convergence) ran on
 * every written binding. Exported
 * so `src-ui/src/lib/device-settings-store.ts`'s `importEnvelope`
 * shape validation can reuse the SAME structural check instead of a
 * parallel one — `shortcutOverrides` previously had no shape entry in that
 * module's `COMPOSITE_BOOLEAN_FIELDS`-driven validator, so an imported
 * malformed binding (e.g. `{key: 123}`) passed straight through and later
 * crashed a consumer (`shortcut.key.toUpperCase()`).
 */
export function normalizePriorShortcutBinding(
  value: unknown,
): ShortcutBinding | null | undefined {
  if (value === null) return null;
  if (!isObjectRecord(value)) return undefined;
  const key = value.key;
  const modifiers = value.modifiers;
  if (typeof key !== 'string' || !key.trim()) return undefined;
  if (
    !Array.isArray(modifiers) ||
    modifiers.some(
      (modifier) => !SHORTCUT_MODIFIERS.includes(modifier as ShortcutModifier),
    )
  ) {
    return undefined;
  }
  return {
    key,
    modifiers: Array.from(new Set(modifiers)) as ShortcutModifier[],
  };
}

/**
 * Extracts `shortcutOverrides` from the shared prior settings root's `shortcuts.
 * bindings` field (or its pre-versioned prototype location,
 * `shortcutBindings`) — mirrors the pre-convergence
 * `shortcutPreferences.ts#readShortcutOverrides` read-compat, with one
 * deliberate difference: the pre-convergence
 * `normalizeBinding` lowercased a single-character `key` on write;
 * `normalizePriorShortcutBinding` does not. This is safe to skip because
 * every consumer that compares/displays a binding's key already does its
 * own case-insensitive handling — `bindingSignature` (`shortcutPreferences.
 * ts`) lowercases before building its comparison signature, and
 * `KeyboardShortcutsContext.tsx#getDisplay` uppercases for rendering — so a
 * stored key of either case reads back identically either way.
 */
function priorReadShortcutOverrides(
  root: Record<string, unknown>,
): ShortcutOverrides | undefined {
  const shortcuts = isObjectRecord(root.shortcuts) ? root.shortcuts : undefined;
  const source = isObjectRecord(shortcuts?.bindings)
    ? shortcuts!.bindings
    : isObjectRecord(root.shortcutBindings)
      ? root.shortcutBindings
      : undefined;
  if (!source) return undefined;
  const overrides: ShortcutOverrides = {};
  for (const [id, value] of Object.entries(source)) {
    const binding = normalizePriorShortcutBinding(value);
    if (binding !== undefined) overrides[id] = binding;
  }
  return overrides;
}

/**
 * Exported for the same reason as `normalizePriorShortcutBinding` above
 * — `device-settings-store.ts`'s
 * `importEnvelope` reuses this to sanitize each `modelPickerPreferences`
 * array field instead of a parallel de-dup/filter implementation. Note this
 * function ALWAYS returns a valid (possibly empty) array — it is a
 * coercer, not a shape-rejecting validator; a caller that must REJECT a
 * wrong-TYPE field (e.g. `order` sent as a string) rather than silently
 * coercing it to `[]` must check `Array.isArray` itself first.
 */
export function priorStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (entry): entry is string =>
          typeof entry === 'string' && entry.length > 0,
      ),
    ),
  ];
}

/**
 * Extracts `modelPickerPreferences` from the shared prior settings root's
 * `modelPicker` field — mirrors the pre-convergence
 * `modelPickerPreferences.ts#parseSettings` read-compat exactly (including
 * capping `recents` at 20).
 */
function priorReadModelPickerPreferences(
  root: Record<string, unknown>,
): ModelPickerPreferences | undefined {
  if (!isObjectRecord(root.modelPicker)) return undefined;
  const picker = root.modelPicker;
  return {
    favorites: priorStringList(picker.favorites),
    recents: priorStringList(picker.recents).slice(0, 20),
    hidden: priorStringList(picker.hidden),
    order: priorStringList(picker.order),
  };
}

/**
 * One entry per `DeviceSettings` field. The module-level type assertion at
 * the bottom of this file fails to typecheck if a field is added to
 * `DeviceSettings` without being registered here.
 */
export const DEVICE_SETTINGS_REGISTRY = [
  defineDeviceSetting({
    key: 'theme',
    scope: 'account',
    descriptor: { kind: 'enum', values: ['light', 'dark', 'system'] },
    label: 'Theme',
    help: 'The interface renders light, dark, or follows this device’s appearance.',
    description: 'Light, dark, or System (follows the device) interface theme.',
    priorStorageKey: 'theme',
    // #4407: unset follows the device. A saved light or dark choice is kept.
    defaultValue: 'system',
  }),
  defineDeviceSetting({
    key: 'accentColor',
    scope: 'account',
    descriptor: { kind: 'string' },
    label: 'Accent color',
    help: 'Accent-colored interface elements use this color in your interface instead of the theme’s own.',
    description: 'Custom UI accent color (hex). Unset uses the theme default.',
    priorStorageKey: 'station-accent-color',
    defaultValue: null,
  }),
  // No prior storage keys: color themes are new. `station` renders exactly
  // what Station rendered before they existed.
  defineDeviceSetting({
    key: 'colorTheme',
    scope: 'account',
    descriptor: { kind: 'enum', values: COLOR_THEME_IDS },
    label: 'Color theme',
    help: 'The interface uses this named palette in light and dark mode instead of Station’s own colors.',
    description:
      'Named color theme family. Station keeps the default look; the others apply their own palette.',
    defaultValue: 'station',
  }),
  defineDeviceSetting({
    key: 'colorThemeFlavor',
    scope: 'account',
    descriptor: { kind: 'string', pattern: COLOR_THEME_ID_PATTERN },
    label: 'Color theme dark flavor',
    help: 'Dark mode uses this variant of the color theme; light mode always uses the theme’s light variant.',
    description:
      'Dark-mode variant of the color theme. Unset uses the theme’s default variant.',
    defaultValue: null,
  }),
  defineDeviceSetting({
    key: 'colorThemeAccent',
    scope: 'account',
    descriptor: { kind: 'string', pattern: COLOR_THEME_ID_PATTERN },
    label: 'Color theme accent',
    help: 'Buttons, links and focus rings use this color from the color theme’s palette, unless a custom accent color is set.',
    description:
      'Named accent from the color theme’s palette. Unset uses the theme’s default accent.',
    defaultValue: null,
  }),
  // No prior storage keys: density and motion are new (#4692).
  defineDeviceSetting({
    key: 'density',
    scope: 'account',
    descriptor: { kind: 'enum', values: DENSITY_PREFERENCES },
    label: 'Density',
    help: 'Comfortable reads at a 13px base; Compact reads a little smaller, with 12px detail text.',
    description: 'Interface text size and density: Comfortable or Compact.',
    defaultValue: 'comfortable',
  }),
  defineDeviceSetting({
    key: 'motion',
    scope: 'account',
    descriptor: { kind: 'enum', values: MOTION_PREFERENCES },
    label: 'Motion',
    help: 'System follows this device’s reduced-motion setting; Reduced keeps animations to a minimum.',
    description: 'Interface motion: follow the device, or always reduce.',
    defaultValue: 'system',
  }),
  defineDeviceSetting({
    key: 'motionTransitions',
    scope: 'account',
    descriptor: { kind: 'boolean' },
    label: 'Page and component transitions',
    help: 'Pages glide into place and dialogs, menus and panels animate in and out, unless motion is reduced.',
    description:
      'Opt-in page and component transitions; inert while motion is reduced.',
    defaultValue: false,
  }),
  // Per device, not per account: a size and an installed font belong to the
  // screen they were chosen on, and nothing about them is stored on a Station.
  defineDeviceSetting({
    key: 'textSize',
    scope: 'device',
    descriptor: {
      kind: 'number',
      integer: true,
      min: TEXT_SIZE_MIN,
      max: TEXT_SIZE_MAX,
    },
    label: 'Text size',
    help: 'Text across Station is scaled by this percentage on this device.',
    description: 'Interface text size as a percentage of the default (85-130).',
    defaultValue: TEXT_SIZE_DEFAULT,
  }),
  defineDeviceSetting({
    key: 'interfaceFont',
    scope: 'device',
    descriptor: { kind: 'string', pattern: FONT_CHOICE_PATTERN },
    label: 'Interface font',
    help: 'Buttons, lists and chat text on this device use this font when it is installed.',
    description:
      'Interface font: default, a preset, or custom:<family name> for an installed font.',
    defaultValue: 'default',
  }),
  defineDeviceSetting({
    key: 'codeFont',
    scope: 'device',
    descriptor: { kind: 'string', pattern: FONT_CHOICE_PATTERN },
    label: 'Code font',
    help: 'Code blocks and file paths on this device use this font when it is installed.',
    description:
      'Code font: default, a preset, or custom:<family name> for an installed font.',
    defaultValue: 'default',
  }),
  defineDeviceSetting({
    key: 'featureSettings',
    scope: 'device',
    descriptor: { kind: 'composite' },
    // Named for everything the composite holds, because it is listed by
    // label in the "Restore device defaults" confirmation and restoring it
    // also restores `notificationSounds` — a member nothing else in that
    // dialog named (#2144 slice 6 fix round 1). The single label is the
    // smaller honest change than splitting a composite every consumer,
    // migration and `priorStorageKey` reads as one value.
    label: 'Features, including notification sounds',
    help: 'Only the optional features turned on here are active on this device, and this is where each notification category’s sound is kept.',
    description: 'Per-device feature toggles.',
    priorStorageKey: 'station-feature-settings',
    // Confirmed against useFeatureSettings.ts's own DEFAULTS: all off
    // (privacy-sensitive features default conservative).
    defaultValue: DEFAULT_FEATURE_SETTINGS,
  }),
  defineDeviceSetting({
    key: 'sttProvider',
    scope: 'device',
    descriptor: { kind: 'string' },
    label: 'Speech-to-text provider',
    help: 'Speech you dictate on this device is transcribed by the service named here.',
    description: 'Active speech-to-text provider id.',
    priorStorageKey: 'station-stt-provider',
    // Confirmed against VoiceProviderContext.tsx: `?? 'webspeech'`.
    defaultValue: 'webspeech',
  }),
  defineDeviceSetting({
    key: 'ttsProvider',
    scope: 'device',
    descriptor: { kind: 'string' },
    label: 'Text-to-speech provider',
    help: 'Replies read aloud on this device are spoken by the service named here.',
    description: 'Active text-to-speech provider id.',
    priorStorageKey: 'station-tts-provider',
    // Confirmed against VoiceProviderContext.tsx: `?? 'webspeech'`.
    defaultValue: 'webspeech',
  }),
  defineDeviceSetting({
    key: 'chatDockAutoHide',
    scope: 'account',
    descriptor: { kind: 'boolean' },
    label: 'Auto-hide chat dock',
    help: 'An idle, open chat dock collapses to its bar after five seconds in your interface.',
    description: 'Collapse an idle, open chat dock to its bar after 5s.',
    priorStorageKey: 'chatDockAutoHide',
    // Confirmed against useChatDockState.ts: `=== 'true'` (absent → false).
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'chatDockHeight',
    scope: 'device',
    descriptor: { kind: 'number', integer: true },
    label: 'Chat dock height',
    help: 'The bottom chat dock reopens at this height on this device.',
    description: 'Last committed bottom chat dock height in pixels.',
    defaultValue: 320,
  }),
  defineDeviceSetting({
    key: 'chatDockWidth',
    scope: 'device',
    descriptor: { kind: 'number', integer: true },
    label: 'Chat dock width',
    help: 'The side chat dock reopens at this width on this device.',
    description: 'Last committed side chat dock width in pixels.',
    defaultValue: 400,
  }),
  defineDeviceSetting({
    key: 'chatInboxWidth',
    scope: 'device',
    descriptor: { kind: 'number', integer: true },
    label: 'Chats column width',
    help: 'The Chats column reopens at this width on this device.',
    description: 'Last committed Chats column width in pixels.',
    defaultValue: 300,
  }),
  defineDeviceSetting({
    key: 'diffStyle',
    scope: 'account',
    descriptor: { kind: 'enum', values: ['unified', 'split'] },
    label: 'Diff view style',
    help: 'Changed files in your interface show as one column or as two side-by-side columns.',
    description: 'Unified or side-by-side diff rendering.',
    priorStorageKey: 'station.diff.style',
    // Confirmed against DiffPanel.tsx: only 'split' flips it, else 'unified'.
    defaultValue: 'unified',
  }),
  defineDeviceSetting({
    key: 'diffWrap',
    scope: 'account',
    descriptor: { kind: 'boolean' },
    label: 'Diff line wrap',
    help: 'Long diff lines wrap in your interface instead of scrolling sideways.',
    description: 'Wrap long diff lines instead of horizontal scroll.',
    priorStorageKey: 'station.diff.wrap',
    // Confirmed against DiffPanel.tsx: `=== '1'` (absent → false).
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'inboxScope',
    scope: 'device',
    descriptor: { kind: 'string' },
    label: 'Scope for Chats',
    help: 'Limit Chats to one Project or Station on this device.',
    description: 'Selected Project or Station filter for Chats.',
    // Unchosen follows the route; persisted explicit choices still win.
    defaultValue: INBOX_SCOPE_CURRENT_PROJECT,
  }),
  defineDeviceSetting({
    key: 'inboxStatus',
    scope: 'device',
    descriptor: { kind: 'enum', values: INBOX_STATUSES },
    label: 'Chat status',
    help: 'Filter Chats by status on this device.',
    description: 'Saved Chat status filter.',
    defaultValue: 'All statuses',
  }),
  defineDeviceSetting({
    key: 'inboxOpen',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Show chats',
    help: 'The dock reopens with Chats visible on this device.',
    description: 'Whether Chats is visible in the dock.',
    priorStorageKey: 'station.inbox.open',
    // Confirmed against ChatDock.tsx's readInboxOpen: `stored === null ?
    // true : stored === 'true'` — absent means open, not closed.
    defaultValue: true,
  }),
  defineDeviceSetting({
    key: 'inboxSections',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'Chats sections',
    help: 'Chats sections keep their order and expanded state on this device.',
    description: 'Order and expanded state of the sections in Chats.',
    priorStorageKey: 'station.inbox.sections',
    // Confirmed against ChatDockInboxPanel.tsx's DEFAULT_SECTION_STATE.
    defaultValue: DEFAULT_INBOX_SECTIONS,
  }),
  defineDeviceSetting({
    key: 'chatRowDetails',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'Row details',
    help: 'Choose which details appear on Chats rows on this device.',
    description: 'The details shown at the end of each Chats row.',
    defaultValue: {
      subagents: true,
      pullRequests: true,
      issues: false,
      browserTabs: false,
      engine: true,
    },
  }),
  defineDeviceSetting({
    key: 'chatDetailsCollapsed',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'Chat Details sections',
    help: 'Setup, Usage and Work reopen as you left them on this device.',
    description: 'Collapsed sections in chat Details.',
    defaultValue: {},
  }),
  defineDeviceSetting({
    key: 'sidebarSections',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'Sidebar sections',
    help: 'The sidebar’s Open chats and Drafts sections reopen as you left them on this device.',
    description:
      'Collapsed and removed state of the sidebar Open chats and Drafts sections.',
    // archive#3314 — new sections state; never had a pre-unification key.
    defaultValue: DEFAULT_SIDEBAR_SECTIONS,
  }),
  defineDeviceSetting({
    key: 'projectSidebarCollapsed',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Project sidebar collapsed',
    help: 'The project sidebar reopens icon-only, without labels, on this device.',
    description: 'Whether the project sidebar renders collapsed (icon-only).',
    priorStorageKey: 'station-sidebar-collapsed',
    // Confirmed against project-sidebar/utils.ts's readInitialSidebarCollapsed:
    // defaults to expanded so labels are visible on first run.
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'projectSidebarWidth',
    scope: 'device',
    descriptor: { kind: 'number', integer: true, min: 160, max: 640 },
    label: 'Project sidebar width',
    help: 'The expanded project sidebar reopens at the width you dragged it to on this device.',
    description:
      'Last committed expanded project sidebar width in pixels. Unset keeps the default width.',
    // `null` is the default width, which the stylesheet owns.
    defaultValue: null,
  }),
  defineDeviceSetting({
    key: 'deviceFoldBentView',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Foldable 3D view',
    help: 'On this device, a foldable in the Device pane is drawn bent in 3D instead of flat with a crease line.',
    description:
      'Whether the Device pane draws a foldable’s posture in 3D. Only this viewer’s picture changes; nothing is sent to the device.',
    // New with foldable support; flat keeps the live picture full size.
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'deviceFoldTurnToFit',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Rotate foldable picture to fit',
    help: 'On this device, a landscape inner display is turned a quarter to fill a portrait view.',
    description:
      'Whether the Device pane turns a landscape inner display to fit a portrait viewer. View-only; touches are mapped back.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'onboardingSetupDismissed',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Setup launcher dismissed',
    help: 'The first-run setup launcher stops appearing on this device.',
    description:
      'Persisted "do not show me this again" for the first-run setup launcher.',
    priorStorageKey: 'station:onboarding-setup-dismissed',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'shortcutOverrides',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'Keyboard shortcut overrides',
    help: 'Commands on this device respond to the keys you assigned instead of their default bindings.',
    // Persisted as a map keyed by command id; a `null` entry means the
    // shortcut is explicitly cleared (distinct from absent = default binding).
    description:
      'Keyboard shortcuts you have customized or cleared on this device.',
    priorStorageKey: SHARED_PRIOR_DEVICE_SETTINGS_KEY,
    priorRead: priorReadShortcutOverrides,
    defaultValue: DEFAULT_SHORTCUT_OVERRIDES,
  }),
  defineDeviceSetting({
    key: 'firstRunProgress',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'First run',
    help: 'The sample walkthrough a phone shows before it is paired resumes where you left it on this device.',
    // archive#2652. Persisted as `{ chapter, deferred?, tourStepId? }`. Home no
    // longer has a guided first run or a tour; this records only how far the
    // unpaired sample walkthrough got on this device. The About-you ANSWERS are
    // server-scope (`AppConfig.userProfile`) because the model reads them.
    description: 'Where the unpaired sample walkthrough got to on this device.',
    defaultValue: DEFAULT_FIRST_RUN_PROGRESS,
  }),
  defineDeviceSetting({
    key: 'skillShortcuts',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'Skill shortcuts',
    help: 'Skills on this device run from the keys assigned to them here.',
    description: 'Keyboard shortcuts assigned to skills on this device.',
    defaultValue: DEFAULT_SKILL_SHORTCUTS,
  }),
  defineDeviceSetting({
    key: 'modelPickerPreferences',
    scope: 'account',
    descriptor: { kind: 'composite' },
    label: 'Model picker preferences',
    help: 'The model picker in your interface orders, hides, and highlights models as you arranged them.',
    description:
      'Favorite, recent, hidden, and manually ordered models in the model picker.',
    priorStorageKey: SHARED_PRIOR_DEVICE_SETTINGS_KEY,
    priorRead: priorReadModelPickerPreferences,
    defaultValue: DEFAULT_MODEL_PICKER_PREFERENCES,
  }),
  // ChatSettingsPanel's (docs/design/settings-architecture.md
  // §3 S4 "Chat/session") reasoning/tool-
  // detail/font/dock-mode prefs move to device scope. None of the four ever
  // had a pre-unification localStorage key (reasoning/tool-details reset on
  // every reload via plain `useState`; font size and dock mode lived only in
  // URL params) — no `priorStorageKey` for any of them.
  defineDeviceSetting({
    key: 'chatShowReasoning',
    scope: 'account',
    descriptor: { kind: 'boolean' },
    label: 'Show reasoning',
    help: 'Chat messages in your interface include the model’s reasoning steps.',
    description: 'Display model reasoning steps in chat messages.',
    // Matches the prior `useChatDockState.ts` default:
    // `useState(true)`.
    defaultValue: true,
  }),
  defineDeviceSetting({
    key: 'chatShowToolDetails',
    scope: 'account',
    descriptor: { kind: 'boolean' },
    label: 'Show tool details',
    help: 'Tool calls in chat in your interface can be expanded to read their arguments and results.',
    description: 'Allow expanding tool calls to view arguments and results.',
    // Matches the prior `useChatDockState.ts` default:
    // `useState(true)`.
    defaultValue: true,
  }),
  defineDeviceSetting({
    key: 'showEstimatedCosts',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Show estimated costs',
    help: 'Show estimated costs alongside reported costs on this device.',
    description: 'Display cost estimates marked est.',
    defaultValue: true,
  }),
  defineDeviceSetting({
    key: 'replySignature',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'Reply signature',
    help: 'Choose reply fields.',
    description: 'Choose reply fields.',
    defaultValue: {},
  }),
  defineDeviceSetting({
    key: 'chatReturnBehavior',
    scope: 'device',
    descriptor: { kind: 'enum', values: ['auto', 'send', 'newline'] },
    label: 'Return in chat',
    help: 'Automatic adds a line on touch devices and sends on desktop; Shift+Return adds a line and Ctrl/Cmd+Return sends, including attached keyboards.',
    description:
      'Choose whether Return sends a message or inserts a new line on this device.',
    defaultValue: 'auto',
  }),
  defineDeviceSetting({
    key: 'chatAnswerWidth',
    scope: 'account',
    descriptor: { kind: 'enum', values: ['comfortable', 'wide', 'full'] },
    label: 'Answer width',
    help: 'Choose how much horizontal space assistant answers use.',
    description:
      'Preferred assistant answer width. User message bubbles keep their own width.',
    defaultValue: 'wide',
  }),
  defineDeviceSetting({
    key: 'chatFontSize',
    scope: 'account',
    descriptor: { kind: 'number', integer: true, min: 10, max: 24 },
    label: 'Chat font size',
    help: 'Chat messages render at this size in your interface, ahead of the Station-configured default.',
    description:
      'Font size for chat messages (10-24px). Unset follows the Station-configured default.',
    // `null` (not a number) is the confirmed absent-value behavior: it means
    // "follow AppConfig.defaultChatFontSize" rather than pinning a pixel
    // value — see the field doc on `DeviceSettings.chatFontSize`.
    defaultValue: null,
  }),
  defineDeviceSetting({
    key: 'dockSlotPlacement',
    scope: 'device',
    descriptor: { kind: 'enum', values: ['left', 'bottom', 'right'] },
    label: 'Dock position',
    help: 'The dock reopens on this side of the screen when this device offers a choice.',
    description:
      'Remembered dock-slot placement preference when this device offers a choice.',
    // Matches the prior `navigation-store.ts`'s
    // `getDefaultNavigationState`/`parseUrl` default: 'bottom'.
    defaultValue: 'bottom',
  }),
  defineDeviceSetting({
    key: 'showReleaseNotesAfterUpdate',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Show changelog after updates',
    help: 'This device shows what changed the first time a newer app version opens.',
    description:
      'Show the installed app’s release notes once after an upgrade. Previous changelogs remain available in Updates.',
    defaultValue: true,
  }),
  defineDeviceSetting({
    key: 'openLastStationOnLaunch',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Open last Station on launch',
    help: 'On this phone, Station reconnects to the Station you last selected when the app opens.',
    description:
      'When off, the app opens the shared default Station instead. This takes effect on the next launch and never changes the shared default.',
    defaultValue: true,
  }),
  defineDeviceSetting({
    key: 'hapticsEnabled',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Haptic feedback',
    help: 'A mobile shell pulses on streaming replies, copies, pairing success, and destructive confirms.',
    description:
      'Light selection pulses while an assistant reply streams, plus feedback on copy, pairing success, and destructive confirms. Mobile native shells only.',
    // archive#1954: default on; desktop/web no-op via capability gate.
    defaultValue: true,
  }),
  defineDeviceSetting({
    key: 'terminalScreenReader',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Terminal screen reader mode',
    help: 'Terminals on this device keep a text copy of the screen for screen readers and announce new output.',
    description:
      'Keep a navigable text mirror of each terminal and announce new output, bells and exits. Off by default.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'confirmConversationDelete',
    scope: 'account',
    descriptor: { kind: 'boolean' },
    label: 'Ask before deleting a conversation',
    // Renders beside the control in BOTH states, so it cannot describe only
    // the on state (#2144 slice 6 fix round 1).
    help: 'When on, deleting a conversation in your interface asks for confirmation first; deleting is not undoable either way.',
    description:
      'Show a confirmation before deleting a conversation. Turning this off deletes immediately, which cannot be undone. Clearing all conversations always asks.',
    // #2144 slice 6: default on. The delete is not undoable and the confirm
    // was previously unconditional, so `false` here is a choice somebody
    // made rather than a state a fresh device can fall into.
    defaultValue: true,
  }),
  defineDeviceSetting({
    key: 'developerToolsEnabled',
    scope: 'account',
    descriptor: { kind: 'boolean' },
    label: 'Enable developer tools',
    help: 'Show Developer navigation and the opt-ins for experimental project tools.',
    description:
      'Show Developer navigation and independent opt-ins for experimental Flow delivery, Veritas readiness, and Trust tools on this device. Deep links to /developer keep working either way.',
    // archive#3313: developer surfaces are opt-in; which navigation entries a
    // device shows is that device's preference, with account scope while signed in.
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'accountDisplay',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'Account appearance and usage views',
    help: 'Keep display preferences and saved usage views on this device.',
    description: 'Local account appearance and saved usage views.',
    defaultValue: {},
  }),
  defineDeviceSetting({
    key: 'experimentalAccountEnabled',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Account and usage preview',
    help: 'Try separate account, usage and access pages on this device.',
    description: 'Open your account menu to browse usage and manage access.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'experimentalFlowEnabled',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Flow delivery preview',
    help: 'Opt in to experimental Flow delivery plans and setup tools in Coding.',
    description: 'Track delivery plans, gates, and evidence in Coding.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'experimentalReadinessEnabled',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Veritas readiness preview',
    help: 'Opt in to experimental Veritas readiness and setup tools in Coding.',
    description: 'Show workspace readiness checks and setup tools in Coding.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'experimentalTrustEnabled',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Trust preview',
    help: 'Opt in to experimental Trust panels and evidence-import settings.',
    description: 'Show project evidence panels and Trust settings.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'experimentalStationRoutesEnabled',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Station routes preview',
    help: 'Opt in to learning every address a saved Station reports and showing each route in its connection details.',
    description:
      'Reach a saved Station over its LAN, Tailscale and Tailscale HTTPS addresses.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'experimentalStationUpdatesEnabled',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Station updates preview',
    help: 'See saved Stations and browse app and server releases separately in Updates.',
    description:
      'Show saved Stations and separate release histories in Updates.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'experimentalSheetGesturesEnabled',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    // The key keeps its name: phone sheet handles graduated out of this
    // preview, and swipe row actions are what remains behind it.
    label: 'Swipe actions preview',
    help: 'Swipe rows in Chats and notifications to reveal Snooze and Mark done.',
    description: 'Swipe rows in Chats and notifications left for actions.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'experimentalInboxRowActionsEnabled',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Inbox row actions preview',
    help: 'Try pinning rows, copying IDs and opening details from the Inbox.',
    description:
      'Pin rows and open their actions with a right-click or touch hold.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'experimentalLinkedPullRequestsEnabled',
    scope: 'device',
    descriptor: { kind: 'boolean' },
    label: 'Linked pull requests preview',
    help: 'Show linked pull requests as state icons in Chats and find chats by pull request number or title.',
    description:
      'Show linked pull request state on inbox rows and search chats by pull request.',
    defaultValue: false,
  }),
  defineDeviceSetting({
    key: 'chatDockProjectSlug',
    scope: 'device',
    descriptor: { kind: 'string' },
    label: 'Chat dock project',
    help: 'The chat dock header stays bound to this project whichever chat is on screen.',
    description:
      'The project the chat dock header is currently bound to, independent of whichever chat is on screen.',
    // archive#4525: new device setting — the dock's project badge previously
    // derived entirely, and unpersisted, from the active chat session.
    defaultValue: null,
  }),
  defineDeviceSetting({
    key: 'regionArrangement',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'Region arrangement',
    help: 'Each region of this device’s window reopens with the surface, size, and visibility you left it with.',
    description:
      "Which surfaces occupy the main, left, right, and bottom regions on this device, with each region's size and visibility.",
    // #928 slice D: new device setting; the arrangement was previously seeded
    // from the chat dock's own keys on every load and nothing else survived.
    defaultValue: DEFAULT_REGION_ARRANGEMENT_RECORD,
  }),
  defineDeviceSetting({
    key: 'layoutPanels',
    scope: 'device',
    descriptor: { kind: 'composite' },
    label: 'Panels within a layout',
    help: 'Each layout and conversation reopens with its side and lower panels and their sizes as you left them.',
    description:
      'Per layout and session: the side pane and its width, the lower panel’s open state and height, and whether Chats is visible.',
    // #2993: obsolete pre-release panel preferences reset to generic defaults.
    defaultValue: DEFAULT_LAYOUT_PANELS_RECORD,
  }),
] as const satisfies readonly DeviceSettingDefinition[];

/**
 * Registry-driven extraction of every `priorRead`-bearing setting from one
 * parsed prior settings root object — the shared implementation behind both the
 * device-settings store's own one-time migration
 * (`src-ui/src/lib/device-settings-store.ts`) and the settings Export/Import
 * path (`src-ui/src/views/settings/utils.ts`), so an old export file
 * carrying `sharedDeviceRoot` (or `_localStorage['station.device-settings']`)
 * lands on the same envelope entries the live migration would have produced.
 */
export function extractPriorDeviceSettingsRoot(
  root: unknown,
): Partial<DeviceSettings> {
  if (!isObjectRecord(root)) return {};
  const values: Partial<DeviceSettings> = {};
  for (const definition of DEVICE_SETTINGS_REGISTRY) {
    if (!definition.priorRead) continue;
    const value = definition.priorRead(root);
    if (value === undefined) continue;
    (values as Record<string, unknown>)[definition.key] = value;
  }
  return values;
}

/**
 * Registered `priorStorageKey` values — normally unique and non-empty (a
 * shared key would otherwise make migration ambiguous), EXCEPT entries that
 * declare `priorRead` (see its doc comment): those may legitimately share
 * one key, since each extracts its own field from the shared parsed root
 * instead of consuming the whole raw value. Entries with no `priorStorageKey`
 * at all (a setting that was never
 * persisted pre-unification) are excluded rather than contributing an
 * `undefined` entry.
 */
export const DEVICE_SETTINGS_PRIOR_KEYS: readonly string[] =
  DEVICE_SETTINGS_REGISTRY.filter(
    (
      definition,
    ): definition is typeof definition & { priorStorageKey: string } =>
      definition.priorStorageKey !== undefined,
  ).map((definition) => definition.priorStorageKey);

/**
 * Device settings whose value is a RECORD OF DIRECT MANIPULATION — where a
 * window was dragged to, which panel was left open, how far a guided run
 * got. Nobody chose them in a settings form; they are the residue of using
 * the app (epic #2144 slice 6 item F).
 *
 * "Restore device defaults" excludes them. Restoring `chatDockHeight` or
 * `regionArrangement` would rearrange the window out from under someone who
 * asked to reset their PREFERENCES, and restoring `firstRunProgress` or
 * `onboardingSetupDismissed` would reopen a guided run they finished — none
 * of which is what that button says it does.
 *
 * This is a CLASSIFICATION, not a denylist: every registered key belongs to
 * exactly one of this list and {@link PREFERENCE_DEVICE_KEYS}, asserted by
 * `device-settings.test.ts`, so a new device setting fails that test until
 * somebody decides which it is.
 */
export const DIRECT_MANIPULATION_DEVICE_KEYS = [
  'chatDockHeight',
  'chatDockWidth',
  'chatInboxWidth',
  'regionArrangement',
  'layoutPanels',
  'dockSlotPlacement',
  'chatDockProjectSlug',
  'inboxScope',
  'inboxOpen',
  'inboxSections',
  'chatDetailsCollapsed',
  'projectSidebarCollapsed',
  'projectSidebarWidth',
  'deviceFoldBentView',
  'deviceFoldTurnToFit',
  'firstRunProgress',
  'onboardingSetupDismissed',
] as const satisfies readonly (keyof DeviceSettings)[];

/**
 * Device settings somebody CHOSE — the ones "Restore device defaults"
 * restores. The complement of {@link DIRECT_MANIPULATION_DEVICE_KEYS}, but
 * written out rather than derived: a derived complement would silently
 * absorb every future key as a preference, which is the one outcome the
 * completeness assertion exists to prevent.
 *
 * `sidebarSections` sits here even though the sidebar's own × affordance
 * writes it: it has a Settings control of its own ("Sidebar sections"), so
 * it is presented as a preference and restoring it restores what that
 * control shows.
 */
export const PREFERENCE_DEVICE_KEYS = [
  'theme',
  'accentColor',
  'colorTheme',
  'colorThemeFlavor',
  'colorThemeAccent',
  'density',
  'motion',
  'motionTransitions',
  'textSize',
  'interfaceFont',
  'codeFont',
  'featureSettings',
  'sttProvider',
  'ttsProvider',
  'chatDockAutoHide',
  'diffStyle',
  'diffWrap',
  'inboxStatus',
  'chatRowDetails',
  'sidebarSections',
  'shortcutOverrides',
  'skillShortcuts',
  'modelPickerPreferences',
  'chatShowReasoning',
  'chatShowToolDetails',
  'showEstimatedCosts',
  'replySignature',
  'chatFontSize',
  'chatAnswerWidth',
  'chatReturnBehavior',
  'hapticsEnabled',
  'showReleaseNotesAfterUpdate',
  'openLastStationOnLaunch',
  'terminalScreenReader',
  'developerToolsEnabled',
  'accountDisplay',
  'experimentalAccountEnabled',
  'experimentalFlowEnabled',
  'experimentalReadinessEnabled',
  'experimentalTrustEnabled',
  'experimentalStationRoutesEnabled',
  'experimentalStationUpdatesEnabled',
  'experimentalSheetGesturesEnabled',
  'experimentalInboxRowActionsEnabled',
  'experimentalLinkedPullRequestsEnabled',
  'confirmConversationDelete',
] as const satisfies readonly (keyof DeviceSettings)[];

type RegisteredDeviceKey = (typeof DEVICE_SETTINGS_REGISTRY)[number]['key'];

type KeysMatch<A extends string, B extends string> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : false
  : false;

/**
 * Compile-time completeness check: if this line fails to typecheck, either
 * `DeviceSettings` gained a field that isn't registered here, or the
 * registry names a key that no longer exists on `DeviceSettings`. Keep this
 * assignment — it is the drift guard, not dead code.
 */
const _assertRegistryCoversDeviceSettings: KeysMatch<
  keyof DeviceSettings,
  RegisteredDeviceKey
> = true;
void _assertRegistryCoversDeviceSettings;
