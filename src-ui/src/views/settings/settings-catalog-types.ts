export type SettingsSectionId =
  | 'account-preferences'
  // #2182 dissolved 'station-config'. It was a card named after a FILE
  // FORMAT that had collected sixteen unrelated controls — a permission
  // screener beside a shell path beside a telemetry switch — and nobody
  // could have guessed which of them lived there. Its rows moved to the
  // sections named for what they decide; the id is gone, and a stale
  // `?view=station-config` heals whenever the link carries a highlight.
  | 'system'
  | 'feature-previews'
  | 'answer-shares'
  // #4513: GitHub automation sources, rules, episodes and deliveries.
  | 'github-automations'
  | 'plugin-visibility'
  // Configuration the Browser and Device panes keep out of their chrome.
  | 'browser-devices'
  // #1973: machines this Station runs simulators and emulators on over SSH.
  | 'device-hosts'
  | 'host-runtime'
  | 'sources'
  | 'telemetry'
  | 'permissions'
  | 'diagnostics'
  // #2182: renamed from 'agent-defaults'. "Defaults" named a precedence
  // rule and said nothing about what the rule applies TO; these are the
  // values a new agent run inherits. Section ids are the one identity in
  // this module that CAN move — `SettingsView` heals a stale `view=` from
  // the row's own catalog entry whenever the link carries a highlight.
  | 'agent-runs'
  | 'appearance'
  // #2144 slice 4: chat behaviour owns its rows now, rather than borrowing
  // Appearance's. The only new section id this slice adds.
  | 'chat'
  | 'keyboard-shortcuts'
  | 'notifications'
  | 'voice'
  | 'pairing'
  // docs/design/station-routes.md: every address this device reaches the
  // current Station on. Behind the Station routes preview.
  | 'station-routes'
  | 'developer-tools'
  // The release-required app facts: version, open source notices, legal.
  | 'about'
  | 'knowledge';

export interface SettingsCatalogEntry {
  /** Stable URL and palette identity. Never derive this from visible copy. */
  id: string;
  title: string;
  section: SettingsSectionId;
  destination?: 'appearance';
  keywords?: readonly string[];
  synonyms?: readonly string[];
  help?: string;
  /** English-only discovery terms; stable across the render locale. */
  searchKeywords?: readonly string[];
  configKeys?: readonly string[];
  /** The persistence authority that owns an edit, when this is editable. */
  scope?:
    | 'account'
    | 'personal'
    | 'station'
    | 'project'
    | 'defaults'
    | 'device'
    | 'mixed'
    | 'temporary'
    | 'informational';
  /**
   * The target exists only for the named runtime condition.
   *
   * `operator` (#2067) is not a device fact like the other two: the section
   * renders only when the SERVER agrees the caller is the instance operator,
   * which this module cannot know. It is therefore treated as false unless a
   * caller positively supplies `isOperator`, so a collaborator's settings
   * search cannot offer a jump to a section that will not be there. A caller
   * that does know may pass it and get the entry back.
   */
  conditional?:
    | 'mobile'
    | 'desktop'
    | 'operator'
    | 'developer'
    | 'experimental-trust'
    | 'experimental-station-routes'
    | 'chat-workspace';
  /**
   * Also shown only with Developer tools on, whatever `conditional` says. For
   * a target that needs two facts at once (the operator, and the developer
   * switch), which one `conditional` cannot say.
   */
  requiresDeveloperTools?: true;
}

/**
 * Which navigation group a section is listed under.
 *
 * IDs, not the words on screen: #2144 decision 6 renamed the groups a reader
 * sees ("This Station", "Control", "This device" — the last of which `SettingsView`
 * still keys as `you`) without moving a single section id, and it must be able
 * to do that again. `SettingsView` owns the mapping from
 * these ids to labels, and it is the only consumer — a group is a presentation
 * fact about the nav strip, never a persistence or authority fact. What
 * DECIDES a setting is the row's own `scope`, stated on the row (#2144
 * slice 3), and the two deliberately do not have to agree: an informational
 * Station-host reading and a saved Station setting can share a group.
 */
export type SettingsNavGroup = 'this-station' | 'control' | 'you' | 'knowledge';
